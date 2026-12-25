//! The Dashboard page: `get_dashboard_overview`.
//!
//! The dashboard has no read of its own. Its browser works every number out from one snapshot,
//! by the rules of `apps/web/src/lib/intern/overview-model.mjs`, and that snapshot is not on the
//! staff API's read list: it is capped (the newest 100 applications, 500 interns, 1,000 tasks)
//! and it carries meeting links. This tool reads the lists behind the snapshot and applies the
//! same rules here: `overviewKpis` (cards), `attentionItems` (needs_attention), `agenda`
//! (coming_up) and `pipeline`.
//!
//! Where it differs from the dashboard, on purpose, and says so in its answer:
//!
//! - It reads whole lists, so where the dashboard's snapshot is cut off its numbers are larger.
//! - Offers about to expire come from `offer.extendable`: unanswered offers of people who can
//!   still answer.
//! - "Selected, no offer" is the Applications page's rule (`withoutOffer`), not the dashboard's
//!   subtraction, which also counts people who have already accepted.
//! - Onboarding is the approval queue of the Offers page, with how many can be approved now.
//! - Certificates are the total less the revoked ones.
//! - Interview times are read off the timeline of Shortlisted applications, the way
//!   `get_applicant` reads one, and are labelled as such.
//! - An Active intern without an end date is not "finishing this week". (The dashboard's card
//!   counts such an intern by accident; its own to-do list does not.)
//!
//! How it reads:
//!
//! - `whoami` is asked afresh on every call, and every part is decided from it before anything
//!   is read. A cached overview is therefore only ever served for the access the key has now,
//!   and a key that stopped working fails at once.
//! - The reads of the parts the role may see go out as one batch. A second batch fetches
//!   further pages where the first showed there are more. One call never sends more than
//!   [`MAX_READS`] reads; what that leaves unread is said (`complete: false`, and `at_least`
//!   in place of `count`), never passed off as the whole.
//! - `task.list` and `submission.list` have no batch filter. For one batch, work is told apart
//!   by that batch's interns, which `intern.list` gives.
//! - The shaped overview is cached for 30 seconds per key, scope and access
//!   ([`Slot::Overview`]). An overview in which a read failed is answered but not kept.

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::{
    applications::{INTERVIEW_SOURCE, Schedule, TimelineEntry, shown_interview},
    common::{
        self, Answer, BatchBasis, Needs, Part, Read, Scope, Section, ToolResult, ToolSpec,
        UNREADABLE,
    },
};
use crate::{
    cache::Slot,
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{self, Day, keep, shown},
    staff_api::{BatchReplies, Call, MAX_BATCH, Reply, StaffApiError, WhoAmI},
};

// ---------------------------------------------------------------------------------------------
// What a role may see
// ---------------------------------------------------------------------------------------------

/// The Dashboard page itself is for roles with `overview.read`, and so is every part of this
/// tool. Each part then needs what its own page needs.
const DASHBOARD: Needs = Needs::All(&["overview.read"]);

// The four sections of the answer, as the `sections` argument names them.
const CARDS: Section = Section {
    name: "cards",
    needs: DASHBOARD,
    reads: &[],
};
const NEEDS_ATTENTION: Section = Section {
    name: "needs_attention",
    needs: DASHBOARD,
    reads: &[],
};
const COMING_UP: Section = Section {
    name: "coming_up",
    needs: DASHBOARD,
    reads: &[],
};
const PIPELINE: Section = Section {
    name: "pipeline",
    needs: DASHBOARD,
    reads: &["insights.staff"],
};

// The parts inside `cards`, each under its key there.
const APPLICATIONS: Section = Section {
    name: "applications",
    needs: DASHBOARD,
    reads: &["insights.staff"],
};
/// Also what the internship dates in `coming_up` need.
const ACTIVE_INTERNS: Section = Section {
    name: "active_interns",
    needs: Needs::All(&["overview.read", "interns.read"]),
    reads: &["intern.list"],
};
const CERTIFICATES: Section = Section {
    name: "certificates",
    needs: Needs::All(&["overview.read", "certificates.read"]),
    reads: &["certificate.list"],
};

// The parts inside `needs_attention`, each under its key there. Five of them also decide a kind
// of event in `coming_up`.
const APPLICATIONS_TO_REVIEW: Section = Section {
    name: "applications_to_review",
    needs: Needs::All(&["overview.read", "applications.read"]),
    reads: &["application.list"],
};
const AI_REVIEWS_IN_PROGRESS: Section = Section {
    name: "ai_reviews_in_progress",
    needs: Needs::All(&["overview.read", "applications.read"]),
    reads: &["application.list"],
};
const INTERVIEWS_TODAY: Section = Section {
    name: "interviews_today",
    needs: Needs::All(&["overview.read", "applications.read"]),
    reads: &["application.list"],
};
/// Whether a person has an offer is an admin's to see, as on the dashboard.
const SELECTED_WITHOUT_OFFER: Section = Section {
    name: "selected_without_offer",
    needs: Needs::Admin,
    reads: &["application.list"],
};
const OFFERS_EXPIRING: Section = Section {
    name: "offers_expiring",
    needs: Needs::Admin,
    reads: &["offer.extendable"],
};
const ONBOARDING_TO_APPROVE: Section = Section {
    name: "onboarding_to_approve",
    needs: Needs::Admin,
    reads: &["onboarding.reviewQueue"],
};
const HAND_INS_TO_REVIEW: Section = Section {
    name: "hand_ins_to_review",
    needs: Needs::All(&["overview.read", "submissions.read"]),
    reads: &["submission.list"],
};
const OVERDUE_WORK: Section = Section {
    name: "overdue_work",
    needs: Needs::All(&["overview.read", "tasks.read"]),
    reads: &["task.list"],
};
const INTERNS_FINISHING: Section = Section {
    name: "interns_finishing",
    needs: Needs::All(&["overview.read", "interns.read"]),
    reads: &["intern.list"],
};
const ROLES_CLOSING: Section = Section {
    name: "roles_closing",
    needs: Needs::All(&["overview.read", "programs.view"]),
    reads: &["program.list"],
};

/// Not a part of the answer: what telling work apart by one batch needs beside the work itself.
const INTERNS_OF_THE_BATCH: Section = Section {
    name: "interns_of_the_batch",
    needs: Needs::All(&["interns.read"]),
    reads: &["intern.list"],
};

pub(crate) const GET_DASHBOARD_OVERVIEW: ToolSpec = ToolSpec {
    name: "get_dashboard_overview",
    sections: &[
        CARDS,
        NEEDS_ATTENTION,
        COMING_UP,
        PIPELINE,
        APPLICATIONS,
        ACTIVE_INTERNS,
        CERTIFICATES,
        APPLICATIONS_TO_REVIEW,
        AI_REVIEWS_IN_PROGRESS,
        INTERVIEWS_TODAY,
        SELECTED_WITHOUT_OFFER,
        OFFERS_EXPIRING,
        ONBOARDING_TO_APPROVE,
        HAND_INS_TO_REVIEW,
        OVERDUE_WORK,
        INTERNS_FINISHING,
        ROLES_CLOSING,
    ],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&GET_DASHBOARD_OVERVIEW];

// ---------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------

/// The most reads one call of this tool sends, `program.batches` included. The staff API lets
/// a key make 300 a minute, and a batch holds 16.
pub const MAX_READS: usize = 32;
/// One read is kept back for `program.batches`, which the batch rule may need.
const READS_OF_ITS_OWN: usize = MAX_READS - 1;
/// Rows a page of a list holds here: the most the staff API gives.
const PAGE: u64 = 100;
/// How many of the longest-waiting applications of one status are read.
const WAITING_ROWS: u64 = 25;
/// How many rows are read of a list that is only counted and named from.
const PEOPLE_READ: u64 = 5;

/// How many people and roles the short lists of an answer name.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Named {
    /// In each part of `needs_attention`.
    people: usize,
    /// For each kind of event on one day of `coming_up`.
    day_people: usize,
    /// In a list of roles.
    roles: usize,
}

/// From the usual number of names down to none. An answer uses the first of these that keeps
/// its sections within [`SECTIONS_TARGET`]: its counts are always whole, and names are what it
/// can do with fewer of. The last one has no names at all, so it is as small as an answer gets.
const NAMED: [Named; 4] = [
    Named {
        people: 5,
        day_people: 3,
        roles: 5,
    },
    Named {
        people: 3,
        day_people: 1,
        roles: 3,
    },
    Named {
        people: 1,
        day_people: 0,
        roles: 1,
    },
    Named::none(),
];
/// What the four sections together aim to stay under: the size an answer aims for, less room
/// for the scope and the list of batches around them.
const SECTIONS_TARGET: usize = shape::TARGET_BYTES - 3 * 1024;

impl Named {
    /// No names at all.
    const fn none() -> Self {
        Self {
            people: 0,
            day_people: 0,
            roles: 0,
        }
    }

    /// What an answer with fewer names than usual says about it.
    fn said(self) -> Option<String> {
        const WHOLE: &str = "Every count is whole. Ask for one section at a time, for example \
            sections [\"needs_attention\"], to see more names.";
        let usual = NAMED.first().is_some_and(|usual| *usual == self);
        match (usual, self.people, self.day_people) {
            (true, _, _) => None,
            (false, 0, _) => Some(format!(
                "To keep this answer small, nobody is named in it. {WHOLE}"
            )),
            (false, people, 0) => Some(format!(
                "To keep this answer small, fewer names are given than usual: at most {people} \
                 in each part of needs_attention and none in coming_up. {WHOLE}"
            )),
            (false, people, day_people) => Some(format!(
                "To keep this answer small, fewer names are given than usual: at most {people} \
                 in each part of needs_attention and {day_people} for each kind of event on a \
                 day of coming_up. {WHOLE}"
            )),
        }
    }
}
/// `coming_up` covers today and the six days after it, as the dashboard's agenda does.
const AGENDA_DAYS: i64 = 7;
/// "Finishing this week" is a last day today or within seven days.
const FINISHING_DAYS: i64 = 7;
const CERTIFICATE_DAYS: i64 = 30;
const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 24 * HOUR_MS;
/// An offer is "expiring soon" within three days, and urgent within one.
const OFFER_SOON_MS: i64 = 3 * DAY_MS;
const OFFER_URGENT_MS: i64 = DAY_MS;
/// A role is "closing soon" within three days.
const WINDOW_SOON_MS: i64 = 3 * DAY_MS;
/// Overdue work is critical from this many items.
const OVERDUE_CRITICAL: u64 = 5;
/// The oldest application has waited long from this many days.
const WAITED_LONG_DAYS: i64 = 7;
const NAME_CHARS: usize = 120;
const TITLE_CHARS: usize = 160;
const INSTANT_CHARS: usize = 40;
const SKILLS_SHOWN: usize = 8;
const MONTHS_SHOWN: usize = 12;
const BATCHES_SHOWN: usize = 50;

/// Application statuses in the order of the pipeline; the last three close an application.
const PIPELINE_STATUSES: [&str; 5] = [
    "Applied",
    "Under Review",
    "Shortlisted",
    "Selected",
    "Joined",
];
const CLOSED_STATUSES: [&str; 3] = ["Rejected", "Declined", "Withdrawn"];
/// The statuses of work that is not handed in yet. `task.list` takes one status at a time.
const OPEN_TASK_STATUSES: [&str; 3] = ["Todo", "In progress", "Changes requested"];
const ACTIVE: &str = "Active";
const REVOKED: &str = "Revoked";
const PUBLISHED: &str = "published";
/// What `shown_interview` calls an interview whose newest entry cancelled it.
const CANCELLED: &str = "cancelled";
/// The timeline entry the portal writes when an application arrives.
const RECEIVED: &str = "Application received";
/// A task of this kind is a whole project handed in, one per intern.
const WHOLE_PROJECT: &str = "project";

const CRITICAL: &str = "critical";
const WARNING: &str = "warning";
const INFO: &str = "info";

const NARROW_BY: &str = "Ask for one section at a time, for example sections \
    [\"needs_attention\"], or for one batch or one schedule.";

// What each number counts, said beside it.
const APPLICATIONS_COUNTS: &str = "Applications by where they stand now. total is every status. \
    to_review is Applied plus Under Review. selection_rate_percent is Selected plus Joined out of \
    total. Months are UTC months. With a batch: a person who joined counts in the batch on their \
    intern record.";
const ACTIVE_INTERNS_COUNTS: &str = "Interns by the status of their internship: count is Active, \
    in_total is every status. With a batch: interns whose record is in that batch.";
const CERTIFICATES_COUNTS: &str = "Certificates that are not revoked. With a batch: by the batch \
    on the person's intern record, or else on their application.";
const PIPELINE_COUNTS: &str = "Applications by status now, by role, by the UTC month they were \
    received in, and the skills named most. percent_of_total is out of total.";
const TO_REVIEW_COUNTS: &str = "Applications with status Applied or Under Review. \
    oldest_waiting_days is how long the earliest of them has waited, in whole days.";
const AI_REVIEWS_COUNTS: &str = "Applications whose AI resume review is still running.";
const INTERVIEWS_COUNTS: &str = "Interviews today (India time) that did not start more than an \
    hour ago, read off the timeline of applications with status Shortlisted. The earliest comes \
    first.";
const SELECTED_COUNTS: &str = "Applications with status Selected that have no accepted offer and \
    no unanswered one, not even one past its deadline (list_followups has those): the rule of the \
    Applications page. The dashboard subtracts sent offers from \
    Selected instead, which also counts people who have already accepted.";
const OFFERS_COUNTS: &str = "Unanswered offers whose deadline is within 72 hours, of people who \
    can still answer. Critical when the first is within 24 hours.";
const ONBOARDING_COUNTS: &str = "People waiting in the onboarding approval queue of the Offers \
    page; ready_to_approve of them can be approved now. This is not the dashboard's count of \
    submitted forms, which cannot be worked out from the queue.";
const HAND_INS_COUNTS: &str = "Hand-ins with status Submitted, waiting for a review. With a \
    batch: those of interns whose record is in that batch.";
const OVERDUE_COUNTS: &str = "Work with status Todo, In progress or Changes requested whose due \
    day has passed: tasks, and project_submissions (a project handed in whole, one per intern). \
    With a batch: that of interns whose record is in that batch. Critical from 5.";
const FINISHING_COUNTS: &str = "Active interns whose last day is today or within the next 7 \
    days. With a batch: interns whose record is in that batch.";
const ROLES_COUNTS: &str = "Published roles that take applications now and whose window closes \
    within 3 days. Roles are the same for every batch.";
const COMING_INTERVIEWS: &str = "Interviews of Shortlisted applications that did not start more \
    than an hour ago.";
const COMING_OFFERS: &str = "Deadlines of unanswered offers that are still ahead.";
const COMING_STARTS: &str = "First days of Active interns.";
const COMING_ENDS: &str = "Last days of Active interns.";
const COMING_WORK: &str = "Work with status Todo, In progress or Changes requested, by its due \
    day: tasks, and project_submissions (a project handed in whole).";
const COMING_WINDOWS: &str = "Published roles whose application window closes that day. \
    window_phase says whether the role takes applications now.";

// Where the whole list is, for a part that names only its first few.
const LIST_TO_REVIEW: &str = "search_applications with status \"Applied\" or \"Under Review\", \
    sort_by \"applied_on\" and sort_dir \"asc\"";
const LIST_AI_REVIEWS: &str = "search_applications with ai_review_status \"pending\"";
const LIST_INTERVIEWS: &str = "search_applications with status \"Shortlisted\"; get_applicant \
    shows one person's interview time";
const LIST_SELECTED: &str = "search_applications with status \"Selected\" and without_offer true";
const LIST_OFFERS: &str = "list_offers and list_followups";
const LIST_ONBOARDING: &str = "list_followups";
const LIST_WORK: &str = "list_tasks_and_handins";
const LIST_INTERNS: &str = "list_interns with status \"Active\"";
const LIST_ROLES: &str = "get_roles_and_setup";

const MENTOR_INTERVIEWS: &str = "The dashboard shows a mentor only interviews of their own \
    interns; this covers every shortlisted application.";
const MENTOR_OWN_INTERNS: &str = "This key is a mentor's: only their own interns are counted.";
const MENTOR_EVERYONE: &str = "This key is a mentor's, and this covers every applicant, not only \
    their own interns.";
const MENTOR_CERTIFICATES: &str = "The dashboard shows a mentor only the certificates of their \
    own interns; this covers everyone.";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

// `insights.staff`: counts only.
keep! {
    struct Insights {
        /// By status. A status nobody has is not in it.
        status_counts: BTreeMap<String, u64>,
        /// By the role's id.
        by_program: BTreeMap<String, u64>,
        total_applications: u64,
        /// The last twelve UTC months, the current one last.
        months: Vec<Month>,
        /// The fifty skills named most.
        skills: Vec<SkillCount>,
    }
}
keep! {
    struct Month {
        /// `YYYY-MM`.
        month: String,
        applications: u64,
    }
}
keep! {
    struct SkillCount {
        name: String,
        count: u64,
    }
}

// `application.list`, three ways. Staff get the stored application, so everything a list must
// not show (phone, location, notes, bio, links, scores) is left out by not being here.
keep! {
    /// A list that is only counted.
    struct Totals {
        total: u64,
    }
}
keep! {
    struct WaitingList {
        items: Vec<WaitingRow>,
        total: u64,
    }
}
keep! {
    struct WaitingRow {
        id: String,
        name: String,
        email: String,
        status: String,
        /// A UTC calendar day.
        applied_on: String,
        history: Vec<ReceivedEntry>,
    }
}
keep! {
    /// Of a timeline entry, what tells when an application arrived.
    struct ReceivedEntry {
        title: String,
        date: String,
    }
}
keep! {
    struct ShortlistedList {
        items: Vec<ShortlistedRow>,
        total: u64,
    }
}
keep! {
    struct ShortlistedRow {
        id: String,
        name: String,
        email: String,
        /// Read by `applications::shown_interview`, and by nothing else here.
        history: Vec<TimelineEntry>,
    }
}

keep! {
    /// By status, over every filter of a list but the status itself.
    struct StatusCounts {
        statuses: BTreeMap<String, u64>,
    }
}

// `intern.list`: the stored intern record with the person's application joined on.
keep! {
    struct InternList {
        items: Vec<InternRow>,
        total: u64,
        counts: StatusCounts,
    }
}
keep! {
    struct InternRow {
        application_id: String,
        batch: String,
        status: String,
        start_on: String,
        end_on: String,
        application: Person,
    }
}
keep! {
    /// The person a row is about, as the list reads join them on.
    struct Person {
        name: String,
        email: String,
        schedule: String,
    }
}

// `certificate.list`.
keep! {
    struct CertificateList {
        items: Vec<CertificateRow>,
        total: u64,
        counts: StatusCounts,
    }
}
keep! {
    struct CertificateRow {
        issued_on: String,
        status: String,
    }
}

// `task.list` and `submission.list`.
keep! {
    struct TaskList {
        items: Vec<TaskRow>,
        total: u64,
    }
}
keep! {
    struct TaskRow {
        application_id: String,
        title: String,
        due_on: String,
        kind: String,
        application: Person,
    }
}
keep! {
    struct HandInList {
        items: Vec<HandInRow>,
        total: u64,
    }
}
keep! {
    struct HandInRow {
        application_id: String,
        submitted_on: String,
        application: Person,
        task: TaskOfHandIn,
    }
}
keep! {
    struct TaskOfHandIn {
        title: String,
    }
}

// `offer.extendable` and `onboarding.reviewQueue`: unpaged lists, read in slices.
keep! {
    struct OfferList {
        /// How many there are in all, whatever slice was asked for.
        count: u64,
        items: Vec<OfferRow>,
    }
}
keep! {
    struct OfferRow {
        application_id: String,
        name: String,
        email: String,
        /// When the offer stops taking an answer. `null`: it never does.
        expires_on: String,
    }
}
keep! {
    struct OnboardingQueue {
        count: u64,
        /// How many of them can be approved as they are.
        ready: u64,
        items: Vec<OnboardingRow>,
    }
}
keep! {
    struct OnboardingRow {
        application_id: String,
        name: String,
        email: String,
        submitted_on: String,
        ready: bool,
    }
}

// `program.list`: the roles and where each one's application window stands.
keep! {
    struct RoleList {
        items: Vec<RoleRow>,
    }
}
keep! {
    struct RoleRow {
        id: String,
        name: String,
        /// `draft`, `published` or `archived`.
        status: String,
        enabled: bool,
        window: Window,
    }
}
keep! {
    struct Window {
        /// `off`, `upcoming`, `open` or `closed`.
        phase: String,
        opens_at: String,
        closes_at: String,
    }
}

impl WaitingRow {
    /// The moment the application arrived, as the dashboard takes it: the date of its
    /// "Application received" entry, or else its applied day at midnight in India.
    fn received(&self) -> Option<String> {
        let entry = self.history.iter().flatten().find(|entry| {
            entry.title.as_deref() == Some(RECEIVED)
                && entry.date.as_deref().is_some_and(|date| !date.is_empty())
        });
        if let Some(date) = entry.and_then(|entry| entry.date.as_deref())
            && millis(date).is_some()
        {
            return Some(date.to_owned());
        }
        let day = self.applied_on.as_deref().filter(|day| !day.is_empty())?;
        Some(if day.len() == 10 {
            format!("{day}T00:00:00+05:30")
        } else {
            day.to_owned()
        })
    }
}

impl TaskRow {
    fn due(&self) -> Option<Day> {
        self.due_on.as_deref().and_then(day_of)
    }
}

