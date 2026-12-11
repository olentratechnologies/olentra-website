import { createHmac } from "node:crypto";

/**
 * Wakes a Paperclip program when staff request a project: it fires that company's routine webhook
 * ("On-demand project for an intern"), signed the way Paperclip's `hmac_sha256` triggers check it:
 * hex HMAC-SHA256 of `${timestamp}.${body}` in X-Paperclip-Signature, with X-Paperclip-Timestamp.
 *
 * The body is only `{ requestId }`. The agent reads the request's anonymised brief from the agent
 * API, so no intern data leaves the portal through the webhook.
 *
 * Calls always go to Paperclip's local address (PAPERCLIP_LOCAL_URL, default
 * http://127.0.0.1:3100): its public address sits behind Cloudflare's browser sign-in.
 */
export type TriggerFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type TriggerConfig = { baseUrl: string };
export const DEFAULT_PAPERCLIP_LOCAL_URL = "http://127.0.0.1:3100";
/**
 * Paperclip refuses a timestamp older than the trigger's replay window (300 s by default) and treats a
 * delivery with the same timestamp and signature as a replay of the same run. A retry signed with the
 * first attempt's timestamp inside this window therefore never starts a second run, even when the
 * first attempt went through but its answer was lost. Kept below 300 s for clock skew and travel time.
 */
export const REPLAY_REUSE_MS = 240_000;
/** Paperclip can take well over 15 s to answer while it creates the task and wakes the Director. */
const FIRE_TIMEOUT_MS = 60_000;
const PUBLIC_ID = /^[A-Za-z0-9_-]{8,128}$/;

export function readTriggerConfig(env: NodeJS.ProcessEnv = process.env): TriggerConfig {
  return { baseUrl: (env.PAPERCLIP_LOCAL_URL?.trim() || DEFAULT_PAPERCLIP_LOCAL_URL).replace(/\/+$/, "") };
}

/**
 * The public ID from what an admin pastes: the full webhook URL Paperclip shows
 * (…/api/routine-triggers/public/<id>/fire) or the ID alone. Null when it isn't one.
 */
export function triggerPublicId(value: string): string | null {
  const raw = value.trim();
  const fromUrl = /\/routine-triggers\/public\/([^/?#]+)\/fire\/?(?:[?#].*)?$/.exec(raw)?.[1];
  const candidate = fromUrl ?? raw;
  return PUBLIC_ID.test(candidate) ? candidate : null;
}

/** The headers for one signed delivery of `body` (exported for tests). */
export function signedHeaders(secret: string, body: string, at: Date) {
  const timestamp = String(Math.floor(at.getTime() / 1000));
  const signature = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
  return { "Content-Type": "application/json", "X-Paperclip-Timestamp": timestamp, "X-Paperclip-Signature": `sha256=${signature}` };
}

export class TriggerError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "TriggerError"; }
}

export function createPaperclipTrigger(config: TriggerConfig, fetcher: TriggerFetch = fetch, now = () => new Date()) {
  /** Fires one request's trigger; resolves on any 2xx, throws a TriggerError otherwise. */
  /** `signedAt`: the first attempt's signing time, reused by retries so Paperclip can recognise them. */
  async function fire({ publicId, secret, requestId, signedAt }: { publicId: string; secret: string; requestId: string; signedAt?: Date }) {
    if (!PUBLIC_ID.test(publicId)) throw new TriggerError("The Paperclip trigger ID is invalid.", 0);
    const body = JSON.stringify({ requestId });
    let response: Response;
    try {
      response = await fetcher(`${config.baseUrl}/api/routine-triggers/public/${encodeURIComponent(publicId)}/fire`, {
        method: "POST", headers: signedHeaders(secret, body, signedAt ?? now()), body, signal: AbortSignal.timeout(FIRE_TIMEOUT_MS),
      });
    } catch (error) {
      throw new TriggerError(`Paperclip couldn't be reached (${(error as Error)?.message || error}).`, 0);
    }
    if (response.ok) return { status: response.status };
    const detail = await response.text().catch(() => "");
    const hint = response.status === 401 || response.status === 403 ? " Check the trigger's secret in Project library → Categories."
      : response.status === 404 ? " The trigger may have been deleted or rotated in Paperclip." : "";
    throw new TriggerError(`Paperclip refused the request (${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}).${hint}`, response.status);
  }
  return { fire };
}
export type PaperclipTrigger = ReturnType<typeof createPaperclipTrigger>;
