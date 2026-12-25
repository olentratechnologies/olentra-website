//! `get_roles_and_setup`.

use std::time::Duration;

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "get_roles_and_setup";
const ROLE: &str = "software-engineer";
const HANDBOOK: &str = "HBK-11111111-2222-4333-8444-000000000001";
const TEMPLATE: &str = "TPL-11111111-2222-4333-8444-000000000001";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";
const UNAVAILABLE: &str = "SERVICE_UNAVAILABLE: The internship database is temporarily \
    unavailable. Please retry.";

/// A server whose stand-in knows everything the nine sections read. The fixtures hold what the
/// handlers send, also what the staff API takes out before it answers (the pictures of a role
/// with their signed paths, the ids of cover pictures): the tool must not pass any of it on.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    for (method, name) in [
        ("program.list", "setup__program_list"),
        ("program.batches", "program_batches"),
        ("intern.public", "setup__intern_public"),
        ("program.get", "setup__program_get"),
        ("handbook.list", "setup__handbook_list"),
        ("handbook.get", "setup__handbook_get"),
        ("resource.list", "setup__resource_list"),
        ("template.list", "setup__template_list"),
    ] {
        server.staff.answer(method, Answer::fixture(name));
    }
    // The published text of the handbook is what `handbook.get` adds when a version is named.
    server.staff.answer_when(
        "handbook.get",
        json!({ "version": 3 }),
        Answer::fixture("setup__handbook_get_version"),
    );
    server
}

fn down() -> Answer {
    Answer::refusal(
        503,
        "SERVICE_UNAVAILABLE",
        "The internship database is temporarily unavailable. Please retry.",
    )
}

