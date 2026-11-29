import { expect, test } from "bun:test";
import { createQuidloClient, QuidloError, readQuidloConfig, type QuidloConfig } from "../../src/modules/quidlo/quidlo-client";

const config: QuidloConfig = { email: "ops@olentra.test", password: "pw", workspace: "olentra-technologies", apiUrl: "https://quidlo.example/api", projectIds: [] };
const SIGN_IN = "https://quidlo.example/api/v1/session/creation-with-email-password";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A Quidlo stand-in: sign-in hands out session-1, session-2, …; `reply` answers everything else. */
function recorder(reply: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  let sessions = 0;
  const fetcher = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === SIGN_IN) return json({ token: `session-${++sessions}`, userId: 99 });
    return reply(url, init);
  };
  const auth = (index: number) => (calls[index]!.init.headers as Record<string, string>).Authorization;
  return { calls, fetcher, auth };
}

test("config is off without both email and password and fills in Quidlo defaults", () => {
  expect(readQuidloConfig({})).toBeNull();
  expect(readQuidloConfig({ QUIDLO_EMAIL: "ops@olentra.test" })).toBeNull();
  expect(readQuidloConfig({ QUIDLO_PASSWORD: "pw" })).toBeNull();
  expect(readQuidloConfig({ QUIDLO_EMAIL: " ops@olentra.test ", QUIDLO_PASSWORD: "pw" })).toEqual({ email: "ops@olentra.test", password: "pw", workspace: "olentra-technologies", apiUrl: "https://timesheets-api.quidlo.com/api", projectIds: [] });
  expect(readQuidloConfig({ QUIDLO_EMAIL: "a@b.test", QUIDLO_PASSWORD: "pw", QUIDLO_WORKSPACE: "acme", QUIDLO_API_URL: "https://x.test/api/", QUIDLO_PROJECT_IDS: "51604, nope, 7,-1" })).toMatchObject({ workspace: "acme", apiUrl: "https://x.test/api", projectIds: [51604, 7] });
});

test("signs in once with the account's email and password, then reuses the session", async () => {
  const { calls, fetcher, auth } = recorder(() => json([
    { id: 1, firstName: "Olentra", lastName: "Technologies", email: "Admin@Olentra.test", organizationRole: "owner", status: "approved" },
    { id: 2, firstName: "", lastName: "", email: "new@intern.test", organizationRole: "employee", status: "invited" },
    { id: "bad", email: "skip@intern.test" },
  ]));
  const client = createQuidloClient(config, fetcher);
  const users = await client.listUsers();
  await client.listUsers();
  expect(calls.map(call => call.url)).toEqual([SIGN_IN, "https://quidlo.example/api/v1/olentra-technologies/administrable-users?limit=0", "https://quidlo.example/api/v1/olentra-technologies/administrable-users?limit=0"]);
  expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ email: "ops@olentra.test", password: "pw", timezone: "Asia/Kolkata" });
  expect([auth(1), auth(2)]).toEqual(["Bearer session-1", "Bearer session-1"]);
  expect(users).toEqual([
    { id: 1, email: "admin@olentra.test", name: "Olentra Technologies", role: "owner", status: "approved" },
    { id: 2, email: "new@intern.test", name: "", role: "employee", status: "invited" },
  ]);
  expect(client).not.toHaveProperty("config");
});

test("signs in again once when the session has expired", async () => {
  let refuseNext = false;
  const { calls, fetcher, auth } = recorder(() => {
    if (refuseNext) { refuseNext = false; return json(null, 401); }
    return json([]);
  });
  const client = createQuidloClient(config, fetcher);
  await client.listUsers();
  refuseNext = true;
  await client.listUsers();
  expect(calls.map(call => call.url === SIGN_IN ? "sign-in" : "list")).toEqual(["sign-in", "list", "list", "sign-in", "list"]);
  expect([auth(1), auth(2), auth(4)]).toEqual(["Bearer session-1", "Bearer session-1", "Bearer session-2"]);
});

test("a refusal right after signing in is not retried", async () => {
  const { calls, fetcher } = recorder(() => json({ message: "Forbidden" }, 403));
  const error = await createQuidloClient(config, fetcher).listUsers().catch(caught => caught);
  expect(error).toBeInstanceOf(QuidloError);
  expect(error.message).toBe("Listing Quidlo users failed (403: Forbidden). Check QUIDLO_EMAIL and QUIDLO_PASSWORD.");
  expect(calls).toHaveLength(2);
});

test("concurrent calls share one sign-in", async () => {
  const { calls, fetcher } = recorder(() => json([]));
  const client = createQuidloClient(config, fetcher);
  await Promise.all([client.listUsers(), client.listUsers(), client.listUsers()]);
  expect(calls.filter(call => call.url === SIGN_IN)).toHaveLength(1);
});

test("invites with the body Quidlo's own app sends and reads back each result", async () => {
  const { calls, fetcher } = recorder(() => json([{ userId: 9, email: "a@intern.test", status: "ok" }, { userId: 10, email: "b@intern.test", status: "error" }]));
  const results = await createQuidloClient({ ...config, projectIds: [51604] }, fetcher).invite(["a@intern.test", "b@intern.test", "c@intern.test"]);
  expect(calls[1]!.url).toBe("https://quidlo.example/api/v1/olentra-technologies/invited-users");
  expect(calls[1]!.init.method).toBe("POST");
  expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ emails: ["a@intern.test", "b@intern.test", "c@intern.test"], projects: [51604] });
  expect(results).toEqual([
    { email: "a@intern.test", userId: 9, ok: true },
    { email: "b@intern.test", userId: 10, ok: false },
    { email: "c@intern.test", userId: null, ok: false },
  ]);
});

test("resend and remove call the per-user endpoints", async () => {
  const { calls, fetcher } = recorder(() => new Response("", { status: 200 }));
  const client = createQuidloClient(config, fetcher);
  await client.resend(744648);
  await client.remove(744648);
  expect(calls.slice(1).map(call => [call.init.method, call.url])).toEqual([
    ["POST", "https://quidlo.example/api/v1/olentra-technologies/invited-users/744648/resend-invitation-action"],
    ["DELETE", "https://quidlo.example/api/v1/olentra-technologies/administrable-users/744648"],
  ]);
});

test("a wrong password, a missing session or no connection become QuidloError", async () => {
  const wrong = createQuidloClient(config, async () => json({ message: "Authorization failed" }, 401));
  const refused = await wrong.listUsers().catch(caught => caught);
  expect(refused).toBeInstanceOf(QuidloError);
  expect(refused.status).toBe(401);
  expect(refused.message).toBe("Signing in to Quidlo failed (401: Authorization failed). Check QUIDLO_EMAIL and QUIDLO_PASSWORD.");
  // Quidlo answers some refusals with a JSON `null` body.
  const nullBody = await createQuidloClient(config, async () => json(null, 401)).listUsers().catch(caught => caught);
  expect(nullBody.message).toBe("Signing in to Quidlo failed (401). Check QUIDLO_EMAIL and QUIDLO_PASSWORD.");
  const noSession = await createQuidloClient(config, async () => json({ userId: 1 })).listUsers().catch(caught => caught);
  expect(noSession.message).toContain("no session in the reply");
  const offline = createQuidloClient(config, async () => { throw new Error("ECONNREFUSED"); });
  const down = await offline.resend(1).catch(caught => caught);
  expect(down).toBeInstanceOf(QuidloError);
  expect(down.status).toBe(0);
});
