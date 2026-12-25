//! `list_teams`: the list of teams, one team, and the interns who are in no team.

use olentra_admin_mcp::shape::{CUT_MARKER, HARD_CAP_BYTES, TARGET_BYTES};
use serde_json::{Value, json};

use crate::harness::{
    Answer, Seen, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply,
};

const TOOL: &str = "list_teams";
const TEAM_ID: &str = "TEAM-7a1b2c3d-0001-4aaa-8bbb-000000000001";
const PROJECT_ID: &str = "PRJ-11111111-2222-4333-8444-000000000001";
const ASHA: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";
const ROHAN: &str = "OL-1c2d3e4f-5678-4012-b456-789012345678";
const ZOYA: &str = "OL-2d3e4f50-6789-4123-8567-890123456789";

const NEEDS: &str = "This needs the teams.read or projects.read permission.";
const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";

/// Every read `list_teams` can make, and the fixture that answers it.
const READS: [(&str, &str); 6] = [
    ("program.batches", "program_batches"),
    ("team.list", "teams__team_list"),
    ("team.get", "teams__team_get"),
    ("team.tasks", "teams__team_tasks"),
    ("team.unassigned", "teams__team_unassigned"),
    ("team.batches", "teams__team_batches"),
];

/// A server whose stand-in knows three teams, one of them in full, and three interns who are in
/// no team. The fixtures hold what the portal's handlers send, also what the staff API takes out
/// before it answers: the tool must not pass any of it on, whatever it is sent.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    for (method, fixture) in READS {
        server.staff.answer(method, Answer::fixture(fixture));
    }
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (the mentor's account id, initials and avatar colours, colleges, GitHub logins,
/// skills, the ids of announcements, milestones and tasks, who stands where in a team task, and
/// whatever lies beyond a limit), an AI score, and the Zoom link, the Slack invite and the phone
/// numbers typed into the names and texts that are shown.
const NEVER_IN_AN_ANSWER: [&str; 13] = [
    "CANARY", "HIDDEN", "zoom", "slack", "98765", "ACC-", "initials", "avatar", "college",
    "github", "7.31", "ai_score", "skill",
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

/// The reads of one request, each by its method.
fn methods_of(request: &Seen) -> Vec<String> {
    request
        .calls()
        .iter()
        .map(|call| call["method"].as_str().unwrap().to_owned())
        .collect()
}

/// The three teams of the fixture as the list shows them: a team of twelve on six projects, of
/// which ten members and five projects are shown; a team built across all roles, with no mentor,
/// no lead and no project; and an intern working alone.
fn rows() -> Value {
    json!([
        {
            "team_id": TEAM_ID,
            "name": "Team Orion",
            "batch": "Batch 1",
            "role": "Software Engineer Intern",
            "status": "Active",
            "mentor": "Ishaan Rao (desk [phone removed])",
            "member_count": 12,
            "members": [
                { "application_id": ASHA, "name": "Asha Verma" },
                { "application_id": ROHAN, "name": "Rohan Mehta" },
                { "application_id": ZOYA, "name": "Zoya Khan" },
                { "application_id": "OL-3e4f5061-7890-4234-9678-901234567890", "name": "Kabir Das" },
                { "application_id": "OL-4f506172-8901-4345-a789-012345678901", "name": "Neha Sharma (WhatsApp [phone removed])" },
                { "application_id": "OL-50617283-9012-4456-b890-123456789012", "name": "Farhan Ali" },
                { "application_id": "OL-61728394-0123-4567-8901-234567890123", "name": "Meenal Joshi" },
                { "application_id": "OL-728394a5-1234-4678-9012-345678901234", "name": "Arjun Pillai" },
                { "application_id": "OL-8394a5b6-2345-4789-a123-456789012345", "name": "Sana Qureshi" },
                { "application_id": "OL-94a5b6c7-3456-4890-b234-567890123456", "name": "Vikram Nair" }
            ],
            "more_members": 2,
            "lead_application_id": ASHA,
            "projects": [
                { "project_id": PROJECT_ID, "name": "Applicant portal redesign", "status": "In progress" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000002", "name": "Landing page (standup on [link removed])", "status": "In review" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000003", "name": "Email templates", "status": "Completed" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000004", "name": "Onboarding checklist", "status": "Completed" },
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000005", "name": "Team chat [link removed]", "status": "Planning" }
            ],
            "more_projects": 1,
            "tasks_approved": 14,
            "tasks_total": 30,
            "created_at": "2026-10-14T05:30:00.000Z"
        },
        {
            "team_id": "TEAM-7a1b2c3d-0002-4aaa-8bbb-000000000002",
            "name": "Team Lyra",
            "batch": "Batch 1",
            "status": "Active",
            "member_count": 2,
            "members": [
                { "application_id": "OL-a5b6c7d8-4567-4901-8345-678901234567", "name": "Ira Bose" },
                { "application_id": "OL-b6c7d8e9-5678-4012-9456-789012345678", "name": "Dev Malhotra" }
            ],
            "projects": [],
            "tasks_approved": 0,
            "tasks_total": 0,
            "created_at": "2026-11-02T09:15:00.000Z"
        },
        {
            "team_id": "TEAM-7a1b2c3d-0003-4aaa-8bbb-000000000003",
            "name": "Tara Iyer",
            "batch": "Winter cohort",
            "role": "Product Design Intern",
            "status": "Active",
            "mentor": "Meera Nair",
            "member_count": 1,
            "members": [
                { "application_id": "OL-c7d8e9f0-6789-4123-a567-890123456789", "name": "Tara Iyer" }
            ],
            "projects": [
                { "project_id": "PRJ-11111111-2222-4333-8444-000000000006", "name": "Brand guidelines", "status": "Completed" }
            ],
            "tasks_approved": 3,
            "tasks_total": 3,
            "created_at": "2026-12-01T04:00:00.000Z"
        }
    ])
}

/// `team.batches` of the fixture as an answer shows it.
fn by_batch() -> Value {
    json!({ "batches": [
        { "batch": "Batch 1", "active_interns": 14, "in_a_team": 12, "without_team": 2 },
        { "batch": "Winter cohort", "active_interns": 4, "in_a_team": 1, "without_team": 3 }
    ] })
}

/// The team of the fixture as the view of one team starts.
fn team() -> Value {
    json!({
        "team_id": TEAM_ID,
        "name": "Team Orion",
        "batch": "Batch 1",
        "role": "Software Engineer Intern",
        "status": "Active",
        "mentor": "Ishaan Rao (desk [phone removed])",
        "member_count": 3,
        "lead_application_id": ASHA,
        "tasks_approved": 14,
        "tasks_total": 30,
        "created_at": "2026-10-14T05:30:00.000Z"
    })
}

fn members() -> Value {
    json!([
        {
            "application_id": ASHA,
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "role": "Software Engineer Intern",
            "intern_status": "Active",
            "mentor": "Ishaan Rao",
            "open_tasks": 4,
            "lead": true
        },
        {
            "application_id": ROHAN,
            "name": "Rohan Mehta",
            // A college's address made of an enrolment number is shown whole.
            "email": "9234567890@mail.example.org",
            "role": "Product Design Intern",
            "intern_status": "Paused",
            "mentor": "Meera Nair",
            "open_tasks": 0
        },
        {
            "application_id": ZOYA,
            "name": "Zoya Khan",
            "email": "zoya.khan@example.com",
            "open_tasks": 2
        }
    ])
}

fn projects() -> Value {
    json!([
        {
            "project_id": PROJECT_ID,
            "name": "Applicant portal redesign",
            "status": "In progress",
            "due_on": "2027-01-05",
            "members_not_on_it": 1
        },
        {
            "project_id": "PRJ-11111111-2222-4333-8444-000000000005",
            "name": "Team chat [link removed]",
            "status": "Planning",
            "due_on": "2027-01-20",
            "members_not_on_it": 0
        }
    ])
}

fn milestones() -> Value {
    json!([
        {
            "title": "Design review",
            "due_on": "2026-12-31",
            "status": "In progress",
            "owner": "Asha Verma",
            "owner_application_id": ASHA,
            "project_id": PROJECT_ID
        },
        { "title": "First release", "due_on": "2027-01-15", "status": "Planned" }
    ])
}

fn task_groups() -> Value {
    json!([
        {
            "title": "Write the release notes (template at [link removed])",
            "project_id": PROJECT_ID,
            "project": "Applicant portal redesign",
            "due_on": "2027-01-04",
            "required": true,
            "created_at": "2026-12-22T06:00:00.000Z",
            "approved": 1,
            "under_review": 1,
            "total": 3
        },
        {
            "title": "Set up the repository",
            "project_id": PROJECT_ID,
            "project": "Applicant portal redesign",
            "due_on": "2026-12-28",
            "required": false,
            "created_at": "2026-12-18T06:00:00.000Z",
            "approved": 2,
            "under_review": 0,
            "total": 2
        }
    ])
}

/// The three interns of the fixture who are in no team.
fn interns() -> Value {
    json!([
        {
            "application_id": "OL-d8e9f0a1-7890-4234-b678-901234567890",
            "name": "Aditi Rao",
            "email": "aditi.rao@example.com",
            "role": "Software Engineer Intern",
            "batch": "Batch 1"
        },
        {
            "application_id": "OL-e9f0a1b2-8901-4345-8789-012345678901",
            "name": "Dev Anand (WhatsApp [phone removed])",
            "email": "9234567890@mail.example.org",
            "role": "Product Design Intern, brief at [link removed]",
            "batch": "Batch 1"
        },
        {
            "application_id": "OL-f0a1b2c3-9012-4456-9890-123456789012",
            "name": "Lakshmi Menon",
            "email": "lakshmi.menon@example.com",
            "batch": "Winter cohort [link removed]"
        }
    ])
}

/// One team as `team.list` sends it, for the tests that need many: `members` people and two
/// projects.
fn team_row(number: usize, members: usize) -> Value {
    let people: Vec<Value> = (0..members)
        .map(|member| {
            json!({
                "id": format!("OL-{number:08}-0000-4000-8000-{member:012}"),
                "name": format!("Intern {number}-{member}"),
                "initials": "CANARY-initials",
                "avatarColor": "CANARY-avatarColor"
            })
        })
        .collect();
    json!({
        "id": format!("TEAM-00000000-0000-4000-8000-{number:012}"),
        "name": format!("Team {number}"),
        "batch": "Batch 1",
        "program": "Software Engineer Intern",
        "status": "Active",
        "leadId": format!("OL-{number:08}-0000-4000-8000-{:012}", 0),
        "memberCount": members,
        "createdOn": "2026-10-14T05:30:00.000Z",
        "archivedOn": null,
        "mentorId": "ACC-CANARY-mentorId",
        "mentorName": "Ishaan Rao",
        "progress": { "approved": 4, "total": 9 },
        "members": people,
        "projects": [
            { "id": format!("PRJ-00000000-0000-4000-8000-{number:012}"), "name": "Applicant portal redesign", "status": "In progress" },
            { "id": format!("PRJ-00000000-0000-4000-9000-{number:012}"), "name": "Onboarding checklist", "status": "Planning" }
        ]
    })
}

/// A page of `team.list`: `rows` of a scope that holds `total`.
fn page_of(rows: Vec<Value>, total: usize) -> Answer {
    Answer::data(json!({
        "items": rows,
        "total": total,
        "page": 1,
        "pageSize": 20,
        "counts": { "Active": total }
    }))
}

fn nothing() -> Answer {
    Answer::data(json!({ "items": [], "total": 0, "page": 1, "pageSize": 20, "counts": {} }))
}

// ---------------------------------------------------------------------------------------------
// The list of teams
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_list_shows_each_team_with_its_first_members_and_projects() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;

    assert_eq!(
        reply.json(),
        json!({
            "teams": rows(),
            "page": { "page": 1, "page_size": 20, "total": 3, "has_more": false },
            "counts": { "statuses": [
                { "name": "Active", "count": 3 },
                { "name": "Archived", "count": 1 }
            ] },
            "filters": { "status": "Active" },
            "interns_by_batch": by_batch(),
            "scope": {
                "batch": "all",
                "batch_was_default": false,
                "batch_basis": "intern's batch",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, then one batch: the list of Active teams (no status is sent for those)
    // and, beside it, how many interns each batch has in a team and in none.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        server.staff.reads(),
        [
            json!({ "method": "team.list", "params": { "page": 1, "pageSize": 20 } }),
            json!({ "method": "team.batches" }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_covers_the_current_batch_and_says_so() {
    let server = server().await;
    let answer = server.call(TOOL, json!({})).await.json();

    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 2",
            "batch_was_default": true,
            "batch_basis": "intern's batch",
            "test_mode": false
        })
    );
    assert_eq!(answer["teams"], rows());
    // Which batch is current, then the one batch.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 3);
    assert_eq!(methods_of(&seen[1]), ["program.batches"]);
    assert_eq!(methods_of(&seen[2]), ["team.list", "team.batches"]);
    assert_eq!(
        server.staff.params_of("team.list"),
        json!({ "page": 1, "pageSize": 20, "batch": "Batch 2" })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    for arguments in [
        json!({ "batch": "all" }),
        json!({ "team_id": TEAM_ID }),
        json!({ "view": "interns_without_team", "batch": "all" }),
    ] {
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
async fn every_argument_of_the_list_becomes_the_param_the_staff_api_reads() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({
                "view": "teams",
                "status": "Archived",
                "batch": " Batch 1 ",
                "search": "  orion ",
                "role": " Software Engineer Intern ",
                "without_project": true,
                "project_id": format!(" {PROJECT_ID} "),
                "page": 3,
                "page_size": 50
            }),
        )
        .await;
    assert!(!reply.is_error, "{}", reply.text);

    assert_eq!(
        server.staff.params_of("team.list"),
        json!({
            "page": 3,
            "pageSize": 50,
            "status": "Archived",
            "batch": "Batch 1",
            "program": "Software Engineer Intern",
            "noProject": true,
            "projectId": PROJECT_ID,
            "search": "orion"
        })
    );
    // With a batch named, nobody had to ask which one is current.
    assert_eq!(server.staff.reads().len(), 2);
    let answer = reply.json();
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 1",
            "batch_was_default": false,
            "batch_basis": "intern's batch",
            "test_mode": false
        })
    );
    // What was listed is said back, and what the role filter does and does not match.
    assert_eq!(
        answer["filters"],
        json!({
            "status": "Archived",
            "search": "orion",
            "role": "Software Engineer Intern",
            "role_note": "Only teams that were built for exactly this role are listed. A team \
                          built across all roles carries no role and is not among them, \
                          whatever its members' roles are.",
            "without_project": true,
            "project_id": PROJECT_ID
        })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 3, "has_more": false })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_status_is_sent_as_the_portal_reads_it() {
    let server = server().await;
    // Active teams are what `team.list` lists when it is sent no status; it takes no "Active".
    for (status, sent) in [
        (json!("Active"), None),
        (json!("Archived"), Some("Archived")),
        (json!("all"), Some("all")),
    ] {
        server.staff.forget();
        let answer = server
            .call(TOOL, json!({ "status": status.clone(), "batch": "all" }))
            .await
            .json();
        let params = server.staff.params_of("team.list");
        assert_eq!(
            params.get("status").and_then(Value::as_str),
            sent,
            "{status}"
        );
        assert_eq!(answer["filters"], json!({ "status": status }));
    }

    // An archived team says when it was archived.
    let mut list = fixture("teams__team_list");
    list["items"][2]["status"] = json!("Archived");
    list["items"][2]["archivedOn"] = json!("2026-12-20T10:00:00.000Z");
    server.staff.answer("team.list", Answer::data(list));
    let answer = server
        .call(TOOL, json!({ "status": "all", "batch": "all" }))
        .await
        .json();
    assert_eq!(answer["teams"][2]["status"], "Archived");
    assert_eq!(
        answer["teams"][2]["archived_at"],
        "2026-12-20T10:00:00.000Z"
    );
    assert!(answer["teams"][0].get("archived_at").is_none());

    // A value outside a list is refused by its schema, before the tool runs.
    for (argument, value) in [
        ("status", json!("active")),
        ("status", json!("Deleted")),
        ("view", json!("unassigned")),
        ("view", json!("Teams")),
        ("sections", json!(["members", "standup"])),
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
            json!({ "page_size": 0 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 10000.",
        ),
        // `team.list` answers any later page with its page 10,000, so none is asked for.
        (
            json!({ "page": 10_001 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 10000.",
        ),
        (
            json!({ "view": "interns_without_team", "page": 100_001 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        // The staff API takes a search of 60 characters here, not the usual 120.
        (
            json!({ "search": "x".repeat(61) }),
            "INVALID_REQUEST: search can be at most 60 characters long; this one has 61. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "search": "orion\nlyra" }),
            "INVALID_REQUEST: search must be plain text on one line, without tabs, line breaks \
             or other control characters.",
        ),
        (
            json!({ "role": "r".repeat(121) }),
            "INVALID_REQUEST: role can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "without_project": false }),
            "INVALID_REQUEST: without_project can only be true (it lists only teams that are on \
             no project). Leave it out to list everyone; the opposite cannot be asked for.",
        ),
        (
            json!({ "project_id": TEAM_ID }),
            "INVALID_REQUEST: project_id must be a project id, which starts with \"PRJ-\". This \
             looks like a team id: pass it as team_id.",
        ),
        (
            json!({ "team_id": PROJECT_ID }),
            "INVALID_REQUEST: team_id must be a team id, which starts with \"TEAM-\". This looks \
             like a project id: pass it as project_id.",
        ),
        (
            json!({ "team_id": ASHA }),
            "INVALID_REQUEST: team_id must be a team id, which starts with \"TEAM-\". This looks \
             like an application id: pass it as application_id.",
        ),
        (
            json!({ "team_id": "Team Orion" }),
            "INVALID_REQUEST: team_id must be a team id: \"TEAM-\" followed by letters, digits \
             and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "view": "team" }),
            "INVALID_REQUEST: view \"team\" needs team_id. It starts with \"TEAM-\" and is in \
             every row of view \"teams\".",
        ),
        (
            json!({ "view": "team", "team_id": "  " }),
            "INVALID_REQUEST: view \"team\" needs team_id. It starts with \"TEAM-\" and is in \
             every row of view \"teams\".",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not take cannot be sent to it.
    for (arguments, problem) in [
        (json!({ "mentor": "ishaan" }), "unknown field `mentor`"),
        (
            json!({ "role_id": "software-engineer" }),
            "unknown field `role_id`",
        ),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "sections": "members" }), "invalid type"),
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_argument_that_belongs_to_another_view_is_refused_and_not_ignored() {
    let server = server().await;
    let one = "It belongs to view \"team\".";
    let list = "It belongs to view \"teams\".";
    let lists = "It belongs to views \"teams\" and \"interns_without_team\".";
    let cases: Vec<(Value, String)> = vec![
        // One team has no filters and no pages. (With a team_id the view is "team".)
        (
            json!({ "team_id": TEAM_ID, "status": "all" }),
            format!("status does not go with view \"team\". {list}"),
        ),
        (
            json!({ "team_id": TEAM_ID, "batch": "Batch 1" }),
            format!("batch does not go with view \"team\". {lists}"),
        ),
        (
            json!({ "team_id": TEAM_ID, "search": "asha" }),
            format!("search does not go with view \"team\". {lists}"),
        ),
        (
            json!({ "team_id": TEAM_ID, "role": "Software Engineer Intern" }),
            format!("role does not go with view \"team\". {lists}"),
        ),
        (
            json!({ "team_id": TEAM_ID, "without_project": true }),
            format!("without_project does not go with view \"team\". {list}"),
        ),
        (
            json!({ "team_id": TEAM_ID, "project_id": PROJECT_ID }),
            format!("project_id does not go with view \"team\". {list}"),
        ),
        (
            json!({ "team_id": TEAM_ID, "page": 2 }),
            format!("page does not go with view \"team\". {lists}"),
        ),
        (
            json!({ "team_id": TEAM_ID, "page_size": 10 }),
            format!("page_size does not go with view \"team\". {lists}"),
        ),
        // A list is not about one team.
        (
            json!({ "view": "teams", "team_id": TEAM_ID }),
            format!("team_id does not go with view \"teams\". {one}"),
        ),
        (
            json!({ "sections": ["tasks"] }),
            format!("sections does not go with view \"teams\". {one}"),
        ),
        (
            json!({ "view": "interns_without_team", "team_id": TEAM_ID }),
            format!("team_id does not go with view \"interns_without_team\". {one}"),
        ),
        // Interns who are in no team have no team's status and no team's project.
        (
            json!({ "view": "interns_without_team", "status": "Archived" }),
            format!("status does not go with view \"interns_without_team\". {list}"),
        ),
        (
            json!({ "view": "interns_without_team", "without_project": true }),
            format!("without_project does not go with view \"interns_without_team\". {list}"),
        ),
        (
            json!({ "view": "interns_without_team", "project_id": PROJECT_ID }),
            format!("project_id does not go with view \"interns_without_team\". {list}"),
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.error(),
            format!("INVALID_REQUEST: {expected}"),
            "{arguments}"
        );
    }
    // An empty list of sections is the same as none.
    assert!(server.staff.seen().is_empty(), "{:?}", server.staff.seen());
    let reply = server
        .call(TOOL, json!({ "sections": [], "batch": "all" }))
        .await;
    assert_eq!(reply.json()["teams"], rows());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_page_block_says_whether_more_follows() {
    let server = server().await;
    // Ten of 45 teams: the second page of five.
    let rows: Vec<Value> = (10..20).map(|number| team_row(number, 2)).collect();
    server.staff.answer("team.list", page_of(rows, 45));
    let answer = server
        .call(TOOL, json!({ "batch": "all", "page": 2, "page_size": 10 }))
        .await
        .json();
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 10, "total": 45, "has_more": true })
    );
    assert_eq!(answer["teams"].as_array().unwrap().len(), 10);
    assert_eq!(
        server.staff.params_of("team.list"),
        json!({ "page": 2, "pageSize": 10 })
    );
    // The last page, and the page after it: nothing follows either.
    for (page, has_more) in [(4, true), (5, false), (6, false)] {
        let answer = server
            .call(
                TOOL,
                json!({ "batch": "all", "page": page, "page_size": 10 }),
            )
            .await
            .json();
        assert_eq!(
            answer["page"],
            json!({ "page": page, "page_size": 10, "total": 45, "has_more": has_more })
        );
    }

    // The interns who are in no team are paged by the staff API in the same way.
    let mut interns = fixture("teams__team_unassigned");
    interns["total"] = json!(41);
    server
        .staff
        .answer("team.unassigned", Answer::data(interns));
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({ "view": "interns_without_team", "batch": "all", "page": 2 }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 20, "total": 41, "has_more": true })
    );
    assert_eq!(
        server.staff.params_of("team.unassigned"),
        json!({ "page": 2, "pageSize": 20 })
    );
}

// ---------------------------------------------------------------------------------------------
// The batch rule
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_search_or_a_project_without_a_batch_looks_in_every_batch() {
    let server = server().await;
    for (arguments, batch) in [
        (json!({ "search": "orion" }), None),
        (json!({ "project_id": PROJECT_ID }), None),
        (
            json!({ "search": "orion", "batch": "Batch 1" }),
            Some("Batch 1"),
        ),
        (json!({ "project_id": PROJECT_ID, "batch": "ALL" }), None),
        (
            json!({ "view": "interns_without_team", "search": "aditi" }),
            None,
        ),
    ] {
        server.staff.forget();
        let answer = server.call(TOOL, arguments.clone()).await.json();
        let list = server
            .staff
            .reads()
            .into_iter()
            .find(|read| read["method"] != "team.batches")
            .unwrap();
        assert_eq!(
            list["params"].get("batch").and_then(Value::as_str),
            batch,
            "{arguments}"
        );
        assert_eq!(
            server.staff.reads().len(),
            2,
            "no need to ask which batch is current: {arguments}"
        );
        assert_eq!(answer["scope"]["batch"], batch.unwrap_or("all"));
        assert_eq!(answer["scope"]["batch_was_default"], false);
    }

    // A filter that names no team and no person is still browsing.
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "without_project": true, "status": "all" }))
        .await
        .json();
    assert_eq!(
        server.staff.params_of("team.list"),
        json!({ "page": 1, "pageSize": 20, "status": "all", "batch": "Batch 2", "noProject": true })
    );
    assert_eq!(answer["scope"]["batch_was_default"], true);
    // And so is a role for the interns who are in no team.
    server.staff.forget();
    server
        .call(
            TOOL,
            json!({ "view": "interns_without_team", "role": "software-engineer" }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.params_of("team.unassigned"),
        json!({ "page": 1, "pageSize": 20, "batch": "Batch 2", "program": "software-engineer" })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_teams_in_the_default_batch_points_at_the_batches_that_have_some() {
    let server = server().await;
    // New applications go to Batch 2, where nobody has joined yet: the teams are elsewhere.
    server.staff.answer("team.list", nothing());
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();

    assert_eq!(answer["teams"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(answer["counts"], json!({ "statuses": [] }));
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
                           because no batch was given. To look elsewhere, pass batch with one \
                           of the names in other_batches, or batch \"all\" for every batch."
        })
    );
    // Beside the hint: where interns are in teams. Batch 2 is not among them at all.
    assert_eq!(answer["interns_by_batch"], by_batch());
    assert_nothing_leaked(&reply);

    // A batch that was named and holds no team says so the same way, without "the default".
    let named = server
        .call(TOOL, json!({ "batch": "Batch 2" }))
        .await
        .json();
    assert_eq!(
        named["scope"]["batch_hint"],
        "Nothing matched in Batch 2. To look elsewhere, pass batch with one of the names in \
         other_batches, or batch \"all\" for every batch."
    );
    // A batch nobody has heard of.
    let unknown = server
        .call(TOOL, json!({ "batch": "Batch 9" }))
        .await
        .json();
    assert_eq!(
        unknown["scope"]["batch_hint"],
        "There is no batch named \"Batch 9\". To look elsewhere, pass batch with one of the \
         names in other_batches, or batch \"all\" for every batch."
    );
    assert_eq!(
        unknown["scope"]["other_batches"].as_array().unwrap().len(),
        3
    );

    // Every batch was asked for and nothing matched: there is nowhere else to look.
    let everywhere = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());
    assert_eq!(everywhere["interns_by_batch"], by_batch());

    // The same for the interns who are in no team.
    server.staff.answer(
        "team.unassigned",
        Answer::data(json!({ "items": [], "total": 0, "page": 1, "pageSize": 20 })),
    );
    let interns = server
        .call(TOOL, json!({ "view": "interns_without_team" }))
        .await
        .json();
    assert_eq!(interns["interns_without_team"], json!([]));
    assert_eq!(
        interns["scope"]["other_batches"].as_array().unwrap().len(),
        2
    );
    assert!(
        interns["scope"]["batch_hint"]
            .as_str()
            .unwrap()
            .starts_with("Nothing matched in Batch 2, the current batch")
    );
}

// ---------------------------------------------------------------------------------------------
// One team
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_team_is_the_team_with_its_members_projects_and_milestones() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "team_id": TEAM_ID })).await;

    assert_eq!(
        reply.json(),
        json!({
            "team": team(),
            "members": members(),
            "projects": projects(),
            "milestones": milestones(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // One read: no batch has to be known for a team that was named, and its tasks were not
    // asked for.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "team.get", "params": { "id": TEAM_ID } })]
    );

    // Naming the view changes nothing, and the id is trimmed.
    server.staff.forget();
    let named = server
        .call(
            TOOL,
            json!({ "view": "team", "team_id": format!("  {TEAM_ID} ") }),
        )
        .await;
    assert_eq!(named.text, reply.text);
    assert_eq!(server.staff.params_of("team.get"), json!({ "id": TEAM_ID }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn announcements_and_tasks_come_only_when_they_are_asked_for() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "team_id": TEAM_ID, "sections": ["tasks", "announcements"] }),
        )
        .await;
    let answer = reply.json();

    // The team, and the two parts that were named; not the three that come by themselves.
    let mut names: Vec<&str> = answer
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "announcements",
            "not_shown",
            "scope",
            "tasks",
            "team",
            "truncated"
        ]
    );
    assert_eq!(answer["team"], team());
    assert_eq!(answer["tasks"], task_groups());
    assert_eq!(answer["truncated"], false);

    // The five announcements the portal lists first, each as its title and the start of its
    // text. The sixth is said to be there and is not shown.
    let announcements = answer["announcements"].as_array().unwrap();
    assert_eq!(announcements.len(), 5);
    assert_eq!(answer["not_shown"], json!({ "announcements": 1 }));
    assert_eq!(
        announcements[1],
        json!({
            "title": "Demo day on Friday",
            "pinned": false,
            "created_at": "2026-12-18T11:30:00.000Z",
            "excerpt": "Each of you shows one thing you built."
        })
    );
    // The long one is an excerpt: 300 characters of it, with the links and the number that were
    // typed into it taken out first.
    let first = &announcements[0];
    assert_eq!(first["title"], "Standup moves to 10:30");
    assert_eq!(first["pinned"], true);
    let excerpt = first["excerpt"].as_str().unwrap();
    assert!(
        excerpt.starts_with(
            "From Monday we meet at 10:30 India time. Join at [link removed] or use the backup \
             room [link removed]"
        ),
        "{excerpt}"
    );
    assert!(
        excerpt.contains("call Ishaan on [phone removed]."),
        "{excerpt}"
    );
    assert!(excerpt.ends_with(CUT_MARKER), "{excerpt}");
    assert_eq!(
        excerpt.chars().count(),
        300 + CUT_MARKER.chars().count(),
        "{excerpt}"
    );
    assert_nothing_leaked(&reply);

    // One batch of two reads, both by the team's id.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        server.staff.reads(),
        [
            json!({ "method": "team.get", "params": { "id": TEAM_ID } }),
            json!({ "method": "team.tasks", "params": { "id": TEAM_ID } }),
        ]
    );

    // Every part at once, in whatever order and however often it is named.
    let all = server
        .call(
            TOOL,
            json!({
                "team_id": TEAM_ID,
                "sections": ["tasks", "members", "announcements", "milestones", "projects", "members"]
            }),
        )
        .await;
    let answer = all.json();
    assert_eq!(answer["members"], members());
    assert_eq!(answer["projects"], projects());
    assert_eq!(answer["milestones"], milestones());
    assert_eq!(answer["tasks"], task_groups());
    assert_eq!(answer["announcements"].as_array().unwrap().len(), 5);
    assert_nothing_leaked(&all);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn more_than_a_part_shows_is_counted_and_never_passed_off_as_all() {
    let server = server().await;
    let mut one = fixture("teams__team_get");
    one["milestones"] = (0..23)
        .map(|number| {
            json!({
                "id": format!("MS-CANARY-{number}"),
                "title": format!("Milestone {number}"),
                "projectId": null,
                "ownerId": null,
                "ownerName": null,
                "dueOn": "2027-01-15",
                "status": "Planned"
            })
        })
        .collect();
    one["projects"] = (0..21)
        .map(|number| {
            json!({
                "id": format!("PRJ-00000000-0000-4000-8000-{number:012}"),
                "name": format!("Project {number}"),
                "status": "Planning",
                "dueOn": "2027-01-15",
                "missing": []
            })
        })
        .collect();
    let mut groups = fixture("teams__team_tasks");
    let group = groups["items"][1].clone();
    groups["items"] = (0..26).map(|_| group.clone()).collect();
    server.staff.answer("team.get", Answer::data(one));
    server.staff.answer("team.tasks", Answer::data(groups));

    let reply = server
        .call(
            TOOL,
            json!({
                "team_id": TEAM_ID,
                "sections": ["members", "projects", "milestones", "announcements", "tasks"]
            }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["projects"].as_array().unwrap().len(), 20);
    assert_eq!(answer["milestones"].as_array().unwrap().len(), 20);
    assert_eq!(answer["announcements"].as_array().unwrap().len(), 5);
    assert_eq!(answer["tasks"].as_array().unwrap().len(), 20);
    assert_eq!(answer["members"].as_array().unwrap().len(), 3);
    assert_eq!(
        answer["not_shown"],
        json!({ "projects": 1, "milestones": 3, "announcements": 1, "tasks": 6 })
    );
    assert_nothing_leaked(&reply);

    // When everything fits, nothing is said to be missing.
    let server = self::server().await;
    let whole = server
        .call(TOOL, json!({ "team_id": TEAM_ID }))
        .await
        .json();
    assert!(whole.get("not_shown").is_none(), "{whole}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_team_that_cannot_be_opened_is_said_in_the_staff_apis_words() {
    let server = server().await;
    // The portal answers the same for a team that is gone and for a team that holds none of a
    // mentor's interns.
    server.staff.answer(
        "team.get",
        Answer::refusal(404, "NOT_FOUND", "This team no longer exists."),
    );
    let reply = server
        .call(TOOL, json!({ "team_id": TEAM_ID, "sections": ["tasks"] }))
        .await;
    assert_eq!(
        reply.error(),
        "NOT_FOUND: This team no longer exists. Check the team_id with view \"teams\". A mentor \
         can only open a team that holds one of their own interns."
    );
    assert_nothing_leaked(&reply);

    for (answer, expected) in [
        (
            Answer::refusal(403, "FORBIDDEN", "Your staff role can't view teams."),
            "FORBIDDEN: Your staff role can't view teams.",
        ),
        (
            Answer::refusal(
                503,
                "SERVICE_UNAVAILABLE",
                "The internship database is temporarily unavailable. Please retry.",
            ),
            "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please \
             retry.",
        ),
    ] {
        server.staff.answer("team.get", answer);
        let reply = server.call(TOOL, json!({ "team_id": TEAM_ID })).await;
        assert_eq!(reply.error(), expected);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_tasks_of_a_team_fail_on_their_own_and_are_not_shown_as_none() {
    let server = server().await;
    let asked = json!({ "team_id": TEAM_ID, "sections": ["members", "tasks"] });

    // One read of the batch fails: the other is answered, and the failed part says why.
    server.staff.answer(
        "team.tasks",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    let answer = server.call(TOOL, asked.clone()).await.json();
    assert_eq!(answer["team"], team());
    assert_eq!(answer["members"], members());
    assert_eq!(
        answer["tasks"],
        json!({
            "available": false,
            "reason": "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. \
                       Please retry."
        })
    );

    // A reply without its list is a reply this server cannot read, not a team without tasks.
    for data in [json!({}), json!({ "items": "none" }), json!([])] {
        server
            .staff
            .answer("team.tasks", Answer::data(data.clone()));
        let answer = server.call(TOOL, asked.clone()).await.json();
        assert_eq!(
            answer["tasks"],
            json!({ "available": false, "reason": UNREADABLE }),
            "{data}"
        );
        assert_eq!(answer["members"], members());
    }
    // A team that was given no task was sent an empty list, and that is said.
    server
        .staff
        .answer("team.tasks", Answer::data(json!({ "items": [] })));
    let answer = server.call(TOOL, asked.clone()).await.json();
    assert_eq!(answer["tasks"], json!([]));

    // The two replies of a batch have to fit one answer of the staff API together. The one that
    // no longer did is refused in its place, and asked for again on its own.
    server.staff.forget();
    server.staff.answer_in_turn(
        "team.tasks",
        [
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch.",
            ),
            Answer::fixture("teams__team_tasks"),
        ],
    );
    let answer = server.call(TOOL, asked).await.json();
    assert_eq!(answer["tasks"], task_groups());
    let seen = server.staff.seen();
    let requests: Vec<(&str, Vec<String>)> = seen
        .iter()
        .filter(|request| request.path != "/staff/v1/whoami")
        .map(|request| (request.path.as_str(), methods_of(request)))
        .collect();
    assert_eq!(
        requests,
        [
            (
                "/staff/v1/batch",
                vec!["team.get".to_owned(), "team.tasks".to_owned()]
            ),
            ("/staff/v1/call", vec!["team.tasks".to_owned()]),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_about_one_team_that_lacks_a_part_says_so_for_that_part() {
    let server = server().await;
    let mut one = fixture("teams__team_get");
    one.as_object_mut().unwrap().remove("members");
    one["milestones"] = json!("none");
    one["projects"] = json!([]);
    server.staff.answer("team.get", Answer::data(one));
    let answer = server
        .call(TOOL, json!({ "team_id": TEAM_ID }))
        .await
        .json();
    assert_eq!(answer["team"], team());
    assert_eq!(
        answer["members"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    assert_eq!(
        answer["milestones"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    // A team that is on no project was sent an empty list.
    assert_eq!(answer["projects"], json!([]));

    // A reply that does not even name the team is no team at all.
    for data in [
        json!({}),
        json!({ "name": "Team Orion" }),
        json!([]),
        json!(null),
    ] {
        server.staff.answer("team.get", Answer::data(data.clone()));
        let reply = server.call(TOOL, json!({ "team_id": TEAM_ID })).await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }
}

// ---------------------------------------------------------------------------------------------
// Interns who are in no team
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interns_who_are_in_no_team_are_listed_by_application_id_name_and_email() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "view": "interns_without_team", "batch": "all" }),
        )
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "interns_without_team": interns(),
            "page": { "page": 1, "page_size": 20, "total": 3, "has_more": false },
            "interns_by_batch": by_batch(),
            "scope": {
                "batch": "all",
                "batch_was_default": false,
                "batch_basis": "intern's batch",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        server.staff.reads(),
        [
            json!({ "method": "team.unassigned", "params": { "page": 1, "pageSize": 20 } }),
            json!({ "method": "team.batches" }),
        ]
    );

    // Its own arguments, each as the param the staff API reads.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({
                "view": "interns_without_team",
                "batch": " Batch 1 ",
                "role": " Software Engineer Intern ",
                "search": " aditi ",
                "page": 2,
                "page_size": 10
            }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.params_of("team.unassigned"),
        json!({
            "page": 2,
            "pageSize": 10,
            "batch": "Batch 1",
            "program": "Software Engineer Intern",
            "search": "aditi"
        })
    );
    assert_eq!(
        answer["filters"],
        json!({ "search": "aditi", "role": "Software Engineer Intern" })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 10, "total": 3, "has_more": false })
    );
    assert_eq!(answer["scope"]["batch"], "Batch 1");

    // Browsing covers the current batch.
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "view": "interns_without_team" }))
        .await
        .json();
    assert_eq!(
        server.staff.params_of("team.unassigned"),
        json!({ "page": 1, "pageSize": 20, "batch": "Batch 2" })
    );
    assert_eq!(answer["scope"]["batch_was_default"], true);
    assert!(answer.get("filters").is_none(), "{answer}");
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
    for (arguments, part) in [
        (json!({ "search": "orion" }), "teams"),
        (json!({ "team_id": TEAM_ID, "sections": ["tasks"] }), "team"),
        (
            json!({ "view": "interns_without_team" }),
            "interns_without_team",
        ),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.json(),
            json!({
                part: { "available": false, "reason": NEEDS },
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
        json!({ "tool": "list_teams", "availability": "unavailable", "reason": NEEDS })
    );

    // Either of the two permissions is enough.
    for permission in ["teams.read", "projects.read"] {
        let mut who = fixture("whoami_reviewer");
        who["staff"]["permissions"] = json!([permission]);
        who["methods"] = json!([
            "program.batches",
            "team.list",
            "team.get",
            "team.tasks",
            "team.unassigned",
            "team.batches"
        ]);
        let other = self::server().await;
        other.staff.answer(WHOAMI, Answer::data(who));
        let listed = other.call(TOOL, json!({ "batch": "all" })).await.json();
        assert_eq!(listed["teams"], rows(), "{permission}");
        assert!(listed.get("note").is_none(), "{permission}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mentor_is_told_that_only_their_own_interns_are_shown() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    // The staff API itself sends such a role only the teams that hold one of their interns, and
    // of each team only those members. Nothing in a reply says so, so the answer does.
    let teams = "This key is a mentor's: only teams that hold one of your own interns are shown, \
                 and of each team only those members; member_count and interns_by_batch count \
                 them alone. tasks_approved and tasks_total are the whole team's.";
    let listed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(listed["teams"], rows());
    assert_eq!(listed["note"], teams);
    let one = server
        .call(TOOL, json!({ "team_id": TEAM_ID }))
        .await
        .json();
    assert_eq!(one["members"], members());
    assert_eq!(
        one["note"],
        "This key is a mentor's: of this team's members only your own interns are shown, and \
         member_count, the numbers of the projects and those of the tasks count them alone. \
         tasks_approved and tasks_total are the whole team's."
    );
    let interns = server
        .call(
            TOOL,
            json!({ "view": "interns_without_team", "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(
        interns["note"],
        "This key is a mentor's: only your own interns are listed and counted."
    );

    let who = server.call("whoami", json!({})).await.json();
    let tool = who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(
        *tool,
        json!({ "tool": "list_teams", "availability": "available" })
    );

    // An admin's answer carries no such note.
    let admin = self::server().await;
    let listed = admin.call(TOOL, json!({ "batch": "all" })).await.json();
    assert!(listed.get("note").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_key_may_not_make_is_not_sent_and_its_part_says_so() {
    let server = server().await;
    let not_allowed = "This staff role is not allowed to read this.";
    // The permission is there, but the staff API's own list of what this key may call is the
    // last word.
    let mut who = fixture("whoami_mentor");
    who["methods"] = json!([
        "program.batches",
        "team.list",
        "team.get",
        "team.unassigned"
    ]);
    server.staff.answer(WHOAMI, Answer::data(who));

    let listed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(listed["teams"], rows());
    assert_eq!(
        listed["interns_by_batch"],
        json!({ "available": false, "reason": not_allowed })
    );
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "team.list", "params": { "page": 1, "pageSize": 20 } })]
    );

    server.staff.forget();
    let one = server
        .call(
            TOOL,
            json!({ "team_id": TEAM_ID, "sections": ["members", "tasks"] }),
        )
        .await
        .json();
    assert_eq!(one["members"], members());
    assert_eq!(
        one["tasks"],
        json!({ "available": false, "reason": not_allowed })
    );
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "team.get", "params": { "id": TEAM_ID } })]
    );

    server.staff.forget();
    let interns = server
        .call(
            TOOL,
            json!({ "view": "interns_without_team", "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(interns["interns_without_team"], self::interns());
    assert_eq!(
        interns["interns_by_batch"],
        json!({ "available": false, "reason": not_allowed })
    );
    assert_eq!(server.staff.reads().len(), 1);

    // `whoami` names the parts that are not there.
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
            "tool": "list_teams",
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "tasks", "reason": not_allowed },
                { "section": "interns_by_batch", "reason": not_allowed }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_test_data_and_its_refusals_are_passed_on() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let listed = server.call(TOOL, json!({})).await.json();
    assert_eq!(listed["scope"]["test_mode"], true);
    assert_eq!(listed["scope"]["batch"], "Batch 2");
    // The key decides: no argument and no param says "test mode".
    for read in server.staff.reads() {
        assert!(
            read.get("params")
                .is_none_or(|params| params.get("testMode").is_none()),
            "{read}"
        );
    }

    // A team of real interns is not a Test-mode key's to open. The staff API says so, and the
    // tool passes it on.
    let wall = "A Test-mode key opens test accounts and their records only. Check the id, or use \
                a regular key for real records.";
    server
        .staff
        .answer("team.get", Answer::refusal(403, "TEST_SCOPE", wall));
    let reply = server.call(TOOL, json!({ "team_id": TEAM_ID })).await;
    assert_eq!(reply.error(), format!("TEST_SCOPE: {wall}"));

    // Refused for one part of an answer, that part says so and the rest is still answered.
    server
        .staff
        .answer("team.get", Answer::fixture("teams__team_get"));
    server
        .staff
        .answer("team.tasks", Answer::refusal(403, "TEST_SCOPE", wall));
    let one = server
        .call(TOOL, json!({ "team_id": TEAM_ID, "sections": ["tasks"] }))
        .await
        .json();
    assert_eq!(one["team"], team());
    assert_eq!(
        one["tasks"],
        json!({ "available": false, "reason": format!("TEST_SCOPE: {wall}") })
    );
    assert_eq!(one["scope"], json!({ "test_mode": true }));
}

// ---------------------------------------------------------------------------------------------
// When the staff API refuses or answers something else
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_of_a_list_is_passed_on_in_the_staff_apis_words() {
    let server = server().await;
    for (method, arguments, narrow) in [
        (
            "team.list",
            json!({ "batch": "all" }),
            "Narrow the list with batch, search, status, without_project or project_id.",
        ),
        (
            "team.unassigned",
            json!({ "view": "interns_without_team", "batch": "all" }),
            "Narrow the list with batch, role or search.",
        ),
    ] {
        for (answer, expected) in [
            (
                Answer::refusal(403, "FORBIDDEN", "Your staff role can't view teams."),
                "FORBIDDEN: Your staff role can't view teams.".to_owned(),
            ),
            (
                Answer::refusal(
                    413,
                    "RESPONSE_TOO_LARGE",
                    "The result is too large. Narrow by batch or schedule, or ask for a smaller page.",
                ),
                format!(
                    "RESPONSE_TOO_LARGE: The result is too large. Narrow by batch or schedule, \
                     or ask for a smaller page. Ask for a smaller page_size. {narrow}"
                ),
            ),
            (
                Answer::refusal(
                    503,
                    "SERVICE_UNAVAILABLE",
                    "The internship database is temporarily unavailable. Please retry.",
                ),
                "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. \
                 Please retry."
                    .to_owned(),
            ),
        ] {
            server.staff.answer(method, answer);
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), expected, "{method}");
        }
    }

    // The request as a whole failing is the same failure.
    let server = self::server().await;
    server.staff.answer(
        "/batch",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The portal is starting. Please retry.",
        ),
    );
    for arguments in [
        json!({ "batch": "all" }),
        json!({ "team_id": TEAM_ID }),
        json!({ "view": "interns_without_team", "batch": "all" }),
    ] {
        assert_eq!(
            server.call(TOOL, arguments).await.error(),
            "SERVICE_UNAVAILABLE: The portal is starting. Please retry."
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_counts_by_batch_fail_on_their_own_and_the_list_still_stands() {
    let server = server().await;
    let failed = json!({
        "available": false,
        "reason": "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. \
                   Please retry."
    });
    server.staff.answer(
        "team.batches",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    let listed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(listed["teams"], rows());
    assert_eq!(listed["interns_by_batch"], failed);
    let interns = server
        .call(
            TOOL,
            json!({ "view": "interns_without_team", "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(interns["interns_without_team"], self::interns());
    assert_eq!(interns["interns_by_batch"], failed);

    // A reply without its list is not "no batch has interns".
    for data in [
        json!({}),
        json!({ "batches": "none" }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("team.batches", Answer::data(data.clone()));
        let listed = server.call(TOOL, json!({ "batch": "all" })).await.json();
        assert_eq!(
            listed["interns_by_batch"],
            json!({ "available": false, "reason": UNREADABLE }),
            "{data}"
        );
        assert_eq!(listed["teams"], rows());
    }
    // No Active intern anywhere was sent as an empty list, and that is said.
    server
        .staff
        .answer("team.batches", Answer::data(json!({ "batches": [] })));
    let listed = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(listed["interns_by_batch"], json!({ "batches": [] }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    for (method, arguments) in [
        ("team.list", json!({ "batch": "all" })),
        (
            "team.unassigned",
            json!({ "view": "interns_without_team", "batch": "all" }),
        ),
    ] {
        for data in [
            json!({}),
            json!({ "total": 3 }),
            json!({ "items": [] }),
            json!({ "items": "none", "total": 0 }),
            json!([]),
            json!(null),
        ] {
            server.staff.answer(method, Answer::data(data.clone()));
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), UNREADABLE, "{method} {data}");
        }
    }

    // Without its counts the list of teams still stands, and they are not passed off as zero.
    let mut list = fixture("teams__team_list");
    list.as_object_mut().unwrap().remove("counts");
    server.staff.answer("team.list", Answer::data(list));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["teams"], rows());
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": UNREADABLE })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("teams__team_list");
    list["items"][0]["progress"] = json!("half way");
    list["items"][0]["members"] = json!({ "not": "a list" });
    list["items"][0]["mentorName"] = json!(42);
    list["items"][0]["memberCount"] = json!("twelve");
    list["items"][0]["projects"][5] = json!("not a project");
    list["items"][1]["members"][0] = json!(["not", "a", "member"]);
    list["items"][1]["createdOn"] = json!(20261102);
    list["items"][2] = json!("not a team");
    list["counts"] = json!({ "Active": 2, "Archived": "one" });
    server.staff.answer("team.list", Answer::data(list));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let listed = answer["teams"].as_array().unwrap();
    assert_eq!(listed.len(), 2, "what is not a team is not a row");
    let first = &listed[0];
    for absent in [
        "tasks_approved",
        "tasks_total",
        "members",
        "more_members",
        "mentor",
        "member_count",
    ] {
        assert!(
            first.get(absent).is_none(),
            "{absent} is left out, not written as none: {first}"
        );
    }
    assert_eq!(first["name"], "Team Orion");
    assert_eq!(first["projects"].as_array().unwrap().len(), 5);
    assert!(
        first.get("more_projects").is_none(),
        "five of five: {first}"
    );
    assert_eq!(
        listed[1]["members"],
        json!([{
            "application_id": "OL-b6c7d8e9-5678-4012-9456-789012345678",
            "name": "Dev Malhotra"
        }])
    );
    assert!(listed[1].get("created_at").is_none());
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
async fn ordinary_pages_fit_whole_and_a_page_of_long_text_is_cut_to_fit() {
    let server = server().await;
    // The default page: 20 teams of five people on two projects each, under what an answer
    // aims for.
    let ordinary: Vec<Value> = (0..20).map(|number| team_row(number, 5)).collect();
    server.staff.answer("team.list", page_of(ordinary, 20));
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    assert_eq!(answer["teams"].as_array().unwrap().len(), 20);
    assert_eq!(answer["truncated"], false);
    assert!(
        reply.text.len() < TARGET_BYTES,
        "{} bytes for 20 teams",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // The largest page: 50 such teams are about 49 KB, which is at the cap. So all of them or
    // nearly all are in the answer, and never more than the cap allows.
    let ordinary: Vec<Value> = (0..50).map(|number| team_row(number, 5)).collect();
    server.staff.answer("team.list", page_of(ordinary, 50));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    let kept = reply.json()["teams"].as_array().unwrap().len();
    assert!((45..=50).contains(&kept), "{kept}");
    assert_eq!(reply.json()["truncated"], kept < 50);
    assert!(
        reply.text.len() <= HARD_CAP_BYTES,
        "{} bytes for 50 teams",
        reply.text.len()
    );

    // Fifty teams of twelve people each, every name as long as its field allows, in a script of
    // three bytes a character.
    let long = |members: usize| -> Vec<Value> {
        (0..50)
            .map(|number| {
                let mut row = team_row(number, members);
                row["name"] = json!("दल ".repeat(100));
                row["mentorName"] = json!("मार्गदर्शक ".repeat(60));
                row["batch"] = json!("बैच ".repeat(100));
                row["program"] = json!("भूमिका ".repeat(60));
                for member in row["members"].as_array_mut().unwrap() {
                    member["name"] = json!("नाम ".repeat(100));
                }
                for project in row["projects"].as_array_mut().unwrap() {
                    project["name"] = json!("परियोजना ".repeat(60));
                }
                row
            })
            .collect()
    };
    server.staff.answer("team.list", page_of(long(12), 50));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    assert!(
        reply.text.len() <= HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["teams"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Narrow the list with \
             batch, search, status, without_project or project_id."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole: ten of the twelve members, each name cut between two
    // characters.
    let first = &answer["teams"][0];
    assert_eq!(first["members"].as_array().unwrap().len(), 10);
    assert_eq!(first["more_members"], 2);
    assert_eq!(first["member_count"], 12);
    let name = first["members"][0]["name"].as_str().unwrap();
    assert!(name.ends_with(CUT_MARKER), "{name}");
    assert_eq!(
        answer["teams"][kept - 1]["team_id"],
        format!("TEAM-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_nothing_leaked(&reply);

    // Fifty teams of fifty such people are more than the staff API ever sends in one answer
    // (2 MB). That is no list at all, and the error says how to ask for less.
    server.staff.answer("team.list", page_of(long(50), 50));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    assert_eq!(
        reply.error(),
        "RESPONSE_TOO_LARGE: The internship backend's answer is too large to read. Ask for less \
         at once: a smaller page, one batch or one schedule. Ask for a smaller page_size. \
         Narrow the list with batch, search, status, without_project or project_id."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_team_of_long_texts_has_its_texts_shortened_and_says_so() {
    let server = server().await;
    let mut one = fixture("teams__team_get");
    let member = one["members"][0].clone();
    one["members"] = (0..50)
        .map(|number| {
            let mut member = member.clone();
            member["id"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
            member["name"] = json!("नाम ".repeat(100));
            member["mentorName"] = json!("मार्गदर्शक ".repeat(60));
            member["program"] = json!("भूमिका ".repeat(60));
            member
        })
        .collect();
    for announcement in one["announcements"].as_array_mut().unwrap() {
        announcement["body"] = json!("सूचना ".repeat(400));
    }
    server.staff.answer("team.get", Answer::data(one));

    let reply = server
        .call(
            TOOL,
            json!({ "team_id": TEAM_ID, "sections": ["members", "announcements"] }),
        )
        .await;
    assert!(
        reply.text.len() <= HARD_CAP_BYTES,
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
    // Nobody was dropped to make room, and what identifies a person is whole.
    let members = answer["members"].as_array().unwrap();
    assert_eq!(members.len(), 50);
    assert_eq!(
        members[49]["application_id"],
        "OL-00000000-0000-4000-8000-000000000049"
    );
    assert_eq!(members[49]["email"], "asha.verma@example.com");
    assert!(
        members[0]["name"].as_str().unwrap().ends_with(CUT_MARKER),
        "{}",
        members[0]["name"]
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

    assert_eq!(tool["title"], "Teams, one team, and interns without a team");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Teams page: "));
    for said in [
        "Returns, by view",
        "teams (default): a row per team",
        "team (needs team_id)",
        "interns_without_team: Active interns in no team",
        "application_id, name, email",
        "interns_by_batch",
        "(without_project)",
        "who is not in a team yet",
        "Without batch: the current batch, or every batch with search or project_id",
        "A mentor sees only their own interns",
        "Never returns phone numbers, colleges, GitHub logins",
        "teams.read or projects.read",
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
            "batch",
            "page",
            "page_size",
            "project_id",
            "role",
            "search",
            "sections",
            "status",
            "team_id",
            "view",
            "without_project"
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
        without_description("view"),
        json!({ "type": "string", "enum": ["teams", "team", "interns_without_team"] })
    );
    assert_eq!(
        without_description("status"),
        json!({ "type": "string", "enum": ["Active", "Archived", "all"] })
    );
    assert_eq!(
        without_description("sections"),
        json!({
            "type": "array",
            "items": {
                "type": "string",
                "enum": ["members", "projects", "milestones", "announcements", "tasks"]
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
        without_description("without_project"),
        json!({ "type": "boolean" })
    );
    for text in ["batch", "search", "role", "team_id", "project_id"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // The batch rule is said where the batch is chosen, and what a part holds where the parts
    // are chosen.
    let batch = properties["batch"]["description"].as_str().unwrap();
    assert!(
        batch.contains("every batch when search or project_id is given")
            && batch.contains("which may have no interns and no teams yet"),
        "{batch}"
    );
    let sections = properties["sections"]["description"].as_str().unwrap();
    assert!(
        sections.contains("Left out or empty: members, projects and milestones")
            && sections.contains("Only when listed here: announcements")
            && sections.contains("the first 300 characters of the text"),
        "{sections}"
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let all: String = READS
        .iter()
        .filter(|(method, _)| *method != "program.batches")
        .map(|(_, name)| fixture(name).to_string().to_lowercase())
        .collect();
    for hidden in NEVER_IN_AN_ANSWER {
        if hidden.contains('_') {
            continue; // how an answer would spell a field of a fixture; checked below
        }
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in a fixture, so its absence from an answer proves nothing"
        );
    }
    for field in [
        "mentorid",
        "initials",
        "avatarcolor",
        "githublogin",
        "college",
        "skills",
        "aiscore",
        "teamtaskid",
        "taskid",
    ] {
        assert!(all.contains(field), "{field}");
    }
    assert!(all.contains("zoom.us/j/") && all.contains("join.slack.com/t/"));
    // Every fixture that shows free text hides a link or a number in it.
    for name in [
        "teams__team_list",
        "teams__team_get",
        "teams__team_tasks",
        "teams__team_unassigned",
    ] {
        let text = fixture(name).to_string();
        assert!(
            text.contains("zoom.us/j/") || text.contains("join.slack.com/t/"),
            "{name}"
        );
        assert!(text.contains("CANARY"), "{name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_of_all_is_no_filter_and_is_not_said_back_as_one() {
    let server = server().await;
    for view in ["teams", "interns_without_team"] {
        server.staff.forget();
        let answer = server
            .call(TOOL, json!({ "view": view, "role": "All", "batch": "all" }))
            .await
            .json();
        assert!(answer["filters"].get("role").is_none(), "{answer}");
        assert!(
            !server
                .staff
                .reads()
                .iter()
                .any(|read| read.to_string().contains("program\"")),
            "{view}"
        );
    }
}
