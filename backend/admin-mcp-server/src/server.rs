//! The MCP handler: what the server says about itself, the joined tool router, and the guard
//! around every tool call.
//!
//! The guard is [`AdminMcp::call_tool`]. Around each tool it does five things, in this order:
//!
//! 1. counts the call against the key's tool-call budget (`ADMIN_MCP_CALLS_PER_MINUTE`) and
//!    answers a call over the budget as a tool error an AI model can read;
//! 2. creates the call's [`Meter`], with the time the call has for all its staff API requests
//!    together, and hands it to the tool inside its [`crate::ctx::Ctx`];
//! 3. runs the tool so that it always ends: a panic is caught, and a client that goes away
//!    stops the tool;
//! 4. holds back an answer that used the cache when the call made no successful staff API
//!    request of its own, until the key has been checked;
//! 5. writes the one log line every call gets.

use std::{
    panic::AssertUnwindSafe,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::http::request::Parts;
use futures_util::FutureExt;
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    handler::server::{common::FromContextPart, router::tool::ToolRouter, tool::ToolCallContext},
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
        ServerCapabilities, ServerConfig,
    },
    service::RequestContext,
    tool_handler,
};

use crate::{
    auth::{RateLimiter, StaffKey, WINDOW},
    cache::{Cache, Slot},
    config::Config,
    ctx::Meter,
    shape,
    staff_api::{StaffApi, StaffApiError},
    tools,
};

/// Name clients see for this server.
pub const SERVER_NAME: &str = "olentra-admin-mcp";
/// Human-readable name clients show next to [`SERVER_NAME`].
pub const SERVER_TITLE: &str = "Olentra Admin";

const INSTRUCTIONS: &str = "Lookups for Olentra internship staff. Every call runs with \
    the staff member's own role and permissions, taken from the staff key that the client sends. \
    Every tool only reads, except prepare_change, which prepares a change for the person to \
    approve in the dashboard's assistant, and which a read-only key can't use. Results are JSON text; a failed call is a tool error that starts \
    with a code, for example 'FORBIDDEN: ...'. This server withholds some things from every text \
    it returns and writes a mark where they stood: '[link removed]' for a meeting, invite or \
    signed link (with the site's name when it was a link to a file or video), '[access detail \
    removed]' for a meeting id, passcode or password, and '[phone removed]' for a phone number. \
    The server took them out, not the person who wrote the text, and they are still in the \
    dashboard. One person's phone number and location come from get_applicant with sections \
    [\"contact\"]. '… [cut]' at the end of a text means it was shortened to fit.";

const PANIC_MESSAGE: &str = "INTERNAL: The tool stopped unexpectedly and returned nothing. \
    Nothing was changed. Try again; if it keeps happening, report the tool name and the time.";
const CANCELLED_MESSAGE: &str = "CANCELLED: The request ended before the tool finished.";
const NO_KEY_MESSAGE: &str = "INTERNAL: The staff key of this request could not be read, so \
    nothing was returned. Try again; if it keeps happening, report the tool name and the time.";

/// What rmcp answers when a tool's arguments do not fit its input schema. The guard gives that
/// answer a code like every other tool error has.
const BAD_ARGUMENTS_PREFIX: &str = "failed to deserialize parameters:";
/// How many characters of the SDK's sentence about a bad argument are passed on.
const BAD_ARGUMENTS_SHOWN: usize = 400;

/// How long the key check of step 4 may take at most. It is one more staff API request of the
/// same tool call, so it also never runs past the time the call has (see [`tool_call_time`]).
const KEY_CHECK_TIMEOUT: Duration = Duration::from_secs(3);

/// How much of a request's time is kept back from the tool call, at most: for reading the
/// request and for writing the answer, with room to spare.
const KEPT_BACK: Duration = Duration::from_secs(3);

