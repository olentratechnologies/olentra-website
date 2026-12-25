//! Tool groups.
//!
//! Each file in this folder adds one `#[tool_router(router = tool_router_<area>, vis = "pub(crate)")]`
//! impl block to [`AdminMcp`]. [`router`] joins them once at start-up; the handler stores the
//! result, so no request ever rebuilds the route map.
//!
//! # Adding a tool
//!
//! 1. Write it in `src/tools/<area>.rs` (`whoami.rs` is the smallest example, `interns.rs` a
//!    list tool, `applications.rs` a list tool and a tool about one person made of several
//!    reads). Everything shared is in [`common`]; read its top comment first.
//! 2. Declare a `ToolSpec` for it, with a `Section` for each part of its answer that a role may
//!    or may not see, and add it to the file's `TOOLS`.
//! 3. Add the file's router to [`router`] and its `TOOLS` to [`registry`], below. A test in this
//!    file fails if a served tool is missing from the registry, or a registry entry is not
//!    served.
//!
//! # Rules for a tool
//!
//! - A snake_case name, a `title`, and all four annotations: `read_only_hint = true`,
//!   `destructive_hint = false`, `idempotent_hint = true`, `open_world_hint = false`. Only
//!   `portal.rs` has a tool that is not a lookup.
//! - A description that starts with the dashboard page staff know ("Applications page: ..."),
//!   then says exactly what the tool returns and when to use it. An AI model picks the tool by
//!   this text alone. At most 1,024 characters: some clients refuse a longer one. What each
//!   section or argument holds goes into that argument's own description, which has no limit.
//! - Two numbers on different scales are never shown side by side without saying so: name the
//!   field for what it is (`reviewer_score`, not `score`) and say what it is out of.
//! - It takes `ctx: Ctx` and answers through `common::Answer`. It sends no notifications and no
//!   progress: either would turn the plain JSON reply into an event stream.
//!
//! # Rules for an argument struct
//!
//! - `#[serde(deny_unknown_fields)]` on the struct.
//! - An optional field is `Option<T>` with `#[serde(default)]` and `#[schemars(with = "T")]`, so
//!   its schema has one type and the field is simply not required.
//! - Enums are closed, `#[schemars(inline)]`, and their variants carry no doc comments (a
//!   documented variant turns the plain `enum` list into a `oneOf`).
//! - No `serde_json::Value`, maps or untagged enums. (`portal.rs` takes an object of params that
//!   the staff API describes and checks.)
//! - rmcp only deserialises arguments. Ranges and lengths written in the schema are advice to
//!   the client; the tool has to check them itself, before its first staff API call.
//! - Ids are named `application_id`, `project_id`, `team_id`, `series_id`, `session_id` and
//!   `assignment_copy_id`, and checked with `common::id_arg`.
//!
//! # What reviews of the first tools found, so that the next ones do not repeat it
//!
//! - **An email address is not free text.** Shape it with `common::email_field` under the key
//!   `email` or `to`. Through `text_field`, an address whose mailbox is a number comes out as
//!   `[phone removed]@...`.
//! - **A link the person gave is shaped with `common::link_field`**, so that a link which has to
//!   be removed still says which site it was on.
//! - **No tool switches the phone mask off.** The answer writer masks every text of every
//!   answer. The one phone number a caller may be shown goes through `Answer::contact_phone`.
//! - **A read that answers a role "nothing" instead of refusing it needs a witness.** `whoami`
//!   can be 30 seconds old. `application.workflow` sends anyone but an admin three nulls; the
//!   read beside it that refuses (`offer.versions`) is what tells "there is none" from "not
//!   yours to see". Send such a pair in one batch, and never trust the nulls when the witness
//!   could not be read.
//! - **Say what a batch is.** An application's batch is the batch it is in now, not the one the
//!   person applied in (`BatchBasis::Application`); an intern's is the one on their record
//!   (`BatchBasis::Intern`). "Current batch" means only the batch new applications go to.
//! - **A name the caller gives to find people is a lookup**, whichever argument it is in
//!   (`search`, `mentor`): pass `looking_up = true` to `Scope::for_batch`, or the answer covers
//!   the current batch only, which often has no interns.
//! - **A text argument is measured with `common::text_arg`**, which counts as the staff API
//!   counts. Take the start of a longer text with `common::utf16_start`.
//! - **An empty batch proves nothing.** A tool that builds its batch from what a role may read
//!   can end up with no reads at all; the guard then checks the key before the answer leaves,
//!   and the tool needs to do nothing for that, but must not expect `ctx.batch(vec![])` to have
//!   asked the staff API anything.
//! - **One tool call has 27 seconds for all its requests together.** Prefer one batch to several
//!   calls; a request that cannot finish in what is left ends as `UPSTREAM_TIMEOUT`.

use std::sync::Arc;

