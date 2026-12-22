/**
 * Intern portal activity, browser side: when a portal tab counts as active or idle, and how staff
 * views word and export what the realtime server records. Nothing here touches the DOM, so it is
 * tested with plain Node.
 */

/** A tab is idle after 5 minutes without mouse, keyboard, scroll or touch, or at once when hidden. */
export const IDLE_AFTER_MS = 5 * 60_000;
/** An unchanged state is repeated this often, so the server knows the tab is still there. */
export const HEARTBEAT_MS = 60_000;
/** How often the portal checks for idleness and heartbeats. */
export const PRESENCE_CHECK_MS = 15_000;
/** Input that counts as someone using the portal. Listened to passively; nothing about it is sent. */
export const PRESENCE_INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "scroll", "touchstart", "focus"];
export const IST = "Asia/Kolkata";

/**
 * Decides what a portal tab reports. `send({ state, path })` is called when the state or page
 * changes and every `heartbeatMs` while unchanged. `input()` is cheap while active, so it can be
 * called for every pointer move.
 */
export function createPresenceReporter({ send, now = Date.now, idleMs = IDLE_AFTER_MS, heartbeatMs = HEARTBEAT_MS }) {
  let path = null, visible = true, lastInputAt = now(), lastKey = "", lastSentAt = 0, stopped = false, current = "active";
  const compute = () => (visible && now() - lastInputAt < idleMs ? "active" : "idle");
  function report(force = false) {
    if (stopped || !path) return false;
    current = compute();
    const key = `${current}|${path}`;
    if (!force && key === lastKey && now() - lastSentAt < heartbeatMs) return false;
    lastKey = key;
    lastSentAt = now();
    send({ state: current, path });
    return true;
  }
  return {
    /** The page the tab shows (navigating counts as input). */
    setPath(next) { path = typeof next === "string" && next ? next : null; lastInputAt = now(); return report(); },
    setVisible(next) { visible = Boolean(next); if (visible) lastInputAt = now(); return report(); },
    input() {
      lastInputAt = now();
      return current === "idle" ? report() : false;
    },
    /** Run every few seconds: notices the idle threshold and sends the heartbeat. */
    tick() { return report(); },
    /** Sends the current state again (e.g. after the connection came back). */
    resend() { return report(true); },
    state: () => compute(),
    stop() { stopped = true; },
  };
}

/** "under a minute", "45 min", "1 h 05 min", "12 h". */
export function formatDuration(ms) {
  const minutes = Math.floor(Math.max(0, Number(ms) || 0) / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest ? `${hours} h ${String(rest).padStart(2, "0")} min` : `${hours} h`;
}

/** A compact duration for tight table cells: "45m", "1h 05m", "—" for nothing. */
export function shortDuration(ms) {
  const minutes = Math.floor(Math.max(0, Number(ms) || 0) / 60_000);
  if (!minutes) return Number(ms) > 0 ? "<1m" : "—";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest ? `${hours}h ${String(rest).padStart(2, "0")}m` : `${hours}h`;
}

/** "just now", "4 min ago", "2 h ago", "3 days ago". */
export function timeAgo(value, now = Date.now()) {
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return "—";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** Clock time in IST, e.g. "10:42 am". */
export function istTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: IST });
}

/** Date and time in IST, e.g. "2 Dec, 10:42 am". */
export function istDateTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: IST });
}

/** The IST calendar day of a moment, as YYYY-MM-DD. */
export function istDay(value = Date.now()) {
  return new Date(new Date(value).getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** The day `days` after (or before) a YYYY-MM-DD day. */
export function shiftDay(day, days) {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** "Wed 2 Dec" for a YYYY-MM-DD day. */
export function dayLabel(day, { weekday = true } = {}) {
  const date = new Date(`${day}T12:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString("en-IN", { ...(weekday ? { weekday: "short" } : {}), day: "numeric", month: "short", timeZone: "UTC" });
}

/** The activity log's filter groups, as the server names them. */
export const KIND_FILTERS = [
  { id: "signin", label: "Sign-ins" },
  { id: "sessions", label: "Online & offline" },
  { id: "pages", label: "Pages" },
  { id: "actions", label: "Actions" },
  { id: "idle", label: "Idle & back" },
];
export const DEFAULT_KINDS = ["signin", "sessions", "pages", "actions"];
const KIND_OF = { signin: "signin", online: "sessions", offline: "sessions", page: "pages", action: "actions", idle: "idle", active: "idle" };
/** Whether a pushed event belongs to the chosen filter groups. */
export const eventMatchesKinds = (event, kinds) => kinds.includes(KIND_OF[event?.kind] || "");

/** Whether a live row or feed entry is in the chosen batch ("all": any) and schedule. One that doesn't say is kept. */
export function inLiveScope(row, { batch = "all", schedule = "all" } = {}) {
  return (batch === "all" || row.batch == null || row.batch === batch) && (schedule === "all" || row.schedule == null || row.schedule === schedule);
}

const programName = (programs, programId) => (programs || []).find(program => program.id === programId)?.name || programId || "";
const minutes = ms => Math.round((Number(ms) || 0) / 60_000);

/** CSV of activity log entries (times in IST; minutes as numbers for spreadsheets). */
export function activityEventCsv(items, programs = []) {
  return {
    headers: ["Date (IST)", "Time (IST)", "Intern", "Application ID", "Role", "Type", "What happened", "Page", "Session length (min)"],
    rows: (items || []).map(item => [
      istDay(item.at), istTime(item.at), item.name || "", item.applicationId || "", programName(programs, item.programId), item.kind || "",
      item.label || "", item.page?.path || "", item.durationMs != null ? minutes(item.durationMs) : "",
    ]),
  };
}

/** CSV of each intern's totals over a range. */
export function activitySummaryCsv(interns, programs = []) {
  return {
    headers: ["Intern", "Application ID", "Role", "Days in portal", "Time in portal (min)", "Active (min)", "Idle (min)", "Sessions", "Average session (min)", "Pages opened", "Actions", "Last seen (IST)"],
    rows: (interns || []).map(person => [
      person.name || "", person.applicationId || "", programName(programs, person.programId), person.daysActive ?? 0, minutes(person.onlineMs), minutes(person.activeMs), minutes(person.idleMs),
      person.sessions ?? 0, minutes(person.averageSessionMs), person.pageViews ?? 0, person.actions ?? 0, person.lastSeenAt ? `${istDay(person.lastSeenAt)} ${istTime(person.lastSeenAt)}` : "",
    ]),
  };
}

/** Merges pushed log entries into a list, newest first, without duplicates, keeping at most `limit`. */
export function mergeEvents(current, incoming, limit = 100) {
  const seen = new Set();
  return [...(incoming || []), ...(current || [])]
    .filter(item => item?.id && !seen.has(item.id) && seen.add(item.id))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(b.id).localeCompare(String(a.id)))
    .slice(0, limit);
}
