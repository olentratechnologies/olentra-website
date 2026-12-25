//! The standing strip and the standing drawer of the Interns page: `get_warnings_and_standing`.
//!
//! One tool with two answers.
//!
//! Without an `application_id` it is about the interns of a batch: how many stand at each
//! warning level, the warning policy with its last and next daily check, and one list. Two of
//! the lists come from `warnings.overview` as the portal works them out (who the next check
//! would warn, who is paused). That read names nobody for having a warning unless they have
//! lapsed again, so the third list, everyone with a warning, reads the batch's active interns
//! from `intern.list` and keeps those whose record says so.
//!
//! With an `application_id` it is about one intern, from `warnings.history`: their standing,
//! what the next check would do and why, and their warnings, pauses and leave. What staff wrote
//! (why someone was paused or is on leave, the note of a warning) comes from a second read of
//! the same method with `include`, only when the caller asks for `notes`.
//!
//! Two things are never done here: `warnings.check` is not a read (with `apply` it issues a
//! warning) and is never called, and the reasons the portal gives for a warning or a pause are
//! one person's own and are only in the answer about that one person, never in a list.

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{
    applications::Schedule,
    common::{
        self, Answer, BatchBasis, IdKind, Needs, Part, Read, Scope, Section, ToolError, ToolResult,
        ToolSpec, UNREADABLE, taken,
    },
    standing_support::{more_than, paged},
};
use crate::{
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{self, Nullable, Page, keep, shown},
    staff_api::{BatchReplies, Call, Include, StaffApiError},
};

// The three lists, each under the name it has in `list` and in the answer.
const ABOUT_TO_BE_WARNED: Section = Section {
    name: "about_to_be_warned",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.overview"],
};
const WITH_WARNINGS: Section = Section {
    name: "with_warnings",
    needs: Needs::All(&["interns.read"]),
    reads: &["intern.list"],
};
const PAUSED: Section = Section {
    name: "paused",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.overview"],
};
/// The counts and the policy beside a list. They are the whole of `warnings.overview` for the
/// two lists that come from it, and an extra beside the third.
const OVERVIEW: Section = Section {
    name: "counts",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.overview"],
};

/// What the answer about one intern rests on.
const INTERN: Section = Section {
    name: "intern",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history"],
};
// The parts of the answer about one intern, each under the name it has in `sections`.
const STANDING: Section = Section {
    name: "standing",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history"],
};
const HISTORY: Section = Section {
    name: "history",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history"],
};
const NOTES: Section = Section {
    name: "notes",
    needs: Needs::All(&["interns.read"]),
    reads: &["warnings.history"],
};

pub(crate) const GET_WARNINGS_AND_STANDING: ToolSpec = ToolSpec {
    name: "get_warnings_and_standing",
    sections: &[
        ABOUT_TO_BE_WARNED,
        WITH_WARNINGS,
        PAUSED,
        STANDING,
        HISTORY,
        NOTES,
    ],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&GET_WARNINGS_AND_STANDING];

const DEFAULT_PAGE_SIZE: u32 = 25;
const LARGEST_PAGE_SIZE: u32 = 50;
/// The most warnings an intern can have (`MAX_WARNINGS` in the portal's warning policy).
const MOST_WARNINGS: u64 = 3;
/// `warnings.overview` lists at most this many interns who have lapsed; its count is of all.
const OVERVIEW_ROWS: usize = 200;
/// Looking for interns with a warning reads the scope in pages of this size, the largest there is,
const SCAN_PAGE_SIZE: u64 = 100;
/// and at most this many of them. Beyond that the answer says that it is not complete.
const SCAN_PAGES: u64 = 5;
/// How many entries of one intern's history are shown, the newest first.
const ENTRIES_SHOWN: usize = 20;
/// `warnings.history` sends at most this many entries, and does not say whether there are more.
const ENTRIES_SENT: usize = 100;
const REASONS_SHOWN: usize = 8;
const REASON_CHARS: usize = 300;
const NOTE_CHARS: usize = 300;
const SHORT_REASON_CHARS: usize = 200;

const NARROW_LIST: &str = "Narrow the list with batch or schedule, or ask for a smaller page_size.";
const NARROW_SECTIONS: &str = "Ask for fewer sections at a time: list only the ones you need in \
    sections.";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// `warnings.overview`. Its list of interns without open tasks is not read here
    /// (`find_interns_needing_work` shows it), only counted.
    struct Overview {
        policy: Policy,
        counts: Counts,
        due: Vec<LapsedRow>,
        paused: Vec<PausedRow>,
    }
}

keep! {
    /// The warning policy. The address interns are told to write to, and when the policy was
    /// last switched on, are left out by not being here.
    struct Policy {
        mode: String,
        inactive_days: u64,
        weekends: bool,
        overdue_grace_days: u64,
        missed_meetings: u64,
        auto_pause: bool,
        rules: Rules,
        next_run_at: String,
        last_run: LastRun,
    }
}

keep! {
    struct Rules {
        not_started: bool,
        no_activity: bool,
        overdue: bool,
        changes_pending: bool,
        checkins: bool,
        meetings: bool,
    }
}

keep! {
    /// The last daily check. A Test-mode key gets its day and mode only: the numbers are of
    /// real interns.
    struct LastRun {
        day: String,
        at: String,
        mode: String,
        checked: u64,
        due: u64,
        warned: u64,
        paused: u64,
        recommended: u64,
        failed: u64,
    }
}

keep! {
    struct Counts {
        active: u64,
        good: u64,
        level1: u64,
        level2: u64,
        level3: u64,
        excused: u64,
        paused: u64,
        due: u64,
        no_work: u64,
        pause_recommended: u64,
    }
}

keep! {
    /// One intern the next check would warn. Why (`reasons`, with the titles of their tasks) is
    /// one person's own and is left out by not being here, like the id of the intern record.
    struct LapsedRow {
        application_id: String,
        name: String,
        email: String,
        program: String,
        program_id: String,
        schedule: String,
        mentor_name: String,
        level: u64,
        action: String,
        next_level: u64,
        pause_recommended_at: String,
    }
}

keep! {
    /// One paused intern. Why they were paused is left out by not being here.
    struct PausedRow {
        application_id: String,
        name: String,
        email: String,
        program: String,
        program_id: String,
        schedule: String,
        mentor_name: String,
        paused_at: String,
    }
}

keep! {
    struct InternList {
        items: Vec<InternRow>,
        total: u64,
    }
}

keep! {
    /// One intern as `intern.list` sends it, as far as a list of warnings needs it.
    struct InternRow {
        application_id: String,
        batch: String,
        mentor_name: String,
        standing: StandingOnRecord,
        application: Person,
    }
}

keep! {
    struct StandingOnRecord {
        level: u64,
        last_warning_at: String,
        excused_until: String,
        pause_recommended_at: String,
    }
}

keep! {
    struct Person {
        name: String,
        email: String,
        program: String,
        program_id: String,
        schedule: String,
    }
}

keep! {
    /// `warnings.history`: one intern. Their daily updates are left out by not being here
    /// (`get_intern_work` shows them).
    struct HistoryReply {
        name: String,
        email: String,
        standing: StandingRow,
        /// `null` for an intern who is not Active: the daily check skips them.
        evaluation: Nullable<Evaluation>,
        policy: PolicyBrief,
        rows: Vec<EntryRow>,
    }
}

