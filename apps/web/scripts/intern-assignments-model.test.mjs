import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STATE, assignmentTiles, clearedFilters, deadlineState, decisionAllowed, filterChips, filterItems, handedIn, isWebLink, nextToReview,
  outsideNotice, pageOf, readListState, scorecard, sortItems, tileSelected, timeLeft, writeListState,
} from "../src/lib/intern/assignments-model.mjs";

const H = 3_600_000, NOW = Date.parse("2026-12-07T10:00:00Z");
const row = (id, name, status, extra = {}) => ({ id, name, email: `${id}@example.com`, program: "Software Engineer Intern", status, dueAt: new Date(NOW + 10 * H).toISOString(), ...extra });
const ITEMS = [
  row("a", "Aditi", "Not opened"),
  row("b", "Bilal", "Opened", { dueAt: new Date(NOW + 3 * H).toISOString() }),
  row("c", "Chitra", "Submitted", { submission: { videoUrl: "https://v.example.com" } }),
  row("d", "Dev", "Submitted late", { submission: { videoUrl: "https://v.example.com" }, program: "Business Development Intern" }),
  row("e", "Esha", "Reviewed", { submission: {}, review: { decision: "Qualified", total: 27, max: 30 } }),
  row("f", "Farhan", "Reviewed", { review: { decision: "Not qualified", total: 4, max: 15 } }),
  row("g", "Gita", "Missed", { dueAt: new Date(NOW - 2 * H).toISOString() }),
];

test("list state round-trips through the address bar and drops bad values", () => {
  const state = { ...DEFAULT_STATE, status: "review", decision: "On hold", search: "react", sort: "deadline", page: 2, size: 50, review: "ASM-1" };
  const query = writeListState(state, "?schedule=part_time");
  assert.match(query, /schedule=part_time/);
  assert.deepEqual(readListState(query), state);
  assert.equal(writeListState(DEFAULT_STATE, "?schedule=all"), "?schedule=all");
  assert.deepEqual(readListState("?status=Lost&decision=Maybe&sort=x&size=3&page=0"), { ...DEFAULT_STATE });
});

test("filters cover status groups, decisions and search", () => {
  const ids = (list) => list.map((item) => item.id);
  assert.deepEqual(ids(filterItems(ITEMS, { status: "waiting" })), ["a", "b"]);
  assert.deepEqual(ids(filterItems(ITEMS, { status: "review" })), ["c", "d"]);
  assert.deepEqual(ids(filterItems(ITEMS, { decision: "Qualified" })), ["e"]);
  assert.deepEqual(ids(filterItems(ITEMS, {}, "  BUSINESS ")), ["d"]);
  assert.deepEqual(ids(filterItems(ITEMS, { status: "Missed" }, "gita")), ["g"]);
});

test("sorting and paging", () => {
  assert.deepEqual(sortItems(ITEMS, "deadline").map((item) => item.id).slice(0, 2), ["g", "b"]);
  assert.deepEqual(sortItems(ITEMS, "score").map((item) => item.id).slice(0, 2), ["e", "f"]);
  assert.deepEqual(sortItems(ITEMS, "newest").map((item) => item.id), ITEMS.map((item) => item.id), "keeps the server's order");
  const page = pageOf(ITEMS, 9, 3);
  assert.deepEqual([page.page, page.pages, page.rows.map((item) => item.id)], [3, 3, ["g"]]);
  assert.deepEqual(pageOf([], 4, 10), { rows: [], page: 1, pages: 1 });
});

test("tiles add up and each applies one filter", () => {
  const data = { total: 7, counts: { "Not opened": 1, Opened: 1, Submitted: 1, "Submitted late": 1, Reviewed: 2, Missed: 1 }, decisions: { Qualified: 1, "Not qualified": 1 } };
  const tiles = assignmentTiles(data);
  assert.deepEqual(tiles.map((tile) => tile.value), [7, 2, 2, 1, 1]);
  assert.equal(tiles[2].footnote, "1 handed in late");
  assert.equal(tiles[4].footnote, "50% of reviewed");
  assert.equal(tileSelected(tiles[4], { status: "all", decision: "Qualified" }), true);
  assert.equal(tileSelected(tiles[0], { status: "all", decision: "Qualified" }), false);
  assert.deepEqual(assignmentTiles(null).map((tile) => tile.value), [0, 0, 0, 0, 0]);
});

