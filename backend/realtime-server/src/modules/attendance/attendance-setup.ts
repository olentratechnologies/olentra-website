import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { createSecretBox, type SecretBox } from "../../shared/secret-box";
import { isAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { ZoomError, type ZoomClient, type ZoomMeeting } from "../zoom/zoom-client";
import { JOIN_EVENTS, maskEmail, participantFields, webhookDedupeKey } from "../zoom/zoom-webhook";
import { createAttendanceRecords } from "./attendance-records";
import { createTeamStandups } from "./team-standups";
import { createStandupInvites } from "./standup-invites";
import { coversDate, localDate } from "./attendance-calculator";
import { dataScope } from "../../shared/test-scope";
import { batchParam } from "../programs/batches";
export { coversDate };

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
/** Zoom allows 3 registration requests per person per meeting per day; automatic runs use at most 2. */
const MAX_REGISTER_ATTEMPTS_PER_DAY = 2;
/** An admin re-registering named interns may use Zoom's full daily allowance. */
const ZOOM_REGISTER_LIMIT_PER_DAY = 3;
const PARTICIPANT_EVENTS = [...JOIN_EVENTS, "meeting.participant_left", "meeting.participant_joined_waiting_room", "meeting.participant_left_waiting_room"];

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
type Logger = { info?: (message: string, data?: Record<string, unknown>) => void; warn: (message: string, data?: Record<string, unknown>) => void; error?: (message: string, data?: Record<string, unknown>) => void };
/** startOn/endOn: the internship dates from the accepted offer (YYYY-MM-DD), when known. */
export type AttendanceMember = { applicationId: string; name: string; email: string; batch: string; scheduleId: string; startOn: string | null; endOn: string | null; test?: boolean;
  /** Their current team, and whether that team has its own standup switched on. */
  teamId?: string | null; teamStandup?: boolean };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const civil = (value: unknown) => (typeof value === "string" && DAY.test(value) ? value : null);
export const windowKey = (member: Pick<AttendanceMember, "startOn" | "endOn">) => `${member.startOn || ""}..${member.endOn || ""}`;

export type MeetingDate = { id: string; date: string };
/** The meeting's upcoming occurrences as local dates (deleted ones left out). Exported for tests. */
export function meetingDates(meeting: ZoomMeeting, timezone: string, today: string): MeetingDate[] {
  return (meeting.occurrences || [])
    .filter(item => item.status !== "deleted" && item.occurrence_id && item.start_time)
    .map(item => ({ id: String(item.occurrence_id), date: localDate(item.start_time, timezone) }))
    .filter(item => item.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Where an intern's registration stands against their internship dates:
 * - "Ended" / "No meetings in dates": nothing to register (internship over, or no meeting falls in it);
 * - "Needs re-registration": registered, but for other dates (or another email) — redone only when an
 *   admin asks, because it emails the intern a new link and the old one stops working;
 * - otherwise Registered, Failed or Not registered. Exported for tests.
 */
export function registrationState(member: AttendanceMember, reg: Row | undefined, dates: MeetingDate[] | null, email: string, today: string) {
  const mine = dates ? dates.filter(item => coversDate(member, item.date)) : null;
  if (member.endOn && member.endOn < today) return { status: "Ended", occurrences: [] as MeetingDate[] };
  if (mine && !mine.length) return { status: "No meetings in dates", occurrences: mine };
  const occurrences = mine || [];
  if (reg?.status === "Registered") {
    const lastWanted = occurrences.at(-1)?.date || "";
    const stale = emailOf(reg.email) !== email || reg.windowKey !== windowKey(member) || (lastWanted && reg.coveredTo && lastWanted > reg.coveredTo);
    return { status: stale ? "Needs re-registration" : "Registered", occurrences };
  }
  return { status: reg?.status === "Failed" ? "Failed" : "Not registered", occurrences };
}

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
  return { title, description, zoomMeetingId, startTime, durationMinutes, timezone: "Asia/Kolkata", days: ATTENDANCE_DAYS.filter(day => days.includes(day)), eligibility: { batches: batches.sort(), schedules, skipTeamStandups: raw.skipTeamStandups !== false }, policy, active: input.active !== false };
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
  // Each intern is registered only for the meetings inside their internship dates.
  if (meeting.type === 8 && registrationType !== 3) issues.push("Registrants should register once and choose their dates, so each intern is registered only for their internship dates.");
  return { ready: issues.length === 0, fixable: meeting.type === 8 && issues.length > 0, issues };
}

export function createAttendanceSetup({ collection, transact, zoom, webhookConfigured, linkKey, logger, now, enqueueInvite }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  zoom: ZoomClient | null;
  webhookConfigured: boolean;
  linkKey: Buffer | null;
  logger?: Logger;
  /** Clock for tests. */
  now?: () => Date;
  /** Queues a standup calendar invite; without it none are sent. */
  enqueueInvite?: (payload: Record<string, string>, session: ClientSession) => Promise<unknown>;
}) {
  const series = collection("attendance_series"), registrations = collection("attendance_registrations"), events = collection("zoom_webhook_events");
  const memberships = collection("team_memberships"), teams = collection("teams"), accounts = collection("accounts");
  const applications = collection("applications"), offers = collection("offers"), interns = collection("interns"), audit = collection("staff_audit");
  const box: SecretBox | null = linkKey ? createSecretBox(linkKey) : null;
  const clock = now ?? (() => new Date());

  async function initialize() {
    // Meetings from before this was the default leave out teams with their own standup too, once;
    // whatever an admin chooses afterwards stays.
    await series.updateMany({ teamId: { $exists: false }, skipDefaulted: { $exists: false } }, { $set: { "eligibility.skipTeamStandups": true, skipDefaulted: true } });
    await Promise.all([
      records.initialize(),
      standups.initialize(),
      invites?.initialize(),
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
      offers.find({ status: "Accepted", ...(ids ? { applicationId: { $in: ids } } : {}) }, { projection: { applicationId: 1, startOn: 1, endOn: 1 } }).limit(50_000).toArray(),
      applications.find({ status: "Joined", ...(ids ? { _id: { $in: ids } } : {}) }, { projection: { _id: 1 } }).limit(50_000).toArray(),
    ]);
    const all = [...new Set([...accepted.map(row => String(row.applicationId)), ...joined.map(row => String(row._id))])];
    if (!all.length) return [];
    const [apps, internRows, teamRows, standups] = await Promise.all([
      applications.find({ _id: { $in: all } }, { projection: { name: 1, email: 1, schedule: 1, status: 1, batch: 1, test: 1 } }).toArray(),
      interns.find({ applicationId: { $in: all } }, { projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
      memberships.find({ _id: { $in: all } }, { projection: { teamId: 1 } }).toArray(),
      series.find({ teamId: { $exists: true }, active: true }, { projection: { teamId: 1 } }).toArray(),
    ]);
    const teamBy = new Map(teamRows.map(row => [String(row._id), String(row.teamId)])), withStandup = new Set(standups.map(row => String(row.teamId)));
    const internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
    const offerBy = new Map(accepted.map(row => [String(row.applicationId), row]));
    return apps.flatMap(app => {
      const applicationId = String(app._id), intern = internBy.get(applicationId), offer = offerBy.get(applicationId);
      if (!app.email || CLOSED_APPLICATION.includes(String(app.status)) || ["Dropped", "Completed"].includes(String(intern?.status))) return [];
      return [{ applicationId, name: String(app.name || ""), email: emailOf(app.email), batch: text(intern?.batch) || text(app.batch), scheduleId: String(app.schedule || ""), startOn: civil(offer?.startOn), endOn: civil(offer?.endOn), test: app.test === true, teamId: teamBy.get(applicationId) || null, teamStandup: withStandup.has(teamBy.get(applicationId) || "") }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  // A test meeting is for test accounts only; every other meeting for real interns only.
  // A team standup is for that team's current members, whatever their batch. A batch meeting can
  // leave out interns whose team has its own standup, so nobody is expected at both.
  const eligibleFor = (row: Row, member: AttendanceMember) => {
    const batches: string[] = row.eligibility?.batches || [], schedules: string[] = row.eligibility?.schedules || [];
    if ((row.audience === "test") !== Boolean(member.test)) return false;
    // An archived team's Zoom meeting is deleted; if it's restored, a new one comes first.
    if (row.teamId) return !row.zoomDeletedAt && member.teamId === row.teamId;
    return !(row.eligibility?.skipTeamStandups && member.teamStandup) && (!batches.length || batches.includes(member.batch)) && (!schedules.length || schedules.includes(member.scheduleId));
  };

  const regId = (seriesId: string, applicationId: string) => `ATR-${seriesId}-${applicationId}`;
  const shapeSeries = (row: Row) => ({
    id: row._id, title: row.title, description: row.description || "", zoomMeetingId: row.zoomMeetingId, startTime: row.startTime, durationMinutes: row.durationMinutes,
    timezone: row.timezone, days: row.days || [], eligibility: row.eligibility || { batches: [], schedules: [] }, policy: row.policy, active: Boolean(row.active),
    zoomCheck: row.zoomCheck || null, lastRegistrationSync: row.lastRegistrationSync || null, updatedAt: iso(row.updatedAt), updatedBy: row.updatedBy || "",
    autoDecisions: Boolean(row.autoDecisions), autoDecisionsChangedAt: row.autoDecisionsChangedAt || null, autoDecisionsChangedBy: row.autoDecisionsChangedBy || null,
    activeChangedAt: row.activeChangedAt || null, activeChangedBy: row.activeChangedBy || null,
    audience: row.audience === "test" ? "test" : "real", teamId: row.teamId || null, managed: row.managed === true, autoDecisionsHold: row.autoDecisionsHold || null,
  });
  function requireZoom() {
    if (!zoom) throw new DomainError("SERVICE_UNAVAILABLE", "Zoom isn't connected. Set ZOOM_ENABLED=on with ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET on the server.");
    return zoom;
  }
  const zoomMessage = (error: unknown) => (error instanceof ZoomError ? error.message : "Zoom request failed.");

  /** The email an intern registers with: an admin-approved Zoom email, or their application email. */
  const desiredEmail = (member: AttendanceMember, reg: Row | undefined) => emailOf(reg?.emailOverride) || member.email;

  /** The meeting's upcoming dates from Zoom, kept on the series so lists can show them without calling Zoom. */
  async function loadMeetingDates(row: Row, client: ZoomClient, now: Date) {
    const meeting = await client.getMeeting(row.zoomMeetingId);
    const readiness = meetingReadiness(meeting);
    const dates = meetingDates(meeting, row.timezone, localDate(now, row.timezone));
    await series.updateOne({ _id: row._id }, { $set: { meetingDates: dates, meetingDatesAt: now.toISOString() } });
    return { meeting, readiness, dates };
  }

  /**
   * Registers eligible interns for the meetings inside their internship dates (from their accepted
   * offer). New interns and failed ones are registered automatically. Someone already registered for
   * other dates (or with another email) is only re-registered when an admin asks for them by name
   * (`update`): that removes the old registration (its link stops working) and Zoom emails the new
   * one. Never more than two tries a day automatically, three on an admin's request (Zoom's limit).
   */
  async function syncRegistrations(row: Row, { applicationIds, update = false, now = clock() }: { applicationIds?: string[]; update?: boolean; now?: Date } = {}) {
    const client = requireZoom();
    if (!box) throw new DomainError("SERVICE_UNAVAILABLE", "Set ATTENDANCE_LINK_KEY (a 32-byte key) on the server so join links can be stored encrypted.");
    let loaded: Awaited<ReturnType<typeof loadMeetingDates>>;
    try { loaded = await loadMeetingDates(row, client, now); } catch (error) { throw new DomainError("SERVICE_UNAVAILABLE", zoomMessage(error)); }
    if (!loaded.readiness.ready) throw new DomainError("CONFLICT", `The Zoom meeting isn't ready for per-intern dates: ${loaded.readiness.issues[0]} Use “Check Zoom meeting” to fix it.`);
    const today = localDate(now, row.timezone);
    const everyone = (await members(applicationIds)).filter(member => eligibleFor(row, member));
    const existing = await registrations.find({ seriesId: row._id, ...(applicationIds ? { applicationId: { $in: applicationIds } } : {}) }).toArray();
    const regBy = new Map(existing.map(reg => [String(reg.applicationId), reg]));
    const dayAgo = now.getTime() - 86_400_000, limit = update && applicationIds ? ZOOM_REGISTER_LIMIT_PER_DAY : MAX_REGISTER_ATTEMPTS_PER_DAY;
    const result = { registered: 0, updated: 0, alreadyRegistered: 0, needsUpdate: 0, ended: 0, noMeetings: 0, failed: 0, waiting: 0, errors: [] as { applicationId: string; message: string }[] };
    const due: { member: AttendanceMember; occurrences: MeetingDate[]; redo: boolean }[] = [];
    for (const member of everyone) {
      const reg = regBy.get(member.applicationId);
      const state = registrationState(member, reg, loaded.dates, desiredEmail(member, reg), today);
      if (state.status === "Registered") { result.alreadyRegistered++; continue; }
      if (state.status === "Ended") { result.ended++; continue; }
      if (state.status === "No meetings in dates") { result.noMeetings++; continue; }
      if (state.status === "Needs re-registration" && !update) { result.needsUpdate++; continue; }
      const recent = (reg?.attemptLog || []).filter((at: string) => Date.parse(at) > dayAgo).length;
      if (recent >= limit) { result.waiting++; continue; }
      due.push({ member, occurrences: state.occurrences, redo: state.status === "Needs re-registration" });
    }
    if (!due.length) return result;
    // Existing Zoom registrations for these emails (made by hand, or before dates were used) are replaced.
    let known = new Map<string, { id: string }>();
    try {
      known = new Map((await client.listRegistrants(row.zoomMeetingId)).map(registrant => [emailOf(registrant.email), registrant]));
    } catch (error) {
      throw new DomainError("SERVICE_UNAVAILABLE", zoomMessage(error));
    }
    for (const { member, occurrences, redo } of due) {
      const reg = regBy.get(member.applicationId), email = desiredEmail(member, reg), nowIso = new Date().toISOString();
      const _id = regId(row._id, member.applicationId);
      const base = { seriesId: row._id, applicationId: member.applicationId, name: member.name, updatedAt: nowIso };
      try {
        await registrations.updateOne({ _id }, { $set: base, $setOnInsert: { status: "Not registered", email } }, { upsert: true });
        // Remove the old registration first: date by date for the dates it covered (all upcoming dates when unknown).
        const oldDates: string[] = Array.isArray(reg?.occurrenceIds) && reg!.occurrenceIds.length ? reg!.occurrenceIds : loaded.dates.map(item => item.id);
        for (const old of new Set([reg?.registrantId, known.get(email)?.id].filter(Boolean) as string[])) await client.deleteRegistrant(row.zoomMeetingId, old, oldDates);
        if (reg?.registrantId) await registrations.updateOne({ _id }, { $set: { status: "Not registered", registrantId: null, joinUrl: null, email } });
        // Count the attempt right before Zoom's add call, so failures count towards Zoom's daily limit too.
        await registrations.updateOne({ _id }, { $set: { attemptLog: [...(reg?.attemptLog || []).filter((at: string) => Date.parse(at) > dayAgo), nowIso] } });
        const created = await client.addRegistrant(row.zoomMeetingId, { email, ...registrantName(member.name) }, occurrences.map(item => item.id));
        if (!created?.registrant_id || !created.join_url) throw new ZoomError("Zoom didn't return a registrant ID and join link.", 200);
        await registrations.updateOne({ _id }, { $set: {
          ...base, email, registrantId: created.registrant_id, joinUrl: box.seal(created.join_url), status: "Registered", lastError: null, registeredAt: nowIso,
          windowKey: windowKey(member), startOn: member.startOn, endOn: member.endOn,
          coveredFrom: occurrences[0]?.date || null, coveredTo: occurrences.at(-1)?.date || null, occurrenceCount: occurrences.length, occurrenceIds: occurrences.map(item => item.id),
        } }, { upsert: true });
        if (redo) result.updated++; else result.registered++;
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

  /**
   * Before a test account is deleted: removes its Zoom registrations (date by date) so the link
   * stops working. Returns a note for each one Zoom couldn't remove.
   */
  async function removeIntern(applicationId: string) {
    const notes: string[] = [];
    for (const reg of await registrations.find({ applicationId }).toArray()) {
      if (!reg.registrantId) continue;
      const row = await series.findOne({ _id: reg.seriesId });
      if (!row || !zoom) continue;
      const dates: string[] = Array.isArray(reg.occurrenceIds) && reg.occurrenceIds.length ? reg.occurrenceIds : (row.meetingDates || []).map((item: MeetingDate) => item.id);
      try { await zoom.deleteRegistrant(row.zoomMeetingId, String(reg.registrantId), dates); }
      catch (error) { notes.push(`Zoom registration for “${row.title}” couldn't be removed: ${zoomMessage(error)}`); }
    }
    return notes;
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
  async function syncAll(now = clock()) {
    if (!zoom || !box) return { series: 0 };
    let count = 0;
    for (const row of await series.find({ active: true }).toArray()) {
      if (row.zoomDeletedAt) continue;
      try {
        if (row.teamId) await registerTeam(await standups.refresh(row, now).catch(error => {
          logger?.warn("Refreshing a team's standup failed", { seriesId: row._id, message: (error as Error).message });
          return row;
        }), now);
        else {
          const result = await syncRegistrations(row, { now });
          await series.updateOne({ _id: row._id }, { $set: { lastRegistrationSync: { at: now.toISOString(), by: "automatic", ...summary(result) } } });
        }
        count++;
      } catch (error) {
        logger?.warn("Zoom registration sync failed", { seriesId: row._id, message: (error as Error).message });
      }
    }
    return { series: count };
  }
  const summary = (result: Awaited<ReturnType<typeof syncRegistrations>>) => ({ registered: result.registered, updated: result.updated, alreadyRegistered: result.alreadyRegistered, needsUpdate: result.needsUpdate, ended: result.ended, noMeetings: result.noMeetings, failed: result.failed, waiting: result.waiting });

  /**
   * Registers a team standup's members. People who left the team lose their registration, so their
   * old link stops working. After the meeting's time changes in Zoom, everyone is registered again.
   */
  async function registerTeam(row: Row, now = clock()) {
    const current = new Set((await memberships.find({ teamId: row.teamId }, { projection: { _id: 1 } }).toArray()).map(item => String(item._id)));
    for (const reg of await registrations.find({ seriesId: row._id, status: "Registered" }).toArray()) {
      if (current.has(String(reg.applicationId)) || !reg.registrantId) continue;
      try {
        await requireZoom().deleteRegistrant(row.zoomMeetingId, String(reg.registrantId), Array.isArray(reg.occurrenceIds) ? reg.occurrenceIds : []);
        await registrations.updateOne({ _id: reg._id }, { $set: { status: "Not registered", registrantId: null, joinUrl: null, windowKey: null, updatedAt: now.toISOString() } });
      } catch (error) {
        logger?.warn("Removing a former team member's Zoom registration failed", { seriesId: row._id, applicationId: reg.applicationId, message: zoomMessage(error) });
      }
    }
    if (!current.size) return;
    if (row.reregister) await registrations.updateMany({ seriesId: row._id, status: "Registered" }, { $set: { windowKey: "changed" } });
    let result: Awaited<ReturnType<typeof syncRegistrations>>;
    try { result = await syncRegistrations(row, row.reregister ? { applicationIds: [...current], update: true, now } : { now }); } catch (error) {
      // Nobody could be registered (Zoom refused the meeting): its mentor sees why.
      await series.updateOne({ _id: row._id }, { $set: { registrationError: (error as Error).message } });
      throw error;
    }
    await series.updateOne({ _id: row._id }, { $set: { lastRegistrationSync: { at: now.toISOString(), by: "automatic", ...summary(result) } }, $unset: { reregister: "", registrationError: "" } });
    await mentorLink(row._id, { renew: Boolean(row.reregister), now });
  }

  /**
   * The mentor's own link to a standup the portal runs: they're registered like a member, for every
   * date, and recognised as staff by it. A new mentor gets a new link and the old one stops working.
   */
  async function mentorLink(seriesId: string, { renew = false, now = clock() }: { renew?: boolean; now?: Date } = {}) {
    const row = await series.findOne({ _id: seriesId });
    if (!row?.managed || row.zoomDeletedAt || !zoom || !box) return;
    const team = await teams.findOne({ _id: String(row.teamId) }, { projection: { mentorId: 1 } });
    const mentor = team?.mentorId ? await accounts.findOne({ _id: String(team.mentorId), role: "company", disabled: { $ne: true } }, { projection: { name: 1, email: 1 } }) : null;
    const old = row.mentorLink, email = emailOf(mentor?.email), same = Boolean(old && mentor && old.mentorId === mentor._id && old.email === email);
    if (same && !renew && old.joinUrl) return;
    const recent = same ? (old.attemptLog || []).filter((at: string) => Date.parse(at) > now.getTime() - 86_400_000) : [];
    if (recent.length >= ZOOM_REGISTER_LIMIT_PER_DAY) return;
    if (old?.registrantId) await zoom.deleteRegistrant(row.zoomMeetingId, String(old.registrantId), old.occurrenceIds || []).catch(error => logger?.warn("Removing a mentor's old Zoom link failed", { seriesId, message: zoomMessage(error) }));
    if (!mentor || !email) { if (old) await series.updateOne({ _id: seriesId }, { $set: { mentorLink: null } }); return; }
    const dates: MeetingDate[] = row.meetingDates?.length ? row.meetingDates : (await loadMeetingDates(row, zoom, now)).dates;
    const occurrenceIds = dates.filter(item => item.date >= localDate(now, row.timezone)).map(item => item.id), base = { mentorId: mentor._id, email, attemptLog: [...recent, now.toISOString()] };
    try {
      const created = await zoom.addRegistrant(row.zoomMeetingId, { email, ...registrantName(String(mentor.name || "Mentor")) }, occurrenceIds);
      if (!created?.registrant_id || !created.join_url) throw new ZoomError("Zoom didn't return a registrant ID and join link.", 200);
      await series.updateOne({ _id: seriesId }, { $set: { mentorLink: { ...base, registrantId: created.registrant_id, joinUrl: box.seal(created.join_url), occurrenceIds } }, $addToSet: { staffRegistrantIds: created.registrant_id } } as any);
    } catch (error) {
      await series.updateOne({ _id: seriesId }, { $set: { mentorLink: { ...base, registrantId: null, joinUrl: null, error: zoomMessage(error) } } });
      logger?.warn("Giving a mentor their standup link failed", { seriesId, message: zoomMessage(error) });
    }
  }

  // Sessions, records, the sync and the intern's view (part two).
  const records = createAttendanceRecords({
    collection, transact, zoom, box, members, eligibleFor, logger, now,
    ensureRegistered: (row, applicationId) => syncRegistrations(row, { applicationIds: [applicationId] }),
  });
  const standups = createTeamStandups({
    collection, transact, zoom, linksReady: Boolean(box), records, members, shapeSeries, now: clock, logger,
    openLink: sealed => box!.open(sealed), mentorLink: seriesId => mentorLink(seriesId),
    // In the background: Zoom takes a few calls per person. The hourly run finishes it if this stops.
    register: seriesId => void (async () => {
      const row = await series.findOne({ _id: seriesId, active: true });
      if (row) await registerTeam(row);
    })().catch(error => logger?.warn("Registering a team for its standup failed", { seriesId, message: (error as Error).message })),
  });

  const invites = enqueueInvite ? createStandupInvites({ collection, transact, enqueue: enqueueInvite, members, now: clock }) : null;

  /** Standups to set up, the attendance pass, then calendar invites; a problem with one never holds up the others. */
  async function tick(at = clock()) {
    await standups.maintain(at).catch(error => logger?.warn("Setting up standups failed", { message: (error as Error).message }));
    const result = await records.tick(at);
    await invites?.sync(at).catch(error => logger?.warn("Standup calendar invites failed", { message: (error as Error).message }));
    return result;
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    if (records.supports(method)) return records.execute(method, p, actor, key);
    // Team standups: the team's own mentor as well as admins (checked there, per team).
    if (standups.supports(method)) return standups.execute(method, p, actor, key);
    if (!actor || !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required for attendance.");
    const nowIso = new Date().toISOString();
    const find = async (session?: ClientSession) => {
      const row = await series.findOne({ _id: text(p.id) }, session ? { session } : {});
      if (!row) throw new DomainError("NOT_FOUND", "Meeting not found.");
      return row;
    };

    if (method === "attendance.setup") {
      // Real meetings normally; test meetings only in Test mode.
      const testView = dataScope(p, actor) === "test";
      const [allRows, people, eventCount, lastEvent, teamRows, standupHost] = await Promise.all([
        series.find({}).sort({ createdAt: 1 }).toArray(), members(), events.countDocuments({}),
        events.findOne({}, { sort: { receivedAt: -1 }, projection: { receivedAt: 1, event: 1 } }), standups.overview(dataScope(p, actor)), standups.hostChoice(),
      ]);
      const rows = allRows.filter(row => (row.audience === "test") === testView);
      const everyone = people.filter(member => Boolean(member.test) === testView);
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
        teams: teamRows, standupHost,
        batches: [...new Set(everyone.map(member => member.batch).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      };
    }
    if (method === "attendance.series.save") {
      const values = validateSeries(p);
      // One Zoom meeting belongs to one attendance meeting, so real and test joins never mix.
      const sameMeeting = await series.findOne({ zoomMeetingId: values.zoomMeetingId, ...(text(p.id) ? { _id: { $ne: text(p.id) } } : {}) }, { projection: { title: 1 } });
      if (sameMeeting) throw new DomainError("CONFLICT", `This Zoom meeting is already used by “${sameMeeting.title}”. Use a separate Zoom meeting.`);
      // Turning meetings on or off here works like the meetings switch (today's meeting, paused days).
      const before = text(p.id) ? await find() : null;
      if (before?.teamId) throw new DomainError("CONFLICT", "Change a team's standup from the team's Standup tab.");
      const switched = Boolean(before) && Boolean(before!.active) !== values.active;
      const saved = await transact(key, actor, { method, params: p }, async session => {
        if (text(p.id)) {
          const row = await find(session);
          const changedMeeting = row.zoomMeetingId !== values.zoomMeetingId;
          await series.updateOne({ _id: row._id }, { $set: { ...values, active: Boolean(row.active), ...(changedMeeting ? { zoomCheck: null } : {}), updatedAt: nowIso, updatedBy: actor.name } }, { session });
          await auditDecision(audit, session, actor, "attendance.seriesSaved", row._id, { title: values.title, zoomMeetingId: values.zoomMeetingId });
          if (switched) await auditDecision(audit, session, actor, values.active ? "attendance.meetingsOn" : "attendance.meetingsOff", row._id, { title: values.title });
          return shapeSeries({ ...row, ...values, active: Boolean(row.active), updatedAt: nowIso, updatedBy: actor.name });
        }
        // A meeting added in Test mode is a test meeting: test accounts only.
        const row: Row = { _id: `ATS-${randomUUID()}`, ...values, ...(dataScope(p, actor) === "test" ? { audience: "test" } : {}), skipDefaulted: true, createdAt: nowIso, createdBy: actor.name, updatedAt: nowIso, updatedBy: actor.name };
        await series.insertOne(row, { session });
        await auditDecision(audit, session, actor, "attendance.seriesCreated", row._id, { title: values.title, zoomMeetingId: values.zoomMeetingId });
        return shapeSeries(row);
      });
      if (!switched) return saved;
      await records.switchMeetings(before!, values.active, actor.name);
      return shapeSeries((await series.findOne({ _id: before!._id }))!);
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
      await series.updateOne({ _id: row._id }, { $set: { zoomCheck, meetingDates: meetingDates(meeting, row.timezone, localDate(clock(), row.timezone)), meetingDatesAt: nowIso } });
      return zoomCheck;
    }
    if (method === "attendance.series.enableRegistration") {
      const row = await find();
      const client = requireZoom();
      const meeting = await client.getMeeting(row.zoomMeetingId).catch(error => { throw new DomainError("SERVICE_UNAVAILABLE", zoomMessage(error)); });
      if (meeting.type !== 8) throw new DomainError("CONFLICT", meetingReadiness(meeting).issues[0] || "The meeting must be recurring with a fixed time.");
      const modeChanges = meeting.settings?.registration_type !== 3;
      try {
        await client.updateMeeting(row.zoomMeetingId, { settings: { approval_type: 0, registration_type: 3 } });
      } catch (error) { throw new DomainError("SERVICE_UNAVAILABLE", zoomMessage(error)); }
      // Changing how registrants choose dates makes Zoom delete every registration of the meeting:
      // record that, so everyone is registered again (each gets a new email and link).
      const removed = modeChanges ? (await registrations.updateMany({ seriesId: row._id, status: "Registered" }, { $set: { status: "Not registered", registrantId: null, joinUrl: null, lastError: "Zoom removed this registration when the meeting switched to per-intern dates.", updatedAt: nowIso } })).modifiedCount : 0;
      await transact(key, actor, { method, params: p }, async session => auditDecision(audit, session, actor, "attendance.registrationEnabled", row._id, { zoomMeetingId: row.zoomMeetingId, registrationsRemoved: removed }));
      return { enabled: true, registrationsRemoved: removed };
    }
    if (method === "attendance.registrations") {
      const row = await find();
      const schedule = p.schedule === "full_time" || p.schedule === "part_time" ? p.schedule : null, batch = batchParam(p.batch);
      const everyone = (await members()).filter(member => eligibleFor(row, member) && (!schedule || member.scheduleId === schedule) && (!batch || member.batch === batch));
      const regs = await registrations.find({ seriesId: row._id }, { projection: { joinUrl: 0, attemptLog: 0 } }).toArray();
      const regBy = new Map(regs.map(reg => [String(reg.applicationId), reg]));
      const today = localDate(clock(), row.timezone);
      // Meeting dates as of the last check with Zoom (kept on the series), so this list never calls Zoom.
      const dates: MeetingDate[] | null = Array.isArray(row.meetingDates) ? row.meetingDates.filter((item: MeetingDate) => item.date >= today) : null;
      const items = everyone.map(member => {
        const reg = regBy.get(member.applicationId);
        const email = desiredEmail(member, reg);
        const state = registrationState(member, reg, dates, email, today);
        return {
          ...member, zoomEmail: email, emailOverride: emailOf(reg?.emailOverride) || null, status: state.status,
          meetings: dates ? state.occurrences.length : null, firstMeeting: state.occurrences[0]?.date || null, lastMeeting: state.occurrences.at(-1)?.date || null,
          registeredFor: reg?.status === "Registered" ? (reg.windowKey ? { from: reg.coveredFrom || null, to: reg.coveredTo || null, count: reg.occurrenceCount ?? null } : "all") : null,
          registrantId: reg?.registrantId ? `…${String(reg.registrantId).slice(-6)}` : null, registeredAt: iso(reg?.registeredAt) || null, lastError: reg?.lastError || null,
        };
      });
      const counts: Record<string, number> = {};
      for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1;
      return { series: shapeSeries(row), total: items.length, counts, items };
    }
    if (method === "attendance.registrations.sync") {
      const row = await find();
      const ids = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : undefined;
      if (ids && (!ids.length || ids.length > 1000)) throw new DomainError("INVALID_REQUEST", "Choose who to register.");
      // Re-registering (new email and link for someone already registered) only for interns named here.
      const update = p.update === true;
      if (update && !ids) throw new DomainError("INVALID_REQUEST", "Choose which interns to re-register.");
      const result = await syncRegistrations(row, { applicationIds: ids, update });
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
      const joined = items.filter(item => JOIN_EVENTS.includes(item.event));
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
    removeIntern,
    /** Background pass (every minute): webhook events, sessions, recovery, due syncs and standup calendar invites. */
    tick,
    inviteEmail: async (payload: Record<string, string | undefined>, attendanceUrl: string) => invites ? invites.email(payload, attendanceUrl) : null,
    records,
    /** Plans standups inside another module's transaction (building teams). */
    planStandups: standups.planMany,
    enabled: Boolean(zoom),
  };
}
