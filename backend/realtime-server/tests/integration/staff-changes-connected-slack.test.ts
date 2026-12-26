import { afterAll, beforeAll, expect, test } from "bun:test";
import { SLACK_SCOPES, slackMember, type SlackClient } from "../../src/modules/slack/slack-client";
import { CONNECTED_LOOKUPS } from "../../src/modules/staff-access/lookups/connected";
import { SLACK_CHANGES } from "../../src/modules/staff-access/writes/connected-slack";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** The changes to Slack that the staff assistant can prepare, run against a stand-in workspace that records every call. */
let w: World;
const people: Record<string, Awaited<ReturnType<World["applicant"]>>> = {}, slack = workspace();
const id = (name: string) => people[name]!.application;
const row = (name: string) => w.c("applications").findOne({ _id: id(name) } as any) as Promise<any>;
const LINK = "https://join.slack.com/t/example/shared_invite/zt-made-up-0000";
const expiresOn = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10);

function workspace() {
  const member = (id: string, email: string, name: string, more = {}) => slackMember({ id, name: email.split("@")[0], updated: 1, profile: { email, real_name: name }, ...more })!;
  const members = [member("U0FARAH", "farah.ali@example.com", "Farah Ali"), member("U0ISHAN", "ishan.bose@example.com", "Ishan Bose"), member("U0HUGO", "hugo.mann@example.com", "Hugo Mann"), member("U0GITA", "gita.home@example.org", "Gita Sen"), member("U0GUEST", "visitor@example.org", "Val Visitor", { is_restricted: true }), member("U0ASHA", "asha.admin@example.com", "Asha Admin")];
  const channels = new Map(["C0GENERAL general", "C0ENG engineering", "C0ANN news"].map(line => { const [id, name] = line.split(" ") as [string, string]; return [id, { id, name, isPrivate: false, isArchived: false, isGeneral: name === "general", botIsMember: false, members: new Set<string>() }]; }));
  const groups = new Map([["S0ENG", { id: "S0ENG", handle: "eng", users: new Set<string>() }]]), calls: string[] = [], team = { id: "T1", name: "Example Interns" };
  const group = (row: { id: string; handle: string; users: Set<string> }) => ({ id: row.id, handle: row.handle, name: row.handle, description: "", userIds: [...row.users], disabled: false });
  const client = {
    authTest: async () => ({ teamId: team.id, team: team.name, url: "https://example.slack.com/", botUserId: "UBOT", botName: "portal", botId: "B1", scopes: [...SLACK_SCOPES] }),
    listMembers: async () => members, userGroupsAvailable: async () => true,
    listChannels: async () => [...channels.values()].map(({ members, ...rest }) => ({ ...rest, memberCount: members.size })),
    channelMembers: async (id: string) => [...channels.get(id)!.members],
    joinChannel: async (id: string) => { calls.push(`join ${id}`); channels.get(id)!.botIsMember = true; },
    invite: async (id: string, user: string) => { calls.push(`invite ${id} ${user}`); channels.get(id)!.members.add(user); },
    kick: async (id: string, user: string) => { calls.push(`kick ${id} ${user}`); channels.get(id)!.members.delete(user); },
    listUserGroups: async () => [...groups.values()].map(group), userGroupMembers: async (id: string) => [...groups.get(id)!.users],
    setUserGroupMembers: async (id: string, users: string[]) => { calls.push(`group ${id} ${[...users].sort().join(",")}`); groups.get(id)!.users = new Set(users); },
    createChannel: async (name: string, isPrivate: boolean) => { calls.push(`create ${name} ${isPrivate ? "private" : "public"}`); const channel = { id: `C0NEW${channels.size}`, name, isPrivate, isArchived: false, isGeneral: false, botIsMember: true, members: new Set<string>() }; channels.set(channel.id, channel); const { members, ...rest } = channel; return { ...rest, memberCount: 0 }; },
    setPurpose: async (id: string) => { calls.push(`purpose ${id}`); },
    createUserGroup: async ({ handle }: { handle: string }) => { calls.push(`new group ${handle}`); const made = { id: `S0NEW${groups.size}`, handle, users: new Set<string>() }; groups.set(made.id, made); return group(made); },
    postMessage: async (to: string, text: string) => { calls.push(`post ${to} ${text}`); },
  };
  return { client: client as unknown as SlackClient, calls, team };
}
let runs = 0;
/** One Slack sync now, and the calls that change something in Slack. The portal's own one follows 1.5 s after a change. */
async function sync() { await w.domain.execute("slack.sync", {}, w.admin, `slack-sync-number-${++runs}`); return slack.calls.splice(0); }

