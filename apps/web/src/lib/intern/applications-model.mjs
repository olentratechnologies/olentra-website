/**
 * The staff Applications page (/intern/dashboard/applications), worked out without React so it is
 * tested with plain Node (apps/web/scripts/intern-applications-model.test.mjs): the list's state and
 * its address-bar form, the request parameters, filter chips, saved views (in the format already
 * stored on the server) and status tiles.
 */
import { parseScheduleView, scheduleParams } from "./schedule-split.mjs";
import { batchParams, parseBatch } from "./batch-scope.mjs";

export const APP_STATUSES = ["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Rejected", "Declined", "Withdrawn"];
export const AI_RECOMMENDATIONS = ["Strongly recommended", "Recommended", "Maybe", "Not recommended", "Needs manual review"];
export const SORT_FIELDS = ["name", "program", "college", "appliedOn", "status", "score", "aiScore"];
export const PAGE_SIZES = [10, 25, 50, 100];
export const AI_REVIEW_STATUSES = { unreviewed: "Not queued", pending: "Pending", done: "Completed with score", manual: "Needs manual review" };
/** Public assignment filter: anyone who handed it in, hand-ins still to review, or the review's decision. */
export const ASSIGNMENT_FILTERS = { handed_in: "Handed in", to_review: "Handed in, not reviewed", Qualified: "Qualified", "Not qualified": "Not qualified", "On hold": "On hold" };

/**
 * Each piece of list state: its address-bar name, default and allowed values. The batch isn't one:
 * it comes from the top-bar picker, which owns ?batch=.
 */
const FIELDS = {
  status: { param: "status", fallback: "all", values: ["all", ...APP_STATUSES] },
  track: { param: "track", fallback: "all" },
  search: { param: "q", fallback: "" },
  sort: { param: "sort", fallback: "appliedOn", values: SORT_FIELDS },
  dir: { param: "dir", fallback: "desc", values: ["asc", "desc"] },
  page: { param: "page", fallback: 1, type: "page" },
  size: { param: "size", fallback: 25, type: "number", values: PAGE_SIZES },
  assignee: { param: "assignee", fallback: "all", values: ["all", "me", "unassigned"] },
  video: { param: "video", fallback: "all", values: ["all", "with", "without"] },
  skill: { param: "skill", fallback: "all" },
  bookmarked: { param: "starred", fallback: false, type: "bool" },
  aiRecommendation: { param: "ai", fallback: "all", values: ["all", ...AI_RECOMMENDATIONS] },
  assignment: { param: "assignment", fallback: "all", values: ["all", ...Object.keys(ASSIGNMENT_FILTERS)] },
  aiReviewStatus: { param: "aiStatus", fallback: "", values: ["", ...Object.keys(AI_REVIEW_STATUSES)] },
  aiResume: { param: "resume", fallback: "", values: ["", "with", "without"] },
  aiScoreMin: { param: "aiMin", fallback: "", type: "score" },
  aiScoreMax: { param: "aiMax", fallback: "", type: "score" },
  aiReviewedFrom: { param: "aiFrom", fallback: "", type: "date" },
  aiReviewedTo: { param: "aiTo", fallback: "", type: "date" },
  dateFrom: { param: "from", fallback: "", type: "date" },
  dateTo: { param: "to", fallback: "", type: "date" },
};
export const DEFAULT_STATE = Object.freeze(Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, field.fallback])));
export const AI_FILTER_KEYS = ["aiReviewStatus", "aiScoreMin", "aiScoreMax", "aiReviewedFrom", "aiReviewedTo", "aiResume"];

function parse(field, raw) {
  if (raw === null || raw === undefined) return field.fallback;
  const value = String(raw);
  if (field.type === "bool") return value === "1" || value === "true";
  if (field.type === "page") { const page = Math.trunc(Number(value)); return page >= 1 ? page : field.fallback; }
  if (field.type === "number") { const number = Number(value); return field.values.includes(number) ? number : field.fallback; }
  if (field.type === "date") return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : field.fallback;
  if (field.type === "score") { const number = Number(value); return value !== "" && Number.isFinite(number) && number >= 0 && number <= 10 ? value : field.fallback; }
  if (field.values) return field.values.includes(value) ? value : field.fallback;
  return value.slice(0, 120);
}

/** The list's state from the address bar, with unknown or bad values dropped. */
export function readListState(search = "") {
  const params = new URLSearchParams(search);
  return Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, parse(field, params.get(field.param))]));
}

