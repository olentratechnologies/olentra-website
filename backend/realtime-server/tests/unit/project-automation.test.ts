import { expect, test } from "bun:test";
import { memoryDb } from "./memory-db";
import { createSkillCatalog } from "../../src/modules/project-library/skill-catalog";
import { createProjectLibrary } from "../../src/modules/project-library/library.service";
import { createAssignments, stepKey } from "../../src/modules/project-library/assignments.service";
import { createAutomation, nextSummaryAt } from "../../src/modules/project-library/automation.service";
import { addDays } from "../../src/modules/project-library/matching";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { authorizeStaff } from "../../src/modules/access/policy";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { DomainError } from "../../src/shared/errors";

const staffBase = { role: "company" as const, applicationId: null, sessionVersion: 1 };
const admin = { ...staffBase, id: "admin", staffRole: "admin", name: "Asha Admin", email: "asha@example.test" };
const manager = { ...staffBase, id: "mgr", staffRole: "manager", name: "Manu Manager", email: "manu@example.test", permissions: ["overview.read", "interns.read", "projects.read", "projects.manage", "teams.read", "tasks.read", "tasks.manage"] };
const lead = { ...manager, id: "lead", name: "Lena Lead", email: "lena@example.test" };
const mentor = { ...staffBase, id: "men", staffRole: "mentor", name: "Mo Mentor", email: "mo@example.test", permissions: ["interns.read", "projects.read", "tasks.read"] };
const viewer = { ...staffBase, id: "view", staffRole: "viewer", name: "Vee", email: "vee@example.test", permissions: ["projects.read"] };
const testAdmin = { ...admin, id: "tst", name: "Test Admin", email: "test-admin@example.test" };
const intern = { id: "acct", role: "intern" as const, name: "Intern", email: "i@example.test", applicationId: "A1", sessionVersion: 1 };
const today = civilToday();
const fails = async (promise: Promise<unknown>, code: string) => {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(DomainError); expect((error as DomainError).code).toBe(code); return (error as DomainError).message; }
  throw new Error(`expected ${code}`);
};
const project = (over: Record<string, unknown> = {}) => ({
  programIds: ["software-engineer"], title: "AI resume screener", summary: "Rank resumes against a job description, with reasons.", plan: "# Plan", category: "AI Product Studio",
  skills: { required: ["react", "node-js"], nice: ["docker"] }, level: "beginner", mode: "solo", schedules: ["full_time", "part_time"], durationDays: 21, maxPerBatch: 5,
  tasks: [{ title: "Research parsers", description: "Compare three parsers.", dayOffset: 5 }, { title: "Build the API", description: "Score resumes.", dayOffset: 18 }],
  ...over,
});

