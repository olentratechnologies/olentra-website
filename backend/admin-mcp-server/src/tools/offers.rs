//! The Offers page: `list_offers`.
//!
//! Two views, both for admins only:
//!
//! - The list (`offer.list`): one row per version of an offer, with the status the portal works
//!   out for it (Open, Accepted, Declined, Expired, Withdrawn, Superseded) and whether it is the
//!   current one. By default only current versions are listed, so a row is a person.
//! - One person (`offer.versions`, with `application_id`): every stored version of that person's
//!   offer, with what they wrote when they decided, and on request what staff wrote on it.
//!
//! What never leaves, whatever is asked: the receipt of a policy acceptance beyond its date
//! (typed name, IP address, browser), account ids, and the digest and issuer of a policy. The
//! staff API removes them; the keep-lists here do not ask for them either.
//!
//! Three things the portal's own Offers page knows are carried over:
//!
//! - `offer.list` ignores a status it does not know and then lists everything, so the status is
//!   a closed list here.
//! - A row's deadline is the one its version was sent with, and extending an offer does not
//!   change it. A row that is Open with a deadline in the past was extended: the answer says so
//!   and does not show the old date as the deadline.
//! - `offer.versions` knows what was decided about a version, not what became of one that was
//!   never decided: replacing a version, letting it expire and withdrawing the application all
//!   leave its stored document as it was. Such a version reads `Sent`, as in `get_applicant`,
//!   and the answer says what that can mean and where the list tells which.

use std::collections::BTreeMap;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    applications::Schedule,
    common::{
        self, Answer, BatchBasis, IdKind, NamedCount, Needs, Read, Scope, Section, ToolError,
        ToolResult, ToolSpec, UNREADABLE, taken,
    },
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{self, Lenient, Page, keep, shown},
    staff_api::{Call, Include, StaffApiError},
};

/// The list of offers. `offer.list` refuses anyone but an admin.
const OFFERS: Section = Section {
    name: "offers",
    needs: Needs::Admin,
    reads: &["offer.list"],
};
/// Every version of one person's offer. `offer.versions` refuses anyone but an admin, and an
/// application that does not exist.
const VERSIONS: Section = Section {
    name: "versions",
    needs: Needs::Admin,
    reads: &["offer.versions"],
};
/// What staff wrote on the versions of one person's offer. Read only when asked for, with
/// `include: ["notes"]`, in a read of its own.
const NOTES: Section = Section {
    name: "notes",
    needs: Needs::Admin,
    reads: &["offer.versions"],
};

pub(crate) const LIST_OFFERS: ToolSpec = ToolSpec {
    name: "list_offers",
    sections: &[OFFERS, VERSIONS, NOTES],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&LIST_OFFERS];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// `offer.list` cuts its search to 120 characters.
const SEARCH_MAX_CHARS: usize = 120;
const NAME_CHARS: usize = 120;
/// How many versions of one person's offer an answer shows, the newest first.
const VERSIONS_SHOWN: usize = 20;
/// What a person wrote when they decided, and each text staff wrote on a version.
const REASON_CHARS: usize = 300;
/// A version waits for the person's decision under this status, and keeps it for good.
const SENT: &str = "Sent";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// `offer.list`: one page of rows, how many match, and the breakdowns of the Offers page.
    struct OfferList {
        items: Vec<OfferRow>,
        total: u64,
        counts: OfferCounts,
    }
}

keep! {
    /// Each breakdown leaves its own filter out: the statuses are counted under the type and
    /// the agreement asked for, the types under the status and the agreement, and so on.
    struct OfferCounts {
        statuses: BTreeMap<String, u64>,
        types: BTreeMap<String, u64>,
        schedules: BTreeMap<String, u64>,
        agreements: BTreeMap<String, u64>,
        /// The rows before status, type and agreement are applied.
        all: u64,
    }
}

keep! {
    /// One row of `offer.list`: one version of one person's offer. Its own id, the college,
    /// the work mode, the schedule's label, the day of issue and the account that made it are
    /// not read.
    struct OfferRow {
        application_id: String,
        version: u64,
        /// Whether this version is the one in effect, or the one waiting for an answer.
        current: bool,
        /// `formal`, `instant` or `direct`.
        #[serde(rename = "type")]
        kind: String,
        /// `Open`, `Accepted`, `Declined`, `Expired`, `Withdrawn` or `Superseded`.
        status: String,
        name: String,
        email: String,
        /// The role's name.
        program: String,
        /// `full_time` or `part_time`.
        schedule_id: String,
        /// The person's batch: the intern's own once they joined, else the application's.
        batch: String,
        start_on: String,
        end_on: String,
        duration_label: String,
        stipend: u64,
        stipend_period: String,
        pay_type: String,
        policy: Policy,
        policy_acceptance: Receipt,
        /// `confirmation-due` or `revision-pending`, on the one row that needs consent again.
        agreement: String,
        sent_on: String,
        /// The deadline this version was sent with. Extending an offer does not change it.
        expires_on: String,
        decided_on: String,
    }
}

