import { activityEventCsv, activitySummaryCsv } from "./activity.mjs";

const day = () => new Date().toISOString().slice(0, 10);

/** The teams file, one line per member. Also behind the Teams page's own Download. */
export function teamsCsv(rows) {
  return {
    headers: ["Team", "Batch", "Program", "Status", "Member", "Email", "College", "GitHub", "Team lead", "Mentor", "Projects"],
    rows: (rows || []).map(row => [row.team, row.batch, row.program, row.status, row.member, row.email, row.college, row.github, row.lead, row.mentor, row.projects]),
  };
}

/** What an approved download card brings back, as the same file the dashboard's Export buttons make. */
export function downloadTable({ kind, name, rows }, programs = []) {
  const table = kind === "teams" ? teamsCsv(rows) : kind === "activity_summary" ? activitySummaryCsv(rows, programs) : activityEventCsv(rows, programs);
  return { name: `${name}${kind === "teams" ? `-${day()}` : ""}.csv`, ...table };
}
