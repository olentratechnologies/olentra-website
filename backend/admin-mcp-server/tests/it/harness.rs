//! Starts the real application for a test, in front of a stand-in for the staff API.
//!
//! - [`TestServer`]: the real router on `127.0.0.1:0`, a generated key, and helpers to call a
//!   tool over plain HTTP.
//! - [`StandIn`]: a small staff API on `127.0.0.1:0`. It checks requests the way the real one
//!   does (key, Host, no Origin, content type, the strict request shape), records every request
//!   it gets, and answers each method with what the test told it to ([`StandIn::answer`]).
//! - [`RawUpstream`]: a bare TCP listener for the cases an HTTP server cannot play, such as
//!   closing a connection without answering.
//!
//! Nothing here reads the environment or a real key, and nothing touches a database.

use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, AtomicUsize, Ordering},
    },
    time::Duration,
};

use axum::{
    Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri, header},
    response::Response,
};
use olentra_admin_mcp::{Config, build_app, serve};
use serde_json::{Map, Value, json};
#[cfg(feature = "spike")]
use sha2::{Digest, Sha256};
use tokio::{net::TcpListener, sync::oneshot};

/// The protocol version that has no handshake and no sessions.
pub const MODERN: &str = "2026-07-28";

/// A running server on a port of its own, and a key to call it with.
pub struct TestServer {
    /// `http://127.0.0.1:<port>`
    pub base_url: String,
    pub port: u16,
    /// A generated, well-formed staff key. It names nobody.
    pub key: String,
    /// The stand-in staff API this server talks to (unless the test pointed it elsewhere).
    pub staff: StandIn,
    client: reqwest::Client,
    next_id: AtomicU32,
    stop: Option<oneshot::Sender<()>>,
}

static NEXT_KEY: AtomicU32 = AtomicU32::new(1);

/// `osk_` plus 43 characters: the right shape, and never a real key.
pub fn generated_key() -> String {
    let number = NEXT_KEY.fetch_add(1, Ordering::Relaxed);
    format!("osk_{number:a>43}")
}

/// The log tag the server should derive from `key`, worked out here on its own.
#[cfg(feature = "spike")]
pub fn tag_of(key: &str) -> String {
    Sha256::digest(key.as_bytes())
        .iter()
        .take(6)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A client that ignores any proxy settings of the machine it runs on.
pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().unwrap()
}

/// A hand-written fixture from `tests/fixtures`, as JSON.
pub fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{path}: {error}"));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{path} is not JSON: {error}"))
}

impl TestServer {
    pub async fn start() -> Self {
        Self::start_with(|_| {}).await
    }

    /// Starts a server after `adjust` has changed the settings it wants to test. The stand-in
    /// staff API is already running by then and `config.staff_api_url` points at it.
    pub async fn start_with(adjust: impl FnOnce(&mut Config)) -> Self {
        let key = generated_key();
        let staff = StandIn::start(&key).await;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let mut config = Config::local(port);
        config.staff_api_url = staff.base_url.clone();
        // High enough that only the tests about limits reach them.
        config.requests_per_minute = 100_000;
        config.calls_per_minute = 100_000;
        adjust(&mut config);

        let app = build_app(config).unwrap();
        let (stop, stopped) = oneshot::channel::<()>();
        tokio::spawn(async move {
            serve(listener, app, async move {
                let _ = stopped.await;
            })
            .await
            .unwrap();
        });

        Self {
            base_url: format!("http://127.0.0.1:{port}"),
            port,
            key,
            staff,
            client: http_client(),
            next_id: AtomicU32::new(1),
            stop: Some(stop),
        }
    }