use rmcp::{handler::server::router::tool::ToolRouter, model::JsonObject};
use serde_json::Value;

use crate::server::AdminMcp;

pub mod applications;
pub mod assignments;
pub mod attendance;
pub mod certificates;
pub mod common;
pub mod emails;
pub mod followups;
pub mod followups_support;
pub mod intern_work;
pub mod intern_work_support;
pub mod interns;
pub mod needing_work;
pub mod offers;
pub mod overview;
pub mod portal;
pub mod projects;
pub mod setup;
#[cfg(feature = "spike")]
pub mod spike;
pub mod standing;
pub mod standing_support;
pub mod tasks;
pub mod teams;
pub mod whoami;

/// The pages of the staff dashboard, as its sidebar names them. Every tool's description starts
/// with one of them.
pub const DASHBOARD_PAGES: [&str; 21] = [
    "Dashboard",
    "Applications",
    "Custom email",
    "Email log",
    "Analytics",
    "Offers",
    "Public assignments",
    "Handbook",
    "Attendance",
    "Live activity",
    "Test Accounts",
    "Interns",
    "Quidlo",
    "Slack",
    "Projects",
    "Teams",
    "Project library",
    "Certificates",
    "Internship roles",
    "Settings",
    "Staff & Roles",
];

/// What every tool of this server needs from a role, in the order `whoami` reports it.
pub(crate) fn registry() -> Vec<&'static common::ToolSpec> {
    [
        whoami::TOOLS,
        applications::TOOLS,
        interns::TOOLS,
        overview::TOOLS,
        emails::TOOLS,
        offers::TOOLS,
        followups::TOOLS,
        assignments::TOOLS,
        setup::TOOLS,
        certificates::TOOLS,
        intern_work::TOOLS,
        needing_work::TOOLS,
        projects::TOOLS,
        tasks::TOOLS,
        teams::TOOLS,
        attendance::TOOLS,
        standing::TOOLS,
        portal::TOOLS,
    ]
    .concat()
}

/// Every tool this build serves.
pub(crate) fn router() -> ToolRouter<AdminMcp> {
    let mut joined = ToolRouter::new();
    joined.merge(AdminMcp::tool_router_whoami());
    joined.merge(AdminMcp::tool_router_applications());
    joined.merge(AdminMcp::tool_router_interns());
    joined.merge(AdminMcp::tool_router_overview());
    joined.merge(AdminMcp::tool_router_emails());
    joined.merge(AdminMcp::tool_router_offers());
    joined.merge(AdminMcp::tool_router_followups());
    joined.merge(AdminMcp::tool_router_assignments());
    joined.merge(AdminMcp::tool_router_setup());
    joined.merge(AdminMcp::tool_router_certificates());
    joined.merge(AdminMcp::tool_router_intern_work());
    joined.merge(AdminMcp::tool_router_needing_work());
    joined.merge(AdminMcp::tool_router_projects());
    joined.merge(AdminMcp::tool_router_tasks());
    joined.merge(AdminMcp::tool_router_teams());
    joined.merge(AdminMcp::tool_router_attendance());
    joined.merge(AdminMcp::tool_router_standing());
    joined.merge(AdminMcp::tool_router_portal());
    #[cfg(feature = "spike")]
    joined.merge(AdminMcp::tool_router_spike());

    for route in joined.map.values_mut() {
        let mut schema = JsonObject::clone(&route.attr.input_schema);
        make_portable(&mut schema);
        route.attr.input_schema = Arc::new(schema);
    }
    joined
}

