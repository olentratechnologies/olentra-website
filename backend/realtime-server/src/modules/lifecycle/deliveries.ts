import type { ClientSession, Collection, Document } from "mongodb";

/** queued → retrying → sent | failed; skipped when the email was dropped before it went out. */
export type ReminderDelivery = { status: "queued" | "retrying" | "sent" | "failed" | "skipped"; queuedAt: string; at: string; error: string | null };

/**
 * How each person's latest automated email of one kind went: the email queue keeps a week of
 * rows, the email log keeps final results. Test sends to staff (`payload.testTo`) are not anyone's.
 */
export async function latestDeliveries(collection: (name: string) => Collection<any>, status: string, label: string, appIds: string[], session?: ClientSession) {
  const opts = session ? { session } : {};
  const [queuedRows, loggedRows] = await Promise.all([
    collection("outbox").find({ type: "applicantStatus", "payload.status": status, "payload.applicationId": { $in: appIds }, "payload.testTo": { $exists: false } }, { ...opts, projection: { payload: 1, status: 1, attempts: 1, lastError: 1, createdAt: 1, sentAt: 1 } }).toArray(),
    collection("email_log").find({ applicationId: { $in: appIds }, label }, { ...opts, projection: { applicationId: 1, status: 1, error: 1, at: 1 } }).toArray(),
  ]);
  const delivery = new Map<string, ReminderDelivery>();
  const keep = (applicationId: string, next: ReminderDelivery) => { const current = delivery.get(applicationId); if (!current || next.queuedAt > current.queuedAt) delivery.set(applicationId, next); };
  const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "string" ? value : "";
  for (const row of loggedRows as Document[]) keep(String(row.applicationId), { status: row.status === "failed" ? "failed" : "sent", queuedAt: iso(row.at), at: iso(row.at), error: row.error ? String(row.error) : null });
  for (const row of queuedRows as Document[]) {
    const state = row.status === "sent" ? "sent" : row.status === "failed" ? "failed" : row.status === "superseded" ? "skipped" : row.attempts > 0 ? "retrying" : "queued";
    keep(String(row.payload?.applicationId), { status: state, queuedAt: iso(row.createdAt), at: iso(row.sentAt) || iso(row.createdAt), error: state === "failed" || state === "retrying" ? String(row.lastError || "") || null : null });
  }
  return delivery;
}
