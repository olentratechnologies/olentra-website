//! The Interns page: `list_interns`.
//!
//! One read, `intern.list`, with its own filters. Two things it cannot do are done here: it has
//! no filter by mentor, so that one reads the scope page by page and filters the rows; and a
//! role without `projects.read` gets rows with their projects taken off, which must be said and
//! not shown as "no projects".

use std::collections::BTreeMap;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    applications::{Schedule, SortDirection},
    common::{
        self, Answer, BatchBasis, NamedCount, Needs, Scope, Section, ToolError, ToolResult,
        ToolSpec,
    },
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{Page, keep, shown},
    staff_api::{Call, StaffApiError},
};

/// The list of interns. `intern.list` needs `interns.read`.
const INTERNS: Section = Section {
    name: "interns",
    needs: Needs::All(&["interns.read"]),
    reads: &["intern.list"],
};
/// Each intern's projects. `intern.list` takes them off every row for a role without
/// `projects.read`, so whether they are there is decided here, from `whoami`.
const PROJECTS: Section = Section {
    name: "projects",
    needs: Needs::All(&["projects.read"]),
    reads: &["intern.list"],
};

pub(crate) const LIST_INTERNS: ToolSpec = ToolSpec {
    name: "list_interns",
    sections: &[INTERNS, PROJECTS],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&LIST_INTERNS];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// `intern.list` cuts a search to 120 characters before it uses it.
const SEARCH_MAX_CHARS: usize = 120;
const MENTOR_MAX_CHARS: usize = 120;
/// How many projects a row shows.
const PROJECTS_SHOWN: usize = 5;
/// Looking for a mentor's interns reads the scope in pages of this size, the largest there is,
const SCAN_PAGE_SIZE: u64 = 100;
/// and at most this many of them. Beyond that the answer says that it is not complete.
const SCAN_PAGES: u64 = 5;

// ---------------------------------------------------------------------------------------------
// What is read of an intern
// ---------------------------------------------------------------------------------------------

keep! {
    struct InternList {
        items: Vec<InternRow>,
        total: u64,
        counts: InternCounts,
    }
}

keep! {
    struct InternCounts {
        /// By status, over every filter of the request but the status itself.
        statuses: BTreeMap<String, u64>,
    }
}

keep! {
    /// One intern as `intern.list` sends it: the stored intern record with the person's
    /// application and their projects joined on. The record's own id, the mentor's account id,
    /// who paused the internship and why, the reason for a leave, and everything the profile
    /// permission adds to the application (bio, skills, links, AI score) are left out by not
    /// being here.
    struct InternRow {
        application_id: String,
        /// The batch on the intern's record: the one they joined in, or were moved to.
        batch: String,
        status: String,
        joined_on: String,
        start_on: String,
        end_on: String,
        completed_on: String,
        mentor_name: String,
        standing: Standing,
        application: Person,
        /// Not sent at all to a role without `projects.read`.
        projects: Vec<ProjectRow>,
    }
}

keep! {
    struct Standing {
        /// How many warnings are active: 0 to 3.
        level: u64,
        paused_at: String,
        /// The last day of an approved leave.
        excused_until: String,
    }
}

keep! {
    struct Person {
        name: String,
        email: String,
        /// The role's name.
        program: String,
        program_id: String,
        schedule: String,
    }
}

keep! {
    struct ProjectRow {
        id: String,
        name: String,
        status: String,
    }
}

// ---------------------------------------------------------------------------------------------
// What a list shows of an intern
// ---------------------------------------------------------------------------------------------

shown! {
    /// One intern in a list. People are named by their application id everywhere, so that is
    /// the id here too.
    struct InternShown {
        application_id: String,
        name: String,
        email: String,
        /// The role's name.
        role: String,
        role_id: String,
        batch: String,
        schedule: String,
        status: String,
        joined_on: String,
        start_on: String,
        end_on: String,
        completed_on: String,
        mentor: String,
        /// How many warnings are active.
        standing_level: u64,
        paused_at: String,
        excused_until: String,
        projects: Vec<ProjectShown>,
        /// How many projects the intern is on in all.
        project_count: usize,
    }
}

shown! {
    struct ProjectShown {
        project_id: String,
        name: String,
        status: String,
    }
}

