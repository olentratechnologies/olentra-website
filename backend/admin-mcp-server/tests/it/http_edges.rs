//! Plain HTTP requests against the real router, written from the protocol description rather
//! than through rmcp's client.

#[cfg(feature = "spike")]
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::harness::{TestServer, generated_key, http_client, json_reply};

/// The request cap of the MCP endpoint.
const MAX_BODY: usize = 64 * 1024;

fn tools_list() -> Value {
    json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })
}

// ---------------------------------------------------------------------------------------------
// Both protocol generations answer with one plain JSON body.
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tools_list_answers_plain_json_in_the_older_form() {
    let server = TestServer::start().await;
    let client = http_client();

    // No MCP-Protocol-Version header at all: the form 2025-03-26 clients send.
    let response = server
        .post_legacy(&client, &tools_list())
        .send()
        .await
        .unwrap();
    assert!(response.headers().get("mcp-session-id").is_none());
    let body = json_reply(response, 200).await;

    assert_eq!(body["jsonrpc"], "2.0");
    assert_eq!(body["id"], 1);
    assert!(body["result"]["tools"].is_array(), "{body}");
    // The caching hints belong to 2026-07-28 only.
    assert!(body["result"].get("ttlMs").is_none(), "{body}");
    assert!(body["result"].get("cacheScope").is_none(), "{body}");
    assert!(body["result"].get("resultType").is_none(), "{body}");

    // The same with the header a 2025-06-18 or 2025-11-25 client sends.
    for version in ["2025-06-18", "2025-11-25"] {
        let response = server
            .post_legacy(&client, &tools_list())
            .header("MCP-Protocol-Version", version)
            .send()
            .await
            .unwrap();
        let body = json_reply(response, 200).await;
        assert!(body["result"]["tools"].is_array(), "{version}: {body}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tools_list_answers_plain_json_in_the_2026_07_28_form() {
    let server = TestServer::start().await;
    let client = http_client();

    let response = server
        .post_modern(&client, 7, "tools/list", Value::Null)
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;

    assert_eq!(body["id"], 7);
    assert!(body["result"]["tools"].is_array(), "{body}");
    assert_eq!(body["result"]["resultType"], "complete", "{body}");
    // The list is the same for every key and may change between builds: do not cache, public.
    assert_eq!(body["result"]["ttlMs"], 0, "{body}");
    assert_eq!(body["result"]["cacheScope"], "public", "{body}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_older_handshake_is_answered_without_a_session() {
    let server = TestServer::start().await;
    let client = http_client();
    let initialize = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": { "name": "raw-http-test", "version": "0" }
        }
    });

    let response = server
        .post_legacy(&client, &initialize)
        .send()
        .await
        .unwrap();
    assert!(
        response.headers().get("mcp-session-id").is_none(),
        "a stateless server must not hand out a session"
    );
    let body = json_reply(response, 200).await;
    let result = &body["result"];

    assert_eq!(result["protocolVersion"], "2025-06-18", "{body}");
    assert_eq!(result["serverInfo"]["name"], "olentra-admin-mcp", "{body}");
    assert_eq!(result["serverInfo"]["title"], "Olentra Admin", "{body}");
    assert_eq!(
        result["serverInfo"]["version"],
        env!("CARGO_PKG_VERSION"),
        "{body}"
    );
    assert!(result["capabilities"]["tools"].is_object(), "{body}");
    assert!(
        result["instructions"]
            .as_str()
            .is_some_and(|text| text.contains("except prepare_change")),
        "{body}"
    );

    // The notification that ends the handshake is accepted and has no reply body.
    let initialized = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    let response = server
        .post_legacy(&client, &initialized)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 202);
    assert!(response.text().await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_notification_answers_202_in_both_forms() {
    let server = TestServer::start().await;
    let client = http_client();
    let cancelled = json!({
        "jsonrpc": "2.0",
        "method": "notifications/cancelled",
        "params": { "requestId": 1, "reason": "test" }
    });

    let response = server
        .post_legacy(&client, &cancelled)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 202);

    let response = server
        .post(&client)
        .header("MCP-Protocol-Version", "2026-07-28")
        .header("Mcp-Method", "notifications/cancelled")
        .body(cancelled.to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 202);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ping_and_listen_get_a_prompt_answer_in_each_form() {
    let server = TestServer::start().await;
    let client = http_client();

    // The older form has a ping.
    let ping = json!({ "jsonrpc": "2.0", "id": 11, "method": "ping" });
    let response = server.post_legacy(&client, &ping).send().await.unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(body["result"], json!({}), "{body}");

    // 2026-07-28 has none. And a client on that version may ask for a stream of change notices
    // with `subscriptions/listen`; this server has nothing to announce and holds no stream open.
    // Both are answered at once as "no such method".
    let response = server
        .post_modern(&client, 12, "ping", Value::Null)
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 404).await;
    assert_eq!(body["id"], 12, "{body}");
    assert_eq!(body["error"]["code"], -32601, "{body}");

    let response = server
        .post_modern(
            &client,
            13,
            "subscriptions/listen",
            json!({ "notifications": { "toolsListChanged": true } }),
        )
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 404).await;
    assert_eq!(body["id"], 13, "{body}");
    assert_eq!(body["error"]["code"], -32601, "{body}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unknown_tool_is_a_protocol_error_not_a_hang() {
    let server = TestServer::start().await;
    let client = http_client();
    let call = json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": { "name": "no_such_tool", "arguments": {} }
    });

    let response = server.post_legacy(&client, &call).send().await.unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(body["id"], 3);
    assert_eq!(body["error"]["code"], -32602, "{body}");
}

