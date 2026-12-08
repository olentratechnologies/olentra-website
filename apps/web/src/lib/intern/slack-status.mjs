import { formatAccessDate } from "./repository-roles.mjs";

/** An intern's Slack status on the admin Slack page, in the server's "needs action first" order. */
export const SLACK_STATUSES = ["should_deactivate", "not_in_slack", "invited", "deactivated", "kept", "in_slack"];

export const SLACK_STATUS_LABELS = {
  should_deactivate: "Internship ended · still in Slack",
  not_in_slack: "Not in Slack yet",
  invited: "Invite sent",
  in_slack: "In Slack",
  deactivated: "Deactivated in Slack",
  kept: "Kept in Slack on purpose",
};

/** Shorter names for the status filter. */
export const SLACK_STATUS_TABS = {
  should_deactivate: "Ended · still in Slack",
  not_in_slack: "Not invited yet",
  invited: "Invite sent",
  in_slack: "In Slack",
  deactivated: "Deactivated",
  kept: "Kept on purpose",
};

export const SLACK_STATUS_HELP = {
  should_deactivate: "Their internship has ended but their Slack account is still active. Deactivate it in Slack admin: on the Pro plan Slack doesn’t let the portal do it.",
  not_in_slack: "Still interning, but no Slack account is linked to them yet, and they haven’t been emailed the invite link. Email it to them from here.",
  invited: "Still interning and not in Slack yet. The invite link was emailed to them; they show as In Slack once they join with that email.",
  in_slack: "In the Olentra Slack workspace and linked to their application.",
  deactivated: "Their Slack account is deactivated.",
  kept: "Their internship has ended, but they stay in Slack on purpose (hired, say), so they aren’t listed for deactivation. Channels and groups the portal added still go, unless a rule keeps them after the internship.",
};

/** Should be in Slack and isn't: these interns can be emailed the invite link. */
export const slackCanInvite = (row) => row?.status === "not_in_slack" || row?.status === "invited";
/** Has a linked, active Slack account: the Slack app can message them. */
export const slackCanMessage = (row) => Boolean(row?.slack && !row.slack.deactivated) && ["in_slack", "kept", "should_deactivate"].includes(row?.status);

const SLACK_ID = /^[A-Z0-9]{2,32}$/i;

/** A Slack member's name as people see it in Slack. */
export function slackMemberName(member) {
  return member?.name || member?.realName || "Slack member";
}

/** "Ashwin Ganesh · ashwin@example.org": the real name when it differs, and the email. */
export function slackMemberDetail(member) {
  const realName = member?.realName && member.realName !== member.name ? member.realName : "";
  return [realName, member?.email || "No email on their Slack profile"].filter(Boolean).join(" · ");
}

/** The message of a failed `{ ok: false, error }` command result. */
export function slackErrorText(result, fallback) {
  if (typeof result?.error === "string" && result.error) return result.error;
  return result?.error?.message || fallback;
}

/** The workspace address with a trailing slash, or null unless it is a plain https URL. */
export function slackWorkspaceUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  url.search = "";
  url.hash = "";
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}

/** "https://olentra.slack.com/team/U0123ABCD", the member's profile in Slack, or null. */
export function slackProfileUrl(workspaceUrl, userId) {
  const base = slackWorkspaceUrl(workspaceUrl);
  return base && typeof userId === "string" && SLACK_ID.test(userId) ? `${base}team/${userId}` : null;
}

/** Slack admin's member list, where admins deactivate accounts. */
export function slackAdminUrl(workspaceUrl) {
  const base = slackWorkspaceUrl(workspaceUrl);
  return base ? `${base}admin` : null;
}

function time(value) {
  const at = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(at) ? at : null;
}

