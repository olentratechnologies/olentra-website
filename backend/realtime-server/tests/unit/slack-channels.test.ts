import { expect, test } from "bun:test";
import type { Principal } from "./domain";
import { createSlackAccess } from "../../src/modules/slack/slack-access";
import { REMOVAL_PAUSE_THRESHOLD, RETRY_AFTER_MS } from "../../src/modules/slack/slack-channels";
import { SLACK_SCOPES, SlackError, slackMember, type SlackClient } from "../../src/modules/slack/slack-client";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@olentra.test", applicationId: null, sessionVersion: 1 };
const silent = { warn: () => {} };
const user = (id: string, email: string, { guest = false } = {}) => ({ id, name: email.split("@")[0], is_restricted: guest, updated: 1, profile: { email, real_name: email.split("@")[0] } });

type FakeChannel = { id: string; name: string; isPrivate?: boolean; isGeneral?: boolean; botIsMember?: boolean; members?: string[] };
type FakeGroup = { id: string; handle: string; users?: string[] };

/** A stand-in Slack workspace with channels and user groups that records every change. */
function fakeWorkspace({ members, channels, groups = [] as FakeGroup[], groupsAvailable = true }: { members: any[]; channels: FakeChannel[]; groups?: FakeGroup[]; groupsAvailable?: boolean }) {
  const channelState = new Map(channels.map(channel => [channel.id, { ...channel, botIsMember: channel.botIsMember === true, members: new Set(channel.members || []) }]));
  const groupState = new Map(groups.map(group => [group.id, { ...group, users: new Set(group.users || []) }]));
  const calls = { join: [] as string[], invite: [] as string[], kick: [] as string[], setGroup: [] as string[] };
  const fail = { invite: new Map<string, string>(), kick: "" };
  const plan = { groupsAvailable };
  const client = {
    authTest: async () => ({ teamId: "T1", team: "Olentra", url: "https://olentra.slack.com/", botUserId: "UBOT", botName: "olentra_portal", botId: "B1", scopes: [...SLACK_SCOPES] }),
    listMembers: async () => members.map(member => slackMember(member)!),
    userGroupsAvailable: async () => plan.groupsAvailable,
    listChannels: async () => [...channelState.values()].map(channel => ({ id: channel.id, name: channel.name, isPrivate: channel.isPrivate === true, isArchived: false, isGeneral: channel.isGeneral === true, botIsMember: channel.botIsMember, memberCount: channel.members.size })),
    channelMembers: async (channelId: string) => [...channelState.get(channelId)!.members],
    joinChannel: async (channelId: string) => { calls.join.push(channelId); channelState.get(channelId)!.botIsMember = true; },
    invite: async (channelId: string, userId: string) => {
      const code = fail.invite.get(`${channelId}#${userId}`);
      if (code) { fail.invite.delete(`${channelId}#${userId}`); throw new SlackError(`Adding someone to the Slack channel failed (${code}).`, code, 200); }
      calls.invite.push(`${channelId}+${userId}`);
      channelState.get(channelId)!.members.add(userId);
    },
    kick: async (channelId: string, userId: string) => {
      if (fail.kick) throw new SlackError(`Removing someone from the Slack channel failed (${fail.kick}).`, fail.kick, 200);
      calls.kick.push(`${channelId}-${userId}`);
      channelState.get(channelId)!.members.delete(userId);
    },
    listUserGroups: async () => {
      if (!plan.groupsAvailable) throw new SlackError("Listing Slack user groups failed (paid_teams_only).", "paid_teams_only", 200);
      return [...groupState.values()].map(group => ({ id: group.id, handle: group.handle, name: group.handle, description: "", userIds: [...group.users], disabled: false }));
    },
    userGroupMembers: async (groupId: string) => [...groupState.get(groupId)!.users],
    setUserGroupMembers: async (groupId: string, userIds: string[]) => { calls.setGroup.push(`${groupId}=${[...userIds].sort().join(",")}`); groupState.get(groupId)!.users = new Set(userIds); },
    createChannel: async (name: string, isPrivate: boolean) => {
      if ([...channelState.values()].some(channel => channel.name === name)) throw new SlackError("Creating the Slack channel failed (name_taken).", "name_taken", 200);
      const channel = { id: `C0NEW${channelState.size}`, name, isPrivate, botIsMember: true, members: new Set<string>() };
      channelState.set(channel.id, channel);
      return { id: channel.id, name, isPrivate, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 0 };
    },
    createUserGroup: async ({ name, handle }: { name: string; handle: string }) => {
      const group = { id: `S0NEW${groupState.size}`, handle, users: new Set<string>() };
      groupState.set(group.id, group);
      return { id: group.id, handle, name, description: "", userIds: [], disabled: false };
    },
  } as unknown as SlackClient;
  return { client, calls, fail, plan, channel: (id: string) => channelState.get(id)!, group: (id: string) => groupState.get(id)! };
}