test("chips clear one filter each", () => {
  const chips = filterChips({ ...DEFAULT_STATE, search: "x", status: "waiting", decision: "On hold" });
  assert.deepEqual(chips.map((chip) => chip.label), ["“x”", "Waiting for hand-in", "Decision: On hold"]);
  assert.deepEqual(filterChips({ ...DEFAULT_STATE, ...clearedFilters() }), []);
});

test("deadlines warn in the last hours and stop once handed in", () => {
  assert.equal(timeLeft(new Date(NOW + 5 * H + 20 * 60_000).toISOString(), NOW), "5h 20m left");
  assert.equal(timeLeft(new Date(NOW - 3 * H).toISOString(), NOW), "3h 0m overdue");
  assert.equal(timeLeft(new Date(NOW + 72 * H).toISOString(), NOW), "3d left");
  assert.deepEqual(deadlineState(ITEMS[0], NOW), { label: "10h 0m left", tone: "neutral" });
  assert.equal(deadlineState(ITEMS[1], NOW).tone, "warning");
  assert.equal(deadlineState(ITEMS[6], NOW).tone, "danger");
  assert.equal(deadlineState(ITEMS[2], NOW), null);
  assert.equal(deadlineState(ITEMS[5], NOW), null);
});

test("hand-in items follow each assignment's own setup", () => {
  const original = handedIn({ submission: { videoUrl: "https://v", repoUrl: "https://github.com/x/y" } });
  assert.deepEqual(original.map((entry) => [entry.short, entry.long]), [["Video", "Video walkthrough"], ["Repo", "GitHub repository"]]);
  const custom = handedIn({ deliverables: [{ id: "deck", label: "Slide deck", type: "link" }, { id: "why", label: "Why", type: "text" }], submission: { deck: "https://d", why: "Because" } });
  assert.deepEqual(custom.map((entry) => entry.short), ["Slide deck", "Why"]);
  assert.equal(handedIn({}).length, 0);
  assert.equal(isWebLink("https://x"), true);
  assert.equal(isWebLink("javascript:alert(1)"), false);
});

test("the scorecard needs every criterion and a decision; no hand-in allows only Not qualified", () => {
  const criteria = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
  assert.deepEqual(scorecard(criteria, { a: 4 }, "Qualified"), { total: 4, max: 10, complete: false, missing: ["B"] });
  assert.equal(scorecard(criteria, { a: 4, b: 5 }, "").complete, false);
  assert.equal(scorecard(criteria, { a: 4, b: 5 }, "On hold").complete, true);
  assert.equal(decisionAllowed({ submission: null }, "Qualified"), false);
  assert.equal(decisionAllowed({ submission: null }, "Not qualified"), true);
  assert.equal(decisionAllowed({ submission: {} }, "On hold"), true);
});

test("next to review skips the current one and wraps around", () => {
  assert.equal(nextToReview(ITEMS, "c").id, "d");
  assert.equal(nextToReview(ITEMS, "d").id, "c");
  assert.equal(nextToReview(ITEMS.filter((item) => item.id !== "c"), "d"), null);
  assert.equal(nextToReview(ITEMS, "").id, "c");
});

test("a link outside the schedule says where it is", () => {
  const notice = outsideNotice("full_time", { name: "Varun", scheduleId: "part_time" });
  assert.equal(notice.message, "Varun’s assignment is part-time, so it wasn’t opened in full-time assignments.");
  assert.deepEqual(notice.open, { view: "part_time", label: "Open it in Part-time assignments" });
  assert.match(outsideNotice("all", null, { testMode: true }).message, /real records rather than Test mode/);
  assert.equal(outsideNotice("all", { name: "Varun", batch: "Batch 1" }, { batch: "Batch 2" }).batch.name, "Batch 1");
});
