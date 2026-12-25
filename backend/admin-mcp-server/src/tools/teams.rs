//! The Teams page: `list_teams`.
//!
//! One tool with three views, chosen by `view`:
//!
//! - `teams`: the list, from `team.list`.
//! - `team`: one team, from `team.get`, and from `team.tasks` when its task groups are asked for.
//! - `interns_without_team`: Active interns who are in no team, from `team.unassigned`.
//!
//! Beside the two lists goes `team.batches` in the same batch: per batch, how many Active interns
//! there are and how many of them are in no team. It is what tells "no teams in this batch" from
//! "no teams anywhere", so it is read every time and not only when a list comes back empty.
//!
//! A team's `batch` is the batch it was built for, which is the batch of the interns it was built
//! from. That is the closest of the two meanings an answer can name, so the scope says "intern's
//! batch".
//!
//! Every team read needs `teams.read` or `projects.read`, and a mentor is shown only the teams
//! that hold one of their own interns, with only those members. The answer says so.

use std::collections::BTreeMap;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::common::{
    self, Answer, BatchBasis, IdKind, NamedCount, Needs, Read, Scope, Section, ToolError,
    ToolResult, ToolSpec, UNREADABLE, taken,
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{self, Both, Page, keep, shown},
    staff_api::{Call, StaffApiError, WhoAmI},
};

/// Staff who can see projects can see teams, so roles made before teams existed keep working.
const MAY_SEE_TEAMS: Needs = Needs::Any(&["teams.read", "projects.read"]);

/// The list of teams.
const TEAMS: Section = Section {
    name: "teams",
    needs: MAY_SEE_TEAMS,
    reads: &["team.list"],
};
/// One team: the team itself and its members, projects, milestones and announcements.
const TEAM: Section = Section {
    name: "team",
    needs: MAY_SEE_TEAMS,
    reads: &["team.get"],
};
/// One team's task groups, which are a read of their own.
const TASKS: Section = Section {
    name: "tasks",
    needs: MAY_SEE_TEAMS,
    reads: &["team.tasks"],
};
/// Active interns who are in no team.
const WITHOUT_TEAM: Section = Section {
    name: "interns_without_team",
    needs: MAY_SEE_TEAMS,
    reads: &["team.unassigned"],
};
/// Per batch: Active interns, and how many of them are in no team.
const BY_BATCH: Section = Section {
    name: "interns_by_batch",
    needs: MAY_SEE_TEAMS,
    reads: &["team.batches"],
};

pub(crate) const LIST_TEAMS: ToolSpec = ToolSpec {
    name: "list_teams",
    sections: &[TEAMS, TEAM, TASKS, WITHOUT_TEAM, BY_BATCH],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&LIST_TEAMS];

/// A team with its members and projects is a larger row than a person: 20 of them are about
/// what an answer aims to hold.
const DEFAULT_PAGE_SIZE: u32 = 20;
const LARGEST_PAGE_SIZE: u32 = 50;
/// `team.list` reads no page beyond this one: asked for a later page, it answers with this one.
const LAST_PAGE_OF_TEAMS: u32 = 10_000;
/// Both lists escape a search first and cut it to 120 characters afterwards, so the staff API
/// takes 60: a longer one could end in half an escape.
const SEARCH_MAX_CHARS: usize = 60;
/// A role's name, as the staff API takes it.
const ROLE_MAX_CHARS: usize = 120;
/// How many members and projects one row of the list shows.
const MEMBERS_IN_A_ROW: usize = 10;
const PROJECTS_IN_A_ROW: usize = 5;
/// How much of one team is shown. A team has at most 50 members, so the first of these only
/// bounds a broken reply.
const MEMBERS_SHOWN: usize = 60;
const PROJECTS_SHOWN: usize = 20;
const MILESTONES_SHOWN: usize = 20;
const ANNOUNCEMENTS_SHOWN: usize = 5;
const TASK_GROUPS_SHOWN: usize = 20;
/// An announcement is shown as its title and the start of its text.
const EXCERPT_CHARS: usize = 300;
const BATCHES_SHOWN: usize = 50;

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    struct TeamList {
        items: Vec<TeamRow>,
        total: u64,
        /// By status, over every filter of the request but the status itself.
        counts: BTreeMap<String, u64>,
    }
}

keep! {
    /// One team as `team.list` sends it, and as the reply of `team.get` starts. The mentor's
    /// account id is left out by not being here.
    struct TeamRow {
        id: String,
        name: String,
        batch: String,
        /// The name of the role the team was built for. Empty for a team built across all roles.
        program: String,
        status: String,
        /// The application id of the member who leads the team.
        lead_id: String,
        member_count: u64,
        created_on: String,
        archived_on: String,
        mentor_name: String,
        progress: Progress,
        members: Vec<MemberRow>,
        projects: Vec<ProjectRow>,
    }
}

keep! {
    /// The tasks of a team's members on the team's projects.
    struct Progress {
        approved: u64,
        total: u64,
    }
}

keep! {
    /// A member in a row of the list: initials and avatar colour are left out.
    struct MemberRow {
        id: String,
        name: String,
    }
}

keep! {
    struct ProjectRow {
        id: String,
        name: String,
        status: String,
    }
}

keep! {
    /// What `team.get` sends beside the team itself.
    struct TeamParts {
        members: Vec<MemberDetail>,
        projects: Vec<ProjectDetail>,
        announcements: Vec<AnnouncementRow>,
        milestones: Vec<MilestoneRow>,
    }
}

keep! {
    /// A member of one team. College, GitHub login, initials and avatar colour are left out.
    struct MemberDetail {
        id: String,
        name: String,
        email: String,
        /// The role's name.
        program: String,
        intern_status: String,
        mentor_name: String,
        /// Their tasks on the team's projects that are not approved yet.
        open_tasks: u64,
    }
}

keep! {
    struct ProjectDetail {
        id: String,
        name: String,
        status: String,
        due_on: String,
        /// The members of the team who are not on this project.
        missing: Vec<String>,
    }
}

keep! {
    struct AnnouncementRow {
        title: String,
        body: String,
        pinned: bool,
        created_on: String,
    }
}

