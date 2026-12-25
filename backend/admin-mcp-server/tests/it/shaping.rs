//! Shaping as it shows in what a tool answers: lenient reading, cutting on a character
//! boundary, the byte budget, the scrub of every kind of link and of phone numbers, and the
//! tripwire.
//!
//! The pieces have unit tests of their own (`src/shape.rs`, `src/scrub.rs`,
//! `src/tools/common.rs`); here they are driven through a real tool, with a staff API reply
//! built for the purpose.

use olentra_admin_mcp::{
    scrub::{
        self, ACCESS_REMOVED, LINK_HOSTS, LINK_PLACES, LINK_REMOVED, NEVER_NAMES, PHONE_REMOVED,
        SECRET_PARAMS,
    },
    shape::{CUT_MARKER, HARD_CAP_BYTES, TARGET_BYTES},
};
use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, fixture};

const TOOL: &str = "search_applications";

/// Lists whatever `rows` are, through the real tool.
async fn listed(rows: Vec<Value>) -> ToolReply {
    let server = TestServer::start().await;
    listed_on(&server, rows, json!({ "batch": "all", "page_size": 50 })).await
}

async fn listed_on(server: &TestServer, rows: Vec<Value>, arguments: Value) -> ToolReply {
    let total = rows.len();
    server.staff.answer(
        "application.list",
        Answer::data(json!({ "items": rows, "total": total, "page": 1, "pageSize": 50 })),
    );
    server.call(TOOL, arguments).await
}

/// An application id like the portal makes them, different for each number.
fn id(number: usize) -> String {
    format!("OL-{number:08x}-aaaa-4bbb-8ccc-dddddddddddd")
}

// ---------------------------------------------------------------------------------------------
// Lenient reading
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_field_of_the_wrong_type_is_left_out_and_the_rest_is_still_answered() {
    let server = TestServer::start().await;
    server
        .staff
        .answer("application.list", Answer::fixture("application_list_odd"));
    let reply = server.call(TOOL, json!({ "batch": "all" })).await;

    assert_eq!(
        reply.json(),
        json!({
            "applications": [
                {
                    // Almost every field of this row had another type than the portal sends.
                    "application_id": "OL-4f506172-8901-4345-a789-012345678901",
                    "name": "नेहा शर्मा",
                    "status": "Applied",
                    "batch": "Batch 2"
                },
                // Four things in the list were not applications at all: they are skipped.
                {
                    "application_id": "OL-50617283-9012-4456-b890-123456789012",
                    "name": "Farhan Ali",
                    "email": "farhan.ali@example.com",
                    "role": "Data Analyst Intern",
                    "role_id": "data-analyst",
                    "status": "Under Review",
                    // The two entries that are text; the number, the null, the object and the
                    // list between them are not skills.
                    "skills": ["SQL", "Power BI"],
                    "ai_score": 6.0,
                    "reviewer_score_count": 3,
                    "duplicate_count": 1,
                    "offer_reminder": { "last_reminder_at": "2026-12-24T04:00:00.000Z" }
                }
            ],
            "page": { "page": 1, "page_size": 20, "total": 2, "has_more": false },
            "scope": {
                "batch": "all",
                "batch_was_default": false,
                "batch_basis": "application batch",
                "schedule": "all",
                "test_mode": false
            },
            "score_scales": {
                "ai_score": "0 to 10",
                "reviewer_score": "0 to 5 (the average of the reviewers' scores)"
            },
            "truncated": false
        })
    );
    // Nothing of a wrong-typed value was passed on in another form.
    for dropped in [
        "8.4",
        "high",
        "React",
        "Excel",
        "2026-12-28",
        "20261220",
        "OL-dddddddd",
    ] {
        assert!(!reply.text.contains(dropped), "{dropped}: {}", reply.text);
    }
}

