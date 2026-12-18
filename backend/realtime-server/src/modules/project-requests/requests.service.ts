import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import type { SecretBox } from "../../shared/secret-box";
import { dataScope, type DataScope } from "../../shared/test-scope";
import { isAdmin, requirePermission } from "../access/policy";
import { mentorScope, requireMentorIntern } from "../access/mentor-scope";
import { auditEvent } from "../audit/decision-audit";
import { lengthDays } from "../agent-access/agent-api";
import type { AgentKey } from "../agent-access/agent-keys";
import type { Assignments } from "../project-library/assignments.service";
import { normalizeAutomation } from "../project-library/automation.service";
import type { ProjectLibrary } from "../project-library/library.service";
import type { LibraryInput } from "../project-library/library-input";
import { civilToday } from "../programs/schedule.mjs";
import { istDate, istDayStart, normalizePolicy, workingDaysSince } from "../warnings/policy";
import { buildBrief, daysLeftFor, lengthBounds, MIN_LENGTH, type RequestBrief } from "./brief";
import { CATEGORY_SEED, slugOf } from "./categories";
import { REPLAY_REUSE_MS, TriggerError, triggerPublicId, type PaperclipTrigger } from "./paperclip-trigger";

/**
 * On-demand project requests (docs/agent-portal-connection.md, "Requesting a project for one
 * intern"). Staff pick an idle intern, a research category from that intern's role and a length;
 * the portal wakes that role's Paperclip program, whose category lead researches an idea, the
 * Program Director checks it and the Planner submits one library project tagged with the request.
 * Staff then approve it and assign it to the intern in one step. Agents only ever see an anonymised
 * brief. An optional automatic mode (off per role) raises requests for interns left without work.
 */
type Row = Document & { _id: string };
type Transact = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession | undefined) => Promise<T>) => Promise<T>;
type Notice = (payload: Record<string, string>) => Promise<unknown>;

export const REQUEST_METHODS = new Set([
  "projectRequest.options", "projectRequest.create", "projectRequest.get", "projectRequest.list", "projectRequest.cancel", "projectRequest.retry", "projectRequest.approveAndAssign",
  "requestSetup.get", "requestSetup.saveConnection", "requestSetup.saveCategory", "requestSetup.saveSettings",
  // The intern's own, through the portal assistant (docs/portal-assistant.md).
  "projectRequest.mine", "projectRequest.ask",
]);
export const REQUEST_STATUSES = ["queued", "sent", "routed", "researching", "writing", "ready", "stalled", "assigned", "rejected", "failed", "cancelled"] as const;
export type RequestStatus = typeof REQUEST_STATUSES[number];
/** Waiting on agents. */
export const WORKING: RequestStatus[] = ["queued", "sent", "routed", "researching", "writing"];
/** Still blocks a new request for the same intern. */
export const OPEN: RequestStatus[] = [...WORKING, "ready", "stalled"];
/** What an agent may report while it works. */
export const AGENT_STAGES = ["routed", "researching", "writing", "failed"] as const;
const DIRECTOR_PREFIX = "director:";
const SETTINGS_ID = "projectRequests";
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const BACKOFF = [MINUTE, 5 * MINUTE, 15 * MINUTE], MAX_ATTEMPTS = 3, SEND_LEASE = 2 * MINUTE;
const PICKUP_MS = 2 * HOUR, READY_MS = 24 * HOUR, CHECK_EVERY = MINUTE, AUTO_EVERY = 15 * MINUTE, COOLDOWN = 7 * DAY;
export const DEFAULT_MANUAL_CAP = 10;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

export type AutoSetting = { mode: "off" | "auto"; categoryId: string | null; lengthDays: number; dailyCap: number };
/** Whether interns may ask for a project themselves (through the portal assistant), and how many a day per role. */
export type InternRequests = { enabled: boolean; dailyCap: number };
export type RequestSettings = { manualDailyCap: number; roles: Record<string, AutoSetting>; internRequests: InternRequests };
export type RequestOrigin = "staff" | "automatic" | "intern";
/** An intern who asked can ask again a day after a request failed or was rejected. */
const INTERN_COOLDOWN = 24 * 60 * 60_000;
/** What an intern is told about their own request, by status. */
export const INTERN_STATUS: Record<string, string> = {
  queued: "Sent to the research team", sent: "Sent to the research team", routed: "The program director is choosing a research area",
  researching: "Researching ideas that fit your skills", writing: "Writing your project", ready: "Ready. The Olentra team is reviewing it before assigning it to you",
  stalled: "Taking longer than expected. The team has been told", assigned: "Assigned to you", rejected: "The team didn't approve the suggested project",
  failed: "Couldn't be prepared this time. The team has been told", cancelled: "Closed",
};
/** The update an intern gets when their own request reaches one of these statuses. */
const INTERN_UPDATES: Partial<Record<string, { title: string; body: string }>> = {
  ready: { title: "Your project suggestion is ready", body: "The research team wrote a project for you. The Olentra team is reviewing it and will assign it to you." },
  assigned: { title: "Your requested project is assigned", body: "Your new project is in My Projects. Open it to see the plan and your first tasks." },
  rejected: { title: "Your project suggestion wasn't approved", body: "The team didn't approve the suggested project. They'll find you another one, or you can ask again tomorrow." },
  failed: { title: "Your project suggestion couldn't be prepared", body: "The research team couldn't prepare a project this time. The Olentra team has been told." },
  stalled: { title: "Your project suggestion is taking longer", body: "It's taking longer than expected. The Olentra team has been told and will follow up." },
  cancelled: { title: "Your project request was closed", body: "Your project request was closed. If you still need a project, ask again or message the team." },
};

/** The stored request settings with defaults for anything missing (automatic requests are off). */
export function normalizeRequestSettings(row: Record<string, any> | null | undefined): RequestSettings {
  const roles: Record<string, AutoSetting> = {};
  for (const [programId, value] of Object.entries(row?.roles && typeof row.roles === "object" ? row.roles : {})) {
    const v = value as any;
    roles[programId] = {
      mode: v?.mode === "auto" ? "auto" : "off", categoryId: typeof v?.categoryId === "string" && v.categoryId ? v.categoryId : null,
      lengthDays: Number.isInteger(v?.lengthDays) && v.lengthDays >= MIN_LENGTH && v.lengthDays <= 120 ? v.lengthDays : 14,
      dailyCap: Number.isInteger(v?.dailyCap) && v.dailyCap >= 1 && v.dailyCap <= 50 ? v.dailyCap : 3,
    };
  }
  const cap = row?.manualDailyCap, internCap = row?.internRequests?.dailyCap;
  return {
    manualDailyCap: Number.isInteger(cap) && cap >= 1 && cap <= 200 ? cap : DEFAULT_MANUAL_CAP, roles,
    internRequests: { enabled: row?.internRequests?.enabled === true, dailyCap: Number.isInteger(internCap) && internCap >= 1 && internCap <= 50 ? internCap : 5 },
  };
}

export type RequestGate = {
  /** Checks a library project submitted for a request; returns errors, or the category to file it under. */
  check: (key: AgentKey, requestId: string, value: LibraryInput) => Promise<{ errors: string[]; category?: string }>;
  /** Marks the request ready once its library project exists. */
  accepted: (key: AgentKey, requestId: string, libraryId: string) => Promise<void>;
};

