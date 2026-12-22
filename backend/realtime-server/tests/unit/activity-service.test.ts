import { expect, test } from "bun:test";
import { createInternActivity, NOTICE_VERSION } from "../../src/modules/activity/activity.service";
import { authorizeStaff } from "../../src/modules/access/policy";
import { eraseApplicant } from "../../src/modules/privacy/erase";
import { STAFF_PERMISSIONS } from "../../src/modules/staff/staff.service";
import { createTestDirectory } from "../../src/shared/test-scope";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const T0 = Date.parse("2026-12-02T04:30:00.000Z"); // 10:00 IST
const MIN = 60_000, DAY = 86_400_000;

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const manager: Principal = { ...admin, id: "mgr", name: "Ops lead", staffRole: "ops", permissions: ["interns.read", "activity.read"] };
const mentor: Principal = { ...admin, id: "men1", name: "Mentor", staffRole: "mentor", permissions: ["interns.read", "activity.read"] };
const viewer: Principal = { ...admin, id: "view", name: "Viewer", staffRole: "viewer", permissions: ["overview.read"] };
const intern = (applicationId: string): Principal => ({ id: `U-${applicationId}`, role: "intern", name: `${applicationId} Person`, email: `${applicationId}@x.test`, applicationId, sessionVersion: 1 });

/**
 * A1 Asha (Software, active), A2 Bala (Design, active, mentored by men1), A3 Chitra (active, never
 * visits), T1 a test account, S1 selected but not joined. All but S1 have acknowledged the notice.
 */
function setup({ acknowledged = ["A1", "A2", "A3", "T1", "S1"] }: { acknowledged?: string[] } = {}) {
  const store = createMemoryDb();
  let clock = T0;
  store.seed("test_applications", [
    { _id: "A1", name: "Asha Rao", program: "Software Engineer Intern", programId: "swe", status: "Joined", batch: "Batch 1", schedule: "full_time" },
    { _id: "A2", name: "Bala Iyer", program: "Design Intern", programId: "design", status: "Joined", batch: "Batch 1", schedule: "part_time" },
    { _id: "A3", name: "Chitra Nair", program: "Software Engineer Intern", programId: "swe", status: "Joined" },
    { _id: "T1", name: "Test Person", program: "Software Engineer Intern", programId: "swe", status: "Joined", test: true },
    { _id: "S1", name: "Sam Selected", program: "Software Engineer Intern", programId: "swe", status: "Selected" },
  ]);
  store.seed("test_interns", [
    { _id: "I-A1", applicationId: "A1", status: "Active" },
    { _id: "I-A2", applicationId: "A2", status: "Active", mentorId: "men1", batch: "Batch 2" },
    { _id: "I-A3", applicationId: "A3", status: "Active" },
    { _id: "I-T1", applicationId: "T1", status: "Active" },
  ]);
  store.seed("test_projects", [{ _id: "P-1", name: "Orchestrator", team: ["A1"] }]);
  store.seed("test_tasks", [{ _id: "t1", title: "Build login", applicationId: "A1", projectId: "P-1" }]);
  store.seed("test_activity_notices", acknowledged.map(applicationId => ({ _id: `U-${applicationId}`, version: NOTICE_VERSION, acknowledgedAt: new Date(T0 - DAY) })));
  const collection = (name: string) => store.collection(`test_${name}`) as any;
  const make = () => createInternActivity({ collection, tests: createTestDirectory(collection("applications")), now: () => clock });
  const activity = make();
  const rows = (name: string) => store.collection(`test_${name}`).rows as any[];
  const at = (offset: number) => { clock = T0 + offset; };
  const run = (method: string, params: Record<string, unknown>, actor: Principal) => activity.execute(method, params, actor) as Promise<any>;
  return { store, activity, live: activity.live, make, rows, at, run };
}

