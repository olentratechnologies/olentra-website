//! `list_intern_projects`: the list of projects, and one project by its id.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "list_intern_projects";

const ASHA: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";
const ROHAN: &str = "OL-1c2d3e4f-5678-4012-b456-789012345678";
const ZOYA: &str = "OL-2d3e4f50-6789-4123-8567-890123456789";
const PORTAL: &str = "PRJ-11111111-2222-4333-8444-000000000001";
const LANDING: &str = "PRJ-11111111-2222-4333-8444-000000000002";
const TEMPLATES: &str = "PRJ-11111111-2222-4333-8444-000000000003";
const CHECKLIST: &str = "PRJ-11111111-2222-4333-8444-000000000004";
const FALCON: &str = "TEAM-44444444-5555-4666-8777-000000000001";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";
const NEEDS_PROJECTS_READ: &str = "This needs the projects.read permission.";

/// A server whose stand-in knows the batches, one page of projects, the numbers of one
/// project's tasks, its plan, and one intern.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server
        .staff
        .answer("project.list", Answer::fixture("projects__project_list"));
    server.staff.answer(
        "project.plan.get",
        Answer::fixture("projects__project_plan_get"),
    );
    server.staff.answer_when(
        "task.list",
        json!({ "kind": "task" }),
        Answer::fixture("projects__task_list_counts"),
    );
    server.staff.answer_when(
        "task.list",
        json!({ "kind": "project" }),
        Answer::fixture("projects__task_list_counts_whole_project"),
    );
    server.staff.answer(
        "warnings.history",
        Answer::fixture("tasks__warnings_history"),
    );
    server
}

/// The reply of `project.list` when it is asked for one project by its id. One project shows
/// no counts, so these hold a canary.
fn only(project: usize) -> Answer {
    let row = fixture("projects__project_list")["items"][project].clone();
    Answer::data(json!({
        "items": [row],
        "total": 1,
        "page": 1,
        "pageSize": 1,
        "counts": {
            "statuses": { "CANARY-status-count": 1 },
            "programs": { "CANARY-program-count": 1 }
        },
        "batches": []
    }))
}

/// A page of `project.list` that holds these projects of the fixture.
fn page_of(projects: &[usize]) -> Answer {
    let all = fixture("projects__project_list");
    let rows: Vec<Value> = projects
        .iter()
        .map(|project| all["items"][*project].clone())
        .collect();
    Answer::data(json!({
        "items": rows,
        "total": projects.len(),
        "counts": {
            "statuses": { "In progress": projects.len() },
            "programs": { "Software Engineer Intern": projects.len() }
        }
    }))
}