    pub fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base_url)
    }

    pub fn mcp_url(&self) -> String {
        self.url("/mcp")
    }

    pub fn bearer(&self) -> String {
        format!("Bearer {}", self.key)
    }

    #[cfg(feature = "spike")]
    pub fn key_tag(&self) -> String {
        tag_of(&self.key)
    }

    /// A POST to the MCP endpoint with this server's key and the headers every MCP client sends.
    /// The body and any protocol headers are up to the caller.
    pub fn post(&self, client: &reqwest::Client) -> reqwest::RequestBuilder {
        client
            .post(self.mcp_url())
            .header("Authorization", self.bearer())
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
    }

    /// A request in the older form: no `MCP-Protocol-Version` header, no `_meta`.
    pub fn post_legacy(&self, client: &reqwest::Client, body: &Value) -> reqwest::RequestBuilder {
        self.post(client).body(body.to_string())
    }

    /// A request in the 2026-07-28 form: the version and method (and for a tool call the tool
    /// name) repeated in headers, and the client's identity inside `params._meta`.
    pub fn post_modern(
        &self,
        client: &reqwest::Client,
        id: u64,
        method: &str,
        params: Value,
    ) -> reqwest::RequestBuilder {
        let mut params = params;
        params["_meta"] = modern_meta();
        let mut request = self
            .post(client)
            .header("MCP-Protocol-Version", MODERN)
            .header("Mcp-Method", method);
        if method == "tools/call" {
            request = request.header("Mcp-Name", params["name"].as_str().unwrap());
        }
        let body =
            serde_json::json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        request.body(body.to_string())
    }

    /// Calls a tool in the older form and returns what it answered.
    pub async fn call(&self, tool: &str, arguments: Value) -> ToolReply {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let body = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": tool, "arguments": arguments }
        });
        let response = self.post_legacy(&self.client, &body).send().await.unwrap();
        ToolReply::read(response, u64::from(id)).await
    }

    /// Calls a tool in the 2026-07-28 form.
    pub async fn call_modern(&self, tool: &str, arguments: Value) -> ToolReply {
        let id = u64::from(self.next_id.fetch_add(1, Ordering::Relaxed));
        let params = json!({ "name": tool, "arguments": arguments });
        let response = self
            .post_modern(&self.client, id, "tools/call", params)
            .send()
            .await
            .unwrap();
        ToolReply::read(response, id).await
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}

/// What a tool call answered: one text block, as a result or as a tool error.
#[derive(Debug, Clone)]
pub struct ToolReply {
    pub is_error: bool,
    pub text: String,
}

impl ToolReply {
    async fn read(response: reqwest::Response, id: u64) -> Self {
        let body = json_reply(response, 200).await;
        assert_eq!(body["id"], id, "{body}");
        assert!(body.get("error").is_none(), "a protocol error: {body}");
        let content = body["result"]["content"].as_array().unwrap();
        assert_eq!(content.len(), 1, "one text block: {body}");
        assert_eq!(content[0]["type"], "text", "{body}");
        Self {
            is_error: body["result"]["isError"].as_bool().unwrap(),
            text: content[0]["text"].as_str().unwrap().to_owned(),
        }
    }

    /// The answer of a successful call, as JSON. It must be one compact JSON object.
    pub fn json(&self) -> Value {
        assert!(!self.is_error, "the tool failed: {}", self.text);
        let value: Value = serde_json::from_str(&self.text)
            .unwrap_or_else(|error| panic!("not JSON ({error}): {}", self.text));
        assert!(value.is_object(), "{}", self.text);
        assert_eq!(
            serde_json::to_string(&value).unwrap().len(),
            self.text.len(),
            "the answer is compact JSON"
        );
        value
    }

    /// The text of a failed call. It must start with a code.
    pub fn error(&self) -> &str {
        assert!(self.is_error, "the tool answered: {}", self.text);
        let code = self.text.split(": ").next().unwrap();
        assert!(
            !code.is_empty()
                && code
                    .bytes()
                    .all(|byte| byte.is_ascii_uppercase() || byte == b'_'),
            "a tool error starts with a code: {}",
            self.text
        );
        &self.text
    }
}