impl CertificateRow {
    fn issued(&self) -> Option<Day> {
        self.issued_on.as_deref().and_then(day_of)
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// One person in a short list. Which of the dates it carries depends on the list.
    struct PersonShown {
        application_id: String,
        name: String,
        email: String,
        status: String,
        applied_on: String,
        received_at: String,
        /// When an interview is.
        at: String,
        /// The same moment as a clock in India shows it.
        at_india: String,
        expires_at: String,
        submitted_at: String,
        ready: bool,
        start_on: String,
        end_on: String,
        due_on: String,
        /// The title of the task.
        task: String,
        /// `task` or `project submission`.
        kind: &'static str,
        batch: String,
    }
}

shown! {
    struct RoleShown {
        role_id: String,
        role: String,
        closes_at: String,
        closes_at_india: String,
        /// `off`, `upcoming`, `open` or `closed`.
        window_phase: String,
    }
}

shown! {
    /// The application numbers of the dashboard's first four cards.
    struct ApplicationsCard {
        batch: String,
        counts: &'static str,
        total: u64,
        this_month: u64,
        last_month: u64,
        change_vs_last_month_percent: i64,
        to_review: u64,
        to_review_percent_of_total: i64,
        shortlisted: u64,
        selected: u64,
        joined: u64,
        selection_rate_percent: i64,
        note: String,
    }
}

shown! {
    struct InternsCard {
        batch: String,
        counts: &'static str,
        /// Active interns.
        count: u64,
        in_total: u64,
        finishing_in_7_days: u64,
        complete: bool,
        note: String,
    }
}

shown! {
    struct CertificatesCard {
        batch: String,
        counts: &'static str,
        count: u64,
        issued_in_last_30_days: u64,
        complete: bool,
        note: String,
    }
}

#[derive(Serialize)]
struct CardsShown {
    applications: Part<ApplicationsCard>,
    active_interns: Part<InternsCard>,
    certificates: Part<CertificatesCard>,
}

shown! {
    struct PipelineShown {
        batch: String,
        counts: &'static str,
        total: u64,
        /// Applications in one of the five open stages.
        open: u64,
        stages: Vec<StageShown>,
        closed: Vec<StageShown>,
        by_role: Vec<RoleCount>,
        months: Vec<MonthShown>,
        top_skills: Vec<common::NamedCount>,
        note: String,
    }
}

#[derive(Serialize)]
struct StageShown {
    status: &'static str,
    count: u64,
    percent_of_total: f64,
}

#[derive(Serialize)]
struct RoleCount {
    role_id: String,
    count: u64,
}

#[derive(Serialize)]
struct MonthShown {
    month: String,
    applications: u64,
}

shown! {
    /// One thing that may need attention: how many, how urgent, and the first few.
    struct ItemShown {
        count: u64,
        /// In place of `count` when not everything could be read.
        at_least: u64,
        complete: bool,
        note: String,
        /// `critical`, `warning` or `info`, by the dashboard's rules. Left out at zero.
        severity: &'static str,
        batch: String,
        counts: &'static str,
        oldest_waiting_days: i64,
        oldest_waiting_days_at_least: i64,
        oldest_received_at: String,
        first_expires_at: String,
        ready_to_approve: u64,
        tasks: u64,
        project_submissions: u64,
        /// Shortlisted applications with an interview entry whose time could not be read.
        unreadable_times: u64,
        people: Vec<PersonShown>,
        roles: Vec<RoleShown>,
        listed_by: &'static str,
        source: &'static str,
    }
}

#[derive(Serialize)]
struct AttentionShown {
    /// The parts that found something, in the order the dashboard lists them.
    most_urgent_first: Vec<&'static str>,
    applications_to_review: Part<ItemShown>,
    ai_reviews_in_progress: Part<ItemShown>,
    interviews_today: Part<ItemShown>,
    selected_without_offer: Part<ItemShown>,
    offers_expiring: Part<ItemShown>,
    onboarding_to_approve: Part<ItemShown>,
    hand_ins_to_review: Part<ItemShown>,
    overdue_work: Part<ItemShown>,
    interns_finishing: Part<ItemShown>,
    roles_closing: Part<ItemShown>,
}

#[derive(Serialize)]
struct ComingUpShown {
    from_on: Day,
    to_on: Day,
    batch: String,
    /// Only the days that have something.
    days: Vec<DayShown>,
    /// What `days` covers: for each kind of event how many there are, or why it is not there.
    kinds: KindsShown,
}

shown! {
    struct DayShown {
        day_on: String,
        is_today: bool,
        interviews: DayPeople,
        offers_expiring: DayPeople,
        internships_starting: DayPeople,
        internships_ending: DayPeople,
        work_due: WorkDue,
        applications_closing: DayRoles,
    }
}

impl DayShown {
    /// Whether the day has something of the batch's own: a role closing is the same for every
    /// batch.
    fn of_the_batch(&self) -> bool {
        self.interviews.is_some()
            || self.offers_expiring.is_some()
            || self.internships_starting.is_some()
            || self.internships_ending.is_some()
            || self.work_due.is_some()
    }
}

#[derive(Serialize)]
struct DayPeople {
    count: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    first: Vec<PersonShown>,
}

#[derive(Serialize)]
struct DayRoles {
    count: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    first: Vec<RoleShown>,
}

#[derive(Serialize)]
struct WorkDue {
    tasks: u64,
    project_submissions: u64,
}

#[derive(Serialize)]
struct KindsShown {
    interviews: Part<KindShown>,
    offers_expiring: Part<KindShown>,
    internships_starting: Part<KindShown>,
    internships_ending: Part<KindShown>,
    work_due: Part<KindShown>,
    applications_closing: Part<KindShown>,
}

shown! {
    struct KindShown {
        /// How many there are in the seven days.
        events: u64,
        complete: bool,
        note: String,
        counts: &'static str,
        source: &'static str,
    }
}

shown! {
    struct BatchShown {
        name: String,
        applicants: u64,
        interns: u64,
        /// Marks the batch new applications go to.
        current: bool,
        /// Marks the batch people go to when they join.
        joining: bool,
    }
}

/// The four sections of an answer, each there when it was asked for and may be seen.
#[derive(Serialize)]
struct Sections {
    cards: Option<CardsShown>,
    needs_attention: Option<AttentionShown>,
    coming_up: Option<ComingUpShown>,
    pipeline: Option<Part<PipelineShown>>,
}

/// The overview as it is kept for 30 seconds: its sections, already shaped.
struct Shaped {
    counted_at: String,
    today: Day,
    sections: Sections,
    /// Said when fewer people are named than usual, so that the answer stays small.
    shortened: Option<String>,
    /// Everything that was read came back, and all of it says "none".
    nothing_found: bool,
    /// No read failed, so the next call may be answered with this.
    keep: bool,
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// The sections of the answer. (Not a doc comment: it would be served to the client as the
// description of every item of `sections`, beside the argument's own.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum OverviewSection {
    Cards,
    NeedsAttention,
    ComingUp,
    Pipeline,
}

impl OverviewSection {
    /// Every section, in the order an answer is put together.
    const ALL: [Self; 4] = [
        Self::Cards,
        Self::NeedsAttention,
        Self::ComingUp,
        Self::Pipeline,
    ];

    const fn spec(self) -> &'static Section {
        match self {
            Self::Cards => &CARDS,
            Self::NeedsAttention => &NEEDS_ATTENTION,
            Self::ComingUp => &COMING_UP,
            Self::Pipeline => &PIPELINE,
        }
    }
}

/// The arguments of `get_dashboard_overview`. Every one is optional; the comments are what an
/// AI model reads.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GetDashboardOverviewArgs {
    /// The batch to count for, by its name (for example "Batch 2"), or "all" for every batch.
    /// Left out: the current batch, the one new applications go to, as the dashboard opens. It
    /// often has no interns yet, and the answer then lists the batches there are. A person
    /// counts in the batch they are in now: an applicant in the batch of their application, an
    /// intern in the batch on their intern record. Tasks and hand-ins are counted for the
    /// interns of the batch. Roles and their application windows are the same for every batch.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// Only full-time or only part-time people. Roles are not narrowed by it.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// The sections to return. Left out or empty: all four; ask for fewer to get a smaller and
    /// faster answer. cards: applications (total, this month, to review, shortlisted, selected,
    /// selection rate), active_interns and certificates. needs_attention: one entry per thing
    /// to act on, each with a count (0 when there is none), a severity, what exactly it counts,
    /// at most 5 people and the tool that lists the rest: applications_to_review,
    /// ai_reviews_in_progress, interviews_today, selected_without_offer, offers_expiring,
    /// onboarding_to_approve, hand_ins_to_review, overdue_work, interns_finishing,
    /// roles_closing; most_urgent_first orders those that found something. coming_up: today and
    /// the next 6 days in India time, per day the interviews, offer deadlines, internship first
    /// and last days, work due and application windows closing, and under kinds how many of
    /// each there are. pipeline: applications per status with their share, per role, per month,
    /// and the 8 skills named most. Every section needs overview.read. Inside them:
    /// applications_to_review, ai_reviews_in_progress and interviews need applications.read;
    /// selected_without_offer, offers and onboarding need the admin role; hand_ins_to_review
    /// needs submissions.read; overdue_work and work due need tasks.read; active_interns,
    /// interns_finishing and internship days need interns.read; certificates needs
    /// certificates.read; roles_closing and application windows need programs.view. For one
    /// batch, tasks and hand-ins also need interns.read.
    #[serde(default)]
    #[schemars(with = "Vec<OverviewSection>")]
    pub sections: Option<Vec<OverviewSection>>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

#[tool_router(router = tool_router_overview, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "get_dashboard_overview",
        title = "Dashboard overview: key numbers and what needs attention",
        description = "Dashboard page: key numbers, what needs attention and what is coming up, from \
            full lists by the dashboard's own rules. Returns up to four sections: cards \
            (applications received, to review, shortlisted, selected; active interns; \
            certificates), needs_attention (applications to review and the longest wait, \
            AI reviews running, interviews today, selected without an offer, offers \
            expiring, onboarding to approve, hand-ins to review, overdue work, interns \
            finishing, roles closing: each a count, up to 5 names and the tool that lists \
            the rest), coming_up (the next 7 days) and pipeline (applications per status, \
            role and month, top skills). Use it for what needs attention today, how many \
            are waiting and how the pipeline is doing; the list tools give full lists. \
            Without batch it covers the current batch. Interview times come from the \
            application timeline. A part this role may not see, or that failed, says so \
            and is never shown as zero. Needs the overview.read permission; each part also \
            needs its own page's permission.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_dashboard_overview(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<GetDashboardOverviewArgs>,
    ) -> CallToolResult {
        common::finished(overview(&ctx, args).await)
    }
}

async fn overview(ctx: &Ctx, args: GetDashboardOverviewArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let schedule = args.schedule.map(Schedule::as_stored);
    // In the order an answer is put together, each section once.
    let named = args.sections.unwrap_or_default();
    let asked: Vec<OverviewSection> = OverviewSection::ALL
        .into_iter()
        .filter(|section| named.is_empty() || named.contains(section))
        .collect();

    // Always asked afresh. This tool can answer from its cache alone, so what the key may see
    // now is settled first; and a key that stopped working fails here, before any answer.
    let who = ctx.who_fresh().await?;
    let refused: Vec<(OverviewSection, String)> = asked
        .iter()
        .filter_map(|section| Some((*section, section.spec().refusal(&who)?)))
        .collect();
    if refused.len() == asked.len() {
        let mut answer = Answer::new(Scope::without_batch(&who));
        for (section, reason) in refused {
            answer = answer.unavailable(section.spec().name, reason);
        }
        return Ok(answer.finish(ctx));
    }

    let default_batch = batch.is_none();
    let mut scope = Scope::for_batch(ctx, &who, batch, false, BatchBasis::Application)
        .await?
        .with_schedule(schedule);
    let wanted = |section: OverviewSection| {
        asked.contains(&section) && !refused.iter().any(|(refused, _)| *refused == section)
    };
    let plan = Plan::new(&who, wanted, scope.batch().is_some(), schedule.is_some());

    // The shaped overview is kept for 30 seconds, for this key, scope and access. One in which
    // a read failed is answered all the same, but not kept: the next call asks again.
    let slot = Slot::Overview(plan.kept_as(scope.batch(), schedule, &who));
    let mut not_kept: Option<Shaped> = None;
    let kept = ctx
        .cached(slot, async {
            let shaped = build(ctx, &who, &plan, scope.batch(), schedule).await?;
            if shaped.keep {
                Ok(shaped)
            } else {
                not_kept = Some(shaped);
                // Only says "do not keep this": the overview itself is in `not_kept`.
                Err(StaffApiError::Unavailable)
            }
        })
        .await;
    let shaped = match (kept, not_kept) {
        (Ok(shaped), _) => shaped,
        (Err(_), Some(shaped)) => Arc::new(shaped),
        (Err(failure), None) => return Err(failure.into()),
    };

    // "Nothing in this batch" is said with the other batches beside it. When the current batch
    // was used and has something, the batches are listed all the same: it is the batch new
    // applications go to, and often has no interns yet.
    let mut batches = None;
    if scope.batch().is_some() {
        if shaped.nothing_found {
            scope.nothing_found(ctx).await?;
        } else if default_batch {
            batches = Some(common::batches(ctx).await);
        }
    }

    let scrub = Scrub::masking_phones();
    let mut answer = Answer::new(scope)
        .section("counted_at", &shaped.counted_at)
        .section("today_on", shaped.today)
        .narrow_by(NARROW_BY)
        .shortening_long_texts();
    if let Some(fewer_names) = &shaped.shortened {
        answer = answer.section("shortened", fewer_names);
    }
    answer = match batches {
        None => answer,
        Some(Ok(known)) => match known.batches.as_deref() {
            Some(rows) => {
                let answer = answer.section("batches", shown_batches(rows, scrub));
                if who.mentoring {
                    answer.section("batches_note", common::MENTOR_BATCH_COUNTS)
                } else {
                    answer
                }
            }
            None => answer.failed("batches", &UNREADABLE),
        },
        Some(Err(failure)) => answer.unavailable("batches", failure.text()),
    };
    for section in asked {
        let name = section.spec().name;
        if let Some((_, reason)) = refused.iter().find(|(refused, _)| *refused == section) {
            answer = answer.unavailable(name, reason.clone());
            continue;
        }
        answer = match section {
            OverviewSection::Cards => whole(answer, name, shaped.sections.cards.as_ref()),
            OverviewSection::NeedsAttention => {
                whole(answer, name, shaped.sections.needs_attention.as_ref())
            }
            OverviewSection::ComingUp => whole(answer, name, shaped.sections.coming_up.as_ref()),
            OverviewSection::Pipeline => whole(answer, name, shaped.sections.pipeline.as_ref()),
        };
    }
    Ok(answer.finish(ctx))
}

/// Adds a section that was shaped; one that was asked for and is not there is said to be so.
fn whole(answer: Answer, name: &'static str, section: Option<&impl Serialize>) -> Answer {
    match section {
        Some(section) => answer.section(name, section),
        None => answer.failed(name, &UNREADABLE),
    }
}

fn shown_batches(rows: &[common::BatchRow], scrub: Scrub) -> Vec<BatchShown> {
    rows.iter()
        .take(BATCHES_SHOWN)
        .map(|row| BatchShown {
            name: common::text_field(row.name.clone(), common::BATCH_NAME_MAX_CHARS, scrub),
            applicants: row.applicants,
            interns: row.interns,
            current: row.current.filter(|current| *current),
            joining: row.joining.filter(|joining| *joining),
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// The plan: what is asked for and allowed, decided before anything is read
// ---------------------------------------------------------------------------------------------

/// Which sections were asked for and may be seen, and for each part inside them why this role
/// may not see it (`None`: it may). Nothing here is data, so it can be printed: its `Debug`
/// form is part of the name an overview is cached under.
#[derive(Debug)]
struct Plan {
    cards: bool,
    attention: bool,
    coming_up: bool,
    pipeline: bool,
    applications: Option<String>,
    active_interns: Option<String>,
    certificates: Option<String>,
    to_review: Option<String>,
    ai_reviews: Option<String>,
    interviews: Option<String>,
    selected: Option<String>,
    offers: Option<String>,
    onboarding: Option<String>,
    hand_ins: Option<String>,
    work: Option<String>,
    finishing: Option<String>,
    roles: Option<String>,
    /// A batch is in force, so work is told apart by that batch's interns.
    one_batch: bool,
    /// A schedule is in force.
    one_schedule: bool,
}

impl Plan {
    fn new(
        who: &WhoAmI,
        wanted: impl Fn(OverviewSection) -> bool,
        one_batch: bool,
        one_schedule: bool,
    ) -> Self {
        // `task.list` and `submission.list` know no batch. Without the batch's interns, work
        // cannot be counted for one batch, and is not counted for all of them instead.
        let of_the_batch = one_batch
            .then(|| INTERNS_OF_THE_BATCH.refusal(who))
            .flatten()
            .map(|reason| {
                format!(
                    "{reason} It is what tells whose work belongs to one batch. Pass batch \
                     \"all\" to count this over every batch."
                )
            });
        let work = |section: &Section| section.refusal(who).or_else(|| of_the_batch.clone());
        Self {
            cards: wanted(OverviewSection::Cards),
            attention: wanted(OverviewSection::NeedsAttention),
            coming_up: wanted(OverviewSection::ComingUp),
            pipeline: wanted(OverviewSection::Pipeline),
            applications: APPLICATIONS.refusal(who),
            active_interns: ACTIVE_INTERNS.refusal(who),
            certificates: CERTIFICATES.refusal(who),
            to_review: APPLICATIONS_TO_REVIEW.refusal(who),
            ai_reviews: AI_REVIEWS_IN_PROGRESS.refusal(who),
            interviews: INTERVIEWS_TODAY.refusal(who),
            selected: SELECTED_WITHOUT_OFFER.refusal(who),
            offers: OFFERS_EXPIRING.refusal(who),
            onboarding: ONBOARDING_TO_APPROVE.refusal(who),
            hand_ins: work(&HAND_INS_TO_REVIEW),
            work: work(&OVERDUE_WORK),
            finishing: INTERNS_FINISHING.refusal(who),
            roles: ROLES_CLOSING.refusal(who),
            one_batch,
            one_schedule,
        }
    }

    /// The name this overview is kept under: the scope, the day, and everything about the
    /// role that shapes it. An access that changed is another name, and so is another day.
    fn kept_as(&self, batch: Option<&str>, schedule: Option<&str>, who: &WhoAmI) -> String {
        format!(
            "{batch:?}\u{1f}{schedule:?}\u{1f}{}\u{1f}{}\u{1f}{self:?}",
            who.today, who.mentoring
        )
    }

    fn reads_insights(&self) -> bool {
        (self.cards && self.applications.is_none()) || self.pipeline
    }
    fn reads_waiting(&self) -> bool {
        self.attention && self.to_review.is_none()
    }
    fn reads_ai_reviews(&self) -> bool {
        self.attention && self.ai_reviews.is_none()
    }
    fn reads_shortlisted(&self) -> bool {
        (self.attention || self.coming_up) && self.interviews.is_none()
    }
    fn reads_selected(&self) -> bool {
        self.attention && self.selected.is_none()
    }
    fn reads_offers(&self) -> bool {
        (self.attention || self.coming_up) && self.offers.is_none()
    }
    fn reads_onboarding(&self) -> bool {
        self.attention && self.onboarding.is_none()
    }
    fn reads_roles(&self) -> bool {
        (self.attention || self.coming_up) && self.roles.is_none()
    }
    fn reads_certificates(&self) -> bool {
        self.cards && self.certificates.is_none()
    }
    fn reads_tasks(&self) -> bool {
        (self.attention || self.coming_up) && self.work.is_none()
    }
    fn reads_hand_ins(&self) -> bool {
        self.attention && self.hand_ins.is_none()
    }
    /// Every intern of the batch is read, of every status, to tell whose work is the batch's.
    fn reads_every_intern(&self) -> bool {
        self.one_batch && (self.reads_tasks() || self.reads_hand_ins())
    }
    fn reads_interns(&self) -> bool {
        (self.cards && self.active_interns.is_none())
            || ((self.attention || self.coming_up) && self.finishing.is_none())
            || self.reads_every_intern()
    }
    /// Hand-ins are read row by row, to tell whose they are, and not only counted.
    fn reads_every_hand_in(&self) -> bool {
        self.one_batch || self.one_schedule
    }
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/// One read of the overview.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Source {
    Insights,
    AiReviews,
    Selected,
    Offers,
    Onboarding,
    Roles,
    Certificates,
    Interns,
    HandIns,
    /// The open work of one status, by its place in [`OPEN_TASK_STATUSES`].
    Tasks(usize),
    Applied,
    UnderReview,
    Shortlisted,
}

/// How each read is asked for in this call.
struct Asks<'a> {
    batch: Option<&'a str>,
    schedule: Option<&'static str>,
    every_intern: bool,
    every_hand_in: bool,
}

impl Asks<'_> {
    /// The read `source` makes for its page `page` (from 1).
    fn call(&self, source: Source, page: u64) -> Call {
        let paged = |method: &'static str, size: u64| {
            Call::new(method)
                .param("page", page)
                .param("pageSize", size)
        };
        let people = |call: Call| {
            call.param_if("batch", self.batch)
                .param_if("schedule", self.schedule)
        };
        let waiting = |status: &'static str| {
            people(
                paged("application.list", WAITING_ROWS)
                    .param("status", status)
                    .param("sortField", "appliedOn")
                    .param("sortDirection", "asc"),
            )
        };
        match source {
            Source::Insights => people(Call::new("insights.staff")),
            Source::AiReviews => {
                people(paged("application.list", 1).param("aiReviewStatus", "pending"))
            }
            Source::Selected => people(
                paged("application.list", PEOPLE_READ)
                    .param("status", "Selected")
                    .param("withoutOffer", true)
                    .param("sortField", "appliedOn")
                    .param("sortDirection", "asc"),
            ),
            Source::Offers => people(Call::new("offer.extendable"))
                .slice(page.saturating_sub(1).saturating_mul(PAGE), PAGE),
            Source::Onboarding => people(Call::new("onboarding.reviewQueue")).slice(0, PAGE),
            Source::Roles => Call::new("program.list"),
            Source::Certificates => people(
                paged("certificate.list", PAGE)
                    .param("sortField", "issuedOn")
                    .param("sortDirection", "desc"),
            ),
            // By status from A to Z, so that the Active interns come first whatever else
            // follows them.
            Source::Interns => people(
                paged("intern.list", PAGE)
                    .param_if("status", (!self.every_intern).then_some(ACTIVE))
                    .param("sortField", "status")
                    .param("sortDirection", "asc"),
            ),
            Source::HandIns => paged("submission.list", self.hand_ins_page())
                .param("status", "Submitted")
                .param("sortField", "submittedOn")
                .param("sortDirection", "asc"),
            Source::Tasks(status) => paged("task.list", PAGE)
                .param_if("status", OPEN_TASK_STATUSES.get(status).copied())
                .param("sortField", "dueOn")
                .param("sortDirection", "asc"),
            Source::Applied => waiting("Applied"),
            Source::UnderReview => waiting("Under Review"),
            Source::Shortlisted => {
                people(paged("application.list", PAGE).param("status", "Shortlisted"))
            }
        }
    }

    fn hand_ins_page(&self) -> u64 {
        if self.every_hand_in {
            PAGE
        } else {
            PEOPLE_READ
        }
    }
}

