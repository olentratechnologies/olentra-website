//! The two budgets of a key, and the rule that a cached answer never stands in for a key check.

use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, WHOAMI, generated_key, http_client, json_reply};

fn tools_list() -> Value {
    json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })
}

// ---------------------------------------------------------------------------------------------
// Tool calls per minute: a tool error. POSTs per minute: a 429.
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tool_call_over_the_budget_is_a_tool_error_an_ai_model_can_read() {
    let server = TestServer::start_with(|config| config.calls_per_minute = 3).await;
    let client = http_client();

    for call in 1..=3 {
        let reply = server.call("whoami", json!({})).await;
        assert!(
            !reply.is_error,
            "call {call} is inside the budget: {}",
            reply.text
        );
    }
    assert_eq!(server.staff.seen().len(), 3);

    // The fourth is answered over HTTP 200, as a tool error with a sentence to act on, and the
    // tool is not run.
    let reply = server.call("whoami", json!({})).await;
    let text = reply.error();
    let (before, after) = text
        .split_once(" seconds, then ask again.")
        .unwrap_or_else(|| panic!("{text}"));
    assert_eq!(after, "", "{text}");
    let seconds = before
        .strip_prefix("RATE_LIMITED: You have made 3 lookups in the last minute. Wait ")
        .unwrap_or_else(|| panic!("{text}"));
    assert!(
        (1..=60).contains(&seconds.parse::<u32>().unwrap()),
        "{text}"
    );
    assert_eq!(
        server.staff.seen().len(),
        3,
        "no fourth request went upstream"
    );

    // The same in the 2026-07-28 form, and for another tool of the same key.
    let reply = server.call_modern("search_applications", json!({})).await;
    assert!(
        reply
            .error()
            .starts_with("RATE_LIMITED: You have made 3 lookups")
    );

    // Everything that is not a tool call still works: listing tools, the handshake.
    for _ in 0..10 {
        let response = server
            .post_legacy(&client, &tools_list())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
    }

    // Another staff member is not held up by the first one. (The stand-in does not know this
    // key, so the call gets as far as the staff API and is refused there, not here.)
    let call = json!({
        "jsonrpc": "2.0",
        "id": 9,
        "method": "tools/call",
        "params": { "name": "whoami", "arguments": {} }
    });
    let response = client
        .post(server.mcp_url())
        .header("Authorization", format!("Bearer {}", generated_key()))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(call.to_string())
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    let text = body["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.starts_with("UNAUTHENTICATED: "), "{text}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_calls_to_tools_that_exist_use_the_budget() {
    let server = TestServer::start_with(|config| config.calls_per_minute = 2).await;
    let client = http_client();

    // A misspelt tool name is a protocol error and costs nothing.
    for id in 0..5 {
        let call = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": "who_am_i", "arguments": {} }
        });
        let response = server.post_legacy(&client, &call).send().await.unwrap();
        let body = json_reply(response, 200).await;
        assert_eq!(body["error"]["code"], -32602, "{body}");
    }

    // A call with bad arguments reached a tool, so it counts.
    let refused = server
        .call("search_applications", json!({ "page_size": 500 }))
        .await;
    assert!(refused.error().starts_with("INVALID_REQUEST: "));
    assert!(!server.call("whoami", json!({})).await.is_error);
    assert!(
        server
            .call("whoami", json!({}))
            .await
            .error()
            .starts_with("RATE_LIMITED: ")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_gates_budget_counts_every_post_and_answers_429() {
    let server = TestServer::start_with(|config| {
        config.requests_per_minute = 4;
        config.calls_per_minute = 100;
    })
    .await;
    let client = http_client();

    // Two list requests and two tool calls: four POSTs, whatever they are.
    for _ in 0..2 {
        let response = server
            .post_legacy(&client, &tools_list())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
    }
    for _ in 0..2 {
        assert!(!server.call("whoami", json!({})).await.is_error);
    }

    // The fifth never reaches the MCP code: an HTTP error, with the time to wait in a header.
    let call = json!({
        "jsonrpc": "2.0",
        "id": 5,
        "method": "tools/call",
        "params": { "name": "whoami", "arguments": {} }
    });
    let response = server.post_legacy(&client, &call).send().await.unwrap();
    assert_eq!(response.status(), 429);
    let retry_after: u64 = response
        .headers()
        .get("retry-after")
        .expect("a 429 says when to come back")
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=60).contains(&retry_after), "{retry_after}");
    let body = json_reply(response, 429).await;
    assert_eq!(body["error"]["code"], "RATE_LIMITED", "{body}");
    assert_eq!(
        body["error"]["message"],
        format!("This staff key may make 4 requests a minute. Try again in {retry_after} seconds.")
    );
    assert_eq!(
        server.staff.seen().len(),
        2,
        "only the two tool calls went upstream"
    );
}

