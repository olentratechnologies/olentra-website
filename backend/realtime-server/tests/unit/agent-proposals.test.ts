import { expect, test } from "bun:test";
import { memoryDb } from "./memory-db";
import { createAgentProposals, stepKey } from "../../src/modules/agent-proposals/agent-proposals.service";
import { createAgentApi } from "../../src/modules/agent-access/agent-api";
import { DEFAULT_AGENT_CAPS, type AgentKey } from "../../src/modules/agent-access/agent-keys";
import { addDays, readProposal } from "../../src/modules/agent-proposals/proposal-input";
import { authorizeStaff } from "../../src/modules/access/policy";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { DomainError } from "../../src/shared/errors";

const admin = { id: "admin", role: "company" as const, staffRole: "admin", name: "Asha Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const manager = { ...admin, id: "mgr", staffRole: "manager", name: "Manu Manager", permissions: ["projects.read", "projects.manage", "tasks.read", "tasks.manage"] };
const manager2 = { ...manager, id: "mgr2", name: "Mira Manager" };
const viewer = { ...admin, id: "view", staffRole: "viewer", name: "Vee Viewer", permissions: ["projects.read"] };
const mentor = { ...admin, id: "men", staffRole: "mentor", name: "Mo Mentor", permissions: ["projects.read"] };
const intern = { id: "acct", role: "intern" as const, name: "Intern", email: "i@example.test", applicationId: "A001", sessionVersion: 1 };

const today = civilToday();
const key: AgentKey = { id: "AGK-1", label: "Software Engineer · Paperclip", programIds: ["software-engineer"], scope: "real", caps: DEFAULT_AGENT_CAPS };
const testKey: AgentKey = { ...key, id: "AGK-2", scope: "test" };
const proposal = (over: Record<string, unknown> = {}) => ({
  externalRef: "OLE-24", programId: "software-engineer", title: "AI resume screener for campus drives",
  description: "Build a prototype that ranks resumes against a job description.", plan: "# Plan\nWeek 1: research.", category: "AI Product Studio",
  links: [{ kind: "docs", label: "Brief", url: "https://example.com/brief" }], applicationIds: ["A001", "A002"], dueOn: addDays(today, 30),
  tasks: [{ title: "Research parsers", description: "Compare three open-source resume parsers.", dueOn: addDays(today, 7) }, { title: "Build the ranking API", description: "A small API that scores resumes.", dueOn: addDays(today, 21) }],
  ...over,
});

type Fail = (method: string, params: any, calls: any[]) => Error | null;
function setup({ fail, hold = false }: { fail?: Fail; hold?: boolean } = {}) {
  const db = memoryDb();
  const c = db.collection;
  void c("programs").insertOne({ _id: "software-engineer", name: "Software Engineer Intern", status: "published" });
  void c("programs").insertOne({ _id: "business-development", name: "Business Development Intern", status: "draft" });
  const people: [string, string, Record<string, unknown>][] = [
    ["A001", "Riya Sharma", { skills: ["TypeScript", "x".repeat(60), ...Array.from({ length: 12 }, (_, i) => `Skill ${i}`)] }],
    ["A002", "Arjun Rao", {}], ["A003", "Meera Iyer", {}], ["A004", "Kiran Das", {}],
    ["A005", "Test Intern", { test: true }], ["A006", "Sana Khan", { programId: "business-development" }],
  ];
  for (const [appId, name, extra] of people) {
    void c("applications").insertOne({ _id: appId, name, email: `${appId}@example.test`, phone: "999", college: "IIT", programId: "software-engineer", status: "Joined", batch: "Batch 1", schedule: "full_time", ...extra });
    void c("interns").insertOne({ _id: `INT-${appId}`, applicationId: appId, batch: "Batch 1", status: appId === "A004" ? "Completed" : "Active" });
  }
  void c("teams").insertOne({ _id: "TEAM-1", name: "Orbit", batch: "Batch 1", status: "Active", members: ["A001", "A002"], projectIds: [] });
  void c("team_memberships").insertOne({ _id: "A001", teamId: "TEAM-1" });
  void c("team_memberships").insertOne({ _id: "A002", teamId: "TEAM-1" });
  void c("tasks").insertOne({ _id: "T1", applicationId: "A001", status: "Todo" });
  void c("tasks").insertOne({ _id: "T2", applicationId: "A001", status: "Approved" });
  void c("projects").insertOne({ _id: "P-old", name: "Campus Event Bot", description: "A bot for campus events.", programId: "software-engineer", createdOn: today, team: ["A003"], status: "In progress" });

  const calls: any[] = [];
  const accounts: Record<string, any> = { admin, mgr: manager, mgr2: manager2 };
  // Stands in for domain.execute: saves each result under `${actor}:${key}` like `transact` does.
  const execute = async (method: string, params: any, actor: any, requestKey: string) => {
    const saved = await c("commands").findOne({ _id: `${actor.id}:${requestKey}` });
    if (saved) return saved.result;
    calls.push({ method, params, actor: actor.id, key: requestKey });
    const error = fail?.(method, params, calls);
    if (error) throw error;
    let result: any;
    if (method === "project.create") {
      const projectId = `PRJ-${calls.length}`;
      await c("projects").insertOne({ _id: projectId, name: params.project.name, team: params.project.team, programId: params.project.programId, test: params.testMode === true, createdOn: today, status: "In progress" });
      result = { id: projectId, ...params.project };
    } else if (method === "team.assignProject") {
      const team = await c("teams").findOne({ _id: params.id });
      await c("projects").updateOne({ _id: params.projectId }, { $addToSet: { team: { $each: team.members } } });
      result = { id: params.id, projectId: params.projectId };
    } else if (method === "task.createMany") {
      result = params.applicationIds.map((applicationId: string, i: number) => ({ id: `TASK-${calls.length}-${i}`, applicationId, teamTaskId: `TT-${calls.length}` }));
    }
    await c("commands").insertOne({ _id: `${actor.id}:${requestKey}`, result });
    return result;
  };
  const pending: Promise<void>[] = [], held: (() => Promise<void>)[] = [];
  const service = createAgentProposals({ collection: c, execute, account: async (userId: string) => accounts[userId] ?? null, background: task => { if (hold) held.push(task); else pending.push(task()); } });
  const api = createAgentApi({ collection: c, proposals: service });
  const settle = async () => { while (pending.length) await pending.shift(); };
  const staff = async (method: string, params: any, actor: any) => {
    if (actor?.role === "company") authorizeStaff(method, params, actor);
    return service.execute(method, params, actor);
  };
  const submitOne = async (over: Record<string, unknown> = {}, k = key) => {
    const out: any = await api.submit(k, [proposal(over)]);
    if (out.results[0].status !== "accepted") throw new Error(JSON.stringify(out.results[0].errors));
    return out.results[0].proposalId as string;
  };
  return { db, c, service, api, calls, settle, held, accounts, staff, submitOne };
}
const fails = async (promise: Promise<unknown>, code: string) => {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(DomainError); expect((error as DomainError).code).toBe(code); return (error as DomainError).message; }
  throw new Error(`expected ${code}`);
};

