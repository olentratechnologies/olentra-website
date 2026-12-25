import { DomainError } from "../../../shared/errors";
import { slotProblem } from "../../attendance/standup-scheduler";
import { invalid } from "../param-check";
import type { CardField, ChangeRule, FieldSpec, Person, PlanContext } from "../write-rules";
import { applicationId, applicationIds, applicationsFor, bool, id, listOf, missing, everyone, names, oneOf, peopleOf, plural, prose, refuse, str, testMode, text, who } from "./helpers";

/**
 * Changes to meetings, attendance and standups. File notes are relative to src/.
 *
 * Handlers read end to end: attendance.series.*, .registrations.sync, .registration.setEmail (modules/attendance/attendance-setup.ts),
 * .session.*, .record.correct, .resolve (modules/attendance/attendance-records.ts), .standup.* and
 * .standups.save (modules/attendance/team-standups.ts).
 *
 * A stored Zoom meeting ID is passed back to the portal and never shown: the cards say it stays.
 */
const CLOSED_APPLICATION = ["Withdrawn", "Declined", "Rejected"];
const PAGE = "Attendance", STANDUPS = "Teams → Standup";
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const DAY_NAMES: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const SCHEDULE_NAMES: Record<string, string> = { full_time: "full-time", part_time: "part-time" };
type Row = Record<string, any>;

const seriesId = id("series_id of the meeting (it starts with ATS-), from the attendance tool.");
const sessionId = id("session_id of the day's meeting, from the attendance tool.");
const teamId = id("team_id, from the teams or attendance tool.");
const days: FieldSpec = { type: "enumList", values: DAYS, max: 7, about: "Days of the week." };
const startTime = text(5, "Start time in India, 24-hour, such as 09:30.");
const minutes = (max: number): FieldSpec => ({ type: "int", min: 5, max, about: "Length in minutes." });
const NOT_PLANNED = "Nobody has a record for that day yet";
const reason = text(300, "Why, in the person's words. Staff see it in the history.");
const zoomMeetingId = text(20, "The Zoom meeting ID the person gave you, 9 to 12 digits. Never a link, and never one you worked out yourself.");

const when = (slot: { days?: string[]; startTime: string; durationMinutes: number }) => `${DAYS.filter(day => slot.days?.includes(day)).map(day => DAY_NAMES[day]).join(", ")} at ${slot.startTime} IST, ${slot.durationMinutes} minutes`;
const dayText = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
const clockText = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
const zoomDigits = (value: string) => { const digits = value.replace(/[\s-]+/g, ""); if (!/^\d{9,12}$/.test(digits)) throw invalid("\"zoom_meeting_id\" must be the 9 to 12 digit Zoom meeting ID, not a link."); return digits; };
const checkTime = (value: string) => { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw invalid("\"start_time\" must be a time such as 09:30."); return value; };
const checkReason = (value: string) => { if (value.length < 3) throw invalid("\"reason\" must be at least 3 characters."); return value; };
const audienceText = (eligibility: Row) => [eligibility.batches?.length ? eligibility.batches.join(", ") : "Every batch", eligibility.schedules?.length ? `${eligibility.schedules.map((item: string) => SCHEDULE_NAMES[item]).join(" and ")} interns` : "full-time and part-time interns", ...(eligibility.skipTeamStandups === false ? [] : ["not those with a team standup"])].join(", ");
const policyText = (policy: Row) => `Late after ${policy.graceMinutes} min, present at ${policy.minPercent}%${policy.minMinutes ? ` and ${policy.minMinutes} min` : ""}, ${policy.required === false ? "optional" : "required"}`;

/** The meeting, on the chat's own side (real or Test mode). */
async function meetingOf(ctx: PlanContext, id: string): Promise<Row> {
  const row = await ctx.collection("attendance_series").findOne({ _id: id });
  if (!row) return missing(`There is no meeting ${id}. Use the attendance tool to find its series_id.`);
  if ((row.audience === "test") !== (ctx.scope === "test")) throw new DomainError("TEST_SCOPE", ctx.scope === "test" ? "Only test meetings can be changed in Test mode." : "Test meetings are changed in Test mode.");
  return row;
}
async function batchMeetingOf(ctx: PlanContext, id: string) {
  const row = await meetingOf(ctx, id);
  if (row.teamId) refuse(`"${row.title}" is a team's standup. Use the standup actions for it.`);
  return row;
}
async function dayOf(ctx: PlanContext, id: string): Promise<{ session: Row; meeting: Row; label: string }> {
  const session = await ctx.collection("attendance_sessions").findOne({ _id: id });
  if (!session) return missing(`There is no meeting day ${id}. Use the attendance tool to find its session_id.`);
  const meeting = await meetingOf(ctx, session.seriesId);
  return { session, meeting, label: `${meeting.title}, ${dayText(session.date)}` };
}
/** Everyone the meeting is for today, from the portal's own list. It never calls Zoom. */
const expectedAt = async (ctx: PlanContext, id: string): Promise<Row[]> => (await ctx.read("attendance.registrations", { id })).items;
const expectedPeople = async (ctx: PlanContext, id: string): Promise<Person[]> => (await expectedAt(ctx, id)).map(row => ({ id: row.applicationId, name: row.name, email: row.email }));
/** The portal picks the people itself for most of these, so the plan names them all. */
const line = (people: Person[], none = "Nobody is expected at it right now"): CardField => people.length ? everyone(people) : { label: "People", value: none };
const affects = (people: Person[]) => people.length ? { people } : {};
/** Everyone a meeting for these batches and schedules would expect, as the portal counts them (attendance-setup.ts, `members` and `eligibleFor`). */
async function audienceOf(ctx: PlanContext, eligibility: Row): Promise<Person[]> {
  const accepted: Row[] = await ctx.collection("offers").find({ status: "Accepted" }, { projection: { applicationId: 1 } }).toArray();
  const rows: Row[] = await ctx.collection("applications").find({ $or: [{ _id: { $in: accepted.map(row => row.applicationId) } }, { status: "Joined" }], test: ctx.scope === "test" ? true : { $ne: true } }).toArray(), ids = rows.map(row => row._id);
  const interns: Row[] = await ctx.collection("interns").find({ applicationId: { $in: ids } }).toArray(), teams: Row[] = await ctx.collection("team_memberships").find({ _id: { $in: ids } }).toArray(), standups: Row[] = await ctx.collection("attendance_series").find({ teamId: { $exists: true }, active: true }).toArray();
  return rows.filter(row => {
    const intern = interns.find(item => item.applicationId === row._id), team = teams.find(item => item._id === row._id)?.teamId;
    if (!str(row.email) || CLOSED_APPLICATION.includes(str(row.status)) || ["Dropped", "Completed"].includes(str(intern?.status)) || (eligibility.skipTeamStandups && team && standups.some(item => item.teamId === team))) return false;
    return (!eligibility.batches.length || eligibility.batches.includes(str(intern?.batch) || str(row.batch))) && (!eligibility.schedules.length || eligibility.schedules.includes(str(row.schedule)));
  }).map(row => ({ id: row._id, name: str(row.name) || "Unnamed intern", email: str(row.email) })).sort((a, b) => a.name.localeCompare(b.name));
}
const union = (...lists: Person[][]) => [...new Map(lists.flat().map(person => [person.id, person])).values()];

