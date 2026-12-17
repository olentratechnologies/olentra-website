import { expect, test } from "bun:test";
import { scheduleFromZoom, standupProblem } from "../../src/modules/attendance/team-standups";
import { ZoomError } from "../../src/modules/zoom/zoom-client";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const KEY = Buffer.alloc(32, 7);
const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@x.test", applicationId: null, sessionVersion: 1 };
const mentorOf = (id: string) => ({ id, role: "company", staffRole: "mentor", permissions: ["teams.read", "interns.read"], name: id, email: `${id}@x.test`, applicationId: null, sessionVersion: 1 }) as unknown as Principal;
const internOf = (id: string) => ({ id: `U-${id}`, role: "intern", name: id, email: `${id}@x.test`, applicationId: id, sessionVersion: 1 }) as unknown as Principal;
const priya = mentorOf("priya"), arjun = mentorOf("arjun");
let seq = 0;
const key = () => `standup-key-${String(++seq).padStart(8, "0")}`;
const DATES = ["2026-12-07", "2026-12-09", "2026-12-11", "2026-12-14", "2026-12-16", "2026-12-18"]; // Mon, Wed, Fri
const datesAt = (utc: string, dates = DATES) => dates.map(date => ({ occurrence_id: String(Date.parse(`${date}T${utc}:00Z`)), start_time: `${date}T${utc}:00Z`, duration: 15, status: "available" }));

function world() {
  const store = createMemoryDb();
  const people = ["ana", "ben", "cy", "dev"];
  store.seed("test_applications", people.map(id => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status: "Joined", schedule: "full_time", batch: "Batch 2", version: 1 })));
  store.seed("test_interns", people.map(id => ({ _id: `I-${id}`, applicationId: id, status: "Active", batch: "Batch 2" })));
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@x.test", name: "Admin" }, ...["priya", "arjun"].map(id => ({ _id: id, role: "company", staffRole: "mentor", sessionVersion: 1, email: `${id}@x.test`, name: id }))]);
  store.seed("test_teams", [
    { _id: "T-orbit", name: "Orbit", batch: "Batch 2", members: ["ana", "ben"], projectIds: ["P1"], mentorId: "priya", mentorName: "Priya", status: "Active" },
    { _id: "T-nova", name: "Nova", batch: "Batch 2", members: ["cy"], projectIds: [], mentorId: "arjun", mentorName: "Arjun", status: "Active" },
  ]);
  store.seed("test_team_memberships", [{ _id: "ana", teamId: "T-orbit" }, { _id: "ben", teamId: "T-orbit" }, { _id: "cy", teamId: "T-nova" }]);
  let clock = new Date("2026-12-06T06:00:00Z");
  const meeting = (host: string, utc = "05:30", extra: any = {}) => ({ id: 1, type: 8, topic: "Orbit", host_email: host, duration: 15, settings: { approval_type: 2 }, occurrences: datesAt(utc), ...extra });
  const meetings = new Map<string, any>([["811111111", meeting("Priya@x.test")], ["822222222", meeting("ceo@x.test")], ["833333333", meeting("arjun@x.test")]]);
  const participants = new Map<string, any[]>();
  const calls: string[] = [], links = new Map<string, any>();
  const fake: any = {
    getMeeting: async (id: string) => { const found = meetings.get(id); if (!found) throw new ZoomError("Reading the Zoom meeting failed (404).", 404, 3001); return structuredClone(found); },
    updateMeeting: async (id: string, patch: any) => { calls.push(`update ${id}`); Object.assign(meetings.get(id).settings, patch.settings); },
    listRegistrants: async () => [],
    deleteRegistrant: async (id: string, registrantId: string) => { calls.push(`delete ${id} ${registrantId}`); links.delete(registrantId); },
    addRegistrant: async (id: string, person: any) => { calls.push(`add ${id} ${person.email}`); const registrant = `R-${person.email.split("@")[0]}-${id}`; links.set(registrant, true); return { registrant_id: registrant, join_url: `https://zoom.us/w/${id}?tk=${person.email}` }; },
    listPastInstances: async () => [],
    listPastParticipants: async (uuid: string) => { const rows = participants.get(uuid); if (!rows) throw new ZoomError("404", 404, 3001); return rows; },
    reportParticipants: async () => { throw new ZoomError("403", 403); },
  };
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: fake, webhookSecret: "s", linkKey: KEY, now: () => clock } });
  const rows = (name: string) => store.collection(`test_${name}`).rows;
  return {
    store, domain, meetings, participants, calls, links, rows, meeting,
    settle: () => new Promise(resolve => setTimeout(resolve, 30)),
    setClock: (at: string) => { clock = new Date(at); },
    tick: (at: string) => { clock = new Date(at); return domain.runAttendanceTick(clock); },
    run: (method: string, params: any, actor: Principal) => domain.execute(method, params, actor, key()),
    save: (actor: Principal = priya, params: any = {}) => domain.execute("attendance.standup.save", { teamId: "T-orbit", zoomMeetingId: "811 111 111", ...params }, actor, key()),
    move: (id: string, from: string, to: string) => {
      rows("teams").find(row => row._id === from)!.members = rows("teams").find(row => row._id === from)!.members.filter((item: string) => item !== id);
      rows("teams").find(row => row._id === to)!.members.push(id);
      rows("team_memberships").find(row => row._id === id)!.teamId = to;
    },
  };
}

