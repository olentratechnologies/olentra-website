//! The Assign tab of the Project library page: `find_interns_needing_work`.
//!
//! "Needs work" means three different things in the portal, and they give three different
//! lists. The caller picks one with `need`, and every answer says back which one it was:
//!
//! - `no_active_project` and `low_workload` are the Assign tab's own two filters. One read,
//!   `assignment.suggest`, lists the interns page by page, each with the library project the
//!   portal would suggest and its reasons.
//! - `no_open_tasks` is the list under the standing strip of the Interns page, from
//!   `warnings.overview`. That read knows nothing of the library, so the scope's interns are
//!   matched with a second read (`assignment.suggest` for everyone, 100 at a time) sent in the
//!   same batch, and the two are joined here by application id.
//!
//! `assignment.suggest` only suggests: it is read with the params the staff API allows, and
//! nothing here assigns, approves or dismisses anything.

use std::collections::BTreeMap;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    common::{
        self, Answer, BatchBasis, NamedCount, Needs, Read, Scope, Section, ToolError, ToolResult,
        ToolSpec, UNREADABLE, taken,
    },
    standing_support::{more_than, paged},
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{Nullable, Page, keep, shown},
    staff_api::{BatchReplies, Call, StaffApiError, WhoAmI},
};

// What each value of `need` needs from the role, under the name the value has. `whoami` reports
// them by these names; in an answer the list is always under `interns`.
const NO_ACTIVE_PROJECT: Section = Section {
    name: "no_active_project",
    needs: Needs::All(&["projects.read", "interns.read"]),
    reads: &["assignment.suggest"],
};
const LOW_WORKLOAD: Section = Section {
    name: "low_workload",
    needs: Needs::All(&["projects.read", "interns.read"]),
    reads: &["assignment.suggest"],
};
const NO_OPEN_TASKS: Section = Section {
    name: "no_open_tasks",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.overview"],
};
/// The library project beside each intern of the `no_open_tasks` list. The list itself does
/// not need it, so a role that may not see projects still gets the list.
const LIBRARY_MATCH: Section = Section {
    name: "library_match",
    needs: Needs::All(&["projects.read", "interns.read"]),
    reads: &["assignment.suggest"],
};

pub(crate) const FIND_INTERNS_NEEDING_WORK: ToolSpec = ToolSpec {
    name: "find_interns_needing_work",
    sections: &[
        NO_ACTIVE_PROJECT,
        LOW_WORKLOAD,
        NO_OPEN_TASKS,
        LIBRARY_MATCH,
    ],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&FIND_INTERNS_NEEDING_WORK];

/// The key of the list in every answer.
const ROWS: &str = "interns";

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// The most points a match can get: 50 for required skills, 15 for the others, 15 for a light
/// workload, 10 for fitting the time left and 10 for a project that was not used much yet.
const MATCH_SCORE_OUT_OF: u64 = 100;
/// How many skills a row shows.
const SKILLS_SHOWN: usize = 8;
/// How many of the portal's reasons for a match are shown. It writes seven at most.
const REASONS_SHOWN: usize = 8;
const REASON_CHARS: usize = 200;
const GAP_SKILLS_SHOWN: usize = 5;
const GAP_REASONS_SHOWN: usize = 4;
/// `warnings.overview` lists at most this many interns without open tasks; its count is of all.
const OVERVIEW_ROWS: usize = 200;
/// Matching the interns of the `no_open_tasks` list reads the scope in pages of this size, the
/// largest there is,
const MATCH_PAGE_SIZE: u64 = 100;
/// and at most this many of them. Beyond that the answer says that it is not complete.
const MATCH_PAGES: u64 = 5;
/// How a reason ends that names skills the portal took from the person's resume. Resume
/// content is not passed on, so such a reason is left out, and the two that name the same
/// skills among others are left without names: see [`without_resume_skills`].
const FROM_RESUME: &str = " from resume";
const MATCHES: &str = "Matches ";
const ALSO: &str = "Also ";

const NARROW_BY: &str = "Narrow the list with batch or role_id, or ask for a smaller page_size.";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// One page of `assignment.suggest` for interns.
    struct Suggestions {
        total: u64,
        library: Library,
        items: Vec<SuggestRow>,
        gaps: Gaps,
    }
}

keep! {
    struct Library {
        approved: u64,
        solo: u64,
    }
}

