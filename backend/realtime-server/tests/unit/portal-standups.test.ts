import { expect, test } from "bun:test";
import { addDays, weekdayOf } from "../../src/modules/attendance/attendance-calculator";
import { ZoomError } from "../../src/modules/zoom/zoom-client";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const KEY = Buffer.alloc(32, 7), WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"], HOST = "company@x.test";
const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@x.test", applicationId: null, sessionVersion: 1 };
const mentorOf = (id: string) => ({ id, role: "company", staffRole: "mentor", permissions: ["teams.read", "interns.read"], name: id, email: `${id}@x.test`, applicationId: null, sessionVersion: 1 }) as unknown as Principal;
const internOf = (id: string) => ({ id: `U-${id}`, role: "intern", name: id, email: `${id}@x.test`, applicationId: id, sessionVersion: 1 }) as unknown as Principal;
const priya = mentorOf("priya"), arjun = mentorOf("arjun");
let seq = 0;
const key = () => `portal-standup-${String(++seq).padStart(8, "0")}`;

/** A fake Zoom that keeps the meetings the portal makes, with their dates worked out as Zoom does. */
function world({ host = true } = {}) {
  const store = createMemoryDb(), people = ["ana", "ben", "cy", "dev"];
  store.seed("test_applications", people.map(id => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status: "Joined", schedule: "full_time", batch: "Batch 2", version: 1 })));
  store.seed("test_interns", people.map(id => ({ _id: `I-${id}`, applicationId: id, status: "Active", batch: "Batch 2" })));
  store.seed("test_offers", people.map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted", startOn: "2026-12-01", endOn: "2027-01-15" })));
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@x.test", name: "Admin" }, ...["priya", "arjun"].map(id => ({ _id: id, role: "company", staffRole: "mentor", sessionVersion: 1, email: `${id}@x.test`, name: id }))]);
  store.seed("test_teams", [
    { _id: "T-orbit", name: "Orbit", batch: "Batch 2", members: ["ana", "ben"], projectIds: ["P1"], mentorId: "priya", mentorName: "Priya", status: "Active" },
    { _id: "T-nova", name: "Nova", batch: "Batch 2", members: ["cy"], projectIds: [], mentorId: "arjun", mentorName: "Arjun", status: "Active" },
  ]);
  store.seed("test_team_memberships", [{ _id: "ana", teamId: "T-orbit" }, { _id: "ben", teamId: "T-orbit" }, { _id: "cy", teamId: "T-nova" }]);
  if (host) store.seed("test_settings", [{ _id: "standups", hostEmail: HOST }]);
  let clock = new Date("2026-12-17T03:00:00Z"); // Thu 08:30 IST
  const meetings = new Map<string, any>(), registrants = new Map<string, any>(), participants = new Map<string, any[]>();
  const calls: string[] = [], fail: Record<string, ZoomError | undefined> = {};
  let nextId = 900000001, nextRegistrant = 1;
  const datesOf = (body: any) => {
    const days = body.recurrence.weekly_days.split(",").map((day: string) => ["", "sun", "mon", "tue", "wed", "thu", "fri", "sat"][Number(day)]), out: any[] = [];
    for (let date = body.start_time.slice(0, 10); date <= new Date(Date.parse(body.recurrence.end_date_time) + 19_800_000).toISOString().slice(0, 10); date = addDays(date, 1)) {
      if (!days.includes(weekdayOf(date))) continue;
      const start_time = new Date(Date.parse(`${date}T${body.start_time.slice(11)}Z`) - 19_800_000).toISOString().replace(".000", "");
      out.push({ occurrence_id: String(Date.parse(start_time)), start_time, duration: body.duration, status: "available" });
    }
    return out;
  };
  const gone = () => new ZoomError("Meeting does not exist (404).", 404, 3001);
  const step = (name: string, detail = "") => { calls.push(`${name}${detail ? ` ${detail}` : ""}`); if (fail[name]) throw fail[name]; };
  const fake: any = {
    getMeeting: async (id: string) => { const found = meetings.get(id); if (!found) throw gone(); return structuredClone({ ...found, occurrences: found.occurrences.filter((item: any) => Date.parse(item.start_time) > clock.getTime()) }); },
    createMeeting: async (hostEmail: string, body: any) => { step("create", body.topic); const id = String(nextId++); meetings.set(id, { id: Number(id), host_email: hostEmail, ...structuredClone(body), occurrences: datesOf(body) }); return meetings.get(id); },
    updateMeeting: async (id: string, patch: any) => {
      step("update", id); const found = meetings.get(id); if (!found) throw gone();
      Object.assign(found, structuredClone(patch));
      if (patch.recurrence) { found.occurrences = datesOf(found); for (const [key, row] of registrants) if (row.meeting === id) registrants.delete(key); }
    },
    deleteMeeting: async (id: string) => { step("deleteMeeting", id); meetings.delete(id); },
    endMeeting: async (id: string) => { step("end", id); },
    listRegistrants: async (id: string) => [...registrants.entries()].filter(([, row]) => row.meeting === id).map(([rid, row]) => ({ id: rid, email: row.email })),
    deleteRegistrant: async (_id: string, rid: string) => { registrants.delete(rid); },
    addRegistrant: async (id: string, person: any, dates: string[]) => { step("add", person.email); const rid = `R${nextRegistrant++}-${person.email.split("@")[0]}`; registrants.set(rid, { meeting: id, email: person.email, dates }); return { registrant_id: rid, join_url: `https://zoom.us/w/${id}?tk=${rid}` }; },
    listPastInstances: async () => [],
    listPastParticipants: async (uuid: string) => { const rows = participants.get(uuid); if (!rows) throw gone(); return rows; },
    reportParticipants: async () => { throw new ZoomError("403", 403); },
  };
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: fake, webhookSecret: "s", linkKey: KEY, now: () => clock } });
  const rows = (name: string) => store.collection(`test_${name}`).rows as any[];
  const w = {
    store, domain, meetings, registrants, participants, calls, fail, rows,
    settle: () => new Promise(resolve => setTimeout(resolve, 30)),
    tick: async (at: string) => { clock = new Date(at); const result = await domain.runAttendanceTick(clock); await w.settle(); return result; },
    setClock: (at: string) => { clock = new Date(at); },
    hourly: async (at: string) => { clock = new Date(at); await domain.runAttendanceSync(); },
    run: (method: string, params: any, actor: Principal) => domain.execute(method, params, actor, key()),
    schedule: async (actor: Principal = priya, params: any = {}) => { const view = await domain.execute("attendance.standup.schedule", { teamId: "T-orbit", days: WEEKDAYS, startTime: "10:00", durationMinutes: 15, ...params }, actor, key()); await w.settle(); return view; },
    view: (teamId = "T-orbit", actor: Principal = admin) => domain.execute("attendance.standup.get", { teamId }, actor, ""),
    row: (teamId = "T-orbit") => rows("attendance_series").find(row => row._id === `ATS-${teamId}`),
    link: (email: string) => [...registrants.entries()].find(([, row]) => row.email === email)?.[0],
    async event(event: string, uuid: string, at: string, extra: any = {}) {
      await domain.ingestZoomEvent({ event, eventTs: Date.parse(at) + seq++, payload: { object: { id: w.row().zoomMeetingId, uuid, ...extra } } });
    },
    async join(uuid: string, who: string, at: string) { await w.event("meeting.started", uuid, at, { start_time: at }); await w.event("meeting.participant_jbh_joined", uuid, at, { participant: { user_name: who, participant_uuid: `${uuid}-${who}`, registrant_id: w.link(`${who}@x.test`), join_time: at } }); },
    /** Everyone in `people` was in this meeting, from and to these times; then it ended. */
    async held(uuid: string, people: string[], from: string, to: string, extra: any[] = []) {
      participants.set(uuid, [...people.map(who => ({ name: who, user_id: who, join_time: from, leave_time: to, registrant_id: w.link(`${who}@x.test`) })), ...extra]);
      await w.event("meeting.ended", uuid, to, { start_time: from, end_time: to });
    },
  };
  return w;
}