/// Every section, with the three ids the text sections need.
fn everything() -> Value {
    json!({
        "sections": [
            "roles", "batches", "settings", "role_content", "handbooks", "handbook_text",
            "resources", "templates", "template_text"
        ],
        "role_id": ROLE,
        "handbook_id": HANDBOOK,
        "template_id": TEMPLATE
    })
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (the draft of a published role, the editor's draft of a handbook, the text of
/// every template that was not asked for, the careers page's own lists), the ids and signed
/// paths of pictures, and the Zoom link, the Slack invite and the phone number in the texts
/// that are shown. (The hidden values are looked for by their own names: "hidden" alone is
/// also what a role's form says of a field that applicants are not asked for.)
const NEVER_IN_AN_ANSWER: [&str; 18] = [
    "CANARY",
    "HIDDENzoom",
    "HIDDENslack",
    "HIDDENsigned",
    "zoom",
    "slack",
    "98765",
    "MED-",
    "9100000",
    "/media/",
    "sig=",
    "token=",
    "gallery",
    "og_image",
    "cover_image",
    "coverImage",
    "media_id",
    "variants",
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

/// The reads the tool made, each as `path method params`, sorted: three requests go out side
/// by side, so the order they arrive in is not the tool's doing.
fn reads_made(server: &TestServer) -> Vec<String> {
    let mut reads: Vec<String> = server
        .staff
        .seen()
        .iter()
        .filter(|request| request.path != "/staff/v1/whoami")
        .flat_map(|request| {
            let place = request.path.trim_start_matches("/staff/v1/").to_owned();
            request
                .calls()
                .into_iter()
                .map(move |call| {
                    let method = call["method"].as_str().unwrap().to_owned();
                    match call.get("params") {
                        Some(params) => format!("{place} {method} {params}"),
                        None => format!("{place} {method}"),
                    }
                })
                .collect::<Vec<_>>()
        })
        .collect();
    reads.sort();
    reads
}

/// A text of a fixture as an answer shows it: without the meeting link, the invite and the
/// phone number that are hidden in it.
fn scrubbed(text: &str) -> String {
    text.trim()
        .replace(
            "https://zoom.us/j/98765432101?pwd=HIDDENzoompwd",
            "[link removed]",
        )
        .replace(
            "https://join.slack.com/t/example/shared_invite/zt-HIDDENslackinvite",
            "[link removed]",
        )
        .replace("98765 43210", "[phone removed]")
}

fn chars(text: &str) -> usize {
    text.trim().chars().count()
}

// ---------------------------------------------------------------------------------------------
// What the fixtures look like in an answer
// ---------------------------------------------------------------------------------------------

/// The four roles: one open with an extended deadline, one that opens later, a draft that has
/// neither fee nor stipend yet and takes any schedule, and an archived one.
fn roles() -> Value {
    json!({ "roles": [
        {
            "role_id": "software-engineer",
            "role": "Software Engineer Intern",
            "status": "published",
            "applications_on": true,
            "fee_inr": 499,
            "stipend_inr_per_month": 5000,
            "pay_type": "stipend",
            "duration": "3 calendar months",
            "schedules": ["part_time", "full_time"],
            "applicants": 240,
            "active_interns": 12,
            "has_unpublished_changes": true,
            "published_at": "2026-11-02T09:15:00.000Z",
            "window": {
                "phase": "open",
                "mode": "custom",
                "closes_at": "2027-01-15T18:29:59.000Z",
                "next_change_at": "2027-01-15T18:29:59.000Z",
                "extension": {
                    "amount": 3,
                    "unit": "days",
                    "previous_deadline_at": "2027-01-12T18:29:59.000Z",
                    "extended_at": "2026-12-20T10:00:00.000Z"
                }
            }
        },
        {
            "role_id": "product-design",
            "role": "Product Design Intern",
            "status": "published",
            "applications_on": true,
            "fee_inr": 0,
            "stipend_inr_per_month": 0,
            "pay_type": "stipend",
            "duration": "2 calendar months (intro on [link removed])",
            "schedules": ["part_time"],
            "applicants": 31,
            "active_interns": 4,
            "has_unpublished_changes": false,
            "published_at": "2026-12-01T06:00:00.000Z",
            "window": {
                "phase": "upcoming",
                "mode": "custom",
                "opens_at": "2027-01-05T03:30:00.000Z",
                "closes_at": "2027-02-01T18:29:59.000Z",
                "next_change_at": "2027-01-05T03:30:00.000Z"
            }
        },
        {
            "role_id": "business-development",
            "role": "Business Development Intern (ask on [link removed])",
            "status": "draft",
            "applications_on": false,
            "pay_type": "commission",
            "any_schedule": true,
            "applicants": 0,
            "active_interns": 0,
            "has_unpublished_changes": true,
            "window": {
                "phase": "off",
                "mode": "inherit",
                "closes_at": "2027-01-31T18:29:59.000Z"
            }
        },
        {
            "role_id": "customer-support",
            "role": "Customer Support Intern, call [phone removed]",
            "status": "archived",
            "applications_on": false,
            "fee_inr": 0,
            "stipend_inr_per_month": 3000,
            "pay_type": "stipend",
            "duration": "1 calendar month",
            "schedules": ["full_time"],
            "applicants": 58,
            "active_interns": 0,
            "has_unpublished_changes": false,
            "published_at": "2026-06-15T05:00:00.000Z",
            "window": {
                "phase": "off",
                "mode": "inherit",
                "closes_at": "2027-01-31T18:29:59.000Z"
            }
        }
    ] })
}

fn batches() -> Value {
    json!({
        "current": "Batch 2",
        "batches": [
            { "name": "Batch 1", "applicants": 240, "interns": 12 },
            { "name": "Batch 2", "applicants": 31, "interns": 0, "current": true },
            { "name": "Winter cohort", "applicants": 0, "interns": 4 }
        ]
    })
}

fn settings() -> Value {
    json!({
        "programme_name": "Example Internship Program (helpline [phone removed])",
        "applications_on": true,
        "application_deadline_at": "2027-01-31T18:29:59.000Z",
        "deadline_extension": {
            "amount": 5,
            "unit": "days",
            "previous_deadline_at": "2027-01-26T18:29:59.000Z",
            "reopened": true,
            "extended_at": "2026-12-21T05:00:00.000Z"
        },
        "compensation": "both",
        "default_duration": "2 months",
        "results_shared_at": "2026-12-01T12:00:00.000Z"
    })
}

/// The published copy of the role's page, with the five newest of its seven revisions.
fn role_content() -> Value {
    let role = fixture("setup__program_get");
    let description = role["published"]["description"].as_str().unwrap();
    json!({
        "role_id": "software-engineer",
        "role": "Software Engineer Intern",
        "status": "published",
        "has_unpublished_changes": true,
        "published_at": "2026-11-02T09:15:00.000Z",
        "content_is": "published",
        "subtitle": "Internship program",
        "summary": "Build real products with a small team, with a mentor beside you.",
        "description": { "text": scrubbed(description), "chars_in_all": chars(description) },
        "labels": {
            "work_mode": "100% remote",
            "schedule": "Part-time/full-time",
            "certificate": "Free"
        },
        "benefits": [
            "A mentor for every intern",
            "Real code reviews",
            "A certificate on completion"
        ],
        "paid_benefits": ["Monthly stipend"],
        "work_areas": ["React and Node.js applications", "AI agents and automation"],
        "skills": ["JavaScript basics", "Git"],
        "prerequisites": [
            { "title": "A laptop", "text": "With a stable connection for the daily standup." },
            { "title": "15 hours a week" }
        ],
        "faq": [
            {
                "question": "Is the internship paid?",
                "answer": "Yes. The stipend is paid monthly."
            },
            { "question": "Can I work part-time?", "answer": "Yes, both schedules are open." }
        ],
        "application_form": {
            "linkedin": "required",
            "github": "optional",
            "video": "hidden",
            "link_field_name": "Portfolio or work samples"
        },
        "search_title": "Software Engineer Internship",
        "search_description": "A remote software engineering internship.",
        "keywords": ["software internship", "remote internship"],
        "applicant_countries": ["India"],
        "screening_focus": "Look for shipped side projects and clear writing.",
        "revisions": [
            {
                "revision": 7,
                "note": "Stipend wording",
                "published_at": "2026-11-02T09:15:00.000Z",
                "published_by": "Meera Nair"
            },
            {
                "revision": 6,
                "published_at": "2026-10-20T07:00:00.000Z",
                "published_by": "Meera Nair"
            },
            {
                "revision": 5,
                "note": "New FAQ",
                "published_at": "2026-10-01T07:00:00.000Z",
                "published_by": "Ishaan Rao"
            },
            {
                "revision": 4,
                "published_at": "2026-09-12T07:00:00.000Z",
                "published_by": "Ishaan Rao"
            },
            {
                "revision": 3,
                "published_at": "2026-08-30T07:00:00.000Z",
                "published_by": "Meera Nair"
            }
        ],
        "earlier_revisions": 2
    })
}

/// The three handbooks: one for everyone, a copy for part-time interns of one batch, and a
/// draft for one role.
fn handbooks() -> Value {
    json!({
        "handbooks": [
            {
                "handbook_id": "HBK-11111111-2222-4333-8444-000000000001",
                "title": "Intern handbook",
                "summary": "Rules, hours and leave. Questions: [phone removed]",
                "status": "Published",
                "version": 3,
                "required_version": 2,
                "published_at": "2026-12-01T05:30:00.000Z",
                "updated_at": "2026-12-20T11:45:00.000Z",
                "updated_by": "Meera Nair",
                "has_draft_changes": true,
                "must_acknowledge": true,
                "locks_work": true,
                "for_everyone": true,
                "audience_count": 16,
                "acknowledged_count": 11
            },
            {
                "handbook_id": "HBK-11111111-2222-4333-8444-000000000002",
                "title": "Part-time addendum",
                "summary": "For part-time interns. Intro call: [link removed]",
                "status": "Published",
                "version": 1,
                "required_version": 1,
                "published_at": "2026-12-05T05:30:00.000Z",
                "updated_at": "2026-12-05T05:30:00.000Z",
                "updated_by": "Meera Nair",
                "has_draft_changes": false,
                "must_acknowledge": true,
                "locks_work": false,
                "only_batches": ["Batch 1"],
                "only_schedules": ["part_time"],
                "audience_count": 5,
                "acknowledged_count": 5,
                "copied_from_handbook_id": "HBK-11111111-2222-4333-8444-000000000001"
            },
            {
                "handbook_id": "HBK-11111111-2222-4333-8444-000000000003",
                "title": "Sales playbook",
                "summary": "Draft. Feedback in [link removed]",
                "status": "Draft",
                "version": 0,
                "required_version": 0,
                "updated_at": "2026-12-22T09:00:00.000Z",
                "updated_by": "Ishaan Rao",
                "has_draft_changes": true,
                "must_acknowledge": false,
                "locks_work": false,
                "only_role_ids": ["business-development"],
                "audience_count": 0,
                "acknowledged_count": 0
            }
        ],
        "published_count": 2,
        "counts_cover": "audience_count and acknowledged_count are of everyone the handbook is \
                         for now, in every batch (interns who completed are not counted)."
    })
}

fn versions() -> Value {
    json!([
        {
            "version": 3,
            "change_note": "Leave rules rewritten. Ask on [phone removed].",
            "important": true,
            "published_at": "2026-12-01T05:30:00.000Z",
            "published_by": "Meera Nair",
            "acknowledgements": 11
        },
        {
            "version": 2,
            "important": false,
            "published_at": "2026-11-10T05:30:00.000Z",
            "published_by": "Meera Nair",
            "acknowledgements": 14
        },
        {
            "version": 1,
            "change_note": "First version.",
            "important": true,
            "published_at": "2026-10-01T05:30:00.000Z",
            "published_by": "Ishaan Rao",
            "acknowledgements": 14
        }
    ])
}

/// The handbook's published text. Its editor's draft has moved on, and is not what is shown.
fn handbook_text() -> Value {
    let published = fixture("setup__handbook_get_version");
    let body = published["shownVersion"]["body"].as_str().unwrap();
    json!({
        "handbook_id": HANDBOOK,
        "title": "Intern handbook",
        "status": "Published",
        "version": 3,
        "has_draft_changes": true,
        "text_is": "published",
        "text_version": 3,
        "text": { "text": scrubbed(body), "chars_in_all": chars(body) },
        "versions": versions()
    })
}

/// The four learning links. A recording at a meeting service is removed without a word about
/// where it was; a signed link to a file is removed too, with the site named.
fn resources() -> Value {
    json!({ "resources": [
        {
            "resource_id": "RES-11111111-2222-4333-8444-000000000001",
            "title": "React documentation",
            "link": "https://react.example.org/learn",
            "kind": "doc",
            "minutes": 90,
            "only_role_ids": ["software-engineer"]
        },
        {
            "resource_id": "RES-11111111-2222-4333-8444-000000000002",
            "title": "Welcome call recording",
            "link": "[link removed]",
            "kind": "video",
            "minutes": 45,
            "for_every_role": true
        },
        {
            "resource_id": "RES-11111111-2222-4333-8444-000000000003",
            "title": "Design critique basics (ask in [link removed])",
            "link": "https://design.example.com/critique?lesson=2",
            "kind": "article",
            "minutes": 20,
            "only_role_ids": ["product-design"]
        },
        {
            "resource_id": "RES-11111111-2222-4333-8444-000000000004",
            "title": "Sales scripts, hotline [phone removed]",
            "link": "[link removed: files.example.com]",
            "kind": "doc",
            "minutes": 0,
            "only_role_ids": ["business-development", "customer-support"]
        }
    ] })
}

/// The links of one role: its own, and the ones for every role.
fn resources_of_the_role() -> Value {
    json!({
        "resources": [resources()["resources"][0], resources()["resources"][1]],
        "for_role_id": ROLE
    })
}

/// The three templates by name and subject. Their texts are not there, only how long each is.
fn templates() -> Value {
    let list = fixture("setup__template_list");
    let length = |index: usize| chars(list[index]["body"].as_str().unwrap());
    json!({ "templates": [
        {
            "template_id": "TPL-11111111-2222-4333-8444-000000000001",
            "name": "Interview invite",
            "subject": "Your interview for {programName}",
            "updated_at": "2026-12-10T08:00:00.000Z",
            "text_chars": length(0)
        },
        {
            "template_id": "TPL-11111111-2222-4333-8444-000000000002",
            "name": "Offer follow-up",
            "subject": "A reminder about your offer, hotline [phone removed]",
            "updated_at": "2026-12-12T08:00:00.000Z",
            "text_chars": length(1)
        },
        {
            "template_id": "TPL-11111111-2222-4333-8444-000000000003",
            "name": "Welcome",
            "subject": "Welcome aboard",
            "updated_at": "2026-11-01T08:00:00.000Z",
            "text_chars": length(2)
        }
    ] })
}

fn template_text() -> Value {
    let list = fixture("setup__template_list");
    let body = list[0]["body"].as_str().unwrap();
    json!({
        "template_id": TEMPLATE,
        "name": "Interview invite",
        "subject": "Your interview for {programName}",
        "updated_at": "2026-12-10T08:00:00.000Z",
        "text": { "text": scrubbed(body), "chars_in_all": chars(body) }
    })
}

// ---------------------------------------------------------------------------------------------
// The sections
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_sections_it_answers_with_the_roles_the_batches_and_the_settings() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;
    assert_eq!(
        reply.json(),
        json!({
            "roles": roles(),
            "batches": batches(),
            "settings": settings(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, then three requests side by side: the two that this server caches, each
    // on its own, and one batch for the rest. No read carries a param.
    assert_eq!(server.staff.seen().len(), 4);
    assert_eq!(
        reads_made(&server),
        [
            "batch intern.public",
            "call program.batches",
            "call program.list"
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    let older = server.call(TOOL, everything()).await;
    let newer = server.call_modern(TOOL, everything()).await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["roles"], roles());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn all_nine_sections_fit_one_answer_and_ten_reads() {
    let server = server().await;
    let reply = server.call(TOOL, everything()).await;
    assert_eq!(
        reply.json(),
        json!({
            "roles": roles(),
            "batches": batches(),
            "settings": settings(),
            "role_content": role_content(),
            "handbooks": handbooks(),
            "handbook_text": handbook_text(),
            "resources": resources_of_the_role(),
            "templates": templates(),
            "template_text": template_text(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes",
        reply.text.len()
    );

    // The six reads that are not cached go out as one batch, in a fixed order. Only the role's
    // own id is sent with `program.get`: no picture is asked for.
    let seen = server.staff.seen();
    let batch = seen
        .iter()
        .find(|request| request.path == "/staff/v1/batch")
        .unwrap();
    assert_eq!(
        batch.calls(),
        [
            json!({ "method": "intern.public" }),
            json!({ "method": "program.get", "params": { "id": ROLE } }),
            json!({ "method": "handbook.list" }),
            json!({ "method": "handbook.get", "params": { "id": HANDBOOK } }),
            json!({ "method": "resource.list" }),
            json!({ "method": "template.list" }),
        ]
    );
    // The handbook's draft has moved on since it was published, so the published text is one
    // more read: nine reads in all, and the request for who the key is.
    assert_eq!(
        reads_made(&server),
        [
            "batch handbook.get {\"id\":\"HBK-11111111-2222-4333-8444-000000000001\"}".to_owned(),
            "batch handbook.list".to_owned(),
            "batch intern.public".to_owned(),
            "batch program.get {\"id\":\"software-engineer\"}".to_owned(),
            "batch resource.list".to_owned(),
            "batch template.list".to_owned(),
            "call handbook.get {\"id\":\"HBK-11111111-2222-4333-8444-000000000001\",\"version\":3}"
                .to_owned(),
            "call program.batches".to_owned(),
            "call program.list".to_owned(),
        ]
    );
    assert_eq!(
        seen.len(),
        5,
        "whoami, two cached reads, a batch, a version"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_section_makes_the_reads_it_needs_and_no_others() {
    let handbook = format!("{{\"id\":\"{HANDBOOK}\"}}");
    let version = format!("{{\"id\":\"{HANDBOOK}\",\"version\":3}}");
    let cases: Vec<(Value, Vec<&str>, Vec<String>)> = vec![
        (
            json!({ "sections": ["roles"] }),
            vec!["roles"],
            vec!["call program.list".to_owned()],
        ),
        (
            json!({ "sections": ["batches"] }),
            vec!["batches"],
            vec!["call program.batches".to_owned()],
        ),
        (
            json!({ "sections": ["settings"] }),
            vec!["settings"],
            vec!["batch intern.public".to_owned()],
        ),
        (
            json!({ "sections": ["role_content"], "role_id": ROLE }),
            vec!["role_content"],
            vec!["batch program.get {\"id\":\"software-engineer\"}".to_owned()],
        ),
        (
            json!({ "sections": ["handbooks"] }),
            vec!["handbooks"],
            vec!["batch handbook.list".to_owned()],
        ),
        (
            json!({ "sections": ["handbook_text"], "handbook_id": HANDBOOK }),
            vec!["handbook_text"],
            vec![
                format!("batch handbook.get {handbook}"),
                format!("call handbook.get {version}"),
            ],
        ),
        (
            json!({ "sections": ["resources"] }),
            vec!["resources"],
            vec!["batch resource.list".to_owned()],
        ),
        (
            json!({ "sections": ["templates"] }),
            vec!["templates"],
            vec!["batch template.list".to_owned()],
        ),
        (
            json!({ "sections": ["template_text"], "template_id": TEMPLATE }),
            vec!["template_text"],
            vec!["batch template.list".to_owned()],
        ),
        // The list of templates and the text of one come from the same read.
        (
            json!({ "sections": ["template_text", "templates"], "template_id": TEMPLATE }),
            vec!["template_text", "templates"],
            vec!["batch template.list".to_owned()],
        ),
        // Named twice or in any order: once each.
        (
            json!({ "sections": ["settings", "roles", "settings", "roles"] }),
            vec!["roles", "settings"],
            vec![
                "batch intern.public".to_owned(),
                "call program.list".to_owned(),
            ],
        ),
        (
            json!({ "sections": [] }),
            vec!["batches", "roles", "settings"],
            vec![
                "batch intern.public".to_owned(),
                "call program.batches".to_owned(),
                "call program.list".to_owned(),
            ],
        ),
    ];
    for (arguments, parts, reads) in cases {
        // A server of its own each time: the roles and the batches are cached for a while.
        let server = server().await;
        let reply = server.call(TOOL, arguments.clone()).await;
        let answer = reply.json();
        let mut names: Vec<&str> = answer
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .filter(|name| !["scope", "truncated"].contains(name))
            .collect();
        names.sort_unstable();
        assert_eq!(names, parts, "{arguments}");
        assert_eq!(reads_made(&server), reads, "{arguments}");
        for (name, expected) in [
            ("roles", roles()),
            ("batches", batches()),
            ("settings", settings()),
            ("role_content", role_content()),
            ("handbooks", handbooks()),
            ("handbook_text", handbook_text()),
            ("resources", resources()),
            ("templates", templates()),
            ("template_text", template_text()),
        ] {
            if parts.contains(&name) {
                assert_eq!(answer[name], expected, "{arguments}");
            }
        }
        assert_nothing_leaked(&reply);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_roles_and_the_batches_are_cached_and_the_key_is_still_checked() {
    let server = server().await;
    let first = server.call(TOOL, json!({})).await.json();
    assert_eq!(reads_made(&server).len(), 3);

    // Within half a minute the roles and the batches come from this server's own memory: only
    // the batch for the settings goes out, and the staff API sees the key there.
    server.staff.forget();
    let second = server.call(TOOL, json!({})).await.json();
    assert_eq!(second, first);
    assert_eq!(server.staff.seen().len(), 1);
    assert_eq!(reads_made(&server), ["batch intern.public"]);

    // A call that reads nothing at all is not answered from memory alone: the key is checked
    // before the answer leaves.
    server.staff.forget();
    let third = server
        .call(TOOL, json!({ "sections": ["roles", "batches"] }))
        .await
        .json();
    assert_eq!(third["roles"], roles());
    assert_eq!(third["batches"], batches());
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 1);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
    // And a key that is no longer good gets nothing of what is remembered.
    server.staff.answer(
        WHOAMI,
        Answer::refusal(401, "UNAUTHENTICATED", "Send a valid staff key."),
    );
    let refused = server
        .call(TOOL, json!({ "sections": ["roles", "batches"] }))
        .await;
    assert!(
        refused.error().starts_with("UNAUTHENTICATED: "),
        "{}",
        refused.text
    );
    assert!(!refused.text.contains("Software Engineer"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_three_requests_of_one_call_run_side_by_side() {
    let server = server().await;
    let slow = Duration::from_millis(300);
    for (method, name) in [
        ("program.list", "setup__program_list"),
        ("program.batches", "program_batches"),
        ("intern.public", "setup__intern_public"),
    ] {
        server
            .staff
            .answer(method, Answer::fixture(name).after(slow));
    }
    let started = std::time::Instant::now();
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["roles"], roles());
    // One after another they would take three times as long.
    assert!(server.staff.most_running() >= 2);
    assert!(started.elapsed() < slow * 3, "{:?}", started.elapsed());
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let cases: Vec<(Value, &str)> = vec![
        // A text section needs the one thing it is about,
        (
            json!({ "sections": ["role_content"] }),
            "INVALID_REQUEST: sections [\"role_content\"] needs role_id: the role_id of one \
             role, as sections [\"roles\"] lists them (for example software-engineer).",
        ),
        (
            json!({ "sections": ["handbook_text"] }),
            "INVALID_REQUEST: sections [\"handbook_text\"] needs handbook_id: the id of one of \
             them, as sections [\"handbooks\"] lists them.",
        ),
        (
            json!({ "sections": ["templates", "template_text"] }),
            "INVALID_REQUEST: sections [\"template_text\"] needs template_id: the id of one of \
             them, as sections [\"templates\"] lists them.",
        ),
        // and an id that no section would use is not quietly ignored.
        (
            json!({ "role_id": ROLE }),
            "INVALID_REQUEST: role_id is used by role_content (one role's page text) and by \
             resources (the learning links of one role). Add one of them to sections, or leave \
             role_id out.",
        ),
        (
            json!({ "sections": ["roles", "handbooks"], "role_id": ROLE }),
            "INVALID_REQUEST: role_id is used by role_content (one role's page text) and by \
             resources (the learning links of one role). Add one of them to sections, or leave \
             role_id out.",
        ),
        (
            json!({ "handbook_id": HANDBOOK }),
            "INVALID_REQUEST: handbook_id is only used by handbook_text. Add \"handbook_text\" \
             to sections, or leave handbook_id out.",
        ),
        (
            json!({ "sections": ["handbooks"], "handbook_id": HANDBOOK }),
            "INVALID_REQUEST: handbook_id is only used by handbook_text. Add \"handbook_text\" \
             to sections, or leave handbook_id out.",
        ),
        (
            json!({ "sections": ["templates"], "template_id": TEMPLATE }),
            "INVALID_REQUEST: template_id is only used by template_text. Add \"template_text\" \
             to sections, or leave template_id out.",
        ),
        // Each id has its own shape.
        (
            json!({ "sections": ["role_content"], "role_id": "Software Engineer" }),
            "INVALID_REQUEST: role_id must be an id: 1 to 120 letters, digits, \"-\" or \"_\", \
             as shown in the rows of the list tools. It is not a name.",
        ),
        (
            json!({ "sections": ["handbook_text"], "handbook_id": TEMPLATE }),
            "INVALID_REQUEST: handbook_id must be an id that starts with \"HBK-\", as sections \
             [\"handbooks\"] lists them.",
        ),
        (
            json!({ "sections": ["handbook_text"], "handbook_id": "Intern handbook" }),
            "INVALID_REQUEST: handbook_id must be an id: 1 to 120 letters, digits, \"-\" or \
             \"_\", as shown in the rows of the list tools. It is not a name.",
        ),
        (
            json!({ "sections": ["template_text"], "template_id": HANDBOOK }),
            "INVALID_REQUEST: template_id must be an id that starts with \"TPL-\", as sections \
             [\"templates\"] lists them.",
        ),
        (
            json!({ "sections": ["template_text"], "template_id": "TPL-" }),
            "INVALID_REQUEST: template_id must be an id that starts with \"TPL-\", as sections \
             [\"templates\"] lists them.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not have cannot be asked of it: no pictures, no batch of its own, no
    // way to choose the draft.
    for (arguments, problem) in [
        (json!({ "sections": ["media"] }), "unknown variant"),
        (json!({ "sections": ["careers_page"] }), "unknown variant"),
        (json!({ "sections": "roles" }), "invalid type"),
        (
            json!({ "include_media": true }),
            "unknown field `include_media`",
        ),
        (json!({ "batch": "Batch 1" }), "unknown field `batch`"),
        (
            json!({ "schedule": "full_time" }),
            "unknown field `schedule`",
        ),
        (json!({ "version": 2 }), "unknown field `version`"),
        (
            json!({ "include_template": true }),
            "unknown field `include_template`",
        ),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "role_id": 7 }), "invalid type"),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert!(
            reply.error().starts_with("INVALID_REQUEST: ") && reply.text.contains(problem),
            "{arguments}: {}",
            reply.text
        );
    }
    assert!(server.staff.seen().is_empty(), "{:?}", server.staff.seen());

    // An empty id is as good as none.
    let reply = server
        .call(
            TOOL,
            json!({ "role_id": " ", "handbook_id": "", "template_id": "  " }),
        )
        .await;
    assert_eq!(reply.json()["roles"], roles());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn learning_links_are_narrowed_to_one_role_and_a_long_list_says_what_it_left_out() {
    let server = server().await;
    let answer = server
        .call(TOOL, json!({ "sections": ["resources"], "role_id": ROLE }))
        .await
        .json();
    assert_eq!(answer["resources"], resources_of_the_role());
    // The staff API has no such filter: nothing is sent with the read.
    assert_eq!(reads_made(&server), ["batch resource.list"]);

    // A role that has no link of its own still has the ones for every role.
    let answer = server
        .call(
            TOOL,
            json!({ "sections": ["resources"], "role_id": "seo-organic-growth" }),
        )
        .await
        .json();
    assert_eq!(
        answer["resources"],
        json!({
            "resources": [resources()["resources"][1]],
            "for_role_id": "seo-organic-growth"
        })
    );

    // The portal keeps up to 200 links; an answer shows the first 100 and says how many more
    // there are.
    let many: Vec<Value> = (0..130)
        .map(|number| {
            json!({
                "id": format!("RES-00000000-0000-4000-8000-{number:012}"),
                "title": format!("Link {number}"),
                "url": format!("https://learn.example.org/{number}"),
                "type": "article",
                "minutes": 10,
                "programIds": []
            })
        })
        .collect();
    server
        .staff
        .answer("resource.list", Answer::data(Value::Array(many)));
    let answer = server
        .call(TOOL, json!({ "sections": ["resources"] }))
        .await
        .json();
    assert_eq!(
        answer["resources"]["resources"].as_array().unwrap().len(),
        100
    );
    assert_eq!(answer["resources"]["more_resources"], 30);
    assert_eq!(answer["resources"]["resources"][99]["title"], "Link 99");
    assert_eq!(answer["truncated"], false);

    // No links at all is an empty list, which is an answer.
    server
        .staff
        .answer("resource.list", Answer::data(json!([])));
    let answer = server
        .call(TOOL, json!({ "sections": ["resources"] }))
        .await
        .json();
    assert_eq!(answer["resources"], json!({ "resources": [] }));
}

// ---------------------------------------------------------------------------------------------
// The text of a handbook, a role and a template
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_handbooks_text_is_the_published_one_and_a_draft_is_said_to_be_one() {
    let arguments = json!({ "sections": ["handbook_text"], "handbook_id": HANDBOOK });
    let body = "Welcome.\n\nStandup on https://zoom.us/j/98765432101?pwd=HIDDENzoompwd daily.";
    let shown = "Welcome.\n\nStandup on [link removed] daily.";

    // Published and not changed since: the text that `handbook.get` sends is the one interns
    // read, and no second read is needed.
    let server = server().await;
    let mut unchanged = fixture("setup__handbook_get");
    unchanged["handbook"]["hasDraftChanges"] = json!(false);
    unchanged["handbook"]["body"] = json!(body);
    server.staff.answer("handbook.get", Answer::data(unchanged));
    let reply = server.call(TOOL, arguments.clone()).await;
    assert_eq!(
        reply.json()["handbook_text"],
        json!({
            "handbook_id": HANDBOOK,
            "title": "Intern handbook",
            "status": "Published",
            "version": 3,
            "has_draft_changes": false,
            "text_is": "published",
            "text_version": 3,
            "text": { "text": shown, "chars_in_all": body.chars().count() },
            "versions": versions()
        })
    );
    assert_eq!(server.staff.reads().len(), 1);
    assert_nothing_leaked(&reply);

    // Never published: there is only the draft, and the answer says that this is what it shows.
    let mut draft = fixture("setup__handbook_get");
    draft["handbook"]["version"] = json!(0);
    draft["handbook"]["status"] = json!("Draft");
    draft["handbook"]["body"] = json!(body);
    draft["versions"] = json!([]);
    server.staff.forget();
    server.staff.answer("handbook.get", Answer::data(draft));
    let answer = server.call(TOOL, arguments.clone()).await.json();
    assert_eq!(
        answer["handbook_text"],
        json!({
            "handbook_id": HANDBOOK,
            "title": "Intern handbook",
            "status": "Draft",
            "version": 0,
            "has_draft_changes": true,
            "text_is": "draft",
            "text": { "text": shown, "chars_in_all": body.chars().count() },
            "versions": []
        })
    );
    assert_eq!(server.staff.reads().len(), 1);

    // An empty text has no excerpt, and says that it is empty.
    let mut empty = fixture("setup__handbook_get");
    empty["handbook"]["version"] = json!(0);
    empty["handbook"]["body"] = json!("");
    server.staff.answer("handbook.get", Answer::data(empty));
    let answer = server.call(TOOL, arguments.clone()).await.json();
    assert_eq!(
        answer["handbook_text"]["text"],
        json!({ "chars_in_all": 0 })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_published_text_that_cannot_be_read_is_not_replaced_by_the_draft() {
    let arguments = json!({ "sections": ["handbook_text"], "handbook_id": HANDBOOK });

    // The read for the published version fails: the section stands, and says of its text why
    // it is not there. The editor's draft is not shown in its place.
    let server = server().await;
    server
        .staff
        .answer_when("handbook.get", json!({ "version": 3 }), down());
    let reply = server.call(TOOL, arguments.clone()).await;
    let answer = reply.json();
    let mut expected = handbook_text();
    expected["text"] = json!({ "available": false, "reason": UNAVAILABLE });
    assert_eq!(answer["handbook_text"], expected);
    assert_nothing_leaked(&reply);

    // A reply that does not carry the version's text.
    server.staff.answer_when(
        "handbook.get",
        json!({ "version": 3 }),
        Answer::fixture("setup__handbook_get"),
    );
    let reply = server.call(TOOL, arguments.clone()).await;
    assert_eq!(
        reply.json()["handbook_text"]["text"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    assert_nothing_leaked(&reply);

    // Without its version, or without knowing whether the draft was changed, which text the
    // draft is cannot be told: it is shown as neither.
    for missing in ["version", "hasDraftChanges"] {
        let other = self::server().await;
        let mut odd = fixture("setup__handbook_get");
        odd["handbook"].as_object_mut().unwrap().remove(missing);
        other.staff.answer("handbook.get", Answer::data(odd));
        let reply = other.call(TOOL, arguments.clone()).await;
        let answer = reply.json();
        assert_eq!(
            answer["handbook_text"]["text"],
            json!({ "available": false, "reason": UNREADABLE }),
            "{missing}"
        );
        assert!(
            answer["handbook_text"].get("text_is").is_none(),
            "{missing}"
        );
        assert_eq!(answer["handbook_text"]["title"], "Intern handbook");
        assert_eq!(other.staff.reads().len(), 1, "{missing}");
        assert_nothing_leaked(&reply);
    }

    // A handbook nobody has: the staff API's words, and where to find the right id.
    server.staff.answer(
        "handbook.get",
        Answer::refusal(404, "NOT_FOUND", "Handbook not found."),
    );
    let answer = server.call(TOOL, arguments).await;
    assert_eq!(
        answer.error(),
        "NOT_FOUND: Handbook not found. Check handbook_id against what sections \
         [\"handbooks\"] lists."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_was_never_published_shows_its_draft_and_says_so() {
    let server = server().await;
    let mut role = fixture("setup__program_get");
    role["status"] = json!("draft");
    role["publishedAt"] = Value::Null;
    role["published"] = Value::Null;
    role["draft"] = json!({
        "name": "SEO Intern",
        "summary": "Draft summary.",
        "description": "",
        "benefits": [],
        "faq": [],
        "coverImageId": "MED-CANARY-coverImageId",
        "gallery": [{ "mediaId": "MED-CANARY-gallery" }]
    });
    role["revisions"] = json!([]);
    server.staff.answer("program.get", Answer::data(role));
    let reply = server
        .call(
            TOOL,
            json!({ "sections": ["role_content"], "role_id": "seo-organic-growth" }),
        )
        .await;
    assert_eq!(
        reply.json()["role_content"],
        json!({
            "role_id": "software-engineer",
            "role": "SEO Intern",
            "status": "draft",
            "has_unpublished_changes": true,
            "content_is": "draft",
            "summary": "Draft summary.",
            "description": { "chars_in_all": 0 },
            "benefits": [],
            "faq": [],
            "revisions": []
        })
    );
    assert_nothing_leaked(&reply);
    assert_eq!(
        reads_made(&server),
        ["batch program.get {\"id\":\"seo-organic-growth\"}"]
    );

    // A role nobody has.
    server.staff.answer(
        "program.get",
        Answer::refusal(404, "NOT_FOUND", "This internship role no longer exists."),
    );
    let reply = server
        .call(
            TOOL,
            json!({ "sections": ["role_content"], "role_id": "no-such-role" }),
        )
        .await;
    assert_eq!(
        reply.error(),
        "NOT_FOUND: This internship role no longer exists. Check role_id against what sections \
         [\"roles\"] lists."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_template_nobody_has_fails_its_own_section_only() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({
                "sections": ["templates", "template_text"],
                "template_id": "TPL-00000000-0000-4000-8000-000000000000"
            }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["templates"], templates());
    assert_eq!(
        answer["template_text"],
        json!({
            "available": false,
            "reason": "NOT_FOUND: No message template has this template_id. Sections \
                       [\"templates\"] lists the ones there are."
        })
    );
    assert_nothing_leaked(&reply);

    // Asked for on its own, there is nothing else to answer with: the call fails.
    let reply = server
        .call(
            TOOL,
            json!({
                "sections": ["template_text"],
                "template_id": "TPL-00000000-0000-4000-8000-000000000000"
            }),
        )
        .await;
    assert_eq!(
        reply.error(),
        "NOT_FOUND: No message template has this template_id. Sections [\"templates\"] lists \
         the ones there are."
    );
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

fn tool_of(who: &Value) -> &Value {
    who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_gets_the_sections_it_may_see_and_is_told_why_not_the_others() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let view = "This needs the programs.view permission.";
    let admin = "This needs the admin role.";
    let messages = "This needs the messages.applicants or messages.interns permission.";
    let refused = |reason: &str| json!({ "available": false, "reason": reason });

    let reply = server.call(TOOL, everything()).await;
    assert_eq!(
        reply.json(),
        json!({
            "roles": refused(view),
            "batches": batches(),
            "settings": settings(),
            "role_content": refused(view),
            "handbooks": refused(admin),
            "handbook_text": refused(admin),
            "resources": resources_of_the_role(),
            "templates": refused(messages),
            "template_text": refused(messages),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    // Nothing was read on this role's behalf that is not its to see.
    assert_eq!(
        reads_made(&server),
        [
            "batch intern.public",
            "batch resource.list",
            "call program.batches"
        ]
    );

    // `whoami` says the same about the tool.
    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        *tool_of(&who),
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "roles", "reason": view },
                { "section": "role_content", "reason": view },
                { "section": "handbooks", "reason": admin },
                { "section": "handbook_text", "reason": admin },
                { "section": "templates", "reason": messages },
                { "section": "template_text", "reason": messages }
            ]
        })
    );

    // Without sections such a role gets the two it may see, and is told about the third.
    let other = self::server().await;
    other.staff.answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let answer = other.call(TOOL, json!({})).await.json();
    assert_eq!(answer["roles"], refused(view));
    let mut own = batches();
    own["note"] = json!(
        "This key is a mentor's: the applicant and intern counts of the batches cover only their \
         own interns."
    );
    assert_eq!(answer["batches"], own);
    assert_eq!(answer["settings"], settings());

    // A role that may see roles and message interns, and is no admin.
    let other = self::server().await;
    let mut who = fixture("whoami_reviewer");
    who["staff"]["roleName"] = json!("Programme coordinator");
    who["staff"]["permissions"] = json!(["programs.view", "messages.interns"]);
    who["methods"] = json!([
        "program.batches",
        "program.list",
        "program.get",
        "intern.public",
        "resource.list",
        "template.list"
    ]);
    other.staff.answer(WHOAMI, Answer::data(who));
    let answer = other.call(TOOL, everything()).await.json();
    assert_eq!(answer["roles"], roles());
    assert_eq!(answer["role_content"], role_content());
    assert_eq!(answer["templates"], templates());
    assert_eq!(answer["template_text"], template_text());
    assert_eq!(answer["handbooks"], refused(admin));
    assert_eq!(answer["handbook_text"], refused(admin));
    assert!(
        !reads_made(&other)
            .iter()
            .any(|read| read.contains("handbook")),
        "{:?}",
        reads_made(&other)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_staff_api_does_not_list_for_the_key_is_not_made() {
    let server = server().await;
    // The permission is there, but the staff API's own list of what this key may call is the
    // last word.
    let mut who = fixture("whoami_reviewer");
    who["staff"]["permissions"] = json!(["programs.view"]);
    who["methods"] = json!(["program.batches", "program.list", "intern.public"]);
    server.staff.answer(WHOAMI, Answer::data(who));
    let not_allowed = json!({
        "available": false,
        "reason": "This staff role is not allowed to read this."
    });
    let answer = server
        .call(
            TOOL,
            json!({ "sections": ["roles", "role_content", "resources"], "role_id": ROLE }),
        )
        .await
        .json();
    assert_eq!(answer["roles"], roles());
    assert_eq!(answer["role_content"], not_allowed);
    assert_eq!(answer["resources"], not_allowed);
    assert_eq!(reads_made(&server), ["call program.list"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_roles_without_the_counts_of_real_people() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    // The staff API takes the applicant and intern counts off every role for such a key, and
    // the number of acknowledgements off every version of a handbook: they are of real people.
    let mut list = fixture("setup__program_list");
    for role in list["items"].as_array_mut().unwrap() {
        role.as_object_mut().unwrap().remove("applications");
        role.as_object_mut().unwrap().remove("interns");
    }
    server.staff.answer("program.list", Answer::data(list));
    let mut handbook = fixture("setup__handbook_get_version");
    for version in handbook["versions"].as_array_mut().unwrap() {
        version.as_object_mut().unwrap().remove("acknowledgements");
    }
    server
        .staff
        .answer("handbook.get", Answer::data(handbook.clone()));
    server.staff.answer_when(
        "handbook.get",
        json!({ "version": 3 }),
        Answer::data(handbook),
    );

    let reply = server.call(TOOL, everything()).await;
    let answer = reply.json();
    assert_eq!(answer["scope"], json!({ "test_mode": true }));
    // What was left out is left out here too: a missing count is not shown as nought.
    let mut expected = roles();
    for role in expected["roles"].as_array_mut().unwrap() {
        role.as_object_mut().unwrap().remove("applicants");
        role.as_object_mut().unwrap().remove("active_interns");
    }
    assert_eq!(answer["roles"], expected);
    assert!(!reply.text.contains("\"applicants\":0,\"active_interns\""));
    for version in answer["handbook_text"]["versions"].as_array().unwrap() {
        assert!(version.get("acknowledgements").is_none(), "{version}");
    }
    assert_eq!(answer["handbook_text"]["text"], handbook_text()["text"]);
    assert_eq!(answer["batches"], batches());
    assert_eq!(answer["handbooks"], handbooks());
    assert_nothing_leaked(&reply);
    // The key decides: no argument and no param says "test mode".
    for read in reads_made(&server) {
        assert!(!read.contains("testMode"), "{read}");
    }
}

// ---------------------------------------------------------------------------------------------
// When the staff API refuses or answers something else
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_section_whose_read_failed_says_so_and_every_other_section_stands() {
    let failed = json!({ "available": false, "reason": UNAVAILABLE });

    // One read inside the batch.
    let server = server().await;
    server.staff.answer("handbook.list", down());
    let reply = server.call(TOOL, everything()).await;
    let answer = reply.json();
    assert_eq!(answer["handbooks"], failed);
    for (name, expected) in [
        ("roles", roles()),
        ("batches", batches()),
        ("settings", settings()),
        ("role_content", role_content()),
        ("handbook_text", handbook_text()),
        ("resources", resources_of_the_role()),
        ("templates", templates()),
        ("template_text", template_text()),
    ] {
        assert_eq!(answer[name], expected, "{name}");
    }
    assert_nothing_leaked(&reply);

    // One of the two reads that go out on their own.
    let server = self::server().await;
    server.staff.answer("program.list", down());
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["roles"], failed);
    assert_eq!(answer["batches"], batches());
    assert_eq!(answer["settings"], settings());
    // A failure is not remembered: the next call asks again, and is answered.
    server
        .staff
        .answer("program.list", Answer::fixture("setup__program_list"));
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["roles"], roles());

    let server = self::server().await;
    server.staff.answer("program.batches", down());
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["batches"], failed);
    assert_eq!(answer["roles"], roles());

    // The batch as a whole: every section that rests on it says so, the others stand.
    let server = self::server().await;
    server.staff.answer("/batch", down());
    let answer = server.call(TOOL, everything()).await.json();
    assert_eq!(answer["roles"], roles());
    assert_eq!(answer["batches"], batches());
    for name in [
        "settings",
        "role_content",
        "handbooks",
        "handbook_text",
        "resources",
        "templates",
        "template_text",
    ] {
        assert_eq!(answer[name], failed, "{name}");
    }

    // A refusal of one read is passed on in the staff API's words, in its place.
    let server = self::server().await;
    server.staff.answer(
        "template.list",
        Answer::refusal(403, "FORBIDDEN", "Your role cannot send messages."),
    );
    server.staff.answer(
        "handbook.list",
        Answer::refusal(403, "FORBIDDEN", "Admin access is required for handbooks."),
    );
    let answer = server.call(TOOL, everything()).await.json();
    let forbidden =
        |message: &str| json!({ "available": false, "reason": format!("FORBIDDEN: {message}") });
    assert_eq!(
        answer["templates"],
        forbidden("Your role cannot send messages.")
    );
    assert_eq!(
        answer["template_text"],
        forbidden("Your role cannot send messages.")
    );
    assert_eq!(
        answer["handbooks"],
        forbidden("Admin access is required for handbooks.")
    );
    assert_eq!(answer["settings"], settings());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn when_nothing_at_all_could_be_read_the_call_fails() {
    let server = server().await;
    for method in ["program.list", "program.batches", "/batch"] {
        server.staff.answer(method, down());
    }
    for arguments in [
        json!({}),
        everything(),
        json!({ "sections": ["settings"] }),
        json!({ "sections": ["roles"] }),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), UNAVAILABLE, "{arguments}");
    }

    // A section the role may not see was answered: with it the call is an answer, and says of
    // each of the others what happened to it.
    let server = self::server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    server.staff.answer("/batch", down());
    let answer = server
        .call(TOOL, json!({ "sections": ["roles", "settings"] }))
        .await
        .json();
    assert_eq!(
        answer["roles"],
        json!({ "available": false, "reason": "This needs the programs.view permission." })
    );
    assert_eq!(
        answer["settings"],
        json!({ "available": false, "reason": UNAVAILABLE })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_fails_its_section_and_is_never_shown_as_empty() {
    let missing = json!({ "available": false, "reason": UNREADABLE });
    let cases: Vec<(&str, Vec<Value>, Vec<&str>)> = vec![
        (
            "program.list",
            vec![
                json!({}),
                json!({ "items": "none" }),
                json!([]),
                json!(null),
            ],
            vec!["roles"],
        ),
        (
            "program.batches",
            vec![json!({}), json!({ "current": "Batch 2" }), json!([])],
            vec!["batches"],
        ),
        (
            "intern.public",
            vec![json!({}), json!({ "settings": "open" }), json!(null)],
            vec!["settings"],
        ),
        (
            "program.get",
            // Whether there is a published copy was not told: the draft is not shown for it.
            vec![
                json!({ "id": ROLE, "draft": { "name": "CANARY-draft-name" } }),
                json!({ "id": ROLE, "published": null }),
                json!([]),
            ],
            vec!["role_content"],
        ),
        (
            "handbook.list",
            vec![json!({}), json!({ "published": 2 }), json!([])],
            vec!["handbooks"],
        ),
        (
            "resource.list",
            vec![
                json!({}),
                json!({ "items": [] }),
                json!(null),
                json!("none"),
            ],
            vec!["resources"],
        ),
        (
            "template.list",
            vec![json!({}), json!(null), json!(7)],
            vec!["templates", "template_text"],
        ),
    ];
    for (method, replies, sections) in cases {
        for data in replies {
            // A server of its own each time: two of the reads are cached.
            let server = server().await;
            server.staff.answer(method, Answer::data(data.clone()));
            let reply = server.call(TOOL, everything()).await;
            let answer = reply.json();
            for section in &sections {
                assert_eq!(answer[*section], missing, "{method} {data}: {section}");
            }
            // Every other section is there as always.
            let others = answer
                .as_object()
                .unwrap()
                .iter()
                .filter(|(_, part)| part.get("available") == Some(&json!(false)))
                .count();
            assert_eq!(others, sections.len(), "{method} {data}: {answer}");
            assert_nothing_leaked(&reply);
        }
    }

    // The handbook's own reply is not about a handbook: the section says so as a whole.
    let server = self::server().await;
    server.staff.answer("handbook.get", Answer::data(json!([])));
    let answer = server.call(TOOL, everything()).await.json();
    assert_eq!(answer["handbook_text"], missing);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("setup__program_list");
    list["items"][0]["fee"] = json!("free");
    list["items"][0]["stipend"] = json!(5000.5);
    list["items"][0]["enabled"] = json!("yes");
    list["items"][0]["window"] = json!("open");
    list["items"][0]["terms"] = json!(["3 months"]);
    list["items"][0]["applications"] = json!(-4);
    list["items"][1]["window"]["extension"] = json!("3 days");
    list["items"][1]["terms"]["schedules"] = json!("part_time");
    list["items"][2] = json!("not a role");
    list["items"][3] = json!(7);
    server.staff.answer("program.list", Answer::data(list));
    let mut public = fixture("setup__intern_public");
    public["settings"]["programEnabled"] = json!("yes");
    public["settings"]["applicationDeadline"] = json!(20270131);
    public["settings"]["deadlineExtension"] = json!([5, "days"]);
    server.staff.answer("intern.public", Answer::data(public));
    let mut handbooks_list = fixture("setup__handbook_list");
    handbooks_list["items"][0]["audience"] = json!("everyone");
    handbooks_list["items"][0]["version"] = json!("three");
    handbooks_list["items"][1]["audience"]["batches"] = json!("Batch 1");
    handbooks_list["items"][2] = json!(null);
    handbooks_list["published"] = json!("two");
    server
        .staff
        .answer("handbook.list", Answer::data(handbooks_list));

    let reply = server
        .call(
            TOOL,
            json!({ "sections": ["roles", "settings", "handbooks"] }),
        )
        .await;
    let answer = reply.json();
    let listed = answer["roles"]["roles"].as_array().unwrap();
    assert_eq!(listed.len(), 2, "what is not a role is not a role");
    assert_eq!(
        listed[0],
        json!({
            "role_id": "software-engineer",
            "role": "Software Engineer Intern",
            "status": "published",
            "pay_type": "stipend",
            "active_interns": 12,
            "has_unpublished_changes": true,
            "published_at": "2026-11-02T09:15:00.000Z"
        }),
        "no fee, no switch, no count and no window are left out, not written as nought or off"
    );
    assert!(listed[1]["window"].get("extension").is_none());
    assert_eq!(listed[1]["window"]["phase"], "upcoming");
    // Which schedules it takes was not told: that is neither a list nor "any".
    assert!(listed[1].get("schedules").is_none());
    assert!(listed[1].get("any_schedule").is_none());

    assert_eq!(
        answer["settings"],
        json!({
            "programme_name": "Example Internship Program (helpline [phone removed])",
            "compensation": "both",
            "default_duration": "2 months",
            "results_shared_at": "2026-12-01T12:00:00.000Z"
        }),
        "a deadline that cannot be read is not \"no deadline\""
    );

    let books = answer["handbooks"]["handbooks"].as_array().unwrap();
    assert_eq!(books.len(), 2);
    // Who it is for was not told: it is not said to be for everyone.
    assert!(books[0].get("for_everyone").is_none());
    assert!(books[0].get("version").is_none());
    assert_eq!(books[0]["title"], "Intern handbook");
    // One side of the audience was not told: the other two are said, and not "everyone".
    assert!(books[1].get("only_batches").is_none());
    assert_eq!(books[1]["only_schedules"], json!(["part_time"]));
    assert!(books[1].get("for_everyone").is_none());
    assert!(answer["handbooks"].get("published_count").is_none());
    assert_nothing_leaked(&reply);

    // A programme without a deadline of its own says so in so many words.
    let other = self::server().await;
    let mut public = fixture("setup__intern_public");
    public["settings"]["applicationDeadline"] = Value::Null;
    public["settings"]["deadlineExtension"] = Value::Null;
    other.staff.answer("intern.public", Answer::data(public));
    let answer = other
        .call(TOOL, json!({ "sections": ["settings"] }))
        .await
        .json();
    assert_eq!(answer["settings"]["no_application_deadline"], true);
    assert!(answer["settings"].get("application_deadline_at").is_none());
    assert!(answer["settings"].get("deadline_extension").is_none());
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_text_is_shown_as_an_excerpt_that_says_how_long_all_of_it_is() {
    let server = server().await;
    // A handbook as long as the portal allows: 100,000 characters.
    let line = "Every intern keeps a daily update, and says in it what they finished. ";
    let body: String = line
        .repeat(100_000 / line.len() + 1)
        .chars()
        .take(100_000)
        .collect();
    let mut handbook = fixture("setup__handbook_get");
    handbook["handbook"]["hasDraftChanges"] = json!(false);
    handbook["handbook"]["body"] = json!(body);
    server.staff.answer("handbook.get", Answer::data(handbook));
    let reply = server
        .call(
            TOOL,
            json!({ "sections": ["handbook_text"], "handbook_id": HANDBOOK }),
        )
        .await;
    let answer = reply.json();
    let text = &answer["handbook_text"]["text"];
    assert_eq!(text["chars_in_all"], body.trim().chars().count());
    assert_eq!(text["cut"], true);
    let shown = text["text"].as_str().unwrap();
    assert!(
        shown.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{}",
        shown.chars().rev().take(20).collect::<String>()
    );
    assert!(shown.starts_with("Every intern keeps a daily update"));
    assert!((3_990..=4_010).contains(&shown.chars().count()));
    // An excerpt is no reason to call the answer shortened: it fits as it is.
    assert_eq!(answer["truncated"], false);
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES,
        "{} bytes",
        reply.text.len()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_answer_with_long_texts_everywhere_is_shortened_to_fit_and_says_so() {
    let server = server().await;
    // Every text as long as the portal lets it be, in a script of three bytes a character.
    let long = |chars: usize| -> String {
        "विवरण ".repeat(chars / 6 + 1).chars().take(chars).collect()
    };
    let mut role = fixture("setup__program_get");
    role["published"]["description"] = json!(long(20_000));
    role["published"]["summary"] = json!(long(280));
    for list in ["benefits", "paidBenefits", "workAreas", "skills"] {
        role["published"][list] = json!(vec![long(160); 20]);
    }
    role["published"]["faq"] = Value::Array(
        (0..30)
            .map(|_| json!({ "question": long(200), "answer": long(2_000) }))
            .collect(),
    );
    role["published"]["screening"]["focus"] = json!(long(1_000));
    server.staff.answer("program.get", Answer::data(role));
    let mut handbook = fixture("setup__handbook_get_version");
    handbook["shownVersion"]["body"] = json!(long(100_000));
    server.staff.answer_when(
        "handbook.get",
        json!({ "version": 3 }),
        Answer::data(handbook),
    );
    let mut templates_list = fixture("setup__template_list");
    templates_list[0]["body"] = json!(long(5_000));
    server
        .staff
        .answer("template.list", Answer::data(templates_list));

    let reply = server.call(TOOL, everything()).await;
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
    // Nothing was dropped to make room: every section is there, with every row it had.
    assert_eq!(answer["roles"], roles());
    assert_eq!(answer["batches"], batches());
    assert_eq!(answer["role_content"]["faq"].as_array().unwrap().len(), 30);
    assert_eq!(
        answer["role_content"]["benefits"].as_array().unwrap().len(),
        20
    );
    assert_eq!(
        answer["handbook_text"]["text"]["chars_in_all"],
        long(100_000).trim().chars().count()
    );
    for text in [
        &answer["role_content"]["description"]["text"],
        &answer["handbook_text"]["text"]["text"],
        &answer["template_text"]["text"]["text"],
    ] {
        let text = text.as_str().unwrap();
        assert!(
            text.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
            "{}",
            text.chars().rev().take(20).collect::<String>()
        );
    }
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));

    // One text section at a time is not shortened beyond its excerpt.
    let reply = server
        .call(
            TOOL,
            json!({ "sections": ["handbook_text"], "handbook_id": HANDBOOK }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["truncated"], false);
    assert!(
        answer["handbook_text"]["text"]["text"]
            .as_str()
            .unwrap()
            .chars()
            .count()
            >= 4_000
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

    assert_eq!(tool["title"], "Roles, application windows and setup");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Internship roles page, plus "));
    assert!(description.len() <= 1_024, "{}", description.len());
    for said in [
        "Returns the sections asked for",
        "Without sections: roles",
        "its application window",
        "which one new applications go to",
        "Only when listed: role_content",
        "needs role_id",
        "an excerpt of one handbook, needs handbook_id",
        "an excerpt of one template, needs template_id",
        "which roles are open and until when",
        "A section this role may not see says so",
        "It never returns pictures",
        "programs.view",
        "handbooks the admin role",
        "templates a messages permission",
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
    assert_eq!(names, ["handbook_id", "role_id", "sections", "template_id"]);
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
        without_description("sections"),
        json!({
            "type": "array",
            "items": {
                "type": "string",
                "enum": [
                    "roles", "batches", "settings", "role_content", "handbooks",
                    "handbook_text", "resources", "templates", "template_text"
                ]
            }
        })
    );
    for text in ["role_id", "handbook_id", "template_id"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // What each section holds is said where the sections are chosen.
    let sections = properties["sections"]["description"].as_str().unwrap();
    for said in [
        "Left out or empty: roles, batches and settings",
        "fee_inr and stipend_inr_per_month in rupees",
        "not with a Test-mode key",
        "inherit = follows the programme's deadline",
        "Only when listed here: role_content",
        "handbooks (admins",
        "needs a messages permission",
        "An excerpt is the first 4,000 characters",
    ] {
        assert!(sections.contains(said), "{said}: {sections}");
    }
    assert!(
        properties["handbook_id"]["description"]
            .as_str()
            .unwrap()
            .contains("starts with \"HBK-\"")
    );
    assert!(
        properties["template_id"]["description"]
            .as_str()
            .unwrap()
            .contains("starts with \"TPL-\"")
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let names = [
        "setup__program_list",
        "setup__intern_public",
        "setup__program_get",
        "setup__handbook_list",
        "setup__handbook_get",
        "setup__handbook_get_version",
        "setup__resource_list",
        "setup__template_list",
    ];
    for name in names {
        let text = fixture(name).to_string();
        for hidden in ["CANARY", "98765"] {
            assert!(
                text.contains(hidden),
                "{hidden} is not in {name}, so its absence from an answer proves nothing"
            );
        }
    }
    // A meeting link and an invite are in a text that each of these shows.
    for name in [
        "setup__program_list",
        "setup__program_get",
        "setup__handbook_list",
        "setup__handbook_get_version",
        "setup__resource_list",
        "setup__template_list",
    ] {
        let text = fixture(name).to_string();
        assert!(text.contains("HIDDEN"), "{name}");
        assert!(text.contains("zoom.us/"), "{name}");
        assert!(text.contains("join.slack.com/t/"), "{name}");
    }
    // What a role's reads hold of pictures is in the fixtures, to be left alone: the ids of
    // cover and gallery pictures, and the signed paths that `program.get` sends.
    let role = fixture("setup__program_get").to_string();
    for field in [
        "coverImageId",
        "ogImageId",
        "mediaId",
        "gallery",
        "\"media\"",
        "variants",
        "sig=",
        "MED-",
        "CANARY-draft-description",
        "91000001",
    ] {
        assert!(role.contains(field), "{field}");
    }
    let list = fixture("setup__program_list").to_string();
    for field in ["coverImageId", "windowConfig", "updatedBy", "draftName"] {
        assert!(list.contains(field), "{field}");
    }
    // The editor's draft of a published handbook, and the texts of the templates nobody asked
    // for, are canaries: they are never what an answer shows.
    assert!(
        fixture("setup__handbook_get")["handbook"]["body"]
            .as_str()
            .unwrap()
            .starts_with("CANARY-draft-body")
    );
    assert!(
        fixture("setup__handbook_list")
            .get("projectHandoverTemplate")
            .is_some()
    );
    let templates = fixture("setup__template_list");
    for index in [1, 2] {
        assert!(
            templates[index]["body"]
                .as_str()
                .unwrap()
                .starts_with("CANARY-template-body")
        );
    }
    // The careers page's own lists and the published roles in `intern.public` are not setup.
    let public = fixture("setup__intern_public").to_string();
    for field in [
        "organization",
        "opportunities",
        "CANARY-public-program-name",
    ] {
        assert!(public.contains(field), "{field}");
    }
}
