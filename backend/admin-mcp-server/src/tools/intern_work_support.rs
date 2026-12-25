//! What the three tools about interns' work share: `list_tasks_and_handins`,
//! `list_intern_projects` and `get_intern_work`.
//!
//! - The keep-lists of `task.list` and `submission.list`, and how one task, one hand-in and one
//!   link of a project or a task are shown.
//! - [`link_host`] and [`work_link`]: a project's or a task's link is shown by its kind, its
//!   label and the site it is on; a link an intern handed in is shown whole only in an answer
//!   about that one intern.
//! - [`InternCheck`] and [`checked_intern`]: `task.list`, `submission.list` and `project.list`
//!   do not refuse a mentor who asks about an intern that is not theirs. They answer with an
//!   empty list, and they answer the same for an id that is no intern's. `warnings.history`
//!   refuses the first and says "not found" to the second. So it is read beside those lists
//!   whenever a list is about ONE intern, and an empty list is only believed when it answered.

use std::collections::BTreeMap;

use super::common::{self, IdKind, Read, ToolError};
use crate::{
    scrub::{self, Scrub},
    shape::{Day, keep, shown},
    staff_api::{Call, WhoAmI},
};

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

/// One id argument that may be left out. Empty text counts as not given.
pub(crate) fn optional_id(
    kind: IdKind,
    value: Option<String>,
) -> Result<Option<String>, ToolError> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(kind, id))
        .transpose()
}

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// One page of `task.list`.
    pub(crate) struct TaskList {
        pub(crate) items: Vec<TaskRow>,
        pub(crate) total: u64,
        pub(crate) counts: StatusCounts,
    }
}

keep! {
    /// One page of `submission.list`.
    pub(crate) struct HandInList {
        pub(crate) items: Vec<HandInRow>,
        pub(crate) total: u64,
        pub(crate) counts: StatusCounts,
    }
}

keep! {
    pub(crate) struct StatusCounts {
        /// By status, over every filter of the request but the status itself.
        pub(crate) statuses: BTreeMap<String, u64>,
    }
}

keep! {
    /// One task as `task.list` sends it: the stored task with the intern's application and the
    /// project joined on. Its description, its reminder settings, the ids that tie the tasks of
    /// a team together, and everything of the application but the name and the email are left
    /// out by not being here.
    pub(crate) struct TaskRow {
        pub(crate) id: String,
        pub(crate) project_id: String,
        pub(crate) application_id: String,
        pub(crate) title: String,
        /// `project` on the one hand-in of a project that is handed in whole; otherwise absent.
        pub(crate) kind: String,
        pub(crate) status: String,
        pub(crate) due_on: String,
        pub(crate) required: bool,
        /// A moment, although the portal calls it `createdOn`.
        pub(crate) created_on: String,
        pub(crate) started_on: String,
        pub(crate) submitted_on: String,
        pub(crate) submitted_late: bool,
        pub(crate) reviewed_on: String,
        /// The version of the newest hand-in; 0 when nothing was handed in.
        pub(crate) submission_version: u64,
        pub(crate) links: Vec<LinkRow>,
        pub(crate) application: PersonRow,
        pub(crate) project: ProjectRef,
    }
}

keep! {
    /// One version of what an intern handed in for a task, as `submission.list` sends it. The
    /// reviewer's feedback is not read here: it is a note about one person, and the tool that
    /// may show it reads it with a keep-list of its own.
    pub(crate) struct HandInRow {
        pub(crate) id: String,
        pub(crate) task_id: String,
        pub(crate) application_id: String,
        pub(crate) version: u64,
        pub(crate) status: String,
        pub(crate) submitted_on: String,
        pub(crate) late: bool,
        pub(crate) reviewed_on: String,
        pub(crate) replaced_on: String,
        /// The main link.
        pub(crate) url: String,
        /// The links beside it.
        pub(crate) links: Vec<ExtraLink>,
        /// The staff API writes this where it takes the file's id out.
        pub(crate) has_attachment: bool,
        /// What the intern wrote beside the work.
        pub(crate) notes: String,
        pub(crate) application: PersonRow,
        pub(crate) task: TaskRef,
    }
}

keep! {
    pub(crate) struct ExtraLink {
        pub(crate) label: String,
        pub(crate) url: String,
    }
}

keep! {
    /// The task a hand-in belongs to.
    pub(crate) struct TaskRef {
        pub(crate) id: String,
        pub(crate) title: String,
        pub(crate) project_id: String,
        pub(crate) status: String,
        pub(crate) kind: String,
    }
}

keep! {
    /// The intern a task or a hand-in belongs to.
    pub(crate) struct PersonRow {
        pub(crate) id: String,
        pub(crate) name: String,
        pub(crate) email: String,
    }
}

keep! {
    pub(crate) struct ProjectRef {
        pub(crate) id: String,
        pub(crate) name: String,
        pub(crate) status: String,
    }
}