test("a mentor picks days and a time; the portal makes the meeting, and everyone gets a link", async () => {
  const w = world();
  const view = await w.schedule();
  expect(view.standup).toMatchObject({ managed: true, startTime: "10:00", days: WEEKDAYS, lastDate: "2027-01-15", active: true });
  expect(view.plan).toBeNull();
  expect(w.calls).toEqual(["create Orbit standup", "add ana@x.test", "add ben@x.test", "add priya@x.test"]);
  const [meeting] = [...w.meetings.values()];
  expect(meeting).toMatchObject({ host_email: HOST, start_time: "2026-12-17T10:00:00", settings: { join_before_host: true, waiting_room: false } });
  expect(w.rows("notifications").map(row => row.applicationId).sort()).toEqual(["ana", "ben"]);
  // Nobody gets a link before the room opens: opened early, it would lock every other team out.
  expect(meeting.settings).toMatchObject({ registrants_confirmation_email: false, registrants_email_notification: false });
  for (const [method, params, actor] of [["attendance.standup.join", { teamId: "T-orbit" }, priya], ["attendance.join", { seriesId: "ATS-T-orbit" }, internOf("ana")]] as const) await expect(w.run(method, params, actor)).rejects.toThrow(/opens at 9:55\sam/i);
  w.setClock("2026-12-17T04:25:00Z"); // 09:55
  expect((await w.run("attendance.join", { seriesId: "ATS-T-orbit" }, internOf("ana"))).joinUrl).toContain(w.link("ana@x.test")!);
  // The mentor's own link: theirs alone, and never in the page data.
  expect((await w.run("attendance.standup.join", { teamId: "T-orbit" }, priya)).joinUrl).toContain(w.link("priya@x.test")!);
  await expect(w.run("attendance.standup.join", { teamId: "T-orbit" }, admin)).rejects.toThrow("Only this team's mentor");
  await expect(w.run("attendance.standup.join", { teamId: "T-orbit" }, arjun)).rejects.toThrow("Only this team's mentor");
  expect(JSON.stringify(await w.view("T-orbit", priya))).not.toContain("tk=");
  expect((await w.view("T-orbit", priya)).standup.join).toEqual({ ready: true, error: null });
  expect((await w.view()).standup.join).toBeNull();
  // Pressing Save again without changing anything touches nothing in Zoom.
  const before = w.calls.length;
  await w.schedule();
  expect(w.calls).toHaveLength(before);
});