/** "3 Dec, 10:42 am", or "" for no date. */
export function slackDateTime(value) {
  const at = time(value);
  return at === null ? "" : new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** "just now", "5 min ago", "3 h ago", or the date and time for anything older than a day. */
export function slackAgo(value, now = Date.now()) {
  const at = time(value);
  if (at === null) return "";
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return slackDateTime(value);
}

/** The line under the page title: "Synced with Slack 5 min ago". */
export function slackSyncedText(value, now = Date.now()) {
  const ago = slackAgo(value, now);
  if (!ago) return "Not synced with Slack yet";
  return `Synced with Slack ${ago}`;
}

/** "1 intern", "3 interns". */
export function slackCount(count, one, many = `${one}s`) {
  const number = Number(count) || 0;
  return `${number.toLocaleString("en-US")} ${number === 1 ? one : many}`;
}

/** "A", "A or B", "A, B or C" (or with "and"). */
function joined(words, last) {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} ${last} ${words[words.length - 1]}`;
}
const either = (words) => joined(words, "or");

const SCHEDULE_NAMES = { full_time: "Full-time", part_time: "Part-time" };

/**
 * Who an access rule is for, in words, widest first like the dashboard: "Batch 2 · Full-time ·
 * Software Engineer Intern", or
 * "Every intern" when it has no roles, schedules or batches. `options` is `slack.rules.list`'s.
 */
export function slackAudienceText(audience, options = {}) {
  const programIds = Array.isArray(audience?.programIds) ? audience.programIds : [];
  const schedules = Array.isArray(audience?.schedules) ? audience.schedules : [];
  const batches = Array.isArray(audience?.batches) ? audience.batches : [];
  const programs = Array.isArray(options?.programs) ? options.programs : [];
  const scheduleOptions = Array.isArray(options?.schedules) ? options.schedules : [];
  const roles = programIds.map((id) => programs.find((program) => program.id === id)?.name || id);
  // Both schedules mean the same as none: everyone.
  const schedule = schedules.length === 1 ? scheduleOptions.find((entry) => entry.id === schedules[0])?.label || SCHEDULE_NAMES[schedules[0]] || schedules[0] : "";
  const parts = [either(batches), schedule, either(roles)].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Every intern";
}

/** One intern's channel or group, as the Channels & groups dialog shows it. */
export const SLACK_ACCESS_STATUS_LABELS = {
  in: "In it",
  adding: "Being added (within a couple of minutes)",
  left: "Left · won’t be added back by itself",
  error: "Couldn’t add",
  removing: "Being removed",
  excluded: "Taken out by an admin",
  not_added: "Not added",
};

/** "#interns" or "@engineers" as the server names them. A bare ID means Slack doesn't list it any more. */
export function slackTargetLabel(kind, name) {
  const text = typeof name === "string" ? name : "";
  if (text.startsWith(kind === "usergroup" ? "@" : "#")) return text;
  return kind === "usergroup" ? "Unknown user group" : "Unknown channel";
}

/** "From the rule “Engineers”", "Added by hand", or both. */
export function slackReasonText(reasons) {
  const list = Array.isArray(reasons) ? reasons : [];
  const rules = [...new Set(list.filter((reason) => reason?.type === "rule").map((reason) => `“${reason.name || "A rule"}”`))];
  const manual = list.some((reason) => reason?.type === "manual");
  const parts = [];
  if (rules.length) parts.push(`From the ${rules.length === 1 ? "rule" : "rules"} ${joined(rules, "and")}`);
  if (manual) parts.push(parts.length ? "added by hand" : "Added by hand");
  return parts.join("; ");
}

/** Why an item is on an intern's list, or why it is leaving it. */
export function slackAccessWhy(item) {
  const reasons = slackReasonText(item?.reasons);
  if (reasons) return reasons;
  if (item?.byRule && (item.status === "excluded" || item.status === "removing")) return "An access rule includes it, but an admin took them out";
  if (item?.status === "in") return "Not from a rule: they were already in it";
  return "No rule includes it now";
}

/**
 * The Interns tab's "Channels & groups" column, from a `slack.list` item's `access`: null when there
 * is nothing to show, else parts like "2 of 3" and "1 waiting", each with a tone.
 */
export function slackAccessSummary(access) {
  const wanted = Number(access?.wanted) || 0;
  if (!wanted) return null;
  const done = Number(access.done) || 0, waiting = Number(access.waiting) || 0, problems = Number(access.problems) || 0;
  const left = Math.max(0, wanted - done - waiting - problems);
  const parts = [{ text: `${done} of ${wanted}`, tone: done === wanted ? "ok" : "plain" }];
  if (waiting) parts.push({ text: `${waiting} waiting`, tone: "waiting" });
  if (problems) parts.push({ text: `${problems} couldn’t be added`, tone: "warning" });
  const details = [
    waiting ? `${waiting} still to be added` : "",
    problems ? `${problems} couldn’t be added` : "",
    left ? `left ${left} by themselves` : "",
  ].filter(Boolean);
  return {
    parts,
    text: parts.map((part) => part.text).join(" · "),
    title: `In ${done} of the ${slackCount(wanted, "channel or group", "channels and groups")} they should be in${details.length ? `; ${details.join(", ")}` : ""}.`,
  };
}

/** The toast after Sync now, including what changed in channels and groups. */
export function slackSyncText(result) {
  const members = Number(result?.members) || 0, linked = Number(result?.linked) || 0;
  let text = `Synced with Slack: ${slackCount(members, "member")} in the workspace${linked ? `, ${linked} newly matched by email` : ""}.`;
  const access = result?.access;
  if (access) {
    const parts = [
      access.added ? `${access.added} added` : "",
      access.removed ? `${access.removed} taken out` : "",
      access.errors ? `${access.errors} failed` : "",
      access.waiting ? `${slackCount(access.waiting, "addition")} waiting for the next sync` : "",
      access.removalsWaiting ? `${slackCount(access.removalsWaiting, "removal")} waiting for the next sync` : "",
    ].filter(Boolean);
    if (parts.length) text += ` Channels and groups: ${parts.join(", ")}.`;
    if (access.paused) text += ` Removals are paused: ${slackCount(access.paused, "person", "people")} would be taken out at once. Check the access rules, then apply them.`;
  }
  const messages = result?.messages;
  if (messages) {
    const parts = [
      messages.sent ? `${messages.sent} sent` : "",
      messages.failed ? `${messages.failed} failed` : "",
      messages.welcomed ? `${slackCount(messages.welcomed, "welcome")} sent` : "",
      messages.farewells ? `${slackCount(messages.farewells, "farewell")} sent` : "",
    ].filter(Boolean);
    if (parts.length) text += ` Messages: ${parts.join(", ")}.`;
  }
  const invited = Number(result?.invited) || 0;
  if (invited) text += ` Emailing the invite link to ${slackCount(invited, "intern")} who ${invited === 1 ? "isn’t" : "aren’t"} in Slack yet.`;
  return text;
}

/** The name Slack gives a new channel ("Batch 3 Interns" → "batch-3-interns"), as the server makes it. */
export function slackChannelName(value) {
  return String(typeof value === "string" ? value : "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "").replace(/-{2,}/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

/** A user group's @handle without the @ ("@Batch 3" → "batch-3"), as the server makes it. */
export function slackGroupHandle(value) {
  return String(typeof value === "string" ? value : "").trim().replace(/^@/, "").toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9._-]/g, "").slice(0, 21);
}

// ---- Invites: the workspace invite link, invite emails and the intern's own Slack card ----

/** A workspace invite link, as Slack's "Copy invite link" gives it (the server checks the same). */
const INVITE_LINK = /^https:\/\/join\.slack\.com\/t\/[A-Za-z0-9-]+\/shared_invite\/[A-Za-z0-9_~.-]+\/?$/;
export const SLACK_INVITE_LINK_HELP = "Paste the invite link from Slack. It starts with https://join.slack.com/t/ and contains /shared_invite/.";
/** At most this many invite emails per request; bigger selections are sent in turns. */
export const SLACK_INVITE_BATCH = 50;
/** Slack's invite links last 30 days unless changed in Slack. */
export const SLACK_LINK_DAYS = 30;

export const slackInviteLinkValid = (value) => typeof value === "string" && INVITE_LINK.test(value.trim());

/** Today's date ("2026-12-03") in India time, which the server counts invite-link days in. */
export function slackToday(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

/** "2026-12-03" plus 30 days: "2027-01-02" ("" for a bad date). */
export function slackAddDays(day, days) {
  const at = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  return Number.isFinite(at) ? new Date(at + days * 86_400_000).toISOString().slice(0, 10) : "";
}

/**
 * The invite link's state for the Setup tab, from `slack.overview`'s `invite`: a tone (ok, warn,
 * danger, off), a short label and a sentence. The link works through its expiry date.
 */
export function slackLinkStatus(invite) {
  const day = formatAccessDate(invite?.expiresOn), left = Number(invite?.daysLeft);
  const known = invite?.daysLeft !== null && invite?.daysLeft !== undefined && Number.isFinite(left);
  if (invite?.status === "valid") return { tone: "ok", label: "Working", day, text: `Works until ${day}${known ? ` (${slackCount(left, "day")} left)` : ""}.` };
  if (invite?.status === "expiring") {
    const label = known && left <= 0 ? "Last day today" : known && left === 1 ? "Last day tomorrow" : known ? `Stops in ${slackCount(left, "day")}` : "Stops soon";
    return { tone: "warn", label, day, text: `Stops working after ${day}. Create a new link in Slack soon and paste it here.` };
  }
  if (invite?.status === "expired") return { tone: "danger", label: "Expired", day, text: `Stopped working after ${day}. Create a new link in Slack and paste it here. Invite emails wait until then.` };
  return { tone: "off", label: "Not set", day: "", text: "No invite link yet. Invite emails can’t go out until you add one." };
}

/** Why invite emails can't be sent right now ("" when they can), from `slack.overview`'s `invite`. */
export function slackInviteBlock(invite) {
  if (!invite) return "";
  if (invite.emailEnabled === false) return "This server can’t send email, so invites can’t be emailed from here.";
  if (invite.status === "missing") return "Add the workspace invite link on the Setup tab first.";
  if (invite.status === "expired") return "The invite link has expired. Paste a new one on the Setup tab.";
  return "";
}

/** "Emailed 2 Dec · 2× · automatic": a `slack.list` item's last invite email, or "". */
export function slackInviteText(invite) {
  if (!invite) return "";
  const at = time(invite.sentAt), count = Math.max(1, Math.floor(Number(invite.count)) || 1);
  return [
    at === null ? "Emailed" : `Emailed ${new Date(at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`,
    count > 1 ? `${count}×` : "",
    invite.auto ? "automatic" : "",
  ].filter(Boolean).join(" · ");
}

/** Why `slack.invite.send` skipped someone, in words that follow a number ("2 already in Slack"). */
export const SLACK_INVITE_SKIP_REASONS = {
  in_slack: "already in Slack",
  just_sent: "sent one in the last 10 minutes",
  not_interning: "no longer interning",
  no_email: "with no email address",
  not_found: "not found",
};

/** The toast after emailing invites: how many go out, and who was skipped and why. */
export function slackInviteResultText(result) {
  const queued = Number(result?.queued) || 0;
  const skipped = Array.isArray(result?.skipped) ? result.skipped : [];
  let text = queued ? `Emailing the Slack invite to ${slackCount(queued, "intern")}.` : "No Slack invites were sent.";
  if (skipped.length) {
    const reasons = new Map();
    for (const entry of skipped) reasons.set(entry?.reason, (reasons.get(entry?.reason) || 0) + 1);
    text += ` Skipped ${skipped.length}: ${[...reasons].map(([reason, count]) => `${count} ${SLACK_INVITE_SKIP_REASONS[reason] || "couldn’t be invited"}`).join(", ")}.`;
  }
  return text;
}

/** Interns to paste into Slack's Invite people box: should be in Slack and aren't, one per email, by name. */
export function slackInviteeRows(rows) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => slackCanInvite(row) && row.email && !seen.has(row.email) && seen.add(row.email))
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
}

/** A channel link for the intern's portal: only https links into their own workspace. */
function channelUrl(workspaceUrl, value) {
  if (!workspaceUrl || typeof value !== "string") return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  return url.protocol === "https:" && !url.username && !url.password && url.href.startsWith(workspaceUrl) ? url.href : null;
}

/**
 * What the intern's portal shows about Slack, from their snapshot's `slackIntegration` (their own
 * data only): null for nothing, `join` with the invite link, `waiting` while an invite is on its
 * way, or `member` with their channels. Links are used only when they are what the server sends.
 */
export function slackPortalView(integration) {
  if (!integration?.enabled) return null;
  if (integration.status === "in_slack") {
    const workspaceUrl = slackWorkspaceUrl(integration.workspaceUrl);
    const channels = (Array.isArray(integration.channels) ? integration.channels : [])
      .filter((channel) => typeof channel?.name === "string" && channel.name)
      .map((channel) => ({ name: channel.name, url: channelUrl(workspaceUrl, channel.url) }));
    return { kind: "member", name: typeof integration.name === "string" ? integration.name : "", workspaceUrl, channels };
  }
  if (integration.status === "not_in_slack") {
    if (!slackInviteLinkValid(integration.inviteUrl)) return { kind: "waiting" };
    const expiresOn = typeof integration.expiresOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(integration.expiresOn) ? integration.expiresOn : null;
    return { kind: "join", inviteUrl: integration.inviteUrl.trim(), expiresOn, expiresText: formatAccessDate(expiresOn) };
  }
  return null;
}

// ---- Messages from the Slack app, and offboarding ----

/** Messages and welcome or farewell texts are cut at this many characters by the server. */
export const SLACK_MESSAGE_MAX = 3000;
/** People in one message. */
export const SLACK_MESSAGE_MAX_RECIPIENTS = 200;
export const SLACK_MESSAGE_PLACEHOLDERS = ["firstName", "fullName", "channels"];

/** {names} in a text that the server doesn't fill (it refuses the text). */
export function slackUnknownPlaceholders(value) {
  const names = [...String(typeof value === "string" ? value : "").matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  return [...new Set(names.filter((name) => !SLACK_MESSAGE_PLACEHOLDERS.includes(name)))];
}

/** Whether a text uses {firstName}, {fullName} or {channels} (refused in a channel post). */
export const slackUsesPlaceholders = (value) => /\{(firstName|fullName|channels)\}/.test(String(typeof value === "string" ? value : ""));

/**
 * Why a message can't be sent as typed ("" when it can), with the server's rules: not empty, at most
 * 3000 characters, only known {placeholders}, and none at all in a channel post.
 */
export function slackMessageProblem(value, { channel = false, label = "message" } = {}) {
  const text = String(typeof value === "string" ? value : "").replace(/\r\n/g, "\n").trim();
  if (!text) return `Write the ${label}.`;
  if (text.length > SLACK_MESSAGE_MAX) return `Keep the ${label} under ${SLACK_MESSAGE_MAX.toLocaleString("en-US")} characters.`;
  const unknown = slackUnknownPlaceholders(text);
  if (unknown.length) return `{${unknown[0]}} isn’t available. Use {firstName}, {fullName} or {channels}.`;
  if (channel && slackUsesPlaceholders(text)) return "{firstName}, {fullName} and {channels} only work in messages to people, not in a channel post.";
  return "";
}

/** How a text reads for one person, filled like the server does it ("there" and "your team’s channels" when unknown). */
export function slackFillMessage(template, { name = "", channels = [] } = {}) {
  const fullName = String(name || "").trim() || "there";
  const values = { firstName: fullName.split(/\s+/)[0] || fullName, fullName, channels: channels.length ? channels.join(", ") : "your team’s channels" };
  return String(typeof template === "string" ? template : "").replace(/\{(firstName|fullName|channels)\}/g, (_, key) => values[key]);
}

/** A recipient's state in one message. */
export const SLACK_RECIPIENT_STATUS_LABELS = { pending: "Waiting", sent: "Sent", failed: "Failed", skipped: "Skipped" };
/** Why someone chosen for a message was skipped. */
export const SLACK_RECIPIENT_REASONS = {
  not_found: "Not found",
  not_in_slack: "Not in Slack, or their account is deactivated",
  duplicate: "Same Slack account as someone else on the list (they get it once)",
};

/** "12 sent · 1 failed · 2 waiting · 1 skipped" for a message to people; "Posted", "Posting…" or "Couldn’t post" for a channel. */
export function slackMessageCountsText(message) {
  const counts = message?.counts || {};
  if (message?.kind === "channel") return message.status === "sending" ? "Posting…" : counts.failed || message.error ? "Couldn’t post" : "Posted";
  const parts = [
    `${Number(counts.sent) || 0} sent`,
    counts.failed ? `${counts.failed} failed` : "",
    counts.pending ? `${counts.pending} waiting` : "",
    counts.skipped ? `${counts.skipped} skipped` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

/** A message's overall state: sending, failed (all or some), or sent. */
export function slackMessageState(message) {
  if (message?.status === "sending") return { tone: "waiting", label: message.kind === "channel" ? "Posting" : "Sending" };
  const counts = message?.counts || {};
  if (message?.kind === "channel") return counts.failed || message?.error ? { tone: "danger", label: "Failed" } : { tone: "ok", label: "Posted" };
  if (counts.failed && !counts.sent) return { tone: "danger", label: "Failed" };
  if (counts.failed) return { tone: "warn", label: "Some failed" };
  return { tone: "ok", label: "Sent" };
}

/** The toast after sending: who it goes to, and who was skipped. */
export function slackMessageSentText(result) {
  if (result?.kind === "channel") return `Posting in ${result.channel || "the channel"} within a few seconds.`;
  const counts = result?.counts || {};
  const going = (Number(counts.pending) || 0) + (Number(counts.sent) || 0);
  const skipped = Number(counts.skipped) || 0;
  return `Sending to ${slackCount(going, "person", "people")} in Slack within a few seconds.${skipped ? ` Skipped ${slackCount(skipped, "person", "people")} who ${skipped === 1 ? "isn’t" : "aren’t"} in Slack or came up twice.` : ""}`;
}

/** The unlink toast: what the next sync takes back from the account. */
export function slackUnlinkText(result, { name, account }) {
  const removals = Number(result?.removals) || 0;
  const base = `Unlinked ${name} from the Slack account ${account}.`;
  return removals ? `${base} The next sync takes that account out of the ${slackCount(removals, "channel or group", "channels and groups")} the portal added.` : base;
}
