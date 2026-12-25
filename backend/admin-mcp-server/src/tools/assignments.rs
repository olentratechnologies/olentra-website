//! The Public assignments page: `list_assignment_submissions`.
//!
//! Three views, by what the caller asks for:
//!
//! - The list of hand-ins (`publicAssignment.submissions`): one row per person and assignment.
//!   The read has no pages and only three filters of its own (assignment, batch, schedule), so
//!   the staff API cuts it (`followups_support`). A plain page is one read. A status, a
//!   decision, a search, a least AI score or another order is applied here, over the newest
//!   rows of the scope, and the answer says when that was not all of them. The counts beside
//!   the rows are the staff API's own and always cover the whole scope.
//! - One person's hand-ins in full (`publicAssignment.forApplication`, then the AI's view of
//!   each with `publicAssignment.aiReview`), with `application_id`.
//! - The assignments themselves (`publicAssignment.list`), for admins, as the section
//!   `assignments`.
//!
//! What is never shown is what `get_applicant` never shows of a hand-in either: the brief, the
//! checklist and the text of the scoring criteria, what the reviewer wrote, the AI's concerns
//! (the first of them can name another applicant), and whom a "possible copy" is of. Only the
//! share of identical files stays. The applicant's profile links and resume scores that ride on
//! every row belong to other tools.
//!
//! A link someone handed in is shown by its site in the list, and whole (after the link check)
//! for one person or when the caller asks for it.

use std::{cmp::Ordering, collections::BTreeMap};

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    applications::{Schedule, SortDirection},
    common::{
        self, Answer, BatchBasis, IdKind, NamedCount, Needs, Read, Scope, Section, ToolError,
        ToolResult, ToolSpec, UNREADABLE,
    },
    followups_support::{self as support, Delivery, EmailShown, Listed},
};
use crate::{
    ctx::Ctx,
    scrub::{self, Scrub},
    server::AdminMcp,
    shape::{Page, Tolerant, keep, shown},
    staff_api::{Call, WhoAmI},
};

/// The hand-ins. `publicAssignment.submissions` needs `applications.read`.
const HAND_INS: Section = Section {
    name: "hand_ins",
    needs: Needs::All(&["applications.read"]),
    reads: &["publicAssignment.submissions"],
};
/// One person's hand-ins are the same part of the answer, from another read.
const ONE_PERSON: Section = Section {
    name: "hand_ins",
    needs: Needs::All(&["applications.read"]),
    reads: &["publicAssignment.forApplication"],
};
/// The assignments themselves. Setting them up is an admin's work, and so is reading them.
const ASSIGNMENTS: Section = Section {
    name: "assignments",
    needs: Needs::Admin,
    reads: &["publicAssignment.list"],
};

pub(crate) const LIST_ASSIGNMENT_SUBMISSIONS: ToolSpec = ToolSpec {
    name: "list_assignment_submissions",
    sections: &[HAND_INS, ASSIGNMENTS],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&LIST_ASSIGNMENT_SUBMISSIONS];

const DEFAULT_PAGE_SIZE: u32 = 25;
/// A row of someone who handed in and was reviewed takes a little over a kilobyte, so forty of
/// them are what one answer holds.
const LARGEST_PAGE_SIZE: u32 = 40;
/// The search is done here; the length is the one every other search of this server takes.
const SEARCH_MAX_CHARS: usize = 120;
/// An assignment asks for up to 6 things.
const ITEMS_SHOWN: usize = 6;
const LINK_CHARS: usize = 300;
/// A written answer in a list, and in full for one person.
const EXCERPT_CHARS: usize = 160;
const ANSWER_CHARS: usize = 500;
/// For how many hand-ins of one page the AI's own record is read. The portal keeps at most 20
/// assignments, so one person has at most that many copies, and one call stays far below the
/// 32 reads it may make.
const AI_REVIEWS_READ: usize = 20;
const AI_REASON_CHARS: usize = 300;
const AI_SUMMARY_CHARS: usize = 600;
const AI_STRENGTHS: usize = 3;
const AI_POINT_CHARS: usize = 240;
/// The portal keeps at most 20 assignments, each for up to 12 roles.
const ASSIGNMENTS_SHOWN: usize = 20;
const ROLES_SHOWN: usize = 12;
/// What the AI's score of a hand-in is out of.
const AI_SCORE_OUT_OF: u32 = 10;
/// A reviewer gives each criterion 1 to 5 points.
const POINTS_PER_CRITERION: u64 = 5;

const NARROW_BY: &str = "Narrow the list with batch, schedule, assignment_id, status, decision \
    or search, or ask for a smaller page_size.";
const NARROW_SCOPE: &str = "Narrow the scope with batch, schedule or assignment_id.";
const ONE_PART_AT_A_TIME: &str = "Or ask for the hand_ins and the assignments sections one at a \
    time.";
const ASSIGNMENT_ID_FROM: &str = "It is the assignment_id in every row of this tool, and admins \
    get all of them with sections [\"assignments\"].";
const COUNTS_COVER: &str = "Every hand-in in the batch, schedule and assignment of this answer, \
    whatever status, decision, search or min_ai_score was asked for.";
/// A review that broke says what the AI service answered, which can name an account.
const AI_FAILURE: (&str, &str) = ("The AI review failed: ", "The AI review failed.");
/// The other sentence of a review that broke. The portal stores both as "a person has to look".
const AI_NOT_COMPLETED: &str = "The AI review could not be completed.";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

// `publicAssignment.submissions`: every copy of an assignment that was sent, newest first, with
// counts by status and by decision over all of them.
keep! {
    struct Submissions {
        total: u64,
        /// By status.
        counts: BTreeMap<String, u64>,
        decisions: BTreeMap<String, u64>,
        items: Vec<HandInRow>,
    }
}

// `publicAssignment.forApplication`: one person's copies, newest first.
keep! {
    struct PersonHandIns {
        items: Vec<HandInRow>,
    }
}

keep! {
    /// One person's copy of one assignment, as both reads send it. The brief, the checklist,
    /// the scoring criteria, the timer, who sent it, and the copy of the person's profile
    /// (college, skills, links, resume scores) on each row are not read.
    struct HandInRow {
        /// The id of this copy: `PAS-...`.
        id: String,
        assignment_id: String,
        title: String,
        application_id: String,
        name: String,
        email: String,
        /// The role's name.
        program: String,
        program_id: String,
        application_status: String,
        batch: String,
        schedule: String,
        sent_at: String,
        due_at: String,
        /// For an assignment whose clock the applicant starts: until when they may start it.
        start_by: String,
        started_at: String,
        opened_at: String,
        extended_at: String,
        last_reminder_at: String,
        /// `Not opened`, `Opened`, `Started`, `Submitted`, `Submitted late`, `Missed` or
        /// `Reviewed`.
        status: String,
        /// What was handed in, by the id of each item the assignment asked for.
        submission: BTreeMap<String, Handed>,
        review: Review,
        /// How the email with the assignment went.
        delivery: Delivery,
        deliverables: Vec<Deliverable>,
        /// The AI's score of the hand-in, 0 to 10.
        ai_score: f64,
        ai_readiness: String,
        ai_review_status: String,
        ai_reviewed_on: String,
    }
}

keep! {
    /// A reviewer's decision. The points per criterion and what the reviewer wrote are not read.
    struct Review {
        total: u64,
        max: u64,
        decision: String,
        reviewer_name: String,
        reviewed_at: String,
        /// True when the decision was made for many hand-ins at once, without a scorecard.
        bulk: bool,
    }
}

keep! {
    /// One thing an assignment asks for: a repository, a live site, a video, a written answer.
    /// Its hint is not read.
    struct Deliverable {
        id: String,
        label: String,
        #[serde(rename = "type")]
        kind: String,
        required: bool,
    }
}

/// One plain value of a hand-in, whose keys are the ids an admin gave the items.
enum Handed {
    Text(String),
    Flag(bool),
    Number(f64),
}

impl Tolerant for Handed {
    fn from_bool(value: bool) -> Option<Self> {
        Some(Self::Flag(value))
    }
    fn from_i64(value: i64) -> Option<Self> {
        f64::from_i64(value).map(Self::Number)
    }
    fn from_u64(value: u64) -> Option<Self> {
        f64::from_u64(value).map(Self::Number)
    }
    fn from_f64(value: f64) -> Option<Self> {
        f64::from_f64(value).map(Self::Number)
    }
    fn from_text(value: &str) -> Option<Self> {
        Some(Self::Text(value.to_owned()))
    }
}

// `publicAssignment.aiReview`: the AI's view of one hand-in. Its concerns are not read, nor
// the scores and reasons per criterion, nor what it found in the repository and on the site.
keep! {
    struct AiReview {
        outcome: AiOutcome,
    }
}
keep! {
    struct AiOutcome {
        reason: String,
        result: AiResult,
        copy_of: CopyOf,
    }
}
keep! {
    struct AiResult {
        summary: String,
        strengths: Vec<String>,
    }
}
keep! {
    /// Most files of this hand-in are identical to another applicant's. Who that is, is not
    /// read.
    struct CopyOf {
        percent: u64,
    }
}

