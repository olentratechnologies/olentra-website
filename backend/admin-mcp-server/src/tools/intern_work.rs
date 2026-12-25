//! One intern's work: `get_intern_work`.
//!
//! Up to eight reads, sent as one batch. `warnings.history` is always the first. It says who
//! the intern is, it carries their standing and their newest daily updates, and it is the read
//! that refuses a mentor whose intern this is not and answers "not found" for an application
//! without an intern record. The lists beside it (`task.list`, `submission.list`,
//! `project.list`) answer both of those with nothing. So no part of this answer is believed
//! without it: when it fails, the call fails in its words.
//!
//! Every other part is decided from `whoami` before anything is read, and fails on its own.
//! What staff wrote about the intern (why an internship was paused or a leave was given, the
//! notes on warnings, reviewers' feedback, replies to check-ins) comes only with the `notes`
//! section, from reads of their own with `include`, because the staff API allows a key only a
//! few of those.

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    common::{
        self, Answer, IdKind, NamedCount, Needs, Part, Read, Scope, Section, ToolError, ToolResult,
        ToolSpec, UNREADABLE, taken,
    },
    intern_work_support::{
        self as support, Detail, HandInList, HandInShown, InternShown, TaskList, TaskRef, TaskRow,
        TaskShown,
    },
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{self, Day, Nullable, Tolerant, keep, shown},
    staff_api::{Call, Include, StaffApiError},
};

/// What every part rests on: the intern, as `warnings.history` tells it.
const INTERN: Section = Section {
    name: "intern",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history"],
};

// The parts of the answer, each under the name it has in `sections` and in the answer. Every
// one needs the intern as well.
const STANDING: Section = Section {
    name: "standing",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history"],
};
/// `project.list` ignores the intern for a role with `projects.summary` alone and lists every
/// project, so this part needs `projects.read`, decided here from `whoami`.
const PROJECTS: Section = Section {
    name: "projects",
    needs: Needs::All(&["interns.read", "projects.read"]),
    reads: &["warnings.history", "project.list"],
};
const TASKS: Section = Section {
    name: "tasks",
    needs: Needs::All(&["interns.read", "tasks.read"]),
    reads: &["warnings.history", "task.list"],
};
const HAND_INS: Section = Section {
    name: "hand_ins",
    needs: Needs::All(&["interns.read", "submissions.read"]),
    reads: &["warnings.history", "submission.list"],
};
/// The newest daily updates come with `warnings.history` itself.
const DAILY_UPDATES: Section = Section {
    name: "daily_updates",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history"],
};
const CHECK_INS: Section = Section {
    name: "check_ins",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history", "checkin.list"],
};
const NOTES: Section = Section {
    name: "notes",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history"],
};

pub(crate) const GET_INTERN_WORK: ToolSpec = ToolSpec {
    name: "get_intern_work",
    sections: &[
        STANDING,
        PROJECTS,
        TASKS,
        HAND_INS,
        DAILY_UPDATES,
        CHECK_INS,
        NOTES,
    ],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&GET_INTERN_WORK];

/// How much of each list is read. An intern is on a few projects and has a few dozen tasks.
const PROJECTS_READ: u64 = 20;
const TASKS_READ: u64 = 100;
const HAND_INS_READ: u64 = 30;
/// `warnings.history` carries this many daily updates at most, the newest.
const DAILY_UPDATES_READ: usize = 21;

/// How many of each thing one answer shows. Together they keep an ordinary answer under the
/// size an answer aims for.
const PROJECTS_SHOWN: usize = 10;
const OPEN_TASKS_SHOWN: usize = 15;
const APPROVED_TASKS_SHOWN: usize = 5;
const HAND_INS_SHOWN: usize = 10;
const DAILY_UPDATES_SHOWN: usize = 10;
const CHECK_INS_SHOWN: usize = 4;
/// `checkin.list` sends the newest 12 and no more, and counts the streak in those.
const CHECK_INS_READ: usize = 12;
const WARNINGS_SHOWN: usize = 5;
const REASONS_SHOWN: usize = 6;
const WARNING_NOTES_SHOWN: usize = 8;
const FEEDBACK_SHOWN: usize = 8;
const REPLIES_SHOWN: usize = 6;

/// A daily update is up to 2,000 characters; an answer shows its start.
const SUMMARY_CHARS: usize = 300;
/// What an intern wrote in a weekly check-in, each up to 2,000 characters.
const DONE_CHARS: usize = 400;
const BLOCKERS_CHARS: usize = 300;
/// What the work-standards check says about one lapse.
const DETAIL_CHARS: usize = 300;
/// What the intern answered to a warning.
const RESPONSE_CHARS: usize = 300;
/// One note of a staff member: a reason, a reply, feedback on a hand-in.
const NOTE_CHARS: usize = 400;

/// The portal gives at most three warnings before it pauses an internship.
const WARNING_LEVELS: u64 = 3;
/// A check-in's mood is 1 to 5.
const MOOD_OUT_OF: u64 = 5;

const NARROW_SECTIONS: &str =
    "Ask for fewer sections at a time: list only the ones you need in sections.";
const NEEDS_PROJECTS_READ: &str = "This needs the projects.read permission.";
const CHECK_SKIPPED: &str = "The work-standards check only runs for an Active internship.";

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// The parts of the answer. (Not a doc comment: it would be served to the client as the
// description of every item of `sections`, beside the argument's own.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum InternWorkSection {
    Standing,
    Projects,
    Tasks,
    HandIns,
    DailyUpdates,
    CheckIns,
    Notes,
}

impl InternWorkSection {
    /// Every part, in the order an answer is put together.
    const ALL: [Self; 7] = [
        Self::Standing,
        Self::Projects,
        Self::Tasks,
        Self::HandIns,
        Self::DailyUpdates,
        Self::CheckIns,
        Self::Notes,
    ];

    /// What an answer holds when `sections` is left out. The other three are the intern's own
    /// words and what staff wrote about them, and come only when asked for.
    const DEFAULT: [Self; 4] = [Self::Standing, Self::Projects, Self::Tasks, Self::HandIns];

    /// The part's name in the answer, what it needs from the role and what it reads.
    const fn spec(self) -> &'static Section {
        match self {
            Self::Standing => &STANDING,
            Self::Projects => &PROJECTS,
            Self::Tasks => &TASKS,
            Self::HandIns => &HAND_INS,
            Self::DailyUpdates => &DAILY_UPDATES,
            Self::CheckIns => &CHECK_INS,
            Self::Notes => &NOTES,
        }
    }
}

