import type { RateLimiter } from "../../modules/auth/rate-limit";
import { DomainError } from "../../shared/errors";

/** Public endpoints the assignment page calls: open, start, and hand in, with the personal link's token in the body. */
export const PUBLIC_ASSIGNMENT_PATHS = { view: "/intern/assignments/view", start: "/intern/assignments/start", submit: "/intern/assignments/submit" } as const;
const MAX_BODY_BYTES = 32 * 1024;

type SendJson = (body: unknown, origin: string | null, status?: number, extra?: Record<string, string>) => Response;
type Execute = (method: string, params: Record<string, unknown>, actor: null, key?: string) => Promise<unknown>;

export function createPublicAssignmentRoutes({ execute, limiter, sendJson }: { execute: Execute; limiter?: Pick<RateLimiter, "consume">; sendJson: SendJson }) {
  /** The token travels in a POST body, so it stays out of URLs and server access logs. */
  async function readBody(request: Request) {
    if (!/^application\/json\b/i.test(request.headers.get("content-type") || "")) throw new DomainError("INVALID_REQUEST", "Send the request as JSON.");
    if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is too large.");
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is too large.");
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new DomainError("INVALID_REQUEST", "The request could not be read."); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new DomainError("INVALID_REQUEST", "The request could not be read.");
    return body as Record<string, unknown>;
  }
  const tokenOf = (body: Record<string, unknown>) => (typeof body.token === "string" ? body.token : "");

  async function view(request: Request, origin: string | null, address: string | null) {
    const body = await readBody(request);
    await limiter?.consume("assignmentView", address);
    const params = typeof body.preview === "string" ? { preview: body.preview } : { token: tokenOf(body) };
    return sendJson({ ok: true, data: await execute("publicAssignment.view", params, null) }, origin);
  }
  async function start(request: Request, origin: string | null, address: string | null) {
    const body = await readBody(request);
    await limiter?.consume("assignmentView", address);
    return sendJson({ ok: true, data: await execute("publicAssignment.start", { token: tokenOf(body) }, null) }, origin);
  }
  /** Same checks as the domain's submit; each attempt carries an idempotency key so a retry never hands in twice. */
  async function submit(request: Request, origin: string | null, address: string | null) {
    const key = request.headers.get("idempotency-key") || "";
    if (!key) throw new DomainError("INVALID_REQUEST", "Hand in again from the assignment page.");
    const body = await readBody(request);
    await limiter?.consume("assignmentSubmit", address, tokenOf(body) || null);
    return sendJson({ ok: true, data: await execute("publicAssignment.submit", body, null, key) }, origin);
  }
  return { view, start, submit };
}
