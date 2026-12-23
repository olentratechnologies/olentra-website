import { expect, test } from "bun:test";
import { authorizeStaff } from "../../src/modules/access/policy";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { backfillProjectWork } from "../../src/modules/lifecycle/project-work";
import { reviewEmail } from "../../src/modules/lifecycle/review-email";
import { createOutbox } from "../../src/modules/outbox/outbox";
import { runReminders, taskDeadlineStage } from "../../src/modules/reminders/reminders";
import { deadlineEmail } from "../../src/modules/reminders/task-deadlines";
import { createInternshipQueries } from "../../src/modules/queries/query.service";
import { createTeams } from "../../src/modules/teams/teams.service";
import { DEFAULT_POLICY, evaluateIntern } from "../../src/modules/warnings/policy";
import { memoryDb } from "./memory-db";

const staff = (staffRole: string, permissions?: string[]) => ({ id: staffRole, role: "company" as const, staffRole, name: "Staff", email: "s@example.test", applicationId: null, sessionVersion: 1, ...(permissions ? { permissions } : {}) }) as any;
const admin = staff("admin");
const intern = (applicationId: string) => ({ id: `U-${applicationId}`, role: "intern" as const, name: applicationId, email: `${applicationId}@example.test`, applicationId, sessionVersion: 1 }) as any;
const transact = async (_k: any, _a: any, _i: any, fn: any) => fn({} as any);
const istDay = (days: number) => new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const LINK = "https://github.com/example/app";

function setup() {
  const db = memoryDb();
  for (const id of ["A1", "A2", "A3"]) {
    void db.collection("applications").insertOne({ _id: id, name: `Intern ${id}`, email: `${id}@example.test`, program: "Software Engineer" });
    void db.collection("interns").insertOne({ _id: `INT-${id}`, applicationId: id, status: "Active", revision: 1 });
  }
  void db.collection("programs").insertOne({ _id: "swe", name: "Software Engineer" });
  const outbox = createOutbox(db.collection("outbox"));
  const lifecycle = createLifecycle({ collection: db.collection, transact, outbox });
  const teams = createTeams({ collection: db.collection, transact, enqueueEmail: (payload, session) => outbox.enqueue("applicantStatus", payload, session) });
  let n = 0;
  const run = (method: string, params: any, actor: any = admin) => lifecycle.execute(method, params, actor, `project-work-key-${++n}`) as Promise<any>;
  const team = (method: string, params: any) => teams.execute(method, params, admin, `project-work-team-${++n}`) as Promise<any>;
  const create = (extra: any = {}) => run("project.create", { project: { name: "Supermarket", description: "Build a shop", programId: "swe", dueOn: istDay(5), team: ["A1", "A2"], ...extra } });
  const rows = (name: string) => [...db.rows(name).values()] as any[];
  const work = (applicationId?: string) => rows("tasks").filter(row => row.kind === "project" && (!applicationId || row.applicationId === applicationId));
  const submit = (applicationId: string, extra: any = {}) => run("submission.create", { taskId: work(applicationId)[0]._id, url: LINK, ...extra }, intern(applicationId));
  return { db, run, team, create, rows, work, submit, outbox };
}

