import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import type { DataScope } from "../../shared/test-scope";
import { can, isAdmin } from "../access/policy";
import { isMentoring } from "../access/mentor-scope";
import { auditDecision } from "../audit/decision-audit";
import { ZoomError, meetingGone, type ZoomClient, type ZoomMeeting } from "../zoom/zoom-client";
import { addDays, localDate, weekdayOf } from "./attendance-calculator";
import { EXTEND_WITHIN_DATES, STANDUP_LIMITS, clashes, freeTime, minutesOf, orderDays, planTimes, slotProblem, standupDates, zoomMeeting, type Slot } from "./standup-scheduler";
import type { createAttendanceRecords } from "./attendance-records";
import type { AttendanceMember } from "./attendance-setup";

/**
 * Team standups: one attendance meeting per team (`ATS-{teamId}`, with `teamId` on the series), set
 * up by the team's mentor or an admin.
 *
 * Two ways to hold one:
 * - The portal runs it (`managed`). A team has a standup *plan* (days, time, length: `standup_plans`).
 *   Once the team has members, a mentor and a project, the minute job creates the Zoom meeting on
 *   the company's account, and from then on the portal changes, extends and deletes it. Nobody
 *   hosts: everyone, the mentor too, joins with their own link.
 * - The mentor's own Zoom meeting. Its days, time and length are read from Zoom, never typed, so the
 *   portal and Zoom can't disagree; changes made in Zoom are picked up every hour.
 *
 * Either way:
 * - Who attends is the team's current membership, so people who join or move are picked up (and
 *   people who leave lose their Zoom link) without anyone editing the meeting.
 * - A mentor only ever reaches teams they mentor, and can only connect a Zoom meeting they host:
 *   connecting turns registration on, which clears that meeting's existing registrations.
 * - Mentors see their team's attendance but can't correct it: absences can lead to warnings.
 */
export { STANDUP_LIMITS };
const POLICY = { graceMinutes: 5, minPercent: 80, minMinutes: 0, required: true };
/** With nobody hosting, one person dropping in for a minute mustn't count as the standup. */
const managedPolicy = (durationMinutes: number) => ({ ...POLICY, minMinutes: Math.min(durationMinutes, Math.max(5, Math.round(durationMinutes / 3))) });
/** What a new standup is offered as. */
const USUAL = { days: ["mon", "tue", "wed", "thu", "fri"], durationMinutes: 15, startTime: "10:00" };
const SETTINGS_ID = "standups", MINUTE = 60_000, APPLY_LEASE_MS = 3 * MINUTE, APPLY_PER_PASS = 5, MAX_PLANS = 200;
/** Zoom is left alone this long before a standup when nobody asked for the change (new links would go out). */
const QUIET_MS = 2 * 60 * MINUTE;
const TIMEZONE = "Asia/Kolkata";
const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_NAMES: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const METHODS = new Set(["attendance.standup.get", "attendance.standup.preview", "attendance.standup.save", "attendance.standup.switch", "attendance.standup.session", "attendance.standup.schedule", "attendance.standup.free", "attendance.standup.join", "attendance.standup.cancelPlan"]);
const ADMIN_METHODS = new Set(["attendance.standups.host", "attendance.standups.times", "attendance.standups.save"]);

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const lower = (value: unknown) => text(value).toLowerCase();
export const standupIdOf = (teamId: string) => `ATS-${teamId}`;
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

const whenText = (slot: Slot) => `${slot.days.map(day => DAY_NAMES[day]).join(", ")} at ${slot.startTime} IST`;
const dayText = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const sameSlot = (a: Slot, b: Slot) => a.startTime === b.startTime && a.durationMinutes === b.durationMinutes && String(a.days) === String(b.days);
export type StandupPlan = Slot & { teamId: string; memberCount: number };

/** What a mentor's own Zoom meeting must look like. Admins may go outside these. Exported for tests. */
export function standupProblem(schedule: { days: string[]; startTime: string; durationMinutes: number }, memberCount: number) {
  if (schedule.durationMinutes > STANDUP_LIMITS.maxMinutes) return `This Zoom meeting is ${schedule.durationMinutes} minutes long. Keep standups to ${STANDUP_LIMITS.maxMinutes} minutes or less: shorten it in Zoom, then try again.`;
  const minimum = memberCount === 1 ? STANDUP_LIMITS.minDaysSolo : STANDUP_LIMITS.minDays;
  if (schedule.days.length < minimum) return `This Zoom meeting runs on ${schedule.days.map(day => DAY_NAMES[day]).join(", ")}. A standup needs at least ${minimum} days a week: add days in Zoom, then try again.`;
  const start = minutesOf(schedule.startTime);
  if (start < minutesOf(STANDUP_LIMITS.earliest) || start + schedule.durationMinutes > minutesOf(STANDUP_LIMITS.latest)) return `This Zoom meeting starts at ${schedule.startTime} IST. Standups must be between ${STANDUP_LIMITS.earliest} and ${STANDUP_LIMITS.latest} IST.`;
  return null;
}