test("agents read only active interns in their role and scope, with minimal fields and normalized skills", async () => {
  const { api } = setup();
  const page: any = await api.listInterns(key, {});
  expect(page.items.map((item: any) => item.applicationId)).toEqual(["A001", "A002", "A003"]);
  const riya = page.items[0];
  expect(Object.keys(riya).sort()).toEqual(["applicationId", "batch", "currentProjects", "firstName", "openTasks", "programId", "schedule", "skills", "team"]);
  expect(riya.firstName).toBe("Riya");
  expect(riya.openTasks).toBe(1);
  expect(riya.team).toEqual({ id: "TEAM-1", name: "Orbit" });
  expect(riya.skills.length).toBe(10);
  expect(riya.skills.every((skill: string) => skill.length <= 32)).toBe(true);
  expect(JSON.stringify(page)).not.toContain("example.test");
  expect(page.items[2].currentProjects).toEqual([{ id: "P-old", name: "Campus Event Bot" }]);
  expect(((await api.listInterns(testKey, {})) as any).items.map((item: any) => item.applicationId)).toEqual(["A005"]);
  expect(((await api.listInterns(key, { maxOpenTasks: "0" })) as any).items.map((item: any) => item.applicationId)).toEqual(["A002", "A003"]);
  const teams: any = await api.listTeams(key, {});
  expect(teams.items).toEqual([{ id: "TEAM-1", name: "Orbit", batch: "Batch 1", members: [{ applicationId: "A001", firstName: "Riya", openTasks: 1 }, { applicationId: "A002", firstName: "Arjun", openTasks: 0 }], openTasks: 1, currentProjects: [] }]);
  expect(((await api.listTeams(testKey, {})) as any).items).toEqual([]);
  const context: any = await api.context(key);
  expect(context.programs).toEqual([{ id: "software-engineer", name: "Software Engineer Intern", status: "published" }]);
  expect(context.dueDates).toEqual({ earliest: addDays(today, 1), latest: addDays(today, 120) });
  const recent: any = await api.recentProjects(key, {});
  expect(recent.projects.map((row: any) => row.name)).toEqual(["Campus Event Bot"]);
});

