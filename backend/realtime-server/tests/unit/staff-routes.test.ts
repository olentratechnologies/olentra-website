import { afterEach, expect, test } from "bun:test";
import { createRealtimeServer } from "../../src/app/create-service";
import { readRealtimeEnvironment, staffApiPort, staffApiPortProblem } from "../../src/config/env";
import { logger as realLogger } from "../../src/infrastructure/observability/logger";
import { createAgentRoutes } from "../../src/interfaces/http/agent.routes";
import { STAFF_API_PREFIX, createStaffRoutes } from "../../src/interfaces/http/staff.routes";
import { STAFF_API_LIMITS, type StaffApi, type StaffApiResult, type WhoAmI } from "../../src/modules/staff-access/staff-api";
import type { StaffKey } from "../../src/modules/staff-access/staff-keys";
import { DomainError } from "../../src/shared/errors";

// The routes are tested with a stand-in API and a stand-in key lookup: what a read returns and which
// keys exist are tested with those modules. Only the listener tests at the end open a port.
const PORT = 43917;
const key: StaffKey = { id: "STK-11111111-1111-4111-8111-111111111111", accountId: "ACC-asha", label: "Asha · laptop", scope: "real", readOnly: true, expiresAt: null, tokenHint: "aaaa" };
const otherKey: StaffKey = { ...key, id: "STK-22222222-2222-4222-8222-222222222222", accountId: "ACC-ravi", label: "Ravi · laptop", tokenHint: "bbbb" };
const secret = `osk_${"a".repeat(43)}`, otherSecret = `osk_${"b".repeat(43)}`, wrongSecret = `osk_${"z".repeat(43)}`;
const who: WhoAmI = {
  key: { id: key.id, label: key.label, scope: "real", readOnly: true, expiresAt: null },
  staff: { name: "Asha Example", role: "admin", roleName: "Admin", admin: true, mentoring: false, permissions: [] },
  methods: ["application.list", "intern.list"],
  today: "2026-12-24",
  now: "2026-12-24T10:00:00.000Z",
  limits: STAFF_API_LIMITS,
};
const list = { method: "application.list", params: { batch: "Batch 1" } };

function setup(overrides: Partial<StaffApi> = {}, port = PORT, resolve?: (bearer: string, known: StaffKey | null) => StaffKey | null) {
  const seen: unknown[][] = [], lookups: string[] = [];
  const logs: { level: string; message: string; fields: Record<string, unknown> }[] = [];
  let at = Date.UTC(2026, 11, 24, 10, 0, 0);
  const api: StaffApi = {
    whoami: async caller => { seen.push(["whoami", caller.id]); return who; },
    call: async (caller, request) => { seen.push(["call", caller.id, request]); return { data: { items: [{ id: "OL-1", name: "Meera Example" }] } }; },
    lookup: async (caller, request) => { seen.push(["lookup", caller.id, request]); return { data: [{ name: "Batch 1" }] }; },
    batch: async (caller, requests) => { seen.push(["batch", caller.id, requests]); return (requests as unknown[]).map(() => ({ ok: true as const, data: { items: [] } })); },
    ...overrides,
  };
  const log = (level: string) => (message: string, fields: Record<string, unknown> = {}) => { logs.push({ level, message, fields }); };
  const handler = createStaffRoutes({
    resolveKey: async bearer => { lookups.push(bearer); const known = bearer === secret ? key : bearer === otherSecret ? otherKey : null; return resolve ? resolve(bearer, known) : known; },
    api, port, logger: { info: log("info"), warn: log("warn"), error: log("error") }, now: () => at,
  });
  const send = async (request: Request) => {
    const response = await handler.handle(request);
    // Whatever the status: never cached, never sniffed, and no CORS header that would let a web page read it.
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect([...response.headers.keys()].filter(name => name.toLowerCase().startsWith("access-control"))).toEqual([]);
    return response;
  };
  const call = (path: string, init: RequestInit = {}, bearer: string | null = secret) =>
    send(new Request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(init.headers || {}) } }));
  const post = (path: string, body: unknown, bearer: string | null = secret) =>
    call(path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } }, bearer);
  return { send, call, post, seen, lookups, logs, advance: (ms: number) => { at += ms; } };
}
/** The status and error code of a refusal. */
const refusal = async (response: Response | Promise<Response>) => {
  const answer = await response, body = await answer.json() as { ok: boolean; error?: { code: string; message: string } };
  expect(body.ok).toBe(false);
  return [answer.status, body.error?.code];
};

