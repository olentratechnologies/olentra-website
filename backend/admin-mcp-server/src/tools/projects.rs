//! The Projects page: `list_intern_projects`.
//!
//! One read for the list, `project.list`. For ONE project (`project_id`) the same read, two
//! small `task.list` reads for its task counts and, on request, `project.plan.get` for an
//! excerpt of its plan, all in one batch. Three things about `project.list` shape this file:
//!
//! - A role with `projects.summary` alone is not refused. It gets rows of six fields, without
//!   members, links or batch, and the `applicationId` filter is ignored for it. So what a role
//!   may see is decided from `whoami` first; a row that arrives without its team is read as
//!   that short form whatever `whoami` said; and nothing that is missing is shown as "none".
//! - With `applicationId` it answers a mentor with an empty list for an intern who is not
//!   theirs. The check from `intern_work_support` stands beside it.
//! - A project's batch is its own. A project without one follows the interns on it.

use std::collections::{BTreeMap, HashMap};

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    applications::SortDirection,
    common::{
        self, Answer, BatchBasis, IdKind, NamedCount, Needs, Part, Read, Scope, Section, ToolError,
        ToolResult, ToolSpec, UNREADABLE, taken, unreadable,
    },
    intern_work_support::{self as support, InternCheck, LinkRow, LinkShown, StatusCounts},
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{self, Day, Page, Tolerant, keep, shown},
    staff_api::{Call, StaffApiError},
};

/// The list, and the project itself when one is opened. `project.list` answers a role that has
/// `projects.read` or `projects.summary`.
const PROJECTS: Section = Section {
    name: "projects",
    needs: Needs::Any(&["projects.read", "projects.summary"]),
    reads: &["project.list"],
};
/// Who is on a project, and everything else a row holds beyond its name, status, progress, due
/// day and role. `project.list` leaves all of that out for a role without `projects.read`, so
/// whether it is there is decided here, from `whoami`.
const MEMBERS: Section = Section {
    name: "members",
    needs: Needs::All(&["projects.read"]),
    reads: &["project.list"],
};
const LINKS: Section = Section {
    name: "links",
    needs: Needs::All(&["projects.read"]),
    reads: &["project.list"],
};
/// How many tasks one project has in each status.
const TASKS: Section = Section {
    name: "tasks",
    needs: Needs::All(&["tasks.read"]),
    reads: &["project.list", "task.list"],
};
const PLAN: Section = Section {
    name: "plan",
    needs: Needs::All(&["projects.read"]),
    reads: &["project.list", "project.plan.get"],
};
const LINK_ADDRESSES: Section = Section {
    name: "link_addresses",
    needs: Needs::All(&["projects.read"]),
    reads: &["project.list"],
};

pub(crate) const LIST_INTERN_PROJECTS: ToolSpec = ToolSpec {
    name: "list_intern_projects",
    sections: &[PROJECTS, MEMBERS, LINKS, TASKS, PLAN, LINK_ADDRESSES],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&LIST_INTERN_PROJECTS];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// `project.list` cuts a search to 120 characters before it uses it.
const SEARCH_MAX_CHARS: usize = 120;
/// What a row of the list shows of who is on a project.
const MEMBER_NAMES_SHOWN: usize = 5;
const TEAM_NAMES_SHOWN: usize = 3;
/// What one project shows. A project holds at most 100 interns and 20 links.
const MEMBERS_SHOWN: usize = 40;
const TEAMS_SHOWN: usize = 10;
const LINKS_SHOWN: usize = 20;
/// The portal takes 5,000 characters for a description.
const DESCRIPTION_CHARS: usize = 1_500;
/// A plan can be 100,000 characters long. An answer shows its start.
const PLAN_EXCERPT_CHARS: usize = 4_000;

const NARROW_BY: &str = "Narrow the list with status, batch, role_id, application_id or search.";
const NARROW_SECTIONS: &str =
    "Ask for fewer sections at a time: list only the ones you need in sections.";
/// What `Needs::All(&["projects.read"])` says, for a reply that came in the short form although
/// `whoami` promised the long one.
const NEEDS_PROJECTS_READ: &str = "This needs the projects.read permission.";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// One page of `project.list`.
    struct ProjectList {
        items: Vec<ProjectRow>,
        total: u64,
        counts: ProjectCounts,
    }
}

keep! {
    struct ProjectCounts {
        /// By status, over every filter of the request but the status itself.
        statuses: BTreeMap<String, u64>,
        /// By the role's name. Empty for a role with `projects.summary` alone.
        programs: BTreeMap<String, u64>,
    }
}

keep! {
    /// One project as `project.list` sends it to a role with `projects.read`: the stored
    /// project with its members, their intern records and its teams joined on. A role with
    /// `projects.summary` alone gets the id, name, status, progress, due day and role only.
    /// Who may use which link, the GitHub state of a repository, who added whom and the ids of
    /// what the project was copied from or assigned by are left out by not being here.
    struct ProjectRow {
        id: String,
        name: String,
        description: String,
        status: String,
        /// 0 to 100.
        progress: f64,
        due_on: String,
        /// A day, unlike a task's `createdOn`.
        created_on: String,
        /// The role's name.
        program: String,
        program_id: String,
        /// The project's own batch. A project without one follows the interns on it.
        batch: String,
        /// `project`: handed in whole, once by each intern. `tasks`: task by task.
        hand_in: String,
        has_plan: bool,
        /// `true`: interns do not see the plan.
        plan_hidden: bool,
        /// Made in Test mode.
        test: bool,
        /// The application ids of the interns on it. Not sent with `projects.summary` alone.
        team: Vec<String>,
        /// Not stored at all on a project nobody put a link on.
        links: Vec<LinkRow>,
        members: Vec<MemberRow>,
        team_interns: Vec<TeamIntern>,
        /// Only sent for a project that teams are on.
        resource_teams: Vec<ResourceTeam>,
    }
}

keep! {
    /// An intern on a project: their application. College, role, schedule and GitHub login are
    /// not read.
    struct MemberRow {
        id: String,
        name: String,
        email: String,
    }
}