/** Six interns (as in project-library.test.ts): A4 is busy on P-busy, A5 is a test account, A6 is in another role. */
async function setup({ hold = false, clock }: { hold?: boolean; clock?: { now: Date } } = {}) {
  const db = memoryDb(), c = db.collection;
  const now = () => clock?.now ?? new Date();
  await c("programs").insertOne({ _id: "software-engineer", name: "Software Engineer Intern", status: "published" });
  await c("programs").insertOne({ _id: "business-development", name: "Business Development Intern", status: "published" });
  const people: [string, string, Record<string, unknown>][] = [
    ["A1", "Riya Sharma", { skills: ["React", "Node.js"] }], ["A2", "Arjun Rao", { skills: ["React"] }], ["A3", "Meera Iyer", { skills: ["Python"], schedule: "part_time" }],
    ["A4", "Kiran Das", { skills: ["React", "Node.js"] }], ["A5", "Test Intern", { skills: ["React", "Node.js"], test: true }], ["A6", "Sana Khan", { programId: "business-development", skills: ["Cold calling"] }],
  ];
  for (const [appId, name, extra] of people) {
    await c("applications").insertOne({ _id: appId, name, email: `${appId}@example.test`, programId: "software-engineer", status: "Joined", batch: "Batch 1", schedule: "full_time", ...extra });
    await c("interns").insertOne({ _id: `INT-${appId}`, applicationId: appId, batch: "Batch 1", status: "Active", startOn: addDays(today, -7), endOn: addDays(today, 60) });
  }
  await c("projects").insertOne({ _id: "P-busy", name: "Campus event bot", programId: "software-engineer", createdOn: today, team: ["A4"], status: "In progress" });
  const accounts: Record<string, any> = { admin, mgr: manager, lead, men: mentor, view: viewer, tst: testAdmin };
  for (const account of Object.values(accounts)) await c("accounts").insertOne({ _id: account.id, role: "company", staffRole: account.staffRole, name: account.name, email: account.email, ...(account.id === "tst" ? { testAccount: true } : {}) });

  const calls: any[] = [], queued: any[] = [], notices: any[] = [], keys: string[] = [];
  let n = 0;
  // Checks request IDs the way the real `transact` does (command-dispatcher.ts).
  const transact = async (key: string, _actor: any, _input: any, fn: any) => {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new DomainError("INVALID_REQUEST", "A valid idempotency key is required.");
    keys.push(key);
    return fn(undefined);
  };
  const execute = async (method: string, params: any, actor: any, requestKey: string) => {
    const saved = await c("commands").findOne({ _id: `${actor.id}:${requestKey}` });
    if (saved) return saved.result;
    calls.push({ method, params, actor: actor.id, key: requestKey });
    let result: any;
    if (method === "project.create") {
      const projectId = `PRJ-${calls.length}`;
      await c("projects").insertOne({ _id: projectId, name: params.project.name, team: params.project.team, programId: params.project.programId, dueOn: params.project.dueOn, createdOn: today, status: "In progress" });
      result = { id: projectId };
    } else if (method === "task.createMany") {
      result = params.applicationIds.map((applicationId: string, i: number) => ({ id: `TASK-${calls.length}-${i}`, applicationId, teamTaskId: `TT-${calls.length}` }));
      for (const row of result) await c("tasks").insertOne({ _id: row.id, projectId: params.projectId, applicationId: row.applicationId, title: params.title, dueOn: params.dueOn, status: "Todo" });
    }
    await c("commands").insertOne({ _id: `${actor.id}:${requestKey}`, result });
    return result;
  };
  const catalog = createSkillCatalog({ collection: c, now });
  await catalog.initialize();
  const library = createProjectLibrary({ collection: c, catalog, now });
  const pending: Promise<void>[] = [], held: (() => Promise<void>)[] = [];
  const account = async (userId: string) => accounts[userId] ?? null;
  const assignments = createAssignments({
    collection: c, execute, account, library, catalog, now, transact, enqueue: async payload => { queued.push(payload); },
    background: task => { if (hold) held.push(task); else pending.push(task()); },
  });
  const automation = createAutomation({ collection: c, transact, assignments, account, notice: async payload => { notices.push(payload); }, now });
  await assignments.initialize();
  await automation.initialize();
  const settle = async () => { while (pending.length) await pending.shift(); };
  const run = async (method: string, params: any, actor: any) => {
    if (actor?.role === "company") authorizeStaff(method, params, actor);
    const target = method.startsWith("library.") ? library : method.startsWith("automation.") ? automation : assignments;
    return target.execute(method, params, actor, `test-request-id-${String(++n).padStart(4, "0")}`) as Promise<any>;
  };
  const libraryItem = async (over: Record<string, unknown> = {}) => ((await run("library.save", { item: project(over) }, manager)) as any).id as string;
  return { db, c, calls, queued, notices, keys, accounts, assignments, automation, settle, held, run, libraryItem };
}

