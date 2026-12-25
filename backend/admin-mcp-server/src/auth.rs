//! The staff key and the gate in front of the MCP endpoint.
//!
//! This layer only checks that a key has the right shape; whether it is a real, unrevoked key is
//! decided by the staff API on every tool call. What the gate adds is: no request without a
//! well-formed key reaches the MCP code, each key has a request budget, and no request can hang.
//!
//! There are two budgets per key, and this file holds the first:
//!
//! - **Requests** (`ADMIN_MCP_REQUESTS_PER_MINUTE`, 600 by default): every POST that carries a
//!   well-formed key, whatever it is. The gate cannot tell a tool call from a handshake without
//!   reading the body, and a client sends several POSTs around each tool call (the MCP Inspector
//!   sends four). This budget only stops a client that has run away; it answers 429.
//! - **Tool calls** (`ADMIN_MCP_CALLS_PER_MINUTE`, 60 by default): counted in
//!   `server.rs`, where the request has been read, and answered as a tool error an AI model can
//!   read. Both use the [`RateLimiter`] below.

use std::{
    collections::{HashMap, VecDeque},
    fmt,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use axum::{
    extract::{Request, State},
    http::{
        HeaderMap, HeaderValue, Method, StatusCode,
        header::{AUTHORIZATION, RETRY_AFTER, WWW_AUTHENTICATE},
    },
    middleware::Next,
    response::Response,
};
use sha2::{Digest, Sha256};
use tokio::time::Instant;

use crate::{config::Config, json_error};

const KEY_PREFIX: &str = "osk_";
const KEY_BODY_LENGTH: usize = 43;

/// `WWW-Authenticate` value when no credentials were sent.
const CHALLENGE: &str = r#"Bearer realm="olentra-admin-mcp""#;
/// `WWW-Authenticate` value when credentials were sent but are not a well-formed staff key.
const CHALLENGE_INVALID: &str = r#"Bearer realm="olentra-admin-mcp", error="invalid_token""#;

/// The rate limit window. Both settings are "per minute".
pub(crate) const WINDOW: Duration = Duration::from_secs(60);
/// How many different keys the limiter tracks at once. A handful of staff use this server, so
/// reaching this means something is cycling through made-up keys.
const MAX_TRACKED_KEYS: usize = 1024;

/// A caller's staff key: `osk_` followed by 43 URL-safe base64 characters.
///
/// The secret is only reachable through [`StaffKey::expose`]. `Debug` prints the
/// [tag](StaffKey::tag), so a key that ends up in a log line or a panic message stays secret.
#[derive(Clone)]
pub struct StaffKey {
    secret: Arc<str>,
    digest: [u8; 32],
}

impl StaffKey {
    /// Accepts exactly `^osk_[A-Za-z0-9_-]{43}$`.
    pub fn parse(candidate: &str) -> Option<Self> {
        let body = candidate.strip_prefix(KEY_PREFIX)?;
        let well_formed = body.len() == KEY_BODY_LENGTH
            && body
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
        well_formed.then(|| Self {
            secret: Arc::from(candidate),
            digest: Sha256::digest(candidate.as_bytes()).into(),
        })
    }

    /// The key itself, for the `Authorization` header of the call to the staff API. Never log it.
    pub fn expose(&self) -> &str {
        &self.secret
    }

    /// SHA-256 of the key: what caches and the rate limiter use to tell keys apart.
    pub fn digest(&self) -> &[u8; 32] {
        &self.digest
    }

    /// The first 12 hex characters of the SHA-256 of the key: enough to follow one key through
    /// the logs, useless for guessing it.
    pub fn tag(&self) -> KeyTag {
        let [a, b, c, d, e, f, ..] = self.digest;
        KeyTag([a, b, c, d, e, f])
    }
}

impl fmt::Debug for StaffKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "StaffKey({})", self.tag())
    }
}

/// The 12-character log tag of a [`StaffKey`].
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct KeyTag([u8; 6]);

impl fmt::Display for KeyTag {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        for byte in self.0 {
            write!(formatter, "{byte:02x}")?;
        }
        Ok(())
    }
}

impl fmt::Debug for KeyTag {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, formatter)
    }
}

/// Shared state of [`require_staff_key`].
#[derive(Clone)]
pub struct AuthState(Arc<AuthInner>);

struct AuthInner {
    limiter: RateLimiter,
    request_timeout: Duration,
}

impl AuthState {
    pub fn new(config: &Config) -> Self {
        Self(Arc::new(AuthInner {
            limiter: RateLimiter::new(config.requests_per_minute, WINDOW),
            request_timeout: config.request_timeout,
        }))
    }
}

