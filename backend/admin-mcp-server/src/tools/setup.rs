//! The Internship roles page and what else sets the programme up: `get_roles_and_setup`.
//!
//! Nine sections, each from a read of its own and each decided from `whoami` before anything is
//! read: the roles with their application windows, the batches, the programme-wide settings,
//! one role's page text, the handbooks, one handbook's text, the learning links, the message
//! templates and one template's text.
//!
//! - The roles and the batches change rarely and nearly every call wants them, so they come
//!   through this server's cache (`Slot::Roles`, `Slot::Batches`). Everything else goes out as
//!   one batch, and the three run side by side.
//! - A section fails on its own: the answer holds the ones that worked and says of the others
//!   why they are not there. Only when nothing at all could be read does the call fail.
//! - Long text is never default output. A role's description, a handbook and a template are
//!   shown as an excerpt, each only in a section the caller names together with the id of the
//!   one role, handbook or template that is meant.
//! - `program.get` is asked for one role's text only. The images of a role (`media`, with
//!   signed paths, and the ids of its cover and gallery pictures) are not read at all.

use std::sync::Arc;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, de::DeserializeOwned};

use super::{
    common::{
        self, Answer, Batches, Needs, Part, Scope, Section, ToolError, ToolResult, ToolSpec, taken,
        unreadable,
    },
    standing_support::more_than,
};
use crate::{
    cache::Slot,
    ctx::Ctx,
    scrub::Scrub,
    server::AdminMcp,
    shape::{self, Lenient, Nullable, keep, shown},
    staff_api::{BatchReplies, Call, StaffApiError},
};

// The parts of the answer, each under the name it has in `sections` and in the answer.
const ROLES: Section = Section {
    name: "roles",
    needs: Needs::All(&["programs.view"]),
    reads: &["program.list"],
};
const BATCHES: Section = Section {
    name: "batches",
    needs: Needs::AnyStaff,
    reads: &["program.batches"],
};
const SETTINGS: Section = Section {
    name: "settings",
    needs: Needs::AnyStaff,
    reads: &["intern.public"],
};
const ROLE_CONTENT: Section = Section {
    name: "role_content",
    needs: Needs::All(&["programs.view"]),
    reads: &["program.get"],
};
/// Handbooks are an admin's: both reads refuse everyone else.
const HANDBOOKS: Section = Section {
    name: "handbooks",
    needs: Needs::Admin,
    reads: &["handbook.list"],
};
const HANDBOOK_TEXT: Section = Section {
    name: "handbook_text",
    needs: Needs::Admin,
    reads: &["handbook.get"],
};
const RESOURCES: Section = Section {
    name: "resources",
    needs: Needs::AnyStaff,
    reads: &["resource.list"],
};
/// Message templates are for staff who may message applicants or interns. The staff API's
/// policy lists no permission for the read; the templates service asks for one of these two.
const TEMPLATES: Section = Section {
    name: "templates",
    needs: Needs::Any(&["messages.applicants", "messages.interns"]),
    reads: &["template.list"],
};
const TEMPLATE_TEXT: Section = Section {
    name: "template_text",
    needs: Needs::Any(&["messages.applicants", "messages.interns"]),
    reads: &["template.list"],
};

pub(crate) const GET_ROLES_AND_SETUP: ToolSpec = ToolSpec {
    name: "get_roles_and_setup",
    sections: &[
        ROLES,
        BATCHES,
        SETTINGS,
        ROLE_CONTENT,
        HANDBOOKS,
        HANDBOOK_TEXT,
        RESOURCES,
        TEMPLATES,
        TEMPLATE_TEXT,
    ],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&GET_ROLES_AND_SETUP];

/// How much of a long text (a role's description, a handbook, a template) one answer shows.
const EXCERPT_CHARS: usize = 4_000;
/// How many batches are shown, as in the list of other batches of every scope.
const BATCHES_SHOWN: usize = 50;
/// The portal keeps at most 200 learning links; an answer shows the first 100.
const RESOURCES_SHOWN: usize = 100;
/// A role's lists (benefits, work areas, skills) hold at most 20 items of 160 characters.
const LIST_ITEMS: usize = 20;
const LIST_ITEM_CHARS: usize = 160;
const FAQ_SHOWN: usize = 30;
const FAQ_ANSWER_CHARS: usize = 300;
const PREREQUISITES_SHOWN: usize = 12;
const SCREENING_CHARS: usize = 600;
const REVISIONS_SHOWN: usize = 5;
const VERSIONS_SHOWN: usize = 5;
const NOTE_CHARS: usize = 200;
const LINK_CHARS: usize = 300;

const NARROW_SECTIONS: &str = "Ask for fewer sections at a time: list only the ones you need in \
    sections.";
/// What the two numbers on a handbook count.
const HANDBOOK_COUNTS: &str = "audience_count and acknowledged_count are of everyone the \
    handbook is for now, in every batch (interns who completed are not counted).";

// ---------------------------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------------------------

keep! {
    /// `program.list`: every role, drafts and archived ones included.
    struct RoleList {
        items: Vec<RoleRow>,
    }
}

keep! {
    /// One role's summary, in the list and at the top of `program.get`. Its card (accent,
    /// artwork, the id of its cover picture), who last saved it and its saved window settings
    /// are left out by not being here: `window` is where the window stands now.
    struct RoleRow {
        id: String,
        name: String,
        status: String,
        enabled: bool,
        fee: u64,
        stipend: u64,
        pay_type: String,
        published_at: String,
        has_unpublished_changes: bool,
        /// Not sent to a Test-mode key: the two counts are of real people.
        applications: u64,
        interns: u64,
        terms: Terms,
        window: Window,
    }
}

keep! {
    struct Terms {
        duration: String,
        schedules: Vec<String>,
    }
}

keep! {
    struct Window {
        mode: String,
        phase: String,
        opens_at: String,
        closes_at: String,
        extension: Extension,
        next_change_at: String,
    }
}

keep! {
    /// A deadline that was moved, on a role's window or on the programme's.
    struct Extension {
        amount: u64,
        unit: String,
        previous_deadline: String,
        reopened: bool,
        extended_on: String,
    }
}

keep! {
    /// `intern.public`, as far as this tool reads it. The published roles in it are the same as
    /// in `program.list`, and the careers page's own lists are not setup.
    struct PublicData {
        settings: PublicSettings,
    }
}

keep! {
    struct PublicSettings {
        program_enabled: bool,
        compensation_mode: String,
        program_name: String,
        /// `null` when the programme has no deadline of its own.
        application_deadline: Nullable<String>,
        duration: String,
        deadline_extension: Extension,
        results_shared_at: String,
    }
}

keep! {
    /// `program.get`: the role's text, in its draft and its published copy. `media` (signed
    /// paths to pictures) is left out by not being here.
    struct RoleDetail {
        draft: Content,
        /// `null` for a role that was never published.
        published: Nullable<Content>,
        revisions: Vec<Revision>,
    }
}

keep! {
    /// One copy of a role's page. Its colour, artwork, cover picture, gallery and the picture
    /// for search results are left out by not being here.
    struct Content {
        name: String,
        subtitle: String,
        summary: String,
        description: String,
        labels: Labels,
        benefits: Vec<String>,
        paid_benefits: Vec<String>,
        work_areas: Vec<String>,
        skills: Vec<String>,
        prerequisites: Vec<Prerequisite>,
        faq: Vec<Question>,
        seo: Search,
        form: Form,
        screening: Screening,
    }
}

