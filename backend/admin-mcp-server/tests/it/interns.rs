//! `list_interns`.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "list_interns";

/// A server whose stand-in knows the batches and one page of interns.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server
        .staff
        .answer("intern.list", Answer::fixture("intern_list"));
    server
}

/// What is hidden in the fixture and must never be in an answer: a canary in every field a list
/// of interns does not show (the intern record's own id, the mentor's account, who paused an
/// internship and why, the reason for a leave, everything of the person's profile), and the
/// Zoom link, the Slack invite and the phone number in the names that it does show.
const NEVER_IN_AN_ANSWER: [&str; 15] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack",
    "98765",
    "INT-",
    "ACC-",
    "linkedin",
    "github",
    "video.example.com",
    "college",
    // How an answer would spell four fields of the fixture, were they ever shown.
    "ai_score",
    "paused_reason",
    "excused_reason",
    "paused_by",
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

/// The four interns of the fixture as a list shows them: the first with 5 of their 7 projects,
/// the second paused and on no project, the third on leave and without a mentor, the fourth
/// done.
fn rows() -> Value {
    json!([
        {
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "status": "Active",
            "joined_on": "2026-10-05",
            "start_on": "2026-10-12",
            "end_on": "2027-01-11",
            "mentor": "Ishaan Rao (desk [phone removed])",
            "standing_level": 1,
            "projects": [
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000001", "name": "Applicant portal redesign", "status": "In progress" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000002", "name": "Landing page (standup on [link removed])", "status": "In review" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000003", "name": "Email templates", "status": "Completed" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000004", "name": "Onboarding checklist", "status": "Completed" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000005", "name": "Team chat [link removed]", "status": "Planning" }
            ],
            "project_count": 7
        },
        {
            "application_id": "OL-1c2d3e4f-5678-4012-b456-789012345678",
            "name": "Rohan Mehta",
            "email": "rohan.mehta@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "batch": "Batch 1",
            "schedule": "part_time",
            "status": "Paused",
            "joined_on": "2026-10-06",
            "start_on": "2026-10-12",
            "end_on": "2027-01-11",
            "mentor": "Meera Nair",
            "standing_level": 3,
            "paused_at": "2026-12-15T04:30:00.000Z",
            "projects": [],
            "project_count": 0
        },
        {
            "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
            "name": "Zoya Khan",
            "email": "zoya.khan@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "status": "Active",
            "joined_on": "2026-10-20",
            "start_on": "2026-10-26",
            "end_on": "2027-01-25",
            "standing_level": 0,
            "excused_until": "2026-12-31",
            "projects": [
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000001", "name": "Applicant portal redesign", "status": "In progress" }
            ],
            "project_count": 1
        },
        {
            "application_id": "OL-3e4f5061-7890-4234-9678-901234567890",
            "name": "Kabir Das",
            "email": "kabir.das@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "status": "Completed",
            "joined_on": "2026-07-01",
            "start_on": "2026-07-06",
            "end_on": "2026-10-05",
            "completed_on": "2026-10-05",
            "mentor": "Ishaan Rao",
            "projects": [
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000003", "name": "Email templates", "status": "Completed" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000004", "name": "Onboarding checklist", "status": "Completed" }
            ],
            "project_count": 2
        }
    ])
}

/// The counts of the fixture, the largest first.
fn counts() -> Value {
    json!({ "statuses": [
        { "name": "Active", "count": 2 },
        { "name": "Completed", "count": 1 },
        { "name": "Paused", "count": 1 }
    ] })
}

