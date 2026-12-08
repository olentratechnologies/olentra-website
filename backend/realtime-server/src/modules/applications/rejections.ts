import { applicationScope, dataScope, type DataScope } from "../../shared/test-scope";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { batchParam } from "../programs/batches";

/**
 * "Reject unprocessed applications": everyone still at Applied or Under Review, plus anyone already
 * rejected who never got the rejection email (rejected while Settings → Rejection emails was off,
 * or the email failed). Rejecting goes through the normal application.update, so history, audit,
 * portal notice and version checks are the same as a single rejection.
 */
export const UNPROCESSED_STATUSES = ["Applied", "Under Review"];
/** The email log names entries after the automated email. */
const REJECTION_LABEL = "Application not selected";
/** One request handles this many; the dashboard sends bigger selections in chunks. */
export const MAX_REJECTIONS_PER_REQUEST = 100;
const MAX_LISTED = 10_000;

type Delivery = { status: "queued" | "retrying" | "sent" | "failed" | "skipped"; at: string; error: string | null };
type Row = Document & { _id: string };
export type RejectionItem = { applicationId: string; name: string; email: string; scheduleId: string; batch: string; program: string; status: string; appliedOn: string | null; group: "unprocessed" | "no-email"; blocked: string | null; delivery: Delivery | null };

