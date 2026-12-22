import { expect, test } from "bun:test";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { PROJECT_EMAIL_DELAY_MS } from "../../src/modules/lifecycle/project-emails";
import { createOutbox } from "../../src/modules/outbox/outbox";
import { isTaskReminderTime, runReminders, taskDeadlineStage } from "../../src/modules/reminders/reminders";
import { deadlineEmail } from "../../src/modules/reminders/task-deadlines";
import { createTeams } from "../../src/modules/teams/teams.service";
import { memoryDb } from "./memory-db";

const admin = { id: "admin", role: "company" as const, staffRole: "admin", name: "Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const transact = async (_k: any, _a: any, _i: any, fn: any) => fn({} as any);

function setup() {
  const db = memoryDb();
  for (const id of ["A001", "A002"]) {
    void db.collection("applications").insertOne({ _id: id, name: `Intern ${id}`, email: `${id}@example.test`, program: "Software Engineer" });
    void db.collection("interns").insertOne({ _id: `INT-${id}`, applicationId: id, status: "Active", revision: 1 });
  }
  void db.collection("projects").insertOne({ _id: "P1", name: "Orchestrator", status: "In progress", team: [], links: [] });
  const outbox = createOutbox(db.collection("outbox"));
  const lifecycle = createLifecycle({ collection: db.collection, transact, outbox });
  const teams = createTeams({ collection: db.collection, transact, enqueueEmail: (payload, session, delayMs) => outbox.enqueue("applicantStatus", payload, session, delayMs) });
  let n = 0;
  const run = (method: string, params: any) => lifecycle.execute(method, params, admin, `project-email-key-${++n}`) as Promise<any>;
  const mail = (type: string) => [...db.rows("outbox").values()].filter(row => row.type === type);
  const task = (applicationIds: string[], title: string) => run("task.createMany", { projectId: "P1", applicationIds, title, description: "Do it well", dueOn: "2030-01-10" });
  return { db, run, teams, mail, task };
}

test("assigning an intern queues one held-back project email, and their first tasks add none", async () => {
  const { db, run, mail, task } = setup();
  await run("project.assign", { projectId: "P1", applicationId: "A001" });
  const [email] = mail("applicantStatus");
  expect(mail("applicantStatus")).toHaveLength(1);
  expect(email.payload).toMatchObject({ status: "project-assigned", projectId: "P1", applicationId: "A001" });
  expect(email.nextAttemptAt.getTime() - email.createdAt.getTime()).toBe(PROJECT_EMAIL_DELAY_MS);
  await task(["A001"], "First");
  await run("task.create", { projectId: "P1", applicationId: "A001", title: "Second", description: "Do it well", dueOn: "2030-01-11" });
  expect(mail("taskAssigned")).toHaveLength(0);
  // The portal notifications still arrive.
  expect([...db.rows("notifications").values()].filter(row => row.title === "A new task is ready")).toHaveLength(2);
  // Once it has gone out, later tasks are emailed as before.
  await db.collection("outbox").updateOne({ _id: email._id }, { $set: { status: "sent" } });
  await task(["A001"], "Later");
  expect(mail("taskAssigned")).toHaveLength(1);
});

test("a task is still emailed to interns whose project email isn't waiting", async () => {
  const { db, run, mail, task } = setup();
  await db.collection("projects").updateOne({ _id: "P1" }, { $set: { team: ["A002"] } });
  await run("project.assign", { projectId: "P1", applicationId: "A001" });
  await task(["A001", "A002"], "Shared");
  expect(mail("taskAssigned").map(row => row.payload.applicationId)).toEqual(["A002"]);
});

test("a team put on a project gets one email each; a running library assignment sends its own", async () => {
  const { db, teams, mail } = setup();
  const { ids: [id] }: any = await teams.execute("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] }, admin, "team-key-1");
  await teams.execute("team.assignProject", { id, projectId: "P1" }, admin, "team-key-2");
  expect(mail("applicantStatus").map(row => row.payload.applicationId).sort()).toEqual(["A001", "A002"]);
  await db.collection("project_assignments").insertOne({ _id: "ASG-1", status: "approving", approval: { runAs: "admin" } });
  await db.collection("projects").insertOne({ _id: "P2", name: "Library", status: "In progress", team: [], links: [], assignmentId: "ASG-1" });
  await teams.execute("team.assignProject", { id, projectId: "P2" }, admin, "team-key-3");
  expect(mail("applicantStatus")).toHaveLength(2);
});

test("creating a project with interns emails them, except from a running library assignment", async () => {
  const { db, mail } = setup();
  const lifecycle = createLifecycle({ collection: db.collection, transact, outbox: createOutbox(db.collection("outbox")) });
  await db.collection("internship_programs").insertOne({ _id: "software-engineer", name: "Software Engineer" });
  await db.collection("programs").insertOne({ _id: "software-engineer", name: "Software Engineer" });
  await db.collection("project_assignments").insertOne({ _id: "ASG-9", status: "approving", approval: { runAs: "admin" } });
  const project = { name: "New one", description: "A project", programId: "software-engineer", team: ["A001"], dueOn: "2030-02-01" };
  await lifecycle.execute("project.create", { project }, admin, "asg-ASG-9-project");
  expect(mail("applicantStatus")).toHaveLength(0);
  await lifecycle.execute("project.create", { project }, admin, "made-by-hand-key-1");
  expect(mail("applicantStatus")).toHaveLength(1);
});

test("a project keeps the batch it was made in, takes its interns' batch otherwise, and can be moved", async () => {
  const { db } = setup();
  const lifecycle = createLifecycle({ collection: db.collection, transact, outbox: createOutbox(db.collection("outbox")) });
  await db.collection("programs").insertOne({ _id: "software-engineer", name: "Software Engineer" });
  await db.collection("settings").insertOne({ _id: "program", defaultBatch: "Batch 2", batches: [{ name: "Batch 3" }] });
  const project = { name: "New one", description: "A project", programId: "software-engineer", team: [], dueOn: "2030-02-01" };
  const make = (extra: Record<string, unknown>, key: string): Promise<any> => lifecycle.execute("project.create", { project: { ...project, ...extra } }, admin, key);
  const made = await make({ batch: "Batch 2" }, "batch-key-1");
  expect(made.batch).toBe("Batch 2");
  expect((await make({}, "batch-key-2")).batch).toBeUndefined();
  const intern: any = await db.collection("interns").findOne({ applicationId: "A001" });
  expect((await make({ team: ["A001"] }, "batch-key-3")).batch).toBe(intern.batch);
  await expect(make({ batch: "Batch 99" }, "batch-key-4")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect((await lifecycle.execute("project.update", { id: made.id, patch: { batch: "Batch 3" } }, admin, "batch-key-5") as any).batch).toBe("Batch 3");
  await expect(lifecycle.execute("project.update", { id: made.id, patch: { batch: "Nope" } }, admin, "batch-key-6")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("deadline reminders: the day before, once when overdue, and not for old, new or finished tasks", () => {
  const now = new Date("2030-01-15T05:00:00Z"); // 10:30 IST
  const task = { status: "Todo", dueOn: "2030-01-16", createdOn: "2030-01-10T05:00:00Z" };
  expect(taskDeadlineStage(task, now)).toBe("due-soon");
  expect(taskDeadlineStage({ ...task, dueSoonReminderFor: "2030-01-16" }, now)).toBeNull();
  expect(taskDeadlineStage({ ...task, dueSoonReminderFor: "2030-01-12" }, now)).toBe("due-soon");
  expect(taskDeadlineStage({ ...task, createdOn: "2030-01-15T03:00:00Z" }, now)).toBeNull();
  expect(taskDeadlineStage({ ...task, dueOn: "2030-01-17" }, now)).toBeNull();
  expect(taskDeadlineStage({ ...task, dueOn: "2030-01-14" }, now)).toBe("overdue");
  expect(taskDeadlineStage({ ...task, dueOn: "2030-01-14", overdueReminderFor: "2030-01-14" }, now)).toBeNull();
  expect(taskDeadlineStage({ ...task, dueOn: "2030-01-12" }, now)).toBeNull();
  expect(taskDeadlineStage({ ...task, status: "Under review" }, now)).toBeNull();
  expect(isTaskReminderTime(new Date("2030-01-15T03:29:00Z"))).toBe(false);
  expect(isTaskReminderTime(new Date("2030-01-15T03:30:00Z"))).toBe(true);
});

test("the reminder run sends each active intern one email for all their deadlines, once", async () => {
  const { db, mail } = setup();
  await db.collection("projects").updateOne({ _id: "P1" }, { $set: { team: ["A001", "A002"] } });
  await db.collection("projects").insertOne({ _id: "P2", name: "Second", status: "In progress", team: ["A001"] });
  await db.collection("interns").updateOne({ _id: "INT-A002" }, { $set: { status: "Paused" } });
  const task = (_id: string, applicationId: string, projectId: string, dueOn: string) => db.collection("tasks").insertOne({ _id, projectId, applicationId, title: `Task ${_id}`, status: "In progress", dueOn, createdOn: "2030-01-10T05:00:00Z" });
  await task("t1", "A001", "P1", "2030-01-16"); await task("t2", "A001", "P1", "2030-01-14"); await task("t3", "A001", "P2", "2030-01-14"); await task("t4", "A002", "P1", "2030-01-16");
  // The in-memory cursor has no async iterator, which the driver's has.
  const collection = (name: string) => {
    const c = db.collection(name);
    return name === "tasks" ? { ...c, find: (filter: any) => ({ async *[Symbol.asyncIterator]() { yield* await c.find(filter).toArray(); } }) } : c;
  };
  const outbox = createOutbox(db.collection("outbox"));
  for (let i = 0; i < 2; i++) await runReminders({ collection: collection as any, outbox, transact, now: new Date("2030-01-15T05:00:00Z") });
  expect(mail("taskReminder")).toHaveLength(1);
  const { payload } = mail("taskReminder")[0];
  expect(payload).toMatchObject({ applicationId: "A001", mode: "deadlines" });
  const notices = [...db.rows("notifications").values()];
  expect(notices.map(row => row.title)).toEqual(["2 tasks overdue, 1 due soon"]);

  const email = await deadlineEmail(db.collection, "A001", payload);
  expect(email).toMatchObject({ to: "A001@example.test", subject: "2 tasks overdue, 1 due soon", ctaPath: "/intern/portal/projects" });
  expect(email!.items).toEqual(["Overdue: Task t2 (Orchestrator), due 2030-01-14", "Overdue: Task t3 (Second), due 2030-01-14", "Due soon: Task t1 (Orchestrator), due 2030-01-16"]);
  // Anything handed in or moved before it is sent is left out; with nothing left, nothing is sent.
  await db.collection("tasks").updateOne({ _id: "t2" }, { $set: { status: "Under review" } });
  await db.collection("tasks").updateOne({ _id: "t1" }, { $set: { dueOn: "2030-02-01" } });
  expect(await deadlineEmail(db.collection, "A001", payload)).toMatchObject({ subject: "Task overdue: Task t3", ctaPath: "/intern/portal/projects/P2" });
  await db.collection("tasks").updateOne({ _id: "t3" }, { $set: { status: "Approved" } });
  expect(await deadlineEmail(db.collection, "A001", payload)).toBeNull();
});