beforeAll(async () => {
  w = await createWorld("slack", { slack: slack.client });
  for (const name of ["Farah Ali", "Ishan Bose", "Gita Sen", "Hugo Mann"]) people[name] = await w.intern(name);
  people["Dina Roy"] = await w.intern("Dina Roy", { application: { batch: "Batch 2" }, intern: { batch: "Batch 2" } });
  people["Tess Trial"] = await w.intern("Tess Trial", { application: { test: true, slackAccount: { id: "U0TESS", name: "Tess", email: "tess.trial@example.com", linkedOn: "2026-12-01" } } });
  people["Tim Trial"] = await w.intern("Tim Trial", { application: { test: true } });
  await w.c("offers").insertMany(Object.values(people).map((person, index) => ({ _id: `OFR-${index}`, applicationId: person.application, status: "Accepted", startOn: "2026-11-02", endOn: "2099-12-31" })) as any);
  await w.domain.execute("slack.settings.save", { inviteLink: LINK, expiresOn, autoInvite: false }, w.admin, "slack-first-settings");
  await sync();
  await w.domain.execute("slack.targets", { refresh: true }, w.admin, "slack-first-targets");
  await w.c("interns").updateOne({ applicationId: id("Hugo Mann") } as any, { $set: { status: "Completed", endOn: "2026-12-01" } } as any);
  slack.calls.length = 0;
}, 60_000);
afterAll(() => w?.close(), 60_000);

