import { afterAll, beforeAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readConfig } from "../src/config";
import { createMcpHandler, windowLimiter } from "../src/http";
import { createPortalClient } from "../src/portal";

const KEY = `olk_${"k".repeat(43)}`;
const calls: { method: string; path: string; query: Record<string, string>; body: unknown; auth: string | null }[] = [];
let portal: ReturnType<typeof Bun.serve>, mcp: ReturnType<typeof Bun.serve>, portalDown: ReturnType<typeof Bun.serve>;

/** Stands in for the portal's /agent/v1 on loopback. */
function fakePortal() {
  return Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url), auth = request.headers.get("authorization");
      const body = request.method === "POST" && request.headers.get("content-type") ? await request.json() : undefined;
      calls.push({ method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, auth });
      if (auth !== `Bearer ${KEY}`) return Response.json({ ok: false, error: { code: "UNAUTHENTICATED", message: "Send a valid program key." } }, { status: 401 });
      const ok = (data: unknown) => Response.json({ ok: true, data });
      switch (`${request.method} ${url.pathname}`) {
        case "GET /agent/v1/context": return ok({ programs: [{ id: "software-engineer", name: "Software Engineer Intern", status: "published" }], today: "2026-12-08" });
        case "GET /agent/v1/interns": return ok({ items: [{ applicationId: "A1", firstName: "Riya", skills: ["TypeScript"], openTasks: 0 }], nextCursor: null });
        case "GET /agent/v1/teams": return ok({ items: [], nextCursor: null });
        case "GET /agent/v1/projects": return ok({ projects: [], proposals: [], nextCursor: null });
        case "GET /agent/v1/proposals": return ok({ items: [{ id: "AGP-1", status: "pending" }], nextCursor: null });
        case "POST /agent/v1/proposals": {
          const items = (body as any).proposals;
          if (items[0].title.startsWith("Bad")) return Response.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Send at most 20 proposals at a time." } }, { status: 400 });
          return ok({ accepted: items.length, results: items.map((item: any) => ({ ref: item.externalRef, status: "accepted", proposalId: "AGP-1" })) });
        }
      }
      if (/^\/agent\/v1\/proposals\/AGP-[0-9a-f-]{36}\/withdraw$/.test(url.pathname)) return ok({ status: "withdrawn" });
      return Response.json({ ok: false, error: { code: "NOT_FOUND", message: "Endpoint not found." } }, { status: 404 });
    },
  });
}

function mcpServer(agentApiUrl: string, overrides: Record<string, string> = {}) {
  const config = readConfig({ MCP_PORT: "0", AGENT_API_URL: agentApiUrl, MCP_ALLOWED_HOSTS: "placeholder", MCP_UNAUTHORIZED_PER_MINUTE: "2", ...overrides });
  const handler = { current: null as null | ((request: Request) => Promise<Response>) };
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: request => handler.current!(request) });
  config.allowedHosts = overrides.MCP_ALLOWED_HOSTS ? config.allowedHosts : [`127.0.0.1:${server.port}`];
  handler.current = createMcpHandler({ config, portal: createPortalClient({ baseUrl: agentApiUrl, timeoutMs: 2000 }) });
  return server;
}

