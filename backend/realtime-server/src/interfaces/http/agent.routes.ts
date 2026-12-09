import type { RateLimiter } from "../../modules/auth/rate-limit";
import type { AgentKey } from "../../modules/agent-access/agent-keys";
import type { AgentApi } from "../../modules/agent-access/agent-api";
import { DomainError } from "../../shared/errors";
import { errorResult, statusFor } from "./router";

/**
 * The AI agent API (docs/agent-portal-connection.md). It is served only on its own loopback port
 * (AGENT_API_PORT), never on the public one, and is used by the Olentra MCP server on the same
 * machine. Every request carries a program key: `Authorization: Bearer olk_…`.
 */
export const AGENT_API_PREFIX = "/agent/v1";
export const MAX_AGENT_BODY_BYTES = 6 * 1024 * 1024;

type Logger = { info: (message: string, fields?: Record<string, unknown>) => void; error: (message: string, fields?: Record<string, unknown>) => void };

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra } });
const list = (value: string | null) => (value || "").split(",").map(item => item.trim()).filter(item => /^[\w.:#/-]{1,80}$/.test(item)).slice(0, 100);

export function createAgentRoutes({ resolveKey, api, limiter, logger }: {
  resolveKey: (bearer: string) => Promise<AgentKey | null>;
  api: AgentApi;
  limiter?: Pick<RateLimiter, "consume">;
  logger?: Logger;
}) {
  async function body(request: Request) {
    if (!/^application\/json\b/i.test(request.headers.get("content-type") || "")) throw new DomainError("UNSUPPORTED_MEDIA_TYPE", "Send JSON (Content-Type: application/json).");
    if (Number(request.headers.get("content-length") || 0) > MAX_AGENT_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is larger than 6 MB. Send fewer projects at a time.");
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_AGENT_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is larger than 6 MB. Send fewer projects at a time.");
    try { return JSON.parse(text) as unknown; } catch { throw new DomainError("INVALID_REQUEST", "The request body isn't valid JSON."); }
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url), started = Date.now();
    let keyId: string | null = null;
    try {
      if (!url.pathname.startsWith(`${AGENT_API_PREFIX}/`)) throw new DomainError("NOT_FOUND", "Endpoint not found.");
      const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") || "")?.[1] || "";
      const key = bearer ? await resolveKey(bearer) : null;
      if (!key) return json({ ok: false, error: { code: "UNAUTHENTICATED", message: "Send a valid program key: Authorization: Bearer olk_…" } }, 401, { "WWW-Authenticate": "Bearer realm=\"olentra-agent\"" });
      keyId = key.id;
      await limiter?.consume("agentApi", null, key.id);
      const path = url.pathname.slice(AGENT_API_PREFIX.length), q = url.searchParams, method = request.method;
      const query = Object.fromEntries(q.entries());
      let data: unknown;
      if (method === "GET" && path === "/context") data = await api.context(key);
      else if (method === "GET" && path === "/projects") data = await api.recentProjects(key, query);
      else if (method === "GET" && path === "/requests") data = await api.requests(key);
      else if (method === "GET" && path === "/library") data = await api.listLibrary(key, { refs: list(q.get("refs")), status: q.get("status") || undefined, cursor: q.get("cursor") || undefined, limit: Number(q.get("limit")) || undefined });
      else if (method === "POST" && path === "/library") {
        const payload = await body(request);
        const items = Array.isArray(payload) ? payload : payload && typeof payload === "object" ? (payload as Record<string, unknown>).projects ?? (payload as Record<string, unknown>).items : undefined;
        data = await api.submit(key, items);
      } else {
        const withdraw = method === "POST" ? /^\/library\/(LIB-[0-9a-f-]{36})\/withdraw$/.exec(path) : null;
        const status = method === "POST" ? /^\/requests\/(PRQ-[0-9a-f-]{36})\/status$/.exec(path) : null;
        if (withdraw) data = await api.withdraw(key, withdraw[1]!);
        else if (status) data = await api.reportRequest(key, status[1]!, await body(request));
        else throw new DomainError("NOT_FOUND", "Endpoint not found.");
      }
      logger?.info("Agent API request", { keyId, method, path, status: 200, ms: Date.now() - started });
      return json({ ok: true, data });
    } catch (error) {
      const status = statusFor(error);
      const fields = { keyId, method: request.method, path: url.pathname, status, error, ms: Date.now() - started };
      if (status >= 500) logger?.error("Agent API request failed", fields); else logger?.info("Agent API request rejected", fields);
      return json({ ok: false, error: errorResult(error) }, status);
    }
  }

  return { handle };
}
export type AgentRoutes = ReturnType<typeof createAgentRoutes>;
