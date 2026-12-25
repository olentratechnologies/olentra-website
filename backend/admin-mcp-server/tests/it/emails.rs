//! `search_emails`: what one person was sent, the log of every email, what is going out now.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const ONE_APPLICATION: &str = "These are the emails about this one application whose sending has ended, sent or \
    failed. One still queued or being retried is not here (see sections progress), and neither are \
    emails about another application of the same person.";
const TOOL: &str = "search_emails";
const ID: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";

/// Every read `search_emails` can make, and the fixture that answers it.
const READS: [(&str, &str); 4] = [
    ("application.get", "emails__application_get"),
    ("application.emails", "emails__application_emails"),
    ("email.log", "emails__email_log"),
    ("email.progress", "emails__email_progress"),
];

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server \
    could not read. Try again; if it keeps happening, tell an admin.";
const ONE_PERSON_STILL: &str =
    "With application_id, this tool still lists what one person was sent.";

/// A server whose stand-in knows one person's emails, a page of the log and a run in progress.
/// The fixtures hold what the stored records hold and more: the tool must not pass any of it on.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    for (method, fixture) in READS {
        server.staff.answer(method, Answer::fixture(fixture));
    }
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (the ids of the log's rows, the template a row was made from, anything that
/// could be an email's text, everything of the application but who it is, the error texts of a
/// run), and the Zoom link, the Slack invite, the signed link and the phone number typed into
/// the labels and errors that are shown.
const NEVER_IN_AN_ANSWER: [&str; 10] = [
    "CANARY",
    "HIDDEN",
    "zoom.us",
    "join.slack.com",
    "98765",
    "203.0.113",
    "token=",
    "pwd=",
    "MAIL-",
    "template",
];

fn assert_nothing_leaked(reply: &ToolReply) {
    let lowered = reply.text.to_lowercase();
    for hidden in NEVER_IN_AN_ANSWER {
        assert!(
            !lowered.contains(&hidden.to_lowercase()),
            "{hidden} is in the answer: {}",
            reply.text
        );
    }
    // And the tripwire agrees with what this test looked for by hand.
    if !reply.is_error {
        assert_eq!(olentra_admin_mcp::scrub::tripwire(&reply.json()), Ok(()));
    }
}

/// The page of the log in the fixture, as a list shows it.
fn log_rows() -> Value {
    json!([
        {
            "at": "2026-12-24T12:40:10.000Z",
            "kind": "Custom email",
            "label": "Custom email: Orientation call on [link removed] and group [link removed] (questions to [phone removed])",
            "to": "asha.verma@example.com",
            "status": "sent",
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma"
        },
        {
            "at": "2026-12-24T09:05:00.000Z",
            "kind": "Offer deadline reminder",
            "label": "Offer deadline reminder",
            "to": "rohan.mehta@example.com",
            "status": "failed",
            "error": "550 5.1.1 mailbox unavailable; retry via [link removed] or call [phone removed]",
            "application_id": "OL-1c2d3e4f-5678-4012-b456-789012345678",
            "name": "Rohan Mehta",
            "retryable": true
        },
        {
            "at": "2026-12-23T06:00:05.000Z",
            "kind": "Formal offer",
            "label": "Formal offer",
            "to": "zoya.khan@example.com",
            "status": "sent",
            "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
            "name": "Zoya Khan"
        },
        {
            "at": "2026-12-22T11:20:00.000Z",
            "kind": "Staff invite",
            "label": "Staff invite",
            "to": "kabir.sethi@example.org",
            "status": "sent"
        },
        {
            "at": "2026-12-21T18:45:30.000Z",
            "kind": "Sign-in link",
            "label": "Sign-in link",
            "to": "9234567890@mail.example.org",
            "status": "failed",
            "error": "421 4.7.0 try again later",
            "application_id": "OL-3e4f5061-7890-4234-9678-901234567890",
            "name": "Kabir Das",
            "retryable": false
        },
        {
            "at": "2026-12-20T04:30:00.000Z",
            "kind": "Task reminder",
            "label": "Task reminder: Build the landing page",
            "to": "asha.verma@example.com",
            "status": "sent",
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma"
        },
        {
            "at": "2026-12-19T20:10:00.000Z",
            "kind": "Shortlisted",
            "label": "Shortlisted",
            "to": "neha.iyer@example.com",
            "status": "sent",
            "application_id": "OL-4f506172-8901-4345-a789-012345678901",
            "name": "Neha Iyer"
        },
        {
            "at": "2026-12-19T05:10:10.000Z",
            "kind": "Application received",
            "label": "Application received",
            "to": "neha.iyer@example.com",
            "status": "sent",
            "application_id": "OL-4f506172-8901-4345-a789-012345678901",
            "name": "Neha Iyer"
        }
    ])
}

/// The kinds of the fixture, as the portal lists them.
fn kinds() -> Value {
    json!([
        "Application received",
        "Custom email",
        "Formal offer",
        "Offer deadline reminder",
        "Shortlisted",
        "Sign-in link",
        "Staff invite",
        "Task reminder"
    ])
}

/// Who the twelve emails of the fixture went to.
fn applicant() -> Value {
    json!({
        "application_id": ID,
        "name": "Asha Verma",
        "email": "asha.verma@example.com"
    })
}

/// The twelve emails of the fixture as a list shows them, newest first.
fn person_rows() -> Value {
    let sent = |at: &str, label: &str, to: &str| json!({ "at": at, "label": label, "to": to, "status": "sent" });
    json!([
        sent(
            "2026-12-24T12:40:10.000Z",
            "Custom email: Orientation call on [link removed] and group [link removed] (questions to [phone removed])",
            "asha.verma@example.com"
        ),
        sent("2026-12-22T04:30:00.000Z", "Onboarding reminder", "asha.verma@example.com"),
        sent("2026-12-18T10:00:05.000Z", "Offer accepted & letter", "asha.verma@example.com"),
        {
            "at": "2026-12-13T06:00:05.000Z",
            "label": "Offer deadline reminder",
            "to": "asha.verma@example.com",
            "status": "failed",
            "error": "550 mailbox full, retry via [link removed] or call [phone removed]"
        },
        sent("2026-12-12T06:00:05.000Z", "Formal offer", "asha.verma@example.com"),
        sent("2026-12-10T09:15:05.000Z", "Selected", "asha.verma@example.com"),
        sent("2026-12-09T20:00:00.000Z", "Interview scheduled or updated", "asha.verma@example.com"),
        sent("2026-12-04T07:30:05.000Z", "Shortlisted", "asha.verma@example.com"),
        sent("2026-12-01T06:00:10.000Z", "Public assignment", "asha.verma@example.com"),
        sent("2026-12-01T06:00:05.000Z", "Email address corrected", "asha.verma@example.com"),
        {
            "at": "2026-12-01T05:10:20.000Z",
            "label": "Public assignment",
            "to": "asha.v@example.com",
            "status": "failed",
            "error": "550 no such user"
        },
        sent("2026-12-01T05:10:10.000Z", "Application received", "asha.v@example.com")
    ])
}

/// The run of the fixture, as an answer shows it.
fn progress() -> Value {
    json!({
        "active": true,
        "run_started_at": "2026-12-25T05:58:00.000Z",
        "total": 120,
        "sent": 96,
        "failed": 2,
        "skipped": 4,
        "queued": 15,
        "retrying": 3,
        "next_retry_at": "2026-12-25T06:35:00.000Z",
        "by_kind": [
            { "kind": "Batch welcome & first session", "total": 80, "done": 70, "failed": 1 },
            { "kind": "Custom email", "total": 30, "done": 25, "failed": 1 },
            {
                "kind": "Notice (questions to [phone removed], call on [link removed])",
                "total": 10,
                "done": 7,
                "failed": 0
            }
        ]
    })
}

fn statuses(sent: u64, failed: u64) -> Value {
    // The larger count first, and of equals the one that comes first in the alphabet.
    let (first, second) = if sent > failed {
        (("sent", sent), ("failed", failed))
    } else {
        (("failed", failed), ("sent", sent))
    };
    json!({ "statuses": [
        { "name": first.0, "count": first.1 },
        { "name": second.0, "count": second.1 }
    ] })
}

fn labels(answer: &Value, list: &str) -> Vec<String> {
    answer[list]
        .as_array()
        .unwrap_or_else(|| panic!("no list {list}: {answer}"))
        .iter()
        .map(|row| row["label"].as_str().unwrap().to_owned())
        .collect()
}

/// One row of `application.emails`, for the tests that need many.
fn person_email(number: usize, status: &str) -> Value {
    json!({
        "id": format!("CANARY-mail-id-{number}"),
        "label": format!("Email {number}"),
        "to": "asha.verma@example.com",
        "status": status,
        // One a minute, the newest first.
        "at": format!("2026-12-20T{:02}:{:02}:00.000Z", 23 - number / 60, 59 - number % 60)
    })
}

// ---------------------------------------------------------------------------------------------
// The two lists
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_arguments_an_admin_reads_the_newest_page_of_the_log() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "email_log": log_rows(),
            "page": { "page": 1, "page_size": 25, "total": 137, "has_more": true },
            "counts": statuses(131, 6),
            "filters": {},
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, then one read. The log has no batches, so nobody asks which is current.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "email.log", "params": { "page": 1, "pageSize": 25 } })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_an_application_id_it_lists_what_that_person_was_sent() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;

    assert_eq!(
        reply.json(),
        json!({
            "applicant": applicant(),
            "emails": person_rows(),
            "page": { "page": 1, "page_size": 25, "total": 12, "has_more": false },
            "counts": statuses(10, 2),
            "filters": { "application_id": ID },
            "coverage": { "emails_read": 12, "complete": true, "note": ONE_APPLICATION },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // One batch of two: the application itself, which refuses an id nobody has, and the emails.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({ "method": "application.get", "params": { "id": ID } }),
            json!({ "method": "application.emails", "params": { "applicationId": ID } }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_account_opened_with_a_regular_key_says_what_it_is() {
    let server = server().await;
    // A regular key never gets a test account in a list, but opens one by its id like any other
    // application. The answer then says whose emails these are: a test account's.
    let mut application = fixture("emails__application_get");
    application["test"] = json!(true);
    server
        .staff
        .answer("application.get", Answer::data(application.clone()));
    let answer = server
        .call(TOOL, json!({ "application_id": ID }))
        .await
        .json();
    let mut expected = applicant();
    expected["test_account"] = json!(true);
    assert_eq!(answer["applicant"], expected);
    assert_eq!(answer["scope"], json!({ "test_mode": false }));
    assert_eq!(answer["emails"], person_rows());

    // An application that says it is no test account is simply an application.
    application["test"] = json!(false);
    server
        .staff
        .answer("application.get", Answer::data(application));
    let answer = server
        .call(TOOL, json!({ "application_id": ID }))
        .await
        .json();
    assert_eq!(answer["applicant"], applicant());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    for arguments in [json!({}), json!({ "application_id": ID })] {
        let older = server.call(TOOL, arguments.clone()).await;
        let newer = server.call_modern(TOOL, arguments).await;
        assert_eq!(older.text, newer.text);
        assert!(!older.is_error, "{}", older.text);
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_argument_becomes_the_param_the_log_reads() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({
                "search": "  offer ",
                "status": "failed",
                "kind": " Formal offer ",
                "date_from": "2026-12-01",
                "date_to": "2026-12-24",
                "page": 3,
                "page_size": 50
            }),
        )
        .await;
    let answer = reply.json();

    // The log takes moments and stops before its upper bound: a day in India runs from its
    // midnight there to the next one.
    assert_eq!(
        server.staff.params_of("email.log"),
        json!({
            "page": 3,
            "pageSize": 50,
            "status": "failed",
            "kind": "Formal offer",
            "q": "offer",
            "from": "2026-12-01T00:00:00+05:30",
            "to": "2026-12-25T00:00:00+05:30"
        })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "search": "offer",
            "status": "failed",
            "kind": "Formal offer",
            "date_from": "2026-12-01",
            "date_to": "2026-12-24"
        })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 137, "has_more": false })
    );
    // The counts are the log's own, over the same filters without the status.
    assert_eq!(answer["counts"], statuses(131, 6));
    // The kind is one the log knows, so nothing more is said about kinds.
    assert!(answer.get("kind_hint").is_none() && answer.get("kinds").is_none());

    for (argument, value, param, sent) in [
        ("status", json!("sent"), "status", json!("sent")),
        ("status", json!("failed"), "status", json!("failed")),
        (
            "date_from",
            json!("2026-12-31"),
            "from",
            json!("2026-12-31T00:00:00+05:30"),
        ),
        (
            "date_to",
            json!("2026-12-31"),
            "to",
            json!("2027-01-01T00:00:00+05:30"),
        ),
        (
            "date_to",
            json!("2028-02-28"),
            "to",
            json!("2028-02-29T00:00:00+05:30"),
        ),
    ] {
        server.staff.forget();
        let reply = server.call(TOOL, json!({ argument: value.clone() })).await;
        assert!(!reply.is_error, "{argument}={value}: {}", reply.text);
        assert_eq!(
            server.staff.params_of("email.log"),
            json!({ "page": 1, "pageSize": 25, param: sent }),
            "{argument}={value}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_persons_emails_are_filtered_counted_and_paged_here() {
    let server = server().await;
    let call = |mut arguments: Value| {
        arguments["application_id"] = json!(ID);
        let server = &server;
        async move { server.call(TOOL, arguments).await.json() }
    };

    // Only the failed ones. The counts still say how many were sent.
    let failed = call(json!({ "status": "failed" })).await;
    assert_eq!(
        failed["emails"],
        json!([person_rows()[3], person_rows()[10]])
    );
    assert_eq!(
        failed["page"],
        json!({ "page": 1, "page_size": 25, "total": 2, "has_more": false })
    );
    assert_eq!(failed["counts"], statuses(10, 2));
    assert_eq!(
        failed["filters"],
        json!({ "application_id": ID, "status": "failed" })
    );

    // A word of the label, whatever its case; the counts are of what the search found.
    let offers = call(json!({ "search": "OFFER" })).await;
    assert_eq!(
        labels(&offers, "emails"),
        [
            "Offer accepted & letter",
            "Offer deadline reminder",
            "Formal offer"
        ]
    );
    assert_eq!(offers["counts"], statuses(2, 1));
    assert_eq!(offers["page"]["total"], 3);
    // Or a part of the address it went to: the two that went to the address before it was
    // corrected.
    let old_address = call(json!({ "search": "asha.v@", "status": "sent" })).await;
    assert_eq!(labels(&old_address, "emails"), ["Application received"]);
    assert_eq!(old_address["counts"], statuses(1, 1));
    // Neither the status nor the error is searched, as in the log.
    let nothing = call(json!({ "search": "mailbox" })).await;
    assert_eq!(nothing["emails"], json!([]));
    assert_eq!(nothing["page"]["total"], 0);
    assert_eq!(nothing["counts"], statuses(0, 0));

    // A day is a day in India: 20:00 UTC on the 9th is 01:30 on the 10th there.
    let the_tenth = call(json!({ "date_from": "2026-12-10", "date_to": "2026-12-10" })).await;
    assert_eq!(
        labels(&the_tenth, "emails"),
        ["Selected", "Interview scheduled or updated"]
    );
    assert_eq!(
        the_tenth["filters"],
        json!({ "application_id": ID, "date_from": "2026-12-10", "date_to": "2026-12-10" })
    );
    let early = call(json!({ "date_to": "2026-12-01" })).await;
    assert_eq!(early["page"]["total"], 4);
    assert_eq!(early["counts"], statuses(3, 1));
    let late = call(json!({ "date_from": "2026-12-22" })).await;
    assert_eq!(late["page"]["total"], 2);

    // Pages of five: the second, the last, and one behind the last.
    let second = call(json!({ "page": 2, "page_size": 5 })).await;
    assert_eq!(
        second["emails"],
        json!(person_rows().as_array().unwrap()[5..10])
    );
    assert_eq!(
        second["page"],
        json!({ "page": 2, "page_size": 5, "total": 12, "has_more": true })
    );
    let last = call(json!({ "page": 3, "page_size": 5 })).await;
    assert_eq!(
        last["emails"],
        json!(person_rows().as_array().unwrap()[10..])
    );
    assert_eq!(last["page"]["has_more"], false);
    let behind = call(json!({ "page": 9, "page_size": 5 })).await;
    assert_eq!(behind["emails"], json!([]));
    assert_eq!(behind["page"]["total"], 12);

    // Whatever was asked for, the staff API was sent the id and nothing else: it has no filter.
    for read in server.staff.reads() {
        let expected = match read["method"].as_str().unwrap() {
            "application.get" => json!({ "id": ID }),
            "application.emails" => json!({ "applicationId": ID }),
            other => panic!("{other} was read"),
        };
        assert_eq!(read["params"], expected);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sections_choose_the_parts_and_each_makes_its_own_read() {
    let server = server().await;
    let log_page = json!({ "method": "email.log", "params": { "page": 1, "pageSize": 25 } });
    let kinds_only = json!({ "method": "email.log", "params": { "page": 1, "pageSize": 1 } });
    let run = json!({ "method": "email.progress" });
    let person = [
        json!({ "method": "application.get", "params": { "id": ID } }),
        json!({ "method": "application.emails", "params": { "applicationId": ID } }),
    ];

    // What is going out right now, and nothing else.
    let reply = server.call(TOOL, json!({ "sections": ["progress"] })).await;
    assert_eq!(
        reply.json(),
        json!({ "progress": progress(), "scope": { "test_mode": false }, "truncated": false })
    );
    assert_nothing_leaked(&reply);
    assert_eq!(server.staff.reads(), std::slice::from_ref(&run));

    // The kinds come with every reply of the log, so the smallest page of it is asked for.
    server.staff.forget();
    let reply = server.call(TOOL, json!({ "sections": ["kinds"] })).await;
    assert_eq!(
        reply.json(),
        json!({ "kinds": kinds(), "scope": { "test_mode": false }, "truncated": false })
    );
    assert_eq!(server.staff.reads(), std::slice::from_ref(&kinds_only));

    // The log with both beside it: the kinds are in the reply that holds the rows.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({ "sections": ["kinds", "progress", "email_log", "kinds"] }),
        )
        .await
        .json();
    assert_eq!(answer["email_log"], log_rows());
    assert_eq!(answer["kinds"], kinds());
    assert_eq!(answer["progress"], progress());
    assert_eq!(server.staff.reads(), [log_page.clone(), run.clone()]);
    assert_eq!(server.staff.seen().len(), 1, "one batch for all of it");

    // One person, with everything beside them. A filter narrows the list and nothing else.
    server.staff.forget();
    let reply = server
        .call(
            TOOL,
            json!({
                "application_id": ID,
                "status": "failed",
                "sections": ["emails", "progress", "kinds"]
            }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["applicant"], applicant());
    assert_eq!(
        answer["emails"],
        json!([person_rows()[3], person_rows()[10]])
    );
    assert_eq!(answer["kinds"], kinds());
    assert_eq!(answer["progress"], progress());
    assert_nothing_leaked(&reply);
    assert_eq!(
        server.staff.reads(),
        [
            person[0].clone(),
            person[1].clone(),
            kinds_only.clone(),
            run.clone()
        ]
    );
    assert_eq!(server.staff.seen().len(), 1, "one batch for all of it");

    // No sections, or none named: the list that fits the call.
    for (arguments, list) in [
        (json!({ "sections": [] }), "email_log"),
        (json!({ "application_id": ID, "sections": [] }), "emails"),
    ] {
        let answer = server.call(TOOL, arguments.clone()).await.json();
        assert!(answer[list].is_array(), "{arguments}: {answer}");
        assert!(answer.get("progress").is_none() && answer.get("kinds").is_none());
    }

    // With an application id and no list asked for, only what was asked for is read.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["progress"] }),
        )
        .await
        .json();
    assert!(answer.get("emails").is_none() && answer.get("applicant").is_none());
    assert_eq!(server.staff.reads(), [run]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let cases: Vec<(Value, &str)> = vec![
        (
            json!({ "page_size": 51 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "page_size": 0 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "page": 100001 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "application_id": "INT-0b1e2f3a-4567-4901-a345-678901234567" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an intern id. People are looked up by application_id \
             here: it starts with \"OL-\" and is in every row that names a person.",
        ),
        (
            json!({ "application_id": "PRJ-11111111-2222-4333-8444-000000000001" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like a project id: pass it as project_id.",
        ),
        (
            json!({ "application_id": "asha.verma@example.com" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "search": "x".repeat(121) }),
            "INVALID_REQUEST: search can be at most 120 characters long; this one has 121. Use \
             a shorter text, for example one name or one word.",
        ),
        (
            json!({ "kind": "k".repeat(81) }),
            "INVALID_REQUEST: kind can be at most 80 characters long; this one has 81. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "kind": "Formal\noffer" }),
            "INVALID_REQUEST: kind must be plain text on one line, without tabs, line breaks or \
             other control characters.",
        ),
        (
            json!({ "date_from": "25-12-2026" }),
            "INVALID_REQUEST: date_from must be a date written as YYYY-MM-DD, for example \
             2026-01-31.",
        ),
        (
            json!({ "date_to": "2026-02-30" }),
            "INVALID_REQUEST: date_to must be a date written as YYYY-MM-DD, for example \
             2026-01-31.",
        ),
        (
            json!({ "date_from": "2026-12-25T00:00:00+05:30" }),
            "INVALID_REQUEST: date_from must be a date written as YYYY-MM-DD, for example \
             2026-01-31.",
        ),
        (
            json!({ "date_from": "2026-12-25", "date_to": "2026-12-24" }),
            "INVALID_REQUEST: date_from is after date_to. Give the earlier day as date_from.",
        ),
        (
            json!({ "sections": ["emails"] }),
            "INVALID_REQUEST: The section emails lists what one person was sent, so it needs \
             application_id (it starts with \"OL-\"; find it with search_applications or \
             list_interns). Without one, ask for email_log.",
        ),
        (
            json!({ "application_id": ID, "sections": ["email_log"] }),
            "INVALID_REQUEST: The section email_log is the log of every email and cannot be \
             narrowed to one application. Leave application_id out, or ask for the section \
             emails.",
        ),
        (
            json!({ "application_id": ID, "sections": ["emails", "email_log"] }),
            "INVALID_REQUEST: The section email_log is the log of every email and cannot be \
             narrowed to one application. Leave application_id out, or ask for the section \
             emails.",
        ),
        (
            json!({ "application_id": ID, "kind": "Formal offer" }),
            "INVALID_REQUEST: kind filters the email log only: one person's emails carry no \
             kind. With application_id, use search with a word of the email's label instead.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not have cannot be asked of it, and a choice is one of its list.
    for (arguments, problem) in [
        (json!({ "query": "offer" }), "unknown field `query`"),
        (
            json!({ "email": "asha.verma@example.com" }),
            "unknown field `email`",
        ),
        (json!({ "batch": "Batch 1" }), "unknown field `batch`"),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (
            json!({ "include_progress": true }),
            "unknown field `include_progress`",
        ),
        (json!({ "status": "Sent" }), "unknown variant `Sent`"),
        (json!({ "status": "queued" }), "unknown variant `queued`"),
        (json!({ "sections": ["all"] }), "unknown variant `all`"),
        (json!({ "sections": "progress" }), "invalid type"),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "kind": 7 }), "invalid type"),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert!(
            reply
                .error()
                .starts_with("INVALID_REQUEST: The arguments do not fit this tool: ")
                && reply.text.contains(problem),
            "{arguments}: {}",
            reply.text
        );
    }
    assert!(server.staff.seen().is_empty(), "{:?}", server.staff.seen());

    // An application id that is only blanks was not given.
    let answer = server
        .call(TOOL, json!({ "application_id": "  " }))
        .await
        .json();
    assert_eq!(answer["email_log"], log_rows());
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

fn tool_access(who: &Value) -> Value {
    who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap_or_else(|| panic!("{TOOL} is not reported: {who}"))
        .clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn someone_who_is_no_admin_gets_one_persons_emails_and_the_progress_but_not_the_log() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let admin_only = "This needs the admin role.";

    // The log: said to be an admin's, with what this role can do instead, and nothing is read.
    for arguments in [json!({}), json!({ "status": "failed", "page_size": 5 })] {
        server.staff.forget();
        let reply = server.call(TOOL, arguments).await;
        assert_eq!(
            reply.json(),
            json!({
                "email_log": {
                    "available": false,
                    "reason": format!("{admin_only} {ONE_PERSON_STILL}")
                },
                "scope": { "test_mode": false },
                "truncated": false
            })
        );
        assert_eq!(
            server.staff.seen().len(),
            1,
            "who the key is, and nothing else"
        );
        assert!(server.staff.reads().is_empty());
    }

    // One person's emails need applications.read, which this role has.
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    let answer = reply.json();
    assert_eq!(answer["applicant"], applicant());
    assert_eq!(answer["emails"], person_rows());
    assert_nothing_leaked(&reply);

    // The progress of a run is any staff member's to see. The kinds are part of the log.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["emails", "progress", "kinds"] }),
        )
        .await
        .json();
    assert_eq!(answer["emails"], person_rows());
    assert_eq!(answer["progress"], progress());
    assert_eq!(
        answer["kinds"],
        json!({ "available": false, "reason": admin_only })
    );
    let methods: Vec<String> = server
        .staff
        .reads()
        .iter()
        .map(|read| read["method"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        methods,
        ["application.get", "application.emails", "email.progress"]
    );

    // `whoami` says the same about the tool.
    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        tool_access(&who),
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "email_log", "reason": admin_only },
                { "section": "kinds", "reason": admin_only }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_may_not_read_applications_gets_no_emails_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let needs_read = "This needs the applications.read permission.";

    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    assert_eq!(
        reply.json(),
        json!({
            "emails": { "available": false, "reason": needs_read },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    // Without a person either: the log is an admin's, and there is nothing to point to instead.
    let reply = server.call(TOOL, json!({})).await;
    assert_eq!(
        reply.json()["email_log"],
        json!({ "available": false, "reason": "This needs the admin role." })
    );
    assert!(server.staff.reads().is_empty());

    // What is going out right now is theirs to see all the same.
    let answer = server
        .call(TOOL, json!({ "sections": ["progress"] }))
        .await
        .json();
    assert_eq!(answer["progress"], progress());

    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        tool_access(&who),
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "emails", "reason": needs_read },
                { "section": "email_log", "reason": "This needs the admin role." },
                { "section": "kinds", "reason": "This needs the admin role." }
            ]
        })
    );

    // An admin with a regular key can use all of it.
    let admin = self::server().await;
    let who = admin.call("whoami", json!({})).await.json();
    assert_eq!(
        tool_access(&who),
        json!({ "tool": TOOL, "availability": "available" })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_one_test_accounts_emails_and_is_told_the_rest_has_no_test_view() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let no_test_view = "This is not available with a Test-mode key.";

    // The staff API lists neither the log nor the progress for such a key, so neither is asked
    // for: the answer says so and nothing is read.
    let reply = server.call(TOOL, json!({})).await;
    assert_eq!(
        reply.json(),
        json!({
            "email_log": {
                "available": false,
                "reason": format!("{no_test_view} {ONE_PERSON_STILL}")
            },
            "scope": { "test_mode": true },
            "truncated": false
        })
    );
    assert!(server.staff.reads().is_empty());

    // One test account's emails are read like anyone's, and everything beside them is said to
    // be unavailable.
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["emails", "progress", "kinds"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["applicant"], applicant());
    assert_eq!(answer["emails"], person_rows());
    let unavailable = json!({ "available": false, "reason": no_test_view });
    assert_eq!(answer["progress"], unavailable);
    assert_eq!(answer["kinds"], unavailable);
    assert_eq!(answer["scope"], json!({ "test_mode": true }));
    assert_nothing_leaked(&reply);
    // The key decides: no argument and no param says "test mode".
    for read in server.staff.reads() {
        assert!(read["params"].get("testMode").is_none(), "{read}");
        assert!(
            read["method"] == "application.get" || read["method"] == "application.emails",
            "{read}"
        );
    }

    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        tool_access(&who),
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "email_log", "reason": no_test_view },
                { "section": "progress", "reason": no_test_view },
                { "section": "kinds", "reason": no_test_view }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_staff_api_refuses_a_test_mode_key_is_said_in_its_place_and_the_rest_stands() {
    let server = server().await;
    // What this server knows about the key can be half a minute old, or the staff API's list of
    // methods can say more than its wall allows. The wall itself answers 403 TEST_SCOPE.
    let mut who = fixture("whoami_test_key");
    let methods = who["methods"].as_array_mut().unwrap();
    methods.push(json!("email.log"));
    methods.push(json!("email.progress"));
    server.staff.answer(WHOAMI, Answer::data(who));
    let no_view = |method: &str| {
        Answer::refusal(
            403,
            "TEST_SCOPE",
            &format!(
                "A Test-mode key cannot use {method}: it has no view limited to test accounts. \
                 Use a regular key for it."
            ),
        )
    };
    server.staff.answer("email.log", no_view("email.log"));
    server
        .staff
        .answer("email.progress", no_view("email.progress"));
    let said = |method: &str| {
        json!({
            "available": false,
            "reason": format!(
                "TEST_SCOPE: A Test-mode key cannot use {method}: it has no view limited to \
                 test accounts. Use a regular key for it."
            )
        })
    };

    // The log and the progress: each refused in its place, as an answer and not as a failure.
    let reply = server
        .call(TOOL, json!({ "sections": ["email_log", "progress"] }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "email_log": said("email.log"),
            "progress": said("email.progress"),
            "scope": { "test_mode": true },
            "truncated": false
        })
    );

    // One test account's emails beside them still arrive.
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["emails", "progress", "kinds"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["applicant"], applicant());
    assert_eq!(answer["emails"], person_rows());
    assert_eq!(answer["counts"], statuses(10, 2));
    assert_eq!(answer["progress"], said("email.progress"));
    assert_eq!(answer["kinds"], said("email.log"));
    assert_nothing_leaked(&reply);

    // And an application that is not a test account is refused as one, with nothing of it.
    let not_test = "A Test-mode key opens test accounts and their records only. Check the id, \
        or use a regular key for real records.";
    for method in ["application.get", "application.emails"] {
        server
            .staff
            .answer(method, Answer::refusal(403, "TEST_SCOPE", not_test));
    }
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    assert_eq!(
        reply.json(),
        json!({
            "emails": { "available": false, "reason": format!("TEST_SCOPE: {not_test}") },
            "scope": { "test_mode": true },
            "truncated": false
        })
    );
}

// ---------------------------------------------------------------------------------------------
// When the staff API refuses or answers something else
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_application_nobody_has_is_not_found_and_never_someone_who_was_sent_nothing() {
    let server = server().await;
    // `application.emails` answers an id nobody has with an empty list. The read beside it
    // refuses, and that is what the caller is told.
    server
        .staff
        .answer("application.emails", Answer::data(json!({ "items": [] })));
    server.staff.answer(
        "application.get",
        Answer::refusal(404, "NOT_FOUND", "Application not found."),
    );
    for arguments in [
        json!({ "application_id": ID }),
        json!({ "application_id": ID, "sections": ["emails", "progress"] }),
    ] {
        let reply = server.call(TOOL, arguments).await;
        assert_eq!(
            reply.error(),
            "NOT_FOUND: Application not found. Check the id, or look the person up with \
             search_applications."
        );
    }

    // Someone who exists and was sent nothing: an empty list, counted as such.
    server.staff.answer(
        "application.get",
        Answer::fixture("emails__application_get"),
    );
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    assert_eq!(
        reply.json(),
        json!({
            "applicant": applicant(),
            "emails": [],
            "page": { "page": 1, "page_size": 25, "total": 0, "has_more": false },
            "counts": statuses(0, 0),
            "filters": { "application_id": ID },
            "coverage": { "emails_read": 0, "complete": true, "note": ONE_APPLICATION },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_part_whose_read_failed_says_so_and_every_other_part_stands() {
    let unavailable = "The internship database is temporarily unavailable. Please retry.";
    let failed =
        json!({ "available": false, "reason": format!("SERVICE_UNAVAILABLE: {unavailable}") });
    let down = || Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable);

    // The log, with the progress beside it.
    let server = server().await;
    server.staff.answer("email.log", down());
    let answer = server
        .call(
            TOOL,
            json!({ "sections": ["email_log", "progress", "kinds"] }),
        )
        .await
        .json();
    assert_eq!(answer["email_log"], failed);
    assert_eq!(answer["kinds"], failed, "the kinds were in the same reply");
    assert_eq!(answer["progress"], progress());
    assert!(answer.get("page").is_none() && answer.get("counts").is_none());

    // The progress, with the log beside it.
    let server = self::server().await;
    server.staff.answer("email.progress", down());
    let reply = server
        .call(TOOL, json!({ "sections": ["email_log", "progress"] }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["email_log"], log_rows());
    assert_eq!(answer["progress"], failed);
    assert_nothing_leaked(&reply);

    // The emails of a person: who it is still stands.
    let server = self::server().await;
    server.staff.answer("application.emails", down());
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["emails", "progress"] }),
        )
        .await
        .json();
    assert_eq!(answer["applicant"], applicant());
    assert_eq!(answer["emails"], failed);
    assert_eq!(answer["progress"], progress());
    assert!(answer.get("page").is_none() && answer.get("coverage").is_none());

    // The application itself: without it nothing proves whose emails these would be.
    let server = self::server().await;
    server.staff.answer("application.get", down());
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["emails", "progress"] }),
        )
        .await;
    let answer = reply.json();
    assert!(answer.get("applicant").is_none(), "{answer}");
    assert_eq!(answer["emails"], failed);
    assert_eq!(answer["progress"], progress());
    assert!(!reply.text.contains("Offer"), "{}", reply.text);

    // Someone who was an admin a moment ago: the staff API's own refusal, in its words.
    let server = self::server().await;
    server.staff.answer(
        "email.log",
        Answer::refusal(403, "FORBIDDEN", "Only an admin can see the email log."),
    );
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(
        answer,
        json!({
            "email_log": {
                "available": false,
                "reason": "FORBIDDEN: Only an admin can see the email log."
            },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_request_refused_as_a_whole_is_a_tool_error() {
    let server = server().await;
    server.staff.answer(
        "/batch",
        Answer::refusal(
            429,
            "RATE_LIMITED",
            "This key has used its 300 reads for this minute. Wait a minute, then retry.",
        ),
    );
    for arguments in [json!({}), json!({ "application_id": ID })] {
        let reply = server.call(TOOL, arguments).await;
        assert_eq!(
            reply.error(),
            "RATE_LIMITED: This key has used its 300 reads for this minute. Wait a minute, then \
             retry."
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_batch_had_no_room_for_is_asked_for_again_on_its_own() {
    let server = server().await;
    let left_out = Answer::refusal(
        413,
        "RESPONSE_TOO_LARGE",
        "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch.",
    );
    server.staff.answer_in_turn(
        "email.log",
        [left_out, Answer::fixture("emails__email_log")],
    );
    let answer = server
        .call(TOOL, json!({ "sections": ["email_log", "progress"] }))
        .await
        .json();
    assert_eq!(answer["email_log"], log_rows());
    assert_eq!(answer["progress"], progress());
    let paths: Vec<String> = server
        .staff
        .seen()
        .iter()
        .skip(1)
        .map(|request| request.path.clone())
        .collect();
    assert_eq!(paths, ["/staff/v1/batch", "/staff/v1/call"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    let unreadable = json!({ "available": false, "reason": UNREADABLE });

    // The log.
    for data in [
        json!({}),
        json!({ "total": 4 }),
        json!({ "items": [] }),
        json!({ "items": "none", "total": 0 }),
        json!({ "items": [], "total": "none" }),
        json!([]),
        json!(null),
    ] {
        server.staff.answer("email.log", Answer::data(data.clone()));
        let answer = server.call(TOOL, json!({})).await.json();
        assert_eq!(
            answer,
            json!({
                "email_log": unreadable,
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{data}"
        );
    }
    // Without its counts the list still stands, and the counts are not passed off as zero.
    for counts in [None, Some(json!({})), Some(json!({ "sent": "many" }))] {
        let mut log = fixture("emails__email_log");
        match counts {
            Some(counts) => log["counts"] = counts,
            None => {
                log.as_object_mut().unwrap().remove("counts");
            }
        }
        server.staff.answer("email.log", Answer::data(log));
        let answer = server.call(TOOL, json!({})).await.json();
        assert_eq!(answer["email_log"], log_rows());
        assert_eq!(answer["counts"], unreadable);
    }
    // One count of the two: the one that was sent, and nothing made up for the other.
    let mut log = fixture("emails__email_log");
    log["counts"] = json!({ "failed": 6 });
    server.staff.answer("email.log", Answer::data(log));
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [{ "name": "failed", "count": 6 }] })
    );
    // The kinds are told only when the reply has them.
    let mut log = fixture("emails__email_log");
    log.as_object_mut().unwrap().remove("kinds");
    server.staff.answer("email.log", Answer::data(log));
    let answer = server
        .call(TOOL, json!({ "sections": ["email_log", "kinds"] }))
        .await
        .json();
    assert_eq!(answer["email_log"], log_rows());
    assert_eq!(answer["kinds"], unreadable);

    // One person's emails: who it is stands, the list does not.
    for data in [
        json!({}),
        json!({ "items": "none" }),
        json!({ "items": null }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("application.emails", Answer::data(data.clone()));
        let answer = server
            .call(TOOL, json!({ "application_id": ID }))
            .await
            .json();
        assert_eq!(
            answer,
            json!({
                "applicant": applicant(),
                "emails": unreadable,
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{data}"
        );
    }
    // An application that is not an application: nothing proves whose emails these would be.
    server.staff.answer(
        "application.emails",
        Answer::fixture("emails__application_emails"),
    );
    for data in [json!([]), json!(null), json!("Asha Verma")] {
        server
            .staff
            .answer("application.get", Answer::data(data.clone()));
        let reply = server.call(TOOL, json!({ "application_id": ID })).await;
        assert_eq!(reply.json()["emails"], unreadable, "{data}");
        assert!(!reply.text.contains("Offer"), "{data}: {}", reply.text);
    }

    // The progress of a run without the one thing it is about.
    for data in [
        json!({}),
        json!({ "total": 3 }),
        json!({ "active": "yes" }),
        json!([]),
    ] {
        server
            .staff
            .answer("email.progress", Answer::data(data.clone()));
        let answer = server
            .call(TOOL, json!({ "sections": ["progress"] }))
            .await
            .json();
        assert_eq!(answer["progress"], unreadable, "{data}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut log = fixture("emails__email_log");
    log["items"][0]["to"] = json!(42);
    log["items"][0]["applicantName"] = json!({ "first": "Asha" });
    log["items"][1]["retryable"] = json!("yes");
    log["items"][1]["error"] = json!(["550"]);
    log["items"][2]["at"] = json!(20261223);
    log["items"][3] = json!("not a row");
    log["counts"] = json!({ "sent": 131, "failed": "six" });
    log["kinds"] = json!(["Formal offer", 7, "", "Custom email"]);
    server.staff.answer("email.log", Answer::data(log));

    let reply = server
        .call(TOOL, json!({ "sections": ["email_log", "kinds"] }))
        .await;
    let answer = reply.json();
    let listed = answer["email_log"].as_array().unwrap();
    assert_eq!(listed.len(), 7, "what is not a row is not a row");
    assert!(listed[0].get("to").is_none() && listed[0].get("name").is_none());
    assert_eq!(listed[0]["kind"], "Custom email");
    assert!(listed[1].get("retryable").is_none() && listed[1].get("error").is_none());
    assert_eq!(listed[1]["status"], "failed");
    assert!(listed[2].get("at").is_none());
    assert_eq!(listed[3], log_rows()[4]);
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [{ "name": "sent", "count": 131 }] })
    );
    assert_eq!(answer["kinds"], json!(["Formal offer", "Custom email"]));
    assert_nothing_leaked(&reply);

    // One person's emails: a row without a readable status is listed, and counted as neither.
    let mut emails = fixture("emails__application_emails");
    emails["items"][0]["status"] = json!(true);
    emails["items"][1]["label"] = json!(["Onboarding", "reminder"]);
    emails["items"][2] = json!(["not", "a", "row"]);
    server
        .staff
        .answer("application.emails", Answer::data(emails));
    let answer = server
        .call(TOOL, json!({ "application_id": ID }))
        .await
        .json();
    let listed = answer["emails"].as_array().unwrap();
    assert_eq!(listed.len(), 11);
    assert!(listed[0].get("status").is_none());
    assert!(listed[1].get("label").is_none());
    assert_eq!(answer["counts"], statuses(8, 2));
    assert_eq!(
        answer["coverage"],
        json!({ "emails_read": 11, "complete": true, "note": ONE_APPLICATION })
    );
}

// ---------------------------------------------------------------------------------------------
// Kinds, and the 200 emails the portal keeps of a person
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_kind_the_log_does_not_know_is_said_to_be_unknown_and_the_kinds_are_listed() {
    let server = server().await;
    let nothing = json!({
        "items": [],
        "total": 0,
        "counts": { "sent": 0, "failed": 0, "all": 0 },
        "kinds": fixture("emails__email_log")["kinds"]
    });
    server
        .staff
        .answer("email.log", Answer::data(nothing.clone()));

    // A kind is matched letter for letter. "formal offer" finds nothing, and "no emails" alone
    // would be read as "no formal offers were sent".
    let answer = server
        .call(TOOL, json!({ "kind": "formal offer" }))
        .await
        .json();
    assert_eq!(
        answer,
        json!({
            "email_log": [],
            "page": { "page": 1, "page_size": 25, "total": 0, "has_more": false },
            "counts": statuses(0, 0),
            "filters": { "kind": "formal offer" },
            "kind_hint": "The log has no kind \"formal offer\". A kind is matched exactly, \
                          capitals included: pick one of the kinds listed in kinds.",
            "kinds": kinds(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_eq!(
        server.staff.reads().len(),
        1,
        "the kinds were in the same reply"
    );

    // A kind the log knows that simply has no email under these filters: nothing more is said.
    let answer = server
        .call(TOOL, json!({ "kind": "Formal offer", "status": "failed" }))
        .await
        .json();
    assert_eq!(answer["email_log"], json!([]));
    assert!(answer.get("kind_hint").is_none() && answer.get("kinds").is_none());

    // A reply that does not say which kinds there are proves nothing about this one.
    let mut without = nothing;
    without.as_object_mut().unwrap().remove("kinds");
    server.staff.answer("email.log", Answer::data(without));
    let answer = server
        .call(TOOL, json!({ "kind": "formal offer" }))
        .await
        .json();
    assert!(answer.get("kind_hint").is_none() && answer.get("kinds").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn more_kinds_than_an_answer_lists_are_counted() {
    let server = server().await;
    let mut log = fixture("emails__email_log");
    log["kinds"] = (0..130)
        .map(|number| json!(format!("Kind {number:03}")))
        .collect();
    server.staff.answer("email.log", Answer::data(log));
    let answer = server
        .call(TOOL, json!({ "sections": ["kinds"] }))
        .await
        .json();
    let listed = answer["kinds"].as_array().unwrap();
    assert_eq!(listed.len(), 100);
    assert_eq!(listed[0], "Kind 000");
    assert_eq!(listed[99], "Kind 099");
    assert_eq!(answer["more_kinds"], 30);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_hundred_emails_are_all_the_portal_sends_and_the_answer_says_so() {
    let server = server().await;
    // 200 rows: every tenth failed.
    let rows = |count: usize| -> Vec<Value> {
        (0..count)
            .map(|number| person_email(number, if number % 10 == 0 { "failed" } else { "sent" }))
            .collect()
    };
    server.staff.answer(
        "application.emails",
        Answer::data(json!({ "items": rows(200) })),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "page": 4, "page_size": 50 }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["page"],
        json!({ "page": 4, "page_size": 50, "total": 200, "has_more": false })
    );
    assert_eq!(
        labels(&answer, "emails")[..2],
        ["Email 150", "Email 151"],
        "in the order the portal sent them"
    );
    assert_eq!(answer["emails"].as_array().unwrap().len(), 50);
    assert_eq!(answer["counts"], statuses(180, 20));
    assert_eq!(
        answer["coverage"],
        json!({
            "emails_read": 200,
            "complete": false,
            "note": format!(
                "The portal returns a person's 200 newest emails, and this person has at least \
                 that many. Older ones are not in this list or in its counts. {ONE_APPLICATION}"
            )
        })
    );
    assert_nothing_leaked(&reply);

    // One fewer is all of them.
    server.staff.answer(
        "application.emails",
        Answer::data(json!({ "items": rows(199) })),
    );
    let answer = server
        .call(TOOL, json!({ "application_id": ID, "status": "failed" }))
        .await
        .json();
    assert_eq!(answer["page"]["total"], 20);
    assert_eq!(
        answer["coverage"],
        json!({ "emails_read": 199, "complete": true, "note": ONE_APPLICATION })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_is_going_out_is_said_with_the_numbers_the_portal_sent() {
    let server = server().await;
    server.staff.answer(
        "email.progress",
        Answer::fixture("emails__email_progress_idle"),
    );
    let answer = server
        .call(TOOL, json!({ "sections": ["progress"] }))
        .await
        .json();
    assert_eq!(
        answer["progress"],
        json!({
            "active": false,
            "total": 0,
            "sent": 0,
            "failed": 0,
            "skipped": 0,
            "queued": 0,
            "retrying": 0,
            "by_kind": []
        }),
        "no run and no retry are left out, never written as null"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_email_address_is_shown_whole_whatever_it_is_made_of() {
    let server = server().await;
    let addresses = [
        "9876543210@example.com",
        "ravi.9876543210@example.com",
        "9234567890@mail.example.org",
        "ravi+919876543210@example.com",
        "not-a-real-mailbox@zoom.us",
    ];
    let mut items: Vec<Value> = addresses
        .iter()
        .enumerate()
        .map(|(number, address)| {
            let mut row = person_email(number, "sent");
            row["to"] = json!(address);
            row
        })
        .collect();
    // What is not one address is scrubbed like any text.
    let mut odd = person_email(9, "sent");
    odd["to"] = json!("ring 9876543210 or write to asha@example.com");
    items.push(odd);
    server.staff.answer(
        "application.emails",
        Answer::data(json!({ "items": items.clone() })),
    );
    let mut log = fixture("emails__email_log");
    log["items"] = items
        .iter()
        .map(|row| {
            json!({ "at": row["at"], "kind": "Custom email", "label": row["label"],
                    "to": row["to"], "status": "sent", "applicationId": null,
                    "applicantName": null, "retryable": false })
        })
        .collect();
    server.staff.answer("email.log", Answer::data(log));

    for (arguments, list) in [
        (json!({ "application_id": ID }), "emails"),
        (json!({}), "email_log"),
    ] {
        let reply = server.call(TOOL, arguments).await;
        let answer = reply.json();
        let shown: Vec<&str> = answer[list]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["to"].as_str().unwrap())
            .collect();
        assert_eq!(shown[..5], addresses, "{list}");
        assert_eq!(
            shown[5], "ring [phone removed] or write to asha@example.com",
            "{list}"
        );
        assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));
    }
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    let fixture_rows = fixture("emails__email_log")["items"].clone();
    let page_of = |rows: Vec<Value>| {
        Answer::data(json!({
            "items": rows,
            "total": 50,
            "counts": { "sent": 40, "failed": 10, "all": 50 },
            "kinds": ["Custom email"]
        }))
    };
    // The eight rows of the fixture, over and over.
    let ordinary: Vec<Value> = (0..50)
        .map(|number| fixture_rows[number % 8].clone())
        .collect();
    server.staff.answer("email.log", page_of(ordinary));
    let reply = server.call(TOOL, json!({ "page_size": 50 })).await;
    let answer = reply.json();
    assert_eq!(answer["email_log"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    // The largest page there is, well within the cap; and half of it, the default page, well
    // under the size an answer aims for.
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::HARD_CAP_BYTES / 2,
        "{} bytes for 50 rows",
        reply.text.len()
    );
    assert!(
        reply.text.len() / 2 < olentra_admin_mcp::shape::TARGET_BYTES / 2,
        "{} bytes for 50 rows",
        reply.text.len()
    );

    // Every text as long as its field allows, in a script of three bytes a character, and
    // every email failed with a long error.
    let long: Vec<Value> = (0..50)
        .map(|number| {
            json!({
                "id": format!("CANARY-log-id-{number}"),
                "at": "2026-12-24T09:05:00.000Z",
                "kind": "प्रकार ".repeat(30),
                "label": "विषय ".repeat(80),
                "to": format!("intern{number}@example.com"),
                "status": "failed",
                "error": "त्रुटि ".repeat(80),
                "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
                "applicantName": "नाम ".repeat(100),
                "retryable": true,
                "templateId": "CANARY-templateId"
            })
        })
        .collect();
    server.staff.answer("email.log", page_of(long));
    let reply = server.call(TOOL, json!({ "page_size": 50 })).await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["email_log"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Narrow the list with \
             status, search, date_from and date_to."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole, and each text was cut between characters.
    let label = answer["email_log"][0]["label"].as_str().unwrap();
    assert!(
        label.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{label}"
    );
    assert_eq!(
        answer["email_log"][kept - 1]["application_id"],
        format!("OL-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_eq!(
        answer["email_log"][kept - 1]["to"],
        format!("intern{}@example.com", kept - 1)
    );
    assert_nothing_leaked(&reply);

    // One person's emails are cut to fit the same way.
    let long: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = person_email(number, "failed");
            row["label"] = json!("विषय ".repeat(80));
            row["error"] = json!("त्रुटि ".repeat(80));
            row
        })
        .collect();
    server
        .staff
        .answer("application.emails", Answer::data(json!({ "items": long })));
    let reply = server
        .call(TOOL, json!({ "application_id": ID, "page_size": 50 }))
        .await;
    assert!(reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES);
    let answer = reply.json();
    let kept = answer["emails"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(answer["page"]["total"], 50);
    assert_eq!(answer["applicant"], applicant());
}

// ---------------------------------------------------------------------------------------------
// The schema an AI model sees
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_tool_describes_itself_for_a_model() {
    let server = TestServer::start().await;
    let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });
    let response = server
        .post_legacy(&http_client(), &list)
        .send()
        .await
        .unwrap();
    let body = json_reply(response, 200).await;
    let tool = body["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == TOOL)
        .unwrap_or_else(|| panic!("{TOOL} is not served: {body}"));

    assert_eq!(tool["title"], "Emails a person was sent, and the email log");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Email log page: "));
    for said in [
        "Returns one row per email",
        "With application_id it lists what was sent about that application",
        "applications.read",
        "search_applications or list_interns",
        "the log of every email the system sent, staff invites and sign-in links included",
        "admins only",
        "progress (what is being sent right now)",
        "The text of an email is not stored",
        "search looks in addresses and labels only",
        "no batches and no Test-mode view",
    ] {
        assert!(description.contains(said), "{said}: {description}");
    }
    assert!(description.len() <= 1_024, "{}", description.len());

    let schema = &tool["inputSchema"];
    assert_eq!(schema["type"], "object");
    assert_eq!(schema["additionalProperties"], false);
    assert!(
        schema.get("required").is_none(),
        "every argument is optional: {schema}"
    );
    let properties = schema["properties"].as_object().unwrap();
    let mut names: Vec<&str> = properties.keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "application_id",
            "date_from",
            "date_to",
            "kind",
            "page",
            "page_size",
            "search",
            "sections",
            "status"
        ]
    );
    for (name, property) in properties {
        assert!(
            property["description"]
                .as_str()
                .is_some_and(|text| !text.is_empty()),
            "{name}"
        );
    }
    let without_description = |name: &str| {
        let mut property = properties[name].clone();
        property.as_object_mut().unwrap().remove("description");
        property
    };
    assert_eq!(
        without_description("status"),
        json!({ "type": "string", "enum": ["sent", "failed"] })
    );
    assert_eq!(
        without_description("sections"),
        json!({
            "type": "array",
            "items": { "type": "string", "enum": ["emails", "email_log", "progress", "kinds"] }
        })
    );
    assert_eq!(
        without_description("page_size"),
        json!({ "type": "integer", "minimum": 1, "maximum": 50 })
    );
    assert_eq!(
        without_description("page"),
        json!({ "type": "integer", "minimum": 1, "maximum": 100000 })
    );
    for text in ["application_id", "search", "kind", "date_from", "date_to"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // What each part holds is said where the parts are chosen.
    let sections = properties["sections"]["description"].as_str().unwrap();
    for said in [
        "Left out or empty: emails when application_id is given, otherwise email_log",
        "emails: what one person was sent",
        "the portal keeps a person's 200 newest emails",
        "email_log: every email the system sent or failed to send",
        "admins only; not with application_id",
        "progress: the emails going out right now",
        "within the last 6 hours, without sign-in links and application receipts",
        "kinds: the kinds of email the log holds",
        "A Test-mode key gets emails only",
    ] {
        assert!(sections.contains(said), "{said}: {sections}");
    }
    assert!(
        properties["kind"]["description"]
            .as_str()
            .unwrap()
            .contains("Not with application_id")
    );
    assert!(
        properties["date_from"]["description"]
            .as_str()
            .unwrap()
            .contains("India time")
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let all: String = READS
        .iter()
        .map(|(_, name)| fixture(name).to_string())
        .collect::<Vec<_>>()
        .join("\n")
        .to_lowercase();
    for hidden in NEVER_IN_AN_ANSWER {
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in a fixture, so its absence from an answer proves nothing"
        );
    }
    // A canary in every fixture, and a phone number and a link of a removed kind in the free
    // text of each one that has text which is shown.
    for (_, name) in READS {
        let text = fixture(name).to_string();
        assert!(text.contains("CANARY"), "{name} has no canary");
        assert!(text.contains("98765"), "{name} hides no phone number");
        assert!(text.contains("zoom.us/j/"), "{name} hides no meeting link");
    }
    for name in ["emails__email_log", "emails__application_emails"] {
        let text = fixture(name).to_string();
        assert!(
            text.contains("join.slack.com/t/") && text.contains("token="),
            "{name}"
        );
        // Anything that could be the text of an email is a canary: there is none to return.
        assert!(
            text.contains("\"body\":\"CANARY-body\"")
                && text.contains("\"subject\":\"CANARY-subject\""),
            "{name}"
        );
    }
    // The error texts of a run can name a recipient, and are never read.
    let progress = fixture("emails__email_progress");
    assert_eq!(progress["errors"].as_array().unwrap().len(), 2);
    assert!(progress["errors"].to_string().contains("CANARY-error"));
}