keep! {
    /// The two reasons are only sent with `include: ["notes"]`, and then always, as texts that
    /// may be empty.
    struct StandingRow {
        status: String,
        level: u64,
        last_warning_at: String,
        paused_at: String,
        paused_reason: String,
        resumed_at: String,
        excused_until: String,
        excused_reason: String,
        pause_recommended_at: String,
    }
}

keep! {
    struct Evaluation {
        state: String,
        reasons: Vec<Lapse>,
        action: String,
        next_level: u64,
        checkable_on: String,
        open_tasks: u64,
    }
}

keep! {
    /// Why a lapse counts. The ids of the tasks behind it are left out by not being here.
    struct Lapse {
        code: String,
        label: String,
        detail: String,
    }
}

keep! {
    struct PolicyBrief {
        mode: String,
        inactive_days: u64,
        auto_pause: bool,
    }
}

keep! {
    /// One entry of an intern's history: a warning, a pause, a resume, a leave, or a pause that
    /// was recommended. `note`, `withdraw_reason` and the `detail` of its reasons are only sent
    /// with `include: ["notes"]`.
    struct EntryRow {
        kind: String,
        level: u64,
        label: String,
        reasons: Vec<Lapse>,
        note: String,
        source: String,
        issued_at: String,
        status: String,
        until: String,
        issued_by: String,
        withdrawn_at: String,
        withdraw_reason: String,
        withdrawn_by: String,
        acknowledged_at: String,
        response: String,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    /// One intern in a list. Each list fills the fields its read gives.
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
        /// How many warnings are active, 0 to 3.
        standing_level: u64,
        /// What the next check would issue.
        next_step: String,
        pause_recommended_at: String,
        last_warning_at: String,
        /// The last day of an approved leave.
        excused_until: String,
        paused_at: String,
    }
}

/// What was listed, said back.
#[derive(Serialize)]
struct FiltersShown {
    list: &'static str,
    /// What that list holds.
    list_holds: &'static str,
    /// `false` when more interns belong on the list than the portal or this server read. Left
    /// out when that cannot be told.
    #[serde(skip_serializing_if = "Option::is_none")]
    complete: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interns_checked: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interns_in_scope: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

shown! {
    /// How many interns of the scope stand where. All but `paused` are among the active ones.
    struct CountsShown {
        active: u64,
        good_standing: u64,
        first_warning: u64,
        second_warning: u64,
        final_warning: u64,
        on_leave: u64,
        about_to_be_warned: u64,
        pause_recommended: u64,
        no_open_tasks: u64,
        paused: u64,
    }
}

shown! {
    struct PolicyShown {
        mode: String,
        mode_means: String,
        /// Working days without work before a lapse counts.
        inactive_days: u64,
        weekends_count: bool,
        overdue_grace_days: u64,
        missed_meetings: u64,
        auto_pause: bool,
        rules_on: Vec<&'static str>,
        next_check_at: String,
        last_check: LastCheckShown,
    }
}

shown! {
    struct LastCheckShown {
        checked_on: String,
        finished_at: String,
        mode: String,
        interns_checked: u64,
        lapsed: u64,
        warned: u64,
        paused: u64,
        pause_recommended: u64,
        failed: u64,
    }
}

shown! {
    struct PersonShown {
        application_id: String,
        name: String,
        email: String,
    }
}

shown! {
    struct StandingShown {
        status: String,
        standing_level: u64,
        standing_level_out_of: u64,
        standing_label: &'static str,
        last_warning_at: String,
        paused_at: String,
        resumed_at: String,
        excused_until: String,
        pause_recommended_at: String,
        next_check: Part<NextCheckShown>,
        policy: PolicyBriefShown,
    }
}

shown! {
    struct NextCheckShown {
        state: String,
        summary: String,
        next_step: String,
        reasons: Vec<ReasonShown>,
        more_reasons: usize,
        lapses_count_again_on: String,
        open_tasks: u64,
    }
}

shown! {
    struct ReasonShown {
        rule: String,
        label: String,
        detail: String,
    }
}

shown! {
    struct PolicyBriefShown {
        mode: String,
        inactive_days: u64,
        auto_pause: bool,
    }
}

shown! {
    struct HistoryShown {
        entries: Vec<EntryShown>,
        earlier_entries: usize,
        note: &'static str,
    }
}

shown! {
    struct EntryShown {
        kind: String,
        label: String,
        /// For a warning: which of the three it was.
        warning_level: u64,
        issued_at: String,
        issued_by: String,
        source: String,
        status: String,
        /// For a leave: its last day.
        leave_until: String,
        /// The rules that had lapsed, by their labels.
        rules: Vec<String>,
        withdrawn_at: String,
        withdrawn_by: String,
        acknowledged_at: String,
        intern_reply: String,
    }
}

shown! {
    struct NotesShown {
        paused_reason: String,
        leave_reason: String,
        entries: Vec<EntryNotesShown>,
        /// Entries older than the ones looked at here that have notes too.
        earlier_entries_with_notes: usize,
        nothing_on_record: bool,
    }
}

shown! {
    struct EntryNotesShown {
        kind: String,
        label: String,
        issued_at: String,
        note: String,
        reason_details: Vec<ReasonShown>,
        withdraw_reason: String,
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// The lists. (Not a doc comment: it would be served to the client as a description.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum StandingList {
    AboutToBeWarned,
    WithWarnings,
    Paused,
}

/// Said in every answer to a Test-mode key.
const TEST_ACCOUNTS_ARE_SKIPPED: &str = "The daily check skips test accounts: what it would do \
    is worked out here, and never happens to them.";

impl StandingList {
    const fn spec(self) -> &'static Section {
        match self {
            Self::AboutToBeWarned => &ABOUT_TO_BE_WARNED,
            Self::WithWarnings => &WITH_WARNINGS,
            Self::Paused => &PAUSED,
        }
    }

    /// What the list holds, said back in every answer.
    const fn holds(self) -> &'static str {
        match self {
            Self::AboutToBeWarned => {
                "Active interns who have lapsed now: the next daily check would issue what \
                 next_step says. Highest standing_level first."
            }
            Self::WithWarnings => {
                "Active interns with at least one active warning (standing_level 1 to 3), the \
                 highest first."
            }
            Self::Paused => "Interns whose internship is paused, the most recently paused first.",
        }
    }
}

// The parts of the answer about one intern.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum StandingSection {
    Standing,
    History,
    Notes,
}

impl StandingSection {
    /// Every part, in the order an answer is put together.
    const ALL: [Self; 3] = [Self::Standing, Self::History, Self::Notes];
    /// What an answer holds when `sections` is left out. Notes are private and come only when
    /// asked for.
    const DEFAULT: [Self; 2] = [Self::Standing, Self::History];

    const fn spec(self) -> &'static Section {
        match self {
            Self::Standing => &STANDING,
            Self::History => &HISTORY,
            Self::Notes => &NOTES,
        }
    }
}

