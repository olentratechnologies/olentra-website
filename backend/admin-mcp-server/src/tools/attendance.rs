//! The Attendance page: `get_attendance`.
//!
//! One tool with six modes, chosen by the required `mode` argument. Each is one read:
//!
//! - `meetings`: the meeting series there are, from `attendance.setup`.
//! - `summary`: totals and groups for a period, from `attendance.report`.
//! - `intern`: one intern's totals for a period. The staff API has no read about one person's
//!   attendance, so this is the report grouped by intern with the one group kept.
//! - `sessions`: the days one series met, from `attendance.sessions`.
//! - `session`: one meeting and who attended, from `attendance.session`.
//! - `standup`: one team's standup, from `attendance.standup.get`, and one of its days with a
//!   `session_id`, from `attendance.standup.session`.
//!
//! The first five are an admin's. The standup reads are checked inside the portal's own
//! service, per team: an admin, or the mentor of that very team. So for anyone but an admin the
//! tool offers that mode alone, and what the portal refuses is passed on in its words.
//!
//! What never leaves, whatever is sent: Zoom meeting ids, join and host links, the host's email,
//! the email a person registered with at Zoom, what Zoom said when a call to it failed, why a
//! record was corrected, and the names of people in a meeting who were not matched to an intern.
//! Those are counted. `attendance.report` is never sent `rows`.
//!
//! Three of the reads give a list without pages (the groups of a report, the days of a series,
//! the people of a meeting). Each is read whole and paged here, so the totals are exact.

use std::{cmp::Ordering, collections::BTreeMap};

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    applications::{Schedule, SortDirection},
    common::{
        self, Answer, BatchBasis, IdKind, NamedCount, Needs, Scope, Section, ToolError, ToolResult,
        ToolSpec, UNREADABLE,
    },
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{self, Day, Nullable, Page, Tolerant, keep, shown},
    staff_api::{Call, StaffApiError, WhoAmI},
};

const MEETINGS: Section = Section {
    name: "meetings",
    needs: Needs::Admin,
    reads: &["attendance.setup"],
};
const SUMMARY: Section = Section {
    name: "summary",
    needs: Needs::Admin,
    reads: &["attendance.report"],
};
const INTERN: Section = Section {
    name: "intern",
    needs: Needs::Admin,
    reads: &["attendance.report"],
};
const SESSIONS: Section = Section {
    name: "sessions",
    needs: Needs::Admin,
    reads: &["attendance.sessions"],
};
const SESSION: Section = Section {
    name: "session",
    needs: Needs::Admin,
    reads: &["attendance.session"],
};
/// The policy lets every staff member call the two standup reads, and the portal's service then
/// lets in an admin or the team's own mentor. The staff API lists the two methods for a key
/// only when its role can ever pass that check, which is what this part goes by.
const STANDUP: Section = Section {
    name: "standup",
    needs: Needs::AnyStaff,
    reads: &["attendance.standup.get", "attendance.standup.session"],
};

pub(crate) const GET_ATTENDANCE: ToolSpec = ToolSpec {
    name: "get_attendance",
    sections: &[MEETINGS, SUMMARY, INTERN, SESSIONS, SESSION, STANDUP],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&GET_ATTENDANCE];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// A report covers the last 30 days when no period is given, as the dashboard's does.
const DEFAULT_PERIOD_DAYS: i64 = 30;
/// `attendance.report` refuses a period of more than this many days.
const LONGEST_PERIOD_DAYS: i64 = 400;
/// `attendance.report` reads the newest 50,000 records of a period and no more, without saying
/// so. A report this close to that is said to be possibly cut.
const RECORDS_NEARLY_ALL: u64 = 40_000;
/// With a batch or a schedule the report's own total says nothing about that limit. From a
/// period of this many days on, the answer says so.
const LONG_PERIOD_DAYS: i64 = 90;
/// The most days `attendance.sessions` lists.
const SESSIONS_READ: u64 = 120;
/// How many teams without a standup, and how many failed registrations, are named.
const TEAMS_NAMED: usize = 20;
const REGISTRATIONS_NAMED: usize = 20;
/// A team's standup shows its last ten days; the limit only bounds a broken reply.
const STANDUP_DAYS_SHOWN: usize = 10;
const DAYS_OF_A_WEEK: usize = 7;
const REASON_CHARS: usize = 200;
const DESCRIPTION_CHARS: usize = 200;

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// How many attendance records of required meetings there are, and where they stand.
    struct Tally {
        required: u64,
        counts: StatusCounts,
        /// Those with a final result that counts: present, late, partial or absent.
        counted: u64,
        /// Present or late.
        attended: u64,
        /// `attended` out of `counted`; `null` while nothing is counted.
        percent: f64,
    }
}

keep! {
    /// The portal's eight attendance statuses. They are a fixed list, so each has a field.
    struct StatusCounts {
        #[serde(rename = "Present")]
        present: u64,
        #[serde(rename = "Late")]
        late: u64,
        #[serde(rename = "Partial")]
        partial: u64,
        #[serde(rename = "Absent")]
        absent: u64,
        #[serde(rename = "Excused")]
        excused: u64,
        #[serde(rename = "Pending")]
        pending: u64,
        #[serde(rename = "Requires review")]
        requires_review: u64,
        #[serde(rename = "Cancelled")]
        cancelled: u64,
    }
}

keep! {
    /// When someone counts as present: the rule of a series, copied to each of its days.
    struct Policy {
        grace_minutes: u64,
        min_percent: f64,
        min_minutes: u64,
        required: bool,
    }
}

keep! {
    /// `attendance.setup`. The Zoom webhook counters, the host account of standups and the
    /// batch names are left out by not being here.
    struct Setup {
        connection: Connection,
        series: Vec<SeriesRow>,
        teams: Vec<StandupTeamRow>,
    }
}

keep! {
    struct Connection {
        zoom: bool,
        webhook: bool,
        link_key: bool,
    }
}

keep! {
    /// One meeting series. Its Zoom meeting id, what the last check with Zoom found, who changed
    /// it and why its results are on hold are left out by not being here.
    struct SeriesRow {
        id: String,
        title: String,
        description: String,
        start_time: String,
        duration_minutes: u64,
        days: Vec<String>,
        eligibility: Eligibility,
        policy: Policy,
        active: bool,
        auto_decisions: bool,
        /// `null` for a meeting of a whole batch; a team's id for that team's standup.
        team_id: Nullable<String>,
        eligible_count: u64,
        registered_count: u64,
        failed_count: u64,
    }
}

keep! {
    /// Who a meeting of a whole batch is for. An empty list means "every one".
    struct Eligibility {
        batches: Vec<String>,
        schedules: Vec<String>,
        /// Interns whose team has a standup of its own are not expected at this meeting.
        skip_team_standups: bool,
    }
}

keep! {
    /// A team as the Attendance page lists it beside the meetings.
    struct StandupTeamRow {
        id: String,
        name: String,
        batch: String,
        status: String,
        mentor_name: String,
        member_count: u64,
        has_project: bool,
        /// `null` when the team has no standup yet.
        series_id: Nullable<String>,
        plan: Nullable<Plan>,
    }
}

keep! {
    /// A standup that is planned and not set up yet. `error` is what Zoom said when setting it
    /// up failed: only whether there is one is used.
    struct Plan {
        days: Vec<String>,
        start_time: String,
        duration_minutes: u64,
        missing: Vec<String>,
        error: String,
    }
}

keep! {
    /// `attendance.report`. Its `rows`, one per person and meeting, are never asked for and are
    /// left out by not being here.
    struct Report {
        from: String,
        to: String,
        total: Tally,
        groups: Vec<GroupRow>,
        percent_rule: String,
    }
}

keep! {
    /// One group of a report: a tally, and what it is the tally of. `key` is an application id,
    /// a day, the Monday of a week, a month or a batch.
    struct GroupRow {
        key: String,
        label: String,
        batch: String,
        schedule_id: String,
        required: u64,
        counts: StatusCounts,
        counted: u64,
        attended: u64,
        percent: f64,
    }
}

keep! {
    struct SessionList {
        items: Vec<SessionRow>,
        auto_decisions: bool,
    }
}

keep! {
    /// One day's meeting of a series. What the sync with Zoom said, its log and the times of
    /// its tries are left out by not being here.
    struct SessionRow {
        id: String,
        series_id: String,
        date: String,
        title: String,
        scheduled_start_at: String,
        scheduled_end_at: String,
        actual_start_at: String,
        actual_end_at: String,
        /// `false` for a meeting held on a day or at a time outside the schedule: it counts
        /// for nobody.
        scheduled: bool,
        status: String,
        cancel: Cancel,
        sync_status: String,
        /// `null` until the result is final.
        finalized_at: Nullable<String>,
        counts: Tally,
        unresolved_count: u64,
    }
}

keep! {
    /// Why a meeting was cancelled. Who cancelled it is left out.
    struct Cancel {
        reason: String,
    }
}

keep! {
    /// `attendance.session`. The people nobody could match to an intern, the staff who sat in
    /// and the decisions about them are only counted.
    struct SessionDetail {
        session: SessionRow,
        auto_decisions: bool,
        #[serde(rename = "final")]
        is_final: bool,
        items: Vec<PersonRow>,
        counts: Tally,
        calculated: Tally,
        expected: u64,
        connected_now: u64,
        unresolved: Vec<Counted>,
        guests: Vec<Counted>,
        percent_rule: String,
    }
}

keep! {
    /// One person's record for one meeting. The record's id, the email they registered with at
    /// Zoom, how they were matched and what was written when the record was corrected are left
    /// out by not being here.
    struct PersonRow {
        application_id: String,
        name: String,
        email: String,
        batch: String,
        schedule_id: String,
        expected: bool,
        metrics: Metrics,
        connected_now: bool,
        provisional_status: String,
        calculated_status: String,
        effective_status: String,
        /// An admin's correction. Only whether there is one is used.
        #[serde(rename = "override")]
        correction: Correction,
        flags: Vec<String>,
    }
}

keep! {
    struct Metrics {
        first_join_at: String,
        last_leave_at: String,
        /// The seconds that counted: connected, and inside the meeting's time.
        credited_seconds: u64,
        /// `credited_seconds` as a share of the meeting's time.
        percent: f64,
        late_seconds: u64,
    }
}

keep! {
    struct Correction {
        status: String,
    }
}

/// An entry of a list that is only counted: nothing of it is read, so nothing of it can leave.
struct Counted;

impl Tolerant for Counted {
    fn from_object<'de, A: serde::de::MapAccess<'de>>(
        mut object: A,
    ) -> Result<Option<Self>, A::Error> {
        while object
            .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
            .is_some()
        {}
        Ok(Some(Self))
    }
}

keep! {
    /// `attendance.standup.get`. The Zoom meeting id, the host's email, the limits and what the
    /// form offers are left out by not being here.
    struct StandupView {
        team: StandupTeam,
        plan: Nullable<Plan>,
        standup: Nullable<StandupRow>,
        sessions: Vec<StandupDayRow>,
    }
}

keep! {
    struct StandupTeam {
        id: String,
        name: String,
        status: String,
        mentor_name: String,
        member_count: u64,
        has_project: bool,
    }
}

keep! {
    /// A team's standup. The three `*_error` texts are what Zoom said: only whether there is
    /// one is used.
    struct StandupRow {
        id: String,
        title: String,
        start_time: String,
        duration_minutes: u64,
        days: Vec<String>,
        last_date: String,
        policy: Policy,
        active: bool,
        auto_decisions: bool,
        expected: u64,
        registered: u64,
        failed: Vec<FailedRow>,
        registration_error: String,
        close_error: String,
        managed: bool,
        next: Next,
    }
}

keep! {
    /// A member who could not be registered. What Zoom said about it is left out.
    struct FailedRow {
        application_id: String,
        name: String,
    }
}

keep! {
    struct Next {
        date: String,
        start_at: String,
        end_at: String,
        status: String,
        session_id: String,
    }
}

keep! {
    /// One of a standup's last days, as the standup read lists them.
    struct StandupDayRow {
        id: String,
        date: String,
        status: String,
        scheduled_start_at: String,
        cancel_reason: String,
        counts: Tally,
        #[serde(rename = "final")]
        is_final: bool,
        sync_status: String,
        unresolved_count: u64,
        scheduled: bool,
    }
}

keep! {
    struct StandupSession {
        session: StandupSessionHead,
        #[serde(rename = "final")]
        is_final: bool,
        /// How many people in the meeting were not matched to a member.
        unidentified: u64,
        items: Vec<StandupPersonRow>,
    }
}