/// What a 2026-07-28 client puts into `params._meta` of every request.
pub fn modern_meta() -> Value {
    serde_json::json!({
        "io.modelcontextprotocol/protocolVersion": MODERN,
        "io.modelcontextprotocol/clientInfo": { "name": "raw-http-test", "version": "0" },
        "io.modelcontextprotocol/clientCapabilities": {}
    })
}

/// Checks the status and the JSON content type, then returns the body.
pub async fn json_reply(response: reqwest::Response, expected_status: u16) -> Value {
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get("content-type")
        .map(|value| value.to_str().unwrap().to_owned());
    let text = response.text().await.unwrap();
    assert_eq!(status, expected_status, "unexpected status, body: {text}");
    assert_eq!(
        content_type.as_deref(),
        Some("application/json"),
        "the reply must be plain JSON, body: {text}"
    );
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("body is not JSON ({error}): {text}"))
}

// ---------------------------------------------------------------------------------------------
// The stand-in staff API
// ---------------------------------------------------------------------------------------------

/// The name [`StandIn::answer`] takes for `GET /staff/v1/whoami`.
pub const WHOAMI: &str = "whoami";

/// One request the stand-in received.
#[derive(Debug, Clone)]
pub struct Seen {
    /// `GET` or `POST`.
    pub verb: String,
    /// For example `/staff/v1/call`.
    pub path: String,
    /// The Authorization header exactly as it arrived.
    pub authorization: Option<String>,
    pub host: Option<String>,
    pub has_origin: bool,
    pub content_type: Option<String>,
    pub user_agent: Option<String>,
    /// The parsed JSON body of a POST.
    pub body: Option<Value>,
}

impl Seen {
    /// The single call of a `/call` request, or the calls of a `/batch` request.
    pub fn calls(&self) -> Vec<Value> {
        match (self.path.as_str(), &self.body) {
            ("/staff/v1/call", Some(body)) => vec![body.clone()],
            ("/staff/v1/batch", Some(body)) => {
                body["calls"].as_array().cloned().unwrap_or_default()
            }
            _ => Vec::new(),
        }
    }
}

/// What the stand-in answers for one method.
#[derive(Debug, Clone)]
pub struct Answer {
    status: u16,
    body: AnswerBody,
    delay: Duration,
}

#[derive(Debug, Clone)]
enum AnswerBody {
    /// `{ "ok": true, "data": ..., "slice"?: ... }`
    Data { data: Value, slice: Option<Value> },
    /// `{ "ok": false, "error": { "code", "message" } }`
    Refusal { code: String, message: String },
    /// Sent exactly as written, with this content type.
    Raw { text: String, content_type: String },
}

impl Answer {
    /// A success with this data.
    pub fn data(data: Value) -> Self {
        Self {
            status: 200,
            body: AnswerBody::Data { data, slice: None },
            delay: Duration::ZERO,
        }
    }

    /// A success with the fixture `tests/fixtures/<name>.json` as its data.
    pub fn fixture(name: &str) -> Self {
        Self::data(fixture(name))
    }

    /// A success of a sliced list.
    pub fn sliced(data: Value, offset: u64, limit: u64, total: u64) -> Self {
        Self {
            status: 200,
            body: AnswerBody::Data {
                data,
                slice: Some(json!({ "offset": offset, "limit": limit, "total": total })),
            },
            delay: Duration::ZERO,
        }
    }

    /// A refusal in the staff API's envelope.
    pub fn refusal(status: u16, code: &str, message: &str) -> Self {
        Self {
            status,
            body: AnswerBody::Refusal {
                code: code.to_owned(),
                message: message.to_owned(),
            },
            delay: Duration::ZERO,
        }
    }

    /// A reply that is not the staff API's JSON.
    pub fn raw(status: u16, content_type: &str, text: impl Into<String>) -> Self {
        Self {
            status,
            body: AnswerBody::Raw {
                text: text.into(),
                content_type: content_type.to_owned(),
            },
            delay: Duration::ZERO,
        }
    }