keep! {
    /// One intern with the library project the portal suggests. The skills it took from their
    /// resume (`resumeSkills`) are left out by not being here.
    struct SuggestRow {
        application_id: String,
        name: String,
        batch: String,
        schedule: String,
        program_id: String,
        skills: Vec<Skill>,
        open_tasks: u64,
        has_active_project: bool,
        start_on: String,
        end_on: String,
        needs_work: bool,
        /// `null` when no project fits; `no_match` then says why.
        suggestion: Nullable<Match>,
        alternatives: Vec<Match>,
        no_match: String,
    }
}

keep! {
    struct Skill {
        name: String,
    }
}

keep! {
    struct Match {
        library_id: String,
        title: String,
        score: u64,
        reasons: Vec<String>,
        dates: Dates,
    }
}

keep! {
    /// When the project would run. The due days of its single tasks are left out by not being
    /// here.
    struct Dates {
        start: String,
        due_on: String,
        shortened: bool,
    }
}

keep! {
    struct Gaps {
        count: u64,
        skills: Vec<GapSkill>,
        reasons: Vec<GapReason>,
    }
}

keep! {
    struct GapSkill {
        name: String,
        count: u64,
    }
}

keep! {
    struct GapReason {
        reason: String,
        count: u64,
    }
}

keep! {
    /// `warnings.overview`, as far as this tool reads it: who has no open tasks.
    struct Overview {
        counts: Counts,
        no_work: Vec<PersonRow>,
    }
}

keep! {
    struct Counts {
        no_work: u64,
    }
}

keep! {
    struct PersonRow {
        application_id: String,
        name: String,
        email: String,
        program: String,
        program_id: String,
        schedule: String,
        mentor_name: String,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// One intern who needs work. `assignment.suggest` knows no email address and no role name,
    /// `warnings.overview` no batch, skills or tasks: each field is there when its read gave it.
    struct InternShown {
        application_id: String,
        name: String,
        email: String,
        /// The role's name.
        role: String,
        role_id: String,
        batch: String,
        schedule: String,
        mentor: String,
        /// Tasks that are not approved yet, also those handed in and waiting for review.
        open_tasks: u64,
        has_active_project: bool,
        start_on: String,
        end_on: String,
        skills: Vec<String>,
        more_skills: usize,
        /// The portal's own check for giving someone a project automatically.
        ready_for_project: bool,
        best_match: MatchShown,
        other_matches: usize,
        no_match: String,
    }
}

shown! {
    /// The library project the portal suggests for one intern, and why.
    struct MatchShown {
        library_project_id: String,
        title: String,
        match_score: u64,
        why: Vec<String>,
        start_on: String,
        due_on: String,
        shortened: bool,
    }
}

/// What was listed, said back.
#[derive(Serialize)]
struct FiltersShown {
    need: &'static str,
    /// What that need means, exactly.
    need_means: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    role_id: Option<String>,
    /// `false` when the portal listed only a part of the interns who belong here. Left out
    /// when that cannot be told, and for a need whose list the staff API pages itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    complete: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interns_in_scope: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

shown! {
    struct LibraryShown {
        approved_projects: u64,
        approved_solo_projects: u64,
    }
}

shown! {
    /// The interns of the whole list (not only of this page) for whom no project fits.
    struct GapsShown {
        interns: u64,
        their_skills: Vec<NamedCount>,
        reasons: Vec<GapReasonShown>,
    }
}

#[derive(Serialize)]
struct GapReasonShown {
    reason: String,
    count: u64,
}

/// How the interns of the `no_open_tasks` list were matched with the library.
#[derive(Serialize)]
struct MatchedShown {
    /// How many interns of the scope the library was matched for.
    interns_matched: u64,
    complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    interns_in_scope: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// What "needs work" means. (Not a doc comment: it would be served to the client.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum Need {
    NoActiveProject,
    LowWorkload,
    NoOpenTasks,
}

impl Need {
    const fn spec(self) -> &'static Section {
        match self {
            Self::NoActiveProject => &NO_ACTIVE_PROJECT,
            Self::LowWorkload => &LOW_WORKLOAD,
            Self::NoOpenTasks => &NO_OPEN_TASKS,
        }
    }

    /// What the need means, said back in every answer.
    const fn means(self) -> &'static str {
        match self {
            Self::NoActiveProject => {
                "Active interns with no active project: they are on no unfinished project \
                 where they still have a task that is not approved (or no task yet), and no \
                 library project is being set up for them."
            }
            Self::LowWorkload => {
                "Active interns with 2 or fewer tasks that are not approved yet, whatever \
                 projects they are on."
            }
            Self::NoOpenTasks => {
                "Active interns whose internship has started and who have no task in Todo, In \
                 progress or Changes requested. Work that was handed in and waits for review \
                 does not count as open here, though open_tasks counts it."
            }
        }
    }
}

