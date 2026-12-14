/**
 * The staff Public assignments page (/intern/dashboard/public-assignments), worked out without React
 * so it is tested with plain Node (apps/web/scripts/intern-public-assignments-model.test.mjs): the
 * page's state and its address-bar form, filters, sorting, tiles, deadlines (a hand-in deadline, or a
 * date to start by) and which staff actions apply to a row. `publicAssignment.submissions` returns
 * every row at once, so filtering, sorting and paging happen here. The scorecard rules match the
 * service's.
 */
import { isGithub, safeUrl } from "./applicant-model.mjs";
import { AI_RECOMMENDATIONS } from "./applications-model.mjs";
import { PUBLIC_ASSIGNMENT_DECISIONS, PUBLIC_ASSIGNMENT_STATUSES } from "./public-assignment.mjs";

/** One page of rows, with the page clamped to what exists. */
export function pageOf(items, page, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, page), pages);
  return { rows: items.slice((current - 1) * size, current * size), page: current, pages };
}

/** "5h 20m left" / "3h overdue" / "2d left". */
export function timeLeft(iso, now = Date.now()) {
  const ms = Date.parse(iso || "") - now;
  if (!Number.isFinite(ms)) return "";
  const abs = Math.abs(ms), h = Math.floor(abs / 3_600_000), m = Math.floor((abs % 3_600_000) / 60_000);
  const text = h >= 48 ? `${Math.round(h / 24)}d` : h ? `${h}h ${m}m` : `${m}m`;
  return ms >= 0 ? `${text} left` : `${text} overdue`;
}

/** The scorecard: { total, max, complete, missing } for these scores on these criteria. */
export function scorecard(criteria = [], scores = {}, decision = "") {
  const missing = criteria.filter((criterion) => !(Number(scores[criterion.id]) >= 1)).map((criterion) => criterion.label);
  const total = criteria.reduce((sum, criterion) => sum + (Number(scores[criterion.id]) || 0), 0);
  return { total, max: criteria.length * 5, complete: !missing.length && Boolean(decision), missing };
}
/** Only "Not qualified" can be recorded without a hand-in (the server enforces the same rule). */
export const decisionAllowed = (item, decision) => Boolean(item?.submission) || decision === "Not qualified";

/** A hand-in nobody has reviewed yet can be qualified in bulk (the server enforces the same rule). */
export const canBulkQualify = (item) => Boolean(item?.submission) && !item?.review;

/** How many of these rows bulk qualify would mark, and why the others would be skipped. */
export function bulkQualifyPlan(items = []) {
  const ready = items.filter(canBulkQualify);
  return { ready, notHandedIn: items.filter((item) => !item?.submission).length, reviewed: items.filter((item) => item?.submission && item?.review).length };
}

/** "Qualified in bulk (résumé ≥ 9)" for a bulk review, or "" for a review made on the scorecard. */
export function bulkReviewLabel(review) {
  if (!review?.bulk) return "";
  return typeof review.minResume === "number" ? `${review.decision} in bulk (résumé ≥ ${review.minResume})` : `${review.decision} in bulk`;
}

/**
 * The applications behind these submission rows, once each, in the shape the
 * bulk status and offer tools use (id is the application ID).
 */
export function applicationsOf(items = []) {
  const seen = new Map();
  for (const item of items) {
    if (!item?.applicationId || seen.has(item.applicationId)) continue;
    seen.set(item.applicationId, {
      id: item.applicationId, version: item.applicationVersion, status: item.applicationStatus, name: item.name, email: item.email,
      program: item.program, programId: item.programId, schedule: item.schedule, college: item.college, aiScore: item.resumeAiScore,
    });
  }
  return [...seen.values()];
}

/** The next row after `id` (wrapping) that is handed in and not reviewed yet, or null. */
export function nextToReview(items = [], id = "") {
  const waiting = (item) => item.id !== id && Boolean(item.submission) && !item.review;
  const index = items.findIndex((item) => item.id === id);
  return [...items.slice(index + 1), ...items.slice(0, Math.max(0, index))].find(waiting) || null;
}

export const STATUSES = PUBLIC_ASSIGNMENT_STATUSES;
export const DECISIONS = PUBLIC_ASSIGNMENT_DECISIONS;
export const STATUS_GROUPS = { waiting: ["Not opened", "Opened", "Started"], review: ["Submitted", "Submitted late"] };
export const SECTIONS = ["submissions", "setup", "emails"];
export const SORTS = [
  { id: "newest", label: "Newest sent" },
  { id: "deadline", label: "Deadline soonest" },
  { id: "name", label: "Name A–Z" },
  { id: "score", label: "Highest score" },
  { id: "resumeAiScore", label: "Highest résumé AI score" },
  { id: "aiScore", label: "Highest assignment AI score" },
];
export const PAGE_SIZES = [10, 25, 50, 100];
export const CLOSED = ["Withdrawn", "Declined", "Rejected"];
export const STATUS_HELP = {
  "Not opened": "Sent; the applicant hasn't opened their link yet.",
  Opened: "Opened, nothing handed in yet.",
  Started: "Pressed Start; their hand-in clock is running.",
  Submitted: "Handed in before the deadline; ready to review.",
  "Submitted late": "Handed in after the deadline; ready to review.",
  Missed: "The deadline (or the date to start by) passed with nothing handed in.",
  Reviewed: "Scored and decided.",
};