/// Why a list was not read to its end.
#[derive(Clone)]
enum Shortfall {
    /// The call had no reads left.
    Budget,
    /// A later page could not be read.
    Failed(StaffApiError),
}

/// The rows of a list that is read page by page: what was read of it so far.
struct Walk<Row> {
    rows: Vec<Row>,
    /// How many rows the list holds, as its first page told.
    total: u64,
    page_size: u64,
    pages: u64,
    /// A page came back short: the list ends there, whatever its total said.
    ended: bool,
    shortfall: Option<Shortfall>,
}

impl<Row> Walk<Row> {
    /// A first page. One without its rows or its total is a reply this server cannot read,
    /// never an empty list.
    fn first(
        rows: Option<Vec<Row>>,
        total: Option<u64>,
        page_size: u64,
    ) -> Result<Self, StaffApiError> {
        let (Some(rows), Some(total)) = (rows, total) else {
            return Err(UNREADABLE.clone());
        };
        let ended = count(rows.len()) < page_size;
        Ok(Self {
            rows,
            total,
            page_size,
            pages: 1,
            ended,
            shortfall: None,
        })
    }

    fn add(&mut self, page: Result<Option<Vec<Row>>, StaffApiError>) {
        // Behind a page that is missing, the next one cannot be placed.
        if self.shortfall.is_some() {
            return;
        }
        match page {
            Ok(Some(rows)) => {
                self.ended |= count(rows.len()) < self.page_size;
                self.rows.extend(rows);
                self.pages = self.pages.saturating_add(1);
            }
            Ok(None) => self.shortfall = Some(Shortfall::Failed(UNREADABLE.clone())),
            Err(failure) => self.shortfall = Some(Shortfall::Failed(failure)),
        }
    }

    fn read(&self) -> u64 {
        count(self.rows.len())
    }

    /// Every row of the list was read.
    fn exhausted(&self) -> bool {
        self.ended || self.read() >= self.total
    }

    /// How many more pages the list has, going by its total.
    fn pages_left(&self) -> u64 {
        self.total
            .div_ceil(self.page_size.max(1))
            .saturating_sub(self.pages)
    }

    /// Everything this call needed of the list was read.
    fn whole(&self) -> bool {
        self.shortfall.is_none()
    }

    /// Marks the list as cut short when it was neither read to its end nor far `enough`.
    fn settle(&mut self, enough: bool) {
        if self.shortfall.is_none() && !self.exhausted() && !enough {
            self.shortfall = Some(Shortfall::Budget);
        }
    }

    /// The sentence for a list that was cut short: "Only the first 200 of 340 ... were read".
    fn cut_short(&self, rows_are: &str) -> Option<String> {
        let read = self.read();
        let total = self.total.max(read);
        match self.shortfall.as_ref()? {
            Shortfall::Budget => Some(format!(
                "Only the first {read} of {total} {rows_are} were read: one call of this tool \
                 sends at most {MAX_READS} reads."
            )),
            Shortfall::Failed(failure) => Some(format!(
                "Only the first {read} of {total} {rows_are} were read. The rest failed: {}",
                failure.tool_text()
            )),
        }
    }

    fn failed_later(&self) -> bool {
        matches!(self.shortfall, Some(Shortfall::Failed(_)))
    }
}

/// A list whose first page also tells how many rows there are of each status.
struct Counted<Row> {
    walk: Walk<Row>,
    statuses: Option<BTreeMap<String, u64>>,
}

/// What the reads of one call gave. `None`: not asked for.
#[derive(Default)]
struct Gathered {
    insights: Read<Insights>,
    ai_reviews: Read<Totals>,
    selected: Read<WaitingList>,
    offers: Read<Walk<OfferRow>>,
    onboarding: Read<OnboardingQueue>,
    roles: Read<RoleList>,
    certificates: Read<Counted<CertificateRow>>,
    interns: Read<Counted<InternRow>>,
    hand_ins: Read<Walk<HandInRow>>,
    tasks: [Read<Walk<TaskRow>>; 3],
    applied: Read<WaitingList>,
    under_review: Read<WaitingList>,
    shortlisted: Read<Walk<ShortlistedRow>>,
}

/// The next reply of a batch. The results of one batch have to fit one answer of the staff API
/// together; a read that no longer did is refused in its place and asked for again on its own,
/// as long as the call has a read left for it.
async fn taken<T: DeserializeOwned>(
    ctx: &Ctx,
    replies: &mut BatchReplies,
    call: Call,
    left: &mut usize,
) -> Result<Reply<T>, StaffApiError> {
    match replies.take::<T>() {
        Err(failure) if failure.code() == "RESPONSE_TOO_LARGE" && *left > 0 => {
            *left -= 1;
            ctx.call::<T>(call).await
        }
        reply => reply,
    }
}

/// One page of a list as it arrived: its rows, how many rows the list holds, and for the
/// lists that tell it, how many there are of each status.
struct PageRead<Row> {
    rows: Option<Vec<Row>>,
    total: Option<u64>,
    counts: Option<StatusCounts>,
}

impl<Row> PageRead<Row> {
    fn of(rows: Option<Vec<Row>>, total: Option<u64>) -> Self {
        Self {
            rows,
            total,
            counts: None,
        }
    }
}

/// A page of a list: its first page starts the walk, a later one is added to it.
fn turn<Row>(
    walk: &mut Read<Walk<Row>>,
    page: Result<PageRead<Row>, StaffApiError>,
    page_size: u64,
) {
    match walk {
        None => {
            *walk = Some(page.and_then(|page| Walk::first(page.rows, page.total, page_size)));
        }
        Some(Ok(walk)) => walk.add(page.map(|page| page.rows)),
        Some(Err(_)) => {}
    }
}

/// The same for a list with counts by status, which its first page tells.
fn turn_counted<Row>(counted: &mut Read<Counted<Row>>, page: Result<PageRead<Row>, StaffApiError>) {
    match counted {
        None => {
            *counted = Some(page.and_then(|page| {
                Ok(Counted {
                    walk: Walk::first(page.rows, page.total, PAGE)?,
                    statuses: page.counts.and_then(|counts| counts.statuses),
                })
            }));
        }
        Some(Ok(counted)) => counted.walk.add(page.map(|page| page.rows)),
        Some(Err(_)) => {}
    }
}

impl Gathered {
    /// Sends one round of reads as one batch and takes its replies. An empty round sends
    /// nothing.
    async fn read(
        &mut self,
        ctx: &Ctx,
        asks: &Asks<'_>,
        round: &[(Source, u64)],
        left: &mut usize,
    ) -> Result<(), StaffApiError> {
        if round.is_empty() {
            return Ok(());
        }
        let calls: Vec<Call> = round
            .iter()
            .map(|(source, page)| asks.call(*source, *page))
            .collect();
        *left = left.saturating_sub(calls.len());
        let mut replies = ctx.batch(calls.clone()).await?;
        for ((source, _), call) in round.iter().zip(calls) {
            self.take(ctx, &mut replies, *source, call, asks, left)
                .await;
        }
        Ok(())
    }

    /// Takes the reply to `call`, which `source` made, out of `replies`.
    async fn take(
        &mut self,
        ctx: &Ctx,
        replies: &mut BatchReplies,
        source: Source,
        call: Call,
        asks: &Asks<'_>,
        left: &mut usize,
    ) {
        match source {
            Source::Insights => {
                self.insights = Some(data(taken(ctx, replies, call, left).await));
            }
            Source::AiReviews => {
                self.ai_reviews = Some(data(taken(ctx, replies, call, left).await));
            }
            Source::Selected => {
                self.selected = Some(data(taken(ctx, replies, call, left).await));
            }
            Source::Applied => {
                self.applied = Some(data(taken(ctx, replies, call, left).await));
            }
            Source::UnderReview => {
                self.under_review = Some(data(taken(ctx, replies, call, left).await));
            }
            Source::Onboarding => {
                self.onboarding = Some(data(taken(ctx, replies, call, left).await));
            }
            Source::Roles => {
                self.roles = Some(data(taken(ctx, replies, call, left).await));
            }
            Source::Offers => {
                let page = data::<OfferList>(taken(ctx, replies, call, left).await)
                    .map(|list| PageRead::of(list.items, list.count));
                turn(&mut self.offers, page, PAGE);
            }
            Source::Shortlisted => {
                let page = data::<ShortlistedList>(taken(ctx, replies, call, left).await)
                    .map(|list| PageRead::of(list.items, list.total));
                turn(&mut self.shortlisted, page, PAGE);
            }
            Source::HandIns => {
                let page = data::<HandInList>(taken(ctx, replies, call, left).await)
                    .map(|list| PageRead::of(list.items, list.total));
                turn(&mut self.hand_ins, page, asks.hand_ins_page());
            }
            Source::Tasks(status) => {
                let page = data::<TaskList>(taken(ctx, replies, call, left).await)
                    .map(|list| PageRead::of(list.items, list.total));
                if let Some(walk) = self.tasks.get_mut(status) {
                    turn(walk, page, PAGE);
                }
            }
            Source::Interns => {
                let page = data::<InternList>(taken(ctx, replies, call, left).await).map(|list| {
                    PageRead {
                        rows: list.items,
                        total: list.total,
                        counts: list.counts,
                    }
                });
                turn_counted(&mut self.interns, page);
            }
            Source::Certificates => {
                let page =
                    data::<CertificateList>(taken(ctx, replies, call, left).await).map(|list| {
                        PageRead {
                            rows: list.items,
                            total: list.total,
                            counts: list.counts,
                        }
                    });
                turn_counted(&mut self.certificates, page);
            }
        }
    }

    /// The further pages worth asking for with the `left` reads this call still has. Every
    /// list that has more gets its next page in turn, the lists most of the answer rests on
    /// first, so that no long list uses up what the others need. How far open work and
    /// certificates have to be read is only known page by page, so their pages are asked for as
    /// far as their totals go.
    fn follow_ups(&self, asks: &Asks<'_>, today: Day, left: usize) -> Vec<(Source, u64)> {
        // For each list that has more: the pages read of it, and how many more it has.
        let mut lists: Vec<(Source, u64, u64)> = Vec::new();
        let mut has_more = |source: Source, pages: u64, further: u64| {
            if further > 0 {
                lists.push((source, pages, further));
            }
        };
        if let Some(Ok(interns)) = &self.interns
            && !interns.walk.exhausted()
        {
            let walk = &interns.walk;
            has_more(Source::Interns, walk.pages, walk.pages_left());
        }
        if let Some(Ok(walk)) = &self.shortlisted
            && !walk.exhausted()
        {
            has_more(Source::Shortlisted, walk.pages, walk.pages_left());
        }
        if let Some(Ok(walk)) = &self.offers
            && !walk.exhausted()
        {
            has_more(Source::Offers, walk.pages, walk.pages_left());
        }
        if let Some(Ok(certificates)) = &self.certificates
            && !certificates.walk.exhausted()
            && !read_past_30_days(&certificates.walk, today)
        {
            let walk = &certificates.walk;
            has_more(Source::Certificates, walk.pages, walk.pages_left());
        }
        for (status, walk) in self.tasks.iter().enumerate() {
            if let Some(Ok(walk)) = walk
                && !walk.exhausted()
                && !read_past_the_week(walk, today)
            {
                has_more(Source::Tasks(status), walk.pages, walk.pages_left());
            }
        }
        if asks.every_hand_in
            && let Some(Ok(walk)) = &self.hand_ins
            && !walk.exhausted()
        {
            has_more(Source::HandIns, walk.pages, walk.pages_left());
        }

        let most = lists
            .iter()
            .map(|(_, _, further)| *further)
            .max()
            .unwrap_or(0);
        let mut more = Vec::new();
        'turns: for turn in 1..=most {
            for (source, pages, further) in &lists {
                if turn > *further {
                    continue;
                }
                if more.len() >= left {
                    break 'turns;
                }
                more.push((*source, pages.saturating_add(turn)));
            }
        }
        more
    }

    /// Marks every list that could not be read as far as it had to be.
    fn settle(&mut self, asks: &Asks<'_>, today: Day) {
        if let Some(Ok(interns)) = &mut self.interns {
            interns.walk.settle(false);
        }
        if let Some(Ok(walk)) = &mut self.shortlisted {
            walk.settle(false);
        }
        if let Some(Ok(walk)) = &mut self.offers {
            walk.settle(false);
        }
        if let Some(Ok(certificates)) = &mut self.certificates {
            let enough = read_past_30_days(&certificates.walk, today);
            certificates.walk.settle(enough);
        }
        if let Some(Ok(walk)) = &mut self.hand_ins {
            // When hand-ins are only counted, their first rows are all that is needed.
            walk.settle(!asks.every_hand_in);
        }
        for walk in self.tasks.iter_mut().flatten().flatten() {
            let enough = read_past_the_week(walk, today);
            walk.settle(enough);
        }
    }

    /// Whether any read failed. Such an overview is answered, but not kept.
    fn failed_somewhere(&self) -> bool {
        fn failed<T>(read: &Read<T>) -> bool {
            matches!(read, Some(Err(_)))
        }
        fn broke<Row>(walk: &Read<Walk<Row>>) -> bool {
            matches!(walk, Some(Err(_))) || matches!(walk, Some(Ok(walk)) if walk.failed_later())
        }
        failed(&self.insights)
            || failed(&self.ai_reviews)
            || failed(&self.selected)
            || failed(&self.onboarding)
            || failed(&self.roles)
            || failed(&self.applied)
            || failed(&self.under_review)
            || broke(&self.offers)
            || broke(&self.hand_ins)
            || broke(&self.shortlisted)
            || self.tasks.iter().any(broke)
            || matches!(&self.interns, Some(Err(_)))
            || matches!(&self.interns, Some(Ok(interns)) if interns.walk.failed_later())
            || matches!(&self.certificates, Some(Err(_)))
            || matches!(&self.certificates, Some(Ok(found)) if found.walk.failed_later())
    }

    /// Whether anything was read that belongs to one batch. The roles do not: they are the
    /// same for every batch.
    fn read_of_the_batch(&self) -> bool {
        self.insights.is_some()
            || self.ai_reviews.is_some()
            || self.selected.is_some()
            || self.offers.is_some()
            || self.onboarding.is_some()
            || self.certificates.is_some()
            || self.interns.is_some()
            || self.hand_ins.is_some()
            || self.tasks.iter().any(Option::is_some)
            || self.applied.is_some()
            || self.under_review.is_some()
            || self.shortlisted.is_some()
    }
}

fn data<T>(reply: Result<Reply<T>, StaffApiError>) -> Result<T, StaffApiError> {
    reply.map(|reply| reply.data)
}

/// Open work is read from the earliest due day on, as far as the end of the coming week.
fn read_past_the_week(walk: &Walk<TaskRow>, today: Day) -> bool {
    let Some(beyond) = today.plus_days(AGENDA_DAYS) else {
        return false;
    };
    walk.rows
        .iter()
        .any(|row| row.due().is_some_and(|due| due >= beyond))
}

/// Certificates are read from the newest on, as far back as 30 days.
fn read_past_30_days(walk: &Walk<CertificateRow>, today: Day) -> bool {
    walk.rows.iter().any(|row| {
        row.issued()
            .is_some_and(|issued| today.days_until(issued) < -CERTIFICATE_DAYS)
    })
}

/// Sends the reads of `plan`: one batch, and a second one for further pages.
async fn gather(
    ctx: &Ctx,
    plan: &Plan,
    asks: &Asks<'_>,
    today: Day,
) -> Result<Gathered, StaffApiError> {
    let mut gathered = Gathered::default();
    let mut left = READS_OF_ITS_OWN;
    gathered
        .read(ctx, asks, &first_reads(plan), &mut left)
        .await?;
    // Further pages, once: as many as fit one more batch and the reads this call has left.
    let more = gathered.follow_ups(asks, today, left.min(MAX_BATCH));
    gathered.read(ctx, asks, &more, &mut left).await?;
    gathered.settle(asks, today);
    Ok(gathered)
}

/// The first page of every read `plan` makes. The small replies come first: when the results
/// of one batch do not fit one answer together, the staff API leaves out the ones that came
/// last, and those are asked for again on their own.
fn first_reads(plan: &Plan) -> Vec<(Source, u64)> {
    let mut first = Vec::new();
    let mut read = |wanted: bool, source: Source| {
        if wanted {
            first.push((source, 1));
        }
    };
    read(plan.reads_insights(), Source::Insights);
    read(plan.reads_ai_reviews(), Source::AiReviews);
    read(plan.reads_selected(), Source::Selected);
    read(plan.reads_offers(), Source::Offers);
    read(plan.reads_onboarding(), Source::Onboarding);
    read(plan.reads_roles(), Source::Roles);
    read(plan.reads_certificates(), Source::Certificates);
    read(plan.reads_interns(), Source::Interns);
    read(plan.reads_hand_ins(), Source::HandIns);
    for status in 0..OPEN_TASK_STATUSES.len() {
        read(plan.reads_tasks(), Source::Tasks(status));
    }
    read(plan.reads_waiting(), Source::Applied);
    read(plan.reads_waiting(), Source::UnderReview);
    read(plan.reads_shortlisted(), Source::Shortlisted);
    first
}

/// Reads and shapes one overview.
async fn build(
    ctx: &Ctx,
    who: &WhoAmI,
    plan: &Plan,
    batch: Option<&str>,
    schedule: Option<&'static str>,
) -> Result<Shaped, StaffApiError> {
    let asks = Asks {
        batch,
        schedule,
        every_intern: plan.reads_every_intern(),
        every_hand_in: plan.reads_every_hand_in(),
    };
    let gathered = gather(ctx, plan, &asks, who.today).await?;

    // The staff API's own clock, so that both sides mean the same "now" and the same "today".
    let now_text = who.now.as_deref().filter(|now| millis(now).is_some());
    let own_clock = jiff::Timestamp::now();
    let view = View {
        today: who.today,
        now: now_text
            .and_then(millis)
            .unwrap_or_else(|| own_clock.as_millisecond()),
        now_text,
        batch: batch.unwrap_or("all").to_owned(),
        every_batch: batch.is_none(),
        schedule,
        mentoring: who.mentoring,
        named: Named::none(),
        scrub: Scrub::masking_phones(),
    };
    let counted_at = now_text.map_or_else(|| own_clock.to_string(), str::to_owned);
    Ok(ctx
        .meter()
        .shaping(|| shaped(plan, &gathered, &view, counted_at)))
}

// ---------------------------------------------------------------------------------------------
// Shaping
// ---------------------------------------------------------------------------------------------

/// What every rule is worked out against.
#[derive(Clone)]
struct View<'a> {
    today: Day,
    /// The moment "now", in milliseconds.
    now: i64,
    now_text: Option<&'a str>,
    /// The batch every number is for: its name, or `all`.
    batch: String,
    /// Every batch is covered, so a person's own batch is worth saying.
    every_batch: bool,
    schedule: Option<&'static str>,
    mentoring: bool,
    /// How many names the short lists give.
    named: Named,
    scrub: Scrub,
}

impl View<'_> {
    /// The same view with another number of names.
    fn naming(&self, named: Named) -> Self {
        Self {
            named,
            ..self.clone()
        }
    }

    /// The first few of `all`, as many as this answer names; nothing when it names nobody.
    fn people(&self, all: impl Iterator<Item = PersonShown>) -> Option<Vec<PersonShown>> {
        (self.named.people > 0).then(|| all.take(self.named.people).collect())
    }

    fn text(&self, value: Option<&String>, max_chars: usize) -> Option<String> {
        common::text_field(value.cloned(), max_chars, self.scrub)
    }

    fn person(
        &self,
        application_id: Option<&String>,
        name: Option<&String>,
        email: Option<&String>,
    ) -> PersonShown {
        PersonShown {
            application_id: common::id_field(application_id.cloned(), self.scrub),
            name: self.text(name, NAME_CHARS),
            email: common::email_field(email.cloned(), self.scrub),
            ..PersonShown::default()
        }
    }

    /// The person of a row that has its application joined on.
    fn joined(&self, application_id: Option<&String>, person: Option<&Person>) -> PersonShown {
        self.person(
            application_id,
            person.and_then(|person| person.name.as_ref()),
            person.and_then(|person| person.email.as_ref()),
        )
    }

    fn role(&self, role: &RoleRow, closes: Option<&str>) -> RoleShown {
        RoleShown {
            role_id: common::id_field(role.id.clone(), self.scrub),
            role: self.text(role.name.as_ref(), NAME_CHARS),
            closes_at: closes.map(|closes| self.scrub.text_cut(closes, INSTANT_CHARS)),
            closes_at_india: closes.and_then(shape::in_india_time),
            window_phase: self.text(
                role.window
                    .as_ref()
                    .and_then(|window| window.phase.as_ref()),
                20,
            ),
        }
    }

    /// A part of `needs_attention` before its number is set.
    fn item(&self, counts: &'static str, listed_by: &'static str) -> ItemShown {
        ItemShown {
            batch: Some(self.batch.clone()),
            counts: Some(counts),
            listed_by: Some(listed_by),
            ..ItemShown::default()
        }
    }
}

/// Sets the number of a part: `count` when everything was read, and otherwise `at_least` with
/// the reason why it is not the whole. The severity is only said of something.
fn numbered(
    mut item: ItemShown,
    number: u64,
    not_whole: Option<String>,
    severity: &'static str,
) -> ItemShown {
    match not_whole {
        None => item.count = Some(number),
        Some(why) => {
            item.at_least = Some(number);
            item.complete = Some(false);
            item.note = Some(why);
        }
    }
    item.severity = (number > 0).then_some(severity);
    item
}

fn missing<T>(reason: impl Into<String>) -> Part<T> {
    Part::Missing {
        available: false,
        reason: reason.into(),
    }
}

/// A part from one read: refused for this role, read, or failed. A reply that lacks what the
/// part is made of is a failure as well, never "none".
fn part<'a, T, S>(
    refusal: Option<&String>,
    read: &'a Read<T>,
    shape: impl FnOnce(&'a T) -> Option<S>,
) -> Part<S> {
    if let Some(reason) = refusal {
        return missing(reason.clone());
    }
    match read {
        Some(Ok(found)) => Part::told(shape(found)),
        Some(Err(failure)) => Part::failed(failure),
        None => Part::failed(&UNREADABLE),
    }
}

/// The same part seen another way: what was found is shaped again, what is missing stays so.
fn seen<T, S>(found: &Part<T>, shape: impl FnOnce(&T) -> S) -> Part<S> {
    match found {
        Part::Told(found) => Part::Told(shape(found)),
        Part::Missing { available, reason } => Part::Missing {
            available: *available,
            reason: reason.clone(),
        },
    }
}