/// The arguments of `get_intern_work`. It has no `Debug`: they name a person.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GetInternWorkArgs {
    /// The intern's application id. It starts with "OL-" and is in every row of list_interns
    /// and search_applications; look the person up there by name or email first.
    pub application_id: String,
    /// The parts to return. Left out or empty: standing, projects, tasks and hand_ins.
    /// standing: where the internship stands, the warning level (0 to 3), pause and leave
    /// dates, what the work-standards check says now (state due means a warning is due; clear,
    /// cooldown, excused and not-started mean none is) with its reasons, and the last 5
    /// warnings and other entries, each with the intern's reply. projects: the projects the
    /// intern is on. tasks: counts by status over all their tasks, the tasks that are not
    /// approved yet (up to 15, the earliest due day first, with days_overdue), how many are
    /// overdue, and the last 5 approved. hand_ins: the 10 newest hand-ins with their links,
    /// the intern's notes and the review status (Submitted means waiting for review, with
    /// waiting_days). Only when listed here: daily_updates (the 10 newest, each cut to 300
    /// characters), check_ins (the last 4 weekly check-ins: what was done, blockers, mood 1 to
    /// 5) and notes (what staff wrote: why the internship was paused or a leave was given,
    /// notes on warnings, reviewers' feedback on hand-ins, replies to check-ins). notes are
    /// private: list them only when the question needs them. One key can read them about 6
    /// times in 10 minutes.
    #[serde(default)]
    #[schemars(with = "Vec<InternWorkSection>")]
    pub sections: Option<Vec<InternWorkSection>>,
}

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// `warnings.history`: who the intern is, where the internship stands, what the
    /// work-standards check says now, the warnings so far and the newest daily updates. The
    /// reasons for a pause and a leave, the notes on the entries and the details of their
    /// reasons are not read here; see [`HistoryNotes`].
    struct History {
        name: String,
        email: String,
        standing: Standing,
        /// `null` for an intern who is not Active: nothing is checked then.
        evaluation: Nullable<Evaluation>,
        policy: Policy,
        /// The newest first: warnings, pauses, resumes and leaves.
        rows: Vec<HistoryRow>,
        /// The newest first, 21 at most.
        worklogs: Vec<DailyUpdate>,
    }
}

keep! {
    struct Standing {
        /// `Active`, `Paused`, `Completed` or `Dropped`.
        status: String,
        /// How many warnings are active: 0 to 3.
        level: u64,
        last_warning_at: String,
        paused_at: String,
        resumed_at: String,
        /// The last day of a leave.
        excused_until: String,
        pause_recommended_at: String,
    }
}

keep! {
    /// What the daily check would find for this intern now. The tasks, weeks and dates behind
    /// a lapse are not read: its sentence names them.
    struct Evaluation {
        /// `due`, `clear`, `cooldown`, `excused` or `not-started`.
        state: String,
        reasons: Vec<Lapse>,
        /// What a lapse now leads to: `warning`, `pause` or `recommend`.
        action: String,
        next_level: u64,
        /// The day the next lapse can count, while recovering from a warning or on leave.
        checkable_on: String,
        open_tasks: u64,
    }
}

keep! {
    struct Lapse {
        code: String,
        label: String,
        /// On the check: a sentence the portal writes. On an entry of the history: what a staff
        /// member typed, which the staff API sends only with notes.
        detail: String,
    }
}

keep! {
    struct Policy {
        /// `off`, `preview` (nothing is sent) or `on`.
        mode: String,
        inactive_days: u64,
        auto_pause: bool,
    }
}

keep! {
    /// One entry of the history, without what staff typed into it.
    struct HistoryRow {
        /// `warning`, `pause`, `resume`, `excuse` or `pause-recommended`.
        kind: String,
        level: u64,
        label: String,
        reasons: Vec<LapseLabel>,
        /// `automatic` or `manual`.
        source: String,
        issued_at: String,
        /// `active`, `withdrawn` or `cleared`.
        status: String,
        /// On a leave: its last day.
        until: String,
        /// A staff member's name, or "Automatic check".
        issued_by: String,
        withdrawn_at: String,
        withdrawn_by: String,
        acknowledged_at: String,
        /// What the intern answered.
        response: String,
    }
}

keep! {
    struct LapseLabel {
        label: String,
    }
}

keep! {
    /// One daily update. Its own id is not read.
    struct DailyUpdate {
        day: String,
        summary: String,
        link: String,
        hours: f64,
        task_id: String,
        task_title: String,
        updated_at: String,
    }
}

keep! {
    /// `warnings.history` read with notes: what staff wrote.
    struct HistoryNotes {
        standing: StandingNotes,
        rows: Vec<HistoryNoteRow>,
    }
}

keep! {
    struct StandingNotes {
        paused_reason: String,
        excused_reason: String,
    }
}

keep! {
    struct HistoryNoteRow {
        label: String,
        issued_at: String,
        note: String,
        withdraw_reason: String,
        reasons: Vec<Lapse>,
    }
}

keep! {
    /// `project.list` for one intern. Only what a line about a project needs is read: who else
    /// is on it, its links and its description are `list_intern_projects`' to show.
    struct OwnProjects {
        items: Vec<OwnProject>,
        total: u64,
    }
}

keep! {
    struct OwnProject {
        id: String,
        name: String,
        status: String,
        progress: f64,
        due_on: String,
        hand_in: String,
        /// The role's name.
        program: String,
        /// The application ids of the interns on it. Read only to see that this intern is one
        /// of them; not sent to a role with `projects.summary` alone.
        team: Vec<String>,
    }
}

keep! {
    /// `checkin.list`: this week's check-in, when there is one, and the last twelve.
    struct CheckIns {
        /// The week it is now, as `2026-W52`.
        week: String,
        /// `null`: nothing was sent this week yet.
        current: Nullable<CheckIn>,
        recent: Vec<CheckIn>,
        /// Weeks in a row with a check-in.
        streak: u64,
    }
}

keep! {
    /// One weekly check-in, without what staff wrote back.
    struct CheckIn {
        week: String,
        done: String,
        blockers: String,
        /// 1 to 5.
        mood: u64,
        submitted_on: String,
        replied_by: String,
        replied_on: String,
    }
}

keep! {
    /// `checkin.list` read with notes: the replies.
    struct CheckInReplies {
        recent: Vec<CheckInReply>,
    }
}

keep! {
    struct CheckInReply {
        week: String,
        reply: String,
        replied_by: String,
        replied_on: String,
    }
}

keep! {
    /// `submission.list` read with notes: the reviewers' feedback.
    struct FeedbackList {
        items: Vec<FeedbackRow>,
    }
}