    /// Waits this long before answering.
    pub fn after(mut self, delay: Duration) -> Self {
        self.delay = delay;
        self
    }
}

/// An answer for the reads of one method that carry certain params.
struct Matched {
    method: String,
    params: Map<String, Value>,
    answer: Answer,
}

struct StandInState {
    key: String,
    port: u16,
    seen: Mutex<Vec<Seen>>,
    /// Per method: what to answer, in order. The last answer stays for every later request.
    answers: Mutex<HashMap<String, VecDeque<Answer>>>,
    /// Answers for the reads of a method that carry certain params. They come before `answers`.
    matched: Mutex<Vec<Matched>>,
    running: AtomicUsize,
    most_running: AtomicUsize,
}

/// A small staff API for tests. See the top of this file.
pub struct StandIn {
    /// `http://127.0.0.1:<port>`
    pub base_url: String,
    state: Arc<StandInState>,
    stop: Option<oneshot::Sender<()>>,
}

impl StandIn {
    /// Starts a stand-in that accepts `key` and nothing else. `whoami` answers as an admin until
    /// a test says otherwise; every other method is refused as "not on the read list".
    pub async fn start(key: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(StandInState {
            key: key.to_owned(),
            port,
            seen: Mutex::default(),
            answers: Mutex::default(),
            matched: Mutex::default(),
            running: AtomicUsize::new(0),
            most_running: AtomicUsize::new(0),
        });
        let app = Router::new()
            .fallback(stand_in_request)
            .with_state(Arc::clone(&state));
        let (stop, stopped) = oneshot::channel::<()>();
        tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = stopped.await;
                })
                .await
                .unwrap();
        });
        let stand_in = Self {
            base_url: format!("http://127.0.0.1:{port}"),
            state,
            stop: Some(stop),
        };
        stand_in.answer(WHOAMI, Answer::fixture("whoami_admin"));
        stand_in
    }

    /// From now on `method` (a read method, or [`WHOAMI`]) is answered with `answer`.
    pub fn answer(&self, method: &str, answer: Answer) {
        self.answer_in_turn(method, [answer]);
    }

    /// `method` is answered with each of `answers` in turn; the last one stays.
    pub fn answer_in_turn(&self, method: &str, answers: impl IntoIterator<Item = Answer>) {
        self.state
            .answers
            .lock()
            .unwrap()
            .insert(method.to_owned(), answers.into_iter().collect());
    }

    /// From now on a read of `method` whose params hold every value of `params` (a JSON object;
    /// the read may carry more) is answered with `answer`, whatever [`StandIn::answer`] says for
    /// the method. Of several rules that fit one read, the one that names the most params wins,
    /// and of equals the one given last. For a tool that sends one method several times with
    /// different filters, where the order of the reads should not matter to the test.
    pub fn answer_when(&self, method: &str, params: Value, answer: Answer) {
        let Value::Object(params) = params else {
            panic!("answer_when takes the params as a JSON object");
        };
        self.state.matched.lock().unwrap().push(Matched {
            method: method.to_owned(),
            params,
            answer,
        });
    }

    /// Every request received so far, oldest first.
    pub fn seen(&self) -> Vec<Seen> {
        self.state.seen.lock().unwrap().clone()
    }

    /// Forgets the requests received so far.
    pub fn forget(&self) {
        self.state.seen.lock().unwrap().clear();
    }

    /// The reads requested so far, single calls and batch items alike, oldest first: each is
    /// `{ "method", "params"?, "include"?, "slice"? }` as the client sent it.
    pub fn reads(&self) -> Vec<Value> {
        self.seen().iter().flat_map(Seen::calls).collect()
    }

    /// The params of the only read of `method` so far.
    pub fn params_of(&self, method: &str) -> Value {
        let reads: Vec<Value> = self
            .reads()
            .into_iter()
            .filter(|read| read["method"] == method)
            .collect();
        assert_eq!(reads.len(), 1, "exactly one {method}: {reads:?}");
        reads[0].get("params").cloned().unwrap_or_else(|| json!({}))
    }

    /// How many requests were being answered at the same moment, at most.
    pub fn most_running(&self) -> usize {
        self.state.most_running.load(Ordering::SeqCst)
    }

    /// Stops listening: from now on nothing answers at this address.
    pub fn shut_down(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}

