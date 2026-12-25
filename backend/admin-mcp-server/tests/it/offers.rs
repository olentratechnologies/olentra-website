//! `list_offers`: the list of offers, and every version of one person's offer.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "list_offers";
const ID: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server \
    could not read. Try again; if it keeps happening, tell an admin.";
const ADMIN_ONLY: &str = "This needs the admin role.";
const HOW_COUNTED: &str = "statuses, types and agreements are each counted without their own \
    filter and with all the others; schedules follow only batch and current_only; all is the \
    rows before status, type and agreement are applied.";
const SENT_NOTE: &str = "A version with the status Sent has no decision of its own on record. \
    It can be waiting for an answer, expired, replaced by a later version, or closed because the \
    person withdrew their application. The list tells which: call list_offers with search set \
    to this application id and current_only false.";
const NO_VERSIONS_NOTE: &str = "No version of an offer is on record for this application. An \
    offer made before versions were recorded is not listed here: get_applicant shows the offer \
    as it stands in its offer section.";
const ONLY_CURRENT: &str = "Only current versions were looked at (current_only). Earlier \
    versions of an offer are listed with current_only false.";

/// A server whose stand-in knows the batches, one page of offers and the versions of one
/// person's offer. The fixtures hold what the stored records hold, also what the staff API
/// takes out before it answers: the tool must not pass any of it on, whatever it is sent.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server
        .staff
        .answer("offer.list", Answer::fixture("offers__offer_list"));
    server
        .staff
        .answer("offer.versions", Answer::fixture("offers__offer_versions"));
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (the receipt of a policy acceptance beyond its date: typed name, address and
/// browser; the policy's issuer and digest; account ids; college, work mode and the schedule's
/// label), the address of the machine an acceptance came from, the row ids, and the Zoom link,
/// the Slack invite and the phone number typed into the names and labels that are shown.
const NEVER_IN_AN_ANSWER: [&str; 12] = [
    "CANARY",
    "HIDDEN",
    "zoom.us",
    "join.slack.com",
    "98765",
    "203.0.113",
    "typed",
    "digest",
    "user_agent",
    "useragent",
    "ACC-",
    ":v",
];
/// What staff wrote on the versions of an offer: only in an answer that asked for notes.
const ONLY_ON_REQUEST: [&str; 1] = ["staff-only"];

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

fn assert_nothing_private(reply: &ToolReply) {
    assert_nothing_leaked(reply);
    for private in ONLY_ON_REQUEST {
        assert!(
            !reply.text.contains(private),
            "{private} is in an answer that did not ask for it: {}",
            reply.text
        );
    }
}

/// One row as a list shows it, from what differs between the rows of the fixture.
fn row(application_id: &str, name: &str, email: &str, role: &str, rest: Value) -> Value {
    let mut row = json!({
        "application_id": application_id,
        "name": name,
        "email": email,
        "role": role,
        "batch": "Batch 2",
        "schedule": "full_time",
        "version": 1,
        "current": true,
        "type": "formal",
        "duration": "3 calendar months",
        "stipend": 15000,
        "stipend_period": "month",
        "pay_type": "stipend",
        "policy_version": "2026-11"
    });
    for (name, value) in rest.as_object().unwrap() {
        row[name] = value.clone();
    }
    row
}

/// The eight offers of the fixture as a list shows them.
fn rows() -> Value {
    json!([
        row(
            ID,
            "Asha Verma",
            "asha.verma@example.com",
            "Software Engineer Intern",
            json!({
                "version": 3,
                "status": "Open",
                "start_on": "2027-01-12",
                "end_on": "2027-04-11",
                "sent_at": "2026-12-23T06:00:00.000Z",
                "original_expires_at": "2026-12-30T18:29:59.999Z"
            })
        ),
        row(
            "OL-1c2d3e4f-5678-4012-b456-789012345678",
            "Rohan Mehta",
            "rohan.mehta@example.com",
            "Product Design Intern",
            json!({
                "schedule": "part_time",
                "type": "instant",
                "status": "Accepted",
                "start_on": "2026-12-22",
                "end_on": "2027-03-21",
                "stipend": 12000,
                "sent_at": "2026-12-20T05:00:00.000Z",
                "original_expires_at": "2026-12-22T18:29:59.999Z",
                "decided_at": "2026-12-21T09:30:00.000Z",
                "policies_accepted_at": "2026-12-21T09:30:00.000Z"
            })
        ),
        // Accepted, but the receipt on the row is the one of an earlier version: the policies
        // of this version are not confirmed, and the portal says so in `agreement`.
        row(
            "OL-2d3e4f50-6789-4123-8567-890123456789",
            "Zoya Khan",
            "zoya.khan@example.com",
            "Software Engineer Intern",
            json!({
                "version": 2,
                "status": "Accepted",
                "start_on": "2027-01-05",
                "end_on": "2027-04-04",
                "sent_at": "2026-12-12T06:00:00.000Z",
                "original_expires_at": "2026-12-19T18:29:59.999Z",
                "decided_at": "2026-12-18T10:00:00.000Z",
                "agreement": "confirmation-due"
            })
        ),
        // An enrolment agreed in person: no deadline, paid by commission.
        row(
            "OL-3e4f5061-7890-4234-9678-901234567890",
            "Kabir Das",
            "9234567890@mail.example.org",
            "Sales Intern",
            json!({
                "type": "direct",
                "status": "Accepted",
                "start_on": "2026-12-15",
                "end_on": "2027-03-14",
                "stipend": 0,
                "pay_type": "commission",
                "sent_at": "2026-12-15T07:00:00.000Z",
                "decided_at": "2026-12-15T07:00:00.000Z"
            })
        ),
        // Open although the deadline of its version passed four days ago: it was extended.
        row(
            "OL-4f506172-8901-4345-a789-012345678901",
            "Neha Iyer",
            "neha.iyer@example.com",
            "Software Engineer Intern",
            json!({
                "status": "Open",
                "start_on": "2027-01-19",
                "end_on": "2027-04-18",
                "sent_at": "2026-12-14T06:00:00.000Z",
                "deadline_extended": true
            })
        ),
        row(
            "OL-50617283-9012-4456-b890-123456789012",
            "Ishita Rao",
            "ishita.rao@example.com",
            "Software Engineer Intern",
            json!({
                "schedule": "part_time",
                "status": "Declined",
                "start_on": "2027-01-05",
                "end_on": "2027-04-04",
                "stipend": 10000,
                "sent_at": "2026-12-08T06:00:00.000Z",
                "original_expires_at": "2026-12-15T18:29:59.999Z",
                "decided_at": "2026-12-11T12:00:00.000Z"
            })
        ),
        row(
            "OL-61728394-0123-4567-8901-234567890123",
            "Dev Malhotra (WhatsApp [phone removed])",
            "dev.malhotra@example.com",
            "Product Design Intern, join [link removed]",
            json!({
                "status": "Expired",
                "start_on": "2027-01-05",
                "end_on": "2027-04-04",
                "duration": "3 calendar months (kickoff [link removed])",
                "stipend": 12000,
                "sent_at": "2026-12-05T06:00:00.000Z",
                "original_expires_at": "2026-12-12T18:29:59.999Z"
            })
        ),
        row(
            "OL-72839405-1234-4678-9012-345678901234",
            "Aarav Shah",
            "aarav.shah@example.com",
            "Software Engineer Intern",
            json!({
                "version": 2,
                "status": "Open",
                "start_on": "2027-02-02",
                "end_on": "2027-05-01",
                "sent_at": "2026-12-24T06:00:00.000Z",
                "original_expires_at": "2026-12-31T18:29:59.999Z",
                "agreement": "revision-pending"
            })
        )
    ])
}

/// The breakdowns of the fixture, each with the largest count first.
fn counts() -> Value {
    json!({
        "statuses": [
            { "name": "Accepted", "count": 3 },
            { "name": "Open", "count": 3 },
            { "name": "Declined", "count": 1 },
            { "name": "Expired", "count": 1 }
        ],
        "types": [
            { "name": "formal", "count": 6 },
            { "name": "direct", "count": 1 },
            { "name": "instant", "count": 1 }
        ],
        "schedules": [
            { "name": "full_time", "count": 6 },
            { "name": "part_time", "count": 2 }
        ],
        "agreements": [
            { "name": "confirmation-due", "count": 1 },
            { "name": "revision-pending", "count": 1 }
        ],
        "all": 8,
        "how_counted": HOW_COUNTED
    })
}

/// Whose offer the versions of the fixture are.
fn applicant() -> Value {
    json!({
        "application_id": ID,
        "name": "Asha Verma",
        "email": "asha.verma@example.com"
    })
}

/// The three stored versions of the fixture, newest first.
fn versions() -> Value {
    json!([
        {
            "version": 3,
            "type": "formal",
            "status": "Sent",
            "start_on": "2027-01-12",
            "end_on": "2027-04-11",
            "duration": "3 calendar months",
            "stipend": 15000,
            "stipend_period": "month",
            "pay_type": "stipend",
            "sent_at": "2026-12-23T06:00:00.000Z",
            "original_expires_at": "2026-12-30T18:29:59.999Z",
            "policy_version": "2026-11"
        },
        {
            "version": 2,
            "type": "formal",
            "status": "Accepted",
            "start_on": "2027-01-05",
            "end_on": "2027-04-04",
            "duration": "3 calendar months",
            "stipend": 15000,
            "stipend_period": "month",
            "pay_type": "stipend",
            "sent_at": "2026-12-12T06:00:00.000Z",
            "original_expires_at": "2026-12-19T18:29:59.999Z",
            "decided_at": "2026-12-18T10:00:00.000Z",
            "decision_reason": "Happy to join. My new number is [phone removed].",
            "policy_version": "2026-11",
            "policies_accepted_at": "2026-12-18T10:05:00.000Z"
        },
        {
            "version": 1,
            "type": "instant",
            "status": "Sent",
            "start_on": "2026-12-22",
            "end_on": "2027-03-21",
            "duration": "3 calendar months",
            "stipend": 12000,
            "stipend_period": "month",
            "pay_type": "stipend",
            "sent_at": "2026-12-10T10:00:00.000Z",
            "original_expires_at": "2026-12-17T18:29:59.999Z",
            "policy_version": "2026-11"
        }
    ])
}

/// What staff wrote on the versions of the fixture.
fn notes() -> Value {
    json!([
        {
            "version": 3,
            "message": "Welcome aboard, Asha (staff-only message). The kickoff is on [link removed]",
            "reason": "Start moved by a week for exams (staff-only reason). Call [phone removed] to confirm."
        },
        {
            "version": 2,
            "reason": "Stipend raised after the interview (staff-only reason).",
            "agreement_note": "Agreed on a call (staff-only note); group invite [link removed]"
        },
        { "version": 1, "message": "First offer (staff-only message)" }
    ])
}

/// One row of `offer.list`, for the tests that need many.
fn offer(number: usize, status: &str) -> Value {
    json!({
        "id": format!("OL-00000000-0000-4000-8000-{number:012}:v1"),
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "version": 1,
        "current": true,
        "type": "formal",
        "status": status,
        "name": format!("Applicant {number}"),
        "email": format!("applicant{number}@example.com"),
        "college": "CANARY-college",
        "program": "Software Engineer Intern",
        "scheduleId": "full_time",
        "batch": "Batch 2",
        "startOn": "2027-01-12",
        "endOn": "2027-04-11",
        "durationLabel": "3 calendar months",
        "workMode": "CANARY-workMode",
        "schedule": "CANARY-schedule-label",
        "stipend": 15000,
        "stipendPeriod": "month",
        "payType": "stipend",
        "policy": { "profile": "standard", "version": "2026-11", "digest": "CANARY-policy-digest" },
        "policyAcceptance": {
            "acceptedAt": "2026-12-21T09:30:00.000Z",
            "version": 1,
            "typedName": "CANARY-typedName",
            "ip": "203.0.113.78",
            "userAgent": "CANARY-userAgent"
        },
        "sentOn": "2026-12-20T05:00:00.000Z",
        "issueDate": "CANARY-issueDate",
        "expiresOn": "2026-12-27T18:29:59.999Z",
        "decidedOn": "2026-12-21T09:30:00.000Z",
        "createdBy": "ACC-CANARY-createdBy"
    })
}

fn page_of(rows: Vec<Value>, total: usize) -> Answer {
    Answer::data(json!({
        "items": rows,
        "total": total,
        "counts": { "statuses": { "Accepted": total }, "all": total }
    }))
}

// ---------------------------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_lists_the_current_offers_of_the_current_batch_and_says_so() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "offers": rows(),
            "page": { "page": 1, "page_size": 25, "total": 8, "has_more": false },
            "counts": counts(),
            "filters": { "current_only": true, "sort_by": "newest" },
            "scope": {
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "intern's batch, or the application's before they joined",
                "schedule": "all",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_private(&reply);

    // Who the key is, which batch is current, then the list: current versions, newest first.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 3);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
    assert_eq!(
        server.staff.reads(),
        [
            json!({ "method": "program.batches" }),
            json!({
                "method": "offer.list",
                "params": {
                    "page": 1,
                    "pageSize": 25,
                    "currentOnly": true,
                    "batch": "Batch 2",
                    "sort": "newest"
                }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    for arguments in [json!({ "batch": "all" }), json!({ "application_id": ID })] {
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
async fn every_argument_becomes_the_param_the_staff_api_reads() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({
                "search": "  asha verma ",
                "status": ["Expired", "Declined", "Expired"],
                "type": "formal",
                "agreement": "confirmation-due",
                "current_only": false,
                "schedule": "part_time",
                "batch": " Batch 1 ",
                "sort_by": "start",
                "page": 3,
                "page_size": 50
            }),
        )
        .await;
    assert!(!reply.is_error, "{}", reply.text);

    // The status is the one param of the staff API that is a list: each status once, in the
    // order the Offers page has them. `currentOnly` is only sent when it narrows.
    assert_eq!(
        server.staff.params_of("offer.list"),
        json!({
            "page": 3,
            "pageSize": 50,
            "search": "asha verma",
            "status": ["Declined", "Expired"],
            "type": "formal",
            "agreement": "confirmation-due",
            "schedule": "part_time",
            "batch": "Batch 1",
            "sort": "start"
        })
    );
    // With a batch named, nobody had to ask which one is current.
    assert_eq!(server.staff.reads().len(), 1);
    let answer = reply.json();
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 1",
            "batch_was_default": false,
            "batch_basis": "intern's batch, or the application's before they joined",
            "schedule": "part_time",
            "test_mode": false
        })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "search": "asha verma",
            "status": ["Declined", "Expired"],
            "type": "formal",
            "agreement": "confirmation-due",
            "current_only": false,
            "sort_by": "start"
        })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 8, "has_more": false })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_value_of_every_choice_is_sent_as_the_portal_spells_it() {
    let server = server().await;
    let cases: Vec<(&str, Value, &str, Value)> = vec![
        ("status", json!(["Open"]), "status", json!(["Open"])),
        ("status", json!(["Accepted"]), "status", json!(["Accepted"])),
        ("status", json!(["Declined"]), "status", json!(["Declined"])),
        ("status", json!(["Expired"]), "status", json!(["Expired"])),
        (
            "status",
            json!(["Withdrawn"]),
            "status",
            json!(["Withdrawn"]),
        ),
        (
            "status",
            json!(["Superseded"]),
            "status",
            json!(["Superseded"]),
        ),
        (
            "status",
            json!(["Expired", "Open"]),
            "status",
            json!(["Open", "Expired"]),
        ),
        ("type", json!("formal"), "type", json!("formal")),
        ("type", json!("instant"), "type", json!("instant")),
        ("type", json!("direct"), "type", json!("direct")),
        (
            "agreement",
            json!("confirmation-due"),
            "agreement",
            json!("confirmation-due"),
        ),
        (
            "agreement",
            json!("revision-pending"),
            "agreement",
            json!("revision-pending"),
        ),
        (
            "schedule",
            json!("full_time"),
            "schedule",
            json!("full_time"),
        ),
        (
            "schedule",
            json!("part_time"),
            "schedule",
            json!("part_time"),
        ),
        ("sort_by", json!("newest"), "sort", json!("newest")),
        ("sort_by", json!("oldest"), "sort", json!("oldest")),
        ("sort_by", json!("name"), "sort", json!("name")),
        ("sort_by", json!("start"), "sort", json!("start")),
        ("current_only", json!(true), "currentOnly", json!(true)),
    ];
    for (argument, value, param, sent) in cases {
        server.staff.forget();
        let reply = server
            .call(TOOL, json!({ argument: value.clone(), "batch": "all" }))
            .await;
        assert!(!reply.is_error, "{argument}={value}: {}", reply.text);
        assert_eq!(
            server.staff.params_of("offer.list")[param],
            sent,
            "{argument}={value}"
        );
    }

    // Every status and every batch: neither is sent, and the answer says what it lists.
    for arguments in [
        json!({ "batch": "all" }),
        json!({ "batch": "ALL", "status": [] }),
    ] {
        server.staff.forget();
        let all = server.call(TOOL, arguments).await.json();
        assert_eq!(
            server.staff.params_of("offer.list"),
            json!({ "page": 1, "pageSize": 25, "currentOnly": true, "sort": "newest" }),
            "\"all\" is no batch, and no status is every status"
        );
        assert_eq!(
            all["filters"],
            json!({ "current_only": true, "sort_by": "newest" })
        );
        assert_eq!(all["scope"]["batch"], "all");
    }

    // A value outside a list is refused by its schema, before the tool runs. The staff API
    // would ignore an unknown status and list every offer.
    for (argument, value, problem) in [
        ("status", json!(["open"]), "unknown variant `open`"),
        ("status", json!(["Sent"]), "unknown variant `Sent`"),
        ("status", json!(["Open", "Rejected"]), "unknown variant"),
        ("status", json!("Open"), "invalid type"),
        ("type", json!("Formal"), "unknown variant"),
        ("agreement", json!("confirmation_due"), "unknown variant"),
        ("schedule", json!("Full-time"), "unknown variant"),
        ("sort_by", json!("sent_at"), "unknown variant"),
        ("current_only", json!("yes"), "invalid type"),
    ] {
        server.staff.forget();
        let reply = server.call(TOOL, json!({ argument: value.clone() })).await;
        assert!(
            reply.error().starts_with("INVALID_REQUEST: ") && reply.text.contains(problem),
            "{argument}={value}: {}",
            reply.text
        );
        assert!(server.staff.seen().is_empty(), "{argument}={value}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn superseded_versions_are_never_current_so_asking_for_them_lists_every_version() {
    let server = server().await;
    // With the default, only current versions, "which offers were replaced" would always
    // answer "none".
    let answer = server
        .call(TOOL, json!({ "status": ["Superseded"], "batch": "all" }))
        .await
        .json();
    let params = server.staff.params_of("offer.list");
    assert!(params.get("currentOnly").is_none(), "{params}");
    assert_eq!(params["status"], json!(["Superseded"]));
    assert_eq!(
        answer["filters"],
        json!({ "status": ["Superseded"], "current_only": false, "sort_by": "newest" })
    );

    // Beside another status too.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({ "status": ["Accepted", "Superseded"], "batch": "all" }),
        )
        .await
        .json();
    assert!(
        server
            .staff
            .params_of("offer.list")
            .get("currentOnly")
            .is_none()
    );
    assert_eq!(answer["filters"]["current_only"], false);

    // What the caller says outright is what is asked for, and the answer says what that was.
    server.staff.forget();
    server.staff.answer(
        "offer.list",
        Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {}, "all": 0 } })),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "status": ["Superseded"], "current_only": true, "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(server.staff.params_of("offer.list")["currentOnly"], true);
    assert_eq!(answer["filters"]["current_only"], true);
    assert_eq!(answer["offers"], json!([]));
    assert_eq!(answer["hint"], ONLY_CURRENT);

    // Every version was asked for and nothing matched: there is nothing more to point at.
    let answer = server
        .call(TOOL, json!({ "current_only": false, "batch": "all" }))
        .await
        .json();
    assert_eq!(answer["offers"], json!([]));
    assert!(answer.get("hint").is_none(), "{answer}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let one_person = |name: &str| {
        format!(
            "INVALID_REQUEST: With application_id the tool returns every version of that one \
             person's offer, so it takes no filter, order or page: leave out {name}. To filter \
             the list of offers, leave out application_id."
        )
    };
    let cases: Vec<(Value, String)> = vec![
        (
            json!({ "page_size": 51 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.".to_owned(),
        ),
        (
            json!({ "page_size": 0 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.".to_owned(),
        ),
        (
            json!({ "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.".to_owned(),
        ),
        (
            json!({ "search": "x".repeat(121) }),
            "INVALID_REQUEST: search can be at most 120 characters long; this one has 121. Use \
             a shorter text, for example one name or one word."
                .to_owned(),
        ),
        (
            json!({ "search": "asha\tverma" }),
            "INVALID_REQUEST: search must be plain text on one line, without tabs, line breaks \
             or other control characters."
                .to_owned(),
        ),
        (
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word."
                .to_owned(),
        ),
        (
            json!({ "application_id": "INT-0b1e2f3a-4567-4901-a345-678901234567" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an intern id. People are looked up by application_id \
             here: it starts with \"OL-\" and is in every row that names a person."
                .to_owned(),
        ),
        (
            json!({ "application_id": "TEAM-11111111-2222-4333-8444-000000000001" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like a team id: pass it as team_id."
                .to_owned(),
        ),
        (
            json!({ "application_id": "Asha Verma" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools."
                .to_owned(),
        ),
        (
            json!({ "sections": ["notes"] }),
            "INVALID_REQUEST: sections belongs to the view of one person's offer: give \
             application_id with it (it starts with \"OL-\"; find it with search_applications)."
                .to_owned(),
        ),
        (
            json!({ "sections": ["versions"], "status": ["Open"] }),
            "INVALID_REQUEST: sections belongs to the view of one person's offer: give \
             application_id with it (it starts with \"OL-\"; find it with search_applications)."
                .to_owned(),
        ),
        (
            json!({ "application_id": ID, "search": "asha" }),
            one_person("search"),
        ),
        (
            json!({ "application_id": ID, "status": ["Open"] }),
            one_person("status"),
        ),
        (
            json!({ "application_id": ID, "type": "formal" }),
            one_person("type"),
        ),
        (
            json!({ "application_id": ID, "agreement": "confirmation-due" }),
            one_person("agreement"),
        ),
        (
            json!({ "application_id": ID, "current_only": false }),
            one_person("current_only"),
        ),
        (
            json!({ "application_id": ID, "schedule": "full_time" }),
            one_person("schedule"),
        ),
        (
            json!({ "application_id": ID, "batch": "Batch 1" }),
            one_person("batch"),
        ),
        (
            json!({ "application_id": ID, "sort_by": "name" }),
            one_person("sort_by"),
        ),
        (
            json!({ "application_id": ID, "page": 2 }),
            one_person("page"),
        ),
        (
            json!({ "application_id": ID, "page_size": 10 }),
            one_person("page_size"),
        ),
        (
            json!({ "application_id": ID, "page_size": 10, "batch": "all" }),
            one_person("batch"),
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not have cannot be asked of it.
    for (arguments, problem) in [
        (json!({ "query": "asha" }), "unknown field `query`"),
        (json!({ "sort_dir": "asc" }), "unknown field `sort_dir`"),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (
            json!({ "email": "asha.verma@example.com" }),
            "unknown field `email`",
        ),
        (
            json!({ "application_id": ID, "sections": ["offer"] }),
            "unknown variant `offer`",
        ),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "search": 7 }), "invalid type"),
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

    // An empty list of statuses, an empty list of sections and an id of blanks were not given.
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": " ", "status": [], "sections": [], "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(answer["offers"], rows());
}

// ---------------------------------------------------------------------------------------------
// The batch rule
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_search_without_a_batch_looks_in_every_batch() {
    let server = server().await;
    let answer = server.call(TOOL, json!({ "search": "asha" })).await.json();
    let params = server.staff.params_of("offer.list");
    assert!(params.get("batch").is_none(), "{params}");
    assert_eq!(params["search"], "asha");
    assert_eq!(
        server.staff.reads().len(),
        1,
        "no need to ask which batch is current"
    );
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "all",
            "batch_was_default": false,
            "batch_basis": "intern's batch, or the application's before they joined",
            "schedule": "all",
            "test_mode": false
        })
    );

    // The application id is searched as well, which is how the list shows one person's
    // versions with the status the portal works out for each.
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "search": ID, "current_only": false }))
        .await
        .json();
    assert_eq!(
        server.staff.params_of("offer.list"),
        json!({ "page": 1, "pageSize": 25, "search": ID, "sort": "newest" })
    );
    assert_eq!(answer["filters"]["search"], ID);

    // With a batch named, only that batch is read, search or not.
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "search": "asha", "batch": "Batch 1" }))
        .await
        .json();
    assert_eq!(server.staff.params_of("offer.list")["batch"], "Batch 1");
    assert_eq!(answer["scope"]["batch"], "Batch 1");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    server.staff.answer(
        "offer.list",
        Answer::data(json!({
            "items": [],
            "total": 0,
            "counts": { "statuses": {}, "types": {}, "schedules": {}, "agreements": {}, "all": 0 }
        })),
    );
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["offers"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(
        answer["counts"],
        json!({
            "statuses": [],
            "types": [],
            "schedules": [],
            "agreements": [],
            "all": 0,
            "how_counted": HOW_COUNTED
        })
    );
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 2",
            "batch_was_default": true,
            "batch_basis": "intern's batch, or the application's before they joined",
            "schedule": "all",
            "test_mode": false,
            "other_batches": [
                { "name": "Batch 1", "applicants": 240, "interns": 12 },
                { "name": "Winter cohort", "applicants": 0, "interns": 4 }
            ],
            "batch_hint": "Nothing matched in Batch 2, the current batch, which was used \
                           because no batch was given. To look elsewhere, pass batch with one \
                           of the names in other_batches, or batch \"all\" for every batch."
        })
    );
    assert_eq!(answer["hint"], ONLY_CURRENT);

    // A batch nobody has: said as such.
    let answer = server
        .call(TOOL, json!({ "batch": "Batch 9" }))
        .await
        .json();
    assert_eq!(
        answer["scope"]["batch_hint"],
        "There is no batch named \"Batch 9\". To look elsewhere, pass batch with one of the \
         names in other_batches, or batch \"all\" for every batch."
    );
    assert_eq!(
        answer["scope"]["other_batches"].as_array().unwrap().len(),
        3
    );

    // Every batch was asked for and nothing matched: there is nowhere else to look.
    let everywhere = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn someone_who_is_no_admin_is_told_so_and_nothing_is_read() {
    for who in ["whoami_reviewer", "whoami_mentor"] {
        // A server each: who a key is stays known for half a minute.
        let server = server().await;
        server.staff.answer(WHOAMI, Answer::fixture(who));

        let reply = server
            .call(TOOL, json!({ "search": "asha", "status": ["Open"] }))
            .await;
        assert_eq!(
            reply.json(),
            json!({
                "offers": { "available": false, "reason": ADMIN_ONLY },
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{who}"
        );
        // One person's versions, with and without the notes: the same.
        let reply = server
            .call(
                TOOL,
                json!({ "application_id": ID, "sections": ["versions", "notes"] }),
            )
            .await;
        assert_eq!(
            reply.json(),
            json!({
                "applicant": { "application_id": ID },
                "versions": { "available": false, "reason": ADMIN_ONLY },
                "notes": { "available": false, "reason": ADMIN_ONLY },
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{who}"
        );
        assert!(server.staff.reads().is_empty(), "{who}");

        // `whoami` says the same about the tool.
        let answer = server.call("whoami", json!({})).await.json();
        let tool = answer["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["tool"] == TOOL)
            .unwrap();
        assert_eq!(
            *tool,
            json!({ "tool": TOOL, "availability": "unavailable", "reason": ADMIN_ONLY }),
            "{who}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_answers_marked_as_test_data() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let listed = server.call(TOOL, json!({})).await.json();
    assert_eq!(listed["scope"]["test_mode"], true);
    assert_eq!(listed["scope"]["batch"], "Batch 2");
    assert_eq!(listed["offers"], rows());
    // The key decides: no argument and no param says "test mode".
    let params = server.staff.params_of("offer.list");
    assert!(params.get("testMode").is_none(), "{params}");

    let one = server
        .call(TOOL, json!({ "application_id": ID }))
        .await
        .json();
    assert_eq!(one["scope"], json!({ "test_mode": true }));
    assert_eq!(one["versions"], versions());

    // An application that is not a test account is refused by the staff API, and the answer
    // says so in the place of what was asked for.
    let not_test = "A Test-mode key opens test accounts and their records only. Check the id, \
        or use a regular key for real records.";
    server.staff.answer(
        "offer.versions",
        Answer::refusal(403, "TEST_SCOPE", not_test),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["versions", "notes"] }),
        )
        .await;
    let refused = json!({ "available": false, "reason": format!("TEST_SCOPE: {not_test}") });
    assert_eq!(
        reply.json(),
        json!({
            "applicant": { "application_id": ID },
            "versions": refused,
            "notes": refused,
            "scope": { "test_mode": true },
            "truncated": false
        })
    );

    let who = server.call("whoami", json!({})).await.json();
    let tool = who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(*tool, json!({ "tool": TOOL, "availability": "available" }));
}

// ---------------------------------------------------------------------------------------------
// When the staff API refuses or answers something else
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_of_the_list_is_passed_on_in_the_staff_apis_words() {
    let server = server().await;
    for (answer, expected) in [
        (
            Answer::refusal(403, "FORBIDDEN", "Only an admin can view all offers."),
            "FORBIDDEN: Only an admin can view all offers.",
        ),
        (
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The result is too large. Narrow by batch or schedule, or ask for a smaller page.",
            ),
            "RESPONSE_TOO_LARGE: The result is too large. Narrow by batch or schedule, or ask \
             for a smaller page. Ask for a smaller page_size. Narrow the list with status, \
             type, agreement, schedule, batch or search.",
        ),
        (
            Answer::refusal(
                400,
                "INVALID_REQUEST",
                "\"status\" must be a list of at most 6 of: Open, Accepted, Declined, Expired, Withdrawn, Superseded.",
            ),
            "INVALID_REQUEST: \"status\" must be a list of at most 6 of: Open, Accepted, \
             Declined, Expired, Withdrawn, Superseded.",
        ),
        (
            Answer::refusal(
                503,
                "SERVICE_UNAVAILABLE",
                "The internship database is temporarily unavailable. Please retry.",
            ),
            "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry.",
        ),
    ] {
        server.staff.answer("offer.list", answer);
        let reply = server.call(TOOL, json!({ "batch": "all" })).await;
        assert_eq!(reply.error(), expected);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    for data in [
        json!({}),
        json!({ "total": 4 }),
        json!({ "items": [] }),
        json!({ "items": "none", "total": 0 }),
        json!({ "items": [], "total": "none" }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("offer.list", Answer::data(data.clone()));
        let reply = server.call(TOOL, json!({ "batch": "all" })).await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }

    // Without its counts the list still stands, and the counts are not passed off as zero.
    let mut list = fixture("offers__offer_list");
    list.as_object_mut().unwrap().remove("counts");
    server.staff.answer("offer.list", Answer::data(list));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["offers"], rows());
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    // One breakdown of the four: that one, and nothing made up for the others.
    let mut list = fixture("offers__offer_list");
    list["counts"] = json!({ "statuses": { "Open": 3 }, "types": "many" });
    server.staff.answer("offer.list", Answer::data(list));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [{ "name": "Open", "count": 3 }], "how_counted": HOW_COUNTED })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("offers__offer_list");
    list["items"][0]["stipend"] = json!("15,000");
    list["items"][0]["current"] = json!("yes");
    list["items"][0]["policy"] = json!("2026-11");
    list["items"][0]["expiresOn"] = json!(20261230);
    list["items"][1]["policyAcceptance"] = json!(["2026-12-21"]);
    list["items"][1]["email"] = json!({ "address": "rohan.mehta@example.com" });
    list["items"][2]["version"] = json!("two");
    list["items"][3] = json!("not a row");
    list["counts"]["statuses"] = json!({ "Open": 3, "Accepted": "three" });
    server.staff.answer("offer.list", Answer::data(list));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let listed = answer["offers"].as_array().unwrap();
    assert_eq!(listed.len(), 7, "what is not a row is not a row");
    for missing in [
        "stipend",
        "current",
        "policy_version",
        "original_expires_at",
    ] {
        assert!(listed[0].get(missing).is_none(), "{missing}: {}", listed[0]);
    }
    assert_eq!(listed[0]["status"], "Open");
    assert!(
        listed[0].get("deadline_extended").is_none(),
        "a deadline that cannot be read is no deadline that has passed"
    );
    assert!(listed[1].get("policies_accepted_at").is_none() && listed[1].get("email").is_none());
    assert_eq!(listed[1]["name"], "Rohan Mehta");
    // A row that does not say which version it is cannot claim any receipt as its own.
    assert!(listed[2].get("version").is_none());
    assert!(listed[2].get("policies_accepted_at").is_none());
    assert_eq!(listed[2]["agreement"], "confirmation-due");
    assert_eq!(listed[3], rows()[4]);
    assert_eq!(
        answer["counts"]["statuses"],
        json!([{ "name": "Open", "count": 3 }])
    );
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// One person's offer
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_an_application_id_it_returns_every_version_of_that_persons_offer() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;

    assert_eq!(
        reply.json(),
        json!({
            "applicant": applicant(),
            "versions": versions(),
            "versions_note": SENT_NOTE,
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    // What staff wrote on the versions is in the fixture, and not in an answer that did not
    // ask for it.
    assert_nothing_private(&reply);

    // Who the key is, then one read of the person's versions, without `include`.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [json!({ "method": "offer.versions", "params": { "applicationId": ID } })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_staff_wrote_on_the_versions_comes_only_when_it_is_asked_for() {
    let server = server().await;
    let plain = json!({ "method": "offer.versions", "params": { "applicationId": ID } });
    let with_notes = json!({
        "method": "offer.versions",
        "params": { "applicationId": ID },
        "include": ["notes"]
    });

    // Both parts: two reads in one batch, the notes in a read of their own.
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["notes", "versions", "notes"] }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "applicant": applicant(),
            "versions": versions(),
            "versions_note": SENT_NOTE,
            "notes": notes(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2, "who the key is, and one batch");
    assert_eq!(seen[1].calls(), [plain, with_notes.clone()]);

    // The notes alone: one read, and who it is comes from that read.
    server.staff.forget();
    let reply = server
        .call(TOOL, json!({ "application_id": ID, "sections": ["notes"] }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "applicant": applicant(),
            "notes": notes(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_eq!(server.staff.reads(), std::slice::from_ref(&with_notes));

    // A version nobody wrote anything on is not listed among the notes; an offer without any
    // text has an empty list.
    let mut docs = fixture("offers__offer_versions");
    for doc in docs.as_array_mut().unwrap() {
        doc["message"] = json!("   ");
        doc["reason"] = json!("");
        doc.as_object_mut().unwrap().remove("agreementNote");
    }
    server.staff.answer("offer.versions", Answer::data(docs));
    let answer = server
        .call(TOOL, json!({ "application_id": ID, "sections": ["notes"] }))
        .await
        .json();
    assert_eq!(answer["notes"], json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_application_nobody_has_is_not_found_and_one_without_an_offer_says_what_that_means() {
    let server = server().await;
    server.staff.answer(
        "offer.versions",
        Answer::refusal(404, "NOT_FOUND", "Application not found."),
    );
    for arguments in [
        json!({ "application_id": ID }),
        json!({ "application_id": ID, "sections": ["notes"] }),
        json!({ "application_id": ID, "sections": ["versions", "notes"] }),
    ] {
        let reply = server.call(TOOL, arguments).await;
        assert_eq!(
            reply.error(),
            "NOT_FOUND: Application not found. Check the id, or look the person up with \
             search_applications."
        );
    }

    // An application without a stored version: an empty list, and what it does not prove.
    server
        .staff
        .answer("offer.versions", Answer::data(json!([])));
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["versions", "notes"] }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "applicant": { "application_id": ID },
            "versions": [],
            "versions_note": NO_VERSIONS_NOTE,
            "notes": [],
            "scope": { "test_mode": false },
            "truncated": false
        })
    );

    // Every version decided: nothing reads Sent, so nothing has to be explained.
    let mut docs = fixture("offers__offer_versions");
    docs[0]["decision"] = json!("Withdrawn");
    docs[2]["decision"] = json!("Superseded");
    server.staff.answer("offer.versions", Answer::data(docs));
    let answer = server
        .call(TOOL, json!({ "application_id": ID }))
        .await
        .json();
    let statuses: Vec<&str> = answer["versions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|version| version["status"].as_str().unwrap())
        .collect();
    assert_eq!(statuses, ["Withdrawn", "Accepted", "Superseded"]);
    assert!(answer.get("versions_note").is_none(), "{answer}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_part_whose_read_failed_says_so_and_the_other_part_stands() {
    let server = server().await;
    let both = json!({ "application_id": ID, "sections": ["versions", "notes"] });
    // The staff API allows a key 20 reads with notes in 10 minutes. The versions do not cost
    // any of them, and still arrive when that budget is used up.
    let used_up = "This key has asked for contact details or notes 20 times in 10 minutes, \
        which is the limit. Wait a few minutes, then ask again.";
    server.staff.answer_in_turn(
        "offer.versions",
        [
            Answer::fixture("offers__offer_versions"),
            Answer::refusal(429, "RATE_LIMITED", used_up),
        ],
    );
    let reply = server.call(TOOL, both.clone()).await;
    let answer = reply.json();
    assert_eq!(answer["applicant"], applicant());
    assert_eq!(answer["versions"], versions());
    assert_eq!(
        answer["notes"],
        json!({ "available": false, "reason": format!("RATE_LIMITED: {used_up}") })
    );
    assert_nothing_private(&reply);

    // The other way round: who it is and what staff wrote still arrive.
    let unavailable = "The internship database is temporarily unavailable. Please retry.";
    server.staff.answer_in_turn(
        "offer.versions",
        [
            Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable),
            Answer::fixture("offers__offer_versions"),
        ],
    );
    let answer = server.call(TOOL, both.clone()).await.json();
    assert_eq!(answer["applicant"], applicant());
    assert_eq!(
        answer["versions"],
        json!({ "available": false, "reason": format!("SERVICE_UNAVAILABLE: {unavailable}") })
    );
    assert_eq!(answer["notes"], notes());
    assert!(answer.get("versions_note").is_none());

    // Something that is not a list of versions is not "no versions".
    for data in [
        json!({}),
        json!(null),
        json!("none"),
        json!({ "items": [] }),
    ] {
        server
            .staff
            .answer("offer.versions", Answer::data(data.clone()));
        let answer = server.call(TOOL, both.clone()).await.json();
        let unreadable = json!({ "available": false, "reason": UNREADABLE });
        assert_eq!(
            answer,
            json!({
                "applicant": { "application_id": ID },
                "versions": unreadable,
                "notes": unreadable,
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{data}"
        );
    }

    // The request refused as a whole: the staff API's sentence, and no part of an answer.
    server.staff.answer(
        "/batch",
        Answer::refusal(
            429,
            "RATE_LIMITED",
            "This key has used its 300 reads for this minute. Wait a minute, then retry.",
        ),
    );
    let reply = server.call(TOOL, both).await;
    assert_eq!(
        reply.error(),
        "RATE_LIMITED: This key has used its 300 reads for this minute. Wait a minute, then \
         retry."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn more_versions_than_an_answer_shows_are_counted_and_long_texts_are_cut() {
    let server = server().await;
    let template = fixture("offers__offer_versions")[1].clone();
    // 23 versions, newest first, each with a long reason of the person's and long notes.
    let docs: Vec<Value> = (0..23)
        .map(|number| {
            let mut doc = template.clone();
            doc["version"] = json!(23 - number);
            doc["decisionReason"] = json!("कारण ".repeat(400));
            doc["message"] = json!("संदेश ".repeat(400));
            doc["reason"] = json!("बदलाव ".repeat(400));
            doc["agreementNote"] = json!("सहमति ".repeat(400));
            doc
        })
        .collect();
    server
        .staff
        .answer("offer.versions", Answer::data(json!(docs)));

    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["versions", "notes"] }),
        )
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let shown = answer["versions"].as_array().unwrap();
    assert_eq!(shown.len(), 20);
    assert_eq!(shown[0]["version"], 23);
    assert_eq!(shown[19]["version"], 4);
    assert_eq!(answer["earlier_versions"], 3);
    assert_eq!(answer["notes"].as_array().unwrap().len(), 20);
    // Each text is cut, between two characters, to its own length or shorter.
    let reason = shown[0]["decision_reason"].as_str().unwrap();
    assert!(
        reason.ends_with(olentra_admin_mcp::shape::CUT_MARKER) && reason.chars().count() <= 310,
        "{reason}"
    );
    for field in ["message", "reason", "agreement_note"] {
        let text = answer["notes"][0][field].as_str().unwrap();
        assert!(
            text.ends_with(olentra_admin_mcp::shape::CUT_MARKER) && text.chars().count() <= 310,
            "{field}: {text}"
        );
    }
    // 80 texts of 300 characters in a script of three bytes each do not fit one answer, so the
    // longest are cut further and the answer says so.
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        "Long texts in this answer were shortened to fit one reply. Ask for the versions \
         without the notes."
    );
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    // Fifty accepted offers with every field a row can have.
    let ordinary: Vec<Value> = (0..50).map(|number| offer(number, "Accepted")).collect();
    server.staff.answer("offer.list", page_of(ordinary, 50));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["offers"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    // The largest page there is, well within the cap; and half of it, the default page, under
    // the size an answer aims for.
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::HARD_CAP_BYTES * 3 / 4,
        "{} bytes for 50 rows",
        reply.text.len()
    );
    assert!(
        reply.text.len() / 2 < olentra_admin_mcp::shape::TARGET_BYTES * 3 / 4,
        "{} bytes for 50 rows",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // Every name as long as its field allows, in a script of three bytes a character.
    let long: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = offer(number, "Accepted");
            row["name"] = json!("नाम ".repeat(100));
            row["program"] = json!("भूमिका ".repeat(60));
            row["batch"] = json!("बैच ".repeat(100));
            row["durationLabel"] = json!("अवधि ".repeat(40));
            row
        })
        .collect();
    server.staff.answer("offer.list", page_of(long, 50));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["offers"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Narrow the list with \
             status, type, agreement, schedule, batch or search."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole, and each text was cut between characters.
    let name = answer["offers"][0]["name"].as_str().unwrap();
    assert!(
        name.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{name}"
    );
    assert_eq!(
        answer["offers"][kept - 1]["application_id"],
        format!("OL-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_eq!(
        answer["offers"][kept - 1]["policies_accepted_at"],
        "2026-12-21T09:30:00.000Z"
    );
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

    assert_eq!(tool["title"], "Internship offers and where each stands");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Offers page: "));
    for said in [
        "Returns one row per offer version",
        "application_id",
        "duration, stipend,",
        "original_expires_at (extensions: see list_followups)",
        "whether the policies were confirmed",
        "who has an open offer",
        "agreement confirmation-due",
        "Without status it lists every status",
        "by default only the current version of each offer",
        "Without batch it lists the current batch, or every batch with search",
        "With application_id (find it with search_applications) it returns every version of \
         that one person's offer",
        "never returns the typed name, IP address or browser of an acceptance",
        "Admins only",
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
            "agreement",
            "application_id",
            "batch",
            "current_only",
            "page",
            "page_size",
            "schedule",
            "search",
            "sections",
            "sort_by",
            "status",
            "type"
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
    // The one argument that is a list of statuses, and every status the portal has.
    assert_eq!(
        without_description("status"),
        json!({
            "type": "array",
            "items": {
                "type": "string",
                "enum": ["Open", "Accepted", "Declined", "Expired", "Withdrawn", "Superseded"]
            }
        })
    );
    assert_eq!(
        without_description("type"),
        json!({ "type": "string", "enum": ["formal", "instant", "direct"] })
    );
    assert_eq!(
        without_description("agreement"),
        json!({ "type": "string", "enum": ["confirmation-due", "revision-pending"] })
    );
    assert_eq!(
        without_description("schedule"),
        json!({ "type": "string", "enum": ["full_time", "part_time"] })
    );
    assert_eq!(
        without_description("sort_by"),
        json!({ "type": "string", "enum": ["newest", "oldest", "name", "start"] })
    );
    assert_eq!(
        without_description("sections"),
        json!({ "type": "array", "items": { "type": "string", "enum": ["versions", "notes"] } })
    );
    assert_eq!(
        without_description("current_only"),
        json!({ "type": "boolean" })
    );
    assert_eq!(
        without_description("page_size"),
        json!({ "type": "integer", "minimum": 1, "maximum": 50 })
    );
    assert_eq!(
        without_description("page"),
        json!({ "type": "integer", "minimum": 1, "maximum": 100000 })
    );
    for text in ["search", "batch", "application_id"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // What a choice means is said where it is made.
    let said_in = |name: &str, said: &[&str]| {
        let text = properties[name]["description"].as_str().unwrap();
        for said in said {
            assert!(text.contains(said), "{name}: {said}: {text}");
        }
    };
    said_in(
        "status",
        &[
            "as a list, for example [\"Declined\", \"Expired\"]",
            "Open: waiting for the person's answer",
            "For \"sent and not answered\" pass [\"Open\", \"Expired\"]",
            "who already accepted an earlier version",
        ],
    );
    said_in(
        "current_only",
        &[
            "one row is one person",
            "Left out: true, or false when status names Superseded",
        ],
    );
    said_in(
        "batch",
        &[
            "their intern record's batch once they have joined, otherwise their application's",
            "every batch when search is given",
        ],
    );
    said_in(
        "application_id",
        &[
            "search_applications",
            "takes no other argument but sections",
            "or Sent when no decision is on record",
        ],
    );
    said_in(
        "sections",
        &[
            "Only with application_id",
            "Left out or empty: versions",
            "notes: what staff wrote on each version",
            "Notes are private",
            "about 20 times in 10 minutes",
        ],
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let list = fixture("offers__offer_list").to_string();
    let docs = fixture("offers__offer_versions").to_string();
    let all = format!("{list}\n{docs}").to_lowercase();
    for hidden in NEVER_IN_AN_ANSWER {
        if hidden == "user_agent" {
            continue; // how an answer would spell a field of the fixture; checked below
        }
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in a fixture, so its absence from an answer proves nothing"
        );
    }
    // The receipt of an acceptance holds who typed what from where, in both fixtures.
    for (name, text) in [("the list", &list), ("the versions", &docs)] {
        for field in [
            "\"typedName\"",
            "\"ip\"",
            "\"userAgent\"",
            "\"actorId\"",
            "\"digest\"",
        ] {
            assert!(text.contains(field), "{name} has no {field}");
        }
        assert!(text.contains("CANARY-typedName") && text.contains("CANARY-userAgent"));
        assert!(text.contains("98765"), "{name} hides no phone number");
        assert!(text.contains("zoom.us/j/"), "{name} hides no meeting link");
        assert!(
            text.contains("join.slack.com/t/"),
            "{name} hides no invite link"
        );
    }
    // What staff wrote is in the versions, so that leaving it out by default is a real test.
    for private in ONLY_ON_REQUEST {
        assert!(docs.contains(private), "{private}");
    }
    for field in ["\"message\"", "\"reason\"", "\"agreementNote\""] {
        assert!(docs.contains(field), "{field}");
    }
}
