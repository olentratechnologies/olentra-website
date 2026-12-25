//! `find_interns_needing_work`.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "find_interns_needing_work";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";

/// A server whose stand-in knows the batches, the Assign tab's suggestions (one page of the
/// interns without an active project, and one of everyone for the join) and the overview that
/// lists who has no open tasks. The fixtures hold everything the handlers send: the tool must
/// not pass on what a list does not show, whatever it is sent.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server.staff.answer(
        "assignment.suggest",
        Answer::fixture("needing_work__assignment_suggest"),
    );
    server.staff.answer_when(
        "assignment.suggest",
        json!({ "filter": "all" }),
        Answer::fixture("needing_work__assignment_suggest_all"),
    );
    server.staff.answer(
        "warnings.overview",
        Answer::fixture("needing_work__warnings_overview"),
    );
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (the skills taken from a resume, the alternatives, every intern the library was
/// matched for who is not on the list), and the Zoom link, the Slack invite and the phone number
/// in the texts that are.
const NEVER_IN_AN_ANSWER: [&str; 10] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack.com",
    "98765",
    "INT-",
    "from resume",
    "resume_skills",
    "task_due",
    "alternatives",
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

/// The reads of each request after the one for who the key is: its path and its methods.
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
                .map(|call| call["method"].as_str().unwrap().to_owned())
                .collect();
            (request.path.clone(), reads)
        })
        .collect()
}

const NO_ACTIVE_PROJECT: &str = "Active interns with no active project: they are on no \
    unfinished project where they still have a task that is not approved (or no task yet), and \
    no library project is being set up for them.";
const LOW_WORKLOAD: &str = "Active interns with 2 or fewer tasks that are not approved yet, \
    whatever projects they are on.";
const NO_OPEN_TASKS: &str = "Active interns whose internship has started and who have no task in \
    Todo, In progress or Changes requested. Work that was handed in and waits for review does \
    not count as open here, though open_tasks counts it.";

/// The three interns of the suggestions page: one with 8 of her 10 skills and a project that
/// fits, one whose project would be shortened, one for whom nothing fits.
fn suggested() -> Value {
    json!([
        {
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "open_tasks": 0,
            "has_active_project": false,
            "start_on": "2026-10-12",
            "end_on": "2027-01-11",
            "skills": [
                "React", "Node.js", "TypeScript", "PostgreSQL", "REST APIs", "Git", "Docker",
                "Testing"
            ],
            "more_skills": 2,
            "ready_for_project": true,
            "best_match": {
                "library_project_id": "LIB-7a1b2c3d-4e5f-4a6b-8c7d-000000000001",
                "title": "Inventory dashboard with React and Node.js",
                "match_score": 86,
                "why": [
                    "Matches React, Node.js, PostgreSQL (3 of 3 required)",
                    "Also TypeScript",
                    "0 open tasks",
                    "Fits 18 days left",
                    "Used 1 of 3 this batch"
                ],
                "start_on": "2026-12-25",
                "due_on": "2027-01-08"
            },
            "other_matches": 2
        },
        {
            "application_id": "OL-3e4f5061-7890-4234-9678-901234567890",
            "name": "Kabir Das",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "part_time",
            "open_tasks": 1,
            "has_active_project": false,
            "start_on": "2026-11-02",
            "end_on": "2027-01-11",
            "skills": ["Python", "LLMs & prompting"],
            "ready_for_project": true,
            "best_match": {
                "library_project_id": "LIB-7a1b2c3d-4e5f-4a6b-8c7d-000000000002",
                "title": "Support chatbot (demo on [link removed])",
                "match_score": 64,
                "why": [
                    "Matches Python (1 of 2 required)",
                    "Also LLMs & prompting",
                    "Missing Slack bots [link removed]",
                    "1 open task",
                    "Shortened to fit 18 days left",
                    "Used 0 of 2 this batch"
                ],
                "start_on": "2026-12-25",
                "due_on": "2027-01-11",
                "shortened": true
            },
            "other_matches": 0
        },
        {
            "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
            "name": "Zoya Khan, ph [phone removed]",
            "role_id": "product-design",
            "batch": "Batch 1",
            "schedule": "part_time",
            "open_tasks": 2,
            "has_active_project": false,
            "start_on": "2026-10-26",
            "skills": [],
            "ready_for_project": false,
            "no_match": "Not for this intern's role."
        }
    ])
}

