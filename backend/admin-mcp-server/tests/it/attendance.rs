//! `get_attendance`: the meetings there are, a summary for a period, one intern, the days of a
//! series, one meeting, and a team's standup.

use olentra_admin_mcp::shape::{CUT_MARKER, HARD_CAP_BYTES};
use serde_json::{Value, json};

use crate::harness::{Answer, TestServer, ToolReply, WHOAMI, fixture, http_client, json_reply};

const TOOL: &str = "get_attendance";
const TEAM_ID: &str = "TEAM-7a1b2c3d-0001-4aaa-8bbb-000000000001";
const SERIES_ID: &str = "ATS-3c4d5e6f-0001-4aaa-8bbb-000000000001";
const STANDUP_SERIES: &str = "ATS-TEAM-7a1b2c3d-0001-4aaa-8bbb-000000000001";
const SESSION_ID: &str = "ATSN-ATS-3c4d5e6f-0001-4aaa-8bbb-000000000001-2026-12-24";
const STANDUP_DAY: &str = "ATSN-ATS-TEAM-7a1b2c3d-0001-4aaa-8bbb-000000000001-2026-12-24";
const ASHA: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";
const ROHAN: &str = "OL-1c2d3e4f-5678-4012-b456-789012345678";
const ZOYA: &str = "OL-2d3e4f50-6789-4123-8567-890123456789";
const KABIR: &str = "OL-3e4f5061-7890-4234-9678-901234567890";

const ADMIN_ONLY: &str = "This needs the admin role.";
const UNREADABLE: &str = "UPSTREAM_ERROR: The internship backend sent an answer this server could \
    not read. Try again; if it keeps happening, tell an admin.";
const PERCENT_RULE: &str = "Attendance % = (Present + Late) ÷ (Present + Late + Partial + \
    Absent), counting required meetings with a final result. Excused absences, cancelled \
    meetings and results still pending are not counted.";
/// This server's own sentence about the percent, for the answers whose read sends none.
const OWN_PERCENT_RULE: &str = "attendance_percent is attended out of counted, in percent. \
    attended is present plus late; counted is present, late, partial and absent, over required \
    meetings with a final result. Excused, cancelled and pending results are not counted.";
const TIME_ZONE: &str = "Asia/Kolkata (UTC+05:30)";
const WALL: &str = "A Test-mode key opens test accounts and their records only. Check the id, or \
    use a regular key for real records.";

/// Every read `get_attendance` can make, and the fixture that answers it.
const READS: [(&str, &str); 7] = [
    ("program.batches", "program_batches"),
    ("attendance.setup", "attendance__attendance_setup"),
    ("attendance.report", "attendance__attendance_report"),
    ("attendance.sessions", "attendance__attendance_sessions"),
    ("attendance.session", "attendance__attendance_session"),
    (
        "attendance.standup.get",
        "attendance__attendance_standup_get",
    ),
    (
        "attendance.standup.session",
        "attendance__attendance_standup_session",
    ),
];

/// The arguments that open each mode on the fixtures, with the read it makes.
fn every_mode() -> Vec<(Value, &'static str)> {
    vec![
        (json!({ "mode": "meetings" }), "attendance.setup"),
        (
            json!({ "mode": "summary", "batch": "all" }),
            "attendance.report",
        ),
        (
            json!({ "mode": "intern", "application_id": ASHA }),
            "attendance.report",
        ),
        (
            json!({ "mode": "sessions", "series_id": SERIES_ID }),
            "attendance.sessions",
        ),
        (
            json!({ "mode": "session", "session_id": SESSION_ID }),
            "attendance.session",
        ),
        (
            json!({ "mode": "standup", "team_id": TEAM_ID }),
            "attendance.standup.get",
        ),
        (
            json!({ "mode": "standup", "team_id": TEAM_ID, "session_id": STANDUP_DAY }),
            "attendance.standup.session",
        ),
    ]
}

/// A server whose stand-in knows three meeting series, a report, the days of one series, one
/// meeting and one team's standup. The fixtures hold what the portal's handlers send, also what
/// the staff API takes out before it answers (the Zoom meeting ids, the host's email, what Zoom
/// said): the tool must not pass any of it on, whatever it is sent.
async fn server() -> TestServer {
    let server = TestServer::start().await;
    for (method, fixture) in READS {
        server.staff.answer(method, Answer::fixture(fixture));
    }
    server
}