export function createTeamStandups({ collection, transact, zoom, linksReady, records, members, shapeSeries, register, openLink, mentorLink, now, logger }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  zoom: ZoomClient | null;
  linksReady: boolean;
  records: ReturnType<typeof createAttendanceRecords>;
  members: (ids?: string[]) => Promise<AttendanceMember[]>;
  shapeSeries: (row: Row) => Record<string, any>;
  /** Starts registering the team with Zoom in the background. */
  register: (seriesId: string) => void;
  /** Decrypts a stored join link. */
  openLink: (sealed: string) => string;
  /** Gives the team's mentor their own link, if they don't have a current one. */
  mentorLink: (seriesId: string) => Promise<void>;
  now: () => Date;
  logger?: { warn: (message: string, data?: Record<string, unknown>) => void };
}) {
  const series = collection("attendance_series"), registrations = collection("attendance_registrations"), sessions = collection("attendance_sessions");
  const teams = collection("teams"), projects = collection("projects"), applications = collection("applications"), audit = collection("staff_audit");
  const notifications = collection("notifications"), events = collection("events");
  const plans = collection("standup_plans"), settings = collection("settings");
  const zoomText = (error: unknown) => (error instanceof ZoomError || error instanceof DomainError ? error.message : "Zoom request failed.");

  /** The team, if this person may run its standup: an admin, or the mentor assigned to this team. */
  async function teamFor(actor: Principal | null, teamId: unknown) {
    const team = await teams.findOne({ _id: text(teamId) });
    const mentor = isMentoring(actor) && (can(actor, "teams.read") || can(actor, "projects.read"));
    if (!actor || !(isAdmin(actor) || (mentor && team?.mentorId === actor.id))) throw new DomainError("FORBIDDEN", "Only this team's mentor or an admin can open its standup.");
    if (!team) throw new DomainError("NOT_FOUND", "This team no longer exists.");
    return (await withProjects([team]))[0]!;
  }
  const isTestTeam = async (team: Row) => team.test === true || ((team.members || []).length > 0 && Boolean(await applications.findOne({ _id: { $in: team.members }, test: true }, { projection: { _id: 1 } })));

  async function tell(team: Row, title: string, body: string, session: ClientSession) {
    const ids = [...new Set((team.members || []) as string[])];
    if (!ids.length) return;
    const createdOn = now().toISOString();
    await notifications.insertMany(ids.map(applicationId => ({ _id: `NTF-${randomUUID()}`, recipientRole: "intern", applicationId, title, body, href: "/intern/portal/attendance", createdOn })), { session });
    await events.insertOne({ _id: `EVT-${randomUUID()}`, type: "attendance.standup", applicationIds: ids, createdAt: new Date() }, { session });
  }

  // ---------------------------------------------------------------------------------------------
  // Standups the portal runs
  // ---------------------------------------------------------------------------------------------

  /** The Zoom account that hosts them, chosen by an admin. */
  const hostOf = async (session?: ClientSession) => lower((await settings.findOne({ _id: SETTINGS_ID }, session ? { session } : {}))?.hostEmail);

  /**
   * Every time already used on the company's Zoom account: all meetings the portal knows there
   * (paused standups too, since they still exist in Zoom) and standups waiting to be created. A
   * meeting whose host the portal doesn't know is assumed to be on it. Archived teams don't meet,
   * and nor does a batch meeting whose Meetings switch is off.
   */
  async function takenSlots(host: string, exceptTeams: string[] = [], session?: ClientSession): Promise<Slot[]> {
    const options = session ? { session } : {};
    // One after the other: a transaction can't run two reads at once.
    const rows = await series.find({}, options).toArray(), waiting = await plans.find({ status: { $ne: "applied" } }, options).toArray();
    const active = new Set((await teams.find({ _id: { $in: [...waiting.map(plan => plan._id), ...rows.map(row => String(row.teamId || "")).filter(Boolean)] }, status: "Active" }, { ...options, projection: { _id: 1 } }).toArray()).map(team => team._id));
    return [
      ...rows.filter(row => !exceptTeams.includes(String(row.teamId)) && (row.teamId ? active.has(String(row.teamId)) : Boolean(row.active)) && !row.zoomDeletedAt && (!row.hostEmail || lower(row.hostEmail) === host)),
      ...waiting.filter(plan => !exceptTeams.includes(plan._id) && active.has(plan._id)),
    ].map(row => ({ days: row.days || [], startTime: String(row.startTime), durationMinutes: Number(row.durationMinutes) }));
  }

  const readSlot = (p: Record<string, any>): Slot => ({ days: orderDays(p.days), startTime: text(p.startTime), durationMinutes: Number(p.durationMinutes) });
  function assertFree(slot: Slot, taken: Slot[], whose = "") {
    if (!taken.some(other => clashes(slot, other))) return;
    const next = freeTime({ ...slot, from: slot.startTime, taken });
    throw new DomainError("CONFLICT", `${whose}${slot.startTime} is too close to another meeting on the company's Zoom account. ${next ? `The next free time is ${next}.` : "There's no free time left on those days: choose other days or a shorter standup."}`);
  }

  /**
   * The teams with the projects that count for their standup. An intern working alone can have a
   * project of their own (from the library, say) that was never given to their team of one.
   */
  async function withProjects<T extends Row>(rows: T[], session?: ClientSession): Promise<T[]> {
    const alone = rows.filter(team => (team.members || []).length === 1 && !(team.projectIds || []).length).map(team => String(team.members[0]));
    if (!alone.length) return rows;
    const own = await projects.find({ team: { $in: alone }, status: { $ne: "Completed" } }, { ...(session ? { session } : {}), projection: { team: 1 } }).toArray();
    return rows.map(team => {
      const found = (team.members || []).length === 1 && !(team.projectIds || []).length ? own.filter(project => (project.team || []).includes(team.members[0])) : [];
      return found.length ? { ...team, projectIds: found.map(project => project._id) } : team;
    });
  }

  /** What a team still needs before its standup can start. */
  const missing = (team: Row) => [!(team.members || []).length && "members", !team.mentorId && "a mentor", !(team.projectIds || []).length && "a project"].filter(Boolean) as string[];

  function requirePortal() {
    if (!zoom || !linksReady) throw new DomainError("SERVICE_UNAVAILABLE", "Zoom isn't connected to the portal yet. Ask an admin to finish the setup on the Attendance page.");
    return zoom;
  }
  async function requireHost(session?: ClientSession) {
    const host = await hostOf(session);
    if (!host) throw new DomainError("CONFLICT", "An admin first needs to choose the Zoom account that hosts standups, on the Attendance page.");
    return host;
  }

  /**
   * Stores standup plans in the caller's transaction (so building teams and planning their standups
   * succeed or fail together). Every save touches the settings row, so two people saving at once
   * can't be given the same time.
   */
  async function planMany(items: (StandupPlan & { title: string })[], actor: Principal, session: ClientSession) {
    requirePortal();
    if (items.length > MAX_PLANS) throw new DomainError("INVALID_REQUEST", `Plan up to ${MAX_PLANS} standups at a time.`);
    const host = await requireHost(session), nowIso = now().toISOString();
    await settings.updateOne({ _id: SETTINGS_ID }, { $inc: { revision: 1 } }, { session });
    const taken = await takenSlots(host, items.map(item => item.teamId), session);
    for (const item of items) {
      const slot: Slot = { days: item.days, startTime: item.startTime, durationMinutes: item.durationMinutes }, whose = items.length > 1 ? `${item.title}: ` : "";
      const problem = slotProblem(slot, item.memberCount);
      if (problem) throw new DomainError("INVALID_REQUEST", `${whose}${problem}`);
      assertFree(slot, taken, whose);
      taken.push(slot);
      await plans.updateOne({ _id: item.teamId }, {
        $set: { ...slot, title: item.title, status: "waiting", attempts: 0, nextAttemptAt: nowIso, error: null, by: { id: actor.id, name: actor.name }, updatedAt: nowIso },
        $inc: { revision: 1 }, $setOnInsert: { leaseUntil: null, createdAt: nowIso },
      }, { session, upsert: true });
      await auditDecision(audit, session, actor, "attendance.standupPlanned", standupIdOf(item.teamId), { title: item.title, when: whenText(slot), minutes: slot.durationMinutes });
    }
    return { planned: items.length };
  }

  /**
   * Creates or changes the team's Zoom meeting to match its plan. Safe to call any time: it does
   * nothing while the team isn't ready, and only one run works on a team at once.
   */
  async function apply(teamId: string) {
    if (!zoom || !linksReady) return;
    const at = now();
    const plan = await plans.findOneAndUpdate(
      { _id: teamId, status: { $in: ["waiting", "failed"] }, $or: [{ leaseUntil: null }, { leaseUntil: { $lt: at.toISOString() } }] },
      { $set: { leaseUntil: new Date(at.getTime() + APPLY_LEASE_MS).toISOString() } }, { returnDocument: "after" },
    );
    if (!plan) return;
    try {
      const found = await teams.findOne({ _id: teamId }), team = found && (await withProjects([found]))[0]!;
      if (!team || team.status !== "Active" || missing(team).length) { await plans.updateOne({ _id: teamId }, { $set: { leaseUntil: null } }); return; }
      await build(team, { days: plan.days, startTime: plan.startTime, durationMinutes: plan.durationMinutes }, String(plan.title), String(plan.by?.name || ""));
      // Changed again while this ran: it stays waiting, and the next pass applies the newer plan.
      await plans.updateOne({ _id: teamId, revision: plan.revision }, { $set: { status: "applied", appliedAt: now().toISOString() } });
      await plans.updateOne({ _id: teamId }, { $set: { leaseUntil: null, error: null, attempts: 0 } });
    } catch (error) {
      const attempts = Number(plan.attempts || 0) + 1;
      await plans.updateOne({ _id: teamId, revision: plan.revision }, { $set: { status: "failed", error: zoomText(error), attempts, nextAttemptAt: new Date(now().getTime() + Math.min(60, 2 ** attempts) * MINUTE).toISOString() } });
      await plans.updateOne({ _id: teamId }, { $set: { leaseUntil: null } });
      logger?.warn("Setting up a team's standup failed", { teamId, attempts, message: error instanceof Error ? error.message : "" });
    }
  }

  /** The Zoom calls and the saved standup behind `apply` and `extend`. */
  async function build(team: Row, slot: Slot, title: string, by: string, extend = false) {
    const host = await requireHost(), at = now(), nowIso = at.toISOString(), _id = standupIdOf(team._id);
    const [current, people] = await Promise.all([series.findOne({ _id }), expectedOf(team)]);
    if (!people.length) throw new DomainError("CONFLICT", "Nobody on this team is on an active internship, so there's no standup to hold.");
    // One standup a day: once today's is settled, a new time starts on the next standup day.
    const today = localDate(at, TIMEZONE), from = await records.todaySettled(_id) ? addDays(today, 1) : today, starts = people.map(person => person.startOn || from).sort();
    // An intern without an end date keeps the standup going as long as Zoom allows.
    const endOn = people.every(person => person.endOn) ? people.map(person => person.endOn!).sort().at(-1)! : null;
    const dates = standupDates({ slot, at, timezone: TIMEZONE, startOn: starts[0]! > from ? starts[0]! : from, endOn });
    if (!dates) throw new DomainError("CONFLICT", "Everyone's internship ends before the first standup on those days.");
    const live = current?.managed && !current.zoomDeletedAt && lower(current.hostEmail) === host ? current : null;
    const moved = Boolean(live) && !sameSlot(live as unknown as Slot, slot), longer = Boolean(live) && extend;
    const body = zoomMeeting({ title, slot, ...dates, timezone: TIMEZONE });
    let zoomMeetingId = live ? String(live.zoomMeetingId) : "", created = false;
    if (live) {
      try {
        // Zoom drops everyone's registration when the dates change, so a new title alone leaves them be.
        if (moved || longer) await zoom!.updateMeeting(zoomMeetingId, body);
        else if (live.title !== title) await zoom!.updateMeeting(zoomMeetingId, { topic: title });
      } catch (error) {
        if (!meetingGone(error)) throw error;
        zoomMeetingId = ""; // someone deleted it in Zoom
      }
    }
    if (!zoomMeetingId) {
      const meeting = await zoom!.createMeeting(host, body);
      if (!meeting?.id) throw new ZoomError("Zoom didn't return the new meeting.", 200);
      zoomMeetingId = String(meeting.id); created = true;
    }
    // The meeting this replaces, when the portal made it. A mentor's own meeting is theirs to delete.
    const replaced = created && current?.managed && !current.zoomDeletedAt && current.zoomMeetingId !== zoomMeetingId ? [String(current.zoomMeetingId)] : [];
    try {
      await transact(`standup-apply-${randomUUID()}`, null, { teamId: team._id, zoomMeetingId, revision: nowIso }, session => store({
        team, current, session, by, newMeeting: created, dropLinks: created, moved: created ? Boolean(current) : moved, relink: longer, replaced, startsOn: from > today ? dates.first : null,
        values: { title, zoomMeetingId, hostEmail: host, ...slot, lastDate: live && !created && !moved && !longer ? String(live.lastDate) : dates.last, managed: true, policy: managedPolicy(slot.durationMinutes) },
      }));
    } catch (error) {
      if (created) await zoom!.deleteMeeting(zoomMeetingId).catch(() => undefined);
      throw error;
    }
    if (created ? current : moved) await records.replan(_id);
    register(_id);
  }

  /** Saves the standup and tells the team, inside a transaction. Shared by both kinds. */
  async function store({ team, current, session, by, values, newMeeting, dropLinks, moved, relink = false, replaced = [], startsOn = null }: {
    team: Row; current: Row | null; session: ClientSession; by: string; values: Slot & { title: string; zoomMeetingId: string; hostEmail: string; lastDate: string; managed: boolean; policy: typeof POLICY };
    newMeeting: boolean; dropLinks: boolean; moved: boolean; relink?: boolean; replaced?: string[];
    /** The first day at the new time, when that isn't simply the next one at this hour. */
    startsOn?: string | null;
  }) {
    const nowIso = now().toISOString(), _id = standupIdOf(team._id);
    await series.updateOne({ _id }, {
      $set: {
        teamId: team._id, ...values, audience: await isTestTeam(team) ? "test" : "real", updatedAt: nowIso, updatedBy: by,
        // New times apply from now on; a meeting time that has already passed today isn't expected.
        ...(moved ? { activeSince: nowIso } : {}), ...(moved || relink ? { reregister: true } : {}),
        ...(replaced.length || current?.zoomToDelete?.length ? { zoomToDelete: [...(current?.zoomToDelete || []), ...replaced] } : {}),
        ...(newMeeting ? { mentorLink: null } : {}),
        // Zoom's dates as last read are out of date now; the next registration reads them again.
        ...(newMeeting || moved || relink ? { meetingDates: null } : {}),
      },
      $setOnInsert: { description: "", timezone: TIMEZONE, eligibility: { batches: [], schedules: [] }, active: true, createdAt: nowIso, createdBy: by },
      $unset: { zoomDeletedAt: "", registrationError: "" },
    }, { session, upsert: true });
    if (current && dropLinks) await registrations.updateMany({ seriesId: _id }, { $set: { status: "Not registered", registrantId: null, joinUrl: null, windowKey: null, occurrenceIds: [], lastError: null, updatedAt: nowIso, ...(newMeeting ? { attemptLog: [] } : {}) } }, { session });
    if (!current) await tell(team, `${team.name} has a standup`, `Your team meets ${whenText(values)} for ${values.durationMinutes} minutes. Join from your Attendance page with your own link.`, session);
    else if (moved && current.active) await tell(team, `${team.name}'s standup has changed`, `${startsOn ? `From ${dayText(startsOn)}, your` : "Your"} team ${startsOn ? "meets" : "now meets"} ${whenText(values)} for ${values.durationMinutes} minutes. Use Join on your Attendance page; older links may stop working.`, session);
  }

  /**
   * One background pass: creates standups that are due, and deletes Zoom meetings no longer needed
   * (an archived team's, or one that was replaced) once their last attendance is in.
   */
  async function maintain(at = now()) {
    if (!zoom || !linksReady) return { applied: 0, deleted: 0 };
    const nowIso = at.toISOString();
    const due = (await plans.find({ status: { $in: ["waiting", "failed"] } }).sort({ createdAt: 1 }).limit(2000).toArray()).filter(plan => !plan.nextAttemptAt || plan.nextAttemptAt <= nowIso);
    const ready = due.length ? (await withProjects(await teams.find({ _id: { $in: due.map(plan => plan._id) }, status: "Active" }).toArray())).filter(team => !missing(team).length) : [];
    const turn = due.filter(plan => ready.some(team => team._id === plan._id)).slice(0, APPLY_PER_PASS);
    for (const plan of turn) await apply(plan._id);

    let deleted = 0;
    const managed = await series.find({ $or: [{ managed: true }, { "zoomToDelete.0": { $exists: true } }] }).toArray();
    const archived = new Set((await teams.find({ _id: { $in: managed.map(row => String(row.teamId)) }, status: { $ne: "Active" } }, { projection: { _id: 1 } }).toArray()).map(team => team._id));
    for (const row of managed) {
      const ended = row.managed && archived.has(String(row.teamId)) && !row.zoomDeletedAt, ids: string[] = [...(row.zoomToDelete || []), ...(ended ? [String(row.zoomMeetingId)] : [])];
      if (!ids.length) continue;
      if (await sessions.findOne({ seriesId: row._id, $or: [{ status: "In progress" }, { status: "Ended", syncStatus: { $in: ["Pending", "Processing", "Failed"] } }] })) continue;
      for (const id of ids) {
        try { await zoom.deleteMeeting(id); } catch (error) {
          logger?.warn("Deleting a standup's Zoom meeting failed", { seriesId: row._id, message: zoomText(error) });
          continue;
        }
        deleted++;
        if (id !== String(row.zoomMeetingId)) { await series.updateOne({ _id: row._id }, { $pull: { zoomToDelete: id } } as any); continue; }
        await series.updateOne({ _id: row._id }, { $set: { zoomDeletedAt: nowIso, mentorLink: null } });
        await registrations.updateMany({ seriesId: row._id }, { $set: { status: "Not registered", registrantId: null, joinUrl: null, windowKey: null, occurrenceIds: [], updatedAt: nowIso } });
        // If the team is restored, its standup is created again at the same time.
        await plans.updateOne({ _id: String(row.teamId) }, {
          $set: { days: row.days, startTime: row.startTime, durationMinutes: row.durationMinutes, title: row.title, status: "waiting", attempts: 0, error: null, nextAttemptAt: nowIso },
          $inc: { revision: 1 }, $setOnInsert: { leaseUntil: null, createdAt: nowIso },
        }, { upsert: true });
      }
    }
    return { applied: turn.length, deleted };
  }

  /**
   * The hourly check before registrations: extends a standup whose dates are running out, and picks
   * up new days or times from a mentor's own Zoom meeting. Returns the standup as it now is.
   */
  async function refresh(row: Row, at = now()): Promise<Row> {
    const team = await teams.findOne({ _id: String(row.teamId), status: "Active" });
    if (!zoom || !team) return row;
    const slot: Slot = { days: row.days || [], startTime: String(row.startTime), durationMinutes: Number(row.durationMinutes) };
    if (row.managed) {
      const people = await expectedOf(team), wanted = people.length && people.every(person => person.endOn) ? people.map(person => person.endOn!).sort().at(-1)! : "9999-12-31";
      const left = standupDates({ slot, at, timezone: TIMEZONE, startOn: localDate(at, TIMEZONE), endOn: String(row.lastDate) })?.count || 0;
      if (!people.length || wanted <= String(row.lastDate) || left > EXTEND_WITHIN_DATES) return row;
      const next = await records.nextOccurrence(row, at.getTime(), { startOn: null, endOn: null });
      const busy = next && (next.status === "In progress" || (next.today && Date.parse(next.startAt) - at.getTime() < QUIET_MS));
      if (busy) return row;
      // `build` registers everyone again itself.
      await build(team, slot, String(row.title), "Automatic", true);
      return (await series.findOne({ _id: row._id }))!;
    }
    const meeting = await zoom.getMeeting(String(row.zoomMeetingId));
    let found: ReturnType<typeof scheduleFromZoom>;
    try { found = scheduleFromZoom(meeting, at); } catch { return row; } // its last date has passed
    const moved = !sameSlot(slot, found);
    if (!moved && found.lastDate === row.lastDate) return row;
    if (found.durationMinutes < 5 || found.durationMinutes > 480) return row;
    await transact(`standup-refresh-${randomUUID()}`, null, { teamId: team._id, at: at.toISOString() }, session => store({
      team, current: row, session, by: "Zoom", newMeeting: false, dropLinks: false, moved, relink: false,
      values: { title: String(row.title), zoomMeetingId: String(row.zoomMeetingId), hostEmail: lower(meeting.host_email) || String(row.hostEmail || ""), ...found, managed: false, policy: { ...POLICY, ...row.policy } },
    }));
    if (moved) await records.replan(row._id);
    return (await series.findOne({ _id: row._id }))!;
  }

  // ---------------------------------------------------------------------------------------------
  // A mentor's own Zoom meeting
  // ---------------------------------------------------------------------------------------------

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

  async function view(team: Row, actor: Principal) {
    const [row, plan, host] = await Promise.all([series.findOne({ _id: standupIdOf(team._id) }), plans.findOne({ _id: team._id }), hostOf()]);
    const pending = plan && plan.status !== "applied" ? plan : null, from = pending || row;
    const offered: Slot = from ? { days: from.days, startTime: from.startTime, durationMinutes: from.durationMinutes } : USUAL;
    const base = {
      team: { id: team._id, name: team.name, status: team.status, mentorName: team.mentorName || null, memberCount: (team.members || []).length, hasProject: Boolean((team.projectIds || []).length) },
      zoomReady: Boolean(zoom && linksReady), limits: STANDUP_LIMITS,
      // Whether the portal can run standups, what's still waiting to be set up, and what to offer in the form.
      portal: { ready: Boolean(zoom && linksReady && host), hostEmail: isAdmin(actor) ? host || null : null },
      plan: pending ? { days: pending.days, startTime: pending.startTime, durationMinutes: pending.durationMinutes, title: pending.title, missing: missing(team), error: pending.status === "failed" ? pending.error : null } : null,
      offer: { ...offered, startTime: from || !host ? offered.startTime : freeTime({ ...offered, from: offered.startTime, taken: await takenSlots(host, [team._id]) }) || offered.startTime },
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
        registrationError: row.registrationError || null, managed: row.managed === true, autoDecisionsHold: shaped.autoDecisionsHold, autoDecisionsChangedAt: shaped.autoDecisionsChangedAt,
        closeError: isAdmin(actor) ? row.closeError || null : null,
        // Only the mentor has a link of their own here; admins don't join through the portal.
        join: row.managed && team.mentorId === actor.id ? { ready: Boolean(row.mentorLink?.joinUrl), error: row.mentorLink?.error || null } : null,
        next: row.active && !row.zoomDeletedAt && team.status === "Active" && expected.length ? await records.nextOccurrence(row, now().getTime(), { startOn: null, endOn: null }) : null,
      },
      sessions: recent.map(records.shapeSession).map(({ id, date, status, scheduledStartAt, cancel, counts, calculatedCounts, finalizedAt, syncStatus, unresolvedCount, scheduled }) => ({ id, date, status, scheduledStartAt, cancelReason: cancel?.reason || null, counts, calculatedCounts, final: Boolean(finalizedAt), syncStatus, unresolvedCount, scheduled })),
    };
  }

  async function executeAdmin(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    if (!actor || !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required for attendance.");
    if (method === "attendance.standups.host") {
      const hostEmail = lower(p.email);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(hostEmail) || hostEmail.length > 200) throw new DomainError("INVALID_REQUEST", "Enter the email of a licensed user in the company's Zoom account.");
      await transact(key, actor, { method, params: p }, async session => {
        await settings.updateOne({ _id: SETTINGS_ID }, { $set: { hostEmail, updatedAt: now().toISOString() } }, { session, upsert: true });
        await auditDecision(audit, session, actor, "attendance.standupHostSet", "standups", { hostEmail });
        return null;
      });
      return { hostEmail };
    }
    if (method === "attendance.standups.times") {
      const count = Number(p.count), slot = readSlot({ ...p, startTime: text(p.startTime) || USUAL.startTime });
      if (!Number.isInteger(count) || count < 1 || count > MAX_PLANS) throw new DomainError("INVALID_REQUEST", `Plan 1 to ${MAX_PLANS} standups at a time.`);
      // Two people or more unless told otherwise: the stricter number of days.
      const problem = slotProblem(slot, 2);
      if (problem) throw new DomainError("INVALID_REQUEST", problem);
      return { times: planTimes({ count, days: slot.days, durationMinutes: slot.durationMinutes, from: slot.startTime, taken: await takenSlots(await requireHost()) }) };
    }
    if (method === "attendance.standups.save") {
      const items = Array.isArray(p.items) ? p.items : [];
      if (!items.length) throw new DomainError("INVALID_REQUEST", "Choose which teams get a standup.");
      const ids = [...new Set(items.map((item: any) => text(item?.teamId)))];
      const found = new Map((await teams.find({ _id: { $in: ids }, status: "Active" }).toArray()).map(team => [team._id, team]));
      if (ids.length !== items.length || found.size !== ids.length) throw new DomainError("CONFLICT", "A chosen team was archived or chosen twice. Reload and try again.");
      const existing = await series.findOne({ _id: { $in: ids.map(standupIdOf) } }, { projection: { teamId: 1 } });
      if (existing) throw new DomainError("CONFLICT", `${found.get(String(existing.teamId))!.name} already has a standup. Change it from the team's Standup tab.`);
      return transact(key, actor, { method, params: p }, session => planMany(items.map((item: any) => {
        const team = found.get(text(item.teamId))!;
        return { ...readSlot(item), teamId: team._id, memberCount: (team.members || []).length, title: `${team.name} standup` };
      }), actor, session));
    }
    throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    if (ADMIN_METHODS.has(method)) return executeAdmin(method, p, actor, key);
    const team = await teamFor(actor, p.teamId);
    const who = actor!;
    if (method === "attendance.standup.get") return view(team, who);

    if (method === "attendance.standup.free") {
      requirePortal();
      const slot = readSlot(p), problem = slotProblem(slot, (team.members || []).length);
      if (problem) return { free: false, next: null, problem };
      const taken = await takenSlots(await requireHost(), [team._id]);
      const free = !taken.some(other => clashes(slot, other));
      const at = now(), today = localDate(at, TIMEZONE);
      // Only worth saying when this time would otherwise still be ahead today.
      const first = (startOn: string) => standupDates({ slot, at, timezone: TIMEZONE, startOn, endOn: null })!.first;
      const startsOn = free && first(today) === today && await records.todaySettled(standupIdOf(team._id)) ? first(addDays(today, 1)) : null;
      return { free, next: free ? slot.startTime : freeTime({ ...slot, from: slot.startTime, taken }), problem: null, startsOn };
    }
    if (method === "attendance.standup.schedule") {
      if (team.status !== "Active") throw new DomainError("CONFLICT", "Restore this team before setting up its standup.");
      const title = text(p.title) || `${team.name} standup`;
      if (title.length > 120) throw new DomainError("INVALID_REQUEST", "Keep the title to 120 characters.");
      await transact(key, who, { method, params: p }, session => planMany([{ ...readSlot(p), teamId: team._id, memberCount: (team.members || []).length, title }], who, session));
      await apply(team._id);
      return view(team, who);
    }

    // Drops a change that hasn't happened yet; a standup already running carries on as it is.
    if (method === "attendance.standup.cancelPlan") {
      await transact(key, who, { method, params: p }, async session => {
        const plan = await plans.findOne({ _id: team._id, status: { $ne: "applied" } }, { session });
        if (!plan) return null;
        await plans.deleteOne({ _id: team._id }, { session });
        await auditDecision(audit, session, who, "attendance.standupPlanCancelled", standupIdOf(team._id), { title: plan.title });
        return null;
      });
      return view(team, who);
    }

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
      if (current?.managed && current.zoomMeetingId === zoomMeetingId) throw new DomainError("CONFLICT", "The portal runs this meeting. Change its days and time here instead.");
      // Interns each get their own link for their own dates. Turning this on makes Zoom delete the
      // meeting's existing registrations, so ours are made again below.
      if (!registrationOn) {
        try { await zoom!.updateMeeting(zoomMeetingId, { settings: { approval_type: 0, registration_type: 3 } }); }
        catch (error) { throw new DomainError("SERVICE_UNAVAILABLE", error instanceof ZoomError ? error.message : "Zoom request failed."); }
      }
      const _id = standupIdOf(team._id), newMeeting = current?.zoomMeetingId !== zoomMeetingId;
      const moved = Boolean(current) && (newMeeting || !sameSlot(current as unknown as Slot, schedule));
      const saved = await transact(key, who, { method, params: p }, async session => {
        await store({
          team, current, session, by: who.name, newMeeting, dropLinks: newMeeting || !registrationOn, moved,
          replaced: current?.managed && !current.zoomDeletedAt ? [String(current.zoomMeetingId)] : [],
          values: { title, zoomMeetingId, hostEmail: lower(meeting.host_email), ...schedule, managed: false, policy: current && !current.managed ? { ...POLICY, ...current.policy } : POLICY },
        });
        // The mentor's own meeting takes over from anything the portal had planned.
        await plans.deleteOne({ _id: team._id }, { session });
        await auditDecision(audit, session, who, current ? "attendance.standupUpdated" : "attendance.standupCreated", _id, { title, team: team.name, zoomMeetingId });
        return { id: _id };
      });
      if (moved) await records.replan(_id);
      register(_id);
      return { ...saved, ...(await view(team, who)) };
    }

    const row = await series.findOne({ _id: standupIdOf(team._id) });
    if (!row) throw new DomainError("NOT_FOUND", "This team has no standup yet.");

    if (method === "attendance.standup.switch") {
      if (typeof p.on !== "boolean") throw new DomainError("INVALID_REQUEST", "Say whether standups are on or off.");
      const reason = text(p.reason);
      if (reason.length > 300) throw new DomainError("INVALID_REQUEST", "Keep the note under 300 characters.");
      if (p.on) assertReady(team);
      if (Boolean(row.active) === p.on) return view(team, who);
      await transact(key, who, { method, params: p }, async session => {
        await auditDecision(audit, session, who, p.on ? "attendance.meetingsOn" : "attendance.meetingsOff", row._id, { title: row.title, ...(reason ? { reason } : {}) });
        await tell(team, p.on ? `${team.name}'s standups are back on` : `${team.name}'s standups are paused`, p.on ? "Your next standup is on your Attendance page." : "You don't need to join until your mentor turns them back on.", session);
      });
      await records.switchMeetings(row, p.on, who.name);
      if (p.on) register(row._id);
      return view(team, who);
    }

    // The mentor's own link. Nobody hosts a standup the portal runs, so they join like everyone else.
    if (method === "attendance.standup.join") {
      if (!row.managed || team.mentorId !== who.id) throw new DomainError("FORBIDDEN", "Only this team's mentor has a link for its standup.");
      if (row.zoomDeletedAt || !row.active || team.status !== "Active") throw new DomainError("CONFLICT", "This team's standup isn't running.");
      await records.assertOpen(row, { startOn: null, endOn: null });
      if (row.mentorLink?.mentorId !== who.id || !row.mentorLink?.joinUrl) await mentorLink(row._id);
      const link = (await series.findOne({ _id: row._id }))?.mentorLink;
      if (link?.mentorId !== who.id || !link?.joinUrl) throw new DomainError("CONFLICT", link?.error ? `Zoom couldn't make your link: ${link.error}` : "Your link is being prepared. Please try again in a minute.");
      try { return { joinUrl: openLink(String(link.joinUrl)) }; } catch { throw new DomainError("SERVICE_UNAVAILABLE", "Your meeting link couldn't be read. Please tell an admin."); }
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
    const [rows, planned] = await Promise.all([
      series.find({ teamId: { $exists: true } }, { projection: { _id: 1, teamId: 1 } }).toArray(), plans.find({ status: { $ne: "applied" } }).toArray(),
    ]);
    const planBy = new Map(planned.map(plan => [plan._id, plan]));
    const all = await withProjects(await teams.find({ $or: [{ status: "Active" }, { _id: { $in: rows.map(row => String(row.teamId)) } }] }, { projection: { name: 1, batch: 1, status: 1, members: 1, projectIds: 1, mentorId: 1, mentorName: 1, test: 1 } }).limit(2000).toArray());
    const testIds = new Set((await applications.find({ test: true }, { projection: { _id: 1 } }).toArray()).map(row => String(row._id)));
    const has = new Set(rows.map(row => String(row.teamId)));
    return all
      .filter(team => (team.test === true || (team.members || []).some((id: string) => testIds.has(id))) === (scope === "test"))
      .map(team => ({ id: team._id, name: team.name, batch: team.batch || "", status: team.status, mentorName: team.mentorName || null, memberCount: (team.members || []).length, hasProject: Boolean((team.projectIds || []).length), seriesId: has.has(team._id) ? standupIdOf(team._id) : null,
        plan: planBy.has(team._id) && team.status === "Active" ? { days: planBy.get(team._id)!.days, startTime: planBy.get(team._id)!.startTime, durationMinutes: planBy.get(team._id)!.durationMinutes, missing: missing(team), error: planBy.get(team._id)!.status === "failed" ? planBy.get(team._id)!.error : null } : null }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  /** The account that hosts standups, and the one to suggest while none is chosen. */
  async function hostChoice() {
    const hostEmail = await hostOf();
    if (hostEmail) return { hostEmail, suggested: null };
    const known = (await series.find({ hostEmail: { $exists: true } }, { projection: { hostEmail: 1 } }).toArray()).map(row => lower(row.hostEmail)).filter(Boolean);
    return { hostEmail: null, suggested: known.length ? mostCommon(known) : null };
  }

  return {
    supports: (method: string) => METHODS.has(method) || ADMIN_METHODS.has(method), execute, overview, hostChoice, planMany, maintain, refresh,
    initialize: () => plans.createIndex({ status: 1, createdAt: 1 }),
  };
}
