//! The MCP handler: what the server says about itself, the joined tool router, and the guard
//! around every tool call.

use std::{panic::AssertUnwindSafe, time::Instant};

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

use crate::{auth::StaffKey, tools};

/// Name clients see for this server.
pub const SERVER_NAME: &str = "olentra-admin-mcp";
/// Human-readable name clients show next to [`SERVER_NAME`].
pub const SERVER_TITLE: &str = "Olentra Admin (read-only)";

const INSTRUCTIONS: &str = "Read-only lookups for Olentra internship staff. Every call runs with \
    the staff member's own role and permissions, taken from the staff key that the client sends. \
    Nothing here changes data. Results are JSON text; a failed call is a tool error that starts \
    with a code, for example 'FORBIDDEN: ...'.";

const PANIC_MESSAGE: &str = "INTERNAL: The tool stopped unexpectedly and returned nothing. \
    Nothing was changed. Try again; if it keeps happening, report the tool name and the time.";
const CANCELLED_MESSAGE: &str = "CANCELLED: The request ended before the tool finished.";

/// The MCP server. One instance is shared by every request (the HTTP service hands out clones of
/// an `Arc`), so it must stay cheap to share and hold no per-caller state.
pub struct AdminMcp {
    tool_router: ToolRouter<Self>,
    info: ServerConfig,
}

impl AdminMcp {
    pub fn new() -> Self {
        let info = ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            // Without this, rmcp reports its own crate name and version.
            .with_server_info(
                Implementation::new(SERVER_NAME, env!("CARGO_PKG_VERSION"))
                    .with_title(SERVER_TITLE),
            )
            .with_instructions(INSTRUCTIONS);
        Self {
            tool_router: tools::router(),
            info,
        }
    }
}

impl Default for AdminMcp {
    fn default() -> Self {
        Self::new()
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

    /// Runs one tool call under [`guard`] and writes the one log line every call gets.
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let started = Instant::now();
        // The name comes from the client, so only a name this server knows goes into the log.
        let tool = self
            .tool_router
            .get(&request.name)
            .map_or_else(|| "(unknown)".to_owned(), |known| known.name.to_string());
        let key_tag = staff_key(&context).ok().map(|key| key.tag());
        let cancelled = context.ct.clone();

        let call = self
            .tool_router
            .call(ToolCallContext::new(self, request, context));
        let (status, reply) = match guard(call, cancelled.cancelled()).await {
            Guarded::Finished(Ok(response)) => (status_of(&response), Ok(response)),
            Guarded::Finished(Err(error)) => ("protocol_error", Err(error)),
            Guarded::Panicked => ("panic", Ok(tool_error(PANIC_MESSAGE))),
            // Nobody is waiting for this reply any more, but the handler still has to return one.
            Guarded::Cancelled => ("cancelled", Ok(tool_error(CANCELLED_MESSAGE))),
        };

        let total_us = u64::try_from(started.elapsed().as_micros()).unwrap_or(u64::MAX);
        let bytes_out = reply.as_ref().map_or(0, text_bytes);
        let key = key_tag.as_ref().map(tracing::field::display);
        if status == "panic" {
            tracing::error!(tool, key, status, total_us, bytes_out, "tool call");
        } else {
            tracing::info!(tool, key, status, total_us, bytes_out, "tool call");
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

/// The status word for the per-call log line.
fn status_of(response: &CallToolResponse) -> &'static str {
    match response {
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
        let fine: CallToolResponse =
            CallToolResult::success(vec![ContentBlock::text("12345")]).into();
        assert_eq!(status_of(&fine), "ok");
        assert_eq!(text_bytes(&fine), 5);

        let failed = tool_error(PANIC_MESSAGE);
        assert_eq!(status_of(&failed), "tool_error");
        assert_eq!(text_bytes(&failed), PANIC_MESSAGE.len());
        assert!(PANIC_MESSAGE.starts_with("INTERNAL: "));
    }

    #[test]
    fn the_server_names_itself_and_not_the_sdk() {
        let info = AdminMcp::new().get_info();
        assert_eq!(info.server_info.name, "olentra-admin-mcp");
        assert_eq!(
            info.server_info.title.as_deref(),
            Some("Olentra Admin (read-only)")
        );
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