/**
 * farah, ishan: Software Engineer interns (farah is already in #engineering). dina: Business Development.
 * gone: completed. guest: a Slack guest. sam: staff, already in #engineering and @eng-interns.
 */
function setup({ extra = 0, groupsAvailable = true } = {}) {
  const store = createMemoryDb();
  const apps = [
    { _id: "farah", name: "Farah Formal", email: "farah@intern.test", programId: "software-engineer", schedule: "full_time", status: "Joined", batch: "Batch 1" },
    { _id: "ishan", name: "Ishan Instant", email: "ishan@intern.test", programId: "software-engineer", schedule: "part_time", status: "Joined", batch: "Batch 1" },
    { _id: "dina", name: "Dina Dev", email: "dina@intern.test", programId: "business-development", schedule: "part_time", status: "Joined", batch: "Batch 2" },
    { _id: "gone", name: "Gita Gone", email: "gone@intern.test", programId: "software-engineer", schedule: "full_time", status: "Joined", batch: "Batch 1" },
    { _id: "guest", name: "Gus Guest", email: "gus@intern.test", programId: "software-engineer", schedule: "full_time", status: "Joined", batch: "Batch 1" },
    ...Array.from({ length: extra }, (_, index) => ({ _id: `bulk-${index}`, name: `Bulk ${index}`, email: `bulk${index}@intern.test`, programId: "business-development", schedule: "full_time", status: "Joined", batch: "Batch 9" })),
  ];
  store.seed("applications", apps);
  store.seed("offers", apps.map(app => ({ _id: `o-${app._id}`, applicationId: app._id, status: "Accepted" })));
  store.seed("interns", apps.map(app => ({ _id: `INT-${app._id}`, applicationId: app._id, status: app._id === "gone" ? "Completed" : "Active" })));
  store.seed("programs", [{ _id: "software-engineer", name: "Software Engineer", order: 1 }, { _id: "business-development", name: "Business Development", order: 2 }]);
  const workspace = fakeWorkspace({
    members: [
      user("U0FARAH", "farah@intern.test"), user("U0ISHAN", "ishan@intern.test"), user("U0DINA", "dina@intern.test"), user("U0GONE", "gone@intern.test"),
      user("U0GUS", "gus@intern.test", { guest: true }), user("U0SAM", "sam@olentra.test"),
      ...Array.from({ length: extra }, (_, index) => user(`U0BULK${index}`, `bulk${index}@intern.test`)),
    ],
    channels: [
      { id: "C0GENERAL", name: "general", isGeneral: true, botIsMember: true, members: ["U0SAM"] },
      { id: "C0ENG", name: "engineering", members: ["U0SAM", "U0FARAH"] },
      { id: "C0INTERNS", name: "interns", botIsMember: true },
      { id: "C0ALUMNI", name: "alumni", botIsMember: true },
      { id: "G0PRIVATE", name: "mentors", isPrivate: true, botIsMember: true, members: ["U0SAM"] },
      { id: "G0HIDDEN", name: "leads", isPrivate: true, botIsMember: false },
    ],
    groups: [{ id: "S0ENG", handle: "eng-interns", users: ["U0SAM"] }],
    groupsAvailable,
  });
  let clock = Date.parse("2026-12-03T10:00:00Z");
  const access = createSlackAccess({ collection: name => store.collection(name) as any, slack: workspace.client, teamId: "T1", now: () => clock, logger: silent, nudgeDelayMs: null });
  const run = (params: Record<string, unknown>) => access.execute(params.method as string, params, admin);
  const saveRule = (rule: Record<string, unknown>) => access.execute("slack.rules.save", rule, admin);
  const sync = (params: Record<string, unknown> = {}) => access.execute("slack.sync", params, admin);
  const grant = (key: string) => store.collection("slack_grants").rows.find(row => row._id === key)?.status;
  const audit = (action: string) => store.collection("staff_audit").rows.filter(row => row.action === action);
  return { store, workspace, access, run, saveRule, sync, grant, audit, tick: (ms: number) => { clock += ms; } };
}

