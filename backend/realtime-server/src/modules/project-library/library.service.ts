import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { dataScope } from "../../shared/test-scope";
import { isAdmin, requirePermission } from "../access/policy";
import { mentorScope } from "../access/mentor-scope";
import { auditEvent } from "../audit/decision-audit";
import { roleStatus } from "../programs/programs.service";
import { civilToday } from "../programs/schedule.mjs";
import type { AgentKey, AgentScope } from "../agent-access/agent-keys";
import type { SkillCatalog } from "./skill-catalog";
import { readLibraryItem, titleKey, type LibraryInput } from "./library-input";

/** Checks projects that answer an on-demand request (project-requests/requests.service.ts). */
export type LibraryRequestGate = {
  check: (key: AgentKey, requestId: string, value: LibraryInput) => Promise<{ errors: string[]; category?: string }>;
  accepted: (key: AgentKey, requestId: string, libraryId: string) => Promise<void>;
};

/**
 * The project library (docs/agent-portal-connection.md): reusable projects that AI agents (or
 * staff) write once and staff approve once. Approved projects are later matched to interns and
 * copied per assignment, so the library never holds people or calendar dates.
 */
type Row = Document & { _id: string };
export const LIBRARY_METHODS = new Set(["library.list", "library.get", "library.approve", "library.reject", "library.save", "library.retire", "library.restore"]);
export const LIBRARY_STATUSES = ["pending", "approved", "rejected", "retired", "withdrawn", "expired"] as const;
const OPEN = ["pending"], ACTIVE = ["pending", "approved"];
const DAY = 86_400_000, PENDING_DAYS = 21, PURGE_DAYS = 180, DUPLICATE_DAYS = 180;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