#[cfg(feature = "spike")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tools_call_answers_plain_json_in_both_forms_and_the_key_reaches_the_tool() {
    let server = TestServer::start().await;
    let client = http_client();

    let call = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": { "name": "spike_key_tag", "arguments": {} }
    });
    let response = server.post_legacy(&client, &call).send().await.unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(body["id"], 2);
    assert_eq!(body["result"]["isError"], false, "{body}");
    assert_eq!(body["result"]["content"][0]["type"], "text", "{body}");
    assert_eq!(
        body["result"]["content"][0]["text"],
        server.key_tag(),
        "{body}"
    );
    assert!(body["result"].get("resultType").is_none(), "{body}");

    let response = server
        .post_modern(
            &client,
            9,
            "tools/call",
            json!({ "name": "spike_key_tag", "arguments": {} }),
        )
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(body["id"], 9);
    assert_eq!(body["result"]["isError"], false, "{body}");
    assert_eq!(
        body["result"]["content"][0]["text"],
        server.key_tag(),
        "{body}"
    );
    assert_eq!(body["result"]["resultType"], "complete", "{body}");

    // A different key on the same server gets its own tag: nothing is shared between callers.
    let other_key = generated_key();
    let response = server
        .post_legacy(&client, &call)
        .header("Authorization", format!("Bearer {other_key}"))
        .send()
        .await
        .unwrap();
    // `header` appends; two Authorization headers are refused outright.
    assert_eq!(response.status(), 401);
    let response = client
        .post(server.mcp_url())
        .header("Authorization", format!("Bearer {other_key}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(call.to_string())
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(
        body["result"]["content"][0]["text"],
        crate::harness::tag_of(&other_key),
        "{body}"
    );
    assert_ne!(crate::harness::tag_of(&other_key), server.key_tag());
}

#[cfg(feature = "spike")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_2026_07_28_form_checks_its_headers_against_the_body() {
    let server = TestServer::start().await;
    let client = http_client();

    // Mcp-Name says one tool, the body another: refused before any tool runs.
    let mut params = json!({ "name": "spike_key_tag", "arguments": {} });
    params["_meta"] = crate::harness::modern_meta();
    let body = json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": params });
    let response = server
        .post(&client)
        .header("MCP-Protocol-Version", "2026-07-28")
        .header("Mcp-Method", "tools/call")
        .header("Mcp-Name", "spike_panic")
        .body(body.to_string())
        .send()
        .await
        .unwrap();
    let reply = json_reply(response, 400).await;
    assert_eq!(reply["error"]["code"], -32020, "{reply}");

    // A version this server does not know.
    let response = server
        .post(&client)
        .header("MCP-Protocol-Version", "2099-01-01")
        .body(tools_list().to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 400);
}