fn told<T>(found: &Part<T>) -> Option<&T> {
    match found {
        Part::Told(found) => Some(found),
        Part::Missing { .. } => None,
    }
}

/// A moment as milliseconds, read from an ISO timestamp with a zone.
fn millis(instant: &str) -> Option<i64> {
    instant
        .trim()
        .parse::<jiff::Timestamp>()
        .ok()
        .map(jiff::Timestamp::as_millisecond)
}

/// The day a text names: a calendar day as it stands, or the India day of a moment. This is how
/// the dashboard reads the dates of interns, tasks and certificates.
fn day_of(text: &str) -> Option<Day> {
    let text = text.trim();
    Day::parse(text).or_else(|| Day::of_instant(text))
}

fn count(rows: usize) -> u64 {
    u64::try_from(rows).unwrap_or(u64::MAX)
}

/// `Math.round` as JavaScript does it: to the nearest whole number, a half towards plus
/// infinity. The dashboard's percentages are rounded this way.
fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// `share` out of `whole` as a whole percentage; nothing when there is no whole.
fn percent(share: u64, whole: u64) -> Option<i64> {
    (whole > 0).then(|| js_round((share as f64 / whole as f64) * 100.0) as i64)
}

/// The change from `previous` to `current` as a whole percentage, as the dashboard's
/// `monthOverMonth` works it out; nothing when there was nothing before.
fn change_percent(current: u64, previous: u64) -> Option<i64> {
    (previous > 0)
        .then(|| js_round(((current as f64 - previous as f64) / previous as f64) * 100.0) as i64)
}

fn shaped(plan: &Plan, gathered: &Gathered, view: &View<'_>, counted_at: String) -> Shaped {
    // What more than one section is made of is worked out once.
    let interns = part(plan.finishing.as_ref(), &gathered.interns, |interns| {
        Some(intern_facts(interns, plan.reads_every_intern(), view))
    });
    let interviews = part(plan.interviews.as_ref(), &gathered.shortlisted, |walk| {
        Some(interview_facts(walk, view))
    });
    let offers = part(plan.offers.as_ref(), &gathered.offers, |walk| {
        Some(offer_facts(walk, view))
    });
    let roles = part(plan.roles.as_ref(), &gathered.roles, |list| {
        role_facts(list, view)
    });
    let whose = whose_work(plan, &gathered.interns, view);
    let work = work_facts(plan.work.as_ref(), &gathered.tasks, &whose, view);

    let facts = Facts {
        interns: &interns,
        interviews: &interviews,
        offers: &offers,
        roles: &roles,
        work: &work,
        whose: &whose,
    };
    // With the usual number of names when that fits; otherwise with fewer, and that is said.
    let with = |named: Named| sections_shown(plan, gathered, &facts, &view.naming(named));
    let fits = |sections: &Sections| {
        serde_json::to_value(sections)
            .is_ok_and(|written| shape::compact_len(&written) <= SECTIONS_TARGET)
    };
    let (named, sections) = NAMED
        .into_iter()
        .map(|named| (named, with(named)))
        .find(|(_, sections)| fits(sections))
        .unwrap_or_else(|| (Named::none(), with(Named::none())));
    let shortened = named.said();

    let found = sections
        .cards
        .as_ref()
        .is_some_and(CardsShown::found_something)
        || sections
            .pipeline
            .as_ref()
            .and_then(told)
            .is_some_and(|pipeline| pipeline.total.is_some_and(|total| total > 0))
        || sections.needs_attention.as_ref().is_some_and(|attention| {
            attention
                .most_urgent_first
                .iter()
                .any(|part| *part != ROLES_CLOSING.name)
        })
        || sections
            .coming_up
            .as_ref()
            .is_some_and(|coming_up| coming_up.days.iter().any(DayShown::of_the_batch));
    let failed = gathered.failed_somewhere();
    Shaped {
        counted_at,
        today: view.today,
        sections,
        shortened,
        nothing_found: !found && !failed && gathered.read_of_the_batch(),
        keep: !failed,
    }
}

/// The sections that were asked for, with as many names as `view` says.
fn sections_shown(
    plan: &Plan,
    gathered: &Gathered,
    facts: &Facts<'_, '_>,
    view: &View<'_>,
) -> Sections {
    Sections {
        cards: plan.cards.then(|| CardsShown {
            applications: part(plan.applications.as_ref(), &gathered.insights, |insights| {
                applications_card(insights, view)
            }),
            active_interns: part(plan.active_interns.as_ref(), &gathered.interns, |interns| {
                interns_card(interns, plan.reads_every_intern(), view)
            }),
            certificates: part(
                plan.certificates.as_ref(),
                &gathered.certificates,
                |certificates| certificates_card(certificates, view),
            ),
        }),
        needs_attention: plan
            .attention
            .then(|| attention_shown(plan, gathered, facts, view)),
        coming_up: plan.coming_up.then(|| {
            coming_up_shown(
                facts.interns,
                facts.interviews,
                facts.offers,
                facts.roles,
                facts.work,
                view,
            )
        }),
        pipeline: plan.pipeline.then(|| {
            part(None, &gathered.insights, |insights| {
                pipeline_shown(insights, view)
            })
        }),
    }
}

impl CardsShown {
    fn found_something(&self) -> bool {
        let some = |number: Option<u64>| number.is_some_and(|number| number > 0);
        told(&self.applications).is_some_and(|card| some(card.total))
            || told(&self.active_interns).is_some_and(|card| some(card.in_total))
            || told(&self.certificates).is_some_and(|card| some(card.count))
    }
}

// ---- Cards and pipeline ----------------------------------------------------------------------

fn applications_card(insights: &Insights, view: &View<'_>) -> Option<ApplicationsCard> {
    let total = insights.total_applications?;
    let statuses = insights.status_counts.as_ref()?;
    let of = |status: &str| statuses.get(status).copied().unwrap_or(0);
    let to_review = of("Applied").saturating_add(of("Under Review"));
    let (selected, joined) = (of("Selected"), of("Joined"));
    // The last month of the list is the running one. A list without months says nothing about
    // them, which is not the same as "none this month".
    let months = insights.months.as_deref().unwrap_or_default();
    let month = |back: usize| {
        months
            .len()
            .checked_sub(back)
            .and_then(|index| months.get(index))
            .and_then(|month| month.applications)
    };
    let (this_month, last_month) = (month(1), month(2));
    Some(ApplicationsCard {
        batch: Some(view.batch.clone()),
        counts: Some(APPLICATIONS_COUNTS),
        total: Some(total),
        this_month,
        last_month,
        change_vs_last_month_percent: this_month
            .zip(last_month)
            .and_then(|(current, previous)| change_percent(current, previous)),
        to_review: Some(to_review),
        to_review_percent_of_total: percent(to_review, total),
        shortlisted: Some(of("Shortlisted")),
        selected: Some(selected),
        joined: Some(joined),
        note: mentor_note(view),
        selection_rate_percent: percent(selected.saturating_add(joined), total),
    })
}

fn pipeline_shown(insights: &Insights, view: &View<'_>) -> Option<PipelineShown> {
    let statuses = insights.status_counts.as_ref()?;
    let told_total = insights.total_applications?;
    let total = if told_total > 0 {
        told_total
    } else {
        statuses
            .values()
            .fold(0_u64, |sum, count| sum.saturating_add(*count))
    };
    let stage = |status: &'static str| {
        let count = statuses.get(status).copied().unwrap_or(0);
        StageShown {
            status,
            count,
            // One decimal, as the dashboard shows a share.
            percent_of_total: if total > 0 {
                js_round((count as f64 / total as f64) * 1000.0) / 10.0
            } else {
                0.0
            },
        }
    };
    let stages: Vec<StageShown> = PIPELINE_STATUSES.into_iter().map(stage).collect();
    let open = stages
        .iter()
        .fold(0_u64, |sum, stage| sum.saturating_add(stage.count));
    let by_role = insights.by_program.as_ref().map(|roles| {
        let mut roles: Vec<RoleCount> = roles
            .iter()
            .filter(|(role_id, _)| !role_id.trim().is_empty())
            .map(|(role_id, count)| RoleCount {
                role_id: view.scrub.id(role_id.trim()),
                count: *count,
            })
            .collect();
        roles.sort_by(|a, b| {
            b.count
                .cmp(&a.count)
                .then_with(|| a.role_id.cmp(&b.role_id))
        });
        roles.truncate(common::NAMES_COUNTED);
        roles
    });
    let months = insights.months.as_ref().map(|months| {
        months
            .iter()
            .skip(months.len().saturating_sub(MONTHS_SHOWN))
            .filter_map(|month| {
                Some(MonthShown {
                    month: view.text(month.month.as_ref(), 10)?,
                    applications: month.applications?,
                })
            })
            .collect()
    });
    // The staff API sends the skills with the most named first; a stable sort keeps its order
    // among equals, as the dashboard's does.
    let top_skills = insights.skills.as_ref().map(|skills| {
        let mut skills: Vec<(&String, u64)> = skills
            .iter()
            .filter_map(|skill| Some((skill.name.as_ref()?, skill.count?)))
            .filter(|(name, _)| !name.trim().is_empty())
            .collect();
        skills.sort_by(|a, b| b.1.cmp(&a.1));
        skills
            .into_iter()
            .take(SKILLS_SHOWN)
            .map(|(name, count)| common::NamedCount {
                name: view.scrub.text_cut(name.trim(), 40),
                count,
            })
            .collect()
    });
    Some(PipelineShown {
        batch: Some(view.batch.clone()),
        counts: Some(PIPELINE_COUNTS),
        total: Some(total),
        open: Some(open),
        stages: Some(stages),
        closed: Some(CLOSED_STATUSES.into_iter().map(stage).collect()),
        by_role,
        months,
        top_skills,
        note: mentor_note(view),
    })
}

/// What the interns that were read say, for the card, the to-do list and the agenda.
struct InternFacts<'a> {
    /// Active interns whose last day is today or within seven days, the soonest first.
    finishing: Vec<(Day, &'a InternRow)>,
    /// Active interns by their first and their last day.
    starts: Vec<(Day, &'a InternRow)>,
    ends: Vec<(Day, &'a InternRow)>,
    /// Why this is not every Active intern, when it is not.
    not_whole: Option<String>,
}

fn intern_facts<'a>(
    interns: &'a Counted<InternRow>,
    of_every_status: bool,
    view: &View<'_>,
) -> InternFacts<'a> {
    let walk = &interns.walk;
    // The rows come by status from A to Z. Once a status behind "Active" has been read, every
    // Active intern has been, however many more rows follow.
    let past_the_active = of_every_status
        && walk
            .rows
            .last()
            .is_some_and(|row| row.status.as_deref().is_some_and(|status| status > ACTIVE));
    let active = || {
        walk.rows
            .iter()
            .filter(|row| row.status.as_deref() == Some(ACTIVE))
    };
    let on = |day: fn(&InternRow) -> Option<&String>| {
        let mut dated: Vec<(Day, &InternRow)> = active()
            .filter_map(|row| Some((day_of(day(row)?)?, row)))
            .collect();
        dated.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| name_of(a.1).cmp(&name_of(b.1))));
        dated
    };
    let ends = on(|row| row.end_on.as_ref());
    InternFacts {
        finishing: ends
            .iter()
            .filter(|(day, _)| (0..=FINISHING_DAYS).contains(&view.today.days_until(*day)))
            .copied()
            .collect(),
        starts: on(|row| row.start_on.as_ref()),
        ends,
        not_whole: (!past_the_active)
            .then(|| walk.cut_short("interns"))
            .flatten(),
    }
}

fn name_of(row: &InternRow) -> Option<&String> {
    row.application
        .as_ref()
        .and_then(|person| person.name.as_ref())
}

fn interns_card(
    interns: &Counted<InternRow>,
    of_every_status: bool,
    view: &View<'_>,
) -> Option<InternsCard> {
    // The counts come from the staff API whole, whatever page was read.
    let statuses = interns.statuses.as_ref()?;
    let facts = intern_facts(interns, of_every_status, view);
    let whole = facts.not_whole.is_none();
    Some(InternsCard {
        batch: Some(view.batch.clone()),
        counts: Some(ACTIVE_INTERNS_COUNTS),
        count: Some(statuses.get(ACTIVE).copied().unwrap_or(0)),
        in_total: Some(
            statuses
                .values()
                .fold(0_u64, |sum, count| sum.saturating_add(*count)),
        ),
        finishing_in_7_days: whole.then(|| count(facts.finishing.len())),
        complete: (!whole).then_some(false),
        note: sentences([
            facts.not_whole.map(|why| {
                format!("{why} So finishing_in_7_days is left out; count and in_total are whole.")
            }),
            mentor_note(view),
        ]),
    })
}

fn certificates_card(
    certificates: &Counted<CertificateRow>,
    view: &View<'_>,
) -> Option<CertificatesCard> {
    // Not the sum of the counts by status: a certificate without a status is in none of them.
    let revoked = certificates
        .statuses
        .as_ref()?
        .get(REVOKED)
        .copied()
        .unwrap_or(0);
    let walk = &certificates.walk;
    let recent = walk
        .rows
        .iter()
        .filter(|row| row.status.as_deref() != Some(REVOKED))
        .filter(|row| {
            row.issued()
                .is_some_and(|issued| view.today.days_until(issued) >= -CERTIFICATE_DAYS)
        })
        .count();
    let not_whole = walk.cut_short("certificates");
    let cut = not_whole
        .map(|why| format!("{why} So issued_in_last_30_days is left out; count is whole."));
    let mentor = view.mentoring.then(|| MENTOR_CERTIFICATES.to_owned());
    Some(CertificatesCard {
        batch: Some(view.batch.clone()),
        counts: Some(CERTIFICATES_COUNTS),
        count: Some(walk.total.saturating_sub(revoked)),
        issued_in_last_30_days: cut.is_none().then(|| count(recent)),
        complete: cut.is_some().then_some(false),
        note: sentences([cut, mentor]),
    })
}

/// What a mentor's key covers, said on every part whose reads the portal narrows to them.
fn mentor_note(view: &View<'_>) -> Option<String> {
    view.mentoring.then(|| MENTOR_OWN_INTERNS.to_owned())
}

/// The same for a part the portal does not narrow.
fn everyone_note(view: &View<'_>) -> Option<String> {
    view.mentoring.then(|| MENTOR_EVERYONE.to_owned())
}

/// Adds what the key covers to what a part says already.
fn covering(mut item: ItemShown, covers: Option<String>) -> ItemShown {
    item.note = sentences([item.note.take(), covers]);
    item
}

/// Several notes as one text; nothing when there is none.
fn sentences<const N: usize>(notes: [Option<String>; N]) -> Option<String> {
    let said: Vec<String> = notes.into_iter().flatten().collect();
    (!said.is_empty()).then(|| said.join(" "))
}

// ---- Facts that the to-do list and the agenda share --------------------------------------------

/// One interview that is still ahead, or not more than an hour past.
struct Meeting<'a> {
    at: i64,
    day: Day,
    /// The time as the portal wrote it.
    time: String,
    row: &'a ShortlistedRow,
}

struct InterviewFacts<'a> {
    /// The soonest first.
    meetings: Vec<Meeting<'a>>,
    /// Applications whose newest interview entry names no time this server can read.
    unreadable: u64,
    not_whole: Option<String>,
}

fn interview_facts<'a>(walk: &'a Walk<ShortlistedRow>, view: &View<'_>) -> InterviewFacts<'a> {
    let mut meetings = Vec::new();
    let mut unreadable = 0_u64;
    for row in &walk.rows {
        // A row without its timeline says nothing about an interview, which is not "none".
        let Some(history) = row.history.as_deref() else {
            unreadable = unreadable.saturating_add(1);
            continue;
        };
        let Some(interview) = shown_interview(history, view.now_text, view.scrub) else {
            continue;
        };
        if interview.state == Some(CANCELLED) {
            continue;
        }
        let read = interview
            .scheduled_for
            .and_then(|time| Some((millis(&time)?, Day::of_instant(&time)?, time)));
        match read {
            Some((at, day, time)) if at >= view.now.saturating_sub(HOUR_MS) => {
                meetings.push(Meeting { at, day, time, row });
            }
            Some(_) => {}
            None => unreadable = unreadable.saturating_add(1),
        }
    }
    meetings.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.row.name.cmp(&b.row.name)));
    InterviewFacts {
        meetings,
        unreadable,
        not_whole: walk.cut_short("shortlisted applications"),
    }
}

/// An unanswered offer whose deadline is still ahead.
struct Deadline<'a> {
    at: i64,
    day: Day,
    row: &'a OfferRow,
}

struct OfferFacts<'a> {
    /// The soonest first.
    deadlines: Vec<Deadline<'a>>,
    not_whole: Option<String>,
}

fn offer_facts<'a>(walk: &'a Walk<OfferRow>, view: &View<'_>) -> OfferFacts<'a> {
    let mut deadlines: Vec<Deadline<'a>> = walk
        .rows
        .iter()
        .filter_map(|row| {
            // An offer without a deadline never expires.
            let expires = row.expires_on.as_deref()?;
            Some(Deadline {
                at: millis(expires)?,
                day: Day::of_instant(expires)?,
                row,
            })
        })
        .filter(|deadline| deadline.at >= view.now)
        .collect();
    deadlines.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.row.name.cmp(&b.row.name)));
    OfferFacts {
        deadlines,
        not_whole: walk.cut_short("unanswered offers"),
    }
}

/// A published role whose application window has a closing time.
struct Closing<'a> {
    at: i64,
    day: Day,
    time: &'a str,
    /// The window is open and closes within three days.
    soon: bool,
    row: &'a RoleRow,
}

/// The published roles with a closing time, the soonest first. `None`: the reply has no list.
fn role_facts<'a>(list: &'a RoleList, view: &View<'_>) -> Option<Vec<Closing<'a>>> {
    let mut closing: Vec<Closing<'a>> = list
        .items
        .as_ref()?
        .iter()
        .filter(|row| row.status.as_deref() == Some(PUBLISHED))
        .filter_map(|row| {
            let time = row.window.as_ref()?.closes_at.as_deref()?;
            Some(Closing {
                at: millis(time)?,
                day: Day::of_instant(time)?,
                time,
                soon: closes_soon(row, view.now),
                row,
            })
        })
        .collect();
    closing.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.row.name.cmp(&b.row.name)));
    Some(closing)
}

/// The dashboard's `windowStatus`, as far as it says "closes soon": the role is switched on,
/// its window is open now, and it closes within three days.
fn closes_soon(role: &RoleRow, now: i64) -> bool {
    let window = role.window.as_ref();
    let phase = window.and_then(|window| window.phase.as_deref());
    let moment = |time: Option<&String>| time.and_then(|time| millis(time));
    let opens = moment(window.and_then(|window| window.opens_at.as_ref()));
    let closes = moment(window.and_then(|window| window.closes_at.as_ref()));
    if role.enabled == Some(false) || phase == Some("off") {
        return false;
    }
    if phase == Some("upcoming") || opens.is_some_and(|opens| opens > now) {
        return false;
    }
    if phase == Some("closed") || closes.is_some_and(|closes| closes <= now) {
        return false;
    }
    closes.is_some_and(|closes| closes.saturating_sub(now) <= WINDOW_SOON_MS)
}

/// Whose work counts.
enum Whose<'a> {
    Everyone,
    /// People of one schedule, which a row of work says itself.
    Schedule(&'static str),
    /// The interns of one batch.
    Interns {
        ids: BTreeSet<&'a str>,
        /// Why these are not all of the batch's interns, when they are not.
        not_whole: Option<String>,
    },
    /// The interns of the batch could not be read.
    Unknown(StaffApiError),
}

fn whose_work<'a>(
    plan: &Plan,
    interns: &'a Read<Counted<InternRow>>,
    view: &View<'_>,
) -> Whose<'a> {
    if !plan.one_batch {
        return view.schedule.map_or(Whose::Everyone, Whose::Schedule);
    }
    match interns {
        Some(Ok(interns)) => Whose::Interns {
            ids: interns
                .walk
                .rows
                .iter()
                .filter_map(|row| row.application_id.as_deref())
                .collect(),
            not_whole: interns.walk.cut_short("interns of the batch"),
        },
        Some(Err(failure)) => Whose::Unknown(failure.clone()),
        None => Whose::Unknown(UNREADABLE.clone()),
    }
}

impl Whose<'_> {
    fn counts(&self, application_id: Option<&String>, person: Option<&Person>) -> bool {
        match self {
            Self::Everyone => true,
            Self::Schedule(wanted) => person
                .and_then(|person| person.schedule.as_deref())
                .is_some_and(|schedule| schedule == *wanted),
            Self::Interns { ids, .. } => application_id.is_some_and(|id| ids.contains(id.as_str())),
            Self::Unknown(_) => false,
        }
    }

    fn not_whole(&self) -> Option<&String> {
        match self {
            Self::Interns { not_whole, .. } => not_whole.as_ref(),
            _ => None,
        }
    }
}

/// How far the open work was read, by due day.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Covered {
    /// As far as the end of the coming week.
    Week,
    /// Every day before this one.
    Before(Day),
    Nothing,
}

impl Covered {
    /// Whether all the work due on `day` was read.
    fn day(self, day: Day) -> bool {
        match self {
            Self::Week => true,
            Self::Before(end) => day < end,
            Self::Nothing => false,
        }
    }

    /// Whether all the work due before `day` was read.
    fn all_before(self, day: Day) -> bool {
        match self {
            Self::Week => true,
            Self::Before(end) => day <= end,
            Self::Nothing => false,
        }
    }

    /// The lesser of the two.
    fn and(self, other: Self) -> Self {
        match (self, other) {
            (Self::Nothing, _) | (_, Self::Nothing) => Self::Nothing,
            (Self::Week, other) | (other, Self::Week) => other,
            (Self::Before(a), Self::Before(b)) => Self::Before(a.min(b)),
        }
    }
}

struct OpenTask<'a> {
    due: Day,
    whole_project: bool,
    row: &'a TaskRow,
}

struct WorkFacts<'a> {
    /// Past its due day, the longest overdue first.
    overdue: Vec<OpenTask<'a>>,
    /// Due today or in the six days after: tasks and whole projects per day. Only days of
    /// which all the work was read.
    due: BTreeMap<Day, (u64, u64)>,
    /// How far the open work was read.
    covered: Covered,
    /// Why the open work was not read as far as the end of the week, when it was not.
    cut_short: Option<String>,
    /// Why it is not known for everyone whether their work counts, when it is not. Every
    /// number is then a least number.
    whose_not_whole: Option<String>,
}