test("automation is off until an admin turns it on under someone who can assign projects", async () => {
  const { run, c } = await setup();
  expect(await run("automation.runNow", {}, admin)).toEqual({ status: "off" });
  const view: any = await run("automation.get", {}, viewer);
  expect(view).toMatchObject({ enabled: false, runAs: null, defaults: { mode: "auto", threshold: 75 }, summary: true, maxPerSweep: 50, canEdit: false, lastSweep: null });
  expect(view.roles.map((role: any) => role.id)).toEqual(["business-development", "software-engineer"]);
  await fails(run("automation.get", {}, intern), "FORBIDDEN");
  await fails(run("automation.save", { settings: { summary: false } }, manager), "FORBIDDEN");
  await fails(run("automation.runNow", {}, manager), "FORBIDDEN");
  await fails(run("automation.staffOptions", {}, manager), "FORBIDDEN");
  await fails(run("automation.save", { settings: { enabled: true } }, admin), "INVALID_REQUEST");
  await fails(run("automation.save", { settings: { defaults: { mode: "sometimes", threshold: 75 } } }, admin), "INVALID_REQUEST");
  await fails(run("automation.save", { settings: { defaults: { mode: "auto", threshold: 101 } } }, admin), "INVALID_REQUEST");
  await fails(run("automation.save", { settings: { roles: { "made-up": { mode: "off", threshold: 0 } } } }, admin), "INVALID_REQUEST");
  await fails(run("automation.save", { settings: { maxPerSweep: 0 } }, admin), "INVALID_REQUEST");
  // Mentors, viewers and test staff can't be the run-as account.
  expect(await fails(run("automation.save", { settings: { enabled: true, runAs: "men" } }, admin), "INVALID_REQUEST")).toContain("Mo Mentor can no longer assign projects.");
  await fails(run("automation.save", { settings: { enabled: true, runAs: "view" } }, admin), "INVALID_REQUEST");
  await fails(run("automation.save", { settings: { enabled: true, runAs: "tst" } }, admin), "INVALID_REQUEST");
  expect(((await run("automation.staffOptions", {}, admin)) as any).items.map((option: any) => option.id)).toEqual(["admin", "lead", "mgr"]);
  const saved: any = await run("automation.save", { settings: { enabled: true, runAs: "mgr", roles: { "business-development": { mode: "off", threshold: 0 } } } }, admin);
  expect(saved).toMatchObject({ enabled: true, runAs: { id: "mgr", name: "Manu Manager" }, canEdit: true });
  expect(saved.roles.find((role: any) => role.id === "business-development")).toMatchObject({ override: { mode: "off" }, effective: { mode: "off" } });
  expect(saved.roles.find((role: any) => role.id === "software-engineer")).toMatchObject({ override: null, effective: { mode: "auto", threshold: 75 } });
  expect(await c("staff_audit").findOne({ action: "automation.saved" })).toMatchObject({ actorId: "admin", detail: { enabled: true, runAs: "mgr", switched: "on" } });
  // Removing an override (null) falls back to the default.
  const reset: any = await run("automation.save", { settings: { roles: {} } }, admin);
  expect(reset.roles.every((role: any) => role.override === null)).toBe(true);
});

