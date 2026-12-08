import { readConfig } from "./config";
import { createMcpHandler } from "./http";
import { createPortalClient } from "./portal";

/** Structured logs; keys and tokens are never passed in. */
const log = (level: "info" | "warn" | "error") => (message: string, fields: Record<string, unknown> = {}) =>
  console[level === "info" ? "log" : level](JSON.stringify({ level, time: new Date().toISOString(), service: "olentra-mcp", message, ...fields }));
const logger = { info: log("info"), warn: log("warn"), error: log("error") };

const config = readConfig();
const handle = createMcpHandler({ config, portal: createPortalClient({ baseUrl: config.agentApiUrl, timeoutMs: config.upstreamTimeoutMs }), logger });
const server = Bun.serve({
  port: config.port,
  hostname: config.host,
  idleTimeout: 120,
  maxRequestBodySize: config.maxBodyBytes + 64 * 1024,
  fetch: (request, instance) => handle(request, instance.requestIP(request)?.address ?? null),
});
logger.info("Olentra MCP server listening", { url: `${server.url}mcp`, agentApi: config.agentApiUrl, allowedHosts: config.allowedHosts });

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, async () => {
  if (stopping) return;
  stopping = true;
  await server.stop();
  process.exit(0);
});
