/** An intern's Slack status on the admin Slack page, in the server's "needs action first" order. */
export const SLACK_STATUSES = ["should_deactivate", "not_in_slack", "deactivated", "in_slack"];

export const SLACK_STATUS_LABELS = {
  should_deactivate: "Internship ended · still in Slack",
  not_in_slack: "Not in Slack yet",
  in_slack: "In Slack",
  deactivated: "Deactivated in Slack",
};

/** Shorter names for the status filter. */
export const SLACK_STATUS_TABS = {
  should_deactivate: "Ended · still in Slack",
  not_in_slack: "Not in Slack yet",
  in_slack: "In Slack",
  deactivated: "Deactivated",
};

export const SLACK_STATUS_HELP = {
  should_deactivate: "Their internship has ended but their Slack account is still active. Deactivate it in Slack admin: on the Pro plan Slack doesn’t let the portal do it.",
  not_in_slack: "Still interning, but no Slack account is linked to them yet. Send them the workspace invite link.",
  in_slack: "In the Olentra Slack workspace and linked to their application.",
  deactivated: "Their Slack account is deactivated.",
};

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
 * Who an access rule is for, in words: "Software Engineer Intern · Full-time · Batch 2", or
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
  const parts = [either(roles), schedule, either(batches)].filter(Boolean);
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
      access.waiting ? `${access.waiting} waiting for the next sync` : "",
    ].filter(Boolean);
    if (parts.length) text += ` Channels and groups: ${parts.join(", ")}.`;
    if (access.paused) text += ` Removals are paused: ${slackCount(access.paused, "person", "people")} would be taken out at once. Check the access rules, then apply them.`;
  }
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