test("the sweep gives strong matches a project automatically and leaves weaker ones for staff", async () => {
  const { run, automation, settle, c, queued, libraryItem } = await setup();
  await libraryItem();
  await run("automation.save", { settings: { enabled: true, runAs: "mgr" } }, admin);
  // Riya matches both required skills (85); Arjun one (58) and Meera none: below 75. Sana's role has no project.
  expect(await automation.sweep("job")).toMatchObject({ status: "done", needWork: 4, assigned: 1, belowThreshold: 2, suggestOnly: 0, noMatch: 1, deferred: 0, paused: null });
  await settle();
  const [row]: any[] = await c("project_assignments").find({}).toArray();
  expect(row).toMatchObject({ source: "automatic", status: "assigned", target: { applicationIds: ["A1"] }, approval: { runAs: "mgr" }, score: 85 });
  // One quiet project email (not one per task), and the audit says it was automatic.
  expect(queued).toEqual([{ applicationId: "A1", status: "project-assigned", assignmentId: row._id, quiet: "1" }]);
  expect(await c("staff_audit").findOne({ action: "assignment.approved" })).toMatchObject({ actorId: "mgr", detail: { started: 1, automatic: true } });
  expect(((await run("automation.get", {}, viewer)) as any).lastSweep).toMatchObject({ trigger: "job", assigned: 1, belowThreshold: 2 });
  const history: any = await run("assignment.list", {}, viewer);
  expect(history.items[0]).toMatchObject({ automatic: true, status: "assigned" });

  // Riya now has unfinished work, so the next sweep leaves her alone.
  expect(await automation.sweep("job")).toMatchObject({ needWork: 3, assigned: 0 });
  // "all" assigns every eligible match; the limit per sweep leaves the rest for the next one.
  await run("automation.save", { settings: { roles: { "software-engineer": { mode: "all", threshold: 0 } }, maxPerSweep: 1 } }, admin);
  expect(await automation.sweep("job")).toMatchObject({ assigned: 1, deferred: 1 });
  await settle();
  // "suggest" only counts them for staff; "off" leaves the role out entirely.
  await run("automation.save", { settings: { roles: { "software-engineer": { mode: "suggest", threshold: 0 } } } }, admin);
  expect(await automation.sweep("job")).toMatchObject({ assigned: 0, suggestOnly: 1 });
  await run("automation.save", { settings: { roles: { "software-engineer": { mode: "off", threshold: 0 } } } }, admin);
  expect(await automation.sweep("job")).toMatchObject({ assigned: 0, suggestOnly: 0, off: 1 });
  expect(await c("project_assignments").countDocuments({ source: "automatic" })).toBe(2);
});

test("only interns who need work now are picked, and finishing every task frees them for the next project", async () => {
  const { assignments, c, run, libraryItem } = await setup();
  await libraryItem();
  const picked = async () => (await assignments.automaticPlan({ settingFor: () => ({ mode: "all", threshold: 0 }), max: 50 })).assign.map(entry => entry.applicationIds[0]).sort();
  // Not A4 (busy), A5 (test account) or A6 (no project for the role).
  expect(await picked()).toEqual(["A1", "A2", "A3"]);
  await c("interns").updateOne({ applicationId: "A1" }, { $set: { startOn: addDays(today, 3) } });
  await c("interns").updateOne({ applicationId: "A2" }, { $set: { "standing.excusedUntil": addDays(today, 2) } });
  await c("interns").updateOne({ applicationId: "A3" }, { $set: { "standing.level": 3 } });
  expect(await picked()).toEqual([]);
  await c("interns").updateOne({ applicationId: "A3" }, { $set: { "standing.level": 1, "standing.pauseRecommendedAt": new Date().toISOString() } });
  expect(await picked()).toEqual([]);
  // A4's project: busy while any of their tasks there isn't approved, free once all are.
  await c("tasks").insertOne({ _id: "T-busy", projectId: "P-busy", applicationId: "A4", status: "Submitted" });
  expect(await picked()).toEqual([]);
  await c("tasks").updateOne({ _id: "T-busy" }, { $set: { status: "Approved" } });
  expect(await picked()).toEqual(["A4"]);
  // Staff still see the joiner in the Assign tab, marked as not needing work yet.
  const seen: any = await run("assignment.suggest", { filter: "all" }, manager);
  expect(seen.items.find((row: any) => row.key === "A1")).toMatchObject({ needsWork: false });
  expect(seen.items.find((row: any) => row.key === "A4")).toMatchObject({ needsWork: true, hasActiveProject: false });
});

