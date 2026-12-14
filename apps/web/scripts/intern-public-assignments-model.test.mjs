import test from "node:test";
import assert from "node:assert/strict";
import {
  applicationsOf, bulkQualifyPlan, bulkReviewLabel, canBulkQualify,
  DEFAULT_STATE, initialSchedule, clearedFilters, deadlineOf, deadlineState, decisionAllowed, exportTable, filterChips, filterItems, listParams, missingNotice, nextToReview,
  pageOf, readListState, rowActions, scorecard, sectionOf, sortItems, tileSelected, tiles, timeLeft, writeListState,
} from "../src/lib/intern/public-assignments-model.mjs";

const H = 3_600_000, NOW = Date.parse("2026-12-07T10:00:00Z");
const at = (hours) => new Date(NOW + hours * H).toISOString();
const row = (id, name, status, extra = {}) => ({ id, name, email: `${id}@example.com`, program: "Software Engineer Intern", title: "Build a 3D site", status, sentAt: at(-5), dueAt: at(10), ...extra });
const ITEMS = [
  row("a", "Aarav", "Submitted", { submission: { submittedAt: at(-1), repoUrl: "https://github.com/x/y" }, deliverables: [{ id: "repoUrl", label: "Repo" }] }),
  row("n", "Neha", "Not opened", { dueAt: null, startBy: at(2), title: "Pitch a product", program: "Business Development Intern" }),
  row("p", "Priya", "Started", { dueAt: at(45) }),
  row("k", "Kabir", "Missed", { dueAt: at(-16) }),
  row("d", "Diya", "Reviewed", { submission: {}, review: { decision: "Qualified", total: 27, max: 30 } }),
];

test("page state round-trips; admin-only sections fall back for other staff", () => {
  const state = { ...DEFAULT_STATE, section: "emails", assignment: "PAD-1", status: "waiting", decision: "On hold", search: "neha", sort: "deadline", page: 2, size: 50, review: "PAS-1" };
  assert.deepEqual(readListState(writeListState(state)), state);
  assert.equal(writeListState(DEFAULT_STATE), "");
  assert.deepEqual(readListState("?section=secret&status=x&size=7"), { ...DEFAULT_STATE });
  assert.equal(sectionOf({ section: "setup" }, false), "submissions");
  assert.equal(sectionOf({ section: "setup" }, true), "setup");
  assert.deepEqual(listParams({ assignment: "PAD-1" }, false), {}, "only admins pick one assignment");
  assert.deepEqual(listParams({ assignment: "PAD-1" }, true), { assignmentId: "PAD-1" });
});

test("filters include Started in waiting, and search covers the assignment title", () => {
  assert.deepEqual(filterItems(ITEMS, { status: "waiting" }).map((item) => item.id), ["n", "p"]);
  assert.deepEqual(filterItems(ITEMS, {}, "pitch").map((item) => item.id), ["n"]);
  assert.deepEqual(filterItems(ITEMS, { decision: "Qualified" }).map((item) => item.id), ["d"]);
  assert.deepEqual(sortItems(ITEMS, "deadline").map((item) => item.id).slice(0, 2), ["k", "n"], "start-by dates sort with deadlines");
});

test("deadlines: a date to start by is labelled as such", () => {
  assert.equal(deadlineOf(ITEMS[1]), ITEMS[1].startBy);
  assert.deepEqual(deadlineState(ITEMS[1], NOW), { label: "2h 0m left to start", tone: "warning", toStart: true });
  assert.equal(deadlineState(ITEMS[3], NOW).tone, "danger");
  assert.equal(deadlineState(ITEMS[0], NOW), null);
});

test("row actions follow the staff member's rights and the row's state", () => {
  const admin = { canReview: true, canManage: true }, recruiter = { canReview: true, canManage: false }, reader = {};
  assert.deepEqual(rowActions(ITEMS[2], admin, NOW), { review: true, reopen: false, extend: true, resend: true, remind: true });
  assert.deepEqual(rowActions(ITEMS[2], recruiter, NOW), { review: true, reopen: false, extend: false, resend: false, remind: false });
  assert.deepEqual(rowActions(ITEMS[4], reader, NOW), { review: false, reopen: false, extend: false, resend: false, remind: false });
  assert.equal(rowActions(ITEMS[3], admin, NOW).resend, false, "no fresh link after the deadline");
  assert.equal(rowActions({ ...ITEMS[2], applicationStatus: "Withdrawn" }, admin, NOW).extend, false);
  assert.equal(rowActions(ITEMS[4], admin, NOW).reopen, true);
});

