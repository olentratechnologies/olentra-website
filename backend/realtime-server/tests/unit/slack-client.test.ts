import { expect, test } from "bun:test";
import { createSlackClient, readSlackConfig, slackMember, SlackError, type SlackConfig } from "../../src/modules/slack/slack-client";

const config: SlackConfig = { botToken: "xoxb-test-token", signingSecret: "secret", teamId: null, apiUrl: "https://slack.test/api" };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const noSleep = { sleep: async () => {} };

/** A Slack stand-in: records each call (method and form fields) and answers with `reply`. */
function recorder(reply: (method: string, form: URLSearchParams, nth: number) => Response) {
  const calls: { method: string; form: URLSearchParams; init: RequestInit }[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    const method = url.replace(`${config.apiUrl}/`, "");
    const form = new URLSearchParams(String(init.body || ""));
    calls.push({ method, form, init });
    return reply(method, form, calls.filter(call => call.method === method).length);
  };
  return { calls, fetcher };
}

test("config is off unless enabled with a bot token and signing secret", () => {
  expect(readSlackConfig({})).toBeNull();
  expect(readSlackConfig({ SLACK_BOT_TOKEN: "xoxb-1", SLACK_SIGNING_SECRET: "s" })).toBeNull();
  expect(readSlackConfig({ SLACK_ENABLED: "on", SLACK_BOT_TOKEN: "xoxb-1" })).toBeNull();
  // A user token (xoxp-) would act as a person; only the app's bot token is accepted.
  expect(readSlackConfig({ SLACK_ENABLED: "on", SLACK_BOT_TOKEN: "xoxp-1", SLACK_SIGNING_SECRET: "s" })).toBeNull();
  expect(readSlackConfig({ SLACK_ENABLED: "on", SLACK_BOT_TOKEN: " xoxb-1 ", SLACK_SIGNING_SECRET: " s " })).toEqual({ botToken: "xoxb-1", signingSecret: "s", teamId: null, apiUrl: "https://slack.com/api" });
  expect(readSlackConfig({ SLACK_ENABLED: "true", SLACK_BOT_TOKEN: "xoxb-1", SLACK_SIGNING_SECRET: "s", SLACK_TEAM_ID: " T012AB3CD ", SLACK_API_URL: "https://x.test/api/" })).toMatchObject({ teamId: "T012AB3CD", apiUrl: "https://x.test/api" });
});

test("calls Slack with the bot token as a form post and reads the token's scopes", async () => {
  const { calls, fetcher } = recorder(() => json({ ok: true, team_id: "T1", team: "Olentra", url: "https://olentra.slack.com/", user_id: "UBOT", user: "olentra_portal", bot_id: "B1" }, 200, { "x-oauth-scopes": "users:read, users:read.email,chat:write" }));
  const client = createSlackClient(config, { fetcher, ...noSleep });
  expect(await client.authTest()).toEqual({ teamId: "T1", team: "Olentra", url: "https://olentra.slack.com/", botUserId: "UBOT", botName: "olentra_portal", botId: "B1", scopes: ["users:read", "users:read.email", "chat:write"] });
  expect(calls[0]!.method).toBe("auth.test");
  expect(calls[0]!.init.method).toBe("POST");
  expect(calls[0]!.init.headers).toMatchObject({ Authorization: "Bearer xoxb-test-token", "Content-Type": "application/x-www-form-urlencoded" });
});

