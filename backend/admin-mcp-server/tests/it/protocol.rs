//! rmcp's own client against the real router, in each of the three ways a client can start:
//! the older `initialize` handshake, `server/discover`, and "probe, then fall back".

use rmcp::{
    ClientLifecycleMode, ClientServiceExt, RoleClient,
    model::{CallToolRequestParams, CallToolResult, ClientConfig, ProtocolVersion},
    service::RunningService,
    transport::{
        StreamableHttpClientTransport, streamable_http_client::StreamableHttpClientTransportConfig,
    },
};
use serde_json::{Value, json};

use crate::harness::{TestServer, http_client};

type Client = RunningService<RoleClient, ClientConfig>;

fn transport(server: &TestServer, key: &str) -> StreamableHttpClientTransport<reqwest::Client> {
    StreamableHttpClientTransport::with_client(
        http_client(),
        // The key goes in bare; the transport writes the "Bearer " in front of it.
        StreamableHttpClientTransportConfig::with_uri(server.mcp_url()).auth_header(key),
    )
}

async fn connect(server: &TestServer, lifecycle: ClientLifecycleMode) -> Client {
    ClientConfig::default()
        .serve_with_lifecycle(transport(server, &server.key), lifecycle)
        .await
        .expect("the client should connect")
}

fn text_of(result: &CallToolResult) -> &str {
    assert_eq!(result.content.len(), 1, "one text block: {result:?}");
    &result.content[0].as_text().expect("a text block").text
}

/// What every kind of client must be able to do: see the tools and call them.
async fn list_and_call(server: &TestServer, client: &Client) {
    let tools = client.list_tools(None).await.unwrap().tools;
    let names: Vec<&str> = tools.iter().map(|tool| tool.name.as_ref()).collect();
    // The probes this test calls, and the real tools beside them (not pinned here, so that a
    // new tool needs no change to this file).
    for probe in ["spike_key_tag", "spike_panic", "spike_schema"] {
        assert!(names.contains(&probe), "{probe} is missing: {names:?}");
    }
    assert!(names.contains(&"whoami"), "{names:?}");
    for tool in &tools {
        assert!(tool.title.is_some(), "{}", tool.name);
        let hints = tool.annotations.as_ref().expect("annotations");
        // The one tool that is not a lookup says so.
        if tool.name == "prepare_change" {
            assert_eq!(hints.read_only_hint, Some(false));
            assert_eq!(hints.destructive_hint, Some(true));
            continue;
        }
        assert_eq!(hints.read_only_hint, Some(true), "{}", tool.name);
        assert_eq!(hints.destructive_hint, Some(false), "{}", tool.name);
        assert_eq!(hints.idempotent_hint, Some(true), "{}", tool.name);
        assert_eq!(hints.open_world_hint, Some(false), "{}", tool.name);
    }

    // The key the client sent is the key the tool sees.
    let result = client
        .call_tool(CallToolRequestParams::new("spike_key_tag"))
        .await
        .unwrap();
    assert_eq!(result.is_error, Some(false), "{result:?}");
    assert_eq!(text_of(&result), server.key_tag());

    let arguments = json!({ "query": "2026", "status": "shortlisted", "sections": ["reviews"] });
    let result = client
        .call_tool(
            CallToolRequestParams::new("spike_schema")
                .with_arguments(arguments.as_object().unwrap().clone()),
        )
        .await
        .unwrap();
    assert_eq!(result.is_error, Some(false), "{result:?}");
    assert_eq!(
        serde_json::from_str::<Value>(text_of(&result)).unwrap(),
        json!({ "query": "2026", "limit": null, "status": "shortlisted", "sections": ["reviews"] })
    );

    // A tool that panics is a tool error for this client, and the next call still works.
    let result = client
        .call_tool(CallToolRequestParams::new("spike_panic"))
        .await
        .unwrap();
    assert_eq!(result.is_error, Some(true), "{result:?}");
    assert!(text_of(&result).starts_with("INTERNAL: "), "{result:?}");
    let result = client
        .call_tool(CallToolRequestParams::new("spike_key_tag"))
        .await
        .unwrap();
    assert_eq!(text_of(&result), server.key_tag());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_client_using_the_older_handshake_can_list_and_call() {
    let server = TestServer::start().await;
    let client = connect(&server, ClientLifecycleMode::Initialize).await;

    let info = client.peer_info().expect("the handshake result");
    let identity = info.server_info.as_ref().expect("the server names itself");
    assert_eq!(identity.name, "olentra-admin-mcp");
    assert_eq!(identity.title.as_deref(), Some("Olentra Admin"));
    assert_eq!(identity.version, env!("CARGO_PKG_VERSION"));
    assert!(
        info.instructions
            .as_deref()
            .is_some_and(|text| text.contains("except prepare_change"))
    );
    assert!(info.capabilities.tools.is_some());
    // The newest version that still has a handshake.
    assert_eq!(info.protocol_version, ProtocolVersion::V_2025_11_25);

    list_and_call(&server, &client).await;
    client.cancel().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_client_starting_with_discover_can_list_and_call() {
    let server = TestServer::start().await;
    let client = connect(
        &server,
        ClientLifecycleMode::Discover {
            preferred_versions: vec![ProtocolVersion::V_2026_07_28],
        },
    )
    .await;

    let info = client.peer_info().expect("the discover result");
    // A 2026-07-28 client finds the server's identity in the result's `_meta`.
    let identity = info.server_info.as_ref().expect("the server names itself");
    assert_eq!(identity.name, "olentra-admin-mcp");
    assert_eq!(identity.title.as_deref(), Some("Olentra Admin"));
    assert_eq!(identity.version, env!("CARGO_PKG_VERSION"));
    assert_eq!(info.protocol_version, ProtocolVersion::V_2026_07_28);
    assert!(
        info.instructions
            .as_deref()
            .is_some_and(|text| text.contains("except prepare_change"))
    );

    list_and_call(&server, &client).await;
    client.cancel().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_client_that_probes_first_can_list_and_call() {
    let server = TestServer::start().await;
    let client = connect(
        &server,
        ClientLifecycleMode::Auto {
            preferred_versions: vec![ProtocolVersion::V_2026_07_28],
            legacy_version: Some(ProtocolVersion::V_2025_11_25),
        },
    )
    .await;

    // This server answers the probe, so the client stays on the newer version.
    let info = client.peer_info().expect("the discover result");
    let identity = info.server_info.as_ref().expect("the server names itself");
    assert_eq!(identity.name, "olentra-admin-mcp");
    assert_eq!(info.protocol_version, ProtocolVersion::V_2026_07_28);

    list_and_call(&server, &client).await;
    client.cancel().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_client_without_a_usable_key_cannot_connect() {
    let server = TestServer::start().await;
    let agent_key = format!("olk_{}", "a".repeat(43));

    for lifecycle in [
        ClientLifecycleMode::Initialize,
        ClientLifecycleMode::Discover {
            preferred_versions: vec![ProtocolVersion::V_2026_07_28],
        },
    ] {
        let attempt = ClientConfig::default()
            .serve_with_lifecycle(transport(&server, &agent_key), lifecycle.clone())
            .await;
        assert!(
            attempt.is_err(),
            "{lifecycle:?} connected with a key of the wrong kind"
        );
    }
}