/// Runs in front of the MCP endpoint.
///
/// - No key, or something that is not a well-formed key: 401 with `WWW-Authenticate`.
/// - More POSTs than the key's request budget for this minute: 429 with `Retry-After`.
/// - A request that does not finish in time: 504. Dropping the inner future also cancels the
///   tool call that was still running.
///
/// On the way in, the key is put into the request extensions (tools read it from there) and the
/// header value is marked sensitive so that printing the headers does not print the key.
pub async fn require_staff_key(
    State(auth): State<AuthState>,
    mut request: Request,
    next: Next,
) -> Response {
    let key = match presented_key(request.headers()) {
        Presented::Key(key) => key,
        Presented::Nothing => {
            return unauthenticated(
                CHALLENGE,
                "Send your staff key in the Authorization header: 'Bearer osk_...'.",
            );
        }
        Presented::Malformed => {
            return unauthenticated(
                CHALLENGE_INVALID,
                "The Authorization header does not hold a staff key. Expected 'Bearer osk_' \
                 followed by 43 letters, digits, '-' or '_'.",
            );
        }
    };
    if let Some(value) = request.headers_mut().get_mut(AUTHORIZATION) {
        value.set_sensitive(true);
    }
    let tag = key.tag();

    // Only a POST can reach the MCP code; anything else is answered 405 further in and costs
    // nothing.
    if request.method() == Method::POST
        && let Err(wait) = auth.0.limiter.check(key.digest(), Instant::now())
    {
        tracing::debug!(key = %tag, "request refused: rate limit reached");
        return rate_limited(auth.0.limiter.limit(), wait);
    }

    request.extensions_mut().insert(key);
    let timeout = auth.0.request_timeout;
    match tokio::time::timeout(timeout, next.run(request)).await {
        Ok(response) => response,
        Err(_elapsed) => {
            tracing::warn!(key = %tag, timeout_ms = timeout.as_millis(), "request timed out");
            json_error(
                StatusCode::GATEWAY_TIMEOUT,
                "TIMEOUT",
                "The request took too long and was stopped. Try again, or ask for less at once.",
            )
        }
    }
}

enum Presented {
    Nothing,
    Malformed,
    Key(StaffKey),
}

fn presented_key(headers: &HeaderMap) -> Presented {
    let mut values = headers.get_all(AUTHORIZATION).iter();
    let Some(value) = values.next() else {
        return Presented::Nothing;
    };
    // Two Authorization headers: which one counts depends on who reads them. Refuse both.
    if values.next().is_some() {
        return Presented::Malformed;
    }
    let Ok(text) = value.to_str() else {
        return Presented::Malformed;
    };
    let Some((scheme, token)) = text.split_once(' ') else {
        return Presented::Malformed;
    };
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return Presented::Malformed;
    }
    StaffKey::parse(token.trim_start_matches(' ')).map_or(Presented::Malformed, Presented::Key)
}

fn unauthenticated(challenge: &'static str, message: &str) -> Response {
    let mut response = json_error(StatusCode::UNAUTHORIZED, "UNAUTHENTICATED", message);
    response
        .headers_mut()
        .insert(WWW_AUTHENTICATE, HeaderValue::from_static(challenge));
    response
}

fn rate_limited(limit: usize, wait: Duration) -> Response {
    let seconds = wait
        .as_secs()
        .saturating_add(u64::from(wait.subsec_nanos() > 0))
        .max(1);
    let mut response = json_error(
        StatusCode::TOO_MANY_REQUESTS,
        "RATE_LIMITED",
        &format!(
            "This staff key may make {limit} requests a minute. Try again in {seconds} seconds."
        ),
    );
    response
        .headers_mut()
        .insert(RETRY_AFTER, HeaderValue::from(seconds));
    response
}

/// At most `limit` requests per key in any `window`, kept in memory.
///
/// It remembers the time of each request inside the window, so the limit is exact (no burst at a
/// window edge) and the wait it reports is the real wait. Restarting the server forgets
/// everything. The gate uses one for POSTs and the MCP handler another for tool calls.
pub(crate) struct RateLimiter {
    limit: usize,
    window: Duration,
    state: Mutex<LimiterState>,
}

#[derive(Default)]
struct LimiterState {
    recent: HashMap<[u8; 32], VecDeque<Instant>>,
    swept_at: Option<Instant>,
}

impl RateLimiter {
    pub(crate) fn new(calls_per_window: u32, window: Duration) -> Self {
        Self {
            limit: usize::try_from(calls_per_window)
                .unwrap_or(usize::MAX)
                .max(1),
            window,
            state: Mutex::default(),
        }
    }