keep! {
    /// The policies an offer was issued under. Their profile, issuer and digest are not read.
    struct Policy {
        version: String,
    }
}

keep! {
    /// What is left of a policy receipt once the staff API has taken out who typed what from
    /// where: when, and for which version of the offer.
    struct Receipt {
        accepted_at: String,
        version: u64,
    }
}

keep! {
    /// One stored version of an offer, as `offer.versions` sends it. What staff wrote on it
    /// (the message, the reason, the agreement note) is not read here: see [`VersionNotes`].
    struct VersionDoc {
        version: u64,
        /// `Sent` for good on a version that was sent; `Accepted` on an in-person enrolment.
        status: String,
        /// What was decided about it: `Accepted`, `Declined`, `Withdrawn` or `Superseded`.
        decision: String,
        /// `instant` or `direct`; a formal offer has none.
        route: String,
        direct: bool,
        name: String,
        email: String,
        start_on: String,
        end_on: String,
        duration_label: String,
        stipend: u64,
        stipend_period: String,
        pay_type: String,
        sent_on: String,
        issue_date: String,
        expires_on: String,
        decided_on: String,
        /// What the person wrote when they decided.
        decision_reason: String,
        policy: Policy,
        policy_acceptance: Receipt,
    }
}

keep! {
    /// What staff wrote on one version, from the read with `include: ["notes"]`.
    struct VersionNotes {
        version: u64,
        name: String,
        email: String,
        /// The message to the person that went out with the offer.
        message: String,
        /// Why the terms are what they are, or why they changed.
        reason: String,
        /// How an in-person enrolment was agreed.
        agreement_note: String,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// One version of an offer in the list.
    struct OfferShown {
        application_id: String,
        name: String,
        email: String,
        /// The role's name.
        role: String,
        batch: String,
        schedule: String,
        version: u64,
        current: bool,
        #[serde(rename = "type")]
        kind: String,
        status: String,
        start_on: String,
        end_on: String,
        duration: String,
        stipend: u64,
        stipend_period: String,
        pay_type: String,
        sent_at: String,
        /// The deadline this version was sent with. An extension is not on it.
        original_expires_at: String,
        /// `true` on an open offer whose deadline was moved: the new one is not in this list.
        deadline_extended: bool,
        decided_at: String,
        agreement: String,
        policy_version: String,
        policies_accepted_at: String,
    }
}

impl OfferShown {
    /// Shapes one row. `now` is the staff API's clock: an offer that is Open while the deadline
    /// of its version has passed had its deadline extended, and the date on the row is the old
    /// one (the Offers page reads its rows the same way).
    fn from_row(row: OfferRow, now: Option<&str>, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let open = row.status.as_deref().map(str::trim) == Some("Open");
        let deadline_extended = open
            && row
                .expires_on
                .as_deref()
                .and_then(|deadline| shape::has_passed(deadline, now))
                == Some(true);
        let policies_accepted_at = accepted_at(row.policy_acceptance, row.version, scrub);
        Self {
            application_id: common::id_field(row.application_id, scrub),
            name: text(row.name, NAME_CHARS),
            email: common::email_field(row.email, scrub),
            role: text(row.program, NAME_CHARS),
            batch: text(row.batch, NAME_CHARS),
            schedule: text(row.schedule_id, 20),
            version: row.version,
            current: row.current,
            kind: text(row.kind, 20),
            status: text(row.status, 40),
            start_on: text(row.start_on, 30),
            end_on: text(row.end_on, 30),
            duration: text(row.duration_label, 60),
            stipend: row.stipend,
            stipend_period: text(row.stipend_period, 20),
            pay_type: text(row.pay_type, 20),
            sent_at: text(row.sent_on, 40),
            original_expires_at: text(row.expires_on, 40).filter(|_| !deadline_extended),
            deadline_extended: deadline_extended.then_some(true),
            decided_at: text(row.decided_on, 40),
            agreement: text(row.agreement, 40),
            policy_version: row.policy.and_then(|policy| text(policy.version, 40)),
            policies_accepted_at,
        }
    }
}

/// When the policies were confirmed for this version. Only a receipt that says it is for this
/// very version counts, as on the Offers page: a date from another version, or one that cannot
/// be tied to any, would say "confirmed" where nothing proves it.
fn accepted_at(receipt: Option<Receipt>, version: Option<u64>, scrub: Scrub) -> Option<String> {
    let receipt = receipt?;
    let for_this_version = receipt.version.is_some() && receipt.version == version;
    common::text_field(receipt.accepted_at, 40, scrub).filter(|_| for_this_version)
}

/// The breakdowns of the Offers page.
#[derive(Serialize)]
struct CountsShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    statuses: Option<Vec<NamedCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    types: Option<Vec<NamedCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedules: Option<Vec<NamedCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agreements: Option<Vec<NamedCount>>,
    /// The rows before status, type and agreement are applied.
    #[serde(skip_serializing_if = "Option::is_none")]
    all: Option<u64>,
    how_counted: &'static str,
}

const HOW_COUNTED: &str = "statuses, types and agreements are each counted without their own \
    filter and with all the others; schedules follow only batch and current_only; all is the \
    rows before status, type and agreement are applied.";

