//! The one client for the staff API (`/staff/v1` on a loopback port of the realtime server).
//!
//! Every tool call is a few reads through this client, made with the caller's own staff key.
//! The staff API is the security boundary: it applies the person's role, the read-only list and
//! the Test-mode wall on every request. This file only has to speak its protocol well.
//!
//! - [`StaffApi::whoami`], [`StaffApi::call`], [`StaffApi::batch`]: the three routes. Tools reach
//!   them through [`crate::ctx::Ctx`], never directly.
//! - [`Call`]: one read (method, params, include, slice). Only what is set is sent: the staff
//!   API refuses `null` and an empty `include`.
//! - [`Reply`] and [`BatchReplies`]: the data, read straight into the caller's keep-list struct.
//! - [`StaffApiError`]: everything that can go wrong, and [`StaffApiError::tool_text`] to say it
//!   to the person as `CODE: message`.
//!
//! One request never takes longer than the client's own limit, and never longer than what is
//! left of the tool call it belongs to (see [`crate::ctx::Meter::for_call`]): a tool makes a few
//! requests one after another, and together they have to end before the gate gives up on the
//! whole HTTP request.
//!
//! Neither the key nor the staff API's address ever goes into an error text or a log line.
//! `reqwest`'s own errors carry the address, so they are sorted into a [`StaffApiError`] at once
//! and dropped.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use serde::{
    Deserialize, Serialize,
    de::{DeserializeOwned, IgnoredAny},
};
use serde_json::{Map, Value, value::RawValue};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::{
    auth::StaffKey,
    config::Config,
    ctx::Meter,
    scrub::Scrub,
    shape::{self, Day, keep},
};

const WHOAMI_PATH: &str = "/staff/v1/whoami";
const CALL_PATH: &str = "/staff/v1/call";
const BATCH_PATH: &str = "/staff/v1/batch";
const FIND_PATH: &str = "/staff/v1/changes/find";
const LOOK_UP_PATH: &str = "/staff/v1/changes/lookup";
const PREPARE_PATH: &str = "/staff/v1/changes/prepare";

const USER_AGENT: &str = concat!("olentra-admin-mcp/", env!("CARGO_PKG_VERSION"));

/// The hop is loopback: a connection is there at once or not at all.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(1);

// The two numbers belong together. The staff listener closes a connection that has been idle
// for 60 seconds; this client gives one up after 45, so it never sends a request down a
// connection the other side is just closing.
/// How long the staff API's listener keeps an idle connection open (`idleTimeout` there).
const STAFF_LISTENER_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// How long this client keeps an idle connection for reuse.
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(45);
const _: () = assert!(POOL_IDLE_TIMEOUT.as_secs() < STAFF_LISTENER_IDLE_TIMEOUT.as_secs());
const POOL_MAX_IDLE_PER_HOST: usize = 16;

// These two belong together as well. The staff API answers at most 6 requests of one key at a
// time and refuses a seventh with 429; this client sends at most 4, over all tool calls of the
// key, so two tools running side by side never run into that.
/// `maxInFlight` of the staff API.
const STAFF_API_MAX_IN_FLIGHT: usize = 6;
/// Requests one key may have in flight from this server.
pub const MAX_IN_FLIGHT_PER_KEY: usize = 4;
const _: () = assert!(MAX_IN_FLIGHT_PER_KEY < STAFF_API_MAX_IN_FLIGHT);
/// How many keys can have requests in flight at once. Entries exist only while a key has
/// requests running or waiting, so reaching this means something is cycling through keys.
const MAX_KEYS_IN_FLIGHT: usize = 1024;

/// `maxBatch` of the staff API. [`StaffApi::batch`] sends a longer list in parts.
pub const MAX_BATCH: usize = 16;
/// The staff API never sends more than 2 MB (`maxResponseBytes`). A little above that, this
/// client stops reading, so a reply that ignores the limit cannot fill the memory.
const MAX_REPLY_BYTES: usize = 2 * 1024 * 1024 + 64 * 1024;

const UNAUTHENTICATED_TEXT: &str = "UNAUTHENTICATED: This staff key is not valid any more: it \
    was revoked, it expired, or its staff account was disabled. Ask an admin for a new key.";
const UNAVAILABLE_TEXT: &str =
    "STAFF_API_UNAVAILABLE: The internship backend did not answer. Try again in a minute.";
const TIMEOUT_TEXT: &str = "UPSTREAM_TIMEOUT: The internship backend took too long to answer. \
    Try again, or ask for less at once.";
const UNREADABLE_TEXT: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server \
    could not read. Try again; if it keeps happening, tell an admin.";
const TOO_LARGE_TEXT: &str = "RESPONSE_TOO_LARGE: The internship backend's answer is too large \
    to read. Ask for less at once: a smaller page, one batch or one schedule.";
const BUSY_TEXT: &str = "RATE_LIMITED: This server is working for too many staff keys at once. \
    Wait a moment, then ask again.";
const RATE_LIMITED_FALLBACK: &str = "The internship backend is getting too many requests from this key. Wait a minute, then ask again.";

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

/// What `include` may ask for, on a read about one person.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Include {
    /// Phone and location.
    Contact,
    /// Staff notes, reviewer comments and the reasons people gave.
    Notes,
}

/// One read: a method of the staff API's read table and what to send with it.
///
/// ```text
/// Call::new("application.list")
///     .param("page", 1)
///     .param("pageSize", 20)
///     .param_if("status", status)          // only when it is `Some`
/// Call::new("application.get").param("id", id).include(Include::Contact)
/// Call::new("offer.extendable").slice(0, 50)
/// ```
///
/// It has no `Debug`: params can hold what the caller searched for.
#[derive(Clone, Serialize)]
pub struct Call {
    method: &'static str,
    #[serde(skip_serializing_if = "Map::is_empty")]
    params: Map<String, Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    include: Vec<Include>,
    #[serde(skip_serializing_if = "Option::is_none")]
    slice: Option<SliceRequest>,
}

#[derive(Clone, Copy, Serialize)]
struct SliceRequest {
    offset: u64,
    limit: u64,
}

impl Call {
    pub fn new(method: &'static str) -> Self {
        Self {
            method,
            params: Map::new(),
            include: Vec::new(),
            slice: None,
        }
    }

    /// Sets one param. Use the staff API's own names (`pageSize`, `programId`) and JSON types: a
    /// whole number as a number, a flag as a boolean. A `null` is left out.
    pub fn param(mut self, name: &str, value: impl Into<Value>) -> Self {
        let value = value.into();
        if !value.is_null() {
            self.params.insert(name.to_owned(), value);
        }
        self
    }

