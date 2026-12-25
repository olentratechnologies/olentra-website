//! Tasks and hand-ins across interns: `list_tasks_and_handins`.
//!
//! Two reads, `task.list` and `submission.list`. Neither has a batch or a schedule filter, so
//! this tool always covers every batch and every answer says so. Two things the reads cannot do
//! are done here:
//!
//! - "Overdue". The reads take one status and no date. So the three states in which a task
//!   still waits for the intern are each read with the earliest due day first, and the rows
//!   whose day has passed are kept. A few pages of each state are read at most, and the answer
//!   says when that was not all of them.
//! - "None" or "not yours to see". Both reads answer a mentor with an empty list for an intern
//!   who is not theirs. With `application_id` the check from `intern_work_support` is read in
//!   the same batch, and an empty list is believed only when it answered.

use std::collections::{BTreeMap, HashSet};

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::{
    applications::SortDirection,
    common::{
        self, Answer, BatchBasis, IdKind, NamedCount, Needs, Read, Scope, Section, ToolError,
        ToolResult, ToolSpec, UNREADABLE, taken,
    },
    intern_work_support::{
        self as support, Detail, HandInList, HandInShown, InternCheck, TaskList, TaskRow,
        TaskShown, WAITS_FOR_REVIEW, WAITS_FOR_THE_INTERN,
    },
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{Day, Page},
    staff_api::{Call, StaffApiError},
};

/// The lists of tasks. `task.list` needs `tasks.read`.
const TASKS: Section = Section {
    name: "tasks",
    needs: Needs::All(&["tasks.read"]),
    reads: &["task.list"],
};
/// The lists of hand-ins. `submission.list` needs `submissions.read`.
const HAND_INS: Section = Section {
    name: "hand_ins",
    needs: Needs::All(&["submissions.read"]),
    reads: &["submission.list"],
};

pub(crate) const LIST_TASKS_AND_HANDINS: ToolSpec = ToolSpec {
    name: "list_tasks_and_handins",
    sections: &[TASKS, HAND_INS],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&LIST_TASKS_AND_HANDINS];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// Both reads cut a search to 120 characters before they use it.
const SEARCH_MAX_CHARS: usize = 120;
/// Looking for overdue tasks reads each state in pages of this size, the largest there is,
const SCAN_PAGE_SIZE: u64 = 100;
/// and at most this many of them. Beyond that the answer says that it is not complete.
const SCAN_PAGES: u64 = 5;

const NARROW_BY: &str = "Narrow the list with application_id, project_id, role_id, status, kind \
    or search.";

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum WorkView {
    Overdue,
    AwaitingReview,
    Tasks,
    HandIns,
}

