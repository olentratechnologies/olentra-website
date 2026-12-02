import test from "node:test";
import assert from "node:assert/strict";
import { assignmentExport, labelledColumns } from "../src/lib/intern/assignment-export.mjs";

const engineer = {
  name: "Asha Rao", email: "asha@example.test", program: "Software Engineer Intern", status: "Reviewed", sentAt: "2026-12-01T04:00:00.000Z", dueAt: "2026-12-02T04:00:00.000Z", openedAt: "2026-12-01T05:00:00.000Z",
  deliverables: [{ id: "videoUrl", label: "Video link", type: "video" }, { id: "liveUrl", label: "Live website link", type: "website" }, { id: "repoUrl", label: "Public GitHub repository", type: "github" }],
  criteria: [{ id: "frontend", label: "3D & frontend quality" }, { id: "communication", label: "Communication in the video" }],
  submission: { videoUrl: "https://loom.test/a", liveUrl: "https://asha.test", repoUrl: "https://github.com/asha/site", notes: "Contact form works", submittedAt: "2026-12-01T20:00:00.000Z", late: false },
  review: { scores: { frontend: 5, communication: 4 }, total: 9, max: 10, decision: "Qualified", notes: "Strong", reviewerName: "Admin" },
};
const seo = {
  name: "Vikram Shah", email: "vikram@example.test", program: "SEO & Organic Growth Intern", status: "Submitted late", sentAt: "2026-12-01T04:00:00.000Z", dueAt: "2026-12-02T04:00:00.000Z", openedAt: null,
  deliverables: [{ id: "auditUrl", label: "SEO audit link", type: "link" }, { id: "topFixes", label: "Top three fixes", type: "text" }],
  // Same id as the engineer's "communication", but a different criterion.
  criteria: [{ id: "audit", label: "SEO audit quality" }, { id: "communication", label: "Clarity of the write-up" }],
  submission: { auditUrl: "https://docs.test/audit", topFixes: "Titles, speed, schema", notes: "", submittedAt: "2026-12-02T06:00:00.000Z", late: true },
  review: null,
};
const notHandedIn = { name: "Meera Iyer", email: "meera@example.test", program: "SEO & Organic Growth Intern", status: "Opened", sentAt: "2026-12-01T04:00:00.000Z", dueAt: "2026-12-02T04:00:00.000Z", deliverables: seo.deliverables, criteria: seo.criteria, submission: null, review: null };

test("labelled columns are the union of labels in first-seen order, blank where a row has none", () => {
  const result = labelledColumns([
    [{ label: "A", value: 1 }, { label: "B", value: "b" }],
    [{ label: "C", value: "c" }, { label: "A", value: "" }],
    [],
  ]);
  assert.deepEqual(result.labels, ["A", "B", "C"]);
  assert.deepEqual(result.rows, [[1, "b", ""], ["", "", "c"], ["", "", ""]]);
  // Two items with one label in the same row share the cell instead of one being dropped.
  assert.deepEqual(labelledColumns([[{ label: "Link", value: "one" }, { label: "Link", value: "two" }]]).rows, [["one\ntwo"]]);
});

test("the assignments export uses each row's own hand-in items and scoring criteria", () => {
  const { headers, rows } = assignmentExport([engineer, seo, notHandedIn]);
  assert.deepEqual(headers, [
    "Intern", "Email", "Program", "Status", "Sent", "Due", "Opened", "Submitted", "Late",
    "Video link", "Live website link", "Public GitHub repository", "SEO audit link", "Top three fixes",
    "Notes",
    "3D & frontend quality", "Communication in the video", "SEO audit quality", "Clarity of the write-up",
    "Total", "Out of", "Decision", "Review notes", "Reviewed by",
  ]);
  for (const row of rows) assert.equal(row.length, headers.length);
  const cell = (row, header) => rows[row][headers.indexOf(header)];
  // The engineer's links land in the engineer's columns and the SEO columns stay blank, and the other way round.
  assert.equal(cell(0, "Video link"), "https://loom.test/a");
  assert.equal(cell(0, "Public GitHub repository"), "https://github.com/asha/site");
  assert.equal(cell(0, "SEO audit link"), "");
  assert.equal(cell(1, "Video link"), "");
  assert.equal(cell(1, "SEO audit link"), "https://docs.test/audit");
  assert.equal(cell(1, "Top three fixes"), "Titles, speed, schema");
  assert.equal(cell(1, "Late"), "Yes");
  // Scores are matched by the criterion's label, so two roles' "communication" ids don't share a column.
  assert.equal(cell(0, "Communication in the video"), 4);
  assert.equal(cell(0, "Clarity of the write-up"), "");
  assert.equal(cell(0, "Total"), 9);
  assert.equal(cell(0, "Out of"), 10);
  assert.equal(cell(0, "Decision"), "Qualified");
  assert.equal(cell(1, "Communication in the video"), "");
  // Not reviewed yet: no total, and nothing for it to be out of.
  assert.equal(cell(1, "Total"), "");
  assert.equal(cell(1, "Out of"), "");
  // Nothing handed in yet: every hand-in, score and review cell is blank.
  assert.ok(rows[2].slice(headers.indexOf("Opened")).every((value) => value === ""));
});

test("each total says what it is out of, because roles score on different numbers of criteria", () => {
  const criteria = (count) => Array.from({ length: count }, (_, index) => ({ id: `c${index + 1}`, label: `Criterion ${index + 1}` }));
  const reviewed = (count, total, review = {}) => ({ name: "Intern", email: "intern@example.test", criteria: criteria(count), submission: null, review: { scores: {}, total, decision: "Qualified", ...review } });
  const { headers, rows } = assignmentExport([reviewed(6, 25, { max: 30 }), reviewed(5, 22, { max: 25 }), reviewed(5, 20)]);
  const pair = (row) => [rows[row][headers.indexOf("Total")], rows[row][headers.indexOf("Out of")]];
  assert.equal(headers.indexOf("Out of"), headers.indexOf("Total") + 1);
  assert.deepEqual(pair(0), [25, 30]);
  assert.deepEqual(pair(1), [22, 25]);
  // A review saved without its maximum is out of five points for each of its own criteria.
  assert.deepEqual(pair(2), [20, 25]);
});

test("a role-only export has no Software Engineer columns, and older rows fall back to the original items", () => {
  const { headers } = assignmentExport([seo]);
  assert.ok(!headers.some((header) => /video|github|website|3D/i.test(header)));
  assert.deepEqual(headers.slice(9, 16), ["SEO audit link", "Top three fixes", "Notes", "SEO audit quality", "Clarity of the write-up", "Total", "Out of"]);
  const legacy = assignmentExport([{ name: "Old Row", email: "old@example.test", submission: { videoUrl: "https://v.test", liveUrl: "https://l.test", repoUrl: "https://github.com/o/r" }, review: { scores: { frontend: 3 }, total: 3 } }]);
  assert.deepEqual(legacy.headers.slice(9, 12), ["Video link", "Live website link", "Public GitHub repository"]);
  assert.deepEqual(legacy.rows[0].slice(9, 12), ["https://v.test", "https://l.test", "https://github.com/o/r"]);
  assert.equal(legacy.rows[0][legacy.headers.indexOf("3D & frontend quality")], 3);
  // The original assignment is scored on six criteria.
  assert.equal(legacy.rows[0][legacy.headers.indexOf("Out of")], 30);
  assert.deepEqual(assignmentExport([]).rows, []);
});
