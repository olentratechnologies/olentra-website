import { isProjectWork } from "../lifecycle/project-work";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { applicationScope, dataScope, type DataScope } from "../../shared/test-scope";
import { can, isAdmin, requirePermission } from "../access/policy";
import { mentorScope } from "../access/mentor-scope";
import { auditEvent } from "../audit/decision-audit";
import { civilToday } from "../programs/schedule.mjs";
import type { AgentKey } from "../agent-access/agent-keys";
import type { ProjectLibrary } from "./library.service";
import { mapSkills, type SkillCatalog, type SkillIndex } from "./skill-catalog";
import { addDays, checkPair, daysBetween, isMatch, needsWork, planDates, suggestSolo, suggestTeams, usageKey, type Item, type Person, type Schedule, type TeamTarget } from "./matching";

/**
 * Giving library projects to interns (docs/agent-portal-connection.md): live, explainable
 * suggestions; bulk approval with limits the database enforces; and a resumable run that creates
 * each project and its tasks with the portal's own commands, as the approving staff member.
 */
type Row = Document & { _id: string };
type Execute = (method: string, params: Record<string, any>, actor: Principal | null, key: string) => Promise<any>;
type Transact = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession | undefined) => Promise<T>) => Promise<T>;
type Enqueue = (payload: Record<string, string>, session?: ClientSession) => Promise<unknown>;
/** How automation treats one role: nothing, suggestions only, assign at or above a score, or assign every eligible match. */
export type AutomationMode = "off" | "suggest" | "auto" | "all";
export type AutomationSetting = { mode: AutomationMode; threshold: number };
/** One pairing to approve; `minScore` is set only by automation, never from a request. */
type Entry = { libraryId: string; teamId: string | null; applicationIds: string[]; minScore?: number };

export const ASSIGNMENT_METHODS = new Set([
  "assignment.suggest", "assignment.approve", "assignment.list", "assignment.dismiss",
  "assignment.retry", "assignment.takeOver", "assignment.finishWithout", "assignment.cancel",
]);
const LEASE_MS = 90_000, MAX_PER_APPROVAL = 100, LOW_LOAD = 2, MIN_GROUP = 3;
/** The request ID of one step; fixed, so a retried step returns its first result instead of running twice. */
export const stepKey = (assignmentId: string, step: string) => `asg-${assignmentId}-${step}`;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const message = (error: unknown) => error instanceof DomainError ? error.message : "The portal could not finish this step. Retry, or ask an admin.";

/** What a "project-assigned" email shows (checked again just before it is sent). */
export type ProjectEmail = { id: string; name: string; startOn: string; dueOn: string; tasks: { title: string; dueOn: string }[]; /** They hand in the whole project, by its due date. */ wholeProject?: boolean };
type FinalTask = { index: number; title: string; description: string; dueOn: string; required: boolean; reminderAfterDays: number | null; dayOffset: number };
type Final = {
  name: string; description: string; plan: string; links: unknown[]; programId: string; scope: DataScope; teamId: string | null; applicationIds: string[];
  start: string; dueOn: string; durationDays: number; shortened: boolean; endUnknown: boolean; tasks: FinalTask[];
};

