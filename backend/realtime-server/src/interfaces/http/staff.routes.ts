import type { ChangePreparer, SessionKey } from "../../modules/staff-access/changes";
import { STAFF_API_LIMITS, staffApiStatus, type StaffApi } from "../../modules/staff-access/staff-api";
import { DomainError } from "../../shared/errors";
import { digest } from "../../shared/ids";
import { errorResult } from "./router";

/**
 * The staff API (docs/admin-mcp-server.md): lookups on behalf of one staff member, and preparing a
 * change that the same person then approves in the dashboard. There is no route that approves one.
 * It is used by the admin MCP server on the same machine. It is served only on its own loopback port
 * (STAFF_API_PORT), never on the public one. Every request carries that person's staff key:
 * `Authorization: Bearer osk_…`.
 */
export const STAFF_API_PREFIX = "/staff/v1";

const WINDOW_MS = 60_000;
/** The same wrong key, or no key at all, gets the plain 401 this many times a minute; after that the answer is 429. */
const FAILED_SIGN_INS_PER_MINUTE = 30;
/** A limiter remembers at most this many names, so made-up keys cannot fill the memory. */
const MAX_LIMITER_NAMES = 10_000;

type Logger = { info: (message: string, fields?: Record<string, unknown>) => void; warn: (message: string, fields?: Record<string, unknown>) => void; error: (message: string, fields?: Record<string, unknown>) => void };
type Route = "whoami" | "call" | "batch" | "find" | "lookup" | "prepare" | "other";
const POSTS: Readonly<Record<string, Route>> = { "/call": "call", "/batch": "batch", "/changes/find": "find", "/changes/lookup": "lookup", "/changes/prepare": "prepare" };
/** A change reads the records it touches several times over, so it counts as several reads. */
const PREPARE_READS = 5;

/**
 * Fixed one-minute windows per name, in memory: every server instance guards itself and the
 * database is not written to. A refused request is not counted, so one batch that does not fit
 * leaves the rest of the minute usable.
 */
function windowLimiter(limit: number, now: () => number) {
  const windows = new Map<string, { start: number; count: number }>();
  return (name: string, cost = 1) => {
    const at = now(), current = windows.get(name);
    const live = current && at - current.start < WINDOW_MS ? current : null;
    if ((live?.count ?? 0) + cost > limit) return false;
    if (live) { live.count += cost; return true; }
    // A new window goes to the end of the map, so the oldest are at the front: the finished ones
    // there are dropped now, and the oldest running one too when the map is full.
    windows.delete(name);
    for (const [other, window] of windows) {
      if (at - window.start < WINDOW_MS && windows.size < MAX_LIMITER_NAMES) break;
      windows.delete(other);
    }
    windows.set(name, { start: at, count: cost });
    return true;
  };
}

/** Bun hands over a bare path when a request has no Host header; read against a placeholder, it then fails the Host check. */
function requestUrl(request: Request): URL | null {
  try { return new URL(request.url, "http://no-host.invalid"); } catch { return null; }
}

const routeOf = (method: string, path: string): Route =>
  method === "GET" && path === "/whoami" ? "whoami" : method === "POST" && Object.hasOwn(POSTS, path) ? POSTS[path]! : "other";

/** For the log: an action or lookup name, only when it is shaped like one. */
const catalogName = (body: unknown, field: "action" | "lookup") => { const name = body && typeof body === "object" ? (body as Record<string, unknown>)[field] : null; return typeof name === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(name) ? name : "?"; };

/** For the log. The name arrives before any check, so only text shaped like a method name is kept. */
function methodName(call: unknown): string {
  const name = call && typeof call === "object" ? (call as { method?: unknown }).method : null;
  return typeof name === "string" && name.length <= 64 && /^[A-Za-z]+(\.[A-Za-z]+)+$/.test(name) ? name : "?";
}

/** REQUEST_TOO_LARGE is this file's own code; every other code is mapped by the staff API and the shared table behind it. */
const statusOf = (error: unknown) => error instanceof DomainError && error.code === "REQUEST_TOO_LARGE" ? 413 : staffApiStatus(error);