// `publicAssignment.list`: the assignments, with how many copies were sent and handed in.
keep! {
    struct Definitions {
        items: Vec<Definition>,
        /// The roles there are, for their names.
        roles: Vec<RoleOption>,
    }
}
keep! {
    /// One assignment. Its brief, its checklist, the reminder settings and the sample video
    /// are not read; of the scoring criteria only how many there are.
    struct Definition {
        id: String,
        title: String,
        program_ids: Vec<String>,
        auto_send: bool,
        archived: bool,
        timer: Timer,
        accept_late: bool,
        allow_changes: bool,
        deliverables: Vec<Deliverable>,
        criteria: Vec<Criterion>,
        version: u64,
        updated_at: String,
        updated_by: String,
        counts: DefinitionCounts,
    }
}
keep! {
    struct Timer {
        /// `sent`: the clock starts when the email goes out. `start`: when the applicant
        /// presses Start.
        mode: String,
        hours: u64,
        start_within_days: u64,
    }
}
keep! {
    /// A scoring criterion. Only counted: its text is not read.
    struct Criterion {
        id: String,
    }
}
keep! {
    struct DefinitionCounts {
        sent: u64,
        submitted: u64,
    }
}
keep! {
    struct RoleOption {
        id: String,
        name: String,
    }
}

impl Listed for Submissions {
    type Row = HandInRow;

    fn take_rows(&mut self) -> Option<Vec<HandInRow>> {
        self.items.take()
    }
}

impl HandInRow {
    fn handed(&self, key: &str) -> Option<&str> {
        match self.submission.as_ref()?.get(key)? {
            Handed::Text(text) if !text.trim().is_empty() => Some(text.trim()),
            _ => None,
        }
    }

    /// When the hand-in arrived. `None`: nothing was handed in.
    fn submitted_at(&self) -> Option<&str> {
        self.handed("submittedAt")
    }

    fn status(&self) -> Option<&str> {
        self.status.as_deref().map(str::trim)
    }

    fn decision(&self) -> Option<&str> {
        let decision = self.review.as_ref()?.decision.as_deref()?.trim();
        (!decision.is_empty()).then_some(decision)
    }

    /// The reviewer's points as a share of what they could be, to compare hand-ins of
    /// assignments with different numbers of criteria. `None` without a scorecard.
    fn reviewer_share(&self) -> Option<f64> {
        let review = self.review.as_ref()?;
        let (total, max) = (review.total?, review.max.filter(|max| *max > 0)?);
        // Points are small whole numbers: the conversion is exact.
        Some(total as f64 / max as f64)
    }

    /// Whether `needle` (lower case) is in the name, the email, the role or the title.
    fn mentions(&self, needle: &str) -> bool {
        [&self.name, &self.email, &self.program, &self.title]
            .into_iter()
            .flatten()
            .any(|text| text.to_lowercase().contains(needle))
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// One person's copy of one assignment. A list shows who and where it stands; for one
    /// person, the person is said once beside the rows and each row holds more.
    struct HandInShown {
        assignment_copy_id: String,
        assignment_id: String,
        title: String,
        application_id: String,
        name: String,
        email: String,
        /// The role's name.
        role: String,
        role_id: String,
        batch: String,
        schedule: String,
        application_status: String,
        status: String,
        sent_at: String,
        due_at: String,
        /// Until when an assignment whose clock the applicant starts may be started.
        start_by_at: String,
        opened_at: String,
        started_at: String,
        extended_at: String,
        last_reminder_at: String,
        /// How the newest assignment email to this person went, whichever assignment it was for
        /// (a list says only this).
        latest_assignment_email: String,
        /// The same in full, left out when the person has several assignments: it would not be
        /// known which one it was for.
        email_delivery: EmailShown,
        handed_in: HandedInShown,
        review: ReviewShown,
        ai_review: AiShown,
    }
}

shown! {
    struct HandedInShown {
        submitted_at: String,
        first_submitted_at: String,
        late: bool,
        version: u64,
        items: Vec<ItemShown>,
        applicant_notes: String,
    }
}

shown! {
    /// One thing that was handed in.
    struct ItemShown {
        /// What the assignment called it.
        item: String,
        /// `github`, `website`, `video`, `link` or `text`.
        kind: String,
        /// The site a link is on, when the link itself is not shown.
        site: String,
        /// The start of a written answer, in a list.
        excerpt: String,
        /// The link, or the written answer.
        value: String,
    }
}

shown! {
    struct ReviewShown {
        decision: String,
        /// The reviewer's points, and the most they could be. Left out for a decision made
        /// without a scorecard.
        score: u64,
        score_out_of: u64,
        /// True when the decision was made for many hand-ins at once, without a scorecard.
        in_bulk: bool,
        reviewer: String,
        reviewed_at: String,
    }
}

shown! {
    struct AiShown {
        /// `pending`, `done`, `manual` (a person has to look) or `failed`.
        status: String,
        score: f64,
        score_out_of: u32,
        readiness: String,
        reviewed_at: String,
        reason: String,
        summary: String,
        strengths: Vec<String>,
        /// The share of source files that are identical to another applicant's hand-in. Who
        /// that is, is never shown.
        possible_copy_percent: u64,
        /// Why the summary and strengths could not be read.
        details_unavailable: String,
    }
}

shown! {
    /// Whose hand-ins an answer about one person holds.
    struct ApplicantShown {
        application_id: String,
        name: String,
        email: String,
        role: String,
        role_id: String,
        batch: String,
        schedule: String,
        application_status: String,
    }
}

shown! {
    /// One assignment as admins set it up.
    struct DefinitionShown {
        assignment_id: String,
        title: String,
        archived: bool,
        /// Whether it goes to every new applicant of its roles by itself.
        sent_automatically: bool,
        roles: Vec<RoleShown>,
        time_limit_hours: u64,
        /// `when the email is sent` or `when they press Start`.
        clock_starts: String,
        /// For a clock the applicant starts: how many days they have to start it.
        start_within_days: u64,
        accepts_late: bool,
        allows_changes: bool,
        asks_for: Vec<AskedShown>,
        /// How many criteria a reviewer scores, each with 1 to 5 points.
        scoring_criteria: usize,
        reviewer_score_out_of: u64,
        version: u64,
        updated_at: String,
        updated_by: String,
        /// How many copies were sent and handed in, in the batch and schedule of the answer.
        sent: u64,
        handed_in: u64,
    }
}

shown! {
    struct RoleShown {
        role_id: String,
        role: String,
    }
}

shown! {
    struct AskedShown {
        item: String,
        kind: String,
        required: bool,
    }
}

/// The counts of the staff API, over the whole scope.
#[derive(Serialize)]
struct CountsShown {
    covers: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    sent: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    statuses: Option<Vec<NamedCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    decisions: Option<Vec<NamedCount>>,
}

/// What was listed, said back.
#[derive(Serialize)]
struct FiltersShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    assignment_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    decision: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    min_ai_score: Option<u32>,
    sort_by: &'static str,
    sort_dir: &'static str,
    /// `site only` or `whole`.
    links: &'static str,
    /// How many hand-ins of the scope were read and compared, when the list was narrowed or
    /// sorted here.
    #[serde(skip_serializing_if = "Option::is_none")]
    hand_ins_checked: Option<u64>,
    /// `false` when the scope holds more hand-ins than were checked.
    #[serde(skip_serializing_if = "Option::is_none")]
    complete: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hand_ins_in_scope: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

/// How a row is shaped.
#[derive(Clone, Copy)]
struct Shaping {
    /// One person's hand-ins in full, where the person is said once beside the rows.
    one_person: bool,
    /// Links whole, after the link check; otherwise only the site each is on.
    whole_links: bool,
    scrub: Scrub,
}

/// The site a link is on, as `files.example.com`: lower case, without `www.`, a port or a user
/// name. `None` when the text does not start with a host name. (The scrub reads a host the
/// same way, in a function of its own that is private to it.)
fn host_of(link: &str) -> Option<String> {
    let link = link.trim();
    let after_scheme = link.split_once("://").map_or(link, |(_, rest)| rest);
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let host = host.split(':').next()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let named = (4..=80).contains(&host.len())
        && host.contains('.')
        && !host.starts_with('.')
        && !host.ends_with('.')
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'));
    named.then(|| host.to_owned())
}

/// What stands for a link in a list: the site it is on. A meeting or invite service is not
/// named, like everywhere else: the scrub turns its name into the mark for a removed link.
fn site_of(link: &str, scrub: Scrub) -> Option<String> {
    host_of(link).map(|host| scrub.text_cut(&host, 80))
}

/// `text` with one of the sentences that must not be passed on replaced by its plain form.
fn without_the_failure(text: &str) -> &str {
    if text.starts_with(AI_FAILURE.0) {
        AI_FAILURE.1
    } else {
        text
    }
}

fn shown_hand_in(row: HandInRow, how: Shaping) -> HandInShown {
    let scrub = how.scrub;
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let id = |value: Option<String>| common::id_field(value, scrub);
    let ai_status = text(row.ai_review_status, 20);
    let delivery = support::shown_email(row.delivery, scrub);
    let person = !how.one_person;
    HandInShown {
        assignment_copy_id: id(row.id),
        assignment_id: id(row.assignment_id),
        title: text(row.title, 160),
        application_id: id(row.application_id).filter(|_| person),
        name: text(row.name, 120).filter(|_| person),
        email: common::email_field(row.email, scrub).filter(|_| person),
        role: text(row.program, 120).filter(|_| person),
        role_id: id(row.program_id).filter(|_| person),
        batch: text(row.batch, 120).filter(|_| person),
        schedule: text(row.schedule, 20).filter(|_| person),
        application_status: text(row.application_status, 40).filter(|_| person),
        status: text(row.status, 40),
        sent_at: text(row.sent_at, 40),
        due_at: text(row.due_at, 40),
        start_by_at: text(row.start_by, 40),
        opened_at: text(row.opened_at, 40).filter(|_| how.one_person),
        started_at: text(row.started_at, 40).filter(|_| how.one_person),
        extended_at: text(row.extended_at, 40).filter(|_| how.one_person),
        last_reminder_at: text(row.last_reminder_at, 40).filter(|_| how.one_person),
        latest_assignment_email: delivery
            .as_ref()
            .and_then(|delivery| delivery.status.clone())
            .filter(|_| person),
        email_delivery: delivery.filter(|_| how.one_person),
        handed_in: row
            .submission
            .map(|submission| shown_submission(submission, row.deliverables, how)),
        review: row.review.map(|review| {
            // A decision made in bulk has no scorecard: no points, and nothing they are out of.
            let scored = review.total.is_some() && review.max.is_some_and(|max| max > 0);
            ReviewShown {
                decision: text(review.decision, 40),
                score: review.total.filter(|_| scored),
                score_out_of: review.max.filter(|_| scored),
                in_bulk: review.bulk.filter(|bulk| *bulk),
                reviewer: text(review.reviewer_name, 120),
                reviewed_at: text(review.reviewed_at, 40).filter(|_| how.one_person),
            }
        }),
        // Nothing to say about a hand-in the AI was never asked about.
        ai_review: ai_status.is_some().then(|| AiShown {
            status: ai_status,
            score: row.ai_score,
            score_out_of: row.ai_score.map(|_| AI_SCORE_OUT_OF),
            readiness: text(row.ai_readiness, 40),
            reviewed_at: text(row.ai_reviewed_on, 40).filter(|_| how.one_person),
            ..AiShown::default()
        }),
    }
}

/// What was handed in: one line for each item the assignment asked for, in its order. Anything
/// else the stored hand-in holds is not shown.
fn shown_submission(
    mut submission: BTreeMap<String, Handed>,
    deliverables: Option<Vec<Deliverable>>,
    how: Shaping,
) -> HandedInShown {
    let scrub = how.scrub;
    let mut text_of = |key: &str| match submission.remove(key) {
        Some(Handed::Text(text)) => Some(text),
        _ => None,
    };
    let items: Vec<ItemShown> = deliverables
        .unwrap_or_default()
        .into_iter()
        .take(ITEMS_SHOWN)
        .filter_map(|asked| {
            let handed = text_of(asked.id.as_deref()?).filter(|text| !text.trim().is_empty())?;
            let written = asked.kind.as_deref() == Some("text");
            let mut shown = ItemShown {
                item: common::text_field(asked.label, 80, scrub),
                kind: common::text_field(asked.kind, 20, scrub),
                ..ItemShown::default()
            };
            match (written, how.one_person, how.whole_links) {
                // A written answer: its start in a list, more of it for one person.
                (true, false, _) => {
                    shown.excerpt = common::text_field(Some(handed), EXCERPT_CHARS, scrub);
                }
                (true, true, _) => {
                    shown.value = common::text_field(Some(handed), ANSWER_CHARS, scrub);
                }
                // A link: whole after the link check, which still names the site of a link
                // that has to be removed; or the site alone.
                (false, _, true) => {
                    shown.value = common::link_field(Some(handed), LINK_CHARS, scrub);
                }
                (false, _, false) => shown.site = site_of(&handed, scrub),
            }
            Some(shown)
        })
        .collect();
    let applicant_notes = common::text_field(text_of("notes"), ANSWER_CHARS, scrub);
    let submitted_at = common::text_field(text_of("submittedAt"), 40, scrub);
    let first_submitted_at = common::text_field(text_of("firstSubmittedAt"), 40, scrub);
    let late = match submission.get("late") {
        Some(Handed::Flag(late)) => Some(*late),
        _ => None,
    };
    let version = match submission.get("version") {
        Some(Handed::Number(version)) => u64::from_f64(*version),
        _ => None,
    };
    HandedInShown {
        submitted_at,
        first_submitted_at: first_submitted_at.filter(|_| how.one_person),
        late,
        version: version.filter(|_| how.one_person),
        items: Some(items),
        applicant_notes: applicant_notes.filter(|_| how.one_person),
    }
}

fn shown_definition(row: Definition, roles: &[RoleOption], scrub: Scrub) -> DefinitionShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let timer = row.timer.unwrap_or_default();
    let starts_itself = timer.mode.as_deref().map(str::trim) == Some("start");
    let clock_starts = timer.mode.as_deref().map(|mode| match mode.trim() {
        "sent" => "when the email is sent".to_owned(),
        "start" => "when they press Start".to_owned(),
        other => scrub.text_cut(other, 20),
    });
    let criteria = row.criteria.map(|criteria| criteria.len());
    let counts = row.counts.unwrap_or_default();
    DefinitionShown {
        assignment_id: common::id_field(row.id, scrub),
        title: text(row.title, 160),
        archived: row.archived,
        sent_automatically: row.auto_send,
        roles: row.program_ids.map(|ids| {
            ids.iter()
                .filter(|id| !id.trim().is_empty())
                .take(ROLES_SHOWN)
                .map(|id| RoleShown {
                    role_id: Some(scrub.id(id.trim())),
                    role: roles
                        .iter()
                        .find(|role| role.id.as_deref().map(str::trim) == Some(id.trim()))
                        .and_then(|role| text(role.name.clone(), 120)),
                })
                .collect()
        }),
        time_limit_hours: timer.hours,
        clock_starts,
        start_within_days: timer.start_within_days.filter(|_| starts_itself),
        accepts_late: row.accept_late,
        allows_changes: row.allow_changes,
        asks_for: row.deliverables.map(|asked| {
            asked
                .into_iter()
                .take(ITEMS_SHOWN)
                .map(|asked| AskedShown {
                    item: text(asked.label, 80),
                    kind: text(asked.kind, 20),
                    required: asked.required,
                })
                .collect()
        }),
        scoring_criteria: criteria,
        reviewer_score_out_of: criteria.map(|criteria| {
            u64::try_from(criteria)
                .unwrap_or(u64::MAX)
                .saturating_mul(POINTS_PER_CRITERION)
        }),
        version: row.version,
        updated_at: text(row.updated_at, 40),
        updated_by: text(row.updated_by, 120),
        sent: counts.sent,
        handed_in: counts.submitted,
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// Where a copy of an assignment stands: the portal's own seven statuses, and three groups of
// them. (Not a doc comment: a documented variant would turn the plain list of names in the
// schema into alternatives.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum HandInStatus {
    #[serde(rename = "Not opened")]
    NotOpened,
    Opened,
    Started,
    Submitted,
    #[serde(rename = "Submitted late")]
    SubmittedLate,
    Missed,
    Reviewed,
    #[serde(rename = "awaiting_hand_in")]
    AwaitingHandIn,
    #[serde(rename = "handed_in")]
    HandedIn,
    #[serde(rename = "to_review")]
    ToReview,
}

impl HandInStatus {
    /// The status as the portal writes it, and as an answer says it back.
    const fn as_stored(self) -> &'static str {
        match self {
            Self::NotOpened => "Not opened",
            Self::Opened => "Opened",
            Self::Started => "Started",
            Self::Submitted => "Submitted",
            Self::SubmittedLate => "Submitted late",
            Self::Missed => "Missed",
            Self::Reviewed => "Reviewed",
            Self::AwaitingHandIn => "awaiting_hand_in",
            Self::HandedIn => "handed_in",
            Self::ToReview => "to_review",
        }
    }

