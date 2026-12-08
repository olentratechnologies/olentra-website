import test from "node:test";
import assert from "node:assert/strict";
import { ageLabel, approvalSteps, approvalSummary, assigneeLabel, editForm, editProblems, editsFor, linkHost, listParams, readListState, rejectProblem, statusLabel, writeListState } from "../src/lib/intern/agent-proposals-model.mjs";

const detail = {
  id: "AGP-123e4567-e89b-12d3-a456-426614174000", title: "AI resume screener", dueOn: "2027-01-10", teamId: null, teamName: null,
  people: [{ id: "A1", name: "Riya Sharma", active: true }, { id: "A2", name: "Arjun Rao", active: true }],
  tasks: [{ title: "Research parsers", dueOn: "2026-12-20" }, { title: "Build the API", dueOn: "2027-01-05" }],
};

test("list state round-trips through the address bar and drops bad values", () => {
  const state = { status: "approved", program: "software-engineer", q: "resume", page: 3, open: detail.id, tab: "proposals" };
  assert.deepEqual(readListState(writeListState(state)), state);
  assert.equal(writeListState({ status: "pending", program: "all", q: "", page: 1, open: "", tab: "proposals" }), "");
  assert.deepEqual(readListState("?status=bogus&page=-2&open=javascript:x&tab=x"), { status: "pending", program: "all", q: "", page: 1, open: "", tab: "proposals" });
  assert.deepEqual(listParams(state), { status: "approved", programId: "software-engineer", search: "resume", page: 3, pageSize: 20 });
});

test("labels read naturally", () => {
  assert.equal(statusLabel("approving"), "Being created");
  assert.equal(assigneeLabel({ teamName: "Orbit", interns: 4 }), "Team Orbit");
  assert.equal(assigneeLabel({ teamName: null, interns: 1 }), "1 intern");
  const now = Date.parse("2026-12-08T12:00:00Z");
  assert.equal(ageLabel("2026-12-08T11:59:50Z", now), "just now");
  assert.equal(ageLabel("2026-12-08T09:00:00Z", now), "3 h ago");
  assert.equal(ageLabel("2026-12-05T12:00:00Z", now), "3 days ago");
  assert.equal(linkHost("https://docs.example.com/a?b"), "docs.example.com");
  assert.equal(linkHost("not a url"), "");
});

test("edits carry only what the reviewer changed", () => {
  const form = editForm(detail);
  assert.equal(editsFor(detail, form), undefined);
  const changed = { ...form, name: "  Resume ranker ", people: ["A1", "A3"], tasks: [{ ...form.tasks[0], include: false }, { ...form.tasks[1], dueOn: "2027-01-08" }] };
  assert.deepEqual(editsFor(detail, changed), { name: "Resume ranker", applicationIds: ["A1", "A3"], tasks: [{ index: 0, include: false }, { index: 1, dueOn: "2027-01-08" }] });
  assert.deepEqual(editsFor({ ...detail, teamId: "TEAM-1" }, { ...form, people: [] }, []), undefined);
});

test("problems are found before sending, and the confirmation counts the emails", () => {
  const form = editForm(detail);
  assert.deepEqual(editProblems(detail, form, "2026-12-08"), []);
  const bad = { ...form, name: "x", people: [], tasks: [{ ...form.tasks[0], dueOn: "2027-02-01" }, { ...form.tasks[1], include: false }] };
  assert.deepEqual(editProblems(detail, bad, "2026-12-08"), [
    "Give the project a name of 3 to 200 characters.", "Keep at least one intern on the project.", "\"Research parsers\" is due after the project. Move it to 2027-01-10 or earlier.",
  ]);
  assert.deepEqual(editProblems(detail, { ...form, tasks: form.tasks.map((task) => ({ ...task, include: false })) }, "2026-12-08"), ["Keep at least one task, or reject the proposal."]);
  assert.equal(approvalSummary(detail, form).text, "Creates 1 project and 2 tasks for 2 interns, and sends 4 task emails.");
  assert.equal(approvalSummary({ ...detail, teamId: "T", people: [{ id: "A1", active: true }] }, { ...form, tasks: [form.tasks[0], { ...form.tasks[1], include: false }] }).text, "Creates 1 project and 1 task for 1 intern, and sends 1 task email.");
  assert.equal(rejectProblem(" "), "Give the agent a reason (at least 3 characters); it uses it to improve the next plan.");
  assert.equal(rejectProblem("Too similar to last month's project."), null);
});

test("approval progress shows finished, failed and waiting steps", () => {
  const steps = approvalSteps({ ...detail, approval: { projectId: "PRJ-1", tasksDone: [0], skippedTasks: [], error: { step: "task-1", message: "Down" }, final: { tasks: [{ index: 0, title: "Research parsers" }, { index: 1, title: "Build the API" }] } } });
  assert.deepEqual(steps.map((step) => [step.id, step.state]), [["project", "done"], ["task-0", "done"], ["task-1", "failed"]]);
  assert.deepEqual(approvalSteps(detail), []);
});