test("days, time and length come from Zoom; a mentor's standup stays short and regular", () => {
  const base: any = { id: 1, type: 8, duration: 15, occurrences: datesAt("05:30") };
  const now = new Date("2026-12-06T06:00:00Z");
  expect(scheduleFromZoom(base, now)).toEqual({ days: ["mon", "wed", "fri"], startTime: "11:00", durationMinutes: 15, lastDate: "2026-12-18" });
  // One date moved by hand in Zoom doesn't change the usual time; deleted dates don't count.
  expect(scheduleFromZoom({ ...base, occurrences: [...datesAt("09:00", ["2026-12-07"]), ...datesAt("05:30", DATES.slice(1)), { ...datesAt("05:30", ["2026-12-08"])[0]!, status: "deleted" }] }, now)).toMatchObject({ days: ["mon", "wed", "fri"], startTime: "11:00" });
  expect(() => scheduleFromZoom({ ...base, type: 3 }, now)).toThrow("recurring");
  expect(() => scheduleFromZoom(base, new Date("2027-01-10T00:00:00Z"))).toThrow("no upcoming dates");
  const good = { days: ["mon", "wed", "fri"], startTime: "11:00", durationMinutes: 15 };
  expect(standupProblem(good, 4)).toBeNull();
  expect(standupProblem({ ...good, durationMinutes: 60 }, 4)).toContain("60 minutes");
  expect(standupProblem({ ...good, days: ["mon", "fri"] }, 4)).toContain("at least 3");
  expect(standupProblem({ ...good, days: ["mon", "fri"] }, 1)).toBeNull();
  expect(standupProblem({ ...good, startTime: "07:30" }, 4)).toContain("between");
  expect(standupProblem({ ...good, startTime: "20:50" }, 4)).toContain("between");
});

