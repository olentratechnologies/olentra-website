import { applicationScope, createTestDirectory, dataScope, type DataScope, type TestDirectory } from "../../shared/test-scope";
import type { ClientSession, Collection } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import type { InternshipRow } from "../../infrastructure/database/collections";
import { can } from "../access/policy";
import { mentoringRoleIds, mentorScope } from "../access/mentor-scope";
import { auditDecision } from "../audit/decision-audit";
import { dropAccess, linkIsFor, linksWithout, resolveProjectAudiences, withoutTeam } from "../lifecycle/link-audience";
import { markTeamRevocations } from "../github/team-revocations";
import { validCivilDate } from "../programs/schedule.mjs";
import { TEAM_READ_METHODS, TEAM_WRITE_METHODS } from "./team-methods";
import { LEFTOVERS, MIXES, TEAM_SIZE_MAX, TEAM_SIZE_MIN, planTeams, type Leftover, type Mix } from "./team-planner";
import { libraryAssignmentRunning, queueProjectEmails, type EnqueueProjectEmail } from "../lifecycle/project-emails";
import { REAL_WORK, syncProjectWork } from "../lifecycle/project-work";

type Row = InternshipRow;
type Transact = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
type Announcement = { id: string; title: string; body: string; pinned: boolean; createdOn: string };
const MILESTONE_STATUSES = ["Planned", "In progress", "Completed"] as const;
type Milestone = { id: string; title: string; projectId: string | null; ownerId: string | null; dueOn: string; status: typeof MILESTONE_STATUSES[number] };
type Counts = { total: number; approved: number; underReview: number };
type TaskGroup = Counts & { id: string; title: string; projectId: string; dueOn: string | null; myTaskId: string | null; myStatus: string | null };

const READ = TEAM_READ_METHODS, WRITE = TEAM_WRITE_METHODS;
export const TEAM_METHODS = new Set([...READ, ...WRITE]);

/** Whether a staff member may use a team command. Roles from before teams existed keep working through their project permissions. */
export function canUseTeams(actor: Principal | null, write: boolean) {
  if (actor?.role !== "company") return false;
  return write ? can(actor, "teams.manage") || can(actor, "projects.manage") : can(actor, "teams.read") || can(actor, "projects.read");
}

const PROJECT_TEAM_MAX = 100;
const MAX_TEAMS_PER_REQUEST = 200;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const validId = (value: unknown) => typeof value === "string" && /^[\w-]{1,80}$/.test(value);
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 120);
const nameKey = (value: string) => value.toLowerCase().replace(/\s+/g, " ");

function contentText(value: unknown, label: string, max: number) {
  const result = text(value);
  if (!result || result.length > max) throw new DomainError("INVALID_REQUEST", `Enter ${label} of up to ${max} characters.`);
  return result;
}

function contentId(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  if (!validId(value)) throw new DomainError("INVALID_REQUEST", "Choose a valid record.");
  return value as string;
}

function announcementRows(team: Row): Announcement[] { return team.announcements || []; }
function milestoneRows(team: Row): Milestone[] { return team.milestones || []; }

function visibleAnnouncements(team: Row) {
  return announcementRows(team)
    .map(({ id, title, body, pinned, createdOn }) => ({ id, title, body, pinned, createdOn }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdOn.localeCompare(a.createdOn) || a.id.localeCompare(b.id));
}

function visibleMilestones(team: Row, people: ReadonlyMap<string, { name: string }>, projectIds?: ReadonlySet<string>) {
  return milestoneRows(team)
    .filter(item => !projectIds || !item.projectId || projectIds.has(item.projectId))
    .map(({ id, title, projectId, ownerId, dueOn, status }) => ({ id, title, projectId, ownerId, ownerName: ownerId ? people.get(ownerId)?.name ?? null : null, dueOn, status }))
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id.localeCompare(b.id));
}

function countTasks(counts: Counts, status: string, count: number) {
  counts.total += count;
  if (status === "Approved") counts.approved += count;
  if (status === "Under review") counts.underReview += count;
}

function teamName(value: unknown) {
  const name = text(value).replace(/\s+/g, " ");
  if (!name || name.length > 80) throw new DomainError("INVALID_REQUEST", "Give the team a name of up to 80 characters.");
  return name;
}
function memberList(value: unknown, max = TEAM_SIZE_MAX) {
  if (!Array.isArray(value) || value.some(item => !validId(item))) throw new DomainError("INVALID_REQUEST", "Choose valid interns.");
  const members = [...new Set(value as string[])];
  if (members.length > max) throw new DomainError("INVALID_REQUEST", `A team can have at most ${max} members.`);
  return members;
}

