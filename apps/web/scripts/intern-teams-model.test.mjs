import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE, batchTiles, coverage, readListState, teamProgress, teamSkills, writeListState } from "../src/lib/intern/teams-model.mjs";

test("state round-trips; Active is the default and stays out of the address", () => {
  const state = { ...DEFAULT_STATE, status: "Archived", search: "nova", page: 2 };
  assert.deepEqual(readListState(writeListState(state)), state);
  assert.equal(writeListState(DEFAULT_STATE), "");
  assert.deepEqual(readListState("?status=Gone&page=x"), { ...DEFAULT_STATE });
});

test("batch tiles add up and say who still needs a team", () => {
  const tiles = batchTiles([{ batch: "Batch 1", active: 4, unassigned: 0 }, { batch: "Batch 2", active: 9, unassigned: 3 }, { batch: "", active: 1, unassigned: 1 }]);
  assert.deepEqual(tiles.map((tile) => [tile.id, tile.label, tile.active, tile.unassigned]), [["all", "All batches", 14, 4], ["Batch 1", "Batch 1", 4, 0], ["Batch 2", "Batch 2", 9, 3], ["", "No batch", 1, 1]]);
  assert.equal(coverage(tiles[1]), "Everyone in a team");
  assert.equal(coverage(tiles[2]), "3 without a team");
  // A mentor with no interns yet (or an empty batch) isn't told everyone is in a team.
  assert.equal(coverage({ active: 0, unassigned: 0 }), "No interns yet");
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
