import { expect, test } from "bun:test";
import type { Principal } from "./domain";
import { createSlackAccess } from "../../src/modules/slack/slack-access";
import { MAX_ATTEMPTS, batchSlug } from "../../src/modules/slack/slack-batches";
import { SLACK_SCOPES, SlackError, slackMember, type SlackClient } from "../../src/modules/slack/slack-client";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@olentra.test", applicationId: null, sessionVersion: 1 };
const silent = { warn: () => {} };
const user = (id: string, email: string, extra: Record<string, unknown> = {}) => ({ id, name: email.split("@")[0], updated: 1, profile: { email, real_name: email.split("@")[0] }, ...extra });

type FakeChannel = { id: string; name: string; isPrivate?: boolean; isGeneral?: boolean; isArchived?: boolean; botIsMember?: boolean; members?: string[] };

/** A stand-in Slack workspace that records what the portal creates. `hidden` are private channels the app isn't in: Slack doesn't list them, but their names are taken. */
function fakeWorkspace({ team = { id: "T1", name: "Olentra Interns" }, members, channels = [] as FakeChannel[], hidden = [] as string[] }: { team?: { id: string; name: string }; members: any[]; channels?: FakeChannel[]; hidden?: string[] }) {
  const channelState = new Map(channels.map(channel => [channel.id, { ...channel, botIsMember: channel.botIsMember === true, members: new Set(channel.members || []) }]));
  const calls = { create: [] as string[], invite: [] as string[], kick: [] as string[], purpose: [] as string[], join: [] as string[] };
  const fail = { create: "" };
  const current = { team, hidden: new Set(hidden) };
  const client = {
    authTest: async () => ({ teamId: current.team.id, team: current.team.name, url: `https://${current.team.name.toLowerCase().replace(/\s+/g, "")}.slack.com/`, botUserId: "UBOT", botName: "olentra_portal", botId: "B1", scopes: [...SLACK_SCOPES] }),
    listMembers: async () => members.map(member => slackMember(member)!),
    userGroupsAvailable: async () => false,
    listChannels: async () => [...channelState.values()].map(channel => ({ id: channel.id, name: channel.name, isPrivate: channel.isPrivate === true, isArchived: channel.isArchived === true, isGeneral: channel.isGeneral === true, botIsMember: channel.botIsMember, memberCount: channel.members.size })),
    channelMembers: async (channelId: string) => [...channelState.get(channelId)!.members],
    joinChannel: async (channelId: string) => { calls.join.push(channelId); channelState.get(channelId)!.botIsMember = true; },
    invite: async (channelId: string, userId: string) => { calls.invite.push(`${channelId}+${userId}`); channelState.get(channelId)!.members.add(userId); },
    kick: async (channelId: string, userId: string) => { calls.kick.push(`${channelId}-${userId}`); channelState.get(channelId)!.members.delete(userId); },
    listUserGroups: async () => { throw new SlackError("Listing Slack user groups failed (paid_teams_only).", "paid_teams_only", 200); },
    setPurpose: async (channelId: string, purpose: string) => { calls.purpose.push(`${channelState.get(channelId)!.name}: ${purpose}`); },
    postMessage: async () => {},
    createChannel: async (name: string, isPrivate: boolean) => {
      if (fail.create) throw new SlackError(`Creating the Slack channel failed (${fail.create}).`, fail.create, 200);
      if (current.hidden.has(name) || [...channelState.values()].some(channel => channel.name === name)) throw new SlackError("Creating the Slack channel failed (name_taken).", "name_taken", 200);
      const channel = { id: `${isPrivate ? "G" : "C"}0NEW${channelState.size}`, name, isPrivate, botIsMember: true, members: new Set<string>() };
      channelState.set(channel.id, channel);
      calls.create.push(`${name}${isPrivate ? " (private)" : ""}`);
      return { id: channel.id, name, isPrivate, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 0 };
    },
  } as unknown as SlackClient;
  const byName = (name: string) => [...channelState.values()].find(channel => channel.name === name);
  return { client, calls, fail, current, byName, add: (channel: FakeChannel) => channelState.set(channel.id, { ...channel, botIsMember: channel.botIsMember === true, members: new Set(channel.members || []) }) };
}

