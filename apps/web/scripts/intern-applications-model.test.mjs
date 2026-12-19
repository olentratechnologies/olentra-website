import test from "node:test";
import assert from "node:assert/strict";
import {
  ASSIGNMENT_FILTERS, DEFAULT_STATE, aiBadge, clearedFilters, filterChips, filterCount, invalidDateRange, listParams, pageSummary, readListState,
  scopeFromView, stateFromView, statusTiles, viewFilters, writeListState,
} from "../src/lib/intern/applications-model.mjs";

test("links from other pages still open the right view", () => {
  // The Overview, Analytics and assignment alerts link here with ?status= and ?assignee=me.
  assert.equal(readListState("?status=Shortlisted").status, "Shortlisted");
  assert.equal(readListState("?status=Under%20Review").status, "Under Review");
  assert.equal(readListState("?assignee=me").assignee, "me");
  assert.deepEqual(readListState(""), { ...DEFAULT_STATE });
});

test("the whole list state round-trips through the address bar", () => {
  const state = {
    ...DEFAULT_STATE, status: "Applied", track: "software-engineer", search: "react", sort: "aiScore", dir: "asc", page: 3, size: 50,
    assignee: "unassigned", video: "with", skill: "Python", bookmarked: true, aiRecommendation: "Recommended", aiReviewStatus: "done", aiResume: "with",
    aiScoreMin: "6.5", aiScoreMax: "9", aiReviewedFrom: "2026-12-01", aiReviewedTo: "2026-12-07", dateFrom: "2026-11-01", dateTo: "2026-12-07",
  };
  const query = writeListState(state, "?schedule=part_time&batch=Batch+2");
  assert.match(query, /schedule=part_time/);
  assert.match(query, /batch=Batch\+2/, "the top-bar batch is left alone");
  assert.match(query, /starred=1/);
  assert.deepEqual(readListState(query), state);
  assert.equal(writeListState(DEFAULT_STATE, "?schedule=all"), "?schedule=all", "defaults stay out of links");
});

test("bad address-bar values fall back to defaults", () => {
  const state = readListState("?status=Hired&sort=salary&size=7&page=0&dir=up&video=maybe&aiMin=11&aiMax=x&from=yesterday&ai=Great&aiStatus=lost");
  assert.deepEqual(state, { ...DEFAULT_STATE });
});

test("request parameters match what the page has always sent", () => {
  const params = listParams({ ...DEFAULT_STATE, status: "Applied", track: "se", assignee: "me", bookmarked: true, aiRecommendation: "Maybe", aiScoreMin: "7" }, "full_time", "deb");
  assert.equal(params.schedule, "full_time");
  assert.equal(params.search, "deb", "the debounced search is sent");
  assert.equal(params.programId, "se");
  assert.equal(params.assignee, "me");
  assert.equal(params.bookmarked, true);
  assert.equal(params.aiRecommendation, "Maybe");
  assert.equal(params.aiScoreMin, "7");
  const plain = listParams(DEFAULT_STATE, "all");
  assert.ok(!("schedule" in plain) && !("batch" in plain) && !("assignee" in plain) && !("bookmarked" in plain) && !("aiRecommendation" in plain));
  assert.equal(listParams(DEFAULT_STATE, "part_time", "", "Batch 2").batch, "Batch 2", "the top-bar batch is sent");
  assert.ok(!("batch" in listParams(DEFAULT_STATE, "part_time", "", "all")));
});

test("filter counts, chips and clearing", () => {
  const state = { ...DEFAULT_STATE, search: " ada ", track: "se", status: "Selected", skill: "Figma", bookmarked: true, aiScoreMin: "6", dateFrom: "2026-11-01" };
  assert.equal(filterCount(state), 5, "search and role are not counted as filters");
  const chips = filterChips(state, { programs: [{ id: "se", name: "Software Engineer Intern" }] });
  assert.deepEqual(chips.map((chip) => chip.key), ["search", "track", "status", "skill", "bookmarked", "aiScore", "applied"]);
  assert.equal(chips.find((chip) => chip.key === "aiScore").label, "AI score 6–10");
  assert.deepEqual(chips.find((chip) => chip.key === "applied").patch, { dateFrom: "", dateTo: "" });
  assert.equal(chips.find((chip) => chip.key === "applied").label, "Applied 1 Nov–today");
  const cleared = clearedFilters();
  assert.ok(!("sort" in cleared) && !("size" in cleared), "clearing keeps the sort and page size");
  assert.equal(cleared.status, "all");
  assert.equal(invalidDateRange({ dateFrom: "2026-12-05", dateTo: "2026-12-01" }), true);
  assert.equal(invalidDateRange({ dateFrom: "2026-12-01", dateTo: "" }), false);
});