/// The statuses of a task and of a hand-in, as the portal stores them. `task.list` and
/// `submission.list` compare without regard to case; the staff API takes these spellings only.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum WorkStatus {
    Todo,
    #[serde(rename = "In progress")]
    InProgress,
    #[serde(rename = "Under review")]
    UnderReview,
    #[serde(rename = "Changes requested")]
    ChangesRequested,
    Approved,
    Submitted,
    Replaced,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum WorkKind {
    Task,
    WholeProject,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum WorkSort {
    DueOn,
    CreatedAt,
    SubmittedAt,
    ReviewedAt,
    Title,
    Status,
    Version,
    InternName,
}

const TASK_STATUSES: &str = "Todo, In progress, Under review, Changes requested or Approved";
const HAND_IN_STATUSES: &str = "Submitted, Approved, Changes requested or Replaced";
const TASK_SORTS: &str = "due_on, created_at, submitted_at, title, status or intern_name";
const HAND_IN_SORTS: &str = "submitted_at, reviewed_at, status, version or intern_name";

impl WorkView {
    /// The view as the caller named it, and as an answer says it back.
    const fn as_said(self) -> &'static str {
        match self {
            Self::Overdue => "overdue",
            Self::AwaitingReview => "awaiting_review",
            Self::Tasks => "tasks",
            Self::HandIns => "hand_ins",
        }
    }

    /// Whether the view lists tasks; the other two list hand-ins.
    const fn lists_tasks(self) -> bool {
        matches!(self, Self::Overdue | Self::Tasks)
    }

    /// The part of the answer the view fills, with what it needs from the role.
    const fn section(self) -> &'static Section {
        if self.lists_tasks() {
            &TASKS
        } else {
            &HAND_INS
        }
    }

    /// The status to filter by. Two views are a status themselves and take none.
    fn status(self, asked: Option<WorkStatus>) -> Result<Option<&'static str>, ToolError> {
        let Some(asked) = asked else {
            return Ok(None);
        };
        let said = asked.as_stored();
        match self {
            Self::Overdue => Err(ToolError::invalid(
                "status cannot be combined with view overdue, which lists the tasks in Todo, In \
                 progress and Changes requested whose due day has passed. Leave status out, or \
                 use view tasks with a status.",
            )),
            Self::AwaitingReview => Err(ToolError::invalid(
                "status cannot be combined with view awaiting_review, which lists the hand-ins \
                 in status Submitted. Leave status out, or use view hand_ins with a status.",
            )),
            Self::Tasks if asked.is_of_a_task() => Ok(Some(said)),
            Self::HandIns if asked.is_of_a_hand_in() => Ok(Some(said)),
            Self::Tasks => Err(ToolError::invalid(format!(
                "status {said} is a hand-in's status. With view tasks, status is {TASK_STATUSES}. \
                 A task whose hand-in waits for its review is Under review."
            ))),
            Self::HandIns => Err(ToolError::invalid(format!(
                "status {said} is a task's status. With view hand_ins, status is \
                 {HAND_IN_STATUSES}. A hand-in that waits for its review is Submitted."
            ))),
        }
    }

    /// The kind to filter by: only tasks have one.
    fn kind(self, asked: Option<WorkKind>) -> Result<Option<WorkKind>, ToolError> {
        if asked.is_some() && !self.lists_tasks() {
            return Err(ToolError::invalid(format!(
                "kind cannot be combined with view {}: hand-ins are not filtered by kind. Leave \
                 it out, or use view tasks or overdue.",
                self.as_said()
            )));
        }
        Ok(asked)
    }

    /// What to sort by and in which direction. Two views have an order of their own.
    fn sort(
        self,
        by: Option<WorkSort>,
        direction: Option<SortDirection>,
    ) -> Result<(WorkSort, SortDirection), ToolError> {
        let fixed = |order: &str, instead: &str| {
            ToolError::invalid(format!(
                "sort_by and sort_dir cannot be combined with view {}, which always lists {order} \
                 first. Leave them out, or use view {instead}.",
                self.as_said()
            ))
        };
        match self {
            Self::Overdue if by.is_some() || direction.is_some() => {
                Err(fixed("the most overdue task", "tasks"))
            }
            Self::AwaitingReview if by.is_some() || direction.is_some() => {
                Err(fixed("the hand-in that has waited longest", "hand_ins"))
            }
            Self::Overdue => Ok((WorkSort::DueOn, SortDirection::Asc)),
            Self::AwaitingReview => Ok((WorkSort::SubmittedAt, SortDirection::Asc)),
            Self::Tasks => {
                let by = by.unwrap_or(WorkSort::DueOn);
                if by.for_tasks().is_none() {
                    return Err(ToolError::invalid(format!(
                        "sort_by {} is not something a task has. With view tasks, sort_by is \
                         {TASK_SORTS}.",
                        by.as_said()
                    )));
                }
                Ok((by, direction.unwrap_or(SortDirection::Desc)))
            }
            Self::HandIns => {
                let by = by.unwrap_or(WorkSort::SubmittedAt);
                if by.for_hand_ins().is_none() {
                    return Err(ToolError::invalid(format!(
                        "sort_by {} is not something a hand-in has. With view hand_ins, sort_by \
                         is {HAND_IN_SORTS}.",
                        by.as_said()
                    )));
                }
                Ok((by, direction.unwrap_or(SortDirection::Desc)))
            }
        }
    }
}

impl WorkStatus {
    /// The status as the portal stores it, and as an answer says it back.
    const fn as_stored(self) -> &'static str {
        match self {
            Self::Todo => "Todo",
            Self::InProgress => "In progress",
            Self::UnderReview => "Under review",
            Self::ChangesRequested => "Changes requested",
            Self::Approved => "Approved",
            Self::Submitted => WAITS_FOR_REVIEW,
            Self::Replaced => "Replaced",
        }
    }

    const fn is_of_a_task(self) -> bool {
        !matches!(self, Self::Submitted | Self::Replaced)
    }

    const fn is_of_a_hand_in(self) -> bool {
        matches!(
            self,
            Self::Submitted | Self::Approved | Self::ChangesRequested | Self::Replaced
        )
    }
}

