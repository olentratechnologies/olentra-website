//! Starts the real application for a test.

use std::sync::atomic::{AtomicU32, Ordering};

use olentra_admin_mcp::{Config, build_app, serve};
use serde_json::Value;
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

impl TestServer {
    pub async fn start() -> Self {
        Self::start_with(|_| {}).await
    }

    /// Starts a server after `adjust` has changed the settings it wants to test.
    pub async fn start_with(adjust: impl FnOnce(&mut Config)) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let mut config = Config::local(port);
        // High enough that only the rate-limit test reaches it.
        config.calls_per_minute = 1_000;
        adjust(&mut config);

        let app = build_app(config);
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
            key: generated_key(),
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
}

impl Drop for TestServer {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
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
