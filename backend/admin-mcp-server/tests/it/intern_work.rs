//! `get_intern_work`: one intern's standing, projects, tasks, hand-ins, daily updates and
//! check-ins, in the sections the caller asks for.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "get_intern_work";
const ASHA: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";
const ROHAN: &str = "OL-1c2d3e4f-5678-4012-b456-789012345678";
const PORTAL: &str = "PRJ-11111111-2222-4333-8444-000000000001";
const DOCS: &str = "PRJ-11111111-2222-4333-8444-000000000005";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";

/// What an answer holds when no sections are named.
const DEFAULT_SECTIONS: [&str; 4] = ["standing", "projects", "tasks", "hand_ins"];
/// What comes only when it is named.
const ON_REQUEST: [&str; 3] = ["daily_updates", "check_ins", "notes"];

/// Every read `get_intern_work` can make, and the fixture that answers it. A fixture holds
/// everything the stored records hold, also what the staff API takes out before it answers
/// (the reasons and notes of staff, which it sends only with `include`): the tool must not pass
/// any of it on unless the notes were asked for.
const READS: [(&str, &str); 5] = [
    ("warnings.history", "intern_work__warnings_history"),
    ("project.list", "intern_work__project_list"),
    ("task.list", "intern_work__task_list"),
    ("submission.list", "intern_work__submission_list"),
    ("checkin.list", "intern_work__checkin_list"),
];

/// A server whose stand-in knows one intern in full.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    for (method, fixture) in READS {
        server.staff.answer(method, Answer::fixture(fixture));
    }
    server
}

fn all_sections() -> Vec<&'static str> {
    DEFAULT_SECTIONS.into_iter().chain(ON_REQUEST).collect()
}

fn task_id(number: usize) -> String {
    format!("TASK-22222222-3333-4444-8555-{number:012}")
}

fn hand_in_id(number: usize) -> String {
    format!("SUB-33333333-4444-4555-8666-{number:012}")
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (task descriptions and reminders, file and account ids, the ids of warnings,
/// check-ins and daily updates, the tasks behind a lapse, everything of the application but
/// name and email, the other members and the links of a project), the meeting and invite links
/// and the phone numbers typed into free text, a staff-only link's address, and the token in
/// front of a hand-in link's host.
const NEVER_IN_AN_ANSWER: [&str; 14] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack",
    "98765",
    "ACC-",
    "FILE-",
    "LNK-",
    "WRN-",
    "CHK-",
    "WLG-",
    "INT-",
    "pwd=",
    "x-access-token",
];
/// What is only in an answer when the caller asked for the notes: every text a staff member
/// wrote about the intern carries this mark in the fixtures.
const ONLY_WITH_NOTES: &str = "NOTE:";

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
    assert!(
        !reply.text.contains(ONLY_WITH_NOTES),
        "a staff member's note is in an answer that did not ask for notes: {}",
        reply.text
    );
}

/// The reads of one batch request, each as `method` or `method+notes`.
fn reads_of(request: &crate::harness::Seen) -> Vec<String> {
    request
        .calls()
        .iter()
        .map(|call| {
            let method = call["method"].as_str().unwrap().to_owned();
            match call.get("include").and_then(Value::as_array) {
                None => method,
                Some(include) => {
                    let include: Vec<&str> =
                        include.iter().map(|what| what.as_str().unwrap()).collect();
                    format!("{method}+{}", include.join(","))
                }
            }
        })
        .collect()
}

/// The batches a call made, without the request for who the key is.
fn batches(server: &TestServer) -> Vec<Vec<String>> {
    server
        .staff
        .seen()
        .iter()
        .filter(|request| request.path == "/staff/v1/batch")
        .map(reads_of)
        .collect()
}

// ---------------------------------------------------------------------------------------------
// What each section shows of the fixtures
// ---------------------------------------------------------------------------------------------

/// Who the answer is about.
fn intern() -> Value {
    json!({
        "application_id": ASHA,
        "name": "Asha Verma",
        "email": "asha.verma@example.com",
        "status": "Active"
    })
}

/// An active intern with one warning, for whom the next one is due. The entries of the history
/// say what happened and who did it, and nothing a staff member typed.
fn standing() -> Value {
    json!({
        "status": "Active",
        "warning_level": 1,
        "warning_level_out_of": 3,
        "last_warning_at": "2026-12-15T04:30:00.000Z",
        "excused_until": "2026-12-05",
        "check": {
            "state": "due",
            "reasons": [
                {
                    "rule": "overdue",
                    "label": "Task overdue",
                    "detail": "“Build the login page” was due on 20 Dec and hasn't been submitted."
                },
                {
                    "rule": "changesPending",
                    "label": "Requested changes not made",
                    "detail": "Changes were requested on “Fix the review comments” more than 2 \
                               working days ago and it hasn't been resubmitted. Ask on \
                               [link removed]"
                }
            ],
            "next_step": "warning",
            "next_warning_level": 2,
            "open_tasks": 5
        },
        "policy": { "mode": "on", "inactive_days": 2, "auto_pause": true },
        "entries": [
            {
                "kind": "warning",
                "label": "First warning",
                "warning_level": 1,
                "reasons": ["No work reported"],
                "source": "automatic",
                "issued_at": "2026-12-15T04:30:00.000Z",
                "issued_by": "Automatic check",
                "status": "active",
                "acknowledged_at": "2026-12-15T09:12:00.000Z",
                "intern_reply": "Sorry, I was travelling. I am back now, call me on \
                                 [phone removed]."
            },
            {
                "kind": "excuse",
                "label": "Leave recorded",
                "source": "manual",
                "issued_at": "2026-11-28T06:00:00.000Z",
                "issued_by": "Meera Nair",
                "status": "active",
                "until": "2026-12-05"
            },
            {
                "kind": "warning",
                "label": "First warning",
                "warning_level": 1,
                "reasons": ["Warning from the internship team"],
                "source": "manual",
                "issued_at": "2026-11-10T05:15:00.000Z",
                "issued_by": "Ishaan Rao",
                "status": "withdrawn",
                "withdrawn_at": "2026-11-12T07:00:00.000Z",
                "withdrawn_by": "Meera Nair"
            }
        ]
    })
}

fn projects() -> Value {
    json!({
        "project_count": 2,
        "projects": [
            {
                "project_id": PORTAL,
                "name": "Applicant portal redesign",
                "status": "In progress",
                "progress_percent": 40,
                "due_on": "2026-12-20",
                "days_overdue": 5,
                "hand_in": "whole_project",
                "role": "Software Engineer Intern"
            },
            {
                "project_id": DOCS,
                "name": "Onboarding docs (questions on [link removed])",
                "status": "Completed",
                "progress_percent": 100,
                "due_on": "2026-11-30",
                "hand_in": "task_by_task",
                "role": "Software Engineer Intern"
            }
        ]
    })
}

fn portal() -> Value {
    json!({ "project_id": PORTAL, "name": "Applicant portal redesign", "status": "In progress" })
}

