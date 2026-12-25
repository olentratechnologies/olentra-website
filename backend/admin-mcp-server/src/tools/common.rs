//! What every tool shares. Read this file before writing a tool; `whoami.rs` and
//! `applications.rs` show it in use.
//!
//! 1. [`ToolError`] and [`ToolResult`]: a tool's logic returns `Result<CallToolResult, ToolError>`
//!    and uses `?`; the `#[tool]` function itself ends with [`finished`].
//! 2. Arguments: [`text_arg`], [`email_arg`], [`day_arg`], [`page_args`], [`number_arg`],
//!    [`only_true`], [`id_arg`], [`plain_id_arg`]. rmcp only deserialises; these check ranges,
//!    lengths and id shapes, and their refusals say what to send instead. Check every argument
//!    before the first staff API call.
//! 3. Permissions: [`Section`], [`Needs`], [`ToolSpec`]. Each tool declares what each part of
//!    its answer needs. `Section::refusal` decides from `whoami` BEFORE anything is read, and
//!    the `whoami` tool reports the same table to the caller.
//! 4. The batch rule: [`Scope::for_batch`] and [`Scope::nothing_found`].
//! 5. The answer: [`Answer`] puts the scope, paging and truncation around a tool's data, runs the
//!    scrub and the tripwire, keeps the answer within the byte budget and writes the one compact
//!    JSON text block. A tool that makes several reads answers with the parts that worked and
//!    marks the others with [`Answer::failed`].
//! 6. Fields and breakdowns: [`text_field`], [`id_field`], [`email_field`] and [`link_field`]
//!    shape one value of a reply, and [`named_counts`] turns a breakdown into a list.
//! 7. Several reads in one answer: send them as one `ctx.batch`, take each reply in order with
//!    [`taken`] into a [`Read`], and write a piece that has a read of its own as a [`Part`], so
//!    that a failed read is said to have failed and is never shown as empty. [`unreadable`] is
//!    the error for a reply the whole answer rests on.
//!
//! Rules for what goes into an answer (the owner's, enforced here and in the staff API):
//!
//! - By default: names, emails, status, scores and work details.
//! - Phone, location, staff notes and reviewer comments: only for ONE named person and only when
//!   the caller asks (pass `Include::Contact` / `Include::Notes` on).
//! - A phone number is masked in every text of every answer, also in an answer with contact
//!   details: a number someone typed into a note is not the person's contact detail. The one
//!   number an answer may show is handed over with [`Answer::contact_phone`], and nothing else
//!   switches the mask off.
//! - Profile links and people's own reasons: only in one-person tools.
//! - Never, whatever is asked: IP address, user agent, typed name, file and attachment ids,
//!   resume text, meeting and invite links, signed image links, account ids, hashes, the names
//!   of unidentified meeting guests, the other applicant named in an AI "possible copy" note.
//! - Long text (handbooks, plans, templates, announcements): an excerpt, on request.
//! - Never use data as a JSON key (a name, a skill): write a list of `{ "name", "count" }`.

use std::{collections::BTreeMap, fmt, ops::RangeInclusive, sync::Arc};

use rmcp::model::{CallToolResult, ContentBlock};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::{
    cache::Slot,
    ctx::{Ctx, Meter},
    scrub::{self, Holds, Scrub},
    shape::{self, Day, Page, keep},
    staff_api::{BatchReplies, Call, StaffApiError, WhoAmI},
};

// ---------------------------------------------------------------------------------------------
// 1. Errors
// ---------------------------------------------------------------------------------------------

/// A failed tool call, as the text the caller reads: `CODE: message`.
///
/// `?` turns a [`StaffApiError`] into one, in the staff API's own words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolError(String);

/// What a tool's logic returns.
pub type ToolResult = Result<CallToolResult, ToolError>;

impl ToolError {
    /// The caller's mistake: `INVALID_REQUEST: <message>`. Say what to send instead.
    pub fn invalid(message: impl fmt::Display) -> Self {
        Self(format!("INVALID_REQUEST: {message}"))
    }

    /// Nothing matches what the caller named: `NOT_FOUND: <message>`. Say where it was looked
    /// for and what to try instead.
    pub fn not_found(message: impl fmt::Display) -> Self {
        Self(format!("NOT_FOUND: {message}"))
    }

    /// Nobody can say whether a change was prepared. `message` brings its own code.
    pub fn unconfirmed(message: &str) -> Self {
        Self(message.to_owned())
    }

    /// This server's own failure: `INTERNAL: <message>`. Never put data in the message.
    pub fn internal(message: impl fmt::Display) -> Self {
        Self(format!("INTERNAL: {message}"))
    }

    /// Adds a sentence, for example how to narrow a request that was too large.
    #[must_use]
    pub fn and(mut self, sentence: &str) -> Self {
        self.0.push(' ');
        self.0.push_str(sentence);
        self
    }

    pub fn text(&self) -> &str {
        &self.0
    }
}

impl From<StaffApiError> for ToolError {
    fn from(failure: StaffApiError) -> Self {
        Self(failure.tool_text())
    }
}

impl From<ToolError> for CallToolResult {
    fn from(error: ToolError) -> Self {
        CallToolResult::error(vec![ContentBlock::text(error.0)])
    }
}

/// The last line of every `#[tool]` function: the answer, or the failure as a tool error.
pub fn finished(result: ToolResult) -> CallToolResult {
    result.unwrap_or_else(CallToolResult::from)
}

/// A part of a reply the tool cannot do without (the rows of a list, a total).
///
/// Every field of a keep-list struct is optional, and a missing field must never be read as
/// "none" or "empty": it means the staff API answered something this server does not
/// understand. This turns it into that error.
pub fn required<T>(part: Option<T>) -> Result<T, ToolError> {
    part.ok_or_else(|| StaffApiError::Unreadable { status: 200 }.into())
}

// ---------------------------------------------------------------------------------------------
// 1b. Answers made of several reads
// ---------------------------------------------------------------------------------------------

/// One piece of a section that comes from a read of its own: what was read, or why it could not
/// be. A failed piece is never left out, and never written as empty.
#[derive(Serialize)]
#[serde(untagged)]
pub enum Part<T> {
    Told(T),
    Missing { available: bool, reason: String },
}

impl<T> Part<T> {
    pub fn failed(failure: &StaffApiError) -> Self {
        Self::Missing {
            available: false,
            reason: failure.tool_text(),
        }
    }

    /// What was read, or "the reply could not be read" when the field is not in it.
    pub fn told(part: Option<T>) -> Self {
        part.map_or_else(|| Self::failed(&UNREADABLE), Self::Told)
    }
}

/// A reply that lacks the part a section is made of.
pub static UNREADABLE: StaffApiError = StaffApiError::Unreadable { status: 200 };

/// The same as a failed tool call, for a reply the whole answer rests on.
pub fn unreadable() -> ToolError {
    StaffApiError::Unreadable { status: 200 }.into()
}

/// What one read of a batch gave: `None` when it was not asked for.
pub type Read<T> = Option<Result<T, StaffApiError>>;

/// The next reply of a batch, as its data. `sent` holds the calls of the batch in their order.
///
/// The results of one batch have to fit one answer of the staff API together (2 MB). A read
/// that no longer did is refused in its place, and the staff API says to ask for it again on
/// its own: that is done here, once.
pub async fn taken<T: serde::de::DeserializeOwned>(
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

// ---------------------------------------------------------------------------------------------
// 2. Arguments
// ---------------------------------------------------------------------------------------------

/// A text argument: trimmed, at most `max_chars` characters, on one line. Empty text counts as
/// not given.
///
/// The length is counted the way the staff API counts it, in UTF-16 units: a character outside
/// the basic plane (an emoji, a letter of a rare script) counts as two. Counted any other way, a
/// text could pass here and be refused there, in words about a limit the caller did not break.
pub fn text_arg(
    name: &str,
    value: Option<String>,
    max_chars: usize,
) -> Result<Option<String>, ToolError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let text = value.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().any(char::is_control) {
        return Err(ToolError::invalid(format!(
            "{name} must be plain text on one line, without tabs, line breaks or other control \
             characters."
        )));
    }
    let length = utf16_len(text);
    if length > max_chars {
        let counted_twice = if length == text.chars().count() {
            ""
        } else {
            " (an emoji or a rare character counts as two)"
        };
        return Err(ToolError::invalid(format!(
            "{name} can be at most {max_chars} characters long; this one has \
             {length}{counted_twice}. Use a shorter text, for example one name or one word."
        )));
    }
    Ok(Some(text.to_owned()))
}

/// The length of a text as the staff API measures it: in UTF-16 units.
pub fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// The start of `text`, as much of it as the staff API takes for `max_units` (see [`text_arg`]):
/// whole characters only.
pub fn utf16_start(text: &str, max_units: usize) -> &str {
    let mut units = 0;
    let end = text
        .char_indices()
        .find(|(_, character)| {
            units += character.len_utf16();
            units > max_units
        })
        .map_or(text.len(), |(at, _)| at);
    text.get(..end).unwrap_or(text)
}

/// The longest an email address can be.
pub const EMAIL_MAX_CHARS: usize = 254;

/// An email address argument, written in full: trimmed, one `@` with a name in front of it and a
/// domain behind it, nothing else. Empty text counts as not given. It is not checked any further:
/// the point is to tell an address from a name or a piece of one before anything is looked up.
pub fn email_arg(name: &str, value: Option<String>) -> Result<Option<String>, ToolError> {
    let Some(email) = text_arg(name, value, EMAIL_MAX_CHARS)? else {
        return Ok(None);
    };
    let whole = !email.chars().any(char::is_whitespace)
        && email.split_once('@').is_some_and(|(person, domain)| {
            let labels_are_full = domain.split('.').all(|label| !label.is_empty());
            !person.is_empty() && !domain.contains('@') && domain.contains('.') && labels_are_full
        });
    if whole {
        Ok(Some(email))
    } else {
        Err(ToolError::invalid(format!(
            "{name} must be one whole email address, for example asha.verma@example.com."
        )))
    }
}

/// A date argument, written `YYYY-MM-DD`.
pub fn day_arg(name: &str, value: Option<String>) -> Result<Option<Day>, ToolError> {
    let Some(value) = value else {
        return Ok(None);
    };
    Day::parse(value.trim()).map(Some).ok_or_else(|| {
        ToolError::invalid(format!(
            "{name} must be a date written as YYYY-MM-DD, for example 2026-01-31."
        ))
    })
}

/// A whole-number argument within `range`.
pub fn number_arg(
    name: &str,
    value: Option<u32>,
    range: RangeInclusive<u32>,
) -> Result<Option<u32>, ToolError> {
    match value {
        Some(number) if !range.contains(&number) => Err(ToolError::invalid(format!(
            "{name} must be a whole number from {} to {}.",
            range.start(),
            range.end()
        ))),
        other => Ok(other),
    }
}

/// The largest page number the staff API takes.
pub const LAST_PAGE: u32 = 100_000;

/// `page` and `page_size` with their defaults: the page (from 1) and the size (1 to
/// `largest_size`, `default_size` when not given).
pub fn page_args(
    page: Option<u32>,
    page_size: Option<u32>,
    default_size: u32,
    largest_size: u32,
) -> Result<(u64, u64), ToolError> {
    let page = number_arg("page", page, 1..=LAST_PAGE)?.unwrap_or(1);
    let size = number_arg("page_size", page_size, 1..=largest_size)?.unwrap_or(default_size);
    Ok((u64::from(page), u64::from(size)))
}

