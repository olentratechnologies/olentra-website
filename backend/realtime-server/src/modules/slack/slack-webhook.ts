import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Slack request signing (https://docs.slack.dev/authentication/verifying-requests-from-slack):
 * every request carries X-Slack-Request-Timestamp (Unix seconds) and X-Slack-Signature = "v0=" +
 * hex HMAC-SHA256 of "v0:{timestamp}:{raw body}", keyed with the app's signing secret. Requests more
 * than five minutes old are refused, so a captured request can't be replayed later.
 */
export const SLACK_EVENTS_PATH = "/integrations/slack/events";
export const SLACK_MAX_SKEW_MS = 5 * 60_000;
/** Bot events the Slack app subscribes to (docs/slack-integration.md). */
export const SLACK_EVENT_TYPES = ["team_join", "user_change", "member_joined_channel", "member_left_channel", "subteam_members_changed"] as const;
/** The events this version acts on; the others are kept briefly and marked ignored. */
export const HANDLED_EVENT_TYPES = new Set(["team_join", "user_change"]);

export function slackSignature(secret: string, timestamp: string, rawBody: string) {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
}

export type SlackRequestCheck = { ok: true } | { ok: false; reason: "missing" | "stale" | "signature" };
export function verifySlackRequest({ secret, timestamp, signature, rawBody, now = Date.now() }: { secret: string; timestamp: string | null; signature: string | null; rawBody: string; now?: number }): SlackRequestCheck {
  if (!timestamp || !signature) return { ok: false, reason: "missing" };
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(now - Number(timestamp) * 1000) > SLACK_MAX_SKEW_MS) return { ok: false, reason: "stale" };
  const expected = Buffer.from(slackSignature(secret, timestamp, rawBody));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given) ? { ok: true } : { ok: false, reason: "signature" };
}

/** One event as Slack delivered it (the event_callback envelope, minus what isn't needed). */
export type SlackEventDelivery = { eventId: string; teamId: string; eventTime: number | null; event: Record<string, any> };
