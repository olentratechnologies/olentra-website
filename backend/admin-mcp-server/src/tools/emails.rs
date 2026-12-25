//! The Email log page: `search_emails`.
//!
//! Two lists, and never both in one answer: what ONE person was sent (`application.emails`, for
//! every role that may read applications) and the log of every email the system sent
//! (`email.log`, admins only). Beside either one: the emails going out right now
//! (`email.progress`), and the kinds of email the log knows.
//!
//! The text of an email is stored nowhere. A row is a label, an address, an outcome and a time,
//! and that is all this tool can return or search.
//!
//! Three things the reads do not do are done here:
//!
//! - `application.emails` answers an id nobody has with an empty list. `application.get` is read
//!   beside it: it refuses such an id, and so tells "was sent nothing" from "there is no such
//!   application".
//! - `application.emails` takes no filter and no page. Its rows (the portal keeps the 200 newest
//!   of a person) are filtered, counted and paged here, the way `email.log` does it.
//! - Each part of the answer fails on its own. A Test-mode key is refused the log and the
//!   progress; the answer then says so in their place and still holds what could be read.

use std::collections::BTreeMap;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::common::{
    self, Answer, IdKind, NamedCount, Needs, Read, Scope, Section, ToolError, ToolResult, ToolSpec,
    UNREADABLE, taken,
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{Day, Page, keep, shown},
    staff_api::{Call, StaffApiError, WhoAmI},
};

/// What one person was sent. `application.get` stands beside the list as the read that refuses
/// an application that does not exist.
const EMAILS: Section = Section {
    name: "emails",
    needs: Needs::All(&["applications.read"]),
    reads: &["application.get", "application.emails"],
};
/// The log of every email. Only an admin may read it, and it has no Test-mode view.
const EMAIL_LOG: Section = Section {
    name: "email_log",
    needs: Needs::Admin,
    reads: &["email.log"],
};
/// What is being sent right now. Any staff member may ask; it has no Test-mode view either.
const PROGRESS: Section = Section {
    name: "progress",
    needs: Needs::AnyStaff,
    reads: &["email.progress"],
};
/// The kinds of email the log holds. They come with every reply of `email.log`.
const KINDS: Section = Section {
    name: "kinds",
    needs: Needs::Admin,
    reads: &["email.log"],
};

pub(crate) const SEARCH_EMAILS: ToolSpec = ToolSpec {
    name: "search_emails",
    sections: &[EMAILS, EMAIL_LOG, PROGRESS, KINDS],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&SEARCH_EMAILS];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// `email.log` cuts its search to 120 characters.
const SEARCH_MAX_CHARS: usize = 120;
/// A kind is at most 80 characters long wherever the portal makes one.
const KIND_MAX_CHARS: usize = 80;
/// The portal cuts a label to 200 characters when it logs an email.
const LABEL_CHARS: usize = 200;
const ERROR_CHARS: usize = 200;
const NAME_CHARS: usize = 120;
/// `application.emails` returns the newest emails of a person, and never more than this.
const PERSON_EMAILS_READ: usize = 200;
/// How many kinds of email an answer lists.
const KINDS_SHOWN: usize = 100;
/// How many kinds the progress of a run is broken down by.
const PROGRESS_KINDS_SHOWN: usize = 20;
/// The portal counts at most this many emails of a run, without saying so.
const PROGRESS_READ: u64 = 5_000;
const PROGRESS_CUT: &str = "The portal counts 5,000 emails of a run at most, and this one has at \
    least that many: every number here is a least number.";
/// What the emails of one person are.
const ONE_APPLICATION: &str = "These are the emails about this one application whose sending has \
    ended, sent or failed. One still queued or being retried is not here (see sections progress), \
    and neither are emails about another application of the same person.";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// `application.get`, as far as this tool reads it: who the emails went to. Everything else
    /// the stored application holds is left out by not being here.
    struct Applicant {
        id: String,
        name: String,
        email: String,
        /// True on a Test-mode account.
        test: bool,
    }
}

keep! {
    /// `application.emails`: the newest emails of one person, newest first.
    struct PersonEmails {
        items: Vec<PersonEmail>,
    }
}

keep! {
    /// One row of `application.emails`. Its id is not read.
    struct PersonEmail {
        label: String,
        to: String,
        status: String,
        error: String,
        at: String,
    }
}

keep! {
    /// `email.log`: one page of the log, the counts of both outcomes under the same filters,
    /// and every kind of email the log holds.
    struct EmailLog {
        items: Vec<LoggedEmail>,
        total: u64,
        counts: LogCounts,
        kinds: Vec<String>,
    }
}

keep! {
    struct LogCounts {
        sent: u64,
        failed: u64,
    }
}

keep! {
    /// One row of `email.log`. Its id and the id of the template it was made from are not read.
    struct LoggedEmail {
        at: String,
        kind: String,
        label: String,
        to: String,
        status: String,
        error: String,
        application_id: String,
        applicant_name: String,
        retryable: bool,
    }
}