export const AI_STATES = { scored: "Scored", pending: "Pending", failed: "Failed", manual: "Manual review", unscored: "Unscored" };
export const READINESS = ["Enterprise-ready", "Ready with mentoring", "Needs more practice", "Not ready", "Needs manual review"];
export const AVAILABILITY = { resume: "Résumé", github: "GitHub", linkedin: "LinkedIn", videoUrl: "Intro video", reviewed: "Manual review" };
export const ADVANCED = {
  ...AVAILABILITY, college: "College", skill: "Skill", resumeRecommendation: "Résumé recommendation",
  minResume: "Min résumé AI score", maxResume: "Max résumé AI score",
  aiStatus: "AI status", readiness: "AI readiness", minAi: "Min assignment AI score", maxAi: "Max assignment AI score", submittedFrom: "Submitted from", submittedTo: "Submitted through" };
export const clearAdvanced = () => Object.fromEntries(Object.keys(ADVANCED).map(key => [key, ""]));

export function aiState(item) {
  if (!item.submission) return "";
  if (["pending", "manual", "failed"].includes(item.aiReviewStatus)) return item.aiReviewStatus;
  return typeof item.aiScore === "number" ? "scored" : "unscored";
}

const FIELDS = {
  ...Object.fromEntries(Object.keys(AVAILABILITY).map(key => [key, { param: key, fallback: "", values: ["yes", "no"] }])),
  college: { param: "college", fallback: "" },
  skill: { param: "skill", fallback: "" },
  resumeRecommendation: { param: "resumeRecommendation", fallback: "", values: AI_RECOMMENDATIONS },
  minResume: { param: "minResume", fallback: "", type: "score" },
  maxResume: { param: "maxResume", fallback: "", type: "score" },
  schedule: { param: "schedule", fallback: "", values: ["full_time", "part_time", "all"] },
  aiStatus: { param: "aiStatus", fallback: "", values: Object.keys(AI_STATES) },
  readiness: { param: "readiness", fallback: "", values: READINESS },
  minAi: { param: "minAi", fallback: "", type: "score" },
  maxAi: { param: "maxAi", fallback: "", type: "score" },
  submittedFrom: { param: "submittedFrom", fallback: "", type: "date" },
  submittedTo: { param: "submittedTo", fallback: "", type: "date" },
  section: { param: "section", fallback: "submissions", values: SECTIONS },
  assignment: { param: "assignment", fallback: "" },
  status: { param: "status", fallback: "all", values: ["all", ...STATUSES, ...Object.keys(STATUS_GROUPS)] },
  decision: { param: "decision", fallback: "all", values: ["all", ...DECISIONS] },
  search: { param: "q", fallback: "" },
  sort: { param: "sort", fallback: "newest", values: SORTS.map((sort) => sort.id) },
  page: { param: "page", fallback: 1, type: "page" },
  size: { param: "size", fallback: 25, type: "number", values: PAGE_SIZES },
  review: { param: "review", fallback: "" },
};
export const DEFAULT_STATE = Object.freeze(Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, field.fallback])));

function parse(field, raw) {
  if (raw === null || raw === undefined) return field.fallback;
  const value = String(raw);
  if (field.type === "score") return Number(value) >= 0 && Number(value) <= 10 ? value : "";
  if (field.type === "date") return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value) ? value : "";
  if (field.type === "page") { const page = Math.trunc(Number(value)); return page >= 1 ? page : field.fallback; }
  if (field.type === "number") { const number = Number(value); return field.values.includes(number) ? number : field.fallback; }
  if (field.values) return field.values.includes(value) ? value : field.fallback;
  return value.slice(0, 120);
}
export function readListState(search = "") {
  const params = new URLSearchParams(search);
  return Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, parse(field, params.get(field.param))]));
}
// Preserve old links to a specific hand-in or filtered list without skipping
// the schedule choices for a plain page or a batch-only link.
export function initialSchedule(state) {
  if (state.schedule) return state.schedule;
  return Object.keys(DEFAULT_STATE).some(key => key !== "section" && state[key] !== DEFAULT_STATE[key]) ? "all" : "";
}

