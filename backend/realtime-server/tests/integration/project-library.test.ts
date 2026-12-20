import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "./domain";
import { createInternshipServer } from "./server";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { addDays } from "../../src/modules/project-library/matching";

/**
 * The project library end to end on a real replica set: an agent adds projects over the private
 * listener, staff approve them, the portal suggests them for a batch, and approving creates each
 * project and its tasks (with each intern's own dates) through the portal's own commands.
 */
const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for the isolated integration test.");
const prefix = `test_library_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
let server: Awaited<ReturnType<typeof createInternshipServer>>;
const agentPort = 45000 + Math.floor(Math.random() * 2000);
let admin: Principal, manager: Principal;
let sequence = 0;
const requestKey = () => `test-library-${String(++sequence).padStart(10, "0")}`;
const today = civilToday();

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000) {
  const until = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > until) return value;
    await Bun.sleep(100);
  }
}

beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix });
  await domain.initialize();
  await domain.collection("accounts").insertOne({ _id: "lib-admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@example.test", sessionVersion: 1 });
  await domain.collection("accounts").insertOne({ _id: "lib-manager", role: "company", staffRole: "manager", name: "Manu Manager", email: "manager@example.test", sessionVersion: 1 });
  admin = (await domain.account("lib-admin"))!;
  manager = (await domain.account("lib-manager"))!;
  const people = [
    ["LIB-A1", "Riya Sharma", ["React", "Node.js"], addDays(today, -10), addDays(today, 50)],
    ["LIB-A2", "Arjun Rao", ["ReactJS", "Express"], addDays(today, 3), addDays(today, 63)],
    ["LIB-A3", "Meera Iyer", ["react", "node js"], addDays(today, -40), addDays(today, 12)],
    ["LIB-A4", "Kiran Das", ["React"], addDays(today, -5), addDays(today, 55)],
    ["LIB-A5", "Dev Patel", ["Node.js"], addDays(today, -5), addDays(today, 55)],
  ] as const;
  for (const [applicationId, name, skills, startOn, endOn] of people) {
    await domain.collection("applications").insertOne({ _id: applicationId, name, email: `${applicationId.toLowerCase()}@example.test`, programId: "software-engineer", program: "Software Engineer Intern", status: "Joined", batch: "Batch 1", schedule: "full_time", skills: [...skills] });
    await domain.collection("interns").insertOne({ _id: `INT-${applicationId}`, applicationId, batch: "Batch 1", status: "Active", startOn, endOn, projectIds: [], revision: 1 });
  }
  await domain.collection("teams").insertOne({ _id: "TEAM-lib", name: "Orbit", batch: "Batch 1", program: "Software Engineer Intern", status: "Active", members: ["LIB-A4", "LIB-A5"], projectIds: [], revision: 1 });
  for (const member of ["LIB-A4", "LIB-A5"]) await domain.collection("team_memberships").insertOne({ _id: member, teamId: "TEAM-lib" });
  // A test account, present from the start (the portal caches its list of test accounts for a few seconds).
  await domain.collection("applications").insertOne({ _id: "LIB-T1", name: "Test Intern", email: "lib-t1@example.test", programId: "software-engineer", status: "Joined", batch: "Batch 1", schedule: "full_time", skills: ["React", "Node.js"], test: true });
  await domain.collection("interns").insertOne({ _id: "INT-LIB-T1", applicationId: "LIB-T1", batch: "Batch 1", status: "Active", startOn: today, endOn: addDays(today, 60), projectIds: [], revision: 1 });
  server = await createInternshipServer({ domain, secret: "library-test-secret-with-at-least-32-bytes", port: 0, agentApiPort: agentPort });
}, 30_000);

afterAll(async () => {
  await server?.stop();
  if (!connection) return;
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 30_000);

const agent = (secret: string, path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${agentPort}/agent/v1${path}`, { ...init, headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", ...(init.headers || {}) } }).then(async response => ({ status: response.status, body: await response.json() as any }));
const libraryProject = (over: Record<string, unknown> = {}) => ({
  externalRef: "OLE-24", programIds: ["software-engineer"], title: "AI resume screener", summary: "Rank resumes against a job description, with reasons.", plan: "# Plan\nResearch, build, demo.",
  skills: { required: ["react", "node-js"], nice: [] }, mode: "solo", schedules: ["full_time"], durationDays: 21, maxPerBatch: 5,
  tasks: [{ title: "Research parsers", description: "Compare three parsers.", dayOffset: 5 }, { title: "Build the API", description: "Score resumes.", dayOffset: 18 }],
  ...over,
});

test("agents fill the library, staff approve it, and approved assignments create projects and tasks with each intern's dates", async () => {
  const created = await domain.execute("agentKey.create", { label: "Software Engineer · Paperclip", programIds: ["software-engineer"], scope: "real" }, admin, requestKey());
  const secret = created.secret as string;
  // Agents see roles, skills and demand, never individual interns.
  const context = await agent(secret, "/context");
  expect(context.status).toBe(200);
  expect(context.body.data.skills.some((skill: any) => skill.slug === "react")).toBe(true);
  expect(context.body.data.demand.internsWithoutWork).toEqual([{ programId: "software-engineer", schedule: "full_time", count: 5 }]);
  expect(JSON.stringify(context.body)).not.toMatch(/Riya|example\.test/);
  expect((await agent(secret, "/interns")).status).toBe(404);

  const submitted = await agent(secret, "/library", { method: "POST", body: JSON.stringify({ projects: [libraryProject(), libraryProject({ externalRef: "OLE-25", title: "Team chat summarizer", mode: "team", teamSize: { min: 2, max: 4 } })] }) });
  expect(submitted.body.data.accepted).toBe(2);
  const [soloId, teamId] = submitted.body.data.results.map((item: any) => item.libraryId as string);
  for (const id of [soloId, teamId]) expect(await domain.execute("library.approve", { id }, manager, requestKey())).toEqual({ id, status: "approved" });

  const suggestions = await domain.execute("assignment.suggest", {}, manager, "");
  const byKey = Object.fromEntries(suggestions.items.map((item: any) => [item.key, item]));
  expect(byKey["LIB-A1"].suggestion.libraryId).toBe(soloId);
  expect(Object.keys(byKey)).not.toContain("LIB-T1");
  expect(byKey["LIB-A2"].suggestion.reasons[0]).toBe("Matches React, Node.js (2 of 2 required)");
  // LIB-A3 has 13 days left: the 21-day project is shortened to fit.
  expect(byKey["LIB-A3"].suggestion.dates.shortened).toBe(true);
  const teams = await domain.execute("assignment.suggest", { view: "team" }, manager, "");
  expect(teams.items[0]).toMatchObject({ key: "TEAM-lib", suggestion: { libraryId: teamId } });

  const approved = await domain.execute("assignment.approve", { items: [
    { libraryId: soloId, applicationIds: ["LIB-A1"] }, { libraryId: soloId, applicationIds: ["LIB-A2"] }, { libraryId: soloId, applicationIds: ["LIB-A3"] }, { libraryId: teamId, teamId: "TEAM-lib" },
  ] }, manager, requestKey());
  expect(approved.started).toBe(4);
  const ids = approved.results.map((row: any) => row.assignmentId);
  const rows = await waitFor(() => domain.collection("project_assignments").find({ _id: { $in: ids } }).toArray(), list => list.every(row => row.status === "assigned"), 30_000);
  expect(rows.map(row => row.status)).toEqual(["assigned", "assigned", "assigned", "assigned"]);

  const forIntern = async (applicationId: string) => {
    const row = rows.find(item => item.target.applicationIds.includes(applicationId))!;
    const project = await domain.collection("projects").findOne({ _id: row.approval.projectId });
    const taskRows = await domain.collection("tasks").find({ projectId: row.approval.projectId, applicationId }).sort({ dueOn: 1 }).toArray();
    return { row, project, taskRows };
  };
  const riya = await forIntern("LIB-A1");
  expect(riya.project).toMatchObject({ name: "AI resume screener", team: ["LIB-A1"], programId: "software-engineer", libraryId: soloId, assignmentId: riya.row._id, dueOn: addDays(today, 21) });
  expect(riya.taskRows.map(task => task.dueOn)).toEqual([addDays(today, 5), addDays(today, 18)]);
  // Arjun starts in 3 days, so his project starts then.
  const arjun = await forIntern("LIB-A2");
  expect(arjun.taskRows.map(task => task.dueOn)).toEqual([addDays(today, 8), addDays(today, 21)]);
  const meera = await forIntern("LIB-A3");
  expect(meera.project!.dueOn).toBe(addDays(today, 12));
  expect(meera.taskRows.every(task => task.dueOn > today && task.dueOn <= addDays(today, 12))).toBe(true);
  const team = await forIntern("LIB-A4");
  expect([...team.project!.team].sort()).toEqual(["LIB-A4", "LIB-A5"]);
  expect(team.project!.teamIds).toEqual(["TEAM-lib"]);
  expect(await domain.collection("tasks").countDocuments({ projectId: team.project!._id })).toBe(4);
  // One "new project" email per intern instead of one per task, and one portal notification.
  const everyone = ["LIB-A1", "LIB-A2", "LIB-A3", "LIB-A4", "LIB-A5"];
  expect(await domain.collection("outbox").countDocuments({ type: "taskAssigned", "payload.applicationId": { $in: everyone } })).toBe(0);
  const projectEmails = await domain.collection("outbox").find({ type: "applicantStatus", "payload.status": "project-assigned" }).toArray();
  expect(projectEmails.map(row => row.payload.applicationId).sort()).toEqual(everyone);
  expect(projectEmails.every(row => row.payload.quiet === undefined && ids.includes(row.payload.assignmentId))).toBe(true);
  expect(await domain.collection("notifications").countDocuments({ applicationId: { $in: everyone }, title: "A new task is ready" })).toBe(0);
  expect(await domain.collection("notifications").countDocuments({ applicationId: { $in: everyone }, title: "You have a new project" })).toBe(5);
  // Each reminder is set for about two days before the task is due.
  expect(riya.taskRows.map(task => task.reminderAfterDays)).toEqual([3, 16]);
  expect(arjun.taskRows.map(task => task.reminderAfterDays)).toEqual([6, 19]);
  // Each assignment's audit row is written just after it's marked assigned, so wait for all four.
  const audit = await waitFor(() => domain.collection("staff_audit").find({ action: { $regex: "^(library|assignment)\\." } }).toArray(), list => list.filter(row => row.action === "assignment.created").length >= 4, 10_000);
  expect(audit.filter(row => row.action === "assignment.created")).toHaveLength(4);

  // Approving the same pairing again creates nothing new.
  const again = await domain.execute("assignment.approve", { items: [{ libraryId: soloId, applicationIds: ["LIB-A1"] }] }, manager, requestKey());
  expect(again.started).toBe(0);
  expect(await domain.collection("projects").countDocuments({ libraryId: soloId })).toBe(3);
  const status = await agent(secret, "/library?refs=OLE-24");
  expect(status.body.data.items[0]).toMatchObject({ status: "approved", timesAssigned: 3 });
});

test("a test key only ever reaches test accounts", async () => {
  const created = await domain.execute("agentKey.create", { label: "Software Engineer · test", programIds: ["software-engineer"], scope: "test" }, admin, requestKey());
  const submitted = await agent(created.secret, "/library", { method: "POST", body: JSON.stringify([libraryProject({ externalRef: "T-1", title: "Test-mode project" })]) });
  const id = submitted.body.data.results[0].libraryId as string;
  await expect(domain.execute("library.approve", { id }, manager, requestKey())).rejects.toThrow();
  await domain.execute("library.approve", { id, testMode: true }, admin, requestKey());
  const suggestions = await domain.execute("assignment.suggest", { testMode: true }, admin, "");
  expect(suggestions.items.map((item: any) => item.key)).toEqual(["LIB-T1"]);
  expect((await domain.execute("assignment.suggest", {}, manager, "")).items.map((item: any) => item.key)).not.toContain("LIB-T1");
  const approved = await domain.execute("assignment.approve", { items: [{ libraryId: id, applicationIds: ["LIB-T1"] }] }, admin, requestKey());
  const row = await waitFor(() => domain.collection("project_assignments").findOne({ _id: approved.results[0].assignmentId }), value => value?.status === "assigned");
  expect(await domain.collection("projects").findOne({ _id: row!.approval.projectId })).toMatchObject({ test: true, team: ["LIB-T1"] });
});

test("automation assigns strong matches on its own, under the run-as account, and leaves weaker ones for staff", async () => {
  const joiners = [["LIB-A6", "Sana Khan", ["React", "Node.js"]], ["LIB-A7", "Vikram Shah", ["Python"]]] as const;
  for (const [applicationId, name, skills] of joiners) {
    await domain.collection("applications").insertOne({ _id: applicationId, name, email: `${applicationId.toLowerCase()}@example.test`, programId: "software-engineer", program: "Software Engineer Intern", status: "Joined", batch: "Batch 1", schedule: "full_time", skills: [...skills] });
    await domain.collection("interns").insertOne({ _id: `INT-${applicationId}`, applicationId, batch: "Batch 1", status: "Active", startOn: addDays(today, -1), endOn: addDays(today, 60), projectIds: [], revision: 1 });
  }
  expect(await domain.execute("automation.runNow", {}, admin, requestKey())).toEqual({ status: "off" });
  await expect(domain.execute("automation.save", { settings: { enabled: true, runAs: "lib-manager" } }, manager, requestKey())).rejects.toThrow();
  await domain.execute("automation.save", { settings: { enabled: true, runAs: "lib-manager" } }, admin, requestKey());
  // Everyone else already has unfinished work. Sana matches both skills; Vikram none, so he waits for staff.
  expect(await domain.execute("automation.runNow", {}, admin, requestKey())).toMatchObject({ status: "done", needWork: 2, assigned: 1, belowThreshold: 1 });
  const row = await waitFor(() => domain.collection("project_assignments").findOne({ "target.applicationIds": "LIB-A6" }), value => value?.status === "assigned");
  expect(row).toMatchObject({ source: "automatic", status: "assigned", approval: { runAs: "lib-manager" } });
  expect(await domain.collection("project_assignments").countDocuments({ "target.applicationIds": "LIB-A7" })).toBe(0);
  expect(await domain.collection("outbox").findOne({ type: "applicantStatus", "payload.status": "project-assigned", "payload.applicationId": "LIB-A6" })).toMatchObject({ payload: { assignmentId: row!._id, quiet: "1" } });
  expect(await domain.collection("outbox").countDocuments({ type: "taskAssigned", "payload.applicationId": "LIB-A6" })).toBe(0);
  const settings = await domain.execute("automation.get", {}, manager, "");
  expect(settings).toMatchObject({ enabled: true, runAs: { id: "lib-manager", name: "Manu Manager" }, lastSweep: { trigger: "manual", assigned: 1, belowThreshold: 1 } });
  // Sana is busy now: the next sweep starts nothing.
  expect(await domain.execute("automation.runNow", {}, admin, requestKey())).toMatchObject({ status: "done", needWork: 1, assigned: 0 });
});
