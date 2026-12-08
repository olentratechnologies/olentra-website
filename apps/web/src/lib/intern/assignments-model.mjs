/**
 * The staff Day-1 Assignments page (/intern/dashboard/assignments), worked out without React so it is
 * tested with plain Node (apps/web/scripts/intern-assignments-model.test.mjs): the list's state and
 * its address-bar form, filtering, sorting, paging, headline tiles, deadlines, hand-in items, the
 * review scorecard and the next assignment to review. `assessment.list` returns every assignment in
 * the schedule at once, so filters, sorting and paging all happen here.
 */
import { scheduleLabel } from "./schedule-split.mjs";
import { ALL_BATCHES } from "./batch-scope.mjs";

export const STATUSES = ["Not opened", "Opened", "Submitted", "Submitted late", "Missed", "Reviewed"];
export const DECISIONS = ["Qualified", "Not qualified", "On hold"];
/** Tile filters that cover more than one status. */
export const STATUS_GROUPS = { waiting: ["Not opened", "Opened"], review: ["Submitted", "Submitted late"] };
export const SORTS = [
  { id: "newest", label: "Newest sent" },
  { id: "deadline", label: "Deadline soonest" },
  { id: "name", label: "Name A–Z" },
  { id: "score", label: "Highest score" },
];
export const PAGE_SIZES = [10, 25, 50, 100];
export const EXTEND_HOURS = [12, 24, 48];
export const STATUS_HELP = {
  "Not opened": "Sent; the intern hasn't opened it yet.",
  Opened: "Opened, nothing handed in yet.",
  Submitted: "Handed in before the deadline; ready to review.",
  "Submitted late": "Handed in after the deadline; ready to review.",
  Missed: "The deadline passed with nothing handed in.",
  Reviewed: "Scored and decided.",
};

const FIELDS = {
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
  if (field.type === "page") { const page = Math.trunc(Number(value)); return page >= 1 ? page : field.fallback; }
  if (field.type === "number") { const number = Number(value); return field.values.includes(number) ? number : field.fallback; }
  if (field.values) return field.values.includes(value) ? value : field.fallback;
  return value.slice(0, 120);
}

/** The list's state from the address bar, with unknown or bad values dropped. */
export function readListState(search = "") {
  const params = new URLSearchParams(search);
  return Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, parse(field, params.get(field.param))]));
}

/** The address-bar query for a state, keeping unrelated parameters (?schedule=…) and leaving defaults out. */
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

export const statusMatches = (filter, value) => filter === "all" || (STATUS_GROUPS[filter] ? STATUS_GROUPS[filter].includes(value) : value === filter);
export const statusLabel = (status) => ({ waiting: "Waiting for hand-in", review: "To review" })[status] || status;

/** Rows matching the status, decision and search (name, email or role). */
export function filterItems(items = [], { status = "all", decision = "all" } = {}, term = "") {
  const query = String(term || "").trim().toLowerCase();
  return items.filter((item) => statusMatches(status, item.status)
    && (decision === "all" || item.review?.decision === decision)
    && (!query || `${item.name} ${item.email} ${item.program}`.toLowerCase().includes(query)));
}

const time = (iso) => { const value = Date.parse(iso || ""); return Number.isFinite(value) ? value : null; };
/** Sorted copy. "newest" keeps the server's order (newest sent first). */
export function sortItems(items = [], sort = "newest") {
  const list = [...items];
  if (sort === "deadline") return list.sort((a, b) => (time(a.dueAt) ?? Infinity) - (time(b.dueAt) ?? Infinity) || a.name.localeCompare(b.name));
  if (sort === "name") return list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  if (sort === "score") return list.sort((a, b) => (b.review ? b.review.total / (b.review.max || 1) : -1) - (a.review ? a.review.total / (a.review.max || 1) : -1) || String(a.name).localeCompare(String(b.name)));
  return list;
}

/** One page of rows, with the page clamped to what exists. */
export function pageOf(items, page, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, page), pages);
  return { rows: items.slice((current - 1) * size, current * size), page: current, pages };
}

/** One removable chip per filter in use. */
export function filterChips(state) {
  const chips = [];
  if (state.search?.trim()) chips.push({ key: "search", label: `“${state.search.trim()}”`, patch: { search: "" } });
  if (state.status !== "all") chips.push({ key: "status", label: statusLabel(state.status), patch: { status: "all" } });
  if (state.decision !== "all") chips.push({ key: "decision", label: `Decision: ${state.decision}`, patch: { decision: "all" } });
  return chips;
}
export const clearedFilters = () => ({ status: "all", decision: "all", search: "", page: 1 });