test("a project with no tasks can be submitted, revised and approved", async () => {
  const { create, run, rows, work, submit } = setup();
  const project = await create();
  expect(project.handIn).toBe("project");
  expect(work()).toHaveLength(2);
  expect(work("A1")[0]).toMatchObject({ title: "Submit project: Supermarket", dueOn: istDay(5), required: true, status: "Todo", submissionVersion: 0 });

  const first = await submit("A1", { notes: "Done", links: [{ label: "Live site", url: "https://shop.example.test" }, { url: LINK }, { url: "" }] });
  // The main link isn't repeated, and an empty row is ignored.
  expect(first).toMatchObject({ version: 1, status: "Submitted", url: LINK, links: [{ label: "Live site", url: "https://shop.example.test" }] });
  expect(work("A1")[0].status).toBe("Under review");
  expect(work("A2")[0].status).toBe("Todo");
  // A second tab or a double click can't submit it again.
  await expect(submit("A1")).rejects.toThrow("already submitted");
  expect(rows("notifications").at(-1)).toMatchObject({ recipientRole: "company", title: "A project is ready to review", href: `/intern/dashboard/projects/${project.id}?tab=tasks` });

  await run("submission.review", { id: first.id, decision: "Changes requested", feedback: "Add a cart" });
  expect(rows("notifications").at(-1)).toMatchObject({ recipientRole: "intern", title: "Your project was reviewed", href: `/intern/portal/projects/${project.id}` });
  const second = await submit("A1", { notes: "Cart added" });
  expect(second.version).toBe(2);
  await run("submission.review", { id: second.id, decision: "Approved" });
  expect(work("A1")[0].status).toBe("Approved");
  await expect(submit("A1", { replace: true })).rejects.toThrow("already submitted or approved");
});

test("work under review can be replaced, and the older version can't be reviewed", async () => {
  const { create, run, rows, work, submit } = setup();
  await create();
  const first = await submit("A1", { url: "https://wrong.example.test" });
  const second = await submit("A1", { replace: true });
  expect(rows("submissions").map(row => [row.version, row.status])).toEqual([[1, "Replaced"], [2, "Submitted"]]);
  await expect(run("submission.review", { id: first.id, decision: "Approved" })).rejects.toThrow("newer version");
  await run("submission.review", { id: second.id, decision: "Changes requested", feedback: "Nearly" });
  // Someone else's work stays out of reach, and links must be web links.
  await expect(run("submission.create", { taskId: work("A1")[0]._id, url: LINK }, intern("A2"))).rejects.toThrow("another account");
  await expect(submit("A1", { links: [{ url: "javascript:alert(1)" }] })).rejects.toThrow("http or https");
  await expect(submit("A1", { links: Array.from({ length: 6 }, (_, i) => ({ url: `https://x${i}.example.test` })) })).rejects.toThrow("up to 6 links");
  await expect(submit("A1", { url: "" })).rejects.toThrow("Add submission notes");
  // A link added only in the extra rows becomes the main one.
  expect(await submit("A1", { url: "", links: [{ url: LINK }] })).toMatchObject({ url: LINK });
});

test("submissions follow who is on the project", async () => {
  const { db, create, run, team, work, submit } = setup();
  const project = await create({ team: ["A1"] });
  await run("project.assign", { projectId: project.id, applicationId: "A2" });
  expect(work().map(row => row.applicationId)).toEqual(["A1", "A2"]);
  // Nothing submitted: they leave freely, even by someone who can't manage tasks, and nothing counts as deleted.
  const lead = staff("lead", ["projects.read", "projects.manage", "interns.read"]);
  expect(await run("project.removeMember", { projectId: project.id, applicationId: "A2" }, lead)).toMatchObject({ deletedTasks: 0, keptTasks: 0 });
  expect(work("A2")).toHaveLength(0);
  // Submitted work asks for the same care as a task.
  await submit("A1");
  await expect(run("project.removeMember", { projectId: project.id, applicationId: "A1" }, lead)).rejects.toThrow("permission to manage tasks");
  await expect(run("project.update", { id: project.id, patch: { team: [] } })).rejects.toThrow("Finish this intern's tasks");

  // A team brings its members, and can leave again while nothing is submitted.
  const { ids: [id] } = await team("team.create", { name: "Orion", batch: "Batch 1", members: ["A2", "A3"] });
  await team("team.assignProject", { id, projectId: project.id });
  expect(work().map(row => row.applicationId).sort()).toEqual(["A1", "A2", "A3"]);
  await team("team.unassignProject", { id, projectId: project.id });
  expect(work().map(row => row.applicationId)).toEqual(["A1"]);
  expect((await db.collection("projects").findOne({ _id: project.id })).team).toEqual(["A1"]);
});