/// Tidies what the schema generator writes, so that every client can use it.
///
/// - `"default": null`, which every optional field gets, is removed. It says nothing, and it
///   contradicts the single type the field declares.
/// - `"format"` on numbers (`uint32`, `int64`, `double`, ...) is removed. Those are Rust type
///   widths, not formats a client knows; `minimum` and `maximum` already state the range.
/// - `"additionalProperties": true` is removed: it is what an object allows anyway, and some
///   clients take only a schema there.
/// - A `"description"` is put on one line. The generator takes it from the field's comment and
///   keeps the line breaks of the source file, in the middle of sentences.
///
/// This runs once per tool when the router is built, and the integration tests check what is
/// actually served.
fn make_portable(schema: &mut JsonObject) {
    if schema.get("default").is_some_and(Value::is_null) {
        schema.remove("default");
    }
    if matches!(
        schema.get("type").and_then(Value::as_str),
        Some("integer" | "number")
    ) {
        schema.remove("format");
    }
    if schema.get("additionalProperties") == Some(&Value::Bool(true)) {
        schema.remove("additionalProperties");
    }
    // Only a description that is text: an argument may itself be called "description", and
    // then the value here is its schema.
    if let Some(Value::String(description)) = schema.get_mut("description")
        && description.contains('\n')
    {
        *description = description.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    for nested in schema.values_mut() {
        make_nested_portable(nested);
    }
}

fn make_nested_portable(value: &mut Value) {
    match value {
        Value::Object(object) => make_portable(object),
        Value::Array(items) => items.iter_mut().for_each(make_nested_portable),
        _ => {}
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

    use serde_json::json;

    use super::*;

    fn portable(schema: Value) -> Value {
        let Value::Object(mut object) = schema else {
            panic!("a schema is an object");
        };
        make_portable(&mut object);
        Value::Object(object)
    }

    #[test]
    fn null_defaults_and_number_formats_are_removed_at_every_depth() {
        let generated = json!({
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "type": "object",
            "additionalProperties": false,
            "required": ["status"],
            "properties": {
                "query": { "type": "string", "default": null, "description": "Free text." },
                "limit": { "type": "integer", "format": "uint32", "minimum": 1, "default": null },
                "ratio": { "type": "number", "format": "double" },
                "sections": {
                    "type": "array",
                    "default": [],
                    "items": { "type": "integer", "format": "int64" }
                },
                "filter": {
                    "type": "object",
                    "properties": { "page": { "type": "integer", "format": "uint", "default": null } }
                },
                "either": { "anyOf": [{ "type": "integer", "format": "int32" }, { "type": "string" }] }
            }
        });
        assert_eq!(
            portable(generated),
            json!({
                "$schema": "https://json-schema.org/draft/2020-12/schema",
                "type": "object",
                "additionalProperties": false,
                "required": ["status"],
                "properties": {
                    "query": { "type": "string", "description": "Free text." },
                    "limit": { "type": "integer", "minimum": 1 },
                    "ratio": { "type": "number" },
                    "sections": { "type": "array", "default": [], "items": { "type": "integer" } },
                    "filter": { "type": "object", "properties": { "page": { "type": "integer" } } },
                    "either": { "anyOf": [{ "type": "integer" }, { "type": "string" }] }
                }
            })
        );
    }

    #[test]
    fn a_description_is_put_on_one_line() {
        let generated = json!({
            "type": "object",
            "description": "The arguments.\nAll optional.",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Text to look for in the name\nand the email.\n\nAt most 60 characters."
                },
                "one_line": { "type": "string", "description": "Already  fine." },
                // An argument that is called "description" is not a description.
                "description": { "type": "string", "description": "The role's\ndescription." }
            }
        });
        assert_eq!(
            portable(generated),
            json!({
                "type": "object",
                "description": "The arguments. All optional.",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Text to look for in the name and the email. At most 60 characters."
                    },
                    "one_line": { "type": "string", "description": "Already  fine." },
                    "description": { "type": "string", "description": "The role's description." }
                }
            })
        );
    }

    #[test]
    fn everything_a_client_can_use_is_kept() {
        let schema = json!({
            "type": "object",
            "properties": {
                // A real default, a string format, and arguments that happen to be called
                // "default" and "format".
                "page": { "type": "integer", "default": 1 },
                "day": { "type": "string", "format": "date" },
                "open": { "type": "boolean", "default": false },
                "default": { "type": "string" },
                "format": { "type": "string", "enum": ["short", "long"] },
                "type": { "type": "string" }
            }
        });
        assert_eq!(portable(schema.clone()), schema);
    }

    /// The schema generator as rmcp sets it up for tool arguments.
    fn generated<T: schemars::JsonSchema>() -> Value {
        let generator = schemars::generate::SchemaSettings::draft2020_12().into_generator();
        serde_json::to_value(generator.into_root_schema_for::<T>()).unwrap()
    }

    /// What the generator writes when the rules at the top of this file are not followed. If a
    /// new version of it changes any of this, the rules can be looked at again.
    #[test]
    fn the_argument_rules_exist_because_of_what_the_generator_does_by_default() {
        #![allow(dead_code)]

        #[derive(schemars::JsonSchema)]
        enum Status {
            Applied,
            Selected,
        }
        #[derive(schemars::JsonSchema)]
        #[schemars(inline)]
        enum Documented {
            /// Not looked at yet.
            Applied,
            Selected,
        }
        #[derive(schemars::JsonSchema)]
        struct WithoutTheRules {
            query: Option<String>,
            status: Status,
            documented: Documented,
            anything: Value,
            #[serde(default)]
            #[schemars(with = "u32")]
            limit: Option<u32>,
        }

        let schema = generated::<WithoutTheRules>();
        let properties = &schema["properties"];
        // A bare `Option` has two types.
        assert_eq!(
            properties["query"]["type"],
            json!(["string", "null"]),
            "{schema}"
        );
        // An enum that is not inline is a reference into `$defs`.
        assert_eq!(
            properties["status"],
            json!({ "$ref": "#/$defs/Status" }),
            "{schema}"
        );
        assert!(schema["$defs"]["Status"].is_object(), "{schema}");
        // One documented variant turns the list of names into alternatives.
        assert!(properties["documented"]["oneOf"].is_array(), "{schema}");
        assert!(properties["documented"].get("enum").is_none(), "{schema}");
        // Free-form JSON is the schema `true`.
        assert_eq!(properties["anything"], json!(true), "{schema}");
        // Even with the rules, an optional number gets a Rust width and a null default; those
        // two are what `make_portable` takes out.
        assert_eq!(
            properties["limit"],
            json!({ "type": "integer", "format": "uint32", "minimum": 0, "default": null }),
            "{schema}"
        );
        // Without `deny_unknown_fields` the object stays open.
        assert!(schema.get("additionalProperties").is_none(), "{schema}");
    }

    #[test]
    fn every_served_schema_is_already_portable() {
        for tool in router().list_all() {
            let served = Value::Object(JsonObject::clone(&tool.input_schema));
            assert_eq!(portable(served.clone()), served, "{}", tool.name);
        }
    }

    /// The tools that serve real data: everything but the spike's probes.
    fn real_tools() -> Vec<rmcp::model::Tool> {
        router()
            .list_all()
            .into_iter()
            .filter(|tool| !tool.name.starts_with("spike_"))
            .collect()
    }

    #[test]
    fn the_registry_and_the_router_list_the_same_tools() {
        let mut served: Vec<String> = real_tools()
            .iter()
            .map(|tool| tool.name.to_string())
            .collect();
        served.sort();
        let mut registered: Vec<String> =
            registry().iter().map(|tool| tool.name.to_owned()).collect();
        registered.sort();
        assert_eq!(
            served, registered,
            "every served tool needs a ToolSpec in its file's TOOLS, and TOOLS in registry()"
        );
        let mut unique = registered.clone();
        unique.dedup();
        assert_eq!(unique, registered, "a tool is registered twice");

        for tool in registry() {
            assert!(!tool.sections.is_empty(), "{} has no section", tool.name);
            let mut names: Vec<&str> = tool.sections.iter().map(|section| section.name).collect();
            names.sort_unstable();
            names.dedup();
            assert_eq!(
                names.len(),
                tool.sections.len(),
                "{}: a section twice",
                tool.name
            );
        }
    }

    #[test]
    fn every_tool_follows_the_rules_for_a_tool() {
        for tool in real_tools() {
            let name = tool.name.as_ref();
            assert!(
                !name.is_empty()
                    && name.bytes().all(|byte| byte.is_ascii_lowercase()
                        || byte.is_ascii_digit()
                        || byte == b'_')
                    && name
                        .bytes()
                        .next()
                        .is_some_and(|byte| byte.is_ascii_lowercase()),
                "{name} is not snake_case"
            );
            assert!(
                tool.title.as_deref().is_some_and(|title| !title.is_empty()),
                "{name}"
            );

            // One tool is not a lookup, and its marks have to say so: clients and the dashboard's
            // assistant decide by them what may run without asking.
            let looks_up = name != "prepare_change";
            let hints = tool.annotations.as_ref().expect("annotations");
            assert_eq!(hints.read_only_hint, Some(looks_up), "{name}");
            assert_eq!(hints.destructive_hint, Some(!looks_up), "{name}");
            assert_eq!(hints.idempotent_hint, Some(looks_up), "{name}");
            assert_eq!(hints.open_world_hint, Some(!looks_up), "{name}");

            let description = tool.description.as_deref().unwrap_or_default();
            assert!(
                DASHBOARD_PAGES
                    .iter()
                    .any(|page| description.starts_with(&format!("{page} page")))
                    // The catalogue tools belong to no single page.
                    || description.starts_with("Any dashboard page: "),
                "{name}: the description must start with a dashboard page, as in \
                 \"Applications page: ...\"; it starts {:?}",
                description.chars().take(40).collect::<String>()
            );
            assert!(
                description.contains("Returns"),
                "{name}: say what it returns"
            );
            // Counted as the strictest client counts: in bytes.
            assert!(
                description.len() <= DESCRIPTION_MAX_BYTES,
                "{name}: the description has {} characters, and {DESCRIPTION_MAX_BYTES} is the \
                 most that every client takes. Say what is returned and when to use the tool; \
                 what each section or argument holds belongs in that argument's own description",
                description.len()
            );
        }
    }

    /// The longest description every client passes on. OpenAI's API refuses a tool definition
    /// whose function description is longer ("string too long. Expected a string with maximum
    /// length 1024"), and clients that hand MCP tools to those models (Codex, Cursor with a
    /// GPT model, agents built on that SDK) send the description as it is. Argument
    /// descriptions have no such limit.
    const DESCRIPTION_MAX_BYTES: usize = 1_024;
}