// ---------------------------------------------------------------------------------------------
// The status table.
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_a_key_everything_on_the_endpoint_is_401() {
    let server = TestServer::start().await;
    let client = http_client();

    let post = client
        .post(server.mcp_url())
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(tools_list().to_string());
    let get = client.get(server.mcp_url());
    let delete = client.delete(server.mcp_url());
    // Requests rmcp itself would refuse with 403, 406 or 415 never get that far.
    let foreign_origin = client
        .post(server.mcp_url())
        .header("Origin", "http://evil.example")
        .body("{}");
    let foreign_host = client
        .post(server.mcp_url())
        .header("Host", "evil.example")
        .body("{}");
    let options = client.request(reqwest::Method::OPTIONS, server.mcp_url());

    for (name, request) in [
        ("POST", post),
        ("GET", get),
        ("DELETE", delete),
        ("POST with a foreign Origin", foreign_origin),
        ("POST with a foreign Host", foreign_host),
        ("OPTIONS", options),
    ] {
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), 401, "{name}");
        assert_eq!(
            response.headers().get("www-authenticate").unwrap(),
            r#"Bearer realm="olentra-admin-mcp""#,
            "{name}"
        );
        assert!(
            response
                .headers()
                .get("access-control-allow-origin")
                .is_none()
        );
        let body = json_reply(response, 401).await;
        assert_eq!(body["ok"], false, "{name}");
        assert_eq!(body["error"]["code"], "UNAUTHENTICATED", "{name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_malformed_key_is_401_and_says_the_token_is_invalid() {
    let server = TestServer::start().await;
    let client = http_client();
    let well_formed = generated_key();

    let agent_key = format!("Bearer olk_{}", "a".repeat(43));
    let too_short = format!("Bearer osk_{}", "a".repeat(42));
    let too_long = format!("Bearer osk_{}", "a".repeat(44));
    let bad_character = format!("Bearer osk_{}!", "a".repeat(42));
    let basic = format!("Basic {well_formed}");
    let bare = well_formed.clone();
    for value in [
        agent_key.as_str(),
        too_short.as_str(),
        too_long.as_str(),
        bad_character.as_str(),
        basic.as_str(),
        bare.as_str(),
        "Bearer",
    ] {
        let response = client
            .post(server.mcp_url())
            .header("Authorization", value)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .body(tools_list().to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 401, "{value}");
        assert_eq!(
            response.headers().get("www-authenticate").unwrap(),
            r#"Bearer realm="olentra-admin-mcp", error="invalid_token""#,
            "{value}"
        );
        // Never a pointer to OAuth metadata: this server has no sign-in flow.
        let text = response.text().await.unwrap();
        assert!(!text.contains("resource_metadata"), "{text}");
        assert!(
            !text.contains(&well_formed),
            "the reply must not echo the key"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_a_well_formed_key_the_transport_rules_apply() {
    let server = TestServer::start().await;
    let client = http_client();
    let body = tools_list().to_string();

    // GET and DELETE: there is no stream to open and no session to end.
    for method in [reqwest::Method::GET, reqwest::Method::DELETE] {
        let response = client
            .request(method.clone(), server.mcp_url())
            .header("Authorization", server.bearer())
            .header("Accept", "text/event-stream")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 405, "{method}");
        assert_eq!(response.headers().get("allow").unwrap(), "POST", "{method}");
    }

    // A browser page from another site.
    for origin in ["http://evil.example", "https://127.0.0.1:1", "null"] {
        let response = server
            .post(&client)
            .header("Origin", origin)
            .body(body.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 403, "Origin: {origin}");
    }

    // A name that only resolves to this machine through DNS rebinding, and the right name on
    // the wrong port.
    for host in [
        "evil.example",
        "evil.example:80",
        "127.0.0.1:1",
        "localhost",
    ] {
        let response = server
            .post(&client)
            .header("Host", host)
            .body(body.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 403, "Host: {host}");
    }

    // Accept must name both media types; a wildcard is not enough.
    for accept in ["application/json", "text/event-stream", "*/*"] {
        let response = client
            .post(server.mcp_url())
            .header("Authorization", server.bearer())
            .header("Content-Type", "application/json")
            .header("Accept", accept)
            .body(body.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 406, "Accept: {accept}");
    }

    for content_type in ["text/plain", "application/x-www-form-urlencoded"] {
        let response = client
            .post(server.mcp_url())
            .header("Authorization", server.bearer())
            .header("Content-Type", content_type)
            .header("Accept", "application/json, text/event-stream")
            .body(body.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 415, "Content-Type: {content_type}");
    }

    // Not JSON, and JSON that is not one JSON-RPC message.
    for bad in [
        "{not json",
        "[]",
        r#"[{"jsonrpc":"2.0","id":1,"method":"tools/list"}]"#,
    ] {
        let response = server.post(&client).body(bad).send().await.unwrap();
        assert_eq!(response.status(), 400, "body: {bad}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_body_over_64_kib_is_413_and_one_at_the_limit_is_served() {
    let server = TestServer::start().await;
    let client = http_client();
    // Spaces after a JSON value are still JSON, so the padding changes the size and nothing else.
    let padded = |total: usize| {
        let mut body = tools_list().to_string();
        body.push_str(&" ".repeat(total - body.len()));
        assert_eq!(body.len(), total);
        body
    };

    let response = server
        .post(&client)
        .body(padded(MAX_BODY))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200, "exactly at the limit");

    let response = server
        .post(&client)
        .body(padded(MAX_BODY + 1))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 413, "one byte over the limit");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_names_and_listed_origins_are_let_through() {
    let server = TestServer::start_with(|config| {
        config.allowed_origins = vec!["http://localhost:6274".to_owned()];
    })
    .await;
    let client = http_client();
    let body = tools_list().to_string();
    let port = server.port;

    for host in [
        format!("localhost:{port}"),
        format!("127.0.0.1:{port}"),
        format!("[::1]:{port}"),
    ] {
        let response = server
            .post(&client)
            .header("Host", &host)
            .body(body.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "Host: {host}");
    }

    let response = server
        .post(&client)
        .header("Origin", "http://localhost:6274")
        .body(body.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200, "the listed origin");

    for origin in [
        "http://localhost:6275",
        "https://localhost:6274",
        "http://evil.example",
    ] {
        let response = server
            .post(&client)
            .header("Origin", origin)
            .body(body.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 403, "Origin: {origin}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_empty_host_list_does_not_switch_the_host_check_off() {
    let server = TestServer::start_with(|config| config.allowed_hosts.clear()).await;
    let client = http_client();

    let response = server
        .post(&client)
        .header("Host", "evil.example")
        .body(tools_list().to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 403);

    let response = server
        .post_legacy(&client, &tools_list())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
}

// ---------------------------------------------------------------------------------------------
// Paths other than the endpoint.
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unknown_paths_and_oauth_discovery_paths_are_404_without_a_key() {
    let server = TestServer::start().await;
    let client = http_client();

    // After a 401 a client looks for these to start an OAuth sign-in. It has to find nothing;
    // a second 401 would send some clients round in circles.
    let mut requests = vec![];
    for path in [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
        "/.well-known/openid-configuration",
        "/",
        "/mcp/",
        "/mcp/extra",
        "/healthz/extra",
        "/favicon.ico",
    ] {
        requests.push((format!("GET {path}"), client.get(server.url(path))));
    }
    requests.push((
        "POST /register".to_owned(),
        client
            .post(server.url("/register"))
            .header("Content-Type", "application/json")
            .body(r#"{"client_name":"probe"}"#),
    ));
    requests.push(("POST /".to_owned(), client.post(server.url("/")).body("{}")));

    for (name, request) in requests {
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), 404, "{name}");
        assert!(
            response.headers().get("www-authenticate").is_none(),
            "{name}"
        );
        let body = json_reply(response, 404).await;
        assert_eq!(body["ok"], false, "{name}");
        assert_eq!(body["error"]["code"], "NOT_FOUND", "{name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn healthz_answers_without_a_key() {
    let server = TestServer::start().await;
    let client = http_client();

    let response = client.get(server.url("/healthz")).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers().get("content-type").unwrap(),
        "application/json"
    );
    assert_eq!(response.text().await.unwrap(), r#"{"ok":true}"#);

    let response = client.post(server.url("/healthz")).send().await.unwrap();
    assert_eq!(response.status(), 405);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_reply_may_be_cached() {
    let server = TestServer::start().await;
    let client = http_client();

    let replies = [
        client.get(server.url("/healthz")).send().await.unwrap(),
        client
            .get(server.url("/nothing-here"))
            .send()
            .await
            .unwrap(),
        client.get(server.mcp_url()).send().await.unwrap(),
        server
            .post_legacy(&client, &tools_list())
            .send()
            .await
            .unwrap(),
    ];
    for response in replies {
        let status = response.status();
        assert_eq!(
            response.headers().get("cache-control").unwrap(),
            "no-store",
            "{status}"
        );
        assert_eq!(
            response.headers().get("x-content-type-options").unwrap(),
            "nosniff",
            "{status}"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// The request budget of the gate. (The tool-call budget is in `limits.rs`.)
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_rate_limit_answers_429_with_retry_after_and_is_per_key() {
    let server = TestServer::start_with(|config| config.requests_per_minute = 3).await;
    let client = http_client();

    for call in 1..=3 {
        let response = server
            .post_legacy(&client, &tools_list())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "call {call} is inside the budget");
    }

    let response = server
        .post_legacy(&client, &tools_list())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 429);
    let retry_after: u64 = response
        .headers()
        .get("retry-after")
        .expect("a 429 says when to come back")
        .to_str()
        .unwrap()
        .parse()
        .expect("Retry-After is a number of seconds");
    assert!((1..=60).contains(&retry_after), "{retry_after}");
    let body = json_reply(response, 429).await;
    assert_eq!(body["error"]["code"], "RATE_LIMITED", "{body}");

    // Another staff member is not held up by the first one.
    let response = client
        .post(server.mcp_url())
        .header("Authorization", format!("Bearer {}", generated_key()))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(tools_list().to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);

    // Requests without a usable key never count against anyone.
    let response = client.post(server.mcp_url()).send().await.unwrap();
    assert_eq!(response.status(), 401);
}

// ---------------------------------------------------------------------------------------------
// A request can never hang.
// ---------------------------------------------------------------------------------------------

#[cfg(feature = "spike")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_panicking_tool_is_a_tool_error_within_a_second_and_the_server_carries_on() {
    let server = TestServer::start().await;
    let client = http_client();
    let panic_call = json!({
        "jsonrpc": "2.0",
        "id": 5,
        "method": "tools/call",
        "params": { "name": "spike_panic", "arguments": {} }
    });

    let started = Instant::now();
    let response = tokio::time::timeout(
        Duration::from_secs(1),
        server.post_legacy(&client, &panic_call).send(),
    )
    .await
    .expect("the older form must be answered within a second")
    .unwrap();
    let body = json_reply(response, 200).await;
    assert!(started.elapsed() < Duration::from_secs(1));
    assert_eq!(body["id"], 5);
    assert_eq!(body["result"]["isError"], true, "{body}");
    let text = body["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.starts_with("INTERNAL: "), "{text}");
    assert!(
        !text.contains("spike_panic was called"),
        "the panic message stays inside: {text}"
    );

    let response = tokio::time::timeout(
        Duration::from_secs(1),
        server
            .post_modern(
                &client,
                6,
                "tools/call",
                json!({ "name": "spike_panic", "arguments": {} }),
            )
            .send(),
    )
    .await
    .expect("the 2026-07-28 form must be answered within a second")
    .unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(body["result"]["isError"], true, "{body}");
    assert!(
        body["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("INTERNAL: "),
        "{body}"
    );

    // The server is still there, on the same connection and on a new one.
    for client in [client, http_client()] {
        let call = json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": { "name": "spike_key_tag", "arguments": {} }
        });
        let response = server.post_legacy(&client, &call).send().await.unwrap();
        let body = json_reply(response, 200).await;
        assert_eq!(
            body["result"]["content"][0]["text"],
            server.key_tag(),
            "{body}"
        );
        let response = server
            .post_legacy(&client, &tools_list())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
    }
}

// ---------------------------------------------------------------------------------------------
// Argument schemas.
// ---------------------------------------------------------------------------------------------

/// Keywords whose value is one schema.
const ONE_SCHEMA: [&str; 12] = [
    "items",
    "additionalItems",
    "additionalProperties",
    "unevaluatedItems",
    "unevaluatedProperties",
    "contains",
    "contentSchema",
    "propertyNames",
    "not",
    "if",
    "then",
    "else",
];
/// Keywords whose value is a list of schemas.
const SCHEMA_LIST: [&str; 5] = ["anyOf", "oneOf", "allOf", "prefixItems", "items"];
/// Keywords whose value is a map from a name to a schema.
const SCHEMA_MAP: [&str; 6] = [
    "properties",
    "patternProperties",
    "$defs",
    "definitions",
    "dependentSchemas",
    "dependencies",
];
/// Keywords that say something about the value. A schema with none of them accepts anything.
const SAYS_SOMETHING: [&str; 26] = [
    "type",
    "enum",
    "const",
    "format",
    "pattern",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "uniqueItems",
    "items",
    "prefixItems",
    "properties",
    "required",
    "additionalProperties",
    "anyOf",
    "oneOf",
    "allOf",
    "not",
    "$ref",
    "contains",
];

/// Lists what would make a tool's argument schema hard for some client to use:
///
/// - `$ref`: several clients do not follow references.
/// - `"type": [..]`: a client that sees two types guesses which one to send.
/// - `true` or `false` where a schema belongs, or a schema that constrains nothing: "anything",
///   with no description of what is wanted.
/// - `"default": null`: says nothing and contradicts a single-type schema.
/// - `"format"` on a number: a Rust type width such as `uint32`, which some clients reject.
///
/// The first three are what the MCP Inspector's `tools/list --strict` reports too (it lets a
/// `$ref` inside the document pass; this is stricter).
///
/// `"additionalProperties": false` is left alone: it is how `deny_unknown_fields` closes an
/// object and every client understands it.
fn schema_problems(schema: &Value, at: &str, problems: &mut Vec<String>) {
    let object = match schema {
        Value::Object(object) => object,
        Value::Bool(_) => {
            problems.push(format!("{at}: a boolean where a schema belongs"));
            return;
        }
        other => {
            problems.push(format!("{at}: not a schema: {other}"));
            return;
        }
    };
    if object.contains_key("$ref") {
        problems.push(format!("{at}: $ref"));
    }
    if object.get("type").is_some_and(Value::is_array) {
        problems.push(format!("{at}: \"type\" is a list"));
    }
    if !SAYS_SOMETHING
        .iter()
        .any(|keyword| object.contains_key(*keyword))
    {
        problems.push(format!("{at}: accepts any value"));
    }
    if object.get("default").is_some_and(Value::is_null) {
        problems.push(format!("{at}: \"default\" is null"));
    }
    let is_number = matches!(
        object.get("type").and_then(Value::as_str),
        Some("integer" | "number")
    );
    if is_number && object.contains_key("format") {
        problems.push(format!("{at}: a number with a \"format\""));
    }
    for keyword in ONE_SCHEMA {
        match object.get(keyword) {
            None | Some(Value::Array(_)) => {}
            Some(Value::Bool(false)) if keyword == "additionalProperties" => {}
            Some(inner) => schema_problems(inner, &format!("{at}/{keyword}"), problems),
        }
    }
    for keyword in SCHEMA_LIST {
        if let Some(Value::Array(list)) = object.get(keyword) {
            for (index, inner) in list.iter().enumerate() {
                schema_problems(inner, &format!("{at}/{keyword}/{index}"), problems);
            }
        }
    }
    for keyword in SCHEMA_MAP {
        if let Some(Value::Object(map)) = object.get(keyword) {
            for (name, inner) in map {
                schema_problems(inner, &format!("{at}/{keyword}/{name}"), problems);
            }
        }
    }
}

/// A second, blunt pass: the key `$ref` anywhere at all, including places the walk above does
/// not know to be schemas.
fn any_ref(value: &Value) -> bool {
    match value {
        Value::Object(object) => object.contains_key("$ref") || object.values().any(any_ref),
        Value::Array(list) => list.iter().any(any_ref),
        _ => false,
    }
}

#[test]
fn the_schema_walk_finds_what_it_is_meant_to_find() {
    let bad = json!({
        "type": "object",
        "properties": {
            "by_reference": { "$ref": "#/$defs/Status" },
            "two_types": { "type": ["string", "null"] },
            "anything": true,
            "list": { "type": "array", "items": { "anyOf": [{ "type": "string" }, false] } },
            "open_map": { "type": "object", "additionalProperties": true },
            "nested": { "type": "object", "properties": { "deep": { "type": ["integer", "null"] } } },
            "free_form": { "description": "Anything at all." },
            "no_default": { "type": "string", "default": null },
            "rust_width": { "type": "integer", "format": "uint32", "minimum": 1 },
            "float_width": { "type": "number", "format": "double" }
        },
        "$defs": { "Status": { "type": "string", "enum": ["a", "b"] } }
    });
    let mut problems = Vec::new();
    schema_problems(&bad, "bad", &mut problems);
    problems.sort();
    assert_eq!(
        problems,
        [
            "bad/properties/anything: a boolean where a schema belongs",
            "bad/properties/by_reference: $ref",
            "bad/properties/float_width: a number with a \"format\"",
            "bad/properties/free_form: accepts any value",
            "bad/properties/list/items/anyOf/1: a boolean where a schema belongs",
            "bad/properties/nested/properties/deep: \"type\" is a list",
            "bad/properties/no_default: \"default\" is null",
            "bad/properties/open_map/additionalProperties: a boolean where a schema belongs",
            "bad/properties/rust_width: a number with a \"format\"",
            "bad/properties/two_types: \"type\" is a list",
        ]
    );
    assert!(any_ref(&bad));

    let good = json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["status"],
        "properties": {
            "query": { "type": "string" },
            "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25 },
            "day": { "type": "string", "format": "date" },
            "status": { "type": "string", "enum": ["a", "b"] },
            "sections": { "type": "array", "default": [], "items": { "type": "string", "enum": ["x"] } }
        }
    });
    let mut problems = Vec::new();
    schema_problems(&good, "good", &mut problems);
    assert_eq!(problems, Vec::<String>::new());
    assert!(!any_ref(&good));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_tool_has_a_schema_every_client_can_use() {
    let server = TestServer::start().await;
    let client = http_client();

    let response = server
        .post_legacy(&client, &tools_list())
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    let tools = body["result"]["tools"].as_array().unwrap();
    // The real tools, and with the spike feature its four probes. The list is not pinned here:
    // a new tool is checked by this test without anyone touching it.
    let probes = tools
        .iter()
        .filter(|tool| tool["name"].as_str().unwrap().starts_with("spike_"))
        .count();
    assert_eq!(
        probes,
        if cfg!(feature = "spike") { 4 } else { 0 },
        "{body}"
    );
    assert!(tools.len() - probes >= 2, "{body}");

    let mut problems = Vec::new();
    for tool in tools {
        let name = tool["name"].as_str().unwrap();
        let schema = &tool["inputSchema"];
        assert_eq!(schema["type"], "object", "{name}: {schema}");
        schema_problems(schema, name, &mut problems);
        if any_ref(schema) {
            problems.push(format!("{name}: $ref somewhere in the schema"));
        }

        // Every tool is a lookup and says so.
        assert!(
            tool["title"]
                .as_str()
                .is_some_and(|title| !title.is_empty()),
            "{name}"
        );
        assert!(
            tool["description"]
                .as_str()
                .is_some_and(|text| !text.is_empty()),
            "{name}"
        );
        // What a model reads is on one line each: the tool's description and every argument's.
        assert!(
            !tool.to_string().contains("\\n"),
            "{name}: a description has a line break in it"
        );
        let looks_up = name != "prepare_change";
        assert_eq!(
            tool["annotations"],
            json!({
                "readOnlyHint": looks_up,
                "destructiveHint": !looks_up,
                "idempotentHint": looks_up,
                "openWorldHint": !looks_up
            }),
            "{name}"
        );
    }
    assert_eq!(problems, Vec::<String>::new());
}

#[cfg(feature = "spike")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_argument_patterns_give_plain_single_type_schemas() {
    let server = TestServer::start().await;
    let client = http_client();

    let response = server
        .post_legacy(&client, &tools_list())
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    let tools = body["result"]["tools"].as_array().unwrap();
    // The list is in alphabetical order, with the probes among the real tools.
    let names: Vec<&str> = tools
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    let mut sorted = names.clone();
    sorted.sort_unstable();
    assert_eq!(names, sorted);
    let probes: Vec<&str> = names
        .iter()
        .copied()
        .filter(|name| name.starts_with("spike_"))
        .collect();
    assert_eq!(
        probes,
        [
            "spike_empty_batch",
            "spike_key_tag",
            "spike_panic",
            "spike_schema"
        ]
    );

    let schema = tools
        .iter()
        .find(|tool| tool["name"] == "spike_schema")
        .map(|tool| &tool["inputSchema"])
        .unwrap();
    // What the argument rules give, in full. If a new version of the schema generator changes any
    // of this, the change shows up here instead of in some client.
    //
    // - `deny_unknown_fields` closes the object, and only the field without a default is required.
    // - The optional string and the optional integer have one type each: no "null", no `$ref`.
    // - The enum and the list of enums are written out in place.
    // - Field comments become the descriptions a model reads.
    // - No `"default": null` and no `"format": "uint32"`: the server removes those.
    assert_eq!(
        *schema,
        json!({
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "type": "object",
            "additionalProperties": false,
            "required": ["status"],
            "properties": {
                "query": { "type": "string", "description": "Free text to echo back." },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 100,
                    "description": "A whole number from 1 to 100 to echo back."
                },
                "status": {
                    "type": "string",
                    "enum": ["applied", "shortlisted", "selected"],
                    "description": "One status."
                },
                "sections": {
                    "type": "array",
                    "default": [],
                    "items": { "type": "string", "enum": ["profile", "reviews", "emails"] },
                    "description": "Any number of sections."
                }
            }
        })
    );

    // A tool without arguments still has an object schema.
    let no_arguments = tools
        .iter()
        .find(|tool| tool["name"] == "spike_key_tag")
        .map(|tool| &tool["inputSchema"])
        .unwrap();
    assert_eq!(*no_arguments, json!({ "type": "object", "properties": {} }));
}

#[cfg(feature = "spike")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn arguments_are_checked_and_a_bad_one_is_a_tool_error() {
    let server = TestServer::start().await;
    let client = http_client();
    let call = |id: u64, arguments: Value| {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": "spike_schema", "arguments": arguments }
        })
    };
    let text_of = |body: &Value| {
        body["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned()
    };

    // Everything given. A query that looks like a number stays a string.
    let all = json!({ "query": "2026", "limit": 5, "status": "selected", "sections": ["emails", "profile"] });
    let response = server
        .post_legacy(&client, &call(1, all.clone()))
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(body["result"]["isError"], false, "{body}");
    assert_eq!(serde_json::from_str::<Value>(&text_of(&body)).unwrap(), all);

    // Only the required argument: the optional ones are simply absent.
    let response = server
        .post_legacy(&client, &call(2, json!({ "status": "applied" })))
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(body["result"]["isError"], false, "{body}");
    assert_eq!(
        serde_json::from_str::<Value>(&text_of(&body)).unwrap(),
        json!({ "query": null, "limit": null, "status": "applied", "sections": [] })
    );

    // Each of these is the caller's mistake: a tool error the model can read, not a protocol
    // error and not a hang.
    for (why, arguments) in [
        (
            "a misspelt argument",
            json!({ "status": "applied", "limt": 5 }),
        ),
        ("a value outside the enum", json!({ "status": "Applied" })),
        ("a missing required argument", json!({ "query": "x" })),
        (
            "a number where text belongs",
            json!({ "status": "applied", "query": 2026 }),
        ),
        (
            "text where a number belongs",
            json!({ "status": "applied", "limit": "5" }),
        ),
        (
            "a number outside the range",
            json!({ "status": "applied", "limit": 101 }),
        ),
        ("zero", json!({ "status": "applied", "limit": 0 })),
        (
            "a negative number",
            json!({ "status": "applied", "limit": -1 }),
        ),
        (
            "an unknown section",
            json!({ "status": "applied", "sections": ["notes"] }),
        ),
    ] {
        let response = server
            .post_legacy(&client, &call(3, arguments))
            .send()
            .await
            .unwrap();
        let body = json_reply(response, 200).await;
        assert_eq!(body["result"]["isError"], true, "{why}: {body}");
        assert!(body.get("error").is_none(), "{why}: {body}");
        // Whoever noticed the mistake, the SDK or the tool, the error starts with the same code.
        assert!(
            text_of(&body).starts_with("INVALID_REQUEST: "),
            "{why}: {body}"
        );
    }

    // What the SDK says about the mistake is passed on, so the caller can correct it.
    let response = server
        .post_legacy(&client, &call(4, json!({ "status": "applied", "limt": 5 })))
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(
        text_of(&body),
        "INVALID_REQUEST: The arguments do not fit this tool: unknown field `limt`, expected one \
         of `query`, `limit`, `status`, `sections`. Check them against the tool's input schema."
    );
}
