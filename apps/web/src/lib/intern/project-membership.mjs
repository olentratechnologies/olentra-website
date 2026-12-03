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

/** "owner/repo" in lower case for a github.com link, or "" for anything else. */
export function repositoryKey(url) {
  try {
    const parsed = new URL(String(url || ""));
    if (!/^(www\.)?github\.com$/i.test(parsed.hostname)) return "";
    const [owner, repo] = parsed.pathname.split("/").filter(Boolean);
    return owner && repo ? `${owner}/${repo.replace(/\.git$/i, "")}`.toLowerCase() : "";
  } catch { return ""; }
}

/**
 * What choosing a repository does for this audience. "added": they can already use it.
 * "shared": it's on the project for other interns, so choosing it adds this intern to that link
 * with their own access. "new": it isn't on the project yet. Without an intern (the project page),
 * any link to the repository counts as added: more interns are added from its access panel.
 */
export function repositoryChoice(repoUrl, links = [], applicationId = null) {
  const key = repositoryKey(repoUrl);
  const same = key ? links.filter(link => repositoryKey(link?.url) === key) : [];
  if (!same.length) return { state: "new", link: null };
  if (!applicationId) return { state: "added", link: same[0] };
  const mine = same.find(link => linkIsForIntern(link, applicationId));
  if (mine) return { state: "added", link: mine };
  return { state: "shared", link: same.find(link => link.visibleToInterns !== false) || same[0] };
}

/** Links on the project this intern can't use yet (staff-only ones included), for "Give access". */
export const linksNotFor = (links = [], applicationId) => links.filter(link => !linkIsForIntern(link, applicationId));

/** How many interns a link is for: "everyone" when it's open to the whole team, otherwise a count. */
export function linkAudienceSize(link) {
  if (link?.visibleToInterns === false) return 0;
  return Array.isArray(link?.members) ? link.members.length : "everyone";
}
