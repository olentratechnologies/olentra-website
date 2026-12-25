//! The follow-up lists of the Offers, Handbook and Applications pages: `list_followups`.
//!
//! One required argument, `queue`, picks one of seven lists of people who are waiting for
//! something, or whom the team is waiting for. Each queue is one read of the staff API (the
//! handbook queue has two: the handbooks, and one handbook's people). Six of the reads have no
//! pages of their own, so the staff API cuts them (`followups_support`). Two of those hold more
//! people than the queue is about (everyone whose offer expired, told or not; everyone a
//! handbook is for, acknowledged or not): they are read from the start and narrowed here.
//!
//! A row says who, and since when and for how many days they have been waiting where the read
//! tells it. A queue whose read does not tell says so and gives a deadline instead. Rows about
//! onboarding never carry what the form holds: no phone, location, file name or reviewer's note.

use std::collections::BTreeMap;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::Deserialize;

use super::{
    applications::Schedule,
    common::{
        self, Answer, BatchBasis, NamedCount, Needs, Scope, Section, ToolError, ToolResult,
        ToolSpec,
    },
    followups_support::{self as support, Cut, Delivery, EmailShown, Listed, Scanned},
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{Day, Page, keep, shown},
    staff_api::{Call, StaffApiError, WhoAmI},
};

// Each queue is a part of its own: the staff API lists which reads a key may call, and a queue
// whose read is not on that list is unavailable without taking the others with it. All of them
// need the admin role. (`application.list` alone would also answer a role with
// `applications.read`; the approved plan keeps the whole tool for admins, and
// `search_applications` answers that one question for everyone else.)
const OFFER_UNANSWERED: Section = Section {
    name: "offer_unanswered",
    needs: Needs::Admin,
    reads: &["offer.extendable"],
};
const OFFER_EXPIRED_NOT_TOLD: Section = Section {
    name: "offer_expired_not_told",
    needs: Needs::Admin,
    reads: &["offer.expiredNotices"],
};
const ONBOARDING_NOT_SUBMITTED: Section = Section {
    name: "onboarding_not_submitted",
    needs: Needs::Admin,
    reads: &["onboarding.pending"],
};
const ONBOARDING_TO_APPROVE: Section = Section {
    name: "onboarding_to_approve",
    needs: Needs::Admin,
    reads: &["onboarding.reviewQueue"],
};
const HANDBOOK_NOT_ACKNOWLEDGED: Section = Section {
    name: "handbook_not_acknowledged",
    needs: Needs::Admin,
    reads: &["handbook.list", "handbook.tracking"],
};
const APPLICATIONS_NOT_PROCESSED: Section = Section {
    name: "applications_not_processed",
    needs: Needs::Admin,
    reads: &["application.unprocessed"],
};
const SELECTED_WITHOUT_OFFER: Section = Section {
    name: "selected_without_offer",
    needs: Needs::Admin,
    reads: &["application.list"],
};

pub(crate) const LIST_FOLLOWUPS: ToolSpec = ToolSpec {
    name: "list_followups",
    sections: &[
        OFFER_UNANSWERED,
        OFFER_EXPIRED_NOT_TOLD,
        ONBOARDING_NOT_SUBMITTED,
        ONBOARDING_TO_APPROVE,
        HANDBOOK_NOT_ACKNOWLEDGED,
        APPLICATIONS_NOT_PROCESSED,
        SELECTED_WITHOUT_OFFER,
    ],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&LIST_FOLLOWUPS];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// The portal keeps at most 20 handbooks.
const HANDBOOKS_SHOWN: usize = 20;
/// A handbook can name up to 50 batches and 50 roles. This many of each are shown, with the
/// number of the others beside them: the list of handbooks has to fit one answer whole.
const AUDIENCE_SHOWN: usize = 5;
/// A batch's name in the list of handbooks. (Batch names are a word or two.)
const AUDIENCE_NAME_CHARS: usize = 60;
/// An onboarding checklist has up to 10 documents.
const DOCUMENTS_SHOWN: usize = 10;
const FORM_STILL_A_DRAFT: &str = "They joined directly and have not submitted the onboarding form \
    yet. The portal still lets an admin approve them.";
/// Why an onboarding cannot be approved yet: one sentence that can list every document.
const REASON_CHARS: usize = 300;

const NARROW_BY: &str = "Narrow the list with batch or schedule, or ask for a smaller page_size.";
const HANDBOOK_ID_FROM: &str = "Call list_followups with queue handbook_not_acknowledged and no \
    handbook_id to get the handbooks and their ids.";

/// How the three queues whose people may or may not have joined count someone in a batch.
const BATCH_RULE: &str = "Someone who has joined counts in the batch on their intern record, \
    everyone else in the batch their application is in.";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

// `offer.extendable`: every offer that is still `Sent`, with its deadline. What an extension by
// some days would give, and why it could not be given, belong to a change this server cannot
// make and are not read.
keep! {
    struct Extendable {
        items: Vec<ExtendableRow>,
    }
}
keep! {
    struct ExtendableRow {
        application_id: String,
        name: String,
        email: String,
        schedule_id: String,
        start_on: String,
        /// `Open`, or `Expired` once the deadline has passed.
        state: String,
        /// The moment the offer stops taking answers; `null` when it has no deadline.
        expires_on: String,
        last_extended_at: String,
        /// How the "Extended offer" email went.
        delivery: Delivery,
    }
}

// `offer.expiredNotices`: every unanswered offer whose deadline has passed, told or not.
keep! {
    struct ExpiredNotices {
        /// How many of them have not been told and have no email on its way.
        pending: u64,
        items: Vec<ExpiredRow>,
    }
}
keep! {
    struct ExpiredRow {
        application_id: String,
        name: String,
        email: String,
        schedule_id: String,
        expires_on: String,
        start_on: String,
        /// Whether the "Offer expired" email reached them.
        notified: bool,
        /// Set while that email is on its way.
        blocked: String,
        delivery: Delivery,
    }
}

// `onboarding.pending`: accepted, onboarding form not submitted.
keep! {
    struct PendingOnboarding {
        items: Vec<PendingRow>,
    }
}
keep! {
    struct PendingRow {
        application_id: String,
        name: String,
        email: String,
        schedule_id: String,
        start_on: String,
        /// `Not started` or `Draft`.
        onboarding_status: String,
        last_reminder_at: String,
        reminded_recently: bool,
        /// How the "Onboarding reminder" email went.
        delivery: Delivery,
    }
}

// `onboarding.reviewQueue`: onboarding that waits for an admin. The form's own details (phone,
// location, college, skills, the resume) and its documents (file names, reviewers' notes) are
// not read at all; the checklist is not read either.
keep! {
    struct ReviewQueue {
        /// How many of them can be approved now.
        ready: u64,
        items: Vec<ReviewRow>,
    }
}
keep! {
    struct ReviewRow {
        application_id: String,
        name: String,
        email: String,
        schedule_id: String,
        /// The role's name.
        program: String,
        start_on: String,
        /// `formal`, `instant` or `direct`.
        route: String,
        /// True for someone who joined directly and whose documents are still to be signed off.
        joined: bool,
        submitted_on: String,
        /// The names of required documents that were not uploaded.
        missing: Vec<String>,
        /// The ids of uploaded documents nobody has approved yet. Only counted.
        pending_docs: Vec<String>,
        /// Why it cannot be approved yet.
        blocked: String,
        ready: bool,
    }
}