/// The arguments of `get_warnings_and_standing`. Every one is optional. It has no `Debug`: they
/// can name a person.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct StandingArgs {
    /// One intern, by their application id: it starts with "OL-" and is in every row that names
    /// a person (find it with list_interns or search_applications). The answer is then about
    /// that intern only, and list, batch, schedule, page and page_size must be left out.
    #[serde(default)]
    #[schemars(with = "String")]
    pub application_id: Option<String>,
    /// Only with application_id: the parts to return. Left out or empty: standing and history.
    /// standing: status, standing_level (active warnings, 0 to 3), when they were last warned,
    /// paused or resumed, leave, and next_check: what the next daily check would do (state due
    /// = lapsed now, clear, cooldown = in a recovery period, excused = on leave,
    /// not-started, or not checked for an intern who is not Active) with the rules that lapsed
    /// and the portal's sentence for each. history: the 20 newest warnings, pauses, resumes and
    /// leave entries, with who issued each, the rules behind it, whether it was withdrawn or
    /// acknowledged, and the intern's reply. Only when listed here: notes (why they were paused
    /// or are on leave, the note of each entry, why a warning was withdrawn). notes is what
    /// staff wrote about a person: list it only when the question needs it. One key can read
    /// notes about 20 times in 10 minutes.
    #[serde(default)]
    #[schemars(with = "Vec<StandingSection>")]
    pub sections: Option<Vec<StandingSection>>,
    /// Without application_id: which list to return. Left out: about_to_be_warned.
    /// about_to_be_warned: active interns who have lapsed now, with what the next daily check
    /// would issue (next_step). When the policy's mode is not "on", nothing is actually issued.
    /// with_warnings: active interns who have one or more active warnings. paused: interns
    /// whose internship is paused. The counts in the answer cover all of them, whichever list
    /// is asked for. No list says why: ask again with one application_id for the reasons.
    #[serde(default)]
    #[schemars(with = "StandingList")]
    pub list: Option<StandingList>,
    /// The batch the interns are in now, by its name (for example "Batch 2"), or "all" for
    /// every batch. Left out: the current batch, the one new applications go to, which may have
    /// no interns yet; the answer then names the other batches.
    #[serde(default)]
    #[schemars(with = "String")]
    pub batch: Option<String>,
    /// Only full-time or only part-time interns.
    #[serde(default)]
    #[schemars(with = "Schedule")]
    pub schedule: Option<Schedule>,
    /// Which page of the list, from 1. Left out: 1.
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

#[tool_router(router = tool_router_standing, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "get_warnings_and_standing",
        title = "Warnings and standing",
        description = "Interns page: warnings and standing. Returns, for the interns of a batch, \
            how many stand at each warning level (standing_level, 0 to 3 active warnings), are \
            on leave, have lapsed, have no open tasks or are paused; the warning policy with \
            its last and next daily check; and one list chosen with list: about_to_be_warned \
            (lapsed now, with what the next check would issue; the default), with_warnings or \
            paused. Rows hold application_id, name, email, role, schedule, mentor and \
            standing_level. With application_id it returns one intern instead: their standing, \
            what the next check would do and why, and their history of warnings, pauses and \
            leave; what staff wrote (pause and leave reasons, notes) only with sections \
            [\"notes\"]. Use it for who has warnings, who is about to be warned and who is \
            paused. Batch means the batch an intern is in now; without batch it covers the \
            current batch. A mentor sees only their own interns. It never issues a warning. \
            Needs the interns.read permission.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_warnings_and_standing(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<StandingArgs>,
    ) -> CallToolResult {
        common::finished(standing(&ctx, args).await)
    }
}

async fn standing(ctx: &Ctx, args: StandingArgs) -> ToolResult {
    // Every argument is checked before anything is sent.
    let application_id = args
        .application_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| common::id_arg(IdKind::Application, id))
        .transpose()?;
    let sections = args.sections.unwrap_or_default();

    let Some(application_id) = application_id else {
        if !sections.is_empty() {
            return Err(ToolError::invalid(
                "sections chooses the parts of the answer about one intern, so it needs \
                 application_id as well. Leave it out for a list.",
            ));
        }
        let batch = common::text_arg("batch", args.batch, common::BATCH_NAME_MAX_CHARS)?;
        let (page, page_size) = common::page_args(
            args.page,
            args.page_size,
            DEFAULT_PAGE_SIZE,
            LARGEST_PAGE_SIZE,
        )?;
        let asked = Asked {
            list: args.list.unwrap_or(StandingList::AboutToBeWarned),
            batch,
            schedule: args.schedule.map(Schedule::as_stored),
            page,
            page_size,
        };
        return lists(ctx, asked).await;
    };

    // An argument that would be ignored is refused: the caller would take a list's filter for
    // something that narrowed the answer about one person.
    let for_lists = [
        ("list", args.list.is_some()),
        ("batch", args.batch.is_some()),
        ("schedule", args.schedule.is_some()),
        ("page", args.page.is_some()),
        ("page_size", args.page_size.is_some()),
    ];
    if let Some((name, _)) = for_lists.iter().find(|(_, given)| *given) {
        return Err(ToolError::invalid(format!(
            "With application_id the answer is about one intern, so {name} does not apply. \
             Leave out list, batch, schedule, page and page_size, or leave out application_id \
             for a list."
        )));
    }
    one_intern(ctx, &application_id, &sections).await
}

// ---------------------------------------------------------------------------------------------
// The lists
// ---------------------------------------------------------------------------------------------

/// What a call for a list asked for, checked.
struct Asked {
    list: StandingList,
    batch: Option<String>,
    schedule: Option<&'static str>,
    page: u64,
    page_size: u64,
}

/// The rows of a list before paging, and what is said about how they were found.
struct Listed {
    rows: Vec<InternShown>,
    complete: Option<bool>,
    interns_checked: Option<u64>,
    interns_in_scope: Option<u64>,
    note: Option<String>,
}

async fn lists(ctx: &Ctx, asked: Asked) -> ToolResult {
    let Asked {
        list,
        batch,
        schedule,
        page,
        page_size,
    } = asked;

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let section = list.spec();
    if let Some(reason) = section.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(section.name, reason)
            .finish(ctx));
    }
    let overview_refused = OVERVIEW.refusal(&who);

    let mut scope = Scope::for_batch(ctx, &who, batch, false, BatchBasis::Intern)
        .await?
        .with_schedule(schedule);
    let overview_call = Call::new("warnings.overview")
        .param_if("batch", scope.batch())
        .param_if("schedule", schedule);
    let scrub = Scrub::masking_phones();

    let (listed, overview): (Listed, Read<Overview>) = match list {
        StandingList::AboutToBeWarned | StandingList::Paused => {
            // The list is a part of the overview: without it there is no answer.
            let mut overview = ctx
                .call::<Overview>(overview_call)
                .await
                .map_err(narrowed)?
                .data;
            let listed = if list == StandingList::Paused {
                let rows = common::required(overview.paused.take())?;
                Listed {
                    rows: rows
                        .into_iter()
                        .map(|row| InternShown::paused(row, scrub))
                        .collect(),
                    complete: None,
                    interns_checked: None,
                    interns_in_scope: None,
                    note: None,
                }
            } else {
                let rows = common::required(overview.due.take())?;
                lapsed(rows, overview.counts.as_ref(), scrub)
            };
            (listed, Some(Ok(overview)))
        }
        StandingList::WithWarnings => {
            let in_scope = Call::new("intern.list")
                .param("status", "Active")
                .param_if("batch", scope.batch())
                .param_if("schedule", schedule)
                .param("sortField", "name")
                .param("sortDirection", "asc");
            let with_overview = overview_refused.is_none();
            let mut calls = Vec::new();
            if with_overview {
                calls.push(overview_call);
            }
            calls.push(scan_page(&in_scope, 1));
            let mut sent = calls.clone().into_iter();
            let mut replies = ctx.batch(calls).await.map_err(narrowed)?;
            let overview: Read<Overview> = if with_overview {
                Some(taken(ctx, &mut replies, &mut sent).await)
            } else {
                None
            };
            let listed = warned(ctx, &in_scope, &mut replies, &mut sent, scrub).await?;
            (listed, overview)
        }
    };

    let (rows, total) = paged(listed.rows, page, page_size);
    if total == 0 {
        scope.nothing_found(ctx).await?;
    }

    let mut answer = Answer::new(scope)
        .rows(section.name, rows, Page::new(page, page_size, total))
        .section(
            "filters",
            FiltersShown {
                list: section.name,
                list_holds: list.holds(),
                complete: listed.complete,
                interns_checked: listed.interns_checked,
                interns_in_scope: listed.interns_in_scope,
                note: listed.note,
            },
        )
        .section("standing_level_out_of", MOST_WARNINGS)
        .narrow_by(NARROW_LIST);
    if who.test_mode {
        answer = answer.section("note", TEST_ACCOUNTS_ARE_SKIPPED);
    }
    // The list stands without its counts or its policy, but neither is passed off as nothing.
    answer = match (&overview, overview_refused) {
        (Some(Ok(overview)), _) => {
            let answer = match &overview.counts {
                Some(counts) => answer.section(OVERVIEW.name, CountsShown::of(counts)),
                None => answer.failed(OVERVIEW.name, &UNREADABLE),
            };
            match &overview.policy {
                Some(policy) => answer.section("policy", PolicyShown::of(policy, scrub)),
                None => answer.failed("policy", &UNREADABLE),
            }
        }
        (Some(Err(failure)), _) => answer
            .failed(OVERVIEW.name, failure)
            .failed("policy", failure),
        (None, Some(reason)) => answer
            .unavailable(OVERVIEW.name, reason.clone())
            .unavailable("policy", reason),
        (None, None) => answer
            .failed(OVERVIEW.name, &UNREADABLE)
            .failed("policy", &UNREADABLE),
    };
    Ok(answer.finish(ctx))
}