/** Headline tiles. Each carries the filter it applies ({ status, decision }). */
export function assignmentTiles(data) {
  const counts = data?.counts || {}, total = data?.total || 0;
  const share = (value) => (total ? `${Math.round((value / total) * 100)}% of sent` : null);
  const waiting = (counts["Not opened"] || 0) + (counts.Opened || 0);
  const review = (counts.Submitted || 0) + (counts["Submitted late"] || 0);
  const qualified = data?.decisions?.Qualified || 0;
  const reviewed = counts.Reviewed || 0;
  return [
    { id: "all", label: "Assignments sent", value: total, tone: "blue", filter: { status: "all", decision: "all" }, footnote: total ? `${reviewed} reviewed` : null },
    { id: "waiting", label: "Awaiting hand-in", value: waiting, tone: "purple", filter: { status: "waiting", decision: "all" }, footnote: counts["Not opened"] ? `${counts["Not opened"]} not opened` : share(waiting) },
    { id: "review", label: "To review", value: review, tone: "warning", filter: { status: "review", decision: "all" }, footnote: counts["Submitted late"] ? `${counts["Submitted late"]} handed in late` : share(review) },
    { id: "missed", label: "Missed", value: counts.Missed || 0, tone: "danger", filter: { status: "Missed", decision: "all" }, footnote: share(counts.Missed || 0) },
    { id: "qualified", label: "Qualified", value: qualified, tone: "green", filter: { status: "all", decision: "Qualified" }, footnote: reviewed ? `${Math.round((qualified / reviewed) * 100)}% of reviewed` : null },
  ];
}
export const tileSelected = (tile, state) => tile.filter.status === state.status && tile.filter.decision === state.decision;

/** "5h 20m left" / "3h overdue" / "2d left". */
export function timeLeft(iso, now = Date.now()) {
  const ms = Date.parse(iso || "") - now;
  if (!Number.isFinite(ms)) return "";
  const abs = Math.abs(ms), h = Math.floor(abs / 3_600_000), m = Math.floor((abs % 3_600_000) / 60_000);
  const text = h >= 48 ? `${Math.round(h / 24)}d` : h ? `${h}h ${m}m` : `${m}m`;
  return ms >= 0 ? `${text} left` : `${text} overdue`;
}

/**
 * The deadline column: { label, tone } while the intern can still hand in (danger once overdue,
 * warning in the last 6 hours), or null once they handed in or it was reviewed.
 */
export function deadlineState(item, now = Date.now()) {
  if (item.submission || item.status === "Reviewed") return null;
  const due = Date.parse(item.dueAt || "");
  if (!Number.isFinite(due)) return null;
  const left = due - now;
  return { label: timeLeft(item.dueAt, now), tone: left < 0 ? "danger" : left <= 6 * 3_600_000 ? "warning" : "neutral" };
}

/** The original hand-in items keep their short names. */
const SHORT = { videoUrl: "Video", liveUrl: "Site", repoUrl: "Repo" };
const LONG = { videoUrl: "Video walkthrough", liveUrl: "Live website", repoUrl: "GitHub repository" };
const ORIGINAL = [{ id: "videoUrl", label: "Video", type: "video" }, { id: "liveUrl", label: "Live website", type: "website" }, { id: "repoUrl", label: "GitHub repository", type: "github" }];
/** What an intern handed in, item by item, for the assignment they were sent: [{ id, label, type, value, short, long }]. */
export function handedIn(item) {
  return (item?.deliverables?.length ? item.deliverables : ORIGINAL)
    .map((entry) => ({ ...entry, value: item?.submission?.[entry.id] || "", short: SHORT[entry.id] || entry.label, long: LONG[entry.id] || entry.label }))
    .filter((entry) => entry.value);
}
/** Only web links open in a new tab; anything else is shown as text. */
export const isWebLink = (value) => /^https?:\/\//i.test(String(value || ""));

/** The scorecard: { total, max, complete, missing } for these scores on these criteria. */
export function scorecard(criteria = [], scores = {}, decision = "") {
  const missing = criteria.filter((criterion) => !(Number(scores[criterion.id]) >= 1)).map((criterion) => criterion.label);
  const total = criteria.reduce((sum, criterion) => sum + (Number(scores[criterion.id]) || 0), 0);
  return { total, max: criteria.length * 5, complete: !missing.length && Boolean(decision), missing };
}
/** Only "Not qualified" can be recorded without a hand-in (the server enforces the same rule). */
export const decisionAllowed = (item, decision) => Boolean(item?.submission) || decision === "Not qualified";

/** The next row after `id` (wrapping) that is handed in and not reviewed yet, or null. */
export function nextToReview(items = [], id = "") {
  const waiting = (item) => item.id !== id && Boolean(item.submission) && !item.review;
  const index = items.findIndex((item) => item.id === id);
  return [...items.slice(index + 1), ...items.slice(0, Math.max(0, index))].find(waiting) || null;
}

/** Why a linked assignment wasn't opened. `elsewhere`: the same one found in all schedules (or null). */
export function outsideNotice(view, elsewhere, { testMode = false, batch = ALL_BATCHES } = {}) {
  const here = view === "all" ? "these assignments" : `${scheduleLabel(view).toLowerCase()} assignments`;
  if (elsewhere?.batch && batch && batch !== ALL_BATCHES && elsewhere.batch !== batch) {
    return { message: `${elsewhere.name || "This intern"}’s assignment is in ${elsewhere.batch}, so it wasn’t opened in ${batch}.`, batch: { name: elsewhere.batch, label: `Open it in ${elsewhere.batch}` } };
  }
  if (elsewhere && view !== "all") {
    const there = scheduleLabel(elsewhere.scheduleId);
    return { message: `${elsewhere.name || "This intern"}’s assignment is ${there ? there.toLowerCase() : "in another schedule"}, so it wasn’t opened in ${here}.`, open: { view: there ? elsewhere.scheduleId : "all", label: `Open it in ${there || "All"} assignments` } };
  }
  return { message: `The linked assignment wasn’t found in ${here}. It may belong to ${testMode ? "real records rather than Test mode" : "Test mode"}.` };
}