impl InternShown {
    /// Shapes one row. `with_projects` is whether the role may see projects at all: without it
    /// nothing about projects is written, not even "none".
    fn from_row(row: InternRow, with_projects: bool, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let id = |value: Option<String>| common::id_field(value, scrub);
        let person = row.application.unwrap_or_default();
        let standing = row.standing.unwrap_or_default();
        let projects = row.projects.filter(|_| with_projects);
        Self {
            application_id: id(row.application_id),
            name: text(person.name, 120),
            email: common::email_field(person.email, scrub),
            role: text(person.program, 120),
            role_id: id(person.program_id),
            batch: text(row.batch, 120),
            schedule: text(person.schedule, 20),
            status: text(row.status, 40),
            joined_on: text(row.joined_on, 30),
            start_on: text(row.start_on, 30),
            end_on: text(row.end_on, 30),
            completed_on: text(row.completed_on, 30),
            mentor: text(row.mentor_name, 120),
            standing_level: standing.level,
            paused_at: text(standing.paused_at, 40),
            excused_until: text(standing.excused_until, 40),
            project_count: projects.as_ref().map(Vec::len),
            projects: projects.map(|projects| {
                projects
                    .into_iter()
                    .take(PROJECTS_SHOWN)
                    .map(|project| ProjectShown {
                        project_id: id(project.id),
                        name: text(project.name, 120),
                        status: text(project.status, 40),
                    })
                    .collect()
            }),
        }
    }
}

/// What was listed, said back: the status is in force also when the caller named none.
#[derive(Serialize)]
struct FiltersShown {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    eligible_for_certificate: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mentor: Option<MentorShown>,
}

/// How the interns of one mentor were found.
#[derive(Serialize)]
struct MentorShown {
    /// The text that was looked for in the mentor's name.
    name_contains: String,
    /// How many interns of the scope were read and compared.
    interns_checked: u64,
    /// `false` when the scope holds more interns than were checked.
    complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    interns_in_scope: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

#[derive(Serialize)]
struct CountsShown {
    statuses: Vec<NamedCount>,
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

/// Where an internship stands. `intern.list` compares without regard to case; these are the
/// portal's own spellings.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum InternStatus {
    Active,
    Paused,
    Completed,
    Dropped,
    #[serde(rename = "all")]
    All,
}

impl InternStatus {
    /// The status as the portal stores it, and as an answer says it back.
    pub const fn as_stored(self) -> &'static str {
        match self {
            Self::Active => "Active",
            Self::Paused => "Paused",
            Self::Completed => "Completed",
            Self::Dropped => "Dropped",
            Self::All => "all",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum InternSort {
    Name,
    Email,
    Role,
    Batch,
    Project,
    Status,
    JoinedOn,
}

impl InternSort {
    const fn as_param(self) -> &'static str {
        match self {
            Self::Name => "name",
            Self::Email => "email",
            Self::Role => "program",
            Self::Batch => "batch",
            Self::Project => "project",
            Self::Status => "status",
            Self::JoinedOn => "joinedOn",
        }
    }
}

/// The arguments of `list_interns`. Every one is optional; the comments are what an AI model
/// reads. It has no `Debug`: a search can be a person's name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListInternsArgs {
    /// Only interns in this status, or "all" for every status. Left out: Active.
    #[serde(default)]
    #[schemars(with = "InternStatus")]
    pub status: Option<InternStatus>,
    /// The batch the interns are in now, by its name (for example "Batch 2"), or "all" for every
    /// batch. Left out: the current batch (the one new applications go to, which may have no
    /// interns yet) when browsing, and every batch when search or mentor is given.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// Only full-time or only part-time interns.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// Only interns of this internship role: the role_id shown in the rows, for example
    /// software-engineer. Not the role's name.
    #[serde(default)]
    #[schemars(with = "String")]
    pub role_id: Option<String>,
    /// Text to look for in the intern's name and email, the role's name, the batch, the status
    /// and the names of their projects (any part of them, upper or lower case). At most 120
    /// characters. With search and no batch, every batch is searched.
    #[serde(default)]
    #[schemars(with = "String")]
    pub search: Option<String>,
    /// Only interns whose mentor's name contains this text, for example "meera" (upper or lower
    /// case). With mentor and no batch, every batch is looked in. The interns of the scope are
    /// read and compared here, up to 500 of them; the answer says when that was not all of
    /// them, and batch narrows it.
    #[serde(default)]
    #[schemars(with = "String")]
    pub mentor: Option<String>,
    /// true: only interns who can be given a certificate now: they have completed, have no
    /// certificate yet and no required work outstanding. Cannot be false. status must then be
    /// Completed or left out.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub eligible_for_certificate: Option<bool>,
    /// What to sort by. Left out: name.
    #[serde(default)]
    #[schemars(with = "InternSort")]
    pub sort_by: Option<InternSort>,
    /// Sort direction. Left out: asc (A to Z, earliest first).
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
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const NARROW_BY: &str = "Narrow the list with status, batch, role_id, schedule or search.";

#[tool_router(router = tool_router_interns, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "list_interns",
        title = "List interns",
        description = "Interns page: lists interns. Returns one row per intern (application_id, \
            name, email, role and role_id, batch, schedule, status, joined, start and end days, \
            mentor, standing_level (active warnings), paused_at, excused_until (approved leave), \
            first 5 projects and project_count), a page block with the total, the filters \
            applied, and counts per status. Use it to find an intern and the application_id \
            other tools take, and for who is active in a batch, who is paused or has completed, \
            which interns a mentor has (mentor), and who can be given a certificate now \
            (eligible_for_certificate). Without status it lists Active interns only. Batch means \
            the batch an intern is in now: without batch it lists the current batch, and with \
            search or mentor it looks in every batch. A mentor sees only their own interns. \
            Projects need projects.read. It never returns phone numbers, pause or leave reasons, \
            bios or profile links, and does not answer who has no project or too little work. \
            Needs the interns.read permission.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_interns(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<ListInternsArgs>,
    ) -> CallToolResult {
        common::finished(list(&ctx, args).await)
    }
}