// ---------------------------------------------------------------------------------------------
// Cutting text
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_text_is_cut_between_characters_whatever_the_script() {
    // Two, three and four bytes a character, and an emoji made of several code points.
    let scripts = [("é", 2), ("न", 3), ("語", 3), ("😀", 4), ("👩‍💻", 11)];
    let rows: Vec<Value> = scripts
        .iter()
        .enumerate()
        .map(|(number, (character, _))| {
            json!({
                "id": id(number),
                "name": character.repeat(500),
                "college": format!("x{}", character.repeat(400)),
                "status": "Applied"
            })
        })
        .collect();
    let reply = listed(rows).await;
    let answer = reply.json(); // it parses: no character was cut in half

    for (number, (character, bytes)) in scripts.iter().enumerate() {
        assert_eq!(character.len(), *bytes);
        let row = &answer["applications"][number];
        for (field, limit) in [("name", 120), ("college", 160)] {
            let text = row[field].as_str().unwrap();
            let kept = text
                .strip_suffix(CUT_MARKER)
                .unwrap_or_else(|| panic!("{field} of {character} was not marked as cut: {text}"));
            assert_eq!(kept.chars().count(), limit, "{field} of {character}");
            // Everything that is left is the text it was, from its start.
            let original = if field == "name" {
                character.repeat(500)
            } else {
                format!("x{}", character.repeat(400))
            };
            assert!(original.starts_with(kept), "{field} of {character}: {kept}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_text_within_its_length_is_not_touched() {
    let reply = listed(vec![json!({
        "id": id(1),
        "name": "न".repeat(120),
        "college": "Example Institute of Technology",
        "skills": (0..8).map(|n| format!("skill {n}")).collect::<Vec<_>>()
    })])
    .await;
    let row = &reply.json()["applications"][0];
    assert_eq!(row["name"], "न".repeat(120));
    assert_eq!(row["college"], "Example Institute of Technology");
    assert_eq!(row["skills"].as_array().unwrap().len(), 8);
    assert!(
        row.get("more_skills").is_none(),
        "eight skills are all shown"
    );
    assert!(!reply.text.contains(CUT_MARKER));
}

// ---------------------------------------------------------------------------------------------
// The byte budget
// ---------------------------------------------------------------------------------------------

/// Fifty applications, each field as long as a person could make it.
fn fifty_rows_of_long_text() -> Vec<Value> {
    (0..50)
        .map(|number| {
            json!({
                "id": id(number),
                "name": format!("{number} {}", "नाम ".repeat(200)),
                "email": format!("{}@example.com", "a".repeat(300)),
                "program": "Software Engineer Intern ".repeat(40),
                "programId": "software-engineer",
                "schedule": "full_time",
                "batch": "Batch 2 ".repeat(40),
                "status": "Under Review",
                "appliedOn": "2026-12-01",
                "statusChangedOn": "2026-12-10T09:15:00.000Z",
                "college": "विश्वविद्यालय ".repeat(100),
                "skills": (0..30).map(|n| format!("{n} {}", "कौशल ".repeat(20))).collect::<Vec<_>>(),
                "bio": "CANARY-bio ".repeat(200),
                "notes": (0..10).map(|_| json!({ "text": "CANARY-note ".repeat(50) })).collect::<Vec<_>>(),
                "aiScore": 8.4,
                "aiRecommendation": "Strongly recommended",
                "aiReviewStatus": "done",
                "score": 4.5,
                "scoreCount": 2,
                "assignedToName": "Kabir Sethi ".repeat(50),
                "bookmarked": true,
                "hasVideo": true,
                "hasResume": true,
                "possibleDuplicates": [id(900), id(901)],
                "offerReminder": { "expiresOn": "2026-12-28T12:30:00.000Z", "covered": false, "lastQueuedAt": null }
            })
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_rows_of_long_text_stay_under_the_cap_and_say_what_was_left_out() {
    let rows = fifty_rows_of_long_text();
    // About a megabyte from the staff API: large, and still within what it may send.
    let upstream_bytes = json!({ "items": rows }).to_string().len();
    assert!(
        (500_000..2_000_000).contains(&upstream_bytes),
        "the staff API's reply: {upstream_bytes} bytes"
    );

    let reply = listed(rows).await;
    assert!(
        reply.text.len() <= HARD_CAP_BYTES,
        "{} bytes is over the cap of {HARD_CAP_BYTES}",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["applications"].as_array().unwrap().len();
    assert!((10..50).contains(&kept), "{kept} rows were kept");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again with \
             page_size {kept} or less to page through all of them. Narrow the search with \
             status, role_id, schedule, batch or search."
        )
    );
    // The rows that are there are the first ones, whole and in order.
    for (number, row) in answer["applications"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        assert_eq!(row["application_id"], id(number));
        assert!(
            row["name"]
                .as_str()
                .unwrap()
                .starts_with(&format!("{number} "))
        );
        assert_eq!(row["skills"].as_array().unwrap().len(), 8);
        assert_eq!(row["more_skills"], 22);
        assert_eq!(row["duplicate_count"], 2);
    }
    // There is more to ask for, although by the numbers this was the only page.
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 50, "total": 50, "has_more": true })
    );
    // As much as fits was returned: the answer is in the upper half of what is allowed.
    assert!(reply.text.len() > TARGET_BYTES, "{}", reply.text.len());
    assert!(
        !reply.text.contains("CANARY"),
        "a bio or a note got through"
    );
    assert_eq!(scrub::tripwire(&answer), Ok(()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fifty_ordinary_rows_fit_whole() {
    // The three hand-written rows, repeated with ids of their own: what a full page looks like.
    let ordinary = fixture("application_list")["items"]
        .as_array()
        .unwrap()
        .clone();
    let rows: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = ordinary[number % ordinary.len()].clone();
            row["id"] = json!(id(number));
            row
        })
        .collect();
    let reply = listed(rows).await;
    let answer = reply.json();

    assert_eq!(answer["applications"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    assert!(answer.get("narrow_by").is_none());
    assert_eq!(answer["page"]["has_more"], false);
    // The largest page there is comes to about 27 KB with these rows (a third of them carry
    // everything a row can carry): a little over the target, far under the cap. The default
    // page of 20 is the next test.
    assert!(
        (TARGET_BYTES / 2..32 * 1024).contains(&reply.text.len()),
        "a full page of ordinary rows is {} bytes",
        reply.text.len()
    );
    assert!(reply.text.len() < HARD_CAP_BYTES);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_default_page_is_far_below_the_target() {
    let ordinary = fixture("application_list")["items"]
        .as_array()
        .unwrap()
        .clone();
    let rows: Vec<Value> = (0..20)
        .map(|number| {
            let mut row = ordinary[number % ordinary.len()].clone();
            row["id"] = json!(id(number));
            row
        })
        .collect();
    let server = TestServer::start().await;
    let reply = listed_on(&server, rows, json!({ "batch": "all" })).await;
    assert_eq!(reply.json()["applications"].as_array().unwrap().len(), 20);
    assert!(reply.text.len() < TARGET_BYTES / 2, "{}", reply.text.len());
}

// ---------------------------------------------------------------------------------------------
// The scrub
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_link_to_any_meeting_or_invite_service_is_removed_wherever_it_stands() {
    // One row per host or place, with the link in every free text field a list shows.
    let links: Vec<String> = LINK_HOSTS
        .iter()
        .chain(&LINK_PLACES)
        .flat_map(|host| {
            [
                format!("https://{host}/j/98765432101"),
                format!("https://sub.{host}/abc?x=1"),
                format!("{host}/join/abcdef"),
            ]
        })
        .collect();
    let rows: Vec<Value> = links
        .iter()
        .enumerate()
        .map(|(number, link)| {
            json!({
                "id": id(number),
                "name": format!("Asha {link} Verma"),
                "email": format!("asha@example.com {link}"),
                "program": link,
                "college": format!("see ({link})"),
                "batch": format!("Batch <{link}>"),
                "skills": ["React", link, format!("\"{link}\"")],
                "assignedToName": format!("{link}, Kabir"),
                "status": "Applied"
            })
        })
        .collect();
    let reply = listed(rows).await;
    let answer = reply.json();

    for (number, link) in links.iter().enumerate() {
        let row = &answer["applications"][number];
        assert_eq!(row["name"], format!("Asha {LINK_REMOVED} Verma"), "{link}");
        assert_eq!(
            row["email"],
            format!("asha@example.com {LINK_REMOVED}"),
            "{link}"
        );
        assert_eq!(row["role"], LINK_REMOVED, "{link}");
        assert_eq!(row["college"], format!("see ({LINK_REMOVED})"), "{link}");
        assert_eq!(row["batch"], format!("Batch <{LINK_REMOVED}>"), "{link}");
        assert_eq!(
            row["skills"],
            json!(["React", LINK_REMOVED, format!("\"{LINK_REMOVED}\"")]),
            "{link}"
        );
        assert_eq!(
            row["assigned_to"],
            format!("{LINK_REMOVED} Kabir"),
            "{link}"
        );
    }
    let lowered = reply.text.to_lowercase();
    for host in LINK_HOSTS.iter().chain(&LINK_PLACES) {
        assert!(!lowered.contains(host), "{host} is still in the answer");
    }
    assert_eq!(scrub::tripwire(&answer), Ok(()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_link_wrapped_inside_another_link_is_removed_and_a_share_link_stays() {
    // What a mail gateway, a search engine or a chat program makes of a link: the real one is
    // inside, written with percent escapes. Text pasted from an email carries these.
    let wrapped = [
        "https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fzoom.us%2Fj%2F98765432101%3Fpwd%3DCANARYpwd&data=05%7C02&sdata=xyz&reserved=0",
        "https://www.google.com/url?q=https%3A%2F%2Fmeet.google.com%2Fabc-defg-hij&sa=D",
        "https://l.facebook.com/l.php?u=https%3A%2F%2Fjoin.slack.com%2Ft%2Fexample%2Fshared_invite%2Fzt-CANARYinvite",
        "https://example.com/r?url=https%3A%2F%2Fteams.microsoft.com%2Fl%2Fmeetup-join%2FCANARYmeeting",
        "https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fportal.example.com%2Fintern%2Fverify%3Ftoken%3DCANARYtoken&reserved=0",
        "https://zoom%2Eus/j/CANARYmeeting",
        "https://example.com/r?u=https%253A%252F%252Fzoom.us%252Fj%252FCANARYtwice",
        "https://careers.example.com/careers/intern?invite=CANARYinviteAbCdEfGhIjKlMnOpQrStUvWxYz012345",
    ];
    // Share links as Dropbox and Google Drive write them, and an ordinary link with escapes.
    let kept = [
        "https://www.dropbox.com/scl/fi/abc123/demo.mp4?rlkey=k3y0f7hefile&st=1a2b3c&dl=0",
        "https://drive.google.com/file/d/0B1abcDEF/view?usp=sharing&resourcekey=0-AbCdEfGh",
        "https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fportfolio&sa=D",
    ];
    let rows: Vec<Value> = wrapped
        .iter()
        .chain(&kept)
        .enumerate()
        .map(|(number, link)| {
            json!({
                "id": id(number),
                "name": "Asha Verma",
                "college": format!("see {link} for details"),
                "skills": [link],
                "status": "Applied"
            })
        })
        .collect();
    let reply = listed(rows).await;
    let answer = reply.json();
    for (number, link) in wrapped.iter().enumerate() {
        let row = &answer["applications"][number];
        assert_eq!(
            row["college"],
            format!("see {LINK_REMOVED} for details"),
            "{link}"
        );
        assert_eq!(row["skills"], json!([LINK_REMOVED]), "{link}");
    }
    for (number, link) in kept.iter().enumerate() {
        let row = &answer["applications"][wrapped.len() + number];
        assert_eq!(row["college"], format!("see {link} for details"));
    }
    let lowered = reply.text.to_lowercase();
    for hidden in [
        "canary",
        "zoom",
        "meet.google",
        "join.slack",
        "teams.microsoft",
    ] {
        assert!(!lowered.contains(hidden), "{hidden} is still in the answer");
    }
    assert_eq!(scrub::tripwire(&answer), Ok(()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_meeting_written_out_in_words_is_removed_as_well() {
    // A meeting can be joined with its number and its passcode alone, and an invitation pasted
    // into a text has both.
    let reply = listed(vec![json!({
        "id": id(1),
        "name": "Asha Verma",
        "college": "Zoom Meeting ID: 987 6543 2101, Passcode: 482913. Password hashing is my topic.",
        "skills": ["passcode: aB3xYz", "password managers"],
        "status": "Applied"
    })])
    .await;
    let row = &reply.json()["applications"][0];
    assert_eq!(
        row["college"],
        format!(
            "Zoom Meeting ID: {ACCESS_REMOVED}, Passcode: {ACCESS_REMOVED}. Password hashing is my topic."
        )
    );
    assert_eq!(
        row["skills"],
        json!([format!("passcode: {ACCESS_REMOVED}"), "password managers"])
    );
    for hidden in ["6543", "482913", "aB3xYz"] {
        assert!(!reply.text.contains(hidden), "{hidden}: {}", reply.text);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_link_that_carries_a_secret_is_removed_and_an_ordinary_link_stays() {
    let secret_links: Vec<String> = SECRET_PARAMS
        .iter()
        .flat_map(|param| {
            [
                format!("https://cdn.example.com/file.jpg?{param}=CANARYsecret"),
                format!("https://example.com/a?page=2&{param}=CANARYsecret"),
                format!("/intern/media/M-1/large.jpg?exp=1&x_{param}=CANARYsecret"),
            ]
        })
        .collect();
    let mut rows: Vec<Value> = secret_links
        .iter()
        .enumerate()
        .map(|(number, link)| json!({ "id": id(number), "name": "Asha", "college": format!("photo {link} here") }))
        .collect();
    let ordinary =
        "portfolio https://example.com/asha?page=2&sort=name and https://github.com/example/repo";
    rows.push(json!({ "id": id(999), "name": "Ravi", "college": ordinary }));
    let reply = listed(rows).await;
    let answer = reply.json();

    for (number, link) in secret_links.iter().enumerate() {
        assert_eq!(
            answer["applications"][number]["college"],
            format!("photo {LINK_REMOVED} here"),
            "{link}"
        );
    }
    assert_eq!(
        answer["applications"][secret_links.len()]["college"],
        ordinary
    );
    assert!(!reply.text.contains("CANARYsecret"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn phone_numbers_are_masked_in_a_list_and_ids_and_dates_are_not() {
    let phones = [
        "9876543210",
        "+91 98765 43210",
        "+91-98765-43210",
        "(022) 2345-6789",
        "+1 (415) 555-0132",
        "0091 98765 43210",
        "98765.43210",
        "987/654/3210",
        "९८७६५ ४३२१०",
    ];
    let mut rows: Vec<Value> = phones
        .iter()
        .enumerate()
        .map(|(number, phone)| {
            json!({
                "id": id(number),
                "name": format!("Asha Verma ({phone})"),
                "college": format!("call {phone} after 6"),
                "skills": [phone, "Go"],
                "appliedOn": "2026-12-01",
                "statusChangedOn": "2026-12-10T09:15:00.000Z"
            })
        })
        .collect();
    // An id made of digits only, and one that is not a UUID at all.
    rows.push(json!({ "id": "OL-12345678-1234-1234-1234-123456789012", "name": "Digits" }));
    rows.push(json!({ "id": "OL-9876543210", "name": "Short" }));
    let reply = listed(rows).await;
    let answer = reply.json();

    for (number, phone) in phones.iter().enumerate() {
        let row = &answer["applications"][number];
        assert_eq!(
            row["name"],
            format!("Asha Verma ({PHONE_REMOVED})"),
            "{phone}"
        );
        assert_eq!(
            row["college"],
            format!("call {PHONE_REMOVED} after 6"),
            "{phone}"
        );
        assert_eq!(row["skills"], json!([PHONE_REMOVED, "Go"]), "{phone}");
        // What only looks like a number is left alone.
        assert_eq!(row["application_id"], id(number));
        assert_eq!(row["applied_on"], "2026-12-01");
        assert_eq!(row["status_changed_on"], "2026-12-10T09:15:00.000Z");
    }
    assert_eq!(
        answer["applications"][phones.len()]["application_id"],
        "OL-12345678-1234-1234-1234-123456789012"
    );
    assert_eq!(
        answer["applications"][phones.len() + 1]["application_id"],
        "OL-9876543210"
    );
    for digits in ["98765", "43210", "2345-6789", "555-0132", "९८७६५"] {
        let in_an_id = "OL-9876543210".contains(digits);
        let found = reply.text.matches(digits).count();
        assert_eq!(
            found,
            usize::from(in_an_id),
            "{digits} appears {found} times"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_only_looks_like_a_phone_number_is_left_as_it_was_written() {
    // What applicants write about school, pay and time, and what is glued to a word.
    let texts = [
        "Completed 10+2 2019-2021 from DPS",
        "10+2 (2019-2021), B.Tech 2021-2025",
        "Class 12: 95 (2019-2020)",
        "Rank 67 (2021-2022)",
        "Marks: 78 85 92 67 71",
        "Stipend 10000-15000, later 60000-80000",
        "CGPA 8.52/10 (2019-2023)",
        "Applied 25/12/2026, REF-2026-9876543210",
        "Certificate OLENTRA-91987654-3210-4321-8765-919876543210, issued 2026-12-25",
        "build v1.98765.43210 on 198.51.100.77",
    ];
    // And numbers that hide behind a label or a list number.
    let hidden = [
        ("Ph9876543210", format!("Ph{PHONE_REMOVED}")),
        ("WhatsApp9876543210", format!("WhatsApp{PHONE_REMOVED}")),
        (
            "1-9876543210, 2-9123456780",
            format!("1-{PHONE_REMOVED}, 2-{PHONE_REMOVED}"),
        ),
        ("Ph: 98 76 54 32 10", format!("Ph: {PHONE_REMOVED}")),
    ];
    let rows: Vec<Value> = texts
        .iter()
        .copied()
        .chain(hidden.iter().map(|(text, _)| *text))
        .enumerate()
        .map(|(number, text)| json!({ "id": id(number), "name": "Asha Verma", "college": text }))
        .collect();
    let answer = listed(rows).await.json();
    for (number, text) in texts.iter().enumerate() {
        assert_eq!(answer["applications"][number]["college"], *text);
    }
    for (number, (text, masked)) in hidden.iter().enumerate() {
        assert_eq!(
            answer["applications"][texts.len() + number]["college"],
            *masked,
            "{text}"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// The tripwire
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_real_answer_passes_the_tripwire_and_what_must_never_leave_would_not() {
    let server = TestServer::start().await;
    server
        .staff
        .answer("application.list", Answer::fixture("application_list"));
    let answer = server.call(TOOL, json!({ "batch": "all" })).await.json();
    assert_eq!(scrub::tripwire(&answer), Ok(()));

    // The same answer with one never-name in it, at each depth and in both spellings.
    for name in NEVER_NAMES {
        let snake_case: String = name
            .chars()
            .flat_map(|character| {
                if character.is_ascii_uppercase() {
                    vec!['_', character.to_ascii_lowercase()]
                } else {
                    vec![character]
                }
            })
            .collect();
        for spelled in [name.to_owned(), snake_case] {
            let mut in_a_row = answer.clone();
            in_a_row["applications"][1][&spelled] = json!("anything");
            let tripped = scrub::tripwire(&in_a_row).unwrap_err();
            assert_eq!(
                (tripped.field.as_str(), tripped.why),
                (spelled.as_str(), "never-name")
            );

            let mut at_the_top = answer.clone();
            at_the_top[&spelled] = json!({ "nested": true });
            assert!(scrub::tripwire(&at_the_top).is_err(), "{spelled}");

            let mut deep = answer.clone();
            deep["scope"]["extra"] = json!([{ "more": { spelled.as_str(): 1 } }]);
            assert!(scrub::tripwire(&deep).is_err(), "{spelled}");
        }
    }

    // The same answer with a link of a removed kind left in one text.
    for host in LINK_HOSTS {
        let mut leaked = answer.clone();
        leaked["applications"][2]["college"] = json!(format!("join https://{host}/j/1 now"));
        let tripped = scrub::tripwire(&leaked).unwrap_err();
        assert_eq!(
            (tripped.field.as_str(), tripped.why),
            ("college", "link"),
            "{host}"
        );
    }
    let mut signed = answer.clone();
    signed["applications"][0]["skills"][3] = json!("/media/a.jpg?sig=abc");
    assert_eq!(scrub::tripwire(&signed).unwrap_err().field, "skills");
}