// `handbook.list`: every handbook that reaches the batch and schedule, with how many people it
// is for and how many of them have acknowledged it. Its text is in none of the reads used here.
keep! {
    struct HandbookList {
        items: Vec<HandbookRow>,
    }
}
keep! {
    struct HandbookRow {
        id: String,
        title: String,
        audience: Audience,
        require_ack: bool,
        lock_work: bool,
        /// `Draft`, `Published` or `Archived`.
        status: String,
        version: u64,
        published_at: String,
        audience_count: u64,
        acknowledged_count: u64,
    }
}
keep! {
    /// Who a handbook is for. An empty list means everyone.
    struct Audience {
        batches: Vec<String>,
        schedules: Vec<String>,
        program_ids: Vec<String>,
    }
}

// `handbook.tracking`: everyone one handbook is for, acknowledged or not.
keep! {
    struct Tracking {
        handbook: HandbookRow,
        total: u64,
        /// By status, over everyone the handbook is for in this scope.
        counts: BTreeMap<String, u64>,
        /// How many can be sent a reminder now.
        remindable: u64,
        items: Vec<TrackingRow>,
    }
}
keep! {
    struct TrackingRow {
        application_id: String,
        name: String,
        email: String,
        batch: String,
        schedule_id: String,
        program: String,
        program_id: String,
        /// `Offer accepted`, `Onboarding submitted`, `Active intern` or `Completed`.
        stage: String,
        /// True once the internship is completed: nothing is asked of them any more.
        read_only: bool,
        /// `Not opened`, `Opened`, `Read`, `Acknowledged` or `Needs re-acknowledging`.
        status: String,
        opened_at: String,
        read_at: String,
        invited_at: String,
        reminded_at: String,
        acknowledgement: Acknowledgement,
        /// How the email that asked them to read the handbook went.
        delivery: Delivery,
        reminder_delivery: Delivery,
    }
}
keep! {
    /// The latest acknowledgement. The name the person typed to sign it is not read.
    struct Acknowledgement {
        version: u64,
        at: String,
    }
}

// `application.unprocessed`: still at Applied or Under Review, or rejected and never emailed.
keep! {
    struct Unprocessed {
        unprocessed: u64,
        no_email: u64,
        items: Vec<UnprocessedRow>,
    }
}
keep! {
    struct UnprocessedRow {
        application_id: String,
        name: String,
        email: String,
        schedule_id: String,
        batch: String,
        program: String,
        status: String,
        /// A UTC calendar day.
        applied_on: String,
        /// `unprocessed` or `no-email`.
        group: String,
        /// Set while the rejection email is on its way.
        blocked: String,
        /// How the rejection email went.
        delivery: Delivery,
    }
}

// `application.list`, for people at Selected without an open or accepted offer. Staff get the
// stored application; everything else on it is left out by not being here.
keep! {
    struct SelectedList {
        items: Vec<SelectedRow>,
        total: u64,
    }
}
keep! {
    struct SelectedRow {
        id: String,
        name: String,
        email: String,
        program: String,
        program_id: String,
        schedule: String,
        batch: String,
        applied_on: String,
        /// When the application last changed its status: for these, when it became Selected.
        status_changed_on: String,
    }
}

impl Listed for Extendable {
    type Row = ExtendableRow;

    fn take_rows(&mut self) -> Option<Vec<ExtendableRow>> {
        self.items.take()
    }
}
impl Listed for ExpiredNotices {
    type Row = ExpiredRow;

    fn take_rows(&mut self) -> Option<Vec<ExpiredRow>> {
        self.items.take()
    }
}
impl Listed for PendingOnboarding {
    type Row = PendingRow;

    fn take_rows(&mut self) -> Option<Vec<PendingRow>> {
        self.items.take()
    }
}
impl Listed for ReviewQueue {
    type Row = ReviewRow;

    fn take_rows(&mut self) -> Option<Vec<ReviewRow>> {
        self.items.take()
    }
}
impl Listed for Tracking {
    type Row = TrackingRow;

    fn take_rows(&mut self) -> Option<Vec<TrackingRow>> {
        self.items.take()
    }
}
impl Listed for Unprocessed {
    type Row = UnprocessedRow;