keep! {
    struct MilestoneRow {
        title: String,
        project_id: String,
        owner_id: String,
        owner_name: String,
        due_on: String,
        status: String,
    }
}

keep! {
    struct TaskGroups {
        items: Vec<TaskGroupRow>,
    }
}

keep! {
    /// One task given to the whole team. Which member stands where is left out: the counts say
    /// how far the team is, and one intern's tasks are another tool's.
    struct TaskGroupRow {
        title: String,
        project_id: String,
        project_name: String,
        due_on: String,
        required: bool,
        created_on: String,
        approved: u64,
        under_review: u64,
        total: u64,
    }
}

keep! {
    struct UnassignedList {
        items: Vec<UnassignedRow>,
        total: u64,
    }
}

keep! {
    /// An Active intern who is in no team. College, GitHub login, skills and AI score are left
    /// out.
    struct UnassignedRow {
        id: String,
        name: String,
        email: String,
        /// The role's name.
        program: String,
        batch: String,
    }
}

keep! {
    struct TeamBatches {
        batches: Vec<TeamBatchRow>,
    }
}

keep! {
    struct TeamBatchRow {
        batch: String,
        /// Active interns in this batch.
        active: u64,
        /// How many of them are in no team.
        unassigned: u64,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// One team: a row of the list, and the head of the view of one team (without the two lists).
    struct TeamShown {
        team_id: String,
        name: String,
        batch: String,
        /// The role the team was built for. Left out for a team built across all roles.
        role: String,
        status: String,
        mentor: String,
        member_count: u64,
        members: Vec<PersonShown>,
        more_members: usize,
        lead_application_id: String,
        projects: Vec<ProjectShown>,
        more_projects: usize,
        tasks_approved: u64,
        tasks_total: u64,
        created_at: String,
        archived_at: String,
    }
}

shown! {
    struct PersonShown {
        application_id: String,
        name: String,
    }
}

shown! {
    struct ProjectShown {
        project_id: String,
        name: String,
        status: String,
        due_on: String,
        /// How many members of the team are not on this project.
        members_not_on_it: usize,
    }
}

shown! {
    struct MemberShown {
        application_id: String,
        name: String,
        email: String,
        role: String,
        intern_status: String,
        mentor: String,
        open_tasks: u64,
        /// `true` on the team's lead; left out for everyone else.
        lead: bool,
    }
}

shown! {
    struct MilestoneShown {
        title: String,
        due_on: String,
        status: String,
        owner: String,
        owner_application_id: String,
        project_id: String,
    }
}

shown! {
    struct AnnouncementShown {
        title: String,
        pinned: bool,
        created_at: String,
        /// The start of the announcement's text.
        excerpt: String,
    }
}

shown! {
    struct TaskGroupShown {
        title: String,
        project_id: String,
        project: String,
        due_on: String,
        required: bool,
        created_at: String,
        approved: u64,
        under_review: u64,
        total: u64,
    }
}

shown! {
    /// How many entries of each part of one team did not fit its limit.
    struct NotShown {
        members: usize,
        projects: usize,
        milestones: usize,
        announcements: usize,
        tasks: usize,
    }
}

shown! {
    struct InternShown {
        application_id: String,
        name: String,
        email: String,
        role: String,
        batch: String,
    }
}

shown! {
    struct ByBatchShown {
        batches: Vec<BatchShown>,
        more_batches: usize,
    }
}

shown! {
    struct BatchShown {
        /// Left out for interns whose record names no batch.
        batch: String,
        active_interns: u64,
        in_a_team: u64,
        without_team: u64,
    }
}

/// What was listed, said back.
#[derive(Serialize)]
struct FiltersShown {
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role_note: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    without_project: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
}

#[derive(Serialize)]
struct CountsShown {
    statuses: Vec<NamedCount>,
}

/// How many of `all` are left out when at most `shown` are shown; `None` when none are.
fn more_than(all: usize, shown: usize) -> Option<usize> {
    Some(all.saturating_sub(shown)).filter(|more| *more > 0)
}

/// A team as every view shows it. `with_lists` adds the first members and projects, as a row of
/// the list has them; the view of one team shows those as parts of their own.
fn shown_team(row: TeamRow, with_lists: bool, scrub: Scrub) -> TeamShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let id = |value: Option<String>| common::id_field(value, scrub);
    let progress = row.progress.unwrap_or_default();
    let members = row.members.filter(|_| with_lists);
    let projects = row.projects.filter(|_| with_lists);
    TeamShown {
        team_id: id(row.id),
        name: text(row.name, 120),
        batch: text(row.batch, 120),
        role: text(row.program, 120),
        status: text(row.status, 40),
        mentor: text(row.mentor_name, 120),
        member_count: row.member_count,
        more_members: members
            .as_ref()
            .and_then(|members| more_than(members.len(), MEMBERS_IN_A_ROW)),
        members: members.map(|members| {
            members
                .into_iter()
                .take(MEMBERS_IN_A_ROW)
                .map(|member| PersonShown {
                    application_id: id(member.id),
                    name: text(member.name, 120),
                })
                .collect()
        }),
        lead_application_id: id(row.lead_id),
        more_projects: projects
            .as_ref()
            .and_then(|projects| more_than(projects.len(), PROJECTS_IN_A_ROW)),
        projects: projects.map(|projects| {
            projects
                .into_iter()
                .take(PROJECTS_IN_A_ROW)
                .map(|project| ProjectShown {
                    project_id: id(project.id),
                    name: text(project.name, 120),
                    status: text(project.status, 40),
                    ..ProjectShown::default()
                })
                .collect()
        }),
        tasks_approved: progress.approved,
        tasks_total: progress.total,
        created_at: text(row.created_on, 40),
        archived_at: text(row.archived_on, 40),
    }
}