test("the staff API answers only under its prefix, never to a browser, and only as its own loopback host", async () => {
  const { send, call, seen, lookups } = setup();
  expect(STAFF_API_PREFIX).toBe("/staff/v1");
  for (const path of ["/", "/intern/health", "/agent/v1/context", "/staff/v1", "/staff/v10/whoami", "/staff/whoami"]) expect(await refusal(call(path))).toEqual([404, "NOT_FOUND"]);

  // A browser always names the page it runs on. Any Origin is refused, even one that looks local.
  for (const origin of ["https://example.com", "null", `http://127.0.0.1:${PORT}`]) {
    const response = await call("/staff/v1/whoami", { headers: { origin } });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, error: { code: "FORBIDDEN", message: "Browser requests are not accepted." } });
  }
  // The path is checked first, so a page probing other paths learns nothing more than "not found".
  expect(await refusal(call("/elsewhere", { headers: { origin: "https://example.com" } }))).toEqual([404, "NOT_FOUND"]);

  const auth = { authorization: `Bearer ${secret}` };
  // A name that merely points at this machine (DNS rebinding), another port, or a second Host value.
  for (const url of [`http://rebind.example.com:${PORT}/staff/v1/whoami`, `http://127.0.0.1:${PORT + 1}/staff/v1/whoami`, "http://127.0.0.1/staff/v1/whoami", `http://[::1]:${PORT}/staff/v1/whoami`]) {
    expect(await refusal(send(new Request(url, { headers: auth })))).toEqual([403, "FORBIDDEN"]);
  }
  for (const host of ["rebind.example.com", `rebind.example.com:${PORT}`, `127.0.0.1:${PORT}, rebind.example.com`, "127.0.0.1", ""]) {
    expect(await refusal(call("/staff/v1/whoami", { headers: { host } }))).toEqual([403, "FORBIDDEN"]);
  }
  // All of these were refused before the key was even looked up.
  expect(lookups).toEqual([]);
  expect(seen).toEqual([]);

  expect((await send(new Request(`http://localhost:${PORT}/staff/v1/whoami`, { headers: auth }))).status).toBe(200);
  for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `LOCALHOST:${PORT}`]) expect((await call("/staff/v1/whoami", { headers: { host } })).status).toBe(200);

  // On port 80 a client leaves the port out of the name, and that is still this listener's own name.
  const onEighty = setup({}, 80);
  expect((await onEighty.send(new Request("http://127.0.0.1/staff/v1/whoami", { headers: { ...auth, host: "localhost" } }))).status).toBe(200);
  expect(await refusal(onEighty.send(new Request(`http://127.0.0.1:${PORT}/staff/v1/whoami`, { headers: auth })))).toEqual([403, "FORBIDDEN"]);
  expect(await refusal(onEighty.send(new Request("http://127.0.0.1/staff/v1/whoami", { headers: { ...auth, host: "rebind.example.com" } })))).toEqual([403, "FORBIDDEN"]);
});

test("a request with no Host header at all is refused, not answered with a server error", async () => {
  const { send } = setup();
  // Bun hands such a request over with a bare path where the URL should be.
  const bare = { url: "/staff/v1/whoami", method: "GET", headers: new Headers({ authorization: `Bearer ${secret}` }) } as unknown as Request;
  expect(await refusal(send(bare))).toEqual([403, "FORBIDDEN"]);
  const unreadable = { url: "http://", method: "GET", headers: new Headers() } as unknown as Request;
  expect(await refusal(send(unreadable))).toEqual([404, "NOT_FOUND"]);
});

test("a request without a valid staff key gets 401 with a Bearer challenge", async () => {
  const { call, seen } = setup();
  const anonymous = await call("/staff/v1/whoami", {}, null);
  expect(anonymous.status).toBe(401);
  expect(anonymous.headers.get("www-authenticate")).toBe("Bearer realm=\"olentra-staff\"");
  expect(await anonymous.json()).toEqual({ ok: false, error: { code: "UNAUTHENTICATED", message: "Send a valid staff key: Authorization: Bearer osk_…" } });
  expect(await refusal(call("/staff/v1/whoami", {}, wrongSecret))).toEqual([401, "UNAUTHENTICATED"]);
  for (const authorization of [`Basic ${secret}`, secret, `Bearer ${secret} extra`, "Bearer"]) {
    const response = await call("/staff/v1/whoami", { headers: { authorization } }, null);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    expect(await refusal(response)).toEqual([401, "UNAUTHENTICATED"]);
  }
  // Sign-in comes before the route, so an unknown path tells a caller without a key nothing.
  expect(await refusal(call("/staff/v1/no-such-route", {}, null))).toEqual([401, "UNAUTHENTICATED"]);
  expect(await refusal(call("/staff/v1/call", { method: "POST", body: "not json", headers: { "content-type": "text/plain" } }, null))).toEqual([401, "UNAUTHENTICATED"]);
  expect(seen).toEqual([]);
  expect((await call("/staff/v1/whoami", { headers: { authorization: `bearer   ${secret}` } }, null)).status).toBe(200);

  // The staff API itself can also say "signed out" (the account behind the key is gone): same challenge.
  const gone = setup({ whoami: async () => { throw new DomainError("UNAUTHENTICATED", "This key's staff account is no longer active."); } });
  const response = await gone.call("/staff/v1/whoami");
  expect(response.headers.get("www-authenticate")).toBe("Bearer realm=\"olentra-staff\"");
  expect(await refusal(response)).toEqual([401, "UNAUTHENTICATED"]);
});

test("failed sign-ins are limited per presented value, 30 a minute, and never lock out another key", async () => {
  const { call, advance } = setup();
  for (let attempt = 0; attempt < 30; attempt++) expect((await call("/staff/v1/whoami", {}, wrongSecret)).status).toBe(401);
  const limited = await call("/staff/v1/whoami", {}, wrongSecret);
  expect(limited.headers.get("www-authenticate")).toBeNull();
  expect(await refusal(limited)).toEqual([429, "RATE_LIMITED"]);
  // Not global: another wrong value, no value at all and both real keys are unaffected.
  expect((await call("/staff/v1/whoami", {}, `osk_${"y".repeat(43)}`)).status).toBe(401);
  expect((await call("/staff/v1/whoami", {}, null)).status).toBe(401);
  expect((await call("/staff/v1/whoami")).status).toBe(200);
  expect((await call("/staff/v1/whoami", {}, otherSecret)).status).toBe(200);
  // Requests with no key share one counter of their own.
  for (let attempt = 1; attempt < 30; attempt++) expect((await call("/staff/v1/whoami", {}, null)).status).toBe(401);
  expect(await refusal(call("/staff/v1/whoami", {}, null))).toEqual([429, "RATE_LIMITED"]);
  expect((await call("/staff/v1/whoami")).status).toBe(200);

  advance(59_999);
  expect((await call("/staff/v1/whoami", {}, wrongSecret)).status).toBe(429);
  advance(1);
  expect((await call("/staff/v1/whoami", {}, wrongSecret)).status).toBe(401);
});

