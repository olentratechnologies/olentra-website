import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "./domain";
import { createInternshipServer } from "./server";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { addDays } from "../../src/modules/agent-proposals/proposal-input";

/**
 * The agent connection end to end on a real replica set: an admin makes a program key, an agent
 * submits proposals over the private listener, staff approve them, and the portal's own project,
 * team and task commands create the work, queue the task emails and record the audit trail.
 */
const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for the isolated integration test.");
const prefix = `test_agent_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
let server: Awaited<ReturnType<typeof createInternshipServer>>;
const agentPort = 43000 + Math.floor(Math.random() * 2000);
const staffRows = [
  { _id: "agent-admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@example.test", sessionVersion: 1 },
  { _id: "agent-manager", role: "company", staffRole: "manager", name: "Manu Manager", email: "manager@example.test", sessionVersion: 1 },
];
// Loaded the way a sign-in loads them, so each carries its role's permissions (the manager role's built-in ones).
let admin: Principal, manager: Principal;
let sequence = 0;
const requestKey = () => `test-agent-${String(++sequence).padStart(10, "0")}`;
const today = civilToday();

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000) {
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
  for (const row of staffRows) await domain.collection("accounts").insertOne(row);
  admin = (await domain.account("agent-admin"))!;
  manager = (await domain.account("agent-manager"))!;
  if (!admin || !manager || !manager.permissions?.includes("tasks.manage")) throw new Error("The test staff accounts did not resolve with their roles.");
  const people = [["AGT-A1", "Riya Sharma", false], ["AGT-A2", "Arjun Rao", false], ["AGT-A3", "Meera Iyer", false], ["AGT-T1", "Test Intern", true]] as const;
  for (const [applicationId, name, test] of people) {
    await domain.collection("applications").insertOne({ _id: applicationId, name, email: `${applicationId.toLowerCase()}@example.test`, programId: "software-engineer", program: "Software Engineer Intern", status: "Joined", batch: "Batch 1", schedule: "full_time", skills: ["TypeScript"], ...(test ? { test: true } : {}) });
    await domain.collection("interns").insertOne({ _id: `INT-${applicationId}`, applicationId, batch: "Batch 1", status: "Active", projectIds: [], revision: 1 });
  }
  await domain.collection("teams").insertOne({ _id: "TEAM-agent", name: "Orbit", batch: "Batch 1", program: "Software Engineer Intern", status: "Active", members: ["AGT-A2", "AGT-A3"], projectIds: [], revision: 1 });
  for (const member of ["AGT-A2", "AGT-A3"]) await domain.collection("team_memberships").insertOne({ _id: member, teamId: "TEAM-agent" });
  server = await createInternshipServer({ domain, secret: "agent-test-secret-with-at-least-32-bytes", port: 0, agentApiPort: agentPort });
}, 30_000);

afterAll(async () => {
  await server?.stop();
  if (!connection) return;
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 30_000);

const agent = (secret: string, path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${agentPort}/agent/v1${path}`, { ...init, headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", ...(init.headers || {}) } }).then(async response => ({ status: response.status, body: await response.json() as any }));
const plan = (over: Record<string, unknown> = {}) => ({
  externalRef: "OLE-24", programId: "software-engineer", title: "AI resume screener for campus drives", description: "Build a prototype that ranks resumes against a job description.",
  plan: "# Plan\nResearch, build, demo.", category: "AI Product Studio", applicationIds: ["AGT-A1"], dueOn: addDays(today, 30),
  tasks: [{ title: "Research parsers", description: "Compare three open-source parsers.", dueOn: addDays(today, 7) }, { title: "Build the ranking API", description: "Score resumes.", dueOn: addDays(today, 21) }],
  ...over,
});

test("a program key submits proposals, staff approve them, and the portal creates the project, tasks and task emails", async () => {
  const created = await domain.execute("agentKey.create", { label: "Software Engineer · Paperclip", programIds: ["software-engineer"], scope: "real" }, admin, requestKey());
  const secret = created.secret as string;
  expect((await agent("olk_not-a-key", "/context")).status).toBe(401);
  const interns = await agent(secret, "/interns");
  expect(interns.status).toBe(200);
  expect(interns.body.data.items.map((item: any) => item.applicationId)).toEqual(["AGT-A1", "AGT-A2", "AGT-A3"]);
  expect(JSON.stringify(interns.body)).not.toContain("example.test");

  const submitted = await agent(secret, "/proposals", { method: "POST", body: JSON.stringify({ proposals: [plan(), plan({ externalRef: "OLE-25", title: "Team knowledge base bot", applicationIds: undefined, teamId: "TEAM-agent" })] }) });
  expect(submitted.status).toBe(200);
  expect(submitted.body.data.accepted).toBe(2);
  const [single, team] = submitted.body.data.results.map((item: any) => item.proposalId as string);
  const again = await agent(secret, "/proposals", { method: "POST", body: JSON.stringify([plan()]) });
  expect(again.body.data.results[0]).toMatchObject({ proposalId: single, existing: true });

  const queue = await domain.execute("agentProposal.list", { status: "pending" }, manager, "");
  expect(queue.items.map((item: any) => item.id).sort()).toEqual([single, team].sort());

  for (const id of [single, team]) expect(await domain.execute("agentProposal.approve", { id }, manager, requestKey())).toEqual({ id, status: "approving" });
  const approved = await waitFor(() => domain.collection("agent_proposals").find({ _id: { $in: [single, team] } }).toArray(), rows => rows.every(row => row.status === "approved"));
  expect(approved.map(row => row.status)).toEqual(["approved", "approved"]);

  const singleRow = approved.find(row => row._id === single)!, teamRow = approved.find(row => row._id === team)!;
  const project = await domain.collection("projects").findOne({ _id: singleRow.approval.projectId });
  expect(project).toMatchObject({ name: "AI resume screener for campus drives", team: ["AGT-A1"], programId: "software-engineer", status: "In progress", hasPlan: true });
  expect(await domain.collection("tasks").countDocuments({ projectId: project!._id })).toBe(2);
  const teamProject = await domain.collection("projects").findOne({ _id: teamRow.approval.projectId });
  expect([...teamProject!.team].sort()).toEqual(["AGT-A2", "AGT-A3"]);
  expect(teamProject!.teamIds).toEqual(["TEAM-agent"]);
  const teamTasks = await domain.collection("tasks").find({ projectId: teamProject!._id }).toArray();
  expect(teamTasks).toHaveLength(4);
  expect(new Set(teamTasks.map(task => task.teamTaskId)).size).toBe(2);
  expect(teamTasks.every(task => task.teamId === "TEAM-agent")).toBe(true);
  expect(await domain.collection("outbox").countDocuments({ type: "taskAssigned", "payload.applicationId": { $in: ["AGT-A1", "AGT-A2", "AGT-A3"] } })).toBe(6);
  const audit = await domain.collection("staff_audit").find({ action: { $regex: "^agent" } }).toArray();
  expect(audit.map(row => row.action).sort()).toEqual(["agentKey.created", "agentProposal.approved", "agentProposal.approved", "agentProposal.submitted", "agentProposal.submitted"]);

  // Approving again does nothing new; the agent sees the outcome.
  await expect(domain.execute("agentProposal.approve", { id: single }, manager, requestKey())).rejects.toThrow("already approved");
  const status = await agent(secret, `/proposals?ids=${single},${team}`);
  expect(status.body.data.items.every((item: any) => item.status === "approved" && item.projectId)).toBe(true);
  expect(await domain.collection("projects").countDocuments({ name: "AI resume screener for campus drives" })).toBe(1);
});

test("a test key only ever reaches test accounts, and its proposals stay out of the real queue", async () => {
  const created = await domain.execute("agentKey.create", { label: "Software Engineer · test", programIds: ["software-engineer"], scope: "test" }, admin, requestKey());
  const secret = created.secret as string;
  const interns = await agent(secret, "/interns");
  expect(interns.body.data.items.map((item: any) => item.applicationId)).toEqual(["AGT-T1"]);
  const refused = await agent(secret, "/proposals", { method: "POST", body: JSON.stringify([plan({ externalRef: "T-0", title: "Wrong people", applicationIds: ["AGT-A1"] })]) });
  expect(refused.body.data.results[0].errors.join(" ")).toContain("test accounts only");
  const submitted = await agent(secret, "/proposals", { method: "POST", body: JSON.stringify([plan({ externalRef: "T-1", title: "Test-mode project", applicationIds: ["AGT-T1"] })]) });
  const id = submitted.body.data.results[0].proposalId as string;
  expect((await domain.execute("agentProposal.list", { status: "all" }, manager, "")).items.map((item: any) => item.id)).not.toContain(id);
  await expect(domain.execute("agentProposal.approve", { id }, manager, requestKey())).rejects.toThrow();
  await domain.execute("agentProposal.approve", { id }, admin, requestKey());
  const row = await waitFor(() => domain.collection("agent_proposals").findOne({ _id: id }), value => value?.status === "approved");
  expect(row?.status).toBe("approved");
  expect(await domain.collection("projects").findOne({ _id: row!.approval.projectId })).toMatchObject({ test: true, team: ["AGT-T1"] });
  const revoked = await domain.execute("agentKey.revoke", { id: created.key.id }, admin, requestKey());
  expect(revoked.revoked).toBe(true);
  expect((await agent(secret, "/context")).status).toBe(401);
});