keep! {
    /// A link staff put on a project or a task. Who may use it, the GitHub state of a
    /// repository and the link's own id are not read.
    pub(crate) struct LinkRow {
        /// `repository`, `docs`, `design`, `board`, `environment` or `other`.
        pub(crate) kind: String,
        pub(crate) label: String,
        pub(crate) url: String,
        pub(crate) note: String,
        /// `false`: for staff only. The staff API sends neither address nor note of such a link.
        pub(crate) visible_to_interns: bool,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

pub(crate) const NAME_CHARS: usize = 120;
/// The portal takes 200 characters for a task's title.
pub(crate) const TITLE_CHARS: usize = 160;
pub(crate) const STATUS_CHARS: usize = 40;
/// A day or a moment as the portal writes it.
pub(crate) const WHEN_CHARS: usize = 40;
const LINK_KIND_CHARS: usize = 20;
const LINK_LABEL_CHARS: usize = 120;
const LINK_NOTE_CHARS: usize = 200;
const HOST_CHARS: usize = 80;
/// A link is at most 2,000 characters in the portal; what is longer than this is cut.
pub(crate) const LINK_CHARS: usize = 300;
/// What an intern wrote beside a hand-in, up to 10,000 characters there.
const HAND_IN_NOTES_CHARS: usize = 300;
/// How many links of a task, and how many links beside the main one of a hand-in, are shown.
const LINKS_SHOWN: usize = 3;

/// The states in which a task still waits for the intern: not handed in yet, or handed back.
/// Only such a task can be overdue, as on the dashboard ("past their due date and not handed
/// in", `apps/web/src/lib/intern/overview-model.mjs`).
pub(crate) const WAITS_FOR_THE_INTERN: [&str; 3] = ["Todo", "In progress", "Changes requested"];
/// How the portal marks the one hand-in of a project that is handed in whole.
const WHOLE_PROJECT_KIND: &str = "project";
/// A hand-in that waits for its review.
pub(crate) const WAITS_FOR_REVIEW: &str = "Submitted";

/// Who reads the row: a list of several interns' work shows less than an answer about one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Detail {
    /// A list across interns: each row names its intern, links are shown by their site only.
    Several,
    /// An answer about one intern, who is named once at its top: a hand-in's links are shown
    /// whole, and a task's links by kind, label and site.
    OnePerson,
}

shown! {
    /// The intern a row is about.
    pub(crate) struct PersonShown {
        pub(crate) application_id: String,
        pub(crate) name: String,
        pub(crate) email: String,
    }
}

shown! {
    pub(crate) struct ProjectRefShown {
        pub(crate) project_id: String,
        pub(crate) name: String,
        pub(crate) status: String,
    }
}

shown! {
    /// A link staff put on a project or a task.
    pub(crate) struct LinkShown {
        pub(crate) kind: String,
        pub(crate) label: String,
        /// The site the link is on, for example `github.com`.
        pub(crate) host: String,
        /// `true` on a link interns do not see. Its address is never told.
        pub(crate) staff_only: bool,
        /// The whole link, only where the caller asked for the addresses.
        pub(crate) url: String,
        pub(crate) note: String,
    }
}

shown! {
    pub(crate) struct TaskShown {
        pub(crate) task_id: String,
        pub(crate) title: String,
        /// `task`, or `whole_project` for the one hand-in of a project that is handed in whole.
        pub(crate) kind: String,
        pub(crate) status: String,
        pub(crate) required: bool,
        pub(crate) due_on: String,
        /// Whole days since the due day, on a task that still waits for the intern.
        pub(crate) days_overdue: u64,
        pub(crate) created_at: String,
        pub(crate) started_at: String,
        /// When it was last handed in.
        pub(crate) submitted_at: String,
        pub(crate) submitted_late: bool,
        pub(crate) reviewed_at: String,
        /// The version of the newest hand-in; 0 when nothing was handed in.
        pub(crate) hand_in_version: u64,
        pub(crate) intern: PersonShown,
        pub(crate) project: ProjectRefShown,
        pub(crate) link_count: usize,
        pub(crate) links: Vec<LinkShown>,
    }
}

shown! {
    /// The task a hand-in belongs to.
    pub(crate) struct TaskRefShown {
        pub(crate) task_id: String,
        pub(crate) title: String,
        pub(crate) kind: String,
        /// Where the task stands now.
        pub(crate) status: String,
    }
}

shown! {
    pub(crate) struct ExtraLinkShown {
        pub(crate) label: String,
        pub(crate) link: String,
    }
}

shown! {
    pub(crate) struct HandInShown {
        pub(crate) hand_in_id: String,
        pub(crate) version: u64,
        /// `Submitted` (it waits for its review), `Approved`, `Changes requested` or `Replaced`.
        pub(crate) status: String,
        pub(crate) submitted_at: String,
        /// Whole days a hand-in has waited for its review, counted in India's days.
        pub(crate) waiting_days: u64,
        pub(crate) late: bool,
        pub(crate) reviewed_at: String,
        pub(crate) replaced_at: String,
        pub(crate) intern: PersonShown,
        pub(crate) task: TaskRefShown,
        pub(crate) project_id: String,
        /// The site the main link is on. In a list across interns.
        pub(crate) link_host: String,
        /// The main link. In an answer about one intern.
        pub(crate) link: String,
        pub(crate) extra_links: Vec<ExtraLinkShown>,
        pub(crate) extra_link_count: usize,
        pub(crate) has_attachment: bool,
        /// What the intern wrote beside the work.
        pub(crate) notes: String,
    }
}

/// `task`, or `whole_project` for the one hand-in of a project that is handed in whole. The
/// portal marks only the second; a task without a kind is an ordinary task.
fn shown_kind(kind: Option<&str>) -> &'static str {
    if kind.is_some_and(|kind| kind.trim() == WHOLE_PROJECT_KIND) {
        "whole_project"
    } else {
        "task"
    }
}