keep! {
    struct FeedbackRow {
        id: String,
        version: u64,
        status: String,
        reviewed_on: String,
        feedback: String,
        task: TaskRef,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    struct StandingShown {
        /// Where the internship stands: `Active`, `Paused`, `Completed` or `Dropped`.
        status: String,
        /// How many warnings are active.
        warning_level: u64,
        warning_level_out_of: u64,
        last_warning_at: String,
        paused_at: String,
        resumed_at: String,
        /// The last day of a leave.
        excused_until: String,
        pause_recommended_at: String,
        /// What the work-standards check says about the intern now.
        check: Part<CheckShown>,
        /// Said in place of the check for an intern who is not Active.
        check_skipped: String,
        policy: PolicyShown,
        /// The newest entries of the history: warnings, pauses, resumes and leaves.
        entries: Vec<EntryShown>,
        more_entries: usize,
    }
}

shown! {
    struct CheckShown {
        /// `due` (a warning is due), `clear`, `cooldown` (recovering after a warning),
        /// `excused` (on leave) or `not-started`.
        state: String,
        reasons: Vec<ReasonShown>,
        /// What a lapse leads to now: `warning`, `pause` or `recommend` (staff are asked).
        next_step: String,
        next_warning_level: u64,
        /// The day the next lapse can count.
        checkable_on: String,
        /// How many tasks wait for the intern.
        open_tasks: u64,
    }
}

shown! {
    struct ReasonShown {
        rule: String,
        label: String,
        detail: String,
    }
}

shown! {
    struct PolicyShown {
        /// `off`, `preview` (nobody is warned) or `on`.
        mode: String,
        /// Working days without work before a lapse counts.
        inactive_days: u64,
        /// Whether a lapse after the final warning pauses the internship by itself.
        auto_pause: bool,
    }
}

shown! {
    struct EntryShown {
        /// `warning`, `pause`, `resume`, `excuse` (a leave) or `pause-recommended`.
        kind: String,
        label: String,
        warning_level: u64,
        reasons: Vec<String>,
        /// `automatic` or `manual`.
        source: String,
        issued_at: String,
        issued_by: String,
        /// `active`, `withdrawn` or `cleared`.
        status: String,
        /// On a leave: its last day.
        until: String,
        withdrawn_at: String,
        withdrawn_by: String,
        acknowledged_at: String,
        /// What the intern answered.
        intern_reply: String,
    }
}

shown! {
    struct OwnProjectShown {
        project_id: String,
        name: String,
        status: String,
        /// 0 to 100.
        progress_percent: u64,
        due_on: String,
        /// Whole days since the due day, on a project that is not completed.
        days_overdue: u64,
        /// `whole_project`: each intern hands the project in once. `task_by_task` otherwise.
        hand_in: String,
        /// The role's name.
        role: String,
    }
}

#[derive(Serialize)]
struct OwnProjectsShown {
    projects: Vec<OwnProjectShown>,
    project_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_projects: Option<u64>,
}

#[derive(Serialize)]
struct TasksShown {
    /// Every task of the intern.
    total: u64,
    /// By status, over every task.
    statuses: Part<Vec<NamedCount>>,
    /// The tasks that are not approved yet, the earliest due day first.
    open: Vec<TaskShown>,
    open_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_open: Option<usize>,
    /// How many of them still wait for the intern and are past their due day.
    overdue_count: usize,
    /// The tasks that were approved last.
    recently_approved: Vec<TaskShown>,
    /// `false` when the intern has more tasks than were read.
    complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

#[derive(Serialize)]
struct HandInsShown {
    /// Every version the intern ever sent.
    total: u64,
    /// By status, over all of them. `Submitted` waits for its review.
    statuses: Part<Vec<NamedCount>>,
    /// The newest first.
    hand_ins: Vec<HandInShown>,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_hand_ins: Option<u64>,
}

shown! {
    struct DailyUpdateShown {
        /// The day the update is about.
        worked_on: String,
        /// The start of what the intern wrote.
        summary: String,
        hours: f64,
        task: String,
        task_id: String,
        link: String,
        updated_at: String,
    }
}

#[derive(Serialize)]
struct DailyUpdatesShown {
    /// The newest first.
    daily_updates: Vec<DailyUpdateShown>,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_daily_updates: Option<usize>,
    /// `false` when there can be older updates than were read.
    complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

shown! {
    struct CheckInShown {
        /// The week, as `2026-W51`.
        week: String,
        done: String,
        blockers: String,
        mood: u64,
        submitted_at: String,
        replied_by: String,
        replied_at: String,
    }
}

shown! {
    struct CheckInsShown {
        /// The week it is now.
        this_week: String,
        submitted_this_week: bool,
        /// Weeks in a row with a check-in.
        streak_weeks: u64,
        /// The newest first.
        check_ins: Vec<CheckInShown>,
        more_check_ins: usize,
        /// `false` when the intern can have older check-ins, and a longer streak, than the
        /// portal sends.
        complete: bool,
        mood_out_of: u64,
    }
}

#[derive(Serialize)]
struct NotesShown {
    standing: Part<StandingNotesShown>,
    /// The 8 last reviewed that have feedback, at most.
    hand_in_feedback: Part<Vec<FeedbackShown>>,
    /// The 6 newest, at most.
    check_in_replies: Part<Vec<ReplyShown>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_hand_in_feedback: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_check_in_replies: Option<usize>,
}

shown! {
    struct StandingNotesShown {
        /// Why the internship was paused.
        pause_reason: String,
        /// Why a leave was given.
        leave_reason: String,
        /// What staff wrote on the entries of the history, the newest first.
        entries: Vec<EntryNotesShown>,
        more_entries: usize,
        /// `true` when no reason and no note is on record.
        nothing_on_record: bool,
    }
}

shown! {
    struct EntryNotesShown {
        label: String,
        issued_at: String,
        note: String,
        withdraw_reason: String,
        reasons: Vec<ReasonShown>,
    }
}

shown! {
    struct FeedbackShown {
        hand_in_id: String,
        task: String,
        version: u64,
        status: String,
        reviewed_at: String,
        feedback: String,
    }
}

shown! {
    struct ReplyShown {
        week: String,
        replied_by: String,
        replied_at: String,
        reply: String,
    }
}

/// How many of `all` are left out when `shown` are shown; `None` when none are.
fn more_than(all: usize, shown: usize) -> Option<usize> {
    Some(all.saturating_sub(shown)).filter(|more| *more > 0)
}

fn text(value: &Option<String>, max_chars: usize, scrub: Scrub) -> Option<String> {
    common::text_field(value.clone(), max_chars, scrub)
}

/// Who the answer is about.
fn shown_intern(application_id: &str, history: &History, scrub: Scrub) -> InternShown {
    InternShown {
        application_id: common::id_field(Some(application_id.to_owned()), scrub),
        name: text(&history.name, support::NAME_CHARS, scrub),
        email: common::email_field(history.email.clone(), scrub),
        status: history
            .standing
            .as_ref()
            .and_then(|standing| text(&standing.status, support::STATUS_CHARS, scrub)),
        note: None,
    }
}

fn shown_reason(lapse: &Lapse, scrub: Scrub) -> ReasonShown {
    ReasonShown {
        rule: text(&lapse.code, 40, scrub),
        label: text(&lapse.label, support::NAME_CHARS, scrub),
        detail: text(&lapse.detail, DETAIL_CHARS, scrub),
    }
}

/// Where the internship stands. `None` when the reply has no standing at all.
fn shown_standing(history: &History, scrub: Scrub) -> Option<StandingShown> {
    let standing = history.standing.as_ref()?;
    let when = |value: &Option<String>| text(value, support::WHEN_CHARS, scrub);
    let (check, check_skipped) = match &history.evaluation {
        Some(Nullable::Value(evaluation)) => (
            Some(Part::Told(CheckShown {
                state: text(&evaluation.state, 40, scrub),
                reasons: evaluation.reasons.as_ref().map(|reasons| {
                    reasons
                        .iter()
                        .take(REASONS_SHOWN)
                        .map(|lapse| shown_reason(lapse, scrub))
                        .collect()
                }),
                next_step: text(&evaluation.action, 40, scrub),
                next_warning_level: evaluation.next_level,
                checkable_on: when(&evaluation.checkable_on),
                open_tasks: evaluation.open_tasks,
            })),
            None,
        ),
        // The staff API says that nothing is checked: the intern is not Active.
        Some(Nullable::Null) => (None, Some(CHECK_SKIPPED.to_owned())),
        // Nothing was said about the check, which is not "all clear".
        None => (Some(Part::failed(&UNREADABLE)), None),
    };
    let entries = history.rows.as_ref();
    Some(StandingShown {
        status: text(&standing.status, support::STATUS_CHARS, scrub),
        warning_level: standing.level,
        warning_level_out_of: standing.level.map(|_| WARNING_LEVELS),
        last_warning_at: when(&standing.last_warning_at),
        paused_at: when(&standing.paused_at),
        resumed_at: when(&standing.resumed_at),
        excused_until: when(&standing.excused_until),
        pause_recommended_at: when(&standing.pause_recommended_at),
        check,
        check_skipped,
        policy: history.policy.as_ref().map(|policy| PolicyShown {
            mode: text(&policy.mode, 20, scrub),
            inactive_days: policy.inactive_days,
            auto_pause: policy.auto_pause,
        }),
        entries: entries.map(|rows| {
            rows.iter()
                .take(WARNINGS_SHOWN)
                .map(|row| EntryShown {
                    kind: text(&row.kind, 40, scrub),
                    label: text(&row.label, support::NAME_CHARS, scrub),
                    warning_level: row.level,
                    reasons: row
                        .reasons
                        .as_ref()
                        .filter(|reasons| !reasons.is_empty())
                        .map(|reasons| {
                            reasons
                                .iter()
                                .take(REASONS_SHOWN)
                                .filter_map(|reason| {
                                    text(&reason.label, support::NAME_CHARS, scrub)
                                })
                                .collect()
                        }),
                    source: text(&row.source, 20, scrub),
                    issued_at: when(&row.issued_at),
                    issued_by: text(&row.issued_by, support::NAME_CHARS, scrub),
                    status: text(&row.status, support::STATUS_CHARS, scrub),
                    until: when(&row.until),
                    withdrawn_at: when(&row.withdrawn_at),
                    withdrawn_by: text(&row.withdrawn_by, support::NAME_CHARS, scrub),
                    acknowledged_at: when(&row.acknowledged_at),
                    intern_reply: text(&row.response, RESPONSE_CHARS, scrub),
                })
                .collect()
        }),
        more_entries: entries.and_then(|rows| more_than(rows.len(), WARNINGS_SHOWN)),
    })
}

/// `whole_project` or `task_by_task`, from how the portal stores it.
fn shown_hand_in_mode(stored: Option<&str>) -> Option<String> {
    match stored.map(str::trim) {
        Some("project") => Some("whole_project".to_owned()),
        Some("tasks") => Some("task_by_task".to_owned()),
        _ => None,
    }
}

/// What became of the read of the intern's projects.
enum Projects {
    Shown(OwnProjectsShown),
    /// The rows came without their teams: the short form of a role with `projects.summary`
    /// alone, for which the staff API ignores the intern and lists every project.
    NotThisRoles,
    Unreadable,
}

/// The projects the intern is on. A row that does not name the intern on its team is not
/// listed as theirs.
fn shown_projects(list: OwnProjects, application_id: &str, today: Day, scrub: Scrub) -> Projects {
    let (Some(rows), Some(total)) = (list.items, list.total) else {
        return Projects::Unreadable;
    };
    if rows.iter().any(|row| row.team.is_none()) {
        return Projects::NotThisRoles;
    }
    let sent = rows.len();
    let own: Vec<OwnProject> = rows
        .into_iter()
        .filter(|row| {
            row.team
                .as_ref()
                .is_some_and(|team| team.iter().any(|member| member == application_id))
        })
        .collect();
    // Every row that was sent is the intern's: the total is the staff API's. Otherwise only
    // what is listed here can be counted.
    let project_count = if own.len() == sent {
        total
    } else {
        u64::try_from(own.len()).unwrap_or(u64::MAX)
    };
    let projects: Vec<OwnProjectShown> = own
        .into_iter()
        .take(PROJECTS_SHOWN)
        .map(|row| {
            let completed = row
                .status
                .as_deref()
                .is_some_and(|status| status.trim().eq_ignore_ascii_case("Completed"));
            let days_overdue = row
                .due_on
                .as_deref()
                .and_then(support::day_of)
                .filter(|_| row.status.is_some() && !completed)
                .and_then(|due| support::days_between(due, today))
                .filter(|days| *days > 0);
            OwnProjectShown {
                project_id: common::id_field(row.id, scrub),
                name: text(&row.name, support::NAME_CHARS, scrub),
                status: text(&row.status, support::STATUS_CHARS, scrub),
                progress_percent: row
                    .progress
                    .map(|progress| progress.clamp(0.0, 100.0).round())
                    .and_then(u64::from_f64),
                due_on: text(&row.due_on, support::WHEN_CHARS, scrub),
                days_overdue,
                hand_in: shown_hand_in_mode(row.hand_in.as_deref()),
                role: text(&row.program, support::NAME_CHARS, scrub),
            }
        })
        .collect();
    let shown = u64::try_from(projects.len()).unwrap_or(u64::MAX);
    Projects::Shown(OwnProjectsShown {
        more_projects: Some(project_count.saturating_sub(shown)).filter(|more| *more > 0),
        projects,
        project_count,
    })
}

fn shown_statuses(counts: Option<support::StatusCounts>, scrub: Scrub) -> Part<Vec<NamedCount>> {
    Part::told(
        counts
            .and_then(|counts| counts.statuses)
            .map(|statuses| common::named_counts(statuses, scrub)),
    )
}

/// The intern's tasks: what is not approved yet, the earliest due day first, and what was
/// approved last. `None` when the reply has no rows or no total.
fn shown_tasks(list: TaskList, today: Day, scrub: Scrub) -> Option<TasksShown> {
    let rows = list.items?;
    let total = list.total?;
    let read = u64::try_from(rows.len()).unwrap_or(u64::MAX);
    let approved = |row: &TaskRow| {
        row.status
            .as_deref()
            .is_some_and(|status| status.trim().eq_ignore_ascii_case("Approved"))
    };
    let overdue_count = rows
        .iter()
        .filter(|row| {
            support::days_overdue(row.status.as_deref(), row.due_on.as_deref(), today).is_some()
        })
        .count();
    let (mut done, mut open): (Vec<TaskRow>, Vec<TaskRow>) = rows.into_iter().partition(approved);
    // A task without a readable day comes last.
    open.sort_by_cached_key(|row| {
        let due = row.due_on.as_deref().and_then(support::day_of);
        (due.is_none(), due, row.id.clone())
    });
    // Moments as the portal writes them sort as text. The newest first.
    done.sort_by(|a, b| b.reviewed_on.cmp(&a.reviewed_on));
    let open_count = open.len();
    let complete = read >= total;
    let one = |row: TaskRow| support::shown_task(row, today, Detail::OnePerson, scrub);
    Some(TasksShown {
        total,
        statuses: shown_statuses(list.counts, scrub),
        open: open.into_iter().take(OPEN_TASKS_SHOWN).map(one).collect(),
        open_count,
        more_open: more_than(open_count, OPEN_TASKS_SHOWN),
        overdue_count,
        recently_approved: done
            .into_iter()
            .take(APPROVED_TASKS_SHOWN)
            .map(one)
            .collect(),
        complete,
        note: (!complete).then(|| {
            format!(
                "This intern has {total} tasks, and only the {read} with the latest due days \
                 were read: open, open_count and overdue_count cover those. The counts by \
                 status cover all of them. For the rest use list_tasks_and_handins with this \
                 application_id."
            )
        }),
    })
}

/// The intern's newest hand-ins. `None` when the reply has no rows or no total.
fn shown_hand_ins(list: HandInList, today: Day, scrub: Scrub) -> Option<HandInsShown> {
    let rows = list.items?;
    let total = list.total?;
    let hand_ins: Vec<HandInShown> = rows
        .into_iter()
        .take(HAND_INS_SHOWN)
        .map(|row| support::shown_hand_in(row, today, Detail::OnePerson, scrub))
        .collect();
    let shown = u64::try_from(hand_ins.len()).unwrap_or(u64::MAX);
    Some(HandInsShown {
        total,
        statuses: shown_statuses(list.counts, scrub),
        hand_ins,
        more_hand_ins: Some(total.saturating_sub(shown)).filter(|more| *more > 0),
    })
}

/// The newest daily updates, each by its start. `None` when the reply has no list of them.
fn shown_daily_updates(history: &History, scrub: Scrub) -> Option<DailyUpdatesShown> {
    let updates = history.worklogs.as_ref()?;
    let complete = updates.len() < DAILY_UPDATES_READ;
    Some(DailyUpdatesShown {
        daily_updates: updates
            .iter()
            .take(DAILY_UPDATES_SHOWN)
            .map(|update| DailyUpdateShown {
                worked_on: text(&update.day, support::WHEN_CHARS, scrub),
                summary: text(&update.summary, SUMMARY_CHARS, scrub),
                hours: update.hours,
                task: text(&update.task_title, support::TITLE_CHARS, scrub),
                task_id: common::id_field(update.task_id.clone(), scrub),
                link: support::work_link(update.link.clone(), scrub),
                updated_at: text(&update.updated_at, support::WHEN_CHARS, scrub),
            })
            .collect(),
        more_daily_updates: more_than(updates.len(), DAILY_UPDATES_SHOWN),
        complete,
        note: (!complete).then(|| {
            format!(
                "Only the newest {DAILY_UPDATES_READ} daily updates are read. There can be \
                 older ones, which the dashboard shows."
            )
        }),
    })
}

/// The last weekly check-ins. `None` when the reply has no list of them.
fn shown_check_ins(check_ins: &CheckIns, scrub: Scrub) -> Option<CheckInsShown> {
    let recent = check_ins.recent.as_ref()?;
    let shown: Vec<CheckInShown> = recent
        .iter()
        .take(CHECK_INS_SHOWN)
        .map(|check_in| CheckInShown {
            week: text(&check_in.week, 20, scrub),
            done: text(&check_in.done, DONE_CHARS, scrub),
            blockers: text(&check_in.blockers, BLOCKERS_CHARS, scrub),
            mood: check_in.mood,
            submitted_at: text(&check_in.submitted_on, support::WHEN_CHARS, scrub),
            replied_by: text(&check_in.replied_by, support::NAME_CHARS, scrub),
            replied_at: text(&check_in.replied_on, support::WHEN_CHARS, scrub),
        })
        .collect();
    Some(CheckInsShown {
        this_week: text(&check_ins.week, 20, scrub),
        submitted_this_week: check_ins
            .current
            .as_ref()
            .map(|current| matches!(current, Nullable::Value(_))),
        streak_weeks: check_ins.streak,
        mood_out_of: shown
            .iter()
            .any(|check_in| check_in.mood.is_some())
            .then_some(MOOD_OUT_OF),
        more_check_ins: more_than(recent.len(), CHECK_INS_SHOWN),
        complete: Some(recent.len() < CHECK_INS_READ),
        check_ins: Some(shown),
    })
}

/// Why the internship was paused or a leave was given, and what staff wrote on the entries of
/// the history.
fn shown_standing_notes(
    read: &Result<HistoryNotes, StaffApiError>,
    scrub: Scrub,
) -> Part<StandingNotesShown> {
    let notes = match read {
        Ok(notes) => notes,
        Err(failure) => return Part::failed(failure),
    };
    let (Some(standing), Some(rows)) = (notes.standing.as_ref(), notes.rows.as_ref()) else {
        return Part::failed(&UNREADABLE);
    };
    let note = |value: &Option<String>| text(value, NOTE_CHARS, scrub);
    let with_notes: Vec<EntryNotesShown> = rows
        .iter()
        .filter_map(|row| {
            let reasons: Vec<ReasonShown> = row
                .reasons
                .iter()
                .flatten()
                .filter(|reason| {
                    reason
                        .detail
                        .as_deref()
                        .is_some_and(|detail| !detail.trim().is_empty())
                })
                .take(REASONS_SHOWN)
                .map(|reason| ReasonShown {
                    rule: None,
                    label: text(&reason.label, support::NAME_CHARS, scrub),
                    detail: note(&reason.detail),
                })
                .collect();
            let shown = EntryNotesShown {
                label: text(&row.label, support::NAME_CHARS, scrub),
                issued_at: text(&row.issued_at, support::WHEN_CHARS, scrub),
                note: note(&row.note),
                withdraw_reason: note(&row.withdraw_reason),
                reasons: Some(reasons).filter(|reasons| !reasons.is_empty()),
            };
            (shown.note.is_some() || shown.withdraw_reason.is_some() || shown.reasons.is_some())
                .then_some(shown)
        })
        .collect();
    let pause_reason = note(&standing.paused_reason);
    let leave_reason = note(&standing.excused_reason);
    // "None on record" is only said when the staff API sent both reasons and they are empty.
    let reasons_sent = standing.paused_reason.is_some() && standing.excused_reason.is_some();
    let nothing =
        reasons_sent && pause_reason.is_none() && leave_reason.is_none() && with_notes.is_empty();
    let more_entries = more_than(with_notes.len(), WARNING_NOTES_SHOWN);
    Part::Told(StandingNotesShown {
        pause_reason,
        leave_reason,
        entries: Some(with_notes.into_iter().take(WARNING_NOTES_SHOWN).collect()),
        more_entries,
        nothing_on_record: nothing.then_some(true),
    })
}

/// What reviewers wrote about the intern's hand-ins, the last reviewed first.
fn shown_feedback(
    read: &Result<FeedbackList, StaffApiError>,
    scrub: Scrub,
) -> Part<Vec<FeedbackShown>> {
    match read {
        Err(failure) => Part::failed(failure),
        Ok(list) => Part::told(list.items.as_ref().map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    Some(FeedbackShown {
                        feedback: Some(text(&row.feedback, NOTE_CHARS, scrub)?),
                        hand_in_id: common::id_field(row.id.clone(), scrub),
                        task: row
                            .task
                            .as_ref()
                            .and_then(|task| text(&task.title, support::TITLE_CHARS, scrub)),
                        version: row.version,
                        status: text(&row.status, support::STATUS_CHARS, scrub),
                        reviewed_at: text(&row.reviewed_on, support::WHEN_CHARS, scrub),
                    })
                })
                .take(FEEDBACK_SHOWN)
                .collect()
        })),
    }
}

