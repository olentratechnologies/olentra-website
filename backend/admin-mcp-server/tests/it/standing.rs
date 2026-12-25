//! `get_warnings_and_standing`.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "get_warnings_and_standing";
const ID: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";

/// A server whose stand-in knows the batches, the overview of one batch, its active interns and
/// one intern's history. The fixtures hold everything the handlers send, also what the staff API
/// takes out before it answers: the tool must not pass any of it on, whatever it is sent.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server.staff.answer(
        "warnings.overview",
        Answer::fixture("standing__warnings_overview"),
    );
    server
        .staff
        .answer("intern.list", Answer::fixture("standing__intern_list"));
    server.staff.answer(
        "warnings.history",
        Answer::fixture("standing__warnings_history"),
    );
    server
}

/// Answers the next two reads of one intern's history as the staff API does: the first without
/// what staff wrote, the second (asked with `include`) with it.
fn with_notes(server: &TestServer) {
    server.staff.answer_in_turn(
        "warnings.history",
        [
            Answer::fixture("standing__warnings_history"),
            Answer::fixture("standing__warnings_history_notes"),
        ],
    );
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (the ids of intern records, warnings, tasks, projects and daily updates carry
/// one too), and the Zoom link, the Slack invite and the phone number in the texts that are.
const NEVER_IN_AN_ANSWER: [&str; 15] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack",
    "98765",
    "INT-",
    "ACC-",
    "WRN-",
    "TSK-",
    "PRJ-",
    "WLG-",
    "github",
    "linkedin",
    "video.example.com",
    "files.example.com",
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

/// The reads of each request after the one for who the key is: its path, and each read as
/// `method` or `method+include`.
fn requests(server: &TestServer) -> Vec<(String, Vec<String>)> {
    server
        .staff
        .seen()
        .iter()
        .filter(|request| request.path != "/staff/v1/whoami")
        .map(|request| {
            let reads = request
                .calls()
                .iter()
                .map(|call| {
                    let method = call["method"].as_str().unwrap().to_owned();
                    match call.get("include") {
                        Some(include) => {
                            let what: Vec<&str> = include
                                .as_array()
                                .unwrap()
                                .iter()
                                .map(|item| item.as_str().unwrap())
                                .collect();
                            format!("{method}+{}", what.join(","))
                        }
                        None => method,
                    }
                })
                .collect();
            (request.path.clone(), reads)
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// What the fixtures look like in an answer
// ---------------------------------------------------------------------------------------------

/// The three interns who have lapsed, the highest level first.
fn about_to_be_warned() -> Value {
    json!([
        {
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "schedule": "full_time",
            "mentor": "Ishaan Rao (desk [phone removed])",
            "standing_level": 3,
            "next_step": "Pause recommended",
            "pause_recommended_at": "2026-12-22T04:30:10.000Z"
        },
        {
            "application_id": "OL-3e4f5061-7890-4234-9678-901234567890",
            "name": "Kabir Das",
            "email": "kabir.das@example.com",
            "role": "Software Engineer Intern (standup on [link removed])",
            "role_id": "software-engineer",
            "schedule": "full_time",
            "mentor": "Meera Nair",
            "standing_level": 1,
            "next_step": "Second warning"
        },
        {
            "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
            "name": "Zoya Khan",
            "email": "zoya.khan@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "schedule": "part_time",
            "mentor": "Meera Nair [link removed]",
            "standing_level": 0,
            "next_step": "First warning"
        }
    ])
}

/// The two paused interns, the second without a mentor.
fn paused() -> Value {
    json!([
        {
            "application_id": "OL-1c2d3e4f-5678-4012-b456-789012345678",
            "name": "Rohan Mehta",
            "email": "rohan.mehta@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "schedule": "part_time",
            "mentor": "Meera Nair",
            "paused_at": "2026-12-15T04:30:00.000Z"
        },
        {
            "application_id": "OL-4f506172-8901-4345-a789-012345678901",
            "name": "Dev Malhotra",
            "email": "dev.malhotra@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "schedule": "full_time",
            "paused_at": "2026-12-02T09:12:44.000Z"
        }
    ])
}

/// The four of the six active interns who have a warning: the highest level first, and among
/// equals in the order the staff API sorted them.
fn with_warnings() -> Value {
    json!([
        {
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "mentor": "Ishaan Rao (desk [phone removed])",
            "standing_level": 3,
            "pause_recommended_at": "2026-12-22T04:30:10.000Z",
            "last_warning_at": "2026-12-18T04:30:06.000Z"
        },
        {
            "application_id": "OL-5a617283-9012-4456-b890-123456789012",
            "name": "Nisha Rao",
            "email": "nisha.rao@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "batch": "Batch 1",
            "schedule": "part_time",
            "mentor": "Ishaan Rao",
            "standing_level": 2,
            "last_warning_at": "2026-12-16T04:30:05.000Z",
            "excused_until": "2026-12-31"
        },
        {
            "application_id": "OL-3e4f5061-7890-4234-9678-901234567890",
            "name": "Kabir Das",
            "email": "kabir.das@example.com",
            "role": "Software Engineer Intern (standup on [link removed])",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "mentor": "Meera Nair [link removed]",
            "standing_level": 1,
            "last_warning_at": "2026-12-09T04:30:04.000Z"
        },
        {
            "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
            "name": "Zoya Khan",
            "email": "zoya.khan@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "batch": "Batch 1",
            "schedule": "part_time",
            "standing_level": 1,
            "last_warning_at": "2026-12-23T04:30:03.000Z"
        }
    ])
}

fn counts() -> Value {
    json!({
        "active": 14,
        "good_standing": 9,
        "first_warning": 3,
        "second_warning": 1,
        "final_warning": 1,
        "on_leave": 1,
        "about_to_be_warned": 3,
        "pause_recommended": 1,
        "no_open_tasks": 2,
        "paused": 2
    })
}

fn policy() -> Value {
    json!({
        "mode": "on",
        "mode_means": "On: the daily check (10:00 India time on working days) warns interns who \
                       have lapsed.",
        "inactive_days": 2,
        "weekends_count": false,
        "overdue_grace_days": 1,
        "missed_meetings": 2,
        "auto_pause": false,
        "rules_on": [
            "Task not started",
            "No work reported",
            "Task overdue",
            "Weekly check-in missed",
            "Stand-up meetings missed"
        ],
        "next_check_at": "2026-12-28T04:30:00.000Z",
        "last_check": {
            "checked_on": "2026-12-25",
            "finished_at": "2026-12-25T04:30:09.000Z",
            "mode": "on",
            "interns_checked": 14,
            "lapsed": 3,
            "warned": 2,
            "paused": 0,
            "pause_recommended": 1,
            "failed": 0
        }
    })
}

const LAPSED_LIST: &str = "Active interns who have lapsed now: the next daily check would issue \
    what next_step says. Highest standing_level first.";
const WARNED_LIST: &str = "Active interns with at least one active warning (standing_level 1 to \
    3), the highest first.";
const PAUSED_LIST: &str = "Interns whose internship is paused, the most recently paused first.";

/// Who the answer about one intern is about.
fn intern() -> Value {
    json!({ "application_id": ID, "name": "Asha Verma", "email": "asha.verma@example.com" })
}

/// Two warnings, lapsed again: the next check would issue the final one, and says why.
fn standing() -> Value {
    json!({
        "status": "Active",
        "standing_level": 2,
        "standing_level_out_of": 3,
        "standing_label": "Second warning",
        "last_warning_at": "2026-12-18T04:30:06.000Z",
        "resumed_at": "2026-11-24T10:02:11.000Z",
        "next_check": {
            "state": "due",
            "summary": "Lapsed now. The next check would issue: Final warning.",
            "next_step": "Final warning",
            "reasons": [
                {
                    "rule": "overdue",
                    "label": "Task overdue",
                    "detail": "“Checkout page (notes at [link removed])” was due on 20 Dec and \
                               hasn't been submitted."
                },
                {
                    "rule": "noActivity",
                    "label": "No work reported",
                    "detail": "No task started, work submitted, daily update or check-in since \
                               19 Dec, while 3 tasks wait for you."
                }
            ],
            "open_tasks": 3
        },
        "policy": { "mode": "on", "inactive_days": 2, "auto_pause": true }
    })
}

/// The six entries, the newest first, each without what staff wrote into it.
fn history() -> Value {
    json!({
        "entries": [
            {
                "kind": "warning",
                "label": "Second warning",
                "warning_level": 2,
                "issued_at": "2026-12-18T04:30:06.000Z",
                "issued_by": "Automatic check",
                "source": "automatic",
                "status": "active",
                "rules": ["Task overdue", "Weekly check-in missed"],
                "acknowledged_at": "2026-12-18T07:15:40.000Z",
                "intern_reply": "Sorry, I was unwell. Call me on [phone removed] if you need me."
            },
            {
                "kind": "excuse",
                "label": "Leave recorded",
                "issued_at": "2026-12-01T06:00:00.000Z",
                "issued_by": "Meera Nair",
                "source": "manual",
                "status": "active",
                "leave_until": "2026-12-05"
            },
            {
                "kind": "warning",
                "label": "First warning",
                "warning_level": 1,
                "issued_at": "2026-11-26T05:45:00.000Z",
                "issued_by": "Ishaan Rao",
                "source": "manual",
                "status": "withdrawn",
                "rules": ["Warning from the internship team"],
                "withdrawn_at": "2026-11-28T08:00:00.000Z",
                "withdrawn_by": "Meera Nair"
            },
            {
                "kind": "resume",
                "label": "Internship resumed",
                "issued_at": "2026-11-24T10:02:11.000Z",
                "issued_by": "Meera Nair",
                "source": "manual",
                "status": "active"
            },
            {
                "kind": "pause",
                "label": "Internship paused",
                "issued_at": "2026-11-17T09:30:00.000Z",
                "issued_by": "Meera Nair",
                "source": "manual",
                "status": "active",
                "rules": ["Paused by the internship team"]
            },
            {
                "kind": "warning",
                "label": "First warning",
                "warning_level": 1,
                "issued_at": "2026-11-10T04:30:02.000Z",
                "issued_by": "Automatic check",
                "source": "automatic",
                "status": "cleared",
                "rules": ["No work reported"],
                "acknowledged_at": "2026-11-10T06:00:00.000Z"
            }
        ]
    })
}

/// What staff wrote into those entries. A note that is also the detail of its entry's one
/// reason (a warning or a pause by hand) is there once.
fn notes() -> Value {
    json!({
        "entries": [
            {
                "kind": "warning",
                "label": "Second warning",
                "issued_at": "2026-12-18T04:30:06.000Z",
                "reason_details": [
                    {
                        "rule": "overdue",
                        "label": "Task overdue",
                        "detail": "“Checkout page” was due on 16 Dec and hasn't been submitted."
                    },
                    {
                        "rule": "checkins",
                        "label": "Weekly check-in missed",
                        "detail": "No weekly check-in for the week of 7 Dec. Standup is at \
                                   [link removed]"
                    }
                ]
            },
            {
                "kind": "excuse",
                "label": "Leave recorded",
                "issued_at": "2026-12-01T06:00:00.000Z",
                "note": "Exams until the 5th."
            },
            {
                "kind": "warning",
                "label": "First warning",
                "issued_at": "2026-11-26T05:45:00.000Z",
                "note": "Missed two reviews without telling anyone.",
                "withdraw_reason": "Issued to the wrong intern, ring [phone removed] to confirm."
            },
            {
                "kind": "resume",
                "label": "Internship resumed",
                "issued_at": "2026-11-24T10:02:11.000Z",
                "note": "Back from sick leave, plan agreed. Rejoin with [link removed]"
            },
            {
                "kind": "pause",
                "label": "Internship paused",
                "issued_at": "2026-11-17T09:30:00.000Z",
                "note": "No reply for a week."
            },
            {
                "kind": "warning",
                "label": "First warning",
                "issued_at": "2026-11-10T04:30:02.000Z",
                "reason_details": [{
                    "rule": "noActivity",
                    "label": "No work reported",
                    "detail": "No task started, work submitted, daily update or check-in since \
                               3 Nov, while 2 tasks wait for you."
                }]
            }
        ]
    })
}

// ---------------------------------------------------------------------------------------------
// The lists
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_lists_who_is_about_to_be_warned_in_the_current_batch() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "about_to_be_warned": about_to_be_warned(),
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "filters": { "list": "about_to_be_warned", "list_holds": LAPSED_LIST, "complete": true },
            "counts": counts(),
            "policy": policy(),
            "standing_level_out_of": 3,
            "scope": {
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "intern's batch",
                "schedule": "all",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, which batch is current, then the overview of that batch.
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
            json!({ "method": "warnings.overview", "params": { "batch": "Batch 2" } }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    let older = server.call(TOOL, json!({ "batch": "Batch 1" })).await;
    let newer = server
        .call_modern(TOOL, json!({ "batch": "Batch 1" }))
        .await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["about_to_be_warned"], about_to_be_warned());

    let older = server.call(TOOL, json!({ "application_id": ID })).await;
    let newer = server
        .call_modern(TOOL, json!({ "application_id": ID }))
        .await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["standing"], standing());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_paused_list_comes_from_the_same_overview() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "list": "paused", "batch": "Batch 1" }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "paused": paused(),
            "page": { "page": 1, "page_size": 25, "total": 2, "has_more": false },
            "filters": { "list": "paused", "list_holds": PAUSED_LIST },
            "counts": counts(),
            "policy": policy(),
            "standing_level_out_of": 3,
            "scope": {
                "batch": "Batch 1",
                "batch_was_default": false,
                "batch_basis": "intern's batch",
                "schedule": "all",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    // With a batch named, nobody had to ask which one is current: one read.
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "warnings.overview", "params": { "batch": "Batch 1" } })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn everyone_with_a_warning_is_found_among_the_scopes_active_interns() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "list": "with_warnings", "batch": "Batch 1", "schedule": "full_time" }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "with_warnings": with_warnings(),
            "page": { "page": 1, "page_size": 25, "total": 4, "has_more": false },
            "filters": {
                "list": "with_warnings",
                "list_holds": WARNED_LIST,
                "complete": true,
                "interns_checked": 6
            },
            "counts": counts(),
            "policy": policy(),
            "standing_level_out_of": 3,
            "scope": {
                "batch": "Batch 1",
                "batch_was_default": false,
                "batch_basis": "intern's batch",
                "schedule": "full_time",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // The overview names nobody for having a warning. The scope's active interns are read, 100
    // at a time and by name, beside it in one batch, and looked at here.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2, "who the key is, and one batch");
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({
                "method": "warnings.overview",
                "params": { "batch": "Batch 1", "schedule": "full_time" }
            }),
            json!({
                "method": "intern.list",
                "params": {
                    "status": "Active",
                    "batch": "Batch 1",
                    "schedule": "full_time",
                    "sortField": "name",
                    "sortDirection": "asc",
                    "page": 1,
                    "pageSize": 100
                }
            }),
        ]
    );
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_argument_of_a_list_becomes_the_param_the_staff_api_reads() {
    let server = server().await;
    let cases: Vec<(Value, Value)> = vec![
        (
            json!({ "batch": " Batch 1 " }),
            json!({ "batch": "Batch 1" }),
        ),
        (json!({ "batch": "all" }), json!({})),
        (json!({ "batch": "ALL" }), json!({})),
        (
            json!({ "batch": "all", "schedule": "full_time" }),
            json!({ "schedule": "full_time" }),
        ),
        (
            json!({ "batch": "Winter cohort", "schedule": "part_time", "list": "paused" }),
            json!({ "batch": "Winter cohort", "schedule": "part_time" }),
        ),
        (
            json!({ "batch": "all", "list": "about_to_be_warned", "page": 2, "page_size": 1 }),
            json!({}),
        ),
    ];
    for (arguments, params) in cases {
        server.staff.forget();
        let reply = server.call(TOOL, arguments.clone()).await;
        assert!(!reply.is_error, "{arguments}: {}", reply.text);
        assert_eq!(
            server.staff.params_of("warnings.overview"),
            params,
            "{arguments}"
        );
        // The key decides between real and test data: nothing says "test mode".
        assert!(!reply.text.contains("testMode"));
    }

    // A value outside a list is refused by its schema, before the tool runs.
    server.staff.forget();
    for (argument, value) in [
        ("list", json!("Paused")),
        ("list", json!("due")),
        ("list", json!("no_open_tasks")),
        ("schedule", json!("Full-time")),
        ("sections", json!(["worklogs"])),
        ("sections", json!("notes")),
    ] {
        let reply = server.call(TOOL, json!({ argument: value.clone() })).await;
        assert!(
            reply.error().starts_with("INVALID_REQUEST: "),
            "{argument}={value}: {}",
            reply.text
        );
    }
    assert!(server.staff.seen().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_list_is_paged_here_and_the_page_block_says_what_there_is() {
    let server = server().await;
    let second = server
        .call(TOOL, json!({ "batch": "all", "page": 2, "page_size": 2 }))
        .await
        .json();
    assert_eq!(
        second["about_to_be_warned"],
        json!([about_to_be_warned()[2]])
    );
    assert_eq!(
        second["page"],
        json!({ "page": 2, "page_size": 2, "total": 3, "has_more": false })
    );
    let first = server
        .call(TOOL, json!({ "batch": "all", "page_size": 2 }))
        .await
        .json();
    assert_eq!(
        first["about_to_be_warned"],
        json!([about_to_be_warned()[0], about_to_be_warned()[1]])
    );
    assert_eq!(
        first["page"],
        json!({ "page": 1, "page_size": 2, "total": 3, "has_more": true })
    );
    // A page past the end is empty, and the total says that there is something before it.
    let past = server
        .call(TOOL, json!({ "batch": "all", "page": 9 }))
        .await
        .json();
    assert_eq!(past["about_to_be_warned"], json!([]));
    assert_eq!(past["page"]["total"], 3);
    assert!(past["scope"].get("other_batches").is_none());

    let paused_page = server
        .call(
            TOOL,
            json!({ "batch": "all", "list": "paused", "page": 2, "page_size": 1 }),
        )
        .await
        .json();
    assert_eq!(paused_page["paused"], json!([paused()[1]]));
    let warned_page = server
        .call(
            TOOL,
            json!({ "batch": "all", "list": "with_warnings", "page": 2, "page_size": 3 }),
        )
        .await
        .json();
    assert_eq!(warned_page["with_warnings"], json!([with_warnings()[3]]));
    assert_eq!(
        warned_page["page"],
        json!({ "page": 2, "page_size": 3, "total": 4, "has_more": false })
    );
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
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "batch": "Batch\n1" }),
            "INVALID_REQUEST: batch must be plain text on one line, without tabs, line breaks or \
             other control characters.",
        ),
        // The parts of one intern's answer cannot be asked of a list,
        (
            json!({ "sections": ["notes"] }),
            "INVALID_REQUEST: sections chooses the parts of the answer about one intern, so it \
             needs application_id as well. Leave it out for a list.",
        ),
        (
            json!({ "sections": ["history"], "list": "paused" }),
            "INVALID_REQUEST: sections chooses the parts of the answer about one intern, so it \
             needs application_id as well. Leave it out for a list.",
        ),
        // and what narrows a list cannot be asked of one intern.
        (
            json!({ "application_id": ID, "list": "paused" }),
            "INVALID_REQUEST: With application_id the answer is about one intern, so list does \
             not apply. Leave out list, batch, schedule, page and page_size, or leave out \
             application_id for a list.",
        ),
        (
            json!({ "application_id": ID, "batch": "Batch 1" }),
            "INVALID_REQUEST: With application_id the answer is about one intern, so batch does \
             not apply. Leave out list, batch, schedule, page and page_size, or leave out \
             application_id for a list.",
        ),
        (
            json!({ "application_id": ID, "schedule": "full_time" }),
            "INVALID_REQUEST: With application_id the answer is about one intern, so schedule \
             does not apply. Leave out list, batch, schedule, page and page_size, or leave out \
             application_id for a list.",
        ),
        (
            json!({ "application_id": ID, "page": 1 }),
            "INVALID_REQUEST: With application_id the answer is about one intern, so page does \
             not apply. Leave out list, batch, schedule, page and page_size, or leave out \
             application_id for a list.",
        ),
        (
            json!({ "application_id": ID, "page_size": 25 }),
            "INVALID_REQUEST: With application_id the answer is about one intern, so page_size \
             does not apply. Leave out list, batch, schedule, page and page_size, or leave out \
             application_id for a list.",
        ),
        // An id of another kind names the argument it belongs in.
        (
            json!({ "application_id": "PRJ-11111111-2222-4333-8444-000000000001" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like a project id: pass it as project_id.",
        ),
        (
            json!({ "application_id": "INT-11111111-2222-4333-8444-000000000001" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an intern id. People are looked up by application_id \
             here: it starts with \"OL-\" and is in every row that names a person.",
        ),
        (
            json!({ "application_id": "asha.verma@example.com" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not do cannot be asked of it.
    for (arguments, problem) in [
        (
            json!({ "email": "asha.verma@example.com" }),
            "unknown field `email`",
        ),
        (json!({ "search": "asha" }), "unknown field `search`"),
        (json!({ "apply": true }), "unknown field `apply`"),
        (json!({ "check": true }), "unknown field `check`"),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "application_id": 7 }), "invalid type"),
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

    // An empty id or an empty list of sections is as good as none.
    let reply = server
        .call(TOOL, json!({ "application_id": "  ", "sections": [] }))
        .await;
    assert_eq!(reply.json()["about_to_be_warned"], about_to_be_warned());
}

// ---------------------------------------------------------------------------------------------
// The batch rule
// ---------------------------------------------------------------------------------------------

/// An overview of a scope nobody is in.
fn nobody() -> Value {
    let mut overview = fixture("standing__warnings_overview");
    overview["due"] = json!([]);
    overview["noWork"] = json!([]);
    overview["paused"] = json!([]);
    for (_, count) in overview["counts"].as_object_mut().unwrap() {
        *count = json!(0);
    }
    overview
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    server
        .staff
        .answer("warnings.overview", Answer::data(nobody()));
    server.staff.answer(
        "intern.list",
        Answer::data(json!({ "items": [], "total": 0 })),
    );
    // New applications go to Batch 2, where nobody has joined yet: the interns are elsewhere.
    let hint = "Nothing matched in Batch 2, the current batch, which was used because no batch \
                was given. To look elsewhere, pass batch with one of the names in other_batches, \
                or batch \"all\" for every batch.";
    for list in ["about_to_be_warned", "with_warnings", "paused"] {
        let answer = server.call(TOOL, json!({ "list": list })).await.json();
        assert_eq!(answer[list], json!([]), "{list}");
        assert_eq!(answer["page"]["total"], 0, "{list}");
        assert_eq!(answer["counts"]["active"], 0, "{list}");
        assert_eq!(
            answer["scope"],
            json!({
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "intern's batch",
                "schedule": "all",
                "test_mode": false,
                "other_batches": [
                    { "name": "Batch 1", "applicants": 240, "interns": 12 },
                    { "name": "Winter cohort", "applicants": 0, "interns": 4 }
                ],
                "batch_hint": hint
            }),
            "{list}"
        );
    }

    // A batch that was named and holds nobody on the list points at the others too.
    let named = server
        .call(TOOL, json!({ "batch": "Winter cohort", "list": "paused" }))
        .await
        .json();
    assert_eq!(
        named["scope"]["batch_hint"],
        "Nothing matched in Winter cohort. To look elsewhere, pass batch with one of the names \
         in other_batches, or batch \"all\" for every batch."
    );
    assert_eq!(named["scope"]["batch_was_default"], false);
    // And a batch nobody has heard of is said to be that.
    let unknown = server
        .call(TOOL, json!({ "batch": "Batch 9" }))
        .await
        .json();
    assert_eq!(
        unknown["scope"]["batch_hint"],
        "There is no batch named \"Batch 9\". To look elsewhere, pass batch with one of the \
         names in other_batches, or batch \"all\" for every batch."
    );
    // Every batch was asked for and nothing matched: there is nowhere else to look.
    let everywhere = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(everywhere["scope"]["batch"], "all");
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());
}

// ---------------------------------------------------------------------------------------------
// Everyone with a warning: reading the scope
// ---------------------------------------------------------------------------------------------

/// One active intern as `intern.list` sends it, for the tests that need many.
fn intern_row(number: usize, level: Option<u64>) -> Value {
    let mut row = json!({
        "id": format!("INT-CANARY-{number}"),
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "batch": "Batch 1",
        "status": "Active",
        "mentorId": "ACC-CANARY-mentorId",
        "mentorName": "Meera Nair",
        "application": {
            "name": format!("Intern {number}"),
            "email": format!("intern{number}@example.com"),
            "program": "Software Engineer Intern",
            "programId": "software-engineer",
            "schedule": "full_time",
            "accountId": "ACC-CANARY-accountId"
        },
        "projects": []
    });
    if let Some(level) = level {
        row["standing"] = json!({ "level": level, "pausedReason": "CANARY-pausedReason" });
    }
    row
}

/// A page of `intern.list`: `rows` of a scope that holds `total`.
fn page_of(rows: Vec<Value>, total: usize) -> Answer {
    Answer::data(json!({ "items": rows, "total": total }))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_larger_scope_is_read_in_pages_and_the_list_is_paged_here() {
    let server = server().await;
    // 230 active interns. Every tenth has warnings: one, two or three of them in turn.
    let rows_of = |from: usize, to: usize| -> Vec<Value> {
        (from..to)
            .map(|number| {
                let level = if number % 10 == 0 {
                    Some((number / 10 % 3 + 1) as u64)
                } else if number % 2 == 0 {
                    Some(0)
                } else {
                    None
                };
                intern_row(number, level)
            })
            .collect()
    };
    for (page, rows) in [
        (1, rows_of(0, 100)),
        (2, rows_of(100, 200)),
        (3, rows_of(200, 230)),
    ] {
        server
            .staff
            .answer_when("intern.list", json!({ "page": page }), page_of(rows, 230));
    }

    let reply = server
        .call(
            TOOL,
            json!({ "list": "with_warnings", "batch": "Batch 1", "page": 2, "page_size": 10 }),
        )
        .await;
    let answer = reply.json();

    // The overview and the first page in one batch, then the other pages in a second one.
    let page = |number: u64| {
        json!({
            "method": "intern.list",
            "params": {
                "status": "Active",
                "batch": "Batch 1",
                "sortField": "name",
                "sortDirection": "asc",
                "page": number,
                "pageSize": 100
            }
        })
    };
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 3, "whoami and two batches");
    assert_eq!(
        seen[1].calls(),
        [
            json!({ "method": "warnings.overview", "params": { "batch": "Batch 1" } }),
            page(1)
        ]
    );
    assert_eq!(seen[2].path, "/staff/v1/batch");
    assert_eq!(seen[2].calls(), [page(2), page(3)]);

    // 23 of them have a warning: numbers 0, 10, ... 220, with levels 1, 2, 3, 1, 2, 3, ... The
    // seven with three warnings come first (20, 50, ... 200), then the eight with two (10, 40,
    // ... 220), then the eight with one (0, 30, ... 210). The second page of ten starts with
    // the eleventh: the fourth of those with two.
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 10, "total": 23, "has_more": true })
    );
    let listed: Vec<(&str, u64)> = answer["with_warnings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["name"].as_str().unwrap(),
                row["standing_level"].as_u64().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        listed,
        [
            ("Intern 100", 2),
            ("Intern 130", 2),
            ("Intern 160", 2),
            ("Intern 190", 2),
            ("Intern 220", 2),
            ("Intern 0", 1),
            ("Intern 30", 1),
            ("Intern 60", 1),
            ("Intern 90", 1),
            ("Intern 120", 1)
        ],
        "the highest level first, and among equals in the order the staff API sorted them"
    );
    assert_eq!(
        answer["filters"],
        json!({
            "list": "with_warnings",
            "list_holds": WARNED_LIST,
            "complete": true,
            "interns_checked": 230
        })
    );
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_scope_of_more_than_500_interns_is_checked_in_part_and_the_answer_says_so() {
    let server = server().await;
    let hundred = |from: usize| -> Vec<Value> {
        (from..from + 100)
            .map(|number| intern_row(number, Some(u64::from(number % 50 == 0))))
            .collect()
    };
    // 1,240 active interns: five pages are read and no more.
    for page in 1..=5_usize {
        server.staff.answer_when(
            "intern.list",
            json!({ "page": page }),
            page_of(hundred((page - 1) * 100), 1_240),
        );
    }
    let answer = server
        .call(TOOL, json!({ "list": "with_warnings", "batch": "all" }))
        .await
        .json();

    let mut pages: Vec<u64> = server
        .staff
        .reads()
        .iter()
        .filter(|read| read["method"] == "intern.list")
        .map(|read| read["params"]["page"].as_u64().unwrap())
        .collect();
    pages.sort_unstable();
    assert_eq!(pages, [1, 2, 3, 4, 5]);
    assert_eq!(
        answer["page"]["total"], 10,
        "the ten found among the 500 that were checked"
    );
    assert_eq!(
        answer["filters"],
        json!({
            "list": "with_warnings",
            "list_holds": WARNED_LIST,
            "complete": false,
            "interns_checked": 500,
            "interns_in_scope": 1240,
            "note": "Only the first 500 of the 1240 active interns in this scope were checked \
                     for warnings, so the list may miss some. Narrow the scope with batch or \
                     schedule."
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_the_batch_had_no_room_for_is_asked_for_again_on_its_own() {
    let server = server().await;
    let rows_of = |from: usize| -> Vec<Value> {
        (from..from + 100)
            .map(|number| intern_row(number, Some(1)))
            .collect()
    };
    server.staff.answer_when(
        "intern.list",
        json!({ "page": 1 }),
        page_of(rows_of(0), 300),
    );
    server.staff.answer_when(
        "intern.list",
        json!({ "page": 2 }),
        page_of(rows_of(100), 300),
    );
    // The staff API answers a batch in one piece of at most 2 MB; the read that no longer fits
    // is refused in its place, and says to ask for it alone.
    server.staff.answer_in_turn(
        "intern.list",
        [
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch.",
            ),
            page_of(rows_of(200), 300),
        ],
    );
    let answer = server
        .call(
            TOOL,
            json!({ "list": "with_warnings", "batch": "all", "page_size": 5 }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"]["total"], 300,
        "every page was read in the end"
    );
    assert_eq!(answer["filters"]["interns_checked"], 300);
    assert_eq!(answer["filters"]["complete"], true);
    let asked: Vec<(String, Vec<String>)> = requests(&server);
    assert_eq!(
        asked
            .iter()
            .map(|(path, reads)| (path.as_str(), reads.len()))
            .collect::<Vec<_>>(),
        [
            ("/staff/v1/batch", 2),
            ("/staff/v1/batch", 2),
            ("/staff/v1/call", 1)
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_of_the_scope_that_cannot_be_read_fails_the_whole_list() {
    let server = server().await;
    let rows: Vec<Value> = (0..100).map(|number| intern_row(number, Some(1))).collect();
    server
        .staff
        .answer_when("intern.list", json!({ "page": 1 }), page_of(rows, 150));
    // Half a scope would be passed off as everyone with a warning.
    server.staff.answer(
        "intern.list",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    let reply = server
        .call(TOOL, json!({ "list": "with_warnings", "batch": "all" }))
        .await;
    assert_eq!(
        reply.error(),
        "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
    );
    assert!(!reply.text.contains("Intern 1"), "{}", reply.text);
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_without_the_permission_is_told_so_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let reason = "This needs the interns.read permission.";
    for (arguments, part) in [
        (json!({}), "about_to_be_warned"),
        (json!({ "list": "with_warnings" }), "with_warnings"),
        (json!({ "list": "paused", "batch": "Batch 1" }), "paused"),
        (json!({ "application_id": ID }), "intern"),
        (
            json!({ "application_id": ID, "sections": ["notes"] }),
            "intern",
        ),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.json(),
            json!({
                part: { "available": false, "reason": reason },
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{arguments}"
        );
    }
    assert!(server.staff.reads().is_empty());

    // `whoami` says the same about the tool.
    let who = server.call("whoami", json!({})).await.json();
    let tool = who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(
        *tool,
        json!({ "tool": TOOL, "availability": "unavailable", "reason": reason })
    );

    // A mentor has the permission. (The staff API itself sends such a role only the interns it
    // mentors, and refuses the history of anyone else.)
    let other = self::server().await;
    other.staff.answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let listed = other.call(TOOL, json!({ "batch": "Batch 1" })).await.json();
    assert_eq!(listed["about_to_be_warned"], about_to_be_warned());
    let who = other.call("whoami", json!({})).await.json();
    let tool = who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(*tool, json!({ "tool": TOOL, "availability": "available" }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_staff_api_does_not_list_for_the_key_is_not_made() {
    let not_allowed = "This staff role is not allowed to read this.";

    // The list of interns is not this key's to read: the two lists of the overview still are.
    let server = server().await;
    let mut who = fixture("whoami_mentor");
    who["methods"] = json!(["program.batches", "warnings.overview", "warnings.history"]);
    server.staff.answer(WHOAMI, Answer::data(who));
    let refused = server
        .call(TOOL, json!({ "list": "with_warnings", "batch": "all" }))
        .await;
    assert_eq!(
        refused.json(),
        json!({
            "with_warnings": { "available": false, "reason": not_allowed },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert!(server.staff.reads().is_empty());
    let listed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(listed["about_to_be_warned"], about_to_be_warned());

    // The other way round: the interns are listed, and the counts and the policy beside them
    // are said to be out of reach, not shown as nothing.
    let server = self::server().await;
    let mut who = fixture("whoami_mentor");
    who["methods"] = json!(["program.batches", "intern.list", "warnings.history"]);
    server.staff.answer(WHOAMI, Answer::data(who));
    let answer = server
        .call(TOOL, json!({ "list": "with_warnings", "batch": "all" }))
        .await
        .json();
    assert_eq!(answer["with_warnings"], with_warnings());
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": not_allowed })
    );
    assert_eq!(
        answer["policy"],
        json!({ "available": false, "reason": not_allowed })
    );
    assert_eq!(
        requests(&server),
        [("/staff/v1/batch".to_owned(), vec!["intern.list".to_owned()])]
    );
    let lapsed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(
        lapsed["about_to_be_warned"],
        json!({ "available": false, "reason": not_allowed })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_answers_marked_as_test_data() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    // The staff API takes the numbers of the last daily check out for such a key: the check
    // only ever covers real interns.
    let mut overview = fixture("standing__warnings_overview");
    let last_run = overview["policy"]["lastRun"].as_object_mut().unwrap();
    for number in [
        "checked",
        "due",
        "warned",
        "paused",
        "recommended",
        "failed",
    ] {
        last_run.remove(number);
    }
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));

    for list in ["about_to_be_warned", "with_warnings", "paused"] {
        server.staff.forget();
        let reply = server.call(TOOL, json!({ "list": list })).await;
        let answer = reply.json();
        assert_eq!(answer["scope"]["test_mode"], true, "{list}");
        assert_eq!(answer["scope"]["batch"], "Batch 2", "{list}");
        // What was left out is left out here too, and not shown as nought.
        assert_eq!(
            answer["policy"]["last_check"],
            json!({
                "checked_on": "2026-12-25",
                "finished_at": "2026-12-25T04:30:09.000Z",
                "mode": "on"
            }),
            "{list}"
        );
        assert_eq!(answer["note"], SKIPS_TEST_ACCOUNTS, "{list}");
        // The key decides: no argument and no param says "test mode".
        for read in server.staff.reads() {
            assert!(read.to_string().find("testMode").is_none(), "{read}");
        }
    }

    // One intern who is not a test account is refused by the staff API, in its own words.
    server.staff.answer(
        "warnings.history",
        Answer::refusal(
            403,
            "TEST_SCOPE",
            "A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records.",
        ),
    );
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    assert_eq!(
        reply.error(),
        "TEST_SCOPE: A Test-mode key opens test accounts and their records only. Check the id, \
         or use a regular key for real records."
    );
    // And a test account is opened like any other.
    server.staff.answer(
        "warnings.history",
        Answer::fixture("standing__warnings_history"),
    );
    let answer = server
        .call(TOOL, json!({ "application_id": ID }))
        .await
        .json();
    assert_eq!(answer["scope"], json!({ "test_mode": true }));
    assert_eq!(answer["standing"], standing());
    assert_eq!(answer["note"], SKIPS_TEST_ACCOUNTS);
}

const SKIPS_TEST_ACCOUNTS: &str = "The daily check skips test accounts: what it would do is \
    worked out here, and never happens to them.";

// ---------------------------------------------------------------------------------------------
// When the staff API refuses or answers something else
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_of_the_overview_is_passed_on_in_the_staff_apis_words() {
    let server = server().await;
    for (answer, expected) in [
        (
            Answer::refusal(
                403,
                "FORBIDDEN",
                "Your internship staff role does not allow this action.",
            ),
            "FORBIDDEN: Your internship staff role does not allow this action.",
        ),
        (
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The result is too large. Narrow by batch or schedule, or ask for a smaller page.",
            ),
            "RESPONSE_TOO_LARGE: The result is too large. Narrow by batch or schedule, or ask \
             for a smaller page. Narrow the list with batch or schedule, or ask for a smaller \
             page_size.",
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
        server.staff.answer("warnings.overview", answer);
        for list in ["about_to_be_warned", "paused"] {
            let reply = server
                .call(TOOL, json!({ "batch": "all", "list": list }))
                .await;
            assert_eq!(reply.error(), expected, "{list}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_that_fails_inside_the_batch_fails_only_what_rests_on_it() {
    let server = server().await;
    let unavailable = "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. \
                       Please retry.";
    let down = || {
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        )
    };

    // The overview beside the list: the list stands, and its counts and policy say why they
    // are not there.
    server.staff.answer("warnings.overview", down());
    let reply = server
        .call(TOOL, json!({ "list": "with_warnings", "batch": "all" }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["with_warnings"], with_warnings());
    assert_eq!(answer["page"]["total"], 4);
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": unavailable })
    );
    assert_eq!(
        answer["policy"],
        json!({ "available": false, "reason": unavailable })
    );
    assert_nothing_leaked(&reply);

    // The list itself: without it there is no answer.
    server.staff.answer(
        "warnings.overview",
        Answer::fixture("standing__warnings_overview"),
    );
    server.staff.answer("intern.list", down());
    let reply = server
        .call(TOOL, json!({ "list": "with_warnings", "batch": "all" }))
        .await;
    assert_eq!(reply.error(), unavailable);

    // The batch as a whole.
    server.staff.answer("/batch", down());
    let reply = server
        .call(TOOL, json!({ "list": "with_warnings", "batch": "all" }))
        .await;
    assert_eq!(reply.error(), unavailable);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    for data in [
        json!({}),
        json!({ "counts": { "due": 3, "paused": 2 } }),
        json!({ "due": "none", "paused": { "not": "a list" } }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("warnings.overview", Answer::data(data.clone()));
        for list in ["about_to_be_warned", "paused"] {
            let reply = server
                .call(TOOL, json!({ "batch": "all", "list": list }))
                .await;
            assert_eq!(reply.error(), UNREADABLE, "{list}: {data}");
        }
    }
    // Each list needs its own rows only.
    server.staff.answer(
        "warnings.overview",
        Answer::data(json!({ "due": [], "counts": { "due": 0 } })),
    );
    let lapsed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(lapsed["about_to_be_warned"], json!([]));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "list": "paused" }))
        .await;
    assert_eq!(reply.error(), UNREADABLE);

    // Without its counts or its policy the list still stands, and neither is passed off as
    // nought or as "no policy".
    let mut overview = fixture("standing__warnings_overview");
    overview.as_object_mut().unwrap().remove("counts");
    overview.as_object_mut().unwrap().remove("policy");
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["about_to_be_warned"], about_to_be_warned());
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    assert_eq!(
        answer["policy"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    assert_eq!(
        answer["filters"]["complete"], true,
        "three rows are fewer than the portal lists at most"
    );

    // The list of interns without its rows or its total.
    server.staff.answer(
        "warnings.overview",
        Answer::fixture("standing__warnings_overview"),
    );
    for data in [
        json!({}),
        json!({ "total": 6 }),
        json!({ "items": [] }),
        json!({ "items": "none", "total": 0 }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("intern.list", Answer::data(data.clone()));
        let reply = server
            .call(TOOL, json!({ "batch": "all", "list": "with_warnings" }))
            .await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut overview = fixture("standing__warnings_overview");
    overview["due"][0]["level"] = json!("three");
    overview["due"][0]["action"] = json!(7);
    overview["due"][0]["mentorName"] = json!(["Ishaan"]);
    overview["due"][1]["email"] = json!({ "address": "kabir.das@example.com" });
    overview["due"][1]["nextLevel"] = json!(2.5);
    overview["due"][2] = json!("not a row");
    overview["counts"]["level1"] = json!("three");
    overview["counts"]["paused"] = json!(-1);
    overview["policy"]["rules"] = json!("all");
    overview["policy"]["lastRun"] = json!([]);
    overview["policy"]["inactiveDays"] = json!("two");
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let listed = answer["about_to_be_warned"].as_array().unwrap();
    assert_eq!(listed.len(), 2, "what is not a row is not a row");
    assert_eq!(
        listed[0],
        json!({
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "schedule": "full_time",
            "pause_recommended_at": "2026-12-22T04:30:10.000Z"
        }),
        "no level, no next step and no mentor are left out, not written as nought or none"
    );
    assert!(listed[1].get("email").is_none());
    assert_eq!(listed[1]["next_step"], "Warning");
    let mut expected = counts();
    expected.as_object_mut().unwrap().remove("first_warning");
    expected.as_object_mut().unwrap().remove("paused");
    assert_eq!(answer["counts"], expected);
    let mut expected = policy();
    for gone in ["rules_on", "last_check", "inactive_days"] {
        expected.as_object_mut().unwrap().remove(gone);
    }
    assert_eq!(answer["policy"], expected);
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_policy_says_what_its_mode_means_for_the_list() {
    let server = server().await;
    for (mode, means) in [
        (
            "preview",
            "Preview: the daily check records who would have been warned. Nothing is sent and \
             nobody is warned or paused.",
        ),
        (
            "off",
            "Off: nobody is warned or paused. about_to_be_warned shows who has lapsed right \
             now, so what switching warnings on would do.",
        ),
    ] {
        let mut overview = fixture("standing__warnings_overview");
        overview["policy"]["mode"] = json!(mode);
        // With warnings off there is no next check and there was no last one.
        overview["policy"]["nextRunAt"] = Value::Null;
        overview["policy"]["lastRun"] = Value::Null;
        server
            .staff
            .answer("warnings.overview", Answer::data(overview));
        let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
        assert_eq!(answer["policy"]["mode"], mode);
        assert_eq!(answer["policy"]["mode_means"], means);
        assert!(answer["policy"].get("next_check_at").is_none(), "{mode}");
        assert!(answer["policy"].get("last_check").is_none(), "{mode}");
        // The list is the same: who has lapsed is worked out whatever the mode.
        assert_eq!(answer["about_to_be_warned"], about_to_be_warned());
    }

    // A policy that pauses by itself: the next step after a final warning is the pause.
    let mut overview = fixture("standing__warnings_overview");
    overview["policy"]["autoPause"] = json!(true);
    overview["due"][0]["action"] = json!("pause");
    overview["due"][0]["pauseRecommendedAt"] = Value::Null;
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["about_to_be_warned"][0]["next_step"], "Pause");
    assert!(
        answer["about_to_be_warned"][0]
            .get("pause_recommended_at")
            .is_none()
    );
    assert_eq!(answer["policy"]["auto_pause"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn more_lapsed_interns_than_the_portal_lists_is_said_and_not_hidden() {
    let server = server().await;
    let mut overview = fixture("standing__warnings_overview");
    let row = overview["due"][1].clone();
    overview["due"] = Value::Array(
        (0..200)
            .map(|number| {
                let mut row = row.clone();
                row["applicationId"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
                row
            })
            .collect(),
    );
    overview["counts"]["due"] = json!(260);
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));
    let answer = server
        .call(TOOL, json!({ "batch": "all", "page": 4, "page_size": 50 }))
        .await
        .json();
    assert_eq!(
        answer["page"],
        json!({ "page": 4, "page_size": 50, "total": 200, "has_more": false })
    );
    assert_eq!(answer["counts"]["about_to_be_warned"], 260);
    assert_eq!(
        answer["filters"],
        json!({
            "list": "about_to_be_warned",
            "list_holds": LAPSED_LIST,
            "complete": false,
            "interns_in_scope": 260,
            "note": "The portal lists only the first 200 of the 260 interns who have lapsed. \
                     Narrow the scope with batch or schedule to see the others."
        })
    );
}

// ---------------------------------------------------------------------------------------------
// One intern
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_intern_is_their_standing_and_their_history() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    assert_eq!(
        reply.json(),
        json!({
            "intern": intern(),
            "standing": standing(),
            "history": history(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // One read, in one request, and nobody asked which batch is current.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [json!({ "method": "warnings.history", "params": { "applicationId": ID } })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_staff_wrote_comes_only_when_notes_are_asked_for_and_from_a_read_of_its_own() {
    let server = server().await;
    with_notes(&server);
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["notes", "standing", "history"] }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "intern": intern(),
            "standing": standing(),
            "history": history(),
            "notes": notes(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    assert_eq!(
        requests(&server),
        [(
            "/staff/v1/batch".to_owned(),
            vec![
                "warnings.history".to_owned(),
                "warnings.history+notes".to_owned()
            ]
        )]
    );

    // Each section on its own, and named twice or in any order: once each.
    for (sections, parts, reads) in [
        (json!(["standing"]), vec!["standing"], 1),
        (json!(["history"]), vec!["history"], 1),
        (json!(["notes"]), vec!["notes"], 2),
        (
            json!(["history", "history", "standing"]),
            vec!["history", "standing"],
            1,
        ),
        (json!([]), vec!["history", "standing"], 1),
    ] {
        server.staff.forget();
        with_notes(&server);
        let answer = server
            .call(
                TOOL,
                json!({ "application_id": ID, "sections": sections.clone() }),
            )
            .await
            .json();
        let mut names: Vec<&str> = answer
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .filter(|name| !["intern", "scope", "truncated"].contains(name))
            .collect();
        names.sort_unstable();
        assert_eq!(names, parts, "{sections}");
        assert_eq!(answer["intern"], intern(), "{sections}");
        assert_eq!(server.staff.reads().len(), reads, "{sections}");
        for (name, expected) in [
            ("standing", standing()),
            ("history", history()),
            ("notes", notes()),
        ] {
            if parts.contains(&name) {
                assert_eq!(answer[name], expected, "{sections}");
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn notes_that_cannot_be_read_say_so_and_the_rest_stands() {
    let server = server().await;
    let all = json!({ "application_id": ID, "sections": ["standing", "history", "notes"] });

    // The staff API allows a key a few reads of what staff wrote, and then refuses.
    server.staff.answer_in_turn(
        "warnings.history",
        [
            Answer::fixture("standing__warnings_history"),
            Answer::refusal(
                429,
                "RATE_LIMITED",
                "This key has asked for contact details or notes 20 times in 10 minutes, which is the limit. Wait a few minutes, then ask again.",
            ),
        ],
    );
    let reply = server.call(TOOL, all.clone()).await;
    let answer = reply.json();
    assert_eq!(answer["standing"], standing());
    assert_eq!(answer["history"], history());
    assert_eq!(
        answer["notes"],
        json!({
            "available": false,
            "reason": "RATE_LIMITED: This key has asked for contact details or notes 20 times in \
                       10 minutes, which is the limit. Wait a few minutes, then ask again."
        })
    );
    assert_nothing_leaked(&reply);

    // A reply to the second read that does not carry what was asked for proves nothing about
    // what is on record: it is not shown as "nothing was written".
    server.staff.answer_in_turn(
        "warnings.history",
        [
            Answer::fixture("standing__warnings_history"),
            Answer::data(
                json!({ "name": "Asha Verma", "standing": { "status": "Active" }, "rows": [] }),
            ),
        ],
    );
    let answer = server.call(TOOL, all.clone()).await.json();
    assert_eq!(
        answer["notes"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    assert_eq!(answer["history"], history());

    // Nothing written anywhere is said in so many words.
    let mut nothing = fixture("standing__warnings_history_notes");
    for row in nothing["rows"].as_array_mut().unwrap() {
        row["note"] = json!("");
        row["withdrawReason"] = json!("");
        for reason in row["reasons"].as_array_mut().unwrap() {
            reason["detail"] = json!("");
        }
    }
    server.staff.answer_in_turn(
        "warnings.history",
        [
            Answer::fixture("standing__warnings_history"),
            Answer::data(nothing),
        ],
    );
    let answer = server.call(TOOL, all).await.json();
    assert_eq!(
        answer["notes"],
        json!({ "entries": [], "nothing_on_record": true })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paused_intern_is_not_checked_and_their_reasons_come_with_notes() {
    let server = server().await;
    let paused = |notes: bool| {
        let mut reply = fixture(if notes {
            "standing__warnings_history_notes"
        } else {
            "standing__warnings_history"
        });
        reply["standing"]["status"] = json!("Paused");
        reply["standing"]["level"] = json!(3);
        reply["standing"]["pausedAt"] = json!("2026-12-20T05:00:00.000Z");
        reply["standing"]["excusedUntil"] = json!("2027-01-04");
        reply["standing"]["pauseRecommendedAt"] = json!("2026-12-19T04:30:00.000Z");
        if notes {
            reply["standing"]["pausedReason"] =
                json!("Three warnings and no reply. Mentor line +91 98765 43210.");
            reply["standing"]["excusedReason"] = json!("Family emergency");
        }
        // The daily check skips an intern who is not Active.
        reply["evaluation"] = Value::Null;
        reply
    };
    server.staff.answer_in_turn(
        "warnings.history",
        [Answer::data(paused(false)), Answer::data(paused(true))],
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["standing", "notes"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["standing"],
        json!({
            "status": "Paused",
            "standing_level": 3,
            "standing_level_out_of": 3,
            "standing_label": "Final warning",
            "last_warning_at": "2026-12-18T04:30:06.000Z",
            "paused_at": "2026-12-20T05:00:00.000Z",
            "resumed_at": "2026-11-24T10:02:11.000Z",
            "excused_until": "2027-01-04",
            "pause_recommended_at": "2026-12-19T04:30:00.000Z",
            "next_check": {
                "state": "not checked",
                "summary": "Paused: the daily check skips this intern until they're resumed."
            },
            "policy": { "mode": "on", "inactive_days": 2, "auto_pause": true }
        })
    );
    assert_eq!(
        answer["notes"]["paused_reason"],
        "Three warnings and no reply. Mentor line [phone removed]."
    );
    assert_eq!(answer["notes"]["leave_reason"], "Family emergency");
    assert_eq!(answer["notes"]["entries"], notes()["entries"]);
    assert_nothing_leaked(&reply);

    // Without notes the reasons are not there, whatever the first read holds.
    server
        .staff
        .answer("warnings.history", Answer::data(paused(true)));
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["standing"] }),
        )
        .await;
    assert!(
        !reply.text.contains("Three warnings") && !reply.text.contains("Family emergency"),
        "{}",
        reply.text
    );

    // Someone who completed is not checked either, and is not said to be paused.
    let mut done = fixture("standing__warnings_history");
    done["standing"]["status"] = json!("Completed");
    done["evaluation"] = Value::Null;
    server.staff.answer("warnings.history", Answer::data(done));
    let answer = server
        .call(TOOL, json!({ "application_id": ID }))
        .await
        .json();
    assert_eq!(
        answer["standing"]["next_check"],
        json!({
            "state": "not checked",
            "summary": "The daily check only looks at active internships."
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_next_check_would_do_follows_the_policy_and_the_state() {
    let server = server().await;
    // Warnings in preview: the same lapse, and nothing would actually be issued.
    let mut preview = fixture("standing__warnings_history");
    preview["policy"]["mode"] = json!("preview");
    server
        .staff
        .answer("warnings.history", Answer::data(preview));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["standing"] }),
        )
        .await
        .json();
    assert_eq!(
        answer["standing"]["next_check"]["summary"],
        "Lapsed now. If warnings were on, the next check would issue: Final warning."
    );
    assert_eq!(answer["standing"]["policy"]["mode"], "preview");

    // Recovering after a warning: no next step and no reasons, whatever is sent beside it.
    let mut recovering = fixture("standing__warnings_history");
    recovering["evaluation"]["state"] = json!("cooldown");
    recovering["evaluation"]["checkableOn"] = json!("2026-12-29");
    server
        .staff
        .answer("warnings.history", Answer::data(recovering));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["standing"] }),
        )
        .await
        .json();
    assert_eq!(
        answer["standing"]["next_check"],
        json!({
            "state": "cooldown",
            "summary": "In a recovery period. Lapses count again from 2026-12-29.",
            "lapses_count_again_on": "2026-12-29",
            "open_tasks": 3
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_to_open_the_intern_is_passed_on_and_nothing_is_made_up() {
    let server = server().await;
    for (answer, expected) in [
        (
            Answer::refusal(404, "NOT_FOUND", "Intern not found."),
            "NOT_FOUND: Intern not found. Only people who joined as interns have a standing. \
             Check the id, or find the intern with list_interns.",
        ),
        (
            Answer::refusal(403, "FORBIDDEN", "You can only manage interns you mentor."),
            "FORBIDDEN: You can only manage interns you mentor.",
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
        server.staff.answer("warnings.history", answer);
        for sections in [json!([]), json!(["notes"])] {
            let reply = server
                .call(TOOL, json!({ "application_id": ID, "sections": sections }))
                .await;
            assert_eq!(reply.error(), expected);
        }
    }
    // A reply that is not about an intern at all.
    for data in [json!([]), json!(null), json!("Asha Verma")] {
        server
            .staff
            .answer("warnings.history", Answer::data(data.clone()));
        let reply = server.call(TOOL, json!({ "application_id": ID })).await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_with_a_part_missing_fails_that_part_and_is_never_shown_as_empty() {
    let server = server().await;
    let missing = json!({ "available": false, "reason": UNREADABLE });

    let mut reply = fixture("standing__warnings_history");
    reply.as_object_mut().unwrap().remove("standing");
    reply.as_object_mut().unwrap().remove("rows");
    server.staff.answer("warnings.history", Answer::data(reply));
    let answer = server
        .call(TOOL, json!({ "application_id": ID }))
        .await
        .json();
    assert_eq!(answer["intern"], intern());
    assert_eq!(answer["standing"], missing);
    assert_eq!(answer["history"], missing);

    // Without what the next check would do, the standing stands and says that this is missing:
    // it is not "not checked", which is what a paused intern is.
    let mut reply = fixture("standing__warnings_history");
    reply.as_object_mut().unwrap().remove("evaluation");
    reply.as_object_mut().unwrap().remove("policy");
    reply["rows"][0]["level"] = json!("two");
    reply["rows"][0]["reasons"] = json!("overdue");
    reply["rows"][1] = json!(7);
    reply["standing"]["level"] = json!("two");
    server.staff.answer("warnings.history", Answer::data(reply));
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    let answer = reply.json();
    assert_eq!(
        answer["standing"],
        json!({
            "status": "Active",
            "standing_level_out_of": 3,
            "last_warning_at": "2026-12-18T04:30:06.000Z",
            "resumed_at": "2026-11-24T10:02:11.000Z",
            "next_check": missing
        })
    );
    let entries = answer["history"]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 5, "what is not an entry is not an entry");
    assert!(entries[0].get("warning_level").is_none());
    assert!(entries[0].get("rules").is_none());
    assert_eq!(entries[0]["label"], "Second warning");
    assert_nothing_leaked(&reply);

    // Someone with no entry at all has an empty history, which is an answer.
    let mut reply = fixture("standing__warnings_history");
    reply["rows"] = json!([]);
    server.staff.answer("warnings.history", Answer::data(reply));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["history"] }),
        )
        .await
        .json();
    assert_eq!(answer["history"], json!({ "entries": [] }));
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    let template = fixture("standing__warnings_overview")["due"][0].clone();
    let rows = |change: &dyn Fn(&mut Value)| -> Value {
        Value::Array(
            (0..50)
                .map(|number| {
                    let mut row = template.clone();
                    row["applicationId"] =
                        json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
                    change(&mut row);
                    row
                })
                .collect(),
        )
    };

    let mut overview = fixture("standing__warnings_overview");
    overview["due"] = rows(&|_| {});
    overview["counts"]["due"] = json!(50);
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["about_to_be_warned"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    // The largest page there is, under the size an answer aims for.
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes for 50 rows",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // Every name as long as its field allows, in a script of three bytes a character.
    let mut overview = fixture("standing__warnings_overview");
    overview["due"] = rows(&|row| {
        row["name"] = json!("नाम ".repeat(100));
        row["program"] = json!("भूमिका ".repeat(60));
        row["mentorName"] = json!("मार्गदर्शक ".repeat(60));
    });
    overview["counts"]["due"] = json!(50);
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["about_to_be_warned"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Narrow the list with \
             batch or schedule, or ask for a smaller page_size."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole, and each text was cut between characters.
    let name = answer["about_to_be_warned"][0]["name"].as_str().unwrap();
    assert!(
        name.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{name}"
    );
    assert_eq!(
        answer["about_to_be_warned"][kept - 1]["application_id"],
        format!("OL-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    // The counts and the policy are still there: only rows were dropped.
    assert_eq!(answer["counts"]["about_to_be_warned"], 50);
    assert_eq!(answer["policy"]["mode"], "on");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_intern_with_long_texts_everywhere_is_shortened_to_fit_and_says_so() {
    let server = server().await;
    let long = "विस्तार से लिखा गया कारण ".repeat(80);
    let stretched = |name: &str| {
        let mut reply = fixture(name);
        let entry = reply["rows"][0].clone();
        reply["rows"] = Value::Array(
            (0..30)
                .map(|number| {
                    let mut entry = entry.clone();
                    entry["issuedAt"] = json!(format!("2026-11-{:02}T04:30:00.000Z", number + 1));
                    entry["response"] = json!(long);
                    entry["note"] = json!(long);
                    entry["withdrawReason"] = json!(long);
                    for reason in entry["reasons"].as_array_mut().unwrap() {
                        reason["detail"] = json!(long);
                    }
                    entry
                })
                .collect(),
        );
        for reason in reply["evaluation"]["reasons"].as_array_mut().unwrap() {
            reason["detail"] = json!(long);
        }
        reply["standing"]["pausedReason"] = json!(long);
        reply["standing"]["excusedReason"] = json!(long);
        reply
    };
    server.staff.answer_in_turn(
        "warnings.history",
        [
            Answer::data(stretched("standing__warnings_history")),
            Answer::data(stretched("standing__warnings_history_notes")),
        ],
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["standing", "history", "notes"] }),
        )
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        "Long texts in this answer were shortened to fit one reply. Ask for fewer sections at a \
         time: list only the ones you need in sections."
    );
    // Nothing was dropped to make room: the newest 20 of the 30 entries are all there, and the
    // answer says how many came before them.
    assert_eq!(answer["history"]["entries"].as_array().unwrap().len(), 20);
    assert_eq!(answer["history"]["earlier_entries"], 10);
    assert_eq!(answer["notes"]["entries"].as_array().unwrap().len(), 20);
    assert_eq!(answer["intern"], intern());
    let reply_text = answer["history"]["entries"][0]["intern_reply"]
        .as_str()
        .unwrap();
    assert!(
        reply_text.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{reply_text}"
    );
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));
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

    assert_eq!(tool["title"], "Warnings and standing");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Interns page: "));
    assert!(description.len() <= 1_024, "{}", description.len());
    for said in [
        "Returns, for the interns of a batch",
        "standing_level, 0 to 3 active warnings",
        "about_to_be_warned",
        "with_warnings or paused",
        "application_id",
        "what the next check would do and why",
        "only with sections [\"notes\"]",
        "who has warnings, who is about to be warned and who is paused",
        "the batch an intern is in now",
        "without batch it covers the current batch",
        "A mentor sees only their own interns",
        "It never issues a warning",
        "interns.read",
    ] {
        assert!(description.contains(said), "{said}: {description}");
    }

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
            "batch",
            "list",
            "page",
            "page_size",
            "schedule",
            "sections"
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
        without_description("list"),
        json!({ "type": "string", "enum": ["about_to_be_warned", "with_warnings", "paused"] })
    );
    assert_eq!(
        without_description("sections"),
        json!({
            "type": "array",
            "items": { "type": "string", "enum": ["standing", "history", "notes"] }
        })
    );
    assert_eq!(
        without_description("schedule"),
        json!({ "type": "string", "enum": ["full_time", "part_time"] })
    );
    assert_eq!(
        without_description("page_size"),
        json!({ "type": "integer", "minimum": 1, "maximum": 50 })
    );
    assert_eq!(
        without_description("page"),
        json!({ "type": "integer", "minimum": 1, "maximum": 100000 })
    );
    for text in ["application_id", "batch"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // What each choice means is said where it is chosen.
    let list = properties["list"]["description"].as_str().unwrap();
    assert!(
        list.contains("Left out: about_to_be_warned")
            && list.contains("When the policy's mode is not \"on\", nothing is actually issued")
            && list.contains("No list says why"),
        "{list}"
    );
    let sections = properties["sections"]["description"].as_str().unwrap();
    assert!(
        sections.contains("Left out or empty: standing and history")
            && sections.contains("Only when listed here: notes")
            && sections.contains("about 20 times in 10 minutes"),
        "{sections}"
    );
    assert!(
        properties["application_id"]["description"]
            .as_str()
            .unwrap()
            .contains("find it with list_interns or search_applications")
    );
    assert!(
        properties["batch"]["description"]
            .as_str()
            .unwrap()
            .contains("which may have no interns yet")
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let overview = fixture("standing__warnings_overview").to_string();
    let interns = fixture("standing__intern_list").to_string();
    let history = fixture("standing__warnings_history").to_string();
    let notes = fixture("standing__warnings_history_notes").to_string();
    for (name, text) in [
        ("the overview", &overview),
        ("the interns", &interns),
        ("the history", &history),
        ("the notes", &notes),
    ] {
        for hidden in ["CANARY", "HIDDEN", "zoom.us/j/", "98765"] {
            assert!(
                text.contains(hidden),
                "{hidden} is not in {name}, so its absence from an answer proves nothing"
            );
        }
    }
    for (name, text) in [
        ("the overview", &overview),
        ("the interns", &interns),
        ("the notes", &notes),
    ] {
        assert!(text.contains("join.slack.com/t/"), "{name}");
    }
    // What a list never shows is in the fixtures of the lists: why someone would be warned, why
    // they were paused, the ids of the records behind a row.
    for field in [
        "reasons",
        "pausedReason",
        "internId",
        "INT-",
        "TSK-",
        "PRJ-",
    ] {
        assert!(overview.contains(field), "{field}");
    }
    for field in [
        "pausedReason",
        "excusedReason",
        "mentorId",
        "accountId",
        "INT-",
        "ACC-",
        "github",
        "linkedin",
    ] {
        assert!(interns.contains(field), "{field}");
    }
    // And what one intern's answer never shows is in theirs: their daily updates, and in the
    // read without notes a canary where each note would be.
    for field in ["worklogs", "WLG-", "WRN-", "TSK-", "anchor", "canManage"] {
        assert!(history.contains(field), "{field}");
    }
    for field in [
        "CANARY-pausedReason",
        "CANARY-excusedReason",
        "CANARY-entry-note",
        "CANARY-withdrawReason",
        "CANARY-entry-reason-detail",
    ] {
        assert!(history.contains(field), "{field}");
        assert!(!notes.contains(field), "{field}");
    }
}
