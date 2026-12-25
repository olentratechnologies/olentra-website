//! `get_dashboard_overview`.
//!
//! The stand-in answers each read from a hand-written fixture. They describe one day, Christmas
//! Day 2026 at noon in India (what `whoami` says "now" is), and one batch, so that every rule of
//! the dashboard has something on each side of its line.
//!
//! The tool keeps a shaped overview for 30 seconds. A test that changes what the staff API
//! answers therefore starts a server of its own.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "get_dashboard_overview";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";
const NEEDS_ADMIN: &str = "This needs the admin role.";

/// The answers of the fixtures, by the read and the params that tell one read from another.
fn answers_from_fixtures(server: &TestServer) {
    let staff = &server.staff;
    staff.answer("program.batches", Answer::fixture("program_batches"));
    staff.answer(
        "insights.staff",
        Answer::fixture("overview__insights_staff"),
    );
    for (params, name) in [
        (json!({ "status": "Applied" }), "applied"),
        (json!({ "status": "Under Review" }), "under_review"),
        (json!({ "status": "Shortlisted" }), "shortlisted"),
        (
            json!({ "status": "Selected", "withoutOffer": true }),
            "selected",
        ),
        (json!({ "aiReviewStatus": "pending" }), "ai_pending"),
    ] {
        let name = format!("overview__application_list_{name}");
        staff.answer_when("application.list", params, Answer::fixture(&name));
    }
    staff.answer("intern.list", Answer::fixture("overview__intern_list"));
    staff.answer(
        "certificate.list",
        Answer::fixture("overview__certificate_list"),
    );
    for (status, name) in [
        ("Todo", "todo"),
        ("In progress", "in_progress"),
        ("Changes requested", "changes_requested"),
    ] {
        let name = format!("overview__task_list_{name}");
        staff.answer_when(
            "task.list",
            json!({ "status": status }),
            Answer::fixture(&name),
        );
    }
    staff.answer(
        "submission.list",
        Answer::fixture("overview__submission_list"),
    );
    staff.answer(
        "offer.extendable",
        Answer::sliced(fixture("overview__offer_extendable"), 0, 100, 5),
    );
    staff.answer(
        "onboarding.reviewQueue",
        Answer::sliced(fixture("overview__onboarding_review_queue"), 0, 100, 3),
    );
    staff.answer("program.list", Answer::fixture("overview__program_list"));
}

/// A server whose stand-in answers every read of the overview from its fixture.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    answers_from_fixtures(&server);
    server
}

/// A server like [`server`], after `change` has changed what the stand-in answers.
async fn server_where(change: impl FnOnce(&TestServer)) -> TestServer {
    let server = server().await;
    change(&server);
    server
}

/// The answer to one call on a server of its own.
async fn overview_where(change: impl FnOnce(&TestServer), arguments: Value) -> Value {
    server_where(change)
        .await
        .call(TOOL, arguments)
        .await
        .json()
}