/// The arguments of `find_interns_needing_work`. Every one is optional.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct NeedingWorkArgs {
    /// Which interns to list. Left out: no_active_project. no_active_project: active interns
    /// who are on no unfinished project where they still have work, and for whom none is being
    /// set up. low_workload: active interns with 2 or fewer tasks that are not approved yet,
    /// whatever projects they are on. no_open_tasks: active interns whose internship has
    /// started and who have nothing in Todo, In progress or Changes requested (work that is
    /// handed in and waits for review does not count as open). These are three different
    /// questions with three different lists; the answer says back which one was used.
    /// no_active_project and low_workload rows have open_tasks (tasks not approved yet),
    /// has_active_project, days, skills and the library match. no_open_tasks rows have email,
    /// role and mentor, and the rest for every intern the library could be matched for.
    #[serde(default)]
    #[schemars(with = "Need")]
    pub need: Option<Need>,
    /// The batch the interns are in now, by its name (for example "Batch 2"), or "all" for
    /// every batch. Left out: the current batch, the one new applications go to, which may have
    /// no interns yet; the answer then names the other batches.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// Only interns of this internship role: the role_id shown in the rows, for example
    /// software-engineer. Not the role's name.
    #[serde(default)]
    #[schemars(with = "String")]
    pub role_id: Option<String>,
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

#[tool_router(router = tool_router_needing_work, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "find_interns_needing_work",
        title = "Find interns who need work",
        description = "Project library page, Assign tab: active interns who need work, each \
            with the best matching approved library project. Returns one row per intern \
            (application_id, name, role_id, batch, schedule, open_tasks, has_active_project, \
            start and end days, skills, and best_match: the library project's id and title, \
            match_score out of 100 and the portal's reasons, or no_match with its reason), a \
            page block, the need that was used and what it means, the size of the library and \
            what it lacks. need chooses who: no_active_project (the default), low_workload (2 \
            or fewer tasks not yet approved) or no_open_tasks (nothing left to do; these rows \
            also have email, role and mentor). Use it for which interns have no project or too \
            little work, and what to give them. Batch means the batch an intern is in now; \
            without batch it covers the current batch. A mentor sees only their own interns. It \
            only reads: nothing is assigned. Needs the projects.read and interns.read \
            permissions; no_open_tasks alone needs interns.read.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn find_interns_needing_work(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<NeedingWorkArgs>,
    ) -> CallToolResult {
        common::finished(find(&ctx, args).await)
    }
}

/// What a call asked for, checked.
struct Asked {
    need: Need,
    role_id: Option<String>,
    page: u64,
    page_size: u64,
}

async fn find(ctx: &Ctx, args: NeedingWorkArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let role_id = common::plain_id_arg("role_id", args.role_id)?;
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;
    let asked = Asked {
        need: args.need.unwrap_or(Need::NoActiveProject),
        role_id,
        page,
        page_size,
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    if let Some(reason) = asked.need.spec().refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(ROWS, reason)
            .finish(ctx));
    }
    let scope = Scope::for_batch(ctx, &who, batch, false, BatchBasis::Intern).await?;
    match asked.need {
        Need::NoActiveProject => suggested(ctx, &who, scope, asked, "without").await,
        Need::LowWorkload => suggested(ctx, &who, scope, asked, "low").await,
        Need::NoOpenTasks => without_open_tasks(ctx, &who, scope, asked).await,
    }
}

/// A failure of a read the list rests on, with how to ask for less when it was too large.
fn narrowed(failure: StaffApiError) -> ToolError {
    let too_large = failure.code() == "RESPONSE_TOO_LARGE";
    let error = ToolError::from(failure);
    if too_large {
        error.and(NARROW_BY)
    } else {
        error
    }
}

/// One page of the portal's suggestions for interns. `filter` is the Assign tab's own:
/// `without` (no active project), `low` (a light workload) or `all`.
fn suggest_call(
    scope: &Scope,
    role_id: Option<&str>,
    filter: &str,
    page: u64,
    page_size: u64,
) -> Call {
    Call::new("assignment.suggest")
        .param("view", "solo")
        .param("filter", filter)
        .param_if("batch", scope.batch())
        .param_if("programId", role_id)
        .param("page", page)
        .param("pageSize", page_size)
}