/// How long one tool call may take with all its staff API requests together: the time of a whole
/// request to `/mcp`, less [`KEPT_BACK`], or less a fifth of it when the request has under 15
/// seconds. 27 of the usual 30 seconds.
///
/// The gate answers a request that runs out of time with HTTP 504 and a body that is not an MCP
/// reply, which a client can only report as a broken connection. A tool call that stops in time
/// answers `UPSTREAM_TIMEOUT` as a tool error, which the caller can read and act on.
fn tool_call_time(request_timeout: Duration) -> Duration {
    request_timeout.saturating_sub(KEPT_BACK.min(request_timeout / 5))
}

/// The MCP server. One instance is shared by every request (the HTTP service hands out clones of
/// an `Arc`), so it must stay cheap to share and hold no per-caller state.
pub struct AdminMcp {
    tool_router: ToolRouter<Self>,
    info: ServerConfig,
    staff_api: Arc<StaffApi>,
    cache: Arc<Cache>,
    /// Tool calls per key per minute.
    call_limiter: RateLimiter,
    /// How long one tool call has for all its staff API requests together.
    call_time: Duration,
}

impl AdminMcp {
    /// `Err` only when the HTTP client for the staff API cannot be set up.
    pub fn new(config: &Config) -> Result<Self, String> {
        let info = ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            // Without this, rmcp reports its own crate name and version.
            .with_server_info(
                Implementation::new(SERVER_NAME, env!("CARGO_PKG_VERSION"))
                    .with_title(SERVER_TITLE),
            )
            .with_instructions(INSTRUCTIONS);
        Ok(Self {
            tool_router: tools::router(),
            info,
            staff_api: Arc::new(StaffApi::new(config)?),
            cache: Arc::new(Cache::new()),
            call_limiter: RateLimiter::new(config.calls_per_minute, WINDOW),
            call_time: tool_call_time(config.request_timeout),
        })
    }

    /// The shared staff API client. Tools reach it through [`crate::ctx::Ctx`].
    pub(crate) fn staff_api(&self) -> Arc<StaffApi> {
        Arc::clone(&self.staff_api)
    }

    /// The shared cache. Tools reach it through [`crate::ctx::Ctx`].
    pub(crate) fn cache(&self) -> Arc<Cache> {
        Arc::clone(&self.cache)
    }

    /// Step 4 of the guard, after the tool has returned.
    ///
    /// An answer may only rest on cached data when this same call has seen the staff API accept
    /// the key. A call that used the cache and made no successful request (a role that may see
    /// nothing of what was asked, or a call whose one read was refused) is checked here with one
    /// `whoami`. When the key is good, the tool's answer stands as the tool wrote it; when it is
    /// not, or cannot be checked, that failure is the answer. Tools cannot skip this: it does
    /// not depend on what they return.
    async fn settle(
        &self,
        reply: Result<CallToolResponse, ErrorData>,
        key: Option<&StaffKey>,
        meter: &Meter,
    ) -> Result<CallToolResponse, ErrorData> {
        let reply = reply.map(with_a_code_for_bad_arguments);
        if !meter.cache_hit() || meter.verified() {
            return reply;
        }
        let Some(key) = key else {
            return Ok(tool_error(NO_KEY_MESSAGE));
        };
        let checked = match meter.first_failure() {
            // The staff API has already refused this key in this call: no need to ask again.
            Some(refused) if refused.status() == Some(401) => Err(refused),
            // Anything else that went wrong (a read refused, a reply too large, no answer at
            // all) says nothing about the key. Ask; and if the staff API does not answer in
            // time, or the call has no time left to ask, the failure the call already had is
            // the answer.
            earlier => {
                let check = self.staff_api.whoami(key, meter);
                match tokio::time::timeout(KEY_CHECK_TIMEOUT, check).await {
                    Err(_) | Ok(Err(StaffApiError::Timeout)) => {
                        Err(earlier.unwrap_or(StaffApiError::Timeout))
                    }
                    Ok(checked) => checked,
                }
            }
        };
        match checked {
            Ok(who) => {
                self.cache.put(key.digest(), Slot::WhoAmI, Arc::new(who));
                reply
            }
            Err(failure) => {
                if failure.outdates_the_cache() {
                    self.cache.forget(key.digest());
                }
                Ok(tool_error(&failure.tool_text()))
            }
        }
    }
}

