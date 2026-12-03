import { expect, test } from "bun:test";
import { slackSignature, verifySlackRequest } from "../../src/modules/slack/slack-webhook";
import { createSlackEventRoutes, SLACK_EVENTS_PATH } from "../../src/interfaces/http/slack-events.routes";

const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";

test("signs requests the way Slack documents it", () => {
  // The worked example in Slack's "Verifying requests from Slack" guide.
  const body = "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c";
  expect(slackSignature(SECRET, "1531420618", body)).toBe("v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503");
});

test("accepts only fresh, correctly signed requests", () => {
  const now = Date.parse("2026-12-03T10:00:00Z"), ts = String(Math.floor(now / 1000)), body = '{"type":"event_callback"}';
  const signature = slackSignature(SECRET, ts, body);
  expect(verifySlackRequest({ secret: SECRET, timestamp: ts, signature, rawBody: body, now })).toEqual({ ok: true });
  expect(verifySlackRequest({ secret: SECRET, timestamp: ts, signature, rawBody: `${body} `, now })).toEqual({ ok: false, reason: "signature" });
  expect(verifySlackRequest({ secret: "another-secret", timestamp: ts, signature, rawBody: body, now })).toEqual({ ok: false, reason: "signature" });
  expect(verifySlackRequest({ secret: SECRET, timestamp: ts, signature: signature.slice(0, -1), rawBody: body, now })).toEqual({ ok: false, reason: "signature" });
  // Replays: more than five minutes either way.
  expect(verifySlackRequest({ secret: SECRET, timestamp: ts, signature, rawBody: body, now: now + 6 * 60_000 })).toEqual({ ok: false, reason: "stale" });
  expect(verifySlackRequest({ secret: SECRET, timestamp: String(now), signature: slackSignature(SECRET, String(now), body), rawBody: body, now })).toEqual({ ok: false, reason: "stale" });
  expect(verifySlackRequest({ secret: SECRET, timestamp: "12a", signature, rawBody: body, now })).toEqual({ ok: false, reason: "stale" });
  expect(verifySlackRequest({ secret: SECRET, timestamp: null, signature, rawBody: body, now })).toEqual({ ok: false, reason: "missing" });
  expect(verifySlackRequest({ secret: SECRET, timestamp: ts, signature: null, rawBody: body, now })).toEqual({ ok: false, reason: "missing" });
});

test("the events route answers Slack's URL check, stores signed events and drops everything else", async () => {
  const stored: any[] = [], warnings: string[] = [];
  const sendJson = (body: unknown, _origin: string | null, status = 200) => new Response(JSON.stringify(body), { status });
  const routes = createSlackEventRoutes({ secret: SECRET, teamId: "T1", ingest: async delivery => { stored.push(delivery); }, sendJson, logger: { warn: message => { warnings.push(message); } } });
  const post = (payload: unknown, { sign = true, ts = String(Math.floor(Date.now() / 1000)) } = {}) => {
    const body = JSON.stringify(payload);
    return routes.receive(new Request(`https://ws.example.test${SLACK_EVENTS_PATH}`, { method: "POST", body, headers: { "content-type": "application/json", ...(sign ? { "x-slack-request-timestamp": ts, "x-slack-signature": slackSignature(SECRET, ts, body) } : {}) } }));
  };
  const user = { id: "U1", profile: { email: "farah@intern.test" } };

  const check = await post({ type: "url_verification", token: "legacy", challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" });
  expect(check.status).toBe(200);
  expect(await check.json()).toEqual({ challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" });

  // Unsigned or old requests are refused before anything is read, the URL check included.
  expect((await post({ type: "url_verification", challenge: "abc" }, { sign: false })).status).toBe(401);
  expect((await post({ type: "event_callback", team_id: "T1", event_id: "Ev0JOIN0001", event: { type: "team_join", user } }, { sign: false })).status).toBe(401);
  expect((await post({ type: "event_callback", team_id: "T1", event_id: "Ev0JOIN0001", event: { type: "team_join", user } }, { ts: String(Math.floor(Date.now() / 1000) - 600) })).status).toBe(401);
  expect(stored).toHaveLength(0);

  expect((await post({ type: "event_callback", team_id: "T1", event_id: "Ev0JOIN0001", event_time: 1764756000, event: { type: "team_join", user } })).status).toBe(200);
  expect(stored).toEqual([{ eventId: "Ev0JOIN0001", teamId: "T1", eventTime: 1764756000, event: { type: "team_join", user } }]);

  // Another workspace's events are acknowledged (so Slack doesn't retry) and dropped.
  expect((await post({ type: "event_callback", team_id: "T999", event_id: "Ev0OTHER002", event: { type: "team_join", user } })).status).toBe(200);
  expect((await post({ type: "app_rate_limited", team_id: "T1", minute_rate_limited: 1 })).status).toBe(200);
  expect(stored).toHaveLength(1);
  expect(warnings).toEqual(["Slack event rejected", "Slack event rejected", "Slack event rejected", "Slack event from another workspace ignored", "Slack paused event delivery: too many events"]);

  await expect(post({ type: "event_callback", team_id: "T1", event: { type: "team_join", user } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const off = createSlackEventRoutes({ secret: null, ingest: async () => {}, sendJson });
  await expect(off.receive(new Request("https://x.test", { method: "POST", body: "{}" }))).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});