/// What is hidden in the fixtures and must never be in an answer: a canary in every field that
/// is not shown (Zoom meeting ids, the host's email, the emails people registered with at Zoom,
/// what Zoom said, sync logs, correction reasons and who corrected, record ids, the rows of a
/// report, and everything about the people in a meeting who were not matched to an intern), and
/// the Zoom link, the Slack invite and the phone numbers typed into the texts that are shown.
const NEVER_IN_AN_ANSWER: [&str; 14] = [
    "CANARY",
    "HIDDEN",
    "zoom.us",
    "slack",
    "98765",
    "host",
    "ACC-",
    "ATRC-",
    "Ravi",
    "iPhone",
    "Guest 2",
    "group_key",
    "meeting_id",
    "zoom_email",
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

/// The one read a call made, apart from asking who the key is and which batch is current.
fn the_read(server: &TestServer) -> Value {
    let reads: Vec<Value> = server
        .staff
        .reads()
        .into_iter()
        .filter(|read| read["method"] != "program.batches")
        .collect();
    assert_eq!(reads.len(), 1, "one read for one mode: {reads:?}");
    reads[0].clone()
}

/// A tally as an answer shows it: the three sums, the percent when there is one, and a count
/// for each of the portal's eight statuses.
fn tally(
    required: u64,
    counted: u64,
    attended: u64,
    percent: Option<f64>,
    statuses: [u64; 8],
) -> Value {
    let [
        present,
        late,
        partial,
        absent,
        excused,
        pending,
        requires_review,
        cancelled,
    ] = statuses;
    let mut tally = json!({
        "required": required,
        "counted": counted,
        "attended": attended,
        "present": present,
        "late": late,
        "partial": partial,
        "absent": absent,
        "excused": excused,
        "pending": pending,
        "requires_review": requires_review,
        "cancelled": cancelled
    });
    if let Some(percent) = percent {
        tally["attendance_percent"] = json!(percent);
    }
    tally
}

/// `row` with the fields of `tally` beside its own.
fn with(mut row: Value, tally: Value) -> Value {
    for (name, value) in tally.as_object().unwrap() {
        row[name.as_str()] = value.clone();
    }
    row
}

/// The three series of the fixture as the list shows them: the meetings of a whole batch first,
/// then the team's standup.
fn meetings() -> Value {
    json!([
        {
            "series_id": SERIES_ID,
            "title": "Daily all-hands",
            "kind": "batch_meeting",
            "description": "Everyone joins at 10. Backup room: [link removed] and the chat \
                            [link removed] help desk [phone removed].",
            "days": ["mon", "tue", "wed", "thu", "fri"],
            "start_time": "10:00",
            "duration_minutes": 30,
            "active": true,
            "batches": ["Batch 1"],
            "schedules": ["full_time"],
            "leaves_out_teams_with_own_standup": true,
            "policy": {
                "required": true,
                "late_after_minutes": 5,
                "present_at_percent": 80.0,
                "present_at_minutes": 0
            },
            "automatic_results": true,
            "expected_count": 14,
            "registered_count": 12,
            "registration_failed_count": 1
        },
        {
            "series_id": "ATS-3c4d5e6f-0002-4aaa-8bbb-000000000002",
            "title": "Part-time evening check-in",
            "kind": "batch_meeting",
            "description": "For the part-time interns of every batch.",
            "days": ["tue", "thu"],
            "start_time": "18:30",
            "duration_minutes": 20,
            "active": false,
            "schedules": ["part_time"],
            "policy": {
                "required": false,
                "late_after_minutes": 10,
                "present_at_percent": 50.0,
                "present_at_minutes": 10
            },
            "automatic_results": false,
            "expected_count": 0,
            "registered_count": 0,
            "registration_failed_count": 0
        },
        {
            "series_id": STANDUP_SERIES,
            "title": "Team Orion standup",
            "kind": "team_standup",
            "team_id": TEAM_ID,
            "days": ["mon", "tue", "wed", "thu", "fri"],
            "start_time": "10:30",
            "duration_minutes": 15,
            "active": true,
            "policy": {
                "required": true,
                "late_after_minutes": 5,
                "present_at_percent": 80.0,
                "present_at_minutes": 5
            },
            "automatic_results": false,
            "expected_count": 3,
            "registered_count": 2,
            "registration_failed_count": 1
        }
    ])
}

fn teams_without_standup() -> Value {
    json!({
        "count": 3,
        "teams": [
            {
                "team_id": "TEAM-7a1b2c3d-0002-4aaa-8bbb-000000000002",
                "name": "Team Lyra",
                "batch": "Batch 1",
                "status": "Active",
                "member_count": 2,
                "has_project": false,
                "planned": {
                    "days": ["mon", "wed", "fri"],
                    "start_time": "11:15",
                    "duration_minutes": 15,
                    "waiting_for": ["a mentor", "a project"]
                }
            },
            {
                "team_id": "TEAM-7a1b2c3d-0003-4aaa-8bbb-000000000003",
                "name": "Tara Iyer (ring [phone removed])",
                "batch": "Winter cohort",
                "status": "Active",
                "mentor": "Meera Nair",
                "member_count": 1,
                "has_project": true
            },
            {
                "team_id": "TEAM-7a1b2c3d-0004-4aaa-8bbb-000000000004",
                "name": "Team Vega",
                "batch": "Winter cohort",
                "status": "Active",
                "mentor": "Meera Nair",
                "member_count": 4,
                "has_project": true,
                "planned": {
                    "days": ["mon", "tue", "wed"],
                    "start_time": "12:00",
                    "duration_minutes": 15,
                    "waiting_for": [],
                    "setting_up_failed": true
                }
            }
        ]
    })
}

/// The four interns of the report fixture, in the portal's order: by name.
fn interns() -> Value {
    json!([
        with(
            json!({
                "application_id": ASHA,
                "name": "Asha Verma",
                "batch": "Batch 1",
                "schedule": "full_time"
            }),
            tally(20, 20, 19, Some(95.0), [17, 2, 0, 1, 0, 0, 0, 0])
        ),
        with(
            json!({
                "application_id": KABIR,
                "name": "Kabir Das (call [phone removed])",
                "batch": "Batch 1",
                "schedule": "full_time"
            }),
            tally(10, 8, 4, Some(50.0), [3, 1, 1, 3, 2, 0, 0, 0])
        ),
        with(
            json!({
                "application_id": ROHAN,
                "name": "Rohan Mehta [link removed]",
                "batch": "Batch 1",
                "schedule": "part_time"
            }),
            tally(21, 18, 14, Some(77.8), [12, 2, 2, 2, 0, 1, 1, 1])
        ),
        with(
            json!({
                "application_id": ZOYA,
                "name": "Zoya Khan",
                "batch": "Winter cohort [link removed]",
                "schedule": "full_time"
            }),
            // Nothing of hers is counted yet: no percent, and not a percent of zero.
            tally(4, 0, 0, None, [0, 0, 0, 0, 0, 4, 0, 0])
        ),
    ])
}

fn totals() -> Value {
    tally(55, 46, 37, Some(80.4), [32, 5, 3, 6, 2, 5, 1, 1])
}

/// The four days of the fixture: a final one, a cancelled one, one whose result is not final,
/// and a meeting held on a Saturday, which counts for nobody and has no tally.
fn days() -> Value {
    json!([
        with(
            json!({
                "session_id": SESSION_ID,
                "meeting_on": "2026-12-24",
                "title": "Daily all-hands",
                "status": "Ended",
                "scheduled_start_at": "2026-12-24T04:30:00.000Z",
                "actual_start_at": "2026-12-24T04:31:10.000Z",
                "actual_end_at": "2026-12-24T05:02:00.000Z",
                "scheduled": true,
                "final_result": true,
                "sync_status": "Completed",
                "unidentified_count": 2
            }),
            tally(14, 13, 12, Some(92.3), [11, 1, 0, 1, 1, 0, 0, 0])
        ),
        with(
            json!({
                "session_id": "ATSN-ATS-3c4d5e6f-0001-4aaa-8bbb-000000000001-2026-12-23",
                "meeting_on": "2026-12-23",
                "title": "Daily all-hands (chat [link removed])",
                "status": "Cancelled",
                "scheduled_start_at": "2026-12-23T04:30:00.000Z",
                "scheduled": true,
                "final_result": false,
                "cancel_reason": "Office closed for the day. Dial [phone removed] or join \
                                  [link removed] if you need help.",
                "sync_status": "Pending",
                "unidentified_count": 0
            }),
            tally(14, 0, 0, None, [0, 0, 0, 0, 0, 0, 0, 14])
        ),
        with(
            json!({
                "session_id": "ATSN-ATS-3c4d5e6f-0001-4aaa-8bbb-000000000001-2026-12-22",
                "meeting_on": "2026-12-22",
                "title": "Daily all-hands",
                "status": "Ended",
                "scheduled_start_at": "2026-12-22T04:30:00.000Z",
                "actual_start_at": "2026-12-22T04:30:20.000Z",
                "actual_end_at": "2026-12-22T04:58:00.000Z",
                "scheduled": true,
                "final_result": false,
                "sync_status": "Requires review",
                "unidentified_count": 0
            }),
            tally(14, 0, 0, None, [0, 0, 0, 0, 0, 14, 0, 0])
        ),
        {
            "session_id": "ATSN-ATS-3c4d5e6f-0001-4aaa-8bbb-000000000001-2026-12-20",
            "meeting_on": "2026-12-20",
            "title": "Daily all-hands",
            "status": "Ended",
            "scheduled_start_at": "2026-12-20T04:30:00.000Z",
            "actual_start_at": "2026-12-20T09:12:00.000Z",
            "actual_end_at": "2026-12-20T09:20:00.000Z",
            "scheduled": false,
            "final_result": true,
            "sync_status": "Completed",
            "unidentified_count": 0
        }
    ])
}

/// The five people of the meeting fixture. Results do not count by themselves in it yet, so
/// `status` is Pending where `calculated_status` already says how the person attended.
fn people() -> Value {
    json!([
        {
            "application_id": ASHA,
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "batch": "Batch 1",
            "schedule": "full_time",
            "status": "Pending",
            "calculated_status": "Present",
            "expected": true,
            "first_join_at": "2026-12-24T04:29:40.000Z",
            "last_leave_at": "2026-12-24T05:01:00.000Z",
            "minutes_credited": 30,
            "minutes_late": 0,
            "percent_of_meeting": 99.4
        },
        {
            "application_id": KABIR,
            "name": "Kabir Das (call [phone removed])",
            // A college's address made of an enrolment number is shown whole.
            "email": "9234567890@mail.example.org",
            "batch": "Batch 1",
            "schedule": "full_time",
            "status": "Pending",
            "calculated_status": "Late",
            "expected": true,
            "first_join_at": "2026-12-24T04:37:10.000Z",
            "last_leave_at": "2026-12-24T05:01:10.000Z",
            "minutes_credited": 24,
            "minutes_late": 6,
            "percent_of_meeting": 80.0,
            "flags": ["two different names used this person's own way in at the same time"]
        },
        {
            "application_id": ROHAN,
            "name": "Rohan Mehta",
            "email": "rohan.mehta@example.com",
            "batch": "Batch 1",
            "schedule": "part_time",
            "status": "Excused",
            "calculated_status": "Absent",
            "expected": true,
            "minutes_credited": 0,
            "minutes_late": 30,
            "percent_of_meeting": 0.0,
            "corrected": true
        },
        {
            "application_id": ZOYA,
            "name": "Zoya Khan [link removed]",
            "email": "zoya.khan@example.com",
            "batch": "Winter cohort",
            "schedule": "full_time",
            "status": "Requires review",
            "calculated_status": "Requires review",
            "expected": true,
            "flags": ["someone in the meeting was not identified and may be this person"]
        },
        {
            "application_id": "OL-4f506172-8901-4345-a789-012345678901",
            "name": "Neha Sharma",
            "status": "Pending",
            "calculated_status": "Partial",
            "expected": false,
            "first_join_at": "2026-12-24T04:40:00.000Z",
            "last_leave_at": "2026-12-24T04:52:00.000Z",
            "minutes_credited": 12,
            "minutes_late": 9,
            "percent_of_meeting": 40.0
        }
    ])
}

fn meeting() -> Value {
    json!({
        "session_id": SESSION_ID,
        "series_id": SERIES_ID,
        "meeting_on": "2026-12-24",
        "title": "Daily all-hands (chat [link removed])",
        "status": "Ended",
        "scheduled_start_at": "2026-12-24T04:30:00.000Z",
        "actual_start_at": "2026-12-24T04:31:10.000Z",
        "actual_end_at": "2026-12-24T05:02:00.000Z",
        "scheduled": true,
        "final_result": true,
        "automatic_results": false,
        "sync_status": "Completed"
    })
}

fn meeting_counts() -> Value {
    with(
        json!({ "expected": 4, "connected_now": 0 }),
        tally(4, 0, 0, None, [0, 0, 0, 0, 1, 2, 1, 0]),
    )
}

fn standup_team() -> Value {
    json!({
        "team_id": TEAM_ID,
        "name": "Team Orion",
        "status": "Active",
        "mentor": "Ishaan Rao (desk [phone removed])",
        "member_count": 3,
        "has_project": true
    })
}

fn standup() -> Value {
    json!({
        "set_up": true,
        "series_id": STANDUP_SERIES,
        "title": "Team Orion standup (room [link removed])",
        "days": ["mon", "tue", "wed", "thu", "fri"],
        "start_time": "10:30",
        "duration_minutes": 15,
        "last_meeting_on": "2027-01-29",
        "active": true,
        "run_by_the_portal": true,
        "policy": {
            "required": true,
            "late_after_minutes": 5,
            "present_at_percent": 80.0,
            "present_at_minutes": 5
        },
        "automatic_results": false,
        "expected_count": 3,
        "registered_count": 2,
        "registration_failed": [{ "application_id": ZOYA, "name": "Zoya Khan" }],
        "problems": [
            "Registering the team for its meeting failed.",
            "Some members could not be registered: see registration_failed.",
            "Closing the meeting room failed."
        ],
        "next": {
            "meeting_on": "2026-12-28",
            "start_at": "2026-12-28T05:00:00.000Z",
            "end_at": "2026-12-28T05:15:00.000Z",
            "status": "Upcoming"
        },
        // A change of its days and time that is waiting, and that could not be set up.
        "planned": {
            "days": ["mon", "wed", "fri"],
            "start_time": "11:15",
            "duration_minutes": 20,
            "waiting_for": [],
            "setting_up_failed": true
        }
    })
}

fn standup_days() -> Value {
    json!([
        with(
            json!({
                "session_id": STANDUP_DAY,
                "meeting_on": "2026-12-24",
                "status": "Ended",
                "scheduled_start_at": "2026-12-24T05:00:00.000Z",
                "scheduled": true,
                "final_result": true,
                "sync_status": "Completed",
                "unidentified_count": 1
            }),
            tally(3, 0, 0, None, [0, 0, 0, 0, 1, 2, 0, 0])
        ),
        with(
            json!({
                "session_id": "ATSN-ATS-TEAM-7a1b2c3d-0001-4aaa-8bbb-000000000001-2026-12-23",
                "meeting_on": "2026-12-23",
                "status": "Cancelled",
                "scheduled_start_at": "2026-12-23T05:00:00.000Z",
                "scheduled": true,
                "final_result": false,
                "cancel_reason": "Mentor away. Ask in [link removed] or ring [phone removed].",
                "sync_status": "Pending",
                "unidentified_count": 0
            }),
            tally(3, 0, 0, None, [0, 0, 0, 0, 0, 0, 0, 3])
        ),
        {
            "session_id": "ATSN-ATS-TEAM-7a1b2c3d-0001-4aaa-8bbb-000000000001-2026-12-22",
            "meeting_on": "2026-12-22",
            "status": "Ended",
            "scheduled_start_at": "2026-12-22T05:00:00.000Z",
            "scheduled": true,
            "final_result": false,
            "sync_status": "Requires review",
            "unidentified_count": 0
        }
    ])
}

/// The three members on one day of their standup, as its mentor is shown them.
fn standup_people() -> Value {
    json!([
        {
            "application_id": ASHA,
            "name": "Asha Verma",
            "status": "Pending",
            "calculated_status": "Present",
            "expected": true,
            "first_join_at": "2026-12-24T04:59:30.000Z",
            "minutes_credited": 15
        },
        {
            "application_id": ROHAN,
            "name": "Rohan Mehta (chat [link removed])",
            "status": "Excused",
            "calculated_status": "Absent",
            "expected": true,
            "minutes_credited": 0,
            "corrected": true
        },
        {
            "application_id": ZOYA,
            "name": "Zoya Khan (call [phone removed], room [link removed])",
            "status": "Pending",
            "calculated_status": "Absent",
            "expected": true
        }
    ])
}

/// One person of a meeting as `attendance.session` sends them, for the tests that need many.
fn person_row(number: usize, status: &str) -> Value {
    json!({
        "recordId": format!("ATRC-CANARY-{number}"),
        "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
        "name": format!("Intern {number}"),
        "email": format!("intern{number}@example.com"),
        "batch": "Batch 1",
        "scheduleId": "full_time",
        "zoomEmail": format!("canary-zoom-email-{number}@example.com"),
        "expected": true,
        "required": true,
        "metrics": {
            "firstJoinAt": "2026-12-24T04:29:40.000Z",
            "lastLeaveAt": "2026-12-24T05:01:00.000Z",
            "connectedSeconds": 1880,
            "creditedSeconds": 1790,
            "percent": 99.4,
            "lateSeconds": 0,
            "earlyLeaveSeconds": 0,
            "connections": 1
        },
        "provisional": false,
        "connectedNow": false,
        "provisionalStatus": null,
        "calculatedStatus": status,
        "effectiveStatus": status,
        "override": null,
        "corrections": [],
        "flags": [],
        "matchedBy": ["CANARY-matchedBy"]
    })
}

/// The meeting of the fixture with other people in it.
fn meeting_of(people: Vec<Value>) -> Answer {
    let mut detail = fixture("attendance__attendance_session");
    detail["items"] = Value::Array(people);
    Answer::data(detail)
}

/// One group of a report as `attendance.report` sends it.
fn group(key: &str, label: &str, percent: Value, absent: u64) -> Value {
    json!({
        "key": key,
        "label": label,
        "batch": "Batch 1",
        "scheduleId": "full_time",
        "required": 10,
        "counts": { "Present": 10 - absent, "Late": 0, "Partial": 0, "Absent": absent, "Excused": 0, "Pending": 0, "Requires review": 0, "Cancelled": 0 },
        "counted": 10,
        "attended": 10 - absent,
        "percent": percent
    })
}

/// A report of `groups`, with the totals of the fixture.
fn report_of(group_by: &str, groups: Vec<Value>) -> Answer {
    let mut report = fixture("attendance__attendance_report");
    report["groupBy"] = json!(group_by);
    report["groups"] = Value::Array(groups);
    report.as_object_mut().unwrap().remove("rows");
    Answer::data(report)
}

// ---------------------------------------------------------------------------------------------
// The meetings there are
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_meetings_are_listed_with_the_teams_that_have_no_standup() {
    let server = server().await;
    let reply = server.call(TOOL, json!({ "mode": "meetings" })).await;

    assert_eq!(
        reply.json(),
        json!({
            "meetings": meetings(),
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "counts": { "batch_meetings": 2, "team_standups": 1, "active": 2 },
            "teams_without_standup": teams_without_standup(),
            "connection": {
                "zoom_connected": true,
                "webhook_configured": true,
                "personal_links_ready": false
            },
            // Every start time is a clock time in India.
            "time_zone": TIME_ZONE,
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // Who the key is, then one read without a param: it never calls Zoom.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        (seen[0].verb.as_str(), seen[0].path.as_str()),
        ("GET", "/staff/v1/whoami")
    );
    assert_eq!(seen[1].path, "/staff/v1/call");
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "attendance.setup" })]
    );

    // The list is held whole and paged here; the counts and the teams are of all of it.
    let second = server
        .call(
            TOOL,
            json!({ "mode": "meetings", "page": 2, "page_size": 2 }),
        )
        .await
        .json();
    assert_eq!(second["meetings"], json!([meetings()[2]]));
    assert_eq!(
        second["page"],
        json!({ "page": 2, "page_size": 2, "total": 3, "has_more": false })
    );
    assert_eq!(
        second["counts"],
        json!({ "batch_meetings": 2, "team_standups": 1, "active": 2 })
    );
    let first = server
        .call(TOOL, json!({ "mode": "meetings", "page_size": 2 }))
        .await
        .json();
    assert_eq!(first["meetings"], json!([meetings()[0], meetings()[1]]));
    assert_eq!(first["page"]["has_more"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_list_of_meetings_that_lacks_a_part_says_so_for_that_part() {
    let server = server().await;
    let mut setup = fixture("attendance__attendance_setup");
    setup.as_object_mut().unwrap().remove("teams");
    setup["connection"] = json!("connected");
    server.staff.answer("attendance.setup", Answer::data(setup));
    let answer = server
        .call(TOOL, json!({ "mode": "meetings" }))
        .await
        .json();
    assert_eq!(answer["meetings"], meetings());
    for part in ["teams_without_standup", "connection"] {
        assert_eq!(
            answer[part],
            json!({ "available": false, "reason": UNREADABLE }),
            "{part}"
        );
    }

    // Without its list of series it is no list of meetings at all, and not "there are none".
    for data in [
        json!({}),
        json!({ "series": "none" }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("attendance.setup", Answer::data(data.clone()));
        let reply = server.call(TOOL, json!({ "mode": "meetings" })).await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }
    // No meeting was set up yet: an empty list, and that is said.
    server.staff.answer(
        "attendance.setup",
        Answer::data(json!({ "connection": { "zoom": false }, "series": [], "teams": [] })),
    );
    let none = server
        .call(TOOL, json!({ "mode": "meetings" }))
        .await
        .json();
    assert_eq!(none["meetings"], json!([]));
    assert_eq!(none["page"]["total"], 0);
    assert_eq!(
        none["teams_without_standup"],
        json!({ "count": 0, "teams": [] })
    );
    assert_eq!(none["connection"], json!({ "zoom_connected": false }));
}

// ---------------------------------------------------------------------------------------------
// A summary for a period
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_summary_is_the_totals_and_a_row_for_each_intern() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "mode": "summary", "batch": "all" }))
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "summary": interns(),
            "page": { "page": 1, "page_size": 25, "total": 4, "has_more": false },
            "totals": totals(),
            "period": { "from_on": "2026-11-26", "to_on": "2026-12-25" },
            "group_by": "intern",
            "percent_rule": PERCENT_RULE,
            "scope": {
                "batch": "all",
                "batch_was_default": false,
                "batch_basis": "intern's batch",
                "schedule": "all",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // One read: the 30 days that end today in India, grouped by intern. `rows`, which would
    // return one row per person and meeting, is never sent.
    let seen = server.staff.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].path, "/staff/v1/call");
    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": "attendance.report",
            "params": { "from": "2026-11-26", "to": "2026-12-25", "groupBy": "intern" }
        })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_argument_of_a_summary_becomes_the_param_the_staff_api_reads() {
    let server = server().await;
    server.staff.answer(
        "attendance.report",
        Answer::fixture("attendance__attendance_report_by_day"),
    );
    let reply = server
        .call(
            TOOL,
            json!({
                "mode": "summary",
                "series_id": format!(" {SERIES_ID} "),
                "from": " 2026-12-22 ",
                "to": "2026-12-24",
                "group_by": "day",
                "batch": " Batch 1 ",
                "schedule": "part_time"
            }),
        )
        .await;
    let answer = reply.json();

    assert_eq!(
        server.staff.params_of("attendance.report"),
        json!({
            "from": "2026-12-22",
            "to": "2026-12-24",
            "groupBy": "day",
            "schedule": "part_time",
            "batch": "Batch 1",
            "seriesId": SERIES_ID
        })
    );
    // With a batch named, nobody had to ask which one is current.
    assert_eq!(server.staff.reads().len(), 1);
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
    // A row per day, newest first as the portal sends them, each named by its day.
    assert_eq!(
        answer["summary"],
        json!([
            with(
                json!({ "day_on": "2026-12-24" }),
                tally(14, 13, 12, Some(92.3), [11, 1, 0, 1, 1, 0, 0, 0])
            ),
            with(
                json!({ "day_on": "2026-12-23" }),
                tally(14, 0, 0, None, [0, 0, 0, 0, 0, 0, 0, 14])
            ),
            with(
                json!({ "day_on": "2026-12-22" }),
                tally(14, 0, 0, None, [0, 0, 0, 0, 0, 14, 0, 0])
            ),
        ])
    );
    assert_eq!(
        answer["totals"],
        tally(42, 13, 12, Some(92.3), [11, 1, 0, 1, 1, 14, 0, 14])
    );
    assert_eq!(answer["group_by"], "day");
    assert_eq!(
        answer["period"],
        json!({ "from_on": "2026-12-22", "to_on": "2026-12-24" })
    );
    assert_eq!(answer["filters"], json!({ "series_id": SERIES_ID }));
    assert_nothing_leaked(&reply);

    // A team stands for its standup: the series the portal names after the team.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({ "mode": "summary", "team_id": TEAM_ID, "group_by": "day" }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.params_of("attendance.report"),
        json!({
            "from": "2026-11-26",
            "to": "2026-12-25",
            "groupBy": "day",
            "seriesId": STANDUP_SERIES
        })
    );
    assert_eq!(answer["filters"], json!({ "team_id": TEAM_ID }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_grouping_and_schedule_is_sent_as_the_portal_spells_it() {
    let server = server().await;
    for (group_by, key, label, named) in [
        (
            "intern",
            ASHA,
            "Asha Verma",
            json!({ "application_id": ASHA, "name": "Asha Verma", "batch": "Batch 1", "schedule": "full_time" }),
        ),
        (
            "day",
            "2026-12-24",
            "2026-12-24",
            json!({ "day_on": "2026-12-24" }),
        ),
        (
            "week",
            "2026-12-21",
            "Week of 2026-12-21",
            json!({ "week_starts_on": "2026-12-21" }),
        ),
        ("month", "2026-12", "2026-12", json!({ "month": "2026-12" })),
        (
            "batch",
            "Winter cohort",
            "Winter cohort",
            json!({ "batch": "Winter cohort" }),
        ),
    ] {
        server.staff.forget();
        server.staff.answer(
            "attendance.report",
            report_of(group_by, vec![group(key, label, json!(90), 1)]),
        );
        let answer = server
            .call(
                TOOL,
                json!({ "mode": "summary", "group_by": group_by, "batch": "all" }),
            )
            .await
            .json();
        assert_eq!(
            server.staff.params_of("attendance.report")["groupBy"],
            group_by
        );
        assert_eq!(answer["group_by"], group_by);
        assert_eq!(
            answer["summary"],
            json!([with(
                named,
                tally(10, 10, 9, Some(90.0), [9, 0, 0, 1, 0, 0, 0, 0])
            )]),
            "{group_by}"
        );
    }
    for schedule in ["full_time", "part_time"] {
        server.staff.forget();
        let answer = server
            .call(
                TOOL,
                json!({ "mode": "summary", "schedule": schedule, "batch": "all" }),
            )
            .await
            .json();
        assert_eq!(
            server.staff.params_of("attendance.report")["schedule"],
            schedule
        );
        assert_eq!(answer["scope"]["schedule"], schedule);
    }

    // A value outside a list is refused by its schema, before the tool runs.
    for (argument, value) in [
        ("mode", json!("report")),
        ("mode", json!("Summary")),
        ("group_by", json!("team")),
        ("group_by", json!("Day")),
        ("schedule", json!("Full-time")),
        ("status", json!("absent")),
        ("status", json!("Requires Review")),
        ("sort_by", json!("name")),
        ("sort_dir", json!("down")),
    ] {
        let mut arguments = json!({ "mode": "summary" });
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
async fn the_rows_of_a_summary_are_ordered_and_paged_here_and_the_totals_stay() {
    let server = server().await;
    let names = |answer: &Value| -> Vec<String> {
        answer["summary"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["name"].as_str().unwrap().chars().take(5).collect())
            .collect()
    };
    // The portal has no order to ask for and no pages: the groups are all read, and ordered and
    // paged here. Percents: Asha 95, Kabir 50, Rohan 77.8, Zoya none yet. Absences: 1, 3, 2, 0.
    for (arguments, expected, filters) in [
        (
            json!({ "sort_by": "attendance_percent" }),
            ["Kabir", "Rohan", "Asha ", "Zoya "],
            json!({ "sort_by": "attendance_percent", "sort_dir": "asc" }),
        ),
        (
            json!({ "sort_by": "attendance_percent", "sort_dir": "desc" }),
            ["Asha ", "Rohan", "Kabir", "Zoya "],
            json!({ "sort_by": "attendance_percent", "sort_dir": "desc" }),
        ),
        (
            json!({ "sort_by": "absent" }),
            ["Kabir", "Rohan", "Asha ", "Zoya "],
            json!({ "sort_by": "absent", "sort_dir": "desc" }),
        ),
        (
            json!({ "sort_by": "absent", "sort_dir": "asc" }),
            ["Zoya ", "Asha ", "Rohan", "Kabir"],
            json!({ "sort_by": "absent", "sort_dir": "asc" }),
        ),
    ] {
        let mut asked = json!({ "mode": "summary", "batch": "all" });
        for (name, value) in arguments.as_object().unwrap() {
            asked[name.as_str()] = value.clone();
        }
        server.staff.forget();
        let answer = server.call(TOOL, asked.clone()).await.json();
        assert_eq!(names(&answer), expected, "{asked}");
        assert_eq!(answer["filters"], filters, "{asked}");
        // Nothing about the order is sent to the staff API.
        assert_eq!(
            server.staff.params_of("attendance.report"),
            json!({ "from": "2026-11-26", "to": "2026-12-25", "groupBy": "intern" })
        );
    }

    // The second page of two, in the order asked for; the totals are of every row.
    let answer = server
        .call(
            TOOL,
            json!({
                "mode": "summary",
                "batch": "all",
                "sort_by": "attendance_percent",
                "page": 2,
                "page_size": 2
            }),
        )
        .await
        .json();
    assert_eq!(names(&answer), ["Asha ", "Zoya "]);
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 2, "total": 4, "has_more": false })
    );
    assert_eq!(answer["totals"], totals());
    let first = server
        .call(
            TOOL,
            json!({ "mode": "summary", "batch": "all", "page_size": 3 }),
        )
        .await
        .json();
    assert_eq!(names(&first), ["Asha ", "Kabir", "Rohan"]);
    assert_eq!(
        first["page"],
        json!({ "page": 1, "page_size": 3, "total": 4, "has_more": true })
    );
    assert!(first.get("filters").is_none(), "{first}");
    // A page beyond the last is empty, and still says how many rows there are.
    let beyond = server
        .call(
            TOOL,
            json!({ "mode": "summary", "batch": "all", "page": 9 }),
        )
        .await
        .json();
    assert_eq!(beyond["summary"], json!([]));
    assert_eq!(beyond["page"]["total"], 4);
    assert!(beyond["scope"].get("batch_hint").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_summary_of_every_meeting_starts_with_the_current_batch() {
    let server = server().await;
    let answer = server.call(TOOL, json!({ "mode": "summary" })).await.json();
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 2",
            "batch_was_default": true,
            "batch_basis": "intern's batch",
            "schedule": "all",
            "test_mode": false
        })
    );
    // Which batch is current, then the report for it.
    assert_eq!(server.staff.reads().len(), 2);
    assert_eq!(server.staff.reads()[0]["method"], "program.batches");
    assert_eq!(
        server.staff.params_of("attendance.report"),
        json!({
            "from": "2026-11-26",
            "to": "2026-12-25",
            "groupBy": "intern",
            "batch": "Batch 2"
        })
    );

    // One meeting that was named is looked at whole, and so is a comparison of batches.
    for (arguments, batch) in [
        (json!({ "series_id": SERIES_ID }), None),
        (json!({ "team_id": TEAM_ID }), None),
        (json!({ "group_by": "batch" }), None),
        (
            json!({ "series_id": SERIES_ID, "batch": "Batch 1" }),
            Some("Batch 1"),
        ),
        (
            json!({ "group_by": "batch", "batch": "Batch 1" }),
            Some("Batch 1"),
        ),
        (json!({ "batch": "ALL" }), None),
        // A period or a schedule alone is still browsing.
        (
            json!({ "from": "2026-12-01", "schedule": "full_time" }),
            Some("Batch 2"),
        ),
    ] {
        let mut asked = json!({ "mode": "summary" });
        for (name, value) in arguments.as_object().unwrap() {
            asked[name.as_str()] = value.clone();
        }
        server.staff.forget();
        let answer = server.call(TOOL, asked.clone()).await.json();
        let params = server.staff.params_of("attendance.report");
        assert_eq!(
            params.get("batch").and_then(Value::as_str),
            batch,
            "{asked}"
        );
        assert_eq!(answer["scope"]["batch"], batch.unwrap_or("all"), "{asked}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_attendance_in_the_default_batch_lists_the_other_batches() {
    let server = server().await;
    let mut empty = fixture("attendance__attendance_report");
    empty["groups"] = json!([]);
    empty["total"] = json!({
        "required": 0,
        "counts": { "Present": 0, "Late": 0, "Partial": 0, "Absent": 0, "Excused": 0, "Pending": 0, "Requires review": 0, "Cancelled": 0 },
        "counted": 0,
        "attended": 0,
        "percent": null
    });
    server
        .staff
        .answer("attendance.report", Answer::data(empty));
    // New applications go to Batch 2, where nobody has joined yet: nobody was expected anywhere.
    let answer = server.call(TOOL, json!({ "mode": "summary" })).await.json();
    assert_eq!(answer["summary"], json!([]));
    assert_eq!(answer["page"]["total"], 0);
    assert_eq!(answer["totals"], tally(0, 0, 0, None, [0; 8]));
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

    // Every batch was asked for and nothing matched: there is nowhere else to look.
    let everywhere = server
        .call(TOOL, json!({ "mode": "summary", "batch": "all" }))
        .await
        .json();
    assert!(everywhere["scope"].get("other_batches").is_none());
    assert!(everywhere["scope"].get("batch_hint").is_none());
    // A batch nobody has heard of.
    let unknown = server
        .call(TOOL, json!({ "mode": "summary", "batch": "Batch 9" }))
        .await
        .json();
    assert_eq!(
        unknown["scope"]["batch_hint"],
        "There is no batch named \"Batch 9\". To look elsewhere, pass batch with one of the \
         names in other_batches, or batch \"all\" for every batch."
    );
    assert!(unknown.get("note").is_none(), "{unknown}");

    // One meeting that was named and has no record: the portal answers the same for a meeting
    // that does not exist, so the answer says where to find out.
    let team = server
        .call(TOOL, json!({ "mode": "summary", "team_id": TEAM_ID }))
        .await
        .json();
    assert_eq!(team["summary"], json!([]));
    assert_eq!(
        team["note"],
        "No attendance was recorded for this team's standup in the period. Mode \"standup\" \
         with this team_id shows whether the team has a standup at all."
    );
    assert!(team["scope"].get("batch_hint").is_none());
    let series = server
        .call(TOOL, json!({ "mode": "summary", "series_id": SERIES_ID }))
        .await
        .json();
    assert_eq!(
        series["note"],
        "No attendance was recorded for this meeting in the period. Mode \"sessions\" with \
         this series_id lists the days it met."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_period_has_a_start_an_end_and_the_dashboards_default() {
    let server = server().await;
    // Today is 2026-12-25 in India, as `whoami` says.
    for (arguments, from, to) in [
        (json!({}), "2026-11-26", "2026-12-25"),
        // 30 days that end on the day named.
        (json!({ "to": "2026-03-01" }), "2026-01-31", "2026-03-01"),
        // From the day named until today.
        (json!({ "from": "2026-12-01" }), "2026-12-01", "2026-12-25"),
        // One day.
        (
            json!({ "from": "2026-12-24", "to": "2026-12-24" }),
            "2026-12-24",
            "2026-12-24",
        ),
        // The longest the portal takes: 400 days apart.
        (
            json!({ "from": "2025-11-20", "to": "2026-12-25" }),
            "2025-11-20",
            "2026-12-25",
        ),
        (json!({ "from": "2025-11-20" }), "2025-11-20", "2026-12-25"),
    ] {
        for mode in ["summary", "intern"] {
            let mut asked = json!({ "mode": mode });
            if mode == "summary" {
                asked["batch"] = json!("all");
            } else {
                asked["application_id"] = json!(ASHA);
            }
            for (name, value) in arguments.as_object().unwrap() {
                asked[name.as_str()] = value.clone();
            }
            server.staff.forget();
            let reply = server.call(TOOL, asked.clone()).await;
            assert!(!reply.is_error, "{asked}: {}", reply.text);
            let params = server.staff.params_of("attendance.report");
            assert_eq!(
                (params["from"].as_str(), params["to"].as_str()),
                (Some(from), Some(to)),
                "{asked}"
            );
        }
    }

    // A period the portal would refuse is refused here, in words about the arguments.
    server.staff.forget();
    let too_long = "INVALID_REQUEST: A period can be at most 400 days long; 2025-11-19 to \
                    2026-12-25 is longer. Give a later from or an earlier to.";
    let backwards = "INVALID_REQUEST: from (2026-12-26) is after to (2026-12-25). Give the \
                     earlier day as from; left out, to is today in India.";
    for (arguments, expected) in [
        (
            json!({ "from": "2025-11-19", "to": "2026-12-25" }),
            too_long,
        ),
        (json!({ "from": "2025-11-19" }), too_long),
        (
            json!({ "from": "2026-12-26", "to": "2026-12-25" }),
            backwards,
        ),
        // Without a `to` the period ends today, so it cannot start tomorrow.
        (json!({ "from": "2026-12-26" }), backwards),
    ] {
        for mode in ["summary", "intern"] {
            let mut asked = json!({ "mode": mode, "application_id": ASHA });
            if mode == "summary" {
                asked = json!({ "mode": mode, "batch": "all" });
            }
            for (name, value) in arguments.as_object().unwrap() {
                asked[name.as_str()] = value.clone();
            }
            assert_eq!(
                server.call(TOOL, asked.clone()).await.error(),
                expected,
                "{asked}"
            );
        }
    }
    assert!(server.staff.reads().is_empty(), "nothing was read");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_report_that_cannot_be_relied_on_is_an_error_or_says_what_is_missing() {
    let server = server().await;
    // Without its groups or its totals it is no report, and not "nobody attended".
    for data in [
        json!({}),
        json!({ "groups": [] }),
        json!({ "total": { "required": 0 } }),
        json!({ "groups": "none", "total": { "required": 0 } }),
        json!([]),
        json!(null),
    ] {
        server
            .staff
            .answer("attendance.report", Answer::data(data.clone()));
        for arguments in [
            json!({ "mode": "summary", "batch": "all" }),
            json!({ "mode": "intern", "application_id": ASHA }),
        ] {
            let reply = server.call(TOOL, arguments).await;
            assert_eq!(reply.error(), UNREADABLE, "{data}");
        }
    }

    // The portal reads the newest 50,000 records of a period and no more, without saying so. A
    // report that is close to that says that its earliest days may be missing.
    let mut large = fixture("attendance__attendance_report");
    large["total"]["required"] = json!(40_000);
    large.as_object_mut().unwrap().remove("percentRule");
    server
        .staff
        .answer("attendance.report", Answer::data(large));
    let answer = server
        .call(TOOL, json!({ "mode": "summary", "batch": "all" }))
        .await
        .json();
    assert_eq!(
        answer["period"],
        json!({
            "from_on": "2026-11-26",
            "to_on": "2026-12-25",
            "note": "The portal reads at most the newest 50,000 attendance records of a period, \
                     and this report is close to that: its earliest days may be missing. Ask \
                     for a shorter period."
        })
    );
    // The rule for the percent is the portal's own sentence. A reply without it gets this
    // server's, which says the same in the names an answer uses: a percent never goes without
    // what it is out of.
    assert_eq!(answer["percent_rule"], OWN_PERCENT_RULE);
    assert_eq!(answer["summary"], interns());

    // With a batch the total says nothing about that, so a long period says that it is not
    // known. A short one, and every batch at once, say nothing.
    server.staff.answer(
        "attendance.report",
        Answer::fixture("attendance__attendance_report"),
    );
    for (batch, from, noted) in [
        ("Batch 1", "2026-09-01", true),
        ("Batch 1", "2026-12-01", false),
        ("all", "2026-09-01", false),
    ] {
        let answer = server
            .call(
                TOOL,
                json!({ "mode": "summary", "batch": batch, "from": from }),
            )
            .await
            .json();
        let note = answer["period"]["note"].as_str().unwrap_or_default();
        assert_eq!(
            note.contains("before it looks at batch and schedule"),
            noted,
            "{batch} from {from}: {answer}"
        );
    }

    // A field of the wrong type is left out, and the rest is still answered.
    let mut odd = fixture("attendance__attendance_report");
    odd["groups"][0]["counts"] = json!("many");
    odd["groups"][0]["percent"] = json!("95%");
    odd["groups"][1]["label"] = json!(7);
    odd["groups"][2] = json!("not a group");
    odd["from"] = json!(20261126);
    server.staff.answer("attendance.report", Answer::data(odd));
    let reply = server
        .call(TOOL, json!({ "mode": "summary", "batch": "all" }))
        .await;
    let answer = reply.json();
    let rows = answer["summary"].as_array().unwrap();
    assert_eq!(rows.len(), 3, "what is not a group is not a row");
    assert_eq!(
        rows[0],
        json!({
            "application_id": ASHA,
            "name": "Asha Verma",
            "batch": "Batch 1",
            "schedule": "full_time",
            "required": 20,
            "counted": 20,
            "attended": 19
        }),
        "no counts and no percent are left out, not written as zero"
    );
    assert!(rows[1].get("name").is_none(), "{}", rows[1]);
    assert_eq!(answer["period"], json!({ "to_on": "2026-12-25" }));
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// One intern
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_intern_is_their_row_of_the_report_and_nobody_elses() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "mode": "intern", "application_id": KABIR }))
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "intern": with(
                json!({
                    "application_id": KABIR,
                    "in_the_report": true,
                    "name": "Kabir Das (call [phone removed])",
                    "batch": "Batch 1",
                    "schedule": "full_time"
                }),
                tally(10, 8, 4, Some(50.0), [3, 1, 1, 3, 2, 0, 0, 0])
            ),
            "period": { "from_on": "2026-11-26", "to_on": "2026-12-25" },
            "percent_rule": PERCENT_RULE,
            // A person who was named is looked for in every batch.
            "scope": {
                "batch": "all",
                "batch_was_default": false,
                "batch_basis": "intern's batch",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    for other in ["Asha", "Rohan", "Zoya", ASHA, ROHAN, ZOYA] {
        assert!(!reply.text.contains(other), "{other}: {}", reply.text);
    }
    // The staff API has no read about one person's attendance: the report is read grouped by
    // intern, in every batch, and the one group is kept here.
    assert_eq!(server.staff.seen().len(), 2);
    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": "attendance.report",
            "params": { "from": "2026-11-26", "to": "2026-12-25", "groupBy": "intern" }
        })]
    );

    // At one meeting only, by its series or through its team; in a period.
    for (arguments, series, filters) in [
        (
            json!({ "series_id": SERIES_ID }),
            SERIES_ID,
            json!({ "series_id": SERIES_ID }),
        ),
        (
            json!({ "team_id": TEAM_ID }),
            STANDUP_SERIES,
            json!({ "team_id": TEAM_ID }),
        ),
    ] {
        let mut asked = json!({
            "mode": "intern",
            "application_id": format!(" {ASHA} "),
            "from": "2026-12-01",
            "to": "2026-12-24"
        });
        for (name, value) in arguments.as_object().unwrap() {
            asked[name.as_str()] = value.clone();
        }
        server.staff.forget();
        let answer = server.call(TOOL, asked).await.json();
        assert_eq!(
            server.staff.params_of("attendance.report"),
            json!({
                "from": "2026-12-01",
                "to": "2026-12-24",
                "groupBy": "intern",
                "seriesId": series
            })
        );
        assert_eq!(answer["intern"]["name"], "Asha Verma");
        assert_eq!(answer["filters"], filters);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_intern_the_report_does_not_hold_is_said_to_have_no_record_not_zero() {
    let server = server().await;
    let stranger = "OL-99999999-9999-4999-8999-999999999999";
    let reply = server
        .call(
            TOOL,
            json!({ "mode": "intern", "application_id": stranger }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(
        answer["intern"],
        json!({
            "application_id": stranger,
            "in_the_report": false,
            "note": "No attendance record of this person in the period and the meetings looked \
                     at: they were expected at none of them, or the application_id is not an \
                     intern's. Check it with list_interns, or widen from and to."
        })
    );
    assert_eq!(
        answer["period"],
        json!({ "from_on": "2026-11-26", "to_on": "2026-12-25" })
    );
    // Nobody else's row is shown in their place.
    for other in ["Asha", "Kabir", "Rohan", "Zoya"] {
        assert!(!reply.text.contains(other), "{other}: {}", reply.text);
    }
    assert_nothing_leaked(&reply);
}

// ---------------------------------------------------------------------------------------------
// The days of one series
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_days_of_a_series_are_listed_newest_first_with_their_counts() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "mode": "sessions", "series_id": SERIES_ID }))
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "sessions": days(),
            "page": { "page": 1, "page_size": 25, "total": 4, "has_more": false },
            "series": { "series_id": SERIES_ID, "automatic_results": true },
            "complete": true,
            "percent_rule": OWN_PERCENT_RULE,
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);

    // One read: as many days as the portal lists at once. It sends no total, so only reading
    // them all says how many there are.
    assert_eq!(server.staff.seen().len(), 2);
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "attendance.sessions", "params": { "id": SERIES_ID, "limit": 120 } })]
    );

    // A team stands for its standup, and a period is passed on as it was given.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({
                "mode": "sessions",
                "team_id": TEAM_ID,
                "from": "2026-12-01",
                "to": "2026-12-24",
                "page": 2,
                "page_size": 3
            }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.params_of("attendance.sessions"),
        json!({ "id": STANDUP_SERIES, "from": "2026-12-01", "to": "2026-12-24", "limit": 120 })
    );
    assert_eq!(
        answer["series"],
        json!({ "series_id": STANDUP_SERIES, "team_id": TEAM_ID, "automatic_results": true })
    );
    assert_eq!(
        answer["period"],
        json!({ "from_on": "2026-12-01", "to_on": "2026-12-24" })
    );
    // The second page of three, of the four days that were read.
    assert_eq!(answer["sessions"], json!([days()[3]]));
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 3, "total": 4, "has_more": false })
    );

    // Only one end of a period; and a period of any length, which a list of days can have.
    for (arguments, from, to) in [
        (json!({ "from": "2026-12-01" }), Some("2026-12-01"), None),
        (json!({ "to": "2026-12-24" }), None, Some("2026-12-24")),
        (
            json!({ "from": "2024-01-01", "to": "2026-12-24" }),
            Some("2024-01-01"),
            Some("2026-12-24"),
        ),
    ] {
        let mut asked = json!({ "mode": "sessions", "series_id": SERIES_ID });
        for (name, value) in arguments.as_object().unwrap() {
            asked[name.as_str()] = value.clone();
        }
        server.staff.forget();
        let answer = server.call(TOOL, asked.clone()).await.json();
        let params = server.staff.params_of("attendance.sessions");
        assert_eq!(params.get("from").and_then(Value::as_str), from, "{asked}");
        assert_eq!(params.get("to").and_then(Value::as_str), to, "{asked}");
        assert_eq!(
            answer["period"].get("from_on").and_then(Value::as_str),
            from
        );
        assert_eq!(answer["period"].get("to_on").and_then(Value::as_str), to);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn more_days_than_can_be_listed_at_once_are_never_passed_off_as_all() {
    let server = server().await;
    let day = fixture("attendance__attendance_sessions")["items"][0].clone();
    let many = |count: usize| -> Answer {
        let items: Vec<Value> = (0..count)
            .map(|number| {
                let mut day = day.clone();
                day["id"] = json!(format!("ATSN-{SERIES_ID}-day-{number}"));
                day
            })
            .collect();
        Answer::data(json!({ "items": items, "autoDecisions": false }))
    };
    // The portal lists 120 days at most. When it sends that many there may be earlier ones.
    server.staff.answer("attendance.sessions", many(120));
    let answer = server
        .call(
            TOOL,
            json!({ "mode": "sessions", "series_id": SERIES_ID, "page": 5 }),
        )
        .await
        .json();
    assert_eq!(answer["complete"], false);
    assert_eq!(
        answer["note"],
        "Only the newest 120 days of this meeting can be listed at once, and there may be \
         earlier ones. Give from and to for an earlier period."
    );
    assert_eq!(
        answer["page"],
        json!({ "page": 5, "page_size": 25, "total": 120, "has_more": false })
    );
    assert_eq!(answer["sessions"].as_array().unwrap().len(), 20);
    assert_eq!(
        answer["sessions"][19]["session_id"],
        format!("ATSN-{SERIES_ID}-day-119")
    );

    // One fewer is all there are.
    server.staff.answer("attendance.sessions", many(119));
    let answer = server
        .call(TOOL, json!({ "mode": "sessions", "series_id": SERIES_ID }))
        .await
        .json();
    assert_eq!(answer["complete"], true);
    assert!(answer.get("note").is_none());
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 25, "total": 119, "has_more": true })
    );

    // A series that never met was sent an empty list; a reply without its list is no answer.
    server.staff.answer(
        "attendance.sessions",
        Answer::data(json!({ "items": [], "autoDecisions": false })),
    );
    let none = server
        .call(TOOL, json!({ "mode": "sessions", "series_id": SERIES_ID }))
        .await
        .json();
    assert_eq!(none["sessions"], json!([]));
    assert_eq!(none["complete"], true);
    for data in [json!({}), json!({ "items": "none" }), json!([])] {
        server
            .staff
            .answer("attendance.sessions", Answer::data(data.clone()));
        let reply = server
            .call(TOOL, json!({ "mode": "sessions", "series_id": SERIES_ID }))
            .await;
        assert_eq!(reply.error(), UNREADABLE, "{data}");
    }
}