test("a proposal is checked completely, and every problem is reported at once", () => {
  const { errors } = readProposal(proposal({
    teamId: "TEAM-1", dueOn: addDays(today, 400), links: [{ kind: "repository", label: "Repo", url: "https://github.com/o/r" }, { kind: "docs", label: "x", url: "javascript:alert(1)" }],
    tasks: [{ title: "Do", description: "", dueOn: "tomorrow" }],
  }), DEFAULT_AGENT_CAPS, today);
  expect(errors.join("\n")).toContain("not both");
  expect(errors.join("\n")).toContain("dueOn: choose a date");
  expect(errors.join("\n")).toContain("Repository and environment links are added by staff");
  expect(errors.join("\n")).toContain("links[1]");
  expect(errors.join("\n")).toContain("tasks[0].title");
  expect(errors.join("\n")).toContain("tasks[0].description");
  expect(errors.join("\n")).toContain("tasks[0].dueOn");
  const ok = readProposal(proposal(), DEFAULT_AGENT_CAPS, today);
  expect(ok.errors).toEqual([]);
  expect(ok.value!.links[0]).toEqual({ kind: "docs", label: "Brief", url: "https://example.com/brief", note: "", visibleToInterns: true });
  expect(ok.value!.tasks[0]).toMatchObject({ required: true, reminderAfterDays: 1 });
});

test("submitting is idempotent per externalRef, audited, and refuses the wrong people, roles and duplicates", async () => {
  const { api, db } = setup();
  const first: any = await api.submit(key, [proposal()]);
  expect(first.results[0]).toMatchObject({ ref: "OLE-24", status: "accepted", revision: 1, existing: false });
  const again: any = await api.submit(key, [proposal()]);
  expect(again.results[0]).toMatchObject({ status: "accepted", proposalId: first.results[0].proposalId, existing: true });
  expect(db.rows("agent_proposals").size).toBe(1);
  expect([...db.rows("staff_audit").values()].map(row => row.action)).toEqual(["agentProposal.submitted", "agentProposal.submitted"]);
  expect([...db.rows("events").values()].map(row => row.type)).toEqual(["agentProposal.changed"]);

  const out: any = await api.submit(key, [
    proposal({ externalRef: "X-1", title: "Something different one", applicationIds: ["A004"] }),
    proposal({ externalRef: "X-2", title: "Something different two", applicationIds: ["A005"] }),
    proposal({ externalRef: "X-3", title: "Something different three", applicationIds: ["A006"] }),
    proposal({ externalRef: "X-4", title: "Something different four", programId: "business-development" }),
    proposal({ externalRef: "X-5", title: "Campus  event bot!" }),
    proposal({ externalRef: "X-6", title: "AI Resume Screener for Campus Drives" }),
  ]);
  const errors = out.results.map((item: any) => item.errors?.join(" "));
  expect(out.accepted).toBe(0);
  expect(errors[0]).toContain("no longer an active intern");
  expect(errors[1]).toContain("test accounts can't be given real projects");
  expect(errors[2]).toContain("not an intern in this role");
  expect(errors[3]).toContain("this key works for software-engineer only");
  expect(errors[4]).toContain("matches the existing project");
  expect(errors[5]).toContain("matches the pending proposal");

  const tooMany = Array.from({ length: 21 }, (_, i) => proposal({ externalRef: `B-${i}` }));
  await fails(api.submit(key, tooMany), "INVALID_REQUEST");
  const tight = { ...key, caps: { ...DEFAULT_AGENT_CAPS, maxPending: 1 } };
  const capped: any = await api.submit(tight, [proposal({ externalRef: "C-1", title: "A brand new idea for interns" })]);
  expect(capped.results[0].errors[0]).toContain("Limit reached");
});