/**
 * Batch 1: old (finished cohort still interning). Batch 2: fay (full-time), pat (part-time), and
 * nia, who accepted but hasn't joined yet (no intern record). owner: the workspace owner.
 */
function setup({ hidden = [] as string[], channels = [] as FakeChannel[], settings = {} as Record<string, unknown> } = {}) {
  const store = createMemoryDb();
  const apps = [
    { _id: "old", name: "Omar Old", email: "old@intern.test", programId: "software-engineer", schedule: "full_time", status: "Joined", batch: "Batch 1" },
    { _id: "fay", name: "Fay Full", email: "fay@intern.test", programId: "software-engineer", schedule: "full_time", status: "Joined", batch: "Batch 2" },
    { _id: "pat", name: "Pat Part", email: "pat@intern.test", programId: "software-engineer", schedule: "part_time", status: "Joined", batch: "Batch 2" },
    { _id: "nia", name: "Nia New", email: "nia@intern.test", programId: "software-engineer", schedule: "full_time", status: "Offer accepted", batch: "Batch 2" },
  ];
  store.seed("applications", apps);
  store.seed("offers", apps.map(app => ({ _id: `o-${app._id}`, applicationId: app._id, status: "Accepted" })));
  store.seed("interns", apps.filter(app => app._id !== "nia").map(app => ({ _id: `INT-${app._id}`, applicationId: app._id, status: "Active", batch: app.batch })));
  store.seed("slack_state", [{ _id: "batches", autoCreate: true }]);
  store.seed("settings", [{ _id: "program", defaultBatch: "Batch 2", batches: [{ name: "Batch 2" }, { name: "Batch 3" }], ...settings }]);
  const workspace = fakeWorkspace({
    members: [user("U0OWNER", "owner@olentra.test", { is_owner: true, is_admin: true }), user("U0OLD", "old@intern.test"), user("U0FAY", "fay@intern.test"), user("U0PAT", "pat@intern.test"), user("U0NIA", "nia@intern.test")],
    channels: [{ id: "C0GENERAL", name: "general", isGeneral: true, botIsMember: true }, ...channels],
    hidden,
  });
  let clock = Date.parse("2026-12-23T10:00:00Z");
  const queued: Record<string, string>[] = [];
  const make = () => createSlackAccess({ collection: name => store.collection(name) as any, slack: workspace.client, now: () => clock, logger: silent, nudgeDelayMs: null, enqueue: async payload => { queued.push(payload); } });
  let access = make();
  const run = (method: string, params: Record<string, unknown> = {}) => access.execute(method, params, admin);
  const sync = () => run("slack.sync");
  const batch = async (name: string) => (await run("slack.batches")).batches.find((row: any) => row.batch === name);
  const rules = () => store.collection("slack_rules").rows;
  const audit = (action: string) => store.collection("staff_audit").rows.filter(row => row.action === action);
  const members = (name: string) => [...workspace.byName(name)!.members].sort();
  return { store, workspace, run, sync, batch, rules, audit, members, queued, created: (name: string) => access.batchCreated(name, admin), restart: () => { access = make(); }, tick: (ms: number) => { clock += ms; } };
}

