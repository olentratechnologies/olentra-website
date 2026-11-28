import type { RateLimiter } from "../../modules/auth/rate-limit";
import { DomainError } from "../../shared/errors";

/** Public endpoint the careers page calls to see whether a personal invite link can still be used. */
export const INVITE_CHECK_PATH = "/intern/invites/check";
const MAX_BODY_BYTES = 1024;

type SendJson = (body: unknown, origin: string | null, status?: number, extra?: Record<string, string>) => Response;
type Execute = (method: string, params: Record<string, unknown>, actor: null) => Promise<unknown>;

export function createInviteRoutes({ execute, limiter, sendJson }: { execute: Execute; limiter?: Pick<RateLimiter, "consume">; sendJson: SendJson }) {
  /** The token travels in a POST body, so it stays out of URLs and server access logs. */
  async function check(request: Request, origin: string | null, address: string | null) {
    if (!/^application\/json\b/i.test(request.headers.get("content-type") || "")) throw new DomainError("INVALID_REQUEST", "Send the invite as JSON.");
    if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is too large.");
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is too large.");
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new DomainError("INVALID_REQUEST", "The invite could not be read."); }
    const token = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).token : undefined;
    if (typeof token !== "string") throw new DomainError("INVALID_REQUEST", "The invite could not be read.");
    await limiter?.consume("inviteCheck", address);
    const data = await execute("invite.check", { token }, null);
    return sendJson({ ok: true, data }, origin);
  }
  return { check };
}
