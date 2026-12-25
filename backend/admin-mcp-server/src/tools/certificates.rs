//! The Certificates page: `list_certificates`.
//!
//! Two things, and one call does one of them:
//!
//! - The list (`certificate.list`): the certificates that were issued, with the portal's own
//!   filters. A role without `interns.read` gets its rows with the person's application and
//!   intern record taken off, so what comes from those (email, batch, schedule) is decided here
//!   from `whoami`, said to be unavailable, and never shown as "none".
//! - One number (`certificate.verify`, with `verify_number`): what the public verification page
//!   answers for it. Any staff member may ask. The portal calls every certificate on record
//!   valid that is not a test certificate, whatever its status, so the status is said beside it.
//!
//! A certificate's number is public by design and is shown. The certificate's own id, the
//! intern record's id, who issued or revoked it, and anything of a file or an image are not
//! read.

use std::collections::BTreeMap;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    applications::{Schedule, SortDirection},
    common::{
        self, Answer, BatchBasis, NamedCount, Needs, Scope, Section, ToolError, ToolResult,
        ToolSpec, UNREADABLE, taken,
    },
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{Page, keep, shown},
    staff_api::{Call, StaffApiError},
};

/// The list of certificates. `certificate.list` needs `certificates.read`.
const CERTIFICATES: Section = Section {
    name: "certificates",
    needs: Needs::All(&["certificates.read"]),
    reads: &["certificate.list"],
};
/// What a row says about the person beyond the certificate itself: their email, batch and
/// schedule. `certificate.list` takes the application and the intern record off every row for
/// a role without `interns.read`, so whether they are there is decided here, from `whoami`.
const INTERN_DETAILS: Section = Section {
    name: "intern_details",
    needs: Needs::All(&["certificates.read", "interns.read"]),
    reads: &["certificate.list"],
};
/// The check of one number. The portal answers it for anyone, as its public page does.
const VERIFICATION: Section = Section {
    name: "verification",
    needs: Needs::AnyStaff,
    reads: &["certificate.verify"],
};

pub(crate) const LIST_CERTIFICATES: ToolSpec = ToolSpec {
    name: "list_certificates",
    sections: &[CERTIFICATES, INTERN_DETAILS, VERIFICATION],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&LIST_CERTIFICATES];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// `certificate.list` cuts a search to 120 characters before it uses it.
const SEARCH_MAX_CHARS: usize = 120;
const NAME_CHARS: usize = 120;
/// A certificate number: `OLENTRA-` and a 36-character id.
const NUMBER_CHARS: usize = 60;
/// How every certificate number starts.
const NUMBER_PREFIX: &str = "OLENTRA-";
/// The status the portal gives a certificate when it issues one.
const ISSUED: &str = "Issued";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    struct CertificateList {
        items: Vec<CertificateRow>,
        total: u64,
        counts: CertificateCounts,
    }
}

keep! {
    /// The breakdowns of the Certificates page. Statuses and roles are counted without the
    /// status filter, schedules without the status and the schedule.
    struct CertificateCounts {
        statuses: BTreeMap<String, u64>,
        /// By the id of the role.
        programs: BTreeMap<String, u64>,
        schedules: BTreeMap<String, u64>,
    }
}

keep! {
    /// One certificate as `certificate.list` sends it: the stored certificate with the person's
    /// application and intern record joined on. Its own id, the intern record's id, who issued
    /// or revoked it and anything of a file or an image are left out by not being here.
    struct CertificateRow {
        certificate_number: String,
        application_id: String,
        /// The name on the certificate.
        recipient: String,
        /// The role's name.
        program: String,
        program_id: String,
        issued_on: String,
        status: String,
        /// Not sent at all to a role without `interns.read`.
        application: Holder,
        /// Not sent at all to a role without `interns.read`.
        intern: InternRecord,
    }
}

keep! {
    /// What is read of the application joined to a certificate. Its name (the certificate has
    /// its own), role, college, status and avatar fields are not.
    struct Holder {
        email: String,
        schedule: String,
        batch: String,
    }
}

keep! {
    /// What is read of the intern record joined to a certificate.
    struct InternRecord {
        batch: String,
    }
}

