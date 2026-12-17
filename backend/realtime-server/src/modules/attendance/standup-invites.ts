import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import type { Principal } from "../../shared/principal";
import { standupIcs } from "../interviews/ics";
import { addDays, localDate, weekdayOf, zonedTime } from "./attendance-calculator";
import type { AttendanceMember } from "./attendance-setup";

/**
 * Calendar invites for team standups: one repeating event per member, in their own calendar.
 *
 * Every minute, who should have an event (the team's current members, while the standup is on) is
 * compared with what each was last sent (`standup_invites`), and only differences are emailed. So
 * joining, moving, leaving, pausing, archiving and a new time are all handled in this one place.
 *
 * A change keeps the event's UID with a higher SEQUENCE, so calendars update it in place. After a
 * cancellation the next invite is a new event, because calendars don't reliably revive a cancelled
 * one. A standup the portal runs is on its mentor's calendar too: nobody made it in Zoom, so nothing
 * else would tell them when it is. The event links to the portal, never to a personal Zoom link: calendars get shared.
 */
type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
export type StandupEvent = { startTime: string; durationMinutes: number; days: string[]; from: string; until: string; title: string };
const DAY_NAMES: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const ORGANIZER = "intern.support@olentratechnologies.com";

/**
 * The event one member should have, or null when none of its dates are left for them. An event
 * whose times haven't changed keeps its first date, so past standups stay in the calendar.
 */
export function standupEvent(row: Row, member: Pick<AttendanceMember, "startOn" | "endOn">, at: Date, previous?: StandupEvent | null): StandupEvent | null {
  const days: string[] = row.days || [];
  const until = lastDay(row, member);
  if (!until || !days.length) return null;
  const today = localDate(at, row.timezone);
  let from = member.startOn && member.startOn > today ? member.startOn : today;
  // The next standup that isn't over yet.
  while (from <= until && (!days.includes(weekdayOf(from)) || zonedTime(from, row.startTime, row.timezone) + row.durationMinutes * 60_000 <= at.getTime())) from = addDays(from, 1);
  if (from > until) return null;
  const same = previous && previous.startTime === row.startTime && previous.durationMinutes === row.durationMinutes && String(previous.days) === String(days) && previous.from <= from;
  return { startTime: row.startTime, durationMinutes: row.durationMinutes, days, from: same ? previous.from : from, until, title: row.title };
}
/** The last day an event can run for this member: Zoom's last date or their internship's, whichever is first. */
const lastDay = (row: Row, member: Pick<AttendanceMember, "endOn">) => [row.lastDate, member.endOn].filter(Boolean).sort()[0] as string | undefined;
const sameEvent = (a: StandupEvent | null | undefined, b: StandupEvent) => Boolean(a) && (["startTime", "durationMinutes", "from", "until", "title"] as const).every(field => a![field] === b[field]) && String(a!.days) === String(b.days);

