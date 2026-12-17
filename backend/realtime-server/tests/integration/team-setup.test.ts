import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "./domain";

/** Building teams with mentors, projects and standups, and inviting staff, on a real database: one transaction, real update operators. */
const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI (or deprecated INTERN_TEST_MONGODB_URI) for isolated internship tests.");
const prefix = `test_teamsetup_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
const admin = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 } as Principal;
const key = () => randomUUID().replaceAll("-", "");
const run = (method: string, params: any, actor: Principal = admin) => domain.execute(method, params, actor, key());
const DAYS = ["mon", "tue", "wed", "thu", "fri"], clock = new Date("2026-12-17T03:00:00Z");
const made: any[] = [], sent: any[] = [];
let registrant = 0;

beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  const zoom: any = {
    createMeeting: async (host_email: string, body: any) => { const meeting = { id: 840000001 + made.length, host_email, ...body, occurrences: ["2026-12-17", "2026-12-18", "2026-12-21"].map(date => ({ occurrence_id: date, start_time: `${date}T04:30:00Z`, status: "available", duration: 15 })) }; made.push(meeting); return meeting; },
    getMeeting: async (id: string) => made.find(meeting => String(meeting.id) === id),
    updateMeeting: async (id: string, patch: any) => { Object.assign(made.find(meeting => String(meeting.id) === id), patch); },
    deleteMeeting: async (id: string) => { made.splice(made.findIndex(meeting => String(meeting.id) === id), 1); }, endMeeting: async () => undefined,
    listRegistrants: async () => [], deleteRegistrant: async () => undefined, listPastInstances: async () => [],
    addRegistrant: async () => { const id = `R${++registrant}`; return { registrant_id: id, join_url: `https://zoom.us/w/1?tk=${id}` }; },
  };
  domain = createInternshipDomain({ ...connection, prefix, github: null, quidlo: null, slack: null, zoom: { client: zoom, webhookSecret: "s", linkKey: Buffer.alloc(32, 5), now: () => clock } } as any);
  domain.setHooks({ sendNotice: async (notice: any) => { sent.push(notice); }, staffInvitePath: async (_email: string, userId: string, version: number) => `/set?user=${userId}&version=${version}` } as any);
  await domain.collection("accounts").insertOne({ _id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", sessionVersion: 1 } as any);
  await domain.initialize();
  const people = ["ana", "ben", "cy"];
  await domain.collection("applications").insertMany(people.map(id => ({ _id: id, name: `${id} Person`, email: `${id}@example.test`, status: "Joined", schedule: "full_time", batch: "Batch 2", version: 1 })) as any);
  await domain.collection("interns").insertMany(people.map(id => ({ _id: `I-${id}`, applicationId: id, status: "Active", batch: "Batch 2", revision: 1 })) as any);
  await domain.collection("projects").insertOne({ _id: "P1", name: "Orchestrator", team: [], status: "In progress" } as any);
}, 60_000);
afterAll(async () => {
  if (!connection) return;
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 60_000);

test("an invited mentor accepts, then teams are built with mentors, projects and standups, all or nothing", async () => {
  const mentor = await run("staff.invite", { name: "Priya Nair", email: "priya@example.test" });
  await domain.processOutbox();
  const link = new URL(sent.at(-1).ctaPath, "https://x.test").searchParams;
  expect(await domain.login("priya@example.test", "A long enough password")).toBeNull();
  await domain.selfResetPassword(link.get("user")!, "A long enough password", Number(link.get("version")));
  expect(await domain.login("priya@example.test", "A long enough password")).toMatchObject({ staffRole: "mentor" });
  expect((await domain.collection("accounts").findOne({ _id: mentor.id }))?.invite).toBeUndefined();
  // Changing an unused invite's role sends one that still works.
  const second = await run("staff.invite", { name: "Arjun", email: "arjun@example.test", staffRole: "viewer" });
  await domain.processOutbox();
  await run("staff.update", { id: second.id, staffRole: "mentor" });
  await domain.processOutbox();
  const next = new URL(sent.at(-1).ctaPath, "https://x.test").searchParams;
  expect(next.get("version")).toBe("2");
  await domain.selfResetPassword(second.id, "A long enough password", 2);

  await run("attendance.standups.host", { email: "company@example.test" });
  const standup = (startTime: string) => ({ days: DAYS, startTime, durationMinutes: 15 });
  const teams = [{ name: "Orbit", members: ["ana", "ben"], mentorId: mentor.id, projectId: "P1", standup: standup("10:00") }, { name: "Cy Person", members: ["cy"], solo: true, mentorId: second.id, standup: standup("10:10") }];
  await expect(run("team.createMany", { batch: "Batch 2", teams })).rejects.toThrow("too close");
  for (const name of ["teams", "team_memberships", "standup_plans"]) expect(await domain.collection(name).countDocuments({})).toBe(0);
  expect((await domain.collection("projects").findOne({ _id: "P1" }))?.team).toEqual([]);

  teams[1]!.standup.startTime = "10:30";
  expect(await run("team.createMany", { batch: "Batch 2", teams })).toMatchObject({ created: 2, standups: 2 });
  expect((await domain.collection("projects").findOne({ _id: "P1" }))?.team.sort()).toEqual(["ana", "ben"]);
  expect((await domain.collection("interns").findOne({ applicationId: "cy" }))?.mentorId).toBe(second.id);
}, 60_000);

test("the minute job creates, changes and deletes standups in Zoom; two at once make one", async () => {
  await Promise.all([domain.runAttendanceTick(clock), domain.runAttendanceTick(clock)]);
  await new Promise(resolve => setTimeout(resolve, 500));
  expect(made).toHaveLength(1); // Cy still needs a project
  const orbit = (await domain.collection("teams").findOne({ name: "Orbit" }))!;
  const view = () => run("attendance.standup.get", { teamId: orbit._id });
  expect((await view()).standup).toMatchObject({ managed: true, startTime: "10:00", registered: 2 });
  await run("attendance.standup.schedule", { teamId: orbit._id, ...{ days: DAYS, startTime: "16:00", durationMinutes: 20 } });
  expect(made[0]).toMatchObject({ duration: 20, start_time: "2026-12-17T16:00:00" });
  expect(await view()).toMatchObject({ plan: null, standup: { startTime: "16:00" } });
  // Two people choosing the same free time at once: one of them is told it's taken.
  const cy = (await domain.collection("teams").findOne({ name: "Cy Person" }))!;
  const same = { days: DAYS, startTime: "12:00", durationMinutes: 15 };
  const both = await Promise.allSettled([run("attendance.standup.schedule", { teamId: orbit._id, ...same }), run("attendance.standup.schedule", { teamId: cy._id, ...same })]);
  expect(both.filter(result => result.status === "fulfilled")).toHaveLength(1);

  await run("team.archive", { id: orbit._id });
  await domain.runAttendanceTick(clock);
  expect(made).toHaveLength(0);
  await run("team.restore", { id: orbit._id });
  await domain.runAttendanceTick(clock);
  expect(made).toHaveLength(1);
  expect((await domain.collection("attendance_series").findOne({ teamId: orbit._id }))?.zoomDeletedAt).toBeUndefined();
}, 60_000);
