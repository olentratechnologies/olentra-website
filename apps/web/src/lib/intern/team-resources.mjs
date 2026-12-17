import { repositoryKey } from "./project-membership.mjs";
import { DEFAULT_ROLE, isElevated } from "./repository-roles.mjs";

export const MAX_PROJECT_LINKS = 20;

/** Only a team assignment (not a coincidentally identical list of individuals) follows new members. */
export function resourceScope(link, teamId) {
  if (link.visibleToInterns === false) return "staff";
  if (link.teamIds?.includes(teamId)) return "team";
  if (link.teamIds?.length || Array.isArray(link.members)) return "restricted";
  return "project";
}

export function teamResourceView(team, project) {
  const onProject = new Set(project.team);
  const scoped = project.resourceTeams?.find(item => item.id === team.id);
  const statuses = new Map(project.teamInterns?.map(row => [row.applicationId, row.status]));
  const people = new Map(project.members?.map(person => [person.id, person]));
  const recipients = team.status !== "Active" ? [] : team.members
    .filter(member => onProject.has(member.id) && (scoped ? scoped.members.includes(member.id) : (statuses.get(member.id) ?? member.internStatus) === "Active"))
    .map(member => {
      const person = people.get(member.id);
      return { ...member, githubAccount: person?.githubAccount || (member.githubLogin ? { login: member.githubLogin } : null) };
    });
  const links = project.links || [];
  const shared = links.filter(link => ["project", "team"].includes(resourceScope(link, team.id)));
  const available = links.filter(link => resourceScope(link, team.id) === "restricted");
  const disconnected = recipients.filter(member => !member.githubAccount?.login);
  return { recipients, disconnected, shared, available, remaining: MAX_PROJECT_LINKS - links.length };
}

export const requiresAdmin = link => link.kind === "repository" && isElevated(link.role);

function identity(link) {
  const repo = link.kind === "repository" && repositoryKey(link.url);
  if (repo) return `github:${repo}`;
  try { return new URL(link.url).href; } catch { return ""; }
}

export function draftConflict(link, drafts, existing, teamId) {
  const key = identity(link);
  if (!key) return "";
  if (drafts.some(item => item !== link && identity(item) === key)) return "This resource appears twice in your selection.";
  const match = existing.find(item => identity(item) === key);
  if (!match) return "";
  switch (resourceScope(match, teamId)) {
    case "staff": return "This link is staff only. Review it on the project.";
    case "restricted": return `Already on this project. Choose “${match.label}” under Use existing.`;
    default: return "This resource is already shared with this team.";
  }
}

/** Keep the versions from selection time so a realtime update cannot silently change the request. */
export function teamResourceRequest(projectId, teamId, selected, drafts) {
  return {
    projectId, teamId,
    linkIds: selected.map(item => item.id),
    expectedVersions: Object.fromEntries(selected.map(item => [item.id, item.audienceVersion ?? 0])),
    ...(drafts && { links: drafts.map(link => ({
      kind: link.kind, label: link.label.trim(), url: link.url.trim(), note: (link.note || "").trim(),
      ...(link.kind === "repository" ? { role: link.ownerType === "User" ? DEFAULT_ROLE : link.role || DEFAULT_ROLE } : {}),
    })) }),
  };
}