export function writeListState(state, current = "") {
  const params = new URLSearchParams(current);
  for (const [key, field] of Object.entries(FIELDS)) {
    const value = key === "search" ? String(state[key] ?? "").trim() : state[key];
    if (value === undefined || value === null || value === "" || value === field.fallback) params.delete(field.param);
    else params.set(field.param, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}
/** Sections a staff member may open: admins also set assignments up and edit the emails. */
export const sectionsFor = (admin) => (admin ? SECTIONS : ["submissions"]);
export const sectionOf = (state, admin) => (sectionsFor(admin).includes(state.section) ? state.section : "submissions");

/** `publicAssignment.submissions` parameters: one assignment (admins choose), or all. */
export const listParams = (state, admin) => (admin && state.assignment ? { assignmentId: state.assignment } : {});

const statusMatches = (filter, value) => filter === "all" || (STATUS_GROUPS[filter] ? STATUS_GROUPS[filter].includes(value) : value === filter);
export const statusLabel = (status) => ({ waiting: "Waiting for hand-in", review: "To review" })[status] || status;
export function filterItems(items = [], { status = "all", decision = "all", aiStatus, readiness, minAi, maxAi, submittedFrom, submittedTo, minResume, maxResume, resumeRecommendation, skill, college, ...profile } = {}, term = "") {
  const query = String(term || "").trim().toLowerCase();
  const from = submittedFrom && Date.parse(submittedFrom + "T00:00:00");
  const to = submittedTo && Date.parse(submittedTo + "T23:59:59.999");
  const matches = (filter, present) => !filter || Boolean(present) === (filter === "yes");
  const contains = (value, needle) => String(value || "").toLowerCase().includes(needle.trim().toLowerCase());
  return items.filter((item) => statusMatches(status, item.status)
    && (decision === "all" || item.review?.decision === decision)
    && (!college || contains(item.college, college))
    && (!skill || item.skills?.some(value => contains(value, skill)))
    && matches(profile.reviewed, item.review)
    && matches(profile.resume, item.hasResume)
    && (!profile.github || matches(profile.github, safeUrl(item.github) && isGithub(item.github)))
    && (!profile.linkedin || matches(profile.linkedin, safeUrl(item.linkedin)))
    && (!profile.videoUrl || matches(profile.videoUrl, safeUrl(item.videoUrl)))
    && (!resumeRecommendation || item.resumeRecommendation === resumeRecommendation)
    && (!minResume || (typeof item.resumeAiScore === "number" && item.resumeAiScore >= Number(minResume)))
    && (!maxResume || (typeof item.resumeAiScore === "number" && item.resumeAiScore <= Number(maxResume)))
    && (!aiStatus || aiState(item) === aiStatus)
    && (!readiness || item.aiReadiness === readiness)
    && (!minAi || (typeof item.aiScore === "number" && item.aiScore >= Number(minAi)))
    && (!maxAi || (typeof item.aiScore === "number" && item.aiScore <= Number(maxAi)))
    && (!submittedFrom || Date.parse(item.submission?.submittedAt) >= from)
    && (!submittedTo || Date.parse(item.submission?.submittedAt) <= to)
    && (!query || `${item.name} ${item.email} ${item.program} ${item.title}`.toLowerCase().includes(query)));
}

/** The deadline that matters now: the hand-in deadline, or (not started yet) the date to start by. */
export const deadlineOf = (item) => item?.dueAt || item?.startBy || null;
const time = (iso) => { const value = Date.parse(iso || ""); return Number.isFinite(value) ? value : null; };
export function sortItems(items = [], sort = "newest") {
  const list = [...items];
  if (sort === "deadline") return list.sort((a, b) => (time(deadlineOf(a)) ?? Infinity) - (time(deadlineOf(b)) ?? Infinity) || String(a.name).localeCompare(String(b.name)));
  if (sort === "name") return list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  if (sort === "aiScore" || sort === "resumeAiScore") return list.sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1) || String(a.name).localeCompare(String(b.name)));
  if (sort === "score") return list.sort((a, b) => (b.review ? b.review.total / (b.review.max || 1) : -1) - (a.review ? a.review.total / (a.review.max || 1) : -1) || String(a.name).localeCompare(String(b.name)));
  return list;
}

export function filterChips(state, assignments = []) {
  const chips = [];
  if (state.assignment) chips.push({ key: "assignment", label: assignments.find((entry) => entry.id === state.assignment)?.title || "One assignment", patch: { assignment: "" } });
  if (state.search?.trim()) chips.push({ key: "search", label: `“${state.search.trim()}”`, patch: { search: "" } });
  if (state.status !== "all") chips.push({ key: "status", label: statusLabel(state.status), patch: { status: "all" } });
  if (state.decision !== "all") chips.push({ key: "decision", label: `Decision: ${state.decision}`, patch: { decision: "all" } });
  for (const [key, label] of Object.entries(ADVANCED)) {
    if (state[key]) chips.push({ key, label: label + ": " + (key === "aiStatus" ? AI_STATES[state[key]] : state[key]), patch: { [key]: "" } });
  }
  return chips;
}
export const clearedFilters = () => ({ ...clearAdvanced(), assignment: "", status: "all", decision: "all", search: "", page: 1 });

