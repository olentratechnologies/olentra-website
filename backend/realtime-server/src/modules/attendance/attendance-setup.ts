import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { createSecretBox, type SecretBox } from "../../shared/secret-box";
import { isAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { ZoomError, type ZoomClient, type ZoomMeeting } from "../zoom/zoom-client";
import { maskEmail, participantFields, webhookDedupeKey } from "../zoom/zoom-webhook";
import { createAttendanceRecords } from "./attendance-records";

/**
 * Zoom attendance, part one (foundation and identity check):
 * - meeting series: the recurring daily Zoom meeting, who it's for (batches, Full-time/Part-time) and
 *   its attendance policy;
 * - registrations: each eligible intern registered once for the series, with their own join link
 *   (stored encrypted) and Zoom registrant ID;
 * - webhook intake: verified Zoom events stored for processing (raw payloads expire after 30 days);
 * - identity check: which participants Zoom identified, and whether they map to an intern by
 *   registrant ID or registered email. Automatic attendance decisions come later, only once this
 *   check shows identities map reliably.
 */
export const ATTENDANCE_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const WEBHOOK_RETENTION_DAYS = 30;
const SCHEDULES = ["full_time", "part_time"];
const CLOSED_APPLICATION = ["Withdrawn", "Declined", "Rejected"];
/** Zoom allows 3 registration requests per person per meeting per day; we use at most 2. */
const MAX_REGISTER_ATTEMPTS_PER_DAY = 2;
const PARTICIPANT_EVENTS = ["meeting.participant_joined", "meeting.participant_left", "meeting.participant_joined_waiting_room", "meeting.participant_left_waiting_room"];

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
type Logger = { info?: (message: string, data?: Record<string, unknown>) => void; warn: (message: string, data?: Record<string, unknown>) => void; error?: (message: string, data?: Record<string, unknown>) => void };
export type AttendanceMember = { applicationId: string; name: string; email: string; batch: string; scheduleId: string };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : typeof value === "string" ? value : "");
const emailOf = (value: unknown) => text(value).toLowerCase();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validates an admin's meeting series. Exported for tests. */
export function validateSeries(input: Record<string, any>) {
  const title = text(input.title);
  if (!title || title.length > 120) throw new DomainError("INVALID_REQUEST", "Give the meeting a title of up to 120 characters.");
  const zoomMeetingId = text(input.zoomMeetingId).replace(/\s+/g, "");
  if (!/^\d{9,12}$/.test(zoomMeetingId)) throw new DomainError("INVALID_REQUEST", "Enter the Zoom meeting ID (9 to 12 digits, from the meeting's invite link).");
  const startTime = text(input.startTime);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) throw new DomainError("INVALID_REQUEST", "Enter the start time as HH:MM (24-hour, India time).");
  const durationMinutes = Number(input.durationMinutes);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 480) throw new DomainError("INVALID_REQUEST", "The meeting must last 5 to 480 minutes.");
  const days = Array.isArray(input.days) ? [...new Set(input.days.filter((day: unknown) => (ATTENDANCE_DAYS as readonly unknown[]).includes(day)))] as string[] : [];
  if (!days.length) throw new DomainError("INVALID_REQUEST", "Choose the days the meeting runs.");
  const raw = input.eligibility && typeof input.eligibility === "object" ? input.eligibility : {};
  const batches = Array.isArray(raw.batches) ? [...new Set(raw.batches.map(text).filter(Boolean))] as string[] : [];
  let schedules = Array.isArray(raw.schedules) ? [...new Set(raw.schedules.filter((value: unknown) => SCHEDULES.includes(value as string)))] as string[] : [];
  if (schedules.length === SCHEDULES.length) schedules = [];
  const policyInput = input.policy && typeof input.policy === "object" ? input.policy : {};
  const policy = {
    graceMinutes: Number(policyInput.graceMinutes ?? 5),
    minPercent: Number(policyInput.minPercent ?? 80),
    minMinutes: Number(policyInput.minMinutes ?? 0),
    required: policyInput.required !== false,
  };
  if (!Number.isInteger(policy.graceMinutes) || policy.graceMinutes < 0 || policy.graceMinutes > 120) throw new DomainError("INVALID_REQUEST", "The late grace period must be 0 to 120 minutes.");
  if (!Number.isFinite(policy.minPercent) || policy.minPercent < 0 || policy.minPercent > 100) throw new DomainError("INVALID_REQUEST", "Minimum attendance must be 0 to 100%.");
  if (!Number.isInteger(policy.minMinutes) || policy.minMinutes < 0 || policy.minMinutes > durationMinutes) throw new DomainError("INVALID_REQUEST", "Minimum minutes can't be more than the meeting length.");
  const description = text(input.description);
  if (description.length > 500) throw new DomainError("INVALID_REQUEST", "Keep the description to 500 characters.");
  return { title, description, zoomMeetingId, startTime, durationMinutes, timezone: "Asia/Kolkata", days: ATTENDANCE_DAYS.filter(day => days.includes(day)), eligibility: { batches: batches.sort(), schedules }, policy, active: input.active !== false };
}

