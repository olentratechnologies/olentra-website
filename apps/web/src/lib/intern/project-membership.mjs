/**
 * One intern's place on a shared project: their own progress, and what removing
 * them would delete. Everything here is about that intern's tasks only.
 */

/** Their progress from their task counts (task.list `counts.statuses` and `total`): approved ÷ all. */
export function internProgress(statuses = {}, total) {
  const counted = Object.values(statuses || {}).reduce((sum, count) => sum + (Number(count) || 0), 0);
  const all = Number.isFinite(total) ? total : counted;
  const approved = Math.min(all, Number(statuses?.Approved) || 0);
  return { approved, total: all, open: all - approved, percent: all ? Math.round((approved / all) * 100) : 0 };
}

/** How many of their tasks a removal deletes and keeps: "keepApproved" keeps approved work, "deleteAll" removes it all. */
export function removalSummary(statuses = {}, total, work = "keepApproved") {
  const { approved, total: all } = internProgress(statuses, total);
  const deleted = work === "deleteAll" ? all : all - approved;
  return { deleted, kept: all - deleted };
}

/** "3 tasks", "1 task". */
export const tasksLabel = count => `${count} ${count === 1 ? "task" : "tasks"}`;

/** Links this intern can use: not staff-only, and either for everyone or chosen for them. */
export const linkIsForIntern = (link, applicationId) => link?.visibleToInterns !== false && (!Array.isArray(link?.members) || link.members.includes(applicationId));

/** A link only this intern can use, so it can be changed from their page without affecting anyone else. */
export const linkIsOnlyFor = (link, applicationId) => link?.visibleToInterns !== false && Array.isArray(link?.members) && link.members.length === 1 && link.members[0] === applicationId;
