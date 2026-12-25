//! What one tool call works with: [`Ctx`], the one argument every tool takes.
//!
//! ```text
//! #[tool(name = "my_tool", ...)]
//! async fn my_tool(&self, ctx: Ctx, Parameters(args): Parameters<MyArgs>) -> CallToolResult {
//!     common::finished(answer(&ctx, args).await)
//! }
//!
//! async fn answer(ctx: &Ctx, args: MyArgs) -> ToolResult {
//!     let who = ctx.who().await?;                       // who the key acts as (cached 30 s)
//!     let reply = ctx.call::<MyReply>(Call::new("x.list").param("page", 1)).await?;
//!     ...
//! }
//! ```
//!
//! `Ctx` bundles the caller's staff key, the staff API client, the cache and the [`Meter`] of
//! this call. A tool never touches those directly, and that is the point:
//!
//! - every staff API request goes out with the caller's own key and is counted and timed;
//! - anything served from the cache is recorded, and the guard in `server.rs` lets no answer
//!   leave that used the cache unless this same call also made a successful, authenticated
//!   request (so a revoked key fails at once);
//! - what the staff API says about the key (no longer valid, access changed) clears the cache.

use std::{
    sync::{
        Arc, Mutex, OnceLock, PoisonError,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use rmcp::{
    ErrorData,
    handler::server::{common::FromContextPart, tool::ToolCallContext},
};
use serde::de::DeserializeOwned;

use crate::{
    auth::StaffKey,
    cache::{Cache, Slot},
    server::{AdminMcp, staff_key},
    staff_api::{BatchReplies, Call, ChangeRoute, Reply, StaffApi, StaffApiError, WhoAmI},
};

/// What one tool call did: the numbers for its log line, and the facts the guard checks before
/// the answer leaves. The guard creates it, the staff API client and [`Ctx`] write to it.
pub struct Meter {
    started: Instant,
    /// How long the tool call may take, from `started`. `None` for a meter no tool call owns.
    time: Option<Duration>,
    /// Microseconds after `started`; [`NOT_YET`] until the first request goes out.
    first_send_us: AtomicU64,
    last_reply_us: AtomicU64,
    upstream_calls: AtomicU32,
    bytes_in: AtomicU64,
    shape_us: AtomicU64,
    cache_hit: AtomicBool,
    verified: AtomicBool,
    tripped: AtomicBool,
    /// The staff API said that the person's access changed, and nobody has acted on it yet.
    conflict: AtomicBool,
    first_failure: Mutex<Option<StaffApiError>>,
}

const NOT_YET: u64 = u64::MAX;

/// With less than this left of a tool call, no staff API request is started: it would be cut
/// off before its reply could be read. A tool call with very little time (a test) gets a tenth
/// of its time instead.
const LEAST_FOR_A_REQUEST: Duration = Duration::from_secs(1);

impl Meter {
    /// A meter without a time limit of its own: for the staff API client used on its own.
    pub fn new() -> Self {
        Self {
            started: Instant::now(),
            time: None,
            first_send_us: AtomicU64::new(NOT_YET),
            last_reply_us: AtomicU64::new(0),
            upstream_calls: AtomicU32::new(0),
            bytes_in: AtomicU64::new(0),
            shape_us: AtomicU64::new(0),
            cache_hit: AtomicBool::new(false),
            verified: AtomicBool::new(false),
            tripped: AtomicBool::new(false),
            conflict: AtomicBool::new(false),
            first_failure: Mutex::new(None),
        }
    }

    /// The meter of one tool call, which has `time` from now for everything it asks of the staff
    /// API.
    ///
    /// A tool makes several requests one after another (who the key is, the batches, a list, a
    /// batch of reads), and each of them alone may take as long as the client allows. Without
    /// one limit for all of them, a slow staff API would be answered by the gate's 504, which
    /// no MCP client can read, instead of by a tool error. The staff API client asks
    /// [`Meter::time_left`] before every request and never lets one run past the end.
    pub fn for_call(time: Duration) -> Self {
        Self {
            time: Some(time),
            ..Self::new()
        }
    }

    /// How much of the tool call's time is left. `None`: this meter has no limit.
    pub fn time_left(&self) -> Option<Duration> {
        self.time
            .map(|time| time.saturating_sub(self.started.elapsed()))
    }

    /// The least time that must be left for a staff API request to be started at all.
    pub fn least_for_a_request(&self) -> Duration {
        match self.time {
            Some(time) => LEAST_FOR_A_REQUEST.min(time / 10),
            None => Duration::ZERO,
        }
    }

    fn now_us(&self) -> u64 {
        micros(self.started.elapsed())
    }

    /// Marks the time one staff API request takes, from now until the returned value is
    /// dropped. Waiting for a free place among the key's requests counts as well.
    pub fn upstream(&self) -> Upstream<'_> {
        // Only the first request of the call sets the start.
        let _ = self.first_send_us.compare_exchange(
            NOT_YET,
            self.now_us(),
            Ordering::Relaxed,
            Ordering::Relaxed,
        );
        Upstream(self)
    }

    /// One HTTP request was sent to the staff API (a second try counts again).
    pub fn count_upstream_call(&self) {
        self.upstream_calls.fetch_add(1, Ordering::Relaxed);
    }

    /// The staff API sent this many bytes of reply body.
    pub fn add_bytes_in(&self, bytes: usize) {
        self.bytes_in
            .fetch_add(u64::try_from(bytes).unwrap_or(u64::MAX), Ordering::Relaxed);
    }

    /// Runs `work` and counts the time it takes as shaping: reading a reply into keep-list
    /// structs, building the answer, the scrub and the tripwire.
    pub fn shaping<R>(&self, work: impl FnOnce() -> R) -> R {
        let started = Instant::now();
        let result = work();
        self.shape_us
            .fetch_add(micros(started.elapsed()), Ordering::Relaxed);
        result
    }

    /// Something in this call's answer came from the cache.
    pub fn note_cache_hit(&self) {
        self.cache_hit.store(true, Ordering::Relaxed);
    }

    /// The staff API accepted the key in this call: a 2xx reply with `"ok": true`.
    pub fn note_verified(&self) {
        self.verified.store(true, Ordering::Relaxed);
    }

    /// A staff API request of this call failed. The first failure is kept.
    pub fn note_failure(&self, failure: &StaffApiError) {
        let mut first = self
            .first_failure
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if first.is_none() {
            *first = Some(failure.clone());
        }
    }

    /// The staff API answered 409 `CONFLICT`: the staff member's access changed while a request
    /// of this call ran. The client asks once more on its own; this only records that what is
    /// cached for the key is out of date.
    pub fn note_conflict(&self) {
        self.conflict.store(true, Ordering::Relaxed);
    }

    /// Whether a conflict was recorded since this was last asked. Asking clears it.
    pub fn take_conflict(&self) -> bool {
        self.conflict.swap(false, Ordering::Relaxed)
    }

    /// The tripwire stopped this call's answer.
    pub fn note_tripwire(&self) {
        self.tripped.store(true, Ordering::Relaxed);
    }

    pub fn cache_hit(&self) -> bool {
        self.cache_hit.load(Ordering::Relaxed)
    }

    pub fn verified(&self) -> bool {
        self.verified.load(Ordering::Relaxed)
    }

    pub fn tripped(&self) -> bool {
        self.tripped.load(Ordering::Relaxed)
    }

    pub fn first_failure(&self) -> Option<StaffApiError> {
        self.first_failure
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// From the first request sent to the staff API to its last reply, in microseconds.
    pub fn upstream_us(&self) -> u64 {
        match self.first_send_us.load(Ordering::Relaxed) {
            NOT_YET => 0,
            first => self
                .last_reply_us
                .load(Ordering::Relaxed)
                .saturating_sub(first),
        }
    }

    pub fn upstream_calls(&self) -> u32 {
        self.upstream_calls.load(Ordering::Relaxed)
    }

    pub fn bytes_in(&self) -> u64 {
        self.bytes_in.load(Ordering::Relaxed)
    }

    pub fn shape_us(&self) -> u64 {
        self.shape_us.load(Ordering::Relaxed)
    }
}

impl Default for Meter {
    fn default() -> Self {
        Self::new()
    }
}

fn micros(time: Duration) -> u64 {
    u64::try_from(time.as_micros()).unwrap_or(u64::MAX)
}

/// One staff API request in flight; see [`Meter::upstream`]. Dropping it marks the end, also
/// when the tool call is cancelled halfway.
pub struct Upstream<'a>(&'a Meter);

impl Drop for Upstream<'_> {
    fn drop(&mut self) {
        self.0
            .last_reply_us
            .fetch_max(self.0.now_us(), Ordering::Relaxed);
    }
}