// ---------------------------------------------------------------------------------------------
// The cache never answers for a key on its own
// ---------------------------------------------------------------------------------------------

fn with_applications(server: &TestServer) {
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server
        .staff
        .answer("application.list", Answer::fixture("application_list"));
}

fn routes(server: &TestServer) -> Vec<String> {
    server
        .staff
        .seen()
        .iter()
        .map(|request| match request.calls().first() {
            Some(call) => format!("{} {}", request.verb, call["method"].as_str().unwrap()),
            None => format!("{} {}", request.verb, request.path),
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_cached_saves_round_trips_when_the_call_reads_anyway() {
    let server = TestServer::start().await;
    with_applications(&server);

    let first = server.call("search_applications", json!({})).await.json();
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST program.batches",
            "POST application.list"
        ]
    );

    // Within 30 seconds: who the key is and which batch is current are remembered. The list
    // itself is never cached, and reading it is what proves the key still works.
    server.staff.forget();
    let second = server.call("search_applications", json!({})).await.json();
    assert_eq!(routes(&server), ["POST application.list"]);
    assert_eq!(first, second);

    // The whoami tool is about the key itself, so it always asks.
    server.staff.forget();
    server.call("whoami", json!({})).await.json();
    server.call("whoami", json!({})).await.json();
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami", "GET /staff/v1/whoami"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_that_stopped_working_never_gets_an_answer_made_from_the_cache() {
    let server = TestServer::start().await;
    // A role that may not see applications: the tool answers from whoami alone.
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));

    let first = server.call("search_applications", json!({})).await.json();
    assert_eq!(first["applications"]["available"], false);
    assert_eq!(routes(&server), ["GET /staff/v1/whoami"]);

    // The key is revoked. Who it was is still in the cache for 30 seconds, and the tool would
    // need no read at all to repeat its answer.
    server.staff.forget();
    server.staff.answer(
        WHOAMI,
        Answer::refusal(
            401,
            "UNAUTHENTICATED",
            "Send a valid staff key: Authorization: Bearer osk_…",
        ),
    );
    let second = server.call("search_applications", json!({})).await;
    assert_eq!(second.error(), UNAUTHENTICATED);
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami"],
        "the key was checked before the answer left"
    );

    // And nothing about it is remembered after that.
    server.staff.forget();
    let third = server.call("search_applications", json!({})).await;
    assert!(third.error().starts_with("UNAUTHENTICATED: "));
    assert_eq!(routes(&server), ["GET /staff/v1/whoami"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cached_answer_is_let_through_once_the_key_has_been_checked() {
    let server = TestServer::start().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));

    let first = server.call("search_applications", json!({})).await.json();
    server.staff.forget();
    // The key still works: the second answer is the same, and it cost one key check.
    let second = server.call("search_applications", json!({})).await.json();
    assert_eq!(first, second);
    assert_eq!(routes(&server), ["GET /staff/v1/whoami"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_revoked_key_fails_on_its_next_read_even_when_who_it_was_is_cached() {
    let server = TestServer::start().await;
    with_applications(&server);
    assert!(!server.call("search_applications", json!({})).await.is_error);

    // Revoked: the staff API now refuses every request of the key.
    server.staff.forget();
    let refusal = Answer::refusal(
        401,
        "UNAUTHENTICATED",
        "Send a valid staff key: Authorization: Bearer osk_…",
    );
    server.staff.answer(WHOAMI, refusal.clone());
    server.staff.answer("application.list", refusal.clone());
    server.staff.answer("program.batches", refusal);

    let reply = server.call("search_applications", json!({})).await;
    assert!(
        reply.error().starts_with("UNAUTHENTICATED: "),
        "{}",
        reply.text
    );
    assert_eq!(
        routes(&server),
        ["POST application.list"],
        "the read failed; nobody had to ask twice"
    );
    assert!(!reply.text.contains("Asha"), "{}", reply.text);
}

const ACCESS_CHANGED: &str = "This staff account's access changed while the request ran, so \
    nothing was returned. Ask again.";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn access_that_changed_is_asked_for_again_and_clears_what_was_remembered() {
    let server = TestServer::start().await;
    with_applications(&server);
    let before = server.call("search_applications", json!({})).await.json();

    // The person's role was changed while a request ran. The staff API says so once; the same
    // request sent again runs with the access they have now.
    server.staff.forget();
    server.staff.answer_in_turn(
        "application.list",
        [
            Answer::refusal(409, "CONFLICT", ACCESS_CHANGED),
            Answer::fixture("application_list"),
        ],
    );
    let reply = server.call("search_applications", json!({})).await;
    assert_eq!(
        reply.json(),
        before,
        "the caller gets the answer, not the conflict"
    );
    assert_eq!(
        routes(&server),
        ["POST application.list", "POST application.list"],
        "who the key is and the batches were still remembered for this call"
    );

    // But what was remembered rested on the access they had before, so it is gone: the next call
    // starts from who the person is now.
    server.staff.forget();
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let again = server.call("search_applications", json!({})).await.json();
    assert_eq!(again["applications"]["available"], false);
    assert_eq!(
        again["applications"]["reason"],
        "This needs the applications.read permission."
    );
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami"],
        "nothing is read for a role that may not read it"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn access_that_keeps_changing_is_passed_on_in_the_staff_apis_words() {
    let server = TestServer::start().await;
    with_applications(&server);
    assert!(!server.call("search_applications", json!({})).await.is_error);

    server.staff.forget();
    server.staff.answer(
        "application.list",
        Answer::refusal(409, "CONFLICT", ACCESS_CHANGED),
    );
    let reply = server.call("search_applications", json!({})).await;
    assert_eq!(reply.error(), format!("CONFLICT: {ACCESS_CHANGED}"));
    // Asked twice. The call had used the cache and its read was refused, so the key was checked
    // as well before the answer left.
    assert_eq!(
        routes(&server),
        [
            "POST application.list",
            "POST application.list",
            "GET /staff/v1/whoami"
        ]
    );

    // What was remembered from before the change is gone: the batches are read again. Who the
    // key is was asked after the conflict, by that check, so that answer is the new one.
    server.staff.forget();
    server
        .staff
        .answer("application.list", Answer::fixture("application_list"));
    assert!(!server.call("search_applications", json!({})).await.is_error);
    assert_eq!(
        routes(&server),
        ["POST program.batches", "POST application.list"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tool_keeps_its_own_words_for_a_failed_read_once_the_key_is_known_good() {
    let server = TestServer::start().await;
    with_applications(&server);
    assert!(!server.call("search_applications", json!({})).await.is_error);

    // Who the key is and the batches are remembered; the one read of this call is refused.
    server.staff.forget();
    server.staff.answer(
        "application.list",
        Answer::refusal(
            413,
            "RESPONSE_TOO_LARGE",
            "The result is too large. Narrow by batch or schedule, or ask for a smaller page.",
        ),
    );
    let reply = server.call("search_applications", json!({})).await;
    // The key was checked, it is good, and so the tool's answer goes out as the tool wrote it:
    // the staff API's sentence, and the tool's own advice behind it.
    assert_eq!(
        reply.error(),
        "RESPONSE_TOO_LARGE: The result is too large. Narrow by batch or schedule, or ask for a \
         smaller page. Ask for a smaller page_size. Narrow the search with status, role_id, \
         schedule, batch or search."
    );
    assert_eq!(
        routes(&server),
        ["POST application.list", "GET /staff/v1/whoami"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn when_the_staff_api_goes_away_nothing_is_answered_from_memory() {
    let mut server = TestServer::start().await;
    with_applications(&server);
    assert!(!server.call("search_applications", json!({})).await.is_error);
    // A role that needs no read at all for its answer would be the worst case: make it one.
    server.staff.answer(WHOAMI, Answer::fixture("whoami_admin"));

    server.staff.shut_down();
    // Give the listener a moment to close.
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;

    let unavailable =
        "STAFF_API_UNAVAILABLE: The internship backend did not answer. Try again in a minute.";
    let reply = server.call("search_applications", json!({})).await;
    assert_eq!(reply.error(), unavailable);
    assert!(!reply.text.contains("Asha"));
    assert_eq!(server.call("whoami", json!({})).await.error(), unavailable);
}

const UNAUTHENTICATED: &str = "UNAUTHENTICATED: This staff key is not valid any more: it was \
    revoked, it expired, or its staff account was disabled. Ask an admin for a new key.";

/// A tool that builds its batch from the parts a role may read sends an empty batch for a role
/// that may read none of them. Who the key is then comes from the cache, and nothing at all was
/// asked of the staff API: nothing in that call proves that the key still works.
#[cfg(feature = "spike")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_call_that_asks_the_staff_api_nothing_has_its_key_checked_all_the_same() {
    let server = TestServer::start().await;
    // Who the key is gets remembered.
    assert!(!server.call("whoami", json!({})).await.is_error);

    // The probe asks who the key is (remembered) and sends a batch with no reads in it. The
    // key works, so the answer stands, and it cost one key check.
    server.staff.forget();
    let answer = server.call("spike_empty_batch", json!({})).await.json();
    assert_eq!(answer["staff"], "Meera Nair");
    assert_eq!(answer["replies"], 0);
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami"],
        "an empty batch sends nothing, so the key was checked before the answer left"
    );

    // The key is revoked. The same call would need no request at all to repeat its answer.
    server.staff.forget();
    server.staff.answer(
        WHOAMI,
        Answer::refusal(
            401,
            "UNAUTHENTICATED",
            "Send a valid staff key: Authorization: Bearer osk_…",
        ),
    );
    let reply = server.call("spike_empty_batch", json!({})).await;
    assert_eq!(reply.error(), UNAUTHENTICATED);
    assert!(!reply.text.contains("Meera"), "{}", reply.text);
    assert_eq!(routes(&server), ["GET /staff/v1/whoami"]);
}

// ---------------------------------------------------------------------------------------------
// One tool call, one time limit
// ---------------------------------------------------------------------------------------------

const TOOK_TOO_LONG: &str = "UPSTREAM_TIMEOUT: The internship backend took too long to answer. \
    Try again, or ask for less at once.";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slow_staff_api_is_answered_as_a_tool_error_and_never_by_the_gates_504() {
    // A request to /mcp may take 5 seconds here, of which a tool call has 4; each request to the
    // staff API on its own may take the usual 20.
    let server = TestServer::start_with(|config| {
        config.request_timeout = Duration::from_secs(5);
    })
    .await;
    // The tool asks three things in a row. The second and third are each far inside the time one
    // request may take, and together longer than the whole request to /mcp may.
    server.staff.answer(
        "program.batches",
        Answer::fixture("program_batches").after(Duration::from_millis(2_500)),
    );
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list").after(Duration::from_secs(4)),
    );

    let started = Instant::now();
    // `call` reads an MCP reply over HTTP 200. The gate's 504 is neither, and would fail here.
    let reply = server.call("search_applications", json!({})).await;
    let waited = started.elapsed();

    assert_eq!(reply.error(), TOOK_TOO_LONG);
    assert!(
        waited < Duration::from_secs(5),
        "the tool answered before the gate gave up: {waited:?}"
    );
    assert!(
        waited >= Duration::from_millis(3_500),
        "the last request had what was left of the call's time: {waited:?}"
    );
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST program.batches",
            "POST application.list"
        ]
    );
    assert!(!reply.text.contains("Asha"), "{}", reply.text);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_key_check_behind_a_slow_call_does_not_run_past_the_calls_time_either() {
    let server = TestServer::start_with(|config| {
        config.request_timeout = Duration::from_secs(5);
    })
    .await;
    with_applications(&server);
    // Who the key is and the batches are remembered from here on.
    assert!(!server.call("search_applications", json!({})).await.is_error);

    // The staff API turns slow. The call uses what it remembers and makes one read, which does
    // not come back in time. Nothing in the call has proven the key, so the guard wants to check
    // it. That check is one more request of the same call, and the call has no time left for it.
    server.staff.forget();
    let slow = Duration::from_secs(8);
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list").after(slow),
    );
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_admin").after(slow));

    let started = Instant::now();
    let reply = server.call("search_applications", json!({})).await;
    let waited = started.elapsed();
    assert_eq!(reply.error(), TOOK_TOO_LONG);
    assert!(waited < Duration::from_secs(5), "{waited:?}");
    assert_eq!(
        routes(&server),
        ["POST application.list"],
        "no key check was started with no time left for its answer"
    );
    assert!(!reply.text.contains("Asha"), "{}", reply.text);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_cache_is_per_key() {
    // Two servers would not share a cache anyway; this is one server and two keys, of which the
    // stand-in knows only the first.
    let server = TestServer::start().await;
    with_applications(&server);
    assert!(!server.call("search_applications", json!({})).await.is_error);

    let stranger = generated_key();
    let call = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": "search_applications", "arguments": {} }
    });
    let response = http_client()
        .post(server.mcp_url())
        .header("Authorization", format!("Bearer {stranger}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(call.to_string())
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    assert_eq!(body["result"]["isError"], true, "{body}");
    let text = body["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.starts_with("UNAUTHENTICATED: "), "{text}");
}