fn repository() -> Value {
    json!({ "kind": "repository", "label": "Portal repository", "host": "github.com" })
}

/// Five tasks that are not approved yet, the earliest due day first, and the two approved
/// last. The intern is named once at the top of the answer, not in every row; a task's links
/// are shown by kind, label and site.
fn tasks() -> Value {
    json!({
        "total": 7,
        "statuses": [
            { "name": "Approved", "count": 2 },
            { "name": "Todo", "count": 2 },
            { "name": "Changes requested", "count": 1 },
            { "name": "In progress", "count": 1 },
            { "name": "Under review", "count": 1 }
        ],
        "open": [
            {
                "task_id": task_id(5),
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
                "project": portal(),
                "link_count": 0
            },
            {
                "task_id": task_id(3),
                "title": "Build the login page",
                "kind": "task",
                "status": "Todo",
                "required": true,
                "due_on": "2026-12-20",
                "days_overdue": 5,
                "created_at": "2026-12-01T05:00:00.000Z",
                "hand_in_version": 0,
                "project": portal(),
                "link_count": 2,
                "links": [
                    repository(),
                    { "kind": "board", "label": "Sprint board", "staff_only": true }
                ]
            },
            {
                "task_id": task_id(4),
                "title": "Submit project: Applicant portal redesign",
                "kind": "whole_project",
                "status": "Todo",
                "required": true,
                "due_on": "2026-12-20",
                "days_overdue": 5,
                "created_at": "2026-11-20T05:00:00.000Z",
                "hand_in_version": 0,
                "project": portal(),
                "link_count": 0
            },
            {
                "task_id": task_id(2),
                "title": "Design review notes",
                "kind": "task",
                "status": "Under review",
                "required": true,
                "due_on": "2026-12-23",
                "created_at": "2026-12-12T05:00:00.000Z",
                "started_at": "2026-12-19T05:00:00.000Z",
                "submitted_at": "2026-12-22T09:00:00.000Z",
                "submitted_late": false,
                "hand_in_version": 1,
                "project": portal(),
                "link_count": 0
            },
            {
                "task_id": task_id(1),
                "title": "Write API tests (pair on [link removed])",
                "kind": "task",
                "status": "In progress",
                "required": false,
                "due_on": "2026-12-28",
                "created_at": "2026-12-10T05:00:00.000Z",
                "started_at": "2026-12-18T04:10:00.000Z",
                "hand_in_version": 0,
                "project": portal(),
                "link_count": 1,
                "links": [repository()]
            }
        ],
        "open_count": 5,
        "overdue_count": 3,
        "recently_approved": [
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
                "project": portal(),
                "link_count": 0
            },
            {
                "task_id": task_id(7),
                "title": "Read the handbook",
                "kind": "task",
                "status": "Approved",
                "required": true,
                "due_on": "2026-11-28",
                "created_at": "2026-11-21T05:00:00.000Z",
                "started_at": "2026-11-22T05:00:00.000Z",
                "submitted_at": "2026-11-26T12:00:00.000Z",
                "submitted_late": false,
                "reviewed_at": "2026-11-27T08:00:00.000Z",
                "hand_in_version": 1,
                "project": portal(),
                "link_count": 0
            }
        ],
        "complete": true
    })
}

fn task_ref(number: usize, title: &str, status: &str) -> Value {
    json!({ "task_id": task_id(number), "title": title, "kind": "task", "status": status })
}

/// The five hand-ins, the newest first. This is an answer about one intern, so the links are
/// shown whole: but the one with a token in front of its host and the signed one say only
/// where they were.
fn hand_ins() -> Value {
    json!({
        "total": 5,
        "statuses": [
            { "name": "Changes requested", "count": 2 },
            { "name": "Approved", "count": 1 },
            { "name": "Replaced", "count": 1 },
            { "name": "Submitted", "count": 1 }
        ],
        "hand_ins": [
            {
                "hand_in_id": hand_in_id(1),
                "version": 1,
                "status": "Submitted",
                "submitted_at": "2026-12-22T09:00:00.000Z",
                "waiting_days": 3,
                "task": task_ref(2, "Design review notes", "Under review"),
                "project_id": PORTAL,
                "link": "https://github.com/asha-verma/portal/pull/14",
                "extra_links": [
                    { "label": "Preview", "link": "https://portal-preview.example.org/review" }
                ],
                "extra_link_count": 1,
                "has_attachment": true,
                "notes": "Notes from the review, with the open questions. Ring me on \
                          [phone removed] if something is unclear."
            },
            {
                "hand_in_id": hand_in_id(2),
                "version": 2,
                "status": "Changes requested",
                "submitted_at": "2026-12-11T09:30:00.000Z",
                "late": true,
                "reviewed_at": "2026-12-12T11:00:00.000Z",
                "task": task_ref(5, "Fix the review comments", "Changes requested"),
                "project_id": PORTAL,
                "link": "[link removed: github.com]",
                "has_attachment": false,
                "notes": "Second try."
            },
            {
                "hand_in_id": hand_in_id(3),
                "version": 1,
                "status": "Changes requested",
                "submitted_at": "2026-12-08T10:00:00.000Z",
                "reviewed_at": "2026-12-09T08:00:00.000Z",
                "task": task_ref(5, "Fix the review comments", "Changes requested"),
                "project_id": PORTAL,
                "link": "https://github.com/asha-verma/portal/pull/9",
                "has_attachment": false,
                "notes": "Fixed what the review asked for. Demo on [link removed]"
            },
            {
                "hand_in_id": hand_in_id(4),
                "version": 2,
                "status": "Approved",
                "submitted_at": "2026-12-04T12:00:00.000Z",
                "reviewed_at": "2026-12-05T08:00:00.000Z",
                "task": task_ref(6, "Set up CI", "Approved"),
                "project_id": PORTAL,
                "link": "[link removed: files.example.com]",
                "has_attachment": false
            },
            {
                "hand_in_id": hand_in_id(5),
                "version": 1,
                "status": "Replaced",
                "submitted_at": "2026-12-03T06:00:00.000Z",
                "replaced_at": "2026-12-04T12:00:00.000Z",
                "task": task_ref(6, "Set up CI", "Approved"),
                "project_id": PORTAL,
                "has_attachment": false,
                "notes": "First try."
            }
        ]
    })
}

fn daily_update(day: &str, summary: &str, hours: f64) -> Value {
    json!({
        "worked_on": day,
        "summary": summary,
        "hours": hours,
        "updated_at": format!("{day}T13:05:00.000Z")
    })
}

