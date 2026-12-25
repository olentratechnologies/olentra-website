/**
 * A small client for the admin MCP server (backend/admin-mcp-server, docs/admin-mcp-server.md): list
 * its tools and call one. The server keeps no session and answers each POST with one JSON body, so
 * plain JSON-RPC over fetch is all it needs.
 */
export type McpTool = { name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean };
export type McpAnswer = { ok: boolean; text: string };
export interface AdminMcp {
  listTools(key: string, signal?: AbortSignal): Promise<McpTool[]>;
  callTool(key: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpAnswer>;
}
export class McpError extends Error {
  constructor(message: string) { super(message); this.name = "McpError"; }
}

export const DEFAULT_ADMIN_MCP_URL = "http://127.0.0.1:3005/mcp";
const PROTOCOL_VERSION = "2025-06-18";
/** The MCP server caps an answer at 48 KB and its tool list is about 70 KB. */
const MAX_BYTES = 512 * 1024;

/** A staff key travels in the request, so the address must be on this machine. Null when it isn't. */
export function adminMcpUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value?.trim() || DEFAULT_ADMIN_MCP_URL);
    return url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function createMcpClient({ url, timeoutMs = 30_000, fetcher = fetch }: { url: string; timeoutMs?: number; fetcher?: (url: string, init: RequestInit) => Promise<Response> }): AdminMcp {
  let nextId = 0;
  async function request(key: string, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let body: any;
    try {
      const response = await fetcher(url, {
        method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": PROTOCOL_VERSION },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }),
      });
      const text = await response.text();
      if (!response.ok) throw new McpError(`The admin MCP server answered ${response.status}.`);
      if (text.length > MAX_BYTES) throw new McpError("The admin MCP server's answer is too large.");
      body = JSON.parse(text);
    } catch (error) {
      if (signal?.aborted) throw error;
      // fetch and JSON errors can repeat parts of the request: only our own words go further.
      throw error instanceof McpError ? error : new McpError("The admin MCP server could not be reached.");
    }
    if (!body?.result) throw new McpError(`The admin MCP server refused ${method}.`);
    return body.result;
  }
  return {
    async listTools(key, signal) {
      const { tools } = await request(key, "tools/list", {}, signal);
      if (!Array.isArray(tools)) throw new McpError("The admin MCP server sent no tool list.");
      return tools.map((tool: any) => {
        const { $schema: _dialect, ...inputSchema } = tool.inputSchema ?? { type: "object" };
        return { name: String(tool.name), description: String(tool.description ?? ""), inputSchema, readOnly: tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint !== true };
      });
    },
    async callTool(key, name, args, signal) {
      const result = await request(key, "tools/call", { name, arguments: args }, signal);
      const text = (Array.isArray(result.content) ? result.content : []).filter((part: any) => part?.type === "text").map((part: any) => String(part.text)).join("\n");
      return { ok: result.isError !== true, text };
    },
  };
}
