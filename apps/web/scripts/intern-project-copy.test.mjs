import test from "node:test";
import assert from "node:assert/strict";
import { copySources, namesIn, projectCount, projectNameKey, sourceParams } from "../src/lib/intern/project-copy.mjs";

const batches = ["Batch 1", "Batch 2", "Batch 3", "Batch 4"].map((name) => ({ name }));

test("projects come from any other batch, the previous one first, or from no batch", () => {
  assert.deepEqual(copySources(batches, "Batch 3").map((item) => item.label), ["Batch 2", "Batch 1", "Batch 4", "No batch"]);
  assert.deepEqual(copySources(batches, "Batch 1").map((item) => item.label), ["Batch 2", "Batch 3", "Batch 4", "No batch"]);
  assert.deepEqual(copySources([{ name: "Batch 1" }], "Batch 1").map((item) => item.label), ["No batch"]);
  assert.deepEqual(sourceParams("Batch 1"), { batch: "Batch 1" });
  assert.deepEqual(sourceParams(""), { noBatch: true });
});

test("a project the batch already has is recognised by name", () => {
  const names = namesIn([{ name: "Student  Portal " }]);
  assert.equal(names.has(projectNameKey("student portal")), true);
  assert.equal(names.has(projectNameKey("Student Portal 2")), false);
  assert.equal(projectCount(1), "1 project");
  assert.equal(projectCount(3), "3 projects");
});
