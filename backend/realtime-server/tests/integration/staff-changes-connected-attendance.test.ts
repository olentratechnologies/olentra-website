import { afterAll, beforeAll, expect, test } from "bun:test";
import { addDays, weekdayOf } from "../../src/modules/attendance/attendance-calculator";
import { ZoomError } from "../../src/modules/zoom/zoom-client";
import { ATTENDANCE_CHANGES } from "../../src/modules/staff-access/writes/connected-attendance";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/**
 * The changes to meetings, attendance and standups that the staff assistant can prepare, run against
 * a stand-in Zoom that records every call. The portal's clock starts at 08:30 IST on Thu 17 Dec 2026.
 */
let w: World, clock = new Date("2026-12-17T03:00:00Z");
const BATCH = "81234567890", TRIAL = "81234567891", OWN = "85555555555", UUID = "UUID-1==", WEEK = ["mon", "tue", "wed", "thu", "fri"];
const people: Record<string, Awaited<ReturnType<World["applicant"]>>> = {}, zoom = standIn();
const id = (name: string) => people[name]!.application;

function standIn() {
  const calls: string[] = [], meetings = new Map<string, any>(), registrants = new Map<string, any>(), participants = new Map<string, any[]>();
  let next = 900000001, nextPerson = 1;
  const datesOf = (body: any) => {
    const wanted = body.recurrence.weekly_days.split(",").map((day: string) => ["", "sun", "mon", "tue", "wed", "thu", "fri", "sat"][Number(day)]), out: any[] = [];
    for (let date = body.start_time.slice(0, 10); date <= new Date(Date.parse(body.recurrence.end_date_time) + 19_800_000).toISOString().slice(0, 10); date = addDays(date, 1)) if (wanted.includes(weekdayOf(date))) {
      const start_time = new Date(Date.parse(`${date}T${body.start_time.slice(11).replace(/Z?$/, "Z")}`) - 19_800_000).toISOString().replace(".000", "");
      out.push({ occurrence_id: String(Date.parse(start_time)), start_time, duration: body.duration, status: "available" });
    }
    return out;
  };
  const add = (id: string, topic: string, time: string, duration: number, registration: number) => {
    const body = { type: 8, topic, timezone: "Asia/Kolkata", start_time: `2026-12-17T${time}:00`, duration, recurrence: { type: 2, repeat_interval: 1, weekly_days: "2,3,4,5,6", end_date_time: "2027-01-29T18:00:00Z" }, settings: { approval_type: registration ? 0 : 2, registration_type: registration || 1 } };
    meetings.set(id, { id: Number(id), host_email: "standups@example.com", ...body, occurrences: datesOf(body) });
  };
  add(BATCH, "Daily stand-up", "10:00", 30, 0); add(TRIAL, "Trial", "12:00", 30, 3); add(OWN, "Orbit sync", "16:00", 15, 3);
  const found = (id: string) => meetings.get(id) ?? (() => { throw new ZoomError("Meeting does not exist (404).", 404, 3001); })();
  const client: any = {
    getMeeting: async (id: string) => { const meeting = found(id); calls.push(`read ${id}`); return structuredClone({ ...meeting, occurrences: meeting.occurrences.filter((item: any) => Date.parse(item.start_time) > clock.getTime()) }); },
    createMeeting: async (host: string, body: any) => { calls.push(`create ${body.topic}`); const id = String(next++); meetings.set(id, { id: Number(id), host_email: host, ...structuredClone(body), occurrences: datesOf(body) }); return meetings.get(id); },
    updateMeeting: async (id: string, patch: any) => { calls.push(`update ${id}`); const meeting = found(id); Object.assign(meeting, structuredClone(patch), { settings: { ...meeting.settings, ...patch.settings } }); if (patch.recurrence) meeting.occurrences = datesOf(meeting); },
    deleteMeeting: async (id: string) => { calls.push(`delete ${id}`); meetings.delete(id); }, endMeeting: async (id: string) => { calls.push(`end ${id}`); },
    listRegistrants: async (id: string) => [...registrants].filter(([, row]) => row.meeting === id).map(([rid, row]) => ({ id: rid, email: row.email })),
    deleteRegistrant: async (_id: string, rid: string) => { calls.push(`unregister ${registrants.get(rid)?.email}`); registrants.delete(rid); },
    addRegistrant: async (id: string, person: any) => { calls.push(`register ${person.email}`); const rid = `R${nextPerson++}`; registrants.set(rid, { meeting: id, email: person.email }); return { registrant_id: rid, join_url: `https://zoom.us/w/${id}?tk=${rid}` }; },
    listPastInstances: async () => [], listPastParticipants: async (uuid: string) => { calls.push(`participants ${uuid}`); const rows = participants.get(uuid); if (!rows) throw new ZoomError("Meeting not found (404).", 404, 3001); return rows; },
    reportParticipants: async () => { throw new ZoomError("403", 403); },
  };
  return { client, calls, participants, registrant: (email: string) => [...registrants].find(([, row]) => row.email === email)?.[0] };
}
/** What Zoom was asked to change since the last look. Reads are left out. */
const asked = () => zoom.calls.splice(0).filter(call => !call.startsWith("read"));
/** Registering goes on after the answer. Waits for that many registrations, however slow this Mac is, and then for any that shouldn't come. */
const settle = async (registrations = 0) => {
  for (let tries = 0; tries < 200 && zoom.calls.filter(call => call.startsWith("register")).length < registrations; tries++) await Bun.sleep(50);
  await Bun.sleep(300);
};
const tick = async (at: string) => { clock = new Date(at); await w.domain.runAttendanceTick(clock); await settle(); };
const records = () => w.c("attendance_records").find({ sessionId: w.bag.session } as any).toArray() as Promise<any[]>;
const result = async (name: string) => (await records()).find(row => row.applicationId === id(name))?.effectiveStatus;
const row = (name: string, id: string) => w.c(name).findOne({ _id: id } as any) as Promise<any>;
const told = (name: string) => w.c("notifications").countDocuments({ applicationId: id(name) } as any);