async fn list(ctx: &Ctx, args: ListInternsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let role_id = common::plain_id_arg("role_id", args.role_id)?;
    let search = common::text_arg("search", args.search, SEARCH_MAX_CHARS)?;
    let mentor = common::text_arg("mentor", args.mentor, MENTOR_MAX_CHARS)?;
    let eligible = common::only_true(
        "eligible_for_certificate",
        args.eligible_for_certificate,
        "it lists only interns who can be given a certificate now",
    )?;
    let status = match (args.status, eligible) {
        // The staff API lists only completed interns as eligible, whatever status it is sent.
        (None | Some(InternStatus::Completed), true) => InternStatus::Completed,
        (Some(_), true) => {
            return Err(ToolError::invalid(
                "eligible_for_certificate lists interns who have completed their internship, so \
                 status can only be Completed or left out.",
            ));
        }
        (status, false) => status.unwrap_or(InternStatus::Active),
    };
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    if let Some(reason) = INTERNS.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(INTERNS.name, reason)
            .finish(ctx));
    }
    let projects_refused = PROJECTS.refusal(&who);
    let with_projects = projects_refused.is_none();

    let schedule = args.schedule.map(Schedule::as_stored);
    // A mentor's name is a way of looking people up, like a search: without a batch it is
    // looked for in every batch. The current batch is the one new applications go to and often
    // has no interns yet, so "which interns does Meera mentor" would find nobody there.
    let looking_up = search.is_some() || mentor.is_some();
    let mut scope = Scope::for_batch(ctx, &who, batch, looking_up, BatchBasis::Intern)
        .await?
        .with_schedule(schedule);

    // Everything the staff API filters by itself. The status and the page are added below,
    // because looking for a mentor's interns reads the scope without them.
    let sort_field = args.sort_by.unwrap_or(InternSort::Name).as_param();
    let sort_direction = match args.sort_dir.unwrap_or(SortDirection::Asc) {
        SortDirection::Asc => "asc",
        SortDirection::Desc => "desc",
    };
    let in_scope = Call::new("intern.list")
        .param_if("batch", scope.batch())
        .param_if("schedule", schedule)
        .param_if("programId", role_id)
        .param_if("search", search)
        .param_if("eligible", eligible.then_some(true))
        .param("sortField", sort_field)
        .param("sortDirection", sort_direction);
    let page_of = |call: &Call, page: u64, page_size: u64| {
        call.clone()
            .param("page", page)
            .param("pageSize", page_size)
    };
    let too_large = |failure: StaffApiError| {
        let too_large = failure.code() == "RESPONSE_TOO_LARGE";
        let error = ToolError::from(failure);
        if too_large {
            error.and("Ask for a smaller page_size.").and(NARROW_BY)
        } else {
            error
        }
    };

    let scrub = Scrub::masking_phones();
    let (rows, total, counts, mentor_shown) = match mentor {
        None => {
            let call = page_of(&in_scope, page, page_size).param_if(
                "status",
                (status != InternStatus::All).then_some(status.as_stored()),
            );
            let list = ctx.call::<InternList>(call).await.map_err(too_large)?.data;
            let rows = common::required(list.items)?;
            let total = common::required(list.total)?;
            let counts = list.counts.and_then(|counts| counts.statuses);
            (rows, total, counts, None)
        }
        Some(mentor) => {
            let found = of_mentor(ctx, &in_scope, &mentor, page_of, too_large).await?;
            let wanted = |row: &InternRow| {
                status == InternStatus::All
                    || row
                        .status
                        .as_deref()
                        .is_some_and(|found| found.trim().eq_ignore_ascii_case(status.as_stored()))
            };
            let matching: Vec<InternRow> = found.rows.into_iter().filter(wanted).collect();
            let total = u64::try_from(matching.len()).unwrap_or(u64::MAX);
            let skip = usize::try_from(page.saturating_sub(1).saturating_mul(page_size))
                .unwrap_or(usize::MAX);
            let take = usize::try_from(page_size).unwrap_or(usize::MAX);
            let rows = matching.into_iter().skip(skip).take(take).collect();
            let shown = MentorShown {
                name_contains: scrub.text_cut(&mentor, MENTOR_MAX_CHARS),
                interns_checked: found.checked,
                complete: found.checked >= found.in_scope,
                interns_in_scope: (found.checked < found.in_scope).then_some(found.in_scope),
                note: (found.checked < found.in_scope).then(|| {
                    format!(
                        "Only the first {} of the {} interns in this scope were checked for \
                         this mentor, so the list and the counts may miss some of their \
                         interns. Narrow the scope with batch, role_id, schedule or search.",
                        found.checked, found.in_scope
                    )
                }),
            };
            (rows, total, Some(found.statuses), Some(shown))
        }
    };
    if total == 0 {
        scope.nothing_found(ctx).await?;
    }

    let mut answer = Answer::new(scope)
        .rows(
            INTERNS.name,
            rows.into_iter()
                .map(|row| InternShown::from_row(row, with_projects, scrub)),
            Page::new(page, page_size, total),
        )
        .section(
            "filters",
            FiltersShown {
                status: status.as_stored(),
                eligible_for_certificate: eligible.then_some(true),
                mentor: mentor_shown,
            },
        )
        .narrow_by(NARROW_BY);
    answer = match counts {
        Some(statuses) => answer.section(
            "counts",
            CountsShown {
                statuses: common::named_counts(statuses, scrub),
            },
        ),
        // The list stands without its counts, but they are not passed off as zero.
        None => answer.failed("counts", &StaffApiError::Unreadable { status: 200 }),
    };
    if let Some(reason) = projects_refused {
        answer = answer.unavailable(PROJECTS.name, reason);
    }
    Ok(answer.finish(ctx))
}