/// A description is shown of the one project that was opened, and never in a list.
fn assert_no_description(reply: &ToolReply) {
    for told in ["description", "Brief:", "Rebuild the status page"] {
        assert!(
            !reply.text.contains(told),
            "{told} is in a list: {}",
            reply.text
        );
    }
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (who may use a link and who gave that access, the GitHub state of a repository,
/// a link's own id and audience, a staff-only link's address and note, who added whom, what a
/// project was copied from, everything of a member's application but name and email, the row
/// `task.list` sends beside its numbers), and the Zoom link, the Slack invite, the signed link
/// and the phone numbers in the texts that are shown.
const NEVER_IN_AN_ANSWER: [&str; 12] = [
    "CANARY", "HIDDEN", "zoom", "slack", "98765", "ACC-", "INT-", "LNK-", "ASG-", "pwd=", "sig=",
    "424242",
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

/// The four projects of the fixture as a list shows them: one that is five days late with two
/// interns, three links and a team; one handed in whole, with a plan interns do not see and no
/// batch of its own; one that is completed and has nobody on it; one made in Test mode.
fn rows() -> Value {
    json!([
        {
            "project_id": PORTAL,
            "name": "Applicant portal redesign",
            "status": "In progress",
            "progress_percent": 40,
            "due_on": "2026-12-20",
            "days_overdue": 5,
            "created_on": "2026-11-20",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "hand_in": "task_by_task",
            "has_plan": true,
            "plan_visible_to_interns": true,
            "member_count": 2,
            "member_names": ["Asha Verma", "Rohan Mehta (call [phone removed])"],
            "team_names": ["Team Falcon"],
            "link_count": 3
        },
        {
            "project_id": LANDING,
            "name": "Landing page (chat [link removed])",
            "status": "In review",
            "progress_percent": 80,
            "due_on": "2026-12-30",
            "created_on": "2026-11-25",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "hand_in": "whole_project",
            "has_plan": true,
            "plan_visible_to_interns": false,
            "member_count": 2,
            "member_names": ["Zoya Khan", "Kabir Das"],
            "link_count": 0
        },
        {
            "project_id": TEMPLATES,
            "name": "Email templates",
            "status": "Completed",
            "progress_percent": 100,
            "due_on": "2026-10-01",
            "created_on": "2026-08-15",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "hand_in": "task_by_task",
            "has_plan": false,
            "member_count": 0,
            "member_names": [],
            "link_count": 0
        },
        {
            "project_id": CHECKLIST,
            "name": "Onboarding checklist",
            "status": "Planning",
            "progress_percent": 0,
            "due_on": "2026-12-24",
            "days_overdue": 1,
            "created_on": "2026-12-15",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "hand_in": "whole_project",
            "has_plan": false,
            "test_project": true,
            "member_count": 1,
            "member_names": ["Kabir Das"],
            "link_count": 1
        }
    ])
}

/// The same projects as a role with `projects.summary` alone is shown them.
fn short_rows() -> Value {
    json!([
        {
            "project_id": PORTAL,
            "name": "Applicant portal redesign",
            "status": "In progress",
            "progress_percent": 40,
            "due_on": "2026-12-20",
            "days_overdue": 5,
            "role": "Software Engineer Intern"
        },
        {
            "project_id": LANDING,
            "name": "Landing page (chat [link removed])",
            "status": "In review",
            "progress_percent": 80,
            "due_on": "2026-12-30",
            "role": "Product Design Intern"
        },
        {
            "project_id": TEMPLATES,
            "name": "Email templates",
            "status": "Completed",
            "progress_percent": 100,
            "due_on": "2026-10-01",
            "role": "Software Engineer Intern"
        }
    ])
}

fn counts() -> Value {
    json!({
        "statuses": [
            { "name": "Completed", "count": 1 },
            { "name": "In progress", "count": 1 },
            { "name": "In review", "count": 1 },
            { "name": "Planning", "count": 1 }
        ],
        "roles": [
            { "name": "Software Engineer Intern", "count": 3 },
            { "name": "Product Design Intern", "count": 1 }
        ],
        "counted": "projects that match the other filters, in every status"
    })
}

/// The first project of the fixture as the one project of an answer.
fn portal() -> Value {
    json!({
        "project_id": PORTAL,
        "name": "Applicant portal redesign",
        "status": "In progress",
        "progress_percent": 40,
        "due_on": "2026-12-20",
        "days_overdue": 5,
        "created_on": "2026-11-20",
        "role": "Software Engineer Intern",
        "role_id": "software-engineer",
        "batch": "Batch 1",
        "hand_in": "task_by_task",
        "has_plan": true,
        "plan_visible_to_interns": true,
        "member_count": 2,
        "link_count": 3,
        "description": "Rebuild the status page of the applicant portal. Daily standup on \
                        [link removed] questions to [phone removed].",
        "teams": [{ "team_id": FALCON, "name": "Team Falcon", "status": "Active" }]
    })
}

fn members() -> Value {
    json!({
        "member_count": 2,
        "members": [
            {
                "application_id": ASHA,
                "name": "Asha Verma",
                "email": "asha.verma@example.com",
                "intern_status": "Active",
                "batch": "Batch 1",
                "end_on": "2027-01-11"
            },
            {
                "application_id": ROHAN,
                "name": "Rohan Mehta (call [phone removed])",
                "email": "rohan.mehta@example.com",
                "intern_status": "Paused",
                "batch": "Batch 1",
                "end_on": "2027-01-11"
            }
        ]
    })
}

/// A link is shown by its kind, its label and the site it is on. The link for staff only says
/// that it is one and nothing else.
fn links() -> Value {
    json!({
        "links": [
            { "kind": "repository", "label": "Portal repository", "host": "github.com" },
            { "kind": "environment", "label": "Staging", "staff_only": true },
            { "kind": "docs", "label": "Design notes", "host": "docs.example.com" }
        ]
    })
}

/// The addresses, when they are asked for: whole for the repository, removed for the signed
/// link (which still says where it was), and never for the staff-only one.
fn link_addresses() -> Value {
    json!({
        "links": [
            {
                "kind": "repository",
                "label": "Portal repository",
                "host": "github.com",
                "url": "https://github.com/olentra-example/portal",
                "note": "Ask your mentor for write access."
            },
            { "kind": "environment", "label": "Staging", "staff_only": true },
            {
                "kind": "docs",
                "label": "Design notes",
                "host": "docs.example.com",
                "url": "[link removed: docs.example.com]",
                "note": "Read before the kickoff. Room: [link removed]"
            }
        ]
    })
}

fn task_numbers() -> Value {
    json!({
        "total": 14,
        "statuses": [
            { "name": "Approved", "count": 6 },
            { "name": "In progress", "count": 3 },
            { "name": "Todo", "count": 2 },
            { "name": "Under review", "count": 2 },
            { "name": "Changes requested", "count": 1 }
        ]
    })
}

fn whole_project_numbers() -> Value {
    json!({
        "total": 2,
        "statuses": [
            { "name": "Todo", "count": 1 },
            { "name": "Under review", "count": 1 }
        ]
    })
}

fn plan() -> Value {
    json!({
        "on_record": true,
        "excerpt": "# Applicant portal redesign\n\n## Goal\nApplicants should see where their \
                    application stands without writing to us.\n\n## Week 1\n- Read the current \
                    status page and list what confuses people.\n- Standup every day on \
                    [link removed]\n- Join the channel: [link removed]\n\n## Week 2\n- Build the \
                    new timeline component.\n- Questions: call Meera on [phone removed].\n\n## \
                    Done when\nThe status page passes the review checklist.",
        "characters": 495,
        "complete": true,
        "visible_to_interns": true
    })
}

/// The reads of one request, each as `method` or `method(kind)`.
fn reads_of(request: &crate::harness::Seen) -> Vec<String> {
    request
        .calls()
        .iter()
        .map(|call| {
            let method = call["method"].as_str().unwrap().to_owned();
            match call["params"]["kind"].as_str() {
                Some(kind) => format!("{method}({kind})"),
                None => method,
            }
        })
        .collect()
}

/// The batches a call made.
fn batches(server: &TestServer) -> Vec<Vec<String>> {
    server
        .staff
        .seen()
        .iter()
        .filter(|request| request.path == "/staff/v1/batch")
        .map(reads_of)
        .collect()
}

/// A role that may see that projects exist and how far along they are, and nothing more.
fn summary_only() -> Value {
    let mut who = fixture("whoami_reviewer");
    who["staff"]["roleName"] = json!("Programme observer");
    who["staff"]["permissions"] = json!(["projects.summary", "tasks.read"]);
    who["methods"] = json!(["program.batches", "project.list", "task.list"]);
    who
}

// ---------------------------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_lists_the_projects_of_the_current_batch_and_says_so() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "projects": rows(),
            "page": { "page": 1, "page_size": 25, "total": 4, "has_more": false },
            "counts": counts(),
            "filters": { "sort_by": "created_on", "sort_dir": "desc" },
            "scope": {
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "project's own batch, or its interns' batch when it has none",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    assert_no_description(&reply);

    // Who the key is, which batch is current, then the list: the newest first.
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
                "method": "project.list",
                "params": {
                    "page": 1,
                    "pageSize": 25,
                    "batch": "Batch 2",
                    "sortField": "createdOn",
                    "sortDirection": "desc"
                }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    let older = server.call(TOOL, json!({ "batch": "all" })).await;
    let newer = server.call_modern(TOOL, json!({ "batch": "all" })).await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["projects"], rows());

    let older = server.call(TOOL, json!({ "project_id": PORTAL })).await;
    let newer = server
        .call_modern(TOOL, json!({ "project_id": PORTAL }))
        .await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["project"], portal());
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
                "status": "In review",
                "batch": " Batch 1 ",
                "role_id": " product-design ",
                "search": "  landing ",
                "sort_by": "due_on",
                "sort_dir": "desc",
                "page": 3,
                "page_size": 50
            }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        server.staff.params_of("project.list"),
        json!({
            "page": 3,
            "pageSize": 50,
            "status": "In review",
            "batch": "Batch 1",
            "programId": "product-design",
            "search": "landing",
            "sortField": "dueOn",
            "sortDirection": "desc"
        })
    );
    // With a batch named, nobody had to ask which one is current.
    assert_eq!(server.staff.reads().len(), 1);
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 1",
            "batch_was_default": false,
            "batch_basis": "project's own batch, or its interns' batch when it has none",
            "test_mode": false
        })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "status": "In review",
            "role_id": "product-design",
            "search": "landing",
            "sort_by": "due_on",
            "sort_dir": "desc"
        })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 4, "has_more": false })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_value_of_every_choice_is_sent_as_the_portal_spells_it() {
    let server = server().await;
    let cases: Vec<(&str, &str, &str, &str)> = vec![
        ("status", "Planning", "status", "Planning"),
        ("status", "In progress", "status", "In progress"),
        ("status", "In review", "status", "In review"),
        ("status", "Completed", "status", "Completed"),
        ("sort_by", "created_on", "sortField", "createdOn"),
        ("sort_by", "due_on", "sortField", "dueOn"),
        ("sort_by", "name", "sortField", "name"),
        ("sort_by", "progress", "sortField", "progress"),
        ("sort_by", "status", "sortField", "status"),
        ("sort_by", "role", "sortField", "program"),
        ("sort_dir", "asc", "sortDirection", "asc"),
        ("sort_dir", "desc", "sortDirection", "desc"),
    ];
    for (argument, value, param, sent) in cases {
        server.staff.forget();
        let reply = server
            .call(TOOL, json!({ argument: value, "batch": "all" }))
            .await;
        assert!(!reply.is_error, "{argument}={value}: {}", reply.text);
        assert_eq!(
            server.staff.params_of("project.list")[param],
            sent,
            "{argument}={value}"
        );
    }

    // A sort has the direction that reads naturally, unless one is asked for.
    for (sort_by, direction) in [
        ("created_on", "desc"),
        ("progress", "desc"),
        ("due_on", "asc"),
        ("name", "asc"),
        ("status", "asc"),
        ("role", "asc"),
    ] {
        server.staff.forget();
        let answer = server
            .call(TOOL, json!({ "sort_by": sort_by, "batch": "all" }))
            .await
            .json();
        assert_eq!(
            server.staff.params_of("project.list")["sortDirection"],
            direction,
            "{sort_by}"
        );
        assert_eq!(answer["filters"]["sort_dir"], direction, "{sort_by}");
    }

    // Every status and every batch: neither is sent.
    server.staff.forget();
    let all = server.call(TOOL, json!({ "batch": "ALL" })).await.json();
    assert_eq!(
        server.staff.params_of("project.list"),
        json!({ "page": 1, "pageSize": 25, "sortField": "createdOn", "sortDirection": "desc" })
    );
    assert_eq!(all["scope"]["batch"], "all");

    // A value outside a list is refused by its schema, before the tool runs.
    for (argument, value) in [
        ("status", json!("planning")),
        ("status", json!("Done")),
        ("status", json!("all")),
        ("sort_by", json!("dueOn")),
        ("sort_by", json!("program")),
        ("sort_dir", json!("down")),
        ("sections", json!(["description"])),
        ("sections", json!(["members", "everything"])),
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
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let cases: Vec<(Value, &str)> = vec![
        (
            json!({ "page_size": 51 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "project_id": "Landing page" }),
            "INVALID_REQUEST: project_id must be a project id: \"PRJ-\" followed by letters, \
             digits and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "project_id": ASHA }),
            "INVALID_REQUEST: project_id must be a project id, which starts with \"PRJ-\". This \
             looks like an application id: pass it as application_id.",
        ),
        (
            json!({ "application_id": FALCON }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like a team id: pass it as team_id.",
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
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "without_batch": false }),
            "INVALID_REQUEST: without_batch can only be true (it lists only projects that have \
             no batch of their own). Leave it out to list everyone; the opposite cannot be \
             asked for.",
        ),
        // What would be ignored is refused instead.
        (
            json!({ "without_batch": true, "batch": "Batch 1" }),
            "INVALID_REQUEST: without_batch lists the projects that have no batch of their own, \
             from every batch, so batch cannot be combined with it. Leave one of the two out.",
        ),
        (
            json!({ "application_id": ASHA, "batch": "Batch 1" }),
            "INVALID_REQUEST: batch and without_batch cannot be combined with application_id: \
             the projects of one intern are looked up in every batch. Leave them out.",
        ),
        (
            json!({ "application_id": ASHA, "without_batch": true }),
            "INVALID_REQUEST: batch and without_batch cannot be combined with application_id: \
             the projects of one intern are looked up in every batch. Leave them out.",
        ),
        (
            json!({ "sections": ["plan"] }),
            "INVALID_REQUEST: sections can only be combined with project_id: it names the parts \
             of one project. Pass the project_id of a row, or leave sections out.",
        ),
        (
            json!({ "project_id": PORTAL, "status": "Completed" }),
            "INVALID_REQUEST: project_id opens one project, so status cannot be combined with \
             it. Leave it out, or leave project_id out to list projects.",
        ),
        (
            json!({ "project_id": PORTAL, "batch": "Batch 1", "search": "portal", "page": 2 }),
            "INVALID_REQUEST: project_id opens one project, so batch, search, page cannot be \
             combined with it. Leave them out, or leave project_id out to list projects.",
        ),
        (
            json!({ "project_id": PORTAL, "application_id": ASHA }),
            "INVALID_REQUEST: project_id opens one project, so application_id cannot be \
             combined with it. Leave it out, or leave project_id out to list projects.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not have cannot be asked of it.
    for (arguments, problem) in [
        (json!({ "task_id": "TASK-1" }), "unknown field `task_id`"),
        (
            json!({ "include_plan": true }),
            "unknown field `include_plan`",
        ),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "sections": "plan" }), "invalid type"),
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
async fn a_search_or_an_intern_without_a_batch_looks_in_every_batch() {
    let server = server().await;
    let answer = server
        .call(TOOL, json!({ "search": "portal" }))
        .await
        .json();
    let params = server.staff.params_of("project.list");
    assert!(params.get("batch").is_none(), "{params}");
    assert_eq!(params["search"], "portal");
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
            "batch_basis": "project's own batch, or its interns' batch when it has none",
            "test_mode": false
        })
    );

    // A search in one batch stays in that batch.
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "search": "portal", "batch": "Batch 1" }))
        .await
        .json();
    assert_eq!(server.staff.params_of("project.list")["batch"], "Batch 1");
    assert_eq!(answer["scope"]["batch"], "Batch 1");

    // Projects without a batch of their own are a question across batches.
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "without_batch": true }))
        .await
        .json();
    assert_eq!(
        server.staff.params_of("project.list"),
        json!({
            "page": 1,
            "pageSize": 25,
            "noBatch": true,
            "sortField": "createdOn",
            "sortDirection": "desc"
        })
    );
    assert_eq!(server.staff.reads().len(), 1);
    assert_eq!(answer["scope"]["batch"], "all");
    assert_eq!(answer["scope"]["batch_was_default"], false);
    assert_eq!(
        answer["filters"],
        json!({ "without_batch": true, "sort_by": "created_on", "sort_dir": "desc" })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    server.staff.answer(
        "project.list",
        Answer::data(json!({
            "items": [],
            "total": 0,
            "counts": { "statuses": {}, "programs": {} }
        })),
    );
    // New applications go to Batch 2, where nobody has joined yet: the projects are elsewhere.
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["projects"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(
        answer["counts"],
        json!({
            "statuses": [],
            "roles": [],
            "counted": "projects that match the other filters, in every status"
        })
    );
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 2",
            "batch_was_default": true,
            "batch_basis": "project's own batch, or its interns' batch when it has none",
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

// ---------------------------------------------------------------------------------------------
// One intern's projects
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_interns_projects_are_read_with_a_check_of_who_the_intern_is() {
    let server = server().await;
    server.staff.answer("project.list", page_of(&[0]));
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    let answer = reply.json();

    // The list and the check, in one batch, in every batch. Never `taskId`.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2, "who the key is, and one batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({
                "method": "project.list",
                "params": {
                    "applicationId": ASHA,
                    "page": 1,
                    "pageSize": 25,
                    "sortField": "createdOn",
                    "sortDirection": "desc"
                }
            }),
            json!({ "method": "warnings.history", "params": { "applicationId": ASHA } }),
        ]
    );
    assert_eq!(answer["projects"], json!([rows()[0]]));
    assert_eq!(
        answer["intern"],
        json!({
            "application_id": ASHA,
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "status": "Active"
        })
    );
    assert_eq!(answer["scope"]["batch"], "all");
    assert_eq!(answer["filters"]["application_id"], ASHA);
    assert_eq!(answer["page"]["total"], 1);
    assert_nothing_leaked(&reply);
    assert_no_description(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_project_for_one_intern_is_none_only_when_the_check_says_so() {
    let nothing = Answer::data(json!({
        "items": [],
        "total": 0,
        "counts": { "statuses": {}, "programs": {} }
    }));
    let server = server().await;
    server.staff.answer("project.list", nothing);

    // The check answered: the intern is on no project, and is named.
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(answer["projects"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(answer["intern"]["name"], "Asha Verma");
    // Every batch was looked in, so there is nowhere else to point at.
    assert!(answer["scope"].get("other_batches").is_none());

    for (check, expected) in [
        (
            Answer::refusal(403, "FORBIDDEN", "You can only manage interns you mentor."),
            "FORBIDDEN: You can only manage interns you mentor.",
        ),
        (
            Answer::refusal(404, "NOT_FOUND", "Intern not found."),
            "NOT_FOUND: Intern not found. No intern has this application_id, and only interns \
             have tasks, hand-ins and projects. Find interns with list_interns.",
        ),
        (
            Answer::refusal(
                503,
                "SERVICE_UNAVAILABLE",
                "The internship database is temporarily unavailable. Please retry.",
            ),
            "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please \
             retry. Nothing was found for this intern, but the check that tells an intern \
             without any from an intern this role may not see could not be read, so that proves \
             nothing. Try again.",
        ),
    ] {
        server.staff.answer("warnings.history", check);
        let reply = server.call(TOOL, json!({ "application_id": ZOYA })).await;
        assert_eq!(reply.error(), expected);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_project_that_does_not_name_the_intern_is_not_listed_as_theirs() {
    // A mentor who asks about an intern that is not theirs is sent the projects this intern
    // shares with one of the mentor's own interns, with the intern taken off the team.
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let mut shared = fixture("projects__project_list")["items"][0].clone();
    shared["team"] = json!([ROHAN]);
    shared["members"] = json!([shared["members"][1]]);
    server.staff.answer(
        "project.list",
        Answer::data(json!({
            "items": [shared],
            "total": 1,
            "counts": { "statuses": { "In progress": 1 }, "programs": {} }
        })),
    );
    server.staff.answer(
        "warnings.history",
        Answer::refusal(403, "FORBIDDEN", "You can only manage interns you mentor."),
    );
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    assert_eq!(
        reply.error(),
        "FORBIDDEN: You can only manage interns you mentor."
    );
    assert!(!reply.text.contains("portal"), "{}", reply.text);

    // The mentor's own intern on the same project is listed, with the team the mentor sees.
    server.staff.answer(
        "warnings.history",
        Answer::fixture("tasks__warnings_history"),
    );
    let answer = server
        .call(TOOL, json!({ "application_id": ROHAN }))
        .await
        .json();
    assert_eq!(answer["projects"][0]["project_id"], PORTAL);
    assert_eq!(answer["projects"][0]["member_count"], 1);
    assert_eq!(answer["page"]["total"], 1);
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_with_the_summary_alone_gets_the_short_rows_and_is_told_what_is_missing() {
    let server = server().await;
    server.staff.answer(WHOAMI, Answer::data(summary_only()));
    server.staff.answer(
        "project.list",
        Answer::fixture("projects__project_list_summary"),
    );
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    assert_eq!(
        reply.json(),
        json!({
            "projects": short_rows(),
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "counts": {
                "statuses": [
                    { "name": "Completed", "count": 1 },
                    { "name": "In progress", "count": 1 },
                    { "name": "In review", "count": 1 }
                ],
                "counted": "projects that match the other filters, in every status"
            },
            "members": { "available": false, "reason": NEEDS_PROJECTS_READ },
            "filters": { "sort_by": "created_on", "sort_dir": "desc" },
            "scope": {
                "batch": "all",
                "batch_was_default": false,
                "batch_basis": "project's own batch, or its interns' batch when it has none",
                "test_mode": false
            },
            "truncated": false
        }),
        "no member count, no batch and no plan are left out, and the roles are not counted as none"
    );
    assert_nothing_leaked(&reply);

    // The staff API would send such a role whole rows only by mistake. Whatever arrives, the
    // tool decides from who the key is, and shows the same six fields of each.
    server
        .staff
        .answer("project.list", Answer::fixture("projects__project_list"));
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let mut expected = short_rows().as_array().unwrap().clone();
    expected.push(json!({
        "project_id": CHECKLIST,
        "name": "Onboarding checklist",
        "status": "Planning",
        "progress_percent": 0,
        "due_on": "2026-12-24",
        "days_overdue": 1,
        "role": "Software Engineer Intern"
    }));
    assert_eq!(answer["projects"], json!(expected));
    assert_eq!(
        answer["members"],
        json!({ "available": false, "reason": NEEDS_PROJECTS_READ })
    );
    assert!(answer["counts"].get("roles").is_none(), "{answer}");
    for kept_back in [
        "member_count",
        "Asha",
        "Batch 1",
        "hand_in",
        "has_plan",
        "Team Falcon",
    ] {
        assert!(
            !reply.text.contains(kept_back),
            "{kept_back}: {}",
            reply.text
        );
    }
    assert_nothing_leaked(&reply);

    // The projects of one intern cannot be asked for: the staff API ignores the intern for
    // this role and would list every project.
    server.staff.forget();
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    assert_eq!(
        reply.json(),
        json!({
            "projects": { "available": false, "reason": NEEDS_PROJECTS_READ },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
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
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "members", "reason": NEEDS_PROJECTS_READ },
                { "section": "links", "reason": NEEDS_PROJECTS_READ },
                { "section": "plan", "reason": NEEDS_PROJECTS_READ },
                { "section": "link_addresses", "reason": NEEDS_PROJECTS_READ }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_project_for_a_role_with_the_summary_alone_says_what_it_may_not_see() {
    let server = server().await;
    server.staff.answer(WHOAMI, Answer::data(summary_only()));
    let summary = fixture("projects__project_list_summary");
    server.staff.answer(
        "project.list",
        Answer::data(json!({
            "items": [summary["items"][0]],
            "total": 1,
            "counts": { "statuses": { "In progress": 1 }, "programs": {} }
        })),
    );
    let unavailable = json!({ "available": false, "reason": NEEDS_PROJECTS_READ });
    let reply = server
        .call(
            TOOL,
            json!({
                "project_id": PORTAL,
                "sections": ["members", "links", "tasks", "plan", "link_addresses"]
            }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "project": short_rows()[0],
            "members": unavailable,
            "links": unavailable,
            "plan": unavailable,
            "link_addresses": unavailable,
            // This role may read tasks. How the project is handed in is not told to it, so
            // both numbers are.
            "tasks": {
                "tasks": task_numbers(),
                "whole_project_hand_ins": whole_project_numbers()
            },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    // The plan was not asked for on behalf of a role that may not read it.
    assert_eq!(
        batches(&server),
        [["project.list", "task.list(task)", "task.list(project)"]]
    );
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_may_not_read_tasks_is_told_so_and_no_task_is_counted() {
    let server = server().await;
    let mut who = summary_only();
    who["staff"]["permissions"] = json!(["projects.read"]);
    who["methods"] = json!(["program.batches", "project.list", "project.plan.get"]);
    server.staff.answer(WHOAMI, Answer::data(who));
    server.staff.answer("project.list", only(0));
    let reply = server
        .call(
            TOOL,
            json!({ "project_id": PORTAL, "sections": ["members", "links", "tasks", "plan"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["tasks"],
        json!({ "available": false, "reason": "This needs the tasks.read permission." })
    );
    assert_eq!(answer["project"], portal());
    assert_eq!(answer["members"], members());
    assert_eq!(answer["links"], links());
    assert_eq!(answer["plan"], plan());
    assert_eq!(batches(&server), [["project.list", "project.plan.get"]]);
    assert_nothing_leaked(&reply);

    // The list needs no tasks, and has everything for this role.
    server
        .staff
        .answer("project.list", Answer::fixture("projects__project_list"));
    let listed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(listed["projects"], rows());
    assert!(listed.get("members").is_none(), "{listed}");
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
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "tasks", "reason": "This needs the tasks.read permission." }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rows_in_the_short_form_are_never_read_as_projects_without_members() {
    // `whoami` can be half a minute old. Someone who had projects.read a moment ago is sent the
    // short rows without any refusal.
    let server = server().await;
    server.staff.answer(
        "project.list",
        Answer::fixture("projects__project_list_summary"),
    );
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    assert_eq!(answer["projects"], short_rows());
    assert_eq!(
        answer["members"],
        json!({ "available": false, "reason": NEEDS_PROJECTS_READ })
    );
    assert!(answer["counts"].get("roles").is_none(), "{answer}");
    assert!(!reply.text.contains("member_count"), "{}", reply.text);

    // And the staff API ignored the intern: every project came back, none of them this
    // intern's as far as anyone can tell.
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    assert_eq!(
        reply.json(),
        json!({
            "projects": { "available": false, "reason": NEEDS_PROJECTS_READ },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );

    // One project in the short form: its members and links are not said to be none.
    let summary = fixture("projects__project_list_summary");
    server.staff.answer(
        "project.list",
        Answer::data(json!({ "items": [summary["items"][0]], "total": 1 })),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "project_id": PORTAL, "sections": ["members", "links", "link_addresses"] }),
        )
        .await
        .json();
    let unavailable = json!({ "available": false, "reason": NEEDS_PROJECTS_READ });
    assert_eq!(answer["project"], short_rows()[0]);
    assert_eq!(answer["members"], unavailable);
    assert_eq!(answer["links"], unavailable);
    assert_eq!(answer["link_addresses"], unavailable);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_without_the_permission_is_told_so_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let reason = "This needs the projects.read or projects.summary permission.";
    for (arguments, part) in [
        (json!({}), "projects"),
        (json!({ "search": "portal" }), "projects"),
        (json!({ "application_id": ASHA }), "projects"),
        (
            json!({ "project_id": PORTAL, "sections": ["plan"] }),
            "project",
        ),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        let mut expected = json!({ "scope": { "test_mode": false }, "truncated": false });
        expected[part] = json!({ "available": false, "reason": reason });
        assert_eq!(reply.json(), expected, "{arguments}");
    }
    assert_eq!(server.staff.seen().len(), 4, "who the key is, four times");
    assert!(server.staff.reads().is_empty());

    // A mentor has projects.read and tasks.read. (The staff API itself sends such a role only
    // the projects their own interns are on.)
    let other = self::server().await;
    other.staff.answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let listed = other.call(TOOL, json!({ "batch": "Batch 1" })).await.json();
    assert_eq!(listed["projects"], rows());
    assert!(listed.get("members").is_none());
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
async fn a_test_mode_key_gets_answers_marked_as_test_data() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let listed = server.call(TOOL, json!({})).await.json();
    assert_eq!(listed["scope"]["test_mode"], true);
    assert_eq!(listed["scope"]["batch"], "Batch 2");
    // The key decides: no argument and no param says "test mode".
    let params = server.staff.params_of("project.list");
    assert!(params.get("testMode").is_none(), "{params}");

    // A project made in Test mode opens, and says what it is.
    server.staff.answer("project.list", only(3));
    let answer = server
        .call(TOOL, json!({ "project_id": CHECKLIST }))
        .await
        .json();
    assert_eq!(answer["scope"], json!({ "test_mode": true }));
    assert_eq!(answer["project"]["test_project"], true);

    // A real project's id is refused by the staff API for such a key, and that is passed on.
    let test_scope = "A Test-mode key opens test accounts and their records only. Check the id, \
        or use a regular key for real records.";
    let refused = Answer::refusal(403, "TEST_SCOPE", test_scope);
    server.staff.answer("project.list", refused.clone());
    let reply = server.call(TOOL, json!({ "project_id": PORTAL })).await;
    assert_eq!(reply.error(), format!("TEST_SCOPE: {test_scope}"));
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    assert_eq!(reply.error(), format!("TEST_SCOPE: {test_scope}"));

    // A refusal of one part only is said in that part, and the rest is answered.
    server.staff.answer("project.list", only(0));
    server.staff.answer("project.plan.get", refused);
    let answer = server
        .call(
            TOOL,
            json!({ "project_id": PORTAL, "sections": ["members", "plan"] }),
        )
        .await
        .json();
    assert_eq!(answer["members"], members());
    assert_eq!(
        answer["plan"],
        json!({ "available": false, "reason": format!("TEST_SCOPE: {test_scope}") })
    );
}

// ---------------------------------------------------------------------------------------------
// One project
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_project_is_opened_with_its_members_links_and_task_numbers() {
    let server = server().await;
    server.staff.answer("project.list", only(0));
    // The project is handed in task by task, and nobody owes it whole.
    server.staff.answer_when(
        "task.list",
        json!({ "kind": "project" }),
        Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {} } })),
    );
    let reply = server.call(TOOL, json!({ "project_id": PORTAL })).await;

    assert_eq!(
        reply.json(),
        json!({
            "project": portal(),
            "members": members(),
            "links": links(),
            "tasks": { "tasks": task_numbers() },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, then one batch. No batch is asked about: an id finds its project
    // wherever it is. Never `taskId` on project.list, never `id` or `taskId` on task.list.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({ "method": "project.list", "params": { "id": PORTAL, "page": 1, "pageSize": 1 } }),
            json!({
                "method": "task.list",
                "params": { "projectId": PORTAL, "kind": "task", "page": 1, "pageSize": 1 }
            }),
            json!({
                "method": "task.list",
                "params": { "projectId": PORTAL, "kind": "project", "page": 1, "pageSize": 1 }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_project_that_is_handed_in_whole_says_how_many_interns_have_handed_it_in() {
    let server = server().await;
    server.staff.answer("project.list", only(1));
    let reply = server
        .call(
            TOOL,
            json!({ "project_id": LANDING, "sections": ["tasks"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["project"]["hand_in"], "whole_project");
    assert_eq!(answer["project"]["plan_visible_to_interns"], false);
    assert!(
        answer["project"].get("batch").is_none(),
        "a project without a batch of its own is not said to be in one"
    );
    assert_eq!(
        answer["project"]["description"],
        "Brief: a new landing page for the careers site, built from the approved designs."
    );
    assert_eq!(
        answer["tasks"],
        json!({
            "tasks": task_numbers(),
            "whole_project_hand_ins": whole_project_numbers()
        })
    );
    // Only what was asked for.
    assert!(answer.get("members").is_none() && answer.get("links").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_plan_and_the_addresses_of_links_come_only_when_they_are_named() {
    let server = server().await;
    server.staff.answer("project.list", only(0));

    // Not by default.
    let reply = server.call(TOOL, json!({ "project_id": PORTAL })).await;
    let answer = reply.json();
    assert!(answer.get("plan").is_none() && answer.get("link_addresses").is_none());
    assert!(!reply.text.contains("olentra-example"), "{}", reply.text);
    assert!(!reply.text.contains("Ask your mentor"), "{}", reply.text);
    assert!(!reply.text.contains("timeline component"), "{}", reply.text);
    assert_eq!(
        batches(&server),
        [["project.list", "task.list(task)", "task.list(project)"]]
    );

    // The plan: its start, how long it is, and whether interns see it.
    server.staff.forget();
    let reply = server
        .call(TOOL, json!({ "project_id": PORTAL, "sections": ["plan"] }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "project": portal(),
            "plan": plan(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_eq!(batches(&server), [["project.list", "project.plan.get"]]);
    assert_eq!(
        server.staff.params_of("project.plan.get"),
        json!({ "projectId": PORTAL })
    );
    assert_nothing_leaked(&reply);

    // The addresses: whole, unless a link has to be removed, and never for a staff-only link.
    server.staff.forget();
    let reply = server
        .call(
            TOOL,
            json!({ "project_id": PORTAL, "sections": ["link_addresses"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["link_addresses"], link_addresses());
    assert!(answer.get("links").is_none());
    assert_eq!(batches(&server), [["project.list"]]);
    assert_nothing_leaked(&reply);

    // Sections are taken once each, whatever the order they are named in.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({
                "project_id": PORTAL,
                "sections": ["plan", "tasks", "plan", "link_addresses", "links", "members"]
            }),
        )
        .await
        .json();
    assert_eq!(answer["members"], members());
    assert_eq!(answer["links"], links());
    assert_eq!(answer["link_addresses"], link_addresses());
    assert_eq!(answer["plan"], plan());
    assert_eq!(
        batches(&server),
        [[
            "project.list",
            "task.list(task)",
            "task.list(project)",
            "project.plan.get"
        ]]
    );
    // An empty list of sections is the default one.
    let answer = server
        .call(TOOL, json!({ "project_id": PORTAL, "sections": [] }))
        .await
        .json();
    assert!(answer.get("members").is_some() && answer.get("plan").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_plan_is_an_excerpt_and_no_plan_is_said_plainly() {
    let server = server().await;
    server.staff.answer("project.list", only(0));
    let ask = json!({ "project_id": PORTAL, "sections": ["plan"] });

    // A long plan: its first 4,000 characters, and how long it is in all.
    let long = format!(
        "# Plan\n\n{}Room: https://zoom.us/j/98765432101?pwd=HIDDEN-zoom",
        "Read the code and write down what you find. ".repeat(400)
    );
    server.staff.answer(
        "project.plan.get",
        Answer::data(json!({ "markdown": long, "revision": 9, "visibleToInterns": false })),
    );
    let reply = server.call(TOOL, ask.clone()).await;
    let answer = reply.json();
    let excerpt = answer["plan"]["excerpt"].as_str().unwrap();
    assert!(excerpt.starts_with("# Plan\n\nRead the code"), "{excerpt}");
    assert!(
        excerpt.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{excerpt}"
    );
    assert!(
        excerpt.chars().count() <= 4_010,
        "{}",
        excerpt.chars().count()
    );
    assert_eq!(answer["plan"]["characters"], long.chars().count());
    assert_eq!(answer["plan"]["complete"], false);
    assert_eq!(answer["plan"]["visible_to_interns"], false);
    assert_eq!(answer["truncated"], false);
    assert_nothing_leaked(&reply);

    // No plan.
    server.staff.answer(
        "project.plan.get",
        Answer::data(json!({ "markdown": "", "revision": 0, "visibleToInterns": true })),
    );
    let answer = server.call(TOOL, ask.clone()).await.json();
    assert_eq!(answer["plan"], json!({ "on_record": false }));

    // A reply without the text is not "no plan".
    for data in [
        json!({ "revision": 3 }),
        json!({ "markdown": null }),
        json!(["plan"]),
    ] {
        server
            .staff
            .answer("project.plan.get", Answer::data(data.clone()));
        let answer = server.call(TOOL, ask.clone()).await.json();
        assert_eq!(
            answer["plan"],
            json!({ "available": false, "reason": UNREADABLE }),
            "{data}"
        );
        assert_eq!(answer["project"], portal(), "{data}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_section_whose_read_failed_says_so_and_every_other_section_stands() {
    let unavailable = "The internship database is temporarily unavailable. Please retry.";
    let failed =
        json!({ "available": false, "reason": format!("SERVICE_UNAVAILABLE: {unavailable}") });
    let all = json!({
        "project_id": PORTAL,
        "sections": ["members", "links", "tasks", "plan"]
    });

    // The plan.
    let server = server().await;
    server.staff.answer("project.list", only(0));
    server.staff.answer(
        "project.plan.get",
        Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable),
    );
    let answer = server.call(TOOL, all.clone()).await.json();
    assert_eq!(answer["plan"], failed);
    assert_eq!(answer["project"], portal());
    assert_eq!(answer["members"], members());
    assert_eq!(answer["links"], links());
    assert_eq!(answer["tasks"]["tasks"], task_numbers());

    // What the staff API says about a plan this role may not open, in its own words.
    for (refusal, reason) in [
        (
            Answer::refusal(403, "FORBIDDEN", "This project isn't one of your interns'."),
            "FORBIDDEN: This project isn't one of your interns'.",
        ),
        (
            Answer::refusal(404, "NOT_FOUND", "Project unavailable."),
            "NOT_FOUND: Project unavailable.",
        ),
    ] {
        server.staff.answer("project.plan.get", refusal);
        let answer = server.call(TOOL, all.clone()).await.json();
        assert_eq!(
            answer["plan"],
            json!({ "available": false, "reason": reason })
        );
        assert_eq!(answer["members"], members());
    }

    // One of the two task numbers: the other one stands, and neither is shown as zero.
    let server = self::server().await;
    server.staff.answer("project.list", only(1));
    server.staff.answer_when(
        "task.list",
        json!({ "kind": "project" }),
        Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable),
    );
    let answer = server
        .call(TOOL, json!({ "project_id": LANDING }))
        .await
        .json();
    assert_eq!(
        answer["tasks"],
        json!({ "tasks": task_numbers(), "whole_project_hand_ins": failed })
    );
    server.staff.answer_when(
        "task.list",
        json!({ "kind": "task" }),
        Answer::data(json!({ "items": [], "counts": { "statuses": {} } })),
    );
    let answer = server
        .call(TOOL, json!({ "project_id": LANDING }))
        .await
        .json();
    assert_eq!(
        answer["tasks"]["tasks"],
        json!({ "available": false, "reason": UNREADABLE }),
        "numbers without their total are not zero tasks"
    );
    assert_eq!(answer["members"]["member_count"], 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_the_project_itself_there_is_no_answer() {
    let server = server().await;
    let ask = json!({ "project_id": PORTAL, "sections": ["members", "tasks", "plan"] });

    // No such project, or none this role may see.
    server.staff.answer(
        "project.list",
        Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {} } })),
    );
    let reply = server.call(TOOL, ask.clone()).await;
    assert_eq!(
        reply.error(),
        "NOT_FOUND: No project with this project_id is visible to this role. Check the id with \
         list_intern_projects; a mentor sees only the projects their own interns are on."
    );
    assert!(!reply.text.contains("timeline component"), "{}", reply.text);

    // Another project than the one asked for is not an answer.
    server.staff.answer("project.list", only(1));
    assert_eq!(server.call(TOOL, ask.clone()).await.error(), UNREADABLE);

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
                503,
                "SERVICE_UNAVAILABLE",
                "The internship database is temporarily unavailable. Please retry.",
            ),
            "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry.",
        ),
        (Answer::data(json!({ "total": 1 })), UNREADABLE),
        (Answer::data(json!(["not", "a", "list"])), UNREADABLE),
        (Answer::data(Value::Null), UNREADABLE),
    ] {
        server.staff.answer("project.list", answer);
        let reply = server.call(TOOL, ask.clone()).await;
        assert_eq!(reply.error(), expected);
        assert_nothing_leaked(&reply);
    }

    // The batch refused as a whole: the staff API's sentence, and no part of an answer.
    server.staff.answer("project.list", only(0));
    server.staff.answer(
        "/batch",
        Answer::refusal(
            429,
            "RATE_LIMITED",
            "This key has used its 300 reads for this minute. Wait a minute, then retry.",
        ),
    );
    let reply = server.call(TOOL, ask).await;
    assert_eq!(
        reply.error(),
        "RATE_LIMITED: This key has used its 300 reads for this minute. Wait a minute, then retry."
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
             for a smaller page. Ask for a smaller page_size. Narrow the list with status, \
             batch, role_id, application_id or search.",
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
        server.staff.answer("project.list", answer);
        for arguments in [json!({ "batch": "all" }), json!({ "application_id": ASHA })] {
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), expected, "{arguments}");
        }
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
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("project.list", Answer::data(data.clone()));
        for arguments in [json!({ "batch": "all" }), json!({ "application_id": ASHA })] {
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), UNREADABLE, "{data} {arguments}");
        }
    }

    // Without its counts the list still stands, and the counts are not passed off as zero.
    let mut list = fixture("projects__project_list");
    list.as_object_mut().unwrap().remove("counts");
    server.staff.answer("project.list", Answer::data(list));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["projects"], rows());
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": UNREADABLE })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("projects__project_list");
    list["items"][0]["progress"] = json!("forty");
    list["items"][0]["dueOn"] = json!(20261220);
    list["items"][0]["members"] = json!({ "not": "a list" });
    list["items"][0]["links"] = json!("https://CANARY-not-a-list.example.com");
    list["items"][0]["resourceTeams"] = json!(7);
    list["items"][1]["hasPlan"] = json!("yes");
    list["items"][1]["handIn"] = json!(["project"]);
    list["items"][1]["team"] = json!("everyone");
    list["items"][2] = json!("not a row");
    list["counts"]["programs"] = json!(["not", "a", "map"]);
    server.staff.answer("project.list", Answer::data(list));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let listed = answer["projects"].as_array().unwrap();
    assert_eq!(listed.len(), 3, "what is not a row is not a row");
    assert_eq!(
        listed[0],
        json!({
            "project_id": PORTAL,
            "name": "Applicant portal redesign",
            "status": "In progress",
            "created_on": "2026-11-20",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "hand_in": "task_by_task",
            "has_plan": true,
            "plan_visible_to_interns": true,
            "member_count": 2,
            "link_count": 0
        }),
        "no progress, no day and no names are left out, not written as none"
    );
    assert!(listed[1].get("has_plan").is_none() && listed[1].get("hand_in").is_none());
    assert_eq!(listed[1]["member_count"], 2, "counted from the members");
    assert!(answer["counts"].get("roles").is_none(), "{answer}");
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    // The four projects of the fixture, over and over.
    let fixture_rows = fixture("projects__project_list")["items"].clone();
    let page = |rows: Vec<Value>| {
        Answer::data(json!({
            "items": rows,
            "total": 50,
            "counts": { "statuses": { "In progress": 50 }, "programs": { "Software Engineer Intern": 50 } }
        }))
    };
    let ordinary: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = fixture_rows[number % 4].clone();
            row["id"] = json!(format!("PRJ-00000000-0000-4000-8000-{number:012}"));
            row
        })
        .collect();
    server.staff.answer("project.list", page(ordinary));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["projects"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    // The largest page there is, under the size an answer aims for.
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes for 50 rows",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // Every name as long as its field allows, in a script of three bytes a character.
    let long: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = fixture_rows[0].clone();
            row["id"] = json!(format!("PRJ-00000000-0000-4000-8000-{number:012}"));
            row["name"] = json!("परियोजना ".repeat(60));
            row["program"] = json!("भूमिका ".repeat(60));
            row["batch"] = json!("बैच ".repeat(100));
            for member in row["members"].as_array_mut().unwrap() {
                member["name"] = json!("नाम ".repeat(100));
            }
            row
        })
        .collect();
    server.staff.answer("project.list", page(long));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["projects"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Narrow the list with \
             status, batch, role_id, application_id or search."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    let name = answer["projects"][0]["name"].as_str().unwrap();
    assert!(
        name.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{name}"
    );
    assert_eq!(
        answer["projects"][kept - 1]["project_id"],
        format!("PRJ-00000000-0000-4000-8000-{:012}", kept - 1)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_project_with_long_texts_everywhere_is_shortened_to_fit_and_says_so() {
    let server = server().await;
    // A hundred interns with long names, twenty links with long labels and notes, a long
    // description and a long plan, all in a script of three bytes a character.
    let mut row = fixture("projects__project_list")["items"][0].clone();
    row["description"] = json!("विवरण ".repeat(800));
    let member = row["members"][0].clone();
    let intern = row["teamInterns"][0].clone();
    let members: Vec<Value> = (0..100)
        .map(|number| {
            let mut member = member.clone();
            member["id"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
            member["name"] = json!("नाम ".repeat(40));
            member
        })
        .collect();
    let interns: Vec<Value> = (0..100)
        .map(|number| {
            let mut intern = intern.clone();
            intern["applicationId"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
            intern
        })
        .collect();
    row["team"] = json!(
        (0..100)
            .map(|number| format!("OL-00000000-0000-4000-8000-{number:012}"))
            .collect::<Vec<_>>()
    );
    row["members"] = json!(members);
    row["teamInterns"] = json!(interns);
    let link = row["links"][0].clone();
    row["links"] = json!(
        (0..20)
            .map(|_| {
                let mut link = link.clone();
                link["label"] = json!("कड़ी ".repeat(30));
                link["note"] = json!("टिप्पणी ".repeat(60));
                link
            })
            .collect::<Vec<_>>()
    );
    server.staff.answer(
        "project.list",
        Answer::data(json!({ "items": [row], "total": 1, "counts": { "statuses": {} } })),
    );
    server.staff.answer(
        "project.plan.get",
        Answer::data(json!({ "markdown": "योजना ".repeat(15_000), "visibleToInterns": true })),
    );
    let reply = server
        .call(
            TOOL,
            json!({
                "project_id": PORTAL,
                "sections": ["members", "links", "tasks", "plan", "link_addresses"]
            }),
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
    // Forty of the hundred members are listed, and the answer says how many there are.
    assert_eq!(answer["members"]["members"].as_array().unwrap().len(), 40);
    assert_eq!(answer["members"]["member_count"], 100);
    assert_eq!(answer["members"]["more_members"], 60);
    assert_eq!(answer["project"]["member_count"], 100);
    assert_eq!(answer["links"]["links"].as_array().unwrap().len(), 20);
    assert_eq!(answer["plan"]["characters"], 89_999);
    assert_eq!(answer["plan"]["complete"], false);
    // Ids and addresses are never cut.
    assert_eq!(
        answer["members"]["members"][39]["application_id"],
        "OL-00000000-0000-4000-8000-000000000039"
    );
    assert_eq!(
        answer["members"]["members"][0]["email"],
        "asha.verma@example.com"
    );
    assert_nothing_leaked(&reply);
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

    assert_eq!(tool["title"], "Interns' projects");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Projects page: "));
    assert!(description.len() <= 1_024, "{}", description.len());
    for said in [
        "Returns one row per project",
        "progress_percent",
        "days_overdue",
        "With project_id it returns that one project",
        "links (kind, label and site)",
        "on request an excerpt of its plan or the links' addresses",
        "which projects an intern is on (application_id)",
        "Without batch it lists the current batch, and every batch with search or application_id",
        "A mentor sees only projects their own interns are on",
        "projects.read",
        "projects.summary alone",
        "tasks.read",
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
            "page",
            "page_size",
            "project_id",
            "role_id",
            "search",
            "sections",
            "sort_by",
            "sort_dir",
            "status",
            "without_batch"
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
        json!({ "type": "string", "enum": ["Planning", "In progress", "In review", "Completed"] })
    );
    assert_eq!(
        without_description("sort_by"),
        json!({
            "type": "string",
            "enum": ["created_on", "due_on", "name", "progress", "status", "role"]
        })
    );
    assert_eq!(
        without_description("sort_dir"),
        json!({ "type": "string", "enum": ["asc", "desc"] })
    );
    assert_eq!(
        without_description("sections"),
        json!({
            "type": "array",
            "items": {
                "type": "string",
                "enum": ["members", "links", "tasks", "plan", "link_addresses"]
            }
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
    assert_eq!(
        without_description("without_batch"),
        json!({ "type": "boolean" })
    );
    for text in ["project_id", "application_id", "batch", "role_id", "search"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // The batch rule is said where the batch is chosen, and what a section holds where the
    // sections are.
    let batch = properties["batch"]["description"].as_str().unwrap();
    assert!(
        batch.contains("every batch when search or application_id is given")
            && batch.contains("one without a batch in the batch of the interns on it"),
        "{batch}"
    );
    let sections = properties["sections"]["description"].as_str().unwrap();
    assert!(
        sections.contains("Only when listed here: plan")
            && sections.contains("a link for staff only never shows its address"),
        "{sections}"
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let list = fixture("projects__project_list").to_string().to_lowercase();
    let numbers = fixture("projects__task_list_counts")
        .to_string()
        .to_lowercase();
    let plan = fixture("projects__project_plan_get")
        .to_string()
        .to_lowercase();
    let all = format!("{list}{numbers}{plan}");
    for hidden in NEVER_IN_AN_ANSWER {
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in the fixtures, so its absence from an answer proves nothing"
        );
    }
    for field in [
        "\"access\"",
        "\"overrides\"",
        "\"github\"",
        "githubaccount",
        "teamsources",
        "copiedfrom",
        "assignmentid",
        "accountid",
        "college",
        "resolvedmemberids",
    ] {
        assert!(list.contains(field), "{field}");
    }
    assert!(list.contains("brief:") && list.contains("rebuild the status page"));
    assert!(list.contains("zoom.us/j/") && list.contains("join.slack.com/t/"));
    assert!(plan.contains("zoom.us/j/") && plan.contains("join.slack.com/t/"));
    // A link for staff only whose address is in the fixture all the same, and a signed link.
    assert!(list.contains("canary-staff-only.example.com") && list.contains("?sig="));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mentor_is_told_that_a_project_is_shown_in_part() {
    let server = server().await;
    let admin = server.call(TOOL, json!({})).await.json();
    assert!(admin.get("note").is_none(), "{admin}");
    let mentored = self::server().await;
    let mut who = fixture("whoami_admin");
    who["staff"]["mentoring"] = json!(true);
    mentored.staff.answer(WHOAMI, Answer::data(who));
    let listed = mentored.call(TOOL, json!({})).await.json();
    mentored.staff.answer("project.list", only(0));
    let one = mentored
        .call(TOOL, json!({ "project_id": PORTAL }))
        .await
        .json();
    for answer in [listed, one] {
        assert_eq!(
            answer["note"],
            "This key is a mentor's: only your own interns are named and counted on a project, \
             and task counts are of their tasks alone. Others may be on it too."
        );
    }
}
