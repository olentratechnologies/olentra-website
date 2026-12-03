import { expect, test } from "bun:test";
import type { Principal } from "./domain";
import { createSlackAccess, MEMBERS_MAX_AGE_MS } from "../../src/modules/slack/slack-access";
import { SLACK_SCOPES, SlackError, slackMember, type SlackClient } from "../../src/modules/slack/slack-client";
import { stillInterning } from "../../src/modules/lifecycle/still-interning";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@olentra.test", applicationId: null, sessionVersion: 1 };
const mentor: Principal = { ...admin, id: "mentor", staffRole: "mentor", name: "Meena Mentor" };
const silent = { warn: () => {} };

/** A Slack user object as Slack sends it (users.list, team_join, user_change). */
function user(id: string, email: string | null, { realName = "", displayName = "", updated = 1, deleted = false, bot = false, owner = false } = {}) {
  return { id, name: (email || id).split("@")[0], deleted, is_bot: bot, is_owner: owner, updated, profile: { ...(email ? { email } : {}), real_name: realName, display_name: displayName } };
}

const SLACK_MEMBERS = [
  user("U0FARAH", "farah@intern.test", { realName: "Farah Formal", displayName: "farah", updated: 10 }),
  user("U0DINA", "dina@intern.test", { realName: "Dina D" }),
  user("U0GONE", "gone@intern.test", { realName: "Gita Gone", deleted: true }),
  user("U0TESS", "tess@intern.test", { realName: "Tess Test" }),
  user("U0RAHUL", "rahul@college.test", { realName: "Rahul Kumar" }),
  user("U0SAM", "sam@olentra.test", { realName: "Sam Staff" }),
  user("U0OWNER", "founder@olentra.test", { realName: "Olive Owner", owner: true }),
  user("U0ZED", "zed@elsewhere.test", { realName: "Zed" }),
  user("U0BOT", null, { realName: "Portal Bot", bot: true }),
  user("U0LEFT", "left@elsewhere.test", { realName: "Long Gone", deleted: true }),
];

/** A stand-in Slack workspace that remembers what it was asked. */
function fakeSlack({ members = SLACK_MEMBERS, teamId = "T1", scopes = [...SLACK_SCOPES] as string[] | null, userGroups = true } = {}) {
  let list = members.map(member => slackMember(member)!);
  let down = false;
  const calls = { auth: 0, list: 0 };
  const client = {
    async authTest() {
      calls.auth++;
      if (down) throw new SlackError("Checking the Slack connection failed (unreachable).", "unreachable", 0);
      return { teamId, team: "Olentra", url: "https://olentra.slack.com/", botUserId: "UBOT", botName: "olentra_portal", botId: "B1", scopes };
    },
    async listMembers() {
      calls.list++;
      if (down) throw new SlackError("Listing Slack members failed: Slack couldn't be reached (timed out).", "unreachable", 0);
      return list.map(member => ({ ...member }));
    },
    async userGroupsAvailable() { return userGroups; },
  } as unknown as SlackClient;
  return { client, calls, setMembers: (next: any[]) => { list = next.map(member => slackMember(member)!); }, setDown: (value: boolean) => { down = value; } };
}

/**
 * farah: full-time, formal offer accepted, not onboarded yet (no intern record), in Slack.
 * ishan: part-time, active intern, not in Slack.
 * dina: dropped, still in Slack.        gone: completed, Slack account deactivated.
 * nobody: completed, never in Slack.    declined: never accepted, not managed here.
 * rahul: active, in Slack under another email.  test-intern: a test account, in Slack.
 */