keep! {
    struct Labels {
        work_mode: String,
        schedule: String,
        certificate: String,
    }
}

keep! {
    struct Prerequisite {
        title: String,
        text: String,
    }
}

keep! {
    struct Question {
        question: String,
        answer: String,
    }
}

keep! {
    struct Search {
        title: String,
        description: String,
        keywords: Vec<String>,
        applicant_countries: Vec<String>,
    }
}

keep! {
    struct Form {
        linkedin: String,
        github: String,
        video_url: String,
        github_label: String,
    }
}

keep! {
    struct Screening {
        focus: String,
    }
}

keep! {
    struct Revision {
        revision: u64,
        note: String,
        published_at: String,
        published_by: String,
    }
}

keep! {
    /// `handbook.list`. The template for a project handover that the read can add is never
    /// asked for.
    struct HandbookList {
        items: Vec<HandbookRow>,
        published: u64,
    }
}

keep! {
    /// One handbook's summary. `body` is only there in `handbook.get`: the editor's draft.
    struct HandbookRow {
        id: String,
        title: String,
        summary: String,
        audience: Audience,
        require_ack: bool,
        lock_work: bool,
        status: String,
        version: u64,
        required_version: u64,
        published_at: String,
        updated_at: String,
        updated_by: String,
        has_draft_changes: bool,
        split_from: String,
        audience_count: u64,
        acknowledged_count: u64,
        body: String,
    }
}

keep! {
    /// Who a handbook is for. An empty list means everyone on that side.
    struct Audience {
        batches: Vec<String>,
        schedules: Vec<String>,
        program_ids: Vec<String>,
    }
}

keep! {
    /// `handbook.get`: one handbook, its published versions and, when a version was asked for,
    /// that version's text.
    struct HandbookDetail {
        handbook: HandbookRow,
        versions: Vec<Version>,
        shown_version: ShownVersion,
    }
}

keep! {
    struct Version {
        version: u64,
        change_note: String,
        important: bool,
        published_at: String,
        published_by: String,
        /// Not sent to a Test-mode key: it counts everyone.
        acknowledgements: u64,
    }
}

keep! {
    struct ShownVersion {
        body: String,
    }
}

keep! {
    /// One learning link of `resource.list`.
    struct ResourceRow {
        id: String,
        title: String,
        url: String,
        #[serde(rename = "type")]
        kind: String,
        minutes: u64,
        program_ids: Vec<String>,
    }
}

keep! {
    /// One message template of `template.list`.
    struct TemplateRow {
        id: String,
        name: String,
        subject: String,
        body: String,
        updated_on: String,
    }
}

// ---------------------------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------------------------

shown! {
    struct RolesShown {
        roles: Vec<RoleShown>,
    }
}

shown! {
    /// One role. Money is in rupees; a fee or a stipend that is not set is left out.
    struct RoleShown {
        role_id: String,
        /// The role's name.
        role: String,
        status: String,
        applications_on: bool,
        fee_inr: u64,
        stipend_inr_per_month: u64,
        pay_type: String,
        duration: String,
        schedules: Vec<String>,
        any_schedule: bool,
        applicants: u64,
        active_interns: u64,
        has_unpublished_changes: bool,
        published_at: String,
        window: WindowShown,
    }
}

shown! {
    struct WindowShown {
        phase: String,
        mode: String,
        opens_at: String,
        closes_at: String,
        next_change_at: String,
        extension: ExtensionShown,
    }
}

shown! {
    struct ExtensionShown {
        amount: u64,
        unit: String,
        previous_deadline_at: String,
        reopened: bool,
        extended_at: String,
    }
}

shown! {
    struct BatchesShown {
        current: String,
        joining: String,
        batches: Vec<BatchShown>,
        more_batches: usize,
        note: &'static str,
    }
}

shown! {
    struct BatchShown {
        name: String,
        applicants: u64,
        interns: u64,
        current: bool,
        joining: bool,
    }
}

shown! {
    struct SettingsShown {
        programme_name: String,
        applications_on: bool,
        application_deadline_at: String,
        no_application_deadline: bool,
        deadline_extension: ExtensionShown,
        compensation: String,
        default_duration: String,
        results_shared_at: String,
    }
}

shown! {
    /// A long text as an answer shows it: its start, and how long all of it is.
    struct ExcerptShown {
        text: String,
        chars_in_all: usize,
        cut: bool,
    }
}

shown! {
    struct RoleContentShown {
        role_id: String,
        role: String,
        status: String,
        has_unpublished_changes: bool,
        published_at: String,
        content_is: &'static str,
        subtitle: String,
        summary: String,
        description: ExcerptShown,
        labels: LabelsShown,
        benefits: Vec<String>,
        paid_benefits: Vec<String>,
        work_areas: Vec<String>,
        skills: Vec<String>,
        prerequisites: Vec<PrerequisiteShown>,
        faq: Vec<QuestionShown>,
        more_faq: usize,
        application_form: FormShown,
        search_title: String,
        search_description: String,
        keywords: Vec<String>,
        applicant_countries: Vec<String>,
        screening_focus: String,
        revisions: Vec<RevisionShown>,
        earlier_revisions: usize,
    }
}

shown! {
    struct LabelsShown {
        work_mode: String,
        schedule: String,
        certificate: String,
    }
}

shown! {
    struct PrerequisiteShown {
        title: String,
        text: String,
    }
}

shown! {
    struct QuestionShown {
        question: String,
        answer: String,
    }
}

shown! {
    /// Whether each profile link of the application form is required, optional or hidden.
    struct FormShown {
        linkedin: String,
        github: String,
        video: String,
        link_field_name: String,
    }
}

shown! {
    struct RevisionShown {
        revision: u64,
        note: String,
        published_at: String,
        published_by: String,
    }
}

shown! {
    struct HandbooksShown {
        handbooks: Vec<HandbookShown>,
        published_count: u64,
        counts_cover: &'static str,
    }
}

shown! {
    struct HandbookShown {
        handbook_id: String,
        title: String,
        summary: String,
        status: String,
        version: u64,
        required_version: u64,
        published_at: String,
        updated_at: String,
        updated_by: String,
        has_draft_changes: bool,
        must_acknowledge: bool,
        locks_work: bool,
        for_everyone: bool,
        only_batches: Vec<String>,
        only_schedules: Vec<String>,
        only_role_ids: Vec<String>,
        audience_count: u64,
        acknowledged_count: u64,
        copied_from_handbook_id: String,
    }
}

shown! {
    struct HandbookTextShown {
        handbook_id: String,
        title: String,
        status: String,
        version: u64,
        has_draft_changes: bool,
        text_is: &'static str,
        text_version: u64,
        text: Part<ExcerptShown>,
        versions: Vec<VersionShown>,
        earlier_versions: usize,
    }
}

shown! {
    struct VersionShown {
        version: u64,
        change_note: String,
        important: bool,
        published_at: String,
        published_by: String,
        acknowledgements: u64,
    }
}

shown! {
    struct ResourcesShown {
        resources: Vec<ResourceShown>,
        more_resources: usize,
        for_role_id: String,
    }
}

shown! {
    struct ResourceShown {
        resource_id: String,
        title: String,
        link: String,
        kind: String,
        minutes: u64,
        for_every_role: bool,
        only_role_ids: Vec<String>,
    }
}

shown! {
    struct TemplatesShown {
        templates: Vec<TemplateShown>,
    }
}

shown! {
    /// One template in the list: its text is not shown, only how long it is.
    struct TemplateShown {
        template_id: String,
        name: String,
        subject: String,
        updated_at: String,
        text_chars: usize,
    }
}