test("the sign-in limiter forgets its oldest entry instead of growing without bound", async () => {
  const { call } = setup();
  const first = `osk_${"q".repeat(43)}`;
  for (let attempt = 0; attempt < 30; attempt++) await call("/staff/v1/whoami", {}, first);
  expect((await call("/staff/v1/whoami", {}, first)).status).toBe(429);
  // Ten thousand other made-up keys inside the same minute push the oldest entry out.
  for (let other = 0; other < 10_000; other++) await call("/staff/v1/whoami", {}, `osk_made-up-${other}`);
  expect((await call("/staff/v1/whoami", {}, first)).status).toBe(401);
});

test("a key that is revoked or runs out while its request is answered gets nothing of the answer", async () => {
  // The key store is asked once when the request arrives and once more before the answer leaves.
  let revokedAfter = Infinity;
  const { call, post, seen, lookups, logs } = setup(
    { call: async () => ({ data: { note: "CANARY-ANSWER" } }), batch: async (_caller, calls) => (calls as unknown[]).map(() => ({ ok: true as const, data: { note: "CANARY-ANSWER" } })) },
    PORT, (_bearer, known) => lookups.length > revokedAfter ? null : known,
  );
  for (const send of [() => call("/staff/v1/whoami"), () => post("/staff/v1/call", list), () => post("/staff/v1/batch", { calls: [list, list] })]) {
    lookups.length = 0;
    revokedAfter = Infinity;
    const fine = await send();
    expect(fine.status).toBe(200);
    expect(lookups).toEqual([secret, secret]);
    // Revoked between the two looks: the read ran, and what it found stays here.
    lookups.length = 0;
    revokedAfter = 1;
    const dropped = await send();
    expect(dropped.status).toBe(401);
    expect(dropped.headers.get("www-authenticate")).toBe("Bearer realm=\"olentra-staff\"");
    const text = await dropped.text();
    expect(JSON.parse(text)).toEqual({ ok: false, error: { code: "UNAUTHENTICATED", message: "This staff key was revoked or expired while the request ran, so nothing was returned. Send a key that is still valid." } });
    expect(text).not.toContain("CANARY-ANSWER");
    expect(text).not.toContain("Asha Example");
    expect(lookups).toEqual([secret, secret]);
  }
  expect(logs.filter(entry => entry.fields.status === 401).map(entry => [entry.message, entry.fields.keyId, entry.fields.code])).toEqual(Array.from({ length: 3 }, () => ["Staff API request rejected", key.id, "UNAUTHENTICATED"]));
  // A request the staff API refused anyway is not looked up a second time: there is no answer to hold back.
  const refusing = setup({ call: async () => { throw new DomainError("FORBIDDEN", "Your role cannot read this."); } });
  expect(await refusal(refusing.post("/staff/v1/call", list))).toEqual([403, "FORBIDDEN"]);
  expect(await refusal(refusing.call("/staff/v1/no-such-route"))).toEqual([404, "NOT_FOUND"]);
  expect(refusing.lookups).toEqual([secret, secret]);
  // The read itself did run both times: its result was held back, not skipped.
  expect(seen).toEqual([["whoami", key.id], ["whoami", key.id]]);
});

test("access that changed while a request ran is answered 409 with no sign-in challenge, and never counts as a failed sign-in", async () => {
  // What the staff API says when the staff member's role or sessionVersion changed between its two reads of the account.
  const changed = new DomainError("CONFLICT", "This staff account's access changed while the request ran, so nothing was returned. Ask again.");
  let conflicts = 2;
  const { post, lookups, logs } = setup({ call: async () => { if (conflicts-- > 0) throw changed; return { data: { note: "CANARY-ANSWER" } }; }, batch: async () => { throw changed; } });
  for (const send of [() => post("/staff/v1/call", list), () => post("/staff/v1/batch", { calls: [list, list] })]) {
    const response = await send();
    expect(response.status).toBe(409);
    // The key is as good as before. A 401 with its challenge would tell the caller to get another key; this tells it to ask again.
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(await response.json()).toEqual({ ok: false, error: { code: "CONFLICT", message: changed.message } });
  }
  expect(logs.map(entry => [entry.level, entry.message, entry.fields.keyId, entry.fields.route, entry.fields.status, entry.fields.code])).toEqual([
    ["info", "Staff API request rejected", key.id, "call", 409, "CONFLICT"], ["info", "Staff API request rejected", key.id, "batch", 409, "CONFLICT"],
  ]);
  // There was no answer to hold back, so the key was looked up once for each request.
  expect(lookups).toEqual([secret, secret]);
  // Asked again, the same key is answered. However often this happens, it never counts as a failed sign-in.
  expect((await post("/staff/v1/call", list)).status).toBe(409);
  const again = await post("/staff/v1/call", list);
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ ok: true, data: { note: "CANARY-ANSWER" } });
  conflicts = 40;
  for (let attempt = 0; attempt < 40; attempt++) expect((await post("/staff/v1/call", list)).status).toBe(409);
  expect((await post("/staff/v1/call", list)).status).toBe(200);
});

