import { expect, test } from "bun:test";
import type { Principal } from "./domain";
import { createSlackAccess } from "../../src/modules/slack/slack-access";
import { escapeSlackText, fillMessage, SEND_ATTEMPTS } from "../../src/modules/slack/slack-messages";
import { SLACK_SCOPES, SlackError, slackMember, type SlackClient } from "../../src/modules/slack/slack-client";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@olentra.test", applicationId: null, sessionVersion: 1 };
const silent = { warn: () => {} };
const user = (id: string, email: string, name: string) => ({ id, name: email.split("@")[0], updated: 1, profile: { email, real_name: name } });
const MINUTE = 60_000;

/** farah and ishan: interning, in Slack (farah is in #interns). dina: interning, not in Slack. */
function setup() {
  const store = createMemoryDb();
  const apps = [
    { _id: "farah", name: "Farah <Formal>", email: "farah@intern.test", status: "Joined" },
    { _id: "ishan", name: "Ishan Instant", email: "ishan@intern.test", status: "Joined" },
    { _id: "dina", name: "Dina Dev", email: "dina@intern.test", status: "Joined" },
  ];
  store.seed("applications", apps);
  store.seed("offers", apps.map(app => ({ _id: `o-${app._id}`, applicationId: app._id, status: "Accepted" })));
  store.seed("interns", apps.map(app => ({ _id: `INT-${app._id}`, applicationId: app._id, status: "Active" })));
  let members = [user("U0FARAH", "farah@intern.test", "Farah Formal"), user("U0ISHAN", "ishan@intern.test", "Ishan Instant")];
  const sent: { channel: string; text: string }[] = [], joined: string[] = [];
  const failures = new Map<string, string[]>();
  let clock = Date.parse("2026-12-03T10:00:00Z");
  const client = {
    authTest: async () => ({ teamId: "T1", team: "Olentra", url: "https://olentra.slack.com/", botUserId: "UBOT", botName: "olentra_portal", botId: "B1", scopes: [...SLACK_SCOPES] }),
    listMembers: async () => members.map(member => slackMember(member)!),
    userGroupsAvailable: async () => true,
    listChannels: async () => [
      { id: "C0INTERNS", name: "interns", isPrivate: false, isArchived: false, isGeneral: false, botIsMember: false, memberCount: 1 },
      { id: "G0SECRET", name: "secret", isPrivate: true, isArchived: false, isGeneral: false, botIsMember: false, memberCount: 3 },
    ],
    listUserGroups: async () => [],
    channelMembers: async () => ["U0FARAH"],
    invite: async () => {},
    joinChannel: async (channelId: string) => { joined.push(channelId); },
    postMessage: async (channel: string, text: string) => {
      const queue = failures.get(channel);
      if (queue?.length) { const code = queue.shift()!; throw new SlackError(`Sending a Slack message failed (${code}).`, code, 200); }
      sent.push({ channel, text });
    },
  } as unknown as SlackClient;
  const access = createSlackAccess({ collection: name => store.collection(name) as any, slack: client, teamId: "T1", now: () => clock, logger: silent, nudgeDelayMs: null });
  const run = (method: string, params: Record<string, unknown> = {}) => access.execute(method, params, admin);
  return {
    store, access, run, sent, joined, failures, tick: (ms: number) => { clock += ms; },
    join: (member: ReturnType<typeof user>) => { members = [...members, member]; },
    app: (id: string) => store.collection("applications").rows.find(row => row._id === id)!,
    seedChannel: () => store.seed("slack_grants", [{ _id: "channel:C0INTERNS#U0FARAH", kind: "channel", targetId: "C0INTERNS", slackUserId: "U0FARAH", status: "preexisting" }]),
  };
}

test("an admin's text arrives exactly as typed, with names and channels filled in", () => {
  expect(escapeSlackText("Tom & Jerry <@channel>")).toBe("Tom &amp; Jerry &lt;@channel&gt;");
  expect(fillMessage("Hi {firstName} ({fullName}) — see {channels} & say <hi>", { name: "Ishan <b>Instant</b>", channels: ["#interns", "#eng"] }))
    .toBe("Hi Ishan ({Ishan &lt;b&gt;Instant&lt;/b&gt;}) — see #interns, #eng &amp; say &lt;hi&gt;".replace("{Ishan &lt;b&gt;Instant&lt;/b&gt;}", "Ishan &lt;b&gt;Instant&lt;/b&gt;"));
  expect(fillMessage("Welcome to {channels}", { name: "", channels: [] })).toBe("Welcome to your team's channels");
});

