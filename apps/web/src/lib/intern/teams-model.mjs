/**
 * The staff Teams page (/intern/dashboard/teams), worked out without React (tested in
 * apps/web/scripts/intern-teams-model.test.mjs): the page's state and its address-bar form, batch
 * tiles and a team's task progress. The batch itself is the top-bar picker's (?batch=), not this list's.
 */
const FIELDS = {
  status: { param: "status", fallback: "Active", values: ["Active", "Archived"] },
  search: { param: "q", fallback: "" },
  page: { param: "page", fallback: 1, type: "page" },
};
export const DEFAULT_STATE = Object.freeze(Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, field.fallback])));
export const PAGE_SIZE = 24;

export function readListState(search = "") {
  const params = new URLSearchParams(search);
  return Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => {
    const raw = params.get(field.param);
    if (raw === null) return [key, field.fallback];
    if (field.type === "page") { const page = Math.trunc(Number(raw)); return [key, page >= 1 ? page : field.fallback]; }
    if (field.values) return [key, field.values.includes(raw) ? raw : field.fallback];
    return [key, String(raw).slice(0, 80)];
  }));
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

/** One tile per batch: active interns and how many still need a team (`all` first, summed). */
export function batchTiles(batches = []) {
  const active = batches.reduce((sum, item) => sum + (item.active || 0), 0);
  const unassigned = batches.reduce((sum, item) => sum + (item.unassigned || 0), 0);
  return [
    { id: "all", label: "All batches", active, unassigned },
    ...batches.map((item) => ({ id: item.batch || "", label: item.batch || "No batch", active: item.active || 0, unassigned: item.unassigned || 0 })),
  ];
}
export const coverage = (tile) => (tile.unassigned ? `${tile.unassigned} without a team` : tile.active ? "Everyone in a team" : "No interns yet");

/** A team's approved tasks as a whole percentage, or null when it has no tasks. */
export const teamProgress = (team) => (team?.progress?.total > 0 ? Math.round((team.progress.approved / team.progress.total) * 100) : null);