impl CountsShown {
    fn from_counts(counts: OfferCounts, scrub: Scrub) -> Self {
        let named =
            |map: Option<BTreeMap<String, u64>>| map.map(|map| common::named_counts(map, scrub));
        Self {
            statuses: named(counts.statuses),
            types: named(counts.types),
            schedules: named(counts.schedules),
            agreements: named(counts.agreements),
            all: counts.all,
            how_counted: HOW_COUNTED,
        }
    }
}

/// What was listed, said back: the two defaults are in force also when the caller named none.
#[derive(Serialize)]
struct FiltersShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    status: Vec<&'static str>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agreement: Option<&'static str>,
    current_only: bool,
    sort_by: &'static str,
}

shown! {
    /// Whose offer the versions are.
    struct ApplicantShown {
        application_id: String,
        /// As written on the newest version of the offer.
        name: String,
        email: String,
    }
}

shown! {
    /// One stored version of one person's offer.
    struct VersionShown {
        version: u64,
        #[serde(rename = "type")]
        kind: String,
        /// The decision when there is one, else what the version is stored as: `Sent`.
        status: String,
        start_on: String,
        end_on: String,
        duration: String,
        stipend: u64,
        stipend_period: String,
        pay_type: String,
        sent_at: String,
        /// The deadline this version was sent with. An extension is not on it.
        original_expires_at: String,
        decided_at: String,
        /// What the person wrote when they decided.
        decision_reason: String,
        policy_version: String,
        policies_accepted_at: String,
    }
}

impl VersionShown {
    fn from_doc(doc: VersionDoc, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        // The portal's own rule for the type of an offer (`offerType` in offer-list.ts).
        let kind = match (doc.route.as_deref().map(str::trim), doc.direct) {
            (Some("direct"), _) | (_, Some(true)) => "direct",
            (Some("instant"), _) => "instant",
            _ => "formal",
        };
        let policies_accepted_at = accepted_at(doc.policy_acceptance, doc.version, scrub);
        Self {
            version: doc.version,
            kind: Some(kind.to_owned()),
            // A stored version stays `Sent` for good; what was decided about it is beside that.
            status: text(doc.decision, 40).or_else(|| text(doc.status, 40)),
            start_on: text(doc.start_on, 30),
            end_on: text(doc.end_on, 30),
            duration: text(doc.duration_label, 60),
            stipend: doc.stipend,
            stipend_period: text(doc.stipend_period, 20),
            pay_type: text(doc.pay_type, 20),
            // An offer from before sending was recorded has only its day of issue.
            sent_at: text(doc.sent_on, 40).or_else(|| text(doc.issue_date, 40)),
            original_expires_at: text(doc.expires_on, 40),
            decided_at: text(doc.decided_on, 40),
            decision_reason: text(doc.decision_reason, REASON_CHARS),
            policy_version: doc.policy.and_then(|policy| text(policy.version, 40)),
            policies_accepted_at,
        }
    }
}