/// The two lists the Assign tab itself has: one read, paged by the staff API.
async fn suggested(
    ctx: &Ctx,
    who: &WhoAmI,
    mut scope: Scope,
    asked: Asked,
    filter: &str,
) -> ToolResult {
    let Asked {
        need,
        role_id,
        page,
        page_size,
    } = asked;
    let call = suggest_call(&scope, role_id.as_deref(), filter, page, page_size);
    let list = ctx.call::<Suggestions>(call).await.map_err(narrowed)?.data;
    let rows = common::required(list.items)?;
    let total = common::required(list.total)?;
    if total == 0 {
        scope.nothing_found(ctx).await?;
    }

    let scrub = Scrub::masking_phones();
    let with_ready = !who.test_mode;
    let mut answer = Answer::new(scope)
        .rows(
            ROWS,
            rows.into_iter()
                .map(|row| InternShown::suggested(row, with_ready, scrub)),
            Page::new(page, page_size, total),
        )
        .section(
            "filters",
            FiltersShown {
                need: need.spec().name,
                need_means: need.means(),
                role_id: role_id.map(|id| scrub.id(&id)),
                complete: None,
                interns_in_scope: None,
                note: None,
            },
        )
        .section("match_score_out_of", MATCH_SCORE_OUT_OF)
        .narrow_by(NARROW_BY);
    // The list stands without these two, but neither is passed off as nothing.
    answer = match list.library {
        Some(library) => answer.section("library", LibraryShown::of(&library)),
        None => answer.failed("library", &UNREADABLE),
    };
    answer = match list.gaps {
        Some(gaps) => answer.section("no_suitable_project", GapsShown::of(gaps, scrub)),
        None => answer.failed("no_suitable_project", &UNREADABLE),
    };
    Ok(answer.finish(ctx))
}

/// The library matched for the interns of a scope, by application id.
struct Matches {
    by_id: BTreeMap<String, SuggestRow>,
    library: Option<Library>,
    /// How many interns the library was matched for, and how many the scope holds.
    matched: u64,
    in_scope: u64,
}

/// The list of the Interns page, joined here with the library's suggestions.
async fn without_open_tasks(ctx: &Ctx, who: &WhoAmI, mut scope: Scope, asked: Asked) -> ToolResult {
    let Asked {
        need,
        role_id,
        page,
        page_size,
    } = asked;
    let match_refused = LIBRARY_MATCH.refusal(who);

    // One batch: who has no open tasks, and beside it the first hundred interns of the scope
    // with what the library holds for each.
    let match_page =
        |page: u64| suggest_call(&scope, role_id.as_deref(), "all", page, MATCH_PAGE_SIZE);
    let mut calls = vec![Call::new("warnings.overview").param_if("batch", scope.batch())];
    if match_refused.is_none() {
        calls.push(match_page(1));
    }
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await.map_err(narrowed)?;
    let overview: Overview = taken(ctx, &mut replies, &mut sent)
        .await
        .map_err(narrowed)?;
    let people = common::required(overview.no_work)?;
    let mut matches: Read<Matches> = if match_refused.is_none() {
        Some(all_matches(ctx, &mut replies, &mut sent, match_page).await)
    } else {
        None
    };

    // The portal lists the first 200 and counts them all. A role is looked for here: the
    // overview has no such filter.
    let listed = u64::try_from(people.len()).unwrap_or(u64::MAX);
    let all = overview.counts.and_then(|counts| counts.no_work);
    let complete = match all {
        Some(all) => Some(all <= listed),
        None if people.len() < OVERVIEW_ROWS => Some(true),
        None => None,
    };
    let note = all.filter(|all| *all > listed).map(|all| {
        format!(
            "The portal lists only the first {listed} of the {all} interns without open tasks. \
             Narrow the scope with batch to see the others."
        )
    });
    let people: Vec<PersonRow> = people
        .into_iter()
        .filter(|person| match &role_id {
            Some(wanted) => person.program_id.as_deref().map(str::trim) == Some(wanted.as_str()),
            None => true,
        })
        .collect();
    let (people, total) = paged(people, page, page_size);
    if total == 0 {
        scope.nothing_found(ctx).await?;
    }

    let scrub = Scrub::masking_phones();
    let with_ready = !who.test_mode;
    let rows: Vec<InternShown> = people
        .into_iter()
        .map(|person| {
            let matched = match &mut matches {
                Some(Ok(matches)) => person
                    .application_id
                    .as_deref()
                    .and_then(|id| matches.by_id.remove(id.trim())),
                _ => None,
            };
            InternShown::without_tasks(person, matched, with_ready, scrub)
        })
        .collect();

    let mut answer = Answer::new(scope)
        .rows(ROWS, rows, Page::new(page, page_size, total))
        .section(
            "filters",
            FiltersShown {
                need: need.spec().name,
                need_means: need.means(),
                role_id: role_id.map(|id| scrub.id(&id)),
                complete,
                interns_in_scope: all.filter(|all| *all > listed),
                note,
            },
        )
        .section("match_score_out_of", MATCH_SCORE_OUT_OF)
        .narrow_by(NARROW_BY);
    // The list stands without the library beside it, and says why it is not there.
    answer = match (matches, match_refused) {
        (Some(Ok(matches)), _) => {
            let complete = matches.matched >= matches.in_scope;
            let answer = answer.section(
                LIBRARY_MATCH.name,
                MatchedShown {
                    interns_matched: matches.matched,
                    complete,
                    interns_in_scope: (!complete).then_some(matches.in_scope),
                    note: (!complete).then(|| {
                        format!(
                            "The library was matched for the first {} of the {} active interns \
                             in this scope only, so a row without best_match and no_match may \
                             still have a match. Narrow the scope with batch or role_id.",
                            matches.matched, matches.in_scope
                        )
                    }),
                },
            );
            match matches.library {
                Some(library) => answer.section("library", LibraryShown::of(&library)),
                None => answer.failed("library", &UNREADABLE),
            }
        }
        (Some(Err(failure)), _) => answer.failed(LIBRARY_MATCH.name, &failure),
        (None, Some(reason)) => answer.unavailable(LIBRARY_MATCH.name, reason),
        (None, None) => answer.failed(LIBRARY_MATCH.name, &UNREADABLE),
    };
    Ok(answer.finish(ctx))
}