/// A flag that can only narrow a list: `true` filters, and there is no way to ask for the
/// opposite. `false` is refused instead of being quietly ignored, because the caller would take
/// the unfiltered list for a filtered one.
pub fn only_true(name: &str, value: Option<bool>, lists: &str) -> Result<bool, ToolError> {
    match value {
        Some(false) => Err(ToolError::invalid(format!(
            "{name} can only be true ({lists}). Leave it out to list everyone; the opposite \
             cannot be asked for."
        ))),
        other => Ok(other.unwrap_or(false)),
    }
}

/// The kinds of record a tool can be pointed at, each with its own argument name and id shape.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdKind {
    /// A person, as applicant and as intern: `OL-<uuid>`.
    Application,
    /// `PRJ-<uuid>`
    Project,
    /// `TEAM-<uuid>`
    Team,
    /// A meeting series: `ATS-<uuid>`; a team's standup is `ATS-` plus the team's id.
    Series,
    /// One meeting of a series: `ATSN-<series id>-<date>`.
    Session,
    /// One applicant's copy of a public assignment: `PAS-<uuid>`.
    AssignmentCopy,
}

impl IdKind {
    /// Longest prefix first, so that `ATSN-` is not taken for `ATS-`.
    const ALL: [Self; 6] = [
        Self::Session,
        Self::Series,
        Self::Application,
        Self::Project,
        Self::Team,
        Self::AssignmentCopy,
    ];

    /// The name every tool gives an argument of this kind.
    pub const fn argument(self) -> &'static str {
        match self {
            Self::Application => "application_id",
            Self::Project => "project_id",
            Self::Team => "team_id",
            Self::Series => "series_id",
            Self::Session => "session_id",
            Self::AssignmentCopy => "assignment_copy_id",
        }
    }

    /// How ids of this kind start.
    pub const fn prefix(self) -> &'static str {
        match self {
            Self::Application => "OL-",
            Self::Project => "PRJ-",
            Self::Team => "TEAM-",
            Self::Series => "ATS-",
            Self::Session => "ATSN-",
            Self::AssignmentCopy => "PAS-",
        }
    }

    const fn noun(self) -> &'static str {
        match self {
            Self::Application => "an application id",
            Self::Project => "a project id",
            Self::Team => "a team id",
            Self::Series => "a meeting series id",
            Self::Session => "a meeting session id",
            Self::AssignmentCopy => "an assignment copy id",
        }
    }

    fn of(id: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|kind| id.starts_with(kind.prefix()))
    }
}

/// An id argument of one kind. An id of another kind is refused with a sentence that names the
/// argument it belongs in, so the caller can correct itself in one step.
pub fn id_arg(kind: IdKind, value: &str) -> Result<String, ToolError> {
    let id = value.trim();
    let (argument, prefix, noun) = (kind.argument(), kind.prefix(), kind.noun());
    let well_formed = scrub::looks_like_an_id(id) && id.len() > prefix.len();
    match IdKind::of(id) {
        Some(found) if found == kind && well_formed => Ok(id.to_owned()),
        Some(found) if found != kind => Err(ToolError::invalid(format!(
            "{argument} must be {noun}, which starts with \"{prefix}\". This looks like {}: \
             pass it as {}.",
            found.noun(),
            found.argument()
        ))),
        _ if id.starts_with("INT-") => Err(ToolError::invalid(format!(
            "{argument} must be {noun}, which starts with \"{prefix}\". This looks like an \
             intern id. People are looked up by application_id here: it starts with \"OL-\" \
             and is in every row that names a person."
        ))),
        _ => Err(ToolError::invalid(format!(
            "{argument} must be {noun}: \"{prefix}\" followed by letters, digits and dashes, as \
             shown in the rows of the list tools."
        ))),
    }
}

/// An id argument that has no prefix of its own, for example a role's id (`software-engineer`).
pub fn plain_id_arg(name: &str, value: Option<String>) -> Result<Option<String>, ToolError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let id = value.trim();
    // The portal takes "all" for no filter. It is not said back as a filter that was applied.
    if id.is_empty() || (name == "role_id" && id.eq_ignore_ascii_case("all")) {
        return Ok(None);
    }
    if scrub::looks_like_an_id(id) {
        Ok(Some(id.to_owned()))
    } else {
        Err(ToolError::invalid(format!(
            "{name} must be an id: 1 to 120 letters, digits, \"-\" or \"_\", as shown in the \
             rows of the list tools. It is not a name."
        )))
    }
}

// ---------------------------------------------------------------------------------------------
// 3. Permissions
// ---------------------------------------------------------------------------------------------

/// What a part of a tool's answer needs from the staff member's role.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Needs {
    /// Any staff member with a role.
    AnyStaff,
    /// An internship admin.
    Admin,
    /// Every one of these permissions (an admin has them all).
    All(&'static [&'static str]),
    /// At least one of these permissions.
    Any(&'static [&'static str]),
}

impl Needs {
    /// `None` when `who` has what is needed, otherwise the sentence to tell them.
    pub fn refusal(self, who: &WhoAmI) -> Option<String> {
        match self {
            Self::AnyStaff => None,
            Self::Admin => (!who.admin).then(|| "This needs the admin role.".to_owned()),
            Self::All(permissions) => {
                let missing: Vec<&str> = permissions
                    .iter()
                    .copied()
                    .filter(|permission| !who.has(permission))
                    .collect();
                match missing.as_slice() {
                    [] => None,
                    [one] => Some(format!("This needs the {one} permission.")),
                    several => Some(format!(
                        "This needs the {} permissions.",
                        several.join(" and ")
                    )),
                }
            }
            Self::Any(permissions) => (!permissions.iter().any(|permission| who.has(permission)))
                .then(|| format!("This needs the {} permission.", permissions.join(" or "))),
        }
    }
}

/// One part of a tool's answer that a role may or may not see.
#[derive(Debug, Clone, Copy)]
pub struct Section {
    /// The key this part has in the tool's answer.
    pub name: &'static str,
    /// What the role needs for it.
    pub needs: Needs,
    /// The staff API methods this part cannot do without. The staff API lists in `whoami` which
    /// methods a key may call; a method missing there (for a Test-mode key, or because the
    /// policy has a rule the table above does not know) makes the part unavailable too.
    pub reads: &'static [&'static str],
}

impl Section {
    /// `None` when `who` may see this part, otherwise why not.
    ///
    /// Call it before any read for the part, and answer a refusal with [`Answer::unavailable`]:
    /// several reads give a role without the permission empty data instead of an error, and
    /// "no offer" would then be read where "not allowed to see offers" is true.
    pub fn refusal(&self, who: &WhoAmI) -> Option<String> {
        if let Some(reason) = self.needs.refusal(who) {
            return Some(reason);
        }
        let blocked = self.reads.iter().any(|method| !who.may_call(method));
        blocked.then(|| {
            if who.test_mode {
                "This is not available with a Test-mode key.".to_owned()
            } else {
                "This staff role is not allowed to read this.".to_owned()
            }
        })
    }
}

/// A tool as the `whoami` tool reports it: its name and the parts of its answer.
#[derive(Debug, Clone, Copy)]
pub struct ToolSpec {
    pub name: &'static str,
    pub sections: &'static [Section],
}

/// How much of a tool one role can use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ToolAccess {
    pub tool: &'static str,
    /// `available`, `partly_available` or `unavailable`.
    pub availability: &'static str,
    /// Why not, when the whole tool is unavailable for one reason.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The parts that are not available, when some are and some are not (or for different
    /// reasons).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unavailable_sections: Vec<SectionRefusal>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SectionRefusal {
    pub section: &'static str,
    pub reason: String,
}

impl ToolSpec {
    /// What `who` can use of this tool.
    pub fn access(&self, who: &WhoAmI) -> ToolAccess {
        let refused: Vec<SectionRefusal> = self
            .sections
            .iter()
            .filter_map(|section| {
                section.refusal(who).map(|reason| SectionRefusal {
                    section: section.name,
                    reason,
                })
            })
            .collect();
        let all_refused = refused.len() == self.sections.len() && !refused.is_empty();
        let one_reason = refused
            .first()
            .filter(|first| refused.iter().all(|other| other.reason == first.reason))
            .map(|first| first.reason.clone());
        match (refused.is_empty(), all_refused, one_reason) {
            (true, _, _) => ToolAccess {
                tool: self.name,
                availability: "available",
                reason: None,
                unavailable_sections: Vec::new(),
            },
            (false, true, Some(reason)) => ToolAccess {
                tool: self.name,
                availability: "unavailable",
                reason: Some(reason),
                unavailable_sections: Vec::new(),
            },
            (false, all, _) => ToolAccess {
                tool: self.name,
                availability: if all {
                    "unavailable"
                } else {
                    "partly_available"
                },
                reason: None,
                unavailable_sections: refused,
            },
        }
    }
}

// ---------------------------------------------------------------------------------------------
// 4. The batch rule
// ---------------------------------------------------------------------------------------------

// `program.batches`: every batch staff can pick, with its counts in this key's scope.
keep! {
    pub struct Batches {
        /// The batch new applications are recorded in. The dashboard opens on it.
        pub current: String,
        /// Where people go when they join, when that is another batch.
        pub joining: String,
        pub batches: Vec<BatchRow>,
    }
}
keep! {
    pub struct BatchRow {
        pub name: String,
        pub current: bool,
        pub joining: bool,
        pub applicants: u64,
        pub interns: u64,
    }
}

/// A batch name is free text chosen by an admin; the staff API takes 120 characters.
pub const BATCH_NAME_MAX_CHARS: usize = 120;

/// The batches, from the cache when it has them (30 seconds), otherwise from `program.batches`.
pub async fn batches(ctx: &Ctx) -> Result<Arc<Batches>, ToolError> {
    let fetch = async {
        let reply = ctx.call::<Batches>(Call::new("program.batches")).await?;
        Ok(reply.data)
    };
    Ok(ctx.cached(Slot::Batches, fetch).await?)
}

/// What "batch" means for a tool. The two give different numbers for the same batch name, so
/// every description and every reply says which one it is.
///
/// Neither is "the batch a person applied in". The portal writes an application's batch anew
/// when the person joins (they go to the joining batch) and when an admin moves people, so a
/// batch holds the applications that are in it now. Neither is called "current" either: the
/// current batch is the one new applications go to, and every answer names that too.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum BatchBasis {
    /// The batch an application is in now (`application.list`, and the applicant counts of
    /// `program.batches`): the batch it was received in, until the person joins or is moved.
    #[serde(rename = "application batch")]
    Application,
    /// The batch on the intern's own record (`intern.list`).
    #[serde(rename = "intern's batch")]
    Intern,
    /// The batch on the intern's record once the person joined, and before that the batch of
    /// their application (`offer.list`).
    #[serde(rename = "intern's batch, or the application's before they joined")]
    InternOrApplication,
    /// A project's own batch, and for one without a batch that of its interns (`project.list`).
    #[serde(rename = "project's own batch, or its interns' batch when it has none")]
    Project,
}