/** Rules: Software Engineer → #engineering and @eng-interns; everyone → #interns. */
async function withRules(env: ReturnType<typeof setup>) {
  await env.sync();
  await env.access.execute("slack.targets", { refresh: true }, admin);
  await env.saveRule({ name: "Engineers", audience: { programIds: ["software-engineer"] }, channelIds: ["C0ENG"], userGroupIds: ["S0ENG"] });
  await env.saveRule({ name: "Every intern", audience: {}, channelIds: ["C0INTERNS"] });
  return env.sync();
}

test("a rule adds the interns it matches, and leaves people who were already there alone", async () => {
  const env = setup();
  const result = await withRules(env);
  // The app joins the public #engineering first, since it has to be in a channel to add people.
  expect(env.workspace.calls.join).toEqual(["C0ENG"]);
  expect(env.workspace.calls.invite.sort()).toEqual(["C0ENG+U0GUS", "C0ENG+U0ISHAN", "C0INTERNS+U0DINA", "C0INTERNS+U0FARAH", "C0INTERNS+U0GUS", "C0INTERNS+U0ISHAN"]);
  // One write to the user group, from a fresh copy of its members: the staff member stays, the guest isn't added.
  expect(env.workspace.calls.setGroup).toEqual(["S0ENG=U0FARAH,U0ISHAN,U0SAM"]);
  expect(env.grant("channel:C0ENG#U0FARAH")).toBe("preexisting");
  expect(env.grant("channel:C0ENG#U0ISHAN")).toBe("added");
  expect(env.grant("usergroup:S0ENG#U0GUS")).toBe("error");
  // Completed interns get nothing.
  expect(env.grant("channel:C0INTERNS#U0GONE")).toBeUndefined();
  expect(result.access).toMatchObject({ added: 8, removed: 0, errors: 1, paused: 0 });
  expect(env.audit("slack.channelAdded").find(row => row.targetId === "ishan" && row.detail.channel === "#engineering")).toMatchObject({ actorName: "Slack sync", detail: { name: "Ishan Instant", slackUserId: "U0ISHAN" } });
  expect(env.audit("slack.groupAdded").map(row => [row.targetId, row.detail.group])).toEqual([["farah", "@eng-interns"], ["ishan", "@eng-interns"]]);
  const list = await env.access.execute("slack.list", { pageSize: 100 }, admin);
  expect(list.items.find((item: any) => item.applicationId === "farah").access).toEqual({ wanted: 3, done: 3, waiting: 0, problems: 0 });
  expect(list.items.find((item: any) => item.applicationId === "guest").access).toEqual({ wanted: 3, done: 2, waiting: 0, problems: 1 });
  // A second run changes nothing.
  await env.sync();
  expect(env.workspace.calls.invite).toHaveLength(6);
  expect(env.workspace.calls.setGroup).toHaveLength(1);
});

test("when an internship ends the portal removes what it added, and nothing it didn't", async () => {
  const env = setup();
  await withRules(env);
  // Farah withdraws: she was already in #engineering (stays), the portal added her to #interns and @eng-interns.
  env.store.collection("applications").rows.find(row => row._id === "farah")!.status = "Withdrawn";
  const result = await env.sync();
  expect(env.workspace.calls.kick).toEqual(["C0INTERNS-U0FARAH"]);
  expect(env.workspace.channel("C0ENG").members.has("U0FARAH")).toBe(true);
  expect(env.workspace.calls.setGroup.at(-1)).toBe("S0ENG=U0ISHAN,U0SAM");
  expect(result.access).toMatchObject({ removed: 2 });
  expect(env.grant("channel:C0INTERNS#U0FARAH")).toBe("removed");
  // A preexisting membership the portal no longer manages is simply forgotten.
  expect(env.grant("channel:C0ENG#U0FARAH")).toBeUndefined();
  expect(env.audit("slack.channelRemoved").map(row => [row.targetId, row.detail.channel])).toEqual([["farah", "#interns"]]);
});