/**
 * First and last name for Zoom registration. Zoom accounts can require a last name, so someone
 * with a single name (for example "Sebastian") registers as "Sebastian Intern". Exported for tests.
 */
export function registrantName(name: string) {
  const [first, ...rest] = name.split(/\s+/).filter(Boolean);
  return { first_name: (first || "Intern").slice(0, 64), last_name: (rest.join(" ") || "Intern").slice(0, 64) };
}

/** What a Zoom meeting needs for per-intern registration links, and what's missing. Exported for tests. */
export function meetingReadiness(meeting: ZoomMeeting) {
  const issues: string[] = [];
  if (meeting.type !== 8) issues.push(meeting.type === 3 ? "The meeting is recurring with no fixed time. In Zoom, edit it to recur daily (or weekly) at a fixed time." : "The meeting isn't a recurring meeting with a fixed time. Create it in Zoom as a recurring meeting (daily or weekly, fixed time).");
  const approval = meeting.settings?.approval_type, registrationType = meeting.settings?.registration_type;
  if (approval !== 0) issues.push(approval === 2 || approval === undefined ? "Registration is off." : "Registrations need manual approval; they should be approved automatically.");
  if (meeting.type === 8 && registrationType !== 1) issues.push("Registrants should register once and attend every occurrence.");
  return { ready: issues.length === 0, fixable: meeting.type === 8 && issues.length > 0, issues };
}