/** A standup for a team being built: kept with the teams, so both are saved or neither is. */
export type PlannedStandup = { teamId: string; title: string; memberCount: number; days: string[]; startTime: string; durationMinutes: number };
const STANDUP_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export function createTeams({ collection, transact, tests = createTestDirectory(collection("applications")), planStandups, enqueueEmail }: {
  collection: (name: string) => Collection<Row>; transact: Transact; tests?: TestDirectory;
  planStandups?: (items: PlannedStandup[], actor: Principal, session: ClientSession) => Promise<unknown>;
  /** Queues an intern email (applicantStatus) inside the caller's transaction. */
  enqueueEmail?: EnqueueProjectEmail;
}) {
  const teams = collection("teams"), memberships = collection("team_memberships"), interns = collection("interns");
  const applications = collection("applications"), projects = collection("projects"), tasks = collection("tasks");
  const settings = collection("settings"), events = collection("events"), audit = collection("staff_audit");
  const notifications = collection("notifications"), accounts = collection("accounts");

  async function initialize() {
    await Promise.all([
      teams.createIndex({ status: 1, batch: 1, createdOn: -1 }),
      teams.createIndex({ members: 1 }),
      teams.createIndex({ projectIds: 1 }),
      memberships.createIndex({ teamId: 1 }),
    ]);
  }

  async function readSettings(session?: ClientSession) {
    const row = await settings.findOne({ _id: "teams" }, session ? { session } : {});
    const size = Number(row?.size);
    return {
      size: Number.isInteger(size) && size >= TEAM_SIZE_MIN && size <= TEAM_SIZE_MAX ? size : 5,
      leftover: (LEFTOVERS as string[]).includes(row?.leftover) ? row!.leftover as Leftover : "smaller" as Leftover,
    };
  }

  async function people(ids: string[], session?: ClientSession, staff = true) {
    if (!ids.length) return new Map<string, any>();
    const rows = await applications.find({ _id: { $in: ids } }, { ...(session ? { session } : {}), projection: { name: 1, email: 1, college: 1, program: 1, programId: 1, initials: 1, avatarColor: 1, githubAccount: 1 } }).toArray();
    return new Map(rows.map(row => [row._id, {
      id: row._id, name: String(row.name || "Intern"), initials: row.initials, avatarColor: row.avatarColor,
      githubLogin: row.githubAccount?.login || null,
      ...(staff ? { email: row.email, college: row.college || "", program: row.program || "" } : {}),
    }]));
  }

  /** A test team (made in Test mode, or with test accounts in it) only ever holds test accounts; a real team only real interns. */
  async function teamIsTest(team: Row) {
    if (team.test === true) return true;
    const testIds = await tests.ids();
    return (team.members || []).some((member: string) => testIds.has(String(member)));
  }
  async function requireKind(ids: string[], test: boolean) {
    if ((await tests.keep(ids, test ? "test" : "real")).length !== ids.length) throw new DomainError("CONFLICT", test ? "A test team can only have test accounts." : "Test accounts can't join real teams. Use Test mode.");
  }
  /** Teams filter for the current mode. */
  async function teamScope(view: DataScope) {
    const testIds = [...await tests.ids()];
    return view === "test" ? { $or: [{ test: true }, { members: { $in: testIds } }] } : { test: { $ne: true }, members: { $nin: testIds } };
  }
  async function requireActive(ids: string[], session: ClientSession) {
    if (!ids.length) return;
    const rows = await interns.find({ applicationId: { $in: ids }, status: "Active" }, { session, projection: { applicationId: 1 } }).toArray();
    if (rows.length === ids.length) return;
    const active = new Set(rows.map(row => row.applicationId));
    const names = await people(ids.filter(id => !active.has(id)), session);
    throw new DomainError("CONFLICT", `Only active interns can join a team: ${[...names.values()].map(person => person.name).slice(0, 5).join(", ") || "some of the chosen people aren't active"}.`);
  }

  /** One active team per intern, enforced by a unique key per intern so concurrent requests can't both succeed. */
  async function claim(ids: string[], teamId: string, session: ClientSession) {
    if (!ids.length) return;
    const taken = await memberships.find({ _id: { $in: ids }, teamId: { $ne: teamId } }, { session }).toArray();
    if (taken.length) {
      const [names, owners] = await Promise.all([people(taken.map(row => row._id), session), teams.find({ _id: { $in: taken.map(row => row.teamId) } }, { session, projection: { name: 1 } }).toArray()]);
      const teamNames = new Map(owners.map(row => [row._id, row.name]));
      throw new DomainError("CONFLICT", `Already in another team: ${taken.slice(0, 5).map(row => `${names.get(row._id)?.name || "Intern"} (${teamNames.get(row.teamId) || "a team"})`).join(", ")}.`);
    }
    try {
      await memberships.insertMany(ids.map(applicationId => ({ _id: applicationId, teamId, since: new Date() })), { session });
    } catch (error: any) {
      if (error?.code === 11000) throw new DomainError("CONFLICT", "Someone just added one of these interns to another team. Reload and try again.");
      throw error;
    }
  }
  const release = (ids: string[], teamId: string, session: ClientSession) => ids.length ? memberships.deleteMany({ _id: { $in: ids }, teamId }, { session }) : Promise.resolve();

  /** Adds team members to the team's projects, recording that the team put them there. */
  async function addToProjects(teamId: string, projectIds: string[], members: string[], actor: Principal | null, session: ClientSession) {
    for (const projectId of projectIds) {
      const project = await projects.findOne({ _id: projectId }, { session, projection: { team: 1, name: 1, assignmentId: 1 } });
      if (!project) continue;
      const current = new Set<string>(project.team || []);
      const added = members.filter(member => !current.has(member));
      if (!added.length) continue;
      if (current.size + added.length > PROJECT_TEAM_MAX) throw new DomainError("CONFLICT", `${project.name} can have at most ${PROJECT_TEAM_MAX} members.`);
      await projects.updateOne({ _id: projectId }, { $addToSet: { team: { $each: added } }, $set: Object.fromEntries(added.map(member => [`teamSources.${member}`, teamId])) } as any, { session });
      await syncProjectWork(collection, projectId, session);
      if (enqueueEmail && !await libraryAssignmentRunning(collection, project.assignmentId, actor, session)) await queueProjectEmails(collection, enqueueEmail, projectId, added, session);
    }
    if (members.length) await interns.updateMany({ applicationId: { $in: members }, status: "Active" }, { $inc: { revision: 1 } }, { session });
  }

  /**
   * Takes members off the team's projects, but only where the team added them; people added to a
   * project directly stay. Unfinished work blocks it, as it does when editing a project team.
   */
  async function removeFromProjects(teamId: string, projectIds: string[], members: string[], session: ClientSession,
    change: "leave" | "detach" | "suspend" = "leave", transfer?: Row | null) {
    if (!projectIds.length) return;
    const rows = await projects.find({ _id: { $in: projectIds } }, { session, projection: { team: 1, teamIds: 1, test: 1, name: 1, links: 1, teamSources: 1 } }).toArray();
    const resolved = await resolveProjectAudiences(rows, collection, session);
    for (const [index, project] of rows.entries()) {
      const movingWithinProject = transfer?.projectIds?.includes(project._id);
      const sourced = members.filter(member => project.teamSources?.[member] === teamId && project.team?.includes(member));
      const removed = change === "suspend" || movingWithinProject ? [] : sourced;
      if (removed.length) {
        const open = await tasks.find({ projectId: project._id, applicationId: { $in: removed }, status: { $ne: "Approved" }, ...REAL_WORK }, { session, projection: { title: 1, applicationId: 1 } }).limit(5).toArray();
        if (open.length) {
          const names = await people([...new Set(open.map(task => String(task.applicationId)))], session);
          throw new DomainError("CONFLICT", `Unfinished tasks on ${project.name} keep ${[...names.values()].map(person => person.name).join(", ")} on the project: ${open.map(task => `“${task.title}”`).join(", ")}. Approve or delete them first.`);
        }
      }
      const set: Record<string, unknown> = {};
      if (movingWithinProject) for (const member of sourced) set[`teamSources.${member}`] = transfer!._id;
      // Direct project members can also lose a team grant. Keep independent grants,
      // and keep pauses, expiry dates and roles during a temporary archive.
      if (project.links?.length && (removed.length || project.links.some((link: any) => link.teamIds?.includes(teamId)))) {
        const links = linksWithout(project.links, removed);
        for (const [i, link] of resolved[index].links.entries()) {
          const losesTeam = link.teamIds?.includes(teamId) && !(movingWithinProject && link.teamIds?.includes(transfer?._id));
          const lost = members.filter(member => project.team.includes(member) && linkIsFor(link, member) &&
            (removed.includes(member) || (losesTeam && !link.members?.includes(member))));
          await markTeamRevocations(collection, session, project, link, lost);
          if (change === "detach") links[i] = withoutTeam(links[i], teamId);
          if (lost.length) {
            const cleaned = dropAccess(links[i], lost);
            if (change === "suspend" && link.overrides) cleaned.overrides = link.overrides;
            links[i] = cleaned;
          }
        }
        set.links = links;
      }
      if (removed.length || Object.keys(set).length) await projects.updateOne({ _id: project._id }, {
        ...(removed.length ? { $pull: { team: { $in: removed } }, $unset: Object.fromEntries(removed.map(member => [`teamSources.${member}`, ""])) } : {}),
        ...(Object.keys(set).length ? { $set: set } : {}),
      } as any, { session });
      if (removed.length) await syncProjectWork(collection, project._id, session);
    }
    if (members.length && change !== "suspend") await interns.updateMany({ applicationId: { $in: members }, status: "Active" }, { $inc: { revision: 1 } }, { session });
  }

  async function uniqueName(name: string, batch: string, exceptId: string | null, session: ClientSession) {
    const others = await teams.find({ status: "Active", batch, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }, { session, projection: { nameKey: 1 } }).toArray();
    if (others.some(row => row.nameKey === nameKey(name))) throw new DomainError("CONFLICT", `There's already a team called “${name}” in this batch.`);
  }

  async function activeTeam(teamId: unknown, session: ClientSession) {
    const team = await teams.findOne({ _id: text(teamId) }, { session });
    if (!team) throw new DomainError("NOT_FOUND", "This team no longer exists.");
    if (team.status !== "Active") throw new DomainError("CONFLICT", "Restore this team before changing it.");
    return team;
  }

  async function record(type: string, applicationIds: string[], session: ClientSession) {
    await events.insertOne({ _id: id("EVT"), type, applicationIds: [...new Set(applicationIds)], createdAt: new Date() }, { session });
  }

  /** In-app notices to interns about their team. */
  async function tell(applicationIds: string[], title: string, body: string, href: string, session: ClientSession) {
    const ids = [...new Set(applicationIds)];
    if (!ids.length) return;
    const createdOn = new Date().toISOString();
    await notifications.insertMany(ids.map(applicationId => ({ _id: id("NTF"), recipientRole: "intern", applicationId, title, body, href, createdOn })), { session });
  }

  /** A team's mentor becomes every member's mentor, through the same fields as assigning one intern. */
  async function applyMentor(team: Row, members: string[], session: ClientSession) {
    if (!team.mentorId || !members.length) return;
    await interns.updateMany({ applicationId: { $in: members } }, { $set: { mentorId: team.mentorId, mentorName: team.mentorName || "" }, $inc: { revision: 1 } }, { session });
  }

  /** An active staff member in a mentor role (the built-in Mentor or a custom mentor role). */
  async function requireMentor(mentorId: string, session: ClientSession) {
    const mentor = await accounts.findOne({ _id: mentorId, role: "company", staffRole: { $in: await mentoringRoleIds(collection("staff_roles")) }, disabled: { $ne: true } }, { session, projection: { name: 1 } });
    if (!mentor) throw new DomainError("INVALID_REQUEST", "Choose an active staff member in a mentor role.");
    return String(mentor.name || "");
  }

  /** Puts a team on a project: its active members join it, and are told. */
  async function putOnProject(team: Row, projectId: string, actor: Principal | null, session: ClientSession) {
    const project = await projects.findOne({ _id: projectId }, { session, projection: { name: 1, test: 1, team: 1 } });
    if (!project) throw new DomainError("NOT_FOUND", "This project no longer exists.");
    const testIds = await tests.ids();
    const projectTest = project.test === true || (project.team || []).some((member: string) => testIds.has(String(member)));
    if (projectTest !== await teamIsTest(team)) throw new DomainError("CONFLICT", "Test and real teams and projects can't be mixed.");
    if ((team.projectIds || []).includes(projectId)) throw new DomainError("CONFLICT", `${team.name} is already on ${project.name}.`);
    const active = (await interns.find({ applicationId: { $in: team.members || [] }, status: "Active" }, { session, projection: { applicationId: 1 } }).toArray()).map(row => String(row.applicationId));
    await addToProjects(team._id, [projectId], active, actor, session);
    await teams.updateOne({ _id: team._id }, { $addToSet: { projectIds: projectId }, $set: { updatedOn: new Date().toISOString() }, $inc: { revision: 1 } } as any, { session });
    await projects.updateOne({ _id: projectId }, { $addToSet: { teamIds: team._id } } as any, { session });
    await tell(active, team.solo ? "You have a new project" : "Your team has a new project", team.solo ? `You're now working on ${project.name}.` : `${team.name} is now working on ${project.name}.`, `/intern/portal/projects/${encodeURIComponent(projectId)}`, session);
    return String(project.name || "");
  }

  /** Approved and total tasks per team, counting team members' tasks on the team's projects. */
  async function progressFor(rows: Row[]) {
    const memberIds = [...new Set(rows.flatMap(row => row.members || []))], projectIds = [...new Set(rows.flatMap(row => row.projectIds || []))];
    const result = new Map<string, { approved: number; total: number }>();
    if (!memberIds.length || !projectIds.length) return result;
    const all = await tasks.find({ projectId: { $in: projectIds }, applicationId: { $in: memberIds } }, { projection: { projectId: 1, applicationId: 1, status: 1 } }).limit(20000).toArray();
    for (const row of rows) {
      const members = new Set(row.members || []), projectSet = new Set(row.projectIds || []);
      const mine = all.filter(task => members.has(task.applicationId) && projectSet.has(task.projectId));
      result.set(row._id, { approved: mine.filter(task => task.status === "Approved").length, total: mine.length });
    }
    return result;
  }

  /** Count each task only while both its project and its assignee belong to the team view. */
  async function internWork(team: Row, projectRows: Row[], applicationId: string) {
    const progress: Counts = { total: 0, approved: 0, underReview: 0 };
    const groups = new Map<string, TaskGroup>();
    if (!projectRows.length) return { progress, taskGroups: [] };
    const currentMembers = new Set<string>(team.members);
    const filter = { $or: projectRows.map(project => ({ projectId: project._id, applicationId: { $in: (project.team || []).filter((member: string) => currentMembers.has(member)) } })) };
    const [totals, rows] = await Promise.all([
      tasks.aggregate<{ _id: string; count: number }>([{ $match: filter }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
      tasks.find({ ...filter, teamId: team._id, teamTaskId: { $exists: true } }, {
        projection: { title: 1, projectId: 1, applicationId: 1, status: 1, dueOn: 1, teamTaskId: 1, teamTitle: 1, teamDueOn: 1 },
      }).sort({ _id: 1 }).toArray(),
    ]);
    for (const row of totals) countTasks(progress, row._id, row.count);
    for (const row of rows) {
      if (!row.teamTaskId) continue;
      const group = groups.get(row.teamTaskId) || {
        id: row.teamTaskId, title: row.teamTitle || "Team assignment", projectId: row.projectId, dueOn: row.teamDueOn || null,
        total: 0, approved: 0, underReview: 0, myTaskId: null, myStatus: null,
      };
      countTasks(group, row.status, 1);
      if (row.applicationId === applicationId) {
        group.myTaskId = row._id;
        group.myStatus = row.status;
        group.title = row.title;
        group.dueOn = row.dueOn || null;
      }
      groups.set(group.id, group);
    }
    const taskGroups = [...groups.values()].sort((a, b) => (a.dueOn || "9999").localeCompare(b.dueOn || "9999") || a.id.localeCompare(b.id));
    return { progress, taskGroups };
  }

  /** Active interns who aren't in any active team. */
  // `skills`: staff who may see intern profiles (interns.profiles) get each person's skills, to balance teams.
  async function unassigned(filters: { batch?: string; program?: string; search?: string; scope?: DataScope; skills?: boolean }) {
    const rows = await interns.find({ status: "Active", ...(filters.batch ? { batch: filters.batch } : {}) }, { projection: { applicationId: 1, batch: 1 } }).limit(5000).toArray();
    const ids = rows.map(row => String(row.applicationId));
    const taken = new Set((await memberships.find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray()).map(row => row._id));
    const free = ids.filter(applicationId => !taken.has(applicationId));
    const batchOf = new Map(rows.map(row => [String(row.applicationId), row.batch || ""]));
    const query: Record<string, unknown> = { _id: { $in: free }, ...applicationScope(filters.scope || "real") };
    if (filters.program) query.$or = [{ program: filters.program }, { programId: filters.program }];
    if (filters.search) query.name = { $regex: escaped(filters.search), $options: "i" };
    const found = await applications.find(query, { projection: { name: 1, email: 1, college: 1, program: 1, initials: 1, avatarColor: 1, githubAccount: 1, ...(filters.skills ? { skills: 1, aiScore: 1 } : {}) } }).toArray();
    return found
      .map(row => ({ id: row._id, name: String(row.name || "Intern"), email: row.email, college: row.college || "", program: row.program || "", batch: batchOf.get(row._id) || "", initials: row.initials, avatarColor: row.avatarColor, githubLogin: row.githubAccount?.login || null , ...(filters.skills ? { skills: Array.isArray(row.skills) ? row.skills.filter((skill: unknown) => typeof skill === "string").slice(0, 30) : [], aiScore: typeof row.aiScore === "number" ? row.aiScore : null } : {}) }))
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  }

  /** Team cards. `scope`: a mentor's interns; other mentors' members are left out (overall progress stays). */
  async function summaries(rows: Row[], scope: string[] | null = null) {
    const shown = (row: Row): string[] => (row.members || []).filter((member: string) => !scope || scope.includes(member));
    const memberIds = [...new Set(rows.flatMap(shown))];
    const projectIds = [...new Set(rows.flatMap(row => row.projectIds || []))];
    const [names, projectRows, progress] = await Promise.all([
      people(memberIds),
      projectIds.length ? projects.find({ _id: { $in: projectIds } }, { projection: { name: 1, status: 1 } }).toArray() : Promise.resolve([]),
      progressFor(rows),
    ]);
    const projectNames = new Map(projectRows.map(row => [row._id, { id: row._id, name: row.name, status: row.status }]));
    return rows.map(row => ({
      id: row._id, name: row.name, batch: row.batch || "", program: row.program || "", status: row.status, leadId: row.leadId && shown(row).includes(row.leadId) ? row.leadId : null,
      memberCount: shown(row).length, createdOn: row.createdOn, archivedOn: row.archivedOn || null,
      mentorId: row.mentorId || null, mentorName: row.mentorName || null, progress: progress.get(row._id) || { approved: 0, total: 0 },
      members: shown(row).map((memberId: string) => { const person = names.get(memberId); return { id: memberId, name: person?.name || "Intern", initials: person?.initials, avatarColor: person?.avatarColor }; }),
      projects: (row.projectIds || []).map((projectId: string) => projectNames.get(projectId)).filter(Boolean),
    }));
  }

  async function read(method: string, p: Record<string, any>, actor: Principal) {
    if (method === "team.settings") return readSettings();
    const scope = await mentorScope(actor, interns as any);
    if (method === "team.list") {
      const status = p.status === "Archived" ? "Archived" : p.status === "all" ? null : "Active";
      // Everything but the status: the Active / Archived counts use the same batch, mode and search as the list.
      const filter: Record<string, any> = {};
      if (text(p.batch) && p.batch !== "all") filter.batch = text(p.batch);
      if (text(p.program) && p.program !== "all") filter.program = text(p.program);
      if (p.noProject === true) filter["projectIds.0"] = { $exists: false };
      if (text(p.projectId)) filter.projectIds = text(p.projectId);
      if (scope) filter.members = { $in: scope };
      Object.assign(filter, { $and: [await teamScope(dataScope(p, actor))] });
      const search = text(p.search);
      if (search) {
        const matches = await applications.find({ name: { $regex: escaped(search), $options: "i" } }, { projection: { _id: 1 } }).limit(500).toArray();
        filter.$or = [{ name: { $regex: escaped(search), $options: "i" } }, { members: { $in: matches.map(row => row._id) } }];
      }
      const page = Math.max(1, Math.min(10000, Number(p.page) || 1)), pageSize = Math.max(1, Math.min(100, Number(p.pageSize) || 24));
      const listed = status ? { ...filter, status } : filter;
      const [rows, total, counts] = await Promise.all([
        teams.find(listed).sort({ createdOn: -1, nameKey: 1, _id: 1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
        teams.countDocuments(listed),
        teams.aggregate([{ $match: filter }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
      ]);
      return { items: await summaries(rows, scope), total, page, pageSize, counts: Object.fromEntries(counts.map((row: any) => [row._id, row.count])) };
    }
    if (method === "team.get") {
      const team = await teams.findOne({ _id: text(p.id) });
      if (!team || (scope && !(team.members || []).some((member: string) => scope.includes(member)))) throw new DomainError("NOT_FOUND", "This team no longer exists.");
      const members: string[] = (team.members || []).filter((member: string) => !scope || scope.includes(member));
      const [summary] = await summaries([team], scope);
      const [details, internRows, projectRows, openTasks] = await Promise.all([
        people(members),
        interns.find({ applicationId: { $in: members } }, { projection: { applicationId: 1, status: 1, mentorName: 1 } }).toArray(),
        (team.projectIds || []).length ? projects.find({ _id: { $in: team.projectIds } }, { projection: { name: 1, status: 1, dueOn: 1, team: 1, teamSources: 1 } }).toArray() : Promise.resolve([]),
        (team.projectIds || []).length ? tasks.aggregate([{ $match: { projectId: { $in: team.projectIds }, applicationId: { $in: members }, status: { $ne: "Approved" }, ...REAL_WORK } }, { $group: { _id: "$applicationId", count: { $sum: 1 } } }]).toArray() : Promise.resolve([]),
      ]);
      const internBy = new Map(internRows.map(row => [row.applicationId, row]));
      const openBy = new Map(openTasks.map((row: any) => [row._id, row.count]));
      return {
        ...summary,
        members: members.map(memberId => ({ ...(details.get(memberId) || { id: memberId, name: "Intern" }), internStatus: internBy.get(memberId)?.status || null, mentorName: internBy.get(memberId)?.mentorName || null, openTasks: openBy.get(memberId) || 0 })),
        projects: projectRows.map(row => ({ id: row._id, name: row.name, status: row.status, dueOn: row.dueOn, missing: members.filter(member => !(row.team || []).includes(member)) })),
        announcements: visibleAnnouncements(team),
        milestones: visibleMilestones(team, details),
      };
    }
    if (method === "team.tasks") {
      const team = await teams.findOne({ _id: text(p.id) }, { projection: { members: 1 } });
      if (!team || (scope && !(team.members || []).some((member: string) => scope.includes(member)))) throw new DomainError("NOT_FOUND", "This team no longer exists.");
      const rows = await tasks.find({ teamId: team._id, ...(scope ? { applicationId: { $in: scope } } : {}) }, { projection: { title: 1, projectId: 1, applicationId: 1, status: 1, dueOn: 1, required: 1, createdOn: 1, teamTaskId: 1 } }).limit(5000).toArray();
      const [names, projectRows] = await Promise.all([
        people([...new Set(rows.map(row => String(row.applicationId)))], undefined, false),
        projects.find({ _id: { $in: [...new Set(rows.map(row => String(row.projectId)))] } }, { projection: { name: 1 } }).toArray(),
      ]);
      const projectNames = new Map(projectRows.map(row => [row._id, row.name]));
      const groups = new Map<string, any>();
      for (const row of rows) {
        const key = String(row.teamTaskId || row._id);
        const group = groups.get(key) || { teamTaskId: key, title: row.title, projectId: row.projectId, projectName: projectNames.get(row.projectId) || "Project", dueOn: row.dueOn, required: !!row.required, createdOn: row.createdOn, members: [] };
        group.members.push({ taskId: row._id, applicationId: row.applicationId, name: names.get(row.applicationId)?.name || "Intern", status: row.status });
        groups.set(key, group);
      }
      const items = [...groups.values()].map(group => ({ ...group, approved: group.members.filter((m: any) => m.status === "Approved").length, underReview: group.members.filter((m: any) => m.status === "Under review").length, total: group.members.length }));
      return { items: items.sort((a, b) => String(b.createdOn).localeCompare(String(a.createdOn))) };
    }
    if (method === "team.export") {
      const filter: Record<string, any> = {};
      if (p.status === "Active" || p.status === "Archived") filter.status = p.status;
      if (text(p.batch) && p.batch !== "all") filter.batch = text(p.batch);
      if (scope) filter.members = { $in: scope };
      filter.$and = [await teamScope(dataScope(p, actor))];
      const rows = await teams.find(filter).sort({ batch: 1, nameKey: 1 }).limit(2000).toArray();
      const [names, projectRows] = await Promise.all([
        people([...new Set(rows.flatMap(row => (row.members || []).filter((member: string) => !scope || scope.includes(member))))]),
        projects.find({ _id: { $in: [...new Set(rows.flatMap(row => row.projectIds || []))] } }, { projection: { name: 1 } }).toArray(),
      ]);
      const projectNames = new Map(projectRows.map(row => [row._id, row.name]));
      const lines: Record<string, string>[] = [];
      for (const row of rows) {
        const base = { team: row.name, batch: row.batch || "", program: row.program || "", status: row.status, mentor: row.mentorName || "", projects: (row.projectIds || []).map((projectId: string) => projectNames.get(projectId)).filter(Boolean).join("; ") };
        const members: string[] = (row.members || []).filter((member: string) => !scope || scope.includes(member));
        if (!members.length) lines.push({ ...base, member: "", email: "", college: "", github: "", lead: "" });
        for (const member of members) {
          const person = names.get(member);
          lines.push({ ...base, member: person?.name || "Intern", email: person?.email || "", college: person?.college || "", github: person?.githubLogin || "", lead: member === row.leadId ? "Yes" : "" });
        }
      }
      return { rows: lines };
    }
    if (method === "team.unassigned") {
      const all = await unassigned({ scope: dataScope(p, actor), batch: text(p.batch) && p.batch !== "all" ? text(p.batch) : undefined, program: text(p.program) && p.program !== "all" ? text(p.program) : undefined, search: text(p.search) || undefined, skills: can(actor, "interns.profiles") });
      const visible = scope ? all.filter(person => scope.includes(person.id)) : all;
      const page = Math.max(1, Number(p.page) || 1), pageSize = Math.max(1, Math.min(100, Number(p.pageSize) || 20));
      return { items: visible.slice((page - 1) * pageSize, page * pageSize), total: visible.length, page, pageSize };
    }
    if (method === "team.batches") {
      // Like the list: real interns, or test accounts only in Test mode; a mentor's tiles count only their own interns.
      const testIds = [...await tests.ids()], kind = dataScope(p, actor) === "test" ? { $in: testIds } : { $nin: testIds };
      const rows = await interns.aggregate([{ $match: { status: "Active", $and: [{ applicationId: kind }, ...(scope ? [{ applicationId: { $in: scope } }] : [])] } }, { $group: { _id: "$batch", ids: { $push: "$applicationId" } } }]).toArray();
      const taken = new Set((await memberships.find({}, { projection: { _id: 1 } }).toArray()).map(row => row._id));
      return { batches: rows.map((row: any) => ({ batch: row._id || "", active: row.ids.length, unassigned: row.ids.filter((member: string) => !taken.has(member)).length })).sort((a, b) => a.batch.localeCompare(b.batch)) };
    }
    if (method === "team.plan") {
      // Planning lists every unassigned intern and only feeds Build teams, which mentors can't use.
      if (scope) throw new DomainError("FORBIDDEN", "Only staff who manage teams can plan them.");
      const defaults = await readSettings();
      const size = p.size === undefined ? defaults.size : Number(p.size);
      if (!Number.isInteger(size) || size < TEAM_SIZE_MIN || size > TEAM_SIZE_MAX) throw new DomainError("INVALID_REQUEST", `Choose a team size from ${TEAM_SIZE_MIN} to ${TEAM_SIZE_MAX}.`);
      const leftover = (p.leftover ?? defaults.leftover) as Leftover, mix = (p.mix ?? "random") as Mix;
      if (!LEFTOVERS.includes(leftover) || !MIXES.includes(mix)) throw new DomainError("INVALID_REQUEST", "Choose how to group the interns.");
      // Balancing by résumé score needs the scores, which only profile viewers see.
      if (mix === "strength" && !can(actor, "interns.profiles")) throw new DomainError("FORBIDDEN", "Balancing by résumé score needs “View intern profiles”.");
      const batch = text(p.batch) && p.batch !== "all" ? text(p.batch) : undefined;
      const candidates = await unassigned({ scope: dataScope(p, actor), batch, program: text(p.program) && p.program !== "all" ? text(p.program) : undefined, skills: can(actor, "interns.profiles") });
      const existing = await teams.countDocuments({ status: "Active", ...(batch ? { batch } : {}) });
      const prefix = text(p.prefix).slice(0, 40) || "Team";
      const seed = Number.isInteger(Number(p.seed)) ? Number(p.seed) : 1;
      const plan = planTeams(candidates, { size, leftover, mix, seed, prefix, startAt: existing + 1 });
      const byId = new Map(candidates.map(person => [person.id, person]));
      return { size, leftover, mix, seed, total: candidates.length, teams: plan.teams.map(team => ({ name: team.name, members: team.members.map(member => byId.get(member)) })), individuals: plan.individuals.map(member => byId.get(member)) };
    }
    throw new DomainError("INVALID_REQUEST", "Unknown team action.");
  }

  async function write(method: string, p: Record<string, any>, actor: Principal, key: string) {
    return transact(key, actor, { method, params: p }, async session => {
      const opts = { session }, now = new Date().toISOString();
      if (method === "team.settings.save") {
        const size = Number(p.size), leftover = p.leftover as Leftover;
        if (!Number.isInteger(size) || size < TEAM_SIZE_MIN || size > TEAM_SIZE_MAX) throw new DomainError("INVALID_REQUEST", `Choose a team size from ${TEAM_SIZE_MIN} to ${TEAM_SIZE_MAX}.`);
        if (!LEFTOVERS.includes(leftover)) throw new DomainError("INVALID_REQUEST", "Choose what happens to leftover interns.");
        await settings.updateOne({ _id: "teams" }, { $set: { size, leftover, updatedOn: now } }, { ...opts, upsert: true });
        await auditDecision(audit, session, actor, "team.settings", "teams", { size, leftover });
        return { size, leftover };
      }
      if (method === "team.create" || method === "team.createMany") {
        const batch = text(p.batch).slice(0, 100), program = text(p.program).slice(0, 120);
        const input = method === "team.create" ? [{ name: p.name, members: p.members ?? [] }] : p.teams;
        if (!Array.isArray(input) || !input.length || input.length > MAX_TEAMS_PER_REQUEST) throw new DomainError("INVALID_REQUEST", `Create between 1 and ${MAX_TEAMS_PER_REQUEST} teams at a time.`);
        // Building many at once can also choose each team's mentor, project and standup. `solo` is one
        // intern working alone: a team of one, so they get a mentor and a standup like everyone else.
        const planned = input.map((team: any) => ({
          name: teamName(team?.name), members: memberList(team?.members ?? []), solo: method === "team.createMany" && team?.solo === true,
          ...(method === "team.createMany" ? { mentorId: text(team?.mentorId) || null, projectId: contentId(team?.projectId), standup: team?.standup && typeof team.standup === "object" ? team.standup as Record<string, unknown> : null } : { mentorId: null, projectId: null, standup: null }),
        }));
        if (planned.some(team => team.mentorId || team.standup) && actor.staffRole !== "admin") throw new DomainError("FORBIDDEN", "Only an admin can assign mentors and set up standups.");
        if (planned.some(team => team.solo && team.members.length !== 1)) throw new DomainError("INVALID_REQUEST", "An intern working on their own is exactly one person.");
        if (method === "team.createMany" && planned.some(team => !team.members.length)) throw new DomainError("INVALID_REQUEST", "Every team needs at least one member.");
        const names = new Set<string>(), everyone = new Set<string>();
        for (const team of planned) {
          if (names.has(nameKey(team.name))) throw new DomainError("INVALID_REQUEST", `Two teams are called “${team.name}”. Give each team its own name.`);
          names.add(nameKey(team.name));
          for (const member of team.members) { if (everyone.has(member)) throw new DomainError("INVALID_REQUEST", "Each intern can be in only one team."); everyone.add(member); }
          await uniqueName(team.name, batch, null, session);
        }
        // Teams made in Test mode are test teams: test accounts only.
        const testTeams = dataScope(p, actor) === "test";
        await requireKind([...everyone], testTeams);
        await requireActive([...everyone], session);
        const mentorNames = new Map<string, string>();
        for (const mentorId of new Set(planned.map(team => team.mentorId))) if (mentorId) mentorNames.set(mentorId, await requireMentor(mentorId, session));
        const created: Row[] = planned.map(team => ({ ...(testTeams ? { test: true } : {}), ...(team.solo ? { solo: true } : {}), ...(team.mentorId ? { mentorId: team.mentorId, mentorName: mentorNames.get(team.mentorId)! } : {}), _id: id("TEAM"), name: team.name, nameKey: nameKey(team.name), batch, program, members: team.members, projectIds: [], leadId: null, status: "Active", createdOn: now, createdBy: actor.id, revision: 1 }));
        for (const team of created) await claim(team.members, team._id, session);
        await teams.insertMany(created, opts);
        await auditDecision(audit, session, actor, created.length === 1 ? "team.created" : "team.createdMany", created.length === 1 ? created[0]!._id : batch || "teams", { count: created.length, names: created.slice(0, 20).map(team => team.name), members: everyone.size });
        await record("team.create", [...everyone], session);
        for (const team of created) if (team.solo) await tell(team.members, "You're set to work on your own", "Your project, mentor and standup appear on your dashboard as they're ready.", "/intern/portal", session);
        else await tell(team.members, `You joined team ${team.name}`, team.members.length > 1 ? `You're in ${team.name} with ${team.members.length - 1} ${team.members.length === 2 ? "teammate" : "teammates"}. Meet them on your dashboard.` : `You're in ${team.name}. Your team appears on your dashboard.`, "/intern/portal", session);
        for (const [index, team] of created.entries()) {
          await applyMentor(team, team.members, session);
          const projectId = planned[index]!.projectId;
          if (projectId) await putOnProject(team, projectId, actor, session);
        }
        const standups = created.flatMap((team, index) => {
          const standup = planned[index]!.standup;
          return standup ? [{ teamId: team._id, title: `${team.name} standup`, memberCount: team.members.length, days: STANDUP_DAYS.filter(day => Array.isArray(standup.days) && standup.days.includes(day)), startTime: text(standup.startTime), durationMinutes: Number(standup.durationMinutes) }] : [];
        });
        if (standups.length) {
          if (!planStandups) throw new DomainError("SERVICE_UNAVAILABLE", "Standups aren't available on this server.");
          await planStandups(standups, actor, session);
        }
        return { created: created.length, ids: created.map(team => team._id), standups: standups.length };
      }
      const team = method === "team.restore" ? await teams.findOne({ _id: text(p.id) }, opts) : await activeTeam(p.id, session);
      if (!team) throw new DomainError("NOT_FOUND", "This team no longer exists.");
      const teamId = team._id;
      const members: string[] = team.members || [], projectIds: string[] = team.projectIds || [];
      async function publishContent(field: "announcements" | "milestones", rows: Announcement[] | Milestone[], detail: Record<string, string>) {
        await teams.updateOne({ _id: teamId }, { $set: { [field]: rows, updatedOn: now }, $inc: { revision: 1 } }, opts);
        await auditDecision(audit, session, actor, method, teamId, detail);
        await record(method, members, session);
      }
      if (method === "team.announcement.save") {
        const input = p.announcement || {}, announcementId = contentId(input.id);
        const rows = announcementRows(team);
        const existing = rows.find(item => item.id === announcementId);
        if (announcementId && !existing) throw new DomainError("NOT_FOUND", "This announcement no longer exists.");
        const announcement: Announcement = {
          id: existing?.id || id("ANN"), title: contentText(input.title, "an announcement title", 120),
          body: contentText(input.body, "an announcement", 2000), pinned: input.pinned === true, createdOn: existing?.createdOn || now,
        };
        await publishContent("announcements", [...rows.filter(item => item.id !== announcement.id), announcement], { announcementId: announcement.id });
        return { id: team._id, announcement };
      }
      if (method === "team.announcement.delete") {
        const announcementId = contentId(p.announcementId);
        const rows = announcementRows(team);
        if (!announcementId || !rows.some(item => item.id === announcementId)) throw new DomainError("NOT_FOUND", "This announcement no longer exists.");
        await publishContent("announcements", rows.filter(item => item.id !== announcementId), { announcementId });
        return { id: team._id, announcementId };
      }
      if (method === "team.milestone.save") {
        const input = p.milestone || {}, milestoneId = contentId(input.id);
        const rows = milestoneRows(team);
        const existing = rows.find(item => item.id === milestoneId);
        if (milestoneId && !existing) throw new DomainError("NOT_FOUND", "This milestone no longer exists.");
        const projectId = contentId(input.projectId), ownerId = contentId(input.ownerId);
        if (projectId && (!projectIds.includes(projectId) || !await projects.findOne({ _id: projectId }, { session, projection: { _id: 1 } }))) {
          throw new DomainError("INVALID_REQUEST", "Choose a project assigned to this team.");
        }
        if (ownerId && !members.includes(ownerId)) throw new DomainError("INVALID_REQUEST", "Choose a member of this team as the owner.");
        const dueOn = text(input.dueOn), status = input.status as Milestone["status"];
        if (!validCivilDate(dueOn)) throw new DomainError("INVALID_REQUEST", "Choose a valid due date for the milestone.");
        if (!MILESTONE_STATUSES.includes(status)) throw new DomainError("INVALID_REQUEST", "Choose a valid milestone status.");
        const milestone: Milestone = { id: existing?.id || id("MS"), title: contentText(input.title, "a milestone title", 120), projectId, ownerId, dueOn, status };
        await publishContent("milestones", [...rows.filter(item => item.id !== milestone.id), milestone], { milestoneId: milestone.id });
        return { id: team._id, milestone };
      }
      if (method === "team.milestone.delete") {
        const milestoneId = contentId(p.milestoneId);
        const rows = milestoneRows(team);
        if (!milestoneId || !rows.some(item => item.id === milestoneId)) throw new DomainError("NOT_FOUND", "This milestone no longer exists.");
        await publishContent("milestones", rows.filter(item => item.id !== milestoneId), { milestoneId });
        return { id: team._id, milestoneId };
      }
      if (method === "team.update") {
        const patch = p.patch || {}, set: Record<string, unknown> = { updatedOn: now };
        if (patch.name !== undefined) { const name = teamName(patch.name); await uniqueName(name, team.batch || "", team._id, session); set.name = name; set.nameKey = nameKey(name); }
        if (patch.leadId !== undefined) {
          if (patch.leadId !== null && !members.includes(patch.leadId)) throw new DomainError("INVALID_REQUEST", "The team lead must be a member of the team.");
          set.leadId = patch.leadId;
        }
        await teams.updateOne({ _id: team._id }, { $set: set, $inc: { revision: 1 } }, opts);
        await record("team.update", members, session);
        return { id: team._id };
      }
      if (method === "team.addMembers") {
        const added = memberList(p.members).filter(member => !members.includes(member));
        if (!added.length) throw new DomainError("INVALID_REQUEST", "Choose interns who aren't in this team yet.");
        if (members.length + added.length > TEAM_SIZE_MAX) throw new DomainError("CONFLICT", `A team can have at most ${TEAM_SIZE_MAX} members.`);
        await requireKind(added, await teamIsTest(team));
        await requireActive(added, session);
        await claim(added, team._id, session);
        await teams.updateOne({ _id: team._id }, { $addToSet: { members: { $each: added } }, $set: { updatedOn: now }, $inc: { revision: 1 } } as any, opts);
        await addToProjects(team._id, projectIds, added, actor, session);
        await applyMentor(team, added, session);
        await tell(added, `You joined team ${team.name}`, `You're now in ${team.name}. Meet your teammates on your dashboard.`, "/intern/portal", session);
        await auditDecision(audit, session, actor, "team.membersAdded", team._id, { added });
        await record("team.addMembers", [...members, ...added], session);
        return { id: team._id, added: added.length };
      }
      if (method === "team.removeMember" || method === "team.moveMember") {
        const member = text(p.applicationId);
        if (!members.includes(member)) throw new DomainError("NOT_FOUND", "This intern isn't in the team.");
        const target = method === "team.moveMember" ? await activeTeam(p.toId, session) : null;
        if (target && target._id === team._id) throw new DomainError("INVALID_REQUEST", "Choose a different team.");
        if (target && await teamIsTest(target) !== await tests.isTest(member)) throw new DomainError("CONFLICT", "Test accounts and real interns can't share a team.");
        if (target && (target.members || []).length >= TEAM_SIZE_MAX) throw new DomainError("CONFLICT", `${target.name} already has ${TEAM_SIZE_MAX} members.`);
        await removeFromProjects(team._id, projectIds, [member], session, "leave", target);
        await release([member], team._id, session);
        const milestones = milestoneRows(team);
        const set: Record<string, unknown> = { updatedOn: now };
        if (team.leadId === member) set.leadId = null;
        if (milestones.some(item => item.ownerId === member)) set.milestones = milestones.map(item => item.ownerId === member ? { ...item, ownerId: null } : item);
        await teams.updateOne({ _id: team._id }, { $pull: { members: member }, $set: set, $inc: { revision: 1 } } as any, opts);
        if (target) {
          await claim([member], target._id, session);
          await teams.updateOne({ _id: target._id }, { $addToSet: { members: member }, $set: { updatedOn: now }, $inc: { revision: 1 } } as any, opts);
          await addToProjects(target._id, target.projectIds || [], [member], actor, session);
          await applyMentor(target, [member], session);
          await tell([member], `You moved to team ${target.name}`, `You're now in ${target.name}. Your team and projects are on your dashboard.`, "/intern/portal", session);
        } else {
          await tell([member], `You're no longer in team ${team.name}`, "You can still see your projects on your dashboard.", "/intern/portal", session);
        }
        await auditDecision(audit, session, actor, target ? "team.memberMoved" : "team.memberRemoved", team._id, { applicationId: member, ...(target ? { toTeamId: target._id } : {}) });
        await record(method, [...members, ...(target?.members || [])], session);
        return { id: team._id, ...(target ? { toId: target._id } : {}) };
      }
      if (method === "team.assignProject" || method === "team.unassignProject") {
        const projectId = text(p.projectId);
        let projectName = "";
        if (method === "team.assignProject") projectName = await putOnProject(team, projectId, actor, session);
        else {
          const project = await projects.findOne({ _id: projectId }, { session, projection: { name: 1 } });
          if (!project) throw new DomainError("NOT_FOUND", "This project no longer exists.");
          projectName = String(project.name || "");
          if (!projectIds.includes(projectId)) throw new DomainError("NOT_FOUND", `${team.name} isn't on ${projectName}.`);
          await removeFromProjects(team._id, [projectId], members, session, "detach");
          await teams.updateOne({ _id: team._id }, { $pull: { projectIds: projectId }, $set: { updatedOn: now }, $inc: { revision: 1 } } as any, opts);
          await projects.updateOne({ _id: projectId }, { $pull: { teamIds: team._id } } as any, opts);
        }
        await auditDecision(audit, session, actor, method === "team.assignProject" ? "team.projectAssigned" : "team.projectRemoved", team._id, { projectId, name: projectName });
        await record(method, members, session);
        return { id: team._id, projectId };
      }
      if (method === "team.setMentor") {
        if (actor.staffRole !== "admin") throw new DomainError("FORBIDDEN", "Only an admin can assign mentors.");
        const mentorId = p.mentorId === null || p.mentorId === "" ? null : text(p.mentorId);
        let mentorName = "";
        if (mentorId) {
          mentorName = await requireMentor(mentorId, session);
          await teams.updateOne({ _id: team._id }, { $set: { mentorId, mentorName, updatedOn: now }, $inc: { revision: 1 } }, opts);
          await applyMentor({ ...team, mentorId, mentorName }, members, session);
        } else {
          // Clearing the team mentor leaves each member's own mentor as it is.
          await teams.updateOne({ _id: team._id }, { $unset: { mentorId: "", mentorName: "" }, $set: { updatedOn: now }, $inc: { revision: 1 } }, opts);
        }
        await auditDecision(audit, session, actor, "team.mentorSet", team._id, { mentorId, mentorName });
        await record(method, members, session);
        return { id: team._id, mentorId, mentorName };
      }
      if (method === "team.archive") {
        // Archiving keeps the team and its projects for the record and frees its members to join another team.
        await removeFromProjects(team._id, projectIds, members, session, "suspend");
        await release(members, team._id, session);
        await teams.updateOne({ _id: team._id }, { $set: { status: "Archived", archivedOn: now, updatedOn: now }, $inc: { revision: 1 } }, opts);
        await auditDecision(audit, session, actor, "team.archived", team._id, { name: team.name });
        await record(method, members, session);
        return { id: team._id };
      }
      if (method === "team.restore") {
        if (team.status === "Active") throw new DomainError("CONFLICT", "This team is already active.");
        await uniqueName(team.name, team.batch || "", team._id, session);
        await claim(members, team._id, session);
        await teams.updateOne({ _id: team._id }, { $set: { status: "Active", updatedOn: now }, $unset: { archivedOn: "" }, $inc: { revision: 1 } }, opts);
        await auditDecision(audit, session, actor, "team.restored", team._id, { name: team.name });
        await record(method, members, session);
        return { id: team._id };
      }
      throw new DomainError("INVALID_REQUEST", "Unknown team action.");
    });
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key = "") {
    const writing = WRITE.has(method);
    if (!canUseTeams(actor, writing)) throw new DomainError("FORBIDDEN", writing ? "Your staff role can't manage teams." : "Your staff role can't view teams.");
    return writing ? write(method, p, actor!, key || id("TEAMCMD")) : read(method, p, actor!);
  }

  /** The intern's own active team, using the same project membership rule as My Projects. */
  async function myTeam(applicationId: string) {
    const membership = await memberships.findOne({ _id: applicationId });
    if (!membership) return null;
    const team = await teams.findOne({ _id: membership.teamId, status: "Active", members: applicationId });
    if (!team) return null;
    const projectRowsPromise = (team.projectIds || []).length
      ? projects.find({ _id: { $in: team.projectIds }, team: applicationId }, { projection: { name: 1, team: 1, status: 1, dueOn: 1 } }).toArray()
      : Promise.resolve([]);
    const [names, projectRows, work] = await Promise.all([people(team.members, undefined, false), projectRowsPromise, projectRowsPromise.then(rows => internWork(team, rows, applicationId))]);
    return {
      id: team._id, name: team.name, batch: team.batch || "", leadId: team.leadId || null, mentorName: team.mentorName || null,
      members: team.members.map((member: string) => ({ ...(names.get(member) || { id: member, name: "Intern" }), isYou: member === applicationId, isLead: member === team.leadId })),
      projects: projectRows.map(row => ({ id: row._id, name: row.name, status: row.status ?? null, dueOn: row.dueOn ?? null })),
      ...work,
      announcements: visibleAnnouncements(team),
      milestones: visibleMilestones(team, names, new Set(projectRows.map(row => row._id))),
    };
  }

  return { initialize, supports: (method: string) => TEAM_METHODS.has(method), execute, myTeam };
}
