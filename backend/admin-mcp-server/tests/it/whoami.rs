//! The `whoami` tool.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, WHOAMI, fixture, http_client, json_reply};

fn tool<'a>(answer: &'a Value, name: &str) -> &'a Value {
    answer["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == name)
        .unwrap_or_else(|| panic!("{name} is not reported: {answer}"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_admin_sees_who_they_are_and_that_every_tool_is_available() {
    let server = TestServer::start().await;
    let reply = server.call("whoami", json!({})).await;
    let mut answer = reply.json();

    // Every tool is reported, and for an admin with a regular key every tool is available.
    // (Compared with what `tools/list` serves, so a new tool is covered without a change here.)
    let reported: Vec<Value> = answer["tools"].as_array().unwrap().clone();
    assert!(reported.len() >= 2, "{reported:?}");
    assert_eq!(
        reported[0],
        json!({ "tool": "whoami", "availability": "available" })
    );
    for tool in &reported {
        assert_eq!(
            *tool,
            json!({ "tool": tool["tool"], "availability": "available" }),
        );
    }
    let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });
    let response = server
        .post_legacy(&http_client(), &list)
        .send()
        .await
        .unwrap();
    let served = json_reply(response, 200).await;
    let mut served: Vec<String> = served["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .filter(|name| !name.starts_with("spike_"))
        .collect();
    served.sort();
    let mut reported: Vec<String> = reported
        .iter()
        .map(|tool| tool["tool"].as_str().unwrap().to_owned())
        .collect();
    reported.sort();
    assert_eq!(
        reported, served,
        "whoami reports exactly the tools that are served"
    );

    // Everything else, exactly.
    answer.as_object_mut().unwrap().remove("tools");
    assert_eq!(
        answer,
        json!({
            "staff": {
                "name": "Meera Nair",
                "role": "admin",
                "role_name": "Admin",
                "admin": true,
                "mentoring": false,
                "permissions": []
            },
            "key": {
                "label": "Admin laptop",
                "scope": "real",
                "read_only": true,
                "expires_at": "2027-01-24T06:30:00.000Z",
                "expires_in_days": 30
            },
            "today": "2026-12-25",
            "time_zone": "Asia/Kolkata (UTC+05:30)",
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    // The key's own id, the list of backend methods and the limits are not passed on.
    for kept_back in ["STK-", "limits", "maxBatch", "methods", "application.list"] {
        assert!(
            !reply.text.contains(kept_back),
            "{kept_back}: {}",
            reply.text
        );
    }

    // One request, and it is the one for the key itself.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 1);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = TestServer::start().await;
    let older = server.call("whoami", json!({})).await;
    let newer = server.call_modern("whoami", json!({})).await;
    assert_eq!(older.json(), newer.json());
    assert_eq!(older.text, newer.text);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_is_told_which_tools_it_cannot_use_and_why() {
    let server = TestServer::start().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let answer = server.call("whoami", json!({})).await.json();

    assert_eq!(answer["staff"]["name"], "Ishaan Rao");
    assert_eq!(answer["staff"]["role_name"], "Mentor");
    assert_eq!(answer["staff"]["admin"], false);
    assert_eq!(answer["staff"]["mentoring"], true);
    assert_eq!(
        answer["staff"]["permissions"],
        json!([
            "interns.read",
            "tasks.read",
            "submissions.read",
            "projects.read"
        ])
    );
    assert_eq!(
        *tool(&answer, "whoami"),
        json!({ "tool": "whoami", "availability": "available" })
    );
    assert_eq!(
        *tool(&answer, "search_applications"),
        json!({
            "tool": "search_applications",
            "availability": "unavailable",
            "reason": "This needs the applications.read permission."
        })
    );
    // A mentor may list interns, with their projects.
    assert_eq!(
        *tool(&answer, "list_interns"),
        json!({ "tool": "list_interns", "availability": "available" })
    );
    // Nothing of one applicant is theirs to see. The parts differ in what they would need, so
    // each says its own.
    let applicant = tool(&answer, "get_applicant");
    assert_eq!(applicant["availability"], "unavailable");
    assert!(applicant.get("reason").is_none(), "{applicant}");
    let sections: Vec<(&str, &str)> = applicant["unavailable_sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|part| {
            (
                part["section"].as_str().unwrap(),
                part["reason"].as_str().unwrap(),
            )
        })
        .collect();
    let read = "This needs the applications.read permission.";
    let admin = "This needs the admin role.";
    assert_eq!(
        sections,
        [
            ("profile", read),
            ("status", read),
            ("timeline", read),
            ("reviews", read),
            ("ai_review", read),
            ("assignment", read),
            ("offer", admin),
            ("onboarding", admin),
            ("emails", read),
            (
                "resume",
                "This needs the resumes.read or interns.resumes permission."
            ),
            ("contact", read),
            ("notes", read),
        ]
    );
    // The tools are reported in the order they were added to the server.
    let names: Vec<&str> = answer["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["tool"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "whoami",
            "search_applications",
            "get_applicant",
            "list_interns",
            "get_dashboard_overview",
            "search_emails",
            "list_offers",
            "list_followups",
            "list_assignment_submissions",
            "get_roles_and_setup",
            "list_certificates",
            "get_intern_work",
            "find_interns_needing_work",
            "list_intern_projects",
            "list_tasks_and_handins",
            "list_teams",
            "get_attendance",
            "get_warnings_and_standing",
            "find_portal_actions",
            "prepare_change",
            "look_up_more"
        ]
    );

    // The key expires on the evening of 31 December in India: six days from the 25th.
    assert_eq!(answer["key"]["expires_at"], "2026-12-31T18:29:59.000Z");
    assert_eq!(answer["key"]["expires_in_days"], 6);

    // A role that has the permission can use the tool.
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let answer = server.call("whoami", json!({})).await.json();
    assert_eq!(
        tool(&answer, "search_applications")["availability"],
        "available"
    );
    // A reviewer sees one applicant without the three parts that need more, and no interns.
    assert_eq!(
        tool(&answer, "get_applicant")["availability"],
        "partly_available"
    );
    assert_eq!(
        *tool(&answer, "list_interns"),
        json!({
            "tool": "list_interns",
            "availability": "unavailable",
            "unavailable_sections": [
                { "section": "interns", "reason": "This needs the interns.read permission." },
                { "section": "projects", "reason": "This needs the projects.read permission." }
            ]
        })
    );
    // No expiry was told: said as such, and no number of days is made up.
    assert_eq!(answer["key"]["expires_at"], Value::Null);
    assert!(answer["key"].get("expires_in_days").is_none(), "{answer}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_method_the_staff_api_does_not_list_for_the_key_makes_the_tool_unavailable() {
    let server = TestServer::start().await;
    // The permission is there, but the staff API's own list of what this key may call is the
    // last word (its policy can have a rule this server's table does not know).
    let mut who = fixture("whoami_reviewer");
    who["methods"] = json!(["program.batches", "application.get"]);
    server.staff.answer(WHOAMI, Answer::data(who));
    let answer = server.call("whoami", json!({})).await.json();
    assert_eq!(
        *tool(&answer, "search_applications"),
        json!({
            "tool": "search_applications",
            "availability": "unavailable",
            "reason": "This staff role is not allowed to read this."
        })
    );

    // And the tool itself then reads nothing.
    server.staff.forget();
    let search = server.call("search_applications", json!({})).await.json();
    assert_eq!(
        search["applications"],
        json!({ "available": false, "reason": "This staff role is not allowed to read this." })
    );
    assert!(server.staff.reads().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_says_so() {
    let server = TestServer::start().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let answer = server.call("whoami", json!({})).await.json();
    assert_eq!(answer["key"]["scope"], "test");
    assert_eq!(answer["key"]["label"], "End-to-end test");
    assert_eq!(answer["scope"], json!({ "test_mode": true }));
    // An admin's Test-mode key reaches every part of the tools there are so far: each of their
    // reads has a view that is limited to test accounts.
    for name in ["search_applications", "get_applicant", "list_interns"] {
        assert_eq!(tool(&answer, name)["availability"], "available", "{name}");
    }

    // A scope this server does not know is treated as Test mode, never as real data.
    let mut odd = fixture("whoami_test_key");
    odd["key"]["scope"] = json!("sandbox");
    server.staff.answer(WHOAMI, Answer::data(odd));
    let answer = server.call("whoami", json!({})).await.json();
    assert_eq!(answer["key"]["scope"], "sandbox");
    assert_eq!(answer["scope"]["test_mode"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_whoami_this_server_cannot_rely_on_is_an_error_not_a_guess() {
    let server = TestServer::start().await;
    let unreadable = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
        not read. Try again; if it keeps happening, tell an admin.";

    for missing in [
        "/staff/admin",
        "/staff/permissions",
        "/methods",
        "/key/scope",
    ] {
        let mut who = fixture("whoami_admin");
        let (parent, field) = missing.rsplit_once('/').unwrap();
        let holder = if parent.is_empty() {
            &mut who
        } else {
            who.pointer_mut(parent).unwrap()
        };
        holder.as_object_mut().unwrap().remove(field);
        server.staff.answer(WHOAMI, Answer::data(who));
        assert_eq!(
            server.call("whoami", json!({})).await.error(),
            unreadable,
            "{missing} is missing"
        );
        // The tools that decide from whoami fail the same way, before reading anything.
        assert_eq!(
            server.call("search_applications", json!({})).await.error(),
            unreadable,
            "{missing} is missing"
        );
    }
    assert!(server.staff.reads().is_empty());

    for not_an_object in [json!(null), json!([]), json!("admin")] {
        server
            .staff
            .answer(WHOAMI, Answer::data(not_an_object.clone()));
        assert_eq!(
            server.call("whoami", json!({})).await.error(),
            unreadable,
            "{not_an_object}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn free_text_in_whoami_is_scrubbed_like_any_other() {
    let server = TestServer::start().await;
    let mut who = fixture("whoami_admin");
    who["key"]["label"] =
        json!("standup https://zoom.us/j/98765432101?pwd=abc or call +91 98765 43210");
    who["staff"]["name"] = json!("Meera Nair");
    who["staff"]["roleName"] = json!("नमस्ते ".repeat(100));
    server.staff.answer(WHOAMI, Answer::data(who));

    let reply = server.call("whoami", json!({})).await;
    let answer = reply.json();
    assert_eq!(
        answer["key"]["label"],
        "standup [link removed] or call [phone removed]"
    );
    assert!(
        !reply.text.contains("zoom") && !reply.text.contains("98765"),
        "{}",
        reply.text
    );
    // A name is cut after 120 characters, between two characters and never inside one.
    let kept: String = "नमस्ते ".repeat(100).chars().take(120).collect();
    assert_eq!(
        answer["staff"]["role_name"],
        format!("{}… [cut]", kept.trim_end())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn whoami_takes_no_arguments() {
    let server = TestServer::start().await;
    // An argument it does not have is simply not looked at: the tool has no input struct.
    let reply = server.call("whoami", json!({ "anything": 1 })).await;
    assert_eq!(reply.json()["staff"]["name"], "Meera Nair");
}