/// The caller's staff key.
///
/// The auth layer stores it in the HTTP request's extensions; rmcp hands the request head
/// (`http::request::Parts`) to the handler inside the MCP request's own extensions.
pub fn staff_key(context: &RequestContext<RoleServer>) -> Result<StaffKey, ErrorData> {
    context
        .extensions
        .get::<Parts>()
        .and_then(|parts| parts.extensions.get::<StaffKey>())
        .cloned()
        .ok_or_else(|| {
            ErrorData::internal_error("the staff key is missing from the request context", None)
        })
}

/// Lets a tool take the key as a plain argument: `async fn my_tool(&self, key: StaffKey, ...)`.
impl<S> FromContextPart<ToolCallContext<'_, S>> for StaffKey {
    fn from_context_part(context: &mut ToolCallContext<'_, S>) -> Result<Self, ErrorData> {
        staff_key(context.request_context())
    }
}

// The macro adds `list_tools` and `get_tool` from the stored router. `get_info` and `call_tool`
// are written by hand below, so it leaves those alone.
#[tool_handler(router = self.tool_router)]
impl ServerHandler for AdminMcp {
    fn get_info(&self) -> ServerConfig {
        self.info.clone()
    }

    /// Runs one tool call under the guard described at the top of this file.
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        mut context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let started = Instant::now();
        // The name comes from the client, so only a name this server knows goes into the log.
        let known_tool = self
            .tool_router
            .get(&request.name)
            .map(|tool| tool.name.to_string());
        let key = staff_key(&context).ok();
        let key_tag = key.as_ref().map(StaffKey::tag);
        let cancelled = context.ct.clone();
        let meter = Arc::new(Meter::for_call(self.call_time));
        // `Ctx` picks it up from here when rmcp builds the tool's arguments.
        context.extensions.insert(Arc::clone(&meter));

        // The budget counts calls to tools that exist; a misspelt name costs nothing and is
        // answered by the router below.
        let over_budget = match (&known_tool, &key) {
            (Some(_), Some(key)) => self
                .call_limiter
                .check(key.digest(), tokio::time::Instant::now())
                .err(),
            _ => None,
        };

        let (status, reply) = if let Some(wait) = over_budget {
            let message = rate_limited_message(self.call_limiter.limit(), wait);
            ("rate_limited", Ok(tool_error(&message)))
        } else {
            let call = async {
                let reply = self
                    .tool_router
                    .call(ToolCallContext::new(self, request, context))
                    .await;
                self.settle(reply, key.as_ref(), &meter).await
            };
            match guard(call, cancelled.cancelled()).await {
                Guarded::Finished(Ok(response)) => (status_of(&response, &meter), Ok(response)),
                Guarded::Finished(Err(error)) => ("protocol_error", Err(error)),
                Guarded::Panicked => ("panic", Ok(tool_error(PANIC_MESSAGE))),
                // Nobody is waiting for this reply any more, but the handler still has to
                // return one.
                Guarded::Cancelled => ("cancelled", Ok(tool_error(CANCELLED_MESSAGE))),
            }
        };