test("when the key store says too many unknown keys were tried, the answer is 429 and nothing else is counted", async () => {
  const paused = new DomainError("RATE_LIMITED", "Too many unknown staff keys were tried in the last minute, so new sign-ins are paused. Wait a minute, then send your key again.");
  let pausedNow = true;
  const { call, seen, logs } = setup({}, PORT, (bearer, known) => { if (pausedNow && bearer !== secret) throw paused; return known; });
  // Forty new values: each is answered 429 by the key store, so none of them is a "failed sign-in" of its own.
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await call("/staff/v1/whoami", {}, wrongSecret);
    expect(response.status).toBe(429);
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(await response.json()).toEqual({ ok: false, error: { code: "RATE_LIMITED", message: paused.message } });
  }
  expect(logs.at(-1)).toMatchObject({ level: "info", message: "Staff API request rejected", fields: { keyId: null, accountId: null, route: "other", status: 429, code: "RATE_LIMITED" } });
  // A key the store knows is answered as always, and once the pause is over the wrong value has its full 30 tries left.
  expect((await call("/staff/v1/whoami")).status).toBe(200);
  expect(seen).toEqual([["whoami", key.id]]);
  pausedNow = false;
  for (let attempt = 0; attempt < 30; attempt++) expect((await call("/staff/v1/whoami", {}, wrongSecret)).status).toBe(401);
  expect(await refusal(call("/staff/v1/whoami", {}, wrongSecret))).toEqual([429, "RATE_LIMITED"]);
});

test("whoami, call and batch answer in the contract's envelopes", async () => {
  const sliced: StaffApiResult = { data: { items: [{ id: "OL-2" }] }, slice: { offset: 20, limit: 10, total: 57 } };
  const seen: unknown[][] = [];
  const { call, post } = setup({
    whoami: async caller => { seen.push(["whoami", caller.id]); return who; },
    call: async (caller, request) => { seen.push(["call", caller.id, request]); return (request as { slice?: unknown }).slice ? sliced : { data: { items: [{ id: "OL-1", name: "Meera Example" }] } }; },
    lookup: async (caller, request) => { seen.push(["lookup", caller.id, request]); return { data: [{ name: "Batch 1" }] }; },
    batch: async (caller, requests) => { seen.push(["batch", caller.id, requests]); return [{ ok: true, data: { items: [] } }, { ok: false, status: 403, error: { code: "FORBIDDEN", message: "Your role cannot read this." } }, { ok: true, ...sliced }]; },
  });

  const whoami = await call("/staff/v1/whoami");
  expect(whoami.status).toBe(200);
  expect(whoami.headers.get("content-type")).toContain("application/json");
  expect(await whoami.json()).toEqual({ ok: true, data: JSON.parse(JSON.stringify(who)) });

  const one = await post("/staff/v1/call", list);
  expect(one.status).toBe(200);
  expect(await one.json()).toEqual({ ok: true, data: { items: [{ id: "OL-1", name: "Meera Example" }] } });
  const page = { method: "intern.list", include: ["contact"], slice: { offset: 20, limit: 10 } };
  expect(await (await post("/staff/v1/call", page)).json()).toEqual({ ok: true, data: { items: [{ id: "OL-2" }] }, slice: { offset: 20, limit: 10, total: 57 } });

  const batch = await post("/staff/v1/batch", { calls: [list, { method: "email.log" }, page] });
  expect(batch.status).toBe(200);
  expect(await batch.json()).toEqual({ ok: true, data: { results: [
    { ok: true, data: { items: [] } },
    { ok: false, status: 403, error: { code: "FORBIDDEN", message: "Your role cannot read this." } },
    { ok: true, data: { items: [{ id: "OL-2" }] }, slice: { offset: 20, limit: 10, total: 57 } },
  ] } });

  // The API gets the caller's key and the parsed body as it was sent: for a batch, the calls array itself.
  expect(seen).toEqual([["whoami", key.id], ["call", key.id, list], ["call", key.id, page], ["batch", key.id, [list, { method: "email.log" }, page]]]);
  // A read with nothing to return still has a "data" field.
  const empty = setup({ call: async () => ({ data: undefined }) });
  expect(await (await empty.post("/staff/v1/call", list)).json()).toEqual({ ok: true, data: null });
  expect((await setup().call("/staff/v1/whoami", {}, otherSecret)).status).toBe(200);
});

