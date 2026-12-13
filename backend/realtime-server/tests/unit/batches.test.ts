import { expect, test } from "bun:test";
import { batchOf, batchParam, compareBatches, inBatch, joiningBatchFor, listBatches } from "../../src/modules/programs/batches";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const mentor: Principal = { id: "mentor", role: "company", staffRole: "mentor", permissions: [], name: "Mentor", email: "mentor@example.test", applicationId: null, sessionVersion: 1 } as any;

test("a request's batch: missing, blank and 'all' mean every batch", () => {
  expect(batchParam(undefined)).toBeNull();
  expect(batchParam("")).toBeNull();
  expect(batchParam("all")).toBeNull();
  expect(batchParam("All")).toBeNull();
  expect(batchParam(" Batch 2 ")).toBe("Batch 2");
  expect(batchParam(42)).toBeNull();
});

test("a person's batch is the intern's own (they can be moved), else the one they applied in", () => {
  expect(batchOf({ batch: "Batch 1" }, { batch: "Batch 2" })).toBe("Batch 2");
  expect(batchOf({ batch: "Batch 1" }, null)).toBe("Batch 1");
  expect(batchOf(null, null)).toBe("");
  expect(inBatch(null, { batch: "Batch 1" })).toBe(true);
  expect(inBatch("Batch 2", { batch: "Batch 1" }, { batch: "Batch 2" })).toBe(true);
  expect(inBatch("Batch 1", { batch: "Batch 1" }, { batch: "Batch 2" })).toBe(false);
});

test("batch names sort the way people read them", () => {
  expect(["Batch 10", "Batch 2", "batch 1", "Pilot"].sort(compareBatches)).toEqual(["batch 1", "Batch 2", "Batch 10", "Pilot"]);
});

function seeded() {
  const store = createMemoryDb();
  store.seed("test_settings", [{ _id: "program", defaultBatch: "Batch 3" }]);
  store.seed("test_applications", [
    { _id: "a1", batch: "Batch 1", schedule: "full_time" },
    { _id: "a2", batch: "Batch 1", schedule: "part_time" },
    { _id: "a3", batch: "Batch 2", schedule: "full_time" },
    { _id: "t1", batch: "Batch 2", schedule: "full_time", test: true },
  ]);
  // a2 joined and was moved to Batch 2; the test account's intern only counts in Test mode.
  store.seed("test_interns", [{ _id: "I-a1", applicationId: "a1", batch: "Batch 1" }, { _id: "I-a2", applicationId: "a2", batch: "Batch 2" }, { _id: "I-t1", applicationId: "t1", batch: "Batch 2" }]);
  return store;
}

test("every batch is listed with its applicants and interns, the current one even when empty", async () => {
  const store = seeded();
  const collections = { applications: store.db.collection("test_applications") as any, interns: store.db.collection("test_interns") as any, settings: store.db.collection("test_settings") as any };
  expect(await listBatches(collections, "real")).toEqual({
    current: "Batch 3",
    joining: null,
    batches: [
      { name: "Batch 1", current: false, joining: false, applicants: 2, interns: 1 },
      { name: "Batch 2", current: false, joining: false, applicants: 1, interns: 1 },
      { name: "Batch 3", current: true, joining: false, applicants: 0, interns: 0 },
    ],
  });
  expect((await listBatches(collections, "test")).batches.find(row => row.name === "Batch 2")).toEqual({ name: "Batch 2", current: false, joining: false, applicants: 1, interns: 1 });
});

test("created batches and the joining batch are listed even when empty; joiners go to the joining batch", async () => {
  const store = seeded();
  await store.db.collection("test_settings").updateOne({ _id: "program" } as any, { $set: { joiningBatch: "Batch 5", batches: [{ name: "Batch 4" }, { name: "Batch 5" }] } });
  const collections = { applications: store.db.collection("test_applications") as any, interns: store.db.collection("test_interns") as any, settings: store.db.collection("test_settings") as any };
  const result = await listBatches(collections, "real");
  expect(result.joining).toBe("Batch 5");
  expect(result.batches.map(row => row.name)).toEqual(["Batch 1", "Batch 2", "Batch 3", "Batch 4", "Batch 5"]);
  expect(result.batches.find(row => row.name === "Batch 5")).toMatchObject({ joining: true, current: false, applicants: 0 });
  expect(joiningBatchFor({ joiningBatch: "Batch 5", defaultBatch: "Batch 3" }, { batch: "Batch 1" })).toBe("Batch 5");
  expect(joiningBatchFor({ joiningBatch: null, defaultBatch: "Batch 3" }, { batch: "Batch 1" })).toBe("Batch 1");
  expect(joiningBatchFor({ defaultBatch: "Batch 3" }, { batch: "" })).toBe("Batch 3");
});

test("program.batches is open to any staff member, not to interns or the public", async () => {
  const store = seeded();
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }, { _id: "mentor", role: "company", staffRole: "mentor", permissions: [], sessionVersion: 1, email: "mentor@example.test", name: "Mentor" }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  const result: any = await domain.execute("program.batches", {}, admin, "");
  expect(result.current).toBe("Batch 3");
  expect(result.batches.map((row: any) => row.name)).toEqual(["Batch 1", "Batch 2", "Batch 3"]);
  expect(((await domain.execute("program.batches", {}, mentor, "")) as any).current).toBe("Batch 3");
  await expect(domain.execute("program.batches", {}, null, "")).rejects.toThrow();
});

test("the staff snapshot says each person's batch and schedule, so the Overview can narrow to one", async () => {
  const store = seeded();
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  store.seed("test_offers", [{ _id: "O-a2", applicationId: "a2", status: "Accepted" }, { _id: "O-a3", applicationId: "a3", status: "Sent" }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  const snapshot: any = await domain.execute("intern.snapshot", {}, admin, "");
  const offers = Object.fromEntries(snapshot.data.offers.map((row: any) => [row.applicationId, row]));
  // a2 applied in Batch 1 but was moved to Batch 2 as an intern: the intern's batch wins.
  expect(offers.a2).toMatchObject({ batch: "Batch 2", schedule: "part_time" });
  expect(offers.a3).toMatchObject({ batch: "Batch 2", schedule: "full_time" });
  expect(snapshot.data.interns.find((row: any) => row.applicationId === "a1")).toMatchObject({ batch: "Batch 1", schedule: "full_time" });
});
