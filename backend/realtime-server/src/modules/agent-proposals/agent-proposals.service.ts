import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id, stringValue } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { dataScope } from "../../shared/test-scope";
import { isAdmin, requirePermission } from "../access/policy";
import { mentorScope } from "../access/mentor-scope";
import { auditEvent } from "../audit/decision-audit";
import { roleStatus } from "../programs/programs.service";
import { civilToday, validCivilDate } from "../programs/schedule.mjs";
import type { AgentKey, AgentScope } from "../agent-access/agent-keys";
import { readProposal, titleKey, type ProposalLink, type ProposalTask } from "./proposal-input";

/**
 * Project proposals from AI agents (docs/agent-portal-connection.md).
 *
 * Agents only ever write here. Nothing reaches interns until a staff member approves a proposal;
 * approval then runs the portal's own `project.create`, `team.assignProject` and `task.createMany`
 * as that staff member, so notifications, emails, reminders, audit and permissions are exactly
 * those of work created by hand. Each step has a fixed request ID and is recorded on the proposal,
 * so an approval that stops partway (a restart, an intern who left) resumes without duplicates.
 */

type Row = Document & { _id: string };
type Execute = (method: string, params: Record<string, any>, actor: Principal | null, key: string) => Promise<any>;

export const AGENT_PROPOSAL_METHODS = new Set([
  "agentProposal.list", "agentProposal.get", "agentProposal.approve", "agentProposal.reject",
  "agentProposal.retry", "agentProposal.takeOver", "agentProposal.finishWithout", "agentProposal.release",
]);
export const PROPOSAL_STATUSES = ["pending", "approving", "approved", "rejected", "withdrawn", "expired"] as const;
const OPEN = ["pending", "approving"], ACTIVE = ["pending", "approving", "approved"];
const DAY = 86_400_000, PENDING_DAYS = 21, PURGE_DAYS = 180, DUPLICATE_DAYS = 180, LEASE_MS = 90_000;
const ID = /^[\w-]{1,80}$/;
/** The request ID of one approval step; fixed, so a retried step returns its first result instead of running twice. */
export const stepKey = (proposalId: string, step: string) => `agp-${proposalId}-${step}`;

type FinalTask = ProposalTask & { index: number };
type Final = {
  name: string; description: string; plan: string; links: ProposalLink[]; dueOn: string; programId: string; scope: AgentScope;
  teamId: string | null; applicationIds: string[]; tasks: FinalTask[]; edited: boolean;
};

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const firstName = (name: unknown) => String(name || "").trim().split(/\s+/)[0] || "Intern";
const message = (error: unknown) => error instanceof DomainError ? error.message : "The portal could not finish this step. Retry, or ask an admin.";