/// A server whose stand-in knows the batches and answers every read with "there is none".
async fn empty_server() -> TestServer {
    let server = TestServer::start().await;
    let staff = &server.staff;
    staff.answer("program.batches", Answer::fixture("program_batches"));
    staff.answer(
        "insights.staff",
        Answer::data(json!({
            "statusCounts": {}, "byProgram": {}, "totalApplications": 0, "months": [], "skills": []
        })),
    );
    let none = json!({ "items": [], "total": 0, "page": 1, "pageSize": 100 });
    let none_counted = json!({ "items": [], "total": 0, "counts": { "statuses": {} } });
    staff.answer("application.list", Answer::data(none.clone()));
    staff.answer("task.list", Answer::data(none.clone()));
    staff.answer("submission.list", Answer::data(none));
    staff.answer("intern.list", Answer::data(none_counted.clone()));
    staff.answer("certificate.list", Answer::data(none_counted));
    staff.answer(
        "offer.extendable",
        Answer::sliced(json!({ "count": 0, "items": [] }), 0, 100, 0),
    );
    staff.answer(
        "onboarding.reviewQueue",
        Answer::sliced(
            json!({ "count": 0, "ready": 0, "checklist": [], "items": [] }),
            0,
            100,
            0,
        ),
    );
    staff.answer(
        "program.list",
        Answer::data(json!({ "items": [], "max": 50 })),
    );
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field the
/// overview does not show (and in every row a rule leaves out), the Zoom links, the Slack
/// invites and the phone numbers in the names and titles it does show, and how an answer would
/// spell a few of the fields, were they ever shown.
const NEVER_IN_AN_ANSWER: [&str; 18] = [
    "CANARY",
    "HIDDEN",
    "zoom",
    "slack",
    "98765",
    "91234",
    "9123456",
    "203.0.113",
    "INT-",
    "ACC-",
    "PRJ-",
    "TASK-",
    "SUB-",
    "CERT-",
    "linkedin",
    "github",
    "video.example.com",
    "files.example.com",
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

/// An answer without the sentences that say what each number counts and where its whole list
/// is. They are the same in every answer and are pinned once, in a test of their own.
fn bare(mut answer: Value) -> Value {
    fn strip(value: &mut Value) {
        match value {
            Value::Object(fields) => {
                fields.remove("counts");
                fields.remove("listed_by");
                fields.values_mut().for_each(strip);
            }
            Value::Array(items) => items.iter_mut().for_each(strip),
            _ => {}
        }
    }
    strip(&mut answer);
    answer
}

fn unavailable(reason: &str) -> Value {
    json!({ "available": false, "reason": reason })
}

/// The requests the stand-in got, as "GET <path>", "POST <method>" for one read, and
/// "POST batch of <n>" for a batch.
fn routes(server: &TestServer) -> Vec<String> {
    server
        .staff
        .seen()
        .iter()
        .map(|request| match request.path.as_str() {
            "/staff/v1/batch" => format!("POST batch of {}", request.calls().len()),
            "/staff/v1/call" => format!("POST {}", request.calls()[0]["method"].as_str().unwrap()),
            path => format!("{} {path}", request.verb),
        })
        .collect()
}

/// The methods of the reads the stand-in got, in the order they were sent.
fn methods(server: &TestServer) -> Vec<String> {
    server
        .staff
        .reads()
        .iter()
        .map(|read| read["method"].as_str().unwrap().to_owned())
        .collect()
}

/// The reads of a whole overview, in the order they are sent: `people` is what narrows every
/// read about people (the batch, the schedule), `every_intern` whether the interns of every
/// status are read, and `hand_ins` how many hand-ins a page holds.
fn all_reads(people: Value, every_intern: bool, hand_ins: u64) -> Vec<Value> {
    let with = |mut params: Value| {
        for (name, value) in people.as_object().unwrap() {
            params[name] = value.clone();
        }
        params
    };
    let optional = |method: &str, params: Value| {
        if params.as_object().unwrap().is_empty() {
            json!({ "method": method })
        } else {
            json!({ "method": method, "params": params })
        }
    };
    let mut interns =
        json!({ "page": 1, "pageSize": 100, "sortField": "status", "sortDirection": "asc" });
    if !every_intern {
        interns["status"] = json!("Active");
    }
    let tasks = |status: &str| {
        json!({ "method": "task.list", "params": {
            "page": 1, "pageSize": 100, "status": status, "sortField": "dueOn", "sortDirection": "asc"
        } })
    };
    let waiting = |status: &str| {
        json!({ "method": "application.list", "params": with(json!({
            "page": 1, "pageSize": 25, "status": status, "sortField": "appliedOn", "sortDirection": "asc"
        })) })
    };
    let sliced = |method: &str| {
        let mut read = optional(method, with(json!({})));
        read["slice"] = json!({ "offset": 0, "limit": 100 });
        read
    };
    vec![
        optional("insights.staff", with(json!({}))),
        json!({ "method": "application.list", "params": with(json!({
            "page": 1, "pageSize": 1, "aiReviewStatus": "pending"
        })) }),
        json!({ "method": "application.list", "params": with(json!({
            "page": 1, "pageSize": 5, "status": "Selected", "withoutOffer": true,
            "sortField": "appliedOn", "sortDirection": "asc"
        })) }),
        sliced("offer.extendable"),
        sliced("onboarding.reviewQueue"),
        json!({ "method": "program.list" }),
        json!({ "method": "certificate.list", "params": with(json!({
            "page": 1, "pageSize": 100, "sortField": "issuedOn", "sortDirection": "desc"
        })) }),
        json!({ "method": "intern.list", "params": with(interns) }),
        json!({ "method": "submission.list", "params": {
            "page": 1, "pageSize": hand_ins, "status": "Submitted",
            "sortField": "submittedOn", "sortDirection": "asc"
        } }),
        tasks("Todo"),
        tasks("In progress"),
        tasks("Changes requested"),
        waiting("Applied"),
        waiting("Under Review"),
        json!({ "method": "application.list", "params": with(json!({
            "page": 1, "pageSize": 100, "status": "Shortlisted"
        })) }),
    ]
}

fn default_scope() -> Value {
    json!({
        "batch": "Batch 2",
        "batch_was_default": true,
        "batch_basis": "application batch",
        "schedule": "all",
        "test_mode": false
    })
}

// ---------------------------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_gives_the_overview_of_the_current_batch_from_one_batch_of_reads() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();

    assert_eq!(
        bare(answer.clone()),
        json!({
            "counted_at": "2026-12-25T06:30:00.000Z",
            "today_on": "2026-12-25",
            "batches": batches(),
            "cards": cards(),
            "needs_attention": needs_attention(),
            "coming_up": coming_up(),
            "pipeline": pipeline(),
            "scope": default_scope(),
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    // Everything of a busy day at once, with the usual names, is well under what an answer
    // aims for.
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES * 2 / 3,
        "{} bytes",
        reply.text.len()
    );

    // Who the key is, which batch is current, and then every read in one batch.
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST program.batches",
            "POST batch of 15"
        ]
    );
    let mut reads = vec![json!({ "method": "program.batches" })];
    reads.extend(all_reads(json!({ "batch": "Batch 2" }), true, 100));
    assert_eq!(server.staff.reads(), reads);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let older = server().await.call(TOOL, json!({})).await;
    let newer = server().await.call_modern(TOOL, json!({})).await;
    assert_eq!(older.text, newer.text);
    assert_eq!(older.json()["cards"]["applications"]["total"], 31);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_number_says_what_it_counts_and_where_its_whole_list_is() {
    let answer = server().await.call(TOOL, json!({})).await.json();
    // What it counts: on every card, on the pipeline, on every part of the to-do list and on
    // every kind of event.
    let mut said = 0;
    for (section, parts) in [
        (
            "cards",
            vec!["applications", "active_interns", "certificates"],
        ),
        (
            "needs_attention",
            vec![
                "applications_to_review",
                "ai_reviews_in_progress",
                "interviews_today",
                "selected_without_offer",
                "offers_expiring",
                "onboarding_to_approve",
                "hand_ins_to_review",
                "overdue_work",
                "interns_finishing",
                "roles_closing",
            ],
        ),
    ] {
        for part in parts {
            let found = &answer[section][part];
            let counts = found["counts"].as_str().unwrap_or_default();
            assert!(
                counts.len() > 30 && counts.ends_with('.'),
                "{section}.{part}: {found}"
            );
            said += 1;
            if section == "needs_attention" {
                // And which tool lists all of them.
                let listed_by = found["listed_by"].as_str().unwrap_or_default();
                assert!(
                    [
                        "search_applications",
                        "list_interns",
                        "list_offers",
                        "list_followups",
                        "list_tasks_and_handins",
                        "get_roles_and_setup"
                    ]
                    .iter()
                    .any(|tool| listed_by.starts_with(tool)),
                    "{part}: {listed_by}"
                );
                // For which batch: every part but the roles, which are the same for all.
                let batch = found.get("batch");
                if part == "roles_closing" {
                    assert!(batch.is_none(), "{found}");
                } else {
                    assert_eq!(batch, Some(&json!("Batch 2")), "{part}");
                }
            } else {
                assert_eq!(found["batch"], "Batch 2", "{part}");
            }
        }
    }
    assert_eq!(said, 13);
    assert!(
        answer["pipeline"]["counts"]
            .as_str()
            .unwrap()
            .contains("percent_of_total is out of total")
    );
    assert_eq!(answer["pipeline"]["batch"], "Batch 2");
    assert_eq!(answer["coming_up"]["batch"], "Batch 2");
    for kind in [
        "interviews",
        "offers_expiring",
        "internships_starting",
        "internships_ending",
        "work_due",
        "applications_closing",
    ] {
        let counts = answer["coming_up"]["kinds"][kind]["counts"]
            .as_str()
            .unwrap_or_default();
        assert!(counts.len() > 20 && counts.ends_with('.'), "{kind}");
    }

    // The differences from the dashboard are said where they apply.
    let attention = &answer["needs_attention"];
    assert_eq!(
        attention["selected_without_offer"]["counts"],
        "Applications with status Selected that have no accepted offer and no unanswered one, not \
         even one past its deadline (list_followups has those): the rule of the Applications page. The dashboard subtracts sent offers from Selected instead, which \
         also counts people who have already accepted."
    );
    assert_eq!(
        attention["onboarding_to_approve"]["counts"],
        "People waiting in the onboarding approval queue of the Offers page; ready_to_approve of \
         them can be approved now. This is not the dashboard's count of submitted forms, which \
         cannot be worked out from the queue."
    );
    assert_eq!(
        attention["interviews_today"]["counts"],
        "Interviews today (India time) that did not start more than an hour ago, read off the \
         timeline of applications with status Shortlisted. The earliest comes first."
    );
    assert_eq!(
        attention["interviews_today"]["source"],
        "from the application timeline"
    );
    assert_eq!(
        answer["coming_up"]["kinds"]["interviews"]["source"],
        "from the application timeline"
    );
    assert_eq!(
        attention["applications_to_review"]["listed_by"],
        "search_applications with status \"Applied\" or \"Under Review\", sort_by \"applied_on\" \
         and sort_dir \"asc\""
    );
    assert_eq!(
        attention["selected_without_offer"]["listed_by"],
        "search_applications with status \"Selected\" and without_offer true"
    );
    assert_eq!(
        attention["overdue_work"]["listed_by"],
        "list_tasks_and_handins"
    );
    assert_eq!(
        attention["hand_ins_to_review"]["listed_by"],
        "list_tasks_and_handins"
    );
    assert_eq!(
        attention["offers_expiring"]["listed_by"],
        "list_offers and list_followups"
    );
    assert_eq!(
        attention["onboarding_to_approve"]["listed_by"],
        "list_followups"
    );
    assert_eq!(
        attention["interns_finishing"]["listed_by"],
        "list_interns with status \"Active\""
    );
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_and_a_schedule_go_to_every_read_about_people() {
    let server = server().await;
    let answer = server
        .call(
            TOOL,
            json!({ "batch": " Batch 1 ", "schedule": "part_time" }),
        )
        .await
        .json();

    // With a batch named, nobody had to ask which one is current. Tasks and hand-ins have no
    // such filters: for them every intern of the batch and schedule is read, of every status.
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami", "POST batch of 15"]
    );
    assert_eq!(
        server.staff.reads(),
        all_reads(
            json!({ "batch": "Batch 1", "schedule": "part_time" }),
            true,
            100
        )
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
    // The batches are listed only beside the batch nobody chose.
    assert!(answer.get("batches").is_none(), "{answer}");
    for part in ["applications", "active_interns", "certificates"] {
        assert_eq!(answer["cards"][part]["batch"], "Batch 1", "{part}");
    }
    assert_eq!(
        answer["needs_attention"]["overdue_work"]["batch"],
        "Batch 1"
    );
    assert_eq!(answer["coming_up"]["batch"], "Batch 1");
    assert_eq!(answer["pipeline"]["batch"], "Batch 1");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_batch_is_read_without_a_batch_and_work_is_counted_for_everyone() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "batch": "ALL" })).await;
    let answer = reply.json();

    // No batch anywhere. Only the Active interns are read, and of the hand-ins only the first
    // five: nobody's work has to be told apart, so the staff API's own total is the number.
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami", "POST batch of 15"]
    );
    assert_eq!(server.staff.reads(), all_reads(json!({}), false, 5));
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "all",
            "batch_was_default": false,
            "batch_basis": "application batch",
            "schedule": "all",
            "test_mode": false
        })
    );
    assert!(answer.get("batches").is_none(), "{answer}");

    let attention = &answer["needs_attention"];
    // The task of someone who is in none of the batch's fixtures now counts too.
    let overdue = &attention["overdue_work"];
    assert_eq!(overdue["count"], 4);
    assert_eq!(
        (
            overdue["tasks"].clone(),
            overdue["project_submissions"].clone()
        ),
        (json!(3), json!(1))
    );
    assert_eq!(overdue["batch"], "all");
    let late: Vec<&str> = overdue["people"]
        .as_array()
        .unwrap()
        .iter()
        .map(|person| person["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        late,
        [
            "Asha Verma",
            "Zoya Khan",
            "Neel Shah (WhatsApp [phone removed])",
            "Uma Outsider"
        ]
    );
    assert_eq!(attention["hand_ins_to_review"]["count"], 3);
    assert_eq!(
        attention["hand_ins_to_review"]["people"][1],
        json!({
            "application_id": "OL-ffffffff-0000-4000-8000-00000000000f",
            "name": "Uma Outsider",
            "email": "uma.outsider@example.com",
            "submitted_at": "2026-12-22T08:00:00.000Z",
            "task": "Draft the newsletter"
        })
    );
    // The interns are the same five, read another way.
    assert_eq!(
        bare(answer["cards"]["active_interns"].clone()),
        json!({
            "batch": "all", "count": 3, "in_total": 5, "finishing_in_7_days": 2
        })
    );
    assert_eq!(attention["interns_finishing"]["count"], 2);
    // Over every batch, the batch of someone who starts or finishes is worth saying.
    let starting = &answer["coming_up"]["days"][1]["internships_starting"];
    assert_eq!(
        *starting,
        json!({ "count": 1, "first": [{
            "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
            "name": "Zoya Khan",
            "batch": "Batch 2 (standup [link removed])"
        }] })
    );
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_schedule_over_every_batch_tells_work_apart_by_the_rows_themselves() {
    let server = server().await;
    let answer = server
        .call(TOOL, json!({ "batch": "all", "schedule": "full_time" }))
        .await
        .json();
    // The hand-ins are read row by row now, 100 to a page; the interns of other statuses are
    // still not needed.
    assert_eq!(
        server.staff.reads(),
        all_reads(json!({ "schedule": "full_time" }), false, 100)
    );
    assert_eq!(answer["scope"]["schedule"], "full_time");
    let attention = &answer["needs_attention"];
    // Asha and Zoya are full-time; Neel and Uma are not.
    assert_eq!(attention["overdue_work"]["count"], 2);
    assert_eq!(attention["overdue_work"]["project_submissions"], 1);
    assert_eq!(attention["hand_ins_to_review"]["count"], 1);
    assert_eq!(
        attention["hand_ins_to_review"]["people"][0]["name"],
        "Asha Verma"
    );
    assert_eq!(
        answer["coming_up"]["kinds"]["work_due"]["events"], 3,
        "the three rows due this week are Asha's and Zoya's"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_sections_asked_for_are_read_and_answered() {
    for (sections, reads, absent) in [
        (
            json!(["pipeline"]),
            vec!["insights.staff"],
            vec!["cards", "needs_attention", "coming_up"],
        ),
        (
            json!(["cards"]),
            vec!["insights.staff", "certificate.list", "intern.list"],
            vec!["needs_attention", "coming_up", "pipeline"],
        ),
        (
            json!(["coming_up", "coming_up"]),
            vec![
                "offer.extendable",
                "program.list",
                "intern.list",
                "task.list",
                "task.list",
                "task.list",
                "application.list",
            ],
            vec!["cards", "needs_attention", "pipeline"],
        ),
        (
            json!(["pipeline", "needs_attention"]),
            vec![
                "insights.staff",
                "application.list",
                "application.list",
                "offer.extendable",
                "onboarding.reviewQueue",
                "program.list",
                "intern.list",
                "submission.list",
                "task.list",
                "task.list",
                "task.list",
                "application.list",
                "application.list",
                "application.list",
            ],
            vec!["cards", "coming_up"],
        ),
    ] {
        let server = server().await;
        let answer = server
            .call(
                TOOL,
                json!({ "sections": sections.clone(), "batch": "Batch 2" }),
            )
            .await
            .json();
        assert_eq!(methods(&server), reads, "{sections}");
        for section in sections.as_array().unwrap() {
            let section = section.as_str().unwrap();
            assert!(answer[section].is_object(), "{section}: {answer}");
        }
        for section in absent {
            assert!(
                answer.get(section).is_none(),
                "{section} was not asked for: {answer}"
            );
        }
    }

    // The cards alone need only the Active interns: nobody's work has to be told apart.
    let server = self::server().await;
    server
        .call(TOOL, json!({ "sections": ["cards"], "batch": "Batch 2" }))
        .await
        .json();
    assert_eq!(
        server.staff.params_of("intern.list"),
        json!({
            "page": 1, "pageSize": 100, "batch": "Batch 2", "status": "Active",
            "sortField": "status", "sortDirection": "asc"
        })
    );
    // An empty list of sections is all four, like no list.
    let everything = self::server()
        .await
        .call(TOOL, json!({ "sections": [] }))
        .await
        .json();
    for section in ["cards", "needs_attention", "coming_up", "pipeline"] {
        assert!(everything[section].is_object(), "{section}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    for (arguments, expected) in [
        (
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        (
            json!({ "batch": "Batch\t2" }),
            "INVALID_REQUEST: batch must be plain text on one line, without tabs, line breaks or \
             other control characters.",
        ),
    ] {
        assert_eq!(server.call(TOOL, arguments).await.error(), expected);
    }
    // What does not fit the schema is refused by the same code, in the SDK's words.
    for arguments in [
        json!({ "schedule": "evenings" }),
        json!({ "schedule": "Full_time" }),
        json!({ "sections": ["everything"] }),
        json!({ "sections": ["Cards"] }),
        json!({ "sections": "cards" }),
        json!({ "batch": 2 }),
        json!({ "days_ahead": 14 }),
        json!({ "test_mode": true }),
        json!({ "page": 2 }),
    ] {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert!(
            reply
                .error()
                .starts_with("INVALID_REQUEST: The arguments do not fit this tool: "),
            "{arguments}: {}",
            reply.text
        );
    }
    assert!(server.staff.seen().is_empty(), "{:?}", routes(&server));

    // A batch of spaces is no batch: the current one is used.
    let answer = server.call(TOOL, json!({ "batch": "   " })).await.json();
    assert_eq!(answer["scope"], default_scope());
}

// ---------------------------------------------------------------------------------------------
// The batch rule
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_the_current_batch_lists_the_other_batches() {
    let server = empty_server().await;
    // A role closing soon is not something of this batch: the roles are the same for all.
    server
        .staff
        .answer("program.list", Answer::fixture("overview__program_list"));
    let answer = server.call(TOOL, json!({})).await.json();

    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 2",
            "batch_was_default": true,
            "batch_basis": "application batch",
            "schedule": "all",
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
    // The same list is not given a second time.
    assert!(answer.get("batches").is_none(), "{answer}");

    // Every number is a told zero, never a missing field, and nothing has a severity.
    assert_eq!(
        bare(answer["cards"].clone()),
        json!({
            "applications": {
                "batch": "Batch 2", "total": 0, "to_review": 0, "shortlisted": 0,
                "selected": 0, "joined": 0
            },
            "active_interns": { "batch": "Batch 2", "count": 0, "in_total": 0, "finishing_in_7_days": 0 },
            "certificates": { "batch": "Batch 2", "count": 0, "issued_in_last_30_days": 0 }
        })
    );
    let attention = &answer["needs_attention"];
    assert_eq!(attention["most_urgent_first"], json!(["roles_closing"]));
    for part in [
        "applications_to_review",
        "ai_reviews_in_progress",
        "interviews_today",
        "selected_without_offer",
        "offers_expiring",
        "onboarding_to_approve",
        "hand_ins_to_review",
        "overdue_work",
        "interns_finishing",
    ] {
        assert_eq!(attention[part]["count"], 0, "{part}");
        assert!(attention[part].get("severity").is_none(), "{part}");
    }
    assert_eq!(attention["onboarding_to_approve"]["ready_to_approve"], 0);
    assert_eq!(attention["applications_to_review"]["people"], json!([]));
    assert_eq!(attention["roles_closing"]["count"], 1);
    let coming = &answer["coming_up"];
    for kind in [
        "interviews",
        "offers_expiring",
        "internships_starting",
        "internships_ending",
        "work_due",
    ] {
        assert_eq!(coming["kinds"][kind]["events"], 0, "{kind}");
    }
    assert_eq!(coming["kinds"]["applications_closing"]["events"], 3);
    assert_eq!(answer["pipeline"]["total"], 0);
    assert_eq!(
        answer["pipeline"]["stages"][0],
        json!({ "status": "Applied", "count": 0, "percent_of_total": 0.0 })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_that_is_not_there_or_holds_nothing_says_so() {
    // A name no batch has.
    let server = empty_server().await;
    let answer = server
        .call(TOOL, json!({ "batch": "Batch 9" }))
        .await
        .json();
    assert_eq!(answer["scope"]["batch"], "Batch 9");
    assert_eq!(answer["scope"]["batch_was_default"], false);
    assert_eq!(
        answer["scope"]["batch_hint"],
        "There is no batch named \"Batch 9\". To look elsewhere, pass batch with one of the \
         names in other_batches, or batch \"all\" for every batch."
    );
    assert_eq!(
        answer["scope"]["other_batches"],
        json!([
            { "name": "Batch 1", "applicants": 240, "interns": 12 },
            { "name": "Batch 2", "applicants": 31, "interns": 0, "current": true },
            { "name": "Winter cohort", "applicants": 0, "interns": 4 }
        ])
    );
    // The batches were asked for only then, after the reads had found nothing.
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST batch of 15",
            "POST program.batches"
        ]
    );

    // A batch that is there and empty.
    let answer = empty_server()
        .await
        .call(TOOL, json!({ "batch": "Winter cohort" }))
        .await
        .json();
    assert_eq!(
        answer["scope"]["batch_hint"],
        "Nothing matched in Winter cohort. To look elsewhere, pass batch with one of the names \
         in other_batches, or batch \"all\" for every batch."
    );
    // Every batch was asked for and nothing is there: there is nowhere else to look.
    let everywhere = empty_server()
        .await
        .call(TOOL, json!({ "batch": "all" }))
        .await
        .json();
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());
    assert_eq!(everywhere["cards"]["applications"]["total"], 0);

    // Something in one part is something: the pipeline alone has applications here.
    let server = empty_server().await;
    server.staff.answer(
        "insights.staff",
        Answer::fixture("overview__insights_staff"),
    );
    let answer = server.call(TOOL, json!({})).await.json();
    assert!(answer["scope"].get("batch_hint").is_none(), "{answer}");
    assert_eq!(answer["batches"], batches());
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_without_the_dashboard_is_told_so_and_nothing_is_read() {
    let server = server().await;
    // A mentor as the fixture has one: interns, tasks and hand-ins, but not the Dashboard page.
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let needs = unavailable("This needs the overview.read permission.");
    assert_eq!(
        server.call(TOOL, json!({})).await.json(),
        json!({
            "cards": needs,
            "needs_attention": needs,
            "coming_up": needs,
            "pipeline": needs,
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    // Only what was asked for is answered, also when it is refused.
    assert_eq!(
        server
            .call(
                TOOL,
                json!({ "sections": ["coming_up"], "batch": "Batch 1" })
            )
            .await
            .json(),
        json!({ "coming_up": needs, "scope": { "test_mode": false }, "truncated": false })
    );
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami", "GET /staff/v1/whoami"],
        "who the key is, each time, and nothing else"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_part_is_decided_by_the_role_before_anything_is_read() {
    let server = server().await;
    // Applications and the dashboard, and nothing else.
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();

    assert_eq!(
        methods(&server),
        [
            "program.batches",
            "insights.staff",
            "application.list",
            "application.list",
            "application.list",
            "application.list"
        ]
    );
    let statuses: Vec<Value> = server
        .staff
        .reads()
        .iter()
        .filter(|read| read["method"] == "application.list")
        .map(|read| read["params"].get("status").cloned().unwrap_or(Value::Null))
        .collect();
    assert_eq!(
        statuses,
        [
            json!(null),
            json!("Applied"),
            json!("Under Review"),
            json!("Shortlisted")
        ],
        "the reviews still running, the two waiting statuses and the interviews; not who has an offer"
    );

    let interns = unavailable("This needs the interns.read permission.");
    let admin = unavailable(NEEDS_ADMIN);
    let tasks = unavailable("This needs the tasks.read permission.");
    let roles = unavailable("This needs the programs.view permission.");
    assert_eq!(
        bare(answer["cards"]["applications"].clone()),
        cards()["applications"]
    );
    assert_eq!(answer["cards"]["active_interns"], interns);
    assert_eq!(
        answer["cards"]["certificates"],
        unavailable("This needs the certificates.read permission.")
    );
    assert_eq!(bare(answer["pipeline"].clone()), pipeline());

    let attention = bare(answer["needs_attention"].clone());
    let whole = needs_attention();
    for theirs in [
        "applications_to_review",
        "ai_reviews_in_progress",
        "interviews_today",
    ] {
        assert_eq!(attention[theirs], whole[theirs], "{theirs}");
    }
    assert_eq!(attention["selected_without_offer"], admin);
    assert_eq!(attention["offers_expiring"], admin);
    assert_eq!(attention["onboarding_to_approve"], admin);
    assert_eq!(
        attention["hand_ins_to_review"],
        unavailable("This needs the submissions.read permission.")
    );
    assert_eq!(attention["overdue_work"], tasks);
    assert_eq!(attention["interns_finishing"], interns);
    assert_eq!(attention["roles_closing"], roles);
    assert_eq!(
        attention["most_urgent_first"],
        json!([
            "applications_to_review",
            "interviews_today",
            "ai_reviews_in_progress"
        ])
    );

    // The week ahead holds the interviews, and says of every other kind why it is not there.
    let coming = bare(answer["coming_up"].clone());
    assert_eq!(
        coming["kinds"],
        json!({
            "interviews": { "events": 4, "source": "from the application timeline" },
            "offers_expiring": admin,
            "internships_starting": interns,
            "internships_ending": interns,
            "work_due": tasks,
            "applications_closing": roles
        })
    );
    let days: Vec<(&str, Vec<&String>)> = coming["days"]
        .as_array()
        .unwrap()
        .iter()
        .map(|day| {
            let kinds = day
                .as_object()
                .unwrap()
                .keys()
                .filter(|key| !["day_on", "is_today"].contains(&key.as_str()))
                .collect();
            (day["day_on"].as_str().unwrap(), kinds)
        })
        .collect();
    assert_eq!(days.len(), 3);
    for (day, kinds) in days {
        assert_eq!(kinds, ["interviews"], "{day}");
    }
    assert_nothing_leaked(&reply);

    // `whoami` says the same about the tool, part by part.
    let who = server.call("whoami", json!({})).await.json();
    let reported = who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    let needs = |section: &str, permission: &str| json!({ "section": section, "reason": format!("This needs the {permission} permission.") });
    assert_eq!(
        *reported,
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                needs("active_interns", "interns.read"),
                needs("certificates", "certificates.read"),
                { "section": "selected_without_offer", "reason": NEEDS_ADMIN },
                { "section": "offers_expiring", "reason": NEEDS_ADMIN },
                { "section": "onboarding_to_approve", "reason": NEEDS_ADMIN },
                needs("hand_ins_to_review", "submissions.read"),
                needs("overdue_work", "tasks.read"),
                needs("interns_finishing", "interns.read"),
                needs("roles_closing", "programs.view")
            ]
        })
    );
}

/// A role that sees the dashboard and the work, with or without the interns.
fn work_role(with_interns: bool) -> Value {
    let mut who = fixture("whoami_mentor");
    who["staff"]["roleName"] = json!("Work reviewer");
    who["staff"]["mentoring"] = json!(false);
    let mut permissions = vec!["overview.read", "tasks.read", "submissions.read"];
    let mut methods = vec![
        "program.batches",
        "insights.staff",
        "task.list",
        "submission.list",
    ];
    if with_interns {
        permissions.push("interns.read");
        methods.push("intern.list");
    }
    who["staff"]["permissions"] = json!(permissions);
    who["methods"] = json!(methods);
    who
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn work_of_one_batch_needs_the_interns_of_that_batch() {
    // Tasks and hand-ins have no batch of their own. A role that may not read interns cannot
    // have them counted for one batch, and is not given the count of all batches in its place.
    let server =
        server_where(|server| server.staff.answer(WHOAMI, Answer::data(work_role(false)))).await;
    let answer = server
        .call(
            TOOL,
            json!({ "sections": ["needs_attention", "coming_up"] }),
        )
        .await
        .json();
    let why = unavailable(
        "This needs the interns.read permission. It is what tells whose work belongs to one \
         batch. Pass batch \"all\" to count this over every batch.",
    );
    assert_eq!(answer["needs_attention"]["overdue_work"], why);
    assert_eq!(answer["needs_attention"]["hand_ins_to_review"], why);
    assert_eq!(answer["coming_up"]["kinds"]["work_due"], why);
    assert_eq!(methods(&server), ["program.batches"], "no work was read");

    // Over every batch it is theirs to see.
    let server =
        server_where(|server| server.staff.answer(WHOAMI, Answer::data(work_role(false)))).await;
    let answer = server
        .call(
            TOOL,
            json!({ "sections": ["needs_attention", "coming_up"], "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(answer["needs_attention"]["overdue_work"]["count"], 4);
    assert_eq!(answer["needs_attention"]["hand_ins_to_review"]["count"], 3);
    assert_eq!(answer["coming_up"]["kinds"]["work_due"]["events"], 3);
    assert_eq!(
        methods(&server),
        ["submission.list", "task.list", "task.list", "task.list"]
    );

    // With the interns, the work of one batch is counted for them.
    let server =
        server_where(|server| server.staff.answer(WHOAMI, Answer::data(work_role(true)))).await;
    let answer = server
        .call(TOOL, json!({ "sections": ["needs_attention"] }))
        .await
        .json();
    assert_eq!(answer["needs_attention"]["overdue_work"]["count"], 3);
    assert_eq!(answer["needs_attention"]["hand_ins_to_review"]["count"], 2);
    assert_eq!(answer["needs_attention"]["interns_finishing"]["count"], 2);
    assert_eq!(
        server.staff.params_of("intern.list"),
        json!({ "page": 1, "pageSize": 100, "batch": "Batch 2", "sortField": "status", "sortDirection": "asc" })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_staff_api_does_not_list_for_the_key_is_not_sent() {
    let server = server_where(|server| {
        let mut who = fixture("whoami_admin");
        let listed: Vec<Value> = who["methods"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|method| {
                !["offer.extendable", "insights.staff"].contains(&method.as_str().unwrap())
            })
            .cloned()
            .collect();
        who["methods"] = json!(listed);
        server.staff.answer(WHOAMI, Answer::data(who));
    })
    .await;
    let answer = server.call(TOOL, json!({})).await.json();
    let not_allowed = unavailable("This staff role is not allowed to read this.");
    // The pipeline is one read and nothing else, so the whole section says it.
    assert_eq!(answer["pipeline"], not_allowed);
    assert_eq!(answer["cards"]["applications"], not_allowed);
    assert_eq!(answer["needs_attention"]["offers_expiring"], not_allowed);
    assert_eq!(answer["coming_up"]["kinds"]["offers_expiring"], not_allowed);
    assert_eq!(answer["cards"]["active_interns"]["count"], 3);
    let sent = methods(&server);
    assert!(
        !sent
            .iter()
            .any(|method| method == "offer.extendable" || method == "insights.staff"),
        "{sent:?}"
    );
    assert_eq!(sent.len(), 14);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_an_overview_marked_as_test_data() {
    let server = server_where(|server| {
        server.staff.answer(WHOAMI, Answer::fixture("whoami_test_key"));
        // The wall of the staff API stops one read: that part says so, and the rest is answered.
        server.staff.answer(
            "onboarding.reviewQueue",
            Answer::refusal(
                403,
                "TEST_SCOPE",
                "This result holds data from outside Test mode, so it was not returned. Use a regular key for real records.",
            ),
        );
    })
    .await;
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["scope"]["test_mode"], true);
    assert_eq!(answer["scope"]["batch"], "Batch 2");
    assert_eq!(
        answer["needs_attention"]["onboarding_to_approve"],
        unavailable(
            "TEST_SCOPE: This result holds data from outside Test mode, so it was not returned. \
             Use a regular key for real records."
        )
    );
    assert_eq!(answer["needs_attention"]["offers_expiring"]["count"], 2);
    assert_eq!(answer["cards"]["applications"]["total"], 31);
    // The key decides: no argument and no param says "test mode".
    for read in server.staff.reads() {
        assert!(read["params"].get("testMode").is_none(), "{read}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mentor_is_told_where_this_differs_from_their_own_dashboard() {
    let server = server_where(|server| {
        let mut who = fixture("whoami_admin");
        who["staff"]["admin"] = json!(false);
        who["staff"]["mentoring"] = json!(true);
        who["staff"]["role"] = json!("mentor");
        who["staff"]["permissions"] = json!([
            "overview.read",
            "applications.read",
            "interns.read",
            "tasks.read",
            "submissions.read",
            "certificates.read"
        ]);
        server.staff.answer(WHOAMI, Answer::data(who));
    })
    .await;
    let answer = server.call(TOOL, json!({})).await.json();
    // The staff API itself narrows interns, work and the application numbers to a mentor's own
    // interns. Certificates and the timelines of shortlisted applications it does not.
    assert_eq!(
        answer["cards"]["certificates"]["note"],
        "The dashboard shows a mentor only the certificates of their own interns; this covers \
         everyone."
    );
    assert_eq!(
        answer["needs_attention"]["interviews_today"]["note"],
        "The dashboard shows a mentor only interviews of their own interns; this covers every \
         shortlisted application."
    );
    let own = "This key is a mentor's: only their own interns are counted.";
    for part in [
        &answer["cards"]["active_interns"],
        &answer["cards"]["applications"],
        &answer["pipeline"],
        &answer["needs_attention"]["hand_ins_to_review"],
        &answer["needs_attention"]["overdue_work"],
        &answer["needs_attention"]["interns_finishing"],
        &answer["coming_up"]["kinds"]["work_due"],
        &answer["coming_up"]["kinds"]["internships_starting"],
    ] {
        assert!(part["note"].as_str().unwrap().ends_with(own), "{part}");
    }
    // The list of applications is not narrowed by the staff API.
    assert_eq!(
        answer["needs_attention"]["applications_to_review"]["note"],
        "This key is a mentor's, and this covers every applicant, not only their own interns."
    );
    assert_eq!(
        answer["needs_attention"]["offers_expiring"],
        unavailable(NEEDS_ADMIN)
    );
}

// ---------------------------------------------------------------------------------------------
// When the staff API refuses or answers something else
// ---------------------------------------------------------------------------------------------

const DATABASE_DOWN: &str =
    "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry.";

fn database_down() -> Answer {
    Answer::refusal(
        503,
        "SERVICE_UNAVAILABLE",
        "The internship database is temporarily unavailable. Please retry.",
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_that_is_refused_or_fails_says_so_in_its_part_and_the_rest_is_answered() {
    // The role lost a permission a moment ago: the staff API refuses one read of the batch.
    let forbidden = "FORBIDDEN: Your internship staff role does not allow this action.";
    let server = server_where(|server| {
        server.staff.answer(
            "certificate.list",
            Answer::refusal(
                403,
                "FORBIDDEN",
                "Your internship staff role does not allow this action.",
            ),
        );
        server.staff.answer_when(
            "task.list",
            json!({ "status": "In progress" }),
            database_down(),
        );
    })
    .await;
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();
    assert_eq!(answer["cards"]["certificates"], unavailable(forbidden));
    // One of the three statuses of open work is missing: nothing is counted from the other two.
    assert_eq!(
        answer["needs_attention"]["overdue_work"],
        unavailable(DATABASE_DOWN)
    );
    assert_eq!(
        answer["coming_up"]["kinds"]["work_due"],
        unavailable(DATABASE_DOWN)
    );
    for day in answer["coming_up"]["days"].as_array().unwrap() {
        assert!(day.get("work_due").is_none(), "{day}");
    }
    // Everything else is as it would have been.
    let whole = needs_attention();
    let attention = bare(answer["needs_attention"].clone());
    for part in [
        "applications_to_review",
        "ai_reviews_in_progress",
        "interviews_today",
        "selected_without_offer",
        "offers_expiring",
        "onboarding_to_approve",
        "hand_ins_to_review",
        "interns_finishing",
        "roles_closing",
    ] {
        assert_eq!(attention[part], whole[part], "{part}");
    }
    assert!(
        !attention["most_urgent_first"]
            .as_array()
            .unwrap()
            .contains(&json!("overdue_work"))
    );
    assert_eq!(
        bare(answer["cards"]["applications"].clone()),
        cards()["applications"]
    );
    assert_eq!(bare(answer["pipeline"].clone()), pipeline());
    assert_eq!(answer["truncated"], false);
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_read_that_fails_takes_only_its_own_parts_with_it() {
    let failed = unavailable(DATABASE_DOWN);
    // The application numbers: the first card and the pipeline.
    let answer = overview_where(
        |server| server.staff.answer("insights.staff", database_down()),
        json!({}),
    )
    .await;
    assert_eq!(answer["cards"]["applications"], failed);
    assert_eq!(answer["pipeline"], failed);
    assert_eq!(answer["cards"]["active_interns"]["count"], 3);
    assert_eq!(
        answer["needs_attention"]["applications_to_review"]["count"],
        5
    );

    // One of the two waiting statuses: half a count is no count.
    let answer = overview_where(
        |server| {
            server.staff.answer_when(
                "application.list",
                json!({ "status": "Under Review" }),
                database_down(),
            )
        },
        json!({}),
    )
    .await;
    assert_eq!(answer["needs_attention"]["applications_to_review"], failed);
    assert_eq!(
        answer["needs_attention"]["ai_reviews_in_progress"]["count"],
        2
    );
    assert_eq!(answer["needs_attention"]["interviews_today"]["count"], 2);

    // The shortlisted applications: the interviews of today and of the week.
    let answer = overview_where(
        |server| {
            server.staff.answer_when(
                "application.list",
                json!({ "status": "Shortlisted" }),
                database_down(),
            )
        },
        json!({}),
    )
    .await;
    assert_eq!(answer["needs_attention"]["interviews_today"], failed);
    assert_eq!(answer["coming_up"]["kinds"]["interviews"], failed);
    assert_eq!(answer["coming_up"]["kinds"]["offers_expiring"]["events"], 3);
    assert_eq!(
        answer["needs_attention"]["applications_to_review"]["count"],
        5
    );

    // The offers: what expires soon, and the deadlines of the week.
    let answer = overview_where(
        |server| server.staff.answer("offer.extendable", database_down()),
        json!({}),
    )
    .await;
    assert_eq!(answer["needs_attention"]["offers_expiring"], failed);
    assert_eq!(answer["coming_up"]["kinds"]["offers_expiring"], failed);
    assert_eq!(
        answer["needs_attention"]["onboarding_to_approve"]["count"],
        3
    );

    // The interns: their card, who finishes, their first and last days. And, for one batch,
    // the work: without the batch's interns nobody can say whose it is.
    let answer = overview_where(
        |server| server.staff.answer("intern.list", database_down()),
        json!({}),
    )
    .await;
    assert_eq!(answer["cards"]["active_interns"], failed);
    assert_eq!(answer["needs_attention"]["interns_finishing"], failed);
    assert_eq!(answer["coming_up"]["kinds"]["internships_starting"], failed);
    assert_eq!(answer["coming_up"]["kinds"]["internships_ending"], failed);
    assert_eq!(answer["needs_attention"]["overdue_work"], failed);
    assert_eq!(answer["needs_attention"]["hand_ins_to_review"], failed);
    assert_eq!(answer["coming_up"]["kinds"]["work_due"], failed);
    assert_eq!(answer["cards"]["certificates"]["count"], 5);
    // Over every batch the work does not depend on them.
    let answer = overview_where(
        |server| server.staff.answer("intern.list", database_down()),
        json!({ "batch": "all" }),
    )
    .await;
    assert_eq!(answer["cards"]["active_interns"], failed);
    assert_eq!(answer["needs_attention"]["overdue_work"]["count"], 4);
    assert_eq!(answer["needs_attention"]["hand_ins_to_review"]["count"], 3);

    // The roles, the hand-ins and the onboarding queue.
    let answer = overview_where(
        |server| {
            server.staff.answer("program.list", database_down());
            server.staff.answer("submission.list", database_down());
            server
                .staff
                .answer("onboarding.reviewQueue", database_down());
        },
        json!({}),
    )
    .await;
    assert_eq!(answer["needs_attention"]["roles_closing"], failed);
    assert_eq!(answer["coming_up"]["kinds"]["applications_closing"], failed);
    assert_eq!(answer["needs_attention"]["hand_ins_to_review"], failed);
    assert_eq!(answer["needs_attention"]["onboarding_to_approve"], failed);
    assert_eq!(answer["needs_attention"]["overdue_work"]["count"], 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_that_fails_as_a_whole_is_a_tool_error() {
    for (refusal, expected) in [
        (database_down(), DATABASE_DOWN.to_owned()),
        (
            Answer::refusal(
                429,
                "RATE_LIMITED",
                "Too many reads this minute. Wait a minute, then ask again.",
            ),
            "RATE_LIMITED: Too many reads this minute. Wait a minute, then ask again.".to_owned(),
        ),
    ] {
        let server = server_where(|server| server.staff.answer("/batch", refusal)).await;
        let reply = server.call(TOOL, json!({})).await;
        assert_eq!(reply.error(), expected);
        assert!(!reply.text.contains("Asha"), "{}", reply.text);
    }
    // And so is not knowing which batch is current.
    let server =
        server_where(|server| server.staff.answer("program.batches", database_down())).await;
    assert_eq!(server.call(TOOL, json!({})).await.error(), DATABASE_DOWN);
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami", "POST program.batches"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_reply_without_its_rows_or_its_total_is_an_error_in_its_part_and_never_a_zero() {
    let unreadable = unavailable(UNREADABLE);
    for data in [
        json!({}),
        json!({ "total": 4 }),
        json!({ "items": [] }),
        json!({ "items": "none", "total": 0 }),
        json!({ "items": [], "total": "many" }),
        json!([]),
        json!(null),
    ] {
        let answer = overview_where(
            |server| {
                // Every list at once: each takes its own parts with it, and only those.
                for method in ["intern.list", "certificate.list", "submission.list"] {
                    server.staff.answer(method, Answer::data(data.clone()));
                }
                for status in ["Todo", "Shortlisted", "Applied"] {
                    let method = if status == "Todo" {
                        "task.list"
                    } else {
                        "application.list"
                    };
                    server.staff.answer_when(
                        method,
                        json!({ "status": status }),
                        Answer::data(data.clone()),
                    );
                }
                server.staff.answer_when(
                    "application.list",
                    json!({ "aiReviewStatus": "pending" }),
                    Answer::data(data.clone()),
                );
                server.staff.answer_when(
                    "application.list",
                    json!({ "status": "Selected", "withoutOffer": true }),
                    Answer::data(data.clone()),
                );
            },
            json!({}),
        )
        .await;
        let attention = &answer["needs_attention"];
        for part in [
            "applications_to_review",
            "interviews_today",
            "hand_ins_to_review",
            "overdue_work",
            "interns_finishing",
        ] {
            assert_eq!(attention[part], unreadable, "{part} with {data}");
        }
        // A list that is only counted needs its total, and nothing else.
        let counted = data.get("total").is_some_and(Value::is_u64);
        if counted {
            assert_eq!(
                attention["ai_reviews_in_progress"]["count"], data["total"],
                "{data}"
            );
        } else {
            assert_eq!(attention["ai_reviews_in_progress"], unreadable, "{data}");
        }
        assert_eq!(attention["selected_without_offer"], unreadable, "{data}");
        assert_eq!(answer["cards"]["active_interns"], unreadable, "{data}");
        assert_eq!(answer["cards"]["certificates"], unreadable, "{data}");
        for kind in [
            "interviews",
            "internships_starting",
            "internships_ending",
            "work_due",
        ] {
            assert_eq!(
                answer["coming_up"]["kinds"][kind], unreadable,
                "{kind} with {data}"
            );
        }
        // What was readable is still there.
        assert_eq!(attention["offers_expiring"]["count"], 2, "{data}");
        assert_eq!(answer["cards"]["applications"]["total"], 31, "{data}");
    }

    // The same for the replies that are not pages: the numbers, the two queues and the roles.
    let answer = overview_where(
        |server| {
            server.staff.answer(
                "insights.staff",
                Answer::data(json!({ "statusCounts": { "Applied": 3 } })),
            );
            server
                .staff
                .answer("offer.extendable", Answer::data(json!({ "items": [] })));
            server.staff.answer(
                "onboarding.reviewQueue",
                Answer::data(json!({ "count": 3, "items": [] })),
            );
            server
                .staff
                .answer("program.list", Answer::data(json!({ "max": 50 })));
        },
        json!({}),
    )
    .await;
    assert_eq!(answer["cards"]["applications"], unreadable);
    assert_eq!(answer["pipeline"], unreadable);
    assert_eq!(answer["needs_attention"]["offers_expiring"], unreadable);
    assert_eq!(
        answer["needs_attention"]["onboarding_to_approve"],
        unreadable
    );
    assert_eq!(answer["needs_attention"]["roles_closing"], unreadable);
    assert_eq!(
        answer["coming_up"]["kinds"]["applications_closing"],
        unreadable
    );

    // Lists that have their rows and total but not their counts by status: the cards cannot
    // say how many are Active or revoked, and do not guess. What only needs the rows is there.
    let answer = overview_where(
        |server| {
            for (method, name) in [
                ("intern.list", "overview__intern_list"),
                ("certificate.list", "overview__certificate_list"),
            ] {
                let mut list = fixture(name);
                list.as_object_mut().unwrap().remove("counts");
                server.staff.answer(method, Answer::data(list));
            }
        },
        json!({}),
    )
    .await;
    assert_eq!(answer["cards"]["active_interns"], unreadable);
    assert_eq!(answer["cards"]["certificates"], unreadable);
    assert_eq!(answer["needs_attention"]["interns_finishing"]["count"], 2);
    assert_eq!(answer["needs_attention"]["overdue_work"]["count"], 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server_where(|server| {
        let mut interns = fixture("overview__intern_list");
        interns["items"][0]["endOn"] = json!(20261228);
        interns["items"][1]["application"] = json!(["not", "an", "object"]);
        interns["items"][2] = json!("not a row");
        server.staff.answer("intern.list", Answer::data(interns));
        let mut offers = fixture("overview__offer_extendable");
        offers["items"][0]["expiresOn"] = json!({ "at": "noon" });
        offers["items"][1]["name"] = json!(42);
        server
            .staff
            .answer("offer.extendable", Answer::sliced(offers, 0, 100, 5));
        let mut roles = fixture("overview__program_list");
        roles["items"][0]["window"] = json!("open");
        roles["items"][1]["enabled"] = json!("yes");
        server.staff.answer("program.list", Answer::data(roles));
        let mut insights = fixture("overview__insights_staff");
        insights["months"] = json!("twelve");
        insights["skills"][0] = json!("React");
        // One skill fewer, so the ninth moves up into the eight that are shown.
        insights["skills"][8]["name"] = json!("Figma");
        insights["statusCounts"]["Applied"] = json!("three");
        server
            .staff
            .answer("insights.staff", Answer::data(insights));
    })
    .await;
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();

    // An end date that is no date is no end date, and what is not a row is not a row.
    let finishing = &answer["needs_attention"]["interns_finishing"];
    assert_eq!(finishing["count"], 1);
    assert_eq!(
        finishing["people"],
        json!([{ "application_id": "OL-e2000000-0000-4000-8000-000000000002", "end_on": "2027-01-01" }])
    );
    assert_eq!(
        answer["coming_up"]["kinds"]["internships_starting"]["events"],
        0
    );
    // An offer without a readable deadline is like one that never expires.
    let offers = &answer["needs_attention"]["offers_expiring"];
    assert_eq!(offers["count"], 1);
    assert_eq!(
        offers["people"],
        json!([{
            "application_id": "OL-f2000000-0000-4000-8000-000000000002",
            "email": "bela.thomas@example.com",
            "expires_at": "2026-12-27T18:29:59.000Z"
        }])
    );
    assert_eq!(offers["severity"], "warning");
    // A role without a readable window does not close soon.
    assert_eq!(answer["needs_attention"]["roles_closing"]["count"], 0);
    assert_eq!(
        answer["coming_up"]["kinds"]["applications_closing"]["events"],
        2
    );
    // Months that are not there are not "none this month"; a status that is no number is none.
    let applications = &answer["cards"]["applications"];
    assert_eq!(applications["total"], 31);
    assert_eq!(applications["to_review"], 2);
    assert!(applications.get("this_month").is_none(), "{applications}");
    assert!(answer["pipeline"].get("months").is_none());
    assert_eq!(
        answer["pipeline"]["top_skills"][0],
        json!({ "name": "Python", "count": 11 })
    );
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// Lists longer than a page
// ---------------------------------------------------------------------------------------------

fn shortlisted_row(number: usize, at: &str) -> Value {
    json!({
        "id": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "name": format!("Applicant {number}"),
        "email": format!("applicant{number}@example.com"),
        "phone": "CANARY-phone",
        "history": [
            { "title": "Interview scheduled", "date": "2026-12-20T07:00:00.000Z", "detail": format!("Interview scheduled for {at}.") }
        ]
    })
}

fn intern_row(number: usize, status: &str, end_on: &str) -> Value {
    json!({
        "id": format!("INT-CANARY-{number}"),
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "batch": "Batch 2",
        "status": status,
        "startOn": "2026-10-01",
        "endOn": end_on,
        "mentorId": "ACC-CANARY-mentorId",
        "application": {
            "name": format!("Intern {number}"),
            "email": format!("intern{number}@example.com"),
            "schedule": "full_time",
            "accountId": "ACC-CANARY-accountId"
        }
    })
}

fn task_row(number: usize, due_on: &str) -> Value {
    json!({
        "id": format!("TASK-CANARY-{number}"),
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "title": format!("Task {number}"),
        "description": "CANARY-description",
        "dueOn": due_on,
        "application": {
            "name": format!("Intern {number}"),
            "email": format!("intern{number}@example.com"),
            "schedule": "full_time"
        }
    })
}

fn page(rows: Vec<Value>, total: usize) -> Answer {
    Answer::data(json!({ "items": rows, "total": total }))
}

fn counted_page(rows: Vec<Value>, total: usize, statuses: Value) -> Answer {
    Answer::data(json!({ "items": rows, "total": total, "counts": { "statuses": statuses } }))
}

/// The pages each batch asked one method for, as "method page[,page...]".
fn pages_asked(
    server: &TestServer,
    method: &str,
    narrowed_by: Option<(&str, &str)>,
) -> Vec<Vec<u64>> {
    server
        .staff
        .seen()
        .iter()
        .filter(|request| request.path != "/staff/v1/whoami")
        .map(|request| {
            request
                .calls()
                .iter()
                .filter(|call| call["method"] == method)
                .filter(|call| {
                    narrowed_by.is_none_or(|(name, value)| call["params"][name] == value)
                })
                .map(|call| call["params"]["page"].as_u64().unwrap())
                .collect::<Vec<u64>>()
        })
        .filter(|pages| !pages.is_empty())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn further_pages_are_asked_for_in_one_more_batch() {
    let server = server_where(|server| {
        let staff = &server.staff;
        // 230 shortlisted applications, three pages; one interview today on each page.
        let shortlisted = |from: usize, rows: usize, today: usize| -> Vec<Value> {
            (from..from + rows)
                .map(|number| {
                    let at = if number == today { "2026-12-25T10:00:00.000Z" } else { "2027-02-01T10:00:00.000Z" };
                    shortlisted_row(number, at)
                })
                .collect()
        };
        for (page_number, from, rows, today) in [(1, 0, 100, 7), (2, 100, 100, 150), (3, 200, 30, 229)] {
            staff.answer_when(
                "application.list",
                json!({ "status": "Shortlisted", "page": page_number }),
                page(shortlisted(from, rows, today), 230),
            );
        }
        // 150 interns of the batch, by status: 120 Active, then 30 who have completed.
        let interns = |from: usize, rows: usize| -> Vec<Value> {
            (from..from + rows)
                .map(|number| {
                    let status = if number < 120 { "Active" } else { "Completed" };
                    intern_row(number, status, if number == 110 { "2026-12-27" } else { "2027-03-01" })
                })
                .collect()
        };
        let statuses = json!({ "Active": 120, "Completed": 30 });
        staff.answer_when("intern.list", json!({ "page": 1 }), counted_page(interns(0, 100), 150, statuses.clone()));
        staff.answer_when("intern.list", json!({ "page": 2 }), counted_page(interns(100, 50), 150, statuses));
        // 130 open tasks: the first page ends before today, so the second is needed, and it
        // reaches past the coming week.
        let old: Vec<Value> = (0..100).map(|number| task_row(number, "2026-12-01")).collect();
        let mut rest: Vec<Value> = (100..129).map(|number| task_row(number, "2026-12-26")).collect();
        rest.push(task_row(129, "2027-02-01"));
        staff.answer_when("task.list", json!({ "status": "Todo", "page": 1 }), page(old, 130));
        staff.answer_when("task.list", json!({ "status": "Todo", "page": 2 }), page(rest, 130));
        // 150 unanswered offers come in two slices.
        let offers = |from: usize, rows: usize| -> Vec<Value> {
            (from..from + rows)
                .map(|number| json!({
                    "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
                    "name": format!("Candidate {number}"),
                    "email": format!("candidate{number}@example.com"),
                    "expiresOn": if number == 140 { "2026-12-25T18:29:59.000Z" } else { "2027-02-01T18:29:59.000Z" }
                }))
                .collect()
        };
        staff.answer_in_turn(
            "offer.extendable",
            [
                Answer::sliced(json!({ "count": 150, "items": offers(0, 100) }), 0, 100, 150),
                Answer::sliced(json!({ "count": 150, "items": offers(100, 50) }), 100, 100, 150),
            ],
        );
    })
    .await;
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();

    // Two batches: the first pages, and then every further page there is.
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST program.batches",
            "POST batch of 15",
            "POST batch of 5"
        ]
    );
    assert_eq!(
        pages_asked(&server, "application.list", Some(("status", "Shortlisted"))),
        [vec![1], vec![2, 3]]
    );
    assert_eq!(
        pages_asked(&server, "intern.list", None),
        [vec![1], vec![2]]
    );
    assert_eq!(
        pages_asked(&server, "task.list", Some(("status", "Todo"))),
        [vec![1], vec![2]]
    );
    assert_eq!(
        pages_asked(&server, "task.list", Some(("status", "In progress"))),
        [vec![1]]
    );
    let slices: Vec<Value> = server
        .staff
        .reads()
        .iter()
        .filter(|read| read["method"] == "offer.extendable")
        .map(|read| read["slice"].clone())
        .collect();
    assert_eq!(
        slices,
        [
            json!({ "offset": 0, "limit": 100 }),
            json!({ "offset": 100, "limit": 100 })
        ]
    );
    // A further page is asked for exactly as the first was, but for its number.
    let second: Vec<Value> = server
        .staff
        .reads()
        .into_iter()
        .filter(|read| read["params"]["page"] == 2)
        .collect();
    assert_eq!(
        second,
        [
            json!({ "method": "intern.list", "params": {
                "page": 2, "pageSize": 100, "batch": "Batch 2", "sortField": "status", "sortDirection": "asc"
            } }),
            json!({ "method": "application.list", "params": {
                "page": 2, "pageSize": 100, "batch": "Batch 2", "status": "Shortlisted"
            } }),
            json!({ "method": "task.list", "params": {
                "page": 2, "pageSize": 100, "status": "Todo", "sortField": "dueOn", "sortDirection": "asc"
            } }),
        ]
    );

    // Every number is whole: nothing says "at least".
    let attention = &answer["needs_attention"];
    assert_eq!(attention["interviews_today"]["count"], 3);
    assert_eq!(attention["offers_expiring"]["count"], 1);
    assert_eq!(
        attention["offers_expiring"]["people"][0]["name"],
        "Candidate 140"
    );
    assert_eq!(attention["interns_finishing"]["count"], 1);
    assert_eq!(
        attention["interns_finishing"]["people"][0]["name"],
        "Intern 110"
    );
    assert_eq!(
        bare(answer["cards"]["active_interns"].clone()),
        json!({
            "batch": "Batch 2", "count": 120, "in_total": 150, "finishing_in_7_days": 1
        })
    );
    // The 100 old tasks are overdue, and the 29 of the second page are due tomorrow. (The
    // people of the fixtures are not among these interns, so their work is not the batch's.)
    assert_eq!(attention["overdue_work"]["count"], 100);
    assert_eq!(attention["overdue_work"]["severity"], "critical");
    assert_eq!(answer["coming_up"]["kinds"]["work_due"]["events"], 29);
    assert_eq!(
        answer["coming_up"]["days"][1]["work_due"],
        json!({ "tasks": 29, "project_submissions": 0 })
    );
    assert!(
        !reply.text.contains("\"at_least\"") && !reply.text.contains("\"complete\""),
        "{}",
        reply.text
    );
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_call_has_no_reads_left_for_is_said_and_never_passed_off_as_the_whole() {
    let server = server_where(|server| {
        let staff = &server.staff;
        // 5,000 tasks that are long overdue and still open: far more than one call reads.
        let old = |page_number: usize| -> Vec<Value> {
            ((page_number - 1) * 100..page_number * 100)
                .map(|number| task_row(number, "2026-11-01"))
                .collect()
        };
        staff.answer_when(
            "task.list",
            json!({ "status": "Todo" }),
            page(old(1), 5_000),
        );
        // 900 interns of the batch, all Active, and 2,400 shortlisted applications.
        let interns: Vec<Value> = (0..100)
            .map(|number| intern_row(number, "Active", "2026-12-27"))
            .collect();
        staff.answer(
            "intern.list",
            counted_page(interns, 900, json!({ "Active": 900 })),
        );
        let shortlisted: Vec<Value> = (0..100)
            .map(|number| shortlisted_row(number, "2026-12-25T10:00:00.000Z"))
            .collect();
        staff.answer_when(
            "application.list",
            json!({ "status": "Shortlisted" }),
            page(shortlisted, 2_400),
        );
    })
    .await;
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();

    // The first pages, one more batch, and that is all: 32 reads with `program.batches`.
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST program.batches",
            "POST batch of 15",
            "POST batch of 16"
        ]
    );
    assert_eq!(server.staff.reads().len(), 32);
    // The three long lists took turns for the 16 reads that were left: the interns, on whom
    // most of the answer rests, got the one that was over.
    assert_eq!(
        pages_asked(&server, "intern.list", None),
        [vec![1], vec![2, 3, 4, 5, 6, 7]]
    );
    assert_eq!(
        pages_asked(&server, "application.list", Some(("status", "Shortlisted"))),
        [vec![1], vec![2, 3, 4, 5, 6]]
    );
    assert_eq!(
        pages_asked(&server, "task.list", Some(("status", "Todo"))),
        [vec![1], vec![2, 3, 4, 5, 6]]
    );

    let limit = "one call of this tool sends at most 32 reads.";
    let attention = &answer["needs_attention"];
    // Interviews: of 2,400 shortlisted applications 600 were read.
    let interviews = &attention["interviews_today"];
    assert_eq!(interviews["at_least"], 600);
    assert!(interviews.get("count").is_none(), "{interviews}");
    assert_eq!(interviews["complete"], false);
    assert_eq!(
        interviews["note"],
        format!("Only the first 600 of 2400 shortlisted applications were read: {limit}")
    );
    assert_eq!(interviews["severity"], "warning");
    assert_eq!(
        answer["coming_up"]["kinds"]["interviews"],
        json!({
            "complete": false,
            "note": format!("Only the first 600 of 2400 shortlisted applications were read: {limit}"),
            "counts": "Interviews of Shortlisted applications that did not start more than an hour ago.",
            "source": "from the application timeline"
        })
    );
    // Interns: the counts are the staff API's own and whole; who finishes is not.
    let card = &answer["cards"]["active_interns"];
    assert_eq!(
        (card["count"].clone(), card["in_total"].clone()),
        (json!(900), json!(900))
    );
    assert!(card.get("finishing_in_7_days").is_none(), "{card}");
    assert_eq!(card["complete"], false);
    assert_eq!(
        card["note"],
        format!(
            "Only the first 700 of 900 interns were read: {limit} So finishing_in_7_days is \
             left out; count and in_total are whole."
        )
    );
    assert_eq!(attention["interns_finishing"]["at_least"], 700);
    assert_eq!(attention["interns_finishing"]["complete"], false);
    // Work: whose it is cannot be said for everyone, so every number is a least number.
    let overdue = &attention["overdue_work"];
    assert_eq!(overdue["at_least"], 600, "the overdue tasks that were read");
    assert_eq!(overdue["complete"], false);
    assert_eq!(
        overdue["note"],
        format!("Only the first 700 of 900 interns of the batch were read: {limit}")
    );
    assert_eq!(
        answer["coming_up"]["kinds"]["work_due"]["note"],
        format!(
            "Only the first 700 of 900 interns of the batch were read: {limit} Work due is left out."
        )
    );
    assert_eq!(answer["coming_up"]["kinds"]["work_due"]["complete"], false);
    for day in answer["coming_up"]["days"].as_array().unwrap() {
        assert!(day.get("work_due").is_none(), "{day}");
    }
    assert_eq!(attention["hand_ins_to_review"]["complete"], false);
    // What did fit one page is whole as ever.
    assert_eq!(attention["applications_to_review"]["count"], 5);
    assert_eq!(attention["offers_expiring"]["count"], 2);
    assert_eq!(answer["truncated"], false);
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn open_work_that_was_not_read_to_the_end_of_the_week_is_told_as_far_as_it_was() {
    // Over every batch, so that only the work itself is cut short.
    let server = server_where(|server| {
        let old = |from: usize| -> Vec<Value> {
            (from..from + 100)
                .map(|number| task_row(number, "2026-11-01"))
                .collect()
        };
        server.staff.answer_when(
            "task.list",
            json!({ "status": "Todo" }),
            page(old(0), 3_000),
        );
    })
    .await;
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST batch of 15",
            "POST batch of 16"
        ]
    );
    assert_eq!(
        pages_asked(&server, "task.list", Some(("status", "Todo"))),
        [vec![1], (2..=17).collect::<Vec<u64>>()]
    );
    let said = "Only the first 1700 of 3000 open tasks of one status were read: one call of this \
        tool sends at most 32 reads.";
    let overdue = &answer["needs_attention"]["overdue_work"];
    // 1,700 old ones, and the one overdue task that is In progress.
    assert_eq!(overdue["at_least"], 1_701);
    assert_eq!(
        (overdue["complete"].clone(), overdue["note"].clone()),
        (json!(false), json!(said))
    );
    assert_eq!(overdue["severity"], "critical");
    assert_eq!(
        answer["coming_up"]["kinds"]["work_due"],
        json!({
            "events": 0,
            "complete": false,
            "note": format!("{said} Work due from 2026-11-01 on is left out."),
            "counts": "Work with status Todo, In progress or Changes requested, by its due day: \
                       tasks, and project_submissions (a project handed in whole)."
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_the_batch_had_no_room_for_is_asked_for_again_on_its_own() {
    // The staff API answers a batch in one piece of at most 2 MB. A read that no longer fits
    // is refused in its place and says to ask for it alone.
    let no_room = || {
        Answer::refusal(
            413,
            "RESPONSE_TOO_LARGE",
            "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch.",
        )
    };
    let server = server_where(|server| {
        server.staff.answer_in_turn(
            "certificate.list",
            [no_room(), Answer::fixture("overview__certificate_list")],
        );
        server.staff.answer_in_turn(
            "submission.list",
            [no_room(), Answer::fixture("overview__submission_list")],
        );
    })
    .await;
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST program.batches",
            "POST batch of 15",
            "POST certificate.list",
            "POST submission.list"
        ]
    );
    assert_eq!(answer["cards"]["certificates"]["count"], 5);
    assert_eq!(answer["needs_attention"]["hand_ins_to_review"]["count"], 2);

    // A read that is too large on its own as well fails for its part, in the staff API's words.
    let server = server_where(|server| {
        server.staff.answer(
            "certificate.list",
            Answer::refusal(
                413,
                "RESPONSE_TOO_LARGE",
                "The result is too large. Narrow by batch or schedule, or ask for a smaller page.",
            ),
        );
    })
    .await;
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(
        answer["cards"]["certificates"],
        unavailable(
            "RESPONSE_TOO_LARGE: The result is too large. Narrow by batch or schedule, or ask \
             for a smaller page."
        )
    );
    assert_eq!(answer["cards"]["active_interns"]["count"], 3);
}

// ---------------------------------------------------------------------------------------------
// The overview that is kept for 30 seconds
// ---------------------------------------------------------------------------------------------

const UNAUTHENTICATED: &str = "UNAUTHENTICATED: This staff key is not valid any more: it was \
    revoked, it expired, or its staff account was disabled. Ask an admin for a new key.";

fn key_revoked() -> Answer {
    Answer::refusal(
        401,
        "UNAUTHENTICATED",
        "Send a valid staff key: Authorization: Bearer osk_…",
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_overview_is_kept_for_the_next_call_which_only_asks_who_the_key_is() {
    let server = server().await;
    let first = server.call(TOOL, json!({})).await;
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST program.batches",
            "POST batch of 15"
        ]
    );

    // Within 30 seconds the same question is answered with what was counted then. The one
    // request it costs is the one that proves the key and gives the role as it is now.
    server.staff.forget();
    let second = server.call(TOOL, json!({})).await;
    assert_eq!(routes(&server), ["GET /staff/v1/whoami"]);
    assert_eq!(first.text, second.text);
    assert_eq!(second.json()["counted_at"], "2026-12-25T06:30:00.000Z");

    // Another scope, or other sections, is another overview: it is read.
    for (arguments, expected) in [
        (
            json!({ "batch": "Batch 1" }),
            vec!["GET /staff/v1/whoami", "POST batch of 15"],
        ),
        (
            json!({ "schedule": "part_time" }),
            vec!["GET /staff/v1/whoami", "POST batch of 15"],
        ),
        (
            json!({ "sections": ["pipeline"] }),
            vec!["GET /staff/v1/whoami", "POST batch of 1"],
        ),
    ] {
        server.staff.forget();
        assert!(!server.call(TOOL, arguments.clone()).await.is_error);
        assert_eq!(routes(&server), expected, "{arguments}");
        // And each of them is kept as well.
        server.staff.forget();
        assert!(!server.call(TOOL, arguments.clone()).await.is_error);
        assert_eq!(routes(&server), ["GET /staff/v1/whoami"], "{arguments}");
    }
    // Naming the current batch is the same scope as leaving it out, apart from saying so.
    server.staff.forget();
    let named = server
        .call(TOOL, json!({ "batch": "Batch 2" }))
        .await
        .json();
    assert_eq!(routes(&server), ["GET /staff/v1/whoami"]);
    assert_eq!(named["scope"]["batch_was_default"], false);
    assert!(named.get("batches").is_none());
    assert_eq!(named["cards"], first.json()["cards"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_that_stopped_working_gets_no_kept_overview() {
    let server = server().await;
    let first = server.call(TOOL, json!({})).await;
    assert!(!first.is_error, "{}", first.text);

    // The key is revoked. The overview it was given is still kept for some 30 seconds, and
    // answering from it would need no read at all.
    server.staff.forget();
    server.staff.answer(WHOAMI, key_revoked());
    let second = server.call(TOOL, json!({})).await;
    assert_eq!(second.error(), UNAUTHENTICATED);
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami"],
        "the key was checked before anything was answered"
    );
    for kept in [
        "Asha",
        "Dev Malhotra",
        "cards",
        "needs_attention",
        "2026-12",
    ] {
        assert!(!second.text.contains(kept), "{kept}: {}", second.text);
    }
    // The same for every other way of asking, whatever was kept for it.
    for arguments in [
        json!({ "sections": ["pipeline"] }),
        json!({ "batch": "Batch 2" }),
    ] {
        assert_eq!(server.call(TOOL, arguments).await.error(), UNAUTHENTICATED);
    }

    // Nothing of that key is remembered after that: a key that works again is read for anew.
    server.staff.forget();
    server.staff.answer(WHOAMI, Answer::fixture("whoami_admin"));
    let third = server.call(TOOL, json!({})).await;
    assert_eq!(
        routes(&server),
        [
            "GET /staff/v1/whoami",
            "POST program.batches",
            "POST batch of 15"
        ]
    );
    assert_eq!(third.text, first.text);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_revoked_between_the_reads_gets_no_answer_either() {
    // Who the key is was answered; the batch of reads is refused, as every request of a revoked
    // key is.
    let server = server_where(|server| server.staff.answer("/batch", key_revoked())).await;
    let reply = server.call(TOOL, json!({})).await;
    assert_eq!(reply.error(), UNAUTHENTICATED);
    assert!(!reply.text.contains("Batch"), "{}", reply.text);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_overview_kept_for_one_access_is_never_given_to_another() {
    let server = server().await;
    let as_admin = server.call(TOOL, json!({})).await.json();
    assert_eq!(as_admin["needs_attention"]["offers_expiring"]["count"], 2);

    // The same key a moment later: the person is no admin any more. What was kept was counted
    // for an admin, so it is not theirs, and the overview is read anew for the role they have.
    server.staff.forget();
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let reply = server.call(TOOL, json!({})).await;
    let as_reviewer = reply.json();
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami", "POST batch of 5"],
        "read again, and only what a reviewer may read"
    );
    assert_eq!(
        as_reviewer["needs_attention"]["offers_expiring"],
        unavailable(NEEDS_ADMIN)
    );
    assert_eq!(
        as_reviewer["cards"]["active_interns"],
        unavailable("This needs the interns.read permission.")
    );
    for admins_only in [
        "Aarav Gupta",
        "Qadir Hussain",
        "Farhan Qureshi",
        "Asha Verma",
    ] {
        assert!(
            !reply.text.contains(admins_only),
            "{admins_only}: {}",
            reply.text
        );
    }
    // And a role that lost the Dashboard page gets nothing of it.
    server.staff.forget();
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let reply = server.call(TOOL, json!({})).await;
    assert_eq!(
        reply.json()["cards"],
        unavailable("This needs the overview.read permission.")
    );
    assert_eq!(routes(&server), ["GET /staff/v1/whoami"]);
    assert!(!reply.text.contains("Dev Malhotra"), "{}", reply.text);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_overview_in_which_a_read_failed_is_answered_but_not_kept() {
    let server =
        server_where(|server| server.staff.answer("certificate.list", database_down())).await;
    let first = server.call(TOOL, json!({})).await.json();
    assert_eq!(first["cards"]["certificates"], unavailable(DATABASE_DOWN));
    assert_eq!(first["cards"]["active_interns"]["count"], 3);

    // The database is back. The next call does not repeat the failure for 30 seconds: it reads.
    server.staff.forget();
    server.staff.answer(
        "certificate.list",
        Answer::fixture("overview__certificate_list"),
    );
    let second = server.call(TOOL, json!({})).await.json();
    assert_eq!(
        routes(&server),
        ["GET /staff/v1/whoami", "POST batch of 15"]
    );
    assert_eq!(second["cards"]["certificates"]["count"], 5);
    // That one is whole, and kept.
    server.staff.forget();
    assert_eq!(server.call(TOOL, json!({})).await.json(), second);
    assert_eq!(routes(&server), ["GET /staff/v1/whoami"]);
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

/// A week in which every list is as long as a page and every day is full: 100 of everything.
/// `name` is the name every person and role carries.
fn a_very_busy_week(server: &TestServer, name: &str, title: &str) {
    let staff = &server.staff;
    // Days of the week, in turn: today and the six days after it.
    let day = |number: usize| format!("2026-12-{}", 25 + number % 7);
    let id = |number: usize| format!("OL-00000000-0000-4000-8000-{number:012}");
    let person = |number: usize| json!({ "name": name, "email": format!("person{number}@example.com"), "schedule": "full_time" });
    let shortlisted: Vec<Value> = (0..100)
        .map(|number| {
            let mut row = shortlisted_row(number, &format!("{}T12:00:00.000Z", day(number)));
            row["name"] = json!(name);
            row
        })
        .collect();
    staff.answer_when(
        "application.list",
        json!({ "status": "Shortlisted" }),
        page(shortlisted, 100),
    );
    let waiting = |status: &str| -> Vec<Value> {
        (0..25)
            .map(|number| json!({
                "id": id(number), "name": name, "email": format!("person{number}@example.com"),
                "status": status, "appliedOn": "2026-12-01",
                "history": [{ "title": "Application received", "date": "2026-12-01T05:00:00.000Z" }]
            }))
            .collect()
    };
    for status in ["Applied", "Under Review"] {
        staff.answer_when(
            "application.list",
            json!({ "status": status }),
            page(waiting(status), 25),
        );
    }
    staff.answer_when(
        "application.list",
        json!({ "status": "Selected", "withoutOffer": true }),
        page(waiting("Selected").into_iter().take(5).collect(), 80),
    );
    let interns: Vec<Value> = (0..100)
        .map(|number| {
            let mut row = intern_row(number, "Active", &day(number));
            row["startOn"] = json!(day(number + 3));
            row["batch"] = json!(name);
            row["application"] = person(number);
            row
        })
        .collect();
    staff.answer(
        "intern.list",
        counted_page(interns, 100, json!({ "Active": 100 })),
    );
    let tasks = |status_number: usize| -> Vec<Value> {
        (0..100)
            .map(|number| {
                let mut row = task_row(
                    number,
                    if number < 50 {
                        "2026-12-01"
                    } else {
                        "2026-12-27"
                    },
                );
                row["title"] = json!(title);
                row["application"] = person(number);
                row["kind"] = json!(if (number + status_number).is_multiple_of(2) {
                    "project"
                } else {
                    "task"
                });
                row
            })
            .collect()
    };
    for (number, status) in ["Todo", "In progress", "Changes requested"]
        .into_iter()
        .enumerate()
    {
        staff.answer_when(
            "task.list",
            json!({ "status": status }),
            page(tasks(number), 100),
        );
    }
    let hand_ins: Vec<Value> = (0..100)
        .map(|number| {
            json!({
                "applicationId": id(number), "submittedOn": "2026-12-20T10:00:00.000Z",
                "notes": "CANARY-notes", "application": person(number), "task": { "title": title }
            })
        })
        .collect();
    staff.answer("submission.list", page(hand_ins, 100));
    let offers: Vec<Value> = (0..100)
        .map(|number| json!({
            "applicationId": id(number), "name": name, "email": format!("person{number}@example.com"),
            "expiresOn": format!("{}T18:29:59.000Z", day(number))
        }))
        .collect();
    staff.answer(
        "offer.extendable",
        Answer::sliced(json!({ "count": 100, "items": offers }), 0, 100, 100),
    );
    let queue: Vec<Value> = (0..100)
        .map(|number| json!({
            "applicationId": id(number), "name": name, "email": format!("person{number}@example.com"),
            "submittedOn": "2026-12-20T07:00:00.000Z", "ready": true,
            "details": { "phone": "CANARY-phone" }
        }))
        .collect();
    staff.answer(
        "onboarding.reviewQueue",
        Answer::sliced(
            json!({ "count": 100, "ready": 100, "items": queue }),
            0,
            100,
            100,
        ),
    );
    let roles: Vec<Value> = (0..50)
        .map(|number| json!({
            "id": format!("role-{number}"), "name": name, "status": "published", "enabled": true,
            "window": { "phase": "open", "closesAt": format!("{}T18:29:59.000Z", day(number)) }
        }))
        .collect();
    staff.answer(
        "program.list",
        Answer::data(json!({ "items": roles, "max": 50 })),
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_very_busy_week_names_fewer_people_and_still_counts_everyone() {
    let hard_cap = olentra_admin_mcp::shape::HARD_CAP_BYTES;
    let target = olentra_admin_mcp::shape::TARGET_BYTES;

    // 100 of everything, with ordinary names: every count is whole, and the lists are as short
    // as they have to be for the answer to stay near the size an answer aims for.
    let server =
        server_where(|server| a_very_busy_week(server, "Asha Verma", "Fix the header")).await;
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();
    assert!(reply.text.len() <= target, "{} bytes", reply.text.len());
    assert_eq!(answer["truncated"], false);
    let attention = &answer["needs_attention"];
    assert_eq!(attention["applications_to_review"]["count"], 50);
    assert_eq!(attention["selected_without_offer"]["count"], 80);
    assert_eq!(attention["hand_ins_to_review"]["count"], 100);
    assert_eq!(attention["onboarding_to_approve"]["count"], 100);
    assert_eq!(attention["overdue_work"]["count"], 150);
    assert_eq!(attention["overdue_work"]["tasks"], 75);
    assert_eq!(attention["overdue_work"]["project_submissions"], 75);
    assert_eq!(answer["cards"]["active_interns"]["count"], 100);
    let kinds = &answer["coming_up"]["kinds"];
    assert_eq!(kinds["interviews"]["events"], 100);
    assert_eq!(kinds["offers_expiring"]["events"], 100);
    assert_eq!(kinds["internships_ending"]["events"], 100);
    assert_eq!(kinds["internships_starting"]["events"], 100);
    assert_eq!(kinds["work_due"]["events"], 150);
    assert_eq!(kinds["applications_closing"]["events"], 50);
    let days = answer["coming_up"]["days"].as_array().unwrap();
    assert_eq!(days.len(), 7);
    let per_day: u64 = days
        .iter()
        .map(|day| day["interviews"]["count"].as_u64().unwrap())
        .sum();
    assert_eq!(per_day, 100, "every interview is counted on its day");
    // Fewer names than usual, and the answer says so.
    assert_eq!(
        answer["shortened"],
        "To keep this answer small, fewer names are given than usual: at most 3 in each part of \
         needs_attention and 1 for each kind of event on a day of coming_up. Every count is \
         whole. Ask for one section at a time, for example sections [\"needs_attention\"], to \
         see more names."
    );
    assert_eq!(
        attention["hand_ins_to_review"]["people"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(days[0]["interviews"]["first"].as_array().unwrap().len(), 1);
    assert_eq!(
        days[0]["applications_closing"]["first"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_nothing_leaked(&reply);

    // One section of the same week has room for the usual names.
    let server =
        server_where(|server| a_very_busy_week(server, "Asha Verma", "Fix the header")).await;
    let alone = server
        .call(TOOL, json!({ "sections": ["needs_attention"] }))
        .await
        .json();
    assert!(alone.get("shortened").is_none(), "{alone}");
    assert_eq!(
        alone["needs_attention"]["hand_ins_to_review"]["people"]
            .as_array()
            .unwrap()
            .len(),
        5
    );

    // The same week with every name and title as long as its field allows, in a script of
    // three bytes a character: the counts are the same, hardly anyone is named, and the answer
    // is valid JSON within the cap.
    let long_name = "नाम ".repeat(100);
    let long_title = "शीर्षक ".repeat(100);
    let server = server_where(|server| a_very_busy_week(server, &long_name, &long_title)).await;
    let reply = server.call(TOOL, json!({})).await;
    let answer = reply.json();
    assert!(reply.text.len() <= hard_cap, "{} bytes", reply.text.len());
    assert!(reply.text.len() <= target, "{} bytes", reply.text.len());
    assert_eq!(answer["needs_attention"]["overdue_work"]["count"], 150);
    assert_eq!(answer["coming_up"]["kinds"]["interviews"]["events"], 100);
    let shortened = answer["shortened"].as_str().unwrap();
    assert!(
        shortened.starts_with("To keep this answer small, "),
        "{shortened}"
    );
    // A name that is shown is cut between characters and says that it was cut.
    let shown = answer["needs_attention"]["hand_ins_to_review"]["people"][0]["name"]
        .as_str()
        .unwrap();
    assert!(
        shown.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{shown}"
    );
    assert_eq!(
        shown.chars().count(),
        119 + olentra_admin_mcp::shape::CUT_MARKER.chars().count()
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

    assert_eq!(
        tool["title"],
        "Dashboard overview: key numbers and what needs attention"
    );
    assert_eq!(
        tool["annotations"],
        json!({
            "readOnlyHint": true,
            "destructiveHint": false,
            "idempotentHint": true,
            "openWorldHint": false
        })
    );
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Dashboard page: "));
    assert!(description.len() <= 1_024, "{}", description.len());
    for said in [
        "Returns up to four sections",
        "cards (",
        "needs_attention (",
        "coming_up (the next 7 days)",
        "pipeline (",
        "each a count, up to 5 names and the tool that lists the rest",
        "Use it for what needs attention today",
        "the list tools give full lists",
        "Without batch it covers the current batch",
        "Interview times come from the application timeline",
        "never shown as zero",
        "Needs the overview.read permission",
        "each part also needs its own page's permission",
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
    assert_eq!(names, ["batch", "schedule", "sections"]);
    let without_description = |name: &str| {
        let mut property = properties[name].clone();
        let described = property.as_object_mut().unwrap().remove("description");
        assert!(
            described.is_some_and(|text| text.as_str().is_some_and(|text| !text.is_empty())),
            "{name}"
        );
        property
    };
    assert_eq!(without_description("batch"), json!({ "type": "string" }));
    assert_eq!(
        without_description("schedule"),
        json!({ "type": "string", "enum": ["full_time", "part_time"] })
    );
    assert_eq!(
        without_description("sections"),
        json!({
            "type": "array",
            "items": {
                "type": "string",
                "enum": ["cards", "needs_attention", "coming_up", "pipeline"]
            }
        })
    );
    // The batch rule is said where the batch is chosen, and what each part needs where the
    // sections are.
    let batch = properties["batch"]["description"].as_str().unwrap();
    for said in [
        "or \"all\" for every batch",
        "Left out: the current batch",
        "often has no interns yet",
        "an intern in the batch on their intern record",
        "Tasks and hand-ins are counted for the interns of the batch",
    ] {
        assert!(batch.contains(said), "{said}: {batch}");
    }
    let sections = properties["sections"]["description"].as_str().unwrap();
    for said in [
        "Left out or empty: all four",
        "most_urgent_first",
        "Every section needs overview.read",
        "selected_without_offer, offers and onboarding need the admin role",
        "For one batch, tasks and hand-ins also need interns.read",
    ] {
        assert!(sections.contains(said), "{said}: {sections}");
    }
    assert!(!sections.contains('\n') && !batch.contains('\n'));
}

// ---------------------------------------------------------------------------------------------
// The overview of the fixtures, section by section, without its `counts` and `listed_by` texts
// ---------------------------------------------------------------------------------------------

fn batches() -> Value {
    json!([
        { "applicants": 240, "interns": 12, "name": "Batch 1" },
        { "applicants": 31, "current": true, "interns": 0, "name": "Batch 2" },
        { "applicants": 0, "interns": 4, "name": "Winter cohort" }
    ])
}

fn cards() -> Value {
    json!({
        "active_interns": {
            "batch": "Batch 2",
            "count": 3,
            "finishing_in_7_days": 2,
            "in_total": 5
        },
        "applications": {
            "batch": "Batch 2",
            "change_vs_last_month_percent": 50,
            "joined": 6,
            "last_month": 8,
            "selected": 5,
            "selection_rate_percent": 35,
            "shortlisted": 8,
            "this_month": 12,
            "to_review": 5,
            "to_review_percent_of_total": 16,
            "total": 31
        },
        "certificates": { "batch": "Batch 2", "count": 5, "issued_in_last_30_days": 3 }
    })
}

fn needs_attention() -> Value {
    json!({
        "ai_reviews_in_progress": { "batch": "Batch 2", "count": 2, "severity": "info" },
        "applications_to_review": {
            "batch": "Batch 2",
            "count": 5,
            "oldest_received_at": "2026-12-10T03:20:00.000Z",
            "oldest_waiting_days": 15,
            "people": [
                {
                    "application_id": "OL-a1000000-0000-4000-8000-000000000001",
                    "applied_on": "2026-12-10",
                    "email": "dev.malhotra@example.com",
                    "name": "Dev Malhotra",
                    "received_at": "2026-12-10T03:20:00.000Z",
                    "status": "Applied"
                },
                {
                    "application_id": "OL-b1000000-0000-4000-8000-000000000001",
                    "applied_on": "2026-12-14",
                    "email": "rohan.mehta@example.com",
                    "name": "Rohan Mehta",
                    "received_at": "2026-12-14T15:40:00.000Z",
                    "status": "Under Review"
                },
                {
                    "application_id": "OL-a2000000-0000-4000-8000-000000000002",
                    "applied_on": "2026-12-18",
                    "email": "farah.sheikh@example.com",
                    "name": "Farah Sheikh",
                    "received_at": "2026-12-18T11:00:00.000Z",
                    "status": "Applied"
                },
                {
                    "application_id": "OL-b2000000-0000-4000-8000-000000000002",
                    "applied_on": "2026-12-20",
                    "email": "hina.kapoor@example.com",
                    "name": "Hina Kapoor (call [phone removed])",
                    "received_at": "2026-12-20T09:00:00.000Z",
                    "status": "Under Review"
                },
                {
                    "application_id": "OL-a3000000-0000-4000-8000-000000000003",
                    "applied_on": "2026-12-24",
                    "email": "gautam.iyer@example.com",
                    "name": "Gautam Iyer",
                    "received_at": "2026-12-24T00:00:00+05:30",
                    "status": "Applied"
                }
            ],
            "severity": "warning"
        },
        "hand_ins_to_review": {
            "batch": "Batch 2",
            "count": 2,
            "people": [
                {
                    "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
                    "email": "asha.verma@example.com",
                    "name": "Asha Verma",
                    "submitted_at": "2026-12-19T10:00:00.000Z",
                    "task": "Fix the header"
                },
                {
                    "application_id": "OL-e2000000-0000-4000-8000-000000000002",
                    "email": "neel.shah@example.com",
                    "name": "Neel Shah (WhatsApp [phone removed])",
                    "submitted_at": "2026-12-23T12:30:00.000Z",
                    "task": "Submit project: Applicant portal, invite [link removed]"
                }
            ],
            "severity": "info"
        },
        "interns_finishing": {
            "batch": "Batch 2",
            "count": 2,
            "people": [
                {
                    "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
                    "email": "asha.verma@example.com",
                    "end_on": "2026-12-28",
                    "name": "Asha Verma"
                },
                {
                    "application_id": "OL-e2000000-0000-4000-8000-000000000002",
                    "email": "neel.shah@example.com",
                    "end_on": "2027-01-01",
                    "name": "Neel Shah (WhatsApp [phone removed])"
                }
            ],
            "severity": "info"
        },
        "interviews_today": {
            "batch": "Batch 2",
            "count": 2,
            "people": [
                {
                    "application_id": "OL-c2000000-0000-4000-8000-000000000002",
                    "at": "2026-12-25T05:45:00.000Z",
                    "at_india": "2026-12-25T11:15:00+05:30",
                    "email": "jatin.arora@example.com",
                    "name": "Jatin Arora"
                },
                {
                    "application_id": "OL-c1000000-0000-4000-8000-000000000001",
                    "at": "2026-12-25T09:30:00.000Z",
                    "at_india": "2026-12-25T15:00:00+05:30",
                    "email": "ishita.bose@example.com",
                    "name": "Ishita Bose"
                }
            ],
            "severity": "warning",
            "source": "from the application timeline",
            "unreadable_times": 1
        },
        "most_urgent_first": [
            "offers_expiring",
            "applications_to_review",
            "selected_without_offer",
            "onboarding_to_approve",
            "overdue_work",
            "interviews_today",
            "roles_closing",
            "ai_reviews_in_progress",
            "hand_ins_to_review",
            "interns_finishing"
        ],
        "offers_expiring": {
            "batch": "Batch 2",
            "count": 2,
            "first_expires_at": "2026-12-25T18:29:59.000Z",
            "people": [
                {
                    "application_id": "OL-f1000000-0000-4000-8000-000000000001",
                    "email": "aarav.gupta@example.com",
                    "expires_at": "2026-12-25T18:29:59.000Z",
                    "name": "Aarav Gupta"
                },
                {
                    "application_id": "OL-f2000000-0000-4000-8000-000000000002",
                    "email": "bela.thomas@example.com",
                    "expires_at": "2026-12-27T18:29:59.000Z",
                    "name": "Bela Thomas (mobile [phone removed])"
                }
            ],
            "severity": "critical"
        },
        "onboarding_to_approve": {
            "batch": "Batch 2",
            "count": 3,
            "people": [
                {
                    "application_id": "OL-92000000-0000-4000-8000-000000000002",
                    "email": "gita.rao@example.com",
                    "name": "Gita Rao, join [link removed]",
                    "ready": false,
                    "submitted_at": "2026-12-18T09:30:00.000Z"
                },
                {
                    "application_id": "OL-91000000-0000-4000-8000-000000000001",
                    "email": "farhan.qureshi@example.com",
                    "name": "Farhan Qureshi",
                    "ready": true,
                    "submitted_at": "2026-12-20T07:00:00.000Z"
                },
                {
                    "application_id": "OL-93000000-0000-4000-8000-000000000003",
                    "email": "harsh.vardhan@example.com",
                    "name": "Harsh Vardhan",
                    "ready": true
                }
            ],
            "ready_to_approve": 2,
            "severity": "warning"
        },
        "overdue_work": {
            "batch": "Batch 2",
            "count": 3,
            "people": [
                {
                    "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
                    "due_on": "2026-12-20",
                    "email": "asha.verma@example.com",
                    "kind": "task",
                    "name": "Asha Verma",
                    "task": "Fix the header (standup [link removed])"
                },
                {
                    "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
                    "due_on": "2026-12-22",
                    "email": "zoya.khan@example.com",
                    "kind": "project submission",
                    "name": "Zoya Khan",
                    "task": "Submit project: Applicant portal"
                },
                {
                    "application_id": "OL-e2000000-0000-4000-8000-000000000002",
                    "due_on": "2026-12-23",
                    "email": "neel.shah@example.com",
                    "kind": "task",
                    "name": "Neel Shah (WhatsApp [phone removed])",
                    "task": "Review the pull request, ring [phone removed] when done"
                }
            ],
            "project_submissions": 1,
            "severity": "warning",
            "tasks": 2
        },
        "roles_closing": {
            "count": 1,
            "roles": [
                {
                    "closes_at": "2026-12-26T18:29:59.000Z",
                    "closes_at_india": "2026-12-26T23:59:59+05:30",
                    "role": "Software Engineer Intern",
                    "role_id": "software-engineer",
                    "window_phase": "open"
                }
            ],
            "severity": "warning"
        },
        "selected_without_offer": {
            "batch": "Batch 2",
            "count": 3,
            "people": [
                {
                    "application_id": "OL-d1000000-0000-4000-8000-000000000001",
                    "applied_on": "2026-11-20",
                    "email": "qadir.hussain@example.com",
                    "name": "Qadir Hussain"
                },
                {
                    "application_id": "OL-d2000000-0000-4000-8000-000000000002",
                    "applied_on": "2026-11-28",
                    "email": "ritu.saxena@example.com",
                    "name": "Ritu Saxena, group [link removed]"
                },
                {
                    "application_id": "OL-d3000000-0000-4000-8000-000000000003",
                    "applied_on": "2026-12-02",
                    "email": "sahil.tandon@example.com",
                    "name": "Sahil Tandon"
                }
            ],
            "severity": "warning"
        }
    })
}

fn coming_up() -> Value {
    json!({
        "batch": "Batch 2",
        "days": [
            {
                "day_on": "2026-12-25",
                "interviews": {
                    "count": 2,
                    "first": [
                        {
                            "application_id": "OL-c2000000-0000-4000-8000-000000000002",
                            "at": "2026-12-25T05:45:00.000Z",
                            "at_india": "2026-12-25T11:15:00+05:30",
                            "name": "Jatin Arora"
                        },
                        {
                            "application_id": "OL-c1000000-0000-4000-8000-000000000001",
                            "at": "2026-12-25T09:30:00.000Z",
                            "at_india": "2026-12-25T15:00:00+05:30",
                            "name": "Ishita Bose"
                        }
                    ]
                },
                "is_today": true,
                "offers_expiring": {
                    "count": 1,
                    "first": [
                        {
                            "application_id": "OL-f1000000-0000-4000-8000-000000000001",
                            "expires_at": "2026-12-25T18:29:59.000Z",
                            "name": "Aarav Gupta"
                        }
                    ]
                },
                "work_due": { "project_submissions": 0, "tasks": 1 }
            },
            {
                "applications_closing": {
                    "count": 1,
                    "first": [
                        {
                            "closes_at": "2026-12-26T18:29:59.000Z",
                            "closes_at_india": "2026-12-26T23:59:59+05:30",
                            "role": "Software Engineer Intern",
                            "role_id": "software-engineer",
                            "window_phase": "open"
                        }
                    ]
                },
                "day_on": "2026-12-26",
                "internships_starting": {
                    "count": 1,
                    "first": [
                        {
                            "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
                            "name": "Zoya Khan"
                        }
                    ]
                }
            },
            {
                "applications_closing": {
                    "count": 1,
                    "first": [
                        {
                            "closes_at": "2026-12-27T18:29:59.000Z",
                            "closes_at_india": "2026-12-27T23:59:59+05:30",
                            "role": "Marketing Intern",
                            "role_id": "marketing",
                            "window_phase": "off"
                        }
                    ]
                },
                "day_on": "2026-12-27",
                "interviews": {
                    "count": 1,
                    "first": [
                        {
                            "application_id": "OL-c3000000-0000-4000-8000-000000000003",
                            "at": "2026-12-27T04:30:00.000Z",
                            "at_india": "2026-12-27T10:00:00+05:30",
                            "name": "Kavya Reddy"
                        }
                    ]
                },
                "offers_expiring": {
                    "count": 1,
                    "first": [
                        {
                            "application_id": "OL-f2000000-0000-4000-8000-000000000002",
                            "expires_at": "2026-12-27T18:29:59.000Z",
                            "name": "Bela Thomas (mobile [phone removed])"
                        }
                    ]
                }
            },
            {
                "day_on": "2026-12-28",
                "internships_ending": {
                    "count": 1,
                    "first": [
                        {
                            "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
                            "name": "Asha Verma"
                        }
                    ]
                },
                "work_due": { "project_submissions": 1, "tasks": 1 }
            },
            {
                "applications_closing": {
                    "count": 1,
                    "first": [
                        {
                            "closes_at": "2026-12-30T18:29:59.000Z",
                            "closes_at_india": "2026-12-30T23:59:59+05:30",
                            "role": "Product Design Intern (questions: [phone removed])",
                            "role_id": "product-design",
                            "window_phase": "open"
                        }
                    ]
                },
                "day_on": "2026-12-30",
                "offers_expiring": {
                    "count": 1,
                    "first": [
                        {
                            "application_id": "OL-f3000000-0000-4000-8000-000000000003",
                            "expires_at": "2026-12-30T18:29:59.000Z",
                            "name": "Chirag Rao"
                        }
                    ]
                }
            },
            {
                "day_on": "2026-12-31",
                "interviews": {
                    "count": 1,
                    "first": [
                        {
                            "application_id": "OL-c8000000-0000-4000-8000-000000000008",
                            "at": "2026-12-31T18:00:00.000Z",
                            "at_india": "2026-12-31T23:30:00+05:30",
                            "name": "Pooja Nair"
                        }
                    ]
                }
            }
        ],
        "from_on": "2026-12-25",
        "kinds": {
            "applications_closing": { "events": 3 },
            "internships_ending": { "events": 1 },
            "internships_starting": { "events": 1 },
            "interviews": { "events": 4, "source": "from the application timeline" },
            "offers_expiring": { "events": 3 },
            "work_due": { "events": 3 }
        },
        "to_on": "2026-12-31"
    })
}

fn pipeline() -> Value {
    json!({
        "batch": "Batch 2",
        "by_role": [
            { "count": 22, "role_id": "software-engineer" },
            { "count": 9, "role_id": "product-design" }
        ],
        "closed": [
            { "count": 5, "percent_of_total": 16.1, "status": "Rejected" },
            { "count": 2, "percent_of_total": 6.5, "status": "Declined" },
            { "count": 0, "percent_of_total": 0.0, "status": "Withdrawn" }
        ],
        "months": [
            { "applications": 0, "month": "2026-01" },
            { "applications": 0, "month": "2026-02" },
            { "applications": 0, "month": "2026-03" },
            { "applications": 0, "month": "2026-04" },
            { "applications": 0, "month": "2026-05" },
            { "applications": 0, "month": "2026-06" },
            { "applications": 2, "month": "2026-07" },
            { "applications": 3, "month": "2026-08" },
            { "applications": 1, "month": "2026-09" },
            { "applications": 5, "month": "2026-10" },
            { "applications": 8, "month": "2026-11" },
            { "applications": 12, "month": "2026-12" }
        ],
        "open": 24,
        "stages": [
            { "count": 3, "percent_of_total": 9.7, "status": "Applied" },
            { "count": 2, "percent_of_total": 6.5, "status": "Under Review" },
            { "count": 8, "percent_of_total": 25.8, "status": "Shortlisted" },
            { "count": 5, "percent_of_total": 16.1, "status": "Selected" },
            { "count": 6, "percent_of_total": 19.4, "status": "Joined" }
        ],
        "top_skills": [
            { "count": 14, "name": "React" },
            { "count": 11, "name": "Python" },
            { "count": 9, "name": "Figma" },
            { "count": 8, "name": "Node.js" },
            { "count": 8, "name": "TypeScript" },
            { "count": 6, "name": "SQL (ask me on [phone removed])" },
            { "count": 4, "name": "Docker" },
            { "count": 3, "name": "Git, see [link removed]" }
        ],
        "total": 31
    })
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let names = [
        "insights_staff",
        "application_list_applied",
        "application_list_under_review",
        "application_list_shortlisted",
        "application_list_selected",
        "application_list_ai_pending",
        "intern_list",
        "certificate_list",
        "task_list_todo",
        "task_list_in_progress",
        "task_list_changes_requested",
        "submission_list",
        "offer_extendable",
        "onboarding_review_queue",
        "program_list",
    ];
    let mut all = String::new();
    for name in names {
        let text = fixture(&format!("overview__{name}")).to_string();
        // Every fixture carries canaries: what the overview does not show of that read.
        assert!(text.contains("CANARY-"), "{name} has no canary");
        // Invented people only, at addresses nobody has.
        for address in text.split('"').filter(|part| part.contains('@')) {
            assert!(
                address.ends_with("@example.com") || address.ends_with("@example.org"),
                "{name}: {address}"
            );
        }
        all.push_str(&text.to_lowercase());
    }
    for hidden in NEVER_IN_AN_ANSWER {
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is in no fixture, so its absence from an answer proves nothing"
        );
    }
    // The links and the number are inside texts the overview does show: a name, a title, a
    // batch, a skill.
    assert!(all.contains("zoom.us/j/") && all.contains("join.slack.com/t/"));
    assert!(all.contains("98765 43210"));
    // And the fields the staff API itself would have removed are there as well, so that the
    // keep-lists are what holds them back here.
    for field in [
        "\"phone\"",
        "\"location\"",
        "\"notes\"",
        "\"accountid\"",
        "\"mentorid\"",
        "\"useragent\"",
        "\"ip\"",
        "\"resumeattachmentid\"",
        "\"description\"",
        "\"feedback\"",
        "\"pausedreason\"",
        "\"bio\"",
    ] {
        assert!(all.contains(field), "{field}");
    }
}