test("saved views keep the stored format, including older ones", () => {
  const state = { ...DEFAULT_STATE, track: "se", status: "Shortlisted", bookmarked: true, sort: "aiScore", dir: "desc", aiResume: "with" };
  const filters = viewFilters(state, { batch: "Batch 2", schedule: "part_time" });
  assert.equal(filters.programId, "se");
  assert.deepEqual(scopeFromView(filters), { batch: "Batch 2", schedule: "part_time" });
  assert.deepEqual(scopeFromView(viewFilters(state)), { batch: null, schedule: "all" });
  assert.deepEqual(scopeFromView({ batch: "Batch 1" }), { batch: "Batch 1", schedule: null }, "older views kept only a batch");
  assert.equal(filters.sortKey, "aiScore");
  assert.deepEqual(stateFromView(filters), { ...clearedFilters(), track: "se", status: "Shortlisted", bookmarked: true, aiResume: "with", sort: "aiScore", dir: "desc" });
  const older = stateFromView({ aiRecommendation: "pending", bookmarked: "true", status: "Nope" });
  assert.equal(older.aiReviewStatus, "pending");
  assert.equal(older.aiRecommendation, "all");
  assert.equal(older.bookmarked, true);
  assert.equal(older.status, "all");
});

test("status tiles, page summary and AI badges", () => {
  const counts = { statuses: { Applied: 50, "Under Review": 30, Shortlisted: 20, Selected: 10, Joined: 50, Rejected: 40 } };
  const tiles = statusTiles({ total: 200, counts });
  assert.deepEqual(tiles.map((tile) => [tile.id, tile.value, tile.share]), [["all", 200, null], ["Applied", 50, 25], ["Under Review", 30, 15], ["Shortlisted", 20, 10], ["Selected", 10, 5], ["Rejected", 40, 20]]);
  // With a status picked, the list's total shrinks but the per-status counts don't: tiles stay the same.
  assert.deepEqual(statusTiles({ total: 20, counts }).map((tile) => tile.value), tiles.map((tile) => tile.value));
  assert.ok(statusTiles({ total: 20, counts }).every((tile) => tile.share === null || tile.share <= 100));
  assert.equal(statusTiles(null)[0].value, 0);
  assert.equal(pageSummary({ page: 2, size: 25, total: 60 }), "Showing 26–50 of 60");
  assert.equal(pageSummary({ page: 1, size: 25, total: 0 }), "No applications");
  assert.deepEqual(aiBadge({ aiRecommendation: "Strongly recommended", aiScore: 9 }), { label: "Strong", tone: "green", title: "AI review: Strongly recommended (9.0/10)" });
  assert.equal(aiBadge({ aiReviewStatus: "pending" }).pending, true);
  assert.equal(aiBadge({}), null);
});

test("the public assignment filter round-trips through the address bar, request, chips and saved views", () => {
  const state = readListState("?assignment=Qualified&status=Applied");
  assert.equal(state.assignment, "Qualified");
  assert.equal(readListState("?assignment=bogus").assignment, "all");
  assert.equal(writeListState({ ...DEFAULT_STATE, assignment: "to_review" }), "?assignment=to_review");
  assert.equal(writeListState(DEFAULT_STATE), "");
  assert.equal(listParams(state, "all").assignment, "Qualified");
  assert.ok(!("assignment" in listParams(DEFAULT_STATE, "all")));
  assert.equal(filterCount({ ...DEFAULT_STATE, assignment: "On hold" }), 1);
  const chip = filterChips({ ...DEFAULT_STATE, assignment: "Qualified" }).find((item) => item.key === "assignment");
  assert.deepEqual(chip, { key: "assignment", label: "Assignment: Qualified", patch: { assignment: "all" } });
  assert.equal(clearedFilters().assignment, "all");
  assert.equal(viewFilters({ ...DEFAULT_STATE, assignment: "handed_in" }).assignment, "handed_in");
  assert.equal(stateFromView({ assignment: "Not qualified" }).assignment, "Not qualified");
  assert.equal(stateFromView({ assignment: "nope" }).assignment, "all");
  assert.equal(stateFromView({}).assignment, "all");
  assert.deepEqual(Object.keys(ASSIGNMENT_FILTERS), ["handed_in", "to_review", "Qualified", "Not qualified", "On hold"]);
});