/// Whether a task in this status still waits for the intern.
pub(crate) fn waits_for_the_intern(status: &str) -> bool {
    WAITS_FOR_THE_INTERN
        .iter()
        .any(|waiting| status.trim().eq_ignore_ascii_case(waiting))
}

/// The day a due date names. The portal writes `YYYY-MM-DD`; a moment is read as its day in
/// India.
pub(crate) fn day_of(text: &str) -> Option<Day> {
    let text = text.trim();
    Day::parse(text).or_else(|| Day::of_instant(text))
}

/// Whole days from `earlier` to `later`; `None` when `later` is the earlier day.
pub(crate) fn days_between(earlier: Day, later: Day) -> Option<u64> {
    u64::try_from(earlier.days_until(later)).ok()
}

/// How many days a task is past its due day: only for a task that still waits for the intern
/// and whose day is before `today`.
pub(crate) fn days_overdue(status: Option<&str>, due_on: Option<&str>, today: Day) -> Option<u64> {
    let due = due_on.and_then(day_of)?;
    status
        .is_some_and(waits_for_the_intern)
        .then(|| days_between(due, today))
        .flatten()
        .filter(|days| *days > 0)
}

/// The intern of a row. `None` when the row names nobody: an empty object would say nothing.
fn shown_person(
    application_id: Option<String>,
    person: Option<PersonRow>,
    scrub: Scrub,
) -> Option<PersonShown> {
    let person = person.unwrap_or_default();
    let shown = PersonShown {
        application_id: common::id_field(application_id.or(person.id), scrub),
        name: common::text_field(person.name, NAME_CHARS, scrub),
        email: common::email_field(person.email, scrub),
    };
    (shown.application_id.is_some() || shown.name.is_some() || shown.email.is_some())
        .then_some(shown)
}

/// One link of a project or a task: its kind, its label and the site it is on. The whole
/// address and the note come only `with_address`, and never for a link that is for staff only.
pub(crate) fn shown_link(link: &LinkRow, with_address: bool, scrub: Scrub) -> LinkShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let staff_only = link.visible_to_interns == Some(false);
    let url = link.url.as_deref().filter(|_| !staff_only);
    LinkShown {
        kind: text(&link.kind, LINK_KIND_CHARS),
        label: text(&link.label, LINK_LABEL_CHARS),
        host: url.and_then(|url| shown_host(url, scrub)),
        staff_only: staff_only.then_some(true),
        url: url
            .filter(|_| with_address)
            .and_then(|url| work_link(Some(url.to_owned()), scrub)),
        note: if with_address && !staff_only {
            text(&link.note, LINK_NOTE_CHARS)
        } else {
            None
        },
    }
}

/// One task. `today` is today in India, for the days a task is overdue.
pub(crate) fn shown_task(row: TaskRow, today: Day, detail: Detail, scrub: Scrub) -> TaskShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let id = |value: Option<String>| common::id_field(value, scrub);
    let days_overdue = days_overdue(row.status.as_deref(), row.due_on.as_deref(), today);
    let link_count = row.links.as_ref().map(Vec::len);
    let project = row.project.unwrap_or_default();
    let project = ProjectRefShown {
        project_id: id(row.project_id.or(project.id)),
        name: text(project.name, NAME_CHARS),
        status: text(project.status, STATUS_CHARS),
    };
    let (intern, links) = match detail {
        Detail::Several => (
            shown_person(row.application_id, row.application, scrub),
            None,
        ),
        Detail::OnePerson => (
            None,
            row.links.filter(|links| !links.is_empty()).map(|links| {
                links
                    .into_iter()
                    .take(LINKS_SHOWN)
                    .map(|link| shown_link(&link, false, scrub))
                    .collect()
            }),
        ),
    };
    TaskShown {
        task_id: id(row.id),
        title: text(row.title, TITLE_CHARS),
        kind: Some(shown_kind(row.kind.as_deref()).to_owned()),
        status: text(row.status, STATUS_CHARS),
        required: row.required,
        due_on: text(row.due_on, WHEN_CHARS),
        days_overdue,
        created_at: text(row.created_on, WHEN_CHARS),
        started_at: text(row.started_on, WHEN_CHARS),
        submitted_at: text(row.submitted_on, WHEN_CHARS),
        submitted_late: row.submitted_late,
        reviewed_at: text(row.reviewed_on, WHEN_CHARS),
        hand_in_version: row.submission_version,
        intern,
        project: (project.project_id.is_some() || project.name.is_some()).then_some(project),
        link_count,
        links,
    }
}

