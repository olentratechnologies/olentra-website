//! `get_applicant`: one applicant, by id or by email, in the sections the caller asks for.

use serde_json::{Value, json};

use crate::harness::{
    Answer, TestServer, ToolReply, WHOAMI, capture_logs, fixture, http_client, json_reply,
    log_field,
};

const TOOL: &str = "get_applicant";
const ID: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";
const EMAIL: &str = "asha.verma@example.com";

/// What an answer holds when no sections are named.
const DEFAULT_SECTIONS: [&str; 8] = [
    "profile",
    "status",
    "timeline",
    "reviews",
    "ai_review",
    "assignment",
    "offer",
    "onboarding",
];
/// What comes only when it is named.
const ON_REQUEST: [&str; 4] = ["emails", "resume", "contact", "notes"];

/// Every read `get_applicant` can make, and the fixture that answers it.
const READS: [(&str, &str); 11] = [
    ("application.get", "application_get"),
    ("review.list", "review_list"),
    ("application.aiReview", "application_ai_review"),
    (
        "publicAssignment.forApplication",
        "public_assignment_for_application",
    ),
    ("publicAssignment.aiReview", "public_assignment_ai_review"),
    ("application.workflow", "application_workflow"),
    ("offer.versions", "offer_versions"),
    ("application.emails", "application_emails"),
    ("application.resume", "application_resume"),
    ("application.list", "application_list"),
    ("program.batches", "program_batches"),
];

/// A server whose stand-in knows one applicant in full. Its fixtures hold everything the stored
/// records hold, also what the staff API takes out before it answers: the tool must not pass
/// any of it on, whatever it is sent.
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

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (every id of another record carries one too), the meeting and invite links and
/// the phone numbers typed into free text, addresses of machines, and the other applicant a
/// "possible copy" note names.
const NEVER_IN_AN_ANSWER: [&str; 12] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack",
    "chat.whatsapp",
    "meet.google",
    "98765",
    "203.0.113",
    "OL-cccccccc",
    "token=",
    "sig=",
    "tel:",
];
/// What is only in an answer when the caller asked for contact details or notes: the person's
/// own phone number and location, and everything a staff member wrote about them.
const ONLY_ON_REQUEST: [&str; 3] = ["91234", "Pune", "staff-only"];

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
    for private in ONLY_ON_REQUEST {
        assert!(
            !reply.text.contains(private),
            "{private} is in an answer that did not ask for it: {}",
            reply.text
        );
    }
}

/// The reads of one batch request, each as `method` or `method+include,include`.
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
fn applicant() -> Value {
    json!({
        "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
        "email": "asha.verma@example.com",
        "name": "Asha Verma"
    })
}

/// Who they are: 20 of the 22 skills, the bio with its phone number, its links (one of them
/// wrapped inside a mail gateway's link) and the number and passcode of a meeting taken out, 5
/// of the 6 other applications.
fn profile() -> Value {
    json!({
        "batch": "Batch 2",
        "bio": "Final-year student who builds small web tools. Reach me on [phone removed], join our group at [link removed] or the standup at [link removed] any weekday. The invite also came by mail as [link removed] (Meeting ID: [access detail removed], Passcode: [access detail removed]).",
        "college": "Example Institute of Technology",
        "github": "https://github.com/asha-verma-example",
        "has_resume": true,
        "has_video": true,
        "linkedin": "https://www.linkedin.com/in/asha-verma-example",
        "more_other_applications": 1,
        "more_skills": 2,
        "other_applications": [
            {
                "application_id": "OL-eeeeeeee-0001-4001-8001-000000000001",
                "applied_on": "2026-08-14",
                "role": "Product Design Intern",
                "role_id": "product-design",
                "status": "Rejected"
            },
            {
                "application_id": "OL-eeeeeeee-0002-4002-8002-000000000002",
                "applied_on": "2026-09-02",
                "role": "Data Analyst Intern",
                "role_id": "data-analyst",
                "status": "Withdrawn"
            },
            {
                "application_id": "OL-eeeeeeee-0003-4003-8003-000000000003",
                "applied_on": "2026-09-20",
                "role": "Marketing Intern",
                "role_id": "marketing",
                "status": "Rejected"
            },
            {
                "application_id": "OL-eeeeeeee-0004-4004-8004-000000000004",
                "applied_on": "2026-10-01",
                "role": "Social Media Intern",
                "role_id": "social-media",
                "status": "Rejected"
            },
            {
                "application_id": "OL-eeeeeeee-0005-4005-8005-000000000005",
                "applied_on": "2026-11-11",
                "role": "QA Intern",
                "role_id": "qa",
                "status": "Applied"
            }
        ],
        "possible_duplicate_ids": ["OL-dddddddd-1111-4111-8111-111111111111", "OL-dddddddd-2222-4222-8222-222222222222"],
        "role": "Software Engineer Intern",
        "role_id": "software-engineer",
        "schedule": "full_time",
        "skills": [
            "React",
            "Node.js",
            "TypeScript",
            "MongoDB",
            "Python",
            "Docker",
            "Git",
            "PostgreSQL",
            "Next.js",
            "Tailwind CSS",
            "REST APIs",
            "GraphQL",
            "Jest",
            "Linux",
            "AWS",
            "Redis",
            "Three.js",
            "Bun",
            "Elysia",
            "Figma"
        ],
        "source": "Website",
        "video": "https://video.example.com/watch/asha-intro"
    })
}

/// Where the application stands, with the interview as the last of its four timeline entries
/// tells it. The AI's score and the reviewers' average are on different scales, and each says
/// what it is out of.
fn status() -> Value {
    json!({
        "ai_recommendation": "Strongly recommended",
        "ai_review_status": "done",
        "ai_score": 8.4,
        "ai_score_out_of": 10,
        "applied_on": "2026-12-01",
        "assigned_to": "Kabir Sethi",
        "bookmarked": true,
        "interview": {
            "has_passed": true,
            "scheduled_for": "2026-12-09T20:00:00.000Z",
            "scheduled_for_india": "2026-12-10T01:30:00+05:30",
            "source": "from the application timeline",
            "state": "scheduled"
        },
        "reviewer_score": 4.0,
        "reviewer_score_count": 2,
        "reviewer_score_out_of": 5,
        "status": "Selected",
        "status_changed_on": "2026-12-10T09:15:00.000Z"
    })
}

/// The last 15 of 18 entries. Four of them are of a kind whose text staff typed: they are there
/// without it.
fn timeline() -> Value {
    json!({
        "earlier_entries": 3,
        "entries": [
            {
                "date": "2026-12-04T07:30:00.000Z",
                "detail": "Application moved to shortlisted.",
                "title": "Shortlisted"
            },
            {
                "date": "2026-12-05T07:00:00.000Z",
                "detail": "Interview scheduled for 2026-12-08T09:30:00.000Z.",
                "title": "Interview scheduled"
            },
            { "date": "2026-12-05T11:00:00.000Z", "title": "Interview cancelled" },
            {
                "date": "2026-12-06T05:00:00.000Z",
                "detail": "Interview scheduled for 2026-12-09T04:30:00.000Z.",
                "title": "Interview rescheduled"
            },
            {
                "date": "2026-12-06T12:45:00.000Z",
                "detail": "Interview scheduled for 2026-12-09T20:00:00.000Z.",
                "title": "Interview rescheduled"
            },
            {
                "date": "2026-12-10T09:15:00.000Z",
                "detail": "Application moved to selected.",
                "title": "Selected"
            },
            { "date": "2026-12-12T06:00:00.000Z", "title": "Offer sent" },
            {
                "date": "2026-12-14T06:00:00.000Z",
                "detail": "You now have until 20 Dec 2026, 11:59 pm IST to decide.",
                "title": "Offer extended"
            },
            { "date": "2026-12-15T06:00:00.000Z", "title": "Offer schedule revision proposed" },
            { "date": "2026-12-15T09:00:00.000Z", "title": "Offer revision withdrawn" },
            {
                "date": "2026-12-16T06:00:00.000Z",
                "detail": "You now have until 28 Dec 2026, 11:59 pm IST to decide.",
                "title": "Offer extended"
            },
            {
                "date": "2026-12-18T10:00:00.000Z",
                "detail": "2027-01-05 to 2027-04-05. Schedule confirmed.",
                "title": "Offer accepted"
            },
            {
                "date": "2026-12-18T10:05:00.000Z",
                "detail": "Confirmed policy version 2026-11 for offer version 2.",
                "title": "Internship policies confirmed"
            },
            {
                "date": "2026-12-20T08:00:00.000Z",
                "detail": "The company team will review your onboarding details.",
                "title": "Onboarding submitted"
            },
            {
                "date": "2026-12-22T08:00:00.000Z",
                "detail": "Join [link removed] or ring [phone removed] before the call.",
                "title": "Team call"
            }
        ]
    })
}

/// The rubric and both score sheets, each score under its label. The score under an id the
/// rubric does not have is gone.
fn reviews() -> Value {
    json!({
        "average": 4.0,
        "review_count": 2,
        "reviews": [
            {
                "reviewer": "Kabir Sethi",
                "scores": [
                    { "criterion": "Intro video", "score": 4.0 },
                    { "criterion": "Skills & experience", "score": 5.0 },
                    { "criterion": "Communication, also on [link removed]", "score": 4.0 }
                ],
                "total": 4.5,
                "updated_on": "2026-12-03T11:20:00.000Z"
            },
            {
                "reviewer": "Meera Nair",
                "scores": [
                    { "criterion": "Intro video", "score": 3.0 },
                    { "criterion": "Skills & experience", "score": 4.0 },
                    { "criterion": "Communication, also on [link removed]", "score": 3.0 }
                ],
                "total": 3.5,
                "updated_on": "2026-12-02T16:05:00.000Z"
            }
        ],
        "rubric": [
            { "criterion": "Intro video", "weight": 1 },
            { "criterion": "Skills & experience", "weight": 2 },
            { "criterion": "Communication, also on [link removed]", "weight": 1 }
        ],
        "scores_out_of": 5
    })
}

/// The AI's view of the resume, without anything it read off the resume about the person.
fn ai_review() -> Value {
    json!({
        "concerns": [
            "No tests mentioned in any project",
            "The resume phone [phone removed] differs from the form"
        ],
        "confidence": 0.92,
        "criteria": [
            { "criterion": "Skills fit", "score": 9.0 },
            { "criterion": "Projects and hands-on work", "score": 8.5 },
            { "criterion": "Experience", "score": 7.0 },
            { "criterion": "Education", "score": 9.0 },
            { "criterion": "Resume clarity", "score": 8.0 }
        ],
        "reading_warnings": ["Page 2 had a scanned table that was read with OCR."],
        "recommendation": "Strongly recommended",
        "resume_pages": 2,
        "resume_read_by": "text",
        "reviewed_at": "2026-12-01T05:12:30.000Z",
        "score": 8.4,
        "scores_out_of": 10,
        "status": "done",
        "strengths": [
            "Two deployed React and Node.js projects with real users",
            "Clear, quantified resume points",
            "Lists a WhatsApp group [link removed] for her study circle"
        ],
        "summary": "Strong full-stack student with two deployed projects and one internship. Good fit for the role."
    })
}