/// One intern row as `intern.list` sends it, for the tests that need many.
fn intern(number: usize, status: &str, mentor: Option<&str>) -> Value {
    let mut row = json!({
        "id": format!("INT-CANARY-{number}"),
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "batch": "Batch 1",
        "joinedOn": "2026-10-05",
        "startOn": "2026-10-12",
        "endOn": "2027-01-11",
        "status": status,
        "mentorId": "ACC-CANARY-mentorId",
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
    if let Some(mentor) = mentor {
        row["mentorName"] = json!(mentor);
    }
    row
}

/// A page of `intern.list`: `rows` of a scope that holds `total`.
fn page_of(rows: Vec<Value>, total: usize) -> Answer {
    Answer::data(json!({
        "items": rows,
        "total": total,
        "counts": { "statuses": { "CANARY-server-count": total } }
    }))
}

// ---------------------------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_lists_the_active_interns_of_the_current_batch_and_says_so() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "interns": rows(),
            "page": { "page": 1, "page_size": 25, "total": 4, "has_more": false },
            "counts": counts(),
            "filters": { "status": "Active" },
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

    // Who the key is, which batch is current, then the list: Active, by name from A to Z.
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
                "method": "intern.list",
                "params": {
                    "page": 1,
                    "pageSize": 25,
                    "status": "Active",
                    "batch": "Batch 2",
                    "sortField": "name",
                    "sortDirection": "asc"
                }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    let older = server.call(TOOL, json!({ "status": "all" })).await;
    let newer = server.call_modern(TOOL, json!({ "status": "all" })).await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["interns"], rows());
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
                "status": "Paused",
                "batch": " Batch 1 ",
                "schedule": "part_time",
                "role_id": " product-design ",
                "search": "  rohan ",
                "sort_by": "joined_on",
                "sort_dir": "desc",
                "page": 3,
                "page_size": 50
            }),
        )
        .await;
    assert!(!reply.is_error, "{}", reply.text);

    assert_eq!(
        server.staff.params_of("intern.list"),
        json!({
            "page": 3,
            "pageSize": 50,
            "status": "Paused",
            "batch": "Batch 1",
            "schedule": "part_time",
            "programId": "product-design",
            "search": "rohan",
            "sortField": "joinedOn",
            "sortDirection": "desc"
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
            "batch_basis": "intern's batch",
            "schedule": "part_time",
            "test_mode": false
        })
    );
    assert_eq!(answer["filters"], json!({ "status": "Paused" }));
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 4, "has_more": false })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_value_of_every_choice_is_sent_as_the_portal_spells_it() {
    let server = server().await;
    let cases: Vec<(&str, Value, &str, Value)> = vec![
        ("status", json!("Active"), "status", json!("Active")),
        ("status", json!("Paused"), "status", json!("Paused")),
        ("status", json!("Completed"), "status", json!("Completed")),
        ("status", json!("Dropped"), "status", json!("Dropped")),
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
        ("sort_by", json!("name"), "sortField", json!("name")),
        ("sort_by", json!("email"), "sortField", json!("email")),
        ("sort_by", json!("role"), "sortField", json!("program")),
        ("sort_by", json!("batch"), "sortField", json!("batch")),
        ("sort_by", json!("project"), "sortField", json!("project")),
        ("sort_by", json!("status"), "sortField", json!("status")),
        (
            "sort_by",
            json!("joined_on"),
            "sortField",
            json!("joinedOn"),
        ),
        ("sort_dir", json!("asc"), "sortDirection", json!("asc")),
        ("sort_dir", json!("desc"), "sortDirection", json!("desc")),
    ];
    for (argument, value, param, sent) in cases {
        server.staff.forget();
        let reply = server
            .call(TOOL, json!({ argument: value.clone(), "batch": "all" }))
            .await;
        assert!(!reply.is_error, "{argument}={value}: {}", reply.text);
        assert_eq!(
            server.staff.params_of("intern.list")[param],
            sent,
            "{argument}={value}"
        );
    }

    // Every status: no status is sent, and the answer says that is what it lists.
    server.staff.forget();
    let all = server
        .call(TOOL, json!({ "status": "all", "batch": "all" }))
        .await
        .json();
    assert_eq!(
        server.staff.params_of("intern.list"),
        json!({ "page": 1, "pageSize": 25, "sortField": "name", "sortDirection": "asc" }),
        "\"all\" is no status and no batch"
    );
    assert_eq!(all["filters"], json!({ "status": "all" }));
    assert_eq!(all["scope"]["batch"], "all");

    // A value outside a list is refused by its schema, before the tool runs.
    for (argument, value) in [
        ("status", json!("active")),
        ("status", json!("Finished")),
        ("schedule", json!("Full-time")),
        ("sort_by", json!("joinedOn")),
        ("sort_by", json!("ai_score")),
        ("sort_dir", json!("down")),
    ] {
        let reply = server.call(TOOL, json!({ argument: value.clone() })).await;
        assert!(
            reply.error().starts_with("INVALID_REQUEST: ")
                && reply.text.contains("unknown variant"),
            "{argument}={value}: {}",
            reply.text
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn eligible_for_a_certificate_is_the_staff_apis_own_filter() {
    let server = server().await;
    for arguments in [
        json!({ "eligible_for_certificate": true }),
        json!({ "eligible_for_certificate": true, "status": "Completed" }),
    ] {
        server.staff.forget();
        let answer = server.call(TOOL, arguments.clone()).await.json();
        assert_eq!(
            server.staff.params_of("intern.list"),
            json!({
                "page": 1,
                "pageSize": 25,
                "status": "Completed",
                "batch": "Batch 2",
                "eligible": true,
                "sortField": "name",
                "sortDirection": "asc"
            }),
            "{arguments}"
        );
        // Only people who have completed can be eligible, and the answer says that this is
        // what was listed, not the usual Active.
        assert_eq!(
            answer["filters"],
            json!({ "status": "Completed", "eligible_for_certificate": true })
        );
    }

    server.staff.forget();
    for (arguments, expected) in [
        (
            json!({ "eligible_for_certificate": true, "status": "Active" }),
            "INVALID_REQUEST: eligible_for_certificate lists interns who have completed their \
             internship, so status can only be Completed or left out.",
        ),
        (
            json!({ "eligible_for_certificate": true, "status": "all" }),
            "INVALID_REQUEST: eligible_for_certificate lists interns who have completed their \
             internship, so status can only be Completed or left out.",
        ),
        (
            json!({ "eligible_for_certificate": false }),
            "INVALID_REQUEST: eligible_for_certificate can only be true (it lists only interns \
             who can be given a certificate now). Leave it out to list everyone; the opposite \
             cannot be asked for.",
        ),
    ] {
        assert_eq!(server.call(TOOL, arguments).await.error(), expected);
    }
    assert!(server.staff.seen().is_empty());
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
            json!({ "role_id": "Software Engineer" }),
            "INVALID_REQUEST: role_id must be an id: 1 to 120 letters, digits, \"-\" or \"_\", \
             as shown in the rows of the list tools. It is not a name.",
        ),
        (
            json!({ "search": "x".repeat(121) }),
            "INVALID_REQUEST: search can be at most 120 characters long; this one has 121. Use \
             a shorter text, for example one name or one word.",
        ),
        (
            json!({ "mentor": "m".repeat(121) }),
            "INVALID_REQUEST: mentor can be at most 120 characters long; this one has 121. Use \
             a shorter text, for example one name or one word.",
        ),
        (
            json!({ "mentor": "Meera\nNair" }),
            "INVALID_REQUEST: mentor must be plain text on one line, without tabs, line breaks \
             or other control characters.",
        ),
        (
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not answer cannot be asked of it.
    for (arguments, problem) in [
        (
            json!({ "without_project": true }),
            "unknown field `without_project`",
        ),
        (
            json!({ "application_id": "OL-1" }),
            "unknown field `application_id`",
        ),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "mentor": 7 }), "invalid type"),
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
}

// ---------------------------------------------------------------------------------------------
// The batch rule
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_search_without_a_batch_looks_in_every_batch() {
    let server = server().await;
    let answer = server.call(TOOL, json!({ "search": "asha" })).await.json();
    let params = server.staff.params_of("intern.list");
    assert!(params.get("batch").is_none(), "{params}");
    assert_eq!(params["search"], "asha");
    assert_eq!(
        server.staff.reads().len(),
        1,
        "no need to ask which batch is current"
    );
    assert_eq!(answer["scope"]["batch"], "all");
    assert_eq!(answer["scope"]["batch_was_default"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mentor_without_a_batch_is_looked_for_in_every_batch() {
    // "Which interns does Ishaan mentor?" names a person, like a search does. The current batch
    // is the one new applications go to and often has no interns yet: looked for there alone,
    // the answer would be an empty list.
    let server = server().await;
    let answer = server
        .call(TOOL, json!({ "mentor": "ishaan" }))
        .await
        .json();
    let params = server.staff.params_of("intern.list");
    assert!(params.get("batch").is_none(), "{params}");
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
            "batch_basis": "intern's batch",
            "schedule": "all",
            "test_mode": false
        })
    );
    assert_eq!(answer["interns"], json!([rows()[0]]));
    assert_eq!(
        answer["filters"]["mentor"],
        json!({ "name_contains": "ishaan", "interns_checked": 4, "complete": true })
    );

    // With a batch named, only that batch is read; and a search beside the mentor changes
    // nothing about that.
    for (arguments, batch) in [
        (
            json!({ "mentor": "ishaan", "batch": "Batch 1" }),
            Some("Batch 1"),
        ),
        (json!({ "mentor": "ishaan", "search": "asha" }), None),
        (json!({ "mentor": "ishaan", "batch": "all" }), None),
    ] {
        server.staff.forget();
        let reply = server.call(TOOL, arguments.clone()).await;
        assert!(!reply.is_error, "{arguments}: {}", reply.text);
        let params = server.staff.params_of("intern.list");
        assert_eq!(
            params.get("batch").and_then(Value::as_str),
            batch,
            "{arguments}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    server.staff.answer(
        "intern.list",
        Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {} } })),
    );
    // New applications go to Batch 2, where nobody has joined yet: the interns are elsewhere.
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["interns"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(answer["counts"], json!({ "statuses": [] }));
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
            "batch_hint": "Nothing matched in Batch 2, the current batch, which was used \
                           because no batch was given. To look elsewhere, pass batch with one \
                           of the names in other_batches, or batch \"all\" for every batch."
        })
    );

    // Every batch was asked for and nothing matched: there is nowhere else to look.
    let everywhere = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());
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
    let mut rows: Vec<Value> = addresses
        .iter()
        .enumerate()
        .map(|(number, address)| {
            let mut row = intern(number, "Active", Some("Meera Nair, desk 98765 43210"));
            row["application"]["email"] = json!(address);
            row
        })
        .collect();
    // What is not one address is scrubbed like any text.
    let mut odd = intern(9, "Active", None);
    odd["application"]["email"] = json!("ring 9876543210 or write to asha@example.com");
    rows.push(odd);
    server.staff.answer("intern.list", page_of(rows, 6));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let shown: Vec<&str> = answer["interns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["email"].as_str().unwrap())
        .collect();
    assert_eq!(shown[..5], addresses);
    assert_eq!(
        shown[5],
        "ring [phone removed] or write to asha@example.com"
    );
    // The mentor's name beside it is free text, and its number is masked as always.
    assert_eq!(
        answer["interns"][0]["mentor"],
        "Meera Nair, desk [phone removed]"
    );
    assert!(!reply.text.contains("98765 43210"), "{}", reply.text);
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));
}