function setup({ teamId = "T1" as string | null, slackTeam = "T1", scopes = [...SLACK_SCOPES] as string[] | null, userGroups = true, extraApps = [] as any[], extraOffers = [] as any[], nudgeDelayMs = null as number | null } = {}) {
  const store = createMemoryDb();
  store.seed("applications", [
    { _id: "farah", name: "Farah Formal", email: "Farah@Intern.test", schedule: "full_time", status: "Selected", program: "Software Engineer Intern", batch: "Batch 1" },
    { _id: "ishan", name: "Ishan Instant", email: "ishan@intern.test", schedule: "part_time", status: "Joined", program: "Software Engineer Intern", batch: "Batch 1" },
    { _id: "dina", name: "Dina Dropped", email: "dina@intern.test", schedule: "part_time", status: "Joined", program: "SEO Intern" },
    { _id: "gone", name: "Gita Gone", email: "gone@intern.test", schedule: "full_time", status: "Joined", program: "SEO Intern" },
    { _id: "nobody", name: "Nora Nobody", email: "nobody@intern.test", schedule: "full_time", status: "Joined" },
    { _id: "declined", name: "Dev Declined", email: "dev@intern.test", schedule: "full_time", status: "Declined" },
    { _id: "rahul", name: "Rahul Kumar", email: "rahul.k@gmail.test", schedule: "part_time", status: "Joined", program: "Business Development Intern" },
    { _id: "test-intern", name: "Tess Test", email: "tess@intern.test", schedule: "full_time", status: "Joined", test: true },
    ...extraApps,
  ]);
  store.seed("offers", [
    { _id: "o1", applicationId: "farah", status: "Accepted", startOn: "2026-12-07" },
    { _id: "o2", applicationId: "ishan", status: "Accepted", route: "instant" },
    { _id: "o3", applicationId: "dina", status: "Accepted", route: "direct" },
    { _id: "o4", applicationId: "gone", status: "Accepted" },
    { _id: "o5", applicationId: "nobody", status: "Accepted" },
    { _id: "o6", applicationId: "declined", status: "Declined" },
    { _id: "o7", applicationId: "rahul", status: "Accepted" },
    { _id: "o8", applicationId: "test-intern", status: "Accepted" },
    ...extraOffers,
  ]);
  store.seed("interns", [
    { _id: "INT-2", applicationId: "ishan", status: "Active", startOn: "2026-12-01", batch: "Batch 2" },
    { _id: "INT-3", applicationId: "dina", status: "Dropped" },
    { _id: "INT-4", applicationId: "gone", status: "Completed" },
    { _id: "INT-5", applicationId: "nobody", status: "Completed" },
    { _id: "INT-7", applicationId: "rahul", status: "Active" },
    { _id: "INT-8", applicationId: "test-intern", status: "Active" },
  ]);
  store.seed("accounts", [
    { _id: "staff-sam", role: "company", email: "Sam@Olentra.test", name: "Sam Staff" },
    { _id: "acct-zed", role: "intern", email: "zed@elsewhere.test", name: "Zed" },
  ]);
  const slack = fakeSlack({ teamId: slackTeam, scopes, userGroups });
  let clock = Date.parse("2026-12-03T10:00:00Z");
  const access = createSlackAccess({ collection: name => store.collection(name) as any, slack: slack.client, teamId, now: () => clock, logger: silent, nudgeDelayMs });
  const list = async (params: Record<string, unknown> = {}) => access.execute("slack.list", { pageSize: 100, ...params }, admin);
  const item = async (applicationId: string) => (await list()).items.find((entry: any) => entry.applicationId === applicationId);
  const app = (applicationId: string) => store.collection("applications").rows.find(row => row._id === applicationId)!;
  return { store, slack, access, list, item, app, tick: (ms: number) => { clock += ms; } };
}