keep! {
    /// `email.progress`. The error texts an admin gets with it are not read: they are not tied
    /// to a recipient here, and can name one.
    struct Progress {
        active: bool,
        since: String,
        total: u64,
        sent: u64,
        failed: u64,
        skipped: u64,
        queued: u64,
        retrying: u64,
        groups: Vec<ProgressGroup>,
        next_retry_at: String,
    }
}

keep! {
    struct ProgressGroup {
        label: String,
        total: u64,
        done: u64,
        failed: u64,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// Whose emails the answer lists.
    struct ApplicantShown {
        application_id: String,
        name: String,
        email: String,
        test_account: bool,
    }
}

shown! {
    /// One email in a list: what it was, where it went and what became of it. A row of the log
    /// also says its kind, the applicant it was about and, when it failed, whether it can still
    /// be sent again from the dashboard.
    struct EmailShown {
        /// When it was sent, or when it failed for good.
        at: String,
        kind: String,
        label: String,
        to: String,
        /// `sent` or `failed`.
        status: String,
        error: String,
        application_id: String,
        /// The applicant's name.
        name: String,
        retryable: bool,
    }
}

impl EmailShown {
    fn of_person(row: PersonEmail, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        Self {
            at: text(row.at, 40),
            label: text(row.label, LABEL_CHARS),
            to: common::email_field(row.to, scrub),
            status: text(row.status, 20),
            error: text(row.error, ERROR_CHARS),
            ..Self::default()
        }
    }

    fn of_log(row: LoggedEmail, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        // Every row carries the flag, and it only says something about an email that failed.
        let failed = row.status.as_deref().map(str::trim) == Some("failed");
        Self {
            at: text(row.at, 40),
            kind: text(row.kind, KIND_MAX_CHARS),
            label: text(row.label, LABEL_CHARS),
            to: common::email_field(row.to, scrub),
            status: text(row.status, 20),
            error: text(row.error, ERROR_CHARS),
            application_id: common::id_field(row.application_id, scrub),
            name: text(row.applicant_name, NAME_CHARS),
            retryable: row.retryable.filter(|_| failed),
        }
    }
}

/// How many emails have each outcome, under every filter of the call but the status.
#[derive(Serialize)]
struct CountsShown {
    statuses: Vec<NamedCount>,
}

/// What was listed, said back.
#[derive(Serialize)]
struct FiltersShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    application_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    date_from: Option<Day>,
    #[serde(skip_serializing_if = "Option::is_none")]
    date_to: Option<Day>,
}

/// How much of one person's emails the list and its counts rest on.
#[derive(Serialize)]
struct CoverageShown {
    /// How many emails the portal sent for this person: its newest, at most 200.
    emails_read: usize,
    /// `false` when the portal may hold older emails than it sent.
    complete: bool,
    note: String,
}

shown! {
    /// The emails going out right now.
    struct ProgressShown {
        active: bool,
        run_started_at: String,
        total: u64,
        sent: u64,
        failed: u64,
        skipped: u64,
        queued: u64,
        retrying: u64,
        next_retry_at: String,
        by_kind: Vec<ProgressKindShown>,
        more_kinds: usize,
        /// `false` when the portal stopped counting at its limit.
        complete: bool,
        note: &'static str,
    }
}

shown! {
    struct ProgressKindShown {
        kind: String,
        total: u64,
        done: u64,
        failed: u64,
    }
}

fn shown_progress(progress: Progress, scrub: Scrub) -> ProgressShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let more_kinds = progress
        .groups
        .as_ref()
        .and_then(|groups| more_than(groups.len(), PROGRESS_KINDS_SHOWN));
    let cut = progress.total.is_some_and(|total| total >= PROGRESS_READ);
    ProgressShown {
        complete: cut.then_some(false),
        note: cut.then_some(PROGRESS_CUT),
        active: progress.active,
        run_started_at: text(progress.since, 40),
        total: progress.total,
        sent: progress.sent,
        failed: progress.failed,
        skipped: progress.skipped,
        queued: progress.queued,
        retrying: progress.retrying,
        next_retry_at: text(progress.next_retry_at, 40),
        by_kind: progress.groups.map(|groups| {
            groups
                .into_iter()
                .take(PROGRESS_KINDS_SHOWN)
                .map(|group| ProgressKindShown {
                    kind: text(group.label, KIND_MAX_CHARS),
                    total: group.total,
                    done: group.done,
                    failed: group.failed,
                })
                .collect()
        }),
        more_kinds,
    }
}

/// How many of `all` are left out when `shown` are shown; `None` when none are.
fn more_than(all: usize, shown: usize) -> Option<usize> {
    Some(all.saturating_sub(shown)).filter(|more| *more > 0)
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

/// What became of an email, as the portal stores it.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum EmailStatus {
    Sent,
    Failed,
}

impl EmailStatus {
    /// The status as the portal stores it, and as an answer says it back.
    pub const fn as_stored(self) -> &'static str {
        match self {
            Self::Sent => "sent",
            Self::Failed => "failed",
        }
    }
}

