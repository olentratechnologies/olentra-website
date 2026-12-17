import type { ClientSession } from "mongodb";
import type { CollectionFactory, InternshipRow } from "../../infrastructure/database/collections";
import { DomainError } from "../../shared/errors";
import { id } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import type { DataScope, TestDirectory } from "../../shared/test-scope";
import { auditDecision } from "../audit/decision-audit";
import { parseGithubRepo } from "../github/github-app";
import { DEFAULT_ROLE } from "../github/repository-roles.mjs";
import { markTeamRevocations } from "../github/team-revocations";
import { dropAccess, linkIsFor, requireLinkVersion, resolveLink, withoutTeam, type ResourceTeam } from "./link-audience";
import { checkRoleChange, MAX_PROJECT_LINKS, validateLink } from "./link-input";

type Context = {
  collection: CollectionFactory; session: ClientSession; project: InternshipRow;
  resourceTeams: ResourceTeam[]; tests: TestDirectory; view: DataScope;
};

/** Guard the live assignment and conflict with concurrent team changes, including archive. */
export async function requireResourceTeams(ctx: Context, ids: string[], previous: string[] = []) {
  const { collection, session, project, resourceTeams, tests, view } = ctx;
  if (!ids.length && !previous.length) return;
  const testIds = await tests.ids();
  const expected = view === "test";
  const projectTest = project.test === true || project.team?.some((member: string) => testIds.has(member));
  if (Boolean(projectTest) !== expected || project.team?.some((member: string) => testIds.has(member) !== expected)) {
    throw new DomainError("CONFLICT", "Choose a project in the current data mode.");
  }
  for (const teamId of new Set([...ids, ...previous])) {
    const team = resourceTeams.find(item => item.id === teamId);
    if (!team || (!previous.includes(teamId) && team.status !== "Active")) throw new DomainError("CONFLICT", "Choose an active team assigned to this project.");
    if (!team.canShare) throw new DomainError("FORBIDDEN", "You can only share resources with teams you manage in full.");
    const current = await collection("teams").findOneAndUpdate(
      { _id: teamId, projectIds: project._id, status: team.status },
      { $inc: { revision: 1 } }, { session, projection: { test: 1, members: 1 } },
    );
    if (!current || Boolean(current.test || current.members?.some((member: string) => testIds.has(member))) !== expected ||
        current.members?.some((member: string) => testIds.has(member) !== expected)) {
      throw new DomainError("CONFLICT", "Choose a team in the same data mode as the project.");
    }
  }
}

export function resourceKey(link: any) {
  const repo = link.kind === "repository" ? parseGithubRepo(link.url) : null;
  if (repo) return `github:${repo.owner}/${repo.repo}`;
  try { return new URL(link.url).href; } catch { return link.url; }
}

/** A single notice per newly eligible intern, even for a mixed batch of repositories and docs. */
export async function notifyShared(collection: CollectionFactory, session: ClientSession, project: InternshipRow, recipients: string[]) {
  if (!recipients.length) return;
  const createdOn = new Date().toISOString();
  await collection("notifications").insertMany(recipients.map(applicationId => ({
    _id: id("NTF"), recipientRole: "intern", applicationId, createdOn,
    title: "New project resources", body: `Resources were shared with you on ${project.name}.`,
    href: `/intern/portal/projects/${encodeURIComponent(project._id)}`,
  })), { session });
}

