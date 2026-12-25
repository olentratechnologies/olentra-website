//! `list_assignment_submissions`.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "list_assignment_submissions";
const LIST: &str = "publicAssignment.submissions";
const ONE_PERSON: &str = "publicAssignment.forApplication";
const AI_REVIEW: &str = "publicAssignment.aiReview";
const DEFINITIONS: &str = "publicAssignment.list";

const ASHA: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";
const ROHAN: &str = "OL-1c2d3e4f-5678-4012-b456-789012345678";
const ZOYA: &str = "OL-2d3e4f50-6789-4123-8567-890123456789";
const KABIR: &str = "OL-3e4f5061-7890-4234-9678-901234567890";
const NEHA: &str = "OL-4f506172-8901-4345-a789-012345678901";
const FARHAN: &str = "OL-50617283-9012-4456-b890-123456789012";
const ISHITA: &str = "OL-61728394-0123-4567-8901-234567890123";
const DEV: &str = "OL-728394a5-1234-4678-9012-345678901234";

/// The two assignments of the fixtures.
const SITE: &str = "PA-software-engineer";
const WHY: &str = "PA-9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const SITE_TITLE: &str = "Day-1 Assignment: Build a Professional 3D Website";
const WHY_TITLE: &str = "Why this role? (briefing [link removed])";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";
const COVERS: &str = "Every hand-in in the batch, schedule and assignment of this answer, \
    whatever status, decision, search or min_ai_score was asked for.";
const NARROW_BY: &str = "Narrow the list with batch, schedule, assignment_id, status, decision or \
    search, or ask for a smaller page_size.";

/// What the staff API answers to a read with a slice: `limit` rows of `data` from `offset`, and
/// how many rows the list holds. Everything beside the rows stays as it is.
fn cut(mut data: Value, offset: usize, limit: usize) -> Answer {
    let rows = data["items"].as_array().unwrap().clone();
    let total = rows.len();
    data["items"] = rows.into_iter().skip(offset).take(limit).collect();
    Answer::sliced(data, offset as u64, limit as u64, total as u64)
}

/// The list of the fixture, cut the way a call for the first `limit` rows gets it.
fn hand_ins(limit: usize) -> Answer {
    cut(
        fixture("assignments__public_assignment_submissions"),
        0,
        limit,
    )
}

/// A server whose stand-in knows the batches, the list, one person's hand-ins, the AI's view
/// of a hand-in and the assignments.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server.staff.answer(LIST, hand_ins(25));
    server.staff.answer(
        ONE_PERSON,
        Answer::fixture("assignments__public_assignment_for_application"),
    );
    server
        .staff
        .answer(AI_REVIEW, Answer::fixture("public_assignment_ai_review"));
    server.staff.answer(
        DEFINITIONS,
        Answer::fixture("assignments__public_assignment_list"),
    );
    server
}