/// The three newest of four hand-ins. Only the reviewed one has an AI summary to read. Its
/// video is a recording at a meeting service, which is removed without a word about where it
/// was; its slides are a signed link to a file, which is removed too, with the site named so
/// that staff know where the file is.
fn assignment() -> Value {
    json!({
        "hand_ins": [
            {
                "assignment_copy_id": "PAS-aaaaaaaa-0004-4004-8004-000000000004",
                "email_delivery": { "at": "2026-12-03T13:00:04.000Z", "status": "failed" },
                "sent_at": "2026-12-03T13:00:00.000Z",
                "start_by": "2026-12-06T13:00:00.000Z",
                "status": "Not opened",
                "title": "Second-chance task"
            },
            {
                "ai_review": {
                    "possible_copy_percent": 84,
                    "readiness": "Ready with mentoring",
                    "reviewed_on": "2026-12-02T15:44:10.000Z",
                    "score": 7.2,
                    "score_out_of": 10,
                    "status": "done",
                    "strengths": [
                        "Clean component structure",
                        "Deployed and reachable over https",
                        "README covers setup; questions to [phone removed]"
                    ],
                    "summary": "A working 3D landing page with a real contact form. The author offers a demo call at [link removed]"
                },
                "assignment_copy_id": "PAS-aaaaaaaa-0003-4003-8003-000000000003",
                "due_at": "2026-12-02T18:00:00.000Z",
                "email_delivery": { "at": "2026-12-01T06:00:10.000Z", "status": "sent" },
                "extended_at": "2026-12-02T05:00:00.000Z",
                "handed_in": {
                    "applicant_notes": "Contact form uses an app password. Ping me on [phone removed] if the demo is down.",
                    "first_submitted_at": "2026-12-02T12:05:00.000Z",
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
                        {
                            "item": "Video walkthrough",
                            "kind": "video",
                            "value": "[link removed]"
                        },
                        {
                            "item": "Slides (optional)",
                            "kind": "link",
                            "value": "[link removed: files.example.com]"
                        }
                    ],
                    "late": false,
                    "submitted_at": "2026-12-02T15:40:00.000Z",
                    "version": 2
                },
                "opened_at": "2026-12-01T07:12:00.000Z",
                "review": {
                    "decision": "Qualified",
                    "max": 30,
                    "reviewed_at": "2026-12-03T12:00:00.000Z",
                    "reviewer": "Kabir Sethi",
                    "total": 24
                },
                "sent_at": "2026-12-01T06:00:00.000Z",
                "status": "Reviewed",
                "title": "Build a 3D landing page"
            },
            {
                "ai_review": { "status": "pending" },
                "assignment_copy_id": "PAS-aaaaaaaa-0002-4002-8002-000000000002",
                "due_at": "2026-12-01T17:30:00.000Z",
                "email_delivery": { "at": "2026-12-01T05:30:08.000Z", "status": "sent" },
                "handed_in": {
                    "first_submitted_at": "2026-12-01T19:02:00.000Z",
                    "items": [
                        {
                            "item": "Written answer",
                            "kind": "text",
                            "value": "I want to learn how production systems are run. I maintain two small tools used by my college club, and I would like feedback from people who ship software every day. You can reach my club lead on [phone removed]. I am free from January, and I can work in the India time zone on weekdays and most Saturdays as well."
                        }
                    ],
                    "late": true,
                    "submitted_at": "2026-12-01T19:02:00.000Z",
                    "version": 1
                },
                "opened_at": "2026-12-01T05:45:00.000Z",
                "sent_at": "2026-12-01T05:30:00.000Z",
                "status": "Submitted late",
                "title": "Why this role?"
            }
        ],
        "more_hand_ins": 1
    })
}

/// The accepted offer, the revision that waits for an answer, and the three versions.
fn offer() -> Value {
    json!({
        "decided_on": "2026-12-18T10:00:00.000Z",
        "decision_reason": "Happy to join. My new number is [phone removed].",
        "duration": "3 calendar months",
        "end_on": "2027-04-04",
        "expires_on": "2026-12-28T18:29:59.999Z",
        "extended_on": "2026-12-16T06:00:00.000Z",
        "on_record": true,
        "pay_type": "stipend",
        "pending_revision": {
            "duration": "3 calendar months",
            "end_on": "2027-04-11",
            "original_expires_on": "2026-12-30T18:29:59.999Z",
            "sent_on": "2026-12-23T06:00:00.000Z",
            "start_on": "2027-01-12",
            "status": "Sent",
            "stipend": 15000,
            "stipend_period": "month",
            "version": 3
        },
        "policies_accepted_at": "2026-12-18T10:05:00.000Z",
        "policy_version": "2026-11",
        "previous_expires_on": "2026-12-20T18:29:59.999Z",
        "sent_on": "2026-12-12T06:00:00.000Z",
        "start_on": "2027-01-05",
        "status": "Accepted",
        "stipend": 15000,
        "stipend_period": "month",
        "version": 2,
        "versions": [
            {
                "duration": "3 calendar months",
                "end_on": "2027-04-11",
                "original_expires_on": "2026-12-30T18:29:59.999Z",
                "pay_type": "stipend",
                "sent_on": "2026-12-23T06:00:00.000Z",
                "start_on": "2027-01-12",
                "status": "Sent",
                "stipend": 15000,
                "stipend_period": "month",
                "version": 3
            },
            {
                "decided_on": "2026-12-18T10:00:00.000Z",
                "duration": "3 calendar months",
                "end_on": "2027-04-04",
                "original_expires_on": "2026-12-28T18:29:59.999Z",
                "pay_type": "stipend",
                "sent_on": "2026-12-12T06:00:00.000Z",
                "start_on": "2027-01-05",
                "status": "Accepted",
                "stipend": 15000,
                "stipend_period": "month",
                "version": 2
            },
            {
                "decided_on": "2026-12-12T06:00:00.000Z",
                "duration": "3 calendar months",
                "end_on": "2027-03-21",
                "original_expires_on": "2026-12-17T18:29:59.999Z",
                "pay_type": "stipend",
                "sent_on": "2026-12-10T10:00:00.000Z",
                "start_on": "2026-12-22",
                "status": "Superseded",
                "stipend": 12000,
                "stipend_period": "month",
                "version": 1
            }
        ]
    })
}

/// The submitted form and its three documents. The person has not joined yet.
fn onboarding() -> Value {
    json!({
        "acknowledged": true,
        "documents": [
            {
                "document_id": "bank-details",
                "has_file": true,
                "status": "Submitted",
                "uploaded_on": "2026-12-20T07:50:00.000Z"
            },
            {
                "document_id": "college-letter",
                "has_file": true,
                "reviewed_on": "2026-12-19T12:10:00.000Z",
                "status": "Changes requested",
                "uploaded_on": "2026-12-19T09:05:00.000Z"
            },
            {
                "document_id": "id-proof",
                "has_file": true,
                "reviewed_on": "2026-12-19T12:00:00.000Z",
                "status": "Approved",
                "uploaded_on": "2026-12-19T09:00:00.000Z"
            }
        ],
        "has_resume": true,
        "intern": { "joined": false },
        "on_record": true,
        "status": "Submitted",
        "submitted_on": "2026-12-20T08:00:00.000Z"
    })
}

/// The resume file: its name, type and size.
fn resume() -> Value {
    json!({
        "file_name": "Asha_Verma_Resume.pdf",
        "file_type": "application/pdf",
        "on_file": true,
        "size_bytes": 183422,
        "status": "ready",
        "uploaded_at": "2026-12-01T05:09:40.000Z"
    })
}

/// Phone and location, as the caller asked for them.
fn contact() -> Value {
    json!({ "location": "Pune, Maharashtra", "phone": "+91 91234 56780" })
}

/// The last 10 of 12 staff notes, and the one reviewer who wrote a comment.
fn notes() -> Value {
    json!({
        "earlier_staff_notes": 2,
        "reviewer_comments": [
            {
                "comment": "Clear communicator, solid projects. Call her on [phone removed] (staff-only comment)",
                "reviewer": "Kabir Sethi",
                "updated_on": "2026-12-03T11:20:00.000Z"
            }
        ],
        "staff_notes": [
            {
                "author": "Meera Nair",
                "date": "2026-12-04T10:00:00.000Z",
                "text": "Note three (staff-only note)"
            },
            {
                "author": "Meera Nair",
                "date": "2026-12-05T10:00:00.000Z",
                "text": "Note four (staff-only note)"
            },
            {
                "author": "Kabir Sethi",
                "date": "2026-12-06T10:00:00.000Z",
                "text": "Note five (staff-only note)"
            },
            {
                "author": "Kabir Sethi",
                "date": "2026-12-07T10:00:00.000Z",
                "text": "Note six (staff-only note)"
            },
            {
                "author": "Meera Nair",
                "date": "2026-12-08T10:00:00.000Z",
                "text": "Note seven (staff-only note)"
            },
            {
                "author": "Kabir Sethi",
                "date": "2026-12-09T10:00:00.000Z",
                "text": "Note eight (staff-only note)"
            },
            {
                "author": "Kabir Sethi",
                "date": "2026-12-10T10:00:00.000Z",
                "text": "Note nine (staff-only note)"
            },
            {
                "author": "Meera Nair",
                "date": "2026-12-11T10:00:00.000Z",
                "text": "Note ten (staff-only note)"
            },
            {
                "author": "Kabir Sethi",
                "date": "2026-12-12T10:00:00.000Z",
                "text": "Note eleven: asked to call back on [phone removed], link [link removed] (staff-only note)"
            },
            {
                "author": "Meera Nair",
                "date": "2026-12-13T10:00:00.000Z",
                "text": "Note twelve, the newest: strong candidate, fast learner (staff-only note)"
            }
        ]
    })
}