/// A failure of a read a list rests on, with how to ask for less when it was too large.
fn narrowed(failure: StaffApiError) -> ToolError {
    let too_large = failure.code() == "RESPONSE_TOO_LARGE";
    let error = ToolError::from(failure);
    if too_large {
        error.and(NARROW_LIST)
    } else {
        error
    }
}

/// The interns the next check would warn. The portal lists the first 200 and counts them all.
fn lapsed(rows: Vec<LapsedRow>, counts: Option<&Counts>, scrub: Scrub) -> Listed {
    let listed = u64::try_from(rows.len()).unwrap_or(u64::MAX);
    let all = counts.and_then(|counts| counts.due);
    let complete = match all {
        Some(all) => Some(all <= listed),
        // Fewer than the portal lists at most: nothing was left off.
        None if rows.len() < OVERVIEW_ROWS => Some(true),
        None => None,
    };
    let note = all.filter(|all| *all > listed).map(|all| {
        format!(
            "The portal lists only the first {listed} of the {all} interns who have lapsed. \
             Narrow the scope with batch or schedule to see the others."
        )
    });
    Listed {
        rows: rows
            .into_iter()
            .map(|row| InternShown::lapsed(row, scrub))
            .collect(),
        complete,
        interns_checked: None,
        interns_in_scope: all.filter(|all| *all > listed),
        note,
    }
}

/// One page of the scope's active interns.
fn scan_page(in_scope: &Call, page: u64) -> Call {
    in_scope
        .clone()
        .param("page", page)
        .param("pageSize", SCAN_PAGE_SIZE)
}

/// The active interns of the scope who have a warning. `intern.list` has no such filter, so
/// the scope is read in pages of 100 (the first is the next reply of `replies`, the others go
/// out as one more batch) and the rows are looked at here. At most [`SCAN_PAGES`] pages are
/// read. A page that cannot be read fails the whole list: part of a scope would otherwise be
/// passed off as everyone with a warning.
async fn warned(
    ctx: &Ctx,
    in_scope: &Call,
    replies: &mut BatchReplies,
    sent: &mut impl Iterator<Item = Call>,
    scrub: Scrub,
) -> Result<Listed, ToolError> {
    let first: InternList = taken(ctx, replies, sent).await.map_err(narrowed)?;
    let mut read = common::required(first.items)?;
    let in_scope_total = common::required(first.total)?;

    let pages = in_scope_total.div_ceil(SCAN_PAGE_SIZE).min(SCAN_PAGES);
    if pages > 1 {
        let calls: Vec<Call> = (2..=pages).map(|page| scan_page(in_scope, page)).collect();
        let mut sent = calls.clone().into_iter();
        let mut replies = ctx.batch(calls).await.map_err(narrowed)?;
        for _ in 2..=pages {
            let more: InternList = taken(ctx, &mut replies, &mut sent)
                .await
                .map_err(narrowed)?;
            read.extend(common::required(more.items)?);
        }
    }

    let checked = u64::try_from(read.len()).unwrap_or(u64::MAX);
    // The scope can be smaller by the time its last page is read than its first page promised.
    let in_scope_total = in_scope_total.max(checked);
    let mut with_warnings: Vec<InternRow> = read
        .into_iter()
        .filter(|row| {
            row.standing
                .as_ref()
                .and_then(|standing| standing.level)
                .is_some_and(|level| level > 0)
        })
        .collect();
    // The highest level first; among equals the order the staff API sorted them in, by name.
    with_warnings.sort_by_key(|row| {
        std::cmp::Reverse(row.standing.as_ref().and_then(|standing| standing.level))
    });
    let complete = checked >= in_scope_total;
    Ok(Listed {
        rows: with_warnings
            .into_iter()
            .map(|row| InternShown::warned(row, scrub))
            .collect(),
        complete: Some(complete),
        interns_checked: Some(checked),
        interns_in_scope: (!complete).then_some(in_scope_total),
        note: (!complete).then(|| {
            format!(
                "Only the first {checked} of the {in_scope_total} active interns in this scope \
                 were checked for warnings, so the list may miss some. Narrow the scope with \
                 batch or schedule."
            )
        }),
    })
}

/// The portal's names for the four standings.
const fn standing_label(level: u64) -> Option<&'static str> {
    match level {
        0 => Some("Good standing"),
        1 => Some("First warning"),
        2 => Some("Second warning"),
        3 => Some("Final warning"),
        _ => None,
    }
}

/// What the next check would issue, in the words of the Interns page.
fn next_step(action: Option<&str>, next_level: Option<u64>) -> Option<String> {
    match action?.trim() {
        "pause" => Some("Pause".to_owned()),
        "recommend" => Some("Pause recommended".to_owned()),
        "warning" => Some(
            next_level
                .filter(|level| *level > 0)
                .and_then(standing_label)
                .unwrap_or("Warning")
                .to_owned(),
        ),
        _ => None,
    }
}

impl InternShown {
    fn lapsed(row: LapsedRow, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        Self {
            application_id: common::id_field(row.application_id, scrub),
            name: text(row.name, 120),
            email: common::email_field(row.email, scrub),
            role: text(row.program, 120),
            role_id: common::id_field(row.program_id, scrub),
            schedule: text(row.schedule, 20),
            mentor: text(row.mentor_name, 120),
            standing_level: row.level,
            next_step: next_step(row.action.as_deref(), row.next_level),
            pause_recommended_at: text(row.pause_recommended_at, 40),
            ..Self::default()
        }
    }

