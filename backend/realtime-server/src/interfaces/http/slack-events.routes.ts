import { DomainError } from "../../shared/errors";
import { SLACK_EVENTS_PATH, verifySlackRequest, type SlackEventDelivery } from "../../modules/slack/slack-webhook";

/** Slack's Events API posts here (Slack app → Event Subscriptions → Request URL). */
export { SLACK_EVENTS_PATH };
const MAX_BODY_BYTES = 256 * 1024;

type SendJson = (body: unknown, origin: string | null, status?: number, extra?: Record<string, string>) => Response;
type Ingest = (delivery: SlackEventDelivery) => Promise<unknown>;
type Logger = { warn: (message: string, data?: Record<string, unknown>) => void };

/**
 * Verifies and stores Slack events, then answers at once: Slack wants a 2xx within 3 seconds and
 * retries otherwise. Processing happens in the Slack sync. Unverified requests get 401 and are never
 * stored; events from another workspace are acknowledged and dropped so Slack doesn't retry them.
 */
export function createSlackEventRoutes({ secret, teamId = null, ingest, sendJson, logger }: { secret: string | null; teamId?: string | null; ingest: Ingest; sendJson: SendJson; logger?: Logger }) {
  const ok = () => new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
  async function receive(request: Request) {
    if (!secret) throw new DomainError("SERVICE_UNAVAILABLE", "Slack isn't set up on this server.");
    if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is too large.");
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) throw new DomainError("INVALID_REQUEST", "The request is too large.");
    const check = verifySlackRequest({ secret, timestamp: request.headers.get("x-slack-request-timestamp"), signature: request.headers.get("x-slack-signature"), rawBody });
    if (!check.ok) {
      logger?.warn("Slack event rejected", { reason: check.reason });
      return sendJson({ ok: false, error: { code: "UNAUTHENTICATED", message: "Invalid Slack signature." } }, null, 401);
    }
    let body: any;
    try { body = JSON.parse(rawBody); } catch { throw new DomainError("INVALID_REQUEST", "The event could not be read."); }
    // Slack checks the Request URL by sending a challenge to echo back (already signed, so safe to echo).
    if (body?.type === "url_verification") {
      if (typeof body.challenge !== "string" || !body.challenge || body.challenge.length > 256) throw new DomainError("INVALID_REQUEST", "Invalid challenge.");
      return new Response(JSON.stringify({ challenge: body.challenge }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    if (body?.type === "app_rate_limited") { logger?.warn("Slack paused event delivery: too many events", { minute: body.minute_rate_limited }); return ok(); }
    if (body?.type !== "event_callback") return ok();
    if (teamId && body.team_id !== teamId) { logger?.warn("Slack event from another workspace ignored", { teamId: String(body.team_id || "") }); return ok(); }
    const eventId = typeof body.event_id === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(body.event_id) ? body.event_id : "";
    if (!eventId || !body.event || typeof body.event !== "object" || typeof body.event.type !== "string") throw new DomainError("INVALID_REQUEST", "The event has no ID or type.");
    await ingest({ eventId, teamId: typeof body.team_id === "string" ? body.team_id : "", eventTime: typeof body.event_time === "number" ? body.event_time : null, event: body.event });
    return ok();
  }
  return { receive };
}