keep! {
    struct StandupSessionHead {
        id: String,
        date: String,
        status: String,
        scheduled_start_at: String,
        cancel_reason: String,
        sync_status: String,
    }
}

keep! {
    struct StandupPersonRow {
        application_id: String,
        name: String,
        expected: bool,
        connected_now: bool,
        status: String,
        calculated_status: String,
        first_join_at: String,
        credited_seconds: u64,
        excused_or_corrected: bool,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// A tally as every mode shows it. `attendance_percent` is `attended` out of `counted`, and
    /// is left out while nothing is counted.
    struct TallyShown {
        required: u64,
        counted: u64,
        attended: u64,
        attendance_percent: f64,
        present: u64,
        late: u64,
        partial: u64,
        absent: u64,
        excused: u64,
        pending: u64,
        requires_review: u64,
        cancelled: u64,
    }
}

impl TallyShown {
    fn of(
        required: Option<u64>,
        counts: Option<StatusCounts>,
        counted: Option<u64>,
        attended: Option<u64>,
        percent: Option<f64>,
    ) -> Self {
        let counts = counts.unwrap_or_default();
        Self {
            required,
            counted,
            attended,
            attendance_percent: percent,
            present: counts.present,
            late: counts.late,
            partial: counts.partial,
            absent: counts.absent,
            excused: counts.excused,
            pending: counts.pending,
            requires_review: counts.requires_review,
            cancelled: counts.cancelled,
        }
    }

    fn from_tally(tally: Option<Tally>) -> Self {
        let tally = tally.unwrap_or_default();
        Self::of(
            tally.required,
            tally.counts,
            tally.counted,
            tally.attended,
            tally.percent,
        )
    }
}

shown! {
    struct PolicyShown {
        required: bool,
        late_after_minutes: u64,
        /// The share of a meeting someone has to be connected for to count as present.
        present_at_percent: f64,
        present_at_minutes: u64,
    }
}

fn shown_policy(policy: Option<Policy>) -> Option<PolicyShown> {
    policy.map(|policy| PolicyShown {
        required: policy.required,
        late_after_minutes: policy.grace_minutes,
        present_at_percent: policy.min_percent,
        present_at_minutes: policy.min_minutes,
    })
}

shown! {
    /// One meeting series.
    struct MeetingShown {
        series_id: String,
        title: String,
        /// `batch_meeting` or `team_standup`.
        kind: &'static str,
        team_id: String,
        description: String,
        days: Vec<String>,
        start_time: String,
        duration_minutes: u64,
        active: bool,
        /// Who it is for. Left out when it is for every batch, or for both schedules.
        batches: Vec<String>,
        schedules: Vec<String>,
        /// `true`: interns whose team has a standup of its own are not expected here.
        leaves_out_teams_with_own_standup: bool,
        policy: PolicyShown,
        /// Whether results count by themselves once a day is final.
        automatic_results: bool,
        expected_count: u64,
        registered_count: u64,
        registration_failed_count: u64,
    }
}

#[derive(Serialize)]
struct MeetingCounts {
    batch_meetings: usize,
    team_standups: usize,
    /// How many of all of them are switched on.
    active: usize,
}

shown! {
    struct WithoutStandupShown {
        count: usize,
        teams: Vec<StandupTeamShown>,
        more_teams: usize,
    }
}

shown! {
    struct StandupTeamShown {
        team_id: String,
        name: String,
        batch: String,
        status: String,
        mentor: String,
        member_count: u64,
        has_project: bool,
        planned: PlanShown,
    }
}

shown! {
    /// A standup that is planned and not running yet.
    struct PlanShown {
        days: Vec<String>,
        start_time: String,
        duration_minutes: u64,
        /// What the team still needs before it starts: members, a mentor, a project.
        waiting_for: Vec<String>,
        /// `true` when setting it up failed. The dashboard shows what went wrong.
        setting_up_failed: bool,
    }
}

#[derive(Serialize)]
struct ConnectionShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    zoom_connected: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    webhook_configured: Option<bool>,
    /// Whether the server can keep each person's own way into a meeting.
    #[serde(skip_serializing_if = "Option::is_none")]
    personal_links_ready: Option<bool>,
}

/// One group of a report: who or what it is about, and its tally beside that.
#[derive(Default, Serialize)]
struct GroupShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    application_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    day_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    week_starts_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    month: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    batch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedule: Option<String>,
    #[serde(flatten)]
    tally: TallyShown,
}

shown! {
    struct PeriodShown {
        from_on: String,
        to_on: String,
        note: &'static str,
    }
}

/// What a report was narrowed to and how its rows were ordered, said back.
#[derive(Default, Serialize)]
struct ReportFilters {
    #[serde(skip_serializing_if = "Option::is_none")]
    series_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    team_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sort_by: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sort_dir: Option<&'static str>,
}

impl ReportFilters {
    fn says_nothing(&self) -> bool {
        self.series_id.is_none()
            && self.team_id.is_none()
            && self.sort_by.is_none()
            && self.sort_dir.is_none()
    }
}

/// One intern's totals, or that the report holds none for them.
#[derive(Serialize)]
struct InternShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    application_id: Option<String>,
    in_the_report: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    batch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedule: Option<String>,
    #[serde(flatten)]
    tally: TallyShown,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

/// One day's meeting in a list of days.
#[derive(Default, Serialize)]
struct DayShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    meeting_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scheduled_start_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    actual_start_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    actual_end_at: Option<String>,
    /// `false` for a meeting outside the schedule, which counts for nobody.
    #[serde(skip_serializing_if = "Option::is_none")]
    scheduled: Option<bool>,
    /// Whether the day's result is final.
    #[serde(skip_serializing_if = "Option::is_none")]
    final_result: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cancel_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sync_status: Option<String>,
    /// How many people in the meeting were not matched to an intern.
    #[serde(skip_serializing_if = "Option::is_none")]
    unidentified_count: Option<u64>,
    #[serde(flatten)]
    tally: TallyShown,
}

shown! {
    struct SeriesShown {
        series_id: String,
        team_id: String,
        automatic_results: bool,
    }
}

shown! {
    /// The head of one meeting.
    struct SessionShown {
        session_id: String,
        series_id: String,
        team_id: String,
        meeting_on: String,
        title: String,
        status: String,
        scheduled_start_at: String,
        scheduled_end_at: String,
        actual_start_at: String,
        actual_end_at: String,
        scheduled: bool,
        final_result: bool,
        automatic_results: bool,
        cancel_reason: String,
        sync_status: String,
    }
}

shown! {
    /// One person at one meeting. `status` is the result that counts; `calculated_status` is
    /// what their connection times say, which is the result once results count by themselves.
    struct PersonShown {
        application_id: String,
        name: String,
        email: String,
        batch: String,
        schedule: String,
        status: String,
        calculated_status: String,
        expected: bool,
        /// `true` while they are in the meeting; left out otherwise.
        connected_now: bool,
        first_join_at: String,
        last_leave_at: String,
        /// The minutes that counted: connected, and inside the meeting's time.
        minutes_credited: u64,
        minutes_late: u64,
        /// `minutes_credited` as a share of the meeting's time, 0 to 100.
        percent_of_meeting: f64,
        /// `true` when an admin corrected or excused this record; left out otherwise.
        corrected: bool,
        flags: Vec<String>,
    }
}

/// One person, with the two statuses a filter compares as they were read.
struct Person {
    shown: PersonShown,
    status: Option<String>,
    calculated: Option<String>,
}

impl Person {
    /// The dashboard's own rule for its status filter: the result that counts, or what the
    /// connection times say.
    fn has(&self, status: AttendanceStatus) -> bool {
        let is =
            |found: Option<&str>| found.is_some_and(|found| found.trim() == status.as_stored());
        is(self.status.as_deref()) || is(self.calculated.as_deref())
    }
}

/// The counts of one meeting: the people, and the tally of their results.
#[derive(Serialize)]
struct SessionCounts {
    #[serde(skip_serializing_if = "Option::is_none")]
    expected: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    connected_now: Option<u64>,
    #[serde(flatten)]
    tally: TallyShown,
}

/// People in a meeting who are not interns of it, counted and never named.
#[derive(Serialize)]
struct UnidentifiedShown {
    /// People nobody could match to an intern.
    #[serde(skip_serializing_if = "Option::is_none")]
    participants: Option<u64>,
    /// Staff who sat in, and people an admin marked as "not an intern".
    #[serde(skip_serializing_if = "Option::is_none")]
    guests: Option<u64>,
}

#[derive(Serialize)]
struct PeopleFilters {
    status: &'static str,
    matches: &'static str,
}

/// The people of one standup day, counted here: the standup read sends no counts with them.
#[derive(Serialize)]
struct CountedHere {
    people: usize,
    expected: usize,
    connected_now: usize,
    statuses: Vec<NamedCount>,
    calculated_statuses: Vec<NamedCount>,
}

shown! {
    struct StandupTeamHead {
        team_id: String,
        name: String,
        status: String,
        mentor: String,
        member_count: u64,
        has_project: bool,
    }
}

shown! {
    struct StandupShown {
        /// `false` when the team has no standup yet.
        set_up: bool,
        series_id: String,
        title: String,
        days: Vec<String>,
        start_time: String,
        duration_minutes: u64,
        /// The last day the standup is scheduled for.
        last_meeting_on: String,
        active: bool,
        /// `true` when the portal runs the meeting itself; `false` for the mentor's own.
        run_by_the_portal: bool,
        policy: PolicyShown,
        automatic_results: bool,
        expected_count: u64,
        registered_count: u64,
        registration_failed: Vec<FailedShown>,
        more_registration_failed: usize,
        /// What failed and still needs someone's attention. The dashboard shows the details.
        problems: Vec<&'static str>,
        next: NextShown,
        planned: PlanShown,
    }
}

shown! {
    struct FailedShown {
        application_id: String,
        name: String,
    }
}

shown! {
    struct NextShown {
        meeting_on: String,
        start_at: String,
        end_at: String,
        status: String,
        session_id: String,
    }
}

/// How many of `all` are left out when at most `shown` are shown; `None` when none are.
fn more_than(all: usize, shown: usize) -> Option<usize> {
    Some(all.saturating_sub(shown)).filter(|more| *more > 0)
}

/// Seconds as whole minutes, rounded as the dashboard rounds them.
fn minutes(seconds: Option<u64>) -> Option<u64> {
    seconds.map(|seconds| seconds.saturating_add(30) / 60)
}

/// The days of a week a meeting runs on: `mon` to `sun`.
fn shown_days(days: Option<Vec<String>>, scrub: Scrub) -> Option<Vec<String>> {
    days.map(|days| {
        days.into_iter()
            .take(DAYS_OF_A_WEEK)
            .filter_map(|day| common::text_field(Some(day), 12, scrub))
            .collect()
    })
}

/// A list of short names (batches, schedules, what a team still needs), each scrubbed and cut.
fn shown_names(names: Option<Vec<String>>, most: usize, scrub: Scrub) -> Option<Vec<String>> {
    names.map(|names| {
        names
            .into_iter()
            .take(most)
            .filter_map(|name| common::text_field(Some(name), 120, scrub))
            .collect()
    })
}

fn shown_plan(plan: Plan, scrub: Scrub) -> PlanShown {
    PlanShown {
        days: shown_days(plan.days, scrub),
        start_time: common::text_field(plan.start_time, 10, scrub),
        duration_minutes: plan.duration_minutes,
        waiting_for: shown_names(plan.missing, 5, scrub),
        setting_up_failed: plan
            .error
            .is_some_and(|error| !error.trim().is_empty())
            .then_some(true),
    }
}

fn shown_meeting(row: SeriesRow, scrub: Scrub) -> MeetingShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let (kind, team_id) = match row.team_id {
        Some(Nullable::Null) => (Some("batch_meeting"), None),
        Some(Nullable::Value(team)) => (Some("team_standup"), Some(team)),
        None => (None, None),
    };
    let eligibility = row.eligibility.unwrap_or_default();
    MeetingShown {
        series_id: common::id_field(row.id, scrub),
        title: text(row.title, 120),
        kind,
        team_id: common::id_field(team_id, scrub),
        description: text(row.description, DESCRIPTION_CHARS),
        days: shown_days(row.days, scrub),
        start_time: text(row.start_time, 10),
        duration_minutes: row.duration_minutes,
        active: row.active,
        // An empty list means "every batch" or "both schedules": said by leaving it out.
        batches: shown_names(eligibility.batches, 20, scrub).filter(|list| !list.is_empty()),
        schedules: shown_names(eligibility.schedules, 2, scrub).filter(|list| !list.is_empty()),
        leaves_out_teams_with_own_standup: eligibility.skip_team_standups.filter(|skips| *skips),
        policy: shown_policy(row.policy),
        automatic_results: row.auto_decisions,
        expected_count: row.eligible_count,
        registered_count: row.registered_count,
        registration_failed_count: row.failed_count,
    }
}

