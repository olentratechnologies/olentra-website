import { expect, test } from "bun:test";
import { memoryDb } from "./memory-db";
import { isMentoring, mentoringRoleIds, mentorProjectFilter, mentorScope, requireMentorIntern, requireMentorProject, trimProjectForMentor } from "../../src/modules/access/mentor-scope";
import { createCheckins } from "../../src/modules/checkins/checkins.service";
import { createCommunications } from "../../src/modules/communications/communications.service";
import { createInternshipQueries } from "../../src/modules/queries/query.service";
import type { Principal } from "../../src/shared/principal";

/**
 * Mentors work only with the interns assigned to them (interns.mentorId). These tests cover the
 * shared rules and the reads that can't run on the in-memory database (they're checked by the query
 * they send); team, project, request and library reads have their own tests beside their services.
 */
const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const mentor = (id = "M1"): Principal => ({ ...admin, id, staffRole: "mentor", name: "Mo Mentor", permissions: ["overview.read", "projects.summary", "interns.read", "projects.read", "teams.read", "tasks.read", "submissions.read", "submissions.feedback", "messages.interns", "notifications.read"] });
const manager: Principal = { ...admin, id: "mgr", staffRole: "manager", permissions: ["interns.read", "submissions.feedback", "notifications.read", "messages.interns", "overview.read"] };

test("the shared rules: a mentor's projects, one intern, one project, and trimming a shared project", async () => {
  const db = memoryDb();
  await db.collection("interns").insertOne({ _id: "INT-1", applicationId: "A1", mentorId: "M1" });
  await db.collection("interns").insertOne({ _id: "INT-2", applicationId: "A2", mentorId: "M2" });
  expect(mentorProjectFilter(null)).toEqual({});
  expect(mentorProjectFilter(["A1"])).toEqual({ team: { $in: ["A1"] } });
  expect(await requireMentorIntern(mentor(), db.collection("interns"), "A1")).toEqual(["A1"]);
  await expect(requireMentorIntern(mentor(), db.collection("interns"), "A2")).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await requireMentorIntern(admin, db.collection("interns"), "A2")).toBeNull();
  // A custom role an admin marked as a mentor role is limited the same way; other custom roles and admins aren't.
  const senior: Principal = { ...admin, id: "M1", staffRole: "ROLE-senior", mentoring: true, permissions: ["interns.read"] };
  expect(isMentoring(senior)).toBe(true);
  expect(await mentorScope(senior, db.collection("interns"))).toEqual(["A1"]);
  expect(await mentorScope({ ...senior, mentoring: false }, db.collection("interns"))).toBeNull();
  expect(isMentoring({ ...admin, mentoring: true })).toBe(false);
  await db.collection("staff_roles").insertOne({ _id: "ROLE-senior", mentoring: true });
  await db.collection("staff_roles").insertOne({ _id: "ROLE-plain" });
  expect((await mentoringRoleIds(db.collection("staff_roles"))).sort()).toEqual(["ROLE-senior", "mentor"]);
  expect(() => requireMentorProject({ team: ["A1", "A2"] }, ["A1"])).not.toThrow();
  expect(() => requireMentorProject({ team: ["A2"] }, ["A1"])).toThrow();
  expect(() => requireMentorProject({ team: ["A2"] }, null)).not.toThrow();
  const shared = {
    id: "P1", name: "Shared", progress: 40, team: ["A1", "A2"], teamSources: { A1: "T1", A2: "T2" },
    members: [{ id: "A1", name: "Mine" }, { id: "A2", name: "Theirs" }], teamInterns: [{ id: "INT-1", applicationId: "A1" }, { id: "INT-2", applicationId: "A2" }],
    links: [{ id: "L1", members: ["A1", "A2"], resolvedMemberIds: ["A1", "A2"], access: { A1: {}, A2: {} }, overrides: { A2: { paused: true } } }, { id: "L2", url: "https://example.test" }],
  };
  const trimmed: any = trimProjectForMentor(shared, ["A1"]);
  expect(trimmed).toMatchObject({ name: "Shared", progress: 40, team: ["A1"], teamSources: { A1: "T1" }, members: [{ id: "A1" }], teamInterns: [{ applicationId: "A1" }] });
  expect(trimmed.links[0]).toEqual({ id: "L1", members: ["A1"], resolvedMemberIds: ["A1"], access: { A1: {} }, overrides: {} });
  expect(trimmed.links[1]).toEqual({ id: "L2", url: "https://example.test" });
  expect(JSON.stringify(trimmed)).not.toContain("A2");
  expect(trimProjectForMentor(shared, null)).toBe(shared);
});

test("check-ins: a mentor reads and replies only to their own interns'", async () => {
  const db = memoryDb(), c = db.collection;
  await c("interns").insertOne({ _id: "INT-1", applicationId: "A1", mentorId: "M1", status: "Active" });
  await c("interns").insertOne({ _id: "INT-2", applicationId: "A2", mentorId: "M2", status: "Active" });
  await c("checkins").insertOne({ _id: "CHK-1", applicationId: "A1", week: "2026-W51", done: "Built the API", mood: 4 });
  await c("checkins").insertOne({ _id: "CHK-2", applicationId: "A2", week: "2026-W51", done: "Private notes", blockers: "Stuck", mood: 2 });
  const checkins = createCheckins({ collection: c, transact: async (_key, _actor, _input, fn) => fn({} as any) });
  expect(((await checkins.execute("checkin.list", { applicationId: "A1" }, mentor(), "k1")) as any).recent).toHaveLength(1);
  await expect(checkins.execute("checkin.list", { applicationId: "A2" }, mentor(), "k2")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(checkins.execute("checkin.reply", { id: "CHK-2", reply: "Hi" }, mentor(), "k3")).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await c("checkins").findOne({ _id: "CHK-2" })).reply).toBeUndefined();
  expect(await checkins.execute("checkin.reply", { id: "CHK-1", reply: "Nice work" }, mentor(), "k4")).toMatchObject({ reply: "Nice work" });
  // Other staff roles aren't limited.
  expect(((await checkins.execute("checkin.list", { applicationId: "A2" }, manager, "k5")) as any).recent).toHaveLength(1);
});