test("only staff with project rights see the queue; test proposals stay with admins; keys are admin-only", async () => {
  const { staff, submitOne } = setup();
  await submitOne();
  await submitOne({ externalRef: "T-1", applicationIds: ["A005"], title: "Test only idea" }, testKey);
  await fails(staff("agentProposal.list", {}, null), "FORBIDDEN");
  await fails(staff("agentProposal.list", {}, intern), "FORBIDDEN");
  const seen: any = await staff("agentProposal.list", {}, viewer);
  expect(seen.items.map((item: any) => item.title)).toEqual(["AI resume screener for campus drives"]);
  expect(seen.counts.pending).toBe(1);
  const adminTest: any = await staff("agentProposal.list", { testMode: true }, admin);
  expect(adminTest.items.map((item: any) => item.title)).toEqual(["Test only idea"]);
  await fails(staff("agentProposal.approve", { id: seen.items[0].id }, viewer), "FORBIDDEN");
  await fails(staff("agentProposal.get", { id: adminTest.items[0].id }, manager), "NOT_FOUND");
  expect(() => authorizeStaff("agentKey.create", {}, manager as any)).toThrow();
  expect(() => authorizeStaff("agentProposal.takeOver", {}, manager as any)).toThrow();
});

test("mentors see full names only for their own interns", async () => {
  const { staff, submitOne, c } = setup();
  await c("interns").updateOne({ _id: "INT-A001" }, { $set: { mentorId: "men" } });
  const id = await submitOne();
  const detail: any = await staff("agentProposal.get", { id }, mentor);
  expect(detail.people.map((person: any) => person.name)).toEqual(["Riya Sharma", "Arjun"]);
  expect(detail.links[0].host).toBe("example.com");
});

test("approving creates the project, then each task, as the approver with fixed request IDs", async () => {
  const { staff, submitOne, calls, settle, c } = setup();
  const id = await submitOne();
  expect(await staff("agentProposal.approve", { id }, manager)).toEqual({ id, status: "approving" });
  await settle();
  expect(calls.map(call => [call.method, call.actor, call.key])).toEqual([
    ["project.create", "mgr", stepKey(id, "project")], ["task.createMany", "mgr", stepKey(id, "task-0")], ["task.createMany", "mgr", stepKey(id, "task-1")],
  ]);
  expect(calls[0].params.project.team).toEqual(["A001", "A002"]);
  expect(calls[0].params.testMode).toBeUndefined();
  expect(calls[1].params).toMatchObject({ applicationIds: ["A001", "A002"], title: "Research parsers", required: true, reminderAfterDays: 1 });
  expect(calls.every(call => /^[A-Za-z0-9_-]{16,128}$/.test(call.key))).toBe(true);
  const row: any = await c("agent_proposals").findOne({ _id: id });
  expect(row.status).toBe("approved");
  expect(row.review).toMatchObject({ by: "mgr", byName: "Manu Manager", edited: false });
  expect(row.activeRef).toBeDefined();
  await fails(staff("agentProposal.approve", { id }, manager), "CONFLICT");
});

test("light edits change the name, dates, interns and tasks before approval", async () => {
  const { staff, submitOne, calls, settle } = setup();
  const id = await submitOne();
  await fails(staff("agentProposal.approve", { id, edits: { tasks: [{ index: 0, dueOn: addDays(today, 60) }] } }, manager), "INVALID_REQUEST");
  await fails(staff("agentProposal.approve", { id, edits: { tasks: [{ index: 0, include: false }, { index: 1, include: false }] } }, manager), "INVALID_REQUEST");
  await fails(staff("agentProposal.approve", { id, edits: { applicationIds: ["A004"] } }, manager), "CONFLICT");
  await staff("agentProposal.approve", { id, edits: { name: "Resume ranker", applicationIds: ["A003"], tasks: [{ index: 1, include: false }, { index: 0, title: "Research", dueOn: addDays(today, 5) }] } }, manager);
  await settle();
  expect(calls.map(call => call.method)).toEqual(["project.create", "task.createMany"]);
  expect(calls[0].params.project).toMatchObject({ name: "Resume ranker", team: ["A003"] });
  expect(calls[1].params).toMatchObject({ applicationIds: ["A003"], title: "Research", dueOn: addDays(today, 5) });
});

