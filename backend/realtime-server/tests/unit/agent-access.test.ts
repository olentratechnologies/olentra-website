import { afterEach, expect, test } from "bun:test";
import { memoryDb } from "./memory-db";
import { AGENT_KEY_PATTERN, DEFAULT_AGENT_CAPS, createAgentKeys, type AgentKey } from "../../src/modules/agent-access/agent-keys";
import { createAgentRoutes, MAX_AGENT_BODY_BYTES } from "../../src/interfaces/http/agent.routes";
import { createRealtimeServer } from "../../src/app/create-service";
import { agentApiPort } from "../../src/config/env";
import { digest } from "../../src/shared/ids";
import { DomainError } from "../../src/shared/errors";

const admin = { id: "admin", role: "company" as const, staffRole: "admin", name: "Asha Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const manager = { ...admin, id: "mgr", staffRole: "manager", permissions: ["projects.read", "projects.manage", "tasks.read", "tasks.manage"] };
const intern = { id: "acct", role: "intern" as const, name: "Intern", email: "i@example.test", applicationId: "A001", sessionVersion: 1 };

function keysSetup() {
  const db = memoryDb();
  void db.collection("programs").insertOne({ _id: "software-engineer", name: "Software Engineer Intern", status: "published" });
  void db.collection("programs").insertOne({ _id: "old-role", name: "Old", status: "archived" });
  // Saves results the way `transact` does, so the test can check what a retry would replay.
  const transact = async (requestKey: string, actor: any, _input: unknown, fn: (session: any) => Promise<any>) => {
    const saved = await db.collection("commands").findOne({ _id: `${actor.id}:${requestKey}` });
    if (saved) return saved.result;
    const result = await fn({});
    await db.collection("commands").insertOne({ _id: `${actor.id}:${requestKey}`, result });
    return result;
  };
  const keys = createAgentKeys({ collection: db.collection, transact: transact as any });
  return { db, keys };
}
const fails = async (promise: Promise<unknown>, code: string) => {
  try { await promise; } catch (error) { expect((error as DomainError).code).toBe(code); return; }
  throw new Error(`expected ${code}`);
};

test("only admins manage agent keys; the secret is shown once and only its hash is stored", async () => {
  const { db, keys } = keysSetup();
  for (const actor of [null, intern, manager]) await fails(keys.execute("agentKey.list", {}, actor as any, "k"), "FORBIDDEN");
  await fails(keys.execute("agentKey.create", { label: "S", programIds: ["software-engineer"], scope: "real" }, admin, "create-key-0000001"), "INVALID_REQUEST");
  await fails(keys.execute("agentKey.create", { label: "SWE key", programIds: ["old-role"], scope: "real" }, admin, "create-key-0000002"), "INVALID_REQUEST");
  await fails(keys.execute("agentKey.create", { label: "SWE key", programIds: ["software-engineer"] }, admin, "create-key-0000003"), "INVALID_REQUEST");
  const created: any = await keys.execute("agentKey.create", { label: "Software Engineer · Paperclip", programIds: ["software-engineer"], scope: "real" }, admin, "create-key-0000004");
  expect(created.secret).toMatch(AGENT_KEY_PATTERN);
  expect(created.key).toMatchObject({ label: "Software Engineer · Paperclip", scope: "real", status: "active", tokenHint: created.secret.slice(-4), programs: [{ id: "software-engineer", name: "Software Engineer Intern", status: "published" }] });
  const stored = JSON.stringify([...db.rows("agent_keys").values(), ...db.rows("commands").values(), ...db.rows("staff_audit").values()]);
  expect(stored).not.toContain(created.secret);
  expect([...db.rows("agent_keys").values()][0].tokenHash).toBe(digest(created.secret));
  // A retried request returns the same key, without a secret it can no longer show.
  const replay: any = await keys.execute("agentKey.create", { label: "Software Engineer · Paperclip", programIds: ["software-engineer"], scope: "real" }, admin, "create-key-0000004");
  expect(replay.key.id).toBe(created.key.id);
  expect(replay.secret).toBeNull();
  expect(db.rows("agent_keys").size).toBe(1);
});

test("keys resolve by hash, ignore malformed values, and stop working when revoked", async () => {
  const { db, keys } = keysSetup();
  const created: any = await keys.execute("agentKey.create", { label: "Test key", programIds: ["software-engineer"], scope: "test" }, admin, "create-key-0000005");
  const resolved = await keys.resolve(created.secret);
  expect(resolved).toEqual({ id: created.key.id, label: "Test key", programIds: ["software-engineer"], scope: "test", caps: DEFAULT_AGENT_CAPS });
  expect(await keys.resolve("olk_short")).toBeNull();
  expect(await keys.resolve(`olk_${"A".repeat(43)}`)).toBeNull();
  await keys.execute("agentKey.revoke", { id: created.key.id }, admin, "revoke-key-000001");
  expect(await keys.resolve(created.secret)).toBeNull();
  expect([...db.rows("staff_audit").values()].map(row => row.action)).toEqual(["agentKey.created", "agentKey.revoked"]);
  const listed: any = await keys.execute("agentKey.list", {}, admin, "");
  expect(listed.items[0].status).toBe("revoked");
});

const key: AgentKey = { id: "AGK-1", label: "SWE", programIds: ["software-engineer"], scope: "real", caps: DEFAULT_AGENT_CAPS };
const secret = `olk_${"a".repeat(43)}`;
function routes(limitHits = Infinity) {
  const seen: any[] = [];
  let hits = 0;
  const api: any = {
    context: async () => ({ ok: "context" }),
    listInterns: async (_key: AgentKey, query: any) => { seen.push(["interns", query]); return { items: [] }; },
    listTeams: async () => ({ items: [] }), recentProjects: async () => ({ projects: [] }),
    listProposals: async (_key: AgentKey, query: any) => { seen.push(["proposals", query]); return { items: [] }; },
    submit: async (_key: AgentKey, items: unknown) => { seen.push(["submit", items]); return { accepted: 1 }; },
    withdraw: async (_key: AgentKey, id: string) => { seen.push(["withdraw", id]); return { id, status: "withdrawn" }; },
  };
  const limiter = { consume: async () => { if (++hits > limitHits) throw new DomainError("RATE_LIMITED", "Slow down."); } };
  const handler = createAgentRoutes({ resolveKey: async bearer => bearer === secret ? key : null, api, limiter });
  const call = (path: string, init: RequestInit = {}, auth = true) => handler.handle(new Request(`http://127.0.0.1:3013${path}`, { ...init, headers: { ...(auth ? { authorization: `Bearer ${secret}` } : {}), ...(init.headers || {}) } }));
  return { call, seen };
}

test("the agent API needs a program key and answers only its own routes", async () => {
  const { call, seen } = routes();
  const anonymous = await call("/agent/v1/context", {}, false);
  expect(anonymous.status).toBe(401);
  expect(anonymous.headers.get("www-authenticate")).toContain("Bearer");
  expect((await call("/agent/v1/context", { headers: { authorization: "Bearer olk_wrong" } }, false)).status).toBe(401);
  expect((await call("/intern/health")).status).toBe(404);
  expect((await call("/agent/v1/unknown")).status).toBe(404);
  const ok = await call("/agent/v1/context");
  expect(ok.status).toBe(200);
  expect(ok.headers.get("cache-control")).toBe("no-store");
  expect(ok.headers.get("access-control-allow-origin")).toBeNull();
  expect(await ok.json()).toEqual({ ok: true, data: { ok: "context" } });
  await call("/agent/v1/interns?batch=Batch%201&limit=5");
  await call("/agent/v1/proposals?refs=OLE-24,OLE-25,bad%20ref&status=pending");
  expect(seen).toEqual([["interns", { batch: "Batch 1", limit: "5" }], ["proposals", { ids: [], refs: ["OLE-24", "OLE-25"], status: "pending", cursor: undefined, limit: undefined }]]);
});

test("submissions must be JSON within the size limit; withdraw takes a proposal ID; limits answer 429", async () => {
  const { call, seen } = routes();
  expect((await call("/agent/v1/proposals", { method: "POST", body: "x", headers: { "content-type": "text/plain" } })).status).toBe(415);
  expect((await call("/agent/v1/proposals", { method: "POST", body: "{", headers: { "content-type": "application/json" } })).status).toBe(400);
  expect((await call("/agent/v1/proposals", { method: "POST", body: "[]", headers: { "content-type": "application/json", "content-length": String(MAX_AGENT_BODY_BYTES + 1) } })).status).toBe(400);
  expect((await call("/agent/v1/proposals", { method: "POST", body: JSON.stringify({ proposals: [{ a: 1 }] }), headers: { "content-type": "application/json" } })).status).toBe(200);
  const proposalId = "AGP-123e4567-e89b-12d3-a456-426614174000";
  expect((await call(`/agent/v1/proposals/${proposalId}/withdraw`, { method: "POST" })).status).toBe(200);
  expect((await call("/agent/v1/proposals/AGP-1/withdraw", { method: "POST" })).status).toBe(404);
  expect(seen).toEqual([["submit", [{ a: 1 }]], ["withdraw", proposalId]]);
  const limited = routes(1);
  expect((await limited.call("/agent/v1/context")).status).toBe(200);
  expect((await limited.call("/agent/v1/context")).status).toBe(429);
});

const servers: { stop: () => Promise<void> }[] = [];
afterEach(async () => { while (servers.length) await servers.pop()!.stop(); });

test("the agent API has its own loopback listener, off unless AGENT_API_PORT is set", async () => {
  expect(agentApiPort({})).toBeNull();
  expect(agentApiPort({ AGENT_API_PORT: "off" })).toBeNull();
  expect(agentApiPort({ AGENT_API_PORT: "3013" })).toBe(3013);
  expect(() => agentApiPort({ AGENT_API_PORT: "99999" })).toThrow();
  const off = createRealtimeServer({ port: 0, hostname: "127.0.0.1" });
  servers.push(off);
  expect(off.agentServer).toBeNull();
  const port = 41000 + Math.floor(Math.random() * 2000);
  const on = createRealtimeServer({ port: 0, hostname: "127.0.0.1", agentApiPort: port });
  servers.push(on);
  expect(on.agentServer?.hostname).toBe("127.0.0.1");
  // Before the internship modules attach, it answers "starting", never the public routes.
  const early = await fetch(`http://127.0.0.1:${port}/agent/v1/context`);
  expect(early.status).toBe(503);
  // The public port never serves the agent API.
  expect((await fetch(`${on.server.url}agent/v1/context`)).status).not.toBe(200);
});