test("welcome messages go once to people linked after welcomes were switched on", async () => {
  const env = setup();
  await env.access.reconcile({ force: true });
  await env.access.execute("slack.targets", { refresh: true }, admin);
  env.seedChannel();
  await expect(env.run("slack.messages.saveSettings", { welcome: { enabled: true, text: "Hi {nickname}" } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const saved = await env.run("slack.messages.saveSettings", { welcome: { enabled: true, text: "Welcome {firstName}! You're in {channels}." }, farewell: { enabled: false } });
  expect(saved.welcome).toMatchObject({ enabled: true, since: "2026-12-03T10:00:00.000Z" });
  // Farah and Ishan were linked before welcomes were switched on: nothing for them.
  await env.access.reconcile({ force: true });
  expect(env.sent).toEqual([]);
  // Dina joins later and is welcomed once.
  env.tick(MINUTE);
  env.join(user("U0DINA", "dina@intern.test", "Dina Dev"));
  await env.access.reconcile({ force: true });
  expect(env.sent).toEqual([{ channel: "U0DINA", text: "Welcome Dina! You're in your team's channels." }]);
  expect(env.app("dina").slackAccount.welcomedOn).toBeInstanceOf(Date);
  await env.access.reconcile({ force: true });
  expect(env.sent).toHaveLength(1);
  expect(env.store.collection("staff_audit").rows.filter(row => row.action === "slack.welcomeSent").map(row => row.targetId)).toEqual(["dina"]);
});

test("a welcome that fails is tried again, a few times at most", async () => {
  const env = setup();
  await env.run("slack.messages.saveSettings", { welcome: { enabled: true, text: "Welcome {firstName}" } });
  env.tick(MINUTE);
  env.failures.set("U0FARAH", Array.from({ length: SEND_ATTEMPTS + 1 }, () => "ratelimited"));
  env.failures.set("U0ISHAN", ["ratelimited"]);
  for (let run = 0; run < SEND_ATTEMPTS + 2; run++) await env.access.reconcile({ force: true });
  expect(env.sent.map(entry => entry.channel)).toEqual(["U0ISHAN"]);
  expect(env.app("farah").slackAccount).toMatchObject({ welcomeAttempts: SEND_ATTEMPTS, welcomeError: expect.stringContaining("ratelimited") });
});

test("a farewell goes once when someone stops interning, and again if they come back and finish again", async () => {
  const env = setup();
  await env.run("slack.messages.saveSettings", { farewell: { enabled: true, text: "Thanks {firstName}!" } });
  await env.access.reconcile({ force: true });
  expect(env.sent).toEqual([]);
  const intern = () => env.store.collection("interns").rows.find(row => row.applicationId === "ishan")!;
  intern().status = "Dropped";
  await env.access.reconcile({ force: true });
  expect(env.sent).toEqual([{ channel: "U0ISHAN", text: "Thanks Ishan!" }]);
  await env.access.reconcile({ force: true });
  expect(env.sent).toHaveLength(1);
  intern().status = "Active";
  await env.access.reconcile({ force: true });
  intern().status = "Completed";
  await env.access.reconcile({ force: true });
  expect(env.sent).toHaveLength(2);
  expect(env.store.collection("staff_audit").rows.filter(row => row.action === "slack.farewellSent")).toHaveLength(2);
});

test("a farewell that fails is tried again in the next runs, up to the limit", async () => {
  const env = setup();
  await env.run("slack.messages.saveSettings", { farewell: { enabled: true, text: "Thanks {firstName}!" } });
  await env.access.reconcile({ force: true });
  env.store.collection("interns").rows.find(row => row.applicationId === "ishan")!.status = "Completed";
  env.failures.set("U0ISHAN", ["ratelimited"]);
  await env.access.reconcile({ force: true });
  expect(env.sent).toEqual([]);
  expect(env.app("ishan").slackAccount).toMatchObject({ farewellAttempts: 1 });
  await env.access.reconcile({ force: true });
  expect(env.sent).toEqual([{ channel: "U0ISHAN", text: "Thanks Ishan!" }]);
  expect(env.app("ishan").slackAccount.farewellOn).toBeInstanceOf(Date);
  expect(env.app("ishan").slackAccount.farewellAttempts).toBeUndefined();
  // Farah's keeps failing: tried SEND_ATTEMPTS times, then given up.
  env.store.collection("interns").rows.find(row => row.applicationId === "farah")!.status = "Dropped";
  env.failures.set("U0FARAH", Array(SEND_ATTEMPTS + 2).fill("ratelimited"));
  for (let run = 0; run < SEND_ATTEMPTS + 2; run++) await env.access.reconcile({ force: true });
  expect(env.failures.get("U0FARAH")).toHaveLength(2);
  expect(env.app("farah").slackAccount).toMatchObject({ farewellAttempts: SEND_ATTEMPTS });
  expect(env.sent).toHaveLength(1);
});

test("messages to chosen interns and channel posts are delivered with a status for each person", async () => {
  const env = setup();
  await env.access.reconcile({ force: true });
  await env.access.execute("slack.targets", { refresh: true }, admin);
  await env.run("slack.rules.save", { name: "Every intern", channelIds: ["C0INTERNS"] });
  await env.access.reconcile({ force: true });
  await expect(env.run("slack.message.send", { applicationIds: ["farah"], text: "   " })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(env.run("slack.message.send", { applicationIds: ["dina"], text: "Hello" })).rejects.toMatchObject({ code: "CONFLICT" });
  env.failures.set("U0ISHAN", ["user_not_found"]);
  const queued = await env.run("slack.message.send", { applicationIds: ["farah", "ishan", "dina", "nobody"], text: "Hi {firstName}, standup moved to 11 <today> in {channels}" });
  expect(queued).toMatchObject({ kind: "dm", status: "sending", counts: { pending: 2, skipped: 2, sent: 0, failed: 0 } });
  await env.access.reconcile({ quick: true });
  const done = await env.run("slack.message.status", { id: queued.id });
  expect(done).toMatchObject({ status: "done", counts: { sent: 1, failed: 1, skipped: 2, pending: 0 } });
  expect(done.recipients.map((recipient: any) => [recipient.applicationId, recipient.status, recipient.reason])).toEqual([["farah", "sent", null], ["ishan", "failed", null], ["dina", "skipped", "not_in_slack"], ["nobody", "skipped", "not_found"]]);
  expect(env.sent).toEqual([{ channel: "U0FARAH", text: "Hi Farah, standup moved to 11 &lt;today&gt; in #interns" }]);

  await expect(env.run("slack.message.send", { channelId: "C0INTERNS", text: "Hi {firstName}" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(env.run("slack.message.send", { channelId: "G0SECRET", text: "Hello" })).rejects.toMatchObject({ code: "CONFLICT" });
  env.tick(MINUTE);
  const post = await env.run("slack.message.send", { channelId: "C0INTERNS", text: "Demo day is Friday & everyone's welcome" });
  await env.access.reconcile({ quick: true });
  expect(env.joined).toEqual(["C0INTERNS"]);
  expect(env.sent.at(-1)).toEqual({ channel: "C0INTERNS", text: "Demo day is Friday &amp; everyone's welcome" });
  expect(await env.run("slack.message.status", { id: post.id })).toMatchObject({ kind: "channel", channel: "#interns", status: "done", counts: { sent: 1 } });
  expect((await env.run("slack.messages")).recent.map((row: any) => row.kind)).toEqual(["channel", "dm"]);
  expect(env.store.collection("staff_audit").rows.filter(row => row.action === "slack.messageSent").map(row => row.detail.kind)).toEqual(["dm", "channel"]);
});

test("finished interns still in Slack are listed until deactivated, unless kept on purpose", async () => {
  const env = setup();
  await env.access.reconcile({ force: true });
  env.store.collection("interns").rows.find(row => row.applicationId === "ishan")!.status = "Completed";
  const listed = async () => (await env.run("slack.list", { pageSize: 50 })).items.find((item: any) => item.applicationId === "ishan").status;
  expect(await listed()).toBe("should_deactivate");
  expect((await env.run("slack.overview")).problems.map((problem: any) => problem.code)).toContain("deactivate_needed");
  expect(await env.run("slack.keep", { applicationId: "ishan" })).toEqual({ applicationId: "ishan", kept: true });
  expect(await listed()).toBe("kept");
  expect((await env.run("slack.overview")).problems.map((problem: any) => problem.code)).not.toContain("deactivate_needed");
  await env.run("slack.keep", { applicationId: "ishan", keep: false });
  expect(await listed()).toBe("should_deactivate");
  await expect(env.run("slack.keep", { applicationId: "dina" })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(env.store.collection("staff_audit").rows.filter(row => row.action.startsWith("slack.") && row.action.includes("kept")).map(row => row.action)).toEqual(["slack.kept", "slack.unkept"]);
});