test("team proposals start the project empty, add it to the team, then give tasks to its members", async () => {
  const { staff, submitOne, calls, settle, c } = setup();
  const id = await submitOne({ applicationIds: undefined, teamId: "TEAM-1" });
  await staff("agentProposal.approve", { id }, manager);
  await settle();
  expect(calls.map(call => call.method)).toEqual(["project.create", "team.assignProject", "task.createMany", "task.createMany"]);
  expect(calls[0].params.project.team).toEqual([]);
  expect(calls[1].params).toEqual({ id: "TEAM-1", projectId: "PRJ-1" });
  expect(calls[2].params).toMatchObject({ applicationIds: ["A001", "A002"], teamId: "TEAM-1" });
  expect(((await c("agent_proposals").findOne({ _id: id })) as any).approval.members).toEqual(["A001", "A002"]);
  await fails(staff("agentProposal.approve", { id: await submitOne({ externalRef: "Z", title: "Another team idea", applicationIds: undefined, teamId: "TEAM-1" }), edits: { applicationIds: ["A003"] } }, manager), "INVALID_REQUEST");
});

test("a step that fails pauses the approval; retrying resumes without repeating finished steps", async () => {
  let failures = 1;
  const { staff, submitOne, calls, settle, c } = setup({ fail: (method, params) => method === "task.createMany" && params.title === "Build the ranking API" && failures-- > 0 ? new DomainError("SERVICE_UNAVAILABLE", "Database busy.") : null });
  const id = await submitOne();
  await staff("agentProposal.approve", { id }, manager);
  await settle();
  let row: any = await c("agent_proposals").findOne({ _id: id });
  expect(row.status).toBe("approving");
  expect(row.approval.error).toMatchObject({ step: "task-1", message: "Database busy." });
  expect(Object.keys(row.approval.taskResults)).toEqual(["0"]);
  await fails(staff("agentProposal.retry", { id }, manager2), "FORBIDDEN");
  await staff("agentProposal.retry", { id }, manager);
  await settle();
  row = await c("agent_proposals").findOne({ _id: id });
  expect(row.status).toBe("approved");
  expect(calls.filter(call => call.method === "project.create")).toHaveLength(1);
  expect(calls.filter(call => call.method === "task.createMany").map(call => call.key)).toEqual([stepKey(id, "task-0"), stepKey(id, "task-1"), stepKey(id, "task-1")]);
});

test("an admin takes over when the approver can't continue, reusing their saved steps instead of duplicating", async () => {
  const { staff, submitOne, calls, settle, c, accounts } = setup({ fail: (method, _params, list) => method === "task.createMany" && list.filter(call => call.method === "task.createMany").length === 1 ? new DomainError("SERVICE_UNAVAILABLE", "Down.") : null });
  const id = await submitOne();
  await staff("agentProposal.approve", { id }, manager);
  await settle();
  // The approver leaves, and the journal lost the project ID (a crash right after it was created).
  delete accounts.mgr;
  await c("agent_proposals").updateOne({ _id: id }, { $unset: { "approval.projectId": "" } });
  await staff("agentProposal.retry", { id }, manager);
  await settle();
  expect(((await c("agent_proposals").findOne({ _id: id })) as any).approval.error.message).toContain("can no longer approve");
  await fails(staff("agentProposal.release", { id }, admin), "CONFLICT");
  await staff("agentProposal.takeOver", { id }, admin);
  await settle();
  const row: any = await c("agent_proposals").findOne({ _id: id });
  expect(row.status).toBe("approved");
  expect(row.approval.projectId).toBe("PRJ-1");
  expect(calls.filter(call => call.method === "project.create")).toHaveLength(1);
  expect(calls.filter(call => call.method === "task.createMany").map(call => call.actor)).toEqual(["mgr", "admin", "admin"]);
  expect(row.review.by).toBe("mgr");
});