type Standup = { team: Row; members: Person[]; view: Row };
/** The team as its Standup tab shows it. The portal checks that a mentor leads this team. */
async function standupOf(ctx: PlanContext, id: string): Promise<Standup> {
  const view = await ctx.read("attendance.standup.get", { teamId: id });
  const team = await ctx.collection("teams").findOne({ _id: id }), rows = await ctx.collection("applications").find({ _id: { $in: team.members ?? [] } }).sort({ name: 1, _id: 1 }).toArray();
  const test = team.test === true || rows.some((row: Row) => row.test === true);
  if (test !== (ctx.scope === "test")) throw new DomainError("TEST_SCOPE", ctx.scope === "test" ? "Only test teams can be changed in Test mode." : "Test teams are changed in Test mode.");
  return { team, view, members: rows.map((row: Row) => ({ id: row._id, name: str(row.name) || "Unnamed intern", ...(str(row.email) ? { email: str(row.email) } : {}) })) };
}
const membersLine = (members: Person[]): CardField => members.length ? everyone(members) : { label: "People", value: "No members yet" };
const teamRecord = (id: string) => [{ kind: "team" as const, id }];
const told = (members: Person[], what: string) => members.length ? `${plural(members.length, "member")} get a portal notification${what}` : "Nobody";
const missingText = (view: Row) => [...(view.team.memberCount ? [] : ["members"]), ...(view.team.mentorName ? [] : ["a mentor"]), ...(view.team.hasProject ? [] : ["a project"])];

