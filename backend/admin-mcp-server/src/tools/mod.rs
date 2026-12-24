//! Tool groups.
//!
//! Each file in this folder adds one `#[tool_router(router = tool_router_<area>, vis = "pub(crate)")]`
//! impl block to [`AdminMcp`]. [`router`] joins them once at start-up; the handler stores the
//! result, so no request ever rebuilds the route map.
//!
//! # Rules for an argument struct
//!
//! - `#[serde(deny_unknown_fields)]` on the struct.
//! - An optional field is `Option<T>` with `#[serde(default)]` and `#[schemars(with = "T")]`, so
//!   its schema has one type and the field is simply not required.
//! - Enums are closed, `#[schemars(inline)]`, and their variants carry no doc comments (a
//!   documented variant turns the plain `enum` list into a `oneOf`).
//! - No `serde_json::Value`, maps or untagged enums.
//! - rmcp only deserialises arguments. Ranges and lengths written in the schema are advice to
//!   the client; the tool has to check them itself.

use std::sync::Arc;

use rmcp::{handler::server::router::tool::ToolRouter, model::JsonObject};
use serde_json::Value;

use crate::server::AdminMcp;

#[cfg(feature = "spike")]
pub mod spike;

/// Every tool this build serves.
pub(crate) fn router() -> ToolRouter<AdminMcp> {
    let mut joined = ToolRouter::new();
    #[cfg(feature = "spike")]
    joined.merge(AdminMcp::tool_router_spike());

    for route in joined.map.values_mut() {
        let mut schema = JsonObject::clone(&route.attr.input_schema);
        make_portable(&mut schema);
        route.attr.input_schema = Arc::new(schema);
    }
    joined
}

/// Removes two things the schema generator adds that no client needs and some reject.
///
/// - `"default": null`, which every optional field gets. It says nothing, and it contradicts the
///   single type the field declares.
/// - `"format"` on numbers (`uint32`, `int64`, `double`, ...). Those are Rust type widths, not
///   formats a client knows; `minimum` and `maximum` already state the range.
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
}