test("a POST must be JSON of at most 64 KB, measured in bytes that really arrived", async () => {
  const { call, post, seen } = setup();
  const json = { "content-type": "application/json" };
  const notJson: Record<string, string>[] = [{ "content-type": "text/plain" }, { "content-type": "application/jsonp" }, { "content-type": "application/x-www-form-urlencoded" }, {}];
  for (const headers of notJson) expect(await refusal(call("/staff/v1/call", { method: "POST", body: JSON.stringify(list), headers }))).toEqual([415, "UNSUPPORTED_MEDIA_TYPE"]);
  expect((await call("/staff/v1/call", { method: "POST", body: JSON.stringify(list), headers: { "content-type": "Application/JSON; charset=utf-8" } })).status).toBe(200);

  // What Content-Length claims is refused without reading the body.
  const claimed = await call("/staff/v1/call", { method: "POST", body: JSON.stringify(list), headers: { ...json, "content-length": String(64 * 1024 + 1) } });
  expect(claimed.status).toBe(413);
  expect(await claimed.json()).toEqual({ ok: false, error: { code: "REQUEST_TOO_LARGE", message: "The request is larger than 64 KB. Send fewer calls at a time." } });
  // What really arrives is counted too, whatever Content-Length says, and in bytes, not characters.
  const padded = (bytes: number) => { const empty = JSON.stringify({ ...list, pad: "" }); return empty.replace("\"pad\":\"\"", `"pad":"${"x".repeat(bytes - empty.length)}"`); };
  expect(padded(64 * 1024)).toHaveLength(64 * 1024);
  expect((await post("/staff/v1/call", padded(64 * 1024))).status).toBe(200);
  expect(await refusal(post("/staff/v1/call", padded(64 * 1024 + 1)))).toEqual([413, "REQUEST_TOO_LARGE"]);
  expect(await refusal(call("/staff/v1/call", { method: "POST", body: padded(64 * 1024 + 1), headers: { ...json, "content-length": "10" } }))).toEqual([413, "REQUEST_TOO_LARGE"]);
  expect(await refusal(post("/staff/v1/batch", JSON.stringify({ calls: [{ ...list, pad: "€".repeat(30_000) }] })))).toEqual([413, "REQUEST_TOO_LARGE"]);

  for (const body of ["{", "", "method=application.list", "{\"method\":\"application.list\"} trailing"]) expect(await refusal(post("/staff/v1/call", body))).toEqual([400, "INVALID_REQUEST"]);
  // {"m":"<one byte that is not UTF-8>"}: refused, not passed on with the byte swapped for another character.
  expect(await refusal(call("/staff/v1/call", { method: "POST", body: new Uint8Array([0x7b, 0x22, 0x6d, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]), headers: json }))).toEqual([400, "INVALID_REQUEST"]);
  // Only the two requests that were allowed above reached the API.
  expect(seen.length).toBe(2);
});

test("a batch must be an object with a calls array of 1 to 16", async () => {
  const { post, seen } = setup();
  for (const body of [[list], {}, { calls: "application.list" }, { calls: { 0: list } }, { calls: null }, { calls: [] }, null, "calls", 16]) expect(await refusal(post("/staff/v1/batch", JSON.stringify(body)))).toEqual([400, "INVALID_REQUEST"]);
  expect(await refusal(post("/staff/v1/batch", { calls: Array.from({ length: 17 }, () => list) }))).toEqual([400, "INVALID_REQUEST"]);
  expect(seen).toEqual([]);
  expect((await post("/staff/v1/batch", { calls: [list] })).status).toBe(200);
  expect((await post("/staff/v1/batch", { calls: Array.from({ length: 16 }, () => list) })).status).toBe(200);
  expect(seen.length).toBe(2);
});

test("anything else under the prefix is 404, also for a signed-in caller", async () => {
  const { call, post, seen } = setup();
  for (const [method, path] of [["GET", "/staff/v1/call"], ["GET", "/staff/v1/batch"], ["POST", "/staff/v1/whoami"], ["DELETE", "/staff/v1/call"], ["PUT", "/staff/v1/call"], ["GET", "/staff/v1/"], ["GET", "/staff/v1/whoami/"], ["GET", "/staff/v1/keys"], ["GET", "/staff/v1/WhoAmI"]] as const) {
    expect(await refusal(call(path, { method }))).toEqual([404, "NOT_FOUND"]);
  }
  expect(await refusal(post("/staff/v1/keys", { label: "another key" }))).toEqual([404, "NOT_FOUND"]);
  expect(seen).toEqual([]);
});

test("reads are limited to 300 a minute per key, and a batch of N counts as N", async () => {
  const { call, post, seen, advance } = setup();
  const sixteen = { calls: Array.from({ length: 16 }, () => list) };
  for (let batch = 0; batch < 18; batch++) expect((await post("/staff/v1/batch", sixteen)).status).toBe(200);
  // 288 used. Sixteen more do not fit and are refused whole, without using up what is left.
  expect(await refusal(post("/staff/v1/batch", sixteen))).toEqual([429, "RATE_LIMITED"]);
  expect((await post("/staff/v1/batch", { calls: Array.from({ length: 10 }, () => list) })).status).toBe(200);
  expect((await post("/staff/v1/call", list)).status).toBe(200);
  expect((await call("/staff/v1/whoami")).status).toBe(200);
  // 300 used: one more read of any kind is too many.
  expect(await refusal(post("/staff/v1/call", list))).toEqual([429, "RATE_LIMITED"]);
  expect(await refusal(call("/staff/v1/whoami"))).toEqual([429, "RATE_LIMITED"]);
  expect(await refusal(post("/staff/v1/batch", { calls: [list] }))).toEqual([429, "RATE_LIMITED"]);
  expect(seen.length).toBe(21);
  // Per key, and only for a minute.
  expect((await post("/staff/v1/call", list, otherSecret)).status).toBe(200);
  advance(60_000);
  expect((await post("/staff/v1/call", list)).status).toBe(200);
});