keep! {
    /// `certificate.verify`: `{ valid: false }` for a number nobody has; a test certificate
    /// says `valid: false, test: true` with what is on it; any other certificate on record
    /// says `valid: true`, with its status beside it.
    struct Verdict {
        valid: bool,
        test: bool,
        certificate_number: String,
        recipient: String,
        program: String,
        issued_on: String,
        status: String,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// One certificate in a list. People are named by their application id everywhere.
    struct CertificateShown {
        number: String,
        application_id: String,
        /// The name on the certificate.
        name: String,
        email: String,
        /// The role's name.
        role: String,
        role_id: String,
        batch: String,
        schedule: String,
        issued_on: String,
        status: String,
    }
}

impl CertificateShown {
    /// Shapes one row. `with_intern_details` is whether the role may see what comes from the
    /// person's application and intern record: without it nothing of that is written.
    fn from_row(row: CertificateRow, with_intern_details: bool, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let id = |value: Option<String>| common::id_field(value, scrub);
        let holder = row.application.filter(|_| with_intern_details);
        let intern = row.intern.filter(|_| with_intern_details);
        let (email, schedule, application_batch) = match holder {
            Some(holder) => (holder.email, holder.schedule, holder.batch),
            None => (None, None, None),
        };
        // The intern's own batch (an admin can move an intern), else the application's: the
        // rule the portal filters this list by.
        let batch = text(intern.and_then(|intern| intern.batch), NAME_CHARS)
            .or_else(|| text(application_batch, NAME_CHARS));
        Self {
            number: text(row.certificate_number, NUMBER_CHARS),
            application_id: id(row.application_id),
            name: text(row.recipient, NAME_CHARS),
            email: common::email_field(email, scrub),
            role: text(row.program, NAME_CHARS),
            role_id: id(row.program_id),
            batch,
            schedule: text(schedule, 20),
            issued_on: text(row.issued_on, 30),
            status: text(row.status, 40),
        }
    }
}

/// The breakdowns of the Certificates page, each a list with the largest count first.
#[derive(Serialize)]
struct CountsShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    statuses: Option<Vec<NamedCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    roles: Option<Vec<RoleCount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedules: Option<Vec<NamedCount>>,
}

#[derive(Serialize)]
struct RoleCount {
    role_id: String,
    count: u64,
}

impl CountsShown {
    fn from_counts(counts: CertificateCounts, scrub: Scrub) -> Self {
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
        Self {
            statuses: named(counts.statuses),
            roles,
            schedules: named(counts.schedules),
        }
    }
}

/// What was listed, said back: the order is in force also when the caller named none.
#[derive(Serialize)]
struct FiltersShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role_id: Option<String>,
    sort_by: &'static str,
    sort_dir: &'static str,
}

shown! {
    /// What the portal says about one certificate number.
    struct VerificationShown {
        /// The number that was checked.
        number: String,
        /// Whether a certificate with this number is on record.
        found: bool,
        /// The portal's own verdict, as its public page gives it.
        valid: bool,
        test_certificate: bool,
        /// The name on the certificate.
        name: String,
        /// The role's name.
        role: String,
        issued_on: String,
        status: String,
        note: String,
    }
}

const NOT_FOUND_NOTE: &str = "No certificate has this number. A number is matched exactly, \
    capitals included: check it against the certificate.";
const TEST_NOTE: &str = "This certificate was issued to a test account while the internship \
    system was being tried out. It is not a valid certificate and was not earned by anyone.";
const STATUS_NOTE: &str = "The portal's check calls every certificate on record valid that is \
    not a test certificate, whatever its status. Read the status beside it.";