shown! {
    struct TemplateTextShown {
        template_id: String,
        name: String,
        subject: String,
        updated_at: String,
        text: ExcerptShown,
    }
}

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

// The parts of the answer. (Not a doc comment: it would be served to the client as the
// description of every item of `sections`, beside the argument's own.)
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum SetupSection {
    Roles,
    Batches,
    Settings,
    RoleContent,
    Handbooks,
    HandbookText,
    Resources,
    Templates,
    TemplateText,
}

impl SetupSection {
    /// Every part, in the order an answer is put together.
    const ALL: [Self; 9] = [
        Self::Roles,
        Self::Batches,
        Self::Settings,
        Self::RoleContent,
        Self::Handbooks,
        Self::HandbookText,
        Self::Resources,
        Self::Templates,
        Self::TemplateText,
    ];

    /// What an answer holds when `sections` is left out: the three small ones that say which
    /// roles are open and where applications go.
    const DEFAULT: [Self; 3] = [Self::Roles, Self::Batches, Self::Settings];

    const fn spec(self) -> &'static Section {
        match self {
            Self::Roles => &ROLES,
            Self::Batches => &BATCHES,
            Self::Settings => &SETTINGS,
            Self::RoleContent => &ROLE_CONTENT,
            Self::Handbooks => &HANDBOOKS,
            Self::HandbookText => &HANDBOOK_TEXT,
            Self::Resources => &RESOURCES,
            Self::Templates => &TEMPLATES,
            Self::TemplateText => &TEMPLATE_TEXT,
        }
    }
}

/// The arguments of `get_roles_and_setup`. Every one is optional.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SetupArgs {
    /// The parts to return. Left out or empty: roles, batches and settings. roles: every role
    /// (drafts and archived ones too) with role_id, status, applications_on (its own switch),
    /// fee_inr and stipend_inr_per_month in rupees (left out when not set), pay_type, duration,
    /// schedules (or any_schedule when it takes both), applicants and active_interns (not with
    /// a Test-mode key), and window: phase
    /// (off, upcoming, open or closed: whether it takes applications now), mode (inherit =
    /// follows the programme's deadline in settings, custom = its own times), opens_at,
    /// closes_at and any extension. batches: every batch with how many applicants and interns
    /// it holds now, current (new applications go there) and joining (people go there when
    /// they join). settings: the programme's own switch for applications, its deadline and
    /// extension, compensation (free, paid or both) and default duration. Only when listed
    /// here: role_content (one role's page: summary, an excerpt of the description, benefits,
    /// work areas, skills, prerequisites, FAQ, form fields, search texts, screening notes;
    /// needs role_id; the published copy, or the draft of a role that was never published),
    /// handbooks (admins: every handbook with status, version, who it is for and how many
    /// acknowledged it), handbook_text (admins: an excerpt of one handbook's published text,
    /// needs handbook_id), resources (learning links; role_id narrows them to one role),
    /// templates (message templates by name and subject; needs a messages permission) and
    /// template_text (an excerpt of one template, needs template_id). An excerpt is the first
    /// 4,000 characters; chars_in_all says how long the whole text is.
    #[serde(default)]
    #[schemars(with = "Vec<SetupSection>")]
    pub sections: Option<Vec<SetupSection>>,
    /// One role, by the role_id the roles section lists, for example software-engineer (not
    /// its name). Needed by role_content; with resources it keeps the links for that role.
    #[serde(default)]
    #[schemars(with = "String")]
    pub role_id: Option<String>,
    /// One handbook, by the handbook_id the handbooks section lists (it starts with "HBK-").
    /// Needed by handbook_text, and only used by it.
    #[serde(default)]
    #[schemars(with = "String")]
    pub handbook_id: Option<String>,
    /// One message template, by the template_id the templates section lists (it starts with
    /// "TPL-"). Needed by template_text, and only used by it.
    #[serde(default)]
    #[schemars(with = "String")]
    pub template_id: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

#[tool_router(router = tool_router_setup, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "get_roles_and_setup",
        title = "Roles, application windows and setup",
        description = "Internship roles page, plus batches, handbooks, learning links and \
            message templates. Returns the sections asked for; the sections argument says what \
            each holds. Without sections: roles (every role with status, fee, stipend, \
            duration, applicant and intern counts, and its application window: whether it takes \
            applications now, when it opens and its deadline), batches (each with its counts, \
            and which one new applications go to) and settings (the programme's own switch for \
            applications, deadline and compensation). Only when listed: role_content (one \
            role's page text, needs role_id), handbooks, handbook_text (an excerpt of one \
            handbook, needs handbook_id), resources, templates and template_text (an excerpt of \
            one template, needs template_id). Use it for which roles are open and until when, \
            what a role pays and costs, and which batch is current. A section this role may not \
            see says so. It never returns pictures. Roles need the programs.view permission, \
            handbooks the admin role, templates a messages permission.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_roles_and_setup(
        &self,
        ctx: Ctx,
        Parameters(args): Parameters<SetupArgs>,
    ) -> CallToolResult {
        common::finished(setup(&ctx, args).await)
    }
}

/// An id argument with a prefix of its own (a handbook's, a template's): shaped like an id and
/// starting as ids of its kind do. `listed_by` is the section that shows such ids.
fn prefixed_id(
    name: &str,
    value: Option<String>,
    prefix: &str,
    listed_by: &str,
) -> Result<Option<String>, ToolError> {
    let Some(id) = common::plain_id_arg(name, value)? else {
        return Ok(None);
    };
    if id.starts_with(prefix) && id.len() > prefix.len() {
        Ok(Some(id))
    } else {
        Err(ToolError::invalid(format!(
            "{name} must be an id that starts with \"{prefix}\", as sections [\"{listed_by}\"] \
             lists them."
        )))
    }
}

/// The internship roles, from the cache when it has them (30 seconds), otherwise from
/// `program.list`. Modelled on `common::batches`.
async fn roles(ctx: &Ctx) -> Result<Arc<RoleList>, StaffApiError> {
    let fetch = async {
        let reply = ctx.call::<RoleList>(Call::new("program.list")).await?;
        Ok(reply.data)
    };
    ctx.cached(Slot::Roles, fetch).await
}

/// The replies of the one batch of a call, taken in the order of its reads.
struct Batch {
    replies: Result<BatchReplies, StaffApiError>,
    sent: std::vec::IntoIter<Call>,
}

impl Batch {
    /// The next reply, or why there is none. When the request as a whole failed, every read
    /// of it failed that way.
    async fn next<T: DeserializeOwned>(&mut self, ctx: &Ctx) -> Result<T, ToolError> {
        match &mut self.replies {
            Ok(replies) => taken(ctx, replies, &mut self.sent)
                .await
                .map_err(ToolError::from),
            Err(failure) => Err(ToolError::from(failure.clone())),
        }
    }
}

/// The reply to a read of the batch that was sent only when `wanted`.
async fn read_if<T: DeserializeOwned>(
    wanted: bool,
    batch: &mut Option<Batch>,
    ctx: &Ctx,
) -> Option<Result<T, ToolError>> {
    if !wanted {
        return None;
    }
    Some(match batch {
        Some(batch) => batch.next(ctx).await,
        None => Err(unreadable()),
    })
}

/// A failure with a sentence on where to find the right id, when what failed was that nothing
/// has the id that was given.
fn not_found_hint(error: ToolError, hint: &str) -> ToolError {
    if error.text().starts_with("NOT_FOUND: ") {
        error.and(hint)
    } else {
        error
    }
}