test("nothing about an intern is saved until they acknowledge the notice", async () => {
  const { live, rows, at, run } = setup({ acknowledged: [] });
  await live.connect("s1", intern("A1"));
  live.report("s1", intern("A1"), { state: "active", path: "/intern/portal/projects/P-1" });
  at(5 * MIN);
  await live.recordAction(intern("A1"), "task.start", { taskId: "t1" });
  await live.recordSignIn(intern("A1"), "password");
  await live.flush();
  await live.settled();
  for (const name of ["activity_events", "activity_sessions", "activity_days"]) expect(rows(name)).toEqual([]);
  // They still count as signed in, but staff don't see where.
  expect(live.rows()[0]).toMatchObject({ applicationId: "A1", acknowledged: false, page: null });
  expect(await run("activity.notice.get", {}, intern("A1"))).toEqual({ acknowledged: false, acknowledgedAt: null, version: NOTICE_VERSION, retentionDays: 90 });

  expect(await run("activity.notice.acknowledge", {}, intern("A1"))).toMatchObject({ acknowledged: true, acknowledgedAt: new Date(T0 + 5 * MIN).toISOString() });
  await live.settled();
  expect(rows("activity_events").map(row => row.label)).toEqual(["Came online", "Acknowledged the portal activity notice", "Opened Project · Orchestrator"]);
  expect(rows("activity_sessions")).toHaveLength(1);
  // Time counts from the acknowledgement on.
  at(7 * MIN);
  await live.flush();
  await live.settled();
  expect(rows("activity_days")[0]).toMatchObject({ day: "2026-12-02", activeMs: 2 * MIN, sessions: 1, pageViews: 1 });
  // Acknowledging again changes nothing.
  await run("activity.notice.acknowledge", {}, intern("A1"));
  await live.settled();
  expect(rows("activity_events")).toHaveLength(3);
});

test("pages, actions and time in the portal are recorded per IST day, and signing out ends the session", async () => {
  const { live, rows, at } = setup();
  await live.connect("s1", intern("A1"));
  live.report("s1", intern("A1"), { state: "active", path: "/intern/portal/projects/P-1" });
  at(2 * MIN);
  live.report("s1", intern("A1"), { state: "idle", path: "/intern/portal/projects/P-1" });
  at(5 * MIN);
  await live.recordAction(intern("A1"), "task.start", { taskId: "t1" });
  await live.recordAction(intern("A1"), "message.send", { applicationId: "A1", body: "a private message" });
  // Not on the list of logged actions.
  await live.recordAction(intern("A1"), "notification.markRead", { ids: [] });
  await live.flush();
  await live.settled();
  const events = rows("activity_events");
  expect(events.map(row => [row.kind, row.label])).toEqual([
    ["online", "Came online"], ["page", "Opened Project · Orchestrator"], ["idle", "Went idle"],
    ["action", "Started task “Build login”"], ["action", "Sent a message to the internship team"],
  ]);
  expect(JSON.stringify(events)).not.toContain("a private message");
  expect(events[3]).toMatchObject({ method: "task.start", refs: { taskId: "t1", projectId: "P-1" }, applicationId: "A1", name: "Asha Rao", test: false });
  expect(rows("activity_days")).toEqual([expect.objectContaining({ _id: "A1:2026-12-02", day: "2026-12-02", activeMs: 2 * MIN, idleMs: 3 * MIN, onlineMs: 5 * MIN, sessions: 1, pageViews: 1, actions: 2 })]);
  expect(rows("activity_sessions")).toEqual([expect.objectContaining({ applicationId: "A1", activeMs: 2 * MIN, idleMs: 3 * MIN, pageViews: 1, actions: 2, endedAt: null })]);

  // Signing out: the tab re-authenticates without a token. After the grace period they are offline.
  at(6 * MIN);
  await live.connect("s1", null);
  at(6 * MIN + 89_000);
  live.tick();
  expect(live.rows()).toHaveLength(1);
  at(6 * MIN + 90_000);
  live.tick();
  await live.flush();
  await live.settled();
  expect(live.rows()).toEqual([]);
  expect(rows("activity_events").at(-1)).toMatchObject({ kind: "offline", label: "Signed out", reason: "signed-out", durationMs: 6 * MIN, occurredAt: new Date(T0 + 6 * MIN) });
  expect(rows("activity_sessions")[0]).toMatchObject({ endedAt: new Date(T0 + 6 * MIN), endReason: "signed-out", activeMs: 2 * MIN, idleMs: 4 * MIN });
});