test("a planned standup waits for a project, then starts by itself", async () => {
  const w = world();
  const planned = await w.schedule(arjun, { teamId: "T-nova", days: ["tue", "thu"], startTime: "11:00" });
  expect(planned).toMatchObject({ standup: null, plan: { startTime: "11:00", missing: ["a project"], error: null } });
  expect(await w.run("attendance.standup.cancelPlan", { teamId: "T-nova" }, arjun)).toMatchObject({ standup: null, plan: null });
  await w.schedule(arjun, { teamId: "T-nova", days: ["tue", "thu"], startTime: "11:00" });
  await w.tick("2026-12-17T03:01:00Z");
  expect(w.calls).toEqual([]);
  w.rows("teams").find(row => row._id === "T-nova").projectIds = ["P2"];
  await w.tick("2026-12-17T03:02:00Z");
  expect(w.calls[0]).toBe("create Nova standup");
  expect(await w.view("T-nova")).toMatchObject({ plan: null, standup: { days: ["tue", "thu"], registered: 1 } });
  // And only once.
  await w.tick("2026-12-17T03:03:00Z");
  expect(w.calls.filter(call => call.startsWith("create"))).toHaveLength(1);
});

test("no two standups share a time on the company's account, planned ones included", async () => {
  const w = world();
  await w.schedule(arjun, { teamId: "T-nova", startTime: "10:00" });
  await expect(w.schedule(priya, { startTime: "10:15" })).rejects.toThrow("The next free time is 10:30");
  expect(await w.run("attendance.standup.free", { teamId: "T-orbit", days: WEEKDAYS, startTime: "10:15", durationMinutes: 15 }, priya)).toEqual({ free: false, next: "10:30", problem: null, startsOn: null });
  expect((await w.view("T-orbit", priya)).offer.startTime).toBe("10:30");
  await w.schedule(priya, { startTime: "10:30" });
  // Moving a little isn't a clash with itself.
  await w.schedule(priya, { startTime: "10:35" });
  await expect(w.run("attendance.standup.free", { teamId: "T-orbit", days: WEEKDAYS, startTime: "10:35", durationMinutes: 15 }, arjun)).rejects.toThrow("Only this team's mentor");
  // A batch meeting on that account counts too while its Meetings switch is on; one switched off
  // doesn't, and nor does a mentor's own Zoom account.
  w.store.seed("test_attendance_series", [
    { _id: "ATS-daily", title: "Daily", zoomMeetingId: "700000001", days: WEEKDAYS, startTime: "15:00", durationMinutes: 60, active: true, timezone: "Asia/Kolkata" },
    { _id: "ATS-off", title: "Switched off", zoomMeetingId: "700000004", days: WEEKDAYS, startTime: "12:00", durationMinutes: 30, active: false, timezone: "Asia/Kolkata" },
    { _id: "ATS-own", teamId: "T-x", hostEmail: "someone@x.test", zoomMeetingId: "700000002", days: WEEKDAYS, startTime: "17:00", durationMinutes: 15, active: false, timezone: "Asia/Kolkata" },
  ]);
  await expect(w.schedule(priya, { startTime: "15:30" })).rejects.toThrow("next free time is 16:15");
  await w.schedule(priya, { startTime: "12:00" });
  await w.schedule(priya, { startTime: "17:00" });
});