async function connect(url: string, key = KEY) {
  const client = new Client({ name: "olentra-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  return client;
}

beforeAll(() => {
  portal = fakePortal();
  mcp = mcpServer(`http://127.0.0.1:${portal.port}`);
  portalDown = mcpServer("http://127.0.0.1:1");
});
afterAll(async () => { await Promise.all([portal.stop(true), mcp.stop(true), portalDown.stop(true)]); });

test("any MCP client sees the seven tools and the rules", async () => {
  const client = await connect(`http://127.0.0.1:${mcp.port}/mcp`);
  expect(client.getInstructions()).toContain("You only propose");
  const { tools } = await client.listTools();
  expect(tools.map(tool => tool.name).sort()).toEqual(["get_program_context", "get_proposals", "list_interns", "list_recent_projects", "list_teams", "submit_proposals", "withdraw_proposal"]);
  expect(tools.find(tool => tool.name === "list_interns")!.annotations?.readOnlyHint).toBe(true);
  expect(tools.find(tool => tool.name === "submit_proposals")!.annotations?.readOnlyHint).toBe(false);
  await client.close();
});

test("each tool calls the portal with the caller's own key and returns structured results", async () => {
  calls.length = 0;
  const client = await connect(`http://127.0.0.1:${mcp.port}/mcp`);
  const context: any = await client.callTool({ name: "get_program_context", arguments: {} });
  expect(context.structuredContent.programs[0].id).toBe("software-engineer");
  const interns: any = await client.callTool({ name: "list_interns", arguments: { batch: "Batch 1", maxOpenTasks: 2, limit: 50 } });
  expect(interns.structuredContent.items[0].firstName).toBe("Riya");
  await client.callTool({ name: "list_teams", arguments: {} });
  await client.callTool({ name: "list_recent_projects", arguments: { sinceDays: 90 } });
  await client.callTool({ name: "get_proposals", arguments: { refs: ["OLE-24", "OLE-25"], status: "pending" } });
  const submitted: any = await client.callTool({ name: "submit_proposals", arguments: { proposals: [{
    externalRef: "OLE-24", programId: "software-engineer", title: "AI resume screener", description: "Rank resumes against a job description.", applicationIds: ["A1"], dueOn: "2027-01-10",
    tasks: [{ title: "Research parsers", description: "Compare three parsers.", dueOn: "2026-12-20" }],
  }] } });
  expect(submitted.structuredContent).toMatchObject({ accepted: 1, results: [{ ref: "OLE-24", status: "accepted" }] });
  await client.callTool({ name: "withdraw_proposal", arguments: { proposalId: "AGP-123e4567-e89b-12d3-a456-426614174000" } });
  expect(calls.every(call => call.auth === `Bearer ${KEY}`)).toBe(true);
  expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([
    "GET /agent/v1/context", "GET /agent/v1/interns", "GET /agent/v1/teams", "GET /agent/v1/projects", "GET /agent/v1/proposals",
    "POST /agent/v1/proposals", "POST /agent/v1/proposals/AGP-123e4567-e89b-12d3-a456-426614174000/withdraw",
  ]);
  expect(calls[1]!.query).toEqual({ batch: "Batch 1", maxOpenTasks: "2", limit: "50" });
  expect(calls[4]!.query).toEqual({ refs: "OLE-24,OLE-25", status: "pending" });
  await client.close();
});

test("portal refusals and outages come back as tool errors the agent can act on", async () => {
  const client = await connect(`http://127.0.0.1:${mcp.port}/mcp`);
  const refused: any = await client.callTool({ name: "submit_proposals", arguments: { proposals: [{ externalRef: "X", programId: "software-engineer", title: "Bad idea here", description: "Twelve chars at least.", applicationIds: ["A1"], dueOn: "2027-01-10", tasks: [{ title: "One task", description: "d", dueOn: "2026-12-20" }] }] } });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toBe("INVALID_REQUEST: Send at most 20 proposals at a time.");
  const invalid: any = await client.callTool({ name: "withdraw_proposal", arguments: { proposalId: "nope" } });
  expect(invalid.isError).toBe(true);
  await client.close();
  const offline = await connect(`http://127.0.0.1:${portalDown.port}/mcp`);
  const down: any = await offline.callTool({ name: "get_program_context", arguments: {} });
  expect(down.isError).toBe(true);
  expect(down.content[0].text).toContain("PORTAL_UNAVAILABLE");
  await offline.close();
});

test("requests need a program key, the right host and POST; key-less floods are throttled", async () => {
  const url = `http://127.0.0.1:${mcp.port}/mcp`;
  const post = (headers: Record<string, string>) => fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  const missing = await post({});
  expect(missing.status).toBe(401);
  expect(missing.headers.get("www-authenticate")).toContain("Bearer");
  expect((await post({ authorization: "Bearer olk_short" })).status).toBe(401);
  expect((await post({ authorization: "Bearer nope" })).status).toBe(429);
  expect((await post({ authorization: `Bearer ${KEY}`, origin: "https://evil.example" })).status).toBe(403);
  expect((await fetch(url, { headers: { authorization: `Bearer ${KEY}` } })).status).toBe(405);
  expect((await fetch(`http://127.0.0.1:${mcp.port}/other`)).status).toBe(404);
  const health = await fetch(`http://127.0.0.1:${portalDown.port}/health`);
  expect(health.status).toBe(200);
  expect(await health.json()).toMatchObject({ ok: true, upstream: "unreachable" });
  const config = readConfig({ MCP_ALLOWED_HOSTS: "mcp.olentratechnologies.com" });
  const handler = createMcpHandler({ config, portal: createPortalClient({ baseUrl: config.agentApiUrl, timeoutMs: 100 }) });
  expect((await handler(new Request("http://evil.example/mcp", { method: "POST", headers: { authorization: `Bearer ${KEY}` } }))).status).toBe(403);
});

test("the per-minute window resets", () => {
  let now = 0;
  const allow = windowLimiter(2, () => now);
  expect([allow("a"), allow("a"), allow("a"), allow("b")]).toEqual([true, true, false, true]);
  now = 60_000;
  expect(allow("a")).toBe(true);
});

test("a tool call through MCP adds little latency", async () => {
  const client = await connect(`http://127.0.0.1:${mcp.port}/mcp`);
  const times: number[] = [];
  for (let i = 0; i < 100; i++) {
    const start = performance.now();
    await client.callTool({ name: "list_interns", arguments: {} });
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(`[bench] list_interns via MCP: p50 ${times[50]!.toFixed(2)} ms, p95 ${times[95]!.toFixed(2)} ms (loopback, fake portal)`);
  expect(times[50]!).toBeLessThan(100);
  await client.close();
});