    fn paused(row: PausedRow, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        Self {
            application_id: common::id_field(row.application_id, scrub),
            name: text(row.name, 120),
            email: common::email_field(row.email, scrub),
            role: text(row.program, 120),
            role_id: common::id_field(row.program_id, scrub),
            schedule: text(row.schedule, 20),
            mentor: text(row.mentor_name, 120),
            paused_at: text(row.paused_at, 40),
            ..Self::default()
        }
    }

    fn warned(row: InternRow, scrub: Scrub) -> Self {
        let text =
            |value: Option<String>, max_chars: usize| common::text_field(value, max_chars, scrub);
        let person = row.application.unwrap_or_default();
        let standing = row.standing.unwrap_or_default();
        Self {
            application_id: common::id_field(row.application_id, scrub),
            name: text(person.name, 120),
            email: common::email_field(person.email, scrub),
            role: text(person.program, 120),
            role_id: common::id_field(person.program_id, scrub),
            batch: text(row.batch, 120),
            schedule: text(person.schedule, 20),
            mentor: text(row.mentor_name, 120),
            standing_level: standing.level,
            pause_recommended_at: text(standing.pause_recommended_at, 40),
            last_warning_at: text(standing.last_warning_at, 40),
            excused_until: text(standing.excused_until, 40),
            ..Self::default()
        }
    }
}

impl CountsShown {
    fn of(counts: &Counts) -> Self {
        Self {
            active: counts.active,
            good_standing: counts.good,
            first_warning: counts.level1,
            second_warning: counts.level2,
            final_warning: counts.level3,
            on_leave: counts.excused,
            about_to_be_warned: counts.due,
            pause_recommended: counts.pause_recommended,
            no_open_tasks: counts.no_work,
            paused: counts.paused,
        }
    }
}

/// What each mode of the policy does, as the Settings page explains it.
fn mode_means(mode: &str) -> Option<&'static str> {
    match mode {
        "on" => Some(
            "On: the daily check (10:00 India time on working days) warns interns who have \
             lapsed.",
        ),
        "preview" => Some(
            "Preview: the daily check records who would have been warned. Nothing is sent and \
             nobody is warned or paused.",
        ),
        "off" => Some(
            "Off: nobody is warned or paused. about_to_be_warned shows who has lapsed right \
             now, so what switching warnings on would do.",
        ),
        _ => None,
    }
}