test("creating a batch makes its three channels, three rules, and adds the workspace's owners", async () => {
  const env = setup();
  await env.sync();
  expect(await env.created("Batch 3")).toBe(true);
  expect((await env.batch("Batch 3")).status).toBe("pending");
  await env.sync();

  expect(env.workspace.calls.create).toEqual(["batch3-announcements-fulltime (private)", "batch3-announcements-parttime (private)", "batch3-help"]);
  expect(env.workspace.calls.purpose).toEqual([
    "batch3-announcements-fulltime: Official announcements for Batch 3 full-time interns.",
    "batch3-announcements-parttime: Official announcements for Batch 3 part-time interns.",
    "batch3-help: Questions and technical help for Batch 3 interns.",
  ]);
  // Slack hides private channels from everyone not in them, so the owner is added. Interns never are by this step.
  for (const name of ["batch3-announcements-fulltime", "batch3-announcements-parttime", "batch3-help"]) expect(env.members(name)).toEqual(["U0OWNER"]);
  expect(env.rules().map(rule => [rule.name, rule.audience.schedules, rule.audience.batches, rule.batchChannels, rule.test])).toEqual([
    ["Batch 3 · Full-time announcements", ["full_time"], ["Batch 3"], "Batch 3", false],
    ["Batch 3 · Part-time announcements", ["part_time"], ["Batch 3"], "Batch 3", false],
    ["Batch 3 · Help", [], ["Batch 3"], "Batch 3", false],
  ]);
  const view = await env.batch("Batch 3");
  expect(view.status).toBe("ready");
  expect(view.channels.map((channel: any) => [channel.name, channel.isPrivate])).toEqual([["#batch3-announcements-fulltime", true], ["#batch3-announcements-parttime", true], ["#batch3-help", false]]);
  expect(env.audit("slack.batchChannelsCreated")).toHaveLength(1);

  // Nothing is made twice: another sync, another request for the same batch, and a restart.
  await env.sync();
  expect(await env.created("Batch 3")).toBe(false);
  env.restart();
  await env.sync();
  expect(env.workspace.calls.create).toHaveLength(3);
  expect(env.rules()).toHaveLength(3);
});

test("interns land in their own batch's channels by schedule, and move when their schedule changes", async () => {
  const env = setup();
  await env.sync();
  await env.run("slack.batches.create", { batch: "Batch 2" });
  await env.sync();

  expect(env.members("batch2-announcements-fulltime")).toEqual(["U0FAY", "U0NIA", "U0OWNER"]);
  expect(env.members("batch2-announcements-parttime")).toEqual(["U0OWNER", "U0PAT"]);
  expect(env.members("batch2-help")).toEqual(["U0FAY", "U0NIA", "U0OWNER", "U0PAT"]);
  // Batch 1's intern is in none of them.
  expect(env.workspace.calls.invite.some(call => call.endsWith("+U0OLD"))).toBe(false);

  // Pat goes full-time: out of the part-time channel, into the full-time one. The owner is never removed.
  await env.store.collection("applications").updateOne({ _id: "pat" }, { $set: { schedule: "full_time" } });
  await env.sync();
  expect(env.members("batch2-announcements-fulltime")).toEqual(["U0FAY", "U0NIA", "U0OWNER", "U0PAT"]);
  expect(env.members("batch2-announcements-parttime")).toEqual(["U0OWNER"]);
});

test("before they join, an accepted intern counts for the batch they will join", async () => {
  // Nia applied in Batch 1's intake; people who join now go to Batch 2.
  const env = setup({ settings: { joiningBatch: "Batch 2" } });
  await env.store.collection("applications").updateOne({ _id: "nia" }, { $set: { batch: "Batch 1" } });
  await env.sync();
  await env.run("slack.batches.create", { batch: "Batch 2" });
  await env.sync();
  expect(env.members("batch2-help")).toContain("U0NIA");

  // Without a joining batch she stays with the batch she applied in.
  const other = setup();
  await other.store.collection("applications").updateOne({ _id: "nia" }, { $set: { batch: "Batch 1" } });
  await other.sync();
  await other.run("slack.batches.create", { batch: "Batch 2" });
  await other.sync();
  expect(other.members("batch2-help")).not.toContain("U0NIA");
});

test("channels that already exist are taken over as they are, not made again", async () => {
  const env = setup({ channels: [
    { id: "G0FULL", name: "batch2-announcements-fulltime", isPrivate: true, botIsMember: true, members: ["U0OWNER"] },
    { id: "G0PART", name: "batch2-announcements-parttime", isPrivate: true, botIsMember: true, members: ["U0OWNER"] },
    { id: "C0HELP", name: "batch2-help", botIsMember: false, members: ["U0OWNER"] },
  ] });
  await env.sync();
  await env.run("slack.batches.create", { batch: "Batch 2" });
  await env.sync();
  expect(env.workspace.calls.create).toEqual([]);
  expect(env.workspace.calls.purpose).toEqual([]);
  expect(env.workspace.calls.join).toEqual(["C0HELP"]);
  expect((await env.batch("Batch 2")).status).toBe("ready");
  expect(env.rules().map(rule => rule.channelIds)).toEqual([["G0FULL"], ["G0PART"], ["C0HELP"]]);
  expect(env.members("batch2-announcements-parttime")).toEqual(["U0OWNER", "U0PAT"]);
});