test("changing the time updates Zoom, makes new links and tells the team once", async () => {
  const w = world();
  await w.schedule();
  await w.tick("2026-12-17T03:05:00Z"); // today's 10:00 is planned
  const id = w.row().zoomMeetingId, old = w.link("ana@x.test"), mentor = w.link("priya@x.test");
  await w.schedule(priya, { startTime: "16:00" });
  expect(w.row()).toMatchObject({ zoomMeetingId: id, startTime: "16:00" });
  expect(w.meetings.get(id)).toMatchObject({ start_time: "2026-12-17T16:00:00" });
  expect(w.link("ana@x.test")).not.toBe(old);
  expect(w.link("priya@x.test")).not.toBe(mentor);
  w.setClock("2026-12-17T10:27:00Z"); // 15:57
  expect((await w.run("attendance.standup.join", { teamId: "T-orbit" }, priya)).joinUrl).toContain(w.link("priya@x.test")!);
  expect(w.rows("notifications").filter(row => row.title.includes("changed"))).toHaveLength(2);
  await w.tick("2026-12-17T09:00:00Z");
  expect(w.rows("attendance_sessions").map(row => row.scheduledStartAt)).toEqual(["2026-12-17T10:30:00.000Z"]);
});

test("a new time set after today's standup starts on the next standup day", async () => {
  const w = world();
  await w.schedule();
  await w.tick("2026-12-17T03:05:00Z");
  const free = (startTime: string) => w.run("attendance.standup.free", { teamId: "T-orbit", days: WEEKDAYS, startTime, durationMinutes: 15 }, priya);
  expect(await free("16:00")).toMatchObject({ free: true, startsOn: null }); // today's hasn't happened yet
  await w.held("U1", ["ana", "ben"], "2026-12-17T04:30:00Z", "2026-12-17T04:45:00Z");
  await w.tick("2026-12-17T06:00:00Z"); // 11:30
  expect(await free("16:00")).toMatchObject({ free: true, startsOn: "2026-12-18" });
  expect(await free("09:00")).toMatchObject({ free: true, startsOn: null }); // gone by today anyway
  await w.schedule(priya, { startTime: "16:00" });
  expect(w.meetings.get(w.row().zoomMeetingId)).toMatchObject({ start_time: "2026-12-18T16:00:00" });
  expect((await w.view("T-orbit", priya)).standup.next).toMatchObject({ date: "2026-12-18", startAt: "2026-12-18T10:30:00.000Z" });
  expect(w.rows("notifications").filter(row => row.title.includes("changed")).map(row => row.body)[0]).toStartWith("From Fri, 18 Dec, your team meets Mon, Tue, Wed, Thu, Fri at 16:00 IST");
  // The standup already held keeps its own time and result.
  expect(w.rows("attendance_sessions").find(row => row.date === "2026-12-17").scheduledStartAt).toBe("2026-12-17T04:30:00.000Z");
});

test("a cancelled day stays cancelled when the time changes", async () => {
  const w = world();
  await w.schedule();
  await w.tick("2026-12-17T03:05:00Z");
  const today = w.rows("attendance_sessions").find(row => row.date === "2026-12-17");
  Object.assign(today, { status: "Cancelled", cancel: { source: "admin", reason: "Holiday" } });
  await w.schedule(priya, { startTime: "16:00" });
  expect(w.meetings.get(w.row().zoomMeetingId)).toMatchObject({ start_time: "2026-12-18T16:00:00" });
});

test("Zoom saying no is shown, retried, and never leaves a stray meeting", async () => {
  const w = world();
  w.fail.create = new ZoomError("Creating the Zoom meeting failed (400). The Zoom app may be missing a scope.", 400, 4711);
  expect((await w.schedule()).plan).toMatchObject({ error: expect.stringContaining("missing a scope") });
  await w.tick("2026-12-17T03:01:00Z"); // too soon to try again
  expect(w.calls).toHaveLength(1);
  w.fail.create = undefined;
  await w.tick("2026-12-17T03:05:00Z");
  expect(await w.view()).toMatchObject({ plan: null, standup: { managed: true, registered: 2 } });
  // Deleted by hand in Zoom: the next change makes a new one.
  w.meetings.clear();
  await w.schedule(priya, { startTime: "12:00" });
  expect(w.meetings.size).toBe(1);
  expect(w.row().zoomMeetingId).toBe([...w.meetings.keys()][0]);
  // Two runs at once make one meeting.
  const v = world();
  v.store.seed("test_standup_plans", [{ _id: "T-orbit", days: WEEKDAYS, startTime: "10:00", durationMinutes: 15, title: "Orbit standup", status: "waiting", revision: 1, createdAt: "2026-12-17T00:00:00.000Z", by: {} }]);
  await Promise.all([v.domain.runAttendanceTick(new Date("2026-12-17T03:01:00Z")), v.domain.runAttendanceTick(new Date("2026-12-17T03:01:00Z"))]);
  expect(v.meetings.size).toBe(1);
});