test("the sync links interns to Slack accounts by email and shows who needs action", async () => {
  const { access, list, store } = setup();
  expect(await access.reconcile({ force: true })).toEqual({ syncedAt: "2026-12-03T10:00:00.000Z", members: 7, linked: 4, access: { added: 0, removed: 0, errors: 0, waiting: 0, removalsWaiting: 0, paused: 0 }, invited: 0, messages: { sent: 0, failed: 0, welcomed: 0, farewells: 0 } });
  const result = await list();
  const byId = Object.fromEntries(result.items.map((entry: any) => [entry.applicationId, entry]));
  expect(Object.keys(byId).sort()).toEqual(["dina", "farah", "gone", "ishan", "rahul"]);
  expect(byId.farah).toMatchObject({ status: "in_slack", email: "farah@intern.test", eligible: true, startOn: "2026-12-07", internStatus: null, slack: { id: "U0FARAH", name: "farah", email: "farah@intern.test", linkedBy: "email", linkedOn: "2026-12-03T10:00:00.000Z", deactivated: false } });
  expect(byId.ishan).toMatchObject({ status: "not_in_slack", batch: "Batch 2", startOn: "2026-12-01", slack: null });
  expect(byId.dina).toMatchObject({ status: "should_deactivate", eligible: false, slack: { id: "U0DINA" } });
  // A deactivated account still matches, so the list shows they've been offboarded.
  expect(byId.gone).toMatchObject({ status: "deactivated", eligible: false, slack: { id: "U0GONE", deactivated: true } });
  expect(byId.rahul).toMatchObject({ status: "not_in_slack" });
  expect(result).toMatchObject({ enabled: true, total: 5, syncedAt: "2026-12-03T10:00:00.000Z", syncError: null, workspaceUrl: "https://olentra.slack.com/", counts: { all: 5, statuses: { should_deactivate: 1, not_in_slack: 2, deactivated: 1, in_slack: 1 } } });
  expect(result.items[0].applicationId).toBe("dina");
  // Test accounts only appear in Test mode.
  expect((await list({ testMode: true })).items.map((entry: any) => [entry.applicationId, entry.status])).toEqual([["test-intern", "in_slack"]]);
  expect(store.collection("staff_audit").rows.map(row => [row.action, row.targetId, row.actorName, row.detail.by])).toEqual([
    ["slack.linked", "farah", "Slack sync", "email"], ["slack.linked", "dina", "Slack sync", "email"], ["slack.linked", "gone", "Slack sync", "email"], ["slack.linked", "test-intern", "Slack sync", "email"],
  ]);
  // Bots, and deactivated people nobody is linked to, aren't kept.
  const kept = store.collection("slack_state").rows.find(row => row._id === "members")!.members.map((member: any) => member.id);
  expect(kept).not.toContain("U0BOT");
  expect(kept).not.toContain("U0LEFT");
  // A second sync changes nothing.
  expect(await access.reconcile({ force: true })).toMatchObject({ linked: 0 });
  expect(store.collection("staff_audit").rows).toHaveLength(4);
});

test("filters by schedule, status and search", async () => {
  const { access, list } = setup();
  await access.reconcile({ force: true });
  expect((await list({ schedule: "part_time" })).items.map((entry: any) => entry.applicationId).sort()).toEqual(["dina", "ishan", "rahul"]);
  expect((await list({ status: "not_in_slack" })).items.map((entry: any) => entry.applicationId).sort()).toEqual(["ishan", "rahul"]);
  const searched = await list({ search: "farah" });
  expect(searched.items.map((entry: any) => entry.applicationId)).toEqual(["farah"]);
  expect(searched.counts.all).toBe(1);
  expect((await list({ pageSize: 2, page: 2 })).items).toHaveLength(2);
});