keep! {
    /// The intern record of a member.
    struct TeamIntern {
        application_id: String,
        status: String,
        batch: String,
        end_on: String,
    }
}

keep! {
    /// A team that is on the project. Its members are listed by `list_teams`.
    struct ResourceTeam {
        id: String,
        name: String,
        status: String,
    }
}

keep! {
    /// What is read of `task.list` where only its numbers are wanted: the row it has to send
    /// along is not read at all.
    struct TaskNumbers {
        total: u64,
        counts: StatusCounts,
    }
}

keep! {
    /// `project.plan.get`. An empty text means that the project has no plan.
    struct PlanReply {
        markdown: String,
        visible_to_interns: bool,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

/// How much of a project a reply holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Form {
    /// Everything: the role has `projects.read`.
    Full,
    /// Name, status, progress, due day and role: the role has `projects.summary` alone.
    Short,
}

shown! {
    /// One project: a row of the list, or the project that was opened.
    struct ProjectShown {
        project_id: String,
        name: String,
        status: String,
        /// 0 to 100.
        progress_percent: u64,
        due_on: String,
        /// Whole days since the due day, on a project that is not completed.
        days_overdue: u64,
        created_on: String,
        /// The role's name.
        role: String,
        role_id: String,
        /// The project's own batch. Left out for a project without one, which then counts in
        /// the batch of the interns on it.
        batch: String,
        /// `whole_project`: each intern hands the project in once. `task_by_task` otherwise.
        hand_in: String,
        has_plan: bool,
        /// Only on a project with a plan. `false`: interns do not see it.
        plan_visible_to_interns: bool,
        /// `true` on a project made in Test mode. Left out otherwise.
        test_project: bool,
        member_count: usize,
        /// In a list: the first names. One project lists its members in full.
        member_names: Vec<String>,
        team_names: Vec<String>,
        link_count: usize,
        /// Only on the one project that was opened.
        description: String,
        teams: Vec<TeamShown>,
    }
}

shown! {
    struct TeamShown {
        team_id: String,
        name: String,
        status: String,
    }
}

shown! {
    struct MemberShown {
        application_id: String,
        name: String,
        email: String,
        /// Where the internship stands: `Active`, `Paused`, `Completed` or `Dropped`.
        intern_status: String,
        /// The batch on the intern's record.
        batch: String,
        /// The last day of the internship.
        end_on: String,
    }
}

#[derive(Serialize)]
struct MembersShown {
    members: Vec<MemberShown>,
    member_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_members: Option<usize>,
}

#[derive(Serialize)]
struct LinksShown {
    links: Vec<LinkShown>,
    #[serde(skip_serializing_if = "Option::is_none")]
    more_links: Option<usize>,
}

/// How many tasks of one kind a project has, and in which states.
#[derive(Serialize)]
struct TaskNumbersShown {
    total: u64,
    statuses: Vec<NamedCount>,
}

#[derive(Serialize)]
struct ProjectTasksShown {
    /// The ordinary tasks.
    tasks: Part<TaskNumbersShown>,
    /// One per intern, on a project that is handed in whole. Todo and In progress there mean
    /// "not handed in yet".
    #[serde(skip_serializing_if = "Option::is_none")]
    whole_project_hand_ins: Option<Part<TaskNumbersShown>>,
}

shown! {
    struct PlanShown {
        /// `false`: the project has no plan.
        on_record: bool,
        /// The start of the plan.
        excerpt: String,
        /// How long the whole plan is, in characters.
        characters: usize,
        /// `false` when the plan goes on beyond the excerpt.
        complete: bool,
        visible_to_interns: bool,
    }
}

/// What was listed, said back.
#[derive(Serialize)]
struct FiltersShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    application_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    without_batch: Option<bool>,
    sort_by: &'static str,
    sort_dir: &'static str,
}

#[derive(Serialize)]
struct CountsShown {
    statuses: Vec<NamedCount>,
    /// By the role's name. Not told to a role with `projects.summary` alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    roles: Option<Vec<NamedCount>>,
    counted: &'static str,
}

/// `whole_project` or `task_by_task`, from how the portal stores it.
fn shown_hand_in(stored: Option<&str>) -> Option<String> {
    match stored.map(str::trim) {
        Some("project") => Some("whole_project".to_owned()),
        Some("tasks") => Some("task_by_task".to_owned()),
        _ => None,
    }
}

/// How many days a project is past its due day. A completed project is never overdue, as on
/// the dashboard.
fn project_days_overdue(row: &ProjectRow, today: Day) -> Option<u64> {
    let completed = row
        .status
        .as_deref()
        .is_some_and(|status| status.trim().eq_ignore_ascii_case("Completed"));
    let due = row.due_on.as_deref().and_then(support::day_of)?;
    // Without a status nothing says that the project is still open.
    (row.status.is_some() && !completed)
        .then(|| support::days_between(due, today))
        .flatten()
        .filter(|days| *days > 0)
}

/// Whether a row came in the short form: without its team and without its members. The long
/// form always has both, also for a project nobody is on.
fn is_short(row: &ProjectRow) -> bool {
    row.team.is_none() && row.members.is_none()
}