/// The one argument every tool takes. See the module comment.
pub struct Ctx {
    key: StaffKey,
    api: Arc<StaffApi>,
    cache: Arc<Cache>,
    meter: Arc<Meter>,
    /// The staff member, once this call has asked for it.
    who: OnceLock<Arc<WhoAmI>>,
}

impl Ctx {
    pub fn new(key: StaffKey, api: Arc<StaffApi>, cache: Arc<Cache>, meter: Arc<Meter>) -> Self {
        Self {
            key,
            api,
            cache,
            meter,
            who: OnceLock::new(),
        }
    }

    /// Which staff member and role the key acts as, what they may read, whether it is a
    /// Test-mode key, and today's date in India. Served from the cache when it holds an answer
    /// younger than 30 seconds.
    ///
    /// Decide what a role may see from this, before calling anything (`Section::refusal` in
    /// `tools::common`). The staff API decides again on every request, so a stale answer can
    /// only make this server refuse or ask for too much, never show too much.
    pub async fn who(&self) -> Result<Arc<WhoAmI>, StaffApiError> {
        if let Some(known) = self.who.get() {
            return Ok(Arc::clone(known));
        }
        if let Some(cached) = self.cache.get::<WhoAmI>(self.key.digest(), &Slot::WhoAmI) {
            self.meter.note_cache_hit();
            return Ok(Arc::clone(self.who.get_or_init(|| cached)));
        }
        self.who_fresh().await
    }

