//! `list_certificates`: the certificates that were issued, and the check of one number.

use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "list_certificates";
const NUMBER: &str = "OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TEST_NUMBER: &str = "OLENTRA-9f8e7d6c-5b4a-4321-8fed-cba987654321";

const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server \
    could not read. Try again; if it keeps happening, tell an admin.";
const NOT_FOUND_NOTE: &str = "No certificate has this number. A number is matched exactly, \
    capitals included: check it against the certificate.";
const TEST_NOTE: &str = "This certificate was issued to a test account while the internship \
    system was being tried out. It is not a valid certificate and was not earned by anyone.";
const STATUS_NOTE: &str = "The portal's check calls every certificate on record valid that is \
    not a test certificate, whatever its status. Read the status beside it.";

/// A server whose stand-in knows the batches, one page of certificates and one valid number.
/// The fixtures hold what the stored records hold and more: the tool must not pass any of it
/// on, whatever it is sent.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    server
        .staff
        .answer("program.batches", Answer::fixture("program_batches"));
    server.staff.answer(
        "certificate.list",
        Answer::fixture("certificates__certificate_list"),
    );
    server.staff.answer(
        "certificate.verify",
        Answer::fixture("certificates__certificate_verify"),
    );
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (the certificate's own id, the intern record's id and everything else of it,
/// who issued or revoked a certificate, file and image ids, everything of the application but
/// the email, the schedule and the batch), a signed image link, and the Zoom link, the Slack
/// invite and the phone number typed into the names that are shown.
const NEVER_IN_AN_ANSWER: [&str; 12] = [
    "CANARY",
    "HIDDEN",
    "zoom.us",
    "join.slack.com",
    "98765",
    "CERT-",
    "INT-",
    "ACC-",
    "sig=",
    "media.example.com",
    "canary-verify",
    "college",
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

/// The five certificates of the fixture as a list shows them.
fn rows() -> Value {
    json!([
        {
            "number": NUMBER,
            "application_id": "OL-3e4f5061-7890-4234-9678-901234567890",
            "name": "Kabir Das",
            "email": "kabir.das@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            // The intern's own batch; the application still says Batch 2.
            "batch": "Batch 1",
            "schedule": "full_time",
            "issued_on": "2026-12-20",
            "status": "Issued"
        },
        {
            "number": "OLENTRA-2b3c4d5e-6f70-4b8c-9d0e-1f2a3b4c5d6e",
            "application_id": "OL-1c2d3e4f-5678-4012-b456-789012345678",
            "name": "Rohan Mehta",
            "email": "rohan.mehta@example.com",
            "role": "Product Design Intern",
            "role_id": "product-design",
            "batch": "Batch 1",
            "schedule": "part_time",
            "issued_on": "2026-12-20",
            "status": "Issued"
        },
        {
            "number": "OLENTRA-3c4d5e6f-7081-4c9d-8e1f-2a3b4c5d6e7f",
            "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
            "name": "Zoya Khan",
            "email": "zoya.khan@example.com",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "issued_on": "2026-07-15",
            "status": "Revoked"
        },
        {
            "number": "OLENTRA-4d5e6f70-8192-4dae-9f20-3b4c5d6e7f80",
            "application_id": "OL-4f506172-8901-4345-a789-012345678901",
            "name": "Neha Iyer",
            "email": "9234567890@mail.example.org",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "batch": "Batch 1",
            "schedule": "full_time",
            "issued_on": "2026-10-05",
            "status": "Issued"
        },
        {
            "number": "OLENTRA-5e6f7081-92a3-4ebf-8031-4c5d6e7f8091",
            "application_id": "OL-61728394-0123-4567-8901-234567890123",
            "name": "Dev Malhotra (WhatsApp [phone removed])",
            "email": "dev.malhotra@example.com",
            "role": "Product Design Intern, kickoff [link removed]",
            "role_id": "product-design",
            "batch": "Winter cohort (invite [link removed])",
            "schedule": "full_time",
            "issued_on": "2026-10-05",
            "status": "Issued"
        }
    ])
}

/// The breakdowns of the fixture, each with the largest count first.
fn counts() -> Value {
    json!({
        "statuses": [
            { "name": "Issued", "count": 4 },
            { "name": "Revoked", "count": 1 }
        ],
        "roles": [
            { "role_id": "software-engineer", "count": 3 },
            { "role_id": "product-design", "count": 2 }
        ],
        "schedules": [
            { "name": "full_time", "count": 4 },
            { "name": "part_time", "count": 1 }
        ]
    })
}

/// What the portal says about the number of the fixture.
fn verification() -> Value {
    json!({
        "number": NUMBER,
        "found": true,
        "valid": true,
        "name": "Kabir Das (call [phone removed])",
        "role": "Software Engineer Intern, kickoff [link removed]",
        "issued_on": "2026-12-20",
        "status": "Issued"
    })
}

/// A role with these permissions, which the staff API lets call these methods.
fn role(permissions: &[&str], methods: &[&str]) -> Value {
    let mut who = fixture("whoami_reviewer");
    who["staff"]["roleName"] = json!("Certificate desk");
    who["staff"]["permissions"] = json!(permissions);
    who["methods"] = json!(methods);
    who
}

fn tool_access(who: &Value) -> Value {
    who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap_or_else(|| panic!("{TOOL} is not reported: {who}"))
        .clone()
}

/// One row of `certificate.list`, for the tests that need many.
fn certificate(number: usize) -> Value {
    let application_id = format!("OL-00000000-0000-4000-8000-{number:012}");
    json!({
        "id": format!("CERT-CANARY-{number}"),
        "certificateNumber": format!("OLENTRA-00000000-0000-4000-8000-{number:012}"),
        "internId": format!("INT-CANARY-{number}"),
        "applicationId": application_id,
        "recipient": format!("Intern {number}"),
        "program": "Software Engineer Intern",
        "programId": "software-engineer",
        "issuedOn": "2026-12-20",
        "status": "Issued",
        "issuedBy": "ACC-CANARY-issuedBy",
        "fileId": "CANARY-fileId",
        "application": {
            "id": application_id,
            "name": "CANARY-application-name",
            "email": format!("intern{number}@example.com"),
            "college": "CANARY-college",
            "schedule": "full_time",
            "accountId": "ACC-CANARY-accountId",
            "batch": "Batch 1"
        },
        "intern": {
            "id": format!("INT-CANARY-{number}"),
            "applicationId": application_id,
            "status": "CANARY-intern-status",
            "batch": "Batch 1"
        }
    })
}

fn page_of(rows: Vec<Value>, total: usize) -> Answer {
    Answer::data(json!({
        "items": rows,
        "total": total,
        "counts": {
            "statuses": { "Issued": total },
            "programs": { "software-engineer": total },
            "schedules": { "full_time": total }
        },
        "batches": []
    }))
}

// ---------------------------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_lists_the_certificates_of_the_current_batch_and_says_so() {
    let server = server().await;
    let reply = server.call(TOOL, json!({})).await;

    assert_eq!(
        reply.json(),
        json!({
            "certificates": rows(),
            "page": { "page": 1, "page_size": 25, "total": 5, "has_more": false },
            "counts": counts(),
            "filters": { "sort_by": "issued_on", "sort_dir": "desc" },
            "scope": {
                "batch": "Batch 2",
                "batch_was_default": true,
                "batch_basis": "intern's batch",
                "schedule": "all",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, which batch is current, then the list: the last issued first.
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
                "method": "certificate.list",
                "params": {
                    "page": 1,
                    "pageSize": 25,
                    "batch": "Batch 2",
                    "sortField": "issuedOn",
                    "sortDirection": "desc"
                }
            }),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    for arguments in [
        json!({ "batch": "all" }),
        json!({ "verify_number": NUMBER }),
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
async fn every_argument_becomes_the_param_the_staff_api_reads() {
    let server = server().await;
    let reply = server
        .call(
            TOOL,
            json!({
                "search": "  kabir ",
                "status": "Revoked",
                "role_id": " software-engineer ",
                "schedule": "part_time",
                "batch": " Batch 1 ",
                "sort_by": "name",
                "sort_dir": "asc",
                "page": 3,
                "page_size": 50
            }),
        )
        .await;
    assert!(!reply.is_error, "{}", reply.text);

    assert_eq!(
        server.staff.params_of("certificate.list"),
        json!({
            "page": 3,
            "pageSize": 50,
            "batch": "Batch 1",
            "schedule": "part_time",
            "search": "kabir",
            "programId": "software-engineer",
            "status": "Revoked",
            "sortField": "recipient",
            "sortDirection": "asc"
        })
    );
    // With a batch named, nobody had to ask which one is current.
    assert_eq!(server.staff.reads().len(), 1);
    let answer = reply.json();
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 1",
            "batch_was_default": false,
            "batch_basis": "intern's batch",
            "schedule": "part_time",
            "test_mode": false
        })
    );
    assert_eq!(
        answer["filters"],
        json!({
            "search": "kabir",
            "status": "Revoked",
            "role_id": "software-engineer",
            "sort_by": "name",
            "sort_dir": "asc"
        })
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 3, "page_size": 50, "total": 5, "has_more": false })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_value_of_every_choice_is_sent_as_the_portal_spells_it() {
    let server = server().await;
    let cases: Vec<(&str, Value, &str, Value)> = vec![
        ("status", json!("Issued"), "status", json!("Issued")),
        ("status", json!("Revoked"), "status", json!("Revoked")),
        (
            "schedule",
            json!("full_time"),
            "schedule",
            json!("full_time"),
        ),
        (
            "schedule",
            json!("part_time"),
            "schedule",
            json!("part_time"),
        ),
        (
            "sort_by",
            json!("issued_on"),
            "sortField",
            json!("issuedOn"),
        ),
        ("sort_by", json!("name"), "sortField", json!("recipient")),
        ("sort_by", json!("role"), "sortField", json!("program")),
        ("sort_by", json!("status"), "sortField", json!("status")),
        (
            "sort_by",
            json!("number"),
            "sortField",
            json!("certificateNumber"),
        ),
        ("sort_dir", json!("asc"), "sortDirection", json!("asc")),
        ("sort_dir", json!("desc"), "sortDirection", json!("desc")),
    ];
    for (argument, value, param, sent) in cases {
        server.staff.forget();
        let reply = server
            .call(TOOL, json!({ argument: value.clone(), "batch": "all" }))
            .await;
        assert!(!reply.is_error, "{argument}={value}: {}", reply.text);
        assert_eq!(
            server.staff.params_of("certificate.list")[param],
            sent,
            "{argument}={value}"
        );
    }

    // Every batch and every status: neither is sent.
    server.staff.forget();
    let all = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(
        server.staff.params_of("certificate.list"),
        json!({ "page": 1, "pageSize": 25, "sortField": "issuedOn", "sortDirection": "desc" }),
        "\"all\" is no batch"
    );
    assert_eq!(all["scope"]["batch"], "all");

    // A value outside a list is refused by its schema, before the tool runs.
    for (argument, value) in [
        ("status", json!("issued")),
        ("status", json!("Valid")),
        ("schedule", json!("Full-time")),
        ("sort_by", json!("issuedOn")),
        ("sort_by", json!("recipient")),
        ("sort_dir", json!("down")),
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
    let not_a_number = "INVALID_REQUEST: verify_number must be one whole certificate number as \
        printed on the certificate: \"OLENTRA-\" followed by a 36-character id, for example \
        OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d. To look for a certificate by a part of \
        its number, a name or an email, use search.";
    let only_the_check = |name: &str| {
        format!(
            "INVALID_REQUEST: verify_number checks one certificate number and takes no other \
             argument: leave out {name}. To list certificates, leave out verify_number."
        )
    };
    let cases: Vec<(Value, String)> =
        vec![
        (
            json!({ "page_size": 51 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.".to_owned(),
        ),
        (
            json!({ "page_size": 0 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.".to_owned(),
        ),
        (
            json!({ "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.".to_owned(),
        ),
        (
            json!({ "role_id": "Software Engineer" }),
            "INVALID_REQUEST: role_id must be an id: 1 to 120 letters, digits, \"-\" or \"_\", \
             as shown in the rows of the list tools. It is not a name."
                .to_owned(),
        ),
        (
            json!({ "search": "x".repeat(121) }),
            "INVALID_REQUEST: search can be at most 120 characters long; this one has 121. Use \
             a shorter text, for example one name or one word."
                .to_owned(),
        ),
        (
            json!({ "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word."
                .to_owned(),
        ),
        (
            json!({ "batch": "Batch\n1" }),
            "INVALID_REQUEST: batch must be plain text on one line, without tabs, line breaks \
             or other control characters."
                .to_owned(),
        ),
        // A certificate number is checked whole.
        (
            json!({ "verify_number": "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d" }),
            not_a_number.to_owned(),
        ),
        (
            json!({ "verify_number": "OLENTRA-1a2b3c4d" }),
            not_a_number.to_owned(),
        ),
        (
            json!({ "verify_number": "OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5g" }),
            not_a_number.to_owned(),
        ),
        (
            json!({ "verify_number": "OL-3e4f5061-7890-4234-9678-901234567890" }),
            not_a_number.to_owned(),
        ),
        (json!({ "verify_number": "Kabir Das" }), not_a_number.to_owned()),
        (
            json!({ "verify_number": "x".repeat(61) }),
            "INVALID_REQUEST: verify_number can be at most 60 characters long; this one has \
             61. Use a shorter text, for example one name or one word."
                .to_owned(),
        ),
        // And the check of a number is the whole answer.
        (
            json!({ "verify_number": NUMBER, "search": "kabir" }),
            only_the_check("search"),
        ),
        (
            json!({ "verify_number": NUMBER, "status": "Issued" }),
            only_the_check("status"),
        ),
        (
            json!({ "verify_number": NUMBER, "role_id": "software-engineer" }),
            only_the_check("role_id"),
        ),
        (
            json!({ "verify_number": NUMBER, "schedule": "full_time" }),
            only_the_check("schedule"),
        ),
        (
            json!({ "verify_number": NUMBER, "batch": "all" }),
            only_the_check("batch"),
        ),
        (
            json!({ "verify_number": NUMBER, "sort_by": "name" }),
            only_the_check("sort_by"),
        ),
        (
            json!({ "verify_number": NUMBER, "sort_dir": "asc" }),
            only_the_check("sort_dir"),
        ),
        (
            json!({ "verify_number": NUMBER, "page": 1 }),
            only_the_check("page"),
        ),
        (
            json!({ "verify_number": NUMBER, "page_size": 25 }),
            only_the_check("page_size"),
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // What this tool does not have cannot be asked of it. Success stories are not part of it.
    for (arguments, problem) in [
        (json!({ "query": "kabir" }), "unknown field `query`"),
        (json!({ "view": "stories" }), "unknown field `view`"),
        (
            json!({ "program_id": "software-engineer" }),
            "unknown field `program_id`",
        ),
        (
            json!({ "application_id": "OL-1" }),
            "unknown field `application_id`",
        ),
        (json!({ "test_mode": true }), "unknown field `test_mode`"),
        (json!({ "page": "2" }), "invalid type"),
        (json!({ "verify_number": 7 }), "invalid type"),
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

    // A number of blanks was not given.
    let answer = server
        .call(TOOL, json!({ "verify_number": "  ", "batch": "all" }))
        .await
        .json();
    assert_eq!(answer["certificates"], rows());
}

// ---------------------------------------------------------------------------------------------
// The batch rule
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_search_without_a_batch_looks_in_every_batch() {
    let server = server().await;
    let answer = server.call(TOOL, json!({ "search": "kabir" })).await.json();
    let params = server.staff.params_of("certificate.list");
    assert!(params.get("batch").is_none(), "{params}");
    assert_eq!(params["search"], "kabir");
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
            "batch_basis": "intern's batch",
            "schedule": "all",
            "test_mode": false
        })
    );

    // A certificate number is searched like a name: that is how its row is found.
    server.staff.forget();
    let answer = server.call(TOOL, json!({ "search": NUMBER })).await.json();
    assert_eq!(server.staff.params_of("certificate.list")["search"], NUMBER);
    assert_eq!(answer["filters"]["search"], NUMBER);

    // With a batch named, only that batch is read, search or not.
    server.staff.forget();
    let answer = server
        .call(TOOL, json!({ "search": "kabir", "batch": "Batch 1" }))
        .await
        .json();
    assert_eq!(
        server.staff.params_of("certificate.list")["batch"],
        "Batch 1"
    );
    assert_eq!(answer["scope"]["batch"], "Batch 1");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    server.staff.answer(
        "certificate.list",
        Answer::data(json!({
            "items": [],
            "total": 0,
            "counts": { "statuses": {}, "programs": {}, "schedules": {} },
            "batches": []
        })),
    );
    // New applications go to Batch 2, where nobody has finished yet: the certificates are
    // elsewhere.
    let answer = server.call(TOOL, json!({})).await.json();
    assert_eq!(answer["certificates"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [], "roles": [], "schedules": [] })
    );
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 2",
            "batch_was_default": true,
            "batch_basis": "intern's batch",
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

    // A batch that was named and holds nothing.
    let named = server
        .call(TOOL, json!({ "batch": "Winter cohort" }))
        .await
        .json();
    assert_eq!(
        named["scope"]["batch_hint"],
        "Nothing matched in Winter cohort. To look elsewhere, pass batch with one of the names \
         in other_batches, or batch \"all\" for every batch."
    );

    // Every batch was asked for and nothing matched: there is nowhere else to look.
    let everywhere = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_may_not_see_interns_gets_the_certificates_without_the_persons_details() {
    let server = server().await;
    let who = role(
        &["certificates.read"],
        &["program.batches", "certificate.list", "certificate.verify"],
    );
    server.staff.answer(WHOAMI, Answer::data(who));
    let needs_interns = "This needs the interns.read permission.";

    // The staff API takes the application and the intern record off every row for such a
    // role. The stand-in sends them all the same: the tool decides from who the key is, not
    // from what arrives.
    let reply = server.call(TOOL, json!({ "batch": "Batch 1" })).await;
    let answer = reply.json();
    assert_eq!(
        answer["intern_details"],
        json!({ "available": false, "reason": needs_interns })
    );
    let listed = answer["certificates"].as_array().unwrap();
    assert_eq!(listed.len(), 5);
    for (shown, mut whole) in listed.iter().zip(rows().as_array().unwrap().clone()) {
        let row = whole.as_object_mut().unwrap();
        row.remove("email");
        row.remove("batch");
        row.remove("schedule");
        assert_eq!(*shown, whole, "everything but the person's details");
    }
    assert!(!reply.text.contains("@example"), "{}", reply.text);
    // The counts are of the list as a whole and name nobody: they stay.
    assert_eq!(answer["counts"], counts());
    assert_nothing_leaked(&reply);

    // `whoami` says the same about the tool.
    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        tool_access(&who),
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [{ "section": "intern_details", "reason": needs_interns }]
        })
    );

    // With both permissions nothing is held back, and nothing is said about it. (Another
    // server: who a key is stays known for half a minute.)
    let both = role(
        &["certificates.read", "interns.read"],
        &["program.batches", "certificate.list", "certificate.verify"],
    );
    let server = self::server().await;
    server.staff.answer(WHOAMI, Answer::data(both));
    let answer = server
        .call(TOOL, json!({ "batch": "Batch 1" }))
        .await
        .json();
    assert_eq!(answer["certificates"], rows());
    assert!(answer.get("intern_details").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_without_the_permission_is_told_so_and_can_still_check_a_number() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    let needs_read = "This needs the certificates.read permission.";

    let reply = server.call(TOOL, json!({ "search": "kabir" })).await;
    assert_eq!(
        reply.json(),
        json!({
            "certificates": { "available": false, "reason": needs_read },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_eq!(
        server.staff.seen().len(),
        1,
        "who the key is, and nothing else"
    );
    assert!(server.staff.reads().is_empty());

    // The check of one number is the portal's public check: any staff member may ask.
    let reply = server.call(TOOL, json!({ "verify_number": NUMBER })).await;
    assert_eq!(reply.json()["verification"], verification());

    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        tool_access(&who),
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "certificates", "reason": needs_read },
                {
                    "section": "intern_details",
                    "reason": "This needs the certificates.read and interns.read permissions."
                }
            ]
        })
    );

    // A mentor sees interns, and no certificates either.
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        tool_access(&who),
        json!({
            "tool": TOOL,
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "certificates", "reason": needs_read },
                { "section": "intern_details", "reason": needs_read }
            ]
        })
    );

    // A key the staff API does not let check numbers is told so, and nothing is read.
    // (Another server: who a key is stays known for half a minute.)
    let nothing = role(&["overview.read"], &["program.batches"]);
    let server = self::server().await;
    server.staff.answer(WHOAMI, Answer::data(nothing));
    let reply = server.call(TOOL, json!({ "verify_number": NUMBER })).await;
    assert_eq!(
        reply.json(),
        json!({
            "verification": {
                "available": false,
                "reason": "This staff role is not allowed to read this."
            },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert!(server.staff.reads().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_lists_test_certificates_and_checks_only_those() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    let listed = server.call(TOOL, json!({})).await.json();
    assert_eq!(listed["scope"]["test_mode"], true);
    assert_eq!(listed["scope"]["batch"], "Batch 2");
    assert_eq!(listed["certificates"], rows());
    // The key decides: no argument and no param says "test mode".
    let params = server.staff.params_of("certificate.list");
    assert!(params.get("testMode").is_none(), "{params}");

    // A test certificate: on record, and never valid.
    server.staff.answer(
        "certificate.verify",
        Answer::fixture("certificates__certificate_verify_test"),
    );
    let reply = server
        .call(TOOL, json!({ "verify_number": TEST_NUMBER }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "verification": {
                "number": TEST_NUMBER,
                "found": true,
                "valid": false,
                "test_certificate": true,
                "name": "Test Intern One",
                "role": "Software Engineer Intern",
                "issued_on": "2026-12-22",
                "note": TEST_NOTE
            },
            "scope": { "test_mode": true },
            "truncated": false
        })
    );

    // A real certificate: the staff API refuses to tell a Test-mode key anything about it, and
    // the answer says so in the place of the check.
    let not_test = "A Test-mode key opens test accounts and their records only. Check the id, \
        or use a regular key for real records.";
    server.staff.answer(
        "certificate.verify",
        Answer::refusal(403, "TEST_SCOPE", not_test),
    );
    let reply = server.call(TOOL, json!({ "verify_number": NUMBER })).await;
    assert_eq!(
        reply.json(),
        json!({
            "verification": {
                "available": false,
                "reason": format!("TEST_SCOPE: {not_test}")
            },
            "scope": { "test_mode": true },
            "truncated": false
        })
    );
    assert!(!reply.text.contains("Kabir"), "{}", reply.text);

    let who = server.call("whoami", json!({})).await.json();
    assert_eq!(
        tool_access(&who),
        json!({ "tool": TOOL, "availability": "available" })
    );
}

// ---------------------------------------------------------------------------------------------
// The check of one number
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_a_number_it_answers_what_the_portal_says_about_that_certificate() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "verify_number": format!("  {NUMBER} ") }))
        .await;
    assert_eq!(
        reply.json(),
        json!({
            "verification": verification(),
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, then the one read. A number has no batch, so nobody asks for one.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].path, "/staff/v1/batch");
    assert_eq!(
        seen[1].calls(),
        [json!({ "method": "certificate.verify", "params": { "number": NUMBER } })]
    );

    // A number nobody has: the portal answers nothing but "not valid".
    server.staff.answer(
        "certificate.verify",
        Answer::data(json!({ "valid": false })),
    );
    let other = "OLENTRA-0f0e0d0c-0b0a-4908-8706-050403020100";
    let answer = server
        .call(TOOL, json!({ "verify_number": other }))
        .await
        .json();
    assert_eq!(
        answer["verification"],
        json!({ "number": other, "found": false, "valid": false, "note": NOT_FOUND_NOTE })
    );

    // A test certificate checked with a regular key.
    server.staff.answer(
        "certificate.verify",
        Answer::fixture("certificates__certificate_verify_test"),
    );
    let answer = server
        .call(TOOL, json!({ "verify_number": TEST_NUMBER }))
        .await
        .json();
    assert_eq!(answer["verification"]["found"], true);
    assert_eq!(answer["verification"]["valid"], false);
    assert_eq!(answer["verification"]["test_certificate"], true);
    assert_eq!(answer["verification"]["note"], TEST_NOTE);
    assert_eq!(answer["scope"], json!({ "test_mode": false }));

    // The portal calls a revoked certificate valid. Both are said, and what that means.
    let mut revoked = fixture("certificates__certificate_verify");
    revoked["status"] = json!("Revoked");
    server
        .staff
        .answer("certificate.verify", Answer::data(revoked));
    let answer = server
        .call(TOOL, json!({ "verify_number": NUMBER }))
        .await
        .json();
    let mut expected = verification();
    expected["status"] = json!("Revoked");
    expected["note"] = json!(STATUS_NOTE);
    assert_eq!(answer["verification"], expected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_check_that_could_not_be_made_says_so_and_is_never_not_valid() {
    let server = server().await;
    let check = json!({ "verify_number": NUMBER });
    let in_place = |reason: &str| {
        json!({
            "verification": { "available": false, "reason": reason },
            "scope": { "test_mode": false },
            "truncated": false
        })
    };

    // A read that failed.
    server.staff.answer(
        "certificate.verify",
        Answer::refusal(
            503,
            "SERVICE_UNAVAILABLE",
            "The internship database is temporarily unavailable. Please retry.",
        ),
    );
    assert_eq!(
        server.call(TOOL, check.clone()).await.json(),
        in_place(
            "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please \
             retry."
        )
    );

    // A reply that does not say whether the number is valid.
    for data in [
        json!({}),
        json!({ "valid": "yes", "recipient": "Kabir Das" }),
        json!({ "recipient": "Kabir Das", "status": "Issued" }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("certificate.verify", Answer::data(data.clone()));
        let reply = server.call(TOOL, check.clone()).await;
        assert_eq!(reply.json(), in_place(UNREADABLE), "{data}");
        assert!(!reply.text.contains("Kabir"), "{data}: {}", reply.text);
    }

    // What the reply does say is passed on, and what it does not say is left out.
    server.staff.answer(
        "certificate.verify",
        Answer::data(json!({ "valid": true, "recipient": 42, "issuedOn": ["2026-12-20"] })),
    );
    assert_eq!(
        server.call(TOOL, check.clone()).await.json()["verification"],
        json!({ "number": NUMBER, "found": true, "valid": true })
    );

    // The request refused as a whole: the staff API's sentence, and no part of an answer.
    server.staff.answer(
        "/batch",
        Answer::refusal(
            429,
            "RATE_LIMITED",
            "This key has used its 300 reads for this minute. Wait a minute, then retry.",
        ),
    );
    assert_eq!(
        server.call(TOOL, check).await.error(),
        "RATE_LIMITED: This key has used its 300 reads for this minute. Wait a minute, then \
         retry."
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
             role_id, schedule, batch or search.",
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
        server.staff.answer("certificate.list", answer);
        let reply = server.call(TOOL, json!({ "batch": "all" })).await;
        assert_eq!(reply.error(), expected);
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
        json!({ "items": [], "total": "none" }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("certificate.list", Answer::data(data.clone()));
        let reply = server.call(TOOL, json!({ "batch": "all" })).await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }

    // Without its counts the list still stands, and the counts are not passed off as zero.
    let mut list = fixture("certificates__certificate_list");
    list.as_object_mut().unwrap().remove("counts");
    server.staff.answer("certificate.list", Answer::data(list));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(answer["certificates"], rows());
    assert_eq!(
        answer["counts"],
        json!({ "available": false, "reason": UNREADABLE })
    );
    // One breakdown of the three: that one, and nothing made up for the others.
    let mut list = fixture("certificates__certificate_list");
    list["counts"] = json!({ "statuses": { "Issued": 4 }, "programs": "many" });
    server.staff.answer("certificate.list", Answer::data(list));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(
        answer["counts"],
        json!({ "statuses": [{ "name": "Issued", "count": 4 }] })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = server().await;
    let mut list = fixture("certificates__certificate_list");
    list["items"][0]["application"] = json!("kabir.das@example.com");
    list["items"][0]["intern"] = json!(["Batch 1"]);
    list["items"][0]["issuedOn"] = json!(20261220);
    list["items"][1]["certificateNumber"] = json!(2);
    list["items"][1]["intern"]["batch"] = json!(1);
    list["items"][2] = json!("not a row");
    list["items"][3]["application"]["email"] = json!({ "address": "neha@example.com" });
    list["counts"]["programs"] = json!({ "software-engineer": 3, "product-design": "two" });
    server.staff.answer("certificate.list", Answer::data(list));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let listed = answer["certificates"].as_array().unwrap();
    assert_eq!(listed.len(), 4, "what is not a row is not a row");
    assert_eq!(
        listed[0],
        json!({
            "number": NUMBER,
            "application_id": "OL-3e4f5061-7890-4234-9678-901234567890",
            "name": "Kabir Das",
            "role": "Software Engineer Intern",
            "role_id": "software-engineer",
            "status": "Issued"
        }),
        "no email, batch, schedule and day are left out, not written as none"
    );
    assert!(listed[1].get("number").is_none());
    // An intern record whose batch cannot be read: the application's batch stands in.
    assert_eq!(listed[1]["batch"], "Batch 1");
    assert!(listed[2].get("email").is_none());
    assert_eq!(listed[2]["schedule"], "full_time");
    assert_eq!(
        answer["counts"]["roles"],
        json!([{ "role_id": "software-engineer", "count": 3 }])
    );
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_email_address_is_shown_whole_whatever_it_is_made_of() {
    let server = server().await;
    let addresses = [
        "9876543210@example.com",
        "ravi.9876543210@example.com",
        "9234567890@mail.example.org",
        "ravi+919876543210@example.com",
        "not-a-real-mailbox@zoom.us",
    ];
    let mut rows: Vec<Value> = addresses
        .iter()
        .enumerate()
        .map(|(number, address)| {
            let mut row = certificate(number);
            row["application"]["email"] = json!(address);
            row["recipient"] = json!("Meera Nair, desk 98765 43210");
            row
        })
        .collect();
    // What is not one address is scrubbed like any text.
    let mut odd = certificate(9);
    odd["application"]["email"] = json!("ring 9876543210 or write to asha@example.com");
    rows.push(odd);
    server.staff.answer("certificate.list", page_of(rows, 6));

    let reply = server.call(TOOL, json!({ "batch": "all" })).await;
    let answer = reply.json();
    let shown: Vec<&str> = answer["certificates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["email"].as_str().unwrap())
        .collect();
    assert_eq!(shown[..5], addresses);
    assert_eq!(
        shown[5],
        "ring [phone removed] or write to asha@example.com"
    );
    // The name beside it is free text, and its number is masked as always. A certificate
    // number is no phone number, however many digits it has.
    assert_eq!(
        answer["certificates"][0]["name"],
        "Meera Nair, desk [phone removed]"
    );
    assert_eq!(
        answer["certificates"][5]["number"],
        "OLENTRA-00000000-0000-4000-8000-000000000009"
    );
    assert!(!reply.text.contains("98765 43210"), "{}", reply.text);
    assert_eq!(olentra_admin_mcp::scrub::tripwire(&answer), Ok(()));
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole_and_fifty_of_long_text_are_cut_to_fit() {
    let server = server().await;
    let ordinary: Vec<Value> = (0..50).map(certificate).collect();
    server
        .staff
        .answer("certificate.list", page_of(ordinary, 50));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["certificates"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    // The largest page there is, under the size an answer aims for.
    assert!(
        reply.text.len() < olentra_admin_mcp::shape::TARGET_BYTES * 3 / 4,
        "{} bytes for 50 rows",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // Every name as long as its field allows, in a script of three bytes a character.
    let long: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = certificate(number);
            row["recipient"] = json!("नाम ".repeat(100));
            row["program"] = json!("भूमिका ".repeat(60));
            row["intern"]["batch"] = json!("बैच ".repeat(100));
            row
        })
        .collect();
    server.staff.answer("certificate.list", page_of(long, 50));
    let reply = server
        .call(TOOL, json!({ "batch": "all", "page_size": 50 }))
        .await;
    assert!(
        reply.text.len() <= olentra_admin_mcp::shape::HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["certificates"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Narrow the list with \
             status, role_id, schedule, batch or search."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    // The rows that are there are whole, and each text was cut between characters.
    let name = answer["certificates"][0]["name"].as_str().unwrap();
    assert!(
        name.ends_with(olentra_admin_mcp::shape::CUT_MARKER),
        "{name}"
    );
    assert_eq!(
        answer["certificates"][kept - 1]["number"],
        format!("OLENTRA-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_eq!(
        answer["certificates"][kept - 1]["email"],
        format!("intern{}@example.com", kept - 1)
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

    assert_eq!(
        tool["title"],
        "Internship certificates, and whether a number is valid"
    );
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Certificates page: "));
    for said in [
        "Returns one row per certificate",
        "application_id",
        "with interns.read the person's email, batch and schedule",
        "counts per status, role and schedule",
        "search looks in the name, the number, the role's name and the email",
        "With verify_number it instead checks one certificate number",
        "valid, a test certificate or unknown",
        "Batch is the intern's batch",
        "which often has no certificates yet, or every batch with search",
        "never returns file ids or image links",
        "list_interns with eligible_for_certificate",
        "Needs the certificates.read permission; checking a number needs none",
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
            "role_id",
            "schedule",
            "search",
            "sort_by",
            "sort_dir",
            "status",
            "verify_number"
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
        json!({ "type": "string", "enum": ["Issued", "Revoked"] })
    );
    assert_eq!(
        without_description("schedule"),
        json!({ "type": "string", "enum": ["full_time", "part_time"] })
    );
    assert_eq!(
        without_description("sort_by"),
        json!({ "type": "string", "enum": ["issued_on", "name", "role", "status", "number"] })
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
    for text in ["batch", "role_id", "search", "verify_number"] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // The batch rule is said where the batch is chosen, and what a check answers where the
    // number is given.
    let batch = properties["batch"]["description"].as_str().unwrap();
    assert!(
        batch.contains("every batch when search is given")
            && batch.contains("which often has no certificates yet")
            && batch.contains("or their application's when the record has none"),
        "{batch}"
    );
    let verify = properties["verify_number"]["description"].as_str().unwrap();
    for said in [
        "\"OLENTRA-\" followed by a 36-character id",
        "takes no other argument",
        "It needs no permission",
        "pass the number as search instead",
    ] {
        assert!(verify.contains(said), "{said}: {verify}");
    }
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let list = fixture("certificates__certificate_list").to_string();
    let valid = fixture("certificates__certificate_verify").to_string();
    let test = fixture("certificates__certificate_verify_test").to_string();
    let all = format!("{list}\n{valid}\n{test}").to_lowercase();
    for hidden in NEVER_IN_AN_ANSWER {
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in a fixture, so its absence from an answer proves nothing"
        );
    }
    for (name, text) in [("the list", &list), ("the valid number", &valid)] {
        assert!(text.contains("CANARY"), "{name} has no canary");
        assert!(text.contains("\"fileId\""), "{name} has no file id");
        assert!(text.contains("?sig="), "{name} has no signed image link");
        assert!(text.contains("98765"), "{name} hides no phone number");
        assert!(text.contains("zoom.us/j/"), "{name} hides no meeting link");
    }
    assert!(list.contains("join.slack.com/t/"));
    for field in [
        "\"internId\"",
        "\"issuedBy\"",
        "\"revokedBy\"",
        "\"coverImageId\"",
        "\"accountId\"",
        "\"avatarColor\"",
    ] {
        assert!(list.contains(field), "{field}");
    }
    assert!(test.contains("CANARY"));
}
