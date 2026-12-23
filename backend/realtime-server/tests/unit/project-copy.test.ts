import { expect, test } from "bun:test";
import { authorizeStaff } from "../../src/modules/access/policy";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { createOutbox } from "../../src/modules/outbox/outbox";
import { memoryDb } from "./memory-db";

const staff = (staffRole: string, permissions?: string[]) => ({ id: staffRole, role: "company" as const, staffRole, name: "Staff", email: "s@example.test", applicationId: null, sessionVersion: 1, ...(permissions ? { permissions } : {}) }) as any;
const admin = staff("admin");
const transact = async (_k: any, _a: any, _i: any, fn: any) => fn({} as any);

function setup() {
  const db = memoryDb();
  for (const [id, batch] of [["A1", "Batch 1"], ["A2", "Batch 2"]] as const) {
    void db.collection("applications").insertOne({ _id: id, name: `Intern ${id}`, email: `${id}@example.test`, program: "Software Engineer", batch });
    void db.collection("interns").insertOne({ _id: `INT-${id}`, applicationId: id, status: "Active", batch, revision: 1 });
  }
  void db.collection("projects").insertOne({ _id: "PRJ-1", name: "Shop", description: "Build a shop", team: ["A1"], teamIds: ["TEAM-1"], links: [{ id: "L1", kind: "repository", url: "https://github.com/example/shop" }], dueOn: "2026-11-01", createdOn: "2026-10-01", art: "cube", progress: 80, status: "Completed", program: "Software Engineer", programId: "swe", batch: "Batch 1", handIn: "tasks", handInRequired: false, planHidden: true, hasPlan: true });
  void db.collection("project_plans").insertOne({ _id: "PRJ-1", markdown: "## Goal\nShip it", revision: 7 });
  void db.collection("projects").insertOne({ _id: "PRJ-2", name: "Blog", description: "Write a blog", team: ["A1"], dueOn: "2026-11-01", status: "In progress", program: "Software Engineer", programId: "swe", handIn: "project" });
  void db.collection("tasks").insertOne({ _id: "T1", projectId: "PRJ-1", applicationId: "A1", status: "Approved" });
  const outbox = createOutbox(db.collection("outbox"));
  const lifecycle = createLifecycle({ collection: db.collection, transact, outbox });
  let n = 0;
  const copy = (params: any = {}, actor: any = admin) => lifecycle.execute("project.copyMany", { projectIds: ["PRJ-1", "PRJ-2"], batch: "Batch 2", dueOn: "2027-01-31", ...params }, actor, `project-copy-key-${++n}`) as Promise<any>;
  const rows = (name: string) => [...db.rows(name).values()] as any[];
  return { db, copy, rows };
}

test("copies only the project itself into the batch, and tells nobody", async () => {
  const { copy, rows } = setup();
  const before = structuredClone(rows("projects"));
  const result = await copy();
  expect(result).toMatchObject({ batch: "Batch 2", skipped: [], copied: [{ name: "Shop", from: "PRJ-1" }, { name: "Blog", from: "PRJ-2" }] });
  const [shop, blog] = result.copied.map((item: any) => rows("projects").find(row => row._id === item.id));
  expect(shop).toMatchObject({ name: "Shop", description: "Build a shop", team: [], batch: "Batch 2", dueOn: "2027-01-31", status: "In progress", progress: 0, art: "cube", program: "Software Engineer", programId: "swe", handIn: "tasks", handInRequired: false, planHidden: true, hasPlan: true, copiedFrom: "PRJ-1" });
  for (const field of ["links", "teamIds"]) expect(shop[field]).toBeUndefined();
  expect(rows("project_plans").find(row => row._id === shop._id)).toMatchObject({ markdown: "## Goal\nShip it", revision: 1 });
  expect(blog).toMatchObject({ handIn: "project", hasPlan: false });
  expect(rows("project_plans")).toHaveLength(2);
  // The originals are untouched, and nothing is created for or sent to interns.
  expect(rows("projects").slice(0, 2)).toEqual(before);
  expect(rows("tasks")).toHaveLength(1);
  expect(rows("outbox")).toHaveLength(0);
  expect(rows("notifications")).toHaveLength(0);
  expect(rows("staff_audit").at(-1)).toMatchObject({ action: "project.copied" });
});

test("a name the batch already has is skipped, so copying twice doesn't duplicate", async () => {
  const { db, copy, rows } = setup();
  await copy();
  const again = await copy();
  expect(again.copied).toEqual([]);
  expect(again.skipped.map((item: any) => [item.name, item.reason])).toEqual([["Shop", "Batch 2 already has a project with this name."], ["Blog", "Batch 2 already has a project with this name."]]);
  expect(rows("projects")).toHaveLength(4);
  // One with no batch of its own counts where its interns are; two with one name are copied once.
  const next = setup();
  await next.db.collection("projects").insertOne({ _id: "PRJ-3", name: " blog ", description: "", team: ["A2"] });
  await next.db.collection("projects").insertOne({ _id: "PRJ-4", name: "SHOP", description: "", team: [], batch: "Batch 1" });
  const result = await next.copy({ projectIds: ["PRJ-1", "PRJ-2", "PRJ-4", "PRJ-GONE"] });
  expect(result.copied.map((item: any) => item.from)).toEqual(["PRJ-1"]);
  expect(result.skipped.map((item: any) => item.projectId)).toEqual(["PRJ-2", "PRJ-4", "PRJ-GONE"]);
  expect(db).toBeDefined();
});

test("bad requests and people without permission are refused", async () => {
  const { db, copy, rows } = setup();
  for (const projectIds of [undefined, [], ["PRJ-1", "PRJ-1"], [{ $ne: "" }], Array.from({ length: 51 }, (_, index) => `P${index}`)]) await expect(copy({ projectIds })).rejects.toThrow("Choose up to 50");
  await expect(copy({ batch: "" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(copy({ batch: "Batch 99" })).rejects.toThrow("existing batch");
  for (const dueOn of [undefined, "", "2027-02-31"]) await expect(copy({ dueOn })).rejects.toThrow("valid due date");
  expect(() => authorizeStaff("project.copyMany", {}, staff("viewer", ["projects.read"]))).toThrow();
  expect(() => authorizeStaff("project.copyMany", {}, staff("manager", ["projects.read", "projects.manage"]))).not.toThrow();
  await expect(copy({}, { ...admin, role: "intern", applicationId: "A1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  // A mentor sees only projects with their own interns on them, so they couldn't open a copy.
  await db.collection("interns").updateOne({ _id: "INT-A2" }, { $set: { mentorId: "mentor" } });
  await expect(copy({}, staff("mentor", ["projects.read", "projects.manage"]))).rejects.toThrow("Mentors can't copy projects");
  // Test projects and real ones never mix.
  await db.collection("projects").updateOne({ _id: "PRJ-1" }, { $set: { test: true } });
  expect((await copy()).copied.map((item: any) => item.from)).toEqual(["PRJ-2"]);
  const inTest = await copy({ testMode: true });
  expect(inTest.copied.map((item: any) => item.from)).toEqual(["PRJ-1"]);
  expect(rows("projects").find(row => row._id === inTest.copied[0].id).test).toBe(true);
});