/// The teams that have no standup: those the portal says have no series.
fn shown_without_standup(teams: Vec<StandupTeamRow>, scrub: Scrub) -> WithoutStandupShown {
    let without: Vec<StandupTeamRow> = teams
        .into_iter()
        .filter(|team| matches!(team.series_id, Some(Nullable::Null)))
        .collect();
    let count = without.len();
    let teams = without
        .into_iter()
        .take(TEAMS_NAMED)
        .map(|team| StandupTeamShown {
            team_id: common::id_field(team.id, scrub),
            name: common::text_field(team.name, 120, scrub),
            batch: common::text_field(team.batch, common::BATCH_NAME_MAX_CHARS, scrub),
            status: common::text_field(team.status, 40, scrub),
            mentor: common::text_field(team.mentor_name, 120, scrub),
            member_count: team.member_count,
            has_project: team.has_project,
            planned: team
                .plan
                .and_then(Nullable::value)
                .map(|plan| shown_plan(plan, scrub)),
        })
        .collect();
    WithoutStandupShown {
        count: Some(count),
        teams: Some(teams),
        more_teams: more_than(count, TEAMS_NAMED),
    }
}

fn shown_group(row: GroupRow, group_by: GroupBy, scrub: Scrub) -> GroupShown {
    let tally = TallyShown::of(
        row.required,
        row.counts,
        row.counted,
        row.attended,
        row.percent,
    );
    let key = row.key;
    let key = |max_chars: usize| common::text_field(key.clone(), max_chars, scrub);
    match group_by {
        GroupBy::Intern => GroupShown {
            application_id: key(120),
            name: common::text_field(row.label, 120, scrub),
            batch: common::text_field(row.batch, common::BATCH_NAME_MAX_CHARS, scrub),
            schedule: common::text_field(row.schedule_id, 20, scrub),
            tally,
            ..GroupShown::default()
        },
        GroupBy::Day => GroupShown {
            day_on: key(30),
            tally,
            ..GroupShown::default()
        },
        GroupBy::Week => GroupShown {
            week_starts_on: key(30),
            tally,
            ..GroupShown::default()
        },
        GroupBy::Month => GroupShown {
            month: key(30),
            tally,
            ..GroupShown::default()
        },
        GroupBy::Batch => GroupShown {
            batch: key(common::BATCH_NAME_MAX_CHARS),
            tally,
            ..GroupShown::default()
        },
    }
}

/// Whether a day's result is final: told by `finalizedAt`, which is `null` until it is.
fn is_final(finalized_at: Option<&Nullable<String>>) -> Option<bool> {
    finalized_at.map(|at| matches!(at, Nullable::Value(_)))
}

fn shown_day(row: SessionRow, scrub: Scrub) -> DayShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    DayShown {
        session_id: common::id_field(row.id, scrub),
        meeting_on: text(row.date, 30),
        title: text(row.title, 120),
        status: text(row.status, 40),
        scheduled_start_at: text(row.scheduled_start_at, 40),
        actual_start_at: text(row.actual_start_at, 40),
        actual_end_at: text(row.actual_end_at, 40),
        scheduled: row.scheduled,
        final_result: is_final(row.finalized_at.as_ref()),
        cancel_reason: text(row.cancel.and_then(|cancel| cancel.reason), REASON_CHARS),
        sync_status: text(row.sync_status, 40),
        unidentified_count: row.unresolved_count,
        tally: TallyShown::from_tally(row.counts),
    }
}

fn shown_standup_day(row: StandupDayRow, scrub: Scrub) -> DayShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    DayShown {
        session_id: common::id_field(row.id, scrub),
        meeting_on: text(row.date, 30),
        status: text(row.status, 40),
        scheduled_start_at: text(row.scheduled_start_at, 40),
        scheduled: row.scheduled,
        final_result: row.is_final,
        cancel_reason: text(row.cancel_reason, REASON_CHARS),
        sync_status: text(row.sync_status, 40),
        unidentified_count: row.unresolved_count,
        tally: TallyShown::from_tally(row.counts),
        ..DayShown::default()
    }
}

/// The status the connection times give. While a meeting runs it is the one the person is
/// heading for, unless that is "Absent": nobody is called absent before the meeting is over.
fn calculated_status(calculated: Option<String>, provisional: Option<String>) -> Option<String> {
    let said = |status: &String| !status.trim().is_empty();
    calculated
        .filter(said)
        .or_else(|| provisional.filter(|status| said(status) && status.trim() != "Absent"))
}

fn person(row: PersonRow, scrub: Scrub) -> Person {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let metrics = row.metrics.unwrap_or_default();
    let calculated = calculated_status(row.calculated_status, row.provisional_status);
    let status = row.effective_status;
    Person {
        shown: PersonShown {
            application_id: common::id_field(row.application_id, scrub),
            name: text(row.name, 120),
            email: common::email_field(row.email, scrub),
            batch: text(row.batch, common::BATCH_NAME_MAX_CHARS),
            schedule: text(row.schedule_id, 20),
            status: text(status.clone(), 40),
            calculated_status: text(calculated.clone(), 40),
            expected: row.expected,
            connected_now: row.connected_now.filter(|now| *now),
            first_join_at: text(metrics.first_join_at, 40),
            last_leave_at: text(metrics.last_leave_at, 40),
            minutes_credited: minutes(metrics.credited_seconds),
            minutes_late: minutes(metrics.late_seconds),
            percent_of_meeting: metrics.percent,
            corrected: row.correction.map(|_| true),
            flags: row
                .flags
                .map(|flags| {
                    flags
                        .into_iter()
                        .take(5)
                        .filter_map(|flag| flag_in_words(flag, scrub))
                        .collect::<Vec<String>>()
                })
                .filter(|flags| !flags.is_empty()),
        },
        status,
        calculated,
    }
}

fn standup_person(row: StandupPersonRow, scrub: Scrub) -> Person {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let said = |status: &String| !status.trim().is_empty();
    let status = row.status.filter(said);
    let calculated = row.calculated_status.filter(said);
    Person {
        shown: PersonShown {
            application_id: common::id_field(row.application_id, scrub),
            name: text(row.name, 120),
            status: text(status.clone(), 40),
            calculated_status: text(calculated.clone(), 40),
            expected: row.expected,
            connected_now: row.connected_now.filter(|now| *now),
            first_join_at: text(row.first_join_at, 40),
            minutes_credited: minutes(row.credited_seconds),
            corrected: row.excused_or_corrected.filter(|corrected| *corrected),
            ..PersonShown::default()
        },
        status,
        calculated,
    }
}

/// What a flag the portal puts on a record says, in words. The dashboard explains its three
/// flags the same way; one this server does not know is passed on as the portal wrote it.
fn flag_in_words(flag: String, scrub: Scrub) -> Option<String> {
    let words = match flag.trim() {
        "unresolved-participants" => {
            "someone in the meeting was not identified and may be this person"
        }
        "shared-link" => "two different names used this person's own way in at the same time",
        "no-leave-time" => "no time of leaving was reported",
        _ => return common::text_field(Some(flag), 40, scrub),
    };
    Some(words.to_owned())
}

/// One page of a list this tool holds whole, and how many rows the list has.
fn page_of<T>(rows: Vec<T>, page: u64, page_size: u64) -> (Vec<T>, u64) {
    let total = u64::try_from(rows.len()).unwrap_or(u64::MAX);
    let skip =
        usize::try_from(page.saturating_sub(1).saturating_mul(page_size)).unwrap_or(usize::MAX);
    let take = usize::try_from(page_size).unwrap_or(usize::MAX);
    (rows.into_iter().skip(skip).take(take).collect(), total)
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// What the tool answers. (Not a doc comment: it would be served to the client beside the
// argument's own description.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum AttendanceMode {
    Meetings,
    Summary,
    Intern,
    Sessions,
    Session,
    Standup,
}

impl AttendanceMode {
    const fn name(self) -> &'static str {
        self.section().name
    }

    /// The part of the answer the mode returns, with what it needs from the role.
    const fn section(self) -> &'static Section {
        match self {
            Self::Meetings => &MEETINGS,
            Self::Summary => &SUMMARY,
            Self::Intern => &INTERN,
            Self::Sessions => &SESSIONS,
            Self::Session => &SESSION,
            Self::Standup => &STANDUP,
        }
    }
}

// What a report is grouped by.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum GroupBy {
    Intern,
    Day,
    Week,
    Month,
    Batch,
}

impl GroupBy {
    /// As `attendance.report` reads it, and as an answer says it back.
    const fn as_param(self) -> &'static str {
        match self {
            Self::Intern => "intern",
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
            Self::Batch => "batch",
        }
    }
}

/// How one person's attendance at one meeting stands. These are the portal's own spellings.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum AttendanceStatus {
    Present,
    Late,
    Partial,
    Absent,
    Excused,
    Pending,
    #[serde(rename = "Requires review")]
    RequiresReview,
    Cancelled,
}

impl AttendanceStatus {
    const fn as_stored(self) -> &'static str {
        match self {
            Self::Present => "Present",
            Self::Late => "Late",
            Self::Partial => "Partial",
            Self::Absent => "Absent",
            Self::Excused => "Excused",
            Self::Pending => "Pending",
            Self::RequiresReview => "Requires review",
            Self::Cancelled => "Cancelled",
        }
    }
}

// What the groups of a report can be ordered by here.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum AttendanceSort {
    AttendancePercent,
    Absent,
}

impl AttendanceSort {
    const fn name(self) -> &'static str {
        match self {
            Self::AttendancePercent => "attendance_percent",
            Self::Absent => "absent",
        }
    }

    /// The direction each is asked for most: the lowest attendance, the most absences.
    const fn usual_direction(self) -> SortDirection {
        match self {
            Self::AttendancePercent => SortDirection::Asc,
            Self::Absent => SortDirection::Desc,
        }
    }
}

/// The arguments of `get_attendance`. The comments are what an AI model reads. It has no
/// `Debug`: an id can name a person.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GetAttendanceArgs {
    /// What to return. meetings: the meeting series there are (meetings of a whole batch first,
    /// then team standups) with their series_id, and the teams that have no standup. summary:
    /// totals and one row per group_by for a period, for every meeting or for one (series_id
    /// or team_id). intern: one intern's totals for a period; needs application_id. sessions:
    /// the days one series met, newest first, each with its counts and its session_id; needs
    /// series_id or team_id. session: one meeting with a row per person; needs session_id.
    /// standup: one team's standup (schedule, next meeting, its last 10 days); needs team_id,
    /// and with session_id it returns that day with a row per person instead. Every mode but
    /// standup needs the admin role; standup is also for the mentor of that team.
    pub mode: AttendanceMode,
    /// A meeting series: its id starts with "ATS-" and is in the rows of mode meetings. For
    /// modes summary and intern (only that meeting is counted) and sessions.
    #[serde(default)]
    #[schemars(with = "String")]
    pub series_id: Option<String>,
    /// A team's id, which starts with "TEAM-" (list_teams shows it). For mode standup. In modes
    /// summary, intern and sessions it stands for that team's standup, in place of series_id.
    #[serde(default)]
    #[schemars(with = "String")]
    pub team_id: Option<String>,
    /// One meeting: its id starts with "ATSN-" and is in the rows of mode sessions and of mode
    /// standup. For mode session, and for mode standup to open one of the team's days.
    #[serde(default)]
    #[schemars(with = "String")]
    pub session_id: Option<String>,
    /// For mode intern: the person's application id. It starts with "OL-"; find it with
    /// list_interns or search_applications.
    #[serde(default)]
    #[schemars(with = "String")]
    pub application_id: Option<String>,
    /// For modes summary, intern and sessions: the first day of the period, YYYY-MM-DD, a day in
    /// India. Left out: 29 days before `to` for summary and intern (30 days in all), and no
    /// limit for sessions. For one day, give the same day as from and to.
    #[serde(default)]
    #[schemars(with = "String")]
    pub from: Option<String>,
    /// For modes summary, intern and sessions: the last day of the period, YYYY-MM-DD. Left out:
    /// today in India for summary and intern, no limit for sessions. A period can be at most
    /// 400 days long.
    #[serde(default)]
    #[schemars(with = "String")]
    pub to: Option<String>,
    /// For mode summary: what each row is about. intern (the default): one row per intern, by
    /// name. day, week (from its Monday) or month: one row per period, newest first. batch: one
    /// row per batch; without a batch argument it then covers every batch.
    #[serde(default)]
    #[schemars(with = "GroupBy")]
    pub group_by: Option<GroupBy>,
    /// For modes summary and session: only people of this batch, by its name (for example
    /// "Batch 2"), or "all" for every batch. A record keeps the batch the intern was in on the
    /// day of the meeting. Left out: for summary the current batch (the one new applications go
    /// to, which may have no interns yet) unless series_id, team_id or group_by batch is given;
    /// then, and for session, every batch.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// For modes summary and session: only full-time or only part-time interns.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// For mode session, and mode standup with session_id: only people whose status, or whose
    /// calculated_status, is this. Absent finds who missed the meeting. The counts of the answer
    /// stay those of everyone.
    #[serde(default)]
    #[schemars(with = "AttendanceStatus")]
    pub status: Option<AttendanceStatus>,
    /// For mode summary: order the rows by attendance_percent (lowest first; rows with no
    /// percent yet come last) or by absent (most absences first). Left out: as the dashboard
    /// orders them, by name for interns and batches and newest first for days, weeks and
    /// months.
    #[serde(default)]
    #[schemars(with = "AttendanceSort")]
    pub sort_by: Option<AttendanceSort>,
    /// For mode summary with sort_by: asc or desc, to turn the order around.
    #[serde(default)]
    #[schemars(with = "SortDirection")]
    pub sort_dir: Option<SortDirection>,
    /// Which page of the rows, from 1. Left out: 1. Not for mode intern, and for mode standup
    /// only with session_id.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100000))]
    pub page: Option<u32>,
    /// Rows per page, 1 to 50. Left out: 25.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 50))]
    pub page_size: Option<u32>,
}