shown! {
    /// What staff wrote on one version.
    struct NotesShown {
        version: u64,
        message: String,
        reason: String,
        agreement_note: String,
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// Where one version of an offer stands, as the Offers page says it. `offer.list` ignores a
// status it does not know and then lists every offer, so these are the portal's own six. (Not a
// doc comment: it would be served to the client as the description of every item of `status`,
// beside the argument's own.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum OfferStatus {
    Open,
    Accepted,
    Declined,
    Expired,
    Withdrawn,
    Superseded,
}

impl OfferStatus {
    /// Every status, in the order the Offers page lists them.
    const ALL: [Self; 6] = [
        Self::Open,
        Self::Accepted,
        Self::Declined,
        Self::Expired,
        Self::Withdrawn,
        Self::Superseded,
    ];

    /// The status as the portal spells it.
    pub const fn as_stored(self) -> &'static str {
        match self {
            Self::Open => "Open",
            Self::Accepted => "Accepted",
            Self::Declined => "Declined",
            Self::Expired => "Expired",
            Self::Withdrawn => "Withdrawn",
            Self::Superseded => "Superseded",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum OfferType {
    Formal,
    Instant,
    Direct,
}

impl OfferType {
    const fn as_param(self) -> &'static str {
        match self {
            Self::Formal => "formal",
            Self::Instant => "instant",
            Self::Direct => "direct",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum OfferAgreement {
    #[serde(rename = "confirmation-due")]
    ConfirmationDue,
    #[serde(rename = "revision-pending")]
    RevisionPending,
}

impl OfferAgreement {
    const fn as_param(self) -> &'static str {
        match self {
            Self::ConfirmationDue => "confirmation-due",
            Self::RevisionPending => "revision-pending",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum OfferSort {
    Newest,
    Oldest,
    Name,
    Start,
}

impl OfferSort {
    const fn as_param(self) -> &'static str {
        match self {
            Self::Newest => "newest",
            Self::Oldest => "oldest",
            Self::Name => "name",
            Self::Start => "start",
        }
    }
}

// The parts of the answer about one person. (Not a doc comment: it would be served to the
// client as the description of every item of `sections`, beside the argument's own.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum OfferSection {
    Versions,
    Notes,
}

impl OfferSection {
    /// Both parts, in the order an answer is put together.
    const ALL: [Self; 2] = [Self::Versions, Self::Notes];

    const fn spec(self) -> &'static Section {
        match self {
            Self::Versions => &VERSIONS,
            Self::Notes => &NOTES,
        }
    }
}

/// The arguments of `list_offers`. Every one is optional; the comments are what an AI model
/// reads. It has no `Debug`: a search can be a person's name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListOffersArgs {
    /// Text to look for in the person's name and email, the college, the role's name and the
    /// application id (every word must be found; any part of them, upper or lower case). At
    /// most 120 characters. With search and no batch, every batch is searched.
    #[serde(default)]
    #[schemars(with = "String")]
    pub search: Option<String>,
    /// Only offers in one of these statuses, as a list, for example ["Declined", "Expired"].
    /// Left out or empty: every status. Open: waiting for the person's answer. Expired: the
    /// deadline passed without an answer. Superseded: replaced by a later version. For "sent
    /// and not answered" pass ["Open", "Expired"]. Open also covers a schedule revision that
    /// waits for someone who already accepted an earlier version.
    #[serde(default)]
    #[schemars(with = "Vec<OfferStatus>")]
    pub status: Option<Vec<OfferStatus>>,
    /// Only offers of this type. formal: the usual offer with a deadline. instant: open until
    /// the start day ends. direct: an enrolment agreed in person, recorded by staff.
    #[serde(default, rename = "type")]
    #[schemars(with = "OfferType")]
    pub kind: Option<OfferType>,
    /// Only offers whose terms need the person's consent again. confirmation-due: accepted,
    /// but the internship policies of that version are not confirmed yet (this blocks
    /// onboarding). revision-pending: a revision with different policies waits for them.
    #[serde(default)]
    #[schemars(with = "OfferAgreement")]
    pub agreement: Option<OfferAgreement>,
    /// true: only the current version of each person's offer, so one row is one person. false:
    /// every version ever sent. Left out: true, or false when status names Superseded (a
    /// superseded version is never the current one).
    #[serde(default)]
    #[schemars(with = "bool")]
    pub current_only: Option<bool>,
    /// Only full-time or only part-time applicants.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// The batch the person is in now, by its name (for example "Batch 2"), or "all" for every
    /// batch: their intern record's batch once they have joined, otherwise their application's.
    /// Left out: the current batch (the one new applications go to) when browsing, every batch
    /// when search is given.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// The order of the rows. newest: last sent first. oldest: first sent first. name: A to Z.
    /// start: earliest start day first. Left out: newest.
    #[serde(default)]
    #[schemars(with = "OfferSort")]
    pub sort_by: Option<OfferSort>,
    /// Which page, from 1. Left out: 1.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100000))]
    pub page: Option<u32>,
    /// Rows per page, 1 to 50. Left out: 25.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 50))]
    pub page_size: Option<u32>,
    /// One person, by their application id (it starts with "OL-"; find it with
    /// search_applications). The tool then returns every stored version of that person's
    /// offer, newest first, and takes no other argument but sections. A version's status is
    /// what was decided about it (Accepted, Declined, Withdrawn, Superseded), or Sent when no
    /// decision is on record.
    #[serde(default)]
    #[schemars(with = "String")]
    pub application_id: Option<String>,
    /// Only with application_id: the parts to return. Left out or empty: versions. versions:
    /// each version's terms, dates, status and what the person wrote when they decided. notes:
    /// what staff wrote on each version (the message that went out with it, the reason for the
    /// terms or the change, how an in-person enrolment was agreed), each cut to 300
    /// characters. Notes are private: list them only when the question needs them. One key
    /// can read notes about 20 times in 10 minutes.
    #[serde(default)]
    #[schemars(with = "Vec<OfferSection>")]
    pub sections: Option<Vec<OfferSection>>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const NARROW_BY: &str = "Narrow the list with status, type, agreement, schedule, batch or search.";
const NARROW_VERSIONS: &str = "Ask for the versions without the notes.";
const NOT_FOUND_NEXT: &str = "Check the id, or look the person up with search_applications.";
const ONLY_CURRENT: &str = "Only current versions were looked at (current_only). Earlier \
    versions of an offer are listed with current_only false.";
const SENT_NOTE: &str = "A version with the status Sent has no decision of its own on record. \
    It can be waiting for an answer, expired, replaced by a later version, or closed because the \
    person withdrew their application. The list tells which: call list_offers with search set \
    to this application id and current_only false.";
const NO_VERSIONS_NOTE: &str = "No version of an offer is on record for this application. An \
    offer made before versions were recorded is not listed here: get_applicant shows the offer \
    as it stands in its offer section.";

#[tool_router(router = tool_router_offers, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "list_offers",
        title = "Internship offers and where each stands",
        description = "Offers page: internship offers and where each stands. Returns one row \
            per offer version (application_id, name, email, role, batch, schedule, version, \
            whether it is the current one, type, status, start and end days, duration, stipend, \
            when it was sent, original_expires_at (extensions: see \
            list_followups), its decision, and whether the policies were confirmed), a page block with the total, counts per status, type, schedule \
            and agreement, and the filters applied. Use it for who has an open offer, which \
            offers were declined or expired, and who accepted but has not confirmed the \
            policies (agreement confirmation-due). Without status it lists every status; by \
            default only the current version of each offer. Without batch it lists the current \
            batch, or every batch with search. With application_id (find it with \
            search_applications) it returns every version of that one person's offer instead, \
            with their own reason for a decision. It never returns the typed name, IP address \
            or browser of an acceptance. Admins only.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_offers(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<ListOffersArgs>,
    ) -> CallToolResult {
        common::finished(offers(&ctx, args).await)
    }
}

async fn offers(ctx: &Ctx, args: ListOffersArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let application_id = args
        .application_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(IdKind::Application, id))
        .transpose()?;
    let search = common::text_arg("search", args.search, SEARCH_MAX_CHARS)?;
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    // Each status once, in the order the Offers page lists them.
    let named = args.status.unwrap_or_default();
    let statuses: Vec<OfferStatus> = OfferStatus::ALL
        .into_iter()
        .filter(|status| named.contains(status))
        .collect();
    let named = args.sections.unwrap_or_default();
    let sections: Vec<OfferSection> = OfferSection::ALL
        .into_iter()
        .filter(|section| named.contains(section))
        .collect();

    if let Some(id) = application_id {
        // One person's versions are all of them: nothing narrows or pages that view.
        let given = [
            ("search", search.is_some()),
            ("status", !statuses.is_empty()),
            ("type", args.kind.is_some()),
            ("agreement", args.agreement.is_some()),
            ("current_only", args.current_only.is_some()),
            ("schedule", args.schedule.is_some()),
            ("batch", batch.is_some()),
            ("sort_by", args.sort_by.is_some()),
            ("page", args.page.is_some()),
            ("page_size", args.page_size.is_some()),
        ];
        if let Some((name, _)) = given.into_iter().find(|(_, given)| *given) {
            return Err(ToolError::invalid(format!(
                "With application_id the tool returns every version of that one person's \
                 offer, so it takes no filter, order or page: leave out {name}. To filter the \
                 list of offers, leave out application_id."
            )));
        }
        return one_person(ctx, &id, sections).await;
    }
    if !sections.is_empty() {
        return Err(ToolError::invalid(
            "sections belongs to the view of one person's offer: give application_id with it \
             (it starts with \"OL-\"; find it with search_applications).",
        ));
    }
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;
    // A superseded version is never the current one, so asking for them alone must not
    // quietly find none.
    let current_only = args
        .current_only
        .unwrap_or(!statuses.contains(&OfferStatus::Superseded));
    let sort = args.sort_by.unwrap_or(OfferSort::Newest);

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    if let Some(reason) = OFFERS.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(OFFERS.name, reason)
            .finish(ctx));
    }

    let schedule = args.schedule.map(Schedule::as_stored);
    let mut scope = Scope::for_batch(
        ctx,
        &who,
        batch,
        search.is_some(),
        BatchBasis::InternOrApplication,
    )
    .await?
    .with_schedule(schedule);

    let status_names: Vec<&'static str> =
        statuses.iter().map(|status| status.as_stored()).collect();
    let call = Call::new("offer.list")
        .param("page", page)
        .param("pageSize", page_size)
        .param_if("search", search.as_deref())
        // The one param of the staff API that is a list.
        .param_if(
            "status",
            (!status_names.is_empty()).then(|| status_names.clone()),
        )
        .param_if("type", args.kind.map(OfferType::as_param))
        .param_if("agreement", args.agreement.map(OfferAgreement::as_param))
        .param_if("currentOnly", current_only.then_some(true))
        .param_if("schedule", schedule)
        .param_if("batch", scope.batch())
        .param("sort", sort.as_param());

    let list = ctx
        .call::<OfferList>(call)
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
    let now = who.now.as_deref();
    let mut answer = Answer::new(scope)
        .rows(
            OFFERS.name,
            rows.into_iter()
                .map(|row| OfferShown::from_row(row, now, scrub)),
            Page::new(page, page_size, total),
        )
        .section(
            "filters",
            FiltersShown {
                search: search.map(|search| scrub.text_cut(&search, SEARCH_MAX_CHARS)),
                status: status_names,
                kind: args.kind.map(OfferType::as_param),
                agreement: args.agreement.map(OfferAgreement::as_param),
                current_only,
                sort_by: sort.as_param(),
            },
        )
        .narrow_by(NARROW_BY);
    answer = match list.counts {
        Some(counts) => answer.section("counts", CountsShown::from_counts(counts, scrub)),
        // The list stands without its counts, but they are not passed off as zero.
        None => answer.failed("counts", &UNREADABLE),
    };
    if total == 0 && current_only {
        answer = answer.section("hint", ONLY_CURRENT);
    }
    Ok(answer.finish(ctx))
}