        let tool = known_tool.as_deref().unwrap_or("(unknown)");
        let key = key_tag.as_ref().map(tracing::field::display);
        let total_us = u64::try_from(started.elapsed().as_micros()).unwrap_or(u64::MAX);
        let upstream_us = meter.upstream_us();
        let upstream_calls = meter.upstream_calls();
        let shape_us = meter.shape_us();
        let bytes_in = meter.bytes_in();
        let bytes_out = reply.as_ref().map_or(0, text_bytes);
        let cache_hit = meter.cache_hit();
        // Numbers and names only: never an argument, never a piece of an answer.
        if matches!(status, "panic" | "tripwire") {
            tracing::error!(
                tool,
                key,
                status,
                total_us,
                upstream_us,
                upstream_calls,
                shape_us,
                bytes_in,
                bytes_out,
                cache_hit,
                "tool call"
            );
        } else {
            tracing::info!(
                tool,
                key,
                status,
                total_us,
                upstream_us,
                upstream_calls,
                shape_us,
                bytes_in,
                bytes_out,
                cache_hit,
                "tool call"
            );
        }
        reply
    }
}

/// How a guarded tool call ended.
#[derive(Debug)]
enum Guarded<T> {
    Finished(T),
    Panicked,
    Cancelled,
}

/// Runs a tool call so that it always ends.
///
/// rmcp runs a handler in its own task and only answers once the handler returns, so a tool that
/// panics would leave the HTTP request hanging (rust-sdk issue 1755). Here the panic is caught.
/// The panic hook has already logged where it happened; the panic message is dropped on purpose,
/// because it can quote the data the tool was working on.
///
/// And when the client goes away, or the request timeout fires, rmcp only cancels a token: the
/// tool would keep running, and keep calling the staff API, unless something watches that token.
/// Here `cancelled` ends the call, which drops the tool's future and everything it was waiting on.
async fn guard<T>(
    call: impl Future<Output = T>,
    cancelled: impl Future<Output = ()>,
) -> Guarded<T> {
    tokio::select! {
        // A call that has finished wins over a cancellation that arrives at the same moment.
        biased;
        outcome = AssertUnwindSafe(call).catch_unwind() => match outcome {
            Ok(finished) => Guarded::Finished(finished),
            Err(_panic) => Guarded::Panicked,
        },
        () = cancelled => Guarded::Cancelled,
    }
}

fn tool_error(message: &str) -> CallToolResponse {
    CallToolResult::error(vec![ContentBlock::text(message)]).into()
}

/// What a caller over the tool-call budget is told. An AI model reads this, so it says what
/// happened and exactly what to do.
fn rate_limited_message(limit: usize, wait: Duration) -> String {
    let seconds = wait
        .as_secs()
        .saturating_add(u64::from(wait.subsec_nanos() > 0))
        .max(1);
    format!(
        "RATE_LIMITED: You have made {limit} lookups in the last minute. Wait {seconds} seconds, \
         then ask again."
    )
}

/// rmcp answers arguments that do not fit a tool's schema with a tool error of its own wording.
/// The same error, starting with a code like every other one.
fn with_a_code_for_bad_arguments(response: CallToolResponse) -> CallToolResponse {
    let CallToolResponse::Complete(result) = &response else {
        return response;
    };
    let problem = match result.content.as_slice() {
        [only] if result.is_error == Some(true) => only
            .as_text()
            .and_then(|text| text.text.strip_prefix(BAD_ARGUMENTS_PREFIX)),
        _ => None,
    };
    match problem {
        // The SDK's sentence quotes the value it could not read, however long that is.
        Some(problem) => tool_error(&format!(
            "INVALID_REQUEST: The arguments do not fit this tool: {}. Check them against the \
             tool's input schema.",
            shape::cut(problem.trim().trim_end_matches('.'), BAD_ARGUMENTS_SHOWN)
        )),
        None => response,
    }
}

/// The status word for the per-call log line.
fn status_of(response: &CallToolResponse, meter: &Meter) -> &'static str {
    match response {
        CallToolResponse::Complete(_) if meter.tripped() => "tripwire",
        CallToolResponse::Complete(result) if result.is_error == Some(true) => "tool_error",
        _ => "ok",
    }
}