export function createAssignments({ collection, execute, account, library, catalog, transact, enqueue, now = () => new Date(), background, logError = () => {} }: {
  collection: (name: string) => Collection<Row>; execute: Execute; account: (userId: string) => Promise<Principal | null>;
  library: ProjectLibrary; catalog: SkillCatalog;
  /** The portal's transaction with request IDs; finishing an assignment and queueing its emails commit together. */
  transact?: Transact;
  /** Queues an intern email (applicantStatus) inside the caller's transaction. */
  enqueue?: Enqueue;
  now?: () => Date;
  background?: (task: () => Promise<void>) => void; logError?: (error: unknown, detail: Record<string, unknown>) => void;
}) {
  const assignments = collection("project_assignments"), dismissals = collection("assignment_dismissals"), claims = collection("assignment_claims");
  const libraryRows = collection("project_library"), applications = collection("applications"), interns = collection("interns"), teams = collection("teams");
  const projects = collection("projects"), tasks = collection("tasks"), reviews = collection("ai_reviews"), offers = collection("offers");
  const commands = collection("commands"), events = collection("events"), audit = collection("staff_audit"), notifications = collection("notifications");
  const tx: Transact = transact ?? (async (_key, _actor, _input, fn) => fn(undefined));
  const later = background ?? ((task: () => Promise<void>) => { void task().catch(error => logError(error, { where: "assignment run" })); });
  const today = () => civilToday(now());

  async function initialize() {
    await Promise.all([
      assignments.createIndex({ scope: 1, status: 1, createdAt: -1 }),
      assignments.createIndex({ libraryId: 1, batch: 1, status: 1 }),
      assignments.createIndex({ "target.applicationIds": 1 }),
      assignments.createIndex({ "final.applicationIds": 1 }),
      dismissals.createIndex({ targetKey: 1 }),
      claims.createIndex({ assignmentId: 1 }),
      claims.createIndex({ applicationId: 1 }, { sparse: true }),
    ]);
  }

  const changed = () => events.insertOne({ _id: id("EVT"), type: "projectLibrary.changed", applicationIds: [], createdAt: now() });
  function staff(actor: Principal | null, ...permissions: string[]): asserts actor is Principal {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required.");
    requirePermission(actor, ...permissions);
  }
  const toItem = (row: Row): Item => ({
    id: row._id, title: String(row.title), programIds: row.programIds || [], skills: row.skills || { required: [], nice: [] }, mode: row.mode === "team" ? "team" : "solo",
    teamSize: row.teamSize || { min: 1, max: 1 }, schedules: row.schedules || ["full_time", "part_time"], durationDays: Number(row.durationDays) || 7,
    tasks: (row.tasks || []).map((task: any) => ({ dayOffset: Number(task.dayOffset) || 1 })), maxPerBatch: Number(row.maxPerBatch) || 3,
  });
  const namer = (index: SkillIndex) => (slug: string) => index.bySlug.get(slug)?.name ?? slug;

  /** Interns as matching needs them, in a fixed number of queries. */
  async function people({ scope, ids, programId, batch, useResume, index }: { scope: DataScope; ids?: string[]; programId?: string; batch?: string; useResume: boolean; index: SkillIndex }) {
    const internRows = await interns.find({ status: "Active", ...(batch ? { batch } : {}), ...(ids ? { applicationId: { $in: ids } } : {}) }, { projection: { applicationId: 1, batch: 1, startOn: 1, endOn: 1, standing: 1 } }).toArray();
    const internIds = internRows.map(row => String(row.applicationId));
    if (!internIds.length) return new Map<string, Person>();
    const apps = await applications.find({ _id: { $in: internIds }, status: "Joined", ...applicationScope(scope), ...(programId ? { programId } : {}) }, { projection: { name: 1, programId: 1, schedule: 1, skills: 1, batch: 1, test: 1 } }).toArray();
    const appIds = apps.map(app => app._id);
    if (!appIds.length) return new Map<string, Person>();
    const [open, active, given, dismissed, resumes] = await Promise.all([
      tasks.aggregate([{ $match: { applicationId: { $in: appIds }, status: { $ne: "Approved" } } }, { $group: { _id: "$applicationId", count: { $sum: 1 } } }]).toArray(),
      projects.find({ team: { $in: appIds }, status: { $ne: "Completed" } }, { projection: { team: 1 } }).limit(10_000).toArray(),
      assignments.find({ "target.applicationIds": { $in: appIds }, status: { $ne: "cancelled" } }, { projection: { libraryId: 1, target: 1, status: 1 } }).limit(20_000).toArray(),
      dismissals.find({ targetKey: { $in: appIds } }).limit(20_000).toArray(),
      // Resume skills only for staff who may see resume data (applications.read), and only from finished reviews.
      useResume ? reviews.find({ _id: { $in: appIds }, status: "done" }, { projection: { "outcome.result.skills": 1, "outcome.result.projects": 1 } }).toArray() : Promise.resolve([] as Row[]),
    ]);
    const openBy = new Map(open.map(row => [String(row._id), Number(row.count) || 0]));
    const busy = new Set<string>(), idSet = new Set(appIds);
    // On an unfinished project, someone is busy while staff are still planning it (no tasks of theirs
    // yet) or any of their tasks there isn't approved. Once all their tasks are approved, they're free.
    const work = active.length ? await tasks.find({ applicationId: { $in: appIds }, projectId: { $in: active.map(project => project._id) } }, { projection: { applicationId: 1, projectId: 1, status: 1 } }).limit(50_000).toArray() : [];
    const onProject = new Map<string, number>();
    for (const task of work) { const pair = `${task.projectId}|${task.applicationId}`; onProject.set(pair, (onProject.get(pair) ?? 0) + (task.status === "Approved" ? 0 : 1)); }
    for (const project of active) for (const member of project.team || []) {
      if (!idSet.has(member)) continue;
      const unfinished = onProject.get(`${project._id}|${member}`);
      if (unfinished === undefined || unfinished > 0) busy.add(member);
    }
    // A project still being created counts as work, so the intern isn't offered another meanwhile.
    for (const row of given) if (row.status === "approving") for (const member of row.target?.applicationIds || []) if (idSet.has(member)) busy.add(member);
    const internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
    const result = new Map<string, Person>();
    for (const app of apps) {
      const intern = internBy.get(app._id)!;
      const review = resumes.find(row => row._id === app._id)?.outcome?.result;
      const resumeTexts = review ? [...(Array.isArray(review.skills) ? review.skills : []), ...(Array.isArray(review.projects) ? review.projects.flatMap((project: any) => Array.isArray(project?.technologies) ? project.technologies : []) : [])] : [];
      result.set(app._id, {
        applicationId: app._id, name: String(app.name || "Intern"), programId: String(app.programId || ""), batch: String(intern.batch || app.batch || ""),
        schedule: (app.schedule === "part_time" ? "part_time" : "full_time") as Schedule,
        skills: new Set(mapSkills(app.skills, index).slugs), resumeSkills: new Set(mapSkills(resumeTexts, index).slugs),
        openTasks: openBy.get(app._id) ?? 0, hasActiveProject: busy.has(app._id),
        startOn: typeof intern.startOn === "string" ? intern.startOn : null, endOn: typeof intern.endOn === "string" ? intern.endOn : null,
        done: new Set(given.filter(row => (row.target?.applicationIds || []).includes(app._id)).map(row => String(row.libraryId))),
        dismissed: new Set(dismissed.filter(row => row.targetKey === app._id).map(row => String(row.libraryId))),
        test: app.test === true,
        standing: { level: Number(intern.standing?.level) || 0, excusedUntil: typeof intern.standing?.excusedUntil === "string" ? intern.standing.excusedUntil : null, pauseRecommended: Boolean(intern.standing?.pauseRecommendedAt) },
      });
    }
    return result;
  }

  /**
   * Active teams whose active members are all known interns in scope. An intern working alone has a
   * team of one for their mentor and standup, but gets an individual's project, so isn't listed here.
   */
  async function teamTargets({ scope, programId, batch, teamIds, useResume, index, allowed }: { scope: DataScope; programId?: string; batch?: string; teamIds?: string[]; useResume: boolean; index: SkillIndex; allowed: string[] | null }) {
    const rows = await teams.find({ status: "Active", ...(batch ? { batch } : {}), ...(teamIds ? { _id: { $in: teamIds } } : { solo: { $ne: true } }) }, { projection: { name: 1, batch: 1, members: 1 } }).limit(2000).toArray();
    const memberIds = [...new Set(rows.flatMap(row => (row.members || []).map(String)))];
    const known = memberIds.length ? await people({ scope, ids: memberIds, useResume, index }) : new Map<string, Person>();
    const teamDismissed = rows.length ? await dismissals.find({ targetKey: { $in: rows.map(row => row._id) } }).toArray() : [];
    return rows.flatMap(row => {
      const members = (row.members || []).map(String).map((member: string) => known.get(member)).filter(Boolean) as Person[];
      if (!members.length) return [];
      if (allowed && members.some(member => !allowed.includes(member.applicationId))) return [];
      if (programId && !members.some(member => member.programId === programId)) return [];
      return [{ teamId: row._id, name: String(row.name || "Team"), batch: String(row.batch || members[0]!.batch), members, hasActiveProject: members.some(member => member.hasActiveProject),
        dismissed: new Set(teamDismissed.filter(item => item.targetKey === row._id).map(item => String(item.libraryId))) } as TeamTarget];
    });
  }

  async function usageFor(itemIds: string[]) {
    const rows = itemIds.length ? await assignments.find({ libraryId: { $in: itemIds }, status: { $ne: "cancelled" } }, { projection: { libraryId: 1, batch: 1 } }).toArray() : [];
    const usage = new Map<string, number>();
    for (const row of rows) { const key = usageKey(String(row.libraryId), String(row.batch || "")); usage.set(key, (usage.get(key) ?? 0) + 1); }
    return usage;
  }

  const personView = (person: Person, names: (slug: string) => string, showResume: boolean) => ({
    applicationId: person.applicationId, name: person.name, batch: person.batch, schedule: person.schedule, programId: person.programId,
    skills: [...person.skills].map(slug => ({ slug, name: names(slug) })), ...(showResume ? { resumeSkills: [...person.resumeSkills].filter(slug => !person.skills.has(slug)).map(slug => ({ slug, name: names(slug) })) } : {}),
    openTasks: person.openTasks, hasActiveProject: person.hasActiveProject, startOn: person.startOn, endOn: person.endOn, needsWork: needsWork(person, today()),
  });

  async function suggest(p: Record<string, any>, actor: Principal) {
    const scope = dataScope(p, actor), useResume = can(actor, "applications.read");
    const view = p.view === "team" ? "team" : "solo", filter = ["without", "low", "all"].includes(p.filter) ? p.filter : "without";
    const programId = text(p.programId) && p.programId !== "all" ? text(p.programId) : undefined, batch = text(p.batch) && p.batch !== "all" ? text(p.batch) : undefined;
    const single = text(p.applicationId) || null;
    const allowed = await mentorScope(actor, interns);
    const { index } = await catalog.load(), names = namer(index);
    const items = (await library.approved(scope)).map(toItem);
    const usage = await usageFor(items.map(item => item.id));
    const pageSize = Math.min(Math.max(Number(p.pageSize) || 25, 1), 100), page = Math.max(Number(p.page) || 1, 1);
    const busyFilter = (load: { hasActiveProject: boolean; openTasks: number }) => single || filter === "all" ? true : filter === "low" ? load.openTasks <= LOW_LOAD : !load.hasActiveProject;
    if (view === "team") {
      const targets = (await teamTargets({ scope, programId, batch, teamIds: text(p.teamId) ? [text(p.teamId)] : undefined, useResume, index, allowed }))
        .filter(team => busyFilter({ hasActiveProject: team.hasActiveProject, openTasks: team.members.reduce((sum, member) => sum + member.openTasks, 0) / team.members.length }));
      const results = suggestTeams(targets, items, usage, today(), names).sort((a, b) => (b.suggestion?.score ?? -1) - (a.suggestion?.score ?? -1) || a.team.name.localeCompare(b.team.name));
      return {
        view, scope, showsResume: useResume, total: results.length, page, pageSize, library: { approved: items.length, team: items.filter(item => item.mode === "team").length },
        items: results.slice((page - 1) * pageSize, page * pageSize).map(entry => ({
          key: entry.team.teamId, kind: "team", teamId: entry.team.teamId, name: entry.team.name, batch: entry.team.batch, applicationIds: entry.team.members.map(member => member.applicationId),
          members: entry.team.members.map(member => personView(member, names, useResume)), suggestion: entry.suggestion, alternatives: entry.alternatives, noMatch: entry.noMatch,
        })),
        gaps: gaps(results.filter(entry => !entry.suggestion).flatMap(entry => entry.team.members), results.filter(entry => !entry.suggestion).map(entry => entry.noMatch!), names),
      };
    }
    let found = [...(await people({ scope, ids: single ? [single] : allowed ?? undefined, programId, batch, useResume, index })).values()];
    if (allowed) found = found.filter(person => allowed.includes(person.applicationId));
    found = found.filter(person => busyFilter(person));
    const results = suggestSolo(found, items, usage, today(), names).sort((a, b) => (b.suggestion?.score ?? -1) - (a.suggestion?.score ?? -1) || a.person.name.localeCompare(b.person.name));
    return {
      view, scope, showsResume: useResume, total: results.length, page, pageSize, library: { approved: items.length, solo: items.filter(item => item.mode === "solo").length },
      items: results.slice((page - 1) * pageSize, page * pageSize).map(entry => ({
        key: entry.person.applicationId, kind: "solo", applicationIds: [entry.person.applicationId], ...personView(entry.person, names, useResume),
        suggestion: entry.suggestion, alternatives: entry.alternatives, noMatch: entry.noMatch,
      })),
      gaps: gaps(results.filter(entry => !entry.suggestion).map(entry => entry.person), results.filter(entry => !entry.suggestion).map(entry => entry.noMatch!), names),
    };
  }

  /** Who has no suitable project, by their skills and the most common reason, to show what the library lacks. */
  function gaps(unmatched: Person[], reasons: string[], names: (slug: string) => string) {
    const skills = new Map<string, number>();
    for (const person of unmatched) for (const skill of person.skills) skills.set(skill, (skills.get(skill) ?? 0) + 1);
    const why = new Map<string, number>();
    for (const reason of reasons) why.set(reason, (why.get(reason) ?? 0) + 1);
    return {
      count: unmatched.length,
      skills: [...skills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([slug, count]) => ({ slug, name: names(slug), count })),
      reasons: [...why.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([reason, count]) => ({ reason, count })),
    };
  }

  // ---- Approval ---------------------------------------------------------------------------------

  async function releaseClaims(ids: string[]) { if (ids.length) await claims.deleteMany({ _id: { $in: ids } }); }

  /**
   * Takes the claims for one pairing: one project being created per intern at a time (released when it
   * finishes or is cancelled), the project once per intern, and a slot in the batch allowance.
   */
  async function takeClaims(libraryId: string, applicationIds: string[], batch: string, maxPerBatch: number, assignmentId: string): Promise<{ ids: string[] } | { why: string }> {
    const taken: string[] = [];
    try {
      for (const applicationId of applicationIds) {
        await claims.insertOne({ _id: `intern:${applicationId}`, kind: "intern", applicationId, assignmentId, createdAt: now() });
        taken.push(`intern:${applicationId}`);
      }
    } catch (error: any) {
      await releaseClaims(taken);
      if (error?.code === 11000) return { why: applicationIds.length > 1 ? "A member is already being given a project." : "Already being given a project." };
      throw error;
    }
    try {
      for (const applicationId of applicationIds) {
        const claimId = `${libraryId}:${applicationId}`;
        await claims.insertOne({ _id: claimId, libraryId, kind: "person", applicationId, assignmentId, createdAt: now() });
        taken.push(claimId);
      }
    } catch (error: any) {
      await releaseClaims(taken);
      if (error?.code === 11000) return { why: applicationIds.length > 1 ? "A member already has this project." : "Already has this project." };
      throw error;
    }
    for (let slot = 1; slot <= maxPerBatch; slot++) {
      const claimId = `${libraryId}:${batch}:${slot}`;
      try { await claims.insertOne({ _id: claimId, libraryId, kind: "slot", batch, assignmentId, createdAt: now() }); return { ids: [...taken, claimId] }; }
      catch (error: any) { if (error?.code !== 11000) { await releaseClaims(taken); throw error; } }
    }
    await releaseClaims(taken);
    return { why: "Used as often as allowed in this batch." };
  }

  async function approve(p: Record<string, any>, actor: Principal) {
    const entries = Array.isArray(p.items) ? p.items : [];
    if (!entries.length || entries.length > MAX_PER_APPROVAL) throw new DomainError("INVALID_REQUEST", `Choose 1 to ${MAX_PER_APPROVAL} assignments.`);
    // Only the pairing comes from the request; automation's minimum score and source never do.
    return approveEntries(entries.map((entry: any) => ({
      libraryId: text(entry?.libraryId), teamId: text(entry?.teamId) || null,
      applicationIds: Array.isArray(entry?.applicationIds) ? entry.applicationIds.map(text).filter(Boolean) : [],
    })), actor, false);
  }

  async function approveEntries(entries: Entry[], actor: Principal, automatic: boolean) {
    const { index } = await catalog.load(), names = namer(index), at = now();
    const results: Record<string, unknown>[] = [], started: string[] = [];
    for (const entry of entries) {
      const { libraryId, teamId } = entry;
      const applicationIds = teamId ? [] : entry.applicationIds;
      const skip = (why: string) => { results.push({ libraryId, teamId, applicationIds, status: "skipped", reason: why }); };
      const row = libraryId ? await libraryRows.findOne({ _id: libraryId, status: "approved" }) : null;
      if (!row) { skip("This library project isn't approved any more."); continue; }
      if (row.scope === "test" && !isAdmin(actor)) { skip("Only an admin can assign test projects."); continue; }
      if (!teamId && applicationIds.length !== 1) { skip("Choose one intern, or a team."); continue; }
      const item = toItem(row);
      let target: Person[], batch: string, teamName: string | null = null;
      if (teamId) {
        const [team] = await teamTargets({ scope: row.scope, teamIds: [teamId], useResume: false, index, allowed: null });
        if (!team) { skip("That team has no active interns in this scope."); continue; }
        target = team.members; batch = team.batch; teamName = team.name;
      } else {
        const person = (await people({ scope: row.scope, ids: applicationIds, useResume: false, index })).get(applicationIds[0]!);
        if (!person) { skip("No longer an active intern."); continue; }
        target = [person]; batch = person.batch;
      }
      const usage = (await usageFor([item.id])).get(usageKey(item.id, batch)) ?? 0;
      const check = checkPair(target, item, usage, today(), names);
      if (!isMatch(check)) { skip(check.why); continue; }
      if (entry.minScore !== undefined && check.score < entry.minScore) { skip(`Scores ${check.score}, below the automatic threshold of ${entry.minScore}.`); continue; }
      const assignmentId = id("ASG");
      const claimed = await takeClaims(item.id, target.map(person => person.applicationId), batch, item.maxPerBatch, assignmentId);
      if ("why" in claimed) { skip(claimed.why); continue; }
      const programId = target[0]!.programId;
      const final: Final = {
        name: String(row.title), description: String(row.summary), plan: String(row.plan || ""), links: row.links || [], programId, scope: row.scope,
        teamId, applicationIds: target.map(person => person.applicationId), start: check.dates.start, dueOn: check.dates.dueOn, durationDays: item.durationDays,
        shortened: check.dates.shortened, endUnknown: check.dates.endUnknown,
        tasks: (row.tasks || []).map((task: any, position: number) => ({ index: position, title: task.title, description: task.description, dueOn: check.dates.taskDue[position]!, required: task.required !== false, reminderAfterDays: task.reminderAfterDays ?? 1, dayOffset: task.dayOffset })),
      };
      await assignments.insertOne({
        _id: assignmentId, libraryId: item.id, libraryRevision: row.revision ?? 1, programId, scope: row.scope, batch,
        target: { kind: teamId ? "team" : "solo", applicationIds: final.applicationIds, teamId, teamName }, score: check.score, reasons: check.reasons, final, claims: claimed.ids,
        status: "approving", approval: { claimedBy: actor.id, claimedByName: actor.name, claimedAt: at, runAs: actor.id, runners: [actor.id], taskResults: {}, skippedTasks: [] },
        source: automatic ? "automatic" : "staff", createdAt: at, updatedAt: at,
      });
      started.push(assignmentId);
      results.push({ libraryId, teamId, applicationIds: final.applicationIds, status: "started", assignmentId });
    }
    if (started.length) {
      await auditEvent(audit, actor, "assignment.approved", started[0]!, { started: started.length, skipped: results.length - started.length, ...(automatic ? { automatic: true } : {}) }, at);
      await changed();
      // One at a time: every step updates the approver's account row, so parallel runs would collide.
      later(async () => { for (const assignmentId of started) await run(assignmentId); });
    }
    return { started: started.length, skipped: results.length - started.length, results };
  }

  /** A step's result saved under an earlier runner's request ID (before a take-over), if it ran. */
  async function recovered(assignmentId: string, step: string, runners: string[]) {
    for (const runner of runners) {
      const saved = await commands.findOne({ _id: `${runner}:${stepKey(assignmentId, step)}` }, { projection: { result: 1 } });
      if (saved) return saved.result;
    }
    return null;
  }

  async function cancel(row: Row, reason: string, actor: Principal | null) {
    const done = await assignments.updateOne({ _id: row._id, status: "approving" }, { $set: { status: "cancelled", cancelledReason: reason, updatedAt: now() }, $unset: { "approval.leaseUntil": "" } });
    if (!done.matchedCount) return;
    await releaseClaims(row.claims || []);
    if (actor) await auditEvent(audit, actor, "assignment.cancelled", row._id, { reason });
    await changed();
  }

  /** Runs (or resumes) one assignment. A lease keeps two runs from overlapping. */
  async function run(assignmentId: string) {
    const leaseUntil = () => new Date(now().getTime() + LEASE_MS);
    const leased = await assignments.updateOne(
      { _id: assignmentId, status: "approving", $or: [{ "approval.leaseUntil": { $exists: false } }, { "approval.leaseUntil": { $lt: now() } }] },
      { $set: { "approval.leaseUntil": leaseUntil() }, $unset: { "approval.error": "" } },
    );
    if (!leased.matchedCount) return;
    const row = (await assignments.findOne({ _id: assignmentId }))!;
    const approval = row.approval, runners: string[] = approval.runners || [approval.claimedBy];
    let final: Final = row.final;
    const save = (fields: Document) => assignments.updateOne({ _id: assignmentId, status: "approving" }, { $set: { ...fields, "approval.leaseUntil": leaseUntil(), updatedAt: now() } });
    let step = "start";
    try {
      const actor = await account(approval.runAs);
      if (!actor || actor.role !== "company") throw new DomainError("FORBIDDEN", `${approval.claimedByName || "The approver"} can no longer approve. An admin can take over.`);
      const { index } = await catalog.load();

      step = "project";
      let projectId: string | null = approval.projectId ?? (await recovered(assignmentId, "project", runners))?.id ?? null;
      if (!projectId) {
        // Nothing exists yet: check the people again, and move the dates if time has passed.
        const current = await people({ scope: final.scope, ids: final.applicationIds, useResume: false, index });
        const missing = final.applicationIds.filter(applicationId => !current.has(applicationId));
        if (!final.teamId && missing.length) return cancel(row, "The intern is no longer active.", actor);
        const present = final.applicationIds.map(applicationId => current.get(applicationId)).filter(Boolean) as Person[];
        if (!present.length) return cancel(row, "Nobody on the team is active any more.", actor);
        if (final.start < today()) {
          const starts = present.map(person => person.startOn).filter((day): day is string => Boolean(day)).sort(), ends = present.map(person => person.endOn).filter((day): day is string => Boolean(day)).sort();
          const dates = planDates({ today: today(), startOn: starts.at(-1) ?? null, endOn: ends[0] ?? null, durationDays: final.durationDays, offsets: final.tasks.map(task => task.dayOffset) });
          if (!dates) return cancel(row, "Not enough internship time left.", actor);
          final = { ...final, start: dates.start, dueOn: dates.dueOn, shortened: dates.shortened, endUnknown: dates.endUnknown, tasks: final.tasks.map((task, position) => ({ ...task, dueOn: dates.taskDue[position]! })) };
          await save({ final });
        }
        const project = await execute("project.create", {
          project: { name: final.name, description: final.description, team: final.teamId ? [] : final.applicationIds, dueOn: final.dueOn, programId: final.programId, plan: final.plan, planVisibleToInterns: true, links: final.links, handIn: "tasks" },
          ...(final.scope === "test" ? { testMode: true } : {}),
        }, actor, stepKey(assignmentId, "project"));
        projectId = String(project.id);
      }
      await save({ "approval.projectId": projectId });
      // Where the project came from, for the library's usage and the interns' history.
      await projects.updateOne({ _id: projectId }, { $set: { libraryId: row.libraryId, assignmentId } });

      step = "team";
      let members: string[] | undefined = approval.members;
      if (!members) {
        if (final.teamId) {
          if (!approval.teamAssigned) {
            try { await execute("team.assignProject", { id: final.teamId, projectId }, actor, stepKey(assignmentId, "team")); }
            catch (error) { if (!(error instanceof DomainError && error.code === "CONFLICT" && /already on/.test(error.message))) throw error; }
            await save({ "approval.teamAssigned": true });
          }
          const [project, team] = await Promise.all([projects.findOne({ _id: projectId }, { projection: { team: 1 } }), teams.findOne({ _id: final.teamId }, { projection: { members: 1 } })]);
          members = (project?.team || []).map(String).filter((member: string) => (team?.members || []).includes(member));
        } else members = final.applicationIds;
        await save({ "approval.members": members });
      }
      if (!members!.length) throw new DomainError("CONFLICT", "Nobody on this project can take tasks now. An admin can finish without the tasks.");

      // Tasks not created yet keep their spacing but never start in the past.
      const pending = final.tasks.filter(task => !approval.taskResults?.[task.index] && !(approval.skippedTasks || []).includes(task.index));
      const tomorrow = addDays(today(), 1), earliest = pending.map(task => task.dueOn).sort()[0];
      if (earliest && earliest < tomorrow) {
        const shift = daysBetween(earliest, tomorrow);
        final = { ...final, tasks: final.tasks.map(task => pending.includes(task) ? { ...task, dueOn: addDays(task.dueOn, shift) } : task) };
        await save({ final });
      }
      for (const task of final.tasks) {
        if (approval.taskResults?.[task.index] || (approval.skippedTasks || []).includes(task.index)) continue;
        step = `task-${task.index}`;
        // One reminder about two days before the task is due (if it hasn't been started), not the next morning.
        const reminderAfterDays = task.reminderAfterDays === null ? null : Math.min(30, Math.max(1, daysBetween(today(), task.dueOn) - 2));
        const created = (await recovered(assignmentId, step, runners)) ?? await execute("task.createMany", {
          projectId, applicationIds: members, ...(final.teamId ? { teamId: final.teamId } : {}),
          title: task.title, description: task.description, dueOn: task.dueOn, required: task.required, reminderAfterDays,
        }, actor, stepKey(assignmentId, step));
        await save({ [`approval.taskResults.${task.index}`]: { teamTaskId: created?.[0]?.teamTaskId ?? null, count: Array.isArray(created) ? created.length : 0 } });
      }
      step = "finish";
      await finish(assignmentId, actor);
    } catch (error) {
      await assignments.updateOne({ _id: assignmentId, status: "approving" }, { $set: { "approval.error": { step, message: message(error), at: now() }, updatedAt: now() }, $unset: { "approval.leaseUntil": "" } });
      await changed();
      if (!(error instanceof DomainError)) logError(error, { assignmentId, step });
    }
  }

  /**
   * Marks an assignment done and, in the same transaction, frees the intern for their next project and
   * queues one "new project" email per intern (instead of an email per task), plus a portal notification.
   */
  async function finish(assignmentId: string, actor: Principal) {
    const row = await assignments.findOne({ _id: assignmentId });
    if (!row || row.status !== "approving") return;
    const members: string[] = row.approval?.members || [], projectId: string | null = row.approval?.projectId ?? null;
    const internClaims = (row.claims || []).filter((claim: string) => claim.startsWith("intern:"));
    const finished = await tx(stepKey(assignmentId, "finish"), actor, { method: "assignment.finish", assignmentId }, async session => {
      const opts = session ? { session } : undefined;
      const done = await assignments.updateOne({ _id: assignmentId, status: "approving" }, { $set: { status: "assigned", assignedAt: now(), updatedAt: now() }, $unset: { "approval.leaseUntil": "", "approval.error": "" } }, opts);
      if (!done.matchedCount) return false;
      if (internClaims.length) await claims.deleteMany({ _id: { $in: internClaims } }, opts);
      if (projectId && members.length) {
        for (const applicationId of members) await enqueue?.({ applicationId, status: "project-assigned", assignmentId, ...(row.source === "automatic" ? { quiet: "1" } : {}) }, session);
        const at = now();
        await notifications.insertMany(members.map(applicationId => ({
          _id: id("NTF"), recipientRole: "intern", applicationId, title: "You have a new project", body: `${row.final?.name ?? "Your project"} is ready. Open it to read the plan and start your first task.`,
          href: `/intern/portal/projects/${encodeURIComponent(projectId)}`, createdOn: at.toISOString(),
        })), opts);
        await events.insertOne({ _id: id("EVT"), type: "project.libraryAssigned", applicationIds: members, createdAt: at }, opts);
      }
      return true;
    });
    if (!finished) return;
    await auditEvent(audit, actor, "assignment.created", assignmentId, {
      libraryId: row.libraryId, projectId: row.approval?.projectId, interns: (row.approval?.members || []).length, tasks: Object.keys(row.approval?.taskResults || {}).length,
      skippedTasks: (row.approval?.skippedTasks || []).length, scope: row.scope,
    });
    await changed();
  }

  /** Recovery for an assignment that stopped with an error. */
  async function recover(method: string, p: Record<string, any>, actor: Principal) {
    const row = await assignments.findOne({ _id: text(p.id) });
    if (!row || (row.scope === "test" && !isAdmin(actor))) throw new DomainError("NOT_FOUND", "This assignment is no longer available.");
    if (row.status !== "approving") throw new DomainError("CONFLICT", `This assignment is ${row.status}.`);
    const approval = row.approval;
    if (approval.leaseUntil && new Date(approval.leaseUntil).getTime() > now().getTime()) throw new DomainError("CONFLICT", "This assignment is still running. Wait a moment and refresh.");
    if (method === "assignment.retry") {
      if (approval.runAs !== actor.id) throw new DomainError("FORBIDDEN", `${approval.claimedByName || "Another staff member"} started this. An admin can take over.`);
      later(() => run(row._id));
      return { id: row._id, status: "approving" };
    }
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can do this.");
    if (method === "assignment.takeOver") {
      await assignments.updateOne({ _id: row._id, status: "approving" }, { $set: { "approval.runAs": actor.id, "approval.runners": [...new Set([...(approval.runners || [approval.claimedBy]), actor.id])], updatedAt: now() } });
      await auditEvent(audit, actor, "assignment.takenOver", row._id, { from: approval.runAs });
      later(() => run(row._id));
      return { id: row._id, status: "approving" };
    }
    const projectId = approval.projectId ?? (await recovered(row._id, "project", approval.runners || [approval.claimedBy]))?.id ?? null;
    if (method === "assignment.finishWithout") {
      if (!projectId) throw new DomainError("CONFLICT", "No project was created yet. Cancel the assignment instead.");
      const done = new Set(Object.keys(approval.taskResults || {}).map(Number));
      const skipped = (row.final?.tasks || []).map((task: FinalTask) => task.index).filter((position: number) => !done.has(position));
      await assignments.updateOne({ _id: row._id, status: "approving" }, { $set: { "approval.projectId": projectId, "approval.skippedTasks": skipped, updatedAt: now() } });
      await finish(row._id, actor);
      return { id: row._id, status: "assigned", skippedTasks: skipped.length };
    }
    // assignment.cancel
    if (projectId) throw new DomainError("CONFLICT", "The project already exists. Retry, take over, or finish without the remaining tasks.");
    await cancel(row, text(p.reason).slice(0, 300) || "Cancelled by an admin.", actor);
    return { id: row._id, status: "cancelled" };
  }

  async function dismiss(p: Record<string, any>, actor: Principal) {
    const libraryId = text(p.libraryId), targetKey = text(p.teamId) || text(p.applicationId);
    if (!libraryId || !targetKey) throw new DomainError("INVALID_REQUEST", "Choose a project and an intern or team.");
    await dismissals.updateOne({ _id: `${libraryId}:${targetKey}` }, { $set: { libraryId, targetKey, by: actor.id, byName: actor.name, at: now(), reason: text(p.reason).slice(0, 200) } }, { upsert: true });
    await changed();
    return { libraryId, targetKey, dismissed: true };
  }

  async function list(p: Record<string, any>, actor: Principal) {
    const scope = dataScope(p, actor);
    const filter: Document = { scope };
    const status = text(p.status) || "all";
    if (status !== "all") filter.status = status;
    if (text(p.batch) && p.batch !== "all") filter.batch = text(p.batch);
    const allowed = await mentorScope(actor, interns);
    if (allowed) filter["target.applicationIds"] = { $in: allowed };
    const pageSize = Math.min(Math.max(Number(p.pageSize) || 20, 1), 50), page = Math.max(Number(p.page) || 1, 1);
    const [rows, total, counts] = await Promise.all([
      assignments.find(filter, { projection: { "final.plan": 0, "final.description": 0 } }).sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
      assignments.countDocuments(filter),
      assignments.aggregate([{ $match: { scope, ...(allowed ? { "target.applicationIds": { $in: allowed } } : {}) } }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
    ]);
    // A mentor sees only their own interns on a team assignment, never another mentor's.
    const shown = (row: Document): string[] => (row.target?.applicationIds || []).filter((applicationId: string) => !allowed || allowed.includes(applicationId));
    const ids = [...new Set(rows.flatMap(shown))];
    const nameRows = ids.length ? await applications.find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray() : [];
    const nameOf = new Map(nameRows.map(row => [row._id, String(row.name || "Intern")]));
    return {
      total, page, pageSize, scope, counts: Object.fromEntries(["approving", "assigned", "cancelled"].map(name => [name, counts.find(row => row._id === name)?.count ?? 0])),
      items: rows.map(row => ({
        id: row._id, libraryId: row.libraryId, title: row.final?.name, status: row.status, batch: row.batch, score: row.score, reasons: row.reasons, automatic: row.source === "automatic",
        target: { kind: row.target?.kind, teamId: row.target?.teamId ?? null, teamName: row.target?.teamName ?? null, people: shown(row).map((applicationId: string) => ({ id: applicationId, name: nameOf.get(applicationId) ?? "Removed intern" })) },
        start: row.final?.start, dueOn: row.final?.dueOn, shortened: Boolean(row.final?.shortened), createdAt: row.createdAt, assignedAt: row.assignedAt ?? null, cancelledReason: row.cancelledReason ?? null,
        approval: row.approval ? {
          by: row.approval.claimedByName, mine: row.approval.runAs === actor.id, projectId: row.approval.projectId ?? null, teamAssigned: Boolean(row.approval.teamAssigned),
          tasksDone: Object.keys(row.approval.taskResults || {}).map(Number), skippedTasks: row.approval.skippedTasks || [], error: row.approval.error ?? null,
          running: Boolean(row.approval.leaseUntil && new Date(row.approval.leaseUntil).getTime() > now().getTime()),
        } : null,
        tasks: (row.final?.tasks || []).map((task: FinalTask) => ({ index: task.index, title: task.title, dueOn: task.dueOn })),
      })),
    };
  }

  async function executeStaff(method: string, p: Record<string, any>, actor: Principal | null) {
    if (method === "assignment.suggest") { staff(actor, "projects.read", "interns.read"); return suggest(p, actor); }
    if (method === "assignment.list") { staff(actor, "projects.read"); return list(p, actor); }
    if (method === "assignment.dismiss") { staff(actor, "projects.read", "projects.manage"); return dismiss(p, actor); }
    staff(actor, "projects.read", "projects.manage", "tasks.read", "tasks.manage");
    if (method === "assignment.approve") return approve(p, actor);
    if (ASSIGNMENT_METHODS.has(method)) return recover(method, p, actor);
    throw new DomainError("NOT_IMPLEMENTED", "This assignment action is not available.");
  }

  /** Upkeep: resume runs a restart interrupted (one at a time), and expire unreviewed library projects. */
  async function maintain() {
    const at = now();
    const expired = await library.expire();
    const stalled = await assignments.find({ status: "approving", "approval.error": { $exists: false }, $or: [{ "approval.leaseUntil": { $exists: false } }, { "approval.leaseUntil": { $lt: at } }] }, { projection: { _id: 1 } }).limit(10).toArray();
    for (const row of stalled) await run(row._id);
    return { expired, resumed: stalled.length };
  }

  // ---- Automation (automation.service.ts) ---------------------------------------------------------

  /**
   * Who needs work now and what automation would do for each: assign (strong enough, within the
   * sweep's limit), leave for staff (below the threshold, or the role is on "suggest"), or nothing
   * suitable. Real accounts only, solo projects only. Scores leave out resume skills and count the
   * pairings picked earlier in the same sweep, exactly as approval re-scores them.
   */
  async function automaticPlan({ settingFor, max }: { settingFor: (programId: string) => AutomationSetting; max: number }) {
    const { index } = await catalog.load(), names = namer(index), day = today();
    const items = (await library.approved("real")).map(toItem);
    const usage = await usageFor(items.map(item => item.id));
    const found = [...(await people({ scope: "real", useResume: false, index })).values()].filter(person => needsWork(person, day));
    const results = suggestSolo(found, items, usage, day, names)
      .sort((a, b) => (b.suggestion?.score ?? -1) - (a.suggestion?.score ?? -1) || a.person.applicationId.localeCompare(b.person.applicationId));
    const picked = new Map<string, number>();
    const assign: (Entry & { name: string; title: string; score: number })[] = [];
    const decide: { applicationId: string; name: string; programId: string; title: string; score: number; why: "below" | "suggest" }[] = [];
    const unmatched: Person[] = [], reasons: string[] = [];
    let off = 0, deferred = 0;
    for (const entry of results) {
      const person = entry.person, setting = settingFor(person.programId);
      if (setting.mode === "off") { off++; continue; }
      const item = entry.suggestion ? items.find(candidate => candidate.id === entry.suggestion!.libraryId) : undefined;
      const pairKey = item ? usageKey(item.id, person.batch) : "";
      const check = item ? checkPair([person], item, (usage.get(pairKey) ?? 0) + (picked.get(pairKey) ?? 0), day, names) : null;
      if (!item || !check || !isMatch(check)) { unmatched.push(person); reasons.push(check && !isMatch(check) ? check.why : entry.noMatch ?? "No suitable project."); continue; }
      const base = { applicationId: person.applicationId, name: person.name, programId: person.programId, title: item.title, score: check.score };
      if (setting.mode === "suggest") { decide.push({ ...base, why: "suggest" }); continue; }
      const minScore = setting.mode === "all" ? 0 : setting.threshold;
      if (check.score < minScore) { decide.push({ ...base, why: "below" }); continue; }
      if (assign.length >= max) { deferred++; continue; }
      picked.set(pairKey, (picked.get(pairKey) ?? 0) + 1);
      assign.push({ libraryId: item.id, teamId: null, applicationIds: [person.applicationId], minScore, name: person.name, title: item.title, score: check.score });
    }
    return { needWork: found.length, assign, decide, unmatched: unmatched.length, gaps: gaps(unmatched, reasons, names), off, deferred };
  }

  /** Starts automation's pairings as the run-as account; the background runner creates them one at a time. */
  async function approveAutomatic(entries: Entry[], actor: Principal) {
    if (!entries.length) return { started: 0, skipped: 0, results: [] as Record<string, unknown>[] };
    return approveEntries(entries.slice(0, MAX_PER_APPROVAL), actor, true);
  }

  /** Automatic assignments since a moment (for the daily summary), and how many stopped with an error. */
  async function automaticSince(since: Date | null) {
    const [rows, stuck] = await Promise.all([
      assignments.find({ source: "automatic", status: { $ne: "cancelled" }, ...(since ? { createdAt: { $gte: since } } : {}) }, { projection: { "target.applicationIds": 1, "final.name": 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(500).toArray(),
      assignments.countDocuments({ source: "automatic", status: "approving", "approval.error": { $exists: true } }),
    ]);
    const ids = [...new Set(rows.flatMap(row => row.target?.applicationIds || []))];
    const nameRows = ids.length ? await applications.find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray() : [];
    const nameOf = new Map(nameRows.map(row => [row._id, String(row.name || "Intern")]));
    return { count: rows.length, stuck, lines: rows.slice(0, 10).map(row => `${(row.target?.applicationIds || []).map((applicationId: string) => nameOf.get(applicationId) ?? "Removed intern").join(", ")} → ${row.final?.name ?? "Project"}`) };
  }

  /** The project a "project-assigned" email is about, or null when it no longer applies (so it isn't sent). */
  async function deliveryCheck(applicationId: string, assignmentId: string, directProjectId = ""): Promise<ProjectEmail | null> {
    // Staff can also put an intern on a project directly (Projects or Teams page), with no library assignment.
    const row = assignmentId ? await assignments.findOne({ _id: assignmentId, status: "assigned" }) : null;
    const projectId = assignmentId ? row?.approval?.projectId : directProjectId;
    if (!projectId) return null;
    const [project, intern] = await Promise.all([projects.findOne({ _id: projectId }), interns.findOne({ applicationId, status: "Active" }, { projection: { _id: 1 } })]);
    if (!project || !intern || project.status === "Completed" || !(project.team || []).includes(applicationId)) return null;
    const own = await tasks.find({ projectId, applicationId }, { projection: { title: 1, dueOn: 1, kind: 1 } }).limit(101).toArray();
    const whole = own.find(isProjectWork);
    own.sort((a, b) => String(a.dueOn ?? "").localeCompare(String(b.dueOn ?? "")));
    return {
      id: String(projectId), name: String(project.name || row?.final?.name || "Your project"), startOn: String(row?.final?.start || ""), dueOn: String(project.dueOn || row?.final?.dueOn || ""),
      tasks: own.filter(task => !isProjectWork(task)).map(task => ({ title: String(task.title || "Task"), dueOn: String(task.dueOn || "") })), ...(whole ? { wholeProject: true } : {}),
    };
  }

  /**
   * What an agent should build next, with no names: interns without work and joiners coming soon,
   * by role and schedule, and the skills idle interns have that no approved project covers. Groups
   * smaller than three are left out.
   */
  async function demand(key: AgentKey) {
    const { index } = await catalog.load(), names = namer(index);
    const found = [...(await people({ scope: key.scope, useResume: false, index })).values()].filter(person => key.programIds.includes(person.programId));
    const idle = found.filter(person => !person.hasActiveProject);
    const group = (rows: { programId: string; schedule: string }[]) => {
      const counts = new Map<string, number>();
      for (const row of rows) counts.set(`${row.programId}|${row.schedule}`, (counts.get(`${row.programId}|${row.schedule}`) ?? 0) + 1);
      return [...counts.entries()].filter(([, count]) => count >= MIN_GROUP).map(([groupKey, count]) => ({ programId: groupKey.split("|")[0], schedule: groupKey.split("|")[1], count }));
    };
    const covered = new Set((await library.approved(key.scope, key.programIds)).flatMap(row => [...(row.skills?.required || []), ...(row.skills?.nice || [])]));
    const skillCounts = new Map<string, number>();
    for (const person of idle) for (const skill of person.skills) skillCounts.set(skill, (skillCounts.get(skill) ?? 0) + 1);
    const windowEnd = addDays(today(), 30);
    const upcomingOffers = await offers.find({ status: "Accepted", startOn: { $gte: today(), $lte: windowEnd } }, { projection: { applicationId: 1 } }).limit(5000).toArray();
    const upcomingIds = upcomingOffers.map(row => String(row.applicationId));
    const [upcomingApps, alreadyInterns] = upcomingIds.length ? await Promise.all([
      applications.find({ _id: { $in: upcomingIds }, status: "Selected", programId: { $in: key.programIds }, ...applicationScope(key.scope) }, { projection: { programId: 1, schedule: 1 } }).toArray(),
      interns.find({ applicationId: { $in: upcomingIds } }, { projection: { applicationId: 1 } }).toArray(),
    ]) : [[], []];
    const internSet = new Set(alreadyInterns.map(row => String(row.applicationId)));
    return {
      internsWithoutWork: group(idle.map(person => ({ programId: person.programId, schedule: person.schedule }))),
      joiningNext30Days: group(upcomingApps.filter(app => !internSet.has(app._id)).map(app => ({ programId: String(app.programId), schedule: app.schedule === "part_time" ? "part_time" : "full_time" }))),
      idleSkills: [...skillCounts.entries()].filter(([, count]) => count >= MIN_GROUP).sort((a, b) => b[1] - a[1]).slice(0, 15)
        .map(([slug, count]) => ({ skill: slug, name: names(slug), interns: count, coveredByLibrary: covered.has(slug) })),
      library: await library.stock(key.programIds, key.scope),
    };
  }

  // ---- On-demand project requests (project-requests/requests.service.ts) --------------------------

  /**
   * One intern as a project request needs them: typed skills only (never resume skills), and how
   * many approved library projects already fit them, so staff can assign one instead of asking agents.
   */
  async function requestCandidate(scope: DataScope, applicationId: string) {
    const { index } = await catalog.load(), names = namer(index);
    const person = (await people({ scope, ids: [applicationId], useResume: false, index })).get(applicationId) ?? null;
    if (!person) return null;
    const items = (await library.approved(scope, [person.programId])).map(toItem);
    const usage = await usageFor(items.map(item => item.id));
    const [entry] = suggestSolo([person], items, usage, today(), names);
    const fits = entry?.suggestion ? 1 + entry.alternatives.length : 0;
    return { person, names, fits, best: entry?.suggestion ? { libraryId: entry.suggestion.libraryId, title: entry.suggestion.title, score: entry.suggestion.score } : null };
  }

  /** Real interns who need work, with their best approved library match's score (null when none). */
  async function needingWork() {
    const { index } = await catalog.load(), names = namer(index), day = today();
    const items = (await library.approved("real")).map(toItem);
    const usage = await usageFor(items.map(item => item.id));
    const found = [...(await people({ scope: "real", useResume: false, index })).values()].filter(person => needsWork(person, day));
    return suggestSolo(found, items, usage, day, names).map(entry => ({ person: entry.person, best: entry.suggestion?.score ?? null }));
  }

  return { initialize, supports: (method: string) => ASSIGNMENT_METHODS.has(method), execute: executeStaff, run, maintain, demand, automaticPlan, approveAutomatic, automaticSince, deliveryCheck, requestCandidate, needingWork };
}
export type Assignments = ReturnType<typeof createAssignments>;