impl VerificationShown {
    /// `None` when the reply does not say whether the number is valid: that is not an answer.
    fn from_verdict(asked: &str, verdict: Verdict, scrub: Scrub) -> Option<Self> {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let valid = verdict.valid?;
        let test = verdict.test == Some(true);
        let number = text(verdict.certificate_number, NUMBER_CHARS)
            .or_else(|| text(Some(asked.to_owned()), NUMBER_CHARS));
        // The portal answers a number nobody has with nothing but `valid: false`.
        let on_record = valid || test || verdict.recipient.is_some();
        if !on_record {
            return Some(Self {
                number,
                found: Some(false),
                valid: Some(false),
                note: Some(NOT_FOUND_NOTE.to_owned()),
                ..Self::default()
            });
        }
        let status = text(verdict.status, 40);
        let note = if test {
            Some(TEST_NOTE)
        } else if valid && status.as_deref().is_some_and(|status| status != ISSUED) {
            Some(STATUS_NOTE)
        } else {
            None
        };
        Some(Self {
            number,
            found: Some(true),
            valid: Some(valid),
            test_certificate: test.then_some(true),
            name: text(verdict.recipient, NAME_CHARS),
            role: text(verdict.program, NAME_CHARS),
            issued_on: text(verdict.issued_on, 30),
            status,
            note: note.map(str::to_owned),
        })
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

/// Where a certificate stands. The portal only ever issues one as Issued; older rows can be
/// Revoked. `certificate.list` compares without regard to case; these are its own spellings.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum CertificateStatus {
    Issued,
    Revoked,
}

impl CertificateStatus {
    /// The status as the portal stores it, and as an answer says it back.
    pub const fn as_stored(self) -> &'static str {
        match self {
            Self::Issued => "Issued",
            Self::Revoked => "Revoked",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum CertificateSort {
    IssuedOn,
    Name,
    Role,
    Status,
    Number,
}

impl CertificateSort {
    const fn as_param(self) -> &'static str {
        match self {
            Self::IssuedOn => "issuedOn",
            Self::Name => "recipient",
            Self::Role => "program",
            Self::Status => "status",
            Self::Number => "certificateNumber",
        }
    }

    /// The order as an answer says it back.
    const fn as_argument(self) -> &'static str {
        match self {
            Self::IssuedOn => "issued_on",
            Self::Name => "name",
            Self::Role => "role",
            Self::Status => "status",
            Self::Number => "number",
        }
    }
}

/// The arguments of `list_certificates`. Every one is optional; the comments are what an AI
/// model reads. It has no `Debug`: a search can be a person's name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListCertificatesArgs {
    /// Text to look for in the name on the certificate, the certificate number, the role's
    /// name and the person's email (any part of them, upper or lower case). At most 120
    /// characters. With search and no batch, every batch is searched.
    #[serde(default)]
    #[schemars(with = "String")]
    pub search: Option<String>,
    /// Only certificates in this status. Left out: both. The portal issues every certificate
    /// as Issued; Revoked is on older rows only.
    #[serde(default)]
    #[schemars(with = "CertificateStatus")]
    pub status: Option<CertificateStatus>,
    /// Only certificates of this internship role: the role_id shown in the rows, for example
    /// software-engineer. Not the role's name.
    #[serde(default)]
    #[schemars(with = "String")]
    pub role_id: Option<String>,
    /// Only full-time or only part-time interns.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// The batch the intern is in, by its name (for example "Batch 1"), or "all" for every
    /// batch: the batch on their intern record, or their application's when the record has
    /// none. Left out: the current batch (the one new applications go to, which often has no
    /// certificates yet) when browsing, and every batch when search is given.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// What to sort by. Left out: issued_on. name is the name on the certificate, number the
    /// certificate number.
    #[serde(default)]
    #[schemars(with = "CertificateSort")]
    pub sort_by: Option<CertificateSort>,
    /// Sort direction. Left out: desc (newest or last first).
    #[serde(default)]
    #[schemars(with = "SortDirection")]
    pub sort_dir: Option<SortDirection>,
    /// Which page, from 1. Left out: 1.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100000))]
    pub page: Option<u32>,
    /// Rows per page, 1 to 50. Left out: 25.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 50))]
    pub page_size: Option<u32>,
    /// One certificate number to check, written in full as on the certificate: "OLENTRA-"
    /// followed by a 36-character id, for example
    /// OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d. The tool then answers only that check
    /// (found, valid, test certificate, and the name, role, day of issue and status on it) and
    /// takes no other argument. It needs no permission. To see whose certificate a number is,
    /// with their application_id, pass the number as search instead.
    #[serde(default)]
    #[schemars(with = "String")]
    pub verify_number: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const NARROW_BY: &str = "Narrow the list with status, role_id, schedule, batch or search.";

#[tool_router(router = tool_router_certificates, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "list_certificates",
        title = "Internship certificates, and whether a number is valid",
        description = "Certificates page: the internship certificates that were issued. Returns \
            one row per certificate (number, application_id, the name on it, role and role_id, \
            day of issue, status, and with interns.read the person's email, batch and \
            schedule), a page block with the total, counts per status, role and schedule, and \
            the filters applied. Use it for who has a certificate and whether one was issued \
            to a person: search looks in the name, the number, the role's name and the email. \
            With verify_number it instead checks one certificate number the way the public \
            verification page does and returns whether it is valid, a test certificate or \
            unknown, with the name, role and day on it. Batch is the intern's batch: without \
            batch it lists the current batch, which often has no certificates yet, or every \
            batch with search. It never returns file ids or image links. For who can be given \
            a certificate now, use list_interns with eligible_for_certificate. Needs the \
            certificates.read permission; checking a number needs none.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_certificates(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<ListCertificatesArgs>,
    ) -> CallToolResult {
        common::finished(certificates(&ctx, args).await)
    }
}