test("someone who leaves a channel isn't forced back, and an admin can add them again", async () => {
  const env = setup();
  await withRules(env);
  env.workspace.channel("C0INTERNS").members.delete("U0DINA");
  await env.sync();
  expect(env.grant("channel:C0INTERNS#U0DINA")).toBe("left");
  expect(env.workspace.calls.invite.filter(call => call === "C0INTERNS+U0DINA")).toHaveLength(1);
  const view = await env.access.execute("slack.access", { applicationId: "dina" }, admin);
  expect(view.items).toEqual([expect.objectContaining({ kind: "channel", id: "C0INTERNS", name: "#interns", status: "left", reasons: [expect.objectContaining({ type: "rule", name: "Every intern" })] })]);
  await env.access.execute("slack.access.set", { applicationId: "dina", kind: "channel", targetId: "C0INTERNS", on: true }, admin);
  await env.sync();
  expect(env.workspace.calls.invite.filter(call => call === "C0INTERNS+U0DINA")).toHaveLength(2);
  expect(env.grant("channel:C0INTERNS#U0DINA")).toBe("added");
});

test("per-intern additions and exclusions, and keep-after rules for alumni", async () => {
  const env = setup();
  await withRules(env);
  await env.saveRule({ name: "Alumni", audience: {}, channelIds: ["C0ALUMNI"], keepAfterEnd: true });
  // Dina gets the private #mentors channel by hand; Farah is taken out of #interns although a rule wants her there.
  await env.access.execute("slack.access.set", { applicationId: "dina", kind: "channel", targetId: "G0PRIVATE", on: true }, admin);
  const farah = await env.access.execute("slack.access.set", { applicationId: "farah", kind: "channel", targetId: "C0INTERNS", on: false }, admin);
  expect(farah.items.find((item: any) => item.id === "C0INTERNS")).toMatchObject({ status: "removing", byRule: true });
  await env.sync();
  expect(env.workspace.calls.invite).toContain("G0PRIVATE+U0DINA");
  expect(env.workspace.calls.kick).toEqual(["C0INTERNS-U0FARAH"]);
  // Completed interns are kept in (and added to) channels whose rule says so.
  expect(env.workspace.channel("C0ALUMNI").members.has("U0GONE")).toBe(true);
  const view = await env.access.execute("slack.access", { applicationId: "farah" }, admin);
  expect(view.items.find((item: any) => item.id === "C0INTERNS")).toMatchObject({ status: "excluded" });
  expect(env.audit("slack.accessAdded").map(row => [row.targetId, row.detail.channel])).toEqual([["dina", "#mentors"]]);
  expect(env.audit("slack.accessRemoved").map(row => [row.targetId, row.detail.channel])).toEqual([["farah", "#interns"]]);
  // The end of an internship takes away what was added by hand too.
  env.store.collection("interns").rows.find(row => row.applicationId === "dina")!.status = "Dropped";
  await env.sync();
  expect(env.workspace.calls.kick).toContain("G0PRIVATE-U0DINA");
  await expect(env.access.execute("slack.access.set", { applicationId: "dina", kind: "channel", targetId: "C0INTERNS", on: true }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(env.access.execute("slack.access.set", { applicationId: "ishan", kind: "channel", targetId: "G0HIDDEN", on: true }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
});

test("a large wave of removals waits for an admin, then goes in batches", async () => {
  const env = setup({ extra: REMOVAL_PAUSE_THRESHOLD + 5 });
  await withRules(env);
  const rules = await env.access.execute("slack.rules.list", {}, admin);
  const everyone = rules.rules.find((rule: any) => rule.name === "Every intern");
  expect(everyone).toMatchObject({ matches: REMOVAL_PAUSE_THRESHOLD + 9, inSlack: REMOVAL_PAUSE_THRESHOLD + 9 });
  await env.access.execute("slack.rules.delete", { id: everyone.id }, admin);
  const paused = await env.sync();
  expect(paused.access).toMatchObject({ removed: 0, paused: REMOVAL_PAUSE_THRESHOLD + 9 });
  expect(env.workspace.calls.kick).toHaveLength(0);
  const overview = await env.access.execute("slack.overview", {}, admin);
  expect(overview.problems.map((problem: any) => problem.code)).toContain("removals_paused");
  const confirmed = await env.sync({ confirmRemovals: true });
  expect(confirmed.access.removed).toBe(20);
  // What's left is under the limit, so the next runs go ahead by themselves.
  await env.sync();
  expect(env.workspace.calls.kick).toHaveLength(REMOVAL_PAUSE_THRESHOLD + 9);
  expect((await env.access.execute("slack.overview", {}, admin)).problems.map((problem: any) => problem.code)).not.toContain("removals_paused");
});

test("failed additions are shown and tried again; Slack settings that block the app are explained", async () => {
  const env = setup();
  await env.sync();
  await env.access.execute("slack.targets", { refresh: true }, admin);
  env.workspace.fail.invite.set("C0INTERNS#U0ISHAN", "user_is_restricted");
  env.workspace.fail.invite.set("C0INTERNS#U0DINA", "internal_error");
  await env.saveRule({ name: "Every intern", audience: {}, channelIds: ["C0INTERNS"] });
  await env.sync();
  expect(env.grant("channel:C0INTERNS#U0ISHAN")).toBe("error");
  expect(env.grant("channel:C0INTERNS#U0DINA")).toBe("error");
  const ishan = await env.access.execute("slack.access", { applicationId: "ishan" }, admin);
  expect(ishan.items[0]).toMatchObject({ status: "error", lastError: expect.stringContaining("guest") });
  // A passing failure is tried again ten minutes later; one that needs an admin waits for "Add again".
  await env.sync();
  expect(env.grant("channel:C0INTERNS#U0DINA")).toBe("error");
  env.tick(RETRY_AFTER_MS + 1);
  await env.sync();
  expect(env.grant("channel:C0INTERNS#U0DINA")).toBe("added");
  expect(env.grant("channel:C0INTERNS#U0ISHAN")).toBe("error");
  await env.access.execute("slack.access.set", { applicationId: "ishan", kind: "channel", targetId: "C0INTERNS", on: true }, admin);
  await env.sync();
  expect(env.grant("channel:C0INTERNS#U0ISHAN")).toBe("added");
  // A workspace setting that stops apps removing people: the access stays and says why.
  env.workspace.fail.kick = "restricted_action";
  env.store.collection("interns").rows.find(row => row.applicationId === "ishan")!.status = "Completed";
  await env.sync();
  expect(env.grant("channel:C0INTERNS#U0ISHAN")).toBe("added");
  expect(env.store.collection("slack_grants").rows.find(row => row._id === "channel:C0INTERNS#U0ISHAN")!.lastError).toContain("Channel Management");
});

test("rules are checked, kept apart in Test mode, and flag channels the app can't use", async () => {
  const env = setup();
  await env.sync();
  await env.access.execute("slack.targets", { refresh: true }, admin);
  await expect(env.saveRule({ name: "", channelIds: ["C0INTERNS"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(env.saveRule({ name: "Nothing", channelIds: [] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(env.saveRule({ name: "General", channelIds: ["C0GENERAL"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(env.saveRule({ name: "Unknown", channelIds: ["C0NOPE"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(env.saveRule({ name: "Bad schedule", audience: { schedules: ["weekends"] }, channelIds: ["C0INTERNS"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const saved = await env.saveRule({ name: "Engineers", audience: { programIds: ["software-engineer"], schedules: ["full_time"], batches: ["Batch 1"] }, channelIds: ["C0ENG"] });
  expect(saved).toMatchObject({ name: "Engineers", matches: 2, inSlack: 2, channels: [{ id: "C0ENG", name: "#engineering", problem: null }] });
  // A Test mode rule lives apart and applies only to test accounts.
  await env.access.execute("slack.rules.save", { name: "Test rule", channelIds: ["C0INTERNS"], testMode: true }, admin);
  expect((await env.access.execute("slack.rules.list", {}, admin)).rules.map((rule: any) => rule.name)).toEqual(["Engineers"]);
  expect((await env.access.execute("slack.rules.list", { testMode: true }, admin)).rules.map((rule: any) => rule.name)).toEqual(["Test rule"]);
  await env.sync();
  expect(env.workspace.calls.invite.filter(call => call.startsWith("C0INTERNS"))).toEqual([]);
  // The app is removed from a channel a rule uses: the rule and the Setup tab say so.
  env.store.collection("slack_state").rows.find(row => row._id === "channels")!.channels = [];
  const listed = await env.access.execute("slack.rules.list", {}, admin);
  expect(listed.rules[0].channels[0].problem).toContain("can't see this channel");
  expect((await env.access.execute("slack.overview", {}, admin)).problems.map((problem: any) => problem.code)).toContain("rule_targets");
  expect(listed.options).toMatchObject({ programs: [{ id: "software-engineer", name: "Software Engineer" }, { id: "business-development", name: "Business Development" }], batches: ["Batch 1", "Batch 2"] });
});

test("creates channels and user groups from the dashboard", async () => {
  const env = setup();
  const channel = await env.access.execute("slack.channel.create", { name: "Batch 3 Interns!", isPrivate: true }, admin);
  expect(channel).toMatchObject({ name: "batch-3-interns", isPrivate: true, botIsMember: true });
  await expect(env.access.execute("slack.channel.create", { name: "interns" }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  const group = await env.access.execute("slack.usergroup.create", { name: "Batch 3", handle: "@Batch-3" }, admin);
  expect(group).toMatchObject({ handle: "batch-3", name: "Batch 3", members: 0 });
  const targets = await env.access.execute("slack.targets", {}, admin);
  expect(targets.channels.map((entry: any) => entry.name)).toContain("batch-3-interns");
  expect(targets.userGroups.map((entry: any) => entry.handle)).toContain("batch-3");
  expect(env.audit("slack.channelCreated")).toHaveLength(1);
  expect(env.audit("slack.groupCreated")).toHaveLength(1);
});

test("without user groups on the plan, rules can't use them and the plan is reported", async () => {
  const env = setup({ groupsAvailable: false });
  await env.sync();
  const targets = await env.access.execute("slack.targets", { refresh: true }, admin);
  expect(targets).toMatchObject({ userGroupsAvailable: false, userGroups: [] });
  await expect(env.saveRule({ name: "Groups", userGroupIds: ["S0ENG"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect((await env.access.execute("slack.overview", {}, admin)).problems.map((problem: any) => problem.code)).toContain("user_groups_unavailable");
});

test("when the plan loses user groups, the group parts of rules are skipped, not reported as failures per intern", async () => {
  const env = setup();
  await withRules(env);
  expect(env.grant("usergroup:S0ENG#U0FARAH")).toBe("added");
  // A new engineer joins after the workspace dropped to the Free plan.
  env.workspace.plan.groupsAvailable = false;
  env.store.seed("applications", [{ _id: "neha", name: "Neha New", email: "neha@intern.test", programId: "software-engineer", schedule: "full_time", status: "Joined", batch: "Batch 1" }]);
  env.store.seed("offers", [{ _id: "o-neha", applicationId: "neha", status: "Accepted" }]);
  const result = await env.sync();
  expect(result.access.errors).toBe(0);
  expect(env.store.collection("slack_grants").rows.filter(row => row.status === "error")).toEqual([]);
  const overview = await env.access.execute("slack.overview", {}, admin);
  expect(overview.problems.map((problem: any) => problem.code)).toEqual(expect.arrayContaining(["user_groups_unavailable", "rule_targets"]));
  expect(overview.problems.map((problem: any) => problem.code)).not.toContain("access_errors");
  // The Interns tab counts channels only.
  const farah = (await env.access.execute("slack.list", { pageSize: 100 }, admin)).items.find((item: any) => item.applicationId === "farah");
  expect(farah.access).toMatchObject({ wanted: 2, problems: 0 });
});

test("someone added to a user group in Slack after the saved copy is never treated as the portal's", async () => {
  const env = setup();
  await env.sync();
  await env.access.execute("slack.targets", { refresh: true }, admin);
  // Farah is put into @eng-interns by hand in Slack; the saved copy (up to 10 minutes old) doesn't know yet.
  env.workspace.group("S0ENG").users.add("U0FARAH");
  await env.saveRule({ name: "Engineers", audience: { programIds: ["software-engineer"] }, userGroupIds: ["S0ENG"] });
  await env.access.reconcile({ quick: true });
  expect(env.grant("usergroup:S0ENG#U0FARAH")).toBe("preexisting");
  expect(env.audit("slack.groupAdded").map(row => row.targetId)).toEqual(["ishan"]);
  env.store.collection("applications").rows.find(row => row._id === "farah")!.status = "Withdrawn";
  await env.sync();
  expect(env.workspace.group("S0ENG").users.has("U0FARAH")).toBe(true);
});

test("someone who left stays out when a rule is switched off and on again", async () => {
  const env = setup();
  await withRules(env);
  env.workspace.channel("C0INTERNS").members.delete("U0DINA");
  await env.sync();
  const rules = await env.access.execute("slack.rules.list", {}, admin);
  const everyone = rules.rules.find((rule: any) => rule.name === "Every intern");
  await env.saveRule({ id: everyone.id, name: everyone.name, audience: everyone.audience, channelIds: ["C0INTERNS"], enabled: false });
  await env.sync();
  expect(env.grant("channel:C0INTERNS#U0DINA")).toBe("left");
  await env.saveRule({ id: everyone.id, name: everyone.name, audience: everyone.audience, channelIds: ["C0INTERNS"], enabled: true });
  await env.sync();
  expect(env.workspace.calls.invite.filter(call => call === "C0INTERNS+U0DINA")).toHaveLength(1);
});

test("an admin's approval lets a whole removal wave through across runs, and is recorded", async () => {
  const env = setup({ extra: REMOVAL_PAUSE_THRESHOLD + 15 });
  await withRules(env);
  const everyone = (await env.access.execute("slack.rules.list", {}, admin)).rules.find((rule: any) => rule.name === "Every intern");
  await env.access.execute("slack.rules.delete", { id: everyone.id }, admin);
  expect((await env.sync()).access.paused).toBe(REMOVAL_PAUSE_THRESHOLD + 19);
  const first = await env.sync({ confirmRemovals: true });
  expect(first.access).toMatchObject({ removed: 20, removalsWaiting: REMOVAL_PAUSE_THRESHOLD - 1, paused: 0 });
  // The next automatic run carries on without asking again, and the approval ends with the wave.
  expect((await env.sync()).access).toMatchObject({ removed: 20, paused: 0 });
  await env.sync();
  expect(env.workspace.calls.kick).toHaveLength(REMOVAL_PAUSE_THRESHOLD + 19);
  expect(env.store.collection("slack_state").rows.find(row => row._id === "access")!.removalsApproved).toBeUndefined();
  expect(env.audit("slack.removalsApproved").map(row => [row.actorName, row.detail.count])).toEqual([["Asha Admin", REMOVAL_PAUSE_THRESHOLD + 19]]);
});

test("one person with two applications: an exception on either applies to them, and both show the same", async () => {
  const env = setup();
  env.store.seed("applications", [{ _id: "farah-bd", name: "Farah Formal", email: "farah@intern.test", programId: "business-development", schedule: "part_time", status: "Joined", batch: "Batch 2" }]);
  env.store.seed("offers", [{ _id: "o-farah-bd", applicationId: "farah-bd", status: "Accepted" }]);
  env.store.seed("interns", [{ _id: "INT-farah-bd", applicationId: "farah-bd", status: "Completed" }]);
  await withRules(env);
  await env.saveRule({ name: "Alumni", audience: {}, channelIds: ["C0ALUMNI"], keepAfterEnd: true });
  await env.sync();
  expect(env.workspace.channel("C0ALUMNI").members.has("U0FARAH")).toBe(true);
  // Taken out on her active application; the completed one's keep-after rule doesn't put her back.
  await env.access.execute("slack.access.set", { applicationId: "farah", kind: "channel", targetId: "C0ALUMNI", on: false }, admin);
  await env.sync();
  expect(env.workspace.channel("C0ALUMNI").members.has("U0FARAH")).toBe(false);
  const views = await Promise.all(["farah", "farah-bd"].map(applicationId => env.access.execute("slack.access", { applicationId }, admin)));
  for (const view of views) expect(view.items.find((item: any) => item.id === "C0ALUMNI")).toMatchObject({ status: "excluded" });
  expect(views[1].items.find((item: any) => item.id === "C0ENG")).toMatchObject({ status: "in" });
});

test("unlinking says how many memberships the portal will take back, and does", async () => {
  const env = setup();
  await withRules(env);
  expect(await env.access.execute("slack.unlink", { applicationId: "ishan" }, admin)).toMatchObject({ removals: 3 });
  await env.sync();
  expect(env.workspace.calls.kick.sort()).toEqual(["C0ENG-U0ISHAN", "C0INTERNS-U0ISHAN"]);
  expect(env.workspace.group("S0ENG").users.has("U0ISHAN")).toBe(false);
});