/// The `scope` block of an answer: which batch and schedule it covers, and whether the key is a
/// Test-mode key.
#[derive(Debug, Clone, Serialize)]
pub struct Scope {
    /// The batch's name, or `all`. Absent for a tool that has nothing to do with batches.
    #[serde(skip_serializing_if = "Option::is_none")]
    batch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    batch_was_default: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    batch_basis: Option<BatchBasis>,
    /// `full_time`, `part_time` or `all`. Absent for a tool without that filter.
    #[serde(skip_serializing_if = "Option::is_none")]
    schedule: Option<String>,
    /// True when the key is a Test-mode key: everything in the answer is test data.
    test_mode: bool,
    /// Filled by [`Scope::nothing_found`].
    #[serde(skip_serializing_if = "Vec::is_empty")]
    other_batches: Vec<OtherBatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    batch_hint: Option<String>,
    /// What to send to the staff API: `None` is every batch.
    #[serde(skip)]
    filter: Option<String>,
    /// A mentor's key: the intern counts of the batches are of their own interns only.
    #[serde(skip)]
    mentoring: bool,
}

/// Said beside the counts of `program.batches` when the key is a mentor's.
pub const MENTOR_BATCH_COUNTS: &str = "This key is a mentor's: the applicant and intern counts \
    of the batches cover only their own interns.";

#[derive(Debug, Clone, Serialize)]
struct OtherBatch {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    applicants: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interns: Option<u64>,
    /// Marks the batch new applications go to.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    current: bool,
}

impl Scope {
    /// For a tool that has nothing to do with batches.
    pub fn without_batch(who: &WhoAmI) -> Self {
        Self {
            batch: None,
            batch_was_default: None,
            batch_basis: None,
            schedule: None,
            test_mode: who.test_mode,
            other_batches: Vec::new(),
            batch_hint: None,
            filter: None,
            mentoring: who.mentoring,
        }
    }

    /// The batch rule every list tool follows:
    ///
    /// - `asked` names a batch: that batch. `all` (in any case): every batch.
    /// - Nothing asked, and the caller is looking something up (`looking_up`: a text query, an
    ///   id, or a name to find people by, such as a mentor's, was given): every batch. A person
    ///   is not "not found" because they are in Batch 1.
    /// - Nothing asked, browsing: the current batch, as the dashboard does. It comes from
    ///   `program.batches` (cached 30 seconds), and the answer says it was the default. The
    ///   current batch is the one new applications go to; it often has no interns yet.
    ///
    /// `asked` is checked here like any text argument. A tool that wants every argument refused
    /// before its first request checks it first itself, with
    /// `text_arg("batch", .., BATCH_NAME_MAX_CHARS)`, and passes the result on.
    pub async fn for_batch(
        ctx: &Ctx,
        who: &WhoAmI,
        asked: Option<String>,
        looking_up: bool,
        basis: BatchBasis,
    ) -> Result<Self, ToolError> {
        let asked = text_arg("batch", asked, BATCH_NAME_MAX_CHARS)?;
        let (filter, was_default) = match asked {
            Some(name) if name.eq_ignore_ascii_case("all") => (None, false),
            Some(name) => (Some(name), false),
            None if looking_up => (None, false),
            None => {
                let known = batches(ctx).await?;
                let current = required(known.current.clone())?;
                if current.trim().is_empty() {
                    return Err(StaffApiError::Unreadable { status: 200 }.into());
                }
                (Some(current), true)
            }
        };
        Ok(Self {
            batch: Some(filter.clone().unwrap_or_else(|| "all".to_owned())),
            batch_was_default: Some(was_default),
            batch_basis: Some(basis),
            filter,
            ..Self::without_batch(who)
        })
    }

    /// Records the schedule filter of the call: `full_time`, `part_time`, or `None` for both.
    #[must_use]
    pub fn with_schedule(mut self, schedule: Option<&str>) -> Self {
        self.schedule = Some(schedule.unwrap_or("all").to_owned());
        self
    }

    /// The batch to send to the staff API. `None`: every batch, so send no `batch` param.
    pub fn batch(&self) -> Option<&str> {
        self.filter.as_deref()
    }