test("tiles, chips and export", () => {
  const data = { total: 5, counts: { Submitted: 1, "Not opened": 1, Started: 1, Missed: 1, Reviewed: 1 }, decisions: { Qualified: 1 } };
  const list = tiles(data);
  assert.deepEqual(list.map((tile) => tile.value), [5, 2, 1, 1, 1]);
  assert.equal(list[1].footnote, "1 started");
  assert.equal(tileSelected(list[4], { status: "all", decision: "Qualified" }), true);
  const chips = filterChips({ ...DEFAULT_STATE, assignment: "PAD-1", status: "review" }, [{ id: "PAD-1", title: "Pitch a product" }]);
  assert.deepEqual(chips.map((chip) => chip.label), ["Pitch a product", "To review"]);
  assert.deepEqual(filterChips({ ...DEFAULT_STATE, ...clearedFilters() }), []);
  const { headers, rows } = exportTable(ITEMS.slice(0, 2));
  assert.equal(headers.includes("Repo"), true);
  assert.equal(rows[0][headers.indexOf("Repo")], "https://github.com/x/y");
  assert.equal(rows[1][headers.indexOf("Deadline")], ITEMS[1].startBy);
  assert.match(missingNotice({ testMode: true }).message, /real records rather than Test mode/);
});

// Moved here from the removed Day-1 assignments model.
test("paging, time left, the scorecard and the next hand-in to review", () => {
  const list = [{ id: "c", submission: {} }, { id: "d", submission: {} }, { id: "e" }];
  assert.deepEqual(pageOf(list, 9, 2), { rows: [list[2]], page: 2, pages: 2 });
  assert.deepEqual(pageOf([], 4, 10), { rows: [], page: 1, pages: 1 });
  assert.equal(timeLeft(new Date(NOW + 5 * H + 20 * 60_000).toISOString(), NOW), "5h 20m left");
  assert.equal(timeLeft(new Date(NOW - 3 * H).toISOString(), NOW), "3h 0m overdue");
  assert.equal(timeLeft(new Date(NOW + 72 * H).toISOString(), NOW), "3d left");
  const criteria = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
  assert.deepEqual(scorecard(criteria, { a: 4 }, "Qualified"), { total: 4, max: 10, complete: false, missing: ["B"] });
  assert.equal(scorecard(criteria, { a: 4, b: 5 }, "On hold").complete, true);
  assert.equal(decisionAllowed({ submission: null }, "Qualified"), false);
  assert.equal(decisionAllowed({ submission: null }, "Not qualified"), true);
  assert.equal(nextToReview(list, "c").id, "d");
  assert.equal(nextToReview(list, "d").id, "c");
  assert.equal(nextToReview(list.slice(1), "d"), null);
});

test("assignment AI filters, inclusive local dates and chips round-trip", () => {
  const submission = { submittedAt: new Date(2026, 11, 14, 23, 59, 59, 999).toISOString() };
  const rows = [
    { submission, aiScore: 8.1, aiReadiness: "Enterprise-ready", aiReviewStatus: "done" },
    { submission, aiReviewStatus: "manual", aiScore: 6 },
    { submission, aiReviewStatus: "failed" },
    { submission, aiReviewStatus: "pending" },
    { submission }, {},
  ];
  for (const [i, aiStatus] of ["scored", "manual", "failed", "pending", "unscored"].entries()) {
    assert.deepEqual(filterItems(rows, { aiStatus }), [rows[i]]);
  }
  const state = { ...DEFAULT_STATE, aiStatus: "scored", readiness: "Enterprise-ready", minAi: "8.1", maxAi: "8.1", submittedFrom: "2026-12-14", submittedTo: "2026-12-14" };
  assert.deepEqual(readListState(writeListState(state)), state);
  assert.equal(filterChips(state).length, 6);
  assert.deepEqual(filterItems(rows, state), [rows[0]]);
  assert.deepEqual(filterItems(rows, { submittedTo: "2026-12-13" }), []);
  assert.deepEqual(filterItems(rows, { minAi: "0" }), rows.slice(0, 2));
  assert.deepEqual(filterItems(rows, { maxAi: "0" }), []);
  assert.deepEqual(readListState("?minAi=-1&maxAi=11&aiStatus=x&submittedTo=2026-02-30"), DEFAULT_STATE);
});