export function createAttendanceSetup({ collection, transact, zoom, webhookConfigured, linkKey, logger, now }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  zoom: ZoomClient | null;
  webhookConfigured: boolean;
  linkKey: Buffer | null;
  logger?: Logger;
  /** Clock for tests. */
  now?: () => Date;
}) {
  const series = collection("attendance_series"), registrations = collection("attendance_registrations"), events = collection("zoom_webhook_events");
  const applications = collection("applications"), offers = collection("offers"), interns = collection("interns"), audit = collection("staff_audit");
  const box: SecretBox | null = linkKey ? createSecretBox(linkKey) : null;

  async function initialize() {
    await Promise.all([
      records.initialize(),
      series.createIndex({ zoomMeetingId: 1 }),
      registrations.createIndex({ seriesId: 1, applicationId: 1 }, { unique: true }),
      registrations.createIndex({ seriesId: 1, registrantId: 1 }),
      events.createIndex({ receivedAt: 1 }, { expireAfterSeconds: WEBHOOK_RETENTION_DAYS * 86_400 }),
      events.createIndex({ meetingId: 1, receivedAt: -1 }),
      events.createIndex({ status: 1, receivedAt: 1 }),
    ]);
  }

  /** Interns who should attend: accepted offer or joined, application open, not dropped or completed. */
  async function members(ids?: string[]): Promise<AttendanceMember[]> {
    const [accepted, joined] = await Promise.all([
      offers.find({ status: "Accepted", ...(ids ? { applicationId: { $in: ids } } : {}) }, { projection: { applicationId: 1 } }).limit(50_000).toArray(),
      applications.find({ status: "Joined", ...(ids ? { _id: { $in: ids } } : {}) }, { projection: { _id: 1 } }).limit(50_000).toArray(),
    ]);
    const all = [...new Set([...accepted.map(row => String(row.applicationId)), ...joined.map(row => String(row._id))])];
    if (!all.length) return [];
    const [apps, internRows] = await Promise.all([
      applications.find({ _id: { $in: all } }, { projection: { name: 1, email: 1, schedule: 1, status: 1, batch: 1 } }).toArray(),
      interns.find({ applicationId: { $in: all } }, { projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
    ]);
    const internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
    return apps.flatMap(app => {
      const applicationId = String(app._id), intern = internBy.get(applicationId);
      if (!app.email || CLOSED_APPLICATION.includes(String(app.status)) || ["Dropped", "Completed"].includes(String(intern?.status))) return [];
      return [{ applicationId, name: String(app.name || ""), email: emailOf(app.email), batch: text(intern?.batch) || text(app.batch), scheduleId: String(app.schedule || "") }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  const eligibleFor = (row: Row, member: AttendanceMember) => {
    const batches: string[] = row.eligibility?.batches || [], schedules: string[] = row.eligibility?.schedules || [];
    return (!batches.length || batches.includes(member.batch)) && (!schedules.length || schedules.includes(member.scheduleId));
  };

  const regId = (seriesId: string, applicationId: string) => `ATR-${seriesId}-${applicationId}`;
  const shapeSeries = (row: Row) => ({
    id: row._id, title: row.title, description: row.description || "", zoomMeetingId: row.zoomMeetingId, startTime: row.startTime, durationMinutes: row.durationMinutes,
    timezone: row.timezone, days: row.days || [], eligibility: row.eligibility || { batches: [], schedules: [] }, policy: row.policy, active: Boolean(row.active),
    zoomCheck: row.zoomCheck || null, lastRegistrationSync: row.lastRegistrationSync || null, updatedAt: iso(row.updatedAt), updatedBy: row.updatedBy || "",
    autoDecisions: Boolean(row.autoDecisions), autoDecisionsChangedAt: row.autoDecisionsChangedAt || null, autoDecisionsChangedBy: row.autoDecisionsChangedBy || null,
  });
  function requireZoom() {
    if (!zoom) throw new DomainError("SERVICE_UNAVAILABLE", "Zoom isn't connected. Set ZOOM_ENABLED=on with ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET on the server.");
    return zoom;
  }
  const zoomMessage = (error: unknown) => (error instanceof ZoomError ? error.message : "Zoom request failed.");

  /** The email an intern registers with: an admin-approved Zoom email, or their application email. */
  const desiredEmail = (member: AttendanceMember, reg: Row | undefined) => emailOf(reg?.emailOverride) || member.email;

  /**
   * Registers eligible interns who aren't registered yet (or whose Zoom email changed). Reuses an
   * existing Zoom registration for the same email instead of registering again, and never tries one
   * person more than twice a day (Zoom allows three). Safe to run repeatedly.
   */
  async function syncRegistrations(row: Row, { applicationIds, now = new Date() }: { applicationIds?: string[]; now?: Date } = {}) {
    const client = requireZoom();
    if (!box) throw new DomainError("SERVICE_UNAVAILABLE", "Set ATTENDANCE_LINK_KEY (a 32-byte key) on the server so join links can be stored encrypted.");
    const everyone = (await members(applicationIds)).filter(member => eligibleFor(row, member));
    const existing = await registrations.find({ seriesId: row._id, ...(applicationIds ? { applicationId: { $in: applicationIds } } : {}) }).toArray();
    const regBy = new Map(existing.map(reg => [String(reg.applicationId), reg]));
    const dayAgo = now.getTime() - 86_400_000;
    const result = { registered: 0, reused: 0, alreadyRegistered: 0, failed: 0, waiting: 0, errors: [] as { applicationId: string; message: string }[] };
    const due = everyone.filter(member => {
      const reg = regBy.get(member.applicationId);
      if (reg?.status === "Registered" && emailOf(reg.email) === desiredEmail(member, reg)) { result.alreadyRegistered++; return false; }
      const recent = (reg?.attemptLog || []).filter((at: string) => Date.parse(at) > dayAgo).length;
      if (recent >= MAX_REGISTER_ATTEMPTS_PER_DAY) { result.waiting++; return false; }
      return true;
    });
    if (!due.length) return result;
    // One list call lets us reuse registrations that already exist (made by hand, or by an earlier run).
    let known = new Map<string, { id: string; join_url?: string }>();
    try {
      known = new Map((await client.listRegistrants(row.zoomMeetingId)).map(registrant => [emailOf(registrant.email), registrant]));
    } catch (error) {
      throw new DomainError("SERVICE_UNAVAILABLE", zoomMessage(error));
    }
    for (const member of due) {
      const reg = regBy.get(member.applicationId), email = desiredEmail(member, reg), nowIso = new Date().toISOString();
      const _id = regId(row._id, member.applicationId);
      const base = { seriesId: row._id, applicationId: member.applicationId, name: member.name, email, updatedAt: nowIso };
      try {
        let registrant = known.get(email);
        let reused = Boolean(registrant?.join_url);
        if (!registrant?.join_url) {
          // Count the attempt before calling Zoom, so failures count towards Zoom's daily limit too.
          await registrations.updateOne({ _id }, { $set: { ...base, attemptLog: [...(reg?.attemptLog || []).filter((at: string) => Date.parse(at) > dayAgo), nowIso] }, $setOnInsert: { status: "Not registered" } }, { upsert: true });
          const created = await client.addRegistrant(row.zoomMeetingId, { email, ...registrantName(member.name) });
          registrant = { id: created.registrant_id, join_url: created.join_url };
          reused = false;
        }
        if (!registrant?.id || !registrant.join_url) throw new ZoomError("Zoom didn't return a registrant ID and join link.", 200);
        await registrations.updateOne({ _id }, { $set: { ...base, registrantId: registrant.id, joinUrl: box.seal(registrant.join_url), status: "Registered", lastError: null, registeredAt: nowIso } }, { upsert: true });
        if (reused) result.reused++; else result.registered++;
      } catch (error) {
        const message = zoomMessage(error);
        await registrations.updateOne({ _id }, { $set: { ...base, status: "Failed", lastError: message } }, { upsert: true });
        result.failed++;
        result.errors.push({ applicationId: member.applicationId, message });
        logger?.warn("Zoom registration failed", { seriesId: row._id, applicationId: member.applicationId, message });
      }
    }
    return result;
  }

  /** Stores a verified Zoom event once (Zoom retries send the same event again). */
  async function ingest({ event, eventTs, payload }: { event: string; eventTs: unknown; payload: unknown }) {
    const _id = webhookDedupeKey(event, eventTs, payload);
    const object = (payload as any)?.object || {};
    const doc: Row = {
      _id, event, eventTs: typeof eventTs === "number" ? eventTs : Number(eventTs) || null, receivedAt: new Date(),
      meetingId: object.id === undefined ? "" : String(object.id), meetingUuid: typeof object.uuid === "string" ? object.uuid : "",
      payload, status: "received",
    };
    try {
      await events.insertOne(doc);
      return { stored: true };
    } catch (error: any) {
      if (error?.code === 11000) return { stored: false, duplicate: true };
      throw error;
    }
  }

  /** Runs registration sync for every active series (background job). */
  async function syncAll(now = new Date()) {
    if (!zoom || !box) return { series: 0 };
    let count = 0;
    for (const row of await series.find({ active: true }).toArray()) {
      try {
        const result = await syncRegistrations(row, { now });
        await series.updateOne({ _id: row._id }, { $set: { lastRegistrationSync: { at: now.toISOString(), by: "automatic", ...summary(result) } } });
        count++;
      } catch (error) {
        logger?.warn("Zoom registration sync failed", { seriesId: row._id, message: (error as Error).message });
      }
    }
    return { series: count };
  }
  const summary = (result: Awaited<ReturnType<typeof syncRegistrations>>) => ({ registered: result.registered, reused: result.reused, alreadyRegistered: result.alreadyRegistered, failed: result.failed, waiting: result.waiting });

  // Sessions, records, the sync and the intern's view (part two).
  const records = createAttendanceRecords({
    collection, transact, zoom, box, members, eligibleFor, logger, now,
    ensureRegistered: (row, applicationId) => syncRegistrations(row, { applicationIds: [applicationId] }),
  });

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    if (records.supports(method)) return records.execute(method, p, actor, key);
    if (!actor || !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required for attendance.");
    const nowIso = new Date().toISOString();
    const find = async (session?: ClientSession) => {
      const row = await series.findOne({ _id: text(p.id) }, session ? { session } : {});
      if (!row) throw new DomainError("NOT_FOUND", "Meeting not found.");
      return row;
    };

    if (method === "attendance.setup") {
      const [rows, everyone, eventCount, lastEvent] = await Promise.all([
        series.find({}).sort({ createdAt: 1 }).toArray(), members(), events.countDocuments({}),
        events.findOne({}, { sort: { receivedAt: -1 }, projection: { receivedAt: 1, event: 1 } }),
      ]);
      const regs = rows.length ? await registrations.find({ seriesId: { $in: rows.map(row => row._id) } }, { projection: { seriesId: 1, status: 1, applicationId: 1 } }).toArray() : [];
      return {
        connection: { zoom: Boolean(zoom), webhook: webhookConfigured, linkKey: Boolean(box) },
        events: { total: eventCount, lastAt: iso(lastEvent?.receivedAt) || null, lastEvent: lastEvent?.event || null },
        series: rows.map(row => {
          const eligible = everyone.filter(member => eligibleFor(row, member));
          const ids = new Set(eligible.map(member => member.applicationId));
          const mine = regs.filter(reg => reg.seriesId === row._id && ids.has(String(reg.applicationId)));
          return { ...shapeSeries(row), eligibleCount: eligible.length, registeredCount: mine.filter(reg => reg.status === "Registered").length, failedCount: mine.filter(reg => reg.status === "Failed").length };
        }),
        batches: [...new Set(everyone.map(member => member.batch).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      };
    }
    if (method === "attendance.series.save") {
      const values = validateSeries(p);
      return transact(key, actor, { method, params: p }, async session => {
        if (text(p.id)) {
          const row = await find(session);
          const changedMeeting = row.zoomMeetingId !== values.zoomMeetingId;
          await series.updateOne({ _id: row._id }, { $set: { ...values, ...(changedMeeting ? { zoomCheck: null } : {}), updatedAt: nowIso, updatedBy: actor.name } }, { session });
          await auditDecision(audit, session, actor, "attendance.seriesSaved", row._id, { title: values.title, zoomMeetingId: values.zoomMeetingId });
          return shapeSeries({ ...row, ...values, updatedAt: nowIso, updatedBy: actor.name });
        }
        const row: Row = { _id: `ATS-${randomUUID()}`, ...values, createdAt: nowIso, createdBy: actor.name, updatedAt: nowIso, updatedBy: actor.name };
        await series.insertOne(row, { session });
        await auditDecision(audit, session, actor, "attendance.seriesCreated", row._id, { title: values.title, zoomMeetingId: values.zoomMeetingId });
        return shapeSeries(row);
      });
    }
    if (method === "attendance.series.check") {
      const row = await find();
      const client = requireZoom();
      let meeting: ZoomMeeting;
      try { meeting = await client.getMeeting(row.zoomMeetingId); } catch (error) { throw new DomainError(error instanceof ZoomError && error.status === 404 ? "NOT_FOUND" : "SERVICE_UNAVAILABLE", zoomMessage(error)); }
      const readiness = meetingReadiness(meeting);
      const zoomCheck = {
        at: nowIso, topic: meeting.topic || "", type: meeting.type ?? null, timezone: meeting.timezone || "", duration: meeting.duration ?? null,
        recurrence: meeting.recurrence || null, approvalType: meeting.settings?.approval_type ?? null, registrationType: meeting.settings?.registration_type ?? null,
        authentication: Boolean(meeting.settings?.meeting_authentication), nextOccurrence: meeting.occurrences?.find(item => item.status !== "deleted")?.start_time || null, ...readiness,
      };
      await series.updateOne({ _id: row._id }, { $set: { zoomCheck } });
      return zoomCheck;
    }
    if (method === "attendance.series.enableRegistration") {
      const row = await find();
      const client = requireZoom();
      const meeting = await client.getMeeting(row.zoomMeetingId).catch(error => { throw new DomainError("SERVICE_UNAVAILABLE", zoomMessage(error)); });
      if (meeting.type !== 8) throw new DomainError("CONFLICT", meetingReadiness(meeting).issues[0] || "The meeting must be recurring with a fixed time.");
      try {
        await client.updateMeeting(row.zoomMeetingId, { settings: { approval_type: 0, registration_type: 1 } });
      } catch (error) { throw new DomainError("SERVICE_UNAVAILABLE", zoomMessage(error)); }
      await transact(key, actor, { method, params: p }, async session => auditDecision(audit, session, actor, "attendance.registrationEnabled", row._id, { zoomMeetingId: row.zoomMeetingId }));
      return { enabled: true };
    }
    if (method === "attendance.registrations") {
      const row = await find();
      const schedule = p.schedule === "full_time" || p.schedule === "part_time" ? p.schedule : null;
      const everyone = (await members()).filter(member => eligibleFor(row, member) && (!schedule || member.scheduleId === schedule));
      const regs = await registrations.find({ seriesId: row._id }, { projection: { joinUrl: 0, attemptLog: 0 } }).toArray();
      const regBy = new Map(regs.map(reg => [String(reg.applicationId), reg]));
      const items = everyone.map(member => {
        const reg = regBy.get(member.applicationId);
        const email = desiredEmail(member, reg);
        const status = !reg || !reg.status ? "Not registered" : reg.status === "Registered" && emailOf(reg.email) !== email ? "Needs re-registration" : String(reg.status);
        return { ...member, zoomEmail: email, emailOverride: emailOf(reg?.emailOverride) || null, status, registrantId: reg?.registrantId ? `…${String(reg.registrantId).slice(-6)}` : null, registeredAt: iso(reg?.registeredAt) || null, lastError: reg?.lastError || null };
      });
      const counts: Record<string, number> = {};
      for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1;
      return { series: shapeSeries(row), total: items.length, counts, items };
    }
    if (method === "attendance.registrations.sync") {
      const row = await find();
      const ids = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : undefined;
      if (ids && (!ids.length || ids.length > 1000)) throw new DomainError("INVALID_REQUEST", "Choose who to register.");
      const result = await syncRegistrations(row, { applicationIds: ids });
      const last = { at: new Date().toISOString(), by: actor.name, ...summary(result) };
      await series.updateOne({ _id: row._id }, { $set: { lastRegistrationSync: last } });
      await transact(key, actor, { method, params: p }, async session => auditDecision(audit, session, actor, "attendance.registrationsSynced", row._id, summary(result)));
      return result;
    }
    if (method === "attendance.registration.setEmail") {
      const row = await find();
      const applicationId = text(p.applicationId), email = emailOf(p.email), reason = text(p.reason);
      if (email && (!EMAIL.test(email) || email.length > 200)) throw new DomainError("INVALID_REQUEST", "Enter a valid email address.");
      if (!reason || reason.length > 300) throw new DomainError("INVALID_REQUEST", "Give a short reason for the change.");
      const [member] = (await members([applicationId])).filter(entry => eligibleFor(row, entry));
      if (!member) throw new DomainError("NOT_FOUND", "This intern isn't expected at this meeting.");
      return transact(key, actor, { method, params: p }, async session => {
        await registrations.updateOne({ _id: regId(row._id, applicationId) }, { $set: { seriesId: row._id, applicationId, name: member.name, emailOverride: email && email !== member.email ? email : null, updatedAt: nowIso }, $setOnInsert: { status: "Not registered", email: member.email } }, { session, upsert: true });
        await auditDecision(audit, session, actor, "attendance.zoomEmailChanged", applicationId, { seriesId: row._id, email: email ? maskEmail(email) : "application email", reason });
        return { applicationId, zoomEmail: email || member.email };
      });
    }
    if (method === "attendance.identity") {
      // The identity check: recent participant events for this meeting, what Zoom sent, and who they map to.
      const row = await find();
      const limit = Math.min(200, Math.max(1, Number(p.limit) || 100));
      const [rows, regs] = await Promise.all([
        events.find({ meetingId: row.zoomMeetingId, event: { $in: PARTICIPANT_EVENTS } }).sort({ receivedAt: -1 }).limit(limit).toArray(),
        registrations.find({ seriesId: row._id }, { projection: { applicationId: 1, name: 1, email: 1, registrantId: 1 } }).toArray(),
      ]);
      const byRegistrant = new Map(regs.filter(reg => reg.registrantId).map(reg => [String(reg.registrantId), reg]));
      const byEmail = new Map(regs.filter(reg => reg.email).map(reg => [emailOf(reg.email), reg]));
      const items = rows.map(event => {
        const fields = participantFields(event.payload);
        const viaRegistrant = fields.registrantId ? byRegistrant.get(fields.registrantId) : undefined;
        const viaEmail = !viaRegistrant && fields.email ? byEmail.get(emailOf(fields.email)) : undefined;
        const match = viaRegistrant || viaEmail;
        return {
          id: event._id, event: event.event, receivedAt: iso(event.receivedAt), meetingUuid: fields.meetingUuid ? `…${fields.meetingUuid.slice(-6)}` : "",
          userName: fields.userName, email: maskEmail(fields.email), joinTime: fields.joinTime || null, leaveTime: fields.leaveTime || null, leaveReason: fields.leaveReason || null,
          has: { registrantId: Boolean(fields.registrantId), email: Boolean(fields.email), participantUserId: Boolean(fields.participantUserId), userId: Boolean(fields.userId), participantUuid: Boolean(fields.participantUuid) },
          match: match ? { applicationId: String(match.applicationId), name: String(match.name || ""), by: viaRegistrant ? "registrant ID" : "registered email" } : null,
        };
      });
      const joined = items.filter(item => item.event === "meeting.participant_joined");
      return {
        series: shapeSeries(row), total: items.length,
        summary: {
          joins: joined.length,
          byRegistrant: joined.filter(item => item.match?.by === "registrant ID").length,
          byEmail: joined.filter(item => item.match?.by === "registered email").length,
          unmatched: joined.filter(item => !item.match).length,
          withRegistrantId: joined.filter(item => item.has.registrantId).length,
          withEmail: joined.filter(item => item.has.email).length,
        },
        items,
      };
    }
    throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
  }

  return {
    initialize,
    supports: (method: string) => method.startsWith("attendance."),
    execute,
    ingest,
    syncAll,
    /** Background pass (every minute): webhook events, sessions, recovery and due syncs. */
    tick: records.tick,
    records,
    enabled: Boolean(zoom),
  };
}
