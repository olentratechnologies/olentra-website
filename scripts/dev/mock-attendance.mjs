// Zoom attendance for the database-free preview (scripts/dev/mock-intern-backend.mjs): the real
// attendance module on an in-memory store with a fake Zoom client, so sessions, records, reports,
// registrations and the identity check are the real service's. Seeded with synthetic interns
// (example.com) and a week of stand-ups replayed through the module's own webhook and sync path.
// Nothing reaches Zoom or sends email; requests run as the signed-in preview account.
import crypto from "node:crypto";
import { createAttendanceSetup } from "../../backend/realtime-server/src/modules/attendance/attendance-setup.ts";
import { ZoomError } from "../../backend/realtime-server/src/modules/zoom/zoom-client.ts";
import { createMemoryDb } from "../../backend/realtime-server/tests/unit/memory-mongo.ts";

const MEETING = "81234567890";
const PEOPLE = [
  ["anika", "Anika Rao", "full_time"], ["bharat", "Bharat Iyer", "full_time"], ["chaya", "Chaya Menon", "part_time"],
  ["deepak", "Deepak Nair", "part_time"], ["esha", "Esha Kapoor", "full_time"], ["farid", "Farid Khan", "full_time"],
];
// Weekday stand-ups at 10:00 IST (04:30 UTC) from Tue 1 to Mon 7 Dec 2026; 8 Dec is today's.
const PAST = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07"];
const DAYS = [...PAST, "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];

/**
 * `standupTeams`: the preview's teams (mock-teams.mjs), so a team standup can be set up. Any meeting
 * ID starting with 82 is hosted by the preview mentor (weekdays, 11:00 IST, 15 minutes); 83… is
 * someone else's hour-long meeting; anything else doesn't exist. Standups the portal runs are made
 * here too (IDs starting with 84), with the dates Zoom would give them.
 */
export function createAttendanceMock({ standupTeams = () => [] } = {}) {
  const store = createMemoryDb();
  const prefix = "";
  const id = (key) => `OL-MOCK-AT-${key.toUpperCase()}`;
  store.seed(`${prefix}applications`, PEOPLE.map(([key, name, schedule]) => ({ _id: id(key), name, email: `${key}@example.com`, status: "Joined", schedule, batch: "Batch 2", version: 1, startDate: "2026-11-30", endDate: "2027-02-26" })));
  store.seed(`${prefix}interns`, PEOPLE.map(([key], index) => ({ _id: `INT-${id(key)}`, applicationId: id(key), status: "Active", batch: index % 3 === 0 ? "Batch 1" : "Batch 2" })));
  let clock = new Date("2026-12-01T00:00:00Z");
  const zoom = {
    participants: new Map(),
    mode: 3,
    // Team meetings whose registration has been turned on.
    registrationOn: new Set(),
    registrants: new Map(),
    // Meetings the portal made, by ID.
    made: new Map(),
    occurrences: DAYS.map((date) => ({ occurrence_id: String(Date.parse(`${date}T04:30:00Z`)), start_time: `${date}T04:30:00Z`, duration: 30, status: "available" })),
  };
  const daily = () => ({ id: Number(MEETING), type: 8, topic: "Daily stand-up", settings: { approval_type: 0, registration_type: zoom.mode }, occurrences: zoom.occurrences });
  const weekday = ["", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  /** The dates of a weekly meeting in India time, as Zoom lists them. */
  function datesOf({ start_time: start, duration, recurrence }) {
    const days = recurrence.weekly_days.split(",").map((day) => weekday[Number(day)]), dates = [];
    for (let at = Date.parse(`${start}+05:30`); at <= Date.parse(recurrence.end_date_time); at += 86_400_000) {
      if (days.includes(new Date(at).toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" }))) dates.push({ occurrence_id: String(at), start_time: new Date(at).toISOString(), duration, status: "available" });
    }
    return dates;
  }
  const fake = {
    createMeeting: async (hostEmail, meeting) => {
      const made = { id: 84000000001 + zoom.made.size, host_email: hostEmail, ...meeting, occurrences: datesOf(meeting) };
      zoom.made.set(String(made.id), made);
      return made;
    },
    deleteMeeting: async (meetingId) => { zoom.made.delete(String(meetingId)); },
    endMeeting: async () => undefined,
    getMeeting: async (meetingId) => {
      if (zoom.made.has(String(meetingId))) return structuredClone(zoom.made.get(String(meetingId)));
      if (meetingId === MEETING) return daily();
      if (!/^8[23]/.test(meetingId)) throw new ZoomError("Reading the Zoom meeting failed (404).", 404, 3001);
      const mine = meetingId.startsWith("82");
      const dates = Array.from({ length: 28 }, (_, index) => new Date(Date.now() + index * 86_400_000)).filter((date) => date.getUTCDay() % 6).map((date) => date.toISOString().slice(0, 10));
      return { id: Number(meetingId), type: 8, topic: mine ? "Team standup" : "Leadership sync", host_email: mine ? "mentor@example.com" : "director@example.com", duration: mine ? 15 : 60, settings: zoom.registrationOn.has(meetingId) ? { approval_type: 0, registration_type: 3 } : { approval_type: 2 }, occurrences: dates.map((date) => ({ occurrence_id: String(Date.parse(`${date}T05:30:00Z`)), start_time: `${date}T05:30:00Z`, duration: 15, status: "available" })) };
    },
    updateMeeting: async (meetingId, patch) => {
      const made = zoom.made.get(String(meetingId));
      if (made) { Object.assign(made, structuredClone(patch)); if (patch.recurrence) made.occurrences = datesOf(made); return; }
      if (meetingId !== MEETING) zoom.registrationOn.add(meetingId); else if (patch?.settings?.registration_type) zoom.mode = patch.settings.registration_type;
    },
    listRegistrants: async () => [...zoom.registrants.values()],
    deleteRegistrant: async (_id, registrantId) => { for (const [email, row] of zoom.registrants) if (row.id === registrantId) zoom.registrants.delete(email); },
    addRegistrant: async (_id, person, occurrenceIds = []) => {
      const registrant = `R-${person.email.split("@")[0]}`;
      zoom.registrants.set(person.email, { id: registrant, email: person.email, occurrences: occurrenceIds });
      return { registrant_id: registrant, join_url: `https://example.zoom.us/w/${MEETING}?tk=${registrant}` };
    },
    listPastInstances: async () => [],
    listPastParticipants: async (uuid) => { const rows = zoom.participants.get(uuid); if (!rows) throw new ZoomError("Listing Zoom meeting participants failed (404: Meeting not found).", 404, 3001); return rows; },
    reportParticipants: async () => { throw new ZoomError("Not allowed.", 403); },
  };
  const module = createAttendanceSetup({ collection: (name) => store.collection(name), transact: async (_key, _actor, _input, run) => run(undefined), zoom: fake, webhookConfigured: true, linkKey: crypto.randomBytes(32), now: () => clock });
  const domain = { execute: module.execute, ingestZoomEvent: module.ingest, runAttendanceTick: (at) => module.tick(at) };
  const admin = { id: "STAFF-MOCK-ADMIN", role: "company", name: "Preview Admin", email: "admin@example.com", staffRole: "admin", permissions: [], sessionVersion: 1 };
  const key = () => `mock-at-${crypto.randomUUID().replaceAll("-", "")}`;
  let ts = 1;
  const send = (event, object) => domain.ingestZoomEvent({ event, eventTs: ts++, payload: { object: { id: MEETING, ...object } } });
  const tick = (iso) => { clock = new Date(iso); return domain.runAttendanceTick(clock); };
  const iso = (date, hhmm) => `${date}T${hhmm}:00Z`;
  // Per day: [registrant key, join, leave] in UTC (the meeting is 04:30–05:00); missing people were absent.
  const plan = (index) => [
    ["anika", "04:28", "05:00"], ["bharat", index % 2 ? "04:37" : "04:30", "05:00"], ["chaya", "04:31", index === 3 ? "04:45" : "05:00"],
    ...(index === 2 ? [] : [["deepak", "04:29", "05:00"]]), ["esha", "04:30", "05:00"], ...(index === 4 ? [] : [["farid", "04:33", "04:58"]]),
  ];
  const ready = (async () => {
    const series = await domain.execute("attendance.series.save", { title: "Daily stand-up", zoomMeetingId: MEETING, startTime: "10:00", durationMinutes: 30, days: ["mon", "tue", "wed", "thu", "fri"] }, admin, key());
    store.collection(`${prefix}attendance_series`).rows.find((row) => row._id === series.id).createdAt = "2026-12-01T00:00:00.000Z";
    await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key());
    for (const [index, date] of PAST.entries()) {
      await tick(iso(date, "03:00"));
      const uuid = `MOCK-UUID-${date}==`;
      await send("meeting.started", { uuid, start_time: iso(date, "04:29") });
      for (const [person, join] of plan(index)) await send("meeting.participant_joined", { uuid, participant: { user_name: PEOPLE.find((row) => row[0] === person)[1], participant_uuid: `p-${person}`, registrant_id: `R-${person}`, email: `${person}@example.com`, join_time: iso(date, join) } });
      if (index === 4) await send("meeting.participant_joined", { uuid, participant: { user_name: "Guest iPhone", participant_uuid: "p-guest", join_time: iso(date, "04:40") } });
      await send("meeting.ended", { uuid, start_time: iso(date, "04:29"), end_time: iso(date, "05:00") });
      await tick(iso(date, "05:01"));
      zoom.participants.set(uuid, [
        ...plan(index).map(([person, join, leave], n) => ({ name: PEOPLE.find((row) => row[0] === person)[1], join_time: iso(date, join), leave_time: iso(date, leave), registrant_id: `R-${person}`, user_id: String(n + 1), user_email: `${person}@example.com` })),
        ...(index === 4 ? [{ name: "Guest iPhone", join_time: iso(date, "04:40"), leave_time: iso(date, "04:55"), user_id: "99" }] : []),
      ]);
      await tick(iso(date, "05:06"));
    }
    await domain.execute("attendance.series.autoDecisions", { id: series.id, on: true, reason: "Identity check passed with 6 preview interns" }, admin, key());
    // Today: the session exists and is waiting to start.
    await tick(new Date().toISOString());
  })().catch((error) => { console.error("[mock] attendance seed failed:", error); });
  /** Copies the preview's teams into this store, so changes on the Teams page are seen here. */
  function syncTeams() {
    const teams = standupTeams(), rows = (name) => store.collection(`${prefix}${name}`).rows;
    rows("teams").splice(0, Infinity, ...teams.map(({ id: _id, people: _people, ...team }) => ({ _id, ...team })));
    rows("team_memberships").splice(0, Infinity, ...teams.filter((team) => team.status === "Active").flatMap((team) => team.members.map((_id) => ({ _id, teamId: team.id }))));
    for (const person of teams.flatMap((team) => team.people)) {
      if (rows("applications").some((row) => row._id === person.id)) continue;
      rows("applications").push({ _id: person.id, name: person.name, email: person.email, status: "Joined", schedule: "full_time", batch: person.batch, version: 1 });
      rows("interns").push({ _id: `INT-${person.id}`, applicationId: person.id, status: "Active", batch: person.batch });
    }
  }
  /** A finished sample day for a newly connected team standup, so its attendance can be previewed. */
  function sampleDay(teamId) {
    const seriesId = `ATS-${teamId}`, date = "2026-12-16", _id = `ATSN-${seriesId}-${date}`, start = `${date}T05:30:00.000Z`;
    const series = store.collection(`${prefix}attendance_series`).rows.find((row) => row._id === seriesId);
    if (!series?.active || store.collection(`${prefix}attendance_sessions`).rows.some((row) => row.seriesId === seriesId)) return;
    const members = standupTeams().find((team) => team.id === teamId).people;
    const results = members.map((person, index) => ({ person, status: ["Present", "Late", "Present", "Absent"][index % 4] }));
    const count = (status) => results.filter((row) => row.status === status).length;
    const counts = { counts: { Present: count("Present"), Late: count("Late"), Partial: 0, Absent: count("Absent"), Excused: 0, Pending: 0, "Requires review": 0, Cancelled: 0 } };
    store.seed(`${prefix}attendance_sessions`, [{ _id, seriesId, date, title: series.title, zoomMeetingId: series.zoomMeetingId, timezone: series.timezone, startTime: "11:00", durationMinutes: 15, scheduledStartAt: start, scheduledEndAt: `${date}T05:45:00.000Z`, scheduled: true, policy: series.policy, status: "Ended", syncStatus: "Completed", finalizedAt: `${date}T05:50:00.000Z`, counts, calculatedCounts: counts, unresolvedCount: 0, syncLog: [] }]);
    store.seed(`${prefix}attendance_records`, results.map(({ person, status }) => ({ _id: `ATRC-${_id}-${person.id}`, sessionId: _id, seriesId, date, applicationId: person.id, member: { name: person.name, email: person.email, batch: person.batch, scheduleId: "full_time" }, expected: true, required: true, metrics: status === "Absent" ? null : { firstJoinAt: `${date}T05:${status === "Late" ? "37" : "29"}:00.000Z`, lastLeaveAt: `${date}T05:45:00.000Z`, creditedSeconds: status === "Late" ? 480 : 900, percent: status === "Late" ? 53 : 100 }, calculatedStatus: status, effectiveStatus: "Pending", override: null, corrections: [], flags: [], matchedBy: [] })));
  }
  // Staff who can mentor or run teams, so a mentor's link and calendar invite can be made.
  store.seed(`${prefix}accounts`, [["STAFF-MOCK-MENTOR", "Priya Nair", "mentor@example.com"], ["STAFF-MOCK-MENTOR2", "Arjun Mehta", "arjun.mehta@example.com"], ["STAFF-MOCK-MENTOR3", "Sana Qureshi", "sana.qureshi@example.com"]].map(([_id, name, email]) => ({ _id, role: "company", staffRole: "mentor", name, email, sessionVersion: 1 })));
  return {
    ready,
    /** Plans standups for teams just built (the real service does this in the same transaction). */
    planStandups: async (items, actor) => { await ready; clock = new Date(); syncTeams(); return module.planStandups(items, actor, undefined); },
    /** One `attendance.*` request as the signed-in preview account; the domain checks the role itself. */
    execute: async (method, params, actor) => { await ready; clock = new Date(); syncTeams();
      // The preview has no background jobs: opening a page does what the minute job would have done.
      if (method === "attendance.setup" || method === "attendance.standup.get") await domain.runAttendanceTick(clock);
      const data = await domain.execute(method, params, actor, key()); if (method === "attendance.standup.save" || method === "attendance.standup.schedule") sampleDay(params.teamId); return data; },
  };
}