impl Drop for StandIn {
    fn drop(&mut self) {
        self.shut_down();
    }
}

fn envelope(status: u16, body: Value) -> Response {
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json;charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store");
    if status == 401 {
        builder = builder.header(header::WWW_AUTHENTICATE, r#"Bearer realm="olentra-staff""#);
    }
    builder.body(body.to_string().into()).unwrap()
}

fn refused(status: u16, code: &str, message: &str) -> Response {
    envelope(
        status,
        json!({ "ok": false, "error": { "code": code, "message": message } }),
    )
}

/// The checks of the real routes (`staff.routes.ts`), in their order, then the answer.
async fn stand_in_request(
    State(state): State<Arc<StandInState>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let text = |name: header::HeaderName| {
        headers
            .get(name)
            .map(|value| value.to_str().unwrap().to_owned())
    };
    let parsed = serde_json::from_slice::<Value>(&body).ok();
    let seen = Seen {
        verb: method.to_string(),
        path: uri.path().to_owned(),
        authorization: text(header::AUTHORIZATION),
        host: text(header::HOST),
        has_origin: headers.contains_key(header::ORIGIN),
        content_type: text(header::CONTENT_TYPE),
        user_agent: text(header::USER_AGENT),
        body: parsed.clone(),
    };
    state.seen.lock().unwrap().push(seen.clone());

    let running = state.running.fetch_add(1, Ordering::SeqCst) + 1;
    state.most_running.fetch_max(running, Ordering::SeqCst);
    let response = stand_in_answer(&state, &seen, &body, parsed).await;
    state.running.fetch_sub(1, Ordering::SeqCst);
    response
}

async fn stand_in_answer(
    state: &StandInState,
    seen: &Seen,
    body: &[u8],
    parsed: Option<Value>,
) -> Response {
    let Some(route) = seen.path.strip_prefix("/staff/v1") else {
        return refused(404, "NOT_FOUND", "Endpoint not found.");
    };
    if seen.has_origin {
        return refused(403, "FORBIDDEN", "Browser requests are not accepted.");
    }
    let own_hosts = [
        format!("127.0.0.1:{}", state.port),
        format!("localhost:{}", state.port),
    ];
    if !seen
        .host
        .as_ref()
        .is_some_and(|host| own_hosts.contains(host))
    {
        return refused(403, "FORBIDDEN", "Call the staff API by its own name.");
    }
    if seen.authorization.as_deref() != Some(&format!("Bearer {}", state.key)) {
        return refused(
            401,
            "UNAUTHENTICATED",
            "Send a valid staff key: Authorization: Bearer osk_…",
        );
    }

    match (seen.verb.as_str(), route) {
        ("GET", "/whoami") => match next_answer(state, WHOAMI) {
            Some(answer) => send(answer).await,
            None => refused(500, "INTERNAL", "The stand-in has no whoami answer."),
        },
        ("POST", "/call") | ("POST", "/batch") => {
            let is_json = seen
                .content_type
                .as_deref()
                .is_some_and(|value| value.to_ascii_lowercase().starts_with("application/json"));
            if !is_json {
                return refused(
                    415,
                    "UNSUPPORTED_MEDIA_TYPE",
                    "Send JSON (Content-Type: application/json).",
                );
            }
            if body.len() > 64 * 1024 {
                return refused(
                    413,
                    "REQUEST_TOO_LARGE",
                    "The request is larger than 64 KB.",
                );
            }
            let Some(parsed) = parsed else {
                return refused(400, "INVALID_REQUEST", "The request body isn't valid JSON.");
            };
            if route == "/call" {
                return match one_read(state, &parsed) {
                    Ok(answer) => send(answer).await,
                    Err(message) => refused(400, "INVALID_REQUEST", &message),
                };
            }
            // A test can fail the batch as a whole by answering "/batch".
            if let Some(whole) = next_answer(state, "/batch") {
                return send(whole).await;
            }
            let calls = match parsed.get("calls").and_then(Value::as_array) {
                Some(calls)
                    if (1..=16).contains(&calls.len())
                        && parsed.as_object().unwrap().len() == 1 =>
                {
                    calls
                }
                _ => return refused(400, "INVALID_REQUEST", "A batch holds 1 to 16 calls."),
            };
            let mut results = Vec::new();
            for call in calls {
                results.push(match one_read(state, call) {
                    Err(message) => json!({ "ok": false, "status": 400, "error": { "code": "INVALID_REQUEST", "message": message } }),
                    Ok(answer) => {
                        pause(answer.delay).await;
                        match answer.body {
                            AnswerBody::Data { data, slice: None } => json!({ "ok": true, "data": data }),
                            AnswerBody::Data { data, slice: Some(slice) } => json!({ "ok": true, "data": data, "slice": slice }),
                            AnswerBody::Refusal { code, message } => json!({ "ok": false, "status": answer.status, "error": { "code": code, "message": message } }),
                            AnswerBody::Raw { .. } => panic!("a raw answer cannot be one item of a batch"),
                        }
                    }
                });
            }
            envelope(200, json!({ "ok": true, "data": { "results": results } }))
        }
        // A test answers these by their path, as `answer("/changes/prepare", …)`.
        ("POST", "/changes/find" | "/changes/lookup" | "/changes/prepare") => {
            match next_answer(state, route) {
                Some(answer) => send(answer).await,
                None => refused(
                    403,
                    "FORBIDDEN",
                    "Changes are prepared only in the dashboard's assistant.",
                ),
            }
        }
        _ => refused(404, "NOT_FOUND", "Endpoint not found."),
    }
}

/// The strict request shape of the real staff API, then the answer for the method.
fn one_read(state: &StandInState, call: &Value) -> Result<Answer, String> {
    let Some(fields) = call.as_object() else {
        return Err("Send one JSON object with a \"method\".".to_owned());
    };
    if let Some(odd) = fields
        .keys()
        .find(|name| !["method", "params", "include", "slice"].contains(&name.as_str()))
    {
        return Err(format!("\"{odd}\" is not part of a request."));
    }
    let Some(method) = fields.get("method").and_then(Value::as_str) else {
        return Err("Name the read in \"method\".".to_owned());
    };
    match fields.get("params") {
        None => {}
        Some(Value::Object(params)) => {
            if let Some((name, _)) = params
                .iter()
                .find(|(_, value)| value.is_null() || value.is_object())
            {
                return Err(format!(
                    "\"{name}\" must be text, a number, true, false or a list."
                ));
            }
            if let Some(never) = ["testMode", "signedFrom", "apply", "refresh", "opened"]
                .iter()
                .find(|name| params.contains_key(**name))
            {
                return Err(format!("\"{never}\" cannot be sent."));
            }
        }
        Some(_) => return Err("\"params\" must be a JSON object of named values.".to_owned()),
    }
    match fields.get("include") {
        None => {}
        Some(Value::Array(list))
            if !list.is_empty() && list.iter().all(|item| item == "contact" || item == "notes") => {
        }
        Some(_) => {
            return Err(
                "\"include\" must be a list holding \"contact\", \"notes\" or both.".to_owned(),
            );
        }
    }
    match fields.get("slice") {
        None => {}
        Some(Value::Object(slice))
            if slice.len() == 2
                && slice.get("offset").is_some_and(Value::is_u64)
                && slice
                    .get("limit")
                    .and_then(Value::as_u64)
                    .is_some_and(|limit| (1..=100).contains(&limit)) => {}
        Some(_) => return Err("\"slice\" must be { \"offset\", \"limit\" }.".to_owned()),
    }
    let sent = fields.get("params").and_then(Value::as_object);
    if let Some(answer) = matched_answer(state, method, sent) {
        return Ok(answer);
    }
    Ok(next_answer(state, method).unwrap_or_else(|| {
        Answer::refusal(
            403,
            "FORBIDDEN",
            "This is not available through the read-only staff API.",
        )
    }))
}

/// The answer of the rule that fits this read best, if one does. See [`StandIn::answer_when`].
fn matched_answer(
    state: &StandInState,
    method: &str,
    sent: Option<&Map<String, Value>>,
) -> Option<Answer> {
    let rules = state.matched.lock().unwrap();
    rules
        .iter()
        .filter(|rule| rule.method == method)
        .filter(|rule| {
            rule.params
                .iter()
                .all(|(name, value)| sent.and_then(|sent| sent.get(name)) == Some(value))
        })
        // Of equally long rules `max_by_key` keeps the last one.
        .max_by_key(|rule| rule.params.len())
        .map(|rule| rule.answer.clone())
}

fn next_answer(state: &StandInState, method: &str) -> Option<Answer> {
    let mut answers = state.answers.lock().unwrap();
    let queue = answers.get_mut(method)?;
    if queue.len() > 1 {
        queue.pop_front()
    } else {
        queue.front().cloned()
    }
}

/// Waits, when there is something to wait for. (A sleep of zero would still go through the
/// runtime's timer.)
async fn pause(delay: Duration) {
    if !delay.is_zero() {
        tokio::time::sleep(delay).await;
    }
}

async fn send(answer: Answer) -> Response {
    pause(answer.delay).await;
    match answer.body {
        AnswerBody::Data { data, slice: None } => {
            envelope(answer.status, json!({ "ok": true, "data": data }))
        }
        AnswerBody::Data {
            data,
            slice: Some(slice),
        } => envelope(
            answer.status,
            json!({ "ok": true, "data": data, "slice": slice }),
        ),
        AnswerBody::Refusal { code, message } => refused(answer.status, &code, &message),
        AnswerBody::Raw { text, content_type } => Response::builder()
            .status(StatusCode::from_u16(answer.status).unwrap())
            .header(header::CONTENT_TYPE, content_type)
            .body(text.into())
            .unwrap(),
    }
}

// ---------------------------------------------------------------------------------------------
// A bare TCP upstream
// ---------------------------------------------------------------------------------------------

/// A listener that reads each request and then either closes the connection without a word or
/// writes one fixed reply. For what an HTTP server cannot be made to do.
pub struct RawUpstream {
    /// `http://127.0.0.1:<port>`
    pub base_url: String,
    connections: Arc<AtomicUsize>,
}

impl RawUpstream {
    /// The first `closed_unanswered` connections are closed after their request has been read.
    /// Every later one gets `reply`, written exactly as given (status line, headers, body).
    pub fn start(closed_unanswered: usize, reply: String) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let connections = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&connections);
        // The thread lives as long as the test process: it only ever waits in `accept`.
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let number = counter.fetch_add(1, Ordering::SeqCst);
                read_one_request(&mut stream);
                if number >= closed_unanswered {
                    let _ = stream.write_all(reply.as_bytes());
                    let _ = stream.flush();
                }
                // Dropping the stream closes the connection.
            }
        });
        Self {
            base_url: format!("http://127.0.0.1:{port}"),
            connections,
        }
    }

    /// How many connections have been opened to it.
    pub fn connections(&self) -> usize {
        self.connections.load(Ordering::SeqCst)
    }

    /// A complete HTTP/1.1 reply with a JSON body, on a connection that is closed afterwards.
    pub fn json_reply(status_line: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status_line}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
    }
}

