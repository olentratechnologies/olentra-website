import { expect, test } from "bun:test";
import type { Principal } from "./domain";
import { createSlackAccess, INVITE_REPEAT_MS, MAX_INVITES_PER_REQUEST } from "../../src/modules/slack/slack-access";
import { SLACK_SCOPES, slackMember, type SlackClient } from "../../src/modules/slack/slack-client";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@olentra.test", applicationId: null, sessionVersion: 1 };
const silent = { warn: () => {} };
const LINK = "https://join.slack.com/t/olentra-technologies/shared_invite/zt-3abc123-AbCdEfGhIjKlMnOpQrStUv";
const user = (id: string, email: string, extra: Record<string, unknown> = {}) => ({ id, name: email.split("@")[0], updated: 1, profile: { email, real_name: email.split("@")[0] }, ...extra });

/**
 * farah: in Slack. ishan, rahul: interning, not in Slack. gone: completed, not in Slack.
 * tess: a test account, not in Slack. zara: in Slack under the same email, not linked yet.
 */
function setup({ withSlack = true, members = [user("U0FARAH", "farah@intern.test"), user("U0ZARA", "zara@intern.test")] } = {}) {
  const store = createMemoryDb();
  const apps = [
    { _id: "farah", name: "Farah Formal", email: "farah@intern.test", status: "Joined", program: "Software Engineer Intern" },
    { _id: "ishan", name: "Ishan Instant", email: "ishan@intern.test", status: "Joined", program: "Software Engineer Intern" },
    { _id: "rahul", name: "Rahul Kumar", email: "rahul@intern.test", status: "Selected", program: "Business Development Intern" },
    { _id: "gone", name: "Gita Gone", email: "gone@intern.test", status: "Joined" },
    { _id: "tess", name: "Tess Test", email: "tess@intern.test", status: "Joined", test: true },
    { _id: "zara", name: "Zara Zed", email: "zara@intern.test", status: "Joined" },
  ];
  store.seed("applications", apps);
  store.seed("offers", apps.map(app => ({ _id: `o-${app._id}`, applicationId: app._id, status: "Accepted" })));
  store.seed("interns", apps.filter(app => app._id !== "rahul").map(app => ({ _id: `INT-${app._id}`, applicationId: app._id, status: app._id === "gone" ? "Completed" : "Active" })));
  const queued: Record<string, string>[] = [];
  let clock = Date.parse("2026-12-03T10:00:00Z");
  const client = {
    authTest: async () => ({ teamId: "T1", team: "Olentra", url: "https://olentra-technologies.slack.com/", botUserId: "UBOT", botName: "olentra_portal", botId: "B1", scopes: [...SLACK_SCOPES] }),
    listMembers: async () => members.map(member => slackMember(member)!),
    userGroupsAvailable: async () => true,
    listChannels: async () => [{ id: "C0INTERNS", name: "interns", isPrivate: false, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 1 }],
    listUserGroups: async () => [],
    channelMembers: async () => ["U0FARAH"],
  } as unknown as SlackClient;
  const access = createSlackAccess({
    collection: name => store.collection(name) as any, slack: withSlack ? client : null, teamId: "T1", now: () => clock, logger: silent, nudgeDelayMs: null,
    enqueue: async payload => { queued.push(payload); },
  });
  const save = (settings: Record<string, unknown>) => access.execute("slack.settings.save", settings, admin);
  const send = (applicationIds: string[], extra: Record<string, unknown> = {}) => access.execute("slack.invite.send", { applicationIds, ...extra }, admin);
  const status = async (applicationId: string, extra: Record<string, unknown> = {}) => (await access.execute("slack.list", { pageSize: 100, ...extra }, admin)).items.find((item: any) => item.applicationId === applicationId);
  return { store, access, queued, save, send, status, tick: (ms: number) => { clock += ms; } };
}

