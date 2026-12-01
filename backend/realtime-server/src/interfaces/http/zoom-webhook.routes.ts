import { DomainError } from "../../shared/errors";
import { urlValidationReply, verifyZoomRequest } from "../../modules/zoom/zoom-webhook";

/** Zoom event subscriptions post here (Server-to-Server OAuth app → Feature → Event Subscriptions). */
export const ZOOM_WEBHOOK_PATH = "/integrations/zoom/webhook";
const MAX_BODY_BYTES = 256 * 1024;

type SendJson = (body: unknown, origin: string | null, status?: number, extra?: Record<string, string>) => Response;
type Ingest = (event: { event: string; eventTs: unknown; payload: unknown }) => Promise<unknown>;
type Logger = { warn: (message: string, data?: Record<string, unknown>) => void };

/**
 * Verifies and stores Zoom events, then answers at once (Zoom expects a reply within 3 seconds and
 * only retries 5xx). Processing happens later in a background job. Unverified requests get 401 and
 * are never stored.
 */
export function createZoomWebhookRoutes({ secret, ingest, sendJson, logger }: { secret: string | null; ingest: Ingest; sendJson: SendJson; logger?: Logger }) {
  async function receive(request: Request) {
    if (!secret) throw new DomainError("SERVICE_UNAVAILABLE", "Zoom webhooks aren't set up on this server.");
    if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is too large.");
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is too large.");
    const check = verifyZoomRequest({ secret, timestamp: request.headers.get("x-zm-request-timestamp"), signature: request.headers.get("x-zm-signature"), rawBody });
    if (!check.ok) {
      logger?.warn("Zoom webhook rejected", { reason: check.reason });
      return sendJson({ ok: false, error: { code: "UNAUTHENTICATED", message: "Invalid Zoom signature." } }, null, 401);
    }
    let body: any;
    try { body = JSON.parse(rawBody); } catch { throw new DomainError("INVALID_REQUEST", "The event could not be read."); }
    const event = typeof body?.event === "string" ? body.event : "";
    if (event === "endpoint.url_validation") {
      const reply = urlValidationReply(secret, body?.payload?.plainToken);
      if (!reply) throw new DomainError("INVALID_REQUEST", "Invalid validation token.");
      return new Response(JSON.stringify(reply), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    if (!event) throw new DomainError("INVALID_REQUEST", "The event has no type.");
    await ingest({ event, eventTs: body.event_ts, payload: body.payload });
    return new Response(null, { status: 204 });
  }
  return { receive };
}
