//! The Applications page: `search_applications` (the list) and `get_applicant` (one person).
//!
//! [`ApplicationRow`] (what is read of one application) and [`ApplicationSummary`] (what a list
//! shows of it) are here for every tool that lists applications. `get_applicant` reads the same
//! row and, beside it, the fields that belong to a read about one person.
//!
//! `get_applicant` is made of up to ten reads, sent as one batch: the application itself, and
//! one read for each part of the answer that needs one. Each part is decided from `whoami`
//! before anything is read, and each fails on its own: the answer holds the parts that worked
//! and says of the others why they are not there. Contact details and notes come from reads of
//! their own with `include`, because the staff API allows a key only a few of those.

use std::collections::BTreeMap;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::common::{
    self, Answer, BatchBasis, IdKind, NamedCount, Needs, Scope, Section, ToolError, ToolResult,
    ToolSpec,
};
use crate::{
    ctx::Ctx,
    scrub::{self, Scrub},
    server::AdminMcp,
    shape::{self, Both, Lenient, Nullable, Page, Tolerant, keep, shown},
    staff_api::{BatchReplies, Call, Include, StaffApiError, WhoAmI},
};

/// The list of applications. `application.list` needs `applications.read`.
pub(crate) const APPLICATIONS: Section = Section {
    name: "applications",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.list"],
};

pub(crate) const SEARCH_APPLICATIONS: ToolSpec = ToolSpec {
    name: "search_applications",
    sections: &[APPLICATIONS],
};

/// What every part of `get_applicant` rests on: the application itself.
const APPLICANT: Section = Section {
    name: "applicant",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get"],
};
/// Finding the application by the person's email goes through the list.
const APPLICANT_BY_EMAIL: Section = Section {
    name: "applicant",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.list"],
};

// The parts of `get_applicant`'s answer, each under the name it has in `sections` and in the
// answer. Every one needs the application as well.
const PROFILE: Section = Section {
    name: "profile",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get"],
};
const STATUS: Section = Section {
    name: "status",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get"],
};
const TIMELINE: Section = Section {
    name: "timeline",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get"],
};
const REVIEWS: Section = Section {
    name: "reviews",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get", "review.list"],
};
const AI_REVIEW: Section = Section {
    name: "ai_review",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get", "application.aiReview"],
};
const ASSIGNMENT: Section = Section {
    name: "assignment",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get", "publicAssignment.forApplication"],
};
/// `application.workflow` answers anyone but an admin with three nulls, which would read as "no
/// offer". So the offer and the onboarding are decided here, from `whoami`, and never asked for
/// on behalf of another role.
///
/// `whoami` can be up to 30 seconds old, though, and someone who was an admin a moment ago gets
/// those three nulls without any refusal. So `offer.versions` is always read beside
/// `application.workflow`, also when only the onboarding is asked for: that read refuses anyone
/// but an admin, and its answer is what tells "there is none" from "not yours to see".
const OFFER: Section = Section {
    name: "offer",
    needs: Needs::Admin,
    reads: &["application.get", "application.workflow", "offer.versions"],
};
const ONBOARDING: Section = Section {
    name: "onboarding",
    needs: Needs::Admin,
    reads: &["application.get", "application.workflow", "offer.versions"],
};
const EMAILS: Section = Section {
    name: "emails",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get", "application.emails"],
};
/// Applicants' resumes need `resumes.read`; `interns.resumes` opens those of people who joined.
/// Which of the two applies to this person is the staff API's decision.
const RESUME: Section = Section {
    name: "resume",
    needs: Needs::Any(&["resumes.read", "interns.resumes"]),
    reads: &["application.get", "application.resume"],
};
const CONTACT: Section = Section {
    name: "contact",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get"],
};
const NOTES: Section = Section {
    name: "notes",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get", "review.list"],
};

pub(crate) const GET_APPLICANT: ToolSpec = ToolSpec {
    name: "get_applicant",
    sections: &[
        PROFILE, STATUS, TIMELINE, REVIEWS, AI_REVIEW, ASSIGNMENT, OFFER, ONBOARDING, EMAILS,
        RESUME, CONTACT, NOTES,
    ],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&SEARCH_APPLICATIONS, &GET_APPLICANT];

const DEFAULT_PAGE_SIZE: u32 = 20;
const LARGEST_PAGE_SIZE: u32 = 50;
/// `application.list` cuts a search after escaping it, so the staff API takes 60 characters.
const QUERY_MAX_CHARS: usize = 60;
const SKILL_MAX_CHARS: usize = 80;
/// How many skills a row shows.
const SKILLS_SHOWN: usize = 8;
/// How many skills the counts show.
const TOP_SKILLS: usize = 15;

// ---------------------------------------------------------------------------------------------
// What is read of an application
// ---------------------------------------------------------------------------------------------

keep! {
    /// One application as `application.list` and `application.get` send it, as far as a list
    /// reads it. Staff get the stored document, so everything else it holds (phone, location,
    /// notes, bio, profile links, the timeline, avatar fields) is left out by not being here.
    pub struct ApplicationRow {
        pub id: String,
        pub name: String,
        pub email: String,
        /// The role's name.
        pub program: String,
        /// The role's id.
        pub program_id: String,
        pub schedule: String,
        /// The batch the application is in now: the one it was received in, until the person
        /// joins (they then go to the joining batch) or an admin moves them.
        pub batch: String,
        pub status: String,
        /// A UTC calendar day, `YYYY-MM-DD`.
        pub applied_on: String,
        pub status_changed_on: String,
        pub college: String,
        pub skills: Vec<String>,
        /// The AI's score of the resume, 0 to 10.
        pub ai_score: f64,
        pub ai_recommendation: String,
        pub ai_review_status: String,
        /// The reviewers' average, 0 to 5.
        pub score: f64,
        pub score_count: u64,
        pub assigned_to_name: String,
        pub bookmarked: bool,
        pub has_video: bool,
        /// Whether a resume file is stored. The staff API puts it where it removed the file's id.
        pub has_resume: bool,
        /// Ids of other applications that look like the same person. Only counted.
        pub possible_duplicates: Vec<String>,
        pub offer_reminder: OfferReminder,
        /// True on a Test-mode account. A regular key never gets one in a list, but opens one
        /// by its id like any other application.
        pub test: bool,
    }
}

keep! {
    /// On a row whose offer is open: when it expires and whether the reminder has gone out.
    /// Only admins get it.
    pub struct OfferReminder {
        pub expires_on: String,
        pub covered: bool,
        pub last_queued_at: String,
    }
}

keep! {
    struct ApplicationList {
        items: Vec<ApplicationRow>,
        total: u64,
        counts: Counts,
    }
}

keep! {
    struct Counts {
        statuses: BTreeMap<String, u64>,
        schedules: BTreeMap<String, u64>,
        programs: BTreeMap<String, u64>,
        with_video: u64,
        bookmarked: u64,
        ai_recommendations: BTreeMap<String, u64>,
        ai_pending: u64,
        skills: Vec<SkillCount>,
    }
}

keep! {
    struct SkillCount {
        name: String,
        count: u64,
    }
}

// ---------------------------------------------------------------------------------------------
// What a list shows of an application
// ---------------------------------------------------------------------------------------------

/// One application in a list: who, for which role, where it stands. No phone, location, notes,
/// bio, profile links or timeline: those belong to one-person tools.
///
/// A field the staff API did not send is left out, never written as `false` or `0`.
#[derive(Serialize)]
pub struct ApplicationSummary {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub application_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    /// The role's name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub batch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applied_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_changed_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub college: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
    /// How many skills were left out of `skills`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub more_skills: Option<usize>,
    /// The AI's score of the resume, 0 to 10.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ai_score: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ai_recommendation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ai_review_status: Option<String>,
    /// The average of the reviewers' scores, 0 to 5: another scale than `ai_score`, which is
    /// why it is not simply called `score`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reviewer_score: Option<f64>,
    /// How many reviewers that is the average of.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reviewer_score_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assigned_to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bookmarked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_video: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_resume: Option<bool>,
    /// How many other applications look like the same person.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicate_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offer_reminder: Option<OfferReminderSummary>,
}

#[derive(Serialize)]
pub struct OfferReminderSummary {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_on: Option<String>,
    /// Whether the reminder for this deadline has been sent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reminder_sent: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_reminder_at: Option<String>,
}

/// What the two scores of a row are out of. A list says it once, beside its rows: the two are on
/// different scales, and a reviewers' average of 4.5 is not weak beside an AI score of 8.4.
#[derive(Clone, Copy, Serialize)]
pub struct ScoreScales {
    ai_score: &'static str,
    reviewer_score: &'static str,
}

/// See [`ScoreScales`]. Add it to every answer that lists [`ApplicationSummary`] rows, as the
/// part `score_scales`.
pub const SCORE_SCALES: ScoreScales = ScoreScales {
    ai_score: "0 to 10",
    reviewer_score: "0 to 5 (the average of the reviewers' scores)",
};

/// What an AI score is out of: of a resume, of each thing a resume is scored on, of a hand-in.
const AI_SCORE_OUT_OF: u32 = 10;
/// What a reviewer's score is out of: each criterion, a reviewer's total and the average.
const REVIEWER_SCORE_OUT_OF: u32 = 5;

impl ApplicationSummary {
    /// Shapes one row. Each text is scrubbed and cut to the length its field can sensibly have;
    /// an id goes through `Scrub::id`, which leaves a real id alone, and the email address
    /// through `Scrub::email`, which leaves a whole address alone.
    pub fn from_row(row: ApplicationRow, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let all_skills = row.skills.unwrap_or_default();
        let skills: Vec<String> = all_skills
            .iter()
            .filter(|skill| !skill.trim().is_empty())
            .take(SKILLS_SHOWN)
            .map(|skill| scrub.text_cut(skill.trim(), 40))
            .collect();
        let more_skills = all_skills.len().saturating_sub(SKILLS_SHOWN);
        let id = |value: Option<String>| common::id_field(value, scrub);
        Self {
            application_id: id(row.id),
            name: text(row.name, 120),
            email: common::email_field(row.email, scrub),
            role: text(row.program, 120),
            role_id: id(row.program_id),
            schedule: text(row.schedule, 20),
            batch: text(row.batch, 120),
            status: text(row.status, 40),
            applied_on: text(row.applied_on, 30),
            status_changed_on: text(row.status_changed_on, 40),
            college: text(row.college, 160),
            skills,
            more_skills: (more_skills > 0).then_some(more_skills),
            ai_score: row.ai_score,
            ai_recommendation: text(row.ai_recommendation, 40),
            ai_review_status: text(row.ai_review_status, 20),
            reviewer_score: row.score,
            reviewer_score_count: row.score_count,
            assigned_to: text(row.assigned_to_name, 120),
            bookmarked: row.bookmarked,
            has_video: row.has_video,
            has_resume: row.has_resume,
            duplicate_count: row
                .possible_duplicates
                .map(|others| others.len())
                .filter(|count| *count > 0),
            offer_reminder: row.offer_reminder.map(|reminder| OfferReminderSummary {
                expires_on: text(reminder.expires_on, 40),
                reminder_sent: reminder.covered,
                last_reminder_at: text(reminder.last_queued_at, 40),
            }),
        }
    }
}

/// The counts of `include_counts`, over the same filters as the rows.
///
/// Every breakdown is a list of `{ "name", "count" }`, most first, and never a map from a name
/// to a number: the names are data (a status, a skill, a role's id), and data is not used as a
/// JSON key.
#[derive(Serialize)]
struct CountsSummary {
    #[serde(skip_serializing_if = "Option::is_none")]
    statuses: Option<Vec<NamedCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedules: Option<Vec<NamedCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    roles: Option<Vec<RoleCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ai_recommendations: Option<Vec<NamedCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ai_pending: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    with_video: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bookmarked: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    top_skills: Option<Vec<NamedCount>>,
}

#[derive(Serialize)]
struct RoleCount {
    role_id: String,
    count: u64,
}