export function createProjectLibrary({ collection, catalog, now = () => new Date() }: { collection: (name: string) => Collection<Row>; catalog: SkillCatalog; now?: () => Date }) {
  const library = collection("project_library"), projects = collection("projects"), programs = collection("programs"), assignments = collection("project_assignments");
  const events = collection("events"), audit = collection("staff_audit"), requestRows = collection("project_requests"), applications = collection("applications");
  let requestGate: LibraryRequestGate | null = null;

  async function initialize() {
    await Promise.all([
      library.createIndex({ activeRef: 1 }, { unique: true, partialFilterExpression: { activeRef: { $exists: true } } }),
      library.createIndex({ scope: 1, status: 1, updatedAt: -1 }),
      library.createIndex({ programIds: 1, status: 1 }),
      library.createIndex({ titleKey: 1 }),
      library.createIndex({ "source.keyId": 1, createdAt: -1 }),
      library.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
  }

  const changed = () => events.insertOne({ _id: id("EVT"), type: "projectLibrary.changed", applicationIds: [], createdAt: now() });
  function staff(actor: Principal | null, ...permissions: string[]): asserts actor is Principal {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required.");
    requirePermission(actor, ...permissions);
  }
  async function load(itemId: unknown, actor: Principal) {
    const row = await library.findOne({ _id: text(itemId) });
    if (!row || (row.scope === "test" && !isAdmin(actor))) throw new DomainError("NOT_FOUND", "This library project is no longer available. Refresh the list.");
    return row;
  }
  const limitsFor = (key?: AgentKey) => ({ maxTasks: key?.caps.maxTasksPerItem ?? 20, maxDurationDays: key?.caps.maxDurationDays ?? 120 });

  /** A same-titled pending or approved library project, or a recent real project (not this item's own copies). */
  async function duplicateOf(programIds: string[], scope: AgentScope, key: string, exceptId?: string) {
    const since = new Date(now().getTime() - DUPLICATE_DAYS * DAY);
    const twin = await library.findOne({ programIds: { $in: programIds }, scope, titleKey: key, status: { $in: ACTIVE }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }, { projection: { title: 1, status: 1 } });
    if (twin) return `title: matches the ${twin.status} library project "${twin.title}". Propose something new.`;
    const recent = await projects.find({ programId: { $in: programIds }, createdOn: { $gte: civilToday(since) }, ...(scope === "test" ? { test: true } : { test: { $ne: true } }) }, { projection: { name: 1, libraryId: 1 } }).limit(5000).toArray();
    const project = recent.find(row => titleKey(String(row.name || "")) === key && (!exceptId || row.libraryId !== exceptId));
    return project ? `title: matches the existing project "${project.name}". Propose something new.` : null;
  }

  /** Roles that exist and aren't archived, for staff-written projects. */
  async function rolesExist(programIds: string[]) {
    const rows = await programs.find({ _id: { $in: programIds } }, { projection: { status: 1 } }).toArray();
    return programIds.every(programId => rows.some(row => row._id === programId && roleStatus(row) !== "archived"));
  }

  const content = (value: LibraryInput) => ({
    programIds: value.programIds, title: value.title, titleKey: titleKey(value.title), summary: value.summary, plan: value.plan, category: value.category, links: value.links,
    skills: value.skills, level: value.level, mode: value.mode, teamSize: value.teamSize, schedules: value.schedules, hoursPerWeek: value.hoursPerWeek,
    durationDays: value.durationDays, tasks: value.tasks, maxPerBatch: value.maxPerBatch,
  });

  // ---- Agents (called only by the agent API, with a resolved key) ------------------------------

  async function submit(key: AgentKey, items: unknown) {
    if (!Array.isArray(items) || !items.length) throw new DomainError("INVALID_REQUEST", "Send library projects as a non-empty list.");
    if (items.length > key.caps.maxItemsPerCall) throw new DomainError("INVALID_REQUEST", `Send at most ${key.caps.maxItemsPerCall} library projects at a time.`);
    const at = now(), skills = (await catalog.load()).all;
    const [pending, lastDay] = await Promise.all([
      library.countDocuments({ "source.keyId": key.id, status: { $in: OPEN } }),
      library.countDocuments({ "source.keyId": key.id, createdAt: { $gte: new Date(at.getTime() - DAY) } }),
    ]);
    let room = Math.min(key.caps.maxPending - pending, key.caps.maxPerDay - lastDay);
    const results: Record<string, unknown>[] = [], accepted: string[] = [], refs = new Set<string>(), titles = new Set<string>();
    for (const [index, raw] of items.entries()) {
      const ref = text((raw as any)?.externalRef) || `#${index}`;
      const reject = (errors: string[]) => { results.push({ ref, status: "rejected", errors }); };
      const { value, errors } = readLibraryItem(raw, { skills, programIds: key.programIds, limits: limitsFor(key), requireRef: true });
      if (!value) { reject(errors); continue; }
      const activeRef = `${key.programIds.join("+")}:${key.scope}:${value.externalRef}`;
      if (refs.has(activeRef)) { reject(["externalRef: used twice in this batch."]); continue; }
      refs.add(activeRef);
      // The same project sent again (a retry, a second run) returns the one made the first time.
      const existing = await library.findOne({ activeRef }, { projection: { status: 1, revision: 1 } });
      if (existing) {
        if (value.requestId && requestGate) await requestGate.accepted(key, value.requestId, existing._id);
        results.push({ ref, status: "accepted", libraryId: existing._id, existing: true, libraryStatus: existing.status }); continue;
      }
      if (value.requestId) {
        if (!requestGate) { reject(["requestId: project requests aren't available on this portal."]); continue; }
        const checked = await requestGate.check(key, value.requestId, value);
        if (checked.errors.length) { reject(checked.errors); continue; }
        // A requested project is filed under the category staff chose for it.
        if (checked.category) value.category = checked.category.slice(0, 60);
      }
      const key2 = titleKey(value.title);
      if (titles.has(key2)) { reject(["title: two projects in this batch have the same title."]); continue; }
      const duplicate = await duplicateOf(value.programIds, key.scope, key2);
      if (duplicate) { reject([duplicate]); continue; }
      if (room <= 0) { reject([`Limit reached: at most ${key.caps.maxPending} library projects waiting and ${key.caps.maxPerDay} a day for this key. Wait for staff to review some.`]); continue; }
      const sourceRevision = 1 + await library.countDocuments({ "source.keyId": key.id, "source.externalRef": value.externalRef });
      const row: Row = {
        _id: id("LIB"), status: "pending", scope: key.scope, ...content(value), revision: 1, activeRef,
        source: { kind: "agent", keyId: key.id, keyLabel: key.label, externalRef: value.externalRef, sourceRevision, ...(value.requestId ? { requestId: value.requestId } : {}) },
        createdAt: at, updatedAt: at, expiresAt: new Date(at.getTime() + PENDING_DAYS * DAY),
      };
      try { await library.insertOne(row); }
      catch (error: any) {
        if (error?.code !== 11000) throw error;
        const raced = await library.findOne({ activeRef }, { projection: { status: 1 } });
        if (!raced) throw error;
        results.push({ ref, status: "accepted", libraryId: raced._id, existing: true, libraryStatus: raced.status }); continue;
      }
      room--; titles.add(key2); accepted.push(row._id);
      if (value.requestId && requestGate) await requestGate.accepted(key, value.requestId, row._id);
      results.push({ ref, status: "accepted", libraryId: row._id, existing: false, libraryStatus: "pending" });
    }
    await audit.insertOne({ _id: id("AUD"), action: "library.submitted", actorId: key.id, actorName: `Agent: ${key.label}`, targetId: key.id, detail: { scope: key.scope, accepted, rejected: results.filter(item => item.status === "rejected").length }, createdAt: at });
    if (accepted.length) await changed();
    return { accepted: accepted.length, results };
  }

  const forAgent = (row: Row, usage = 0) => ({
    id: row._id, externalRef: row.source?.externalRef ?? null, requestId: row.source?.requestId ?? null, sourceRevision: row.source?.sourceRevision ?? 1, programIds: row.programIds, title: row.title, status: row.status,
    skills: row.skills, mode: row.mode, durationDays: row.durationDays, timesAssigned: usage, createdAt: row.createdAt, decidedAt: row.review?.at ?? null, reason: row.review?.reason ?? null, edited: Boolean(row.review?.edited),
  });

  async function usageOf(ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await assignments.find({ libraryId: { $in: ids }, status: { $ne: "cancelled" } }, { projection: { libraryId: 1 } }).toArray();
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(String(row.libraryId), (counts.get(String(row.libraryId)) ?? 0) + 1);
    return counts;
  }

  async function agentList(key: AgentKey, query: { status?: string; refs?: string[]; cursor?: string; limit?: number }) {
    const filter: Document = { programIds: { $in: key.programIds }, scope: key.scope };
    if (query.refs?.length) filter["source.externalRef"] = { $in: query.refs.slice(0, 100) };
    if (query.status) {
      if (!(LIBRARY_STATUSES as readonly string[]).includes(query.status)) throw new DomainError("INVALID_REQUEST", `status: use one of ${LIBRARY_STATUSES.join(", ")}.`);
      filter.status = query.status;
    }
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100), offset = Math.max(Number(query.cursor) || 0, 0);
    const rows = await library.find(filter, { projection: { plan: 0 } }).sort({ updatedAt: -1 }).skip(offset).limit(limit + 1).toArray();
    const usage = await usageOf(rows.map(row => row._id));
    return { items: rows.slice(0, limit).map(row => forAgent(row, usage.get(row._id) ?? 0)), nextCursor: rows.length > limit ? String(offset + limit) : null };
  }

  async function withdraw(key: AgentKey, itemId: string) {
    const at = now();
    const done = await library.updateOne(
      { _id: itemId, programIds: { $in: key.programIds }, scope: key.scope, status: "pending" },
      { $set: { status: "withdrawn", updatedAt: at, purgeAt: new Date(at.getTime() + PURGE_DAYS * DAY) }, $unset: { activeRef: "", expiresAt: "" } },
    );
    if (!done.matchedCount) {
      const row = await library.findOne({ _id: itemId, programIds: { $in: key.programIds }, scope: key.scope }, { projection: { status: 1 } });
      if (!row) throw new DomainError("NOT_FOUND", "No such library project for this key.");
      throw new DomainError("CONFLICT", `This library project is ${row.status}; only pending ones can be withdrawn.`);
    }
    await audit.insertOne({ _id: id("AUD"), action: "library.withdrawn", actorId: key.id, actorName: `Agent: ${key.label}`, targetId: itemId, detail: {}, createdAt: at });
    await changed();
    return { id: itemId, status: "withdrawn" };
  }

  /** Library stock by status, for an agent's demand picture. */
  async function stock(programIds: string[], scope: AgentScope) {
    const rows = await library.aggregate([{ $match: { programIds: { $in: programIds }, scope } }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray();
    return Object.fromEntries(LIBRARY_STATUSES.map(status => [status, rows.find(row => row._id === status)?.count ?? 0]));
  }

  /** Approved projects for matching. */
  const approved = (scope: AgentScope, programIds?: string[]) => library.find({ status: "approved", scope, ...(programIds?.length ? { programIds: { $in: programIds } } : {}) }).toArray();

  // ---- Staff ------------------------------------------------------------------------------------

  const summary = (row: Row, usage = 0) => ({
    id: row._id, title: row.title, summary: String(row.summary || "").slice(0, 300), status: row.status, scope: row.scope, programIds: row.programIds, category: row.category || "",
    skills: row.skills, level: row.level, mode: row.mode, teamSize: row.teamSize, schedules: row.schedules, hoursPerWeek: row.hoursPerWeek ?? null, durationDays: row.durationDays,
    tasks: (row.tasks || []).length, maxPerBatch: row.maxPerBatch, revision: row.revision, timesAssigned: usage,
    source: { kind: row.source?.kind, keyLabel: row.source?.keyLabel ?? null, externalRef: row.source?.externalRef ?? null, byName: row.source?.byName ?? null, requestId: row.source?.requestId ?? null },
    reviewerName: row.review?.byName ?? null, decidedAt: row.review?.at ?? null, reason: row.review?.reason ?? null, createdAt: row.createdAt, updatedAt: row.updatedAt, expiresAt: row.expiresAt ?? null,
  });

  /** Staff-only: who a requested project was written for, and in which category. A mentor only learns this for their own interns. */
  async function requestsFor(rows: Row[], actor: Principal) {
    const ids = [...new Set(rows.map(row => row.source?.requestId).filter(Boolean))] as string[];
    if (!ids.length) return new Map<string, Record<string, unknown>>();
    const mentored = await mentorScope(actor, collection("interns"));
    const found = await requestRows.find({ _id: { $in: ids }, ...(mentored ? { applicationId: { $in: mentored } } : {}) }, { projection: { applicationId: 1, categoryLabel: 1, status: 1, lengthDays: 1 } }).toArray();
    const names = await applications.find({ _id: { $in: found.map(row => row.applicationId) } }, { projection: { name: 1 } }).toArray();
    const nameOf = new Map(names.map(row => [row._id, String(row.name || "Intern")]));
    return new Map(found.map(row => [row._id, { id: row._id, applicationId: row.applicationId, internName: nameOf.get(row.applicationId) ?? "Intern", category: row.categoryLabel ?? "Director's choice", status: row.status, lengthDays: row.lengthDays }]));
  }
  const withRequest = (shaped: ReturnType<typeof summary>, requests: Map<string, Record<string, unknown>>) =>
    shaped.source.requestId ? { ...shaped, request: requests.get(shaped.source.requestId) ?? null } : shaped;

  async function list(p: Record<string, any>, actor: Principal) {
    const scope = dataScope(p, actor);
    const base: Document = { scope };
    const programId = text(p.programId);
    if (programId && programId !== "all") base.programIds = programId;
    const filter: Document = { ...base };
    const status = text(p.status) || "approved";
    if (status !== "all") {
      if (!(LIBRARY_STATUSES as readonly string[]).includes(status)) throw new DomainError("INVALID_REQUEST", "Choose a valid status.");
      filter.status = status;
    }
    const skill = text(p.skill);
    if (skill) filter.$or = [{ "skills.required": skill }, { "skills.nice": skill }];
    if (p.mode === "solo" || p.mode === "team") filter.mode = p.mode;
    const search = text(p.search).slice(0, 80);
    if (search) filter.title = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    const pageSize = Math.min(Math.max(Number(p.pageSize) || 20, 1), 50), page = Math.max(Number(p.page) || 1, 1);
    const [rows, total, statusCounts] = await Promise.all([
      library.find(filter, { projection: { plan: 0 } }).sort({ updatedAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
      library.countDocuments(filter),
      library.aggregate([{ $match: base }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
    ]);
    const counts = Object.fromEntries(LIBRARY_STATUSES.map(name => [name, statusCounts.find(row => row._id === name)?.count ?? 0]));
    const [usage, requests] = await Promise.all([usageOf(rows.map(row => row._id)), requestsFor(rows, actor)]);
    return { items: rows.map(row => withRequest(summary(row, usage.get(row._id) ?? 0), requests)), total, page, pageSize, counts, scope };
  }

  async function get(p: Record<string, any>, actor: Principal) {
    const row = await load(p.id, actor);
    const [usage, requests] = await Promise.all([usageOf([row._id]), requestsFor([row], actor)]);
    return { ...withRequest(summary(row, usage.get(row._id) ?? 0), requests), summary: row.summary, plan: row.plan || "", links: row.links || [], tasks: row.tasks || [] };
  }

  /** Applies light edits to an item; returns the checked new content. */
  async function merged(row: Row, edits: Record<string, any>) {
    const tasksEdit: any[] = Array.isArray(edits.tasks) ? edits.tasks : [];
    const tasks = (row.tasks || []).flatMap((task: any, index: number) => {
      const change = tasksEdit.find(item => item && item.index === index) || {};
      if (change.include === false) return [];
      return [{ ...task, ...(change.title !== undefined ? { title: change.title } : {}), ...(change.dayOffset !== undefined ? { dayOffset: change.dayOffset } : {}) }];
    });
    const raw = {
      programIds: row.programIds, title: edits.title ?? row.title, summary: edits.summary ?? row.summary, plan: row.plan, category: row.category, links: row.links,
      skills: edits.skills ?? row.skills, level: edits.level ?? row.level, mode: row.mode, teamSize: row.teamSize, schedules: edits.schedules ?? row.schedules,
      hoursPerWeek: row.hoursPerWeek, durationDays: edits.durationDays ?? row.durationDays, maxPerBatch: edits.maxPerBatch ?? row.maxPerBatch, tasks,
    };
    const { value, errors } = readLibraryItem(raw, { skills: (await catalog.load()).all, programIds: row.programIds, limits: { maxTasks: 20, maxDurationDays: 120 }, requireRef: false });
    if (!value) throw new DomainError("INVALID_REQUEST", errors.join(" "));
    return value;
  }

  async function decide(method: string, p: Record<string, any>, actor: Principal) {
    const row = await load(p.id, actor);
    const at = now();
    if (method === "library.approve") {
      if (row.status !== "pending") throw new DomainError("CONFLICT", `This library project is already ${row.status}.`);
      const edits = p.edits && typeof p.edits === "object" && !Array.isArray(p.edits) ? p.edits : {};
      const value = await merged(row, edits);
      const duplicate = await duplicateOf(value.programIds, row.scope, titleKey(value.title), row._id);
      if (duplicate) throw new DomainError("CONFLICT", duplicate.replace(/^title: /, ""));
      const edited = Object.keys(edits).length > 0;
      const done = await library.updateOne({ _id: row._id, status: "pending" }, { $set: { ...content(value), status: "approved", updatedAt: at, review: { by: actor.id, byName: actor.name, at, edited } }, $unset: { expiresAt: "" } });
      if (!done.matchedCount) throw new DomainError("CONFLICT", "Someone else just decided this. Refresh to see it.");
      await auditEvent(audit, actor, "library.approved", row._id, { title: value.title, edited, source: row.source?.keyLabel ?? "staff" }, at);
      await changed();
      return { id: row._id, status: "approved" };
    }
    if (method === "library.reject") {
      if (row.status !== "pending") throw new DomainError("CONFLICT", `This library project is already ${row.status}.`);
      const reason = text(p.reason).replace(/\s+/g, " ");
      if (reason.length < 3 || reason.length > 300) throw new DomainError("INVALID_REQUEST", "Give a reason of 3 to 300 characters; the agent uses it to improve the next project.");
      const done = await library.updateOne({ _id: row._id, status: "pending" }, { $set: { status: "rejected", updatedAt: at, purgeAt: new Date(at.getTime() + PURGE_DAYS * DAY), review: { by: actor.id, byName: actor.name, at, reason } }, $unset: { activeRef: "", expiresAt: "" } });
      if (!done.matchedCount) throw new DomainError("CONFLICT", "Someone else just decided this. Refresh to see it.");
      await auditEvent(audit, actor, "library.rejected", row._id, { reason, source: row.source?.keyLabel ?? "staff" }, at);
      await changed();
      return { id: row._id, status: "rejected" };
    }
    // library.retire / library.restore
    const [from, to] = method === "library.retire" ? ["approved", "retired"] : ["retired", "approved"];
    const done = await library.updateOne({ _id: row._id, status: from }, { $set: { status: to, updatedAt: at } });
    if (!done.matchedCount) throw new DomainError("CONFLICT", `Only ${from} library projects can be ${method === "library.retire" ? "retired" : "restored"}.`);
    await auditEvent(audit, actor, method === "library.retire" ? "library.retired" : "library.restored", row._id, { title: row.title }, at);
    await changed();
    return { id: row._id, status: to };
  }

  /** Staff write a library project, or edit one; an edited approved project gets a new revision. */
  async function save(p: Record<string, any>, actor: Principal) {
    const at = now(), skills = (await catalog.load()).all;
    const input = p.item && typeof p.item === "object" ? p.item : {};
    if (p.id) {
      const row = await load(p.id, actor);
      if (!["pending", "approved", "retired"].includes(row.status)) throw new DomainError("CONFLICT", `A ${row.status} library project can't be edited.`);
      const { value, errors } = readLibraryItem({ ...input, programIds: input.programIds ?? row.programIds }, { skills, programIds: input.programIds ?? row.programIds, limits: { maxTasks: 20, maxDurationDays: 120 }, requireRef: false });
      if (!value) throw new DomainError("INVALID_REQUEST", errors.join(" "));
      if (!await rolesExist(value.programIds)) throw new DomainError("INVALID_REQUEST", "Choose internship roles that exist and aren't archived.");
      const duplicate = await duplicateOf(value.programIds, row.scope, titleKey(value.title), row._id);
      if (duplicate) throw new DomainError("CONFLICT", duplicate.replace(/^title: /, ""));
      await library.updateOne({ _id: row._id }, { $set: { ...content(value), updatedAt: at }, $inc: { revision: row.status === "pending" ? 0 : 1 } });
      await auditEvent(audit, actor, "library.edited", row._id, { title: value.title }, at);
      await changed();
      return get({ id: row._id }, actor);
    }
    const scope = dataScope(p, actor);
    const programIds = Array.isArray(input.programIds) ? input.programIds.map(String) : [];
    const { value, errors } = readLibraryItem(input, { skills, programIds, limits: { maxTasks: 20, maxDurationDays: 120 }, requireRef: false });
    if (!value) throw new DomainError("INVALID_REQUEST", errors.join(" "));
    if (!await rolesExist(value.programIds)) throw new DomainError("INVALID_REQUEST", "Choose internship roles that exist and aren't archived.");
    const duplicate = await duplicateOf(value.programIds, scope, titleKey(value.title));
    if (duplicate) throw new DomainError("CONFLICT", duplicate.replace(/^title: /, ""));
    // Staff are the reviewers, so a project they write is approved straight away.
    const row: Row = { _id: id("LIB"), status: "approved", scope, ...content(value), revision: 1, source: { kind: "staff", by: actor.id, byName: actor.name }, review: { by: actor.id, byName: actor.name, at, edited: false }, createdAt: at, updatedAt: at };
    await library.insertOne(row);
    await auditEvent(audit, actor, "library.created", row._id, { title: value.title }, at);
    await changed();
    return get({ id: row._id }, actor);
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null) {
    if (method === "library.list") { staff(actor, "projects.read"); return list(p, actor); }
    if (method === "library.get") { staff(actor, "projects.read"); return get(p, actor); }
    staff(actor, "projects.read", "projects.manage");
    if (method === "library.save") return save(p, actor);
    if (LIBRARY_METHODS.has(method)) return decide(method, p, actor);
    throw new DomainError("NOT_IMPLEMENTED", "This library action is not available.");
  }

  /** Upkeep: pending projects nobody reviewed expire. */
  async function expire() {
    const at = now();
    const expired = await library.updateMany({ status: "pending", expiresAt: { $lt: at } }, { $set: { status: "expired", updatedAt: at, purgeAt: new Date(at.getTime() + PURGE_DAYS * DAY) }, $unset: { activeRef: "" } });
    if (expired.modifiedCount) await changed();
    return expired.modifiedCount;
  }

  /** Connects the project-request module, which checks projects that answer a request. */
  const useRequestGate = (gate: LibraryRequestGate) => { requestGate = gate; };

  return { initialize, supports: (method: string) => LIBRARY_METHODS.has(method), execute, useRequestGate, submit, agentList, withdraw, stock, approved, expire, usageOf };
}
export type ProjectLibrary = ReturnType<typeof createProjectLibrary>;