test("name, due date and extensions follow the project", async () => {
  const { create, run, work, submit } = setup();
  const project = await create();
  const update = (patch: any) => run("project.update", { id: project.id, patch });
  await run("task.update", { id: work("A2")[0]._id, patch: { dueOn: istDay(9) } });
  await update({ name: "Super market", dueOn: istDay(7) });
  expect(work("A1")[0]).toMatchObject({ title: "Submit project: Super market", dueOn: istDay(7) });
  expect(work("A2")[0].dueOn).toBe(istDay(9));
  await update({ dueOn: istDay(12) });
  expect(work("A2")[0].dueOn).toBe(istDay(12));
  await expect(run("task.update", { id: work("A1")[0]._id, patch: { dueOn: istDay(3) } })).rejects.toThrow("later date");
  await expect(run("task.update", { id: work("A1")[0]._id, patch: { title: "Mine" } })).rejects.toThrow("Change this on the project");
  await expect(run("task.delete", { id: work("A1")[0]._id })).rejects.toThrow("change how interns submit");
  await expect(run("task.start", { taskId: work("A1")[0]._id }, intern("A1"))).rejects.toThrow("nothing to start");
  await update({ handInRequired: false });
  expect(work("A1")[0].required).toBe(false);

  const { id } = await submit("A1");
  await expect(update({ handIn: "tasks" })).rejects.toThrow("1 intern has already submitted");
  await run("submission.review", { id, decision: "Approved" });
  await update({ name: "Renamed", dueOn: istDay(20) });
  // Approved work stays as it was.
  expect(work("A1")[0]).toMatchObject({ title: "Submit project: Super market", dueOn: istDay(12) });
  expect(work("A2")[0].title).toBe("Submit project: Renamed");
});

test("staff can switch how a project is submitted while nobody has submitted", async () => {
  const { create, run, work } = setup();
  const project = await create({ handIn: "tasks" });
  expect(work()).toHaveLength(0);
  await run("project.update", { id: project.id, patch: { handIn: "project" } });
  expect(work()).toHaveLength(2);
  await run("project.update", { id: project.id, patch: { handIn: "tasks" } });
  expect(work()).toHaveLength(0);
  await expect(run("project.update", { id: project.id, patch: { handIn: "both" } })).rejects.toThrow("how interns submit");
});

test("late work is accepted and marked, and completing an internship names what is missing", async () => {
  const { create, run, work, submit } = setup();
  await create({ dueOn: istDay(-1) });
  await expect(run("intern.update", { id: "INT-A1", patch: { status: "Completed" } })).rejects.toThrow("“Submit project: Supermarket”");
  const { id, late } = await submit("A1");
  expect(late).toBe(true);
  expect(work("A1")[0].submittedLate).toBe(true);
  await run("submission.review", { id, decision: "Approved" });
  expect(await run("intern.update", { id: "INT-A1", patch: { status: "Completed" } })).toMatchObject({ status: "Completed" });
});

test("coming back to an internship opens the project, and a finished intern never gains a required one", async () => {
  const { db, create, run, work } = setup();
  await db.collection("interns").updateOne({ _id: "INT-A2" }, { $set: { status: "Dropped" } });
  const project = await create({ team: ["A1"], handInRequired: false });
  await db.collection("projects").updateOne({ _id: project.id }, { $set: { team: ["A1", "A2"] } });
  await run("intern.update", { id: "INT-A2", patch: { status: "Active" } });
  expect(work("A2")).toHaveLength(1);
  await run("intern.update", { id: "INT-A1", patch: { status: "Completed" } });
  await run("project.update", { id: project.id, patch: { handInRequired: true } });
  expect([work("A1")[0].required, work("A2")[0].required]).toEqual([false, true]);
});

