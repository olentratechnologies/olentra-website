import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Zoom webhook security (https://developers.zoom.us/docs/api/webhooks/):
 * - every request carries x-zm-request-timestamp and x-zm-signature = "v0=" + hex HMAC-SHA256 of
 *   "v0:{timestamp}:{raw body}" keyed with the app's secret token;
 * - endpoint.url_validation asks us to return plainToken with encryptedToken = hex HMAC-SHA256 of it.
 */
export const ZOOM_WEBHOOK_MAX_SKEW_MS = 5 * 60_000;
export const ZOOM_EVENTS = ["meeting.started", "meeting.ended", "meeting.participant_joined", "meeting.participant_jbh_joined", "meeting.participant_left", "meeting.participant_joined_waiting_room", "meeting.participant_left_waiting_room"] as const;
/**
 * Joining the meeting: normally participant_joined, but when nobody is hosting yet (join before
 * host) Zoom sends participant_jbh_joined instead.
 */
export const JOIN_EVENTS = ["meeting.participant_joined", "meeting.participant_jbh_joined"];
export const LEAVE_EVENT = "meeting.participant_left";

const hmac = (secret: string, value: string) => createHmac("sha256", secret).update(value).digest("hex");

export function zoomSignature(secret: string, timestamp: string, rawBody: string) {
  return `v0=${hmac(secret, `v0:${timestamp}:${rawBody}`)}`;
}

/** Zoom sends the timestamp in milliseconds; seconds are accepted too. */
function timestampMs(value: string) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return NaN;
  return number < 1e12 ? number * 1000 : number;
}

export type WebhookCheck = { ok: true } | { ok: false; reason: "missing" | "stale" | "signature" };
export function verifyZoomRequest({ secret, timestamp, signature, rawBody, now = Date.now() }: { secret: string; timestamp: string | null; signature: string | null; rawBody: string; now?: number }): WebhookCheck {
  if (!timestamp || !signature) return { ok: false, reason: "missing" };
  const at = timestampMs(timestamp);
  if (!Number.isFinite(at) || Math.abs(now - at) > ZOOM_WEBHOOK_MAX_SKEW_MS) return { ok: false, reason: "stale" };
  const expected = Buffer.from(zoomSignature(secret, timestamp, rawBody));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given) ? { ok: true } : { ok: false, reason: "signature" };
}

/**
 * The URL validation reply. plainToken must look like Zoom's random token, so the endpoint can't be
 * used to sign arbitrary text (for example a forged "v0:..." signature base).
 */
export function urlValidationReply(secret: string, plainToken: unknown) {
  if (typeof plainToken !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(plainToken)) return null;
  return { plainToken, encryptedToken: hmac(secret, plainToken) };
}

/** Same event delivered twice (Zoom retries) gets the same key. */
export function webhookDedupeKey(event: string, eventTs: unknown, payload: unknown) {
  return createHash("sha256").update(`${event}:${String(eventTs ?? "")}:${JSON.stringify(payload ?? null)}`).digest("hex");
}

export type ZoomParticipantFields = {
  meetingId: string; meetingUuid: string; userName: string; email: string; registrantId: string; participantUserId: string;
  userId: string; participantUuid: string; joinTime: string; leaveTime: string; leaveReason: string;
};
const str = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
/** The identity and timing fields of a participant event, whatever is present. */
export function participantFields(payload: any): ZoomParticipantFields {
  const object = payload?.object || {}, participant = object.participant || {};
  return {
    meetingId: str(object.id), meetingUuid: str(object.uuid), userName: str(participant.user_name), email: str(participant.email),
    // participant.id is the Zoom account's user ID for signed-in users (empty for most external
    // accounts); newer payloads repeat it as participant_user_id.
    registrantId: str(participant.registrant_id), participantUserId: str(participant.participant_user_id) || str(participant.id), userId: str(participant.user_id),
    participantUuid: str(participant.participant_uuid), joinTime: str(participant.join_time), leaveTime: str(participant.leave_time), leaveReason: str(participant.leave_reason),
  };
}

/** "an***@gmail.com": enough to recognise someone on the setup page without showing the full address. */
export function maskEmail(email: string) {
  const [name, domain] = email.split("@");
  if (!name || !domain) return email ? "***" : "";
  return `${name.slice(0, 2)}***@${domain}`;
}