impl CountsSummary {
    fn from_counts(counts: Counts, scrub: Scrub) -> Self {
        let named =
            |map: Option<BTreeMap<String, u64>>| map.map(|map| common::named_counts(map, scrub));
        let roles = counts.programs.map(|programs| {
            let mut roles: Vec<RoleCount> = programs
                .into_iter()
                .filter(|(role_id, _)| !role_id.trim().is_empty())
                .map(|(role_id, count)| RoleCount {
                    role_id: scrub.id(role_id.trim()),
                    count,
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
        // The staff API sends the skills with the most used first.
        let top_skills = counts.skills.map(|skills| {
            skills
                .into_iter()
                .filter_map(|skill| {
                    Some(NamedCount {
                        name: scrub.text_cut(skill.name?.trim(), 40),
                        count: skill.count?,
                    })
                })
                .take(TOP_SKILLS)
                .collect()
        });
        Self {
            statuses: named(counts.statuses),
            schedules: named(counts.schedules),
            roles,
            ai_recommendations: named(counts.ai_recommendations),
            ai_pending: counts.ai_pending,
            with_video: counts.with_video,
            bookmarked: counts.bookmarked,
            top_skills,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

/// Where an application stands. `application.list` compares the status exactly as written, so
/// these are the portal's own spellings.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum ApplicationStatus {
    Applied,
    #[serde(rename = "Under Review")]
    UnderReview,
    Shortlisted,
    Selected,
    Joined,
    Rejected,
    Declined,
    Withdrawn,
}

impl ApplicationStatus {
    /// The status as the portal stores it.
    pub const fn as_stored(self) -> &'static str {
        match self {
            Self::Applied => "Applied",
            Self::UnderReview => "Under Review",
            Self::Shortlisted => "Shortlisted",
            Self::Selected => "Selected",
            Self::Joined => "Joined",
            Self::Rejected => "Rejected",
            Self::Declined => "Declined",
            Self::Withdrawn => "Withdrawn",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum Schedule {
    FullTime,
    PartTime,
}

impl Schedule {
    pub const fn as_stored(self) -> &'static str {
        match self {
            Self::FullTime => "full_time",
            Self::PartTime => "part_time",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum Assignee {
    Me,
    Unassigned,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum AiRecommendation {
    #[serde(rename = "Strongly recommended")]
    StronglyRecommended,
    Recommended,
    Maybe,
    #[serde(rename = "Not recommended")]
    NotRecommended,
    #[serde(rename = "Needs manual review")]
    NeedsManualReview,
    #[serde(rename = "pending")]
    Pending,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum AiReviewStatus {
    Unreviewed,
    Pending,
    Done,
    Manual,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum AssignmentFilter {
    #[serde(rename = "handed_in")]
    HandedIn,
    #[serde(rename = "to_review")]
    ToReview,
    Qualified,
    #[serde(rename = "Not qualified")]
    NotQualified,
    #[serde(rename = "On hold")]
    OnHold,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum SortBy {
    AppliedOn,
    Name,
    Role,
    College,
    Status,
    ReviewerScore,
    AiScore,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum SortDirection {
    Asc,
    Desc,
}

/// The arguments of `search_applications`. Every one is optional; the comments are what an AI
/// model reads. It has no `Debug`: a query can be a person's name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SearchApplicationsArgs {
    /// Text to look for in the name, email, college, role name, status, application id and
    /// skills (any part of them, upper or lower case). At most 60 characters. With a query and
    /// no batch, every batch is searched.
    #[serde(default)]
    #[schemars(with = "String")]
    pub query: Option<String>,
    /// Only applications in this status. Leave out for every status.
    #[serde(default)]
    #[schemars(with = "ApplicationStatus")]
    pub status: Option<ApplicationStatus>,
    /// Only applications for this internship role: the role_id shown in the rows, for example
    /// software-engineer. Not the role's name.
    #[serde(default)]
    #[schemars(with = "String")]
    pub role_id: Option<String>,
    /// Only full-time or only part-time applications.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// The batch the applications are in now, by its name (for example "Batch 2"), or "all" for
    /// every batch. Left out: the current batch (the one new applications go to) when browsing,
    /// every batch when a query is given. An application is in the batch it was received in
    /// until the person joins or an admin moves them: people who joined are counted in the
    /// batch they joined, so this is not "everyone who applied in that batch".
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// "me": applications assigned to the staff member of this key. "unassigned": applications
    /// assigned to nobody.
    #[serde(default)]
    #[schemars(with = "Assignee")]
    pub assignee: Option<Assignee>,
    /// true: only bookmarked applications. Cannot be false.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub bookmarked: Option<bool>,
    /// true: only applications with an intro video. false: only those without one.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub has_video: Option<bool>,
    /// true: only applications with a stored resume. false: only those without one.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub has_resume: Option<bool>,
    /// Only applications that list this skill (any part of the skill's name). At most 80
    /// characters.
    #[serde(default)]
    #[schemars(with = "String")]
    pub skill: Option<String>,
    /// Only applications received on or after this day, YYYY-MM-DD. Days are UTC days as the
    /// portal stores them: an application received before 05:30 India time carries the day
    /// before.
    #[serde(default)]
    #[schemars(with = "String")]
    pub applied_from: Option<String>,
    /// Only applications received on or before this day, YYYY-MM-DD (a UTC day).
    #[serde(default)]
    #[schemars(with = "String")]
    pub applied_to: Option<String>,
    /// Only applications with this AI recommendation. "pending": the AI review has not finished.
    #[serde(default)]
    #[schemars(with = "AiRecommendation")]
    pub ai_recommendation: Option<AiRecommendation>,
    /// Only applications whose AI resume review is in this state. "unreviewed": never reviewed.
    /// "manual": the AI could not review it and a person has to.
    #[serde(default)]
    #[schemars(with = "AiReviewStatus")]
    pub ai_review_status: Option<AiReviewStatus>,
    /// Only applications with an AI score of at least this, 0 to 10.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 0, max = 10))]
    pub ai_score_min: Option<u32>,
    /// Only applications with an AI score of at most this, 0 to 10.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 0, max = 10))]
    pub ai_score_max: Option<u32>,
    /// true: only people who still need an offer (no open and no accepted offer). Use it with
    /// status "Selected" for "selected, no offer sent yet". Cannot be false.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub without_offer: Option<bool>,
    /// By public assignment: "handed_in" (handed in), "to_review" (handed in, not reviewed yet),
    /// or the review's decision.
    #[serde(default)]
    #[schemars(with = "AssignmentFilter")]
    pub assignment: Option<AssignmentFilter>,
    /// What to sort by. Left out: applied_on. reviewer_score is the reviewers' average (0 to
    /// 5), ai_score the AI's score of the resume (0 to 10).
    #[serde(default)]
    #[schemars(with = "SortBy")]
    pub sort_by: Option<SortBy>,
    /// Sort direction. Left out: desc (newest or highest first).
    #[serde(default)]
    #[schemars(with = "SortDirection")]
    pub sort_dir: Option<SortDirection>,
    /// Which page, from 1. Left out: 1.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100000))]
    pub page: Option<u32>,
    /// Rows per page, 1 to 50. Left out: 20.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 50))]
    pub page_size: Option<u32>,
    /// true: also return counts per status, schedule, role, AI recommendation and skill. The
    /// counts cover the same filters as the rows, so leave status out to get a count for every
    /// status. With counts, rows do not carry the deadline of an open offer.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub include_counts: Option<bool>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const NARROW_BY: &str = "Narrow the search with status, role_id, schedule, batch or query.";

#[tool_router(router = tool_router_applications, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "search_applications",
        title = "Search and filter applications",
        description = "Applications page: search and filter applications. Returns one row per \
            application (application_id, name, email, role, role_id, schedule, batch, status, \
            day received, college, skills, ai_score and recommendation, reviewer_score, \
            assignee, bookmark, video and resume flags, possible duplicates, for admins an open \
            offer's deadline), a page block with the total and, with include_counts, counts per \
            status, schedule, role, AI recommendation and skill. ai_score is 0 to 10; \
            reviewer_score, the reviewers' average, is 0 to 5. Use it to find a person by name \
            or email, and for who is waiting for review (status Applied or Under Review), who is \
            selected without an offer (status Selected with without_offer), or what is assigned \
            to me. Without batch it lists the current batch, or every batch with a query. \
            People who joined are counted in the batch they joined. It never returns phone \
            numbers, locations, notes, bios or profile links: use get_applicant for one person. \
            Needs the applications.read permission.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn search_applications(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<SearchApplicationsArgs>,
    ) -> CallToolResult {
        common::finished(search(&ctx, args).await)
    }

    #[tool(
        name = "get_applicant",
        title = "One applicant in detail",
        description = "Applications page, one applicant: opens one application by its \
            application_id or by the person's exact email address. Returns the applicant (id, \
            name, email) and the sections asked for; the sections argument says what each one \
            holds. Without sections: profile, status (with the interview time, taken from the \
            application timeline), timeline, reviews, ai_review, assignment, and for admins \
            offer and onboarding. Only when listed in sections: emails, resume (file name, type \
            and size, never its contents), contact (phone and location) and notes (staff notes \
            and reviewer comments); ask for contact and notes only when the question needs \
            them. AI scores are 0 to 10, reviewer scores 0 to 5. A section this role may not \
            see, or that could not be read, says so and is never shown as empty. When several \
            applications share the email, it returns that list instead: call again with one \
            application_id. To find someone by name, use search_applications first. Needs the \
            applications.read permission.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_applicant(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<GetApplicantArgs>,
    ) -> CallToolResult {
        common::finished(applicant(&ctx, args).await)
    }
}

async fn search(ctx: &Ctx, args: SearchApplicationsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let query = common::text_arg("query", args.query, QUERY_MAX_CHARS)?;
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let role_id = common::plain_id_arg("role_id", args.role_id)?;
    let skill = common::text_arg("skill", args.skill, SKILL_MAX_CHARS)?;
    let applied_from = common::day_arg("applied_from", args.applied_from)?;
    let applied_to = common::day_arg("applied_to", args.applied_to)?;
    if let (Some(from), Some(to)) = (applied_from, applied_to)
        && from > to
    {
        return Err(ToolError::invalid(
            "applied_from is after applied_to. Give the earlier day as applied_from.",
        ));
    }
    let ai_score_min = common::number_arg("ai_score_min", args.ai_score_min, 0..=10)?;
    let ai_score_max = common::number_arg("ai_score_max", args.ai_score_max, 0..=10)?;
    if let (Some(least), Some(most)) = (ai_score_min, ai_score_max)
        && least > most
    {
        return Err(ToolError::invalid(
            "ai_score_min is larger than ai_score_max. Give the lower score as ai_score_min.",
        ));
    }
    let bookmarked = common::only_true(
        "bookmarked",
        args.bookmarked,
        "it lists only bookmarked applications",
    )?;
    let without_offer = common::only_true(
        "without_offer",
        args.without_offer,
        "it lists only people who still need an offer",
    )?;
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;
    let include_counts = args.include_counts == Some(true);

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    if let Some(reason) = APPLICATIONS.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(APPLICATIONS.name, reason)
            .finish(ctx));
    }

    let schedule = args.schedule.map(Schedule::as_stored);
    let mut scope = Scope::for_batch(ctx, &who, batch, query.is_some(), BatchBasis::Application)
        .await?
        .with_schedule(schedule);

    let call = Call::new("application.list")
        .param("page", page)
        .param("pageSize", page_size)
        .param_if("query", query)
        .param_if("status", args.status.map(ApplicationStatus::as_stored))
        .param_if("programId", role_id)
        .param_if("schedule", schedule)
        .param_if("batch", scope.batch())
        .param_if(
            "assignee",
            args.assignee.map(|assignee| match assignee {
                Assignee::Me => "me",
                Assignee::Unassigned => "unassigned",
            }),
        )
        .param_if("bookmarked", bookmarked.then_some(true))
        .param_if("video", args.has_video.map(with_or_without))
        .param_if("aiResume", args.has_resume.map(with_or_without))
        .param_if("skill", skill)
        .param_if("dateFrom", applied_from.map(|day| day.to_string()))
        .param_if("dateTo", applied_to.map(|day| day.to_string()))
        .param_if(
            "aiRecommendation",
            args.ai_recommendation
                .map(|recommendation| match recommendation {
                    AiRecommendation::StronglyRecommended => "Strongly recommended",
                    AiRecommendation::Recommended => "Recommended",
                    AiRecommendation::Maybe => "Maybe",
                    AiRecommendation::NotRecommended => "Not recommended",
                    AiRecommendation::NeedsManualReview => "Needs manual review",
                    AiRecommendation::Pending => "pending",
                }),
        )
        .param_if(
            "aiReviewStatus",
            args.ai_review_status.map(|status| match status {
                AiReviewStatus::Unreviewed => "unreviewed",
                AiReviewStatus::Pending => "pending",
                AiReviewStatus::Done => "done",
                AiReviewStatus::Manual => "manual",
            }),
        )
        .param_if("aiScoreMin", ai_score_min)
        .param_if("aiScoreMax", ai_score_max)
        .param_if("withoutOffer", without_offer.then_some(true))
        .param_if(
            "assignment",
            args.assignment.map(|assignment| match assignment {
                AssignmentFilter::HandedIn => "handed_in",
                AssignmentFilter::ToReview => "to_review",
                AssignmentFilter::Qualified => "Qualified",
                AssignmentFilter::NotQualified => "Not qualified",
                AssignmentFilter::OnHold => "On hold",
            }),
        )
        .param_if(
            "sortField",
            args.sort_by.map(|sort| match sort {
                SortBy::AppliedOn => "appliedOn",
                SortBy::Name => "name",
                SortBy::Role => "program",
                SortBy::College => "college",
                SortBy::Status => "status",
                SortBy::ReviewerScore => "score",
                SortBy::AiScore => "aiScore",
            }),
        )
        .param_if(
            "sortDirection",
            args.sort_dir.map(|direction| match direction {
                SortDirection::Asc => "asc",
                SortDirection::Desc => "desc",
            }),
        )
        .param_if("facets", include_counts.then_some(true));

    let list = ctx
        .call::<ApplicationList>(call)
        .await
        .map_err(|failure| {
            let too_large = failure.code() == "RESPONSE_TOO_LARGE";
            let error = ToolError::from(failure);
            if too_large {
                error.and("Ask for a smaller page_size.").and(NARROW_BY)
            } else {
                error
            }
        })?
        .data;
    let rows = common::required(list.items)?;
    let total = common::required(list.total)?;
    if total == 0 {
        scope.nothing_found(ctx).await?;
    }

    let scrub = Scrub::masking_phones();
    let mut answer = Answer::new(scope)
        .rows(
            APPLICATIONS.name,
            rows.into_iter()
                .map(|row| ApplicationSummary::from_row(row, scrub)),
            Page::new(page, page_size, total),
        )
        .section("score_scales", SCORE_SCALES)
        .narrow_by(NARROW_BY);
    if include_counts {
        let counts = common::required(list.counts)?;
        answer = answer.section("counts", CountsSummary::from_counts(counts, scrub));
    }
    Ok(answer.finish(ctx))
}

fn with_or_without(with: bool) -> &'static str {
    if with { "with" } else { "without" }
}

// ---------------------------------------------------------------------------------------------
// One applicant: arguments
// ---------------------------------------------------------------------------------------------

// The parts of `get_applicant`'s answer. (Not a doc comment: it would be served to the client
// as the description of every item of `sections`, beside the argument's own.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum ApplicantSection {
    Profile,
    Status,
    Timeline,
    Reviews,
    AiReview,
    Assignment,
    Offer,
    Onboarding,
    Emails,
    Resume,
    Contact,
    Notes,
}

impl ApplicantSection {
    /// Every part, in the order an answer is put together.
    const ALL: [Self; 12] = [
        Self::Profile,
        Self::Status,
        Self::Timeline,
        Self::Reviews,
        Self::AiReview,
        Self::Assignment,
        Self::Offer,
        Self::Onboarding,
        Self::Emails,
        Self::Resume,
        Self::Contact,
        Self::Notes,
    ];

    /// What an answer holds when `sections` is left out. The other four are larger or more
    /// private, and come only when asked for.
    const DEFAULT: [Self; 8] = [
        Self::Profile,
        Self::Status,
        Self::Timeline,
        Self::Reviews,
        Self::AiReview,
        Self::Assignment,
        Self::Offer,
        Self::Onboarding,
    ];

    /// The part's name in the answer, what it needs from the role and what it reads.
    const fn spec(self) -> &'static Section {
        match self {
            Self::Profile => &PROFILE,
            Self::Status => &STATUS,
            Self::Timeline => &TIMELINE,
            Self::Reviews => &REVIEWS,
            Self::AiReview => &AI_REVIEW,
            Self::Assignment => &ASSIGNMENT,
            Self::Offer => &OFFER,
            Self::Onboarding => &ONBOARDING,
            Self::Emails => &EMAILS,
            Self::Resume => &RESUME,
            Self::Contact => &CONTACT,
            Self::Notes => &NOTES,
        }
    }
}

/// The arguments of `get_applicant`. It has no `Debug`: they name a person.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GetApplicantArgs {
    /// The application's id. It starts with "OL-" and is in every row that names a person. Give
    /// this or email, not both.
    #[serde(default)]
    #[schemars(with = "String")]
    pub application_id: Option<String>,
    /// The person's whole email address, as on their application. Every batch is searched. When
    /// several applications have this address, they are listed and none is opened: call again
    /// with the application_id of the one you want.
    #[serde(default)]
    #[schemars(with = "String")]
    pub email: Option<String>,
    /// The parts to return. Left out or empty: profile, status, timeline, reviews, ai_review,
    /// assignment, offer and onboarding. profile: role, batch, college, skills, bio, LinkedIn,
    /// GitHub and video links, the person's other applications. status: status, dates, AI and
    /// reviewer scores, who it is assigned to, the interview time. timeline: the last 15
    /// entries. reviews: rubric, average, each reviewer's scores. ai_review: the AI's view of
    /// the resume (score, recommendation, summary, strengths, concerns; not the education and
    /// work history it read off the resume). assignment: the newest public assignment hand-ins
    /// (links, review decision, AI score). offer, admins only: terms, deadline, decision,
    /// versions. onboarding, admins only: form, documents, whether they joined as an intern.
    /// Only when listed here: emails (the 20 newest emails sent to them; their text is not
    /// stored), resume, contact (phone and location) and notes (staff notes and reviewer
    /// comments). contact and notes are private: list them only when the question needs them.
    /// One key can read them about 10 times in 10 minutes.
    #[serde(default)]
    #[schemars(with = "Vec<ApplicantSection>")]
    pub sections: Option<Vec<ApplicantSection>>,
}

// ---------------------------------------------------------------------------------------------
// One applicant: what is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// What `application.get` sends beside the row a list reads: the fields that belong to a
    /// read about one person. Read from the same reply as [`ApplicationRow`].
    struct ApplicantDetail {
        bio: String,
        linkedin: String,
        github: String,
        video_url: String,
        /// How the application came in: `Website` or `Invite`.
        source: String,
        /// What the person wrote when they withdrew.
        withdrawal_reason: String,
        history: Vec<TimelineEntry>,
        other_applications: Vec<OtherApplication>,
    }
}

keep! {
    /// What `application.get` adds when it is asked for contact details or notes.
    struct ApplicantPrivate {
        phone: String,
        location: String,
        notes: Vec<StaffNote>,
        /// With notes, the timeline also has what staff typed into six kinds of entry.
        history: Vec<TimelineEntry>,
    }
}

keep! {
    struct TimelineEntry {
        title: String,
        date: String,
        detail: String,
    }
}

keep! {
    /// Another application of the same person, to another role.
    struct OtherApplication {
        id: String,
        program: String,
        program_id: String,
        status: String,
        applied_on: String,
    }
}

keep! {
    struct StaffNote {
        text: String,
        author: String,
        date: String,
    }
}

// `review.list`: the rubric and each reviewer's score sheet. `mine` is one of the sheets again.
keep! {
    struct ReviewList {
        rubric: Vec<RubricCriterion>,
        reviews: Vec<ReviewSheet>,
        average: f64,
    }
}

keep! {
    struct RubricCriterion {
        id: String,
        label: String,
        weight: u64,
    }
}

keep! {
    struct ReviewSheet {
        reviewer_name: String,
        /// By criterion id.
        scores: BTreeMap<String, f64>,
        /// Only with include: notes.
        comment: String,
        total: f64,
        updated_on: String,
    }
}

// `application.aiReview`: the AI's review of the resume. What it read off the resume (the
// person's contact block, education, work history, projects, skills and links) is not read.
keep! {
    struct AiReview {
        status: String,
        completed_at: String,
        outcome: AiOutcome,
    }
}

keep! {
    struct AiOutcome {
        recommendation: String,
        score: f64,
        reason: String,
        extraction: AiExtraction,
        result: AiResult,
    }
}

keep! {
    struct AiExtraction {
        method: String,
        pages: u64,
        warnings: Vec<String>,
    }
}

keep! {
    struct AiResult {
        scores: AiScores,
        summary: String,
        strengths: Vec<String>,
        concerns: Vec<String>,
        confidence: f64,
    }
}

keep! {
    /// The five things a resume is scored on, 0 to 10 each.
    struct AiScores {
        skills_fit: f64,
        projects: f64,
        experience: f64,
        education: f64,
        presentation: f64,
    }
}

// `publicAssignment.forApplication`: one row per assignment the person was sent. The brief, the
// checklist, the scoring criteria and the copy of the person's profile on each row are not read.
keep! {
    struct HandIns {
        items: Vec<HandInRow>,
    }
}

keep! {
    struct HandInRow {
        /// The id of this person's copy of the assignment: `PAS-...`.
        id: String,
        title: String,
        status: String,
        sent_at: String,
        due_at: String,
        start_by: String,
        started_at: String,
        opened_at: String,
        extended_at: String,
        /// What was handed in, by the id of each item the assignment asked for.
        submission: BTreeMap<String, Plain>,
        review: HandInReview,
        delivery: Delivery,
        deliverables: Vec<Deliverable>,
        ai_score: f64,
        ai_readiness: String,
        ai_review_status: String,
        ai_reviewed_on: String,
    }
}

keep! {
    struct HandInReview {
        total: u64,
        max: u64,
        decision: String,
        reviewer_name: String,
        reviewed_at: String,
    }
}

keep! {
    /// How the email with the assignment went.
    struct Delivery {
        status: String,
        at: String,
    }
}

keep! {
    /// One thing an assignment asks for: a repository, a live site, a video, a written answer.
    struct Deliverable {
        id: String,
        label: String,
        #[serde(rename = "type")]
        kind: String,
    }
}

/// One plain value of a map whose keys are not known in advance.
enum Plain {
    Text(String),
    Flag(bool),
    Number(f64),
}

impl Tolerant for Plain {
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

// `publicAssignment.aiReview`: the AI's view of one hand-in. Its concerns are not read: the
// first of them can name another applicant, and so can `copyOf`, of which only the share stays.
keep! {
    struct HandInAiReview {
        outcome: HandInAiOutcome,
    }
}

keep! {
    struct HandInAiOutcome {
        reason: String,
        result: HandInAiResult,
        copy_of: CopyOf,
    }
}

keep! {
    struct HandInAiResult {
        summary: String,
        strengths: Vec<String>,
    }
}

keep! {
    struct CopyOf {
        percent: u64,
    }
}

// `application.workflow`: the offer, the onboarding form and the intern record, each `null`
// when there is none. Anyone but an admin gets three nulls, so it is only read for an admin.
keep! {
    struct Workflow {
        offer: Nullable<Offer>,
        onboarding: Nullable<OnboardingForm>,
        intern: Nullable<InternRecord>,
    }
}

keep! {
    /// The offer as it stands. The message and the reason staff wrote, the agreement note and
    /// the receipt of the policy acceptance (typed name, address, browser) are not read.
    struct Offer {
        /// `Sent` (waiting for the person's decision), `Accepted`, `Declined` or `Withdrawn`.
        status: String,
        /// `instant` or `direct`; a normal offer has none.
        route: String,
        current_version: u64,
        latest_version: u64,
        start_on: String,
        end_on: String,
        duration_label: String,
        stipend: u64,
        stipend_period: String,
        pay_type: String,
        sent_on: String,
        expires_on: String,
        extended_on: String,
        previous_expires_on: String,
        decided_on: String,
        /// What the person wrote when they decided.
        decision_reason: String,
        policy: OfferPolicy,
        policy_acceptance: PolicyReceipt,
        pending_revision: OfferVersion,
    }
}

keep! {
    struct OfferPolicy {
        version: String,
    }
}

keep! {
    struct PolicyReceipt {
        accepted_at: String,
    }
}

keep! {
    /// One version of an offer's terms: a row of `offer.versions`, and the revision that waits
    /// for the person's decision.
    struct OfferVersion {
        version: u64,
        status: String,
        decision: String,
        route: String,
        start_on: String,
        end_on: String,
        duration_label: String,
        stipend: u64,
        stipend_period: String,
        pay_type: String,
        sent_on: String,
        expires_on: String,
        decided_on: String,
    }
}

keep! {
    /// The onboarding form. Its phone, location, skills and file ids are not read.
    struct OnboardingForm {
        status: String,
        submitted_on: String,
        approved_on: String,
        acknowledged: bool,
        has_resume: bool,
        /// By the id of the checklist item.
        documents: BTreeMap<String, OnboardingDocument>,
    }
}

keep! {
    /// One uploaded document. Its file name and the reviewer's note are not read.
    struct OnboardingDocument {
        status: String,
        uploaded_on: String,
        reviewed_on: String,
        has_attachment: bool,
    }
}

keep! {
    struct InternRecord {
        status: String,
        batch: String,
        joined_on: String,
        start_on: String,
        end_on: String,
        completed_on: String,
        mentor_name: String,
    }
}

// `application.emails`: what the person was sent, newest first. The text of an email is not
// stored anywhere.
keep! {
    struct EmailList {
        items: Vec<EmailRow>,
    }
}

keep! {
    struct EmailRow {
        label: String,
        to: String,
        status: String,
        error: String,
        at: String,
    }
}

// `application.resume`: the file's name, type and size. `null` when no resume is on file.
keep! {
    struct ResumeReply {
        resume: Nullable<ResumeFile>,
    }
}

keep! {
    struct ResumeFile {
        name: String,
        #[serde(rename = "type")]
        kind: String,
        size: u64,
        status: String,
        uploaded_at: String,
    }
}

// ---------------------------------------------------------------------------------------------
// One applicant: what is shown
// ---------------------------------------------------------------------------------------------

/// How many of each thing one answer shows. Together they keep an ordinary answer far below
/// [`shape::TARGET_BYTES`]; the rare answer in which every text is long is shortened to fit.
const PROFILE_SKILLS: usize = 20;
const BIO_CHARS: usize = 600;
const LINK_CHARS: usize = 300;
const OTHER_APPLICATIONS_SHOWN: usize = 5;
const DUPLICATES_SHOWN: usize = 5;
const TIMELINE_SHOWN: usize = 15;
const TIMELINE_DETAIL_CHARS: usize = 200;
const REVIEWERS_SHOWN: usize = 10;
/// A rubric has 1 to 8 criteria.
const RUBRIC_CRITERIA: usize = 8;
const COMMENT_CHARS: usize = 300;
const NOTES_SHOWN: usize = 10;
const NOTE_CHARS: usize = 500;
const AI_POINTS: usize = 8;
const AI_POINT_CHARS: usize = 240;
const AI_SUMMARY_CHARS: usize = 800;
const HAND_INS_SHOWN: usize = 3;
const HAND_IN_ITEMS: usize = 6;
const HAND_IN_TEXT_CHARS: usize = 500;
const HAND_IN_AI_SUMMARY_CHARS: usize = 600;
const HAND_IN_AI_STRENGTHS: usize = 3;
const OFFER_VERSIONS_SHOWN: usize = 5;
const DOCUMENTS_SHOWN: usize = 20;
const EMAILS_SHOWN: usize = 20;
const EMAIL_ERROR_CHARS: usize = 200;
const MATCHES_SHOWN: usize = 20;
/// How many rows the search for an email address asks for: one page, the largest there is.
const EMAIL_LOOKUP_ROWS: u64 = 100;

/// The kinds of timeline entry whose detail a staff member typed (the reason beside an offer or
/// a revision, why an interview was cancelled, how an enrolment was agreed). The staff API
/// sends that text only with notes; this server shows it only with notes, whatever arrives.
const STAFF_TYPED_ENTRIES: [&str; 6] = [
    "Internship offer accepted in person",
    "Offer sent",
    "Instant offer sent",
    "Offer schedule revision proposed",
    "Offer revision withdrawn",
    "Interview cancelled",
];

/// The portal writes an interview's time into the application's timeline and nowhere else that
/// can be read here. Every answer that shows it says so.
const INTERVIEW_SOURCE: &str = "from the application timeline";
const INTERVIEW_SET: [&str; 2] = ["Interview scheduled", "Interview rescheduled"];
const INTERVIEW_CANCELLED: &str = "Interview cancelled";
const INTERVIEW_SENTENCE: (&str, &str) = ("Interview scheduled for ", ".");

/// The names of the five things the AI scores a resume on, by the staff API's ids.
const AI_CRITERIA: [&str; 5] = [
    "Skills fit",
    "Projects and hands-on work",
    "Experience",
    "Education",
    "Resume clarity",
];

/// Two sentences the AI review adds when the resume seems to be someone else's. Written out in
/// full they quote the name and the email on the resume, which are never shown.
const RESUME_IDENTITY_CONCERNS: [(&str, &str); 2] = [
    (
        "The name on the resume (",
        "The name on the resume doesn't match the applicant. Check the right file was uploaded.",
    ),
    (
        "The resume email (",
        "The resume email differs from the application email.",
    ),
];
/// A review that broke says what the AI service answered, which can name an account.
const AI_FAILURE: (&str, &str) = ("The AI review failed: ", "The AI review failed.");

const NARROW_SECTIONS: &str = "Ask for fewer sections at a time: list only the ones you need in \
    sections.";
const SEVERAL_MATCHES: &str = "Several applications have this email address, so none was \
    opened. Call get_applicant again with the application_id of the one you want.";

/// One piece of a section that comes from a read of its own: what was read, or why it could not
/// be. A failed piece is never left out, and never written as empty.
#[derive(Serialize)]
#[serde(untagged)]
enum Part<T> {
    Told(T),
    Missing { available: bool, reason: String },
}

impl<T> Part<T> {
    fn failed(failure: &StaffApiError) -> Self {
        Self::Missing {
            available: false,
            reason: failure.tool_text(),
        }
    }

    /// What was read, or "the reply could not be read" when the field is not in it.
    fn told(part: Option<T>) -> Self {
        part.map_or_else(|| Self::failed(&UNREADABLE), Self::Told)
    }
}

/// A reply that lacks the part a section is made of.
static UNREADABLE: StaffApiError = StaffApiError::Unreadable { status: 200 };

/// The same as a failed tool call, for a reply the whole answer rests on.
fn unreadable() -> ToolError {
    StaffApiError::Unreadable { status: 200 }.into()
}

shown! {
    /// Who the answer is about. Always there.
    struct ApplicantShown {
        application_id: String,
        name: String,
        email: String,
        /// `true` on a Test-mode account, which a regular key can open by its id. Left out for
        /// a real applicant.
        test_account: bool,
    }
}

shown! {
    struct ProfileShown {
        role: String,
        role_id: String,
        schedule: String,
        batch: String,
        college: String,
        skills: Vec<String>,
        more_skills: usize,
        bio: String,
        linkedin: String,
        github: String,
        video: String,
        has_video: bool,
        has_resume: bool,
        source: String,
        other_applications: Vec<OtherApplicationShown>,
        more_other_applications: usize,
        /// Applications under another email that look like the same person.
        possible_duplicate_ids: Vec<String>,
        more_possible_duplicates: usize,
    }
}

shown! {
    struct OtherApplicationShown {
        application_id: String,
        role: String,
        role_id: String,
        status: String,
        applied_on: String,
    }
}

shown! {
    struct StatusShown {
        status: String,
        applied_on: String,
        status_changed_on: String,
        withdrawal_reason: String,
        /// The AI's score of the resume, with what it is out of beside it.
        ai_score: f64,
        ai_score_out_of: u32,
        ai_recommendation: String,
        ai_review_status: String,
        /// The reviewers' average, with what it is out of: another scale than the AI's.
        reviewer_score: f64,
        reviewer_score_out_of: u32,
        reviewer_score_count: u64,
        assigned_to: String,
        bookmarked: bool,
        interview: InterviewShown,
    }
}

shown! {
    struct InterviewShown {
        /// `scheduled` or `cancelled`.
        state: &'static str,
        scheduled_for: String,
        scheduled_for_india: String,
        has_passed: bool,
        cancelled_on: String,
        source: &'static str,
    }
}

shown! {
    struct TimelineShown {
        entries: Vec<TimelineEntryShown>,
        earlier_entries: usize,
    }
}

shown! {
    struct TimelineEntryShown {
        title: String,
        date: String,
        detail: String,
    }
}

shown! {
    struct ReviewsShown {
        /// The reviewers' average.
        average: f64,
        /// What the average, each reviewer's total and each criterion's score are out of.
        scores_out_of: u32,
        review_count: usize,
        rubric: Vec<RubricShown>,
        reviews: Vec<ReviewShown>,
        more_reviews: usize,
    }
}

shown! {
    struct RubricShown {
        criterion: String,
        weight: u64,
    }
}

shown! {
    struct ReviewShown {
        reviewer: String,
        total: f64,
        updated_on: String,
        scores: Vec<CriterionScore>,
    }
}

#[derive(Serialize)]
struct CriterionScore {
    criterion: String,
    score: f64,
}

shown! {
    struct AiReviewShown {
        /// `none`, `pending`, `done` or `manual`.
        status: String,
        reviewed_at: String,
        recommendation: String,
        score: f64,
        /// What the score and each criterion's score are out of. `confidence` is 0 to 1.
        scores_out_of: u32,
        reason: String,
        confidence: f64,
        criteria: Vec<CriterionScore>,
        summary: String,
        strengths: Vec<String>,
        concerns: Vec<String>,
        resume_read_by: String,
        resume_pages: u64,
        reading_warnings: Vec<String>,
    }
}

shown! {
    struct AssignmentShown {
        hand_ins: Vec<HandInShown>,
        more_hand_ins: usize,
    }
}

shown! {
    struct HandInShown {
        assignment_copy_id: String,
        title: String,
        status: String,
        sent_at: String,
        due_at: String,
        start_by: String,
        started_at: String,
        opened_at: String,
        extended_at: String,
        email_delivery: DeliveryShown,
        handed_in: HandedInShown,
        review: HandInReviewShown,
        ai_review: HandInAiShown,
    }
}

shown! {
    struct DeliveryShown {
        status: String,
        at: String,
    }
}

shown! {
    struct HandedInShown {
        submitted_at: String,
        first_submitted_at: String,
        late: bool,
        version: u64,
        items: Vec<HandInItemShown>,
        applicant_notes: String,
    }
}

shown! {
    struct HandInItemShown {
        item: String,
        kind: String,
        value: String,
    }
}

shown! {
    struct HandInReviewShown {
        decision: String,
        total: u64,
        max: u64,
        reviewer: String,
        reviewed_at: String,
    }
}

shown! {
    struct HandInAiShown {
        status: String,
        score: f64,
        score_out_of: u32,
        readiness: String,
        reviewed_on: String,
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
    struct OfferShown {
        /// `false`: no offer has been made.
        on_record: bool,
        status: String,
        route: String,
        version: u64,
        start_on: String,
        end_on: String,
        duration: String,
        stipend: u64,
        stipend_period: String,
        pay_type: String,
        sent_on: String,
        expires_on: String,
        /// Whether the deadline of an offer that is still `Sent` has passed.
        expired: bool,
        extended_on: String,
        previous_expires_on: String,
        decided_on: String,
        decision_reason: String,
        policy_version: String,
        policies_accepted_at: String,
        pending_revision: OfferVersionShown,
        versions: Part<Vec<OfferVersionShown>>,
        earlier_versions: usize,
    }
}

shown! {
    struct OfferVersionShown {
        version: u64,
        /// What became of this version: `Accepted`, `Declined`, `Superseded` or `Withdrawn`,
        /// and `Sent` while it waits for the person's decision.
        status: String,
        route: String,
        start_on: String,
        end_on: String,
        duration: String,
        stipend: u64,
        stipend_period: String,
        pay_type: String,
        sent_on: String,
        expires_on: String,
        decided_on: String,
    }
}

shown! {
    struct OnboardingShown {
        /// `false`: no onboarding form has been started.
        on_record: bool,
        status: String,
        submitted_on: String,
        approved_on: String,
        acknowledged: bool,
        has_resume: bool,
        documents: Vec<DocumentShown>,
        more_documents: usize,
        intern: InternShown,
    }
}

shown! {
    struct DocumentShown {
        document_id: String,
        status: String,
        uploaded_on: String,
        reviewed_on: String,
        has_file: bool,
    }
}

shown! {
    struct InternShown {
        /// Whether the person has joined as an intern.
        joined: bool,
        status: String,
        batch: String,
        joined_on: String,
        start_on: String,
        end_on: String,
        completed_on: String,
        mentor: String,
    }
}

shown! {
    struct EmailsShown {
        emails: Vec<EmailShown>,
        earlier_emails: usize,
    }
}

shown! {
    struct EmailShown {
        label: String,
        to: String,
        status: String,
        error: String,
        at: String,
    }
}

shown! {
    struct ResumeShown {
        on_file: bool,
        file_name: String,
        file_type: String,
        size_bytes: u64,
        status: String,
        uploaded_at: String,
    }
}

shown! {
    /// The person's contact details. Their phone number is not a field here: it is the one
    /// number an answer may show, and is handed to the answer on its own
    /// (`Answer::contact_phone`), which writes it into this part as `phone`.
    struct ContactShown {
        location: String,
        /// `true` when the application has neither a phone number nor a location yet.
        nothing_on_record: bool,
    }
}

#[derive(Serialize)]
struct NotesShown {
    staff_notes: Part<Vec<StaffNoteShown>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    earlier_staff_notes: Option<usize>,
    reviewer_comments: Part<Vec<ReviewerCommentShown>>,
}

shown! {
    struct StaffNoteShown {
        author: String,
        date: String,
        text: String,
    }
}

shown! {
    struct ReviewerCommentShown {
        reviewer: String,
        updated_on: String,
        comment: String,
    }
}

/// Several applications with the email that was asked for.
#[derive(Serialize)]
struct MatchesShown {
    next_step: &'static str,
    match_count: usize,
    matches: Vec<ApplicationSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_matches: Option<usize>,
}

// ---------------------------------------------------------------------------------------------
// One applicant: the tool
// ---------------------------------------------------------------------------------------------

/// What one read of a batch gave: `None` when it was not asked for.
type Read<T> = Option<Result<T, StaffApiError>>;

/// How the caller named the person.
enum Lookup {
    Id(String),
    Email(String),
}

async fn applicant(ctx: &Ctx, args: GetApplicantArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let application_id = args
        .application_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(IdKind::Application, id))
        .transpose()?;
    let email = common::email_arg("email", args.email)?;
    let lookup = match (application_id, email) {
        (Some(id), None) => Lookup::Id(id),
        (None, Some(email)) => Lookup::Email(email),
        (Some(_), Some(_)) => {
            return Err(ToolError::invalid(
                "Give application_id or email, not both. The application_id is the surer of \
                 the two.",
            ));
        }
        (None, None) => {
            return Err(ToolError::invalid(
                "Give the application_id (it starts with \"OL-\") or the person's whole email \
                 address. To find a person by name, use search_applications first.",
            ));
        }
    };
    // In the order an answer is put together, each part once.
    let named = args.sections.unwrap_or_default();
    let asked: Vec<ApplicantSection> = if named.is_empty() {
        ApplicantSection::DEFAULT.to_vec()
    } else {
        ApplicantSection::ALL
            .into_iter()
            .filter(|section| named.contains(section))
            .collect()
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let refusal = APPLICANT.refusal(&who).or_else(|| match lookup {
        Lookup::Email(_) => APPLICANT_BY_EMAIL.refusal(&who),
        Lookup::Id(_) => None,
    });
    if let Some(reason) = refusal {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(APPLICANT.name, reason)
            .finish(ctx));
    }

    let id = match lookup {
        Lookup::Id(id) => id,
        Lookup::Email(email) => match find_by_email(ctx, &who, &email).await? {
            Found::One(id) => id,
            Found::Several(answer) => return Ok(answer),
        },
    };

    // Each part the caller asked for is either read, or said to be unavailable for this role.
    let refused: Vec<(ApplicantSection, String)> = asked
        .iter()
        .filter_map(|section| Some((*section, section.spec().refusal(&who)?)))
        .collect();
    let reads = |section: ApplicantSection| {
        asked.contains(&section) && !refused.iter().any(|(refused, _)| *refused == section)
    };
    let with_contact = reads(ApplicantSection::Contact);
    let with_notes = reads(ApplicantSection::Notes);
    let with_workflow = reads(ApplicantSection::Offer) || reads(ApplicantSection::Onboarding);

    // One batch: the application itself, and one read for each part that needs one. Contact
    // details and notes are asked for in a read of their own, so that the staff API's budget for
    // those (20 reads in 10 minutes for a key) can only ever cost those two parts.
    let by_id = |method: &'static str| Call::new(method).param("applicationId", id.as_str());
    let mut calls = vec![Call::new("application.get").param("id", id.as_str())];
    if with_contact || with_notes {
        let mut call = Call::new("application.get").param("id", id.as_str());
        if with_contact {
            call = call.include(Include::Contact);
        }
        if with_notes {
            call = call.include(Include::Notes);
        }
        calls.push(call);
    }
    if reads(ApplicantSection::Reviews) {
        calls.push(by_id("review.list"));
    }
    if with_notes {
        calls.push(by_id("review.list").include(Include::Notes));
    }
    if reads(ApplicantSection::AiReview) {
        calls.push(by_id("application.aiReview"));
    }
    if reads(ApplicantSection::Assignment) {
        calls.push(by_id("publicAssignment.forApplication"));
    }
    if with_workflow {
        calls.push(by_id("application.workflow"));
        // Always beside it, also when the offer is not asked for: see `OFFER`.
        calls.push(by_id("offer.versions"));
    }
    if reads(ApplicantSection::Emails) {
        calls.push(by_id("application.emails"));
    }
    if reads(ApplicantSection::Resume) {
        calls.push(by_id("application.resume"));
    }

    // The replies come back in the order of the calls.
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let Both(row, detail) =
        taken::<Both<ApplicationRow, ApplicantDetail>>(ctx, &mut replies, &mut sent)
            .await
            .map_err(|failure| {
                let not_found = failure.status() == Some(404);
                let error = ToolError::from(failure);
                if not_found {
                    error.and("Check the id, or look the person up with search_applications.")
                } else {
                    error
                }
            })?;
    let private: Read<ApplicantPrivate> = if with_contact || with_notes {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let reviews: Read<ReviewList> = if reads(ApplicantSection::Reviews) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let comments: Read<ReviewList> = if with_notes {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let ai_review: Read<AiReview> = if reads(ApplicantSection::AiReview) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let hand_ins: Read<HandIns> = if reads(ApplicantSection::Assignment) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let workflow: Read<Workflow> = if with_workflow {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let versions: Read<Lenient<Vec<OfferVersion>>> = if with_workflow {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let emails: Read<EmailList> = if reads(ApplicantSection::Emails) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let resume: Read<ResumeReply> = if reads(ApplicantSection::Resume) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    // The AI's view of each hand-in that is shown and has one: a second, small batch.
    let mut assignment = hand_ins.map(|read| read.map(shown_hand_ins));
    if let Some(Ok(Some(shown))) = &mut assignment {
        read_hand_in_ai_reviews(ctx, &who, shown).await;
    }

    // Phone numbers are masked in every text of the answer, also when contact details were
    // asked for: a number someone typed into a bio or a note is not the applicant's contact
    // detail. The person's own number is handed to the answer on its own, further down.
    let scrub = Scrub::masking_phones();

    // The offer and the onboarding come from one read, which answers anyone but an admin with
    // three nulls and no refusal. Whether the person is an admin (still: `whoami` can be half a
    // minute old) is told by the read beside it. If the list of offer versions was refused as
    // "not yours to see", the three nulls must not be read as "there is none". And if that
    // list could not be read at all, three nulls prove nothing either way.
    let nothing_at_all = matches!(
        &workflow,
        Some(Ok(Workflow {
            offer: Some(Nullable::Null),
            onboarding: Some(Nullable::Null),
            intern: Some(Nullable::Null),
        }))
    );
    let not_an_admin = match &versions {
        Some(Err(refused)) if refused.status() == Some(403) || nothing_at_all => {
            Some(refused.clone())
        }
        _ => None,
    };
    let (offer, onboarding, intern) = match workflow {
        None => (None, None, None),
        Some(Ok(workflow)) => match not_an_admin {
            Some(refused) => (
                Some(Err(refused.clone())),
                Some(Err(refused.clone())),
                Some(Err(refused)),
            ),
            None => (
                Some(Ok(workflow.offer)),
                Some(Ok(workflow.onboarding)),
                Some(Ok(workflow.intern)),
            ),
        },
        Some(Err(failure)) => (
            Some(Err(failure.clone())),
            Some(Err(failure.clone())),
            Some(Err(failure)),
        ),
    };

    // With notes, the timeline comes from the read that has what staff typed into it.
    let private_history = match &private {
        Some(Ok(private)) if with_notes => private.history.as_ref(),
        _ => None,
    };
    let (history, with_typed_details) = match private_history {
        Some(history) => (Some(history), true),
        None => (detail.history.as_ref(), false),
    };

    let skills = row.skills.clone();
    let duplicates = row.possible_duplicates.clone();
    let test_account = row.test.filter(|test| *test);
    let summary = ApplicationSummary::from_row(row, scrub);
    let mut answer = Answer::new(Scope::without_batch(&who))
        .section(
            APPLICANT.name,
            ApplicantShown {
                application_id: summary.application_id.clone(),
                name: summary.name.clone(),
                email: summary.email.clone(),
                test_account,
            },
        )
        .narrow_by(NARROW_SECTIONS)
        .with_budget(shape::TARGET_BYTES)
        .shortening_long_texts();

    for section in &asked {
        let name = section.spec().name;
        if let Some((_, reason)) = refused.iter().find(|(refused, _)| refused == section) {
            answer = answer.unavailable(name, reason.clone());
            continue;
        }
        answer = match section {
            ApplicantSection::Profile => answer.section(
                name,
                shown_profile(
                    &summary,
                    &detail,
                    skills.as_deref(),
                    duplicates.as_deref(),
                    scrub,
                ),
            ),
            ApplicantSection::Status => answer.section(
                name,
                shown_status(&summary, &detail, history.map(Vec::as_slice), &who, scrub),
            ),
            ApplicantSection::Timeline => match history {
                Some(history) => {
                    answer.section(name, shown_timeline(history, with_typed_details, scrub))
                }
                None => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::Reviews => match &reviews {
                Some(Ok(reviews)) => answer.section(name, shown_reviews(reviews, scrub)),
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::AiReview => match &ai_review {
                Some(Ok(review)) => answer.section(name, shown_ai_review(review, scrub)),
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::Assignment => match &assignment {
                Some(Ok(Some(shown))) => answer.section(name, shown),
                Some(Ok(None)) => answer.failed(name, &UNREADABLE),
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::Offer => match &offer {
                Some(Ok(Some(offer))) => answer.section(
                    name,
                    shown_offer(offer, versions.as_ref(), who.now.as_deref(), scrub),
                ),
                Some(Ok(None)) => answer.failed(name, &UNREADABLE),
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::Onboarding => match (&onboarding, &intern) {
                (Some(Ok(Some(form))), Some(Ok(Some(intern)))) => {
                    answer.section(name, shown_onboarding(form, intern, scrub))
                }
                (Some(Err(failure)), _) | (_, Some(Err(failure))) => answer.failed(name, failure),
                _ => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::Emails => match &emails {
                Some(Ok(list)) => match &list.items {
                    Some(items) => answer.section(name, shown_emails(items, scrub)),
                    None => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::Resume => match &resume {
                Some(Ok(reply)) => match &reply.resume {
                    Some(file) => answer.section(name, shown_resume(file, scrub)),
                    None => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::Contact => match &private {
                Some(Ok(private)) => {
                    let (shown, phone) = shown_contact(private, scrub);
                    let answer = answer.section(name, shown);
                    // The one phone number of the answer: the caller asked for this person's
                    // contact details, and the staff API sent them.
                    match phone {
                        Some(phone) => answer.contact_phone(name, phone),
                        None => answer,
                    }
                }
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            ApplicantSection::Notes => answer.section(
                name,
                shown_notes(private.as_ref(), comments.as_ref(), scrub),
            ),
        };
    }
    Ok(answer.finish(ctx))
}

/// The next reply of a batch, as its data. `sent` holds the calls of the batch in their order.
///
/// The results of one batch have to fit one answer of the staff API together (2 MB). A read
/// that no longer did is refused in its place, and the staff API says to ask for it again on
/// its own: that is done here, once.
async fn taken<T: serde::de::DeserializeOwned>(
    ctx: &Ctx,
    replies: &mut BatchReplies,
    sent: &mut impl Iterator<Item = Call>,
) -> Result<T, StaffApiError> {
    let call = sent.next();
    match (replies.take::<T>(), call) {
        (Err(failure), Some(call)) if failure.code() == "RESPONSE_TOO_LARGE" => {
            ctx.call::<T>(call).await.map(|reply| reply.data)
        }
        (reply, _) => reply.map(|reply| reply.data),
    }
}

/// What looking a person up by their email address found.
enum Found {
    /// One application: its id.
    One(String),
    /// Several: the answer that lists them.
    Several(CallToolResult),
}

/// Finds the applications whose email is exactly `email`, in every batch.
///
/// The list's search looks for its text anywhere in a row and takes 60 characters (counted as
/// the staff API counts them, see `common::text_arg`), so it is asked for the start of the
/// address and the rows are compared here.
async fn find_by_email(ctx: &Ctx, who: &WhoAmI, email: &str) -> Result<Found, ToolError> {
    let query = common::utf16_start(email, QUERY_MAX_CHARS);
    let call = Call::new("application.list")
        .param("page", 1)
        .param("pageSize", EMAIL_LOOKUP_ROWS)
        .param("query", query);
    let list = ctx.call::<ApplicationList>(call).await?.data;
    let rows = common::required(list.items)?;
    let total = common::required(list.total)?;
    let wanted = email.to_lowercase();
    let mut matches: Vec<ApplicationRow> = rows
        .into_iter()
        .filter(|row| {
            row.email
                .as_deref()
                .is_some_and(|found| found.trim().to_lowercase() == wanted)
        })
        .collect();

    if total > EMAIL_LOOKUP_ROWS {
        // More rows hold this text than one page shows, so the rows seen prove nothing.
        return Err(ToolError::invalid(format!(
            "{total} applications hold this text, too many to tell which one has exactly this \
             email address. Find the person with search_applications and pass the \
             application_id."
        )));
    }
    let last = matches.pop();
    match (last, matches.is_empty()) {
        (None, _) => {
            let searched = if who.test_mode {
                "Every batch was searched. This is a Test-mode key, which sees test accounts \
                 only."
            } else {
                "Every batch was searched."
            };
            Err(ToolError::not_found(format!(
                "No application has the email address {email}. {searched} Check the spelling, \
                 or look the person up by name with search_applications."
            )))
        }
        (Some(only), true) => {
            // It is sent on as a param, so it has to be shaped like an id.
            only.id
                .filter(|id| scrub::looks_like_an_id(id))
                .map(Found::One)
                .ok_or_else(unreadable)
        }
        (Some(last), false) => {
            matches.push(last);
            let scrub = Scrub::masking_phones();
            let match_count = matches.len();
            let listed = MatchesShown {
                next_step: SEVERAL_MATCHES,
                match_count,
                matches: matches
                    .into_iter()
                    .take(MATCHES_SHOWN)
                    .map(|row| ApplicationSummary::from_row(row, scrub))
                    .collect(),
                more_matches: more_than(match_count, MATCHES_SHOWN),
            };
            let scope = Scope::for_batch(ctx, who, None, true, BatchBasis::Application).await?;
            Ok(Found::Several(
                Answer::new(scope)
                    .section("several_applications", listed)
                    .section("score_scales", SCORE_SCALES)
                    .narrow_by("Pass the application_id of one application.")
                    .finish(ctx),
            ))
        }
    }
}

/// How many of `all` are left out when `shown` are shown; `None` when none are.
fn more_than(all: usize, shown: usize) -> Option<usize> {
    Some(all.saturating_sub(shown)).filter(|more| *more > 0)
}

fn shown_profile(
    summary: &ApplicationSummary,
    detail: &ApplicantDetail,
    skills: Option<&[String]>,
    duplicates: Option<&[String]>,
    scrub: Scrub,
) -> ProfileShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    // A link that has to be removed still says which site it was on.
    let link = |value: &Option<String>| common::link_field(value.clone(), LINK_CHARS, scrub);
    let all_skills: Vec<&String> = skills
        .unwrap_or_default()
        .iter()
        .filter(|skill| !skill.trim().is_empty())
        .collect();
    let others = detail.other_applications.as_deref();
    ProfileShown {
        role: summary.role.clone(),
        role_id: summary.role_id.clone(),
        schedule: summary.schedule.clone(),
        batch: summary.batch.clone(),
        college: summary.college.clone(),
        skills: skills.map(|_| {
            all_skills
                .iter()
                .take(PROFILE_SKILLS)
                .map(|skill| scrub.text_cut(skill.trim(), 40))
                .collect()
        }),
        more_skills: more_than(all_skills.len(), PROFILE_SKILLS),
        bio: text(&detail.bio, BIO_CHARS),
        linkedin: link(&detail.linkedin),
        github: link(&detail.github),
        video: link(&detail.video_url),
        has_video: summary.has_video,
        has_resume: summary.has_resume,
        source: text(&detail.source, 40),
        other_applications: others.map(|others| {
            others
                .iter()
                .take(OTHER_APPLICATIONS_SHOWN)
                .map(|other| OtherApplicationShown {
                    application_id: common::id_field(other.id.clone(), scrub),
                    role: text(&other.program, 120),
                    role_id: common::id_field(other.program_id.clone(), scrub),
                    status: text(&other.status, 40),
                    applied_on: text(&other.applied_on, 30),
                })
                .collect()
        }),
        more_other_applications: others
            .and_then(|others| more_than(others.len(), OTHER_APPLICATIONS_SHOWN)),
        possible_duplicate_ids: duplicates.filter(|ids| !ids.is_empty()).map(|ids| {
            ids.iter()
                .take(DUPLICATES_SHOWN)
                .map(|id| scrub.id(id.trim()))
                .collect()
        }),
        more_possible_duplicates: duplicates.and_then(|ids| more_than(ids.len(), DUPLICATES_SHOWN)),
    }
}

fn shown_status(
    summary: &ApplicationSummary,
    detail: &ApplicantDetail,
    history: Option<&[TimelineEntry]>,
    who: &WhoAmI,
    scrub: Scrub,
) -> StatusShown {
    StatusShown {
        status: summary.status.clone(),
        applied_on: summary.applied_on.clone(),
        status_changed_on: summary.status_changed_on.clone(),
        withdrawal_reason: common::text_field(detail.withdrawal_reason.clone(), NOTE_CHARS, scrub),
        ai_score: summary.ai_score,
        ai_score_out_of: summary.ai_score.map(|_| AI_SCORE_OUT_OF),
        ai_recommendation: summary.ai_recommendation.clone(),
        ai_review_status: summary.ai_review_status.clone(),
        reviewer_score: summary.reviewer_score,
        reviewer_score_out_of: summary.reviewer_score.map(|_| REVIEWER_SCORE_OUT_OF),
        reviewer_score_count: summary.reviewer_score_count,
        assigned_to: summary.assigned_to.clone(),
        bookmarked: summary.bookmarked,
        interview: history.and_then(|history| shown_interview(history, who.now.as_deref(), scrub)),
    }
}

/// The interview as the timeline tells it: the latest entry about one decides. Its time is in
/// the sentence the portal writes, "Interview scheduled for <time>."; a sentence that reads any
/// other way gives no time, and never a guessed one.
fn shown_interview(
    history: &[TimelineEntry],
    now: Option<&str>,
    scrub: Scrub,
) -> Option<InterviewShown> {
    fn title(entry: &TimelineEntry) -> &str {
        entry.title.as_deref().map_or("", str::trim)
    }
    let latest = history.iter().rev().find(|entry| {
        INTERVIEW_SET.contains(&title(entry)) || title(entry) == INTERVIEW_CANCELLED
    })?;
    if title(latest) == INTERVIEW_CANCELLED {
        return Some(InterviewShown {
            state: Some("cancelled"),
            cancelled_on: common::text_field(latest.date.clone(), 40, scrub),
            source: Some(INTERVIEW_SOURCE),
            ..InterviewShown::default()
        });
    }
    let (before, after) = INTERVIEW_SENTENCE;
    let time = latest
        .detail
        .as_deref()
        .and_then(|detail| detail.strip_prefix(before))
        .and_then(|rest| rest.strip_suffix(after))
        .and_then(shape::portal_instant);
    Some(InterviewShown {
        state: Some("scheduled"),
        scheduled_for: time.map(str::to_owned),
        scheduled_for_india: time.and_then(shape::in_india_time),
        has_passed: time.and_then(|time| shape::has_passed(time, now)),
        source: Some(INTERVIEW_SOURCE),
        ..InterviewShown::default()
    })
}

fn shown_timeline(
    history: &[TimelineEntry],
    with_typed_details: bool,
    scrub: Scrub,
) -> TimelineShown {
    let earlier = history.len().saturating_sub(TIMELINE_SHOWN);
    let entries = history
        .iter()
        .skip(earlier)
        .map(|entry| {
            let staff_typed = entry
                .title
                .as_deref()
                .is_some_and(|title| STAFF_TYPED_ENTRIES.contains(&title.trim()));
            let detail = if staff_typed && !with_typed_details {
                None
            } else {
                common::text_field(entry.detail.clone(), TIMELINE_DETAIL_CHARS, scrub)
            };
            TimelineEntryShown {
                title: common::text_field(entry.title.clone(), 120, scrub),
                date: common::text_field(entry.date.clone(), 40, scrub),
                detail,
            }
        })
        .collect();
    TimelineShown {
        entries: Some(entries),
        earlier_entries: Some(earlier).filter(|earlier| *earlier > 0),
    }
}

/// The scores of one sheet, by the rubric's labels and in its order. A score under an id the
/// rubric does not have is left out: the id is data, and is not shown as a name.
fn criterion_scores(
    rubric: &[RubricCriterion],
    scores: Option<&BTreeMap<String, f64>>,
    scrub: Scrub,
) -> Option<Vec<CriterionScore>> {
    let scores = scores?;
    Some(
        rubric
            .iter()
            .take(RUBRIC_CRITERIA)
            .filter_map(|criterion| {
                let score = *scores.get(criterion.id.as_deref()?)?;
                let label = criterion.label.as_deref().or(criterion.id.as_deref())?;
                Some(CriterionScore {
                    criterion: scrub.text_cut(label.trim(), 60),
                    score,
                })
            })
            .collect(),
    )
}

/// The reviews without what each reviewer wrote: that is part of the notes.
fn shown_reviews(list: &ReviewList, scrub: Scrub) -> ReviewsShown {
    let rubric = list.rubric.as_deref().unwrap_or_default();
    let sheets = list.reviews.as_deref();
    ReviewsShown {
        average: list.average,
        scores_out_of: Some(REVIEWER_SCORE_OUT_OF),
        review_count: sheets.map(<[ReviewSheet]>::len),
        rubric: list.rubric.as_ref().map(|rubric| {
            rubric
                .iter()
                .take(RUBRIC_CRITERIA)
                .map(|criterion| RubricShown {
                    criterion: common::text_field(criterion.label.clone(), 60, scrub),
                    weight: criterion.weight,
                })
                .collect()
        }),
        reviews: sheets.map(|sheets| {
            sheets
                .iter()
                .take(REVIEWERS_SHOWN)
                .map(|sheet| ReviewShown {
                    reviewer: common::text_field(sheet.reviewer_name.clone(), 120, scrub),
                    total: sheet.total,
                    updated_on: common::text_field(sheet.updated_on.clone(), 40, scrub),
                    scores: criterion_scores(rubric, sheet.scores.as_ref(), scrub),
                })
                .collect()
        }),
        more_reviews: sheets.and_then(|sheets| more_than(sheets.len(), REVIEWERS_SHOWN)),
    }
}

/// `text`, unless it starts the way one of `rules` says: then it is that rule's own sentence.
fn replaced<'a>(text: &'a str, rules: &[(&str, &'a str)]) -> &'a str {
    rules
        .iter()
        .find(|rule| text.starts_with(rule.0))
        .map_or(text, |rule| rule.1)
}

fn points(list: Option<&Vec<String>>, most: usize, scrub: Scrub) -> Option<Vec<String>> {
    list.map(|list| {
        list.iter()
            .filter(|point| !point.trim().is_empty())
            .take(most)
            .map(|point| {
                let point = replaced(point.trim(), &RESUME_IDENTITY_CONCERNS);
                scrub.text_cut(point, AI_POINT_CHARS)
            })
            .collect()
    })
}

fn shown_ai_review(review: &AiReview, scrub: Scrub) -> AiReviewShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let outcome = review.outcome.as_ref();
    let result = outcome.and_then(|outcome| outcome.result.as_ref());
    let extraction = outcome.and_then(|outcome| outcome.extraction.as_ref());
    let criteria: Option<Vec<CriterionScore>> = result
        .and_then(|result| result.scores.as_ref())
        .map(|scores| {
            let by_criterion = [
                scores.skills_fit,
                scores.projects,
                scores.experience,
                scores.education,
                scores.presentation,
            ];
            AI_CRITERIA
                .iter()
                .zip(by_criterion)
                .filter_map(|(criterion, score)| {
                    Some(CriterionScore {
                        criterion: (*criterion).to_owned(),
                        score: score?,
                    })
                })
                .collect()
        });
    let score = outcome.and_then(|outcome| outcome.score);
    let scored = score.is_some() || criteria.as_ref().is_some_and(|scores| !scores.is_empty());
    AiReviewShown {
        status: text(&review.status, 20),
        reviewed_at: text(&review.completed_at, 40),
        recommendation: outcome.and_then(|outcome| text(&outcome.recommendation, 40)),
        score,
        scores_out_of: scored.then_some(AI_SCORE_OUT_OF),
        reason: outcome
            .and_then(|outcome| outcome.reason.as_deref())
            .map(|reason| replaced(reason.trim(), &[AI_FAILURE]))
            .filter(|reason| !reason.is_empty())
            .map(|reason| scrub.text_cut(reason, COMMENT_CHARS)),
        confidence: result.and_then(|result| result.confidence),
        criteria,
        summary: result.and_then(|result| text(&result.summary, AI_SUMMARY_CHARS)),
        strengths: result.and_then(|result| points(result.strengths.as_ref(), AI_POINTS, scrub)),
        concerns: result.and_then(|result| points(result.concerns.as_ref(), AI_POINTS, scrub)),
        resume_read_by: extraction.and_then(|extraction| text(&extraction.method, 20)),
        resume_pages: extraction.and_then(|extraction| extraction.pages),
        reading_warnings: extraction
            .and_then(|extraction| extraction.warnings.as_ref())
            .filter(|warnings| !warnings.is_empty())
            .map(|warnings| {
                warnings
                    .iter()
                    .take(AI_POINTS)
                    .map(|warning| scrub.text_cut(warning.trim(), AI_POINT_CHARS))
                    .collect()
            }),
    }
}

/// The newest hand-ins as they are shown, without the AI's view of each yet. `None` when the
/// reply has no list of them.
fn shown_hand_ins(hand_ins: HandIns) -> Option<AssignmentShown> {
    let scrub = Scrub::masking_phones();
    let rows = hand_ins.items?;
    let more = more_than(rows.len(), HAND_INS_SHOWN);
    Some(AssignmentShown {
        hand_ins: Some(
            rows.into_iter()
                .take(HAND_INS_SHOWN)
                .map(|row| shown_hand_in(row, scrub))
                .collect(),
        ),
        more_hand_ins: more,
    })
}

fn shown_hand_in(row: HandInRow, scrub: Scrub) -> HandInShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let ai_status = text(row.ai_review_status, 20);
    HandInShown {
        assignment_copy_id: common::id_field(row.id, scrub),
        title: text(row.title, 160),
        status: text(row.status, 40),
        sent_at: text(row.sent_at, 40),
        due_at: text(row.due_at, 40),
        start_by: text(row.start_by, 40),
        started_at: text(row.started_at, 40),
        opened_at: text(row.opened_at, 40),
        extended_at: text(row.extended_at, 40),
        email_delivery: row.delivery.map(|delivery| DeliveryShown {
            status: text(delivery.status, 20),
            at: text(delivery.at, 40),
        }),
        handed_in: row
            .submission
            .map(|submission| shown_submission(submission, row.deliverables, scrub)),
        review: row.review.map(|review| HandInReviewShown {
            decision: text(review.decision, 40),
            total: review.total,
            max: review.max,
            reviewer: text(review.reviewer_name, 120),
            reviewed_at: text(review.reviewed_at, 40),
        }),
        // Nothing to say about a hand-in the AI was never asked about.
        ai_review: ai_status.is_some().then(|| HandInAiShown {
            status: ai_status,
            score: row.ai_score,
            score_out_of: row.ai_score.map(|_| AI_SCORE_OUT_OF),
            readiness: text(row.ai_readiness, 40),
            reviewed_on: text(row.ai_reviewed_on, 40),
            ..HandInAiShown::default()
        }),
    }
}

/// What was handed in: one line for each item the assignment asked for, in its order. Anything
/// else the stored hand-in holds is not shown.
fn shown_submission(
    mut submission: BTreeMap<String, Plain>,
    deliverables: Option<Vec<Deliverable>>,
    scrub: Scrub,
) -> HandedInShown {
    let mut text_of = |key: &str| match submission.remove(key) {
        Some(Plain::Text(text)) => Some(text),
        _ => None,
    };
    let items: Vec<HandInItemShown> = deliverables
        .unwrap_or_default()
        .into_iter()
        .take(HAND_IN_ITEMS)
        .filter_map(|asked| {
            // A written answer is a text; everything else is a link, and a link that has to be
            // removed still says which site it was on.
            let handed_in = text_of(asked.id.as_deref()?);
            let value = if asked.kind.as_deref() == Some("text") {
                common::text_field(handed_in, HAND_IN_TEXT_CHARS, scrub)
            } else {
                common::link_field(handed_in, LINK_CHARS, scrub)
            }?;
            Some(HandInItemShown {
                item: common::text_field(asked.label, 80, scrub),
                kind: common::text_field(asked.kind, 20, scrub),
                value: Some(value),
            })
        })
        .collect();
    let applicant_notes = common::text_field(text_of("notes"), HAND_IN_TEXT_CHARS, scrub);
    let submitted_at = common::text_field(text_of("submittedAt"), 40, scrub);
    let first_submitted_at = common::text_field(text_of("firstSubmittedAt"), 40, scrub);
    let late = match submission.get("late") {
        Some(Plain::Flag(late)) => Some(*late),
        _ => None,
    };
    let version = match submission.get("version") {
        Some(Plain::Number(version)) => u64::from_f64(*version),
        _ => None,
    };
    HandedInShown {
        submitted_at,
        first_submitted_at,
        late,
        version,
        items: Some(items),
        applicant_notes,
    }
}

/// Adds the AI's summary of each hand-in that has one, with one batch for all of them. A read
/// that fails is said on its hand-in; the rest of the answer does not depend on it.
async fn read_hand_in_ai_reviews(ctx: &Ctx, who: &WhoAmI, shown: &mut AssignmentShown) {
    const METHOD: &str = "publicAssignment.aiReview";
    let scrub = Scrub::masking_phones();
    let reviewed: Vec<(&mut HandInAiShown, String)> = shown
        .hand_ins
        .iter_mut()
        .flatten()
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
        match replies.take::<HandInAiReview>().map(|reply| reply.data) {
            Err(failure) => review.details_unavailable = Some(failure.tool_text()),
            Ok(read) => {
                let Some(outcome) = read.outcome else {
                    continue;
                };
                review.reason = outcome
                    .reason
                    .as_deref()
                    .map(|reason| replaced(reason.trim(), &[AI_FAILURE]))
                    .filter(|reason| !reason.is_empty())
                    .map(|reason| scrub.text_cut(reason, COMMENT_CHARS));
                review.possible_copy_percent = outcome.copy_of.and_then(|copy| copy.percent);
                if let Some(result) = outcome.result {
                    review.summary =
                        common::text_field(result.summary, HAND_IN_AI_SUMMARY_CHARS, scrub);
                    review.strengths = result.strengths.map(|strengths| {
                        strengths
                            .iter()
                            .filter(|point| !point.trim().is_empty())
                            .take(HAND_IN_AI_STRENGTHS)
                            .map(|point| scrub.text_cut(point.trim(), AI_POINT_CHARS))
                            .collect()
                    });
                }
            }
        }
    }
}

fn shown_offer_version(version: &OfferVersion, scrub: Scrub) -> OfferVersionShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    OfferVersionShown {
        version: version.version,
        // A stored version stays `Sent` for good; what was decided about it is beside that.
        status: text(&version.decision, 40).or_else(|| text(&version.status, 40)),
        route: text(&version.route, 20),
        start_on: text(&version.start_on, 30),
        end_on: text(&version.end_on, 30),
        duration: text(&version.duration_label, 60),
        stipend: version.stipend,
        stipend_period: text(&version.stipend_period, 20),
        pay_type: text(&version.pay_type, 20),
        sent_on: text(&version.sent_on, 40),
        expires_on: text(&version.expires_on, 40),
        decided_on: text(&version.decided_on, 40),
    }
}

fn shown_offer(
    offer: &Nullable<Offer>,
    versions: Option<&Result<Lenient<Vec<OfferVersion>>, StaffApiError>>,
    now: Option<&str>,
    scrub: Scrub,
) -> OfferShown {
    let Nullable::Value(offer) = offer else {
        return OfferShown {
            on_record: Some(false),
            ..OfferShown::default()
        };
    };
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let waiting = offer.status.as_deref() == Some("Sent");
    let listed = versions.map(|read| match read {
        Ok(Lenient(Some(versions))) => Part::Told(
            versions
                .iter()
                .take(OFFER_VERSIONS_SHOWN)
                .map(|version| shown_offer_version(version, scrub))
                .collect(),
        ),
        Ok(Lenient(None)) => Part::failed(&UNREADABLE),
        Err(failure) => Part::failed(failure),
    });
    let earlier_versions = match versions {
        Some(Ok(Lenient(Some(versions)))) => more_than(versions.len(), OFFER_VERSIONS_SHOWN),
        _ => None,
    };
    OfferShown {
        on_record: Some(true),
        status: text(&offer.status, 40),
        route: text(&offer.route, 20),
        version: offer.current_version,
        start_on: text(&offer.start_on, 30),
        end_on: text(&offer.end_on, 30),
        duration: text(&offer.duration_label, 60),
        stipend: offer.stipend,
        stipend_period: text(&offer.stipend_period, 20),
        pay_type: text(&offer.pay_type, 20),
        sent_on: text(&offer.sent_on, 40),
        expires_on: text(&offer.expires_on, 40),
        expired: offer
            .expires_on
            .as_deref()
            .filter(|_| waiting)
            .and_then(|deadline| shape::has_passed(deadline, now)),
        extended_on: text(&offer.extended_on, 40),
        previous_expires_on: text(&offer.previous_expires_on, 40),
        decided_on: text(&offer.decided_on, 40),
        decision_reason: text(&offer.decision_reason, COMMENT_CHARS),
        policy_version: offer
            .policy
            .as_ref()
            .and_then(|policy| text(&policy.version, 40)),
        policies_accepted_at: offer
            .policy_acceptance
            .as_ref()
            .and_then(|receipt| text(&receipt.accepted_at, 40)),
        pending_revision: offer
            .pending_revision
            .as_ref()
            .map(|revision| shown_offer_version(revision, scrub)),
        versions: listed,
        earlier_versions,
    }
}

fn shown_onboarding(
    form: &Nullable<OnboardingForm>,
    intern: &Nullable<InternRecord>,
    scrub: Scrub,
) -> OnboardingShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let intern = Some(match intern {
        Nullable::Null => InternShown {
            joined: Some(false),
            ..InternShown::default()
        },
        Nullable::Value(intern) => InternShown {
            joined: Some(true),
            status: text(&intern.status, 40),
            batch: text(&intern.batch, 120),
            joined_on: text(&intern.joined_on, 30),
            start_on: text(&intern.start_on, 30),
            end_on: text(&intern.end_on, 30),
            completed_on: text(&intern.completed_on, 30),
            mentor: text(&intern.mentor_name, 120),
        },
    });
    let Nullable::Value(form) = form else {
        return OnboardingShown {
            on_record: Some(false),
            intern,
            ..OnboardingShown::default()
        };
    };
    OnboardingShown {
        on_record: Some(true),
        status: text(&form.status, 40),
        submitted_on: text(&form.submitted_on, 40),
        approved_on: text(&form.approved_on, 40),
        acknowledged: form.acknowledged,
        has_resume: form.has_resume,
        documents: form.documents.as_ref().map(|documents| {
            documents
                .iter()
                .take(DOCUMENTS_SHOWN)
                .map(|(id, document)| DocumentShown {
                    // The checklist item's id, set by an admin. A key of the staff API's map
                    // here, a value in this answer.
                    document_id: Some(scrub.id(id.trim())),
                    status: text(&document.status, 40),
                    uploaded_on: text(&document.uploaded_on, 40),
                    reviewed_on: text(&document.reviewed_on, 40),
                    has_file: document.has_attachment,
                })
                .collect()
        }),
        more_documents: form
            .documents
            .as_ref()
            .and_then(|documents| more_than(documents.len(), DOCUMENTS_SHOWN)),
        intern,
    }
}

fn shown_emails(items: &[EmailRow], scrub: Scrub) -> EmailsShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    EmailsShown {
        emails: Some(
            items
                .iter()
                .take(EMAILS_SHOWN)
                .map(|email| EmailShown {
                    label: text(&email.label, 160),
                    to: common::email_field(email.to.clone(), scrub),
                    status: text(&email.status, 20),
                    error: text(&email.error, EMAIL_ERROR_CHARS),
                    at: text(&email.at, 40),
                })
                .collect(),
        ),
        earlier_emails: more_than(items.len(), EMAILS_SHOWN),
    }
}

fn shown_resume(file: &Nullable<ResumeFile>, scrub: Scrub) -> ResumeShown {
    let Nullable::Value(file) = file else {
        return ResumeShown {
            on_file: Some(false),
            ..ResumeShown::default()
        };
    };
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    ResumeShown {
        on_file: Some(true),
        file_name: text(&file.name, 200),
        file_type: text(&file.kind, 100),
        size_bytes: file.size,
        status: text(&file.status, 20),
        uploaded_at: text(&file.uploaded_at, 40),
    }
}

/// The person's location, and their phone number beside it for the answer to show: the caller
/// asked for this person's contact details, and the staff API sent them. It is the one phone
/// number of the answer, and goes to `Answer::contact_phone`; everything else, the location
/// included, is masked like any text.
fn shown_contact(private: &ApplicantPrivate, scrub: Scrub) -> (ContactShown, Option<String>) {
    let phone = private
        .phone
        .as_deref()
        .map(str::trim)
        .filter(|phone| !phone.is_empty())
        .map(str::to_owned);
    let location = common::text_field(private.location.clone(), 200, scrub);
    let sent_empty = private.phone.is_some() && private.location.is_some();
    let shown = ContactShown {
        nothing_on_record: (phone.is_none() && location.is_none() && sent_empty).then_some(true),
        location,
    };
    (shown, phone)
}

fn shown_notes(
    private: Option<&Result<ApplicantPrivate, StaffApiError>>,
    comments: Option<&Result<ReviewList, StaffApiError>>,
    scrub: Scrub,
) -> NotesShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let notes = match private {
        Some(Ok(private)) => Ok(private.notes.as_deref()),
        Some(Err(failure)) => Err(failure),
        None => Err(&UNREADABLE),
    };
    let (staff_notes, earlier_staff_notes) = match notes {
        Err(failure) => (Part::failed(failure), None),
        Ok(None) => (Part::failed(&UNREADABLE), None),
        Ok(Some(notes)) => {
            // The newest are at the end.
            let earlier = notes.len().saturating_sub(NOTES_SHOWN);
            let shown = notes
                .iter()
                .skip(earlier)
                .map(|note| StaffNoteShown {
                    author: text(&note.author, 120),
                    date: text(&note.date, 40),
                    text: text(&note.text, NOTE_CHARS),
                })
                .collect();
            (
                Part::Told(shown),
                Some(earlier).filter(|earlier| *earlier > 0),
            )
        }
    };
    let reviewer_comments = match comments {
        Some(Err(failure)) => Part::failed(failure),
        None => Part::failed(&UNREADABLE),
        Some(Ok(list)) => Part::told(list.reviews.as_ref().map(|sheets| {
            sheets
                .iter()
                .take(REVIEWERS_SHOWN)
                .filter_map(|sheet| {
                    Some(ReviewerCommentShown {
                        comment: Some(text(&sheet.comment, COMMENT_CHARS)?),
                        reviewer: text(&sheet.reviewer_name, 120),
                        updated_on: text(&sheet.updated_on, 40),
                    })
                })
                .collect()
        })),
    };
    NotesShown {
        staff_notes,
        earlier_staff_notes,
        reviewer_comments,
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

    const FIXTURE: &str = include_str!("../../tests/fixtures/application_list.json");

    #[test]
    fn the_keep_list_reads_whatever_it_is_sent() {
        shape::assert_tolerant::<ApplicationList>(FIXTURE);
    }

    #[test]
    fn a_row_keeps_what_a_list_shows_and_nothing_else() {
        let list: ApplicationList = serde_json::from_str(FIXTURE).unwrap();
        let row = list.items.unwrap().into_iter().next().unwrap();
        let summary =
            serde_json::to_value(ApplicationSummary::from_row(row, Scrub::masking_phones()))
                .unwrap();
        let mut names: Vec<&str> = summary
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        names.sort_unstable();
        assert_eq!(
            names,
            [
                "ai_recommendation",
                "ai_review_status",
                "ai_score",
                "application_id",
                "applied_on",
                "assigned_to",
                "batch",
                "bookmarked",
                "college",
                "duplicate_count",
                "email",
                "has_resume",
                "has_video",
                "more_skills",
                "name",
                "offer_reminder",
                "reviewer_score",
                "reviewer_score_count",
                "role",
                "role_id",
                "schedule",
                "skills",
                "status",
                "status_changed_on",
            ]
        );
        // The two scores are on different scales, and a list says which is which.
        assert_eq!(
            serde_json::to_value(SCORE_SCALES).unwrap(),
            json!({
                "ai_score": "0 to 10",
                "reviewer_score": "0 to 5 (the average of the reviewers' scores)"
            })
        );
        assert_eq!(summary["skills"].as_array().unwrap().len(), SKILLS_SHOWN);
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let row: ApplicationRow =
            serde_json::from_value(json!({ "id": "OL-1", "name": "Asha Verma", "college": "" }))
                .unwrap();
        assert_eq!(
            serde_json::to_value(ApplicationSummary::from_row(row, Scrub::masking_phones()))
                .unwrap(),
            json!({ "application_id": "OL-1", "name": "Asha Verma" })
        );
    }

    // ---- get_applicant ----

    #[test]
    fn the_keep_lists_of_one_applicant_read_whatever_they_are_sent() {
        let application = include_str!("../../tests/fixtures/application_get.json");
        shape::assert_tolerant::<Both<ApplicationRow, ApplicantDetail>>(application);
        shape::assert_tolerant::<ApplicantPrivate>(application);
        shape::assert_tolerant::<ReviewList>(include_str!("../../tests/fixtures/review_list.json"));
        shape::assert_tolerant::<AiReview>(include_str!(
            "../../tests/fixtures/application_ai_review.json"
        ));
        shape::assert_tolerant::<HandIns>(include_str!(
            "../../tests/fixtures/public_assignment_for_application.json"
        ));
        shape::assert_tolerant::<HandInAiReview>(include_str!(
            "../../tests/fixtures/public_assignment_ai_review.json"
        ));
        shape::assert_tolerant::<Workflow>(include_str!(
            "../../tests/fixtures/application_workflow.json"
        ));
        shape::assert_tolerant::<Lenient<Vec<OfferVersion>>>(include_str!(
            "../../tests/fixtures/offer_versions.json"
        ));
        shape::assert_tolerant::<EmailList>(include_str!(
            "../../tests/fixtures/application_emails.json"
        ));
        shape::assert_tolerant::<ResumeReply>(include_str!(
            "../../tests/fixtures/application_resume.json"
        ));
    }

    #[test]
    fn every_section_has_a_name_of_its_own_and_is_in_the_tools_list() {
        let names: Vec<&str> = ApplicantSection::ALL
            .iter()
            .map(|section| section.spec().name)
            .collect();
        assert_eq!(
            names,
            [
                "profile",
                "status",
                "timeline",
                "reviews",
                "ai_review",
                "assignment",
                "offer",
                "onboarding",
                "emails",
                "resume",
                "contact",
                "notes"
            ]
        );
        // What `whoami` reports for the tool is the same list, in the same order.
        let reported: Vec<&str> = GET_APPLICANT
            .sections
            .iter()
            .map(|section| section.name)
            .collect();
        assert_eq!(reported, names);
        // And each is the name the caller writes in `sections`.
        for (section, name) in ApplicantSection::ALL.iter().zip(&names) {
            let parsed: ApplicantSection = serde_json::from_value(json!(name)).unwrap();
            assert!(parsed == *section, "{name}");
        }
        assert!(
            ApplicantSection::DEFAULT.iter().all(|section| !matches!(
                section,
                ApplicantSection::Emails
                    | ApplicantSection::Resume
                    | ApplicantSection::Contact
                    | ApplicantSection::Notes
            )),
            "what is large or private comes only when asked for"
        );
        // Every part rests on the application itself.
        for section in ApplicantSection::ALL {
            assert!(
                section.spec().reads.contains(&"application.get"),
                "{}",
                section.spec().name
            );
        }
    }

    fn entry(title: &str, date: &str, detail: &str) -> TimelineEntry {
        TimelineEntry {
            title: Some(title.to_owned()),
            date: Some(date.to_owned()),
            detail: Some(detail.to_owned()),
        }
    }

    fn interview(history: &[TimelineEntry]) -> Value {
        let now = Some("2026-12-25T06:30:00.000Z");
        serde_json::to_value(shown_interview(history, now, Scrub::masking_phones())).unwrap()
    }

    #[test]
    fn the_interview_is_what_the_latest_timeline_entry_about_one_says() {
        // A keep-list struct cannot be copied, on purpose, so each entry is made where it is used.
        let applied = || {
            entry(
                "Application received",
                "2026-12-01T05:10:00.000Z",
                "Applied.",
            )
        };
        let first = || {
            entry(
                "Interview scheduled",
                "2026-12-05T07:00:00.000Z",
                "Interview scheduled for 2026-12-08T09:30:00.000Z.",
            )
        };
        let cancelled = || {
            entry(
                "Interview cancelled",
                "2026-12-05T11:00:00.000Z",
                "Interview cancelled: interviewer on leave",
            )
        };
        let again = || {
            entry(
                "Interview rescheduled",
                "2026-12-06T05:00:00.000Z",
                "Interview scheduled for 2026-12-28T04:30:00.000Z.",
            )
        };
        let selected = || entry("Selected", "2026-12-10T09:15:00.000Z", "Moved to selected.");

        // No entry about an interview: nothing is said, not "none".
        assert_eq!(interview(&[]), Value::Null);
        assert_eq!(interview(&[applied(), selected()]), Value::Null);

        assert_eq!(
            interview(&[applied(), first(), selected()]),
            json!({
                "state": "scheduled",
                "scheduled_for": "2026-12-08T09:30:00.000Z",
                "scheduled_for_india": "2026-12-08T15:00:00+05:30",
                "has_passed": true,
                "source": "from the application timeline"
            })
        );
        // The latest entry wins, whatever came before it.
        assert_eq!(
            interview(&[first(), cancelled()]),
            json!({
                "state": "cancelled",
                "cancelled_on": "2026-12-05T11:00:00.000Z",
                "source": "from the application timeline"
            })
        );
        assert_eq!(
            interview(&[first(), cancelled(), again(), selected()]),
            json!({
                "state": "scheduled",
                "scheduled_for": "2026-12-28T04:30:00.000Z",
                "scheduled_for_india": "2026-12-28T10:00:00+05:30",
                "has_passed": false,
                "source": "from the application timeline"
            })
        );
    }

    #[test]
    fn an_interview_time_is_only_taken_from_the_portals_own_sentence() {
        let scheduled_without_a_time = json!({
            "state": "scheduled",
            "source": "from the application timeline"
        });
        for detail in [
            "Interview booked for 2026-12-28T04:30:00.000Z.",
            "Interview scheduled for 2026-12-28T04:30:00.000Z",
            "Interview scheduled for 2026-12-28T04:30:00.000Z. See you there.",
            " Interview scheduled for 2026-12-28T04:30:00.000Z.",
            "Interview scheduled for 2026-12-28T04:30:00Z.",
            "Interview scheduled for 2026-12-28 10:00 IST.",
            "Interview scheduled for 2026-02-30T04:30:00.000Z.",
            "Interview scheduled for tomorrow.",
            "interview scheduled for 2026-12-28T04:30:00.000Z.",
            "",
        ] {
            assert_eq!(
                interview(&[entry(
                    "Interview scheduled",
                    "2026-12-05T07:00:00.000Z",
                    detail
                )]),
                scheduled_without_a_time,
                "{detail:?}"
            );
        }
        // An entry without any detail, as the staff API sends some kinds of entry.
        let bare = TimelineEntry {
            title: Some("Interview rescheduled".to_owned()),
            ..TimelineEntry::default()
        };
        assert_eq!(interview(&[bare]), scheduled_without_a_time);
        // Only the portal's own three titles are about an interview.
        for title in [
            "interview scheduled",
            "Interview",
            "Interview scheduled!",
            "Team call",
        ] {
            let other = entry(
                title,
                "2026-12-05T07:00:00.000Z",
                "Interview scheduled for 2026-12-28T04:30:00.000Z.",
            );
            assert_eq!(interview(&[other]), Value::Null, "{title:?}");
        }
    }

    #[test]
    fn what_staff_typed_into_the_timeline_is_shown_only_with_notes() {
        let history: Vec<TimelineEntry> = STAFF_TYPED_ENTRIES
            .iter()
            .map(|title| entry(title, "2026-12-05T07:00:00.000Z", "typed by staff"))
            .chain([entry(
                "Offer extended",
                "2026-12-06T07:00:00.000Z",
                "written by the portal",
            )])
            .collect();
        let without =
            serde_json::to_value(shown_timeline(&history, false, Scrub::masking_phones())).unwrap();
        let entries = without["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 7);
        for (shown, title) in entries.iter().zip(STAFF_TYPED_ENTRIES) {
            assert_eq!(
                *shown,
                json!({ "title": title, "date": "2026-12-05T07:00:00.000Z" }),
                "the entry stays, its typed text does not"
            );
        }
        assert_eq!(entries[6]["detail"], "written by the portal");
        assert!(!without.to_string().contains("typed by staff"));

        let with =
            serde_json::to_value(shown_timeline(&history, true, Scrub::masking_phones())).unwrap();
        assert_eq!(with.to_string().matches("typed by staff").count(), 6);
        // The list is the staff API's own, word for word.
        assert_eq!(
            STAFF_TYPED_ENTRIES,
            [
                "Internship offer accepted in person",
                "Offer sent",
                "Instant offer sent",
                "Offer schedule revision proposed",
                "Offer revision withdrawn",
                "Interview cancelled"
            ]
        );
    }

    #[test]
    fn only_what_an_assignment_asked_for_is_shown_of_a_hand_in() {
        let submission: BTreeMap<String, Plain> = serde_json::from_value::<Lenient<_>>(json!({
            "repoUrl": "https://github.com/asha-verma-example/landing-3d",
            "answer": "x".repeat(900),
            "notes": "Ping me if the demo is down.",
            "empty": "   ",
            "undeclared": "not asked for",
            "attachmentId": "FILE-1",
            "submittedAt": "2026-12-02T15:40:00.000Z",
            "firstSubmittedAt": "2026-12-02T12:05:00.000Z",
            "late": false,
            "version": 2,
            "nested": { "anything": true },
            "list": [1, 2]
        }))
        .unwrap()
        .0
        .unwrap();
        let asked: Vec<Deliverable> = serde_json::from_value::<Lenient<_>>(json!([
            { "id": "repoUrl", "label": "GitHub repository", "type": "github", "hint": "x" },
            { "id": "answer", "label": "Written answer", "type": "text" },
            { "id": "empty", "label": "Left empty", "type": "link" },
            { "id": "missing", "label": "Never handed in", "type": "link" },
            { "label": "Without an id", "type": "link" }
        ]))
        .unwrap()
        .0
        .unwrap();
        let shown = serde_json::to_value(shown_submission(
            submission,
            Some(asked),
            Scrub::masking_phones(),
        ))
        .unwrap();
        assert_eq!(
            shown,
            json!({
                "submitted_at": "2026-12-02T15:40:00.000Z",
                "first_submitted_at": "2026-12-02T12:05:00.000Z",
                "late": false,
                "version": 2,
                "items": [
                    {
                        "item": "GitHub repository",
                        "kind": "github",
                        "value": "https://github.com/asha-verma-example/landing-3d"
                    },
                    {
                        "item": "Written answer",
                        "kind": "text",
                        "value": format!("{}{}", "x".repeat(HAND_IN_TEXT_CHARS), shape::CUT_MARKER)
                    }
                ],
                "applicant_notes": "Ping me if the demo is down."
            })
        );
    }

    #[test]
    fn the_sentences_that_quote_a_resume_are_replaced_by_their_plain_form() {
        let concerns = vec![
            "No tests mentioned in any project".to_owned(),
            "The name on the resume (Someone Else) doesn't match the applicant (Asha Verma). Check the right file was uploaded.".to_owned(),
            "The resume email (someone.else@example.com) differs from the application email.".to_owned(),
            "  ".to_owned(),
        ];
        assert_eq!(
            points(Some(&concerns), AI_POINTS, Scrub::masking_phones()).unwrap(),
            [
                "No tests mentioned in any project",
                "The name on the resume doesn't match the applicant. Check the right file was uploaded.",
                "The resume email differs from the application email."
            ]
        );
        assert_eq!(
            replaced(
                "The AI review failed: 401 from api.example.com for org_123",
                &[AI_FAILURE]
            ),
            "The AI review failed."
        );
        assert_eq!(
            replaced(
                "The resume has too little readable text to review.",
                &[AI_FAILURE]
            ),
            "The resume has too little readable text to review."
        );
    }

    #[test]
    fn a_review_score_is_named_by_the_rubric_and_never_by_an_id() {
        let rubric: Vec<RubricCriterion> = serde_json::from_value::<Lenient<_>>(json!([
            { "id": "video", "label": "Intro video", "weight": 1 },
            { "id": "skills", "label": "Skills & experience", "weight": 2 },
            { "id": "unscored", "label": "Not scored by this reviewer", "weight": 1 },
            { "id": "bare" }
        ]))
        .unwrap()
        .0
        .unwrap();
        let scores: BTreeMap<String, f64> = [
            ("video", 4.0),
            ("skills", 5.0),
            ("bare", 2.0),
            ("dropped-id", 1.0),
        ]
        .into_iter()
        .map(|(id, score)| (id.to_owned(), score))
        .collect();
        let shown = serde_json::to_value(criterion_scores(
            &rubric,
            Some(&scores),
            Scrub::masking_phones(),
        ))
        .unwrap();
        assert_eq!(
            shown,
            json!([
                { "criterion": "Intro video", "score": 4.0 },
                { "criterion": "Skills & experience", "score": 5.0 },
                // A criterion without a label is named by its id, which the rubric vouches for.
                { "criterion": "bare", "score": 2.0 }
            ])
        );
        assert!(criterion_scores(&rubric, None, Scrub::masking_phones()).is_none());
    }

    #[test]
    fn every_status_is_spelled_as_the_portal_stores_it() {
        for (sent, stored) in [
            ("Applied", "Applied"),
            ("Under Review", "Under Review"),
            ("Shortlisted", "Shortlisted"),
            ("Selected", "Selected"),
            ("Joined", "Joined"),
            ("Rejected", "Rejected"),
            ("Declined", "Declined"),
            ("Withdrawn", "Withdrawn"),
        ] {
            let status: ApplicationStatus = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(status.as_stored(), stored);
        }
        for wrong in [
            "applied",
            "Under review",
            "under_review",
            "UnderReview",
            "Hired",
            "",
        ] {
            assert!(
                serde_json::from_value::<ApplicationStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
    }
}
