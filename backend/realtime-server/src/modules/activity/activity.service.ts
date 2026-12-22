import type { Collection, Document } from "mongodb";
import { logger } from "../../infrastructure/observability/logger";
import { DomainError } from "../../shared/errors";
import { id as newId, stringValue as str } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { dataScope, type TestDirectory } from "../../shared/test-scope";
import { mentorScope } from "../access/mentor-scope";
import { authorizeStaff, can, isAdmin } from "../access/policy";
import { batchOf, batchParam, inBatch } from "../programs/batches";
import { auditEvent } from "../audit/decision-audit";
import { ACTION_LABELS, DEFAULT_KIND_GROUPS, KIND_GROUPS, isLoggedAction, type KindGroup } from "./activity-labels";
import { DAY_MS, addDays, dayRange, daysBetween, istDay, istDayStart, isDayKey } from "./activity-time";
import { createPresenceRegistry, type PresenceAccount, type PresenceEvent, type PresenceFlush, type PresenceIdentity, type PresenceResume, type PresenceRow } from "./presence-registry";

/**
 * Intern portal activity: who is in the portal now (held in memory by the presence registry), and
 * the record staff audit later: sign-ins, sessions, pages and portal actions, saved in
 *   activity_events   one row per thing that happened (the activity log and timelines)
 *   activity_sessions one row per continuous stay in the portal
 *   activity_days     time in the portal per intern per IST day (history and charts)
 *   activity_notices  when each intern acknowledged the activity notice
 * Nothing about an intern is saved before they acknowledge the notice. Rows older than the
 * retention period (Settings, 90 days by default) are deleted by `runRetention`.
 */
type Row = Document & { _id: string };
type Who = Pick<PresenceIdentity, "accountId" | "applicationId" | "name" | "programId" | "test">;
/** `ids`: the interns a view covers (null: all). `mentorIds`: who a mentor may open by id (null: anyone). */
type Scope = { test: boolean; ids: string[] | null; mentorIds?: string[] | null };
type Watcher = { actor: Principal; scope: Set<string> | null; test: boolean; send: (frame: string) => void };

export const NOTICE_VERSION = 1;
export const DEFAULT_RETENTION_DAYS = 90;
export const MIN_RETENTION_DAYS = 7;
export const MAX_RETENTION_DAYS = 365;
/** A session still open in the database continues if it was seen this recently (a server restart). */
const RESUME_MS = 2 * 60_000;
/** Open sessions not seen for this long were cut off (e.g. the server stopped) and are closed. */
const STALE_MS = 3 * 60_000;
/** Opening the same view again within this window adds no new audit row (reconnects, reloads). */
const VIEW_AUDIT_MS = 10 * 60_000;
const EXPORT_LIMIT = 10_000;
const MAX_RANGE_DAYS = 366;
const NOT_SEEN_DAYS = 3;
const SAVE_TIMEOUT_MS = 20_000;

/** Rejects if `promise` hasn't settled within `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms`)), ms); (timer as { unref?: () => void }).unref?.(); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
const TIMELINE_DAYS = 14;

const STAFF_METHODS = new Set(["activity.live", "activity.feed", "activity.history", "activity.timeline", "activity.export", "activity.settings.get", "activity.settings.save"]);
const INTERN_METHODS = new Set(["activity.notice.get", "activity.notice.acknowledge", "activity.mine"]);
export const ACTIVITY_METHODS = new Set([...STAFF_METHODS, ...INTERN_METHODS]);

const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "number" ? new Date(value).toISOString() : typeof value === "string" ? value : null;
const ms = (value: unknown) => value instanceof Date ? value.getTime() : typeof value === "string" || typeof value === "number" ? new Date(value).getTime() : NaN;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clampInt = (value: unknown, min: number, max: number, fallback: number) => {
  const number = Number(value);
  return Number.isInteger(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

/** Event kinds for the chosen filter groups (all but idle changes by default). */
function kindsFor(groups: unknown): string[] {
  const list = Array.isArray(groups) ? groups.filter((group): group is KindGroup => typeof group === "string" && Object.hasOwn(KIND_GROUPS, group)) : DEFAULT_KIND_GROUPS;
  return [...new Set((list.length ? list : DEFAULT_KIND_GROUPS).flatMap(group => [...KIND_GROUPS[group]]))];
}

/** Activity log rows as staff and interns see them. */
function eventItem(row: Row) {
  return {
    id: row._id, kind: String(row.kind), label: String(row.label || ""), at: iso(row.occurredAt),
    applicationId: String(row.applicationId || ""), accountId: String(row.accountId || ""), name: String(row.name || ""), programId: String(row.programId || ""),
    ...(row.page ? { page: { path: String(row.page.path || ""), label: String(row.page.label || "") } } : {}),
    ...(row.method ? { method: String(row.method) } : {}),
    ...(row.reason ? { reason: String(row.reason) } : {}),
    ...(typeof row.durationMs === "number" ? { durationMs: row.durationMs } : {}),
  };
}
function sessionItem(row: Row) {
  return {
    id: row._id, applicationId: String(row.applicationId || ""), startedAt: iso(row.startedAt), endedAt: row.endedAt ? iso(row.endedAt) : null, lastSeenAt: iso(row.lastSeenAt),
    activeMs: Number(row.activeMs) || 0, idleMs: Number(row.idleMs) || 0, pageViews: Number(row.pageViews) || 0, actions: Number(row.actions) || 0, endReason: row.endReason ? String(row.endReason) : null,
  };
}
type DayTotals = { day: string; onlineMs: number; activeMs: number; idleMs: number; sessions: number; pageViews: number; actions: number };
const emptyDay = (day: string): DayTotals => ({ day, onlineMs: 0, activeMs: 0, idleMs: 0, sessions: 0, pageViews: 0, actions: 0 });
function addTotals(target: Omit<DayTotals, "day">, row: Document) {
  target.activeMs += Number(row.activeMs) || 0;
  target.idleMs += Number(row.idleMs) || 0;
  target.onlineMs += Number(row.onlineMs) || 0;
  target.sessions += Number(row.sessions) || 0;
  target.pageViews += Number(row.pageViews) || 0;
  target.actions += Number(row.actions) || 0;
}
/** One entry per day from `from` to `to`, zero where nothing happened. */
function fillDays(rows: Row[], from: string, to: string): DayTotals[] {
  const days = new Map(dayRange(from, to).map(day => [day, emptyDay(day)]));
  for (const row of rows) { const slot = days.get(String(row.day)); if (slot) addTotals(slot, row); }
  return [...days.values()];
}
function liveCounts(rows: PresenceRow[], activeInterns: number) {
  const online = rows.filter(row => row.status === "online").length;
  const presentActive = rows.filter(row => row.internStatus === "Active").length;
  return { present: rows.length, online, idle: rows.length - online, activeInterns, offline: Math.max(0, activeInterns - presentActive) };
}
function parseCursor(value: unknown): { at: Date; id: string } | null {
  if (typeof value !== "string" || !value) return null;
  const [at, id] = value.split("|");
  const date = new Date(String(at));
  if (Number.isNaN(date.getTime()) || !id || !/^AEV-[0-9a-f-]{36}$/.test(id)) throw new DomainError("INVALID_REQUEST", "This page of the activity log is no longer available. Reload the log.");
  return { at: date, id };
}
const cursorOf = (row: Row | undefined) => row ? `${iso(row.occurredAt)}|${row._id}` : null;