impl WorkKind {
    /// `task.list` calls the one hand-in of a project that is handed in whole `project`.
    const fn as_param(self) -> &'static str {
        match self {
            Self::Task => "task",
            Self::WholeProject => "project",
        }
    }

    const fn as_said(self) -> &'static str {
        match self {
            Self::Task => "task",
            Self::WholeProject => "whole_project",
        }
    }
}

impl WorkSort {
    const fn as_said(self) -> &'static str {
        match self {
            Self::DueOn => "due_on",
            Self::CreatedAt => "created_at",
            Self::SubmittedAt => "submitted_at",
            Self::ReviewedAt => "reviewed_at",
            Self::Title => "title",
            Self::Status => "status",
            Self::Version => "version",
            Self::InternName => "intern_name",
        }
    }

    /// The `sortField` of `task.list`, when it has one for this.
    const fn for_tasks(self) -> Option<&'static str> {
        match self {
            Self::DueOn => Some("dueOn"),
            Self::CreatedAt => Some("createdOn"),
            Self::SubmittedAt => Some("submittedOn"),
            Self::Title => Some("title"),
            Self::Status => Some("status"),
            Self::InternName => Some("name"),
            Self::ReviewedAt | Self::Version => None,
        }
    }

    /// The `sortField` of `submission.list`, when it has one for this.
    const fn for_hand_ins(self) -> Option<&'static str> {
        match self {
            Self::SubmittedAt => Some("submittedOn"),
            Self::ReviewedAt => Some("reviewedOn"),
            Self::Status => Some("status"),
            Self::Version => Some("version"),
            Self::InternName => Some("name"),
            Self::DueOn | Self::CreatedAt | Self::Title => None,
        }
    }
}

const fn said_direction(direction: SortDirection) -> &'static str {
    match direction {
        SortDirection::Asc => "asc",
        SortDirection::Desc => "desc",
    }
}

/// The arguments of `list_tasks_and_handins`. The comments are what an AI model reads. It has
/// no `Debug`: a search can be a person's name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListTasksAndHandinsArgs {
    /// Which list. overdue: tasks that are not handed in (Todo, In progress or Changes
    /// requested) and whose due day is before today in India, the most overdue first.
    /// awaiting_review: hand-ins in status Submitted, which wait for a reviewer, the longest
    /// wait first. tasks: tasks, filtered and sorted as asked. hand_ins: hand-ins, one row for
    /// every version an intern sent, filtered and sorted as asked.
    pub view: WorkView,
    /// Only with view tasks or hand_ins. A task is Todo, In progress, Under review (handed in,
    /// waiting for its review), Changes requested or Approved. A hand-in is Submitted (waiting
    /// for its review), Approved, Changes requested or Replaced (the intern sent a newer
    /// version before this one was reviewed). Left out: every status.
    #[serde(default)]
    #[schemars(with = "WorkStatus")]
    pub status: Option<WorkStatus>,
    /// Only with view tasks or overdue. task: ordinary tasks. whole_project: the one hand-in
    /// each intern owes for a project that is handed in whole (its title starts with "Submit
    /// project:"). Left out: both.
    #[serde(default)]
    #[schemars(with = "WorkKind")]
    pub kind: Option<WorkKind>,
    /// Only the work of this intern: the application_id that list_interns shows. It starts
    /// with "OL-".
    #[serde(default)]
    #[schemars(with = "String")]
    pub application_id: Option<String>,
    /// Only the work of this project: the project_id that list_intern_projects shows. It
    /// starts with "PRJ-".
    #[serde(default)]
    #[schemars(with = "String")]
    pub project_id: Option<String>,
    /// Only the work of interns of this internship role: the role_id that list_interns shows,
    /// for example software-engineer. Not the role's name.
    #[serde(default)]
    #[schemars(with = "String")]
    pub role_id: Option<String>,
    /// Text to look for (any part, upper or lower case). In tasks: the title, the description,
    /// the intern's name and email and the project's name. In hand-ins: the intern's name and
    /// email, the task's title, the intern's notes and the status. At most 120 characters.
    #[serde(default)]
    #[schemars(with = "String")]
    pub search: Option<String>,
    /// Only with view tasks or hand_ins. Tasks sort by due_on, created_at, submitted_at,
    /// title, status or intern_name; hand-ins by submitted_at, reviewed_at, status, version or
    /// intern_name. Left out: tasks by due_on, hand-ins by submitted_at.
    #[serde(default)]
    #[schemars(with = "WorkSort")]
    pub sort_by: Option<WorkSort>,
    /// Only with view tasks or hand_ins. Left out: desc (the latest due day or the newest
    /// hand-in first).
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
// What an answer holds beside its rows
// ---------------------------------------------------------------------------------------------