/// What a section could not be made from, when its read was not even asked for: a fault of
/// this server, said as a reply it could not read.
fn not_read<T>() -> Result<T, ToolError> {
    Err(unreadable())
}

async fn setup(ctx: &Ctx, args: SetupArgs) -> ToolResult {
    use SetupSection::{
        Batches as BatchesPart, HandbookText, Handbooks, Resources, RoleContent, Roles, Settings,
        TemplateText, Templates,
    };

    // Every argument is checked before anything is sent.
    let role_id = common::plain_id_arg("role_id", args.role_id)?;
    let handbook_id = prefixed_id("handbook_id", args.handbook_id, "HBK-", "handbooks")?;
    let template_id = prefixed_id("template_id", args.template_id, "TPL-", "templates")?;
    // In the order an answer is put together, each part once.
    let named = args.sections.unwrap_or_default();
    let asked: Vec<SetupSection> = if named.is_empty() {
        SetupSection::DEFAULT.to_vec()
    } else {
        SetupSection::ALL
            .into_iter()
            .filter(|section| named.contains(section))
            .collect()
    };
    let asks = |section: SetupSection| asked.contains(&section);
    // A text section needs the one thing it is about, and an id that no section would use is
    // refused: the caller would take it for something that narrowed the answer.
    if asks(RoleContent) && role_id.is_none() {
        return Err(ToolError::invalid(
            "sections [\"role_content\"] needs role_id: the role_id of one role, as sections \
             [\"roles\"] lists them (for example software-engineer).",
        ));
    }
    if role_id.is_some() && !asks(RoleContent) && !asks(Resources) {
        return Err(ToolError::invalid(
            "role_id is used by role_content (one role's page text) and by resources (the \
             learning links of one role). Add one of them to sections, or leave role_id out.",
        ));
    }
    for (name, id, section, needs) in [
        ("handbook_id", &handbook_id, HandbookText, "handbooks"),
        ("template_id", &template_id, TemplateText, "templates"),
    ] {
        let part = section.spec().name;
        match (asks(section), id) {
            (true, None) => {
                return Err(ToolError::invalid(format!(
                    "sections [\"{part}\"] needs {name}: the id of one of them, as sections \
                     [\"{needs}\"] lists them."
                )));
            }
            (false, Some(_)) => {
                return Err(ToolError::invalid(format!(
                    "{name} is only used by {part}. Add \"{part}\" to sections, or leave {name} \
                     out."
                )));
            }
            _ => {}
        }
    }

    // What the role may see is decided before anything is read.
    let who = ctx.who().await?;
    let refused: Vec<(SetupSection, String)> = asked
        .iter()
        .filter_map(|section| Some((*section, section.spec().refusal(&who)?)))
        .collect();
    let reads = |section: SetupSection| {
        asks(section) && !refused.iter().any(|(refused, _)| *refused == section)
    };
    let with_templates = reads(Templates) || reads(TemplateText);

    // One batch for everything that is not cached, in a fixed order.
    let mut calls = Vec::new();
    if reads(Settings) {
        calls.push(Call::new("intern.public"));
    }
    if reads(RoleContent) {
        calls.push(Call::new("program.get").param_if("id", role_id.as_deref()));
    }
    if reads(Handbooks) {
        calls.push(Call::new("handbook.list"));
    }
    if reads(HandbookText) {
        calls.push(Call::new("handbook.get").param_if("id", handbook_id.as_deref()));
    }
    if reads(Resources) {
        calls.push(Call::new("resource.list"));
    }
    if with_templates {
        calls.push(Call::new("template.list"));
    }
    let sent = calls.clone().into_iter();

    // The roles, the batches and the batch run side by side: three requests at most, and none
    // at all for what the cache still holds.
    let (role_list, batch_list, replies) = tokio::join!(
        async {
            if reads(Roles) {
                Some(roles(ctx).await.map_err(ToolError::from))
            } else {
                None
            }
        },
        async {
            if reads(BatchesPart) {
                Some(common::batches(ctx).await)
            } else {
                None
            }
        },
        async {
            if calls.is_empty() {
                None
            } else {
                Some(ctx.batch(calls).await)
            }
        },
    );
    let mut batch = replies.map(|replies| Batch { replies, sent });
    let public = read_if::<PublicData>(reads(Settings), &mut batch, ctx).await;
    let role = read_if::<shape::Both<RoleRow, RoleDetail>>(reads(RoleContent), &mut batch, ctx)
        .await
        .map(|role| {
            role.map_err(|error| {
                not_found_hint(
                    error,
                    "Check role_id against what sections [\"roles\"] lists.",
                )
            })
        });
    let handbooks = read_if::<HandbookList>(reads(Handbooks), &mut batch, ctx).await;
    let handbook = read_if::<HandbookDetail>(reads(HandbookText), &mut batch, ctx)
        .await
        .map(|handbook| {
            handbook.map_err(|error| {
                not_found_hint(
                    error,
                    "Check handbook_id against what sections [\"handbooks\"] lists.",
                )
            })
        });
    let resources = read_if::<Lenient<Vec<ResourceRow>>>(reads(Resources), &mut batch, ctx).await;
    let templates = read_if::<Lenient<Vec<TemplateRow>>>(with_templates, &mut batch, ctx).await;

    // The text interns read is the published version's. When the draft has moved on since,
    // that text is one more read away.
    let scrub = Scrub::masking_phones();
    let mut handbook_text = match (handbook, handbook_id.as_deref()) {
        (Some(Ok(detail)), Some(id)) => Some(Ok(shown_handbook_text(ctx, id, detail, scrub).await)),
        (Some(Ok(_)), None) => Some(not_read()),
        (Some(Err(error)), _) => Some(Err(error)),
        (None, _) => None,
    };

    let mut answer = Answer::new(Scope::without_batch(&who))
        .narrow_by(NARROW_SECTIONS)
        .with_budget(shape::TARGET_BYTES)
        .shortening_long_texts();
    // Whether anything at all was answered, and the first read that failed.
    let mut answered = false;
    let mut first_failure: Option<ToolError> = None;
    for section in &asked {
        let name = section.spec().name;
        if let Some((_, reason)) = refused.iter().find(|(refused, _)| refused == section) {
            answer = answer.unavailable(name, reason.clone());
            answered = true;
            continue;
        }
        let shown: Result<serde_json::Value, ToolError> = match section {
            Roles => made(role_list.as_ref(), |list| shown_roles(list, scrub)),
            BatchesPart => made(batch_list.as_ref(), |known| {
                shown_batches(known, who.mentoring, scrub)
            }),
            Settings => made(public.as_ref(), |public| shown_settings(public, scrub)),
            RoleContent => made(role.as_ref(), |shape::Both(row, detail)| {
                shown_role_content(row, detail, scrub)
            }),
            Handbooks => made(handbooks.as_ref(), |list| shown_handbooks(list, scrub)),
            HandbookText => match handbook_text.take() {
                Some(Ok(shown)) => written(&shown),
                Some(Err(error)) => Err(error),
                None => not_read(),
            },
            Resources => made(resources.as_ref(), |list| {
                shown_resources(list, role_id.as_deref(), scrub)
            }),
            Templates => made(templates.as_ref(), |list| shown_templates(list, scrub)),
            TemplateText => made(templates.as_ref(), |list| {
                shown_template_text(list, template_id.as_deref(), scrub)
            }),
        };
        answer = match shown {
            Ok(value) => {
                answered = true;
                answer.section(name, value)
            }
            Err(error) => {
                let answer = answer.unavailable(name, error.text());
                first_failure.get_or_insert(error);
                answer
            }
        };
    }
    // Nothing could be read at all: that is a failed call, not an answer made of excuses.
    match first_failure {
        Some(failure) if !answered => Err(failure),
        _ => Ok(answer.finish(ctx)),
    }
}