export function createStandupInvites({ collection, transact, enqueue, members, now }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  enqueue: (payload: Record<string, string>, session: ClientSession) => Promise<unknown>;
  members: (ids?: string[]) => Promise<AttendanceMember[]>;
  now: () => Date;
}) {
  const invites = collection("standup_invites"), series = collection("attendance_series"), teams = collection("teams"), accounts = collection("accounts");
  const initialize = () => invites.createIndex({ seriesId: 1, applicationId: 1 }, { unique: true });

  type Person = Pick<AttendanceMember, "applicationId" | "name" | "email" | "startOn" | "endOn"> & { staff?: true };
  /** The mentor of each team whose standup the portal runs. Kept under their account, not an application. */
  async function mentors(rows: Row[]) {
    const managed = rows.filter(row => row.managed);
    if (!managed.length) return new Map<string, Person>();
    const teamRows = await teams.find({ _id: { $in: managed.map(row => String(row.teamId)) } }, { projection: { mentorId: 1 } }).toArray();
    const people = new Map((await accounts.find({ _id: { $in: teamRows.map(team => String(team.mentorId || "")) }, role: "company", disabled: { $ne: true } }, { projection: { name: 1, email: 1 } }).toArray()).map(account => [account._id, account]));
    return new Map(teamRows.flatMap(team => {
      const account = people.get(String(team.mentorId));
      return account?.email ? [[team._id, { applicationId: `staff-${account._id}`, name: String(account.name || ""), email: String(account.email).toLowerCase(), startOn: null, endOn: null, staff: true as const }] as const] : [];
    }));
  }

  async function save(id: string, fields: Record<string, unknown>, recipient: Record<string, string>) {
    const version = randomUUID();
    await transact(`standup-invite-${version}`, null, { id, version }, async session => {
      await invites.updateOne({ _id: id }, { $set: { ...fields, version, updatedAt: now().toISOString() } }, { session, upsert: true });
      await enqueue({ inviteId: id, version, ...recipient }, session);
      return null;
    });
  }

  /** Emails whatever changed since the last pass. Runs on one server at a time (the attendance job's lease). */
  async function sync(at = now()) {
    const rows = await series.find({ teamId: { $exists: true } }).toArray();
    if (!rows.length) return { invited: 0, updated: 0, cancelled: 0 };
    const result = { invited: 0, updated: 0, cancelled: 0 };
    const everyone = await members(), mentorOf = await mentors(rows), sent = await invites.find({ seriesId: { $in: rows.map(row => row._id) } }).toArray();
    for (const row of rows) {
      const interns: Person[] = row.active && !row.zoomDeletedAt ? everyone.filter(member => member.teamId === row.teamId) : [];
      const mentor = interns.length ? mentorOf.get(String(row.teamId)) : undefined;
      const team = mentor ? [...interns, mentor] : interns;
      const previous = new Map(sent.filter(item => item.seriesId === row._id).map(item => [String(item.applicationId), item]));
      const wanted = new Set<string>();
      for (const member of team) {
        const before = previous.get(member.applicationId), current = before?.status === "invited" ? before : null;
        // A changed email address is a different calendar: the old one is cancelled first (below), then invited on the next pass.
        if (current && current.email !== member.email) continue;
        const event = standupEvent(row, member, at, current?.event);
        // It ran its course: leave it in their calendar. If its end date moved earlier instead, it's cancelled below.
        if (!event) { if (current && current.event.until === lastDay(row, member)) wanted.add(member.applicationId); continue; }
        wanted.add(member.applicationId);
        if (current && sameEvent(current.event, event)) continue;
        await save(`SIN-${row._id}-${member.applicationId}`, {
          seriesId: row._id, applicationId: member.applicationId, name: member.name, email: member.email, event, status: "invited", ...(member.staff ? { staff: true, teamId: row.teamId } : {}),
          generation: current ? current.generation : Number(before?.generation || 0) + 1, sequence: current ? Number(current.sequence) + 1 : 0,
        }, member.staff ? { to: member.email } : { applicationId: member.applicationId });
        if (current) result.updated++; else result.invited++;
      }
      for (const item of previous.values()) {
        if (item.status !== "invited" || wanted.has(String(item.applicationId))) continue;
        // Every date has passed: there's nothing left to take off the calendar.
        if (item.event.until < localDate(at, row.timezone)) { await invites.updateOne({ _id: item._id }, { $set: { status: "ended" } }); continue; }
        await save(item._id, { seriesId: row._id, applicationId: item.applicationId, status: "cancelled", sequence: Number(item.sequence) + 1 }, item.staff ? { to: String(item.email) } : { applicationId: String(item.applicationId) });
        result.cancelled++;
      }
    }
    return result;
  }

  /** The email for one queued invite; null when a newer change has replaced it. */
  async function email(payload: Record<string, string | undefined>, attendanceUrl: string) {
    const item = await invites.findOne({ _id: String(payload.inviteId) });
    if (!item || item.version !== payload.version) return null;
    const event = item.event as StandupEvent, cancelled = item.status === "cancelled";
    const when = `${event.days.map(day => DAY_NAMES[day]).join(", ")} at ${event.startTime} IST, ${event.durationMinutes} minutes`;
    const firstName = String(item.name).split(/\s+/)[0] || "there";
    const ctaPath = item.staff ? `/intern/dashboard/teams/${encodeURIComponent(String(item.teamId))}?tab=standup` : "/intern/portal/attendance";
    const page = item.staff ? "the team's Standup tab" : "your Attendance page", url = item.staff ? new URL(ctaPath, attendanceUrl).href : attendanceUrl;
    const calendar = standupIcs({
      uid: `${item._id}-${item.generation}`, sequence: Number(item.sequence), ...event, method: cancelled ? "CANCEL" : "REQUEST", now: now().toISOString(), url,
      description: cancelled ? "This standup is no longer on your calendar." : `Join with your own link from ${page}: ${url}`,
      organizer: { name: "Olentra Internships", email: ORGANIZER }, attendee: { name: String(item.name), email: String(item.email) },
    });
    return {
      to: String(item.email),
      subject: `${cancelled ? "Removed from your calendar" : Number(item.sequence) > 0 ? "Updated" : "Calendar invite"}: ${event.title}`.replace(/[\r\n]+/g, " "),
      intro: cancelled ? `Hi ${firstName},\n\nYou no longer need to join ${event.title}. This email removes it from your calendar.` : `Hi ${firstName},\n\n${Number(item.sequence) > 0 ? `${event.title} has changed. This email updates the event in your calendar.` : `${item.staff ? "You're this team's mentor, and its standup is set." : "Your standup is set."} Accept this invite to keep it in your calendar.`}`,
      items: cancelled ? [`Was: ${when}`] : [`When: ${when}`, `Until: ${new Date(`${event.until}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" })}`, item.staff ? "Join from the team's Standup tab. There's nothing to start or host." : "Join from your Attendance page, so your attendance is recorded."],
      ctaLabel: item.staff ? "Open the team" : cancelled ? "Open my portal" : "Open my Attendance page", ctaPath,
      attachments: [{ filename: "invite.ics", contentType: `text/calendar; charset=utf-8; method=${cancelled ? "CANCEL" : "REQUEST"}`, content: calendar }],
    };
  }

  return { initialize, sync, email };
}