    /// Sets one param when there is a value for it.
    pub fn param_if(self, name: &str, value: Option<impl Into<Value>>) -> Self {
        match value {
            Some(value) => self.param(name, value),
            None => self,
        }
    }

    /// Adds params a tool has built as a map.
    pub fn params(mut self, params: Map<String, Value>) -> Self {
        for (name, value) in params {
            self = self.param(&name, value);
        }
        self
    }

    /// Asks for contact details or notes. Only on a read about one person, and only when the
    /// caller asked: the staff API allows a key 20 such reads in 10 minutes.
    pub fn include(mut self, what: Include) -> Self {
        if !self.include.contains(&what) {
            self.include.push(what);
        }
        self
    }

    /// Asks for `limit` rows from `offset` on. Only on the seven lists without pages of their
    /// own; `limit` is 1 to 100.
    pub fn slice(mut self, offset: u64, limit: u64) -> Self {
        self.slice = Some(SliceRequest { offset, limit });
        self
    }

    pub fn method(&self) -> &'static str {
        self.method
    }
}

#[derive(Serialize)]
struct BatchBody<'a> {
    calls: &'a [Call],
}

// ---------------------------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------------------------

/// Where a sliced list was cut: rows `offset` to `offset + limit` of `total`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct Slice {
    pub offset: u64,
    pub limit: u64,
    pub total: u64,
}

/// The data of one read, already in the caller's type.
pub struct Reply<T> {
    pub data: T,
    /// Present when the call asked for a slice.
    pub slice: Option<Slice>,
}

/// The replies to a batch, taken one at a time in the order the calls were given.
pub struct BatchReplies {
    waiting: VecDeque<Result<Unread, StaffApiError>>,
    meter: Arc<Meter>,
}

/// One successful read of a batch, not yet read into a type.
struct Unread {
    data: Option<Box<RawValue>>,
    slice: Option<Slice>,
}

impl BatchReplies {
    /// The reply to the next call, read as `T`. `Err` is that read's own failure (for example
    /// `FORBIDDEN` or `NOT_FOUND`); the other reads of the batch are not affected.
    pub fn take<T: DeserializeOwned>(&mut self) -> Result<Reply<T>, StaffApiError> {
        match self.waiting.pop_front() {
            // More replies were asked for than calls were sent.
            None => Err(StaffApiError::Unreadable { status: 200 }),
            Some(Err(failure)) => Err(failure),
            Some(Ok(unread)) => Ok(Reply {
                data: read_data(unread.data.as_deref(), &self.meter)?,
                slice: unread.slice,
            }),
        }
    }

    /// How many replies have not been taken yet.
    pub fn remaining(&self) -> usize {
        self.waiting.len()
    }
}

// What `GET /whoami` answers, as far as this server reads it. The key's own id and the limits
// are not kept.
keep! {
    struct WhoAmIReply {
        key: KeyPart,
        staff: StaffPart,
        methods: Vec<String>,
        today: String,
        now: String,
    }
}
keep! {
    struct KeyPart {
        label: String,
        scope: String,
        read_only: bool,
        expires_at: String,
    }
}
keep! {
    struct StaffPart {
        name: String,
        role: String,
        role_name: String,
        admin: bool,
        mentoring: bool,
        permissions: Vec<String>,
    }
}

/// Who a staff key acts as, and what that person may read.
///
/// The parts a permission decision rests on (`admin`, `permissions`, `methods`, the key's scope)
/// are never guessed: a reply without one of them is an unreadable reply.
pub struct WhoAmI {
    /// The staff member's name.
    pub name: String,
    /// Their role's id, for example `admin`.
    pub role: String,
    /// The role's display name, when it has one.
    pub role_name: Option<String>,
    /// Whether they are an internship admin, who may read everything.
    pub admin: bool,
    /// Whether they mentor interns (the staff API then shows them only their own interns in
    /// some reads).
    pub mentoring: bool,
    /// The permissions of their role, for example `applications.read`.
    pub permissions: Vec<String>,
    /// The read methods the staff API will let this key call.
    pub methods: Vec<String>,
    /// The label the key was given when it was created.
    pub key_label: Option<String>,
    /// `real` or `test`.
    pub key_scope: String,
    /// True for anything but a plainly real key: every reply then holds test accounts only.
    pub test_mode: bool,
    /// False only for the dashboard assistant's own keys, which may prepare a change.
    pub read_only: bool,
    /// When the key stops working, as an ISO timestamp. `None`: no expiry was told.
    pub key_expires_at: Option<String>,
    /// Today in India.
    pub today: Day,
    /// The staff API's clock, as an ISO timestamp.
    pub now: Option<String>,
}

impl WhoAmI {
    /// Whether the role has `permission`. An admin has every permission.
    pub fn has(&self, permission: &str) -> bool {
        self.admin || self.permissions.iter().any(|held| held == permission)
    }

    /// Whether the staff API lists `method` as one this key may call.
    pub fn may_call(&self, method: &str) -> bool {
        self.methods.iter().any(|listed| listed == method)
    }

    fn from_reply(reply: WhoAmIReply) -> Option<Self> {
        let key = reply.key?;
        let staff = reply.staff?;
        let key_scope = key.scope?;
        Some(Self {
            name: staff.name.unwrap_or_default(),
            role: staff.role.unwrap_or_default(),
            role_name: staff.role_name,
            admin: staff.admin?,
            mentoring: staff.mentoring.unwrap_or(false),
            permissions: staff.permissions?,
            methods: reply.methods?,
            key_label: key.label,
            test_mode: key_scope != "real",
            key_scope,
            read_only: key.read_only.unwrap_or(true),
            key_expires_at: key.expires_at,
            today: shape::today(reply.today.as_deref()),
            now: reply.now,
        })
    }
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/// Why a staff API request gave no data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StaffApiError {
    /// The staff API refused, in its own words: `{ "ok": false, "error": { code, message } }`.
    Refused {
        status: u16,
        code: String,
        message: String,
    },
    /// No connection, or the connection broke.
    Unavailable,
    /// No complete reply within the time allowed.
    Timeout,
    /// A reply that is not the staff API's JSON, or does not have the shape this server expects.
    Unreadable { status: u16 },
    /// A reply larger than the staff API ever sends.
    TooLarge,
    /// Too many different keys have requests in flight.
    Busy,
}

