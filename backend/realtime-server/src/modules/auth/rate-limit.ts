import { createHash, randomUUID } from "node:crypto";
import { DomainError } from "../../shared/errors";
import type { AttemptStore } from "./login-throttle";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const MINUTE = 60_000, HOUR = 60 * MINUTE;

/** Anonymous actions that send email or store data, and how often each may run. */
export const RATE_LIMITS = {
  /** Magic-link and password-reset requests. */
  emailLink: { ip: { limit: 20, windowMs: 15 * MINUTE }, target: { limit: 5, windowMs: 15 * MINUTE }, message: "Too many requests for a sign-in or reset link. Please wait 15 minutes and try again." },
  /** New applications from the careers page. */
  apply: { target: { limit: 5, windowMs: HOUR }, message: "Too many attempts for this email address. Please wait an hour and try again." },
  /** File uploads. `target` is the signed-in account, when there is one. */
  upload: { ip: { limit: 10, windowMs: HOUR }, target: { limit: 60, windowMs: HOUR }, message: "Too many uploads. Please wait an hour and try again." },
  /** Opening a personal application invite link. */
  inviteCheck: { ip: { limit: 60, windowMs: 15 * MINUTE }, message: "Too many invite checks. Please wait 15 minutes and try again." },
  /** Opening or starting a public assignment from its personal link. */
  assignmentView: { ip: { limit: 120, windowMs: 15 * MINUTE }, message: "Too many requests. Please wait a few minutes and try again." },
  /** Handing in a public assignment. `target` is the link's token. */
  assignmentSubmit: { ip: { limit: 30, windowMs: HOUR }, target: { limit: 20, windowMs: HOUR }, message: "Too many hand-ins in a short time. Please wait a while and try again." },
  verifiedResume: { target: { limit: 3, windowMs: HOUR }, message: "Resume upload limit reached. Verify again to retry your application." },
  /** The AI agent API, per program key (docs/agent-portal-connection.md). */
  agentApi: { target: { limit: 600, windowMs: MINUTE }, message: "Too many agent API requests for this key. Slow down and retry in a minute." },
  /** Questions to the portal assistant, per account (its daily limit is set in Settings → Assistant). */
  assistant: { target: { limit: 12, windowMs: MINUTE }, message: "You're asking very quickly. Wait a minute and try again." },
  /** Opening or starting a chat with the portal assistant, per account. */
  assistantOpen: { target: { limit: 30, windowMs: MINUTE }, message: "Too many new chats in a short time. Wait a minute and try again." },
  /** Thumbs up/down on assistant answers, per account. */
  assistantFeedback: { target: { limit: 30, windowMs: MINUTE }, message: "Too much feedback in a short time. Wait a minute and try again." },
  /** Preparing a staff message from the assistant's help menu, per account. */
  /** Read-aloud audio from the voice provider, per account. */
  assistantSpeak: { target: { limit: 20, windowMs: MINUTE }, message: "Too many read-aloud requests. Wait a minute and try again." },
  assistantHelp: { target: { limit: 12, windowMs: MINUTE }, message: "Too many help requests in a short time. Wait a minute and try again." },
} as const;
export type RateLimitName = keyof typeof RATE_LIMITS;

/**
 * Counts each request against the address or target configured for its action.
 * Counters live in the shared store, so limits hold
 * across sockets, reconnects and server instances. Hashed keys keep emails and
 * addresses out of the collection.
 */
export function createRateLimiter(store: AttemptStore, now = Date.now) {
  return {
    async consume(name: RateLimitName, address: string | null, target?: string | null) {
      const policy = RATE_LIMITS[name];
      const rules = [
        ...("ip" in policy ? [{ key: `${name}:ip:${hash(address || "unknown")}`, ...policy.ip }] : []),
        ...(target && "target" in policy ? [{ key: `${name}:target:${hash(target.trim().toLowerCase())}`, ...policy.target }] : []),
      ];
      const at = new Date(now());
      // The address is checked first, so a blocked client can't create new per-email counters.
      for (const rule of rules) {
        const allowed = await store.reserve(rule.key, { id: randomUUID(), at, failed: false }, new Date(at.getTime() - rule.windowMs), new Date(at.getTime() + rule.windowMs), rule.limit);
        if (!allowed) throw new DomainError("RATE_LIMITED", policy.message);
      }
    },
  };
}
export type RateLimiter = ReturnType<typeof createRateLimiter>;