    fn take_rows(&mut self) -> Option<Vec<UnprocessedRow>> {
        self.items.take()
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// One person in a queue. Every queue fills the first four fields; the others are there
    /// where the queue has something to say.
    struct Waiting {
        application_id: String,
        name: String,
        email: String,
        schedule: String,
        batch: String,
        /// The role's name.
        role: String,
        role_id: String,
        /// The application's status.
        status: String,
        /// What this person waits for, in a queue where that differs from row to row.
        waiting_for: &'static str,
        /// The day the wait began, where the read tells it.
        waiting_since_on: Day,
        /// Whole days from that day to today in India.
        waiting_days: i64,

        // An offer.
        /// `Open`, or `Expired` once the deadline has passed.
        offer_state: String,
        /// The moment the offer stops taking answers.
        expires_at: String,
        /// The day in India that moment falls on.
        expires_on: Day,
        days_left: i64,
        days_overdue: i64,
        /// The first day of the internship.
        start_on: String,
        days_until_start: i64,
        days_since_start: i64,
        last_extended_at: String,
        /// How the "Extended offer" email went.
        extension_email: EmailShown,
        /// How the "Offer expired" email went.
        notice_email: EmailShown,

        // Onboarding.
        /// `Not started` or `Draft`.
        onboarding_status: String,
        last_reminder_at: String,
        reminded_in_last_day: bool,
        /// How the latest reminder email went.
        reminder_email: EmailShown,
        /// `formal`, `instant` or `direct`.
        offer_route: String,
        /// True for someone who joined directly and whose documents are still to be signed off.
        already_joined: bool,
        submitted_at: String,
        /// Said when the form is still a draft although an admin could approve it.
        form_not_submitted: &'static str,
        /// Whether an admin can approve it now.
        ready: bool,
        not_ready_because: String,
        /// The names of required documents that were not uploaded.
        missing_documents: Vec<String>,
        /// How many uploaded documents nobody has approved yet.
        documents_to_review: usize,

        // A handbook.
        /// `Offer accepted`, `Onboarding submitted` or `Active intern`.
        stage: String,
        /// `Not opened`, `Opened`, `Read` or `Needs re-acknowledging`.
        handbook_status: String,
        invited_at: String,
        opened_at: String,
        read_at: String,
        /// An earlier version they acknowledged, when a newer one asks for it again.
        last_acknowledged_version: u64,
        last_acknowledged_at: String,
        /// How the email that asked them to read the handbook went.
        invite_email: EmailShown,

        // An application.
        /// The day the application was received (a UTC day).
        applied_on: String,
        /// The moment the application became Selected.
        selected_at: String,
        /// How the rejection email went.
        rejection_email: EmailShown,
        note: String,
    }
}

shown! {
    /// Which queue an answer holds, what its people wait for, and its numbers.
    struct QueueShown {
        name: &'static str,
        /// Who waits for what.
        waiting_for: &'static str,
        /// How many people are waiting in all, in the batch and schedule of the answer.
        waiting: u64,
        /// In place of `waiting` when only part of the list was looked at.
        waiting_at_least: u64,
        /// What `waiting_since_on` counts from, or what a row gives instead.
        since: &'static str,
        /// The order of the rows, which is the staff API's.
        sorted_by: &'static str,
        batch_rule: &'static str,
        /// Unanswered offers whose deadline has passed, told or not.
        expired_unanswered: u64,
        /// How many of those who wait for approval can be approved now.
        ready_to_approve: u64,
        /// Applications nobody has decided on.
        not_decided: u64,
        /// People who were rejected and never got the rejection email.
        rejected_not_emailed: u64,
        /// The handbook the rows are about.
        handbook: HandbookShown,
        /// By handbook status, over everyone the handbook is for.
        statuses: Vec<NamedCount>,
        can_be_reminded_now: u64,
        /// How many people of a list that is narrowed here were read.
        people_checked: u64,
        /// `false` when the list holds more people than were read.
        complete: bool,
        note: String,
        next_step: &'static str,
    }
}

shown! {
    struct HandbookShown {
        handbook_id: String,
        title: String,
        /// `Draft`, `Published` or `Archived`.
        status: String,
        version: u64,
        published_at: String,
        requires_acknowledgement: bool,
        /// Whether an intern's work waits until they have acknowledged it.
        locks_work: bool,
        /// Left out when the handbook is for every batch, schedule or role.
        for_batches: Vec<String>,
        /// How many more batches it names than `for_batches` shows.
        more_batches: usize,
        for_schedules: Vec<String>,
        for_role_ids: Vec<String>,
        more_role_ids: usize,
        /// How many people the handbook is for, in the batch and schedule of the answer.
        audience_count: u64,
        acknowledged_count: u64,
        /// Only for a published handbook that asks for an acknowledgement.
        not_acknowledged_count: u64,
    }
}

/// Whole days from `since` to `today`, and never fewer than none: a clock that is a little
/// ahead does not make someone wait for minus one day.
fn days_between(since: Option<Day>, today: Day) -> Option<i64> {
    since.map(|since| since.days_until(today).max(0))
}

/// A day that lies ahead or behind, as one of two numbers that are never negative:
/// `(days until it, days since it)`.
fn ahead_or_behind(
    day: Option<Day>,
    today: Day,
    passed: Option<bool>,
) -> (Option<i64>, Option<i64>) {
    let Some(day) = day else {
        return (None, None);
    };
    let days = today.days_until(day);
    if passed.unwrap_or(days < 0) {
        (None, Some(days.saturating_neg().max(0)))
    } else {
        (Some(days.max(0)), None)
    }
}

/// The fields every row starts with.
fn person(
    application_id: Option<String>,
    name: Option<String>,
    email: Option<String>,
    schedule: Option<String>,
    scrub: Scrub,
) -> Waiting {
    Waiting {
        application_id: common::id_field(application_id, scrub),
        name: common::text_field(name, 120, scrub),
        email: common::email_field(email, scrub),
        schedule: common::text_field(schedule, 20, scrub),
        ..Waiting::default()
    }
}

impl Waiting {
    fn offer_unanswered(row: ExtendableRow, today: Day, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let expires_on = row.expires_on.as_deref().and_then(Day::of_instant);
        let passed = row.state.as_deref().map(|state| state.trim() == "Expired");
        let (days_left, days_overdue) = ahead_or_behind(expires_on, today, passed);
        Self {
            offer_state: text(row.state, 20),
            expires_at: text(row.expires_on, 40),
            expires_on,
            days_left,
            days_overdue,
            start_on: text(row.start_on, 30),
            last_extended_at: text(row.last_extended_at, 40),
            extension_email: support::shown_email(row.delivery, scrub),
            ..person(
                row.application_id,
                row.name,
                row.email,
                row.schedule_id,
                scrub,
            )
        }
    }

    fn offer_expired(row: ExpiredRow, today: Day, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let expired_on = row.expires_on.as_deref().and_then(Day::of_instant);
        Self {
            waiting_since_on: expired_on,
            waiting_days: days_between(expired_on, today),
            expires_at: text(row.expires_on, 40),
            start_on: text(row.start_on, 30),
            notice_email: support::shown_email(row.delivery, scrub),
            ..person(
                row.application_id,
                row.name,
                row.email,
                row.schedule_id,
                scrub,
            )
        }
    }

    fn onboarding_not_submitted(row: PendingRow, today: Day, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let start = row
            .start_on
            .as_deref()
            .and_then(|day| Day::parse(day.trim()));
        let (days_until_start, days_since_start) = ahead_or_behind(start, today, None);
        Self {
            onboarding_status: text(row.onboarding_status, 40),
            start_on: text(row.start_on, 30),
            days_until_start,
            days_since_start,
            last_reminder_at: text(row.last_reminder_at, 40),
            reminded_in_last_day: row.reminded_recently,
            reminder_email: support::shown_email(row.delivery, scrub),
            ..person(
                row.application_id,
                row.name,
                row.email,
                row.schedule_id,
                scrub,
            )
        }
    }

    fn onboarding_to_approve(row: ReviewRow, today: Day, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let submitted_on = row.submitted_on.as_deref().and_then(Day::of_instant);
        // The portal lets an admin sign off someone who joined directly before they send the form,
        // so "ready" beside a missing form is right and needs saying.
        let form_not_submitted =
            (row.joined == Some(true) && row.ready == Some(true) && submitted_on.is_none())
                .then_some(FORM_STILL_A_DRAFT);
        Self {
            form_not_submitted,
            role: text(row.program, 120),
            start_on: text(row.start_on, 30),
            offer_route: text(row.route, 20),
            already_joined: row.joined,
            submitted_at: text(row.submitted_on, 40),
            waiting_since_on: submitted_on,
            waiting_days: days_between(submitted_on, today),
            ready: row.ready,
            not_ready_because: text(row.blocked, REASON_CHARS),
            missing_documents: row.missing.map(|labels| {
                labels
                    .iter()
                    .filter(|label| !label.trim().is_empty())
                    .take(DOCUMENTS_SHOWN)
                    .map(|label| scrub.text_cut(label.trim(), 80))
                    .collect()
            }),
            // For someone who is not ready the portal can leave the list empty without having
            // looked, so an empty one only says "none" beside ready.
            documents_to_review: row
                .pending_docs
                .map(|documents| documents.len())
                .filter(|waiting| *waiting > 0 || row.ready == Some(true)),
            ..person(
                row.application_id,
                row.name,
                row.email,
                row.schedule_id,
                scrub,
            )
        }
    }

    fn handbook_not_acknowledged(row: TrackingRow, today: Day, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let invited_on = row.invited_at.as_deref().and_then(Day::of_instant);
        let acknowledged = row.acknowledgement.unwrap_or_default();
        Self {
            batch: text(row.batch, 120),
            role: text(row.program, 120),
            role_id: common::id_field(row.program_id, scrub),
            stage: text(row.stage, 40),
            handbook_status: text(row.status, 40),
            invited_at: text(row.invited_at, 40),
            waiting_since_on: invited_on,
            waiting_days: days_between(invited_on, today),
            opened_at: text(row.opened_at, 40),
            read_at: text(row.read_at, 40),
            last_reminder_at: text(row.reminded_at, 40),
            last_acknowledged_version: acknowledged.version,
            last_acknowledged_at: text(acknowledged.at, 40),
            invite_email: support::shown_email(row.delivery, scrub),
            reminder_email: support::shown_email(row.reminder_delivery, scrub),
            ..person(
                row.application_id,
                row.name,
                row.email,
                row.schedule_id,
                scrub,
            )
        }
    }

