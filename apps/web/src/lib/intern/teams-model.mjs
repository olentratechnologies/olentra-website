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

/**
 * The skills a planned team covers, most common first (case-insensitive, first spelling kept), so
 * whoever forms teams can balance them. Members carry `skills` only for staff who may see profiles.
 */
export function teamSkills(members = [], limit = 6) {
  const counts = new Map();
  for (const person of members) {
    const seen = new Set();
    for (const raw of Array.isArray(person?.skills) ? person.skills : []) {
      const label = typeof raw === "string" ? raw.trim() : "";
      const key = label.toLowerCase();
      if (!label || seen.has(key)) continue;
      seen.add(key);
      const entry = counts.get(key) || { skill: label, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.skill.localeCompare(b.skill, "en", { sensitivity: "base" })).slice(0, limit);
}

/** The average résumé score of the members who have one (one decimal), or null when nobody has. */
export function averageScore(members = []) {
  const scores = members.map((person) => person?.aiScore).filter((score) => typeof score === "number" && Number.isFinite(score));
  return scores.length ? Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 10) / 10 : null;
}