/// What the library holds for every active intern of the scope. The first page is the next
/// reply of `replies`; the others go out as one more batch. At most [`MATCH_PAGES`] pages are
/// read, and `matched < in_scope` says that more were there. A page that cannot be read fails
/// the matching as a whole: the list is then shown without it, and says so.
async fn all_matches(
    ctx: &Ctx,
    replies: &mut BatchReplies,
    sent: &mut impl Iterator<Item = Call>,
    match_page: impl Fn(u64) -> Call,
) -> Result<Matches, StaffApiError> {
    let first: Suggestions = taken(ctx, replies, sent).await?;
    let mut read = first.items.ok_or_else(|| UNREADABLE.clone())?;
    let in_scope = first.total.ok_or_else(|| UNREADABLE.clone())?;

    let pages = in_scope.div_ceil(MATCH_PAGE_SIZE).min(MATCH_PAGES);
    if pages > 1 {
        let calls: Vec<Call> = (2..=pages).map(&match_page).collect();
        let mut sent = calls.clone().into_iter();
        let mut replies = ctx.batch(calls).await?;
        for _ in 2..=pages {
            let more: Suggestions = taken(ctx, &mut replies, &mut sent).await?;
            read.extend(more.items.ok_or_else(|| UNREADABLE.clone())?);
        }
    }

    let matched = u64::try_from(read.len()).unwrap_or(u64::MAX);
    Ok(Matches {
        by_id: read
            .into_iter()
            .filter_map(|row| Some((row.application_id.as_deref()?.trim().to_owned(), row)))
            .collect(),
        library: first.library,
        matched,
        // The scope can be smaller by the time its last page is read than the first promised.
        in_scope: in_scope.max(matched),
    })
}

impl InternShown {
    /// One row of `assignment.suggest`. `with_ready` is false for a Test-mode key: the portal
    /// never gives a test account a project automatically, so its check would say "not ready"
    /// of every row.
    fn suggested(row: SuggestRow, with_ready: bool, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let skills: Option<Vec<String>> = row.skills.map(|skills| {
            skills
                .into_iter()
                .filter_map(|skill| text(skill.name, 60))
                .collect()
        });
        let (best_match, other_matches, no_match) = match row.suggestion {
            Some(Nullable::Value(found)) => (
                Some(MatchShown::of(found, scrub)),
                row.alternatives.map(|others| others.len()),
                None,
            ),
            // No project fits, and the portal says why.
            Some(Nullable::Null) => (None, None, text(row.no_match, REASON_CHARS)),
            // Not told either way.
            None => (None, None, None),
        };
        Self {
            application_id: common::id_field(row.application_id, scrub),
            name: text(row.name, 120),
            role_id: common::id_field(row.program_id, scrub),
            batch: text(row.batch, 120),
            schedule: text(row.schedule, 20),
            open_tasks: row.open_tasks,
            has_active_project: row.has_active_project,
            start_on: text(row.start_on, 20),
            end_on: text(row.end_on, 20),
            more_skills: skills
                .as_ref()
                .and_then(|skills| more_than(skills.len(), SKILLS_SHOWN)),
            skills: skills.map(|skills| skills.into_iter().take(SKILLS_SHOWN).collect()),
            ready_for_project: row.needs_work.filter(|_| with_ready),
            best_match,
            other_matches,
            no_match,
            ..Self::default()
        }
    }

