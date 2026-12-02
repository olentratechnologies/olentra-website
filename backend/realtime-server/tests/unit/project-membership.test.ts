import { expect, test } from "bun:test";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { authorizeStaff } from "../../src/modules/access/policy";
import { memoryDb } from "./memory-db";

// Removing one intern from a project must change only that intern's data.

const admin = { id: "admin", role: "company" as const, staffRole: "admin", name: "Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const manager = { ...admin, id: "mgr", staffRole: "manager", permissions: ["projects.read", "projects.manage"] };
const taskManager = { ...manager, id: "tm", permissions: ["projects.read", "projects.manage", "tasks.read", "tasks.manage"] };
const mentor = { ...admin, id: "men1", staffRole: "mentor", permissions: ["projects.read", "projects.manage", "tasks.read", "tasks.manage"] };
const intern = { id: "acct", role: "intern" as const, name: "I", email: "i@example.test", applicationId: "A001", sessionVersion: 1 };

function setup() {
  const db = memoryDb();
  const people: [string, string][] = [["A001", "Active"], ["A002", "Active"], ["A003", "Completed"]];
  for (const [id, status] of people) {
    void db.collection("applications").insertOne({ _id: id, name: `Intern ${id}`, program: "Software Engineer Intern" });
    void db.collection("interns").insertOne({ _id: `INT-${id}`, applicationId: id, status, ...(id === "A002" ? { mentorId: "men1" } : {}), revision: 1 });
  }
  void db.collection("projects").insertOne({
    _id: "P1", name: "Orchestrator", description: "Shared", status: "In progress", progress: 40, hasPlan: true, team: ["A001", "A002", "A003"], teamSources: { A001: "T1", A002: "T1" }, teamIds: ["T1"],
    links: [
      { id: "L-repo", kind: "repository", url: "https://github.com/o/r", visibleToInterns: true, access: { A001: { status: "granted" }, A002: { status: "invited" } }, overrides: { A001: { role: "pull" }, A002: { paused: true } } },
      { id: "L-mine", kind: "docs", url: "https://docs.test/a001", visibleToInterns: true, members: ["A001"], access: {} },
      { id: "L-pair", kind: "docs", url: "https://docs.test/pair", visibleToInterns: true, members: ["A001", "A002"], access: {} },
    ],
  });
  void db.collection("project_plans").insertOne({ _id: "P1", markdown: "# Plan", revision: 3 });
  void db.collection("projects").insertOne({ _id: "P2", name: "Other", team: ["A001"], links: [] });
  const tasks: [string, string, string, string][] = [["t1", "P1", "A001", "Approved"], ["t2", "P1", "A001", "Todo"], ["t3", "P1", "A001", "Under review"], ["t4", "P1", "A002", "Approved"], ["t5", "P1", "A002", "In progress"], ["t6", "P2", "A001", "Todo"]];
  for (const [id, projectId, applicationId, status] of tasks) void db.collection("tasks").insertOne({ _id: id, projectId, applicationId, status, title: id });
  for (const [id, taskId, applicationId] of [["s1", "t1", "A001"], ["s2", "t3", "A001"], ["s3", "t4", "A002"], ["s4", "t5", "A002"], ["s5", "t6", "A001"]]) void db.collection("submissions").insertOne({ _id: id, taskId, applicationId });
  const lifecycle = createLifecycle({ collection: db.collection, transact: async (_k, _a, _i, fn) => fn({} as any), outbox: { enqueue: async () => {}, enqueueMany: async () => {} } as any });
  let n = 0;
  const run = (params: any, actor: any = admin) => lifecycle.execute("project.removeMember", params, actor, `remove-key-${++n}-padding`);
  const ids = (name: string, filter: (row: any) => boolean = () => true) => [...db.rows(name).values()].filter(filter).map(row => row._id).sort();
  /** Everything about A002 and about the project itself that a removal of A001 must leave alone. */
  const untouched = () => {
    const project = structuredClone(db.rows("projects").get("P1"));
    return {
      tasks: [...db.rows("tasks").values()].filter(row => row.applicationId === "A002"),
      submissions: [...db.rows("submissions").values()].filter(row => row.applicationId === "A002"),
      project: { name: project.name, description: project.description, status: project.status, progress: project.progress, hasPlan: project.hasPlan, teamIds: project.teamIds, a002Source: project.teamSources.A002 },
      a002Links: project.links.map((link: any) => ({ id: link.id, access: link.access?.A002 ?? null, override: link.overrides?.A002 ?? null })),
      plan: db.rows("project_plans").get("P1"),
      otherProject: db.rows("projects").get("P2"),
      a002Intern: db.rows("interns").get("INT-A002"),
    };
  };
  return { db, run, ids, untouched };
}

test("removing an intern and keeping their approved work changes nothing for anyone else", async () => {
  const { db, run, ids, untouched } = setup();
  const before = untouched();
  const result: any = await run({ projectId: "P1", applicationId: "A001" });
  expect(result).toMatchObject({ id: "P1", applicationId: "A001", work: "keepApproved", deletedTasks: 2, keptTasks: 1, deletedSubmissions: 1, affectedApplications: ["A001"] });
  expect(result.team).toBeUndefined();

  // Their unfinished tasks on this project and those tasks' submissions are gone; approved work and other projects stay.
  expect(ids("tasks", row => row.applicationId === "A001")).toEqual(["t1", "t6"]);
  expect(ids("submissions", row => row.applicationId === "A001")).toEqual(["s1", "s5"]);

  const project = db.rows("projects").get("P1");
  expect(project.team).toEqual(["A002", "A003"]);
  expect(project.teamSources).toEqual({ A002: "T1" });
  const [repo, mine, pair] = project.links;
  expect(repo.access.A001).toBeUndefined();
  expect(repo.overrides.A001).toBeUndefined();
  // A link only they could use becomes staff-only rather than opening to everyone.
  expect(mine).toMatchObject({ visibleToInterns: false });
  expect(mine.members).toBeUndefined();
  expect(pair.members).toEqual(["A002"]);

  expect(untouched()).toEqual(before);

  const audit = [...db.rows("staff_audit").values()];
  expect(audit).toEqual([expect.objectContaining({ action: "project.memberRemoved", targetId: "P1", detail: expect.objectContaining({ applicationId: "A001", deletedTasks: 2, keptTasks: 1 }) })]);
  const notices = [...db.rows("notifications").values()];
  expect(notices.map(row => row.applicationId)).toEqual(["A001"]);
  expect(notices[0]).toMatchObject({ title: "You were removed from a project", recipientRole: "intern" });
  expect([...db.rows("events").values()][0]).toMatchObject({ type: "project.removeMember", applicationIds: ["A001"] });
});

test("deleting all their work removes only their tasks on this project", async () => {
  const { run, ids, untouched } = setup();
  const before = untouched();
  expect(await run({ projectId: "P1", applicationId: "A001", work: "deleteAll" })).toMatchObject({ deletedTasks: 3, keptTasks: 0, deletedSubmissions: 2 });
  expect(ids("tasks", row => row.applicationId === "A001")).toEqual(["t6"]);
  expect(ids("submissions", row => row.applicationId === "A001")).toEqual(["s5"]);
  expect(untouched()).toEqual(before);
});

test("an intern whose internship ended can be removed, and an ended teammate doesn't block anyone", async () => {
  const { db, run } = setup();
  // A003 is Completed: removing A001 works anyway (tested above too), and so does removing A003.
  expect(await run({ projectId: "P1", applicationId: "A003" }, manager)).toMatchObject({ deletedTasks: 0, keptTasks: 0 });
  expect(db.rows("projects").get("P1").team).toEqual(["A001", "A002"]);
  expect(db.rows("interns").get("INT-A003").revision).toBe(2);
});

test("removal is checked: on the team, a valid choice, permission to delete tasks, and the mentor's own interns", async () => {
  const { db, run } = setup();
  await expect(run({ projectId: "P2", applicationId: "A002" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(run({ projectId: "P1", applicationId: "A001", work: "everything" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run({ projectId: "P1", applicationId: "A001" }, intern)).rejects.toMatchObject({ code: "FORBIDDEN" });
  // Removing A001 would delete their unfinished tasks, which needs tasks.manage.
  await expect(run({ projectId: "P1", applicationId: "A001" }, manager)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("manage tasks") });
  expect(db.rows("projects").get("P1").team).toContain("A001");
  expect(db.rows("tasks").has("t2")).toBe(true);
  await expect(run({ projectId: "P1", applicationId: "A001" }, mentor)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("mentor") });
  expect(await run({ projectId: "P1", applicationId: "A002" }, mentor)).toMatchObject({ deletedTasks: 1, keptTasks: 1 });
  expect(await run({ projectId: "P1", applicationId: "A001" }, taskManager)).toMatchObject({ deletedTasks: 2 });
});

test("only staff who manage projects can remove an intern from one", () => {
  const reader = { ...admin, staffRole: "mentor-like", permissions: ["projects.read"] };
  expect(() => authorizeStaff("project.removeMember", {}, reader)).toThrow();
  expect(() => authorizeStaff("project.removeMember", {}, manager)).not.toThrow();
});