test("release returns a stuck approval with no project; finish-without closes one that has a project", async () => {
  const { staff, submitOne, settle, c } = setup({ fail: (method, params) => method === "project.create" && params.project.name.startsWith("Stuck") ? new DomainError("SERVICE_UNAVAILABLE", "Down.") : method === "task.createMany" && params.title === "Build the ranking API" ? new DomainError("CONFLICT", "An active internship is required.") : null });
  const stuck = await submitOne({ externalRef: "S-1", title: "Stuck project idea" });
  await staff("agentProposal.approve", { id: stuck }, manager);
  await settle();
  await fails(staff("agentProposal.release", { id: stuck }, manager), "FORBIDDEN");
  expect(await staff("agentProposal.release", { id: stuck }, admin)).toEqual({ id: stuck, status: "pending" });
  const partial = await submitOne();
  await staff("agentProposal.approve", { id: partial }, manager);
  await settle();
  expect((await staff("agentProposal.finishWithout", { id: partial }, admin)) as any).toEqual({ id: partial, status: "approved", skippedTasks: 1 });
  const row: any = await c("agent_proposals").findOne({ _id: partial });
  expect(row.approval.skippedTasks).toEqual([1]);
  expect(row.status).toBe("approved");
});

test("an approval whose interns left before it ran goes back to the queue with the reason", async () => {
  const { staff, submitOne, c, calls, held } = setup({ hold: true });
  const id = await submitOne();
  await staff("agentProposal.approve", { id }, manager);
  await c("interns").updateOne({ _id: "INT-A002" }, { $set: { status: "Dropped" } });
  for (const task of held) await task();
  const row: any = await c("agent_proposals").findOne({ _id: id });
  expect(row.status).toBe("pending");
  expect(row.lastError).toContain("no longer an active intern");
  expect(row.approval).toBeUndefined();
  expect(calls).toEqual([]);
});

test("rejecting needs a reason and frees the externalRef for a revised plan; agents withdraw only their pending ones", async () => {
  const { staff, submitOne, api } = setup();
  const id = await submitOne();
  await fails(staff("agentProposal.reject", { id, reason: "no" }, manager), "INVALID_REQUEST");
  expect(await staff("agentProposal.reject", { id, reason: "Too close to an existing project." }, manager)).toEqual({ id, status: "rejected" });
  const status: any = await api.listProposals(key, { refs: ["OLE-24"] });
  expect(status.items[0]).toMatchObject({ status: "rejected", reason: "Too close to an existing project." });
  const revised: any = await api.submit(key, [proposal({ title: "AI resume screener with bias checks" })]);
  expect(revised.results[0]).toMatchObject({ status: "accepted", revision: 2, existing: false });
  const otherKey = { ...key, programIds: ["business-development"] };
  await fails(api.withdraw(otherKey, revised.results[0].proposalId), "NOT_FOUND");
  expect(await api.withdraw(key, revised.results[0].proposalId)).toEqual({ id: revised.results[0].proposalId, status: "withdrawn" });
  await fails(api.withdraw(key, revised.results[0].proposalId), "CONFLICT");
});

test("upkeep expires undecided proposals and resumes approvals a restart interrupted", async () => {
  let now = new Date();
  const { c, api, calls } = setup();
  const service = createAgentProposals({ collection: c, execute: async (method: string, params: any) => { calls.push({ method }); return method === "project.create" ? { id: "PRJ-X" } : params.applicationIds.map((a: string) => ({ applicationId: a, teamTaskId: "TT" })); }, account: async () => manager, now: () => now, background: () => {} });
  const id = (((await api.submit(key, [proposal()])) as any).results[0].proposalId) as string;
  await service.execute("agentProposal.approve", { id }, manager);
  const old = ((await api.submit(key, [proposal({ externalRef: "OLD", title: "An idea nobody decided" })])) as any).results[0].proposalId;
  await c("agent_proposals").updateOne({ _id: old }, { $set: { expiresAt: new Date(now.getTime() - 1000) } });
  expect(await service.maintain()).toEqual({ expired: 1, resumed: 1 });
  expect(((await c("agent_proposals").findOne({ _id: id })) as any).status).toBe("approved");
  const expired: any = await c("agent_proposals").findOne({ _id: old });
  expect(expired.status).toBe("expired");
  expect(expired.activeRef).toBeUndefined();
  expect(expired.purgeAt).toBeInstanceOf(Date);
});