beforeAll(async () => {
  w = await createWorld("attendance", { zoom: { client: zoom.client, webhookSecret: "made-up", linkKey: Buffer.alloc(32, 7), now: () => clock } });
  for (const name of ["Ana Rao", "Ben Das", "Cy Lal"]) people[name] = await w.intern(name);
  for (const name of ["Omi Kaur", "Pia Shah", "Nev Roy"]) people[name] = await w.intern(name, { application: { batch: "Batch 2" }, intern: { batch: "Batch 2" } });
  people["Tess Trial"] = await w.intern("Tess Trial", { application: { test: true } });
  await w.c("offers").insertMany(Object.values(people).map((person, index) => ({ _id: `OFR-${index}`, applicationId: person.application, status: "Accepted", startOn: "2026-11-02", endOn: "2027-01-22" })) as any);
  await w.c("accounts").insertOne({ _id: "ACC-mentor", role: "company", staffRole: "mentor", sessionVersion: 1, email: "priya.mentor@example.com", name: "Priya Mentor" } as any);
  await w.c("teams").insertMany([
    { _id: "TEAM-orbit", name: "Orbit", batch: "Batch 2", members: [id("Omi Kaur"), id("Pia Shah")], projectIds: ["PRJ-1"], mentorId: "ACC-mentor", mentorName: "Priya Mentor", status: "Active" },
    { _id: "TEAM-nova", name: "Nova", batch: "Batch 2", members: [id("Nev Roy")], projectIds: [], mentorId: "ACC-mentor", mentorName: "Priya Mentor", status: "Active" },
  ] as any);
  await w.c("projects").insertOne({ _id: "PRJ-1", name: "Orbit project", status: "In progress", team: [id("Omi Kaur"), id("Pia Shah")], teamIds: ["TEAM-orbit"], links: [] } as any);
  await w.c("team_memberships").insertMany([{ _id: id("Omi Kaur"), teamId: "TEAM-orbit" }, { _id: id("Pia Shah"), teamId: "TEAM-orbit" }, { _id: id("Nev Roy"), teamId: "TEAM-nova" }] as any);
  await w.c("settings").updateOne({ _id: "standups" } as any, { $set: { hostEmail: "standups@example.com" } }, { upsert: true });
}, 60_000);
afterAll(() => w?.close(), 60_000);