/// One section from what its read gave: the shaped part, or why there is none.
fn made<T, S: serde::Serialize>(
    read: Option<&Result<T, ToolError>>,
    shape: impl FnOnce(&T) -> Result<S, ToolError>,
) -> Result<serde_json::Value, ToolError> {
    match read {
        Some(Ok(reply)) => written(&shape(reply)?),
        Some(Err(error)) => Err(error.clone()),
        None => not_read(),
    }
}

/// A shaped part as JSON. Writing one of this file's own structs cannot fail; if it ever did,
/// the part is said to be unreadable instead of being left out.
fn written<S: serde::Serialize>(part: &S) -> Result<serde_json::Value, ToolError> {
    serde_json::to_value(part).map_err(|_| unreadable())
}

// ---------------------------------------------------------------------------------------------
// Shaping, section by section
// ---------------------------------------------------------------------------------------------

fn shown_extension(extension: &Extension, scrub: Scrub) -> ExtensionShown {
    ExtensionShown {
        amount: extension.amount,
        unit: common::text_field(extension.unit.clone(), 10, scrub),
        previous_deadline_at: common::text_field(extension.previous_deadline.clone(), 40, scrub),
        // Said only when the window had closed and was opened again.
        reopened: extension.reopened.filter(|reopened| *reopened),
        // The portal calls it a day; it is a moment.
        extended_at: common::text_field(extension.extended_on.clone(), 40, scrub),
    }
}

fn shown_role(row: &RoleRow, scrub: Scrub) -> RoleShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let terms = row.terms.as_ref();
    // A role with no schedule chosen takes both: said as such, because an empty list would
    // read as "none".
    let schedules = terms.and_then(|terms| short_list(terms.schedules.as_ref(), 4, 20, scrub));
    RoleShown {
        role_id: common::id_field(row.id.clone(), scrub),
        role: text(&row.name, 120),
        status: text(&row.status, 20),
        applications_on: row.enabled,
        fee_inr: row.fee,
        stipend_inr_per_month: row.stipend,
        pay_type: text(&row.pay_type, 20),
        duration: terms.and_then(|terms| text(&terms.duration, 60)),
        any_schedule: schedules
            .as_ref()
            .is_some_and(Vec::is_empty)
            .then_some(true),
        schedules: schedules.filter(|schedules| !schedules.is_empty()),
        applicants: row.applications,
        active_interns: row.interns,
        has_unpublished_changes: row.has_unpublished_changes,
        published_at: text(&row.published_at, 40),
        window: row.window.as_ref().map(|window| WindowShown {
            phase: text(&window.phase, 20),
            mode: text(&window.mode, 20),
            opens_at: text(&window.opens_at, 40),
            closes_at: text(&window.closes_at, 40),
            next_change_at: text(&window.next_change_at, 40),
            extension: window
                .extension
                .as_ref()
                .map(|extension| shown_extension(extension, scrub)),
        }),
    }
}

fn shown_roles(list: &Arc<RoleList>, scrub: Scrub) -> Result<RolesShown, ToolError> {
    let rows = common::required(list.items.as_ref())?;
    Ok(RolesShown {
        // The portal keeps at most 50 roles; the bound is for a reply gone wrong.
        roles: Some(
            rows.iter()
                .take(100)
                .map(|row| shown_role(row, scrub))
                .collect(),
        ),
    })
}

fn shown_batches(
    known: &Arc<Batches>,
    mentoring: bool,
    scrub: Scrub,
) -> Result<BatchesShown, ToolError> {
    let rows = common::required(known.batches.as_ref())?;
    let text = |value: &Option<String>| {
        common::text_field(value.clone(), common::BATCH_NAME_MAX_CHARS, scrub)
    };
    Ok(BatchesShown {
        current: text(&known.current),
        joining: text(&known.joining),
        batches: Some(
            rows.iter()
                .take(BATCHES_SHOWN)
                .map(|row| BatchShown {
                    name: text(&row.name),
                    applicants: row.applicants,
                    interns: row.interns,
                    current: row.current.filter(|current| *current),
                    joining: row.joining.filter(|joining| *joining),
                })
                .collect(),
        ),
        more_batches: more_than(rows.len(), BATCHES_SHOWN),
        note: mentoring.then_some(common::MENTOR_BATCH_COUNTS),
    })
}

fn shown_settings(public: &PublicData, scrub: Scrub) -> Result<SettingsShown, ToolError> {
    let settings = common::required(public.settings.as_ref())?;
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let (application_deadline_at, no_application_deadline) = match &settings.application_deadline {
        Some(Nullable::Value(deadline)) => (text(&Some(deadline.clone()), 40), None),
        // The portal said that there is none: the programme is open with no end of its own.
        Some(Nullable::Null) => (None, Some(true)),
        None => (None, None),
    };
    Ok(SettingsShown {
        programme_name: text(&settings.program_name, 120),
        applications_on: settings.program_enabled,
        application_deadline_at,
        no_application_deadline,
        deadline_extension: settings
            .deadline_extension
            .as_ref()
            .map(|extension| shown_extension(extension, scrub)),
        compensation: text(&settings.compensation_mode, 20),
        default_duration: text(&settings.duration, 120),
        results_shared_at: text(&settings.results_shared_at, 40),
    })
}

/// The start of a long text, and how long all of it is.
fn excerpt(text: &str, scrub: Scrub) -> ExcerptShown {
    let whole = text.trim();
    let chars = whole.chars().count();
    ExcerptShown {
        text: Some(scrub.text_cut(whole, EXCERPT_CHARS)).filter(|text| !text.is_empty()),
        chars_in_all: Some(chars),
        cut: (chars > EXCERPT_CHARS).then_some(true),
    }
}

/// A list of short texts (benefits, skills, batch names): at most `most` of them, each scrubbed
/// and cut. An empty list stays an empty list.
fn short_list(
    list: Option<&Vec<String>>,
    most: usize,
    max_chars: usize,
    scrub: Scrub,
) -> Option<Vec<String>> {
    list.map(|items| {
        items
            .iter()
            .take(most)
            .filter_map(|item| common::text_field(Some(item.clone()), max_chars, scrub))
            .collect()
    })
}

