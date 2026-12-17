import type { ClientSession } from "mongodb";
import type { CollectionFactory } from "../../infrastructure/database/collections";
import { DomainError } from "../../shared/errors";
import { linkIsFor } from "../github/repository-roles.mjs";
import { markTeamRevocations } from "../github/team-revocations";

export { linkIsFor };

type Collections = CollectionFactory;
export type ResourceTeam = { id: string; name: string; status: string; members: string[]; canShare: boolean };

/** The database stores only explicit people and team IDs. Never write the derived audience back. */
export function resolveLink(link: any, teams: ResourceTeam[]) {
  if (!link || !Object.hasOwn(link, "teamIds")) return link;
  const ids = new Set<string>(Array.isArray(link.members) ? link.members : []);
  for (const team of teams) {
    if (team.status === "Active" && Array.isArray(link.teamIds) && link.teamIds.includes(team.id)) {
      for (const id of team.members) ids.add(id);
    }
  }
  return { ...link, resolvedMemberIds: [...ids] };
}

/**
 * Resolve a page of projects in two batched reads. teamSources only records who
 * added a person, so it cannot authorize a link for a direct project member.
 * Both the team and the project must still record the assignment.
 */
export async function resolveProjectAudiences(projects: any[], collection: Collections, session?: ClientSession, scope: string[] | null = null): Promise<any[]> {
  const ids = [...new Set<string>(projects.flatMap(project => project.teamIds || []))];
  const teams = ids.length ? await collection("teams").find({ _id: { $in: ids } }, {
    session, projection: { name: 1, status: 1, members: 1, projectIds: 1 },
  }).toArray() : [];
  const memberIds = [...new Set<string>(teams.flatMap(team => team.members || []))];
  const active = new Set(memberIds.length ? (await collection("interns").find({ applicationId: { $in: memberIds }, status: "Active" }, {
    session, projection: { applicationId: 1 },
  }).toArray()).map(row => row.applicationId) : []);
  const byId = new Map(teams.map(team => [team._id, team]));
  const allowed = scope && new Set(scope);
  return projects.map(project => {
    if (!project.teamIds?.length && !project.links?.some((link: any) => link.teamIds)) return project;
    const resourceTeams: ResourceTeam[] = [];
    for (const id of project.teamIds || []) {
      const team = byId.get(id);
      if (!team?.projectIds?.includes(project._id ?? project.id)) continue;
      const roster: string[] = team.members || [];
      if (allowed && !roster.some(member => allowed.has(member))) continue;
      const members = team.status === "Active" ? roster.filter(member => active.has(member) && project.team?.includes(member)) : [];
      resourceTeams.push({ id, name: team.name, status: team.status, members: allowed ? members.filter(member => allowed.has(member)) : members, canShare: !allowed || roster.every(member => allowed.has(member)) });
    }
    const links = (project.links || []).map((link: any) => resolveLink(link, resourceTeams)).filter((link: any) =>
      !allowed || !link.teamIds || (link.teamIds.every((id: string) => resourceTeams.some(team => team.id === id && team.canShare)) && link.resolvedMemberIds.every((id: string) => allowed.has(id))));
    return { ...project, resourceTeams, links };
  });
}

export function requireLinkVersion(link: any, expected: unknown) {
  if ((expected !== undefined || link.teamIds) && (link.audienceVersion ?? 0) !== expected) {
    throw new DomainError("CONFLICT", "This resource changed. Reload it and check who can use it before saving.");
  }
}

export function dropAccess(link: any, removed: string[]) {
  if (!removed.length) return link;
  const keep = (records: any) => Object.fromEntries(Object.entries(records || {}).filter(([id]) => !removed.includes(id)));
  return { ...link, access: keep(link.access), ...(link.overrides ? { overrides: keep(link.overrides) } : {}) };
}

/** Removing the final explicit grant must never open the link to the whole project. */
export function withoutTeam(link: any, teamId: string) {
  if (!link.teamIds?.includes(teamId)) return link;
  const next = { ...link, teamIds: link.teamIds.filter((id: string) => id !== teamId), audienceVersion: (link.audienceVersion || 0) + 1 };
  if (!next.teamIds.length) {
    delete next.teamIds;
    if (!next.members?.length) { delete next.members; next.visibleToInterns = false; }
  }
  return next;
}

export function linksWithout(links: any[], removed: string[]) {
  return links.map((link: any) => {
    const next = { ...dropAccess(link, removed) };
    if (Array.isArray(link.members)) {
      next.members = link.members.filter((id: string) => !removed.includes(id));
      if (next.members.length !== link.members.length) next.audienceVersion = (link.audienceVersion || 0) + 1;
      if (!next.members.length && !link.teamIds?.length) { delete next.members; next.visibleToInterns = false; }
    }
    return next;
  });
}

/** Called with the pre-change project in the membership transaction. */
export async function recordProjectDepartures(collection: Collections, session: ClientSession, project: any, removed: string[]) {
  if (!removed.length || !project.links?.some((link: any) => link.kind === "repository")) return;
  const [before] = await resolveProjectAudiences([project], collection, session);
  for (const link of before.links) {
    if (link.kind === "repository") await markTeamRevocations(collection, session, project, link, removed.filter(id => linkIsFor(link, id)));
  }
}
