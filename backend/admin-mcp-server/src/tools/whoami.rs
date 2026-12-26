//! `whoami`: who the staff key acts as, and what each tool of this server can do for that role.
//!
//! It is the smallest complete tool, and the pattern for the others: a [`ToolSpec`] that says
//! what the tool needs, a `#[tool]` function that only hands over to a function returning
//! [`ToolResult`], and an [`Answer`] at the end.

use rmcp::{model::CallToolResult, tool, tool_router};
use serde::Serialize;

use super::common::{self, Answer, Needs, Scope, Section, ToolAccess, ToolResult, ToolSpec};
use crate::{ctx::Ctx, scrub::Scrub, server::AdminMcp, shape::Day, staff_api::WhoAmI};

const ANYONE: Section = Section {
    name: "whoami",
    needs: Needs::AnyStaff,
    reads: &[],
};

pub(crate) const WHOAMI: ToolSpec = ToolSpec {
    name: "whoami",
    sections: &[ANYONE],
};

/// The tools this file adds, for the registry in `tools/mod.rs`.
pub(crate) const TOOLS: &[&ToolSpec] = &[&WHOAMI];

/// India has one time zone and no daylight saving.
const TIME_ZONE: &str = "Asia/Kolkata (UTC+05:30)";

/// Names and labels are short; anything longer is a broken reply or free text gone wrong.
const NAME_CHARS: usize = 120;

#[derive(Serialize)]
struct Staff {
    name: String,
    role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    role_name: Option<String>,
    admin: bool,
    mentoring: bool,
    permissions: Vec<String>,
}

#[derive(Serialize)]
struct Key<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    /// `real` or `test`.
    scope: &'a str,
    read_only: bool,
    /// `null` when the staff API told no expiry.
    expires_at: Option<&'a str>,
    /// Whole days from today (India time) to the day the key expires.
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_in_days: Option<i64>,
}

#[tool_router(router = tool_router_whoami, vis = "pub(crate)")]
impl AdminMcp {
    #[tool(
        name = "whoami",
        title = "Who am I, and what can I look up",
        description = "Staff & Roles page, for your own access only. Returns the staff member \
            and role this staff key acts as (name, role, whether an admin, whether a mentor, \
            the role's permissions), the key's label, its scope (real data or Test mode) and \
            expiry, today's date in India, and for every tool of this server whether it is \
            available, partly_available (with the sections that are not, and why) or \
            unavailable for this role. Call it once at the start to see what can be looked \
            up, and again when a tool answers that something needs a permission. It takes no \
            arguments and always asks the internship backend, so it also tells whether the key \
            still works.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn whoami(&self, ctx: Ctx) -> CallToolResult {
        common::finished(answer(&ctx).await)
    }
}

async fn answer(ctx: &Ctx) -> ToolResult {
    // Always asked afresh: this answer is about the key itself.
    let who = ctx.who_fresh().await?;
    let tools: Vec<ToolAccess> = super::registry()
        .into_iter()
        .map(|tool| tool.access(&who))
        .collect();
    let scrub = Scrub::masking_phones();
    Ok(Answer::new(Scope::without_batch(&who))
        .section("staff", staff(&who, scrub))
        .section("key", key(&who, scrub))
        .section("today", who.today)
        .section("time_zone", TIME_ZONE)
        .section("tools", tools)
        .finish(ctx))
}

fn staff(who: &WhoAmI, scrub: Scrub) -> Staff {
    Staff {
        name: scrub.text_cut(&who.name, NAME_CHARS),
        role: scrub.text_cut(&who.role, NAME_CHARS),
        role_name: who
            .role_name
            .as_deref()
            .map(|name| scrub.text_cut(name, NAME_CHARS)),
        admin: who.admin,
        mentoring: who.mentoring,
        // A role has a few dozen permissions at most; the limits only bound a broken reply.
        permissions: who
            .permissions
            .iter()
            .take(200)
            .map(|permission| scrub.text_cut(permission, 60))
            .collect(),
    }
}

fn key(who: &WhoAmI, scrub: Scrub) -> Key<'_> {
    Key {
        // A label is free text someone typed when the key was made.
        label: who
            .key_label
            .as_deref()
            .map(|label| scrub.text_cut(label, NAME_CHARS)),
        scope: &who.key_scope,
        // False for the dashboard's assistant, and for a key an operator let prepare changes.
        read_only: who.read_only,
        expires_at: who.key_expires_at.as_deref(),
        expires_in_days: who
            .key_expires_at
            .as_deref()
            .and_then(Day::of_instant)
            .map(|expires| who.today.days_until(expires)),
    }
}