/** A collection that answers every read with nothing and records the queries sent to it. */
function recorder(answers: Record<string, any[]> = {}) {
  const sent: { name: string; kind: string; query: any }[] = [];
  const cursor = (rows: any[]) => { const api: any = { sort: () => api, skip: () => api, limit: () => api, project: () => api, toArray: async () => rows }; return api; };
  const collection = (name: string): any => ({
    collectionName: name,
    find: (filter: any) => { sent.push({ name, kind: "find", query: filter }); return cursor(name === "interns" && filter?.mentorId ? (answers[filter.mentorId] || []).map(applicationId => ({ applicationId })) : []); },
    findOne: async () => null,
    countDocuments: async () => 0,
    aggregate: (pipeline: any[]) => { sent.push({ name, kind: "aggregate", query: pipeline }); return { toArray: async () => answers[`${name}.aggregate`] || [] }; },
  });
  return { sent, collection };
}

test("notifications, messages and dashboard numbers are narrowed to a mentor's interns", async () => {
  const { sent, collection } = recorder({ M1: ["A1"] });
  const communications = createCommunications({ collection, transact: (async () => { throw new Error("Unexpected write"); }) as any });
  await communications.execute("notification.list", {}, mentor(), "k");
  const notices = sent.find(row => row.name === "notifications" && row.kind === "aggregate")!.query;
  expect(JSON.stringify(notices[0].$match)).toContain('"applicationId":{"$in":["A1"]}');
  sent.length = 0;
  await communications.execute("message.list", { applicationId: "A1" }, mentor(), "k");
  expect(JSON.stringify(sent.find(row => row.name === "messages")!.query[0].$match)).toContain('"$in":["A1"]');
  sent.length = 0;
  await communications.execute("analytics.get", {}, mentor(), "k");
  const numbers = sent.find(row => row.name === "applications" && row.kind === "aggregate")!.query;
  expect(JSON.stringify(numbers[0].$match)).toContain('"_id":{"$in":["A1"]}');
  // An admin's numbers stay batch-wide.
  sent.length = 0;
  await communications.execute("analytics.get", {}, admin, "k");
  expect(JSON.stringify(sent.find(row => row.name === "applications" && row.kind === "aggregate")!.query[0].$match)).not.toContain("$in");
});

test("a batch's projects and those without a batch stay limited to a mentor's interns", async () => {
  for (const params of [{ batch: "Batch 2" }, { noBatch: true }]) {
    const { sent, collection } = recorder({ M1: ["A1"], "projects.aggregate": [{ items: [], total: [], statuses: [], programs: [] }] });
    await createInternshipQueries(collection).execute("project.list", params, mentor());
    const pipeline = sent.find(row => row.name === "projects" && row.kind === "aggregate")!.query;
    expect(JSON.stringify(pipeline[0].$match)).toContain('"team":{"$in":["A1"]}');
    expect(JSON.stringify(pipeline)).toContain('{"batch":{"$in":[null,""]}');
  }
});

test("the Projects list and one project by id only reach a mentor's interns' projects, trimmed", async () => {
  const shared = { _id: "P1", name: "Shared", status: "In progress", team: ["A1", "A2"], members: [{ _id: "A1", name: "Mine" }], teamInterns: [{ _id: "INT-1", applicationId: "A1" }], links: [{ id: "L1", members: ["A1", "A2"], access: { A1: {}, A2: {} } }] };
  const { sent, collection } = recorder({ M1: ["A1"], "projects.aggregate": [{ items: [shared], total: [{ count: 1 }], statuses: [], programs: [] }] });
  const queries = createInternshipQueries(collection);
  const listed: any = await queries.execute("project.list", {}, mentor());
  const pipeline = sent.find(row => row.name === "projects" && row.kind === "aggregate")!.query;
  expect(JSON.stringify(pipeline[0].$match)).toContain('"team":{"$in":["A1"]}');
  // The member and intern lookups only bring back the mentor's interns, so search can't find others either.
  const lookups = pipeline.filter((stage: any) => stage.$lookup).map((stage: any) => JSON.stringify(stage.$lookup.pipeline[0]));
  expect(lookups).toEqual(['{"$match":{"_id":{"$in":["A1"]}}}', '{"$match":{"applicationId":{"$in":["A1"]}}}']);
  expect(listed.items[0].team).toEqual(["A1"]);
  expect(listed.items[0].links[0]).toMatchObject({ members: ["A1"], access: { A1: {} } });
  sent.length = 0;
  await queries.execute("project.list", { id: "P9" }, mentor());
  expect(JSON.stringify(sent.find(row => row.name === "projects" && row.kind === "aggregate")!.query[0].$match)).toContain('"team":{"$in":["A1"]}');
});