test("archiving deletes the Zoom meeting; restoring makes a new one at the same time", async () => {
  const w = world();
  await w.schedule();
  const first = w.row().zoomMeetingId, team = w.rows("teams").find(row => row._id === "T-orbit");
  team.status = "Archived";
  w.store.collection("test_team_memberships").deleteMany({ teamId: "T-orbit" });
  await w.tick("2026-12-17T03:10:00Z");
  expect(w.meetings.size).toBe(0);
  await w.tick("2026-12-17T03:11:00Z");
  expect(w.calls.filter(call => call.startsWith("deleteMeeting"))).toHaveLength(1);
  // Its time is free for someone else meanwhile.
  expect(await w.run("attendance.standup.free", { teamId: "T-nova", days: WEEKDAYS, startTime: "10:00", durationMinutes: 15 }, admin)).toMatchObject({ free: true });
  team.status = "Active";
  w.store.seed("test_team_memberships", [{ _id: "ana", teamId: "T-orbit" }, { _id: "ben", teamId: "T-orbit" }]);
  await w.tick("2026-12-17T03:12:00Z");
  expect(w.row()).toMatchObject({ startTime: "10:00", active: true });
  expect(w.row().zoomMeetingId).not.toBe(first);
  expect((await w.view()).standup.registered).toBe(2);
});

test("a long internship is extended before its Zoom dates run out, away from a standup", async () => {
  const w = world();
  w.rows("offers").forEach(row => { row.endOn = "2027-05-28"; });
  await w.schedule();
  expect(w.row().lastDate).toBe("2027-02-24"); // 50 dates
  await w.hourly("2027-01-20T03:00:00Z");
  expect(w.row().lastDate).toBe("2027-02-24");
  await w.hourly("2027-02-15T04:00:00Z"); // 09:30, half an hour before a standup: not now
  expect(w.row().lastDate).toBe("2027-02-24");
  await w.hourly("2027-02-15T09:00:00Z"); await w.settle();
  expect(w.row().lastDate).toBe("2027-04-26");
  expect(w.rows("attendance_registrations").find(row => row.applicationId === "ana").coveredTo).toBe("2027-04-26");
  expect(w.rows("notifications").filter(row => row.title.includes("changed"))).toHaveLength(0);
});

test("someone in early who leaves doesn't settle the day; a clean standup turns results on", async () => {
  const w = world();
  await w.schedule();
  await w.tick("2026-12-17T03:30:00Z");
  // Ana looks in at 09:56 and leaves: the empty Zoom meeting ends.
  await w.join("U1", "ana", "2026-12-17T04:26:00Z");
  await w.held("U1", ["ana"], "2026-12-17T04:26:00Z", "2026-12-17T04:27:00Z");
  await w.tick("2026-12-17T04:29:30Z");
  expect(w.rows("attendance_sessions")[0]).toMatchObject({ status: "Ended", openRoom: true });
  expect(w.rows("attendance_sessions")[0].finalizedAt).toBeUndefined();
  const next = async (at: string) => { await w.tick(at); return (await w.run("attendance.mine", { peek: true }, internOf("ben"))).meetings[0].next; };
  expect(await next("2026-12-17T04:29:40Z")).toMatchObject({ status: "Upcoming", today: true, openRoom: true });
  expect(await next("2026-12-17T04:30:10Z")).toMatchObject({ status: "Starting", today: true });
  // Everyone meets at 10:00, the mentor too (Zoom sends no email for someone in before a host).
  await w.join("U2", "ben", "2026-12-17T04:30:20Z");
  await w.held("U2", ["ana", "ben", "priya"], "2026-12-17T04:30:20Z", "2026-12-17T04:44:00Z");
  await w.tick("2026-12-17T04:45:30Z");
  expect(w.rows("attendance_sessions")[0].finalizedAt).toBeUndefined(); // not before 10:15
  await w.tick("2026-12-17T04:47:10Z");
  expect(w.rows("attendance_sessions")[0]).toMatchObject({ syncStatus: "Completed", unresolvedCount: 0 });
  expect(w.row()).toMatchObject({ autoDecisions: true, autoDecisionsChangedBy: "Automatic" });
  expect(w.rows("attendance_records").map(row => [row.applicationId, row.effectiveStatus]).sort()).toEqual([["ana", "Present"], ["ben", "Present"]]);
  expect(w.rows("staff_audit").at(-1)).toMatchObject({ action: "attendance.autoDecisionsOn", actorName: "Automatic" });
});