test("a reload keeps the session, and a restarted server continues it", async () => {
  const { live, make, rows, at } = setup();
  await live.connect("s1", intern("A1"));
  at(MIN);
  live.disconnect("s1");
  at(MIN + 3_000);
  await live.connect("s2", intern("A1"));
  at(2 * MIN);
  live.tick();
  await live.flush();
  await live.settled();
  expect(rows("activity_sessions")).toHaveLength(1);
  expect(rows("activity_events").map(row => row.kind)).toEqual(["online"]);

  // The server restarts: the new process picks up the open session instead of starting another.
  const restarted = make();
  at(2 * MIN + 20_000);
  await restarted.live.connect("s3", intern("A1"));
  await restarted.live.settled();
  expect(rows("activity_sessions")).toHaveLength(1);
  expect(rows("activity_events").map(row => row.kind)).toEqual(["online"]);

  // Coming back much later is a new session.
  const later = make();
  at(3 * 60 * MIN);
  await later.live.connect("s4", intern("A1"));
  await later.live.settled();
  expect(rows("activity_sessions")).toHaveLength(2);
});

test("a restarted server carries on each visit without logging anything again", async () => {
  const { live, make, rows, at } = setup();
  const tab = { state: "idle", path: "/intern/portal/projects/P-1" };
  await live.connect("s1", intern("A1"));
  live.report("s1", intern("A1"), { ...tab, state: "active" });
  at(10 * MIN);
  live.report("s1", intern("A1"), tab);
  at(30 * MIN);
  await live.stop();
  await live.settled();
  const logged = rows("activity_events").map(row => row.kind);
  expect(logged).toEqual(["online", "page", "idle"]);

  at(30 * MIN + 20_000);
  const restarted = make();
  const connecting = restarted.live.connect("s2", intern("A1"));
  restarted.live.report("s2", intern("A1"), tab);
  await connecting;
  await restarted.live.settled();
  expect(rows("activity_events").map(row => row.kind)).toEqual(logged);
  expect(rows("activity_sessions")).toEqual([expect.objectContaining({ pageViews: 1 })]);
  expect(restarted.live.rows()[0]).toMatchObject({
    status: "idle", onlineSince: new Date(T0).toISOString(), statusSince: new Date(T0 + 10 * MIN).toISOString(), page: { label: "Project · Orchestrator" }, pageSince: new Date(T0).toISOString(),
  });

  // Leaving counts the whole visit, and coming back after that is a new one.
  at(40 * MIN);
  restarted.live.disconnect("s2");
  at(40 * MIN + 90_000);
  restarted.live.tick();
  await restarted.live.connect("s3", intern("A1"));
  await restarted.live.settled();
  expect(rows("activity_events").slice(3).map(row => [row.kind, row.durationMs])).toEqual([["offline", 40 * MIN], ["online", undefined]]);
  expect(rows("activity_sessions")).toHaveLength(2);
});