use AttendanceMode as Mode;

/// The modes an argument belongs to.
const FOR_A_SERIES: &[Mode] = &[Mode::Summary, Mode::Intern, Mode::Sessions];
const FOR_A_TEAM: &[Mode] = &[Mode::Summary, Mode::Intern, Mode::Sessions, Mode::Standup];
const FOR_ONE_MEETING: &[Mode] = &[Mode::Session, Mode::Standup];
const FOR_ONE_INTERN: &[Mode] = &[Mode::Intern];
const FOR_A_PERIOD: &[Mode] = &[Mode::Summary, Mode::Intern, Mode::Sessions];
const FOR_THE_SUMMARY: &[Mode] = &[Mode::Summary];
const FOR_A_BATCH: &[Mode] = &[Mode::Summary, Mode::Session];
const FOR_ROWS: &[Mode] = &[
    Mode::Meetings,
    Mode::Summary,
    Mode::Sessions,
    Mode::Session,
    Mode::Standup,
];

/// `"a"`, `"a" and "b"`, or `"a", "b" and "c"`.
fn named(modes: &[Mode]) -> String {
    let names: Vec<String> = modes
        .iter()
        .map(|mode| format!("\"{}\"", mode.name()))
        .collect();
    match names.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
        _ => names.concat(),
    }
}

/// The refusal for an argument that the chosen mode has no use for. An argument that is quietly
/// ignored would let the caller take an unfiltered answer for a filtered one.
fn does_not_fit(argument: &str, mode: Mode, belongs: &[Mode]) -> ToolError {
    let modes = if belongs.len() == 1 { "mode" } else { "modes" };
    ToolError::invalid(format!(
        "{argument} does not go with mode \"{}\". It belongs to {modes} {}.",
        mode.name(),
        named(belongs)
    ))
}

/// An id argument that may be left out. Empty text counts as not given.
fn id_of(kind: IdKind, value: Option<String>) -> Result<Option<String>, ToolError> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(kind, id))
        .transpose()
}

/// The series a team's standup is: the portal makes its id from the team's.
fn standup_series(team_id: &str) -> String {
    format!("{}{team_id}", IdKind::Series.prefix())
}

/// A period runs from its first day to its last.
fn in_order(from: Day, to: Day) -> Result<(), ToolError> {
    if from > to {
        return Err(ToolError::invalid(format!(
            "from ({from}) is after to ({to}). Give the earlier day as from; left out, to is \
             today in India."
        )));
    }
    Ok(())
}

/// The period of a report, with the dashboard's own default: the 30 days that end today. The
/// portal refuses a report over more than 400 days, so such a period is not sent to it.
fn period(from: Option<Day>, to: Option<Day>, today: Day) -> Result<(Day, Day), ToolError> {
    let to = to.unwrap_or(today);
    let from = match from {
        Some(from) => from,
        None => to
            .plus_days(1 - DEFAULT_PERIOD_DAYS)
            .ok_or_else(|| ToolError::invalid("to is not a day a period can end on."))?,
    };
    in_order(from, to)?;
    if from.days_until(to) > LONGEST_PERIOD_DAYS {
        return Err(ToolError::invalid(format!(
            "A period can be at most {LONGEST_PERIOD_DAYS} days long; {from} to {to} is longer. \
             Give a later from or an earlier to."
        )));
    }
    Ok((from, to))
}

/// What one call asks for: its mode, with every id that mode cannot do without.
enum Asked {
    Meetings,
    Summary(ReportAsked),
    /// With the person's application id.
    Intern(ReportAsked, String),
    Days(DaysAsked),
    Meeting(MeetingAsked),
    /// With the team's id.
    Standup(String),
    /// With the team's id, and the day that is opened.
    StandupDay(String, MeetingAsked),
}

/// The arguments of the two report modes, checked.
struct ReportAsked {
    series_id: Option<String>,
    team_id: Option<String>,
    from: Option<Day>,
    to: Option<Day>,
    group_by: GroupBy,
    batch: Option<String>,
    schedule: Option<Schedule>,
    sort_by: Option<AttendanceSort>,
    sort_dir: Option<SortDirection>,
    page: u64,
    page_size: u64,
}

impl ReportAsked {
    /// The series to count, when one meeting was named: by its own id or through its team.
    fn series(&self) -> Option<String> {
        self.series_id
            .clone()
            .or_else(|| self.team_id.as_deref().map(standup_series))
    }
}

/// The arguments of mode `sessions`, checked.
struct DaysAsked {
    series: String,
    team_id: Option<String>,
    from: Option<Day>,
    to: Option<Day>,
    page: u64,
    page_size: u64,
}

/// The arguments of the two modes that open one meeting, checked.
struct MeetingAsked {
    session_id: String,
    batch: Option<String>,
    schedule: Option<Schedule>,
    status: Option<AttendanceStatus>,
    page: u64,
    page_size: u64,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const NARROW_ROWS: &str = "Ask for a smaller page_size.";
const NARROW_REPORT: &str = "Ask for a shorter period with from and to, or for one meeting with \
    series_id or team_id.";
const STANDUP_IS_ANOTHER_MODE: &str = "A team's own mentor can read that team's standup: use \
    mode \"standup\" with team_id.";
const STANDUP_IS_FOR: &str = "A team's standup is for an admin and for that team's mentor.";
const REPORT_MAY_BE_CUT: &str = "The portal reads at most the newest 50,000 attendance records \
    of a period, and this report is close to that: its earliest days may be missing. Ask for a \
    shorter period.";
const FILTERED_REPORT_MAY_BE_CUT: &str = "The portal reads the newest 50,000 attendance records \
    of a period before it looks at batch and schedule, and does not say when there were more. \
    For a period this long the earliest days may be missing: ask for a shorter one to be sure.";
const NOT_EVERY_DAY: &str = "Only the newest 120 days of this meeting can be listed at once, \
    and there may be earlier ones. Give from and to for an earlier period.";
const STATUS_MATCHES: &str = "status or calculated_status";
const NOTHING_FOR_THIS_TEAM: &str = "No attendance was recorded for this team's standup in the \
    period. Mode \"standup\" with this team_id shows whether the team has a standup at all.";
const NOTHING_FOR_THIS_SERIES: &str = "No attendance was recorded for this meeting in the \
    period. Mode \"sessions\" with this series_id lists the days it met.";
/// What `attendance_percent` is out of, for the answers whose read does not send the portal's
/// own sentence about it (`percentRule`). It says the same as that sentence, in the names an
/// answer uses.
const PERCENT_RULE: &str = "attendance_percent is attended out of counted, in percent. attended \
    is present plus late; counted is present, late, partial and absent, over required meetings \
    with a final result. Excused, cancelled and pending results are not counted.";
/// Every start time of a meeting is a clock time in India, which has one time zone and no
/// daylight saving.
const TIME_ZONE: &str = "Asia/Kolkata (UTC+05:30)";

#[tool_router(router = tool_router_attendance, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "get_attendance",
        title = "Attendance at meetings and team standups",
        description = "Attendance page: attendance at Zoom meetings and team standups. Returns, \
            by mode. meetings: the meeting series (series_id, title, days, time, who it is for) \
            and the teams without a standup. summary: totals and a row per intern, day, week, \
            month or batch for a period (required, counted, attended, attendance_percent, \
            status counts). intern: one intern's totals. sessions: the days one series met, \
            with their counts. session: one meeting with a row per person (application_id, \
            name, email, status, calculated_status, first join, minutes credited). standup: one \
            team's standup with its last 10 days, or one of its days. Use it for who missed a \
            meeting (status Absent), a team's or a batch's attendance, and which meetings \
            exist. Days are India days. Never returns Zoom meeting ids, join or host links, \
            host or Zoom emails, correction reasons, or the names of people in a meeting who \
            were not matched to an intern (they are counted). Needs the admin role; a team's \
            mentor can use mode standup for their own team.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_attendance(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<GetAttendanceArgs>,
    ) -> CallToolResult {
        common::finished(attendance(&ctx, args).await)
    }
}