    fn application_not_processed(row: UnprocessedRow, today: Day, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        // Someone who was rejected is not waiting since the day they applied, and the portal
        // does not say when they were rejected.
        let (waiting_for, applied_on) = match row.group.as_deref().map(str::trim) {
            Some("unprocessed") => (
                Some("a decision on the application"),
                row.applied_on
                    .as_deref()
                    .and_then(|day| Day::parse(day.trim())),
            ),
            Some("no-email") => (Some("the rejection email"), None),
            _ => (None, None),
        };
        Self {
            batch: text(row.batch, 120),
            role: text(row.program, 120),
            status: text(row.status, 40),
            waiting_for,
            waiting_since_on: applied_on,
            waiting_days: days_between(applied_on, today),
            rejection_email: support::shown_email(row.delivery, scrub),
            note: text(row.blocked, REASON_CHARS),
            ..person(
                row.application_id,
                row.name,
                row.email,
                row.schedule_id,
                scrub,
            )
        }
    }

    fn selected_without_offer(row: SelectedRow, today: Day, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let selected_on = row.status_changed_on.as_deref().and_then(Day::of_instant);
        Self {
            batch: text(row.batch, 120),
            role: text(row.program, 120),
            role_id: common::id_field(row.program_id, scrub),
            applied_on: text(row.applied_on, 30),
            selected_at: text(row.status_changed_on, 40),
            waiting_since_on: selected_on,
            waiting_days: days_between(selected_on, today),
            ..person(row.id, row.name, row.email, row.schedule, scrub)
        }
    }
}

impl HandbookShown {
    /// `with_counts`: whether the read counted the people (the list of handbooks does, the
    /// tracking of one handbook says its numbers elsewhere).
    fn from_row(row: HandbookRow, with_counts: bool, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        // The names an audience lists, as many as are shown, and how many more there are.
        let named = |names: Option<Vec<String>>, is_id: bool| {
            let names: Vec<String> = names
                .unwrap_or_default()
                .into_iter()
                .filter(|name| !name.trim().is_empty())
                .collect();
            let more = names.len().saturating_sub(AUDIENCE_SHOWN);
            let shown: Vec<String> = names
                .iter()
                .take(AUDIENCE_SHOWN)
                .map(|name| {
                    if is_id {
                        scrub.id(name.trim())
                    } else {
                        scrub.text_cut(name.trim(), AUDIENCE_NAME_CHARS)
                    }
                })
                .collect();
            (
                (!shown.is_empty()).then_some(shown),
                (more > 0).then_some(more),
            )
        };
        let audience = row.audience.unwrap_or_default();
        let (for_batches, more_batches) = named(audience.batches, false);
        let (for_schedules, _) = named(audience.schedules, false);
        let (for_role_ids, more_role_ids) = named(audience.program_ids, true);
        let asks = row.status.as_deref() == Some("Published") && row.require_ack == Some(true);
        let waiting = match (row.audience_count, row.acknowledged_count) {
            (Some(all), Some(done)) if asks => Some(all.saturating_sub(done)),
            _ => None,
        };
        Self {
            handbook_id: common::id_field(row.id, scrub),
            title: text(row.title, 160),
            status: text(row.status, 20),
            version: row.version,
            published_at: text(row.published_at, 40),
            requires_acknowledgement: row.require_ack,
            locks_work: row.lock_work,
            for_batches,
            more_batches,
            for_schedules,
            for_role_ids,
            more_role_ids,
            audience_count: row.audience_count.filter(|_| with_counts),
            // The portal counts nobody for a handbook that asks for no acknowledgement; that
            // nought is not a count of people who did something.
            acknowledged_count: row
                .acknowledged_count
                .filter(|_| with_counts && row.require_ack == Some(true)),
            not_acknowledged_count: waiting.filter(|_| with_counts),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// The lists there are. (Not a doc comment: a documented variant would turn the plain list of
// names in the schema into alternatives.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum Queue {
    OfferUnanswered,
    OfferExpiredNotTold,
    OnboardingNotSubmitted,
    OnboardingToApprove,
    HandbookNotAcknowledged,
    ApplicationsNotProcessed,
    SelectedWithoutOffer,
}

impl Queue {
    /// The queue's name in `queue` and in the answer, what it needs and what it reads.
    const fn spec(self) -> &'static Section {
        match self {
            Self::OfferUnanswered => &OFFER_UNANSWERED,
            Self::OfferExpiredNotTold => &OFFER_EXPIRED_NOT_TOLD,
            Self::OnboardingNotSubmitted => &ONBOARDING_NOT_SUBMITTED,
            Self::OnboardingToApprove => &ONBOARDING_TO_APPROVE,
            Self::HandbookNotAcknowledged => &HANDBOOK_NOT_ACKNOWLEDGED,
            Self::ApplicationsNotProcessed => &APPLICATIONS_NOT_PROCESSED,
            Self::SelectedWithoutOffer => &SELECTED_WITHOUT_OFFER,
        }
    }

    /// Which batch the queue's read goes by. Someone with an unanswered offer or an undecided
    /// application has not joined, so it is their application's. The onboarding queues and the
    /// handbook go by the intern's own batch once there is one (see [`BATCH_RULE`]); the one
    /// named here is the one nearly everybody in the queue is counted by.
    const fn basis(self) -> BatchBasis {
        match self {
            Self::HandbookNotAcknowledged => BatchBasis::Intern,
            _ => BatchBasis::Application,
        }
    }

    /// Who waits for what.
    const fn waiting_for(self) -> &'static str {
        match self {
            Self::OfferUnanswered => "The person's answer to an offer that was sent to them.",
            Self::OfferExpiredNotTold => {
                "Being told that their offer has closed: its deadline passed without an answer, \
                 and no \"Offer expired\" email has reached them."
            }
            Self::OnboardingNotSubmitted => {
                "The person's onboarding form: they accepted an offer and have not submitted it."
            }
            Self::OnboardingToApprove => "An admin's approval of their onboarding.",
            Self::HandbookNotAcknowledged => "The person's acknowledgement of the handbook.",
            Self::ApplicationsNotProcessed => {
                "A decision on the application; or, for someone who was rejected, the rejection \
                 email they never got. Each row says which."
            }
            Self::SelectedWithoutOffer => {
                "An offer: the application is at Selected, with no accepted offer and no \
                 unanswered one, not even one past its deadline (that is in offer_unanswered)."
            }
        }
    }

    /// What `waiting_since_on` counts from, or what a row gives instead.
    const fn since(self) -> &'static str {
        match self {
            Self::OfferUnanswered => {
                "This list does not say when an offer was sent. A row gives the offer's deadline \
                 instead: expires_at, with days_left while it is Open and days_overdue once it \
                 is Expired."
            }
            Self::OfferExpiredNotTold => {
                "waiting_since_on is the day in India on which the offer's deadline passed."
            }
            Self::OnboardingNotSubmitted => {
                "This list does not say when the offer was accepted. A row gives the first day \
                 of the internship instead: start_on, with days_until_start or \
                 days_since_start."
            }
            Self::OnboardingToApprove => {
                "waiting_since_on is the day in India on which the onboarding form was submitted."
            }
            Self::HandbookNotAcknowledged => {
                "waiting_since_on is the day in India on which the person was asked to \
                 acknowledge this version of the handbook."
            }
            Self::ApplicationsNotProcessed => {
                "waiting_since_on is the day the application was received (a UTC day). For \
                 someone who waits for the rejection email, the portal does not say since when."
            }
            Self::SelectedWithoutOffer => {
                "waiting_since_on is the day in India on which the application became Selected."
            }
        }
    }