const series = () => ({ series_id: w.bag.series }), day = () => ({ session_id: w.bag.session }), EVERYONE = "Ana Rao, Ben Das, Cy Lal";
const samples: Sample[] = [
  { action: "add_batch_meeting", input: () => ({ title: "Daily stand-up", zoom_meeting_id: "812 3456 7890", start_time: "10:00", duration_minutes: 30, days: WEEK, batches: ["Batch 1"] }), card: ["ending in 890", "Batch 1, full-time and part-time interns", "10:00 IST", EVERYONE], after: async (_w, outcome) => {
    w.bag.series = outcome.match(/series_id is (\S+)\./)![1]; expect(asked()).toEqual([]);
    await w.c("attendance_series").updateOne({ _id: w.bag.series } as any, { $set: { createdAt: "2026-12-17T00:00:00.000Z" } });
  } },
  { action: "add_batch_meeting", test: true, input: () => ({ title: "Trial meeting", zoom_meeting_id: TRIAL, start_time: "12:00", duration_minutes: 30, days: WEEK }), card: ["Tess Trial"], after: (_w, outcome) => { w.bag.trial = outcome.match(/series_id is (\S+)\./)![1]; } },
  { action: "check_zoom_meeting", input: series, card: ["Nothing changes in Zoom"], after: (_w, outcome) => { expect(outcome).toMatch(/isn't ready\. Registration is off/); expect(zoom.calls.splice(0)).toEqual([`read ${BATCH}`]); } },
  { action: "turn_on_zoom_registration", input: series, card: [EVERYONE, "Nobody is registered yet"], after: () => expect(asked()).toEqual([`update ${BATCH}`]) },
  { action: "register_interns_in_zoom", input: series, card: ["3 registrations"], after: (_w, outcome) => { expect(outcome).toBe("3 people registered."); expect(asked().sort()).toEqual(["register ana.rao@example.com", "register ben.das@example.com", "register cy.lal@example.com"]); } },
  { action: "reregister_interns_in_zoom", input: async () => { await w.c("offers").updateOne({ applicationId: id("Ana Rao") } as any, { $set: { endOn: "2027-01-08" } }); return { ...series(), application_ids: [id("Ana Rao")] }; }, card: ["Old links stop working at once"], after: () => expect(asked()).toEqual(["unregister ana.rao@example.com", "register ana.rao@example.com"]) },
  { action: "set_zoom_email", input: () => ({ ...series(), application_id: id("Ben Das"), email: "ben.zoom@example.com", reason: "Joins with another account" }), card: ["ben.das@example.com", "ben.zoom@example.com", "until they are registered again"], after: (_w, outcome) => expect(outcome).toContain("ben.zoom@example.com") },
  { action: "set_zoom_email", input: () => ({ ...series(), application_id: id("Ben Das"), reason: "Back to normal" }), card: ["ben.zoom@example.com"], after: (_w, outcome) => expect(outcome).toContain("ben.das@example.com") },
  { action: "change_batch_meeting", input: () => ({ ...series(), title: "Morning stand-up", late_after_minutes: 3 }), card: ["Daily stand-up → Morning stand-up", "Late after 3 min", EVERYONE], after: async () => {
    expect(await row("attendance_series", w.bag.series)).toMatchObject({ title: "Morning stand-up", zoomMeetingId: BATCH, active: true, eligibility: { batches: ["Batch 1"] } }); expect(asked()).toEqual([]);
    await tick("2026-12-17T03:10:00Z"); w.bag.session = `ATSN-${w.bag.series}-2026-12-17`; asked();
  } },
  { action: "cancel_meeting_day", input: () => ({ ...day(), reason: "Office closed" }), card: ["Morning stand-up, Thu", "Office closed", EVERYONE], after: async () => { expect((await row("attendance_sessions", w.bag.session)).status).toBe("Cancelled"); expect(asked()).toEqual([]); } },
  { action: "restore_meeting_day", input: () => ({ ...day(), reason: "Open after all" }), card: ["Cancelled: Office closed"], after: async (_w, outcome) => {
    expect(outcome).toContain("Scheduled");
    // The meeting then takes place: Ana by her own link, Ben from a phone Zoom can't place, Cy not at all.
    const person = (name: string, email: string | null, at: string) => ({ user_name: name, participant_uuid: name, join_time: at, ...(email ? { registrant_id: zoom.registrant(email) } : {}) }), send = (event: string, eventTs: number, more = {}) => w.domain.ingestZoomEvent({ event, eventTs, payload: { object: { id: BATCH, uuid: UUID, ...more } } });
    await send("meeting.started", 1, { start_time: "2026-12-17T04:29:00Z" });
    await send("meeting.participant_joined", 2, { participant: person("Ana", "ana.rao@example.com", "2026-12-17T04:29:00Z") });
    await send("meeting.participant_joined", 3, { participant: person("Ben phone", null, "2026-12-17T04:30:00Z") });
    await tick("2026-12-17T04:40:00Z");
    await send("meeting.ended", 4, { start_time: "2026-12-17T04:29:00Z", end_time: "2026-12-17T05:00:00Z" });
    const line = (name: string, more = {}) => ({ name, join_time: "2026-12-17T04:29:00Z", leave_time: "2026-12-17T05:00:00Z", user_id: name, ...more });
    zoom.participants.set(UUID, [line("Ana", { registrant_id: zoom.registrant("ana.rao@example.com") }), line("Ben phone")]);
    await tick("2026-12-17T05:00:30Z"); asked();
  } },
  { action: "sync_meeting_day", input: day, card: [EVERYONE], after: async (_w, outcome) => { expect(outcome).toMatch(/^Attendance/); expect(asked()).toEqual([`participants ${UUID}`]); expect((await records()).find(item => item.applicationId === id("Ana Rao")).calculatedStatus).toBe("Present"); } },
  { action: "identify_participant", input: () => ({ ...day(), participant: "ben phone", decision: "guest", note: "A visitor" }), card: ["was a guest", "Not identified"] },
  { action: "identify_participant", input: () => ({ ...day(), participant: "Ben phone", decision: "undo" }), card: ["Marked as a guest"] },
  { action: "turn_on_automatic_attendance", input: () => ({ ...series(), reason: "Results look right" }), card: ["1 finished day", "attendance warnings", EVERYONE], after: async () => expect(await result("Ana Rao")).toBe("Present") },
  { action: "identify_participant", input: () => ({ ...day(), participant: "Ben phone", decision: "intern", application_id: id("Ben Das") }), card: ["was Ben Das"], after: async (_w, outcome) => { expect(outcome).toContain("Nobody is left"); expect([await result("Ben Das"), await result("Cy Lal")]).toEqual(["Present", "Absent"]); } },
  { action: "correct_attendance", input: () => ({ ...day(), application_id: id("Cy Lal"), status: "Excused", reason: "Told us before" }), card: ["Absent", "Excused", "Told us before"], after: async () => expect(await result("Cy Lal")).toBe("Excused") },
  { action: "correct_attendance", input: () => ({ ...day(), application_id: id("Cy Lal"), status: "Remove correction", reason: "Wrong day" }), card: ["set by Asha Admin: Told us before"], after: async () => expect(await result("Cy Lal")).toBe("Absent") },
  { action: "finalize_meeting_day", input: () => ({ ...day(), reason: "Nothing more will come" }), card: ["people Zoom doesn't show become Absent"], after: () => { asked(); } },
  { action: "turn_off_automatic_attendance", input: () => ({ ...series(), reason: "Checking first" }), after: async () => expect(await result("Cy Lal")).toBe("Pending") },
  { action: "switch_batch_meeting", input: () => ({ ...series(), on: false }), card: [EVERYONE], after: async () => { expect((await row("attendance_series", w.bag.series)).active).toBe(false); expect(asked()).toEqual([]); } },
  { action: "switch_batch_meeting", input: () => ({ ...series(), on: true }), after: (_w, outcome) => expect(outcome).toMatch(/^The meeting is on/) },
  { action: "plan_team_standup", input: () => ({ team_id: "TEAM-orbit", days: WEEK, start_time: "14:00", duration_minutes: 15 }), card: ["Orbit standup", "Omi Kaur, Pia Shah", "2 members get a portal notification"], after: async (_w, outcome) => {
    expect(outcome).toMatch(/^Orbit's standup is set: Mon/); await settle(3);
    const calls = asked(); expect(calls[0]).toBe("create Orbit standup"); expect(calls.slice(1).sort()).toEqual(["register omi.kaur@example.com", "register pia.shah@example.com", "register priya.mentor@example.com"]);
    expect([await told("Omi Kaur"), await told("Pia Shah"), await told("Nev Roy")]).toEqual([1, 1, 0]);
  } },
  { action: "switch_team_standup", input: () => ({ team_id: "TEAM-orbit", on: false }), card: ["Orbit's standups are paused."], after: async () => { expect(await told("Omi Kaur")).toBe(2); expect(asked()).toEqual([]); } },
  { action: "switch_team_standup", input: () => ({ team_id: "TEAM-orbit", on: true }), after: async () => { await settle(); asked(); } },
  { action: "use_own_zoom_for_standup", input: () => ({ team_id: "TEAM-orbit", zoom_meeting_id: OWN }), card: ["Orbit sync, ending in 555", "16:00 IST", "is deleted from Zoom"], after: async (_w, outcome) => { expect(outcome).toContain("16:00"); await settle(2); expect(asked().filter(call => call.startsWith("register")).sort()).toEqual(["register omi.kaur@example.com", "register pia.shah@example.com"]); } },
  { action: "plan_standups_for_teams", input: () => ({ standups: [{ team_id: "TEAM-nova", days: WEEK, start_time: "15:00", duration_minutes: 15 }] }), card: ["Nova", "until they have members, a mentor and a project", "0 meetings"], after: async () => { expect(asked()).toEqual([]); expect(await row("standup_plans", "TEAM-nova")).toBeTruthy(); } },
  { action: "cancel_standup_plan", input: () => ({ team_id: "TEAM-nova" }), card: ["No standup"], after: async () => { expect(await row("standup_plans", "TEAM-nova")).toBeNull(); expect(asked()).toEqual([]); } },
];

test("every change does what its card says, and asks Zoom for exactly that", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(ATTENDANCE_CHANGES).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
  // No card or answer holds a meeting's whole ID or a link.
  const cards = JSON.stringify((await w.c("staff_assistant_actions").find({}).toArray()).map((item: any) => [item.preview, item.outcome]));
  expect(cards).toContain("Orbit sync, ending in 555");
  for (const secret of [BATCH, OWN, "zoom.us", "900000001"]) expect(cards).not.toContain(secret);
}, 60_000);

test("Test mode reaches no real person or meeting, and a real chat no test one", async () => {
  await settle();
  const before = await w.dump(), through: string[] = [], real = id("Ana Rao"), reason = "Just trying";
  asked();
  const attempts: [string, Record<string, unknown>][] = [
    ["change_batch_meeting", { ...series(), title: "x" }], ["switch_batch_meeting", { ...series(), on: false }], ["turn_on_automatic_attendance", { ...series(), reason }], ["turn_off_automatic_attendance", { ...series(), reason }], ["check_zoom_meeting", series()], ["turn_on_zoom_registration", series()], ["register_interns_in_zoom", series()],
    ["reregister_interns_in_zoom", { ...series(), application_ids: [real] }], ["set_zoom_email", { ...series(), application_id: real, reason }], ["reregister_interns_in_zoom", { series_id: w.bag.trial, application_ids: [real] }], ["cancel_meeting_day", { ...day(), reason }], ["restore_meeting_day", { ...day(), reason }], ["sync_meeting_day", day()], ["finalize_meeting_day", { ...day(), reason }],
    ["correct_attendance", { ...day(), application_id: id("Tess Trial"), status: "Present", reason }], ["identify_participant", { ...day(), participant: "Ben phone", decision: "guest" }], ["plan_team_standup", { team_id: "TEAM-orbit", days: WEEK, start_time: "18:00", duration_minutes: 15 }], ["plan_standups_for_teams", { standups: [{ team_id: "TEAM-nova", days: WEEK, start_time: "18:00", duration_minutes: 15 }] }],
    ["cancel_standup_plan", { team_id: "TEAM-orbit" }], ["switch_team_standup", { team_id: "TEAM-orbit", on: false }], ["use_own_zoom_for_standup", { team_id: "TEAM-orbit", zoom_meeting_id: OWN }],
  ];
  for (const [action, params] of attempts) await w.changes.prepare(w.key("test"), { action, params }).then(() => through.push(action), error => { if (!["TEST_SCOPE", "CONFLICT", "NOT_FOUND", "INVALID_REQUEST"].includes(error.code)) through.push(`${action} ${error.code}: ${error.message}`); });
  for (const [action, params] of [["switch_batch_meeting", { on: false }], ["register_interns_in_zoom", {}], ["turn_on_automatic_attendance", { reason }]] as [string, Record<string, unknown>][]) await w.changes.prepare(w.key("real"), { action, params: { series_id: w.bag.trial, ...params } }).then(() => through.push(`${action} on a test meeting`), error => expect(error.code).toBe("TEST_SCOPE"));
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
  expect(asked()).toEqual([]);
}, 60_000);

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = async (action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
  const meeting = { title: "x", zoom_meeting_id: "812345678", start_time: "10:00", duration_minutes: 30, days: WEEK }, reason = "Just trying";
  expect(await refused("add_batch_meeting", { ...meeting, zoom_meeting_id: "zoom.example/j/1" })).toMatch(/^INVALID_REQUEST/);
  expect(await refused("add_batch_meeting", { ...meeting, zoom_meeting_id: BATCH })).toMatch(/already uses this Zoom meeting/);
  expect(await refused("add_batch_meeting", { ...meeting, start_time: "25:00" })).toMatch(/must be a time/);
  expect(await refused("add_batch_meeting", { ...meeting, batches: ["Batch 9"] })).toMatch(/no batch called Batch 9/);
  expect(await refused("change_batch_meeting", { ...series(), title: "Morning stand-up" })).toMatch(/already like that/);
  expect(await refused("change_batch_meeting", { series_id: "ATS-TEAM-orbit", title: "x" })).toMatch(/team's standup/);
  expect(await refused("register_interns_in_zoom", series())).toMatch(/Nobody needs registering/);
  expect(await refused("register_interns_in_zoom", { ...series(), application_ids: [id("Omi Kaur")] })).toMatch(/isn't expected/);
  expect(await refused("restore_meeting_day", { ...day(), reason })).toMatch(/isn't cancelled/);
  expect(await refused("correct_attendance", { ...day(), application_id: id("Omi Kaur"), status: "Present", reason })).toMatch(/no attendance record/);
  expect(await refused("identify_participant", { ...day(), participant: "Nobody", decision: "guest" })).toMatch(/^NOT_FOUND/);
  expect(await refused("plan_team_standup", { team_id: "TEAM-nova", days: WEEK, start_time: "16:00", duration_minutes: 15 })).toMatch(/too close/);
  expect(await refused("plan_standups_for_teams", { standups: [{ team_id: "TEAM-orbit", days: WEEK, start_time: "18:00", duration_minutes: 15 }] })).toMatch(/already has a standup/);
  expect(await refused("cancel_standup_plan", { team_id: "TEAM-nova" })).toMatch(/no standup change waiting/);
  expect(await refused("switch_team_standup", { team_id: "TEAM-nova", on: true })).toMatch(/no standup yet/);
}, 60_000);

test("the meeting lookups show what they keep, no link or Zoom ID, and change nothing", async () => {
  // Someone new shows up in Zoom's list and is marked as a guest, and Ben's match is taken back, so both lists have a person.
  const seriesId = { id: w.bag.series }, sessionId = w.bag.session, run = (method: string, params: Record<string, unknown>) => w.domain.execute(method, params, w.admin, `lookup-setup-${method.replace(/\W/g, "-")}-${Object.keys(params).join("-")}`);
  zoom.participants.get(UUID)!.push({ name: "Cy guest", user_id: "Cy guest", join_time: "2026-12-17T04:31:00Z", leave_time: "2026-12-17T04:50:00Z" });
  const day1 = await run("attendance.session.sync", { sessionId }).then(() => run("attendance.session", { sessionId }));
  await run("attendance.resolve", { sessionId, groupKey: day1.unresolved.find((group: any) => group.names.includes("Cy guest")).groupKey, guest: true, reason: "" });
  await run("attendance.resolve", { sessionId, groupKey: day1.resolutions[0].groupKey, clear: true, reason: "" });
  asked();
  const hides = () => [BATCH, OWN, "zoom.us", "groupKey", "registrantId"];
  expect(await checkLookups(w, [
    { lookup: "meeting_registrations", params: () => seriesId, shows: () => ["Ana Rao", "Registered"], hides }, { lookup: "meeting_identity_check", params: () => seriesId, shows: () => ["Ben phone"], hides },
    { lookup: "meeting_participants", params: () => ({ sessionId }), shows: () => ["Ben phone", "Cy guest"], hides }, { lookup: "standup_time_check", params: () => ({ teamId: "TEAM-nova", days: WEEK, startTime: "18:00", durationMinutes: 15 }), hides }, { lookup: "free_standup_times", params: () => ({ count: 2, days: WEEK, durationMinutes: 15 }), hides },
  ])).toEqual([]);
  await expect(w.lookUp("meeting_registrations", seriesId, "test")).rejects.toMatchObject({ code: "TEST_SCOPE" });
  expect(zoom.calls).toEqual([]);
}, 60_000);

test("settling a team standup's last unknown person says who becomes Absent and that results start counting", async () => {
  const kept = w.bag.session, zoomed = "nova-uuid==", NAMES = ["Kit Bose", "Nev Roy"];
  people["Kit Bose"] = await w.intern("Kit Bose", { application: { batch: "Batch 2" }, intern: { batch: "Batch 2" } });
  await w.c("offers").insertOne({ _id: "OFR-kit", applicationId: id("Kit Bose"), status: "Accepted", startOn: "2026-11-02", endOn: "2027-01-22" } as any);
  await w.c("teams").updateOne({ _id: "TEAM-nova" } as any, { $set: { members: NAMES.map(id), projectIds: ["PRJ-2"] } });
  await w.c("team_memberships").insertOne({ _id: id("Kit Bose"), teamId: "TEAM-nova" } as any);
  await w.c("projects").insertOne({ _id: "PRJ-2", name: "Nova project", status: "In progress", team: NAMES.map(id), teamIds: ["TEAM-nova"], links: [] } as any);
  await w.make("plan_team_standup", { team_id: "TEAM-nova", days: WEEK, start_time: "15:00", duration_minutes: 15 }); await settle(3);
  const meeting = await w.c("attendance_series").findOne({ teamId: "TEAM-nova" } as any) as any, nev = zoom.registrant("nev.roy@example.com");
  await tick("2026-12-17T09:15:00Z");
  const session = await w.c("attendance_sessions").findOne({ seriesId: meeting._id, date: "2026-12-17" } as any) as any; w.bag.session = session._id;
  const send = (event: string, eventTs: number, more = {}) => w.domain.ingestZoomEvent({ event, eventTs, payload: { object: { id: String(meeting.zoomMeetingId), uuid: zoomed, ...more } } }), at = "2026-12-17T09:30:00Z", end = "2026-12-17T09:45:00Z";
  await send("meeting.started", 11, { start_time: at });
  await send("meeting.participant_joined", 12, { participant: { user_name: "Nev", participant_uuid: "Nev", join_time: at, registrant_id: nev } });
  await send("meeting.participant_joined", 13, { participant: { user_name: "Stranger", participant_uuid: "Stranger", join_time: at } });
  await tick("2026-12-17T09:40:00Z"); await send("meeting.ended", 14, { start_time: at, end_time: end });
  zoom.participants.set(zoomed, [{ name: "Nev", user_id: "Nev", join_time: at, leave_time: end, registrant_id: nev }, { name: "Stranger", user_id: "Stranger", join_time: at, leave_time: end }] as any);
  await tick("2026-12-17T09:46:00Z"); await w.make("sync_meeting_day", day());
  expect([(await records()).find(item => item.applicationId === id("Kit Bose")).calculatedStatus, await result("Nev Roy")]).toEqual(["Requires review", "Pending"]);
  const { card, done } = await w.make("identify_participant", { ...day(), participant: "Stranger", decision: "guest" }), shown = JSON.stringify(card.preview);
  for (const words of ["Can become Absent (1)", "Kit Bose", "Automatic results", "Absences can lead to warnings", "Whose results would count (2)"]) expect(shown).toContain(words);
  expect(done.status).toBe("executed"); expect([await result("Kit Bose"), await result("Nev Roy")]).toEqual(["Absent", "Present"]);
  w.bag.session = kept; asked();
}, 60_000);