// ---------------------------------------------------------------------------------------------
// A mentor's interns
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mentors_interns_are_found_by_reading_the_scope_and_comparing_names() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "mentor": " ISHAAN ", "batch": "Batch 1" }))
        .await;
    let answer = reply.json();

    // The staff API has no such filter. The scope is read without the status and the caller's
    // page, 100 rows at a time, and narrowed here.
    assert_eq!(
        server.staff.params_of("intern.list"),
        json!({
            "page": 1,
            "pageSize": 100,
            "batch": "Batch 1",
            "sortField": "name",
            "sortDirection": "asc"
        })
    );
    // Two of the four have this mentor; one of the two is Active, which is what is listed.
    assert_eq!(answer["interns"], json!([rows()[0]]));
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 1, "has_more": false })
    );
    // The counts are of this mentor's interns, by every status.
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [
            { "name": "Active", "count": 1 },
            { "name": "Completed", "count": 1 }
        ] })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "status": "Active",
            "mentor": { "name_contains": "ISHAAN", "interns_checked": 4, "complete": true }
        })
    );
    assert_nothing_leaked(&reply);

    // Every status of the same mentor, and a part of another mentor's name.
    let all = server
        .call(
            TOOL,
            json!({ "mentor": "ishaan rao", "batch": "Batch 1", "status": "all" }),
        )
        .await
        .json();
    assert_eq!(all["interns"], json!([rows()[0], rows()[3]]));
    assert_eq!(all["page"]["total"], 2);
    let paused = server
        .call(
            TOOL,
            json!({ "mentor": "nair", "batch": "Batch 1", "status": "Paused" }),
        )
        .await
        .json();
    assert_eq!(paused["interns"], json!([rows()[1]]));
    assert_eq!(
        paused["counts"],
        json!({ "statuses": [{ "name": "Paused", "count": 1 }] })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mentor_nobody_has_is_an_empty_list_with_the_other_batches_beside_it() {
    let server = server().await;
    // In one batch: nobody there, and the answer points at the others.
    let answer = server
        .call(TOOL, json!({ "mentor": "nobody", "batch": "Batch 2" }))
        .await
        .json();
    assert_eq!(answer["interns"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(answer["counts"], json!({ "statuses": [] }));
    assert_eq!(
        answer["filters"]["mentor"],
        json!({ "name_contains": "nobody", "interns_checked": 4, "complete": true })
    );
    assert_eq!(
        answer["scope"]["other_batches"].as_array().unwrap().len(),
        2
    );
    // Without a batch every batch was looked in, so there is nowhere else to point at.
    let everywhere = server
        .call(TOOL, json!({ "mentor": "nobody" }))
        .await
        .json();
    assert_eq!(everywhere["interns"], json!([]));
    assert_eq!(everywhere["scope"]["batch"], "all");
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());

    // An intern without a mentor matches no mentor's name, whatever is asked for.
    let empty_name = server
        .call(
            TOOL,
            json!({ "mentor": "a", "batch": "Batch 1", "status": "all" }),
        )
        .await
        .json();
    let names: Vec<&str> = empty_name["interns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        ["Asha Verma", "Rohan Mehta", "Kabir Das"],
        "not Zoya Khan"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_larger_scope_is_read_in_pages_and_the_result_is_paged_here() {
    let server = server().await;
    // 230 interns in scope. Every third has the mentor asked for: 77 of them, of which every
    // other one is Paused.
    let rows_of = |from: usize, to: usize| -> Vec<Value> {
        (from..to)
            .map(|number| {
                let mentor = if number % 3 == 0 {
                    "Meera Nair"
                } else {
                    "Ishaan Rao"
                };
                let status = if number % 2 == 0 { "Active" } else { "Paused" };
                intern(number, status, Some(mentor))
            })
            .collect()
    };
    server.staff.answer_in_turn(
        "intern.list",
        [
            page_of(rows_of(0, 100), 230),
            page_of(rows_of(100, 200), 230),
            page_of(rows_of(200, 230), 230),
        ],
    );

    let reply = server
        .call(
            TOOL,
            json!({ "mentor": "meera", "batch": "Batch 1", "role_id": "software-engineer", "page": 2, "page_size": 10 }),
        )
        .await;
    let answer = reply.json();

    // The first page on its own, then the rest in one batch, each with the same filters.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 3, "whoami, page 1, and one batch");
    let filters = |page: u64| {
        json!({
            "method": "intern.list",
            "params": {
                "page": page,
                "pageSize": 100,
                "batch": "Batch 1",
                "programId": "software-engineer",
                "sortField": "name",
                "sortDirection": "asc"
            }
        })
    };
    assert_eq!(seen[1].path, "/staff/v1/call");
    assert_eq!(seen[1].calls(), [filters(1)]);
    assert_eq!(seen[2].path, "/staff/v1/batch");
    assert_eq!(seen[2].calls(), [filters(2), filters(3)]);

    // 77 of them have the mentor (0, 3, ... 228), 39 of those are Active (0, 6, ... 228). The
    // second page of ten starts with the eleventh: number 60.
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 10, "total": 39, "has_more": true })
    );
    let listed: Vec<&str> = answer["interns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        listed,
        [
            "Intern 60",
            "Intern 66",
            "Intern 72",
            "Intern 78",
            "Intern 84",
            "Intern 90",
            "Intern 96",
            "Intern 102",
            "Intern 108",
            "Intern 114"
        ],
        "in the order the staff API sorted them"
    );
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [
            { "name": "Active", "count": 39 },
            { "name": "Paused", "count": 38 }
        ] }),
        "counted here, over this mentor's interns: the staff API's own counts are of the scope"
    );
    assert_eq!(
        answer["filters"]["mentor"],
        json!({ "name_contains": "meera", "interns_checked": 230, "complete": true })
    );
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_scope_of_more_than_500_interns_is_checked_in_part_and_the_answer_says_so() {
    let server = server().await;
    let hundred = |from: usize| -> Vec<Value> {
        (from..from + 100)
            .map(|number| {
                intern(
                    number,
                    "Active",
                    Some(if number % 50 == 0 {
                        "Meera Nair"
                    } else {
                        "Ishaan Rao"
                    }),
                )
            })
            .collect()
    };
    // 1,240 interns in scope: five pages are read and no more.
    server.staff.answer_in_turn(
        "intern.list",
        (0..5).map(|page| page_of(hundred(page * 100), 1_240)),
    );
    let answer = server
        .call(TOOL, json!({ "mentor": "Meera", "batch": "all" }))
        .await
        .json();

    let pages: Vec<u64> = server
        .staff
        .reads()
        .iter()
        .map(|read| read["params"]["page"].as_u64().unwrap())
        .collect();
    assert_eq!(pages, [1, 2, 3, 4, 5]);
    assert_eq!(
        answer["page"]["total"], 10,
        "the ten found among the 500 that were checked"
    );
    assert_eq!(
        answer["filters"]["mentor"],
        json!({
            "name_contains": "Meera",
            "interns_checked": 500,
            "complete": false,
            "interns_in_scope": 1240,
            "note": "Only the first 500 of the 1240 interns in this scope were checked for this \
                     mentor, so the list and the counts may miss some of their interns. Narrow \
                     the scope with batch, role_id, schedule or search."
        })
    );

    // Exactly 500 is all of them.
    server.staff.forget();
    server.staff.answer_in_turn(
        "intern.list",
        (0..5).map(|page| page_of(hundred(page * 100), 500)),
    );
    let answer = server
        .call(TOOL, json!({ "mentor": "Meera", "batch": "all" }))
        .await
        .json();
    assert_eq!(server.staff.reads().len(), 5);
    assert_eq!(
        answer["filters"]["mentor"],
        json!({ "name_contains": "Meera", "interns_checked": 500, "complete": true })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_the_batch_had_no_room_for_is_asked_for_again_on_its_own() {
    let server = server().await;
    let rows_of = |from: usize| -> Vec<Value> {
        (from..from + 100)
            .map(|number| intern(number, "Active", Some("Meera Nair")))
            .collect()
    };
    // Three pages. The staff API answers a batch in one piece of at most 2 MB; the read that no
    // longer fits is refused in its place, and says to ask for it alone.
    server.staff.answer_in_turn(
        "intern.list",
        [
            page_of(rows_of(0), 300),
            page_of(rows_of(100), 300),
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
            json!({ "mentor": "meera", "batch": "all", "page_size": 5 }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"]["total"], 300,
        "every page was read in the end"
    );
    assert_eq!(
        answer["filters"]["mentor"],
        json!({ "name_contains": "meera", "interns_checked": 300, "complete": true })
    );
    let seen = server.staff.seen();
    let requests: Vec<(&str, Vec<u64>)> = seen
        .iter()
        .skip(1)
        .map(|request| {
            let pages = request
                .calls()
                .iter()
                .map(|call| call["params"]["page"].as_u64().unwrap())
                .collect();
            (request.path.as_str(), pages)
        })
        .collect();
    assert_eq!(
        requests,
        [
            ("/staff/v1/call", vec![1]),
            ("/staff/v1/batch", vec![2, 3]),
            ("/staff/v1/call", vec![3])
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_of_the_scope_that_cannot_be_read_fails_the_whole_lookup() {
    let server = server().await;
    let rows: Vec<Value> = (0..100)
        .map(|number| intern(number, "Active", Some("Meera Nair")))
        .collect();
    // Half a scope would be passed off as all of a mentor's interns.
    server.staff.answer_in_turn(
        "intern.list",
        [
            page_of(rows, 150),
            Answer::refusal(
                503,
                "SERVICE_UNAVAILABLE",
                "The internship database is temporarily unavailable. Please retry.",
            ),
        ],
    );
    let reply = server
        .call(TOOL, json!({ "mentor": "meera", "batch": "all" }))
        .await;
    assert_eq!(
        reply.error(),
        "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
    );
    assert!(!reply.text.contains("Intern"), "{}", reply.text);
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

/// A role that may see interns and nothing about projects.
fn without_projects() -> Value {
    let mut who = fixture("whoami_mentor");
    who["staff"]["roleName"] = json!("Intern coordinator");
    who["staff"]["mentoring"] = json!(false);
    who["staff"]["permissions"] = json!(["interns.read"]);
    who["methods"] = json!(["program.batches", "intern.list", "warnings.overview"]);
    who
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_may_not_see_projects_is_told_so_and_shown_none() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::data(without_projects()));
    // The staff API takes the projects off every row for such a role. The stand-in sends them
    // all the same: the tool decides from who the key is, not from what arrives.
    let reply = server.call(TOOL, json!({ "batch": "Batch 1" })).await;
    let answer = reply.json();

    assert_eq!(
        answer["projects"],
        json!({ "available": false, "reason": "This needs the projects.read permission." })
    );
    let listed = answer["interns"].as_array().unwrap();
    assert_eq!(listed.len(), 4);
    for (shown, mut whole) in listed.iter().zip(rows().as_array().unwrap().clone()) {
        let row = whole.as_object_mut().unwrap();
        row.remove("projects");
        row.remove("project_count");
        assert_eq!(*shown, whole, "everything but the projects");
    }
    assert!(!reply.text.contains("project_count") && !reply.text.contains("PRJ-"));
    assert_nothing_leaked(&reply);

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
        json!({
            "tool": "list_interns",
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "projects", "reason": "This needs the projects.read permission." }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_without_the_permission_is_told_so_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let reply = server
        .call(TOOL, json!({ "search": "asha", "mentor": "ishaan" }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "interns": {
                "available": false,
                "reason": "This needs the interns.read permission."
            },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 1, "who the key is, and nothing else");
    assert!(server.staff.reads().is_empty());

    // A mentor has the permission, and the one for projects. (The staff API itself sends such a
    // role only the interns it mentors.)
    let other = self::server().await;
    other.staff.answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let listed = other.call(TOOL, json!({ "batch": "Batch 1" })).await.json();
    assert_eq!(listed["interns"], rows());
    assert!(listed.get("projects").is_none());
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
    // The key decides: no argument and no param says "test mode".
    let params = server.staff.params_of("intern.list");
    assert!(params.get("testMode").is_none(), "{params}");
}

// ---------------------------------------------------------------------------------------------
// When the staff API refuses or answers something else
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_of_the_list_is_passed_on_in_the_staff_apis_words() {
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
             for a smaller page. Ask for a smaller page_size. Narrow the list with status, \
             batch, role_id, schedule or search.",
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
        server.staff.answer("intern.list", answer);
        for arguments in [
            json!({ "batch": "all" }),
            json!({ "batch": "all", "mentor": "meera" }),
        ] {
            let reply = server.call(TOOL, arguments).await;
            assert_eq!(reply.error(), expected);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    let unreadable = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
        not read. Try again; if it keeps happening, tell an admin.";
    for data in [
        json!({}),
        json!({ "total": 4 }),
        json!({ "items": [] }),
        json!({ "items": "none", "total": 0 }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("intern.list", Answer::data(data.clone()));
        for arguments in [
            json!({ "batch": "all" }),
            json!({ "batch": "all", "mentor": "meera" }),
        ] {
            let reply = server.call(TOOL, arguments).await;
            assert_eq!(reply.error(), unreadable, "{data}");
        }
    }

    // Without its counts the list still stands, and the counts are not passed off as zero.
    let mut list = fixture("intern_list");
    list.as_object_mut().unwrap().remove("counts");
    server.staff.answer("intern.list", Answer::data(list));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["interns"], rows());
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": unreadable })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("intern_list");
    list["items"][0]["standing"] = json!("good");
    list["items"][0]["projects"] = json!({ "not": "a list" });
    list["items"][0]["mentorName"] = json!(42);
    list["items"][1]["application"] = json!(["not", "an", "object"]);
    list["items"][2]["joinedOn"] = json!(20261020);
    list["items"][3] = json!("not a row");
    list["counts"]["statuses"] = json!({ "Active": 2, "Paused": "one" });
    server.staff.answer("intern.list", Answer::data(list));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let listed = answer["interns"].as_array().unwrap();
    assert_eq!(listed.len(), 3, "what is not a row is not a row");
    assert_eq!(
        listed[0],
        json!({
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "status": "Active",
            "joined_on": "2026-10-05",
            "start_on": "2026-10-12",
            "end_on": "2027-01-11"
        }),
        "no standing, no mentor and no projects are left out, not written as none"
    );
    assert_eq!(
        listed[1]["application_id"],
        "OL-1c2d3e4f-5678-4012-b456-789012345678"
    );
    assert!(listed[1].get("name").is_none());
    assert_eq!(listed[1]["status"], "Paused");
    assert!(listed[2].get("joined_on").is_none());
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [{ "name": "Active", "count": 2 }] })
    );
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    // The four interns of the fixture, over and over: on 7, 0, 1 and 2 projects.
    let fixture_rows = fixture("intern_list")["items"].clone();
    let template = fixture_rows[0].clone();
    let ordinary: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = fixture_rows[number % 4].clone();
            row["applicationId"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
            row
        })
        .collect();
    server.staff.answer(
        "intern.list",
        Answer::data(
            json!({ "items": ordinary, "total": 50, "counts": { "statuses": { "Active": 50 } } }),
        ),
    );
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["interns"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    // The largest page there is, well within the cap; and half of it, the default page, well
    // under the size an answer aims for.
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

    // Fifty interns who are each on five projects or more with long names: the most a page of
    // ordinary rows can hold, about 49 KB. That is at the cap, so all of them or nearly all are
    // in the answer, and never more than the cap allows.
    let busiest: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = template.clone();
            row["applicationId"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
            row
        })
        .collect();
    server.staff.answer(
        "intern.list",
        Answer::data(
            json!({ "items": busiest, "total": 50, "counts": { "statuses": { "Active": 50 } } }),
        ),
    );
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    let kept = reply.json()["interns"].as_array().unwrap().len();
    assert!((45..=50).contains(&kept), "{kept}");
    assert_eq!(reply.json()["truncated"], kept < 50);
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );

    // Every name as long as its field allows, in a script of three bytes a character.
    let long: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = template.clone();
            row["applicationId"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
            row["application"]["name"] = json!("नाम ".repeat(100));
            row["mentorName"] = json!("मार्गदर्शक ".repeat(60));
            row["batch"] = json!("बैच ".repeat(100));
            for project in row["projects"].as_array_mut().unwrap() {
                project["name"] = json!("परियोजना ".repeat(60));
            }
            row
        })
        .collect();
    server.staff.answer(
        "intern.list",
        Answer::data(
            json!({ "items": long, "total": 50, "counts": { "statuses": { "Active": 50 } } }),
        ),
    );
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["interns"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Narrow the list with \
             status, batch, role_id, schedule or search."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole, and each text was cut between characters.
    let name = answer["interns"][0]["name"].as_str().unwrap();
    assert!(
        name.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{name}"
    );
    assert_eq!(
        answer["interns"][kept - 1]["application_id"],
        format!("OL-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_eq!(
        answer["interns"][0]["projects"].as_array().unwrap().len(),
        5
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

    assert_eq!(tool["title"], "List interns");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Interns page: "));
    for said in [
        "Returns one row per intern",
        "application_id",
        "Without status it lists Active interns only",
        "the batch an intern is in now",
        "with search or mentor it looks in every batch",
        "eligible_for_certificate",
        "(mentor)",
        "projects.read",
        "never returns phone numbers",
        "who has no project",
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
            "batch",
            "eligible_for_certificate",
            "mentor",
            "page",
            "page_size",
            "role_id",
            "schedule",
            "search",
            "sort_by",
            "sort_dir",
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
        json!({ "type": "string", "enum": ["Active", "Paused", "Completed", "Dropped", "all"] })
    );
    assert_eq!(
        without_description("schedule"),
        json!({ "type": "string", "enum": ["full_time", "part_time"] })
    );
    assert_eq!(
        without_description("sort_by"),
        json!({
            "type": "string",
            "enum": ["name", "email", "role", "batch", "project", "status", "joined_on"]
        })
    );
    assert_eq!(
        without_description("sort_dir"),
        json!({ "type": "string", "enum": ["asc", "desc"] })
    );
    assert_eq!(
        without_description("page_size"),
        json!({ "type": "integer", "minimum": 1, "maximum": 50 })
    );
    assert_eq!(
        without_description("page"),
        json!({ "type": "integer", "minimum": 1, "maximum": 100000 })
    );
    assert_eq!(
        without_description("eligible_for_certificate"),
        json!({ "type": "boolean" })
    );
    for text in ["batch", "role_id", "search", "mentor"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // The batch rule is said where the batch is chosen, and again for the mentor.
    let batch = properties["batch"]["description"].as_str().unwrap();
    assert!(
        batch.contains("every batch when search or mentor is given")
            && batch.contains("which may have no interns yet"),
        "{batch}"
    );
    assert!(
        properties["mentor"]["description"]
            .as_str()
            .unwrap()
            .contains("With mentor and no batch, every batch is looked in")
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixture_hides_what_the_tests_look_for() {
    let list = fixture("intern_list").to_string().to_lowercase();
    for hidden in NEVER_IN_AN_ANSWER {
        if hidden.contains('_') {
            continue; // how an answer would spell a field of the fixture; checked below
        }
        assert!(
            list.contains(&hidden.to_lowercase()),
            "{hidden} is not in the fixture, so its absence from an answer proves nothing"
        );
    }
    for field in [
        "aiscore",
        "pausedby",
        "pausedreason",
        "excusedreason",
        "mentorid",
        "accountid",
    ] {
        assert!(list.contains(field), "{field}");
    }
    assert!(list.contains("zoom.us/j/") && list.contains("join.slack.com/t/"));
}
