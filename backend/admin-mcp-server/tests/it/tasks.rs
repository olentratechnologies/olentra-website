//! `list_tasks_and_handins`.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "list_tasks_and_handins";

const ASHA: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";
const ROHAN: &str = "OL-1c2d3e4f-5678-4012-b456-789012345678";
const ZOYA: &str = "OL-2d3e4f50-6789-4123-8567-890123456789";
const KABIR: &str = "OL-3e4f5061-7890-4234-9678-901234567890";
const PORTAL: &str = "PRJ-11111111-2222-4333-8444-000000000001";
const LANDING: &str = "PRJ-11111111-2222-4333-8444-000000000002";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";

fn task_id(number: usize) -> String {
    format!("TASK-22222222-3333-4444-8555-{number:012}")
}

fn hand_in_id(number: usize) -> String {
    format!("SUB-33333333-4444-4555-8666-{number:012}")
}

/// A server whose stand-in knows one page of tasks, one page of hand-ins and one intern.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("task.list", Answer::fixture("tasks__task_list"));
    server
        .staff
        .answer("submission.list", Answer::fixture("tasks__submission_list"));
    server.staff.answer(
        "warnings.history",
        Answer::fixture("tasks__warnings_history"),
    );
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field a
/// list does not show (descriptions, reminders, the ids that tie a team's tasks together, the
/// newest hand-in a task row can carry, reviewers' feedback, file and account ids, everything
/// of the intern's application but name and email, everything of the check but who the intern
/// is), the Zoom link, the Slack invite and the phone numbers in the texts that it does show,
/// and the whole links of hand-ins, of which a list shows the site only.
const NEVER_IN_AN_ANSWER: [&str; 13] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack",
    "98765",
    "ACC-",
    "FILE-",
    "LNK-",
    "github.com/",
    "figma",
    "dashboard-cards",
    "pwd=",
    "sig=",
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

fn asha() -> Value {
    json!({ "application_id": ASHA, "name": "Asha Verma", "email": "asha.verma@example.com" })
}

fn rohan() -> Value {
    json!({
        "application_id": ROHAN,
        "name": "Rohan Mehta (call [phone removed])",
        "email": "rohan.mehta@example.com"
    })
}

fn zoya() -> Value {
    json!({ "application_id": ZOYA, "name": "Zoya Khan", "email": "zoya.khan@example.com" })
}

fn kabir() -> Value {
    json!({ "application_id": KABIR, "name": "Kabir Das", "email": "kabir.das@example.com" })
}

fn portal() -> Value {
    json!({ "project_id": PORTAL, "name": "Applicant portal redesign", "status": "In progress" })
}

fn landing() -> Value {
    json!({
        "project_id": LANDING,
        "name": "Landing page (chat [link removed])",
        "status": "In review"
    })
}

/// The six tasks of the fixture as a list shows them: one not started and five days late, one
/// being worked on, one handed back two weeks ago, one waiting for its review, one whole
/// project that was never handed in, and one that is done.
fn task_rows() -> Value {
    json!([
        {
            "task_id": task_id(1),
            "title": "Build the login page",
            "kind": "task",
            "status": "Todo",
            "required": true,
            "due_on": "2026-12-20",
            "days_overdue": 5,
            "created_at": "2026-12-01T05:00:00.000Z",
            "hand_in_version": 0,
            "intern": asha(),
            "project": portal(),
            "link_count": 2
        },
        {
            "task_id": task_id(2),
            "title": "Write API tests (pair on [link removed])",
            "kind": "task",
            "status": "In progress",
            "required": false,
            "due_on": "2026-12-28",
            "created_at": "2026-12-10T05:00:00.000Z",
            "started_at": "2026-12-18T04:10:00.000Z",
            "hand_in_version": 0,
            "intern": asha(),
            "project": portal(),
            "link_count": 0
        },
        {
            "task_id": task_id(3),
            "title": "Fix the review comments",
            "kind": "task",
            "status": "Changes requested",
            "required": true,
            "due_on": "2026-12-10",
            "days_overdue": 15,
            "created_at": "2026-11-28T05:00:00.000Z",
            "started_at": "2026-12-02T06:00:00.000Z",
            "submitted_at": "2026-12-11T09:30:00.000Z",
            "submitted_late": true,
            "reviewed_at": "2026-12-12T11:00:00.000Z",
            "hand_in_version": 2,
            "intern": rohan(),
            "project": portal(),
            "link_count": 0
        },
        {
            "task_id": task_id(4),
            "title": "Design the dashboard cards",
            "kind": "task",
            "status": "Under review",
            "required": true,
            "due_on": "2026-12-22",
            "created_at": "2026-12-08T05:00:00.000Z",
            "started_at": "2026-12-09T05:00:00.000Z",
            "submitted_at": "2026-12-21T10:15:00.000Z",
            "submitted_late": false,
            "hand_in_version": 1,
            "intern": zoya(),
            "project": landing(),
            "link_count": 1
        },
        {
            "task_id": task_id(5),
            "title": "Submit project: Landing page",
            "kind": "whole_project",
            "status": "Todo",
            "required": true,
            "due_on": "2026-12-18",
            "days_overdue": 7,
            "created_at": "2026-12-05T05:00:00.000Z",
            "hand_in_version": 0,
            "intern": kabir(),
            "project": landing(),
            "link_count": 0
        },
        {
            "task_id": task_id(6),
            "title": "Set up CI",
            "kind": "task",
            "status": "Approved",
            "required": false,
            "due_on": "2026-12-05",
            "created_at": "2026-11-25T05:00:00.000Z",
            "started_at": "2026-11-26T05:00:00.000Z",
            "submitted_at": "2026-12-04T12:00:00.000Z",
            "submitted_late": false,
            "reviewed_at": "2026-12-05T08:00:00.000Z",
            "hand_in_version": 2,
            "intern": asha(),
            "project": portal(),
            "link_count": 0
        }
    ])
}

/// The four hand-ins of the fixture as a list shows them: one that waits for its review, one
/// that was handed back, one the intern replaced, and one that was approved.
fn hand_in_rows() -> Value {
    json!([
        {
            "hand_in_id": hand_in_id(1),
            "version": 1,
            "status": "Submitted",
            "submitted_at": "2026-12-21T10:15:00.000Z",
            "waiting_days": 4,
            "intern": zoya(),
            "task": {
                "task_id": task_id(4),
                "title": "Design the dashboard cards",
                "kind": "task",
                "status": "Under review"
            },
            "project_id": LANDING,
            "link_host": "github.com",
            "extra_link_count": 1,
            "has_attachment": true,
            "notes": "Cards are done. Ring me on [phone removed] if the preview is down."
        },
        {
            "hand_in_id": hand_in_id(2),
            "version": 2,
            "status": "Changes requested",
            "submitted_at": "2026-12-11T09:30:00.000Z",
            "late": true,
            "reviewed_at": "2026-12-12T11:00:00.000Z",
            "intern": rohan(),
            "task": {
                "task_id": task_id(3),
                "title": "Fix the review comments",
                "kind": "task",
                "status": "Changes requested"
            },
            "project_id": PORTAL,
            "has_attachment": false,
            "notes": "Reworked after the review. Join [link removed] to walk through it."
        },
        {
            "hand_in_id": hand_in_id(3),
            "version": 1,
            "status": "Replaced",
            "submitted_at": "2026-12-03T06:00:00.000Z",
            "replaced_at": "2026-12-04T12:00:00.000Z",
            "intern": asha(),
            "task": {
                "task_id": task_id(6),
                "title": "Set up CI",
                "kind": "task",
                "status": "Approved"
            },
            "project_id": PORTAL,
            "link_host": "files.example.com",
            "has_attachment": false,
            "notes": "First try."
        },
        {
            "hand_in_id": hand_in_id(4),
            "version": 2,
            "status": "Approved",
            "submitted_at": "2026-12-04T12:00:00.000Z",
            "reviewed_at": "2026-12-05T08:00:00.000Z",
            "intern": asha(),
            "task": {
                "task_id": task_id(6),
                "title": "Set up CI",
                "kind": "task",
                "status": "Approved"
            },
            "project_id": PORTAL,
            "link_host": "github.com",
            "extra_link_count": 1,
            "has_attachment": false
        }
    ])
}