export function createStaffRoutes({ resolveKey, api, changes = null, port, logger, now = Date.now }: {
  resolveKey: (bearer: string) => Promise<SessionKey | null>;
  api: StaffApi;
  /** Finding and preparing changes. Approving is not among them. */
  changes?: ChangePreparer | null;
  /** The listener's own port, for the Host check. */
  port: number;
  logger?: Logger;
  now?: () => number;
}): { handle(request: Request): Promise<Response> } {
  const failedSignIns = windowLimiter(FAILED_SIGN_INS_PER_MINUTE, now);
  const reads = windowLimiter(STAFF_API_LIMITS.readsPerMinute, now);
  /** Requests being answered right now, per key. */
  const running = new Map<string, number>();
  // Only this listener's own loopback names, so a web page cannot reach it through DNS rebinding.
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  // A client leaves the port out when it is 80.
  const ownHost = (value: string) => hosts.has((/:\d+$/.test(value) ? value : `${value}:80`).toLowerCase());

  async function readJson(request: Request): Promise<unknown> {
    if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") || "")) throw new DomainError("UNSUPPORTED_MEDIA_TYPE", "Send JSON (Content-Type: application/json).");
    const tooLarge = () => new DomainError("REQUEST_TOO_LARGE", `The request is larger than ${STAFF_API_LIMITS.maxBodyBytes / 1024} KB. Send fewer calls at a time.`);
    if (Number(request.headers.get("content-length") || 0) > STAFF_API_LIMITS.maxBodyBytes) throw tooLarge();
    // Content-Length can be missing or wrong, so the bytes that really arrived are counted too.
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > STAFF_API_LIMITS.maxBodyBytes) throw tooLarge();
    // "fatal" makes bytes that are not UTF-8 an error here, instead of quietly turning them into other characters.
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown; } catch { throw new DomainError("INVALID_REQUEST", "The request body isn't valid JSON."); }
  }

  function batchCalls(body: unknown): unknown[] {
    const calls = body && typeof body === "object" && !Array.isArray(body) ? (body as { calls?: unknown }).calls : undefined;
    if (!Array.isArray(calls)) throw new DomainError("INVALID_REQUEST", "Send a batch as { \"calls\": [ ... ] }.");
    // The staff API has the same rule. It is checked here first, so the read limit is never charged for calls that would not run.
    if (!calls.length || calls.length > STAFF_API_LIMITS.maxBatch) throw new DomainError("INVALID_REQUEST", `A batch holds 1 to ${STAFF_API_LIMITS.maxBatch} calls. Split a longer list and send the parts one after another.`);
    return calls;
  }

  async function handle(request: Request): Promise<Response> {
    const started = now();
    let key: SessionKey | null = null, route: Route = "other", methods: string[] = [];
    let status = 200, text = "", failure: unknown = null;
    try {
      const url = requestUrl(request);
      if (!url || !url.pathname.startsWith(`${STAFF_API_PREFIX}/`)) throw new DomainError("NOT_FOUND", "Endpoint not found.");
      // No browser may call this API, so a request that names a web page as its source is refused outright.
      if (request.headers.get("origin") !== null) throw new DomainError("FORBIDDEN", "Browser requests are not accepted.");
      const host = request.headers.get("host");
      if (!ownHost(url.host) || (host !== null && !ownHost(host))) throw new DomainError("FORBIDDEN", `The staff API answers only as 127.0.0.1:${port} or localhost:${port}. Call it by one of those names.`);

      const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") || "")?.[1] || "";
      // The key store itself answers "too many unknown keys" (429), before it reads the database.
      key = bearer ? await resolveKey(bearer) : null;
      if (!key) {
        // Counted per presented value, never per address: on loopback every caller has the same
        // address, so one client with a wrong key would lock everybody else out.
        if (!failedSignIns(bearer ? digest(bearer) : "none")) throw new DomainError("RATE_LIMITED", "Too many requests without a valid staff key. Wait a minute, then send a valid key.");
        throw new DomainError("UNAUTHENTICATED", "Send a valid staff key: Authorization: Bearer osk_…");
      }

      route = routeOf(request.method, url.pathname.slice(STAFF_API_PREFIX.length));
      const keyId = key.id, active = running.get(keyId) ?? 0;
      if (active >= STAFF_API_LIMITS.maxInFlight) throw new DomainError("RATE_LIMITED", `This key already has ${STAFF_API_LIMITS.maxInFlight} requests running. Wait for one to finish, then retry.`);
      running.set(keyId, active + 1);
      try {
        const body = route !== "whoami" && route !== "other" ? await readJson(request) : undefined;
        const calls = route === "batch" ? batchCalls(body) : null;
        methods = calls ? calls.map(methodName) : route === "call" ? [methodName(body)] : route === "prepare" ? [catalogName(body, "action")] : route === "lookup" ? [catalogName(body, "lookup")] : [];
        // A batch of N counts as N reads, which is why the body is read before the limit is checked.
        if (!reads(keyId, calls ? calls.length : route === "prepare" ? PREPARE_READS : 1)) throw new DomainError("RATE_LIMITED", `This key has used its ${STAFF_API_LIMITS.readsPerMinute} reads for this minute. Wait a minute, then retry.`);
        let payload: Record<string, unknown>;
        if (route === "whoami") payload = { ok: true, data: await api.whoami(key) };
        else if (route === "find" && changes) payload = { ok: true, data: await changes.find(key, body) };
        else if (route === "prepare" && changes) payload = { ok: true, data: await changes.prepare(key, body, async () => Boolean(await resolveKey(bearer))) };
        else if (route === "call" || route === "lookup") {
          const result = await (route === "lookup" ? api.lookup(key, body) : api.call(key, body));
          payload = result.slice ? { ok: true, data: result.data ?? null, slice: result.slice } : { ok: true, data: result.data ?? null };
        } else if (calls) payload = { ok: true, data: { results: await api.batch(key, calls) } };
        else throw new DomainError("NOT_FOUND", "Endpoint not found.");
        // The reads took time. A key that was revoked or ran out meanwhile gets nothing, just as an account disabled meanwhile gets nothing.
        if (!await resolveKey(bearer)) throw new DomainError("UNAUTHENTICATED", "This staff key was revoked or expired while the request ran, so nothing was returned. Send a key that is still valid.");
        text = JSON.stringify(payload);
        if (Buffer.byteLength(text) > STAFF_API_LIMITS.maxResponseBytes) throw new DomainError("RESPONSE_TOO_LARGE", `The answer is larger than ${STAFF_API_LIMITS.maxResponseBytes / (1024 * 1024)} MB. Narrow the request, for example by batch or schedule, or put fewer calls in one batch.`);
      } finally {
        const left = (running.get(keyId) ?? 1) - 1;
        if (left > 0) running.set(keyId, left); else running.delete(keyId);
      }
    } catch (error) {
      failure = error;
      status = statusOf(error);
      text = JSON.stringify({ ok: false, error: errorResult(error) });
    }

    // One line per request: who, what and how big. Never the key itself, the params or the answer.
    const fields = { keyId: key?.id ?? null, accountId: key?.accountId ?? null, route, methods, status, ms: now() - started, bytes: Buffer.byteLength(text) };
    if (status >= 500) logger?.error("Staff API request failed", { ...fields, error: failure });
    else if (status >= 400) logger?.info("Staff API request rejected", { ...fields, code: errorResult(failure).code });
    else logger?.info("Staff API request", fields);

    const headers: Record<string, string> = { "Content-Type": "application/json;charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (status === 401) headers["WWW-Authenticate"] = "Bearer realm=\"olentra-staff\"";
    return new Response(text, { status, headers });
  }

  return { handle };
}
export type StaffRoutes = ReturnType<typeof createStaffRoutes>;