// ---------------------------------------------------------------------------------------------
// One meeting
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_meeting_is_a_row_for_each_person_and_a_count_of_everyone_else() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "mode": "session", "session_id": SESSION_ID }))
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "people": people(),
            "page": { "page": 1, "page_size": 25, "total": 5, "has_more": false },
            "session": meeting(),
            // The results that count now, and what the connection times say.
            "counts": meeting_counts(),
            "calculated_counts": tally(4, 2, 2, Some(100.0), [1, 1, 0, 0, 1, 0, 1, 0]),
            // Two people nobody could match to an intern and one member of staff: counted, and
            // never named.
            "unidentified": { "participants": 2, "guests": 1 },
            "percent_rule": PERCENT_RULE,
            "scope": {
                "batch": "all",
                "batch_was_default": false,
                "batch_basis": "intern's batch",
                "schedule": "all",
                "test_mode": false
            },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    assert_eq!(server.staff.seen().len(), 2);
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "attendance.session", "params": { "sessionId": SESSION_ID } })]
    );

    // Its batch and schedule are the staff API's own filters.
    server.staff.forget();
    let answer = server
        .call(
            TOOL,
            json!({
                "mode": "session",
                "session_id": format!(" {SESSION_ID} "),
                "batch": " Batch 1 ",
                "schedule": "full_time"
            }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.params_of("attendance.session"),
        json!({ "sessionId": SESSION_ID, "schedule": "full_time", "batch": "Batch 1" })
    );
    assert_eq!(server.staff.reads().len(), 1);
    assert_eq!(
        answer["scope"],
        json!({
            "batch": "Batch 1",
            "batch_was_default": false,
            "batch_basis": "intern's batch",
            "schedule": "full_time",
            "test_mode": false
        })
    );
    // A meeting that was named is never narrowed to the current batch.
    server.staff.forget();
    server
        .call(
            TOOL,
            json!({ "mode": "session", "session_id": SESSION_ID, "batch": "all" }),
        )
        .await
        .json();
    assert_eq!(
        server.staff.params_of("attendance.session"),
        json!({ "sessionId": SESSION_ID })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn who_missed_a_meeting_is_found_by_status_and_the_counts_stay_everyones() {
    let server = server().await;
    let names = |answer: &Value| -> Vec<String> {
        answer["people"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["name"].as_str().unwrap().chars().take(5).collect())
            .collect()
    };
    // The dashboard's own rule: the result that counts, or what the connection times say.
    for (status, expected) in [
        ("Absent", vec!["Rohan"]),
        ("Excused", vec!["Rohan"]),
        ("Present", vec!["Asha "]),
        ("Late", vec!["Kabir"]),
        ("Partial", vec!["Neha "]),
        ("Pending", vec!["Asha ", "Kabir", "Neha "]),
        ("Requires review", vec!["Zoya "]),
        ("Cancelled", vec![]),
    ] {
        server.staff.forget();
        let reply = server
            .call(
                TOOL,
                json!({ "mode": "session", "session_id": SESSION_ID, "status": status }),
            )
            .await;
        let answer = reply.json();
        assert_eq!(names(&answer), expected, "{status}");
        assert_eq!(answer["page"]["total"], expected.len(), "{status}");
        assert_eq!(
            answer["filters"],
            json!({ "status": status, "matches": "status or calculated_status" })
        );
        // The counts are of everyone, whoever is listed.
        assert_eq!(answer["counts"], meeting_counts(), "{status}");
        // The filter is applied here: nothing about it is sent.
        assert_eq!(
            server.staff.params_of("attendance.session"),
            json!({ "sessionId": SESSION_ID })
        );
        assert_nothing_leaked(&reply);
    }

    // Many people: the list is paged here, in the portal's own order.
    let many: Vec<Value> = (0..60)
        .map(|number| person_row(number, if number % 4 == 0 { "Absent" } else { "Present" }))
        .collect();
    server.staff.answer("attendance.session", meeting_of(many));
    let answer = server
        .call(
            TOOL,
            json!({
                "mode": "session",
                "session_id": SESSION_ID,
                "status": "Absent",
                "page": 2,
                "page_size": 10
            }),
        )
        .await
        .json();
    assert_eq!(
        answer["page"],
        json!({ "page": 2, "page_size": 10, "total": 15, "has_more": false })
    );
    let listed: Vec<&str> = answer["people"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        listed,
        [
            "Intern 40",
            "Intern 44",
            "Intern 48",
            "Intern 52",
            "Intern 56"
        ]
    );
    let everyone = server
        .call(TOOL, json!({ "mode": "session", "session_id": SESSION_ID }))
        .await
        .json();
    assert_eq!(
        everyone["page"],
        json!({ "page": 1, "page_size": 25, "total": 60, "has_more": true })
    );
    assert!(everyone.get("filters").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_meeting_that_is_still_running_shows_who_is_in_it_and_calls_nobody_absent() {
    let server = server().await;
    let mut detail = fixture("attendance__attendance_session");
    detail["final"] = json!(false);
    detail["connectedNow"] = json!(1);
    detail["session"]["status"] = json!("In progress");
    detail["session"]["finalizedAt"] = json!(null);
    detail["session"]["actualEndAt"] = json!(null);
    // In the meeting right now, and heading for Present.
    detail["items"][0]["connectedNow"] = json!(true);
    detail["items"][0]["provisional"] = json!(true);
    detail["items"][0]["calculatedStatus"] = json!(null);
    detail["items"][0]["provisionalStatus"] = json!("Present");
    detail["items"][0]["effectiveStatus"] = json!("Pending");
    // Not seen yet: the portal's live figure says Absent, which is no result before the end.
    detail["items"][3]["calculatedStatus"] = json!(null);
    detail["items"][3]["provisionalStatus"] = json!("Absent");
    detail["items"][3]["effectiveStatus"] = json!("Pending");
    detail["items"][3]["flags"] = json!([]);
    server
        .staff
        .answer("attendance.session", Answer::data(detail));

    let reply = server
        .call(TOOL, json!({ "mode": "session", "session_id": SESSION_ID }))
        .await;
    let answer = reply.json();
    assert_eq!(answer["session"]["status"], "In progress");
    assert_eq!(answer["session"]["final_result"], false);
    assert!(answer["session"].get("actual_end_at").is_none());
    assert_eq!(answer["counts"]["connected_now"], 1);
    assert_eq!(answer["people"][0]["connected_now"], true);
    assert_eq!(answer["people"][0]["calculated_status"], "Present");
    assert_eq!(answer["people"][0]["status"], "Pending");
    assert!(answer["people"][1].get("connected_now").is_none());
    let unseen = &answer["people"][3];
    assert_eq!(unseen["status"], "Pending");
    assert!(unseen.get("calculated_status").is_none(), "{unseen}");
    // And nobody is found by asking who is absent, except the one a finished record says so of.
    let absent = server
        .call(
            TOOL,
            json!({ "mode": "session", "session_id": SESSION_ID, "status": "Absent" }),
        )
        .await
        .json();
    assert_eq!(absent["page"]["total"], 1);
    assert_eq!(absent["people"][0]["name"], "Rohan Mehta");
    assert_nothing_leaked(&reply);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_meeting_whose_reply_lacks_a_part_is_an_error_or_leaves_that_part_out() {
    let server = server().await;
    let asked = json!({ "mode": "session", "session_id": SESSION_ID });
    // Without its people or the meeting itself it is no answer, and not an empty meeting.
    for remove in ["items", "session"] {
        let mut detail = fixture("attendance__attendance_session");
        detail.as_object_mut().unwrap().remove(remove);
        server
            .staff
            .answer("attendance.session", Answer::data(detail));
        assert_eq!(
            server.call(TOOL, asked.clone()).await.error(),
            UNREADABLE,
            "{remove}"
        );
    }
    for data in [json!({}), json!([]), json!(null)] {
        server
            .staff
            .answer("attendance.session", Answer::data(data.clone()));
        assert_eq!(server.call(TOOL, asked.clone()).await.error(), UNREADABLE);
    }

    // What the reply does not say about the others in the meeting is not said to be nobody.
    let mut detail = fixture("attendance__attendance_session");
    detail.as_object_mut().unwrap().remove("unresolved");
    detail["guests"] = json!("CANARY-guests");
    detail["counts"] = json!("CANARY-counts");
    detail.as_object_mut().unwrap().remove("calculated");
    detail["expected"] = json!("four");
    detail["items"][0]["metrics"] = json!("CANARY-metrics");
    detail["items"][1]["override"] = json!("CANARY-override");
    detail["items"][2] = json!("CANARY-not-a-person");
    server
        .staff
        .answer("attendance.session", Answer::data(detail));
    let reply = server.call(TOOL, asked.clone()).await;
    let answer = reply.json();
    assert_eq!(answer["unidentified"], json!({}));
    assert_eq!(answer["counts"], json!({ "connected_now": 0 }));
    assert_eq!(answer["calculated_counts"], json!({}));
    assert_eq!(answer["people"].as_array().unwrap().len(), 4);
    assert!(answer["people"][0].get("minutes_credited").is_none());
    assert!(answer["people"][1].get("corrected").is_none());
    assert_nothing_leaked(&reply);

    // A day that does not exist, in the portal's words and with where to find one.
    server.staff.answer(
        "attendance.session",
        Answer::refusal(404, "NOT_FOUND", "Meeting not found."),
    );
    assert_eq!(
        server.call(TOOL, asked).await.error(),
        "NOT_FOUND: Meeting not found. Check the session_id with mode \"sessions\"."
    );
}

// ---------------------------------------------------------------------------------------------
// One team's standup
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_teams_standup_is_its_schedule_its_next_meeting_and_its_last_days() {
    let server = server().await;
    let reply = server
        .call(TOOL, json!({ "mode": "standup", "team_id": TEAM_ID }))
        .await;

    assert_eq!(
        reply.json(),
        json!({
            "team": standup_team(),
            "standup": standup(),
            "sessions": standup_days(),
            "percent_rule": OWN_PERCENT_RULE,
            "time_zone": TIME_ZONE,
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    assert_eq!(server.staff.seen().len(), 2);
    assert_eq!(
        server.staff.reads(),
        [json!({ "method": "attendance.standup.get", "params": { "teamId": TEAM_ID } })]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_team_without_a_standup_says_so_and_what_is_planned() {
    let server = server().await;
    let asked = json!({ "mode": "standup", "team_id": TEAM_ID });
    // The portal says `null` for a team that has none, and an empty list of days.
    let mut view = fixture("attendance__attendance_standup_get");
    view["standup"] = json!(null);
    view["sessions"] = json!([]);
    view["plan"]["error"] = json!(null);
    view["plan"]["missing"] = json!(["a mentor"]);
    server
        .staff
        .answer("attendance.standup.get", Answer::data(view.clone()));
    let answer = server.call(TOOL, asked.clone()).await.json();
    assert_eq!(answer["team"], standup_team());
    assert_eq!(
        answer["standup"],
        json!({
            "set_up": false,
            "planned": {
                "days": ["mon", "wed", "fri"],
                "start_time": "11:15",
                "duration_minutes": 20,
                "waiting_for": ["a mentor"]
            }
        })
    );
    assert_eq!(answer["sessions"], json!([]));

    // Nothing planned either.
    view["plan"] = json!(null);
    server
        .staff
        .answer("attendance.standup.get", Answer::data(view.clone()));
    let answer = server.call(TOOL, asked.clone()).await.json();
    assert_eq!(answer["standup"], json!({ "set_up": false }));

    // A reply that does not say whether there is one is not "there is none".
    view.as_object_mut().unwrap().remove("standup");
    view.as_object_mut().unwrap().remove("sessions");
    server
        .staff
        .answer("attendance.standup.get", Answer::data(view));
    let answer = server.call(TOOL, asked.clone()).await.json();
    for part in ["standup", "sessions"] {
        assert_eq!(
            answer[part],
            json!({ "available": false, "reason": UNREADABLE }),
            "{part}"
        );
    }
    assert_eq!(answer["team"], standup_team());
    // And one that does not name the team is no answer.
    for data in [json!({}), json!({ "standup": null }), json!([])] {
        server
            .staff
            .answer("attendance.standup.get", Answer::data(data.clone()));
        assert_eq!(server.call(TOOL, asked.clone()).await.error(), UNREADABLE);
    }

    // A standup with nothing wrong and nothing waiting says neither.
    let mut fine = fixture("attendance__attendance_standup_get");
    fine["plan"] = json!(null);
    fine["standup"]["failed"] = json!([]);
    fine["standup"]["registrationError"] = json!(null);
    fine["standup"]["closeError"] = json!("");
    server
        .staff
        .answer("attendance.standup.get", Answer::data(fine));
    let answer = server.call(TOOL, asked).await.json();
    for absent in ["problems", "registration_failed", "planned"] {
        assert!(
            answer["standup"].get(absent).is_none(),
            "{absent}: {}",
            answer["standup"]
        );
    }
    assert_eq!(answer["standup"]["set_up"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_day_of_a_standup_is_a_row_for_each_member() {
    let server = server().await;
    let asked = json!({ "mode": "standup", "team_id": TEAM_ID, "session_id": STANDUP_DAY });
    let reply = server.call(TOOL, asked.clone()).await;

    assert_eq!(
        reply.json(),
        json!({
            "people": standup_people(),
            "page": { "page": 1, "page_size": 25, "total": 3, "has_more": false },
            "session": {
                "session_id": STANDUP_DAY,
                "team_id": TEAM_ID,
                "meeting_on": "2026-12-24",
                "status": "Ended",
                "scheduled_start_at": "2026-12-24T05:00:00.000Z",
                "final_result": true,
                "sync_status": "Completed"
            },
            // The standup read sends no counts with its people: they are counted here.
            "counts": {
                "people": 3,
                "expected": 3,
                "connected_now": 0,
                "statuses": [
                    { "name": "Pending", "count": 2 },
                    { "name": "Excused", "count": 1 }
                ],
                "calculated_statuses": [
                    { "name": "Absent", "count": 2 },
                    { "name": "Present", "count": 1 }
                ]
            },
            "unidentified": { "participants": 1 },
            "scope": { "test_mode": false },
            "truncated": false
        })
    );
    assert_nothing_leaked(&reply);
    assert_eq!(server.staff.seen().len(), 2);
    assert_eq!(
        server.staff.reads(),
        [json!({
            "method": "attendance.standup.session",
            "params": { "teamId": TEAM_ID, "sessionId": STANDUP_DAY }
        })]
    );

    // Who missed it: by the connection times, since results do not count by themselves yet.
    let mut absent = asked.clone();
    absent["status"] = json!("Absent");
    absent["page_size"] = json!(1);
    let answer = server.call(TOOL, absent).await.json();
    assert_eq!(answer["people"], json!([standup_people()[1]]));
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 1, "total": 2, "has_more": true })
    );
    assert_eq!(
        answer["filters"],
        json!({ "status": "Absent", "matches": "status or calculated_status" })
    );
    assert_eq!(answer["counts"]["people"], 3, "the counts stay everyone's");

    // Its refusals, in the portal's words and with where to look.
    for (message, expected) in [
        (
            "This team has no standup yet.",
            "NOT_FOUND: This team has no standup yet. Check the session_id with mode \"standup\" \
             and this team_id: it lists the team's last 10 days.",
        ),
        (
            "Meeting not found.",
            "NOT_FOUND: Meeting not found. Check the session_id with mode \"standup\" and this \
             team_id: it lists the team's last 10 days.",
        ),
    ] {
        server.staff.answer(
            "attendance.standup.session",
            Answer::refusal(404, "NOT_FOUND", message),
        );
        assert_eq!(server.call(TOOL, asked.clone()).await.error(), expected);
    }
    for data in [
        json!({}),
        json!({ "items": [] }),
        json!({ "session": { "id": STANDUP_DAY } }),
    ] {
        server
            .staff
            .answer("attendance.standup.session", Answer::data(data.clone()));
        assert_eq!(
            server.call(TOOL, asked.clone()).await.error(),
            UNREADABLE,
            "{data}"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_argument_is_refused_before_anything_is_sent() {
    let server = server().await;
    let cases: Vec<(Value, &str)> = vec![
        (
            json!({ "mode": "summary", "page_size": 51 }),
            "INVALID_REQUEST: page_size must be a whole number from 1 to 50.",
        ),
        (
            json!({ "mode": "meetings", "page": 0 }),
            "INVALID_REQUEST: page must be a whole number from 1 to 100000.",
        ),
        (
            json!({ "mode": "summary", "from": "24-12-2026" }),
            "INVALID_REQUEST: from must be a date written as YYYY-MM-DD, for example 2026-01-31.",
        ),
        (
            json!({ "mode": "summary", "to": "2026-02-30" }),
            "INVALID_REQUEST: to must be a date written as YYYY-MM-DD, for example 2026-01-31.",
        ),
        (
            json!({ "mode": "summary", "batch": "b".repeat(121) }),
            "INVALID_REQUEST: batch can be at most 120 characters long; this one has 121. Use a \
             shorter text, for example one name or one word.",
        ),
        // Each id in the argument its kind belongs in.
        (
            json!({ "mode": "summary", "series_id": SESSION_ID }),
            "INVALID_REQUEST: series_id must be a meeting series id, which starts with \"ATS-\". \
             This looks like a meeting session id: pass it as session_id.",
        ),
        (
            json!({ "mode": "summary", "series_id": TEAM_ID }),
            "INVALID_REQUEST: series_id must be a meeting series id, which starts with \"ATS-\". \
             This looks like a team id: pass it as team_id.",
        ),
        (
            json!({ "mode": "session", "session_id": SERIES_ID }),
            "INVALID_REQUEST: session_id must be a meeting session id, which starts with \
             \"ATSN-\". This looks like a meeting series id: pass it as series_id.",
        ),
        (
            json!({ "mode": "standup", "team_id": ASHA }),
            "INVALID_REQUEST: team_id must be a team id, which starts with \"TEAM-\". This looks \
             like an application id: pass it as application_id.",
        ),
        (
            json!({ "mode": "intern", "application_id": "INT-0b1e2f3a" }),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an intern id. People are looked up by application_id \
             here: it starts with \"OL-\" and is in every row that names a person.",
        ),
        (
            json!({ "mode": "intern", "application_id": "asha.verma@example.com" }),
            "INVALID_REQUEST: application_id must be an application id: \"OL-\" followed by \
             letters, digits and dashes, as shown in the rows of the list tools.",
        ),
        // What a mode cannot do without.
        (
            json!({ "mode": "intern" }),
            "INVALID_REQUEST: mode \"intern\" needs application_id. It starts with \"OL-\"; find \
             it with list_interns or search_applications.",
        ),
        (
            json!({ "mode": "sessions" }),
            "INVALID_REQUEST: mode \"sessions\" needs series_id (from the rows of mode \
             \"meetings\") or team_id (for that team's standup).",
        ),
        (
            json!({ "mode": "session", "session_id": " " }),
            "INVALID_REQUEST: mode \"session\" needs session_id. It starts with \"ATSN-\" and is \
             in every row of mode \"sessions\".",
        ),
        (
            json!({ "mode": "standup" }),
            "INVALID_REQUEST: mode \"standup\" needs team_id. It starts with \"TEAM-\" and is in \
             every row of list_teams.",
        ),
        // Two ways of naming one meeting, and a direction without an order.
        (
            json!({ "mode": "summary", "series_id": SERIES_ID, "team_id": TEAM_ID }),
            "INVALID_REQUEST: Give series_id or team_id, not both. team_id stands for that \
             team's standup; series_id names any meeting.",
        ),
        (
            json!({ "mode": "sessions", "series_id": SERIES_ID, "team_id": TEAM_ID }),
            "INVALID_REQUEST: Give series_id or team_id, not both. team_id stands for that \
             team's standup; series_id names any meeting.",
        ),
        (
            json!({ "mode": "summary", "sort_dir": "desc" }),
            "INVALID_REQUEST: sort_dir needs sort_by: attendance_percent or absent.",
        ),
        // A period that runs backwards, also for the days of a series.
        (
            json!({ "mode": "sessions", "series_id": SERIES_ID, "from": "2026-12-25", "to": "2026-12-24" }),
            "INVALID_REQUEST: from (2026-12-25) is after to (2026-12-24). Give the earlier day \
             as from; left out, to is today in India.",
        ),
        (
            json!({ "mode": "summary", "from": "2025-01-01", "to": "2026-12-24" }),
            "INVALID_REQUEST: A period can be at most 400 days long; 2025-01-01 to 2026-12-24 is \
             longer. Give a later from or an earlier to.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), expected, "{arguments}");
    }
    // The mode has to be said, and what this tool does not take cannot be sent to it.
    for (arguments, problem) in [
        (json!({}), "missing field `mode`"),
        (json!({ "team_id": TEAM_ID }), "missing field `mode`"),
        (
            json!({ "mode": "summary", "rows": true }),
            "unknown field `rows`",
        ),
        (
            json!({ "mode": "summary", "email": "asha.verma@example.com" }),
            "unknown field `email`",
        ),
        (
            json!({ "mode": "summary", "test_mode": true }),
            "unknown field `test_mode`",
        ),
        (
            json!({ "mode": "session", "session_id": SESSION_ID, "include": ["notes"] }),
            "unknown field `include`",
        ),
        (json!({ "mode": "summary", "page": "2" }), "invalid type"),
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_argument_that_belongs_to_another_mode_is_refused_and_not_ignored() {
    let server = server().await;
    let cases: Vec<(Value, &str)> = vec![
        // The list of meetings takes nothing but a page.
        (
            json!({ "mode": "meetings", "batch": "Batch 1" }),
            "batch does not go with mode \"meetings\". It belongs to modes \"summary\" and \
             \"session\".",
        ),
        (
            json!({ "mode": "meetings", "team_id": TEAM_ID }),
            "team_id does not go with mode \"meetings\". It belongs to modes \"summary\", \
             \"intern\", \"sessions\" and \"standup\".",
        ),
        (
            json!({ "mode": "meetings", "from": "2026-12-01" }),
            "from does not go with mode \"meetings\". It belongs to modes \"summary\", \
             \"intern\" and \"sessions\".",
        ),
        // A summary is about groups, not about one person or one meeting.
        (
            json!({ "mode": "summary", "application_id": ASHA }),
            "application_id does not go with mode \"summary\". It belongs to mode \"intern\".",
        ),
        (
            json!({ "mode": "summary", "session_id": SESSION_ID }),
            "session_id does not go with mode \"summary\". It belongs to modes \"session\" and \
             \"standup\".",
        ),
        (
            json!({ "mode": "summary", "status": "Absent" }),
            "status does not go with mode \"summary\". It belongs to modes \"session\" and \
             \"standup\".",
        ),
        // One intern is one row: nothing to group, narrow, order or page.
        (
            json!({ "mode": "intern", "application_id": ASHA, "group_by": "day" }),
            "group_by does not go with mode \"intern\". It belongs to mode \"summary\".",
        ),
        (
            json!({ "mode": "intern", "application_id": ASHA, "batch": "Batch 1" }),
            "batch does not go with mode \"intern\". It belongs to modes \"summary\" and \
             \"session\".",
        ),
        (
            json!({ "mode": "intern", "application_id": ASHA, "sort_by": "absent" }),
            "sort_by does not go with mode \"intern\". It belongs to mode \"summary\".",
        ),
        (
            json!({ "mode": "intern", "application_id": ASHA, "page": 2 }),
            "page does not go with mode \"intern\". It belongs to modes \"meetings\", \
             \"summary\", \"sessions\", \"session\" and \"standup\".",
        ),
        // The days of a series are not narrowed by batch or schedule.
        (
            json!({ "mode": "sessions", "series_id": SERIES_ID, "schedule": "full_time" }),
            "schedule does not go with mode \"sessions\". It belongs to modes \"summary\" and \
             \"session\".",
        ),
        (
            json!({ "mode": "sessions", "series_id": SERIES_ID, "session_id": SESSION_ID }),
            "session_id does not go with mode \"sessions\". It belongs to modes \"session\" and \
             \"standup\".",
        ),
        // One meeting is named by its own id.
        (
            json!({ "mode": "session", "session_id": SESSION_ID, "series_id": SERIES_ID }),
            "series_id does not go with mode \"session\". It belongs to modes \"summary\", \
             \"intern\" and \"sessions\".",
        ),
        (
            json!({ "mode": "session", "session_id": SESSION_ID, "team_id": TEAM_ID }),
            "team_id does not go with mode \"session\". It belongs to modes \"summary\", \
             \"intern\", \"sessions\" and \"standup\".",
        ),
        (
            json!({ "mode": "session", "session_id": SESSION_ID, "to": "2026-12-24" }),
            "to does not go with mode \"session\". It belongs to modes \"summary\", \"intern\" \
             and \"sessions\".",
        ),
        // A standup is one team's, and has people to filter and page only on one of its days.
        (
            json!({ "mode": "standup", "team_id": TEAM_ID, "series_id": STANDUP_SERIES }),
            "series_id does not go with mode \"standup\". It belongs to modes \"summary\", \
             \"intern\" and \"sessions\".",
        ),
        (
            json!({ "mode": "standup", "team_id": TEAM_ID, "batch": "Batch 1" }),
            "batch does not go with mode \"standup\". It belongs to modes \"summary\" and \
             \"session\".",
        ),
        (
            json!({ "mode": "standup", "team_id": TEAM_ID, "status": "Absent" }),
            "status needs session_id in mode \"standup\": it filters and pages the people of \
             one day of the standup.",
        ),
        (
            json!({ "mode": "standup", "team_id": TEAM_ID, "page": 2 }),
            "page needs session_id in mode \"standup\": it filters and pages the people of one \
             day of the standup.",
        ),
        (
            json!({ "mode": "standup", "team_id": TEAM_ID, "page_size": 10 }),
            "page_size needs session_id in mode \"standup\": it filters and pages the people of \
             one day of the standup.",
        ),
    ];
    for (arguments, expected) in cases {
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.error(),
            format!("INVALID_REQUEST: {expected}"),
            "{arguments}"
        );
    }
    assert!(server.staff.seen().is_empty(), "{:?}", server.staff.seen());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn both_protocol_forms_give_the_same_answer() {
    let server = server().await;
    for (arguments, _) in every_mode() {
        let older = server.call(TOOL, arguments.clone()).await;
        let newer = server.call_modern(TOOL, arguments.clone()).await;
        assert_eq!(older.text, newer.text, "{arguments}");
        assert!(!older.is_error, "{arguments}: {}", older.text);
        assert_nothing_leaked(&older);
    }
}

// ---------------------------------------------------------------------------------------------
// Roles and Test mode
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mentor_is_offered_their_own_teams_standup_and_nothing_else() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_mentor"));
    // The five modes that are an admin's: nothing is read, and the answer says which mode may
    // be theirs.
    for (arguments, _) in every_mode() {
        if arguments["mode"] == "standup" {
            continue;
        }
        let mode = arguments["mode"].as_str().unwrap().to_owned();
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.json(),
            json!({
                mode: {
                    "available": false,
                    "reason": "This needs the admin role. A team's own mentor can read that \
                               team's standup: use mode \"standup\" with team_id."
                },
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{arguments}"
        );
    }
    assert!(server.staff.reads().is_empty());

    // Their own team's standup, and one of its days, as for an admin.
    let standup_answer = server
        .call(TOOL, json!({ "mode": "standup", "team_id": TEAM_ID }))
        .await;
    assert_eq!(standup_answer.json()["standup"], standup());
    assert_eq!(standup_answer.json()["sessions"], standup_days());
    assert_nothing_leaked(&standup_answer);
    let day = server
        .call(
            TOOL,
            json!({ "mode": "standup", "team_id": TEAM_ID, "session_id": STANDUP_DAY }),
        )
        .await;
    assert_eq!(day.json()["people"], standup_people());
    assert_nothing_leaked(&day);

    // Another mentor's team: the portal's own service refuses, and its words are passed on.
    let not_theirs = "Only this team's mentor or an admin can open its standup.";
    for method in ["attendance.standup.get", "attendance.standup.session"] {
        server
            .staff
            .answer(method, Answer::refusal(403, "FORBIDDEN", not_theirs));
    }
    for arguments in [
        json!({ "mode": "standup", "team_id": TEAM_ID }),
        json!({ "mode": "standup", "team_id": TEAM_ID, "session_id": STANDUP_DAY }),
    ] {
        let reply = server.call(TOOL, arguments).await;
        assert_eq!(reply.error(), format!("FORBIDDEN: {not_theirs}"));
    }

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
            "tool": "get_attendance",
            "availability": "partly_available",
            "unavailable_sections": [
                { "section": "meetings", "reason": ADMIN_ONLY },
                { "section": "summary", "reason": ADMIN_ONLY },
                { "section": "intern", "reason": ADMIN_ONLY },
                { "section": "sessions", "reason": ADMIN_ONLY },
                { "section": "session", "reason": ADMIN_ONLY }
            ]
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_role_that_is_neither_an_admin_nor_a_mentor_is_told_so_and_nothing_is_read() {
    let server = server().await;
    // A reviewer: the staff API does not list the standup reads for such a role.
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_reviewer"));
    for (arguments, _) in every_mode() {
        let mode = arguments["mode"].as_str().unwrap().to_owned();
        let reason = if mode == "standup" {
            "This staff role is not allowed to read this. A team's standup is for an admin and \
             for that team's mentor."
        } else {
            ADMIN_ONLY
        };
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.json(),
            json!({
                mode: { "available": false, "reason": reason },
                "scope": { "test_mode": false },
                "truncated": false
            }),
            "{arguments}"
        );
    }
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
        tool["unavailable_sections"][5],
        json!({ "section": "standup", "reason": "This staff role is not allowed to read this." })
    );

    // An admin has every mode.
    let admin = self::server().await;
    let who = admin.call("whoami", json!({})).await.json();
    let tool = who["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["tool"] == TOOL)
        .unwrap();
    assert_eq!(
        *tool,
        json!({ "tool": "get_attendance", "availability": "available" })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn someone_who_stopped_being_an_admin_is_refused_by_the_staff_api_itself() {
    let server = server().await;
    // `whoami` can be half a minute old. The reads themselves refuse anyone but an admin, and
    // that is what is said: never an empty report.
    let refused = "Admin access is required for attendance.";
    for (arguments, method) in every_mode() {
        if arguments["mode"] == "standup" {
            continue;
        }
        server
            .staff
            .answer(method, Answer::refusal(403, "FORBIDDEN", refused));
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(
            reply.error(),
            format!("FORBIDDEN: {refused}"),
            "{arguments}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_test_mode_key_gets_test_data_and_its_refusals_are_passed_on() {
    let server = server().await;
    server
        .staff
        .answer(WHOAMI, Answer::fixture("whoami_test_key"));
    for (arguments, _) in every_mode() {
        server.staff.forget();
        let answer = server.call(TOOL, arguments.clone()).await.json();
        assert_eq!(answer["scope"]["test_mode"], true, "{arguments}");
        // The key decides: no argument and no param says "test mode".
        let read = the_read(&server);
        assert!(
            read.get("params")
                .is_none_or(|params| params.get("testMode").is_none()),
            "{read}"
        );
    }

    // A meeting, a series or a team of real interns is not a Test-mode key's to open. The staff
    // API says so, and the tool passes it on.
    for (arguments, method) in every_mode() {
        if arguments["mode"] == "meetings" {
            continue;
        }
        server
            .staff
            .answer(method, Answer::refusal(403, "TEST_SCOPE", WALL));
        let reply = server.call(TOOL, arguments.clone()).await;
        assert_eq!(reply.error(), format!("TEST_SCOPE: {WALL}"), "{arguments}");
    }
}

// ---------------------------------------------------------------------------------------------
// When the staff API refuses
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_is_passed_on_in_the_staff_apis_words() {
    let server = server().await;
    for (arguments, method) in every_mode() {
        for (answer, expected) in [
            (
                Answer::refusal(
                    503,
                    "SERVICE_UNAVAILABLE",
                    "The internship database is temporarily unavailable. Please retry.",
                ),
                "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. \
                 Please retry.",
            ),
            (
                Answer::refusal(
                    429,
                    "RATE_LIMITED",
                    "Too many requests from this key. Wait a minute, then ask again.",
                ),
                "RATE_LIMITED: Too many requests from this key. Wait a minute, then ask again.",
            ),
        ] {
            server.staff.answer(method, answer);
            let reply = server.call(TOOL, arguments.clone()).await;
            assert_eq!(reply.error(), expected, "{arguments}");
        }
    }

    // What cannot be found says where to look for it.
    let server = self::server().await;
    for (arguments, method, message, hint) in [
        (
            json!({ "mode": "sessions", "series_id": SERIES_ID }),
            "attendance.sessions",
            "Meeting not found.",
            "Check the series_id with mode \"meetings\".",
        ),
        (
            json!({ "mode": "sessions", "team_id": TEAM_ID }),
            "attendance.sessions",
            "Meeting not found.",
            "This team may have no standup yet: mode \"standup\" shows whether one is planned.",
        ),
        (
            json!({ "mode": "standup", "team_id": TEAM_ID }),
            "attendance.standup.get",
            "This team no longer exists.",
            "Check the team_id with list_teams.",
        ),
    ] {
        server
            .staff
            .answer(method, Answer::refusal(404, "NOT_FOUND", message));
        assert_eq!(
            server.call(TOOL, arguments).await.error(),
            format!("NOT_FOUND: {message} {hint}")
        );
    }
    // A report that is too large to read says how to ask for less.
    server.staff.answer(
        "attendance.report",
        Answer::refusal(
            413,
            "RESPONSE_TOO_LARGE",
            "The result is too large. Narrow by batch or schedule, or ask for a smaller page.",
        ),
    );
    assert_eq!(
        server
            .call(TOOL, json!({ "mode": "summary", "batch": "all" }))
            .await
            .error(),
        "RESPONSE_TOO_LARGE: The result is too large. Narrow by batch or schedule, or ask for a \
         smaller page. Ask for a shorter period with from and to, or for one meeting with \
         series_id or team_id."
    );
}

// ---------------------------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ordinary_pages_fit_whole_and_a_page_of_long_text_is_cut_to_fit() {
    let server = server().await;
    // The largest page of people, each with every field a meeting shows: well within the cap.
    let ordinary: Vec<Value> = (0..300)
        .map(|number| person_row(number, "Present"))
        .collect();
    server
        .staff
        .answer("attendance.session", meeting_of(ordinary));
    let reply = server
        .call(
            TOOL,
            json!({ "mode": "session", "session_id": SESSION_ID, "page_size": 50 }),
        )
        .await;
    let answer = reply.json();
    assert_eq!(answer["people"].as_array().unwrap().len(), 50);
    assert_eq!(answer["truncated"], false);
    assert_eq!(
        answer["page"],
        json!({ "page": 1, "page_size": 50, "total": 300, "has_more": true })
    );
    assert!(
        reply.text.len() < HARD_CAP_BYTES / 2,
        "{} bytes for 50 people",
        reply.text.len()
    );
    assert_nothing_leaked(&reply);

    // Fifty people whose names and batches are as long as their fields allow, in a script of
    // three bytes a character.
    let long: Vec<Value> = (0..50)
        .map(|number| {
            let mut row = person_row(number, "Present");
            row["name"] = json!("नाम ".repeat(100));
            row["batch"] = json!("बैच ".repeat(100));
            row["flags"] = json!(["झंडा ".repeat(40), "झंडा ".repeat(40)]);
            row
        })
        .collect();
    server.staff.answer("attendance.session", meeting_of(long));
    let reply = server
        .call(
            TOOL,
            json!({ "mode": "session", "session_id": SESSION_ID, "page_size": 50 }),
        )
        .await;
    assert!(
        reply.text.len() <= HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    let kept = answer["people"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        format!(
            "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
             with page_size {kept} or less to page through all of them. Ask for a smaller \
             page_size, or for one status, batch or schedule."
        )
    );
    assert_eq!(answer["page"]["has_more"], true);
    let name = answer["people"][0]["name"].as_str().unwrap();
    assert!(name.ends_with(CUT_MARKER), "{name}");
    assert_eq!(
        answer["people"][kept - 1]["application_id"],
        format!("OL-00000000-0000-4000-8000-{:012}", kept - 1)
    );
    assert_nothing_leaked(&reply);

    // The same for the rows of a summary.
    let groups: Vec<Value> = (0..50)
        .map(|number| {
            group(
                &format!("OL-00000000-0000-4000-8000-{number:012}"),
                &"𝒜".repeat(400),
                json!(90),
                1,
            )
        })
        .map(|mut group| {
            group["batch"] = json!("𝒜".repeat(400));
            group
        })
        .collect();
    server
        .staff
        .answer("attendance.report", report_of("intern", groups));
    let reply = server
        .call(
            TOOL,
            json!({ "mode": "summary", "batch": "all", "page_size": 50 }),
        )
        .await;
    assert!(reply.text.len() <= HARD_CAP_BYTES);
    let answer = reply.json();
    let kept = answer["summary"].as_array().unwrap().len();
    assert!((1..50).contains(&kept), "{kept}");
    assert_eq!(answer["truncated"], true);
    assert!(
        answer["narrow_by"]
            .as_str()
            .unwrap()
            .ends_with("Ask for a smaller page_size, a shorter period, one batch or one meeting.")
    );
    // The totals are whole, whatever became of the rows.
    assert_eq!(answer["totals"], totals());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_standup_of_long_texts_has_them_shortened_and_says_so() {
    let server = server().await;
    // Every text a standup shows as long as it can be, in a script of four bytes a character.
    let long = || json!("𝒜".repeat(2_000));
    let mut view = fixture("attendance__attendance_standup_get");
    let day = view["sessions"][1].clone();
    view["sessions"] = (0..10)
        .map(|number| {
            let mut day = day.clone();
            day["id"] = json!(format!("ATSN-{STANDUP_SERIES}-day-{number}"));
            day["cancelReason"] = long();
            day
        })
        .collect();
    view["team"]["name"] = long();
    view["team"]["mentorName"] = long();
    view["standup"]["title"] = long();
    view["plan"]["missing"] = json!([long(), long(), long(), long(), long()]);
    view["standup"]["failed"] = (0..40)
        .map(|number| {
            json!({
                "applicationId": format!("OL-00000000-0000-4000-8000-{number:012}"),
                "name": long(),
                "message": "CANARY-failed-message"
            })
        })
        .collect();
    server
        .staff
        .answer("attendance.standup.get", Answer::data(view));

    let reply = server
        .call(TOOL, json!({ "mode": "standup", "team_id": TEAM_ID }))
        .await;
    assert!(
        reply.text.len() <= HARD_CAP_BYTES,
        "{} bytes",
        reply.text.len()
    );
    let answer = reply.json();
    assert_eq!(answer["truncated"], true);
    assert_eq!(
        answer["narrow_by"],
        "Long texts in this answer were shortened to fit one reply. Open one day with \
         session_id."
    );
    // Nothing was dropped to make room: ten days, and the twenty members that are named of the
    // forty who could not be registered.
    assert_eq!(answer["sessions"].as_array().unwrap().len(), 10);
    let failed = answer["standup"]["registration_failed"].as_array().unwrap();
    assert_eq!(failed.len(), 20);
    assert_eq!(answer["standup"]["more_registration_failed"], 20);
    assert_eq!(
        failed[19]["application_id"],
        "OL-00000000-0000-4000-8000-000000000019"
    );
    assert!(
        answer["sessions"][0]["cancel_reason"]
            .as_str()
            .unwrap()
            .ends_with(CUT_MARKER)
    );
    assert_nothing_leaked(&reply);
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

    assert_eq!(tool["title"], "Attendance at meetings and team standups");
    let description = tool["description"].as_str().unwrap();
    assert!(description.starts_with("Attendance page: "));
    for said in [
        "Returns, by mode",
        "meetings: the meeting series",
        "summary: totals and a row per intern, day, week, month or batch",
        "attendance_percent",
        "intern: one intern's totals",
        "sessions: the days one series met",
        "session: one meeting with a row per person",
        "application_id, name, email",
        "standup: one team's standup",
        "who missed a meeting (status Absent)",
        "Never returns Zoom meeting ids, join or host links",
        "not matched to an intern (they are counted)",
        "Needs the admin role",
        "a team's mentor can use mode standup for their own team",
    ] {
        assert!(description.contains(said), "{said}: {description}");
    }
    assert!(description.len() <= 1_024, "{}", description.len());

    let schema = &tool["inputSchema"];
    assert_eq!(schema["type"], "object");
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(
        schema["required"],
        json!(["mode"]),
        "the mode is the one thing that has to be said"
    );
    let properties = schema["properties"].as_object().unwrap();
    let mut names: Vec<&str> = properties.keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "application_id",
            "batch",
            "from",
            "group_by",
            "mode",
            "page",
            "page_size",
            "schedule",
            "series_id",
            "session_id",
            "sort_by",
            "sort_dir",
            "status",
            "team_id",
            "to"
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
        without_description("mode"),
        json!({
            "type": "string",
            "enum": ["meetings", "summary", "intern", "sessions", "session", "standup"]
        })
    );
    assert_eq!(
        without_description("group_by"),
        json!({ "type": "string", "enum": ["intern", "day", "week", "month", "batch"] })
    );
    assert_eq!(
        without_description("status"),
        json!({
            "type": "string",
            "enum": [
                "Present", "Late", "Partial", "Absent", "Excused", "Pending", "Requires review",
                "Cancelled"
            ]
        })
    );
    assert_eq!(
        without_description("sort_by"),
        json!({ "type": "string", "enum": ["attendance_percent", "absent"] })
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
        without_description("page_size"),
        json!({ "type": "integer", "minimum": 1, "maximum": 50 })
    );
    assert_eq!(
        without_description("page"),
        json!({ "type": "integer", "minimum": 1, "maximum": 100000 })
    );
    for text in [
        "series_id",
        "team_id",
        "session_id",
        "application_id",
        "from",
        "to",
        "batch",
    ] {
        assert_eq!(
            without_description(text),
            json!({ "type": "string" }),
            "{text}"
        );
    }
    // What each mode needs is said where the mode is chosen, and the batch rule where the
    // batch is.
    let mode = properties["mode"]["description"].as_str().unwrap();
    for said in [
        "intern: one intern's totals for a period; needs application_id",
        "needs series_id or team_id",
        "session: one meeting with a row per person; needs session_id",
        "standup: one team's standup",
        "Every mode but standup needs the admin role",
    ] {
        assert!(mode.contains(said), "{said}: {mode}");
    }
    let batch = properties["batch"]["description"].as_str().unwrap();
    assert!(
        batch.contains("for summary the current batch")
            && batch.contains("unless series_id, team_id or group_by batch is given"),
        "{batch}"
    );
}

// Kept at the end: only used by the tests above through `fixture`.
#[test]
fn the_fixtures_hide_what_the_tests_look_for() {
    let all: String = READS
        .iter()
        .filter(|(method, _)| *method != "program.batches")
        .map(|(_, name)| fixture(name).to_string().to_lowercase())
        .collect();
    for hidden in NEVER_IN_AN_ANSWER {
        if hidden.contains('_') {
            continue; // how an answer would spell a field of a fixture; checked below
        }
        assert!(
            all.contains(&hidden.to_lowercase()),
            "{hidden} is not in a fixture, so its absence from an answer proves nothing"
        );
    }
    // What the staff API takes out of these replies is in the fixtures all the same, so that a
    // keep-list which asked for it would be caught.
    for field in [
        "zoommeetingid",
        "hostemail",
        "standuphost",
        "zoomemail",
        "zoomcheck",
        "syncmessage",
        "synclog",
        "groupkey",
        "suggestions",
        "resolutions",
        "recordid",
        "matchedby",
        "corrections",
        "autodecisionshold",
        "registrationerror",
        "closeerror",
        "correctionreason",
        "\"rows\"",
    ] {
        assert!(all.contains(field), "{field}");
    }
    assert!(all.contains("zoom.us/j/") && all.contains("join.slack.com/t/"));
    // Every fixture hides a link or a number in a text that is shown, and a canary in one that
    // is not.
    for (method, name) in READS
        .iter()
        .filter(|(method, _)| *method != "program.batches")
    {
        let text = fixture(name).to_string();
        assert!(
            text.contains("zoom.us/j/") || text.contains("join.slack.com/t/"),
            "{name}"
        );
        assert!(text.contains("98765 43210"), "{name}");
        // One day of a standup is the only reply that holds nothing this tool leaves out: the
        // portal itself sends a mentor no more than is shown.
        assert_eq!(
            text.contains("CANARY"),
            *method != "attendance.standup.session",
            "{name}"
        );
    }
}