    fn fits(self, row: &HandInRow) -> bool {
        let status = row.status();
        match self {
            // Something was handed in, whether or not it has been reviewed since. (A review
            // can also be recorded for someone who handed in nothing.)
            Self::HandedIn => row.submitted_at().is_some(),
            Self::ToReview => matches!(status, Some("Submitted" | "Submitted late")),
            Self::AwaitingHandIn => matches!(status, Some("Not opened" | "Opened" | "Started")),
            one => status == Some(one.as_stored()),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum Decision {
    Qualified,
    #[serde(rename = "Not qualified")]
    NotQualified,
    #[serde(rename = "On hold")]
    OnHold,
}

impl Decision {
    const fn as_stored(self) -> &'static str {
        match self {
            Self::Qualified => "Qualified",
            Self::NotQualified => "Not qualified",
            Self::OnHold => "On hold",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum HandInSort {
    SentAt,
    SubmittedAt,
    Name,
    AiScore,
    ReviewerScore,
}

impl HandInSort {
    const fn as_said(self) -> &'static str {
        match self {
            Self::SentAt => "sent_at",
            Self::SubmittedAt => "submitted_at",
            Self::Name => "name",
            Self::AiScore => "ai_score",
            Self::ReviewerScore => "reviewer_score",
        }
    }
}

// The parts of the answer. (Not a doc comment, for the same reason as above.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum AssignmentSection {
    HandIns,
    Assignments,
}

/// The arguments of `list_assignment_submissions`. Every one is optional; the comments are
/// what an AI model reads. It has no `Debug`: a search can be a person's name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListAssignmentSubmissionsArgs {
    /// One person, by their application id (it starts with "OL-"; find it with
    /// search_applications or list_interns): returns every assignment that person was sent,
    /// in full: handed-in links whole, written answers, the applicant's notes, and the AI's
    /// summary, strengths and share of files identical to another hand-in. Only page,
    /// page_size and include_links can be used with it.
    #[serde(default)]
    #[schemars(with = "String")]
    pub application_id: Option<String>,
    /// Only hand-ins of this assignment: the assignment_id shown in every row (it starts with
    /// "PA-"). Not the title, and not an assignment_copy_id.
    #[serde(default)]
    #[schemars(with = "String")]
    pub assignment_id: Option<String>,
    /// Only hand-ins in this state. The portal's own: "Not opened", "Opened", "Started" (the
    /// applicant started the clock), "Submitted", "Submitted late", "Missed" (the deadline
    /// passed with nothing handed in), "Reviewed". Or a group: awaiting_hand_in (not opened,
    /// opened or started), handed_in (something was handed in, reviewed or not), to_review
    /// (handed in and not reviewed yet).
    #[serde(default)]
    #[schemars(with = "HandInStatus")]
    pub status: Option<HandInStatus>,
    /// Only hand-ins a reviewer decided this way.
    #[serde(default)]
    #[schemars(with = "Decision")]
    pub decision: Option<Decision>,
    /// Text to look for in the person's name and email, the role's name and the assignment's
    /// title (any part of them, upper or lower case). At most 120 characters. With search and
    /// no batch, every batch is searched.
    #[serde(default)]
    #[schemars(with = "String")]
    pub search: Option<String>,
    /// The batch the applications are in now, by its name (for example "Batch 2"), or "all" for
    /// every batch. Left out: the current batch (the one new applications go to) when
    /// browsing, every batch when search is given. People who joined count in the batch they
    /// joined.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// Only full-time or only part-time applicants.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// Only hand-ins the AI scored at least this, 0 to 10. Hand-ins without an AI score are
    /// left out.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 0, max = 10))]
    pub min_ai_score: Option<u32>,
    /// true: each handed-in link is returned whole (after the link check: a meeting, invite or
    /// signed link is still removed). Left out or false: only the site each link is on, for
    /// example github.com. With application_id it is true unless false is given.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub include_links: Option<bool>,
    /// What to sort by. Left out: sent_at. reviewer_score compares the reviewer's points as a
    /// share of what they could be; ai_score is the AI's score, 0 to 10. Hand-ins without the
    /// value sorted by come last.
    #[serde(default)]
    #[schemars(with = "HandInSort")]
    pub sort_by: Option<HandInSort>,
    /// Sort direction. Left out: asc for name, desc for everything else (newest or highest
    /// first).
    #[serde(default)]
    #[schemars(with = "SortDirection")]
    pub sort_dir: Option<SortDirection>,
    /// The parts to return. Left out or empty: hand_ins. hand_ins: the rows, their page, the
    /// filters applied and the counts. assignments, admins only: every assignment with its
    /// assignment_id, title, roles, whether it is sent automatically, time limit, what it asks
    /// for, how many criteria are scored, and how many copies were sent and handed in (in the
    /// batch and schedule asked for); never its brief, checklist or criteria text. Asked for
    /// alone, the assignments are the list that page and page_size page.
    #[serde(default)]
    #[schemars(with = "Vec<AssignmentSection>")]
    pub sections: Option<Vec<AssignmentSection>>,
    /// Which page of the hand-ins, from 1. Left out: 1.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100000))]
    pub page: Option<u32>,
    /// Rows per page, 1 to 40. Left out: 25.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 40))]
    pub page_size: Option<u32>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

#[tool_router(router = tool_router_assignments, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "list_assignment_submissions",
        title = "Public assignment hand-ins",
        description = "Public assignments page: lists hand-ins of public assignments. Returns \
            one row per person and assignment (assignment_copy_id, assignment_id, title, \
            application_id, name, email, role, batch, status, sent and due times, what was \
            handed in, the review's decision and score, the AI's score and readiness; every \
            score says what it is out of), a page block, the filters applied, and counts per \
            status and decision for the whole scope. Use it for who handed in an assignment, \
            which hand-ins still wait for a review (status to_review), who qualified \
            (decision), what the AI scored them. With application_id it returns that one \
            person's hand-ins in full: links, written answers, the AI's summary. sections \
            [\"assignments\"] adds the assignments themselves (admins only). Without batch it \
            lists the current batch, or every batch with search. It never returns the brief, \
            checklist or criteria text, review notes, AI concerns, or whom a possible copy is \
            of. Needs the applications.read permission.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_assignment_submissions(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<ListAssignmentSubmissionsArgs>,
    ) -> CallToolResult {
        common::finished(submissions(&ctx, args).await)
    }
}

/// What narrows and orders the list here, after the staff API's own three filters.
struct Narrowing {
    status: Option<HandInStatus>,
    decision: Option<Decision>,
    /// Lower case.
    search: Option<String>,
    min_ai_score: Option<u32>,
    sort_by: HandInSort,
    descending: bool,
}

impl Narrowing {
    /// Whether the staff API's own list, newest first, is already what was asked for.
    fn nothing_to_do(&self) -> bool {
        self.status.is_none()
            && self.decision.is_none()
            && self.search.is_none()
            && self.min_ai_score.is_none()
            && self.sort_by == HandInSort::SentAt
            && self.descending
    }

