/**
 * The staff Interns page (/intern/dashboard/interns), worked out without React so it is tested
 * with plain Node (apps/web/scripts/intern-interns-model.test.mjs): row shape, internship
 * timeline, the list's URL state, which actions a staff member gets, and CSV rows.
 */
import { civilDay, daysFrom } from "./overview-model.mjs";

export const INTERN_TABS = ["all", "active", "paused", "completed", "dropped"];
export const TAB_LABELS = { all: "All", active: "Active", paused: "Paused", completed: "Completed", dropped: "Dropped" };
// aiScore (résumé score) sorts only for staff who may see intern profiles; others get the default.
export const SORT_FIELDS = ["name", "program", "batch", "project", "status", "joinedOn", "aiScore"];
export const PAGE_SIZES = [10, 25, 50, 100];
// The batch comes from the top-bar picker (?batch= belongs to it), not from this list's own state.
export const DEFAULT_STATE = Object.freeze({ status: "all", search: "", track: "all", sort: "name", dir: "asc", page: 1, size: 25 });

const list = (value) => (Array.isArray(value) ? value : []);

/** One `intern.list` item, flattened: the application's person fields on top of the intern record. */
export function shapeIntern(item = {}) {
  const application = item.application || {};
  return {
    ...application,
    ...item,
    id: item.id,
    applicationId: item.applicationId || application.id,
    name: application.name || item.name || "Intern",
    email: application.email || item.email || "",
    programId: application.programId || item.programId || "",
    program: application.program || item.program || "",
    schedule: application.schedule || item.schedule || "",
    initials: application.initials || item.initials || "",
    avatarColor: application.avatarColor || item.avatarColor || "",
    projects: list(item.projects),
  };
}

/**
 * Where an intern is in their internship, by India-time calendar day:
 *  { state: "upcoming" | "running" | "ending" | "ended" | "unknown", day, total, percent, label, tone }
 * "ending" is the last 3 days of a running internship.
 */
export function internTimeline(intern, now = Date.now()) {
  const start = intern?.startOn || intern?.joinedOn || null, end = intern?.endOn || null;
  const status = intern?.status;
  const short = (day) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  if (!start) return { state: "unknown", day: null, total: null, percent: 0, label: "No start date", tone: "neutral" };
  const fromStart = daysFrom(now, start); // negative once started
  // The day someone dropped out isn't recorded, so a dropped internship shows no end date or bar.
  if (status === "Dropped") return { state: "ended", day: null, total: null, percent: 0, label: "Left before finishing", tone: "danger" };
  if (fromStart > 0) return { state: "upcoming", day: 0, total: end ? daysBetween(start, end) + 1 : null, percent: 0, label: fromStart === 1 ? "Starts tomorrow" : `Starts in ${fromStart} days`, tone: "blue" };
  if (!end) return { state: "running", day: -fromStart + 1, total: null, percent: 0, label: `Day ${-fromStart + 1}`, tone: "blue" };
  const total = daysBetween(start, end) + 1;
  const toEnd = daysFrom(now, end);
  if (status === "Completed" || toEnd < 0) {
    // Finishing early is recorded as completedOn; never show an end date that hasn't come yet.
    const finished = typeof intern.completedOn === "string" ? intern.completedOn.slice(0, 10) : toEnd < 0 ? end : null;
    return { state: "ended", day: total, total, percent: 100, label: finished ? `Ended ${short(finished)}` : "Completed", tone: "green" };
  }
  const day = Math.min(total, -fromStart + 1);
  const percent = Math.round((day / total) * 100);
  if (toEnd <= 3) return { state: "ending", day, total, percent, label: toEnd === 0 ? "Last day today" : `Ends in ${toEnd} ${toEnd === 1 ? "day" : "days"}`, tone: "warning" };
  return { state: "running", day, total, percent, label: `Day ${day} of ${total}`, tone: status === "Paused" ? "neutral" : "blue" };
}
function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** The list's state from the address bar (?status=&q=&track=&sort=&dir=&page=&size=), with bad values dropped. */
export function readListState(search = "") {
  const params = new URLSearchParams(search);
  const status = String(params.get("status") || "").toLowerCase();
  const sort = params.get("sort");
  const size = Number(params.get("size"));
  const page = Math.trunc(Number(params.get("page")));
  return {
    status: INTERN_TABS.includes(status) ? status : DEFAULT_STATE.status,
    search: (params.get("q") || "").slice(0, 120),
    track: params.get("track") || DEFAULT_STATE.track,
    sort: SORT_FIELDS.includes(sort) ? sort : DEFAULT_STATE.sort,
    dir: params.get("dir") === "desc" ? "desc" : "asc",
    page: page >= 1 ? page : 1,
    size: PAGE_SIZES.includes(size) ? size : DEFAULT_STATE.size,
  };
}
/**
 * The address-bar query for a list state, keeping unrelated parameters (such as ?schedule= and ?batch=) and
 * leaving defaults out so links stay short.
 */