    pub(crate) fn limit(&self) -> usize {
        self.limit
    }

    /// Counts one request for `key` at `now`, or says how long the caller has to wait.
    pub(crate) fn check(&self, key: &[u8; 32], now: Instant) -> Result<(), Duration> {
        let window = self.window;
        // A panic while the lock was held cannot leave the map half-updated in a harmful way, so
        // a poisoned lock is used as it is.
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);

        // Once per window, forget keys that have gone quiet.
        if state
            .swept_at
            .is_none_or(|at| now.saturating_duration_since(at) >= window)
        {
            state.recent.retain(|_, calls| {
                calls
                    .back()
                    .is_some_and(|last| now.saturating_duration_since(*last) < window)
            });
            state.swept_at = Some(now);
        }
        if !state.recent.contains_key(key) && state.recent.len() >= MAX_TRACKED_KEYS {
            return Err(window);
        }

        let calls = state.recent.entry(*key).or_default();
        while calls
            .front()
            .is_some_and(|first| now.saturating_duration_since(*first) >= window)
        {
            calls.pop_front();
        }
        if calls.len() >= self.limit {
            let wait = calls.front().map_or(window, |oldest| {
                window.saturating_sub(now.saturating_duration_since(*oldest))
            });
            return Err(wait);
        }
        calls.push_back(now);
        Ok(())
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

    fn key_text(fill: char) -> String {
        format!("osk_{}", fill.to_string().repeat(43))
    }

    #[test]
    fn only_the_exact_key_shape_is_accepted() {
        assert!(StaffKey::parse(&key_text('a')).is_some());
        // Every kind of character the body may hold: 36 + 4 + 3 = 43.
        let every_kind = format!("osk_{}wxyz_-0", "AZaz09".repeat(6));
        assert_eq!(every_kind.len(), 47);
        assert!(StaffKey::parse(&every_kind).is_some());

        let too_short = format!("osk_{}", "a".repeat(42));
        let too_long = format!("osk_{}", "a".repeat(44));
        let other_prefix = format!("olk_{}", "a".repeat(43));
        let upper_prefix = format!("OSK_{}", "a".repeat(43));
        let bad_character = format!("osk_{}+", "a".repeat(42));
        let padded = format!("osk_{}=", "a".repeat(42));
        let non_ascii = format!("osk_{}é", "a".repeat(41));
        let with_space = format!("osk_{} ", "a".repeat(42));
        let trailing_newline = format!("{}\n", key_text('a'));
        for bad in [
            "",
            "osk_",
            too_short.as_str(),
            too_long.as_str(),
            other_prefix.as_str(),
            upper_prefix.as_str(),
            bad_character.as_str(),
            padded.as_str(),
            non_ascii.as_str(),
            with_space.as_str(),
            trailing_newline.as_str(),
        ] {
            assert!(StaffKey::parse(bad).is_none(), "{bad:?} should be refused");
        }
    }

    #[test]
    fn debug_shows_the_tag_and_never_the_key() {
        let text = key_text('a');
        let key = StaffKey::parse(&text).unwrap();
        let tag = key.tag().to_string();

        assert_eq!(tag.len(), 12);
        assert!(tag.bytes().all(|byte| byte.is_ascii_hexdigit()));
        // The tag is the start of the SHA-256 of the key, written as lower-case hex.
        let digest = Sha256::digest(text.as_bytes());
        let expected: String = digest
            .iter()
            .take(6)
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(tag, expected);

        let shown = format!("{key:?}");
        assert_eq!(shown, format!("StaffKey({tag})"));
        assert!(!shown.contains("osk_"));
        assert!(!format!("{:#?}", Some(key.clone())).contains("aaaa"));
        assert_eq!(format!("{:?}", key.tag()), tag);

        assert_eq!(key.expose(), text);
        assert_ne!(
            StaffKey::parse(&key_text('b')).unwrap().tag(),
            key.tag(),
            "different keys get different tags"
        );
    }