    /// Call this when a list came back with a total of zero. If a batch was in force, the answer
    /// then lists the other batches with their counts and says how to ask for them, so that
    /// "nothing in the current batch" is not read as "nothing at all".
    pub async fn nothing_found(&mut self, ctx: &Ctx) -> Result<(), ToolError> {
        let Some(used) = self.filter.clone() else {
            return Ok(());
        };
        let known = batches(ctx).await?;
        let rows = required(known.batches.as_ref())?;
        let exists = rows
            .iter()
            .any(|row| row.name.as_deref() == Some(used.as_str()));
        self.other_batches = rows
            .iter()
            .filter(|row| row.name.as_deref() != Some(used.as_str()))
            .filter_map(|row| {
                Some(OtherBatch {
                    name: Scrub::masking_phones()
                        .text_cut(row.name.as_deref()?, BATCH_NAME_MAX_CHARS),
                    applicants: row.applicants,
                    interns: row.interns,
                    current: row.current == Some(true),
                })
            })
            .take(50)
            .collect();
        let how = "To look elsewhere, pass batch with one of the names in other_batches, or \
                   batch \"all\" for every batch.";
        self.batch_hint = Some(if !exists {
            format!("There is no batch named \"{used}\". {how}")
        } else if self.batch_was_default == Some(true) {
            format!(
                "Nothing matched in {used}, the current batch, which was used because no batch \
                 was given. {how}"
            )
        } else {
            format!("Nothing matched in {used}. {how}")
        });
        if self.mentoring
            && let Some(hint) = self.batch_hint.as_mut()
        {
            hint.push(' ');
            hint.push_str(MENTOR_BATCH_COUNTS);
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------
// 5. The answer
// ---------------------------------------------------------------------------------------------

const TRIPWIRE_TEXT: &str = "This answer was stopped by a safety check before it left the \
    server, so nothing was returned. Report the tool name and the time to an admin.";
const UNWRITABLE_TEXT: &str = "The answer could not be written as JSON. Report the tool name \
    and the time to an admin.";
const NARROW_FALLBACK: &str = "Add filters or ask for a smaller page.";
const SHORTENED_TEXT: &str = "Long texts in this answer were shortened to fit one reply.";
/// Parts of an answer whose text is never shortened to make room: they say how to read the rest.
const NEVER_SHORTENED: [&str; 2] = ["narrow_by", "scope"];

/// A tool's answer under construction: its data, wrapped in the envelope every tool returns.
///
/// ```text
/// Answer::new(scope)
///     .rows("applications", rows, Page::new(page, page_size, total))
///     .section("counts", counts)
///     .narrow_by("Add status, role_id or query, or ask for a smaller page_size.")
///     .finish(&ctx)
/// ```
///
/// gives one compact JSON text block:
///
/// ```json
/// { "applications": [ ... ], "counts": { ... },
///   "page": { "page": 1, "page_size": 20, "total": 137, "has_more": true },
///   "scope": { "batch": "Batch 2", "batch_was_default": true, "batch_basis": "application batch",
///              "schedule": "all", "test_mode": false },
///   "truncated": false }
/// ```
///
/// `finish` scrubs every string, runs the tripwire and keeps the answer within the byte budget.
/// The scrub is the same for every answer and no tool can change it: links and access details
/// are removed and phone numbers are masked, whatever the tool did to its fields before. An
/// answer aims to stay under [`shape::TARGET_BYTES`] (choose page sizes and text lengths so
/// that it does) and never exceeds [`shape::HARD_CAP_BYTES`]: rows are dropped from the end
/// until it fits, and the answer then says `"truncated": true` and, in `narrow_by`, how many
/// rows fit and how to ask for less. Keys come out in alphabetical order.
///
/// An answer about one record has no list to drop rows from. With
/// [`Answer::shortening_long_texts`] its longest texts are cut instead, and it says so the same
/// way; without it, an answer that is over its budget is refused whole.
pub struct Answer {
    scope: Scope,
    parts: Map<String, Value>,
    rows: Option<Rows>,
    narrow_by: Option<String>,
    budget: usize,
    shorten_texts: bool,
    unwritable: bool,
    /// The part that gets the one phone number of the answer, and that number.
    contact_phone: Option<(&'static str, String)>,
}

struct Rows {
    name: &'static str,
    rows: Vec<Value>,
    page: Page,
}

impl Answer {
    pub fn new(scope: Scope) -> Self {
        Self {
            scope,
            parts: Map::new(),
            rows: None,
            narrow_by: None,
            budget: shape::HARD_CAP_BYTES,
            shorten_texts: false,
            unwritable: false,
            contact_phone: None,
        }
    }

    /// Adds one part of the answer under `name`: any value that serialises to JSON. Use
    /// snake_case names, and leave out what is absent (`skip_serializing_if`) rather than
    /// writing `null`, `false` or `0` for "not told".
    #[must_use]
    pub fn section(mut self, name: &'static str, part: impl Serialize) -> Self {
        match serde_json::to_value(part) {
            Ok(value) => {
                self.parts.insert(name.to_owned(), value);
            }
            Err(_) => self.unwritable = true,
        }
        self
    }

    /// Says that the role may not see the part `name`, and why:
    /// `{ "available": false, "reason": "This needs the applications.read permission." }`.
    #[must_use]
    pub fn unavailable(self, name: &'static str, reason: impl Into<String>) -> Self {
        #[derive(Serialize)]
        struct NotAvailable {
            available: bool,
            reason: String,
        }
        self.section(
            name,
            NotAvailable {
                available: false,
                reason: reason.into(),
            },
        )
    }

    /// Says that the part `name` could not be read, in the words of the failure:
    /// `{ "available": false, "reason": "SERVICE_UNAVAILABLE: The internship database ..." }`.
    ///
    /// For a tool that makes several reads: one of them failing does not fail the others, and
    /// the answer holds the parts that worked. The reason starts with the failure's code, so the
    /// caller can tell "this role may not" from "try again". Never leave a failed part out, and
    /// never write it as empty: both would be read as "there is none".
    #[must_use]
    pub fn failed(self, name: &'static str, failure: &StaffApiError) -> Self {
        self.unavailable(name, failure.tool_text())
    }

    /// Adds the answer's list under `name`, with its paging block. This is the part that is
    /// shortened when the answer is too large, so an answer has at most one.
    #[must_use]
    pub fn rows<T: Serialize>(
        mut self,
        name: &'static str,
        rows: impl IntoIterator<Item = T>,
        page: Page,
    ) -> Self {
        let mut values = Vec::new();
        for row in rows {
            match serde_json::to_value(row) {
                Ok(value) => values.push(value),
                Err(_) => self.unwritable = true,
            }
        }
        self.rows = Some(Rows {
            name,
            rows: values,
            page,
        });
        self
    }

    /// How the caller can ask for less, in this tool's own arguments. It is shown when the
    /// answer had to be shortened.
    #[must_use]
    pub fn narrow_by(mut self, how: impl Into<String>) -> Self {
        self.narrow_by = Some(how.into());
        self
    }

    /// A smaller byte budget than the hard cap, for a tool whose answers should stay short.
    #[must_use]
    pub fn with_budget(mut self, bytes: usize) -> Self {
        self.budget = bytes.min(shape::HARD_CAP_BYTES);
        self
    }

    /// For an answer about one record, which has no list of rows that could lose its last ones:
    /// when it does not fit the budget, its longest texts are cut (the longest first, each on a
    /// character boundary and marked as cut) until it does. The answer then says
    /// `"truncated": true` and, in `narrow_by`, that texts were shortened and how to ask for
    /// less. Ids, email addresses, the scope and `narrow_by` itself are never cut.
    ///
    /// A budget below the hard cap (see [`Answer::with_budget`]) is then what the answer aims
    /// for. When it cannot get under that budget even with every text short, its texts are cut
    /// only as far as [`shape::HARD_CAP_BYTES`] asks, which may be not at all, and it is refused
    /// only when it does not fit the cap either.
    ///
    /// Give every text its own sensible length first (`Scrub::text_cut`), so that this only
    /// decides in the rare answer where everything is long at once.
    #[must_use]
    pub fn shortening_long_texts(mut self) -> Self {
        self.shorten_texts = true;
        self
    }

    /// Hands over the one phone number an answer may show: the contact detail of the ONE person
    /// the caller asked about, when the caller asked for contact details and the staff API sent
    /// them (`Include::Contact`). It is written as `"phone"` into the part `part`, which must
    /// have been added with [`Answer::section`] and be an object.
    ///
    /// This is the only way a phone number gets into an answer. Every other text is masked when
    /// the answer is written, also in an answer that has contact details: a number someone
    /// typed into a bio, a note or a check-in is not that person's contact detail, and may be
    /// someone else's number. Links are still removed from the value given here.
    ///
    /// An answer with a list of rows cannot take one: a list never shows phone numbers, and such
    /// an answer fails as a whole instead of leaving the number out quietly.
    #[must_use]
    pub fn contact_phone(mut self, part: &'static str, phone: impl Into<String>) -> Self {
        self.contact_phone = Some((part, phone.into()));
        self
    }

    /// Scrubs, checks, fits and writes the answer. The time this takes is counted as shaping.
    pub fn finish(self, ctx: &Ctx) -> CallToolResult {
        let meter = ctx.meter();
        finished(meter.shaping(|| self.write(meter)))
    }

    fn write(self, meter: &Meter) -> ToolResult {
        let Self {
            scope,
            mut parts,
            rows,
            narrow_by,
            budget,
            shorten_texts,
            unwritable,
            contact_phone,
        } = self;
        let unwritable_error = || ToolError::internal(UNWRITABLE_TEXT);
        if unwritable {
            return Err(unwritable_error());
        }
        // The same for every answer, whatever its tool did before.
        let scrub = Scrub::masking_phones();
        let how = narrow_by.unwrap_or_else(|| NARROW_FALLBACK.to_owned());
        let how = scrub.text(&how);

        parts.insert(
            "scope".to_owned(),
            serde_json::to_value(&scope).map_err(|_| unwritable_error())?,
        );
        parts.insert("truncated".to_owned(), Value::Bool(false));
        let (list_name, mut list) = match rows {
            Some(Rows { name, rows, page }) => {
                parts.insert(
                    "page".to_owned(),
                    serde_json::to_value(page).map_err(|_| unwritable_error())?,
                );
                (Some(name), rows)
            }
            None => (None, Vec::new()),
        };

        // Every string of the answer goes through the scrub, whatever field it is in.
        let mut rest = Value::Object(parts);
        scrub.value(&mut rest);
        list.iter_mut().for_each(|row| scrub.value(row));

        // The one phone number an answer may show goes in behind the scrub, into an answer about
        // one record. Links are taken out of it like out of any text.
        if let Some((part, phone)) = contact_phone {
            let shown = Scrub::links_only().text_cut(phone.trim(), CONTACT_PHONE_CHARS);
            match rest.get_mut(part) {
                Some(Value::Object(fields)) if list_name.is_none() => {
                    // Nothing on record is left out, like any other field that is empty.
                    if !shown.is_empty() {
                        fields.insert("phone".to_owned(), Value::String(shown));
                    }
                }
                // A list of people, or a part that is not there: the tool is wrong, and the
                // number does not go out.
                _ => return Err(unwritable_error()),
            }
        }

        // `,"name":[` and `]` around the rows.
        let around_list = list_name.map_or(0, |name| name.len() + 6);
        let all = list.len();
        let full_size = shape::compact_len(&rest)
            .saturating_add(around_list)
            .saturating_add(list.iter().map(shape::compact_len).sum::<usize>())
            .saturating_add(all.saturating_sub(1));
        if full_size > budget {
            let too_large = || {
                ToolError(format!(
                    "RESPONSE_TOO_LARGE: This answer does not fit in one reply. {how}"
                ))
            };
            if list_name.is_none() {
                // No rows to drop. An answer about one record may have its long texts cut
                // instead; any other answer is refused.
                if !shorten_texts {
                    return Err(too_large());
                }
                if let Value::Object(rest) = &mut rest {
                    rest.insert("truncated".to_owned(), Value::Bool(true));
                    rest.insert(
                        "narrow_by".to_owned(),
                        Value::String(format!("{SHORTENED_TEXT} {how}")),
                    );
                }
                // The budget is what the answer aims for; the hard cap is what it may never
                // exceed. When the answer cannot reach its budget even with every text as short
                // as a text is made, it is not cut down that far for nothing: it starts again
                // whole, and is cut only as much as the cap asks.
                let whole = rest.clone();
                let mut fit = shorten_to_fit(&mut rest, budget);
                if fit == Fit::TooLarge {
                    rest = whole;
                    fit = shorten_to_fit(&mut rest, shape::HARD_CAP_BYTES);
                }
                match fit {
                    Fit::TooLarge => return Err(too_large()),
                    // Nothing was cut after all, so nothing is said to have been.
                    Fit::Whole => {
                        if let Value::Object(rest) = &mut rest {
                            rest.insert("truncated".to_owned(), Value::Bool(false));
                            rest.remove("narrow_by");
                        }
                    }
                    Fit::Shortened => {}
                }
            } else {
                // Written with the largest number first, so the real sentence is never longer.
                let said = |kept: usize| {
                    format!(
                        "Only the first {kept} of the {all} rows on this page fit in one answer. \
                         Ask again with page_size {kept} or less to page through all of them. \
                         {how}"
                    )
                };
                if let Value::Object(rest) = &mut rest {
                    rest.insert("truncated".to_owned(), Value::Bool(true));
                    rest.insert("narrow_by".to_owned(), Value::String(said(all)));
                    if let Some(Value::Object(page)) = rest.get_mut("page") {
                        page.insert("has_more".to_owned(), Value::Bool(true));
                    }
                }
                let other = shape::compact_len(&rest).saturating_add(around_list);
                let kept = shape::rows_that_fit(&list, other, budget);
                if kept == 0 {
                    return Err(too_large());
                }
                list.truncate(kept);
                if let Value::Object(rest) = &mut rest {
                    rest.insert("narrow_by".to_owned(), Value::String(said(kept)));
                }
            }
        }

        if let (Some(name), Value::Object(rest)) = (list_name, &mut rest) {
            rest.insert(name.to_owned(), Value::Array(list));
        }
        if let Err(tripped) = scrub::tripwire(&rest) {
            meter.note_tripwire();
            // The field's name only. Its value is the thing that must not get out.
            tracing::error!(
                field = %tripped.field,
                why = tripped.why,
                "an answer was stopped by the tripwire"
            );
            return Err(ToolError::internal(TRIPWIRE_TEXT));
        }
        let text = serde_json::to_string(&rest).map_err(|_| unwritable_error())?;
        if text.len() > shape::HARD_CAP_BYTES {
            // The sizes above are exact, so this cannot happen; the cap holds all the same.
            return Err(ToolError(format!(
                "RESPONSE_TOO_LARGE: This answer does not fit in one reply. {how}"
            )));
        }
        Ok(CallToolResult::success(vec![ContentBlock::text(text)]))
    }
}

/// No text is cut shorter than this to make an answer fit: below it a text stops saying anything.
const SHORTEST_TEXT_CHARS: usize = 80;
/// A phone number with everything people write around one. What is longer is not a number.
const CONTACT_PHONE_CHARS: usize = 60;
// The one phone number of an answer is never cut again to make the answer fit, and so never
// scrubbed again either.
const _: () = assert!(CONTACT_PHONE_CHARS < SHORTEST_TEXT_CHARS);

/// What became of an answer that had to fit a number of bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fit {
    /// It fits as it is: no text was cut.
    Whole,
    /// It fits with its longest texts cut.
    Shortened,
    /// It does not fit even with every text cut to [`SHORTEST_TEXT_CHARS`].
    TooLarge,
}

/// Cuts the longest texts of `answer` until it fits `budget` bytes of compact JSON.
///
/// The longest texts go first: the limit starts at half the longest text's length and is halved
/// until the answer fits, so short texts (names, dates, statuses) are not touched. An id and an
/// email address are left whole, since half of either is neither, and so are the parts named in
/// [`NEVER_SHORTENED`].
fn shorten_to_fit(answer: &mut Value, budget: usize) -> Fit {
    let shortened = |name: &str| !NEVER_SHORTENED.contains(&name);
    let mut limit = match answer {
        Value::Object(parts) => parts
            .iter()
            .filter(|(name, _)| shortened(name))
            .map(|(name, part)| longest_text(part, Holds::under(name)))
            .max()
            .unwrap_or(0),
        _ => 0,
    };
    let mut cut_any = false;
    loop {
        if shape::compact_len(answer) <= budget {
            return if cut_any { Fit::Shortened } else { Fit::Whole };
        }
        if limit <= SHORTEST_TEXT_CHARS {
            return Fit::TooLarge;
        }
        limit = (limit / 2).max(SHORTEST_TEXT_CHARS);
        if let Value::Object(parts) = answer {
            for (name, part) in parts.iter_mut().filter(|(name, _)| shortened(name)) {
                cut_any |= cut_texts(part, limit, Holds::under(name));
            }
        }
    }
}

/// The length, in characters, of the longest text in `value` that may be shortened. `holds` is
/// what the key above `value` says about it: an id under an id key, and an address under an
/// email key, stay whole (the same rule by which the scrub leaves them as they are).
fn longest_text(value: &Value, holds: Holds) -> usize {
    match value {
        Value::String(text) if !holds.one_unit(text) => text.chars().count(),
        Value::Array(items) => items
            .iter()
            .map(|item| longest_text(item, holds))
            .max()
            .unwrap_or(0),
        Value::Object(object) => object
            .iter()
            .map(|(key, inner)| longest_text(inner, Holds::under(key)))
            .max()
            .unwrap_or(0),
        _ => 0,
    }
}

/// Cuts every text in `value` that is longer than `limit` characters, and says whether it cut
/// any.
///
/// A text that is cut is scrubbed once more. All of them were scrubbed before, but a cut can end
/// a text right behind what then reads as the name of a meeting service: "Dr. T.Mehta" cut to
/// "Dr. T.Me… [cut]", "acme.webex.com.au" cut to "acme.webex.com… [cut]". Left like that, the
/// tripwire would stop the whole answer, every time it is asked for.
fn cut_texts(value: &mut Value, limit: usize, holds: Holds) -> bool {
    match value {
        Value::String(text) if !holds.one_unit(text) => {
            // A text only a little over the limit would come out longer with the mark on it.
            // (That also keeps the one phone number of an answer whole: it is shorter than any
            // limit there is.)
            let worth_cutting = limit.saturating_add(shape::CUT_MARKER.chars().count());
            let cut = text.chars().nth(worth_cutting).is_some();
            if cut {
                *text = Scrub::masking_phones().text_cut(text, limit);
            }
            cut
        }
        Value::Array(items) => items
            .iter_mut()
            .fold(false, |cut, item| cut_texts(item, limit, holds) || cut),
        Value::Object(object) => object.iter_mut().fold(false, |cut, (key, inner)| {
            cut_texts(inner, limit, Holds::under(key)) || cut
        }),
        _ => false,
    }
}

// ---------------------------------------------------------------------------------------------
// 6. Fields and breakdowns
// ---------------------------------------------------------------------------------------------

/// One text of a reply as an answer shows it: trimmed, scrubbed and cut to `max_chars`. A text
/// that is missing or empty is left out (`None`), never shown as an empty text.
pub fn text_field(value: Option<String>, max_chars: usize, scrub: Scrub) -> Option<String> {
    value
        .filter(|text| !text.trim().is_empty())
        .map(|text| scrub.text_cut(text.trim(), max_chars))
}

/// One id of a reply as an answer shows it. It goes through [`Scrub::id`], which leaves a real
/// id alone however many digits it has. Put it under a key that ends in `_id`.
pub fn id_field(value: Option<String>, scrub: Scrub) -> Option<String> {
    value
        .filter(|id| !id.trim().is_empty())
        .map(|id| scrub.id(id.trim()))
}

/// How long an email field is when it holds something that is not one address.
pub const EMAIL_FIELD_CHARS: usize = 160;

/// One email address of a reply as an answer shows it. It goes through [`Scrub::email`]: one
/// whole address is passed on as it is, also when its mailbox is a number, as a college's
/// addresses made of an enrolment number are, or when its domain is a meeting service. Passed
/// through [`text_field`] such an address would come out with a hole in it, and no tool could
/// show or look up that person's address. Put it under the key `email` or `to`.
pub fn email_field(value: Option<String>, scrub: Scrub) -> Option<String> {
    value
        .filter(|address| !address.trim().is_empty())
        .map(|address| scrub.email(address.trim(), EMAIL_FIELD_CHARS))
}

/// One link the person gave (a profile link, a hand-in) as an answer shows it. It goes through
/// [`Scrub::link_cut`]: a link that has to be removed still says which site it was on, so that
/// staff know where the file or the video is.
pub fn link_field(value: Option<String>, max_chars: usize, scrub: Scrub) -> Option<String> {
    value
        .filter(|link| !link.trim().is_empty())
        .map(|link| scrub.link_cut(link.trim(), max_chars))
}

/// One line of a breakdown: how many rows carry `name` (a status, a schedule, a skill).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NamedCount {
    pub name: String,
    pub count: u64,
}

/// How many lines a breakdown has at most.
pub const NAMES_COUNTED: usize = 40;

/// A breakdown as an answer shows it: a list of `{ "name", "count" }` with the largest count
/// first, and never a map from a name to a number. The names are data (a status, a skill), and
/// data is not used as a JSON key. Each name is scrubbed and cut; statuses and the like are
/// short and written by the portal.
pub fn named_counts(counts: BTreeMap<String, u64>, scrub: Scrub) -> Vec<NamedCount> {
    let mut list: Vec<NamedCount> = counts
        .into_iter()
        .filter(|(name, _)| !name.trim().is_empty())
        .map(|(name, count)| NamedCount {
            name: scrub.text_cut(name.trim(), 40),
            count,
        })
        .collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    list.truncate(NAMES_COUNTED);
    list
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )]