export function createAgentProposals({ collection, execute, account, now = () => new Date(), background, logError = () => {} }: {
  collection: (name: string) => Collection<Row>;
  execute: Execute;
  /** The staff member an approval runs as, read fresh so revoked access stops it. */
  account: (userId: string) => Promise<Principal | null>;
  now?: () => Date;
  /** Runs an approval after the staff command has answered (tests pass their own to await it). */
  background?: (task: () => Promise<void>) => void;
  logError?: (error: unknown, detail: Record<string, unknown>) => void;
}) {
  const proposals = collection("agent_proposals"), applications = collection("applications"), interns = collection("interns"), programs = collection("programs");
  const teams = collection("teams"), projects = collection("projects"), commands = collection("commands"), events = collection("events"), audit = collection("staff_audit");
  const later = background ?? ((task: () => Promise<void>) => { void task().catch(error => logError(error, { where: "approval" })); });

  async function initialize() {
    await Promise.all([
      proposals.createIndex({ activeRef: 1 }, { unique: true, partialFilterExpression: { activeRef: { $exists: true } } }),
      proposals.createIndex({ scope: 1, status: 1, createdAt: -1 }),
      proposals.createIndex({ programId: 1, scope: 1, externalRef: 1 }),
      proposals.createIndex({ programId: 1, scope: 1, titleKey: 1 }),
      proposals.createIndex({ keyId: 1, createdAt: -1 }),
      proposals.createIndex({ applicationIds: 1 }),
      proposals.createIndex({ "approval.final.applicationIds": 1 }),
      proposals.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
  }

  const changed = () => events.insertOne({ _id: id("EVT"), type: "agentProposal.changed", applicationIds: [], createdAt: now() });
  function staff(actor: Principal | null, ...permissions: string[]): asserts actor is Principal {
    // Checked here as well as in the staff policy, which only runs for staff callers.
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required.");
    requirePermission(actor, ...permissions);
  }
  /** Test proposals belong to Test mode, which is admin-only; everyone else never sees them. */
  async function load(proposalId: unknown, actor: Principal) {
    const row = await proposals.findOne({ _id: text(proposalId) });
    if (!row || (row.scope === "test" && !isAdmin(actor))) throw new DomainError("NOT_FOUND", "This proposal is no longer available. Refresh the list.");
    return row;
  }

  /**
   * Who a proposal would go to, and whether the project can be created now: the role is published,
   * the interns are active, in that role, and real or test like the proposal. Teams count their
   * eligible members only, as `team.assignProject` does.
   */
  async function checkPeople(input: { programId: string; scope: AgentScope; teamId: string | null; applicationIds: string[] }) {
    const errors: string[] = [];
    const role = await programs.findOne({ _id: input.programId }, { projection: { name: 1, status: 1 } });
    if (!role) errors.push("programId: that internship role doesn't exist.");
    else if (roleStatus(role) !== "published") errors.push(`programId: the ${role.name} role is ${roleStatus(role)}; staff must publish it before projects can be created in it.`);
    let team: Row | null = null, ids = input.applicationIds;
    if (input.teamId) {
      team = await teams.findOne({ _id: input.teamId, status: "Active" }, { projection: { name: 1, members: 1, test: 1 } });
      if (!team) errors.push("teamId: that team isn't active. Choose one from list_teams.");
      ids = (team?.members || []).map(String);
    }
    const [apps, active] = ids.length ? await Promise.all([
      applications.find({ _id: { $in: ids } }, { projection: { programId: 1, status: 1, test: 1, name: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids }, status: "Active" }, { projection: { applicationId: 1 } }).toArray(),
    ]) : [[], []];
    const byId = new Map(apps.map(app => [app._id, app])), activeIds = new Set(active.map(row => String(row.applicationId)));
    const members: string[] = [];
    for (const applicationId of ids) {
      const app = byId.get(applicationId);
      const fits = app && app.programId === input.programId && (app.test === true) === (input.scope === "test") && activeIds.has(applicationId);
      if (fits) { members.push(applicationId); continue; }
      if (input.teamId) continue;
      if (!app) errors.push(`${applicationId}: no such intern.`);
      else if ((app.test === true) !== (input.scope === "test")) errors.push(`${applicationId}: ${input.scope === "test" ? "this key works with test accounts only" : "test accounts can't be given real projects"}.`);
      else if (app.programId !== input.programId) errors.push(`${applicationId}: not an intern in this role.`);
      else errors.push(`${applicationId}: no longer an active intern.`);
    }
    if (input.teamId && team && !members.length) errors.push("teamId: nobody on that team is an active intern in this role.");
    return { errors, members, roleName: String(role?.name || ""), team };
  }

  async function duplicateOf(programId: string, scope: AgentScope, key: string, at: Date) {
    const since = new Date(at.getTime() - DUPLICATE_DAYS * DAY);
    const twin = await proposals.findOne({ programId, scope, titleKey: key, status: { $in: ACTIVE }, createdAt: { $gte: since } }, { projection: { title: 1, status: 1 } });
    if (twin) return `title: matches the ${twin.status} proposal "${twin.title}". Propose something new.`;
    const sinceDay = civilToday(since);
    const recent = await projects.find({ programId, createdOn: { $gte: sinceDay }, ...(scope === "test" ? { test: true } : { test: { $ne: true } }) }, { projection: { name: 1 } }).limit(5000).toArray();
    const project = recent.find(row => titleKey(String(row.name || "")) === key);
    return project ? `title: matches the existing project "${project.name}". Propose something new.` : null;
  }

  // ---- Agent side (called only by the agent API, with a resolved key) --------------------------

  async function submit(key: AgentKey, items: unknown) {
    if (!Array.isArray(items) || !items.length) throw new DomainError("INVALID_REQUEST", "Send proposals as a non-empty list.");
    if (items.length > key.caps.maxProposalsPerCall) throw new DomainError("INVALID_REQUEST", `Send at most ${key.caps.maxProposalsPerCall} proposals at a time.`);
    const at = now(), today = civilToday(at);
    const [pending, lastDay] = await Promise.all([
      proposals.countDocuments({ keyId: key.id, status: { $in: OPEN } }),
      proposals.countDocuments({ keyId: key.id, createdAt: { $gte: new Date(at.getTime() - DAY) } }),
    ]);
    let room = Math.min(key.caps.maxPending - pending, key.caps.maxPerDay - lastDay);
    const results: Record<string, unknown>[] = [], accepted: string[] = [], refs = new Set<string>(), titles = new Set<string>();
    for (const [index, raw] of items.entries()) {
      const ref = text((raw as any)?.externalRef) || `#${index}`;
      const reject = (errors: string[]) => { results.push({ ref, status: "rejected", errors }); };
      const { value, errors } = readProposal(raw, key.caps, today);
      if (!value) { reject(errors); continue; }
      if (!key.programIds.includes(value.programId)) { reject([`programId: this key works for ${key.programIds.join(", ")} only.`]); continue; }
      const activeRef = `${value.programId}:${key.scope}:${value.externalRef}`;
      if (refs.has(activeRef)) { reject(["externalRef: used twice in this batch."]); continue; }
      refs.add(activeRef);
      // The same plan sent again (a retry, a second run) returns the proposal made the first time.
      const existing = await proposals.findOne({ activeRef }, { projection: { revision: 1, status: 1 } });
      if (existing) { results.push({ ref, status: "accepted", proposalId: existing._id, revision: existing.revision, existing: true, proposalStatus: existing.status }); continue; }
      const key2 = titleKey(value.title);
      if (titles.has(`${value.programId}:${key2}`)) { reject(["title: two proposals in this batch have the same title."]); continue; }
      const duplicate = await duplicateOf(value.programId, key.scope, key2, at);
      if (duplicate) { reject([duplicate]); continue; }
      const people = await checkPeople({ programId: value.programId, scope: key.scope, teamId: value.teamId, applicationIds: value.applicationIds });
      if (people.errors.length) { reject(people.errors); continue; }
      if (room <= 0) { reject([`Limit reached: at most ${key.caps.maxPending} proposals waiting and ${key.caps.maxPerDay} a day for this program. Wait for staff to decide some.`]); continue; }
      const revision = 1 + await proposals.countDocuments({ programId: value.programId, scope: key.scope, externalRef: value.externalRef });
      const row: Row = {
        _id: id("AGP"), keyId: key.id, keyLabel: key.label, programId: value.programId, programName: people.roleName, scope: key.scope,
        externalRef: value.externalRef, revision, activeRef, titleKey: key2, title: value.title, description: value.description, plan: value.plan,
        category: value.category, links: value.links, teamId: value.teamId, teamName: people.team ? String(people.team.name || "") : null,
        applicationIds: people.members, dueOn: value.dueOn, tasks: value.tasks, status: "pending",
        createdAt: at, updatedAt: at, expiresAt: new Date(at.getTime() + PENDING_DAYS * DAY),
      };
      try { await proposals.insertOne(row); }
      catch (error: any) {
        if (error?.code !== 11000) throw error;
        const raced = await proposals.findOne({ activeRef }, { projection: { revision: 1, status: 1 } });
        if (!raced) throw error;
        results.push({ ref, status: "accepted", proposalId: raced._id, revision: raced.revision, existing: true, proposalStatus: raced.status }); continue;
      }
      room--; titles.add(`${value.programId}:${key2}`); accepted.push(row._id);
      results.push({ ref, status: "accepted", proposalId: row._id, revision, existing: false, proposalStatus: "pending" });
    }
    await audit.insertOne({ _id: id("AUD"), action: "agentProposal.submitted", actorId: key.id, actorName: `Agent: ${key.label}`, targetId: key.id, detail: { scope: key.scope, accepted, rejected: results.length - accepted.length - results.filter(item => item.existing).length }, createdAt: at });
    if (accepted.length) await changed();
    return { accepted: accepted.length, results };
  }

  const forAgent = (row: Row) => ({
    id: row._id, externalRef: row.externalRef, revision: row.revision, programId: row.programId, title: row.title, status: row.status,
    createdAt: row.createdAt, decidedAt: row.review?.at ?? null, reason: row.review?.reason ?? null, edited: Boolean(row.review?.edited),
    projectId: row.approval?.projectId ?? null, tasksCreated: Object.keys(row.approval?.taskResults || {}).length,
    note: row.status === "approving" ? (row.approval?.error ? "Approval paused; staff are finishing it." : "Being created now.") : row.status === "pending" && row.lastError ? row.lastError : null,
  });

  async function agentList(key: AgentKey, query: { ids?: string[]; refs?: string[]; status?: string; cursor?: string; limit?: number }) {
    const filter: Document = { programId: { $in: key.programIds }, scope: key.scope };
    if (query.ids?.length) filter._id = { $in: query.ids.slice(0, 100) };
    if (query.refs?.length) filter.externalRef = { $in: query.refs.slice(0, 100) };
    if (query.status) {
      if (!(PROPOSAL_STATUSES as readonly string[]).includes(query.status)) throw new DomainError("INVALID_REQUEST", `status: use one of ${PROPOSAL_STATUSES.join(", ")}.`);
      filter.status = query.status;
    }
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100), offset = Math.max(Number(query.cursor) || 0, 0);
    const rows = await proposals.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit + 1).toArray();
    return { items: rows.slice(0, limit).map(forAgent), nextCursor: rows.length > limit ? String(offset + limit) : null };
  }

  /** This program's proposals (any status) in the window, so an agent can avoid repeating itself. */
  async function recentForAgent(key: AgentKey, since: Date) {
    const rows = await proposals.find({ programId: { $in: key.programIds }, scope: key.scope, createdAt: { $gte: since } }, { projection: { title: 1, status: 1, externalRef: 1, revision: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(500).toArray();
    return rows.map(row => ({ id: row._id, title: row.title, status: row.status, externalRef: row.externalRef, revision: row.revision }));
  }

  async function withdraw(key: AgentKey, proposalId: string) {
    const at = now();
    const done = await proposals.updateOne(
      { _id: proposalId, programId: { $in: key.programIds }, scope: key.scope, status: "pending" },
      { $set: { status: "withdrawn", updatedAt: at, purgeAt: new Date(at.getTime() + PURGE_DAYS * DAY) }, $unset: { activeRef: "" } },
    );
    if (!done.matchedCount) {
      const row = await proposals.findOne({ _id: proposalId, programId: { $in: key.programIds }, scope: key.scope }, { projection: { status: 1 } });
      if (!row) throw new DomainError("NOT_FOUND", "No such proposal for this program.");
      throw new DomainError("CONFLICT", `This proposal is already ${row.status}; only pending proposals can be withdrawn.`);
    }
    await audit.insertOne({ _id: id("AUD"), action: "agentProposal.withdrawn", actorId: key.id, actorName: `Agent: ${key.label}`, targetId: proposalId, detail: {}, createdAt: at });
    await changed();
    return { id: proposalId, status: "withdrawn" };
  }

  // ---- Staff side (WebSocket commands) ----------------------------------------------------------

  const summary = (row: Row) => ({
    id: row._id, title: row.title, category: row.category || "", programId: row.programId, programName: row.programName, keyLabel: row.keyLabel, scope: row.scope,
    externalRef: row.externalRef, revision: row.revision, status: row.status, teamId: row.teamId ?? null, teamName: row.teamName ?? null,
    interns: (row.applicationIds || []).length, tasks: (row.tasks || []).length, dueOn: row.dueOn, createdAt: row.createdAt, updatedAt: row.updatedAt, expiresAt: row.expiresAt ?? null,
    reviewerName: row.review?.byName ?? null, decidedAt: row.review?.at ?? null, reason: row.review?.reason ?? null, projectId: row.approval?.projectId ?? null,
    approvingBy: row.status === "approving" ? row.approval?.claimedByName ?? null : null, approvalError: row.status === "approving" ? row.approval?.error?.message ?? null : null,
    lastError: row.status === "pending" ? row.lastError ?? null : null,
  });

  async function list(p: Record<string, any>, actor: Principal) {
    const scope = dataScope(p, actor);
    const base: Document = { scope };
    const programId = text(p.programId);
    if (programId && programId !== "all") base.programId = programId;
    const filter: Document = { ...base };
    const status = text(p.status) || "pending";
    if (status !== "all") {
      if (!(PROPOSAL_STATUSES as readonly string[]).includes(status)) throw new DomainError("INVALID_REQUEST", "Choose a valid status.");
      filter.status = status;
    }
    const search = text(p.search).slice(0, 80);
    if (search) filter.title = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    const pageSize = Math.min(Math.max(Number(p.pageSize) || 20, 1), 50), page = Math.max(Number(p.page) || 1, 1);
    const [rows, total, statusCounts, programRows] = await Promise.all([
      proposals.find(filter, { projection: { plan: 0 } }).sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
      proposals.countDocuments(filter),
      proposals.aggregate([{ $match: base }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
      proposals.aggregate([{ $match: { scope } }, { $group: { _id: "$programId", count: { $sum: 1 } } }]).toArray(),
    ]);
    const counts = Object.fromEntries(PROPOSAL_STATUSES.map(name => [name, 0])) as Record<string, number>;
    for (const row of statusCounts) if (row._id in counts) counts[String(row._id)] = row.count;
    const programIds = programRows.map(row => String(row._id));
    const names = programIds.length ? await programs.find({ _id: { $in: programIds } }, { projection: { name: 1 } }).toArray() : [];
    return {
      items: rows.map(summary), total, page, pageSize, counts, scope,
      programs: programIds.map(programId => ({ id: programId, name: String(names.find(row => row._id === programId)?.name || programId) })),
    };
  }

  async function get(p: Record<string, any>, actor: Principal) {
    const row = await load(p.id, actor);
    const visible = await mentorScope(actor, interns);
    const ids = [...new Set([...(row.applicationIds || []), ...(row.approval?.final?.applicationIds || []), ...(row.approval?.members || [])].map(String))];
    const [apps, active, team] = await Promise.all([
      ids.length ? applications.find({ _id: { $in: ids } }, { projection: { name: 1, batch: 1, schedule: 1 } }).toArray() : [],
      ids.length ? interns.find({ applicationId: { $in: ids }, status: "Active" }, { projection: { applicationId: 1 } }).toArray() : [],
      row.teamId ? teams.findOne({ _id: row.teamId }, { projection: { name: 1, status: 1, members: 1 } }) : null,
    ]);
    const activeIds = new Set(active.map(item => String(item.applicationId)));
    const people = ids.map(applicationId => {
      const app = apps.find(item => item._id === applicationId);
      // Mentors see full names only for their own interns, as everywhere else in the dashboard.
      const name = !app ? "Removed intern" : visible && !visible.includes(applicationId) ? firstName(app.name) : String(app.name || "");
      return { id: applicationId, name, batch: app?.batch ?? null, schedule: app?.schedule ?? null, active: activeIds.has(applicationId) };
    });
    const warnings = row.status === "pending"
      ? (await checkPeople({ programId: row.programId, scope: row.scope, teamId: row.teamId ?? null, applicationIds: row.teamId ? [] : row.applicationIds || [] })).errors
      : [];
    const links = (row.links || []).map((link: ProposalLink) => { let host = ""; try { host = new URL(link.url).host; } catch { /* kept empty */ } return { ...link, host }; });
    const approval = row.approval ? {
      claimedByName: row.approval.claimedByName, claimedAt: row.approval.claimedAt, mine: row.approval.runAs === actor.id, projectId: row.approval.projectId ?? null, teamAssigned: Boolean(row.approval.teamAssigned),
      tasksDone: Object.keys(row.approval.taskResults || {}).map(Number), skippedTasks: row.approval.skippedTasks || [], error: row.approval.error ?? null,
      running: Boolean(row.approval.leaseUntil && new Date(row.approval.leaseUntil).getTime() > now().getTime()), final: row.approval.final,
    } : null;
    return {
      ...summary(row), description: row.description, plan: row.plan || "", links, tasks: row.tasks || [], applicationIds: row.applicationIds || [], people,
      team: team ? { id: team._id, name: team.name, status: team.status, size: (team.members || []).length } : null, warnings, approval,
    };
  }

  function buildFinal(row: Row, raw: unknown): Final {
    const edits = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, any> : {};
    const bad = (why: string) => { throw new DomainError("INVALID_REQUEST", why); };
    const sized = (value: unknown, label: string, min: number, max: number) => { const v = text(value); if (v.length < min || v.length > max) bad(`${label} must be ${min} to ${max} characters.`); return v; };
    const today = civilToday(now());
    const dateOf = (value: unknown, label: string) => { const day = text(value); if (!validCivilDate(day) || day < today) bad(`Choose a ${label} from today onwards.`); return day; };
    const name = edits.name !== undefined ? sized(edits.name, "The project name", 3, 200) : String(row.title);
    const description = edits.description !== undefined ? sized(edits.description, "The description", 12, 5000) : String(row.description);
    const dueOn = edits.dueOn !== undefined ? dateOf(edits.dueOn, "project due date") : String(row.dueOn);
    let applicationIds: string[] = row.teamId ? [] : (row.applicationIds || []).map(String);
    if (edits.applicationIds !== undefined) {
      if (row.teamId) bad("This proposal is for a team. Change the team in Teams, or reject the proposal.");
      if (!Array.isArray(edits.applicationIds) || !edits.applicationIds.length || edits.applicationIds.length > 100 || edits.applicationIds.some((value: unknown) => typeof value !== "string" || !ID.test(value))) bad("Choose 1 to 100 interns.");
      applicationIds = [...new Set(edits.applicationIds as string[])];
    }
    const taskEdits: any[] = Array.isArray(edits.tasks) ? edits.tasks : [];
    const tasks: FinalTask[] = (row.tasks || []).flatMap((task: ProposalTask, index: number) => {
      const change = taskEdits.find(item => item && item.index === index) || {};
      if (change.include === false) return [];
      const title = change.title !== undefined ? sized(change.title, "A task title", 3, 200) : task.title;
      const due = change.dueOn !== undefined ? dateOf(change.dueOn, "task due date") : task.dueOn;
      if (due > dueOn) bad(`"${title}" is due after the project. Move it to ${dueOn} or earlier.`);
      return [{ ...task, title, dueOn: due, index }];
    });
    if (!tasks.length) bad("Keep at least one task, or reject the proposal.");
    const edited = name !== row.title || description !== row.description || dueOn !== row.dueOn || tasks.length !== (row.tasks || []).length
      || tasks.some(task => task.title !== row.tasks[task.index].title || task.dueOn !== row.tasks[task.index].dueOn)
      || (!row.teamId && applicationIds.join() !== (row.applicationIds || []).join());
    return { name, description, plan: String(row.plan || ""), links: row.links || [], dueOn, programId: row.programId, scope: row.scope, teamId: row.teamId ?? null, applicationIds, tasks, edited };
  }

  async function approve(p: Record<string, any>, actor: Principal) {
    const row = await load(p.id, actor);
    if (row.scope === "test" && !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can approve test proposals.");
    if (row.status === "approving" && row.approval?.claimedBy === actor.id) { later(() => run(row._id)); return { id: row._id, status: "approving" }; }
    if (row.status !== "pending") throw new DomainError("CONFLICT", `This proposal is already ${row.status}. Refresh to see it.`);
    const final = buildFinal(row, p.edits);
    const check = await checkPeople({ programId: final.programId, scope: final.scope, teamId: final.teamId, applicationIds: final.applicationIds });
    if (check.errors.length) throw new DomainError("CONFLICT", check.errors.join(" "));
    const at = now();
    const claimed = await proposals.updateOne({ _id: row._id, status: "pending" }, {
      $set: { status: "approving", updatedAt: at, approval: { claimedBy: actor.id, claimedByName: actor.name, claimedAt: at, runAs: actor.id, runners: [actor.id], final, taskResults: {}, skippedTasks: [] } },
      $unset: { lastError: "" },
    });
    if (!claimed.matchedCount) throw new DomainError("CONFLICT", "Someone else just decided this proposal. Refresh to see it.");
    await changed();
    later(() => run(row._id));
    return { id: row._id, status: "approving" };
  }

  /** A step's result saved under an earlier approver's request ID (before a take-over), if it ran. */
  async function recovered(proposalId: string, step: string, runners: string[]) {
    for (const runner of runners) {
      const saved = await commands.findOne({ _id: `${runner}:${stepKey(proposalId, step)}` }, { projection: { result: 1 } });
      if (saved) return saved.result;
    }
    return null;
  }

  /** Runs (or resumes) one approval. A lease on the proposal keeps two runs from overlapping. */
  async function run(proposalId: string) {
    const leaseUntil = () => new Date(now().getTime() + LEASE_MS);
    const leased = await proposals.updateOne(
      { _id: proposalId, status: "approving", $or: [{ "approval.leaseUntil": { $exists: false } }, { "approval.leaseUntil": { $lt: now() } }] },
      { $set: { "approval.leaseUntil": leaseUntil() }, $unset: { "approval.error": "" } },
    );
    if (!leased.matchedCount) return;
    const row = (await proposals.findOne({ _id: proposalId }))!;
    const approval = row.approval, final: Final = approval.final, runners: string[] = approval.runners || [approval.claimedBy];
    const save = (fields: Document) => proposals.updateOne({ _id: proposalId, status: "approving" }, { $set: { ...fields, "approval.leaseUntil": leaseUntil(), updatedAt: now() } });
    let step = "start";
    try {
      const actor = await account(approval.runAs);
      if (!actor || actor.role !== "company") throw new DomainError("FORBIDDEN", `${approval.claimedByName || "The approver"} can no longer approve. An admin can take over.`);

      step = "project";
      let projectId: string | null = approval.projectId ?? (await recovered(proposalId, "project", runners))?.id ?? null;
      if (!projectId) {
        // Nothing exists yet: if the proposal can't be created as approved any more, hand it back for review.
        const check = await checkPeople({ programId: final.programId, scope: final.scope, teamId: final.teamId, applicationIds: final.applicationIds });
        if (check.errors.length) {
          await proposals.updateOne({ _id: proposalId, status: "approving" }, { $set: { status: "pending", updatedAt: now(), lastError: `Not approved: ${check.errors.join(" ")}` }, $unset: { approval: "" } });
          await changed();
          return;
        }
        const project = await execute("project.create", {
          project: { name: final.name, description: final.description, team: final.teamId ? [] : final.applicationIds, dueOn: final.dueOn, programId: final.programId, plan: final.plan, planVisibleToInterns: true, links: final.links },
          ...(final.scope === "test" ? { testMode: true } : {}),
        }, actor, stepKey(proposalId, "project"));
        projectId = String(project.id);
      }
      await save({ "approval.projectId": projectId });

      step = "team";
      let members: string[] | undefined = approval.members;
      if (!members) {
        if (final.teamId) {
          if (!approval.teamAssigned) {
            try { await execute("team.assignProject", { id: final.teamId, projectId }, actor, stepKey(proposalId, "team")); }
            catch (error) { if (!(error instanceof DomainError && error.code === "CONFLICT" && /already on/.test(error.message))) throw error; }
            await save({ "approval.teamAssigned": true });
          }
          const [project, team] = await Promise.all([projects.findOne({ _id: projectId }, { projection: { team: 1 } }), teams.findOne({ _id: final.teamId }, { projection: { members: 1 } })]);
          members = (project?.team || []).map(String).filter((member: string) => (team?.members || []).includes(member));
        } else members = final.applicationIds;
        await save({ "approval.members": members });
      }
      if (!members!.length) throw new DomainError("CONFLICT", "Nobody on this project can take tasks now. An admin can finish without the tasks.");

      for (const task of final.tasks) {
        if (approval.taskResults?.[task.index] || (approval.skippedTasks || []).includes(task.index)) continue;
        step = `task-${task.index}`;
        const created = (await recovered(proposalId, step, runners)) ?? await execute("task.createMany", {
          projectId, applicationIds: members, ...(final.teamId ? { teamId: final.teamId } : {}),
          title: task.title, description: task.description, dueOn: task.dueOn, required: task.required, reminderAfterDays: task.reminderAfterDays,
        }, actor, stepKey(proposalId, step));
        await save({ [`approval.taskResults.${task.index}`]: { teamTaskId: created?.[0]?.teamTaskId ?? null, count: Array.isArray(created) ? created.length : 0 } });
      }
      await finish(proposalId, actor);
    } catch (error) {
      await proposals.updateOne({ _id: proposalId, status: "approving" }, { $set: { "approval.error": { step, message: message(error), at: now() }, updatedAt: now() }, $unset: { "approval.leaseUntil": "" } });
      await changed();
      if (!(error instanceof DomainError)) logError(error, { proposalId, step });
    }
  }

  async function finish(proposalId: string, actor: Principal) {
    const row = (await proposals.findOne({ _id: proposalId }))!;
    const approval = row.approval, at = now();
    const done = await proposals.updateOne({ _id: proposalId, status: "approving" }, {
      $set: { status: "approved", updatedAt: at, review: { by: approval.claimedBy, byName: approval.claimedByName, at, edited: Boolean(approval.final?.edited) } },
      $unset: { "approval.leaseUntil": "", "approval.error": "" },
    });
    if (!done.matchedCount) return;
    await auditEvent(audit, actor, "agentProposal.approved", proposalId, {
      projectId: approval.projectId, tasks: Object.keys(approval.taskResults || {}).length, skippedTasks: (approval.skippedTasks || []).length,
      interns: (approval.members || []).length, edited: Boolean(approval.final?.edited), scope: row.scope, agent: row.keyLabel,
    }, at);
    await changed();
  }

  async function reject(p: Record<string, any>, actor: Principal) {
    const row = await load(p.id, actor);
    if (row.scope === "test" && !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can decide test proposals.");
    const reason = text(p.reason).replace(/\s+/g, " ");
    if (reason.length < 3 || reason.length > 300) throw new DomainError("INVALID_REQUEST", "Give the agent a reason of 3 to 300 characters; it uses it to improve the next plan.");
    const at = now();
    const done = await proposals.updateOne({ _id: row._id, status: "pending" }, {
      $set: { status: "rejected", updatedAt: at, purgeAt: new Date(at.getTime() + PURGE_DAYS * DAY), review: { by: actor.id, byName: actor.name, at, reason } },
      $unset: { activeRef: "" },
    });
    if (!done.matchedCount) throw new DomainError("CONFLICT", `This proposal is already ${(await proposals.findOne({ _id: row._id }, { projection: { status: 1 } }))?.status ?? "gone"}. Refresh to see it.`);
    await auditEvent(audit, actor, "agentProposal.rejected", row._id, { reason, agent: row.keyLabel, scope: row.scope }, at);
    await changed();
    return { id: row._id, status: "rejected" };
  }

  /** Recovery for an approval that stopped with an error. */
  async function recover(method: string, p: Record<string, any>, actor: Principal) {
    const row = await load(p.id, actor);
    if (row.status !== "approving") throw new DomainError("CONFLICT", `This proposal is ${row.status}, not being approved.`);
    const approval = row.approval;
    const running = approval.leaseUntil && new Date(approval.leaseUntil).getTime() > now().getTime();
    if (running) throw new DomainError("CONFLICT", "This approval is still running. Wait a moment and refresh.");
    if (method === "agentProposal.retry") {
      if (approval.runAs !== actor.id) throw new DomainError("FORBIDDEN", `${approval.claimedByName || "Another staff member"} is approving this. An admin can take over.`);
      later(() => run(row._id));
      return { id: row._id, status: "approving" };
    }
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can do this.");
    if (method === "agentProposal.takeOver") {
      await proposals.updateOne({ _id: row._id, status: "approving" }, { $set: { "approval.runAs": actor.id, "approval.runners": [...new Set([...(approval.runners || [approval.claimedBy]), actor.id])], updatedAt: now() } });
      await auditEvent(audit, actor, "agentProposal.takenOver", row._id, { from: approval.runAs });
      later(() => run(row._id));
      return { id: row._id, status: "approving" };
    }
    const projectId = approval.projectId ?? (await recovered(row._id, "project", approval.runners || [approval.claimedBy]))?.id ?? null;
    if (method === "agentProposal.finishWithout") {
      if (!projectId) throw new DomainError("CONFLICT", "No project was created yet. Release the proposal instead.");
      const done = new Set(Object.keys(approval.taskResults || {}).map(Number));
      const skipped = (approval.final?.tasks || []).map((task: FinalTask) => task.index).filter((index: number) => !done.has(index));
      await proposals.updateOne({ _id: row._id, status: "approving" }, { $set: { "approval.projectId": projectId, "approval.skippedTasks": skipped, updatedAt: now() } });
      await finish(row._id, actor);
      return { id: row._id, status: "approved", skippedTasks: skipped.length };
    }
    // agentProposal.release
    if (projectId) throw new DomainError("CONFLICT", "The project already exists. Retry, take over, or finish without the remaining tasks.");
    await proposals.updateOne({ _id: row._id, status: "approving" }, { $set: { status: "pending", updatedAt: now() }, $unset: { approval: "" } });
    await auditEvent(audit, actor, "agentProposal.released", row._id, { from: approval.claimedBy });
    await changed();
    return { id: row._id, status: "pending" };
  }

  async function executeStaff(method: string, p: Record<string, any>, actor: Principal | null) {
    if (method === "agentProposal.list") { staff(actor, "projects.read"); return list(p, actor); }
    if (method === "agentProposal.get") { staff(actor, "projects.read"); return get(p, actor); }
    if (method === "agentProposal.reject") { staff(actor, "projects.read", "projects.manage"); return reject(p, actor); }
    staff(actor, "projects.read", "projects.manage", "tasks.read", "tasks.manage");
    if (method === "agentProposal.approve") return approve(p, actor);
    if (AGENT_PROPOSAL_METHODS.has(method)) return recover(method, p, actor);
    throw new DomainError("NOT_IMPLEMENTED", "This proposal action is not available.");
  }

  /** Background upkeep: expire proposals nobody decided, and resume approvals a restart interrupted. */
  async function maintain() {
    const at = now();
    const expired = await proposals.updateMany({ status: "pending", expiresAt: { $lt: at } }, { $set: { status: "expired", updatedAt: at, purgeAt: new Date(at.getTime() + PURGE_DAYS * DAY) }, $unset: { activeRef: "" } });
    if (expired.modifiedCount) await changed();
    const stalled = await proposals.find({ status: "approving", "approval.error": { $exists: false }, $or: [{ "approval.leaseUntil": { $exists: false } }, { "approval.leaseUntil": { $lt: at } }] }, { projection: { _id: 1 } }).limit(5).toArray();
    for (const row of stalled) await run(row._id);
    return { expired: expired.modifiedCount, resumed: stalled.length };
  }

  return {
    initialize, supports: (method: string) => AGENT_PROPOSAL_METHODS.has(method), execute: executeStaff,
    submit, agentList, recentForAgent, withdraw, run, maintain,
  };
}
export type AgentProposals = ReturnType<typeof createAgentProposals>;