export function createInternActivity({ collection, tests, now = Date.now, graceMs, silentMs }: {
  collection: (name: string) => Collection<Row>;
  tests: TestDirectory;
  now?: () => number;
  graceMs?: number;
  silentMs?: number;
}) {
  const events = collection("activity_events"), sessions = collection("activity_sessions"), days = collection("activity_days"), notices = collection("activity_notices");
  const settings = collection("settings"), applications = collection("applications"), interns = collection("interns"), projects = collection("projects"), tasks = collection("tasks"), audit = collection("staff_audit");
  const registry = createPresenceRegistry({ graceMs, silentMs });
  const watchers = new Map<string, Watcher>();
  const connecting = new Map<string, symbol>();
  const pendingFrames = new Map<string, Record<string, unknown>>();
  /** Sockets whose intern couldn't be read (no application): their frames are ignored for a minute. */
  const unreadable = new Map<string, number>();
  const viewAudits = new Map<string, number>();
  const activeCounts = new Map<string, { at: number; count: number }>();
  /** Sessions from before this moment may belong to the server this one replaced, and are continued. */
  const bootedAt = now();
  /** Of those, the ones that have ended here since: coming back after that is a new session. */
  const endedSessions = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();
  let running = false, pushTimer: ReturnType<typeof setTimeout> | null = null, tickTimer: ReturnType<typeof setInterval> | null = null, flushTimer: ReturnType<typeof setInterval> | null = null;

  async function initialize() {
    await Promise.all([
      events.createIndex({ occurredAt: -1, _id: -1 }),
      events.createIndex({ applicationId: 1, occurredAt: -1, _id: -1 }),
      events.createIndex({ accountId: 1, occurredAt: -1 }),
      // A backstop: rows never outlive the longest allowed retention, even if the retention job stops.
      events.createIndex({ occurredAt: 1 }, { expireAfterSeconds: (MAX_RETENTION_DAYS + 35) * 86_400 }),
      sessions.createIndex({ accountId: 1, startedAt: -1 }),
      sessions.createIndex({ applicationId: 1, startedAt: -1 }),
      sessions.createIndex({ endedAt: 1, lastSeenAt: 1 }),
      days.createIndex({ day: 1 }),
      days.createIndex({ applicationId: 1, day: -1 }),
      days.createIndex({ accountId: 1, day: -1 }),
    ]);
  }

  /**
   * Saves run one after another, so a session exists before the pages and time that belong to it.
   * A save that hangs (e.g. the database stopped answering) is given up on after 20 seconds, so it
   * can't hold up everything after it.
   */
  function enqueue<T>(task: () => Promise<T>): Promise<T | undefined> {
    const next = queue.then(() => withTimeout(task(), SAVE_TIMEOUT_MS)).catch(error => { logger.warn("Intern activity could not be saved", { error }); return undefined; });
    queue = next;
    return next;
  }

  async function retentionDays() {
    const row = await settings.findOne({ _id: "activity" }, { projection: { retentionDays: 1 } });
    const value = Number(row?.retentionDays);
    return Number.isInteger(value) && value >= MIN_RETENTION_DAYS && value <= MAX_RETENTION_DAYS ? value : DEFAULT_RETENTION_DAYS;
  }

  async function loadIdentity(principal: Principal): Promise<PresenceIdentity | null> {
    const applicationId = principal.applicationId;
    if (principal.role !== "intern" || !applicationId) return null;
    const [application, intern, notice, projectRows] = await Promise.all([
      applications.findOne({ _id: applicationId }, { projection: { name: 1, program: 1, programId: 1, status: 1, batch: 1, schedule: 1, test: 1 } }),
      interns.findOne({ applicationId }, { projection: { status: 1, mentorId: 1, batch: 1 } }),
      notices.findOne({ _id: principal.id }),
      projects.find({ team: applicationId }, { projection: { name: 1 } }).limit(50).toArray(),
    ]);
    if (!application) return null;
    return {
      accountId: principal.id, applicationId, name: str(application.name) || principal.name, programId: str(application.programId), program: str(application.program),
      stage: str(application.status), internStatus: intern ? str(intern.status) || null : null, mentorId: intern?.mentorId ? String(intern.mentorId) : null,
      batch: batchOf(application, intern), schedule: str(application.schedule), test: application.test === true, acknowledged: Number(notice?.version) >= NOTICE_VERSION,
      projects: Object.fromEntries(projectRows.map(row => [String(row._id), str(row.name)])),
    };
  }

  function eventRow(kind: string, who: Who, at: number, label: string, extra: Document = {}): Row {
    // Time-ordered IDs keep things that happened in the same millisecond in the order they happened.
    return { _id: `AEV-${Bun.randomUUIDv7()}`, kind, label, accountId: who.accountId, applicationId: who.applicationId, name: who.name, programId: who.programId, test: who.test === true, occurredAt: new Date(at), ...extra };
  }

  async function bumpDay(who: Who, day: string, inc: Record<string, number>, at: number) {
    await days.updateOne({ _id: `${who.applicationId}:${day}` }, {
      $inc: inc,
      $set: { name: who.name, programId: who.programId },
      $max: { lastSeenAt: new Date(at) },
      $min: { firstSeenAt: new Date(at) },
      $setOnInsert: { day, applicationId: who.applicationId, accountId: who.accountId, test: who.test === true },
    }, { upsert: true });
  }

  async function bump(account: PresenceAccount, at: number, inc: Record<string, number>) {
    await bumpDay(account.identity, istDay(at), inc, at);
    if (account.sessionId) await sessions.updateOne({ _id: account.sessionId }, { $inc: inc });
  }

  async function openSession(identity: PresenceIdentity, at: number): Promise<{ id: string; resumed: boolean }> {
    const latest = await sessions.findOne({ accountId: identity.accountId }, { sort: { startedAt: -1 } });
    if (latest && latest.endedAt == null && latest.applicationId === identity.applicationId && ms(latest.lastSeenAt) >= at - RESUME_MS) {
      await sessions.updateOne({ _id: latest._id }, { $max: { lastSeenAt: new Date(at) } });
      return { id: latest._id, resumed: true };
    }
    const session: Row = {
      _id: newId("ASN"), accountId: identity.accountId, applicationId: identity.applicationId, name: identity.name, programId: identity.programId, test: identity.test,
      startedAt: new Date(at), lastSeenAt: new Date(at), endedAt: null, endReason: null, activeMs: 0, idleMs: 0, pageViews: 0, actions: 0,
    };
    await sessions.insertOne(session);
    await bumpDay(identity, istDay(at), { sessions: 1 }, at);
    return { id: session._id, resumed: false };
  }

  /**
   * The session an intern had open when the server restarted, with where they were and since when, so
   * their visit carries on instead of starting again (and logging pages they had already opened).
   */
  async function interruptedSession(identity: PresenceIdentity): Promise<PresenceResume | null> {
    const { accountId } = identity;
    if (!identity.acknowledged || registry.account(accountId)) return null;
    const session = await sessions.findOne({ accountId }, { sort: { startedAt: -1 } });
    if (!session || session.endedAt != null || session.applicationId !== identity.applicationId) return null;
    if (ms(session.startedAt) >= bootedAt || ms(session.lastSeenAt) < now() - RESUME_MS) return null;
    const last = (kinds: string[]) => events.findOne({ accountId, sessionId: session._id, kind: { $in: kinds } }, { sort: { occurredAt: -1, _id: -1 } });
    const [state, page] = await Promise.all([last(["online", "active", "idle"]), last(["page"])]);
    if (endedSessions.has(session._id)) return null;
    const onlineSince = ms(session.startedAt);
    return {
      sessionId: session._id, onlineSince, status: state?.kind === "idle" ? "idle" : "active", statusSince: state ? ms(state.occurredAt) : onlineSince,
      path: page?.page?.path ? String(page.page.path) : null, pageSince: page ? ms(page.occurredAt) : onlineSince,
    };
  }

  async function persist(list: PresenceEvent[]) {
    const rows: Row[] = [];
    for (const event of list) {
      if (!event.acknowledged) continue;
      const { account } = event, identity = account.identity;
      if (event.kind === "online") {
        const session = await openSession(identity, event.at);
        account.sessionId = session.id;
        if (!session.resumed) rows.push(eventRow("online", identity, event.at, "Came online", { sessionId: session.id }));
      } else if (event.kind === "offline") {
        if (account.sessionId) await sessions.updateOne({ _id: account.sessionId }, { $set: { endedAt: new Date(event.at), endReason: event.reason }, $max: { lastSeenAt: new Date(event.at) } });
        rows.push(eventRow("offline", identity, event.at, event.reason === "signed-out" ? "Signed out" : "Went offline", { sessionId: account.sessionId, reason: event.reason, durationMs: Math.max(0, event.at - event.since) }));
      } else if (event.kind === "page") {
        rows.push(eventRow("page", identity, event.at, `Opened ${event.page.label}`, { sessionId: account.sessionId, page: { path: event.page.path, label: event.page.label } }));
        await bump(account, event.at, { pageViews: 1 });
      } else {
        rows.push(eventRow(event.kind, identity, event.at, event.kind === "idle" ? "Went idle" : "Became active again", { sessionId: account.sessionId }));
      }
    }
    if (rows.length) {
      await events.insertMany(rows);
      await pushEvents(rows);
    }
  }

  async function applyFlush(flushes: PresenceFlush[]) {
    for (const { account, lastSeenAt, days: totals } of flushes) {
      let activeMs = 0, idleMs = 0;
      for (const day of totals) {
        activeMs += day.activeMs; idleMs += day.idleMs;
        // Yesterday's share of a session that crossed midnight was last seen at yesterday's end.
        const seen = Math.min(lastSeenAt, istDayStart(addDays(day.day, 1)) - 1);
        await bumpDay(account.identity, day.day, { activeMs: day.activeMs, idleMs: day.idleMs, onlineMs: day.activeMs + day.idleMs }, seen);
      }
      if (account.sessionId) await sessions.updateOne({ _id: account.sessionId }, { $inc: { activeMs, idleMs }, $max: { lastSeenAt: new Date(lastSeenAt) } });
    }
  }

  // ── Live pushes to staff dashboards ────────────────────────────────────────────────────────
  const inScope = (scope: Scope, row: { applicationId: string; test?: boolean }) =>
    (row.test === true) === scope.test && (!scope.ids || scope.ids.includes(row.applicationId));
  const watcherSees = (watcher: Watcher, row: { applicationId: string; test?: boolean }) =>
    (row.test === true) === watcher.test && (!watcher.scope || watcher.scope.has(row.applicationId));

  async function countActive(scope: Scope) {
    const key = `${scope.test}:${scope.ids ? [...scope.ids].sort().join(",") : "*"}`;
    const cached = activeCounts.get(key);
    if (cached && now() - cached.at < 60_000) return cached.count;
    const [rows, testIds] = await Promise.all([
      interns.find({ status: "Active", ...(scope.ids ? { applicationId: { $in: scope.ids } } : {}) }, { projection: { applicationId: 1 } }).limit(5000).toArray(),
      tests.ids(),
    ]);
    const count = rows.filter(row => testIds.has(String(row.applicationId)) === scope.test).length;
    if (activeCounts.size > 200) activeCounts.clear();
    activeCounts.set(key, { at: now(), count });
    return count;
  }

  function send(key: string, watcher: Watcher, payload: unknown) {
    try { watcher.send(JSON.stringify(payload)); } catch { watchers.delete(key); }
  }

  /** Today's totals (IST) for a scope: interns seen in the portal, time, sessions, pages and actions. */
  async function todayTotals(scope: Scope) {
    const today = istDay(now());
    const rows = await days.find({ ...scopeFilter(scope), day: today }).toArray();
    const totals = { ...emptyDay(today), interns: rows.length };
    for (const row of rows) addTotals(totals, row);
    return totals;
  }

  /** Sends each staff dashboard who is present (and, once a minute, today's totals). */
  async function pushPresence(withToday = false) {
    if (!watchers.size) return;
    const at = now(), rows = registry.rows(at);
    for (const [key, watcher] of [...watchers]) {
      const scope: Scope = { test: watcher.test, ids: watcher.scope ? [...watcher.scope] : null };
      const mine = rows.filter(row => watcherSees(watcher, row));
      const [activeInterns, today] = await Promise.all([countActive(scope).catch(() => 0), withToday ? todayTotals(scope).catch(() => null) : null]);
      if (watchers.get(key) === watcher) send(key, watcher, { type: "event", event: "intern.presence", data: { online: mine, counts: liveCounts(mine, activeInterns), at: iso(at), ...(today ? { today } : {}) } });
    }
  }

  function markDirty() {
    if (!running || !watchers.size || pushTimer) return;
    pushTimer = setTimeout(() => { pushTimer = null; void pushPresence().catch(error => logger.warn("Live intern presence could not be sent", { error })); }, 1000);
    pushTimer.unref?.();
  }

  /** Live feed entries with each person's batch and schedule, which the staff page filters by. */
  async function feedItems(rows: Row[]) {
    const ids = [...new Set(rows.map(row => String(row.applicationId)))];
    if (!ids.length) return [];
    const [apps, internRows] = await Promise.all([
      applications.find({ _id: { $in: ids } }, { projection: { batch: 1, schedule: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, batch: 1 } }).toArray(),
    ]);
    const internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
    const audience = new Map(apps.map(app => [String(app._id), { batch: batchOf(app, internBy.get(String(app._id))), schedule: str(app.schedule) }]));
    return rows.map(row => ({ ...eventItem(row), ...audience.get(String(row.applicationId)) }));
  }

  async function pushEvents(rows: Row[]) {
    if (!watchers.size || !rows.length) return;
    // Already saved, so an entry is still shown if its batch can't be read.
    const all = await feedItems(rows).catch(() => rows.map(eventItem));
    for (const [key, watcher] of [...watchers]) {
      const items = all.filter((_, index) => watcherSees(watcher, { applicationId: String(rows[index]!.applicationId), test: rows[index]!.test === true }));
      if (items.length) send(key, watcher, { type: "event", event: "intern.activity", data: { items } });
    }
  }

  function handle(list: PresenceEvent[]) {
    if (!list.length) return;
    markDirty();
    for (const event of list) if (event.kind === "offline" && event.account.sessionId && event.since < bootedAt) endedSessions.add(event.account.sessionId);
    void enqueue(() => persist(list));
  }

  // ── Transport: sockets report here ─────────────────────────────────────────────────────────
  /** A socket authenticated. Interns join the presence registry; anyone else leaves it (a sign-out). */
  function connect(key: string, principal: Principal | null): Promise<void> {
    if (principal?.role !== "intern" || !principal.applicationId) {
      disconnect(key, "signed-out");
      return Promise.resolve();
    }
    const ticket = Symbol(key);
    connecting.set(key, ticket);
    return loadIdentity(principal).then(async identity => {
      const resume = identity && await interruptedSession(identity).catch(error => { logger.warn("Could not read an intern's open session", { error }); return null; });
      if (connecting.get(key) !== ticket) return;
      connecting.delete(key);
      if (!identity) { pendingFrames.delete(key); unreadable.set(key, now()); return; }
      unreadable.delete(key);
      handle(registry.connect(key, identity, now(), resume));
      markDirty();
      const frame = pendingFrames.get(key);
      pendingFrames.delete(key);
      if (frame) handle(registry.report(key, frame, now()));
    }, error => {
      if (connecting.get(key) === ticket) { connecting.delete(key); pendingFrames.delete(key); unreadable.set(key, now()); }
      logger.warn("Could not read an intern's presence details", { error });
    });
  }

  /** A presence frame from an intern's portal tab: `{ state: "active" | "idle", path }`. */
  function report(key: string, principal: Principal | null, frame: Record<string, unknown>) {
    if (principal?.role !== "intern" || !frame || typeof frame !== "object") return;
    const latest = { state: frame.state, path: frame.path };
    if (connecting.has(key)) { pendingFrames.set(key, latest); return; }
    const refusedAt = unreadable.get(key);
    if (refusedAt !== undefined && now() - refusedAt < 60_000) return;
    if (!registry.has(key)) {
      // A tab that was connected before this process attached (or restarted) is picked up here.
      pendingFrames.set(key, latest);
      void connect(key, principal);
      return;
    }
    const page = registry.pageOf(principal.id);
    handle(registry.report(key, latest, now()));
    // Where they are can change without anything to log (their active tab went to the background).
    if (registry.pageOf(principal.id) !== page) markDirty();
  }

  function disconnect(key: string, reason = "closed") {
    connecting.delete(key);
    pendingFrames.delete(key);
    unreadable.delete(key);
    if (!registry.has(key)) return;
    handle(registry.disconnect(key, now(), reason));
    markDirty();
  }

  /** An intern did something in the portal (only allow-listed actions are logged, never their content). */
  async function recordAction(actor: Principal | null, method: string, params: Record<string, any> = {}) {
    if (actor?.role !== "intern" || !actor.applicationId || !isLoggedAction(method)) return;
    const at = now();
    const present = registry.account(actor.id);
    const live = present && present.identity.applicationId === actor.applicationId ? present : null;
    const identity = live ? live.identity : await loadIdentity(actor);
    if (!identity?.acknowledged) return;
    let title = "";
    const refs: Record<string, string> = {};
    if (method === "task.start" || method === "submission.create") {
      const taskId = str(params.taskId);
      const task = taskId ? await tasks.findOne({ _id: taskId, applicationId: actor.applicationId }, { projection: { title: 1, projectId: 1 } }) : null;
      if (taskId) refs.taskId = taskId;
      if (task?.projectId) refs.projectId = String(task.projectId);
      title = task ? str(task.title).slice(0, 140) : "";
    }
    const label = ACTION_LABELS[method]!({ title, params });
    const account: PresenceAccount = live ?? { identity, sessionId: null };
    await enqueue(async () => {
      const row = eventRow("action", identity, at, label, { sessionId: account.sessionId, method, ...(Object.keys(refs).length ? { refs } : {}) });
      await events.insertOne(row);
      await bump(account, at, { actions: 1 });
      await pushEvents([row]);
    });
  }

  /** A sign-in through the website (password or emailed link). */
  async function recordSignIn(account: Principal, how: "password" | "link") {
    if (account.role !== "intern" || !account.applicationId) return;
    const identity = await loadIdentity(account);
    if (!identity?.acknowledged) return;
    const at = now();
    await enqueue(async () => {
      const row = eventRow("signin", identity, at, how === "link" ? "Signed in with an email link" : "Signed in with a password", { method: how });
      await events.insertOne(row);
      await pushEvents([row]);
    });
  }

  // ── Staff views ────────────────────────────────────────────────────────────────────────────
  function staffOnly(actor: Principal | null): Principal {
    if (actor?.role !== "company" || !can(actor, "activity.read")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow viewing intern activity.");
    return actor;
  }
  async function staffScope(actor: Principal, params: Record<string, any>): Promise<Scope> {
    const [mentorIds, audience] = await Promise.all([mentorScope(actor, interns), audienceIds(params)]);
    const ids = mentorIds && audience ? mentorIds.filter(id => audience.has(id)) : mentorIds ?? (audience ? [...audience] : null);
    return { test: dataScope(params, actor) === "test", ids, mentorIds };
  }
  /**
   * Everyone in the requested batch and schedule (null: no such filter): every intern, plus anyone
   * else with activity kept (a candidate using the portal before joining). An intern's own batch wins.
   */
  async function audienceIds(params: Record<string, any>): Promise<Set<string> | null> {
    const batch = batchParam(params.batch), schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null;
    if (!batch && !schedule) return null;
    const [internRows, seenDays, seenEvents] = await Promise.all([
      interns.find({}, { projection: { applicationId: 1, batch: 1 } }).limit(50_000).toArray(),
      days.distinct("applicationId"),
      events.distinct("applicationId"),
    ]);
    const ids = [...new Set([...internRows.map(row => String(row.applicationId)), ...seenDays.map(String), ...seenEvents.map(String), ...registry.rows(now()).map(row => row.applicationId)])];
    const internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
    const apps = await applications.find({ _id: { $in: ids }, ...(schedule ? { schedule } : {}) }, { projection: { batch: 1, schedule: 1 } }).toArray();
    return new Set(apps.filter(app => inBatch(batch, app, internBy.get(String(app._id)))).map(app => String(app._id)));
  }
  const scopeFilter = (scope: Scope): Document => ({ test: scope.test ? true : { $ne: true }, ...(scope.ids ? { applicationId: { $in: scope.ids } } : {}) });

  /** One audit row per staff member and view; reopening within ten minutes adds none. */
  async function auditView(actor: Principal, action: string, targetId: string, detail: Document = {}) {
    const key = `${actor.id}\0${action}\0${targetId}`, at = now();
    const last = viewAudits.get(key);
    if (last !== undefined && at - last < VIEW_AUDIT_MS) return;
    if (viewAudits.size > 2000) for (const [entry, time] of viewAudits) if (at - time >= VIEW_AUDIT_MS) viewAudits.delete(entry);
    viewAudits.set(key, at);
    await auditEvent(audit, actor, action, targetId, detail, new Date(at));
  }

  async function liveSnapshot(actor: Principal, scope: Scope) {
    const at = now();
    const rows = registry.rows(at).filter(row => inScope(scope, row));
    const latest = (groups: KindGroup[]) => events.find({ ...scopeFilter(scope), kind: { $in: kindsFor(groups) } }, { sort: { occurredAt: -1, _id: -1 }, limit: 50 }).toArray();
    // Idle changes are read separately (the page hides them at first), so they never crowd out the rest.
    const [activeInterns, totals, recent, idle, retention] = await Promise.all([
      countActive(scope),
      todayTotals(scope),
      latest([...DEFAULT_KIND_GROUPS]),
      latest(["idle"]),
      retentionDays(),
    ]);
    await auditView(actor, "activity.viewed", scope.test ? "live:test" : "live", scope.test ? { testMode: true } : {});
    return { at: iso(at), online: rows, counts: liveCounts(rows, activeInterns), today: totals, recent: await feedItems([...recent, ...idle].sort((a, b) => ms(b.occurredAt) - ms(a.occurredAt) || b._id.localeCompare(a._id))), retentionDays: retention };
  }

  /** A staff dashboard subscribes to live presence and activity. The socket must be closed or unwatched to stop. */
  async function watch(key: string, actor: Principal | null, params: Record<string, any>, sendFrame: (frame: string) => void) {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Staff access is required.");
    authorizeStaff("activity.live", params, actor);
    const staff = staffOnly(actor);
    const scope = await staffScope(staff, params);
    const snapshot = await liveSnapshot(staff, scope);
    watchers.set(key, { actor: staff, scope: scope.ids ? new Set(scope.ids) : null, test: scope.test, send: sendFrame });
    return snapshot;
  }
  function unwatch(key: string) {
    watchers.delete(key);
  }

  function buildFeedFilter(scope: Scope, params: Record<string, any>) {
    const filter: Document = { ...scopeFilter(scope), kind: { $in: kindsFor(params.kinds) } };
    const and: Document[] = [];
    const applicationId = str(params.applicationId);
    if (applicationId) {
      // One intern opened by id: mentors only see their own; the batch and schedule don't narrow it.
      if (scope.mentorIds && !scope.mentorIds.includes(applicationId)) throw new DomainError("FORBIDDEN", "You can only view the activity of interns you mentor.");
      filter.applicationId = applicationId;
    }
    const programId = str(params.programId);
    if (programId && programId !== "all") filter.programId = programId.slice(0, 120);
    const search = str(params.search).slice(0, 80);
    if (search) filter.name = { $regex: escapeRegex(search), $options: "i" };
    const from = str(params.from), to = str(params.to);
    if ((from && !isDayKey(from)) || (to && !isDayKey(to)) || (from && to && from > to)) throw new DomainError("INVALID_REQUEST", "Choose a valid date range.");
    if (from) and.push({ occurredAt: { $gte: new Date(istDayStart(from)) } });
    if (to) and.push({ occurredAt: { $lt: new Date(istDayStart(addDays(to, 1))) } });
    return { filter, and };
  }

  async function feed(actor: Principal, params: Record<string, any>) {
    const scope = await staffScope(actor, params);
    const { filter, and } = buildFeedFilter(scope, params);
    const limit = clampInt(params.limit, 1, 100, 50);
    const cursor = parseCursor(params.before);
    if (cursor) and.push({ $or: [{ occurredAt: { $lt: cursor.at } }, { occurredAt: cursor.at, _id: { $lt: cursor.id } }] });
    const rows = await events.find(and.length ? { ...filter, $and: and } : filter, { sort: { occurredAt: -1, _id: -1 }, limit: limit + 1 }).toArray();
    const page = rows.slice(0, limit);
    return { items: page.map(eventItem), next: rows.length > limit ? cursorOf(page.at(-1)) : null };
  }

  /** Inclusive IST day range from the request, `span` days ending today by default. */
  function dayWindow(params: Record<string, any>, span: number) {
    const today = istDay(now());
    const to = str(params.to) || today;
    const from = str(params.from) || addDays(to, -(span - 1));
    if (!isDayKey(from) || !isDayKey(to) || from > to) throw new DomainError("INVALID_REQUEST", "Choose a valid date range.");
    if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) throw new DomainError("INVALID_REQUEST", `Choose a range of up to ${MAX_RANGE_DAYS} days.`);
    return { from, to, today };
  }

  /** Active interns with no portal visit in the last few days (or none kept at all). */
  async function notSeen(scope: Scope, programId: string, today: string, retention: number) {
    const [active, testIds] = await Promise.all([
      interns.find({ status: "Active", ...(scope.ids ? { applicationId: { $in: scope.ids } } : {}) }, { projection: { applicationId: 1 } }).limit(5000).toArray(),
      tests.ids(),
    ]);
    const ids = active.map(row => String(row.applicationId)).filter(applicationId => testIds.has(applicationId) === scope.test);
    if (!ids.length) return [];
    const [people, seen] = await Promise.all([
      applications.find({ _id: { $in: ids }, ...(programId ? { programId } : {}) }, { projection: { name: 1, programId: 1 } }).toArray(),
      days.find({ applicationId: { $in: ids }, day: { $gte: addDays(today, -retention) } }, { projection: { applicationId: 1, day: 1, lastSeenAt: 1 } }).toArray(),
    ]);
    const last = new Map<string, { day: string; lastSeenAt: string | null }>();
    for (const row of seen) {
      const current = last.get(String(row.applicationId));
      if (!current || String(row.day) > current.day) last.set(String(row.applicationId), { day: String(row.day), lastSeenAt: row.lastSeenAt ? iso(row.lastSeenAt) : null });
    }
    const cutoff = addDays(today, -NOT_SEEN_DAYS);
    return people
      .map(person => ({ applicationId: String(person._id), name: str(person.name), programId: str(person.programId), lastDay: last.get(String(person._id))?.day ?? null, lastSeenAt: last.get(String(person._id))?.lastSeenAt ?? null }))
      .filter(person => !person.lastDay || person.lastDay <= cutoff)
      .map(person => ({ ...person, daysAway: person.lastDay ? daysBetween(person.lastDay, today) : null }))
      .sort((a, b) => (a.lastDay ?? "").localeCompare(b.lastDay ?? "") || a.name.localeCompare(b.name));
  }

  async function history(actor: Principal, params: Record<string, any>) {
    const scope = await staffScope(actor, params);
    const { from, to, today } = dayWindow(params, 7);
    const programId = str(params.programId) === "all" ? "" : str(params.programId).slice(0, 120);
    const retention = await retentionDays();
    const rows = await days.find({ ...scopeFilter(scope), day: { $gte: from, $lte: to }, ...(programId ? { programId } : {}) }).toArray();
    const daily = new Map(dayRange(from, to).map(day => [day, { ...emptyDay(day), interns: 0 }]));
    const people = new Map<string, { applicationId: string; accountId: string; name: string; programId: string; daysActive: number; onlineMs: number; activeMs: number; idleMs: number; sessions: number; pageViews: number; actions: number; lastSeenAt: string | null; lastDay: string }>();
    for (const row of rows) {
      const day = daily.get(String(row.day));
      if (day) { addTotals(day, row); if ((Number(row.onlineMs) || 0) > 0 || (Number(row.sessions) || 0) > 0) day.interns++; }
      const applicationId = String(row.applicationId);
      const person = people.get(applicationId) ?? { applicationId, accountId: String(row.accountId || ""), name: str(row.name), programId: str(row.programId), daysActive: 0, onlineMs: 0, activeMs: 0, idleMs: 0, sessions: 0, pageViews: 0, actions: 0, lastSeenAt: null, lastDay: "" };
      person.daysActive++;
      addTotals(person, row);
      const seen = row.lastSeenAt ? iso(row.lastSeenAt) : null;
      if (seen && (!person.lastSeenAt || seen > person.lastSeenAt)) person.lastSeenAt = seen;
      if (String(row.day) >= person.lastDay) { person.lastDay = String(row.day); person.name = str(row.name) || person.name; person.programId = str(row.programId) || person.programId; }
      people.set(applicationId, person);
    }
    const list = [...people.values()].map(({ lastDay: _lastDay, ...person }) => ({ ...person, averageSessionMs: person.sessions ? Math.round(person.onlineMs / person.sessions) : 0 })).sort((a, b) => b.onlineMs - a.onlineMs || a.name.localeCompare(b.name));
    const totals = { ...emptyDay(to), interns: list.length };
    for (const day of daily.values()) addTotals(totals, day);
    const { day: _day, ...overall } = totals;
    return { from, to, retentionDays: retention, days: [...daily.values()], interns: list, totals: overall, notSeen: await notSeen(scope, programId, today, retention), notSeenDays: NOT_SEEN_DAYS };
  }

  async function timeline(actor: Principal, params: Record<string, any>) {
    const applicationId = str(params.applicationId);
    if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
    const scopeIds = await mentorScope(actor, interns);
    if (scopeIds && !scopeIds.includes(applicationId)) throw new DomainError("FORBIDDEN", "You can only view the activity of interns you mentor.");
    const limit = clampInt(params.limit, 1, 100, 30);
    const cursor = parseCursor(params.before);
    const filter: Document = { applicationId, kind: { $in: kindsFor(params.kinds ?? Object.keys(KIND_GROUPS)) } };
    if (cursor) filter.$or = [{ occurredAt: { $lt: cursor.at } }, { occurredAt: cursor.at, _id: { $lt: cursor.id } }];
    const at = now(), today = istDay(at), from = addDays(today, -(TIMELINE_DAYS - 1));
    const [rows, dayRows, sessionRows, retention] = await Promise.all([
      events.find(filter, { sort: { occurredAt: -1, _id: -1 }, limit: limit + 1 }).toArray(),
      cursor ? Promise.resolve([]) : days.find({ applicationId, day: { $gte: from, $lte: today } }).toArray(),
      cursor ? Promise.resolve([]) : sessions.find({ applicationId }, { sort: { startedAt: -1 }, limit: 20 }).toArray(),
      retentionDays(),
    ]);
    const page = rows.slice(0, limit);
    const result = { events: page.map(eventItem), next: rows.length > limit ? cursorOf(page.at(-1)) : null, retentionDays: retention };
    if (cursor) return result;
    const person = await applications.findOne({ _id: applicationId }, { projection: { name: 1 } });
    await auditView(actor, "activity.timelineViewed", applicationId, person ? { name: str(person.name) } : {});
    return { ...result, live: registry.rows(at).find(row => row.applicationId === applicationId) ?? null, days: fillDays(dayRows, from, today), sessions: sessionRows.map(sessionItem) };
  }

  async function exportRows(actor: Principal, params: Record<string, any>) {
    const kind = params.kind === "summary" ? "summary" : "events";
    const { from, to } = dayWindow(params, 7);
    let rows: Record<string, unknown>[], truncated = false;
    if (kind === "summary") {
      rows = (await history(actor, { ...params, from, to })).interns;
    } else {
      const scope = await staffScope(actor, params);
      const { filter, and } = buildFeedFilter(scope, { ...params, from, to });
      const found = await events.find(and.length ? { ...filter, $and: and } : filter, { sort: { occurredAt: -1, _id: -1 }, limit: EXPORT_LIMIT + 1 }).toArray();
      truncated = found.length > EXPORT_LIMIT;
      rows = found.slice(0, EXPORT_LIMIT).map(eventItem);
    }
    const filters = Object.fromEntries(Object.entries({ programId: str(params.programId), batch: batchParam(params.batch) || "", schedule: params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : "", applicationId: str(params.applicationId), search: str(params.search).slice(0, 80), kinds: Array.isArray(params.kinds) ? params.kinds.filter((group: unknown) => typeof group === "string").slice(0, 10) : undefined }).filter(([, value]) => Array.isArray(value) ? value.length : value));
    await auditEvent(audit, actor, "activity.exported", kind, { kind, from, to, rows: rows.length, truncated, ...(Object.keys(filters).length ? { filters } : {}), ...(dataScope(params, actor) === "test" ? { testMode: true } : {}) }, new Date(now()));
    return { kind, from, to, rows, truncated };
  }

  async function saveSettings(actor: Principal, params: Record<string, any>) {
    const next = Number(params.retentionDays);
    if (!Number.isInteger(next) || next < MIN_RETENTION_DAYS || next > MAX_RETENTION_DAYS) throw new DomainError("INVALID_REQUEST", `Keep intern activity for ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS} days.`);
    const before = await retentionDays();
    await settings.updateOne({ _id: "activity" }, { $set: { retentionDays: next, updatedAt: new Date(now()), updatedBy: actor.id } }, { upsert: true });
    if (before !== next) await auditEvent(audit, actor, "activity.settingsChanged", "activity", { from: before, to: next }, new Date(now()));
    return { retentionDays: next, min: MIN_RETENTION_DAYS, max: MAX_RETENTION_DAYS, default: DEFAULT_RETENTION_DAYS };
  }

  // ── Intern views ───────────────────────────────────────────────────────────────────────────
  async function noticeState(actor: Principal) {
    const [row, retention] = await Promise.all([notices.findOne({ _id: actor.id }), retentionDays()]);
    const acknowledged = Number(row?.version) >= NOTICE_VERSION;
    return { acknowledged, acknowledgedAt: acknowledged ? iso(row?.acknowledgedAt) : null, version: NOTICE_VERSION, retentionDays: retention };
  }

  async function acknowledge(actor: Principal) {
    const current = await notices.findOne({ _id: actor.id });
    if (Number(current?.version) >= NOTICE_VERSION) return noticeState(actor);
    const at = now();
    await notices.updateOne({ _id: actor.id }, { $set: { version: NOTICE_VERSION, acknowledgedAt: new Date(at) } }, { upsert: true });
    const account = registry.acknowledge(actor.id, at);
    const who = account?.identity ?? await loadIdentity(actor);
    if (who) {
      await enqueue(async () => {
        const rows: Row[] = [];
        if (account) {
          const session = await openSession(account.identity, at);
          account.sessionId = session.id;
          if (!session.resumed) rows.push(eventRow("online", who, at, "Came online", { sessionId: session.id }));
        }
        rows.push(eventRow("action", who, at, "Acknowledged the portal activity notice", { sessionId: account?.sessionId ?? null, method: "activity.notice.acknowledge" }));
        const page = registry.pageOf(actor.id);
        if (account && page) {
          rows.push(eventRow("page", who, at, `Opened ${page.label}`, { sessionId: account.sessionId, page: { path: page.path, label: page.label } }));
          await bump(account, at, { pageViews: 1 });
        }
        await events.insertMany(rows);
        await pushEvents(rows);
      });
      markDirty();
    }
    return noticeState(actor);
  }

  async function mine(actor: Principal) {
    const at = now(), today = istDay(at), from = addDays(today, -(TIMELINE_DAYS - 1));
    const [notice, dayRows, sessionRows, eventRows] = await Promise.all([
      noticeState(actor),
      days.find({ accountId: actor.id, day: { $gte: from, $lte: today } }).toArray(),
      sessions.find({ accountId: actor.id }, { sort: { startedAt: -1 }, limit: 10 }).toArray(),
      events.find({ accountId: actor.id, kind: { $in: kindsFor(DEFAULT_KIND_GROUPS) } }, { sort: { occurredAt: -1, _id: -1 }, limit: 30 }).toArray(),
    ]);
    return { ...notice, days: fillDays(dayRows, from, today), sessions: sessionRows.map(sessionItem), events: eventRows.map(eventItem) };
  }

  async function execute(method: string, params: Record<string, any> = {}, actor: Principal | null = null): Promise<unknown> {
    if (INTERN_METHODS.has(method)) {
      if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Only interns have a portal activity notice.");
      if (method === "activity.notice.get") return noticeState(actor);
      if (method === "activity.notice.acknowledge") return acknowledge(actor);
      return mine(actor);
    }
    if (method === "activity.settings.save") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an internship admin can change how long intern activity is kept.");
      return saveSettings(actor!, params);
    }
    const staff = staffOnly(actor);
    if (method === "activity.live") return liveSnapshot(staff, await staffScope(staff, params));
    if (method === "activity.feed") return feed(staff, params);
    if (method === "activity.history") return history(staff, params);
    if (method === "activity.timeline") return timeline(staff, params);
    if (method === "activity.export") return exportRows(staff, params);
    if (method === "activity.settings.get") return { retentionDays: await retentionDays(), min: MIN_RETENTION_DAYS, max: MAX_RETENTION_DAYS, default: DEFAULT_RETENTION_DAYS };
    throw new DomainError("NOT_IMPLEMENTED", "This internship action is not available yet.");
  }

  // ── Background work (production only, through leased jobs) ────────────────────────────────
  /** Deletes activity older than the retention period. */
  async function runRetention() {
    const retention = await retentionDays();
    const cutoff = new Date(now() - retention * DAY_MS), cutoffDay = istDay(cutoff);
    return {
      events: (await events.deleteMany({ occurredAt: { $lt: cutoff } })).deletedCount,
      sessions: (await sessions.deleteMany({ lastSeenAt: { $lt: cutoff }, endedAt: { $ne: null } })).deletedCount,
      days: (await days.deleteMany({ day: { $lt: cutoffDay } })).deletedCount,
    };
  }

  /** Closes sessions left open when a server stopped, at the moment they were last seen. */
  async function closeStaleSessions() {
    const stale = await sessions.find({ endedAt: null, lastSeenAt: { $lt: new Date(now() - STALE_MS) } }, { limit: 200 }).toArray();
    let closed = 0;
    for (const session of stale) {
      if (registry.hasSession(session._id)) continue;
      const endedAt = new Date(ms(session.lastSeenAt));
      const done = await enqueue(async () => {
        const result = await sessions.updateOne({ _id: session._id, endedAt: null }, { $set: { endedAt, endReason: "connection-lost" } });
        if (!result.matchedCount) return false;
        const who: Who = { accountId: String(session.accountId), applicationId: String(session.applicationId), name: str(session.name), programId: str(session.programId), test: session.test === true };
        const row = eventRow("offline", who, endedAt.getTime(), "Went offline", { sessionId: session._id, reason: "connection-lost", durationMs: Math.max(0, endedAt.getTime() - ms(session.startedAt)) });
        await events.insertOne(row);
        await pushEvents([row]);
        return true;
      });
      if (done) closed++;
    }
    return closed;
  }

  function flush() {
    return enqueue(() => applyFlush(registry.drain(now())));
  }

  function tick() {
    handle(registry.tick(now()));
  }

  return {
    initialize,
    supports: (method: string) => ACTIVITY_METHODS.has(method),
    execute,
    runRetention,
    closeStaleSessions,
    /** The realtime transport's side: sockets, staff subscriptions and logged actions. */
    live: {
      connect, report, disconnect, watch, unwatch, recordAction, recordSignIn,
      /** Starts the timers (idle checks, saving time, pushing to staff). Not started in unit tests. */
      start() {
        if (running) return;
        running = true;
        tickTimer = setInterval(tick, 15_000);
        flushTimer = setInterval(() => { void flush().then(() => pushPresence(true)).catch(error => logger.warn("Live intern presence could not be sent", { error })); }, 60_000);
        tickTimer.unref?.(); flushTimer.unref?.();
      },
      /** Stops the timers and saves the time accrued so far. Open sessions continue after a restart. */
      async stop() {
        running = false;
        if (tickTimer) clearInterval(tickTimer);
        if (flushTimer) clearInterval(flushTimer);
        if (pushTimer) clearTimeout(pushTimer);
        tickTimer = flushTimer = pushTimer = null;
        watchers.clear();
        // Shutdown doesn't wait long on a database that has stopped answering.
        await withTimeout(flush(), 5_000).catch(() => undefined);
      },
      // For tests and the timers.
      tick, flush, pushPresence,
      settled: () => queue.then(() => undefined),
      rows: () => registry.rows(now()),
      stats: () => ({ ...registry.size(), watchers: watchers.size }),
    },
  };
}

export type InternActivity = ReturnType<typeof createInternActivity>;