    use serde_json::json;

    use super::*;

    fn who(admin: bool, permissions: &[&str], methods: &[&str], test_mode: bool) -> WhoAmI {
        WhoAmI {
            read_only: true,
            name: "Meera Nair".to_owned(),
            role: "reviewer".to_owned(),
            role_name: None,
            admin,
            mentoring: false,
            permissions: permissions.iter().map(|&p| p.to_owned()).collect(),
            methods: methods.iter().map(|&m| m.to_owned()).collect(),
            key_label: None,
            key_scope: if test_mode { "test" } else { "real" }.to_owned(),
            test_mode,
            key_expires_at: None,
            today: Day::parse("2026-12-25").unwrap(),
            now: None,
        }
    }

    fn text_of(result: &CallToolResult) -> &str {
        &result.content[0].as_text().unwrap().text
    }

    fn written(answer: Answer) -> (bool, String) {
        let result = finished(answer.write(&Meter::new()));
        (result.is_error == Some(true), text_of(&result).to_owned())
    }

    #[test]
    fn a_tool_error_is_a_code_and_a_sentence() {
        let invalid = ToolError::invalid("query can be at most 60 characters long.");
        assert_eq!(
            invalid.text(),
            "INVALID_REQUEST: query can be at most 60 characters long."
        );
        let result = finished(Err(invalid.and("Try one word.")));
        assert_eq!(result.is_error, Some(true));
        assert_eq!(
            text_of(&result),
            "INVALID_REQUEST: query can be at most 60 characters long. Try one word."
        );
        let from_api: ToolError = StaffApiError::Timeout.into();
        assert!(from_api.text().starts_with("UPSTREAM_TIMEOUT: "));
        assert!(ToolError::internal("x").text().starts_with("INTERNAL: "));
        assert!(
            required(None::<u8>)
                .unwrap_err()
                .text()
                .starts_with("UPSTREAM_ERROR: ")
        );
        assert_eq!(required(Some(3)), Ok(3));
    }