impl StaffApiError {
    /// The code a tool can match on: the staff API's own (`FORBIDDEN`, `NOT_FOUND`, `TEST_SCOPE`,
    /// `CONFLICT`, ...) or this client's (`STAFF_API_UNAVAILABLE`, `UPSTREAM_TIMEOUT`,
    /// `UPSTREAM_ERROR`, `RESPONSE_TOO_LARGE`, `RATE_LIMITED`).
    pub fn code(&self) -> &str {
        match self {
            Self::Refused { status: 401, .. } | Self::Unreadable { status: 401 } => {
                "UNAUTHENTICATED"
            }
            Self::Refused { status: 429, .. } | Self::Unreadable { status: 429 } | Self::Busy => {
                "RATE_LIMITED"
            }
            Self::Refused { code, .. } if is_a_code(code) => code,
            Self::Refused { .. } | Self::Unreadable { .. } => "UPSTREAM_ERROR",
            Self::Unavailable => "STAFF_API_UNAVAILABLE",
            Self::Timeout => "UPSTREAM_TIMEOUT",
            Self::TooLarge => "RESPONSE_TOO_LARGE",
        }
    }

    /// The HTTP status of the staff API's reply, when there was one.
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Refused { status, .. } | Self::Unreadable { status } => Some(*status),
            _ => None,
        }
    }

    /// The failure as the text of a tool error, `CODE: message`, written for the person asking.
    ///
    /// The staff API's own sentence is passed on, with three exceptions. A 401 always gets one
    /// fixed sentence, whatever the reason (an unknown, revoked or expired key, or a staff
    /// account that was disabled): what the staff API says about a bad key is advice about HTTP
    /// headers, which the person cannot act on. A reply this server cannot read gets a general
    /// sentence. And every message goes through the scrub and is cut, like any other text.
    pub fn tool_text(&self) -> String {
        match self {
            Self::Refused { status: 401, .. } | Self::Unreadable { status: 401 } => {
                UNAUTHENTICATED_TEXT.to_owned()
            }
            Self::Refused {
                status: 429,
                message,
                ..
            } => format!("RATE_LIMITED: {}", sentence(message, RATE_LIMITED_FALLBACK)),
            Self::Unreadable { status: 429 } => format!("RATE_LIMITED: {RATE_LIMITED_FALLBACK}"),
            Self::Refused { code, message, .. } if is_a_code(code) => {
                format!(
                    "{code}: {}",
                    sentence(message, "The internship backend refused this.")
                )
            }
            Self::Refused { .. } | Self::Unreadable { .. } => UNREADABLE_TEXT.to_owned(),
            Self::Unavailable => UNAVAILABLE_TEXT.to_owned(),
            Self::Timeout => TIMEOUT_TEXT.to_owned(),
            Self::TooLarge => TOO_LARGE_TEXT.to_owned(),
            Self::Busy => BUSY_TEXT.to_owned(),
        }
    }

    /// Whether this failure means that what is cached for the key may be wrong: the key is no
    /// longer valid (401), or the person's access changed while the request ran (409).
    pub fn outdates_the_cache(&self) -> bool {
        matches!(self.status(), Some(401 | 409))
    }
}

/// A code is upper-case words joined by `_`, like every code the staff API uses.
fn is_a_code(code: &str) -> bool {
    (1..=40).contains(&code.len())
        && code
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
}

/// The staff API's message, safe to show: on one line, scrubbed, and not long.
fn sentence(message: &str, fallback: &str) -> String {
    let one_line: String = message
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    let trimmed = one_line.trim();
    if trimmed.is_empty() {
        return fallback.to_owned();
    }
    Scrub::masking_phones().text_cut(trimmed, 400)
}

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

/// The shared client. One per server; cheap to share behind an `Arc`.
pub struct StaffApi {
    http: reqwest::Client,
    /// How long one request may take, whatever its tool call still has.
    timeout: Duration,
    whoami_url: String,
    call_url: String,
    batch_url: String,
    find_url: String,
    look_up_url: String,
    prepare_url: String,
    in_flight: InFlight,
}

impl StaffApi {
    /// Sets up the client for `config.staff_api_url`. Nothing is sent yet.
    pub fn new(config: &Config) -> Result<Self, String> {
        // Never longer than the whole request may take, whatever a test or a later setting says.
        let timeout = config.staff_api_timeout.min(config.request_timeout);
        let http = reqwest::Client::builder()
            // The only hop is loopback: no proxy setting of the machine may redirect the key.
            .no_proxy()
            .http1_only()
            .redirect(reqwest::redirect::Policy::none())
            // The one retry is made below, where it is counted.
            .retry(reqwest::retry::never())
            .connect_timeout(CONNECT_TIMEOUT.min(timeout))
            .timeout(timeout)
            .pool_idle_timeout(POOL_IDLE_TIMEOUT)
            .pool_max_idle_per_host(POOL_MAX_IDLE_PER_HOST)
            .tcp_nodelay(true)
            .user_agent(USER_AGENT)
            .build()
            .map_err(|_| "the HTTP client for the staff API could not be set up".to_owned())?;
        let base = config.staff_api_url.trim_end_matches('/');
        Ok(Self {
            http,
            timeout,
            whoami_url: format!("{base}{WHOAMI_PATH}"),
            call_url: format!("{base}{CALL_PATH}"),
            batch_url: format!("{base}{BATCH_PATH}"),
            find_url: format!("{base}{FIND_PATH}"),
            look_up_url: format!("{base}{LOOK_UP_PATH}"),
            prepare_url: format!("{base}{PREPARE_PATH}"),
            in_flight: InFlight::new(MAX_IN_FLIGHT_PER_KEY),
        })
    }

    /// `GET /whoami`: who the key acts as.
    pub async fn whoami(&self, key: &StaffKey, meter: &Meter) -> Result<WhoAmI, StaffApiError> {
        let answer = async {
            let (status, body) = self.exchange(key, meter, Route::WhoAmI).await?;
            let envelope = open::<&RawValue>(status, &body)?;
            let reply: WhoAmIReply = read_data(envelope.data, meter)?;
            WhoAmI::from_reply(reply).ok_or(StaffApiError::Unreadable { status })
        }
        .await;
        noted(meter, answer)
    }

    /// `POST /call`: one read, with its data read as `T`.
    pub async fn call<T: DeserializeOwned>(
        &self,
        key: &StaffKey,
        call: Call,
        meter: &Meter,
    ) -> Result<Reply<T>, StaffApiError> {
        let answer = async {
            let request = serde_json::to_vec(&call).map_err(|_| unreadable_request())?;
            let (status, body) = self.exchange(key, meter, Route::Call(&request)).await?;
            let envelope = open::<&RawValue>(status, &body)?;
            Ok(Reply {
                data: read_data(envelope.data, meter)?,
                slice: envelope.slice,
            })
        }
        .await;
        noted(meter, answer)
    }

