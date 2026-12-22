import { linkIsFor } from "./repository-roles.mjs";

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
/** The same for a project that is submitted whole, where the count can hold the project itself: "1 piece of work". */
export const workLabel = project => project?.handIn === "project" ? count => `${count} ${count === 1 ? "piece" : "pieces"} of work` : tasksLabel;

/** Use the same audience rule as GitHub synchronization and portal snapshots. */
export const linkIsForIntern = linkIsFor;

/** A link only this intern can use, so it can be changed from their page without affecting anyone else. */
export const linkIsOnlyFor = (link, applicationId) => link?.teamIds === undefined && link?.visibleToInterns !== false && Array.isArray(link?.members) && link.members.length === 1 && link.members[0] === applicationId;

export function linkAudienceMode(link) {
  if (link.visibleToInterns === false) return "staff";
  if (link.teamIds?.length) return link.members?.length ? "mixed" : "teams";
  return Array.isArray(link.members) ? "selected" : "all";
}

/** Only explicit recipients are editable. Resolved team members are derived on the server. */
export function projectLinkInput(link, mode = linkAudienceMode(link)) {
  return {
    ...(link.id ? { id: link.id } : {}),
    kind: link.kind, label: link.label.trim(), url: link.url.trim(), note: (link.note || "").trim(),
    ...(link.kind === "repository" && link.role ? { role: link.role } : {}),
    visibleToInterns: mode !== "staff",
    teamIds: mode === "teams" || mode === "mixed" ? link.teamIds || [] : [],
    ...(mode === "selected" || mode === "mixed" ? { members: link.members || [] } : mode === "teams" ? { members: [] } : {}),
    audienceVersion: link.audienceVersion || 0,
  };
}

export function audienceProblem(link, mode) {
  if ((mode === "teams" || mode === "mixed") && !link.teamIds?.length) return "Choose at least one team.";
  if ((mode === "selected" || mode === "mixed") && !link.members?.length) return "Choose at least one intern.";
  return "";
}

/** The preview counts direct and team recipients once even if they overlap. */
export function previewRecipients(link, resourceTeams = []) {
  const result = new Set(link.members);
  for (const team of resourceTeams) {
    if (team.status !== "Active" || !link.teamIds?.includes(team.id)) continue;
    for (const id of team.members) result.add(id);
  }
  return result;
}

export function canEditAudience(link, resourceTeams = []) {
  if (link.teamIds === undefined) return true;
  return Array.isArray(link.teamIds) && link.teamIds.length > 0 &&
    link.teamIds.every(id => resourceTeams.some(team => team.id === id && team.canShare !== false));
}

/** An inherited recipient cannot lose the link through an individual removal. */
export function inheritsLink(link, applicationId, resourceTeams = []) {
  if (!link.teamIds?.length || !linkIsFor(link, applicationId)) return false;
  return !link.members?.includes(applicationId) || resourceTeams.some(team =>
    team.status === "Active" && link.teamIds.includes(team.id) && team.members.includes(applicationId));
}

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
  const shared = same.find(link => link.visibleToInterns !== false);
  return shared ? { state: "shared", link: shared } : { state: "staff", link: null };
}

/** Links on the project this intern can't use yet (staff-only ones included), for "Give access". */
export const linksNotFor = (links = [], applicationId) => links.filter(link => !linkIsForIntern(link, applicationId));

/** How many interns a link is for: "everyone" when it's open to the project, otherwise a count. */
export function linkAudienceSize(link) {
  if (link?.visibleToInterns === false) return 0;
  if (link?.teamIds !== undefined) return link.resolvedMemberIds?.length ?? link.members?.length ?? 0;
  return Array.isArray(link?.members) ? link.members.length : "everyone";
}
