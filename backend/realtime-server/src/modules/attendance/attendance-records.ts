import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import type { SecretBox } from "../../shared/secret-box";
import { isAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { ZoomError, type ZoomClient } from "../zoom/zoom-client";
import { JOIN_EVENTS, LEAVE_EVENT, maskEmail } from "../zoom/zoom-webhook";
import { dataScope } from "../../shared/test-scope";
import { batchParam } from "../programs/batches";
import {
  ATTENDANCE_PERCENT_RULE, CORRECTABLE_STATUSES, addDays, attendanceWindow, coversDate, calculateAttendance, effectiveStatus, isDate, localDate,
  summarizeAttendance, weekdayOf, zonedTime, type AttendanceMetrics, type AttendanceStatus,
} from "./attendance-calculator";
import {
  buildIdentityIndex, nameSuggestions, reportRows, resolveIdentity, sharedLinkSuspected, webhookRows, type ParticipantRow, type Resolution,
} from "./attendance-identity";
import type { AttendanceMember } from "./attendance-setup";
import { CLOSE_AFTER_MINUTES, JOIN_EARLY_MINUTES } from "./standup-scheduler";

/**
 * Zoom attendance, part two: meeting sessions, live (provisional) attendance, the final sync after
 * each meeting, records, corrections, reports, and the intern's own view.
 *
 * - A session is one day's occurrence of a meeting series (`ATSN-{series}-{date}`). Each Zoom
 *   meeting instance (UUID) belongs to exactly one session (`attendance_instances`, keyed by UUID),
 *   so a host who restarts the meeting still gives one attendance result per day.
 * - Expected attendees are snapshotted when the session is created (2 hours before) and topped up
 *   when it starts; after that the list never changes, so later joiners and leavers don't rewrite
 *   history.
 * - Webhook events are processed in the background and give a live, provisional view. The result
 *   is only final after a successful sync of Zoom's participant list, retried at 2, 5, 10, 20, 30,
 *   60, 120 and 180 minutes after the meeting; then the session needs an admin's review. A failed
 *   or incomplete sync never marks anyone absent.
 * - Admin corrections (with a reason, audited) are never overwritten by a later sync.
 * - Standups the portal runs (`openRoom`) have no host. Someone can join early, leave and so end the
 *   Zoom meeting before the standup begins, so nothing is final until the scheduled end. All of them
 *   share one Zoom account that runs one meeting at a time, so links are given out from 5 minutes
 *   before, a room still open 10 minutes after its end is closed, and so is one opened too early
 *   when another meeting needs the account.
 */
export const SYNC_DELAYS_MINUTES = [2, 5, 10, 20, 30, 60, 120, 180];
const MINUTE = 60_000;
const PLAN_AHEAD_MS = 2 * 60 * MINUTE;
const LOOKBACK_DAYS = 2;
const RECOVERY_AFTER_MS = 30 * MINUTE;
const RECOVERY_EVERY_MS = 30 * MINUTE;
const GIVE_UP_AFTER_MS = 3 * 60 * MINUTE;
const SYNC_LEASE_MS = 5 * MINUTE;
const EVENT_ATTEMPTS = 5;
const CLOSE_RETRY_MS = 5 * MINUTE;
const PARTICIPANT_EVENTS = [...JOIN_EVENTS, LEAVE_EVENT];
const MEETING_EVENTS = new Set(["meeting.started", "meeting.ended", ...PARTICIPANT_EVENTS, "meeting.participant_joined_waiting_room", "meeting.participant_left_waiting_room"]);
/** A meeting started this far outside its scheduled time is not that day's stand-up (a test, an extra call). */
const OUTSIDE_HOURS_MS = 60 * MINUTE;
const SCHEDULES = ["full_time", "part_time"];
/** Series are kept in India time; reports default to the last 30 days there. */
const DEFAULT_TIMEZONE = "Asia/Kolkata";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
type Logger = { info?: (message: string, data?: Record<string, unknown>) => void; warn: (message: string, data?: Record<string, unknown>) => void; error?: (message: string, data?: Record<string, unknown>) => void };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const iso = (ms: number) => new Date(ms).toISOString();
const parse = (value: unknown) => { const at = typeof value === "string" ? Date.parse(value) : value instanceof Date ? value.getTime() : NaN; return Number.isFinite(at) ? at : null; };
const lower = (value: unknown) => text(value).toLowerCase();
export const sessionIdOf = (seriesId: string, date: string) => `ATSN-${seriesId}-${date}`;
export const recordIdOf = (sessionId: string, applicationId: string) => `ATRC-${sessionId}-${applicationId}`;

/** Zoom says the participant list isn't ready yet; try again later rather than finalize. */
class NotReady extends Error {}

export function createAttendanceRecords({ collection, transact, zoom, box, members, eligibleFor, ensureRegistered, logger, now = () => new Date() }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  zoom: ZoomClient | null;
  box: SecretBox | null;
  members: (ids?: string[]) => Promise<AttendanceMember[]>;
  eligibleFor: (series: Row, member: AttendanceMember) => boolean;
  /** Registers one intern for a series if they aren't yet (used when they ask for their join link). */
  ensureRegistered: (series: Row, applicationId: string) => Promise<unknown>;
  logger?: Logger;
  now?: () => Date;
}) {
  const series = collection("attendance_series"), registrations = collection("attendance_registrations"), events = collection("zoom_webhook_events");
  const sessions = collection("attendance_sessions"), instances = collection("attendance_instances"), intervals = collection("attendance_intervals");
  const records = collection("attendance_records"), resolutions = collection("attendance_resolutions"), accounts = collection("accounts"), audit = collection("staff_audit");

  async function initialize() {
    await Promise.all([
      sessions.createIndex({ seriesId: 1, date: -1 }),
      sessions.createIndex({ syncStatus: 1, nextSyncAt: 1 }),
      sessions.createIndex({ status: 1, scheduledEndAt: 1 }),
      instances.createIndex({ sessionId: 1 }),
      intervals.createIndex({ sessionId: 1 }),
      records.createIndex({ sessionId: 1 }),
      records.createIndex({ applicationId: 1, date: -1 }),
      records.createIndex({ seriesId: 1, date: -1 }),
      records.createIndex({ date: -1 }),
      resolutions.createIndex({ sessionId: 1 }),
      events.createIndex({ meetingUuid: 1, event: 1 }),
    ]);
  }

  // ---------------------------------------------------------------------------------------------
  // Sessions and expected attendees
  // ---------------------------------------------------------------------------------------------

  /**
   * The session for a series on a local date, created (with its expected-attendee snapshot) if
   * missing. A session first seen through Zoom (`startedAt`) counts only if that meeting began
   * near the scheduled time on a scheduled day; one started hours away from it (someone trying
   * their link in the afternoon) is kept but doesn't count for anyone.
   */
  async function ensureSession(row: Row, date: string, startedAt?: number | null) {
    const _id = sessionIdOf(row._id, date);
    const existing = await sessions.findOne({ _id });
    if (existing) return existing;
    const start = zonedTime(date, row.startTime, row.timezone), nowIso = now().toISOString();
    const end = start + row.durationMinutes * MINUTE;
    const scheduledDay = (row.days || []).includes(weekdayOf(date));
    const outsideHours = startedAt != null && (startedAt < start - OUTSIDE_HOURS_MS || startedAt > end + OUTSIDE_HOURS_MS);
    const scheduled = scheduledDay && !outsideHours;
    const doc: Row = {
      _id, seriesId: row._id, date, title: row.title, zoomMeetingId: row.zoomMeetingId, timezone: row.timezone, startTime: row.startTime, durationMinutes: row.durationMinutes,
      scheduledStartAt: iso(start), scheduledEndAt: iso(start + row.durationMinutes * MINUTE),
      // The policy is copied so later edits never change this day's result.
      policy: { ...row.policy, required: Boolean(row.policy?.required) && scheduled }, scheduled,
      unscheduledReason: scheduled ? null : !scheduledDay ? "day" : "time", openRoom: row.managed === true,
      status: "Scheduled", cancel: null, actualStartAt: null, actualEndAt: null,
      syncStatus: "Pending", syncAttempts: 0, syncBaseAt: null, nextSyncAt: null, syncLeaseUntil: null, lastSyncAt: null, syncMessage: null, syncLog: [],
      counts: null, unresolvedCount: 0, createdAt: nowIso, updatedAt: nowIso,
    };
    try { await sessions.insertOne(doc); } catch (error: any) {
      if (error?.code !== 11000) throw error;
      return (await sessions.findOne({ _id }))!;
    }
    await snapshotExpected(doc);
    return doc;
  }

  /**
   * Adds everyone eligible on that day (inside their internship dates) to the session's expected
   * list. Once locked (meeting started), it never changes.
   */
  async function snapshotExpected(session: Row, lock = false) {
    if (session.snapshotLockedAt) return;
    const row = await series.findOne({ _id: session.seriesId });
    const people = row ? (await members()).filter(member => eligibleFor(row, member) && coversDate(member, session.date)) : [];
    const nowIso = now().toISOString();
    for (const member of people) {
      await records.updateOne({ _id: recordIdOf(session._id, member.applicationId) }, {
        $setOnInsert: {
          sessionId: session._id, seriesId: session.seriesId, date: session.date, applicationId: member.applicationId,
          member: { name: member.name, email: member.email, batch: member.batch, scheduleId: member.scheduleId, startOn: member.startOn, endOn: member.endOn },
          expected: true, required: Boolean(session.policy?.required), metrics: null, calculatedStatus: null, effectiveStatus: session.status === "Cancelled" ? "Cancelled" : "Pending",
          override: null, corrections: [], flags: [], matchedBy: [], createdAt: nowIso, updatedAt: nowIso,
        },
      }, { upsert: true });
    }
    // Teams change: someone who left the team (or whose new team has its own standup) since the list
    // was made isn't expected today. Only on the day itself, while the team list is still that day's.
    if (lock && row && (row.teamId || row.eligibility?.skipTeamStandups) && session.date === localDate(now(), session.timezone)) {
      await records.deleteMany({ sessionId: session._id, applicationId: { $nin: people.map(member => member.applicationId) }, override: null });
    }
    if (lock) await sessions.updateOne({ _id: session._id }, { $set: { snapshotLockedAt: nowIso } });
  }

  /** The session a Zoom meeting instance belongs to (by its UUID), filed under its local start date. */
  async function sessionForInstance(row: Row, uuid: string, at: string) {
    const known = await instances.findOne({ _id: uuid });
    if (known) {
      const session = await sessions.findOne({ _id: known.sessionId });
      if (session) return session;
    }
    const startedMs = parse(at) ?? now().getTime();
    const date = localDate(startedMs, row.timezone);
    const session = await ensureSession(row, date, startedMs);
    await instances.updateOne({ _id: uuid }, { $setOnInsert: { sessionId: session._id, seriesId: row._id, startedAt: null, endedAt: null, createdAt: now().toISOString() } }, { upsert: true });
    return session;
  }

  // ---------------------------------------------------------------------------------------------
  // Webhook events (stored by the webhook route, applied here in the background)
  // ---------------------------------------------------------------------------------------------

  async function applyEvent(row: Row, event: Row) {
    const object = event.payload?.object || {}, participant = object.participant || {};
    const uuid = text(event.meetingUuid);
    if (!uuid || !MEETING_EVENTS.has(event.event)) return null;
    const fallback = typeof event.eventTs === "number" ? iso(event.eventTs) : now().toISOString();
    const startedAt = text(object.start_time) || text(participant.join_time) || text(participant.leave_time) || fallback;
    const session = await sessionForInstance(row, uuid, startedAt);
    const adminCancelled = session.status === "Cancelled" && session.cancel?.source === "admin";
    const nowIso = now().toISOString();
    if (event.event === "meeting.started") {
      const instance = await instances.findOne({ _id: uuid });
      const at = text(object.start_time) || fallback;
      if (!instance?.startedAt || at < instance.startedAt) await instances.updateOne({ _id: uuid }, { $set: { startedAt: at } });
      await snapshotExpected(session, true);
      if (instance?.endedAt) {
        // The start arrived after the end (a delayed delivery): only the start time is new.
        if (!session.actualStartAt || at < session.actualStartAt) await sessions.updateOne({ _id: session._id }, { $set: { actualStartAt: at, updatedAt: nowIso } });
      } else if (!adminCancelled) {
        await sessions.updateOne({ _id: session._id }, { $set: {
          status: "In progress", cancel: null, actualStartAt: session.actualStartAt && session.actualStartAt < at ? session.actualStartAt : at,
          // A restart after the sync finished means the day's result must be worked out again.
          syncStatus: "Pending", nextSyncAt: null, syncAttempts: 0, updatedAt: nowIso,
        } });
      }
    } else if (event.event === "meeting.ended") {
      const at = text(object.end_time) || fallback;
      const instance = await instances.findOne({ _id: uuid });
      await instances.updateOne({ _id: uuid }, { $set: { endedAt: at, ...(!instance?.startedAt && text(object.start_time) ? { startedAt: text(object.start_time) } : {}) } });
      const all = await instances.find({ sessionId: session._id }).toArray();
      if (all.every(item => item.endedAt) && !adminCancelled) {
        const endedAt = all.map(item => String(item.endedAt)).sort().at(-1)!;
        const firstStart = all.map(item => item.startedAt).filter(Boolean).sort()[0] || session.actualStartAt;
        // It can still open again: wait for the scheduled end before anyone's result is worked out.
        const early = session.scheduled !== false && endedAt < session.scheduledEndAt && (session.openRoom || endedAt < session.scheduledStartAt);
        const settledAt = early ? String(session.scheduledEndAt) : endedAt;
        await sessions.updateOne({ _id: session._id }, { $set: {
          status: "Ended", cancel: null, closeTriedAt: null, actualStartAt: firstStart || null, actualEndAt: endedAt, syncStatus: "Pending", syncAttempts: 0, syncBaseAt: settledAt,
          nextSyncAt: iso((parse(settledAt) ?? now().getTime()) + SYNC_DELAYS_MINUTES[0] * MINUTE), syncMessage: null, updatedAt: nowIso,
        } });
      }
    } else if (session.status === "Scheduled" && !adminCancelled) {
      // A participant joined before we heard the meeting start (missed or late event).
      await snapshotExpected(session, true);
      await sessions.updateOne({ _id: session._id }, { $set: { status: "In progress", cancel: null, updatedAt: nowIso } });
    }
    return session._id;
  }

  /** Applies stored webhook events in order. Events for other meetings are kept but ignored. */
  async function processEvents(limit = 300) {
    const pending = await events.find({ status: "received" }).sort({ receivedAt: 1 }).limit(limit).toArray();
    if (!pending.length) return { processed: 0, ignored: 0, failed: 0 };
    // A paused meeting records nothing: joins while it's paused are kept as events but ignored.
    const all = await series.find({ active: true }).sort({ createdAt: 1 }).toArray();
    const byMeeting = new Map<string, Row>();
    for (const row of all) if (!byMeeting.has(String(row.zoomMeetingId))) byMeeting.set(String(row.zoomMeetingId), row);
    const result = { processed: 0, ignored: 0, failed: 0 };
    for (const event of pending) {
      const row = byMeeting.get(String(event.meetingId));
      try {
        const sessionId = row ? await applyEvent(row, event) : null;
        await events.updateOne({ _id: event._id }, { $set: { status: sessionId ? "processed" : "ignored", sessionId, processedAt: now().toISOString() } });
        if (sessionId) result.processed++; else result.ignored++;
      } catch (error) {
        const attempts = Number(event.retryCount || 0) + 1;
        await events.updateOne({ _id: event._id }, { $set: { retryCount: attempts, lastError: (error as Error).message, ...(attempts >= EVENT_ATTEMPTS ? { status: "failed" } : {}) } });
        result.failed++;
        logger?.warn("Zoom event processing failed", { eventId: event._id, event: event.event, attempts, message: (error as Error).message });
      }
    }
    return result;
  }

  // ---------------------------------------------------------------------------------------------
  // Planning and recovery
  // ---------------------------------------------------------------------------------------------

  /** Creates today's session (2 hours ahead) and any missed in the last two days. */
  async function planSessions(at = now()) {
    const nowMs = at.getTime();
    let created = 0;
    for (const row of await series.find({ active: true }).toArray()) {
      const today = localDate(nowMs, row.timezone), createdAt = parse(row.createdAt), onSince = parse(row.activeSince);
      for (let back = LOOKBACK_DAYS; back >= 0; back--) {
        const date = addDays(today, -back), start = zonedTime(date, row.startTime, row.timezone);
        if (!(row.days || []).includes(weekdayOf(date))) continue;
        // Only meetings that start after the series was set up (not one already over when it was added).
        if (createdAt !== null && start < createdAt) continue;
        // Nor one from while meetings were turned off: those days are never expected or counted.
        if (onSince !== null && start < onSince) continue;
        if (nowMs < start - PLAN_AHEAD_MS) continue;
        if (await sessions.findOne({ _id: sessionIdOf(row._id, date) }, { projection: { _id: 1 } })) continue;
        // A team that's archived or has nobody in its dates has no standup to expect.
        if (row.teamId && !(await members()).some(member => eligibleFor(row, member) && coversDate(member, date))) continue;
        const session = await ensureSession(row, date);
        created++;
        if (date === today && zoom) await checkCancelledInZoom(row, session).catch(error => logger?.warn("Couldn't check today's Zoom occurrence", { seriesId: row._id, message: (error as Error).message }));
      }
    }
    return { created };
  }

  /** If the host deleted today's occurrence in Zoom, the session is cancelled (it can be restored). */
  async function checkCancelledInZoom(row: Row, session: Row) {
    const meeting = await zoom!.getMeeting(row.zoomMeetingId);
    const occurrence = (meeting.occurrences || []).find(item => localDate(item.start_time, row.timezone) === session.date);
    if (occurrence?.status === "deleted") await setCancelled(session, { source: "zoom", by: "Zoom", reason: "The occurrence was deleted in Zoom." });
  }

  /** Attaches Zoom's past instances for the session's date. Returns the instances found. */
  async function attachPastInstances(session: Row) {
    const past = await zoom!.listPastInstances(session.zoomMeetingId);
    const sameDay = past.filter(item => item.uuid && item.start_time && localDate(item.start_time, session.timezone) === session.date);
    for (const item of sameDay) {
      await instances.updateOne({ _id: item.uuid }, { $setOnInsert: { sessionId: session._id, seriesId: session.seriesId, startedAt: item.start_time, createdAt: now().toISOString() } }, { upsert: true });
    }
    return sameDay;
  }

  /**
   * Meetings that should be over but never told us: finds them in Zoom's past instances and
   * schedules a sync. If Zoom has no record 3 hours after the scheduled end, an admin decides.
   * Also frees syncs stuck by a crash.
   */
  async function recover(at = now()) {
    const nowMs = at.getTime(), nowIso = at.toISOString();
    let recovered = 0;
    await sessions.updateMany({ syncStatus: "Processing", syncLeaseUntil: { $lt: nowIso } }, { $set: { syncStatus: "Failed", syncLeaseUntil: null, nextSyncAt: nowIso, syncMessage: "The previous sync was interrupted." } });
    await sessions.updateMany({ status: "Ended", syncStatus: { $in: ["Pending", "Failed"] }, nextSyncAt: null }, { $set: { nextSyncAt: nowIso } });
    if (!zoom) return { recovered };
    const stale = await sessions.find({ status: { $in: ["Scheduled", "In progress"] }, syncStatus: { $ne: "Requires review" }, scheduledEndAt: { $lt: iso(nowMs - RECOVERY_AFTER_MS) } }).sort({ scheduledEndAt: 1 }).limit(20).toArray();
    for (const session of stale) {
      if ((parse(session.recoveryCheckedAt) ?? 0) > nowMs - RECOVERY_EVERY_MS) continue;
      await sessions.updateOne({ _id: session._id }, { $set: { recoveryCheckedAt: nowIso } });
      let found: { uuid: string; start_time: string }[];
      try { found = await attachPastInstances(session); } catch (error) {
        logger?.warn("Zoom past instances check failed", { sessionId: session._id, message: (error as Error).message });
        continue;
      }
      const all = await instances.find({ sessionId: session._id }).toArray();
      const endedUuids = new Set(found.map(item => item.uuid));
      const allEnded = all.length > 0 && all.every(item => item.endedAt || endedUuids.has(item._id));
      if (allEnded) {
        await snapshotExpected(session, true);
        const starts = all.map(item => item.startedAt).filter(Boolean).sort();
        await sessions.updateOne({ _id: session._id }, { $set: {
          status: "Ended", actualStartAt: session.actualStartAt || starts[0] || null, actualEndAt: all.map(item => item.endedAt).filter(Boolean).sort().at(-1) || null,
          syncStatus: "Pending", syncAttempts: 0, syncBaseAt: nowIso, nextSyncAt: nowIso, syncMessage: "Found in Zoom's past meetings (the end event never arrived).", updatedAt: nowIso,
        } });
        recovered++;
      } else if (!all.length && nowMs > (parse(session.scheduledEndAt) ?? nowMs) + GIVE_UP_AFTER_MS) {
        await sessions.updateOne({ _id: session._id }, { $set: { syncStatus: "Requires review", syncMessage: `Zoom has no record of this meeting on ${session.date}. If it didn't take place, cancel it; otherwise retry the sync.`, updatedAt: nowIso } });
      }
    }
    return { recovered };
  }

  // ---------------------------------------------------------------------------------------------
  // Final sync and records
  // ---------------------------------------------------------------------------------------------

  async function identityContext(session: Row) {
    const [regs, decided, staff, row] = await Promise.all([
      registrations.find({ seriesId: session.seriesId }, { projection: { applicationId: 1, registrantId: 1, email: 1, knownParticipantIds: 1 } }).toArray(),
      resolutions.find({ sessionId: session._id }).toArray(),
      accounts.find({ role: "company" }, { projection: { email: 1 } }).limit(1000).toArray(),
      series.findOne({ _id: session.seriesId }, { projection: { hostEmail: 1, staffRegistrantIds: 1 } }),
    ]);
    const index = buildIdentityIndex(regs.map(reg => ({ applicationId: String(reg.applicationId), registrantId: reg.registrantId, email: reg.email, knownParticipantIds: reg.knownParticipantIds })), [...staff.map(account => account.email), row?.hostEmail], row?.staffRegistrantIds || []);
    const map = new Map<string, Resolution>(decided.map(item => [String(item.groupKey), { applicationId: item.applicationId ? String(item.applicationId) : null, guest: Boolean(item.guest) }]));
    return { index, resolutions: map, regs };
  }

  async function liveRows(session: Row) {
    const uuids = (await instances.find({ sessionId: session._id }).toArray()).map(item => item._id);
    if (!uuids.length) return [];
    return webhookRows(await events.find({ meetingUuid: { $in: uuids }, event: { $in: PARTICIPANT_EVENTS } }).toArray() as any);
  }

  /** Zoom's participant list for one instance, from the past-meetings API (or the report API if that's not allowed). */
  async function fetchParticipants(uuid: string) {
    const notYet = (error: unknown) => error instanceof ZoomError && (error.status === 404 || error.code === 3001 || error.code === 12702);
    try { return await zoom!.listPastParticipants(uuid); } catch (error) {
      if (notYet(error)) throw new NotReady("Zoom hasn't published the participant list yet.");
      if (!(error instanceof ZoomError) || (error.status !== 400 && error.status !== 403)) throw error;
    }
    try { return await zoom!.reportParticipants(uuid); } catch (error) {
      if (notYet(error)) throw new NotReady("Zoom hasn't published the participant report yet.");
      throw error;
    }
  }

  /**
   * The final sync for one session. With `acceptAvailable`, an admin finalizes with what Zoom has
   * plus the live events, even if Zoom's list still looks incomplete.
   */
  async function syncSession(id: string, { manual = false, acceptAvailable = false }: { manual?: boolean; acceptAvailable?: boolean } = {}) {
    const at = now(), nowMs = at.getTime(), nowIso = at.toISOString();
    const session = await sessions.findOneAndUpdate(
      { _id: id, status: { $ne: "Cancelled" }, $or: [{ syncLeaseUntil: null }, { syncLeaseUntil: { $lt: nowIso } }] },
      { $set: { syncStatus: "Processing", syncLeaseUntil: iso(nowMs + SYNC_LEASE_MS), ...(manual ? { syncAttempts: 0, syncBaseAt: nowIso } : {}) } },
      { returnDocument: "after" },
    );
    if (!session) return { ok: false, message: "A sync for this meeting is already running, or the meeting was cancelled." };
    const log = (entry: Record<string, unknown>) => [...(session.syncLog || []), { at: nowIso, manual, ...entry }].slice(-20);
    try {
      if (!zoom) throw new NotReady("Zoom isn't connected on this server.");
      let all = await instances.find({ sessionId: id }).toArray();
      if (!all.length) { await attachPastInstances(session); all = await instances.find({ sessionId: id }).toArray(); }
      if (!all.length) throw new NotReady("Zoom has no record of this meeting yet.");
      const report: ParticipantRow[] = [];
      let reportFailure: string | null = null;
      for (const instance of all) {
        try { report.push(...reportRows(instance._id, await fetchParticipants(instance._id))); } catch (error) {
          if (!acceptAvailable) throw error;
          reportFailure = (error as Error).message;
        }
      }
      if (!acceptAvailable && report.some(row => row.leftAt === null && !row.waitingRoom)) throw new NotReady("Zoom's list still has people without a leave time (the meeting may still be running).");
      const live = await liveRows(session);
      const { index, resolutions: decided } = await identityContext(session);
      const who = (rows: ParticipantRow[]) => new Set(rows.map(row => resolveIdentity(row, index, decided).applicationId).filter(Boolean) as string[]);
      const inReport = who(report), missing = [...who(live)].filter(applicationId => !inReport.has(applicationId));
      if (missing.length && !acceptAvailable) throw new NotReady(`Zoom's list doesn't include ${missing.length} intern${missing.length === 1 ? "" : "s"} seen live yet.`);
      // Keep both sources: the union of identical connections is the same time, and live events
      // fill gaps if Zoom's list is short. Open live connections (no leave seen) are not counted.
      await intervals.deleteMany({ sessionId: id });
      const docs = [...report, ...live].map(row => ({ ...row, _id: `${id}:${row.id}`, rowId: row.id, sessionId: id, seriesId: session.seriesId, joinedAt: iso(row.joinedAt), leftAt: row.leftAt === null ? null : iso(row.leftAt) }));
      if (docs.length) await intervals.insertMany(docs as Row[]);
      // A Zoom account ID seen on a connection matched by registrant ID becomes a known identifier for that intern.
      for (const row of report) {
        const match = row.participantUserId ? resolveIdentity(row, index, decided) : null;
        if (match?.by === "registrant ID") await registrations.updateOne({ seriesId: session.seriesId, applicationId: match.applicationId }, { $addToSet: { knownParticipantIds: row.participantUserId } });
      }
      const summary = await computeRecords(id, { finalize: true });
      const message = acceptAvailable ? `Finalized by an admin with the data available${reportFailure ? ` (Zoom's list: ${reportFailure})` : missing.length ? ` (${missing.length} seen live only)` : ""}.` : null;
      await sessions.updateOne({ _id: id }, { $set: {
        syncStatus: "Completed", syncLeaseUntil: null, nextSyncAt: null, lastSyncAt: nowIso, finalizedAt: nowIso, syncMessage: message,
        syncLog: log({ ok: true, connections: docs.length, message: message || `Synced ${report.length} connections from Zoom.` }), updatedAt: nowIso,
      } });
      // Once the day is final, so its own results are released too.
      await startAutomaticResults(id).catch(error => logger?.warn("Turning on automatic results failed", { sessionId: id, message: (error as Error).message }));
      logger?.info?.("Attendance synced", { sessionId: id, connections: docs.length, unresolved: summary.unresolved });
      return { ok: true, message: message || "Attendance is final.", unresolved: summary.unresolved };
    } catch (error) {
      const notReady = error instanceof NotReady;
      const message = notReady || error instanceof ZoomError ? (error as Error).message : "The sync failed unexpectedly.";
      const attempts = Number(session.syncAttempts || 0) + 1, delay = SYNC_DELAYS_MINUTES[attempts];
      const base = parse(session.syncBaseAt) ?? parse(session.actualEndAt) ?? parse(session.scheduledEndAt) ?? nowMs;
      const exhausted = delay === undefined;
      await sessions.updateOne({ _id: id }, { $set: {
        syncStatus: exhausted ? "Requires review" : notReady ? "Pending" : "Failed", syncAttempts: attempts, syncLeaseUntil: null,
        nextSyncAt: exhausted ? null : iso(Math.max(nowMs + MINUTE, base + delay * MINUTE)), lastSyncAt: nowIso,
        syncMessage: exhausted ? `${message} Automatic retries are used up: retry the sync, or finalize with the data available.` : message,
        syncLog: log({ ok: false, message }), updatedAt: nowIso,
      } });
      if (!notReady) logger?.warn("Attendance sync failed", { sessionId: id, attempts, message, error: error instanceof ZoomError ? undefined : (error as Error).message });
      return { ok: false, message, retryAt: exhausted ? null : iso(Math.max(nowMs + MINUTE, base + delay * MINUTE)) };
    }
  }

  /** Syncs that are due (bounded, one at a time: Zoom's rate limits are per account). */
  async function runDueSyncs(at = now()) {
    const due = await sessions.find({ status: "Ended", syncStatus: { $in: ["Pending", "Failed"] }, nextSyncAt: { $lte: at.toISOString() } }).sort({ nextSyncAt: 1 }).limit(10).toArray();
    let completed = 0;
    for (const session of due) if ((await syncSession(session._id)).ok) completed++;
    return { due: due.length, completed };
  }

  const toRow = (doc: Row): ParticipantRow => ({ id: String(doc.rowId || doc._id), source: doc.source, instanceUuid: doc.instanceUuid, connectionKey: doc.connectionKey, name: doc.name || "", email: doc.email || "", registrantId: doc.registrantId || "", participantUserId: doc.participantUserId || "", joinedAt: parse(doc.joinedAt)!, leftAt: parse(doc.leftAt), waitingRoom: Boolean(doc.waitingRoom) });
  const openRoomGrace = (session: Row) => (session.openRoom ? Number(session.policy?.graceMinutes) || 0 : null);
  const windowOf = (session: Row) => attendanceWindow({ scheduledStart: parse(session.scheduledStartAt)!, durationMinutes: Number(session.durationMinutes), actualStart: parse(session.actualStartAt), actualEnd: parse(session.actualEndAt), openRoomGrace: openRoomGrace(session) });

  /** Who connected and for how long: per intern, plus participants nobody could identify. */
  function attribute(rows: ParticipantRow[], index: ReturnType<typeof buildIdentityIndex>, decided: Map<string, Resolution>) {
    const byPerson = new Map<string, { rows: ParticipantRow[]; by: Set<string> }>();
    const unresolved = new Map<string, ParticipantRow[]>(), guests = new Map<string, ParticipantRow[]>();
    for (const row of rows) {
      if (row.waitingRoom) continue;
      const identity = resolveIdentity(row, index, decided);
      if (identity.applicationId) {
        if (!byPerson.has(identity.applicationId)) byPerson.set(identity.applicationId, { rows: [], by: new Set() });
        byPerson.get(identity.applicationId)!.rows.push(row);
        byPerson.get(identity.applicationId)!.by.add(identity.by!);
      } else {
        const target = identity.guest ? guests : unresolved;
        if (!target.has(identity.groupKey)) target.set(identity.groupKey, []);
        target.get(identity.groupKey)!.push(row);
      }
    }
    return { byPerson, unresolved, guests };
  }

  /** Works out every record of a finalized session from its stored connections. Never touches corrections. */
  async function computeRecords(id: string, { finalize = false }: { finalize?: boolean } = {}) {
    const session = await sessions.findOne({ _id: id });
    if (!session) throw new DomainError("NOT_FOUND", "Meeting not found.");
    const [row, stored, existing, context] = await Promise.all([
      series.findOne({ _id: session.seriesId }), intervals.find({ sessionId: id }).toArray(), records.find({ sessionId: id }).toArray(), identityContext(session),
    ]);
    const { byPerson, unresolved } = attribute(stored.map(toRow), context.index, context.resolutions);
    const window = windowOf(session), nowIso = now().toISOString();
    const autoDecisions = Boolean(row?.autoDecisions), cancelled = session.status === "Cancelled";
    // People who connected but weren't expected (for example not eligible that day) get a record that doesn't count.
    const extra = [...byPerson.keys()].filter(applicationId => !existing.some(rec => rec.applicationId === applicationId));
    if (extra.length) {
      const known = new Map((await members(extra)).map(member => [member.applicationId, member]));
      const regName = new Map(context.regs.map(reg => [String(reg.applicationId), reg]));
      for (const applicationId of extra) {
        const member = known.get(applicationId);
        const doc: Row = {
          _id: recordIdOf(id, applicationId), sessionId: id, seriesId: session.seriesId, date: session.date, applicationId,
          member: member ? { name: member.name, email: member.email, batch: member.batch, scheduleId: member.scheduleId } : { name: String(regName.get(applicationId)?.name || applicationId), email: "", batch: "", scheduleId: "" },
          expected: false, required: false, metrics: null, calculatedStatus: null, effectiveStatus: "Pending", override: null, corrections: [], flags: [], matchedBy: [], createdAt: nowIso, updatedAt: nowIso,
        };
        await records.updateOne({ _id: doc._id }, { $setOnInsert: doc }, { upsert: true });
        existing.push(doc);
      }
    }
    const finalized = finalize || Boolean(session.finalizedAt);
    for (const rec of existing) {
      const person = byPerson.get(String(rec.applicationId));
      const closed = (person?.rows || []).filter(item => item.leftAt !== null);
      const { status, ...metrics } = calculateAttendance(closed.map(item => ({ start: item.joinedAt, end: item.leftAt! })), window, session.policy);
      let calculated: AttendanceStatus = status;
      const flags: string[] = [];
      // Someone we couldn't identify might be this intern: don't call them absent until an admin looks.
      if (calculated === "Absent" && unresolved.size) { calculated = "Requires review"; flags.push("unresolved-participants"); }
      if (person && sharedLinkSuspected(person.rows)) flags.push("shared-link");
      if (person && person.rows.some(item => item.leftAt === null) && !closed.length) flags.push("no-leave-time");
      await records.updateOne({ _id: rec._id }, { $set: {
        metrics, calculatedStatus: calculated, flags, matchedBy: [...(person?.by || [])],
        effectiveStatus: effectiveStatus({ override: rec.override, cancelled, finalized, autoDecisions, calculated }),
        ...(finalized && !rec.finalizedAt ? { finalizedAt: nowIso } : {}), updatedAt: nowIso,
      } });
    }
    return recount(id, unresolved.size);
  }

  /**
   * After a team standup's first clean result (everyone who joined used their own link and nobody
   * was unidentified), its results count by themselves. Otherwise admins are told what's holding it
   * up. Once an admin has turned automatic results on or off, that choice stays.
   */
  async function startAutomaticResults(id: string) {
    const session = await sessions.findOne({ _id: id });
    const row = session ? await series.findOne({ _id: session.seriesId }) : null;
    if (!session || !row?.teamId || row.autoDecisions || row.autoDecisionsChangedAt || session.scheduled === false || session.status === "Cancelled") return;
    const joined = (await records.find({ sessionId: id }).toArray()).filter(rec => (rec.matchedBy || []).length);
    // Nobody came: that says nothing about whether people are matched correctly.
    if (!joined.length) return;
    const unsure = joined.filter(rec => !rec.matchedBy.includes("registrant ID")).map(rec => String(rec.member?.name || rec.applicationId));
    const nowIso = now().toISOString(), unknown = Number(session.unresolvedCount || 0);
    const reason = unknown ? `${unknown === 1 ? "One person" : `${unknown} people`} in the meeting couldn't be identified.` : unsure.length ? `${unsure.join(", ")} didn't join with their own link.` : "";
    if (reason) { await series.updateOne({ _id: row._id }, { $set: { autoDecisionsHold: { reason, date: session.date, at: nowIso } } }); return; }
    // Only if no admin has chosen in the meantime.
    const turnedOn = await series.updateOne({ _id: row._id, autoDecisionsChangedAt: null }, { $set: { autoDecisions: true, autoDecisionsChangedAt: nowIso, autoDecisionsChangedBy: "Automatic" }, $unset: { autoDecisionsHold: "" } });
    if (!turnedOn.modifiedCount) return;
    await audit.insertOne({ _id: `AUD-${randomUUID()}`, action: "attendance.autoDecisionsOn", actorId: "system", actorName: "Automatic", targetId: row._id, detail: { title: row.title, reason: `Everyone was matched on ${session.date}.` }, createdAt: now() });
    await refreshEffective({ seriesId: row._id, finalizedAt: { $exists: true } });
  }

  /** Session totals from its records (effective statuses for everyone, calculated ones for admins). */
  async function recount(id: string, unresolved?: number) {
    const rows = await records.find({ sessionId: id }).toArray();
    const counts = summarizeAttendance(rows.map(rec => ({ status: String(rec.effectiveStatus), required: rec.required !== false })));
    const calculated = summarizeAttendance(rows.map(rec => ({ status: String(rec.override?.status || rec.calculatedStatus || "Pending"), required: rec.required !== false })));
    await sessions.updateOne({ _id: id }, { $set: { counts, calculatedCounts: calculated, ...(unresolved === undefined ? {} : { unresolvedCount: unresolved }) } });
    return { counts, calculated, unresolved: unresolved ?? 0 };
  }

  /** Re-applies effective statuses (after the automatic-decision switch or a cancellation changes). */
  async function refreshEffective(filter: Record<string, unknown>) {
    const touched = new Set<string>();
    const sessionRows = new Map<string, Row>();
    const seriesRows = new Map<string, Row>();
    for (const rec of await records.find(filter).limit(100_000).toArray()) {
      if (!sessionRows.has(rec.sessionId)) sessionRows.set(rec.sessionId, (await sessions.findOne({ _id: rec.sessionId }))!);
      const session = sessionRows.get(rec.sessionId);
      if (!session) continue;
      if (!seriesRows.has(session.seriesId)) seriesRows.set(session.seriesId, (await series.findOne({ _id: session.seriesId }))!);
      const next = effectiveStatus({ override: rec.override, cancelled: session.status === "Cancelled", finalized: Boolean(session.finalizedAt), autoDecisions: Boolean(seriesRows.get(session.seriesId)?.autoDecisions), calculated: rec.calculatedStatus || null });
      if (next !== rec.effectiveStatus) await records.updateOne({ _id: rec._id }, { $set: { effectiveStatus: next, updatedAt: now().toISOString() } });
      touched.add(rec.sessionId);
    }
    for (const id of touched) await recount(id);
    return touched.size;
  }

  async function setCancelled(session: Row, cancel: { source: "zoom" | "admin"; by: string; reason: string; paused?: boolean }) {
    await sessions.updateOne({ _id: session._id }, { $set: { status: "Cancelled", cancel: { ...cancel, at: now().toISOString() }, nextSyncAt: null, updatedAt: now().toISOString() } });
    await refreshEffective({ sessionId: session._id });
  }

  /**
   * The meetings switch. Off: nothing is scheduled, shown, registered or recorded, and today's
   * meeting is cancelled if nobody has joined it yet (one already running finishes and counts).
   * On: only meetings that start from now on are planned, so the days it was off never count;
   * a meeting the switch cancelled comes back if it hasn't started yet.
   */
  async function switchMeetings(row: Row, on: boolean, by: string) {
    const at = now(), nowIso = at.toISOString();
    if (on) {
      await series.updateOne({ _id: row._id }, { $set: { active: true, activeSince: nowIso, activeChangedAt: nowIso, activeChangedBy: by } });
      const back = await sessions.find({ seriesId: row._id, status: "Cancelled", "cancel.paused": true, scheduledStartAt: { $gt: nowIso } }).toArray();
      for (const session of back) {
        await sessions.updateOne({ _id: session._id }, { $set: { status: "Scheduled", cancel: null, syncStatus: "Pending", nextSyncAt: null, updatedAt: nowIso } });
        await refreshEffective({ sessionId: session._id });
      }
      return { on, cancelled: 0, restored: back.length };
    }
    await series.updateOne({ _id: row._id }, { $set: { active: false, activeChangedAt: nowIso, activeChangedBy: by } });
    const today = localDate(at.getTime(), row.timezone);
    const waiting = await sessions.find({ seriesId: row._id, status: "Scheduled", date: { $gte: today } }).toArray();
    for (const session of waiting) await setCancelled(session, { source: "admin", by, reason: "Meetings were turned off.", paused: true });
    return { on, cancelled: waiting.length, restored: 0 };
  }

  /** A day that started, was cancelled or was corrected: it keeps its own time whatever changes later. */
  async function settled(session: Row) {
    if (session.status !== "Scheduled" || session.snapshotLockedAt || await instances.findOne({ sessionId: session._id })) return true;
    return Boolean(await records.findOne({ sessionId: session._id, override: { $ne: null } }));
  }

  /** Whether today's meeting of a series is settled. There's one a day, so a new time can't start today. */
  async function todaySettled(seriesId: string) {
    const session = await sessions.findOne({ _id: sessionIdOf(seriesId, localDate(now(), DEFAULT_TIMEZONE)) });
    return Boolean(session && await settled(session));
  }

  /**
   * After a meeting's days or time change: forgets planned days nobody has joined yet, so they're
   * planned again at the new time. Days that started, were cancelled or were corrected stay.
   */
  async function replan(seriesId: string) {
    const today = localDate(now(), DEFAULT_TIMEZONE);
    for (const session of await sessions.find({ seriesId, status: "Scheduled", date: { $gte: today } }).toArray()) {
      if (await settled(session)) continue;
      await records.deleteMany({ sessionId: session._id });
      await sessions.deleteOne({ _id: session._id });
    }
  }

  /** Live attendance for a session that isn't final: from webhook events, open connections counted up to now. */
  async function provisional(session: Row) {
    const nowMs = now().getTime();
    const [rows, context] = await Promise.all([liveRows(session), identityContext(session)]);
    const { byPerson, unresolved, guests } = attribute(rows, context.index, context.resolutions);
    const inMeeting = session.status === "In progress";
    const end = inMeeting ? nowMs : parse(session.actualEndAt) ?? nowMs;
    const window = attendanceWindow({ scheduledStart: parse(session.scheduledStartAt)!, durationMinutes: Number(session.durationMinutes), actualStart: parse(session.actualStartAt), actualEnd: inMeeting ? null : parse(session.actualEndAt), openRoomGrace: openRoomGrace(session) });
    const people = new Map<string, AttendanceMetrics & { status: AttendanceStatus; connectedNow: boolean; by: string[] }>();
    for (const [applicationId, person] of byPerson) {
      const metrics = calculateAttendance(person.rows.map(item => ({ start: item.joinedAt, end: item.leftAt ?? end })), { start: window.start, end: Math.min(window.end, Math.max(window.start, end)) }, session.policy);
      people.set(applicationId, { ...metrics, connectedNow: inMeeting && person.rows.some(item => item.leftAt === null), by: [...person.by] });
    }
    return { people, unresolved, guests, rows };
  }

  // ---------------------------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------------------------

  const shapeSession = (session: Row) => ({
    id: session._id, seriesId: session.seriesId, date: session.date, title: session.title, scheduledStartAt: session.scheduledStartAt, scheduledEndAt: session.scheduledEndAt,
    durationMinutes: session.durationMinutes, actualStartAt: session.actualStartAt || null, actualEndAt: session.actualEndAt || null, scheduled: session.scheduled !== false, unscheduledReason: session.unscheduledReason || null,
    status: session.status, cancel: session.cancel || null, policy: session.policy, syncStatus: session.syncStatus, syncAttempts: session.syncAttempts || 0,
    nextSyncAt: session.nextSyncAt || null, lastSyncAt: session.lastSyncAt || null, syncMessage: session.syncMessage || null, finalizedAt: session.finalizedAt || null,
    counts: session.counts || null, calculatedCounts: session.calculatedCounts || null, unresolvedCount: session.unresolvedCount || 0,
    syncLog: (session.syncLog || []).slice(-10).reverse(),
  });

  /** Unidentified participants, grouped for review, with name-based suggestions (never applied automatically). */
  function unresolvedGroups(groups: Map<string, ParticipantRow[]>, people: { applicationId: string; name: string }[], decided?: Map<string, Resolution>) {
    return [...groups.entries()].map(([groupKey, rows]) => {
      const names = [...new Set(rows.map(row => row.name).filter(Boolean))];
      const first = Math.min(...rows.map(row => row.joinedAt)), closed = rows.filter(row => row.leftAt !== null);
      const last = closed.length ? Math.max(...closed.map(row => row.leftAt!)) : null;
      return {
        groupKey, names, email: maskEmail(rows.find(row => row.email)?.email || ""), connections: rows.length,
        firstJoinAt: iso(first), lastLeaveAt: last === null ? null : iso(last),
        minutes: Math.round(closed.reduce((sum, row) => sum + (row.leftAt! - row.joinedAt), 0) / MINUTE),
        identifiers: { zoomAccount: rows.some(row => row.participantUserId), email: rows.some(row => row.email), registrantId: rows.some(row => row.registrantId) },
        suggestions: nameSuggestions(names[0] || "", people),
        decided: decided?.get(groupKey) || null,
      };
    }).sort((a, b) => a.firstJoinAt.localeCompare(b.firstJoinAt));
  }

  async function sessionDetail(id: string, schedule: string | null, batch: string | null = null) {
    const session = await sessions.findOne({ _id: id });
    if (!session) throw new DomainError("NOT_FOUND", "Meeting not found.");
    const [row, recs, regs, decidedRows] = await Promise.all([
      series.findOne({ _id: session.seriesId }), records.find({ sessionId: id }).toArray(),
      registrations.find({ seriesId: session.seriesId }, { projection: { applicationId: 1, email: 1 } }).toArray(), resolutions.find({ sessionId: id }).toArray(),
    ]);
    const zoomEmail = new Map(regs.map(reg => [String(reg.applicationId), String(reg.email || "")]));
    const final = Boolean(session.finalizedAt);
    const people = recs.map(rec => ({ applicationId: String(rec.applicationId), name: String(rec.member?.name || "") }));
    let live: Awaited<ReturnType<typeof provisional>> | null = null;
    let unresolved: ReturnType<typeof unresolvedGroups>, guests: ReturnType<typeof unresolvedGroups>;
    const context = await identityContext(session);
    if (final) {
      const stored = (await intervals.find({ sessionId: id }).toArray()).map(toRow);
      const attributed = attribute(stored, context.index, context.resolutions);
      unresolved = unresolvedGroups(attributed.unresolved, people);
      guests = unresolvedGroups(attributed.guests, people, context.resolutions);
    } else {
      live = await provisional(session);
      unresolved = unresolvedGroups(live.unresolved, people);
      guests = unresolvedGroups(live.guests, people, context.resolutions);
    }
    const items = recs
      // Records keep the member's batch as it was for that meeting.
      .filter(rec => (!schedule || rec.member?.scheduleId === schedule) && (!batch || rec.member?.batch === batch))
      .map(rec => {
        const provisionalMetrics = live?.people.get(String(rec.applicationId)) || null;
        return {
          recordId: rec._id, applicationId: rec.applicationId, name: rec.member?.name || "", email: rec.member?.email || "", batch: rec.member?.batch || "", scheduleId: rec.member?.scheduleId || "",
          zoomEmail: zoomEmail.get(String(rec.applicationId)) || "", expected: rec.expected !== false, required: rec.required !== false,
          metrics: final ? rec.metrics : provisionalMetrics, provisional: !final, connectedNow: Boolean(provisionalMetrics?.connectedNow),
          provisionalStatus: provisionalMetrics?.status || null, calculatedStatus: rec.calculatedStatus || null, effectiveStatus: rec.effectiveStatus,
          override: rec.override || null, corrections: (rec.corrections || []).slice(-5), flags: rec.flags || [], matchedBy: final ? rec.matchedBy || [] : provisionalMetrics?.by || [],
        };
      })
      .sort((a, b) => Number(b.expected) - Number(a.expected) || a.name.localeCompare(b.name));
    const counts = summarizeAttendance(items.map(item => ({ status: item.effectiveStatus, required: item.required })));
    // What the result is (or, during the meeting, is heading for): shown to admins next to the effective status.
    const calculated = summarizeAttendance(items.map(item => ({ status: item.override?.status || item.calculatedStatus || (item.provisionalStatus && item.provisionalStatus !== "Absent" ? item.provisionalStatus : "Pending"), required: item.required })));
    return {
      session: shapeSession(session), autoDecisions: Boolean(row?.autoDecisions), final, items, counts, calculated,
      expected: items.filter(item => item.expected).length, connectedNow: items.filter(item => item.connectedNow).length,
      unresolved, guests, resolutions: decidedRows.map(item => ({ groupKey: item.groupKey, applicationId: item.applicationId || null, guest: Boolean(item.guest), by: item.by, at: item.at })),
      percentRule: ATTENDANCE_PERCENT_RULE,
    };
  }

  const weekStart = (date: string) => addDays(date, -((["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(weekdayOf(date)))));
  async function report(p: Record<string, any>) {
    const from = isDate(p.from) ? p.from : addDays(localDate(now(), DEFAULT_TIMEZONE), -29);
    const to = isDate(p.to) ? p.to : localDate(now(), DEFAULT_TIMEZONE);
    if (from > to) throw new DomainError("INVALID_REQUEST", "The start date must be before the end date.");
    if (Date.parse(to) - Date.parse(from) > 400 * 86_400_000) throw new DomainError("INVALID_REQUEST", "Choose a range of up to 400 days.");
    const groupBy = ["day", "week", "month", "intern", "batch"].includes(p.groupBy) ? p.groupBy as string : "day";
    const schedule = SCHEDULES.includes(p.schedule) ? p.schedule as string : null;
    // "all" (or nothing) means every batch, as everywhere else.
    const batch = batchParam(p.batch);
    const seriesId = text(p.seriesId) || null;
    // Without a chosen meeting: the meetings of the current mode (real, or test in Test mode).
    const scopeSeries = seriesId ? null : (await series.find({}, { projection: { audience: 1 } }).toArray()).filter(row => (row.audience === "test") === (p.scope === "test")).map(row => row._id);
    const rows = (await records.find({ date: { $gte: from, $lte: to }, ...(seriesId ? { seriesId } : { seriesId: { $in: scopeSeries } }) }).sort({ date: -1 }).limit(50_000).toArray())
      .filter(rec => (!schedule || rec.member?.scheduleId === schedule) && (!batch || rec.member?.batch === batch));
    const keyOf = (rec: Row) => groupBy === "week" ? weekStart(rec.date) : groupBy === "month" ? String(rec.date).slice(0, 7) : groupBy === "intern" ? String(rec.applicationId) : groupBy === "batch" ? String(rec.member?.batch || "No batch") : String(rec.date);
    const groups = new Map<string, Row[]>();
    for (const rec of rows) { const key = keyOf(rec); if (!groups.has(key)) groups.set(key, []); groups.get(key)!.push(rec); }
    const summary = [...groups.entries()].map(([key, list]) => ({
      key, label: groupBy === "intern" ? String(list[0].member?.name || key) : groupBy === "week" ? `Week of ${key}` : key,
      ...(groupBy === "intern" ? { batch: list[0].member?.batch || "", scheduleId: list[0].member?.scheduleId || "" } : {}),
      ...summarizeAttendance(list.map(rec => ({ status: String(rec.effectiveStatus), required: rec.required !== false }))),
    })).sort((a, b) => groupBy === "intern" || groupBy === "batch" ? a.label.localeCompare(b.label) : b.key.localeCompare(a.key));
    const sessionTitles = new Map((await sessions.find({ _id: { $in: [...new Set(rows.map(rec => rec.sessionId))] } }, { projection: { title: 1, scheduledStartAt: 1 } }).toArray()).map(row => [row._id, row]));
    return {
      from, to, groupBy, total: summarizeAttendance(rows.map(rec => ({ status: String(rec.effectiveStatus), required: rec.required !== false }))), groups: summary,
      rows: p.rows === true ? rows.map(rec => ({
        date: rec.date, meeting: sessionTitles.get(rec.sessionId)?.title || "", scheduledStartAt: sessionTitles.get(rec.sessionId)?.scheduledStartAt || null,
        applicationId: rec.applicationId, name: rec.member?.name || "", batch: rec.member?.batch || "", scheduleId: rec.member?.scheduleId || "", required: rec.required !== false,
        firstJoinAt: rec.metrics?.firstJoinAt || null, lastLeaveAt: rec.metrics?.lastLeaveAt || null, creditedSeconds: rec.metrics?.creditedSeconds ?? null, connectedSeconds: rec.metrics?.connectedSeconds ?? null,
        percent: rec.metrics?.percent ?? null, lateSeconds: rec.metrics?.lateSeconds ?? null, connections: rec.metrics?.connections ?? null,
        status: rec.effectiveStatus, calculatedStatus: rec.calculatedStatus || null, correctionReason: rec.override?.reason || "",
      })) : undefined,
      percentRule: ATTENDANCE_PERCENT_RULE,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Interns
  // ---------------------------------------------------------------------------------------------

  /** The intern's next (or current) meeting of a series inside their internship dates; null once those are over. */
  async function nextOccurrence(row: Row, nowMs: number, member: Pick<AttendanceMember, "startOn" | "endOn">) {
    const today = localDate(nowMs, row.timezone);
    const first = member.startOn && member.startOn > today ? member.startOn : today;
    for (let ahead = 0; ahead <= 14; ahead++) {
      const date = addDays(first, ahead);
      if (!coversDate(member, date)) return null;
      const session = await sessions.findOne({ _id: sessionIdOf(row._id, date) });
      if (!session && !(row.days || []).includes(weekdayOf(date))) continue;
      const start = session ? parse(session.scheduledStartAt)! : zonedTime(date, row.startTime, row.timezone);
      const end = start + Number(session?.durationMinutes ?? row.durationMinutes) * MINUTE;
      // Nobody hosts an open room: if it emptied before its end, anyone can still join.
      const over = session?.status === "Ended" && !(session.openRoom && nowMs < end);
      // "Starting": the start time has come but the meeting hasn't started yet.
      const status = session?.status === "Cancelled" ? "Cancelled" : session?.status === "In progress" ? "In progress" : over || nowMs > end ? "Ended" : nowMs >= start ? "Starting" : "Upcoming";
      // Today's meeting stays on the card until it's over; then the next one shows.
      if (date === today && status === "Ended") continue;
      return { date, startAt: iso(start), endAt: iso(end), status, today: date === today, sessionId: session?._id || null, openRoom: row.managed === true, opensAt: row.managed ? iso(start - JOIN_EARLY_MINUTES * MINUTE) : null };
    }
    return null;
  }

  /** A standup room opens 5 minutes before: until then nobody gets a link, because opening it early would lock other teams out. */
  async function assertOpen(row: Row, member: Pick<AttendanceMember, "startOn" | "endOn">) {
    if (!row.managed) return;
    const next = await nextOccurrence(row, now().getTime(), member);
    if (!next || next.status === "Cancelled") throw new DomainError("CONFLICT", next ? "Today's standup is cancelled." : "There are no more standups to join.");
    if (now().getTime() >= parse(next.opensAt)!) return;
    const at = (value: string, options: Intl.DateTimeFormatOptions) => new Date(value).toLocaleString("en-IN", { timeZone: row.timezone, ...options });
    const opens = at(next.opensAt!, { hour: "numeric", minute: "2-digit" });
    throw new DomainError("CONFLICT", next.today ? `The room opens at ${opens} IST, ${JOIN_EARLY_MINUTES} minutes before the standup.` : `The next standup is on ${at(next.startAt, { weekday: "long", day: "numeric", month: "long" })}. The room opens at ${opens} IST.`);
  }

  async function mine(actor: Principal, p: Record<string, any>) {
    const applicationId = actor.applicationId!;
    const nowMs = now().getTime();
    const [me] = await members([applicationId]);
    const active = me ? (await series.find({ active: true }).sort({ createdAt: 1 }).toArray()).filter(row => eligibleFor(row, me)) : [];
    const regs = active.length ? await registrations.find({ applicationId, seriesId: { $in: active.map(row => row._id) } }, { projection: { joinUrl: 0, attemptLog: 0 } }).toArray() : [];
    const meetings = (await Promise.all(active.map(async row => {
      const reg = regs.find(item => item.seriesId === row._id);
      const next = await nextOccurrence(row, nowMs, me!);
      // Once the internship's last meeting is over, the card goes away.
      if (!next) return null;
      const registration = reg?.status === "Registered" ? "Registered" : reg?.status === "Failed" ? "Failed" : "Pending";
      return {
        seriesId: row._id, title: row.title, description: row.description || "", startTime: row.startTime, durationMinutes: row.durationMinutes, days: row.days || [], timezone: row.timezone,
        internship: { startOn: me!.startOn, endOn: me!.endOn },
        // A team standup can stop before the internship does, when its Zoom meeting ends first.
        lastDate: row.teamId && row.lastDate && (!me!.endOn || row.lastDate < me!.endOn) ? row.lastDate : null,
        next, registration, canJoin: Boolean(zoom && box) && registration !== "Failed" && next.status !== "Cancelled",
      };
    }))).filter(<T,>(item: T | null): item is T => item !== null);
    // The Attendance menu shows while a meeting is on, or once there's real history (not just cancelled days).
    if (p.peek === true) return { meetings, hasAttendance: meetings.length > 0 || Boolean(await records.findOne({ applicationId, effectiveStatus: { $ne: "Cancelled" } }, { projection: { _id: 1 } })) };
    const all = await records.find({ applicationId }).sort({ date: -1 }).limit(5000).toArray();
    const from = isDate(p.from) ? p.from : null, to = isDate(p.to) ? p.to : null;
    const statusFilter = typeof p.status === "string" && p.status && p.status !== "all" ? p.status : null;
    const filtered = all.filter(rec => (!from || rec.date >= from) && (!to || rec.date <= to) && (!statusFilter || rec.effectiveStatus === statusFilter));
    const pageSize = 20, page = Math.max(1, Math.min(500, Math.floor(Number(p.page) || 1)));
    const slice = filtered.slice((page - 1) * pageSize, page * pageSize);
    const titles = new Map((await sessions.find({ _id: { $in: slice.map(rec => rec.sessionId) } }, { projection: { title: 1, scheduledStartAt: 1, durationMinutes: 1 } }).toArray()).map(row => [row._id, row]));
    return {
      meetings,
      summary: summarizeAttendance(all.map(rec => ({ status: String(rec.effectiveStatus), required: rec.required !== false }))),
      history: {
        total: filtered.length, page, pageSize,
        items: slice.map(rec => {
          const session = titles.get(rec.sessionId);
          // Interns see their own connection times once final; never the calculated status before admins switch automatic decisions on.
          const metrics = rec.finalizedAt ? rec.metrics : null;
          return {
            id: rec._id, date: rec.date, title: session?.title || "", scheduledStartAt: session?.scheduledStartAt || null, durationMinutes: session?.durationMinutes ?? null,
            firstJoinAt: metrics?.firstJoinAt || null, lastLeaveAt: metrics?.lastLeaveAt || null, creditedSeconds: metrics?.creditedSeconds ?? null, percent: metrics?.percent ?? null,
            status: rec.effectiveStatus, required: rec.required !== false, note: rec.override?.status === "Excused" ? "Excused" : "",
          };
        }),
      },
      percentRule: ATTENDANCE_PERCENT_RULE,
      notice: "Only your connection to your Zoom meetings is recorded: when you join and leave. Your camera, screen and activity are never tracked. Clicking Join doesn’t count as attending; being connected does.",
    };
  }

  /** The intern's own personal join link, decrypted only for them. */
  async function join(actor: Principal, p: Record<string, any>) {
    const applicationId = actor.applicationId!;
    const row = await series.findOne({ _id: text(p.seriesId), active: true });
    const [me] = await members([applicationId]);
    if (!row || !me || !eligibleFor(row, me)) throw new DomainError("NOT_FOUND", "This meeting isn't available to you.");
    if (me.endOn && me.endOn < localDate(now(), row.timezone)) throw new DomainError("NOT_FOUND", "Your internship's meetings have ended.");
    if (!zoom || !box) throw new DomainError("SERVICE_UNAVAILABLE", "Meeting links aren't available yet. Please try again later.");
    await assertOpen(row, me);
    const regFilter = { seriesId: row._id, applicationId };
    let reg = await registrations.findOne(regFilter);
    const wanted = lower(reg?.emailOverride) || me.email;
    if (reg?.status !== "Registered" || lower(reg.email) !== wanted) {
      await ensureRegistered(row, applicationId).catch(error => logger?.warn("Registering an intern on request failed", { seriesId: row._id, applicationId, message: (error as Error).message }));
      reg = await registrations.findOne(regFilter);
    }
    if (!reg?.joinUrl) throw new DomainError("CONFLICT", reg?.lastError ? "We couldn't get your personal meeting link from Zoom yet. Your coordinator has been notified; please try again later." : "Your personal meeting link is being prepared. Please try again in a few minutes.");
    try { return { joinUrl: box.open(String(reg.joinUrl)) }; } catch {
      throw new DomainError("SERVICE_UNAVAILABLE", "Your meeting link couldn't be read. Please contact your coordinator.");
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------------------------

  const INTERN_METHODS = new Set(["attendance.mine", "attendance.join"]);
  const ADMIN_METHODS = new Set(["attendance.sessions", "attendance.session", "attendance.session.sync", "attendance.session.finalize", "attendance.session.cancel", "attendance.resolve", "attendance.record.correct", "attendance.series.autoDecisions", "attendance.series.switch", "attendance.report"]);
  const reasonOf = (value: unknown) => {
    const reason = text(value);
    if (reason.length < 3 || reason.length > 300) throw new DomainError("INVALID_REQUEST", "Give a short reason (3 to 300 characters).");
    return reason;
  };

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    if (INTERN_METHODS.has(method)) {
      if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in with your intern account.");
      return method === "attendance.mine" ? mine(actor, p) : join(actor, p);
    }
    if (!actor || !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required for attendance.");
    const nowIso = now().toISOString();
    const findSession = async (session?: ClientSession) => {
      const row = await sessions.findOne({ _id: text(p.sessionId) }, session ? { session } : {});
      if (!row) throw new DomainError("NOT_FOUND", "Meeting not found.");
      return row;
    };

    if (method === "attendance.sessions") {
      const row = await series.findOne({ _id: text(p.id) });
      if (!row) throw new DomainError("NOT_FOUND", "Meeting not found.");
      const filter: Record<string, unknown> = { seriesId: row._id };
      if (isDate(p.from) || isDate(p.to)) filter.date = { ...(isDate(p.from) ? { $gte: p.from } : {}), ...(isDate(p.to) ? { $lte: p.to } : {}) };
      const limit = Math.max(1, Math.min(120, Number(p.limit) || 30));
      return { items: (await sessions.find(filter).sort({ date: -1 }).limit(limit).toArray()).map(shapeSession), autoDecisions: Boolean(row.autoDecisions) };
    }
    if (method === "attendance.session") return sessionDetail(text(p.sessionId), SCHEDULES.includes(p.schedule) ? p.schedule : null, batchParam(p.batch));
    if (method === "attendance.report") return report({ ...p, scope: dataScope(p, actor) });

    if (method === "attendance.session.sync") {
      const session = await findSession();
      if (session.status === "Cancelled") throw new DomainError("CONFLICT", "This meeting is cancelled. Restore it first.");
      if (session.status === "Scheduled" && !(await instances.findOne({ sessionId: session._id }))) {
        if (!zoom) throw new DomainError("SERVICE_UNAVAILABLE", "Zoom isn't connected.");
        await attachPastInstances(session).catch(error => { throw new DomainError("SERVICE_UNAVAILABLE", error instanceof ZoomError ? error.message : "Zoom request failed."); });
        if (!(await instances.findOne({ sessionId: session._id }))) throw new DomainError("CONFLICT", "Zoom has no record of this meeting yet. If it hasn't happened, there's nothing to sync.");
      }
      if (session.status !== "Ended") await sessions.updateOne({ _id: session._id }, { $set: { status: "Ended", updatedAt: nowIso } });
      const result = await syncSession(session._id, { manual: true });
      await transact(key, actor, { method, params: p }, async tx => auditDecision(audit, tx, actor, "attendance.syncRequested", session._id, { date: session.date, ok: result.ok, message: result.message }));
      return { ...result, session: shapeSession((await sessions.findOne({ _id: session._id }))!) };
    }
    if (method === "attendance.session.finalize") {
      const reason = reasonOf(p.reason);
      const session = await findSession();
      if (session.status === "Cancelled") throw new DomainError("CONFLICT", "This meeting is cancelled. Restore it first.");
      if (session.status !== "Ended") await sessions.updateOne({ _id: session._id }, { $set: { status: "Ended", updatedAt: nowIso } });
      const result = await syncSession(session._id, { manual: true, acceptAvailable: true });
      if (!result.ok) throw new DomainError("CONFLICT", result.message);
      await transact(key, actor, { method, params: p }, async tx => auditDecision(audit, tx, actor, "attendance.sessionFinalized", session._id, { date: session.date, reason }));
      return { ...result, session: shapeSession((await sessions.findOne({ _id: session._id }))!) };
    }
    if (method === "attendance.session.cancel") {
      const reason = reasonOf(p.reason), restore = p.restore === true;
      const session = await findSession();
      if (restore) {
        if (session.status !== "Cancelled") throw new DomainError("CONFLICT", "This meeting isn't cancelled.");
        const hasInstances = Boolean(await instances.findOne({ sessionId: session._id }));
        await sessions.updateOne({ _id: session._id }, { $set: { status: hasInstances ? "Ended" : "Scheduled", cancel: null, syncStatus: session.finalizedAt ? "Completed" : "Pending", nextSyncAt: hasInstances && !session.finalizedAt ? nowIso : null, updatedAt: nowIso } });
        if (session.finalizedAt) await computeRecords(session._id); else await refreshEffective({ sessionId: session._id });
      } else {
        if (session.status === "Cancelled") throw new DomainError("CONFLICT", "This meeting is already cancelled.");
        await setCancelled(session, { source: "admin", by: actor.name, reason });
      }
      await transact(key, actor, { method, params: p }, async tx => auditDecision(audit, tx, actor, restore ? "attendance.sessionRestored" : "attendance.sessionCancelled", session._id, { date: session.date, reason }));
      return sessionDetail(session._id, null);
    }
    if (method === "attendance.resolve") {
      const session = await findSession();
      const groupKey = text(p.groupKey);
      if (!groupKey || groupKey.length > 300) throw new DomainError("INVALID_REQUEST", "Choose the participant to resolve.");
      const reason = text(p.reason).slice(0, 300);
      const clear = p.clear === true, guest = p.guest === true;
      const applicationId = clear || guest ? null : text(p.applicationId);
      if (!clear && !guest) {
        const known = await records.findOne({ sessionId: session._id, applicationId }) || (await members([applicationId!]))[0];
        if (!applicationId || !known) throw new DomainError("NOT_FOUND", "Choose an intern from this meeting.");
      }
      await transact(key, actor, { method, params: p }, async tx => {
        const _id = `${session._id}:${groupKey}`;
        if (clear) await resolutions.deleteOne({ _id }, { session: tx });
        else await resolutions.updateOne({ _id }, { $set: { sessionId: session._id, groupKey, applicationId, guest, reason, by: actor.name, at: nowIso } }, { session: tx, upsert: true });
        // A Zoom account ID an admin confirmed is remembered for this intern's future meetings.
        if (applicationId && groupKey.startsWith("zoom:")) await registrations.updateOne({ seriesId: session.seriesId, applicationId }, { $addToSet: { knownParticipantIds: groupKey.slice(5) } }, { session: tx });
        await auditDecision(audit, tx, actor, "attendance.identityResolved", session._id, { date: session.date, participant: groupKey.startsWith("email:") ? `email:${maskEmail(groupKey.slice(6))}` : groupKey.slice(0, 80), applicationId, guest, cleared: clear, reason });
      });
      if (session.finalizedAt) { await computeRecords(session._id); await startAutomaticResults(session._id); }
      return sessionDetail(session._id, null);
    }
    if (method === "attendance.record.correct") {
      const reason = reasonOf(p.reason);
      const clear = p.status === null || p.status === "" || p.clear === true;
      const status = clear ? null : (CORRECTABLE_STATUSES as readonly string[]).includes(p.status) ? p.status as string : undefined;
      if (status === undefined) throw new DomainError("INVALID_REQUEST", "Choose Present, Late, Partial, Absent or Excused.");
      const result = await transact(key, actor, { method, params: p }, async tx => {
        const rec = await records.findOne({ _id: text(p.recordId) }, { session: tx });
        if (!rec) throw new DomainError("NOT_FOUND", "Attendance record not found.");
        const session = await sessions.findOne({ _id: rec.sessionId }, { session: tx });
        const row = session ? await series.findOne({ _id: session.seriesId }, { session: tx }) : null;
        const override = status ? { status, reason, by: actor.name, byId: actor.id, at: nowIso } : null;
        const next = effectiveStatus({ override, cancelled: session?.status === "Cancelled", finalized: Boolean(session?.finalizedAt), autoDecisions: Boolean(row?.autoDecisions), calculated: rec.calculatedStatus || null });
        const correction = { at: nowIso, by: actor.name, from: rec.effectiveStatus, to: next, override: status, reason };
        await records.updateOne({ _id: rec._id }, { $set: { override, effectiveStatus: next, corrections: [...(rec.corrections || []), correction].slice(-50), updatedAt: nowIso } }, { session: tx });
        await auditDecision(audit, tx, actor, clear ? "attendance.correctionCleared" : "attendance.recordCorrected", rec.applicationId, { sessionId: rec.sessionId, date: rec.date, name: rec.member?.name || "", from: rec.effectiveStatus, to: next, reason });
        return { recordId: rec._id, sessionId: rec.sessionId, effectiveStatus: next };
      });
      await recount(result.sessionId);
      return result;
    }
    if (method === "attendance.series.autoDecisions") {
      const on = p.on === true, reason = reasonOf(p.reason);
      const row = await series.findOne({ _id: text(p.id) });
      if (!row) throw new DomainError("NOT_FOUND", "Meeting not found.");
      await transact(key, actor, { method, params: p }, async tx => {
        await series.updateOne({ _id: row._id }, { $set: { autoDecisions: on, autoDecisionsChangedAt: nowIso, autoDecisionsChangedBy: actor.name }, $unset: { autoDecisionsHold: "" } }, { session: tx });
        await auditDecision(audit, tx, actor, on ? "attendance.autoDecisionsOn" : "attendance.autoDecisionsOff", row._id, { title: row.title, reason });
      });
      const sessionsChanged = await refreshEffective({ seriesId: row._id, finalizedAt: { $exists: true } });
      return { autoDecisions: on, sessionsChanged };
    }
    if (method === "attendance.series.switch") {
      if (typeof p.on !== "boolean") throw new DomainError("INVALID_REQUEST", "Say whether meetings are on or off.");
      const reason = text(p.reason);
      if (reason.length > 300) throw new DomainError("INVALID_REQUEST", "Keep the note under 300 characters.");
      const row = await series.findOne({ _id: text(p.id) });
      if (!row) throw new DomainError("NOT_FOUND", "Meeting not found.");
      await transact(key, actor, { method, params: p }, async tx => auditDecision(audit, tx, actor, p.on ? "attendance.meetingsOn" : "attendance.meetingsOff", row._id, { title: row.title, ...(reason ? { reason } : {}) }));
      return switchMeetings(row, p.on, actor.name);
    }
    throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
  }

  /**
   * Closes standup rooms that are in the way: still open well after their end (a forgotten laptop), or
   * opened long before their time while another meeting on the account is on or about to start.
   */
  async function closeRooms(at = now()) {
    if (!zoom) return { closed: 0 };
    const nowMs = at.getTime(), before = JOIN_EARLY_MINUTES * MINUTE, after = CLOSE_AFTER_MINUTES * MINUTE;
    const open = await sessions.find({ openRoom: true, status: "In progress" }).limit(200).toArray();
    if (!open.length) return { closed: 0 };
    // Which meetings have the account now. A meeting whose host isn't known may be on it.
    const busy = (await series.find({ active: true }).toArray()).filter(row => {
      const date = localDate(nowMs, row.timezone), start = zonedTime(date, row.startTime, row.timezone);
      return !row.zoomDeletedAt && (row.days || []).includes(weekdayOf(date)) && nowMs >= start - before && nowMs < start + Number(row.durationMinutes) * MINUTE + after;
    });
    let closed = 0;
    for (const session of open) {
      const over = nowMs >= parse(session.scheduledEndAt)! + after, early = nowMs < parse(session.scheduledStartAt)! - before;
      if (!over) {
        if (!early) continue;
        const host = lower((await series.findOne({ _id: session.seriesId }, { projection: { hostEmail: 1 } }))?.hostEmail);
        if (!busy.some(row => row._id !== session.seriesId && (!row.hostEmail || lower(row.hostEmail) === host))) continue;
      }
      if ((parse(session.closeTriedAt) ?? 0) > nowMs - CLOSE_RETRY_MS) continue;
      await sessions.updateOne({ _id: session._id }, { $set: { closeTriedAt: iso(nowMs) } });
      try {
        await zoom.endMeeting(String(session.zoomMeetingId));
        await series.updateOne({ _id: session.seriesId, closeError: { $exists: true } }, { $unset: { closeError: "" } });
        closed++;
      } catch (error) {
        const message = error instanceof ZoomError ? error.message : "Zoom request failed.";
        await series.updateOne({ _id: session.seriesId }, { $set: { closeError: message } });
        logger?.warn("Closing a standup room failed", { sessionId: session._id, message });
      }
    }
    return { closed };
  }

  /** One background pass: apply events, close rooms in the way, plan sessions, recover missed ones, run due syncs. */
  async function tick(at = now()) {
    const events = await processEvents();
    await closeRooms(at);
    const planned = await planSessions(at);
    const recovered = await recover(at);
    const synced = await runDueSyncs(at);
    return { events, planned, recovered, synced };
  }

  return {
    initialize,
    supports: (method: string) => INTERN_METHODS.has(method) || ADMIN_METHODS.has(method),
    execute,
    tick,
    processEvents,
    planSessions,
    recover,
    runDueSyncs,
    syncSession,
    computeRecords,
    switchMeetings,
    replan,
    todaySettled,
    nextOccurrence,
    assertOpen,
    sessionDetail,
    shapeSession,
  };
}