async fn attendance(ctx: &Ctx, args: GetAttendanceArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let mode = args.mode;
    let series_id = id_of(IdKind::Series, args.series_id)?;
    let team_id = id_of(IdKind::Team, args.team_id)?;
    let session_id = id_of(IdKind::Session, args.session_id)?;
    let application_id = id_of(IdKind::Application, args.application_id)?;
    let from = common::day_arg("from", args.from)?;
    let to = common::day_arg("to", args.to)?;
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let page = common::number_arg("page", args.page, 1..=common::LAST_PAGE)?;
    let page_size = common::number_arg("page_size", args.page_size, 1..=LARGEST_PAGE_SIZE)?;

    let given = [
        ("series_id", series_id.is_some(), FOR_A_SERIES),
        ("team_id", team_id.is_some(), FOR_A_TEAM),
        ("session_id", session_id.is_some(), FOR_ONE_MEETING),
        ("application_id", application_id.is_some(), FOR_ONE_INTERN),
        ("from", from.is_some(), FOR_A_PERIOD),
        ("to", to.is_some(), FOR_A_PERIOD),
        ("group_by", args.group_by.is_some(), FOR_THE_SUMMARY),
        ("batch", batch.is_some(), FOR_A_BATCH),
        ("schedule", args.schedule.is_some(), FOR_A_BATCH),
        ("status", args.status.is_some(), FOR_ONE_MEETING),
        ("sort_by", args.sort_by.is_some(), FOR_THE_SUMMARY),
        ("sort_dir", args.sort_dir.is_some(), FOR_THE_SUMMARY),
        ("page", page.is_some(), FOR_ROWS),
        ("page_size", page_size.is_some(), FOR_ROWS),
    ];
    for (argument, was_given, belongs) in given {
        if was_given && !belongs.contains(&mode) {
            return Err(does_not_fit(argument, mode, belongs));
        }
    }
    // A team's standup has rows of people only when one of its days is opened.
    if mode == Mode::Standup && session_id.is_none() {
        let for_people = [
            ("status", args.status.is_some()),
            ("page", page.is_some()),
            ("page_size", page_size.is_some()),
        ];
        if let Some((argument, _)) = for_people.into_iter().find(|(_, was_given)| *was_given) {
            return Err(ToolError::invalid(format!(
                "{argument} needs session_id in mode \"standup\": it filters and pages the \
                 people of one day of the standup."
            )));
        }
    }
    if series_id.is_some() && team_id.is_some() {
        return Err(ToolError::invalid(
            "Give series_id or team_id, not both. team_id stands for that team's standup; \
             series_id names any meeting.",
        ));
    }
    if args.sort_dir.is_some() && args.sort_by.is_none() {
        return Err(ToolError::invalid(
            "sort_dir needs sort_by: attendance_percent or absent.",
        ));
    }
    if let (Some(from), Some(to)) = (from, to) {
        if mode == Mode::Sessions {
            // The days of a series can be listed over any period.
            in_order(from, to)?;
        } else {
            // Checked again with the defaults once today's date is known.
            period(Some(from), Some(to), to)?;
        }
    }

    // What the mode cannot do without, and with it everything the mode was asked.
    let page = u64::from(page.unwrap_or(1));
    let page_size = u64::from(page_size.unwrap_or(DEFAULT_PAGE_SIZE));
    let needs = |what: &'static str| ToolError::invalid(what);
    let asked = match mode {
        Mode::Meetings => Asked::Meetings,
        Mode::Summary | Mode::Intern => {
            let report = ReportAsked {
                series_id,
                team_id,
                from,
                to,
                group_by: args.group_by.unwrap_or(GroupBy::Intern),
                batch,
                schedule: args.schedule,
                sort_by: args.sort_by,
                sort_dir: args.sort_dir,
                page,
                page_size,
            };
            if mode == Mode::Intern {
                let application_id = application_id.ok_or_else(|| {
                    needs(
                        "mode \"intern\" needs application_id. It starts with \"OL-\"; find \
                         it with list_interns or search_applications.",
                    )
                })?;
                Asked::Intern(report, application_id)
            } else {
                Asked::Summary(report)
            }
        }
        Mode::Sessions => {
            let series = series_id
                .or_else(|| team_id.as_deref().map(standup_series))
                .ok_or_else(|| {
                    needs(
                        "mode \"sessions\" needs series_id (from the rows of mode \
                         \"meetings\") or team_id (for that team's standup).",
                    )
                })?;
            Asked::Days(DaysAsked {
                series,
                team_id,
                from,
                to,
                page,
                page_size,
            })
        }
        Mode::Session => {
            let session_id = session_id.ok_or_else(|| {
                needs(
                    "mode \"session\" needs session_id. It starts with \"ATSN-\" and is in \
                     every row of mode \"sessions\".",
                )
            })?;
            Asked::Meeting(MeetingAsked {
                session_id,
                batch,
                schedule: args.schedule,
                status: args.status,
                page,
                page_size,
            })
        }
        Mode::Standup => {
            let team_id = team_id.ok_or_else(|| {
                needs(
                    "mode \"standup\" needs team_id. It starts with \"TEAM-\" and is in \
                     every row of list_teams.",
                )
            })?;
            match session_id {
                Some(session_id) => Asked::StandupDay(
                    team_id,
                    MeetingAsked {
                        session_id,
                        batch: None,
                        schedule: None,
                        status: args.status,
                        page,
                        page_size,
                    },
                ),
                None => Asked::Standup(team_id),
            }
        }
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let section = mode.section();
    if let Some(reason) = section.refusal(&who) {
        // Anyone but an admin is pointed at the one mode that may be theirs.
        let reason = if mode == Mode::Standup {
            format!("{reason} {STANDUP_IS_FOR}")
        } else if STANDUP.refusal(&who).is_none() {
            format!("{reason} {STANDUP_IS_ANOTHER_MODE}")
        } else {
            reason
        };
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(section.name, reason)
            .finish(ctx));
    }

    match asked {
        Asked::Meetings => meetings(ctx, &who, page, page_size).await,
        Asked::Summary(report) => summary(ctx, &who, report).await,
        Asked::Intern(report, application_id) => {
            one_intern(ctx, &who, report, &application_id).await
        }
        Asked::Days(days) => days_of_a_series(ctx, &who, days).await,
        Asked::Meeting(meeting) => one_meeting(ctx, &who, meeting).await,
        Asked::Standup(team_id) => standup(ctx, &who, &team_id).await,
        Asked::StandupDay(team_id, day) => one_standup_day(ctx, &who, &team_id, day).await,
    }
}

/// A failure of the one read a mode is made of, with what the caller can do about it.
fn with_hint(hint: &'static str) -> impl Fn(StaffApiError) -> ToolError {
    move |failure| {
        let hinted = failure.status() == Some(404) || failure.code() == "RESPONSE_TOO_LARGE";
        let error = ToolError::from(failure);
        if hinted { error.and(hint) } else { error }
    }
}

async fn meetings(ctx: &Ctx, who: &WhoAmI, page: u64, page_size: u64) -> ToolResult {
    let setup = ctx
        .call::<Setup>(Call::new("attendance.setup"))
        .await
        .map_err(with_hint(NARROW_ROWS))?
        .data;
    let series = common::required(setup.series)?;

    let scrub = Scrub::masking_phones();
    // The meetings of a whole batch first, then the team standups; each as the portal lists
    // them, oldest first.
    let (standups, for_batches): (Vec<SeriesRow>, Vec<SeriesRow>) = series
        .into_iter()
        .partition(|row| matches!(row.team_id, Some(Nullable::Value(_))));
    let counts = MeetingCounts {
        batch_meetings: for_batches.len(),
        team_standups: standups.len(),
        active: for_batches
            .iter()
            .chain(&standups)
            .filter(|row| row.active == Some(true))
            .count(),
    };
    let rows: Vec<SeriesRow> = for_batches.into_iter().chain(standups).collect();
    let (rows, total) = page_of(rows, page, page_size);

    let mut answer = Answer::new(Scope::without_batch(who))
        .rows(
            MEETINGS.name,
            rows.into_iter().map(|row| shown_meeting(row, scrub)),
            Page::new(page, page_size, total),
        )
        .section("counts", counts)
        .section("time_zone", TIME_ZONE)
        .narrow_by(NARROW_ROWS);
    answer = match setup.teams {
        Some(teams) => answer.section("teams_without_standup", shown_without_standup(teams, scrub)),
        None => answer.failed("teams_without_standup", &UNREADABLE),
    };
    answer = match setup.connection {
        Some(connection) => answer.section(
            "connection",
            ConnectionShown {
                zoom_connected: connection.zoom,
                webhook_configured: connection.webhook,
                personal_links_ready: connection.link_key,
            },
        ),
        None => answer.failed("connection", &UNREADABLE),
    };
    Ok(answer.finish(ctx))
}

/// Reads the report for `asked` over the days `from` to `to`, grouped by `group_by`, for the
/// batch of `scope`.
async fn read_report(
    ctx: &Ctx,
    asked: &ReportAsked,
    (from, to): (Day, Day),
    group_by: GroupBy,
    scope: &Scope,
) -> Result<Report, ToolError> {
    let call = Call::new("attendance.report")
        .param("from", from.to_string())
        .param("to", to.to_string())
        .param("groupBy", group_by.as_param())
        .param_if("schedule", asked.schedule.map(Schedule::as_stored))
        .param_if("batch", scope.batch())
        .param_if("seriesId", asked.series());
    let report = ctx
        .call::<Report>(call)
        .await
        .map_err(with_hint(NARROW_REPORT))?
        .data;
    Ok(report)
}

/// The portal's own sentence about the percent when it sent one, and this server's otherwise.
fn percent_rule_of(sent: Option<String>) -> String {
    sent.unwrap_or_else(|| PERCENT_RULE.to_owned())
}

/// The period a report covers, as the portal said it back.
fn shown_period(
    from: Option<String>,
    to: Option<String>,
    total: &TallyShown,
    filtered_days: Option<i64>,
    scrub: Scrub,
) -> PeriodShown {
    let nearly_all = total
        .required
        .is_some_and(|required| required >= RECORDS_NEARLY_ALL);
    PeriodShown {
        from_on: common::text_field(from, 30, scrub),
        to_on: common::text_field(to, 30, scrub),
        note: nearly_all.then_some(REPORT_MAY_BE_CUT).or(filtered_days
            .is_some_and(|days| days >= LONG_PERIOD_DAYS)
            .then_some(FILTERED_REPORT_MAY_BE_CUT)),
    }
}

/// How two groups compare for `sort_by`. A group without the number comes last, whichever way
/// the others are turned.
fn compare(
    a: &GroupRow,
    b: &GroupRow,
    sort_by: AttendanceSort,
    direction: SortDirection,
) -> Ordering {
    let turned = |order: Ordering| match direction {
        SortDirection::Asc => order,
        SortDirection::Desc => order.reverse(),
    };
    let absent = |row: &GroupRow| row.counts.as_ref().and_then(|counts| counts.absent);
    match sort_by {
        AttendanceSort::AttendancePercent => match (a.percent, b.percent) {
            (Some(a), Some(b)) => turned(a.total_cmp(&b)),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => Ordering::Equal,
        },
        AttendanceSort::Absent => match (absent(a), absent(b)) {
            (Some(a), Some(b)) => turned(a.cmp(&b)),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => Ordering::Equal,
        },
    }
}

async fn summary(ctx: &Ctx, who: &WhoAmI, asked: ReportAsked) -> ToolResult {
    // The period is settled first: a period the portal would refuse costs no read at all.
    let days = period(asked.from, asked.to, who.today)?;
    // One meeting that was named is looked at whole, and so is a comparison of batches: only
    // browsing every meeting at once starts with the current batch.
    let looking_up = asked.series().is_some() || asked.group_by == GroupBy::Batch;
    let mut scope = Scope::for_batch(
        ctx,
        who,
        asked.batch.clone(),
        looking_up,
        BatchBasis::Intern,
    )
    .await?
    .with_schedule(asked.schedule.map(Schedule::as_stored));

    let report = read_report(ctx, &asked, days, asked.group_by, &scope).await?;
    let scrub = Scrub::masking_phones();
    let total = TallyShown::from_tally(Some(common::required(report.total)?));
    let filtered = scope.batch().is_some() || asked.schedule.is_some();
    let filtered_days = filtered.then(|| days.0.days_until(days.1));
    let period = shown_period(report.from, report.to, &total, filtered_days, scrub);
    let percent_rule = common::text_field(report.percent_rule, 400, scrub);
    let mut groups = common::required(report.groups)?;
    if groups.is_empty() {
        scope.nothing_found(ctx).await?;
    }
    // One meeting that was named and has no record at all: the portal answers the same for a
    // meeting that does not exist, so the answer says where to find out.
    let nothing_for_it = match (groups.is_empty(), &asked.team_id, &asked.series_id) {
        (true, Some(_), _) => Some(NOTHING_FOR_THIS_TEAM),
        (true, None, Some(_)) => Some(NOTHING_FOR_THIS_SERIES),
        _ => None,
    };

    let direction = asked
        .sort_by
        .map(|sort_by| asked.sort_dir.unwrap_or(sort_by.usual_direction()));
    if let (Some(sort_by), Some(direction)) = (asked.sort_by, direction) {
        // A stable sort: groups that compare equal stay in the portal's own order.
        groups.sort_by(|a, b| compare(a, b, sort_by, direction));
    }
    let (rows, total_rows) = page_of(groups, asked.page, asked.page_size);

    let filters = ReportFilters {
        series_id: asked.series_id,
        team_id: asked.team_id,
        sort_by: asked.sort_by.map(AttendanceSort::name),
        sort_dir: direction.map(|direction| match direction {
            SortDirection::Asc => "asc",
            SortDirection::Desc => "desc",
        }),
    };
    let mut answer = Answer::new(scope)
        .rows(
            SUMMARY.name,
            rows.into_iter()
                .map(|row| shown_group(row, asked.group_by, scrub)),
            Page::new(asked.page, asked.page_size, total_rows),
        )
        .section("totals", total)
        .section("period", period)
        .section("group_by", asked.group_by.as_param())
        .narrow_by("Ask for a smaller page_size, a shorter period, one batch or one meeting.");
    if !filters.says_nothing() {
        answer = answer.section("filters", filters);
    }
    if let Some(note) = nothing_for_it {
        answer = answer.section("note", note);
    }
    Ok(answer
        .section("percent_rule", percent_rule_of(percent_rule))
        .finish(ctx))
}

