//! The client for the staff API, against the stand-in: what it sends, how it reads replies, and
//! what every kind of failure becomes.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use olentra_admin_mcp::{
    Config,
    auth::StaffKey,
    ctx::Meter,
    staff_api::{Call, Include, Slice, StaffApi, StaffApiError},
};
use serde_json::{Value, json};

use crate::harness::{Answer, RawUpstream, StandIn, TestServer, WHOAMI, fixture, generated_key};

/// The client on its own, in front of a stand-in.
struct Rig {
    staff: StandIn,
    api: Arc<StaffApi>,
    key: StaffKey,
    key_text: String,
}

async fn rig() -> Rig {
    rig_with(|_| {}).await
}

async fn rig_with(adjust: impl FnOnce(&mut Config)) -> Rig {
    let key_text = generated_key();
    let staff = StandIn::start(&key_text).await;
    let mut config = Config::local(0);
    config.staff_api_url = staff.base_url.clone();
    adjust(&mut config);
    Rig {
        staff,
        api: Arc::new(StaffApi::new(&config).unwrap()),
        key: StaffKey::parse(&key_text).unwrap(),
        key_text,
    }
}

impl Rig {
    async fn call(&self, call: Call) -> Result<Value, StaffApiError> {
        self.api
            .call::<Value>(&self.key, call, &Meter::new())
            .await
            .map(|reply| reply.data)
    }
}

const UNAUTHENTICATED: &str = "UNAUTHENTICATED: This staff key is not valid any more: it was \
    revoked, it expired, or its staff account was disabled. Ask an admin for a new key.";