    /// The order the staff API lists the queue's people in.
    const fn sorted_by(self) -> &'static str {
        match self {
            Self::OfferUnanswered
            | Self::OnboardingNotSubmitted
            | Self::OnboardingToApprove
            | Self::HandbookNotAcknowledged => "name",
            Self::OfferExpiredNotTold => "the offer's deadline, the latest first",
            Self::ApplicationsNotProcessed | Self::SelectedWithoutOffer => {
                "the day the application was received, the earliest first"
            }
        }
    }

    /// The start of every answer's `queue` block.
    fn shown(self) -> QueueShown {
        QueueShown {
            name: Some(self.spec().name),
            waiting_for: Some(self.waiting_for()),
            since: Some(self.since()),
            sorted_by: Some(self.sorted_by()),
            batch_rule: matches!(
                self,
                Self::OnboardingNotSubmitted
                    | Self::OnboardingToApprove
                    | Self::HandbookNotAcknowledged
            )
            .then_some(BATCH_RULE),
            ..QueueShown::default()
        }
    }
}

/// The arguments of `list_followups`. The comments are what an AI model reads.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListFollowupsArgs {
    /// Which list to return. offer_unanswered: people who were sent an offer and have not
    /// answered it; each row says whether the offer is still Open or its deadline has passed
    /// (Expired). offer_expired_not_told: people whose offer's deadline passed unanswered and
    /// whom no "Offer expired" email has told (none was sent, or it failed).
    /// onboarding_not_submitted: people who accepted an offer and have not submitted their
    /// onboarding form. onboarding_to_approve: people whose onboarding waits for an admin's
    /// approval, with whether it is ready and which documents are missing.
    /// handbook_not_acknowledged: people who still have to acknowledge one handbook; give
    /// handbook_id, or leave it out to get the handbooks with how many people each still waits
    /// for. applications_not_processed: applications still at Applied or Under Review, and
    /// people who were rejected but never got the rejection email. selected_without_offer:
    /// people at Selected with no accepted offer and no unanswered one, even past its deadline.
    pub queue: Queue,
    /// Only people in this batch, by its name (for example "Batch 2"), or "all" for every
    /// batch. Left out: the current batch, the one new applications go to (it may hold no
    /// interns yet; the answer then names the other batches). Someone who has joined counts in
    /// the batch on their intern record, everyone else in the batch their application is in.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// Only full-time or only part-time people.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// Only with queue handbook_not_acknowledged: the handbook whose people to list, by the
    /// handbook_id that the same queue returns when this is left out. It starts with "HBK-".
    /// The batch still applies: pass batch "all" for everyone the handbook is for.
    #[serde(default)]
    #[schemars(with = "String")]
    pub handbook_id: Option<String>,
    /// Which page, from 1. Left out: 1. The list of handbooks is not paged.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100000))]
    pub page: Option<u32>,
    /// Rows per page, 1 to 50. Left out: 25.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 50))]
    pub page_size: Option<u32>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

#[tool_router(router = tool_router_followups, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "list_followups",
        title = "Who is still waiting on what",
        description = "Offers page: its follow-up lists, and those of the Handbook and \
            Applications pages. Returns one queue per call: what its people wait for, how many \
            are waiting in all, and one row per person (application_id, name, email, schedule, \
            waiting_since_on and waiting_days where the portal tells them, and the queue's own \
            state and dates). The required queue is one of: offer_unanswered (sent an offer, no \
            answer yet), offer_expired_not_told (the deadline passed and nobody told them), \
            onboarding_not_submitted (accepted, onboarding form not submitted), \
            onboarding_to_approve (onboarding waits for an admin), handbook_not_acknowledged \
            (give handbook_id; without it, the handbooks and their counts), \
            applications_not_processed (still Applied or Under Review, or rejected and never \
            emailed), selected_without_offer. Without batch it lists the current batch. It \
            never returns phone numbers, locations, file names or notes, and does not say \
            whether an offer can be extended. Needs the admin role.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_followups(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<ListFollowupsArgs>,
    ) -> CallToolResult {
        common::finished(followups(&ctx, args).await)
    }
}

async fn followups(ctx: &Ctx, args: ListFollowupsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let queue = args.queue;
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let handbook_id = support::prefixed_id_arg(
        "handbook_id",
        args.handbook_id,
        "HBK-",
        "a handbook id",
        HANDBOOK_ID_FROM,
    )?;
    if handbook_id.is_some() && queue != Queue::HandbookNotAcknowledged {
        return Err(ToolError::invalid(
            "handbook_id only goes with queue handbook_not_acknowledged. Leave it out for any \
             other queue.",
        ));
    }
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let section = queue.spec();
    if let Some(reason) = section.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(section.name, reason)
            .finish(ctx));
    }

    // Every queue is a list to browse: without a batch it is the current one, as on the
    // dashboard. A handbook_id picks the handbook, not a person, and changes nothing about that.
    let schedule = args.schedule.map(Schedule::as_stored);
    let scope = Scope::for_batch(ctx, &who, batch, false, queue.basis())
        .await?
        .with_schedule(schedule);
    let asked = Asked {
        ctx,
        who: &who,
        queue,
        scope,
        schedule,
        page,
        page_size,
    };
    match (queue, handbook_id) {
        (Queue::OfferUnanswered, _) => asked.offer_unanswered().await,
        (Queue::OfferExpiredNotTold, _) => asked.offer_expired_not_told().await,
        (Queue::OnboardingNotSubmitted, _) => asked.onboarding_not_submitted().await,
        (Queue::OnboardingToApprove, _) => asked.onboarding_to_approve().await,
        (Queue::HandbookNotAcknowledged, None) => asked.handbooks().await,
        (Queue::HandbookNotAcknowledged, Some(id)) => asked.handbook_not_acknowledged(&id).await,
        (Queue::ApplicationsNotProcessed, _) => asked.applications_not_processed().await,
        (Queue::SelectedWithoutOffer, _) => asked.selected_without_offer().await,
    }
}

/// What a call asked for, once its arguments are checked and its scope is known.
struct Asked<'a> {
    ctx: &'a Ctx,
    who: &'a WhoAmI,
    queue: Queue,
    scope: Scope,
    schedule: Option<&'static str>,
    page: u64,
    page_size: u64,
}

fn too_large(failure: StaffApiError) -> ToolError {
    support::list_failure(failure, NARROW_BY)
}

/// What is said when a list that is narrowed here was longer than what is read of it.
fn checked_in_part(checked: u64, in_list: u64, what: &str) -> String {
    format!(
        "Only the first {checked} of the {in_list} {what} were checked, so people who are \
         waiting may be missing from the rows. Narrow the list with batch or schedule."
    )
}