    /// `POST /batch`: several reads in one request, each answered on its own. A list longer
    /// than [`MAX_BATCH`] is sent in parts, one after another.
    ///
    /// An empty list sends nothing and so proves nothing: the staff API has not seen the key,
    /// and the meter is not told that it was accepted. (The guard lets an answer that used the
    /// cache leave only after the key was accepted in the same tool call.)
    pub async fn batch(
        &self,
        key: &StaffKey,
        calls: Vec<Call>,
        meter: &Arc<Meter>,
    ) -> Result<BatchReplies, StaffApiError> {
        if calls.is_empty() {
            return Ok(BatchReplies {
                waiting: VecDeque::new(),
                meter: Arc::clone(meter),
            });
        }
        let answer = async {
            let mut waiting = VecDeque::with_capacity(calls.len());
            for part in calls.chunks(MAX_BATCH) {
                let request = serde_json::to_vec(&BatchBody { calls: part })
                    .map_err(|_| unreadable_request())?;
                let (status, body) = self.exchange(key, meter, Route::Batch(&request)).await?;
                let envelope = open::<BatchData<'_>>(status, &body)?;
                let results = envelope
                    .data
                    .map(|data| data.results)
                    .filter(|results| results.len() == part.len())
                    .ok_or(StaffApiError::Unreadable { status })?;
                waiting.extend(results.into_iter().map(Item::settle));
                // The key was accepted, whatever became of the single reads.
                meter.note_verified();
            }
            Ok(BatchReplies {
                waiting,
                meter: Arc::clone(meter),
            })
        }
        .await;
        noted(meter, answer)
    }

    /// `POST /changes/...`: the catalogue of actions and further lookups, one such lookup, or
    /// preparing one change.
    pub async fn change<T: DeserializeOwned>(
        &self,
        key: &StaffKey,
        route: ChangeRoute,
        body: &Value,
        meter: &Meter,
    ) -> Result<T, StaffApiError> {
        let answer = async {
            let request = serde_json::to_vec(body).map_err(|_| unreadable_request())?;
            let (status, body) = self
                .exchange(key, meter, Route::Change(route, &request))
                .await?;
            read_data(open::<&RawValue>(status, &body)?.data, meter)
        }
        .await;
        noted(meter, answer)
    }

    /// Sends one request and reads the whole reply: its status and its body.
    ///
    /// A reply is never asked for twice, with one exception: 409 `CONFLICT`. The staff API
    /// answers that when the staff member's access changed while the request ran (another role,
    /// edited permissions, a reset sign-in), and it then returns nothing. The key is still good,
    /// and the call was a read, so the same request is sent once more and runs with the access
    /// the person has now. A second conflict is passed on in the staff API's own words. Preparing
    /// a change is never sent twice: see [`Route::may_repeat`].
    async fn exchange(
        &self,
        key: &StaffKey,
        meter: &Meter,
        route: Route<'_>,
    ) -> Result<(u16, Vec<u8>), StaffApiError> {
        let (status, body) = self.send_once(key, meter, route).await?;
        if !route.may_repeat() || !is_conflict(status, &body) {
            return Ok((status, body));
        }
        // Whatever is remembered about this key rests on the access the person had before.
        meter.note_conflict();
        tracing::debug!(key = %key.tag(), "access changed while the staff API read: asking once more");
        self.send_once(key, meter, route).await
    }

    /// One request and its whole reply.
    ///
    /// One second try is made, and only when the first failed before any reply arrived: the
    /// connection could not be opened, or it was closed under the request. That is safe for a
    /// read; preparing a change gets no second try.
    ///
    /// The request gets the client's own time limit, or what is left of the tool call when that
    /// is less. When too little is left to start a request at all, none is sent and the answer
    /// is [`StaffApiError::Timeout`]: the caller reads "took too long" as a tool error, and the
    /// gate never has to cut the HTTP request off.
    async fn send_once(
        &self,
        key: &StaffKey,
        meter: &Meter,
        route: Route<'_>,
    ) -> Result<(u16, Vec<u8>), StaffApiError> {
        let _upstream = meter.upstream();
        let mut bearer = HeaderValue::from_str(&format!("Bearer {}", key.expose()))
            .map_err(|_| unreadable_request())?;
        bearer.set_sensitive(true);
        // Waiting for a place among the key's requests uses the tool call's time as well.
        let entering = self.in_flight.enter(key.digest());
        let _place = match meter.time_left() {
            None => entering.await?,
            Some(left) => tokio::time::timeout(left, entering)
                .await
                .map_err(|_| out_of_time(key))??,
        };

        let mut second_try = false;
        loop {
            let Some(time) = self.time_for_a_request(meter) else {
                return Err(out_of_time(key));
            };
            let request = match route {
                Route::WhoAmI => self.http.get(&self.whoami_url),
                Route::Call(body) => self.post(&self.call_url, body),
                Route::Batch(body) => self.post(&self.batch_url, body),
                Route::Change(ChangeRoute::Find, body) => self.post(&self.find_url, body),
                Route::Change(ChangeRoute::LookUp, body) => self.post(&self.look_up_url, body),
                Route::Change(ChangeRoute::Prepare, body) => self.post(&self.prepare_url, body),
            };
            meter.count_upstream_call();
            // No Origin header is ever set: the staff API refuses anything that has one.
            let request = request.header(AUTHORIZATION, bearer.clone()).timeout(time);
            match request.send().await {
                Ok(response) => return read_whole(response, meter).await,
                Err(error) => {
                    let failure = sort_out(&error);
                    let no_reply_yet = failure == StaffApiError::Unavailable;
                    if no_reply_yet && !second_try && route.may_repeat() {
                        tracing::debug!(key = %key.tag(), "no reply from the staff API: trying once more");
                        second_try = true;
                        continue;
                    }
                    tracing::warn!(key = %key.tag(), code = failure.code(), "the staff API did not answer");
                    return Err(failure);
                }
            }
        }
    }

    /// How long a request that starts now may take: the client's own limit, or what is left of
    /// the tool call when that is less. `None` when what is left is too little to start one.
    fn time_for_a_request(&self, meter: &Meter) -> Option<Duration> {
        match meter.time_left() {
            None => Some(self.timeout),
            Some(left) if left < meter.least_for_a_request() => None,
            Some(left) => Some(left.min(self.timeout)),
        }
    }

    fn post(&self, url: &str, body: &[u8]) -> reqwest::RequestBuilder {
        self.http
            .post(url)
            .header(CONTENT_TYPE, "application/json")
            .body(body.to_vec())
    }
}