// ---------------------------------------------------------------------------------------------
// What is sent
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_key_goes_through_unchanged_and_nothing_a_browser_would_send_is_added() {
    let rig = rig().await;
    rig.staff
        .answer("program.batches", Answer::fixture("program_batches"));
    let meter = Arc::new(Meter::new());

    rig.api.whoami(&rig.key, &meter).await.unwrap();
    rig.api
        .call::<Value>(&rig.key, Call::new("program.batches"), &meter)
        .await
        .unwrap();
    rig.api
        .batch(&rig.key, vec![Call::new("program.batches")], &meter)
        .await
        .unwrap();

    let seen = rig.staff.seen();
    let routes: Vec<(&str, &str)> = seen
        .iter()
        .map(|request| (request.verb.as_str(), request.path.as_str()))
        .collect();
    assert_eq!(
        routes,
        [
            ("GET", "/staff/v1/whoami"),
            ("POST", "/staff/v1/call"),
            ("POST", "/staff/v1/batch"),
        ]
    );
    let port = rig.staff.base_url.rsplit(':').next().unwrap();
    for request in &seen {
        assert_eq!(
            request.authorization.as_deref(),
            Some(format!("Bearer {}", rig.key_text).as_str()),
            "{}",
            request.path
        );
        assert!(
            !request.has_origin,
            "{}: no Origin header, ever",
            request.path
        );
        assert_eq!(
            request.host.as_deref(),
            Some(format!("127.0.0.1:{port}").as_str()),
            "{}",
            request.path
        );
        assert_eq!(
            request.user_agent.as_deref(),
            Some(concat!("olentra-admin-mcp/", env!("CARGO_PKG_VERSION"))),
            "{}",
            request.path
        );
    }
    assert_eq!(seen[0].content_type, None, "a GET has no body");
    assert_eq!(seen[1].content_type.as_deref(), Some("application/json"));
    assert_eq!(seen[2].content_type.as_deref(), Some("application/json"));
    assert_eq!(seen[1].body, Some(json!({ "method": "program.batches" })));
    assert_eq!(
        seen[2].body,
        Some(json!({ "calls": [{ "method": "program.batches" }] }))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_call_sends_only_what_was_set() {
    let rig = rig().await;
    rig.staff
        .answer("application.list", Answer::fixture("application_list"));
    rig.staff
        .answer("application.get", Answer::data(json!({ "id": "OL-1" })));

    // The stand-in refuses what the real staff API refuses: a null, an empty include, a field
    // it does not know. So these succeeding is the proof.
    rig.call(
        Call::new("application.list")
            .param("page", 2)
            .param("pageSize", 20)
            .param("status", "Under Review")
            .param("facets", true)
            .param("skipped", Value::Null)
            .param_if("batch", None::<&str>),
    )
    .await
    .unwrap();
    rig.call(
        Call::new("application.get")
            .param("id", "OL-1")
            .include(Include::Contact)
            .include(Include::Notes),
    )
    .await
    .unwrap();

    let reads = rig.staff.reads();
    assert_eq!(
        reads,
        [
            json!({
                "method": "application.list",
                "params": { "page": 2, "pageSize": 20, "status": "Under Review", "facets": true }
            }),
            json!({
                "method": "application.get",
                "params": { "id": "OL-1" },
                "include": ["contact", "notes"]
            }),
        ]
    );
}

// ---------------------------------------------------------------------------------------------
// How replies are read
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_envelope_is_opened_and_the_data_handed_over() {
    let rig = rig().await;
    rig.staff
        .answer("program.batches", Answer::fixture("program_batches"));
    rig.staff.answer(
        "offer.extendable",
        Answer::sliced(json!([{ "n": 21 }, { "n": 22 }]), 20, 2, 57),
    );
    rig.staff.answer("handbook.list", Answer::data(Value::Null));
    let meter = Meter::new();

    let batches = rig
        .api
        .call::<Value>(&rig.key, Call::new("program.batches"), &meter)
        .await
        .unwrap();
    assert_eq!(batches.data, fixture("program_batches"));
    assert_eq!(batches.slice, None);

    let sliced = rig
        .api
        .call::<Value>(&rig.key, Call::new("offer.extendable").slice(20, 2), &meter)
        .await
        .unwrap();
    assert_eq!(sliced.data, json!([{ "n": 21 }, { "n": 22 }]));
    assert_eq!(
        sliced.slice,
        Some(Slice {
            offset: 20,
            limit: 2,
            total: 57
        })
    );
    assert_eq!(
        rig.staff.reads()[1],
        json!({ "method": "offer.extendable", "slice": { "offset": 20, "limit": 2 } })
    );

    // A read that answers nothing gives JSON null, for a type that can take it.
    let nothing = rig
        .api
        .call::<Value>(&rig.key, Call::new("handbook.list"), &meter)
        .await
        .unwrap();
    assert_eq!(nothing.data, Value::Null);

    // A type that does not fit the data is an unreadable reply, not a panic and not a default.
    let wrong_type = rig
        .api
        .call::<Vec<u32>>(&rig.key, Call::new("program.batches"), &meter)
        .await;
    assert!(matches!(
        wrong_type,
        Err(StaffApiError::Unreadable { status: 200 })
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn whoami_is_read_and_a_reply_without_what_decisions_need_is_refused() {
    let rig = rig().await;
    let who = rig.api.whoami(&rig.key, &Meter::new()).await.unwrap();
    assert_eq!(who.name, "Meera Nair");
    assert!(who.admin && !who.test_mode);
    assert_eq!(who.today.to_string(), "2026-12-25");
    assert!(who.may_call("application.list"));

    let mut without_permissions = fixture("whoami_admin");
    without_permissions["staff"]
        .as_object_mut()
        .unwrap()
        .remove("permissions");
    rig.staff.answer(WHOAMI, Answer::data(without_permissions));
    let unreadable = rig.api.whoami(&rig.key, &Meter::new()).await;
    assert!(matches!(
        unreadable,
        Err(StaffApiError::Unreadable { status: 200 })
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_gives_one_result_per_call_in_the_order_asked() {
    let rig = rig().await;
    rig.staff
        .answer("program.batches", Answer::fixture("program_batches"));
    rig.staff.answer(
        "offer.list",
        Answer::refusal(403, "FORBIDDEN", "Internship admin access is required."),
    );
    rig.staff
        .answer("offer.extendable", Answer::sliced(json!([1, 2]), 0, 2, 9));
    let meter = Arc::new(Meter::new());

    let mut replies = rig
        .api
        .batch(
            &rig.key,
            vec![
                Call::new("program.batches"),
                Call::new("offer.list").param("page", 1),
                Call::new("offer.extendable").slice(0, 2),
                Call::new("not.listed"),
            ],
            &meter,
        )
        .await
        .unwrap();
    assert_eq!(replies.remaining(), 4);

    let first = replies.take::<Value>().unwrap();
    assert_eq!(first.data["current"], "Batch 2");
    // One read failing does not fail the others, and the failure is that read's own.
    let second = replies.take::<Value>().err().unwrap();
    assert_eq!(
        second.tool_text(),
        "FORBIDDEN: Internship admin access is required."
    );
    let third = replies.take::<Vec<u32>>().unwrap();
    assert_eq!(third.data, [1, 2]);
    assert_eq!(third.slice.map(|slice| slice.total), Some(9));
    let fourth = replies.take::<Value>().err().unwrap();
    assert_eq!(fourth.code(), "FORBIDDEN");
    assert_eq!(replies.remaining(), 0);
    // Asking for more replies than calls is an error, not a panic.
    assert!(replies.take::<Value>().is_err());

    // The key was accepted, whatever became of the single reads.
    assert!(meter.verified());
    assert_eq!(meter.upstream_calls(), 1, "one request for the four reads");
    assert_eq!(rig.staff.seen().len(), 1);
    assert_eq!(rig.staff.reads().len(), 4);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_batch_is_sent_in_parts_and_an_empty_one_not_at_all() {
    let rig = rig().await;
    rig.staff
        .answer("program.batches", Answer::fixture("program_batches"));
    let meter = Arc::new(Meter::new());

    let calls: Vec<Call> = (0..17).map(|_| Call::new("program.batches")).collect();
    let mut replies = rig.api.batch(&rig.key, calls, &meter).await.unwrap();
    assert_eq!(replies.remaining(), 17);
    for _ in 0..17 {
        assert_eq!(replies.take::<Value>().unwrap().data["current"], "Batch 2");
    }
    let sizes: Vec<usize> = rig
        .staff
        .seen()
        .iter()
        .map(|request| request.calls().len())
        .collect();
    assert_eq!(sizes, [16, 1], "the staff API takes 16 calls in one batch");

    rig.staff.forget();
    let nothing = rig.api.batch(&rig.key, Vec::new(), &meter).await.unwrap();
    assert_eq!(nothing.remaining(), 0);
    assert!(
        rig.staff.seen().is_empty(),
        "an empty batch would be refused"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_empty_batch_proves_nothing_about_the_key() {
    let rig = rig().await;
    // Nothing was sent, so the staff API has not seen the key: the meter must not say that the
    // key was accepted. If it did, an answer made of cached data alone could leave for a key
    // that was revoked a moment ago.
    let meter = Arc::new(Meter::new());
    let mut nothing = rig.api.batch(&rig.key, Vec::new(), &meter).await.unwrap();
    assert_eq!(nothing.remaining(), 0);
    assert!(nothing.take::<Value>().is_err());
    assert!(rig.staff.seen().is_empty());
    assert!(
        !meter.verified(),
        "nothing was asked, so nothing was proven"
    );
    assert_eq!(meter.upstream_calls(), 0);
    assert_eq!(meter.first_failure(), None);

    // One read in the batch, and the key was accepted.
    rig.staff
        .answer("program.batches", Answer::fixture("program_batches"));
    rig.api
        .batch(&rig.key, vec![Call::new("program.batches")], &meter)
        .await
        .unwrap();
    assert!(meter.verified());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_refused_as_a_whole_is_one_failure() {
    let rig = rig().await;
    rig.staff.answer(
        "/batch",
        Answer::refusal(
            413,
            "REQUEST_TOO_LARGE",
            "The request is larger than 64 KB. Send fewer calls at a time.",
        ),
    );
    let meter = Arc::new(Meter::new());
    let failure = rig
        .api
        .batch(&rig.key, vec![Call::new("program.batches")], &meter)
        .await
        .err()
        .unwrap();
    assert_eq!(
        failure.tool_text(),
        "REQUEST_TOO_LARGE: The request is larger than 64 KB. Send fewer calls at a time."
    );
    assert!(!failure.outdates_the_cache());
    assert!(!meter.verified());
    assert_eq!(meter.first_failure(), Some(failure));
    assert_eq!(rig.staff.seen().len(), 1);
}

// ---------------------------------------------------------------------------------------------
// Access that changed while a request ran (409 CONFLICT)
// ---------------------------------------------------------------------------------------------

const ACCESS_CHANGED: &str = "This staff account's access changed while the request ran, so \
    nothing was returned. Ask again.";

fn conflict() -> Answer {
    Answer::refusal(409, "CONFLICT", ACCESS_CHANGED)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_conflict_is_asked_for_once_more_and_the_caller_never_sees_it() {
    let rig = rig().await;
    rig.staff.answer_in_turn(
        "application.list",
        [conflict(), Answer::data(json!({ "items": [], "total": 0 }))],
    );
    let meter = Meter::new();
    let call = Call::new("application.list")
        .param("page", 1)
        .param("query", "asha");
    let reply = rig
        .api
        .call::<Value>(&rig.key, call, &meter)
        .await
        .expect("the second try answers");
    assert_eq!(reply.data, json!({ "items": [], "total": 0 }));

    // The same request, twice, and nothing else.
    let seen = rig.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].body, seen[1].body);
    assert_eq!(
        seen[1].body,
        Some(json!({ "method": "application.list", "params": { "page": 1, "query": "asha" } }))
    );
    assert_eq!(meter.upstream_calls(), 2);
    // The call went through, so there is no failure to report; what is remembered about the
    // key is out of date all the same, and the meter says so once.
    assert!(meter.verified());
    assert_eq!(meter.first_failure(), None);
    assert!(meter.take_conflict());
    assert!(!meter.take_conflict());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_conflict_is_passed_on_in_the_staff_apis_words() {
    let rig = rig().await;
    rig.staff.answer("application.list", conflict());
    let meter = Meter::new();
    let failure = rig
        .api
        .call::<Value>(&rig.key, Call::new("application.list"), &meter)
        .await
        .err()
        .unwrap();
    assert_eq!(failure.tool_text(), format!("CONFLICT: {ACCESS_CHANGED}"));
    assert!(failure.outdates_the_cache());
    assert_eq!(
        rig.staff.seen().len(),
        2,
        "asked twice, and not a third time"
    );
    assert_eq!(meter.upstream_calls(), 2);
    assert!(!meter.verified());
    assert_eq!(meter.first_failure(), Some(failure));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_that_conflicts_is_sent_once_more_as_a_whole() {
    let rig = rig().await;
    // A batch is refused whole, never item by item.
    let results = json!({ "results": [
        { "ok": true, "data": { "current": "Batch 2" } },
        { "ok": false, "status": 404, "error": { "code": "NOT_FOUND", "message": "Application not found." } }
    ] });
    rig.staff
        .answer_in_turn("/batch", [conflict(), Answer::data(results)]);
    let meter = Arc::new(Meter::new());
    let calls = vec![
        Call::new("program.batches"),
        Call::new("application.get").param("id", "OL-1"),
    ];
    let mut replies = rig.api.batch(&rig.key, calls, &meter).await.unwrap();
    assert_eq!(
        replies.take::<Value>().unwrap().data,
        json!({ "current": "Batch 2" })
    );
    assert_eq!(
        replies.take::<Value>().err().unwrap().tool_text(),
        "NOT_FOUND: Application not found."
    );
    let seen = rig.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].body, seen[1].body);
    assert_eq!(seen[0].calls().len(), 2);
    assert!(meter.take_conflict());

    // Twice in a row: the batch fails as a whole, with the staff API's sentence.
    rig.staff.forget();
    rig.staff.answer("/batch", conflict());
    let meter = Arc::new(Meter::new());
    let failure = rig
        .api
        .batch(&rig.key, vec![Call::new("program.batches")], &meter)
        .await
        .err()
        .unwrap();
    assert_eq!(failure.tool_text(), format!("CONFLICT: {ACCESS_CHANGED}"));
    assert_eq!(rig.staff.seen().len(), 2);
    assert_eq!(meter.first_failure(), Some(failure));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_conflict_of_one_read_inside_a_batch_is_that_reads_own_failure() {
    let rig = rig().await;
    rig.staff
        .answer("program.batches", Answer::fixture("program_batches"));
    // Only a read's own refusal can arrive like this, and it is not asked for again.
    rig.staff.answer(
        "application.get",
        Answer::refusal(
            409,
            "CONFLICT",
            "The application changed. Refresh and try again.",
        ),
    );
    let meter = Arc::new(Meter::new());
    let calls = vec![
        Call::new("program.batches"),
        Call::new("application.get").param("id", "OL-1"),
    ];
    let mut replies = rig.api.batch(&rig.key, calls, &meter).await.unwrap();
    assert!(replies.take::<Value>().is_ok());
    assert_eq!(
        replies.take::<Value>().err().unwrap().tool_text(),
        "CONFLICT: The application changed. Refresh and try again."
    );
    assert_eq!(rig.staff.seen().len(), 1);
    assert!(!meter.take_conflict());
}

// ---------------------------------------------------------------------------------------------
// Every status a caller must handle, as the text the person reads
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_status_of_the_staff_api_becomes_the_right_tool_error() {
    let server = TestServer::start().await;
    let api_sentence =
        "This key has used its 300 reads for this minute. Wait a minute, then retry.";
    let table: Vec<(Answer, String)> = vec![
        (
            Answer::refusal(400, "INVALID_REQUEST", "\"pageSize\" must be a whole number from 1 to 100."),
            "INVALID_REQUEST: \"pageSize\" must be a whole number from 1 to 100.".to_owned(),
        ),
        (
            Answer::refusal(401, "UNAUTHENTICATED", "Send a valid staff key: Authorization: Bearer osk_…"),
            UNAUTHENTICATED.to_owned(),
        ),
        (
            Answer::refusal(401, "UNAUTHENTICATED", "This staff key was revoked or expired while the request ran, so nothing was returned. Send a key that is still valid."),
            UNAUTHENTICATED.to_owned(),
        ),
        (
            Answer::refusal(403, "FORBIDDEN", "Your internship staff role does not allow this action."),
            "FORBIDDEN: Your internship staff role does not allow this action.".to_owned(),
        ),
        (
            Answer::refusal(403, "TEST_SCOPE", "A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records."),
            "TEST_SCOPE: A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records.".to_owned(),
        ),
        (
            Answer::refusal(404, "NOT_FOUND", "Application not found."),
            "NOT_FOUND: Application not found.".to_owned(),
        ),
        (
            Answer::refusal(409, "CONFLICT", "This staff account's access changed while the request ran, so nothing was returned. Ask again."),
            "CONFLICT: This staff account's access changed while the request ran, so nothing was returned. Ask again.".to_owned(),
        ),
        (
            Answer::refusal(413, "REQUEST_TOO_LARGE", "The request is larger than 64 KB. Send fewer calls at a time."),
            "REQUEST_TOO_LARGE: The request is larger than 64 KB. Send fewer calls at a time.".to_owned(),
        ),
        (
            Answer::refusal(413, "RESPONSE_TOO_LARGE", "The answer is larger than 2 MB. Narrow the request, for example by batch or schedule, or put fewer calls in one batch."),
            "RESPONSE_TOO_LARGE: The answer is larger than 2 MB. Narrow the request, for example by batch or schedule, or put fewer calls in one batch.".to_owned(),
        ),
        (
            Answer::refusal(415, "UNSUPPORTED_MEDIA_TYPE", "Send JSON (Content-Type: application/json)."),
            "UNSUPPORTED_MEDIA_TYPE: Send JSON (Content-Type: application/json).".to_owned(),
        ),
        (
            Answer::refusal(429, "RATE_LIMITED", api_sentence),
            format!("RATE_LIMITED: {api_sentence}"),
        ),
        (
            Answer::refusal(503, "SERVICE_UNAVAILABLE", "The internship database is temporarily unavailable. Please retry."),
            "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry.".to_owned(),
        ),
        (
            Answer::refusal(500, "INTERNAL", "The internship service is temporarily unavailable. Please retry."),
            "INTERNAL: The internship service is temporarily unavailable. Please retry.".to_owned(),
        ),
        // The two answers that come without the envelope, and anything else that is not JSON.
        (
            Answer::raw(413, "text/plain", "Payload Too Large"),
            "UPSTREAM_ERROR: The internship backend sent an answer this server could not read. Try again; if it keeps happening, tell an admin.".to_owned(),
        ),
        (
            Answer::raw(400, "text/plain", ""),
            "UPSTREAM_ERROR: The internship backend sent an answer this server could not read. Try again; if it keeps happening, tell an admin.".to_owned(),
        ),
        (
            Answer::raw(401, "text/html", "<h1>Unauthorized</h1>"),
            UNAUTHENTICATED.to_owned(),
        ),
        (
            Answer::raw(200, "text/html", "<html>not the staff API</html>"),
            "UPSTREAM_ERROR: The internship backend sent an answer this server could not read. Try again; if it keeps happening, tell an admin.".to_owned(),
        ),
    ];

    for (answer, expected) in table {
        server.staff.forget();
        server.staff.answer(WHOAMI, answer.clone());
        let reply = server.call("whoami", json!({})).await;
        assert_eq!(reply.error(), expected, "{answer:?}");
        // A reply is never asked for twice, whatever it says. The one exception is the staff
        // API's "access changed while the request ran", which is asked for once more.
        let asked = if expected.starts_with("CONFLICT: ") {
            2
        } else {
            1
        };
        assert_eq!(server.staff.seen().len(), asked, "{answer:?}");
        // Neither the key nor the address of the staff API is in what the person reads.
        assert!(!reply.text.contains(&server.key), "{}", reply.text);
        assert!(!reply.text.contains("127.0.0.1"), "{}", reply.text);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_the_staff_api_does_not_know_is_told_so_in_plain_words() {
    let server = TestServer::start().await;
    let stranger = generated_key();
    let body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": "whoami", "arguments": {} }
    });
    let response = crate::harness::http_client()
        .post(server.mcp_url())
        .header("Authorization", format!("Bearer {stranger}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(body.to_string())
        .send()
        .await
        .unwrap();
    let reply = crate::harness::json_reply(response, 200).await;
    assert_eq!(reply["result"]["isError"], true, "{reply}");
    assert_eq!(reply["result"]["content"][0]["text"], UNAUTHENTICATED);
    // The staff API saw that key, not the one it accepts.
    assert_eq!(
        server.staff.seen()[0].authorization.as_deref(),
        Some(format!("Bearer {stranger}").as_str())
    );
}

// ---------------------------------------------------------------------------------------------
// When the staff API does not answer
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_that_takes_too_long_is_a_timeout_and_is_not_asked_for_again() {
    let rig = rig_with(|config| config.staff_api_timeout = Duration::from_millis(200)).await;
    rig.staff.answer(
        "program.batches",
        Answer::fixture("program_batches").after(Duration::from_secs(3)),
    );
    let meter = Meter::new();

    let started = Instant::now();
    let failure = rig
        .api
        .call::<Value>(&rig.key, Call::new("program.batches"), &meter)
        .await
        .err()
        .unwrap();
    let waited = started.elapsed();

    assert_eq!(failure, StaffApiError::Timeout);
    assert_eq!(
        failure.tool_text(),
        "UPSTREAM_TIMEOUT: The internship backend took too long to answer. Try again, or ask for less at once."
    );
    assert!(waited >= Duration::from_millis(200), "{waited:?}");
    assert!(waited < Duration::from_millis(1_500), "{waited:?}");
    assert_eq!(rig.staff.seen().len(), 1, "no second try after a timeout");
    assert_eq!(meter.upstream_calls(), 1);
    assert_eq!(meter.first_failure(), Some(StaffApiError::Timeout));
    assert!(!meter.verified());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_staff_api_never_gets_longer_than_a_whole_request() {
    // Whatever the client's own setting says, it gives up before the gate would.
    let rig = rig_with(|config| {
        config.staff_api_timeout = Duration::from_secs(300);
        config.request_timeout = Duration::from_millis(200);
    })
    .await;
    rig.staff.answer(
        "program.batches",
        Answer::fixture("program_batches").after(Duration::from_secs(3)),
    );
    let started = Instant::now();
    let failure = rig.call(Call::new("program.batches")).await.err().unwrap();
    assert_eq!(failure, StaffApiError::Timeout);
    assert!(started.elapsed() < Duration::from_millis(1_500));
}

// ---------------------------------------------------------------------------------------------
// The time a tool call has for all its requests together
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_request_never_runs_past_the_time_its_tool_call_has_left() {
    // The client itself would wait 20 seconds for each request.
    let rig = rig().await;
    rig.staff.answer(
        "program.batches",
        Answer::fixture("program_batches").after(Duration::from_secs(5)),
    );
    // The tool call these requests belong to has 600 ms for all of them together.
    let meter = Arc::new(Meter::for_call(Duration::from_millis(600)));

    let started = Instant::now();
    let failure = rig
        .api
        .call::<Value>(&rig.key, Call::new("program.batches"), &meter)
        .await
        .err()
        .unwrap();
    let waited = started.elapsed();
    assert_eq!(failure, StaffApiError::Timeout);
    assert!(waited >= Duration::from_millis(500), "{waited:?}");
    assert!(waited < Duration::from_secs(3), "{waited:?}");
    assert_eq!(rig.staff.seen().len(), 1);

    // With that time used up, nothing more is sent for this call: not a read, not a batch, and
    // not the request that would check the key.
    let started = Instant::now();
    assert_eq!(
        rig.api.whoami(&rig.key, &meter).await.err().unwrap(),
        StaffApiError::Timeout
    );
    assert_eq!(
        rig.api
            .batch(&rig.key, vec![Call::new("program.batches")], &meter)
            .await
            .err()
            .unwrap(),
        StaffApiError::Timeout
    );
    assert!(started.elapsed() < Duration::from_millis(500));
    assert_eq!(rig.staff.seen().len(), 1, "nothing more was sent");
    assert_eq!(meter.upstream_calls(), 1);
    assert_eq!(
        failure.tool_text(),
        "UPSTREAM_TIMEOUT: The internship backend took too long to answer. Try again, or ask for less at once."
    );

    // Another tool call has its own time, and a meter that belongs to no tool call has only the
    // client's limit.
    rig.staff
        .answer("program.batches", Answer::fixture("program_batches"));
    let next = Meter::for_call(Duration::from_secs(27));
    assert!(
        rig.api
            .call::<Value>(&rig.key, Call::new("program.batches"), &next)
            .await
            .is_ok()
    );
    assert!(rig.call(Call::new("program.batches")).await.is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn waiting_for_a_place_among_the_keys_requests_uses_the_calls_time_too() {
    let rig = rig().await;
    rig.staff.answer(
        "program.batches",
        Answer::fixture("program_batches").after(Duration::from_secs(4)),
    );
    // Four requests of the key are in flight: every place is taken, for the next four seconds.
    let mut running = Vec::new();
    for _ in 0..4 {
        let (api, key) = (Arc::clone(&rig.api), rig.key.clone());
        running.push(tokio::spawn(async move {
            api.call::<Value>(&key, Call::new("program.batches"), &Meter::new())
                .await
                .is_ok()
        }));
    }
    let asked = Instant::now();
    while rig.staff.seen().len() < 4 && asked.elapsed() < Duration::from_secs(2) {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(rig.staff.seen().len(), 4);

    // A fifth, from a tool call with 300 ms left, gives up when that time is over. It was
    // never sent.
    let meter = Meter::for_call(Duration::from_millis(300));
    let started = Instant::now();
    let failure = rig
        .api
        .call::<Value>(&rig.key, Call::new("program.batches"), &meter)
        .await
        .err()
        .unwrap();
    let waited = started.elapsed();
    assert_eq!(failure, StaffApiError::Timeout);
    assert!(
        waited >= Duration::from_millis(250) && waited < Duration::from_millis(1_500),
        "{waited:?}"
    );
    assert_eq!(meter.upstream_calls(), 0);
    assert_eq!(rig.staff.seen().len(), 4);
    // The four that hold the places are not waited for: the test is over.
    for request in running {
        request.abort();
    }
}

fn whoami_envelope() -> String {
    json!({ "ok": true, "data": fixture("whoami_admin") }).to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_connection_closed_without_an_answer_is_tried_once_more() {
    // The first connection is closed after the request has been read; the second is answered.
    let upstream = RawUpstream::start(1, RawUpstream::json_reply("200 OK", &whoami_envelope()));
    let rig = rig_with(|config| config.staff_api_url = upstream.base_url.clone()).await;
    let meter = Meter::new();

    let who = rig.api.whoami(&rig.key, &meter).await.unwrap();
    assert_eq!(who.name, "Meera Nair");
    assert_eq!(upstream.connections(), 2);
    assert_eq!(meter.upstream_calls(), 2, "both tries are counted");
    assert!(meter.verified());
    assert_eq!(meter.first_failure(), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_connection_that_keeps_closing_is_tried_twice_and_no_more() {
    let upstream = RawUpstream::start(usize::MAX, String::new());
    let rig = rig_with(|config| config.staff_api_url = upstream.base_url.clone()).await;
    let meter = Meter::new();

    let failure = rig.api.whoami(&rig.key, &meter).await.err().unwrap();
    assert_eq!(failure, StaffApiError::Unavailable);
    assert_eq!(
        failure.tool_text(),
        "STAFF_API_UNAVAILABLE: The internship backend did not answer. Try again in a minute."
    );
    assert_eq!(upstream.connections(), 2, "the first try and one more");
    assert_eq!(meter.upstream_calls(), 2);

    // The same for a POST: every call is a read, so asking twice changes nothing.
    let failure = rig.call(Call::new("program.batches")).await.err().unwrap();
    assert_eq!(failure, StaffApiError::Unavailable);
    assert_eq!(upstream.connections(), 4);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_with_an_error_status_is_not_tried_again() {
    let envelope = json!({
        "ok": false,
        "error": { "code": "SERVICE_UNAVAILABLE", "message": "The portal is starting. Retry shortly." }
    })
    .to_string();
    let upstream = RawUpstream::start(
        0,
        RawUpstream::json_reply("503 Service Unavailable", &envelope),
    );
    let rig = rig_with(|config| config.staff_api_url = upstream.base_url.clone()).await;

    let failure = rig.api.whoami(&rig.key, &Meter::new()).await.err().unwrap();
    assert_eq!(
        failure.tool_text(),
        "SERVICE_UNAVAILABLE: The portal is starting. Retry shortly."
    );
    assert_eq!(upstream.connections(), 1, "a reply is a reply");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_listening_is_reported_at_once() {
    // A port that was free a moment ago: bind it, note it, let it go.
    let free_port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let rig =
        rig_with(|config| config.staff_api_url = format!("http://127.0.0.1:{free_port}")).await;

    let started = Instant::now();
    let failure = rig.api.whoami(&rig.key, &Meter::new()).await.err().unwrap();
    assert_eq!(failure, StaffApiError::Unavailable);
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "{:?}",
        started.elapsed()
    );

    // And through a tool it is a tool error, not a hang and not a 504.
    let server = TestServer::start_with(|config| {
        config.staff_api_url = format!("http://127.0.0.1:{free_port}");
    })
    .await;
    let reply = server.call("whoami", json!({})).await;
    assert_eq!(
        reply.error(),
        "STAFF_API_UNAVAILABLE: The internship backend did not answer. Try again in a minute."
    );
    assert!(
        !reply.text.contains(&free_port.to_string()),
        "{}",
        reply.text
    );
}

// ---------------------------------------------------------------------------------------------
// Replies that are too large or not JSON
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_larger_than_the_staff_api_ever_sends_is_refused() {
    let server = TestServer::start().await;
    // Three megabytes of a well-formed envelope: the staff API itself stops at two.
    let huge =
        json!({ "ok": true, "data": { "items": ["x".repeat(3 * 1024 * 1024)], "total": 1 } });
    server.staff.answer(
        "application.list",
        Answer::raw(200, "application/json", huge.to_string()),
    );
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));

    let reply = server.call("search_applications", json!({})).await;
    assert_eq!(
        reply.error(),
        "RESPONSE_TOO_LARGE: The internship backend's answer is too large to read. Ask for less \
         at once: a smaller page, one batch or one schedule. Ask for a smaller page_size. Narrow \
         the search with status, role_id, schedule, batch or search."
    );

    // The client alone says the same, and the next request still works.
    let rig = rig().await;
    rig.staff.answer(
        "application.list",
        Answer::raw(200, "application/json", huge.to_string()),
    );
    let failure = rig.call(Call::new("application.list")).await.err().unwrap();
    assert_eq!(failure, StaffApiError::TooLarge);
    assert!(rig.api.whoami(&rig.key, &Meter::new()).await.is_ok());

    // Just under the staff API's own limit is read.
    let large = json!({ "ok": true, "data": { "text": "y".repeat(2 * 1024 * 1024 - 100) } });
    rig.staff.answer(
        "application.list",
        Answer::raw(200, "application/json", large.to_string()),
    );
    let meter = Meter::new();
    let reply = rig
        .api
        .call::<Value>(&rig.key, Call::new("application.list"), &meter)
        .await
        .unwrap();
    assert_eq!(
        reply.data["text"].as_str().unwrap().len(),
        2 * 1024 * 1024 - 100
    );
    assert!(meter.bytes_in() > 2 * 1024 * 1024 - 100);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_that_is_not_the_staff_apis_json_is_an_upstream_error() {
    let rig = rig().await;
    for (status, content_type, body) in [
        (200, "text/html", "<html>a login page</html>"),
        (200, "application/json", "[1, 2, 3]"),
        (200, "application/json", r#"{"data": {"no": "ok field"}}"#),
        (
            200,
            "application/json",
            r#"{"ok": true, "data": {"cut": "off"#,
        ),
        (502, "text/plain", "Bad Gateway"),
        (500, "application/json", r#"{"ok": true, "data": {}}"#),
        (302, "text/plain", ""),
    ] {
        rig.staff
            .answer("program.batches", Answer::raw(status, content_type, body));
        let failure = rig.call(Call::new("program.batches")).await.err().unwrap();
        assert_eq!(
            failure,
            StaffApiError::Unreadable { status },
            "{status} {body}"
        );
        assert_eq!(failure.code(), "UPSTREAM_ERROR", "{status} {body}");
    }
}

// ---------------------------------------------------------------------------------------------
// At most four requests of one key at a time
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_key_never_has_more_than_four_requests_in_flight() {
    let rig = rig().await;
    rig.staff.answer(
        "program.batches",
        Answer::fixture("program_batches").after(Duration::from_millis(120)),
    );

    let mut running = Vec::new();
    for _ in 0..12 {
        let (api, key) = (Arc::clone(&rig.api), rig.key.clone());
        running.push(tokio::spawn(async move {
            api.call::<Value>(&key, Call::new("program.batches"), &Meter::new())
                .await
                .map(|reply| reply.data["current"].clone())
        }));
    }
    for call in running {
        assert_eq!(call.await.unwrap().unwrap(), "Batch 2");
    }
    assert_eq!(
        rig.staff.seen().len(),
        12,
        "every request was sent in the end"
    );
    assert_eq!(
        rig.staff.most_running(),
        4,
        "four at a time: the staff API refuses a seventh"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tool_calls_running_side_by_side_share_the_keys_four_places() {
    let server = Arc::new(TestServer::start().await);
    server.staff.answer(
        WHOAMI,
        Answer::fixture("whoami_admin").after(Duration::from_millis(120)),
    );

    let mut running = Vec::new();
    for _ in 0..10 {
        let server = Arc::clone(&server);
        running.push(tokio::spawn(async move {
            server.call("whoami", json!({})).await
        }));
    }
    for call in running {
        assert_eq!(call.await.unwrap().json()["staff"]["name"], "Meera Nair");
    }
    assert_eq!(server.staff.seen().len(), 10);
    assert_eq!(server.staff.most_running(), 4);
}

// ---------------------------------------------------------------------------------------------
// What the meter records
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_meter_records_requests_bytes_and_time() {
    let rig = rig().await;
    rig.staff.answer(
        "program.batches",
        Answer::fixture("program_batches").after(Duration::from_millis(40)),
    );
    let meter = Arc::new(Meter::new());
    assert_eq!(
        (
            meter.upstream_calls(),
            meter.bytes_in(),
            meter.upstream_us()
        ),
        (0, 0, 0)
    );

    rig.api
        .call::<Value>(&rig.key, Call::new("program.batches"), &meter)
        .await
        .unwrap();
    let envelope = json!({ "ok": true, "data": fixture("program_batches") }).to_string();
    assert_eq!(meter.upstream_calls(), 1);
    assert_eq!(meter.bytes_in(), envelope.len() as u64);
    assert!(meter.upstream_us() >= 40_000, "{}", meter.upstream_us());
    assert!(
        meter.shape_us() > 0,
        "reading the data is counted as shaping"
    );
    assert!(meter.verified());

    // A second request adds to the same meter.
    rig.api.whoami(&rig.key, &meter).await.unwrap();
    assert_eq!(meter.upstream_calls(), 2);
    assert!(meter.bytes_in() > envelope.len() as u64);
}

#[tokio::test]
async fn the_stand_in_can_answer_one_method_by_the_params_of_the_read() {
    let rig = rig().await;
    rig.staff
        .answer("task.list", Answer::data(json!({ "which": "any" })));
    rig.staff.answer_when(
        "task.list",
        json!({ "kind": "project" }),
        Answer::data(json!({ "which": "project" })),
    );
    rig.staff.answer_when(
        "task.list",
        json!({ "kind": "project", "status": "Open" }),
        Answer::data(json!({ "which": "open project" })),
    );
    rig.staff.answer_when(
        "task.list",
        json!({ "kind": "project", "status": "Open" }),
        Answer::data(json!({ "which": "open project, said last" })),
    );

    let meter = Meter::default();
    let mut found = Vec::new();
    for call in [
        Call::new("task.list"),
        Call::new("task.list").param("kind", "daily"),
        Call::new("task.list")
            .param("kind", "project")
            .param("page", 2),
        Call::new("task.list")
            .param("status", "Open")
            .param("kind", "project"),
    ] {
        let reply = rig.api.call::<Value>(&rig.key, call, &meter).await.unwrap();
        found.push(reply.data["which"].clone());
    }
    assert_eq!(found, ["any", "any", "project", "open project, said last"]);
}