const ruleId = async (name: string) => (await w.lookUp("slack_access_rules")).rules.find((rule: any) => rule.name === name)?.id;
const samples: Sample[] = [
  { action: "keep_in_slack", input: () => ({ application_id: id("Hugo Mann") }), after: async (_w, outcome) => { expect((await row("Hugo Mann")).slackAccount.keep).toBe(true); expect(outcome).toContain("Before, they weren't"); expect(slack.calls).toEqual([]); } },
  { action: "keep_in_slack", input: () => ({ application_id: id("Hugo Mann"), keep: false }), after: async () => expect((await row("Hugo Mann")).slackAccount.keep ?? false).toBe(false) },
  { action: "invite_to_slack", input: () => ({ application_ids: [id("Gita Sen"), id("Dina Roy")] }), emails: 2, card: ["2 Slack invite emails", expiresOn, "Gita Sen, Dina Roy"], after: () => expect(slack.calls).toEqual([]) },
  { action: "link_slack_account", input: () => ({ application_id: id("Gita Sen"), slack_member_id: "U0GITA" }), card: ["gita.home@example.org", "Not linked"], after: async () => expect((await row("Gita Sen")).slackAccount.id).toBe("U0GITA") },
  { action: "ignore_slack_member", input: () => ({ slack_member_id: "U0GUEST" }), card: ["visitor@example.org"] },
  { action: "ignore_slack_member", input: () => ({ slack_member_id: "U0GUEST", ignore: false }) },
  { action: "add_slack_access_rule", input: () => ({ name: "Engineers", roles: ["software-engineer"], batches: ["Batch 1"], channel_ids: ["C0ENG"], user_group_ids: ["S0ENG"] }), card: ["Software Engineer Intern, Batch 1", "#engineering, @eng", "Farah Ali"], after: async (_w, outcome) => {
    expect(outcome).toBe("The rule \"Engineers\" is on. It matches 3 interns, 3 of them in Slack.");
    expect((await sync()).sort()).toEqual(["group S0ENG U0FARAH,U0GITA,U0ISHAN", "invite C0ENG U0FARAH", "invite C0ENG U0GITA", "invite C0ENG U0ISHAN", "join C0ENG"]);
  } },
  { action: "change_slack_access_rule", input: async () => ({ rule_id: await ruleId("Engineers"), name: "Engineers and news", channel_ids: ["C0ENG", "C0ANN"], user_group_ids: [] }), card: ["Engineers → Engineers and news", "#news"], /* Slack refuses an empty group, so the last members stay in @eng for now. */ after: async () => expect((await sync()).sort()).toEqual(["invite C0ANN U0FARAH", "invite C0ANN U0GITA", "invite C0ANN U0ISHAN", "join C0ANN"]) },
  { action: "set_slack_access", input: () => ({ application_id: id("Ishan Bose"), target_id: "C0ANN", on: false }), card: ["In it", "Out of #news, even though an access rule gives it"], after: async () => expect(await sync()).toEqual(["kick C0ANN U0ISHAN"]) },
  { action: "set_slack_access", input: () => ({ application_id: id("Ishan Bose"), target_id: "S0ENG", on: true }), card: ["@eng"], after: async () => expect(await sync()).toEqual(["group S0ENG U0ISHAN"]) },
  { action: "unlink_slack_account", input: () => ({ application_id: id("Gita Sen") }), card: ["2 channels and groups"], after: async () => { expect((await row("Gita Sen")).slackAccount ?? null).toBeNull(); expect((await sync()).sort()).toEqual(["kick C0ANN U0GITA", "kick C0ENG U0GITA"]); } },
  { action: "switch_slack_access_rule", input: async () => ({ rule_id: await ruleId("Engineers and news"), on: false }), card: ["#engineering, #news"], after: async () => expect((await sync()).sort()).toEqual(["kick C0ANN U0FARAH", "kick C0ENG U0FARAH", "kick C0ENG U0ISHAN"]) },
  { action: "switch_slack_access_rule", input: async () => ({ rule_id: await ruleId("Engineers and news"), on: true }), after: async () => expect((await sync()).sort()).toEqual(["invite C0ANN U0FARAH", "invite C0ENG U0FARAH", "invite C0ENG U0ISHAN"]) },
  { action: "delete_slack_access_rule", input: async () => ({ rule_id: await ruleId("Engineers and news") }), card: ["Farah Ali"], after: async () => { expect((await w.lookUp("slack_access_rules")).rules).toEqual([]); expect((await sync()).length).toBe(3); } },
  { action: "add_slack_access_rule", test: true, input: () => ({ name: "Trial rule", channel_ids: ["C0ENG"] }), card: ["Tess Trial"] },
  { action: "create_slack_channel", input: () => ({ name: "#Batch1 Design", private: true }), card: ["#batch1-design", "Only people added to it"], after: () => expect(slack.calls.splice(0).filter(call => call.startsWith("create"))).toEqual(["create batch1-design private"]) },
  { action: "create_slack_user_group", input: () => ({ name: "Designers", handle: "@designers" }), card: ["@designers"], after: () => expect(slack.calls.splice(0).filter(call => call.startsWith("new"))).toEqual(["new group designers"]) },
  { action: "create_batch_slack_channels", input: () => ({ batch: "batch 1" }), card: ["#batch1-", "Farah Ali"], after: async () => { const calls = await sync(); expect(calls.filter(call => call.startsWith("create")).length).toBe(3); expect((await w.lookUp("slack_batches")).batches.find((batch: any) => batch.batch === "Batch 1").status).toBe("ready"); await sync(); } },
  { action: "switch_auto_batch_channels", input: async () => ({ on: !(await w.lookUp("slack_batches")).autoCreate }) },
  { action: "set_first_slack_batch", input: () => ({ batch: "Batch 2" }), card: ["Earlier batches: Batch 1", "Left out (", "Gita Sen"], after: async () => expect((await w.lookUp("slack_batches")).fromBatch).toBe("Batch 2") },
  { action: "set_first_slack_batch", input: () => ({}), card: ["From Batch 2", "None"], after: async () => { slack.calls.length = 0; } },
  { action: "send_slack_message", input: () => ({ application_ids: [id("Farah Ali"), id("Dina Roy")], message: "Hi {firstName}, the demo is at 4." }), card: ["Hi {firstName}, the demo is at 4.", "Dina Roy. They get nothing", "1 person"], after: async (_w, outcome) => { w.bag.message = outcome.match(/Message id: (\S+)\./)![1]; expect((await sync()).filter(call => call.startsWith("post"))).toEqual(["post U0FARAH Hi Farah, the demo is at 4."]); } },
  { action: "send_slack_message_to_batch", input: () => ({ batch: "Batch 1", message: "Demo day is Friday." }), card: ["Farah Ali", "Ishan Bose", "Gita Sen. They get nothing"], after: async () => expect((await sync()).filter(call => call.startsWith("post")).sort()).toEqual(["post U0FARAH Demo day is Friday.", "post U0ISHAN Demo day is Friday."]) },
  { action: "post_in_slack_channel", input: () => ({ channel_id: "C0ANN", message: "Office closed Monday." }), card: ["#news", "Office closed Monday."], after: async () => expect((await sync()).filter(call => call.startsWith("post"))).toEqual(["post C0ANN Office closed Monday."]) },
  { action: "change_slack_automatic_message", input: () => ({ which: "farewell", on: true, message: "Thank you, {firstName}." }), card: ["Thank you, {firstName}.", "when their internship ends"], after: async () => expect((await w.lookUp("slack_messages")).farewell).toMatchObject({ enabled: true, text: "Thank you, {firstName}." }) },
  { action: "switch_slack_auto_invites", input: () => ({ on: true }), card: [expiresOn], after: async () => {
    // The stored action never holds the link, and the saved one is still there.
    expect(JSON.stringify(await w.c("staff_assistant_actions").find({}).toArray())).not.toContain("join.slack.com");
    expect((await w.domain.execute("slack.overview", {}, w.admin)).invite).toMatchObject({ autoInvite: true, inviteLink: LINK });
    // Someone linked by hand, whose email Slack doesn't know, is emailed an invite once they are unlinked: the card says so.
    const list = await w.c("slack_state").findOne({ _id: "members" } as any) as any, member = (await row("Ishan Bose")).slackAccount.id, turnId = crypto.randomUUID();
    await w.c("slack_state").updateOne({ _id: "members" } as any, { $set: { members: list.members.map((item: any) => item.id === member ? { ...item, email: "other@example.com" } : item) } });
    await w.changes.prepare(w.key("real", turnId), { action: "unlink_slack_account", params: { application_id: id("Ishan Bose") } });
    const [card] = await w.changes.cards({ turnId }); expect(JSON.stringify(card!.preview)).toContain("1 Slack invite, by itself");
    await w.changes.reject(w.admin, { actionId: card!.id }); await w.c("slack_state").updateOne({ _id: "members" } as any, { $set: { members: list.members } });
  } },
  { action: "switch_slack_auto_invites", input: () => ({ on: false }) },
  { action: "sync_slack", input: () => ({}), card: ["Example Interns"], after: (_w, outcome) => expect(outcome).toMatch(/^Slack is synced\. 6 members/) },
  { action: "apply_slack_removals", input: async () => { await Bun.sleep(1800); slack.calls.length = 0; await w.c("slack_rules").updateMany({ batchChannels: "Batch 1" } as any, { $set: { enabled: false } }); await w.c("slack_state").updateOne({ _id: "access" } as any, { $set: { removalsPaused: 31 } }, { upsert: true }); return {}; }, card: ["Apply 31 paused", "Farah Ali: #batch1-", "Ishan Bose: #batch1-"], after: async () => { await w.c("slack_rules").updateMany({ batchChannels: "Batch 1" } as any, { $set: { enabled: true } }); const made = slack.calls.splice(0); expect(made.length).toBeGreaterThan(1); expect(made.filter(call => !/^kick \S+ (U0FARAH|U0ISHAN)$/.test(call))).toEqual([]); } },
  { action: "switch_slack_workspace", input: async () => { slack.team.id = "T2"; slack.team.name = "Example Two"; await sync().catch(() => {}); slack.calls.length = 0; expect((await w.lookUp("slack_overview")).workspaceSwitch).toEqual({ from: { name: "Example Interns" }, to: { name: "Example Two" }, linked: 4 }); return {}; }, card: ["Example Interns", "Example Two"], after: async (_w, outcome) => { expect(outcome).toMatch(/^The portal now uses Example Two\. \d people unlinked/); expect((await w.lookUp("slack_overview")).invite.status).toBe("missing"); expect(slack.calls).toEqual([]); } },
];