test("a run-as account that can no longer assign pauses automation and says why", async () => {
  const { run, automation, c, accounts, libraryItem } = await setup();
  await libraryItem();
  await run("automation.save", { settings: { enabled: true, runAs: "mgr" } }, admin);
  accounts.mgr = { ...manager, permissions: ["projects.read"] };
  expect(await automation.sweep("job")).toMatchObject({ status: "paused", assigned: 0, paused: "Manu Manager can no longer assign projects." });
  delete accounts.mgr;
  expect(await automation.sweep("job")).toMatchObject({ status: "paused" });
  expect(await c("project_assignments").countDocuments({})).toBe(0);
  expect(((await run("automation.get", {}, viewer)) as any).lastSweep.paused).toBe("Manu Manager can no longer assign projects.");
});

test("the job and Run now never sweep at the same time", async () => {
  const { run, automation, libraryItem } = await setup();
  await libraryItem();
  await run("automation.save", { settings: { enabled: true, runAs: "mgr" } }, admin);
  const outcomes: any[] = await Promise.all([automation.sweep("job"), run("automation.runNow", {}, admin)]);
  expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["busy", "done"]);
  // The lock is released afterwards.
  expect(await automation.sweep("job")).toMatchObject({ status: "done" });
});

test("an intern is given one project at a time; the email and notification come once it's ready", async () => {
  const { run, held, c, queued, keys, assignments, libraryItem } = await setup({ hold: true });
  const first = await libraryItem(), second = await libraryItem({ title: "Voice notes to tasks" });
  const started: any = await run("assignment.approve", { items: [{ libraryId: first, applicationIds: ["A1"] }] }, manager);
  expect(started.started).toBe(1);
  // A stale click (or the sweep) while the first is still being created can't add a second.
  expect(((await run("assignment.approve", { items: [{ libraryId: second, applicationIds: ["A1"] }] }, admin)) as any).results[0].reason).toBe("Already being given a project.");
  expect(queued).toEqual([]);
  for (const task of held.splice(0)) await task();
  const assignmentId = started.results[0].assignmentId;
  const row: any = await c("project_assignments").findOne({ _id: assignmentId });
  expect(row.status).toBe("assigned");
  expect(await c("assignment_claims").findOne({ _id: "intern:A1" })).toBeNull();
  expect(keys).toContain(stepKey(assignmentId, "finish"));
  // A manual assignment's email isn't quiet.
  expect(queued).toEqual([{ applicationId: "A1", status: "project-assigned", assignmentId }]);
  expect(await c("notifications").findOne({ applicationId: "A1" })).toMatchObject({ recipientRole: "intern", title: "You have a new project", href: `/intern/portal/projects/${row.approval.projectId}` });
  // The email lists the intern's tasks, and is dropped once they've left the project.
  expect(await assignments.deliveryCheck("A1", assignmentId)).toMatchObject({ id: row.approval.projectId, name: "AI resume screener", startOn: today, tasks: [{ title: "Research parsers", dueOn: addDays(today, 5) }, { title: "Build the API", dueOn: addDays(today, 18) }] });
  await c("projects").updateOne({ _id: row.approval.projectId }, { $set: { team: [] } });
  expect(await assignments.deliveryCheck("A1", assignmentId)).toBeNull();
  // Once it's created, staff may deliberately give a second project.
  expect(((await run("assignment.approve", { items: [{ libraryId: second, applicationIds: ["A1"] }] }, admin)) as any).started).toBe(1);
});

/** Days from today (IST) to the next weekday or Saturday, at 08:30 or 10:30 IST. */
const istWeekday = (date: Date) => new Date(date.getTime() + 330 * 60_000).getUTCDay();
const at = (offset: number, utc: string) => new Date(`${addDays(new Date().toISOString().slice(0, 10), offset)}T${utc}:00Z`);
const firstOffset = (wanted: (weekday: number) => boolean) => [0, 1, 2, 3, 4, 5, 6].find(offset => wanted(istWeekday(at(offset, "05:00"))))!;