async fn one_intern(
    ctx: &Ctx,
    who: &WhoAmI,
    asked: ReportAsked,
    application_id: &str,
) -> ToolResult {
    let days = period(asked.from, asked.to, who.today)?;
    // A person who was named is looked for in every batch.
    let scope = Scope::for_batch(ctx, who, None, true, BatchBasis::Intern).await?;
    let report = read_report(ctx, &asked, days, GroupBy::Intern, &scope).await?;
    let scrub = Scrub::masking_phones();
    // The totals are not shown, but a report without them is one this server cannot read.
    let total = TallyShown::from_tally(Some(common::required(report.total)?));
    let filtered = scope.batch().is_some() || asked.schedule.is_some();
    let filtered_days = filtered.then(|| days.0.days_until(days.1));
    let period = shown_period(report.from, report.to, &total, filtered_days, scrub);
    let percent_rule = common::text_field(report.percent_rule, 400, scrub);
    let groups = common::required(report.groups)?;

    let found = groups
        .into_iter()
        .find(|group| group.key.as_deref().map(str::trim) == Some(application_id));
    let intern = match found {
        Some(group) => {
            let shown = shown_group(group, GroupBy::Intern, scrub);
            InternShown {
                application_id: shown.application_id,
                in_the_report: true,
                name: shown.name,
                batch: shown.batch,
                schedule: shown.schedule,
                tally: shown.tally,
                note: None,
            }
        }
        None => InternShown {
            application_id: Some(scrub.id(application_id)),
            in_the_report: false,
            name: None,
            batch: None,
            schedule: None,
            tally: TallyShown::default(),
            note: Some(
                "No attendance record of this person in the period and the meetings looked at: \
                 they were expected at none of them, or the application_id is not an intern's. \
                 Check it with list_interns, or widen from and to."
                    .to_owned(),
            ),
        },
    };

    let filters = ReportFilters {
        series_id: asked.series_id,
        team_id: asked.team_id,
        ..ReportFilters::default()
    };
    let mut answer = Answer::new(scope)
        .section(INTERN.name, intern)
        .section("period", period)
        .narrow_by(NARROW_REPORT)
        .shortening_long_texts();
    if !filters.says_nothing() {
        answer = answer.section("filters", filters);
    }
    Ok(answer
        .section("percent_rule", percent_rule_of(percent_rule))
        .finish(ctx))
}

async fn days_of_a_series(ctx: &Ctx, who: &WhoAmI, asked: DaysAsked) -> ToolResult {
    let call = Call::new("attendance.sessions")
        .param("id", asked.series.as_str())
        .param_if("from", asked.from.map(|day| day.to_string()))
        .param_if("to", asked.to.map(|day| day.to_string()))
        .param("limit", SESSIONS_READ);
    let not_found = if asked.team_id.is_some() {
        "This team may have no standup yet: mode \"standup\" shows whether one is planned."
    } else {
        "Check the series_id with mode \"meetings\"."
    };
    let list = ctx
        .call::<SessionList>(call)
        .await
        .map_err(with_hint(not_found))?
        .data;
    let rows = common::required(list.items)?;

    let scrub = Scrub::masking_phones();
    // The portal sends no total: it sends the newest days up to the number asked for. Fewer
    // than that are all there are in the period.
    let read = u64::try_from(rows.len()).unwrap_or(u64::MAX);
    let complete = read < SESSIONS_READ;
    let (rows, total) = page_of(rows, asked.page, asked.page_size);
    let mut answer = Answer::new(Scope::without_batch(who))
        .rows(
            SESSIONS.name,
            rows.into_iter().map(|row| shown_day(row, scrub)),
            Page::new(asked.page, asked.page_size, total),
        )
        .section(
            "series",
            SeriesShown {
                series_id: Some(scrub.id(&asked.series)),
                team_id: asked.team_id.map(|team| scrub.id(&team)),
                automatic_results: list.auto_decisions,
            },
        )
        .section("complete", complete)
        .section("percent_rule", PERCENT_RULE)
        .narrow_by("Ask for a smaller page_size, or a shorter period with from and to.");
    if asked.from.is_some() || asked.to.is_some() {
        answer = answer.section(
            "period",
            PeriodShown {
                from_on: asked.from.map(|day| day.to_string()),
                to_on: asked.to.map(|day| day.to_string()),
                note: None,
            },
        );
    }
    if !complete {
        answer = answer.section("note", NOT_EVERY_DAY);
    }
    Ok(answer.finish(ctx))
}

/// The people of a meeting who have the status asked for, or all of them.
fn with_status(people: Vec<Person>, status: Option<AttendanceStatus>) -> Vec<Person> {
    match status {
        Some(status) => people
            .into_iter()
            .filter(|person| person.has(status))
            .collect(),
        None => people,
    }
}

async fn one_meeting(ctx: &Ctx, who: &WhoAmI, asked: MeetingAsked) -> ToolResult {
    // A meeting that was named is looked at whole unless a batch is named as well.
    let schedule = asked.schedule.map(Schedule::as_stored);
    let scope = Scope::for_batch(ctx, who, asked.batch, true, BatchBasis::Intern)
        .await?
        .with_schedule(schedule);

    let call = Call::new("attendance.session")
        .param("sessionId", asked.session_id.as_str())
        .param_if("schedule", schedule)
        .param_if("batch", scope.batch());
    let detail = ctx
        .call::<SessionDetail>(call)
        .await
        .map_err(with_hint("Check the session_id with mode \"sessions\"."))?
        .data;
    let items = common::required(detail.items)?;
    let session = common::required(detail.session)?;

    let scrub = Scrub::masking_phones();
    let people: Vec<Person> = items.into_iter().map(|row| person(row, scrub)).collect();
    let (rows, total) = page_of(
        with_status(people, asked.status),
        asked.page,
        asked.page_size,
    );

    let series_id = common::id_field(session.series_id.clone(), scrub);
    let day = shown_day(session, scrub);
    let head = SessionShown {
        session_id: day.session_id,
        series_id,
        meeting_on: day.meeting_on,
        title: day.title,
        status: day.status,
        scheduled_start_at: day.scheduled_start_at,
        actual_start_at: day.actual_start_at,
        actual_end_at: day.actual_end_at,
        scheduled: day.scheduled,
        final_result: detail.is_final,
        automatic_results: detail.auto_decisions,
        cancel_reason: day.cancel_reason,
        sync_status: day.sync_status,
        ..SessionShown::default()
    };
    let count =
        |list: Option<Vec<Counted>>| list.map(|list| u64::try_from(list.len()).unwrap_or(u64::MAX));
    let mut answer = Answer::new(scope)
        .rows(
            "people",
            rows.into_iter().map(|person| person.shown),
            Page::new(asked.page, asked.page_size, total),
        )
        .section(SESSION.name, head)
        .section(
            "counts",
            SessionCounts {
                expected: detail.expected,
                connected_now: detail.connected_now,
                tally: TallyShown::from_tally(detail.counts),
            },
        )
        .section(
            "calculated_counts",
            TallyShown::from_tally(detail.calculated),
        )
        .section(
            "unidentified",
            UnidentifiedShown {
                participants: count(detail.unresolved),
                guests: count(detail.guests),
            },
        )
        .narrow_by("Ask for a smaller page_size, or for one status, batch or schedule.");
    if let Some(status) = asked.status {
        answer = answer.section(
            "filters",
            PeopleFilters {
                status: status.as_stored(),
                matches: STATUS_MATCHES,
            },
        );
    }
    let percent_rule = common::text_field(detail.percent_rule, 400, scrub);
    Ok(answer
        .section("percent_rule", percent_rule_of(percent_rule))
        .finish(ctx))
}

async fn standup(ctx: &Ctx, who: &WhoAmI, team_id: &str) -> ToolResult {
    let view = ctx
        .call::<StandupView>(Call::new("attendance.standup.get").param("teamId", team_id))
        .await
        .map_err(with_hint("Check the team_id with list_teams."))?
        .data;
    let team = common::required(view.team)?;

    let scrub = Scrub::masking_phones();
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let planned = view
        .plan
        .and_then(Nullable::value)
        .map(|plan| shown_plan(plan, scrub));
    let said = |error: Option<&str>| error.is_some_and(|text| !text.trim().is_empty());
    // `null` is the portal saying that the team has no standup; a reply without the field says
    // nothing, and is a reply this server cannot read.
    let standup = match view.standup {
        None => None,
        Some(Nullable::Null) => Some(StandupShown {
            set_up: Some(false),
            planned,
            ..StandupShown::default()
        }),
        Some(Nullable::Value(standup)) => {
            let failed = standup.failed.unwrap_or_default();
            let mut problems = Vec::new();
            if said(standup.registration_error.as_deref()) {
                problems.push("Registering the team for its meeting failed.");
            }
            if !failed.is_empty() {
                problems.push("Some members could not be registered: see registration_failed.");
            }
            if said(standup.close_error.as_deref()) {
                problems.push("Closing the meeting room failed.");
            }
            let next = standup.next.map(|next| NextShown {
                meeting_on: text(next.date, 30),
                start_at: text(next.start_at, 40),
                end_at: text(next.end_at, 40),
                status: text(next.status, 40),
                session_id: common::id_field(next.session_id, scrub),
            });
            Some(StandupShown {
                set_up: Some(true),
                series_id: common::id_field(standup.id, scrub),
                title: text(standup.title, 120),
                days: shown_days(standup.days, scrub),
                start_time: text(standup.start_time, 10),
                duration_minutes: standup.duration_minutes,
                last_meeting_on: text(standup.last_date, 30),
                active: standup.active,
                run_by_the_portal: standup.managed,
                policy: shown_policy(standup.policy),
                automatic_results: standup.auto_decisions,
                expected_count: standup.expected,
                registered_count: standup.registered,
                more_registration_failed: more_than(failed.len(), REGISTRATIONS_NAMED),
                registration_failed: Some(
                    failed
                        .into_iter()
                        .take(REGISTRATIONS_NAMED)
                        .map(|member| FailedShown {
                            application_id: common::id_field(member.application_id, scrub),
                            name: text(member.name, 120),
                        })
                        .collect::<Vec<FailedShown>>(),
                )
                .filter(|failed| !failed.is_empty()),
                problems: Some(problems).filter(|problems| !problems.is_empty()),
                next,
                planned,
            })
        }
    };

    let mut answer = Answer::new(Scope::without_batch(who))
        .section(
            "team",
            StandupTeamHead {
                team_id: common::id_field(team.id, scrub),
                name: text(team.name, 120),
                status: text(team.status, 40),
                mentor: text(team.mentor_name, 120),
                member_count: team.member_count,
                has_project: team.has_project,
            },
        )
        .section("percent_rule", PERCENT_RULE)
        .section("time_zone", TIME_ZONE)
        .narrow_by("Open one day with session_id.")
        .with_budget(shape::TARGET_BYTES)
        .shortening_long_texts();
    answer = match standup {
        Some(standup) => answer.section(STANDUP.name, standup),
        None => answer.failed(STANDUP.name, &UNREADABLE),
    };
    answer = match view.sessions {
        Some(days) => answer.section(
            SESSIONS.name,
            days.into_iter()
                .take(STANDUP_DAYS_SHOWN)
                .map(|day| shown_standup_day(day, scrub))
                .collect::<Vec<DayShown>>(),
        ),
        None => answer.failed(SESSIONS.name, &UNREADABLE),
    };
    Ok(answer.finish(ctx))
}