fn shown_members(members: Vec<MemberDetail>, lead: Option<&str>, scrub: Scrub) -> Vec<MemberShown> {
    members
        .into_iter()
        .take(MEMBERS_SHOWN)
        .map(|member| {
            let leads = lead.is_some() && member.id.as_deref().map(str::trim) == lead;
            MemberShown {
                application_id: common::id_field(member.id, scrub),
                name: common::text_field(member.name, 120, scrub),
                email: common::email_field(member.email, scrub),
                role: common::text_field(member.program, 120, scrub),
                intern_status: common::text_field(member.intern_status, 40, scrub),
                mentor: common::text_field(member.mentor_name, 120, scrub),
                open_tasks: member.open_tasks,
                lead: leads.then_some(true),
            }
        })
        .collect()
}

fn shown_projects(projects: Vec<ProjectDetail>, scrub: Scrub) -> Vec<ProjectShown> {
    projects
        .into_iter()
        .take(PROJECTS_SHOWN)
        .map(|project| ProjectShown {
            project_id: common::id_field(project.id, scrub),
            name: common::text_field(project.name, 120, scrub),
            status: common::text_field(project.status, 40, scrub),
            due_on: common::text_field(project.due_on, 30, scrub),
            members_not_on_it: project.missing.map(|missing| missing.len()),
        })
        .collect()
}

fn shown_milestones(milestones: Vec<MilestoneRow>, scrub: Scrub) -> Vec<MilestoneShown> {
    milestones
        .into_iter()
        .take(MILESTONES_SHOWN)
        .map(|milestone| MilestoneShown {
            title: common::text_field(milestone.title, 120, scrub),
            due_on: common::text_field(milestone.due_on, 30, scrub),
            status: common::text_field(milestone.status, 40, scrub),
            owner: common::text_field(milestone.owner_name, 120, scrub),
            owner_application_id: common::id_field(milestone.owner_id, scrub),
            project_id: common::id_field(milestone.project_id, scrub),
        })
        .collect()
}

fn shown_announcements(
    announcements: Vec<AnnouncementRow>,
    scrub: Scrub,
) -> Vec<AnnouncementShown> {
    announcements
        .into_iter()
        .take(ANNOUNCEMENTS_SHOWN)
        .map(|announcement| AnnouncementShown {
            title: common::text_field(announcement.title, 120, scrub),
            pinned: announcement.pinned,
            created_at: common::text_field(announcement.created_on, 40, scrub),
            excerpt: common::text_field(announcement.body, EXCERPT_CHARS, scrub),
        })
        .collect()
}

fn shown_task_groups(groups: Vec<TaskGroupRow>, scrub: Scrub) -> Vec<TaskGroupShown> {
    groups
        .into_iter()
        .take(TASK_GROUPS_SHOWN)
        .map(|group| TaskGroupShown {
            title: common::text_field(group.title, 200, scrub),
            project_id: common::id_field(group.project_id, scrub),
            project: common::text_field(group.project_name, 120, scrub),
            due_on: common::text_field(group.due_on, 30, scrub),
            required: group.required,
            created_at: common::text_field(group.created_on, 40, scrub),
            approved: group.approved,
            under_review: group.under_review,
            total: group.total,
        })
        .collect()
}

fn shown_batches(rows: Vec<TeamBatchRow>, scrub: Scrub) -> ByBatchShown {
    let more_batches = more_than(rows.len(), BATCHES_SHOWN);
    let batches = rows
        .into_iter()
        .take(BATCHES_SHOWN)
        .map(|row| BatchShown {
            batch: common::text_field(row.batch, common::BATCH_NAME_MAX_CHARS, scrub),
            active_interns: row.active,
            // Only said when both numbers it is made of were told.
            in_a_team: row
                .active
                .zip(row.unassigned)
                .map(|(active, without)| active.saturating_sub(without)),
            without_team: row.unassigned,
        })
        .collect();
    ByBatchShown {
        batches: Some(batches),
        more_batches,
    }
}

/// Adds what `team.batches` told, or why it is not there. It stands beside a list, so its
/// failure does not fail the list, and it is never left out or shown as empty for that.
fn with_batches(
    answer: Answer,
    refused: Option<String>,
    read: Read<TeamBatches>,
    scrub: Scrub,
) -> Answer {
    match (refused, read) {
        (Some(reason), _) => answer.unavailable(BY_BATCH.name, reason),
        (None, Some(Ok(reply))) => match reply.batches {
            Some(rows) => answer.section(BY_BATCH.name, shown_batches(rows, scrub)),
            None => answer.failed(BY_BATCH.name, &UNREADABLE),
        },
        (None, Some(Err(failure))) => answer.failed(BY_BATCH.name, &failure),
        (None, None) => answer.failed(BY_BATCH.name, &UNREADABLE),
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// What the tool answers. (Not a doc comment: it would be served to the client beside the
// argument's own description.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum TeamsView {
    Teams,
    Team,
    InternsWithoutTeam,
}

impl TeamsView {
    const fn name(self) -> &'static str {
        match self {
            Self::Teams => "teams",
            Self::Team => "team",
            Self::InternsWithoutTeam => "interns_without_team",
        }
    }
}

/// Whether a team is in use. `team.list` lists Active teams when it is sent no status; these are
/// the portal's own spellings.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
pub enum TeamStatus {
    Active,
    Archived,
    #[serde(rename = "all")]
    All,
}

impl TeamStatus {
    /// What `team.list` is sent: nothing for Active, which is what it lists by itself.
    const fn as_param(self) -> Option<&'static str> {
        match self {
            Self::Active => None,
            Self::Archived => Some("Archived"),
            Self::All => Some("all"),
        }
    }

    /// The status as an answer says it back.
    const fn as_stored(self) -> &'static str {
        match self {
            Self::Active => "Active",
            Self::Archived => "Archived",
            Self::All => "all",
        }
    }
}

// The parts of the view of one team.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum TeamSection {
    Members,
    Projects,
    Milestones,
    Announcements,
    Tasks,
}

impl TeamSection {
    /// Every part, in the order an answer is put together.
    const ALL: [Self; 5] = [
        Self::Members,
        Self::Projects,
        Self::Milestones,
        Self::Announcements,
        Self::Tasks,
    ];

    /// What an answer holds when `sections` is left out. Announcements are text people wrote
    /// and tasks are a read of their own, so those two come only when asked for.
    const DEFAULT: [Self; 3] = [Self::Members, Self::Projects, Self::Milestones];