// The parts of `search_emails`'s answer. (Not a doc comment: it would be served to the client
// as the description of every item of `sections`, beside the argument's own.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum EmailSection {
    Emails,
    EmailLog,
    Progress,
    Kinds,
}

impl EmailSection {
    /// Every part, in the order an answer is put together.
    const ALL: [Self; 4] = [Self::Emails, Self::EmailLog, Self::Progress, Self::Kinds];

    /// The part's name in the answer, what it needs from the role and what it reads.
    const fn spec(self) -> &'static Section {
        match self {
            Self::Emails => &EMAILS,
            Self::EmailLog => &EMAIL_LOG,
            Self::Progress => &PROGRESS,
            Self::Kinds => &KINDS,
        }
    }
}

/// The arguments of `search_emails`. Every one is optional; the comments are what an AI model
/// reads. It has no `Debug`: a search can be a person's address.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SearchEmailsArgs {
    /// One person, by their application id: it starts with "OL-" and is in every row that names
    /// a person (find it with search_applications or list_interns). With it the tool lists what
    /// that person was sent (section emails). Without it the tool reads the log of every email
    /// (section email_log, admins only).
    #[serde(default)]
    #[schemars(with = "String")]
    pub application_id: Option<String>,
    /// Text to look for in the address an email went to and in its label (any part of them,
    /// upper or lower case), for example "offer" or "example.com". At most 120 characters. The
    /// text of an email is not stored and cannot be searched.
    #[serde(default)]
    #[schemars(with = "String")]
    pub search: Option<String>,
    /// Only emails that were sent, or only those that failed for good. Left out: both. The
    /// counts cover both either way.
    #[serde(default)]
    #[schemars(with = "EmailStatus")]
    pub status: Option<EmailStatus>,
    /// For email_log only: emails of exactly this kind, spelled as in the rows and in section
    /// kinds, for example "Formal offer" or "Custom email". At most 80 characters. Not with
    /// application_id: use search with a word of the label there.
    #[serde(default)]
    #[schemars(with = "String")]
    pub kind: Option<String>,
    /// Only emails from this day on, YYYY-MM-DD, counted in India time.
    #[serde(default)]
    #[schemars(with = "String")]
    pub date_from: Option<String>,
    /// Only emails up to and including this day, YYYY-MM-DD, counted in India time.
    #[serde(default)]
    #[schemars(with = "String")]
    pub date_to: Option<String>,
    /// Which page of the list, from 1. Left out: 1.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100000))]
    pub page: Option<u32>,
    /// Rows per page, 1 to 50. Left out: 25.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 50))]
    pub page_size: Option<u32>,
    /// The parts to return. Left out or empty: emails when application_id is given, otherwise
    /// email_log. emails: what one person was sent, newest first (label, address, sent or
    /// failed, the error of a failed one, the time); needs application_id; the portal keeps a
    /// person's 200 newest emails. email_log: every email the system sent or failed to send,
    /// newest first, with its kind, the applicant it was about and, for a failed one, whether
    /// it can still be sent again from the dashboard; admins only; not with application_id.
    /// progress: the emails going out right now: whether a run is active, how many of it are
    /// sent, failed, skipped (the system decided not to send them), queued and retrying, the
    /// same per kind, and when the next retry is due. A run is everything queued since the
    /// oldest email still waiting, within the last 6 hours, without sign-in links and
    /// application receipts; when nothing is waiting, active is false and the numbers are 0.
    /// kinds: the kinds of email the log holds, to pick a kind from; admins only. A Test-mode
    /// key gets emails only.
    #[serde(default)]
    #[schemars(with = "Vec<EmailSection>")]
    pub sections: Option<Vec<EmailSection>>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const NARROW_BY: &str = "Narrow the list with status, search, date_from and date_to.";
const NOT_FOUND_NEXT: &str = "Check the id, or look the person up with search_applications.";
const ONE_PERSON_STILL: &str =
    "With application_id, this tool still lists what one person was sent.";

#[tool_router(router = tool_router_emails, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "search_emails",
        title = "Emails a person was sent, and the email log",
        description = "Email log page: what the system emailed and whether it went out. Returns \
            one row per email (time, label, the address it went to, status sent or failed, the \
            error of a failed one), a page block with the total, counts per status and the \
            filters applied. With application_id it lists what was sent about that application (key \
            emails; needs the applications.read permission); find the id with \
            search_applications or list_interns. Without it, it reads the log of every email \
            the system sent, staff invites and sign-in links included (key email_log, with each \
            email's kind and the applicant it was about; admins only). sections adds progress \
            (what is being sent right now) and kinds. Use it for what a person was sent, which \
            emails failed, or whether an offer email went out. The text of an email is not \
            stored: it can never be returned or searched, and search looks in addresses and \
            labels only. The log has no batches and no Test-mode view.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn search_emails(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<SearchEmailsArgs>,
    ) -> CallToolResult {
        common::finished(search(&ctx, args).await)
    }
}

/// The two reads behind one person's emails: the application itself, and the emails.
type PersonRead = (
    Result<Applicant, StaffApiError>,
    Result<PersonEmails, StaffApiError>,
);

