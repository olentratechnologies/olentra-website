import { expect, test } from "bun:test";
import { createPresenceRegistry, type PresenceEvent, type PresenceIdentity } from "../../src/modules/activity/presence-registry";

const T0 = Date.parse("2026-12-02T04:30:00.000Z"); // 10:00 IST
const MIN = 60_000;
const person = (overrides: Partial<PresenceIdentity> = {}): PresenceIdentity => ({
  accountId: "U-A1", applicationId: "A1", name: "Asha Rao", programId: "swe", program: "Software Engineer Intern", stage: "Joined", internStatus: "Active",
  mentorId: null, test: false, acknowledged: true, projects: { "P-1": "Orchestrator" }, ...overrides,
});
const kinds = (events: PresenceEvent[]) => events.map(event => event.kind);

test("a tab coming online, moving between pages and going idle", () => {
  const registry = createPresenceRegistry();
  expect(kinds(registry.connect("s1", person(), T0))).toEqual(["online"]);
  const page = registry.report("s1", { state: "active", path: "/intern/portal/projects/P-1?x=1" }, T0 + 1000);
  expect(page).toEqual([expect.objectContaining({ kind: "page", page: { path: "/intern/portal/projects/P-1", label: "Project · Orchestrator", projectId: "P-1" } })]);
  // The same page again is not a new visit; junk is ignored.
  expect(registry.report("s1", { state: "active", path: "/intern/portal/projects/P-1" }, T0 + 2000)).toEqual([]);
  expect(registry.report("s1", { state: "asleep", path: "/elsewhere" }, T0 + 3000)).toEqual([]);
  expect(kinds(registry.report("s1", { state: "idle", path: "/intern/portal/projects/P-1" }, T0 + 5 * MIN))).toEqual(["idle"]);
  const [row] = registry.rows(T0 + 6 * MIN);
  expect(row).toMatchObject({ applicationId: "A1", status: "idle", connected: true, tabs: 1, onlineSince: new Date(T0).toISOString(), statusSince: new Date(T0 + 5 * MIN).toISOString(), page: { label: "Project · Orchestrator" } });
});

test("an intern with several tabs is online while any tab is active, and on the active tab's page", () => {
  const registry = createPresenceRegistry();
  registry.connect("s1", person(), T0);
  registry.report("s1", { state: "active", path: "/intern/portal/handbook" }, T0);
  registry.connect("s2", person(), T0 + 1000);
  registry.report("s2", { state: "active", path: "/intern/portal/projects" }, T0 + 2000);
  // The handbook tab goes to the background: still online, and the page stays the active tab's.
  expect(registry.report("s1", { state: "idle", path: "/intern/portal/handbook" }, T0 + 3000)).toEqual([]);
  expect(registry.rows(T0 + 3000)[0]).toMatchObject({ status: "online", tabs: 2, page: { label: "My Projects" } });
  expect(kinds(registry.report("s2", { state: "idle" }, T0 + 4000))).toEqual(["idle"]);
  // Closing the active tab leaves the other tab's page.
  registry.report("s2", { state: "active" }, T0 + 5000);
  const closed = registry.disconnect("s2", T0 + 6000);
  expect(kinds(closed)).toEqual(["idle", "page"]);
  expect(registry.rows(T0 + 6000)[0]).toMatchObject({ status: "idle", tabs: 1, page: { label: "Handbook" } });
});

test("a reload inside the grace period keeps the session; after it the intern goes offline when they left", () => {
  const registry = createPresenceRegistry({ graceMs: 90_000, silentMs: 60 * MIN });
  registry.connect("s1", person(), T0);
  expect(registry.disconnect("s1", T0 + MIN)).toEqual([]);
  expect(registry.rows(T0 + MIN + 5000)[0]).toMatchObject({ connected: false, tabs: 0 });
  expect(registry.connect("s2", person(), T0 + MIN + 5000)).toEqual([]);
  expect(registry.tick(T0 + 10 * MIN)).toEqual([]);
  registry.disconnect("s2", T0 + 10 * MIN, "signed-out");
  expect(registry.tick(T0 + 11 * MIN)).toEqual([]);
  const [offline] = registry.tick(T0 + 10 * MIN + 90_000);
  expect(offline).toMatchObject({ kind: "offline", at: T0 + 10 * MIN, reason: "signed-out", since: T0 });
  expect(registry.rows(T0 + 12 * MIN)).toEqual([]);
});

