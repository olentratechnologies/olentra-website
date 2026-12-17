import { expect, test } from "bun:test";
import { standupIcs } from "../../src/modules/interviews/ics";
import { standupEvent } from "../../src/modules/attendance/standup-invites";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@x.test", applicationId: null, sessionVersion: 1 };
let seq = 0;
const key = () => `invite-key-${String(++seq).padStart(8, "0")}`;
const at = (utc: string, dates: string[]) => dates.map(date => ({ occurrence_id: String(Date.parse(`${date}T${utc}:00Z`)), start_time: `${date}T${utc}:00Z`, duration: 15, status: "available" }));
const MWF = ["2026-12-07", "2026-12-09", "2026-12-11", "2026-12-14", "2026-12-16", "2026-12-18"], TT = ["2026-12-08", "2026-12-10", "2026-12-15", "2026-12-17"];

function world() {
  const store = createMemoryDb();
  store.seed("test_applications", ["ana", "ben"].map(id => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status: "Joined", schedule: "full_time", batch: "B", version: 1 })));
  store.seed("test_interns", ["ana", "ben"].map(id => ({ _id: `I-${id}`, applicationId: id, status: "Active", batch: "B" })));
  store.seed("test_offers", [{ _id: "O-ben", applicationId: "ben", status: "Accepted", startOn: "2026-12-01", endOn: "2026-12-16" }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@x.test", name: "Admin" }]);
  store.seed("test_teams", [
    { _id: "T-team", name: "Orbit", members: ["ana", "ben"], projectIds: ["P1"], status: "Active" },
    { _id: "T-solo", name: "Ben solo", members: [], projectIds: ["P2"], status: "Active" },
  ]);
  store.seed("test_team_memberships", [{ _id: "ana", teamId: "T-team" }, { _id: "ben", teamId: "T-team" }]);
  let clock = new Date("2026-12-06T06:00:00Z");
  const on = { approval_type: 0, registration_type: 3 };
  const meetings: Record<string, any> = {
    "811111111": { id: 1, type: 8, host_email: "h@x.test", duration: 15, settings: { ...on }, occurrences: at("05:30", MWF) },
    "822222222": { id: 2, type: 8, host_email: "h@x.test", duration: 15, settings: { ...on }, occurrences: at("09:00", TT) },
  };
  const fake: any = {
    getMeeting: async (id: string) => structuredClone(meetings[id]), updateMeeting: async () => {}, listRegistrants: async () => [], deleteRegistrant: async () => {},
    addRegistrant: async (id: string, person: any) => ({ registrant_id: `R-${person.email}-${id}`, join_url: `https://zoom.us/w/${id}?tk=SECRET` }), listPastInstances: async () => [],
  };
  const mail: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, hooks: { sendNotice: async (notice: any) => { mail.push(notice); } } as any, zoom: { client: fake, webhookSecret: "s", linkKey: Buffer.alloc(32, 7), now: () => clock } });
  const rows = (name: string) => store.collection(`test_${name}`).rows;
  return {
    domain, meetings, rows, store,
    /** One minute passes: returns the calendar emails it sent, as [to, method, uid, sequence, start]. */
    async pass(when?: string) {
      if (when) clock = new Date(when);
      mail.length = 0;
      await domain.runAttendanceTick(clock);
      await domain.processOutbox();
      return mail.filter(item => item.attachments).map(item => {
        const ics = String(item.attachments[0].content).replace(/\r\n /g, "");
        const field = (name: string) => ics.match(new RegExp(`^${name}[^:\\r\\n]*:(.*)$`, "m"))?.[1]?.trim() || "";
        return { to: item.to, method: field("METHOD"), uid: field("UID"), sequence: Number(field("SEQUENCE")), start: ics.match(/DTSTART;TZID=Asia\/Kolkata:(\S+)/)![1], rule: field("RRULE"), title: field("SUMMARY"), ics };
      }).sort((a, b) => a.to.localeCompare(b.to) || a.method.localeCompare(b.method));
    },
    save: (teamId: string, zoomMeetingId: string) => domain.execute("attendance.standup.save", { teamId, zoomMeetingId }, admin, key()),
    switch: (on: boolean) => domain.execute("attendance.standup.switch", { teamId: "T-team", on }, admin, key()),
    move(id: string, from: string, to: string) {
      const team = (teamId: string) => rows("teams").find(row => row._id === teamId)!;
      team(from).members = team(from).members.filter((item: string) => item !== id); team(to).members.push(id);
      rows("team_memberships").find(row => row._id === id)!.teamId = to;
    },
  };
}