/// The filters of a call, as both lists apply them.
struct Filters {
    search: Option<String>,
    status: Option<EmailStatus>,
    kind: Option<String>,
    date_from: Option<Day>,
    date_to: Option<Day>,
}

impl Filters {
    /// One page of the log under these filters.
    fn log_call(&self, page: u64, page_size: u64) -> Call {
        // The log takes moments, and its upper bound is exclusive: a day in India runs from
        // its midnight there to the next one. A day with no day after it is no bound at all.
        let midnight = |day: Day| format!("{day}T00:00:00+05:30");
        let after_the_last_day = self.date_to.and_then(|day| day.plus_days(1));
        Call::new("email.log")
            .param("page", page)
            .param("pageSize", page_size)
            .param_if("status", self.status.map(EmailStatus::as_stored))
            .param_if("kind", self.kind.as_deref())
            .param_if("q", self.search.as_deref())
            .param_if("from", self.date_from.map(midnight))
            .param_if("to", after_the_last_day.map(midnight))
    }

    /// Whether one email of a person passes the search and the days, as the log would decide
    /// it: the text anywhere in the address or the label, whatever its case, and the day the
    /// email has in India.
    fn pass_all_but_status(&self, row: &PersonEmail) -> bool {
        let holds = |field: &Option<String>, wanted: &str| {
            field
                .as_deref()
                .is_some_and(|text| text.to_lowercase().contains(wanted))
        };
        let found = self.search.as_deref().is_none_or(|search| {
            let wanted = search.to_lowercase();
            holds(&row.to, &wanted) || holds(&row.label, &wanted)
        });
        let any_day = self.date_from.is_none() && self.date_to.is_none();
        let in_days = any_day
            || row
                .at
                .as_deref()
                .and_then(Day::of_instant)
                .is_some_and(|day| {
                    self.date_from.is_none_or(|from| day >= from)
                        && self.date_to.is_none_or(|to| day <= to)
                });
        found && in_days
    }

    fn pass_status(&self, row: &PersonEmail) -> bool {
        self.status
            .is_none_or(|status| row.status.as_deref().map(str::trim) == Some(status.as_stored()))
    }

    fn shown(&self, application_id: Option<&str>, scrub: Scrub) -> FiltersShown {
        FiltersShown {
            application_id: application_id.map(|id| scrub.id(id)),
            search: self
                .search
                .as_deref()
                .map(|search| scrub.text_cut(search, SEARCH_MAX_CHARS)),
            status: self.status.map(EmailStatus::as_stored),
            kind: self
                .kind
                .as_deref()
                .map(|kind| scrub.text_cut(kind, KIND_MAX_CHARS)),
            date_from: self.date_from,
            date_to: self.date_to,
        }
    }
}

