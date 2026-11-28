import { expect, test } from "bun:test";
import { createInviteRoutes, INVITE_CHECK_PATH } from "../../src/interfaces/http/invites.routes";
import { createRateLimiter } from "../../src/modules/auth/rate-limit";
import { memoryAttemptStore } from "../../src/modules/auth/login-throttle";
import { statusFor } from "../../src/interfaces/http/router";
import { DomainError } from "../../src/shared/errors";

const sendJson = (body: unknown, _origin: string | null, status = 200) => Response.json(body, { status });
const post = (body: string, headers: Record<string, string> = {}) => new Request(`http://localhost${INVITE_CHECK_PATH}`, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

test("an invite check runs invite.check anonymously, limited per address", async () => {
  const calls: unknown[] = [], limits: unknown[] = [];
  const routes = createInviteRoutes({
    execute: async (method, params, actor) => { calls.push({ method, params, actor }); return { status: "valid", email: "invitee@example.test" }; },
    limiter: { consume: async (...args: any[]) => { limits.push(args); } },
    sendJson,
  });
  const response = await routes.check(post(JSON.stringify({ token: "t".repeat(43) })), "https://www.olentratechnologies.com", "203.0.113.9");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, data: { status: "valid", email: "invitee@example.test" } });
  expect(calls).toEqual([{ method: "invite.check", params: { token: "t".repeat(43) }, actor: null }]);
  expect(limits).toEqual([["inviteCheck", "203.0.113.9"]]);
});

test("malformed invite checks are refused before the database is touched", async () => {
  let executed = 0;
  const routes = createInviteRoutes({ execute: async () => { executed++; return {}; }, sendJson });
  const refused = async (request: Request) => { const error = await routes.check(request, null, null).catch(caught => caught); expect(error).toBeInstanceOf(DomainError); return (error as DomainError).code; };
  expect(await refused(post("{bad"))).toBe("INVALID_REQUEST");
  expect(await refused(post("[]"))).toBe("INVALID_REQUEST");
  expect(await refused(post(JSON.stringify({ token: 42 })))).toBe("INVALID_REQUEST");
  expect(await refused(post(JSON.stringify({ token: "x" }), { "content-type": "text/plain" }))).toBe("INVALID_REQUEST");
  expect(await refused(post(JSON.stringify({ token: "x".repeat(2000) })))).toBe("INVALID_REQUEST");
  expect(executed).toBe(0);
});

test("one address can't keep guessing invite links", async () => {
  const limiter = createRateLimiter(memoryAttemptStore());
  const routes = createInviteRoutes({ execute: async () => ({ status: "invalid" }), limiter, sendJson });
  for (let attempt = 0; attempt < 60; attempt++) await routes.check(post(JSON.stringify({ token: "guess" })), null, "198.51.100.7");
  const error = await routes.check(post(JSON.stringify({ token: "guess" })), null, "198.51.100.7").catch(caught => caught);
  expect(error).toMatchObject({ code: "RATE_LIMITED" });
  // Another address is unaffected.
  expect((await routes.check(post(JSON.stringify({ token: "guess" })), null, "198.51.100.8")).status).toBe(200);
});

test("invite errors map to HTTP statuses the careers page can tell apart", () => {
  expect(statusFor(new DomainError("INVITE_INVALID", "Invalid."))).toBe(404);
  expect(statusFor(new DomainError("INVITE_USED", "Used."))).toBe(409);
  expect(statusFor(new DomainError("INVITE_EXPIRED", "Expired."))).toBe(410);
});
