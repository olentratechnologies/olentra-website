/**
 * One applicant's page (/intern/dashboard/applications/[id]), worked out without React so it is
 * tested with plain Node (apps/web/scripts/intern-applicant-model.test.mjs): the stage tracker,
 * which tabs a staff member sees, which statuses they may pick, the history-and-emails timeline,
 * and previous/next navigation through the list they came from.
 */

export const APPLICATION_STATUSES = ["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Rejected", "Declined", "Withdrawn"];
/** Statuses a reviewer (not only an admin) may move an application between. */
export const REVIEWABLE = ["Applied", "Under Review", "Shortlisted"];
export const STAGES = [
  { id: "Applied", label: "Applied" },
  { id: "Under Review", label: "Under review" },
  { id: "Shortlisted", label: "Shortlisted" },
  { id: "Selected", label: "Selected" },
  { id: "Joined", label: "Joined" },
];
const CLOSED = { Rejected: "Not selected", Declined: "Declined the offer", Withdrawn: "Withdrew" };

/**
 * Where an application is: { index, closed, closedLabel, reached } where `reached` is the last stage
 * it got to. Closed applications keep the furthest stage their history shows.
 */
export function stageOf(status, history = []) {
  const index = STAGES.findIndex((stage) => stage.id === status);
  if (index >= 0) return { index, closed: false, closedLabel: "", reached: index };
  const titles = (Array.isArray(history) ? history : []).map((event) => String(event?.title || ""));
  const reached = STAGES.reduce((furthest, stage, stageIndex) => (titles.some((title) => title.includes(stage.id)) ? stageIndex : furthest), 0);
  return { index: -1, closed: Boolean(CLOSED[status]), closedLabel: CLOSED[status] || status || "", reached };
}

/** Whether a status can be chosen in the status picker (mirrors the server's rules). */
export function statusDisabled(value, current, isAdmin) {
  return (!isAdmin && !REVIEWABLE.includes(value) && value !== current)
    || (value === "Joined" && current !== "Joined")
    || (current === "Joined" && value !== "Joined");
}
/**
 * Approve (→ Selected) and decline (→ Rejected) are final decisions, which the server allows only
 * for admins; they're offered while the decision is still open.
 */
export const canQuickDecide = (status, isAdmin = false) => Boolean(isAdmin) && REVIEWABLE.includes(status);

/** The tabs a staff member sees, in order. */
export function applicantTabs({ canReview = false, isAdmin = false, canMessage = false, canProjects = false, canTasks = false, notes = 0 } = {}) {
  return [
    { id: "overview", label: "Overview" },
    (canReview || isAdmin || canMessage) && { id: "decision", label: "Decision & workflow" },
    { id: "notes", label: "Notes", count: notes || undefined },
    (canProjects || canTasks) && { id: "projects", label: "Projects & tasks" },
    { id: "activity", label: "Activity" },
    isAdmin && { id: "admin", label: "Account" },
  ].filter(Boolean);
}
/** The tab from ?tab=, if this staff member has it; the older "application" tab maps to Decision. */
export function readTab(search, tabs) {
  const wanted = new URLSearchParams(search).get("tab");
  const id = wanted === "application" ? "decision" : wanted;
  return tabs.some((tab) => tab.id === id) ? id : tabs[0]?.id || "overview";
}

/**
 * Status changes and emails on one timeline, oldest first. `current` is the index of the latest
 * status change (emails never become "current").
 */
export function timeline(history = [], emails = []) {
  const events = [
    ...(Array.isArray(history) ? history : []).map((event) => ({ ...event, kind: "status" })),
    ...(Array.isArray(emails) ? emails : []).map((email) => ({
      id: email.id, kind: "email", date: email.at, failed: email.status === "failed",
      title: email.status === "failed" ? `Email failed: ${email.label}` : `Email sent: ${email.label}`,
      detail: email.status === "failed" ? `To ${email.to}. Not delivered after several attempts${email.error ? ` (${email.error})` : ""}.` : `To ${email.to}`,
    })),
  ].sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));
  return { events, current: events.map((event) => event.kind).lastIndexOf("status") };
}

export const BROWSE_KEY = "olentra.intern.applications.browse.v1";
/** Previous/next applicant in the list the staff member came from: { prev, next, position, total, href } or null. */
export function neighbours(browse, id) {
  const ids = Array.isArray(browse?.ids) ? browse.ids : [];
  const index = ids.indexOf(id);
  if (index < 0) return null;
  return { prev: ids[index - 1] || null, next: ids[index + 1] || null, position: index + 1, total: ids.length, href: typeof browse.href === "string" && browse.href.startsWith("/intern/dashboard/applications") ? browse.href : "/intern/dashboard/applications" };
}

/** A safe http(s) link from what an applicant typed, or null. */
export function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
/** The application's link field is a GitHub profile only when it points at github.com. */
export function isGithub(value) {
  try { return new URL(value).hostname.replace(/^www\./, "") === "github.com"; } catch { return false; }
}