/// How many more of the rows read have something written on them than are shown.
fn more_said<T>(
    rows: Option<&[T]>,
    shown: usize,
    text: impl Fn(&T) -> &Option<String>,
) -> Option<usize> {
    let said = rows?
        .iter()
        .filter(|row| {
            text(row)
                .as_deref()
                .is_some_and(|text| !text.trim().is_empty())
        })
        .count();
    more_than(said, shown)
}

/// What staff wrote back to the intern's check-ins, the newest first.
fn shown_replies(
    read: &Result<CheckInReplies, StaffApiError>,
    scrub: Scrub,
) -> Part<Vec<ReplyShown>> {
    match read {
        Err(failure) => Part::failed(failure),
        Ok(check_ins) => Part::told(check_ins.recent.as_ref().map(|recent| {
            recent
                .iter()
                .filter_map(|check_in| {
                    Some(ReplyShown {
                        reply: Some(text(&check_in.reply, NOTE_CHARS, scrub)?),
                        week: text(&check_in.week, 20, scrub),
                        replied_by: text(&check_in.replied_by, support::NAME_CHARS, scrub),
                        replied_at: text(&check_in.replied_on, support::WHEN_CHARS, scrub),
                    })
                })
                .take(REPLIES_SHOWN)
                .collect()
        })),
    }
}