test("a tab that stops reporting counts as idle", () => {
  const registry = createPresenceRegistry({ silentMs: 150_000 });
  registry.connect("s1", person(), T0);
  expect(registry.tick(T0 + 140_000)).toEqual([]);
  expect(kinds(registry.tick(T0 + 151_000))).toEqual(["idle"]);
  expect(kinds(registry.report("s1", { state: "active" }, T0 + 200_000))).toEqual(["active"]);
});

test("time is accrued per IST day in the state it was spent, and only once acknowledged", () => {
  const registry = createPresenceRegistry();
  // 23:56 IST: two minutes active, then idle across midnight.
  const late = Date.parse("2026-12-01T18:26:00.000Z");
  registry.connect("s1", person(), late);
  registry.report("s1", { state: "idle" }, late + 2 * MIN);
  const [flush] = registry.drain(late + 10 * MIN);
  expect(flush!.days).toEqual([{ day: "2026-12-01", activeMs: 2 * MIN, idleMs: 2 * MIN }, { day: "2026-12-02", activeMs: 0, idleMs: 6 * MIN }]);
  expect(flush!.lastSeenAt).toBe(late + 10 * MIN);
  // Nothing new since: only the session's heartbeat would follow (no session here, so nothing).
  expect(registry.drain(late + 10 * MIN)).toEqual([]);

  const quiet = createPresenceRegistry();
  quiet.connect("s9", person({ acknowledged: false }), T0);
  expect(quiet.drain(T0 + 5 * MIN)).toEqual([]);
  expect(quiet.rows(T0 + 5 * MIN)[0]).toMatchObject({ acknowledged: false, page: null });
  quiet.report("s9", { path: "/intern/portal/profile" }, T0 + 5 * MIN);
  expect(quiet.rows(T0 + 5 * MIN)[0]!.page).toBeNull();
  // Acknowledging starts the clock from that moment.
  quiet.acknowledge("U-A1", T0 + 6 * MIN);
  expect(quiet.drain(T0 + 8 * MIN)[0]!.days).toEqual([{ day: "2026-12-02", activeMs: 2 * MIN, idleMs: 0 }]);
});

test("time while disconnected doesn't count, and offline accounts are flushed once more", () => {
  const registry = createPresenceRegistry({ graceMs: 90_000 });
  registry.connect("s1", person(), T0);
  registry.disconnect("s1", T0 + MIN);
  registry.connect("s2", person(), T0 + MIN + 60_000);
  registry.disconnect("s2", T0 + 3 * MIN);
  registry.tick(T0 + 3 * MIN + 90_000);
  const [flush] = registry.drain(T0 + 10 * MIN);
  expect(flush!.days).toEqual([{ day: "2026-12-02", activeMs: 2 * MIN, idleMs: 0 }]);
  expect(flush!.lastSeenAt).toBe(T0 + 3 * MIN);
  expect(registry.drain(T0 + 11 * MIN)).toEqual([]);
});

test("refreshing a tab's sign-in changes nothing, and a flood of frames is capped", () => {
  const registry = createPresenceRegistry();
  registry.connect("s1", person(), T0);
  registry.report("s1", { state: "idle" }, T0 + 1000);
  expect(registry.connect("s1", person({ name: "Asha R." }), T0 + 2000)).toEqual([]);
  expect(registry.rows(T0 + 2000)[0]).toMatchObject({ status: "idle", name: "Asha R." });
  let pages = 0;
  for (let i = 0; i < 40; i++) pages += registry.report("s1", { state: "active", path: i % 2 ? "/intern/portal/profile" : "/intern/portal/handbook" }, T0 + 3000).filter(event => event.kind === "page").length;
  expect(pages).toBeLessThanOrEqual(20);
  expect(registry.report("unknown", { state: "active" }, T0)).toEqual([]);
});