test("at most 6 requests run at once per key, and a failed one frees its place", async () => {
  const waiting: { resolve: (result: StaffApiResult) => void; reject: (error: unknown) => void }[] = [];
  const { call, post } = setup({ call: () => new Promise<StaffApiResult>((resolve, reject) => { waiting.push({ resolve, reject }); }) });
  const until = async (ready: () => boolean) => { for (let turn = 0; turn < 500 && !ready(); turn++) await Bun.sleep(1); expect(ready()).toBe(true); };
  const statuses: number[] = [];
  const start = () => post("/staff/v1/call", list).then(response => { statuses.push(response.status); });

  const running = Array.from({ length: 6 }, start);
  await until(() => waiting.length === 6);
  expect(await refusal(post("/staff/v1/call", list))).toEqual([429, "RATE_LIMITED"]);
  expect(await refusal(call("/staff/v1/whoami"))).toEqual([429, "RATE_LIMITED"]);
  // Another person's key has its own six.
  expect((await call("/staff/v1/whoami", {}, otherSecret)).status).toBe(200);

  // One read breaks and one is refused: both places come back.
  waiting[0]!.reject(new Error("The connection was lost."));
  waiting[1]!.reject(new DomainError("FORBIDDEN", "Your role cannot read this."));
  await until(() => statuses.length === 2);
  expect([...statuses].sort()).toEqual([403, 500]);
  running.push(start(), start());
  await until(() => waiting.length === 8);
  expect(await refusal(post("/staff/v1/call", list))).toEqual([429, "RATE_LIMITED"]);

  for (const read of waiting.slice(2)) read.resolve({ data: { items: [] } });
  await Promise.all(running);
  expect([...statuses].sort()).toEqual([200, 200, 200, 200, 200, 200, 403, 500]);
  // Requests refused before they reach a read (bad body, unknown route) give their place back as well.
  for (let attempt = 0; attempt < 8; attempt++) expect((await post("/staff/v1/call", "{")).status).toBe(400);
  for (let attempt = 0; attempt < 8; attempt++) expect((await call("/staff/v1/no-such-route")).status).toBe(404);
  expect((await call("/staff/v1/whoami")).status).toBe(200);
});

test("an answer over 2 MB is refused, and the staff API's own errors keep their status", async () => {
  const envelope = JSON.stringify({ ok: true, data: "" }).length;
  let size = 2 * 1024 * 1024 - envelope;
  const big = setup({ call: async () => ({ data: "x".repeat(size) }) });
  const fits = await big.post("/staff/v1/call", list);
  expect(fits.status).toBe(200);
  expect((await fits.text()).length).toBe(2 * 1024 * 1024);
  size++;
  const tooLarge = await big.post("/staff/v1/call", list);
  expect(tooLarge.status).toBe(413);
  const body = await tooLarge.json() as { ok: boolean; error: { code: string; message: string } };
  expect(body).toMatchObject({ ok: false, error: { code: "RESPONSE_TOO_LARGE" } });
  expect(body.error.message).toContain("larger than 2 MB");
  expect(body.error.message).toContain("batch or schedule");

  for (const [code, status] of [["RESPONSE_TOO_LARGE", 413], ["TEST_SCOPE", 403], ["FORBIDDEN", 403], ["NOT_FOUND", 404], ["CONFLICT", 409], ["INVALID_REQUEST", 400], ["RATE_LIMITED", 429], ["SERVICE_UNAVAILABLE", 503]] as const) {
    const { post } = setup({ call: async () => { throw new DomainError(code, "Said by the staff API."); } });
    const response = await post("/staff/v1/call", list);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ ok: false, error: { code, message: "Said by the staff API." } });
  }
  // Anything unexpected becomes a general message: what went wrong inside is not for the caller.
  const broken = setup({ batch: async () => { throw new TypeError("row 7 of intern_applications has no email"); } });
  const response = await broken.post("/staff/v1/batch", { calls: [list] });
  expect(response.status).toBe(500);
  const text = await response.text();
  expect(JSON.parse(text)).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
  expect(text).not.toContain("intern_applications");
  expect(broken.logs.at(-1)).toMatchObject({ level: "error", message: "Staff API request failed", fields: { keyId: key.id, route: "batch", status: 500 } });
});

test("every request is logged once, without the key, the params or the answer", async () => {
  const { call, post, logs } = setup({ call: async () => ({ data: { note: "CANARY-ANSWER" } }), batch: async () => [{ ok: true, data: { note: "CANARY-ANSWER" } }, { ok: true, data: null }, { ok: true, data: null }] });
  const one = await post("/staff/v1/call", { method: "application.get", params: { id: "CANARY-PARAM" }, include: ["contact"] });
  const sizeOfOne = Buffer.byteLength(await one.text());
  await post("/staff/v1/batch", { calls: [{ method: "application.list", params: { search: "CANARY-PARAM" } }, { method: secret }, { method: "attendance.standup.get" }] });
  await call("/staff/v1/whoami");
  await call("/staff/v1/whoami", {}, wrongSecret);
  await call("/staff/v1/whoami", {}, null);
  await call(`/staff/v1/${secret}`);
  await call(`/staff/v1/whoami?key=${secret}`, { headers: { origin: "https://example.com" } });
  await post("/staff/v1/call", `{"method":"${secret}"`);

  expect(logs.length).toBe(8);
  expect(logs[0]).toEqual({ level: "info", message: "Staff API request", fields: { keyId: key.id, accountId: key.accountId, route: "call", methods: ["application.get"], status: 200, ms: 0, bytes: sizeOfOne } });
  // Only text shaped like a method name is kept, so a key pasted into the wrong field is not written down.
  expect(logs[1]!.fields).toMatchObject({ route: "batch", methods: ["application.list", "?", "attendance.standup.get"], status: 200 });
  expect(logs[2]!.fields).toMatchObject({ route: "whoami", methods: [], status: 200 });
  expect(logs[3]).toMatchObject({ level: "info", message: "Staff API request rejected", fields: { keyId: null, accountId: null, status: 401, code: "UNAUTHENTICATED" } });
  expect(logs[4]!.fields).toMatchObject({ keyId: null, status: 401 });
  expect(logs[5]!.fields).toMatchObject({ keyId: key.id, route: "other", status: 404, code: "NOT_FOUND" });
  expect(logs[6]!.fields).toMatchObject({ keyId: null, status: 403, code: "FORBIDDEN" });
  expect(logs[7]!.fields).toMatchObject({ keyId: key.id, route: "call", methods: [], status: 400, code: "INVALID_REQUEST" });
  const written = JSON.stringify(logs);
  for (const never of [secret, wrongSecret, "osk_", "Bearer", "CANARY-PARAM", "CANARY-ANSWER"]) expect(written).not.toContain(never);
});