/// A part of the notes this role may not read.
fn not_this_roles<T>(reason: String) -> Part<T> {
    Part::Missing {
        available: false,
        reason,
    }
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

#[tool_router(router = tool_router_intern_work, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "get_intern_work",
        title = "One intern's work and standing",
        description = "Interns page, one intern: the work and standing of one intern, by \
            application_id (find it with list_interns or search_applications). Returns the \
            intern (name, email, status) and the sections asked for; the sections argument \
            says what each one holds. Without sections: standing (warning level, pause and \
            leave dates, what the work-standards check says now, recent warnings), projects, \
            tasks (counts by status, open and overdue tasks) and hand_ins (the newest hand-ins \
            with their links and review status). Only when listed in sections: daily_updates, \
            check_ins (with mood and blockers) and notes (pause and leave reasons, notes on \
            warnings, reviewers' feedback, replies to check-ins); ask for notes only when the \
            question needs them. A section this role may not see, or that could not be read, \
            says so and is never shown as empty. A mentor can open only their own interns. \
            Needs the interns.read permission; tasks also need tasks.read, hand_ins \
            submissions.read and projects projects.read.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_intern_work(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<GetInternWorkArgs>,
    ) -> CallToolResult {
        common::finished(intern_work(&ctx, args).await)
    }
}