/// The same server, answering a list that is narrowed here: its first slice of 100.
async fn narrowing_server() -> TestServer {
    let server = server().await;
    server.staff.answer(LIST, hand_ins(100));
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field
/// this tool does not show (the brief, the checklist, the criteria, hints, who sent a copy,
/// what the reviewer wrote and scored per criterion, the applicant's college, skills, profile
/// links and resume scores, what a hand-in holds beyond what was asked for, why an email
/// failed, the AI's concerns and whom a copy is of), and the Zoom link, the Slack invite and
/// the phone number in the names, titles, answers and notes that it does show. The last ones
/// are how an answer would spell fields it must not have.
const NEVER_IN_AN_ANSWER: [&str; 21] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack",
    "98765",
    "ACC-",
    "FILE-",
    "OL-cccccccc",
    "meet.google",
    "linkedin",
    "9.9",
    "\"brief\"",
    "\"checklist\"",
    "\"criteria\"",
    "\"hint\"",
    "\"scores\"",
    "\"notes\"",
    "\"concerns\"",
    "\"college\"",
    "\"skills\"",
    "copy_of",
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

fn scope(batch: &str, was_default: bool) -> Value {
    json!({
        "batch": batch,
        "batch_was_default": was_default,
        "batch_basis": "application batch",
        "schedule": "all",
        "test_mode": false
    })
}

fn copy_id(number: usize) -> String {
    format!("PAS-bbbbbbbb-{number:04}-4{number:03}-8{number:03}-{number:012}")
}

/// The written answer of the fixture as an answer shows it: without the phone number and the
/// invite link.
const WRITTEN: &str = "I want to learn how production systems are run. Reach my club lead on \
    [phone removed] or join [link removed] to see what we build. I maintain two small tools used \
    by my college club, and I would like feedback from people who ship software every day.";

/// The start of a text as a list shows it.
fn excerpt(text: &str) -> String {
    let start: String = text.chars().take(160).collect();
    format!("{}… [cut]", start.trim_end())
}

/// The eight hand-ins of the fixture as a list shows them, newest first.
fn rows() -> Value {
    json!([
        {
            // The email with the assignment failed, so it was never opened.
            "assignment_copy_id": copy_id(8),
            "assignment_id": SITE,
            "title": SITE_TITLE,
            "application_id": KABIR,
            "name": "Kabir Das",
            "email": "kabir.das@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 2",
            "schedule": "full_time",
            "application_status": "Applied",
            "status": "Not opened",
            "sent_at": "2026-12-24T05:00:00.000Z",
            "due_at": "2026-12-25T05:00:00.000Z",
            "email_status": "failed"
        },
        {
            // An assignment whose clock the applicant starts.
            "assignment_copy_id": copy_id(7),
            "assignment_id": WHY,
            "title": WHY_TITLE,
            "application_id": ZOYA,
            "name": "Zoya Khan",
            "email": "zoya.khan@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "batch": "Batch 2",
            "schedule": "full_time",
            "application_status": "Applied",
            "status": "Started",
            "sent_at": "2026-12-23T06:00:00.000Z",
            "due_at": "2026-12-25T16:00:00.000Z",
            "start_by_at": "2026-12-26T06:00:00.000Z",
            "email_status": "sent"
        },
        {
            // Handed in late and not reviewed yet. A link is shown by its site: the signed
            // link by its site alone, the recording at a meeting service not at all.
            "assignment_copy_id": copy_id(6),
            "assignment_id": SITE,
            "title": SITE_TITLE,
            "application_id": ROHAN,
            "name": "Rohan Mehta (WhatsApp [phone removed])",
            "email": "rohan.mehta@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 2",
            "schedule": "part_time",
            "application_status": "Under Review",
            "status": "Submitted late",
            "sent_at": "2026-12-22T05:00:00.000Z",
            "due_at": "2026-12-23T05:00:00.000Z",
            "email_status": "sent",
            "handed_in": {
                "submitted_at": "2026-12-23T07:30:00.000Z",
                "late": true,
                "items": [
                    { "item": "GitHub repository", "kind": "github", "site": "github.com" },
                    { "item": "Live deployment", "kind": "website", "site": "rohan-3d.example.org" },
                    { "item": "Video walkthrough", "kind": "video", "site": "[link removed]" }
                ]
            },
            "ai_review": {
                "status": "done",
                "score": 5.4,
                "score_out_of": 10,
                "readiness": "Needs more practice"
            }
        },
        {
            // A written answer: its start. The AI could not judge it.
            "assignment_copy_id": copy_id(5),
            "assignment_id": WHY,
            "title": WHY_TITLE,
            "application_id": FARHAN,
            "name": "Farhan Ali",
            "email": "farhan.ali@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "batch": "Batch 2",
            "schedule": "part_time",
            "application_status": "Shortlisted",
            "status": "Submitted",
            "sent_at": "2026-12-21T05:30:00.000Z",
            "due_at": "2026-12-21T18:05:00.000Z",
            "start_by_at": "2026-12-24T05:30:00.000Z",
            "email_status": "sent",
            "handed_in": {
                "submitted_at": "2026-12-21T10:00:00.000Z",
                "late": false,
                "items": [{ "item": "Written answer", "kind": "text", "excerpt": excerpt(WRITTEN) }]
            },
            "ai_review": { "status": "manual", "readiness": "Needs manual review" }
        },
        {
            // Reviewed: the reviewer's points with what they are out of, and the AI's score
            // with what it is out of.
            "assignment_copy_id": copy_id(4),
            "assignment_id": SITE,
            "title": SITE_TITLE,
            "application_id": ASHA,
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 2",
            "schedule": "full_time",
            "application_status": "Selected",
            "status": "Reviewed",
            "sent_at": "2026-12-20T05:00:00.000Z",
            "due_at": "2026-12-21T05:00:00.000Z",
            "email_status": "sent",
            "handed_in": {
                "submitted_at": "2026-12-20T22:15:00.000Z",
                "late": false,
                "items": [
                    { "item": "GitHub repository", "kind": "github", "site": "github.com" },
                    { "item": "Live deployment", "kind": "website", "site": "landing-3d.example.com" },
                    { "item": "Video walkthrough", "kind": "video", "site": "youtube.com" }
                ]
            },
            "review": {
                "decision": "Qualified",
                "score": 24,
                "score_out_of": 30,
                "reviewer": "Kabir Sethi"
            },
            "ai_review": {
                "status": "done",
                "score": 7.2,
                "score_out_of": 10,
                "readiness": "Ready with mentoring"
            }
        },
        {
            // Reviewed without a hand-in.
            "assignment_copy_id": copy_id(3),
            "assignment_id": SITE,
            "title": SITE_TITLE,
            "application_id": NEHA,
            "name": "Neha Sharma",
            "email": "neha.sharma@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 2",
            "schedule": "full_time",
            "application_status": "Rejected",
            "status": "Reviewed",
            "sent_at": "2026-12-19T05:00:00.000Z",
            "due_at": "2026-12-20T05:00:00.000Z",
            "email_status": "sent",
            "review": {
                "decision": "Not qualified",
                "score": 6,
                "score_out_of": 30,
                "reviewer": "Kabir Sethi"
            }
        },
        {
            // Qualified in bulk: a decision without a scorecard, so no points and nothing
            // they would be out of. The video was optional and not handed in.
            "assignment_copy_id": copy_id(2),
            "assignment_id": SITE,
            "title": SITE_TITLE,
            "application_id": ISHITA,
            "name": "Ishita Bose",
            "email": "ishita.bose@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 2",
            "schedule": "full_time",
            "application_status": "Shortlisted",
            "status": "Reviewed",
            "sent_at": "2026-12-18T05:00:00.000Z",
            "due_at": "2026-12-19T05:00:00.000Z",
            "email_status": "sent",
            "handed_in": {
                "submitted_at": "2026-12-18T20:00:00.000Z",
                "late": false,
                "items": [
                    { "item": "GitHub repository", "kind": "github", "site": "github.com" },
                    { "item": "Live deployment", "kind": "website", "site": "studio-3d.example.org" }
                ]
            },
            "review": { "decision": "Qualified", "in_bulk": true, "reviewer": "Meera Nair" },
            "ai_review": {
                "status": "done",
                "score": 8.9,
                "score_out_of": 10,
                "readiness": "Enterprise-ready"
            }
        },
        {
            "assignment_copy_id": copy_id(1),
            "assignment_id": SITE,
            "title": SITE_TITLE,
            "application_id": DEV,
            "name": "Dev Patel",
            "email": "dev.patel@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 2",
            "schedule": "full_time",
            "application_status": "Applied",
            "status": "Missed",
            "sent_at": "2026-12-10T05:00:00.000Z",
            "due_at": "2026-12-12T05:00:00.000Z",
            "email_status": "sent"
        }
    ])
}

/// The counts of the fixture, which cover the whole scope whatever was asked for.
fn counts() -> Value {
    json!({
        "covers": COVERS,
        "sent": 8,
        "statuses": [
            { "name": "Reviewed", "count": 3 },
            { "name": "Missed", "count": 1 },
            { "name": "Not opened", "count": 1 },
            { "name": "Started", "count": 1 },
            { "name": "Submitted", "count": 1 },
            { "name": "Submitted late", "count": 1 }
        ],
        "decisions": [
            { "name": "Qualified", "count": 2 },
            { "name": "Not qualified", "count": 1 }
        ]
    })
}

/// The three assignments of the fixture as admins are shown them.
fn assignments() -> Value {
    json!([
        {
            "assignment_id": SITE,
            "title": SITE_TITLE,
            "archived": false,
            "sent_automatically": true,
            "roles": [{ "role_id": "software-engineer", "role": "Software Engineer Intern" }],
            "time_limit_hours": 24,
            "clock_starts": "when the email is sent",
            "accepts_late": true,
            "allows_changes": true,
            "asks_for": [
                { "item": "GitHub repository", "kind": "github", "required": true },
                { "item": "Live deployment", "kind": "website", "required": true },
                { "item": "Video walkthrough", "kind": "video", "required": false }
            ],
            "scoring_criteria": 6,
            "reviewer_score_out_of": 30,
            "version": 4,
            "updated_at": "2026-12-10T06:00:00.000Z",
            "updated_by": "Meera Nair",
            "sent": 131,
            "handed_in": 64
        },
        {
            "assignment_id": WHY,
            "title": WHY_TITLE,
            "archived": false,
            "sent_automatically": false,
            "roles": [
                { "role_id": "software-engineer", "role": "Software Engineer Intern" },
                { "role_id": "product-design", "role": "Product Design Intern" }
            ],
            "time_limit_hours": 12,
            "clock_starts": "when they press Start",
            "start_within_days": 3,
            "accepts_late": true,
            "allows_changes": false,
            "asks_for": [{ "item": "Written answer", "kind": "text", "required": true }],
            "scoring_criteria": 1,
            "reviewer_score_out_of": 5,
            "version": 1,
            "updated_at": "2026-12-15T09:30:00.000Z",
            "updated_by": "Kabir Sethi (desk [phone removed])",
            "sent": 12,
            "handed_in": 5
        },
        {
            // Archived, and for a role that is no longer among the roles: named by its id.
            "assignment_id": "PA-0f1e2d3c-4b5a-4968-8776-655443322110",
            "title": "Old design task, chat [link removed]",
            "archived": true,
            "sent_automatically": false,
            "roles": [{ "role_id": "retired-role" }],
            "time_limit_hours": 48,
            "clock_starts": "when the email is sent",
            "accepts_late": false,
            "allows_changes": true,
            "asks_for": [{ "item": "Design deck", "kind": "link", "required": true }],
            "scoring_criteria": 2,
            "reviewer_score_out_of": 10,
            "version": 2,
            "updated_at": "2026-09-01T06:00:00.000Z",
            "updated_by": "Meera Nair",
            "sent": 0,
            "handed_in": 0
        }
    ])
}

/// The application ids of the rows of an answer, in their order.
fn people(answer: &Value) -> Vec<&str> {
    answer["hand_ins"]
        .as_array()
        .unwrap_or_else(|| panic!("no rows: {answer}"))
        .iter()
        .map(|row| row["application_id"].as_str().unwrap())
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_lists_the_newest_hand_ins_of_the_current_batch_and_says_so() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "hand_ins": rows(),
            "page": { "page": 1, "page_size": 25, "total": 8, "has_more": false },
            "counts": counts(),
            "filters": { "sort_by": "sent_at", "sort_dir": "desc", "links": "site only" },
            "scope": scope("Batch 2", true),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, which batch is current, then the one page of the list, cut by the staff
    // API.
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
                "method": LIST,
                "params": { "batch": "Batch 2" },
                "slice": { "offset": 0, "limit": 25 }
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
    assert_eq!(older.json()["hand_ins"], rows());
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_staff_api_can_filter_and_cut_is_left_to_it() {
    let server = server().await;
    // The third page of two rows of one assignment, in one batch and schedule.
    server.staff.answer(
        LIST,
        cut(fixture("assignments__public_assignment_submissions"), 4, 2),
    );
    let reply = server
        .call(
            TOOL,
            json!({
                "assignment_id": format!(" {SITE} "),
                "batch": " Batch 1 ",
                "schedule": "part_time",
                "page": 3,
                "page_size": 2
            }),
        )
        .await;
    let answer = reply.json();

    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": LIST,
            "params": { "assignmentId": SITE, "batch": "Batch 1", "schedule": "part_time" },
            "slice": { "offset": 4, "limit": 2 }
        })],
        "one read, and with a batch named nobody had to ask which one is current"
    );
    assert_eq!(people(&answer), [ASHA, NEHA]);
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 2, "total": 8, "has_more": true })
    );
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 1",
            "batch_was_default": false,
            "batch_basis": "application batch",
            "schedule": "part_time",
            "test_mode": false
        })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "assignment_id": SITE,
            "sort_by": "sent_at",
            "sort_dir": "desc",
            "links": "site only"
        })
    );
    // Saying the order the staff API has anyway is no reason to read more.
    server.staff.forget();
    server.staff.answer(LIST, hand_ins(25));
    let same = server
        .call(
            TOOL,
            json!({ "batch": "all", "sort_by": "sent_at", "sort_dir": "desc" }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": LIST, "slice": { "offset": 0, "limit": 25 } })]
    );
    assert_eq!(same["hand_ins"], rows());
    assert!(same["filters"].get("hand_ins_checked").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn links_are_shown_whole_only_when_asked_and_only_after_the_link_check() {
    let server = server().await;
    let answer = server
        .call(TOOL, json!({ "batch": "all", "include_links": true }))
        .await;
    let listed = answer.json();
    assert_eq!(listed["filters"]["links"], "whole");
    let items = |person: &str| {
        listed["hand_ins"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["application_id"] == person)
            .unwrap()["handed_in"]["items"]
            .clone()
    };
    assert_eq!(
        items(ASHA),
        json!([
            {
                "item": "GitHub repository",
                "kind": "github",
                "value": "https://github.com/asha-verma-example/landing-3d"
            },
            { "item": "Live deployment", "kind": "website", "value": "https://landing-3d.example.com" },
            {
                "item": "Video walkthrough",
                "kind": "video",
                "value": "https://www.youtube.com/watch?v=exampleVideo1"
            }
        ])
    );
    // A link with a secret in it is removed and its site is still named; a recording at a
    // meeting service is removed without a word about where it was.
    assert_eq!(
        items(ROHAN),
        json!([
            {
                "item": "GitHub repository",
                "kind": "github",
                "value": "https://github.com/rohan-mehta-example/3d-site"
            },
            {
                "item": "Live deployment",
                "kind": "website",
                "value": "[link removed: rohan-3d.example.org]"
            },
            { "item": "Video walkthrough", "kind": "video", "value": "[link removed]" }
        ])
    );
    // A written answer is no link: a list still shows its start.
    assert_eq!(
        items(FARHAN),
        json!([{ "item": "Written answer", "kind": "text", "excerpt": excerpt(WRITTEN) }])
    );
    assert_nothing_leaked(&answer);

    // Said out loud, "no links" is the same as saying nothing.
    let sites = server
        .call(TOOL, json!({ "batch": "all", "include_links": false }))
        .await
        .json();
    assert_eq!(sites["hand_ins"], rows());
    assert_eq!(sites["filters"]["links"], "site only");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_staff_api_cannot_filter_is_narrowed_and_sorted_here() {
    let server = narrowing_server().await;
    let cases: Vec<(Value, Vec<&str>)> = vec![
        // The portal's own statuses.
        (json!({ "status": "Not opened" }), vec![KABIR]),
        (json!({ "status": "Started" }), vec![ZOYA]),
        (json!({ "status": "Submitted" }), vec![FARHAN]),
        (json!({ "status": "Submitted late" }), vec![ROHAN]),
        (json!({ "status": "Missed" }), vec![DEV]),
        (json!({ "status": "Reviewed" }), vec![ASHA, NEHA, ISHITA]),
        (json!({ "status": "Opened" }), vec![]),
        // The groups. Handed in is about the hand-in: Neha was reviewed without one.
        (json!({ "status": "awaiting_hand_in" }), vec![KABIR, ZOYA]),
        (json!({ "status": "to_review" }), vec![ROHAN, FARHAN]),
        (
            json!({ "status": "handed_in" }),
            vec![ROHAN, FARHAN, ASHA, ISHITA],
        ),
        (json!({ "decision": "Qualified" }), vec![ASHA, ISHITA]),
        (json!({ "decision": "Not qualified" }), vec![NEHA]),
        (json!({ "decision": "On hold" }), vec![]),
        // In the name, the email, the role and the title, in any case.
        (json!({ "search": "  MEHTA " }), vec![ROHAN]),
        (json!({ "search": "farhan.ali@" }), vec![FARHAN]),
        (json!({ "search": "product design" }), vec![ZOYA, FARHAN]),
        (json!({ "search": "why this role" }), vec![ZOYA, FARHAN]),
        (json!({ "search": "nobody" }), vec![]),
        // What is not shown is not searched: not the applicant's skills, not what the
        // reviewer wrote. (Both are in every row of the reply.)
        (json!({ "search": "skill" }), vec![]),
        (json!({ "search": "review-notes" }), vec![]),
        // Only hand-ins the AI scored count for a least score.
        (json!({ "min_ai_score": 7 }), vec![ASHA, ISHITA]),
        (json!({ "min_ai_score": 0 }), vec![ROHAN, ASHA, ISHITA]),
        (json!({ "min_ai_score": 9 }), vec![]),
        // Together they all have to fit.
        (
            json!({ "status": "handed_in", "decision": "Qualified", "min_ai_score": 8 }),
            vec![ISHITA],
        ),
        (
            json!({ "status": "Reviewed", "search": "sharma" }),
            vec![NEHA],
        ),
        // Another order. Whoever lacks the value sorted by comes last, newest first.
        (
            json!({ "sort_by": "sent_at", "sort_dir": "asc" }),
            vec![DEV, ISHITA, NEHA, ASHA, FARHAN, ROHAN, ZOYA, KABIR],
        ),
        (
            json!({ "sort_by": "name" }),
            vec![ASHA, DEV, FARHAN, ISHITA, KABIR, NEHA, ROHAN, ZOYA],
        ),
        (
            json!({ "sort_by": "name", "sort_dir": "desc" }),
            vec![ZOYA, ROHAN, NEHA, KABIR, ISHITA, FARHAN, DEV, ASHA],
        ),
        (
            json!({ "sort_by": "ai_score" }),
            vec![ISHITA, ASHA, ROHAN, KABIR, ZOYA, FARHAN, NEHA, DEV],
        ),
        (
            json!({ "sort_by": "ai_score", "sort_dir": "asc" }),
            vec![ROHAN, ASHA, ISHITA, KABIR, ZOYA, FARHAN, NEHA, DEV],
        ),
        // 24 of 30 before 6 of 30; a decision in bulk has no points to compare.
        (
            json!({ "sort_by": "reviewer_score" }),
            vec![ASHA, NEHA, KABIR, ZOYA, ROHAN, FARHAN, ISHITA, DEV],
        ),
        (
            json!({ "sort_by": "submitted_at" }),
            vec![ROHAN, FARHAN, ASHA, ISHITA, KABIR, ZOYA, NEHA, DEV],
        ),
        (
            json!({ "sort_by": "submitted_at", "sort_dir": "asc", "status": "handed_in" }),
            vec![ISHITA, ASHA, FARHAN, ROHAN],
        ),
    ];
    for (mut arguments, expected) in cases {
        arguments["batch"] = json!("all");
        server.staff.forget();
        let reply = server.call(TOOL, arguments.clone()).await;
        let answer = reply.json();
        assert_eq!(people(&answer), expected, "{arguments}");
        // The list is read from its start, as many rows as one slice holds, with nothing of
        // this in its params: the staff API has no such filter.
        assert_eq!(
            server.staff.reads(),
            [json!({ "method": LIST, "slice": { "offset": 0, "limit": 100 } })],
            "{arguments}"
        );
        assert_eq!(
            answer["page"],
            json!({ "page": 1, "page_size": 25, "total": expected.len(), "has_more": false }),
            "{arguments}"
        );
        assert_eq!(answer["filters"]["hand_ins_checked"], 8, "{arguments}");
        assert_eq!(answer["filters"]["complete"], true, "{arguments}");
        assert!(answer["filters"].get("note").is_none(), "{arguments}");
        // The counts are the staff API's, of the whole scope, whatever was asked for.
        assert_eq!(answer["counts"], counts(), "{arguments}");
        assert_nothing_leaked(&reply);
    }

    // The rows are the same rows as when browsing, and what was asked is said back.
    let answer = server
        .call(
            TOOL,
            json!({
                "batch": "all",
                "status": "to_review",
                "search": " Mehta ",
                "min_ai_score": 5,
                "sort_by": "ai_score"
            }),
        )
        .await
        .json();
    assert_eq!(answer["hand_ins"], json!([rows()[2]]));
    assert_eq!(
        answer["filters"],
        json!({
            "status": "to_review",
            "search": "Mehta",
            "min_ai_score": 5,
            "sort_by": "ai_score",
            "sort_dir": "desc",
            "links": "site only",
            "hand_ins_checked": 8,
            "complete": true
        })
    );
    let answer = server
        .call(
            TOOL,
            json!({ "batch": "all", "decision": "Not qualified", "sort_by": "name" }),
        )
        .await
        .json();
    assert_eq!(
        answer["filters"],
        json!({
            "decision": "Not qualified",
            "sort_by": "name",
            "sort_dir": "asc",
            "links": "site only",
            "hand_ins_checked": 8,
            "complete": true
        })
    );

    // The page asked for is cut here.
    let answer = server
        .call(
            TOOL,
            json!({ "batch": "all", "status": "handed_in", "page": 2, "page_size": 3 }),
        )
        .await
        .json();
    assert_eq!(people(&answer), [ISHITA]);
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 3, "total": 4, "has_more": false })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_value_outside_a_list_is_refused_by_its_schema() {
    let server = server().await;
    for (argument, value) in [
        ("status", json!("submitted")),
        ("status", json!("Handed in")),
        ("status", json!("all")),
        ("status", json!("waiting")),
        ("decision", json!("qualified")),
        ("decision", json!("unreviewed")),
        ("schedule", json!("Full-time")),
        ("sort_by", json!("sentAt")),
        ("sort_by", json!("resume_ai_score")),
        ("sort_dir", json!("down")),
        ("sections", json!(["hand_ins", "brief"])),
        ("sections", json!("assignments")),
    ] {
        let reply = server.call(TOOL, json!({ argument: value.clone() })).await;
        assert!(
            reply.error().starts_with("INVALID_REQUEST: ")
                && (reply.text.contains("unknown variant") || reply.text.contains("invalid type")),
            "{argument}={value}: {}",
            reply.text
        );
    }
    assert!(server.staff.seen().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let assignment_id = "INVALID_REQUEST: assignment_id must be an assignment id: \"PA-\" \
        followed by letters, digits and dashes. It is the assignment_id in every row of this \
        tool, and admins get all of them with sections [\"assignments\"].";
    let cases: Vec<(Value, &str)> = vec![
        (
            json!({ "page_size": 41 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 40.",
        ),
        (
            json!({ "page_size": 0 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 40.",
        ),
        (
            json!({ "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "min_ai_score": 11 }),
            "INVALID_REQUEST: min_ai_score must be a whole number from 0 to 10.",
        ),
        (
            json!({ "search": "x".repeat(121) }),
            "INVALID_REQUEST: search can be at most 120 characters long; this one has 121. Use \
             a shorter text, for example one name or one word.",
        ),
        (
            json!({ "search": "asha\tverma" }),
            "INVALID_REQUEST: search must be plain text on one line, without tabs, line breaks \
             or other control characters.",
        ),
        (
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "assignment_id": "Build a 3D landing page" }),
            assignment_id,
        ),
        (json!({ "assignment_id": "PA-" }), assignment_id),
        (json!({ "assignment_id": ASHA }), assignment_id),
        (
            // One person's copy of an assignment is not the assignment.
            json!({ "assignment_id": copy_id(4) }),
            "INVALID_REQUEST: assignment_id must be an assignment id, which starts with \
             \"PA-\". This looks like an assignment copy id, which is one person's copy of an \
             assignment. It is the assignment_id in every row of this tool, and admins get all \
             of them with sections [\"assignments\"].",
        ),
        (
            json!({ "application_id": "asha.verma@example.com" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools.",
        ),
        (
            json!({ "application_id": copy_id(4) }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an assignment copy id, which is one person's copy of an \
             assignment: the person's application_id stands beside it in the same row.",
        ),
        (
            json!({ "application_id": "PRJ-11111111-2222-4333-8444-000000000001" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like a project id: pass it as project_id.",
        ),
        (
            // One person's hand-ins are all of them: nothing narrows them, and nothing that
            // would is quietly ignored.
            json!({ "application_id": ASHA, "status": "Reviewed" }),
            "INVALID_REQUEST: application_id returns that one person's hand-ins, all of them, \
             so it cannot be used together with status. Leave those out, or leave \
             application_id out to list hand-ins.",
        ),
        (
            json!({
                "application_id": ASHA,
                "assignment_id": SITE,
                "decision": "Qualified",
                "search": "asha",
                "min_ai_score": 5,
                "sort_by": "name",
                "sort_dir": "asc",
                "page": 1,
                "batch": "all",
                "schedule": "full_time",
                "sections": ["hand_ins", "assignments"]
            }),
            "INVALID_REQUEST: application_id returns that one person's hand-ins, all of them, \
             so it cannot be used together with assignment_id, decision, search, min_ai_score, \
             sort_by, sort_dir, batch, schedule, the assignments section. Leave those out, or \
             leave application_id out to list hand-ins.",
        ),
        (
            // What narrows or shapes the rows says nothing about the assignments.
            json!({ "sections": ["assignments"], "status": "Reviewed", "page_size": 10, "include_links": true }),
            "INVALID_REQUEST: These arguments belong to the hand_ins section, which was not \
             asked for: status, include_links. Add \"hand_ins\" to sections, or leave them \
             out.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not have cannot be asked of it.
    for (arguments, problem) in [
        (
            json!({ "email": "asha.verma@example.com" }),
            "unknown field `email`",
        ),
        (
            json!({ "assignment_copy_id": copy_id(4) }),
            "unknown field `assignment_copy_id`",
        ),
        (
            json!({ "role_id": "software-engineer" }),
            "unknown field `role_id`",
        ),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "include_links": "yes" }), "invalid type"),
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
    let server = narrowing_server().await;
    let answer = server.call(TOOL, json!({ "search": "asha" })).await.json();
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": LIST, "slice": { "offset": 0, "limit": 100 } })],
        "no batch is sent, and nobody had to ask which one is current"
    );
    assert_eq!(answer["scope"], scope("all", false));
    assert_eq!(people(&answer), [ASHA]);

    // With a batch named, only that batch is searched. An assignment_id is not a search: it
    // picks an assignment, and the current batch stays.
    for (arguments, batch) in [
        (json!({ "search": "asha", "batch": "Batch 1" }), "Batch 1"),
        (
            json!({ "assignment_id": SITE, "status": "Reviewed" }),
            "Batch 2",
        ),
        (json!({ "status": "Reviewed" }), "Batch 2"),
    ] {
        server.staff.forget();
        let answer = server.call(TOOL, arguments.clone()).await.json();
        assert_eq!(server.staff.params_of(LIST)["batch"], batch, "{arguments}");
        assert_eq!(answer["scope"]["batch"], batch, "{arguments}");
    }
    for all in ["all", "All"] {
        server.staff.forget();
        let answer = server
            .call(TOOL, json!({ "status": "Reviewed", "batch": all }))
            .await
            .json();
        assert!(server.staff.params_of(LIST).get("batch").is_none());
        assert_eq!(answer["scope"], scope("all", false));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    let nothing = json!({ "total": 0, "counts": {}, "decisions": {}, "items": [] });
    let hint = "Nothing matched in Batch 2, the current batch, which was used because no batch \
        was given. To look elsewhere, pass batch with one of the names in other_batches, or \
        batch \"all\" for every batch.";
    let others = json!([
        { "name": "Batch 1", "applicants": 240, "interns": 12 },
        { "name": "Winter cohort", "applicants": 0, "interns": 4 }
    ]);

    // Nobody in the current batch was sent an assignment.
    server
        .staff
        .answer(LIST, Answer::sliced(nothing.clone(), 0, 25, 0));
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["hand_ins"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(
        answer["counts"],
        json!({ "covers": COVERS, "sent": 0, "statuses": [], "decisions": [] })
    );
    assert_eq!(answer["scope"]["other_batches"], others);
    assert_eq!(answer["scope"]["batch_hint"], hint);
    assert!(answer["filters"].get("note").is_none());

    // With an assignment named, the id itself may be the reason.
    let answer = server
        .call(TOOL, json!({ "assignment_id": WHY }))
        .await
        .json();
    assert_eq!(answer["scope"]["batch_hint"], hint);
    assert_eq!(
        answer["filters"]["note"],
        "Nobody in this scope was sent this assignment. Check the assignment_id, or look in \
         another batch."
    );
    // Every batch was asked for: there is nowhere else to look.
    let everywhere = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(everywhere["hand_ins"], json!([]));
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());

    // Hand-ins there are, and none of them fits what was asked for: the same pointer, and
    // counts that say what there is.
    server.staff.answer(LIST, hand_ins(100));
    let answer = server
        .call(TOOL, json!({ "status": "Opened" }))
        .await
        .json();
    assert_eq!(answer["hand_ins"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(answer["counts"], counts());
    assert_eq!(answer["scope"]["batch_hint"], hint);
    assert!(answer["filters"].get("note").is_none());
}

// ---------------------------------------------------------------------------------------------
// The assignments themselves
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_admin_gets_the_assignments_beside_the_hand_ins_in_one_batch() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "sections": ["assignments", "hand_ins"], "batch": "Batch 1", "schedule": "full_time" }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["assignments"], assignments());
    assert_eq!(answer["hand_ins"], rows());
    assert_eq!(answer["counts"], counts());
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 8, "has_more": false })
    );
    assert!(answer.get("more_assignments").is_none());
    // The brief, the checklist, the text of the criteria, the hints, the reminder settings
    // and the sample video are in the reply and in no answer.
    assert_nothing_leaked(&reply);

    // One request for both, each in the batch and schedule asked for.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2, "whoami and one batch");
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({
                "method": LIST,
                "params": { "batch": "Batch 1", "schedule": "full_time" },
                "slice": { "offset": 0, "limit": 25 }
            }),
            json!({
                "method": DEFINITIONS,
                "params": { "batch": "Batch 1", "schedule": "full_time" }
            }),
        ]
    );

    // The assignments alone: one read, no hand-ins and no counts of them. They are then the
    // answer's list, with its page.
    server.staff.forget();
    let reply = server
        .call(TOOL, json!({ "sections": ["assignments"], "batch": "all" }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "assignments": assignments(),
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "scope": scope("all", false),
            "truncated": false
        })
    );
    assert_eq!(server.staff.reads(), [json!({ "method": DEFINITIONS })]);
    assert_nothing_leaked(&reply);

    // More assignments than the portal keeps today. The read sends all of them at once, so on
    // their own they are paged here; beside the hand-ins twenty are shown and the rest counted.
    let mut many = fixture("assignments__public_assignment_list");
    let template = many["items"][0].clone();
    many["items"] = (0..23)
        .map(|number| {
            let mut row = template.clone();
            row["id"] = json!(format!("PA-00000000-0000-4000-8000-{number:012}"));
            row
        })
        .collect();
    server.staff.answer(DEFINITIONS, Answer::data(many));
    let answer = server
        .call(
            TOOL,
            json!({ "sections": ["assignments"], "batch": "all", "page": 3, "page_size": 10 }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 10, "total": 23, "has_more": false })
    );
    let listed: Vec<&str> = answer["assignments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["assignment_id"].as_str().unwrap())
        .collect();
    assert_eq!(
        listed,
        [
            "PA-00000000-0000-4000-8000-000000000020",
            "PA-00000000-0000-4000-8000-000000000021",
            "PA-00000000-0000-4000-8000-000000000022"
        ]
    );
    assert!(answer.get("more_assignments").is_none());
    let answer = server
        .call(
            TOOL,
            json!({ "sections": ["hand_ins", "assignments"], "batch": "all", "page_size": 2 }),
        )
        .await
        .json();
    assert_eq!(answer["assignments"].as_array().unwrap().len(), 20);
    assert_eq!(answer["more_assignments"], 3);
    assert_eq!(
        answer["hand_ins"].as_array().unwrap().len(),
        2,
        "the page is the hand-ins'"
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 2, "total": 8, "has_more": true })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reviewer_gets_the_hand_ins_and_is_told_that_the_assignments_are_an_admins() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let reply = server
        .call(
            TOOL,
            json!({ "sections": ["hand_ins", "assignments"], "batch": "all" }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["assignments"],
        json!({ "available": false, "reason": "This needs the admin role." })
    );
    assert_eq!(answer["hand_ins"], rows());
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": LIST, "slice": { "offset": 0, "limit": 25 } })],
        "the assignments were not asked for on a reviewer's behalf"
    );
    assert_nothing_leaked(&reply);

    // The assignments alone: nothing is read at all, not even the batches.
    server.staff.forget();
    let reply = server
        .call(TOOL, json!({ "sections": ["assignments"] }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "assignments": { "available": false, "reason": "This needs the admin role." },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert!(server.staff.reads().is_empty());

    // One person's hand-ins are a reviewer's to see.
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(answer["hand_ins"].as_array().unwrap().len(), 4);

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
            "tool": "list_assignment_submissions",
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "assignments", "reason": "This needs the admin role." }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_without_the_permission_is_told_so_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let needs = json!({
        "available": false,
        "reason": "This needs the applications.read permission."
    });
    for arguments in [
        json!({}),
        json!({ "search": "asha", "status": "to_review" }),
        json!({ "application_id": ASHA }),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.json(),
            json!({ "hand_ins": needs, "scope": { "test_mode": false }, "truncated": false }),
            "{arguments}"
        );
    }
    let both = server
        .call(TOOL, json!({ "sections": ["hand_ins", "assignments"] }))
        .await
        .json();
    assert_eq!(both["hand_ins"], needs);
    assert_eq!(
        both["assignments"],
        json!({ "available": false, "reason": "This needs the admin role." })
    );
    // Who the key is, and nothing else: asked once, and checked again for every later call
    // that answered from what it remembered.
    assert!(server.staff.reads().is_empty());
    for request in server.staff.seen() {
        assert_eq!(
            (request.verb.as_str(), request.path.as_str()),
            ("GET", "/staff/v1/whoami")
        );
    }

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
            "tool": "list_assignment_submissions",
            "availability": "unavailable",
            "unavailable_sections": [
                { "section": "hand_ins", "reason": "This needs the applications.read permission." },
                { "section": "assignments", "reason": "This needs the admin role." }
            ]
        })
    );
}

// ---------------------------------------------------------------------------------------------
// One person
// ---------------------------------------------------------------------------------------------

/// Asha's four hand-ins in full. Only the reviewed one has an AI summary to read.
fn asha() -> Value {
    json!({
        "applicant": {
            "application_id": ASHA,
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 2",
            "schedule": "full_time",
            "application_status": "Selected"
        },
        "hand_ins": [
            {
                "assignment_copy_id": "PAS-aaaaaaaa-0004-4004-8004-000000000004",
                "assignment_id": WHY,
                "title": "Second-chance task",
                "status": "Not opened",
                "sent_at": "2026-12-03T13:00:00.000Z",
                "start_by_at": "2026-12-06T13:00:00.000Z",
                "email_delivery": { "status": "failed", "at": "2026-12-03T13:00:04.000Z" }
            },
            {
                "assignment_copy_id": "PAS-aaaaaaaa-0003-4003-8003-000000000003",
                "assignment_id": SITE,
                "title": "Build a 3D landing page",
                "status": "Reviewed",
                "sent_at": "2026-12-01T06:00:00.000Z",
                "due_at": "2026-12-02T18:00:00.000Z",
                "opened_at": "2026-12-01T07:12:00.000Z",
                "extended_at": "2026-12-02T05:00:00.000Z",
                "last_reminder_at": "2026-12-02T01:15:00.000Z",
                "email_delivery": { "status": "sent", "at": "2026-12-01T06:00:10.000Z" },
                "handed_in": {
                    "submitted_at": "2026-12-02T15:40:00.000Z",
                    "first_submitted_at": "2026-12-02T12:05:00.000Z",
                    "late": false,
                    "version": 2,
                    "items": [
                        {
                            "item": "GitHub repository",
                            "kind": "github",
                            "value": "https://github.com/asha-verma-example/landing-3d"
                        },
                        {
                            "item": "Live deployment",
                            "kind": "website",
                            "value": "https://landing-3d.example.com"
                        },
                        { "item": "Video walkthrough", "kind": "video", "value": "[link removed]" },
                        {
                            "item": "Slides (optional)",
                            "kind": "link",
                            "value": "[link removed: files.example.com]"
                        }
                    ],
                    "applicant_notes": "Contact form uses an app password. Ping me on [phone removed] if the demo is down."
                },
                "review": {
                    "decision": "Qualified",
                    "score": 24,
                    "score_out_of": 30,
                    "reviewer": "Kabir Sethi",
                    "reviewed_at": "2026-12-03T12:00:00.000Z"
                },
                "ai_review": {
                    "status": "done",
                    "score": 7.2,
                    "score_out_of": 10,
                    "readiness": "Ready with mentoring",
                    "reviewed_at": "2026-12-02T15:44:10.000Z",
                    "summary": "A working 3D landing page with a real contact form. The author offers a demo call at [link removed]",
                    "strengths": [
                        "Clean component structure",
                        "Deployed and reachable over https",
                        "README covers setup; questions to [phone removed]"
                    ],
                    "possible_copy_percent": 84
                }
            },
            {
                "assignment_copy_id": "PAS-aaaaaaaa-0002-4002-8002-000000000002",
                "assignment_id": WHY,
                "title": "Why this role?",
                "status": "Submitted late",
                "sent_at": "2026-12-01T05:30:00.000Z",
                "due_at": "2026-12-01T17:30:00.000Z",
                "opened_at": "2026-12-01T05:45:00.000Z",
                "started_at": "2026-12-01T05:46:00.000Z",
                "email_delivery": { "status": "sent", "at": "2026-12-01T05:30:08.000Z" },
                "handed_in": {
                    "submitted_at": "2026-12-01T19:02:00.000Z",
                    "first_submitted_at": "2026-12-01T19:02:00.000Z",
                    "late": true,
                    "version": 1,
                    "items": [
                        {
                            "item": "Written answer",
                            "kind": "text",
                            "value": "I want to learn how production systems are run. You can reach my club lead on [phone removed]. I am free from January."
                        }
                    ]
                },
                "ai_review": { "status": "pending" }
            },
            {
                "assignment_copy_id": "PAS-aaaaaaaa-0001-4001-8001-000000000001",
                "assignment_id": SITE,
                "title": "Oldest task",
                "status": "Missed",
                "sent_at": "2026-11-20T05:11:00.000Z",
                "due_at": "2026-11-21T05:20:00.000Z"
            }
        ],
        "page": { "page": 1, "page_size": 25, "total": 4, "has_more": false },
        "scope": { "test_mode": false },
        "truncated": false
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_persons_hand_ins_are_returned_in_full() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "application_id": format!("  {ASHA} ") }))
        .await;
    assert_eq!(reply.json(), asha());
    // The brief and checklist of each copy, the reviewer's notes, the AI's concerns and the
    // applicant a copy is of are in the replies and in no answer.
    assert_nothing_leaked(&reply);

    // The person's copies, then the AI's view of the one hand-in it has finished with. No
    // batch is asked about: a person is not in "the current batch" or out of it.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 3, "whoami, the hand-ins, the AI's views");
    assert_eq!(
        server.staff.reads(),
        [
            json!({ "method": ONE_PERSON, "params": { "applicationId": ASHA } }),
            json!({
                "method": AI_REVIEW,
                "params": { "id": "PAS-aaaaaaaa-0003-4003-8003-000000000003" }
            }),
        ]
    );

    // Said out loud, "no links" is kept for one person as well: the site of each.
    let sites = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "include_links": false }),
        )
        .await;
    assert_eq!(
        sites.json()["hand_ins"][1]["handed_in"]["items"],
        json!([
            { "item": "GitHub repository", "kind": "github", "site": "github.com" },
            { "item": "Live deployment", "kind": "website", "site": "landing-3d.example.com" },
            { "item": "Video walkthrough", "kind": "video", "site": "[link removed]" },
            { "item": "Slides (optional)", "kind": "link", "site": "files.example.com" }
        ])
    );
    assert_nothing_leaked(&sites);
    // And the default section, named, changes nothing.
    let named = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "sections": ["hand_ins"], "include_links": true }),
        )
        .await;
    assert_eq!(named.json(), asha());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_ais_view_of_a_hand_in_is_an_extra_that_can_fail_on_its_own() {
    let server = server().await;
    server.staff.answer(
        AI_REVIEW,
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    let mut expected = asha();
    // What the hand-in's own row says about the AI's review stays.
    expected["hand_ins"][1]["ai_review"] = json!({
        "status": "done",
        "score": 7.2,
        "score_out_of": 10,
        "readiness": "Ready with mentoring",
        "reviewed_at": "2026-12-02T15:44:10.000Z",
        "details_unavailable": "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
    });
    assert_eq!(answer, expected);

    // A review that broke says so, without what the AI service answered.
    server.staff.answer(
        AI_REVIEW,
        Answer::data(json!({
            "status": "manual",
            "outcome": {
                "status": "manual",
                "readiness": "Needs manual review",
                "score": null,
                "reason": "The AI review failed: 401 CANARY-vendor-account from https://api.example.com/v1?key=HIDDENkey",
                "result": null
            }
        })),
    );
    let mut copies = fixture("assignments__public_assignment_for_application");
    copies["items"][1]["aiReviewStatus"] = json!("manual");
    copies["items"][1]["aiReadiness"] = json!("Needs manual review");
    copies["items"][1]["aiScore"] = Value::Null;
    // And two hand-ins the AI has finished with are read in one batch.
    copies["items"][2]["aiReviewStatus"] = json!("done");
    copies["items"][2]["aiScore"] = json!(6);
    server.staff.answer(ONE_PERSON, Answer::data(copies));
    server.staff.forget();
    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    let answer = reply.json();
    assert_eq!(
        answer["hand_ins"][1]["ai_review"],
        json!({
            "status": "manual",
            "readiness": "Needs manual review",
            "reviewed_at": "2026-12-02T15:44:10.000Z",
            "reason": "The AI review failed."
        })
    );
    assert_eq!(
        answer["hand_ins"][2]["ai_review"],
        json!({
            "status": "done",
            "score": 6.0,
            "score_out_of": 10,
            "reason": "The AI review failed."
        })
    );
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2, "the hand-ins, and one batch for both views");
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [
            json!({ "method": AI_REVIEW, "params": { "id": "PAS-aaaaaaaa-0003-4003-8003-000000000003" } }),
            json!({ "method": AI_REVIEW, "params": { "id": "PAS-aaaaaaaa-0002-4002-8002-000000000002" } }),
        ]
    );
    assert_nothing_leaked(&reply);

    // A role whose key may not read the AI's views is told so on each hand-in, and they are
    // not asked for.
    let other = self::server().await;
    let mut who = fixture("whoami_reviewer");
    let methods: Vec<Value> = who["methods"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|method| *method != AI_REVIEW)
        .cloned()
        .collect();
    who["methods"] = json!(methods);
    other.staff.answer(WHOAMI, Answer::data(who));
    let answer = other
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(
        answer["hand_ins"][1]["ai_review"]["details_unavailable"],
        "This staff role is not allowed to read this."
    );
    assert_eq!(
        other.staff.reads(),
        [json!({ "method": ONE_PERSON, "params": { "applicationId": ASHA } })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn someone_with_many_or_with_no_assignments_is_told_as_they_are() {
    let server = server().await;
    // Thirteen copies: all of them, newest first, and a page at a time when asked. The read
    // answers with every copy at once, so the page is cut here.
    let mut copies = fixture("assignments__public_assignment_for_application");
    let template = copies["items"][0].clone();
    copies["items"] = (0..13)
        .map(|number| {
            let mut row = template.clone();
            row["id"] = json!(format!("PAS-00000000-0000-4000-8000-{number:012}"));
            row
        })
        .collect();
    server.staff.answer(ONE_PERSON, Answer::data(copies));
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(answer["hand_ins"].as_array().unwrap().len(), 13);
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 13, "has_more": false })
    );
    assert_eq!(
        server.staff.reads().len(),
        1,
        "none of them has an AI review to read"
    );
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "page": 3, "page_size": 5 }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 5, "total": 13, "has_more": false })
    );
    let listed: Vec<&str> = answer["hand_ins"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["assignment_copy_id"].as_str().unwrap())
        .collect();
    assert_eq!(
        listed,
        [
            "PAS-00000000-0000-4000-8000-000000000010",
            "PAS-00000000-0000-4000-8000-000000000011",
            "PAS-00000000-0000-4000-8000-000000000012"
        ]
    );
    assert_eq!(answer["applicant"]["name"], "Asha Verma");

    // Nobody sent this person an assignment: an empty list, which is an answer.
    server.staff.answer(
        ONE_PERSON,
        Answer::data(json!({ "items": [], "available": [] })),
    );
    let answer = server
        .call(TOOL, json!({ "application_id": ROHAN }))
        .await
        .json();
    assert_eq!(
        answer,
        json!({
            "applicant": { "application_id": ROHAN },
            "hand_ins": [],
            "page": { "page": 1, "page_size": 25, "total": 0, "has_more": false },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );

    // No list at all is not.
    for data in [
        json!({ "canManage": true }),
        json!({ "items": "none" }),
        json!([]),
    ] {
        server.staff.answer(ONE_PERSON, Answer::data(data.clone()));
        assert_eq!(
            server
                .call(TOOL, json!({ "application_id": ROHAN }))
                .await
                .error(),
            UNREADABLE,
            "{data}"
        );
    }

    // And an application there is not says how to find one.
    server.staff.answer(
        ONE_PERSON,
        Answer::refusal(404, "NOT_FOUND", "Application not found."),
    );
    assert_eq!(
        server
            .call(TOOL, json!({ "application_id": ROHAN }))
            .await
            .error(),
        "NOT_FOUND: Application not found. Check the id, or look the person up with \
         search_applications."
    );
}

// ---------------------------------------------------------------------------------------------
// Longer lists
// ---------------------------------------------------------------------------------------------

/// One row of the list as the staff API sends it, for the tests that need many.
fn hand_in(number: usize, status: &str) -> Value {
    let handed_in = matches!(status, "Submitted" | "Submitted late" | "Reviewed");
    json!({
        "id": format!("PAS-00000000-0000-4000-8000-{number:012}"),
        "assignmentId": SITE,
        "title": SITE_TITLE,
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "name": format!("Person {number}"),
        "email": format!("person{number}@example.com"),
        "program": "Software Engineer Intern",
        "programId": "software-engineer",
        "applicationStatus": "Applied",
        "batch": "Batch 1",
        "schedule": "full_time",
        "sentAt": "2026-12-20T05:00:00.000Z",
        "sentBy": "ACC-CANARY-sentBy",
        "dueAt": "2026-12-21T05:00:00.000Z",
        "status": status,
        "submission": if handed_in {
            json!({
                "repoUrl": format!("https://github.com/person-{number}-example/site"),
                "liveUrl": format!("https://person-{number}.example.org"),
                "notes": "CANARY-applicant-notes-in-a-list",
                "submittedAt": "2026-12-20T20:00:00.000Z",
                "late": false,
                "version": 1
            })
        } else {
            Value::Null
        },
        "review": null,
        "delivery": { "status": "sent", "queuedAt": "2026-12-20T05:00:01.000Z", "at": "2026-12-20T05:00:06.000Z", "error": null },
        "deliverables": [
            { "id": "repoUrl", "label": "GitHub repository", "type": "github", "required": true, "hint": "CANARY-hint" },
            { "id": "liveUrl", "label": "Live deployment", "type": "website", "required": true, "hint": "CANARY-hint" }
        ],
        "criteria": [{ "id": "frontend", "label": "CANARY-criterion-label" }],
        "college": "CANARY-college",
        "skills": ["CANARY-skill"],
        "aiScore": null,
        "aiReadiness": "",
        "aiReviewStatus": "",
        "aiReviewedOn": ""
    })
}

/// One slice of a list of `total` hand-ins: rows `from..to`, every third handed in.
fn list_slice(from: usize, to: usize, total: u64) -> Answer {
    let rows: Vec<Value> = (from..to)
        .map(|number| {
            hand_in(
                number,
                if number % 3 == 0 {
                    "Submitted"
                } else {
                    "Not opened"
                },
            )
        })
        .collect();
    Answer::sliced(
        json!({
            "total": total,
            "counts": { "Submitted": total.div_ceil(3), "Not opened": total - total.div_ceil(3) },
            "decisions": {},
            "items": rows
        }),
        from as u64,
        100,
        total,
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_longer_list_is_read_in_slices_and_narrowed_and_paged_here() {
    let server = server().await;
    // 230 hand-ins in scope; every third (0, 3, ... 228) is waiting for a review: 77 of them.
    server.staff.answer_in_turn(
        LIST,
        [
            list_slice(0, 100, 230),
            list_slice(100, 200, 230),
            list_slice(200, 230, 230),
        ],
    );
    let reply = server
        .call(
            TOOL,
            json!({
                "status": "to_review",
                "batch": "Batch 1",
                "assignment_id": SITE,
                "page": 2,
                "page_size": 10
            }),
        )
        .await;
    let answer = reply.json();

    // The first slice, then the rest in one batch, each with the same filters.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 3, "whoami, the first slice, and one batch");
    let slice = |offset: u64| {
        json!({
            "method": LIST,
            "params": { "assignmentId": SITE, "batch": "Batch 1" },
            "slice": { "offset": offset, "limit": 100 }
        })
    };
    assert_eq!(seen[1].calls(), [slice(0)]);
    assert_eq!(seen[2].path, "/staff/v1/batch");
    assert_eq!(seen[2].calls(), [slice(100), slice(200)]);

    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 10, "total": 77, "has_more": true })
    );
    let listed: Vec<&str> = answer["hand_ins"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        listed,
        [
            "Person 30",
            "Person 33",
            "Person 36",
            "Person 39",
            "Person 42",
            "Person 45",
            "Person 48",
            "Person 51",
            "Person 54",
            "Person 57"
        ],
        "in the order the staff API sorted them"
    );
    assert_eq!(answer["filters"]["hand_ins_checked"], 230);
    assert_eq!(answer["filters"]["complete"], true);
    assert!(answer["filters"].get("hand_ins_in_scope").is_none());
    assert!(answer["filters"].get("note").is_none());
    assert_eq!(answer["counts"]["sent"], 230);
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_scope_of_more_than_500_hand_ins_is_checked_in_part_and_the_answer_says_so() {
    let server = server().await;
    // 1,240 hand-ins in scope: five slices are read and no more.
    server.staff.answer_in_turn(
        LIST,
        (0..5).map(|slice| list_slice(slice * 100, slice * 100 + 100, 1_240)),
    );
    let answer = server
        .call(TOOL, json!({ "status": "handed_in", "batch": "all" }))
        .await
        .json();
    let offsets: Vec<u64> = server
        .staff
        .reads()
        .iter()
        .map(|read| read["slice"]["offset"].as_u64().unwrap())
        .collect();
    assert_eq!(offsets, [0, 100, 200, 300, 400]);
    assert_eq!(
        answer["page"]["total"], 167,
        "the ones found among the 500 that were checked"
    );
    assert_eq!(
        answer["filters"],
        json!({
            "status": "handed_in",
            "sort_by": "sent_at",
            "sort_dir": "desc",
            "links": "site only",
            "hand_ins_checked": 500,
            "complete": false,
            "hand_ins_in_scope": 1_240,
            "note": "Only the newest 500 of the 1240 hand-ins in this scope were checked, so \
                     hand-ins that match may be missing from the rows; the counts cover all of \
                     them. Narrow the scope with batch, schedule or assignment_id."
        })
    );
    // The counts are the staff API's own, of all 1,240.
    assert_eq!(
        answer["counts"]["statuses"],
        json!([{ "name": "Not opened", "count": 826 }, { "name": "Submitted", "count": 414 }])
    );

    // Exactly 500 is all of them.
    server.staff.forget();
    server.staff.answer_in_turn(
        LIST,
        (0..5).map(|slice| list_slice(slice * 100, slice * 100 + 100, 500)),
    );
    let answer = server
        .call(TOOL, json!({ "status": "handed_in", "batch": "all" }))
        .await
        .json();
    assert_eq!(server.staff.reads().len(), 5);
    assert_eq!(answer["filters"]["hand_ins_checked"], 500);
    assert_eq!(answer["filters"]["complete"], true);
    assert!(answer["filters"].get("note").is_none());

    // Without a filter or another order, a list of any length is one read: the staff API cuts
    // the page, and nothing is checked in part.
    server.staff.forget();
    server.staff.answer(
        LIST,
        Answer::sliced(
            json!({ "total": 12_345, "counts": { "Not opened": 12_345 }, "decisions": {}, "items": [hand_in(12_000, "Not opened")] }),
            12_000,
            40,
            12_345,
        ),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "batch": "all", "page": 301, "page_size": 40 }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": LIST, "slice": { "offset": 12_000, "limit": 40 } })]
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 301, "page_size": 40, "total": 12_345, "has_more": true })
    );
    assert!(answer["filters"].get("complete").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slice_the_batch_had_no_room_for_is_asked_for_again_on_its_own() {
    let server = server().await;
    // Three slices. The staff API answers a batch in one piece of at most 2 MB; the read that
    // no longer fits is refused in its place, and says to ask for it alone.
    server.staff.answer_in_turn(
        LIST,
        [
            list_slice(0, 100, 300),
            list_slice(100, 200, 300),
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch.",
            ),
            list_slice(200, 300, 300),
        ],
    );
    let answer = server
        .call(
            TOOL,
            json!({ "status": "to_review", "batch": "all", "page_size": 5 }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"]["total"], 100,
        "every slice was read in the end"
    );
    assert_eq!(answer["filters"]["hand_ins_checked"], 300);
    assert_eq!(answer["filters"]["complete"], true);
    let seen = server.staff.seen();
    let requests: Vec<(&str, Vec<u64>)> = seen
        .iter()
        .skip(1)
        .map(|request| {
            let offsets = request
                .calls()
                .iter()
                .map(|call| call["slice"]["offset"].as_u64().unwrap())
                .collect();
            (request.path.as_str(), offsets)
        })
        .collect();
    assert_eq!(
        requests,
        [
            ("/staff/v1/batch", vec![0]),
            ("/staff/v1/batch", vec![100, 200]),
            ("/staff/v1/call", vec![200])
        ]
    );
}

// ---------------------------------------------------------------------------------------------
// Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_answers_marked_as_test_data() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let listed = server
        .call(TOOL, json!({ "sections": ["hand_ins", "assignments"] }))
        .await
        .json();
    assert_eq!(listed["scope"]["test_mode"], true);
    assert_eq!(listed["scope"]["batch"], "Batch 2");
    assert_eq!(listed["hand_ins"], rows());
    assert_eq!(listed["assignments"], assignments());
    // The key decides: no argument and no param says "test mode".
    for method in [LIST, DEFINITIONS] {
        let params = server.staff.params_of(method);
        assert!(params.get("testMode").is_none(), "{method}: {params}");
    }
    let one = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(one["scope"], json!({ "test_mode": true }));

    // Someone who is not a test account is refused by the staff API, in its words.
    server.staff.answer(
        ONE_PERSON,
        Answer::refusal(
            403,
            "TEST_SCOPE",
            "A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records.",
        ),
    );
    assert_eq!(
        server
            .call(TOOL, json!({ "application_id": ROHAN }))
            .await
            .error(),
        "TEST_SCOPE: A Test-mode key opens test accounts and their records only. Check the id, \
         or use a regular key for real records."
    );
    // The AI's view of a hand-in that is not a test account's: said on that hand-in.
    server.staff.answer(
        ONE_PERSON,
        Answer::fixture("assignments__public_assignment_for_application"),
    );
    server.staff.answer(
        AI_REVIEW,
        Answer::refusal(
            403,
            "TEST_SCOPE",
            "A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records.",
        ),
    );
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(
        answer["hand_ins"][1]["ai_review"]["details_unavailable"],
        "TEST_SCOPE: A Test-mode key opens test accounts and their records only. Check the id, \
         or use a regular key for real records."
    );
    assert_eq!(answer["hand_ins"][1]["review"]["decision"], "Qualified");

    let who = server.call("whoami", json!({})).await.json();
    let tool = who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(tool["availability"], "available");
}