async fn certificates(ctx: &Ctx, args: ListCertificatesArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let role_id = common::plain_id_arg("role_id", args.role_id)?;
    let search = common::text_arg("search", args.search, SEARCH_MAX_CHARS)?;
    let verify_number = common::text_arg("verify_number", args.verify_number, NUMBER_CHARS)?;

    if let Some(number) = verify_number {
        if !is_a_certificate_number(&number) {
            return Err(ToolError::invalid(
                "verify_number must be one whole certificate number as printed on the \
                 certificate: \"OLENTRA-\" followed by a 36-character id, for example \
                 OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d. To look for a certificate by \
                 a part of its number, a name or an email, use search.",
            ));
        }
        // The check of one number is the whole answer: nothing narrows, orders or pages it.
        let given = [
            ("search", search.is_some()),
            ("status", args.status.is_some()),
            ("role_id", role_id.is_some()),
            ("schedule", args.schedule.is_some()),
            ("batch", batch.is_some()),
            ("sort_by", args.sort_by.is_some()),
            ("sort_dir", args.sort_dir.is_some()),
            ("page", args.page.is_some()),
            ("page_size", args.page_size.is_some()),
        ];
        if let Some((name, _)) = given.into_iter().find(|(_, given)| *given) {
            return Err(ToolError::invalid(format!(
                "verify_number checks one certificate number and takes no other argument: \
                 leave out {name}. To list certificates, leave out verify_number."
            )));
        }
        return verified(ctx, &number).await;
    }
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;
    let sort = args.sort_by.unwrap_or(CertificateSort::IssuedOn);
    let direction = match args.sort_dir.unwrap_or(SortDirection::Desc) {
        SortDirection::Asc => "asc",
        SortDirection::Desc => "desc",
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    if let Some(reason) = CERTIFICATES.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(CERTIFICATES.name, reason)
            .finish(ctx));
    }
    let details_refused = INTERN_DETAILS.refusal(&who);
    let with_intern_details = details_refused.is_none();

    let schedule = args.schedule.map(Schedule::as_stored);
    let mut scope = Scope::for_batch(ctx, &who, batch, search.is_some(), BatchBasis::Intern)
        .await?
        .with_schedule(schedule);

    let status = args.status.map(CertificateStatus::as_stored);
    let call = Call::new("certificate.list")
        .param("page", page)
        .param("pageSize", page_size)
        .param_if("batch", scope.batch())
        .param_if("schedule", schedule)
        .param_if("search", search.as_deref())
        .param_if("programId", role_id.as_deref())
        .param_if("status", status)
        .param("sortField", sort.as_param())
        .param("sortDirection", direction);

    let list = ctx
        .call::<CertificateList>(call)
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
            CERTIFICATES.name,
            rows.into_iter()
                .map(|row| CertificateShown::from_row(row, with_intern_details, scrub)),
            Page::new(page, page_size, total),
        )
        .section(
            "filters",
            FiltersShown {
                search: search.map(|search| scrub.text_cut(&search, SEARCH_MAX_CHARS)),
                status,
                role_id: role_id.map(|role_id| scrub.id(&role_id)),
                sort_by: sort.as_argument(),
                sort_dir: direction,
            },
        )
        .narrow_by(NARROW_BY);
    answer = match list.counts {
        Some(counts) => answer.section("counts", CountsShown::from_counts(counts, scrub)),
        // The list stands without its counts, but they are not passed off as zero.
        None => answer.failed("counts", &UNREADABLE),
    };
    if let Some(reason) = details_refused {
        answer = answer.unavailable(INTERN_DETAILS.name, reason);
    }
    Ok(answer.finish(ctx))
}

