/**
 * The staff Projects page (/intern/dashboard/projects), worked out without React so it is tested with
 * plain Node (apps/web/scripts/intern-projects-model.test.mjs): the list's state and its address-bar
 * form, the `project.list` parameters, status tabs in a steady order, and how close a due date is.
 */
export const PAGE_SIZES = [9, 18, 36];
export const SORTS = [
  { id: "newest", label: "Newest first", field: "createdOn", dir: "desc" },
  { id: "due", label: "Due soonest", field: "dueOn", dir: "asc" },
  { id: "name", label: "Name A–Z", field: "name", dir: "asc" },
  { id: "progress", label: "Most progress", field: "progress", dir: "desc" },
];
/** Statuses in the order work moves through them; any other status follows, A–Z. */
export const STATUS_ORDER = ["Planning", "In progress", "In review", "Completed"];

const FIELDS = {
  status: { param: "status", fallback: "all" },
  role: { param: "role", fallback: "all" },
  noBatch: { param: "nobatch", fallback: "", values: ["1"] },
  search: { param: "q", fallback: "" },
  sort: { param: "sort", fallback: "newest", values: SORTS.map((sort) => sort.id) },
  page: { param: "page", fallback: 1, type: "page" },
  size: { param: "size", fallback: 9, type: "number", values: PAGE_SIZES },
};
export const DEFAULT_STATE = Object.freeze(Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, field.fallback])));

function parse(field, raw) {
  if (raw === null || raw === undefined) return field.fallback;
  const value = String(raw);
  if (field.type === "page") { const page = Math.trunc(Number(value)); return page >= 1 ? page : field.fallback; }
  if (field.type === "number") { const number = Number(value); return field.values.includes(number) ? number : field.fallback; }
  if (field.values) return field.values.includes(value) ? value : field.fallback;
  return value.slice(0, 80);
}
export function readListState(search = "") {
  const params = new URLSearchParams(search);
  return Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, parse(field, params.get(field.param))]));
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

/** `project.list` parameters for this state (the role is sent by id). */
export function listParams(state, search = state.search, query = "") {
  const sort = SORTS.find((entry) => entry.id === state.sort) || SORTS[0];
  return { search, query, programId: state.role, status: state.status, sortField: sort.field, sortDirection: sort.dir, page: state.page, pageSize: state.size };
}

/** Status tabs from the counts, in the order work moves through them. */
export function statusTabs(counts) {
  const statuses = counts?.statuses || {};
  const known = STATUS_ORDER.filter((status) => statuses[status]);
  const others = Object.keys(statuses).filter((status) => !STATUS_ORDER.includes(status)).sort();
  const total = Object.values(statuses).reduce((sum, value) => sum + value, 0);
  return [{ value: "all", label: "All", count: counts ? total : undefined }, ...[...known, ...others].map((status) => ({ value: status, label: status, count: statuses[status] }))];
}

const DAY = 86_400_000;
/** The due-date line for a card: { label, tone } (danger once overdue, warning within 3 days), or null when completed. */
export function dueState(project, now = Date.now()) {
  if (!project?.dueOn || project.status === "Completed") return null;
  // Whole calendar days between today and the due day, both in India time.
  const due = Date.parse(`${String(project.dueOn).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(due)) return null;
  const today = Date.parse(`${new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10)}T00:00:00Z`);
  const days = Math.round((due - today) / DAY);
  if (days < 0) return { label: `${-days} ${days === -1 ? "day" : "days"} overdue`, tone: "danger" };
  if (days === 0) return { label: "Due today", tone: "danger" };
  return { label: days === 1 ? "Due tomorrow" : `${days} days left`, tone: days <= 3 ? "warning" : "neutral" };
}

/** Adds everyone found to the selection, up to the project's limit: the new ids, how many were added and how many didn't fit. */
export function selectEveryone(selected, found, max) {
  const have = new Set(selected);
  const fresh = [...new Set(found)].filter((id) => !have.has(id));
  const added = fresh.slice(0, Math.max(0, max - have.size));
  return { ids: [...have, ...added], added: added.length, left: fresh.length - added.length };
}

/** Picked interns whose batch isn't the project's: a sentence to show, or "" when everyone matches. */
export function otherBatchNote(batch, picked = []) {
  if (!batch) return "";
  const others = picked.filter((person) => person?.batch && person.batch !== batch);
  if (!others.length) return "";
  const named = others.slice(0, 3).map((person) => `${person.name || "An intern"} (${person.batch})`);
  if (others.length > 3) named.push(`${others.length - 3} more`);
  return `Not in ${batch}: ${new Intl.ListFormat("en").format(named)}. You can still add them; the project stays under ${batch}.`;
}

export function filterChips(state, roles = []) {
  const chips = [];
  if (state.noBatch) chips.push({ key: "noBatch", label: "No batch", patch: { noBatch: "" } });
  if (state.search?.trim()) chips.push({ key: "search", label: `“${state.search.trim()}”`, patch: { search: "" } });
  if (state.status !== "all") chips.push({ key: "status", label: state.status, patch: { status: "all" } });
  if (state.role !== "all") chips.push({ key: "role", label: roles.find((role) => role.id === state.role)?.name || "One role", patch: { role: "all" } });
  return chips;
}
export const clearedFilters = () => ({ status: "all", role: "all", search: "", noBatch: "", page: 1 });