/// The three interns without open tasks. The library was matched for the first two: one has a
/// project that fits, for the other nothing does. The third is not among those it was matched
/// for, so nothing is said about a match of theirs.
fn without_open_tasks() -> Value {
    json!([
        {
            "application_id": "OL-4f506172-8901-4345-a789-012345678901",
            "name": "Dev Malhotra",
            "email": "dev.malhotra@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "mentor": "Ishaan Rao (desk [phone removed])",
            "open_tasks": 2,
            "has_active_project": true,
            "start_on": "2026-10-12",
            "end_on": "2027-01-11",
            "skills": ["JavaScript", "HTML & CSS"],
            "ready_for_project": false,
            "best_match": {
                "library_project_id": "LIB-7a1b2c3d-4e5f-4a6b-8c7d-000000000003",
                "title": "Landing page rebuild (brief on [link removed])",
                "match_score": 58,
                "why": [
                    "Matches JavaScript, HTML & CSS (2 of 3 required)",
                    "Missing React",
                    "2 open tasks",
                    "Fits 18 days left",
                    "Used 2 of 3 this batch"
                ],
                "start_on": "2026-12-25",
                "due_on": "2027-01-08"
            },
            "other_matches": 1
        },
        {
            "application_id": "OL-5a617283-9012-4456-b890-123456789012",
            "name": "Nisha Rao",
            "email": "nisha.rao@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "batch": "Winter cohort",
            "schedule": "part_time",
            "mentor": "Meera Nair",
            "open_tasks": 0,
            "has_active_project": false,
            "start_on": "2026-11-16",
            "end_on": "2027-02-15",
            "skills": ["Figma"],
            "ready_for_project": true,
            "no_match": "Every suitable project is used up for this batch. Ask on [link removed]"
        },
        {
            "application_id": "OL-6b728394-0123-4567-8901-234567890123",
            "name": "Tara Singh",
            "email": "tara.singh@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "schedule": "full_time"
        }
    ])
}

/// The same three as a role sees them that may not see projects: who they are, and no more.
fn without_open_tasks_alone() -> Value {
    let mut rows = without_open_tasks();
    for row in rows.as_array_mut().unwrap() {
        let row = row.as_object_mut().unwrap();
        row.retain(|name, _| {
            [
                "application_id",
                "name",
                "email",
                "role",
                "role_id",
                "schedule",
                "mentor",
            ]
            .contains(&name.as_str())
        });
    }
    rows
}

fn library() -> Value {
    json!({ "approved_projects": 12, "approved_solo_projects": 9 })
}

fn no_suitable_project() -> Value {
    json!({
        "interns": 1,
        "their_skills": [
            { "name": "Figma", "count": 1 },
            { "name": "UI/UX", "count": 1 }
        ],
        "reasons": [{ "reason": "Not for this intern's role.", "count": 1 }]
    })
}