    /// The part's name in the answer.
    const fn name(self) -> &'static str {
        match self {
            Self::Members => "members",
            Self::Projects => "projects",
            Self::Milestones => "milestones",
            Self::Announcements => "announcements",
            Self::Tasks => TASKS.name,
        }
    }
}

/// The arguments of `list_teams`. Every one is optional; the comments are what an AI model
/// reads. It has no `Debug`: a search can be a person's name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListTeamsArgs {
    /// What to return. teams: the list of teams. team: one team in detail; needs team_id.
    /// interns_without_team: Active interns who are in no team. Left out: team when team_id is
    /// given, otherwise teams.
    #[serde(default)]
    #[schemars(with = "TeamsView")]
    pub view: Option<TeamsView>,
    /// For view team: the team's id. It starts with "TEAM-" and is in every row of view teams.
    #[serde(default)]
    #[schemars(with = "String")]
    pub team_id: Option<String>,
    /// For view team: the parts to return beside the team itself. Left out or empty: members,
    /// projects and milestones. members: application_id, name, email, role, intern status,
    /// mentor, open_tasks (their tasks on the team's projects that are not approved yet) and
    /// who leads. projects: name, status, due day and how many members are not on it.
    /// milestones: title, due day, status, owner. Only when listed here: announcements (the 5
    /// newest, pinned first: title and the first 300 characters of the text) and tasks (the 20
    /// newest tasks given to the whole team: title, project, due day and how many members are
    /// approved, under review and in all).
    #[serde(default)]
    #[schemars(with = "Vec<TeamSection>")]
    pub sections: Option<Vec<TeamSection>>,
    /// For view teams: Active or Archived teams, or "all" for both. Left out: Active.
    #[serde(default)]
    #[schemars(with = "TeamStatus")]
    pub status: Option<TeamStatus>,
    /// For the two lists: the batch, by its name (for example "Batch 2"), or "all" for every
    /// batch. A team's batch is the one it was built for, which is its interns' batch. Left
    /// out: the current batch (the one new applications go to, which may have no interns and
    /// no teams yet) when browsing, and every batch when search or project_id is given.
    /// interns_by_batch in the answer shows which batches have interns in teams.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// For view teams: text to look for in the team's name and in its members' names. For view
    /// interns_without_team: in the intern's name. Any part of the name, upper or lower case,
    /// at most 60 characters. The portal looks at 500 matching people at most, so a very
    /// common name can miss teams. With search and no batch, every batch is searched.
    #[serde(default)]
    #[schemars(with = "String")]
    pub search: Option<String>,
    /// For view teams: only teams that were built for this internship role, by the role's exact
    /// name as the rows show it (for example Software Engineer Intern). A team built across all
    /// roles carries no role and is not matched. For view interns_without_team: only interns of
    /// this role, by its name or its role_id.
    #[serde(default)]
    #[schemars(with = "String")]
    pub role: Option<String>,
    /// For view teams. true: only teams that are on no project. Cannot be false.
    #[serde(default)]
    #[schemars(with = "bool")]
    pub without_project: Option<bool>,
    /// For view teams: only teams that are on this project. A project's id starts with "PRJ-".
    /// With project_id and no batch, every batch is looked in.
    #[serde(default)]
    #[schemars(with = "String")]
    pub project_id: Option<String>,
    /// For the two lists: which page, from 1. Left out: 1.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100000))]
    pub page: Option<u32>,
    /// For the two lists: rows per page, 1 to 50. Left out: 20.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 50))]
    pub page_size: Option<u32>,
}

/// The views an argument belongs to.
const FOR_ONE_TEAM: &[TeamsView] = &[TeamsView::Team];
const FOR_THE_LIST: &[TeamsView] = &[TeamsView::Teams];
const FOR_BOTH_LISTS: &[TeamsView] = &[TeamsView::Teams, TeamsView::InternsWithoutTeam];

/// The refusal for an argument that the chosen view has no use for. An argument that is quietly
/// ignored would let the caller take an unfiltered answer for a filtered one.
fn does_not_fit(argument: &str, view: TeamsView, belongs: &[TeamsView]) -> ToolError {
    let named: Vec<String> = belongs
        .iter()
        .map(|view| format!("\"{}\"", view.name()))
        .collect();
    let views = if named.len() == 1 { "view" } else { "views" };
    ToolError::invalid(format!(
        "{argument} does not go with view \"{}\". It belongs to {views} {}.",
        view.name(),
        named.join(" and ")
    ))
}

/// The arguments of the two lists, checked.
struct Listing {
    batch: Option<String>,
    search: Option<String>,
    role: Option<String>,
    status: TeamStatus,
    without_project: bool,
    project_id: Option<String>,
    page: u64,
    page_size: u64,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const NARROW_TEAMS: &str =
    "Narrow the list with batch, search, status, without_project or project_id.";
const NARROW_INTERNS: &str = "Narrow the list with batch, role or search.";
const NARROW_ONE_TEAM: &str = "Ask for fewer sections at a time: list only the ones you need in \
    sections.";
const ROLE_NOTE: &str = "Only teams that were built for exactly this role are listed. A team \
    built across all roles carries no role and is not among them, whatever its members' roles \
    are.";
const MENTOR_SEES_TEAMS: &str = "This key is a mentor's: only teams that hold one of your own \
    interns are shown, and of each team only those members; member_count and interns_by_batch \
    count them alone. tasks_approved and tasks_total are the whole team's.";
const MENTOR_SEES_ONE_TEAM: &str = "This key is a mentor's: of this team's members only your own \
    interns are shown, and member_count, the numbers of the projects and those of the tasks count them \
    alone. tasks_approved and tasks_total are the whole team's.";
const MENTOR_SEES_INTERNS: &str = "This key is a mentor's: only your own interns are listed and \
    counted.";

#[tool_router(router = tool_router_teams, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "list_teams",
        title = "Teams, one team, and interns without a team",
        description = "Teams page: teams, one team, or interns who are in no team. Returns, by \
            view. teams (default): a row per team (team_id, name, batch, role, status, mentor, \
            member_count, first 10 members (application_id, name), lead, first 5 projects, \
            tasks_approved of tasks_total), a page block, counts per status, filters. team \
            (needs team_id): the team with its members (application_id, name, email, role, \
            intern status, mentor, open_tasks), projects and milestones; announcements and \
            tasks on request (sections). interns_without_team: Active interns in no team \
            (application_id, name, email, role, batch). Both lists add interns_by_batch: Active \
            interns in a team and in none, per batch. Use it for who is on which team, which \
            teams have no project (without_project) and who is not in a team yet. Without \
            batch: the current batch, or every batch with search or project_id. A mentor sees \
            only their own interns. Never returns phone numbers, colleges, GitHub logins, \
            skills or scores. Needs the teams.read or projects.read permission.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_teams(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<ListTeamsArgs>,
    ) -> CallToolResult {
        common::finished(teams(&ctx, args).await)
    }
}

