//! Olentra admin MCP server.
//!
//! A read-only MCP server for internship staff: stateless Streamable HTTP with plain JSON
//! replies, one endpoint for both protocol generations (the older `initialize` handshake and
//! 2026-07-28). It holds no secrets and no business rules; every tool call is forwarded to the
//! staff API with the caller's own staff key.
//!
//! The binary (`src/main.rs`) only reads the environment. Everything else is here so that the
//! integration tests can start the real router with a [`Config`] built in code.
//!
//! Where things are:
//!
//! - [`auth`]: the staff key and the gate in front of the endpoint.
//! - [`server`]: the MCP handler and the guard around every tool call.
//! - [`staff_api`]: the one client for the staff API.
//! - [`ctx`]: what a tool works with (`ctx: Ctx`) and the per-call meter.
//! - [`shape`], [`scrub`], [`cache`]: keep-lists and text cutting; link and phone removal and
//!   the tripwire; the small cache.
//! - [`tools`]: one file per tool group, and `tools::common` with what they share.

use std::sync::Arc;

use axum::{
    Router,
    http::{
        HeaderValue, StatusCode,
        header::{CACHE_CONTROL, CONTENT_TYPE, X_CONTENT_TYPE_OPTIONS},
    },
    middleware,
    response::{IntoResponse, Response},
    routing::get,
    serve::ListenerExt,
};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::never::NeverSessionManager,
};
use tokio::net::TcpListener;

pub mod auth;
pub mod cache;
pub mod config;
pub mod ctx;
pub mod scrub;
pub mod server;
pub mod shape;
pub mod staff_api;
pub mod tools;

pub use config::Config;

use crate::{auth::AuthState, server::AdminMcp};

/// The path of the MCP endpoint.
pub const MCP_PATH: &str = "/mcp";
/// The path that answers 200 without a key, for start-up checks.
pub const HEALTH_PATH: &str = "/healthz";
/// Largest request body the MCP endpoint reads. Tool calls are small lookups.
pub const MAX_REQUEST_BODY_BYTES: usize = 64 * 1024;

/// The MCP service: one shared handler, no sessions.
pub type McpService = StreamableHttpService<Arc<AdminMcp>, NeverSessionManager>;

/// Builds the whole HTTP application.
///
/// - `POST /mcp`: the MCP endpoint, behind [`auth::require_staff_key`]. Everything that reaches
///   rmcp has a well-formed key, so rmcp's own refusals (405, 403, 406, 415, 413) are only seen
///   by callers that sent one.
/// - `GET /healthz`: `200 {"ok":true}` without a key.
/// - Anything else: 404 without a key. This matters for clients that look for OAuth discovery
///   documents after a 401: they must find nothing, not another 401.
///
/// Nothing is sent to the staff API here. `Err` carries one plain sentence and only happens when
/// the HTTP client for the staff API cannot be set up.
pub fn build_app(config: Config) -> Result<Router, String> {
    let auth = AuthState::new(&config);
    let handler = Arc::new(AdminMcp::new(&config)?);

    let transport = StreamableHttpServerConfig::default()
        // No sessions for clients on the older protocol versions either: every POST stands alone.
        .with_legacy_session_mode(false)
        // One application/json body per request. rmcp only falls back to an event stream when a
        // tool sends a notification before its result, which tools here never do.
        .with_json_response(true)
        .with_max_request_body_bytes(MAX_REQUEST_BODY_BYTES)
        .with_allowed_hosts(config.host_allow_list())
        .with_allowed_origins(config.allowed_origins.clone())
        // With an empty origin list rmcp would otherwise skip the Origin check altogether.
        .enforce_origin_validation();
    let mcp: McpService = StreamableHttpService::new(
        // Called for every request: it must stay a reference-count bump.
        move || Ok(Arc::clone(&handler)),
        Arc::new(NeverSessionManager::default()),
        transport,
    );

    Ok(Router::new()
        .route_service(MCP_PATH, mcp)
        // `route_layer`, not `layer`: the gate must not wrap the fallback.
        .route_layer(middleware::from_fn_with_state(
            auth,
            auth::require_staff_key,
        ))
        .route(HEALTH_PATH, get(healthz))
        .fallback(not_found)
        .layer(middleware::map_response(never_cache)))
}

/// Serves `app` until `shutdown` completes, then lets requests that are in flight finish.
pub async fn serve<F>(listener: TcpListener, app: Router, shutdown: F) -> std::io::Result<()>
where
    F: Future<Output = ()> + Send + 'static,
{
    // Replies are small and written in one piece; waiting to batch them only adds latency.
    let listener = listener.tap_io(|stream| {
        if let Err(error) = stream.set_nodelay(true) {
            tracing::debug!(%error, "could not set TCP_NODELAY on an accepted connection");
        }
    });
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown)
        .await
}

async fn healthz() -> Response {
    json_response(StatusCode::OK, r#"{"ok":true}"#.to_owned())
}

async fn not_found() -> Response {
    json_error(
        StatusCode::NOT_FOUND,
        "NOT_FOUND",
        "Nothing is served at this path. The MCP endpoint is POST /mcp.",
    )
}

/// Replies can carry personal data and depend on the caller's key: nothing may keep a copy.
async fn never_cache(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

/// A failure answered by this server itself, in the same shape the staff API uses:
/// `{"ok":false,"error":{"code":"...","message":"..."}}`.
pub(crate) fn json_error(status: StatusCode, code: &str, message: &str) -> Response {
    #[derive(serde::Serialize)]
    struct Failure<'a> {
        ok: bool,
        error: Detail<'a>,
    }
    #[derive(serde::Serialize)]
    struct Detail<'a> {
        code: &'a str,
        message: &'a str,
    }
    let failure = Failure {
        ok: false,
        error: Detail { code, message },
    };
    // Two string fields and a boolean always serialise; the fallback is only there so that this
    // function cannot fail.
    let body = serde_json::to_string(&failure)
        .unwrap_or_else(|_| r#"{"ok":false,"error":{"code":"INTERNAL","message":""}}"#.to_owned());
    json_response(status, body)
}

fn json_response(status: StatusCode, body: String) -> Response {
    (
        status,
        [(CONTENT_TYPE, HeaderValue::from_static("application/json"))],
        body,
    )
        .into_response()
}
