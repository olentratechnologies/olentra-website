//! `list_followups`.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "list_followups";
const HANDBOOK: &str = "HBK-11111111-2222-4333-8444-000000000001";

const ASHA: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";
const ROHAN: &str = "OL-1c2d3e4f-5678-4012-b456-789012345678";
const ZOYA: &str = "OL-2d3e4f50-6789-4123-8567-890123456789";
const KABIR: &str = "OL-3e4f5061-7890-4234-9678-901234567890";

const BATCH_RULE: &str = "Someone who has joined counts in the batch on their intern record, \
    everyone else in the batch their application is in.";
const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";

/// What the staff API answers to a read with a slice: `limit` rows of `data` from `offset`, and
/// how many rows the list holds. Everything beside the rows stays as it is.
fn cut(mut data: Value, offset: usize, limit: usize) -> Answer {
    let rows = data["items"].as_array().unwrap().clone();
    let total = rows.len();
    data["items"] = rows.into_iter().skip(offset).take(limit).collect();
    Answer::sliced(data, offset as u64, limit as u64, total as u64)
}

/// The same for a fixture.
fn sliced(name: &str, offset: usize, limit: usize) -> Answer {
    cut(fixture(name), offset, limit)
}

/// The six queues that are one sliced read each, with their read and its fixture. The first
/// number is the slice a default call asks for.
const SLICED: [(&str, &str, &str, usize); 6] = [
    (
        "offer_unanswered",
        "offer.extendable",
        "followups__offer_extendable",
        25,
    ),
    (
        "offer_expired_not_told",
        "offer.expiredNotices",
        "followups__offer_expired_notices",
        100,
    ),
    (
        "onboarding_not_submitted",
        "onboarding.pending",
        "followups__onboarding_pending",
        25,
    ),
    (
        "onboarding_to_approve",
        "onboarding.reviewQueue",
        "followups__onboarding_review_queue",
        25,
    ),
    (
        "handbook_not_acknowledged",
        "handbook.tracking",
        "followups__handbook_tracking",
        100,
    ),
    (
        "applications_not_processed",
        "application.unprocessed",
        "followups__application_unprocessed",
        25,
    ),
];

/// The arguments that ask for `queue` and nothing else it does not need.
fn asking(queue: &str) -> Value {
    if queue == "handbook_not_acknowledged" {
        json!({ "queue": queue, "handbook_id": HANDBOOK })
    } else {
        json!({ "queue": queue })
    }
}

/// `asking(queue)` with more arguments beside it.
fn asking_with(queue: &str, more: Value) -> Value {
    let mut arguments = asking(queue);
    for (name, value) in more.as_object().unwrap() {
        arguments[name] = value.clone();
    }
    arguments
}

/// A server whose stand-in knows the batches and every queue's list.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    for (_, method, name, limit) in SLICED {
        server.staff.answer(method, sliced(name, 0, limit));
    }
    server
        .staff
        .answer("handbook.list", Answer::fixture("followups__handbook_list"));
    server.staff.answer(
        "application.list",
        Answer::fixture("followups__application_list"),
    );
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field a
/// queue does not show (what an extension would give, the onboarding form's details and
/// documents, the typed name under an acknowledgement, why an email failed, people who are in
/// a list but not in its queue, everything else of an application), and the Zoom link, the
/// Slack invite and the phone number in the names, batches, roles and reasons that it does
/// show. The last ones are how an answer would spell fields it must not have.
const NEVER_IN_AN_ANSWER: [&str; 17] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack",
    "98765",
    "ACC-",
    "FILE-",
    ".pdf",
    "\"phone\"",
    "\"location\"",
    "\"college\"",
    "\"skills\"",
    "\"details\"",
    "\"documents\"",
    "\"notes\"",
    "\"error\"",
    "typed",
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

fn scope(batch: &str, was_default: bool, basis: &str) -> Value {
    json!({
        "batch": batch,
        "batch_was_default": was_default,
        "batch_basis": basis,
        "schedule": "all",
        "test_mode": false
    })
}

