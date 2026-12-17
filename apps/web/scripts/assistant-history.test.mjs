import assert from "node:assert/strict";
import test from "node:test";
import { dayLabel, groupChats } from "../src/lib/intern/assistant-history.mjs";

test("chat days change at midnight in India across a year boundary", () => {
  const now = new Date("2026-12-31T18:30:01Z");
  assert.equal(dayLabel("2026-12-31T18:30:00Z", now), "Today");
  assert.equal(dayLabel("2026-12-31T18:29:59Z", now), "Yesterday");
  assert.equal(dayLabel("2026-12-30T18:30:00Z", now), "Yesterday");
  assert.equal(dayLabel("2026-12-30T18:29:59Z", now), "30 Dec 2026");
  assert.equal(dayLabel("not a date", now), "");
  assert.equal(dayLabel(null, now), "");
});

test("history omits empty sections and preserves search order and undated chats", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const first = { id: 1, updatedAt: "2026-12-17T11:00:00Z" };
  const second = { id: 2, updatedAt: "2026-12-17T10:50:00Z" };
  const yesterday = { id: 3, updatedAt: "2026-12-16T10:50:00Z" };
  const old = { id: 4, updatedAt: "2026-12-14T12:00:00Z" };
  const missing = { id: 5 };
  assert.deepEqual(groupChats([first, second, old, missing], now), [
    ["Today", [first, second]], ["Earlier", [old, missing]],
  ]);
  assert.deepEqual(groupChats([yesterday], now), [["Yesterday", [yesterday]]]);
  assert.deepEqual(groupChats([], now), []);
});