export function writeListState(state, current = "") {
  const params = new URLSearchParams(current);
  const set = (key, value, fallback) => { if (value === undefined || value === null || value === "" || value === fallback) params.delete(key); else params.set(key, String(value)); };
  set("status", state.status, DEFAULT_STATE.status);
  set("q", state.search?.trim(), "");
  set("track", state.track, DEFAULT_STATE.track);
  set("sort", state.sort, DEFAULT_STATE.sort);
  set("dir", state.dir, DEFAULT_STATE.dir);
  set("page", state.page, 1);
  set("size", state.size, DEFAULT_STATE.size);
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** The removable chips for the filters in use. */
export function filterChips(state, programs = []) {
  const chips = [];
  if (state.search?.trim()) chips.push({ key: "search", label: `“${state.search.trim()}”` });
  if (state.track && state.track !== "all") chips.push({ key: "track", label: programs.find((program) => program.id === state.track)?.name || state.track });
  return chips;
}

/** "Showing 26–50 of 112". */
export function pageSummary({ page, size, total }) {
  if (!total) return "No interns";
  const first = (page - 1) * size + 1, last = Math.min(total, page * size);
  return `Showing ${first.toLocaleString("en-US")}–${last.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;
}

/**
 * The actions a staff member can take on one intern, in menu order. Status changes are
 * admin-only and follow the existing rules: Completed and Paused can't be marked completed,
 * Completed can't be dropped, Dropped can be reactivated.
 */
export function rowActions(intern, { isAdmin = false, canApplications = false, canMessage = false, canStanding = false } = {}) {
  const actions = [];
  actions.push({ id: "details", label: "Quick view" });
  if (canApplications) actions.push({ id: "profile", label: "Open full profile" });
  if (canMessage) actions.push({ id: "message", label: "Message intern" });
  actions.push({ id: "checkins", label: "Check-ins" });
  if (canStanding) actions.push({ id: "standing", label: intern?.status === "Paused" ? "Resume or review standing" : "Warnings & standing" });
  if (isAdmin) {
    if (!["Completed", "Paused"].includes(intern?.status)) actions.push({ id: "complete", label: "Mark as completed", status: "Completed" });
    if (intern?.status === "Dropped") actions.push({ id: "reactivate", label: "Reactivate intern", status: "Active" });
    else if (intern?.status !== "Completed") actions.push({ id: "drop", label: "Mark as dropped", status: "Dropped", danger: true });
  }
  return actions;
}

export const CSV_HEADERS = ["Name", "Email", "Role", "Schedule", "Batch", "Start", "End", "Projects", "Mentor", "Status"];
/** CSV rows for interns (headers in CSV_HEADERS). */
export function csvRows(interns) {
  return list(interns).map((intern) => [
    intern.name, intern.email, intern.program, intern.schedule === "full_time" ? "Full-time" : intern.schedule === "part_time" ? "Part-time" : "",
    intern.batch || "", intern.startOn || intern.joinedOn || "", intern.endOn || "", list(intern.projects).map((project) => project.name).join("; "),
    intern.mentorName || "", intern.status || "",
  ]);
}

export { civilDay };