/// Whether `number` is shaped like the numbers the portal issues: `OLENTRA-` and a random id
/// written as 8, 4, 4, 4 and 12 hexadecimal digits with dashes between them.
///
/// The portal's own check before it looks a number up is wider (any 36 hexadecimal digits and
/// dashes, in either case). Whatever it lets through beyond this shape is a number no
/// certificate has, and saying so here is plainer than "not found".
fn is_a_certificate_number(number: &str) -> bool {
    let Some((prefix, id)) = number.split_at_checked(NUMBER_PREFIX.len()) else {
        return false;
    };
    prefix.eq_ignore_ascii_case(NUMBER_PREFIX)
        && id.len() == 36
        && id.bytes().enumerate().all(|(at, byte)| {
            if matches!(at, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

/// What the portal says about one certificate number.
async fn verified(ctx: &Ctx, number: &str) -> ToolResult {
    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let scope = Scope::without_batch(&who);
    if let Some(reason) = VERIFICATION.refusal(&who) {
        return Ok(Answer::new(scope)
            .unavailable(VERIFICATION.name, reason)
            .finish(ctx));
    }

    // One read, sent as a batch of one: a refusal of the read is then that part's answer. A
    // Test-mode key is refused every certificate that is not a test certificate.
    let calls = vec![Call::new("certificate.verify").param("number", number)];
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let verdict: Result<Verdict, StaffApiError> = taken(ctx, &mut replies, &mut sent).await;

    let scrub = Scrub::masking_phones();
    let answer = Answer::new(scope);
    Ok(match verdict {
        Ok(verdict) => match VerificationShown::from_verdict(number, verdict, scrub) {
            Some(shown) => answer.section(VERIFICATION.name, shown),
            None => answer.failed(VERIFICATION.name, &UNREADABLE),
        },
        Err(failure) => answer.failed(VERIFICATION.name, &failure),
    }
    .finish(ctx))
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

    const LIST: &str = include_str!("../../tests/fixtures/certificates__certificate_list.json");
    const VALID: &str = include_str!("../../tests/fixtures/certificates__certificate_verify.json");
    const TEST: &str =
        include_str!("../../tests/fixtures/certificates__certificate_verify_test.json");
    const NUMBER: &str = "OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<CertificateList>(LIST);
        shape::assert_tolerant::<Verdict>(VALID);
        shape::assert_tolerant::<Verdict>(TEST);
    }

    fn rows(with_intern_details: bool) -> Vec<Value> {
        let list: CertificateList = serde_json::from_str(LIST).unwrap();
        list.items
            .unwrap()
            .into_iter()
            .map(|row| {
                serde_json::to_value(CertificateShown::from_row(
                    row,
                    with_intern_details,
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
        let rows = rows(true);
        assert_eq!(
            keys(&rows[0]),
            [
                "application_id",
                "batch",
                "email",
                "issued_on",
                "name",
                "number",
                "role",
                "role_id",
                "schedule",
                "status"
            ]
        );
        assert_eq!(rows[0]["number"], NUMBER);
        let all = serde_json::to_string(&rows).unwrap();
        for never in [
            "CANARY",
            "CERT-",
            "INT-",
            "ACC-",
            "sig=",
            "media.example.com",
        ] {
            assert!(!all.contains(never), "{never}: {all}");
        }
    }

    #[test]
    fn the_batch_is_the_interns_own_and_the_applications_when_the_record_has_none() {
        let rows = rows(true);
        // Moved by an admin: the application still says Batch 2.
        assert_eq!(rows[0]["batch"], "Batch 1");
        // An intern record with an empty batch, and a certificate whose record is gone.
        assert_eq!(rows[1]["batch"], "Batch 1");
        assert_eq!(rows[2]["batch"], "Batch 1");
        assert_eq!(rows[2]["status"], "Revoked");
    }

    #[test]
    fn without_the_permission_nothing_is_said_about_the_person_beyond_the_certificate() {
        for row in rows(false) {
            assert_eq!(
                keys(&row),
                [
                    "application_id",
                    "issued_on",
                    "name",
                    "number",
                    "role",
                    "role_id",
                    "status"
                ]
            );
        }
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let row: CertificateRow = serde_json::from_value(json!({
            "certificateNumber": NUMBER,
            "recipient": "Kabir Das",
            "application": { "email": "" },
            "intern": "none"
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(CertificateShown::from_row(
                row,
                true,
                Scrub::masking_phones()
            ))
            .unwrap(),
            json!({ "number": NUMBER, "name": "Kabir Das" })
        );
        let counts: CertificateCounts = serde_json::from_value(json!({
            "statuses": { "Issued": 4 },
            "programs": { "software-engineer": 3, "product-design": 3, " ": 1 }
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(CountsShown::from_counts(counts, Scrub::masking_phones()))
                .unwrap(),
            json!({
                "statuses": [{ "name": "Issued", "count": 4 }],
                "roles": [
                    { "role_id": "product-design", "count": 3 },
                    { "role_id": "software-engineer", "count": 3 }
                ]
            }),
            "no schedules are not zero full-time and zero part-time"
        );
    }

    fn verification(verdict: Value) -> Option<Value> {
        let verdict: Verdict = serde_json::from_value(verdict).unwrap();
        VerificationShown::from_verdict(NUMBER, verdict, Scrub::masking_phones())
            .map(|shown| serde_json::to_value(shown).unwrap())
    }

    #[test]
    fn a_verdict_is_passed_on_as_the_portal_gives_it_with_what_it_means() {
        // A certificate on record.
        assert_eq!(
            verification(serde_json::from_str(VALID).unwrap()),
            Some(json!({
                "number": NUMBER,
                "found": true,
                "valid": true,
                "name": "Kabir Das (call [phone removed])",
                "role": "Software Engineer Intern, kickoff [link removed]",
                "issued_on": "2026-12-20",
                "status": "Issued"
            }))
        );
        // A test certificate: on record, and never valid.
        assert_eq!(
            verification(serde_json::from_str(TEST).unwrap()),
            Some(json!({
                "number": "OLENTRA-9f8e7d6c-5b4a-4321-8fed-cba987654321",
                "found": true,
                "valid": false,
                "test_certificate": true,
                "name": "Test Intern One",
                "role": "Software Engineer Intern",
                "issued_on": "2026-12-22",
                "note": TEST_NOTE
            }))
        );
        // A number nobody has: the number that was asked for, and that it was not found.
        assert_eq!(
            verification(json!({ "valid": false })),
            Some(json!({
                "number": NUMBER,
                "found": false,
                "valid": false,
                "note": NOT_FOUND_NOTE
            }))
        );
        // The portal calls a revoked certificate valid. Both are said, and what that means.
        let mut revoked: Value = serde_json::from_str(VALID).unwrap();
        revoked["status"] = json!("Revoked");
        let shown = verification(revoked).unwrap();
        assert_eq!(shown["valid"], true);
        assert_eq!(shown["status"], "Revoked");
        assert_eq!(shown["note"], STATUS_NOTE);
        // A reply that does not say whether the number is valid is no verdict at all.
        assert_eq!(verification(json!({})), None);
        assert_eq!(
            verification(json!({ "valid": "yes", "recipient": "Kabir Das" })),
            None
        );
    }

    #[test]
    fn a_certificate_number_has_the_shape_the_portal_checks() {
        for number in [
            NUMBER,
            "OLENTRA-9F8E7D6C-5B4A-4321-8FED-CBA987654321",
            "olentra-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
            "OLENTRA-98765432-1234-4234-8234-987654321098",
        ] {
            assert!(is_a_certificate_number(number), "{number}");
        }
        for not_one in [
            "",
            "OLENTRA-",
            "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
            "OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5",
            "OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d0",
            "OLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5g",
            // What the portal's wider check lets through, and no certificate has.
            "OLENTRA-000000000000000000000000000000000000",
            "OLENTRA-1a2b3c4d5-e6f-4a7b-8c9d-0e1f2a3b4c5d",
            "OLENTRA-------------------------------------",
            "OLENTRA 1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
            "CERT-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d000",
            "OL-0b1e2f3a-4567-4901-a345-678901234567",
            "Kabir Das",
            "ÖLENTRA-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5",
        ] {
            assert!(!is_a_certificate_number(not_one), "{not_one}");
        }
    }

    #[test]
    fn every_status_and_sort_is_spelled_as_the_portal_reads_it() {
        for (sent, stored) in [("Issued", "Issued"), ("Revoked", "Revoked")] {
            let status: CertificateStatus = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(status.as_stored(), stored);
        }
        for wrong in ["issued", "REVOKED", "Valid", ""] {
            assert!(
                serde_json::from_value::<CertificateStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (sent, param) in [
            ("issued_on", "issuedOn"),
            ("name", "recipient"),
            ("role", "program"),
            ("status", "status"),
            ("number", "certificateNumber"),
        ] {
            let sort: CertificateSort = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(sort.as_param(), param);
            assert_eq!(sort.as_argument(), sent);
        }
    }
}