test("an unknown person holds automatic results back, and an admin's choice is final", async () => {
  const w = world();
  await w.schedule();
  await w.tick("2026-12-17T03:30:00Z");
  const stranger = { name: "iPhone", user_id: "9", join_time: "2026-12-17T04:31:00Z", leave_time: "2026-12-17T04:44:00Z" };
  await w.join("U1", "ana", "2026-12-17T04:30:00Z");
  await w.held("U1", ["ana", "ben"], "2026-12-17T04:30:00Z", "2026-12-17T04:45:00Z", [stranger]);
  await w.tick("2026-12-17T04:48:00Z");
  expect(w.row().autoDecisions).toBeUndefined();
  expect((await w.view()).standup.autoDecisionsHold).toMatchObject({ reason: "One person in the meeting couldn't be identified.", date: "2026-12-17" });
  // Sorting them out is enough.
  await w.run("attendance.resolve", { sessionId: w.rows("attendance_sessions")[0]._id, groupKey: "name:iphone", guest: true, reason: "Visitor" }, admin);
  expect(w.row()).toMatchObject({ autoDecisions: true });
  // Turned off by an admin, it never comes back by itself.
  await w.run("attendance.series.autoDecisions", { id: "ATS-T-orbit", on: false, reason: "Checking first" }, admin);
  await w.tick("2026-12-18T03:30:00Z");
  await w.join("U2", "ana", "2026-12-18T04:30:00Z");
  await w.held("U2", ["ana", "ben"], "2026-12-18T04:30:00Z", "2026-12-18T04:45:00Z");
  await w.tick("2026-12-18T04:48:00Z");
  expect(w.rows("attendance_sessions")).toHaveLength(2);
  expect(w.row().autoDecisions).toBe(false);
});

test("a room left open is closed ten minutes after its end", async () => {
  const w = world();
  await w.schedule();
  await w.tick("2026-12-17T03:30:00Z");
  await w.join("U1", "ana", "2026-12-17T04:30:00Z");
  await w.tick("2026-12-17T04:54:00Z");
  expect(w.calls.filter(call => call.startsWith("end"))).toHaveLength(0);
  await w.tick("2026-12-17T04:55:00Z");
  await w.tick("2026-12-17T04:56:00Z"); // asked already; Zoom's own event follows
  expect(w.calls.filter(call => call.startsWith("end"))).toEqual([`end ${w.row().zoomMeetingId}`]);
  w.fail.end = new ZoomError("Closing the Zoom meeting failed (400). The Zoom app may be missing a scope.", 400, 4711);
  await w.tick("2026-12-17T05:01:00Z");
  expect((await w.view()).standup.closeError).toContain("missing a scope");
  expect((await w.view("T-orbit", priya)).standup.closeError).toBeNull();
});

test("a room opened too early is closed only when another meeting needs the account", async () => {
  const w = world();
  w.rows("teams").find(row => row._id === "T-nova").projectIds = ["P2"];
  await w.schedule(priya, { startTime: "12:00" }); await w.schedule(arjun, { teamId: "T-nova", startTime: "10:30" });
  const closed = () => w.calls.filter(call => call.startsWith("end"));
  // Ana opens Orbit's room at 10:10 with a link she kept. Nova meets at 10:30, so its room opens at 10:25.
  await w.join("U1", "ana", "2026-12-17T04:40:00Z");
  await w.tick("2026-12-17T04:41:00Z"); await w.tick("2026-12-17T04:54:00Z");
  expect(closed()).toEqual([]);
  await w.tick("2026-12-17T04:55:00Z");
  expect(closed()).toEqual([`end ${w.row().zoomMeetingId}`]);
  // She goes straight back in: closed again at the next pass.
  await w.event("meeting.ended", "U1", "2026-12-17T04:55:10Z", { end_time: "2026-12-17T04:55:10Z" });
  await w.join("U2", "ana", "2026-12-17T04:55:20Z");
  await w.tick("2026-12-17T04:56:00Z");
  expect(closed()).toHaveLength(2);
  // Nova's own people, on time, are left alone.
  await w.domain.ingestZoomEvent({ event: "meeting.started", eventTs: 9, payload: { object: { id: w.row("T-nova").zoomMeetingId, uuid: "N1", start_time: "2026-12-17T04:57:00Z" } } });
  await w.tick("2026-12-17T05:05:00Z");
  expect(closed().filter(call => call.includes(w.row("T-nova").zoomMeetingId))).toEqual([]);
});