// ---------------------------------------------------------------------------------------------
// The three needs
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_lists_the_interns_without_an_active_project_in_the_current_batch() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "interns": suggested(),
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "filters": { "need": "no_active_project", "need_means": NO_ACTIVE_PROJECT },
            "match_score_out_of": 100,
            "library": library(),
            "no_suitable_project": no_suitable_project(),
            "scope": {
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "intern's batch",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, which batch is current, then the Assign tab's own read with its own
    // filter. Nothing but a suggestion is asked for.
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
                "method": "assignment.suggest",
                "params": {
                    "view": "solo",
                    "filter": "without",
                    "batch": "Batch 2",
                    "page": 1,
                    "pageSize": 25
                }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    for arguments in [
        json!({ "batch": "Batch 1" }),
        json!({ "batch": "Batch 1", "need": "no_open_tasks" }),
    ] {
        let older = server.call(TOOL, arguments.clone()).await;
        let newer = server.call_modern(TOOL, arguments).await;
        assert_eq!(older.text, newer.text);
        assert!(!older.is_error, "{}", older.text);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_argument_becomes_the_param_the_staff_api_reads() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({
                "need": "low_workload",
                "batch": " Batch 1 ",
                "role_id": " software-engineer ",
                "page": 3,
                "page_size": 50
            }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        server.staff.params_of("assignment.suggest"),
        json!({
            "view": "solo",
            "filter": "low",
            "batch": "Batch 1",
            "programId": "software-engineer",
            "page": 3,
            "pageSize": 50
        })
    );
    // With a batch named, nobody had to ask which one is current.
    assert_eq!(server.staff.reads().len(), 1);
    assert_eq!(
        answer["filters"],
        json!({
            "need": "low_workload",
            "need_means": LOW_WORKLOAD,
            "role_id": "software-engineer"
        })
    );
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 1",
            "batch_was_default": false,
            "batch_basis": "intern's batch",
            "test_mode": false
        })
    );
    // The staff API pages this list itself: the page block is what it says of its total.
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 3, "has_more": false })
    );

    // Every batch: no batch is sent. And every need is the filter the Assign tab has for it.
    for (need, filter) in [
        (json!("no_active_project"), "without"),
        (json!("low_workload"), "low"),
    ] {
        server.staff.forget();
        let answer = server
            .call(TOOL, json!({ "need": need, "batch": "all" }))
            .await
            .json();
        assert_eq!(
            server.staff.params_of("assignment.suggest"),
            json!({ "view": "solo", "filter": filter, "page": 1, "pageSize": 25 })
        );
        assert_eq!(answer["scope"]["batch"], "all");
        assert_eq!(answer["filters"]["need"], need);
    }

    // A value outside the list is refused by its schema, before the tool runs.
    server.staff.forget();
    for need in ["without", "low", "all", "No_active_project", "in_no_team"] {
        let reply = server.call(TOOL, json!({ "need": need })).await;
        assert!(
            reply.error().starts_with("INVALID_REQUEST: ")
                && reply.text.contains("unknown variant"),
            "{need}: {}",
            reply.text
        );
    }
    assert!(server.staff.seen().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interns_without_open_tasks_come_from_the_overview_with_the_library_joined_on() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "need": "no_open_tasks", "batch": "Batch 1" }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "interns": without_open_tasks(),
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "filters": {
                "need": "no_open_tasks",
                "need_means": NO_OPEN_TASKS,
                "complete": true
            },
            "match_score_out_of": 100,
            "library_match": { "interns_matched": 4, "complete": true },
            "library": library(),
            "scope": {
                "batch": "Batch 1",
                "batch_was_default": false,
                "batch_basis": "intern's batch",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // One batch: who has no open tasks, and what the library holds for everyone in the scope,
    // 100 at a time. Each read with only the params it has.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2, "who the key is, and one batch");
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({ "method": "warnings.overview", "params": { "batch": "Batch 1" } }),
            json!({
                "method": "assignment.suggest",
                "params": {
                    "view": "solo",
                    "filter": "all",
                    "batch": "Batch 1",
                    "page": 1,
                    "pageSize": 100
                }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interns_without_open_tasks_are_narrowed_to_a_role_and_paged_here() {
    let server = server().await;
    // The overview has no filter by role: the rows are compared here. The library is asked
    // for that role only.
    let answer = server
        .call(
            TOOL,
            json!({ "need": "no_open_tasks", "batch": "all", "role_id": "software-engineer" }),
        )
        .await
        .json();
    assert_eq!(
        answer["interns"],
        json!([without_open_tasks()[0], without_open_tasks()[2]])
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 2, "has_more": false })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "need": "no_open_tasks",
            "need_means": NO_OPEN_TASKS,
            "role_id": "software-engineer",
            "complete": true
        })
    );
    assert_eq!(server.staff.params_of("warnings.overview"), json!({}));
    assert_eq!(
        server.staff.params_of("assignment.suggest"),
        json!({
            "view": "solo",
            "filter": "all",
            "programId": "software-engineer",
            "page": 1,
            "pageSize": 100
        })
    );

    // The list is whole here, so its pages are cut here.
    let second = server
        .call(
            TOOL,
            json!({ "need": "no_open_tasks", "batch": "all", "page": 2, "page_size": 2 }),
        )
        .await
        .json();
    assert_eq!(second["interns"], json!([without_open_tasks()[2]]));
    assert_eq!(
        second["page"],
        json!({ "page": 2, "page_size": 2, "total": 3, "has_more": false })
    );
    let first = server
        .call(
            TOOL,
            json!({ "need": "no_open_tasks", "batch": "all", "page_size": 2 }),
        )
        .await
        .json();
    assert_eq!(
        first["page"],
        json!({ "page": 1, "page_size": 2, "total": 3, "has_more": true })
    );

    // A role nobody on the list has: an empty list, with the count of the whole scope unchanged.
    let nobody = server
        .call(
            TOOL,
            json!({ "need": "no_open_tasks", "batch": "all", "role_id": "seo-organic-growth" }),
        )
        .await
        .json();
    assert_eq!(nobody["interns"], json!([]));
    assert_eq!(nobody["page"]["total"], 0);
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
            json!({ "page": 100_001, "need": "no_open_tasks" }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "role_id": "Software Engineer" }),
            "INVALID_REQUEST: role_id must be an id: 1 to 120 letters, digits, \"-\" or \"_\", \
             as shown in the rows of the list tools. It is not a name.",
        ),
        (
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "batch": "Batch\t1", "need": "low_workload" }),
            "INVALID_REQUEST: batch must be plain text on one line, without tabs, line breaks or \
             other control characters.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not do cannot be asked of it: it assigns nothing, looks nobody up by
    // name, and lists interns, not teams.
    for (arguments, problem) in [
        (json!({ "apply": true }), "unknown field `apply`"),
        (json!({ "approve": true }), "unknown field `approve`"),
        (json!({ "refresh": true }), "unknown field `refresh`"),
        (json!({ "view": "team" }), "unknown field `view`"),
        (json!({ "team_id": "TEAM-1" }), "unknown field `team_id`"),
        (
            json!({ "application_id": "OL-1" }),
            "unknown field `application_id`",
        ),
        (
            json!({ "schedule": "full_time" }),
            "unknown field `schedule`",
        ),
        (json!({ "search": "asha" }), "unknown field `search`"),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "need": ["low_workload"] }), "invalid type"),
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
async fn nothing_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    let mut nobody = fixture("needing_work__assignment_suggest");
    nobody["items"] = json!([]);
    nobody["total"] = json!(0);
    nobody["gaps"] = json!({ "count": 0, "skills": [], "reasons": [] });
    server
        .staff
        .answer("assignment.suggest", Answer::data(nobody.clone()));
    server.staff.answer_when(
        "assignment.suggest",
        json!({ "filter": "all" }),
        Answer::data(nobody),
    );
    let mut overview = fixture("needing_work__warnings_overview");
    overview["noWork"] = json!([]);
    overview["counts"]["noWork"] = json!(0);
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));

    // New applications go to Batch 2, where nobody has joined yet: the interns are elsewhere.
    for need in ["no_active_project", "low_workload", "no_open_tasks"] {
        let answer = server.call(TOOL, json!({ "need": need })).await.json();
        assert_eq!(answer["interns"], json!([]), "{need}");
        assert_eq!(answer["page"]["total"], 0, "{need}");
        assert_eq!(
            answer["scope"],
            json!({
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "intern's batch",
                "test_mode": false,
                "other_batches": [
                    { "name": "Batch 1", "applicants": 240, "interns": 12 },
                    { "name": "Winter cohort", "applicants": 0, "interns": 4 }
                ],
                "batch_hint": "Nothing matched in Batch 2, the current batch, which was used \
                               because no batch was given. To look elsewhere, pass batch with \
                               one of the names in other_batches, or batch \"all\" for every \
                               batch."
            }),
            "{need}"
        );
        // Nobody without a suitable project is nought, as the staff API said, and is said.
        if need != "no_open_tasks" {
            assert_eq!(
                answer["no_suitable_project"],
                json!({ "interns": 0, "their_skills": [], "reasons": [] }),
                "{need}"
            );
        }

        // A batch that was named and holds nobody on the list points at the others too.
        let named = server
            .call(TOOL, json!({ "need": need, "batch": "Winter cohort" }))
            .await
            .json();
        assert_eq!(
            named["scope"]["batch_hint"],
            "Nothing matched in Winter cohort. To look elsewhere, pass batch with one of the \
             names in other_batches, or batch \"all\" for every batch.",
            "{need}"
        );
        // Every batch was asked for and nothing matched: there is nowhere else to look.
        let everywhere = server
            .call(TOOL, json!({ "need": need, "batch": "all" }))
            .await
            .json();
        assert_eq!(everywhere["scope"]["batch"], "all", "{need}");
        assert!(everywhere["scope"].get("other_batches").is_none(), "{need}");
        assert!(everywhere["scope"].get("batch_hint").is_none(), "{need}");
    }
}