async fn one_standup_day(
    ctx: &Ctx,
    who: &WhoAmI,
    team_id: &str,
    asked: MeetingAsked,
) -> ToolResult {
    let call = Call::new("attendance.standup.session")
        .param("teamId", team_id)
        .param("sessionId", asked.session_id.as_str());
    let day = ctx
        .call::<StandupSession>(call)
        .await
        .map_err(with_hint(
            "Check the session_id with mode \"standup\" and this team_id: it lists the team's \
             last 10 days.",
        ))?
        .data;
    let items = common::required(day.items)?;
    let head = common::required(day.session)?;

    let scrub = Scrub::masking_phones();
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let people: Vec<Person> = items
        .into_iter()
        .map(|row| standup_person(row, scrub))
        .collect();
    // The read sends no counts with the people, so they are counted here, before any filter.
    let mut statuses = BTreeMap::new();
    let mut calculated = BTreeMap::new();
    for person in &people {
        if let Some(status) = &person.status {
            *statuses.entry(status.trim().to_owned()).or_insert(0) += 1;
        }
        if let Some(status) = &person.calculated {
            *calculated.entry(status.trim().to_owned()).or_insert(0) += 1;
        }
    }
    let counts = CountedHere {
        people: people.len(),
        expected: people
            .iter()
            .filter(|person| person.shown.expected == Some(true))
            .count(),
        connected_now: people
            .iter()
            .filter(|person| person.shown.connected_now == Some(true))
            .count(),
        statuses: common::named_counts(statuses, scrub),
        calculated_statuses: common::named_counts(calculated, scrub),
    };
    let (rows, total) = page_of(
        with_status(people, asked.status),
        asked.page,
        asked.page_size,
    );

    let mut answer = Answer::new(Scope::without_batch(who))
        .rows(
            "people",
            rows.into_iter().map(|person| person.shown),
            Page::new(asked.page, asked.page_size, total),
        )
        .section(
            SESSION.name,
            SessionShown {
                session_id: common::id_field(head.id, scrub),
                team_id: Some(scrub.id(team_id)),
                meeting_on: text(head.date, 30),
                status: text(head.status, 40),
                scheduled_start_at: text(head.scheduled_start_at, 40),
                final_result: day.is_final,
                cancel_reason: text(head.cancel_reason, REASON_CHARS),
                sync_status: text(head.sync_status, 40),
                ..SessionShown::default()
            },
        )
        .section("counts", counts)
        .section(
            "unidentified",
            UnidentifiedShown {
                participants: day.unidentified,
                guests: None,
            },
        )
        .narrow_by("Ask for a smaller page_size, or for one status.");
    if let Some(status) = asked.status {
        answer = answer.section(
            "filters",
            PeopleFilters {
                status: status.as_stored(),
                matches: STATUS_MATCHES,
            },
        );
    }
    Ok(answer.finish(ctx))
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )]

    use serde_json::{Value, json};

    use super::*;

    const SETUP: &str = include_str!("../../tests/fixtures/attendance__attendance_setup.json");
    const REPORT: &str = include_str!("../../tests/fixtures/attendance__attendance_report.json");
    const REPORT_BY_DAY: &str =
        include_str!("../../tests/fixtures/attendance__attendance_report_by_day.json");
    const DAYS: &str = include_str!("../../tests/fixtures/attendance__attendance_sessions.json");
    const MEETING: &str = include_str!("../../tests/fixtures/attendance__attendance_session.json");
    const STANDUP_VIEW: &str =
        include_str!("../../tests/fixtures/attendance__attendance_standup_get.json");
    const STANDUP_DAY: &str =
        include_str!("../../tests/fixtures/attendance__attendance_standup_session.json");

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<Setup>(SETUP);
        shape::assert_tolerant::<Report>(REPORT);
        shape::assert_tolerant::<Report>(REPORT_BY_DAY);
        shape::assert_tolerant::<SessionList>(DAYS);
        shape::assert_tolerant::<SessionDetail>(MEETING);
        shape::assert_tolerant::<StandupView>(STANDUP_VIEW);
        shape::assert_tolerant::<StandupSession>(STANDUP_DAY);
    }

    fn names(shown: &Value) -> Vec<&str> {
        let mut names: Vec<&str> = shown
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        names.sort_unstable();
        names
    }

    const TALLY: [&str; 12] = [
        "absent",
        "attendance_percent",
        "attended",
        "cancelled",
        "counted",
        "excused",
        "late",
        "partial",
        "pending",
        "present",
        "required",
        "requires_review",
    ];

    fn sorted(mut names: Vec<&'static str>) -> Vec<&'static str> {
        names.sort_unstable();
        names
    }

    #[test]
    fn a_tally_has_a_field_for_each_status_and_a_percent_only_when_there_is_one() {
        let report: Report = serde_json::from_str(REPORT).unwrap();
        let total = serde_json::to_value(TallyShown::from_tally(report.total)).unwrap();
        assert_eq!(
            total,
            json!({
                "required": 55,
                "counted": 46,
                "attended": 37,
                "attendance_percent": 80.4,
                "present": 32,
                "late": 5,
                "partial": 3,
                "absent": 6,
                "excused": 2,
                "pending": 5,
                "requires_review": 1,
                "cancelled": 1
            })
        );
        assert_eq!(names(&total), TALLY);

        // Nothing counted yet: the portal sends `null` for the percent, and no percent is shown.
        let nothing: Tally = serde_json::from_value(json!({
            "required": 4,
            "counts": { "Pending": 4 },
            "counted": 0,
            "attended": 0,
            "percent": null
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(TallyShown::from_tally(Some(nothing))).unwrap(),
            json!({ "required": 4, "counted": 0, "attended": 0, "pending": 4 }),
            "a status the portal did not count is left out, not written as zero"
        );
        // No tally at all is no field at all.
        assert_eq!(
            serde_json::to_value(TallyShown::from_tally(None)).unwrap(),
            json!({})
        );
    }

    #[test]
    fn a_meeting_keeps_what_the_list_shows_and_nothing_else() {
        let setup: Setup = serde_json::from_str(SETUP).unwrap();
        let scrub = Scrub::masking_phones();
        let shown: Vec<Value> = setup
            .series
            .unwrap()
            .into_iter()
            .map(|row| serde_json::to_value(shown_meeting(row, scrub)).unwrap())
            .collect();
        assert_eq!(
            names(&shown[0]),
            [
                "active",
                "automatic_results",
                "batches",
                "days",
                "description",
                "duration_minutes",
                "expected_count",
                "kind",
                "leaves_out_teams_with_own_standup",
                "policy",
                "registered_count",
                "registration_failed_count",
                "schedules",
                "series_id",
                "start_time",
                "title",
            ]
        );
        assert_eq!(shown[0]["kind"], "batch_meeting");
        assert_eq!(
            shown[0]["policy"],
            json!({
                "required": true,
                "late_after_minutes": 5,
                "present_at_percent": 80.0,
                "present_at_minutes": 0
            })
        );
        // A team's standup names its team, and is for nobody but that team: no batches and no
        // schedules are said.
        assert_eq!(shown[1]["kind"], "team_standup");
        assert_eq!(
            shown[1]["team_id"],
            "TEAM-7a1b2c3d-0001-4aaa-8bbb-000000000001"
        );
        for absent in ["batches", "schedules", "description"] {
            assert!(shown[1].get(absent).is_none(), "{absent}: {}", shown[1]);
        }
        // A meeting for every batch says only which schedule it is for.
        assert!(shown[2].get("batches").is_none(), "{}", shown[2]);
        assert_eq!(shown[2]["schedules"], json!(["part_time"]));
        assert_eq!(shown[2]["active"], false);

        // A reply that does not say whether a series is a team's says no kind.
        let row: SeriesRow = serde_json::from_value(json!({ "id": "ATS-1" })).unwrap();
        assert_eq!(
            serde_json::to_value(shown_meeting(row, scrub)).unwrap(),
            json!({ "series_id": "ATS-1" })
        );
    }

    #[test]
    fn teams_without_a_standup_are_the_ones_the_portal_says_have_no_series() {
        let setup: Setup = serde_json::from_str(SETUP).unwrap();
        let shown = serde_json::to_value(shown_without_standup(
            setup.teams.unwrap(),
            Scrub::masking_phones(),
        ))
        .unwrap();
        assert_eq!(shown["count"], 3);
        assert!(shown.get("more_teams").is_none());
        let teams = shown["teams"].as_array().unwrap();
        assert_eq!(
            teams[0],
            json!({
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
            })
        );
        assert!(teams[1].get("planned").is_none(), "{}", teams[1]);
        // What Zoom said when setting a standup up failed is never passed on: only that it did.
        assert_eq!(
            teams[2]["planned"],
            json!({
                "days": ["mon", "tue", "wed"],
                "start_time": "12:00",
                "duration_minutes": 15,
                "waiting_for": [],
                "setting_up_failed": true
            })
        );

        // A team whose reply lacks the field is not said to have no standup.
        let odd: Vec<StandupTeamRow> = serde_json::from_value(json!([
            { "id": "TEAM-1", "name": "No field" },
            { "id": "TEAM-2", "name": "Has one", "seriesId": "ATS-TEAM-2" },
            { "id": "TEAM-3", "name": "Has none", "seriesId": null }
        ]))
        .unwrap();
        let shown =
            serde_json::to_value(shown_without_standup(odd, Scrub::masking_phones())).unwrap();
        assert_eq!(shown["count"], 1);
        assert_eq!(shown["teams"][0]["name"], "Has none");

        let many: Vec<StandupTeamRow> = (0..TEAMS_NAMED + 4)
            .map(|number| StandupTeamRow {
                id: Some(format!("TEAM-{number}")),
                series_id: Some(Nullable::Null),
                ..StandupTeamRow::default()
            })
            .collect();
        let shown =
            serde_json::to_value(shown_without_standup(many, Scrub::masking_phones())).unwrap();
        assert_eq!(shown["count"], TEAMS_NAMED + 4);
        assert_eq!(shown["teams"].as_array().unwrap().len(), TEAMS_NAMED);
        assert_eq!(shown["more_teams"], 4);
    }

    #[test]
    fn a_group_is_named_for_what_it_groups() {
        let scrub = Scrub::masking_phones();
        let group = |key: &str, label: &str| -> GroupRow {
            serde_json::from_value(json!({
                "key": key,
                "label": label,
                "batch": "Batch 1",
                "scheduleId": "full_time",
                "required": 2,
                "counts": { "Present": 1, "Absent": 1 },
                "counted": 2,
                "attended": 1,
                "percent": 50
            }))
            .unwrap()
        };
        let shown = |row: GroupRow, group_by: GroupBy| {
            serde_json::to_value(shown_group(row, group_by, scrub)).unwrap()
        };
        let tally = json!({
            "required": 2,
            "counted": 2,
            "attended": 1,
            "attendance_percent": 50.0,
            "present": 1,
            "absent": 1
        });
        let with = |identity: Value| {
            let mut row = tally.clone();
            for (name, value) in identity.as_object().unwrap() {
                row[name.as_str()] = value.clone();
            }
            row
        };
        assert_eq!(
            shown(group("OL-1", "Asha Verma"), GroupBy::Intern),
            with(json!({
                "application_id": "OL-1",
                "name": "Asha Verma",
                "batch": "Batch 1",
                "schedule": "full_time"
            }))
        );
        assert_eq!(
            shown(group("2026-12-24", "2026-12-24"), GroupBy::Day),
            with(json!({ "day_on": "2026-12-24" }))
        );
        assert_eq!(
            shown(group("2026-12-21", "Week of 2026-12-21"), GroupBy::Week),
            with(json!({ "week_starts_on": "2026-12-21" }))
        );
        assert_eq!(
            shown(group("2026-12", "2026-12"), GroupBy::Month),
            with(json!({ "month": "2026-12" }))
        );
        assert_eq!(
            shown(group("Winter cohort", "Winter cohort"), GroupBy::Batch),
            with(json!({ "batch": "Winter cohort" }))
        );
    }

    fn people() -> Vec<Person> {
        let detail: SessionDetail = serde_json::from_str(MEETING).unwrap();
        detail
            .items
            .unwrap()
            .into_iter()
            .map(|row| person(row, Scrub::masking_phones()))
            .collect()
    }

    #[test]
    fn a_person_keeps_what_a_meeting_shows_and_nothing_else() {
        let shown: Vec<Value> = people()
            .into_iter()
            .map(|person| serde_json::to_value(person.shown).unwrap())
            .collect();
        assert_eq!(
            names(&shown[1]),
            [
                "application_id",
                "batch",
                "calculated_status",
                "email",
                "expected",
                "first_join_at",
                "flags",
                "last_leave_at",
                "minutes_credited",
                "minutes_late",
                "name",
                "percent_of_meeting",
                "schedule",
                "status",
            ]
        );
        assert_eq!(shown[1]["minutes_credited"], 24);
        assert_eq!(shown[1]["minutes_late"], 6);
        assert_eq!(shown[1]["percent_of_meeting"], 80.0);
        assert_eq!(
            shown[1]["flags"],
            json!(["two different names used this person's own way in at the same time"])
        );
        // A corrected record says that it was corrected, and never why or by whom.
        assert_eq!(shown[2]["corrected"], true);
        assert_eq!(shown[2]["status"], "Excused");
        assert_eq!(shown[2]["calculated_status"], "Absent");
        assert!(shown[0].get("corrected").is_none());
        assert!(shown[0].get("flags").is_none(), "no flags is no list");
        // Someone the portal has no connection times of yet says none.
        assert_eq!(
            shown[3],
            json!({
                "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
                "name": "Zoya Khan [link removed]",
                "email": "zoya.khan@example.com",
                "batch": "Winter cohort",
                "schedule": "full_time",
                "status": "Requires review",
                "calculated_status": "Requires review",
                "expected": true,
                "flags": ["someone in the meeting was not identified and may be this person"]
            })
        );
        // Someone who joined without being expected is said not to have been.
        assert_eq!(shown[4]["expected"], false);
        assert!(shown[4].get("email").is_none());
    }

    #[test]
    fn the_status_filter_is_the_dashboards_the_result_or_what_the_times_say() {
        let matching = |status: AttendanceStatus| -> Vec<String> {
            with_status(people(), Some(status))
                .into_iter()
                .map(|person| person.shown.name.unwrap())
                .collect()
        };
        // Results do not count by themselves yet in this meeting, so two people are Pending
        // whose connection times say Present and Late.
        assert_eq!(matching(AttendanceStatus::Present), ["Asha Verma"]);
        assert_eq!(
            matching(AttendanceStatus::Late),
            ["Kabir Das (call [phone removed])"]
        );
        assert_eq!(
            matching(AttendanceStatus::Pending),
            [
                "Asha Verma",
                "Kabir Das (call [phone removed])",
                "Neha Sharma"
            ]
        );
        // Excused by an admin, and absent by the connection times: found either way.
        assert_eq!(matching(AttendanceStatus::Excused), ["Rohan Mehta"]);
        assert_eq!(matching(AttendanceStatus::Absent), ["Rohan Mehta"]);
        assert_eq!(
            matching(AttendanceStatus::RequiresReview),
            ["Zoya Khan [link removed]"]
        );
        assert_eq!(matching(AttendanceStatus::Partial), ["Neha Sharma"]);
        assert!(matching(AttendanceStatus::Cancelled).is_empty());
        assert_eq!(with_status(people(), None).len(), 5);
    }

    #[test]
    fn a_flag_is_said_in_words_and_one_nobody_knows_is_passed_on_as_it_is() {
        let scrub = Scrub::masking_phones();
        let said = |flag: &str| flag_in_words(flag.to_owned(), scrub);
        for known in ["unresolved-participants", "shared-link", "no-leave-time"] {
            let words = said(known).unwrap();
            assert!(
                words.contains(' ') && !words.contains(known),
                "{known}: {words}"
            );
            assert_eq!(said(&format!(" {known} ")), Some(words));
        }
        assert_eq!(said("left-early"), Some("left-early".to_owned()));
        assert_eq!(said("  "), None);
        // A flag is the portal's own word, but it is shown like any text all the same.
        assert_eq!(
            said("call 98765 43210 about this"),
            Some("call [phone removed] about this".to_owned())
        );
    }

    #[test]
    fn while_a_meeting_runs_nobody_is_heading_for_absent() {
        let some = |text: &str| Some(text.to_owned());
        assert_eq!(
            calculated_status(some("Late"), some("Present")),
            some("Late")
        );
        assert_eq!(calculated_status(None, some("Present")), some("Present"));
        assert_eq!(
            calculated_status(some(""), some("Partial")),
            some("Partial")
        );
        assert_eq!(calculated_status(None, some("Absent")), None);
        assert_eq!(calculated_status(None, some(" ")), None);
        assert_eq!(calculated_status(None, None), None);
        // Once the meeting is over, absent is a result like any other.
        assert_eq!(calculated_status(some("Absent"), None), some("Absent"));
    }

    #[test]
    fn people_who_are_only_counted_are_never_read() {
        let detail: SessionDetail = serde_json::from_str(MEETING).unwrap();
        assert_eq!(detail.unresolved.unwrap().len(), 2);
        assert_eq!(detail.guests.unwrap().len(), 1);
        // What is not a person in such a list is not counted as one.
        let odd: SessionDetail = serde_json::from_value(json!({
            "unresolved": [{ "names": ["CANARY"] }, "CANARY", 7, null, ["CANARY"], {}],
            "guests": "CANARY"
        }))
        .unwrap();
        assert_eq!(odd.unresolved.unwrap().len(), 2);
        assert!(odd.guests.is_none());
    }

    #[test]
    fn a_day_says_whether_its_result_is_final_only_when_the_portal_said() {
        let list: SessionList = serde_json::from_str(DAYS).unwrap();
        let scrub = Scrub::masking_phones();
        let shown: Vec<Value> = list
            .items
            .unwrap()
            .into_iter()
            .map(|row| serde_json::to_value(shown_day(row, scrub)).unwrap())
            .collect();
        let mut expected = vec![
            "actual_end_at",
            "actual_start_at",
            "final_result",
            "meeting_on",
            "scheduled",
            "scheduled_start_at",
            "session_id",
            "status",
            "sync_status",
            "title",
            "unidentified_count",
        ];
        expected.extend(TALLY);
        assert_eq!(names(&shown[0]), sorted(expected));
        assert_eq!(shown[0]["final_result"], true);
        assert_eq!(shown[1]["final_result"], false);
        assert_eq!(shown[1]["status"], "Cancelled");
        assert!(shown[1].get("attendance_percent").is_none());
        // A day outside the schedule was never counted: it has no tally at all.
        assert_eq!(shown[3]["scheduled"], false);
        for field in TALLY {
            assert!(shown[3].get(field).is_none(), "{field}: {}", shown[3]);
        }
        let row: SessionRow = serde_json::from_value(json!({ "id": "ATSN-1" })).unwrap();
        assert_eq!(
            serde_json::to_value(shown_day(row, scrub)).unwrap(),
            json!({ "session_id": "ATSN-1" }),
            "neither final nor not final when the reply does not say"
        );
    }

    #[test]
    fn a_period_defaults_to_the_thirty_days_that_end_today_and_has_an_end() {
        let day = |text: &str| Day::parse(text).unwrap();
        let today = day("2026-12-25");
        assert_eq!(
            period(None, None, today),
            Ok((day("2026-11-26"), day("2026-12-25")))
        );
        assert_eq!(
            period(None, Some(day("2026-03-01")), today),
            Ok((day("2026-01-31"), day("2026-03-01")))
        );
        assert_eq!(
            period(Some(day("2026-12-01")), None, today),
            Ok((day("2026-12-01"), day("2026-12-25")))
        );
        // One day is a period.
        assert_eq!(period(Some(today), Some(today), today), Ok((today, today)));
        // 400 days apart is the longest the portal takes; one more is refused here.
        assert!(period(Some(day("2025-11-20")), Some(today), today).is_ok());
        assert_eq!(
            period(Some(day("2025-11-19")), Some(today), today)
                .unwrap_err()
                .text(),
            "INVALID_REQUEST: A period can be at most 400 days long; 2025-11-19 to 2026-12-25 \
             is longer. Give a later from or an earlier to."
        );
        assert_eq!(
            period(Some(day("2026-12-26")), None, today)
                .unwrap_err()
                .text(),
            "INVALID_REQUEST: from (2026-12-26) is after to (2026-12-25). Give the earlier day \
             as from; left out, to is today in India."
        );
        assert!(in_order(today, today).is_ok());
    }

    #[test]
    fn groups_are_ordered_here_with_the_ones_that_have_no_number_last() {
        let report: Report = serde_json::from_str(REPORT).unwrap();
        let ordered = |sort_by: AttendanceSort, direction: SortDirection| -> Vec<String> {
            let report: Report = serde_json::from_str(REPORT).unwrap();
            let mut groups = report.groups.unwrap();
            groups.sort_by(|a, b| compare(a, b, sort_by, direction));
            groups
                .into_iter()
                .map(|group| group.label.unwrap().chars().take(5).collect())
                .collect()
        };
        assert_eq!(report.groups.unwrap().len(), 4);
        // Percents: Asha 95, Kabir 50, Rohan 77.8, Zoya none yet.
        assert_eq!(
            ordered(AttendanceSort::AttendancePercent, SortDirection::Asc),
            ["Kabir", "Rohan", "Asha ", "Zoya "]
        );
        assert_eq!(
            ordered(AttendanceSort::AttendancePercent, SortDirection::Desc),
            ["Asha ", "Rohan", "Kabir", "Zoya "]
        );
        // Absences: Asha 1, Kabir 3, Rohan 2, Zoya 0.
        assert_eq!(
            ordered(AttendanceSort::Absent, SortDirection::Desc),
            ["Kabir", "Rohan", "Asha ", "Zoya "]
        );
        assert_eq!(
            ordered(AttendanceSort::Absent, SortDirection::Asc),
            ["Zoya ", "Asha ", "Rohan", "Kabir"]
        );
        assert!(AttendanceSort::AttendancePercent.usual_direction() == SortDirection::Asc);
        assert!(AttendanceSort::Absent.usual_direction() == SortDirection::Desc);
    }

    #[test]
    fn a_list_that_is_held_whole_is_paged_here() {
        let rows: Vec<u32> = (1..=7).collect();
        assert_eq!(page_of(rows.clone(), 1, 3), (vec![1, 2, 3], 7));
        assert_eq!(page_of(rows.clone(), 3, 3), (vec![7], 7));
        assert_eq!(page_of(rows.clone(), 4, 3), (vec![], 7));
        assert_eq!(page_of(rows.clone(), 100_000, 50), (vec![], 7));
        assert_eq!(page_of(rows, 1, 50), ((1..=7).collect(), 7));
        assert_eq!(page_of(Vec::<u32>::new(), 1, 25), (vec![], 0));
    }

    #[test]
    fn seconds_are_shown_as_minutes_the_way_the_dashboard_rounds_them() {
        assert_eq!(minutes(Some(0)), Some(0));
        assert_eq!(minutes(Some(29)), Some(0));
        assert_eq!(minutes(Some(30)), Some(1));
        assert_eq!(minutes(Some(870)), Some(15));
        assert_eq!(minutes(Some(1790)), Some(30));
        assert_eq!(minutes(Some(u64::MAX)), Some(u64::MAX / 60));
        assert_eq!(minutes(None), None);
    }

    #[test]
    fn every_choice_is_spelled_as_the_portal_reads_it() {
        for (sent, name) in [
            ("meetings", "meetings"),
            ("summary", "summary"),
            ("intern", "intern"),
            ("sessions", "sessions"),
            ("session", "session"),
            ("standup", "standup"),
        ] {
            let mode: AttendanceMode = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(
                mode.name(),
                name,
                "a mode is named after the part it returns"
            );
        }
        for (sent, param) in [
            ("intern", "intern"),
            ("day", "day"),
            ("week", "week"),
            ("month", "month"),
            ("batch", "batch"),
        ] {
            let group_by: GroupBy = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(group_by.as_param(), param);
        }
        for status in [
            "Present",
            "Late",
            "Partial",
            "Absent",
            "Excused",
            "Pending",
            "Requires review",
            "Cancelled",
        ] {
            let read: AttendanceStatus = serde_json::from_value(json!(status)).unwrap();
            assert_eq!(read.as_stored(), status);
        }
        for wrong in [
            "absent",
            "Requires Review",
            "requires_review",
            "Missing",
            "",
        ] {
            assert!(
                serde_json::from_value::<AttendanceStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (sent, name) in [
            ("attendance_percent", "attendance_percent"),
            ("absent", "absent"),
        ] {
            let sort: AttendanceSort = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(sort.name(), name);
        }
        // A team's standup is the series the portal names after the team.
        assert_eq!(standup_series("TEAM-7a1b"), "ATS-TEAM-7a1b");
        assert!(common::id_arg(IdKind::Series, &standup_series("TEAM-7a1b")).is_ok());
    }

    #[test]
    fn an_argument_of_another_mode_is_refused_with_the_modes_it_belongs_to() {
        assert_eq!(named(&[Mode::Summary]), "\"summary\"");
        assert_eq!(
            named(&[Mode::Session, Mode::Standup]),
            "\"session\" and \"standup\""
        );
        assert_eq!(
            named(FOR_A_SERIES),
            "\"summary\", \"intern\" and \"sessions\""
        );
        assert_eq!(named(&[]), "");
        assert_eq!(
            does_not_fit("group_by", Mode::Session, FOR_THE_SUMMARY).text(),
            "INVALID_REQUEST: group_by does not go with mode \"session\". It belongs to mode \
             \"summary\"."
        );
        assert_eq!(
            does_not_fit("batch", Mode::Sessions, FOR_A_BATCH).text(),
            "INVALID_REQUEST: batch does not go with mode \"sessions\". It belongs to modes \
             \"summary\" and \"session\"."
        );
    }

    #[test]
    fn only_the_standup_mode_is_for_anyone_but_an_admin() {
        for section in GET_ATTENDANCE.sections {
            let for_admins = section.needs == Needs::Admin;
            assert_eq!(for_admins, section.name != STANDUP.name, "{}", section.name);
        }
    }
}