test("the realtime logger keeps every field of a staff API line (none is hidden by its name)", async () => {
  const lines: string[] = [];
  const original = { info: console.info, error: console.error };
  console.info = (line: unknown) => { lines.push(String(line)); };
  console.error = (line: unknown) => { lines.push(String(line)); };
  try {
    const handler = createStaffRoutes({ resolveKey: async bearer => bearer === secret ? key : null, api: { whoami: async () => who, call: async () => { throw new Error("The connection was lost."); }, batch: async () => [], lookup: async () => { throw new Error("not used"); } }, port: PORT, logger: realLogger });
    const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json" };
    await handler.handle(new Request(`http://127.0.0.1:${PORT}/staff/v1/whoami`, { headers }));
    await handler.handle(new Request(`http://127.0.0.1:${PORT}/staff/v1/whoami`));
    await handler.handle(new Request(`http://127.0.0.1:${PORT}/staff/v1/call`, { method: "POST", body: JSON.stringify(list), headers }));
  } finally {
    Object.assign(console, original);
  }
  const written = lines.map(line => JSON.parse(line) as Record<string, unknown>);
  expect(written.map(line => [line.level, line.message, line.status])).toEqual([["info", "Staff API request", 200], ["info", "Staff API request rejected", 401], ["error", "Staff API request failed", 500]]);
  expect(written[0]).toMatchObject({ service: "realtime-server", keyId: key.id, accountId: key.accountId, route: "whoami", methods: [], status: 200 });
  expect(written[2]).toMatchObject({ keyId: key.id, route: "call", methods: ["application.list"], error: { name: "Error", message: "The connection was lost." } });
  expect(lines.join("\n")).not.toContain("[REDACTED]");
  expect(lines.join("\n")).not.toContain(secret);
});

test("STAFF_API_PORT is optional and a value that cannot be used means off, never a failed start", () => {
  expect(staffApiPort({})).toBeNull();
  expect(staffApiPortProblem({})).toBeNull();
  for (const off of ["", " ", "0", "off", "OFF", "false", "no", " no "]) {
    expect(staffApiPort({ STAFF_API_PORT: off })).toBeNull();
    expect(staffApiPortProblem({ STAFF_API_PORT: off })).toBeNull();
  }
  for (const [value, port] of [["43100", 43100], [" 43100 ", 43100], ["1", 1], ["65535", 65535]] as const) {
    expect(staffApiPort({ STAFF_API_PORT: value })).toBe(port);
    expect(staffApiPortProblem({ STAFF_API_PORT: value })).toBeNull();
  }
  for (const bad of ["staff", "-1", "65536", "99999", "123456", "43100.5", "1e3", "0x50", "43100abc", "+43100", "43 100", "00", "true", "on"]) {
    expect(() => staffApiPort({ STAFF_API_PORT: bad })).not.toThrow();
    expect(staffApiPort({ STAFF_API_PORT: bad })).toBeNull();
    expect(staffApiPortProblem({ STAFF_API_PORT: bad })).toMatch(/^STAFF_API_PORT is not a port\. .+\.$/);
  }

  // Never the port of another listener in the same process, set or by default.
  expect(staffApiPort({ STAFF_API_PORT: "43100", REALTIME_PORT: "43100" })).toBeNull();
  expect(staffApiPortProblem({ STAFF_API_PORT: "43100", REALTIME_PORT: "43100" })).toContain("43100");
  expect(staffApiPort({ STAFF_API_PORT: "3003" })).toBeNull();
  expect(staffApiPortProblem({ STAFF_API_PORT: "3003" })).toContain("realtime server");
  expect(staffApiPort({ STAFF_API_PORT: "3003", REALTIME_PORT: "43200" })).toBe(3003);
  expect(staffApiPort({ STAFF_API_PORT: "43100", AGENT_API_PORT: "43100" })).toBeNull();
  expect(staffApiPortProblem({ STAFF_API_PORT: "43100", AGENT_API_PORT: "43100" })).toContain("AGENT_API_PORT");
  expect(staffApiPort({ STAFF_API_PORT: "43100", AGENT_API_PORT: "43101", REALTIME_PORT: "43102" })).toBe(43100);
  // A broken setting for another listener is that listener's problem: this one still does not throw.
  expect(staffApiPort({ STAFF_API_PORT: "43100", AGENT_API_PORT: "99999", REALTIME_PORT: "not-a-port" })).toBe(43100);

  expect(readRealtimeEnvironment({}).staffApiPort).toBeNull();
  expect(readRealtimeEnvironment({ STAFF_API_PORT: "43100" }).staffApiPort).toBe(43100);
  expect(readRealtimeEnvironment({ STAFF_API_PORT: "banana" }).staffApiPort).toBeNull();
  expect(readRealtimeEnvironment({ STAFF_API_PORT: "3003" })).toMatchObject({ port: 3003, staffApiPort: null });
});

const servers: { stop: () => unknown }[] = [];
afterEach(async () => { while (servers.length) await servers.pop()!.stop(); });

/** A free port for a test listener, in 43000-44999: away from every port the stack or its docs use. */
async function freePort() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = 43000 + Math.floor(Math.random() * 2000);
    if (port === PORT) continue;
    try { await Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("") }).stop(true); return port; } catch { /* taken: try another */ }
  }
  throw new Error("No free port for the test between 43000 and 44999.");
}