/// One project. `opened` is whether it is the one project of the answer, which then also
/// shows its description and its teams, and leaves the names of its members to their section.
fn shown_project(
    row: &ProjectRow,
    today: Day,
    form: Form,
    opened: bool,
    scrub: Scrub,
) -> ProjectShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let id = |value: &Option<String>| common::id_field(value.clone(), scrub);
    let short = ProjectShown {
        project_id: id(&row.id),
        name: text(&row.name, support::NAME_CHARS),
        status: text(&row.status, support::STATUS_CHARS),
        progress_percent: row
            .progress
            .map(|progress| progress.clamp(0.0, 100.0).round())
            .and_then(u64::from_f64),
        due_on: text(&row.due_on, support::WHEN_CHARS),
        days_overdue: project_days_overdue(row, today),
        role: text(&row.program, support::NAME_CHARS),
        ..ProjectShown::default()
    };
    if form == Form::Short {
        return short;
    }
    let names = |most: usize| {
        row.members.as_ref().filter(|_| !opened).map(|members| {
            members
                .iter()
                .take(most)
                .filter_map(|member| text(&member.name, support::NAME_CHARS))
                .collect()
        })
    };
    let has_plan = row.has_plan;
    ProjectShown {
        created_on: text(&row.created_on, support::WHEN_CHARS),
        role_id: id(&row.program_id),
        batch: text(&row.batch, common::BATCH_NAME_MAX_CHARS),
        hand_in: shown_hand_in(row.hand_in.as_deref()),
        has_plan,
        plan_visible_to_interns: has_plan
            .filter(|has_plan| *has_plan)
            .map(|_| row.plan_hidden != Some(true)),
        test_project: row.test.filter(|test| *test),
        member_count: row
            .team
            .as_ref()
            .map(Vec::len)
            .or(row.members.as_ref().map(Vec::len)),
        member_names: names(MEMBER_NAMES_SHOWN),
        team_names: row
            .resource_teams
            .as_ref()
            .filter(|_| !opened)
            .map(|teams| {
                teams
                    .iter()
                    .take(TEAM_NAMES_SHOWN)
                    .filter_map(|team| text(&team.name, support::NAME_CHARS))
                    .collect()
            }),
        // A project nobody put a link on has no list of links at all.
        link_count: Some(row.links.as_ref().map_or(0, Vec::len)),
        description: text(&row.description, DESCRIPTION_CHARS).filter(|_| opened),
        teams: row.resource_teams.as_ref().filter(|_| opened).map(|teams| {
            teams
                .iter()
                .take(TEAMS_SHOWN)
                .map(|team| TeamShown {
                    team_id: id(&team.id),
                    name: text(&team.name, support::NAME_CHARS),
                    status: text(&team.status, support::STATUS_CHARS),
                })
                .collect()
        }),
        ..short
    }
}

/// Who is on a project, each with where their internship stands. `None` when the reply has no
/// list of members.
fn shown_members(row: &ProjectRow, scrub: Scrub) -> Option<MembersShown> {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let members = row.members.as_ref()?;
    let interns: HashMap<&str, &TeamIntern> = row
        .team_interns
        .iter()
        .flatten()
        .filter_map(|intern| Some((intern.application_id.as_deref()?, intern)))
        .collect();
    let shown = members
        .iter()
        .take(MEMBERS_SHOWN)
        .map(|member| {
            let intern = member.id.as_deref().and_then(|id| interns.get(id).copied());
            MemberShown {
                application_id: common::id_field(member.id.clone(), scrub),
                name: text(&member.name, support::NAME_CHARS),
                email: common::email_field(member.email.clone(), scrub),
                intern_status: intern
                    .and_then(|intern| text(&intern.status, support::STATUS_CHARS)),
                batch: intern.and_then(|intern| text(&intern.batch, common::BATCH_NAME_MAX_CHARS)),
                end_on: intern.and_then(|intern| text(&intern.end_on, support::WHEN_CHARS)),
            }
        })
        .collect();
    Some(MembersShown {
        members: shown,
        member_count: members.len(),
        more_members: more_than(members.len(), MEMBERS_SHOWN),
    })
}

/// A project's links: kind, label and site, and `with_addresses` the whole link and its note.
fn shown_links(row: &ProjectRow, with_addresses: bool, scrub: Scrub) -> LinksShown {
    // A project nobody put a link on has no list of links at all.
    let links = row.links.as_deref().unwrap_or_default();
    LinksShown {
        links: links
            .iter()
            .take(LINKS_SHOWN)
            .map(|link| support::shown_link(link, with_addresses, scrub))
            .collect(),
        more_links: more_than(links.len(), LINKS_SHOWN),
    }
}

fn shown_numbers(
    read: &Result<TaskNumbers, StaffApiError>,
    scrub: Scrub,
) -> Part<TaskNumbersShown> {
    match read {
        Err(failure) => Part::failed(failure),
        Ok(numbers) => Part::told(numbers.total.and_then(|total| {
            let statuses = numbers.counts.as_ref()?.statuses.clone()?;
            Some(TaskNumbersShown {
                total,
                statuses: common::named_counts(statuses, scrub),
            })
        })),
    }
}

/// The start of a plan. `None` when the reply has no text at all, not even an empty one.
fn shown_plan(plan: &PlanReply, scrub: Scrub) -> Option<PlanShown> {
    let markdown = plan.markdown.as_deref()?;
    if markdown.trim().is_empty() {
        return Some(PlanShown {
            on_record: Some(false),
            ..PlanShown::default()
        });
    }
    let characters = markdown.trim().chars().count();
    Some(PlanShown {
        on_record: Some(true),
        excerpt: common::text_field(Some(markdown.to_owned()), PLAN_EXCERPT_CHARS, scrub),
        characters: Some(characters),
        complete: Some(characters <= PLAN_EXCERPT_CHARS),
        visible_to_interns: plan.visible_to_interns,
    })
}

/// How many of `all` are left out when `shown` are shown; `None` when none are.
fn more_than(all: usize, shown: usize) -> Option<usize> {
    Some(all.saturating_sub(shown)).filter(|more| *more > 0)
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

/// Where a project stands. `project.list` compares without regard to case; the staff API takes
/// these spellings only.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum ProjectStatus {
    Planning,
    #[serde(rename = "In progress")]
    InProgress,
    #[serde(rename = "In review")]
    InReview,
    Completed,
}