test("the invite link is checked, saved with its expiry, and never written to the audit log", async () => {
  const { save, access, store } = setup();
  await expect(save({ inviteLink: "https://example.com/join", expiresOn: "2026-12-30" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(save({ inviteLink: LINK })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(save({ inviteLink: LINK, expiresOn: "2026-12-01" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(save({ inviteLink: LINK, expiresOn: "2028-12-01" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(save({ autoInvite: true })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(await save({ inviteLink: LINK, expiresOn: "2027-01-02" })).toMatchObject({ inviteLink: LINK, expiresOn: "2027-01-02", autoInvite: false, status: "valid", daysLeft: 30, updatedByName: "Asha Admin" });
  const audit = store.collection("staff_audit").rows.find(row => row.action === "slack.settingsSaved")!;
  expect(audit.detail).toEqual({ linkChanged: true, linkRemoved: false, expiresOn: "2027-01-02", autoInvite: false, autoInviteChanged: false });
  expect(JSON.stringify(audit)).not.toContain("shared_invite");
  expect((await access.execute("slack.overview", {}, admin)).invite).toMatchObject({ inviteLink: LINK, status: "valid", emailEnabled: true });
});

test("invites go to interns who should be in Slack and aren't, once per click", async () => {
  const { access, save, send, queued, status, store, tick } = setup();
  await access.reconcile({ force: true });
  await expect(send(["ishan"])).rejects.toMatchObject({ code: "CONFLICT" });
  await save({ inviteLink: LINK, expiresOn: "2027-01-02" });
  const result = await send(["ishan", "rahul", "farah", "gone", "zara", "tess", "nobody"]);
  expect(result.queued).toBe(2);
  expect(result.skipped).toEqual([
    { applicationId: "farah", reason: "in_slack" }, { applicationId: "gone", reason: "not_interning" }, { applicationId: "zara", reason: "in_slack" },
    // Test accounts aren't touched outside Test mode.
    { applicationId: "tess", reason: "not_found" }, { applicationId: "nobody", reason: "not_found" },
  ]);
  expect(queued).toEqual([{ applicationId: "ishan", status: "slack-invite" }, { applicationId: "rahul", status: "slack-invite" }]);
  expect(await status("ishan")).toMatchObject({ status: "invited", invite: { count: 1, auto: false } });
  expect(store.collection("staff_audit").rows.filter(row => row.action === "slack.inviteSent").map(row => [row.targetId, row.detail.auto])).toEqual([["ishan", false], ["rahul", false]]);
  // A second click straight away doesn't send it twice; later it's a resend.
  expect(await send(["ishan"])).toEqual({ queued: 0, skipped: [{ applicationId: "ishan", reason: "just_sent" }] });
  tick(INVITE_REPEAT_MS + 1);
  expect((await send(["ishan"])).queued).toBe(1);
  expect(await status("ishan")).toMatchObject({ invite: { count: 2 } });
  expect((await send(["tess"], { testMode: true })).queued).toBe(1);
  await expect(send(Array.from({ length: MAX_INVITES_PER_REQUEST + 1 }, (_, index) => `x${index}`))).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("the \"waiting\" filter lists everyone not in Slack yet, invited or not", async () => {
  const { access, save, send } = setup();
  await access.reconcile({ force: true });
  await save({ inviteLink: LINK, expiresOn: "2027-01-02" });
  await send(["ishan"]);
  const ids = async (status: string) => (await access.execute("slack.list", { status, pageSize: 100 }, admin)).items.map((item: any) => item.applicationId).sort();
  expect(await ids("invited")).toEqual(["ishan"]);
  expect(await ids("not_in_slack")).toEqual(["rahul"]);
  expect(await ids("waiting")).toEqual(["ishan", "rahul"]);
});

test("just before sending, the email is dropped if they've joined, stopped interning, or the link expired", async () => {
  const { access, save, tick } = setup();
  await access.reconcile({ force: true });
  expect(await access.inviteCheck("ishan")).toBeNull();
  await save({ inviteLink: LINK, expiresOn: "2026-12-10" });
  expect(await access.inviteCheck("ishan")).toEqual({ inviteUrl: LINK, expiresOn: "2026-12-10" });
  expect(await access.inviteCheck("farah")).toBeNull();
  expect(await access.inviteCheck("zara")).toBeNull();
  expect(await access.inviteCheck("gone")).toBeNull();
  tick(8 * 86_400_000);
  expect(await access.inviteCheck("ishan")).toBeNull();
  const overview = await access.execute("slack.overview", {}, admin);
  expect(overview.problems.map((problem: any) => problem.code)).toContain("invite_link_expired");
});

test("automatic invites email each real intern once, and only while switched on", async () => {
  const { access, save, queued, store } = setup();
  await save({ inviteLink: LINK, expiresOn: "2027-01-02" });
  expect((await access.reconcile({ force: true }) as any).invited).toBe(0);
  expect((await access.execute("slack.overview", {}, admin)).invite.notInvited).toBe(2);
  await save({ inviteLink: LINK, expiresOn: "2027-01-02", autoInvite: true });
  expect((await access.reconcile({ force: true }) as any).invited).toBe(2);
  expect(queued.map(payload => payload.applicationId).sort()).toEqual(["ishan", "rahul"]);
  expect(store.collection("staff_audit").rows.filter(row => row.action === "slack.inviteSent").every(row => row.actorName === "Slack sync" && row.detail.auto === true)).toBe(true);
  await access.reconcile({ force: true });
  expect(queued).toHaveLength(2);
  // Quick runs (after an event or a change) never send invites.
  store.seed("applications", [{ _id: "new", name: "Nia New", email: "nia@intern.test", status: "Selected" }]);
  store.seed("offers", [{ _id: "o-new", applicationId: "new", status: "Accepted" }]);
  await access.reconcile({ quick: true });
  expect(queued).toHaveLength(2);
  await access.reconcile({ force: true });
  expect(queued.map(payload => payload.applicationId)).toContain("new");
});

test("a new invite link goes once more to interns still waiting, never to anyone who already has it", async () => {
  const { access, save, queued, send, tick } = setup();
  await save({ inviteLink: LINK, expiresOn: "2027-01-02" });
  await send(["ishan"]);
  await save({ inviteLink: LINK, expiresOn: "2027-01-02", autoInvite: true });
  await access.reconcile({ force: true });
  // Ishan already has this link: only Rahul gets it.
  expect(queued.map(payload => payload.applicationId)).toEqual(["ishan", "rahul"]);
  // Saving the same link again changes nothing.
  await save({ inviteLink: LINK, expiresOn: "2027-01-05", autoInvite: true });
  await access.reconcile({ force: true });
  expect(queued).toHaveLength(2);
  // A month later the link is replaced: both are still waiting, so both get the new one, once.
  tick(25 * 86_400_000);
  await save({ inviteLink: `${LINK}x`, expiresOn: "2027-01-30", autoInvite: true });
  expect((await access.execute("slack.overview", {}, admin)).invite.notInvited).toBe(2);
  await access.reconcile({ force: true });
  await access.reconcile({ force: true });
  expect(queued.map(payload => payload.applicationId)).toEqual(["ishan", "rahul", "ishan", "rahul"]);
  expect((await access.execute("slack.overview", {}, admin)).invite.notInvited).toBe(0);
});

test("interns see their own Slack status: the invite link while they need it, their channels once in", async () => {
  const { access, save, store } = setup();
  await access.reconcile({ force: true });
  const intern = (applicationId: string): Principal => ({ id: `acct-${applicationId}`, role: "intern", name: applicationId, email: `${applicationId}@intern.test`, applicationId, applicationIds: [applicationId], sessionVersion: 1 });
  expect(await access.internView(intern("ishan"))).toEqual({ enabled: true, status: "not_in_slack", workspaceUrl: "https://olentra-technologies.slack.com/", inviteUrl: null, expiresOn: null });
  await save({ inviteLink: LINK, expiresOn: "2027-01-02" });
  expect(await access.internView(intern("ishan"))).toMatchObject({ status: "not_in_slack", inviteUrl: LINK, expiresOn: "2027-01-02" });
  // Finished interns aren't offered the link.
  expect(await access.internView(intern("gone"))).toEqual({ enabled: true, status: "none" });
  store.seed("slack_grants", [{ _id: "channel:C0INTERNS#U0FARAH", kind: "channel", targetId: "C0INTERNS", slackUserId: "U0FARAH", status: "added" }]);
  await access.execute("slack.targets", { refresh: true }, admin);
  const farah = await access.internView(intern("farah"));
  expect(farah).toEqual({ enabled: true, status: "in_slack", workspaceUrl: "https://olentra-technologies.slack.com/", name: "farah", channels: [{ name: "#interns", url: "https://olentra-technologies.slack.com/archives/C0INTERNS" }] });
  expect(JSON.stringify(farah)).not.toContain("shared_invite");
  expect(await setup({ withSlack: false }).access.internView(intern("ishan"))).toEqual({ enabled: false });
});

test("the invitation email's button is the Slack link, with the day it stops working", () => {
  const mail = createInternshipMailer("").renderAutomated("slack-invite", { name: "Ishan Instant", programName: "Software Engineer Intern", portalUrl: "https://olentra.test/intern/portal", slack: { inviteUrl: LINK, expiresOn: "2027-01-02" } });
  expect(mail.subject).toBe("Join the Olentra team on Slack");
  expect(mail.html).toContain(`href="${LINK}"`);
  expect(mail.html).toContain("Join Olentra on Slack");
  expect(mail.text).toContain("Saturday, 02 January 2027");
  expect(mail.text).toContain("Hi Ishan,");
});
