/**
 * The staff assistant against the real portal code and a real MongoDB (docs/staff-assistant.md): the
 * key it makes for an answer is used on the real staff API over HTTP, so roles, Test mode and the end
 * of the key are the portal's own. The model is a scripted stand-in, and a few lines stand in for the
 * admin MCP server (which passes the key through the same way).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "./domain";
import { createInternshipServer } from "./server";
import type { ModelAdapter, ModelRequest, ModelResult } from "../../src/modules/assistant/model-adapter";
import { eraseApplicant } from "../../src/modules/privacy/erase";
import { normalizeStaffSettings } from "../../src/modules/staff-assistant/staff-assistant.service";
import type { AdminMcp } from "../../src/modules/staff-assistant/mcp-client";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for the isolated integration test.");
const prefix = `test_staff_assistant_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
let server: Awaited<ReturnType<typeof createInternshipServer>>;
let admin: Principal, viewer: Principal;
let staffPort = 0;
const REAL = `OL-${randomUUID()}`, TEST = `OL-${randomUUID()}`;

const requests: ModelRequest[] = [], used: string[] = [];
const usage = { inputTokens: 500, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };
const reply = (over: Partial<ModelResult>): ModelResult => ({ text: "", toolCalls: [], stop: "end", usage, model: "claude-haiku-5-5", provider: "stand-in", region: "test", ...over });
/** Looks applications up once, then answers. */
const model: ModelAdapter = { provider: "stand-in", async respond(request) {
  requests.push({ ...request, signal: undefined, onText: undefined });
  if (request.messages.at(-1)!.role === "tool") { request.onText?.("Here they are."); return reply({ text: "Here they are." }); }
  return reply({ toolCalls: [{ id: `call-${randomUUID()}`, name: "search_applications", input: {} }], stop: "tool_use" });
} };
const call = async (key: string) => {
  const response = await fetch(`http://127.0.0.1:${staffPort}/staff/v1/call`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ method: "application.list", params: {} }) });
  return await response.json() as any;
};
const mcp: AdminMcp = {
  listTools: async () => [{ name: "search_applications", description: "Search applications", inputSchema: { type: "object" }, readOnly: true }],
  async callTool(key) { used.push(key); const body = await call(key); return { ok: body.ok, text: body.ok ? JSON.stringify(body.data) : `${body.error.code}: ${body.error.message}` }; },
};

async function ask(actor: Principal, params: Record<string, unknown> = {}) {
  const { conversationId } = await domain.execute("staffAssistant.open", { ...params, fresh: true }, actor);
  await new Promise<void>((resolve, reject) => {
    domain.staffAssistant.execute("staffAssistant.send", { ...params, conversationId, text: "Who applied?" }, actor, event => { if (event === "assistant.done") resolve(); }).catch(reject);
  });
  const result = (requests.at(-1)!.messages.at(-1) as any).results[0] as { content: string; isError?: boolean };
  return { conversationId: String(conversationId), result };
}

beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix, assistantModel: model, staffMcp: mcp, github: null });
  await domain.initialize();
  await domain.collection("accounts").insertMany([
    { _id: "sa-admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "sa.admin@example.com", sessionVersion: 1 },
    { _id: "sa-viewer", role: "company", staffRole: "viewer", name: "Vik Viewer", email: "sa.viewer@example.com", sessionVersion: 1 },
  ] as any);
  admin = (await domain.account("sa-admin"))!; viewer = (await domain.account("sa-viewer"))!;
  for (const [id, name, extra] of [[REAL, "Riya Kapoor", {}], [TEST, "Tessa Trial", { test: true }]] as const) {
    await domain.collection("applications").insertOne({ _id: id, name, email: `${name.toLowerCase().replace(" ", ".")}@example.com`, programId: "software-engineer", program: "Software Engineer Intern", status: "Rejected", batch: "Batch 1", schedule: "full_time", skills: [], notes: [], history: [], appliedOn: "2026-12-01", version: 1, ...extra } as any);
  }
  await domain.collection("settings").insertOne({ _id: "staffAssistant", ...normalizeStaffSettings({ mode: "on", who: "staff" }) } as any);
  const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  staffPort = free.port!; await free.stop(true);
  server = await createInternshipServer({ domain, secret: "staff-assistant-test-secret-of-32-bytes!", port: 0, staffApiPort: staffPort });
}, 60_000);

afterAll(async () => {
  await server?.stop();
  if (!connection) return;
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 30_000);

test("an admin's question reads real records, Test mode reads test accounts, and each key ends with its answer", async () => {
  const real = await ask(admin);
  expect(real.result.content).toContain(REAL); expect(real.result.content).not.toContain(TEST);
  const testing = await ask(admin, { testMode: true });
  expect(testing.result.content).toContain(TEST); expect(testing.result.content).not.toContain(REAL);
  expect(new Set(used).size).toBe(used.length);
  for (const key of used) expect(await call(key)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
  // Nothing about these keys reaches the database.
  expect(await domain.collection("staff_keys").countDocuments({})).toBe(0);
});

test("a viewer's question is refused what a viewer can't read", async () => {
  const { result } = await ask(viewer);
  expect(result.isError).toBe(true);
  expect(result.content).toContain("FORBIDDEN");
  expect(result.content).not.toContain(REAL);
});

test("interns can't reach it, and only admins see or change its settings", async () => {
  const code = (promise: Promise<unknown>) => promise.then(() => "allowed", error => error.code);
  const intern = { id: "ACC", role: "intern", name: "R", email: "r@example.com", applicationId: REAL, sessionVersion: 1 } as Principal;
  expect(await code(domain.execute("staffAssistant.open", {}, intern))).toBe("FORBIDDEN");
  expect(await code(domain.execute("staffAssistant.stats", {}, viewer))).toBe("FORBIDDEN");
  expect(await code(domain.execute("staffAssistantSettings.save", { mode: "off", revision: 0 }, viewer))).toBe("FORBIDDEN");
  expect((await domain.execute("staffAssistant.stats", {}, admin)).questions).toBeGreaterThan(0);
});

test("erasing an applicant deletes the staff chats that looked them up, and only those", async () => {
  const about = await ask(admin), other = await ask(admin, { testMode: true });
  await eraseApplicant({ db: connection.db, client: connection.client, prefix, applicationId: REAL });
  const left = async (conversationId: string) => await domain.collection("staff_assistant_messages").countDocuments({ conversationId });
  expect(await left(about.conversationId)).toBe(0);
  expect(await domain.collection("staff_assistant_conversations").findOne({ _id: about.conversationId } as any)).toBeNull();
  expect(await left(other.conversationId)).toBeGreaterThan(0);
});