// ---------------------------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_sections_it_answers_with_the_eight_default_ones() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;

    assert_eq!(
        reply.json(),
        json!({
            "applicant": applicant(),
            "profile": profile(),
            "status": status(),
            "timeline": timeline(),
            "reviews": reviews(),
            "ai_review": ai_review(),
            "assignment": assignment(),
            "offer": offer(),
            "onboarding": onboarding(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_private(&reply);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES / 2,
        "an ordinary answer is far below the target: {} bytes",
        reply.text.len()
    );

    // Who the key is, then one batch for the application and its parts, then one for the AI's
    // view of the one hand-in that has one.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 3);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
    let by_id = |method: &str| json!({ "method": method, "params": { "applicationId": ID } });
    assert_eq!(
        seen[1].body,
        Some(json!({ "calls": [
            { "method": "application.get", "params": { "id": ID } },
            by_id("review.list"),
            by_id("application.aiReview"),
            by_id("publicAssignment.forApplication"),
            by_id("application.workflow"),
            by_id("offer.versions")
        ] }))
    );
    assert_eq!(
        seen[2].body,
        Some(json!({ "calls": [{
            "method": "publicAssignment.aiReview",
            "params": { "id": "PAS-aaaaaaaa-0003-4003-8003-000000000003" }
        }] })),
        "by the hand-in's own id, not the application's"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn emails_resume_contact_and_notes_come_only_when_they_are_named() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["emails", "resume", "contact", "notes"] }),
        )
        .await;
    let answer = reply.json();

    let mut keys: Vec<&str> = answer
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "applicant",
            "contact",
            "emails",
            "notes",
            "resume",
            "scope",
            "truncated"
        ]
    );
    assert_eq!(answer["applicant"], applicant());
    assert_eq!(answer["resume"], resume());
    assert_eq!(answer["contact"], contact());
    assert_eq!(answer["notes"], notes());

    // The 20 newest of 25 emails. Why one failed is said, without the link and the number that
    // were in the mail server's words.
    let emails = answer["emails"]["emails"].as_array().unwrap();
    assert_eq!(emails.len(), 20);
    assert_eq!(answer["emails"]["earlier_emails"], 5);
    assert_eq!(
        emails[0],
        json!({
            "at": "2026-12-22T04:30:00.000Z",
            "label": "Onboarding reminder",
            "status": "sent",
            "to": "asha.verma@example.com"
        })
    );
    assert_eq!(
        emails[8],
        json!({
            "at": "2026-12-13T06:00:05.000Z",
            "error": "550 mailbox full, retry via [link removed] or call [phone removed]",
            "label": "Offer reminder",
            "status": "failed",
            "to": "asha.verma@example.com"
        })
    );
    assert_eq!(emails[19]["label"], "Assignment reminder");
    for email in emails {
        let fields: Vec<&str> = email
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert!(
            fields
                .iter()
                .all(|field| ["at", "error", "label", "status", "to"].contains(field)),
            "{email}"
        );
    }

    assert_nothing_leaked(&reply);
    // The person's phone number is in the answer once, where it was asked for. A number someone
    // typed into a note or a comment is not the applicant's contact detail, and stays masked.
    assert_eq!(reply.text.matches("91234").count(), 1, "{}", reply.text);
    assert_eq!(reply.text.matches("[phone removed]").count(), 3);

    // One batch. Contact details and notes are asked for in reads of their own, beside the
    // plain read of the application that every answer rests on.
    assert_eq!(
        batches(&server),
        [[
            "application.get",
            "application.get+contact,notes",
            "review.list+notes",
            "application.emails",
            "application.resume"
        ]]
    );
    let seen = server.staff.seen();
    assert_eq!(
        seen[1].calls()[1],
        json!({ "method": "application.get", "params": { "id": ID }, "include": ["contact", "notes"] })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_section_makes_the_reads_it_needs_and_no_others() {
    let table: [(&str, &[&str], &[&str]); 12] = [
        ("profile", &["application.get"], &[]),
        ("status", &["application.get"], &[]),
        ("timeline", &["application.get"], &[]),
        ("reviews", &["application.get", "review.list"], &[]),
        (
            "ai_review",
            &["application.get", "application.aiReview"],
            &[],
        ),
        (
            "assignment",
            &["application.get", "publicAssignment.forApplication"],
            &["publicAssignment.aiReview"],
        ),
        (
            "offer",
            &["application.get", "application.workflow", "offer.versions"],
            &[],
        ),
        // The list of offer versions is read beside the onboarding as well: its refusal is
        // what tells "no onboarding form" from "not an admin's to see".
        (
            "onboarding",
            &["application.get", "application.workflow", "offer.versions"],
            &[],
        ),
        ("emails", &["application.get", "application.emails"], &[]),
        ("resume", &["application.get", "application.resume"], &[]),
        (
            "contact",
            &["application.get", "application.get+contact"],
            &[],
        ),
        (
            "notes",
            &[
                "application.get",
                "application.get+notes",
                "review.list+notes",
            ],
            &[],
        ),
    ];
    let server = server().await;
    for (section, first, second) in table {
        server.staff.forget();
        let reply = server
            .call(TOOL, json!({ "application_id": ID, "sections": [section] }))
            .await;
        let answer = reply.json();
        let mut keys: Vec<&str> = answer
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        let mut expected = vec!["applicant", section, "scope", "truncated"];
        expected.sort_unstable();
        assert_eq!(keys, expected, "{section}");
        assert_eq!(answer["applicant"], applicant(), "{section}");
        assert!(
            answer[section].get("available").is_none(),
            "{section}: {answer}"
        );

        let mut expected_batches: Vec<Vec<String>> =
            vec![first.iter().map(|&s| s.to_owned()).collect()];
        if !second.is_empty() {
            expected_batches.push(second.iter().map(|&s| s.to_owned()).collect());
        }
        assert_eq!(batches(&server), expected_batches, "{section}");
        assert_nothing_leaked(&reply);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sections_are_taken_once_each_whatever_the_order_they_are_named_in() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["status", "reviews", "status", "profile", "reviews"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["profile"], profile());
    assert_eq!(answer["status"], status());
    assert_eq!(answer["reviews"], reviews());
    assert_eq!(answer.as_object().unwrap().len(), 6);
    assert_eq!(batches(&server), [["application.get", "review.list"]]);

    // An empty list is the same as none, and so is a null where a client writes one for an
    // argument it leaves out.
    for sections in [json!([]), Value::Null] {
        server.staff.forget();
        let answer = server
            .call(
                TOOL,
                json!({ "application_id": ID, "sections": sections, "email": null }),
            )
            .await
            .json();
        for section in DEFAULT_SECTIONS {
            assert!(answer.get(section).is_some(), "{section}");
        }
        for section in ON_REQUEST {
            assert!(answer.get(section).is_none(), "{section}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn all_twelve_sections_fit_one_answer_and_two_batches() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": all_sections() }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer.as_object().unwrap().len(),
        15,
        "12 sections, applicant, scope, truncated"
    );
    assert_eq!(answer["truncated"], false);
    assert!(answer.get("narrow_by").is_none());
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes",
        reply.text.len()
    );
    assert_eq!(
        batches(&server),
        [
            vec![
                "application.get",
                "application.get+contact,notes",
                "review.list",
                "review.list+notes",
                "application.aiReview",
                "publicAssignment.forApplication",
                "application.workflow",
                "offer.versions",
                "application.emails",
                "application.resume"
            ],
            vec!["publicAssignment.aiReview"]
        ]
    );
    assert_nothing_leaked(&reply);

    // With notes, the timeline also says what staff typed into it: why the interview was
    // cancelled, the reason beside the offer and its revision.
    let entries = answer["timeline"]["entries"].as_array().unwrap();
    assert_eq!(
        entries[2],
        json!({
            "date": "2026-12-05T11:00:00.000Z",
            "detail": "Interview cancelled: interviewer on leave (staff-only reason)",
            "title": "Interview cancelled"
        })
    );
    assert_eq!(reply.text.matches("(staff-only reason)").count(), 4);
    // Everything else is what the same sections show on their own.
    assert_eq!(answer["profile"], profile());
    assert_eq!(answer["status"], status());
    assert_eq!(
        answer["reviews"],
        reviews(),
        "the comments are in the notes, not here"
    );
    assert_eq!(answer["ai_review"], ai_review());
    assert_eq!(answer["assignment"], assignment());
    assert_eq!(answer["offer"], offer());
    assert_eq!(answer["onboarding"], onboarding());
    assert_eq!(answer["resume"], resume());
    assert_eq!(answer["contact"], contact());
    assert_eq!(answer["notes"], notes());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    let older = server.call(TOOL, json!({ "application_id": ID })).await;
    let newer = server
        .call_modern(TOOL, json!({ "application_id": ID }))
        .await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["profile"], profile());
}

// ---------------------------------------------------------------------------------------------
// Finding the person by email
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_email_that_one_application_has_opens_that_application() {
    let server = server().await;
    let by_id = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["profile", "status"] }),
        )
        .await;
    server.staff.forget();

    // Upper or lower case, and with spaces around it.
    let reply = server
        .call(
            TOOL,
            json!({ "email": "  Asha.Verma@Example.COM ", "sections": ["profile", "status"] }),
        )
        .await;
    assert_eq!(reply.text, by_id.text);

    // Every batch is searched (no batch param), one page of the largest size, and the rows are
    // compared here: the list's search finds the text anywhere in a row.
    assert_eq!(
        server.staff.params_of("application.list"),
        json!({ "page": 1, "pageSize": 100, "query": "Asha.Verma@Example.COM" })
    );
    let seen = server.staff.seen();
    assert_eq!(
        seen.len(),
        2,
        "the search, then the batch for the application found"
    );
    assert_eq!(
        seen[1].calls()[0],
        json!({ "method": "application.get", "params": { "id": ID } })
    );
    assert!(
        !server
            .staff
            .reads()
            .iter()
            .any(|read| read["method"] == "program.batches"),
        "a person is looked for everywhere, so nobody asks which batch is current"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_email_that_no_application_has_is_not_found_and_says_where_it_looked() {
    let server = server().await;
    let not_found = |email: &str, more: &str| {
        format!(
            "NOT_FOUND: No application has the email address {email}. Every batch was \
             searched.{more} Check the spelling, or look the person up by name with \
             search_applications."
        )
    };

    // Nothing holds the text at all.
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list_empty"),
    );
    let reply = server
        .call(TOOL, json!({ "email": "nobody@example.com" }))
        .await;
    assert_eq!(reply.error(), not_found("nobody@example.com", ""));
    assert_eq!(
        server.staff.reads().len(),
        1,
        "the search, and nothing after it"
    );

    // Rows that hold the text, but not as their whole email address: a longer address, the
    // address in another field, and the address of someone else.
    let mut list = fixture("application_list");
    list["items"][0]["email"] = json!("xasha.verma@example.com");
    list["items"][1]["email"] = json!("asha.verma@example.com.invalid");
    list["items"][1]["college"] = json!("asha.verma@example.com");
    list["items"][2]["email"] = Value::Null;
    list["items"][2]["name"] = json!("asha.verma@example.com");
    server.staff.answer("application.list", Answer::data(list));
    server.staff.forget();
    let reply = server.call(TOOL, json!({ "email": EMAIL })).await;
    assert_eq!(reply.error(), not_found(EMAIL, ""));
    assert_eq!(server.staff.reads().len(), 1);

    // A Test-mode key sees test accounts only, and the answer says so.
    let test_key = self::server().await;
    test_key
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    test_key.staff.answer(
        "application.list",
        Answer::fixture("application_list_empty"),
    );
    let reply = test_key.call(TOOL, json!({ "email": EMAIL })).await;
    assert_eq!(
        reply.error(),
        not_found(
            EMAIL,
            " This is a Test-mode key, which sees test accounts only."
        )
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_email_that_several_applications_have_lists_them_and_opens_none() {
    let server = server().await;
    // The same person applied to two roles; a third row only holds the address in its text.
    let mut list = fixture("application_list");
    list["items"][1]["email"] = json!("ASHA.VERMA@example.com");
    list["items"][2]["college"] = json!("asha.verma@example.com");
    list["total"] = json!(3);
    server.staff.answer("application.list", Answer::data(list));

    let reply = server
        .call(
            TOOL,
            json!({ "email": EMAIL, "sections": ["contact", "notes"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["several_applications"]["next_step"],
        "Several applications have this email address, so none was opened. Call get_applicant \
         again with the application_id of the one you want."
    );
    assert_eq!(answer["several_applications"]["match_count"], 2);
    let matches = answer["several_applications"]["matches"]
        .as_array()
        .unwrap();
    assert_eq!(matches.len(), 2);
    // Each as a list shows an application: enough to tell them apart, nothing private.
    assert_eq!(matches[0]["application_id"], ID);
    assert_eq!(matches[0]["role"], "Software Engineer Intern");
    assert_eq!(matches[0]["status"], "Selected");
    assert_eq!(
        matches[1],
        json!({
            "application_id": "OL-1c2d3e4f-5678-4012-b456-789012345678",
            "name": "Rohan Mehta",
            "email": "ASHA.VERMA@example.com",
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
        })
    );
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "all",
            "batch_was_default": false,
            "batch_basis": "application batch",
            "test_mode": false
        })
    );
    // The rows carry two scores, so the answer says what each is out of.
    assert_eq!(matches[0]["reviewer_score"], 4.5);
    assert_eq!(
        answer["score_scales"],
        json!({
            "ai_score": "0 to 10",
            "reviewer_score": "0 to 5 (the average of the reviewers' scores)"
        })
    );
    assert!(answer.get("applicant").is_none() && answer.get("contact").is_none());
    assert_eq!(server.staff.reads().len(), 1, "nothing was opened");
    assert_nothing_private(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_email_is_searched_by_its_first_60_characters_and_compared_whole() {
    let server = server().await;
    let long = format!("{}@mail.example.com", "a".repeat(70));
    let mut list = fixture("application_list");
    list["items"][0]["email"] = json!(long);
    // The same first 60 characters, another person.
    list["items"][1]["email"] = json!(format!("{}@mail.example.com", "a".repeat(71)));
    server.staff.answer("application.list", Answer::data(list));

    let reply = server
        .call(TOOL, json!({ "email": long, "sections": ["status"] }))
        .await;
    assert_eq!(reply.json()["applicant"]["application_id"], ID);
    assert_eq!(
        server.staff.params_of("application.list")["query"],
        "a".repeat(60),
        "the staff API takes a search of 60 characters"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_search_that_does_not_fit_one_page_proves_nothing_and_says_so() {
    let server = server().await;
    let mut list = fixture("application_list");
    list["total"] = json!(240);
    server.staff.answer("application.list", Answer::data(list));
    let reply = server.call(TOOL, json!({ "email": "a@b.example" })).await;
    assert_eq!(
        reply.error(),
        "INVALID_REQUEST: 240 applications hold this text, too many to tell which one has \
         exactly this email address. Find the person with search_applications and pass the \
         application_id."
    );
    assert_eq!(server.staff.reads().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_list_this_server_cannot_read_is_an_error_and_not_nobody() {
    let server = server().await;
    let unreadable = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
        not read. Try again; if it keeps happening, tell an admin.";
    let mut without_an_id = fixture("application_list");
    without_an_id["items"][0]
        .as_object_mut()
        .unwrap()
        .remove("id");
    let mut odd_id = fixture("application_list");
    odd_id["items"][0]["id"] = json!("not an id");
    for data in [
        json!({}),
        json!({ "items": [] }),
        json!({ "total": 0 }),
        json!([]),
        without_an_id,
        odd_id,
    ] {
        server
            .staff
            .answer("application.list", Answer::data(data.clone()));
        let reply = server.call(TOOL, json!({ "email": EMAIL })).await;
        assert_eq!(reply.error(), unreadable, "{data}");
    }
    // The staff API's own refusal of the search is passed on.
    server.staff.answer(
        "application.list",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    assert_eq!(
        server.call(TOOL, json!({ "email": EMAIL })).await.error(),
        "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
    );
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let neither = "INVALID_REQUEST: Give the application_id (it starts with \"OL-\") or the \
        person's whole email address. To find a person by name, use search_applications first.";
    let not_an_address = "INVALID_REQUEST: email must be one whole email address, for example \
        asha.verma@example.com.";
    let cases: Vec<(Value, String)> =
        vec![
        (json!({}), neither.to_owned()),
        (json!({ "application_id": "  ", "email": "" }), neither.to_owned()),
        (json!({ "sections": ["profile"] }), neither.to_owned()),
        (
            json!({ "application_id": ID, "email": EMAIL }),
            "INVALID_REQUEST: Give application_id or email, not both. The application_id is the \
             surer of the two."
                .to_owned(),
        ),
        (
            json!({ "application_id": "INT-0b1e2f3a-4567-4901-a345-678901234567" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an intern id. People are looked up by application_id here: \
             it starts with \"OL-\" and is in every row that names a person."
                .to_owned(),
        ),
        (
            json!({ "application_id": "PAS-aaaaaaaa-0003-4003-8003-000000000003" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an assignment copy id: pass it as assignment_copy_id."
                .to_owned(),
        ),
        (
            json!({ "application_id": "Asha Verma" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools."
                .to_owned(),
        ),
        (json!({ "email": "Asha Verma" }), not_an_address.to_owned()),
        (json!({ "email": "asha@" }), not_an_address.to_owned()),
        (json!({ "email": "asha@example" }), not_an_address.to_owned()),
        (
            json!({ "email": "asha@example.com, ravi@example.com" }),
            not_an_address.to_owned(),
        ),
        (
            json!({ "email": format!("{}@example.com", "a".repeat(250)) }),
            "INVALID_REQUEST: email can be at most 254 characters long; this one has 262. Use a \
             shorter text, for example one name or one word."
                .to_owned(),
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What does not fit the schema is refused by the SDK, with the same code.
    for (arguments, problem) in [
        (
            json!({ "application_id": ID, "sections": ["everything"] }),
            "unknown variant `everything`",
        ),
        (
            json!({ "application_id": ID, "sections": "profile" }),
            "invalid type",
        ),
        (
            json!({ "application_id": ID, "include": ["notes"] }),
            "unknown field `include`",
        ),
        (
            json!({ "application_id": ID, "batch": "Batch 2" }),
            "unknown field `batch`",
        ),
        (json!({ "application_id": 7 }), "invalid type"),
        (json!({ "id": ID }), "unknown field `id`"),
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
    assert!(
        server.staff.seen().is_empty(),
        "not even who the key is was asked: {:?}",
        server.staff.seen()
    );
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reviewer_gets_no_offer_and_no_onboarding_and_is_told_why() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    // What the staff API answers anyone but an admin: three nulls, which read as "there is
    // none". The tool must not ask, and must not say so.
    server.staff.answer(
        "application.workflow",
        Answer::data(json!({ "offer": null, "onboarding": null, "intern": null })),
    );

    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": all_sections() }),
        )
        .await;
    let answer = reply.json();
    let admins_only = json!({ "available": false, "reason": "This needs the admin role." });
    assert_eq!(answer["offer"], admins_only);
    assert_eq!(answer["onboarding"], admins_only);
    assert_eq!(
        answer["resume"],
        json!({
            "available": false,
            "reason": "This needs the resumes.read or interns.resumes permission."
        })
    );
    assert!(!reply.text.contains("on_record"), "{}", reply.text);
    // Everything a reviewer may see is there as for an admin.
    assert_eq!(answer["profile"], profile());
    assert_eq!(answer["status"], status());
    assert_eq!(answer["reviews"], reviews());
    assert_eq!(answer["ai_review"], ai_review());
    assert_eq!(answer["assignment"], assignment());
    assert_eq!(answer["contact"], contact());
    assert_eq!(answer["notes"], notes());
    assert_eq!(answer["emails"]["earlier_emails"], 5);

    // And the three reads were never made.
    let made: Vec<String> = batches(&server).concat();
    for method in [
        "application.workflow",
        "offer.versions",
        "application.resume",
    ] {
        assert!(
            !made.iter().any(|read| read == method),
            "{method}: {made:?}"
        );
    }
    assert_nothing_leaked(&reply);

    // `whoami` says the same about the tool, before anyone calls it.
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
            "tool": "get_applicant",
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "offer", "reason": "This needs the admin role." },
                { "section": "onboarding", "reason": "This needs the admin role." },
                { "section": "resume", "reason": "This needs the resumes.read or interns.resumes permission." }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_may_not_read_applications_is_told_so_and_nothing_is_read() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let unavailable = json!({
        "applicant": {
            "available": false,
            "reason": "This needs the applications.read permission."
        },
        "scope": { "test_mode": false },
        "truncated": false
    });
    for arguments in [
        json!({ "application_id": ID }),
        json!({ "email": EMAIL, "sections": ["contact"] }),
    ] {
        let reply = server.call(TOOL, arguments).await;
        assert_eq!(reply.json(), unavailable);
    }
    assert!(server.staff.reads().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_staff_api_does_not_list_for_the_key_is_not_made() {
    let server = server().await;
    // The permissions are there, but the staff API's own list of what this key may call is the
    // last word.
    let mut who = fixture("whoami_admin");
    let methods: Vec<Value> = who["methods"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|method| {
            !["application.aiReview", "application.list"].contains(&method.as_str().unwrap())
        })
        .cloned()
        .collect();
    who["methods"] = json!(methods);
    server.staff.answer(WHOAMI, Answer::data(who));

    let not_allowed = json!({
        "available": false,
        "reason": "This staff role is not allowed to read this."
    });
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["status", "ai_review"] }),
        )
        .await
        .json();
    assert_eq!(answer["ai_review"], not_allowed);
    assert_eq!(answer["status"], status());
    assert_eq!(batches(&server), [["application.get"]]);

    // Without the list read, nobody can be looked up by email; by id it still works.
    server.staff.forget();
    let by_email = server.call(TOOL, json!({ "email": EMAIL })).await.json();
    assert_eq!(by_email["applicant"], not_allowed);
    assert!(server.staff.reads().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_answers_marked_as_test_data() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": all_sections() }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["scope"], json!({ "test_mode": true }));
    assert_eq!(
        answer["offer"],
        offer(),
        "an admin's Test-mode key sees every section"
    );
    // The key decides: nothing in any request says "test mode".
    for read in server.staff.reads() {
        assert!(read["params"].get("testMode").is_none(), "{read}");
    }

    // A real person's application is outside what the key may open, and the staff API says so.
    server.staff.answer(
        "application.get",
        Answer::refusal(
            403,
            "TEST_SCOPE",
            "A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records.",
        ),
    );
    let refused = server.call(TOOL, json!({ "application_id": ID })).await;
    assert_eq!(
        refused.error(),
        "TEST_SCOPE: A Test-mode key opens test accounts and their records only. Check the id, \
         or use a regular key for real records."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_account_opened_with_a_regular_key_says_what_it_is() {
    // A regular key never gets a Test-mode account in a list, but opens one by its id like any
    // other application. The answer's scope then says "not Test mode", which is about the key:
    // the applicant itself has to say that it is a test account.
    let server = server().await;
    let mut application = fixture("application_get");
    application["test"] = json!(true);
    server
        .staff
        .answer("application.get", Answer::data(application.clone()));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["status"] }),
        )
        .await
        .json();
    assert_eq!(answer["scope"], json!({ "test_mode": false }));
    let mut test_account = applicant();
    test_account["test_account"] = json!(true);
    assert_eq!(answer["applicant"], test_account);

    // A real applicant has no such mark, and nothing is made up from a value that is no flag.
    for not_a_test in [json!(false), Value::Null, json!("true"), json!(1)] {
        application["test"] = not_a_test.clone();
        server
            .staff
            .answer("application.get", Answer::data(application.clone()));
        let answer = server
            .call(
                TOOL,
                json!({ "application_id": ID, "sections": ["status"] }),
            )
            .await
            .json();
        assert_eq!(answer["applicant"], applicant(), "{not_a_test}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_address_made_of_a_number_is_shown_whole_where_an_address_belongs() {
    let server = server().await;
    // A college's address made of an enrolment number, which starts like a mobile number.
    let address = "9234567890@mail.example.org";
    let mut application = fixture("application_get");
    application["email"] = json!(address);
    server
        .staff
        .answer("application.get", Answer::data(application));
    let mut emails = fixture("application_emails");
    emails["items"][0]["to"] = json!(address);
    emails["items"][1]["to"] = json!("not-a-real-mailbox@zoom.us");
    emails["items"][2]["to"] = json!("ring 98765 43210 instead");
    emails["items"][3]["to"] = json!("asha@example.com, see https://zoom.us/j/98765432101");
    server
        .staff
        .answer("application.emails", Answer::data(emails));

    // With contact details and without: an address is not a phone number either way.
    for sections in [json!(["emails"]), json!(["emails", "contact", "notes"])] {
        let reply = server
            .call(TOOL, json!({ "application_id": ID, "sections": sections }))
            .await;
        let answer = reply.json();
        assert_eq!(answer["applicant"]["email"], address, "{sections}");
        let sent = answer["emails"]["emails"].as_array().unwrap();
        assert_eq!(sent[0]["to"], address, "{sections}");
        assert_eq!(sent[1]["to"], "not-a-real-mailbox@zoom.us", "{sections}");
        // What is not one address is scrubbed like any text.
        assert_eq!(sent[2]["to"], "ring [phone removed] instead", "{sections}");
        assert_eq!(sent[3]["to"], "asha@example.com, see [link removed]");
        assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));
        assert!(!reply.text.contains("98765"), "{}", reply.text);
    }
}

// ---------------------------------------------------------------------------------------------
// When a read fails
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_the_application_itself_there_is_no_answer() {
    let server = server().await;
    for (answer, expected) in [
        (
            Answer::refusal(404, "NOT_FOUND", "Application not found."),
            "NOT_FOUND: Application not found. Check the id, or look the person up with \
             search_applications.",
        ),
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
        (
            Answer::data(json!(["not", "an", "application"])),
            "UPSTREAM_ERROR: The internship backend sent an answer this server could not read. \
             Try again; if it keeps happening, tell an admin.",
        ),
        (
            Answer::data(Value::Null),
            "UPSTREAM_ERROR: The internship backend sent an answer this server could not read. \
             Try again; if it keeps happening, tell an admin.",
        ),
    ] {
        server.staff.answer("application.get", answer);
        let reply = server.call(TOOL, json!({ "application_id": ID })).await;
        assert_eq!(reply.error(), expected);
        assert_nothing_private(&reply);
    }

    // The batch refused as a whole: the staff API's sentence, and no part of an answer.
    server
        .staff
        .answer("application.get", Answer::fixture("application_get"));
    server.staff.answer(
        "/batch",
        Answer::refusal(
            429,
            "RATE_LIMITED",
            "This key has used its 300 reads for this minute. Wait a minute, then retry.",
        ),
    );
    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    assert_eq!(
        reply.error(),
        "RATE_LIMITED: This key has used its 300 reads for this minute. Wait a minute, then retry."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_section_whose_read_failed_says_so_and_every_other_section_stands() {
    let unavailable = "The internship database is temporarily unavailable. Please retry.";
    let failed =
        json!({ "available": false, "reason": format!("SERVICE_UNAVAILABLE: {unavailable}") });
    // The read that fails, and the sections that go with it.
    let table: [(&str, &[&str]); 6] = [
        ("review.list", &["reviews"]),
        ("application.aiReview", &["ai_review"]),
        ("publicAssignment.forApplication", &["assignment"]),
        ("application.workflow", &["offer", "onboarding"]),
        ("application.emails", &["emails"]),
        ("application.resume", &["resume"]),
    ];
    let whole: [(&str, Value); 9] = [
        ("profile", profile()),
        ("status", status()),
        ("timeline", timeline()),
        ("reviews", reviews()),
        ("ai_review", ai_review()),
        ("assignment", assignment()),
        ("offer", offer()),
        ("onboarding", onboarding()),
        ("resume", resume()),
    ];
    for (method, lost) in table {
        let server = server().await;
        server.staff.answer(
            method,
            Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable),
        );
        let mut sections: Vec<&str> = DEFAULT_SECTIONS.to_vec();
        sections.extend(["emails", "resume"]);
        let reply = server
            .call(TOOL, json!({ "application_id": ID, "sections": sections }))
            .await;
        let answer = reply.json();
        for (section, expected) in &whole {
            if lost.contains(section) {
                assert_eq!(answer[*section], failed, "{method}: {section}");
            } else {
                assert_eq!(answer[*section], *expected, "{method}: {section}");
            }
        }
        let emails_lost = lost.contains(&"emails");
        assert_eq!(answer["emails"] == failed, emails_lost, "{method}");
        assert_eq!(answer["truncated"], false);
        assert_nothing_private(&reply);
    }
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
        "application.get",
        [left_out.clone(), Answer::fixture("application_get")],
    );
    server.staff.answer_in_turn(
        "application.emails",
        [left_out.clone(), Answer::fixture("application_emails")],
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["status", "reviews", "emails"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["status"], status());
    assert_eq!(answer["reviews"], reviews());
    assert_eq!(answer["emails"]["emails"].as_array().unwrap().len(), 20);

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
                    "application.get".to_owned(),
                    "review.list".to_owned(),
                    "application.emails".to_owned()
                ]
            ),
            ("/staff/v1/call", vec!["application.get".to_owned()]),
            ("/staff/v1/call", vec!["application.emails".to_owned()])
        ]
    );
    assert_eq!(
        seen[2].body,
        Some(json!({ "method": "application.get", "params": { "id": ID } })),
        "the same read, alone"
    );

    // A read that is too large on its own as well fails its section, in the staff API's words.
    server.staff.answer("application.emails", left_out);
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["status", "emails"] }),
        )
        .await
        .json();
    assert_eq!(answer["status"], status());
    assert_eq!(
        answer["emails"],
        json!({
            "available": false,
            "reason": "RESPONSE_TOO_LARGE: The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch."
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_offer_stands_without_its_versions_when_only_their_read_failed() {
    let server = server().await;
    server.staff.answer(
        "offer.versions",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["offer", "onboarding"] }),
        )
        .await
        .json();
    let mut expected = offer();
    expected["versions"] = json!({
        "available": false,
        "reason": "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
    });
    assert_eq!(answer["offer"], expected);
    assert_eq!(answer["onboarding"], onboarding());

    // A reply that is not a list of versions is not "no versions" either.
    server
        .staff
        .answer("offer.versions", Answer::data(json!({ "versions": [] })));
    let answer = server
        .call(TOOL, json!({ "application_id": ID, "sections": ["offer"] }))
        .await
        .json();
    assert_eq!(answer["offer"]["versions"]["available"], false);
    assert_eq!(answer["offer"]["status"], "Accepted");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_offer_that_is_not_this_roles_to_see_is_never_said_to_be_none() {
    // Who the key is can be up to 30 seconds old. Someone who was an admin a moment ago is
    // answered by the staff API as what they are now: the versions are refused, and
    // `application.workflow` sends three nulls without any refusal.
    let server = server().await;
    server.staff.answer(
        "application.workflow",
        Answer::data(json!({ "offer": null, "onboarding": null, "intern": null })),
    );
    server.staff.answer(
        "offer.versions",
        Answer::refusal(403, "FORBIDDEN", "This offer belongs to another account."),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["status", "offer", "onboarding"] }),
        )
        .await;
    let answer = reply.json();
    let refused = json!({
        "available": false,
        "reason": "FORBIDDEN: This offer belongs to another account."
    });
    assert_eq!(answer["offer"], refused);
    assert_eq!(answer["onboarding"], refused);
    assert_eq!(answer["status"], status());
    assert!(!reply.text.contains("on_record") && !reply.text.contains("joined"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_onboarding_form_that_is_not_this_roles_to_see_is_never_said_to_be_none() {
    // The same when only the onboarding is asked for. `application.workflow` sends someone who
    // is no admin (any more) three nulls and no refusal, so the list of offer versions is read
    // beside it for its refusal, also when nobody asked for the offer.
    let server = server().await;
    server.staff.answer(
        "application.workflow",
        Answer::data(json!({ "offer": null, "onboarding": null, "intern": null })),
    );
    server.staff.answer(
        "offer.versions",
        Answer::refusal(403, "FORBIDDEN", "This offer belongs to another account."),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["onboarding"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["onboarding"],
        json!({
            "available": false,
            "reason": "FORBIDDEN: This offer belongs to another account."
        })
    );
    assert!(
        !reply.text.contains("on_record") && !reply.text.contains("joined"),
        "an intern must not be told to have no onboarding form and not to have joined: {}",
        reply.text
    );
    assert_eq!(
        batches(&server),
        [["application.get", "application.workflow", "offer.versions"]]
    );

    // An admin who asks for the onboarding alone gets it, and nothing of the offer with it.
    let admin = self::server().await;
    let reply = admin
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["onboarding"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["onboarding"], onboarding());
    assert!(answer.get("offer").is_none(), "{}", reply.text);
    assert!(
        !reply.text.contains("versions") && !reply.text.contains("stipend"),
        "the versions were read as a check, not to be shown: {}",
        reply.text
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn three_nulls_prove_nothing_when_the_check_beside_them_could_not_be_read() {
    let unavailable = "The internship database is temporarily unavailable. Please retry.";
    let failed =
        json!({ "available": false, "reason": format!("SERVICE_UNAVAILABLE: {unavailable}") });
    let server = server().await;
    server.staff.answer(
        "application.workflow",
        Answer::data(json!({ "offer": null, "onboarding": null, "intern": null })),
    );
    server.staff.answer(
        "offer.versions",
        Answer::refusal(503, "SERVICE_UNAVAILABLE", unavailable),
    );
    // Nothing says whether this is an admin's "there is none" or what anyone else is sent.
    for sections in [
        json!(["onboarding"]),
        json!(["offer"]),
        json!(["offer", "onboarding"]),
    ] {
        let reply = server
            .call(TOOL, json!({ "application_id": ID, "sections": sections }))
            .await;
        let answer = reply.json();
        for section in sections.as_array().unwrap() {
            assert_eq!(answer[section.as_str().unwrap()], failed, "{sections}");
        }
        assert!(
            !reply.text.contains("on_record"),
            "{sections}: {}",
            reply.text
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_offer_no_form_and_no_intern_are_said_only_when_the_staff_api_says_so() {
    let server = server().await;
    // An admin, and the staff API says there is none of the three.
    server.staff.answer(
        "application.workflow",
        Answer::data(json!({ "offer": null, "onboarding": null, "intern": null })),
    );
    server
        .staff
        .answer("offer.versions", Answer::data(json!([])));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["offer", "onboarding"] }),
        )
        .await
        .json();
    assert_eq!(answer["offer"], json!({ "on_record": false }));
    assert_eq!(
        answer["onboarding"],
        json!({ "on_record": false, "intern": { "joined": false } })
    );

    // A reply without the fields at all, or with something else in them, says nothing about
    // whether there is an offer: that is an unreadable reply, not "none".
    let unreadable = json!({
        "available": false,
        "reason": "UPSTREAM_ERROR: The internship backend sent an answer this server could not \
                   read. Try again; if it keeps happening, tell an admin."
    });
    for data in [
        json!({}),
        json!({ "offer": "none", "onboarding": [], "intern": 0 }),
        json!({ "offer": null, "onboarding": null }),
    ] {
        server
            .staff
            .answer("application.workflow", Answer::data(data.clone()));
        let answer = server
            .call(
                TOOL,
                json!({ "application_id": ID, "sections": ["offer", "onboarding"] }),
            )
            .await
            .json();
        if data.get("offer").is_some_and(Value::is_null) {
            assert_eq!(answer["offer"], json!({ "on_record": false }), "{data}");
        } else {
            assert_eq!(answer["offer"], unreadable, "{data}");
        }
        assert_eq!(answer["onboarding"], unreadable, "{data}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn someone_who_joined_is_shown_as_an_intern_with_an_open_offer_marked_expired_or_not() {
    let server = server().await;
    let mut workflow = fixture("application_workflow");
    workflow["intern"] = json!({
        "id": "INT-CANARY-intern-id",
        "applicationId": ID,
        "batch": "Batch 1",
        "joinedOn": "2026-12-22",
        "startOn": "2027-01-05",
        "endOn": "2027-04-04",
        "offerVersion": 2,
        "durationLabel": "CANARY-durationLabel",
        "status": "Paused",
        "projectIds": ["PRJ-CANARY-projectIds"],
        "revision": 3,
        "mentorId": "ACC-CANARY-mentorId",
        "mentorName": "Ishaan Rao",
        "standing": {
            "level": 3,
            "pausedAt": "2026-12-24T04:30:00.000Z",
            "pausedReason": "CANARY-pausedReason",
            "pausedBy": { "id": "ACC-CANARY-pausedBy", "name": "CANARY-pausedBy-name" },
            "excusedReason": "CANARY-excusedReason"
        }
    });
    workflow["onboarding"]["status"] = json!("Approved");
    workflow["onboarding"]["approvedOn"] = json!("2026-12-22T05:00:00.000Z");
    // The offer is still waiting for an answer, and its deadline passed three days before the
    // staff API's clock (25 December, 06:30 UTC).
    workflow["offer"]["status"] = json!("Sent");
    workflow["offer"]["route"] = json!("instant");
    workflow["offer"]["expiresOn"] = json!("2026-12-22T18:29:59.999Z");
    server
        .staff
        .answer("application.workflow", Answer::data(workflow.clone()));

    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["offer", "onboarding"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["onboarding"]["intern"],
        json!({
            "joined": true,
            "status": "Paused",
            "batch": "Batch 1",
            "joined_on": "2026-12-22",
            "start_on": "2027-01-05",
            "end_on": "2027-04-04",
            "mentor": "Ishaan Rao"
        })
    );
    assert_eq!(answer["onboarding"]["status"], "Approved");
    assert_eq!(
        answer["onboarding"]["approved_on"],
        "2026-12-22T05:00:00.000Z"
    );
    assert_eq!(answer["offer"]["status"], "Sent");
    assert_eq!(answer["offer"]["route"], "instant");
    assert_eq!(answer["offer"]["expired"], true);
    assert_nothing_private(&reply);

    workflow["offer"]["expiresOn"] = json!("2026-12-28T18:29:59.999Z");
    server
        .staff
        .answer("application.workflow", Answer::data(workflow));
    let answer = server
        .call(TOOL, json!({ "application_id": ID, "sections": ["offer"] }))
        .await
        .json();
    assert_eq!(answer["offer"]["expired"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_budget_for_contact_details_and_notes_only_costs_those_two_sections() {
    let server = server().await;
    let limit = "This key has asked for contact details or notes 20 times in 10 minutes, which \
        is the limit. Wait a few minutes, then ask again.";
    let refused = Answer::refusal(429, "RATE_LIMITED", limit);
    // The plain read of each goes through; the read with `include` is over the budget.
    server.staff.answer_in_turn(
        "application.get",
        [Answer::fixture("application_get"), refused.clone()],
    );
    server
        .staff
        .answer_in_turn("review.list", [Answer::fixture("review_list"), refused]);

    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["profile", "status", "timeline", "reviews", "contact", "notes"] }),
        )
        .await;
    let answer = reply.json();
    let over_the_budget = json!({ "available": false, "reason": format!("RATE_LIMITED: {limit}") });
    assert_eq!(answer["contact"], over_the_budget);
    assert_eq!(
        answer["notes"],
        json!({ "staff_notes": over_the_budget, "reviewer_comments": over_the_budget })
    );
    // Everything that needs no such read is there, and as it is without notes.
    assert_eq!(answer["profile"], profile());
    assert_eq!(answer["status"], status());
    assert_eq!(answer["timeline"], timeline());
    assert_eq!(answer["reviews"], reviews());
    assert_eq!(
        batches(&server),
        [[
            "application.get",
            "application.get+contact,notes",
            "review.list",
            "review.list+notes"
        ]]
    );
    assert_nothing_private(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn half_of_the_notes_can_be_there_without_the_other_half() {
    let server = server().await;
    server.staff.answer(
        "review.list",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    let answer = server
        .call(TOOL, json!({ "application_id": ID, "sections": ["notes"] }))
        .await
        .json();
    assert_eq!(answer["notes"]["staff_notes"], notes()["staff_notes"]);
    assert_eq!(answer["notes"]["earlier_staff_notes"], 2);
    assert_eq!(
        answer["notes"]["reviewer_comments"],
        json!({
            "available": false,
            "reason": "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
        })
    );

    // A reply without the notes, although they were asked for, is not "no notes".
    let server = self::server().await;
    let mut application = fixture("application_get");
    application.as_object_mut().unwrap().remove("notes");
    server
        .staff
        .answer("application.get", Answer::data(application));
    server.staff.answer(
        "review.list",
        Answer::data(json!({ "rubric": [], "reviews": [] })),
    );
    let answer = server
        .call(TOOL, json!({ "application_id": ID, "sections": ["notes"] }))
        .await
        .json();
    assert_eq!(answer["notes"]["staff_notes"]["available"], false);
    assert!(
        answer["notes"]["staff_notes"]["reason"]
            .as_str()
            .unwrap()
            .starts_with("UPSTREAM_ERROR: ")
    );
    assert_eq!(
        answer["notes"]["reviewer_comments"],
        json!([]),
        "nobody wrote a comment"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_ais_view_of_a_hand_in_is_an_extra_that_can_fail_on_its_own() {
    let server = server().await;
    server.staff.answer(
        "publicAssignment.aiReview",
        Answer::refusal(403, "TEST_SCOPE", "A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records."),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["assignment"] }),
        )
        .await;
    let answer = reply.json();
    let mut expected = assignment();
    // What the list of hand-ins itself says about the AI's review stays.
    expected["hand_ins"][1]["ai_review"] = json!({
        "status": "done",
        "score": 7.2,
        "score_out_of": 10,
        "readiness": "Ready with mentoring",
        "reviewed_on": "2026-12-02T15:44:10.000Z",
        "details_unavailable": "TEST_SCOPE: A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records."
    });
    assert_eq!(answer["assignment"], expected);

    // A review that broke says so, without what the AI service answered.
    server.staff.answer(
        "publicAssignment.aiReview",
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
    let mut hand_ins = fixture("public_assignment_for_application");
    hand_ins["items"][1]["aiReviewStatus"] = json!("manual");
    hand_ins["items"][1]["aiReadiness"] = json!("Needs manual review");
    hand_ins["items"][1]["aiScore"] = Value::Null;
    server
        .staff
        .answer("publicAssignment.forApplication", Answer::data(hand_ins));
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["assignment"] }),
        )
        .await;
    assert_eq!(
        reply.json()["assignment"]["hand_ins"][1]["ai_review"],
        json!({
            "status": "manual",
            "readiness": "Needs manual review",
            "reviewed_on": "2026-12-02T15:44:10.000Z",
            "reason": "The AI review failed."
        })
    );
    assert_nothing_private(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_second_batch_is_sent_when_no_hand_in_has_an_ai_review() {
    let server = server().await;
    let mut hand_ins = fixture("public_assignment_for_application");
    hand_ins["items"][1]["aiReviewStatus"] = json!("pending");
    server
        .staff
        .answer("publicAssignment.forApplication", Answer::data(hand_ins));
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["assignment"] }),
        )
        .await
        .json();
    assert_eq!(
        answer["assignment"]["hand_ins"][1]["ai_review"]["status"],
        "pending"
    );
    assert_eq!(
        batches(&server),
        [["application.get", "publicAssignment.forApplication"]]
    );

    // Nobody was sent an assignment: an empty list, which is an answer.
    server.staff.answer(
        "publicAssignment.forApplication",
        Answer::data(json!({ "items": [] })),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["assignment"] }),
        )
        .await
        .json();
    assert_eq!(answer["assignment"], json!({ "hand_ins": [] }));

    // No list at all is not.
    server.staff.answer(
        "publicAssignment.forApplication",
        Answer::data(json!({ "canManage": true })),
    );
    let answer = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["assignment"] }),
        )
        .await
        .json();
    assert_eq!(answer["assignment"]["available"], false);
}

// ---------------------------------------------------------------------------------------------
// Shaping
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_an_application_does_not_have_is_left_out_or_said_plainly() {
    let server = server().await;
    // A fresh application: nothing filled in yet, no reviews, no AI review, no resume.
    server.staff.answer(
        "application.get",
        Answer::data(json!({
            "id": "OL-2d3e4f50-6789-4123-8567-890123456789",
            "name": "Zoya Khan",
            "email": "zoya.khan@example.com",
            "programId": "software-engineer",
            "program": "Software Engineer Intern",
            "schedule": "full_time",
            "appliedOn": "2026-12-20",
            "status": "Withdrawn",
            "withdrawalReason": "Took another offer. Call me on 98765 43210 if that changes.",
            "batch": "Batch 2",
            "college": "",
            "phone": "",
            "location": "",
            "skills": [],
            "linkedin": "",
            "github": "",
            "videoUrl": "",
            "hasVideo": false,
            "hasResume": false,
            "bio": "",
            "history": [],
            "notes": [],
            "source": "Invite",
            "version": 1,
            "otherApplications": []
        })),
    );
    server.staff.answer(
        "review.list",
        Answer::data(json!({
            "rubric": [{ "id": "video", "label": "Intro video", "weight": 1 }],
            "reviews": [],
            "average": null,
            "mine": null
        })),
    );
    server.staff.answer(
        "application.aiReview",
        Answer::data(json!({ "status": "none" })),
    );
    server.staff.answer(
        "application.resume",
        Answer::data(json!({ "resume": null })),
    );
    server
        .staff
        .answer("application.emails", Answer::data(json!({ "items": [] })));

    let reply = server
        .call(
            TOOL,
            json!({
                "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
                "sections": ["profile", "status", "timeline", "reviews", "ai_review", "emails", "resume", "contact", "notes"]
            }),
        )
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "applicant": {
                "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
                "name": "Zoya Khan",
                "email": "zoya.khan@example.com"
            },
            "profile": {
                "role": "Software Engineer Intern",
                "role_id": "software-engineer",
                "schedule": "full_time",
                "batch": "Batch 2",
                "skills": [],
                "has_video": false,
                "has_resume": false,
                "source": "Invite",
                "other_applications": []
            },
            "status": {
                "status": "Withdrawn",
                "applied_on": "2026-12-20",
                "withdrawal_reason": "Took another offer. Call me on [phone removed] if that changes."
            },
            "timeline": { "entries": [] },
            "reviews": {
                "review_count": 0,
                "rubric": [{ "criterion": "Intro video", "weight": 1 }],
                "reviews": [],
                "scores_out_of": 5
            },
            "ai_review": { "status": "none" },
            "emails": { "emails": [] },
            "resume": { "on_file": false },
            "contact": { "nothing_on_record": true },
            "notes": { "staff_notes": [], "reviewer_comments": [] },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_link_that_is_removed_still_says_where_the_file_is_and_a_share_link_stays() {
    let server = server().await;
    let mut application = fixture("application_get");
    // A share link as Dropbox writes them: its `rlkey` is not a secret, and links to work stay.
    let shared = "https://www.dropbox.com/scl/fi/abc123/intro.mp4?rlkey=k3y0f7hefile&dl=0";
    application["videoUrl"] = json!(shared);
    // A signed link to a file: removed, with the site named so that staff know where it is.
    application["github"] =
        json!("https://storage.example.com/asha/portfolio.zip?X-Goog-Signature=HIDDENsignature");
    // A meeting where a profile link belongs: removed, and the service is not named.
    application["linkedin"] = json!("https://meet.google.com/abc-defg-hij");
    server
        .staff
        .answer("application.get", Answer::data(application));
    let mut hand_ins = fixture("public_assignment_for_application");
    hand_ins["items"][1]["submission"]["liveUrl"] = json!(shared);
    server
        .staff
        .answer("publicAssignment.forApplication", Answer::data(hand_ins));

    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["profile", "assignment"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["profile"]["video"], shared);
    assert_eq!(
        answer["profile"]["github"],
        "[link removed: storage.example.com]"
    );
    assert_eq!(answer["profile"]["linkedin"], "[link removed]");
    let items = &answer["assignment"]["hand_ins"][1]["handed_in"]["items"];
    assert_eq!(items[1]["value"], shared);
    assert_eq!(items[2]["value"], "[link removed]", "a recording at Zoom");
    assert_eq!(items[3]["value"], "[link removed: files.example.com]");
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_with_a_part_missing_fails_that_section_and_is_never_shown_as_empty() {
    let server = server().await;
    let mut application = fixture("application_get");
    application.as_object_mut().unwrap().remove("history");
    server
        .staff
        .answer("application.get", Answer::data(application));
    server
        .staff
        .answer("application.emails", Answer::data(json!({ "total": 0 })));
    server
        .staff
        .answer("application.resume", Answer::data(json!({})));

    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["profile", "status", "timeline", "emails", "resume"] }),
        )
        .await;
    let answer = reply.json();
    let unreadable = json!({
        "available": false,
        "reason": "UPSTREAM_ERROR: The internship backend sent an answer this server could not \
                   read. Try again; if it keeps happening, tell an admin."
    });
    assert_eq!(answer["timeline"], unreadable);
    assert_eq!(answer["emails"], unreadable);
    assert_eq!(answer["resume"], unreadable);
    assert_eq!(answer["profile"], profile());
    // Without a timeline nothing is known about an interview, and nothing is said.
    let mut without_interview = status();
    without_interview
        .as_object_mut()
        .unwrap()
        .remove("interview");
    assert_eq!(answer["status"], without_interview);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut application = fixture("application_get");
    application["bio"] = json!(["not", "a", "text"]);
    application["skills"] = json!("React");
    application["aiScore"] = json!("high");
    application["otherApplications"] = json!({ "not": "a list" });
    application["history"][17]["detail"] = json!(42);
    let mut reviews = fixture("review_list");
    reviews["reviews"][0]["scores"] = json!([4, 5, 4]);
    reviews["reviews"][1]["total"] = json!("3.5");
    reviews["average"] = json!({});
    let mut hand_ins = fixture("public_assignment_for_application");
    hand_ins["items"][1]["submission"]["repoUrl"] = json!({ "url": "x" });
    hand_ins["items"][1]["review"] = json!("Qualified");
    hand_ins["items"][2]["deliverables"] = json!(null);
    server
        .staff
        .answer("application.get", Answer::data(application));
    server.staff.answer("review.list", Answer::data(reviews));
    server
        .staff
        .answer("publicAssignment.forApplication", Answer::data(hand_ins));

    let reply = server.call(TOOL, json!({ "application_id": ID })).await;
    let answer = reply.json();
    assert!(answer["profile"].get("bio").is_none());
    assert!(answer["profile"].get("skills").is_none());
    assert!(answer["profile"].get("other_applications").is_none());
    assert_eq!(
        answer["profile"]["college"],
        "Example Institute of Technology"
    );
    assert!(answer["status"].get("ai_score").is_none());
    assert_eq!(answer["status"]["status"], "Selected");
    assert_eq!(
        answer["timeline"]["entries"][14],
        json!({ "date": "2026-12-22T08:00:00.000Z", "title": "Team call" })
    );
    assert!(answer["reviews"].get("average").is_none());
    assert!(answer["reviews"]["reviews"][0].get("scores").is_none());
    assert_eq!(answer["reviews"]["reviews"][0]["total"], 4.5);
    assert!(answer["reviews"]["reviews"][1].get("total").is_none());
    let reviewed = &answer["assignment"]["hand_ins"][1];
    assert!(reviewed.get("review").is_none());
    assert_eq!(reviewed["handed_in"]["items"].as_array().unwrap().len(), 3);
    assert_eq!(
        answer["assignment"]["hand_ins"][2]["handed_in"]["items"],
        json!([]),
        "without the list of what was asked for, nothing handed in can be named"
    );
    assert_nothing_private(&reply);
}

/// Every free text of a fixture with `filler` behind it, `times` over. Ids, dates, addresses,
/// canaries and the portal's own sentence about an interview keep their shape.
fn stretched(value: &mut Value, filler: &str, times: usize) {
    match value {
        Value::String(text) => {
            let keeps_its_shape = text.starts_with("OL-")
                || text.starts_with("PAS-")
                || text.starts_with("20")
                || text.starts_with("Interview scheduled for ")
                || text.contains("CANARY")
                || text.contains('@')
                || text.len() < 12;
            if !keeps_its_shape {
                text.push(' ');
                text.push_str(&filler.repeat(times));
            }
        }
        Value::Array(items) => items
            .iter_mut()
            .for_each(|item| stretched(item, filler, times)),
        Value::Object(object) => {
            // The title of a timeline entry is one of the portal's own, and is read as such.
            let timeline_entry = object.contains_key("title") && object.contains_key("detail");
            object
                .iter_mut()
                .filter(|(key, _)| !(timeline_entry && *key == "title"))
                .for_each(|(_, inner)| stretched(inner, filler, times));
        }
        _ => {}
    }
}

/// A server whose every fixture has very long texts.
async fn server_with_long_texts(filler: &str) -> TestServer {
    let server = TestServer::start().await;
    for (method, name) in READS {
        let mut data = fixture(name);
        stretched(&mut data, filler, 400);
        server.staff.answer(method, Answer::data(data));
    }
    server
}

const SHORTENED: &str = "Long texts in this answer were shortened to fit one reply. Ask for \
    fewer sections at a time: list only the ones you need in sections.";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_answer_with_long_texts_everywhere_is_shortened_to_fit_and_says_so() {
    let server = server_with_long_texts("and more of the same ").await;
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": all_sections() }),
        )
        .await;
    // Every text cut to the length of its field, the twelve sections come to about 50 KB.
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    assert_eq!(answer["truncated"], true);
    assert_eq!(answer["narrow_by"], SHORTENED);
    // Every section is still there, whole in everything but the length of its texts.
    for section in all_sections() {
        assert!(
            answer[section].is_object() && answer[section].get("available").is_none(),
            "{section}: {}",
            answer[section]
        );
    }
    assert_eq!(answer["applicant"]["application_id"], ID);
    assert_eq!(answer["status"]["applied_on"], "2026-12-01");
    assert_eq!(
        answer["status"]["interview"]["scheduled_for"], "2026-12-09T20:00:00.000Z",
        "the interview is read before anything is cut"
    );
    assert_eq!(answer["timeline"]["entries"].as_array().unwrap().len(), 15);
    assert_eq!(answer["emails"]["emails"].as_array().unwrap().len(), 20);
    assert_eq!(answer["notes"]["staff_notes"].as_array().unwrap().len(), 10);
    assert_eq!(
        answer["assignment"]["hand_ins"].as_array().unwrap().len(),
        3
    );
    // The cuts are marked, and each text still starts with what it started with.
    let bio = answer["profile"]["bio"].as_str().unwrap();
    assert!(bio.ends_with(olentra_admin_mcp::shape::CUT_MARKER), "{bio}");
    assert!(bio.starts_with("Final-year student"));
    assert!(bio.chars().count() < 600);
    assert_nothing_leaked(&reply);

    // With one section, the same texts fit as they are cut for their fields.
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["profile"] }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["truncated"], false);
    assert!(answer.get("narrow_by").is_none());
    let bio = answer["profile"]["bio"].as_str().unwrap();
    let kept = bio
        .strip_suffix(olentra_admin_mcp::shape::CUT_MARKER)
        .expect("cut at the length of a bio, and marked");
    // 600 characters, less a space the cut may have ended on.
    assert!(
        (598..=600).contains(&kept.chars().count()),
        "{}",
        kept.chars().count()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_answer_that_cannot_reach_its_target_is_cut_only_as_far_as_the_cap_asks() {
    // The same in a script of three bytes a character. With every text as short as a text is
    // ever made (80 characters), the twelve sections are still over the 24 KB an answer aims
    // for. Cutting them that far would lose most of every text and gain nothing, so they are
    // cut only until the answer fits the cap.
    let server = server_with_long_texts("लंबा पाठ ").await;
    let reply = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": all_sections() }),
        )
        .await;
    assert!(
        reply.text.len() > olentra_admin_mcp::shape::TARGET_BYTES
            && reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    assert_eq!(answer["truncated"], true);
    assert_eq!(answer["narrow_by"], SHORTENED);
    for section in all_sections() {
        assert!(answer[section].is_object(), "{section}");
    }
    // Cut between characters: the text is still what it was, up to the mark.
    let note = answer["notes"]["staff_notes"][9]["text"].as_str().unwrap();
    let kept = note
        .strip_suffix(olentra_admin_mcp::shape::CUT_MARKER)
        .expect("cut and marked");
    assert!(kept.starts_with("Note twelve, the newest"), "{note}");
    assert!(kept.ends_with("लंबा पाठ ल"), "{note}");
    // Far more of it than the 80 characters it was cut to before, when the answer was sent at
    // this size all the same.
    assert!(
        (150..=250).contains(&kept.chars().count()),
        "{} characters are left of the note",
        kept.chars().count()
    );
    assert_nothing_leaked(&reply);

    // Asked for in two halves, each fits its target.
    for half in [&all_sections()[..6], &all_sections()[6..]] {
        let reply = server
            .call(TOOL, json!({ "application_id": ID, "sections": half }))
            .await;
        assert!(
            reply.text.len() <= olentra_admin_mcp::shape::TARGET_BYTES,
            "{half:?}: {} bytes",
            reply.text.len()
        );
    }
}

// ---------------------------------------------------------------------------------------------
// The log line
// ---------------------------------------------------------------------------------------------

// The default runtime has one thread, which is what `capture_logs` needs.
#[tokio::test]
async fn a_lookup_of_one_person_logs_numbers_and_never_who_was_looked_up() {
    let (logs, _guard) = capture_logs();
    let server = server().await;

    // By id: who the key is, one batch, and one more for the AI's view of a hand-in.
    let found = server.call(TOOL, json!({ "application_id": ID })).await;
    assert!(!found.is_error);
    // By email, with contact details and notes: the search and one batch.
    let by_email = server
        .call(
            TOOL,
            json!({ "email": EMAIL, "sections": ["contact", "notes"] }),
        )
        .await;
    assert!(!by_email.is_error);
    // Nobody has this address: the answer names it, the log does not.
    server.staff.answer(
        "application.list",
        Answer::fixture("application_list_empty"),
    );
    let nobody = server
        .call(TOOL, json!({ "email": "nobody.at.all@example.org" }))
        .await;
    assert!(nobody.error().contains("nobody.at.all@example.org"));
    // Arguments that do not fit the schema, with a value where a section belongs.
    let misfit = server
        .call(
            TOOL,
            json!({ "application_id": ID, "sections": ["Asha Verma"] }),
        )
        .await;
    assert!(misfit.is_error);

    let lines = logs.tool_calls();
    assert_eq!(lines.len(), 4, "{lines:#?}");
    for line in &lines {
        assert_eq!(log_field(line, "tool"), TOOL, "{line}");
    }
    assert_eq!(log_field(&lines[0], "status"), "ok");
    assert_eq!(log_field(&lines[0], "upstream_calls"), "3");
    assert_eq!(log_field(&lines[0], "cache_hit"), "false");
    assert_eq!(
        log_field(&lines[0], "bytes_out"),
        found.text.len().to_string()
    );
    assert_eq!(log_field(&lines[1], "status"), "ok");
    assert_eq!(log_field(&lines[1], "upstream_calls"), "2");
    assert_eq!(log_field(&lines[1], "cache_hit"), "true");
    assert_eq!(log_field(&lines[2], "status"), "tool_error");
    assert_eq!(log_field(&lines[2], "upstream_calls"), "1");
    assert_eq!(log_field(&lines[3], "status"), "tool_error");
    assert_eq!(log_field(&lines[3], "upstream_calls"), "0");

    for line in logs.all() {
        for private in [
            ID,
            "OL-0b1e2f3a",
            EMAIL,
            "nobody.at.all",
            "example.",
            "Asha",
            "Verma",
            "91234",
            "Pune",
            "staff-only",
            "contact",
            "notes",
            "CANARY",
            server.key.as_str(),
            "osk_",
            "127.0.0.1",
            "/staff/v1",
        ] {
            assert!(
                !line.contains(private),
                "{private:?} is in a log line: {line}"
            );
        }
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
        .unwrap_or_else(|| panic!("{TOOL} is not served: {body}"));

    assert_eq!(tool["title"], "One applicant in detail");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Applications page, one applicant: "));
    for said in [
        "Returns",
        "application_id",
        "exact email address",
        "from the application timeline",
        "for admins offer",
        "never its contents",
        "contact (phone and location)",
        "notes (staff notes and reviewer comments)",
        "never shown as empty",
        "search_applications",
        "applications.read",
    ] {
        assert!(description.contains(said), "{said}: {description}");
    }

    let schema = &tool["inputSchema"];
    assert_eq!(schema["type"], "object");
    assert_eq!(schema["additionalProperties"], false);
    assert!(schema.get("required").is_none(), "{schema}");
    let properties = schema["properties"].as_object().unwrap();
    let mut names: Vec<&str> = properties.keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(names, ["application_id", "email", "sections"]);
    for name in ["application_id", "email"] {
        assert_eq!(properties[name]["type"], "string", "{name}");
        assert!(
            properties[name]["description"]
                .as_str()
                .is_some_and(|text| !text.is_empty()),
            "{name}"
        );
    }
    assert_eq!(
        properties["sections"]["items"],
        json!({
            "type": "string",
            "enum": [
                "profile", "status", "timeline", "reviews", "ai_review", "assignment", "offer",
                "onboarding", "emails", "resume", "contact", "notes"
            ]
        })
    );
    assert_eq!(properties["sections"]["type"], "array");
    // What each section holds is said where the sections are chosen, so that the tool's own
    // description stays short enough for every client.
    let sections = properties["sections"]["description"].as_str().unwrap();
    for said in [
        "Left out or empty: profile, status, timeline, reviews, ai_review, assignment, offer and onboarding",
        "profile: role, batch, college, skills, bio",
        "status: status, dates, AI and reviewer scores",
        "timeline: the last 15 entries",
        "ai_review: the AI's view of the resume",
        "not the education and work history it read off the resume",
        "offer, admins only",
        "onboarding, admins only",
        "Only when listed here: emails (the 20 newest emails sent to them; their text is not stored), resume, contact (phone and location) and notes",
        "contact and notes are private",
    ] {
        assert!(sections.contains(said), "{said}: {sections}");
    }
    // The AI's scores and the reviewers' are on different scales, and the tool says so.
    assert!(
        description.contains("AI scores are 0 to 10, reviewer scores 0 to 5"),
        "{description}"
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let all: String = READS
        .iter()
        .map(|(_, name)| fixture(name).to_string())
        .collect::<Vec<_>>()
        .join("\n")
        .to_lowercase();
    for hidden in NEVER_IN_AN_ANSWER.iter().chain(&ONLY_ON_REQUEST) {
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in a fixture, so its absence from an answer proves nothing"
        );
    }
    // A canary in every fixture of its own, and the three things free text can hide in each
    // fixture that has free text which is shown.
    for (_, name) in READS {
        if ["application_list", "program_batches"].contains(&name) {
            continue;
        }
        let text = fixture(name).to_string();
        assert!(text.contains("CANARY"), "{name} has no canary");
    }
    for name in [
        "application_get",
        "review_list",
        "application_ai_review",
        "public_assignment_for_application",
        "public_assignment_ai_review",
        "application_emails",
    ] {
        let text = fixture(name).to_string();
        assert!(text.contains("98765"), "{name} hides no phone number");
        assert!(
            [
                "zoom.us",
                "join.slack.com",
                "chat.whatsapp.com",
                "meet.google.com",
                "token="
            ]
            .iter()
            .any(|link| text.contains(link)),
            "{name} hides no link"
        );
    }
    let application = fixture("application_get").to_string();
    assert!(application.contains("zoom.us/j/") && application.contains("join.slack.com/t/"));
}