test("an archived team's own Zoom meeting doesn't hold a time", async () => {
  const w = world();
  w.store.seed("test_teams", [{ _id: "T-old", name: "Old", members: [], status: "Archived" }]);
  w.store.seed("test_attendance_series", [{ _id: "ATS-T-old", teamId: "T-old", hostEmail: HOST, zoomMeetingId: "700000003", days: WEEKDAYS, startTime: "10:00", durationMinutes: 60, active: true, timezone: "Asia/Kolkata" }]);
  await w.schedule(priya, { startTime: "10:00" });
  expect(w.row().startTime).toBe("10:00");
});

test("the mentor's own Zoom meeting and the portal's can replace each other", async () => {
  const w = world();
  await w.schedule();
  const made = w.row().zoomMeetingId;
  const occurrences = ["2026-12-18", "2026-12-21", "2026-12-23"].map(date => ({ occurrence_id: date, start_time: `${date}T09:30:00Z`, duration: 15, status: "available" }));
  w.meetings.set("811111111", { id: 811111111, type: 8, topic: "Mine", host_email: "priya@x.test", duration: 15, settings: { approval_type: 0, registration_type: 3 }, occurrences });
  await w.run("attendance.standup.save", { teamId: "T-orbit", zoomMeetingId: "811111111" }, priya); await w.settle();
  expect(w.row()).toMatchObject({ managed: false, zoomMeetingId: "811111111", startTime: "15:00", days: ["mon", "wed", "fri"] });
  await w.tick("2026-12-17T03:10:00Z");
  expect(w.meetings.has(made)).toBe(false);
  expect(w.row().zoomMeetingId).toBe("811111111");
  // A change made in Zoom is picked up within the hour.
  w.meetings.get("811111111").occurrences = occurrences.map(item => ({ ...item, start_time: item.start_time.replace("09:30", "10:30") }));
  await w.hourly("2026-12-17T04:00:00Z");
  expect(w.row().startTime).toBe("16:00");
  expect(w.rows("notifications").at(-1).body).toContain("16:00");
  // Back to the portal: a new meeting, and the mentor's own is left alone.
  await w.schedule(priya, { startTime: "10:00" });
  expect(w.row()).toMatchObject({ managed: true, startTime: "10:00" });
  await w.tick("2026-12-17T04:02:00Z");
  expect(w.meetings.has("811111111")).toBe(true);
});

test("the mentor gets a calendar invite to a standup the portal runs, and it follows changes", async () => {
  const w = world();
  await w.schedule();
  await w.tick("2026-12-17T03:05:00Z");
  const queued = () => w.rows("outbox").filter(row => row.type === "standupInvite").map(row => row.payload);
  expect(queued().map(payload => payload.applicationId || payload.to).sort()).toEqual(["ana", "ben", "priya@x.test"]);
  expect(w.rows("standup_invites").find(row => row.staff)).toMatchObject({ applicationId: "staff-priya", teamId: "T-orbit", status: "invited" });
  // A new mentor takes over: the old one's is cancelled.
  Object.assign(w.rows("teams").find(row => row._id === "T-orbit"), { mentorId: "arjun", mentorName: "Arjun" });
  await w.tick("2026-12-17T03:06:00Z");
  expect(w.rows("standup_invites").filter(row => row.staff).map(row => [row.applicationId, row.status]).sort()).toEqual([["staff-arjun", "invited"], ["staff-priya", "cancelled"]]);
  w.setClock("2026-12-17T04:30:00Z");
  expect((await w.run("attendance.standup.join", { teamId: "T-orbit" }, arjun)).joinUrl).toContain("arjun");
  expect(w.link("priya@x.test")).toBeUndefined();
});