    fn headers(values: &[&str]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for value in values {
            headers.append(AUTHORIZATION, HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    #[test]
    fn the_authorization_header_is_read_strictly() {
        let key = key_text('a');
        assert!(matches!(presented_key(&headers(&[])), Presented::Nothing));
        for good in [
            format!("Bearer {key}"),
            format!("bearer {key}"),
            format!("BEARER   {key}"),
        ] {
            assert!(
                matches!(presented_key(&headers(&[good.as_str()])), Presented::Key(_)),
                "{good:?}"
            );
        }
        for bad in [
            key.clone(),
            format!("Basic {key}"),
            format!("Bearer{key}"),
            format!("Bearer {key} extra"),
            "Bearer".to_owned(),
            "Bearer ".to_owned(),
            format!("Bearer olk_{}", "a".repeat(43)),
        ] {
            assert!(
                matches!(
                    presented_key(&headers(&[bad.as_str()])),
                    Presented::Malformed
                ),
                "{bad:?}"
            );
        }
        let twice = format!("Bearer {key}");
        assert!(matches!(
            presented_key(&headers(&[twice.as_str(), twice.as_str()])),
            Presented::Malformed
        ));
    }

    #[test]
    fn the_limit_is_exact_and_the_wait_is_the_real_wait() {
        let limiter = RateLimiter::new(3, WINDOW);
        let key = [7_u8; 32];
        let start = Instant::now();
        let at = |seconds: u64| start + Duration::from_secs(seconds);

        assert_eq!(limiter.check(&key, at(0)), Ok(()));
        assert_eq!(limiter.check(&key, at(10)), Ok(()));
        assert_eq!(limiter.check(&key, at(20)), Ok(()));
        // Fourth call inside the minute: wait until the first call is a minute old.
        assert_eq!(limiter.check(&key, at(25)), Err(Duration::from_secs(35)));
        assert_eq!(limiter.check(&key, at(59)), Err(Duration::from_secs(1)));
        // A refused call does not use up budget.
        assert_eq!(limiter.check(&key, at(60)), Ok(()));
        // Now the calls at 10, 20 and 60 are inside the window.
        assert_eq!(limiter.check(&key, at(61)), Err(Duration::from_secs(9)));
        assert_eq!(limiter.check(&key, at(70)), Ok(()));
    }

    #[test]
    fn each_key_has_its_own_budget() {
        let limiter = RateLimiter::new(1, WINDOW);
        let now = Instant::now();
        assert_eq!(limiter.check(&[1; 32], now), Ok(()));
        assert_eq!(limiter.check(&[2; 32], now), Ok(()));
        assert!(limiter.check(&[1; 32], now).is_err());
        assert!(limiter.check(&[2; 32], now).is_err());
    }

    #[test]
    fn a_limit_of_zero_is_treated_as_one() {
        let limiter = RateLimiter::new(0, WINDOW);
        assert_eq!(limiter.limit(), 1);
        assert_eq!(limiter.check(&[1; 32], Instant::now()), Ok(()));
    }

    #[test]
    fn the_number_of_tracked_keys_is_bounded_and_quiet_keys_are_forgotten() {
        let limiter = RateLimiter::new(5, WINDOW);
        let start = Instant::now();
        let key = |number: usize| {
            let mut bytes = [0_u8; 32];
            bytes[..8].copy_from_slice(&number.to_be_bytes());
            bytes
        };

        for number in 0..MAX_TRACKED_KEYS {
            assert_eq!(limiter.check(&key(number), start), Ok(()));
        }
        // A new key is refused while the table is full; a known key still works.
        assert_eq!(limiter.check(&key(MAX_TRACKED_KEYS), start), Err(WINDOW));
        assert_eq!(limiter.check(&key(0), start), Ok(()));

        // A minute later the quiet keys are gone and new keys are accepted again.
        let later = start + WINDOW;
        assert_eq!(limiter.check(&key(MAX_TRACKED_KEYS), later), Ok(()));
        assert_eq!(limiter.state.lock().unwrap().recent.len(), 1);
    }

    #[test]
    fn a_poisoned_lock_does_not_take_the_limiter_down() {
        let limiter = Arc::new(RateLimiter::new(2, WINDOW));
        let poisoner = Arc::clone(&limiter);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.state.lock().unwrap();
            panic!("poison the limiter lock");
        })
        .join();
        assert!(limiter.state.is_poisoned());
        assert_eq!(limiter.check(&[1; 32], Instant::now()), Ok(()));
    }

    #[test]
    fn retry_after_is_rounded_up_to_whole_seconds() {
        let seconds = |wait: Duration| {
            rate_limited(60, wait)
                .headers()
                .get(RETRY_AFTER)
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned()
        };
        assert_eq!(seconds(Duration::ZERO), "1");
        assert_eq!(seconds(Duration::from_millis(200)), "1");
        assert_eq!(seconds(Duration::from_secs(1)), "1");
        assert_eq!(seconds(Duration::from_millis(34_001)), "35");
        assert_eq!(seconds(Duration::from_secs(60)), "60");
    }

    // The gate on its own, in front of a stand-in for the MCP endpoint.

    use std::sync::atomic::{AtomicBool, Ordering};

    use axum::{Router, middleware, routing::any};

    /// Tells the test when the handler's future has been dropped.
    struct DropFlag(Arc<AtomicBool>);

    impl Drop for DropFlag {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    /// Serves `inner` behind the gate and returns the URL to call.
    async fn behind_the_gate(config: &Config, inner: axum::routing::MethodRouter) -> String {
        let app = Router::new()
            .route("/gated", inner)
            .route_layer(middleware::from_fn_with_state(
                AuthState::new(config),
                require_staff_key,
            ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/gated")
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().build().unwrap()
    }

    #[tokio::test]
    async fn the_gate_hands_the_key_on_and_hides_it_in_the_headers() {
        // What the code behind the gate can see of the key.
        let inner = any(|request: Request| async move {
            let key = request.extensions().get::<StaffKey>().cloned().unwrap();
            let header = request.headers().get(AUTHORIZATION).unwrap();
            format!(
                "tag={} sensitive={} printed={:?}",
                key.tag(),
                header.is_sensitive(),
                request.headers()
            )
        });
        let url = behind_the_gate(&Config::local(0), inner).await;
        let text = key_text('k');

        let response = client()
            .post(&url)
            .header(AUTHORIZATION, format!("Bearer {text}"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        let seen = response.text().await.unwrap();
        let tag = StaffKey::parse(&text).unwrap().tag();
        assert!(
            seen.starts_with(&format!("tag={tag} sensitive=true ")),
            "{seen}"
        );
        assert!(
            !seen.contains(&text),
            "printing the headers must not print the key: {seen}"
        );
        assert!(seen.contains("Sensitive"), "{seen}");
    }

    #[tokio::test]
    async fn the_gate_stops_a_request_that_takes_too_long_and_drops_its_work() {
        let dropped = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&dropped);
        // Stands for a tool call that never comes back.
        let inner = any(move || {
            let held = DropFlag(Arc::clone(&flag));
            async move {
                let _held = held;
                std::future::pending::<()>().await;
            }
        });
        let mut config = Config::local(0);
        config.request_timeout = Duration::from_millis(100);
        let url = behind_the_gate(&config, inner).await;

        let started = std::time::Instant::now();
        let response = client()
            .post(&url)
            .header(AUTHORIZATION, format!("Bearer {}", key_text('t')))
            .send()
            .await
            .unwrap();
        let waited = started.elapsed();

        assert_eq!(response.status(), 504);
        assert!(waited >= Duration::from_millis(100), "{waited:?}");
        assert!(waited < Duration::from_secs(5), "{waited:?}");
        assert_eq!(
            response.headers().get("content-type").unwrap(),
            "application/json"
        );
        let body: serde_json::Value =
            serde_json::from_str(&response.text().await.unwrap()).unwrap();
        assert_eq!(body["ok"], false);
        assert_eq!(body["error"]["code"], "TIMEOUT");
        assert!(
            dropped.load(Ordering::SeqCst),
            "the work behind the gate was dropped"
        );
    }

    #[tokio::test]
    async fn the_gate_counts_posts_and_nothing_else() {
        let mut config = Config::local(0);
        config.requests_per_minute = 2;
        // The tool-call budget is not the gate's business.
        config.calls_per_minute = 1;
        let url = behind_the_gate(&config, any(|| async { "reached" })).await;
        let client = client();
        let bearer = format!("Bearer {}", key_text('p'));
        let status = |method: reqwest::Method| {
            let request = client.request(method, &url).header(AUTHORIZATION, &bearer);
            async move { request.send().await.unwrap().status().as_u16() }
        };

        // Requests that cannot be tool calls are free, before and after the budget is used up.
        for _ in 0..5 {
            assert_eq!(status(reqwest::Method::GET).await, 200);
        }
        assert_eq!(status(reqwest::Method::POST).await, 200);
        assert_eq!(status(reqwest::Method::POST).await, 200);
        assert_eq!(status(reqwest::Method::POST).await, 429);
        assert_eq!(status(reqwest::Method::GET).await, 200);
        assert_eq!(status(reqwest::Method::DELETE).await, 200);

        // Without a usable key nothing gets through, whatever the method.
        let response = client.get(&url).send().await.unwrap();
        assert_eq!(response.status(), 401);
        assert_eq!(response.headers().get(WWW_AUTHENTICATE).unwrap(), CHALLENGE);
        let response = client
            .get(&url)
            .header(AUTHORIZATION, "Bearer nope")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 401);
        assert_eq!(
            response.headers().get(WWW_AUTHENTICATE).unwrap(),
            CHALLENGE_INVALID
        );
    }
}