test("a mentor reaches only their own team, and admin attendance stays closed to them", async () => {
  const w = world();
  await w.save();
  for (const [method, params] of [["get", {}], ["preview", { zoomMeetingId: "833333333" }], ["save", { zoomMeetingId: "833333333" }], ["switch", { on: false }], ["session", { sessionId: "x" }]] as const) {
    await expect(w.run(`attendance.standup.${method}`, { teamId: "T-orbit", ...params }, arjun)).rejects.toThrow("Only this team's mentor");
    await expect(w.run(`attendance.standup.${method}`, { teamId: "T-orbit", ...params }, internOf("ana"))).rejects.toThrow("Only this team's mentor");
    await expect(w.run(`attendance.standup.${method}`, { teamId: "T-missing", ...params }, arjun)).rejects.toThrow("Only this team's mentor");
  }
  // The mentor's id with another staff role isn't enough.
  await expect(w.run("attendance.standup.get", { teamId: "T-orbit" }, { ...priya, staffRole: "viewer" } as Principal)).rejects.toThrow("Only this team's mentor");
  for (const method of ["attendance.setup", "attendance.sessions", "attendance.report", "attendance.record.correct", "attendance.series.save", "attendance.series.switch", "attendance.series.autoDecisions"]) {
    await expect(w.run(method, { id: "ATS-T-orbit" }, priya)).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
  expect((await w.run("attendance.standup.get", { teamId: "T-orbit" }, priya)).standup.title).toBe("Orbit standup");
});

test("a mentor can't connect a meeting they don't host, and nothing in it changes", async () => {
  const w = world();
  const hidden = await w.save(priya, { zoomMeetingId: "822222222" }).catch((error: any) => error.message);
  const missing = await w.save(priya, { zoomMeetingId: "899999999" }).catch((error: any) => error.message);
  expect(hidden).toContain("that you host");
  expect(hidden).toBe(missing);
  expect(w.calls).toEqual([]);
  expect(w.rows("attendance_series")).toHaveLength(0);
  // An alternative host may; so may an admin for any team.
  w.meetings.get("822222222").settings.alternative_hosts = "someone@x.test;priya@x.test";
  await w.save(priya, { zoomMeetingId: "822222222" });
  w.meetings.get("822222222").settings.alternative_hosts = "";
  // Once connected, its mentor can refresh it.
  await w.save(priya, { zoomMeetingId: "822222222" });
  expect(w.rows("attendance_series")).toHaveLength(1);
});

test("a standup needs a project, and one Zoom meeting serves one team", async () => {
  const w = world();
  const nova = { teamId: "T-nova", zoomMeetingId: "833333333" };
  await expect(w.run("attendance.standup.save", nova, arjun)).rejects.toThrow("Assign a project");
  w.rows("teams").find(row => row._id === "T-nova")!.projectIds = ["P2"];
  await w.save();
  await expect(w.run("attendance.standup.save", { ...nova, zoomMeetingId: "811111111" }, admin)).rejects.toThrow("already used");
  await w.run("attendance.standup.save", nova, arjun);
  expect(w.rows("attendance_series").map(row => row._id).sort()).toEqual(["ATS-T-nova", "ATS-T-orbit"]);
});

test("only the team is registered, told and expected; moving teams moves the standup", async () => {
  const w = world();
  const preview = await w.run("attendance.standup.preview", { teamId: "T-orbit", zoomMeetingId: "811111111" }, priya);
  expect(preview).toMatchObject({ days: ["mon", "wed", "fri"], startTime: "11:00", durationMinutes: 15, expected: 2, registrationOn: false });
  expect(w.calls).toEqual([]);
  await w.save(); await w.settle();
  expect(w.calls).toEqual(["update 811111111", "add 811111111 ana@x.test", "add 811111111 ben@x.test"]);
  expect(w.rows("notifications").map(row => row.applicationId).sort()).toEqual(["ana", "ben"]);
  expect(await w.run("attendance.standup.get", { teamId: "T-orbit" }, priya)).toMatchObject({ standup: { expected: 2, registered: 2, active: true, next: { date: "2026-12-07" } } });

  const meetingsOf = async (id: string) => (await w.run("attendance.mine", { peek: true }, internOf(id))).meetings.map((item: any) => item.seriesId);
  expect(await meetingsOf("ana")).toEqual(["ATS-T-orbit"]);
  expect(await meetingsOf("cy")).toEqual([]);
  // The card says when the standup itself ends, unless the internship ends first.
  const card = async (id: string) => (await w.run("attendance.mine", { peek: true }, internOf(id))).meetings[0].lastDate;
  expect(await card("ana")).toBe("2026-12-18");
  w.store.seed("test_offers", [{ _id: "O-ana", applicationId: "ana", status: "Accepted", startOn: "2026-12-01", endOn: "2026-12-15" }]);
  expect(await card("ana")).toBeNull();
  await expect(w.run("attendance.join", { seriesId: "ATS-T-orbit" }, internOf("cy"))).rejects.toThrow("isn't available to you");

  // Monday 09:30 IST: the day's list is made. Ben moves to Nova before the 11:00 start.
  await w.tick("2026-12-07T04:00:00Z");
  expect(w.rows("attendance_records").map(row => row.applicationId).sort()).toEqual(["ana", "ben"]);
  w.move("ben", "T-orbit", "T-nova");
  await w.domain.ingestZoomEvent({ event: "meeting.started", eventTs: 1, payload: { object: { id: "811111111", uuid: "U1", start_time: "2026-12-07T05:30:00Z" } } });
  await w.tick("2026-12-07T05:31:00Z");
  expect(w.rows("attendance_records").map(row => row.applicationId)).toEqual(["ana"]);
  // The hourly run takes Ben's old link away.
  expect(w.links.has("R-ben-811111111")).toBe(true);
  await w.domain.runAttendanceSync();
  expect(w.links.has("R-ben-811111111")).toBe(false);
  expect(w.links.has("R-ana-811111111")).toBe(true);
  await expect(w.run("attendance.join", { seriesId: "ATS-T-orbit" }, internOf("ben"))).rejects.toThrow("isn't available to you");

  // The mentor sees who's in, without emails or Zoom identities, and not another team's day.
  const detail = await w.run("attendance.standup.session", { teamId: "T-orbit", sessionId: w.rows("attendance_sessions")[0]!._id }, priya);
  expect(detail.items).toHaveLength(1);
  expect(JSON.stringify(detail)).not.toContain("@x.test");
  w.rows("teams").find(row => row._id === "T-nova")!.projectIds = ["P2"];
  await w.run("attendance.standup.save", { teamId: "T-nova", zoomMeetingId: "833333333" }, arjun); await w.settle();
  await expect(w.run("attendance.standup.session", { teamId: "T-nova", sessionId: w.rows("attendance_sessions")[0]!._id }, arjun)).rejects.toThrow("not found");
  expect(await meetingsOf("ben")).toEqual(["ATS-T-nova"]);
});

test("a new time applies from now on, and everyone gets a new link", async () => {
  const w = world();
  await w.save(); await w.settle();
  await w.tick("2026-12-07T04:00:00Z"); // 09:30 IST, today's 11:00 is planned
  w.meetings.get("811111111").occurrences = datesAt("10:30"); // now 16:00 IST
  await w.save(); await w.settle();
  expect(w.rows("attendance_sessions")).toHaveLength(0);
  expect(w.calls.filter(call => call.startsWith("add"))).toHaveLength(4);
  expect(w.calls.filter(call => call.startsWith("delete"))).toHaveLength(2);
  await w.tick("2026-12-07T09:00:00Z");
  expect(w.rows("attendance_sessions")).toHaveLength(1);
  expect(w.rows("attendance_sessions")[0]).toMatchObject({ scheduledStartAt: "2026-12-07T10:30:00.000Z" });
  expect(w.rows("notifications").filter(row => row.title.includes("changed"))).toHaveLength(2);
  // Saving again with nothing changed in Zoom sends nothing.
  const before = w.calls.length;
  await w.save(); await w.settle();
  expect(w.calls).toHaveLength(before);
  expect(w.rows("notifications")).toHaveLength(4);

  // A time that has already passed today isn't expected today.
  w.setClock("2026-12-09T08:00:00Z");
  w.meetings.get("811111111").occurrences = datesAt("05:30");
  await w.save(); await w.settle();
  await w.tick("2026-12-09T08:01:00Z");
  expect(w.rows("attendance_sessions").filter(row => row.date === "2026-12-09")).toHaveLength(0);
});

test("the mentor sees why nobody could be registered, until it works", async () => {
  const w = world();
  await w.save(); await w.settle();
  const view = () => w.run("attendance.standup.get", { teamId: "T-orbit" }, priya);
  expect((await view()).standup.registrationError).toBeNull();
  w.meetings.get("811111111").settings.approval_type = 2; // someone turned registration off in Zoom
  await w.domain.runAttendanceSync();
  expect((await view()).standup.registrationError).toContain("Registration is off");
  await w.save(); await w.settle(); // Update from Zoom turns it back on and makes new links
  expect((await view()).standup).toMatchObject({ registrationError: null, registered: 2 });
});

test("another Zoom meeting replaces the old links", async () => {
  const w = world();
  await w.save(); await w.settle();
  w.meetings.set("844444444", w.meeting("priya@x.test"));
  await w.save(priya, { zoomMeetingId: "844444444" }); await w.settle();
  expect((await w.run("attendance.join", { seriesId: "ATS-T-orbit" }, internOf("ana"))).joinUrl).toContain("/844444444?");
});

test("pausing, archiving and the batch meeting leaving out teams with a standup", async () => {
  const w = world();
  w.meetings.set("855555555", w.meeting("admin@x.test", "04:30", { settings: { approval_type: 0, registration_type: 3 } }));
  const batch = { title: "Batch meeting", zoomMeetingId: "855555555", startTime: "10:00", durationMinutes: 30, days: ["mon", "wed", "fri"], eligibility: { batches: ["Batch 2"], skipTeamStandups: true } };
  const daily = await w.run("attendance.series.save", batch, admin);
  // Stamped with the real date; put it on the test's clock.
  w.rows("attendance_series").find(row => row._id === daily.id)!.createdAt = "2026-12-06T00:00:00.000Z";
  const expectedAt = async (id: string) => (await w.run("attendance.setup", {}, admin)).series.find((row: any) => row.id === id).eligibleCount;
  expect(await expectedAt(daily.id)).toBe(4);
  await w.save();
  expect(await expectedAt(daily.id)).toBe(2); // ana and ben now meet with their team
  await w.run("attendance.series.save", { ...batch, id: daily.id, eligibility: { batches: ["Batch 2"], skipTeamStandups: false } }, admin);
  expect(await expectedAt(daily.id)).toBe(4); // only when an admin asks for it
  await w.run("attendance.series.save", { ...batch, id: daily.id, eligibility: { batches: ["Batch 2"] } }, admin);
  expect(await expectedAt(daily.id)).toBe(2); // left out unless told otherwise
  await w.run("attendance.series.save", { ...batch, id: daily.id }, admin);
  await w.run("attendance.standup.switch", { teamId: "T-orbit", on: false, reason: "Exams" }, priya);
  expect(await expectedAt(daily.id)).toBe(4);
  expect((await w.run("attendance.mine", { peek: true }, internOf("ana"))).meetings.map((item: any) => item.seriesId)).toEqual([daily.id]);
  await w.run("attendance.standup.switch", { teamId: "T-orbit", on: true }, priya);

  const setup = await w.run("attendance.setup", {}, admin);
  expect(setup.teams).toMatchObject([{ id: "T-nova", hasProject: false, seriesId: null }, { id: "T-orbit", mentorName: "Priya", seriesId: "ATS-T-orbit" }]);
  await expect(w.run("attendance.series.save", { ...batch, id: "ATS-T-orbit", zoomMeetingId: "866666666" }, admin)).rejects.toThrow("Standup tab");

  // An archived team's members are freed: no day is planned for nobody.
  w.rows("teams").find(row => row._id === "T-orbit")!.status = "Archived";
  w.store.collection("test_team_memberships").deleteMany({ teamId: "T-orbit" });
  await w.tick("2026-12-07T04:00:00Z");
  expect(w.rows("attendance_sessions").map(row => row.seriesId)).toEqual([daily.id]);
});

test("the host and other staff are set aside, so a missing intern is absent and only a stranger needs a look", async () => {
  const w = world();
  await w.save(); await w.settle();
  await w.tick("2026-12-07T04:00:00Z");
  const object = (participant: any) => ({ id: "811111111", uuid: "U1", start_time: "2026-12-07T05:29:00Z", participant });
  const send = (event: string, eventTs: number, body: any) => w.domain.ingestZoomEvent({ event, eventTs, payload: { object: body } });
  await send("meeting.started", 1, object(undefined));
  // Zoom names the host's and the admin's account and email; Ana joins with her own link. Ben never does.
  await send("meeting.participant_joined", 2, object({ user_name: "Company", participant_uuid: "h", id: "Z-host", email: "Priya@x.test", join_time: "2026-12-07T05:28:00Z" }));
  await send("meeting.participant_joined", 3, object({ user_name: "Admin", participant_uuid: "a", id: "Z-admin", email: "admin@x.test", join_time: "2026-12-07T05:30:00Z" }));
  await send("meeting.participant_joined", 4, object({ user_name: "Ana", participant_uuid: "i", registrant_id: "R-ana-811111111", join_time: "2026-12-07T05:30:00Z" }));
  await w.tick("2026-12-07T05:35:00Z");
  const id = w.rows("attendance_sessions")[0]!._id;
  const asMentor = () => w.run("attendance.standup.session", { teamId: "T-orbit", sessionId: id }, priya);
  const asAdmin = () => w.run("attendance.session", { sessionId: id }, admin);
  expect((await asMentor()).unidentified).toBe(0);
  expect((await asAdmin()).guests.map((group: any) => [group.names[0], group.decided])).toEqual([["Company", null], ["Admin", null]]);

  const row = (name: string, extra: any) => ({ name, join_time: "2026-12-07T05:30:00Z", leave_time: "2026-12-07T05:45:00Z", ...extra });
  const everyone = [row("Company", { id: "Z-host", user_email: "priya@x.test" }), row("Admin", { id: "Z-admin", user_email: "admin@x.test" }), row("Ana", { registrant_id: "R-ana-811111111" })];
  w.participants.set("U1", everyone);
  await send("meeting.ended", 5, { ...object(undefined), end_time: "2026-12-07T05:45:00Z" });
  await w.tick("2026-12-07T05:45:30Z");
  await w.tick("2026-12-07T05:48:00Z");
  expect((await asMentor()).items.map((item: any) => [item.applicationId, item.calculatedStatus])).toEqual([["ana", "Present"], ["ben", "Absent"]]);

  // Someone nobody knows could be Ben, so he isn't called absent until an admin looks.
  w.participants.set("U1", [...everyone, row("iPhone", { user_id: "9" })]);
  await w.run("attendance.session.sync", { sessionId: id }, admin);
  expect(await asMentor()).toMatchObject({ unidentified: 1, items: [{ applicationId: "ana", calculatedStatus: "Present" }, { applicationId: "ben", calculatedStatus: "Requires review" }] });
});
