//! `search_applications`.

use serde_json::{Value, json};

use crate::harness::{
    Answer, TestServer, ToolReply, WHOAMI, capture_logs, fixture, http_client, json_reply,
    log_field,
};

const TOOL: &str = "search_applications";

/// A server whose stand-in knows the batches and one page of applications.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server
        .staff
        .answer("application.list", Answer::fixture("application_list"));
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field a
/// list does not show, the Zoom link, the Slack invite and the phone numbers in the free text
/// that it does show, and the ids of other people and records.
const NEVER_IN_AN_ANSWER: [&str; 17] = [
    "CANARY",
    "zoom",
    "slack",
    "98765",
    "91234",
    "203.0.113",
    "OL-dddddddd",
    "HST-",
    "NOTE-",
    "ACC-",
    "INV-",
    "PRJ-",
    "STK-",
    "linkedin",
    "github",
    "video.example.com",
    "Interview scheduled",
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

/// What the two scores of a row are out of: every answer with rows says it once.
fn score_scales() -> Value {
    json!({
        "ai_score": "0 to 10",
        "reviewer_score": "0 to 5 (the average of the reviewers' scores)"
    })
}

fn first_row() -> Value {
    json!({
        "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
        "name": "Asha Verma",
        "email": "asha.verma@example.com",
        "role": "Software Engineer Intern",
        "role_id": "software-engineer",
        "schedule": "full_time",
        "batch": "Batch 2",
        "status": "Selected",
        "applied_on": "2026-12-01",
        "status_changed_on": "2026-12-10T09:15:00.000Z",
        "college": "Example Institute of Technology, reach me on [phone removed]",
        "skills": ["React", "Node.js", "TypeScript", "MongoDB", "Python", "Docker", "meet me at [link removed]", "Git"],
        "more_skills": 2,
        "ai_score": 8.4,
        "ai_recommendation": "Strongly recommended",
        "ai_review_status": "done",
        "reviewer_score": 4.5,
        "reviewer_score_count": 2,
        "assigned_to": "Kabir Sethi",
        "bookmarked": true,
        "has_video": true,
        "has_resume": true,
        "duplicate_count": 2,
        "offer_reminder": { "expires_on": "2026-12-28T12:30:00.000Z", "reminder_sent": false }
    })
}

// ---------------------------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_lists_the_current_batch_and_says_so() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "applications": [
                first_row(),
                {
                    "application_id": "OL-1c2d3e4f-5678-4012-b456-789012345678",
                    "name": "Rohan Mehta",
                    "email": "rohan.mehta@example.com",
                    "role": "Product Design Intern",
                    "role_id": "product-design",
                    "schedule": "part_time",
                    "batch": "Batch 2",
                    "status": "Under Review",
                    "applied_on": "2026-12-14",
                    "college": "Example College of Design (group: [link removed])",
                    "skills": ["Figma", "User research"],
                    "ai_review_status": "pending",
                    "has_video": false,
                    "has_resume": true
                },
                {
                    "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
                    "name": "Zoya Khan",
                    "email": "zoya.khan@example.com",
                    "role": "Software Engineer Intern",
                    "role_id": "software-engineer",
                    "schedule": "full_time",
                    "batch": "Batch 2",
                    "status": "Applied",
                    "applied_on": "2026-12-20",
                    "ai_recommendation": "Needs manual review",
                    "ai_review_status": "manual",
                    "has_video": false,
                    "has_resume": false
                }
            ],
            "page": { "page": 1, "page_size": 20, "total": 31, "has_more": true },
            "scope": {
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "application batch",
                "schedule": "all",
                "test_mode": false
            },
            "score_scales": score_scales(),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, which batch is current, then the list of that batch.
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
                "method": "application.list",
                "params": { "page": 1, "pageSize": 20, "batch": "Batch 2" }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    let older = server.call(TOOL, json!({ "status": "Selected" })).await;
    let newer = server
        .call_modern(TOOL, json!({ "status": "Selected" }))
        .await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["applications"][0], first_row());
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_argument_becomes_the_param_the_staff_api_reads() {
    let server = server().await;
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list_counts"),
    );

    let reply = server
        .call(
            TOOL,
            json!({
                "search": "  asha ",
                "status": "Under Review",
                "role_id": " software-engineer ",
                "schedule": "part_time",
                "batch": "Batch 1",
                "assignee": "me",
                "bookmarked": true,
                "has_video": false,
                "has_resume": true,
                "skill": " React ",
                "applied_from": "2026-12-01",
                "applied_to": "2026-12-24",
                "ai_recommendation": "Strongly recommended",
                "ai_review_status": "done",
                "ai_score_min": 6,
                "ai_score_max": 9,
                "without_offer": true,
                "assignment": "to_review",
                "sort_by": "ai_score",
                "sort_dir": "asc",
                "page": 3,
                "page_size": 50,
                "include_counts": true
            }),
        )
        .await;
    assert!(!reply.is_error, "{}", reply.text);

    assert_eq!(
        server.staff.params_of("application.list"),
        json!({
            "page": 3,
            "pageSize": 50,
            "query": "asha",
            "status": "Under Review",
            "programId": "software-engineer",
            "schedule": "part_time",
            "batch": "Batch 1",
            "assignee": "me",
            "bookmarked": true,
            "video": "without",
            "aiResume": "with",
            "skill": "React",
            "dateFrom": "2026-12-01",
            "dateTo": "2026-12-24",
            "aiRecommendation": "Strongly recommended",
            "aiReviewStatus": "done",
            "aiScoreMin": 6,
            "aiScoreMax": 9,
            "withoutOffer": true,
            "assignment": "to_review",
            "sortField": "aiScore",
            "sortDirection": "asc",
            "facets": true
        })
    );
    // With a batch named, nobody had to ask which one is current.
    assert_eq!(server.staff.reads().len(), 1);
    assert_eq!(
        reply.json()["scope"],
        json!({
            "batch": "Batch 1",
            "batch_was_default": false,
            "batch_basis": "application batch",
            "schedule": "part_time",
            "test_mode": false
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_value_of_every_choice_is_sent_as_the_portal_spells_it() {
    let server = server().await;
    let cases: Vec<(&str, Value, &str, Value)> = vec![
        ("status", json!("Applied"), "status", json!("Applied")),
        (
            "status",
            json!("Under Review"),
            "status",
            json!("Under Review"),
        ),
        (
            "status",
            json!("Shortlisted"),
            "status",
            json!("Shortlisted"),
        ),
        ("status", json!("Selected"), "status", json!("Selected")),
        ("status", json!("Joined"), "status", json!("Joined")),
        ("status", json!("Rejected"), "status", json!("Rejected")),
        ("status", json!("Declined"), "status", json!("Declined")),
        ("status", json!("Withdrawn"), "status", json!("Withdrawn")),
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
        ("assignee", json!("me"), "assignee", json!("me")),
        (
            "assignee",
            json!("unassigned"),
            "assignee",
            json!("unassigned"),
        ),
        ("has_video", json!(true), "video", json!("with")),
        ("has_video", json!(false), "video", json!("without")),
        ("has_resume", json!(true), "aiResume", json!("with")),
        ("has_resume", json!(false), "aiResume", json!("without")),
        (
            "ai_recommendation",
            json!("Strongly recommended"),
            "aiRecommendation",
            json!("Strongly recommended"),
        ),
        (
            "ai_recommendation",
            json!("Recommended"),
            "aiRecommendation",
            json!("Recommended"),
        ),
        (
            "ai_recommendation",
            json!("Maybe"),
            "aiRecommendation",
            json!("Maybe"),
        ),
        (
            "ai_recommendation",
            json!("Not recommended"),
            "aiRecommendation",
            json!("Not recommended"),
        ),
        (
            "ai_recommendation",
            json!("Needs manual review"),
            "aiRecommendation",
            json!("Needs manual review"),
        ),
        (
            "ai_recommendation",
            json!("pending"),
            "aiRecommendation",
            json!("pending"),
        ),
        (
            "ai_review_status",
            json!("unreviewed"),
            "aiReviewStatus",
            json!("unreviewed"),
        ),
        (
            "ai_review_status",
            json!("pending"),
            "aiReviewStatus",
            json!("pending"),
        ),
        (
            "ai_review_status",
            json!("done"),
            "aiReviewStatus",
            json!("done"),
        ),
        (
            "ai_review_status",
            json!("manual"),
            "aiReviewStatus",
            json!("manual"),
        ),
        (
            "assignment",
            json!("handed_in"),
            "assignment",
            json!("handed_in"),
        ),
        (
            "assignment",
            json!("to_review"),
            "assignment",
            json!("to_review"),
        ),
        (
            "assignment",
            json!("Qualified"),
            "assignment",
            json!("Qualified"),
        ),
        (
            "assignment",
            json!("Not qualified"),
            "assignment",
            json!("Not qualified"),
        ),
        (
            "assignment",
            json!("On hold"),
            "assignment",
            json!("On hold"),
        ),
        (
            "sort_by",
            json!("applied_on"),
            "sortField",
            json!("appliedOn"),
        ),
        ("sort_by", json!("name"), "sortField", json!("name")),
        ("sort_by", json!("role"), "sortField", json!("program")),
        ("sort_by", json!("college"), "sortField", json!("college")),
        ("sort_by", json!("status"), "sortField", json!("status")),
        (
            "sort_by",
            json!("reviewer_score"),
            "sortField",
            json!("score"),
        ),
        ("sort_by", json!("ai_score"), "sortField", json!("aiScore")),
        ("sort_dir", json!("asc"), "sortDirection", json!("asc")),
        ("sort_dir", json!("desc"), "sortDirection", json!("desc")),
        ("ai_score_min", json!(0), "aiScoreMin", json!(0)),
        ("ai_score_max", json!(10), "aiScoreMax", json!(10)),
        ("bookmarked", json!(true), "bookmarked", json!(true)),
        ("without_offer", json!(true), "withoutOffer", json!(true)),
        ("skill", json!("Node.js"), "skill", json!("Node.js")),
        (
            "role_id",
            json!("data-analyst"),
            "programId",
            json!("data-analyst"),
        ),
        (
            "applied_from",
            json!("2026-01-31"),
            "dateFrom",
            json!("2026-01-31"),
        ),
        (
            "applied_to",
            json!("2028-02-29"),
            "dateTo",
            json!("2028-02-29"),
        ),
        ("page", json!(100_000), "page", json!(100_000)),
        ("page_size", json!(1), "pageSize", json!(1)),
    ];

    for (argument, value, param, sent) in cases {
        server.staff.forget();
        let mut arguments = json!({ "batch": "all" });
        arguments[argument] = value.clone();
        let reply = server.call(TOOL, arguments).await;
        assert!(!reply.is_error, "{argument}={value}: {}", reply.text);

        let mut expected = json!({ "page": 1, "pageSize": 20 });
        expected[param] = sent;
        assert_eq!(
            server.staff.params_of("application.list"),
            expected,
            "{argument}={value}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let long_batch = "b".repeat(121);
    let cases: Vec<(Value, &str)> = vec![
        (
            json!({ "search": "q".repeat(61) }),
            "search can be at most 60 characters long; this one has 61.",
        ),
        (
            json!({ "search": "asha\nverma" }),
            "search must be plain text on one line",
        ),
        (
            json!({ "skill": "s".repeat(81) }),
            "skill can be at most 80 characters long",
        ),
        (
            json!({ "role_id": "Software Engineer" }),
            "role_id must be an id",
        ),
        (
            json!({ "batch": long_batch }),
            "batch can be at most 120 characters long",
        ),
        (
            json!({ "batch": "Batch\t2" }),
            "batch must be plain text on one line",
        ),
        (
            json!({ "applied_from": "2026-02-30" }),
            "applied_from must be a date written as YYYY-MM-DD",
        ),
        (
            json!({ "applied_to": "yesterday" }),
            "applied_to must be a date written as YYYY-MM-DD",
        ),
        (
            json!({ "applied_from": "2026-12-24", "applied_to": "2026-12-01" }),
            "applied_from is after applied_to",
        ),
        (
            json!({ "ai_score_min": 11 }),
            "ai_score_min must be a whole number from 0 to 10.",
        ),
        (
            json!({ "ai_score_max": 11 }),
            "ai_score_max must be a whole number from 0 to 10.",
        ),
        (
            json!({ "ai_score_min": 8, "ai_score_max": 5 }),
            "ai_score_min is larger than ai_score_max",
        ),
        (
            json!({ "bookmarked": false }),
            "bookmarked can only be true",
        ),
        (
            json!({ "without_offer": false }),
            "without_offer can only be true",
        ),
        (
            json!({ "page": 0 }),
            "page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "page": 100_001 }),
            "page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "page_size": 0 }),
            "page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "page_size": 51 }),
            "page_size must be a whole number from 1 to 50.",
        ),
        // What the schema already says, and the SDK notices.
        (json!({ "status": "applied" }), "unknown variant `applied`"),
        (
            json!({ "status": "Under review" }),
            "unknown variant `Under review`",
        ),
        (
            json!({ "schedule": "fulltime" }),
            "unknown variant `fulltime`",
        ),
        (
            json!({ "sort_by": "appliedOn" }),
            "unknown variant `appliedOn`",
        ),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "limit": 5 }), "unknown field `limit`"),
        (
            json!({ "search": 5 }),
            "invalid type: integer `5`, expected a string",
        ),
        (
            json!({ "page": "2" }),
            "invalid type: string \"2\", expected u32",
        ),
        (
            json!({ "page_size": 20.5 }),
            "invalid type: floating point `20.5`, expected u32",
        ),
        (
            json!({ "ai_score_min": -1 }),
            "invalid value: integer `-1`, expected u32",
        ),
        (
            json!({ "bookmarked": "yes" }),
            "invalid type: string \"yes\", expected a boolean",
        ),
    ];

    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        let text = reply.error();
        assert!(text.starts_with("INVALID_REQUEST: "), "{arguments}: {text}");
        assert!(text.contains(expected), "{arguments}: {text}");
        assert!(
            server.staff.seen().is_empty(),
            "{arguments}: something was sent to the staff API"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// The batch rule
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_query_without_a_batch_searches_every_batch() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "search": "asha" })).await;

    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": "application.list",
            "params": { "page": 1, "pageSize": 20, "query": "asha" }
        })],
        "no batch is sent, and nobody asked which batch is current"
    );
    assert_eq!(
        reply.json()["scope"],
        json!({
            "batch": "all",
            "batch_was_default": false,
            "batch_basis": "application batch",
            "schedule": "all",
            "test_mode": false
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn all_is_every_batch_and_a_name_is_that_batch() {
    let server = server().await;

    for all in ["all", "ALL", " All "] {
        server.staff.forget();
        let reply = server.call(TOOL, json!({ "batch": all })).await;
        assert_eq!(
            server.staff.params_of("application.list"),
            json!({ "page": 1, "pageSize": 20 }),
            "{all:?}"
        );
        assert_eq!(reply.json()["scope"]["batch"], "all");
        assert_eq!(reply.json()["scope"]["batch_was_default"], false);
    }

    server.staff.forget();
    let reply = server
        .call(
            TOOL,
            json!({ "batch": " Winter cohort ", "search": "zoya" }),
        )
        .await;
    assert_eq!(
        server.staff.params_of("application.list"),
        json!({ "page": 1, "pageSize": 20, "query": "zoya", "batch": "Winter cohort" })
    );
    assert_eq!(reply.json()["scope"]["batch"], "Winter cohort");
    assert_eq!(reply.json()["scope"]["batch_was_default"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list_empty"),
    );

    let reply = server.call(TOOL, json!({ "status": "Joined" })).await;
    assert_eq!(
        reply.json(),
        json!({
            "applications": [],
            "page": { "page": 1, "page_size": 20, "total": 0, "has_more": false },
            "score_scales": score_scales(),
            "scope": {
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "application batch",
                "schedule": "all",
                "test_mode": false,
                "other_batches": [
                    { "name": "Batch 1", "applicants": 240, "interns": 12 },
                    { "name": "Winter cohort", "applicants": 0, "interns": 4 }
                ],
                "batch_hint": "Nothing matched in Batch 2, the current batch, which was used because no batch was given. To look elsewhere, pass batch with one of the names in other_batches, or batch \"all\" for every batch."
            },
            "truncated": false
        })
    );
    // The batches came from the one reply that also named the current batch.
    let methods: Vec<String> = server
        .staff
        .reads()
        .iter()
        .map(|read| read["method"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(methods, ["program.batches", "application.list"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_a_named_batch_says_whether_that_batch_exists() {
    let server = server().await;
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list_empty"),
    );

    let misspelt = server
        .call(TOOL, json!({ "batch": "Batch 9" }))
        .await
        .json();
    assert_eq!(
        misspelt["scope"]["batch_hint"],
        "There is no batch named \"Batch 9\". To look elsewhere, pass batch with one of the names in other_batches, or batch \"all\" for every batch."
    );
    assert_eq!(
        misspelt["scope"]["other_batches"],
        json!([
            { "name": "Batch 1", "applicants": 240, "interns": 12 },
            { "name": "Batch 2", "applicants": 31, "interns": 0, "current": true },
            { "name": "Winter cohort", "applicants": 0, "interns": 4 }
        ])
    );

    let real = server
        .call(TOOL, json!({ "batch": "Batch 1" }))
        .await
        .json();
    assert_eq!(
        real["scope"]["batch_hint"],
        "Nothing matched in Batch 1. To look elsewhere, pass batch with one of the names in other_batches, or batch \"all\" for every batch."
    );
    assert_eq!(real["scope"]["other_batches"].as_array().unwrap().len(), 2);

    // Every batch was searched and nothing matched: there is no other batch to point at.
    let everywhere = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());
    assert_eq!(everywhere["page"]["total"], 0);
}

// ---------------------------------------------------------------------------------------------
// Counts and paging
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn counts_come_only_when_asked_for() {
    let server = server().await;

    let plain = server.call(TOOL, json!({})).await.json();
    assert!(plain.get("counts").is_none());
    let params = server.staff.params_of("application.list");
    assert!(params.get("facets").is_none(), "{params}");

    // `false` is the same as leaving it out.
    server.staff.forget();
    let off = server
        .call(TOOL, json!({ "include_counts": false }))
        .await
        .json();
    assert!(off.get("counts").is_none());
    assert!(
        server
            .staff
            .params_of("application.list")
            .get("facets")
            .is_none()
    );

    server.staff.forget();
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list_counts"),
    );
    let reply = server
        .call(TOOL, json!({ "include_counts": true, "page_size": 1 }))
        .await;
    assert_eq!(
        server.staff.params_of("application.list"),
        json!({ "page": 1, "pageSize": 1, "batch": "Batch 2", "facets": true })
    );
    let counted = reply.json();
    assert_eq!(
        counted["counts"],
        json!({
            // Each breakdown is a list with the largest count first.
            "statuses": [
                { "name": "Applied", "count": 12 },
                { "name": "Under Review", "count": 6 },
                { "name": "Shortlisted", "count": 5 },
                { "name": "Selected", "count": 4 },
                { "name": "Rejected", "count": 3 },
                { "name": "Withdrawn", "count": 1 }
            ],
            "schedules": [
                { "name": "full_time", "count": 22 },
                { "name": "part_time", "count": 9 }
            ],
            "roles": [
                { "role_id": "software-engineer", "count": 19 },
                { "role_id": "product-design", "count": 8 },
                { "role_id": "data-analyst", "count": 4 }
            ],
            "ai_recommendations": [
                { "name": "Recommended", "count": 11 },
                { "name": "Maybe", "count": 9 },
                { "name": "Not recommended", "count": 5 },
                { "name": "Strongly recommended", "count": 4 },
                { "name": "Needs manual review", "count": 1 }
            ],
            "ai_pending": 1,
            "with_video": 14,
            "bookmarked": 3,
            "top_skills": [
                { "name": "React", "count": 18 },
                { "name": "Python", "count": 16 },
                { "name": "JavaScript", "count": 15 },
                { "name": "Node.js", "count": 12 },
                { "name": "SQL", "count": 11 },
                { "name": "Figma", "count": 8 },
                { "name": "TypeScript", "count": 8 },
                { "name": "MongoDB", "count": 7 },
                { "name": "Java", "count": 6 },
                { "name": "Docker", "count": 5 },
                { "name": "Git", "count": 5 },
                { "name": "call [phone removed]", "count": 4 },
                { "name": "AWS", "count": 4 },
                { "name": "Rust", "count": 3 },
                { "name": "Go", "count": 3 }
            ]
        })
    );
    assert_eq!(counted["applications"].as_array().unwrap().len(), 1);
    assert_eq!(
        counted["page"],
        json!({ "page": 1, "page_size": 1, "total": 31, "has_more": true })
    );
    assert_nothing_leaked(&reply);

    // Counts were asked for and the staff API sent none: an error, not "no counts".
    server
        .staff
        .answer("application.list", Answer::fixture("application_list"));
    let missing = server.call(TOOL, json!({ "include_counts": true })).await;
    assert!(missing.error().starts_with("UPSTREAM_ERROR: "));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn paging_follows_what_was_asked_for() {
    let server = server().await;

    let second = server
        .call(TOOL, json!({ "page": 2, "page_size": 10 }))
        .await
        .json();
    assert_eq!(
        server.staff.params_of("application.list"),
        json!({ "page": 2, "pageSize": 10, "batch": "Batch 2" })
    );
    assert_eq!(
        second["page"],
        json!({ "page": 2, "page_size": 10, "total": 31, "has_more": true })
    );

    let last = server
        .call(TOOL, json!({ "page": 4, "page_size": 10 }))
        .await
        .json();
    assert_eq!(
        last["page"],
        json!({ "page": 4, "page_size": 10, "total": 31, "has_more": false })
    );
    let exactly = server
        .call(TOOL, json!({ "page": 1, "page_size": 31 }))
        .await
        .json();
    assert_eq!(exactly["page"]["has_more"], false);
}

// ---------------------------------------------------------------------------------------------
// Email addresses and scores
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_email_address_is_shown_whole_whatever_it_is_made_of() {
    let server = server().await;
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list_addresses"),
    );
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let emails: Vec<&str> = answer["applications"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["email"].as_str().unwrap())
        .collect();
    assert_eq!(
        emails,
        [
            // A college's address made of an enrolment number, a personal one with a mobile
            // number in it, and an address at a meeting service: each is one address, and is
            // shown as it is. Scrubbed like free text they came out with "[phone removed]" or
            // "[link removed]" in them, the same for everyone from one college, and no tool
            // could show or look up that person's address.
            "9876543210@example.com",
            "ravi.9876543210@example.com",
            "9234567890@mail.example.org",
            "ravi_9876543210@example.com",
            "ravi+919876543210@example.com",
            "not-a-real-mailbox@zoom.us",
            // What is not one address is scrubbed like any text, in that field too.
            "ring [phone removed] or write to asha@example.com",
            "asha@example.com [link removed]",
        ]
    );
    // Every other field of the same rows is scrubbed as always.
    assert_eq!(
        answer["applications"][0]["college"],
        "Example Engineering College, WhatsApp [phone removed]"
    );
    for hidden in [
        "CANARY",
        "HIDDEN",
        "91234",
        "slack",
        "zoom.us/",
        "203.0.113",
    ] {
        assert!(!reply.text.contains(hidden), "{hidden}: {}", reply.text);
    }
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));

    // And the address a list shows is the address get_applicant finds the person by.
    server.staff.forget();
    let found = server
        .call(
            "get_applicant",
            json!({ "email": "9876543210@example.com", "sections": ["status"] }),
        )
        .await;
    assert_eq!(
        server.staff.params_of("application.list")["query"],
        "9876543210@example.com"
    );
    // (The stand-in has no such application to open; the search found exactly one.)
    assert!(found.error().starts_with("FORBIDDEN: "), "{}", found.text);
    assert_eq!(
        server.staff.reads()[1]["params"]["id"],
        "OL-a0000000-0000-4000-8000-000000000001"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_text_argument_is_measured_the_way_the_staff_api_measures_it() {
    let server = server().await;
    // The staff API counts UTF-16 units: a character outside the basic plane counts as two.
    // Thirty of them are 60 units and pass; thirty-one are refused here, in this tool's words,
    // and not by the staff API in words about a param the caller never named.
    let fits = "𝒜".repeat(30);
    let reply = server.call(TOOL, json!({ "search": fits })).await;
    assert!(!reply.is_error, "{}", reply.text);
    assert_eq!(server.staff.params_of("application.list")["query"], fits);

    server.staff.forget();
    let reply = server.call(TOOL, json!({ "search": "𝒜".repeat(31) })).await;
    assert_eq!(
        reply.error(),
        "INVALID_REQUEST: search can be at most 60 characters long; this one has 62 (an emoji or \
         a rare character counts as two). Use a shorter text, for example one name or one word."
    );
    assert!(server.staff.seen().is_empty());
    // Sixty characters of any ordinary script are sixty.
    for query in ["न".repeat(60), "q".repeat(60), "語".repeat(60)] {
        assert!(!server.call(TOOL, json!({ "search": query })).await.is_error);
    }
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_without_the_permission_is_told_so_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));

    let reply = server
        .call(TOOL, json!({ "search": "asha", "include_counts": true }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "applications": {
                "available": false,
                "reason": "This needs the applications.read permission."
            },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 1, "who the key is, and nothing else");
    assert_eq!(seen[0].path, "/staff/v1/whoami");
    assert!(server.staff.reads().is_empty());

    // A reviewer has the permission and gets the list. (Another key on another server: who the
    // first key is stays remembered for 30 seconds.)
    let other = self::server().await;
    other
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let listed = other.call(TOOL, json!({})).await.json();
    assert_eq!(listed["applications"].as_array().unwrap().len(), 3);
    // The deadline of an open offer is shown as the staff API sends it: it is the staff API
    // that leaves it out for anyone but an admin.
    assert_eq!(listed["applications"][0], first_row());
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
    let params = server.staff.params_of("application.list");
    assert!(params.get("testMode").is_none(), "{params}");

    let refused = server.call(TOOL, json!({ "test_mode": false })).await;
    assert!(refused.error().contains("unknown field `test_mode`"));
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
                400,
                "INVALID_REQUEST",
                "Choose a valid application date range.",
            ),
            "INVALID_REQUEST: Choose a valid application date range.",
        ),
        (
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The result is too large. Narrow by batch or schedule, or ask for a smaller page.",
            ),
            "RESPONSE_TOO_LARGE: The result is too large. Narrow by batch or schedule, or ask for a smaller page. Ask for a smaller page_size. Narrow the search with status, role_id, schedule, batch or search.",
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
        server.staff.answer("application.list", answer);
        let reply = server.call(TOOL, json!({ "batch": "all" })).await;
        assert_eq!(reply.error(), expected);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    let unreadable = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
        not read. Try again; if it keeps happening, tell an admin.";
    for data in [
        json!({}),
        json!({ "total": 31 }),
        json!({ "items": [] }),
        json!({ "items": "none", "total": 0 }),
        json!({ "items": [], "total": "many" }),
        json!([]),
        json!(null),
        json!("nothing"),
    ] {
        server
            .staff
            .answer("application.list", Answer::data(data.clone()));
        let reply = server.call(TOOL, json!({ "batch": "all" })).await;
        assert_eq!(reply.error(), unreadable, "{data}");
    }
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
        .unwrap();

    assert_eq!(tool["title"], "Search and filter applications");
    let description = tool["description"].as_str().unwrap();
    assert!(
        description.starts_with("Applications page: "),
        "{description}"
    );
    assert!(description.contains("applications.read"), "{description}");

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
            "ai_recommendation",
            "ai_review_status",
            "ai_score_max",
            "ai_score_min",
            "applied_from",
            "applied_to",
            "assignee",
            "assignment",
            "batch",
            "bookmarked",
            "has_resume",
            "has_video",
            "include_counts",
            "page",
            "page_size",
            "role_id",
            "schedule",
            "search",
            "skill",
            "sort_by",
            "sort_dir",
            "status",
            "without_offer",
        ]
    );
    for (name, property) in properties {
        assert!(
            property["description"]
                .as_str()
                .is_some_and(|text| text.len() > 20),
            "{name} needs a description a model can act on"
        );
        assert!(property["type"].is_string(), "{name}: {property}");
    }
    assert_eq!(
        properties["status"]["enum"],
        json!([
            "Applied",
            "Under Review",
            "Shortlisted",
            "Selected",
            "Joined",
            "Rejected",
            "Declined",
            "Withdrawn"
        ])
    );
    assert_eq!(
        properties["ai_recommendation"]["enum"],
        json!([
            "Strongly recommended",
            "Recommended",
            "Maybe",
            "Not recommended",
            "Needs manual review",
            "pending"
        ])
    );
    assert_eq!(
        properties["assignment"]["enum"],
        json!([
            "handed_in",
            "to_review",
            "Qualified",
            "Not qualified",
            "On hold"
        ])
    );
    assert_eq!(
        properties["sort_by"]["enum"],
        json!([
            "applied_on",
            "name",
            "role",
            "college",
            "status",
            "reviewer_score",
            "ai_score"
        ])
    );
    // The two scores are on different scales, and the tool says so where a model reads it.
    for said in [
        "ai_score is 0 to 10",
        "reviewer_score, the reviewers' average, is 0 to 5",
        "People who joined are counted in the batch they joined",
        "use get_applicant for one person",
    ] {
        assert!(description.contains(said), "{said}: {description}");
    }
    assert!(
        !description.contains("applied in"),
        "the batch is not the batch a person applied in: {description}"
    );
    let batch = properties["batch"]["description"].as_str().unwrap();
    for said in [
        "The batch the applications are in now",
        "until the person joins or an admin moves them",
        "not \"everyone who applied in that batch\"",
    ] {
        assert!(batch.contains(said), "{said}: {batch}");
    }
    assert!(
        properties["sort_by"]["description"]
            .as_str()
            .unwrap()
            .contains("reviewer_score is the reviewers' average (0 to 5)")
    );
    assert_eq!(
        properties["page_size"],
        json!({
            "type": "integer",
            "minimum": 1,
            "maximum": 50,
            "description": "Rows per page, 1 to 50. Left out: 20."
        })
    );
    assert_eq!(properties["ai_score_min"]["minimum"], 0);
    assert_eq!(properties["ai_score_min"]["maximum"], 10);
    assert_eq!(properties["bookmarked"]["type"], "boolean");
}

// ---------------------------------------------------------------------------------------------
// The log line
// ---------------------------------------------------------------------------------------------

// The default runtime has one thread, which is what `capture_logs` needs.
#[tokio::test]
async fn each_call_logs_one_line_of_numbers_and_never_a_piece_of_data() {
    let (logs, _guard) = capture_logs();
    let server = server().await;
    let tag = {
        use sha2::{Digest, Sha256};
        Sha256::digest(server.key.as_bytes())
            .iter()
            .take(6)
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    };

    // First call: who the key is, the batches, the list. Nothing was cached.
    let first = server
        .call(TOOL, json!({ "search": "", "status": "Selected" }))
        .await;
    assert!(!first.is_error);
    // Second call: only the list.
    let second = server.call(TOOL, json!({ "status": "Selected" })).await;
    // Third call: an argument that is refused before anything is read.
    let refused = server.call(TOOL, json!({ "page_size": 500 })).await;
    assert!(refused.is_error);

    let lines = logs.tool_calls();
    assert_eq!(lines.len(), 3, "{lines:#?}");
    for line in &lines {
        assert!(
            line.starts_with("INFO olentra_admin_mcp::server:"),
            "{line}"
        );
        assert_eq!(log_field(line, "tool"), TOOL, "{line}");
        assert_eq!(log_field(line, "key"), tag, "{line}");
        assert!(
            log_field(line, "total_us").parse::<u64>().unwrap() > 0,
            "{line}"
        );
    }

    assert_eq!(log_field(&lines[0], "status"), "ok");
    assert_eq!(log_field(&lines[0], "upstream_calls"), "3");
    assert_eq!(log_field(&lines[0], "cache_hit"), "false");
    assert_eq!(
        log_field(&lines[0], "bytes_out"),
        first.text.len().to_string()
    );
    let bytes_in: u64 = log_field(&lines[0], "bytes_in").parse().unwrap();
    assert!(bytes_in > 4_000, "three replies were read: {bytes_in}");
    let upstream_us: u64 = log_field(&lines[0], "upstream_us").parse().unwrap();
    let shape_us: u64 = log_field(&lines[0], "shape_us").parse().unwrap();
    let total_us: u64 = log_field(&lines[0], "total_us").parse().unwrap();
    assert!(upstream_us > 0 && shape_us > 0, "{}", lines[0]);
    assert!(
        upstream_us <= total_us && shape_us <= total_us,
        "{}",
        lines[0]
    );

    assert_eq!(log_field(&lines[1], "status"), "ok");
    assert_eq!(log_field(&lines[1], "upstream_calls"), "1");
    assert_eq!(log_field(&lines[1], "cache_hit"), "true");
    assert_eq!(
        log_field(&lines[1], "bytes_out"),
        second.text.len().to_string()
    );

    assert_eq!(log_field(&lines[2], "status"), "tool_error");
    assert_eq!(log_field(&lines[2], "upstream_calls"), "0");
    assert_eq!(log_field(&lines[2], "upstream_us"), "0");
    assert_eq!(log_field(&lines[2], "bytes_in"), "0");

    // Nothing that was logged, by this crate or by the SDK, holds the key, the address of the
    // staff API, an argument or a piece of an answer.
    let staff_address = server
        .staff
        .base_url
        .trim_start_matches("http://")
        .to_owned();
    let staff_port = format!(":{}", staff_address.rsplit(':').next().unwrap());
    for line in logs.all() {
        for secret in [
            server.key.as_str(),
            "osk_",
            "Bearer",
            staff_address.as_str(),
            staff_port.as_str(),
            "127.0.0.1",
            "/staff/v1",
            "Asha",
            "Selected",
            "example.com",
            "CANARY",
            "Batch 2",
        ] {
            assert!(
                !line.contains(secret),
                "{secret:?} is in a log line: {line}"
            );
        }
    }
}

#[tokio::test]
async fn a_failure_of_the_staff_api_is_logged_without_saying_where_it_is() {
    let (logs, _guard) = capture_logs();
    // Nothing listens there.
    let free_port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let server = TestServer::start_with(|config| {
        config.staff_api_url = format!("http://127.0.0.1:{free_port}");
    })
    .await;

    let reply = server.call("whoami", json!({})).await;
    assert!(reply.error().starts_with("STAFF_API_UNAVAILABLE: "));

    let all = logs.all();
    let call = logs.tool_calls().pop().unwrap();
    assert_eq!(log_field(&call, "status"), "tool_error");
    assert_eq!(
        log_field(&call, "upstream_calls"),
        "2",
        "the first try and one more"
    );
    assert!(
        all.iter().any(
            |line| line.starts_with("WARN olentra_admin_mcp::staff_api:")
                && line.contains("code=STAFF_API_UNAVAILABLE")
        ),
        "{all:#?}"
    );
    for line in &all {
        assert!(!line.contains(&format!(":{free_port}")), "{line}");
        assert!(!line.contains("127.0.0.1"), "{line}");
        assert!(!line.contains(&server.key), "{line}");
    }
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let list = fixture("application_list").to_string().to_lowercase();
    for hidden in NEVER_IN_AN_ANSWER {
        if hidden == "STK-" {
            continue; // the key's id is in the whoami fixtures
        }
        assert!(
            list.contains(&hidden.to_lowercase()),
            "{hidden} is not in the fixture, so its absence from an answer proves nothing"
        );
    }
    assert!(fixture("whoami_admin").to_string().contains("STK-"));
}
