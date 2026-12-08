import test from "node:test";
import assert from "node:assert/strict";
import { isNarrowed, scopeSnapshot } from "../src/lib/intern/snapshot-scope.mjs";

const data = {
  applications: [
    { id: "a1", batch: "Batch 1", schedule: "full_time" },
    { id: "a2", batch: "Batch 1", schedule: "part_time" },
    { id: "a3", batch: "Batch 2", schedule: "full_time" },
  ],
  // a2 was moved to Batch 2 as an intern; a4's application isn't in the snapshot's recent list.
  interns: [{ applicationId: "a2", batch: "Batch 2" }, { applicationId: "a4", batch: "Batch 1" }],
  offers: [{ applicationId: "a1", batch: "Batch 1", schedule: "full_time" }, { applicationId: "a9" }],
  tasks: [{ applicationId: "a4", batch: "Batch 1", schedule: "part_time" }],
  projects: [{ id: "p1", team: ["a3"] }, { id: "p2", team: ["a1", "a2"] }],
  analytics: { total: 3 },
};

test("nothing narrowed: the snapshot as it is", () => {
  assert.equal(isNarrowed({ batch: "all", schedule: "all" }), false);
  assert.equal(scopeSnapshot(data, { batch: "all" }), data);
});

test("one batch: an intern's own batch wins, and unknown rows are left out", () => {
  const scoped = scopeSnapshot(data, { batch: "Batch 1" });
  assert.deepEqual(scoped.applications.map((row) => row.id), ["a1"]);
  assert.deepEqual(scoped.interns.map((row) => row.applicationId), ["a4"]);
  assert.deepEqual(scoped.offers.map((row) => row.applicationId), ["a1"]);
  assert.deepEqual(scoped.tasks.map((row) => row.applicationId), ["a4"]);
  assert.deepEqual(scoped.projects.map((row) => row.id), ["p2"]);
  assert.equal(scoped.analytics, data.analytics, "totals come from the server");
});

test("batch and schedule together", () => {
  const scoped = scopeSnapshot(data, { batch: "Batch 2", schedule: "part_time" });
  assert.deepEqual(scoped.applications.map((row) => row.id), ["a2"]);
  assert.deepEqual(scoped.interns.map((row) => row.applicationId), ["a2"]);
  assert.deepEqual(scopeSnapshot(data, { batch: "all", schedule: "full_time" }).applications.map((row) => row.id), ["a1", "a3"]);
});