// ---------------------------------------------------------------------------------------------
// The seven queues
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn offer_unanswered_lists_every_offer_nobody_answered_with_its_deadline() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "queue": "offer_unanswered" }))
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "offer_unanswered": [
                {
                    "application_id": ASHA,
                    "name": "Asha Verma",
                    "email": "asha.verma@example.com",
                    "schedule": "full_time",
                    "offer_state": "Open",
                    "expires_at": "2026-12-28T18:29:59.000Z",
                    "expires_on": "2026-12-28",
                    "days_left": 3,
                    "start_on": "2027-01-11"
                },
                {
                    "application_id": ROHAN,
                    "name": "Rohan Mehta (WhatsApp [phone removed])",
                    "email": "rohan.mehta@example.com",
                    "schedule": "part_time",
                    "offer_state": "Expired",
                    "expires_at": "2026-12-20T18:29:59.000Z",
                    "expires_on": "2026-12-20",
                    "days_overdue": 5,
                    "start_on": "2027-01-11",
                    "last_extended_at": "2026-12-15T06:10:00.000Z",
                    "extension_email": { "status": "failed", "at": "2026-12-15T06:10:05.000Z" }
                },
                {
                    // It closes tonight: no days are left, and it is not overdue.
                    "application_id": ZOYA,
                    "name": "Zoya Khan [link removed]",
                    "email": "zoya.khan@example.com",
                    "schedule": "full_time",
                    "offer_state": "Open",
                    "expires_at": "2026-12-25T18:29:59.000Z",
                    "expires_on": "2026-12-25",
                    "days_left": 0,
                    "start_on": "2027-01-18",
                    "last_extended_at": "2026-12-25T06:25:00.000Z",
                    "extension_email": { "status": "sent", "at": "2026-12-25T06:25:09.000Z" }
                },
                {
                    // An offer without a deadline: no day, and no count of days made up for it.
                    "application_id": KABIR,
                    "name": "Kabir Das, invite [link removed]",
                    "email": "kabir.das@example.com",
                    "schedule": "full_time",
                    "offer_state": "Open",
                    "start_on": "2027-02-01"
                }
            ],
            "page": { "page": 1, "page_size": 25, "total": 4, "has_more": false },
            "queue": {
                "name": "offer_unanswered",
                "waiting_for": "The person's answer to an offer that was sent to them.",
                "waiting": 4,
                "since": "This list does not say when an offer was sent. A row gives the \
                          offer's deadline instead: expires_at, with days_left while it is Open \
                          and days_overdue once it is Expired.",
                "sorted_by": "name"
            },
            "scope": scope("Batch 2", true, "application batch"),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, which batch is current, then the one page of the list. No number of days
    // is sent: what an extension would give is not this tool's business.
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
                "method": "offer.extendable",
                "params": { "batch": "Batch 2" },
                "slice": { "offset": 0, "limit": 25 }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn offer_expired_not_told_lists_only_the_people_nobody_has_told() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "queue": "offer_expired_not_told" }))
        .await;

    // Four offers have expired. One person was told and one has the email on its way: the
    // other two are the queue, which is what the portal itself counts as pending.
    assert_eq!(
        reply.json(),
        json!({
            "offer_expired_not_told": [
                {
                    "application_id": ASHA,
                    "name": "Asha Verma",
                    "email": "asha.verma@example.com",
                    "schedule": "full_time",
                    "waiting_since_on": "2026-12-22",
                    "waiting_days": 3,
                    "expires_at": "2026-12-22T18:29:59.000Z",
                    "start_on": "2027-01-11"
                },
                {
                    // The email was sent and failed, so they still have not been told.
                    "application_id": ROHAN,
                    "name": "Rohan Mehta, ph [phone removed]",
                    "email": "rohan.mehta@example.com",
                    "schedule": "part_time",
                    "waiting_since_on": "2026-12-20",
                    "waiting_days": 5,
                    "expires_at": "2026-12-20T18:29:59.000Z",
                    "start_on": "2027-01-11",
                    "notice_email": { "status": "failed", "at": "2026-12-21T04:00:07.000Z" }
                }
            ],
            "page": { "page": 1, "page_size": 25, "total": 2, "has_more": false },
            "queue": {
                "name": "offer_expired_not_told",
                "waiting_for": "Being told that their offer has closed: its deadline passed \
                                without an answer, and no \"Offer expired\" email has reached \
                                them.",
                "waiting": 2,
                "since": "waiting_since_on is the day in India on which the offer's deadline \
                          passed.",
                "sorted_by": "the offer's deadline, the latest first",
                "expired_unanswered": 4,
                "people_checked": 4,
                "complete": true
            },
            "scope": scope("Batch 2", true, "application batch"),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // The list is read from its start, as many rows as one slice holds, and narrowed here.
    assert_eq!(
        server.staff.reads()[1],
        json!({
            "method": "offer.expiredNotices",
            "params": { "batch": "Batch 2" },
            "slice": { "offset": 0, "limit": 100 }
        })
    );
    assert_eq!(server.staff.reads().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn onboarding_not_submitted_lists_who_accepted_and_has_not_sent_the_form() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "queue": "onboarding_not_submitted" }))
        .await;
    let answer = reply.json();

    assert_eq!(
        answer["onboarding_not_submitted"],
        json!([
            {
                "application_id": ASHA,
                "name": "Asha Verma",
                "email": "asha.verma@example.com",
                "schedule": "full_time",
                "onboarding_status": "Not started",
                "start_on": "2027-01-11",
                "days_until_start": 17,
                "reminded_in_last_day": false
            },
            {
                // The internship began four days ago and the form is still a draft.
                "application_id": ROHAN,
                "name": "Rohan Mehta (mob [phone removed])",
                "email": "rohan.mehta@example.com",
                "schedule": "part_time",
                "onboarding_status": "Draft",
                "start_on": "2026-12-21",
                "days_since_start": 4,
                "last_reminder_at": "2026-12-24T09:15:00.000Z",
                "reminded_in_last_day": true,
                "reminder_email": { "status": "sent", "at": "2026-12-24T09:15:06.000Z" }
            },
            {
                // No start day was sent: none is shown, and no count of days either.
                "application_id": ZOYA,
                "name": "Zoya Khan",
                "email": "zoya.khan@example.com",
                "schedule": "full_time",
                "onboarding_status": "Not started",
                "last_reminder_at": "2026-12-20T09:15:00.000Z",
                "reminded_in_last_day": false,
                "reminder_email": { "status": "failed", "at": "2026-12-20T09:15:04.000Z" }
            }
        ])
    );
    assert_eq!(
        answer["queue"],
        json!({
            "name": "onboarding_not_submitted",
            "waiting_for": "The person's onboarding form: they accepted an offer and have not \
                            submitted it.",
            "waiting": 3,
            "since": "This list does not say when the offer was accepted. A row gives the \
                      first day of the internship instead: start_on, with days_until_start or \
                      days_since_start.",
            "sorted_by": "name",
            "batch_rule": BATCH_RULE
        })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 3, "has_more": false })
    );
    assert_eq!(answer["scope"], scope("Batch 2", true, "application batch"));
    assert_nothing_leaked(&reply);
    assert_eq!(
        server.staff.reads()[1],
        json!({
            "method": "onboarding.pending",
            "params": { "batch": "Batch 2" },
            "slice": { "offset": 0, "limit": 25 }
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn onboarding_to_approve_says_who_is_ready_and_nothing_of_the_form_itself() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "queue": "onboarding_to_approve" }))
        .await;
    let answer = reply.json();

    assert_eq!(
        answer["onboarding_to_approve"],
        json!([
            {
                "application_id": ASHA,
                "name": "Asha Verma",
                "email": "asha.verma@example.com",
                "schedule": "full_time",
                "role": "Software Engineer Intern",
                "start_on": "2027-01-11",
                "offer_route": "formal",
                "already_joined": false,
                "submitted_at": "2026-12-22T10:30:00.000Z",
                "waiting_since_on": "2026-12-22",
                "waiting_days": 3,
                "ready": true,
                "missing_documents": [],
                "documents_to_review": 1
            },
            {
                // Joined directly: already an intern, with documents still to come. The form
                // was never submitted, so there is no day to count from.
                "application_id": ROHAN,
                "name": "Rohan Mehta",
                "email": "rohan.mehta@example.com",
                "schedule": "part_time",
                "role": "Product Design Intern",
                "start_on": "2026-12-14",
                "offer_route": "instant",
                "already_joined": true,
                "ready": false,
                "not_ready_because": "Missing: ID proof, Bank details (send to [phone removed]).",
                "missing_documents": ["ID proof", "Bank details (send to [phone removed])"]
            },
            {
                // Submitted at 01:30 on the 20th in India, which is still the 19th in UTC.
                "application_id": ZOYA,
                "name": "Zoya Khan",
                "email": "zoya.khan@example.com",
                "schedule": "full_time",
                "role": "Software Engineer Intern",
                "start_on": "2027-01-18",
                "offer_route": "formal",
                "already_joined": false,
                "submitted_at": "2026-12-19T20:00:00.000Z",
                "waiting_since_on": "2026-12-20",
                "waiting_days": 5,
                "ready": false,
                "not_ready_because": "Waiting for a new upload: ID proof. Standup on [link \
                                      removed] chat [link removed]",
                "missing_documents": []
            }
        ])
    );
    assert_eq!(
        answer["queue"],
        json!({
            "name": "onboarding_to_approve",
            "waiting_for": "An admin's approval of their onboarding.",
            "waiting": 3,
            "ready_to_approve": 1,
            "since": "waiting_since_on is the day in India on which the onboarding form was \
                      submitted.",
            "sorted_by": "name",
            "batch_rule": BATCH_RULE
        })
    );
    // The form's phone, location, college, skills and resume, and each document's file name
    // and reviewer's note, are in the reply and in no answer.
    assert_nothing_leaked(&reply);
    assert_eq!(
        server.staff.reads()[1],
        json!({
            "method": "onboarding.reviewQueue",
            "params": { "batch": "Batch 2" },
            "slice": { "offset": 0, "limit": 25 }
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_handbook_queue_without_a_handbook_lists_the_handbooks_and_guesses_none() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "queue": "handbook_not_acknowledged" }))
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "handbooks": [
                {
                    "handbook_id": HANDBOOK,
                    "title": "Intern handbook",
                    "status": "Published",
                    "version": 3,
                    "published_at": "2026-11-02T05:00:00.000Z",
                    "requires_acknowledgement": true,
                    "locks_work": true,
                    "audience_count": 16,
                    "acknowledged_count": 11,
                    "not_acknowledged_count": 5
                },
                {
                    "handbook_id": "HBK-11111111-2222-4333-8444-000000000002",
                    "title": "Part-time rules (standup [link removed] desk [phone removed])",
                    "status": "Published",
                    "version": 1,
                    "published_at": "2026-11-20T05:00:00.000Z",
                    "requires_acknowledgement": true,
                    "locks_work": false,
                    "for_batches": ["Batch 1"],
                    "for_schedules": ["part_time"],
                    "for_role_ids": ["software-engineer"],
                    "audience_count": 4,
                    "acknowledged_count": 4,
                    "not_acknowledged_count": 0
                },
                {
                    // It asks for no acknowledgement: nobody is counted as having given one,
                    // and nobody as still owing one.
                    "handbook_id": "HBK-11111111-2222-4333-8444-000000000003",
                    "title": "Code of conduct, chat [link removed]",
                    "status": "Published",
                    "version": 2,
                    "published_at": "2026-10-01T05:00:00.000Z",
                    "requires_acknowledgement": false,
                    "locks_work": false,
                    "audience_count": 16
                },
                {
                    // Not published: nobody is asked yet.
                    "handbook_id": "HBK-11111111-2222-4333-8444-000000000004",
                    "title": "Sales playbook",
                    "status": "Draft",
                    "version": 0,
                    "requires_acknowledgement": true,
                    "locks_work": true,
                    "for_role_ids": ["sales"],
                    "audience_count": 0,
                    "acknowledged_count": 0
                }
            ],
            "queue": {
                "name": "handbook_not_acknowledged",
                "waiting_for": "The person's acknowledgement of the handbook.",
                "since": "waiting_since_on is the day in India on which the person was asked \
                          to acknowledge this version of the handbook.",
                "batch_rule": BATCH_RULE,
                "next_step": "Call again with the handbook_id of one handbook to get the \
                              people who have not acknowledged it. A handbook that names no \
                              batches, schedules or roles is for everyone."
            },
            "scope": scope("Batch 2", true, "intern's batch"),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // The handbooks and their counts, for the batch: nobody's people were read.
    assert_eq!(
        server.staff.reads(),
        [
            json!({ "method": "program.batches" }),
            json!({ "method": "handbook.list", "params": { "batch": "Batch 2" } }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_handbook_queue_lists_who_still_has_to_acknowledge_one_handbook() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "queue": "handbook_not_acknowledged", "handbook_id": HANDBOOK, "batch": "all" }),
        )
        .await;

    // Six people are in the handbook's audience. Two have acknowledged it and one has
    // completed the internship: the other three are the queue.
    assert_eq!(
        reply.json(),
        json!({
            "handbook_not_acknowledged": [
                {
                    "application_id": ASHA,
                    "name": "Asha Verma",
                    "email": "asha.verma@example.com",
                    "schedule": "full_time",
                    "batch": "Batch 1",
                    "role": "Software Engineer Intern",
                    "role_id": "software-engineer",
                    "stage": "Active intern",
                    "handbook_status": "Not opened",
                    "invited_at": "2026-12-15T05:00:00.000Z",
                    "waiting_since_on": "2026-12-15",
                    "waiting_days": 10,
                    "invite_email": { "status": "sent", "at": "2026-12-15T05:00:09.000Z" }
                },
                {
                    // Acknowledged version 1; version 2 asks for it again.
                    "application_id": ROHAN,
                    "name": "Rohan Mehta (call [phone removed])",
                    "email": "rohan.mehta@example.com",
                    "schedule": "part_time",
                    "batch": "Batch 1",
                    "role": "Product Design Intern",
                    "role_id": "product-design",
                    "stage": "Active intern",
                    "handbook_status": "Needs re-acknowledging",
                    "invited_at": "2026-12-01T05:00:00.000Z",
                    "waiting_since_on": "2026-12-01",
                    "waiting_days": 24,
                    "opened_at": "2026-10-20T05:30:00.000Z",
                    "read_at": "2026-10-20T05:55:00.000Z",
                    "last_reminder_at": "2026-12-25T06:00:00.000Z",
                    "last_acknowledged_version": 1,
                    "last_acknowledged_at": "2026-10-20T06:00:00.000Z",
                    "invite_email": { "status": "sent", "at": "2026-12-01T05:00:07.000Z" },
                    "reminder_email": { "status": "failed", "at": "2026-12-25T06:00:05.000Z" }
                },
                {
                    // Not asked by email yet, so there is no day to count from.
                    "application_id": ZOYA,
                    "name": "Zoya Khan",
                    "email": "zoya.khan@example.com",
                    "schedule": "full_time",
                    "batch": "Batch 2 (standup [link removed])",
                    "role": "Software Engineer Intern, chat [link removed]",
                    "role_id": "software-engineer",
                    "stage": "Onboarding submitted",
                    "handbook_status": "Read",
                    "opened_at": "2026-12-23T08:00:00.000Z",
                    "read_at": "2026-12-23T08:31:00.000Z"
                }
            ],
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "queue": {
                "name": "handbook_not_acknowledged",
                "waiting_for": "The person's acknowledgement of the handbook.",
                "waiting": 3,
                "since": "waiting_since_on is the day in India on which the person was asked \
                          to acknowledge this version of the handbook.",
                "sorted_by": "name",
                "batch_rule": BATCH_RULE,
                "handbook": {
                    "handbook_id": HANDBOOK,
                    "title": "Intern handbook",
                    "status": "Published",
                    "version": 3,
                    "published_at": "2026-11-02T05:00:00.000Z",
                    "requires_acknowledgement": true,
                    "locks_work": true
                },
                "statuses": [
                    { "name": "Acknowledged", "count": 2 },
                    { "name": "Needs re-acknowledging", "count": 1 },
                    { "name": "Not opened", "count": 1 },
                    { "name": "Opened", "count": 1 },
                    { "name": "Read", "count": 1 }
                ],
                "can_be_reminded_now": 2,
                "people_checked": 6,
                "complete": true
            },
            "scope": scope("all", false, "intern's batch"),
            "truncated": false
        })
    );
    // The name each person typed to sign an acknowledgement is in the reply and in no answer.
    assert_nothing_leaked(&reply);
    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": "handbook.tracking",
            "params": { "id": HANDBOOK },
            "slice": { "offset": 0, "limit": 100 }
        })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn applications_not_processed_says_for_each_person_what_they_wait_for() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "queue": "applications_not_processed" }))
        .await;
    let answer = reply.json();

    assert_eq!(
        answer["applications_not_processed"],
        json!([
            {
                "application_id": ASHA,
                "name": "Asha Verma",
                "email": "asha.verma@example.com",
                "schedule": "full_time",
                "batch": "Batch 2",
                "role": "Software Engineer Intern",
                "status": "Applied",
                "waiting_for": "a decision on the application",
                "waiting_since_on": "2026-11-28",
                "waiting_days": 27
            },
            {
                "application_id": ROHAN,
                "name": "Rohan Mehta, tel [phone removed]",
                "email": "rohan.mehta@example.com",
                "schedule": "part_time",
                "batch": "Batch 2 (standup [link removed])",
                "role": "Product Design Intern, chat [link removed]",
                "status": "Under Review",
                "waiting_for": "a decision on the application",
                "waiting_since_on": "2026-12-10",
                "waiting_days": 15
            },
            {
                // Rejected, and the email failed. Since when is not told, and not made up
                // from the day they applied.
                "application_id": ZOYA,
                "name": "Zoya Khan",
                "email": "zoya.khan@example.com",
                "schedule": "full_time",
                "batch": "Batch 2",
                "role": "Software Engineer Intern",
                "status": "Rejected",
                "waiting_for": "the rejection email",
                "rejection_email": { "status": "failed", "at": "2026-12-20T05:00:04.000Z" }
            },
            {
                "application_id": KABIR,
                "name": "Kabir Das",
                "email": "kabir.das@example.com",
                "schedule": "full_time",
                "batch": "Batch 2",
                "role": "Software Engineer Intern",
                "status": "Rejected",
                "waiting_for": "the rejection email",
                "rejection_email": { "status": "queued", "at": "2026-12-25T06:29:00.000Z" },
                "note": "The rejection email is already on its way."
            }
        ])
    );
    assert_eq!(
        answer["queue"],
        json!({
            "name": "applications_not_processed",
            "waiting_for": "A decision on the application; or, for someone who was rejected, \
                            the rejection email they never got. Each row says which.",
            "waiting": 4,
            "not_decided": 2,
            "rejected_not_emailed": 2,
            "since": "waiting_since_on is the day the application was received (a UTC day). \
                      For someone who waits for the rejection email, the portal does not say \
                      since when.",
            "sorted_by": "the day the application was received, the earliest first"
        })
    );
    assert_eq!(answer["scope"], scope("Batch 2", true, "application batch"));
    assert_nothing_leaked(&reply);
    assert_eq!(
        server.staff.reads()[1],
        json!({
            "method": "application.unprocessed",
            "params": { "batch": "Batch 2" },
            "slice": { "offset": 0, "limit": 25 }
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn selected_without_offer_is_the_applications_pages_own_filter() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "queue": "selected_without_offer" }))
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "selected_without_offer": [
                {
                    "application_id": ASHA,
                    "name": "Asha Verma",
                    "email": "asha.verma@example.com",
                    "schedule": "full_time",
                    "batch": "Batch 2",
                    "role": "Software Engineer Intern",
                    "role_id": "software-engineer",
                    "applied_on": "2026-11-20",
                    "selected_at": "2026-12-18T09:00:00.000Z",
                    "waiting_since_on": "2026-12-18",
                    "waiting_days": 7
                },
                {
                    // Selected at 01:30 today in India: today, and no days yet.
                    "application_id": ROHAN,
                    "name": "Rohan Mehta (WhatsApp [phone removed])",
                    "email": "rohan.mehta@example.com",
                    "schedule": "part_time",
                    "batch": "Batch 2 (standup [link removed])",
                    "role": "Product Design Intern, chat [link removed]",
                    "role_id": "product-design",
                    "applied_on": "2026-12-01",
                    "selected_at": "2026-12-24T20:00:00.000Z",
                    "waiting_since_on": "2026-12-25",
                    "waiting_days": 0
                },
                {
                    // An older record without the moment its status changed.
                    "application_id": ZOYA,
                    "name": "Zoya Khan",
                    "email": "zoya.khan@example.com",
                    "schedule": "full_time",
                    "batch": "Batch 2",
                    "role": "Software Engineer Intern",
                    "role_id": "software-engineer",
                    "applied_on": "2026-12-05"
                }
            ],
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "queue": {
                "name": "selected_without_offer",
                "waiting_for": "An offer: the application is at Selected, with no accepted offer and no \
                                unanswered one, not even one past its deadline (that is in offer_unanswered).",
                "waiting": 3,
                "since": "waiting_since_on is the day in India on which the application \
                          became Selected.",
                "sorted_by": "the day the application was received, the earliest first"
            },
            "scope": scope("Batch 2", true, "application batch"),
            "truncated": false
        })
    );
    // Phone, location, notes, bio, links, timeline, scores and ids of the stored application
    // are in the reply and in no answer.
    assert_nothing_leaked(&reply);
    assert!(!reply.text.contains("8.4") && !reply.text.contains("4.5"));

    // This read has pages of its own: the staff API filters, sorts and pages.
    assert_eq!(
        server.staff.params_of("application.list"),
        json!({
            "batch": "Batch 2",
            "page": 1,
            "pageSize": 25,
            "status": "Selected",
            "withoutOffer": true,
            "sortField": "appliedOn",
            "sortDirection": "asc"
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    for (queue, ..) in SLICED {
        let older = server.call(TOOL, asking(queue)).await;
        let newer = server.call_modern(TOOL, asking(queue)).await;
        assert_eq!(older.text, newer.text, "{queue}");
        assert!(older.json()[queue].is_array(), "{queue}");
    }
}

// ---------------------------------------------------------------------------------------------
// Paging
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_of_a_list_that_is_shown_as_it_is_is_cut_by_the_staff_api() {
    let server = server().await;
    for (queue, method, name, _) in [SLICED[0], SLICED[2], SLICED[3], SLICED[5]] {
        server.staff.forget();
        // The third page of one row each: the staff API cuts it, and says how many there are.
        server.staff.answer(method, sliced(name, 2, 1));
        let reply = server
            .call(
                TOOL,
                json!({ "queue": queue, "batch": "all", "page": 3, "page_size": 1 }),
            )
            .await;
        let answer = reply.json();
        assert_eq!(
            server.staff.reads(),
            [json!({ "method": method, "slice": { "offset": 2, "limit": 1 } })],
            "{queue}"
        );
        let total = fixture(name)["items"].as_array().unwrap().len();
        assert_eq!(
            answer["page"],
            json!({ "page": 3, "page_size": 1, "total": total, "has_more": total > 3 }),
            "{queue}"
        );
        assert_eq!(answer[queue].as_array().unwrap().len(), 1, "{queue}");
        assert_eq!(answer[queue][0]["application_id"], ZOYA, "{queue}");
        assert_eq!(answer["queue"]["waiting"], total, "{queue}");
    }

    // The largest page, far into a long list.
    server.staff.forget();
    server.staff.answer(
        "offer.extendable",
        Answer::sliced(json!({ "count": 12_345, "items": [] }), 4_950, 50, 12_345),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "offer_unanswered", "batch": "all", "page": 100, "page_size": 50 }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.reads()[0]["slice"],
        json!({ "offset": 4_950, "limit": 50 })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 100, "page_size": 50, "total": 12_345, "has_more": true })
    );
    assert_eq!(answer["offer_unanswered"], json!([]));
    // An empty page of a list that is not empty is not "nobody is waiting".
    assert_eq!(answer["queue"]["waiting"], 12_345);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_of_a_list_that_is_narrowed_here_is_cut_here() {
    let server = server().await;
    // Two people have not been told. The second page of one row is the second of them.
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "offer_expired_not_told", "batch": "all", "page": 2, "page_size": 1 }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "offer.expiredNotices", "slice": { "offset": 0, "limit": 100 } })],
        "the list is read from its start whatever the page"
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 1, "total": 2, "has_more": false })
    );
    assert_eq!(
        answer["offer_expired_not_told"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["application_id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [ROHAN]
    );

    // The same for a handbook: three people wait, two to a page.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({
                "queue": "handbook_not_acknowledged",
                "handbook_id": HANDBOOK,
                "batch": "all",
                "page": 2,
                "page_size": 2
            }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 2, "total": 3, "has_more": false })
    );
    assert_eq!(
        answer["handbook_not_acknowledged"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["application_id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [ZOYA]
    );
    // A page beyond the last one is empty, and the count of who waits stays.
    let beyond = server
        .call(
            TOOL,
            json!({
                "queue": "handbook_not_acknowledged",
                "handbook_id": HANDBOOK,
                "batch": "all",
                "page": 9
            }),
        )
        .await
        .json();
    assert_eq!(beyond["handbook_not_acknowledged"], json!([]));
    assert_eq!(beyond["page"]["total"], 3);
    assert_eq!(beyond["queue"]["waiting"], 3);

    // The list with pages of its own gets the page and its size as params.
    server.staff.forget();
    let reply = server
        .call(
            TOOL,
            json!({ "queue": "selected_without_offer", "batch": "all", "page": 4, "page_size": 50 }),
        )
        .await;
    assert!(!reply.is_error, "{}", reply.text);
    let params = server.staff.params_of("application.list");
    assert_eq!(
        (&params["page"], &params["pageSize"]),
        (&json!(4), &json!(50))
    );
    assert_eq!(
        reply.json()["page"],
        json!({ "page": 4, "page_size": 50, "total": 3, "has_more": false })
    );
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let handbook_id = "INVALID_REQUEST: handbook_id must be a handbook id: \"HBK-\" followed by \
        letters, digits and dashes. Call list_followups with queue handbook_not_acknowledged \
        and no handbook_id to get the handbooks and their ids.";
    let cases: Vec<(Value, &str)> = vec![
        (
            json!({ "queue": "offer_unanswered", "page_size": 51 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "queue": "offer_unanswered", "page_size": 0 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "queue": "selected_without_offer", "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "queue": "onboarding_to_approve", "page": 100_001 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "queue": "offer_unanswered", "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "queue": "offer_unanswered", "batch": "Batch\n2" }),
            "INVALID_REQUEST: batch must be plain text on one line, without tabs, line breaks \
             or other control characters.",
        ),
        (
            json!({ "queue": "handbook_not_acknowledged", "handbook_id": "Intern handbook" }),
            handbook_id,
        ),
        (
            // A person's id is not a handbook's.
            json!({ "queue": "handbook_not_acknowledged", "handbook_id": ASHA }),
            handbook_id,
        ),
        (
            json!({ "queue": "handbook_not_acknowledged", "handbook_id": "HBK-" }),
            handbook_id,
        ),
        (
            // It belongs to one queue, and is not quietly ignored with another.
            json!({ "queue": "offer_unanswered", "handbook_id": HANDBOOK }),
            "INVALID_REQUEST: handbook_id only goes with queue handbook_not_acknowledged. Leave \
             it out for any other queue.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }

    // What does not fit the schema is refused before the tool runs: no queue, a queue or a
    // schedule there is not, an argument this tool does not have, a wrong type.
    for (arguments, problem) in [
        (json!({}), "missing field `queue`"),
        (json!({ "batch": "Batch 2" }), "missing field `queue`"),
        (json!({ "queue": "offers_unanswered" }), "unknown variant"),
        (json!({ "queue": "all" }), "unknown variant"),
        (json!({ "queue": "Offer unanswered" }), "unknown variant"),
        (
            json!({ "queue": ["offer_unanswered", "selected_without_offer"] }),
            "invalid type",
        ),
        (
            json!({ "queue": "offer_unanswered", "schedule": "Full-time" }),
            "unknown variant",
        ),
        (
            json!({ "queue": "offer_unanswered", "days": 7 }),
            "unknown field `days`",
        ),
        (
            json!({ "queue": "offer_unanswered", "only_actionable": true }),
            "unknown field `only_actionable`",
        ),
        (
            json!({ "queue": "offer_unanswered", "test_mode": true }),
            "unknown field `test_mode`",
        ),
        (
            json!({ "queue": "offer_unanswered", "application_id": ASHA }),
            "unknown field `application_id`",
        ),
        (
            json!({ "queue": "offer_unanswered", "page": "2" }),
            "invalid type",
        ),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert!(
            reply.error().starts_with("INVALID_REQUEST: ") && reply.text.contains(problem),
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
async fn every_queue_browses_the_current_batch_unless_one_is_named() {
    let server = server().await;
    let mut reads: Vec<(&str, &str)> = SLICED
        .iter()
        .map(|(queue, method, ..)| (*queue, *method))
        .collect();
    reads.push(("selected_without_offer", "application.list"));

    for (queue, method) in reads {
        let basis = if queue == "handbook_not_acknowledged" {
            "intern's batch"
        } else {
            "application batch"
        };
        // No batch: the current one, asked of the staff API, and the answer says so. A
        // handbook_id picks a handbook, not a person: it is no reason to look everywhere.
        // (Which batch that is was asked once, and is remembered for half a minute.)
        server.staff.forget();
        let answer = server.call(TOOL, asking(queue)).await.json();
        assert_eq!(
            server.staff.params_of(method)["batch"],
            "Batch 2",
            "{queue}"
        );
        assert_eq!(answer["scope"], scope("Batch 2", true, basis), "{queue}");

        // A batch by its name, and a schedule: both go to the read as they are.
        server.staff.forget();
        let answer = server
            .call(
                TOOL,
                asking_with(
                    queue,
                    json!({ "batch": "  Winter cohort ", "schedule": "part_time" }),
                ),
            )
            .await
            .json();
        let params = server.staff.params_of(method);
        assert_eq!(
            (&params["batch"], &params["schedule"]),
            (&json!("Winter cohort"), &json!("part_time")),
            "{queue}"
        );
        assert_eq!(
            server.staff.reads().len(),
            1,
            "{queue}: nobody had to ask which batch is current"
        );
        assert_eq!(
            answer["scope"],
            json!({
                "batch": "Winter cohort",
                "batch_was_default": false,
                "batch_basis": basis,
                "schedule": "part_time",
                "test_mode": false
            }),
            "{queue}"
        );

        // Every batch: no batch is sent at all.
        for all in ["all", "ALL"] {
            server.staff.forget();
            let answer = server
                .call(TOOL, asking_with(queue, json!({ "batch": all })))
                .await
                .json();
            let params = server.staff.params_of(method);
            assert!(params.get("batch").is_none(), "{queue}: {params}");
            assert!(params.get("schedule").is_none(), "{queue}: {params}");
            assert_eq!(answer["scope"], scope("all", false, basis), "{queue}");
        }
    }

    // The list of handbooks follows the same rule.
    server.staff.forget();
    server
        .call(
            TOOL,
            json!({ "queue": "handbook_not_acknowledged", "batch": "Batch 1", "schedule": "full_time" }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": "handbook.list",
            "params": { "batch": "Batch 1", "schedule": "full_time" }
        })]
    );
    server.staff.forget();
    server
        .call(
            TOOL,
            json!({ "queue": "handbook_not_acknowledged", "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(server.staff.reads(), [json!({ "method": "handbook.list" })]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_waiting_in_the_default_batch_names_the_other_batches() {
    let server = server().await;
    let hint = "Nothing matched in Batch 2, the current batch, which was used because no batch \
        was given. To look elsewhere, pass batch with one of the names in other_batches, or \
        batch \"all\" for every batch.";
    let others = json!([
        { "name": "Batch 1", "applicants": 240, "interns": 12 },
        { "name": "Winter cohort", "applicants": 0, "interns": 4 }
    ]);
    let empty = |data: Value| Answer::sliced(data, 0, 25, 0);
    let scanned = |data: Value| Answer::sliced(data, 0, 100, 0);
    server.staff.answer(
        "offer.extendable",
        empty(json!({ "count": 0, "items": [] })),
    );
    server.staff.answer(
        "offer.expiredNotices",
        scanned(json!({ "count": 0, "pending": 0, "items": [] })),
    );
    server.staff.answer(
        "onboarding.pending",
        empty(json!({ "count": 0, "items": [] })),
    );
    server.staff.answer(
        "onboarding.reviewQueue",
        empty(json!({ "count": 0, "ready": 0, "checklist": [], "items": [] })),
    );
    let mut nobody = fixture("followups__handbook_tracking");
    nobody["items"] = json!([]);
    nobody["total"] = json!(0);
    nobody["counts"] = json!({});
    nobody["remindable"] = json!(0);
    server.staff.answer("handbook.tracking", scanned(nobody));
    server.staff.answer(
        "application.unprocessed",
        empty(json!({ "count": 0, "unprocessed": 0, "noEmail": 0, "items": [] })),
    );
    server.staff.answer(
        "application.list",
        Answer::data(json!({ "items": [], "total": 0, "page": 1, "pageSize": 25 })),
    );

    let mut queues: Vec<&str> = SLICED.iter().map(|(queue, ..)| *queue).collect();
    queues.push("selected_without_offer");
    for queue in queues {
        let answer = server.call(TOOL, asking(queue)).await.json();
        assert_eq!(answer[queue], json!([]), "{queue}");
        assert_eq!(answer["page"]["total"], 0, "{queue}");
        assert_eq!(answer["queue"]["waiting"], 0, "{queue}");
        assert_eq!(answer["scope"]["batch"], "Batch 2", "{queue}");
        assert_eq!(answer["scope"]["other_batches"], others, "{queue}");
        assert_eq!(answer["scope"]["batch_hint"], hint, "{queue}");

        // A batch that was named and holds nobody points at the others as well, in other
        // words; every batch has nowhere else to point at.
        let named = server
            .call(TOOL, asking_with(queue, json!({ "batch": "Batch 1" })))
            .await
            .json();
        assert_eq!(
            named["scope"]["batch_hint"],
            "Nothing matched in Batch 1. To look elsewhere, pass batch with one of the names in \
             other_batches, or batch \"all\" for every batch.",
            "{queue}"
        );
        let everywhere = server
            .call(TOOL, asking_with(queue, json!({ "batch": "all" })))
            .await
            .json();
        assert_eq!(everywhere[queue], json!([]), "{queue}");
        assert!(
            everywhere["scope"].get("other_batches").is_none(),
            "{queue}"
        );
        assert!(everywhere["scope"].get("batch_hint").is_none(), "{queue}");
    }

    // Handbooks that nobody in this batch is asked to read: the people are in another batch.
    let mut handbooks = fixture("followups__handbook_list");
    for handbook in handbooks["items"].as_array_mut().unwrap() {
        handbook["audienceCount"] = json!(0);
        handbook["acknowledgedCount"] = json!(0);
    }
    server
        .staff
        .answer("handbook.list", Answer::data(handbooks));
    let answer = server
        .call(TOOL, json!({ "queue": "handbook_not_acknowledged" }))
        .await
        .json();
    assert_eq!(answer["handbooks"].as_array().unwrap().len(), 4);
    assert_eq!(answer["scope"]["other_batches"], others);
    assert_eq!(answer["scope"]["batch_hint"], hint);
    // No handbook reaches the batch at all.
    server.staff.answer(
        "handbook.list",
        Answer::data(json!({ "items": [], "total": 0 })),
    );
    let answer = server
        .call(TOOL, json!({ "queue": "handbook_not_acknowledged" }))
        .await
        .json();
    assert_eq!(answer["handbooks"], json!([]));
    assert_eq!(answer["scope"]["batch_hint"], hint);
}

// ---------------------------------------------------------------------------------------------
// Lists that are narrowed here
// ---------------------------------------------------------------------------------------------

/// One row of `offer.expiredNotices`.
fn expired(number: usize, notified: bool) -> Value {
    json!({
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "name": format!("Person {number}"),
        "email": format!("person{number}@example.com"),
        "scheduleId": "full_time",
        "expiresOn": "2026-12-20T18:29:59.000Z",
        "startOn": "2027-01-11",
        "notified": notified,
        "notifiedAt": null,
        "blocked": null,
        "delivery": null
    })
}

/// One slice of `offer.expiredNotices`: rows `from..to`, of which every third has not been
/// told, out of a list of `total` in which the portal counts `pending`.
fn expired_slice(from: usize, to: usize, total: u64, pending: u64) -> Answer {
    let rows: Vec<Value> = (from..to)
        .map(|number| expired(number, number % 3 != 0))
        .collect();
    Answer::sliced(
        json!({ "count": total, "pending": pending, "items": rows }),
        from as u64,
        100,
        total,
    )
}

/// One row of `handbook.tracking`.
fn tracked(number: usize, status: &str) -> Value {
    json!({
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "name": format!("Person {number}"),
        "email": format!("person{number}@example.com"),
        "batch": "Batch 1",
        "scheduleId": "full_time",
        "program": "Software Engineer Intern",
        "programId": "software-engineer",
        "stage": "Active intern",
        "readOnly": false,
        "status": status,
        "invitedAt": "2026-12-15T05:00:00.000Z",
        "acknowledgement": { "version": 1, "at": "2026-10-20T06:00:00.000Z", "name": "CANARY-typed-name" }
    })
}

/// One slice of `handbook.tracking`: rows `from..to`, every fourth not yet acknowledged.
fn tracked_slice(from: usize, to: usize, total: u64) -> Answer {
    let rows: Vec<Value> = (from..to)
        .map(|number| {
            tracked(
                number,
                if number % 4 == 0 {
                    "Opened"
                } else {
                    "Acknowledged"
                },
            )
        })
        .collect();
    let mut data = fixture("followups__handbook_tracking");
    data["items"] = json!(rows);
    data["total"] = json!(total);
    data["counts"] = json!({ "Acknowledged": total - total / 4, "Opened": total / 4 });
    data["remindable"] = json!(total / 4);
    Answer::sliced(data, from as u64, 100, total)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_longer_list_is_read_in_slices_and_narrowed_and_paged_here() {
    let server = server().await;
    // 230 expired offers; every third person (0, 3, ... 228) has not been told: 77 of them.
    server.staff.answer_in_turn(
        "offer.expiredNotices",
        [
            expired_slice(0, 100, 230, 77),
            expired_slice(100, 200, 230, 77),
            expired_slice(200, 230, 230, 77),
        ],
    );
    let reply = server
        .call(
            TOOL,
            json!({
                "queue": "offer_expired_not_told",
                "batch": "Batch 1",
                "schedule": "full_time",
                "page": 2,
                "page_size": 10
            }),
        )
        .await;
    let answer = reply.json();

    // The first slice on its own, then the rest in one batch, each with the same filters.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 3, "whoami, the first slice, and one batch");
    let slice = |offset: u64| {
        json!({
            "method": "offer.expiredNotices",
            "params": { "batch": "Batch 1", "schedule": "full_time" },
            "slice": { "offset": offset, "limit": 100 }
        })
    };
    assert_eq!(seen[1].path, "/staff/v1/call");
    assert_eq!(seen[1].calls(), [slice(0)]);
    assert_eq!(seen[2].path, "/staff/v1/batch");
    assert_eq!(seen[2].calls(), [slice(100), slice(200)]);

    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 10, "total": 77, "has_more": true })
    );
    let listed: Vec<&str> = answer["offer_expired_not_told"]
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
    assert_eq!(answer["queue"]["waiting"], 77);
    assert_eq!(answer["queue"]["expired_unanswered"], 230);
    assert_eq!(answer["queue"]["people_checked"], 230);
    assert_eq!(answer["queue"]["complete"], true);
    assert!(answer["queue"].get("note").is_none());
    assert_nothing_leaked(&reply);

    // A handbook's people, the same way: 150 of them, every fourth still to acknowledge.
    server.staff.forget();
    server.staff.answer_in_turn(
        "handbook.tracking",
        [tracked_slice(0, 100, 150), tracked_slice(100, 150, 150)],
    );
    let reply = server
        .call(
            TOOL,
            json!({ "queue": "handbook_not_acknowledged", "handbook_id": HANDBOOK, "batch": "all" }),
        )
        .await;
    let answer = reply.json();
    let slices: Vec<Value> = server
        .staff
        .reads()
        .iter()
        .map(|read| read["slice"].clone())
        .collect();
    assert_eq!(
        slices,
        [
            json!({ "offset": 0, "limit": 100 }),
            json!({ "offset": 100, "limit": 100 })
        ]
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 38, "has_more": true })
    );
    assert_eq!(answer["queue"]["waiting"], 38);
    assert_eq!(answer["queue"]["people_checked"], 150);
    assert_eq!(answer["queue"]["complete"], true);
    assert_eq!(
        answer["queue"]["statuses"],
        json!([{ "name": "Acknowledged", "count": 113 }, { "name": "Opened", "count": 37 }]),
        "the portal's own counts, over everyone the handbook is for"
    );
    // An earlier acknowledgement is told by its version and day, never by the typed name.
    assert_eq!(
        answer["handbook_not_acknowledged"][0]["last_acknowledged_version"],
        1
    );
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_list_of_more_than_500_is_checked_in_part_and_the_answer_says_so() {
    let server = server().await;
    // 1,240 expired offers: five slices are read and no more. The portal counts 410 people who
    // have not been told; among the first 500, 167 were found (0, 3, ... 498).
    server.staff.answer_in_turn(
        "offer.expiredNotices",
        (0..5).map(|slice| expired_slice(slice * 100, slice * 100 + 100, 1_240, 410)),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "offer_expired_not_told", "batch": "all" }),
        )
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
        "the people found among the 500 that were checked"
    );
    assert_eq!(
        answer["queue"]["waiting"], 410,
        "the portal's own count covers everybody"
    );
    assert_eq!(answer["queue"]["expired_unanswered"], 1_240);
    assert_eq!(answer["queue"]["people_checked"], 500);
    assert_eq!(answer["queue"]["complete"], false);
    assert_eq!(
        answer["queue"]["note"],
        "Only the first 500 of the 1240 expired offers were checked, so people who are waiting \
         may be missing from the rows. Narrow the list with batch or schedule."
    );
    assert!(
        answer["scope"].get("batch_hint").is_none(),
        "people are waiting: nothing says otherwise"
    );

    // Exactly 500 is all of them.
    server.staff.forget();
    server.staff.answer_in_turn(
        "offer.expiredNotices",
        (0..5).map(|slice| expired_slice(slice * 100, slice * 100 + 100, 500, 167)),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "offer_expired_not_told", "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(server.staff.reads().len(), 5);
    assert_eq!(answer["queue"]["waiting"], 167);
    assert_eq!(answer["queue"]["complete"], true);
    assert!(answer["queue"].get("note").is_none());

    // A handbook for 2,000 people: the count of who waits is of the 500 that were checked, and
    // the answer says that it is not everybody.
    server.staff.forget();
    server.staff.answer_in_turn(
        "handbook.tracking",
        (0..5).map(|slice| tracked_slice(slice * 100, slice * 100 + 100, 2_000)),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "handbook_not_acknowledged", "handbook_id": HANDBOOK, "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(server.staff.reads().len(), 5);
    assert_eq!(answer["page"]["total"], 125);
    assert_eq!(answer["queue"]["waiting_at_least"], 125);
    assert!(answer["queue"].get("waiting").is_none());
    assert_eq!(answer["queue"]["people_checked"], 500);
    assert_eq!(answer["queue"]["complete"], false);
    assert_eq!(
        answer["queue"]["note"],
        "Only the first 500 of the 2000 people this handbook is for were checked, so people who \
         are waiting may be missing from the rows. Narrow the list with batch or schedule."
    );
    // The portal's own counts still cover everybody.
    assert_eq!(
        answer["queue"]["statuses"],
        json!([{ "name": "Acknowledged", "count": 1_500 }, { "name": "Opened", "count": 500 }])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slice_the_batch_had_no_room_for_is_asked_for_again_on_its_own() {
    let server = server().await;
    // Three slices. The staff API answers a batch in one piece of at most 2 MB; the read that
    // no longer fits is refused in its place, and says to ask for it alone.
    server.staff.answer_in_turn(
        "offer.expiredNotices",
        [
            expired_slice(0, 100, 300, 100),
            expired_slice(100, 200, 300, 100),
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch.",
            ),
            expired_slice(200, 300, 300, 100),
        ],
    );
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "offer_expired_not_told", "batch": "all", "page_size": 5 }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"]["total"], 100,
        "every slice was read in the end"
    );
    assert_eq!(answer["queue"]["people_checked"], 300);
    assert_eq!(answer["queue"]["complete"], true);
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
            ("/staff/v1/call", vec![0]),
            ("/staff/v1/batch", vec![100, 200]),
            ("/staff/v1/call", vec![200])
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slice_that_cannot_be_read_fails_the_whole_lookup() {
    let server = server().await;
    // Half a list would be passed off as everyone who has not been told.
    for failure in [
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
        // A slice that came back cut somewhere else than asked.
        expired_slice(300, 350, 150, 50),
        // A slice without its rows.
        Answer::sliced(json!({ "count": 150, "pending": 50 }), 100, 100, 150),
    ] {
        server.staff.answer_in_turn(
            "offer.expiredNotices",
            [expired_slice(0, 100, 150, 50), failure],
        );
        let reply = server
            .call(
                TOOL,
                json!({ "queue": "offer_expired_not_told", "batch": "all" }),
            )
            .await;
        assert!(reply.is_error, "{}", reply.text);
        assert!(
            reply.text.starts_with("SERVICE_UNAVAILABLE: ") || reply.text == UNREADABLE,
            "{}",
            reply.text
        );
        assert!(!reply.text.contains("Person"), "{}", reply.text);
    }
}

// ---------------------------------------------------------------------------------------------
// One handbook
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_handbook_that_asks_nobody_has_nobody_waiting_and_says_why() {
    let server = server().await;
    let asked =
        json!({ "queue": "handbook_not_acknowledged", "handbook_id": HANDBOOK, "batch": "all" });

    // A draft: its audience is listed by the portal, and nobody of it is asked yet.
    let mut draft = fixture("followups__handbook_tracking");
    draft["handbook"]["status"] = json!("Draft");
    server.staff.answer("handbook.tracking", cut(draft, 0, 100));
    let reply = server.call(TOOL, asked.clone()).await;
    let answer = reply.json();
    assert_eq!(answer["handbook_not_acknowledged"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(answer["queue"]["waiting"], 0);
    assert_eq!(answer["queue"]["handbook"]["status"], "Draft");
    assert_eq!(
        answer["queue"]["note"],
        "This handbook is not published (its status is Draft), so nobody is asked to \
         acknowledge it."
    );
    assert_nothing_leaked(&reply);

    // One that asks for no acknowledgement.
    let mut no_ack = fixture("followups__handbook_tracking");
    no_ack["handbook"]["requireAck"] = json!(false);
    server
        .staff
        .answer("handbook.tracking", cut(no_ack, 0, 100));
    let answer = server.call(TOOL, asked.clone()).await.json();
    assert_eq!(answer["handbook_not_acknowledged"], json!([]));
    assert_eq!(
        answer["queue"]["note"],
        "This handbook does not ask for an acknowledgement, so nobody is waiting."
    );
    assert_eq!(
        answer["queue"]["handbook"]["requires_acknowledgement"],
        false
    );

    // Whether a handbook asks is never guessed: a reply that does not say is not understood.
    for missing in ["/handbook", "/handbook/status", "/handbook/requireAck"] {
        let mut odd = fixture("followups__handbook_tracking");
        let (parent, field) = missing.rsplit_once('/').unwrap();
        let holder = if parent.is_empty() {
            &mut odd
        } else {
            odd.pointer_mut(parent).unwrap()
        };
        holder.as_object_mut().unwrap().remove(field);
        server.staff.answer("handbook.tracking", cut(odd, 0, 100));
        assert_eq!(
            server.call(TOOL, asked.clone()).await.error(),
            UNREADABLE,
            "{missing} is missing"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_handbook_there_is_not_is_an_error_that_says_how_to_find_one() {
    let server = server().await;
    server.staff.answer(
        "handbook.tracking",
        Answer::refusal(404, "NOT_FOUND", "Handbook not found."),
    );
    let reply = server
        .call(
            TOOL,
            json!({
                "queue": "handbook_not_acknowledged",
                "handbook_id": "HBK-99999999-9999-4999-8999-999999999999"
            }),
        )
        .await;
    assert_eq!(
        reply.error(),
        "NOT_FOUND: Handbook not found. Call list_followups with queue \
         handbook_not_acknowledged and no handbook_id to get the handbooks and their ids."
    );
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_is_no_admin_is_told_so_and_nothing_is_read() {
    let mut queues: Vec<&str> = SLICED.iter().map(|(queue, ..)| *queue).collect();
    queues.push("selected_without_offer");

    for who in ["whoami_reviewer", "whoami_mentor"] {
        // A server of its own for each: who a key is stays cached for half a minute.
        let server = server().await;
        server.staff.answer(WHOAMI, Answer::fixture(who));
        for queue in &queues {
            server.staff.forget();
            let reply = server.call(TOOL, asking(queue)).await;
            let mut expected = json!({ "scope": { "test_mode": false }, "truncated": false });
            expected[*queue] =
                json!({ "available": false, "reason": "This needs the admin role." });
            assert_eq!(reply.json(), expected, "{who} {queue}");
            // Not even the batches are asked for. (Who the key is was cached by the first.)
            assert!(server.staff.reads().is_empty(), "{who} {queue}");
        }
        // The list of handbooks is the same queue.
        let reply = server
            .call(TOOL, json!({ "queue": "handbook_not_acknowledged" }))
            .await;
        assert_eq!(
            reply.json()["handbook_not_acknowledged"]["reason"],
            "This needs the admin role."
        );
        assert!(server.staff.reads().is_empty());

        // `whoami` says the same about the tool, in one line.
        let answer = server.call("whoami", json!({})).await.json();
        let tool = answer["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["tool"] == TOOL)
            .unwrap();
        assert_eq!(
            *tool,
            json!({
                "tool": "list_followups",
                "availability": "unavailable",
                "reason": "This needs the admin role."
            }),
            "{who}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_staff_api_does_not_list_for_the_key_takes_only_its_own_queue() {
    let server = server().await;
    // An admin whose key may not call two of the reads (the staff API's list is the last word).
    let mut who = fixture("whoami_admin");
    let methods: Vec<Value> = who["methods"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|method| *method != "onboarding.pending" && *method != "handbook.tracking")
        .cloned()
        .collect();
    who["methods"] = json!(methods);
    server.staff.answer(WHOAMI, Answer::data(who));

    let not_allowed =
        json!({ "available": false, "reason": "This staff role is not allowed to read this." });
    for queue in ["onboarding_not_submitted", "handbook_not_acknowledged"] {
        server.staff.forget();
        let answer = server.call(TOOL, asking(queue)).await.json();
        assert_eq!(answer[queue], not_allowed, "{queue}");
        assert!(server.staff.reads().is_empty(), "{queue}");
    }
    // Without its second read the handbook queue cannot list the handbooks either: one part.
    let answer = server
        .call(TOOL, json!({ "queue": "handbook_not_acknowledged" }))
        .await
        .json();
    assert_eq!(answer["handbook_not_acknowledged"], not_allowed);

    // The other queues answer as before.
    let answer = server
        .call(TOOL, json!({ "queue": "onboarding_to_approve" }))
        .await
        .json();
    assert_eq!(answer["onboarding_to_approve"].as_array().unwrap().len(), 3);

    let answer = server.call("whoami", json!({})).await.json();
    let tool = answer["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(
        *tool,
        json!({
            "tool": "list_followups",
            "availability": "partly_available",
            "unavailable_sections": [
                {
                    "section": "onboarding_not_submitted",
                    "reason": "This staff role is not allowed to read this."
                },
                {
                    "section": "handbook_not_acknowledged",
                    "reason": "This staff role is not allowed to read this."
                }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_answers_marked_as_test_data() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let mut reads: Vec<(&str, &str)> = SLICED
        .iter()
        .map(|(queue, method, ..)| (*queue, *method))
        .collect();
    reads.push(("selected_without_offer", "application.list"));
    for (queue, method) in reads {
        server.staff.forget();
        let answer = server.call(TOOL, asking(queue)).await.json();
        assert_eq!(answer["scope"]["test_mode"], true, "{queue}");
        assert_eq!(answer["scope"]["batch"], "Batch 2", "{queue}");
        assert!(answer[queue].is_array(), "{queue}");
        // The key decides: no argument and no param says "test mode".
        let params = server.staff.params_of(method);
        assert!(params.get("testMode").is_none(), "{queue}: {params}");
    }
    let answer = server.call("whoami", json!({})).await.json();
    let tool = answer["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(tool["availability"], "available");

    // What the staff API refuses a Test-mode key is passed on in its words.
    server.staff.answer(
        "handbook.tracking",
        Answer::refusal(
            403,
            "TEST_SCOPE",
            "This result holds data from outside Test mode, so it was not returned. Use a regular key for real records.",
        ),
    );
    let reply = server.call(TOOL, asking("handbook_not_acknowledged")).await;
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
    let mut reads: Vec<(&str, &str)> = SLICED
        .iter()
        .map(|(queue, method, ..)| (*queue, *method))
        .collect();
    reads.push(("selected_without_offer", "application.list"));
    for (answer, expected) in [
        (
            // Someone who was an admin half a minute ago.
            Answer::refusal(403, "FORBIDDEN", "Internship admin access is required."),
            "FORBIDDEN: Internship admin access is required.",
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
        (
            Answer::refusal(429, "RATE_LIMITED", "Too many requests. Wait a minute."),
            "RATE_LIMITED: Too many requests. Wait a minute.",
        ),
    ] {
        for (queue, method) in &reads {
            server.staff.answer(method, answer.clone());
            let reply = server
                .call(TOOL, asking_with(queue, json!({ "batch": "all" })))
                .await;
            assert_eq!(reply.error(), expected, "{queue}");
        }
        server.staff.answer("handbook.list", answer.clone());
        let reply = server
            .call(
                TOOL,
                json!({ "queue": "handbook_not_acknowledged", "batch": "all" }),
            )
            .await;
        assert_eq!(reply.error(), expected, "the list of handbooks");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_and_not_an_empty_list() {
    let server = server().await;
    for (queue, method, name, limit) in SLICED {
        let whole = fixture(name);
        let total = whole["items"].as_array().unwrap().len() as u64;
        let mut without_rows = whole.clone();
        without_rows.as_object_mut().unwrap().remove("items");
        let mut rows_of_another_kind = whole.clone();
        rows_of_another_kind["items"] = json!("none");
        for answer in [
            // The whole list where a slice was asked for: no word about where it was cut, so
            // nothing says that these rows are the page that was asked for.
            Answer::data(whole.clone()),
            Answer::data(json!({ "count": 0, "items": [] })),
            // A slice from somewhere else.
            Answer::sliced(whole.clone(), 50, limit as u64, total),
            // No rows.
            Answer::sliced(without_rows.clone(), 0, limit as u64, total),
            Answer::sliced(rows_of_another_kind.clone(), 0, limit as u64, total),
            Answer::sliced(json!([]), 0, limit as u64, 0),
            Answer::sliced(json!(null), 0, limit as u64, 0),
        ] {
            server.staff.answer(method, answer);
            let reply = server
                .call(TOOL, asking_with(queue, json!({ "batch": "all" })))
                .await;
            assert_eq!(reply.error(), UNREADABLE, "{queue}");
        }
    }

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
            .answer("application.list", Answer::data(data.clone()));
        let reply = server
            .call(
                TOOL,
                json!({ "queue": "selected_without_offer", "batch": "all" }),
            )
            .await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }
    for data in [json!({}), json!({ "items": 4 }), json!([]), json!(null)] {
        server
            .staff
            .answer("handbook.list", Answer::data(data.clone()));
        let reply = server
            .call(
                TOOL,
                json!({ "queue": "handbook_not_acknowledged", "batch": "all" }),
            )
            .await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }

    // The numbers beside the rows are another matter: a queue stands without them, and they
    // are left out, not passed off as nought.
    let mut queue = fixture("followups__onboarding_review_queue");
    queue.as_object_mut().unwrap().remove("ready");
    server
        .staff
        .answer("onboarding.reviewQueue", cut(queue, 0, 25));
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "onboarding_to_approve", "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(answer["queue"]["waiting"], 3);
    assert!(answer["queue"].get("ready_to_approve").is_none());
    let mut list = fixture("followups__application_unprocessed");
    list["unprocessed"] = json!("two");
    list.as_object_mut().unwrap().remove("noEmail");
    server
        .staff
        .answer("application.unprocessed", cut(list, 0, 25));
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "applications_not_processed", "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(answer["queue"]["waiting"], 4);
    assert!(answer["queue"].get("not_decided").is_none());
    assert!(answer["queue"].get("rejected_not_emailed").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("followups__onboarding_review_queue");
    list["items"][0]["missing"] = json!("nothing");
    list["items"][0]["pendingDocs"] = json!({ "id-proof": true });
    list["items"][0]["ready"] = json!("yes");
    list["items"][0]["joined"] = json!(0);
    list["items"][0]["submittedOn"] = json!(20261222);
    list["items"][1]["missing"] = json!(["ID proof", 7, null, ["x"], ""]);
    list["items"][1]["email"] = json!(["rohan.mehta@example.com"]);
    list["items"][2] = json!("not a row");
    server
        .staff
        .answer("onboarding.reviewQueue", cut(list, 0, 25));

    let reply = server
        .call(
            TOOL,
            json!({ "queue": "onboarding_to_approve", "batch": "all" }),
        )
        .await;
    let answer = reply.json();
    let listed = answer["onboarding_to_approve"].as_array().unwrap();
    assert_eq!(listed.len(), 2, "what is not a row is not a row");
    assert_eq!(
        listed[0],
        json!({
            "application_id": ASHA,
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "schedule": "full_time",
            "role": "Software Engineer Intern",
            "start_on": "2027-01-11",
            "offer_route": "formal"
        }),
        "not \"not ready\", not \"nothing missing\", not \"not joined\": left out"
    );
    assert!(listed[1].get("email").is_none());
    assert_eq!(listed[1]["missing_documents"], json!(["ID proof"]));
    // The staff API counted three rows, and that is what the page says.
    assert_eq!(answer["page"]["total"], 3);
    assert_nothing_leaked(&reply);

    // An offer whose deadline is not a moment: shown as it came, with no day worked out.
    let mut offers = fixture("followups__offer_extendable");
    offers["items"][0]["expiresOn"] = json!("soon");
    offers["items"][1]["state"] = json!(3);
    server.staff.answer("offer.extendable", cut(offers, 0, 25));
    let answer = server
        .call(TOOL, json!({ "queue": "offer_unanswered", "batch": "all" }))
        .await
        .json();
    let rows = answer["offer_unanswered"].as_array().unwrap();
    assert_eq!(rows[0]["expires_at"], "soon");
    for absent in ["expires_on", "days_left", "days_overdue"] {
        assert!(rows[0].get(absent).is_none(), "{absent}");
    }
    // Without the portal's word on it, the calendar says that the deadline has passed.
    assert!(rows[1].get("offer_state").is_none());
    assert_eq!(rows[1]["days_overdue"], 5);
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
    let mut list = fixture("followups__onboarding_pending");
    let template = list["items"][0].clone();
    list["items"] = addresses
        .iter()
        .map(|address| {
            let mut row = template.clone();
            row["email"] = json!(address);
            row
        })
        .collect();
    server.staff.answer("onboarding.pending", cut(list, 0, 25));
    let answer = server
        .call(
            TOOL,
            json!({ "queue": "onboarding_not_submitted", "batch": "all" }),
        )
        .await
        .json();
    let shown: Vec<&str> = answer["onboarding_not_submitted"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["email"].as_str().unwrap())
        .collect();
    assert_eq!(shown, addresses);
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    // The largest page of every queue, made of the rows of its fixture over and over.
    for (queue, method, name, _) in SLICED {
        let mut list = fixture(name);
        let rows = list["items"].as_array().unwrap().clone();
        let fifty: Vec<Value> = (0..50)
            .map(|number| {
                let mut row = rows[number % rows.len()].clone();
                row["applicationId"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
                // Everyone in the two lists that are narrowed here is in the queue.
                row["notified"] = json!(false);
                row["blocked"] = Value::Null;
                row["status"] = json!("Opened");
                row["readOnly"] = json!(false);
                row
            })
            .collect();
        list["items"] = json!(fifty);
        server.staff.answer(method, cut(list, 0, 100));
        let reply = server
            .call(
                TOOL,
                asking_with(queue, json!({ "batch": "all", "page_size": 50 })),
            )
            .await;
        let answer = reply.json();
        assert_eq!(answer[queue].as_array().unwrap().len(), 50, "{queue}");
        assert_eq!(answer["truncated"], false, "{queue}");
        // The largest page there is, well within the cap; and half of it, the default page,
        // well under the size an answer aims for.
        assert!(
            reply.text.len() < olentra_admin_mcp::shape::HARD_CAP_BYTES * 3 / 4,
            "{queue}: {} bytes for 50 rows",
            reply.text.len()
        );
        assert!(
            reply.text.len() / 2 < olentra_admin_mcp::shape::TARGET_BYTES * 3 / 4,
            "{queue}: {} bytes for 50 rows",
            reply.text.len()
        );
    }

    // Fifty people whose onboarding waits, every text as long as its field allows, in a script
    // of three bytes a character.
    let mut list = fixture("followups__onboarding_review_queue");
    let template = list["items"][1].clone();
    let long: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = template.clone();
            row["applicationId"] = json!(format!("OL-00000000-0000-4000-8000-{number:012}"));
            row["name"] = json!("नाम ".repeat(100));
            row["program"] = json!("भूमिका ".repeat(60));
            row["blocked"] = json!("दस्तावेज़ ".repeat(200));
            row["missing"] = json!(vec!["पहचान पत्र ".repeat(20); 10]);
            row
        })
        .collect();
    list["items"] = json!(long);
    server
        .staff
        .answer("onboarding.reviewQueue", cut(list, 0, 50));
    let reply = server
        .call(
            TOOL,
            json!({ "queue": "onboarding_to_approve", "batch": "all", "page_size": 50 }),
        )
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["onboarding_to_approve"].as_array().unwrap().len();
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
    assert_eq!(answer["page"]["total"], 50);
    // The rows that are there are whole, and each text was cut between characters.
    let first = &answer["onboarding_to_approve"][0];
    for cut_short in ["name", "role", "not_ready_because"] {
        assert!(
            first[cut_short]
                .as_str()
                .unwrap()
                .ends_with(olentra_admin_mcp::shape::CUT_MARKER),
            "{cut_short}: {first}"
        );
    }
    assert_eq!(first["missing_documents"].as_array().unwrap().len(), 10);
    assert_eq!(
        answer["onboarding_to_approve"][kept - 1]["application_id"],
        format!("OL-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));

    // More handbooks than the portal keeps, each with a title and with batch names as long as
    // they can be, and for more batches and roles than are shown. The answer has no rows to
    // drop, so its longest texts are cut instead, and it says how much it left out.
    let mut handbooks = fixture("followups__handbook_list");
    let template = handbooks["items"][1].clone();
    handbooks["items"] = (0..30)
        .map(|number| {
            let mut row = template.clone();
            row["id"] = json!(format!("HBK-00000000-0000-4000-8000-{number:012}"));
            row["title"] = json!("पुस्तिका ".repeat(40));
            row["audience"]["batches"] = json!(vec!["बैच ".repeat(40); 50]);
            row["audience"]["programIds"] = json!(vec!["r".repeat(60); 50]);
            row
        })
        .collect();
    server
        .staff
        .answer("handbook.list", Answer::data(handbooks));
    let reply = server
        .call(
            TOOL,
            json!({ "queue": "handbook_not_acknowledged", "batch": "all" }),
        )
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let shown = answer["handbooks"].as_array().unwrap();
    assert_eq!(shown.len(), 20);
    assert_eq!(answer["queue"]["note"], "10 more handbooks are not shown.");
    assert_eq!(
        shown[19]["handbook_id"],
        "HBK-00000000-0000-4000-8000-000000000019"
    );
    assert_eq!(shown[19]["for_batches"].as_array().unwrap().len(), 5);
    assert_eq!(shown[19]["more_batches"], 45);
    assert_eq!(shown[19]["for_role_ids"].as_array().unwrap().len(), 5);
    assert_eq!(shown[19]["more_role_ids"], 45);
    // Bounded like that, the largest list of handbooks there can be fits whole.
    assert_eq!(answer["truncated"], false);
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

    assert_eq!(tool["title"], "Who is still waiting on what");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Offers page: "));
    for said in [
        "Returns one queue per call",
        "how many are waiting in all",
        "application_id",
        "waiting_since_on and waiting_days",
        "The required queue is one of",
        "offer_unanswered",
        "offer_expired_not_told",
        "onboarding_not_submitted",
        "onboarding_to_approve",
        "handbook_not_acknowledged (give handbook_id; without it, the handbooks and their counts)",
        "applications_not_processed",
        "selected_without_offer",
        "Without batch it lists the current batch",
        "never returns phone numbers, locations, file names or notes",
        "Needs the admin role.",
    ] {
        assert!(description.contains(said), "{said}: {description}");
    }
    assert!(description.len() <= 1_024, "{}", description.len());

    let schema = &tool["inputSchema"];
    assert_eq!(schema["type"], "object");
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(
        schema["required"],
        json!(["queue"]),
        "one required argument"
    );
    let properties = schema["properties"].as_object().unwrap();
    let mut names: Vec<&str> = properties.keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "batch",
            "handbook_id",
            "page",
            "page_size",
            "queue",
            "schedule"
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
        without_description("queue"),
        json!({
            "type": "string",
            "enum": [
                "offer_unanswered",
                "offer_expired_not_told",
                "onboarding_not_submitted",
                "onboarding_to_approve",
                "handbook_not_acknowledged",
                "applications_not_processed",
                "selected_without_offer"
            ]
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
    for text in ["batch", "handbook_id"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // Each value of the queue is explained where it is chosen, and the batch rule where the
    // batch is.
    let queue = properties["queue"]["description"].as_str().unwrap();
    for value in without_description("queue")["enum"].as_array().unwrap() {
        assert!(
            queue.contains(&format!("{}:", value.as_str().unwrap())),
            "{value}: {queue}"
        );
    }
    assert!(
        properties["handbook_id"]["description"]
            .as_str()
            .unwrap()
            .contains(
                "The batch still applies: pass batch \"all\" for everyone the handbook is for"
            )
    );
    let batch = properties["batch"]["description"].as_str().unwrap();
    assert!(
        batch.contains("Left out: the current batch")
            && batch.contains("\"all\" for every batch")
            && batch.contains("counts in the batch on their intern record"),
        "{batch}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn someone_who_joined_directly_can_be_ready_with_the_form_still_a_draft() {
    let server = server().await;
    let mut queue = fixture("followups__onboarding_review_queue");
    queue["items"][1]["ready"] = json!(true);
    queue["items"][1]["blocked"] = Value::Null;
    queue["items"][1]["missing"] = json!([]);
    server
        .staff
        .answer("onboarding.reviewQueue", Answer::sliced(queue, 0, 20, 3));
    let answer = server
        .call(TOOL, json!({ "queue": "onboarding_to_approve" }))
        .await
        .json();
    let rows = answer["onboarding_to_approve"].as_array().unwrap();
    let said: Vec<bool> = rows
        .iter()
        .map(|row| row.get("form_not_submitted").is_some())
        .collect();
    assert_eq!(said, [false, true, false], "{rows:?}");
}