test("a private channel the app isn't in waits for an admin, then Try again finishes the batch", async () => {
  const env = setup({ hidden: ["batch2-announcements-fulltime"] });
  await env.sync();
  await env.run("slack.batches.create", { batch: "Batch 2" });
  await env.sync();
  const stuck = await env.batch("Batch 2");
  expect(stuck.status).toBe("needs_attention");
  expect(stuck.error).toContain("/invite @Olentra Portal");
  expect(env.rules()).toEqual([]);
  expect((await env.run("slack.overview")).problems.some((problem: any) => problem.code === "batch_channels")).toBe(true);

  // The admin invites the app; the channel is now visible to it.
  env.workspace.current.hidden.clear();
  env.workspace.add({ id: "G0FULL", name: "batch2-announcements-fulltime", isPrivate: true, botIsMember: true, members: ["U0OWNER"] });
  await env.run("slack.batches.create", { batch: "Batch 2" });
  await env.sync();
  expect((await env.batch("Batch 2")).status).toBe("ready");
  expect(env.workspace.calls.create).toEqual(["batch2-announcements-parttime (private)", "batch2-help"]);
  expect(env.rules()).toHaveLength(3);
});

test("Slack refusing is tried again, continues where it stopped, and is left for an admin after five tries", async () => {
  const env = setup();
  await env.sync();
  await env.created("Batch 3");
  env.workspace.fail.create = "internal_error";
  for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) { await env.sync(); expect((await env.batch("Batch 3")).status).toBe("pending"); }
  env.workspace.fail.create = "";
  await env.sync();
  expect((await env.batch("Batch 3")).status).toBe("ready");
  expect(env.workspace.calls.create).toHaveLength(3);

  const other = setup();
  await other.sync();
  await other.created("Batch 3");
  other.workspace.fail.create = "internal_error";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) await other.sync();
  expect((await other.batch("Batch 3")).status).toBe("needs_attention");
  // A Slack setting that blocks apps from creating channels is explained at once.
  const blocked = setup();
  await blocked.sync();
  await blocked.created("Batch 3");
  blocked.workspace.fail.create = "restricted_action";
  await blocked.sync();
  expect((await blocked.batch("Batch 3")).error).toContain("Channel Management");
});

test("the switch for new batches, and batch names that can't make channel names", async () => {
  const env = setup();
  await env.sync();
  await env.run("slack.batches.settings", { autoCreate: false });
  expect(await env.created("Batch 3")).toBe(false);
  // It's off until someone switches it on.
  await env.store.collection("slack_state").deleteOne({ _id: "batches" });
  expect((await env.run("slack.batches")).autoCreate).toBe(false);
  expect(await env.created("Batch 3")).toBe(false);
  expect((await env.batch("Batch 3")).status).toBe("none");
  await expect(env.run("slack.batches.create", { batch: "Batch 404" })).rejects.toThrow("Choose an existing batch");

  expect(batchSlug("Batch 3")).toBe("batch3");
  expect(batchSlug("Winter 2027 — Cohort A")).toBe("winter2027cohorta");
  expect(`${batchSlug("x".repeat(60))}-announcements-fulltime`.length).toBeLessThanOrEqual(80);

  // "Batch 3" and "batch-3" would share channel names: the second is stopped, not merged into the first.
  await env.store.collection("settings").updateOne({ _id: "program" }, { $set: { batches: [{ name: "Batch 3" }, { name: "batch-3" }] } });
  await env.run("slack.batches.create", { batch: "Batch 3" });
  await env.sync();
  await env.run("slack.batches.create", { batch: "batch-3" });
  await env.sync();
  expect((await env.batch("Batch 3")).status).toBe("ready");
  const clash = await env.batch("batch-3");
  expect(clash.status).toBe("needs_attention");
  expect(clash.error).toContain("same channel names");
  expect(env.workspace.calls.create).toHaveLength(3);
});