test("every change does what its card says, and asks Slack for exactly that", async () => {
  // The lookups are read half way, while the first workspace is still there.
  expect(await checkSamples(w, samples.slice(0, -1))).toEqual([]);
  expect(Object.keys(SLACK_CHANGES).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
}, 60_000);

test("Test mode reaches no real person, and a real chat no test account", async () => {
  await Bun.sleep(1800); // The sync the last change asked for.
  await w.domain.execute("slack.rules.save", { name: "Real rule", audience: { programIds: [], schedules: [], batches: ["Batch 1"] }, channelIds: ["C0ENG"], userGroupIds: ["S0ENG"], keepAfterEnd: false, enabled: false }, w.admin, "slack-real-rule-0001");
  await Bun.sleep(1800);
  const real = id("Farah Ali"), rule = await ruleId("Real rule"), before = await w.dump(), through: string[] = [], calls = slack.calls.length;
  const attempts: [string, Record<string, unknown>][] = [
    ["keep_in_slack", { application_id: real }], ["invite_to_slack", { application_ids: [id("Dina Roy")] }], ["link_slack_account", { application_id: id("Gita Sen"), slack_member_id: "U0GITA" }], ["unlink_slack_account", { application_id: real }], ["ignore_slack_member", { slack_member_id: "U0GUEST" }],
    ["set_slack_access", { application_id: real, target_id: "C0ANN", on: true }], ["change_slack_access_rule", { rule_id: rule, name: "x" }], ["switch_slack_access_rule", { rule_id: rule, on: true }], ["delete_slack_access_rule", { rule_id: rule }], ["create_slack_channel", { name: "x" }], ["create_slack_user_group", { name: "x", handle: "x" }],
    ["create_batch_slack_channels", { batch: "Batch 2" }], ["switch_auto_batch_channels", { on: true }], ["set_first_slack_batch", { batch: "Batch 2" }], ["send_slack_message", { application_ids: [id("Tess Trial"), real], message: "x" }], ["send_slack_message_to_batch", { batch: "Batch 1", message: "x" }], ["post_in_slack_channel", { channel_id: "C0ANN", message: "x" }],
    ["change_slack_automatic_message", { which: "welcome", on: true }], ["switch_slack_auto_invites", { on: true }], ["sync_slack", {}], ["apply_slack_removals", {}], ["switch_slack_workspace", {}],
  ];
  for (const [action, params] of attempts) await w.changes.prepare(w.key("test"), { action, params }).then(() => through.push(action), error => { if (!["TEST_SCOPE", "CONFLICT", "NOT_FOUND", "INVALID_REQUEST"].includes(error.code)) through.push(`${action} ${error.code}: ${error.message}`); });
  for (const [action, params] of [["unlink_slack_account", { application_id: id("Tess Trial") }], ["send_slack_message", { application_ids: [id("Tess Trial")], message: "x" }], ["invite_to_slack", { application_ids: [id("Tim Trial")] }]] as [string, Record<string, unknown>][]) await w.changes.prepare(w.key("real"), { action, params }).then(() => through.push(`${action} on a test account`), error => expect(error.code).toBe("TEST_SCOPE"));
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
  expect(slack.calls.length).toBe(calls);
}, 60_000);

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = async (action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
  expect(await refused("invite_to_slack", { application_ids: [id("Farah Ali")] })).toMatch(/already in Slack/);
  expect(await refused("invite_to_slack", { application_ids: [id("Hugo Mann")] })).toMatch(/isn't someone Slack is for/);
  expect(await refused("keep_in_slack", { application_id: id("Dina Roy") })).toMatch(/no linked Slack account/);
  expect(await refused("link_slack_account", { application_id: id("Dina Roy"), slack_member_id: "U0NOBODY" })).toMatch(/^NOT_FOUND/);
  expect(await refused("send_slack_message", { application_ids: [id("Dina Roy")], message: "x" })).toMatch(/isn't in Slack/);
  expect(await refused("send_slack_message", { application_ids: [id("Farah Ali"), id("Ishan Bose")], message: "x" })).toMatch(/everyone in Batch 1/);
  expect(await refused("send_slack_message", { application_ids: [id("Farah Ali")], message: "Hi {salary}" })).toMatch(/isn't available/);
  expect(await refused("post_in_slack_channel", { channel_id: "C0ANN", message: "Hi {firstName}" })).toMatch(/only work in messages to people/);
  expect(await refused("add_slack_access_rule", { name: "All", channel_ids: ["C0GENERAL"] })).toMatch(/can't be part of a rule/);
  expect(await refused("add_slack_access_rule", { name: "None" })).toMatch(/at least one channel/);
  expect(await refused("create_slack_channel", { name: "news" })).toMatch(/already a channel/);
  expect(await refused("create_batch_slack_channels", { batch: "Batch 9" })).toMatch(/no batch called Batch 9/);
  expect(await refused("apply_slack_removals", {})).toMatch(/No removals are paused/);
  expect(await refused("switch_slack_workspace", {})).toMatch(/already connected/);
});

test("the Slack lookups show what they keep, never the invite link, and change nothing", async () => {
  expect(await checkLookups(w, [
    { lookup: "slack_overview", shows: () => ["Example Interns", expiresOn], hides: () => [LINK, "inviteLink", "eventsPath"] }, { lookup: "slack_overview", test: true, hides: () => [LINK] },
    { lookup: "slack_batches", shows: () => ["Batch 1", "ready"] }, { lookup: "slack_access", params: () => ({ applicationId: id("Ishan Bose") }), shows: () => ["eng"] },
    { lookup: "slack_access_rules", shows: () => ["Real rule", "software-engineer"], hides: () => ["Trial rule"] }, { lookup: "slack_access_rules", test: true, shows: () => ["Trial rule"], hides: () => ["Real rule"] },
    { lookup: "slack_channels", shows: () => ["C0ENG", "S0ENG"] }, { lookup: "slack_unmatched_members", shows: () => ["Val Visitor", "Gita Sen"] }, { lookup: "slack_messages", shows: () => ["Demo day is Friday.", "Thank you, {firstName}."] },
    { lookup: "slack_message_status", params: world => ({ id: world.bag.message }), shows: () => ["Farah Ali"] },
    { lookup: "slack_people", shows: () => ["Farah Ali"], hides: () => [LINK] }, { lookup: "slack_people", test: true, hides: () => ["Farah Ali"] },
  ], { "slack_overview workspaceSwitch.from.name": "read below, once the workspace changes", "slack_overview workspaceSwitch.to.name": "same", "slack_overview workspaceSwitch.linked": "same" })).toEqual([]);
  await expect(w.lookUp("slack_access", { applicationId: id("Farah Ali") }, "test")).rejects.toMatchObject({ code: "TEST_SCOPE" });
}, 60_000);

test("moving to another workspace clears the old one, and nothing is asked of it", async () => {
  expect(await checkSamples(w, samples.slice(-1))).toEqual([]);
  expect(Object.keys(CONNECTED_LOOKUPS).filter(name => name.startsWith("slack_")).length).toBe(9);
}, 60_000);