export const ATTENDANCE_CHANGES: Record<string, ChangeRule> = {
  // ---- Meetings for a batch ----
  add_batch_meeting: {
    page: PAGE, title: "Add a batch meeting", level: "approve", test: "scoped", repeat: "never", group: true,
    description: "Adds a recurring Zoom meeting whose attendance the portal tracks, for chosen batches. The person makes the meeting in Zoom first and gives you its meeting ID. For a team's own standup use plan_team_standup.",
    words: "daily standup stand-up series create new zoom attendance",
    methods: ["attendance.series.save"],
    params: {
      title: text(120), zoom_meeting_id: zoomMeetingId, start_time: startTime, duration_minutes: minutes(480), days, description: prose(500, "Interns see it with the meeting."),
      batches: listOf(text(80), 50, "Batch names. Leave out for every batch."), schedule: oneOf(["full_time", "part_time"], "Leave out for both."), include_teams_with_standup: bool("Also expect interns whose team has its own standup. Default false."),
      late_after_minutes: { type: "int", min: 0, max: 120, about: "Default 5." }, min_percent: { type: "int", min: 0, max: 100, about: "Share of the meeting that counts as present. Default 80." }, required: bool("Whether attendance counts. Default true."),
    },
    required: ["title", "zoom_meeting_id", "start_time", "duration_minutes", "days"],
    async plan(input, ctx) {
      const zoom = zoomDigits(input.zoom_meeting_id), batches: string[] = input.batches ?? [];
      await knownBatches(ctx, batches);
      if (await ctx.collection("attendance_series").findOne({ zoomMeetingId: zoom })) refuse("Another meeting in the portal already uses this Zoom meeting. Make a separate one in Zoom.");
      const eligibility = { batches, schedules: input.schedule ? [input.schedule] : [], skipTeamStandups: input.include_teams_with_standup !== true };
      const params = {
        title: input.title, description: input.description ?? "", zoomMeetingId: zoom, startTime: checkTime(input.start_time), durationMinutes: input.duration_minutes, days: DAYS.filter(day => input.days.includes(day)),
        eligibility, policy: { graceMinutes: input.late_after_minutes ?? 5, minPercent: input.min_percent ?? 80, minMinutes: 0, required: input.required !== false }, active: true, ...testMode(ctx),
      };
      const people = await audienceOf(ctx, eligibility);
      return {
        params, ...affects(people), title: `Add the meeting "${input.title}"`,
        fields: [
          { label: "When", value: when(params) }, { label: "For", value: audienceText(eligibility) }, line(people, "Nobody matches right now"), { label: "Attendance", value: policyText(params.policy) },
          { label: "Zoom meeting", value: `The ID you gave, ending in ${zoom.slice(-3)}` }, ...(params.description ? [{ label: "Description", value: params.description }] : []),
          { label: "Emails", value: "None now. Within the hour the portal registers everyone expected in Zoom, and Zoom may email each person their own link." },
        ],
        note: "Check it with check_zoom_meeting afterwards: the Zoom meeting must be recurring, with registration on.",
      };
    },
    outcome: result => `"${result.title}" is added and on. Its series_id is ${result.id}.`,
  },

  change_batch_meeting: {
    page: PAGE, title: "Change a batch meeting", level: "approve", test: "people", repeat: "key", group: true,
    description: "Changes a batch meeting's title, time, days, length, audience or attendance rules in the portal. Send only what changes. It doesn't change the meeting in Zoom. Not for a team's standup, not for turning it on or off, and not for using another Zoom meeting: links already given out would still lead to the old one, so add_batch_meeting makes a new meeting and switch_batch_meeting turns this one off.",
    words: "edit move reschedule time days series audience grace",
    methods: ["attendance.series.save"],
    params: {
      series_id: seriesId, title: text(120), description: prose(500), start_time: startTime, duration_minutes: minutes(480), days, batches: { type: "list", of: text(80), max: 50, min: 0, about: "The full new list. An empty list means every batch." },
      schedule: oneOf(["full_time", "part_time", "both"]), include_teams_with_standup: bool("Also expect interns whose team has its own standup."), late_after_minutes: { type: "int", min: 0, max: 120 }, min_percent: { type: "int", min: 0, max: 100 }, min_minutes: { type: "int", min: 0, max: 480 }, required: bool("Whether attendance counts."),
    },
    required: ["series_id"],
    async plan(input, ctx) {
      const row = await batchMeetingOf(ctx, input.series_id), old = { batches: [], schedules: [], ...row.eligibility };
      if (input.batches) await knownBatches(ctx, input.batches);
      const next = {
        title: input.title ?? row.title, description: input.description ?? row.description ?? "", startTime: input.start_time ? checkTime(input.start_time) : row.startTime, durationMinutes: input.duration_minutes ?? row.durationMinutes,
        days: DAYS.filter(day => (input.days ?? row.days).includes(day)),
        eligibility: { batches: input.batches ?? old.batches, schedules: input.schedule ? input.schedule === "both" ? [] : [input.schedule] : old.schedules, skipTeamStandups: input.include_teams_with_standup === undefined ? old.skipTeamStandups !== false : !input.include_teams_with_standup },
        policy: { graceMinutes: input.late_after_minutes ?? row.policy.graceMinutes, minPercent: input.min_percent ?? row.policy.minPercent, minMinutes: input.min_minutes ?? row.policy.minMinutes ?? 0, required: input.required ?? row.policy.required !== false },
      };
      if (next.policy.minMinutes > next.durationMinutes) throw invalid("\"min_minutes\" can't be more than the meeting's length.");
      const pairs: [string, string, string][] = [
        ["Title", row.title, next.title], ["Description", row.description || "None", next.description || "None"], ["When", when(row as any), when(next)], ["For", audienceText(old), audienceText(next.eligibility)], ["Attendance", policyText(row.policy), policyText(next.policy)],
      ];
      const changes = pairs.filter(([, from, to]) => from !== to);
      if (!changes.length) refuse("The meeting is already like that.");
      const before = await expectedPeople(ctx, row._id), after = await audienceOf(ctx, next.eligibility), dropped = before.filter(person => !after.some(other => other.id === person.id));
      return {
        params: { id: row._id, ...next, zoomMeetingId: String(row.zoomMeetingId), active: row.active === true, ...testMode(ctx) }, ...affects(union(after, before)), records: [{ kind: "series", id: row._id }],
        title: `Change the meeting "${row.title}"`,
        fields: [...changes.map(([label, from, to]) => ({ label, value: `${from} → ${to}` })), line(after, "Nobody matches after this"), ...(dropped.length ? [{ label: `No longer expected (${dropped.length})`, value: names(dropped, 100) }] : []), { label: "Emails", value: "None now. Anyone newly expected is registered in Zoom within the hour, and Zoom may email them their link." }],
        note: "This changes the portal only. Change the time or days in Zoom too, or the two won't match.",
      };
    },
    outcome: result => `"${result.title}" is saved. It is ${result.active ? "on" : "off"}.`,
  },

  switch_batch_meeting: {
    page: PAGE, title: "Turn a batch meeting on or off", level: "approve", test: "people", repeat: "key", group: true,
    description: "Turns a batch meeting off (nothing is scheduled or recorded, and today's is cancelled if nobody has joined) or back on. Days while it was off never count against anyone. For a team use switch_team_standup.",
    words: "pause resume stop start holiday disable enable",
    methods: ["attendance.series.switch"], params: { series_id: seriesId, on: bool("true for on, false for off."), reason: text(300, "Optional note for the history.") }, required: ["series_id", "on"],
    async plan(input, ctx) {
      const row = await batchMeetingOf(ctx, input.series_id);
      if ((row.active === true) === input.on) refuse(`"${row.title}" is already ${input.on ? "on" : "off"}.`);
      const people = await expectedPeople(ctx, row._id);
      return {
        params: { id: row._id, on: input.on, ...(input.reason ? { reason: input.reason } : {}) }, ...affects(people), records: [{ kind: "series", id: row._id }], title: `Turn "${row.title}" ${input.on ? "on" : "off"}`,
        fields: [line(people), { label: "When", value: when(row as any) }, { label: "Now", value: row.active ? "On" : "Off" }, { label: "Becomes", value: input.on ? "On, from the next meeting" : "Off. Today's meeting is cancelled if nobody has joined yet" }, ...(input.reason ? [{ label: "Note", value: input.reason }] : []), { label: "Emails", value: input.on ? "None from the portal. Anyone not registered yet is registered in Zoom within the hour, and Zoom may email them their link." : "None. The meeting stays in Zoom, and nobody is told." }],
      };
    },
    outcome: result => `The meeting is ${result.on ? "on" : "off"}.${result.cancelled ? ` ${plural(result.cancelled, "planned day")} cancelled.` : ""}${result.restored ? ` ${plural(result.restored, "cancelled day")} restored.` : ""}`,
  },

  turn_on_automatic_attendance: {
    page: PAGE, title: "Turn on automatic attendance results", level: "typed", test: "people", repeat: "key", group: true,
    description: "Makes calculated results (Present, Late, Partial, Absent) count by themselves for one meeting or standup, past finished days included. Until then they wait as Pending. They can lead to warnings.",
    words: "auto decisions automatic results absent count",
    methods: ["attendance.series.autoDecisions"], params: { series_id: seriesId, reason }, required: ["series_id", "reason"],
    async plan(input, ctx) {
      const row = await meetingOf(ctx, input.series_id), why = checkReason(input.reason);
      if (row.autoDecisions) refuse(`Results already count automatically for "${row.title}".`);
      const finished = await ctx.collection("attendance_sessions").countDocuments({ seriesId: row._id, finalizedAt: { $exists: true } });
      const people = union(await expectedPeople(ctx, row._id), await attendedAt(ctx, { seriesId: row._id }));
      return {
        params: { id: row._id, on: true, reason: why }, ...affects(people), records: [{ kind: "series", id: row._id }], phrase: row.title, title: `Turn on automatic results for "${row.title}"`,
        fields: [line(people), { label: "Now", value: "Results wait as Pending unless staff correct them" }, { label: "Becomes", value: `Results count by themselves, for new days and ${plural(finished, "finished day")}` }, { label: "Reason", value: why }, { label: "Emails", value: "None from this. Absences that now count show in people's portal and can lead to attendance warnings." }],
      };
    },
    outcome: result => `Automatic results are on. ${plural(result.sessionsChanged, "finished day")} worked out again.`,
  },
  turn_off_automatic_attendance: {
    page: PAGE, title: "Turn off automatic attendance results", level: "approve", test: "people", repeat: "key", group: true,
    description: "Stops calculated results from counting by themselves for one meeting or standup. Results staff didn't set go back to Pending, for past days too.",
    words: "auto decisions automatic results pending stop",
    methods: ["attendance.series.autoDecisions"], params: { series_id: seriesId, reason }, required: ["series_id", "reason"],
    async plan(input, ctx) {
      const row = await meetingOf(ctx, input.series_id), why = checkReason(input.reason);
      if (!row.autoDecisions) refuse(`Automatic results are already off for "${row.title}".`);
      const finished = await ctx.collection("attendance_sessions").countDocuments({ seriesId: row._id, finalizedAt: { $exists: true } });
      const people = union(await expectedPeople(ctx, row._id), await attendedAt(ctx, { seriesId: row._id }));
      return {
        params: { id: row._id, on: false, reason: why }, ...affects(people), records: [{ kind: "series", id: row._id }], title: `Turn off automatic results for "${row.title}"`,
        fields: [line(people), { label: "Now", value: "Results count by themselves" }, { label: "Becomes", value: `Pending unless staff set them, for new days and ${plural(finished, "finished day")}` }, { label: "Reason", value: why }, { label: "Emails", value: "None" }],
      };
    },
    outcome: result => `Automatic results are off. ${plural(result.sessionsChanged, "finished day")} worked out again.`,
  },

  // ---- Zoom registration ----
  check_zoom_meeting: {
    page: PAGE, title: "Check a meeting in Zoom", level: "approve", test: "people", repeat: "key",
    description: "Asks Zoom whether a meeting is set up so each intern can get their own link, and saves the answer in the portal. It changes nothing in Zoom.",
    words: "ready readiness verify registration recurring",
    methods: ["attendance.series.check"], params: { series_id: seriesId }, required: ["series_id"],
    async plan(input, ctx) {
      const row = await meetingOf(ctx, input.series_id);
      return { params: { id: row._id }, records: [{ kind: "series", id: row._id }], title: `Check "${row.title}" in Zoom`, fields: [{ label: "When", value: when(row as any) }, { label: "What happens", value: "The portal reads the meeting from Zoom once and saves what it finds. Nothing changes in Zoom." }, { label: "Emails", value: "None" }] };
    },
    outcome: result => result.ready ? "The Zoom meeting is ready: each intern can get their own link." : `The Zoom meeting isn't ready. ${(result.issues ?? []).join(" ")}${result.fixable ? " turn_on_zoom_registration can fix this." : ""}`,
  },
  turn_on_zoom_registration: {
    page: PAGE, title: "Turn on Zoom registration", level: "approve", test: "people", repeat: "never", group: true,
    description: "Turns on registration in Zoom for a meeting, so each intern gets a link for their own dates. If Zoom's registration was set up differently, Zoom deletes every registration, and everyone gets a new link.",
    words: "enable registration fix links zoom",
    methods: ["attendance.series.enableRegistration"], params: { series_id: seriesId }, required: ["series_id"],
    async plan(input, ctx) {
      const row = await meetingOf(ctx, input.series_id), expected = await expectedAt(ctx, row._id), registered = expected.filter(item => item.registeredAt).length, people = expected.map(item => ({ id: item.applicationId, name: item.name, email: item.email }));
      return {
        params: { id: row._id }, ...affects(people), records: [{ kind: "series", id: row._id }], title: `Turn on Zoom registration for "${row.title}"`,
        fields: [line(people), { label: "In Zoom", value: "The meeting's settings change so people register and are approved automatically" }, { label: "Links", value: registered ? `${plural(registered, "person", "people")} registered now. If the registration mode changes, their links stop working and they are registered again within the hour` : "Nobody is registered yet" }, { label: "Emails", value: "Zoom may email each person a new link when they are registered again" }],
      };
    },
    outcome: result => `Registration is on in Zoom.${result.registrationsRemoved ? ` Zoom removed ${plural(result.registrationsRemoved, "registration")}, and those people get new links within the hour.` : ""}`,
  },
  register_interns_in_zoom: {
    page: PAGE, title: "Register interns in Zoom now", level: "approve", test: "people", repeat: "never",
    description: "Registers interns who don't have their own Zoom link for a meeting yet, now rather than at the hourly run. People who already have a working registration are left alone.",
    words: "sync registrations missing link failed join",
    methods: ["attendance.registrations.sync", "attendance.registrations"], params: { series_id: seriesId, application_ids: { ...applicationIds, about: "Only these people. Leave out for everyone expected at the meeting." } as FieldSpec }, required: ["series_id"],
    async plan(input, ctx) {
      const row = await meetingOf(ctx, input.series_id), expected = await namedAt(ctx, row, input.application_ids);
      const due = expected.filter(item => !["Registered", "Ended", "No meetings in dates", "Needs re-registration"].includes(item.status));
      if (!due.length) refuse("Nobody needs registering. To give someone a new link use reregister_interns_in_zoom.");
      const people = due.map(item => ({ id: item.applicationId, name: item.name, email: item.email }));
      return {
        params: { id: row._id, applicationIds: people.map(person => person.id) }, people, records: [{ kind: "series", id: row._id }], title: `Register ${plural(people.length, "intern")} for "${row.title}"`,
        fields: [everyone(people), { label: "In Zoom", value: `${plural(people.length, "registration")} for the dates inside each internship. Any made by hand for the same email is replaced` }, { label: "Emails", value: "None from the portal. Zoom may email each person their link." }],
      };
    },
    outcome: registrationOutcome,
  },
  reregister_interns_in_zoom: {
    page: PAGE, title: "Give interns new Zoom links", level: "approve", test: "people", repeat: "never",
    description: "Registers named interns again when their dates or email have changed. Their old link stops working. Only for people the meeting_registrations lookup shows as \"Needs re-registration\".",
    words: "re-register new link changed dates email update",
    methods: ["attendance.registrations.sync", "attendance.registrations"], params: { series_id: seriesId, application_ids: applicationIds }, required: ["series_id", "application_ids"],
    async plan(input, ctx) {
      const row = await meetingOf(ctx, input.series_id), chosen = await namedAt(ctx, row, input.application_ids), other = chosen.filter(item => item.status !== "Needs re-registration");
      if (other.length) refuse(`${other.map(item => `${item.name} (${item.status})`).join(", ")} ${other.length === 1 ? "doesn't" : "don't"} need a new link. Leave them out.`);
      const people = chosen.map(item => ({ id: item.applicationId, name: item.name, email: item.email }));
      return {
        params: { id: row._id, applicationIds: people.map(person => person.id), update: true }, people, records: [{ kind: "series", id: row._id }], title: `New Zoom links for ${plural(people.length, "intern")}`,
        fields: [{ label: "Meeting", value: row.title }, everyone(people), { label: "In Zoom", value: "The old registration is removed and a new one is made. Old links stop working at once" }, { label: "Emails", value: "None from the portal. Zoom may email each person their new link." }],
      };
    },
    outcome: registrationOutcome,
  },
  set_zoom_email: {
    page: PAGE, title: "Change the email someone uses in Zoom", level: "approve", test: "people", repeat: "key",
    description: "Sets the email one intern is registered with for one meeting, when they join Zoom with a different address than their application's. Leave email out to go back to the application's. Someone already registered then needs reregister_interns_in_zoom.",
    words: "address wrong account registration join different", methods: ["attendance.registration.setEmail", "attendance.registrations"],
    params: { series_id: seriesId, application_id: applicationId, email: { type: "email", about: "Leave out to go back to their application's email." }, reason }, required: ["series_id", "application_id", "reason"],
    async plan(input, ctx) {
      const row = await meetingOf(ctx, input.series_id), [item] = await namedAt(ctx, row, [input.application_id]), person = { id: item!.applicationId, name: item!.name, email: item!.email }, now = str(item!.zoomEmail) || person.email, next = input.email || person.email;
      if (now.toLowerCase() === next.toLowerCase()) refuse(`${person.name} already uses ${now} for this meeting.`);
      return {
        params: { id: row._id, applicationId: person.id, email: input.email ?? "", reason: checkReason(input.reason) }, people: [person], records: [{ kind: "series", id: row._id }], detail: { name: person.name }, title: `Change ${person.name}'s Zoom email`,
        fields: [who([person]), { label: "Meeting", value: row.title }, { label: "Zoom email now", value: now }, { label: "Becomes", value: next }, { label: "Reason", value: input.reason }, { label: "Emails", value: "None" }],
        note: item!.registeredAt ? "Their link for this meeting stays as it is until they are registered again." : "Zoom registers them with this address next time.",
      };
    },
    outcome: (result, plan) => `${plan.detail?.name} now uses ${result.zoomEmail} for this meeting.`,
  },

  // ---- One day's meeting ----
  cancel_meeting_day: {
    page: PAGE, title: "Cancel one day's meeting", level: "approve", test: "people", repeat: "never", group: true,
    description: "Cancels one day of a meeting or standup in the portal, so nobody is marked absent for it. restore_meeting_day brings it back. The meeting stays in Zoom, and nobody is told.",
    words: "holiday skip session day off",
    methods: ["attendance.session.cancel"], params: { session_id: sessionId, reason }, required: ["session_id", "reason"],
    async plan(input, ctx) {
      const { session, label } = await dayOf(ctx, input.session_id), why = checkReason(input.reason);
      if (session.status === "Cancelled") refuse("This day is already cancelled.");
      const people = await attendedAt(ctx, { _id: session._id });
      return { params: { sessionId: session._id, reason: why }, ...affects(people), records: [{ kind: "session", id: session._id }], title: `Cancel ${label}`, fields: [line(people, NOT_PLANNED), { label: "Now", value: session.status }, { label: "Becomes", value: "Cancelled. Attendance for the day no longer counts, except what staff set by hand" }, { label: "Reason", value: why }, { label: "Emails", value: "None. Interns see it on their Attendance page." }] };
    },
    outcome: () => "That day is cancelled. restore_meeting_day brings it back.",
  },
  restore_meeting_day: {
    page: PAGE, title: "Restore a cancelled meeting day", level: "approve", test: "people", repeat: "never", group: true,
    description: "Brings back one cancelled day of a meeting or standup. If it already took place, its attendance counts again.",
    words: "undo cancel uncancel session day",
    methods: ["attendance.session.cancel"], params: { session_id: sessionId, reason }, required: ["session_id", "reason"],
    async plan(input, ctx) {
      const { session, label } = await dayOf(ctx, input.session_id), why = checkReason(input.reason);
      if (session.status !== "Cancelled") refuse(`This day isn't cancelled. It is ${str(session.status) || "planned"}.`);
      const people = await attendedAt(ctx, { _id: session._id });
      return { params: { sessionId: session._id, reason: why, restore: true }, ...affects(people), records: [{ kind: "session", id: session._id }], title: `Restore ${label}`, fields: [line(people, NOT_PLANNED), { label: "Now", value: `Cancelled${session.cancel?.reason ? `: ${session.cancel.reason}` : ""}` }, { label: "Becomes", value: "Back on. If it took place, its attendance counts again" }, { label: "Reason", value: why }, { label: "Emails", value: "None" }] };
    },
    outcome: result => `That day is restored. It is now ${result.session.status}.`,
  },
  sync_meeting_day: {
    page: PAGE, title: "Read a day's attendance from Zoom", level: "approve", test: "people", repeat: "key", group: true,
    description: "Reads who joined one finished meeting day from Zoom and works out attendance again. Use it when a day's results are missing or late. The day is marked as ended.",
    words: "refresh fetch report participants pull missing",
    methods: ["attendance.session.sync"], params: { session_id: sessionId }, required: ["session_id"],
    async plan(input, ctx) {
      const { session, label, meeting } = await dayOf(ctx, input.session_id);
      if (session.status === "Cancelled") refuse("This day is cancelled. Restore it first.");
      if (session.scheduledStartAt && new Date(session.scheduledStartAt) > ctx.now) refuse("This meeting hasn't started yet.");
      const side = await alsoSettles(ctx, session, meeting), people = union(await attendedAt(ctx, { _id: session._id }), side.people);
      return { params: { sessionId: session._id }, ...affects(people), records: [{ kind: "session", id: session._id }], title: `Read attendance for ${label}`, fields: [line(people, NOT_PLANNED), { label: "Now", value: session.finalizedAt ? "Results are in" : `${session.status}, results not final` }, { label: "What happens", value: `The portal reads the participants from Zoom and works out attendance again.${session.status === "Ended" ? "" : " The day is marked as ended."} What staff corrected stays.` }, ...side.fields, { label: "Emails", value: "None" }] };
    },
    outcome: result => result.ok ? `Attendance is up to date. ${result.message}` : `Zoom's attendance isn't complete yet. ${result.message}`,
  },
  finalize_meeting_day: {
    page: PAGE, title: "Finish a day with what Zoom has", level: "approve", test: "people", repeat: "never", group: true,
    description: "Finishes one meeting day with the attendance Zoom has now, even if Zoom's report isn't complete. Try sync_meeting_day first.",
    words: "close complete final results accept available",
    methods: ["attendance.session.finalize"], params: { session_id: sessionId, reason }, required: ["session_id", "reason"],
    async plan(input, ctx) {
      const { session, label, meeting } = await dayOf(ctx, input.session_id), why = checkReason(input.reason);
      if (session.status === "Cancelled") refuse("This day is cancelled. Restore it first.");
      if (session.scheduledStartAt && new Date(session.scheduledStartAt) > ctx.now) refuse("This meeting hasn't started yet.");
      const side = await alsoSettles(ctx, session, meeting), people = union(await attendedAt(ctx, { _id: session._id }), side.people);
      return { params: { sessionId: session._id, reason: why }, ...affects(people), records: [{ kind: "session", id: session._id }], title: `Finish ${label}`, fields: [line(people, NOT_PLANNED), { label: "Now", value: session.finalizedAt ? "Results are in" : `${session.status}, results not final` }, { label: "Becomes", value: `Final, from what Zoom has now. ${meeting.autoDecisions ? "Results count by themselves, so people Zoom doesn't show become Absent" : side.starts ? "Results stay Pending until staff set them, unless automatic results start as below" : "Results stay Pending until staff set them"}` }, ...side.fields, { label: "Reason", value: why }, { label: "Emails", value: "None" }] };
    },
    outcome: result => `The day is final. ${result.message ?? ""}`.trim(),
  },

  // ---- One person's result ----
  correct_attendance: {
    page: PAGE, title: "Correct someone's attendance", level: "approve", test: "people", repeat: "key",
    description: "Sets one person's result for one meeting day to Present, Late, Partial, Absent or Excused, or removes an earlier correction. It counts at once and stays whatever Zoom says.",
    words: "excuse absent present mark change status override record",
    methods: ["attendance.record.correct", "attendance.session"], params: { session_id: sessionId, application_id: applicationId, status: oneOf(["Present", "Late", "Partial", "Absent", "Excused", "Remove correction"]), reason }, required: ["session_id", "application_id", "status", "reason"],
    async plan(input, ctx) {
      const { session, label } = await dayOf(ctx, input.session_id), [row] = await applicationsFor(ctx, [input.application_id]), why = checkReason(input.reason);
      const record = await ctx.collection("attendance_records").findOne({ sessionId: session._id, applicationId: row!.id });
      if (!record) return refuse(`${row!.name} has no attendance record for that day. They weren't expected, or the day hasn't been planned.`);
      const clear = input.status === "Remove correction";
      if (clear && !record.override) refuse(`${row!.name}'s result for that day hasn't been corrected.`);
      if (!clear && record.override?.status === input.status) refuse(`${row!.name} is already set to ${input.status} for that day.`);
      const people = peopleOf([row!]);
      return {
        params: { recordId: record._id, reason: why, ...(clear ? { clear: true } : { status: input.status }) }, people, records: [{ kind: "session", id: session._id }], detail: { name: row!.name }, title: clear ? `Remove ${row!.name}'s correction` : `Mark ${row!.name} ${input.status}`,
        fields: [everyone(people), { label: "Meeting", value: label }, { label: "Now", value: `${record.effectiveStatus}${record.override ? `, set by ${record.override.by}: ${record.override.reason}` : ""}` }, { label: "Becomes", value: clear ? "What the portal worked out from Zoom" : input.status }, { label: "Reason", value: why }, { label: "Emails", value: "None. They see the result in their portal." }],
      };
    },
    outcome: (result, plan) => `${plan.detail!.name}'s result is now ${result.effectiveStatus}.`,
  },
  identify_participant: {
    page: PAGE, title: "Say who a Zoom participant was", level: "approve", test: "people", repeat: "key",
    description: "Matches someone Zoom showed but the portal didn't recognise to an intern, marks them as a guest, or undoes the guest mark. A wrong match to an intern is put right with correct_attendance. Find them with the meeting_participants lookup.",
    words: "unidentified unknown unresolved guest match identity resolve",
    methods: ["attendance.resolve", "attendance.session"],
    params: { session_id: sessionId, participant: text(200, "The name Zoom showed, from the lookup."), first_join_at: { type: "instant", about: "firstJoinAt from the lookup. Only when two have the same name." }, decision: oneOf(["intern", "guest", "undo"]), application_id: id("Only for \"intern\": who it was (application_id)."), note: text(300) },
    required: ["session_id", "participant", "decision"],
    async plan(input, ctx) {
      const { session, label, meeting } = await dayOf(ctx, input.session_id), detail = await ctx.read("attendance.session", { sessionId: session._id });
      if ((input.decision === "intern") !== Boolean(input.application_id)) throw invalid(input.decision === "intern" ? "\"application_id\" is needed to say who it was." : "\"application_id\" goes only with \"intern\".");
      const wanted = str(input.participant).toLowerCase(), at = input.first_join_at ? Date.parse(input.first_join_at) : null;
      const groups: Row[] = [...detail.unresolved, ...detail.guests].filter((group: Row) => group.names.some((name: string) => name.toLowerCase() === wanted) && (at === null || Date.parse(group.firstJoinAt) === at));
      if (!groups.length) missing(`Nobody called "${input.participant}" is waiting to be identified that day. The meeting_participants lookup lists them.`);
      if (groups.length > 1) refuse(`${groups.length} participants are called "${input.participant}". Say which with first_join_at: ${groups.map(group => clockText(group.firstJoinAt)).join(", ")}.`);
      const group = groups[0]!, rows = input.application_id ? await applicationsFor(ctx, [input.application_id]) : [], people = peopleOf(rows);
      if (rows.length && !detail.items.some((item: Row) => item.applicationId === rows[0]!.id)) refuse(`${rows[0]!.name} wasn't expected at this meeting, so they can't be matched to it.`);
      if (input.decision === "undo" && !group.decided) refuse("Nothing has been decided about this participant yet.");
      const guest = detail.guests.includes(group);
      // Results are worked out again only for a day that is final.
      const last = input.decision !== "undo" && !guest && detail.unresolved.length === 1, side = session.finalizedAt && input.decision !== "undo" ? await alsoSettles(ctx, session, meeting, last || guest || !detail.unresolved.length) : { people: [], fields: [], starts: false }, touched = union(people, side.people);
      if (input.decision === "guest" && guest) refuse("They are already marked as a guest.");
      return {
        params: { sessionId: session._id, groupKey: group.groupKey, reason: input.note ?? "", ...(input.decision === "intern" ? { applicationId: rows[0]!.id } : input.decision === "guest" ? { guest: true } : { clear: true }) },
        ...(touched.length ? { people: touched } : {}), records: [{ kind: "session", id: session._id }], title: input.decision === "intern" ? `"${group.names[0]}" was ${rows[0]!.name}` : input.decision === "guest" ? `"${group.names[0]}" was a guest` : `Undo the decision about "${group.names[0]}"`,
        fields: [{ label: "Meeting", value: label }, { label: "In Zoom", value: `${group.names.join(", ")}, joined at ${clockText(group.firstJoinAt)} IST` }, ...(people.length ? [everyone(people)] : []), { label: "Now", value: guest ? "Marked as a guest" : "Not identified" }, { label: "Becomes", value: input.decision === "intern" ? `Counted as ${rows[0]!.name}, whose attendance is worked out again${String(group.groupKey).startsWith("zoom:") ? ". The portal remembers this Zoom account for them" : ""}` : input.decision === "guest" ? "A guest, whose time counts for nobody" : "Not identified" }, ...side.fields, ...(input.note ? [{ label: "Note", value: input.note }] : []), { label: "Emails", value: "None" }],
      };
    },
    outcome: result => `Saved. ${result.unresolved.length ? `${plural(result.unresolved.length, "participant")} still not identified.` : "Nobody is left to identify that day."}`,
  },

  // ---- Team standups ----
  plan_team_standup: {
    page: STANDUPS, title: "Set a team's standup time", level: "approve", test: "people", repeat: "key", group: true,
    description: "Sets or changes the days, time and length of a team's standup, run by the portal on the company's Zoom account. A team's mentor can do this for their own team. standup_time_check says whether a time is free.",
    words: "schedule stand-up daily team meeting create reschedule move",
    methods: ["attendance.standup.schedule", "attendance.standup.get", "attendance.standup.free"],
    params: { team_id: teamId, days, start_time: startTime, duration_minutes: minutes(30), title: text(120, "Default: the team's name and \"standup\".") }, required: ["team_id", "days", "start_time", "duration_minutes"],
    async plan(input, ctx) {
      const { team, members, view } = await standupOf(ctx, input.team_id), now = view.plan ?? view.standup;
      if (team.status !== "Active") refuse(`${team.name} is archived. Restore the team first.`);
      const slot = { days: DAYS.filter(day => input.days.includes(day)) as string[], startTime: checkTime(input.start_time), durationMinutes: input.duration_minutes }, title = input.title ?? now?.title ?? `${team.name} standup`;
      const free = await ctx.read("attendance.standup.free", { teamId: team._id, ...slot });
      if (free.problem) refuse(free.problem);
      if (!free.free) refuse(`${slot.startTime} is too close to another meeting on the company's Zoom account.${free.next ? ` The next free time is ${free.next}.` : " There is no free time on those days."}`);
      if (now && when(now) === when(slot) && now.title === title && !view.plan?.error) refuse("The standup is already at that time.");
      const lacks = missingText(view);
      return {
        params: { teamId: team._id, ...slot, title }, ...(members.length ? { people: members } : {}), records: teamRecord(team._id), detail: { team: team.name }, title: view.standup ? `Move ${team.name}'s standup` : `Set up ${team.name}'s standup`,
        fields: [
          membersLine(members), { label: "Now", value: view.standup ? `${when(view.standup)}${view.standup.managed ? "" : ", in the mentor's own Zoom meeting"}` : view.plan ? `Planned: ${when(view.plan)}` : "No standup" }, { label: "Becomes", value: `${title}: ${when(slot)}` },
          { label: "In Zoom", value: lacks.length ? `Nothing yet. The meeting is made once the team has ${lacks.join(" and ")}` : view.standup?.managed ? "The meeting is changed. Everyone gets a new link if the time or days change" : `A new meeting on the company's account, with a link for each member and the mentor${view.standup ? ". It replaces the one used now" : ""}` },
          { label: "Told", value: lacks.length ? "Nobody until the meeting is made" : `${told(members, "")}, and members and the mentor get a calendar invite by email. A new title alone, or a paused standup, is told to nobody` },
        ],
        ...(free.startsOn ? { note: `Today's standup is already settled, so the new time starts on ${dayText(free.startsOn)}.` } : {}),
      };
    },
    outcome: (result, plan) => result.plan?.error ? `The time is saved, but Zoom couldn't be set up yet: ${result.plan.error} The portal tries again by itself.` : result.plan ? `The time is saved. The meeting is made once ${plan.detail!.team} is ready${result.plan.missing?.length ? ` (it still needs ${result.plan.missing.join(" and ")})` : ""}.` : `${plan.detail!.team}'s standup is set: ${when(result.standup)}.`,
  },
  plan_standups_for_teams: {
    page: PAGE, title: "Set standup times for several teams", level: "approve", test: "people", repeat: "never", group: true,
    description: "Sets a standup time for several teams that have none yet. free_standup_times suggests times that don't clash. To change a team's existing standup use plan_team_standup.",
    words: "bulk schedule stand-ups all teams many",
    methods: ["attendance.standups.save", "attendance.standups.times"],
    params: { standups: listOf({ type: "object", fields: { team_id: teamId, days, start_time: startTime, duration_minutes: minutes(30) }, required: ["team_id", "days", "start_time", "duration_minutes"] }, 50) }, required: ["standups"],
    async plan(input, ctx) {
      const chosen: Row[] = input.standups, ids = chosen.map(item => item.team_id);
      if (new Set(ids).size !== ids.length) throw invalid("A team is listed twice.");
      const teams: { team: Row; members: Person[]; slot: Row; view: Row }[] = [];
      for (const item of chosen) {
        const { team, members, view } = await standupOf(ctx, item.team_id), slot = { days: DAYS.filter(day => item.days.includes(day)) as string[], startTime: checkTime(item.start_time), durationMinutes: item.duration_minutes };
        if (team.status !== "Active") refuse(`${team.name} is archived. Leave it out.`);
        if (view.standup) refuse(`${team.name} already has a standup. Change it with plan_team_standup.`);
        const problem = slotProblem(slot, members.length);
        if (problem) refuse(`${team.name}: ${problem}`);
        teams.push({ team, members, slot, view });
      }
      const people = [...new Map(teams.flatMap(item => item.members).map(person => [person.id, person])).values()], waiting = teams.filter(item => missingText(item.view).length);
      return {
        params: { items: teams.map(({ team, slot }) => ({ teamId: team._id, ...slot })) }, ...(people.length ? { people } : {}), records: ids.map(id => ({ kind: "team" as const, id })), title: `Set standup times for ${plural(teams.length, "team")}`,
        fields: [...teams.map(({ team, slot, view }) => ({ label: team.name, value: `${view.plan ? `${when(view.plan)} (planned, not made yet) → ` : ""}${when(slot as any)}` })), membersLine(people), { label: "In Zoom", value: `${plural(teams.length - waiting.length, "meeting")} made on the company's account within a few minutes${waiting.length ? `. ${names(waiting.map(item => ({ id: "", name: item.team.name })))} wait until they have members, a mentor and a project` : ""}` }, { label: "Told", value: "As each meeting is made, its members get a portal notification and a calendar invite by email" }],
      };
    },
    outcome: result => `${plural(result.planned, "standup")} planned. The portal makes the Zoom meetings within a few minutes.`,
  },
  cancel_standup_plan: {
    page: STANDUPS, title: "Drop a planned standup change", level: "approve", test: "people", repeat: "key", group: true,
    description: "Drops a standup time that is saved but not in Zoom yet, for example while the team has no project. A standup already running carries on as it is.",
    words: "undo waiting plan remove schedule",
    methods: ["attendance.standup.cancelPlan", "attendance.standup.get"], params: { team_id: teamId }, required: ["team_id"],
    async plan(input, ctx) {
      const { team, members, view } = await standupOf(ctx, input.team_id);
      if (!view.plan) refuse(`${team.name} has no standup change waiting.`);
      return { params: { teamId: team._id }, ...(members.length ? { people: members } : {}), records: teamRecord(team._id), detail: { team: team.name }, title: `Drop ${team.name}'s planned standup`, fields: [membersLine(members), { label: "Waiting", value: when(view.plan) }, { label: "Becomes", value: view.standup ? `Stays at ${when(view.standup)}` : "No standup" }, { label: "Told", value: "Nobody" }] };
    },
    outcome: (result, plan) => result.plan ? "The plan is still there. Check the team's Standup tab." : `${plan.detail!.team}'s planned change is dropped.`,
  },
  switch_team_standup: {
    page: STANDUPS, title: "Pause or resume a team's standup", level: "approve", test: "people", repeat: "key", group: true,
    description: "Pauses a team's standup, or turns it back on. Members get a portal notification either way, and days while it is paused never count against anyone.",
    words: "stop start off on holiday stand-up",
    methods: ["attendance.standup.switch", "attendance.standup.get"], params: { team_id: teamId, on: bool("true to resume, false to pause."), reason: text(300, "Optional note for the staff history. Members don't see it.") }, required: ["team_id", "on"],
    async plan(input, ctx) {
      const { team, members, view } = await standupOf(ctx, input.team_id);
      if (!view.standup) refuse(`${team.name} has no standup yet.`);
      if (view.standup.active === input.on) refuse(`${team.name}'s standup is already ${input.on ? "on" : "paused"}.`);
      const lacks = missingText(view).filter(item => item !== "a mentor");
      if (input.on && (lacks.length || team.status !== "Active")) refuse(team.status !== "Active" ? `${team.name} is archived. Restore it first.` : `${team.name} needs ${lacks.join(" and ")} first.`);
      return {
        params: { teamId: team._id, on: input.on, ...(input.reason ? { reason: input.reason } : {}) }, ...(members.length ? { people: members } : {}), records: teamRecord(team._id), detail: { team: team.name }, title: `${input.on ? "Resume" : "Pause"} ${team.name}'s standup`,
        fields: [membersLine(members), { label: "When", value: when(view.standup) }, { label: "Now", value: view.standup.active ? "On" : "Paused" }, { label: "Becomes", value: input.on ? "On, from the next standup" : "Paused. Today's is cancelled if nobody has joined yet" }, { label: "Message", value: input.on ? `${team.name}'s standups are back on. Your next standup is on your Attendance page.` : `${team.name}'s standups are paused. You don't need to join until your mentor turns them back on.` }, { label: "Told", value: `${told(members, "")}, and the calendar invite is ${input.on ? "sent again" : "cancelled"} by email` }, ...(input.reason ? [{ label: "Note", value: input.reason }] : [])],
      };
    },
    outcome: (result, plan) => `${plan.detail!.team}'s standup is ${result.standup.active ? "on" : "paused"}.`,
  },
  use_own_zoom_for_standup: {
    page: STANDUPS, title: "Use a mentor's own Zoom meeting", level: "approve", test: "people", repeat: "never", group: true,
    description: "Connects a Zoom meeting someone already made as a team's standup. Its days and time are read from Zoom. The person gives you its meeting ID. Mentors can connect only a meeting they host.",
    words: "connect existing zoom meeting standup own",
    methods: ["attendance.standup.save", "attendance.standup.get", "attendance.standup.preview"], params: { team_id: teamId, zoom_meeting_id: zoomMeetingId, title: text(120) }, required: ["team_id", "zoom_meeting_id"],
    async plan(input, ctx) {
      const { team, members, view } = await standupOf(ctx, input.team_id), zoom = zoomDigits(input.zoom_meeting_id), lacks = missingText(view).filter(item => item !== "a mentor");
      if (team.status !== "Active") refuse(`${team.name} is archived. Restore it first.`);
      if (lacks.length) refuse(`${team.name} needs ${lacks.join(" and ")} first.`);
      if (view.standup?.managed && view.standup.zoomMeetingId === zoom) refuse("The portal runs this meeting. Change its time with plan_team_standup.");
      const found = await ctx.read("attendance.standup.preview", { teamId: team._id, zoomMeetingId: zoom }), title = input.title ?? view.standup?.title ?? `${team.name} standup`;
      return {
        params: { teamId: team._id, zoomMeetingId: zoom, title }, people: members, records: teamRecord(team._id), detail: { team: team.name }, title: `Use a Zoom meeting for ${team.name}'s standup`,
        fields: [
          membersLine(members), { label: "In Zoom", value: `${found.topic || "Untitled meeting"}, ending in ${zoom.slice(-3)}: ${when(found)}, until ${dayText(found.lastDate)}` }, { label: "Now", value: view.standup ? when(view.standup) : "No standup" }, { label: "Becomes", value: `${title}: ${when(found)}` },
          { label: "Links", value: found.registrationOn ? "Each member gets their own link" : "Registration is turned on in Zoom, which removes anyone registered there now. Each member gets their own link" }, { label: "Told", value: view.standup && when(view.standup) === when(found) && !found.replaces ? "Nobody" : `${told(members, "")}, and a calendar invite by email` },
        ],
        ...(view.standup?.managed ? { note: "The meeting the portal made is deleted from Zoom once its last attendance is in." } : {}),
      };
    },
    outcome: (result, plan) => `${plan.detail!.team}'s standup now uses that meeting: ${when(result.standup)}.`,
  },
};

