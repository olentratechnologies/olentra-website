import test from "node:test";
import assert from "node:assert/strict";
import { ageLabel, approveItems, assignSummary, assignmentSteps, chosenFor, formProblems, formToItem, libraryForm, linkHost, readState, scoreTone, statusLabel, suggestParams, writeState } from "../src/lib/intern/project-library-model.mjs";

test("page state round-trips through the address bar and drops bad values", () => {
  const state = { tab: "library", view: "team", filter: "low", program: "software-engineer", status: "retired", q: "resume", page: 2, open: "LIB-123e4567-e89b-12d3-a456-426614174000" };
  assert.deepEqual(readState(writeState(state)), state);
  assert.equal(writeState(readState("")), "");
  assert.deepEqual(readState("?tab=nope&filter=x&page=-1&open=javascript:1"), { tab: "assign", view: "solo", filter: "without", program: "all", status: "approved", q: "", page: 1, open: "" });
  assert.deepEqual(suggestParams(readState("?view=team"), "Batch 1"), { view: "team", filter: "without", programId: "all", batch: "Batch 1", page: 1, pageSize: 25 });
});

const rows = [
  { key: "A1", kind: "solo", applicationIds: ["A1"], suggestion: { libraryId: "LIB-1", dates: { taskDue: ["d1", "d2"] } }, alternatives: [{ libraryId: "LIB-2", dates: { taskDue: ["d1", "d2", "d3"] } }] },
  { key: "T1", kind: "team", teamId: "T1", applicationIds: ["A4", "A5"], suggestion: { libraryId: "LIB-3", dates: { taskDue: ["d1"] } }, alternatives: [] },
  { key: "A9", kind: "solo", applicationIds: ["A9"], suggestion: null, alternatives: [] },
];

test("staff can swap a suggestion for an alternative, and the confirmation counts emails", () => {
  assert.equal(chosenFor(rows[0], {}).libraryId, "LIB-1");
  assert.equal(chosenFor(rows[0], { A1: "LIB-2" }).libraryId, "LIB-2");
  assert.equal(chosenFor(rows[0], { A1: "LIB-gone" }).libraryId, "LIB-1");
  assert.deepEqual(approveItems(rows, { A1: "LIB-2" }), [{ libraryId: "LIB-2", applicationIds: ["A1"] }, { libraryId: "LIB-3", teamId: "T1" }]);
  assert.equal(assignSummary(rows, {}).text, "Creates 2 projects with 3 tasks for 3 interns, and sends 4 task emails.");
  assert.equal(assignSummary([rows[0]], { A1: "LIB-2" }).text, "Creates 1 project with 3 tasks for 1 intern, and sends 3 task emails.");
});

test("the library editor checks what it can before saving", () => {
  const empty = libraryForm();
  assert.deepEqual(formProblems(empty), ["Give the project a title of at least 3 characters.", "Write a summary of at least 12 characters.", "Choose at least one internship role.", "Task 1: give it a title.", "Task 1: describe it."]);
  const form = { ...empty, title: "Resume ranker", summary: "Rank resumes with reasons.", programIds: ["software-engineer"], required: ["react"], nice: ["react", "docker"], durationDays: 14, tasks: [{ title: "Research", description: "Compare parsers.", dayOffset: 20, required: true }] };
  assert.deepEqual(formProblems(form), ["Task 1: due on day 1 to 14."]);
  const item = formToItem({ ...form, tasks: [{ ...form.tasks[0], dayOffset: 10 }] });
  assert.deepEqual(item.skills, { required: ["react"], nice: ["docker"] });
  assert.equal(item.teamSize, undefined);
  assert.deepEqual(formToItem({ ...form, mode: "team", teamMin: "2", teamMax: "3" }).teamSize, { min: 2, max: 3 });
  assert.equal(libraryForm({ title: "X", tasks: [{ title: "T", description: "D", dayOffset: 4, required: false }] }).tasks[0].required, false);
});

test("labels, tones and progress read naturally", () => {
  assert.equal(statusLabel("pending"), "Waiting for review");
  assert.equal(scoreTone(80), "green");
  assert.equal(scoreTone(60), "blue");
  assert.equal(scoreTone(20), "warning");
  assert.equal(ageLabel("2026-12-05T12:00:00Z", Date.parse("2026-12-08T12:00:00Z")), "3 days ago");
  assert.equal(linkHost("https://docs.example.com/x"), "docs.example.com");
  const steps = assignmentSteps({ target: { kind: "team", teamName: "Orbit" }, approval: { projectId: "P1", teamAssigned: true, tasksDone: [0], error: { step: "task-1" } }, tasks: [{ index: 0, title: "A" }, { index: 1, title: "B" }] });
  assert.deepEqual(steps.map((step) => [step.id, step.state]), [["project", "done"], ["team", "done"], ["task-0", "done"], ["task-1", "failed"]]);
});