/** A single transactional project write. Existing links stay authoritative for roles and per-person settings. */
export async function changeTeamShares(ctx: Context, params: Record<string, any>, actor: Principal, remove: boolean) {
  const { collection, session, project, resourceTeams } = ctx;
  const { links: inputs = [], linkIds = [], teamId, expectedVersions = {} } = params;
  if (typeof teamId !== "string" || !teamId || !Array.isArray(inputs) || !Array.isArray(linkIds) || !expectedVersions ||
      !linkIds.every(value => typeof value === "string" && value) || (remove && inputs.length) ||
      !(inputs.length + linkIds.length) || inputs.length + linkIds.length > MAX_PROJECT_LINKS) {
    throw new DomainError("INVALID_REQUEST", "Choose a team and between 1 and 20 resources.");
  }
  const target = resourceTeams.find(team => team.id === teamId);
  if (!target || target.status !== "Active") throw new DomainError("CONFLICT", "Choose an active team assigned to this project.");
  const recipients = target.members;
  const now = new Date().toISOString();
  const links: any[] = [...(project.links || [])];
  const keys = new Set<string>();
  const changes: { before?: any; after: any; lost: string[] }[] = [];
  const affected = new Set<string>();
  let created = 0, shared = 0, alreadyShared = 0;
  function unique(key: string) {
    if (keys.has(key)) throw new DomainError("INVALID_REQUEST", "A resource is listed twice. Choose it once.");
    keys.add(key);
  }
  function existing(before: any, pasted = false) {
    if (!before) throw new DomainError("CONFLICT", "A resource was removed. Reload this project.");
    unique(resourceKey(before));
    if (before.visibleToInterns === false) throw new DomainError("CONFLICT", "Staff-only resources must be changed on the project first.");
    const currentTeams: string[] = before.teamIds || [];
    if (remove && !currentTeams.includes(teamId)) throw new DomainError("CONFLICT", "This resource is no longer shared with this team.");
    if (!remove && (currentTeams.includes(teamId) || (!currentTeams.length && !Array.isArray(before.members)))) {
      alreadyShared++;
      return;
    }
    // A pasted URL names the resource, not a version the sender has seen. Adding a team to the
    // stored audience keeps everyone already there, so only a selected resource can be stale.
    if (!pasted || expectedVersions[before.id] !== undefined) requireLinkVersion(before, expectedVersions[before.id]);
    if (!remove && before.kind === "repository") checkRoleChange(actor, before.role ?? DEFAULT_ROLE, DEFAULT_ROLE, before);
    const updated = remove ? withoutTeam(before, teamId) : {
      ...before, teamIds: [...currentTeams, teamId], audienceVersion: (before.audienceVersion || 0) + 1,
    };
    const oldLink = resolveLink(before, resourceTeams), nextLink = resolveLink(updated, resourceTeams);
    const changed = recipients.filter(member => linkIsFor(oldLink, member) !== linkIsFor(nextLink, member));
    for (const member of changed) affected.add(member);
    const lost = remove ? changed : [];
    const after = { ...dropAccess(updated, lost), updatedOn: now };
    links[links.indexOf(before)] = after;
    changes.push({ before, after, lost });
    shared++;
  }
  for (const linkId of linkIds) existing(links.find(link => link.id === linkId));
  for (const input of inputs) {
    if (input?.id || input?.members || input?.teamIds || input?.visibleToInterns === false) throw new DomainError("INVALID_REQUEST", "Add a new resource or select an existing resource.");
    const values = validateLink(input);
    const key = resourceKey(values);
    const previous = links.find(link => resourceKey(link) === key);
    if (previous) { existing(previous, true); continue; }
    unique(key);
    if (values.kind === "repository") checkRoleChange(actor, values.role ?? DEFAULT_ROLE, DEFAULT_ROLE, values);
    const after = { ...values, id: id("LNK"), members: [], teamIds: [teamId], audienceVersion: 1, access: {}, createdOn: now };
    links.push(after);
    changes.push({ after, lost: [] });
    for (const member of target.members) affected.add(member);
    created++;
  }
  if (links.length > MAX_PROJECT_LINKS) throw new DomainError("INVALID_REQUEST", "Keep at most 20 links on a project. Existing resources can be shared again without using a slot.");
  await requireResourceTeams(ctx, [teamId]);
  if (changes.length) {
    await collection("projects").updateOne({ _id: project._id }, { $set: { links } }, { session });
    for (const { before, after, lost } of changes) {
      if (lost.length) await markTeamRevocations(collection, session, project, before, lost);
      await auditDecision(collection("staff_audit"), session, actor, remove ? "project.link.unshareTeam" : "project.link.shareTeam", project._id, {
        teamId, teamName: target.name, linkId: after.id, label: after.label, kind: after.kind,
        created: !before, ...(after.kind === "repository" ? { role: after.role ?? DEFAULT_ROLE } : {}),
      });
    }
    if (!remove) await notifyShared(collection, session, project, [...affected]);
  }
  const connectedCount = await collection("applications").countDocuments({ _id: { $in: target.members }, "githubAccount.login": { $exists: true } }, { session });
  return { id: project._id, created, shared: remove ? 0 : shared, unshared: remove ? shared : 0, alreadyShared, recipientCount: target.members.length, connectedCount, affectedApplications: [...affected] };
}
