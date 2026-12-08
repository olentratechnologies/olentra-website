import { createHash } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { McpConfig } from "./config";
import { portalReachable, type PortalClient } from "./portal";
import { createOlentraMcpServer, SERVER_NAME, SERVER_VERSION } from "./server";

/**
 * The /mcp endpoint: stateless Streamable HTTP (one MCP server per request, JSON answers), so any
 * MCP client can call it and nothing needs to be kept between requests.
 */
export const MCP_PATH = "/mcp";
const KEY = /^Bearer\s+(olk_[A-Za-z0-9_-]{43})$/i;

type Logger = { info: (message: string, fields?: Record<string, unknown>) => void; warn: (message: string, fields?: Record<string, unknown>) => void; error: (message: string, fields?: Record<string, unknown>) => void };

/** Fixed one-minute windows per name; small and in memory, because each server instance guards itself. */
export function windowLimiter(limit: number, now = Date.now) {
  const windows = new Map<string, { start: number; count: number }>();
  return (name: string) => {
    const at = now();
    if (windows.size > 10_000) for (const [key, value] of windows) if (at - value.start >= 60_000) windows.delete(key);
    const current = windows.get(name);
    if (!current || at - current.start >= 60_000) { windows.set(name, { start: at, count: 1 }); return true; }
    current.count++;
    return current.count <= limit;
  };
}

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
const rpcError = (status: number, code: number, message: string, headers: Record<string, string> = {}) =>
  json({ jsonrpc: "2.0", error: { code, message }, id: null }, status, headers);

export function createMcpHandler({ config, portal, logger, now = Date.now, fetcher = fetch }: { config: McpConfig; portal: PortalClient; logger?: Logger; now?: () => number; fetcher?: typeof fetch }) {
  const perKey = windowLimiter(config.callsPerMinute, now), unauthorized = windowLimiter(config.unauthorizedPerMinute, now);
  let upstream = { checked: 0, ok: false };

  async function health() {
    if (now() - upstream.checked > 10_000) upstream = { checked: now(), ok: await portalReachable(config.agentApiUrl, 2000, fetcher) };
    // Always 200: a portal restart must not make the deploy roll this service back.
    return json({ ok: true, service: SERVER_NAME, version: SERVER_VERSION, upstream: upstream.ok ? "ok" : "unreachable" }, 200);
  }

  return async function handle(request: Request, clientAddress: string | null = null): Promise<Response> {
    const url = new URL(request.url), started = now();
    if (url.pathname === "/health" && request.method === "GET") return health();
    if (url.pathname !== MCP_PATH) return json({ error: "Not found" }, 404);
    // Only the configured host names, so a web page can't reach this server through DNS rebinding.
    if (!config.allowedHosts.includes(url.host.toLowerCase())) return rpcError(403, -32000, "Host not allowed.");
    if (request.headers.get("origin")) return rpcError(403, -32000, "Browser requests are not accepted.");
    if (request.method !== "POST") return rpcError(405, -32000, "Use POST. This server is stateless and has no event stream.", { Allow: "POST" });
    const caller = request.headers.get("cf-connecting-ip") || clientAddress || "unknown";
    const bearer = KEY.exec(request.headers.get("authorization") || "")?.[1];
    if (!bearer) {
      if (!unauthorized(caller)) return rpcError(429, -32000, "Too many requests without a valid key. Wait a minute.", { "Retry-After": "60" });
      logger?.warn("MCP request without a valid key", { caller });
      return rpcError(401, -32001, "Send your program key: Authorization: Bearer olk_…", { "WWW-Authenticate": "Bearer realm=\"olentra-mcp\"" });
    }
    const keyTag = createHash("sha256").update(bearer).digest("hex").slice(0, 12);
    if (!perKey(keyTag)) return rpcError(429, -32000, `More than ${config.callsPerMinute} calls a minute for this key. Slow down.`, { "Retry-After": "60" });
    if (Number(request.headers.get("content-length") || 0) > config.maxBodyBytes) return rpcError(413, -32000, "Request too large. Send fewer proposals at a time.");

    const server = createOlentraMcpServer(portal(bearer));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(request);
      logger?.info("MCP request", { key: keyTag, status: response.status, ms: now() - started });
      return response;
    } catch (error) {
      logger?.error("MCP request failed", { key: keyTag, error: error instanceof Error ? error.message : String(error) });
      return rpcError(500, -32603, "Internal error.");
    } finally {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    }
  };
}