test("older projects are set up once, silently, and never for finished interns", async () => {
  const { db, rows, work } = setup();
  const add = (id: string, extra: any = {}) => db.collection("projects").insertOne({ _id: id, name: id, status: "In progress", team: ["A1", "A2"], dueOn: istDay(3), ...extra });
  await add("PRJ-empty"); await add("PRJ-tasks"); await add("PRJ-done", { status: "Completed" }); await add("PRJ-chosen", { handIn: "tasks" });
  await db.collection("tasks").insertOne({ _id: "T1", projectId: "PRJ-tasks", applicationId: "A1", status: "Todo" });
  await db.collection("interns").updateOne({ _id: "INT-A2" }, { $set: { status: "Completed" } });
  expect(await backfillProjectWork(db.collection, transact as any)).toEqual({ checked: 3, opened: 1 });
  expect(Object.fromEntries(rows("projects").map(row => [row._id, row.handIn]))).toEqual({ "PRJ-empty": "project", "PRJ-tasks": "tasks", "PRJ-done": "tasks", "PRJ-chosen": "tasks" });
  expect(work().map(row => [row.projectId, row.applicationId])).toEqual([["PRJ-empty", "A1"]]);
  expect(await backfillProjectWork(db.collection, transact as any)).toEqual({ checked: 0, opened: 0 });
  expect(work()).toHaveLength(1);
  expect([...rows("outbox"), ...rows("notifications")]).toHaveLength(0);
});

test("interns are emailed about each review, unless it no longer applies", async () => {
  const { db, create, run, rows, submit } = setup();
  const project = await create();
  const first = await submit("A1");
  await run("submission.review", { id: first.id, decision: "Changes requested", feedback: "Add a cart" });
  expect(rows("outbox").filter(row => row.type === "workReviewed").map(row => row.payload)).toEqual([{ submissionId: first.id, applicationId: "A1" }]);
  const email = await reviewEmail(db.collection, "A1", first.id);
  expect(email).toMatchObject({ to: "A1@example.test", subject: "Changes requested: Supermarket", ctaPath: `/intern/portal/projects/${project.id}` });
  expect(email!.items).toContain("Feedback: Add a cart");
  const second = await submit("A1");
  expect(await reviewEmail(db.collection, "A1", first.id)).toBeNull();
  await run("submission.review", { id: second.id, decision: "Approved" });
  expect((await reviewEmail(db.collection, "A1", second.id))!.intro).toContain("We've approved your project Supermarket");
  expect(await reviewEmail(db.collection, "A2", second.id)).toBeNull();
});

test("the due reminder names the project and how to submit it", async () => {
  const { db, create, rows, outbox } = setup();
  await create({ team: ["A1"], dueOn: "2030-01-10" });
  for (const row of rows("tasks")) await db.collection("tasks").updateOne({ _id: row._id }, { $set: { createdOn: "2030-01-01T06:00:00.000Z" } });
  await runReminders({ collection: db.collection, outbox, transact: transact as any, now: new Date("2030-01-09T06:00:00Z") });
  expect(rows("notifications").at(-1).title).toBe("Project due soon: Supermarket");
  const queued = rows("outbox").find(row => row.type === "taskReminder");
  const email = await deadlineEmail(db.collection, "A1", queued.payload);
  expect(email).toMatchObject({ subject: "Project due soon: Supermarket", items: ["Due soon: the whole project Supermarket, due 2030-01-10"] });
  expect(email!.intro).toContain("choose Submit project");
});