test("staff get one summary per working day after 10:00 IST, even while automation is off", async () => {
  const workday = firstOffset(day => day >= 1 && day <= 5), saturday = firstOffset(day => day === 6);
  const clock = { now: at(workday, "03:00") };
  const { automation, notices, c, libraryItem } = await setup({ clock });
  await libraryItem();
  await c("project_library").insertOne({ _id: "LIB-pending", status: "pending", scope: "real", title: "Waiting" });
  expect(await automation.summary()).toBeNull(); // 08:30 IST
  clock.now = at(workday, "05:00"); // 10:30 IST
  expect(await automation.summary()).toEqual({ sent: 3 });
  // Admins and staff who can manage projects and tasks; not mentors, viewers or test staff.
  expect(notices.map(notice => notice.to).sort()).toEqual(["asha@example.test", "lena@example.test", "manu@example.test"]);
  const items = notices[0].items.split("\n");
  expect(items).toContain("3 interns without work need your decision in the Assign tab.");
  expect(items.some((line: string) => line.startsWith("1 intern without work has no suitable library project"))).toBe(true);
  expect(items).toContain("1 library project waiting for review.");
  expect(notices[0]).toMatchObject({ ctaPath: "/intern/dashboard/project-library", quiet: "1" });
  expect(notices[0].intro).toContain("automatic assignment is off");
  expect(await automation.summary()).toBeNull(); // once a day
  expect(nextSummaryAt(clock.now, (await c("settings").findOne({ _id: "projectLibrary" })).lastSummaryDay) > clock.now.toISOString()).toBe(true);
  clock.now = at(saturday, "05:00");
  expect(await automation.summary()).toBeNull();
});

test("the summary is skipped when there's nothing to say", async () => {
  const workday = firstOffset(day => day >= 1 && day <= 5);
  const { automation, notices, c } = await setup({ clock: { now: at(workday, "05:00") } });
  for (const id of ["A1", "A2", "A3", "A6"]) await c("interns").updateOne({ applicationId: id }, { $set: { status: "Completed" } });
  expect(await automation.summary()).toEqual({ sent: 0 });
  expect(notices).toEqual([]);
});

test("tasks a library run creates send no per-task emails or notifications; every other task still does", async () => {
  const db = memoryDb(), c = db.collection, queued: any[] = [];
  await c("applications").insertOne({ _id: "A1", name: "Riya Sharma", email: "a1@example.test", program: "Software Engineer Intern" });
  await c("interns").insertOne({ _id: "INT-A1", applicationId: "A1", status: "Active" });
  await c("projects").insertOne({ _id: "P1", name: "AI resume screener", team: ["A1"], assignmentId: "ASG-1" });
  await c("project_assignments").insertOne({ _id: "ASG-1", status: "approving", approval: { runAs: "mgr" } });
  const lifecycle = createLifecycle({ collection: c, transact: (async (_k: string, _a: unknown, _i: unknown, fn: any) => fn({})) as any, outbox: { enqueue: async (type: string, payload: any) => { queued.push({ type, payload }); }, enqueueMany: async (items: any[]) => { queued.push(...items); } } as any });
  const task = (title: string) => ({ projectId: "P1", applicationIds: ["A1"], title, description: "Do it.", dueOn: "2030-01-10", notify: true, quiet: false });
  const taskEmails = () => queued.filter(row => row.type === "taskAssigned").length;
  await lifecycle.execute("task.createMany", task("One"), manager, "test-request-id-0001");
  expect(taskEmails()).toBe(0);
  expect(await c("notifications").countDocuments({})).toBe(0);
  expect(await c("events").countDocuments({ type: "task.createMany" })).toBe(1);
  // Someone else adding a task to the same project gets the normal email and notification.
  await lifecycle.execute("task.createMany", task("Two"), admin, "test-request-id-0002");
  expect(taskEmails()).toBe(1);
  // So does the run-as account once the assignment has finished.
  await c("project_assignments").updateOne({ _id: "ASG-1" }, { $set: { status: "assigned" } });
  await lifecycle.execute("task.createMany", task("Three"), manager, "test-request-id-0003");
  expect(taskEmails()).toBe(2);
  expect(await c("notifications").countDocuments({})).toBe(2);
});