test("the staff API has its own loopback listener, off unless a port is given", async () => {
  const off = createRealtimeServer({ port: 0, hostname: "127.0.0.1" });
  servers.push(off);
  expect(off.staffServer).toBeNull();
  const none = createRealtimeServer({ port: 0, hostname: "127.0.0.1", staffApiPort: readRealtimeEnvironment({ STAFF_API_PORT: "banana" }).staffApiPort });
  servers.push(none);
  expect(none.staffServer).toBeNull();

  const port = await freePort();
  const on = createRealtimeServer({ port: 0, hostname: "127.0.0.1", staffApiPort: port });
  servers.push(on);
  expect(on.staffServer?.hostname).toBe("127.0.0.1");
  expect(on.staffServer?.port).toBe(port);
  expect(on.agentServer).toBeNull();
  // Before the internship modules attach it answers "starting", exactly as the agent listener does.
  const headers = { authorization: `Bearer ${secret}` };
  for (const path of ["/staff/v1/whoami", "/intern/health", "/"]) {
    const early = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
    expect(early.status).toBe(503);
    expect(early.headers.get("cache-control")).toBe("no-store");
    expect(early.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await early.json()).toEqual({ ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "The internship service is starting. Retry shortly." } });
  }
  // The public port never serves the staff API: the path gets the answer any unknown path gets there
  // (503 until the internship modules attach, "not found" after that).
  const onPublic = await fetch(`${on.server.url}staff/v1/whoami`, { headers });
  const unknown = await fetch(`${on.server.url}no/such/path`, { headers });
  expect(onPublic.status).toBe(503);
  expect(unknown.status).toBe(503);
  const answer = await onPublic.json();
  expect(answer).toEqual({ ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "The internship service is temporarily unavailable. Please retry." } });
  expect(await unknown.json()).toEqual(answer);

  // stop() closes the staff listener too: its port is free again.
  await on.stop();
  const again = Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("free") });
  servers.push({ stop: () => again.stop(true) });
  expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("free");
});

test("a busy staff port leaves the staff API off and the realtime server running", async () => {
  const port = await freePort();
  const squatter = Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("someone else") });
  servers.push({ stop: () => squatter.stop(true) });
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (line: unknown) => { warnings.push(String(line)); };
  let instance: ReturnType<typeof createRealtimeServer>;
  try { instance = createRealtimeServer({ port: 0, hostname: "127.0.0.1", staffApiPort: port }); } finally { console.warn = warn; }
  servers.push(instance);
  expect(instance.staffServer).toBeNull();
  expect((await fetch(`${instance.server.url}health`)).status).toBe(200);
  expect(warnings.filter(line => line.includes(`"message":"The staff API could not start on port ${port}; it stays off."`)).length).toBe(1);
  // The port still belongs to whoever had it.
  expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("someone else");
});

test("the agent API's routes never answer for the staff API", async () => {
  const agent = createAgentRoutes({ resolveKey: async () => null, api: {} as never });
  const response = await agent.handle(new Request(`http://127.0.0.1:${PORT}/staff/v1/whoami`, { headers: { authorization: `Bearer ${secret}` } }));
  expect(response.status).toBe(404);
});

// ---- Preparing changes ----

test("changes have three routes: find, look up and prepare. None approves, and preparing counts as five reads", async () => {
  const seen: unknown[][] = [], changes = { find: async (caller: StaffKey, body: unknown) => { seen.push(["find", caller.id, body]); return { lookups: [], actions: [], only_in_dashboard: [] }; }, prepare: async (caller: StaffKey, body: unknown) => { seen.push(["prepare", caller.id, body]); return { status: "waiting_for_approval" as const, title: "T", summary: "S" }; } };
  const api = { whoami: async () => who, call: async () => ({ data: null }), batch: async () => [], lookup: async (caller: StaffKey, body: unknown) => { seen.push(["lookup", caller.id, body]); return { data: ["x"] }; } } as StaffApi;
  const handler = createStaffRoutes({ resolveKey: async bearer => bearer === secret ? key : null, api, changes, port: PORT, now: () => 0 });
  const post = async (path: string, body: unknown, bearer = secret) => { const response = await handler.handle(new Request(`http://127.0.0.1:${PORT}${STAFF_API_PREFIX}${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` } })); return { status: response.status, body: await response.json() as any }; };
  expect((await post("/changes/find", { query: "x" })).body.data).toEqual({ lookups: [], actions: [], only_in_dashboard: [] });
  expect((await post("/changes/lookup", { lookup: "x" })).body.data).toEqual(["x"]);
  expect((await post("/changes/prepare", { action: "x" })).body.data.status).toBe("waiting_for_approval");
  expect(seen.map(row => row[0])).toEqual(["find", "lookup", "prepare"]);
  for (const path of ["/changes/approve", "/changes/reject", "/changes", "/changes/prepare/approve", "/approve", "/staffAssistant.approve"]) expect((await post(path, { actionId: "SCHG-1" })).status).toBe(404);
  expect((await post("/changes/prepare", { action: "x" }, wrongSecret)).status).toBe(401);
  let prepared = 1; while ((await post("/changes/prepare", { action: "x" })).status === 200) prepared++;
  expect(prepared).toBeLessThanOrEqual(STAFF_API_LIMITS.readsPerMinute / 5);
  // The routes are handed nothing that could approve.
  expect(Object.keys(changes)).toEqual(["find", "prepare"]);
});