/// The ten newest of the twelve daily updates.
fn daily_updates() -> Value {
    let mut first = daily_update(
        "2026-12-24",
        "Wrote the first API tests for the status endpoint and fixed two failing ones.",
        6.0,
    );
    first["task"] = json!("Write API tests");
    first["task_id"] = json!(task_id(1));
    first["link"] = json!("https://github.com/asha-verma/portal/pull/14");
    let mut second = daily_update(
        "2026-12-23",
        "Reviewed the design notes with Rohan on [link removed] and sent them in.",
        5.5,
    );
    second["task"] = json!("Design review notes");
    second["task_id"] = json!(task_id(2));
    let mut fifth = daily_update("2026-12-18", "Started on the login page layout.", 2.5);
    fifth["task"] = json!("Build the login page");
    fifth["task_id"] = json!(task_id(3));
    json!({
        "daily_updates": [
            first,
            second,
            daily_update("2026-12-22", "Set up the test database and seeded it.", 4.0),
            daily_update(
                "2026-12-21",
                "Read the API guide. Stuck on auth, pinged the channel [link removed]",
                3.0
            ),
            fifth,
            daily_update("2026-12-17", "Pairing session with my mentor.", 1.0),
            daily_update("2026-12-16", "Read the review comments and planned the fixes.", 2.0),
            daily_update("2026-12-15", "Back from travel, caught up on messages.", 1.5),
            daily_update("2026-12-08", "Sent the second version of the fixes.", 6.0),
            daily_update("2026-12-07", "Worked on the review comments.", 5.0)
        ],
        "more_daily_updates": 2,
        "complete": true
    })
}

/// The last four weekly check-ins: what the intern wrote, how the week felt, and who answered
/// when. What was answered is a note.
fn check_ins() -> Value {
    json!({
        "this_week": "2026-W52",
        "submitted_this_week": false,
        "streak_weeks": 5,
        "mood_out_of": 5,
        "check_ins": [
            {
                "week": "2026-W51",
                "done": "Wrote the API tests and reviewed the design notes.",
                "blockers": "Auth setup is unclear. I asked on [link removed]",
                "mood": 3,
                "submitted_at": "2026-12-19T11:00:00.000Z",
                "replied_by": "Meera Nair",
                "replied_at": "2026-12-20T06:00:00.000Z"
            },
            {
                "week": "2026-W50",
                "done": "Was away most of the week.",
                "blockers": "Travel. My number while away: [phone removed]",
                "mood": 2,
                "submitted_at": "2026-12-12T11:00:00.000Z"
            },
            {
                "week": "2026-W49",
                "done": "Review fixes, second version sent.",
                "mood": 4,
                "submitted_at": "2026-12-05T11:00:00.000Z",
                "replied_by": "Meera Nair",
                "replied_at": "2026-12-06T06:00:00.000Z"
            },
            {
                "week": "2026-W48",
                "done": "CI setup finished.",
                "mood": 5,
                "submitted_at": "2026-11-28T11:00:00.000Z"
            }
        ],
        "more_check_ins": 1,
        "complete": true
    })
}

/// What staff wrote about the intern: why a leave was given, what stands on the entries of the
/// history, what reviewers said about hand-ins and what was answered to check-ins.
fn notes() -> Value {
    json!({
        "standing": {
            "leave_reason": "NOTE: exams until the 5th of December",
            "entries": [
                {
                    "label": "First warning",
                    "issued_at": "2026-12-15T04:30:00.000Z",
                    "reasons": [{
                        "label": "No work reported",
                        "detail": "NOTE: No task started, work submitted, daily update or \
                                   check-in since 8 Dec, while 2 tasks wait for you."
                    }]
                },
                {
                    "label": "Leave recorded",
                    "issued_at": "2026-11-28T06:00:00.000Z",
                    "note": "NOTE: exams until the 5th of December"
                },
                {
                    "label": "First warning",
                    "issued_at": "2026-11-10T05:15:00.000Z",
                    "note": "NOTE: two stand-ups missed without a word",
                    "withdraw_reason": "NOTE: she had told her mentor, the message was missed",
                    "reasons": [{
                        "label": "Warning from the internship team",
                        "detail": "NOTE: two stand-ups missed without a word"
                    }]
                }
            ]
        },
        "hand_in_feedback": [
            {
                "hand_in_id": hand_in_id(2),
                "task": "Fix the review comments",
                "version": 2,
                "status": "Changes requested",
                "reviewed_at": "2026-12-12T11:00:00.000Z",
                "feedback": "NOTE: the tests still fail on the edge cases. Walk me through it \
                             on [link removed]"
            },
            {
                "hand_in_id": hand_in_id(3),
                "task": "Fix the review comments",
                "version": 1,
                "status": "Changes requested",
                "reviewed_at": "2026-12-09T08:00:00.000Z",
                "feedback": "NOTE: please add tests before sending it again"
            },
            {
                "hand_in_id": hand_in_id(4),
                "task": "Set up CI",
                "version": 2,
                "status": "Approved",
                "reviewed_at": "2026-12-05T08:00:00.000Z",
                "feedback": "NOTE: well done, clean pipeline"
            }
        ],
        "check_in_replies": [
            {
                "week": "2026-W51",
                "replied_by": "Meera Nair",
                "replied_at": "2026-12-20T06:00:00.000Z",
                "reply": "NOTE: pair with Ishaan on Monday, he knows the auth setup"
            },
            {
                "week": "2026-W49",
                "replied_by": "Meera Nair",
                "replied_at": "2026-12-06T06:00:00.000Z",
                "reply": "NOTE: good progress, keep the tests coming"
            }
        ]
    })
}

fn section(name: &str) -> Value {
    match name {
        "standing" => standing(),
        "projects" => projects(),
        "tasks" => tasks(),
        "hand_ins" => hand_ins(),
        "daily_updates" => daily_updates(),
        "check_ins" => check_ins(),
        "notes" => notes(),
        other => panic!("{other} is not a section"),
    }
}