impl Asked<'_> {
    /// `method` with the batch and the schedule of the call.
    fn read(&self, method: &'static str) -> Call {
        Call::new(method)
            .param_if("batch", self.scope.batch())
            .param_if("schedule", self.schedule)
    }

    /// The page asked for of a list that is shown as it is: one read.
    async fn page_of<T: Listed>(&self, call: Call) -> Result<Cut<T>, ToolError> {
        let (call, offset) = support::page_call(call, self.page, self.page_size);
        let reply = self.ctx.call::<T>(call).await.map_err(too_large)?;
        Ok(support::cut(reply, offset, self.page_size)?)
    }

    /// A list from its start, to be narrowed here.
    async fn all_of<T: Listed>(&self, call: Call) -> Result<Scanned<T>, StaffApiError> {
        let first = self.ctx.call::<T>(support::first_slice(&call)).await?;
        support::scanned(self.ctx, &call, first).await
    }

    /// The rows of a list that was narrowed here which are on the page asked for.
    fn on_page<R>(&self, rows: Vec<R>) -> impl Iterator<Item = R> + use<R> {
        let skip = usize::try_from(self.page.saturating_sub(1).saturating_mul(self.page_size))
            .unwrap_or(usize::MAX);
        let take = usize::try_from(self.page_size).unwrap_or(usize::MAX);
        rows.into_iter().skip(skip).take(take)
    }

    /// The answer: the rows under the queue's name, and the queue's block beside them. With
    /// nobody waiting (`nothing`), the scope names the other batches.
    async fn answer(
        mut self,
        rows: impl IntoIterator<Item = Waiting>,
        total: u64,
        nothing: bool,
        queue: QueueShown,
    ) -> ToolResult {
        if nothing {
            self.scope.nothing_found(self.ctx).await?;
        }
        Ok(Answer::new(self.scope)
            .rows(
                self.queue.spec().name,
                rows,
                Page::new(self.page, self.page_size, total),
            )
            .section("queue", queue)
            .narrow_by(NARROW_BY)
            .finish(self.ctx))
    }

    async fn offer_unanswered(self) -> ToolResult {
        let list = self
            .page_of::<Extendable>(self.read("offer.extendable"))
            .await?;
        let (scrub, today) = (Scrub::masking_phones(), self.who.today);
        let rows: Vec<Waiting> = list
            .rows
            .into_iter()
            .map(|row| Waiting::offer_unanswered(row, today, scrub))
            .collect();
        let queue = QueueShown {
            waiting: Some(list.total),
            ..self.queue.shown()
        };
        self.answer(rows, list.total, list.total == 0, queue).await
    }

    async fn offer_expired_not_told(self) -> ToolResult {
        // The read lists everyone whose offer expired. The queue is those of them who have not
        // been told and have no email on its way, which is what the portal counts as "pending".
        let list = self
            .all_of::<ExpiredNotices>(self.read("offer.expiredNotices"))
            .await
            .map_err(too_large)?;
        let (scrub, today) = (Scrub::masking_phones(), self.who.today);
        let not_told: Vec<ExpiredRow> = list
            .rows
            .into_iter()
            .filter(|row| {
                let on_its_way = row
                    .blocked
                    .as_deref()
                    .is_some_and(|blocked| !blocked.trim().is_empty());
                row.notified != Some(true) && !on_its_way
            })
            .collect();
        let found = u64::try_from(not_told.len()).unwrap_or(u64::MAX);
        // Of a list that was read whole, the people found are the people waiting. Of a longer
        // one only the portal's own count covers everybody.
        let waiting = if list.complete {
            Some(found)
        } else {
            list.reply.pending
        };
        let rows: Vec<Waiting> = self
            .on_page(not_told)
            .map(|row| Waiting::offer_expired(row, today, scrub))
            .collect();
        let queue = QueueShown {
            waiting,
            expired_unanswered: Some(list.in_list),
            people_checked: Some(list.checked),
            complete: Some(list.complete),
            note: (!list.complete)
                .then(|| checked_in_part(list.checked, list.in_list, "expired offers")),
            ..self.queue.shown()
        };
        let nothing = waiting == Some(0);
        self.answer(rows, found, nothing, queue).await
    }

    async fn onboarding_not_submitted(self) -> ToolResult {
        let list = self
            .page_of::<PendingOnboarding>(self.read("onboarding.pending"))
            .await?;
        let (scrub, today) = (Scrub::masking_phones(), self.who.today);
        let rows: Vec<Waiting> = list
            .rows
            .into_iter()
            .map(|row| Waiting::onboarding_not_submitted(row, today, scrub))
            .collect();
        let queue = QueueShown {
            waiting: Some(list.total),
            ..self.queue.shown()
        };
        self.answer(rows, list.total, list.total == 0, queue).await
    }

    async fn onboarding_to_approve(self) -> ToolResult {
        let list = self
            .page_of::<ReviewQueue>(self.read("onboarding.reviewQueue"))
            .await?;
        let (scrub, today) = (Scrub::masking_phones(), self.who.today);
        let rows: Vec<Waiting> = list
            .rows
            .into_iter()
            .map(|row| Waiting::onboarding_to_approve(row, today, scrub))
            .collect();
        let queue = QueueShown {
            waiting: Some(list.total),
            ready_to_approve: list.reply.ready,
            ..self.queue.shown()
        };
        self.answer(rows, list.total, list.total == 0, queue).await
    }

    /// The handbook queue without a handbook: which handbooks there are, and how many people
    /// each still waits for. Nobody's handbook is guessed.
    async fn handbooks(mut self) -> ToolResult {
        let list = self
            .ctx
            .call::<HandbookList>(self.read("handbook.list"))
            .await
            .map_err(too_large)?
            .data;
        let rows = common::required(list.items)?;
        let scrub = Scrub::masking_phones();
        // Nobody in this batch is asked to read anything: the people are in another one.
        if rows.iter().all(|row| row.audience_count == Some(0)) {
            self.scope.nothing_found(self.ctx).await?;
        }
        let more = rows.len().saturating_sub(HANDBOOKS_SHOWN);
        let handbooks: Vec<HandbookShown> = rows
            .into_iter()
            .take(HANDBOOKS_SHOWN)
            .map(|row| HandbookShown::from_row(row, true, scrub))
            .collect();
        let queue = QueueShown {
            // The handbooks come in the order they were created; people are not listed.
            sorted_by: None,
            note: (more > 0).then(|| format!("{more} more handbooks are not shown.")),
            next_step: Some(
                "Call again with the handbook_id of one handbook to get the people who have \
                 not acknowledged it. A handbook that names no batches, schedules or roles is \
                 for everyone.",
            ),
            ..self.queue.shown()
        };
        Ok(Answer::new(self.scope)
            .section("handbooks", handbooks)
            .section("queue", queue)
            .narrow_by("Narrow the list with batch or schedule.")
            .shortening_long_texts()
            .finish(self.ctx))
    }

    async fn handbook_not_acknowledged(self, handbook_id: &str) -> ToolResult {
        let call = self.read("handbook.tracking").param("id", handbook_id);
        let list = self.all_of::<Tracking>(call).await.map_err(|failure| {
            let not_found = failure.status() == Some(404);
            let error = too_large(failure);
            if not_found {
                error.and(HANDBOOK_ID_FROM)
            } else {
                error
            }
        })?;
        let (scrub, today) = (Scrub::masking_phones(), self.who.today);
        // Whether anybody is asked at all is the handbook's own business, and is never guessed.
        let handbook = common::required(list.reply.handbook)?;
        let status = common::required(handbook.status.clone())?;
        let asks = common::required(handbook.require_ack)?;
        let published = status.trim() == "Published";
        // The read lists everyone the handbook is for. The queue is those of them who still
        // have to acknowledge it: not those who have, and not those whose internship is over.
        let waiting: Vec<TrackingRow> = if published && asks {
            list.rows
                .into_iter()
                .filter(|row| {
                    let acknowledged = row.status.as_deref().map(str::trim) == Some("Acknowledged");
                    !acknowledged && row.read_only != Some(true)
                })
                .collect()
        } else {
            Vec::new()
        };
        let found = u64::try_from(waiting.len()).unwrap_or(u64::MAX);
        let rows: Vec<Waiting> = self
            .on_page(waiting)
            .map(|row| Waiting::handbook_not_acknowledged(row, today, scrub))
            .collect();
        let note = if !published {
            Some(format!(
                "This handbook is not published (its status is {}), so nobody is asked to \
                 acknowledge it.",
                scrub.text_cut(status.trim(), 20)
            ))
        } else if !asks {
            Some(
                "This handbook does not ask for an acknowledgement, so nobody is waiting."
                    .to_owned(),
            )
        } else if !list.complete {
            Some(checked_in_part(
                list.checked,
                list.in_list,
                "people this handbook is for",
            ))
        } else {
            None
        };
        let queue = QueueShown {
            // Of a list that was read in part, note says how many were looked at.
            waiting: Some(found).filter(|_| list.complete),
            waiting_at_least: Some(found).filter(|_| !list.complete),
            handbook: Some(HandbookShown::from_row(handbook, false, scrub)),
            statuses: list
                .reply
                .counts
                .map(|counts| common::named_counts(counts, scrub)),
            can_be_reminded_now: list.reply.remindable,
            people_checked: Some(list.checked),
            complete: Some(list.complete),
            note,
            ..self.queue.shown()
        };
        // Nobody the handbook is for is in this batch: they may be in another one.
        let nothing = list.in_list == 0;
        self.answer(rows, found, nothing, queue).await
    }

    async fn applications_not_processed(self) -> ToolResult {
        let list = self
            .page_of::<Unprocessed>(self.read("application.unprocessed"))
            .await?;
        let (scrub, today) = (Scrub::masking_phones(), self.who.today);
        let rows: Vec<Waiting> = list
            .rows
            .into_iter()
            .map(|row| Waiting::application_not_processed(row, today, scrub))
            .collect();
        let queue = QueueShown {
            waiting: Some(list.total),
            not_decided: list.reply.unprocessed,
            rejected_not_emailed: list.reply.no_email,
            ..self.queue.shown()
        };
        self.answer(rows, list.total, list.total == 0, queue).await
    }

    async fn selected_without_offer(self) -> ToolResult {
        // The Applications page's own rule for "still needs an offer", with the longest in the
        // pipeline first. This read has pages of its own.
        let call = self
            .read("application.list")
            .param("page", self.page)
            .param("pageSize", self.page_size)
            .param("status", "Selected")
            .param("withoutOffer", true)
            .param("sortField", "appliedOn")
            .param("sortDirection", "asc");
        let list = self
            .ctx
            .call::<SelectedList>(call)
            .await
            .map_err(too_large)?
            .data;
        let found = common::required(list.items)?;
        let total = common::required(list.total)?;
        let (scrub, today) = (Scrub::masking_phones(), self.who.today);
        let rows: Vec<Waiting> = found
            .into_iter()
            .map(|row| Waiting::selected_without_offer(row, today, scrub))
            .collect();
        let queue = QueueShown {
            waiting: Some(total),
            ..self.queue.shown()
        };
        self.answer(rows, total, total == 0, queue).await
    }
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
    use crate::shape;

    const EXTENDABLE: &str = include_str!("../../tests/fixtures/followups__offer_extendable.json");
    const EXPIRED: &str =
        include_str!("../../tests/fixtures/followups__offer_expired_notices.json");
    const PENDING: &str = include_str!("../../tests/fixtures/followups__onboarding_pending.json");
    const REVIEW_QUEUE: &str =
        include_str!("../../tests/fixtures/followups__onboarding_review_queue.json");
    const HANDBOOKS: &str = include_str!("../../tests/fixtures/followups__handbook_list.json");
    const TRACKING: &str = include_str!("../../tests/fixtures/followups__handbook_tracking.json");
    const UNPROCESSED: &str =
        include_str!("../../tests/fixtures/followups__application_unprocessed.json");
    const SELECTED: &str = include_str!("../../tests/fixtures/followups__application_list.json");

    fn today() -> Day {
        Day::parse("2026-12-25").unwrap()
    }

    fn shown(row: Waiting) -> Value {
        serde_json::to_value(row).unwrap()
    }

    fn names(value: &Value) -> Vec<&str> {
        let mut names: Vec<&str> = value
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        names.sort_unstable();
        names
    }

    #[test]
    fn every_keep_list_reads_whatever_it_is_sent() {
        shape::assert_tolerant::<Extendable>(EXTENDABLE);
        shape::assert_tolerant::<ExpiredNotices>(EXPIRED);
        shape::assert_tolerant::<PendingOnboarding>(PENDING);
        shape::assert_tolerant::<ReviewQueue>(REVIEW_QUEUE);
        shape::assert_tolerant::<HandbookList>(HANDBOOKS);
        shape::assert_tolerant::<Tracking>(TRACKING);
        shape::assert_tolerant::<Unprocessed>(UNPROCESSED);
        shape::assert_tolerant::<SelectedList>(SELECTED);
    }

    #[test]
    fn every_queue_has_a_name_of_its_own_and_is_in_the_tools_list() {
        let queues = [
            (Queue::OfferUnanswered, "offer_unanswered"),
            (Queue::OfferExpiredNotTold, "offer_expired_not_told"),
            (Queue::OnboardingNotSubmitted, "onboarding_not_submitted"),
            (Queue::OnboardingToApprove, "onboarding_to_approve"),
            (Queue::HandbookNotAcknowledged, "handbook_not_acknowledged"),
            (
                Queue::ApplicationsNotProcessed,
                "applications_not_processed",
            ),
            (Queue::SelectedWithoutOffer, "selected_without_offer"),
        ];
        assert_eq!(LIST_FOLLOWUPS.sections.len(), queues.len());
        for (queue, name) in queues {
            // The name a caller sends is the name of the queue's part of the answer.
            let sent: Queue = serde_json::from_value(json!(name)).unwrap();
            assert!(sent == queue, "{name}");
            assert_eq!(queue.spec().name, name);
            assert!(
                LIST_FOLLOWUPS
                    .sections
                    .iter()
                    .any(|section| section.name == name),
                "{name}"
            );
            assert_eq!(queue.spec().needs, Needs::Admin, "{name}");
            assert!(!queue.spec().reads.is_empty(), "{name}");
            let block = serde_json::to_value(queue.shown()).unwrap();
            assert_eq!(block["name"], name);
            assert!(
                block["waiting_for"]
                    .as_str()
                    .is_some_and(|text| text.ends_with('.'))
            );
            assert!(
                block["since"]
                    .as_str()
                    .is_some_and(|text| text.ends_with('.'))
            );
        }
        for wrong in ["offers_unanswered", "Offer unanswered", "all", ""] {
            assert!(
                serde_json::from_value::<Queue>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
    }

    #[test]
    fn an_unanswered_offer_says_how_long_until_or_since_its_deadline() {
        let list: Extendable = serde_json::from_str(EXTENDABLE).unwrap();
        let rows: Vec<Value> = list
            .items
            .unwrap()
            .into_iter()
            .map(|row| {
                shown(Waiting::offer_unanswered(
                    row,
                    today(),
                    Scrub::masking_phones(),
                ))
            })
            .collect();
        assert_eq!(
            names(&rows[0]),
            [
                "application_id",
                "days_left",
                "email",
                "expires_at",
                "expires_on",
                "name",
                "offer_state",
                "schedule",
                "start_on"
            ]
        );
        // 23:59:59 on the 28th in India is 18:29:59 UTC: three days from the 25th.
        assert_eq!(rows[0]["expires_at"], "2026-12-28T18:29:59.000Z");
        assert_eq!(rows[0]["expires_on"], "2026-12-28");
        assert_eq!(rows[0]["days_left"], 3);
        // Past its deadline: days overdue, and never both numbers.
        assert_eq!(rows[1]["offer_state"], "Expired");
        assert_eq!(rows[1]["days_overdue"], 5);
        assert!(rows[1].get("days_left").is_none());
        // An offer without a deadline has no day and no count, and nothing is made up for it.
        let open_ended = rows
            .iter()
            .find(|row| row.get("expires_at").is_none())
            .unwrap();
        for absent in ["expires_on", "days_left", "days_overdue"] {
            assert!(open_ended.get(absent).is_none(), "{absent}: {open_ended}");
        }
        assert_eq!(open_ended["offer_state"], "Open");
    }

    #[test]
    fn a_day_ahead_or_behind_is_one_of_two_numbers_and_never_negative() {
        let day = |text: &str| Day::parse(text);
        assert_eq!(ahead_or_behind(None, today(), None), (None, None));
        assert_eq!(
            ahead_or_behind(day("2026-12-25"), today(), None),
            (Some(0), None)
        );
        assert_eq!(
            ahead_or_behind(day("2027-01-11"), today(), None),
            (Some(17), None)
        );
        assert_eq!(
            ahead_or_behind(day("2026-12-21"), today(), None),
            (None, Some(4))
        );
        // What the portal says about the deadline wins over the calendar: around midnight the
        // two can differ by a day, and the count is then nought, not minus one.
        assert_eq!(
            ahead_or_behind(day("2026-12-25"), today(), Some(true)),
            (None, Some(0))
        );
        assert_eq!(
            ahead_or_behind(day("2026-12-24"), today(), Some(false)),
            (Some(0), None)
        );
        assert_eq!(days_between(day("2026-12-26"), today()), Some(0));
        assert_eq!(days_between(day("2026-12-01"), today()), Some(24));
        assert_eq!(days_between(None, today()), None);
    }

    #[test]
    fn an_onboarding_row_keeps_nothing_of_the_form_or_its_documents() {
        let list: ReviewQueue = serde_json::from_str(REVIEW_QUEUE).unwrap();
        let rows: Vec<Value> = list
            .items
            .unwrap()
            .into_iter()
            .map(|row| {
                shown(Waiting::onboarding_to_approve(
                    row,
                    today(),
                    Scrub::masking_phones(),
                ))
            })
            .collect();
        assert_eq!(
            names(&rows[0]),
            [
                "already_joined",
                "application_id",
                "documents_to_review",
                "email",
                "missing_documents",
                "name",
                "offer_route",
                "ready",
                "role",
                "schedule",
                "start_on",
                "submitted_at",
                "waiting_days",
                "waiting_since_on"
            ]
        );
        // The form's details and its documents are not read, so nothing of them can be shown:
        // no phone, location, college, skill, file name or reviewer's note.
        let all = serde_json::to_string(&rows).unwrap();
        for never in ["CANARY", "\"details\"", "\"documents\"", ".pdf"] {
            assert!(!all.contains(never), "{never}: {all}");
        }
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let scrub = Scrub::masking_phones();
        let bare = json!({ "applicationId": "OL-1", "name": "Asha Verma" });
        let expected = json!({ "application_id": "OL-1", "name": "Asha Verma" });
        assert_eq!(
            shown(Waiting::offer_unanswered(
                serde_json::from_value(bare.clone()).unwrap(),
                today(),
                scrub
            )),
            expected
        );
        assert_eq!(
            shown(Waiting::offer_expired(
                serde_json::from_value(bare.clone()).unwrap(),
                today(),
                scrub
            )),
            expected
        );
        assert_eq!(
            shown(Waiting::onboarding_not_submitted(
                serde_json::from_value(bare.clone()).unwrap(),
                today(),
                scrub
            )),
            expected
        );
        assert_eq!(
            shown(Waiting::onboarding_to_approve(
                serde_json::from_value(bare.clone()).unwrap(),
                today(),
                scrub
            )),
            expected,
            "no \"ready: false\", no empty list of missing documents"
        );
        assert_eq!(
            shown(Waiting::handbook_not_acknowledged(
                serde_json::from_value(bare.clone()).unwrap(),
                today(),
                scrub
            )),
            expected
        );
        assert_eq!(
            shown(Waiting::application_not_processed(
                serde_json::from_value(bare).unwrap(),
                today(),
                scrub
            )),
            expected,
            "a row that does not say which group it is in does not say what it waits for"
        );
        assert_eq!(
            shown(Waiting::selected_without_offer(
                serde_json::from_value(json!({ "id": "OL-1", "name": "Asha Verma" })).unwrap(),
                today(),
                scrub
            )),
            expected
        );
        // A handbook the read said next to nothing about.
        assert_eq!(
            serde_json::to_value(HandbookShown::from_row(
                serde_json::from_value(json!({ "id": "HBK-1" })).unwrap(),
                true,
                scrub
            ))
            .unwrap(),
            json!({ "handbook_id": "HBK-1" })
        );
    }

    #[test]
    fn a_handbook_counts_who_is_still_asked_only_when_it_asks() {
        let scrub = Scrub::masking_phones();
        let list: HandbookList = serde_json::from_str(HANDBOOKS).unwrap();
        let rows: Vec<Value> = list
            .items
            .unwrap()
            .into_iter()
            .map(|row| serde_json::to_value(HandbookShown::from_row(row, true, scrub)).unwrap())
            .collect();
        assert_eq!(rows[0]["not_acknowledged_count"], 5, "16 people, 11 done");
        assert!(rows[0].get("for_batches").is_none(), "for everyone");
        assert_eq!(rows[1]["for_batches"], json!(["Batch 1"]));
        assert_eq!(rows[1]["for_schedules"], json!(["part_time"]));
        assert_eq!(rows[1]["for_role_ids"], json!(["software-engineer"]));
        assert_eq!(rows[1]["not_acknowledged_count"], 0);
        // One that asks for no acknowledgement, and one that is not published: nobody waits.
        for row in &rows[2..] {
            assert!(row.get("not_acknowledged_count").is_none(), "{row}");
        }
        // The handbook of a tracking read has no counts of its own to show.
        let tracking: Tracking = serde_json::from_str(TRACKING).unwrap();
        let handbook = serde_json::to_value(HandbookShown::from_row(
            tracking.handbook.unwrap(),
            false,
            scrub,
        ))
        .unwrap();
        assert_eq!(
            names(&handbook),
            [
                "handbook_id",
                "locks_work",
                "published_at",
                "requires_acknowledgement",
                "status",
                "title",
                "version"
            ]
        );
    }
}