test("Slack starts with batch: earlier batches get no status, no invite, no rule and no link", async () => {
  const env = setup();
  await env.run("slack.batches.settings", { fromBatch: "Batch 2" });
  await env.sync();
  const listed = (await env.run("slack.list", { pageSize: 100 })).items.map((item: any) => item.applicationId).sort();
  expect(listed).toEqual(["fay", "nia", "pat"]);
  // Omar is in the workspace with the same email, and still isn't linked.
  expect(env.store.collection("applications").rows.find(row => row._id === "old")!.slackAccount).toBeUndefined();
  const overview = await env.run("slack.overview");
  expect(overview.scope).toEqual({ fromBatch: "Batch 2", leftOut: 1 });
  // An invite for him is refused, and creating channels for his batch too.
  const sent = await env.run("slack.invite.send", { applicationIds: ["old"] }).catch((error: Error) => error.message);
  expect(JSON.stringify(sent)).toMatch(/not_found|invite link/);
  await expect(env.run("slack.batches.create", { batch: "Batch 1" })).rejects.toThrow("left out");

  // Someone an admin linked on purpose before the setting is still managed like anyone else.
  const other = setup();
  await other.sync();
  expect(other.store.collection("applications").rows.find(row => row._id === "old")!.slackAccount.id).toBe("U0OLD");
  await other.run("slack.batches.settings", { fromBatch: "Batch 2" });
  await other.sync();
  expect((await other.run("slack.list", { pageSize: 100 })).items.find((item: any) => item.applicationId === "old").status).toBe("in_slack");
});

test("a token for another workspace stops the sync until an admin switches, and the switch clears the old workspace's data", async () => {
  const env = setup();
  await env.sync();
  await env.run("slack.batches.create", { batch: "Batch 2" });
  await env.sync();
  await env.run("slack.settings.save", { inviteLink: "https://join.slack.com/t/olentra/shared_invite/zt-abc", expiresOn: "2027-01-20", autoInvite: true });
  expect(env.store.collection("slack_grants").rows.length).toBeGreaterThan(0);
  const invitesBefore = env.workspace.calls.invite.length;

  // The server restarts with a token for a new workspace.
  env.workspace.current.team = { id: "T2", name: "New Place" };
  env.restart();
  await expect(env.sync()).rejects.toThrow("Switch workspace");
  // Nothing was applied: no new links, no additions, and a quick run stops too.
  expect(env.workspace.calls.invite).toHaveLength(invitesBefore);
  expect(env.store.collection("applications").rows.find(row => row._id === "fay")!.slackAccount.id).toBe("U0FAY");
  const overview = await env.run("slack.overview");
  expect(overview.problems.map((problem: any) => problem.code)).toContain("workspace_changed");
  expect(overview.workspaceSwitch).toMatchObject({ from: { id: "T1", name: "Olentra Interns" }, to: { id: "T2", name: "New Place" }, linked: 4 });

  await expect(env.run("slack.workspace.switch", { confirm: "wrong name" })).rejects.toThrow("Type the new workspace's name");
  const result = await env.run("slack.workspace.switch", { confirm: "new place" });
  expect(result).toMatchObject({ switched: true, workspace: { id: "T2" }, unlinked: 4, rulesSwitchedOff: 3 });

  expect(env.store.collection("slack_grants").rows).toEqual([]);
  expect(env.store.collection("slack_invites").rows).toEqual([]);
  expect(env.rules().every(rule => rule.enabled === false)).toBe(true);
  expect((await env.run("slack.batches")).batches.map((row: any) => row.status)).toEqual(["none", "none", "none"]);
  const after = await env.run("slack.overview");
  expect(after.workspace.id).toBe("T2");
  expect(after.workspaceSwitch).toBeNull();
  expect(after.invite).toMatchObject({ inviteLink: null, autoInvite: false });
  expect(env.audit("slack.workspaceSwitched")).toHaveLength(1);
  // The old link is kept for reference; people are matched again by email in the new workspace.
  const fay = env.store.collection("applications").rows.find(row => row._id === "fay")!;
  expect(fay.slackAccountPrevious).toMatchObject({ teamId: "T1", account: { id: "U0FAY" } });
  expect(fay.slackAccount).toMatchObject({ id: "U0FAY", linkedBy: "email" });
  await expect(env.run("slack.workspace.switch", { confirm: "new place" })).rejects.toThrow("already connected");
});
