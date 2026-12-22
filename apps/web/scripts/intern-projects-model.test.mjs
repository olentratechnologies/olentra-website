import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE, clearedFilters, dueState, filterChips, listParams, otherBatchNote, readListState, selectEveryone, statusTabs, writeListState } from "../src/lib/intern/projects-model.mjs";

test("list state round-trips and drops bad values", () => {
  const state = { ...DEFAULT_STATE, status: "In review", role: "software-engineer", search: "crm", sort: "due", noBatch: "1", page: 2, size: 18 };
  assert.deepEqual(readListState(writeListState(state)), state);
  assert.equal(writeListState(DEFAULT_STATE), "");
  assert.deepEqual(readListState("?sort=x&size=10&page=0"), { ...DEFAULT_STATE });
});

test("request parameters carry the sort as field and direction", () => {
  assert.deepEqual(listParams({ ...DEFAULT_STATE, sort: "due", role: "seo" }, "crm"), { search: "crm", query: "", programId: "seo", status: "all", sortField: "dueOn", sortDirection: "asc", page: 1, pageSize: 9 });
});

test("status tabs follow the work order and add up", () => {
  const tabs = statusTabs({ statuses: { Completed: 1, "In progress": 2, Archived: 1, Planning: 1 } });
  assert.deepEqual(tabs.map((tab) => [tab.value, tab.count]), [["all", 5], ["Planning", 1], ["In progress", 2], ["Completed", 1], ["Archived", 1]]);
  assert.equal(statusTabs(null)[0].count, undefined);
});

test("due dates warn near the end and stop once completed", () => {
  const now = Date.parse("2026-12-08T06:00:00Z");
  assert.deepEqual(dueState({ dueOn: "2026-12-06" }, now), { label: "2 days overdue", tone: "danger" });
  assert.deepEqual(dueState({ dueOn: "2026-12-08" }, now), { label: "Due today", tone: "danger" });
  assert.deepEqual(dueState({ dueOn: "2026-12-09" }, now), { label: "Due tomorrow", tone: "warning" });
  assert.deepEqual(dueState({ dueOn: "2026-12-20" }, now), { label: "12 days left", tone: "neutral" });
  assert.equal(dueState({ dueOn: "2026-12-01", status: "Completed" }, now), null);
});

test("interns from another batch are named, and only when the project has a batch", () => {
  const picked = [{ name: "Asha", batch: "Batch 2" }, { name: "Ravi", batch: "Batch 1" }, { name: "Unknown" }];
  assert.equal(otherBatchNote("Batch 2", picked), "Not in Batch 2: Ravi (Batch 1). You can still add them; the project stays under Batch 2.");
  assert.equal(otherBatchNote("", picked), "");
  assert.equal(otherBatchNote("Batch 2", [picked[0]]), "");
  assert.match(otherBatchNote("Batch 3", Array.from({ length: 5 }, (_, i) => ({ name: `P${i}`, batch: "Batch 1" }))), /P2 \(Batch 1\), and 2 more\./);
});

test("select all keeps earlier picks, skips repeats and stops at the limit", () => {
  assert.deepEqual(selectEveryone(["a"], ["a", "b", "c", "b"], 100), { ids: ["a", "b", "c"], added: 2, left: 0 });
  assert.deepEqual(selectEveryone(["a", "b"], ["c", "d", "e"], 3), { ids: ["a", "b", "c"], added: 1, left: 2 });
  assert.deepEqual(selectEveryone(["a"], ["a"], 100), { ids: ["a"], added: 0, left: 0 });
});

test("chips clear one filter each", () => {
  const chips = filterChips({ ...DEFAULT_STATE, search: "x", status: "Planning", role: "seo" }, [{ id: "seo", name: "SEO Intern" }]);
  assert.deepEqual(chips.map((chip) => chip.label), ["“x”", "Planning", "SEO Intern"]);
  assert.deepEqual(filterChips({ ...DEFAULT_STATE, ...clearedFilters() }), []);
});