/// How much text a reply carries, for the per-call log line.
fn text_bytes(response: &CallToolResponse) -> usize {
    match response {
        CallToolResponse::Complete(result) => result
            .content
            .iter()
            .filter_map(|block| block.as_text())
            .map(|text| text.text.len())
            .sum(),
        _ => 0,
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

    use std::{
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        time::Duration,
    };

    use super::*;

    /// Tells the test when the future that owns it has been dropped.
    struct DropFlag(Arc<AtomicBool>);

    impl Drop for DropFlag {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    #[tokio::test]
    async fn a_call_that_finishes_is_passed_through() {
        let outcome = guard(async { 7 }, std::future::pending()).await;
        assert!(matches!(outcome, Guarded::Finished(7)));
    }

    #[tokio::test]
    async fn a_panic_is_caught_even_after_the_call_has_waited() {
        fn explode() -> u8 {
            panic!("a panic inside a tool");
        }
        let call = async {
            tokio::task::yield_now().await;
            tokio::time::sleep(Duration::from_millis(5)).await;
            explode()
        };
        let outcome =
            tokio::time::timeout(Duration::from_secs(1), guard(call, std::future::pending()))
                .await
                .expect("a panicking call must end at once");
        assert!(matches!(outcome, Guarded::Panicked));
    }

    #[tokio::test]
    async fn cancelling_ends_the_call_and_drops_what_it_was_doing() {
        let dropped = Arc::new(AtomicBool::new(false));
        let flag = DropFlag(Arc::clone(&dropped));
        let (cancel, cancelled) = tokio::sync::oneshot::channel::<()>();

        let call = async move {
            let _held = flag;
            // Stands for a staff API call that never answers.
            std::future::pending::<()>().await;
        };
        let guarded = tokio::spawn(guard(call, async move {
            let _ = cancelled.await;
        }));

        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(
            !dropped.load(Ordering::SeqCst),
            "nothing is dropped before the cancellation"
        );
        cancel.send(()).unwrap();

        let outcome = tokio::time::timeout(Duration::from_secs(1), guarded)
            .await
            .expect("a cancelled call must end at once")
            .unwrap();
        assert!(matches!(outcome, Guarded::Cancelled));
        assert!(dropped.load(Ordering::SeqCst), "the tool's future is gone");
    }

    #[tokio::test]
    async fn a_finished_call_wins_over_a_cancellation_at_the_same_moment() {
        let outcome = guard(async { "done" }, async {}).await;
        assert!(matches!(outcome, Guarded::Finished("done")));
    }

    #[test]
    fn the_log_line_tells_a_tool_error_from_a_result() {
        let meter = Meter::new();
        let fine: CallToolResponse =
            CallToolResult::success(vec![ContentBlock::text("12345")]).into();
        assert_eq!(status_of(&fine, &meter), "ok");
        assert_eq!(text_bytes(&fine), 5);

        let failed = tool_error(PANIC_MESSAGE);
        assert_eq!(status_of(&failed, &meter), "tool_error");
        assert_eq!(text_bytes(&failed), PANIC_MESSAGE.len());
        assert!(PANIC_MESSAGE.starts_with("INTERNAL: "));

        // An answer the tripwire stopped is its own kind of failure.
        meter.note_tripwire();
        assert_eq!(status_of(&failed, &meter), "tripwire");
    }

    fn text_of(response: &CallToolResponse) -> &str {
        let CallToolResponse::Complete(result) = response else {
            panic!("a finished tool call");
        };
        &result.content[0].as_text().unwrap().text
    }

    #[test]
    fn a_tool_call_ends_before_the_request_it_belongs_to() {
        assert_eq!(
            tool_call_time(Duration::from_secs(30)),
            Duration::from_secs(27)
        );
        // The key check of step 4 fits behind a tool call that used all of its time.
        assert!(KEY_CHECK_TIMEOUT <= KEPT_BACK);
        // A long request keeps back three seconds and no more; a short one a fifth.
        assert_eq!(
            tool_call_time(Duration::from_secs(300)),
            Duration::from_secs(297)
        );
        assert_eq!(
            tool_call_time(Duration::from_secs(5)),
            Duration::from_secs(4)
        );
        assert_eq!(tool_call_time(Duration::ZERO), Duration::ZERO);
        for seconds in [1, 5, 30, 600] {
            let whole = Duration::from_secs(seconds);
            assert!(tool_call_time(whole) < whole, "{seconds}");
        }
    }

    #[test]
    fn the_instructions_explain_the_marks_an_answer_can_hold() {
        use crate::{scrub, shape};

        for mark in [
            scrub::LINK_REMOVED,
            scrub::PHONE_REMOVED,
            scrub::ACCESS_REMOVED,
            shape::CUT_MARKER,
        ] {
            assert!(INSTRUCTIONS.contains(mark), "{mark}");
        }
        // And how to get the one thing that is only withheld by default.
        assert!(INSTRUCTIONS.contains(r#"get_applicant with sections ["contact"]"#));
        assert!(INSTRUCTIONS.contains("Every tool only reads, except prepare_change"));
        assert!(!INSTRUCTIONS.contains('\n'));
    }

    #[test]
    fn a_caller_over_the_budget_is_told_how_long_to_wait() {
        assert_eq!(
            rate_limited_message(60, Duration::from_millis(34_001)),
            "RATE_LIMITED: You have made 60 lookups in the last minute. Wait 35 seconds, then ask again."
        );
        assert!(rate_limited_message(5, Duration::ZERO).contains("Wait 1 seconds"));
        assert!(rate_limited_message(5, Duration::from_secs(60)).contains("Wait 60 seconds"));
    }

    #[test]
    fn bad_arguments_get_a_code_and_everything_else_is_left_alone() {
        let from_rmcp = tool_error(
            "failed to deserialize parameters: unknown field `limt`, expected one of `query`, `limit`",
        );
        assert_eq!(
            text_of(&with_a_code_for_bad_arguments(from_rmcp)),
            "INVALID_REQUEST: The arguments do not fit this tool: unknown field `limt`, expected \
             one of `query`, `limit`. Check them against the tool's input schema."
        );

        // A value of any length can be sent where a number belongs; the error stays short.
        let huge = tool_error(&format!(
            "failed to deserialize parameters: invalid type: string \"{}\", expected u32",
            "9".repeat(60_000)
        ));
        let shortened = with_a_code_for_bad_arguments(huge);
        assert!(
            text_of(&shortened).len() < 600,
            "{}",
            text_of(&shortened).len()
        );
        assert!(text_of(&shortened).contains(shape::CUT_MARKER));
        assert!(text_of(&shortened).ends_with("Check them against the tool's input schema."));

        for untouched in [
            tool_error("FORBIDDEN: Your role cannot read this."),
            tool_error("something failed to deserialize parameters: later in the text"),
            CallToolResult::success(vec![ContentBlock::text(
                "failed to deserialize parameters: but this is a result",
            )])
            .into(),
        ] {
            let before = text_of(&untouched).to_owned();
            assert_eq!(text_of(&with_a_code_for_bad_arguments(untouched)), before);
        }
    }

    #[test]
    fn the_server_names_itself_and_not_the_sdk() {
        let info = AdminMcp::new(&Config::local(0)).unwrap().get_info();
        assert_eq!(info.server_info.name, "olentra-admin-mcp");
        assert_eq!(info.server_info.title.as_deref(), Some("Olentra Admin"));
        assert_eq!(info.server_info.version, env!("CARGO_PKG_VERSION"));
        assert!(info.capabilities.tools.is_some());
        // No promise to announce list changes: that needs a stream, and replies here are plain JSON.
        assert_eq!(
            serde_json::to_value(&info.capabilities).unwrap(),
            serde_json::json!({ "tools": {} })
        );
        assert!(info.instructions.is_some());
    }
}
