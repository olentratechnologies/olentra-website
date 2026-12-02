// What the careers page's "Internship insights" panel shows for the chosen scope: every role
// together, or one role. Pure and dependency-free, so it can be tested without a browser.

export const ALL_ROLES = "all";
/** How many roles the "Applications by role" list shows before "Show all". */
export const RANKING_PREVIEW = 6;
const DEFAULT_ACCENT = "#2563eb";

export const FUNNEL_STAGES = [
  { id: "applied", label: "Applied" },
  { id: "reviewed", label: "Reviewed" },
  { id: "shortlisted", label: "Shortlisted" },
  { id: "selected", label: "Selected" },
  { id: "onboarded", label: "Onboarded" },
  { id: "certified", label: "Certified" },
];

const number = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
/** A whole-number percentage of `total`; 0 when there is nothing to divide by. */
export const percent = (value, total) => (number(total) > 0 ? Math.min(100, Math.round((number(value) / number(total)) * 100)) : 0);

/** The 12 monthly application counts for one role, or for all of them together. */
function monthCounts(months, roleId) {
  return (Array.isArray(months) ? months : []).map((month) => ({
    label: String(month.label || ""),
    month: String(month.month || ""),
    count: roleId === ALL_ROLES ? number(month.applications ?? month["software-engineer"]) : number(month[roleId]),
  }));
}

/**
 * The numbers for one scope. `stages` is null when a role is too small for its stage counts to be
 * public (the service withholds them); applications and the monthly trend are still shown.
 */
export function scopeView(insights, roleId = ALL_ROLES) {
  const totals = insights?.totals || {};
  const programs = Array.isArray(insights?.programs) ? insights.programs : [];
  const role = roleId === ALL_ROLES ? null : programs.find((program) => program.id === roleId);
  if (!role) {
    return {
      id: ALL_ROLES, name: "All roles", accent: DEFAULT_ACCENT,
      applied: number(totals.applied), thisMonth: number(insights?.thisMonth), lastMonth: number(insights?.lastMonth),
      stages: { reviewed: number(totals.reviewed), shortlisted: number(totals.shortlisted), selected: number(totals.selected), onboarded: number(totals.onboarded), certified: number(totals.certified) },
      months: monthCounts(insights?.months, ALL_ROLES),
    };
  }
  const stats = insights?.roleStats?.[role.id];
  const applied = number(stats?.applied ?? insights?.byProgram?.[role.id]);
  const stages = stats?.stages
    ? { reviewed: number(stats.stages.reviewed), shortlisted: number(stats.stages.shortlisted), selected: number(stats.stages.selected), onboarded: number(stats.stages.onboarded), certified: number(stats.stages.certified) }
    : null;
  return {
    id: role.id, name: role.name, accent: role.accent || DEFAULT_ACCENT,
    applied, thisMonth: number(stats?.thisMonth), lastMonth: number(stats?.lastMonth), stages,
    months: monthCounts(insights?.months, role.id),
  };
}

/** The funnel rows for a scope: each stage's count and its share of applications. */
export function funnelRows(view) {
  if (!view) return [];
  const values = { applied: view.applied, ...(view.stages || {}) };
  return FUNNEL_STAGES
    .filter((stage) => stage.id === "applied" || view.stages)
    .map((stage) => ({ ...stage, value: number(values[stage.id]), share: percent(values[stage.id], view.applied) }));
}

/** "+3 vs last month", "−2 vs last month" or "Same as last month". */
export function monthChange(thisMonth, lastMonth) {
  const difference = number(thisMonth) - number(lastMonth);
  if (!difference) return { direction: "flat", label: "Same as last month" };
  return { direction: difference > 0 ? "up" : "down", label: `${difference > 0 ? "+" : "−"}${Math.abs(difference)} vs last month` };
}

/** Roles by applications, most first, each with its share of all applications. */
export function roleRanking(insights) {
  const programs = Array.isArray(insights?.programs) ? insights.programs : [];
  const total = programs.reduce((sum, program) => sum + number(insights?.roleStats?.[program.id]?.applied ?? insights?.byProgram?.[program.id]), 0);
  return programs
    .map((program, order) => {
      const applied = number(insights?.roleStats?.[program.id]?.applied ?? insights?.byProgram?.[program.id]);
      return { id: program.id, name: program.name, accent: program.accent || DEFAULT_ACCENT, applied, share: percent(applied, total), order };
    })
    .sort((a, b) => b.applied - a.applied || a.order - b.order);
}

/** A role's name without the trailing " Intern", for tight spots such as chips and the activity feed. */
export function shortRoleName(name) {
  return String(name || "").trim().replace(/\s+Intern$/i, "");
}