/// The tool call has used up its time: nothing more is sent for it.
fn out_of_time(key: &StaffKey) -> StaffApiError {
    tracing::warn!(key = %key.tag(), "no time left in this tool call for a staff API request");
    StaffApiError::Timeout
}

#[derive(Clone, Copy)]
enum Route<'a> {
    WhoAmI,
    Call(&'a [u8]),
    Batch(&'a [u8]),
    Change(ChangeRoute, &'a [u8]),
}

/// The addresses under `/staff/v1/changes`. There is none for approving a change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeRoute {
    Find,
    LookUp,
    Prepare,
}

impl Route<'_> {
    /// Whether the same request may be sent again when it is not known what became of the first
    /// one. A small change runs as soon as it is prepared, so preparing is sent exactly once.
    fn may_repeat(self) -> bool {
        !matches!(self, Self::Change(ChangeRoute::Prepare, _))
    }
}

/// Records on the meter how a request ended: the key was accepted, or the first failure.
fn noted<T>(meter: &Meter, answer: Result<T, StaffApiError>) -> Result<T, StaffApiError> {
    match &answer {
        Ok(_) => meter.note_verified(),
        Err(failure) => meter.note_failure(failure),
    }
    answer
}

/// A request that could not even be written. It cannot happen with the calls tools build
/// (plain JSON values, a key of the checked shape); it is an error and not a panic all the same.
fn unreadable_request() -> StaffApiError {
    StaffApiError::Unreadable { status: 0 }
}

/// Sorts a `reqwest` error into this client's own kinds and drops it: its text holds the address.
fn sort_out(error: &reqwest::Error) -> StaffApiError {
    if error.is_connect() {
        // Not connected at all, a connect timeout included.
        StaffApiError::Unavailable
    } else if error.is_timeout() {
        StaffApiError::Timeout
    } else {
        StaffApiError::Unavailable
    }
}

/// Reads a reply body to its end, up to [`MAX_REPLY_BYTES`].
async fn read_whole(
    mut response: reqwest::Response,
    meter: &Meter,
) -> Result<(u16, Vec<u8>), StaffApiError> {
    let status = response.status().as_u16();
    let announced = response
        .content_length()
        .map(|length| usize::try_from(length).unwrap_or(usize::MAX));
    if announced.is_some_and(|length| length > MAX_REPLY_BYTES) {
        return Err(StaffApiError::TooLarge);
    }
    let mut body = Vec::with_capacity(announced.unwrap_or(0));
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if body.len().saturating_add(chunk.len()) > MAX_REPLY_BYTES {
                    return Err(StaffApiError::TooLarge);
                }
                body.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(error) if error.is_timeout() => return Err(StaffApiError::Timeout),
            Err(_) => return Err(StaffApiError::Unavailable),
        }
    }
    meter.add_bytes_in(body.len());
    Ok((status, body))
}

/// The staff API's envelope. `D` is `&RawValue` for one read (the data is left for the caller's
/// own type) and `BatchData` for a batch.
#[derive(Deserialize)]
struct Envelope<D> {
    ok: bool,
    // An `Option` field may be missing without saying so.
    data: Option<D>,
    #[serde(default)]
    slice: Option<Slice>,
    #[serde(default)]
    error: Option<ErrorPart>,
}

#[derive(Deserialize)]
struct ErrorPart {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

/// A successful envelope: the data (`None` when it is `null` or missing) and the slice.
struct Opened<D> {
    data: Option<D>,
    slice: Option<Slice>,
}

/// Reads the envelope and turns a refusal into its error.
fn open<'a, D: Deserialize<'a>>(status: u16, body: &'a [u8]) -> Result<Opened<D>, StaffApiError> {
    // Two answers come without the envelope (Bun's own 413 and 400), and anything else that is
    // not this JSON is treated the same way: a general upstream error, by its status.
    let Ok(envelope) = serde_json::from_slice::<Envelope<D>>(body) else {
        return Err(StaffApiError::Unreadable { status });
    };
    let success = (200..300).contains(&status);
    match (envelope.ok, success) {
        (true, true) => Ok(Opened {
            data: envelope.data,
            slice: envelope.slice,
        }),
        (false, _) => Err(refusal(status, envelope.error)),
        (true, false) => Err(StaffApiError::Unreadable { status }),
    }
}

fn refusal(status: u16, error: Option<ErrorPart>) -> StaffApiError {
    match error {
        Some(ErrorPart {
            code: Some(code),
            message,
        }) => StaffApiError::Refused {
            status,
            code,
            message: message.unwrap_or_default(),
        },
        _ => StaffApiError::Unreadable { status },
    }
}

/// Whether a reply is the staff API's "access changed while the request ran": status 409 with
/// the code `CONFLICT`, in its envelope.
fn is_conflict(status: u16, body: &[u8]) -> bool {
    status == 409
        && matches!(
            open::<IgnoredAny>(status, body),
            Err(StaffApiError::Refused { code, .. }) if code == "CONFLICT"
        )
}

/// Reads the data of one reply as `T`, and counts the time as shaping. `None` is JSON `null`.
fn read_data<T: DeserializeOwned>(
    data: Option<&RawValue>,
    meter: &Meter,
) -> Result<T, StaffApiError> {
    let text = data.map_or("null", RawValue::get);
    // The parser's error is dropped: it can quote the value it tripped over.
    meter
        .shaping(|| serde_json::from_str::<T>(text))
        .map_err(|_| StaffApiError::Unreadable { status: 200 })
}

#[derive(Deserialize)]
struct BatchData<'a> {
    #[serde(borrow)]
    results: Vec<Item<'a>>,
}

#[derive(Deserialize)]
struct Item<'a> {
    ok: bool,
    #[serde(borrow, default)]
    data: Option<&'a RawValue>,
    #[serde(default)]
    slice: Option<Slice>,
    #[serde(default)]
    status: Option<u16>,
    #[serde(default)]
    error: Option<ErrorPart>,
}

impl Item<'_> {
    fn settle(self) -> Result<Unread, StaffApiError> {
        if self.ok {
            Ok(Unread {
                data: self.data.map(ToOwned::to_owned),
                slice: self.slice,
            })
        } else {
            Err(refusal(self.status.unwrap_or(500), self.error))
        }
    }
}

// ---------------------------------------------------------------------------------------------
// At most four requests in flight per key
// ---------------------------------------------------------------------------------------------

/// Hands out places: at most `limit` requests of one key run at a time, over all its tool
/// calls. The others wait their turn.
struct InFlight {
    limit: usize,
    keys: Mutex<HashMap<[u8; 32], Shared>>,
}