test("only admins choose the host account and plan for many teams at once", async () => {
  const w = world({ host: false });
  expect((await w.run("attendance.setup", {}, admin)).standupHost).toEqual({ hostEmail: null, suggested: null });
  await expect(w.schedule()).rejects.toThrow("choose the Zoom account");
  for (const method of ["host", "times", "save"]) await expect(w.run(`attendance.standups.${method}`, { email: HOST, count: 2, items: [] }, priya)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(w.run("attendance.standups.host", { email: "nope" }, admin)).rejects.toThrow("Enter the email");
  await w.run("attendance.standups.host", { email: " Company@X.test " }, admin);
  expect((await w.run("attendance.setup", {}, admin)).standupHost).toEqual({ hostEmail: HOST, suggested: null });
  const { times } = await w.run("attendance.standups.times", { count: 2, days: WEEKDAYS, durationMinutes: 15, startTime: "10:00" }, admin);
  expect(times).toEqual(["10:00", "10:30"]);
  const items = [{ teamId: "T-orbit", days: WEEKDAYS, durationMinutes: 15, startTime: "10:00" }, { teamId: "T-nova", days: WEEKDAYS, durationMinutes: 15, startTime: "10:10" }];
  await expect(w.run("attendance.standups.save", { items }, admin)).rejects.toThrow("Nova standup: 10:10 is too close");
  expect(w.rows("standup_plans").filter(row => row._id === "T-nova")).toHaveLength(0);
  items[1]!.startTime = times[1];
  w.store.collection("test_standup_plans").deleteMany({});
  expect(await w.run("attendance.standups.save", { items }, admin)).toEqual({ planned: 2 });
  await w.tick("2026-12-17T03:01:00Z");
  const teams = (await w.run("attendance.setup", {}, admin)).teams;
  expect(teams).toMatchObject([{ id: "T-nova", seriesId: null, plan: { startTime: "10:30", missing: ["a project"] } }, { id: "T-orbit", seriesId: "ATS-T-orbit", plan: null }]);
  await expect(w.run("attendance.standups.save", { items: [items[0]] }, admin)).rejects.toThrow("already has a standup");
});

test("building teams sets mentors, projects and standups in one go, or not at all", async () => {
  const w = world();
  w.rows("teams").length = 0; w.rows("team_memberships").length = 0;
  w.store.seed("test_projects", [{ _id: "P1", name: "Orchestrator", team: [], teamIds: [] }]);
  const standup = (startTime: string) => ({ days: WEEKDAYS, startTime, durationMinutes: 15 });
  const teams = [
    { name: "Orbit", members: ["ana", "ben"], mentorId: "priya", projectId: "P1", standup: standup("10:00") },
    { name: "Cy Person", members: ["cy"], solo: true, mentorId: "arjun", standup: standup("10:30") },
  ];
  // One bad time and nothing is planned.
  await expect(w.run("team.createMany", { batch: "Batch 2", teams: [teams[0], { ...teams[1], standup: standup("10:05") }] }, admin)).rejects.toThrow("Cy Person standup: 10:05 is too close");
  for (const name of ["teams", "team_memberships", "standup_plans"]) w.rows(name).length = 0; // the test database has no rollback
  Object.assign(w.rows("projects")[0], { team: [], teamIds: [] });

  const manager = { ...admin, id: "mgr", staffRole: "manager", permissions: ["interns.read", "teams.read", "teams.manage"] } as unknown as Principal;
  w.store.seed("test_accounts", [{ _id: "mgr", role: "company", staffRole: "manager", sessionVersion: 1, email: "m@x.test", name: "M" }]);
  await expect(w.run("team.createMany", { batch: "Batch 2", teams }, manager)).rejects.toThrow("Only an admin");
  await expect(w.run("team.createMany", { batch: "Batch 2", teams: [{ ...teams[0], mentorId: "admin" }] }, admin)).rejects.toThrow("mentor role");
  await expect(w.run("team.createMany", { batch: "Batch 2", teams: [{ ...teams[0], solo: true }] }, admin)).rejects.toThrow("exactly one");

  const result = await w.run("team.createMany", { batch: "Batch 2", teams }, admin);
  expect(result).toMatchObject({ created: 2, standups: 2 });
  const [orbit, cy] = w.rows("teams");
  expect(orbit).toMatchObject({ mentorId: "priya", mentorName: "priya", projectIds: ["P1"] });
  expect(cy).toMatchObject({ solo: true, mentorId: "arjun", projectIds: [] });
  expect(w.rows("projects")[0].team.sort()).toEqual(["ana", "ben"]);
  expect(w.rows("interns").filter(row => row.mentorId).map(row => [row.applicationId, row.mentorId]).sort()).toEqual([["ana", "priya"], ["ben", "priya"], ["cy", "arjun"]]);
  expect(w.rows("notifications").find(row => row.applicationId === "cy").title).toContain("work on your own");

  await w.tick("2026-12-17T03:01:00Z");
  expect(w.calls.filter(call => call.startsWith("create"))).toEqual(["create Orbit standup"]);
  // Cy's own project, given from the library, is enough for their team of one.
  w.store.seed("test_projects", [{ _id: "P9", name: "Solo work", team: ["cy"], status: "In progress" }]);
  await w.tick("2026-12-17T03:02:00Z");
  expect(w.calls.filter(call => call.startsWith("create"))).toEqual(["create Orbit standup", "create Cy Person standup"]);
  expect(await w.view(cy._id)).toMatchObject({ team: { hasProject: true }, standup: { startTime: "10:30", expected: 1, registered: 1 } });
});