impl ProjectStatus {
    /// The status as the portal stores it, and as an answer says it back.
    const fn as_stored(self) -> &'static str {
        match self {
            Self::Planning => "Planning",
            Self::InProgress => "In progress",
            Self::InReview => "In review",
            Self::Completed => "Completed",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum ProjectSort {
    CreatedOn,
    DueOn,
    Name,
    Progress,
    Status,
    Role,
}

impl ProjectSort {
    const fn as_said(self) -> &'static str {
        match self {
            Self::CreatedOn => "created_on",
            Self::DueOn => "due_on",
            Self::Name => "name",
            Self::Progress => "progress",
            Self::Status => "status",
            Self::Role => "role",
        }
    }

    const fn as_param(self) -> &'static str {
        match self {
            Self::CreatedOn => "createdOn",
            Self::DueOn => "dueOn",
            Self::Name => "name",
            Self::Progress => "progress",
            Self::Status => "status",
            Self::Role => "program",
        }
    }

    /// The direction a sort has when none is asked for: the newest and the furthest along
    /// first, everything else from A to Z and from the earliest day on.
    const fn natural_direction(self) -> SortDirection {
        match self {
            Self::CreatedOn | Self::Progress => SortDirection::Desc,
            Self::DueOn | Self::Name | Self::Status | Self::Role => SortDirection::Asc,
        }
    }
}

const fn said_direction(direction: SortDirection) -> &'static str {
    match direction {
        SortDirection::Asc => "asc",
        SortDirection::Desc => "desc",
    }
}

// The parts of one project's answer. (Not a doc comment: it would be served to the client as
// the description of every item of `sections`, beside the argument's own.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum ProjectSection {
    Members,
    Links,
    Tasks,
    Plan,
    LinkAddresses,
}

impl ProjectSection {
    /// Every part, in the order an answer is put together.
    const ALL: [Self; 5] = [
        Self::Members,
        Self::Links,
        Self::Tasks,
        Self::Plan,
        Self::LinkAddresses,
    ];

    /// What an answer holds when `sections` is left out. The plan's text and the addresses of
    /// the links come only when asked for.
    const DEFAULT: [Self; 3] = [Self::Members, Self::Links, Self::Tasks];

    /// The part's name in the answer, what it needs from the role and what it reads.
    const fn spec(self) -> &'static Section {
        match self {
            Self::Members => &MEMBERS,
            Self::Links => &LINKS,
            Self::Tasks => &TASKS,
            Self::Plan => &PLAN,
            Self::LinkAddresses => &LINK_ADDRESSES,
        }
    }
}

/// The arguments of `list_intern_projects`. Every one is optional; the comments are what an AI
/// model reads. It has no `Debug`: a search can be a person's name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListInternProjectsArgs {
    /// Opens this one project instead of listing: the project_id shown in the rows. It starts
    /// with "PRJ-". Only sections can be combined with it.
    #[serde(default)]
    #[schemars(with = "String")]
    pub project_id: Option<String>,
    /// Only with project_id: the parts to return beside the project itself. Left out or empty:
    /// members, links and tasks. members: who is on it (application_id, name, email, where
    /// their internship stands, their batch and last day). links: each link's kind, label and
    /// the site it is on. tasks: how many tasks it has in each status and, for a project that
    /// is handed in whole, how many interns have handed it in (Todo and In progress there mean
    /// not handed in yet). Only when listed here: plan (the first 4,000 characters of the
    /// project plan and how long it is) and link_addresses (the whole address and the note of
    /// each link interns can see; a link for staff only never shows its address).
    #[serde(default)]
    #[schemars(with = "Vec<ProjectSection>")]
    pub sections: Option<Vec<ProjectSection>>,
    /// Only projects in this status. Left out: every status.
    #[serde(default)]
    #[schemars(with = "ProjectStatus")]
    pub status: Option<ProjectStatus>,
    /// The batch, by its name (for example "Batch 2"), or "all" for every batch. A project
    /// counts in its own batch, and one without a batch in the batch of the interns on it.
    /// Left out: the current batch (the one new applications go to, which may have no projects
    /// yet) when browsing, and every batch when search or application_id is given.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// Only projects of this internship role: the role_id shown in the rows, for example
    /// software-engineer. Not the role's name.
    #[serde(default)]
    #[schemars(with = "String")]
    pub role_id: Option<String>,
    /// Only the projects this intern is on: the application_id that list_interns shows. It
    /// starts with "OL-". Every batch is looked in; batch cannot be combined with it.
    #[serde(default)]
    #[schemars(with = "String")]
    pub application_id: Option<String>,
    /// Text to look for in the project's name, description, role and status and in its
    /// members' names and emails (any part, upper or lower case). At most 120 characters. With
    /// search and no batch, every batch is searched.
    #[serde(default)]
    #[schemars(with = "String")]
    pub search: Option<String>,
    /// true: only projects that have no batch of their own, from every batch. Cannot be false,
    /// and cannot be combined with batch.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub without_batch: Option<bool>,
    /// What to sort by. Left out: created_on.
    #[serde(default)]
    #[schemars(with = "ProjectSort")]
    pub sort_by: Option<ProjectSort>,
    /// Sort direction. Left out: desc for created_on and progress (the newest and the furthest
    /// along first), asc for the others.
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

#[tool_router(router = tool_router_projects, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "list_intern_projects",
        title = "Interns' projects",
        description = "Projects page: lists the interns' projects, or opens one. Returns one \
            row per project (project_id, name, status, progress_percent, due day, days_overdue, \
            role, batch, how it is handed in, member_count and first member names, teams, \
            link_count), a page block with the total, counts per status and role, and the \
            filters applied. With project_id it returns that one project with its description \
            and the sections asked for: members, links (kind, label and site), task counts, and \
            on request an excerpt of its plan or the links' addresses. Use it for how projects \
            are going, what is due, who is on a project, and which projects an intern is on \
            (application_id). Without batch it lists the current batch, and every batch with \
            search or application_id. A mentor sees only projects their own interns are on. \
            Needs the projects.read permission; with projects.summary alone it returns name, \
            status, progress, due day and role only. Task counts need tasks.read.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_intern_projects(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<ListInternProjectsArgs>,
    ) -> CallToolResult {
        common::finished(projects(&ctx, args).await)
    }
}

