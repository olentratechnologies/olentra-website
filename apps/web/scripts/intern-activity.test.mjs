import test from "node:test";
import assert from "node:assert/strict";
import {
  HEARTBEAT_MS, IDLE_AFTER_MS, activityEventCsv, activitySummaryCsv, createPresenceReporter, dayLabel, eventMatchesKinds,
  formatDuration, inLiveScope, istDay, istTime, mergeEvents, shiftDay, shortDuration, timeAgo,
} from "../src/lib/intern/activity.mjs";

function reporter(options = {}) {
  let clock = Date.parse("2026-12-02T04:30:00.000Z");
  const sent = [];
  const instance = createPresenceReporter({ send: frame => sent.push(frame), now: () => clock, ...options });
  return { instance, sent, advance: ms => { clock += ms; } };
}

test("a tab reports its page, goes idle after five quiet minutes and is active again on input", () => {
  const { instance, sent, advance } = reporter();
  assert.equal(instance.tick(), false, "nothing is sent before the tab knows its page");
  instance.setPath("/intern/portal/projects");
  assert.deepEqual(sent, [{ state: "active", path: "/intern/portal/projects" }]);
  advance(IDLE_AFTER_MS - 1000);
  instance.tick();
  assert.deepEqual(sent.at(-1), { state: "active", path: "/intern/portal/projects" }, "still active (a heartbeat)");
  advance(1000);
  instance.tick();
  assert.deepEqual(sent.at(-1), { state: "idle", path: "/intern/portal/projects" });
  // Input while active costs nothing; while idle it reports straight away.
  instance.input();
  assert.deepEqual(sent.at(-1), { state: "active", path: "/intern/portal/projects" });
  const count = sent.length;
  instance.input();
  assert.equal(sent.length, count);
});

test("hiding the tab is idle at once; showing it again is active", () => {
  const { instance, sent } = reporter();
  instance.setPath("/intern/portal");
  instance.setVisible(false);
  assert.deepEqual(sent.at(-1), { state: "idle", path: "/intern/portal" });
  instance.input();
  assert.deepEqual(sent.at(-1), { state: "idle", path: "/intern/portal" }, "input in a hidden tab doesn't make it active");
  instance.setVisible(true);
  assert.deepEqual(sent.at(-1), { state: "active", path: "/intern/portal" });
});

test("unchanged state is repeated once a minute as a heartbeat, and page changes are sent at once", () => {
  const { instance, sent, advance } = reporter();
  instance.setPath("/intern/portal");
  advance(HEARTBEAT_MS - 1);
  instance.input();
  instance.tick();
  assert.equal(sent.length, 1);
  advance(1);
  instance.tick();
  assert.equal(sent.length, 2);
  instance.setPath("/intern/portal/handbook");
  assert.deepEqual(sent.at(-1), { state: "active", path: "/intern/portal/handbook" });
  assert.equal(instance.resend(), true);
  assert.equal(sent.length, 4);
  instance.stop();
  instance.setPath("/intern/portal/profile");
  assert.equal(sent.length, 4, "a stopped reporter sends nothing");
});

test("durations, relative times and IST times read naturally", () => {
  assert.equal(formatDuration(20_000), "under a minute");
  assert.equal(formatDuration(45 * 60_000), "45 min");
  assert.equal(formatDuration(65 * 60_000), "1 h 05 min");
  assert.equal(formatDuration(12 * 3_600_000), "12 h");
  assert.equal(shortDuration(0), "—");
  assert.equal(shortDuration(30_000), "<1m");
  assert.equal(shortDuration(125 * 60_000), "2h 05m");
  const now = Date.parse("2026-12-02T10:00:00.000Z");
  assert.equal(timeAgo(now - 30_000, now), "just now");
  assert.equal(timeAgo(now - 4 * 60_000, now), "4 min ago");
  assert.equal(timeAgo(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(timeAgo(now - 49 * 3_600_000, now), "2 days ago");
  assert.equal(timeAgo("nonsense", now), "—");
  // 18:30 UTC is midnight in India.
  assert.equal(istDay("2026-12-01T18:29:00.000Z"), "2026-12-01");
  assert.equal(istDay("2026-12-01T18:30:00.000Z"), "2026-12-02");
  assert.match(istTime("2026-12-02T04:30:00.000Z"), /^10:00\s?am$/i);
  assert.equal(shiftDay("2026-12-01", -1), "2026-11-30");
  assert.equal(dayLabel("2026-12-02", { weekday: false }), "2 Dec");
});

test("the activity log filters follow the server's groups", () => {
  assert.equal(eventMatchesKinds({ kind: "offline" }, ["sessions"]), true);
  assert.equal(eventMatchesKinds({ kind: "idle" }, ["signin", "sessions", "pages", "actions"]), false);
  assert.equal(eventMatchesKinds({ kind: "active" }, ["idle"]), true);
  assert.equal(eventMatchesKinds({ kind: "unknown" }, ["pages"]), false);
});

test("live rows and entries follow the chosen batch and schedule", () => {
  const row = { batch: "Batch 2", schedule: "full_time" };
  assert.equal(inLiveScope(row), true);
  assert.equal(inLiveScope(row, { batch: "Batch 2", schedule: "full_time" }), true);
  assert.equal(inLiveScope(row, { batch: "Batch 1", schedule: "all" }), false);
  assert.equal(inLiveScope(row, { batch: "all", schedule: "part_time" }), false);
  // Known to be in no batch: only under "all". Not told: kept.
  assert.equal(inLiveScope({ batch: "", schedule: "" }, { batch: "Batch 2" }), false);
  assert.equal(inLiveScope({}, { batch: "Batch 2", schedule: "part_time" }), true);
});

test("pushed entries merge newest first without duplicates", () => {
  const a = { id: "AEV-1", at: "2026-12-02T04:30:00.000Z" }, b = { id: "AEV-2", at: "2026-12-02T04:31:00.000Z" }, c = { id: "AEV-3", at: "2026-12-02T04:32:00.000Z" };
  assert.deepEqual(mergeEvents([b, a], [c, b]).map(item => item.id), ["AEV-3", "AEV-2", "AEV-1"]);
  assert.deepEqual(mergeEvents([a, b, c], [], 2).map(item => item.id), ["AEV-3", "AEV-2"]);
});

test("exports put IST dates and minutes in their own columns, with role names", () => {
  const programs = [{ id: "swe", name: "Software Engineer Intern" }];
  const events = activityEventCsv([{ at: "2026-12-02T04:30:00.000Z", name: "Asha Rao", applicationId: "A1", programId: "swe", kind: "offline", label: "Went offline", durationMs: 65 * 60_000 }], programs);
  assert.deepEqual(events.headers.slice(0, 3), ["Date (IST)", "Time (IST)", "Intern"]);
  assert.equal(events.rows[0][0], "2026-12-02");
  assert.deepEqual(events.rows[0].slice(2), ["Asha Rao", "A1", "Software Engineer Intern", "offline", "Went offline", "", 65]);
  const summary = activitySummaryCsv([{ name: "Asha Rao", applicationId: "A1", programId: "gone", daysActive: 3, onlineMs: 90 * 60_000, activeMs: 60 * 60_000, idleMs: 30 * 60_000, sessions: 3, averageSessionMs: 30 * 60_000, pageViews: 12, actions: 4, lastSeenAt: null }], programs);
  assert.deepEqual(summary.rows[0], ["Asha Rao", "A1", "gone", 3, 90, 60, 30, 3, 30, 12, 4, ""]);
});
