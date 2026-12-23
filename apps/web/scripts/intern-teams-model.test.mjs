import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE, batchSummary, readListState, teamProgress, teamSkills, writeListState } from "../src/lib/intern/teams-model.mjs";

test("state round-trips; Active is the default and stays out of the address", () => {
  const state = { ...DEFAULT_STATE, status: "Archived", search: "nova", page: 2 };
  assert.deepEqual(readListState(writeListState(state)), state);
  assert.equal(writeListState(DEFAULT_STATE), "");
  assert.deepEqual(readListState("?status=Gone&page=x"), { ...DEFAULT_STATE });
});

test("the summary counts only the top-bar batch, or every batch together", () => {
  const batches = [{ batch: "Batch 1", active: 4, unassigned: 0 }, { batch: "Batch 2", active: 9, unassigned: 3 }, { batch: "", active: 1, unassigned: 1 }];
  assert.deepEqual(batchSummary(batches, "Batch 2"), { active: 9, unassigned: 3, placed: 6 });
  assert.deepEqual(batchSummary(batches, "Batch 1"), { active: 4, unassigned: 0, placed: 4 });
  assert.deepEqual(batchSummary(batches, "all"), { active: 14, unassigned: 4, placed: 10 });
  // A batch with no active interns, and before the counts have loaded.
  assert.deepEqual(batchSummary(batches, "Batch 3"), { active: 0, unassigned: 0, placed: 0 });
  assert.deepEqual(batchSummary(undefined, "Batch 2"), { active: 0, unassigned: 0, placed: 0 });
});

test("team progress", () => {
  assert.equal(teamProgress({ progress: { approved: 3, total: 8 } }), 38);
  assert.equal(teamProgress({ progress: { approved: 0, total: 0 } }), null);
  assert.equal(teamProgress({}), null);
});

test("a planned team's skills: most common first, case-insensitive, each person counted once", () => {
  const members = [{ skills: ["Python", "React", "python"] }, { skills: ["python ", "SQL"] }, { skills: ["React", "Django"] }, {}, { skills: "not a list" }];
  assert.deepEqual(teamSkills(members), [{ skill: "Python", count: 2 }, { skill: "React", count: 2 }, { skill: "Django", count: 1 }, { skill: "SQL", count: 1 }]);
  assert.deepEqual(teamSkills(members, 2).map((item) => item.skill), ["Python", "React"]);
  assert.deepEqual(teamSkills([]), []);
});