async fn teams(ctx: &Ctx, args: ListTeamsArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let team_id = args
        .team_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(IdKind::Team, id))
        .transpose()?;
    let view = match (args.view, &team_id) {
        (Some(view), _) => view,
        (None, Some(_)) => TeamsView::Team,
        (None, None) => TeamsView::Teams,
    };
    let sections = args.sections.unwrap_or_default();
    let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
    let search = common::text_arg("search", args.search, SEARCH_MAX_CHARS)?;
    // The portal takes "all" for no filter. It is not said back as a filter that was applied.
    let role = common::text_arg("role", args.role, ROLE_MAX_CHARS)?
        .filter(|role| !role.eq_ignore_ascii_case("all"));
    let without_project = common::only_true(
        "without_project",
        args.without_project,
        "it lists only teams that are on no project",
    )?;
    let project_id = args
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(IdKind::Project, id))
        .transpose()?;
    let last_page = match view {
        TeamsView::Teams => LAST_PAGE_OF_TEAMS,
        TeamsView::Team | TeamsView::InternsWithoutTeam => common::LAST_PAGE,
    };
    let page = common::number_arg("page", args.page, 1..=last_page)?;
    let page_size = common::number_arg("page_size", args.page_size, 1..=LARGEST_PAGE_SIZE)?;

    let given = [
        ("team_id", team_id.is_some(), FOR_ONE_TEAM),
        ("sections", !sections.is_empty(), FOR_ONE_TEAM),
        ("status", args.status.is_some(), FOR_THE_LIST),
        ("batch", batch.is_some(), FOR_BOTH_LISTS),
        ("search", search.is_some(), FOR_BOTH_LISTS),
        ("role", role.is_some(), FOR_BOTH_LISTS),
        ("without_project", without_project, FOR_THE_LIST),
        ("project_id", project_id.is_some(), FOR_THE_LIST),
        ("page", page.is_some(), FOR_BOTH_LISTS),
        ("page_size", page_size.is_some(), FOR_BOTH_LISTS),
    ];
    for (argument, was_given, belongs) in given {
        if was_given && !belongs.contains(&view) {
            return Err(does_not_fit(argument, view, belongs));
        }
    }
    if view == TeamsView::Team && team_id.is_none() {
        return Err(ToolError::invalid(
            "view \"team\" needs team_id. It starts with \"TEAM-\" and is in every row of view \
             \"teams\".",
        ));
    }

    let who = ctx.who().await?;
    // A team_id only ever goes with the view of one team, and that view never goes without one.
    if let Some(team_id) = team_id {
        return one_team(ctx, &who, &team_id, &sections).await;
    }
    let listing = Listing {
        batch,
        search,
        role,
        status: args.status.unwrap_or(TeamStatus::Active),
        without_project,
        project_id,
        page: u64::from(page.unwrap_or(1)),
        page_size: u64::from(page_size.unwrap_or(DEFAULT_PAGE_SIZE)),
    };
    if view == TeamsView::InternsWithoutTeam {
        interns_without_team(ctx, &who, listing).await
    } else {
        list_of_teams(ctx, &who, listing).await
    }
}

/// A list that is too large to read says how to ask for less.
fn too_large(narrow_by: &'static str) -> impl Fn(StaffApiError) -> ToolError {
    move |failure| {
        let too_large = failure.code() == "RESPONSE_TOO_LARGE";
        let error = ToolError::from(failure);
        if too_large {
            error.and("Ask for a smaller page_size.").and(narrow_by)
        } else {
            error
        }
    }
}

/// The failure of the read one team rests on: a team that is not there says where to look for
/// its id, and one that is too large to read says how to ask for less.
fn one_team_failed(failure: StaffApiError) -> ToolError {
    let not_found = failure.status() == Some(404);
    let too_large = failure.code() == "RESPONSE_TOO_LARGE";
    let error = ToolError::from(failure);
    if not_found {
        error.and(
            "Check the team_id with view \"teams\". A mentor can only open a team that holds \
             one of their own interns.",
        )
    } else if too_large {
        error.and(NARROW_ONE_TEAM)
    } else {
        error
    }
}