impl PolicyShown {
    fn of(policy: &Policy, scrub: Scrub) -> Self {
        let text = |value: &Option<String>, max_chars: usize| {
            common::text_field(value.clone(), max_chars, scrub)
        };
        // The portal's own labels for its six rules.
        let rules_on = policy.rules.as_ref().map(|rules| {
            [
                (rules.not_started, "Task not started"),
                (rules.no_activity, "No work reported"),
                (rules.overdue, "Task overdue"),
                (rules.changes_pending, "Requested changes not made"),
                (rules.checkins, "Weekly check-in missed"),
                (rules.meetings, "Stand-up meetings missed"),
            ]
            .into_iter()
            .filter_map(|(on, label)| (on == Some(true)).then_some(label))
            .collect()
        });
        Self {
            mode_means: policy
                .mode
                .as_deref()
                .and_then(|mode| mode_means(mode.trim()))
                .map(str::to_owned),
            mode: text(&policy.mode, 20),
            inactive_days: policy.inactive_days,
            weekends_count: policy.weekends,
            overdue_grace_days: policy.overdue_grace_days,
            missed_meetings: policy.missed_meetings,
            auto_pause: policy.auto_pause,
            rules_on,
            next_check_at: text(&policy.next_run_at, 40),
            last_check: policy.last_run.as_ref().map(|run| LastCheckShown {
                checked_on: text(&run.day, 20),
                finished_at: text(&run.at, 40),
                mode: text(&run.mode, 20),
                interns_checked: run.checked,
                lapsed: run.due,
                warned: run.warned,
                paused: run.paused,
                pause_recommended: run.recommended,
                failed: run.failed,
            }),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// One intern
// ---------------------------------------------------------------------------------------------

async fn one_intern(ctx: &Ctx, id: &str, named: &[StandingSection]) -> ToolResult {
    // In the order an answer is put together, each part once.
    let asked: Vec<StandingSection> = if named.is_empty() {
        StandingSection::DEFAULT.to_vec()
    } else {
        StandingSection::ALL
            .into_iter()
            .filter(|section| named.contains(section))
            .collect()
    };

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    if let Some(reason) = INTERN.refusal(&who) {
        return Ok(Answer::new(Scope::without_batch(&who))
            .unavailable(INTERN.name, reason)
            .finish(ctx));
    }
    let refused: Vec<(StandingSection, String)> = asked
        .iter()
        .filter_map(|section| Some((*section, section.spec().refusal(&who)?)))
        .collect();
    let with_notes = asked.contains(&StandingSection::Notes)
        && !refused
            .iter()
            .any(|(section, _)| *section == StandingSection::Notes);

    // One batch. What staff wrote comes from a read of its own, so that the staff API's budget
    // for such reads (20 in 10 minutes for a key) can only ever cost the notes.
    let by_id = || Call::new("warnings.history").param("applicationId", id);
    let mut calls = vec![by_id()];
    if with_notes {
        calls.push(by_id().include(Include::Notes));
    }
    let mut sent = calls.clone().into_iter();
    let mut replies = ctx.batch(calls).await?;
    let plain: HistoryReply = taken(ctx, &mut replies, &mut sent)
        .await
        .map_err(|failure| {
            let not_found = failure.status() == Some(404);
            let error = ToolError::from(failure);
            if not_found {
                error.and(
                    "Only people who joined as interns have a standing. Check the id, or find \
                     the intern with list_interns.",
                )
            } else {
                error
            }
        })?;
    let private: Read<HistoryReply> = if with_notes {
        Some(taken(ctx, &mut replies, &mut sent).await)
    } else {
        None
    };

    let scrub = Scrub::masking_phones();
    let mut answer = Answer::new(Scope::without_batch(&who))
        .section(
            INTERN.name,
            PersonShown {
                application_id: Some(scrub.id(id)),
                name: common::text_field(plain.name.clone(), 120, scrub),
                email: common::email_field(plain.email.clone(), scrub),
            },
        )
        .narrow_by(NARROW_SECTIONS)
        .with_budget(shape::TARGET_BYTES)
        .shortening_long_texts();

    for section in &asked {
        let name = section.spec().name;
        if let Some((_, reason)) = refused.iter().find(|(refused, _)| refused == section) {
            answer = answer.unavailable(name, reason.clone());
            continue;
        }
        answer = match section {
            StandingSection::Standing => match &plain.standing {
                Some(standing) => answer.section(name, shown_standing(standing, &plain, scrub)),
                None => answer.failed(name, &UNREADABLE),
            },
            StandingSection::History => match &plain.rows {
                Some(rows) => answer.section(name, shown_history(rows, scrub)),
                None => answer.failed(name, &UNREADABLE),
            },
            StandingSection::Notes => match &private {
                Some(Ok(private)) => match shown_notes(private, scrub) {
                    Some(notes) => answer.section(name, notes),
                    None => answer.failed(name, &UNREADABLE),
                },
                Some(Err(failure)) => answer.failed(name, failure),
                None => answer.failed(name, &UNREADABLE),
            },
        };
    }
    if who.test_mode {
        answer = answer.section("note", TEST_ACCOUNTS_ARE_SKIPPED);
    }
    Ok(answer.finish(ctx))
}

fn shown_standing(standing: &StandingRow, reply: &HistoryReply, scrub: Scrub) -> StandingShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let paused = standing
        .status
        .as_deref()
        .is_some_and(|status| status.trim().eq_ignore_ascii_case("Paused"));
    let warnings_on = reply
        .policy
        .as_ref()
        .and_then(|policy| policy.mode.as_deref())
        .is_some_and(|mode| mode.trim() == "on");
    StandingShown {
        status: text(&standing.status, 40),
        standing_level: standing.level,
        standing_level_out_of: Some(MOST_WARNINGS),
        // A paused internship is told by its status; the label is of the warnings alone.
        standing_label: standing.level.and_then(standing_label),
        last_warning_at: text(&standing.last_warning_at, 40),
        paused_at: text(&standing.paused_at, 40),
        resumed_at: text(&standing.resumed_at, 40),
        excused_until: text(&standing.excused_until, 40),
        pause_recommended_at: text(&standing.pause_recommended_at, 40),
        next_check: Some(Part::told(reply.evaluation.as_ref().map(|evaluation| {
            shown_next_check(evaluation, paused, warnings_on, scrub)
        }))),
        policy: reply.policy.as_ref().map(|policy| PolicyBriefShown {
            mode: text(&policy.mode, 20),
            inactive_days: policy.inactive_days,
            auto_pause: policy.auto_pause,
        }),
    }
}

/// What the next daily check would do with this intern, in the sentences of the Interns page.
fn shown_next_check(
    evaluation: &Nullable<Evaluation>,
    paused: bool,
    warnings_on: bool,
    scrub: Scrub,
) -> NextCheckShown {
    let Nullable::Value(evaluation) = evaluation else {
        return NextCheckShown {
            state: Some("not checked".to_owned()),
            summary: Some(
                if paused {
                    "Paused: the daily check skips this intern until they're resumed."
                } else {
                    "The daily check only looks at active internships."
                }
                .to_owned(),
            ),
            ..NextCheckShown::default()
        };
    };
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let state = evaluation.state.as_deref().map(str::trim);
    let due = state == Some("due");
    let step = next_step(evaluation.action.as_deref(), evaluation.next_level).filter(|_| due);
    let again = text(&evaluation.checkable_on, 20);
    let from = |start: &str| match &again {
        Some(day) => format!("{start} Lapses count again from {day}."),
        None => start.to_owned(),
    };
    let summary = match state {
        Some("due") => {
            let issue = step.as_deref().unwrap_or("a warning");
            Some(if warnings_on {
                format!("Lapsed now. The next check would issue: {issue}.")
            } else {
                format!("Lapsed now. If warnings were on, the next check would issue: {issue}.")
            })
        }
        Some("cooldown") => Some(from("In a recovery period.")),
        Some("excused") => Some(from("On leave.")),
        Some("not-started") => Some("Their internship hasn't started yet.".to_owned()),
        Some("clear") => Some("Nothing to warn about right now.".to_owned()),
        _ => None,
    };
    let reasons = evaluation.reasons.as_ref().filter(|_| due);
    NextCheckShown {
        state: text(&evaluation.state, 20),
        summary,
        next_step: step,
        reasons: reasons.map(|reasons| {
            reasons
                .iter()
                .take(REASONS_SHOWN)
                .map(|reason| ReasonShown {
                    rule: text(&reason.code, 40),
                    label: text(&reason.label, 80),
                    detail: text(&reason.detail, REASON_CHARS),
                })
                .collect()
        }),
        more_reasons: reasons.and_then(|reasons| more_than(reasons.len(), REASONS_SHOWN)),
        lapses_count_again_on: again,
        open_tasks: evaluation.open_tasks,
    }
}

fn shown_history(rows: &[EntryRow], scrub: Scrub) -> HistoryShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    HistoryShown {
        // The newest come first.
        entries: Some(
            rows.iter()
                .take(ENTRIES_SHOWN)
                .map(|row| EntryShown {
                    kind: text(&row.kind, 40),
                    label: text(&row.label, 80),
                    warning_level: row.level,
                    issued_at: text(&row.issued_at, 40),
                    issued_by: text(&row.issued_by, 120),
                    source: text(&row.source, 20),
                    status: text(&row.status, 20),
                    leave_until: text(&row.until, 20),
                    rules: row
                        .reasons
                        .as_ref()
                        .map(|reasons| {
                            reasons
                                .iter()
                                .take(REASONS_SHOWN)
                                .filter_map(|reason| text(&reason.label, 80))
                                .collect::<Vec<String>>()
                        })
                        .filter(|labels| !labels.is_empty()),
                    withdrawn_at: text(&row.withdrawn_at, 40),
                    withdrawn_by: text(&row.withdrawn_by, 120),
                    acknowledged_at: text(&row.acknowledged_at, 40),
                    intern_reply: text(&row.response, NOTE_CHARS),
                })
                .collect(),
        ),
        earlier_entries: more_than(rows.len(), ENTRIES_SHOWN),
        note: (rows.len() >= ENTRIES_SENT).then_some(
            "The portal sends an intern's 100 newest entries and does not say whether there \
             are older ones.",
        ),
    }
}

/// What staff wrote, from the read that was asked for it. `None` when that reply does not carry
/// it: with `include` the two reasons of the standing are always sent, as texts that may be
/// empty, so a reply without them proves nothing about what is on record.
fn shown_notes(private: &HistoryReply, scrub: Scrub) -> Option<NotesShown> {
    let standing = private.standing.as_ref()?;
    let (Some(paused_reason), Some(leave_reason)) =
        (&standing.paused_reason, &standing.excused_reason)
    else {
        return None;
    };
    let rows = private.rows.as_ref()?;
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let paused_reason = common::text_field(Some(paused_reason.clone()), NOTE_CHARS, scrub);
    let leave_reason = common::text_field(Some(leave_reason.clone()), SHORT_REASON_CHARS, scrub);
    let entries: Vec<EntryNotesShown> = rows
        .iter()
        .take(ENTRIES_SHOWN)
        .filter_map(|row| {
            let note = text(&row.note, NOTE_CHARS);
            // A pause or a warning by hand has its note as the detail of its one reason too.
            let said_already = |detail: &str| {
                row.note
                    .as_deref()
                    .is_some_and(|note| note.trim() == detail.trim())
            };
            let reason_details: Vec<ReasonShown> =
                row.reasons
                    .iter()
                    .flatten()
                    .take(REASONS_SHOWN)
                    .filter(|reason| {
                        reason.detail.as_deref().is_some_and(|detail| {
                            !detail.trim().is_empty() && !said_already(detail)
                        })
                    })
                    .map(|reason| ReasonShown {
                        rule: text(&reason.code, 40),
                        label: text(&reason.label, 80),
                        detail: text(&reason.detail, REASON_CHARS),
                    })
                    .collect();
            let withdraw_reason = text(&row.withdraw_reason, SHORT_REASON_CHARS);
            if note.is_none() && reason_details.is_empty() && withdraw_reason.is_none() {
                return None;
            }
            Some(EntryNotesShown {
                kind: text(&row.kind, 40),
                label: text(&row.label, 80),
                issued_at: text(&row.issued_at, 40),
                note,
                reason_details: Some(reason_details).filter(|details| !details.is_empty()),
                withdraw_reason,
            })
        })
        .collect();
    // Notes only on entries older than the ones shown are still on record.
    let older_notes = rows
        .iter()
        .skip(ENTRIES_SHOWN)
        .filter(|row| {
            let said = |value: &Option<String>| {
                value.as_deref().is_some_and(|text| !text.trim().is_empty())
            };
            said(&row.note)
                || said(&row.withdraw_reason)
                || row
                    .reasons
                    .iter()
                    .flatten()
                    .any(|reason| said(&reason.detail))
        })
        .count();
    let nothing =
        paused_reason.is_none() && leave_reason.is_none() && entries.is_empty() && older_notes == 0;
    Some(NotesShown {
        paused_reason,
        leave_reason,
        entries: Some(entries),
        earlier_entries_with_notes: Some(older_notes).filter(|older| *older > 0),
        nothing_on_record: nothing.then_some(true),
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

    const OVERVIEW_FIXTURE: &str =
        include_str!("../../tests/fixtures/standing__warnings_overview.json");
    const INTERNS_FIXTURE: &str = include_str!("../../tests/fixtures/standing__intern_list.json");
    const HISTORY_FIXTURE: &str =
        include_str!("../../tests/fixtures/standing__warnings_history.json");
    const NOTES_FIXTURE: &str =
        include_str!("../../tests/fixtures/standing__warnings_history_notes.json");

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<Overview>(OVERVIEW_FIXTURE);
        shape::assert_tolerant::<InternList>(INTERNS_FIXTURE);
        shape::assert_tolerant::<HistoryReply>(HISTORY_FIXTURE);
        shape::assert_tolerant::<HistoryReply>(NOTES_FIXTURE);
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
    fn a_row_of_each_list_keeps_what_that_list_shows_and_nothing_else() {
        let scrub = Scrub::masking_phones();
        let overview: Overview = serde_json::from_str(OVERVIEW_FIXTURE).unwrap();
        let lapsed = overview.due.unwrap().into_iter().next().unwrap();
        let shown = serde_json::to_value(InternShown::lapsed(lapsed, scrub)).unwrap();
        assert_eq!(
            keys(&shown),
            [
                "application_id",
                "email",
                "mentor",
                "name",
                "next_step",
                "pause_recommended_at",
                "role",
                "role_id",
                "schedule",
                "standing_level",
            ]
        );
        let paused = overview.paused.unwrap().into_iter().next().unwrap();
        let shown = serde_json::to_value(InternShown::paused(paused, scrub)).unwrap();
        assert_eq!(
            keys(&shown),
            [
                "application_id",
                "email",
                "mentor",
                "name",
                "paused_at",
                "role",
                "role_id",
                "schedule",
            ]
        );
        let interns: InternList = serde_json::from_str(INTERNS_FIXTURE).unwrap();
        let warned = interns.items.unwrap().into_iter().next().unwrap();
        let shown = serde_json::to_value(InternShown::warned(warned, scrub)).unwrap();
        assert_eq!(
            keys(&shown),
            [
                "application_id",
                "batch",
                "email",
                "last_warning_at",
                "mentor",
                "name",
                "pause_recommended_at",
                "role",
                "role_id",
                "schedule",
                "standing_level",
            ]
        );
    }

    #[test]
    fn what_the_staff_api_did_not_send_is_left_out_and_not_made_up() {
        let scrub = Scrub::masking_phones();
        let row: LapsedRow =
            serde_json::from_value(json!({ "applicationId": "OL-1", "name": "Asha Verma" }))
                .unwrap();
        assert_eq!(
            serde_json::to_value(InternShown::lapsed(row, scrub)).unwrap(),
            json!({ "application_id": "OL-1", "name": "Asha Verma" }),
            "no level is not level 0, and no action is no next step"
        );
        let counts: Counts = serde_json::from_value(json!({ "active": 3, "due": "two" })).unwrap();
        assert_eq!(
            serde_json::to_value(CountsShown::of(&counts)).unwrap(),
            json!({ "active": 3 })
        );
        let policy: Policy = serde_json::from_value(json!({ "mode": "off" })).unwrap();
        let shown = serde_json::to_value(PolicyShown::of(&policy, scrub)).unwrap();
        assert_eq!(keys(&shown), ["mode", "mode_means"]);
        // A mode this server does not know is passed on without a sentence about it.
        let policy: Policy = serde_json::from_value(json!({ "mode": "strict" })).unwrap();
        assert_eq!(
            serde_json::to_value(PolicyShown::of(&policy, scrub)).unwrap(),
            json!({ "mode": "strict" })
        );
    }

    #[test]
    fn the_next_step_is_worded_as_the_interns_page_words_it() {
        for (action, next_level, expected) in [
            (Some("warning"), Some(1), Some("First warning")),
            (Some("warning"), Some(2), Some("Second warning")),
            (Some("warning"), Some(3), Some("Final warning")),
            (Some("warning"), Some(4), Some("Warning")),
            (Some("warning"), Some(0), Some("Warning")),
            (Some("warning"), None, Some("Warning")),
            (Some("pause"), Some(4), Some("Pause")),
            (Some("recommend"), Some(4), Some("Pause recommended")),
            (Some("dismiss"), Some(1), None),
            (None, Some(2), None),
        ] {
            assert_eq!(
                next_step(action, next_level).as_deref(),
                expected,
                "{action:?} {next_level:?}"
            );
        }
        assert_eq!(standing_label(0), Some("Good standing"));
        assert_eq!(standing_label(4), None);
    }

    fn next_check(evaluation: Value, paused: bool, warnings_on: bool) -> Value {
        let evaluation: Nullable<Evaluation> = match evaluation {
            Value::Null => Nullable::Null,
            other => Nullable::Value(serde_json::from_value(other).unwrap()),
        };
        serde_json::to_value(shown_next_check(
            &evaluation,
            paused,
            warnings_on,
            Scrub::masking_phones(),
        ))
        .unwrap()
    }

    #[test]
    fn every_state_of_the_next_check_has_the_sentence_of_the_interns_page() {
        assert_eq!(
            next_check(Value::Null, true, true),
            json!({
                "state": "not checked",
                "summary": "Paused: the daily check skips this intern until they're resumed."
            })
        );
        assert_eq!(
            next_check(Value::Null, false, true),
            json!({
                "state": "not checked",
                "summary": "The daily check only looks at active internships."
            })
        );
        let due = json!({
            "state": "due",
            "action": "warning",
            "nextLevel": 2,
            "openTasks": 3,
            "reasons": [{ "code": "overdue", "label": "Task overdue", "detail": "One is late." }]
        });
        assert_eq!(
            next_check(due.clone(), false, true),
            json!({
                "state": "due",
                "summary": "Lapsed now. The next check would issue: Second warning.",
                "next_step": "Second warning",
                "reasons": [
                    { "rule": "overdue", "label": "Task overdue", "detail": "One is late." }
                ],
                "open_tasks": 3
            })
        );
        assert_eq!(
            next_check(due, false, false)["summary"],
            "Lapsed now. If warnings were on, the next check would issue: Second warning."
        );
        // Only an intern who has lapsed has a next step and reasons, whatever else is sent.
        assert_eq!(
            next_check(
                json!({
                    "state": "cooldown",
                    "action": "warning",
                    "nextLevel": 2,
                    "reasons": [],
                    "checkableOn": "2026-12-29",
                    "openTasks": 0
                }),
                false,
                true
            ),
            json!({
                "state": "cooldown",
                "summary": "In a recovery period. Lapses count again from \
                            2026-12-29.",
                "lapses_count_again_on": "2026-12-29",
                "open_tasks": 0
            })
        );
        assert_eq!(
            next_check(
                json!({ "state": "excused", "checkableOn": "2027-01-03" }),
                false,
                true
            )["summary"],
            "On leave. Lapses count again from 2027-01-03."
        );
        assert_eq!(
            next_check(json!({ "state": "not-started" }), false, true)["summary"],
            "Their internship hasn't started yet."
        );
        assert_eq!(
            next_check(json!({ "state": "clear" }), false, true)["summary"],
            "Nothing to warn about right now."
        );
        // A state this server does not know is passed on without a sentence.
        assert_eq!(
            next_check(json!({ "state": "watching" }), false, true),
            json!({ "state": "watching" })
        );
    }

    #[test]
    fn notes_are_only_taken_from_a_reply_that_carries_them() {
        let scrub = Scrub::masking_phones();
        // A reply without the reasons of the standing was not read with `include`: that is
        // not "no reason on record".
        let mut without: Value = serde_json::from_str(NOTES_FIXTURE).unwrap();
        without["standing"]
            .as_object_mut()
            .unwrap()
            .remove("pausedReason");
        let without: HistoryReply = serde_json::from_value(without).unwrap();
        assert!(shown_notes(&without, scrub).is_none());
        let mut without: Value = serde_json::from_str(NOTES_FIXTURE).unwrap();
        without.as_object_mut().unwrap().remove("rows");
        let without: HistoryReply = serde_json::from_value(without).unwrap();
        assert!(shown_notes(&without, scrub).is_none());
        let whole: HistoryReply = serde_json::from_str(NOTES_FIXTURE).unwrap();
        assert!(shown_notes(&whole, scrub).is_some());

        // Nothing written anywhere is said in so many words.
        let nothing: HistoryReply = serde_json::from_value(json!({
            "standing": { "pausedReason": "", "excusedReason": "" },
            "rows": [{ "kind": "warning", "label": "First warning", "note": "", "reasons": [
                { "code": "overdue", "label": "Task overdue", "detail": "" }
            ] }]
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_notes(&nothing, scrub).unwrap()).unwrap(),
            json!({ "entries": [], "nothing_on_record": true })
        );
        // Notes only on entries older than the 20 newest are on record all the same.
        let mut rows = vec![json!({ "kind": "warning", "label": "First warning" }); ENTRIES_SHOWN];
        rows.push(json!({ "kind": "pause", "label": "Paused", "note": "Asked for a break." }));
        let older: HistoryReply = serde_json::from_value(json!({
            "standing": { "pausedReason": "", "excusedReason": "" },
            "rows": rows
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_notes(&older, scrub).unwrap()).unwrap(),
            json!({ "entries": [], "earlier_entries_with_notes": 1 })
        );
        // A note that is also the detail of its entry's reason is shown once.
        let by_hand: HistoryReply = serde_json::from_value(json!({
            "standing": { "pausedReason": "Stopped answering.", "excusedReason": "" },
            "rows": [{
                "kind": "pause",
                "label": "Internship paused",
                "issuedAt": "2026-12-15T04:30:00.000Z",
                "note": "Stopped answering.",
                "reasons": [{
                    "code": "manual",
                    "label": "Paused by the internship team",
                    "detail": "Stopped answering."
                }]
            }]
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_notes(&by_hand, scrub).unwrap()).unwrap(),
            json!({
                "paused_reason": "Stopped answering.",
                "entries": [{
                    "kind": "pause",
                    "label": "Internship paused",
                    "issued_at": "2026-12-15T04:30:00.000Z",
                    "note": "Stopped answering."
                }]
            })
        );
    }

    #[test]
    fn a_long_history_shows_its_newest_entries_and_says_what_it_left_out() {
        let rows: Vec<EntryRow> = (0..ENTRIES_SENT)
            .map(|number| {
                serde_json::from_value(json!({
                    "kind": "warning",
                    "label": format!("Entry {number}"),
                    "level": 1
                }))
                .unwrap()
            })
            .collect();
        let shown = serde_json::to_value(shown_history(&rows, Scrub::masking_phones())).unwrap();
        assert_eq!(shown["entries"].as_array().unwrap().len(), ENTRIES_SHOWN);
        assert_eq!(shown["entries"][0]["label"], "Entry 0");
        assert_eq!(shown["earlier_entries"], ENTRIES_SENT - ENTRIES_SHOWN);
        assert!(
            shown["note"]
                .as_str()
                .unwrap()
                .contains("does not say whether")
        );
        // A short one says neither.
        let shown =
            serde_json::to_value(shown_history(&rows[..2], Scrub::masking_phones())).unwrap();
        assert_eq!(keys(&shown), ["entries"]);
        // And an intern without any entry has an empty list, which is an answer.
        assert_eq!(
            serde_json::to_value(shown_history(&[], Scrub::masking_phones())).unwrap(),
            json!({ "entries": [] })
        );
    }

    #[test]
    fn the_lapsed_list_says_when_the_portal_listed_only_a_part() {
        let scrub = Scrub::masking_phones();
        let rows = |count: usize| -> Vec<LapsedRow> {
            (0..count)
                .map(|number| {
                    serde_json::from_value(json!({ "applicationId": format!("OL-{number}") }))
                        .unwrap()
                })
                .collect()
        };
        let counts =
            |due: u64| -> Counts { serde_json::from_value(json!({ "due": due })).unwrap() };

        let all = lapsed(rows(3), Some(&counts(3)), scrub);
        assert_eq!((all.complete, all.interns_in_scope), (Some(true), None));
        assert!(all.note.is_none());

        let part = lapsed(rows(OVERVIEW_ROWS), Some(&counts(260)), scrub);
        assert_eq!(
            (part.complete, part.interns_in_scope),
            (Some(false), Some(260))
        );
        assert_eq!(
            part.note.as_deref(),
            Some(
                "The portal lists only the first 200 of the 260 interns who have lapsed. Narrow \
                 the scope with batch or schedule to see the others."
            )
        );

        // Without the count: fewer rows than the portal lists at most are all of them, and a
        // full list proves nothing either way.
        assert_eq!(lapsed(rows(3), None, scrub).complete, Some(true));
        assert_eq!(lapsed(rows(OVERVIEW_ROWS), None, scrub).complete, None);
    }

    #[test]
    fn every_list_and_section_is_spelled_as_the_schema_says() {
        for (sent, list) in [
            ("about_to_be_warned", StandingList::AboutToBeWarned),
            ("with_warnings", StandingList::WithWarnings),
            ("paused", StandingList::Paused),
        ] {
            let read: StandingList = serde_json::from_value(json!(sent)).unwrap();
            assert!(read == list);
            assert_eq!(list.spec().name, sent, "the list's key in the answer");
        }
        for (sent, section) in [
            ("standing", StandingSection::Standing),
            ("history", StandingSection::History),
            ("notes", StandingSection::Notes),
        ] {
            let read: StandingSection = serde_json::from_value(json!(sent)).unwrap();
            assert!(read == section);
            assert_eq!(section.spec().name, sent);
        }
        for wrong in ["Paused", "due", "worklogs", ""] {
            assert!(serde_json::from_value::<StandingList>(json!(wrong)).is_err());
            assert!(serde_json::from_value::<StandingSection>(json!(wrong)).is_err());
        }
    }
}