test("the live page gets each person's batch and schedule, and recent idle changes", async () => {
  const { live } = setup();
  for (const applicationId of ["A1", "A2"]) {
    await live.connect(`s-${applicationId}`, intern(applicationId));
    live.report(`s-${applicationId}`, intern(applicationId), { state: "active", path: "/intern/portal/handbook" });
  }
  live.report("s-A1", intern("A1"), { state: "idle", path: "/intern/portal/handbook" });
  await live.settled();
  const frames: any[] = [];
  const snapshot = await live.watch("w", admin, {}, frame => frames.push(JSON.parse(frame)));
  const where = (list: any[]) => Object.fromEntries(list.map(item => [item.applicationId, [item.batch, item.schedule]]));
  // An intern's own batch wins over the one they applied in.
  const expected = { A1: ["Batch 1", "full_time"], A2: ["Batch 2", "part_time"] };
  expect(where(snapshot.online)).toEqual(expected);
  expect(where(snapshot.recent)).toEqual(expected);
  expect(snapshot.recent.map((item: any) => item.kind).sort()).toEqual(["idle", "online", "online", "page", "page"]);
  live.report("s-A2", intern("A2"), { state: "active", path: "/intern/portal/projects" });
  await live.settled();
  expect(frames.find(frame => frame.event === "intern.activity").data.items).toEqual([expect.objectContaining({ applicationId: "A2", kind: "page", batch: "Batch 2", schedule: "part_time" })]);
});

test("staff see only the interns their role and mode allow, live and in the log", async () => {
  const { live, rows, run } = setup();
  const frames: Record<string, any[]> = { admin: [], test: [], mentor: [] };
  const first = await live.watch("w-admin", admin, {}, frame => frames.admin!.push(JSON.parse(frame)));
  await live.watch("w-test", admin, { testMode: true }, frame => frames.test!.push(JSON.parse(frame)));
  const mentorView = await live.watch("w-mentor", mentor, {}, frame => frames.mentor!.push(JSON.parse(frame)));
  expect(first).toMatchObject({ online: [], counts: { online: 0, idle: 0, activeInterns: 3, offline: 3 }, retentionDays: 90 });
  expect(mentorView.counts).toMatchObject({ activeInterns: 1, offline: 1 });
  await expect(live.watch("w-viewer", viewer, {}, () => {})).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(live.watch("w-intern", intern("A1"), {}, () => {})).rejects.toMatchObject({ code: "FORBIDDEN" });

  for (const applicationId of ["A1", "A2", "T1"]) {
    await live.connect(`s-${applicationId}`, intern(applicationId));
    live.report(`s-${applicationId}`, intern(applicationId), { state: "active", path: "/intern/portal/handbook" });
  }
  await live.settled();
  await live.pushPresence();
  const presence = (who: string) => frames[who]!.filter(frame => frame.event === "intern.presence").at(-1)!.data;
  const activity = (who: string) => frames[who]!.filter(frame => frame.event === "intern.activity").flatMap(frame => frame.data.items.map((item: any) => item.applicationId));
  expect(presence("admin").online.map((row: any) => row.applicationId).sort()).toEqual(["A1", "A2"]);
  expect(presence("admin").counts).toMatchObject({ online: 2, idle: 0, activeInterns: 3, offline: 1 });
  expect(presence("test").online.map((row: any) => row.applicationId)).toEqual(["T1"]);
  expect(presence("mentor").online.map((row: any) => row.applicationId)).toEqual(["A2"]);
  expect([...new Set(activity("admin"))].sort()).toEqual(["A1", "A2"]);
  expect([...new Set(activity("test"))]).toEqual(["T1"]);
  expect([...new Set(activity("mentor"))]).toEqual(["A2"]);

  // The same scopes apply to the activity log.
  const names = async (params: Record<string, unknown>, actor: Principal) => [...new Set((await run("activity.feed", params, actor)).items.map((item: any) => item.applicationId))].sort();
  expect(await names({}, admin)).toEqual(["A1", "A2"]);
  expect(await names({ testMode: true }, admin)).toEqual(["T1"]);
  // Test mode is for admins only; anyone else sees real interns.
  expect(await names({ testMode: true }, manager)).toEqual(["A1", "A2"]);
  expect(await names({}, mentor)).toEqual(["A2"]);
  await expect(run("activity.feed", { applicationId: "A1" }, mentor)).rejects.toMatchObject({ code: "FORBIDDEN" });

  // Each view was audited once.
  expect(rows("staff_audit").map(row => [row.action, row.actorId, row.targetId])).toEqual([["activity.viewed", "admin", "live"], ["activity.viewed", "admin", "live:test"], ["activity.viewed", "men1", "live"]]);
  // Unwatched dashboards hear nothing more.
  live.unwatch("w-admin");
  const before = frames.admin!.length;
  await live.connect("s-A1b", intern("A1"));
  await live.pushPresence();
  expect(frames.admin).toHaveLength(before);
});