/// A row of either list.
#[derive(Serialize)]
#[serde(untagged)]
enum Row {
    Task(Box<TaskShown>),
    HandIn(Box<HandInShown>),
}

/// What was listed, said back.
#[derive(Serialize)]
struct FiltersShown {
    view: &'static str,
    /// The status in force: the caller's, or the one a view stands for.
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    application_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
    sort_by: &'static str,
    sort_dir: &'static str,
}

#[derive(Serialize)]
struct CountsShown {
    statuses: Vec<NamedCount>,
    /// What was counted: the two numbers of an answer, the total and these, can differ.
    counted: &'static str,
}

/// How the overdue tasks were found.
#[derive(Serialize)]
struct OverdueShown {
    /// A task is overdue when its due day is before this day: today in India.
    due_before: Day,
    /// The states in which a task still waits for the intern.
    statuses: [&'static str; 3],
    /// How many tasks in those states were read and compared.
    tasks_checked: u64,
    /// `false` when more tasks are past their day than were read.
    complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

const MAY_BE_A_WRONG_ID: &str = "Nothing was found, and the portal does not say whether the \
    project_id or role_id exists or is visible to this key. Check a project with \
    list_intern_projects and a role with get_roles_and_setup.";

/// What the staff API filters by itself, in every view.
struct Filters {
    application_id: Option<String>,
    project_id: Option<String>,
    role_id: Option<String>,
    search: Option<String>,
    kind: Option<WorkKind>,
}

impl Filters {
    /// A read of `method` with these filters. Never `id` or `taskId`: on these two reads they
    /// filter nothing and switch the real/test filter off, and the staff API refuses them.
    fn call(&self, method: &'static str) -> Call {
        Call::new(method)
            .param_if("applicationId", self.application_id.as_deref())
            .param_if("projectId", self.project_id.as_deref())
            .param_if("programId", self.role_id.as_deref())
            .param_if("search", self.search.as_deref())
            .param_if("kind", self.kind.map(WorkKind::as_param))
    }
}

/// What was read for one answer.
struct Listed {
    /// The rows of the page that was asked for.
    rows: Vec<Row>,
    total: u64,
    statuses: Option<BTreeMap<String, u64>>,
    counted: &'static str,
    /// The check beside a list about one intern; `None` when it was not sent.
    check: Read<InternCheck>,
    /// Whether nothing in the replies shows that this role sees the intern's records at all.
    found_nothing: bool,
    overdue: Option<OverdueShown>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

#[tool_router(router = tool_router_tasks, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "list_tasks_and_handins",
        title = "Tasks and hand-ins across interns",
        description = "Projects page: tasks and hand-ins across interns. Returns one row per \
            task (task_id, title, kind, status, due day, days_overdue, the intern, the project) \
            or per hand-in (hand_in_id, version, status, when sent, waiting_days, its task, the \
            intern, the site of its link, the intern's notes), a page block with the total, \
            counts per status and the filters applied. view picks the list: overdue (tasks not \
            handed in whose due day has passed), awaiting_review (hand-ins waiting for a \
            reviewer), tasks or hand_ins (filtered with status, application_id, project_id, \
            role_id, kind, search). Use it for what is overdue, what waits for review, and what \
            a project or an intern still has open. It always covers every batch: tasks and \
            hand-ins have no batch. A mentor sees only their own interns' work. It never returns \
            task descriptions, reviewers' feedback, whole links or files; for one intern in \
            detail use get_intern_work. Tasks need the tasks.read permission, hand-ins \
            submissions.read.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_tasks_and_handins(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<ListTasksAndHandinsArgs>,
    ) -> CallToolResult {
        common::finished(list(&ctx, args).await)
    }
}

/// The staff API's "too large" with what to do about it in this tool's own arguments.
fn too_large(failure: StaffApiError) -> ToolError {
    let too_large = failure.code() == "RESPONSE_TOO_LARGE";
    let error = ToolError::from(failure);
    if too_large {
        error.and("Ask for a smaller page_size.").and(NARROW_BY)
    } else {
        error
    }
}

/// The same for the overdue view, whose reads do not follow the caller's page size.
fn scan_too_large(failure: StaffApiError) -> ToolError {
    let too_large = failure.code() == "RESPONSE_TOO_LARGE";
    let error = ToolError::from(failure);
    if too_large {
        error.and(NARROW_BY)
    } else {
        error
    }
}

async fn list(ctx: &Ctx, args: ListTasksAndHandinsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let view = args.view;
    let status = view.status(args.status)?;
    let kind = view.kind(args.kind)?;
    let (sort_by, sort_dir) = view.sort(args.sort_by, args.sort_dir)?;
    let filters = Filters {
        application_id: support::optional_id(IdKind::Application, args.application_id)?,
        project_id: support::optional_id(IdKind::Project, args.project_id)?,
        role_id: common::plain_id_arg("role_id", args.role_id)?,
        search: common::text_arg("search", args.search, SEARCH_MAX_CHARS)?,
        kind,
    };
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let section = view.section();
    if let Some(reason) = section.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(section.name, reason)
            .finish(ctx));
    }
    // Tasks and hand-ins have no batch. Naming "all" says so in every answer, and asks the
    // staff API nothing.
    let scope =
        Scope::for_batch(ctx, &who, Some("all".to_owned()), false, BatchBasis::Intern).await?;

    let today = who.today;
    let scrub = Scrub::masking_phones();
    // About one intern, an empty list needs the check beside it.
    let check = filters
        .application_id
        .as_deref()
        .filter(|_| support::can_check_intern(&who))
        .map(support::intern_check);
    let paged = |method: &'static str| {
        filters
            .call(method)
            .param("page", page)
            .param("pageSize", page_size)
            .param("sortDirection", said_direction(sort_dir))
    };

    let listed = match view {
        WorkView::Overdue => overdue(ctx, &filters, check, today, (page, page_size), scrub).await?,
        WorkView::Tasks => {
            let call = paged("task.list")
                .param_if("sortField", sort_by.for_tasks())
                .param_if("status", status);
            let (list, check) = with_check::<TaskList>(ctx, call, check).await?;
            let rows = common::required(list.items)?;
            let total = common::required(list.total)?;
            let statuses = list.counts.and_then(|counts| counts.statuses);
            Listed {
                rows: rows
                    .into_iter()
                    .map(|row| shown_task_row(row, today, scrub))
                    .collect(),
                total,
                found_nothing: total == 0 && counts_nothing(statuses.as_ref()),
                statuses,
                counted: "tasks that match the other filters, in every status",
                check,
                overdue: None,
            }
        }
        WorkView::HandIns | WorkView::AwaitingReview => {
            let status = match view {
                WorkView::AwaitingReview => Some(WAITS_FOR_REVIEW),
                _ => status,
            };
            let call = paged("submission.list")
                .param_if("sortField", sort_by.for_hand_ins())
                .param_if("status", status);
            let (list, check) = with_check::<HandInList>(ctx, call, check).await?;
            let rows = common::required(list.items)?;
            let total = common::required(list.total)?;
            let statuses = list.counts.and_then(|counts| counts.statuses);
            Listed {
                rows: rows
                    .into_iter()
                    .map(|row| {
                        Row::HandIn(Box::new(support::shown_hand_in(
                            row,
                            today,
                            Detail::Several,
                            scrub,
                        )))
                    })
                    .collect(),
                total,
                found_nothing: total == 0 && counts_nothing(statuses.as_ref()),
                statuses,
                counted: "hand-ins that match the other filters, in every status",
                check,
                overdue: None,
            }
        }
    };

    // The one intern the list was narrowed to. This fails the call when nothing was found and
    // nothing says whether that is "none" or "not this role's to see".
    let intern = match filters.application_id.as_deref() {
        Some(id) => {
            let what = if view.lists_tasks() {
                "tasks"
            } else {
                "hand-ins"
            };
            support::checked_intern(id, listed.check, listed.found_nothing, what, scrub)?
        }
        None => None,
    };

    let unsure =
        listed.found_nothing && (filters.project_id.is_some() || filters.role_id.is_some());
    let mut answer = Answer::new(scope)
        .rows(
            section.name,
            listed.rows,
            Page::new(page, page_size, listed.total),
        )
        .section(
            "filters",
            FiltersShown {
                view: view.as_said(),
                status: match view {
                    WorkView::AwaitingReview => Some(WAITS_FOR_REVIEW),
                    _ => status,
                },
                kind: filters.kind.map(WorkKind::as_said),
                application_id: filters.application_id,
                project_id: filters.project_id,
                role_id: filters.role_id,
                search: filters.search,
                sort_by: sort_by.as_said(),
                sort_dir: said_direction(sort_dir),
            },
        )
        .narrow_by(NARROW_BY);
    answer = match listed.statuses {
        Some(statuses) => answer.section(
            "counts",
            CountsShown {
                statuses: common::named_counts(statuses, scrub),
                counted: listed.counted,
            },
        ),
        // The list stands without its counts, but they are not passed off as zero.
        None => answer.failed("counts", &UNREADABLE),
    };
    if unsure {
        answer = answer.section("note", MAY_BE_A_WRONG_ID);
    }
    if let Some(intern) = intern {
        answer = answer.section("intern", intern);
    }
    if let Some(overdue) = listed.overdue {
        answer = answer.section("overdue", overdue);
    }
    Ok(answer.finish(ctx))
}

