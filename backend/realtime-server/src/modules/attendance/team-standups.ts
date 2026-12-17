import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import type { DataScope } from "../../shared/test-scope";
import { can, isAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { ZoomError, type ZoomClient, type ZoomMeeting } from "../zoom/zoom-client";
import { localDate, weekdayOf } from "./attendance-calculator";
import type { createAttendanceRecords } from "./attendance-records";
import type { AttendanceMember } from "./attendance-setup";

/**
 * Team standups: one attendance meeting per team (`ATS-{teamId}`, with `teamId` on the series), set
 * up by the team's mentor or an admin.
 *
 * - Who attends is the team's current membership, so people who join or move are picked up (and
 *   people who leave lose their Zoom link) without anyone editing the meeting.
 * - The days, time and length are read from Zoom, never typed, so the portal and Zoom can't
 *   disagree and mark someone late or absent by mistake.
 * - A mentor only ever reaches teams they mentor, and can only connect a Zoom meeting they host:
 *   connecting turns registration on, which clears that meeting's existing registrations.
 * - Mentors see their team's attendance but can't correct it: absences can lead to warnings.
 */
export const STANDUP_LIMITS = { maxMinutes: 30, minDays: 3, minDaysSolo: 2, earliest: "08:00", latest: "21:00" } as const;
const POLICY = { graceMinutes: 5, minPercent: 80, minMinutes: 0, required: true };
const TIMEZONE = "Asia/Kolkata";
const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_NAMES: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const METHODS = new Set(["attendance.standup.get", "attendance.standup.preview", "attendance.standup.save", "attendance.standup.switch", "attendance.standup.session"]);

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const lower = (value: unknown) => text(value).toLowerCase();
export const standupIdOf = (teamId: string) => `ATS-${teamId}`;
const minutesOf = (time: string) => { const [hours, minutes] = time.split(":").map(Number); return hours! * 60 + minutes!; };
const localTime = (value: string) => new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
const mostCommon = (values: string[]) => [...new Set(values)].sort((a, b) => values.filter(value => value === b).length - values.filter(value => value === a).length)[0]!;

/** The days, time and length of a recurring Zoom meeting, from its upcoming occurrences. Exported for tests. */
export function scheduleFromZoom(meeting: ZoomMeeting, now: Date) {
  if (meeting.type !== 8) throw new DomainError("CONFLICT", "This isn't a recurring meeting with a fixed time. In Zoom, tick “Recurring meeting”, then choose Daily or Weekly and a set time.");
  const today = localDate(now, TIMEZONE);
  const upcoming = (meeting.occurrences || []).filter(item => item.status !== "deleted" && item.start_time && localDate(item.start_time, TIMEZONE) >= today);
  if (!upcoming.length) throw new DomainError("CONFLICT", "This Zoom meeting has no upcoming dates. Extend its end date in Zoom, then try again.");
  const found = new Set(upcoming.map(item => weekdayOf(localDate(item.start_time, TIMEZONE))));
  return {
    days: WEEK.filter(day => found.has(day)),
    startTime: mostCommon(upcoming.map(item => localTime(item.start_time))),
    durationMinutes: Number(meeting.duration) || Number(upcoming[0]!.duration) || 0,
    lastDate: upcoming.map(item => localDate(item.start_time, TIMEZONE)).sort().at(-1)!,
  };
}

/** What a mentor's standup must look like. Admins may go outside these. Exported for tests. */
export function standupProblem(schedule: { days: string[]; startTime: string; durationMinutes: number }, memberCount: number) {
  if (schedule.durationMinutes > STANDUP_LIMITS.maxMinutes) return `This Zoom meeting is ${schedule.durationMinutes} minutes long. Keep standups to ${STANDUP_LIMITS.maxMinutes} minutes or less: shorten it in Zoom, then try again.`;
  const minimum = memberCount === 1 ? STANDUP_LIMITS.minDaysSolo : STANDUP_LIMITS.minDays;
  if (schedule.days.length < minimum) return `This Zoom meeting runs on ${schedule.days.map(day => DAY_NAMES[day]).join(", ")}. A standup needs at least ${minimum} days a week: add days in Zoom, then try again.`;
  const start = minutesOf(schedule.startTime);
  if (start < minutesOf(STANDUP_LIMITS.earliest) || start + schedule.durationMinutes > minutesOf(STANDUP_LIMITS.latest)) return `This Zoom meeting starts at ${schedule.startTime} IST. Standups must be between ${STANDUP_LIMITS.earliest} and ${STANDUP_LIMITS.latest} IST.`;
  return null;
}

export function createTeamStandups({ collection, transact, zoom, linksReady, records, members, shapeSeries, register, now }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  zoom: ZoomClient | null;
  linksReady: boolean;
  records: ReturnType<typeof createAttendanceRecords>;
  members: (ids?: string[]) => Promise<AttendanceMember[]>;
  shapeSeries: (row: Row) => Record<string, any>;
  /** Starts registering the team with Zoom in the background. */
  register: (seriesId: string) => void;
  now: () => Date;
}) {
  const series = collection("attendance_series"), registrations = collection("attendance_registrations"), sessions = collection("attendance_sessions");
  const teams = collection("teams"), applications = collection("applications"), audit = collection("staff_audit");
  const notifications = collection("notifications"), events = collection("events");

  /** The team, if this person may run its standup: an admin, or the mentor assigned to this team. */
  async function teamFor(actor: Principal | null, teamId: unknown) {
    const team = await teams.findOne({ _id: text(teamId) });
    const mentor = actor?.role === "company" && actor.staffRole === "mentor" && (can(actor, "teams.read") || can(actor, "projects.read"));
    if (!actor || !(isAdmin(actor) || (mentor && team?.mentorId === actor.id))) throw new DomainError("FORBIDDEN", "Only this team's mentor or an admin can open its standup.");
    if (!team) throw new DomainError("NOT_FOUND", "This team no longer exists.");
    return team;
  }
  const isTestTeam = async (team: Row) => team.test === true || ((team.members || []).length > 0 && Boolean(await applications.findOne({ _id: { $in: team.members }, test: true }, { projection: { _id: 1 } })));

  async function tell(team: Row, title: string, body: string, session: ClientSession) {
    const ids = [...new Set((team.members || []) as string[])];
    if (!ids.length) return;
    const createdOn = now().toISOString();
    await notifications.insertMany(ids.map(applicationId => ({ _id: `NTF-${randomUUID()}`, recipientRole: "intern", applicationId, title, body, href: "/intern/portal/attendance", createdOn })), { session });
    await events.insertOne({ _id: `EVT-${randomUUID()}`, type: "attendance.standup", applicationIds: ids, createdAt: new Date() }, { session });
  }

  /** Reads the Zoom meeting and checks this person may connect it and that it works as a standup. */
  async function readMeeting(team: Row, zoomMeetingId: string, actor: Principal) {
    if (!/^\d{9,12}$/.test(zoomMeetingId)) throw new DomainError("INVALID_REQUEST", "Enter the Zoom meeting ID (9 to 12 digits, from the meeting's invite).");
    if (!zoom || !linksReady) throw new DomainError("SERVICE_UNAVAILABLE", "Zoom isn't connected to the portal yet. Ask an admin to finish the setup on the Attendance page.");
    const current = await series.findOne({ _id: standupIdOf(team._id) });
    const other = await series.findOne({ zoomMeetingId, _id: { $ne: standupIdOf(team._id) } }, { projection: { _id: 1 } });
    if (other) throw new DomainError("CONFLICT", "This Zoom meeting is already used for another meeting in the portal. Create a separate one for this team.");
    const unavailable = `We couldn't find a Zoom meeting with this ID that you host. It must be in the company's Zoom account and hosted by ${actor.email}. If someone else hosts it, ask an admin to connect it.`;
    let meeting: ZoomMeeting;
    try { meeting = await zoom.getMeeting(zoomMeetingId); } catch (error) {
      if (error instanceof ZoomError && (error.status === 404 || error.status === 400)) throw new DomainError("NOT_FOUND", isAdmin(actor) ? "Zoom has no meeting with this ID in the company's account." : unavailable);
      throw new DomainError("SERVICE_UNAVAILABLE", error instanceof ZoomError ? error.message : "Zoom request failed.");
    }
    // Someone else's meeting gives the same answer as one that doesn't exist. One an admin already
    // connected for this team can be refreshed by its mentor.
    const hosts = [meeting.host_email, ...String(meeting.settings?.alternative_hosts || "").split(/[;,]/)].map(lower).filter(Boolean);
    if (!isAdmin(actor) && current?.zoomMeetingId !== zoomMeetingId && !hosts.includes(lower(actor.email))) throw new DomainError("NOT_FOUND", unavailable);
    const schedule = scheduleFromZoom(meeting, now());
    const problem = isAdmin(actor) ? null : standupProblem(schedule, (team.members || []).length);
    if (problem) throw new DomainError("CONFLICT", problem);
    if (schedule.durationMinutes < 5 || schedule.durationMinutes > 480) throw new DomainError("CONFLICT", "The meeting must last 5 to 480 minutes. Change its length in Zoom.");
    const registrationOn = meeting.settings?.approval_type === 0 && meeting.settings?.registration_type === 3;
    return { meeting, schedule, registrationOn, current };
  }

  function assertReady(team: Row) {
    if (team.status !== "Active") throw new DomainError("CONFLICT", "Restore this team before setting up its standup.");
    if (!(team.members || []).length) throw new DomainError("CONFLICT", "Add members to this team first.");
    if (!(team.projectIds || []).length) throw new DomainError("CONFLICT", "Assign a project to this team first. Standups start once there's work to talk about.");
  }

  async function expectedOf(team: Row) {
    const ids = (team.members || []) as string[];
    return ids.length ? (await members(ids)).filter(member => member.teamId === team._id) : [];
  }

  async function view(team: Row) {
    const row = await series.findOne({ _id: standupIdOf(team._id) });
    const base = {
      team: { id: team._id, name: team.name, status: team.status, mentorName: team.mentorName || null, memberCount: (team.members || []).length, hasProject: Boolean((team.projectIds || []).length) },
      zoomReady: Boolean(zoom && linksReady), limits: STANDUP_LIMITS,
    };
    if (!row) return { ...base, standup: null, sessions: [] };
    const [expected, regs, recent] = await Promise.all([
      expectedOf(team), registrations.find({ seriesId: row._id }, { projection: { applicationId: 1, status: 1, lastError: 1 } }).toArray(),
      sessions.find({ seriesId: row._id }).sort({ date: -1 }).limit(10).toArray(),
    ]);
    const regBy = new Map(regs.map(reg => [String(reg.applicationId), reg]));
    const shaped = shapeSeries(row);
    return {
      ...base,
      standup: {
        id: row._id, title: row.title, zoomMeetingId: row.zoomMeetingId, hostEmail: row.hostEmail || "", startTime: row.startTime, durationMinutes: row.durationMinutes, days: row.days || [], lastDate: row.lastDate || null,
        policy: shaped.policy, active: shaped.active, activeChangedAt: shaped.activeChangedAt, activeChangedBy: shaped.activeChangedBy, autoDecisions: shaped.autoDecisions, updatedAt: shaped.updatedAt, updatedBy: shaped.updatedBy,
        expected: expected.length, registered: expected.filter(member => regBy.get(member.applicationId)?.status === "Registered").length,
        failed: expected.filter(member => regBy.get(member.applicationId)?.status === "Failed").map(member => ({ applicationId: member.applicationId, name: member.name, message: String(regBy.get(member.applicationId)?.lastError || "") })),
        registrationError: row.registrationError || null,
        next: row.active && team.status === "Active" && expected.length ? await records.nextOccurrence(row, now().getTime(), { startOn: null, endOn: null }) : null,
      },
      sessions: recent.map(records.shapeSession).map(({ id, date, status, scheduledStartAt, cancel, counts, calculatedCounts, finalizedAt, syncStatus, unresolvedCount, scheduled }) => ({ id, date, status, scheduledStartAt, cancelReason: cancel?.reason || null, counts, calculatedCounts, final: Boolean(finalizedAt), syncStatus, unresolvedCount, scheduled })),
    };
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    const team = await teamFor(actor, p.teamId);
    const who = actor!;
    if (method === "attendance.standup.get") return view(team);

    if (method === "attendance.standup.preview") {
      assertReady(team);
      const { meeting, schedule, registrationOn, current } = await readMeeting(team, text(p.zoomMeetingId).replace(/\s+/g, ""), who);
      return { topic: meeting.topic || "", hostEmail: meeting.host_email || "", ...schedule, registrationOn, expected: (await expectedOf(team)).length, replaces: Boolean(current && current.zoomMeetingId !== text(p.zoomMeetingId).replace(/\s+/g, "")) };
    }

    if (method === "attendance.standup.save") {
      assertReady(team);
      const zoomMeetingId = text(p.zoomMeetingId).replace(/\s+/g, ""), title = text(p.title) || `${team.name} standup`;
      if (title.length > 120) throw new DomainError("INVALID_REQUEST", "Keep the title to 120 characters.");
      const { meeting, schedule, registrationOn, current } = await readMeeting(team, zoomMeetingId, who);
      // Interns each get their own link for their own dates. Turning this on makes Zoom delete the
      // meeting's existing registrations, so ours are made again below.
      if (!registrationOn) {
        try { await zoom!.updateMeeting(zoomMeetingId, { settings: { approval_type: 0, registration_type: 3 } }); }
        catch (error) { throw new DomainError("SERVICE_UNAVAILABLE", error instanceof ZoomError ? error.message : "Zoom request failed."); }
      }
      const nowIso = now().toISOString(), _id = standupIdOf(team._id), { lastDate, ...times } = schedule;
      const newMeeting = current?.zoomMeetingId !== zoomMeetingId;
      const moved = Boolean(current) && (newMeeting || current!.startTime !== times.startTime || current!.durationMinutes !== times.durationMinutes || String(current!.days) !== String(times.days));
      const audience = await isTestTeam(team) ? "test" : "real";
      const saved = await transact(key, who, { method, params: p }, async session => {
        await series.updateOne({ _id }, {
          $set: {
            teamId: team._id, title, zoomMeetingId, hostEmail: lower(meeting.host_email), ...times, lastDate, audience, updatedAt: nowIso, updatedBy: who.name,
            // New times apply from now on; a meeting time that has already passed today isn't expected.
            ...(moved ? { activeSince: nowIso, reregister: true } : {}),
          },
          $setOnInsert: { description: "", timezone: TIMEZONE, eligibility: { batches: [], schedules: [] }, policy: POLICY, active: true, createdAt: nowIso, createdBy: who.name },
        }, { session, upsert: true });
        if (current && (newMeeting || !registrationOn)) await registrations.updateMany({ seriesId: _id }, { $set: { status: "Not registered", registrantId: null, joinUrl: null, windowKey: null, occurrenceIds: [], lastError: null, updatedAt: nowIso, ...(newMeeting ? { attemptLog: [] } : {}) } }, { session });
        await auditDecision(audit, session, who, current ? "attendance.standupUpdated" : "attendance.standupCreated", _id, { title, team: team.name, zoomMeetingId });
        const when = `${times.days.map(day => DAY_NAMES[day]).join(", ")} at ${times.startTime} IST`;
        if (!current) await tell(team, `${team.name} has a standup`, `Your team meets ${when} for ${times.durationMinutes} minutes. Join from your Attendance page with your own link.`, session);
        else if (moved && current.active) await tell(team, `${team.name}'s standup has changed`, `Your team now meets ${when} for ${times.durationMinutes} minutes. Use Join on your Attendance page; older links may stop working.`, session);
        return { id: _id };
      });
      if (moved) await records.replan(_id);
      register(_id);
      return { ...saved, ...(await view(team)) };
    }

    const row = await series.findOne({ _id: standupIdOf(team._id) });
    if (!row) throw new DomainError("NOT_FOUND", "This team has no standup yet.");

    if (method === "attendance.standup.switch") {
      if (typeof p.on !== "boolean") throw new DomainError("INVALID_REQUEST", "Say whether standups are on or off.");
      const reason = text(p.reason);
      if (reason.length > 300) throw new DomainError("INVALID_REQUEST", "Keep the note under 300 characters.");
      if (p.on) assertReady(team);
      if (Boolean(row.active) === p.on) return view(team);
      await transact(key, who, { method, params: p }, async session => {
        await auditDecision(audit, session, who, p.on ? "attendance.meetingsOn" : "attendance.meetingsOff", row._id, { title: row.title, ...(reason ? { reason } : {}) });
        await tell(team, p.on ? `${team.name}'s standups are back on` : `${team.name}'s standups are paused`, p.on ? "Your next standup is on your Attendance page." : "You don't need to join until your mentor turns them back on.", session);
      });
      await records.switchMeetings(row, p.on, who.name);
      if (p.on) register(row._id);
      return view(team);
    }

    if (method === "attendance.standup.session") {
      const found = await sessions.findOne({ _id: text(p.sessionId), seriesId: row._id }, { projection: { _id: 1 } });
      if (!found) throw new DomainError("NOT_FOUND", "Meeting not found.");
      const detail = await records.sessionDetail(found._id, null);
      // Only what a mentor needs: no Zoom identities, emails or sync logs.
      return {
        session: { id: detail.session.id, date: detail.session.date, status: detail.session.status, scheduledStartAt: detail.session.scheduledStartAt, cancelReason: detail.session.cancel?.reason || null, syncStatus: detail.session.syncStatus },
        final: detail.final, unidentified: detail.unresolved.length,
        items: detail.items.map(item => ({
          applicationId: item.applicationId, name: item.name, expected: item.expected, connectedNow: item.connectedNow,
          status: item.effectiveStatus, calculatedStatus: item.calculatedStatus || (item.provisionalStatus && item.provisionalStatus !== "Absent" ? item.provisionalStatus : null),
          firstJoinAt: item.metrics?.firstJoinAt || null, creditedSeconds: item.metrics?.creditedSeconds ?? null, excusedOrCorrected: Boolean(item.override),
        })),
      };
    }
    throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
  }

  /** Every active team and its standup, for the admin's Attendance page. */
  async function overview(scope: DataScope) {
    const rows = await series.find({ teamId: { $exists: true } }, { projection: { _id: 1, teamId: 1 } }).toArray();
    const all = await teams.find({ $or: [{ status: "Active" }, { _id: { $in: rows.map(row => String(row.teamId)) } }] }, { projection: { name: 1, batch: 1, status: 1, members: 1, projectIds: 1, mentorName: 1, test: 1 } }).limit(2000).toArray();
    const testIds = new Set((await applications.find({ test: true }, { projection: { _id: 1 } }).toArray()).map(row => String(row._id)));
    const has = new Set(rows.map(row => String(row.teamId)));
    return all
      .filter(team => (team.test === true || (team.members || []).some((id: string) => testIds.has(id))) === (scope === "test"))
      .map(team => ({ id: team._id, name: team.name, batch: team.batch || "", status: team.status, mentorName: team.mentorName || null, memberCount: (team.members || []).length, hasProject: Boolean((team.projectIds || []).length), seriesId: has.has(team._id) ? standupIdOf(team._id) : null }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  return { supports: (method: string) => METHODS.has(method), execute, overview };
}