/// Tasks and hand-ins have no batch: every answer says that it covers them all.
fn every_batch() -> Value {
    json!({
        "batch": "all",
        "batch_was_default": false,
        "batch_basis": "intern's batch",
        "test_mode": false
    })
}

/// One task as `task.list` sends it, for the tests that need many.
fn task(number: usize, status: &str, due_on: &str) -> Value {
    let intern = number % 7;
    json!({
        "id": format!("TASK-00000000-0000-4000-8000-{number:012}"),
        "projectId": PORTAL,
        "applicationId": format!("OL-00000000-0000-4000-8000-{intern:012}"),
        "title": format!("Task {number}"),
        "description": "CANARY-description",
        "dueOn": due_on,
        "required": true,
        "links": [],
        "status": status,
        "createdOn": "2026-11-01T05:00:00.000Z",
        "submissionVersion": 0,
        "reminderVersion": "CANARY-reminderVersion",
        "application": {
            "id": format!("OL-00000000-0000-4000-8000-{intern:012}"),
            "name": format!("Intern {intern}"),
            "email": format!("intern{intern}@example.com"),
            "college": "CANARY-college",
            "accountId": "ACC-CANARY-accountId"
        },
        "project": { "id": PORTAL, "name": "Applicant portal redesign", "status": "In progress" }
    })
}

/// A page of `task.list`: `rows` of a list that holds `total`. Its counts by status hold a
/// canary: the overdue view counts for itself, and must not pass the staff API's counts on.
fn page_of(rows: Vec<Value>, total: usize) -> Answer {
    Answer::data(json!({
        "items": rows,
        "total": total,
        "counts": { "statuses": { "CANARY-server-count": total }, "programs": {} }
    }))
}

/// A page whose counts are the staff API's own, for the views that show them.
fn counted_page(rows: Vec<Value>, total: usize, status: &str) -> Answer {
    Answer::data(json!({
        "items": rows,
        "total": total,
        "counts": { "statuses": { status: total }, "programs": {} }
    }))
}