export function tiles(data) {
  const counts = data?.counts || {}, total = data?.total || 0;
  const share = (value) => (total ? `${Math.round((value / total) * 100)}% of sent` : null);
  const waiting = (counts["Not opened"] || 0) + (counts.Opened || 0) + (counts.Started || 0);
  const review = (counts.Submitted || 0) + (counts["Submitted late"] || 0);
  const reviewed = counts.Reviewed || 0, qualified = data?.decisions?.Qualified || 0;
  return [
    { id: "all", label: "Assignments sent", value: total, tone: "blue", filter: { status: "all", decision: "all" }, footnote: total ? `${reviewed} reviewed` : null },
    { id: "waiting", label: "Awaiting hand-in", value: waiting, tone: "purple", filter: { status: "waiting", decision: "all" }, footnote: counts.Started ? `${counts.Started} started` : share(waiting) },
    { id: "review", label: "To review", value: review, tone: "warning", filter: { status: "review", decision: "all" }, footnote: counts["Submitted late"] ? `${counts["Submitted late"]} handed in late` : share(review) },
    { id: "missed", label: "Missed", value: counts.Missed || 0, tone: "danger", filter: { status: "Missed", decision: "all" }, footnote: share(counts.Missed || 0) },
    { id: "qualified", label: "Qualified", value: qualified, tone: "green", filter: { status: "all", decision: "Qualified" }, footnote: reviewed ? `${Math.round((qualified / reviewed) * 100)}% of reviewed` : null },
  ];
}
export const tileSelected = (tile, state) => tile.filter.status === state.status && tile.filter.decision === state.decision;

/**
 * The deadline column while the applicant can still act: { label, tone, toStart } (danger once
 * passed, warning in the last 6 hours; `toStart` when it's the date to press Start by), else null.
 */
export function deadlineState(item, now = Date.now()) {
  if (item.submission || item.status === "Reviewed") return null;
  const deadline = deadlineOf(item);
  const due = time(deadline);
  if (due === null) return null;
  const left = due - now;
  return { label: `${timeLeft(deadline, now)}${!item.dueAt ? " to start" : ""}`, tone: left < 0 ? "danger" : left <= 6 * 3_600_000 ? "warning" : "neutral", toStart: !item.dueAt };
}

/** What a staff member may do with one row (the service checks again). */
export function rowActions(item, { canReview = false, canManage = false } = {}, now = Date.now()) {
  const reviewed = Boolean(item?.review), closed = CLOSED.includes(item?.applicationStatus);
  const deadline = time(deadlineOf(item));
  return {
    review: canReview && !reviewed,
    reopen: canReview && reviewed,
    extend: canManage && !reviewed && !closed,
    resend: canManage && !reviewed && !closed && !item?.submission && deadline !== null && deadline > now,
    remind: canManage && !item?.submission && !reviewed,
  };
}

/** What an applicant handed in, item by item, for the assignment they were sent. */
export const handedIn = (item) => (item?.deliverables || []).map((entry) => ({ ...entry, value: item?.submission?.[entry.id] || "" })).filter((entry) => entry.value);
export const isWebLink = (value) => /^https?:\/\//i.test(String(value || ""));

/** The CSV for the rows given: each assignment's own hand-in items get their own columns. */
export function exportTable(items = []) {
  const labels = [...new Map(items.flatMap((item) => (item.deliverables || []).map((entry) => [entry.id, entry.label]))).entries()];
  const headers = ["Name", "Email", "Role", "Assignment", "Status", "Sent", "Deadline", "Handed in", "Late", ...labels.map(([, label]) => label), "Notes", "Score", "Decision", "Reviewer"];
  const rows = items.map((item) => [item.name, item.email, item.program, item.title, item.status, item.sentAt, deadlineOf(item) || "", item.submission?.submittedAt || "", item.submission?.late ? "Yes" : "", ...labels.map(([id]) => item.submission?.[id] || ""), item.submission?.notes || "", item.review ? `${item.review.total}/${item.review.max}` : "", item.review?.decision || "", item.review?.reviewerName || ""]);
  return { headers, rows };
}

/** Why a linked submission wasn't opened. */
export function missingNotice({ assignmentTitle = "", testMode = false } = {}) {
  return { message: `The linked submission wasn’t found${assignmentTitle ? ` in “${assignmentTitle}”` : ""}. It may have been removed, or belong to ${testMode ? "real records rather than Test mode" : "Test mode"}.` };
}