test("events link a new joiner, show a deactivation and ignore late or repeated copies", async () => {
  const { access, item, store } = setup();
  await access.reconcile({ force: true });
  const join = { eventId: "Ev1", teamId: "T1", eventTime: 1, event: { type: "team_join", user: user("U0ISHAN", "Ishan@Intern.test", { realName: "Ishan Instant", updated: 50 }) } };
  expect(await access.ingest(join)).toEqual({ stored: true });
  expect(await access.ingest(join)).toEqual({ duplicate: true });
  expect(store.collection("slack_events").rows).toHaveLength(1);
  await access.reconcile({ quick: true });
  expect(await item("ishan")).toMatchObject({ status: "in_slack", slack: { id: "U0ISHAN", linkedBy: "email" } });
  // Applied events keep no personal details.
  expect(store.collection("slack_events").rows[0]).toMatchObject({ _id: "Ev1", type: "team_join", status: "processed" });
  expect(store.collection("slack_events").rows[0]!.member).toBeUndefined();

  await access.ingest({ eventId: "Ev2", teamId: "T1", eventTime: 2, event: { type: "user_change", user: user("U0ISHAN", "ishan@intern.test", { realName: "Ishan I.", deleted: true, updated: 60 }) } });
  // An older copy of the profile arriving late doesn't undo it.
  await access.ingest({ eventId: "Ev3", teamId: "T1", eventTime: 3, event: { type: "user_change", user: user("U0ISHAN", "ishan@intern.test", { updated: 55 }) } });
  await access.reconcile({ quick: true });
  expect(await item("ishan")).toMatchObject({ status: "deactivated", eligible: true, slack: { name: "Ishan I.", deactivated: true } });

  // Events this version doesn't act on are kept briefly as ignored, without the member.
  await access.ingest({ eventId: "Ev4", teamId: "T1", eventTime: 4, event: { type: "member_joined_channel", user: "U0ISHAN", channel: "C1" } });
  expect(store.collection("slack_events").rows.find(row => row._id === "Ev4")).toMatchObject({ status: "ignored" });

  // Reactivated in Slack: back to in_slack.
  await access.ingest({ eventId: "Ev5", teamId: "T1", eventTime: 5, event: { type: "user_change", user: user("U0ISHAN", "ishan@intern.test", { realName: "Ishan I.", updated: 70 }) } });
  await access.reconcile({ quick: true });
  expect(await item("ishan")).toMatchObject({ status: "in_slack", slack: { deactivated: false } });
});

test("a stored event is applied on its own within seconds", async () => {
  const { access, item } = setup({ nudgeDelayMs: 5 });
  await access.reconcile({ force: true });
  await access.ingest({ eventId: "Ev1", teamId: "T1", eventTime: 1, event: { type: "team_join", user: user("U0ISHAN", "ishan@intern.test", { updated: 50 }) } });
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(await item("ishan")).toMatchObject({ status: "in_slack" });
});