/// The rows of the fixture in one status.
fn fixture_tasks(status: &str) -> Vec<Value> {
    fixture("tasks__task_list")["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["status"] == status)
        .cloned()
        .collect()
}

/// Answers the three reads of the overdue view from the fixture: two tasks to do that are past
/// their day and one that is not, one in progress that is not, one handed back that is.
fn answer_overdue_from_the_fixture(server: &TestServer) {
    let mut todo = fixture_tasks("Todo");
    todo.sort_by_key(|row| row["dueOn"].as_str().unwrap().to_owned());
    todo.push(task(7, "Todo", "2026-12-30"));
    server
        .staff
        .answer_when("task.list", json!({ "status": "Todo" }), page_of(todo, 3));
    server.staff.answer_when(
        "task.list",
        json!({ "status": "In progress" }),
        page_of(fixture_tasks("In progress"), 1),
    );
    server.staff.answer_when(
        "task.list",
        json!({ "status": "Changes requested" }),
        page_of(fixture_tasks("Changes requested"), 1),
    );
}

/// The paths and the pages of the reads a call made, without the request for who the key is.
fn requests(server: &TestServer) -> Vec<(String, Vec<(String, u64)>)> {
    server
        .staff
        .seen()
        .iter()
        .filter(|request| request.verb == "POST")
        .map(|request| {
            let reads = request
                .calls()
                .iter()
                .map(|call| {
                    (
                        call["params"]["status"].as_str().unwrap_or("-").to_owned(),
                        call["params"]["page"].as_u64().unwrap_or(0),
                    )
                })
                .collect();
            (request.path.clone(), reads)
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// The four views
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_tasks_view_lists_tasks_of_every_batch_and_says_so() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "view": "tasks" })).await;

    assert_eq!(
        reply.json(),
        json!({
            "tasks": task_rows(),
            "page": { "page": 1, "page_size": 25, "total": 6, "has_more": false },
            "counts": {
                "statuses": [
                    { "name": "Todo", "count": 2 },
                    { "name": "Approved", "count": 1 },
                    { "name": "Changes requested", "count": 1 },
                    { "name": "In progress", "count": 1 },
                    { "name": "Under review", "count": 1 }
                ],
                "counted": "tasks that match the other filters, in every status"
            },
            "filters": { "view": "tasks", "sort_by": "due_on", "sort_dir": "desc" },
            "scope": every_batch(),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, then one read. No batch is asked for: these reads have none.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": "task.list",
            "params": { "page": 1, "pageSize": 25, "sortField": "dueOn", "sortDirection": "desc" }
        })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_hand_ins_view_lists_every_version_an_intern_sent() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "view": "hand_ins" })).await;

    assert_eq!(
        reply.json(),
        json!({
            "hand_ins": hand_in_rows(),
            "page": { "page": 1, "page_size": 25, "total": 4, "has_more": false },
            "counts": {
                "statuses": [
                    { "name": "Approved", "count": 1 },
                    { "name": "Changes requested", "count": 1 },
                    { "name": "Replaced", "count": 1 },
                    { "name": "Submitted", "count": 1 }
                ],
                "counted": "hand-ins that match the other filters, in every status"
            },
            "filters": { "view": "hand_ins", "sort_by": "submitted_at", "sort_dir": "desc" },
            "scope": every_batch(),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": "submission.list",
            "params": {
                "page": 1,
                "pageSize": 25,
                "sortField": "submittedOn",
                "sortDirection": "desc"
            }
        })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn awaiting_review_lists_the_hand_ins_that_wait_the_longest_first() {
    let server = server().await;
    let waiting = fixture("tasks__submission_list")["items"][0].clone();
    server.staff.answer(
        "submission.list",
        Answer::data(json!({
            "items": [waiting],
            "total": 1,
            "counts": { "statuses": { "Submitted": 1, "Approved": 12, "Replaced": 2 } }
        })),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "view": "awaiting_review", "project_id": LANDING }),
        )
        .await;
    let answer = reply.json();

    // The view is a status and an order of its own.
    assert_eq!(
        server.staff.params_of("submission.list"),
        json!({
            "page": 1,
            "pageSize": 25,
            "projectId": LANDING,
            "status": "Submitted",
            "sortField": "submittedOn",
            "sortDirection": "asc"
        })
    );
    assert_eq!(answer["hand_ins"], json!([hand_in_rows()[0]]));
    assert_eq!(
        answer["hand_ins"][0]["waiting_days"], 4,
        "sent on the 21st, and today is the 25th in India"
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 1, "has_more": false })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "view": "awaiting_review",
            "status": "Submitted",
            "project_id": LANDING,
            "sort_by": "submitted_at",
            "sort_dir": "asc"
        })
    );
    // The counts cover every status, and say so beside a total of one.
    assert_eq!(
        answer["counts"],
        json!({
            "statuses": [
                { "name": "Approved", "count": 12 },
                { "name": "Replaced", "count": 2 },
                { "name": "Submitted", "count": 1 }
            ],
            "counted": "hand-ins that match the other filters, in every status"
        })
    );
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn overdue_reads_the_three_waiting_states_and_keeps_what_is_past_its_day() {
    let server = server().await;
    answer_overdue_from_the_fixture(&server);
    let reply = server.call(TOOL, json!({ "view": "overdue" })).await;

    // The most overdue first: handed back and due on the 10th, the whole project due on the
    // 18th, the login page due on the 20th. Due on the 28th and the 30th is not overdue.
    let rows = task_rows();
    assert_eq!(
        reply.json(),
        json!({
            "tasks": [rows[2], rows[4], rows[0]],
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "counts": {
                "statuses": [
                    { "name": "Todo", "count": 2 },
                    { "name": "Changes requested", "count": 1 }
                ],
                "counted": "the overdue tasks of this list"
            },
            "filters": { "view": "overdue", "sort_by": "due_on", "sort_dir": "asc" },
            "overdue": {
                "due_before": "2026-12-25",
                "statuses": ["Todo", "In progress", "Changes requested"],
                "tasks_checked": 5,
                "complete": true
            },
            "scope": every_batch(),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // One batch: each state with its earliest due day first, a hundred rows at a time. No
    // kind is sent: a whole project that was never handed in is overdue like any task.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2, "who the key is, and one batch");
    assert_eq!(seen[1].path, "/staff/v1/batch");
    let read = |status: &str| {
        json!({
            "method": "task.list",
            "params": {
                "status": status,
                "sortField": "dueOn",
                "sortDirection": "asc",
                "page": 1,
                "pageSize": 100
            }
        })
    };
    assert_eq!(
        seen[1].calls(),
        [read("Todo"), read("In progress"), read("Changes requested")]
    );

    // The list is paged here, over what the three reads found.
    let second = server
        .call(
            TOOL,
            json!({ "view": "overdue", "page": 2, "page_size": 2 }),
        )
        .await
        .json();
    assert_eq!(second["tasks"], json!([rows[0]]));
    assert_eq!(
        second["page"],
        json!({ "page": 2, "page_size": 2, "total": 3, "has_more": false })
    );
    let first = server
        .call(TOOL, json!({ "view": "overdue", "page_size": 2 }))
        .await
        .json();
    assert_eq!(first["tasks"], json!([rows[2], rows[4]]));
    assert_eq!(first["page"]["has_more"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_overdue_is_an_empty_list_that_says_what_was_checked() {
    let server = server().await;
    for status in ["Todo", "In progress", "Changes requested"] {
        server.staff.answer_when(
            "task.list",
            json!({ "status": status }),
            page_of(
                vec![task(1, status, "2026-12-25"), task(2, status, "2027-01-09")],
                2,
            ),
        );
    }
    let answer = server.call(TOOL, json!({ "view": "overdue" })).await.json();
    assert_eq!(answer["tasks"], json!([]), "due today is not overdue");
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [], "counted": "the overdue tasks of this list" })
    );
    assert_eq!(
        answer["overdue"],
        json!({
            "due_before": "2026-12-25",
            "statuses": ["Todo", "In progress", "Changes requested"],
            "tasks_checked": 6,
            "complete": true
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_state_with_more_overdue_tasks_than_one_page_is_read_on_in_a_second_batch() {
    let server = server().await;
    // 230 tasks to do, every one past its day: three pages. 300 in progress, of which the 40
    // with the earliest days are overdue: its first page ends with a day that has not passed,
    // so no second page is read. Nothing was handed back.
    let todo = |from: usize, to: usize| -> Vec<Value> {
        (from..to)
            .map(|number| task(number, "Todo", "2026-12-01"))
            .collect()
    };
    let in_progress: Vec<Value> = (1000..1100)
        .map(|number| {
            let due = if number < 1040 {
                "2026-12-15"
            } else {
                "2027-01-05"
            };
            task(number, "In progress", due)
        })
        .collect();
    let status = |status: &str, page: u64| json!({ "status": status, "page": page });
    for (page, rows) in [(1, todo(0, 100)), (2, todo(100, 200)), (3, todo(200, 230))] {
        server
            .staff
            .answer_when("task.list", status("Todo", page), page_of(rows, 230));
    }
    server.staff.answer_when(
        "task.list",
        status("In progress", 1),
        page_of(in_progress, 300),
    );
    server.staff.answer_when(
        "task.list",
        status("Changes requested", 1),
        page_of(Vec::new(), 0),
    );

    let reply = server
        .call(
            TOOL,
            json!({ "view": "overdue", "role_id": "software-engineer", "page": 3, "page_size": 50 }),
        )
        .await;
    let answer = reply.json();

    assert_eq!(
        requests(&server),
        [
            (
                "/staff/v1/batch".to_owned(),
                vec![
                    ("Todo".to_owned(), 1),
                    ("In progress".to_owned(), 1),
                    ("Changes requested".to_owned(), 1)
                ]
            ),
            (
                "/staff/v1/batch".to_owned(),
                vec![("Todo".to_owned(), 2), ("Todo".to_owned(), 3)]
            ),
        ]
    );
    // Every read carries the caller's filters.
    for read in server.staff.reads() {
        assert_eq!(read["params"]["programId"], "software-engineer", "{read}");
        assert_eq!(read["params"]["pageSize"], 100, "{read}");
    }
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 270, "has_more": true })
    );
    assert_eq!(
        answer["overdue"],
        json!({
            "due_before": "2026-12-25",
            "statuses": ["Todo", "In progress", "Changes requested"],
            "tasks_checked": 330,
            "complete": true
        })
    );
    assert_eq!(
        answer["counts"]["statuses"],
        json!([
            { "name": "Todo", "count": 230 },
            { "name": "In progress", "count": 40 }
        ]),
        "counted here, over the overdue tasks: the staff API's own counts are of every task"
    );
    // Sorted by the due day, then by the id: the third page of fifty is tasks 100 to 149.
    let listed = answer["tasks"].as_array().unwrap();
    assert_eq!(listed.len(), 50);
    assert_eq!(listed[0]["title"], "Task 100");
    assert_eq!(listed[49]["title"], "Task 149");
    assert_eq!(listed[0]["days_overdue"], 24);
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn more_overdue_tasks_than_five_pages_are_read_in_part_and_the_answer_says_so() {
    let server = server().await;
    let hundred = |from: usize| -> Vec<Value> {
        (from..from + 100)
            .map(|number| task(number, "Todo", "2026-11-20"))
            .collect()
    };
    // 1,240 tasks to do and all of them late: five pages are read and no more.
    server.staff.answer_when(
        "task.list",
        json!({ "status": "Todo" }),
        page_of(hundred(0), 1_240),
    );
    for page in 2..=5_usize {
        server.staff.answer_when(
            "task.list",
            json!({ "status": "Todo", "page": page }),
            page_of(hundred((page - 1) * 100), 1_240),
        );
    }
    for status in ["In progress", "Changes requested"] {
        server.staff.answer_when(
            "task.list",
            json!({ "status": status }),
            page_of(Vec::new(), 0),
        );
    }
    let answer = server.call(TOOL, json!({ "view": "overdue" })).await.json();

    assert_eq!(
        requests(&server)[1].1,
        [
            ("Todo".to_owned(), 2),
            ("Todo".to_owned(), 3),
            ("Todo".to_owned(), 4),
            ("Todo".to_owned(), 5)
        ]
    );
    assert_eq!(server.staff.reads().len(), 7, "never more than 15 reads");
    assert_eq!(
        answer["page"]["total"], 500,
        "the 500 that were read, and the answer says that there are more"
    );
    assert_eq!(
        answer["overdue"],
        json!({
            "due_before": "2026-12-25",
            "statuses": ["Todo", "In progress", "Changes requested"],
            "tasks_checked": 500,
            "complete": false,
            "note": "More tasks are past their due day than one call reads. Only the first 500 \
                     of each status, the most overdue, were read, so this list, its total and \
                     its counts are less than there is. Narrow the list with application_id, \
                     project_id, role_id, status, kind or search."
        })
    );

    // Exactly 500 is all of them.
    let exact = self::server().await;
    exact.staff.answer_when(
        "task.list",
        json!({ "status": "Todo" }),
        page_of(hundred(0), 500),
    );
    for page in 2..=5_usize {
        exact.staff.answer_when(
            "task.list",
            json!({ "status": "Todo", "page": page }),
            page_of(hundred((page - 1) * 100), 500),
        );
    }
    for status in ["In progress", "Changes requested"] {
        exact.staff.answer_when(
            "task.list",
            json!({ "status": status }),
            page_of(Vec::new(), 0),
        );
    }
    let answer = exact.call(TOOL, json!({ "view": "overdue" })).await.json();
    assert_eq!(answer["page"]["total"], 500);
    assert_eq!(answer["overdue"]["complete"], true);
    assert!(answer["overdue"].get("note").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_of_overdue_tasks_that_cannot_be_read_fails_the_whole_call() {
    let unavailable = "The internship database is temporarily unavailable. Please retry.";
    // The first page of one state, inside the first batch.
    let server = server().await;
    answer_overdue_from_the_fixture(&server);
    server.staff.answer_when(
        "task.list",
        json!({ "status": "In progress" }),
        Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable),
    );
    let reply = server.call(TOOL, json!({ "view": "overdue" })).await;
    assert_eq!(
        reply.error(),
        format!("SERVICE_UNAVAILABLE: {unavailable}"),
        "half of the overdue tasks would be passed off as all of them"
    );
    assert!(!reply.text.contains("TASK-"), "{}", reply.text);

    // A later page, inside the second batch.
    let server = self::server().await;
    let late: Vec<Value> = (0..100)
        .map(|number| task(number, "Todo", "2026-12-01"))
        .collect();
    server
        .staff
        .answer_when("task.list", json!({ "status": "Todo" }), page_of(late, 150));
    server.staff.answer_when(
        "task.list",
        json!({ "status": "Todo", "page": 2 }),
        Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable),
    );
    for status in ["In progress", "Changes requested"] {
        server.staff.answer_when(
            "task.list",
            json!({ "status": status }),
            page_of(Vec::new(), 0),
        );
    }
    let reply = server.call(TOOL, json!({ "view": "overdue" })).await;
    assert_eq!(reply.error(), format!("SERVICE_UNAVAILABLE: {unavailable}"));
    assert!(!reply.text.contains("Task "), "{}", reply.text);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_the_batch_had_no_room_for_is_asked_for_again_on_its_own() {
    let server = server().await;
    let mut todo = fixture_tasks("Todo");
    todo.sort_by_key(|row| row["dueOn"].as_str().unwrap().to_owned());
    server
        .staff
        .answer_when("task.list", json!({ "status": "Todo" }), page_of(todo, 2));
    server.staff.answer_when(
        "task.list",
        json!({ "status": "In progress" }),
        page_of(fixture_tasks("In progress"), 1),
    );
    // The staff API answers a batch in one piece of at most 2 MB. The read that no longer fits
    // is refused in its place, and says to ask for it alone. Here that is the read of the tasks
    // that were handed back: it has no rule of its own, so it gets these two answers in turn.
    server.staff.answer_in_turn(
        "task.list",
        [
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch.",
            ),
            page_of(fixture_tasks("Changes requested"), 1),
        ],
    );
    let answer = server.call(TOOL, json!({ "view": "overdue" })).await.json();
    assert_eq!(
        answer["page"]["total"], 3,
        "every state was read in the end"
    );
    assert_eq!(answer["overdue"]["tasks_checked"], 4);
    assert_eq!(answer["overdue"]["complete"], true);

    let seen = server.staff.seen();
    let paths: Vec<&str> = seen
        .iter()
        .skip(1)
        .map(|request| request.path.as_str())
        .collect();
    assert_eq!(paths, ["/staff/v1/batch", "/staff/v1/call"]);
    assert_eq!(
        seen[2].body,
        Some(json!({
            "method": "task.list",
            "params": {
                "status": "Changes requested",
                "sortField": "dueOn",
                "sortDirection": "asc",
                "page": 1,
                "pageSize": 100
            }
        })),
        "the same read, alone"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    let older = server.call(TOOL, json!({ "view": "tasks" })).await;
    let newer = server.call_modern(TOOL, json!({ "view": "tasks" })).await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["tasks"], task_rows());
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
                "view": "tasks",
                "status": "Changes requested",
                "kind": "whole_project",
                "project_id": format!(" {PORTAL} "),
                "role_id": " software-engineer ",
                "search": "  login ",
                "sort_by": "intern_name",
                "sort_dir": "asc",
                "page": 3,
                "page_size": 50
            }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        server.staff.params_of("task.list"),
        json!({
            "page": 3,
            "pageSize": 50,
            "status": "Changes requested",
            "kind": "project",
            "projectId": PORTAL,
            "programId": "software-engineer",
            "search": "login",
            "sortField": "name",
            "sortDirection": "asc"
        })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "view": "tasks",
            "status": "Changes requested",
            "kind": "whole_project",
            "project_id": PORTAL,
            "role_id": "software-engineer",
            "search": "login",
            "sort_by": "intern_name",
            "sort_dir": "asc"
        })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 6, "has_more": false })
    );
    assert_eq!(answer["scope"], every_batch());

    server.staff.forget();
    let reply = server
        .call(
            TOOL,
            json!({
                "view": "hand_ins",
                "status": "Replaced",
                "project_id": LANDING,
                "role_id": "product-design",
                "search": "cards",
                "sort_by": "version",
                "sort_dir": "asc",
                "page": 2,
                "page_size": 10
            }),
        )
        .await;
    assert!(!reply.is_error, "{}", reply.text);
    assert_eq!(
        server.staff.params_of("submission.list"),
        json!({
            "page": 2,
            "pageSize": 10,
            "status": "Replaced",
            "projectId": LANDING,
            "programId": "product-design",
            "search": "cards",
            "sortField": "version",
            "sortDirection": "asc"
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_value_of_every_choice_is_sent_as_the_portal_spells_it() {
    let server = server().await;
    // (view, argument, value, the read, its param, what is sent)
    let cases: Vec<(&str, &str, &str, &str, &str, &str)> = vec![
        ("tasks", "status", "Todo", "task.list", "status", "Todo"),
        (
            "tasks",
            "status",
            "In progress",
            "task.list",
            "status",
            "In progress",
        ),
        (
            "tasks",
            "status",
            "Under review",
            "task.list",
            "status",
            "Under review",
        ),
        (
            "tasks",
            "status",
            "Changes requested",
            "task.list",
            "status",
            "Changes requested",
        ),
        (
            "tasks",
            "status",
            "Approved",
            "task.list",
            "status",
            "Approved",
        ),
        (
            "hand_ins",
            "status",
            "Submitted",
            "submission.list",
            "status",
            "Submitted",
        ),
        (
            "hand_ins",
            "status",
            "Approved",
            "submission.list",
            "status",
            "Approved",
        ),
        (
            "hand_ins",
            "status",
            "Changes requested",
            "submission.list",
            "status",
            "Changes requested",
        ),
        (
            "hand_ins",
            "status",
            "Replaced",
            "submission.list",
            "status",
            "Replaced",
        ),
        ("tasks", "kind", "task", "task.list", "kind", "task"),
        (
            "tasks",
            "kind",
            "whole_project",
            "task.list",
            "kind",
            "project",
        ),
        ("overdue", "kind", "task", "task.list", "kind", "task"),
        (
            "overdue",
            "kind",
            "whole_project",
            "task.list",
            "kind",
            "project",
        ),
        (
            "tasks",
            "sort_by",
            "due_on",
            "task.list",
            "sortField",
            "dueOn",
        ),
        (
            "tasks",
            "sort_by",
            "created_at",
            "task.list",
            "sortField",
            "createdOn",
        ),
        (
            "tasks",
            "sort_by",
            "submitted_at",
            "task.list",
            "sortField",
            "submittedOn",
        ),
        (
            "tasks",
            "sort_by",
            "title",
            "task.list",
            "sortField",
            "title",
        ),
        (
            "tasks",
            "sort_by",
            "status",
            "task.list",
            "sortField",
            "status",
        ),
        (
            "tasks",
            "sort_by",
            "intern_name",
            "task.list",
            "sortField",
            "name",
        ),
        (
            "hand_ins",
            "sort_by",
            "submitted_at",
            "submission.list",
            "sortField",
            "submittedOn",
        ),
        (
            "hand_ins",
            "sort_by",
            "reviewed_at",
            "submission.list",
            "sortField",
            "reviewedOn",
        ),
        (
            "hand_ins",
            "sort_by",
            "status",
            "submission.list",
            "sortField",
            "status",
        ),
        (
            "hand_ins",
            "sort_by",
            "version",
            "submission.list",
            "sortField",
            "version",
        ),
        (
            "hand_ins",
            "sort_by",
            "intern_name",
            "submission.list",
            "sortField",
            "name",
        ),
        (
            "tasks",
            "sort_dir",
            "asc",
            "task.list",
            "sortDirection",
            "asc",
        ),
        (
            "tasks",
            "sort_dir",
            "desc",
            "task.list",
            "sortDirection",
            "desc",
        ),
        (
            "hand_ins",
            "sort_dir",
            "asc",
            "submission.list",
            "sortDirection",
            "asc",
        ),
        (
            "hand_ins",
            "sort_dir",
            "desc",
            "submission.list",
            "sortDirection",
            "desc",
        ),
    ];
    for (view, argument, value, method, param, sent) in cases {
        server.staff.forget();
        let reply = server
            .call(TOOL, json!({ "view": view, argument: value }))
            .await;
        assert!(!reply.is_error, "{view} {argument}={value}: {}", reply.text);
        for read in server.staff.reads() {
            assert_eq!(read["method"], method, "{view} {argument}={value}");
            assert_eq!(read["params"][param], sent, "{view} {argument}={value}");
        }
        assert!(!server.staff.reads().is_empty());
    }

    // A value outside a list is refused by its schema, before the tool runs.
    for (argument, value) in [
        ("view", json!("late")),
        ("view", json!("submissions")),
        ("status", json!("todo")),
        ("status", json!("Done")),
        ("status", json!("all")),
        ("kind", json!("project")),
        ("kind", json!("work")),
        ("sort_by", json!("dueOn")),
        ("sort_by", json!("name")),
        ("sort_dir", json!("down")),
    ] {
        let mut arguments = json!({ "view": "tasks" });
        arguments[argument] = value.clone();
        let reply = server.call(TOOL, arguments).await;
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
            json!({ "view": "tasks", "page_size": 51 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "view": "hand_ins", "page_size": 0 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "view": "overdue", "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "view": "tasks", "application_id": "asha.verma@example.com" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "view": "tasks", "application_id": PORTAL }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like a project id: pass it as project_id.",
        ),
        (
            json!({ "view": "hand_ins", "project_id": ASHA }),
            "INVALID_REQUEST: project_id must be a project id, which starts with \"PRJ-\". This \
             looks like an application id: pass it as application_id.",
        ),
        (
            json!({ "view": "tasks", "project_id": "Landing page" }),
            "INVALID_REQUEST: project_id must be a project id: \"PRJ-\" followed by letters, \
             digits and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "view": "tasks", "role_id": "Software Engineer" }),
            "INVALID_REQUEST: role_id must be an id: 1 to 120 letters, digits, \"-\" or \"_\", \
             as shown in the rows of the list tools. It is not a name.",
        ),
        (
            json!({ "view": "tasks", "search": "x".repeat(121) }),
            "INVALID_REQUEST: search can be at most 120 characters long; this one has 121. Use \
             a shorter text, for example one name or one word.",
        ),
        (
            json!({ "view": "hand_ins", "search": "login\npage" }),
            "INVALID_REQUEST: search must be plain text on one line, without tabs, line breaks \
             or other control characters.",
        ),
        // What belongs to the other list, or to no list of this view, is said and not ignored.
        (
            json!({ "view": "tasks", "status": "Submitted" }),
            "INVALID_REQUEST: status Submitted is a hand-in's status. With view tasks, status \
             is Todo, In progress, Under review, Changes requested or Approved. A task whose \
             hand-in waits for its review is Under review.",
        ),
        (
            json!({ "view": "hand_ins", "status": "Under review" }),
            "INVALID_REQUEST: status Under review is a task's status. With view hand_ins, \
             status is Submitted, Approved, Changes requested or Replaced. A hand-in that waits \
             for its review is Submitted.",
        ),
        (
            json!({ "view": "overdue", "status": "Todo" }),
            "INVALID_REQUEST: status cannot be combined with view overdue, which lists the \
             tasks in Todo, In progress and Changes requested whose due day has passed. Leave \
             status out, or use view tasks with a status.",
        ),
        (
            json!({ "view": "awaiting_review", "status": "Submitted" }),
            "INVALID_REQUEST: status cannot be combined with view awaiting_review, which lists \
             the hand-ins in status Submitted. Leave status out, or use view hand_ins with a \
             status.",
        ),
        (
            json!({ "view": "hand_ins", "kind": "task" }),
            "INVALID_REQUEST: kind cannot be combined with view hand_ins: hand-ins are not \
             filtered by kind. Leave it out, or use view tasks or overdue.",
        ),
        (
            json!({ "view": "awaiting_review", "kind": "whole_project" }),
            "INVALID_REQUEST: kind cannot be combined with view awaiting_review: hand-ins are \
             not filtered by kind. Leave it out, or use view tasks or overdue.",
        ),
        (
            json!({ "view": "tasks", "sort_by": "version" }),
            "INVALID_REQUEST: sort_by version is not something a task has. With view tasks, \
             sort_by is due_on, created_at, submitted_at, title, status or intern_name.",
        ),
        (
            json!({ "view": "hand_ins", "sort_by": "due_on" }),
            "INVALID_REQUEST: sort_by due_on is not something a hand-in has. With view \
             hand_ins, sort_by is submitted_at, reviewed_at, status, version or intern_name.",
        ),
        (
            json!({ "view": "overdue", "sort_dir": "desc" }),
            "INVALID_REQUEST: sort_by and sort_dir cannot be combined with view overdue, which \
             always lists the most overdue task first. Leave them out, or use view tasks.",
        ),
        (
            json!({ "view": "awaiting_review", "sort_by": "submitted_at" }),
            "INVALID_REQUEST: sort_by and sort_dir cannot be combined with view \
             awaiting_review, which always lists the hand-in that has waited longest first. \
             Leave them out, or use view hand_ins.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not have cannot be asked of it; and it needs a view.
    for (arguments, problem) in [
        (json!({}), "missing field `view`"),
        (
            json!({ "view": "tasks", "batch": "Batch 1" }),
            "unknown field `batch`",
        ),
        (
            json!({ "view": "tasks", "task_id": "TASK-1" }),
            "unknown field `task_id`",
        ),
        (
            json!({ "view": "tasks", "id": "TASK-1" }),
            "unknown field `id`",
        ),
        (
            json!({ "view": "tasks", "test_mode": true }),
            "unknown field `test_mode`",
        ),
        (json!({ "view": "tasks", "page": "2" }), "invalid type"),
        (json!({ "view": 1 }), "invalid type"),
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
// One intern: an empty list is believed only when the check beside it answered
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_interns_work_is_read_with_a_check_of_who_the_intern_is() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "view": "tasks", "application_id": ASHA }))
        .await;
    let answer = reply.json();

    // The list and the check, in one batch. Never `id` or `taskId`.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2, "who the key is, and one batch");
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({
                "method": "task.list",
                "params": {
                    "applicationId": ASHA,
                    "page": 1,
                    "pageSize": 25,
                    "sortField": "dueOn",
                    "sortDirection": "desc"
                }
            }),
            json!({ "method": "warnings.history", "params": { "applicationId": ASHA } }),
        ]
    );
    assert_eq!(
        answer["intern"],
        json!({
            "application_id": ASHA,
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "status": "Active"
        })
    );
    assert_eq!(answer["tasks"], task_rows());
    assert_eq!(answer["filters"]["application_id"], ASHA);
    assert_nothing_leaked(&reply);

    // The same for hand-ins, and for the three reads of the overdue view.
    for (view, reads) in [("hand_ins", 2), ("awaiting_review", 2), ("overdue", 4)] {
        server.staff.forget();
        let reply = server
            .call(TOOL, json!({ "view": view, "application_id": ASHA }))
            .await;
        let answer = reply.json();
        let sent = server.staff.reads();
        assert_eq!(sent.len(), reads, "{view}");
        for read in &sent {
            assert_eq!(read["params"]["applicationId"], ASHA, "{view}: {read}");
            assert!(read.get("include").is_none(), "{view}: {read}");
        }
        assert_eq!(sent[reads - 1]["method"], "warnings.history", "{view}");
        assert_eq!(answer["intern"]["name"], "Asha Verma", "{view}");
        assert_nothing_leaked(&reply);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_found_for_one_intern_is_none_only_when_the_check_says_so() {
    let nothing = || Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {} } }));
    let views = ["tasks", "hand_ins", "awaiting_review", "overdue"];

    // The check answered: the intern has none, and is named.
    let server = server().await;
    server.staff.answer("task.list", nothing());
    server.staff.answer("submission.list", nothing());
    for view in views {
        let answer = server
            .call(TOOL, json!({ "view": view, "application_id": ASHA }))
            .await
            .json();
        let rows = if view == "tasks" || view == "overdue" {
            "tasks"
        } else {
            "hand_ins"
        };
        assert_eq!(answer[rows], json!([]), "{view}");
        assert_eq!(answer["page"]["total"], 0, "{view}");
        assert_eq!(answer["intern"]["name"], "Asha Verma", "{view}");
        assert_eq!(answer["intern"]["status"], "Active", "{view}");
    }

    // A mentor whose intern this is not: the lists answer with nothing, and only the check
    // refuses. The refusal is the answer, in the staff API's words.
    server.staff.answer(
        "warnings.history",
        Answer::refusal(403, "FORBIDDEN", "You can only manage interns you mentor."),
    );
    for view in views {
        let reply = server
            .call(TOOL, json!({ "view": view, "application_id": ZOYA }))
            .await;
        assert_eq!(
            reply.error(),
            "FORBIDDEN: You can only manage interns you mentor.",
            "{view}"
        );
    }

    // An application that is no intern's.
    server.staff.answer(
        "warnings.history",
        Answer::refusal(404, "NOT_FOUND", "Intern not found."),
    );
    for view in views {
        let reply = server
            .call(TOOL, json!({ "view": view, "application_id": ZOYA }))
            .await;
        assert_eq!(
            reply.error(),
            "NOT_FOUND: Intern not found. No intern has this application_id, and only interns \
             have tasks, hand-ins and projects. Find interns with list_interns.",
            "{view}"
        );
    }

    // The check could not be read: an empty list proves nothing either way.
    server.staff.answer(
        "warnings.history",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    for view in views {
        let reply = server
            .call(TOOL, json!({ "view": view, "application_id": ZOYA }))
            .await;
        assert_eq!(
            reply.error(),
            "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please \
             retry. Nothing was found for this intern, but the check that tells an intern \
             without any from an intern this role may not see could not be read, so that proves \
             nothing. Try again.",
            "{view}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rows_that_were_found_stand_whatever_became_of_the_check() {
    let server = server().await;
    server.staff.answer(
        "warnings.history",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    for (view, rows, expected) in [
        ("tasks", "tasks", task_rows()),
        ("hand_ins", "hand_ins", hand_in_rows()),
    ] {
        let reply = server
            .call(TOOL, json!({ "view": view, "application_id": ASHA }))
            .await;
        let answer = reply.json();
        assert_eq!(answer[rows], expected, "{view}");
        assert!(answer.get("intern").is_none(), "{view}: {answer}");
        assert_nothing_leaked(&reply);
    }

    // Nothing in the status asked for, but the counts show tasks in other states: this role
    // sees the intern's tasks, so the empty list is a true one, check or no check.
    server.staff.answer(
        "task.list",
        Answer::data(json!({
            "items": [],
            "total": 0,
            "counts": { "statuses": { "Approved": 4, "Todo": 1 } }
        })),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "view": "tasks", "application_id": ASHA, "status": "Under review" }),
        )
        .await
        .json();
    assert_eq!(answer["tasks"], json!([]));
    assert_eq!(
        answer["counts"]["statuses"][0],
        json!({ "name": "Approved", "count": 4 })
    );
    assert!(answer.get("intern").is_none(), "{answer}");

    // The same for overdue: tasks that wait and are not late yet were read.
    for status in ["Todo", "In progress", "Changes requested"] {
        server.staff.answer_when(
            "task.list",
            json!({ "status": status }),
            page_of(vec![task(1, status, "2027-01-09")], 1),
        );
    }
    let answer = server
        .call(TOOL, json!({ "view": "overdue", "application_id": ASHA }))
        .await
        .json();
    assert_eq!(answer["tasks"], json!([]));
    assert_eq!(answer["overdue"]["tasks_checked"], 3);
}

/// A role that may read tasks and hand-ins, and nothing about interns.
fn without_interns() -> Value {
    let mut who = fixture("whoami_mentor");
    who["staff"]["roleName"] = json!("Work reviewer");
    who["staff"]["mentoring"] = json!(false);
    who["staff"]["permissions"] = json!(["tasks.read", "submissions.read"]);
    who["methods"] = json!(["program.batches", "task.list", "submission.list"]);
    who
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_cannot_be_checked_is_told_that_an_empty_list_was_not_checked() {
    let server = server().await;
    server.staff.answer(WHOAMI, Answer::data(without_interns()));

    // With rows, nothing needs checking, and no check is sent.
    let reply = server
        .call(TOOL, json!({ "view": "tasks", "application_id": ASHA }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["tasks"], task_rows());
    assert!(answer.get("intern").is_none(), "{answer}");
    assert_eq!(server.staff.reads().len(), 1);
    assert_eq!(server.staff.reads()[0]["method"], "task.list");

    // Without rows the answer says what it could not check.
    server.staff.answer(
        "submission.list",
        Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {} } })),
    );
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "view": "hand_ins", "application_id": ASHA }))
        .await
        .json();
    assert_eq!(answer["hand_ins"], json!([]));
    assert_eq!(
        answer["intern"],
        json!({
            "application_id": ASHA,
            "note": "No hand-ins were found for this application_id. This role cannot read \
                     intern records (that needs interns.read), so it could not be checked \
                     whether the id belongs to an intern, or, for a mentor, to one of their own \
                     interns."
        })
    );
    assert_eq!(server.staff.reads().len(), 1);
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
    for (view, part, permission) in [
        ("tasks", "tasks", "tasks.read"),
        ("overdue", "tasks", "tasks.read"),
        ("hand_ins", "hand_ins", "submissions.read"),
        ("awaiting_review", "hand_ins", "submissions.read"),
    ] {
        let reply = server
            .call(TOOL, json!({ "view": view, "application_id": ASHA }))
            .await;
        let mut expected = json!({ "scope": { "test_mode": false }, "truncated": false });
        expected[part] = json!({
            "available": false,
            "reason": format!("This needs the {permission} permission.")
        });
        assert_eq!(reply.json(), expected, "{view}");
    }
    assert!(server.staff.reads().is_empty());

    // A role with one of the two permissions has one half of the tool, and whoami says so.
    // (On a server of its own: who a key is, is remembered for half a minute.)
    let half = self::server().await;
    let mut who = without_interns();
    who["staff"]["permissions"] = json!(["tasks.read"]);
    who["methods"] = json!(["program.batches", "task.list"]);
    half.staff.answer(WHOAMI, Answer::data(who));
    let tasks = half.call(TOOL, json!({ "view": "tasks" })).await.json();
    assert_eq!(tasks["tasks"], task_rows());
    half.staff.forget();
    for view in ["hand_ins", "awaiting_review"] {
        let hand_ins = half.call(TOOL, json!({ "view": view })).await.json();
        assert_eq!(
            hand_ins["hand_ins"],
            json!({ "available": false, "reason": "This needs the submissions.read permission." }),
            "{view}"
        );
    }
    assert!(half.staff.reads().is_empty());
    let who = half.call("whoami", json!({})).await.json();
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
                { "section": "hand_ins", "reason": "This needs the submissions.read permission." }
            ]
        })
    );

    // A mentor has both. (The staff API itself sends such a role only their own interns' work.)
    let other = self::server().await;
    other.staff.answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let listed = other.call(TOOL, json!({ "view": "tasks" })).await.json();
    assert_eq!(listed["tasks"], task_rows());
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
    answer_overdue_from_the_fixture(&server);
    for view in ["tasks", "hand_ins", "awaiting_review", "overdue"] {
        server.staff.forget();
        let answer = server.call(TOOL, json!({ "view": view })).await.json();
        assert_eq!(answer["scope"]["test_mode"], true, "{view}");
        assert_eq!(answer["scope"]["batch"], "all", "{view}");
        // The key decides: no argument and no param says "test mode".
        for read in server.staff.reads() {
            assert!(read["params"].get("testMode").is_none(), "{view}: {read}");
        }
    }

    // A real intern's id is refused by the staff API for such a key, and that is passed on.
    let test_scope = "A Test-mode key opens test accounts and their records only. Check the id, \
        or use a regular key for real records.";
    let refused = Answer::refusal(403, "TEST_SCOPE", test_scope);
    let other = self::server().await;
    other
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    other.staff.answer("task.list", refused.clone());
    other.staff.answer("submission.list", refused.clone());
    other.staff.answer("warnings.history", refused);
    for view in ["tasks", "hand_ins", "awaiting_review", "overdue"] {
        let reply = other
            .call(TOOL, json!({ "view": view, "application_id": ASHA }))
            .await;
        assert_eq!(reply.error(), format!("TEST_SCOPE: {test_scope}"), "{view}");
    }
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
             for a smaller page. Ask for a smaller page_size. Narrow the list with \
             application_id, project_id, role_id, status, kind or search.",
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
        server.staff.answer("task.list", answer.clone());
        server.staff.answer("submission.list", answer);
        for arguments in [
            json!({ "view": "tasks" }),
            json!({ "view": "hand_ins" }),
            json!({ "view": "awaiting_review" }),
            json!({ "view": "tasks", "application_id": ASHA }),
            json!({ "view": "hand_ins", "application_id": ASHA }),
        ] {
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), expected, "{arguments}");
        }
        // The overdue view reads in pages of its own, so a smaller page_size would not help.
        let reply = server.call(TOOL, json!({ "view": "overdue" })).await;
        assert_eq!(
            reply.error(),
            expected.replace(" Ask for a smaller page_size.", ""),
            "overdue"
        );
    }

    // The batch refused as a whole: the staff API's sentence, and no part of an answer.
    server
        .staff
        .answer("task.list", Answer::fixture("tasks__task_list"));
    server.staff.answer(
        "/batch",
        Answer::refusal(
            429,
            "RATE_LIMITED",
            "This key has used its 300 reads for this minute. Wait a minute, then retry.",
        ),
    );
    let reply = server.call(TOOL, json!({ "view": "tasks" })).await;
    assert_eq!(
        reply.error(),
        "RATE_LIMITED: This key has used its 300 reads for this minute. Wait a minute, then retry."
    );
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
        server.staff.answer("task.list", Answer::data(data.clone()));
        server
            .staff
            .answer("submission.list", Answer::data(data.clone()));
        for arguments in [
            json!({ "view": "tasks" }),
            json!({ "view": "overdue" }),
            json!({ "view": "hand_ins" }),
            json!({ "view": "awaiting_review" }),
            json!({ "view": "tasks", "application_id": ASHA }),
        ] {
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), UNREADABLE, "{data} {arguments}");
        }
    }

    // Without its counts a list still stands, and the counts are not passed off as zero.
    for (view, method, name, rows, expected) in [
        (
            "tasks",
            "task.list",
            "tasks__task_list",
            "tasks",
            task_rows(),
        ),
        (
            "hand_ins",
            "submission.list",
            "tasks__submission_list",
            "hand_ins",
            hand_in_rows(),
        ),
    ] {
        let mut list = fixture(name);
        list.as_object_mut().unwrap().remove("counts");
        server.staff.answer(method, Answer::data(list));
        let answer = server.call(TOOL, json!({ "view": view })).await.json();
        assert_eq!(answer[rows], expected);
        assert_eq!(
            answer["counts"],
            json!({ "available": false, "reason": UNREADABLE })
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("tasks__task_list");
    list["items"][0]["application"] = json!(["not", "an", "object"]);
    list["items"][0]["links"] = json!({ "not": "a list" });
    list["items"][0]["dueOn"] = json!(20261220);
    list["items"][1]["project"] = json!("Applicant portal redesign");
    list["items"][1]["required"] = json!("yes");
    list["items"][2]["submissionVersion"] = json!("two");
    list["items"][2]["status"] = json!(null);
    list["items"][3] = json!("not a row");
    list["counts"]["statuses"] = json!({ "Todo": 2, "Approved": "one" });
    server.staff.answer("task.list", Answer::data(list));

    let reply = server.call(TOOL, json!({ "view": "tasks" })).await;
    let answer = reply.json();
    let listed = answer["tasks"].as_array().unwrap();
    assert_eq!(listed.len(), 5, "what is not a row is not a row");
    assert_eq!(
        listed[0],
        json!({
            "task_id": task_id(1),
            "title": "Build the login page",
            "kind": "task",
            "status": "Todo",
            "required": true,
            "created_at": "2026-12-01T05:00:00.000Z",
            "hand_in_version": 0,
            "intern": { "application_id": ASHA },
            "project": portal()
        }),
        "no day, no days overdue, no name and no links are left out, not written as none"
    );
    assert_eq!(listed[1]["project"], json!({ "project_id": PORTAL }));
    assert!(listed[1].get("required").is_none());
    assert!(listed[2].get("hand_in_version").is_none());
    assert!(listed[2].get("status").is_none());
    assert!(
        listed[2].get("days_overdue").is_none(),
        "a task without a status is not said to be overdue"
    );
    assert_eq!(
        answer["counts"]["statuses"],
        json!([{ "name": "Todo", "count": 2 }])
    );
    assert_nothing_leaked(&reply);

    let mut list = fixture("tasks__submission_list");
    list["items"][0]["task"] = json!(7);
    list["items"][0]["links"] = json!("https://CANARY-not-a-list.example.com");
    list["items"][0]["hasAttachment"] = json!("yes");
    list["items"][1]["version"] = json!("2");
    list["items"][1]["late"] = json!(1);
    list["items"][2]["url"] = json!(["https://CANARY-not-a-text.example.com"]);
    server.staff.answer("submission.list", Answer::data(list));
    let reply = server.call(TOOL, json!({ "view": "hand_ins" })).await;
    let answer = reply.json();
    let listed = answer["hand_ins"].as_array().unwrap();
    assert_eq!(listed.len(), 4);
    assert_eq!(
        listed[0]["task"],
        json!({ "task_id": task_id(4) }),
        "the task's id is on the hand-in itself; its title and kind are not made up"
    );
    assert!(listed[0].get("project_id").is_none());
    assert!(listed[0].get("extra_link_count").is_none());
    assert!(listed[0].get("has_attachment").is_none());
    assert!(listed[1].get("version").is_none() && listed[1].get("late").is_none());
    assert!(listed[2].get("link_host").is_none());
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    // The six tasks of the fixture, over and over.
    let fixture_rows = fixture("tasks__task_list")["items"].clone();
    let ordinary: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = fixture_rows[number % 6].clone();
            row["id"] = json!(format!("TASK-00000000-0000-4000-8000-{number:012}"));
            row
        })
        .collect();
    server
        .staff
        .answer("task.list", counted_page(ordinary, 50, "Todo"));
    let reply = server
        .call(TOOL, json!({ "view": "tasks", "page_size": 50 }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["tasks"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    // The largest page there is, well within the cap; and half of it, the default page, well
    // under the size an answer aims for.
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::HARD_CAP_BYTES * 3 / 4,
        "{} bytes for 50 tasks",
        reply.text.len()
    );
    assert!(
        reply.text.len() / 2 < olentra_admin_mcp::shape::TARGET_BYTES * 3 / 4,
        "{} bytes for 50 tasks",
        reply.text.len()
    );

    let fixture_rows = fixture("tasks__submission_list")["items"].clone();
    let ordinary: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = fixture_rows[number % 4].clone();
            row["id"] = json!(format!("SUB-00000000-0000-4000-8000-{number:012}"));
            row
        })
        .collect();
    server
        .staff
        .answer("submission.list", counted_page(ordinary, 50, "Approved"));
    let reply = server
        .call(TOOL, json!({ "view": "hand_ins", "page_size": 50 }))
        .await;
    assert_eq!(reply.json()["hand_ins"].as_array().unwrap().len(), 50);
    assert_eq!(reply.json()["truncated"], false);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::HARD_CAP_BYTES * 3 / 4,
        "{} bytes for 50 hand-ins",
        reply.text.len()
    );
    assert!(
        reply.text.len() / 2 < olentra_admin_mcp::shape::TARGET_BYTES * 3 / 4,
        "{} bytes for 50 hand-ins",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // Every text as long as its field allows, in a script of three bytes a character.
    let long: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = task(number, "Todo", "2026-12-01");
            row["title"] = json!("कार्य ".repeat(60));
            row["application"]["name"] = json!("नाम ".repeat(100));
            row["project"]["name"] = json!("परियोजना ".repeat(60));
            row
        })
        .collect();
    server
        .staff
        .answer("task.list", counted_page(long, 50, "Todo"));
    let reply = server
        .call(TOOL, json!({ "view": "tasks", "page_size": 50 }))
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["tasks"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Narrow the list with \
             application_id, project_id, role_id, status, kind or search."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole, and each text was cut between characters.
    let title = answer["tasks"][0]["title"].as_str().unwrap();
    assert!(
        title.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{title}"
    );
    assert_eq!(
        answer["tasks"][kept - 1]["task_id"],
        format!("TASK-00000000-0000-4000-8000-{:012}", kept - 1)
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

    assert_eq!(tool["title"], "Tasks and hand-ins across interns");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Projects page: "));
    assert!(description.len() <= 1_024, "{}", description.len());
    for said in [
        "Returns one row per task",
        "or per hand-in",
        "days_overdue",
        "waiting_days",
        "overdue (tasks not handed in whose due day has passed)",
        "awaiting_review (hand-ins waiting for a reviewer)",
        "It always covers every batch",
        "A mentor sees only their own interns' work",
        "never returns task descriptions, reviewers' feedback, whole links or files",
        "get_intern_work",
        "tasks.read",
        "submissions.read",
    ] {
        assert!(description.contains(said), "{said}: {description}");
    }

    let schema = &tool["inputSchema"];
    assert_eq!(schema["type"], "object");
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(schema["required"], json!(["view"]));
    let properties = schema["properties"].as_object().unwrap();
    let mut names: Vec<&str> = properties.keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "application_id",
            "kind",
            "page",
            "page_size",
            "project_id",
            "role_id",
            "search",
            "sort_by",
            "sort_dir",
            "status",
            "view"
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
        json!({ "type": "string", "enum": ["overdue", "awaiting_review", "tasks", "hand_ins"] })
    );
    assert_eq!(
        without_description("status"),
        json!({
            "type": "string",
            "enum": [
                "Todo",
                "In progress",
                "Under review",
                "Changes requested",
                "Approved",
                "Submitted",
                "Replaced"
            ]
        })
    );
    assert_eq!(
        without_description("kind"),
        json!({ "type": "string", "enum": ["task", "whole_project"] })
    );
    assert_eq!(
        without_description("sort_by"),
        json!({
            "type": "string",
            "enum": [
                "due_on",
                "created_at",
                "submitted_at",
                "reviewed_at",
                "title",
                "status",
                "version",
                "intern_name"
            ]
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
    for text in ["application_id", "project_id", "role_id", "search"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // What a view means is said where the view is chosen.
    let view = properties["view"]["description"].as_str().unwrap();
    assert!(
        view.contains("whose due day is before today in India")
            && view.contains("the longest wait first"),
        "{view}"
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let tasks = fixture("tasks__task_list").to_string().to_lowercase();
    let hand_ins = fixture("tasks__submission_list").to_string().to_lowercase();
    let check = fixture("tasks__warnings_history")
        .to_string()
        .to_lowercase();
    let all = format!("{tasks}{hand_ins}{check}");
    for hidden in NEVER_IN_AN_ANSWER {
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in the fixtures, so its absence from an answer proves nothing"
        );
    }
    for field in [
        "description",
        "reminderdueat",
        "reminderversion",
        "teamtaskid",
        "lastworkedon",
        "extendeddueon",
        "accountid",
        "college",
    ] {
        assert!(tasks.contains(field), "{field}");
    }
    for field in ["feedback", "attachmentid", "revieweraccountid", "accountid"] {
        assert!(hand_ins.contains(field), "{field}");
    }
    for field in ["pausedreason", "excusedreason", "worklogs", "evaluation"] {
        assert!(check.contains(field), "{field}");
    }
    assert!(tasks.contains("zoom.us/j/") && tasks.contains("join.slack.com/t/"));
    assert!(hand_ins.contains("zoom.us/j/") && hand_ins.contains("join.slack.com/t/"));
    // A hand-in link with a login in front of its host, and a signed one.
    assert!(hand_ins.contains("x-access-token:") && hand_ins.contains("?sig="));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_found_for_a_project_or_a_role_may_be_a_wrong_id_and_the_answer_says_so() {
    let server = server().await;
    let nothing = Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {} } }));
    server.staff.answer("task.list", nothing.clone());
    server.staff.answer("submission.list", nothing);
    for view in ["overdue", "tasks", "hand_ins", "awaiting_review"] {
        for (arguments, noted) in [
            (json!({ "view": view, "project_id": "PRJ-1" }), true),
            (json!({ "view": view, "role_id": "no-such-role" }), true),
            // "all" is no role, and nothing is said of a list that was not narrowed.
            (json!({ "view": view, "role_id": "All" }), false),
            (json!({ "view": view }), false),
        ] {
            server.staff.forget();
            let answer = server.call(TOOL, arguments.clone()).await.json();
            assert_eq!(answer.get("note").is_some(), noted, "{arguments}: {answer}");
            let sent = server
                .staff
                .reads()
                .iter()
                .any(|read| read.to_string().contains("All"));
            assert!(
                !sent && !answer["filters"].to_string().contains("All"),
                "{arguments}"
            );
        }
    }
}
