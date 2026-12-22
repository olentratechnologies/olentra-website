import type { Collection } from "mongodb";
import { AUTOMATED_EMAILS } from "../email-templates/automated-templates";
import type { OutboxRow } from "./outbox";

/**
 * Live progress of the emails going out right now, for the dashboard's "Sending emails" bar.
 *
 * A run starts at the oldest email still waiting to be sent and includes everything queued since,
 * so a bulk action shows as one bar that fills up. The client passes back `since` to keep following
 * the same run until it finishes. Emails applicants trigger themselves (sign-in links, application
 * receipts) aren't shown: staff didn't send them.
 */
const HIDDEN_TYPES = ["magicLink", "applicationConfirmation"];
// Emails an applicant's own action sends (`payload.quiet`), like an assignment emailed when they apply, aren't a staff send either.
/** Older stuck rows aren't a run anyone is watching. */
const MAX_RUN_MS = 6 * 3600_000;
const MAX_ROWS = 5000;

const NAMES: Record<string, string> = Object.fromEntries(AUTOMATED_EMAILS.map(email => [email.id, email.name]));
NAMES.rejected = "Application not selected";

export function emailLabel(row: Pick<OutboxRow, "type" | "payload">) {
  const p = row.payload || {};
  switch (row.type) {
    case "applicantStatus": return NAMES[p.status || ""] || "Status update";
    case "interview": return p.status === "Cancelled" ? "Interview cancelled" : "Interview scheduled or updated";
    case "interviewReminder": return "Interview reminder";
    case "taskReminder": return "Task reminder";
    case "taskAssigned": return "New task assigned";
    case "workReviewed": return "Work reviewed";
    // An invite campaign's emails carry the invite they're for.
    case "customEmail": return p.inviteId ? "Application invite" : "Custom email";
    case "standupInvite": return "Standup calendar invite";
    case "staffInvite": return "Staff invite";
    case "notice": return "Notice";
    default: return String(row.type);
  }
}

export type EmailProgress = {
  active: boolean;
  since: string | null;
  total: number; sent: number; failed: number; skipped: number; queued: number; retrying: number;
  groups: { label: string; total: number; done: number; failed: number }[];
  nextRetryAt: string | null;
  errors: string[];
};

const idle: EmailProgress = { active: false, since: null, total: 0, sent: 0, failed: 0, skipped: 0, queued: 0, retrying: 0, groups: [], nextRetryAt: null, errors: [] };

export async function emailProgress(rows: Collection<OutboxRow>, params: { since?: unknown }, { includeErrors }: { includeErrors: boolean }, now = Date.now()): Promise<EmailProgress> {
  const floor = now - MAX_RUN_MS;
  const asked = typeof params.since === "string" ? Date.parse(params.since) : NaN;
  let start = Number.isFinite(asked) && asked >= floor && asked <= now ? asked : NaN;
  if (!Number.isFinite(start)) {
    const [oldest] = await rows.find({ status: "pending", type: { $nin: HIDDEN_TYPES as any }, "payload.quiet": { $ne: "1" }, createdAt: { $gte: new Date(floor) } }, { projection: { createdAt: 1 } }).sort({ createdAt: 1 }).limit(1).toArray();
    if (!oldest) return idle;
    start = new Date(oldest.createdAt).getTime();
  }
  const run = await rows.find(
    { createdAt: { $gte: new Date(start) }, type: { $nin: HIDDEN_TYPES as any }, "payload.quiet": { $ne: "1" } },
    { projection: { type: 1, payload: 1, status: 1, attempts: 1, lastError: 1, nextAttemptAt: 1 } },
  ).limit(MAX_ROWS).toArray();
  const result: EmailProgress = { ...idle, since: new Date(start).toISOString(), groups: [], errors: [] };
  const groups = new Map<string, { label: string; total: number; done: number; failed: number }>();
  let nextRetry = Infinity;
  const errors = new Set<string>();
  for (const row of run) {
    const label = emailLabel(row);
    const group = groups.get(label) ?? { label, total: 0, done: 0, failed: 0 };
    groups.set(label, group);
    group.total++;
    result.total++;
    if (row.status === "sent") { result.sent++; group.done++; }
    else if (row.status === "superseded") { result.skipped++; group.done++; }
    else if (row.status === "failed") { result.failed++; group.done++; group.failed++; if (row.lastError) errors.add(row.lastError); }
    else if (row.attempts > 0) {
      result.retrying++;
      if (row.lastError) errors.add(row.lastError);
      const at = new Date(row.nextAttemptAt).getTime();
      if (Number.isFinite(at)) nextRetry = Math.min(nextRetry, at);
    } else result.queued++;
  }
  result.active = result.queued + result.retrying > 0;
  result.groups = [...groups.values()].sort((a, b) => b.total - a.total);
  result.nextRetryAt = Number.isFinite(nextRetry) ? new Date(nextRetry).toISOString() : null;
  // Error text can name a recipient, so only admins see it.
  result.errors = includeErrors ? [...errors].slice(0, 3) : [];
  return result;
}