test("schedule choices preserve filtered links and stay selected when filters clear", () => {
  for (const search of ["", "?batch=2", "?schedule=unknown", "?section=setup"]) {
    assert.equal(initialSchedule(readListState(search)), "");
  }
  for (const search of ["?review=PAS-1", "?decision=Qualified", "?status=Submitted", "?aiStatus=failed"]) {
    assert.equal(initialSchedule(readListState(search)), "all");
  }
  for (const schedule of ["full_time", "part_time", "all"]) {
    const state = { ...DEFAULT_STATE, schedule, ...clearedFilters() };
    assert.equal(initialSchedule(readListState(writeListState(state))), schedule);
  }
});

test("candidate evidence filters combine with assignment scores and preserve independent sorts", () => {
  const rows = [
    { id: "a", hasResume: true, college: "City College", skills: ["React", "TypeScript"], github: "https://github.com/example", linkedin: "https://linkedin.com/in/example", videoUrl: "https://example.org/video", resumeRecommendation: "Recommended", resumeAiScore: 8, aiScore: 6, submission: {} },
    { id: "b", github: "https://example.org/work", linkedin: "javascript:alert(1)", review: {}, resumeAiScore: 4, aiScore: 9, submission: {} },
    { id: "c" },
  ];
  const filters = { ...DEFAULT_STATE, resume: "yes", videoUrl: "yes", linkedin: "yes", github: "yes", reviewed: "no", college: "city", skill: "script", resumeRecommendation: "Recommended", minResume: "8", maxResume: "8", minAi: "6", maxAi: "6", sort: "resumeAiScore" };
  assert.deepEqual(readListState(writeListState(filters)), filters);
  assert.deepEqual(filterItems(rows, filters), [rows[0]]);
  assert.deepEqual(filterItems(rows, { reviewed: "yes", github: "no", linkedin: "no" }), [rows[1]]);
  assert.deepEqual(filterItems(rows, { resume: "no", videoUrl: "no" }), rows.slice(1));
  assert.deepEqual(filterItems(rows, { minResume: "0" }), rows.slice(0, 2));
  assert.deepEqual(sortItems(rows, "resumeAiScore").map(row => row.id), ["a", "b", "c"]);
  assert.deepEqual(sortItems(rows, "aiScore").map(row => row.id), ["b", "a", "c"]);
  assert.deepEqual(filterChips({ ...filters, ...clearedFilters() }), []);
});

test("bulk qualify: only unreviewed hand-ins, with counts of who would be skipped", () => {
  assert.equal(canBulkQualify(ITEMS[0]), true);
  assert.equal(canBulkQualify(ITEMS[1]), false);
  assert.equal(canBulkQualify(ITEMS[4]), false);
  const plan = bulkQualifyPlan(ITEMS);
  assert.deepEqual(plan.ready.map((item) => item.id), ["a"]);
  assert.equal(plan.notHandedIn, 3);
  assert.equal(plan.reviewed, 1);
});

test("a bulk review reads as bulk, a scorecard review keeps its total", () => {
  assert.equal(bulkReviewLabel({ decision: "Qualified", bulk: true, minResume: 9 }), "Qualified in bulk (résumé ≥ 9)");
  assert.equal(bulkReviewLabel({ decision: "Qualified", bulk: true }), "Qualified in bulk");
  assert.equal(bulkReviewLabel({ decision: "Qualified", total: 27, max: 30 }), "");
  assert.equal(bulkReviewLabel(null), "");
});

test("bulk status changes act once per application, with its version and résumé score", () => {
  const rows = [
    { id: "s1", applicationId: "OL-1", applicationVersion: 3, applicationStatus: "Under Review", name: "Aarav", resumeAiScore: 9.2 },
    { id: "s2", applicationId: "OL-1", applicationVersion: 3, applicationStatus: "Under Review", name: "Aarav" },
    { id: "s3", applicationId: "OL-2", applicationVersion: 1, applicationStatus: "Shortlisted", name: "Neha", resumeAiScore: 8.5 },
  ];
  assert.deepEqual(applicationsOf(rows).map(({ id, version, status, aiScore }) => ({ id, version, status, aiScore })), [
    { id: "OL-1", version: 3, status: "Under Review", aiScore: 9.2 },
    { id: "OL-2", version: 1, status: "Shortlisted", aiScore: 8.5 },
  ]);
});