/// One hand-in. `today` is today in India, for the days it has waited for its review.
pub(crate) fn shown_hand_in(
    row: HandInRow,
    today: Day,
    detail: Detail,
    scrub: Scrub,
) -> HandInShown {
    let text =
        |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
    let id = |value: Option<String>| common::id_field(value, scrub);
    let waits = row
        .status
        .as_deref()
        .is_some_and(|status| status.trim().eq_ignore_ascii_case(WAITS_FOR_REVIEW));
    let waiting_days = row
        .submitted_on
        .as_deref()
        .filter(|_| waits)
        .and_then(Day::of_instant)
        // Handed in a moment ago, on a day that has only just begun in India: no days yet.
        .map(|day| days_between(day, today).unwrap_or(0));
    // A hand-in whose task did not come with it says nothing about the task's kind.
    let kind = row
        .task
        .as_ref()
        .map(|task| shown_kind(task.kind.as_deref()).to_owned());
    let task = row.task.unwrap_or_default();
    let project_id = id(task.project_id);
    let task = TaskRefShown {
        task_id: id(row.task_id.or(task.id)),
        title: text(task.title, TITLE_CHARS),
        kind,
        status: text(task.status, STATUS_CHARS),
    };
    let extra_link_count = row.links.as_ref().map(Vec::len).filter(|count| *count > 0);
    let (intern, link_host, link, extra_links) = match detail {
        Detail::Several => (
            shown_person(row.application_id, row.application, scrub),
            row.url.as_deref().and_then(|url| shown_host(url, scrub)),
            None,
            None,
        ),
        Detail::OnePerson => (
            None,
            None,
            work_link(row.url, scrub),
            row.links.filter(|links| !links.is_empty()).map(|links| {
                links
                    .into_iter()
                    .take(LINKS_SHOWN)
                    .map(|extra| ExtraLinkShown {
                        label: text(extra.label, LINK_LABEL_CHARS),
                        link: work_link(extra.url, scrub),
                    })
                    .collect()
            }),
        ),
    };
    HandInShown {
        hand_in_id: id(row.id),
        version: row.version,
        status: text(row.status, STATUS_CHARS),
        submitted_at: text(row.submitted_on, WHEN_CHARS),
        waiting_days,
        late: row.late,
        reviewed_at: text(row.reviewed_on, WHEN_CHARS),
        replaced_at: text(row.replaced_on, WHEN_CHARS),
        intern,
        task: (task.task_id.is_some() || task.title.is_some() || task.kind.is_some())
            .then_some(task),
        project_id,
        link_host,
        link,
        extra_links,
        extra_link_count,
        has_attachment: row.has_attachment,
        notes: text(row.notes, HAND_IN_NOTES_CHARS),
    }
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

/// The site a link is on, as `files.example.com`: lower case, without `www.`, a port, a user
/// name or a password. `None` when the text does not start with a host name.
///
/// The scrub has the same reading of a link for its `[link removed: host]` mark, but keeps it
/// to itself, so this is a second one.
pub(crate) fn link_host(link: &str) -> Option<String> {
    let link = link.trim();
    let after_scheme = link.split_once("://").map_or(link, |(_, rest)| rest);
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let host = host.split(':').next()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let named = (4..=HOST_CHARS).contains(&host.len())
        && host.contains('.')
        && !host.starts_with('.')
        && !host.ends_with('.')
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'));
    named.then(|| host.to_owned())
}

/// The site of a link as an answer shows it. A meeting or invite service is not named: its
/// name alone is scrubbed like the link would be.
fn shown_host(link: &str, scrub: Scrub) -> Option<String> {
    link_host(link).map(|host| scrub.text_cut(&host, HOST_CHARS))
}

/// Whether a web link carries a user name or a password in front of its host
/// (`https://name:secret@github.com/...`), the way a clone address with an access token is
/// written. The portal refuses such a link on a project or a task, but not in a hand-in.
fn carries_a_login(link: &str) -> bool {
    link.split_once("://").is_some_and(|(_, rest)| {
        rest.split(['/', '?', '#'])
            .next()
            .is_some_and(|authority| authority.contains('@'))
    })
}

/// One link to work (a hand-in, or a project's link whose address was asked for) as an answer
/// shows it whole. It goes through `common::link_field`, so a link that has to be removed still
/// says which site it was on. A link with a login in it is removed the same way: the scrub
/// looks for secrets in a link's query, not in front of its host.
pub(crate) fn work_link(value: Option<String>, scrub: Scrub) -> Option<String> {
    let link = value.filter(|link| !link.trim().is_empty())?;
    if !carries_a_login(link.trim()) {
        return common::link_field(Some(link), LINK_CHARS, scrub);
    }
    Some(match link_host(&link) {
        Some(host) if !scrub::holds_removed_link(&host) => {
            let marker = scrub::LINK_REMOVED.trim_end_matches(']');
            format!("{marker}: {host}]")
        }
        _ => scrub::LINK_REMOVED.to_owned(),
    })
}

// ---------------------------------------------------------------------------------------------
// One intern: the check beside a list
// ---------------------------------------------------------------------------------------------

/// The read that stands beside a list about one intern. It refuses a mentor whose intern this
/// is not (403) and answers "Intern not found." for an application without an intern record
/// (404), where the lists answer both with nothing.
pub(crate) const INTERN_CHECK: &str = "warnings.history";

keep! {
    /// What is read of `warnings.history` where it only stands beside a list: who the intern
    /// is. The warnings, the reasons and the daily updates in the same reply are not read.
    pub(crate) struct InternCheck {
        pub(crate) name: String,
        pub(crate) email: String,
        pub(crate) standing: CheckedStanding,
    }
}

keep! {
    pub(crate) struct CheckedStanding {
        /// `Active`, `Paused`, `Completed` or `Dropped`.
        pub(crate) status: String,
    }
}

shown! {
    /// The one intern a list was narrowed to.
    pub(crate) struct InternShown {
        pub(crate) application_id: String,
        pub(crate) name: String,
        pub(crate) email: String,
        /// Where the internship stands: `Active`, `Paused`, `Completed` or `Dropped`.
        pub(crate) status: String,
        /// Said when nothing was found and nothing could check why.
        pub(crate) note: String,
    }
}

/// Whether this role can be answered by the check: it needs `interns.read`.
pub(crate) fn can_check_intern(who: &WhoAmI) -> bool {
    who.has("interns.read") && who.may_call(INTERN_CHECK)
}

/// The check for one intern, to be sent in the same batch as the list.
pub(crate) fn intern_check(application_id: &str) -> Call {
    Call::new(INTERN_CHECK).param("applicationId", application_id)
}

/// What an answer about ONE intern says about that intern, from what the check beside its list
/// answered.
///
/// - The check answered: who the intern is. An empty list is then a true one.
/// - Something was found: the rows stand on their own, whatever became of the check.
/// - Nothing was found (`found_nothing`: the list is empty, and nothing else in the reply
///   shows that this role sees the intern's records) and the check failed: the call fails in
///   the staff API's words, because "none" and "not yours to see" look the same from here.
/// - Nothing was found and the check could not be sent (the role has no `interns.read`): the
///   answer says that it could not be checked.
///
/// `what` names the rows in that sentence: `tasks`, `hand-ins`, `projects`.
pub(crate) fn checked_intern(
    application_id: &str,
    check: Read<InternCheck>,
    found_nothing: bool,
    what: &str,
    scrub: Scrub,
) -> Result<Option<InternShown>, ToolError> {
    let id = common::id_field(Some(application_id.to_owned()), scrub);
    match (check, found_nothing) {
        (Some(Ok(check)), _) => Ok(Some(InternShown {
            application_id: id,
            name: common::text_field(check.name, NAME_CHARS, scrub),
            email: common::email_field(check.email, scrub),
            status: common::text_field(
                check.standing.and_then(|standing| standing.status),
                STATUS_CHARS,
                scrub,
            ),
            note: None,
        })),
        (_, false) => Ok(None),
        (None, true) => Ok(Some(InternShown {
            application_id: id,
            note: Some(format!(
                "No {what} were found for this application_id. This role cannot read intern \
                 records (that needs interns.read), so it could not be checked whether the id \
                 belongs to an intern, or, for a mentor, to one of their own interns."
            )),
            ..InternShown::default()
        })),
        (Some(Err(failure)), true) => {
            let status = failure.status();
            let error = ToolError::from(failure);
            Err(match status {
                Some(404) => error.and(
                    "No intern has this application_id, and only interns have tasks, hand-ins \
                     and projects. Find interns with list_interns.",
                ),
                // Not this role's to see, in the staff API's own words.
                Some(403) => error,
                _ => error.and(
                    "Nothing was found for this intern, but the check that tells an intern \
                     without any from an intern this role may not see could not be read, so \
                     that proves nothing. Try again.",
                ),
            })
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
    use crate::{shape, staff_api::StaffApiError};

    const TASKS: &str = include_str!("../../tests/fixtures/tasks__task_list.json");
    const HAND_INS: &str = include_str!("../../tests/fixtures/tasks__submission_list.json");
    const CHECK: &str = include_str!("../../tests/fixtures/tasks__warnings_history.json");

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

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<TaskList>(TASKS);
        shape::assert_tolerant::<HandInList>(HAND_INS);
        shape::assert_tolerant::<InternCheck>(CHECK);
    }

    fn task(index: usize) -> TaskRow {
        let list: TaskList = serde_json::from_str(TASKS).unwrap();
        list.items.unwrap().into_iter().nth(index).unwrap()
    }

    fn hand_in(index: usize) -> HandInRow {
        let list: HandInList = serde_json::from_str(HAND_INS).unwrap();
        list.items.unwrap().into_iter().nth(index).unwrap()
    }

    #[test]
    fn a_task_keeps_what_a_list_shows_and_nothing_else() {
        let scrub = Scrub::masking_phones();
        let shown =
            serde_json::to_value(shown_task(task(0), today(), Detail::Several, scrub)).unwrap();
        assert_eq!(
            names(&shown),
            [
                "created_at",
                "days_overdue",
                "due_on",
                "hand_in_version",
                "intern",
                "kind",
                "link_count",
                "project",
                "required",
                "status",
                "task_id",
                "title",
            ]
        );
        assert_eq!(names(&shown["intern"]), ["application_id", "email", "name"]);
        assert_eq!(names(&shown["project"]), ["name", "project_id", "status"]);
        assert_eq!(shown["days_overdue"], 5);
        assert_eq!(shown["link_count"], 2);

        // In an answer about one intern the intern is not repeated, and the task's links are
        // shown by kind, label and site. The link for staff only says nothing more than that.
        let shown =
            serde_json::to_value(shown_task(task(0), today(), Detail::OnePerson, scrub)).unwrap();
        assert!(shown.get("intern").is_none(), "{shown}");
        assert_eq!(
            shown["links"],
            json!([
                { "kind": "repository", "label": "Portal repository", "host": "github.com" },
                { "kind": "board", "label": "Sprint board", "staff_only": true }
            ])
        );
    }

    #[test]
    fn a_task_is_overdue_only_while_it_waits_for_the_intern() {
        let today = today();
        let overdue = |status: &str, due: &str| days_overdue(Some(status), Some(due), today);
        assert_eq!(overdue("Todo", "2026-12-24"), Some(1));
        assert_eq!(overdue("In progress", "2026-12-20"), Some(5));
        assert_eq!(overdue("Changes requested", "2026-11-25"), Some(30));
        assert_eq!(overdue(" todo ", "2026-12-24"), Some(1));
        // Due today or later is not overdue.
        assert_eq!(overdue("Todo", "2026-12-25"), None);
        assert_eq!(overdue("Todo", "2026-12-26"), None);
        // Handed in, or done: not overdue, however old the day.
        assert_eq!(overdue("Under review", "2026-12-01"), None);
        assert_eq!(overdue("Approved", "2026-12-01"), None);
        // No readable day, no status: nothing is made up.
        assert_eq!(overdue("Todo", ""), None);
        assert_eq!(overdue("Todo", "soon"), None);
        assert_eq!(days_overdue(None, Some("2026-12-01"), today), None);
        assert_eq!(days_overdue(Some("Todo"), None, today), None);
        // A moment is read as its day in India: 20:00 UTC on the 23rd is the 24th there.
        assert_eq!(overdue("Todo", "2026-12-23T20:00:00.000Z"), Some(1));
    }

    #[test]
    fn a_hand_in_keeps_what_a_list_shows_and_nothing_else() {
        let scrub = Scrub::masking_phones();
        let shown =
            serde_json::to_value(shown_hand_in(hand_in(0), today(), Detail::Several, scrub))
                .unwrap();
        assert_eq!(
            names(&shown),
            [
                "extra_link_count",
                "hand_in_id",
                "has_attachment",
                "intern",
                "link_host",
                "notes",
                "project_id",
                "status",
                "submitted_at",
                "task",
                "version",
                "waiting_days",
            ]
        );
        assert_eq!(
            names(&shown["task"]),
            ["kind", "status", "task_id", "title"]
        );
        assert_eq!(shown["link_host"], "github.com");
        assert_eq!(shown["waiting_days"], 4);
        assert!(!shown.to_string().contains("github.com/"), "{shown}");

        // About one intern: the links whole, and no intern in every row.
        let shown =
            serde_json::to_value(shown_hand_in(hand_in(0), today(), Detail::OnePerson, scrub))
                .unwrap();
        assert!(shown.get("intern").is_none() && shown.get("link_host").is_none());
        assert_eq!(
            shown["link"],
            "https://github.com/zoya-khan/dashboard-cards/pull/7"
        );
        assert_eq!(
            shown["extra_links"],
            json!([{ "label": "Preview", "link": "https://dashboard-cards.example.org/preview" }])
        );
    }

    #[test]
    fn only_a_hand_in_that_waits_for_its_review_has_waiting_days() {
        let scrub = Scrub::masking_phones();
        let row = |status: &str, submitted: &str| -> HandInRow {
            serde_json::from_value(json!({ "status": status, "submittedOn": submitted })).unwrap()
        };
        let waiting = |status: &str, submitted: &str| {
            shown_hand_in(row(status, submitted), today(), Detail::Several, scrub).waiting_days
        };
        assert_eq!(waiting("Submitted", "2026-12-21T10:15:00.000Z"), Some(4));
        // 19:00 UTC on the 24th is already the 25th in India: today.
        assert_eq!(waiting("Submitted", "2026-12-24T19:00:00.000Z"), Some(0));
        // A clock a little ahead never gives a negative wait.
        assert_eq!(waiting("Submitted", "2026-12-26T01:00:00.000Z"), Some(0));
        assert_eq!(waiting("Approved", "2026-12-21T10:15:00.000Z"), None);
        assert_eq!(waiting("Replaced", "2026-12-21T10:15:00.000Z"), None);
        assert_eq!(waiting("Submitted", "last week"), None);
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let scrub = Scrub::masking_phones();
        let row: TaskRow = serde_json::from_value(json!({ "id": "TASK-1", "title": "" })).unwrap();
        assert_eq!(
            serde_json::to_value(shown_task(row, today(), Detail::Several, scrub)).unwrap(),
            json!({ "task_id": "TASK-1", "kind": "task" }),
            "no status, no day, no links and no hand-in are not Todo, never, none and zero"
        );
        let row: HandInRow = serde_json::from_value(json!({ "id": "SUB-1", "links": [] })).unwrap();
        assert_eq!(
            serde_json::to_value(shown_hand_in(row, today(), Detail::OnePerson, scrub)).unwrap(),
            json!({ "hand_in_id": "SUB-1" })
        );
    }

    #[test]
    fn the_site_of_a_link_is_its_host_and_nothing_else() {
        for (link, host) in [
            ("https://github.com/olentra/portal", Some("github.com")),
            (
                "https://www.Figma.com/file/abc?node-id=1",
                Some("figma.com"),
            ),
            (
                "http://staging.example.org:8080/login",
                Some("staging.example.org"),
            ),
            (
                "https://name:secret@git.example.com/repo.git",
                Some("git.example.com"),
            ),
            ("docs.example.com/page#top", Some("docs.example.com")),
            ("  https://example.com  ", Some("example.com")),
            (
                "https://files.example.com/a.pdf?sig=abc",
                Some("files.example.com"),
            ),
            ("", None),
            ("not a link", None),
            ("https://", None),
            ("https://localhost/x", None),
            ("https://exa mple.com/x", None),
        ] {
            assert_eq!(link_host(link).as_deref(), host, "{link:?}");
        }
        // A meeting or invite service is not named, as in every other text.
        let scrub = Scrub::masking_phones();
        assert_eq!(
            shown_host("https://us02web.zoom.us/j/98765432101?pwd=abc", scrub).as_deref(),
            Some(scrub::LINK_REMOVED)
        );
        assert_eq!(
            shown_host("https://join.slack.com/t/olentra/shared_invite/zt-1", scrub).as_deref(),
            Some(scrub::LINK_REMOVED)
        );
    }

    #[test]
    fn a_link_to_work_is_shown_whole_unless_it_gives_something_away() {
        let scrub = Scrub::masking_phones();
        let shown = |link: &str| work_link(Some(link.to_owned()), scrub);
        assert_eq!(
            shown("https://github.com/asha/portal/pull/14").as_deref(),
            Some("https://github.com/asha/portal/pull/14")
        );
        // A signed link and a meeting link, as `common::link_field` leaves them.
        assert_eq!(
            shown("https://files.example.com/report.pdf?sig=abc123").as_deref(),
            Some("[link removed: files.example.com]")
        );
        assert_eq!(
            shown("https://zoom.us/j/98765432101?pwd=abc").as_deref(),
            Some("[link removed]")
        );
        // A clone address with a token in front of the host: only the site is told.
        for with_login in [
            "https://x-access-token:ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/asha/portal.git",
            "https://asha:hunter2@git.example.com/portal.git",
            "https://token@github.com/asha/portal",
        ] {
            let shown = shown(with_login).unwrap();
            assert!(
                shown == "[link removed: github.com]" || shown == "[link removed: git.example.com]",
                "{with_login}: {shown}"
            );
        }
        assert_eq!(
            shown("https://host:secret@zoom.us/j/1").as_deref(),
            Some("[link removed]")
        );
        // An "@" behind the host is part of the path, not a login.
        assert_eq!(
            shown("https://example.com/@asha/post").as_deref(),
            Some("https://example.com/@asha/post")
        );
        assert_eq!(shown("   "), None);
        assert_eq!(work_link(None, scrub), None);
    }

    #[test]
    fn a_link_for_staff_only_never_tells_its_address() {
        let scrub = Scrub::masking_phones();
        let link = |visible: Value| -> LinkRow {
            serde_json::from_value(json!({
                "kind": "environment",
                "label": "Staging",
                "url": "https://staging.example.org/login",
                "note": "Ask Meera for the login",
                "visibleToInterns": visible
            }))
            .unwrap()
        };
        // The staff API takes the address and the note of such a link out. Whatever arrives,
        // nothing of them is shown, with or without the addresses asked for.
        for with_address in [false, true] {
            assert_eq!(
                serde_json::to_value(shown_link(&link(json!(false)), with_address, scrub)).unwrap(),
                json!({ "kind": "environment", "label": "Staging", "staff_only": true })
            );
        }
        assert_eq!(
            serde_json::to_value(shown_link(&link(json!(true)), false, scrub)).unwrap(),
            json!({ "kind": "environment", "label": "Staging", "host": "staging.example.org" })
        );
        assert_eq!(
            serde_json::to_value(shown_link(&link(json!(true)), true, scrub)).unwrap(),
            json!({
                "kind": "environment",
                "label": "Staging",
                "host": "staging.example.org",
                "url": "https://staging.example.org/login",
                "note": "Ask Meera for the login"
            })
        );
        // A link without the flag is one interns see, as the portal reads it.
        assert_eq!(
            serde_json::to_value(shown_link(&link(Value::Null), false, scrub)).unwrap()["host"],
            "staging.example.org"
        );
    }

    fn check() -> InternCheck {
        serde_json::from_str(CHECK).unwrap()
    }

    #[test]
    fn an_empty_list_about_one_intern_is_believed_only_when_the_check_answered() {
        let scrub = Scrub::masking_phones();
        let id = "OL-0b1e2f3a-4567-4901-a345-678901234567";
        let refused = |status: u16, code: &str, message: &str| StaffApiError::Refused {
            status,
            code: code.to_owned(),
            message: message.to_owned(),
        };
        let said = |check: Read<InternCheck>, found_nothing: bool| {
            checked_intern(id, check, found_nothing, "tasks", scrub)
                .map(|shown| shown.map(|shown| serde_json::to_value(shown).unwrap()))
                .map_err(|error| error.text().to_owned())
        };
        let known = json!({
            "application_id": id,
            "name": "Asha Verma",
            "email": "asha.verma@example.com",
            "status": "Active"
        });

        // The check answered: the intern is named, with rows or without.
        assert_eq!(said(Some(Ok(check())), true), Ok(Some(known.clone())));
        assert_eq!(said(Some(Ok(check())), false), Ok(Some(known)));
        // Rows were found: they stand on their own.
        let unavailable = refused(503, "SERVICE_UNAVAILABLE", "Please retry.");
        assert_eq!(said(Some(Err(unavailable.clone())), false), Ok(None));
        assert_eq!(said(None, false), Ok(None));

        // Nothing was found, and the check says why.
        assert_eq!(
            said(
                Some(Err(refused(404, "NOT_FOUND", "Intern not found."))),
                true
            ),
            Err(
                "NOT_FOUND: Intern not found. No intern has this application_id, and only \
                 interns have tasks, hand-ins and projects. Find interns with list_interns."
                    .to_owned()
            )
        );
        assert_eq!(
            said(
                Some(Err(refused(
                    403,
                    "FORBIDDEN",
                    "You can only manage interns you mentor."
                ))),
                true
            ),
            Err("FORBIDDEN: You can only manage interns you mentor.".to_owned())
        );
        // Nothing was found and the check could not be read: that proves nothing.
        assert_eq!(
            said(Some(Err(unavailable)), true),
            Err(
                "SERVICE_UNAVAILABLE: Please retry. Nothing was found for this intern, but the \
                 check that tells an intern without any from an intern this role may not see \
                 could not be read, so that proves nothing. Try again."
                    .to_owned()
            )
        );
        // Nothing was found and no check could be sent: said, and not passed off as "none".
        let unchecked = said(None, true).unwrap().unwrap();
        assert_eq!(names(&unchecked), ["application_id", "note"]);
        assert!(
            unchecked["note"]
                .as_str()
                .unwrap()
                .starts_with("No tasks were found for this application_id. This role cannot read"),
            "{unchecked}"
        );
    }
}