/// The interns of one mentor among those in scope.
struct OfMentor {
    /// In the order the staff API sorted them.
    rows: Vec<InternRow>,
    /// How many of them have each status.
    statuses: BTreeMap<String, u64>,
    /// How many interns of the scope were read and compared.
    checked: u64,
    /// How many interns the scope holds.
    in_scope: u64,
}

/// Reads the scope in pages of 100, the first on its own and the others in one batch, and keeps
/// the interns whose mentor's name contains `mentor`. The staff API has no such filter. At most
/// [`SCAN_PAGES`] pages are read; `checked < in_scope` says that more were there.
async fn of_mentor(
    ctx: &Ctx,
    in_scope: &Call,
    mentor: &str,
    page_of: impl Fn(&Call, u64, u64) -> Call,
    too_large: impl Fn(StaffApiError) -> ToolError,
) -> Result<OfMentor, ToolError> {
    let first = ctx
        .call::<InternList>(page_of(in_scope, 1, SCAN_PAGE_SIZE))
        .await
        .map_err(&too_large)?
        .data;
    let mut read = common::required(first.items)?;
    let in_scope_total = common::required(first.total)?;

    let pages = in_scope_total.div_ceil(SCAN_PAGE_SIZE).min(SCAN_PAGES);
    if pages > 1 {
        let calls = (2..=pages)
            .map(|page| page_of(in_scope, page, SCAN_PAGE_SIZE))
            .collect();
        let mut replies = ctx.batch(calls).await.map_err(&too_large)?;
        for page in 2..=pages {
            let more = match replies.take::<InternList>() {
                Ok(reply) => reply.data,
                // The pages of one batch have to fit one answer of the staff API together. A
                // page that no longer did is refused in its place, to be asked for on its own.
                Err(failure) if failure.code() == "RESPONSE_TOO_LARGE" => {
                    ctx.call::<InternList>(page_of(in_scope, page, SCAN_PAGE_SIZE))
                        .await
                        .map_err(&too_large)?
                        .data
                }
                Err(failure) => return Err(too_large(failure)),
            };
            read.extend(common::required(more.items)?);
        }
    }

    let checked = u64::try_from(read.len()).unwrap_or(u64::MAX);
    let wanted = mentor.to_lowercase();
    let rows: Vec<InternRow> = read
        .into_iter()
        .filter(|row| {
            row.mentor_name
                .as_deref()
                .is_some_and(|name| name.to_lowercase().contains(&wanted))
        })
        .collect();
    let mut statuses = BTreeMap::new();
    for status in rows.iter().filter_map(|row| row.status.as_deref()) {
        *statuses.entry(status.trim().to_owned()).or_insert(0) += 1;
    }
    Ok(OfMentor {
        rows,
        statuses,
        // The scope can be smaller than what the first page promised by the time the last page
        // is read; what was read is what was checked.
        checked,
        in_scope: in_scope_total.max(checked),
    })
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

    const FIXTURE: &str = include_str!("../../tests/fixtures/intern_list.json");

    #[test]
    fn the_keep_list_reads_whatever_it_is_sent() {
        shape::assert_tolerant::<InternList>(FIXTURE);
    }

    fn first_row() -> InternRow {
        let list: InternList = serde_json::from_str(FIXTURE).unwrap();
        list.items.unwrap().into_iter().next().unwrap()
    }

    #[test]
    fn a_row_keeps_what_a_list_shows_and_nothing_else() {
        let shown = serde_json::to_value(InternShown::from_row(
            first_row(),
            true,
            Scrub::masking_phones(),
        ))
        .unwrap();
        let mut names: Vec<&str> = shown
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        names.sort_unstable();
        assert_eq!(
            names,
            [
                "application_id",
                "batch",
                "email",
                "end_on",
                "joined_on",
                "mentor",
                "name",
                "project_count",
                "projects",
                "role",
                "role_id",
                "schedule",
                "standing_level",
                "start_on",
                "status",
            ]
        );
        assert_eq!(shown["projects"].as_array().unwrap().len(), PROJECTS_SHOWN);
        assert_eq!(shown["project_count"], 7);
    }

    #[test]
    fn without_the_permission_nothing_is_said_about_projects() {
        let shown = serde_json::to_value(InternShown::from_row(
            first_row(),
            false,
            Scrub::masking_phones(),
        ))
        .unwrap();
        assert!(shown.get("projects").is_none(), "{shown}");
        assert!(shown.get("project_count").is_none(), "{shown}");
        assert_eq!(shown["name"], "Asha Verma");
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let row: InternRow = serde_json::from_value(json!({
            "applicationId": "OL-1",
            "status": "Active",
            "application": { "name": "Asha Verma" },
            "mentorName": ""
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(InternShown::from_row(row, true, Scrub::masking_phones()))
                .unwrap(),
            json!({ "application_id": "OL-1", "name": "Asha Verma", "status": "Active" }),
            "no standing, no mentor and no projects are not zero, nobody and none"
        );
        // An intern who is on no project was sent an empty list, and that is said.
        let row: InternRow =
            serde_json::from_value(json!({ "applicationId": "OL-1", "projects": [] })).unwrap();
        assert_eq!(
            serde_json::to_value(InternShown::from_row(row, true, Scrub::masking_phones()))
                .unwrap(),
            json!({ "application_id": "OL-1", "projects": [], "project_count": 0 })
        );
    }

    #[test]
    fn every_status_and_sort_is_spelled_as_the_portal_reads_it() {
        for (sent, stored) in [
            ("Active", "Active"),
            ("Paused", "Paused"),
            ("Completed", "Completed"),
            ("Dropped", "Dropped"),
            ("all", "all"),
        ] {
            let status: InternStatus = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(status.as_stored(), stored);
        }
        for wrong in ["active", "All", "Finished", ""] {
            assert!(
                serde_json::from_value::<InternStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (sent, param) in [
            ("name", "name"),
            ("email", "email"),
            ("role", "program"),
            ("batch", "batch"),
            ("project", "project"),
            ("status", "status"),
            ("joined_on", "joinedOn"),
        ] {
            let sort: InternSort = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(sort.as_param(), param);
        }
    }
}
