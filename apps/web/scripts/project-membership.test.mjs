import assert from "node:assert/strict";
import test from "node:test";
import { internProgress, linkIsForIntern, linkIsOnlyFor, removalSummary, tasksLabel } from "../src/lib/intern/project-membership.mjs";
import { describeAudit } from "../src/lib/intern/audit-labels.mjs";

test("an intern's progress counts only their approved tasks", () => {
  assert.deepEqual(internProgress({ Approved: 3, Todo: 1, "Under review": 1 }, 5), { approved: 3, total: 5, open: 2, percent: 60 });
  assert.deepEqual(internProgress({}, 0), { approved: 0, total: 0, open: 0, percent: 0 });
  assert.equal(internProgress({ Approved: 2, Todo: 1 }).total, 3);
  assert.equal(internProgress({ Approved: 1 }, 3).percent, 33);
});

test("removing keeps approved work unless everything is deleted", () => {
  const counts = { Approved: 2, Todo: 1, "Changes requested": 1 };
  assert.deepEqual(removalSummary(counts, 4), { deleted: 2, kept: 2 });
  assert.deepEqual(removalSummary(counts, 4, "deleteAll"), { deleted: 4, kept: 0 });
  assert.deepEqual(removalSummary({}, 0), { deleted: 0, kept: 0 });
  assert.equal(tasksLabel(1), "1 task");
  assert.equal(tasksLabel(0), "0 tasks");
});

test("links on an intern's page: theirs to use, and theirs alone to change", () => {
  assert.equal(linkIsForIntern({ kind: "docs" }, "a1"), true);
  assert.equal(linkIsForIntern({ members: ["a2"] }, "a1"), false);
  assert.equal(linkIsForIntern({ visibleToInterns: false }, "a1"), false);
  assert.equal(linkIsOnlyFor({ members: ["a1"] }, "a1"), true);
  assert.equal(linkIsOnlyFor({ members: ["a1", "a2"] }, "a1"), false);
  assert.equal(linkIsOnlyFor({ kind: "docs" }, "a1"), false);
});

test("removing an intern from a project reads as a sentence in the audit log", () => {
  assert.equal(describeAudit({ action: "project.memberRemoved", detail: { name: "Orchestrator", deletedTasks: 2, keptTasks: 1 } }), "Removed an intern from Orchestrator: deleted 2 tasks, kept 1 approved task");
  assert.equal(describeAudit({ action: "project.memberRemoved", detail: { name: "Orchestrator", deletedTasks: 0, keptTasks: 0 } }), "Removed an intern from Orchestrator");
});