/// The failure of the read everything rests on, as the call's own.
fn no_intern(failure: StaffApiError) -> ToolError {
    let not_found = failure.status() == Some(404);
    let error = ToolError::from(failure);
    if not_found {
        error.and(
            "This application has no intern record: the person may not have joined yet. Find \
             interns with list_interns, and use get_applicant for an applicant.",
        )
    } else {
        error
    }
}

async fn intern_work(ctx: &Ctx, args: GetInternWorkArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let id = common::id_arg(IdKind::Application, &args.application_id)?;
    // In the order an answer is put together, each part once.
    let named = args.sections.unwrap_or_default();
    let asked: Vec<InternWorkSection> = if named.is_empty() {
        InternWorkSection::DEFAULT.to_vec()
    } else {
        InternWorkSection::ALL
            .into_iter()
            .filter(|section| named.contains(section))
            .collect()
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    if let Some(reason) = INTERN.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(INTERN.name, reason)
            .finish(ctx));
    }
    let refused: Vec<(InternWorkSection, String)> = asked
        .iter()
        .filter_map(|section| Some((*section, section.spec().refusal(&who)?)))
        .collect();
    let reads = |section: InternWorkSection| {
        asked.contains(&section) && !refused.iter().any(|(refused, _)| *refused == section)
    };
    let with_notes = reads(InternWorkSection::Notes);
    // Two parts of the notes come from reads that need more than the notes themselves do.
    let feedback_refused = HAND_INS.refusal(&who);
    let replies_refused = CHECK_INS.refusal(&who);
    let with_feedback = with_notes && feedback_refused.is_none();
    let with_replies = with_notes && replies_refused.is_none();

    // One batch. The intern first; then one read for each part that needs one. What staff
    // wrote is asked for in reads of their own, so that the staff API's budget for those (20
    // reads in 10 minutes for a key) can only ever cost the notes. Never `id` or `taskId` on
    // `task.list`, `id` on `submission.list` or `taskId` on `project.list`.
    let about = |method: &'static str| Call::new(method).param("applicationId", id.as_str());
    let newest = |method: &'static str, most: u64, sorted_by: &str| {
        about(method)
            .param("page", 1)
            .param("pageSize", most)
            .param("sortField", sorted_by)
            .param("sortDirection", "desc")
    };
    let mut calls = vec![about("warnings.history")];
    if with_notes {
        calls.push(about("warnings.history").include(Include::Notes));
    }
    if reads(InternWorkSection::Projects) {
        calls.push(newest("project.list", PROJECTS_READ, "createdOn"));
    }
    if reads(InternWorkSection::Tasks) {
        calls.push(newest("task.list", TASKS_READ, "dueOn"));
    }
    if reads(InternWorkSection::HandIns) {
        calls.push(newest("submission.list", HAND_INS_READ, "submittedOn"));
    }
    if with_feedback {
        calls.push(newest("submission.list", HAND_INS_READ, "reviewedOn").include(Include::Notes));
    }
    if reads(InternWorkSection::CheckIns) {
        calls.push(about("checkin.list"));
    }
    if with_replies {
        calls.push(about("checkin.list").include(Include::Notes));
    }

    // The replies come back in the order of the calls.
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let history = taken::<History>(ctx, &mut replies, &mut sent)
        .await
        .map_err(no_intern)?;
    let history_notes: Read<HistoryNotes> = if with_notes {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let projects: Read<OwnProjects> = if reads(InternWorkSection::Projects) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let tasks: Read<TaskList> = if reads(InternWorkSection::Tasks) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let hand_ins: Read<HandInList> = if reads(InternWorkSection::HandIns) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let feedback: Read<FeedbackList> = if with_feedback {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let check_ins: Read<CheckIns> = if reads(InternWorkSection::CheckIns) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let check_in_replies: Read<CheckInReplies> = if with_replies {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    // Phone numbers are masked in every text of the answer: a number an intern typed into a
    // check-in or a hand-in is not a contact detail anybody asked for.
    let scrub = Scrub::masking_phones();
    let today = who.today;
    let mut answer = Answer::new(Scope::without_batch(&who))
        .section(INTERN.name, shown_intern(&id, &history, scrub))
        .narrow_by(NARROW_SECTIONS)
        .with_budget(shape::TARGET_BYTES)
        .shortening_long_texts();
    let mut projects = projects;
    let mut tasks = tasks;
    let mut hand_ins = hand_ins;

    for section in &asked {
        let name = section.spec().name;
        if let Some((_, reason)) = refused.iter().find(|(refused, _)| refused == section) {
            answer = answer.unavailable(name, reason.clone());
            continue;
        }
        answer = match section {
            InternWorkSection::Standing => match shown_standing(&history, scrub) {
                Some(standing) => answer.section(name, standing),
                None => answer.failed(name, &UNREADABLE),
            },
            InternWorkSection::Projects => match projects.take() {
                Some(Ok(list)) => match shown_projects(list, &id, today, scrub) {
                    Projects::Shown(shown) => answer.section(name, shown),
                    Projects::NotThisRoles => answer.unavailable(name, NEEDS_PROJECTS_READ),
                    Projects::Unreadable => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, &failure),
                None => answer.failed(name, &UNREADABLE),
            },
            InternWorkSection::Tasks => match tasks.take() {
                Some(Ok(list)) => match shown_tasks(list, today, scrub) {
                    Some(shown) => answer.section(name, shown),
                    None => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, &failure),
                None => answer.failed(name, &UNREADABLE),
            },
            InternWorkSection::HandIns => match hand_ins.take() {
                Some(Ok(list)) => match shown_hand_ins(list, today, scrub) {
                    Some(shown) => answer.section(name, shown),
                    None => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, &failure),
                None => answer.failed(name, &UNREADABLE),
            },
            InternWorkSection::DailyUpdates => match shown_daily_updates(&history, scrub) {
                Some(shown) => answer.section(name, shown),
                None => answer.failed(name, &UNREADABLE),
            },
            InternWorkSection::CheckIns => match &check_ins {
                Some(Ok(list)) => match shown_check_ins(list, scrub) {
                    Some(shown) => answer.section(name, shown),
                    None => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            InternWorkSection::Notes => answer.section(
                name,
                NotesShown {
                    more_hand_in_feedback: match (&feedback, &feedback_refused) {
                        (Some(Ok(list)), None) => {
                            more_said(list.items.as_deref(), FEEDBACK_SHOWN, |row| &row.feedback)
                        }
                        _ => None,
                    },
                    more_check_in_replies: match (&check_in_replies, &replies_refused) {
                        (Some(Ok(list)), None) => {
                            more_said(list.recent.as_deref(), REPLIES_SHOWN, |row| &row.reply)
                        }
                        _ => None,
                    },
                    standing: match &history_notes {
                        Some(read) => shown_standing_notes(read, scrub),
                        None => Part::failed(&UNREADABLE),
                    },
                    hand_in_feedback: match (&feedback, &feedback_refused) {
                        (_, Some(reason)) => not_this_roles(reason.clone()),
                        (Some(read), None) => shown_feedback(read, scrub),
                        (None, None) => Part::failed(&UNREADABLE),
                    },
                    check_in_replies: match (&check_in_replies, &replies_refused) {
                        (_, Some(reason)) => not_this_roles(reason.clone()),
                        (Some(read), None) => shown_replies(read, scrub),
                        (None, None) => Part::failed(&UNREADABLE),
                    },
                },
            ),
        };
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

    const HISTORY: &str = include_str!("../../tests/fixtures/intern_work__warnings_history.json");
    const PAUSED: &str =
        include_str!("../../tests/fixtures/intern_work__warnings_history_paused.json");
    const TASK_LIST: &str = include_str!("../../tests/fixtures/intern_work__task_list.json");
    const HAND_IN_LIST: &str =
        include_str!("../../tests/fixtures/intern_work__submission_list.json");
    const CHECK_IN_LIST: &str = include_str!("../../tests/fixtures/intern_work__checkin_list.json");
    const PROJECT_LIST: &str = include_str!("../../tests/fixtures/intern_work__project_list.json");
    const ASHA: &str = "OL-0b1e2f3a-4567-4901-a345-678901234567";

    fn today() -> Day {
        Day::parse("2026-12-25").unwrap()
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

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        for history in [HISTORY, PAUSED] {
            shape::assert_tolerant::<History>(history);
            shape::assert_tolerant::<HistoryNotes>(history);
        }
        shape::assert_tolerant::<TaskList>(TASK_LIST);
        shape::assert_tolerant::<HandInList>(HAND_IN_LIST);
        shape::assert_tolerant::<FeedbackList>(HAND_IN_LIST);
        shape::assert_tolerant::<CheckIns>(CHECK_IN_LIST);
        shape::assert_tolerant::<CheckInReplies>(CHECK_IN_LIST);
        shape::assert_tolerant::<OwnProjects>(PROJECT_LIST);
    }

    #[test]
    fn the_standing_shows_no_reason_and_no_note_of_a_staff_member() {
        let scrub = Scrub::masking_phones();
        let history: History = serde_json::from_str(HISTORY).unwrap();
        let shown = serde_json::to_value(shown_standing(&history, scrub).unwrap()).unwrap();
        assert_eq!(
            names(&shown),
            [
                "check",
                "entries",
                "excused_until",
                "last_warning_at",
                "policy",
                "status",
                "warning_level",
                "warning_level_out_of",
            ]
        );
        assert_eq!(
            names(&shown["entries"][0]),
            [
                "acknowledged_at",
                "intern_reply",
                "issued_at",
                "issued_by",
                "kind",
                "label",
                "reasons",
                "source",
                "status",
                "warning_level",
            ]
        );
        assert!(!shown.to_string().contains("NOTE:"), "{shown}");

        // An intern who is not Active is not checked, and that is said.
        let paused: History = serde_json::from_str(PAUSED).unwrap();
        let shown = serde_json::to_value(shown_standing(&paused, scrub).unwrap()).unwrap();
        assert!(shown.get("check").is_none(), "{shown}");
        assert_eq!(shown["check_skipped"], CHECK_SKIPPED);
        assert_eq!(shown["status"], "Paused");
        assert_eq!(shown["warning_level"], 3);
        assert!(!shown.to_string().contains("NOTE:"), "{shown}");

        // A reply that says nothing about the check is not "all clear".
        let silent: History =
            serde_json::from_value(json!({ "standing": { "status": "Active" } })).unwrap();
        let shown = serde_json::to_value(shown_standing(&silent, scrub).unwrap()).unwrap();
        assert_eq!(shown["check"]["available"], false);
        assert!(shown.get("check_skipped").is_none());
        assert!(
            shown.get("warning_level").is_none() && shown.get("warning_level_out_of").is_none(),
            "no level is not level 0: {shown}"
        );
        // And without the standing itself there is nothing to show.
        let nothing: History = serde_json::from_value(json!({ "name": "Asha Verma" })).unwrap();
        assert!(shown_standing(&nothing, scrub).is_none());
    }

    #[test]
    fn tasks_are_split_into_what_is_open_and_what_was_approved_last() {
        let scrub = Scrub::masking_phones();
        let list: TaskList = serde_json::from_str(TASK_LIST).unwrap();
        let shown = serde_json::to_value(shown_tasks(list, today(), scrub).unwrap()).unwrap();
        let titles = |part: &str| -> Vec<String> {
            shown[part]
                .as_array()
                .unwrap()
                .iter()
                .map(|task| task["title"].as_str().unwrap().to_owned())
                .collect()
        };
        assert_eq!(
            titles("open"),
            [
                "Fix the review comments",
                "Build the login page",
                "Submit project: Applicant portal redesign",
                "Design review notes",
                "Write API tests (pair on [link removed])",
            ],
            "the earliest due day first"
        );
        assert_eq!(
            titles("recently_approved"),
            ["Set up CI", "Read the handbook"]
        );
        assert_eq!(shown["total"], 7);
        assert_eq!(shown["open_count"], 5);
        assert_eq!(shown["overdue_count"], 3);
        assert_eq!(shown["complete"], true);
        assert!(shown.get("note").is_none() && shown.get("more_open").is_none());
        // The intern is named once, at the top of the answer, and not in every row.
        assert!(shown["open"][0].get("intern").is_none());

        // More tasks than were read: said, and the numbers say what they cover.
        let mut more: Value = serde_json::from_str(TASK_LIST).unwrap();
        more["total"] = json!(140);
        let list: TaskList = serde_json::from_value(more).unwrap();
        let shown = serde_json::to_value(shown_tasks(list, today(), scrub).unwrap()).unwrap();
        assert_eq!(shown["complete"], false);
        assert_eq!(
            shown["note"],
            "This intern has 140 tasks, and only the 7 with the latest due days were read: open, \
             open_count and overdue_count cover those. The counts by status cover all of them. \
             For the rest use list_tasks_and_handins with this application_id."
        );

        // Without its rows or its total there is no part, and without its counts no zeros.
        let broken: TaskList = serde_json::from_value(json!({ "items": [] })).unwrap();
        assert!(shown_tasks(broken, today(), scrub).is_none());
        let uncounted: TaskList =
            serde_json::from_value(json!({ "items": [], "total": 0 })).unwrap();
        let shown = serde_json::to_value(shown_tasks(uncounted, today(), scrub).unwrap()).unwrap();
        assert_eq!(shown["statuses"]["available"], false);
        assert_eq!(shown["open"], json!([]));
    }

    #[test]
    fn a_project_is_listed_only_when_it_names_the_intern_on_its_team() {
        let scrub = Scrub::masking_phones();
        let list = |value: &str| -> OwnProjects { serde_json::from_str(value).unwrap() };
        let Projects::Shown(shown) = shown_projects(list(PROJECT_LIST), ASHA, today(), scrub)
        else {
            panic!("the fixture holds this intern's projects");
        };
        let shown = serde_json::to_value(shown).unwrap();
        assert_eq!(shown["project_count"], 2);
        assert_eq!(
            names(&shown["projects"][0]),
            [
                "days_overdue",
                "due_on",
                "hand_in",
                "name",
                "progress_percent",
                "project_id",
                "role",
                "status",
            ]
        );
        assert!(
            shown["projects"][1].get("days_overdue").is_none(),
            "completed"
        );

        // Another intern is on the first project only.
        let other = "OL-1c2d3e4f-5678-4012-b456-789012345678";
        let Projects::Shown(shown) = shown_projects(list(PROJECT_LIST), other, today(), scrub)
        else {
            panic!("rows with their teams are readable");
        };
        assert_eq!(shown.project_count, 1);
        assert_eq!(shown.projects.len(), 1);

        // Rows without their teams are the short form: every project there is, not this
        // intern's.
        let short = json!({
            "items": [{ "id": "PRJ-1", "name": "Portal", "status": "In progress" }],
            "total": 1
        });
        assert!(matches!(
            shown_projects(serde_json::from_value(short).unwrap(), ASHA, today(), scrub),
            Projects::NotThisRoles
        ));
        assert!(matches!(
            shown_projects(
                serde_json::from_value(json!({ "items": [] })).unwrap(),
                ASHA,
                today(),
                scrub
            ),
            Projects::Unreadable
        ));
        let none = serde_json::from_value(json!({ "items": [], "total": 0 })).unwrap();
        let Projects::Shown(shown) = shown_projects(none, ASHA, today(), scrub) else {
            panic!("on no project is an answer");
        };
        assert_eq!(shown.project_count, 0);
    }

    #[test]
    fn notes_say_none_only_when_the_staff_api_sent_none() {
        let scrub = Scrub::masking_phones();
        let told = |value: Value| -> Value {
            let notes: HistoryNotes = serde_json::from_value(value).unwrap();
            serde_json::to_value(shown_standing_notes(&Ok(notes), scrub)).unwrap()
        };
        assert_eq!(
            told(json!({ "standing": { "pausedReason": "", "excusedReason": "" }, "rows": [] })),
            json!({ "entries": [], "nothing_on_record": true })
        );
        // Entries without a word of staff are not listed, and are not "nothing sent".
        assert_eq!(
            told(json!({
                "standing": { "pausedReason": "", "excusedReason": "" },
                "rows": [{ "label": "First warning", "note": "", "reasons": [{ "label": "Task overdue" }] }]
            })),
            json!({ "entries": [], "nothing_on_record": true })
        );
        // A reply without the reasons says nothing about them.
        assert_eq!(
            told(json!({ "standing": {}, "rows": [] })),
            json!({ "entries": [] })
        );
        assert_eq!(told(json!({ "rows": [] }))["available"], false);
        assert_eq!(told(json!({ "standing": {} }))["available"], false);

        let paused: HistoryNotes = serde_json::from_str(PAUSED).unwrap();
        let shown = serde_json::to_value(shown_standing_notes(&Ok(paused), scrub)).unwrap();
        assert_eq!(
            shown,
            json!({
                "pause_reason": "NOTE: no work for three weeks after the final warning",
                "leave_reason": "NOTE: medical leave, papers sent to Meera",
                "entries": [{
                    "label": "Internship paused",
                    "issued_at": "2026-12-15T04:30:00.000Z",
                    "note": "NOTE: no work for three weeks after the final warning",
                    "reasons": [{
                        "label": "Paused by the internship team",
                        "detail": "NOTE: no work for three weeks after the final warning"
                    }]
                }]
            })
        );
    }

    #[test]
    fn every_section_has_a_name_of_its_own_and_is_in_the_tools_list() {
        let mut names: Vec<&str> = InternWorkSection::ALL
            .iter()
            .map(|section| section.spec().name)
            .collect();
        for (section, name) in InternWorkSection::ALL.iter().zip(&names) {
            let said: InternWorkSection = serde_json::from_value(json!(name)).unwrap();
            assert!(said == *section, "{name}");
            assert!(
                GET_INTERN_WORK
                    .sections
                    .iter()
                    .any(|listed| listed.name == *name),
                "{name}"
            );
            // Nothing is read for a part without the read that says who the intern is.
            assert!(section.spec().reads.contains(&"warnings.history"), "{name}");
        }
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), InternWorkSection::ALL.len());
        assert_eq!(GET_INTERN_WORK.sections.len(), InternWorkSection::ALL.len());
        for default in InternWorkSection::DEFAULT {
            assert!(InternWorkSection::ALL.contains(&default));
        }
        // What an intern wrote for themselves and what staff wrote about them is not default.
        for on_request in [
            InternWorkSection::DailyUpdates,
            InternWorkSection::CheckIns,
            InternWorkSection::Notes,
        ] {
            assert!(!InternWorkSection::DEFAULT.contains(&on_request));
        }
        for wrong in ["warnings", "checkins", "submissions", "all", ""] {
            assert!(
                serde_json::from_value::<InternWorkSection>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
    }
}