impl WorkFacts<'_> {
    /// Why the overdue work is not all of it, when it is not.
    fn overdue_not_whole(&self, today: Day) -> Option<String> {
        self.whose_not_whole.clone().or_else(|| {
            (!self.covered.all_before(today))
                .then(|| self.cut_short.clone())
                .flatten()
        })
    }

    /// Why the work due in the coming days is not all of it, when it is not.
    fn due_not_whole(&self) -> Option<String> {
        if let Some(why) = &self.whose_not_whole {
            return Some(format!("{why} Work due is left out."));
        }
        let why = self.cut_short.as_ref()?;
        match self.covered {
            Covered::Week => None,
            Covered::Before(day) => Some(format!("{why} Work due from {day} on is left out.")),
            Covered::Nothing => Some(format!("{why} Work due is left out.")),
        }
    }
}

fn work_facts<'a>(
    refusal: Option<&String>,
    tasks: &'a [Read<Walk<TaskRow>>; 3],
    whose: &Whose<'_>,
    view: &View<'_>,
) -> Part<WorkFacts<'a>> {
    if let Some(reason) = refusal {
        return missing(reason.clone());
    }
    if let Whose::Unknown(failure) = whose {
        return Part::failed(failure);
    }
    let mut walks = Vec::new();
    for walk in tasks {
        match walk {
            Some(Ok(walk)) => walks.push(walk),
            Some(Err(failure)) => return Part::failed(failure),
            None => return Part::failed(&UNREADABLE),
        }
    }

    let mut overdue = Vec::new();
    let mut due: BTreeMap<Day, (u64, u64)> = BTreeMap::new();
    let mut covered = Covered::Week;
    let mut cut_short = None;
    for walk in walks {
        if !walk.whole() {
            // The rows come by due day, so everything before the last day read is there.
            let last = walk.rows.iter().filter_map(TaskRow::due).max();
            covered = covered.and(last.map_or(Covered::Nothing, Covered::Before));
            cut_short = cut_short.or_else(|| walk.cut_short("open tasks of one status"));
        }
        for row in &walk.rows {
            // Work without a due day is neither late nor due.
            let Some(day) = row.due() else { continue };
            if !whose.counts(row.application_id.as_ref(), row.application.as_ref()) {
                continue;
            }
            let whole_project = row.kind.as_deref() == Some(WHOLE_PROJECT);
            let ahead = view.today.days_until(day);
            if ahead < 0 {
                overdue.push(OpenTask {
                    due: day,
                    whole_project,
                    row,
                });
            } else if ahead < AGENDA_DAYS {
                let (tasks, projects) = due.entry(day).or_default();
                if whole_project {
                    *projects = projects.saturating_add(1);
                } else {
                    *tasks = tasks.saturating_add(1);
                }
            }
        }
    }
    overdue.sort_by(|a, b| {
        a.due
            .cmp(&b.due)
            .then_with(|| a.row.title.cmp(&b.row.title))
    });
    // Only whole days are told.
    let whose_not_whole = whose.not_whole().cloned();
    due.retain(|day, _| whose_not_whole.is_none() && covered.day(*day));
    Part::Told(WorkFacts {
        overdue,
        due,
        covered,
        cut_short,
        whose_not_whole,
    })
}

// ---- Needs attention ----------------------------------------------------------------------------

/// What is worked out once for the to-do list and the agenda.
struct Facts<'a, 'b> {
    interns: &'b Part<InternFacts<'a>>,
    interviews: &'b Part<InterviewFacts<'a>>,
    offers: &'b Part<OfferFacts<'a>>,
    roles: &'b Part<Vec<Closing<'a>>>,
    work: &'b Part<WorkFacts<'a>>,
    whose: &'b Whose<'a>,
}

fn attention_shown(
    plan: &Plan,
    gathered: &Gathered,
    facts: &Facts<'_, '_>,
    view: &View<'_>,
) -> AttentionShown {
    let applications_to_review = match &plan.to_review {
        Some(reason) => missing(reason.clone()),
        None => to_review(&gathered.applied, &gathered.under_review, view),
    };
    let ai_reviews_in_progress = part(plan.ai_reviews.as_ref(), &gathered.ai_reviews, |list| {
        Some(numbered(
            view.item(AI_REVIEWS_COUNTS, LIST_AI_REVIEWS),
            list.total?,
            None,
            INFO,
        ))
    });
    let selected_without_offer = part(plan.selected.as_ref(), &gathered.selected, |list| {
        selected(list, view)
    });
    let onboarding_to_approve = part(plan.onboarding.as_ref(), &gathered.onboarding, |queue| {
        onboarding(queue, view)
    });
    let hand_ins_to_review = match (&plan.hand_ins, facts.whose) {
        (Some(reason), _) => missing(reason.clone()),
        (None, Whose::Unknown(failure)) => Part::failed(failure),
        (None, whose) => part(None, &gathered.hand_ins, |walk| {
            Some(hand_ins(walk, whose, view))
        }),
    };
    let mut shown = AttentionShown {
        most_urgent_first: Vec::new(),
        applications_to_review,
        ai_reviews_in_progress,
        interviews_today: seen(facts.interviews, |found| interviews_today(found, view)),
        selected_without_offer,
        offers_expiring: seen(facts.offers, |found| offers_expiring(found, view)),
        onboarding_to_approve,
        hand_ins_to_review,
        overdue_work: seen(facts.work, |found| overdue_work(found, view)),
        interns_finishing: seen(facts.interns, |found| interns_finishing(found, view)),
        roles_closing: seen(facts.roles, |found| roles_closing(found, view)),
    };
    shown.most_urgent_first = shown.ranked();
    shown
}

impl AttentionShown {
    /// The parts that found something: critical before warning before info, the larger number
    /// first, and otherwise in the dashboard's own order.
    fn ranked(&self) -> Vec<&'static str> {
        let parts = [
            (APPLICATIONS_TO_REVIEW.name, &self.applications_to_review),
            (AI_REVIEWS_IN_PROGRESS.name, &self.ai_reviews_in_progress),
            (INTERVIEWS_TODAY.name, &self.interviews_today),
            (SELECTED_WITHOUT_OFFER.name, &self.selected_without_offer),
            (OFFERS_EXPIRING.name, &self.offers_expiring),
            (ONBOARDING_TO_APPROVE.name, &self.onboarding_to_approve),
            (HAND_INS_TO_REVIEW.name, &self.hand_ins_to_review),
            (OVERDUE_WORK.name, &self.overdue_work),
            (INTERNS_FINISHING.name, &self.interns_finishing),
            (ROLES_CLOSING.name, &self.roles_closing),
        ];
        let mut found: Vec<(u8, u64, &'static str)> = parts
            .into_iter()
            .filter_map(|(name, part)| {
                let item = told(part)?;
                let number = item.count.or(item.at_least).filter(|number| *number > 0)?;
                let rank = match item.severity? {
                    CRITICAL => 0,
                    WARNING => 1,
                    _ => 2,
                };
                Some((rank, number, name))
            })
            .collect();
        // A stable sort: equals stay in the order above.
        found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(&a.1)));
        found.into_iter().map(|(_, _, name)| name).collect()
    }
}

/// Applications waiting for review: how many, how long the oldest has waited, and the five
/// that have waited longest. Both statuses have to be read: half a count is no count.
fn to_review(
    applied: &Read<WaitingList>,
    under_review: &Read<WaitingList>,
    view: &View<'_>,
) -> Part<ItemShown> {
    let mut lists = Vec::new();
    for list in [applied, under_review] {
        match list {
            Some(Ok(list)) => lists.push(list),
            Some(Err(failure)) => return Part::failed(failure),
            None => return Part::failed(&UNREADABLE),
        }
    }
    let mut total = 0_u64;
    let mut waiting: Vec<(String, &WaitingRow)> = Vec::new();
    // Whether a page ends inside the earliest day there is, so that an earlier arrival of
    // that day may be on the next one.
    let mut day_cut: Vec<&str> = Vec::new();
    for list in lists {
        let (Some(rows), Some(of_status)) = (list.items.as_ref(), list.total) else {
            return Part::failed(&UNREADABLE);
        };
        total = total.saturating_add(of_status);
        waiting.extend(rows.iter().filter_map(|row| Some((row.received()?, row))));
        if count(rows.len()) < of_status
            && let Some(last) = rows.last().and_then(|row| row.applied_on.as_deref())
        {
            day_cut.push(last);
        }
    }
    // As the dashboard does it: the earliest arrival is the first of the texts in order.
    waiting.sort_by(|a, b| a.0.cmp(&b.0));

    let mut item = view.item(TO_REVIEW_COUNTS, LIST_TO_REVIEW);
    let mut severity = INFO;
    if let Some((received, row)) = waiting.first()
        && let Some(at) = millis(received)
    {
        let waited = |since: i64| view.now.saturating_sub(since).div_euclid(DAY_MS).max(0);
        let days = waited(at);
        // The arrival times of a day are only known for the rows that were read. When the
        // earliest day did not fit the page, the wait is exact all the same if the start of
        // that day gives the same number of days.
        let earliest_day = row.applied_on.as_deref();
        let exact = !day_cut.iter().any(|last| Some(*last) == earliest_day)
            || earliest_day
                .and_then(|day| millis(&format!("{day}T00:00:00+05:30")))
                .is_some_and(|start| waited(start) == days);
        if exact {
            item.oldest_waiting_days = Some(days);
        } else {
            item.oldest_waiting_days_at_least = Some(days);
        }
        item.oldest_received_at = Some(view.scrub.text_cut(received, INSTANT_CHARS));
        if days >= WAITED_LONG_DAYS {
            severity = WARNING;
        }
    }
    item.people = view.people(waiting.iter().map(|(received, row)| PersonShown {
        status: view.text(row.status.as_ref(), 40),
        applied_on: view.text(row.applied_on.as_ref(), 30),
        received_at: Some(view.scrub.text_cut(received, INSTANT_CHARS)),
        ..view.person(row.id.as_ref(), row.name.as_ref(), row.email.as_ref())
    }));
    Part::Told(covering(
        numbered(item, total, None, severity),
        everyone_note(view),
    ))
}

fn selected(list: &WaitingList, view: &View<'_>) -> Option<ItemShown> {
    let mut item = view.item(SELECTED_COUNTS, LIST_SELECTED);
    item.people = view.people(list.items.as_ref()?.iter().map(|row| PersonShown {
        applied_on: view.text(row.applied_on.as_ref(), 30),
        ..view.person(row.id.as_ref(), row.name.as_ref(), row.email.as_ref())
    }));
    Some(numbered(item, list.total?, None, WARNING))
}

fn interviews_today(found: &InterviewFacts<'_>, view: &View<'_>) -> ItemShown {
    let today: Vec<&Meeting<'_>> = found
        .meetings
        .iter()
        .filter(|meeting| meeting.day == view.today)
        .collect();
    let person = |meeting: &Meeting<'_>| PersonShown {
        at: Some(view.scrub.text_cut(&meeting.time, INSTANT_CHARS)),
        at_india: shape::in_india_time(&meeting.time),
        ..view.person(
            meeting.row.id.as_ref(),
            meeting.row.name.as_ref(),
            meeting.row.email.as_ref(),
        )
    };
    let mut item = view.item(INTERVIEWS_COUNTS, LIST_INTERVIEWS);
    item.source = Some(INTERVIEW_SOURCE);
    item.people = view.people(today.iter().map(|meeting| person(meeting)));
    item.unreadable_times = Some(found.unreadable).filter(|unreadable| *unreadable > 0);
    let mut item = numbered(item, count(today.len()), found.not_whole.clone(), WARNING);
    item.note = sentences([
        item.note.take(),
        view.mentoring.then(|| MENTOR_INTERVIEWS.to_owned()),
    ]);
    item
}

fn offers_expiring(found: &OfferFacts<'_>, view: &View<'_>) -> ItemShown {
    let soon: Vec<&Deadline<'_>> = found
        .deadlines
        .iter()
        .filter(|deadline| deadline.at > view.now)
        .filter(|deadline| deadline.at.saturating_sub(view.now) <= OFFER_SOON_MS)
        .collect();
    let urgent = soon
        .first()
        .is_some_and(|first| first.at.saturating_sub(view.now) <= OFFER_URGENT_MS);
    let mut item = view.item(OFFERS_COUNTS, LIST_OFFERS);
    item.first_expires_at = soon
        .first()
        .and_then(|first| view.text(first.row.expires_on.as_ref(), INSTANT_CHARS));
    item.people = view.people(soon.iter().map(|deadline| PersonShown {
        expires_at: view.text(deadline.row.expires_on.as_ref(), INSTANT_CHARS),
        ..view.person(
            deadline.row.application_id.as_ref(),
            deadline.row.name.as_ref(),
            deadline.row.email.as_ref(),
        )
    }));
    numbered(
        item,
        count(soon.len()),
        found.not_whole.clone(),
        if urgent { CRITICAL } else { WARNING },
    )
}

fn onboarding(queue: &OnboardingQueue, view: &View<'_>) -> Option<ItemShown> {
    let waiting = queue.count?;
    let rows = queue.items.as_ref()?;
    let mut item = view.item(ONBOARDING_COUNTS, LIST_ONBOARDING);
    item.ready_to_approve = Some(queue.ready?);
    // The queue comes by name. Who has waited longest is only known when all of it was read.
    if count(rows.len()) >= waiting {
        let mut rows: Vec<&OnboardingRow> = rows.iter().collect();
        // Those who handed their form in first come first; those without a date last.
        rows.sort_by(|a, b| {
            let key = |row: &&OnboardingRow| (row.submitted_on.is_none(), row.submitted_on.clone());
            key(a).cmp(&key(b)).then_with(|| a.name.cmp(&b.name))
        });
        item.people = view.people(rows.into_iter().map(|row| PersonShown {
            submitted_at: view.text(row.submitted_on.as_ref(), INSTANT_CHARS),
            ready: row.ready,
            ..view.person(
                row.application_id.as_ref(),
                row.name.as_ref(),
                row.email.as_ref(),
            )
        }));
    } else {
        item.note = Some(format!(
            "Nobody is named: the queue holds {waiting} people and comes by name, so who has \
             waited longest is not known from its first {}.",
            rows.len()
        ));
    }
    Some(numbered(item, waiting, None, WARNING))
}

fn hand_ins(walk: &Walk<HandInRow>, whose: &Whose<'_>, view: &View<'_>) -> ItemShown {
    let theirs: Vec<&HandInRow> = walk
        .rows
        .iter()
        .filter(|row| whose.counts(row.application_id.as_ref(), row.application.as_ref()))
        .collect();
    // Counted here when it matters whose they are; otherwise the staff API's own total.
    let (number, not_whole) = match whose {
        Whose::Everyone => (walk.total, None),
        _ => (
            count(theirs.len()),
            sentences([
                whose.not_whole().cloned(),
                walk.cut_short("hand-ins waiting for a review"),
            ]),
        ),
    };
    let mut item = view.item(HAND_INS_COUNTS, LIST_WORK);
    // The rows come with the one handed in first at the top.
    item.people = view.people(theirs.into_iter().map(|row| PersonShown {
        submitted_at: view.text(row.submitted_on.as_ref(), INSTANT_CHARS),
        task: view.text(
            row.task.as_ref().and_then(|task| task.title.as_ref()),
            TITLE_CHARS,
        ),
        ..view.joined(row.application_id.as_ref(), row.application.as_ref())
    }));
    covering(numbered(item, number, not_whole, INFO), mentor_note(view))
}

fn overdue_work(found: &WorkFacts<'_>, view: &View<'_>) -> ItemShown {
    let projects = count(
        found
            .overdue
            .iter()
            .filter(|task| task.whole_project)
            .count(),
    );
    let all = count(found.overdue.len());
    let mut item = view.item(OVERDUE_COUNTS, LIST_WORK);
    item.tasks = Some(all.saturating_sub(projects));
    item.project_submissions = Some(projects);
    item.people = view.people(found.overdue.iter().map(|task| PersonShown {
        due_on: Some(task.due.to_string()),
        task: view.text(task.row.title.as_ref(), TITLE_CHARS),
        kind: Some(if task.whole_project {
            "project submission"
        } else {
            "task"
        }),
        ..view.joined(
            task.row.application_id.as_ref(),
            task.row.application.as_ref(),
        )
    }));
    let severity = if all >= OVERDUE_CRITICAL {
        CRITICAL
    } else {
        WARNING
    };
    covering(
        numbered(item, all, found.overdue_not_whole(view.today), severity),
        mentor_note(view),
    )
}

fn interns_finishing(found: &InternFacts<'_>, view: &View<'_>) -> ItemShown {
    let mut item = view.item(FINISHING_COUNTS, LIST_INTERNS);
    item.people = view.people(found.finishing.iter().map(|(day, row)| PersonShown {
        end_on: Some(day.to_string()),
        ..view.joined(row.application_id.as_ref(), row.application.as_ref())
    }));
    let item = numbered(
        item,
        count(found.finishing.len()),
        found.not_whole.clone(),
        INFO,
    );
    covering(item, mentor_note(view))
}

fn roles_closing(found: &[Closing<'_>], view: &View<'_>) -> ItemShown {
    let soon: Vec<&Closing<'_>> = found.iter().filter(|closing| closing.soon).collect();
    let item = ItemShown {
        counts: Some(ROLES_COUNTS),
        listed_by: Some(LIST_ROLES),
        roles: (view.named.roles > 0).then(|| {
            soon.iter()
                .take(view.named.roles)
                .map(|closing| view.role(closing.row, Some(closing.time)))
                .collect()
        }),
        ..ItemShown::default()
    };
    numbered(item, count(soon.len()), None, WARNING)
}

// ---- Coming up ----------------------------------------------------------------------------------

fn coming_up_shown(
    interns: &Part<InternFacts<'_>>,
    interviews: &Part<InterviewFacts<'_>>,
    offers: &Part<OfferFacts<'_>>,
    roles: &Part<Vec<Closing<'_>>>,
    work: &Part<WorkFacts<'_>>,
    view: &View<'_>,
) -> ComingUpShown {
    let this_week = |day: Day| (0..AGENDA_DAYS).contains(&view.today.days_until(day));

    let meetings: Vec<&Meeting<'_>> = told(interviews)
        .map(|found| {
            found
                .meetings
                .iter()
                .filter(|meeting| this_week(meeting.day))
                .collect()
        })
        .unwrap_or_default();
    let deadlines: Vec<&Deadline<'_>> = told(offers)
        .map(|found| {
            found
                .deadlines
                .iter()
                .filter(|deadline| this_week(deadline.day))
                .collect()
        })
        .unwrap_or_default();
    let dated = |days: Option<&Vec<(Day, &InternRow)>>| -> Vec<(Day, PersonShown)> {
        days.into_iter()
            .flatten()
            .filter(|(day, _)| this_week(*day))
            .map(|(day, row)| {
                let person = PersonShown {
                    batch: view
                        .every_batch
                        .then(|| view.text(row.batch.as_ref(), common::BATCH_NAME_MAX_CHARS))
                        .flatten(),
                    ..view.joined(row.application_id.as_ref(), row.application.as_ref())
                };
                (*day, person)
            })
            .collect()
    };
    let starts = dated(told(interns).map(|found| &found.starts));
    let ends = dated(told(interns).map(|found| &found.ends));
    let windows: Vec<&Closing<'_>> = told(roles)
        .map(|found| {
            found
                .iter()
                .filter(|closing| closing.at >= view.now && this_week(closing.day))
                .collect()
        })
        .unwrap_or_default();
    let no_work = BTreeMap::new();
    let due = told(work).map_or(&no_work, |found| &found.due);

    let people = |all: Vec<PersonShown>| {
        (!all.is_empty()).then(|| DayPeople {
            count: all.len(),
            first: all.into_iter().take(view.named.day_people).collect(),
        })
    };
    let days: Vec<DayShown> = (0..AGENDA_DAYS)
        .filter_map(|ahead| view.today.plus_days(ahead))
        .filter_map(|day| {
            let shown = DayShown {
                day_on: Some(day.to_string()),
                is_today: (day == view.today).then_some(true),
                interviews: people(
                    meetings
                        .iter()
                        .filter(|meeting| meeting.day == day)
                        .map(|meeting| PersonShown {
                            at: Some(view.scrub.text_cut(&meeting.time, INSTANT_CHARS)),
                            at_india: shape::in_india_time(&meeting.time),
                            ..view.person(meeting.row.id.as_ref(), meeting.row.name.as_ref(), None)
                        })
                        .collect(),
                ),
                offers_expiring: people(
                    deadlines
                        .iter()
                        .filter(|deadline| deadline.day == day)
                        .map(|deadline| PersonShown {
                            expires_at: view.text(deadline.row.expires_on.as_ref(), INSTANT_CHARS),
                            ..view.person(
                                deadline.row.application_id.as_ref(),
                                deadline.row.name.as_ref(),
                                None,
                            )
                        })
                        .collect(),
                ),
                internships_starting: people(on_day(&starts, day)),
                internships_ending: people(on_day(&ends, day)),
                work_due: due.get(&day).map(|(tasks, projects)| WorkDue {
                    tasks: *tasks,
                    project_submissions: *projects,
                }),
                applications_closing: Some(
                    windows
                        .iter()
                        .filter(|closing| closing.day == day)
                        .map(|closing| view.role(closing.row, Some(closing.time)))
                        .collect::<Vec<RoleShown>>(),
                )
                .filter(|closing| !closing.is_empty())
                .map(|closing| DayRoles {
                    count: closing.len(),
                    first: closing.into_iter().take(view.named.roles).collect(),
                }),
            };
            let has_something = shown.interviews.is_some()
                || shown.offers_expiring.is_some()
                || shown.internships_starting.is_some()
                || shown.internships_ending.is_some()
                || shown.work_due.is_some()
                || shown.applications_closing.is_some();
            has_something.then_some(shown)
        })
        .collect();

    let kind = |events: usize, counts: &'static str, not_whole: Option<String>| KindShown {
        events: not_whole.is_none().then(|| count(events)),
        complete: not_whole.is_some().then_some(false),
        note: not_whole,
        counts: Some(counts),
        source: None,
    };
    let theirs = |mut shown: KindShown| {
        shown.note = sentences([shown.note.take(), mentor_note(view)]);
        shown
    };
    let kinds = KindsShown {
        interviews: seen(interviews, |found| KindShown {
            source: Some(INTERVIEW_SOURCE),
            ..kind(meetings.len(), COMING_INTERVIEWS, found.not_whole.clone())
        }),
        offers_expiring: seen(offers, |found| {
            kind(deadlines.len(), COMING_OFFERS, found.not_whole.clone())
        }),
        internships_starting: seen(interns, |found| {
            theirs(kind(starts.len(), COMING_STARTS, found.not_whole.clone()))
        }),
        internships_ending: seen(interns, |found| {
            theirs(kind(ends.len(), COMING_ENDS, found.not_whole.clone()))
        }),
        work_due: seen(work, |found| {
            // The days that could not be read whole are not in `days` at all, so what is
            // counted here is what `days` shows.
            let events = found.due.values().fold(0_u64, |sum, (tasks, projects)| {
                sum.saturating_add(*tasks).saturating_add(*projects)
            });
            theirs(KindShown {
                // Whose the work is was not known for all of it: then the number is no number.
                events: found.whose_not_whole.is_none().then_some(events),
                ..kind(0, COMING_WORK, found.due_not_whole())
            })
        }),
        applications_closing: seen(roles, |_| kind(windows.len(), COMING_WINDOWS, None)),
    };
    ComingUpShown {
        from_on: view.today,
        to_on: view.today.plus_days(AGENDA_DAYS - 1).unwrap_or(view.today),
        batch: view.batch.clone(),
        days,
        kinds,
    }
}