/// The portal takes everybody else's interns, and their work, off what a mentor is sent.
const MENTOR_SEES: &str = "This key is a mentor's: only your own interns are named and counted \
    on a project, and task counts are of their tasks alone. Others may be on it too.";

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

async fn projects(ctx: &Ctx, args: ListInternProjectsArgs) -> ToolResult {
    match support::optional_id(IdKind::Project, args.project_id.clone())? {
        Some(project_id) => one(ctx, project_id, args).await,
        None => list(ctx, args).await,
    }
}

// ---------------------------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------------------------

async fn list(ctx: &Ctx, args: ListInternProjectsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    if args.sections.is_some() {
        return Err(ToolError::invalid(
            "sections can only be combined with project_id: it names the parts of one project. \
             Pass the project_id of a row, or leave sections out.",
        ));
    }
    let application_id = support::optional_id(IdKind::Application, args.application_id)?;
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let role_id = common::plain_id_arg("role_id", args.role_id)?;
    let search = common::text_arg("search", args.search, SEARCH_MAX_CHARS)?;
    let without_batch = common::only_true(
        "without_batch",
        args.without_batch,
        "it lists only projects that have no batch of their own",
    )?;
    // `project.list` drops its batch filters when it is asked for one intern's projects, and
    // an answer must not name a batch that was not applied.
    if application_id.is_some() && (batch.is_some() || without_batch) {
        return Err(ToolError::invalid(
            "batch and without_batch cannot be combined with application_id: the projects of \
             one intern are looked up in every batch. Leave them out.",
        ));
    }
    if without_batch && batch.is_some() {
        return Err(ToolError::invalid(
            "without_batch lists the projects that have no batch of their own, from every \
             batch, so batch cannot be combined with it. Leave one of the two out.",
        ));
    }
    let (page, page_size) = common::page_args(
        args.page,
        args.page_size,
        DEFAULT_PAGE_SIZE,
        LARGEST_PAGE_SIZE,
    )?;
    let status = args.status.map(ProjectStatus::as_stored);
    let sort_by = args.sort_by.unwrap_or(ProjectSort::CreatedOn);
    let sort_dir = args.sort_dir.unwrap_or(sort_by.natural_direction());

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let unavailable = |reason: String| -> ToolResult {
        Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(PROJECTS.name, reason)
            .finish(ctx))
    };
    if let Some(reason) = PROJECTS.refusal(&who) {
        return unavailable(reason);
    }
    let members_refused = MEMBERS.refusal(&who);
    // For a role with `projects.summary` alone the staff API ignores the intern and lists every
    // project. That must not be passed off as the projects of one intern.
    if application_id.is_some()
        && let Some(reason) = members_refused.clone()
    {
        return unavailable(reason);
    }

    // A text or an intern is something to look up: without a batch, every batch is looked in.
    // "Without a batch of their own" is a question across batches as well.
    let looking_up = search.is_some() || application_id.is_some();
    let asked_batch = if without_batch {
        Some("all".to_owned())
    } else {
        batch
    };
    let mut scope =
        Scope::for_batch(ctx, &who, asked_batch, looking_up, BatchBasis::Project).await?;

    // Never `taskId`: it filters nothing and switches the real/test filter off.
    let call = Call::new("project.list")
        .param("page", page)
        .param("pageSize", page_size)
        .param_if("status", status)
        .param_if("programId", role_id.as_deref())
        .param_if("batch", scope.batch())
        .param_if("noBatch", without_batch.then_some(true))
        .param_if("search", search.as_deref())
        .param_if("applicationId", application_id.as_deref())
        .param("sortField", sort_by.as_param())
        .param("sortDirection", said_direction(sort_dir));
    // About one intern, an empty list needs the check beside it.
    let check = application_id
        .as_deref()
        .filter(|_| support::can_check_intern(&who))
        .map(support::intern_check);
    let checked = check.is_some();
    let calls: Vec<Call> = std::iter::once(call).chain(check).collect();
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let list = taken::<ProjectList>(ctx, &mut replies, &mut sent)
        .await
        .map_err(too_large)?;
    let check: Read<InternCheck> = if checked {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    let mut rows = common::required(list.items)?;
    let mut total = common::required(list.total)?;

    // The short form, whatever `whoami` said half a minute ago.
    let short = members_refused.is_some() || (!rows.is_empty() && rows.iter().all(is_short));
    let form = if short { Form::Short } else { Form::Full };
    let members_refused = members_refused.or(short.then(|| NEEDS_PROJECTS_READ.to_owned()));
    if let Some(id) = application_id.as_deref() {
        if let Some(reason) = members_refused.clone() {
            return unavailable(reason);
        }
        // A mentor is also sent the projects this intern shares with one of their own interns,
        // with this intern taken off the team. Such a row does not say that the intern is on
        // the project, so it is not listed as theirs.
        let sent_rows = rows.len();
        rows.retain(|row| {
            row.team
                .as_ref()
                .is_some_and(|team| team.iter().any(|member| member == id))
        });
        if rows.len() != sent_rows {
            total = u64::try_from(rows.len()).unwrap_or(u64::MAX);
        }
    }
    if total == 0 {
        scope.nothing_found(ctx).await?;
    }

    let scrub = Scrub::masking_phones();
    let intern = match application_id.as_deref() {
        Some(id) => support::checked_intern(id, check, rows.is_empty(), "projects", scrub)?,
        None => None,
    };
    let today = who.today;
    let statuses = list
        .counts
        .as_ref()
        .and_then(|counts| counts.statuses.clone());
    let roles = list
        .counts
        .and_then(|counts| counts.programs)
        .filter(|_| form == Form::Full);
    let mut answer = Answer::new(scope)
        .rows(
            PROJECTS.name,
            rows.iter()
                .map(|row| shown_project(row, today, form, false, scrub)),
            Page::new(page, page_size, total),
        )
        .section(
            "filters",
            FiltersShown {
                status,
                role_id,
                application_id,
                search,
                without_batch: without_batch.then_some(true),
                sort_by: sort_by.as_said(),
                sort_dir: said_direction(sort_dir),
            },
        )
        .narrow_by(NARROW_BY);
    answer = match statuses {
        Some(statuses) => answer.section(
            "counts",
            CountsShown {
                statuses: common::named_counts(statuses, scrub),
                roles: roles.map(|roles| common::named_counts(roles, scrub)),
                counted: "projects that match the other filters, in every status",
            },
        ),
        // The list stands without its counts, but they are not passed off as zero.
        None => answer.failed("counts", &UNREADABLE),
    };
    if let Some(reason) = members_refused {
        answer = answer.unavailable(MEMBERS.name, reason);
    }
    if let Some(intern) = intern {
        answer = answer.section("intern", intern);
    }
    if who.mentoring {
        answer = answer.section("note", MENTOR_SEES);
    }
    Ok(answer.finish(ctx))
}

