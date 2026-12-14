import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE, badRange, clearedFilters, exportTable, filterChips, istDayStart, queryParams, readState, writeState } from "../src/lib/intern/email-log-model.mjs";

test("filters round-trip through the address bar; unknown values fall back", () => {
  const state = { status: "failed", kind: "Custom email", q: "ana@", from: "2026-12-01", to: "2026-12-14", page: 3, size: 100 };
  assert.deepEqual(readState(writeState(state)), state);
  assert.equal(writeState(DEFAULT_STATE), "");
  assert.deepEqual(readState("?status=bogus&size=7&page=-2&from=2026-13-40"), { ...DEFAULT_STATE });
});

test("the server gets India-time day bounds, with the To day included", () => {
  assert.equal(istDayStart("2026-12-14"), "2026-12-13T18:30:00.000Z");
  assert.equal(istDayStart("2026-12-14", true), "2026-12-14T18:30:00.000Z");
  assert.equal(istDayStart("nope"), "");
  assert.deepEqual(queryParams({ ...DEFAULT_STATE, status: "failed", kind: "Offer", from: "2026-12-14", to: "2026-12-14" }, "  bob "), {
    status: "failed", kind: "Offer", q: "bob", from: "2026-12-13T18:30:00.000Z", to: "2026-12-14T18:30:00.000Z", page: 1, pageSize: 50,
  });
  assert.deepEqual(queryParams(DEFAULT_STATE), { page: 1, pageSize: 50 });
});

test("chips show each filter in use and clear it; a backwards range is flagged", () => {
  const chips = filterChips({ ...DEFAULT_STATE, status: "sent", kind: "Shortlisted", from: "2026-12-01" });
  assert.deepEqual(chips.map((chip) => chip.label), ["Status: Sent", "Type: Shortlisted", "Dates: 2026-12-01 to …"]);
  assert.deepEqual(chips[2].patch, { from: "", to: "" });
  assert.deepEqual(clearedFilters(), { status: "all", kind: "", q: "", from: "", to: "" });
  assert.equal(badRange({ from: "2026-12-14", to: "2026-12-01" }), true);
  assert.equal(badRange({ from: "2026-12-01", to: "" }), false);
});

test("the CSV lists each email in India time with its applicant and error", () => {
  const { headers, rows } = exportTable([{ at: "2026-12-14T06:30:00.000Z", kind: "Offer", label: "Internship offer", to: "ana@x.test", applicantName: "Ana", applicationId: "OL-1", status: "failed", error: "Bounced" }]);
  assert.equal(headers.length, rows[0].length);
  assert.deepEqual(rows[0].slice(1), ["Offer", "Internship offer", "ana@x.test", "Ana", "OL-1", "Failed", "Bounced"]);
  assert.match(rows[0][0], /14\/12\/2026, 12:00/);
});