test("reads every page of members and keeps only the fields the portal needs", async () => {
  const pages = [
    { ok: true, members: [{ id: "U0FARAH", name: "farah", updated: 10, profile: { email: "Farah@Intern.Test", real_name: "Farah Formal", display_name: "farah", phone: "+91 99999" } }, { id: "UBOT1", name: "portal", is_bot: true, profile: {} }], response_metadata: { next_cursor: "c2" } },
    { ok: true, members: [{ id: "U0OLD", name: "old", deleted: true, is_restricted: true, profile: {} }, { id: "USLACKBOT", name: "slackbot", profile: {} }, { nonsense: true }], response_metadata: { next_cursor: "" } },
  ];
  const { calls, fetcher } = recorder((_method, _form, nth) => json(pages[nth - 1]));
  const members = await createSlackClient(config, { fetcher, ...noSleep }).listMembers();
  expect(calls.map(call => [call.method, call.form.get("cursor"), call.form.get("limit")])).toEqual([["users.list", null, "200"], ["users.list", "c2", "200"]]);
  expect(members).toEqual([
    { id: "U0FARAH", name: "farah", realName: "Farah Formal", displayName: "farah", email: "farah@intern.test", deleted: false, bot: false, guest: false, owner: false, admin: false, updated: 10 },
    { id: "UBOT1", name: "portal", realName: "", displayName: "", email: null, deleted: false, bot: true, guest: false, owner: false, admin: false, updated: 0 },
    { id: "U0OLD", name: "old", realName: "", displayName: "", email: null, deleted: true, bot: false, guest: true, owner: false, admin: false, updated: 0 },
    { id: "USLACKBOT", name: "slackbot", realName: "", displayName: "", email: null, deleted: false, bot: true, guest: false, owner: false, admin: false, updated: 0 },
  ]);
  expect(slackMember({ id: "not-a-user" })).toBeNull();
  expect(slackMember({ id: "W1ABC", is_app_user: true, is_ultra_restricted: true })).toMatchObject({ bot: true, guest: true });
});

test("Slack's errors keep their code and say what to fix, without the token", async () => {
  const { fetcher } = recorder(method => method === "auth.test" ? json({ ok: false, error: "invalid_auth" }) : json({ ok: false, error: "missing_scope", needed: "users:read.email", provided: "users:read" }));
  const client = createSlackClient(config, { fetcher, ...noSleep });
  const rejected = await client.authTest().catch(error => error);
  expect(rejected).toBeInstanceOf(SlackError);
  expect(rejected).toMatchObject({ code: "invalid_auth", status: 200 });
  expect(rejected.message).toContain("SLACK_BOT_TOKEN");
  expect(rejected.message).not.toContain("xoxb-test-token");
  const missing = await client.listMembers().catch(error => error);
  expect(missing).toMatchObject({ code: "missing_scope", needed: "users:read.email" });
  expect(missing.message).toContain("users:read.email");
});

test("waits out rate limits and retries server errors, then gives up", async () => {
  const waits: number[] = [];
  let n = 0;
  const flaky = async () => (++n === 1 ? json({ ok: false, error: "ratelimited" }, 429, { "retry-after": "2" }) : n === 2 ? new Response("busy", { status: 503 }) : json({ ok: true, team_id: "T1" }));
  await createSlackClient(config, { fetcher: flaky, sleep: async ms => { waits.push(ms); } }).authTest();
  expect(waits).toEqual([2000, 2000]);

  const down: number[] = [];
  const failing = await createSlackClient(config, { fetcher: async () => new Response("down", { status: 502 }), sleep: async ms => { down.push(ms); } }).authTest().catch(error => error);
  expect(failing).toMatchObject({ code: "http_502", status: 502 });
  expect(down).toEqual([1000, 2000, 4000]);

  let tries = 0;
  const offline = await createSlackClient(config, { fetcher: async () => { tries++; throw new TypeError("fetch failed"); }, ...noSleep }).authTest().catch(error => error);
  expect(offline).toMatchObject({ code: "unreachable", status: 0 });
  expect(offline.message).toContain("couldn't be reached");
  expect(tries).toBe(4);
});

test("a workspace without user groups is told apart from other failures", async () => {
  let reply: unknown = { ok: true, usergroups: [] };
  const client = createSlackClient(config, { fetcher: async () => json(reply), ...noSleep });
  expect(await client.userGroupsAvailable()).toBe(true);
  reply = { ok: false, error: "paid_teams_only" };
  expect(await client.userGroupsAvailable()).toBe(false);
  reply = { ok: false, error: "missing_scope", needed: "usergroups:read" };
  await expect(client.userGroupsAvailable()).rejects.toMatchObject({ code: "missing_scope" });
});