fn shown_task_row(row: TaskRow, today: Day, scrub: Scrub) -> Row {
    Row::Task(Box::new(support::shown_task(
        row,
        today,
        Detail::Several,
        scrub,
    )))
}

/// Whether the counts by status, which cover every status, hold nothing either.
fn counts_nothing(statuses: Option<&BTreeMap<String, u64>>) -> bool {
    statuses.is_none_or(|statuses| statuses.values().all(|count| *count == 0))
}

/// One list and, when there is one, the check about its intern, in one batch.
async fn with_check<L: DeserializeOwned>(
    ctx: &Ctx,
    list: Call,
    check: Option<Call>,
) -> Result<(L, Read<InternCheck>), ToolError> {
    let checked = check.is_some();
    let calls: Vec<Call> = std::iter::once(list).chain(check).collect();
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let list = taken::<L>(ctx, &mut replies, &mut sent)
        .await
        .map_err(too_large)?;
    let check = if checked {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    Ok((list, check))
}

/// The tasks of one state that still waits for the intern, as far as they were read.
struct Scanned {
    status: &'static str,
    /// The rows whose due day has passed, in the order they were read.
    overdue: Vec<TaskRow>,
    /// How many rows of this state were read, and how many it holds.
    read: u64,
    total: u64,
    /// Whether the last row read was still past its day, so that more of them can follow.
    open_ended: bool,
}

impl Scanned {
    fn new(status: &'static str) -> Self {
        Self {
            status,
            overdue: Vec::new(),
            read: 0,
            total: 0,
            open_ended: false,
        }
    }

    /// Takes one page, read with the earliest due day first.
    fn take(&mut self, page: TaskList, today: Day) -> Result<(), ToolError> {
        let rows = common::required(page.items)?;
        self.total = common::required(page.total)?;
        self.read = self
            .read
            .saturating_add(u64::try_from(rows.len()).unwrap_or(u64::MAX));
        let due = |row: &TaskRow| row.due_on.as_deref().and_then(support::day_of);
        // A row without a readable day sorts in front of every day and settles nothing.
        self.open_ended = rows
            .last()
            .is_some_and(|row| due(row).is_none_or(|day| day < today));
        self.overdue.extend(
            rows.into_iter()
                .filter(|row| due(row).is_some_and(|day| day < today)),
        );
        Ok(())
    }

    /// The pages still to read: only when more overdue rows can follow, and never past the cap.
    fn pages_left(&self) -> std::ops::Range<u64> {
        let last = self.total.div_ceil(SCAN_PAGE_SIZE).min(SCAN_PAGES);
        if self.open_ended && self.read < self.total {
            2..last.saturating_add(1)
        } else {
            0..0
        }
    }

    /// Whether every overdue row of this state was read.
    fn complete(&self) -> bool {
        !(self.open_ended && self.read < self.total)
    }
}

/// The overdue tasks: each state that waits for the intern is read with the earliest due day
/// first, its first page in one batch with the others and the check, further pages in a second
/// batch, and the rows whose day is before `today` are kept. A page that cannot be read fails
/// the call: half of the overdue tasks would be passed off as all of them.
async fn overdue(
    ctx: &Ctx,
    filters: &Filters,
    check: Option<Call>,
    today: Day,
    (page, page_size): (u64, u64),
    scrub: Scrub,
) -> Result<Listed, ToolError> {
    let scan = |status: &'static str, page: u64| {
        filters
            .call("task.list")
            .param("status", status)
            .param("sortField", "dueOn")
            .param("sortDirection", "asc")
            .param("page", page)
            .param("pageSize", SCAN_PAGE_SIZE)
    };

    let checked = check.is_some();
    let calls: Vec<Call> = WAITS_FOR_THE_INTERN
        .into_iter()
        .map(|status| scan(status, 1))
        .chain(check)
        .collect();
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let mut states = Vec::with_capacity(WAITS_FOR_THE_INTERN.len());
    for status in WAITS_FOR_THE_INTERN {
        let first = taken::<TaskList>(ctx, &mut replies, &mut sent)
            .await
            .map_err(scan_too_large)?;
        let mut state = Scanned::new(status);
        state.take(first, today)?;
        states.push(state);
    }
    let check: Read<InternCheck> = if checked {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    // More pages, for a state whose first page was past its day to the end.
    let more: Vec<(usize, u64)> = states
        .iter()
        .enumerate()
        .flat_map(|(index, state)| state.pages_left().map(move |page| (index, page)))
        .collect();
    if !more.is_empty() {
        let calls: Vec<Call> = more
            .iter()
            .filter_map(|(index, page)| Some(scan(states.get(*index)?.status, *page)))
            .collect();
        let mut sent = calls.clone().into_iter();
        let mut replies = ctx.batch(calls).await?;
        for (index, _) in &more {
            let next = taken::<TaskList>(ctx, &mut replies, &mut sent)
                .await
                .map_err(scan_too_large)?;
            if let Some(state) = states.get_mut(*index) {
                state.take(next, today)?;
            }
        }
    }

    let tasks_checked = states
        .iter()
        .fold(0_u64, |sum, state| sum.saturating_add(state.read));
    let complete = states.iter().all(Scanned::complete);
    // One list, the most overdue first. A task that changed its state between two reads is
    // listed once.
    let mut seen = HashSet::new();
    let mut found: Vec<(Option<Day>, TaskRow)> = states
        .into_iter()
        .flat_map(|state| state.overdue)
        .filter(|row| row.id.as_ref().is_none_or(|id| seen.insert(id.clone())))
        .map(|row| (row.due_on.as_deref().and_then(support::day_of), row))
        .collect();
    found.sort_by(|(day, row), (other_day, other)| {
        day.cmp(other_day).then_with(|| row.id.cmp(&other.id))
    });
    let mut statuses = BTreeMap::new();
    for status in found.iter().filter_map(|(_, row)| row.status.as_deref()) {
        *statuses.entry(status.trim().to_owned()).or_insert(0) += 1;
    }
    let total = u64::try_from(found.len()).unwrap_or(u64::MAX);
    let skip =
        usize::try_from(page.saturating_sub(1).saturating_mul(page_size)).unwrap_or(usize::MAX);
    let take = usize::try_from(page_size).unwrap_or(usize::MAX);
    let read_at_most = SCAN_PAGE_SIZE.saturating_mul(SCAN_PAGES);
    Ok(Listed {
        rows: found
            .into_iter()
            .skip(skip)
            .take(take)
            .map(|(_, row)| shown_task_row(row, today, scrub))
            .collect(),
        total,
        statuses: Some(statuses),
        counted: "the overdue tasks of this list",
        check,
        // Any task in the three states shows that this role sees the intern's tasks.
        found_nothing: tasks_checked == 0,
        overdue: Some(OverdueShown {
            due_before: today,
            statuses: WAITS_FOR_THE_INTERN,
            tasks_checked,
            complete,
            note: (!complete).then(|| {
                format!(
                    "More tasks are past their due day than one call reads. Only the first \
                     {read_at_most} of each status, the most overdue, were read, so this list, \
                     its total and its counts are less than there is. {NARROW_BY}"
                )
            }),
        }),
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

    fn status(said: &str) -> WorkStatus {
        serde_json::from_value(json!(said)).unwrap()
    }

    #[test]
    fn every_status_kind_and_sort_is_spelled_as_the_portal_reads_it() {
        for said in [
            "Todo",
            "In progress",
            "Under review",
            "Changes requested",
            "Approved",
            "Submitted",
            "Replaced",
        ] {
            assert_eq!(status(said).as_stored(), said);
        }
        for wrong in ["todo", "In Progress", "Done", "all", ""] {
            assert!(
                serde_json::from_value::<WorkStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (said, param) in [("task", "task"), ("whole_project", "project")] {
            let kind: WorkKind = serde_json::from_value(json!(said)).unwrap();
            assert_eq!(kind.as_param(), param);
            assert_eq!(kind.as_said(), said);
        }
        for (said, for_tasks, for_hand_ins) in [
            ("due_on", Some("dueOn"), None),
            ("created_at", Some("createdOn"), None),
            ("submitted_at", Some("submittedOn"), Some("submittedOn")),
            ("reviewed_at", None, Some("reviewedOn")),
            ("title", Some("title"), None),
            ("status", Some("status"), Some("status")),
            ("version", None, Some("version")),
            ("intern_name", Some("name"), Some("name")),
        ] {
            let sort: WorkSort = serde_json::from_value(json!(said)).unwrap();
            assert_eq!(sort.as_said(), said);
            assert_eq!(sort.for_tasks(), for_tasks, "{said}");
            assert_eq!(sort.for_hand_ins(), for_hand_ins, "{said}");
        }
        for (said, lists_tasks) in [
            ("overdue", true),
            ("awaiting_review", false),
            ("tasks", true),
            ("hand_ins", false),
        ] {
            let view: WorkView = serde_json::from_value(json!(said)).unwrap();
            assert_eq!(view.as_said(), said);
            assert_eq!(view.lists_tasks(), lists_tasks);
        }
    }

    #[test]
    fn a_status_belongs_to_tasks_to_hand_ins_or_to_both() {
        let of_tasks = [
            "Todo",
            "In progress",
            "Under review",
            "Changes requested",
            "Approved",
        ];
        let of_hand_ins = ["Submitted", "Approved", "Changes requested", "Replaced"];
        for said in of_tasks.iter().chain(&of_hand_ins) {
            let asked = Some(status(said));
            assert_eq!(
                WorkView::Tasks.status(asked).is_ok(),
                of_tasks.contains(said),
                "{said}"
            );
            assert_eq!(
                WorkView::HandIns.status(asked).is_ok(),
                of_hand_ins.contains(said),
                "{said}"
            );
            // The two views that are a status themselves take none.
            assert!(WorkView::Overdue.status(asked).is_err());
            assert!(WorkView::AwaitingReview.status(asked).is_err());
        }
        for view in [
            WorkView::Overdue,
            WorkView::AwaitingReview,
            WorkView::Tasks,
            WorkView::HandIns,
        ] {
            assert_eq!(view.status(None), Ok(None));
        }
    }

    fn page_of(days: &[&str], total: u64) -> TaskList {
        let items: Vec<Value> = days
            .iter()
            .enumerate()
            .map(|(number, day)| json!({ "id": format!("TASK-{number}"), "dueOn": day }))
            .collect();
        serde_json::from_value(json!({ "items": items, "total": total })).unwrap()
    }

    #[test]
    fn a_state_is_read_on_only_while_its_rows_are_still_past_their_day() {
        let today = Day::parse("2026-12-25").unwrap();
        // The page ends with a day that has not passed: every overdue row was read.
        let mut state = Scanned::new("Todo");
        state
            .take(
                page_of(&["", "2026-12-01", "2026-12-24", "2026-12-25"], 400),
                today,
            )
            .unwrap();
        assert_eq!(state.overdue.len(), 2, "no day and today are not overdue");
        assert!(state.complete());
        assert!(state.pages_left().is_empty());

        // The page is past its day to the end and the state holds more: read on, to the cap.
        let mut state = Scanned::new("Todo");
        state
            .take(page_of(&["2026-12-01"; 100], 1_240), today)
            .unwrap();
        assert!(!state.complete());
        assert_eq!(state.pages_left(), 2..6);
        let mut state = Scanned::new("Todo");
        state
            .take(page_of(&["2026-12-01"; 100], 230), today)
            .unwrap();
        assert_eq!(state.pages_left(), 2..4);

        // Past its day to the end, and that was all of it.
        let mut state = Scanned::new("Todo");
        state.take(page_of(&["2026-12-01"; 40], 40), today).unwrap();
        assert!(state.complete());
        assert!(state.pages_left().is_empty());

        // Nothing in the state at all.
        let mut state = Scanned::new("Todo");
        state.take(page_of(&[], 0), today).unwrap();
        assert!(state.complete() && state.overdue.is_empty());

        // A page without its rows or its total is not an empty page.
        let broken: TaskList = serde_json::from_value(json!({ "total": 3 })).unwrap();
        assert!(Scanned::new("Todo").take(broken, today).is_err());
        let broken: TaskList = serde_json::from_value(json!({ "items": [] })).unwrap();
        assert!(Scanned::new("Todo").take(broken, today).is_err());
    }
}