test("a repeating invite is in India time, ends on the last day and escapes names", () => {
  const ics = standupIcs({ uid: "SIN-1", sequence: 1, startTime: "11:00", durationMinutes: 15, days: ["mon", "wed"], from: "2026-12-07", until: "2026-12-16", title: "Orbit; daily, standup", description: "x", url: "https://o.test/a", organizer: { name: "Olentra", email: "o@o.test" }, attendee: { name: 'Ana "A"\r\nX: Rao', email: "ana@x.test" }, method: "REQUEST", now: "2026-12-01T00:00:00Z" });
  const flat = ics.replace(/\r\n /g, "");
  for (const line of ["METHOD:REQUEST", "DTSTART;TZID=Asia/Kolkata:20261207T110000", "DURATION:PT15M", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261216T182959Z", "SUMMARY:Orbit\; daily\\, standup", "SEQUENCE:1"]) expect(flat).toContain(line);
  expect(flat).toContain('ATTENDEE;CN="Ana  A   X: Rao";');
  expect(flat.split("\r\n").some(line => line.startsWith("X: Rao"))).toBe(false);
  expect(ics.split("\r\n").every(line => new TextEncoder().encode(line).length <= 75)).toBe(true);
});

test("the first date is the next standup that isn't over, and never outside the internship", () => {
  const row: any = { days: ["mon", "wed", "fri"], startTime: "11:00", durationMinutes: 15, timezone: "Asia/Kolkata", lastDate: "2026-12-18", title: "S" };
  const free = { startOn: null, endOn: null };
  expect(standupEvent(row, free, new Date("2026-12-07T05:00:00Z"))).toMatchObject({ from: "2026-12-07", until: "2026-12-18" });
  expect(standupEvent(row, free, new Date("2026-12-07T06:00:00Z"))).toMatchObject({ from: "2026-12-09" });
  expect(standupEvent(row, { startOn: "2026-12-10", endOn: "2026-12-14" }, new Date("2026-12-07T05:00:00Z"))).toMatchObject({ from: "2026-12-11", until: "2026-12-14" });
  expect(standupEvent(row, { startOn: null, endOn: "2026-12-08" }, new Date("2026-12-07T06:00:00Z"))).toBeNull();
});

test("the team gets one event each, sent once, without any personal Zoom link", async () => {
  const w = world();
  await w.save("T-team", "811111111");
  const sent = await w.pass();
  expect(sent.map(item => [item.to, item.method, item.sequence, item.start])).toEqual([["ana@x.test", "REQUEST", 0, "20261207T110000"], ["ben@x.test", "REQUEST", 0, "20261207T110000"]]);
  expect(sent[0]!.rule).toBe("FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261218T182959Z");
  expect(sent[1]!.rule).toContain("UNTIL=20261216T"); // Ben's internship ends first
  expect(sent[0]!.uid).not.toBe(sent[1]!.uid);
  expect(JSON.stringify(sent)).not.toContain("SECRET");
  expect(await w.pass()).toEqual([]);
  expect(await w.pass("2026-12-10T06:00:00Z")).toEqual([]); // days passing isn't a change
  expect(await w.pass("2026-12-18T12:00:00Z")).toEqual([]); // nor is it running its course
});

test("a new time updates the same event", async () => {
  const w = world();
  await w.save("T-team", "811111111");
  const [first] = await w.pass();
  w.meetings["811111111"].occurrences = at("10:30", MWF);
  await w.save("T-team", "811111111");
  const [updated] = await w.pass();
  expect(updated).toMatchObject({ method: "REQUEST", uid: first!.uid, sequence: 1, start: "20261207T160000" });
});

test("moving to an individual project swaps one person's event and leaves the team's alone", async () => {
  const w = world();
  await w.save("T-team", "811111111");
  const team = await w.pass();
  w.move("ben", "T-team", "T-solo");
  await w.save("T-solo", "822222222");
  const sent = await w.pass();
  expect(sent.map(item => [item.to, item.method, item.title])).toEqual([["ben@x.test", "CANCEL", "Orbit standup"], ["ben@x.test", "REQUEST", "Ben solo standup"]]);
  expect(sent[0]).toMatchObject({ uid: team[1]!.uid, sequence: 1 });
  expect(sent[1]).toMatchObject({ start: "20261208T143000" });
  expect(sent[1]!.uid).not.toBe(team[1]!.uid);
});

test("pausing and archiving cancel; resuming sends a new event", async () => {
  const w = world();
  await w.save("T-team", "811111111");
  const [first] = await w.pass();
  await w.switch(false);
  expect((await w.pass()).map(item => item.method)).toEqual(["CANCEL", "CANCEL"]);
  expect(await w.pass()).toEqual([]);
  await w.switch(true);
  const [again] = await w.pass();
  expect(again).toMatchObject({ method: "REQUEST", sequence: 0 });
  expect(again!.uid).not.toBe(first!.uid);
  w.rows("teams").find(row => row._id === "T-team")!.status = "Archived";
  w.store.collection("test_team_memberships").deleteMany({ teamId: "T-team" });
  expect((await w.pass()).map(item => item.method)).toEqual(["CANCEL", "CANCEL"]);
});

test("a change before the email goes out sends only the latest; a new address moves the event", async () => {
  const w = world();
  await w.save("T-team", "811111111");
  await w.domain.runAttendanceTick(new Date("2026-12-06T06:00:00Z")); // queued, not sent
  await w.switch(false);
  expect((await w.pass()).every(item => item.method === "CANCEL")).toBe(true);
  await w.switch(true);
  await w.pass();
  w.rows("applications").find(row => row._id === "ana")!.email = "ana.new@x.test";
  expect((await w.pass()).map(item => [item.to, item.method])).toEqual([["ana@x.test", "CANCEL"]]);
  expect((await w.pass()).map(item => [item.to, item.method])).toEqual([["ana.new@x.test", "REQUEST"]]);
});
