import test from "node:test";
import assert from "node:assert/strict";
import { canRunStandup, nextMeeting, standupCounts, standupDays, standupReady } from "../src/lib/intern/team-standup.mjs";

test("days read naturally", () => {
  assert.equal(standupDays(["mon", "tue", "wed", "thu", "fri"]), "Mon–Fri");
  assert.equal(standupDays(["mon", "wed"]), "Mon, Wed");
});
test("only admins and the team's own mentor see the Standup tab", () => {
  const team = { mentorId: "m1" };
  assert.equal(canRunStandup({ role: "company", staffRole: "admin", id: "a" }, team), true);
  assert.equal(canRunStandup({ role: "company", staffRole: "mentor", id: "m1" }, team), true);
  assert.equal(canRunStandup({ role: "company", staffRole: "mentor", id: "m2" }, team), false);
  assert.equal(canRunStandup({ role: "company", staffRole: "manager", id: "m1" }, team), false);
  // A custom role an admin marked as a mentor role runs its team's standup like the built-in Mentor.
  assert.equal(canRunStandup({ role: "company", staffRole: "ROLE-senior", mentoring: true, id: "m1" }, team), true);
  assert.equal(canRunStandup({ role: "company", staffRole: "ROLE-senior", mentoring: true, id: "m2" }, team), false);
  assert.equal(canRunStandup({ role: "company", staffRole: "mentor" }, {}), false);
});
test("a standup waits for a project and Zoom", () => {
  const ready = { zoomReady: true, team: { status: "Active", memberCount: 3, hasProject: true } };
  assert.equal(standupReady(ready), "");
  assert.match(standupReady({ ...ready, team: { ...ready.team, hasProject: false } }), /project/);
  assert.match(standupReady({ ...ready, zoomReady: false }), /Zoom/);
});
test("a day's line shows totals only once they're final", () => {
  assert.equal(standupCounts({ status: "Ended", final: false }), "Waiting for Zoom’s final list");
  assert.equal(standupCounts({ status: "Ended", final: true, calculatedCounts: { counts: { Present: 3, Absent: 1, Late: 0 } }, unresolvedCount: 1 }), "3 present · 1 absent · 1 not identified");
  assert.equal(standupCounts({ status: "Cancelled", cancelReason: "Holiday" }), "Holiday");
});
test("the dashboard card shows the meeting that's on now, then today's soonest", () => {
  const at = (id, today, status, startAt) => ({ id, next: { today, status, startAt } });
  assert.equal(nextMeeting([at("later", true, "Upcoming", "2026-12-07T10:00Z"), at("now", true, "In progress", "2026-12-07T05:00Z")]).id, "now");
  assert.equal(nextMeeting([at("cancelled", true, "Cancelled", "2026-12-07T04:00Z"), at("next", true, "Upcoming", "2026-12-07T05:00Z")]).id, "next");
  assert.equal(nextMeeting([at("tomorrow", false, "Upcoming", "2026-12-08T04:00Z"), at("today", true, "Upcoming", "2026-12-07T09:00Z")]).id, "today");
  assert.equal(nextMeeting([]), null);
});
