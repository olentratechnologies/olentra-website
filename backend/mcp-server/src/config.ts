/** Settings for the Olentra MCP server. It holds no secrets: callers bring their own program key. */
export type McpConfig = {
  port: number;
  host: string;
  /** Where the internship portal's private agent API listens (same machine). */
  agentApiUrl: string;
  /** Host headers accepted on /mcp (guards against DNS rebinding). */
  allowedHosts: string[];
  maxBodyBytes: number;
  /** Calls per minute for one program key. */
  callsPerMinute: number;
  /** Requests without a valid-looking key, per client address per minute, before answering 429. */
  unauthorizedPerMinute: number;
  upstreamTimeoutMs: number;
};

function integer(value: string | undefined, name: string, fallback: number, min: number, max: number) {
  const parsed = value === undefined || value.trim() === "" ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  return parsed;
}

export function readConfig(env: Record<string, string | undefined> = process.env): McpConfig {
  const port = integer(env.MCP_PORT, "MCP_PORT", 3004, 0, 65535);
  const host = env.MCP_HOST?.trim() || "127.0.0.1";
  const agentApiUrl = (env.AGENT_API_URL?.trim() || "http://127.0.0.1:3013").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+$/.test(agentApiUrl)) throw new Error("AGENT_API_URL must be an origin like http://127.0.0.1:3013.");
  const allowedHosts = (env.MCP_ALLOWED_HOSTS?.trim() || `127.0.0.1:${port},localhost:${port}`)
    .split(",").map(item => item.trim().toLowerCase()).filter(Boolean);
  return {
    port, host, agentApiUrl, allowedHosts,
    maxBodyBytes: integer(env.MCP_MAX_BODY_BYTES, "MCP_MAX_BODY_BYTES", 6 * 1024 * 1024, 1024, 16 * 1024 * 1024),
    callsPerMinute: integer(env.MCP_CALLS_PER_MINUTE, "MCP_CALLS_PER_MINUTE", 300, 1, 100_000),
    unauthorizedPerMinute: integer(env.MCP_UNAUTHORIZED_PER_MINUTE, "MCP_UNAUTHORIZED_PER_MINUTE", 30, 1, 10_000),
    upstreamTimeoutMs: integer(env.MCP_UPSTREAM_TIMEOUT_MS, "MCP_UPSTREAM_TIMEOUT_MS", 15_000, 500, 120_000),
  };
}
