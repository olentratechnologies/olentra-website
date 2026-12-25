//! Probe tools for the phase 0 spike and for the integration tests.
//!
//! Compiled only with the `spike` feature and never part of a build that serves real data. They
//! exist to prove four things: the caller's key reaches a tool, the argument-schema rules give
//! schemas every client accepts, a panicking tool is answered instead of hanging, and a tool
//! that answers from the cache without one request of its own still has its key checked.

use rmcp::{
    handler::server::wrapper::Parameters,
    model::{CallToolResult, ContentBlock},
    tool, tool_router,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::common::{self, Answer, Scope, ToolResult};
use crate::{auth::StaffKey, ctx::Ctx, server::AdminMcp};

/// A closed list of values. `inline` keeps the enum inside the property; without it the schema
/// would point at `$defs` through a `$ref`, which several clients do not follow.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum SpikeStatus {
    Applied,
    Shortlisted,
    Selected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub enum SpikeSection {
    Profile,
    Reviews,
    Emails,
}

/// The argument patterns every real tool uses.
///
/// - `deny_unknown_fields`: a misspelt argument is an error, not silently ignored.
/// - An optional field is `Option<T>` with `#[serde(default)]`, and its schema is overridden to
///   the plain type. Left alone, `Option<String>` becomes `"type": ["string", "null"]`, and a
///   client that sees two types may send `2026` as a number.
/// - Enums are closed and inline.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SpikeSchemaArgs {
    /// Free text to echo back.
    #[serde(default)]
    #[schemars(with = "String")]
    pub query: Option<String>,
    /// A whole number from 1 to 100 to echo back.
    #[serde(default)]
    #[schemars(with = "u32", range(min = 1, max = 100))]
    pub limit: Option<u32>,
    /// One status.
    pub status: SpikeStatus,
    /// Any number of sections.
    #[serde(default)]
    pub sections: Vec<SpikeSection>,
}

#[derive(Serialize)]
struct SpikeSchemaEcho<'a> {
    query: Option<&'a str>,
    limit: Option<u32>,
    status: SpikeStatus,
    sections: &'a [SpikeSection],
}

#[tool_router(router = tool_router_spike, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "spike_key_tag",
        title = "Spike: key tag",
        description = "Spike probe. Returns the 12-character log tag of the staff key that made this call.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn spike_key_tag(&self, key: StaffKey) -> String {
        key.tag().to_string()
    }

    #[tool(
        name = "spike_schema",
        title = "Spike: argument schema",
        description = "Spike probe. Echoes its arguments back as JSON.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn spike_schema(&self, Parameters(args): Parameters<SpikeSchemaArgs>) -> CallToolResult {
        // rmcp only deserialises the arguments; the limits in the schema are advice to the
        // client, so the tool checks them itself.
        if args.limit.is_some_and(|limit| !(1..=100).contains(&limit)) {
            return CallToolResult::error(vec![ContentBlock::text(
                "INVALID_REQUEST: limit must be a whole number from 1 to 100.",
            )]);
        }
        let echo = SpikeSchemaEcho {
            query: args.query.as_deref(),
            limit: args.limit,
            status: args.status,
            sections: &args.sections,
        };
        match serde_json::to_string(&echo) {
            Ok(text) => CallToolResult::success(vec![ContentBlock::text(text)]),
            Err(_) => CallToolResult::error(vec![ContentBlock::text(
                "INTERNAL: The arguments could not be written back as JSON.",
            )]),
        }
    }

    #[tool(
        name = "spike_empty_batch",
        title = "Spike: empty batch",
        description = "Spike probe. Asks who the key is (from the cache when it is there), sends a batch with no reads in it, and returns the staff member's name.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn spike_empty_batch(&self, ctx: Ctx) -> CallToolResult {
        common::finished(empty_batch(&ctx).await)
    }

    #[tool(
        name = "spike_panic",
        title = "Spike: panic",
        description = "Spike probe. Always panics, to prove the server answers with a tool error instead of leaving the request hanging.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    #[expect(clippy::panic, reason = "this probe exists to panic")]
    async fn spike_panic(&self) -> String {
        // Give control back once first, so the panic happens in a later poll of the future and
        // not while it is being set up.
        tokio::task::yield_now().await;
        panic!("spike_panic was called");
    }
}

/// What a tool does that builds its batch from the sections a role may read, when the role may
/// read none of them: who the key is comes from the cache, and the batch has nothing in it.
async fn empty_batch(ctx: &Ctx) -> ToolResult {
    let who = ctx.who().await?;
    let replies = ctx.batch(Vec::new()).await?;
    Ok(Answer::new(Scope::without_batch(&who))
        .section("staff", who.name.clone())
        .section("replies", replies.remaining())
        .finish(ctx))
}