/// One key's places, and how many requests hold or wait for one. The entry goes when that
/// number reaches zero, so the map is as small as the set of keys in use right now.
struct Shared {
    places: Arc<Semaphore>,
    users: usize,
}

/// A place among a key's requests. Dropping it frees the place.
struct Place<'a> {
    // Declared in this order on purpose: the place is given back before the key is signed off.
    _permit: OwnedSemaphorePermit,
    _leave: Leave<'a>,
}

/// Signs a request off its key's entry when dropped, whether it got a place or gave up waiting.
struct Leave<'a> {
    owner: &'a InFlight,
    key: [u8; 32],
}

impl InFlight {
    fn new(limit: usize) -> Self {
        Self {
            limit,
            keys: Mutex::default(),
        }
    }

    async fn enter(&self, key: &[u8; 32]) -> Result<Place<'_>, StaffApiError> {
        let (places, leave) = {
            let mut keys = self.keys.lock().unwrap_or_else(PoisonError::into_inner);
            if !keys.contains_key(key) && keys.len() >= MAX_KEYS_IN_FLIGHT {
                return Err(StaffApiError::Busy);
            }
            let shared = keys.entry(*key).or_insert_with(|| Shared {
                places: Arc::new(Semaphore::new(self.limit)),
                users: 0,
            });
            shared.users += 1;
            (
                Arc::clone(&shared.places),
                Leave {
                    owner: self,
                    key: *key,
                },
            )
        };
        // The semaphore is never closed, so this only fails if that ever changes.
        let permit = places
            .acquire_owned()
            .await
            .map_err(|_| StaffApiError::Unavailable)?;
        Ok(Place {
            _permit: permit,
            _leave: leave,
        })
    }

    #[cfg(test)]
    fn keys_in_use(&self) -> usize {
        self.keys
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }
}