// ---------------------------------------------------------------------------------------------
// One project
// ---------------------------------------------------------------------------------------------

/// The arguments that only make sense for the list, by name, as far as they were given.
fn list_arguments(args: &ListInternProjectsArgs) -> Vec<&'static str> {
    [
        ("status", args.status.is_some()),
        ("batch", args.batch.is_some()),
        ("role_id", args.role_id.is_some()),
        ("application_id", args.application_id.is_some()),
        ("search", args.search.is_some()),
        ("without_batch", args.without_batch.is_some()),
        ("sort_by", args.sort_by.is_some()),
        ("sort_dir", args.sort_dir.is_some()),
        ("page", args.page.is_some()),
        ("page_size", args.page_size.is_some()),
    ]
    .into_iter()
    .filter_map(|(name, given)| given.then_some(name))
    .collect()
}

async fn one(ctx: &Ctx, project_id: String, args: ListInternProjectsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let beside = list_arguments(&args);
    if !beside.is_empty() {
        return Err(ToolError::invalid(format!(
            "project_id opens one project, so {} cannot be combined with it. Leave {} out, or \
             leave project_id out to list projects.",
            beside.join(", "),
            if beside.len() == 1 { "it" } else { "them" }
        )));
    }
    // In the order an answer is put together, each part once.
    let named = args.sections.unwrap_or_default();
    let asked: Vec<ProjectSection> = if named.is_empty() {
        ProjectSection::DEFAULT.to_vec()
    } else {
        ProjectSection::ALL
            .into_iter()
            .filter(|section| named.contains(section))
            .collect()
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    if let Some(reason) = PROJECTS.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable("project", reason)
            .finish(ctx));
    }
    let refused: Vec<(ProjectSection, String)> = asked
        .iter()
        .filter_map(|section| Some((*section, section.spec().refusal(&who)?)))
        .collect();
    let reads = |section: ProjectSection| {
        asked.contains(&section) && !refused.iter().any(|(refused, _)| *refused == section)
    };

    // One batch: the project, its task numbers and its plan. Never `taskId` on `project.list`,
    // never `id` or `taskId` on `task.list`.
    let numbers = |kind: &str| {
        Call::new("task.list")
            .param("projectId", project_id.as_str())
            .param("kind", kind)
            .param("page", 1)
            .param("pageSize", 1)
    };
    let mut calls = vec![
        Call::new("project.list")
            .param("id", project_id.as_str())
            .param("page", 1)
            .param("pageSize", 1),
    ];
    if reads(ProjectSection::Tasks) {
        calls.push(numbers("task"));
        calls.push(numbers("project"));
    }
    if reads(ProjectSection::Plan) {
        calls.push(Call::new("project.plan.get").param("projectId", project_id.as_str()));
    }
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let list = taken::<ProjectList>(ctx, &mut replies, &mut sent).await?;
    let (tasks, whole): (Read<TaskNumbers>, Read<TaskNumbers>) = if reads(ProjectSection::Tasks) {
        (
            Some(taken(ctx, &mut replies, &mut sent).await),
            Some(taken(ctx, &mut replies, &mut sent).await),
        )
    } else {
        (None, None)
    };
    let plan: Read<PlanReply> = if reads(ProjectSection::Plan) {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    let row = common::required(list.items)?
        .into_iter()
        .next()
        .ok_or_else(|| {
            ToolError::not_found(
                "No project with this project_id is visible to this role. Check the id with \
                 list_intern_projects; a mentor sees only the projects their own interns are on.",
            )
        })?;
    // The staff API was asked for one project by its id, and anything else is not an answer.
    if row.id.as_deref() != Some(project_id.as_str()) {
        return Err(unreadable());
    }
    // The short form, whatever `whoami` said half a minute ago.
    let form = if MEMBERS.refusal(&who).is_some() || is_short(&row) {
        Form::Short
    } else {
        Form::Full
    };
    let needs_long_form = |section: ProjectSection| {
        form == Form::Short
            && matches!(
                section,
                ProjectSection::Members
                    | ProjectSection::Links
                    | ProjectSection::Plan
                    | ProjectSection::LinkAddresses
            )
    };

    let scrub = Scrub::masking_phones();
    let handed_in_whole = row.hand_in.as_deref().map(str::trim) == Some("project");
    let mut answer = Answer::new(Scope::without_batch(&who))
        .section("project", shown_project(&row, who.today, form, true, scrub))
        .narrow_by(NARROW_SECTIONS)
        .with_budget(shape::TARGET_BYTES)
        .shortening_long_texts();
    for section in &asked {
        let name = section.spec().name;
        if let Some((_, reason)) = refused.iter().find(|(refused, _)| refused == section) {
            answer = answer.unavailable(name, reason.clone());
            continue;
        }
        if needs_long_form(*section) {
            answer = answer.unavailable(name, NEEDS_PROJECTS_READ);
            continue;
        }
        answer = match section {
            ProjectSection::Members => match shown_members(&row, scrub) {
                Some(members) => answer.section(name, members),
                None => answer.failed(name, &UNREADABLE),
            },
            ProjectSection::Links => answer.section(name, shown_links(&row, false, scrub)),
            ProjectSection::LinkAddresses => answer.section(name, shown_links(&row, true, scrub)),
            ProjectSection::Tasks => match (&tasks, &whole) {
                (Some(tasks), Some(whole)) => {
                    let hand_ins = shown_numbers(whole, scrub);
                    // Said for a project that is handed in whole, and for any project that has
                    // such hand-ins all the same.
                    let any = matches!(&hand_ins, Part::Told(numbers) if numbers.total > 0);
                    answer.section(
                        name,
                        ProjectTasksShown {
                            tasks: shown_numbers(tasks, scrub),
                            // The short form does not say how a project is handed in.
                            whole_project_hand_ins: (handed_in_whole || any || form == Form::Short)
                                .then_some(hand_ins),
                        },
                    )
                }
                _ => answer.failed(name, &UNREADABLE),
            },
            ProjectSection::Plan => match &plan {
                Some(Ok(plan)) => match shown_plan(plan, scrub) {
                    Some(plan) => answer.section(name, plan),
                    None => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
        };
    }
    if who.mentoring {
        answer = answer.section("note", MENTOR_SEES);
    }
    Ok(answer.finish(ctx))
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

    const LIST: &str = include_str!("../../tests/fixtures/projects__project_list.json");
    const SHORT: &str = include_str!("../../tests/fixtures/projects__project_list_summary.json");
    const NUMBERS: &str = include_str!("../../tests/fixtures/projects__task_list_counts.json");
    const WHOLE: &str =
        include_str!("../../tests/fixtures/projects__task_list_counts_whole_project.json");
    const PLAN_FIXTURE: &str = include_str!("../../tests/fixtures/projects__project_plan_get.json");

    fn today() -> Day {
        Day::parse("2026-12-25").unwrap()
    }

    fn names(shown: &Value) -> Vec<&str> {
        let mut names: Vec<&str> = shown
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        names.sort_unstable();
        names
    }

    fn row(fixture: &str, index: usize) -> ProjectRow {
        let list: ProjectList = serde_json::from_str(fixture).unwrap();
        list.items.unwrap().into_iter().nth(index).unwrap()
    }

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<ProjectList>(LIST);
        shape::assert_tolerant::<ProjectList>(SHORT);
        shape::assert_tolerant::<TaskNumbers>(NUMBERS);
        shape::assert_tolerant::<TaskNumbers>(WHOLE);
        shape::assert_tolerant::<PlanReply>(PLAN_FIXTURE);
    }

    #[test]
    fn a_row_keeps_what_a_list_shows_and_nothing_else() {
        let scrub = Scrub::masking_phones();
        let shown = serde_json::to_value(shown_project(
            &row(LIST, 0),
            today(),
            Form::Full,
            false,
            scrub,
        ))
        .unwrap();
        assert_eq!(
            names(&shown),
            [
                "batch",
                "created_on",
                "days_overdue",
                "due_on",
                "hand_in",
                "has_plan",
                "link_count",
                "member_count",
                "member_names",
                "name",
                "plan_visible_to_interns",
                "progress_percent",
                "project_id",
                "role",
                "role_id",
                "status",
                "team_names",
            ]
        );
        assert_eq!(shown["days_overdue"], 5);
        assert_eq!(shown["progress_percent"], 40);
        assert_eq!(shown["hand_in"], "task_by_task");

        // The one project that was opened: its description and its teams, and no names of
        // members, which have a section of their own.
        let opened = serde_json::to_value(shown_project(
            &row(LIST, 0),
            today(),
            Form::Full,
            true,
            scrub,
        ))
        .unwrap();
        assert!(opened.get("member_names").is_none() && opened.get("team_names").is_none());
        assert!(
            opened["description"]
                .as_str()
                .unwrap()
                .starts_with("Rebuild the status page")
        );
        assert_eq!(
            opened["teams"],
            json!([{
                "team_id": "TEAM-44444444-5555-4666-8777-000000000001",
                "name": "Team Falcon",
                "status": "Active"
            }])
        );
    }

    #[test]
    fn the_short_form_shows_six_fields_whatever_arrives() {
        let scrub = Scrub::masking_phones();
        let six = [
            "due_on",
            "name",
            "progress_percent",
            "project_id",
            "role",
            "status",
        ];
        // What a role with projects.summary alone is sent.
        let shown = serde_json::to_value(shown_project(
            &row(SHORT, 2),
            today(),
            Form::Short,
            false,
            scrub,
        ))
        .unwrap();
        assert_eq!(names(&shown), six);
        // And a whole row, were it sent to such a role all the same.
        let shown = serde_json::to_value(shown_project(
            &row(LIST, 2),
            today(),
            Form::Short,
            true,
            scrub,
        ))
        .unwrap();
        assert_eq!(names(&shown), six);
        assert!(is_short(&row(SHORT, 0)));
        assert!(!is_short(&row(LIST, 0)));
        assert!(
            !is_short(&row(LIST, 2)),
            "a project nobody is on still has its empty team"
        );
    }

    #[test]
    fn a_project_is_overdue_only_while_it_is_not_completed() {
        let overdue = |status: Value, due: &str| {
            let row: ProjectRow =
                serde_json::from_value(json!({ "status": status, "dueOn": due })).unwrap();
            project_days_overdue(&row, today())
        };
        assert_eq!(overdue(json!("In progress"), "2026-12-20"), Some(5));
        assert_eq!(overdue(json!("Planning"), "2026-12-24"), Some(1));
        assert_eq!(overdue(json!("In review"), "2026-11-25"), Some(30));
        assert_eq!(
            overdue(json!("In progress"), "2026-12-25"),
            None,
            "due today"
        );
        assert_eq!(overdue(json!("In progress"), "2027-01-10"), None);
        assert_eq!(overdue(json!("Completed"), "2026-10-01"), None);
        assert_eq!(overdue(json!(" completed "), "2026-10-01"), None);
        // No status, no readable day: nothing is made up.
        assert_eq!(overdue(Value::Null, "2026-10-01"), None);
        assert_eq!(overdue(json!("In progress"), "soon"), None);
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let scrub = Scrub::masking_phones();
        let row: ProjectRow = serde_json::from_value(json!({
            "id": "PRJ-1",
            "name": "Portal",
            "team": [],
            "members": []
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_project(&row, today(), Form::Full, false, scrub)).unwrap(),
            json!({
                "project_id": "PRJ-1",
                "name": "Portal",
                "member_count": 0,
                "member_names": [],
                "link_count": 0
            }),
            "no status, no progress, no plan and no batch are not Planning, 0, none and all"
        );
        // Progress is a share of a hundred, whatever number arrives.
        for (sent, shown) in [
            (json!(0), json!(0)),
            (json!(40), json!(40)),
            (json!(80.4), json!(80)),
            (json!(99.5), json!(100)),
            (json!(250), json!(100)),
            (json!(-3), json!(0)),
        ] {
            let row: ProjectRow = serde_json::from_value(json!({ "progress": sent })).unwrap();
            let project =
                serde_json::to_value(shown_project(&row, today(), Form::Short, false, scrub))
                    .unwrap();
            assert_eq!(project["progress_percent"], shown, "{sent}");
        }
        let row: ProjectRow = serde_json::from_value(json!({ "progress": "half" })).unwrap();
        assert!(
            shown_project(&row, today(), Form::Short, false, scrub)
                .progress_percent
                .is_none()
        );
    }

    #[test]
    fn members_are_shown_with_where_their_internship_stands() {
        let scrub = Scrub::masking_phones();
        let members = serde_json::to_value(shown_members(&row(LIST, 0), scrub).unwrap()).unwrap();
        assert_eq!(
            members,
            json!({
                "member_count": 2,
                "members": [
                    {
                        "application_id": "OL-0b1e2f3a-4567-4901-a345-678901234567",
                        "name": "Asha Verma",
                        "email": "asha.verma@example.com",
                        "intern_status": "Active",
                        "batch": "Batch 1",
                        "end_on": "2027-01-11"
                    },
                    {
                        "application_id": "OL-1c2d3e4f-5678-4012-b456-789012345678",
                        "name": "Rohan Mehta (call [phone removed])",
                        "email": "rohan.mehta@example.com",
                        "intern_status": "Paused",
                        "batch": "Batch 1",
                        "end_on": "2027-01-11"
                    }
                ]
            })
        );
        // A reply without the list of members is not a project without members.
        assert!(shown_members(&row(SHORT, 0), scrub).is_none());
        let nobody = serde_json::to_value(shown_members(&row(LIST, 2), scrub).unwrap()).unwrap();
        assert_eq!(nobody, json!({ "member_count": 0, "members": [] }));
    }

    #[test]
    fn a_plan_is_shown_by_its_start_and_its_length() {
        let scrub = Scrub::masking_phones();
        let plan = |markdown: Value| -> PlanReply {
            serde_json::from_value(json!({ "markdown": markdown, "visibleToInterns": false }))
                .unwrap()
        };
        let shown = |markdown: Value| {
            shown_plan(&plan(markdown), scrub).map(|plan| serde_json::to_value(plan).unwrap())
        };
        assert_eq!(
            shown(json!("# Plan\n\nWeek 1: read the code.")),
            Some(json!({
                "on_record": true,
                "excerpt": "# Plan\n\nWeek 1: read the code.",
                "characters": 30,
                "complete": true,
                "visible_to_interns": false
            }))
        );
        // No plan is an empty text, and that is said. No text at all is a reply nobody can read.
        assert_eq!(shown(json!("")), Some(json!({ "on_record": false })));
        assert_eq!(shown(json!("  \n ")), Some(json!({ "on_record": false })));
        assert_eq!(shown(Value::Null), None);
        assert_eq!(shown(json!(["not", "a", "text"])), None);

        let long = shown(json!("योजना ".repeat(2_000))).unwrap();
        assert_eq!(long["characters"], 11_999);
        assert_eq!(long["complete"], false);
        let excerpt = long["excerpt"].as_str().unwrap();
        assert!(excerpt.ends_with(shape::CUT_MARKER), "{excerpt}");
        assert!(excerpt.chars().count() <= PLAN_EXCERPT_CHARS + shape::CUT_MARKER.chars().count());
    }

    #[test]
    fn every_status_sort_and_section_is_spelled_as_the_portal_reads_it() {
        for (sent, stored) in [
            ("Planning", "Planning"),
            ("In progress", "In progress"),
            ("In review", "In review"),
            ("Completed", "Completed"),
        ] {
            let status: ProjectStatus = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(status.as_stored(), stored);
        }
        for wrong in ["planning", "In Progress", "Done", "all", ""] {
            assert!(
                serde_json::from_value::<ProjectStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (sent, param, direction) in [
            ("created_on", "createdOn", "desc"),
            ("due_on", "dueOn", "asc"),
            ("name", "name", "asc"),
            ("progress", "progress", "desc"),
            ("status", "status", "asc"),
            ("role", "program", "asc"),
        ] {
            let sort: ProjectSort = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(sort.as_said(), sent);
            assert_eq!(sort.as_param(), param);
            assert_eq!(
                said_direction(sort.natural_direction()),
                direction,
                "{sent}"
            );
        }
        // Every section has a name of its own, and is in the tool's list for whoami.
        let mut names: Vec<&str> = ProjectSection::ALL
            .iter()
            .map(|section| section.spec().name)
            .collect();
        for (section, name) in ProjectSection::ALL.iter().zip(&names) {
            let said: ProjectSection = serde_json::from_value(json!(name)).unwrap();
            assert!(said == *section, "{name}");
            assert!(
                LIST_INTERN_PROJECTS
                    .sections
                    .iter()
                    .any(|listed| listed.name == *name),
                "{name}"
            );
        }
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), ProjectSection::ALL.len());
        for default in ProjectSection::DEFAULT {
            assert!(ProjectSection::ALL.contains(&default));
        }
    }
}