    #[test]
    fn text_arguments_are_trimmed_and_bounded() {
        assert_eq!(text_arg("query", None, 60), Ok(None));
        assert_eq!(text_arg("query", Some("   ".to_owned()), 60), Ok(None));
        assert_eq!(
            text_arg("query", Some("  asha verma ".to_owned()), 60),
            Ok(Some("asha verma".to_owned()))
        );
        // The limit counts characters, not bytes.
        assert_eq!(
            text_arg("query", Some("न".repeat(60)), 60),
            Ok(Some("न".repeat(60)))
        );
        // As the staff API counts them: a character outside the basic plane counts as two.
        assert_eq!(
            text_arg("query", Some("𝒜".repeat(30)), 60),
            Ok(Some("𝒜".repeat(30)))
        );
        assert_eq!(
            text_arg("query", Some("𝒜".repeat(31)), 60)
                .unwrap_err()
                .text(),
            "INVALID_REQUEST: query can be at most 60 characters long; this one has 62 (an emoji \
             or a rare character counts as two). Use a shorter text, for example one name or \
             one word."
        );
        assert_eq!(utf16_len("a𝒜न"), 4);
        assert_eq!(utf16_len(""), 0);
        // The start of a text, in whole characters.
        assert_eq!(utf16_start("abc", 60), "abc");
        assert_eq!(utf16_start("abcdef", 3), "abc");
        assert_eq!(utf16_start("a𝒜b", 2), "a");
        assert_eq!(utf16_start("a𝒜b", 3), "a𝒜");
        assert_eq!(utf16_start("𝒜", 1), "");
        assert_eq!(utf16_start("नमस्ते", 2), "नम");
        assert_eq!(utf16_start("", 0), "");
        let too_long = text_arg("query", Some("x".repeat(61)), 60).unwrap_err();
        assert_eq!(
            too_long.text(),
            "INVALID_REQUEST: query can be at most 60 characters long; this one has 61. Use a \
             shorter text, for example one name or one word."
        );
        for bad in ["a\tb", "a\nb", "a\u{0}b", "a\u{7f}b"] {
            let refused = text_arg("skill", Some(bad.to_owned()), 80).unwrap_err();
            assert!(
                refused.text().contains("skill must be plain text"),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn an_email_argument_is_one_whole_address() {
        assert_eq!(email_arg("email", None), Ok(None));
        assert_eq!(email_arg("email", Some("  ".to_owned())), Ok(None));
        for whole in [
            "asha.verma@example.com",
            "  Asha.Verma+intern@mail.example.org ",
            "a@b.example",
            "o'brien_42@sub-domain.example.org",
        ] {
            assert_eq!(
                email_arg("email", Some(whole.to_owned())),
                Ok(Some(whole.trim().to_owned())),
                "{whole:?}"
            );
        }
        for not_one in [
            "Asha Verma",
            "asha",
            "@example.com",
            "asha@",
            "asha@example",
            "asha@@example.com",
            "asha@example..com",
            "asha@.example.com",
            "asha@example.com.",
            "asha verma@example.com",
            "asha@example.com, ravi@example.com",
            "asha@example.com ravi@example.com",
        ] {
            assert_eq!(
                email_arg("email", Some(not_one.to_owned()))
                    .unwrap_err()
                    .text(),
                "INVALID_REQUEST: email must be one whole email address, for example \
                 asha.verma@example.com.",
                "{not_one:?}"
            );
        }
        // Like any text argument it is on one line and has an end.
        assert!(
            email_arg("email", Some("asha@example.com\nx".to_owned()))
                .unwrap_err()
                .text()
                .contains("must be plain text on one line")
        );
        let long = format!("{}@example.com", "a".repeat(EMAIL_MAX_CHARS));
        assert!(
            email_arg("email", Some(long))
                .unwrap_err()
                .text()
                .contains("can be at most 254 characters long")
        );
    }

    #[test]
    fn dates_numbers_pages_and_one_way_flags_are_checked() {
        assert_eq!(day_arg("applied_from", None), Ok(None));
        assert_eq!(
            day_arg("applied_from", Some(" 2026-12-25 ".to_owned()))
                .unwrap()
                .unwrap()
                .to_string(),
            "2026-12-25"
        );
        for bad in ["2026-02-30", "25-12-2026", "today", ""] {
            assert_eq!(
                day_arg("applied_from", Some(bad.to_owned()))
                    .unwrap_err()
                    .text(),
                "INVALID_REQUEST: applied_from must be a date written as YYYY-MM-DD, for example 2026-01-31.",
                "{bad:?}"
            );
        }

        assert_eq!(number_arg("ai_score_min", None, 0..=10), Ok(None));
        assert_eq!(number_arg("ai_score_min", Some(0), 0..=10), Ok(Some(0)));
        assert_eq!(number_arg("ai_score_min", Some(10), 0..=10), Ok(Some(10)));
        assert_eq!(
            number_arg("ai_score_min", Some(11), 0..=10)
                .unwrap_err()
                .text(),
            "INVALID_REQUEST: ai_score_min must be a whole number from 0 to 10."
        );

        assert_eq!(page_args(None, None, 20, 50), Ok((1, 20)));
        assert_eq!(page_args(Some(3), Some(50), 20, 50), Ok((3, 50)));
        assert_eq!(
            page_args(Some(LAST_PAGE), Some(1), 20, 50),
            Ok((100_000, 1))
        );
        for (page, size) in [(Some(0), None), (Some(LAST_PAGE + 1), None)] {
            assert!(
                page_args(page, size, 20, 50)
                    .unwrap_err()
                    .text()
                    .contains("page must be")
            );
        }
        for size in [0, 51, 100] {
            assert_eq!(
                page_args(None, Some(size), 20, 50).unwrap_err().text(),
                "INVALID_REQUEST: page_size must be a whole number from 1 to 50."
            );
        }

        assert_eq!(only_true("bookmarked", None, "x"), Ok(false));
        assert_eq!(only_true("bookmarked", Some(true), "x"), Ok(true));
        assert_eq!(
            only_true("bookmarked", Some(false), "only bookmarked applications")
                .unwrap_err()
                .text(),
            "INVALID_REQUEST: bookmarked can only be true (only bookmarked applications). Leave \
             it out to list everyone; the opposite cannot be asked for."
        );
    }

    #[test]
    fn an_id_is_checked_by_its_kind_and_a_wrong_kind_names_the_right_argument() {
        let uuid = "0b1e2f3a-4567-4901-a345-678901234567";
        for (kind, prefix) in [
            (IdKind::Application, "OL-"),
            (IdKind::Project, "PRJ-"),
            (IdKind::Team, "TEAM-"),
            (IdKind::Series, "ATS-"),
            (IdKind::Session, "ATSN-"),
            (IdKind::AssignmentCopy, "PAS-"),
        ] {
            assert_eq!(kind.prefix(), prefix);
            let id = format!("{prefix}{uuid}");
            assert_eq!(id_arg(kind, &format!("  {id} ")), Ok(id.clone()));
            // Every other kind refuses it and says where it belongs.
            for other in IdKind::ALL.into_iter().filter(|other| *other != kind) {
                let refused = id_arg(other, &id).unwrap_err();
                assert!(
                    refused
                        .text()
                        .ends_with(&format!("pass it as {}.", kind.argument())),
                    "{other:?} given {id}: {}",
                    refused.text()
                );
            }
        }
        // A team's standup series and a session of it are told apart from the team itself.
        let standup = format!("ATS-TEAM-{uuid}");
        assert_eq!(id_arg(IdKind::Series, &standup), Ok(standup.clone()));
        assert!(
            id_arg(IdKind::Team, &standup)
                .unwrap_err()
                .text()
                .ends_with("pass it as series_id.")
        );
        let session = format!("ATSN-ATS-{uuid}-2026-12-25");
        assert_eq!(id_arg(IdKind::Session, &session), Ok(session.clone()));
        assert!(
            id_arg(IdKind::Series, &session)
                .unwrap_err()
                .text()
                .ends_with("pass it as session_id.")
        );

        assert_eq!(
            id_arg(IdKind::Application, &format!("INT-{uuid}"))
                .unwrap_err()
                .text(),
            "INVALID_REQUEST: application_id must be an application id, which starts with \
             \"OL-\". This looks like an intern id. People are looked up by application_id here: \
             it starts with \"OL-\" and is in every row that names a person."
        );
        for bad in [
            "",
            "OL-",
            "asha.verma@example.com",
            "Asha Verma",
            "ol-123",
            "OL-12 34",
            "OL-1/2",
            &format!("OL-{}", "a".repeat(120)),
        ] {
            let refused = id_arg(IdKind::Application, bad).unwrap_err();
            assert!(
                refused
                    .text()
                    .starts_with("INVALID_REQUEST: application_id must be an application id"),
                "{bad:?}: {}",
                refused.text()
            );
        }
        // An id of another shape than a UUID is still an id.
        assert_eq!(
            id_arg(IdKind::Application, "OL-SAMPLE-123"),
            Ok("OL-SAMPLE-123".to_owned())
        );

        assert_eq!(plain_id_arg("role_id", None), Ok(None));
        assert_eq!(plain_id_arg("role_id", Some(" ".to_owned())), Ok(None));
        assert_eq!(
            plain_id_arg("role_id", Some(" software-engineer ".to_owned())),
            Ok(Some("software-engineer".to_owned()))
        );
        assert!(
            plain_id_arg("role_id", Some("Software Engineer".to_owned()))
                .unwrap_err()
                .text()
                .starts_with("INVALID_REQUEST: role_id must be an id")
        );
    }

    #[test]
    fn needs_are_decided_from_whoami() {
        let reviewer = who(false, &["applications.read"], &[], false);
        let admin = who(true, &[], &[], false);
        let nobody = who(false, &[], &[], false);

        assert_eq!(Needs::AnyStaff.refusal(&nobody), None);
        assert_eq!(Needs::Admin.refusal(&admin), None);
        assert_eq!(
            Needs::Admin.refusal(&reviewer).as_deref(),
            Some("This needs the admin role.")
        );

        let read = Needs::All(&["applications.read"]);
        assert_eq!(read.refusal(&reviewer), None);
        assert_eq!(read.refusal(&admin), None, "an admin has every permission");
        assert_eq!(
            read.refusal(&nobody).as_deref(),
            Some("This needs the applications.read permission.")
        );

        let both = Needs::All(&["applications.read", "resumes.read"]);
        assert_eq!(
            both.refusal(&reviewer).as_deref(),
            Some("This needs the resumes.read permission."),
            "only what is missing is named"
        );
        assert_eq!(
            both.refusal(&nobody).as_deref(),
            Some("This needs the applications.read and resumes.read permissions.")
        );

        let either = Needs::Any(&["teams.read", "projects.read"]);
        assert_eq!(
            either.refusal(&who(false, &["projects.read"], &[], false)),
            None
        );
        assert_eq!(either.refusal(&admin), None);
        assert_eq!(
            either.refusal(&reviewer).as_deref(),
            Some("This needs the teams.read or projects.read permission.")
        );
    }

    const LIST: Section = Section {
        name: "applications",
        needs: Needs::All(&["applications.read"]),
        reads: &["application.list"],
    };
    const OFFER: Section = Section {
        name: "offer",
        needs: Needs::Admin,
        reads: &["application.workflow"],
    };
    const LOG: Section = Section {
        name: "log",
        needs: Needs::Admin,
        reads: &["email.log"],
    };

    #[test]
    fn a_section_also_needs_its_reads_to_be_on_the_keys_list() {
        let allowed = who(false, &["applications.read"], &["application.list"], false);
        assert_eq!(LIST.refusal(&allowed), None);

        // The permission is there, but the staff API does not list the method for this key.
        let not_listed = who(false, &["applications.read"], &[], false);
        assert_eq!(
            LIST.refusal(&not_listed).as_deref(),
            Some("This staff role is not allowed to read this.")
        );
        let test_key = who(
            true,
            &[],
            &["application.list", "application.workflow"],
            true,
        );
        assert_eq!(
            LOG.refusal(&test_key).as_deref(),
            Some("This is not available with a Test-mode key.")
        );
        assert_eq!(OFFER.refusal(&test_key), None);

        // The permission comes first: its sentence is the one a person can act on.
        let nobody = who(false, &[], &[], true);
        assert_eq!(
            LIST.refusal(&nobody).as_deref(),
            Some("This needs the applications.read permission.")
        );
    }

    #[test]
    fn a_tool_is_available_partly_available_or_unavailable() {
        let tool = ToolSpec {
            name: "get_applicant",
            sections: &[LIST, OFFER, LOG],
        };
        let every_method = &["application.list", "application.workflow", "email.log"];

        let admin = who(true, &[], every_method, false);
        assert_eq!(
            serde_json::to_value(tool.access(&admin)).unwrap(),
            json!({ "tool": "get_applicant", "availability": "available" })
        );

        let reviewer = who(false, &["applications.read"], &["application.list"], false);
        assert_eq!(
            serde_json::to_value(tool.access(&reviewer)).unwrap(),
            json!({
                "tool": "get_applicant",
                "availability": "partly_available",
                "unavailable_sections": [
                    { "section": "offer", "reason": "This needs the admin role." },
                    { "section": "log", "reason": "This needs the admin role." }
                ]
            })
        );

        // Nothing is available and there is one reason: it is said once.
        let admin_only = ToolSpec {
            name: "list_offers",
            sections: &[OFFER, LOG],
        };
        assert_eq!(
            serde_json::to_value(admin_only.access(&reviewer)).unwrap(),
            json!({ "tool": "list_offers", "availability": "unavailable", "reason": "This needs the admin role." })
        );

        // Nothing is available, for different reasons: each part says its own.
        let nobody = who(false, &[], &[], false);
        assert_eq!(
            serde_json::to_value(tool.access(&nobody)).unwrap(),
            json!({
                "tool": "get_applicant",
                "availability": "unavailable",
                "unavailable_sections": [
                    { "section": "applications", "reason": "This needs the applications.read permission." },
                    { "section": "offer", "reason": "This needs the admin role." },
                    { "section": "log", "reason": "This needs the admin role." }
                ]
            })
        );

        let test_admin = who(
            true,
            &[],
            &["application.list", "application.workflow"],
            true,
        );
        assert_eq!(tool.access(&test_admin).availability, "partly_available");
    }

    #[test]
    fn a_scope_without_a_batch_only_says_whether_it_is_test_data() {
        let scope = Scope::without_batch(&who(true, &[], &[], true));
        assert_eq!(
            serde_json::to_value(&scope).unwrap(),
            json!({ "test_mode": true })
        );
        assert_eq!(scope.batch(), None);
        assert_eq!(
            serde_json::to_value(
                Scope::without_batch(&who(true, &[], &[], false)).with_schedule(Some("part_time"))
            )
            .unwrap(),
            json!({ "test_mode": false, "schedule": "part_time" })
        );
        assert_eq!(
            serde_json::to_value(BatchBasis::Application).unwrap(),
            json!("application batch")
        );
        assert_eq!(
            serde_json::to_value(BatchBasis::Intern).unwrap(),
            json!("intern's batch")
        );
    }

    fn plain_scope() -> Scope {
        Scope::without_batch(&who(true, &[], &[], false))
    }

    #[test]
    fn an_answer_is_one_compact_json_block_with_the_envelope_around_the_data() {
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("staff", json!({ "name": "Meera Nair" }))
                .rows(
                    "applications",
                    [json!({ "name": "Asha" }), json!({ "name": "Ravi" })],
                    Page::new(1, 2, 5),
                )
                .unavailable("offer", "This needs the admin role."),
        );
        assert!(!is_error);
        assert_eq!(
            text,
            r#"{"applications":[{"name":"Asha"},{"name":"Ravi"}],"offer":{"available":false,"reason":"This needs the admin role."},"page":{"has_more":true,"page":1,"page_size":2,"total":5},"scope":{"test_mode":false},"staff":{"name":"Meera Nair"},"truncated":false}"#
        );
    }

    #[test]
    fn every_string_of_an_answer_is_scrubbed_on_the_way_out() {
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("note", "join https://zoom.us/j/98765432101?pwd=abc or call 9876543210")
                .rows("rows", [json!({ "bio": "invite https://join.slack.com/t/x/shared_invite/zt-1", "application_id": "OL-1234567890" })], Page::new(1, 20, 1)),
        );
        assert!(!is_error, "{text}");
        let answer: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            answer["note"],
            "join [link removed] or call [phone removed]"
        );
        assert_eq!(answer["rows"][0]["bio"], "invite [link removed]");
        assert_eq!(answer["rows"][0]["application_id"], "OL-1234567890");
        assert!(!text.contains("zoom") && !text.contains("slack") && !text.contains("98765"));
    }

    #[test]
    fn the_one_phone_number_of_an_answer_is_handed_over_and_every_other_number_stays_masked() {
        let answer = || {
            Answer::new(plain_scope())
                .section(
                    "contact",
                    json!({ "location": "Pune, ring 91234 56781", "phone": "9000000001" }),
                )
                .section(
                    "notes",
                    json!([{ "text": "her brother's number is +91 98765 43210" }]),
                )
                .section(
                    "bio",
                    "Reach me on 9876543210 or https://zoom.us/j/98765432101",
                )
        };
        // Whatever a tool puts into a field called phone, the answer masks it like any text.
        let (is_error, text) = written(answer());
        assert!(!is_error, "{text}");
        let masked: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(masked["contact"]["phone"], "[phone removed]");
        assert!(!text.contains("98765") && !text.contains("90000") && !text.contains("91234"));

        // The number that is handed over is the one number shown, where it was asked to be.
        let (is_error, text) = written(answer().contact_phone("contact", "  +91 91234 56780 "));
        assert!(!is_error, "{text}");
        let shown: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            shown["contact"],
            json!({ "location": "Pune, ring [phone removed]", "phone": "+91 91234 56780" })
        );
        assert_eq!(
            shown["notes"][0]["text"],
            "her brother's number is [phone removed]"
        );
        assert_eq!(
            shown["bio"],
            "Reach me on [phone removed] or [link removed]"
        );
        assert_eq!(text.matches("91234").count(), 1, "{text}");