    /// The same, always asked from the staff API. For the `whoami` tool, whose answer is about
    /// the key itself.
    pub async fn who_fresh(&self) -> Result<Arc<WhoAmI>, StaffApiError> {
        let fresh = Arc::new(self.settle(self.api.whoami(&self.key, &self.meter).await)?);
        self.cache
            .put(self.key.digest(), Slot::WhoAmI, Arc::clone(&fresh));
        // A second look inside one tool call sees the same person as the first.
        Ok(Arc::clone(self.who.get_or_init(|| fresh)))
    }

    /// One read. `T` is the keep-list struct for the reply (see `shape::keep!`).
    pub async fn call<T: DeserializeOwned>(&self, call: Call) -> Result<Reply<T>, StaffApiError> {
        self.settle(self.api.call(&self.key, call, &self.meter).await)
    }

    /// Several reads in one request. Prefer this to several [`Ctx::call`]s: it is one round
    /// trip. The replies are taken in the order of the calls, each with its own type:
    /// `replies.take::<A>()`, then `replies.take::<B>()`. One read failing does not fail the
    /// others; `Err` here means the request as a whole failed.
    pub async fn batch(&self, calls: Vec<Call>) -> Result<BatchReplies, StaffApiError> {
        self.settle(self.api.batch(&self.key, calls, &self.meter).await)
    }

    /// One request to `/changes`: see [`StaffApi::change`].
    pub async fn change<T: DeserializeOwned>(
        &self,
        route: ChangeRoute,
        body: &serde_json::Value,
    ) -> Result<T, StaffApiError> {
        self.settle(self.api.change(&self.key, route, body, &self.meter).await)
    }

    /// The value in `slot` for this key: from the cache when it is there, otherwise from `fetch`,
    /// whose success is stored for 30 seconds. Failures are never stored.
    ///
    /// Only for what [`Slot`] lists. A value from the cache is recorded, and the answer of this
    /// call is held back unless the call also makes a successful staff API request.
    pub async fn cached<T, F>(&self, slot: Slot, fetch: F) -> Result<Arc<T>, StaffApiError>
    where
        T: Send + Sync + 'static,
        F: Future<Output = Result<T, StaffApiError>>,
    {
        if let Some(cached) = self.cache.get::<T>(self.key.digest(), &slot) {
            self.meter.note_cache_hit();
            return Ok(cached);
        }
        let fresh = Arc::new(fetch.await?);
        self.cache.put(self.key.digest(), slot, Arc::clone(&fresh));
        Ok(fresh)
    }

    /// This call's meter. Tools need it only to hand to `Answer::finish`.
    pub fn meter(&self) -> &Meter {
        &self.meter
    }

    /// The key's tag for a log line. The key itself never leaves this struct.
    pub fn key_tag(&self) -> crate::auth::KeyTag {
        self.key.tag()
    }