/// One role's page: the published copy, or the draft of a role that was never published.
fn shown_role_content(
    row: &RoleRow,
    detail: &RoleDetail,
    scrub: Scrub,
) -> Result<RoleContentShown, ToolError> {
    let (content, content_is) = match &detail.published {
        Some(Nullable::Value(published)) => (published, "published"),
        Some(Nullable::Null) => (common::required(detail.draft.as_ref())?, "draft"),
        // Whether there is a published copy was not told: the draft is not passed off as it.
        None => return Err(unreadable()),
    };
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    let list = |items: &Option<Vec<String>>| {
        short_list(items.as_ref(), LIST_ITEMS, LIST_ITEM_CHARS, scrub)
    };
    let search = content.seo.as_ref();
    Ok(RoleContentShown {
        role_id: common::id_field(row.id.clone(), scrub),
        role: text(&content.name, 120).or_else(|| text(&row.name, 120)),
        status: text(&row.status, 20),
        has_unpublished_changes: row.has_unpublished_changes,
        published_at: text(&row.published_at, 40),
        content_is: Some(content_is),
        subtitle: text(&content.subtitle, 120),
        summary: text(&content.summary, 300),
        description: content
            .description
            .as_deref()
            .map(|description| excerpt(description, scrub)),
        labels: content.labels.as_ref().map(|labels| LabelsShown {
            work_mode: text(&labels.work_mode, 80),
            schedule: text(&labels.schedule, 80),
            certificate: text(&labels.certificate, 80),
        }),
        benefits: list(&content.benefits),
        paid_benefits: list(&content.paid_benefits),
        work_areas: list(&content.work_areas),
        skills: list(&content.skills),
        prerequisites: content.prerequisites.as_ref().map(|items| {
            items
                .iter()
                .take(PREREQUISITES_SHOWN)
                .map(|item| PrerequisiteShown {
                    title: text(&item.title, 100),
                    text: text(&item.text, 260),
                })
                .collect()
        }),
        faq: content.faq.as_ref().map(|items| {
            items
                .iter()
                .take(FAQ_SHOWN)
                .map(|item| QuestionShown {
                    question: text(&item.question, 220),
                    answer: text(&item.answer, FAQ_ANSWER_CHARS),
                })
                .collect()
        }),
        more_faq: content
            .faq
            .as_ref()
            .and_then(|items| more_than(items.len(), FAQ_SHOWN)),
        application_form: content.form.as_ref().map(|form| FormShown {
            linkedin: text(&form.linkedin, 20),
            github: text(&form.github, 20),
            video: text(&form.video_url, 20),
            link_field_name: text(&form.github_label, 80),
        }),
        search_title: search.and_then(|search| text(&search.title, 100)),
        search_description: search.and_then(|search| text(&search.description, 200)),
        keywords: search.and_then(|search| short_list(search.keywords.as_ref(), 15, 60, scrub)),
        applicant_countries: search
            .and_then(|search| short_list(search.applicant_countries.as_ref(), 10, 60, scrub)),
        screening_focus: content
            .screening
            .as_ref()
            .and_then(|screening| text(&screening.focus, SCREENING_CHARS)),
        // The newest come first.
        revisions: detail.revisions.as_ref().map(|revisions| {
            revisions
                .iter()
                .take(REVISIONS_SHOWN)
                .map(|revision| RevisionShown {
                    revision: revision.revision,
                    note: text(&revision.note, NOTE_CHARS),
                    published_at: text(&revision.published_at, 40),
                    published_by: text(&revision.published_by, 120),
                })
                .collect()
        }),
        earlier_revisions: detail
            .revisions
            .as_ref()
            .and_then(|revisions| more_than(revisions.len(), REVISIONS_SHOWN)),
    })
}

fn shown_handbook(row: &HandbookRow, scrub: Scrub) -> HandbookShown {
    let text = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    // An audience with nothing chosen on a side means everyone on that side: said as such,
    // because an empty list would read as "nobody".
    let chosen = |list: Option<&Vec<String>>, max_chars: usize| {
        short_list(list, 50, max_chars, scrub).filter(|list| !list.is_empty())
    };
    let audience = row.audience.as_ref();
    let only_batches = audience.and_then(|audience| chosen(audience.batches.as_ref(), 120));
    let only_schedules = audience.and_then(|audience| chosen(audience.schedules.as_ref(), 20));
    let only_role_ids = audience.and_then(|audience| chosen(audience.program_ids.as_ref(), 60));
    let all_sides_told = audience.is_some_and(|audience| {
        audience.batches.is_some() && audience.schedules.is_some() && audience.program_ids.is_some()
    });
    let for_everyone = all_sides_told
        && only_batches.is_none()
        && only_schedules.is_none()
        && only_role_ids.is_none();
    HandbookShown {
        handbook_id: common::id_field(row.id.clone(), scrub),
        title: text(&row.title, 160),
        summary: text(&row.summary, 300),
        status: text(&row.status, 20),
        version: row.version,
        required_version: row.required_version,
        published_at: text(&row.published_at, 40),
        updated_at: text(&row.updated_at, 40),
        updated_by: text(&row.updated_by, 120),
        has_draft_changes: row.has_draft_changes,
        must_acknowledge: row.require_ack,
        locks_work: row.lock_work,
        for_everyone: for_everyone.then_some(true),
        only_batches,
        only_schedules,
        only_role_ids,
        audience_count: row.audience_count,
        acknowledged_count: row.acknowledged_count,
        copied_from_handbook_id: common::id_field(row.split_from.clone(), scrub),
    }
}

fn shown_handbooks(list: &HandbookList, scrub: Scrub) -> Result<HandbooksShown, ToolError> {
    let rows = common::required(list.items.as_ref())?;
    Ok(HandbooksShown {
        // The portal keeps at most 20 handbooks; the bound is for a reply gone wrong.
        handbooks: Some(
            rows.iter()
                .take(50)
                .map(|row| shown_handbook(row, scrub))
                .collect(),
        ),
        published_count: list.published,
        counts_cover: Some(HANDBOOK_COUNTS),
    })
}

/// One handbook and an excerpt of its text.
///
/// `handbook.get` sends the editor's draft. That is the text interns read when the handbook is
/// published and nothing was changed since; when the draft has moved on, the published text is
/// asked for by its version, which is the one more read this section can cost. A handbook that
/// was never published has only its draft, and the answer says so.
async fn shown_handbook_text(
    ctx: &Ctx,
    id: &str,
    detail: HandbookDetail,
    scrub: Scrub,
) -> HandbookTextShown {
    let HandbookDetail {
        handbook, versions, ..
    } = detail;
    let handbook = handbook.unwrap_or_default();
    let draft = |body: &Option<String>| -> Part<ExcerptShown> {
        Part::told(body.as_deref().map(|body| excerpt(body, scrub)))
    };
    let (text_is, text_version, text) = match (handbook.version, handbook.has_draft_changes) {
        (Some(0), _) => (Some("draft"), None, draft(&handbook.body)),
        (Some(version), Some(false)) => (Some("published"), Some(version), draft(&handbook.body)),
        (Some(version), Some(true)) => {
            let call = Call::new("handbook.get")
                .param("id", id)
                .param("version", version);
            let text = match ctx.call::<HandbookDetail>(call).await {
                Ok(reply) => Part::told(
                    reply
                        .data
                        .shown_version
                        .and_then(|shown| shown.body)
                        .map(|body| excerpt(&body, scrub)),
                ),
                Err(failure) => Part::failed(&failure),
            };
            (Some("published"), Some(version), text)
        }
        // Without its version or whether it has changes, which text the draft is cannot be
        // told: it is not shown as either.
        _ => (None, None, Part::told(None)),
    };
    let text_field = |value: &Option<String>, max_chars: usize| {
        common::text_field(value.clone(), max_chars, scrub)
    };
    HandbookTextShown {
        handbook_id: Some(scrub.id(id)),
        title: text_field(&handbook.title, 160),
        status: text_field(&handbook.status, 20),
        version: handbook.version,
        has_draft_changes: handbook.has_draft_changes,
        text_is,
        text_version,
        text: Some(text),
        // The newest come first.
        versions: versions.as_ref().map(|versions| {
            versions
                .iter()
                .take(VERSIONS_SHOWN)
                .map(|version| VersionShown {
                    version: version.version,
                    change_note: text_field(&version.change_note, NOTE_CHARS),
                    important: version.important,
                    published_at: text_field(&version.published_at, 40),
                    published_by: text_field(&version.published_by, 120),
                    acknowledgements: version.acknowledgements,
                })
                .collect()
        }),
        earlier_versions: versions
            .as_ref()
            .and_then(|versions| more_than(versions.len(), VERSIONS_SHOWN)),
    }
}

