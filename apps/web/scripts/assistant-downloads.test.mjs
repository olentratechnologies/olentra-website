import test from "node:test";
import assert from "node:assert/strict";
import { downloadTable, teamsCsv } from "../src/lib/intern/assistant-downloads.mjs";

test("every kind of download becomes a named CSV with as many cells as headers", () => {
  const programs = [{ id: "se", name: "Software Engineer" }];
  const files = [
    downloadTable({ kind: "teams", name: "olentra-teams", rows: [{ team: "Falcons", member: "Asha", projects: "API" }] }, programs),
    downloadTable({ kind: "activity_summary", name: "summary", rows: [{ applicationId: "OL-1", name: "Asha", programId: "se", onlineMs: 60000, activeMs: 0, idleMs: 0, sessions: 1, pageViews: 2, actions: 3 }] }, programs),
    downloadTable({ kind: "activity_events", name: "log", rows: [{ id: "ACE-1", at: "2026-12-20T06:00:00.000Z", kind: "page", label: "Opened Dashboard", name: "Asha", programId: "se" }] }, programs),
  ];
  for (const file of files) {
    assert.match(file.name, /\.csv$/);
    assert.equal(file.rows.length, 1);
    assert.equal(file.rows[0].length, file.headers.length);
    assert.ok(file.rows[0].some(cell => String(cell).includes("Asha")));
  }
  assert.match(files[0].name, /^olentra-teams-\d{4}-\d\d-\d\d\.csv$/);
});

test("the teams file keeps the columns the Teams page exports", () => {
  assert.deepEqual(teamsCsv([]).headers, ["Team", "Batch", "Program", "Status", "Member", "Email", "College", "GitHub", "Team lead", "Mentor", "Projects"]);
});