async fn search(ctx: &Ctx, args: SearchEmailsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let application_id = args
        .application_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(IdKind::Application, id))
        .transpose()?;
    let filters = Filters {
        search: common::text_arg("search", args.search, SEARCH_MAX_CHARS)?,
        status: args.status,
        kind: common::text_arg("kind", args.kind, KIND_MAX_CHARS)?,
        date_from: common::day_arg("date_from", args.date_from)?,
        date_to: common::day_arg("date_to", args.date_to)?,
    };
    if let (Some(from), Some(to)) = (filters.date_from, filters.date_to)
        && from > to
    {
        return Err(ToolError::invalid(
            "date_from is after date_to. Give the earlier day as date_from.",
        ));
    }
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;
    // In the order an answer is put together, each part once.
    let named = args.sections.unwrap_or_default();
    let asked: Vec<EmailSection> = if !named.is_empty() {
        EmailSection::ALL
            .into_iter()
            .filter(|section| named.contains(section))
            .collect()
    } else if application_id.is_some() {
        vec![EmailSection::Emails]
    } else {
        vec![EmailSection::EmailLog]
    };
    if asked.contains(&EmailSection::Emails) && application_id.is_none() {
        return Err(ToolError::invalid(
            "The section emails lists what one person was sent, so it needs application_id (it \
             starts with \"OL-\"; find it with search_applications or list_interns). Without \
             one, ask for email_log.",
        ));
    }
    if asked.contains(&EmailSection::EmailLog) && application_id.is_some() {
        return Err(ToolError::invalid(
            "The section email_log is the log of every email and cannot be narrowed to one \
             application. Leave application_id out, or ask for the section emails.",
        ));
    }
    if filters.kind.is_some() && application_id.is_some() {
        return Err(ToolError::invalid(
            "kind filters the email log only: one person's emails carry no kind. With \
             application_id, use search with a word of the email's label instead.",
        ));
    }

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let refused: Vec<(EmailSection, String)> = asked
        .iter()
        .filter_map(|section| Some((*section, section.spec().refusal(&who)?)))
        .collect();
    let reads = |section: EmailSection| {
        asked.contains(&section) && !refused.iter().any(|(refused, _)| *refused == section)
    };
    let person_id = application_id
        .as_deref()
        .filter(|_| reads(EmailSection::Emails));
    let with_log = reads(EmailSection::EmailLog);
    let with_kinds = reads(EmailSection::Kinds);
    let with_progress = reads(EmailSection::Progress);

    // One batch: each part that is read is one read of it, and the person's emails two.
    let mut calls = Vec::new();
    if let Some(id) = person_id {
        calls.push(Call::new("application.get").param("id", id));
        calls.push(Call::new("application.emails").param("applicationId", id));
    }
    if with_log {
        calls.push(filters.log_call(page, page_size));
    } else if with_kinds {
        // The kinds come with every reply of the log, whatever it lists: the smallest page.
        calls.push(Call::new("email.log").param("page", 1).param("pageSize", 1));
    }
    if with_progress {
        calls.push(Call::new("email.progress"));
    }

    // The replies come back in the order of the calls.
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let mut person: Option<PersonRead> = if person_id.is_some() {
        let applicant = taken(ctx, &mut replies, &mut sent).await;
        let emails = taken(ctx, &mut replies, &mut sent).await;
        Some((applicant, emails))
    } else {
        None
    };
    let mut log: Read<EmailLog> = if with_log || with_kinds {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let mut progress: Read<Progress> = if with_progress {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    // Nobody has this id. An empty list of emails beside that would read as "was sent nothing".
    if let Some((Err(failure), _)) = &person
        && failure.status() == Some(404)
    {
        return Err(ToolError::from(failure.clone()).and(NOT_FOUND_NEXT));
    }

    let scrub = Scrub::masking_phones();
    let mut answer = Answer::new(Scope::without_batch(&who)).narrow_by(NARROW_BY);
    // A kind is matched letter for letter. One that is not among the kinds the log lists finds
    // nothing, and the answer then says what the kinds are instead of only "no emails".
    let unknown_kind = match (&filters.kind, &log) {
        (Some(kind), Some(Ok(log))) if with_log => log
            .kinds
            .as_ref()
            .filter(|known| !known.iter().any(|known| known.trim() == kind))
            .map(|_| kind.clone()),
        _ => None,
    };
    let mut kinds_listed = false;

    for section in &asked {
        let name = section.spec().name;
        if let Some((_, reason)) = refused.iter().find(|(refused, _)| refused == section) {
            answer = answer.unavailable(name, why_not(*section, reason, &who));
            continue;
        }
        answer = match section {
            EmailSection::Emails => match person.take() {
                Some((Ok(applicant), emails)) => {
                    let answer = answer.section(
                        "applicant",
                        ApplicantShown {
                            application_id: common::id_field(applicant.id, scrub),
                            name: common::text_field(applicant.name, NAME_CHARS, scrub),
                            email: common::email_field(applicant.email, scrub),
                            test_account: applicant.test.filter(|test| *test),
                        },
                    );
                    match emails {
                        Ok(PersonEmails { items: Some(items) }) => listed_for_person(
                            answer,
                            items,
                            &filters,
                            application_id.as_deref(),
                            (page, page_size),
                            scrub,
                        ),
                        Ok(PersonEmails { items: None }) => answer.failed(name, &UNREADABLE),
                        Err(failure) => answer.failed(name, &failure),
                    }
                }
                // Without the application itself nothing proves whose emails these would be.
                Some((Err(failure), _)) => answer.failed(name, &failure),
                None => answer.failed(name, &UNREADABLE),
            },
            EmailSection::EmailLog => match &mut log {
                Some(Ok(log)) => match (log.items.take(), log.total) {
                    (Some(items), Some(total)) => {
                        let answer = answer
                            .rows(
                                name,
                                items.into_iter().map(|row| EmailShown::of_log(row, scrub)),
                                Page::new(page, page_size, total),
                            )
                            .section("filters", filters.shown(None, scrub));
                        match log.counts.take().map(log_counts) {
                            Some(statuses) if !statuses.is_empty() => answer.section(
                                "counts",
                                CountsShown {
                                    statuses: common::named_counts(statuses, scrub),
                                },
                            ),
                            // The list stands without its counts, but they are not passed off
                            // as zero.
                            _ => answer.failed("counts", &UNREADABLE),
                        }
                    }
                    _ => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
            EmailSection::Progress => match progress.take() {
                Some(Ok(progress)) if progress.active.is_some() => {
                    answer.section(name, shown_progress(progress, scrub))
                }
                Some(Ok(_)) => answer.failed(name, &UNREADABLE),
                Some(Err(failure)) => answer.failed(name, &failure),
                None => answer.failed(name, &UNREADABLE),
            },
            EmailSection::Kinds => {
                kinds_listed = true;
                match &log {
                    Some(Ok(log)) => match &log.kinds {
                        Some(kinds) => with_kinds_listed(answer, kinds, scrub),
                        None => answer.failed(name, &UNREADABLE),
                    },
                    Some(Err(failure)) => answer.failed(name, failure),
                    None => answer.failed(name, &UNREADABLE),
                }
            }
        };
    }

    if let Some(kind) = unknown_kind {
        answer = answer.section(
            "kind_hint",
            format!(
                "The log has no kind \"{}\". A kind is matched exactly, capitals included: \
                 pick one of the kinds listed in kinds.",
                scrub.text_cut(&kind, KIND_MAX_CHARS)
            ),
        );
        if let (false, Some(Ok(log))) = (kinds_listed, &log)
            && let Some(kinds) = &log.kinds
        {
            answer = with_kinds_listed(answer, kinds, scrub);
        }
    }
    Ok(answer.finish(ctx))
}

/// Why a part is not available, and for the log what the caller can do instead.
fn why_not(section: EmailSection, reason: &str, who: &WhoAmI) -> String {
    if section == EmailSection::EmailLog && EMAILS.refusal(who).is_none() {
        format!("{reason} {ONE_PERSON_STILL}")
    } else {
        reason.to_owned()
    }
}

/// The counts of the log, by the name of each outcome. A count that is missing is left out.
fn log_counts(counts: LogCounts) -> BTreeMap<String, u64> {
    [
        (EmailStatus::Sent, counts.sent),
        (EmailStatus::Failed, counts.failed),
    ]
    .into_iter()
    .filter_map(|(status, count)| Some((status.as_stored().to_owned(), count?)))
    .collect()
}

/// Adds the kinds of email the log holds, in the order the portal lists them (A to Z).
fn with_kinds_listed(answer: Answer, kinds: &[String], scrub: Scrub) -> Answer {
    let named: Vec<String> = kinds
        .iter()
        .filter(|kind| !kind.trim().is_empty())
        .map(|kind| scrub.text_cut(kind.trim(), KIND_MAX_CHARS))
        .collect();
    let more = more_than(named.len(), KINDS_SHOWN);
    let answer = answer.section(
        KINDS.name,
        named.into_iter().take(KINDS_SHOWN).collect::<Vec<_>>(),
    );
    match more {
        Some(more) => answer.section("more_kinds", more),
        None => answer,
    }
}

/// One person's emails as the answer lists them: filtered, counted and paged here, because
/// `application.emails` does none of it.
fn listed_for_person(
    answer: Answer,
    items: Vec<PersonEmail>,
    filters: &Filters,
    application_id: Option<&str>,
    (page, page_size): (u64, u64),
    scrub: Scrub,
) -> Answer {
    let emails_read = items.len();
    // Both outcomes are counted, also when none of the emails has one of them: these numbers
    // are counted here from what was read, so a zero is an answer.
    let mut statuses: BTreeMap<String, u64> = [EmailStatus::Sent, EmailStatus::Failed]
        .into_iter()
        .map(|status| (status.as_stored().to_owned(), 0))
        .collect();
    let mut matching = Vec::new();
    for row in items
        .into_iter()
        .filter(|row| filters.pass_all_but_status(row))
    {
        if let Some(status) = row.status.as_deref().map(str::trim)
            && !status.is_empty()
        {
            *statuses.entry(status.to_owned()).or_insert(0) += 1;
        }
        if filters.pass_status(&row) {
            matching.push(row);
        }
    }
    let total = u64::try_from(matching.len()).unwrap_or(u64::MAX);
    let skip =
        usize::try_from(page.saturating_sub(1).saturating_mul(page_size)).unwrap_or(usize::MAX);
    let take = usize::try_from(page_size).unwrap_or(usize::MAX);
    let complete = emails_read < PERSON_EMAILS_READ;
    answer
        .rows(
            EMAILS.name,
            matching
                .into_iter()
                .skip(skip)
                .take(take)
                .map(|row| EmailShown::of_person(row, scrub)),
            Page::new(page, page_size, total),
        )
        .section(
            "counts",
            CountsShown {
                statuses: common::named_counts(statuses, scrub),
            },
        )
        .section("filters", filters.shown(application_id, scrub))
        .section(
            "coverage",
            CoverageShown {
                emails_read,
                complete,
                note: if complete {
                    ONE_APPLICATION.to_owned()
                } else {
                    format!(
                        "The portal returns a person's {PERSON_EMAILS_READ} newest emails, and \
                         this person has at least that many. Older ones are not in this list \
                         or in its counts. {ONE_APPLICATION}"
                    )
                },
            },
        )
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

    const LOG: &str = include_str!("../../tests/fixtures/emails__email_log.json");
    const PERSON: &str = include_str!("../../tests/fixtures/emails__application_emails.json");
    const APPLICANT: &str = include_str!("../../tests/fixtures/emails__application_get.json");
    const PROGRESS_RUNNING: &str = include_str!("../../tests/fixtures/emails__email_progress.json");
    const PROGRESS_IDLE: &str =
        include_str!("../../tests/fixtures/emails__email_progress_idle.json");

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<EmailLog>(LOG);
        shape::assert_tolerant::<PersonEmails>(PERSON);
        shape::assert_tolerant::<Applicant>(APPLICANT);
        shape::assert_tolerant::<Progress>(PROGRESS_RUNNING);
        shape::assert_tolerant::<Progress>(PROGRESS_IDLE);
    }

    fn keys(value: &Value) -> Vec<&str> {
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
    fn a_row_of_the_log_keeps_what_a_list_shows_and_nothing_else() {
        let log: EmailLog = serde_json::from_str(LOG).unwrap();
        let rows: Vec<Value> = log
            .items
            .unwrap()
            .into_iter()
            .map(|row| {
                serde_json::to_value(EmailShown::of_log(row, Scrub::masking_phones())).unwrap()
            })
            .collect();
        // A sent email about an applicant: no error, and nothing about sending it again.
        assert_eq!(
            keys(&rows[0]),
            [
                "application_id",
                "at",
                "kind",
                "label",
                "name",
                "status",
                "to"
            ]
        );
        // A failed one says why, and whether the dashboard can still send it again.
        assert_eq!(
            keys(&rows[1]),
            [
                "application_id",
                "at",
                "error",
                "kind",
                "label",
                "name",
                "retryable",
                "status",
                "to"
            ]
        );
        assert_eq!(rows[1]["retryable"], true);
        assert_eq!(rows[4]["retryable"], false);
        // An email that is not about an applicant names none.
        assert_eq!(keys(&rows[3]), ["at", "kind", "label", "status", "to"]);
    }

    #[test]
    fn a_row_of_one_persons_emails_keeps_five_fields() {
        let emails: PersonEmails = serde_json::from_str(PERSON).unwrap();
        let rows: Vec<Value> = emails
            .items
            .unwrap()
            .into_iter()
            .map(|row| {
                serde_json::to_value(EmailShown::of_person(row, Scrub::masking_phones())).unwrap()
            })
            .collect();
        assert_eq!(keys(&rows[1]), ["at", "label", "status", "to"]);
        assert_eq!(keys(&rows[3]), ["at", "error", "label", "status", "to"]);
        assert_eq!(
            rows[3]["error"],
            "550 mailbox full, retry via [link removed] or call [phone removed]"
        );
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let row: LoggedEmail =
            serde_json::from_value(json!({ "to": "asha.verma@example.com", "retryable": false }))
                .unwrap();
        assert_eq!(
            serde_json::to_value(EmailShown::of_log(row, Scrub::masking_phones())).unwrap(),
            json!({ "to": "asha.verma@example.com" }),
            "no status is not sent, and an email that did not fail says nothing about a retry"
        );
        let idle: Progress = serde_json::from_str(PROGRESS_IDLE).unwrap();
        assert_eq!(
            serde_json::to_value(shown_progress(idle, Scrub::masking_phones())).unwrap(),
            json!({
                "active": false,
                "total": 0,
                "sent": 0,
                "failed": 0,
                "skipped": 0,
                "queued": 0,
                "retrying": 0,
                "by_kind": []
            }),
            "no run and no retry are left out; the zeros were sent and are said"
        );
        let nothing: Progress = serde_json::from_value(json!({})).unwrap();
        assert_eq!(
            serde_json::to_value(shown_progress(nothing, Scrub::masking_phones())).unwrap(),
            json!({})
        );
    }

    #[test]
    fn the_progress_of_a_run_is_shown_without_its_error_texts() {
        let running: Progress = serde_json::from_str(PROGRESS_RUNNING).unwrap();
        let shown = serde_json::to_value(shown_progress(running, Scrub::masking_phones())).unwrap();
        assert_eq!(
            shown,
            json!({
                "active": true,
                "run_started_at": "2026-12-25T05:58:00.000Z",
                "total": 120,
                "sent": 96,
                "failed": 2,
                "skipped": 4,
                "queued": 15,
                "retrying": 3,
                "next_retry_at": "2026-12-25T06:35:00.000Z",
                "by_kind": [
                    { "kind": "Batch welcome & first session", "total": 80, "done": 70, "failed": 1 },
                    { "kind": "Custom email", "total": 30, "done": 25, "failed": 1 },
                    {
                        "kind": "Notice (questions to [phone removed], call on [link removed])",
                        "total": 10,
                        "done": 7,
                        "failed": 0
                    }
                ]
            })
        );
    }

    #[test]
    fn more_kinds_of_a_run_than_fit_are_counted() {
        let groups: Vec<Value> = (0..PROGRESS_KINDS_SHOWN + 3)
            .map(|number| json!({ "label": format!("Kind {number}"), "total": 1, "done": 1, "failed": 0 }))
            .collect();
        let progress: Progress =
            serde_json::from_value(json!({ "active": true, "groups": groups })).unwrap();
        let shown =
            serde_json::to_value(shown_progress(progress, Scrub::masking_phones())).unwrap();
        assert_eq!(
            shown["by_kind"].as_array().unwrap().len(),
            PROGRESS_KINDS_SHOWN
        );
        assert_eq!(shown["more_kinds"], 3);
    }

    fn filters(
        search: Option<&str>,
        status: Option<EmailStatus>,
        days: (Option<&str>, Option<&str>),
    ) -> Filters {
        Filters {
            search: search.map(str::to_owned),
            status,
            kind: None,
            date_from: days.0.map(|day| Day::parse(day).unwrap()),
            date_to: days.1.map(|day| Day::parse(day).unwrap()),
        }
    }

    #[test]
    fn a_day_is_a_day_in_india_for_the_log_and_for_one_person_alike() {
        // To the log: from midnight in India on the first day to midnight after the last.
        let call = filters(None, None, (Some("2026-12-10"), Some("2026-12-10"))).log_call(1, 25);
        assert_eq!(
            serde_json::to_value(&call).unwrap(),
            json!({
                "method": "email.log",
                "params": {
                    "page": 1,
                    "pageSize": 25,
                    "from": "2026-12-10T00:00:00+05:30",
                    "to": "2026-12-11T00:00:00+05:30"
                }
            })
        );
        // The last day there is has no day after it: no upper bound is the same thing.
        let call = filters(None, None, (None, Some("9999-12-31"))).log_call(1, 25);
        assert_eq!(
            serde_json::to_value(&call).unwrap()["params"],
            json!({ "page": 1, "pageSize": 25 })
        );
        let call = filters(None, None, (None, Some("2026-12-31"))).log_call(2, 50);
        assert_eq!(
            serde_json::to_value(&call).unwrap()["params"],
            json!({ "page": 2, "pageSize": 50, "to": "2027-01-01T00:00:00+05:30" })
        );

        // For one person the same days are compared here. 20:00 UTC on the 9th is 01:30 on
        // the 10th in India.
        let late = |at: &str| -> PersonEmail {
            serde_json::from_value(json!({ "at": at, "status": "sent" })).unwrap()
        };
        let the_tenth = filters(None, None, (Some("2026-12-10"), Some("2026-12-10")));
        assert!(the_tenth.pass_all_but_status(&late("2026-12-09T20:00:00.000Z")));
        assert!(the_tenth.pass_all_but_status(&late("2026-12-10T18:29:59.999Z")));
        assert!(!the_tenth.pass_all_but_status(&late("2026-12-10T18:30:00.000Z")));
        assert!(!the_tenth.pass_all_but_status(&late("2026-12-09T18:29:59.999Z")));
        // A time that cannot be read is on no day; without a day asked for it still counts.
        assert!(!the_tenth.pass_all_but_status(&late("some time ago")));
        assert!(filters(None, None, (None, None)).pass_all_but_status(&late("some time ago")));
    }

    #[test]
    fn one_persons_emails_are_searched_like_the_log_searches() {
        let row: PersonEmail = serde_json::from_value(json!({
            "label": "Offer deadline reminder",
            "to": "Asha.Verma@example.com",
            "status": "failed"
        }))
        .unwrap();
        for found in [
            "offer",
            "DEADLINE",
            "asha.verma@",
            "example.com",
            "line rem",
        ] {
            assert!(
                filters(Some(found), None, (None, None)).pass_all_but_status(&row),
                "{found}"
            );
        }
        for missing in ["formal", "asha verma", "failed"] {
            assert!(
                !filters(Some(missing), None, (None, None)).pass_all_but_status(&row),
                "{missing}: the status and the error are not searched"
            );
        }
        assert!(filters(None, Some(EmailStatus::Failed), (None, None)).pass_status(&row));
        assert!(!filters(None, Some(EmailStatus::Sent), (None, None)).pass_status(&row));
        assert!(filters(None, None, (None, None)).pass_status(&row));
    }

    #[test]
    fn every_status_and_section_is_spelled_as_the_portal_and_the_answer_spell_it() {
        for (sent, stored) in [("sent", "sent"), ("failed", "failed")] {
            let status: EmailStatus = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(status.as_stored(), stored);
        }
        for wrong in ["Sent", "FAILED", "queued", ""] {
            assert!(
                serde_json::from_value::<EmailStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (named, key) in [
            ("emails", "emails"),
            ("email_log", "email_log"),
            ("progress", "progress"),
            ("kinds", "kinds"),
        ] {
            let section: EmailSection = serde_json::from_value(json!(named)).unwrap();
            assert_eq!(section.spec().name, key);
        }
        // Every part an answer can hold is one the registry reports, under the same name.
        let registered: Vec<&str> = SEARCH_EMAILS
            .sections
            .iter()
            .map(|section| section.name)
            .collect();
        let asked_for: Vec<&str> = EmailSection::ALL
            .iter()
            .map(|section| section.spec().name)
            .collect();
        assert_eq!(registered, asked_for);
    }

    #[test]
    fn the_counts_of_the_log_hold_what_was_sent_and_nothing_made_up() {
        let both: LogCounts =
            serde_json::from_value(json!({ "sent": 131, "failed": 6, "all": 137 })).unwrap();
        assert_eq!(
            log_counts(both),
            BTreeMap::from([("failed".to_owned(), 6), ("sent".to_owned(), 131)])
        );
        let one: LogCounts = serde_json::from_value(json!({ "sent": 0 })).unwrap();
        assert_eq!(log_counts(one), BTreeMap::from([("sent".to_owned(), 0)]));
        let none: LogCounts = serde_json::from_value(json!({ "sent": "many" })).unwrap();
        assert!(log_counts(none).is_empty());
    }
}