export function createProjectRequests({ collection, transact, assignments, library, trigger, box, account, notice, now = () => new Date(), background, logError = () => {}, internUpdate }: {
  collection: (name: string) => Collection<Row>; transact?: Transact; assignments: Assignments; library: ProjectLibrary;
  /** Null when Paperclip can't be reached from this server. */
  trigger: PaperclipTrigger | null;
  /** Seals trigger secrets at rest; null (no PROJECT_REQUEST_SECRET_KEY) turns requests off. */
  box: SecretBox | null;
  account: (userId: string) => Promise<Principal | null>;
  notice?: Notice; now?: () => Date;
  background?: (task: () => Promise<void>) => void; logError?: (error: unknown, detail: Record<string, unknown>) => void;
  /** Tells the intern's assistant chat how their own request is going (docs/portal-assistant.md). */
  internUpdate?: (applicationId: string, text: string) => Promise<void>;
}) {
  const requests = collection("project_requests"), connections = collection("project_request_connections"), categories = collection("project_request_categories");
  const idle = collection("project_request_idle"), settings = collection("settings"), programs = collection("programs"), keys = collection("agent_keys");
  const applications = collection("applications"), libraryRows = collection("project_library"), notifications = collection("notifications");
  const events = collection("events"), audit = collection("staff_audit");
  const tx: Transact = transact ?? (async (_key, _actor, _input, fn) => fn(undefined));
  const later = background ?? ((task: () => Promise<void>) => { void task().catch(error => logError(error, { where: "project request" })); });
  const today = () => civilToday(now());
  let lastCheck = 0;

  async function initialize() {
    await Promise.all([
      requests.createIndex({ applicationId: 1, scope: 1 }, { unique: true, partialFilterExpression: { open: true } }),
      requests.createIndex({ status: 1, nextAttemptAt: 1 }),
      requests.createIndex({ connectionId: 1, scope: 1, status: 1, createdAt: -1 }),
      requests.createIndex({ programId: 1, origin: 1, createdAt: -1 }),
      requests.createIndex({ applicationId: 1, createdAt: -1 }),
      categories.createIndex({ connectionId: 1, order: 1 }),
    ]);
    await seed();
  }

  /** First run only: the five Paperclip programs and their 29 categories, matched to roles by name. */
  async function seed() {
    if (await connections.countDocuments({}, { limit: 1 })) return;
    const roleRows = await programs.find({}, { projection: { name: 1 } }).limit(200).toArray();
    const at = now();
    for (const connection of CATEGORY_SEED) {
      const programIds = roleRows.filter(row => connection.roleMatch.test(String(row.name || ""))).map(row => row._id);
      await connections.updateOne({ _id: connection.id }, { $setOnInsert: {
        label: connection.label, programIds, directorName: connection.directorName, plannerName: connection.plannerName, enabled: true, createdAt: at, updatedAt: at,
      } }, { upsert: true });
      for (const [order, category] of connection.categories.entries()) {
        await categories.updateOne({ _id: `${connection.id}.${slugOf(category.label)}` }, { $setOnInsert: {
          connectionId: connection.id, label: category.label, leadName: category.leadName, description: category.description, enabled: true, order, createdAt: at, updatedAt: at,
        } }, { upsert: true });
      }
    }
  }

  const changed = (applicationIds: string[] = []) => events.insertOne({ _id: id("EVT"), type: "projectRequest.changed", applicationIds, createdAt: now() });
  function staff(actor: Principal | null, ...permissions: string[]): asserts actor is Principal {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required.");
    requirePermission(actor, ...permissions);
  }
  const readSettings = async () => normalizeRequestSettings(await settings.findOne({ _id: SETTINGS_ID }));

  async function programInfo(programId: string) {
    const [row, shared] = await Promise.all([
      programs.findOne({ _id: programId }, { projection: { name: 1, terms: 1 } }),
      settings.findOne({ _id: "program" }, { projection: { durationSpec: 1, duration: 1 } }),
    ]);
    return { name: String(row?.name || programId), internshipLengthDays: lengthDays(row?.terms?.durationSpec) ?? lengthDays(shared?.durationSpec ?? shared?.duration) };
  }

  /** Whether a connection can take requests in a scope: enabled, a trigger saved, and an active key linked for that scope. */
  async function readiness(connection: Row, scope: DataScope) {
    if (!connection.enabled) return "This Paperclip program is switched off for requests.";
    if (!box) return "Project requests aren't set up on this server (PROJECT_REQUEST_SECRET_KEY is missing).";
    if (!trigger) return "Paperclip can't be reached from this server.";
    if (!connection.trigger?.publicId || !connection.trigger?.sealed) return "Its Paperclip trigger isn't saved yet.";
    const key = await keys.findOne({ connectionId: connection._id, scope, revokedAt: { $exists: false } }, { projection: { _id: 1 } });
    return key ? null : `No active ${scope === "test" ? "test" : "real"} agent key is linked to it.`;
  }

  /** The categories staff can pick for a role, grouped by Paperclip program, with whether each can be used now. */
  async function choicesFor(programId: string, scope: DataScope) {
    const rows = await connections.find({ programIds: programId }).sort({ label: 1 }).toArray();
    const cats = rows.length ? await categories.find({ connectionId: { $in: rows.map(row => row._id) }, enabled: true }).sort({ order: 1, label: 1 }).toArray() : [];
    const groups = [];
    for (const row of rows) {
      const blocked = await readiness(row, scope);
      groups.push({
        connectionId: row._id, label: String(row.label), directorName: String(row.directorName || "Program Director"), plannerName: String(row.plannerName || "Planner"),
        connected: !blocked, why: blocked,
        categories: [
          { id: `${DIRECTOR_PREFIX}${row._id}`, label: "Let the Director choose", description: `The ${row.directorName || "Program Director"} picks the best-fitting category for this intern.`, leadName: null },
          ...cats.filter(cat => cat.connectionId === row._id).map(cat => ({ id: cat._id, label: String(cat.label), description: String(cat.description || ""), leadName: String(cat.leadName || "") })),
        ],
      });
    }
    return groups;
  }

  async function capLeft(programId: string, origin: RequestOrigin, cap: number) {
    const since = new Date(istDayStart(istDate(now())));
    const used = await requests.countDocuments({ programId, origin, createdAt: { $gte: since } });
    return Math.max(0, cap - used);
  }

  // ---- Staff ------------------------------------------------------------------------------------

  const shape = (row: Row, name?: string) => ({
    id: row._id, applicationId: row.applicationId, internName: name ?? row.internName ?? "Intern", programId: row.programId, scope: row.scope, status: row.status as RequestStatus,
    origin: row.origin, requestedBy: row.requestedBy ?? null, connectionId: row.connectionId, connectionLabel: row.connectionLabel,
    category: row.categoryId ? { id: row.categoryId, label: row.categoryLabel, leadName: row.leadName } : null, directorName: row.directorName, plannerName: row.plannerName,
    lengthDays: row.lengthDays, brief: row.brief as RequestBrief, history: (row.history || []).slice(-20), attempts: row.attempts ?? 0, lastError: row.lastError ?? null,
    libraryId: row.libraryId ?? null, assignmentId: row.assignmentId ?? null, createdAt: row.createdAt, updatedAt: row.updatedAt, sentAt: row.sentAt ?? null,
  });

  async function loadOwn(requestId: unknown, actor: Principal) {
    const row = await requests.findOne({ _id: text(requestId) });
    if (!row || (row.scope === "test" && !isAdmin(actor))) throw new DomainError("NOT_FOUND", "This project request is no longer available. Refresh.");
    return row;
  }

  async function options(p: Record<string, any>, actor: Principal) {
    const scope = dataScope(p, actor), applicationId = text(p.applicationId);
    if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
    await requireMentorIntern(actor, collection("interns"), applicationId);
    const open = await requests.findOne({ applicationId, scope, open: true });
    const candidate = await assignments.requestCandidate(scope, applicationId);
    if (!candidate) return { eligible: false, why: "Only active interns can get a requested project.", open: open ? shape(open) : null, groups: [] };
    const { person, names, fits, best } = candidate;
    const program = await programInfo(person.programId), day = today();
    const bounds = lengthBounds(daysLeftFor(person, day), program.internshipLengthDays);
    const config = await readSettings();
    const left = await capLeft(person.programId, "staff", config.manualDailyCap);
    const why = open ? "This intern already has an open request."
      : person.hasActiveProject ? "This intern is already on a project."
      : !bounds.possible ? `Fewer than ${MIN_LENGTH} days of internship are left.`
      : left <= 0 ? `The daily limit of ${config.manualDailyCap} requests for this role is used up. Try again tomorrow.` : null;
    return {
      eligible: !why, why, open: open ? shape(open) : null, scope,
      intern: { applicationId, programId: person.programId, programName: program.name, schedule: person.schedule, hasActiveProject: person.hasActiveProject },
      fits, best, length: bounds, capLeft: left,
      brief: buildBrief({ person, programName: program.name, internshipLengthDays: program.internshipLengthDays, lengthDays: bounds.default, today: day, names }),
      groups: await choicesFor(person.programId, scope),
    };
  }

  /** Creates one request (staff or automatic); the job wakes Paperclip within seconds. */
  async function open({ scope, applicationId, categoryId, length, origin, actor, key }: { scope: DataScope; applicationId: string; categoryId: string; length: number; origin: RequestOrigin; actor: Principal | null; key: string }) {
    const candidate = await assignments.requestCandidate(scope, applicationId);
    if (!candidate) throw new DomainError("CONFLICT", "Only active interns can get a requested project.");
    const { person, names } = candidate;
    if (person.hasActiveProject) throw new DomainError("CONFLICT", "This intern is already on a project.");
    const program = await programInfo(person.programId), day = today();
    const bounds = lengthBounds(daysLeftFor(person, day), program.internshipLengthDays);
    if (!Number.isInteger(length) || length < bounds.min || length > bounds.max) throw new DomainError("INVALID_REQUEST", bounds.possible ? `Choose a length of ${bounds.min} to ${bounds.max} days.` : `Fewer than ${MIN_LENGTH} days of internship are left.`);
    let connection: Row | null, category: Row | null = null;
    if (categoryId.startsWith(DIRECTOR_PREFIX)) connection = await connections.findOne({ _id: categoryId.slice(DIRECTOR_PREFIX.length) });
    else {
      category = await categories.findOne({ _id: categoryId, enabled: true });
      connection = category ? await connections.findOne({ _id: category.connectionId }) : null;
    }
    if (!connection || !(connection.programIds || []).includes(person.programId)) throw new DomainError("INVALID_REQUEST", "Choose a category for this intern's role.");
    const blocked = await readiness(connection, scope);
    if (blocked) throw new DomainError("CONFLICT", `${connection.label}: ${blocked}`);
    const config = await readSettings();
    const cap = origin === "staff" ? config.manualDailyCap : origin === "intern" ? config.internRequests.dailyCap : config.roles[person.programId]?.dailyCap ?? 3;
    if (await capLeft(person.programId, origin, cap) <= 0) throw new DomainError("CONFLICT", `The daily limit of ${cap} requests for this role is used up. Try again tomorrow.`);
    if (await requests.findOne({ applicationId, scope, open: true }, { projection: { _id: 1 } })) throw new DomainError("CONFLICT", "This intern already has an open request.");
    const brief = buildBrief({ person, programName: program.name, internshipLengthDays: program.internshipLengthDays, lengthDays: length, today: day, names });
    const at = now();
    const row: Row = {
      _id: id("PRQ"), scope, open: true, status: "queued", origin, applicationId, internName: person.name, programId: person.programId, batch: person.batch,
      connectionId: connection._id, connectionLabel: String(connection.label), directorName: String(connection.directorName || "Program Director"), plannerName: String(connection.plannerName || "Planner"),
      categoryId: category?._id ?? null, categoryLabel: category ? String(category.label) : null, leadName: category ? String(category.leadName || "") : null,
      lengthDays: length, brief, requestedBy: actor ? { id: actor.id, name: actor.name } : null,
      history: [{ status: "queued", at, by: actor?.name ?? "Automatic", note: `${category ? category.label : "Director chooses"}, ${length} days${origin === "intern" ? ", asked by the intern in the portal assistant" : ""}` }],
      attempts: 0, nextAttemptAt: at, createdAt: at, updatedAt: at,
    };
    const insert = async (session?: ClientSession) => {
      try { await requests.insertOne(row, session ? { session } : undefined); }
      catch (error: any) {
        if (error?.code === 11000) throw new DomainError("CONFLICT", "This intern already has an open request.");
        throw error;
      }
      return { id: row._id };
    };
    const made = actor && key ? await tx(key, actor, { method: "projectRequest.create", applicationId, categoryId, length, scope }, insert) : await insert();
    if (made.id === row._id) {
      await connections.updateOne({ _id: connection._id }, { $set: { lastRequestAt: at } });
      if (actor) await auditEvent(audit, actor, "projectRequest.created", row._id, { applicationId, category: row.categoryLabel ?? "Director chooses", lengthDays: length, scope });
      await changed([applicationId]);
      later(async () => { await sendDue(); });
    }
    const saved = await requests.findOne({ _id: made.id });
    return saved ? shape(saved) : { id: made.id };
  }

  async function create(p: Record<string, any>, actor: Principal, key: string) {
    const scope = dataScope(p, actor), applicationId = text(p.applicationId), categoryId = text(p.categoryId), length = Number(p.lengthDays);
    if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
    if (!categoryId) throw new DomainError("INVALID_REQUEST", "Choose a research category.");
    return open({ scope, applicationId, categoryId, length, origin: "staff", actor, key });
  }

  async function list(p: Record<string, any>, actor: Principal) {
    const scope = dataScope(p, actor), filter: Document = { scope };
    const applicationId = text(p.applicationId);
    // Mentors: one of their interns, or all of their interns' requests.
    const mentored = applicationId ? await requireMentorIntern(actor, collection("interns"), applicationId) : await mentorScope(actor, collection("interns"));
    if (applicationId) filter.applicationId = applicationId;
    else if (mentored) filter.applicationId = { $in: mentored };
    const status = text(p.status);
    if (status === "open") filter.status = { $in: OPEN };
    else if (status && status !== "all") {
      if (!(REQUEST_STATUSES as readonly string[]).includes(status)) throw new DomainError("INVALID_REQUEST", "Choose a valid status.");
      filter.status = status;
    }
    const limit = Math.min(Math.max(Number(p.pageSize) || 20, 1), 100);
    const rows = await requests.find(filter).sort({ createdAt: -1 }).limit(limit).toArray();
    const nameRows = rows.length ? await applications.find({ _id: { $in: [...new Set(rows.map(row => row.applicationId))] } }, { projection: { name: 1 } }).toArray() : [];
    const nameOf = new Map(nameRows.map(row => [row._id, String(row.name || "Intern")]));
    return { items: rows.map(row => shape(row, nameOf.get(row.applicationId))), scope };
  }

  async function get(p: Record<string, any>, actor: Principal) {
    const row = await loadOwn(p.id, actor);
    await requireMentorIntern(actor, collection("interns"), String(row.applicationId));
    const app = await applications.findOne({ _id: row.applicationId }, { projection: { name: 1 } });
    return shape(row, app ? String(app.name || "Intern") : undefined);
  }

  /** Moves a request on, recording who and why; only from the given statuses. Returns whether it moved. */
  async function move(requestId: string, from: RequestStatus[], to: RequestStatus, entry: { by: string; note?: string }, extra: Document = {}) {
    const at = now(), closing = !OPEN.includes(to);
    const done = await requests.updateOne({ _id: requestId, status: { $in: from } }, {
      $set: { status: to, updatedAt: at, ...extra }, ...(closing ? { $unset: { open: "", nextAttemptAt: "" } } : {}),
      $push: { history: { $each: [{ status: to, at, by: entry.by, ...(entry.note ? { note: entry.note.slice(0, 500) } : {}) }], $slice: -50 } } as any,
    });
    if (done.modifiedCount > 0 && INTERN_UPDATES[to]) await tellIntern(requestId, to).catch(error => logError(error, { where: "project request intern update", requestId }));
    return done.modifiedCount > 0;
  }

  /** An intern who asked for a project themselves hears how it went: a portal notification and a line in their assistant chat. */
  async function tellIntern(requestId: string, status: string) {
    const row = await requests.findOne({ _id: requestId }, { projection: { origin: 1, applicationId: 1 } });
    const update = INTERN_UPDATES[status];
    if (row?.origin !== "intern" || !update) return;
    await notifications.insertOne({ _id: id("NTF"), recipientRole: "intern", applicationId: row.applicationId, title: update.title, body: update.body, href: status === "assigned" ? "/intern/portal/projects" : "/intern/portal", createdOn: now().toISOString() });
    await internUpdate?.(row.applicationId, `${update.title}. ${update.body}`);
  }

  async function cancel(p: Record<string, any>, actor: Principal) {
    const row = await loadOwn(p.id, actor);
    if (!await move(row._id, OPEN, "cancelled", { by: actor.name, note: text(p.reason) || "Cancelled by staff" })) throw new DomainError("CONFLICT", `This request is already ${row.status}.`);
    await auditEvent(audit, actor, "projectRequest.cancelled", row._id, { applicationId: row.applicationId });
    await changed([row.applicationId]);
    return get({ id: row._id }, actor);
  }

  async function retry(p: Record<string, any>, actor: Principal) {
    const row = await loadOwn(p.id, actor);
    if (row.status === "failed") {
      // A failed request is closed; reopen it only if nothing newer is open for the intern.
      try {
        const done = await requests.updateOne({ _id: row._id, status: "failed" }, { $set: { status: "queued", open: true, attempts: 0, nextAttemptAt: now(), updatedAt: now() }, $unset: { lastError: "" }, $push: { history: { status: "queued", at: now(), by: actor.name, note: "Retried" } } as any });
        if (!done.modifiedCount) throw new DomainError("CONFLICT", "This request changed. Refresh.");
      } catch (error: any) {
        if (error?.code === 11000) throw new DomainError("CONFLICT", "This intern already has another open request.");
        throw error;
      }
    } else if (!await move(row._id, ["stalled"], "queued", { by: actor.name, note: "Retried" }, { attempts: 0, nextAttemptAt: now(), lastError: null })) {
      throw new DomainError("CONFLICT", "Only failed or stalled requests can be retried.");
    }
    await auditEvent(audit, actor, "projectRequest.retried", row._id, { applicationId: row.applicationId });
    await changed([row.applicationId]);
    later(async () => { await sendDue(); });
    return get({ id: row._id }, actor);
  }

  /** Approves the requested project (with any light edits) and assigns it to the intern it was written for. */
  async function approveAndAssign(p: Record<string, any>, actor: Principal) {
    const row = await loadOwn(p.id, actor);
    if (row.status !== "ready" || !row.libraryId) throw new DomainError("CONFLICT", `This request is ${row.status}; only a ready project can be approved and assigned.`);
    const item = await libraryRows.findOne({ _id: row.libraryId }, { projection: { status: 1 } });
    if (!item) throw new DomainError("NOT_FOUND", "The requested project is no longer in the library.");
    const params = { ...(row.scope === "test" ? { testMode: true } : {}) };
    if (item.status === "pending") await library.execute("library.approve", { ...params, id: row.libraryId, ...(p.edits && typeof p.edits === "object" ? { edits: p.edits } : {}) }, actor);
    else if (item.status !== "approved") throw new DomainError("CONFLICT", `The requested project is ${item.status}.`);
    const result: any = await assignments.execute("assignment.approve", { ...params, items: [{ libraryId: row.libraryId, applicationIds: [row.applicationId] }] }, actor);
    const first = result?.results?.[0];
    if (first?.status !== "started") {
      await changed([row.applicationId]);
      return { ...(await get({ id: row._id }, actor)), assigned: false, reason: String(first?.reason || "The project could not be assigned.") };
    }
    await move(row._id, ["ready"], "assigned", { by: actor.name, note: "Approved and assigned" }, { assignmentId: first.assignmentId });
    await auditEvent(audit, actor, "projectRequest.assigned", row._id, { applicationId: row.applicationId, libraryId: row.libraryId, assignmentId: first.assignmentId });
    await changed([row.applicationId]);
    return { ...(await get({ id: row._id }, actor)), assigned: true, assignmentId: first.assignmentId };
  }

  // ---- Admin setup ---------------------------------------------------------------------------------

  async function setupView() {
    const [rows, cats, roleRows, config, keyRows] = await Promise.all([
      connections.find({}).sort({ label: 1 }).toArray(),
      categories.find({}).sort({ connectionId: 1, order: 1 }).toArray(),
      programs.find({}, { projection: { name: 1, status: 1 } }).limit(200).toArray(),
      readSettings(),
      keys.find({ revokedAt: { $exists: false } }, { projection: { label: 1, scope: 1, connectionId: 1, programIds: 1 } }).limit(200).toArray(),
    ]);
    const out = [];
    for (const row of rows) out.push({
      id: row._id, label: row.label, programIds: row.programIds || [], directorName: row.directorName, plannerName: row.plannerName, enabled: row.enabled !== false,
      trigger: row.trigger?.publicId ? { hint: row.trigger.hint, setAt: row.trigger.setAt, setByName: row.trigger.setByName ?? null } : null,
      keys: keyRows.filter(key => key.connectionId === row._id).map(key => ({ id: key._id, label: key.label, scope: key.scope })),
      ready: { real: await readiness(row, "real"), test: await readiness(row, "test") }, lastRequestAt: row.lastRequestAt ?? null,
      categories: cats.filter(cat => cat.connectionId === row._id).map(cat => ({ id: cat._id, label: cat.label, description: cat.description, leadName: cat.leadName, enabled: cat.enabled !== false, order: cat.order ?? 0 })),
    });
    return {
      secretsAvailable: Boolean(box), paperclipReachable: Boolean(trigger), connections: out, settings: config,
      roles: roleRows.map(row => ({ id: row._id, name: String(row.name || row._id), status: String(row.status || "") })).sort((a, b) => a.name.localeCompare(b.name)),
      unlinkedKeys: keyRows.filter(key => !key.connectionId).map(key => ({ id: key._id, label: key.label, scope: key.scope })),
    };
  }

  async function saveConnection(p: Record<string, any>, actor: Principal) {
    const input = p.connection && typeof p.connection === "object" ? p.connection : {};
    const label = text(input.label).replace(/\s+/g, " ");
    if (label.length < 3 || label.length > 80) throw new DomainError("INVALID_REQUEST", "Name the Paperclip program in 3 to 80 characters.");
    const programIds = Array.isArray(input.programIds) ? [...new Set(input.programIds.map(text).filter(Boolean))] as string[] : [];
    if (!programIds.length) throw new DomainError("INVALID_REQUEST", "Choose the internship roles this program writes projects for.");
    const known = await programs.find({ _id: { $in: programIds } }, { projection: { _id: 1 } }).toArray();
    if (known.length !== programIds.length) throw new DomainError("INVALID_REQUEST", "Choose internship roles that exist.");
    const name = (value: unknown, fallback: string) => text(value).slice(0, 80) || fallback;
    const at = now(), existingId = text(input.id);
    const set: Document = { label, programIds, directorName: name(input.directorName, "Program Director"), plannerName: name(input.plannerName, "Planner"), enabled: input.enabled !== false, updatedAt: at };
    if (input.trigger === null) set.trigger = null;
    else if (input.trigger && typeof input.trigger === "object") {
      if (!box) throw new DomainError("CONFLICT", "Set PROJECT_REQUEST_SECRET_KEY on the server before saving a trigger.");
      const publicId = triggerPublicId(text(input.trigger.url));
      const secret = typeof input.trigger.secret === "string" ? input.trigger.secret.trim() : "";
      if (!publicId) throw new DomainError("INVALID_REQUEST", "Paste the trigger's webhook URL from Paperclip (…/routine-triggers/public/…/fire).");
      if (secret.length < 16 || secret.length > 512) throw new DomainError("INVALID_REQUEST", "Paste the trigger's signing secret from Paperclip.");
      set.trigger = { publicId, sealed: box.seal(secret), hint: `…${publicId.slice(-4)}`, setAt: at, setBy: actor.id, setByName: actor.name };
    }
    const connectionId = existingId || slugOf(label);
    if (!connectionId) throw new DomainError("INVALID_REQUEST", "Use letters or digits in the name.");
    if (existingId) {
      const done = await connections.updateOne({ _id: existingId }, { $set: set });
      if (!done.matchedCount) throw new DomainError("NOT_FOUND", "That Paperclip program no longer exists.");
    } else {
      if (await connections.findOne({ _id: connectionId }, { projection: { _id: 1 } })) throw new DomainError("CONFLICT", "A Paperclip program with this name already exists.");
      await connections.insertOne({ _id: connectionId, ...set, trigger: set.trigger ?? null, createdAt: at });
    }
    await auditEvent(audit, actor, "projectRequest.connectionSaved", connectionId, { label, programIds, trigger: set.trigger === undefined ? "unchanged" : set.trigger ? "saved" : "removed" });
    return setupView();
  }

  async function saveCategory(p: Record<string, any>, actor: Principal) {
    const input = p.category && typeof p.category === "object" ? p.category : {};
    const label = text(input.label).replace(/\s+/g, " "), leadName = text(input.leadName).slice(0, 80), description = text(input.description).replace(/\s+/g, " ");
    if (label.length < 3 || label.length > 60) throw new DomainError("INVALID_REQUEST", "Name the category in 3 to 60 characters.");
    if (leadName.length < 3) throw new DomainError("INVALID_REQUEST", "Give the exact name of the lead agent in Paperclip, for example \"AI Updates Lab Lead\".");
    if (description.length > 300) throw new DomainError("INVALID_REQUEST", "Keep the description to 300 characters.");
    const existingId = text(input.id), connectionId = text(input.connectionId);
    const order = Number.isInteger(input.order) && input.order >= 0 && input.order <= 100 ? input.order : 50;
    const set = { label, leadName, description, enabled: input.enabled !== false, order, updatedAt: now() };
    if (existingId) {
      const done = await categories.updateOne({ _id: existingId }, { $set: set });
      if (!done.matchedCount) throw new DomainError("NOT_FOUND", "That category no longer exists.");
    } else {
      if (!await connections.findOne({ _id: connectionId }, { projection: { _id: 1 } })) throw new DomainError("INVALID_REQUEST", "Choose the Paperclip program this category belongs to.");
      const categoryId = `${connectionId}.${slugOf(label)}`;
      if (await categories.findOne({ _id: categoryId }, { projection: { _id: 1 } })) throw new DomainError("CONFLICT", "This program already has a category with that name.");
      await categories.insertOne({ _id: categoryId, connectionId, ...set, createdAt: now() });
    }
    await auditEvent(audit, actor, "projectRequest.categorySaved", existingId || connectionId, { label, leadName, enabled: set.enabled });
    return setupView();
  }

  async function saveSettings(p: Record<string, any>, actor: Principal) {
    const input = p.settings && typeof p.settings === "object" ? p.settings : {};
    const current = await readSettings();
    const bad = (message: string): never => { throw new DomainError("INVALID_REQUEST", message); };
    const next: RequestSettings = structuredClone(current);
    if (input.manualDailyCap !== undefined) {
      if (!Number.isInteger(input.manualDailyCap) || input.manualDailyCap < 1 || input.manualDailyCap > 200) bad("manualDailyCap: use 1 to 200.");
      next.manualDailyCap = input.manualDailyCap;
    }
    if (input.roles !== undefined) {
      if (!input.roles || typeof input.roles !== "object" || Array.isArray(input.roles)) bad("roles: send an object of role settings.");
      const roleIds = (await programs.find({}, { projection: { _id: 1 } }).limit(200).toArray()).map(row => row._id);
      for (const [programId, value] of Object.entries(input.roles as Record<string, any>)) {
        if (!roleIds.includes(programId)) bad(`roles: "${programId}" isn't an internship role.`);
        if (value === null) { delete next.roles[programId]; continue; }
        if (value.mode !== "off" && value.mode !== "auto") bad(`roles.${programId}.mode: use off or auto.`);
        if (!Number.isInteger(value.lengthDays) || value.lengthDays < MIN_LENGTH || value.lengthDays > 120) bad(`roles.${programId}.lengthDays: use ${MIN_LENGTH} to 120.`);
        if (!Number.isInteger(value.dailyCap) || value.dailyCap < 1 || value.dailyCap > 50) bad(`roles.${programId}.dailyCap: use 1 to 50.`);
        const categoryId = typeof value.categoryId === "string" && value.categoryId ? value.categoryId : null;
        if (categoryId) {
          const owner = categoryId.startsWith(DIRECTOR_PREFIX) ? await connections.findOne({ _id: categoryId.slice(DIRECTOR_PREFIX.length) })
            : await categories.findOne({ _id: categoryId }).then(cat => cat ? connections.findOne({ _id: cat.connectionId }) : null);
          if (!owner || !(owner.programIds || []).includes(programId)) bad(`roles.${programId}.categoryId: choose a category for this role.`);
        }
        next.roles[programId] = { mode: value.mode, categoryId, lengthDays: value.lengthDays, dailyCap: value.dailyCap };
      }
    }
    if (input.internRequests !== undefined) {
      const value = input.internRequests;
      if (!value || typeof value !== "object" || typeof value.enabled !== "boolean") bad("internRequests.enabled: use true or false.");
      if (!Number.isInteger(value.dailyCap) || value.dailyCap < 1 || value.dailyCap > 50) bad("internRequests.dailyCap: use 1 to 50.");
      next.internRequests = { enabled: value.enabled, dailyCap: value.dailyCap };
    }
    await settings.updateOne({ _id: SETTINGS_ID }, { $set: { ...next, updatedAt: now(), updatedBy: actor.id } }, { upsert: true });
    const switchedOn = Object.entries(next.roles).filter(([programId, value]) => value.mode === "auto" && current.roles[programId]?.mode !== "auto").map(([programId]) => programId);
    await auditEvent(audit, actor, "projectRequest.settingsSaved", SETTINGS_ID, { manualDailyCap: next.manualDailyCap, internRequests: next.internRequests, automaticRoles: Object.entries(next.roles).filter(([, value]) => value.mode === "auto").map(([programId]) => programId), ...(switchedOn.length ? { switchedOn } : {}) });
    return setupView();
  }

  // ---- Interns (through the portal assistant) ----------------------------------------------------

  const internActor = (actor: Principal | null) => {
    if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in to your intern portal.");
    return actor as Principal & { applicationId: string };
  };
  const internScope = async (applicationId: string): Promise<DataScope> => (await applications.findOne({ _id: applicationId }, { projection: { test: 1 } }))?.test === true ? "test" : "real";
  /** The intern's own view of a request: no agent names, keys or brief. */
  const forIntern = (row: Row) => ({ id: row._id, status: row.status, progress: INTERN_STATUS[row.status] ?? row.status, area: row.categoryLabel ?? "Chosen by the program director", lengthDays: row.lengthDays, askedOn: row.createdAt, updatedOn: row.updatedAt, askedByMe: row.origin === "intern" });

  /** Whether the intern can ask for a project now, the research areas for their role, and their current or latest request. */
  async function mine(actor: Principal & { applicationId: string }) {
    const config = await readSettings(), scope = await internScope(actor.applicationId);
    const latest = (await requests.find({ applicationId: actor.applicationId, scope }).sort({ createdAt: -1 }).limit(1).toArray())[0] ?? null;
    const base = { enabled: config.internRequests.enabled, request: latest ? forIntern(latest) : null };
    if (!config.internRequests.enabled) return { ...base, canAsk: false, why: "Asking for a project yourself isn't switched on. Message the Olentra team instead.", areas: [], length: null };
    const candidate = await assignments.requestCandidate(scope, actor.applicationId);
    if (!candidate) return { ...base, canAsk: false, why: "You can ask for a project once your internship is active.", areas: [], length: null };
    const { person } = candidate, program = await programInfo(person.programId);
    const bounds = lengthBounds(daysLeftFor(person, today()), program.internshipLengthDays);
    const groups = (await choicesFor(person.programId, scope)).filter(group => group.connected);
    const recentNo = latest && ["failed", "rejected"].includes(latest.status) && now().getTime() - new Date(latest.updatedAt).getTime() < INTERN_COOLDOWN;
    const why = latest?.open ? "You already have a project request in progress."
      : person.hasActiveProject ? "You're already on a project. Finish it, or ask the team about another."
      : !bounds.possible ? `Fewer than ${MIN_LENGTH} days of your internship are left.`
      : !groups.length ? "The research team isn't available for your role yet."
      : recentNo ? "Your last request didn't work out. You can ask again tomorrow, or message the team." : null;
    return {
      ...base, canAsk: !why, why, length: bounds,
      // A role served by two programs (Social Media and Design & Creative) names the program, so each director can be chosen.
      areas: groups.flatMap(group => group.categories.map(cat => {
        const director = cat.id.startsWith(DIRECTOR_PREFIX);
        const label = director ? (groups.length > 1 ? `${group.label}: let the program director choose` : "Let the program director choose") : groups.length > 1 ? `${group.label}: ${cat.label}` : cat.label;
        return { id: cat.id, label, description: cat.description };
      })),
    };
  }

  /** The intern asks for a project: the same anonymised brief and Paperclip run as a staff request, reviewed by staff before it's assigned. */
  async function ask(p: Record<string, any>, actor: Principal & { applicationId: string }, key: string) {
    const view = await mine(actor);
    if (!view.canAsk) throw new DomainError("CONFLICT", view.why ?? "You can't ask for a project right now.");
    const areaId = text(p.categoryId);
    const area = areaId ? view.areas.find(row => row.id === areaId) : view.areas.find(row => row.id.startsWith(DIRECTOR_PREFIX)) ?? view.areas[0];
    if (!area) throw new DomainError("INVALID_REQUEST", "Choose one of the research areas for your role.");
    const length = p.lengthDays === undefined || p.lengthDays === null ? view.length!.default : Number(p.lengthDays);
    const made = await open({ scope: await internScope(actor.applicationId), applicationId: actor.applicationId, categoryId: area.id, length, origin: "intern", actor, key });
    const row = made && "id" in made ? await requests.findOne({ _id: made.id }) : null;
    return row ? forIntern(row) : made;
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key = "") {
    if (method === "projectRequest.mine") return mine(internActor(actor));
    if (method === "projectRequest.ask") return ask(p, internActor(actor), key);
    if (method === "projectRequest.options") { staff(actor, "projects.read", "interns.read"); return options(p, actor); }
    if (method === "projectRequest.get") { staff(actor, "projects.read", "interns.read"); return get(p, actor); }
    if (method === "projectRequest.list") { staff(actor, "projects.read", "interns.read"); return list(p, actor); }
    if (method === "projectRequest.create") { staff(actor, "projects.read", "projects.manage", "interns.read"); return create(p, actor, key); }
    if (method === "projectRequest.cancel") { staff(actor, "projects.read", "projects.manage", "interns.read"); return cancel(p, actor); }
    if (method === "projectRequest.retry") { staff(actor, "projects.read", "projects.manage", "interns.read"); return retry(p, actor); }
    if (method === "projectRequest.approveAndAssign") { staff(actor, "projects.read", "projects.manage", "tasks.read", "tasks.manage"); return approveAndAssign(p, actor); }
    // Setting up programs, categories, triggers and automatic requests is for admins only.
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can set up project requests.");
    if (method === "requestSetup.get") return setupView();
    if (method === "requestSetup.saveConnection") return saveConnection(p, actor!);
    if (method === "requestSetup.saveCategory") return saveCategory(p, actor!);
    if (method === "requestSetup.saveSettings") return saveSettings(p, actor!);
    throw new DomainError("NOT_IMPLEMENTED", "This project request action is not available.");
  }

  // ---- Agents (called only by the agent API, with a resolved key) ------------------------------------

  const forAgent = (row: Row, cats: Row[]) => ({
    id: row._id, status: row.status, origin: row.origin, createdAt: row.createdAt,
    category: row.categoryId ? { label: row.categoryLabel, leadName: row.leadName } : null,
    // With no category chosen, the Director picks one of these leads.
    availableCategories: row.categoryId ? undefined : cats.map(cat => ({ label: cat.label, leadName: cat.leadName, description: cat.description })),
    directorName: row.directorName, plannerName: row.plannerName, lengthDays: row.lengthDays, brief: row.brief,
    instructions: [
      `Write exactly one solo library project for this brief, running exactly ${row.lengthDays} days (durationDays ${row.lengthDays}), with every task's dayOffset from 1 to ${row.lengthDays}.`,
      "Use the brief's skills (from the skill list) so the project suits this intern, and size the work to the schedule.",
      `Submit it with submit_library_projects and set requestId to "${row._id}" on the project.`,
      "Report progress with update_project_request (routed, researching, writing), or failed with a reason if no good project is possible.",
    ],
  });

  async function forKey(key: AgentKey) {
    if (!key.connectionId) return { requests: [], note: "This key isn't linked to a Paperclip program, so it gets no project requests. Ask an admin to link it in Project library → Agent keys." };
    const [rows, cats] = await Promise.all([
      requests.find({ connectionId: key.connectionId, scope: key.scope, status: { $in: WORKING } }).sort({ createdAt: 1 }).limit(20).toArray(),
      categories.find({ connectionId: key.connectionId, enabled: true }).sort({ order: 1 }).toArray(),
    ]);
    return { requests: rows.map(row => forAgent(row, cats)) };
  }

  async function loadForKey(key: AgentKey, requestId: string) {
    const row = key.connectionId ? await requests.findOne({ _id: requestId, connectionId: key.connectionId, scope: key.scope }) : null;
    if (!row) throw new DomainError("NOT_FOUND", "No such project request for this key.");
    return row;
  }

  async function report(key: AgentKey, requestId: string, input: unknown) {
    const p = input && typeof input === "object" ? input as Record<string, unknown> : {};
    const status = text(p.status), note = text(p.note).replace(/\s+/g, " ").slice(0, 500);
    if (!(AGENT_STAGES as readonly string[]).includes(status)) throw new DomainError("INVALID_REQUEST", `status: use ${AGENT_STAGES.join(", ")}.`);
    if (status === "failed" && note.length < 3) throw new DomainError("INVALID_REQUEST", "note: say why no project is possible, so staff can adjust the request.");
    const row = await loadForKey(key, requestId);
    if (!WORKING.includes(row.status)) throw new DomainError("CONFLICT", `This request is ${row.status}; it takes no more updates.`);
    await move(row._id, WORKING, status as RequestStatus, { by: `Agent: ${key.label}`, note }, status === "failed" ? { lastError: note } : {});
    if (status === "failed") await tell(row, "No project could be written", `The agents couldn't write a project: ${note}`);
    await changed([row.applicationId]);
    return { id: row._id, status };
  }

  /** Checks a library project submitted for a request (see library.service submit). */
  const gate: RequestGate = {
    async check(key, requestId, value) {
      const row = key.connectionId ? await requests.findOne({ _id: requestId, connectionId: key.connectionId, scope: key.scope }) : null;
      if (!row) return { errors: ["requestId: no such project request for this key."] };
      if (!WORKING.includes(row.status)) return { errors: [`requestId: this request is ${row.status}; it takes no more projects.`] };
      const errors: string[] = [];
      if (!value.programIds.includes(row.programId)) errors.push(`programIds: include ${row.programId}, the role this request is for.`);
      if (value.mode !== "solo") errors.push("mode: a requested project is solo.");
      if (value.durationDays !== row.lengthDays) errors.push(`durationDays: this request asks for exactly ${row.lengthDays} days.`);
      return errors.length ? { errors } : { errors, category: String(row.categoryLabel || "") };
    },
    async accepted(key, requestId, libraryId) {
      const row = await requests.findOne({ _id: requestId, connectionId: key.connectionId, scope: key.scope });
      if (!row || !WORKING.includes(row.status)) return;
      if (await move(requestId, WORKING, "ready", { by: `Agent: ${key.label}`, note: "Project submitted for review" }, { libraryId })) {
        await tell(row, "A requested project is ready for review", `The ${row.plannerName} submitted a project for this intern. Open the request to review it, then approve and assign it.`, libraryId);
        await changed([row.applicationId]);
      }
    },
  };

  // ---- Upkeep (every 15 seconds) -------------------------------------------------------------------

  /** Tells staff: an in-app notification on the intern, and an email to whoever asked. */
  async function tell(row: Row, title: string, body: string, libraryId?: string) {
    const app = await applications.findOne({ _id: row.applicationId }, { projection: { name: 1 } });
    const name = String(app?.name || "an intern");
    const href = libraryId ? `/intern/dashboard/project-library?tab=review&open=${libraryId}` : `/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`;
    await notifications.insertOne({ _id: id("NTF"), recipientRole: "company", applicationId: row.applicationId, title, body: `${name}: ${body}`, href, createdOn: now().toISOString() });
    // An intern who asked through the assistant hears about it in the portal instead (move()).
    const requester = row.requestedBy?.id && row.origin !== "intern" ? await account(row.requestedBy.id).catch(() => null) : null;
    if (notice && requester?.email && row.scope === "real") {
      const first = requester.name.trim().split(/\s+/)[0] || "there";
      await notice({ to: requester.email, subject: `${title} · ${name}`, intro: `Hi ${first},\n\n${body}`, items: [`Intern: ${name}`, `Category: ${row.categoryLabel ?? "Director chooses"}`, `Length: ${row.lengthDays} days`].join("\n"), ctaLabel: libraryId ? "Review the project" : "Open the intern", ctaPath: href, quiet: "1" });
    }
  }

  /** Wakes Paperclip for queued requests, retrying with back-off and failing after three tries. */
  async function sendDue() {
    let sent = 0;
    const due = await requests.find({ status: "queued", nextAttemptAt: { $lte: now() } }).limit(10).toArray();
    for (const claimed of due) {
      const at = now();
      // Lease the row first, so two servers never fire the same request at once.
      const leased = await requests.updateOne({ _id: claimed._id, status: "queued", nextAttemptAt: { $lte: at } }, { $set: { nextAttemptAt: new Date(at.getTime() + SEND_LEASE) } });
      if (!leased.modifiedCount) continue;
      const connection = await connections.findOne({ _id: claimed.connectionId });
      const blocked = connection ? await readiness(connection, claimed.scope) : "Its Paperclip program was removed.";
      try {
        if (blocked) throw new TriggerError(blocked, 0);
        const secret = box!.open(String(connection!.trigger.sealed));
        // Sign retries with the first attempt's time while Paperclip still accepts it: if that attempt
        // reached Paperclip but its answer was lost, Paperclip treats the retry as the same delivery.
        const firstSignedAt = claimed.signedAt instanceof Date ? claimed.signedAt : null;
        const signedAt = firstSignedAt && at.getTime() - firstSignedAt.getTime() < REPLAY_REUSE_MS ? firstSignedAt : at;
        if (signedAt !== firstSignedAt) await requests.updateOne({ _id: claimed._id, status: "queued" }, { $set: { signedAt } });
        await trigger!.fire({ publicId: String(connection!.trigger.publicId), secret, requestId: claimed._id, signedAt });
        await move(claimed._id, ["queued"], "sent", { by: "Portal", note: `Sent to ${connection!.label}` }, { sentAt: now(), lastError: null });
        sent++;
      } catch (error) {
        const reason = error instanceof TriggerError ? error.message : "Paperclip couldn't be reached.";
        const attempts = (claimed.attempts ?? 0) + 1;
        if (blocked || attempts >= MAX_ATTEMPTS) {
          if (await move(claimed._id, ["queued"], "failed", { by: "Portal", note: reason }, { attempts, lastError: reason })) await tell(claimed, "A project request failed", `It couldn't be sent to the agents: ${reason}`);
        } else {
          await requests.updateOne({ _id: claimed._id, status: "queued" }, { $set: { attempts, lastError: reason, nextAttemptAt: new Date(now().getTime() + BACKOFF[attempts - 1]!), updatedAt: now() } });
        }
        if (!(error instanceof TriggerError)) logError(error, { where: "project request send", requestId: claimed._id });
      }
      await changed([claimed.applicationId]);
    }
    return sent;
  }

  /** Requests nobody picked up, or with no project after a day, wait for staff to retry or cancel. */
  async function markStalled() {
    const at = now().getTime();
    const late = await requests.find({ $or: [
      { status: "sent", sentAt: { $lt: new Date(at - PICKUP_MS) } },
      { status: { $in: ["routed", "researching", "writing"] }, createdAt: { $lt: new Date(at - READY_MS) } },
    ] }).limit(50).toArray();
    for (const row of late) {
      const note = row.status === "sent" ? "Paperclip didn't pick it up within 2 hours." : "No project after 24 hours.";
      if (await move(row._id, [row.status], "stalled", { by: "Portal", note })) { await tell(row, "A project request is stalled", `${note} Retry or cancel it.`); await changed([row.applicationId]); }
    }
    return late.length;
  }

  /** Open requests whose intern left or got a project another way, and ready ones whose project staff turned down. */
  async function reconcile() {
    const rows = await requests.find({ open: true }).limit(500).toArray();
    let closed = 0;
    for (const scope of ["real", "test"] as DataScope[]) {
      for (const row of rows.filter(item => item.scope === scope)) {
        if (row.status === "ready" && row.libraryId) {
          const item = await libraryRows.findOne({ _id: row.libraryId }, { projection: { status: 1, review: 1 } });
          if (!item || ["rejected", "expired", "withdrawn", "retired"].includes(item.status)) {
            const note = item?.status === "rejected" ? `Staff rejected the project${item.review?.reason ? `: ${item.review.reason}` : "."}` : `The project is ${item?.status ?? "gone"}.`;
            if (await move(row._id, ["ready"], "rejected", { by: "Portal", note })) { closed++; await changed([row.applicationId]); }
            continue;
          }
        }
        const candidate = await assignments.requestCandidate(scope, row.applicationId);
        const why = !candidate ? "No longer an active intern." : candidate.person.hasActiveProject ? "The intern got a project another way." : null;
        if (why && await move(row._id, OPEN, "cancelled", { by: "Portal", note: why })) { closed++; await changed([row.applicationId]); }
      }
    }
    return closed;
  }

  /**
   * Automatic requests (off unless an admin switches a role to "auto"): for real interns who need
   * work, have no approved library match at the automation threshold, and have had no work for the
   * Warnings "days without work" setting. One open request per intern, a cool-down after a failed or
   * rejected one, and a daily cap per role.
   */
  async function automatic() {
    const config = await readSettings();
    const roles = Object.entries(config.roles).filter(([, value]) => value.mode === "auto");
    if (!roles.length) { await idle.deleteMany({}); return 0; }
    const [automationRow, warningsRow] = await Promise.all([settings.findOne({ _id: "projectLibrary" }), settings.findOne({ _id: "warnings" })]);
    const automation = normalizeAutomation(automationRow), policy = normalizePolicy(warningsRow);
    const thresholdFor = (programId: string) => (automation.roles[programId] ?? automation.defaults).threshold;
    // Interns who need work in roles switched on, and whose best library match is below that role's threshold.
    const people = (await assignments.needingWork())
      .filter(entry => config.roles[entry.person.programId]?.mode === "auto" && (entry.best === null || entry.best < thresholdFor(entry.person.programId)))
      .map(entry => entry.person);
    const at = now();
    // When each intern was first seen without work, so "idle for N working days" can be measured.
    const ids = people.map(person => person.applicationId);
    await idle.deleteMany({ _id: { $nin: ids } });
    for (const applicationId of ids) await idle.updateOne({ _id: applicationId }, { $setOnInsert: { since: at } }, { upsert: true });
    const since = new Map((ids.length ? await idle.find({ _id: { $in: ids } }).toArray() : []).map(row => [row._id, row.since as Date]));
    let made = 0;
    for (const person of people) {
      const setting = config.roles[person.programId]!;
      if (workingDaysSince(since.get(person.applicationId) ?? at, at, policy.weekends) < policy.inactiveDays) continue;
      const recent = await requests.findOne({ applicationId: person.applicationId, scope: "real", $or: [{ open: true }, { status: { $in: ["failed", "rejected", "cancelled"] }, updatedAt: { $gte: new Date(at.getTime() - COOLDOWN) } }] }, { projection: { _id: 1 } });
      if (recent) continue;
      const bounds = lengthBounds(daysLeftFor(person, today()), (await programInfo(person.programId)).internshipLengthDays);
      if (!bounds.possible) continue;
      const categoryId = setting.categoryId ?? (await connections.findOne({ programIds: person.programId, enabled: true }, { sort: { label: 1 } }).then(row => row ? `${DIRECTOR_PREFIX}${row._id}` : null));
      if (!categoryId) continue;
      try {
        await open({ scope: "real", applicationId: person.applicationId, categoryId, length: Math.min(setting.lengthDays, bounds.max), origin: "automatic", actor: null, key: "" });
        made++;
      } catch (error) {
        // A full daily cap, a disconnected program or a race: try again at the next sweep.
        if (!(error instanceof DomainError)) logError(error, { where: "automatic project request", applicationId: person.applicationId });
      }
    }
    return made;
  }

  async function maintain() {
    const at = now().getTime();
    const sent = await sendDue();
    const stalled = await markStalled();
    let closed = 0, automaticMade = 0;
    if (at - lastCheck >= CHECK_EVERY) {
      lastCheck = at;
      closed = await reconcile();
      const row = await settings.findOne({ _id: SETTINGS_ID }, { projection: { lastAutoAt: 1 } });
      if (!row?.lastAutoAt || at - new Date(row.lastAutoAt).getTime() >= AUTO_EVERY) {
        await settings.updateOne({ _id: SETTINGS_ID }, { $set: { lastAutoAt: new Date(at) } }, { upsert: true });
        automaticMade = await automatic();
      }
    }
    return { sent, stalled, closed, automatic: automaticMade };
  }

  return { initialize, supports: (method: string) => REQUEST_METHODS.has(method), execute, maintain, sendDue, automatic, forKey, report, gate };
}
export type ProjectRequests = ReturnType<typeof createProjectRequests>;