// ---------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_sections_it_answers_with_the_four_default_ones() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;

    assert_eq!(
        reply.json(),
        json!({
            "intern": intern(),
            "standing": standing(),
            "projects": projects(),
            "tasks": tasks(),
            "hand_ins": hand_ins(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_private(&reply);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes",
        reply.text.len()
    );

    // Who the key is, then one batch: the intern first, then one read for each part. Never
    // `id` or `taskId`, and nothing is asked with `include`.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({ "method": "warnings.history", "params": { "applicationId": ASHA } }),
            json!({
                "method": "project.list",
                "params": {
                    "applicationId": ASHA,
                    "page": 1,
                    "pageSize": 20,
                    "sortField": "createdOn",
                    "sortDirection": "desc"
                }
            }),
            json!({
                "method": "task.list",
                "params": {
                    "applicationId": ASHA,
                    "page": 1,
                    "pageSize": 100,
                    "sortField": "dueOn",
                    "sortDirection": "desc"
                }
            }),
            json!({
                "method": "submission.list",
                "params": {
                    "applicationId": ASHA,
                    "page": 1,
                    "pageSize": 30,
                    "sortField": "submittedOn",
                    "sortDirection": "desc"
                }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daily_updates_check_ins_and_notes_come_only_when_they_are_named() {
    let server = server().await;

    // The intern's own words about their days and weeks.
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["daily_updates", "check_ins"] }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "intern": intern(),
            "daily_updates": daily_updates(),
            "check_ins": check_ins(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_private(&reply);
    // The daily updates come with the read that says who the intern is.
    assert_eq!(batches(&server), [["warnings.history", "checkin.list"]]);

    // What staff wrote, from reads of their own.
    server.staff.forget();
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["notes"] }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "intern": intern(),
            "notes": notes(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    assert_eq!(
        batches(&server),
        [[
            "warnings.history",
            "warnings.history+notes",
            "submission.list+notes",
            "checkin.list+notes"
        ]]
    );
    let with_notes: Vec<Value> = server
        .staff
        .reads()
        .into_iter()
        .filter(|read| read.get("include").is_some())
        .collect();
    assert_eq!(
        with_notes,
        [
            json!({
                "method": "warnings.history",
                "params": { "applicationId": ASHA },
                "include": ["notes"]
            }),
            json!({
                "method": "submission.list",
                "params": {
                    "applicationId": ASHA,
                    "page": 1,
                    "pageSize": 30,
                    "sortField": "reviewedOn",
                    "sortDirection": "desc"
                },
                "include": ["notes"]
            }),
            json!({
                "method": "checkin.list",
                "params": { "applicationId": ASHA },
                "include": ["notes"]
            }),
        ],
        "notes are only asked for about the one intern, by their application"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_section_makes_the_reads_it_needs_and_no_others() {
    let server = server().await;
    let table: [(&str, &[&str]); 7] = [
        ("standing", &["warnings.history"]),
        ("projects", &["warnings.history", "project.list"]),
        ("tasks", &["warnings.history", "task.list"]),
        ("hand_ins", &["warnings.history", "submission.list"]),
        ("daily_updates", &["warnings.history"]),
        ("check_ins", &["warnings.history", "checkin.list"]),
        (
            "notes",
            &[
                "warnings.history",
                "warnings.history+notes",
                "submission.list+notes",
                "checkin.list+notes",
            ],
        ),
    ];
    for (name, reads) in table {
        server.staff.forget();
        let reply = server
            .call(TOOL, json!({ "application_id": ASHA, "sections": [name] }))
            .await;
        let answer = reply.json();
        assert_eq!(batches(&server), [reads.to_vec()], "{name}");
        assert_eq!(answer[name], section(name), "{name}");
        assert_eq!(answer["intern"], intern(), "{name}");
        // Only the intern and the one part, beside what every answer has.
        let mut keys: Vec<&str> = answer
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        let mut expected = vec!["intern", name, "scope", "truncated"];
        expected.sort_unstable();
        assert_eq!(keys, expected, "{name}");
        if name == "notes" {
            assert_nothing_leaked(&reply);
        } else {
            assert_nothing_private(&reply);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sections_are_taken_once_each_whatever_the_order_they_are_named_in() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({
                "application_id": ASHA,
                "sections": ["tasks", "standing", "tasks", "check_ins", "standing"]
            }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["standing"], standing());
    assert_eq!(answer["tasks"], tasks());
    assert_eq!(answer["check_ins"], check_ins());
    assert!(answer.get("projects").is_none() && answer.get("hand_ins").is_none());
    assert_eq!(
        batches(&server),
        [["warnings.history", "task.list", "checkin.list"]]
    );

    // An empty list of sections is the default one.
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA, "sections": [] }))
        .await
        .json();
    for name in DEFAULT_SECTIONS {
        assert_eq!(answer[name], section(name), "{name}");
    }
    for name in ON_REQUEST {
        assert!(answer.get(name).is_none(), "{name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn all_seven_sections_fit_one_answer_and_one_batch() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": format!(" {ASHA} "), "sections": all_sections() }),
        )
        .await;
    let answer = reply.json();
    for name in all_sections() {
        assert_eq!(answer[name], section(name), "{name}");
    }
    assert_eq!(answer["intern"], intern());
    assert_eq!(answer["truncated"], false);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes for all seven sections",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // Eight reads, one request. Three of them count against the key's budget for notes.
    assert_eq!(
        batches(&server),
        [[
            "warnings.history",
            "warnings.history+notes",
            "project.list",
            "task.list",
            "submission.list",
            "submission.list+notes",
            "checkin.list",
            "checkin.list+notes"
        ]]
    );
    assert_eq!(server.staff.seen().len(), 2);
    for read in server.staff.reads() {
        assert_eq!(read["params"]["applicationId"], ASHA, "{read}");
        for never in ["id", "taskId", "testMode"] {
            assert!(read["params"].get(never).is_none(), "{never}: {read}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    let arguments = json!({ "application_id": ASHA, "sections": all_sections() });
    let older = server.call(TOOL, arguments.clone()).await;
    let newer = server.call_modern(TOOL, arguments).await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["standing"], standing());
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let cases: Vec<(Value, &str)> = vec![
        (
            json!({ "application_id": "" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "application_id": "Asha Verma" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "application_id": "asha.verma@example.com" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "application_id": PORTAL }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like a project id: pass it as project_id.",
        ),
        (
            json!({ "application_id": "INT-0b1e2f3a-4567-4901-a345-678901234567" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an intern id. People are looked up by application_id \
             here: it starts with \"OL-\" and is in every row that names a person.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // A person is named by their application id and by nothing else; a section that does not
    // exist is refused by its schema.
    for (arguments, problem) in [
        (json!({}), "missing field `application_id`"),
        (
            json!({ "sections": ["tasks"] }),
            "missing field `application_id`",
        ),
        (
            json!({ "application_id": ASHA, "email": "asha.verma@example.com" }),
            "unknown field `email`",
        ),
        (
            json!({ "application_id": ASHA, "since": "2026-12-01" }),
            "unknown field `since`",
        ),
        (
            json!({ "application_id": ASHA, "test_mode": true }),
            "unknown field `test_mode`",
        ),
        (
            json!({ "application_id": ASHA, "sections": ["warnings"] }),
            "unknown variant `warnings`",
        ),
        (
            json!({ "application_id": ASHA, "sections": ["contact"] }),
            "unknown variant `contact`",
        ),
        (
            json!({ "application_id": ASHA, "sections": "tasks" }),
            "invalid type",
        ),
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
}

// ---------------------------------------------------------------------------------------------
// The intern: without the read that says who they are there is no answer
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_the_intern_there_is_no_answer() {
    let server = server().await;
    for (answer, expected) in [
        // An application that has no intern record. The lists beside it answer with nothing,
        // which must not be read as "no tasks, no hand-ins, on no project".
        (
            Answer::refusal(404, "NOT_FOUND", "Intern not found."),
            "NOT_FOUND: Intern not found. This application has no intern record: the person \
             may not have joined yet. Find interns with list_interns, and use get_applicant \
             for an applicant.",
        ),
        // A mentor whose intern this is not. The lists answer such a mentor with nothing too.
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
        (Answer::data(json!(["not", "a", "history"])), UNREADABLE),
        (Answer::data(Value::Null), UNREADABLE),
    ] {
        server.staff.answer("warnings.history", answer);
        for sections in [json!([]), json!(["tasks"]), json!(all_sections())] {
            let reply = server
                .call(
                    TOOL,
                    json!({ "application_id": ASHA, "sections": sections }),
                )
                .await;
            assert_eq!(reply.error(), expected, "{sections}");
            // Nothing of the lists that did answer.
            assert!(!reply.text.contains("login page"), "{}", reply.text);
            assert_nothing_private(&reply);
        }
    }

    // The batch refused as a whole: the staff API's sentence, and no part of an answer.
    server.staff.answer(
        "warnings.history",
        Answer::fixture("intern_work__warnings_history"),
    );
    server.staff.answer(
        "/batch",
        Answer::refusal(
            429,
            "RATE_LIMITED",
            "This key has used its 300 reads for this minute. Wait a minute, then retry.",
        ),
    );
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    assert_eq!(
        reply.error(),
        "RATE_LIMITED: This key has used its 300 reads for this minute. Wait a minute, then retry."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_intern_who_is_not_active_is_not_checked_and_that_is_said() {
    let server = server().await;
    server.staff.answer(
        "warnings.history",
        Answer::fixture("intern_work__warnings_history_paused"),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ROHAN, "sections": ["standing", "daily_updates"] }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "intern": {
                "application_id": ROHAN,
                "name": "Rohan Mehta",
                "email": "rohan.mehta@example.com",
                "status": "Paused"
            },
            "standing": {
                "status": "Paused",
                "warning_level": 3,
                "warning_level_out_of": 3,
                "last_warning_at": "2026-12-08T04:30:00.000Z",
                "paused_at": "2026-12-15T04:30:00.000Z",
                "excused_until": "2026-12-31",
                "check_skipped": "The work-standards check only runs for an Active internship.",
                "policy": { "mode": "on", "inactive_days": 2, "auto_pause": false },
                "entries": [{
                    "kind": "pause",
                    "label": "Internship paused",
                    "reasons": ["Paused by the internship team"],
                    "source": "manual",
                    "issued_at": "2026-12-15T04:30:00.000Z",
                    "issued_by": "Meera Nair",
                    "status": "active"
                }]
            },
            // No daily update was written, and that is an answer.
            "daily_updates": { "daily_updates": [], "complete": true },
            "scope": { "test_mode": false },
            "truncated": false
        }),
        "paused and on leave, without a word about why"
    );
    assert_nothing_private(&reply);

    // Why, only with the notes.
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ROHAN, "sections": ["notes"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["notes"]["standing"],
        json!({
            "pause_reason": "NOTE: no work for three weeks after the final warning",
            "leave_reason": "NOTE: medical leave, papers sent to Meera",
            "entries": [{
                "label": "Internship paused",
                "issued_at": "2026-12-15T04:30:00.000Z",
                "note": "NOTE: no work for three weeks after the final warning",
                "reasons": [{
                    "label": "Paused by the internship team",
                    "detail": "NOTE: no work for three weeks after the final warning"
                }]
            }]
        })
    );
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

/// A role that may see interns and their standing, and nothing of their work.
fn interns_only() -> Value {
    let mut who = fixture("whoami_mentor");
    who["staff"]["roleName"] = json!("Intern coordinator");
    who["staff"]["mentoring"] = json!(false);
    who["staff"]["permissions"] = json!(["interns.read"]);
    who["methods"] = json!([
        "program.batches",
        "intern.list",
        "warnings.overview",
        "warnings.history",
        "worklog.list",
        "checkin.list"
    ]);
    who
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_may_not_read_interns_is_told_so_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": all_sections() }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "intern": {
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

    let who = server.call("whoami", json!({})).await.json();
    let tool = who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(tool["availability"], "unavailable");
    assert_eq!(
        tool["unavailable_sections"][0],
        json!({ "section": "standing", "reason": "This needs the interns.read permission." })
    );
    assert_eq!(
        tool["unavailable_sections"][2],
        json!({
            "section": "tasks",
            "reason": "This needs the interns.read and tasks.read permissions."
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_may_not_see_the_work_gets_the_rest_and_is_told_what_is_missing() {
    let server = server().await;
    server.staff.answer(WHOAMI, Answer::data(interns_only()));
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": all_sections() }),
        )
        .await;
    let answer = reply.json();
    let needs = |permission: &str| {
        json!({
            "available": false,
            "reason": format!("This needs the {permission} permission.")
        })
    };
    assert_eq!(answer["intern"], intern());
    assert_eq!(answer["standing"], standing());
    assert_eq!(answer["daily_updates"], daily_updates());
    assert_eq!(answer["check_ins"], check_ins());
    assert_eq!(answer["projects"], needs("projects.read"));
    assert_eq!(answer["tasks"], needs("tasks.read"));
    assert_eq!(answer["hand_ins"], needs("submissions.read"));
    // Of the notes, the reviewers' feedback sits on hand-ins, which are not this role's.
    assert_eq!(answer["notes"]["standing"], notes()["standing"]);
    assert_eq!(
        answer["notes"]["check_in_replies"],
        notes()["check_in_replies"]
    );
    assert_eq!(
        answer["notes"]["hand_in_feedback"],
        needs("submissions.read")
    );
    // Nothing was asked on behalf of a role that may not read it.
    assert_eq!(
        batches(&server),
        [[
            "warnings.history",
            "warnings.history+notes",
            "checkin.list",
            "checkin.list+notes"
        ]]
    );
    // No task and no hand-in is in the answer. (The daily updates name the task an update is
    // about, which comes with the update itself.)
    for kept_back in ["open_count", "hand_in_id", "project_id", "days_overdue"] {
        assert!(
            !reply.text.contains(kept_back),
            "{kept_back}: {}",
            reply.text
        );
    }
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
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "projects", "reason": "This needs the projects.read permission." },
                { "section": "tasks", "reason": "This needs the tasks.read permission." },
                { "section": "hand_ins", "reason": "This needs the submissions.read permission." }
            ]
        })
    );

    // A mentor has all four permissions.
    let other = self::server().await;
    other.staff.answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let answer = other
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    for name in DEFAULT_SECTIONS {
        assert_eq!(answer[name], section(name), "{name}");
    }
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
    let server = server().await;
    // The permissions are there, but the staff API's own list of what this key may call is
    // the last word.
    let mut who = fixture("whoami_mentor");
    who["methods"] = json!(["warnings.history", "task.list", "project.list"]);
    server.staff.answer(WHOAMI, Answer::data(who));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": all_sections() }),
        )
        .await
        .json();
    let not_allowed =
        json!({ "available": false, "reason": "This staff role is not allowed to read this." });
    assert_eq!(answer["standing"], standing());
    assert_eq!(answer["tasks"], tasks());
    assert_eq!(answer["projects"], projects());
    assert_eq!(answer["hand_ins"], not_allowed);
    assert_eq!(answer["check_ins"], not_allowed);
    assert_eq!(answer["notes"]["hand_in_feedback"], not_allowed);
    assert_eq!(answer["notes"]["check_in_replies"], not_allowed);
    assert_eq!(answer["notes"]["standing"], notes()["standing"]);
    assert_eq!(
        batches(&server),
        [[
            "warnings.history",
            "warnings.history+notes",
            "project.list",
            "task.list"
        ]]
    );

    // Without the read that says who the intern is, nothing at all. (On a server of its own:
    // who a key is, is remembered for half a minute.)
    let other = self::server().await;
    let mut who = fixture("whoami_mentor");
    who["methods"] = json!(["task.list", "submission.list"]);
    other.staff.answer(WHOAMI, Answer::data(who));
    let answer = other
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(answer["intern"], not_allowed);
    assert!(answer.get("tasks").is_none());
    assert!(other.staff.reads().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_answers_marked_as_test_data() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(answer["scope"], json!({ "test_mode": true }));
    assert_eq!(answer["tasks"], tasks());
    // The key decides: no argument and no param says "test mode".
    for read in server.staff.reads() {
        assert!(read["params"].get("testMode").is_none(), "{read}");
    }

    // A real intern's id is refused by the staff API for such a key, read by read. The first
    // refusal is the answer.
    let test_scope = "A Test-mode key opens test accounts and their records only. Check the id, \
        or use a regular key for real records.";
    let refused = Answer::refusal(403, "TEST_SCOPE", test_scope);
    for (method, _) in READS {
        server.staff.answer(method, refused.clone());
    }
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": all_sections() }),
        )
        .await;
    assert_eq!(reply.error(), format!("TEST_SCOPE: {test_scope}"));

    // A refusal of one part only is said in that part, and the rest is answered.
    for (method, name) in READS {
        server.staff.answer(method, Answer::fixture(name));
    }
    server.staff.answer("project.list", refused);
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(
        answer["projects"],
        json!({ "available": false, "reason": format!("TEST_SCOPE: {test_scope}") })
    );
    assert_eq!(answer["standing"], standing());
    assert_eq!(answer["hand_ins"], hand_ins());
}

// ---------------------------------------------------------------------------------------------
// When a read fails or answers something else
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_section_whose_read_failed_says_so_and_every_other_section_stands() {
    let unavailable = "The internship database is temporarily unavailable. Please retry.";
    let failed =
        json!({ "available": false, "reason": format!("SERVICE_UNAVAILABLE: {unavailable}") });
    // The read that fails, and the section that goes with it.
    let table = [
        ("project.list", "projects"),
        ("task.list", "tasks"),
        ("submission.list", "hand_ins"),
        ("checkin.list", "check_ins"),
    ];
    let whole = [
        "standing",
        "projects",
        "tasks",
        "hand_ins",
        "daily_updates",
        "check_ins",
    ];
    for (method, lost) in table {
        let server = server().await;
        server.staff.answer(
            method,
            Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable),
        );
        let reply = server
            .call(TOOL, json!({ "application_id": ASHA, "sections": whole }))
            .await;
        let answer = reply.json();
        for name in whole {
            if name == lost {
                assert_eq!(answer[name], failed, "{method}: {name}");
            } else {
                assert_eq!(answer[name], section(name), "{method}: {name}");
            }
        }
        assert_eq!(answer["intern"], intern(), "{method}");
        assert_eq!(answer["truncated"], false);
        assert_nothing_private(&reply);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_budget_for_notes_only_costs_the_notes() {
    let server = server().await;
    let limit = "This key has asked for contact details or notes 20 times in 10 minutes, which \
        is the limit. Wait a few minutes, then ask again.";
    let refused = Answer::refusal(429, "RATE_LIMITED", limit);
    // The plain read of each goes through; the read with `include` is over the budget.
    for (method, name) in [
        ("warnings.history", "intern_work__warnings_history"),
        ("submission.list", "intern_work__submission_list"),
        ("checkin.list", "intern_work__checkin_list"),
    ] {
        server
            .staff
            .answer_in_turn(method, [Answer::fixture(name), refused.clone()]);
    }
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": all_sections() }),
        )
        .await;
    let answer = reply.json();
    let over_the_budget = json!({ "available": false, "reason": format!("RATE_LIMITED: {limit}") });
    assert_eq!(
        answer["notes"],
        json!({
            "standing": over_the_budget,
            "hand_in_feedback": over_the_budget,
            "check_in_replies": over_the_budget
        })
    );
    // Everything that needs no such read is there, and as it is without notes.
    for name in [
        "standing",
        "projects",
        "tasks",
        "hand_ins",
        "daily_updates",
        "check_ins",
    ] {
        assert_eq!(answer[name], section(name), "{name}");
    }
    assert_nothing_private(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_part_of_the_notes_can_be_there_without_the_others() {
    let server = server().await;
    server.staff.answer(
        "checkin.list",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    // A reply without its rows, although they were asked for, is not "no feedback".
    server
        .staff
        .answer("submission.list", Answer::data(json!({ "total": 5 })));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["notes"] }),
        )
        .await
        .json();
    assert_eq!(answer["notes"]["standing"], notes()["standing"]);
    assert_eq!(
        answer["notes"]["check_in_replies"],
        json!({
            "available": false,
            "reason": "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
        })
    );
    assert_eq!(
        answer["notes"]["hand_in_feedback"],
        json!({ "available": false, "reason": UNREADABLE })
    );

    // Nobody wrote anything: said as such, part by part.
    let server = self::server().await;
    server.staff.answer(
        "warnings.history",
        Answer::data(json!({
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "standing": { "status": "Active", "level": 0, "pausedReason": "", "excusedReason": "" },
            "evaluation": null,
            "rows": [],
            "worklogs": []
        })),
    );
    server.staff.answer(
        "submission.list",
        Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {} } })),
    );
    server.staff.answer(
        "checkin.list",
        Answer::data(json!({ "week": "2026-W52", "current": null, "recent": [], "streak": 0 })),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["notes"] }),
        )
        .await
        .json();
    assert_eq!(
        answer["notes"],
        json!({
            "standing": { "entries": [], "nothing_on_record": true },
            "hand_in_feedback": [],
            "check_in_replies": []
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_batch_had_no_room_for_is_asked_for_again_on_its_own() {
    let server = server().await;
    // The staff API answers a batch in one piece of at most 2 MB. A read that no longer fits is
    // refused in its place, and says to ask for it alone.
    let left_out = Answer::refusal(
        413,
        "RESPONSE_TOO_LARGE",
        "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch.",
    );
    server.staff.answer_in_turn(
        "warnings.history",
        [
            left_out.clone(),
            Answer::fixture("intern_work__warnings_history"),
        ],
    );
    server.staff.answer_in_turn(
        "task.list",
        [left_out.clone(), Answer::fixture("intern_work__task_list")],
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["standing", "tasks", "hand_ins"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["standing"], standing());
    assert_eq!(answer["tasks"], tasks());
    assert_eq!(answer["hand_ins"], hand_ins());

    let seen = server.staff.seen();
    let requests: Vec<(&str, Vec<String>)> = seen
        .iter()
        .skip(1)
        .map(|request| (request.path.as_str(), reads_of(request)))
        .collect();
    assert_eq!(
        requests,
        [
            (
                "/staff/v1/batch",
                vec![
                    "warnings.history".to_owned(),
                    "task.list".to_owned(),
                    "submission.list".to_owned()
                ]
            ),
            ("/staff/v1/call", vec!["warnings.history".to_owned()]),
            ("/staff/v1/call", vec!["task.list".to_owned()])
        ]
    );

    // A read that is too large on its own as well fails its section, in the staff API's words.
    server.staff.answer("task.list", left_out);
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["standing", "tasks"] }),
        )
        .await
        .json();
    assert_eq!(answer["standing"], standing());
    assert_eq!(
        answer["tasks"],
        json!({
            "available": false,
            "reason": "RESPONSE_TOO_LARGE: The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch."
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_with_a_part_missing_fails_that_section_and_is_never_shown_as_empty() {
    let unreadable = json!({ "available": false, "reason": UNREADABLE });
    let whole = [
        "standing",
        "projects",
        "tasks",
        "hand_ins",
        "daily_updates",
        "check_ins",
    ];
    // (the read, what it answers, the sections that cannot be shown from it)
    let table: Vec<(&str, Value, Vec<&str>)> = vec![
        ("project.list", json!({ "total": 2 }), vec!["projects"]),
        ("project.list", json!({ "items": [] }), vec!["projects"]),
        ("project.list", json!([]), vec!["projects"]),
        ("task.list", json!({ "items": [] }), vec!["tasks"]),
        ("task.list", json!({ "total": 7 }), vec!["tasks"]),
        ("task.list", json!(null), vec!["tasks"]),
        (
            "submission.list",
            json!({ "items": "none", "total": 0 }),
            vec!["hand_ins"],
        ),
        ("submission.list", json!({}), vec!["hand_ins"]),
        (
            "checkin.list",
            json!({ "week": "2026-W52", "streak": 0 }),
            vec!["check_ins"],
        ),
        ("checkin.list", json!("no check-ins"), vec!["check_ins"]),
        // The intern is known, but the reply says nothing of the standing or the updates.
        (
            "warnings.history",
            json!({ "name": "Asha Verma", "email": "asha.verma@example.com" }),
            vec!["standing", "daily_updates"],
        ),
    ];
    for (method, data, lost) in table {
        let server = server().await;
        server.staff.answer(method, Answer::data(data.clone()));
        let answer = server
            .call(TOOL, json!({ "application_id": ASHA, "sections": whole }))
            .await
            .json();
        for name in whole {
            if lost.contains(&name) {
                assert_eq!(answer[name], unreadable, "{method} {data}: {name}");
            } else {
                assert_eq!(answer[name], section(name), "{method} {data}: {name}");
            }
        }
    }

    // The rows of projects came without their teams: the short form of a role that may see
    // that projects exist and nothing more, for which the staff API ignores the intern.
    let server = server().await;
    server.staff.answer(
        "project.list",
        Answer::data(json!({
            "items": [
                { "id": PORTAL, "name": "Applicant portal redesign", "status": "In progress" },
                { "id": DOCS, "name": "CANARY-not-this-interns-project", "status": "Planning" }
            ],
            "total": 2
        })),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["projects", "tasks"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["projects"],
        json!({ "available": false, "reason": "This needs the projects.read permission." })
    );
    assert_eq!(answer["tasks"], tasks());
    assert_nothing_private(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_project_that_does_not_name_the_intern_is_not_listed_as_theirs() {
    let server = server().await;
    let mut list = fixture("intern_work__project_list");
    // The staff API sent a project on which the intern is not (any more).
    list["items"][1]["team"] = json!([ROHAN]);
    server.staff.answer("project.list", Answer::data(list));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["projects"] }),
        )
        .await
        .json();
    assert_eq!(
        answer["projects"],
        json!({ "project_count": 1, "projects": [projects()["projects"][0]] })
    );

    // On no project at all is an answer, and is said as one.
    server.staff.answer(
        "project.list",
        Answer::data(json!({ "items": [], "total": 0, "counts": { "statuses": {} } })),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["projects"] }),
        )
        .await
        .json();
    assert_eq!(
        answer["projects"],
        json!({ "project_count": 0, "projects": [] })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut history = fixture("intern_work__warnings_history");
    history["standing"]["level"] = json!("one");
    history["standing"]["excusedUntil"] = json!(20261205);
    history["evaluation"]["reasons"] = json!("overdue");
    history["evaluation"]["openTasks"] = json!("five");
    history["policy"] = json!("on");
    history["rows"][0]["reasons"] = json!({ "not": "a list" });
    history["rows"][1] = json!("not an entry");
    history["worklogs"][0]["hours"] = json!("six");
    history["worklogs"][1] = json!(7);
    server
        .staff
        .answer("warnings.history", Answer::data(history));
    let mut tasks_list = fixture("intern_work__task_list");
    tasks_list["items"][0]["links"] = json!("https://CANARY-not-a-list.example.com");
    tasks_list["items"][2]["dueOn"] = json!(["2026-12-20"]);
    tasks_list["counts"] = json!("none");
    server.staff.answer("task.list", Answer::data(tasks_list));

    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["standing", "tasks", "daily_updates"] }),
        )
        .await;
    let answer = reply.json();
    let shown = &answer["standing"];
    assert_eq!(shown["status"], "Active");
    assert!(
        shown.get("warning_level").is_none() && shown.get("warning_level_out_of").is_none(),
        "no level is not level 0: {shown}"
    );
    assert!(shown.get("excused_until").is_none() && shown.get("policy").is_none());
    assert_eq!(shown["check"]["state"], "due");
    assert!(shown["check"].get("reasons").is_none() && shown["check"].get("open_tasks").is_none());
    let entries = shown["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2, "what is not an entry is not an entry");
    assert!(entries[0].get("reasons").is_none());

    // The task without a readable day is not overdue, and comes last among the open ones.
    let open = answer["tasks"]["open"].as_array().unwrap();
    assert_eq!(open.len(), 5);
    assert_eq!(open[4]["title"], "Build the login page");
    assert!(open[4].get("due_on").is_none() && open[4].get("days_overdue").is_none());
    assert_eq!(answer["tasks"]["overdue_count"], 2);
    assert_eq!(
        answer["tasks"]["statuses"],
        json!({ "available": false, "reason": UNREADABLE }),
        "counts that cannot be read are not zero"
    );
    assert!(open[3].get("links").is_none() && open[3].get("link_count").is_none());

    let updates = answer["daily_updates"]["daily_updates"].as_array().unwrap();
    assert_eq!(updates.len(), 10);
    assert_eq!(updates[0]["worked_on"], "2026-12-24");
    assert!(updates[0].get("hours").is_none());
    assert_eq!(updates[1]["worked_on"], "2026-12-22");
    assert_nothing_private(&reply);
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn more_than_was_read_is_said_and_never_passed_off_as_everything() {
    let server = server().await;
    // 140 tasks, of which the hundred with the latest due days are read.
    let template = fixture("intern_work__task_list")["items"][2].clone();
    let rows: Vec<Value> = (0..100)
        .map(|number| {
            let mut row = template.clone();
            row["id"] = json!(format!("TASK-00000000-0000-4000-8000-{number:012}"));
            row["dueOn"] = json!(format!("2026-11-{:02}", number % 28 + 1));
            row
        })
        .collect();
    server.staff.answer(
        "task.list",
        Answer::data(json!({
            "items": rows,
            "total": 140,
            "counts": { "statuses": { "Todo": 120, "Approved": 20 } }
        })),
    );
    // And twenty-one daily updates, which is as many as the read ever holds.
    let mut history = fixture("intern_work__warnings_history");
    let update = history["worklogs"][2].clone();
    history["worklogs"] = json!(
        (0..21)
            .map(|number| {
                let mut update = update.clone();
                update["day"] = json!(format!("2026-12-{:02}", 24 - number));
                update
            })
            .collect::<Vec<_>>()
    );
    server
        .staff
        .answer("warnings.history", Answer::data(history));

    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["tasks", "daily_updates"] }),
        )
        .await;
    let answer = reply.json();
    let shown = &answer["tasks"];
    assert_eq!(shown["total"], 140);
    assert_eq!(shown["open"].as_array().unwrap().len(), 15);
    assert_eq!(shown["open_count"], 100);
    assert_eq!(shown["more_open"], 85);
    assert_eq!(shown["overdue_count"], 100);
    assert_eq!(shown["complete"], false);
    assert_eq!(
        shown["note"],
        "This intern has 140 tasks, and only the 100 with the latest due days were read: open, \
         open_count and overdue_count cover those. The counts by status cover all of them. For \
         the rest use list_tasks_and_handins with this application_id."
    );
    assert_eq!(
        shown["statuses"],
        json!([{ "name": "Todo", "count": 120 }, { "name": "Approved", "count": 20 }])
    );
    // The earliest due day first.
    assert_eq!(shown["open"][0]["due_on"], "2026-11-01");

    let updates = &answer["daily_updates"];
    assert_eq!(updates["daily_updates"].as_array().unwrap().len(), 10);
    assert_eq!(updates["more_daily_updates"], 11);
    assert_eq!(updates["complete"], false);
    assert_eq!(
        updates["note"],
        "Only the newest 21 daily updates are read. There can be older ones, which the \
         dashboard shows."
    );
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes",
        reply.text.len()
    );
    assert_nothing_private(&reply);
}

/// Makes every free text of a fixture long, in a script of three bytes a character.
fn stretched(value: &mut Value, filler: &str) {
    match value {
        Value::String(text) => {
            let free_text = text.contains(' ') && !text.starts_with("20");
            if free_text {
                text.push(' ');
                text.push_str(&filler.repeat(400));
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| stretched(item, filler)),
        Value::Object(fields) => fields
            .values_mut()
            .for_each(|field| stretched(field, filler)),
        _ => {}
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_answer_with_long_texts_everywhere_is_shortened_to_fit_and_says_so() {
    let server = server().await;
    for (method, name) in READS {
        let mut data = fixture(name);
        stretched(&mut data, "विवरण ");
        // Who the intern is stays as it was.
        if method == "warnings.history" {
            data["name"] = json!("Asha Verma");
        }
        server.staff.answer(method, Answer::data(data));
    }
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": all_sections() }),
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
    // Every section is still there, with as many rows as before; ids and addresses are whole.
    assert_eq!(answer["intern"]["application_id"], ASHA);
    assert_eq!(answer["intern"]["email"], "asha.verma@example.com");
    assert_eq!(answer["tasks"]["open"].as_array().unwrap().len(), 5);
    assert_eq!(answer["tasks"]["open"][0]["task_id"], task_id(5));
    assert_eq!(answer["hand_ins"]["hand_ins"].as_array().unwrap().len(), 5);
    assert_eq!(
        answer["daily_updates"]["daily_updates"]
            .as_array()
            .unwrap()
            .len(),
        10
    );
    assert_eq!(
        answer["check_ins"]["check_ins"].as_array().unwrap().len(),
        4
    );
    assert_eq!(
        answer["notes"]["hand_in_feedback"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let summary = answer["daily_updates"]["daily_updates"][0]["summary"]
        .as_str()
        .unwrap();
    assert!(
        summary.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{summary}"
    );
    assert_nothing_leaked(&reply);

    // The four default sections of the same intern need less cutting, or none.
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    assert_nothing_private(&reply);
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

    assert_eq!(tool["title"], "One intern's work and standing");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Interns page, one intern: "));
    assert!(description.len() <= 1_024, "{}", description.len());
    for said in [
        "by application_id (find it with list_interns or search_applications)",
        "Returns the intern (name, email, status) and the sections asked for",
        "Without sections: standing",
        "Only when listed in sections: daily_updates, check_ins (with mood and blockers) and notes",
        "ask for notes only when the question needs them",
        "never shown as empty",
        "A mentor can open only their own interns",
        "interns.read",
        "tasks.read",
        "submissions.read",
        "projects.read",
    ] {
        assert!(description.contains(said), "{said}: {description}");
    }

    let schema = &tool["inputSchema"];
    assert_eq!(schema["type"], "object");
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(schema["required"], json!(["application_id"]));
    let properties = schema["properties"].as_object().unwrap();
    let mut names: Vec<&str> = properties.keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(names, ["application_id", "sections"]);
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
        without_description("application_id"),
        json!({ "type": "string" })
    );
    assert_eq!(
        without_description("sections"),
        json!({
            "type": "array",
            "items": {
                "type": "string",
                "enum": [
                    "standing",
                    "projects",
                    "tasks",
                    "hand_ins",
                    "daily_updates",
                    "check_ins",
                    "notes"
                ]
            }
        })
    );
    // What each section holds is said where the sections are chosen.
    let sections = properties["sections"]["description"].as_str().unwrap();
    for said in [
        "Left out or empty: standing, projects, tasks and hand_ins",
        "state due means a warning is due",
        "Only when listed here: daily_updates",
        "mood 1 to 5",
        "notes are private",
        "about 6 times in 10 minutes",
    ] {
        assert!(sections.contains(said), "{said}: {sections}");
    }
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let all: String = READS
        .iter()
        .map(|(_, name)| fixture(name).to_string().to_lowercase())
        .collect();
    for hidden in NEVER_IN_AN_ANSWER {
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in the fixtures, so its absence from an answer proves nothing"
        );
    }
    // What a staff member wrote is marked in every fixture that holds some.
    for name in [
        "intern_work__warnings_history",
        "intern_work__warnings_history_paused",
        "intern_work__submission_list",
        "intern_work__checkin_list",
    ] {
        assert!(
            fixture(name).to_string().contains(ONLY_WITH_NOTES),
            "{name}"
        );
    }
    for field in [
        "pausedreason",
        "excusedreason",
        "withdrawreason",
        "\"feedback\"",
        "\"reply\"",
        "revieweraccountid",
        "attachmentid",
        "accountid",
        "description",
        "githubaccount",
    ] {
        assert!(all.contains(field), "{field}");
    }
    assert!(all.contains("zoom.us/j/") && all.contains("join.slack.com/t/"));
}