/// Reads the head of a request and as much body as its Content-Length says.
fn read_one_request(stream: &mut std::net::TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut received = Vec::new();
    let mut chunk = [0_u8; 4096];
    loop {
        let head_end = received.windows(4).position(|window| window == b"\r\n\r\n");
        if let Some(head_end) = head_end {
            let head = String::from_utf8_lossy(&received[..head_end]).to_ascii_lowercase();
            let body_length = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if received.len() >= head_end + 4 + body_length {
                return;
            }
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(count) => received.extend_from_slice(&chunk[..count]),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// What the server logs
// ---------------------------------------------------------------------------------------------

/// The log lines written on this thread while the returned guard is alive: everything this crate
/// logs at info or above, and warnings and errors of any other crate.
///
/// It only sees the thread it was started on, so use it in a `#[tokio::test]` with the default
/// (single-threaded) runtime: the server then runs on the same thread as the test.
pub fn capture_logs() -> (LogLines, tracing::subscriber::DefaultGuard) {
    use tracing_subscriber::layer::SubscriberExt;

    // The first time a log statement runs, `tracing` works out whether any subscriber wants it
    // and remembers the answer. While only one subscriber exists it asks the default of the
    // thread that happens to run the statement, and in a test binary that is usually a thread of
    // another test, with no subscriber: the answer "nobody" would then stick, and the test that
    // captures logs would see nothing. With a second subscriber alive for the whole process,
    // `tracing` asks every subscriber instead.
    static SECOND_SUBSCRIBER: std::sync::Once = std::sync::Once::new();
    SECOND_SUBSCRIBER.call_once(|| {
        std::mem::forget(tracing::Dispatch::new(tracing_subscriber::registry()));
    });

    let lines = LogLines::default();
    let subscriber = tracing_subscriber::registry().with(Capture(lines.clone()));
    let guard = tracing::subscriber::set_default(subscriber);
    (lines, guard)
}

/// See [`capture_logs`].
#[derive(Clone, Default)]
pub struct LogLines(Arc<Mutex<Vec<String>>>);

impl LogLines {
    /// Every line so far, each as `LEVEL target: field=value field=value ...`.
    pub fn all(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }

    /// The per-call lines of the guard, oldest first.
    pub fn tool_calls(&self) -> Vec<String> {
        self.all()
            .into_iter()
            .filter(|line| line.contains("message=tool call"))
            .collect()
    }
}

struct Capture(LogLines);

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for Capture {
    fn on_event(
        &self,
        event: &tracing::Event<'_>,
        _context: tracing_subscriber::layer::Context<'_, S>,
    ) {
        let metadata = event.metadata();
        let ours = metadata.target().starts_with("olentra_admin_mcp");
        let wanted = if ours {
            *metadata.level() <= tracing::Level::INFO
        } else {
            *metadata.level() <= tracing::Level::WARN
        };
        if !wanted {
            return;
        }
        let mut fields = Fields(String::new());
        event.record(&mut fields);
        let line = format!("{} {}:{}", metadata.level(), metadata.target(), fields.0);
        self.0.0.lock().unwrap().push(line);
    }
}

struct Fields(String);

impl tracing::field::Visit for Fields {
    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        use std::fmt::Write as _;
        let _ = write!(self.0, " {}={value:?}", field.name());
    }

    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        use std::fmt::Write as _;
        let _ = write!(self.0, " {}={value}", field.name());
    }
}

/// The value of `field` in a captured log line.
pub fn log_field<'a>(line: &'a str, field: &str) -> &'a str {
    let marker = format!(" {field}=");
    let (_, after) = line
        .split_once(&marker)
        .unwrap_or_else(|| panic!("no {field} in: {line}"));
    after.split(' ').next().unwrap()
}
