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