impl Drop for Leave<'_> {
    fn drop(&mut self) {
        let mut keys = self
            .owner
            .keys
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(shared) = keys.get_mut(&self.key) {
            shared.users = shared.users.saturating_sub(1);
            if shared.users == 0 {
                keys.remove(&self.key);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )]

    use serde_json::json;

    use super::*;

    #[test]
    fn the_client_names_itself_with_its_version() {
        assert_eq!(
            USER_AGENT,
            format!("olentra-admin-mcp/{}", env!("CARGO_PKG_VERSION"))
        );
    }

    #[test]
    fn a_call_sends_only_what_was_set() {
        let body = |call: Call| serde_json::to_value(call).unwrap();
        assert_eq!(
            body(Call::new("program.batches")),
            json!({ "method": "program.batches" })
        );
        assert_eq!(
            body(
                Call::new("application.list")
                    .param("page", 2)
                    .param("pageSize", 20_u64)
                    .param("facets", true)
                    .param("status", "Under Review")
                    .param_if("batch", Some("Batch 2"))
                    .param_if("schedule", None::<&str>)
                    .param("skipped", Value::Null)
            ),
            json!({
                "method": "application.list",
                "params": { "page": 2, "pageSize": 20, "facets": true, "status": "Under Review", "batch": "Batch 2" }
            })
        );
        assert_eq!(
            body(
                Call::new("application.get")
                    .param("id", "OL-1")
                    .include(Include::Notes)
                    .include(Include::Contact)
                    .include(Include::Notes)
            ),
            json!({ "method": "application.get", "params": { "id": "OL-1" }, "include": ["notes", "contact"] })
        );
        assert_eq!(
            body(Call::new("offer.extendable").slice(40, 20)),
            json!({ "method": "offer.extendable", "slice": { "offset": 40, "limit": 20 } })
        );
        let mut built = Map::new();
        built.insert("batch".to_owned(), json!("Batch 1"));
        built.insert("nothing".to_owned(), Value::Null);
        assert_eq!(
            body(Call::new("insights.staff").params(built)),
            json!({ "method": "insights.staff", "params": { "batch": "Batch 1" } })
        );
        assert_eq!(Call::new("x.y").method(), "x.y");
        assert_eq!(
            serde_json::to_value(BatchBody {
                calls: &[Call::new("a.b"), Call::new("c.d").param("id", "1")]
            })
            .unwrap(),
            json!({ "calls": [{ "method": "a.b" }, { "method": "c.d", "params": { "id": "1" } }] })
        );
    }

    fn refused(status: u16, code: &str, message: &str) -> StaffApiError {
        StaffApiError::Refused {
            status,
            code: code.to_owned(),
            message: message.to_owned(),
        }
    }

    #[test]
    fn a_refusal_is_passed_on_in_the_staff_apis_own_words() {
        let forbidden = refused(
            403,
            "FORBIDDEN",
            "Your internship staff role does not allow this action.",
        );
        assert_eq!(forbidden.code(), "FORBIDDEN");
        assert_eq!(forbidden.status(), Some(403));
        assert_eq!(
            forbidden.tool_text(),
            "FORBIDDEN: Your internship staff role does not allow this action."
        );
        assert!(!forbidden.outdates_the_cache());

        let conflict = refused(409, "CONFLICT", "Ask again.");
        assert_eq!(conflict.tool_text(), "CONFLICT: Ask again.");
        assert!(conflict.outdates_the_cache());
    }

    #[test]
    fn only_the_staff_apis_own_conflict_is_asked_for_again() {
        let conflict = br#"{"ok":false,"error":{"code":"CONFLICT","message":"Ask again."}}"#;
        assert!(is_conflict(409, conflict));
        // The same words under another status, another code under this one, and a reply that is
        // not the staff API's envelope at all.
        assert!(!is_conflict(403, conflict));
        assert!(!is_conflict(200, conflict));
        assert!(!is_conflict(
            409,
            br#"{"ok":false,"error":{"code":"ALREADY_APPLIED","message":"x"}}"#
        ));
        assert!(!is_conflict(409, b"Conflict"));
        assert!(!is_conflict(409, br#"{"ok":true,"data":{}}"#));
        assert!(!is_conflict(409, b""));
    }

    #[test]
    fn a_401_always_reads_the_same_whatever_the_staff_api_said() {
        for failure in [
            refused(
                401,
                "UNAUTHENTICATED",
                "Send a valid staff key: Authorization: Bearer osk_…",
            ),
            refused(401, "SOMETHING_ELSE", "x"),
            StaffApiError::Unreadable { status: 401 },
        ] {
            assert_eq!(failure.code(), "UNAUTHENTICATED");
            assert_eq!(
                failure.tool_text(),
                "UNAUTHENTICATED: This staff key is not valid any more: it was revoked, it expired, or its staff account was disabled. Ask an admin for a new key."
            );
            assert!(failure.outdates_the_cache());
        }
    }

    #[test]
    fn a_429_keeps_the_staff_apis_sentence() {
        let limited = refused(
            429,
            "RATE_LIMITED",
            "This key has used its 300 reads for this minute. Wait a minute, then retry.",
        );
        assert_eq!(limited.code(), "RATE_LIMITED");
        assert_eq!(
            limited.tool_text(),
            "RATE_LIMITED: This key has used its 300 reads for this minute. Wait a minute, then retry."
        );
        let bare = StaffApiError::Unreadable { status: 429 };
        assert_eq!(bare.code(), "RATE_LIMITED");
        assert!(bare.tool_text().starts_with("RATE_LIMITED: "));
        assert!(
            refused(429, "RATE_LIMITED", "  ")
                .tool_text()
                .starts_with("RATE_LIMITED: The internship backend")
        );
    }

    #[test]
    fn failures_of_the_connection_have_their_own_sentences() {
        for (failure, code) in [
            (StaffApiError::Unavailable, "STAFF_API_UNAVAILABLE"),
            (StaffApiError::Timeout, "UPSTREAM_TIMEOUT"),
            (StaffApiError::Unreadable { status: 200 }, "UPSTREAM_ERROR"),
            (StaffApiError::Unreadable { status: 500 }, "UPSTREAM_ERROR"),
            (StaffApiError::TooLarge, "RESPONSE_TOO_LARGE"),
            (StaffApiError::Busy, "RATE_LIMITED"),
        ] {
            assert_eq!(failure.code(), code);
            let text = failure.tool_text();
            assert!(text.starts_with(&format!("{code}: ")), "{text}");
            assert!(
                !text.contains("127.0.0.1") && !text.contains("http"),
                "{text}"
            );
        }
        assert_eq!(
            StaffApiError::Unavailable.tool_text(),
            "STAFF_API_UNAVAILABLE: The internship backend did not answer. Try again in a minute."
        );
        assert_eq!(StaffApiError::Unavailable.status(), None);
    }

    #[test]
    fn an_odd_code_or_message_cannot_reach_the_caller_as_it_is() {
        // Not a code: the general sentence, and the text that came with it is dropped.
        for code in [
            "",
            "forbidden",
            "FOR BIDDEN",
            "X: injected",
            &"A".repeat(41),
        ] {
            let failure = refused(400, code, "anything");
            assert_eq!(failure.code(), "UPSTREAM_ERROR", "{code:?}");
            assert_eq!(failure.tool_text(), UNREADABLE_TEXT, "{code:?}");
        }
        // A message is put on one line, scrubbed and cut.
        let noisy = refused(
            400,
            "INVALID_REQUEST",
            "line one\nline two\tcall 9876543210 or https://zoom.us/j/98765432101",
        );
        assert_eq!(
            noisy.tool_text(),
            "INVALID_REQUEST: line one line two call [phone removed] or [link removed]"
        );
        let long = refused(400, "INVALID_REQUEST", &"x".repeat(1_000));
        assert!(long.tool_text().chars().count() < 450);
        assert!(long.tool_text().ends_with(shape::CUT_MARKER));
        assert_eq!(
            refused(404, "NOT_FOUND", "").tool_text(),
            "NOT_FOUND: The internship backend refused this."
        );
    }

    fn opened(status: u16, body: &str) -> Result<(Option<String>, Option<Slice>), StaffApiError> {
        open::<&RawValue>(status, body.as_bytes())
            .map(|opened| (opened.data.map(|raw| raw.get().to_owned()), opened.slice))
    }

    #[test]
    fn the_envelope_is_read_strictly() {
        assert_eq!(
            opened(200, r#"{"ok":true,"data":{"items":[1,2]}}"#),
            Ok((Some(r#"{"items":[1,2]}"#.to_owned()), None))
        );
        assert_eq!(
            opened(
                200,
                r#"{"ok":true,"data":[1],"slice":{"offset":20,"limit":10,"total":57}}"#
            ),
            Ok((
                Some("[1]".to_owned()),
                Some(Slice {
                    offset: 20,
                    limit: 10,
                    total: 57
                })
            ))
        );
        // `null` data and no data at all are the same: nothing.
        assert_eq!(opened(200, r#"{"ok":true,"data":null}"#), Ok((None, None)));
        assert_eq!(opened(200, r#"{"ok":true}"#), Ok((None, None)));

        assert_eq!(
            opened(
                403,
                r#"{"ok":false,"error":{"code":"TEST_SCOPE","message":"Test data only."}}"#
            ),
            Err(refused(403, "TEST_SCOPE", "Test data only."))
        );
        // A refusal is a refusal even when the status says otherwise.
        assert_eq!(
            opened(
                200,
                r#"{"ok":false,"error":{"code":"NOT_FOUND","message":"Gone."}}"#
            ),
            Err(refused(200, "NOT_FOUND", "Gone."))
        );
        for (status, body) in [
            (413, "Payload Too Large"),
            (400, ""),
            (502, "<html>Bad gateway</html>"),
            (200, "[]"),
            (200, r#"{"data":{}}"#),
            (200, r#"{"ok":"yes","data":{}}"#),
            (500, r#"{"ok":false}"#),
            (500, r#"{"ok":false,"error":{"message":"no code"}}"#),
            (500, r#"{"ok":true,"data":{}}"#),
            (200, r#"{"ok":true,"data":{},"slice":"all"}"#),
            (200, r#"{"ok":true,"data":{"cut off":"#),
        ] {
            assert_eq!(
                opened(status, body),
                Err(StaffApiError::Unreadable { status }),
                "{status} {body}"
            );
        }
    }

    #[test]
    fn whoami_is_read_into_what_decisions_need() {
        let meter = Meter::new();
        let read = |value: Value| {
            let text = value.to_string();
            let raw: &RawValue = serde_json::from_str(&text).unwrap();
            read_data::<WhoAmIReply>(Some(raw), &meter)
                .ok()
                .and_then(WhoAmI::from_reply)
        };
        let full = json!({
            "key": { "id": "STK-1", "label": "Laptop", "scope": "real", "readOnly": true, "expiresAt": "2027-01-01T00:00:00.000Z" },
            "staff": { "name": "Meera Nair", "role": "reviewer", "roleName": "Reviewer", "admin": false, "mentoring": true, "permissions": ["applications.read"] },
            "methods": ["application.list", "program.batches"],
            "today": "2026-12-25",
            "now": "2026-12-25T06:00:00.000Z",
            "limits": { "maxBatch": 16 }
        });
        let who = read(full.clone()).unwrap();
        assert_eq!(who.name, "Meera Nair");
        assert_eq!(who.role, "reviewer");
        assert_eq!(who.role_name.as_deref(), Some("Reviewer"));
        assert!(!who.admin && who.mentoring && !who.test_mode);
        assert_eq!(who.key_label.as_deref(), Some("Laptop"));
        assert_eq!(who.key_scope, "real");
        assert_eq!(
            who.key_expires_at.as_deref(),
            Some("2027-01-01T00:00:00.000Z")
        );
        assert_eq!(who.today.to_string(), "2026-12-25");
        assert!(who.has("applications.read") && !who.has("interns.read"));
        assert!(who.may_call("application.list") && !who.may_call("intern.list"));

        // An admin has every permission, but only the methods the staff API lists.
        let mut admin = full.clone();
        admin["staff"]["admin"] = json!(true);
        admin["staff"]["permissions"] = json!([]);
        admin["key"]["scope"] = json!("test");
        admin["key"]["expiresAt"] = Value::Null;
        admin["staff"]["roleName"] = Value::Null;
        let who = read(admin).unwrap();
        assert!(who.has("interns.read") && who.test_mode);
        assert!(!who.may_call("intern.list"));
        assert!(who.key_expires_at.is_none() && who.role_name.is_none());

        // A scope this server does not know is treated as Test mode, never as real data.
        let mut odd = full.clone();
        odd["key"]["scope"] = json!("sandbox");
        assert!(read(odd).unwrap().test_mode);

        // What a decision rests on is never guessed.
        for missing in [
            "/staff/admin",
            "/staff/permissions",
            "/methods",
            "/key/scope",
            "/key",
            "/staff",
        ] {
            let mut broken = full.clone();
            let (parent, field) = missing.rsplit_once('/').unwrap();
            let holder = if parent.is_empty() {
                &mut broken
            } else {
                broken.pointer_mut(parent).unwrap()
            };
            holder.as_object_mut().unwrap().remove(field);
            assert!(read(broken).is_none(), "{missing} is missing");
        }
        let mut wrong_type = full.clone();
        wrong_type["staff"]["admin"] = json!("yes");
        assert!(read(wrong_type).is_none());
        assert!(read(json!([1, 2, 3])).is_none());

        // What is only shown may be missing.
        let mut bare = full;
        for path in [
            "/key/label",
            "/key/expiresAt",
            "/staff/name",
            "/staff/role",
            "/staff/mentoring",
            "/today",
            "/now",
        ] {
            let (parent, field) = path.rsplit_once('/').unwrap();
            let holder = if parent.is_empty() {
                &mut bare
            } else {
                bare.pointer_mut(parent).unwrap()
            };
            holder.as_object_mut().unwrap().remove(field);
        }
        let who = read(bare).unwrap();
        assert_eq!((who.name.as_str(), who.role.as_str()), ("", ""));
        assert!(who.key_label.is_none() && who.now.is_none() && !who.mentoring);
        // Without the staff API's date, this machine's clock is used: today or, around
        // midnight, the day next to it.
        assert!(who.today.days_until(Day::now_in_india()).abs() <= 1);
    }

    #[test]
    fn the_whoami_keep_list_reads_whatever_it_is_sent() {
        shape::assert_tolerant::<WhoAmIReply>(
            r#"{
                "key": { "id": "STK-1", "label": "Laptop", "scope": "real", "readOnly": true, "expiresAt": "2027-01-01T00:00:00.000Z" },
                "staff": { "name": "Meera Nair", "role": "reviewer", "roleName": "Reviewer", "admin": false, "mentoring": true, "permissions": ["applications.read"] },
                "methods": ["application.list"],
                "today": "2026-12-25",
                "now": "2026-12-25T06:00:00.000Z",
                "limits": { "maxBatch": 16 }
            }"#,
        );
    }

    #[tokio::test]
    async fn a_key_never_has_more_than_its_places_and_the_rest_wait_their_turn() {
        let in_flight = Arc::new(InFlight::new(2));
        let key = [1_u8; 32];

        let first = in_flight.enter(&key).await.unwrap();
        let second = in_flight.enter(&key).await.unwrap();
        let waiting = {
            let in_flight = Arc::clone(&in_flight);
            tokio::spawn(async move {
                let _place = in_flight.enter(&key).await.unwrap();
            })
        };
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(!waiting.is_finished(), "the third request waits");

        // Another key is not held up.
        let other = tokio::time::timeout(Duration::from_millis(200), in_flight.enter(&[2; 32]))
            .await
            .expect("another key has its own places")
            .unwrap();
        assert_eq!(in_flight.keys_in_use(), 2);
        drop(other);
        assert_eq!(in_flight.keys_in_use(), 1);

        drop(first);
        tokio::time::timeout(Duration::from_secs(1), waiting)
            .await
            .expect("a freed place goes to the one waiting")
            .unwrap();
        drop(second);
        assert_eq!(
            in_flight.keys_in_use(),
            0,
            "an idle key leaves nothing behind"
        );
    }

    #[tokio::test]
    async fn giving_up_the_wait_leaves_nothing_behind() {
        let in_flight = Arc::new(InFlight::new(1));
        let key = [3_u8; 32];
        let held = in_flight.enter(&key).await.unwrap();

        // A tool call that is cancelled while it waits for a place.
        let gave_up = tokio::time::timeout(Duration::from_millis(30), in_flight.enter(&key)).await;
        assert!(gave_up.is_err());
        assert_eq!(in_flight.keys_in_use(), 1);

        drop(held);
        assert_eq!(in_flight.keys_in_use(), 0);
        // And the place is free again.
        let again = tokio::time::timeout(Duration::from_millis(200), in_flight.enter(&key)).await;
        assert!(again.is_ok());
    }

    #[tokio::test]
    async fn the_number_of_keys_in_flight_is_bounded() {
        let in_flight = InFlight::new(1);
        let key = |number: usize| {
            let mut bytes = [0_u8; 32];
            bytes[..8].copy_from_slice(&number.to_be_bytes());
            bytes
        };
        let mut held = Vec::new();
        for number in 0..MAX_KEYS_IN_FLIGHT {
            held.push(in_flight.enter(&key(number)).await.unwrap());
        }
        assert!(matches!(
            in_flight.enter(&key(MAX_KEYS_IN_FLIGHT)).await,
            Err(StaffApiError::Busy)
        ));
        held.pop();
        assert!(in_flight.enter(&key(MAX_KEYS_IN_FLIGHT)).await.is_ok());
    }
}