// ---------------------------------------------------------------------------------------------
// No open tasks: joining the library on
// ---------------------------------------------------------------------------------------------

/// One row of `assignment.suggest` with a match, for the tests that need many.
fn suggest_row(number: usize) -> Value {
    json!({
        "key": format!("CANARY-key-{number}"),
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "name": format!("CANARY-match-row-name-{number}"),
        "batch": "Batch 1",
        "schedule": "full_time",
        "programId": "software-engineer",
        "skills": [{ "slug": "CANARY-skill-slug", "name": "React" }],
        "resumeSkills": [{ "slug": "CANARY-resume-skill-slug", "name": "CANARY-resume-skill" }],
        "openTasks": 0,
        "hasActiveProject": false,
        "startOn": "2026-10-12",
        "endOn": "2027-01-11",
        "needsWork": true,
        "suggestion": {
            "libraryId": format!("LIB-00000000-0000-4000-8000-{number:012}"),
            "title": format!("Project {number}"),
            "score": 70,
            "reasons": ["Matches React (1 of 1 required)", "0 open tasks"],
            "dates": { "start": "2026-12-25", "dueOn": "2027-01-08", "shortened": false }
        },
        "alternatives": [],
        "noMatch": null
    })
}

/// A page of `assignment.suggest`: `rows` of a scope that holds `total`.
fn suggest_page(rows: Vec<Value>, total: usize) -> Answer {
    Answer::data(json!({
        "total": total,
        "library": { "approved": 12, "solo": 9 },
        "items": rows,
        "gaps": { "count": 0, "skills": [], "reasons": [] }
    }))
}

/// One intern without open tasks as `warnings.overview` lists them.
fn person(number: usize) -> Value {
    json!({
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "internId": format!("INT-CANARY-{number}"),
        "name": format!("Intern {number}"),
        "email": format!("intern{number}@example.com"),
        "program": "Software Engineer Intern",
        "programId": "software-engineer",
        "schedule": "full_time",
        "mentorName": "Meera Nair"
    })
}