test("an admin links and unlinks by hand, and an unlinked account isn't matched again", async () => {
  const { access, item, app, store } = setup();
  await access.reconcile({ force: true });
  // Rahul uses another email in Slack.
  expect(await access.execute("slack.link", { applicationId: "rahul", slackUserId: "U0RAHUL" }, admin)).toEqual({ linked: true, applicationId: "rahul", slackUserId: "U0RAHUL" });
  expect(await item("rahul")).toMatchObject({ status: "in_slack", slack: { id: "U0RAHUL", linkedBy: "staff", email: "rahul@college.test" } });
  expect(store.collection("staff_audit").rows.at(-1)).toMatchObject({ action: "slack.linked", targetId: "rahul", actorName: "Asha Admin", detail: { slackUserId: "U0RAHUL", by: "staff" } });
  // One Slack account belongs to one person.
  await expect(access.execute("slack.link", { applicationId: "ishan", slackUserId: "U0RAHUL" }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(access.execute("slack.link", { applicationId: "ishan", slackUserId: "U0NOBODY" }, admin)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(access.execute("slack.link", { applicationId: "declined", slackUserId: "U0ZED" }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(access.execute("slack.link", { applicationId: "ishan", slackUserId: "nope" }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  expect(await access.execute("slack.unlink", { applicationId: "farah" }, admin)).toEqual({ unlinked: true, applicationId: "farah", removals: 0 });
  await access.reconcile({ force: true });
  expect(await item("farah")).toMatchObject({ status: "not_in_slack", slack: null });
  const unmatched = await access.execute("slack.unmatched", {}, admin);
  expect(unmatched.items.find((member: any) => member.id === "U0FARAH")).toMatchObject({ kind: "unknown", suggestions: [{ applicationId: "farah", name: "Farah Formal" }] });
  // Linking by hand again clears the "don't match" note.
  await access.execute("slack.link", { applicationId: "farah", slackUserId: "U0FARAH" }, admin);
  expect(await item("farah")).toMatchObject({ status: "in_slack", slack: { linkedBy: "staff" } });
  expect(app("farah").slackUnlinked).toBeUndefined();
  await expect(access.execute("slack.unlink", { applicationId: "ishan" }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(store.collection("staff_audit").rows.filter(row => row.action === "slack.unlinked").map(row => [row.targetId, row.detail.slackUserId])).toEqual([["farah", "U0FARAH"]]);
});

test("one person with applications for two roles shares one Slack account", async () => {
  const { access, list } = setup({
    extraApps: [{ _id: "farah-seo", name: "Farah Formal", email: "farah@intern.test", schedule: "part_time", status: "Selected", program: "SEO Intern" }],
    extraOffers: [{ _id: "o9", applicationId: "farah-seo", status: "Accepted" }],
  });
  await access.reconcile({ force: true });
  const rows = (await list({ search: "farah" })).items.map((entry: any) => [entry.applicationId, entry.status, entry.slack?.id]);
  expect(rows.sort()).toEqual([["farah", "in_slack", "U0FARAH"], ["farah-seo", "in_slack", "U0FARAH"]]);
});

test("unmatched Slack members are split into unknown (with suggestions), staff and ignored", async () => {
  const { access } = setup();
  await access.reconcile({ force: true });
  const unknown = await access.execute("slack.unmatched", {}, admin);
  expect(unknown.counts).toEqual({ unknown: 2, staff: 2, ignored: 0 });
  expect(unknown.items).toEqual([
    { id: "U0RAHUL", name: "Rahul Kumar", realName: "Rahul Kumar", email: "rahul@college.test", guest: false, kind: "unknown", suggestions: [{ applicationId: "rahul", name: "Rahul Kumar", email: "rahul.k@gmail.test", program: "Business Development Intern" }] },
    { id: "U0ZED", name: "Zed", realName: "Zed", email: "zed@elsewhere.test", guest: false, kind: "unknown", suggestions: [] },
  ]);
  expect(unknown).toMatchObject({ total: 2, enabled: true, syncedAt: "2026-12-03T10:00:00.000Z" });
  // Staff: a staff account's email (any case), or a Slack owner or admin.
  expect((await access.execute("slack.unmatched", { show: "staff" }, admin)).items.map((member: any) => member.id)).toEqual(["U0OWNER", "U0SAM"]);

  expect(await access.execute("slack.ignore", { slackUserId: "U0ZED" }, admin)).toEqual({ slackUserId: "U0ZED", ignored: true });
  const afterIgnore = await access.execute("slack.unmatched", { show: "ignored" }, admin);
  expect(afterIgnore.counts).toEqual({ unknown: 1, staff: 2, ignored: 1 });
  expect(afterIgnore.items.map((member: any) => member.id)).toEqual(["U0ZED"]);
  await access.execute("slack.ignore", { slackUserId: "U0ZED", ignored: false }, admin);
  expect((await access.execute("slack.unmatched", { search: "zed" }, admin)).items.map((member: any) => member.id)).toEqual(["U0ZED"]);
  await expect(access.execute("slack.ignore", { slackUserId: "" }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("the overview reports the workspace, missing permissions, the plan and counts", async () => {
  const { access } = setup({ scopes: ["users:read", "users:read.email"], userGroups: false });
  const overview = await access.execute("slack.overview", { refresh: true }, admin);
  expect(overview).toMatchObject({
    enabled: true,
    workspace: { id: "T1", name: "Olentra", domain: "olentra", url: "https://olentra.slack.com/", checkedAt: "2026-12-03T10:00:00.000Z" },
    bot: { userId: "UBOT", name: "olentra_portal" },
    userGroups: "unavailable",
    events: { lastReceivedAt: null, pending: 0, failed: 0 },
    sync: { syncedAt: "2026-12-03T10:00:00.000Z", error: null, failedAt: null },
    counts: { members: 7, linked: 3, unmatched: 2 },
    eventsPath: "/integrations/slack/events",
  });
  expect(overview.scopes.missing).toEqual(SLACK_SCOPES.filter(scope => scope !== "users:read" && scope !== "users:read.email"));
  expect(overview.problems.map((problem: any) => problem.code)).toEqual(["missing_scopes", "user_groups_unavailable", "no_events_yet", "deactivate_needed"]);
  expect(overview.problems[0].message).toContain("chat:write");
});

test("a token for another workspace stops the sync and links nobody", async () => {
  const { access, store } = setup({ slackTeam: "T999", teamId: "T1" });
  await expect(access.reconcile({ force: true })).rejects.toMatchObject({ code: "wrong_workspace" });
  expect(store.collection("applications").rows.filter(row => row.slackAccount)).toHaveLength(0);
  const overview = await access.execute("slack.overview", {}, admin);
  expect(overview.problems.map((problem: any) => problem.code)).toEqual(["wrong_workspace"]);
  expect(overview.problems[0].message).toContain("SLACK_TEAM_ID");
  await expect(access.execute("slack.sync", {}, admin)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});

test("when Slack can't be reached the saved list stays and the failure is shown", async () => {
  const { access, slack, list, item, tick } = setup();
  await access.reconcile({ force: true });
  slack.setDown(true);
  tick(MEMBERS_MAX_AGE_MS + 1);
  const result = await list();
  expect(result.syncError).toContain("couldn't be reached");
  expect(await item("farah")).toMatchObject({ status: "in_slack" });
  await expect(access.execute("slack.sync", {}, admin)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect((await access.execute("slack.overview", {}, admin)).problems.map((problem: any) => problem.code)).toEqual(["slack_unreachable", "deactivate_needed"]);
  slack.setDown(false);
  await access.execute("slack.sync", {}, admin);
  expect((await list()).syncError).toBeNull();
});

test("only admins can use it, and without Slack it says it's off", async () => {
  const { access } = setup();
  await expect(access.execute("slack.list", {}, mentor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(access.execute("slack.overview", {}, null)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const store = createMemoryDb();
  const off = createSlackAccess({ collection: name => store.collection(name) as any, slack: null, logger: silent, nudgeDelayMs: null });
  expect(off.enabled).toBe(false);
  expect(await off.reconcile()).toEqual({ skipped: true });
  expect(await off.execute("slack.overview", {}, admin)).toMatchObject({ enabled: false, workspace: null, problems: [], counts: { members: 0, linked: 0, unmatched: 0 } });
  expect(await off.execute("slack.list", {}, admin)).toMatchObject({ enabled: false, items: [], total: 0 });
  await expect(off.execute("slack.sync", {}, admin)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  await expect(off.execute("slack.link", { applicationId: "x", slackUserId: "U0FARAH" }, admin)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});

test("still interning: accepted, not withdrawn, and not completed or dropped", () => {
  expect(stillInterning({ offer: { status: "Accepted" }, application: { status: "Selected" } })).toBe(true);
  expect(stillInterning({ offer: { status: "Accepted" }, application: { status: "Joined" }, intern: { status: "Active" } })).toBe(true);
  expect(stillInterning({ offer: { status: "Accepted" }, application: { status: "Joined" }, intern: { status: "Completed" } })).toBe(false);
  expect(stillInterning({ offer: { status: "Accepted" }, application: { status: "Joined" }, intern: { status: "Dropped" } })).toBe(false);
  expect(stillInterning({ offer: { status: "Accepted" }, application: { status: "Withdrawn" } })).toBe(false);
  expect(stillInterning({ offer: { status: "Sent" }, application: { status: "Selected" } })).toBe(false);
  expect(stillInterning({})).toBe(false);
});