test("a project never counts as not started, but does count as overdue", () => {
  const base = { applicationId: "A1", startOn: "2029-12-01", level: 0, lastWarningAt: null, resumedAt: null, pauseRecommendedAt: null, excusedUntil: null, lastActivityAt: "2030-01-15T06:00:00.000Z", checkinWeeks: [], warnedWeeks: [], absences: [] };
  const only = { ...DEFAULT_POLICY, rules: { notStarted: true, noActivity: false, overdue: true, changesPending: true, checkins: false, meetings: false } };
  const whole = { id: "W", title: "Submit project: Supermarket", projectId: "P", status: "Todo", createdOn: "2030-01-01T06:00:00.000Z", dueOn: "2030-01-12", wholeProject: true };
  const at = (day: string, tasks: any[]) => evaluateIntern({ ...base, tasks } as any, only, new Date(`${day}T06:00:00Z`)).reasons.map(reason => reason.code);
  expect(at("2030-01-11", [whole])).toEqual([]);
  expect(at("2030-01-16", [whole])).toEqual(["overdue"]);
  // Given after its due date: the days start when they could first submit it.
  const lateStart = { ...whole, createdOn: "2030-01-16T06:00:00.000Z" };
  expect([at("2030-01-16", [lateStart]), at("2030-01-18", [lateStart])]).toEqual([[], ["overdue"]]);
  const stage = (day: string) => taskDeadlineStage({ ...lateStart, dueOn: "2030-01-15", kind: "project" }, new Date(`${day}T06:00:00Z`));
  expect([stage("2030-01-16"), stage("2030-01-17")]).toEqual([null, "overdue"]);
  // It doesn't hold back the tasks around it either.
  expect(at("2030-01-11", [whole, { ...whole, id: "T", title: "Later task", dueOn: "2030-01-20", wholeProject: undefined }])).toEqual(["notStarted"]);
});

test("several submissions are reviewed at once, each with its own email", async () => {
  const { create, run, rows, work, submit } = setup();
  await create({ team: ["A1", "A2", "A3"] });
  await submit("A1"); await submit("A2"); await submit("A3");
  const pick = (id: string, version = 1) => ({ taskId: work(id)[0]._id, version });
  // A3 sends a newer version while the reviewer still has the first one on screen.
  await submit("A3", { replace: true });

  const result = await run("submission.reviewMany", { items: [pick("A1"), pick("A2"), pick("A3")], decision: "Approved", feedback: "Great work" });
  expect(result).toEqual({ reviewed: 2, taskIds: [work("A1")[0]._id, work("A2")[0]._id], skipped: [{ taskId: work("A3")[0]._id, reason: "The intern has sent a newer version. Refresh to review that one." }] });
  expect(work().map(row => row.status).sort()).toEqual(["Approved", "Approved", "Under review"]);
  expect(rows("submissions").filter(row => row.status === "Approved").map(row => row.feedback)).toEqual(["Great work", "Great work"]);
  expect(rows("outbox").filter(row => row.type === "workReviewed").map(row => row.payload.applicationId).sort()).toEqual(["A1", "A2"]);
  expect(rows("notifications").filter(row => row.title === "Your project was reviewed").map(row => row.applicationId).sort()).toEqual(["A1", "A2"]);

  // Sending it again changes nothing and emails no one twice.
  const again = await run("submission.reviewMany", { items: [pick("A1"), pick("A3", 2)], decision: "Changes requested", feedback: "Add tests" });
  expect(again).toMatchObject({ reviewed: 1, skipped: [{ taskId: work("A1")[0]._id, reason: "This submission has already been reviewed." }] });
  expect(work("A1")[0].status).toBe("Approved");
  expect(work("A3")[0].status).toBe("Changes requested");
  expect(rows("outbox").filter(row => row.type === "workReviewed")).toHaveLength(3);
});