fn shown_resources(
    list: &Lenient<Vec<ResourceRow>>,
    role_id: Option<&str>,
    scrub: Scrub,
) -> Result<ResourcesShown, ToolError> {
    let rows = common::required(list.0.as_ref())?;
    // A link with no role chosen is for every role, so it belongs to each role's links too.
    let wanted: Vec<&ResourceRow> = rows
        .iter()
        .filter(|row| match (role_id, &row.program_ids) {
            (Some(role_id), Some(roles)) => {
                roles.is_empty() || roles.iter().any(|role| role.trim() == role_id)
            }
            // For whom it is was not told: it is not passed off as this role's.
            (Some(_), None) => false,
            (None, _) => true,
        })
        .collect();
    Ok(ResourcesShown {
        resources: Some(
            wanted
                .iter()
                .take(RESOURCES_SHOWN)
                .map(|row| {
                    let only = short_list(row.program_ids.as_ref(), 20, 60, scrub);
                    ResourceShown {
                        resource_id: common::id_field(row.id.clone(), scrub),
                        title: common::text_field(row.title.clone(), 160, scrub),
                        link: common::link_field(row.url.clone(), LINK_CHARS, scrub),
                        kind: common::text_field(row.kind.clone(), 20, scrub),
                        minutes: row.minutes,
                        for_every_role: only.as_ref().is_some_and(Vec::is_empty).then_some(true),
                        only_role_ids: only.filter(|only| !only.is_empty()),
                    }
                })
                .collect(),
        ),
        more_resources: more_than(wanted.len(), RESOURCES_SHOWN),
        for_role_id: role_id.map(|role_id| scrub.id(role_id)),
    })
}

fn shown_templates(
    list: &Lenient<Vec<TemplateRow>>,
    scrub: Scrub,
) -> Result<TemplatesShown, ToolError> {
    let rows = common::required(list.0.as_ref())?;
    Ok(TemplatesShown {
        // The portal keeps at most 50 templates; the bound is for a reply gone wrong.
        templates: Some(
            rows.iter()
                .take(100)
                .map(|row| TemplateShown {
                    template_id: common::id_field(row.id.clone(), scrub),
                    name: common::text_field(row.name.clone(), 80, scrub),
                    subject: common::text_field(row.subject.clone(), 200, scrub),
                    updated_at: common::text_field(row.updated_on.clone(), 40, scrub),
                    text_chars: row.body.as_deref().map(|body| body.trim().chars().count()),
                })
                .collect(),
        ),
    })
}