    /// One intern without open tasks, with what the library holds for them when that is known.
    fn without_tasks(
        person: PersonRow,
        matched: Option<SuggestRow>,
        with_ready: bool,
        scrub: Scrub,
    ) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let matched = matched
            .map(|row| Self::suggested(row, with_ready, scrub))
            .unwrap_or_default();
        // The overview is what put this person on the list: what it says of them comes first.
        Self {
            application_id: common::id_field(person.application_id, scrub),
            name: text(person.name, 120).or(matched.name),
            email: common::email_field(person.email, scrub),
            role: text(person.program, 120),
            role_id: common::id_field(person.program_id, scrub).or(matched.role_id),
            schedule: text(person.schedule, 20).or(matched.schedule),
            mentor: text(person.mentor_name, 120),
            ..matched
        }
    }
}

/// The portal's own sentences, without any skill that is only known from the resume. When one
/// was counted, "Matches React, Node.js (2 of 3 required)" names it too, so only the count is
/// kept, and "Also Figma" is left out.
fn without_resume_skills(reasons: Vec<String>) -> Vec<String> {
    let from_resume = |reason: &str| reason.trim_end().ends_with(FROM_RESUME);
    if !reasons.iter().any(|reason| from_resume(reason)) {
        return reasons;
    }
    reasons
        .into_iter()
        .filter(|reason| !from_resume(reason) && !reason.trim_start().starts_with(ALSO))
        .filter_map(|reason| {
            if !reason.trim_start().starts_with(MATCHES) {
                return Some(reason);
            }
            let (_, count) = reason
                .trim_end()
                .strip_suffix(" required)")?
                .rsplit_once('(')?;
            Some(format!("Matches {count} required skills"))
        })
        .collect()
}

impl MatchShown {
    fn of(found: Match, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let dates = found.dates.unwrap_or_default();
        Self {
            library_project_id: common::id_field(found.library_id, scrub),
            title: text(found.title, 200),
            match_score: found.score,
            why: found.reasons.map(|reasons| {
                without_resume_skills(reasons)
                    .into_iter()
                    .take(REASONS_SHOWN)
                    .filter_map(|reason| text(Some(reason), REASON_CHARS))
                    .collect()
            }),
            start_on: text(dates.start, 20),
            due_on: text(dates.due_on, 20),
            // Said only when the project would be squeezed into the days the intern has left.
            shortened: dates.shortened.filter(|shortened| *shortened),
        }
    }
}

impl LibraryShown {
    fn of(library: &Library) -> Self {
        Self {
            approved_projects: library.approved,
            approved_solo_projects: library.solo,
        }
    }
}