/** Batches the portal has, so a typing mistake doesn't make a meeting for nobody. */
async function knownBatches(ctx: PlanContext, wanted: string[]) {
  if (!wanted.length) return;
  const known: string[] = (await ctx.read("program.batchOverview")).batches.map((batch: Row) => batch.name), unknown = wanted.filter(name => !known.includes(name));
  if (unknown.length) refuse(`There is no batch called ${unknown.join(", ")}. The batches are ${known.join(", ")}.`);
}
async function namedAt(ctx: PlanContext, row: Row, ids?: string[]) {
  if (ids) await applicationsFor(ctx, ids);
  const expected = await expectedAt(ctx, row._id);
  if (!ids) return expected;
  const absent = ids.filter(one => !expected.some(item => item.applicationId === one));
  if (absent.length) refuse(`${absent.join(", ")} ${absent.length === 1 ? "isn't" : "aren't"} expected at "${row.title}".`);
  return expected.filter(item => ids.includes(item.applicationId));
}
/** Everyone with a record on these days, erased people left out. */
async function attendedAt(ctx: PlanContext, sessions: Row): Promise<Person[]> {
  const days: Row[] = await ctx.collection("attendance_sessions").find(sessions, { projection: { _id: 1 } }).toArray(), rows: Row[] = await ctx.collection("attendance_records").find({ sessionId: { $in: days.map(day => day._id) } }).toArray();
  return union(rows.map(row => ({ id: row.applicationId, name: str(row.member?.name) || row.applicationId, ...(str(row.member?.email) ? { email: str(row.member.email) } : {}) }))).sort((a, b) => a.name.localeCompare(b.name));
}
/**
 * What working out one day again can do beyond that day's own numbers (attendance-records.ts, `computeRecords`
 * and `startAutomaticResults`): people held at "Requires review" become Absent once nobody is unidentified, and
 * a team standup's first clean day turns automatic results on and releases every finished day.
 */