test("a bulk review keeps the rules of a single one", async () => {
  const { db, create, run, rows, work, submit } = setup();
  await create();
  await submit("A1"); await submit("A2");
  const items = ["A1", "A2"].map(id => ({ taskId: work(id)[0]._id, version: 1 }));
  const review = (params: any, actor?: any) => run("submission.reviewMany", { items, decision: "Approved", ...params }, actor);
  await expect(review({ items: [] })).rejects.toThrow("up to 100");
  await expect(review({ items: [items[0], items[0]] })).rejects.toThrow("up to 100");
  await expect(review({ items: [{ taskId: items[0]!.taskId }] })).rejects.toThrow("up to 100");
  await expect(review({ decision: "Rejected" })).rejects.toThrow("Choose a review decision");
  await expect(review({ decision: "Changes requested", feedback: "  " })).rejects.toThrow("Explain the requested changes");
  await expect(review({}, intern("A1"))).rejects.toMatchObject({ code: "FORBIDDEN" });

  // Only an admin approves; a mentor can ask for changes, and only from their own interns.
  const mentor = staff("mentor", ["submissions.read", "submissions.feedback"]);
  expect(() => authorizeStaff("submission.reviewMany", { decision: "Approved" }, mentor)).toThrow("Only an admin can approve");
  expect(() => authorizeStaff("submission.reviewMany", { decision: "Changes requested" }, mentor)).not.toThrow();
  expect(() => authorizeStaff("submission.reviewMany", { decision: "Changes requested" }, staff("viewer", ["submissions.read"]))).toThrow();
  await db.collection("interns").updateOne({ _id: "INT-A2" }, { $set: { mentorId: "mentor" } });
  expect(await review({ decision: "Changes requested", feedback: "Add tests" }, mentor)).toMatchObject({ taskIds: [items[1]!.taskId], skipped: [{ taskId: items[0]!.taskId, reason: "You can only review work from interns you mentor." }] });

  // Test accounts are never reviewed together with real ones.
  await db.collection("applications").updateOne({ _id: "A1" }, { $set: { test: true } });
  const fresh = createLifecycle({ collection: db.collection, transact, outbox: createOutbox(db.collection("outbox")) });
  const one = { items: [items[0]], decision: "Approved" };
  expect(await fresh.execute("submission.reviewMany", one, admin, "scope-real")).toMatchObject({ reviewed: 0, skipped: [{ reason: "This submission is no longer available." }] });
  expect(rows("submissions").find(row => row.applicationId === "A1").status).toBe("Submitted");
  expect(await fresh.execute("submission.reviewMany", { ...one, testMode: true }, admin, "scope-test")).toMatchObject({ reviewed: 1 });
});

test("the submissions list links to each intern's latest work, for staff who may see submissions", async () => {
  const { db, create, rows, work, submit } = setup();
  await create({ team: ["A1", "A2", "A3"] });
  await submit("A1", { url: "https://wrong.example.test" });
  await submit("A1", { replace: true, notes: "Fixed the link", links: [{ label: "Live site", url: "https://shop.example.test" }] });
  await submit("A2");
  // The page of rows comes from MongoDB; what is added to it is what this checks.
  const asked: any[] = [];
  const collection = (name: string): any => ({
    ...db.collection(name), collectionName: name,
    ...(name === "tasks" ? { aggregate: () => ({ toArray: async () => [{ items: structuredClone(work()), total: [{ count: 3 }] }] }) } : {}),
    ...(name === "submissions" ? { find: (filter: any, options: any) => { asked.push(options.projection); return db.collection(name).find(filter); } } : {}),
  });
  const queries = createInternshipQueries(collection);
  const list = async (params: any, actor: any = admin) => ((await queries.execute("task.list", params, actor)) as any).items as any[];
  const [one, two, three] = await list({ kind: "project" });
  expect(one).toMatchObject({ applicationId: "A1", submissionVersion: 2 });
  expect(one.submission).toEqual({ url: LINK, links: [{ label: "Live site", url: "https://shop.example.test" }], attachmentId: null });
  expect(two.submission).toEqual({ url: LINK, links: [], attachmentId: null });
  expect(three).not.toHaveProperty("submission");
  expect(rows("submissions")).toHaveLength(3);
  expect(asked).toEqual([{ taskId: 1, url: 1, links: 1, attachmentId: 1 }]);
  // Seeing tasks isn't enough to see what was handed in, and other task lists stay as they were.
  for (const items of [await list({ kind: "project" }, staff("viewer", ["tasks.read"])), await list({})]) expect(items.some(row => row.submission)).toBe(false);
  expect(asked).toHaveLength(1);
});