fn overview_of(people: Vec<Value>, counted: usize) -> Answer {
    Answer::data(json!({ "counts": { "noWork": counted }, "noWork": people }))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_larger_scope_is_matched_in_pages_and_joined_by_application_id() {
    let server = server().await;
    // 230 active interns in the scope; numbers 5, 105 and 225 have no open tasks.
    server.staff.answer(
        "warnings.overview",
        overview_of(vec![person(5), person(105), person(225)], 3),
    );
    for (page, from, to) in [(1, 0, 100), (2, 100, 200), (3, 200, 230)] {
        server.staff.answer_when(
            "assignment.suggest",
            json!({ "filter": "all", "page": page }),
            suggest_page((from..to).map(suggest_row).collect(), 230),
        );
    }
    let reply = server
        .call(TOOL, json!({ "need": "no_open_tasks", "batch": "Batch 1" }))
        .await;
    let answer = reply.json();

    // The overview and the first page in one batch, then the other pages in a second one.
    let page = |number: u64| {
        json!({
            "method": "assignment.suggest",
            "params": {
                "view": "solo",
                "filter": "all",
                "batch": "Batch 1",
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

    let matched: Vec<(&str, &str)> = answer["interns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["name"].as_str().unwrap(),
                row["best_match"]["title"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        matched,
        [
            ("Intern 5", "Project 5"),
            ("Intern 105", "Project 105"),
            ("Intern 225", "Project 225")
        ],
        "each with their own match, whichever page it was on"
    );
    assert_eq!(
        answer["library_match"],
        json!({ "interns_matched": 230, "complete": true })
    );
    // Nobody the library was matched for who is not on the list is in the answer.
    assert!(!reply.text.contains("Project 6"), "{}", reply.text);
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_scope_of_more_than_500_interns_is_matched_in_part_and_the_answer_says_so() {
    let server = server().await;
    // 1,240 active interns: five pages of matches are read and no more. Number 7 is among
    // them, number 900 is not.
    server.staff.answer(
        "warnings.overview",
        overview_of(vec![person(7), person(900)], 2),
    );
    for page in 1..=5_usize {
        server.staff.answer_when(
            "assignment.suggest",
            json!({ "filter": "all", "page": page }),
            suggest_page(
                ((page - 1) * 100..page * 100).map(suggest_row).collect(),
                1_240,
            ),
        );
    }
    let answer = server
        .call(TOOL, json!({ "need": "no_open_tasks", "batch": "all" }))
        .await
        .json();
    let mut pages: Vec<u64> = server
        .staff
        .reads()
        .iter()
        .filter(|read| read["method"] == "assignment.suggest")
        .map(|read| read["params"]["page"].as_u64().unwrap())
        .collect();
    pages.sort_unstable();
    assert_eq!(pages, [1, 2, 3, 4, 5]);

    assert_eq!(answer["page"]["total"], 2, "the list itself is whole");
    assert_eq!(answer["interns"][0]["best_match"]["title"], "Project 7");
    // Nothing is said of a match for the one the library was not matched for: not "no match".
    assert_eq!(answer["interns"][1]["name"], "Intern 900");
    assert!(answer["interns"][1].get("best_match").is_none());
    assert!(answer["interns"][1].get("no_match").is_none());
    assert_eq!(
        answer["library_match"],
        json!({
            "interns_matched": 500,
            "complete": false,
            "interns_in_scope": 1240,
            "note": "The library was matched for the first 500 of the 1240 active interns in \
                     this scope only, so a row without best_match and no_match may still have a \
                     match. Narrow the scope with batch or role_id."
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn more_interns_without_tasks_than_the_portal_lists_is_said_and_not_hidden() {
    let server = server().await;
    server.staff.answer(
        "warnings.overview",
        overview_of((0..200).map(person).collect(), 260),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "need": "no_open_tasks", "batch": "all", "page": 4, "page_size": 50 }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"],
        json!({ "page": 4, "page_size": 50, "total": 200, "has_more": false })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "need": "no_open_tasks",
            "need_means": NO_OPEN_TASKS,
            "complete": false,
            "interns_in_scope": 260,
            "note": "The portal lists only the first 200 of the 260 interns without open tasks. \
                     Narrow the scope with batch to see the others."
        })
    );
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

fn tool_of(who: &Value) -> &Value {
    who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_without_the_permissions_is_told_so_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let both = "This needs the projects.read and interns.read permissions.";
    let interns = "This needs the interns.read permission.";
    for (arguments, reason) in [
        (json!({}), both),
        (
            json!({ "need": "no_active_project", "batch": "Batch 1" }),
            both,
        ),
        (json!({ "need": "low_workload" }), both),
        (json!({ "need": "no_open_tasks" }), interns),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.json(),
            json!({
                "interns": { "available": false, "reason": reason },
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{arguments}"
        );
    }
    assert!(server.staff.reads().is_empty());

    // `whoami` says the same about the tool, need by need.
    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        *tool_of(&who),
        json!({
            "tool": TOOL,
            "availability": "unavailable",
            "unavailable_sections": [
                { "section": "no_active_project", "reason": both },
                { "section": "low_workload", "reason": both },
                { "section": "no_open_tasks", "reason": interns },
                { "section": "library_match", "reason": both }
            ]
        })
    );

    // A mentor has both permissions. (The staff API itself matches and lists only the interns
    // such a role mentors.)
    let other = self::server().await;
    other.staff.answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let listed = other.call(TOOL, json!({ "batch": "Batch 1" })).await.json();
    assert_eq!(listed["interns"], suggested());
    let who = other.call("whoami", json!({})).await.json();
    assert_eq!(
        *tool_of(&who),
        json!({ "tool": TOOL, "availability": "available" })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_may_not_see_projects_still_gets_who_has_no_open_tasks() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::data(without_projects()));
    let projects = "This needs the projects.read permission.";

    let reply = server
        .call(TOOL, json!({ "need": "no_open_tasks", "batch": "Batch 1" }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["interns"], without_open_tasks_alone());
    assert_eq!(
        answer["library_match"],
        json!({ "available": false, "reason": projects })
    );
    assert!(answer.get("library").is_none());
    assert_eq!(answer["filters"]["complete"], true);
    assert_nothing_leaked(&reply);
    // The library was not asked for on this role's behalf.
    assert_eq!(
        requests(&server),
        [(
            "/staff/v1/batch".to_owned(),
            vec!["warnings.overview".to_owned()]
        )]
    );

    // The two needs that are the library's own are not this role's to ask.
    server.staff.forget();
    for need in ["no_active_project", "low_workload"] {
        let refused = server
            .call(TOOL, json!({ "need": need, "batch": "Batch 1" }))
            .await
            .json();
        assert_eq!(
            refused["interns"],
            json!({ "available": false, "reason": projects }),
            "{need}"
        );
    }
    assert!(server.staff.reads().is_empty());

    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        *tool_of(&who),
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "no_active_project", "reason": projects },
                { "section": "low_workload", "reason": projects },
                { "section": "library_match", "reason": projects }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_staff_api_does_not_list_for_the_key_is_not_made() {
    let not_allowed = "This staff role is not allowed to read this.";
    let server = server().await;
    // Both permissions, but the staff API's own list of what this key may call is the last
    // word.
    let mut who = fixture("whoami_mentor");
    who["methods"] = json!(["program.batches", "warnings.overview"]);
    server.staff.answer(WHOAMI, Answer::data(who));

    let refused = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(
        refused["interns"],
        json!({ "available": false, "reason": not_allowed })
    );
    assert!(server.staff.reads().is_empty());
    let answer = server
        .call(TOOL, json!({ "need": "no_open_tasks", "batch": "all" }))
        .await
        .json();
    assert_eq!(answer["interns"], without_open_tasks_alone());
    assert_eq!(
        answer["library_match"],
        json!({ "available": false, "reason": not_allowed })
    );

    // The other way round: without the overview there is no list of interns without tasks.
    let server = self::server().await;
    let mut who = fixture("whoami_mentor");
    who["methods"] = json!(["program.batches", "assignment.suggest"]);
    server.staff.answer(WHOAMI, Answer::data(who));
    let refused = server
        .call(TOOL, json!({ "need": "no_open_tasks", "batch": "all" }))
        .await
        .json();
    assert_eq!(
        refused["interns"],
        json!({ "available": false, "reason": not_allowed })
    );
    assert!(server.staff.reads().is_empty());
    let listed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(listed["interns"], suggested());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_answers_marked_as_test_data() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    for need in ["no_active_project", "low_workload", "no_open_tasks"] {
        server.staff.forget();
        let reply = server.call(TOOL, json!({ "need": need })).await;
        let answer = reply.json();
        assert_eq!(answer["scope"]["test_mode"], true, "{need}");
        assert_eq!(answer["scope"]["batch"], "Batch 2", "{need}");
        // The portal never gives a test account a project automatically, so its check for
        // that would say "not ready" of every row: it is left out.
        assert!(!reply.text.contains("ready_for_project"), "{need}");
        assert!(answer["interns"][0]["best_match"].is_object(), "{need}");
        // The key decides: no argument and no param says "test mode".
        for read in server.staff.reads() {
            assert!(!read.to_string().contains("testMode"), "{read}");
        }
    }

    // What the staff API refuses such a key is passed on in its words.
    server.staff.answer(
        "assignment.suggest",
        Answer::refusal(
            403,
            "TEST_SCOPE",
            "This result holds data from outside Test mode, so it was not returned. Use a regular key for real records.",
        ),
    );
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    assert_eq!(
        reply.error(),
        "TEST_SCOPE: This result holds data from outside Test mode, so it was not returned. Use \
         a regular key for real records."
    );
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
             for a smaller page. Narrow the list with batch or role_id, or ask for a smaller \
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
        server.staff.answer("assignment.suggest", answer.clone());
        for need in ["no_active_project", "low_workload"] {
            let reply = server
                .call(TOOL, json!({ "batch": "all", "need": need }))
                .await;
            assert_eq!(reply.error(), expected, "{need}");
        }
        // The list of interns without open tasks rests on the overview in the same way.
        server.staff.answer("warnings.overview", answer);
        let reply = server
            .call(TOOL, json!({ "batch": "all", "need": "no_open_tasks" }))
            .await;
        assert_eq!(reply.error(), expected);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_library_that_cannot_be_read_leaves_the_list_standing_and_says_so() {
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
    let arguments = json!({ "need": "no_open_tasks", "batch": "all" });

    // The library's read beside the overview fails: the list stands without it.
    server
        .staff
        .answer_when("assignment.suggest", json!({ "filter": "all" }), down());
    let reply = server.call(TOOL, arguments.clone()).await;
    let answer = reply.json();
    assert_eq!(answer["interns"], without_open_tasks_alone());
    assert_eq!(answer["page"]["total"], 3);
    assert_eq!(
        answer["library_match"],
        json!({ "available": false, "reason": unavailable })
    );
    assert!(answer.get("library").is_none());
    assert_nothing_leaked(&reply);

    // A later page of matches fails: half a scope is not passed off as the whole of it.
    let other = self::server().await;
    other.staff.answer(
        "warnings.overview",
        overview_of(vec![person(5), person(150)], 2),
    );
    other.staff.answer_when(
        "assignment.suggest",
        json!({ "filter": "all", "page": 1 }),
        suggest_page((0..100).map(suggest_row).collect(), 180),
    );
    other.staff.answer_when(
        "assignment.suggest",
        json!({ "filter": "all", "page": 2 }),
        down(),
    );
    let answer = other.call(TOOL, arguments.clone()).await.json();
    assert_eq!(
        answer["library_match"],
        json!({ "available": false, "reason": unavailable })
    );
    assert_eq!(answer["interns"].as_array().unwrap().len(), 2);
    assert!(answer["interns"][0].get("best_match").is_none());

    // A reply of the library without its rows or its total is not "nobody was matched".
    for data in [
        json!({}),
        json!({ "total": 4 }),
        json!({ "items": [] }),
        json!([]),
    ] {
        server.staff.answer_when(
            "assignment.suggest",
            json!({ "filter": "all" }),
            Answer::data(data.clone()),
        );
        let answer = server.call(TOOL, arguments.clone()).await.json();
        assert_eq!(
            answer["library_match"],
            json!({ "available": false, "reason": UNREADABLE }),
            "{data}"
        );
        assert_eq!(answer["interns"], without_open_tasks_alone(), "{data}");
    }

    // The batch as a whole fails: there is no answer.
    server.staff.answer("/batch", down());
    let reply = server.call(TOOL, arguments).await;
    assert_eq!(reply.error(), unavailable);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    for data in [
        json!({}),
        json!({ "total": 3 }),
        json!({ "items": [] }),
        json!({ "items": "none", "total": 0 }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("assignment.suggest", Answer::data(data.clone()));
        for need in ["no_active_project", "low_workload"] {
            let reply = server
                .call(TOOL, json!({ "batch": "all", "need": need }))
                .await;
            assert_eq!(reply.error(), UNREADABLE, "{need}: {data}");
        }
    }
    for data in [
        json!({}),
        json!({ "counts": { "noWork": 3 } }),
        json!({ "noWork": "none" }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("warnings.overview", Answer::data(data.clone()));
        let reply = server
            .call(TOOL, json!({ "batch": "all", "need": "no_open_tasks" }))
            .await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }

    // Without the size of the library and what it lacks the list still stands, and neither is
    // passed off as nought.
    let mut list = fixture("needing_work__assignment_suggest");
    list.as_object_mut().unwrap().remove("library");
    list.as_object_mut().unwrap().remove("gaps");
    server
        .staff
        .answer("assignment.suggest", Answer::data(list));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["interns"], suggested());
    let missing = json!({ "available": false, "reason": UNREADABLE });
    assert_eq!(answer["library"], missing);
    assert_eq!(answer["no_suitable_project"], missing);

    // Without its count the overview's list still stands: three rows are fewer than the portal
    // lists at most, so they are all of them.
    let mut overview = fixture("needing_work__warnings_overview");
    overview.as_object_mut().unwrap().remove("counts");
    server
        .staff
        .answer("warnings.overview", Answer::data(overview));
    let answer = server
        .call(TOOL, json!({ "batch": "all", "need": "no_open_tasks" }))
        .await
        .json();
    assert_eq!(answer["interns"], without_open_tasks());
    assert_eq!(answer["filters"]["complete"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("needing_work__assignment_suggest");
    list["items"][0]["openTasks"] = json!("none");
    list["items"][0]["hasActiveProject"] = json!("no");
    list["items"][0]["skills"] = json!("React");
    list["items"][0]["needsWork"] = json!(1);
    list["items"][0]["suggestion"]["score"] = json!("high");
    list["items"][0]["suggestion"]["reasons"] = json!([7, "0 open tasks", null]);
    list["items"][0]["suggestion"]["dates"] = json!("soon");
    list["items"][0]["alternatives"] = json!({ "not": "a list" });
    list["items"][1]["suggestion"] = json!("LIB-1");
    list["items"][2] = json!(["not", "a", "row"]);
    list["library"]["solo"] = json!("nine");
    list["gaps"]["skills"] = json!("Figma");
    server
        .staff
        .answer("assignment.suggest", Answer::data(list));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let listed = answer["interns"].as_array().unwrap();
    assert_eq!(listed.len(), 2, "what is not a row is not a row");
    assert_eq!(
        listed[0],
        json!({
            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "name": "Asha Verma",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "start_on": "2026-10-12",
            "end_on": "2027-01-11",
            "best_match": {
                "library_project_id": "LIB-7a1b2c3d-4e5f-4a6b-8c7d-000000000001",
                "title": "Inventory dashboard with React and Node.js",
                "why": ["0 open tasks"]
            }
        }),
        "no tasks count, no skills and no score are left out, not written as nought or none"
    );
    // A suggestion that cannot be read is not "no project fits".
    assert!(listed[1].get("best_match").is_none());
    assert!(listed[1].get("no_match").is_none());
    assert_eq!(listed[1]["name"], "Kabir Das");
    assert_eq!(answer["library"], json!({ "approved_projects": 12 }));
    assert_eq!(
        answer["no_suitable_project"],
        json!({
            "interns": 1,
            "reasons": [{ "reason": "Not for this intern's role.", "count": 1 }]
        })
    );
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_of_ordinary_rows_fits_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    let template = fixture("needing_work__assignment_suggest")["items"][0].clone();
    let rows = |count: usize, change: &dyn Fn(&mut Value)| -> Value {
        Value::Array(
            (0..count)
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

    // The default page of the busiest kind of row (eight skills, a match with all its reasons)
    // stays under the size an answer aims for.
    let mut list = fixture("needing_work__assignment_suggest");
    list["items"] = rows(25, &|_| {});
    list["total"] = json!(25);
    server
        .staff
        .answer("assignment.suggest", Answer::data(list));
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    assert_eq!(answer["interns"].as_array().unwrap().len(), 25);
    assert_eq!(answer["truncated"], false);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes for 25 rows",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // And the largest page of them fits within the cap.
    let mut list = fixture("needing_work__assignment_suggest");
    list["items"] = rows(50, &|_| {});
    list["total"] = json!(50);
    server
        .staff
        .answer("assignment.suggest", Answer::data(list));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["interns"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes for 50 rows",
        reply.text.len()
    );

    // Every text as long as its field allows, in a script of three bytes a character.
    let mut list = fixture("needing_work__assignment_suggest");
    list["items"] = rows(50, &|row| {
        row["name"] = json!("नाम ".repeat(100));
        row["suggestion"]["title"] = json!("परियोजना ".repeat(60));
        row["suggestion"]["reasons"] = json!(vec!["कारण ".repeat(80); 7]);
    });
    list["total"] = json!(50);
    server
        .staff
        .answer("assignment.suggest", Answer::data(list));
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
             batch or role_id, or ask for a smaller page_size."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole, and each text was cut between characters.
    let title = answer["interns"][0]["best_match"]["title"]
        .as_str()
        .unwrap();
    assert!(
        title.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{title}"
    );
    assert_eq!(
        answer["interns"][kept - 1]["application_id"],
        format!("OL-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_eq!(
        answer["interns"][0]["best_match"]["why"]
            .as_array()
            .unwrap()
            .len(),
        7
    );
    // What is said about the list as a whole is still there: only rows were dropped.
    assert_eq!(answer["filters"]["need"], "no_active_project");
    assert_eq!(answer["library"], library());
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

    assert_eq!(tool["title"], "Find interns who need work");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Project library page, Assign tab: "));
    assert!(description.len() <= 1_024, "{}", description.len());
    for said in [
        "Returns one row per intern",
        "application_id",
        "best_match",
        "match_score out of 100",
        "the portal's reasons",
        "no_match",
        "no_active_project (the default)",
        "low_workload (2 or fewer tasks not yet approved)",
        "no_open_tasks",
        "the batch an intern is in now",
        "without batch it covers the current batch",
        "A mentor sees only their own interns",
        "nothing is assigned",
        "projects.read and interns.read",
        "no_open_tasks alone needs interns.read",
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
    assert_eq!(names, ["batch", "need", "page", "page_size", "role_id"]);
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
        without_description("need"),
        json!({
            "type": "string",
            "enum": ["no_active_project", "low_workload", "no_open_tasks"]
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
    for text in ["batch", "role_id"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // What each need means is said where it is chosen.
    let need = properties["need"]["description"].as_str().unwrap();
    assert!(
        need.contains("Left out: no_active_project")
            && need.contains("2 or fewer tasks that are not approved yet")
            && need.contains("nothing in Todo, In progress or Changes requested")
            && need.contains("three different questions"),
        "{need}"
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
    let suggest = fixture("needing_work__assignment_suggest").to_string();
    let everyone = fixture("needing_work__assignment_suggest_all").to_string();
    let overview = fixture("needing_work__warnings_overview").to_string();
    for (name, text) in [
        ("the suggestions", &suggest),
        ("the matches", &everyone),
        ("the overview", &overview),
    ] {
        for hidden in ["CANARY", "98765"] {
            assert!(
                text.contains(hidden),
                "{hidden} is not in {name}, so its absence from an answer proves nothing"
            );
        }
    }
    for (name, text) in [("the suggestions", &suggest), ("the matches", &everyone)] {
        for hidden in [
            "HIDDEN",
            "zoom.us/j/",
            "join.slack.com/t/",
            "resumeSkills",
            "from resume",
            "taskDue",
            "alternatives",
            "applicationIds",
        ] {
            assert!(text.contains(hidden), "{hidden} is not in {name}");
        }
    }
    // What the overview holds beside the list this tool reads is all there, to be left alone.
    for field in [
        "policy",
        "due",
        "paused",
        "pausedReason",
        "internId",
        "INT-",
    ] {
        assert!(overview.contains(field), "{field}");
    }
    // Interns the library was matched for who are not on the list are in the fixture too.
    assert!(everyone.contains("CANARY-not-on-the-list"));
}