/// The people of one day, taken out of a list that is kept by day.
fn on_day(dated: &[(Day, PersonShown)], day: Day) -> Vec<PersonShown> {
    dated
        .iter()
        .filter(|(on, _)| *on == day)
        .map(|(_, person)| PersonShown {
            application_id: person.application_id.clone(),
            name: person.name.clone(),
            batch: person.batch.clone(),
            ..PersonShown::default()
        })
        .collect()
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

    const NOW: &str = "2026-12-25T06:30:00.000Z";

    fn day(text: &str) -> Day {
        Day::parse(text).unwrap()
    }

    /// Christmas Day 2026 at noon in India, for one batch.
    fn view() -> View<'static> {
        View {
            today: day("2026-12-25"),
            now: millis(NOW).unwrap(),
            now_text: Some(NOW),
            batch: "Batch 2".to_owned(),
            every_batch: false,
            schedule: None,
            mentoring: false,
            named: USUAL,
            scrub: Scrub::masking_phones(),
        }
    }

    /// The usual number of names.
    const USUAL: Named = NAMED[0];

    fn who(admin: bool, permissions: &[&str]) -> WhoAmI {
        // Every read of the overview; the role decides which of them it may use.
        let methods = [
            "program.batches",
            "program.list",
            "insights.staff",
            "application.list",
            "intern.list",
            "certificate.list",
            "task.list",
            "submission.list",
            "offer.extendable",
            "onboarding.reviewQueue",
        ];
        WhoAmI {
            read_only: true,
            name: "Meera Nair".to_owned(),
            role: "role".to_owned(),
            role_name: None,
            admin,
            mentoring: false,
            permissions: permissions.iter().map(|&p| p.to_owned()).collect(),
            methods: methods.iter().map(|&m| m.to_owned()).collect(),
            key_label: None,
            key_scope: "real".to_owned(),
            test_mode: false,
            key_expires_at: None,
            today: day("2026-12-25"),
            now: Some(NOW.to_owned()),
        }
    }

    fn read<T: DeserializeOwned>(value: Value) -> T {
        serde_json::from_value(value).unwrap()
    }

    fn shown(part: impl Serialize) -> Value {
        serde_json::to_value(part).unwrap()
    }

    /// A walk over rows that are all there is.
    fn all<Row: DeserializeOwned>(rows: Value) -> Walk<Row> {
        let rows: Vec<Row> = rows.as_array().unwrap().iter().cloned().map(read).collect();
        let total = count(rows.len());
        Walk::first(Some(rows), Some(total), PAGE).unwrap()
    }

    // ---- What is read ----

    #[test]
    fn every_keep_list_reads_whatever_it_is_sent() {
        macro_rules! tolerant {
            ($kind:ty, $($fixture:literal),+) => {
                $(shape::assert_tolerant::<$kind>(include_str!(concat!(
                    "../../tests/fixtures/overview__", $fixture, ".json"
                )));)+
            };
        }
        tolerant!(Insights, "insights_staff");
        tolerant!(Totals, "application_list_ai_pending");
        tolerant!(
            WaitingList,
            "application_list_applied",
            "application_list_under_review",
            "application_list_selected"
        );
        tolerant!(ShortlistedList, "application_list_shortlisted");
        tolerant!(InternList, "intern_list");
        tolerant!(CertificateList, "certificate_list");
        tolerant!(
            TaskList,
            "task_list_todo",
            "task_list_in_progress",
            "task_list_changes_requested"
        );
        tolerant!(HandInList, "submission_list");
        tolerant!(OfferList, "offer_extendable");
        tolerant!(OnboardingQueue, "onboarding_review_queue");
        tolerant!(RoleList, "program_list");
    }

    #[test]
    fn the_moment_an_application_arrived_is_read_as_the_dashboard_reads_it() {
        let received = |row: Value| read::<WaitingRow>(row).received();
        // Its "Application received" entry, when that has a time.
        assert_eq!(
            received(json!({
                "appliedOn": "2026-12-10",
                "history": [
                    { "title": "Offer sent", "date": "2026-12-01T00:00:00.000Z" },
                    { "title": "Application received", "date": "2026-12-10T03:20:00.000Z" }
                ]
            })),
            Some("2026-12-10T03:20:00.000Z".to_owned())
        );
        // Otherwise the day it was received on, at midnight in India.
        for history in [
            json!([]),
            json!([{ "title": "Application received" }]),
            json!([{ "title": "Application received", "date": "" }]),
            json!([{ "title": "Application received", "date": "last week" }]),
            json!([{ "title": "application received", "date": "2026-12-10T03:20:00.000Z" }]),
            json!("none"),
        ] {
            assert_eq!(
                received(json!({ "appliedOn": "2026-12-10", "history": history.clone() })),
                Some("2026-12-10T00:00:00+05:30".to_owned()),
                "{history}"
            );
        }
        // A received day written any other way is passed on as it is, and no day is no moment.
        assert_eq!(
            received(json!({ "appliedOn": "2026-12-10T08:00:00.000Z" })),
            Some("2026-12-10T08:00:00.000Z".to_owned())
        );
        assert_eq!(received(json!({ "appliedOn": "" })), None);
        assert_eq!(received(json!({})), None);
    }

    #[test]
    fn a_day_is_a_calendar_day_or_the_india_day_of_a_moment() {
        assert_eq!(day_of("2026-12-25"), Some(day("2026-12-25")));
        assert_eq!(day_of(" 2026-12-25 "), Some(day("2026-12-25")));
        // Half past midnight in India is still the day before in UTC.
        assert_eq!(day_of("2026-12-25T19:00:00.000Z"), Some(day("2026-12-26")));
        assert_eq!(day_of("2026-12-25T18:29:59.000Z"), Some(day("2026-12-25")));
        for not_a_day in ["", "soon", "2026-02-30", "25/12/2026", "2026-12-25T10:00"] {
            assert_eq!(day_of(not_a_day), None, "{not_a_day}");
        }
        assert_eq!(millis(NOW), Some(1_798_180_200_000));
        assert_eq!(millis("2026-12-25T12:00:00+05:30"), millis(NOW));
        assert_eq!(millis("2026-12-25"), None);
    }

    // ---- Numbers ----

    #[test]
    fn percentages_are_rounded_the_way_the_dashboard_rounds_them() {
        // `Math.round`: a half goes towards plus infinity.
        for (value, rounded) in [
            (2.5, 3.0),
            (2.4999, 2.0),
            (-2.5, -2.0),
            (-2.5001, -3.0),
            (0.0, 0.0),
            (0.499_999_999_999_999_94, 0.0),
            (16.129, 16.0),
            (35.48, 35.0),
        ] {
            assert_eq!(js_round(value), rounded, "{value}");
        }
        assert_eq!(percent(5, 31), Some(16));
        assert_eq!(percent(11, 31), Some(35));
        assert_eq!(percent(1, 8), Some(13), "12.5 goes up");
        assert_eq!(percent(0, 31), Some(0));
        assert_eq!(percent(3, 0), None, "no share of nothing");
        assert_eq!(change_percent(12, 8), Some(50));
        assert_eq!(change_percent(7, 8), Some(-12), "-12.5 goes up, to -12");
        assert_eq!(change_percent(0, 8), Some(-100));
        assert_eq!(change_percent(8, 0), None, "nothing to compare with");
    }

    #[test]
    fn the_application_card_is_the_dashboards_first_four_tiles() {
        let insights: Insights = serde_json::from_str(include_str!(
            "../../tests/fixtures/overview__insights_staff.json"
        ))
        .unwrap();
        assert_eq!(
            shown(applications_card(&insights, &view()).unwrap()),
            json!({
                "batch": "Batch 2",
                "counts": APPLICATIONS_COUNTS,
                "total": 31,
                "this_month": 12,
                "last_month": 8,
                "change_vs_last_month_percent": 50,
                "to_review": 5,
                "to_review_percent_of_total": 16,
                "shortlisted": 8,
                "selected": 5,
                "joined": 6,
                "selection_rate_percent": 35
            })
        );

        // A status nobody has is zero; months that were not told are not "none this month".
        let bare: Insights =
            read(json!({ "statusCounts": { "Joined": 2 }, "totalApplications": 2 }));
        assert_eq!(
            shown(applications_card(&bare, &view()).unwrap()),
            json!({
                "batch": "Batch 2",
                "counts": APPLICATIONS_COUNTS,
                "total": 2,
                "to_review": 0,
                "to_review_percent_of_total": 0,
                "shortlisted": 0,
                "selected": 0,
                "joined": 2,
                "selection_rate_percent": 100
            })
        );
        // Nothing at all: no percentages of nothing, and no change against an empty month.
        let empty: Insights = read(json!({
            "statusCounts": {},
            "totalApplications": 0,
            "months": [{ "month": "2026-11", "applications": 0 }, { "month": "2026-12", "applications": 0 }]
        }));
        let card = shown(applications_card(&empty, &view()).unwrap());
        assert_eq!(card["total"], 0);
        assert_eq!(card["this_month"], 0);
        for absent in [
            "change_vs_last_month_percent",
            "to_review_percent_of_total",
            "selection_rate_percent",
        ] {
            assert!(card.get(absent).is_none(), "{absent}: {card}");
        }
        // Without its total or its statuses the reply is not understood, and nothing is made up.
        for unreadable in [
            json!({ "statusCounts": { "Applied": 1 } }),
            json!({ "totalApplications": 1 }),
            json!({ "statusCounts": "many", "totalApplications": 1 }),
        ] {
            let insights: Insights = read(unreadable.clone());
            assert!(
                applications_card(&insights, &view()).is_none(),
                "{unreadable}"
            );
            assert!(pipeline_shown(&insights, &view()).is_none(), "{unreadable}");
        }
    }

    #[test]
    fn the_pipeline_is_the_dashboards_and_never_uses_data_as_a_key() {
        let insights: Insights = read(json!({
            "statusCounts": { "Applied": 1, "Joined": 2, "Withdrawn": 1, "On hold": 4 },
            "byProgram": { "software-engineer": 5, "product-design": 5, "data": 9, "": 3 },
            "totalApplications": 8,
            "months": (1..=14).map(|month| json!({ "month": format!("m{month}"), "applications": month })).collect::<Vec<_>>(),
            "skills": [
                { "name": "Go", "count": 2 }, { "name": "Rust", "count": 7 }, { "name": "", "count": 9 },
                { "name": "C", "count": 2 }, { "name": "Ada" }, { "count": 4 }
            ]
        }));
        let pipeline = shown(pipeline_shown(&insights, &view()).unwrap());
        assert_eq!(pipeline["total"], 8);
        assert_eq!(pipeline["open"], 3);
        assert_eq!(
            pipeline["stages"],
            json!([
                { "status": "Applied", "count": 1, "percent_of_total": 12.5 },
                { "status": "Under Review", "count": 0, "percent_of_total": 0.0 },
                { "status": "Shortlisted", "count": 0, "percent_of_total": 0.0 },
                { "status": "Selected", "count": 0, "percent_of_total": 0.0 },
                { "status": "Joined", "count": 2, "percent_of_total": 25.0 }
            ])
        );
        assert_eq!(
            pipeline["closed"],
            json!([
                { "status": "Rejected", "count": 0, "percent_of_total": 0.0 },
                { "status": "Declined", "count": 0, "percent_of_total": 0.0 },
                { "status": "Withdrawn", "count": 1, "percent_of_total": 12.5 }
            ])
        );
        // The most first, equals by id; a role without an id is not a role.
        assert_eq!(
            pipeline["by_role"],
            json!([
                { "role_id": "data", "count": 9 },
                { "role_id": "product-design", "count": 5 },
                { "role_id": "software-engineer", "count": 5 }
            ])
        );
        // The last twelve months, and the skills in the order they came among equals.
        let months = pipeline["months"].as_array().unwrap();
        assert_eq!(months.len(), 12);
        assert_eq!(months[0], json!({ "month": "m3", "applications": 3 }));
        assert_eq!(months[11], json!({ "month": "m14", "applications": 14 }));
        assert_eq!(
            pipeline["top_skills"],
            json!([
                { "name": "Rust", "count": 7 },
                { "name": "Go", "count": 2 },
                { "name": "C", "count": 2 }
            ])
        );

        // A total of zero falls back on the statuses, as the dashboard does.
        let odd: Insights =
            read(json!({ "statusCounts": { "Applied": 3 }, "totalApplications": 0 }));
        let pipeline = shown(pipeline_shown(&odd, &view()).unwrap());
        assert_eq!(pipeline["total"], 3);
        assert_eq!(pipeline["stages"][0]["percent_of_total"], 100.0);
        assert!(pipeline.get("by_role").is_none() && pipeline.get("months").is_none());
    }

    // ---- Roles ----

    #[test]
    fn a_role_closes_soon_as_the_dashboards_window_status_says() {
        let now = millis(NOW).unwrap();
        let role = |role: Value| closes_soon(&read::<RoleRow>(role), now);
        let in_36_hours = "2026-12-26T18:30:00.000Z";
        let open = |closes_at: &str| json!({ "phase": "open", "closesAt": closes_at });
        assert!(role(
            json!({ "enabled": true, "window": open(in_36_hours) })
        ));
        // Three days to the millisecond is still soon; a moment more is not.
        assert!(role(json!({ "window": open("2026-12-28T06:30:00.000Z") })));
        assert!(!role(json!({ "window": open("2026-12-28T06:30:00.001Z") })));
        // Switched off, not open yet, closed already, or without a deadline.
        assert!(!role(
            json!({ "enabled": false, "window": open(in_36_hours) })
        ));
        assert!(!role(
            json!({ "window": { "phase": "off", "closesAt": in_36_hours } })
        ));
        assert!(!role(
            json!({ "window": { "phase": "upcoming", "closesAt": in_36_hours } })
        ));
        assert!(!role(json!({
            "window": { "phase": "open", "opensAt": "2026-12-25T06:30:00.001Z", "closesAt": in_36_hours }
        })));
        assert!(!role(
            json!({ "window": { "phase": "closed", "closesAt": in_36_hours } })
        ));
        assert!(
            !role(json!({ "window": open(NOW) })),
            "closing this instant is closed"
        );
        assert!(!role(json!({ "window": { "phase": "open" } })));
        assert!(!role(json!({ "window": open("soon") })));
        assert!(!role(json!({})));
        // An opening time that has passed does not stand in the way.
        assert!(role(json!({
            "window": { "phase": "open", "opensAt": "2026-12-01T00:00:00.000Z", "closesAt": in_36_hours }
        })));
    }

    // ---- Lists that are read page by page ----

    #[test]
    fn a_list_knows_how_much_of_it_was_read() {
        let page = |rows: usize| Some(vec![0_u8; rows]);
        // One full page of a longer list.
        let mut walk = Walk::first(page(100), Some(250), PAGE).unwrap();
        assert!(!walk.exhausted() && walk.whole());
        assert_eq!((walk.read(), walk.pages_left()), (100, 2));
        walk.add(Ok(page(100)));
        assert_eq!((walk.read(), walk.pages, walk.pages_left()), (200, 2, 1));
        // The call had no read left for the last page.
        walk.settle(false);
        assert!(!walk.whole());
        assert_eq!(
            walk.cut_short("interns").unwrap(),
            "Only the first 200 of 250 interns were read: one call of this tool sends at most 32 \
             reads."
        );

        // Read to its end: by its total, or by a page that came back short.
        let mut walk = Walk::first(page(100), Some(130), PAGE).unwrap();
        walk.add(Ok(page(30)));
        walk.settle(false);
        assert!(walk.exhausted() && walk.whole() && walk.cut_short("rows").is_none());
        let mut walk = Walk::first(page(40), Some(900), PAGE).unwrap();
        walk.settle(false);
        assert!(walk.exhausted() && walk.whole(), "a short page ends a list");
        // Or far enough for what it is read for.
        let mut walk = Walk::first(page(100), Some(900), PAGE).unwrap();
        walk.settle(true);
        assert!(!walk.exhausted() && walk.whole());

        // A page that failed: what was read stays, and what comes behind it is not added.
        let mut walk = Walk::first(page(100), Some(300), PAGE).unwrap();
        walk.add(Err(StaffApiError::Timeout));
        walk.add(Ok(page(100)));
        assert_eq!(walk.read(), 100);
        assert!(walk.failed_later() && !walk.whole());
        let said = walk.cut_short("open tasks").unwrap();
        assert!(
            said.starts_with(
                "Only the first 100 of 300 open tasks were read. The rest failed: UPSTREAM_TIMEOUT: "
            ),
            "{said}"
        );
        // A page without its rows is a failure too, never an empty page.
        let mut walk = Walk::first(page(100), Some(300), PAGE).unwrap();
        walk.add(Ok(None));
        assert!(walk.failed_later());

        // A first page without its rows or its total is no list at all.
        assert!(Walk::<u8>::first(None, Some(3), PAGE).is_err());
        assert!(Walk::first(page(3), None, PAGE).is_err());
        // An empty list is a list.
        let walk = Walk::first(page(0), Some(0), PAGE).unwrap();
        assert!(walk.exhausted() && walk.pages_left() == 0);
    }

    fn tasks_due(days: &[&str], total: u64) -> Walk<TaskRow> {
        let rows = days
            .iter()
            .map(|day| read(json!({ "dueOn": day, "applicationId": "OL-1" })))
            .collect();
        Walk::first(Some(rows), Some(total), PAGE).unwrap()
    }

    /// A page of 100 tasks, all due on `day`, of a list that holds `total`.
    fn full_page_due(day: &str, total: u64) -> Walk<TaskRow> {
        tasks_due(&[day; 100], total)
    }

    #[test]
    fn further_pages_take_turns_and_stop_at_what_the_call_has_left() {
        let today = day("2026-12-25");
        let asks = Asks {
            batch: Some("Batch 2"),
            schedule: None,
            every_intern: true,
            every_hand_in: true,
        };
        let page = |total: u64| Walk::first(Some(vec![(); 0]), Some(total), PAGE).map(|_| ());
        assert!(page(0).is_ok());
        let interns = |total: u64| {
            let rows = (0..100)
                .map(|_| read(json!({ "status": "Active" })))
                .collect();
            Some(Ok(Counted {
                walk: Walk::first(Some(rows), Some(total), PAGE).unwrap(),
                statuses: None,
            }))
        };
        let shortlisted = |total: u64| {
            let rows = (0..100).map(|_| read(json!({}))).collect();
            Some(Ok(Walk::first(Some(rows), Some(total), PAGE).unwrap()))
        };
        let mut gathered = Gathered {
            interns: interns(350),
            shortlisted: shortlisted(120),
            ..Gathered::default()
        };
        // Old work, still open: the list is long and its end is not in sight.
        gathered.tasks[0] = Some(Ok(full_page_due("2026-11-01", 5_000)));
        // Read past the coming week already: no more of this one is needed.
        gathered.tasks[1] = Some(Ok(tasks_due(&["2026-12-20", "2027-01-01"], 900)));
        // Read to its end.
        gathered.tasks[2] = Some(Ok(tasks_due(&["2026-12-20"], 1)));

        // Each list its next page in turn: interns need 3 more, shortlisted 1, the work 49.
        assert_eq!(
            gathered.follow_ups(&asks, today, 16),
            [
                (Source::Interns, 2),
                (Source::Shortlisted, 2),
                (Source::Tasks(0), 2),
                (Source::Interns, 3),
                (Source::Tasks(0), 3),
                (Source::Interns, 4),
                (Source::Tasks(0), 4),
                (Source::Tasks(0), 5),
                (Source::Tasks(0), 6),
                (Source::Tasks(0), 7),
                (Source::Tasks(0), 8),
                (Source::Tasks(0), 9),
                (Source::Tasks(0), 10),
                (Source::Tasks(0), 11),
                (Source::Tasks(0), 12),
                (Source::Tasks(0), 13),
            ]
            .map(|(source, page)| (source, page as u64))
        );
        // With little left, the lists most of the answer rests on come first.
        assert_eq!(
            gathered.follow_ups(&asks, today, 2),
            [(Source::Interns, 2), (Source::Shortlisted, 2)]
        );
        assert!(gathered.follow_ups(&asks, today, 0).is_empty());

        // What could not be read as far as it had to be is marked, and only that.
        gathered.settle(&asks, today);
        let cut = |walk: &Read<Walk<TaskRow>>| !walk.as_ref().unwrap().as_ref().unwrap().whole();
        assert!(cut(&gathered.tasks[0]));
        assert!(!cut(&gathered.tasks[1]) && !cut(&gathered.tasks[2]));
        assert!(
            !gathered
                .interns
                .as_ref()
                .unwrap()
                .as_ref()
                .unwrap()
                .walk
                .whole()
        );
        assert!(!gathered.failed_somewhere(), "cut short is not failed");
    }

    impl Source {
        fn rank(self) -> usize {
            match self {
                Self::Insights => 0,
                Self::AiReviews => 1,
                Self::Selected => 2,
                Self::Offers => 3,
                Self::Onboarding => 4,
                Self::Roles => 5,
                Self::Certificates => 6,
                Self::Interns => 7,
                Self::HandIns => 8,
                Self::Tasks(status) => 9 + status,
                Self::Applied => 12,
                Self::UnderReview => 13,
                Self::Shortlisted => 14,
            }
        }
    }

    #[test]
    fn hand_ins_and_certificates_are_read_on_only_when_that_is_needed() {
        let today = day("2026-12-25");
        let asks = |every_hand_in: bool| Asks {
            batch: None,
            schedule: None,
            every_intern: false,
            every_hand_in,
        };
        let hand_ins = || {
            let rows = (0..5).map(|_| read(json!({}))).collect();
            Some(Ok(Walk::first(Some(rows), Some(640), PEOPLE_READ).unwrap()))
        };
        let certificates = |oldest: &str| {
            let mut rows: Vec<CertificateRow> = (0..99)
                .map(|_| read(json!({ "issuedOn": "2026-12-20" })))
                .collect();
            rows.push(read(json!({ "issuedOn": oldest })));
            Some(Ok(Counted {
                walk: Walk::first(Some(rows), Some(400), PAGE).unwrap(),
                statuses: None,
            }))
        };
        // Counted only: the staff API's total is the number, and five rows are the names.
        let mut counted = Gathered {
            hand_ins: hand_ins(),
            certificates: certificates("2026-11-24"),
            ..Gathered::default()
        };
        assert!(counted.follow_ups(&asks(false), today, 16).is_empty());
        counted.settle(&asks(false), today);
        assert!(counted.hand_ins.as_ref().unwrap().as_ref().unwrap().whole());
        assert!(
            counted
                .certificates
                .as_ref()
                .unwrap()
                .as_ref()
                .unwrap()
                .walk
                .whole()
        );

        // The last certificate read is 30 days old to the day: the next page may hold more.
        let further = Gathered {
            certificates: certificates("2026-11-25"),
            ..Gathered::default()
        };
        assert_eq!(
            further.follow_ups(&asks(false), today, 2),
            [(Source::Certificates, 2), (Source::Certificates, 3)]
        );
    }

    // ---- The plan ----

    #[test]
    fn the_first_reads_fit_one_batch_and_the_small_ones_come_first() {
        let everything = Plan::new(&who(true, &[]), |_| true, true, false);
        let first = first_reads(&everything);
        assert!(first.len() <= MAX_BATCH, "{}", first.len());
        assert_eq!(first.len(), 15);
        assert!(first.iter().all(|(_, page)| *page == 1));
        let order: Vec<usize> = first.iter().map(|(source, _)| source.rank()).collect();
        assert_eq!(order, (0..15).collect::<Vec<_>>());
        // With the further pages a call never sends more than its limit, `program.batches`
        // included, and never more than two batches of its own.
        assert_eq!(first.len() + MAX_BATCH + 1, MAX_READS);
        assert_eq!(READS_OF_ITS_OWN, MAX_READS - 1);
    }

    #[test]
    fn what_is_read_follows_from_the_role_and_the_sections() {
        let reads = |plan: &Plan| -> Vec<usize> {
            first_reads(plan)
                .iter()
                .map(|(source, _)| source.rank())
                .collect()
        };
        let all = |_: OverviewSection| true;
        // An admin, one section at a time.
        let admin = who(true, &[]);
        let only =
            |wanted: OverviewSection| Plan::new(&admin, |section| section == wanted, true, false);
        assert_eq!(reads(&only(OverviewSection::Pipeline)), [0]);
        assert_eq!(reads(&only(OverviewSection::Cards)), [0, 6, 7]);
        assert_eq!(
            reads(&only(OverviewSection::NeedsAttention)),
            [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14]
        );
        assert_eq!(
            reads(&only(OverviewSection::ComingUp)),
            [3, 5, 7, 9, 10, 11, 14]
        );
        // Every intern of the batch is read only when work has to be told apart by them.
        assert!(only(OverviewSection::NeedsAttention).reads_every_intern());
        assert!(!only(OverviewSection::Cards).reads_every_intern());
        assert!(!Plan::new(&admin, all, false, false).reads_every_intern());
        assert!(!Plan::new(&admin, all, false, false).reads_every_hand_in());
        assert!(Plan::new(&admin, all, false, true).reads_every_hand_in());
        assert!(Plan::new(&admin, all, true, false).reads_every_hand_in());

        // A reviewer: the application numbers and what the Applications page shows them.
        let reviewer = Plan::new(
            &who(false, &["overview.read", "applications.read"]),
            all,
            true,
            false,
        );
        assert_eq!(reads(&reviewer), [0, 1, 12, 13, 14]);
        assert_eq!(
            reviewer.selected.as_deref(),
            Some("This needs the admin role.")
        );
        assert_eq!(
            reviewer.active_interns.as_deref(),
            Some("This needs the interns.read permission.")
        );
        assert_eq!(
            reviewer.roles.as_deref(),
            Some("This needs the programs.view permission.")
        );

        // Work without the interns of the batch: not counted for one batch, and not read.
        let tasks_only = who(false, &["overview.read", "tasks.read", "submissions.read"]);
        let one_batch = Plan::new(&tasks_only, all, true, false);
        assert_eq!(reads(&one_batch), [0]);
        let said = "This needs the interns.read permission. It is what tells whose work belongs \
            to one batch. Pass batch \"all\" to count this over every batch.";
        assert_eq!(one_batch.work.as_deref(), Some(said));
        assert_eq!(one_batch.hand_ins.as_deref(), Some(said));
        // Over every batch nobody's interns are needed.
        let every_batch = Plan::new(&tasks_only, all, false, false);
        assert_eq!(reads(&every_batch), [0, 8, 9, 10, 11]);
        assert!(every_batch.work.is_none() && every_batch.hand_ins.is_none());
        // What the role itself lacks is said first.
        let no_tasks = Plan::new(&who(false, &["overview.read"]), all, true, false);
        assert_eq!(
            no_tasks.work.as_deref(),
            Some("This needs the tasks.read permission.")
        );

        // A method the staff API does not list for the key makes its part unavailable.
        let mut unlisted = who(true, &[]);
        unlisted
            .methods
            .retain(|method| method != "offer.extendable");
        let plan = Plan::new(&unlisted, all, true, false);
        assert_eq!(
            plan.offers.as_deref(),
            Some("This staff role is not allowed to read this.")
        );
        assert!(!reads(&plan).contains(&3));
    }

    #[test]
    fn an_overview_is_kept_under_its_scope_its_day_and_the_access_it_was_made_for() {
        let all = |_: OverviewSection| true;
        let admin = who(true, &[]);
        let plan = Plan::new(&admin, all, true, false);
        let kept = plan.kept_as(Some("Batch 2"), None, &admin);
        assert_eq!(kept, plan.kept_as(Some("Batch 2"), None, &admin));
        assert_ne!(kept, plan.kept_as(Some("Batch 1"), None, &admin));
        assert_ne!(
            kept,
            plan.kept_as(Some("Batch 2"), Some("full_time"), &admin)
        );
        assert_ne!(
            kept,
            Plan::new(
                &admin,
                |section| section == OverviewSection::Cards,
                true,
                false
            )
            .kept_as(Some("Batch 2"), None, &admin)
        );
        // The same person with other permissions, as a mentor, or on another day.
        let reviewer = who(false, &["overview.read", "applications.read"]);
        assert_ne!(
            kept,
            Plan::new(&reviewer, all, true, false).kept_as(Some("Batch 2"), None, &reviewer)
        );
        let mut mentor = who(true, &[]);
        mentor.mentoring = true;
        assert_ne!(kept, plan.kept_as(Some("Batch 2"), None, &mentor));
        let mut tomorrow = who(true, &[]);
        tomorrow.today = day("2026-12-26");
        assert_ne!(kept, plan.kept_as(Some("Batch 2"), None, &tomorrow));
        // A batch called like the word for no batch is another name too.
        assert_ne!(
            plan.kept_as(None, None, &admin),
            plan.kept_as(Some("None"), None, &admin)
        );
    }

    // ---- Interviews ----

    #[test]
    fn interviews_are_read_the_way_get_applicant_reads_one() {
        let history = |entries: Value| -> Vec<TimelineEntry> { read(entries) };
        let scrub = Scrub::masking_phones();
        let scheduled = history(json!([
            { "title": "Interview scheduled", "detail": "Interview scheduled for 2026-12-25T09:30:00.000Z." }
        ]));
        let interview = shown_interview(&scheduled, Some(NOW), scrub).unwrap();
        assert_eq!(interview.state, Some("scheduled"));
        assert_eq!(
            interview.scheduled_for.as_deref(),
            Some("2026-12-25T09:30:00.000Z")
        );
        // This file tells a cancelled interview by that word.
        let cancelled = history(json!([
            { "title": "Interview scheduled", "detail": "Interview scheduled for 2026-12-25T09:30:00.000Z." },
            { "title": "Interview cancelled", "date": "2026-12-24T07:00:00.000Z" }
        ]));
        assert_eq!(
            shown_interview(&cancelled, Some(NOW), scrub).unwrap().state,
            Some(CANCELLED)
        );
        assert_eq!(INTERVIEW_SOURCE, "from the application timeline");
    }

    fn shortlisted(detail: &str) -> Value {
        json!({
            "id": "OL-1",
            "name": "Ishita Bose",
            "history": [{ "title": "Interview scheduled", "detail": detail }]
        })
    }

    #[test]
    fn an_interview_counts_from_an_hour_before_now_and_by_its_day_in_india() {
        let at = |time: &str| shortlisted(&format!("Interview scheduled for {time}."));
        let walk = all::<ShortlistedRow>(json!([
            at("2026-12-25T05:30:00.000Z"), // an hour ago to the second: still counted
            at("2026-12-25T05:29:59.999Z"), // a moment more: over
            at("2026-12-25T18:29:59.000Z"), // 23:59 in India: today
            at("2026-12-25T18:30:00.000Z"), // midnight in India: tomorrow
            at("2026-12-31T18:29:59.000Z"), // the last minute of the week
            at("2026-12-31T18:30:00.000Z"), // the first minute after it
            shortlisted("Interview scheduled for 2026-12-25 09:30."),
            shortlisted("The interview is on 2026-12-25T09:30:00.000Z."),
            json!({ "id": "OL-2", "name": "No timeline" }),
            json!({ "id": "OL-3", "name": "Never scheduled", "history": [] })
        ]));
        let view = view();
        let facts = interview_facts(&walk, &view);
        let times: Vec<&str> = facts
            .meetings
            .iter()
            .map(|meeting| meeting.time.as_str())
            .collect();
        assert_eq!(
            times,
            [
                "2026-12-25T05:30:00.000Z",
                "2026-12-25T18:29:59.000Z",
                "2026-12-25T18:30:00.000Z",
                "2026-12-31T18:29:59.000Z",
                "2026-12-31T18:30:00.000Z"
            ]
        );
        // Two sentences that read another way, and a row without its timeline.
        assert_eq!(facts.unreadable, 3);
        let today = shown(interviews_today(&facts, &view));
        assert_eq!(today["count"], 2);
        assert_eq!(today["severity"], WARNING);
        assert_eq!(today["unreadable_times"], 3);
        assert_eq!(today["source"], "from the application timeline");
        assert_eq!(today["people"][0]["at"], "2026-12-25T05:30:00.000Z");
        assert_eq!(today["people"][0]["at_india"], "2026-12-25T11:00:00+05:30");
        assert!(today.get("note").is_none());

        // The week ahead holds four of them: the last one falls on the eighth day.
        let interviews = Part::Told(facts);
        let coming = shown(coming_up_shown(
            &missing("not asked for"),
            &interviews,
            &missing("not asked for"),
            &missing("not asked for"),
            &missing("not asked for"),
            &view,
        ));
        assert_eq!(coming["kinds"]["interviews"]["events"], 4);
        let days: Vec<&str> = coming["days"]
            .as_array()
            .unwrap()
            .iter()
            .map(|day| day["day_on"].as_str().unwrap())
            .collect();
        assert_eq!(days, ["2026-12-25", "2026-12-26", "2026-12-31"]);
        assert_eq!(coming["days"][0]["interviews"]["count"], 2);
        assert_eq!(coming["days"][0]["is_today"], true);
        assert!(coming["days"][1].get("is_today").is_none());

        // A mentor is told how this differs from their own dashboard.
        let mentor = View {
            mentoring: true,
            ..self::view()
        };
        let facts = interview_facts(&walk, &mentor);
        assert_eq!(
            shown(interviews_today(&facts, &mentor))["note"],
            MENTOR_INTERVIEWS
        );
    }

    // ---- Offers ----

    #[test]
    fn an_offer_expires_soon_within_72_hours_and_is_urgent_within_24() {
        let offer = |name: &str, expires: Value| json!({ "applicationId": "OL-1", "name": name, "expiresOn": expires });
        let view = view();
        let facts_of = |rows: Value| {
            let walk = all::<OfferRow>(rows);
            let facts = offer_facts(&walk, &view);
            let agenda: Vec<String> = facts
                .deadlines
                .iter()
                .map(|deadline| deadline.day.to_string())
                .collect();
            (shown(offers_expiring(&facts, &view)), agenda)
        };
        let (item, agenda) = facts_of(json!([
            offer("exactly now", json!(NOW)),
            offer("72 hours", json!("2026-12-28T06:30:00.000Z")),
            offer("a moment past 72 hours", json!("2026-12-28T06:30:00.001Z")),
            offer("25 hours", json!("2026-12-26T07:30:00.000Z")),
            offer("expired", json!("2026-12-25T06:29:59.999Z")),
            offer("never expires", json!(null)),
            offer("unreadable", json!("soon"))
        ]));
        // "Now" is not ahead any more for the to-do list; the agenda still lists it today.
        assert_eq!(item["count"], 2);
        assert_eq!(item["severity"], WARNING, "the first is 25 hours away");
        assert_eq!(item["first_expires_at"], "2026-12-26T07:30:00.000Z");
        let names: Vec<&str> = item["people"]
            .as_array()
            .unwrap()
            .iter()
            .map(|person| person["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["25 hours", "72 hours"]);
        assert_eq!(
            agenda,
            ["2026-12-25", "2026-12-26", "2026-12-28", "2026-12-28"]
        );

        let (item, _) = facts_of(json!([offer(
            "24 hours",
            json!("2026-12-26T06:30:00.000Z")
        )]));
        assert_eq!(
            (item["count"].clone(), item["severity"].clone()),
            (json!(1), json!(CRITICAL))
        );
        let (item, _) = facts_of(json!([offer("far", json!("2027-03-01T00:00:00.000Z"))]));
        assert_eq!(item["count"], 0);
        assert!(item.get("severity").is_none() && item.get("first_expires_at").is_none());
        assert_eq!(item["people"], json!([]));
    }

    // ---- Interns and certificates ----

    fn intern(id: &str, status: &str, start_on: &str, end_on: Value) -> Value {
        json!({
            "applicationId": id,
            "status": status,
            "startOn": start_on,
            "endOn": end_on,
            "batch": "Batch 2",
            "application": { "name": id, "email": format!("{id}@example.com"), "schedule": "full_time" }
        })
    }

    fn counted_interns(rows: Value, total: u64, statuses: Value) -> Counted<InternRow> {
        let rows: Vec<InternRow> = rows.as_array().unwrap().iter().cloned().map(read).collect();
        Counted {
            walk: Walk::first(Some(rows), Some(total), PAGE).unwrap(),
            statuses: read(statuses),
        }
    }

    #[test]
    fn interns_finish_this_week_within_seven_days_and_only_with_an_end_date() {
        let view = view();
        let interns = counted_interns(
            json!([
                intern("today", "Active", "2026-10-01", json!("2026-12-25")),
                intern("seven", "Active", "2026-12-25", json!("2027-01-01")),
                intern("eight", "Active", "2026-12-31", json!("2027-01-02")),
                intern("yesterday", "Active", "2027-01-01", json!("2026-12-24")),
                intern("none", "Active", "2026-12-24", json!(null)),
                intern("odd", "Active", "soon", json!("whenever")),
                intern("lower", "active", "2026-12-26", json!("2026-12-26")),
                intern("done", "Completed", "2026-12-26", json!("2026-12-26")),
                intern("paused", "Paused", "2026-12-26", json!("2026-12-26"))
            ]),
            9,
            json!({ "Active": 6, "active": 1, "Completed": 1, "Paused": 1 }),
        );
        let card = shown(interns_card(&interns, true, &view).unwrap());
        assert_eq!(
            card,
            json!({
                "batch": "Batch 2",
                "counts": ACTIVE_INTERNS_COUNTS,
                "count": 6,
                "in_total": 9,
                "finishing_in_7_days": 2
            })
        );
        let facts = intern_facts(&interns, true, &view);
        let item = shown(interns_finishing(&facts, &view));
        assert_eq!(item["count"], 2);
        assert_eq!(item["severity"], INFO);
        assert_eq!(
            item["people"],
            json!([
                { "application_id": "today", "name": "today", "email": "today@example.com", "end_on": "2026-12-25" },
                { "application_id": "seven", "name": "seven", "email": "seven@example.com", "end_on": "2027-01-01" }
            ])
        );
        // The agenda has six days after today: a last day a week from now is not in it.
        let starts: Vec<&str> = facts
            .starts
            .iter()
            .map(|(_, row)| row.application_id.as_deref().unwrap())
            .collect();
        assert_eq!(starts, ["today", "none", "seven", "eight", "yesterday"]);
        let coming = shown(coming_up_shown(
            &Part::Told(facts),
            &missing("not asked for"),
            &missing("not asked for"),
            &missing("not asked for"),
            &missing("not asked for"),
            &view,
        ));
        assert_eq!(coming["kinds"]["internships_starting"]["events"], 2);
        assert_eq!(coming["kinds"]["internships_ending"]["events"], 1);
        assert_eq!(
            coming["days"],
            json!([
                {
                    "day_on": "2026-12-25",
                    "is_today": true,
                    "internships_starting": { "count": 1, "first": [{ "application_id": "seven", "name": "seven" }] },
                    "internships_ending": { "count": 1, "first": [{ "application_id": "today", "name": "today" }] }
                },
                {
                    "day_on": "2026-12-31",
                    "internships_starting": { "count": 1, "first": [{ "application_id": "eight", "name": "eight" }] }
                }
            ])
        );
        // Without the counts by status the card cannot say how many there are.
        let uncounted = counted_interns(json!([]), 0, json!(null));
        assert!(interns_card(&uncounted, false, &view).is_none());
    }

    #[test]
    fn active_interns_that_were_not_all_read_are_a_least_number() {
        let view = view();
        let page: Vec<Value> = (0..100)
            .map(|number| {
                intern(
                    &format!("i{number}"),
                    "Active",
                    "2026-10-01",
                    json!("2026-12-26"),
                )
            })
            .collect();
        // Only Active interns were asked for, and there are more of them than were read.
        let mut interns =
            counted_interns(json!(page), 240, json!({ "Active": 240, "Completed": 10 }));
        interns.walk.settle(false);
        let card = shown(interns_card(&interns, false, &view).unwrap());
        assert_eq!(card["count"], 240, "the counts are the staff API's own");
        assert_eq!(card["in_total"], 250);
        assert!(card.get("finishing_in_7_days").is_none(), "{card}");
        assert_eq!(card["complete"], false);
        assert_eq!(
            card["note"],
            "Only the first 100 of 240 interns were read: one call of this tool sends at most \
             32 reads. So finishing_in_7_days is left out; count and in_total are whole."
        );
        let item = shown(interns_finishing(
            &intern_facts(&interns, false, &view),
            &view,
        ));
        assert_eq!(item["at_least"], 100);
        assert!(item.get("count").is_none(), "{item}");
        assert_eq!(item["complete"], false);
        assert_eq!(item["people"].as_array().unwrap().len(), USUAL.people);

        // Every status was asked for, by status from A to Z: once a row behind "Active" was
        // read, the Active ones are all there, however many rows follow.
        let mut rows = page[..99].to_vec();
        rows.push(intern(
            "done",
            "Completed",
            "2026-07-01",
            json!("2026-10-01"),
        ));
        let mut interns =
            counted_interns(json!(rows), 400, json!({ "Active": 99, "Completed": 301 }));
        interns.walk.settle(false);
        let card = shown(interns_card(&interns, true, &view).unwrap());
        assert_eq!(card["finishing_in_7_days"], 99);
        assert!(
            card.get("complete").is_none() && card.get("note").is_none(),
            "{card}"
        );
        // But whose work belongs to the batch is then not known for everyone.
        let plan = Plan::new(&who(true, &[]), |_| true, true, false);
        let read_interns = Some(Ok(interns));
        let whose = whose_work(&plan, &read_interns, &view);
        assert_eq!(
            whose.not_whole().unwrap(),
            "Only the first 100 of 400 interns of the batch were read: one call of this tool \
             sends at most 32 reads."
        );
    }

    #[test]
    fn certificates_are_the_total_less_the_revoked_and_recent_within_30_days() {
        let view = view();
        let certificates = |rows: Value, total: u64, statuses: Value| {
            let rows: Vec<CertificateRow> =
                rows.as_array().unwrap().iter().cloned().map(read).collect();
            Counted {
                walk: Walk::first(Some(rows), Some(total), PAGE).unwrap(),
                statuses: read(statuses),
            }
        };
        let found = certificates(
            json!([
                { "issuedOn": "2026-12-25", "status": "Issued" },
                { "issuedOn": "2026-11-25", "status": "Issued" },     // 30 days ago: counted
                { "issuedOn": "2026-11-25", "status": "Revoked" },
                { "issuedOn": "2026-11-25" },                         // no status is not revoked
                { "issuedOn": "2026-11-24", "status": "Issued" },     // 31 days ago
                { "status": "Issued" }
            ]),
            6,
            json!({ "Issued": 4, "Revoked": 1 }),
        );
        assert_eq!(
            shown(certificates_card(&found, &view).unwrap()),
            json!({ "batch": "Batch 2", "counts": CERTIFICATES_COUNTS, "count": 5, "issued_in_last_30_days": 3 })
        );
        // Nobody revoked: the map simply has no such entry.
        let found = certificates(json!([]), 0, json!({}));
        let card = shown(certificates_card(&found, &view).unwrap());
        assert_eq!(
            (
                card["count"].clone(),
                card["issued_in_last_30_days"].clone()
            ),
            (json!(0), json!(0))
        );
        // Without the counts by status nobody knows how many are revoked.
        assert!(certificates_card(&certificates(json!([]), 3, json!(null)), &view).is_none());

        // More were issued in 30 days than were read: the number is left out, not guessed.
        let recent: Vec<Value> = (0..100)
            .map(|_| json!({ "issuedOn": "2026-12-20", "status": "Issued" }))
            .collect();
        let mut found = certificates(json!(recent), 180, json!({ "Issued": 180 }));
        found
            .walk
            .settle(read_past_30_days(&found.walk, view.today));
        let card = shown(certificates_card(&found, &view).unwrap());
        assert_eq!(card["count"], 180);
        assert!(card.get("issued_in_last_30_days").is_none(), "{card}");
        assert_eq!(card["complete"], false);
        assert!(
            card["note"]
                .as_str()
                .unwrap()
                .ends_with("So issued_in_last_30_days is left out; count is whole.")
        );
        // A mentor is told how this differs from their own dashboard.
        let mentor = View {
            mentoring: true,
            ..self::view()
        };
        assert_eq!(
            shown(certificates_card(&certificates(json!([]), 0, json!({})), &mentor).unwrap())["note"],
            MENTOR_CERTIFICATES
        );
    }

    // ---- Applications waiting ----

    fn waiting(rows: Value, total: u64) -> Read<WaitingList> {
        Some(Ok(read(json!({ "items": rows, "total": total }))))
    }

    fn applied(id: &str, applied_on: &str, received: Option<&str>) -> Value {
        let history = received.map_or_else(
            || json!([]),
            |date| json!([{ "title": "Application received", "date": date }]),
        );
        json!({ "id": id, "name": id, "email": format!("{id}@example.com"), "status": "Applied", "appliedOn": applied_on, "history": history })
    }

    #[test]
    fn the_longest_wait_is_the_dashboards_and_says_when_it_cannot_be_exact() {
        let view = view();
        let item =
            |applied_rows: Read<WaitingList>, under_review: Read<WaitingList>| match to_review(
                &applied_rows,
                &under_review,
                &view,
            ) {
                Part::Told(item) => shown(item),
                Part::Missing { reason, .. } => json!({ "missing": reason }),
            };
        // 15 days and 3 hours: 15 whole days, and from 7 days on it is a warning.
        let both = item(
            waiting(
                json!([applied("b", "2026-12-18", Some("2026-12-18T11:00:00.000Z"))]),
                4,
            ),
            waiting(
                json!([applied("a", "2026-12-10", Some("2026-12-10T03:20:00.000Z"))]),
                3,
            ),
        );
        assert_eq!(both["count"], 7, "the totals of both statuses");
        assert_eq!(both["oldest_waiting_days"], 15);
        assert_eq!(both["oldest_received_at"], "2026-12-10T03:20:00.000Z");
        assert_eq!(both["severity"], WARNING);
        assert_eq!(both["people"][0]["application_id"], "a");
        assert_eq!(both["people"][1]["received_at"], "2026-12-18T11:00:00.000Z");

        // Seven days to the minute is long; a minute less is six days.
        let week = item(
            waiting(
                json!([applied("a", "2026-12-18", Some("2026-12-18T06:30:00.000Z"))]),
                1,
            ),
            waiting(json!([]), 0),
        );
        assert_eq!(
            (
                week["oldest_waiting_days"].clone(),
                week["severity"].clone()
            ),
            (json!(7), json!(WARNING))
        );
        let less = item(
            waiting(
                json!([applied("a", "2026-12-18", Some("2026-12-18T06:31:00.000Z"))]),
                1,
            ),
            waiting(json!([]), 0),
        );
        assert_eq!(
            (
                less["oldest_waiting_days"].clone(),
                less["severity"].clone()
            ),
            (json!(6), json!(INFO))
        );
        // Arrived today, or with a clock that runs ahead: no days yet.
        let today = item(
            waiting(
                json!([applied("a", "2026-12-25", Some("2026-12-25T07:00:00.000Z"))]),
                1,
            ),
            waiting(json!([]), 0),
        );
        assert_eq!(today["oldest_waiting_days"], 0);
        // Without the entry, the received day at midnight in India.
        let fallback = item(
            waiting(json!([applied("a", "2026-12-24", None)]), 1),
            waiting(json!([]), 0),
        );
        assert_eq!(fallback["oldest_received_at"], "2026-12-24T00:00:00+05:30");
        assert_eq!(fallback["oldest_waiting_days"], 1);

        // Nobody waiting: zero, no severity, no wait.
        let nobody = item(waiting(json!([]), 0), waiting(json!([]), 0));
        assert_eq!(nobody["count"], 0);
        assert_eq!(nobody["people"], json!([]));
        for absent in ["severity", "oldest_waiting_days", "oldest_received_at"] {
            assert!(nobody.get(absent).is_none(), "{absent}: {nobody}");
        }

        // The page ends inside the earliest day there is, so an earlier arrival of that day
        // may not have been read. Late in the day that changes nothing...
        let late = |time: &str| -> Vec<Value> {
            (0..25)
                .map(|number| applied(&format!("a{number}"), "2026-12-10", Some(time)))
                .collect()
        };
        let same = item(
            waiting(json!(late("2026-12-10T05:00:00.000Z")), 60),
            waiting(json!([]), 0),
        );
        assert_eq!(same["oldest_waiting_days"], 15);
        // ...but an arrival at 23:00 UTC is a day less than one just after midnight in India.
        let unsure = item(
            waiting(json!(late("2026-12-10T23:00:00.000Z")), 60),
            waiting(json!([]), 0),
        );
        assert_eq!(unsure["oldest_waiting_days_at_least"], 14);
        assert!(unsure.get("oldest_waiting_days").is_none(), "{unsure}");
        assert_eq!(unsure["count"], 60);
        // A page that ends on a later day leaves no doubt about the earliest one.
        let mut rows = late("2026-12-10T23:00:00.000Z");
        rows[24] = applied("later", "2026-12-11", Some("2026-12-11T01:00:00.000Z"));
        let sure = item(waiting(json!(rows), 60), waiting(json!([]), 0));
        assert_eq!(sure["oldest_waiting_days"], 14);

        // Half a count is no count: both statuses have to be read, with rows and total.
        let unreadable = UNREADABLE.tool_text();
        for (first, second) in [
            (
                Some(Ok(read(json!({ "items": [] })))),
                waiting(json!([]), 0),
            ),
            (waiting(json!([]), 0), Some(Ok(read(json!({ "total": 2 }))))),
            (waiting(json!([]), 0), None),
        ] {
            assert_eq!(item(first, second), json!({ "missing": unreadable }));
        }
        let refused = StaffApiError::Refused {
            status: 503,
            code: "SERVICE_UNAVAILABLE".to_owned(),
            message: "Try later.".to_owned(),
        };
        assert_eq!(
            item(waiting(json!([]), 0), Some(Err(refused))),
            json!({ "missing": "SERVICE_UNAVAILABLE: Try later." })
        );
    }

    // ---- Work ----

    fn task(id: &str, due_on: &str, kind: Option<&str>, schedule: &str) -> Value {
        json!({
            "applicationId": id,
            "title": format!("{id} due {due_on}"),
            "dueOn": due_on,
            "kind": kind,
            "application": { "name": id, "email": format!("{id}@example.com"), "schedule": schedule }
        })
    }

    fn three(
        todo: Walk<TaskRow>,
        in_progress: Walk<TaskRow>,
        changes: Walk<TaskRow>,
    ) -> [Read<Walk<TaskRow>>; 3] {
        [Some(Ok(todo)), Some(Ok(in_progress)), Some(Ok(changes))]
    }

    fn work<'a>(
        tasks: &'a [Read<Walk<TaskRow>>; 3],
        whose: &Whose<'_>,
        view: &View<'_>,
    ) -> WorkFacts<'a> {
        match work_facts(None, tasks, whose, view) {
            Part::Told(facts) => facts,
            Part::Missing { reason, .. } => panic!("{reason}"),
        }
    }

    #[test]
    fn work_is_overdue_before_today_and_due_in_the_seven_days_from_today() {
        let view = view();
        let tasks = three(
            all(json!([
                task("a", "2026-12-01", None, "full_time"),
                task("b", "2026-12-24", Some("project"), "part_time"),
                task("a", "2026-12-25", None, "full_time"),
                task("b", "2026-12-31", Some("project"), "part_time"),
                task("a", "2027-01-01", None, "full_time"),
                task("a", "", None, "full_time"),
                task("a", "someday", None, "full_time")
            ])),
            all(json!([
                task("c", "2026-12-24", None, "full_time"),
                task("c", "2026-12-25", Some("task"), "full_time")
            ])),
            all(json!([])),
        );
        let facts = work(&tasks, &Whose::Everyone, &view);
        let item = shown(overdue_work(&facts, &view));
        assert_eq!(item["count"], 3);
        assert_eq!(
            (item["tasks"].clone(), item["project_submissions"].clone()),
            (json!(2), json!(1))
        );
        assert_eq!(item["severity"], WARNING);
        // The longest overdue first.
        assert_eq!(
            item["people"],
            json!([
                { "application_id": "a", "name": "a", "email": "a@example.com", "task": "a due 2026-12-01", "due_on": "2026-12-01", "kind": "task" },
                { "application_id": "b", "name": "b", "email": "b@example.com", "task": "b due 2026-12-24", "due_on": "2026-12-24", "kind": "project submission" },
                { "application_id": "c", "name": "c", "email": "c@example.com", "task": "c due 2026-12-24", "due_on": "2026-12-24", "kind": "task" }
            ])
        );
        assert_eq!(
            facts.due,
            BTreeMap::from([(day("2026-12-25"), (2, 0)), (day("2026-12-31"), (0, 1))])
        );

        // Of one schedule, which each row says itself.
        let part_time = work(&tasks, &Whose::Schedule("part_time"), &view);
        assert_eq!(shown(overdue_work(&part_time, &view))["count"], 1);
        assert_eq!(part_time.due, BTreeMap::from([(day("2026-12-31"), (0, 1))]));
        // Of the interns of one batch.
        let batch = Whose::Interns {
            ids: BTreeSet::from(["a", "c"]),
            not_whole: None,
        };
        let theirs = work(&tasks, &batch, &view);
        assert_eq!(shown(overdue_work(&theirs, &view))["count"], 2);
        assert_eq!(theirs.due, BTreeMap::from([(day("2026-12-25"), (2, 0))]));

        // Five or more is critical; none has no severity.
        let many = three(
            all(json!(
                (0..5)
                    .map(|_| task("a", "2026-12-01", None, "full_time"))
                    .collect::<Vec<_>>()
            )),
            all(json!([])),
            all(json!([])),
        );
        assert_eq!(
            shown(overdue_work(&work(&many, &Whose::Everyone, &view), &view))["severity"],
            CRITICAL
        );
        let none = three(all(json!([])), all(json!([])), all(json!([])));
        let item = shown(overdue_work(&work(&none, &Whose::Everyone, &view), &view));
        assert_eq!(item["count"], 0);
        assert!(item.get("severity").is_none());
    }

    #[test]
    fn work_that_was_not_all_read_is_told_as_far_as_it_was() {
        let view = view();
        let cut = |mut walk: Walk<TaskRow>| {
            walk.settle(read_past_the_week(&walk, view.today));
            walk
        };
        // 100 tasks due up to the 27th were read of 300: the days before the 27th are whole.
        let mut rows: Vec<Value> = (0..97)
            .map(|_| task("a", "2026-12-20", None, "full_time"))
            .collect();
        rows.extend([
            task("a", "2026-12-25", None, "full_time"),
            task("a", "2026-12-26", Some("project"), "full_time"),
            task("a", "2026-12-27", None, "full_time"),
        ]);
        let rows: Vec<TaskRow> = rows.into_iter().map(read).collect();
        let long = cut(Walk::first(Some(rows), Some(300), PAGE).unwrap());
        assert!(!long.whole());
        let tasks = three(
            long,
            all(json!([task("b", "2026-12-30", None, "full_time")])),
            all(json!([])),
        );
        let facts = work(&tasks, &Whose::Everyone, &view);
        assert!(facts.covered == Covered::Before(day("2026-12-27")));
        // Everything overdue was read: that number is whole.
        let item = shown(overdue_work(&facts, &view));
        assert_eq!(item["count"], 97);
        assert!(
            item.get("complete").is_none() && item.get("note").is_none(),
            "{item}"
        );
        // Work due is told for the 25th and 26th only, and the rest is said to be left out.
        assert_eq!(
            facts.due,
            BTreeMap::from([(day("2026-12-25"), (1, 0)), (day("2026-12-26"), (0, 1))])
        );
        assert_eq!(
            facts.due_not_whole().unwrap(),
            "Only the first 100 of 300 open tasks of one status were read: one call of this tool \
             sends at most 32 reads. Work due from 2026-12-27 on is left out."
        );

        // Not even all the overdue work was read: a least number.
        let rows: Vec<TaskRow> = (0..100)
            .map(|_| read(task("a", "2026-12-20", None, "full_time")))
            .collect();
        let tasks = three(
            cut(Walk::first(Some(rows), Some(900), PAGE).unwrap()),
            all(json!([])),
            all(json!([])),
        );
        let facts = work(&tasks, &Whose::Everyone, &view);
        let item = shown(overdue_work(&facts, &view));
        assert_eq!(item["at_least"], 100);
        assert!(item.get("count").is_none(), "{item}");
        assert_eq!(item["complete"], false);
        assert_eq!(item["severity"], CRITICAL);
        assert!(facts.due.is_empty());
        assert!(
            facts
                .due_not_whole()
                .unwrap()
                .ends_with("Work due from 2026-12-20 on is left out.")
        );

        // The last day read is today: everything before today is there, today itself is not.
        let mut rows: Vec<TaskRow> = (0..99)
            .map(|_| read(task("a", "2026-12-20", None, "full_time")))
            .collect();
        rows.push(read(task("a", "2026-12-25", None, "full_time")));
        let tasks = three(
            cut(Walk::first(Some(rows), Some(900), PAGE).unwrap()),
            all(json!([])),
            all(json!([])),
        );
        let facts = work(&tasks, &Whose::Everyone, &view);
        assert_eq!(shown(overdue_work(&facts, &view))["count"], 99);
        assert!(facts.due.is_empty());

        // Not every intern of the batch is known: every number is a least number.
        let whole = three(
            all(json!([
                task("a", "2026-12-20", None, "full_time"),
                task("a", "2026-12-26", None, "full_time")
            ])),
            all(json!([])),
            all(json!([])),
        );
        let some = Whose::Interns {
            ids: BTreeSet::from(["a"]),
            not_whole: Some("Only some interns were read.".to_owned()),
        };
        let facts = work(&whole, &some, &view);
        let item = shown(overdue_work(&facts, &view));
        assert_eq!(
            (item["at_least"].clone(), item["note"].clone()),
            (json!(1), json!("Only some interns were read."))
        );
        assert!(facts.due.is_empty());
        assert_eq!(
            facts.due_not_whole().unwrap(),
            "Only some interns were read. Work due is left out."
        );

        // A status that could not be read, or interns that could not: nothing is counted.
        let mut broken = three(all(json!([])), all(json!([])), all(json!([])));
        broken[1] = Some(Err(StaffApiError::Timeout));
        assert!(matches!(
            work_facts(None, &broken, &Whose::Everyone, &view),
            Part::Missing { .. }
        ));
        broken[1] = None;
        assert!(matches!(
            work_facts(None, &broken, &Whose::Everyone, &view),
            Part::Missing { .. }
        ));
        let unknown = Whose::Unknown(StaffApiError::Timeout);
        assert!(matches!(
            work_facts(None, &whole, &unknown, &view),
            Part::Missing { .. }
        ));
        let refused = "This needs the tasks.read permission.".to_owned();
        assert!(matches!(
            work_facts(Some(&refused), &whole, &Whose::Everyone, &view),
            Part::Missing { reason, .. } if reason == refused
        ));
    }

    #[test]
    fn how_far_work_was_read_is_the_least_of_its_three_lists() {
        let (early, late) = (day("2026-12-24"), day("2026-12-28"));
        assert!(Covered::Week.and(Covered::Week) == Covered::Week);
        assert!(Covered::Week.and(Covered::Before(late)) == Covered::Before(late));
        assert!(Covered::Before(late).and(Covered::Before(early)) == Covered::Before(early));
        assert!(Covered::Before(early).and(Covered::Nothing) == Covered::Nothing);
        assert!(Covered::Before(late).day(early) && !Covered::Before(late).day(late));
        assert!(Covered::Before(late).all_before(late) && !Covered::Before(early).all_before(late));
        assert!(Covered::Week.day(late) && Covered::Week.all_before(late));
        assert!(!Covered::Nothing.day(early) && !Covered::Nothing.all_before(early));
    }

    // ---- Hand-ins and onboarding ----

    #[test]
    fn hand_ins_are_the_staff_apis_count_or_counted_here_for_one_batch() {
        let view = view();
        let hand_in = |id: &str, schedule: &str| {
            json!({
                "applicationId": id,
                "submittedOn": "2026-12-19T10:00:00.000Z",
                "application": { "name": id, "email": format!("{id}@example.com"), "schedule": schedule },
                "task": { "title": format!("task of {id}") }
            })
        };
        let rows: Vec<HandInRow> = [
            hand_in("a", "full_time"),
            hand_in("b", "part_time"),
            hand_in("c", "full_time"),
        ]
        .into_iter()
        .map(read)
        .collect();
        // Over every batch: five rows are read for their names, and the total is the number.
        let walk = Walk::first(Some(rows), Some(64), PEOPLE_READ).unwrap();
        let item = shown(hand_ins(&walk, &Whose::Everyone, &view));
        assert_eq!(item["count"], 64);
        assert_eq!(item["severity"], INFO);
        assert_eq!(
            item["people"][0],
            json!({ "application_id": "a", "name": "a", "email": "a@example.com", "submitted_at": "2026-12-19T10:00:00.000Z", "task": "task of a" })
        );
        // For the interns of one batch, or one schedule: the rows are counted here.
        let batch = Whose::Interns {
            ids: BTreeSet::from(["a", "b"]),
            not_whole: None,
        };
        assert_eq!(shown(hand_ins(&walk, &batch, &view))["count"], 2);
        assert_eq!(
            shown(hand_ins(&walk, &Whose::Schedule("part_time"), &view))["count"],
            1
        );
        // When not every row was read, that is a least number.
        let rows: Vec<HandInRow> = (0..100).map(|_| read(hand_in("a", "full_time"))).collect();
        let mut walk = Walk::first(Some(rows), Some(500), PAGE).unwrap();
        walk.settle(false);
        let item = shown(hand_ins(&walk, &batch, &view));
        assert_eq!(
            (item["at_least"].clone(), item["complete"].clone()),
            (json!(100), json!(false))
        );
        assert_eq!(
            item["note"],
            "Only the first 100 of 500 hand-ins waiting for a review were read: one call of this \
             tool sends at most 32 reads."
        );
    }

    #[test]
    fn the_onboarding_queue_names_who_has_waited_longest_only_when_all_of_it_was_read() {
        let view = view();
        let row = |id: &str, submitted: Value, ready: bool| json!({ "applicationId": id, "name": id, "email": format!("{id}@example.com"), "submittedOn": submitted, "ready": ready });
        let queue: OnboardingQueue = read(json!({
            "count": 3,
            "ready": 1,
            "items": [row("b", json!("2026-12-20T07:00:00.000Z"), true), row("c", json!(null), false), row("a", json!("2026-12-18T09:30:00.000Z"), false)]
        }));
        let item = shown(onboarding(&queue, &view).unwrap());
        assert_eq!(
            (item["count"].clone(), item["ready_to_approve"].clone()),
            (json!(3), json!(1))
        );
        assert_eq!(item["severity"], WARNING);
        let names: Vec<&str> = item["people"]
            .as_array()
            .unwrap()
            .iter()
            .map(|person| person["application_id"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            ["a", "b", "c"],
            "first handed in first; without a date last"
        );
        assert_eq!(
            item["people"][0]["submitted_at"],
            "2026-12-18T09:30:00.000Z"
        );
        assert_eq!(item["people"][0]["ready"], false);
        assert!(item["people"][2].get("submitted_at").is_none());

        // A longer queue comes by name, so its first rows are not the longest waiting.
        let queue: OnboardingQueue = read(
            json!({ "count": 140, "ready": 90, "items": [row("a", json!("2026-12-18T09:30:00.000Z"), true)] }),
        );
        let item = shown(onboarding(&queue, &view).unwrap());
        assert_eq!(
            (item["count"].clone(), item["ready_to_approve"].clone()),
            (json!(140), json!(90))
        );
        assert!(item.get("people").is_none(), "{item}");
        assert_eq!(
            item["note"],
            "Nobody is named: the queue holds 140 people and comes by name, so who has waited \
             longest is not known from its first 1."
        );
        // An empty queue is zero; a queue without its numbers or rows is not understood.
        let empty: OnboardingQueue = read(json!({ "count": 0, "ready": 0, "items": [] }));
        assert_eq!(shown(onboarding(&empty, &view).unwrap())["count"], 0);
        for unreadable in [
            json!({ "ready": 0, "items": [] }),
            json!({ "count": 0, "items": [] }),
            json!({ "count": 0, "ready": 0 }),
        ] {
            assert!(
                onboarding(&read(unreadable.clone()), &view).is_none(),
                "{unreadable}"
            );
        }
    }

    // ---- The order of the to-do list ----

    #[test]
    fn what_needs_attention_is_ranked_as_the_dashboard_ranks_it() {
        let view = view();
        let found = |number: u64, severity: &'static str| -> Part<ItemShown> {
            Part::Told(numbered(view.item("", ""), number, None, severity))
        };
        let attention = AttentionShown {
            most_urgent_first: Vec::new(),
            applications_to_review: found(4, INFO),
            ai_reviews_in_progress: found(9, INFO),
            interviews_today: found(2, WARNING),
            selected_without_offer: found(2, WARNING),
            offers_expiring: found(1, CRITICAL),
            onboarding_to_approve: found(0, WARNING),
            hand_ins_to_review: missing("not for this role"),
            overdue_work: Part::Told(numbered(
                view.item("", ""),
                7,
                Some("not whole".to_owned()),
                CRITICAL,
            )),
            interns_finishing: found(9, INFO),
            roles_closing: found(3, WARNING),
        };
        // Critical before warning before info; the larger number first; equals in the
        // dashboard's own order. Nothing found and not available are not in it.
        assert_eq!(
            attention.ranked(),
            [
                "overdue_work",
                "offers_expiring",
                "roles_closing",
                "interviews_today",
                "selected_without_offer",
                "ai_reviews_in_progress",
                "interns_finishing",
                "applications_to_review"
            ]
        );
    }
}