        // A link or a meeting's number in its place is still taken out, and it is not long.
        let (_, text) = written(
            answer().contact_phone("contact", "https://zoom.us/j/1 or meeting id 987 6543 2101"),
        );
        let odd: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            odd["contact"]["phone"],
            "[link removed] or meeting id [access detail removed]"
        );
        let (_, text) = written(answer().contact_phone("contact", "9".repeat(500)));
        let long: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            long["contact"]["phone"].as_str().unwrap().chars().count(),
            CONTACT_PHONE_CHARS + shape::CUT_MARKER.chars().count()
        );
        // An empty number is no number: the field is left out. (The tool's own "phone" is gone
        // too, masked like any text: only what is handed over is shown.)
        let (_, text) = written(
            Answer::new(plain_scope())
                .section("contact", json!({ "location": "Pune" }))
                .contact_phone("contact", "   "),
        );
        let none: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(none["contact"], json!({ "location": "Pune" }));
    }

    #[test]
    fn a_phone_number_never_goes_into_a_list_or_into_a_part_that_is_not_there() {
        let unwritable = "INTERNAL: The answer could not be written as JSON.";
        // A list of people never shows phone numbers.
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("contact", json!({ "location": "Pune" }))
                .rows("rows", [json!({ "name": "Asha" })], Page::new(1, 20, 1))
                .contact_phone("contact", "+91 91234 56780"),
        );
        assert!(is_error && text.starts_with(unwritable), "{text}");
        assert!(!text.contains("91234"), "{text}");
        // The part has to be there, and has to be an object.
        for answer in [
            Answer::new(plain_scope()).contact_phone("contact", "+91 91234 56780"),
            Answer::new(plain_scope())
                .section("contact", "text")
                .contact_phone("contact", "+91 91234 56780"),
            Answer::new(plain_scope())
                .section("contact", json!([{}]))
                .contact_phone("contact", "+91 91234 56780"),
        ] {
            let (is_error, text) = written(answer);
            assert!(is_error && text.starts_with(unwritable), "{text}");
            assert!(!text.contains("91234"), "{text}");
        }
    }

    #[test]
    fn the_tripwire_fails_the_whole_answer_and_says_nothing_about_what_it_found() {
        let meter = Meter::new();
        let result = finished(
            Answer::new(plain_scope())
                .rows(
                    "rows",
                    [json!({ "name": "Asha", "ip_address": "203.0.113.7" })],
                    Page::new(1, 20, 1),
                )
                .write(&meter),
        );
        assert_eq!(result.is_error, Some(true));
        let text = text_of(&result);
        assert!(
            text.starts_with("INTERNAL: This answer was stopped by a safety check"),
            "{text}"
        );
        assert!(
            !text.contains("203.0.113.7") && !text.contains("Asha") && !text.contains("ip_address"),
            "{text}"
        );
        assert!(meter.tripped());

        let clean = Meter::new();
        let fine = finished(
            Answer::new(plain_scope())
                .section("name", "Asha")
                .write(&clean),
        );
        assert_eq!(fine.is_error, Some(false));
        assert!(!clean.tripped());
    }

    fn long_rows(count: usize, chars: usize) -> Vec<Value> {
        (0..count)
            .map(|number| json!({ "number": number, "text": "é".repeat(chars) }))
            .collect()
    }

    #[test]
    fn an_answer_within_the_budget_is_left_whole() {
        let (is_error, text) = written(Answer::new(plain_scope()).rows(
            "rows",
            long_rows(50, 300),
            Page::new(1, 50, 50),
        ));
        assert!(!is_error);
        assert!(
            text.len() > shape::TARGET_BYTES && text.len() <= shape::HARD_CAP_BYTES,
            "{}",
            text.len()
        );
        let answer: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(answer["truncated"], false);
        assert!(answer.get("narrow_by").is_none());
        assert_eq!(answer["rows"].as_array().unwrap().len(), 50);
        assert_eq!(answer["page"]["has_more"], false);
    }

    #[test]
    fn an_answer_over_the_budget_loses_rows_from_the_end_and_says_so() {
        // 50 rows of about 2.4 KB each: far over the cap.
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .rows("rows", long_rows(50, 1_200), Page::new(1, 50, 50))
                .narrow_by("Add status or role_id."),
        );
        assert!(!is_error, "{text}");
        assert!(text.len() <= shape::HARD_CAP_BYTES, "{}", text.len());
        let answer: Value = serde_json::from_str(&text).expect("still valid JSON");
        let kept = answer["rows"].as_array().unwrap().len();
        assert!((1..50).contains(&kept), "{kept}");
        // The first rows, in order.
        assert_eq!(answer["rows"][0]["number"], 0);
        assert_eq!(answer["rows"][kept - 1]["number"], kept - 1);
        assert_eq!(answer["truncated"], true);
        assert_eq!(
            answer["narrow_by"],
            format!(
                "Only the first {kept} of the 50 rows on this page fit in one answer. Ask again \
                 with page_size {kept} or less to page through all of them. Add status or role_id."
            )
        );
        // There is more to fetch, although this was the last page by the numbers.
        assert_eq!(
            answer["page"],
            json!({ "page": 1, "page_size": 50, "total": 50, "has_more": true })
        );
        // As many rows as fit: one more of the same size would not have.
        let one_more = text.len() + shape::compact_len(&answer["rows"][kept - 1]) + 1;
        assert!(one_more > shape::HARD_CAP_BYTES);
    }

    #[test]
    fn a_tool_can_ask_for_a_smaller_budget_but_never_a_larger_one() {
        let (_, text) = written(
            Answer::new(plain_scope())
                .rows("rows", long_rows(50, 300), Page::new(1, 50, 50))
                .with_budget(shape::TARGET_BYTES),
        );
        assert!(text.len() <= shape::TARGET_BYTES, "{}", text.len());
        assert_eq!(
            serde_json::from_str::<Value>(&text).unwrap()["truncated"],
            true
        );

        let (_, text) = written(
            Answer::new(plain_scope())
                .rows("rows", long_rows(50, 1_200), Page::new(1, 50, 50))
                .with_budget(usize::MAX),
        );
        assert!(text.len() <= shape::HARD_CAP_BYTES, "{}", text.len());
    }

    #[test]
    fn an_answer_that_cannot_be_shortened_is_refused_whole() {
        // No list to shorten.
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("body", "x ".repeat(shape::HARD_CAP_BYTES))
                .section("more", vec!["y".repeat(5_000); 12])
                .narrow_by("Ask for one section at a time."),
        );
        assert!(is_error);
        assert_eq!(
            text,
            "RESPONSE_TOO_LARGE: This answer does not fit in one reply. Ask for one section at a time."
        );
        // A list, but the rest alone is already too large.
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("more", vec!["y".repeat(5_000); 12])
                .rows("rows", long_rows(3, 10), Page::new(1, 20, 3)),
        );
        assert!(is_error);
        assert!(text.starts_with("RESPONSE_TOO_LARGE: "), "{text}");
    }

    #[test]
    fn a_part_that_failed_says_so_in_the_words_of_the_failure() {
        let refused = StaffApiError::Refused {
            status: 503,
            code: "SERVICE_UNAVAILABLE".to_owned(),
            message: "The internship database is temporarily unavailable. Please retry.".to_owned(),
        };
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("profile", json!({ "name": "Asha Verma" }))
                .failed("reviews", &refused)
                .failed("emails", &StaffApiError::Timeout),
        );
        // The answer as a whole stands: the parts that worked are in it.
        assert!(!is_error, "{text}");
        let answer: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(answer["profile"]["name"], "Asha Verma");
        assert_eq!(
            answer["reviews"],
            json!({
                "available": false,
                "reason": "SERVICE_UNAVAILABLE: The internship database is temporarily unavailable. Please retry."
            })
        );
        assert_eq!(answer["emails"]["available"], false);
        assert!(
            answer["emails"]["reason"]
                .as_str()
                .unwrap()
                .starts_with("UPSTREAM_TIMEOUT: ")
        );
    }

    #[test]
    fn an_answer_about_one_record_has_its_longest_texts_cut_to_fit() {
        let id = "OL-0b1e2f3a-4567-4901-a345-678901234567";
        let long_id = "A".repeat(120);
        let answer = || {
            Answer::new(plain_scope())
                .section(
                    "applicant",
                    json!({ "application_id": id, "name": "Asha Verma", "other_ids": [long_id] }),
                )
                .section("bio", "b".repeat(30_000))
                .section(
                    "notes",
                    (0..10)
                        .map(|number| json!({ "author": "Kabir Sethi", "text": format!("{number} {}", "n".repeat(2_000)) }))
                        .collect::<Vec<_>>(),
                )
                .section("timeline", vec![json!({ "title": "Applied", "detail": "d".repeat(150) }); 15])
                .narrow_by("Ask for fewer sections at a time.")
                .with_budget(shape::TARGET_BYTES)
        };

        // Without the switch, an answer with no list of rows is refused whole, as before.
        let (is_error, text) = written(answer());
        assert!(is_error);
        assert_eq!(
            text,
            "RESPONSE_TOO_LARGE: This answer does not fit in one reply. Ask for fewer sections at a time."
        );

        let (is_error, text) = written(answer().shortening_long_texts());
        assert!(!is_error, "{text}");
        assert!(text.len() <= shape::TARGET_BYTES, "{}", text.len());
        let shortened: Value = serde_json::from_str(&text).expect("still valid JSON");
        assert_eq!(shortened["truncated"], true);
        assert_eq!(
            shortened["narrow_by"],
            "Long texts in this answer were shortened to fit one reply. Ask for fewer sections at a time."
        );
        // The longest texts were cut, each marked, and no more than was needed. The scrub had
        // already bounded the bio at its 6,000 characters and the mark; the limit that made the
        // answer fit is that length halved twice.
        let bio = shortened["bio"].as_str().unwrap();
        assert!(bio.ends_with(shape::CUT_MARKER), "{bio}");
        let kept = bio.chars().count() - shape::CUT_MARKER.chars().count();
        let marked = scrub::LONGEST_TEXT_CHARS + shape::CUT_MARKER.chars().count();
        assert_eq!(kept, marked / 2 / 2);
        for note in shortened["notes"].as_array().unwrap() {
            let text = note["text"].as_str().unwrap();
            assert!(text.ends_with(shape::CUT_MARKER));
            assert_eq!(
                text.chars().count(),
                kept + shape::CUT_MARKER.chars().count()
            );
            // Every note is still there, and still starts with what it started with.
            assert!(text.starts_with(|first: char| first.is_ascii_digit()));
            assert_eq!(note["author"], "Kabir Sethi");
        }
        // Short texts are untouched, and an id is never cut, however long it is.
        assert_eq!(shortened["timeline"][14]["detail"], "d".repeat(150));
        assert_eq!(shortened["applicant"]["application_id"], id);
        assert_eq!(shortened["applicant"]["other_ids"][0], long_id);
        assert_eq!(shortened["scope"], json!({ "test_mode": false }));

        // An answer that fits is left exactly as it was.
        let (_, text) = written(
            Answer::new(plain_scope())
                .section("bio", "b".repeat(5_000))
                .with_budget(shape::TARGET_BYTES)
                .shortening_long_texts(),
        );
        let whole: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(whole["truncated"], false);
        assert!(whole.get("narrow_by").is_none());
        assert_eq!(whole["bio"].as_str().unwrap().len(), 5_000);
    }

    #[test]
    fn an_answer_that_is_too_large_even_with_short_texts_is_still_refused() {
        // A thousand short texts: nothing in it is long enough to cut, and it is over the cap.
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("rows", vec!["x".repeat(60); 1_000])
                .with_budget(shape::TARGET_BYTES)
                .shortening_long_texts(),
        );
        assert!(is_error);
        assert!(text.starts_with("RESPONSE_TOO_LARGE: "), "{text}");

        // Six hundred of them are over the budget the tool asked for, and within the cap. The
        // budget is what an answer aims for, so this one is sent. Nothing in it could be cut,
        // so it is whole, and does not say otherwise.
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("rows", vec!["x".repeat(60); 600])
                .narrow_by("Ask for fewer sections.")
                .with_budget(shape::TARGET_BYTES)
                .shortening_long_texts(),
        );
        assert!(!is_error, "{text}");
        assert!(
            text.len() > shape::TARGET_BYTES && text.len() <= shape::HARD_CAP_BYTES,
            "{}",
            text.len()
        );
        let answer: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(answer["truncated"], false);
        assert!(answer.get("narrow_by").is_none(), "{}", answer["narrow_by"]);
        assert_eq!(answer["rows"].as_array().unwrap().len(), 600);
        assert_eq!(answer["rows"][599], "x".repeat(60));
        // Without the switch, the budget is a limit as before.
        let (is_error, _) = written(
            Answer::new(plain_scope())
                .section("rows", vec!["x".repeat(60); 600])
                .with_budget(shape::TARGET_BYTES),
        );
        assert!(is_error);

        // Texts are never cut below a length that still says something, in any script.
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("rows", vec!["न".repeat(400); 60])
                .with_budget(shape::TARGET_BYTES)
                .shortening_long_texts(),
        );
        assert!(!is_error, "{text}");
        assert!(text.len() <= shape::TARGET_BYTES);
        let answer: Value = serde_json::from_str(&text).unwrap();
        let first = answer["rows"][0].as_str().unwrap();
        assert_eq!(
            first.chars().count(),
            100 + shape::CUT_MARKER.chars().count(),
            "400, then 200, then 100 characters"
        );
    }

    #[test]
    fn an_answer_that_cannot_reach_its_target_is_cut_only_as_far_as_the_cap_asks() {
        // 290 notes of 300 characters: 88 KB. Cut to the shortest a text is ever made (80
        // characters) they are still over the 24 KB the answer aims for, so cutting them that
        // far would lose most of every note and gain nothing. Against the cap, half of each
        // note is enough.
        let notes =
            |count: usize, chars: usize| vec![format!("note {}", "n".repeat(chars - 5)); count];
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("notes", notes(290, 300))
                .narrow_by("Ask for fewer sections.")
                .with_budget(shape::TARGET_BYTES)
                .shortening_long_texts(),
        );
        assert!(!is_error, "{text}");
        assert!(
            text.len() > shape::TARGET_BYTES && text.len() <= shape::HARD_CAP_BYTES,
            "{}",
            text.len()
        );
        let answer: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(answer["truncated"], true);
        assert_eq!(
            answer["narrow_by"],
            "Long texts in this answer were shortened to fit one reply. Ask for fewer sections."
        );
        let listed = answer["notes"].as_array().unwrap();
        assert_eq!(listed.len(), 290);
        for note in listed {
            let note = note.as_str().unwrap();
            assert!(note.starts_with("note nnn") && note.ends_with(shape::CUT_MARKER));
            assert_eq!(
                note.chars().count(),
                150 + shape::CUT_MARKER.chars().count(),
                "half of each, not the 80 characters that would not have been enough either"
            );
        }

        // 300 notes of 150 characters are over the target too, also when cut as short as a text
        // is made, and fit the cap as they are: nothing is cut, and nothing is said to be.
        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("notes", notes(300, 150))
                .narrow_by("Ask for fewer sections.")
                .with_budget(shape::TARGET_BYTES)
                .shortening_long_texts(),
        );
        assert!(!is_error, "{text}");
        assert!(
            text.len() > shape::TARGET_BYTES && text.len() <= shape::HARD_CAP_BYTES,
            "{}",
            text.len()
        );
        let answer: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(answer["truncated"], false);
        assert!(answer.get("narrow_by").is_none());
        assert_eq!(answer["notes"][299].as_str().unwrap().chars().count(), 150);

        // An answer whose target can be reached is cut down to it, as before.
        let (_, text) = written(
            Answer::new(plain_scope())
                .section("notes", notes(120, 300))
                .with_budget(shape::TARGET_BYTES)
                .shortening_long_texts(),
        );
        assert!(text.len() <= shape::TARGET_BYTES, "{}", text.len());
        let answer: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(answer["truncated"], true);
    }

    #[test]
    fn a_text_that_is_cut_is_looked_at_again_for_links() {
        // "Dr. T.Mehta" and "acme.webex.com.au" are not links, and both pass the scrub. Cut right
        // behind "T.Me" or "webex.com", each reads as the name of a meeting service with nothing
        // behind it. Before the second look, the tripwire stopped such an answer every time it
        // was asked for.
        //
        // Where a text is cut depends on how much has to go, so there is one text for every
        // length the cutting goes through: half of the longest text, then half of that, and so
        // on down to the shortest a text is made.
        let longest = scrub::LONGEST_TEXT_CHARS + shape::CUT_MARKER.chars().count();
        let limits: Vec<usize> = std::iter::successors(Some(longest / 2), |limit| Some(limit / 2))
            .take_while(|limit| *limit > SHORTEST_TEXT_CHARS)
            .chain([SHORTEST_TEXT_CHARS])
            .collect();
        assert_eq!(limits, [3003, 1501, 750, 375, 187, 93, 80]);
        let ending_at = |limit: usize, start: &str, rest: &str, filler: &str| {
            let padding = filler.repeat(limit - start.chars().count());
            format!("{padding}{start}{rest} {}", "a".repeat(30_000))
        };
        let texts: Vec<String> = limits
            .iter()
            .flat_map(|limit| {
                [
                    ending_at(*limit, "Dr. T.Me", "hta of the design team", "x"),
                    ending_at(*limit, "at acme.webex.com", ".au, the partner site", "y"),
                ]
            })
            .collect();
        // Uncut, each is in an answer as it was written.
        for text in &texts {
            let short: String = text.chars().take(3_100).collect();
            assert!(!scrub::holds_removed_link(&short));
        }

        let (is_error, text) = written(
            Answer::new(plain_scope())
                .section("notes", texts)
                .section("contact", json!({ "location": "Pune" }))
                .contact_phone("contact", "+91 91234 56780")
                .with_budget(shape::TARGET_BYTES)
                .shortening_long_texts(),
        );
        assert!(!is_error, "{text}");
        let shortened: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(shortened["truncated"], true);
        let notes = shortened["notes"].as_array().unwrap();
        assert_eq!(notes.len(), 14);
        for note in notes {
            let note = note.as_str().unwrap();
            assert!(note.ends_with(shape::CUT_MARKER), "{note}");
            assert!(!scrub::holds_removed_link(note), "{note}");
        }
        // Two of them were cut right behind the name of a service: one of each kind.
        let removed: Vec<&str> = notes
            .iter()
            .filter_map(Value::as_str)
            .filter(|note| note.contains(scrub::LINK_REMOVED))
            .collect();
        assert_eq!(removed.len(), 2, "{removed:?}");
        assert!(
            removed[0].ends_with("xDr. [link removed]… [cut]"),
            "{}",
            removed[0]
        );
        assert!(
            removed[1].ends_with("yat [link removed]… [cut]"),
            "{}",
            removed[1]
        );
        assert_eq!(scrub::tripwire(&shortened), Ok(()));
        // Only what was cut is looked at again: the phone number that was handed over stays.
        assert_eq!(shortened["contact"]["phone"], "+91 91234 56780");
    }

    #[test]
    fn cutting_a_text_never_makes_it_longer() {
        // 85 characters with a limit of 80: the mark would add more than the cut removes.
        let mut barely =
            json!({ "a": "x".repeat(85), "b": "y".repeat(88), "application_id": "z".repeat(100) });
        assert!(cut_texts(&mut barely, 80, Holds::Text));
        assert_eq!(barely["a"].as_str().unwrap().len(), 85);
        assert_eq!(
            barely["b"],
            format!("{}{}", "y".repeat(80), shape::CUT_MARKER)
        );
        assert_eq!(barely["application_id"].as_str().unwrap().len(), 100);
        assert_eq!(longest_text(&barely, Holds::Text), 87);
        // Nothing left to cut: it says so.
        assert!(!cut_texts(&mut barely, 80, Holds::Text));
        // Something under an id key that is not an id is a text like any other.
        let mut odd = json!({ "application_id": "not an id ".repeat(20) });
        assert!(cut_texts(&mut odd, 80, Holds::Text));
        assert!(
            odd["application_id"]
                .as_str()
                .unwrap()
                .ends_with(shape::CUT_MARKER)
        );
        // An email address is one unit like an id: half an address is no address.
        let address = format!(
            "{}@mail.department.university-of-examples.example.org",
            "a.b".repeat(21)
        );
        assert!(scrub::is_one_address(&address) && address.chars().count() > 100);
        let mut person = json!({ "email": address, "to": [address], "note": address });
        assert!(cut_texts(&mut person, 80, Holds::Text));
        assert_eq!(person["email"], address);
        assert_eq!(person["to"][0], address);
        assert!(
            person["note"]
                .as_str()
                .unwrap()
                .ends_with(shape::CUT_MARKER)
        );
    }

    #[test]
    fn a_breakdown_is_a_list_with_the_largest_count_first() {
        let counts: BTreeMap<String, u64> = [
            ("Paused", 2),
            ("Active", 31),
            ("Completed", 12),
            ("Dropped", 2),
            ("  ", 5),
            ("call 9876543210", 1),
        ]
        .into_iter()
        .map(|(name, count)| (name.to_owned(), count))
        .collect();
        assert_eq!(
            serde_json::to_value(named_counts(counts, Scrub::masking_phones())).unwrap(),
            json!([
                { "name": "Active", "count": 31 },
                { "name": "Completed", "count": 12 },
                // The same count: by name.
                { "name": "Dropped", "count": 2 },
                { "name": "Paused", "count": 2 },
                { "name": "call [phone removed]", "count": 1 }
            ])
        );
        let many: BTreeMap<String, u64> = (0..100)
            .map(|number| (format!("s{number}"), number))
            .collect();
        let listed = named_counts(many, Scrub::masking_phones());
        assert_eq!(listed.len(), NAMES_COUNTED);
        assert_eq!(listed[0].count, 99);
    }

    #[test]
    fn a_part_that_cannot_be_written_as_json_fails_the_answer() {
        // A map with a key that is not text has no JSON form.
        let mut odd = std::collections::BTreeMap::new();
        odd.insert((1, 2), "x");
        let (is_error, text) = written(Answer::new(plain_scope()).section("odd", odd));
        assert!(is_error);
        assert!(
            text.starts_with("INTERNAL: The answer could not be written as JSON."),
            "{text}"
        );
    }

    #[test]
    fn the_batches_keep_list_reads_whatever_it_is_sent() {
        shape::assert_tolerant::<Batches>(
            r#"{
                "current": "Batch 2",
                "joining": null,
                "batches": [
                    { "name": "Batch 1", "current": false, "joining": false, "applicants": 240, "interns": 12 },
                    { "name": "Batch 2", "current": true, "joining": false, "applicants": 31, "interns": 0 }
                ]
            }"#,
        );
    }
}