test("the activity log pages with a cursor and filters by kind, person, role and date", async () => {
  const { live, at, run } = setup();
  await live.connect("s1", intern("A1"));
  for (const [minute, path] of [[1, "/intern/portal/handbook"], [2, "/intern/portal/projects"], [3, "/intern/portal/profile"]] as const) {
    at(minute * MIN);
    live.report("s1", intern("A1"), { state: "active", path });
  }
  await live.recordAction(intern("A1"), "checkin.submit", {});
  at(4 * MIN);
  await live.connect("s2", intern("A2"));
  await live.settled();

  const first = await run("activity.feed", { limit: 2 }, admin);
  expect(first.items.map((item: any) => item.label)).toEqual(["Came online", "Submitted a weekly check-in"]);
  expect(first.items[0]).toMatchObject({ applicationId: "A2", name: "Bala Iyer", kind: "online" });
  const second = await run("activity.feed", { limit: 2, before: first.next }, admin);
  expect(second.items.map((item: any) => item.label)).toEqual(["Opened My Profile", "Opened My Projects"]);
  const rest = await run("activity.feed", { limit: 10, before: second.next }, admin);
  expect(rest.items.map((item: any) => item.label)).toEqual(["Opened Handbook", "Came online"]);
  expect(rest.next).toBeNull();

  expect((await run("activity.feed", { kinds: ["actions"] }, admin)).items.map((item: any) => item.label)).toEqual(["Submitted a weekly check-in"]);
  expect((await run("activity.feed", { search: "asha" }, admin)).items.every((item: any) => item.applicationId === "A1")).toBe(true);
  expect((await run("activity.feed", { programId: "design" }, admin)).items.map((item: any) => item.applicationId)).toEqual(["A2"]);
  expect((await run("activity.feed", { to: "2026-12-01" }, admin)).items).toEqual([]);
  expect((await run("activity.feed", { from: "2026-12-02", to: "2026-12-02" }, admin)).items).toHaveLength(6);
  await expect(run("activity.feed", { before: "not-a-cursor" }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("activity.feed", { from: "2026-12-03", to: "2026-12-01" }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("history adds up days, lists each intern and flags active interns not seen for three days", async () => {
  const { store, run } = setup();
  const day = (applicationId: string, name: string, programId: string, dayKey: string, minutes: number, extra: Record<string, unknown> = {}) => ({
    _id: `${applicationId}:${dayKey}`, day: dayKey, applicationId, accountId: `U-${applicationId}`, name, programId, test: applicationId === "T1",
    onlineMs: minutes * MIN, activeMs: Math.round(minutes * MIN * 0.75), idleMs: Math.round(minutes * MIN * 0.25), sessions: 1, pageViews: 4, actions: 1,
    lastSeenAt: new Date(`${dayKey}T10:00:00.000Z`), ...extra,
  });
  store.seed("test_activity_days", [
    day("A1", "Asha Rao", "swe", "2026-11-30", 60, { sessions: 2 }),
    day("A1", "Asha Rao", "swe", "2026-12-02", 30),
    day("A2", "Bala Iyer", "design", "2026-11-26", 10),
    day("T1", "Test Person", "swe", "2026-12-02", 99),
  ]);
  const result = await run("activity.history", { from: "2026-11-30", to: "2026-12-02" }, admin);
  expect(result.days.map((entry: any) => [entry.day, entry.interns, entry.onlineMs])).toEqual([["2026-11-30", 1, 60 * MIN], ["2026-12-01", 0, 0], ["2026-12-02", 1, 30 * MIN]]);
  expect(result.interns).toEqual([expect.objectContaining({ applicationId: "A1", name: "Asha Rao", daysActive: 2, onlineMs: 90 * MIN, sessions: 3, averageSessionMs: 30 * MIN, actions: 2, pageViews: 8 })]);
  expect(result.totals).toMatchObject({ interns: 1, onlineMs: 90 * MIN, sessions: 3 });
  expect(result.notSeen.map((entry: any) => [entry.applicationId, entry.lastDay, entry.daysAway])).toEqual([["A3", null, null], ["A2", "2026-11-26", 6]]);

  const mine = await run("activity.history", { from: "2026-11-20", to: "2026-12-02" }, mentor);
  expect(mine.interns.map((entry: any) => entry.applicationId)).toEqual(["A2"]);
  expect(mine.notSeen.map((entry: any) => entry.applicationId)).toEqual(["A2"]);
  const testMode = await run("activity.history", { testMode: true }, admin);
  expect(testMode).toMatchObject({ from: "2026-11-26", to: "2026-12-02", interns: [expect.objectContaining({ applicationId: "T1" })], notSeen: [] });
  expect((await run("activity.history", { from: "2026-11-30", to: "2026-12-02", programId: "design" }, admin)).interns).toEqual([]);
  await expect(run("activity.history", { from: "2025-01-01", to: "2026-12-02" }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("activity.history", { from: "2026-02-30" }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("opening a timeline or exporting is audited; reopening within ten minutes is not", async () => {
  const { live, rows, at, run } = setup();
  await live.connect("s1", intern("A1"));
  live.report("s1", intern("A1"), { state: "active", path: "/intern/portal/projects/P-1" });
  await live.settled();
  const timeline = await run("activity.timeline", { applicationId: "A1" }, admin);
  expect(timeline.live).toMatchObject({ applicationId: "A1", status: "online", page: { label: "Project · Orchestrator" } });
  expect(timeline.days).toHaveLength(14);
  expect(timeline.days.at(-1).day).toBe("2026-12-02");
  expect(timeline.sessions).toEqual([expect.objectContaining({ applicationId: "A1", endedAt: null })]);
  expect(timeline.events.map((item: any) => item.label)).toEqual(["Opened Project · Orchestrator", "Came online"]);
  await run("activity.timeline", { applicationId: "A1" }, admin);
  at(11 * MIN);
  await run("activity.timeline", { applicationId: "A1" }, admin);
  expect(rows("staff_audit").filter(row => row.action === "activity.timelineViewed").map(row => [row.actorId, row.targetId])).toEqual([["admin", "A1"], ["admin", "A1"]]);
  await expect(run("activity.timeline", { applicationId: "A1" }, mentor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("activity.timeline", {}, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  const exported = await run("activity.export", { kind: "events", programId: "swe" }, admin);
  expect(exported).toMatchObject({ kind: "events", from: "2026-11-26", to: "2026-12-02", truncated: false });
  expect(exported.rows.map((row: any) => row.label)).toEqual(["Opened Project · Orchestrator", "Came online"]);
  const summary = await run("activity.export", { kind: "summary" }, manager);
  expect(summary.rows).toEqual([expect.objectContaining({ applicationId: "A1", name: "Asha Rao", daysActive: 1, sessions: 1, pageViews: 1 })]);
  expect(rows("staff_audit").filter(row => row.action === "activity.exported").map(row => [row.actorId, row.targetId, row.detail])).toEqual([
    ["admin", "events", { kind: "events", from: "2026-11-26", to: "2026-12-02", rows: 2, truncated: false, filters: { programId: "swe" } }],
    ["mgr", "summary", { kind: "summary", from: "2026-11-26", to: "2026-12-02", rows: 1, truncated: false }],
  ]);
});

test("an admin sets how long activity is kept, and older rows are deleted", async () => {
  const { store, rows, run, activity } = setup();
  await expect(run("activity.settings.save", { retentionDays: 30 }, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("activity.settings.save", { retentionDays: 3 }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("activity.settings.save", { retentionDays: 400 }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(await run("activity.settings.get", {}, manager)).toEqual({ retentionDays: 90, min: 7, max: 365, default: 90 });
  expect(await run("activity.settings.save", { retentionDays: 30 }, admin)).toMatchObject({ retentionDays: 30 });
  expect(rows("staff_audit").filter(row => row.action === "activity.settingsChanged").map(row => row.detail)).toEqual([{ from: 90, to: 30 }]);

  const old = new Date(T0 - 40 * DAY), recent = new Date(T0 - 5 * DAY);
  store.seed("test_activity_events", [{ _id: "AEV-old", occurredAt: old }, { _id: "AEV-new", occurredAt: recent }]);
  store.seed("test_activity_sessions", [{ _id: "ASN-old", lastSeenAt: old, endedAt: old }, { _id: "ASN-open", lastSeenAt: old, endedAt: null }, { _id: "ASN-new", lastSeenAt: recent, endedAt: recent }]);
  store.seed("test_activity_days", [{ _id: "A1:2026-10-23", day: "2026-10-23" }, { _id: "A1:2026-11-27", day: "2026-11-27" }]);
  expect(await activity.runRetention()).toEqual({ events: 1, sessions: 1, days: 1 });
  expect(rows("activity_events").map(row => row._id)).toEqual(["AEV-new"]);
  // An open session is closed by the stale-session job first, then deleted on a later run.
  expect(rows("activity_sessions").map(row => row._id).sort()).toEqual(["ASN-new", "ASN-open"]);
  expect(rows("activity_days").map(row => row._id)).toEqual(["A1:2026-11-27"]);
});

test("sessions a stopped server left open are closed at the moment they were last seen", async () => {
  const { store, live, rows, at, activity } = setup();
  const seen = new Date(T0 - 10 * MIN);
  store.seed("test_activity_sessions", [{ _id: "ASN-stale", accountId: "U-A2", applicationId: "A2", name: "Bala Iyer", programId: "design", test: false, startedAt: new Date(T0 - 70 * MIN), lastSeenAt: seen, endedAt: null }]);
  await live.connect("s1", intern("A1"));
  await live.settled();
  // A1's own session hasn't been saved for five minutes, but A1 is here: it stays open.
  at(5 * MIN);
  expect(await activity.closeStaleSessions()).toBe(1);
  expect(rows("activity_sessions").find(row => row._id === "ASN-stale")).toMatchObject({ endedAt: seen, endReason: "connection-lost" });
  expect(rows("activity_sessions").find(row => row.applicationId === "A1")).toMatchObject({ endedAt: null });
  expect(rows("activity_events").at(-1)).toMatchObject({ kind: "offline", applicationId: "A2", label: "Went offline", reason: "connection-lost", durationMs: 60 * MIN, occurredAt: seen });
  expect(await activity.closeStaleSessions()).toBe(0);
});

test("interns see only their own activity and can't open staff views", async () => {
  const { live, run } = setup();
  for (const applicationId of ["A1", "A2"]) {
    await live.connect(`s-${applicationId}`, intern(applicationId));
    live.report(`s-${applicationId}`, intern(applicationId), { state: "active", path: "/intern/portal/attendance" });
  }
  await live.settled();
  const mine = await run("activity.mine", {}, intern("A1"));
  expect(mine).toMatchObject({ acknowledged: true, retentionDays: 90 });
  expect(mine.days).toHaveLength(14);
  expect(mine.events.length).toBeGreaterThan(0);
  expect(mine.events.every((item: any) => item.applicationId === "A1")).toBe(true);
  expect(mine.sessions).toHaveLength(1);
  await expect(run("activity.history", {}, intern("A1"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("activity.notice.acknowledge", {}, admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("activity.feed", {}, viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("the activity permission gates every staff view, and only admins change retention", async () => {
  expect(STAFF_PERMISSIONS.map(permission => permission.id)).toContain("activity.read");
  for (const method of ["activity.live", "activity.feed", "activity.history", "activity.timeline", "activity.export", "activity.settings.get"]) {
    expect(() => authorizeStaff(method, {}, manager)).not.toThrow();
    expect(() => authorizeStaff(method, {}, viewer)).toThrow("does not allow");
  }
  expect(() => authorizeStaff("activity.settings.save", {}, manager)).toThrow("admin");
  expect(() => authorizeStaff("activity.settings.save", {}, admin)).not.toThrow();

  // Through the domain: staff without the permission are refused, interns read their notice.
  const store = createMemoryDb();
  store.seed("test_applications", [{ _id: "A1", name: "Asha Rao", programId: "swe", status: "Joined" }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  await expect(domain.execute("activity.feed", {}, viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await domain.execute("activity.feed", {}, manager)).toEqual({ items: [], next: null });
  expect(await domain.execute("activity.notice.get", {}, intern("A1"))).toMatchObject({ acknowledged: false, version: NOTICE_VERSION });
});

test("erasing an applicant erases their portal activity and nobody else's", async () => {
  const store = createMemoryDb();
  store.seed("test_applications", [{ _id: "A1", name: "Asha Rao", email: "a1@x.test", status: "Rejected" }, { _id: "A2", name: "Bala Iyer", email: "a2@x.test", status: "Joined" }]);
  store.seed("test_accounts", [{ _id: "U-A1", role: "intern", email: "a1@x.test", applicationId: "A1" }, { _id: "U-A2", role: "intern", email: "a2@x.test", applicationId: "A2" }]);
  for (const applicationId of ["A1", "A2"]) {
    store.seed("test_activity_events", [{ _id: `AEV-${applicationId}`, applicationId, accountId: `U-${applicationId}`, occurredAt: new Date(T0) }]);
    store.seed("test_activity_sessions", [{ _id: `ASN-${applicationId}`, applicationId, accountId: `U-${applicationId}` }]);
    store.seed("test_activity_days", [{ _id: `${applicationId}:2026-12-02`, applicationId, accountId: `U-${applicationId}`, day: "2026-12-02" }]);
    store.seed("test_activity_notices", [{ _id: `U-${applicationId}`, version: NOTICE_VERSION }]);
  }
  const removed = await eraseApplicant({ db: store.db as any, client: store.client as any, prefix: "test_", applicationId: "A1" });
  expect(removed).toMatchObject({ activity_events: 1, activity_sessions: 1, activity_days: 1, activity_notices: 1 });
  for (const name of ["activity_events", "activity_sessions", "activity_days"]) expect(store.collection(`test_${name}`).rows.map(row => row.applicationId)).toEqual(["A2"]);
  expect(store.collection("test_activity_notices").rows.map(row => row._id)).toEqual(["U-A2"]);
});

test("a tab whose intern can't be read is not retried on every frame", async () => {
  const { live, store, at } = setup();
  const reads: string[] = [];
  const applications = store.collection("test_applications");
  const findOne = applications.findOne.bind(applications);
  applications.findOne = async (filter: any, options: any) => { reads.push(String(filter?._id)); return findOne(filter, options); };
  const ghost = { ...intern("A1"), id: "U-ghost", applicationId: "NOPE" };
  await live.connect("s-ghost", ghost);
  for (let i = 0; i < 20; i++) live.report("s-ghost", ghost, { state: "active", path: "/intern/portal" });
  await live.settled();
  expect(reads.filter(id => id === "NOPE")).toHaveLength(1);
  expect(live.rows()).toEqual([]);
  // A minute later it is tried again once.
  at(61_000);
  live.report("s-ghost", ghost, { state: "active", path: "/intern/portal" });
  await new Promise(resolve => setTimeout(resolve, 0));
  await live.settled();
  expect(reads.filter(id => id === "NOPE")).toHaveLength(2);
});