async function alsoSettles(ctx: PlanContext, session: Row, meeting: Row, clean = true): Promise<{ people: Person[]; fields: CardField[]; starts: boolean }> {
  if (!clean) return { people: [], fields: [], starts: false };
  const records: Row[] = await ctx.collection("attendance_records").find({ sessionId: session._id, calculatedStatus: "Requires review", flags: "unresolved-participants" }).toArray();
  const held = records.filter(row => !row.override).map(row => ({ id: row.applicationId, name: str(row.member?.name) || row.applicationId, ...(str(row.member?.email) ? { email: str(row.member.email) } : {}) })).sort((a, b) => a.name.localeCompare(b.name));
  const starts = Boolean(meeting.teamId) && !meeting.autoDecisions && !meeting.autoDecisionsChangedAt && session.scheduled !== false;
  const past = starts ? await attendedAt(ctx, { seriesId: meeting._id, finalizedAt: { $exists: true } }) : [], days = starts ? await ctx.collection("attendance_sessions").countDocuments({ seriesId: meeting._id, finalizedAt: { $exists: true }, _id: { $ne: session._id } }) : 0;
  return {
    people: union(held, past), starts, fields: [
      ...(held.length ? [{ label: `Can become Absent (${held.length})`, value: `${names(held, 100)}. They are held at "Requires review" only while someone is unidentified` }] : []),
      ...(starts ? [{ label: "Automatic results", value: `If everyone who joined is now recognised by their own link, this standup's results start counting by themselves from here on${days ? `, and so do ${plural(days, "earlier finished day")}` : ""}. Absences can lead to warnings` }, ...(past.length ? [{ label: `Whose results would count (${past.length})`, value: names(past, 100) }] : [])] : []),
    ],
  };
}
function registrationOutcome(result: Row) {
  const parts = [result.registered && `${plural(result.registered, "person", "people")} registered.`, result.updated && `${plural(result.updated, "person", "people")} given a new link.`, result.failed && `${result.failed} failed: ${[...new Set(result.errors.map((item: Row) => item.message))].slice(0, 3).join(" ")}`, result.waiting && `${result.waiting} reached Zoom's daily limit and wait until tomorrow.`].filter(Boolean);
  return parts.join(" ") || "Nobody needed registering.";
}