async fn list_of_teams(ctx: &Ctx, who: &WhoAmI, asked: Listing) -> ToolResult {
    // What the role may see is decided before anything is read.
    if let Some(reason) = TEAMS.refusal(who) {
        return Ok(Answer::new(Scope::without_batch(who))
            .unavailable(TEAMS.name, reason)
            .finish(ctx));
    }
    let batches_refused = BY_BATCH.refusal(who);

    // A name or a project's id is a way of looking teams up: without a batch it is looked for
    // in every batch. The current batch is the one new applications go to, and it often has no
    // teams yet.
    let looking_up = asked.search.is_some() || asked.project_id.is_some();
    let mut scope = Scope::for_batch(ctx, who, asked.batch, looking_up, BatchBasis::Intern).await?;

    let mut calls = vec![
        Call::new("team.list")
            .param("page", asked.page)
            .param("pageSize", asked.page_size)
            .param_if("status", asked.status.as_param())
            .param_if("batch", scope.batch())
            .param_if("program", asked.role.as_deref())
            .param_if("noProject", asked.without_project.then_some(true))
            .param_if("projectId", asked.project_id.as_deref())
            .param_if("search", asked.search.as_deref()),
    ];
    if batches_refused.is_none() {
        calls.push(Call::new("team.batches"));
    }
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await.map_err(too_large(NARROW_TEAMS))?;
    let list: TeamList = taken(ctx, &mut replies, &mut sent)
        .await
        .map_err(too_large(NARROW_TEAMS))?;
    let batches: Read<TeamBatches> = if batches_refused.is_none() {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    let rows = common::required(list.items)?;
    let total = common::required(list.total)?;
    if total == 0 {
        scope.nothing_found(ctx).await?;
    }

    let scrub = Scrub::masking_phones();
    let mut answer = Answer::new(scope)
        .rows(
            TEAMS.name,
            rows.into_iter().map(|row| shown_team(row, true, scrub)),
            Page::new(asked.page, asked.page_size, total),
        )
        .section(
            "filters",
            FiltersShown {
                status: Some(asked.status.as_stored()),
                search: asked.search,
                role_note: asked.role.is_some().then_some(ROLE_NOTE),
                role: asked.role,
                without_project: asked.without_project.then_some(true),
                project_id: asked.project_id,
            },
        )
        .narrow_by(NARROW_TEAMS);
    answer = match list.counts {
        Some(statuses) => answer.section(
            "counts",
            CountsShown {
                statuses: common::named_counts(statuses, scrub),
            },
        ),
        // The list stands without its counts, but they are not passed off as zero.
        None => answer.failed("counts", &UNREADABLE),
    };
    answer = with_batches(answer, batches_refused, batches, scrub);
    if who.mentoring {
        answer = answer.section("note", MENTOR_SEES_TEAMS);
    }
    Ok(answer.finish(ctx))
}

async fn interns_without_team(ctx: &Ctx, who: &WhoAmI, asked: Listing) -> ToolResult {
    if let Some(reason) = WITHOUT_TEAM.refusal(who) {
        return Ok(Answer::new(Scope::without_batch(who))
            .unavailable(WITHOUT_TEAM.name, reason)
            .finish(ctx));
    }
    let batches_refused = BY_BATCH.refusal(who);

    let looking_up = asked.search.is_some();
    let mut scope = Scope::for_batch(ctx, who, asked.batch, looking_up, BatchBasis::Intern).await?;

    let mut calls = vec![
        Call::new("team.unassigned")
            .param("page", asked.page)
            .param("pageSize", asked.page_size)
            .param_if("batch", scope.batch())
            .param_if("program", asked.role.as_deref())
            .param_if("search", asked.search.as_deref()),
    ];
    if batches_refused.is_none() {
        calls.push(Call::new("team.batches"));
    }
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await.map_err(too_large(NARROW_INTERNS))?;
    let list: UnassignedList = taken(ctx, &mut replies, &mut sent)
        .await
        .map_err(too_large(NARROW_INTERNS))?;
    let batches: Read<TeamBatches> = if batches_refused.is_none() {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    let rows = common::required(list.items)?;
    let total = common::required(list.total)?;
    if total == 0 {
        scope.nothing_found(ctx).await?;
    }

    let scrub = Scrub::masking_phones();
    let rows = rows.into_iter().map(|row| InternShown {
        application_id: common::id_field(row.id, scrub),
        name: common::text_field(row.name, 120, scrub),
        email: common::email_field(row.email, scrub),
        role: common::text_field(row.program, 120, scrub),
        batch: common::text_field(row.batch, common::BATCH_NAME_MAX_CHARS, scrub),
    });
    let mut answer = Answer::new(scope)
        .rows(
            WITHOUT_TEAM.name,
            rows,
            Page::new(asked.page, asked.page_size, total),
        )
        .narrow_by(NARROW_INTERNS);
    if asked.search.is_some() || asked.role.is_some() {
        answer = answer.section(
            "filters",
            FiltersShown {
                status: None,
                search: asked.search,
                role: asked.role,
                role_note: None,
                without_project: None,
                project_id: None,
            },
        );
    }
    answer = with_batches(answer, batches_refused, batches, scrub);
    if who.mentoring {
        answer = answer.section("note", MENTOR_SEES_INTERNS);
    }
    Ok(answer.finish(ctx))
}

async fn one_team(ctx: &Ctx, who: &WhoAmI, team_id: &str, named: &[TeamSection]) -> ToolResult {
    if let Some(reason) = TEAM.refusal(who) {
        return Ok(Answer::new(Scope::without_batch(who))
            .unavailable(TEAM.name, reason)
            .finish(ctx));
    }
    // In the order an answer is put together, each part once.
    let asked: Vec<TeamSection> = if named.is_empty() {
        TeamSection::DEFAULT.to_vec()
    } else {
        TeamSection::ALL
            .into_iter()
            .filter(|section| named.contains(section))
            .collect()
    };
    let tasks_refused = asked
        .contains(&TeamSection::Tasks)
        .then(|| TASKS.refusal(who))
        .flatten();
    let with_tasks = asked.contains(&TeamSection::Tasks) && tasks_refused.is_none();

    // One batch: the team, and its task groups when they are asked for.
    let mut calls = vec![Call::new("team.get").param("id", team_id)];
    if with_tasks {
        calls.push(Call::new("team.tasks").param("id", team_id));
    }
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await.map_err(one_team_failed)?;
    let Both(row, parts) = taken::<Both<TeamRow, TeamParts>>(ctx, &mut replies, &mut sent)
        .await
        .map_err(one_team_failed)?;
    let tasks: Read<TaskGroups> = if with_tasks {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };
    // A reply that does not even name the team is not a team.
    common::required(row.id.as_ref())?;

    let scrub = Scrub::masking_phones();
    let lead = row
        .lead_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned);
    let mut not_shown = NotShown::default();
    let mut answer = Answer::new(Scope::without_batch(who))
        .section(TEAM.name, shown_team(row, false, scrub))
        .narrow_by(NARROW_ONE_TEAM)
        .with_budget(shape::TARGET_BYTES)
        .shortening_long_texts();

    let TeamParts {
        mut members,
        mut projects,
        mut announcements,
        mut milestones,
    } = parts;
    let mut tasks = tasks;
    for section in &asked {
        let name = section.name();
        answer = match section {
            TeamSection::Members => match members.take() {
                Some(members) => {
                    not_shown.members = more_than(members.len(), MEMBERS_SHOWN);
                    answer.section(name, shown_members(members, lead.as_deref(), scrub))
                }
                None => answer.failed(name, &UNREADABLE),
            },
            TeamSection::Projects => match projects.take() {
                Some(projects) => {
                    not_shown.projects = more_than(projects.len(), PROJECTS_SHOWN);
                    answer.section(name, shown_projects(projects, scrub))
                }
                None => answer.failed(name, &UNREADABLE),
            },
            TeamSection::Milestones => match milestones.take() {
                Some(milestones) => {
                    not_shown.milestones = more_than(milestones.len(), MILESTONES_SHOWN);
                    answer.section(name, shown_milestones(milestones, scrub))
                }
                None => answer.failed(name, &UNREADABLE),
            },
            TeamSection::Announcements => match announcements.take() {
                Some(announcements) => {
                    not_shown.announcements = more_than(announcements.len(), ANNOUNCEMENTS_SHOWN);
                    answer.section(name, shown_announcements(announcements, scrub))
                }
                None => answer.failed(name, &UNREADABLE),
            },
            TeamSection::Tasks => match (tasks_refused.clone(), tasks.take()) {
                (Some(reason), _) => answer.unavailable(name, reason),
                (
                    None,
                    Some(Ok(TaskGroups {
                        items: Some(groups),
                    })),
                ) => {
                    not_shown.tasks = more_than(groups.len(), TASK_GROUPS_SHOWN);
                    answer.section(name, shown_task_groups(groups, scrub))
                }
                (None, Some(Err(failure))) => answer.failed(name, &failure),
                (None, _) => answer.failed(name, &UNREADABLE),
            },
        };
    }
    let anything_left_out = [
        not_shown.members,
        not_shown.projects,
        not_shown.milestones,
        not_shown.announcements,
        not_shown.tasks,
    ]
    .iter()
    .any(Option::is_some);
    if anything_left_out {
        answer = answer.section("not_shown", not_shown);
    }
    if who.mentoring {
        answer = answer.section("note", MENTOR_SEES_ONE_TEAM);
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

    const LIST: &str = include_str!("../../tests/fixtures/teams__team_list.json");
    const ONE: &str = include_str!("../../tests/fixtures/teams__team_get.json");
    const TASK_GROUPS: &str = include_str!("../../tests/fixtures/teams__team_tasks.json");
    const UNASSIGNED: &str = include_str!("../../tests/fixtures/teams__team_unassigned.json");
    const BATCHES: &str = include_str!("../../tests/fixtures/teams__team_batches.json");

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<TeamList>(LIST);
        shape::assert_tolerant::<Both<TeamRow, TeamParts>>(ONE);
        shape::assert_tolerant::<TeamRow>(ONE);
        shape::assert_tolerant::<TeamParts>(ONE);
        shape::assert_tolerant::<TaskGroups>(TASK_GROUPS);
        shape::assert_tolerant::<UnassignedList>(UNASSIGNED);
        shape::assert_tolerant::<TeamBatches>(BATCHES);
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

    fn first_team() -> TeamRow {
        let list: TeamList = serde_json::from_str(LIST).unwrap();
        list.items.unwrap().into_iter().next().unwrap()
    }

    #[test]
    fn a_row_keeps_what_a_list_shows_and_nothing_else() {
        let shown =
            serde_json::to_value(shown_team(first_team(), true, Scrub::masking_phones())).unwrap();
        assert_eq!(
            names(&shown),
            [
                "batch",
                "created_at",
                "lead_application_id",
                "member_count",
                "members",
                "mentor",
                "more_members",
                "more_projects",
                "name",
                "projects",
                "role",
                "status",
                "tasks_approved",
                "tasks_total",
                "team_id",
            ]
        );
        assert_eq!(shown["members"].as_array().unwrap().len(), MEMBERS_IN_A_ROW);
        assert_eq!(shown["more_members"], 2);
        assert_eq!(
            shown["projects"].as_array().unwrap().len(),
            PROJECTS_IN_A_ROW
        );
        assert_eq!(shown["more_projects"], 1);
        assert_eq!(names(&shown["members"][0]), ["application_id", "name"]);
        assert_eq!(
            names(&shown["projects"][0]),
            ["name", "project_id", "status"]
        );
    }

    #[test]
    fn the_head_of_one_team_has_no_lists() {
        let shown =
            serde_json::to_value(shown_team(first_team(), false, Scrub::masking_phones())).unwrap();
        for list in ["members", "more_members", "projects", "more_projects"] {
            assert!(shown.get(list).is_none(), "{list}: {shown}");
        }
        assert_eq!(shown["member_count"], 12);
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let row: TeamRow = serde_json::from_value(json!({
            "id": "TEAM-1",
            "name": "Team Lyra",
            "program": "",
            "leadId": null,
            "mentorName": null,
            "archivedOn": null
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_team(row, true, Scrub::masking_phones())).unwrap(),
            json!({ "team_id": "TEAM-1", "name": "Team Lyra" }),
            "no role, no lead, no mentor, no members and no progress are not nobody and zero"
        );
        // A team that is on no project and has nobody in it was sent two empty lists.
        let row: TeamRow = serde_json::from_value(json!({
            "id": "TEAM-1",
            "memberCount": 0,
            "members": [],
            "projects": [],
            "progress": { "approved": 0, "total": 0 }
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_team(row, true, Scrub::masking_phones())).unwrap(),
            json!({
                "team_id": "TEAM-1",
                "member_count": 0,
                "members": [],
                "projects": [],
                "tasks_approved": 0,
                "tasks_total": 0
            })
        );
    }

    #[test]
    fn the_parts_of_one_team_keep_what_they_show_and_nothing_else() {
        let Both(row, parts): Both<TeamRow, TeamParts> = serde_json::from_str(ONE).unwrap();
        let scrub = Scrub::masking_phones();
        let members = serde_json::to_value(shown_members(
            parts.members.unwrap(),
            row.lead_id.as_deref(),
            scrub,
        ))
        .unwrap();
        assert_eq!(
            names(&members[0]),
            [
                "application_id",
                "email",
                "intern_status",
                "lead",
                "mentor",
                "name",
                "open_tasks",
                "role",
            ]
        );
        // Only the lead is marked, and a member the portal knows no status or mentor of says
        // neither.
        assert_eq!(members[0]["lead"], true);
        assert!(members[1].get("lead").is_none());
        assert_eq!(
            members[2],
            json!({
                "application_id": "OL-2d3e4f50-6789-4123-8567-890123456789",
                "name": "Zoya Khan",
                "email": "zoya.khan@example.com",
                "open_tasks": 2
            })
        );

        let projects =
            serde_json::to_value(shown_projects(parts.projects.unwrap(), scrub)).unwrap();
        assert_eq!(
            names(&projects[0]),
            [
                "due_on",
                "members_not_on_it",
                "name",
                "project_id",
                "status"
            ]
        );
        assert_eq!(projects[0]["members_not_on_it"], 1);
        assert_eq!(projects[1]["members_not_on_it"], 0);

        let milestones =
            serde_json::to_value(shown_milestones(parts.milestones.unwrap(), scrub)).unwrap();
        assert_eq!(
            names(&milestones[0]),
            [
                "due_on",
                "owner",
                "owner_application_id",
                "project_id",
                "status",
                "title",
            ]
        );
        assert_eq!(
            milestones[1],
            json!({ "title": "First release", "due_on": "2027-01-15", "status": "Planned" })
        );

        let announcements =
            serde_json::to_value(shown_announcements(parts.announcements.unwrap(), scrub)).unwrap();
        assert_eq!(announcements.as_array().unwrap().len(), ANNOUNCEMENTS_SHOWN);
        assert_eq!(
            names(&announcements[0]),
            ["created_at", "excerpt", "pinned", "title"]
        );

        let groups: TaskGroups = serde_json::from_str(TASK_GROUPS).unwrap();
        let groups = serde_json::to_value(shown_task_groups(groups.items.unwrap(), scrub)).unwrap();
        assert_eq!(
            names(&groups[0]),
            [
                "approved",
                "created_at",
                "due_on",
                "project",
                "project_id",
                "required",
                "title",
                "total",
                "under_review",
            ]
        );
    }

    #[test]
    fn interns_in_a_team_are_only_counted_when_both_numbers_were_told() {
        let reply: TeamBatches = serde_json::from_value(json!({ "batches": [
            { "batch": "Batch 1", "active": 14, "unassigned": 2 },
            { "batch": "", "active": 3, "unassigned": 3 },
            { "batch": "Batch 3", "active": 5 },
            // More interns without a team than there are: never a negative number.
            { "batch": "Batch 4", "active": 1, "unassigned": 2 }
        ] }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_batches(
                reply.batches.unwrap(),
                Scrub::masking_phones()
            ))
            .unwrap(),
            json!({ "batches": [
                { "batch": "Batch 1", "active_interns": 14, "in_a_team": 12, "without_team": 2 },
                { "active_interns": 3, "in_a_team": 0, "without_team": 3 },
                { "batch": "Batch 3", "active_interns": 5 },
                { "batch": "Batch 4", "active_interns": 1, "in_a_team": 0, "without_team": 2 }
            ] })
        );
        let many: Vec<TeamBatchRow> = (0..BATCHES_SHOWN + 3)
            .map(|number| TeamBatchRow {
                batch: Some(format!("Batch {number}")),
                active: Some(1),
                unassigned: Some(0),
            })
            .collect();
        let shown = serde_json::to_value(shown_batches(many, Scrub::masking_phones())).unwrap();
        assert_eq!(shown["batches"].as_array().unwrap().len(), BATCHES_SHOWN);
        assert_eq!(shown["more_batches"], 3);
    }

    #[test]
    fn every_choice_is_spelled_as_the_portal_reads_it() {
        for (sent, param, stored) in [
            ("Active", None, "Active"),
            ("Archived", Some("Archived"), "Archived"),
            ("all", Some("all"), "all"),
        ] {
            let status: TeamStatus = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(status.as_param(), param);
            assert_eq!(status.as_stored(), stored);
        }
        for wrong in ["active", "All", "Deleted", ""] {
            assert!(
                serde_json::from_value::<TeamStatus>(Value::from(wrong)).is_err(),
                "{wrong:?}"
            );
        }
        for (sent, name) in [
            ("teams", "teams"),
            ("team", "team"),
            ("interns_without_team", "interns_without_team"),
        ] {
            let view: TeamsView = serde_json::from_value(json!(sent)).unwrap();
            assert_eq!(view.name(), name);
        }
        // The views are named after the parts of the answer they return.
        assert_eq!(TeamsView::Teams.name(), TEAMS.name);
        assert_eq!(TeamsView::Team.name(), TEAM.name);
        assert_eq!(TeamsView::InternsWithoutTeam.name(), WITHOUT_TEAM.name);
        for section in TeamSection::ALL {
            let sent: TeamSection = serde_json::from_value(json!(section.name())).unwrap();
            assert!(sent == section);
        }
        for section in TeamSection::DEFAULT {
            assert!(
                section != TeamSection::Announcements && section != TeamSection::Tasks,
                "text people wrote and a read of its own come only when asked for"
            );
        }
    }

    #[test]
    fn an_argument_of_another_view_is_refused_with_the_view_it_belongs_to() {
        assert_eq!(
            does_not_fit("status", TeamsView::Team, FOR_THE_LIST).text(),
            "INVALID_REQUEST: status does not go with view \"team\". It belongs to view \
             \"teams\"."
        );
        assert_eq!(
            does_not_fit("batch", TeamsView::Team, FOR_BOTH_LISTS).text(),
            "INVALID_REQUEST: batch does not go with view \"team\". It belongs to views \
             \"teams\" and \"interns_without_team\"."
        );
    }
}
