import test from "node:test";
import assert from "node:assert/strict";
import {
  CSV_HEADERS, DEFAULT_STATE, csvRows, filterChips, internTimeline, pageSummary, readListState, rowActions, shapeIntern, writeListState,
} from "../src/lib/intern/interns-model.mjs";

// 7 Dec 2026, 10:00 India time.
const NOW = Date.parse("2026-12-07T04:30:00Z");

test("rows take the person fields from the application", () => {
  const row = shapeIntern({ id: "INT-1", applicationId: "A-1", status: "Active", batch: "Batch 2", application: { id: "A-1", name: "Asha Rao", email: "asha@example.com", program: "Software Engineer Intern", programId: "se", schedule: "full_time" }, projects: [{ id: "P", name: "Portal" }] });
  assert.equal(row.id, "INT-1", "the intern id wins over the application id");
  assert.equal(row.name, "Asha Rao");
  assert.equal(row.programId, "se");
  assert.equal(row.schedule, "full_time");
  assert.deepEqual(shapeIntern({ id: "X" }).projects, []);
  assert.equal(shapeIntern({ id: "X" }).name, "Intern");
});

test("the internship timeline counts India-time days", () => {
  assert.deepEqual(
    (({ state, day, total, label }) => ({ state, day, total, label }))(internTimeline({ status: "Active", startOn: "2026-11-26", endOn: "2026-12-25" }, NOW)),
    { state: "running", day: 12, total: 30, label: "Day 12 of 30" },
  );
  assert.equal(internTimeline({ status: "Active", startOn: "2026-11-10", endOn: "2026-12-09" }, NOW).label, "Ends in 2 days");
  assert.equal(internTimeline({ status: "Active", startOn: "2026-11-10", endOn: "2026-12-07" }, NOW).label, "Last day today");
  assert.equal(internTimeline({ status: "Active", startOn: "2026-12-08", endOn: "2027-01-07" }, NOW).label, "Starts tomorrow");
  assert.equal(internTimeline({ status: "Active", startOn: "2026-12-12" }, NOW).state, "upcoming");
  assert.equal(internTimeline({ status: "Completed", startOn: "2026-10-01", endOn: "2026-10-31" }, NOW).label, "Ended 31 Oct");
  assert.equal(internTimeline({ status: "Completed", startOn: "2026-11-20", endOn: "2026-12-19", completedOn: "2026-12-05T10:00:00Z" }, NOW).label, "Ended 5 Dec");
  assert.equal(internTimeline({ status: "Completed", startOn: "2026-11-20", endOn: "2026-12-19" }, NOW).label, "Completed", "no future end date");
  const dropped = internTimeline({ status: "Dropped", startOn: "2026-11-20", endOn: "2026-12-19" }, NOW);
  assert.deepEqual([dropped.label, dropped.tone, dropped.total], ["Left before finishing", "danger", null], "no made-up leaving date");
  assert.equal(internTimeline({ status: "Active", startOn: "2026-12-01" }, NOW).label, "Day 7");
  assert.equal(internTimeline({ status: "Active" }, NOW).state, "unknown");
  const running = internTimeline({ status: "Active", startOn: "2026-11-26", endOn: "2026-12-25" }, NOW);
  assert.equal(running.percent, 40);
});

test("list state round-trips through the address bar and keeps other parameters", () => {
  assert.deepEqual(readListState(""), { ...DEFAULT_STATE });
  const state = { status: "active", search: "asha", track: "se", sort: "batch", dir: "desc", page: 3, size: 50 };
  const query = writeListState(state, "?schedule=full_time&batch=Batch+2");
  assert.match(query, /schedule=full_time/);
  assert.match(query, /batch=Batch\+2/, "the top-bar batch is left alone");
  assert.deepEqual(readListState(query), state);
  assert.equal(writeListState(DEFAULT_STATE, "?schedule=all"), "?schedule=all", "defaults are left out");
  assert.equal(writeListState(DEFAULT_STATE, ""), "");
  const bad = readListState("?status=everyone&sort=salary&size=7&page=-2&dir=sideways");
  assert.deepEqual(bad, { ...DEFAULT_STATE });
  assert.equal(readListState("?status=PAUSED").status, "paused");
});

test("filter chips, page summary and CSV rows", () => {
  const chips = filterChips({ search: " asha ", track: "se" }, [{ id: "se", name: "Software Engineer Intern" }]);
  assert.deepEqual(chips.map((chip) => chip.key), ["search", "track"]);
  assert.equal(chips[1].label, "Software Engineer Intern");
  assert.equal(pageSummary({ page: 2, size: 25, total: 60 }), "Showing 26–50 of 60");
  assert.equal(pageSummary({ page: 3, size: 25, total: 60 }), "Showing 51–60 of 60");
  assert.equal(pageSummary({ page: 1, size: 25, total: 0 }), "No interns");
  const rows = csvRows([{ name: "Asha", email: "a@example.com", program: "SE", schedule: "part_time", batch: "B2", startOn: "2026-12-01", endOn: "2026-12-31", projects: [{ name: "P1" }, { name: "P2" }], mentorName: "Priya", status: "Active" }]);
  assert.equal(rows[0].length, CSV_HEADERS.length);
  assert.deepEqual(rows[0].slice(3, 8), ["Part-time", "B2", "2026-12-01", "2026-12-31", "P1; P2"]);
});

test("row actions follow the role and the intern's status", () => {
  const ids = (intern, access) => rowActions(intern, access).map((action) => action.id);
  const admin = { isAdmin: true, canApplications: true, canMessage: true, canStanding: true };
  assert.deepEqual(ids({ status: "Active" }, admin), ["details", "profile", "message", "checkins", "standing", "complete", "drop"]);
  assert.deepEqual(ids({ status: "Paused" }, admin).slice(-1), ["drop"], "paused interns can't be marked completed");
  assert.deepEqual(ids({ status: "Completed" }, admin).filter((id) => ["complete", "drop", "reactivate"].includes(id)), []);
  assert.deepEqual(ids({ status: "Dropped" }, admin).slice(-2), ["complete", "reactivate"]);
  assert.equal(rowActions({ status: "Paused" }, admin).find((action) => action.id === "standing").label, "Resume or review standing");
  assert.deepEqual(ids({ status: "Active" }, { canStanding: true }), ["details", "checkins", "standing"], "only admins change status");
  assert.equal(rowActions({ status: "Active" }, admin).find((action) => action.id === "drop").danger, true);
});