    fn fits(&self, row: &HandInRow) -> bool {
        self.status.is_none_or(|status| status.fits(row))
            && self
                .decision
                .is_none_or(|decision| row.decision() == Some(decision.as_stored()))
            && self
                .search
                .as_deref()
                .is_none_or(|needle| row.mentions(needle))
            && self
                .min_ai_score
                .is_none_or(|least| row.ai_score.is_some_and(|score| score >= f64::from(least)))
    }

    /// Sorts the rows. The sort is stable, so rows that are equal stay newest first; a row
    /// without the value sorted by comes last whatever the direction.
    fn sort(&self, rows: &mut [HandInRow]) {
        let descending = self.descending;
        match self.sort_by {
            // The staff API's own order is newest first.
            HandInSort::SentAt if descending => {}
            HandInSort::SentAt => {
                rows.sort_by(|a, b| ordered(a.sent_at.as_deref(), b.sent_at.as_deref(), descending))
            }
            HandInSort::SubmittedAt => {
                rows.sort_by(|a, b| ordered(a.submitted_at(), b.submitted_at(), descending));
            }
            HandInSort::Name => rows.sort_by(|a, b| {
                let name = |row: &HandInRow| {
                    row.name
                        .as_deref()
                        .map(|name| name.trim().to_lowercase())
                        .filter(|name| !name.is_empty())
                };
                ordered(name(a), name(b), descending)
            }),
            HandInSort::AiScore => rows.sort_by(|a, b| ordered(a.ai_score, b.ai_score, descending)),
            HandInSort::ReviewerScore => {
                rows.sort_by(|a, b| ordered(a.reviewer_share(), b.reviewer_share(), descending))
            }
        }
    }
}

/// The order of two values of which either can be missing: a missing one comes last, whatever
/// the direction.
fn ordered<K: PartialOrd>(a: Option<K>, b: Option<K>, descending: bool) -> Ordering {
    match (a, b) {
        (Some(a), Some(b)) => {
            let order = a.partial_cmp(&b).unwrap_or(Ordering::Equal);
            if descending { order.reverse() } else { order }
        }
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

/// The rows of one page, and what the staff API said beside them.
struct Found {
    rows: Vec<HandInRow>,
    /// How many rows match in all (of those that were checked).
    total: u64,
    /// The first reply without its rows: the counts over the whole scope.
    reply: Submissions,
    /// How many rows the scope holds.
    in_scope: u64,
    /// For a list that was narrowed here: how many rows were read, and whether that was all.
    checked: Option<(u64, bool)>,
}

async fn submissions(ctx: &Ctx, args: ListAssignmentSubmissionsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    if args
        .application_id
        .as_deref()
        .is_some_and(|id| id.trim().starts_with(IdKind::AssignmentCopy.prefix()))
    {
        // (`id_arg` would say to pass it as assignment_copy_id, which this tool does not take.)
        return Err(ToolError::invalid(
            "application_id must be an application id, which starts with \"OL-\". This looks \
             like an assignment copy id, which is one person's copy of an assignment: the \
             person's application_id stands beside it in the same row.",
        ));
    }
    let application_id = args
        .application_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(IdKind::Application, id))
        .transpose()?;
    if args
        .assignment_id
        .as_deref()
        .is_some_and(|id| id.trim().starts_with(IdKind::AssignmentCopy.prefix()))
    {
        return Err(ToolError::invalid(format!(
            "assignment_id must be an assignment id, which starts with \"PA-\". This looks like \
             an assignment copy id, which is one person's copy of an assignment. \
             {ASSIGNMENT_ID_FROM}"
        )));
    }
    let assignment_id = support::prefixed_id_arg(
        "assignment_id",
        args.assignment_id,
        "PA-",
        "an assignment id",
        ASSIGNMENT_ID_FROM,
    )?;
    let search = common::text_arg("search", args.search, SEARCH_MAX_CHARS)?;
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let min_ai_score = common::number_arg("min_ai_score", args.min_ai_score, 0..=10)?;
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;
    // In the order an answer is put together, each part once.
    let named = args.sections.unwrap_or_default();
    let asks = |section: AssignmentSection| {
        if named.is_empty() {
            section == AssignmentSection::HandIns
        } else {
            named.contains(&section)
        }
    };
    let (with_hand_ins, with_assignments) = (
        asks(AssignmentSection::HandIns),
        asks(AssignmentSection::Assignments),
    );

    // What narrows or orders the list cannot be used where there is no list to narrow: it
    // would be quietly ignored, and the caller would take the answer for a narrowed one.
    let of_the_list: Vec<&str> = [
        ("assignment_id", assignment_id.is_some()),
        ("status", args.status.is_some()),
        ("decision", args.decision.is_some()),
        ("search", search.is_some()),
        ("min_ai_score", min_ai_score.is_some()),
        ("sort_by", args.sort_by.is_some()),
        ("sort_dir", args.sort_dir.is_some()),
    ]
    .into_iter()
    .filter_map(|(name, given)| given.then_some(name))
    .collect();

    if let Some(application_id) = application_id {
        let mut beside: Vec<&str> = of_the_list;
        if batch.is_some() {
            beside.push("batch");
        }
        if args.schedule.is_some() {
            beside.push("schedule");
        }
        if with_assignments {
            beside.push("the assignments section");
        }
        if !beside.is_empty() {
            return Err(ToolError::invalid(format!(
                "application_id returns that one person's hand-ins, all of them, so it cannot \
                 be used together with {}. Leave those out, or leave application_id out to \
                 list hand-ins.",
                beside.join(", ")
            )));
        }
        // One person's links are whole unless the caller said otherwise.
        let whole_links = args.include_links.unwrap_or(true);
        return one_person(ctx, &application_id, whole_links, page, page_size).await;
    }
    if !with_hand_ins && (!of_the_list.is_empty() || args.include_links.is_some()) {
        let mut names = of_the_list;
        if args.include_links.is_some() {
            names.push("include_links");
        }
        return Err(ToolError::invalid(format!(
            "These arguments belong to the hand_ins section, which was not asked for: {}. Add \
             \"hand_ins\" to sections, or leave them out.",
            names.join(", ")
        )));
    }

    let sort_by = args.sort_by.unwrap_or(HandInSort::SentAt);
    let descending = match (args.sort_dir, sort_by) {
        (Some(SortDirection::Asc), _) | (None, HandInSort::Name) => false,
        (Some(SortDirection::Desc), _) | (None, _) => true,
    };
    let whole_links = args.include_links.unwrap_or(false);
    let scrub = Scrub::masking_phones();
    let shown_search = search
        .as_deref()
        .map(|search| scrub.text_cut(search, SEARCH_MAX_CHARS));
    let narrowing = Narrowing {
        status: args.status,
        decision: args.decision,
        search: search.as_deref().map(str::to_lowercase),
        min_ai_score,
        sort_by,
        descending,
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let hand_ins_refused = with_hand_ins.then(|| HAND_INS.refusal(&who)).flatten();
    let assignments_refused = with_assignments
        .then(|| ASSIGNMENTS.refusal(&who))
        .flatten();
    let reads_hand_ins = with_hand_ins && hand_ins_refused.is_none();
    let reads_assignments = with_assignments && assignments_refused.is_none();
    if !reads_hand_ins && !reads_assignments {
        let mut answer = Answer::new(Scope::without_batch(&who));
        if let Some(reason) = hand_ins_refused {
            answer = answer.unavailable(HAND_INS.name, reason);
        }
        if let Some(reason) = assignments_refused {
            answer = answer.unavailable(ASSIGNMENTS.name, reason);
        }
        return Ok(answer.finish(ctx));
    }

    let schedule = args.schedule.map(Schedule::as_stored);
    // A search names a person: without a batch it looks in every batch.
    let mut scope = Scope::for_batch(ctx, &who, batch, search.is_some(), BatchBasis::Application)
        .await?
        .with_schedule(schedule);

    // One batch: the hand-ins (the page asked for, or the start of the list when it is
    // narrowed here) and, when asked for, the assignments.
    let in_scope = |method: &'static str| {
        Call::new(method)
            .param_if("batch", scope.batch())
            .param_if("schedule", schedule)
    };
    let list =
        in_scope("publicAssignment.submissions").param_if("assignmentId", assignment_id.as_deref());
    let (first, offset) = if narrowing.nothing_to_do() {
        support::page_call(list.clone(), page, page_size)
    } else {
        (support::first_slice(&list), 0)
    };
    let mut calls = Vec::new();
    if reads_hand_ins {
        calls.push(first);
    }
    if reads_assignments {
        calls.push(in_scope("publicAssignment.list"));
    }
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;

    let hand_ins: Read<Found> = if reads_hand_ins {
        let first = support::taken_whole::<Submissions>(ctx, &mut replies, &mut sent).await;
        Some(match first {
            Err(failure) => Err(failure),
            Ok(first) if narrowing.nothing_to_do() => {
                support::cut(first, offset, page_size).map(|cut| Found {
                    rows: cut.rows,
                    total: cut.total,
                    reply: cut.reply,
                    in_scope: cut.total,
                    checked: None,
                })
            }
            Ok(first) => support::scanned(ctx, &list, first).await.map(|scan| {
                let mut fitting: Vec<HandInRow> = scan
                    .rows
                    .into_iter()
                    .filter(|row| narrowing.fits(row))
                    .collect();
                narrowing.sort(&mut fitting);
                let total = u64::try_from(fitting.len()).unwrap_or(u64::MAX);
                let skip = usize::try_from(page.saturating_sub(1).saturating_mul(page_size))
                    .unwrap_or(usize::MAX);
                let take = usize::try_from(page_size).unwrap_or(usize::MAX);
                Found {
                    rows: fitting.into_iter().skip(skip).take(take).collect(),
                    total,
                    reply: scan.reply,
                    in_scope: scan.in_list,
                    checked: Some((scan.checked, scan.complete)),
                }
            }),
        })
    } else {
        None
    };
    let definitions: Read<Definitions> = if reads_assignments {
        Some(common::taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    // The list is what was asked for: when nothing else was, its failure is the tool's.
    let hand_ins = match hand_ins {
        Some(Err(failure)) if !with_assignments => {
            return Err(support::list_failure(failure, NARROW_BY));
        }
        other => other,
    };
    let definitions = match definitions {
        Some(Err(failure)) if !with_hand_ins => {
            return Err(support::list_failure(failure, NARROW_SCOPE));
        }
        other => other,
    };
    if let Some(Ok(found)) = &hand_ins
        && found.total == 0
    {
        scope.nothing_found(ctx).await?;
    }

    // An answer has one list that is paged and loses its last rows when it is too large: the
    // hand-ins, or the assignments when only they were asked for. Should the assignments
    // beside the hand-ins ever leave no room for a single row, asking for one part at a time
    // is the way out.
    let how_to_narrow = match (with_hand_ins, with_assignments) {
        (true, true) => format!("{NARROW_BY} {ONE_PART_AT_A_TIME}"),
        (true, false) => NARROW_BY.to_owned(),
        (false, _) => "Nothing else narrows the list of assignments.".to_owned(),
    };
    let mut answer = Answer::new(scope)
        .narrow_by(how_to_narrow)
        // Only for an answer that ends up without rows (a part that could not be read).
        .shortening_long_texts();
    answer = match hand_ins {
        None => match hand_ins_refused {
            Some(reason) => answer.unavailable(HAND_INS.name, reason),
            None => answer,
        },
        Some(Err(failure)) => answer.failed(HAND_INS.name, &failure),
        Some(Ok(found)) => {
            let how = Shaping {
                one_person: false,
                whole_links,
                scrub,
            };
            let named = |counts: Option<BTreeMap<String, u64>>| {
                counts.map(|counts| common::named_counts(counts, scrub))
            };
            let counts = CountsShown {
                covers: COUNTS_COVER,
                sent: found.reply.total,
                statuses: named(found.reply.counts),
                decisions: named(found.reply.decisions),
            };
            let nothing_sent = found.in_scope == 0 && assignment_id.is_some();
            let note = match found.checked {
                Some((checked, false)) => Some(format!(
                    "Only the newest {checked} of the {} hand-ins in this scope were checked, \
                     so hand-ins that match may be missing from the rows; the counts cover all \
                     of them. {NARROW_SCOPE}",
                    found.in_scope
                )),
                _ if nothing_sent => Some(
                    "Nobody in this scope was sent this assignment. Check the assignment_id, \
                     or look in another batch."
                        .to_owned(),
                ),
                _ => None,
            };
            let filters = FiltersShown {
                assignment_id: assignment_id.map(|id| scrub.id(&id)),
                status: narrowing.status.map(HandInStatus::as_stored),
                decision: narrowing.decision.map(Decision::as_stored),
                search: shown_search,
                min_ai_score,
                sort_by: sort_by.as_said(),
                sort_dir: if descending { "desc" } else { "asc" },
                links: if whole_links { "whole" } else { "site only" },
                hand_ins_checked: found.checked.map(|(checked, _)| checked),
                complete: found.checked.map(|(_, complete)| complete),
                hand_ins_in_scope: found
                    .checked
                    .filter(|(_, complete)| !complete)
                    .map(|_| found.in_scope),
                note,
            };
            let answer = answer
                .rows(
                    HAND_INS.name,
                    found.rows.into_iter().map(|row| shown_hand_in(row, how)),
                    Page::new(page, page_size, found.total),
                )
                .section("filters", filters);
            if counts.sent.is_none() && counts.statuses.is_none() && counts.decisions.is_none() {
                // The list stands without its counts, but they are not passed off as nought.
                answer.failed("counts", &UNREADABLE)
            } else {
                answer.section("counts", counts)
            }
        }
    };
    answer = match definitions {
        None => match assignments_refused {
            Some(reason) => answer.unavailable(ASSIGNMENTS.name, reason),
            None => answer,
        },
        Some(Err(failure)) => answer.failed(ASSIGNMENTS.name, &failure),
        Some(Ok(definitions)) => match definitions.items {
            None => answer.failed(ASSIGNMENTS.name, &UNREADABLE),
            Some(items) => {
                let roles = definitions.roles.unwrap_or_default();
                let all = items.len();
                let shown = items
                    .into_iter()
                    .map(|row| shown_definition(row, &roles, scrub));
                if with_hand_ins {
                    // Beside the hand-ins: as many as the portal keeps, and the rest counted.
                    let more = all.saturating_sub(ASSIGNMENTS_SHOWN);
                    let shown: Vec<DefinitionShown> = shown.take(ASSIGNMENTS_SHOWN).collect();
                    let answer = answer.section(ASSIGNMENTS.name, shown);
                    if more > 0 {
                        answer.section("more_assignments", more)
                    } else {
                        answer
                    }
                } else {
                    // On their own they are the answer's list. The read sends all of them, so
                    // the page is cut here.
                    let skip = usize::try_from(page.saturating_sub(1).saturating_mul(page_size))
                        .unwrap_or(usize::MAX);
                    let take = usize::try_from(page_size).unwrap_or(usize::MAX);
                    let total = u64::try_from(all).unwrap_or(u64::MAX);
                    answer.rows(
                        ASSIGNMENTS.name,
                        shown.skip(skip).take(take),
                        Page::new(page, page_size, total),
                    )
                }
            }
        },
    };
    Ok(answer.finish(ctx))
}

/// One person's hand-ins in full: every copy they were sent, newest first, a page at a time.
/// The read answers with all of them at once, so the page is cut here.
async fn one_person(
    ctx: &Ctx,
    application_id: &str,
    whole_links: bool,
    page: u64,
    page_size: u64,
) -> ToolResult {
    let who = ctx.who().await?;
    if let Some(reason) = ONE_PERSON.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(ONE_PERSON.name, reason)
            .finish(ctx));
    }
    let call = Call::new("publicAssignment.forApplication").param("applicationId", application_id);
    let reply = ctx
        .call::<PersonHandIns>(call)
        .await
        .map_err(|failure| {
            let not_found = failure.status() == Some(404);
            let error = ToolError::from(failure);
            if not_found {
                error.and("Check the id, or look the person up with search_applications.")
            } else {
                error
            }
        })?
        .data;
    let rows = common::required(reply.items)?;

    let scrub = Scrub::masking_phones();
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    // Every row repeats who the person is; the first one says it for all.
    let applicant = match rows.first() {
        Some(row) => ApplicantShown {
            application_id: Some(scrub.id(application_id)),
            name: text(row.name.clone(), 120),
            email: common::email_field(row.email.clone(), scrub),
            role: text(row.program.clone(), 120),
            role_id: common::id_field(row.program_id.clone(), scrub),
            batch: text(row.batch.clone(), 120),
            schedule: text(row.schedule.clone(), 20),
            application_status: text(row.application_status.clone(), 40),
        },
        // Nobody sent them an assignment: the application exists, and that is all that is told.
        None => ApplicantShown {
            application_id: Some(scrub.id(application_id)),
            ..ApplicantShown::default()
        },
    };
    let total = u64::try_from(rows.len()).unwrap_or(u64::MAX);
    let skip =
        usize::try_from(page.saturating_sub(1).saturating_mul(page_size)).unwrap_or(usize::MAX);
    let take = usize::try_from(page_size).unwrap_or(usize::MAX);
    let how = Shaping {
        one_person: true,
        whole_links,
        scrub,
    };
    let mut hand_ins: Vec<HandInShown> = rows
        .into_iter()
        .skip(skip)
        .take(take)
        .map(|row| shown_hand_in(row, how))
        .collect();
    if total > 1 {
        for hand_in in &mut hand_ins {
            hand_in.email_delivery = None;
        }
    }
    read_ai_reviews(ctx, &who, &mut hand_ins).await;

    Ok(Answer::new(Scope::without_batch(&who))
        .section("applicant", applicant)
        .rows(ONE_PERSON.name, hand_ins, Page::new(page, page_size, total))
        .narrow_by("Nothing else narrows one person's hand-ins.")
        .finish(ctx))
}

/// Adds the AI's summary of each hand-in that has one, with one batch for all of them. A read
/// that fails is said on its hand-in; the rest of the answer does not depend on it.
async fn read_ai_reviews(ctx: &Ctx, who: &WhoAmI, hand_ins: &mut [HandInShown]) {
    const METHOD: &str = "publicAssignment.aiReview";
    let scrub = Scrub::masking_phones();
    let mut reviewed: Vec<(&mut AiShown, String)> = hand_ins
        .iter_mut()
        .filter_map(|hand_in| {
            let id = hand_in.assignment_copy_id.clone()?;
            let review = hand_in.ai_review.as_mut()?;
            let finished = matches!(review.status.as_deref(), Some("done" | "manual"));
            (finished && scrub::looks_like_an_id(&id)).then_some((review, id))
        })
        .collect();
    if reviewed.is_empty() {
        return;
    }
    // More of them than one call reads (there cannot be, with 20 assignments at most): the
    // others say so, and a smaller page gets theirs.
    for (review, _) in reviewed.iter_mut().skip(AI_REVIEWS_READ) {
        review.details_unavailable = Some(format!(
            "The AI's summary is read for {AI_REVIEWS_READ} hand-ins a call. Ask for a smaller \
             page_size to get this one."
        ));
    }
    reviewed.truncate(AI_REVIEWS_READ);
    if !who.may_call(METHOD) {
        let reason = if who.test_mode {
            "This is not available with a Test-mode key."
        } else {
            "This staff role is not allowed to read this."
        };
        for (review, _) in reviewed {
            review.details_unavailable = Some(reason.to_owned());
        }
        return;
    }
    let calls: Vec<Call> = reviewed
        .iter()
        .map(|(_, id)| Call::new(METHOD).param("id", id.as_str()))
        .collect();
    let mut sent = calls.clone().into_iter();
    let mut replies = match ctx.batch(calls).await {
        Ok(replies) => replies,
        Err(failure) => {
            for (review, _) in reviewed {
                review.details_unavailable = Some(failure.tool_text());
            }
            return;
        }
    };
    for (review, _) in reviewed {
        match common::taken::<AiReview>(ctx, &mut replies, &mut sent).await {
            Err(failure) => review.details_unavailable = Some(failure.tool_text()),
            Ok(read) => add_ai_outcome(review, read, scrub),
        }
    }
}

/// What the AI's own record adds to what the hand-in's row says about its review.
fn add_ai_outcome(review: &mut AiShown, read: AiReview, scrub: Scrub) {
    let Some(outcome) = read.outcome else {
        return;
    };
    let broke = outcome
        .reason
        .as_deref()
        .map(str::trim)
        .is_some_and(|reason| {
            reason.starts_with(AI_FAILURE.0) || reason == AI_FAILURE.1 || reason == AI_NOT_COMPLETED
        });
    // A finished review keeps its status, whatever an older record beside it says.
    if broke && review.status.as_deref() != Some("done") {
        review.status = Some("failed".to_owned());
    }
    review.reason = outcome
        .reason
        .as_deref()
        .map(|reason| without_the_failure(reason.trim()))
        .filter(|reason| !reason.is_empty())
        .map(|reason| scrub.text_cut(reason, AI_REASON_CHARS));
    review.possible_copy_percent = outcome.copy_of.and_then(|copy| copy.percent);
    if let Some(result) = outcome.result {
        review.summary = common::text_field(result.summary, AI_SUMMARY_CHARS, scrub);
        review.strengths = result.strengths.map(|strengths| {
            strengths
                .iter()
                .filter(|point| !point.trim().is_empty())
                .take(AI_STRENGTHS)
                .map(|point| scrub.text_cut(point.trim(), AI_POINT_CHARS))
                .collect()
        });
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

    const SUBMISSIONS: &str =
        include_str!("../../tests/fixtures/assignments__public_assignment_submissions.json");
    const DEFINITIONS: &str =
        include_str!("../../tests/fixtures/assignments__public_assignment_list.json");
    const FOR_APPLICATION: &str =
        include_str!("../../tests/fixtures/assignments__public_assignment_for_application.json");
    // The one `get_applicant` is tested with: the same read, read here once more.
    const AI_REVIEW: &str = include_str!("../../tests/fixtures/public_assignment_ai_review.json");

    fn rows() -> Vec<HandInRow> {
        let list: Submissions = serde_json::from_str(SUBMISSIONS).unwrap();
        list.items.unwrap()
    }

    fn row(value: Value) -> HandInRow {
        serde_json::from_value(value).unwrap()
    }

    fn in_a_list() -> Shaping {
        Shaping {
            one_person: false,
            whole_links: false,
            scrub: Scrub::masking_phones(),
        }
    }

    fn for_one_person() -> Shaping {
        Shaping {
            one_person: true,
            whole_links: true,
            scrub: Scrub::masking_phones(),
        }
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
        shape::assert_tolerant::<Submissions>(SUBMISSIONS);
        shape::assert_tolerant::<Definitions>(DEFINITIONS);
        shape::assert_tolerant::<PersonHandIns>(FOR_APPLICATION);
        shape::assert_tolerant::<AiReview>(AI_REVIEW);
    }

    #[test]
    fn a_row_of_the_list_keeps_what_a_list_shows_and_nothing_else() {
        let reviewed = rows()
            .into_iter()
            .find(|row| row.status() == Some("Reviewed") && row.submitted_at().is_some())
            .unwrap();
        let shown = serde_json::to_value(shown_hand_in(reviewed, in_a_list())).unwrap();
        assert_eq!(
            names(&shown),
            [
                "ai_review",
                "application_id",
                "application_status",
                "assignment_copy_id",
                "assignment_id",
                "batch",
                "due_at",
                "email",
                "handed_in",
                "latest_assignment_email",
                "name",
                "review",
                "role",
                "role_id",
                "schedule",
                "sent_at",
                "status",
                "title"
            ]
        );
        assert_eq!(
            names(&shown["handed_in"]),
            ["items", "late", "submitted_at"]
        );
        assert_eq!(
            names(&shown["review"]),
            ["decision", "reviewer", "score", "score_out_of"]
        );
        assert_eq!(
            names(&shown["ai_review"]),
            ["readiness", "score", "score_out_of", "status"]
        );
        for item in shown["handed_in"]["items"].as_array().unwrap() {
            assert!(item.get("value").is_none(), "a list shows no link: {item}");
        }
        let all = shown.to_string();
        for never in ["CANARY", "notes", "scores", "criteria", "college", "skills"] {
            assert!(!all.contains(never), "{never}: {all}");
        }
    }

    #[test]
    fn one_persons_row_holds_more_and_does_not_repeat_the_person() {
        let list: PersonHandIns = serde_json::from_str(FOR_APPLICATION).unwrap();
        let reviewed = list.items.unwrap().into_iter().nth(1).unwrap();
        let shown = serde_json::to_value(shown_hand_in(reviewed, for_one_person())).unwrap();
        assert_eq!(
            names(&shown),
            [
                "ai_review",
                "assignment_copy_id",
                "assignment_id",
                "due_at",
                "email_delivery",
                "extended_at",
                "handed_in",
                "last_reminder_at",
                "opened_at",
                "review",
                "sent_at",
                "status",
                "title"
            ]
        );
        assert_eq!(
            names(&shown["handed_in"]),
            [
                "applicant_notes",
                "first_submitted_at",
                "items",
                "late",
                "submitted_at",
                "version"
            ]
        );
        assert_eq!(
            shown["handed_in"]["items"],
            json!([
                {
                    "item": "GitHub repository",
                    "kind": "github",
                    "value": "https://github.com/asha-verma-example/landing-3d"
                },
                { "item": "Live deployment", "kind": "website", "value": "https://landing-3d.example.com" },
                // A recording at a meeting service is removed without a word about where it
                // was; a signed link is removed too, and its site is still named.
                { "item": "Video walkthrough", "kind": "video", "value": "[link removed]" },
                {
                    "item": "Slides (optional)",
                    "kind": "link",
                    "value": "[link removed: files.example.com]"
                }
            ])
        );
        assert_eq!(
            shown["review"],
            json!({
                "decision": "Qualified",
                "score": 24,
                "score_out_of": 30,
                "reviewer": "Kabir Sethi",
                "reviewed_at": "2026-12-03T12:00:00.000Z"
            })
        );
        assert_eq!(
            shown["ai_review"],
            json!({
                "status": "done",
                "score": 7.2,
                "score_out_of": 10,
                "readiness": "Ready with mentoring",
                "reviewed_at": "2026-12-02T15:44:10.000Z"
            })
        );
        assert!(!shown.to_string().contains("CANARY"), "{shown}");
    }

    #[test]
    fn a_link_in_a_list_is_shown_by_its_site() {
        let scrub = Scrub::masking_phones();
        for (link, site) in [
            (
                "https://github.com/asha-verma-example/landing-3d",
                Some("github.com"),
            ),
            ("https://www.YouTube.com/watch?v=abc", Some("youtube.com")),
            (
                "https://landing-3d.example.com:8443/path?x=1#top",
                Some("landing-3d.example.com"),
            ),
            (
                "https://user:secret@files.example.com/deck.pdf",
                Some("files.example.com"),
            ),
            ("landing.example.org/demo", Some("landing.example.org")),
            // A signed link: the site is all that is said, and the signature is not in it.
            (
                "https://files.example.com/a.pdf?X-Amz-Signature=HIDDENsignature",
                Some("files.example.com"),
            ),
            // A meeting or invite service is not named.
            (
                "https://us02web.zoom.us/rec/share/HIDDEN",
                Some("[link removed]"),
            ),
            (
                "https://join.slack.com/t/example/shared_invite/zt-HIDDEN",
                Some("[link removed]"),
            ),
            // What is not a link has no site.
            ("see my notes", None),
            ("localhost", None),
            ("https://[::1]/x", None),
            ("", None),
        ] {
            assert_eq!(site_of(link, scrub).as_deref(), site, "{link}");
        }
    }

    #[test]
    fn what_was_handed_in_is_only_what_the_assignment_asked_for() {
        let handed = |how: Shaping| {
            let row = row(json!({
                "submission": {
                    "repoUrl": "https://github.com/someone-example/repo",
                    "answer": "Because I like shipping things. Call me on 98765 43210.",
                    "empty": "   ",
                    "notAsked": "CANARY-not-asked-for",
                    "notes": "The demo needs a minute to wake up.",
                    "submittedAt": "2026-12-02T15:40:00.000Z",
                    "firstSubmittedAt": "2026-12-02T12:05:00.000Z",
                    "late": true,
                    "version": 3
                },
                "deliverables": [
                    { "id": "repoUrl", "label": "GitHub repository", "type": "github", "required": true, "hint": "CANARY-hint" },
                    { "id": "answer", "label": "Why this role?", "type": "text", "required": true },
                    { "id": "empty", "label": "Optional video", "type": "video", "required": false },
                    { "id": "missing", "label": "Never handed in", "type": "link", "required": false }
                ]
            }));
            serde_json::to_value(shown_hand_in(row, how).handed_in).unwrap()
        };
        assert_eq!(
            handed(in_a_list()),
            json!({
                "submitted_at": "2026-12-02T15:40:00.000Z",
                "late": true,
                "items": [
                    { "item": "GitHub repository", "kind": "github", "site": "github.com" },
                    {
                        "item": "Why this role?",
                        "kind": "text",
                        "excerpt": "Because I like shipping things. Call me on [phone removed]."
                    }
                ]
            })
        );
        assert_eq!(
            handed(for_one_person()),
            json!({
                "submitted_at": "2026-12-02T15:40:00.000Z",
                "first_submitted_at": "2026-12-02T12:05:00.000Z",
                "late": true,
                "version": 3,
                "items": [
                    {
                        "item": "GitHub repository",
                        "kind": "github",
                        "value": "https://github.com/someone-example/repo"
                    },
                    {
                        "item": "Why this role?",
                        "kind": "text",
                        "value": "Because I like shipping things. Call me on [phone removed]."
                    }
                ],
                "applicant_notes": "The demo needs a minute to wake up."
            })
        );
        // The caller's own choice about links is kept in both views.
        let sites_for_one_person = handed(Shaping {
            whole_links: false,
            ..for_one_person()
        });
        assert_eq!(
            sites_for_one_person["items"][0],
            json!({ "item": "GitHub repository", "kind": "github", "site": "github.com" })
        );
        let links_in_a_list = handed(Shaping {
            whole_links: true,
            ..in_a_list()
        });
        assert_eq!(
            links_in_a_list["items"][0]["value"],
            "https://github.com/someone-example/repo"
        );
        assert!(links_in_a_list["items"][1].get("value").is_none());
    }

    #[test]
    fn a_decision_made_in_bulk_has_no_score_and_nothing_it_is_out_of() {
        let shown = |review: Value| {
            serde_json::to_value(
                shown_hand_in(row(json!({ "review": review })), in_a_list()).review,
            )
            .unwrap()
        };
        assert_eq!(
            shown(json!({
                "scores": {}, "total": 0, "max": 0, "notes": "CANARY-notes", "decision": "Qualified",
                "bulk": true, "minResume": 9, "reviewerId": "ACC-CANARY", "reviewerName": "Meera Nair",
                "reviewedAt": "2026-12-20T05:00:00.000Z"
            })),
            json!({ "decision": "Qualified", "in_bulk": true, "reviewer": "Meera Nair" })
        );
        assert_eq!(
            shown(json!({ "total": 0, "max": 30, "decision": "Not qualified", "bulk": false })),
            json!({ "decision": "Not qualified", "score": 0, "score_out_of": 30 }),
            "nought of thirty is a score"
        );
        // Without what it is out of, a number of points says nothing and is not shown.
        assert_eq!(
            shown(json!({ "total": 24, "decision": "On hold" })),
            json!({ "decision": "On hold" })
        );
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let bare = || row(json!({ "id": "PAS-1", "applicationId": "OL-1", "name": "Asha Verma" }));
        assert_eq!(
            serde_json::to_value(shown_hand_in(bare(), in_a_list())).unwrap(),
            json!({ "assignment_copy_id": "PAS-1", "application_id": "OL-1", "name": "Asha Verma" }),
            "no hand-in, no review and no AI review are not \"none\""
        );
        assert_eq!(
            serde_json::to_value(shown_hand_in(bare(), for_one_person())).unwrap(),
            json!({ "assignment_copy_id": "PAS-1" })
        );
        // Something was handed in, and the read said nothing about what was asked for.
        let handed = row(
            json!({ "id": "PAS-1", "submission": { "submittedAt": "2026-12-02T15:40:00.000Z" } }),
        );
        assert_eq!(
            serde_json::to_value(shown_hand_in(handed, in_a_list())).unwrap(),
            json!({
                "assignment_copy_id": "PAS-1",
                "handed_in": { "submitted_at": "2026-12-02T15:40:00.000Z", "items": [] }
            })
        );
        let definition: Definition = serde_json::from_value(json!({ "id": "PA-1" })).unwrap();
        assert_eq!(
            serde_json::to_value(shown_definition(definition, &[], Scrub::masking_phones()))
                .unwrap(),
            json!({ "assignment_id": "PA-1" })
        );
    }

    #[test]
    fn a_status_fits_the_portals_own_word_or_a_group_of_them() {
        let with = |status: &str, handed_in: bool| {
            let submission = if handed_in {
                json!({ "submittedAt": "2026-12-02T15:40:00.000Z" })
            } else {
                Value::Null
            };
            row(json!({ "status": status, "submission": submission }))
        };
        let statuses = [
            "Not opened",
            "Opened",
            "Started",
            "Submitted",
            "Submitted late",
            "Missed",
            "Reviewed",
        ];
        for status in statuses {
            let asked: HandInStatus = serde_json::from_value(json!(status)).unwrap();
            assert_eq!(asked.as_stored(), status);
            for other in statuses {
                assert_eq!(
                    asked.fits(&with(other, false)),
                    other == status,
                    "{status} {other}"
                );
            }
        }
        let group = |name: &str| serde_json::from_value::<HandInStatus>(json!(name)).unwrap();
        for (status, awaiting, to_review) in [
            ("Not opened", true, false),
            ("Opened", true, false),
            ("Started", true, false),
            ("Submitted", false, true),
            ("Submitted late", false, true),
            ("Missed", false, false),
            ("Reviewed", false, false),
        ] {
            assert_eq!(
                group("awaiting_hand_in").fits(&with(status, false)),
                awaiting,
                "{status}"
            );
            assert_eq!(
                group("to_review").fits(&with(status, true)),
                to_review,
                "{status}"
            );
        }
        // Handed in is about the hand-in, not the status: a review can be recorded for someone
        // who handed in nothing.
        assert!(group("handed_in").fits(&with("Reviewed", true)));
        assert!(!group("handed_in").fits(&with("Reviewed", false)));
        assert!(group("handed_in").fits(&with("Submitted late", true)));
        assert!(!group("handed_in").fits(&with("Missed", false)));
        assert!(!group("handed_in").fits(&row(json!({ "submission": { "submittedAt": " " } }))));
        for wrong in ["submitted", "Handed in", "all", "waiting", ""] {
            assert!(
                serde_json::from_value::<HandInStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (sent, stored) in [
            ("Qualified", "Qualified"),
            ("Not qualified", "Not qualified"),
            ("On hold", "On hold"),
        ] {
            let decision: Decision = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(decision.as_stored(), stored);
        }
        for (sent, said) in [
            ("sent_at", "sent_at"),
            ("submitted_at", "submitted_at"),
            ("name", "name"),
            ("ai_score", "ai_score"),
            ("reviewer_score", "reviewer_score"),
        ] {
            let sort: HandInSort = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(sort.as_said(), said);
        }
    }

    #[test]
    fn rows_are_narrowed_and_sorted_as_asked() {
        let narrowing = |sort_by: HandInSort, descending: bool| Narrowing {
            status: None,
            decision: None,
            search: None,
            min_ai_score: None,
            sort_by,
            descending,
        };
        assert!(narrowing(HandInSort::SentAt, true).nothing_to_do());
        assert!(!narrowing(HandInSort::SentAt, false).nothing_to_do());
        assert!(!narrowing(HandInSort::Name, false).nothing_to_do());

        let ids = |rows: &[HandInRow]| -> Vec<String> {
            rows.iter()
                .map(|row| row.name.clone().unwrap_or_default())
                .collect()
        };
        let sorted = |sort_by: HandInSort, descending: bool| {
            let mut rows = rows();
            narrowing(sort_by, descending).sort(&mut rows);
            ids(&rows)
        };
        let newest_first = ids(&rows());
        assert_eq!(sorted(HandInSort::SentAt, true), newest_first);
        let mut oldest_first = newest_first.clone();
        oldest_first.reverse();
        assert_eq!(sorted(HandInSort::SentAt, false), oldest_first);

        // By name without regard to case; and whatever the direction, a row without the value
        // sorted by comes last.
        let mut by_name = newest_first.clone();
        by_name.sort_by_key(|name| name.to_lowercase());
        assert_eq!(sorted(HandInSort::Name, false), by_name);
        for descending in [true, false] {
            let mut rows = rows();
            narrowing(HandInSort::AiScore, descending).sort(&mut rows);
            let scores: Vec<Option<f64>> = rows.iter().map(|row| row.ai_score).collect();
            let scored: Vec<f64> = scores.iter().flatten().copied().collect();
            assert!(
                scored.len() >= 2 && scored.len() < scores.len(),
                "{scores:?}"
            );
            assert!(
                scores.iter().skip(scored.len()).all(Option::is_none),
                "those without a score come last: {scores:?}"
            );
            assert!(
                scored.windows(2).all(|pair| if descending {
                    pair[0] >= pair[1]
                } else {
                    pair[0] <= pair[1]
                }),
                "{scores:?}"
            );
            let mut rows = self::rows();
            narrowing(HandInSort::ReviewerScore, descending).sort(&mut rows);
            let shares: Vec<Option<f64>> = rows.iter().map(HandInRow::reviewer_share).collect();
            let known = shares.iter().flatten().count();
            assert!(
                known >= 1 && shares.iter().skip(known).all(Option::is_none),
                "{shares:?}"
            );
            let mut rows = self::rows();
            narrowing(HandInSort::SubmittedAt, descending).sort(&mut rows);
            let handed: Vec<Option<&str>> = rows.iter().map(HandInRow::submitted_at).collect();
            let known = handed.iter().flatten().count();
            assert!(
                known >= 2 && handed.iter().skip(known).all(Option::is_none),
                "{handed:?}"
            );
        }

        // A search looks in the name, the email, the role and the title, in any case.
        let one = row(json!({
            "name": "Asha Verma", "email": "asha.verma@example.com",
            "program": "Software Engineer Intern", "title": "Build a 3D landing page",
            "college": "CANARY-college"
        }));
        for needle in ["asha", "verma@example", "engineer", "3d landing"] {
            assert!(one.mentions(needle), "{needle}");
        }
        assert!(!one.mentions("canary"), "not in what is not read");
        assert!(!one.mentions("rohan"));
        // A reviewer's score is compared as a share: 4 of 5 is more than 20 of 30.
        let share = |total: u64, max: u64| {
            row(json!({ "review": { "total": total, "max": max } })).reviewer_share()
        };
        assert!(share(4, 5) > share(20, 30));
        assert_eq!(
            share(0, 0),
            None,
            "a decision without a scorecard has no share"
        );
        assert_eq!(ordered(Some(1), Some(2), false), Ordering::Less);
        assert_eq!(ordered(Some(1), Some(2), true), Ordering::Greater);
        for descending in [true, false] {
            assert_eq!(ordered(Some(1), None, descending), Ordering::Less);
            assert_eq!(ordered(None, Some(1), descending), Ordering::Greater);
            assert_eq!(ordered(None::<u8>, None, descending), Ordering::Equal);
        }
    }

    #[test]
    fn an_assignment_is_shown_without_its_brief_checklist_or_criteria_text() {
        let list: Definitions = serde_json::from_str(DEFINITIONS).unwrap();
        let roles = list.roles.unwrap();
        let shown: Vec<Value> = list
            .items
            .unwrap()
            .into_iter()
            .map(|row| {
                serde_json::to_value(shown_definition(row, &roles, Scrub::masking_phones()))
                    .unwrap()
            })
            .collect();
        assert_eq!(
            names(&shown[0]),
            [
                "accepts_late",
                "allows_changes",
                "archived",
                "asks_for",
                "assignment_id",
                "clock_starts",
                "handed_in",
                "reviewer_score_out_of",
                "roles",
                "scoring_criteria",
                "sent",
                "sent_automatically",
                "time_limit_hours",
                "title",
                "updated_at",
                "updated_by",
                "version"
            ]
        );
        assert_eq!(shown[0]["scoring_criteria"], 6);
        assert_eq!(shown[0]["reviewer_score_out_of"], 30, "1 to 5 points each");
        assert_eq!(shown[0]["clock_starts"], "when the email is sent");
        assert!(shown[0].get("start_within_days").is_none());
        // A clock the applicant starts says how long they have to start it.
        assert_eq!(shown[1]["clock_starts"], "when they press Start");
        assert_eq!(shown[1]["start_within_days"], 3);
        // A role that is not among the roles there are is still named by its id.
        let roles: Vec<&Value> = shown
            .iter()
            .flat_map(|definition| definition["roles"].as_array().unwrap())
            .collect();
        assert!(roles.iter().any(|role| role.get("role").is_none()));
        assert!(roles.iter().all(|role| role["role_id"].is_string()));
        let all = serde_json::to_string(&shown).unwrap();
        for never in [
            "CANARY",
            "\"brief\"",
            "\"checklist\"",
            "\"criteria\"",
            "\"hint\"",
            "sample",
            "reminder",
        ] {
            assert!(!all.contains(never), "{never}: {all}");
        }
    }

    #[test]
    fn the_ais_record_adds_its_summary_and_never_its_concerns_or_whom_a_copy_is_of() {
        let scrub = Scrub::masking_phones();
        let mut review = AiShown {
            status: Some("done".to_owned()),
            ..AiShown::default()
        };
        add_ai_outcome(&mut review, serde_json::from_str(AI_REVIEW).unwrap(), scrub);
        let shown = serde_json::to_value(&review).unwrap();
        assert_eq!(
            names(&shown),
            ["possible_copy_percent", "status", "strengths", "summary"]
        );
        assert_eq!(shown["possible_copy_percent"], 84);
        assert_eq!(shown["strengths"].as_array().unwrap().len(), AI_STRENGTHS);
        let all = shown.to_string();
        for never in ["CANARY", "OL-cccccccc", "concern", "identical"] {
            assert!(!all.contains(never), "{never}: {all}");
        }

        // A review that broke says so, without what the AI service answered.
        let mut broken = AiShown::default();
        add_ai_outcome(
            &mut broken,
            serde_json::from_value(json!({
                "outcome": { "reason": "The AI review failed: 401 CANARY-vendor-account", "result": null }
            }))
            .unwrap(),
            scrub,
        );
        assert_eq!(
            serde_json::to_value(&broken).unwrap(),
            json!({ "status": "failed", "reason": "The AI review failed." })
        );
        // The portal's other sentence for the same thing. Any other reason leaves the status.
        for (reason, status) in [
            ("The AI review could not be completed.", "failed"),
            ("The hand-in is a private repository.", "manual"),
        ] {
            let mut review = AiShown {
                status: Some("manual".to_owned()),
                ..AiShown::default()
            };
            add_ai_outcome(
                &mut review,
                serde_json::from_value(json!({ "outcome": { "reason": reason } })).unwrap(),
                scrub,
            );
            assert_eq!(review.status.as_deref(), Some(status), "{reason}");
            assert_eq!(review.reason.as_deref(), Some(reason));
        }
        // No record yet: nothing is added.
        let mut none = AiShown::default();
        add_ai_outcome(
            &mut none,
            serde_json::from_value(json!({ "status": "none" })).unwrap(),
            scrub,
        );
        assert_eq!(serde_json::to_value(&none).unwrap(), json!({}));
    }
}