export function createRejections({ collection, transact, enqueue, update }: {
  collection: (name: string) => Collection<Row>;
  transact: <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
  enqueue: (payload: Record<string, string>, session: ClientSession) => Promise<unknown>;
  /** Runs application.update for one application. */
  update: (params: Record<string, unknown>, actor: Principal, key: string) => Promise<unknown>;
}) {
  const applications = collection("applications");
  const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "string" ? value : "";

  /** The latest rejection email for each application: the queue keeps a week, the email log keeps results. */
  async function deliveries(ids: string[], session?: ClientSession) {
    const opts = session ? { session } : {};
    const [queued, logged] = await Promise.all([
      collection("outbox").find({ type: "applicantStatus", "payload.status": "rejected", "payload.applicationId": { $in: ids } }, { ...opts, projection: { payload: 1, status: 1, attempts: 1, lastError: 1, createdAt: 1, sentAt: 1 } }).toArray(),
      collection("email_log").find({ applicationId: { $in: ids }, label: REJECTION_LABEL }, { ...opts, projection: { applicationId: 1, status: 1, error: 1, at: 1 } }).toArray(),
    ]);
    const latest = new Map<string, Delivery & { queuedAt: string }>();
    const keep = (id: string, next: Delivery & { queuedAt: string }) => { const current = latest.get(id); if (!current || next.queuedAt > current.queuedAt) latest.set(id, next); };
    for (const row of logged) keep(String(row.applicationId), { status: row.status === "failed" ? "failed" : "sent", queuedAt: iso(row.at), at: iso(row.at), error: row.error ? String(row.error) : null });
    for (const row of queued) {
      const status = row.status === "sent" ? "sent" : row.status === "failed" ? "failed" : row.status === "superseded" ? "skipped" : row.attempts > 0 ? "retrying" : "queued";
      keep(String(row.payload?.applicationId), { status, queuedAt: iso(row.createdAt), at: iso(row.sentAt) || iso(row.createdAt), error: status === "failed" || status === "retrying" ? String(row.lastError || "") || null : null });
    }
    // A sent email wins over a later skipped one (e.g. a second rejection while the switch was off).
    const everSent = new Set([...logged.filter(row => row.status !== "failed").map(row => String(row.applicationId)), ...queued.filter(row => row.status === "sent").map(row => String(row.payload?.applicationId))]);
    return { latest, everSent };
  }

  async function list(params: { schedule?: unknown; batch?: unknown; ids?: string[]; scope?: DataScope }, session?: ClientSession) {
    const opts = session ? { session } : {};
    const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null;
    // Nobody here has joined, so their batch is the one they applied in.
    const batch = batchParam(params.batch);
    const rows = await applications.find(
      // Real applications normally; test accounts only in Test mode.
      { status: { $in: [...UNPROCESSED_STATUSES, "Rejected"] }, ...applicationScope(params.scope || "real"), ...(schedule ? { schedule } : {}), ...(batch ? { batch } : {}), ...(params.ids ? { _id: { $in: params.ids } } : {}) },
      { ...opts, projection: { name: 1, email: 1, schedule: 1, status: 1, appliedOn: 1, version: 1, program: 1, batch: 1 } },
    ).sort({ appliedOn: 1 }).limit(MAX_LISTED).toArray();
    const allIds = rows.map(row => String(row._id));
    const { latest, everSent } = await deliveries(allIds, session);
    return rows.flatMap((row): RejectionItem[] => {
      const applicationId = String(row._id), delivery = latest.get(applicationId) ?? null;
      if (!row.email) return [];
      if (row.status === "Rejected") {
        // Already told: nothing to do.
        if (everSent.has(applicationId)) return [];
        const inFlight = delivery?.status === "queued" || delivery?.status === "retrying";
        return [{ applicationId, name: String(row.name || ""), email: String(row.email), scheduleId: String(row.schedule || ""), batch: String(row.batch || ""), program: String(row.program || ""), status: "Rejected", appliedOn: iso(row.appliedOn) || null, group: "no-email", blocked: inFlight ? "The rejection email is already on its way." : null, delivery }];
      }
      return [{ applicationId, name: String(row.name || ""), email: String(row.email), scheduleId: String(row.schedule || ""), batch: String(row.batch || ""), program: String(row.program || ""), status: String(row.status), appliedOn: iso(row.appliedOn) || null, group: "unprocessed", blocked: null, delivery }];
    });
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    if (!actor || !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to reject applications in bulk.");
    if (method === "application.unprocessed") {
      const items = await list({ schedule: params.schedule, batch: params.batch, scope: dataScope(params, actor) });
      return { count: items.length, unprocessed: items.filter(item => item.group === "unprocessed").length, noEmail: items.filter(item => item.group === "no-email").length, items };
    }
    // application.rejectMany
    const ids = Array.isArray(params.applicationIds) ? [...new Set(params.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : [];
    if (!ids.length || ids.length > MAX_REJECTIONS_PER_REQUEST || key.length > 100) throw new DomainError("INVALID_REQUEST", `Choose up to ${MAX_REJECTIONS_PER_REQUEST} applications.`);
    const sendEmail = params.sendEmail !== false;
    // Chosen by ID in any schedule (as before), but never outside the page's batch.
    const items = new Map<string, RejectionItem>((await list({ ids, batch: params.batch, scope: dataScope(params, actor) })).map(item => [item.applicationId, item]));
    const versions = new Map((await applications.find({ _id: { $in: ids } }, { projection: { version: 1 } }).toArray()).map(row => [String(row._id), Number(row.version)]));
    const rejected: string[] = [], emailed: string[] = [], skipped: { applicationId: string; reason: string }[] = [];
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const index = next++, applicationId = ids[index]!, item = items.get(applicationId);
        if (!item) { skipped.push({ applicationId, reason: "Already decided, or already told by email." }); continue; }
        if (item.blocked) { skipped.push({ applicationId, reason: item.blocked }); continue; }
        try {
          if (item.group === "unprocessed") {
            await update({ id: applicationId, status: "Rejected", expectedVersion: versions.get(applicationId), sendRejectionEmail: sendEmail }, actor, `${key}-${index}`);
            rejected.push(applicationId);
            if (sendEmail) emailed.push(applicationId);
          } else if (sendEmail) {
            // Rejected earlier without an email: just send it now.
            await transact(`${key}-${index}`, actor, { method: "application.rejectionEmail", applicationId }, async session => {
              const current = await applications.findOne({ _id: applicationId, status: "Rejected" }, { session, projection: { _id: 1 } });
              if (!current) throw new DomainError("CONFLICT", "This application is no longer rejected.");
              await enqueue({ applicationId, status: "rejected", force: "1" }, session);
              await auditDecision(collection("staff_audit"), session, actor, "application.rejectionEmailSent", applicationId);
            });
            emailed.push(applicationId);
          } else skipped.push({ applicationId, reason: "Already rejected; turn on the email to tell them." });
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          skipped.push({ applicationId, reason: error.message });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
    return { rejected: rejected.length, emailed: emailed.length, skipped };
  }

  return { supports: (method: string) => method === "application.unprocessed" || method === "application.rejectMany", execute };
}