/** The address-bar query for a state, keeping unrelated parameters (?schedule=, ?batch=…) and leaving defaults out. */
export function writeListState(state, current = "") {
  const params = new URLSearchParams(current);
  for (const [key, field] of Object.entries(FIELDS)) {
    const value = key === "search" ? String(state[key] ?? "").trim() : state[key];
    if (value === undefined || value === null || value === "" || value === field.fallback || (field.type === "bool" && !value)) params.delete(field.param);
    else params.set(field.param, field.type === "bool" ? "1" : String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** Parameters for `application.list` (without paging and sorting): the list's filters within the page's batch and schedule. */
export function listParams(state, view, search = state.search, batch = null) {
  return {
    ...Object.fromEntries(AI_FILTER_KEYS.map((key) => [key, state[key] || ""])),
    ...scheduleParams(view), ...batchParams(batch),
    search, status: state.status, programId: state.track, video: state.video, skill: state.skill,
    dateFrom: state.dateFrom, dateTo: state.dateTo,
    ...(state.assignee === "all" ? {} : { assignee: state.assignee }),
    ...(state.bookmarked ? { bookmarked: true } : {}),
    ...(state.aiRecommendation === "all" ? {} : { aiRecommendation: state.aiRecommendation }),
    ...(state.assignment === "all" ? {} : { assignment: state.assignment }),
  };
}

/** How many filters (beyond search and role) are in use. */
export function filterCount(state) {
  return Number(state.status !== "all") + Number(state.video !== "all") + Number(state.assignee !== "all")
    + Number(Boolean(state.bookmarked)) + Number(state.skill !== "all") + Number(state.aiRecommendation !== "all") + Number(state.assignment !== "all")
    + AI_FILTER_KEYS.filter((key) => state[key]).length + Number(Boolean(state.dateFrom)) + Number(Boolean(state.dateTo));
}

export const invalidDateRange = (state) => Boolean(state.dateFrom && state.dateTo && state.dateFrom > state.dateTo);

const shortDate = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
/** One removable chip per filter in use: { key, label, patch } where `patch` clears it. */
export function filterChips(state, { programs = [] } = {}) {
  const chips = [];
  const add = (key, label, patch) => chips.push({ key, label, patch });
  if (state.search?.trim()) add("search", `“${state.search.trim()}”`, { search: "" });
  if (state.track !== "all") add("track", programs.find((program) => program.id === state.track)?.name || state.track, { track: "all" });
  if (state.status !== "all") add("status", state.status, { status: "all" });
  if (state.skill !== "all") add("skill", `Skill: ${state.skill}`, { skill: "all" });
  if (state.assignee !== "all") add("assignee", state.assignee === "me" ? "Assigned to me" : "Unassigned", { assignee: "all" });
  if (state.bookmarked) add("bookmarked", "Bookmarked", { bookmarked: false });
  if (state.video !== "all") add("video", state.video === "with" ? "Has intro video" : "No intro video", { video: "all" });
  if (state.aiRecommendation !== "all") add("aiRecommendation", `AI: ${state.aiRecommendation}`, { aiRecommendation: "all" });
  if (state.assignment !== "all") add("assignment", `Assignment: ${ASSIGNMENT_FILTERS[state.assignment]}`, { assignment: "all" });
  if (state.aiReviewStatus) add("aiReviewStatus", `AI review: ${AI_REVIEW_STATUSES[state.aiReviewStatus]}`, { aiReviewStatus: "" });
  if (state.aiResume) add("aiResume", state.aiResume === "with" ? "Résumé attached" : "No résumé", { aiResume: "" });
  if (state.aiScoreMin || state.aiScoreMax) add("aiScore", `AI score ${state.aiScoreMin || "0"}–${state.aiScoreMax || "10"}`, { aiScoreMin: "", aiScoreMax: "" });
  if (state.aiReviewedFrom || state.aiReviewedTo) add("aiReviewed", `AI reviewed ${state.aiReviewedFrom ? shortDate(state.aiReviewedFrom) : "…"}–${state.aiReviewedTo ? shortDate(state.aiReviewedTo) : "…"}`, { aiReviewedFrom: "", aiReviewedTo: "" });
  if (state.dateFrom || state.dateTo) add("applied", `Applied ${state.dateFrom ? shortDate(state.dateFrom) : "…"}–${state.dateTo ? shortDate(state.dateTo) : "today"}`, { dateFrom: "", dateTo: "" });
  return chips;
}

/** Every filter back to its default (sorting, page size and paging stay). */
export function clearedFilters() {
  const keep = ["sort", "dir", "size"];
  return Object.fromEntries(Object.entries(DEFAULT_STATE).filter(([key]) => !keep.includes(key)));
}

/** A saved view's `filters`, in the format already stored on the server, with the batch and schedule it was saved in. */
export function viewFilters(state, { batch = "all", schedule = "all" } = {}) {
  return {
    search: state.search, status: state.status, programId: state.track, batch: parseBatch(batch) || "all", schedule: parseScheduleView(schedule) || "all", video: state.video, skill: state.skill,
    dateFrom: state.dateFrom, dateTo: state.dateTo, assignee: state.assignee, bookmarked: Boolean(state.bookmarked), aiRecommendation: state.aiRecommendation, assignment: state.assignment,
    ...Object.fromEntries(AI_FILTER_KEYS.map((key) => [key, state[key] || ""])), sortKey: state.sort, sortDirection: state.dir,
  };
}
/** The list state a saved view restores (older views stored "pending" as an AI recommendation). */
export function stateFromView(filters = {}) {
  const restored = { ...clearedFilters() };
  for (const key of AI_FILTER_KEYS) restored[key] = filters[key] || "";
  if (filters.aiRecommendation === "pending") restored.aiReviewStatus = "pending";
  Object.assign(restored, {
    search: filters.search || "", status: APP_STATUSES.includes(filters.status) ? filters.status : "all", track: filters.programId || "all",
    video: ["with", "without"].includes(filters.video) ? filters.video : "all", skill: filters.skill || "all",
    dateFrom: filters.dateFrom || "", dateTo: filters.dateTo || "", assignee: ["me", "unassigned"].includes(filters.assignee) ? filters.assignee : "all",
    bookmarked: filters.bookmarked === true || filters.bookmarked === "true",
    aiRecommendation: AI_RECOMMENDATIONS.includes(filters.aiRecommendation) ? filters.aiRecommendation : "all",
    assignment: Object.hasOwn(ASSIGNMENT_FILTERS, filters.assignment) ? filters.assignment : "all",
  });
  if (SORT_FIELDS.includes(filters.sortKey)) Object.assign(restored, { sort: filters.sortKey, dir: filters.sortDirection === "asc" ? "asc" : "desc" });
  return restored;
}

/**
 * Where a saved view lives in the hierarchy: `{ batch, schedule }`, each null when the view didn't
 * keep one (older views kept only a batch, and "all" meant no batch filter, so it isn't restored).
 */
export function scopeFromView(filters = {}) {
  const batch = parseBatch(filters.batch);
  return { batch: batch && batch !== "all" ? batch : null, schedule: parseScheduleView(filters.schedule) };
}

/** Status tiles for the counts the list returns (current statuses, in pipeline order). */
export const STATUS_TILES = [
  { id: "all", label: "All applications", tone: "blue" },
  { id: "Applied", label: "New", tone: "blue" },
  { id: "Under Review", label: "Under review", tone: "purple" },
  { id: "Shortlisted", label: "Shortlisted", tone: "teal" },
  { id: "Selected", label: "Selected", tone: "green" },
  { id: "Rejected", label: "Rejected", tone: "danger" },
];
export function statusTiles(summary) {
  // The per-status counts ignore the status filter (the list's total doesn't), so the tiles add up
  // the statuses: picking a status never changes the other tiles or makes shares exceed 100%.
  const statuses = summary?.counts?.statuses || {};
  const counted = Object.values(statuses).reduce((sum, value) => sum + (Number(value) || 0), 0);
  const total = counted || summary?.total || 0;
  return STATUS_TILES.map((tile) => {
    const value = tile.id === "all" ? total : statuses[tile.id] || 0;
    return { ...tile, value, share: tile.id !== "all" && total ? Math.round((value / total) * 100) : null };
  });
}

/** "Showing 26–50 of 112 applications". */
export function pageSummary({ page, size, total }, noun = "applications") {
  if (!total) return `No ${noun}`;
  const first = (page - 1) * size + 1, last = Math.min(total, page * size);
  return `Showing ${first.toLocaleString("en-US")}–${last.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;
}

/** The AI review as a short badge: { label, tone, title } (the title carries the full recommendation). */
const AI_SHORT = { "Strongly recommended": ["Strong", "green"], Recommended: ["Good", "blue"], Maybe: ["Maybe", "warning"], "Not recommended": ["Weak", "danger"], "Needs manual review": ["Manual", "neutral"] };
export function aiBadge(application) {
  if (application?.aiReviewStatus === "pending") return { label: "Reviewing…", tone: "neutral", title: "AI review in progress", pending: true };
  const [label, tone] = AI_SHORT[application?.aiRecommendation] || [];
  if (!label) return null;
  const score = typeof application.aiScore === "number" ? application.aiScore : null;
  // The score has its own column, so the badge shows the recommendation and the tooltip both.
  return { label, tone, title: `AI review: ${application.aiRecommendation}${score === null ? "" : ` (${score.toFixed(1)}/10)`}` };
}