    /// When the staff API says the key is no longer valid, or that the person's access has
    /// changed, nothing cached for the key may be used again. The second is also true when the
    /// client asked once more after a conflict and that request went through.
    fn settle<T>(&self, result: Result<T, StaffApiError>) -> Result<T, StaffApiError> {
        let access_changed = self.meter.take_conflict();
        let refused_for_good = result
            .as_ref()
            .is_err_and(StaffApiError::outdates_the_cache);
        if access_changed || refused_for_good {
            self.cache.forget(self.key.digest());
        }
        result
    }
}

/// Lets a tool take the context as a plain argument: `async fn my_tool(&self, ctx: Ctx, ...)`.
impl FromContextPart<ToolCallContext<'_, AdminMcp>> for Ctx {
    fn from_context_part(context: &mut ToolCallContext<'_, AdminMcp>) -> Result<Self, ErrorData> {
        let request = context.request_context();
        let key = staff_key(request)?;
        // The guard around every tool call puts the meter there. A call that did not come
        // through it still works; it is only not counted in a log line.
        let meter = request
            .extensions
            .get::<Arc<Meter>>()
            .cloned()
            .unwrap_or_default();
        Ok(Self::new(
            key,
            context.service.staff_api(),
            context.service.cache(),
            meter,
        ))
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

    use super::*;

    #[test]
    fn a_new_meter_has_seen_nothing() {
        let meter = Meter::new();
        assert_eq!(meter.upstream_us(), 0);
        assert_eq!(meter.upstream_calls(), 0);
        assert_eq!(meter.bytes_in(), 0);
        assert_eq!(meter.shape_us(), 0);
        assert!(!meter.cache_hit());
        assert!(!meter.verified());
        assert!(!meter.tripped());
        assert!(!meter.take_conflict());
        assert!(meter.first_failure().is_none());
        // And it has no time limit of its own.
        assert_eq!(meter.time_left(), None);
        assert_eq!(meter.least_for_a_request(), Duration::ZERO);
    }

    #[test]
    fn a_tool_calls_meter_knows_how_much_time_is_left() {
        let meter = Meter::for_call(Duration::from_secs(27));
        let left = meter.time_left().unwrap();
        assert!(
            left <= Duration::from_secs(27) && left > Duration::from_secs(26),
            "{left:?}"
        );
        // Below a second, a request is not worth starting.
        assert_eq!(meter.least_for_a_request(), Duration::from_secs(1));

        // A call with very little time: a tenth of it, and nothing below zero once it is over.
        let short = Meter::for_call(Duration::from_millis(40));
        assert_eq!(short.least_for_a_request(), Duration::from_millis(4));
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(short.time_left(), Some(Duration::ZERO));
    }

    #[test]
    fn upstream_time_runs_from_the_first_send_to_the_last_reply() {
        let meter = Meter::new();
        std::thread::sleep(Duration::from_millis(5));
        {
            let _first = meter.upstream();
            std::thread::sleep(Duration::from_millis(10));
        }
        let after_one = meter.upstream_us();
        assert!((10_000..1_000_000).contains(&after_one), "{after_one}");

        // The pause between two requests is part of the span; the time before the first is not.
        std::thread::sleep(Duration::from_millis(10));
        {
            let _second = meter.upstream();
            std::thread::sleep(Duration::from_millis(10));
        }
        let after_two = meter.upstream_us();
        assert!(
            after_two >= after_one + 20_000,
            "{after_one} then {after_two}"
        );
        assert!(after_two < micros(meter.started.elapsed()));
    }

    #[test]
    fn counters_add_up_and_the_first_failure_is_the_one_kept() {
        let meter = Meter::new();
        meter.count_upstream_call();
        meter.count_upstream_call();
        meter.add_bytes_in(1_000);
        meter.add_bytes_in(24);
        assert_eq!(meter.upstream_calls(), 2);
        assert_eq!(meter.bytes_in(), 1_024);

        let answer = meter.shaping(|| {
            std::thread::sleep(Duration::from_millis(5));
            42
        });
        assert_eq!(answer, 42);
        assert!(meter.shape_us() >= 5_000);

        meter.note_failure(&StaffApiError::Timeout);
        meter.note_failure(&StaffApiError::Unavailable);
        assert_eq!(meter.first_failure(), Some(StaffApiError::Timeout));

        meter.note_cache_hit();
        meter.note_verified();
        meter.note_tripwire();
        assert!(meter.cache_hit() && meter.verified() && meter.tripped());

        // A conflict is acted on once.
        meter.note_conflict();
        assert!(meter.take_conflict());
        assert!(!meter.take_conflict());
    }
}