/// Every stored version of one person's offer, and on request what staff wrote on them.
async fn one_person(ctx: &Ctx, id: &str, named: Vec<OfferSection>) -> ToolResult {
    let asked = if named.is_empty() {
        vec![OfferSection::Versions]
    } else {
        named
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let refused: Vec<(OfferSection, String)> = asked
        .iter()
        .filter_map(|section| Some((*section, section.spec().refusal(&who)?)))
        .collect();
    let reads = |section: OfferSection| {
        asked.contains(&section) && !refused.iter().any(|(refused, _)| *refused == section)
    };
    let with_versions = reads(OfferSection::Versions);
    let with_notes = reads(OfferSection::Notes);

    // One batch. The notes are asked for in a read of their own, so that the staff API's
    // budget for those (20 reads in 10 minutes for a key) can only ever cost that part.
    let by_id = || Call::new("offer.versions").param("applicationId", id);
    let mut calls = Vec::new();
    if with_versions {
        calls.push(by_id());
    }
    if with_notes {
        calls.push(by_id().include(Include::Notes));
    }
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let mut versions: Read<Lenient<Vec<VersionDoc>>> = if with_versions {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let mut notes: Read<Lenient<Vec<VersionNotes>>> = if with_notes {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    // `offer.versions` refuses an application that does not exist. Said as what it is, and not
    // as a part of an answer about nobody.
    let not_found = |failure: &StaffApiError| failure.status() == Some(404);
    let nobody = match (&versions, &notes) {
        (Some(Err(failure)), _) | (_, Some(Err(failure))) if not_found(failure) => Some(failure),
        _ => None,
    };
    if let Some(failure) = nobody {
        return Err(ToolError::from(failure.clone()).and(NOT_FOUND_NEXT));
    }

    let scrub = Scrub::masking_phones();
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    // Who it is, as the newest version of the offer names them.
    let (name, email) = match (&versions, &notes) {
        (Some(Ok(Lenient(Some(docs)))), _) => docs
            .first()
            .map(|doc| (text(&doc.name, NAME_CHARS), doc.email.clone())),
        (_, Some(Ok(Lenient(Some(docs))))) => docs
            .first()
            .map(|doc| (text(&doc.name, NAME_CHARS), doc.email.clone())),
        _ => None,
    }
    .unwrap_or_default();
    let mut answer = Answer::new(Scope::without_batch(&who))
        .section(
            "applicant",
            ApplicantShown {
                application_id: Some(scrub.id(id)),
                name,
                email: common::email_field(email, scrub),
            },
        )
        .narrow_by(NARROW_VERSIONS)
        .shortening_long_texts();

    for section in &asked {
        let name = section.spec().name;
        if let Some((_, reason)) = refused.iter().find(|(refused, _)| refused == section) {
            answer = answer.unavailable(name, reason.clone());
            continue;
        }
        answer = match section {
            OfferSection::Versions => match versions.take() {
                Some(Ok(Lenient(Some(docs)))) => {
                    let earlier = more_than(docs.len(), VERSIONS_SHOWN);
                    let shown: Vec<VersionShown> = docs
                        .into_iter()
                        .take(VERSIONS_SHOWN)
                        .map(|doc| VersionShown::from_doc(doc, scrub))
                        .collect();
                    let note = if shown.is_empty() {
                        Some(NO_VERSIONS_NOTE)
                    } else if shown
                        .iter()
                        .any(|version| version.status.as_deref() == Some(SENT))
                    {
                        Some(SENT_NOTE)
                    } else {
                        None
                    };
                    let mut answer = answer.section(name, shown);
                    if let Some(earlier) = earlier {
                        answer = answer.section("earlier_versions", earlier);
                    }
                    match note {
                        Some(note) => answer.section("versions_note", note),
                        None => answer,
                    }
                }
                Some(Ok(Lenient(None))) | None => answer.failed(name, &UNREADABLE),
                Some(Err(failure)) => answer.failed(name, &failure),
            },
            OfferSection::Notes => match notes.take() {
                Some(Ok(Lenient(Some(docs)))) => answer.section(
                    name,
                    docs.into_iter()
                        .take(VERSIONS_SHOWN)
                        .filter_map(|doc| {
                            let shown = NotesShown {
                                version: doc.version,
                                message: text(&doc.message, REASON_CHARS),
                                reason: text(&doc.reason, REASON_CHARS),
                                agreement_note: text(&doc.agreement_note, REASON_CHARS),
                            };
                            let said = shown.message.is_some()
                                || shown.reason.is_some()
                                || shown.agreement_note.is_some();
                            said.then_some(shown)
                        })
                        .collect::<Vec<_>>(),
                ),
                Some(Ok(Lenient(None))) | None => answer.failed(name, &UNREADABLE),
                Some(Err(failure)) => answer.failed(name, &failure),
            },
        };
    }
    Ok(answer.finish(ctx))
}

/// How many of `all` are left out when `shown` are shown; `None` when none are.
fn more_than(all: usize, shown: usize) -> Option<usize> {
    Some(all.saturating_sub(shown)).filter(|more| *more > 0)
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

    const LIST: &str = include_str!("../../tests/fixtures/offers__offer_list.json");
    const VERSION_DOCS: &str = include_str!("../../tests/fixtures/offers__offer_versions.json");
    /// The clock of the `whoami` fixtures.
    const NOW: &str = "2026-12-25T06:30:00.000Z";

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<OfferList>(LIST);
        shape::assert_tolerant::<Lenient<Vec<VersionDoc>>>(VERSION_DOCS);
        shape::assert_tolerant::<Lenient<Vec<VersionNotes>>>(VERSION_DOCS);
    }

    fn rows() -> Vec<Value> {
        let list: OfferList = serde_json::from_str(LIST).unwrap();
        list.items
            .unwrap()
            .into_iter()
            .map(|row| {
                serde_json::to_value(OfferShown::from_row(
                    row,
                    Some(NOW),
                    Scrub::masking_phones(),
                ))
                .unwrap()
            })
            .collect()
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
    fn a_row_keeps_what_a_list_shows_and_nothing_else() {
        let rows = rows();
        // An open offer: no decision yet, and nothing about policies that nobody confirmed.
        assert_eq!(
            keys(&rows[0]),
            [
                "application_id",
                "batch",
                "current",
                "duration",
                "email",
                "end_on",
                "name",
                "original_expires_at",
                "pay_type",
                "policy_version",
                "role",
                "schedule",
                "sent_at",
                "start_on",
                "status",
                "stipend",
                "stipend_period",
                "type",
                "version"
            ]
        );
        // An accepted one: when it was decided, and when its policies were confirmed.
        assert_eq!(rows[1]["decided_at"], "2026-12-21T09:30:00.000Z");
        assert_eq!(rows[1]["policies_accepted_at"], "2026-12-21T09:30:00.000Z");
        assert_eq!(rows[1]["type"], "instant");
        // Nothing of the receipt but its date, and nothing of the policy but its version.
        let all = serde_json::to_string(&rows).unwrap();
        for never in ["CANARY", "203.0.113", "typed", "digest", ":v"] {
            assert!(!all.contains(never), "{never}: {all}");
        }
    }

    #[test]
    fn a_receipt_for_another_version_does_not_confirm_this_one() {
        let rows = rows();
        // Version 2 was accepted; the receipt on the row is the one of version 1.
        assert_eq!(rows[2]["version"], 2);
        assert_eq!(rows[2]["agreement"], "confirmation-due");
        assert!(rows[2].get("policies_accepted_at").is_none(), "{}", rows[2]);

        let scrub = Scrub::masking_phones();
        let receipt = |value: Value| -> Option<Receipt> { serde_json::from_value(value).ok() };
        let at = "2026-12-18T10:05:00.000Z";
        assert_eq!(
            accepted_at(
                receipt(json!({ "acceptedAt": at, "version": 2 })),
                Some(2),
                scrub
            )
            .as_deref(),
            Some(at)
        );
        // A receipt that does not say which version it is for proves nothing about this one,
        // and neither does any receipt on a row that does not say which version it is.
        assert_eq!(
            accepted_at(receipt(json!({ "acceptedAt": at })), Some(2), scrub),
            None
        );
        assert_eq!(
            accepted_at(
                receipt(json!({ "acceptedAt": at, "version": 2 })),
                None,
                scrub
            ),
            None
        );
        assert_eq!(
            accepted_at(
                receipt(json!({ "acceptedAt": at, "version": 1 })),
                Some(2),
                scrub
            ),
            None
        );
        assert_eq!(
            accepted_at(receipt(json!({ "version": 2 })), Some(2), scrub),
            None
        );
        assert_eq!(accepted_at(None, Some(2), scrub), None);
    }

    #[test]
    fn an_open_offer_whose_deadline_has_passed_was_extended_and_its_old_date_is_not_shown() {
        let rows = rows();
        // Open, deadline ahead: the deadline is shown.
        assert_eq!(rows[0]["original_expires_at"], "2026-12-30T18:29:59.999Z");
        assert!(rows[0].get("deadline_extended").is_none());
        // Open, but the deadline of the version passed four days ago.
        assert_eq!(rows[4]["status"], "Open");
        assert_eq!(rows[4]["deadline_extended"], true);
        assert!(rows[4].get("original_expires_at").is_none(), "{}", rows[4]);
        // Expired and declined offers keep the deadline they had.
        assert_eq!(rows[5]["status"], "Declined");
        assert_eq!(rows[5]["original_expires_at"], "2026-12-15T18:29:59.999Z");
        assert_eq!(rows[6]["status"], "Expired");
        assert_eq!(rows[6]["original_expires_at"], "2026-12-12T18:29:59.999Z");
        assert!(rows[6].get("deadline_extended").is_none());

        // A deadline that cannot be read as a moment is passed on as it is.
        let row: OfferRow =
            serde_json::from_value(json!({ "status": "Open", "expiresOn": "2026-12-01" })).unwrap();
        assert_eq!(
            serde_json::to_value(OfferShown::from_row(
                row,
                Some(NOW),
                Scrub::masking_phones()
            ))
            .unwrap(),
            json!({ "status": "Open", "original_expires_at": "2026-12-01" })
        );
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let row: OfferRow = serde_json::from_value(json!({
            "applicationId": "OL-1",
            "name": "Asha Verma",
            "stipend": "a lot",
            "current": "yes"
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(OfferShown::from_row(
                row,
                Some(NOW),
                Scrub::masking_phones()
            ))
            .unwrap(),
            json!({ "application_id": "OL-1", "name": "Asha Verma" }),
            "no stipend is not 0, and no flag is not false"
        );
        let counts: OfferCounts =
            serde_json::from_value(json!({ "statuses": { "Open": 2 } })).unwrap();
        assert_eq!(
            serde_json::to_value(CountsShown::from_counts(counts, Scrub::masking_phones()))
                .unwrap(),
            json!({ "statuses": [{ "name": "Open", "count": 2 }], "how_counted": HOW_COUNTED })
        );
    }

    #[test]
    fn a_stored_version_says_what_was_decided_about_it_or_that_it_was_sent() {
        let Lenient(docs) = serde_json::from_str::<Lenient<Vec<VersionDoc>>>(VERSION_DOCS).unwrap();
        let shown: Vec<Value> = docs
            .unwrap()
            .into_iter()
            .map(|doc| {
                serde_json::to_value(VersionShown::from_doc(doc, Scrub::masking_phones())).unwrap()
            })
            .collect();
        assert_eq!(
            shown[0],
            json!({
                "version": 3,
                "type": "formal",
                "status": "Sent",
                "start_on": "2027-01-12",
                "end_on": "2027-04-11",
                "duration": "3 calendar months",
                "stipend": 15000,
                "stipend_period": "month",
                "pay_type": "stipend",
                "sent_at": "2026-12-23T06:00:00.000Z",
                "original_expires_at": "2026-12-30T18:29:59.999Z",
                "policy_version": "2026-11"
            })
        );
        assert_eq!(shown[1]["status"], "Accepted");
        assert_eq!(shown[1]["decided_at"], "2026-12-18T10:00:00.000Z");
        assert_eq!(
            shown[1]["decision_reason"],
            "Happy to join. My new number is [phone removed]."
        );
        assert_eq!(shown[1]["policies_accepted_at"], "2026-12-18T10:05:00.000Z");
        assert_eq!(shown[2]["type"], "instant");
        // What staff wrote is not in a version, whatever the staff API sent.
        let all = serde_json::to_string(&shown).unwrap();
        for never in ["staff-only", "CANARY", "message", "agreement", "203.0.113"] {
            assert!(!all.contains(never), "{never}: {all}");
        }
    }

    #[test]
    fn the_type_of_a_version_follows_the_portals_own_rule() {
        for (doc, kind) in [
            (json!({}), "formal"),
            (json!({ "route": "instant" }), "instant"),
            (json!({ "route": "direct" }), "direct"),
            (json!({ "direct": true }), "direct"),
            (json!({ "route": "instant", "direct": true }), "direct"),
            (json!({ "direct": false }), "formal"),
            (json!({ "route": "other" }), "formal"),
        ] {
            let doc: VersionDoc = serde_json::from_value(doc.clone()).unwrap();
            let shown = VersionShown::from_doc(doc, Scrub::masking_phones());
            assert_eq!(shown.kind.as_deref(), Some(kind));
        }
        // An in-person enrolment is stored as accepted, without a decision of its own; and an
        // offer from before sending was recorded has only its day of issue.
        let legacy: VersionDoc = serde_json::from_value(
            json!({ "version": 1, "status": "Accepted", "issueDate": "2026-08-01" }),
        )
        .unwrap();
        let shown = VersionShown::from_doc(legacy, Scrub::masking_phones());
        assert_eq!(shown.status.as_deref(), Some("Accepted"));
        assert_eq!(shown.sent_at.as_deref(), Some("2026-08-01"));
    }

    #[test]
    fn every_choice_is_spelled_as_the_portal_reads_it() {
        for status in OfferStatus::ALL {
            let read: OfferStatus = serde_json::from_value(json!(status.as_stored())).unwrap();
            assert!(read == status);
        }
        for wrong in ["open", "Sent", "Rejected", ""] {
            assert!(
                serde_json::from_value::<OfferStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (sent, param) in [
            ("formal", "formal"),
            ("instant", "instant"),
            ("direct", "direct"),
        ] {
            let kind: OfferType = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(kind.as_param(), param);
        }
        for (sent, param) in [
            ("confirmation-due", "confirmation-due"),
            ("revision-pending", "revision-pending"),
        ] {
            let agreement: OfferAgreement = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(agreement.as_param(), param);
        }
        for (sent, param) in [
            ("newest", "newest"),
            ("oldest", "oldest"),
            ("name", "name"),
            ("start", "start"),
        ] {
            let sort: OfferSort = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(sort.as_param(), param);
        }
        // Every part of the answer about one person is one the registry reports.
        for section in OfferSection::ALL {
            assert!(
                LIST_OFFERS
                    .sections
                    .iter()
                    .any(|listed| listed.name == section.spec().name)
            );
        }
    }
}
