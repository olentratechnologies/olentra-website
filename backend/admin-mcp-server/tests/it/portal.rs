//! `find_portal_actions`, `prepare_change` and `look_up_more`.

use serde_json::{Value, json};

use crate::harness::{Answer, StandIn, TestServer};

const FIND: &str = "/changes/find";
const LOOK_UP: &str = "/changes/lookup";
const PREPARE: &str = "/changes/prepare";

/// What the staff API was sent on one of the three routes.
fn sent(staff: &StandIn, route: &str) -> Vec<Value> {
    let path = format!("/staff/v1{route}");
    staff
        .seen()
        .into_iter()
        .filter(|seen| seen.path == path)
        .map(|seen| seen.body.unwrap())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn finding_an_action_passes_the_catalogue_on() {
    let server = TestServer::start().await;
    let found = json!({
        "actions": [{ "action": "extend_offer", "approval": "approve", "params": { "type": "object", "properties": { "offer_id": { "type": "string" } } } }],
        "lookups": [],
        "only_in_dashboard": [{ "title": "Set a password", "why": "Passwords are only typed in the dashboard." }]
    });
    server.staff.answer(FIND, Answer::data(found.clone()));
    let answer = server
        .call(
            "find_portal_actions",
            json!({ "query": "  extend an offer " }),
        )
        .await
        .json();
    assert_eq!(answer["found"], found);
    assert_eq!(
        sent(&server.staff, FIND),
        [json!({ "query": "extend an offer" })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn preparing_a_change_sends_it_once_and_says_that_it_waits() {
    let server = TestServer::start().await;
    let waiting = json!({ "status": "waiting_for_approval", "title": "Reject Meera Nair", "summary": "Nothing has changed yet." });
    server.staff.answer(PREPARE, Answer::data(waiting.clone()));
    let params = json!({ "application_ids": ["OL-1"], "send_email": false });
    let answer = server
        .call(
            "prepare_change",
            json!({ "action": "reject_applications", "params": params }),
        )
        .await
        .json();
    assert_eq!(answer["change"], waiting);
    assert_eq!(
        sent(&server.staff, PREPARE),
        [json!({ "action": "reject_applications", "params": params })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_change_says_why() {
    let server = TestServer::start().await;
    // The stand-in refuses until a test answers, as the staff API does for a key without the right.
    let call = json!({ "action": "reject_applications", "params": {} });
    let reply = server.call("prepare_change", call.clone()).await;
    assert!(
        reply.error().contains("only in the dashboard's assistant"),
        "{}",
        reply.text
    );
    server.staff.answer(
        PREPARE,
        Answer::refusal(409, "CONFLICT", "Meera Nair already joined the internship."),
    );
    let reply = server.call("prepare_change", call).await;
    assert!(
        reply.error().contains("already joined the internship"),
        "{}",
        reply.text
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_with_no_readable_answer_is_never_sent_again() {
    for unreadable in [
        Answer::raw(200, "application/json", "{"),
        Answer::raw(502, "text/html", "<h1>Bad gateway</h1>"),
    ] {
        let server = TestServer::start().await;
        server.staff.answer(PREPARE, unreadable);
        let reply = server
            .call(
                "prepare_change",
                json!({ "action": "send_message", "params": { "text": "Hello" } }),
            )
            .await;
        assert!(reply.error().starts_with("UNCONFIRMED: "), "{}", reply.text);
        assert_eq!(sent(&server.staff, PREPARE).len(), 1);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_name_that_is_no_name_never_reaches_the_staff_api() {
    let server = TestServer::start().await;
    for (tool, arguments) in [
        (
            "prepare_change",
            json!({ "action": "application.bulkUpdate", "params": {} }),
        ),
        ("prepare_change", json!({ "action": "x" })),
        (
            "prepare_change",
            json!({ "action": "x", "params": {}, "approve": true }),
        ),
        ("look_up_more", json!({ "lookup": "../whoami" })),
        ("find_portal_actions", json!({ "query": " " })),
    ] {
        assert!(server.call(tool, arguments).await.is_error);
    }
    for route in [FIND, LOOK_UP, PREPARE] {
        assert_eq!(sent(&server.staff, route), Vec::<Value>::new());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_further_lookup_gives_rows_and_cuts_a_long_list() {
    let server = TestServer::start().await;
    server.staff.answer(
        LOOK_UP,
        Answer::data(json!({ "total": 2, "items": [{ "applicationId": "OL-1", "sentAt": "2026-12-24" }, { "applicationId": "OL-2" }] })),
    );
    let answer = server
        .call(
            "look_up_more",
            json!({ "lookup": "messages", "params": { "page": 1 } }),
        )
        .await
        .json();
    assert_eq!(
        answer["rows"],
        json!([{ "application_id": "OL-1", "sent_at": "2026-12-24" }, { "application_id": "OL-2" }])
    );
    assert_eq!(answer["result"], json!({ "total": 2, "rows_are": "items" }));
    assert_eq!(answer["page"]["total"], 2);
    assert_eq!(
        sent(&server.staff, LOOK_UP),
        [json!({ "lookup": "messages", "params": { "page": 1 } })]
    );

    let long: Vec<Value> = (0..2_000)
        .map(|number| json!({ "id": number, "text": "word ".repeat(40) }))
        .collect();
    server.staff.answer(LOOK_UP, Answer::data(json!(long)));
    let reply = server
        .call("look_up_more", json!({ "lookup": "messages" }))
        .await;
    let answer = reply.json();
    let shown = answer["rows"].as_array().unwrap().len();
    assert!(shown > 5 && shown < 2_000, "{shown}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(answer["page"]["total"], 2_000);
}