fn shown_template_text(
    list: &Lenient<Vec<TemplateRow>>,
    template_id: Option<&str>,
    scrub: Scrub,
) -> Result<TemplateTextShown, ToolError> {
    let rows = common::required(list.0.as_ref())?;
    let Some(template_id) = template_id else {
        return not_read();
    };
    let Some(row) = rows
        .iter()
        .find(|row| row.id.as_deref().map(str::trim) == Some(template_id))
    else {
        return Err(ToolError::not_found(
            "No message template has this template_id. Sections [\"templates\"] lists the \
             ones there are.",
        ));
    };
    Ok(TemplateTextShown {
        template_id: common::id_field(row.id.clone(), scrub),
        name: common::text_field(row.name.clone(), 80, scrub),
        subject: common::text_field(row.subject.clone(), 200, scrub),
        updated_at: common::text_field(row.updated_on.clone(), 40, scrub),
        text: row.body.as_deref().map(|body| excerpt(body, scrub)),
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

    const ROLES_FIXTURE: &str = include_str!("../../tests/fixtures/setup__program_list.json");
    const ROLE_FIXTURE: &str = include_str!("../../tests/fixtures/setup__program_get.json");
    const PUBLIC_FIXTURE: &str = include_str!("../../tests/fixtures/setup__intern_public.json");
    const HANDBOOKS_FIXTURE: &str = include_str!("../../tests/fixtures/setup__handbook_list.json");
    const HANDBOOK_FIXTURE: &str = include_str!("../../tests/fixtures/setup__handbook_get.json");
    const VERSION_FIXTURE: &str =
        include_str!("../../tests/fixtures/setup__handbook_get_version.json");
    const RESOURCES_FIXTURE: &str = include_str!("../../tests/fixtures/setup__resource_list.json");
    const TEMPLATES_FIXTURE: &str = include_str!("../../tests/fixtures/setup__template_list.json");
    const BATCHES_FIXTURE: &str = include_str!("../../tests/fixtures/program_batches.json");

    #[test]
    fn the_keep_lists_read_whatever_they_are_sent() {
        shape::assert_tolerant::<RoleList>(ROLES_FIXTURE);
        shape::assert_tolerant::<shape::Both<RoleRow, RoleDetail>>(ROLE_FIXTURE);
        shape::assert_tolerant::<PublicData>(PUBLIC_FIXTURE);
        shape::assert_tolerant::<HandbookList>(HANDBOOKS_FIXTURE);
        shape::assert_tolerant::<HandbookDetail>(HANDBOOK_FIXTURE);
        shape::assert_tolerant::<HandbookDetail>(VERSION_FIXTURE);
        shape::assert_tolerant::<Batches>(BATCHES_FIXTURE);
        // The two bare lists. (A reply that is not a list at all is read as nothing, and the
        // section then says that it could not be read.)
        shape::assert_tolerant::<Lenient<Vec<ResourceRow>>>(RESOURCES_FIXTURE);
        shape::assert_tolerant::<Lenient<Vec<TemplateRow>>>(TEMPLATES_FIXTURE);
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
    fn a_role_keeps_what_the_list_shows_and_nothing_else() {
        let list: RoleList = serde_json::from_str(ROLES_FIXTURE).unwrap();
        let row = list.items.unwrap().into_iter().next().unwrap();
        let shown = serde_json::to_value(shown_role(&row, Scrub::masking_phones())).unwrap();
        assert_eq!(
            keys(&shown),
            [
                "active_interns",
                "applicants",
                "applications_on",
                "duration",
                "fee_inr",
                "has_unpublished_changes",
                "pay_type",
                "published_at",
                "role",
                "role_id",
                "schedules",
                "status",
                "stipend_inr_per_month",
                "window",
            ]
        );
        assert_eq!(
            keys(&shown["window"]),
            ["closes_at", "extension", "mode", "next_change_at", "phase"]
        );
        // A role without counts (a Test-mode key) or money (not set yet) says nothing of them.
        let bare: RoleRow = serde_json::from_value(json!({
            "id": "seo-organic-growth",
            "name": "SEO Intern",
            "status": "draft",
            "enabled": false,
            "fee": null,
            "stipend": null
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(shown_role(&bare, Scrub::masking_phones())).unwrap(),
            json!({
                "role_id": "seo-organic-growth",
                "role": "SEO Intern",
                "status": "draft",
                "applications_on": false
            }),
            "no fee is not a fee of nought, and no count is not nobody"
        );
    }

    #[test]
    fn an_excerpt_is_the_start_of_a_text_and_says_how_long_all_of_it_is() {
        let scrub = Scrub::masking_phones();
        assert_eq!(
            serde_json::to_value(excerpt("  Welcome.\n\nRead this first.  ", scrub)).unwrap(),
            json!({ "text": "Welcome.\n\nRead this first.", "chars_in_all": 26 })
        );
        let long = "नमस्ते ".repeat(1_000);
        let shown = serde_json::to_value(excerpt(&long, scrub)).unwrap();
        assert_eq!(shown["chars_in_all"], 6_999);
        assert_eq!(shown["cut"], true);
        let text = shown["text"].as_str().unwrap();
        assert!(text.ends_with(shape::CUT_MARKER), "{text}");
        assert!(text.chars().count() <= EXCERPT_CHARS + shape::CUT_MARKER.chars().count());
        // What is hidden in a text is taken out of its excerpt like out of any text.
        let hidden = "Standup at https://zoom.us/j/98765432101?pwd=abc or ring +91 98765 43210.";
        assert_eq!(
            excerpt(hidden, scrub).text.as_deref(),
            Some("Standup at [link removed] or ring [phone removed].")
        );
        // An empty text has no excerpt, and says that it is empty.
        assert_eq!(
            serde_json::to_value(excerpt("  ", scrub)).unwrap(),
            json!({ "chars_in_all": 0 })
        );
    }

    #[test]
    fn who_a_handbook_is_for_is_said_without_an_empty_list() {
        let scrub = Scrub::masking_phones();
        let audience = |audience: Value| -> Value {
            let row: HandbookRow =
                serde_json::from_value(json!({ "id": "HBK-1", "audience": audience })).unwrap();
            let mut shown = serde_json::to_value(shown_handbook(&row, scrub)).unwrap();
            shown.as_object_mut().unwrap().remove("handbook_id");
            shown
        };
        assert_eq!(
            audience(json!({ "batches": [], "schedules": [], "programIds": [] })),
            json!({ "for_everyone": true })
        );
        assert_eq!(
            audience(json!({
                "batches": ["Batch 2"],
                "schedules": [],
                "programIds": ["software-engineer"]
            })),
            json!({ "only_batches": ["Batch 2"], "only_role_ids": ["software-engineer"] })
        );
        assert_eq!(
            audience(json!({ "batches": [], "schedules": ["part_time"], "programIds": [] })),
            json!({ "only_schedules": ["part_time"] })
        );
        // A side that was not told is not "everyone" on that side.
        assert_eq!(
            audience(json!({ "batches": [], "schedules": [] })),
            json!({})
        );
        assert_eq!(audience(json!("everyone")), json!({}));
    }

    #[test]
    fn a_role_that_was_never_published_shows_its_draft_and_says_so() {
        let scrub = Scrub::masking_phones();
        let row: RoleRow =
            serde_json::from_value(json!({ "id": "seo", "status": "draft" })).unwrap();
        let read = |detail: Value| -> Result<Value, ToolError> {
            let detail: RoleDetail = serde_json::from_value(detail).unwrap();
            shown_role_content(&row, &detail, scrub)
                .map(|shown| serde_json::to_value(shown).unwrap())
        };
        assert_eq!(
            read(
                json!({ "draft": { "name": "SEO Intern", "summary": "Draft text." }, "published": null })
            ),
            Ok(json!({
                "role_id": "seo",
                "role": "SEO Intern",
                "status": "draft",
                "content_is": "draft",
                "summary": "Draft text."
            }))
        );
        assert_eq!(
            read(json!({
                "draft": { "name": "SEO Intern (new)", "summary": "Draft text." },
                "published": { "name": "SEO Intern", "summary": "Live text." }
            }))
            .unwrap()["summary"],
            "Live text."
        );
        // Whether there is a published copy was not told: the draft is not shown in its place.
        assert_eq!(
            read(json!({ "draft": { "summary": "Draft text." } })),
            Err(unreadable())
        );
        assert_eq!(read(json!({ "published": null })), Err(unreadable()));
    }

    #[test]
    fn learning_links_are_narrowed_to_a_role_here() {
        let scrub = Scrub::masking_phones();
        let list: Lenient<Vec<ResourceRow>> = serde_json::from_value(json!([
            { "id": "RES-1", "title": "For all", "programIds": [] },
            { "id": "RES-2", "title": "For engineers", "programIds": ["software-engineer"] },
            { "id": "RES-3", "title": "For designers", "programIds": ["product-design"] },
            { "id": "RES-4", "title": "Not told" }
        ]))
        .unwrap();
        let titles = |role_id: Option<&str>| -> Vec<String> {
            let shown = shown_resources(&list, role_id, scrub).unwrap();
            shown
                .resources
                .unwrap()
                .into_iter()
                .filter_map(|row| row.title)
                .collect()
        };
        assert_eq!(
            titles(None),
            ["For all", "For engineers", "For designers", "Not told"]
        );
        assert_eq!(
            titles(Some("software-engineer")),
            ["For all", "For engineers"]
        );
        assert_eq!(titles(Some("seo-organic-growth")), ["For all"]);
        let shown =
            serde_json::to_value(shown_resources(&list, Some("product-design"), scrub).unwrap())
                .unwrap();
        assert_eq!(shown["for_role_id"], "product-design");
        assert_eq!(
            shown["resources"],
            json!([
                { "resource_id": "RES-1", "title": "For all", "for_every_role": true },
                {
                    "resource_id": "RES-3",
                    "title": "For designers",
                    "only_role_ids": ["product-design"]
                }
            ])
        );
        // What is not a list is not "no links".
        let odd: Lenient<Vec<ResourceRow>> =
            serde_json::from_value(json!({ "items": [] })).unwrap();
        assert_eq!(shown_resources(&odd, None, scrub).err(), Some(unreadable()));
    }

    #[test]
    fn an_id_with_a_prefix_is_told_from_any_other_id() {
        let handbook =
            |value: &str| prefixed_id("handbook_id", Some(value.to_owned()), "HBK-", "handbooks");
        assert_eq!(handbook("  HBK-1  "), Ok(Some("HBK-1".to_owned())));
        assert_eq!(handbook("   "), Ok(None));
        assert_eq!(
            prefixed_id("handbook_id", None, "HBK-", "handbooks"),
            Ok(None)
        );
        for wrong in ["TPL-1", "HBK-", "software-engineer", "OL-1"] {
            assert_eq!(
                handbook(wrong).unwrap_err().text(),
                "INVALID_REQUEST: handbook_id must be an id that starts with \"HBK-\", as \
                 sections [\"handbooks\"] lists them.",
                "{wrong}"
            );
        }
        assert!(
            handbook("Intern handbook")
                .unwrap_err()
                .text()
                .contains("handbook_id must be an id")
        );
    }

    #[test]
    fn every_section_is_spelled_as_the_schema_says_and_is_in_the_tools_list() {
        let names: Vec<&str> = SetupSection::ALL
            .iter()
            .map(|section| section.spec().name)
            .collect();
        assert_eq!(
            names,
            [
                "roles",
                "batches",
                "settings",
                "role_content",
                "handbooks",
                "handbook_text",
                "resources",
                "templates",
                "template_text",
            ]
        );
        for (section, name) in SetupSection::ALL.iter().zip(&names) {
            let read: SetupSection = serde_json::from_value(json!(name)).unwrap();
            assert!(read == *section);
        }
        let listed: Vec<&str> = GET_ROLES_AND_SETUP
            .sections
            .iter()
            .map(|section| section.name)
            .collect();
        assert_eq!(listed, names);
        for wrong in ["Roles", "careers_page", "media", "handbook", ""] {
            assert!(serde_json::from_value::<SetupSection>(json!(wrong)).is_err());
        }
    }
}