// ---------------------------------------------------------------------------------------------
// When the staff API refuses or answers something else
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_of_the_list_is_passed_on_in_the_staff_apis_words() {
    let server = server().await;
    for (answer, expected) in [
        (
            Answer::refusal(403, "FORBIDDEN", "Your staff role can't see applications."),
            "FORBIDDEN: Your staff role can't see applications.".to_owned(),
        ),
        (
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The result is too large. Narrow by batch or schedule, or ask for a smaller page.",
            ),
            format!(
                "RESPONSE_TOO_LARGE: The result is too large. Narrow by batch or schedule, or \
                 ask for a smaller page. {NARROW_BY}"
            ),
        ),
        (
            Answer::refusal(
                503,
                "SERVICE_UNAVAILABLE",
                "The internship database is temporarily unavailable. Please retry.",
            ),
            "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
                .to_owned(),
        ),
    ] {
        server.staff.answer(LIST, answer);
        for arguments in [
            json!({ "batch": "all" }),
            json!({ "batch": "all", "status": "to_review" }),
            json!({ "batch": "all", "sort_by": "name" }),
        ] {
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), expected, "{arguments}");
        }
    }

    // A later slice that cannot be read fails the whole lookup: half a scope would be passed
    // off as every hand-in that fits.
    for failure in [
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
        // A slice that came back cut somewhere else than asked.
        list_slice(300, 350, 150),
    ] {
        server
            .staff
            .answer_in_turn(LIST, [list_slice(0, 100, 150), failure]);
        let reply = server
            .call(TOOL, json!({ "batch": "all", "status": "handed_in" }))
            .await;
        assert!(reply.is_error, "{}", reply.text);
        assert!(
            reply.text.starts_with("SERVICE_UNAVAILABLE: ") || reply.text == UNREADABLE,
            "{}",
            reply.text
        );
        assert!(!reply.text.contains("Person"), "{}", reply.text);
    }

    // The request as a whole failing is the tool's failure, whatever was asked for.
    server.staff.answer(
        "/batch",
        Answer::refusal(429, "RATE_LIMITED", "Too many requests. Wait a minute."),
    );
    for arguments in [
        json!({ "batch": "all" }),
        json!({ "batch": "all", "sections": ["hand_ins", "assignments"] }),
    ] {
        assert_eq!(
            server.call(TOOL, arguments).await.error(),
            "RATE_LIMITED: Too many requests. Wait a minute."
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn of_two_parts_the_one_that_cannot_be_read_says_so_and_the_other_stands() {
    let server = server().await;
    let both = json!({ "sections": ["hand_ins", "assignments"], "batch": "all" });
    let unavailable = "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. \
        Please retry.";
    let down = || {
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        )
    };

    // The assignments cannot be read: the hand-ins stand.
    server.staff.answer(DEFINITIONS, down());
    let answer = server.call(TOOL, both.clone()).await.json();
    assert_eq!(answer["hand_ins"], rows());
    assert_eq!(answer["counts"], counts());
    assert_eq!(
        answer["assignments"],
        json!({ "available": false, "reason": unavailable })
    );
    // Asked for alone, their failure is the tool's.
    assert_eq!(
        server
            .call(TOOL, json!({ "sections": ["assignments"], "batch": "all" }))
            .await
            .error(),
        unavailable
    );
    // A reply without its list of assignments is not "there are none".
    server
        .staff
        .answer(DEFINITIONS, Answer::data(json!({ "roles": [], "max": 20 })));
    let answer = server.call(TOOL, both.clone()).await.json();
    assert_eq!(
        answer["assignments"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    assert_eq!(answer["hand_ins"], rows());

    // The hand-ins cannot be read: the assignments stand, and nothing is said about rows,
    // pages or counts.
    server.staff.answer(
        DEFINITIONS,
        Answer::fixture("assignments__public_assignment_list"),
    );
    for broken in [
        down(),
        // The whole list where a slice was asked for.
        Answer::fixture("assignments__public_assignment_submissions"),
        Answer::sliced(json!({ "total": 3 }), 0, 25, 3),
    ] {
        server.staff.answer(LIST, broken);
        let reply = server.call(TOOL, both.clone()).await;
        let answer = reply.json();
        assert_eq!(answer["assignments"], assignments());
        assert_eq!(answer["hand_ins"]["available"], false);
        let reason = answer["hand_ins"]["reason"].as_str().unwrap();
        assert!(reason == unavailable || reason == UNREADABLE, "{reason}");
        for absent in ["page", "counts", "filters"] {
            assert!(answer.get(absent).is_none(), "{absent}: {answer}");
        }
        assert_nothing_leaked(&reply);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    let whole = fixture("assignments__public_assignment_submissions");
    let mut without_rows = whole.clone();
    without_rows.as_object_mut().unwrap().remove("items");
    let mut rows_of_another_kind = whole.clone();
    rows_of_another_kind["items"] = json!("none");
    for (limit, arguments) in [
        (25, json!({ "batch": "all" })),
        (100, json!({ "batch": "all", "status": "to_review" })),
    ] {
        for answer in [
            // The whole list where a slice was asked for: no word about where it was cut.
            Answer::data(whole.clone()),
            Answer::data(json!({ "total": 0, "counts": {}, "decisions": {}, "items": [] })),
            // A slice from somewhere else.
            Answer::sliced(whole.clone(), 50, limit, 8),
            Answer::sliced(without_rows.clone(), 0, limit, 8),
            Answer::sliced(rows_of_another_kind.clone(), 0, limit, 8),
            Answer::sliced(json!([]), 0, limit, 0),
            Answer::sliced(json!(null), 0, limit, 0),
        ] {
            server.staff.answer(LIST, answer);
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), UNREADABLE, "{arguments}");
        }
    }

    // Without its counts the list still stands, and the counts are not passed off as nought.
    let mut list = whole.clone();
    for counted in ["total", "counts", "decisions"] {
        list.as_object_mut().unwrap().remove(counted);
    }
    server.staff.answer(LIST, cut(list, 0, 25));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["hand_ins"], rows());
    assert_eq!(answer["page"]["total"], 8, "what the slice itself says");
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    // With some of them, those are shown and the others left out.
    let mut list = whole.clone();
    list["counts"] = json!("many");
    list.as_object_mut().unwrap().remove("decisions");
    server.staff.answer(LIST, cut(list, 0, 25));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["counts"], json!({ "covers": COVERS, "sent": 8 }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("assignments__public_assignment_submissions");
    // The reviewed hand-in with nearly everything of another type.
    list["items"][4]["submission"] = json!(["not", "a", "hand-in"]);
    list["items"][4]["review"] = json!("Qualified");
    list["items"][4]["delivery"] = json!(true);
    list["items"][4]["aiScore"] = json!("high");
    list["items"][4]["aiReviewStatus"] = json!(1);
    list["items"][4]["dueAt"] = json!(20261221);
    list["items"][4]["email"] = json!({ "address": "asha.verma@example.com" });
    // A hand-in whose values are of every kind, and deliverables that are not all deliverables.
    list["items"][2]["submission"]["repoUrl"] = json!(42);
    list["items"][2]["submission"]["liveUrl"] = json!(["https://rohan-3d.example.org"]);
    list["items"][2]["submission"]["late"] = json!("yes");
    list["items"][2]["deliverables"][2] = json!("video");
    list["items"][2]["review"] = json!({ "total": "many", "max": 30, "decision": 7 });
    list["items"][7] = json!("not a row");
    list["counts"] = json!({ "Reviewed": 3, "Missed": "one" });
    server.staff.answer(LIST, cut(list, 0, 25));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let listed = answer["hand_ins"].as_array().unwrap();
    assert_eq!(listed.len(), 7, "what is not a row is not a row");
    assert_eq!(
        listed[4],
        json!({
            "assignment_copy_id": copy_id(4),
            "assignment_id": SITE,
            "title": SITE_TITLE,
            "application_id": ASHA,
            "name": "Asha Verma",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 2",
            "schedule": "full_time",
            "application_status": "Selected",
            "status": "Reviewed",
            "sent_at": "2026-12-20T05:00:00.000Z"
        }),
        "no hand-in, no review and no AI review are left out, not written as none"
    );
    assert_eq!(
        listed[2]["handed_in"],
        json!({ "submitted_at": "2026-12-23T07:30:00.000Z", "items": [] }),
        "a link that is not text is not a link, and \"yes\" is not a flag"
    );
    // Points without a number are no score, and a number is no decision.
    assert_eq!(listed[2]["review"], json!({}));
    assert_eq!(answer["page"]["total"], 8);
    assert_eq!(
        answer["counts"]["statuses"],
        json!([{ "name": "Reviewed", "count": 3 }])
    );
    assert_nothing_leaked(&reply);

    // The same rows when they are narrowed here: what cannot be read fits no filter and comes
    // last in every order, and nothing fails.
    let mut list = fixture("assignments__public_assignment_submissions");
    list["items"][4]["aiScore"] = json!("high");
    list["items"][4]["status"] = json!(3);
    list["items"][4]["name"] = json!(null);
    list["items"][2]["submission"] = json!("handed in");
    list["items"][2]["sentAt"] = json!(false);
    server.staff.answer(LIST, cut(list, 0, 100));
    for (arguments, expected) in [
        (json!({ "min_ai_score": 0 }), vec![ROHAN, ISHITA]),
        (json!({ "status": "Reviewed" }), vec![NEHA, ISHITA]),
        (json!({ "status": "handed_in" }), vec![FARHAN, ASHA, ISHITA]),
        (
            json!({ "sort_by": "name" }),
            vec![DEV, FARHAN, ISHITA, KABIR, NEHA, ROHAN, ZOYA, ASHA],
        ),
        (
            json!({ "sort_by": "sent_at", "sort_dir": "asc" }),
            vec![DEV, ISHITA, NEHA, ASHA, FARHAN, ZOYA, KABIR, ROHAN],
        ),
    ] {
        let mut arguments = arguments;
        arguments["batch"] = json!("all");
        let answer = server.call(TOOL, arguments.clone()).await.json();
        assert_eq!(people(&answer), expected, "{arguments}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_email_address_is_shown_whole_whatever_it_is_made_of() {
    let server = server().await;
    let addresses = [
        "9876543210@example.com",
        "ravi.9876543210@example.com",
        "9234567890@mail.example.org",
        "not-a-real-mailbox@zoom.us",
    ];
    let rows: Vec<Value> = addresses
        .iter()
        .enumerate()
        .map(|(number, address)| {
            let mut row = hand_in(number, "Not opened");
            row["email"] = json!(address);
            row
        })
        .collect();
    server.staff.answer(
        LIST,
        Answer::sliced(
            json!({ "total": 4, "counts": {}, "decisions": {}, "items": rows.clone() }),
            0,
            25,
            4,
        ),
    );
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    let shown: Vec<&str> = answer["hand_ins"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["email"].as_str().unwrap())
        .collect();
    assert_eq!(shown, addresses);
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));

    // And for one person.
    let mut copies = fixture("assignments__public_assignment_for_application");
    copies["items"][0]["email"] = json!("9876543210@example.com");
    server.staff.answer(ONE_PERSON, Answer::data(copies));
    let answer = server
        .call(TOOL, json!({ "application_id": ASHA }))
        .await
        .json();
    assert_eq!(answer["applicant"]["email"], "9876543210@example.com");
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ordinary_pages_fit_whole_and_rows_of_long_text_are_cut_to_fit() {
    let server = server().await;
    // The largest page, of the eight hand-ins of the fixture over and over: three of every
    // eight were handed in with three links, three were reviewed.
    let fixture_rows = fixture("assignments__public_assignment_submissions")["items"].clone();
    let page_of = |size: usize, whole: bool| {
        let rows: Vec<Value> = (0..size)
            .map(|number| {
                let mut row = fixture_rows[if whole { 4 } else { number % 8 }].clone();
                row["id"] = json!(format!("PAS-00000000-0000-4000-8000-{number:012}"));
                row
            })
            .collect();
        Answer::sliced(
            json!({ "total": size, "counts": { "Reviewed": size }, "decisions": {}, "items": rows }),
            0,
            size as u64,
            size as u64,
        )
    };
    server.staff.answer(LIST, page_of(40, false));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 40 }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["hand_ins"].as_array().unwrap().len(), 40);
    assert_eq!(answer["truncated"], false);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::HARD_CAP_BYTES * 3 / 4,
        "{} bytes for 40 rows",
        reply.text.len()
    );
    // The default page of such rows is under what an answer aims for.
    server.staff.answer(LIST, page_of(25, false));
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    assert_eq!(reply.json()["hand_ins"].as_array().unwrap().len(), 25);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes for 25 rows",
        reply.text.len()
    );
    // Forty rows that were all handed in and reviewed, the heaviest ordinary row there is:
    // they fit the cap whole, with their links too.
    for arguments in [
        json!({ "batch": "all", "page_size": 40 }),
        json!({ "batch": "all", "page_size": 40, "include_links": true }),
    ] {
        server.staff.answer(LIST, page_of(40, true));
        let reply = server.call(TOOL, arguments.clone()).await;
        let answer = reply.json();
        assert_eq!(
            answer["hand_ins"].as_array().unwrap().len(),
            40,
            "{arguments}"
        );
        assert_eq!(answer["truncated"], false, "{arguments}");
        assert!(
            reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
            "{arguments}: {} bytes",
            reply.text.len()
        );
    }

    // Every text as long as its field allows, in a script of three bytes a character.
    let template = fixture_rows[3].clone();
    let long: Vec<Value> = (0..40)
        .map(|number| {
            let mut row = template.clone();
            row["id"] = json!(format!("PAS-00000000-0000-4000-8000-{number:012}"));
            row["name"] = json!("नाम ".repeat(100));
            row["title"] = json!("कार्य ".repeat(100));
            row["program"] = json!("भूमिका ".repeat(60));
            row["batch"] = json!("बैच ".repeat(100));
            row["submission"]["answer"] = json!("उत्तर ".repeat(500));
            row
        })
        .collect();
    server.staff.answer(
        LIST,
        Answer::sliced(
            json!({ "total": 40, "counts": { "Submitted": 40 }, "decisions": {}, "items": long }),
            0,
            40,
            40,
        ),
    );
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 40 }))
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["hand_ins"].as_array().unwrap().len();
    assert!((1..40).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 40 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. {NARROW_BY}"
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole, and each text was cut between characters.
    let first = &answer["hand_ins"][0];
    for cut_short in ["name", "title", "role", "batch"] {
        assert!(
            first[cut_short]
                .as_str()
                .unwrap()
                .ends_with(olentra_admin_mcp::shape::CUT_MARKER),
            "{cut_short}: {first}"
        );
    }
    assert!(
        first["handed_in"]["items"][0]["excerpt"]
            .as_str()
            .unwrap()
            .ends_with(olentra_admin_mcp::shape::CUT_MARKER)
    );
    assert_eq!(
        answer["hand_ins"][kept - 1]["assignment_copy_id"],
        format!("PAS-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_persons_hand_ins_that_do_not_fit_one_answer_are_paged() {
    let server = server().await;
    // Ten hand-ins, each with six written answers and notes as long as an answer shows them,
    // and an AI summary and strengths as long as it writes them.
    let mut copies = fixture("assignments__public_assignment_for_application");
    let mut template = copies["items"][1].clone();
    template["deliverables"] = (0..6)
        .map(|item| json!({ "id": format!("answer{item}"), "label": "लिखित उत्तर ".repeat(8), "type": "text", "required": true }))
        .collect();
    for item in 0..6 {
        template["submission"][format!("answer{item}")] = json!("उत्तर ".repeat(500));
    }
    template["submission"]["notes"] = json!("टिप्पणी ".repeat(400));
    copies["items"] = (0..10)
        .map(|number| {
            let mut row = template.clone();
            row["id"] = json!(format!("PAS-00000000-0000-4000-8000-{number:012}"));
            row
        })
        .collect();
    server.staff.answer(ONE_PERSON, Answer::data(copies));
    let mut review = fixture("public_assignment_ai_review");
    review["outcome"]["result"]["summary"] = json!("सार ".repeat(300));
    review["outcome"]["result"]["strengths"] = json!(vec!["ताकत ".repeat(80); 5]);
    server.staff.answer(AI_REVIEW, Answer::data(review));

    let reply = server.call(TOOL, json!({ "application_id": ASHA })).await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["hand_ins"].as_array().unwrap().len();
    assert!((1..10).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 10 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Nothing else narrows \
             one person's hand-ins."
        )
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 10, "has_more": true })
    );
    // The hand-ins that are there are whole: every item, cut where its field ends, and the
    // AI's view of each.
    assert_eq!(answer["applicant"]["email"], "asha.verma@example.com");
    for (number, hand_in) in answer["hand_ins"].as_array().unwrap().iter().enumerate() {
        assert_eq!(
            hand_in["assignment_copy_id"],
            format!("PAS-00000000-0000-4000-8000-{number:012}")
        );
        let items = hand_in["handed_in"]["items"].as_array().unwrap();
        assert_eq!(items.len(), 6);
        assert!(
            items[5]["value"]
                .as_str()
                .unwrap()
                .ends_with(olentra_admin_mcp::shape::CUT_MARKER)
        );
        assert_eq!(hand_in["ai_review"]["possible_copy_percent"], 84);
    }
    assert_eq!(server.staff.reads().len(), 11, "the hand-ins and ten views");
    assert_nothing_leaked(&reply);

    // The page the answer said would fit does fit, and the next one follows on.
    let next = server
        .call(
            TOOL,
            json!({ "application_id": ASHA, "page": 2, "page_size": kept }),
        )
        .await
        .json();
    assert_eq!(next["truncated"], false);
    assert_eq!(
        next["hand_ins"].as_array().unwrap().len(),
        kept.min(10 - kept)
    );
    assert_eq!(
        next["hand_ins"][0]["assignment_copy_id"],
        format!("PAS-00000000-0000-4000-8000-{kept:012}")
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

    assert_eq!(tool["title"], "Public assignment hand-ins");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Public assignments page: "));
    for said in [
        "Returns one row per person and assignment",
        "assignment_copy_id",
        "application_id",
        "every score says what it is out of",
        "counts per status and decision for the whole scope",
        "status to_review",
        "With application_id it returns that one person's hand-ins in full",
        "sections [\"assignments\"] adds the assignments themselves (admins only)",
        "Without batch it lists the current batch, or every batch with search",
        "never returns the brief, checklist or criteria text, review notes, AI concerns",
        "whom a possible copy is of",
        "Needs the applications.read permission.",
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
            "assignment_id",
            "batch",
            "decision",
            "include_links",
            "min_ai_score",
            "page",
            "page_size",
            "schedule",
            "search",
            "sections",
            "sort_by",
            "sort_dir",
            "status"
        ]
    );
    for (name, property) in properties {
        assert!(
            property["description"]
                .as_str()
                .is_some_and(|text| !text.is_empty() && !text.contains('\n')),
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
        json!({
            "type": "string",
            "enum": [
                "Not opened",
                "Opened",
                "Started",
                "Submitted",
                "Submitted late",
                "Missed",
                "Reviewed",
                "awaiting_hand_in",
                "handed_in",
                "to_review"
            ]
        })
    );
    assert_eq!(
        without_description("decision"),
        json!({ "type": "string", "enum": ["Qualified", "Not qualified", "On hold"] })
    );
    assert_eq!(
        without_description("sort_by"),
        json!({
            "type": "string",
            "enum": ["sent_at", "submitted_at", "name", "ai_score", "reviewer_score"]
        })
    );
    assert_eq!(
        without_description("sort_dir"),
        json!({ "type": "string", "enum": ["asc", "desc"] })
    );
    assert_eq!(
        without_description("schedule"),
        json!({ "type": "string", "enum": ["full_time", "part_time"] })
    );
    assert_eq!(
        without_description("sections"),
        json!({
            "type": "array",
            "items": { "type": "string", "enum": ["hand_ins", "assignments"] }
        })
    );
    assert_eq!(
        without_description("min_ai_score"),
        json!({ "type": "integer", "minimum": 0, "maximum": 10 })
    );
    assert_eq!(
        without_description("page_size"),
        json!({ "type": "integer", "minimum": 1, "maximum": 40 })
    );
    assert_eq!(
        without_description("page"),
        json!({ "type": "integer", "minimum": 1, "maximum": 100000 })
    );
    assert_eq!(
        without_description("include_links"),
        json!({ "type": "boolean" })
    );
    for text in ["application_id", "assignment_id", "batch", "search"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // What each choice means is said where it is made.
    let status = properties["status"]["description"].as_str().unwrap();
    for group in ["awaiting_hand_in", "handed_in", "to_review"] {
        assert!(status.contains(group), "{group}: {status}");
    }
    let batch = properties["batch"]["description"].as_str().unwrap();
    assert!(
        batch.contains("every batch when search is given")
            && batch.contains("People who joined count in the batch they joined"),
        "{batch}"
    );
    let application_id = properties["application_id"]["description"]
        .as_str()
        .unwrap();
    assert!(
        application_id.contains("find it with search_applications or list_interns"),
        "{application_id}"
    );
    let sections = properties["sections"]["description"].as_str().unwrap();
    assert!(
        sections.contains("assignments, admins only")
            && sections.contains("never its brief, checklist or criteria text"),
        "{sections}"
    );
}