impl GapsShown {
    fn of(gaps: Gaps, scrub: Scrub) -> Self {
        Self {
            interns: gaps.count,
            // In the portal's own order: the most common first.
            their_skills: gaps.skills.map(|skills| {
                skills
                    .into_iter()
                    .take(GAP_SKILLS_SHOWN)
                    .filter_map(|skill| {
                        Some(NamedCount {
                            name: common::text_field(skill.name, 60, scrub)?,
                            count: skill.count?,
                        })
                    })
                    .collect()
            }),
            reasons: gaps.reasons.map(|reasons| {
                reasons
                    .into_iter()
                    .take(GAP_REASONS_SHOWN)
                    .filter_map(|reason| {
                        Some(GapReasonShown {
                            reason: common::text_field(reason.reason, REASON_CHARS, scrub)?,
                            count: reason.count?,
                        })
                    })
                    .collect()
            }),
        }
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

    const SUGGEST_FIXTURE: &str =
        include_str!("../../tests/fixtures/needing_work__assignment_suggest.json");
    const ALL_FIXTURE: &str =
        include_str!("../../tests/fixtures/needing_work__assignment_suggest_all.json");
    const OVERVIEW_FIXTURE: &str =
        include_str!("../../tests/fixtures/needing_work__warnings_overview.json");

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<Suggestions>(SUGGEST_FIXTURE);
        shape::assert_tolerant::<Suggestions>(ALL_FIXTURE);
        shape::assert_tolerant::<Overview>(OVERVIEW_FIXTURE);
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

    fn first_row() -> SuggestRow {
        let list: Suggestions = serde_json::from_str(SUGGEST_FIXTURE).unwrap();
        list.items.unwrap().into_iter().next().unwrap()
    }

    #[test]
    fn a_row_keeps_what_the_list_shows_and_nothing_else() {
        let scrub = Scrub::masking_phones();
        let shown = serde_json::to_value(InternShown::suggested(first_row(), true, scrub)).unwrap();
        assert_eq!(
            keys(&shown),
            [
                "application_id",
                "batch",
                "best_match",
                "end_on",
                "has_active_project",
                "more_skills",
                "name",
                "open_tasks",
                "other_matches",
                "ready_for_project",
                "role_id",
                "schedule",
                "skills",
                "start_on",
            ]
        );
        assert_eq!(shown["skills"].as_array().unwrap().len(), SKILLS_SHOWN);
        assert_eq!(
            keys(&shown["best_match"]),
            [
                "due_on",
                "library_project_id",
                "match_score",
                "start_on",
                "title",
                "why",
            ]
        );
        // A Test-mode key is not told the portal's check for automatic assignment: it says no
        // of every test account.
        let shown =
            serde_json::to_value(InternShown::suggested(first_row(), false, scrub)).unwrap();
        assert!(shown.get("ready_for_project").is_none(), "{shown}");

        let overview: Overview = serde_json::from_str(OVERVIEW_FIXTURE).unwrap();
        let person = overview.no_work.unwrap().into_iter().next().unwrap();
        let shown =
            serde_json::to_value(InternShown::without_tasks(person, None, true, scrub)).unwrap();
        assert_eq!(
            keys(&shown),
            [
                "application_id",
                "email",
                "mentor",
                "name",
                "role",
                "role_id",
                "schedule",
            ]
        );
    }

    #[test]
    fn a_reason_that_names_skills_from_the_resume_is_left_out() {
        let found: Match = serde_json::from_value(json!({
            "libraryId": "LIB-1",
            "title": "Inventory dashboard",
            "score": 71,
            "reasons": [
                "Matches React, Node.js (2 of 3 required)",
                "Node.js from resume",
                "Also Figma",
                "Missing PostgreSQL",
                "1 open task",
                "Shortened to fit 19 days left",
                "Used 1 of 3 this batch"
            ],
            "dates": {
                "start": "2026-12-25",
                "dueOn": "2027-01-11",
                "taskDue": ["2026-12-30"],
                "daysLeft": 19,
                "shortened": true,
                "endUnknown": false
            },
            "usage": 1
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(MatchShown::of(found, Scrub::masking_phones())).unwrap(),
            json!({
                "library_project_id": "LIB-1",
                "title": "Inventory dashboard",
                "match_score": 71,
                "why": [
                    "Matches 2 of 3 required skills",
                    "Missing PostgreSQL",
                    "1 open task",
                    "Shortened to fit 19 days left",
                    "Used 1 of 3 this batch"
                ],
                "start_on": "2026-12-25",
                "due_on": "2027-01-11",
                "shortened": true
            })
        );
    }

    #[test]
    fn skills_the_person_named_themselves_stay_named() {
        let said = |reasons: &[&str]| {
            without_resume_skills(reasons.iter().map(|reason| (*reason).to_owned()).collect())
        };
        // Nothing is from the resume: the sentences stay as they are.
        let own = ["Matches React (1 of 2 required)", "Also Figma"];
        assert_eq!(said(&own), own);
        // Something is. A skill can have brackets of its own; the count is the last pair.
        assert_eq!(
            said(&[
                "Matches Go (Golang), C (2 of 3 required)",
                "C from resume",
                "Also Figma",
                "None of the required skills (Rust)",
            ]),
            [
                "Matches 2 of 3 required skills",
                "None of the required skills (Rust)"
            ]
        );
        // A wording this server does not know could name them: it is left out.
        assert!(said(&["Matches C and more", "C from resume"]).is_empty());
    }

    #[test]
    fn no_match_is_said_in_the_portals_words_and_not_told_is_left_out() {
        let scrub = Scrub::masking_phones();
        let none: SuggestRow = serde_json::from_value(json!({
            "applicationId": "OL-1",
            "suggestion": null,
            "alternatives": [],
            "noMatch": "Not enough internship time left."
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(InternShown::suggested(none, true, scrub)).unwrap(),
            json!({ "application_id": "OL-1", "no_match": "Not enough internship time left." })
        );
        // A row that says nothing about a suggestion is not a row without one.
        let untold: SuggestRow = serde_json::from_value(json!({
            "applicationId": "OL-1",
            "noMatch": "Not enough internship time left.",
            "openTasks": 0,
            "hasActiveProject": false
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(InternShown::suggested(untold, true, scrub)).unwrap(),
            json!({ "application_id": "OL-1", "open_tasks": 0, "has_active_project": false }),
            "nought open tasks and no active project were told, and are said"
        );
        // A match without anything beside it.
        let bare: SuggestRow = serde_json::from_value(json!({
            "applicationId": "OL-1",
            "suggestion": { "libraryId": "LIB-1" },
            "alternatives": [{ "libraryId": "LIB-2" }, { "libraryId": "LIB-3" }]
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(InternShown::suggested(bare, true, scrub)).unwrap(),
            json!({
                "application_id": "OL-1",
                "best_match": { "library_project_id": "LIB-1" },
                "other_matches": 2
            })
        );
    }

    #[test]
    fn an_intern_without_open_tasks_keeps_what_the_overview_says_of_them() {
        let scrub = Scrub::masking_phones();
        let person: PersonRow = serde_json::from_value(json!({
            "applicationId": "OL-1",
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "program": "Software Engineer Intern",
            "programId": "software-engineer",
            "schedule": "full_time",
            "mentorName": ""
        }))
        .unwrap();
        let matched: SuggestRow = serde_json::from_value(json!({
            "applicationId": "OL-1",
            "name": "A. Verma",
            "batch": "Batch 1",
            "schedule": "part_time",
            "programId": "product-design",
            "openTasks": 2,
            "hasActiveProject": true,
            "suggestion": null,
            "noMatch": "Already had this project."
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(InternShown::without_tasks(
                person,
                Some(matched),
                true,
                scrub
            ))
            .unwrap(),
            json!({
                "application_id": "OL-1",
                "name": "Asha Verma",
                "email": "asha.verma@example.com",
                "role": "Software Engineer Intern",
                "role_id": "software-engineer",
                "batch": "Batch 1",
                "schedule": "full_time",
                "open_tasks": 2,
                "has_active_project": true,
                "no_match": "Already had this project."
            })
        );
    }

    #[test]
    fn what_the_library_lacks_is_a_list_of_names_and_counts() {
        let gaps: Gaps = serde_json::from_value(json!({
            "count": 3,
            "skills": [
                { "slug": "figma", "name": "Figma", "count": 2 },
                { "slug": "seo", "name": "SEO", "count": 1 },
                { "slug": "odd", "count": 1 },
                { "name": "Canva", "count": "one" }
            ],
            "reasons": [
                { "reason": "Not for this intern's role.", "count": 2 },
                { "reason": "", "count": 1 }
            ]
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(GapsShown::of(gaps, Scrub::masking_phones())).unwrap(),
            json!({
                "interns": 3,
                "their_skills": [
                    { "name": "Figma", "count": 2 },
                    { "name": "SEO", "count": 1 }
                ],
                "reasons": [{ "reason": "Not for this intern's role.", "count": 2 }]
            })
        );
        let nothing: Gaps = serde_json::from_value(json!({ "count": 0 })).unwrap();
        assert_eq!(
            serde_json::to_value(GapsShown::of(nothing, Scrub::masking_phones())).unwrap(),
            json!({ "interns": 0 })
        );
    }

    #[test]
    fn every_need_is_spelled_as_the_schema_says_and_has_its_own_meaning() {
        let mut meanings = Vec::new();
        for (sent, need) in [
            ("no_active_project", Need::NoActiveProject),
            ("low_workload", Need::LowWorkload),
            ("no_open_tasks", Need::NoOpenTasks),
        ] {
            let read: Need = serde_json::from_value(json!(sent)).unwrap();
            assert!(read == need);
            assert_eq!(need.spec().name, sent);
            meanings.push(need.means());
        }
        meanings.dedup();
        assert_eq!(meanings.len(), 3);
        for wrong in [
            "without",
            "low",
            "all",
            "No_active_project",
            "in_no_team",
            "",
        ] {
            assert!(
                serde_json::from_value::<Need>(json!(wrong)).is_err(),
                "{wrong:?}"
            );
        }
    }
}
