import { failedAssignmentIds, failurePrefix } from "./assignment-failures";
import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { TransientAiError } from "./groq";
import { aiBackoff, AI_MAX_ATTEMPTS } from "./ai-review.service";
import { ASSIGNMENT_PROMPT_VERSION, type AssignmentOutcome, type SubmissionContext } from "./assignment-review";
import { overlap } from "./assignment-evidence";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

const LEASE_MS = 10 * 60_000;
const RATE_LIMIT_WAIT_MS = 65_000;
/** More than this share of identical source files with another hand-in is flagged as a likely copy. */
export const COPY_THRESHOLD = 0.6;
/** Fields the submissions list reads; never shown to the applicant. */
export const ASSIGNMENT_AI_FIELDS = ["aiScore", "aiReadiness", "aiReviewStatus", "aiReviewedOn"] as const;

export type AssignmentWorkerDeps = {
  analyze: (context: SubmissionContext, progress: (step: string) => Promise<void>) => Promise<AssignmentOutcome>;
  onManual?: (instanceId: string, reason: string) => void;
};

/**
 * AI scoring of public-assignment hand-ins: one row per hand-in in `assignment_ai_reviews`, keyed by the
 * applicant's assignment copy. Queued in the same transaction as the hand-in; a newer hand-in re-queues it
 * and the older result is dropped. One server runs the worker (leased job). The AI only suggests scores:
 * the reviewer still scores every criterion and makes the decision.
 */
export function createAssignmentAi({ collection, transact, now = Date.now }: { collection: (name: string) => Collection<Row>; transact: Tx; now?: () => number }) {
  const queue = collection("assignment_ai_reviews"), instances = collection("applicant_assignments"), events = collection("events");
  const methods = new Set(["publicAssignment.aiReview", "publicAssignment.aiRerun", "publicAssignment.aiBackfill", "publicAssignment.aiQueue"]);
  let pausedUntil = 0;

  async function initialize() {
    await Promise.all([
      queue.createIndex({ status: 1, nextAttemptAt: 1 }),
      queue.createIndex({ assignmentId: 1, status: 1 }),
      instances.createIndex({ aiScore: -1 }),
    ]);
  }

  /** Queues (or re-queues) the scoring of a hand-in's current version. */
  async function enqueue(row: { _id: string; assignmentId?: unknown; applicationId?: unknown; submission?: { version?: unknown } | null }, session?: ClientSession) {
    const at = new Date(now()), options = session ? { session } : {};
    const version = Number(row.submission?.version || 1);
    await queue.updateOne(
      { _id: row._id },
      { $set: { assignmentId: String(row.assignmentId || ""), applicationId: String(row.applicationId || ""), version, status: "queued", attempts: 0, nextAttemptAt: at, leaseUntil: null, queuedAt: at }, $unset: { leaseId: "", error: "" } },
      { ...options, upsert: true },
    );
    await instances.updateOne({ _id: row._id }, { $set: { aiReviewStatus: "pending" }, $unset: { aiScore: "", aiReadiness: "", aiReviewedOn: "" } }, options);
  }

  /** Adds a likely-copy concern when most of this hand-in's source files match another scored hand-in. */
  async function copyCheck(row: Row, outcome: AssignmentOutcome): Promise<AssignmentOutcome> {
    if (!outcome.fingerprints.length) return outcome;
    const others = await queue.find({ _id: { $ne: row._id }, assignmentId: row.assignmentId, status: { $in: ["done", "manual"] }, "outcome.fingerprints.0": { $exists: true } }, { projection: { applicationId: 1, "outcome.fingerprints": 1 } }).limit(2000).toArray();
    let best: { applicationId: string; share: number } | null = null;
    for (const other of others) {
      const share = overlap(outcome.fingerprints, other.outcome.fingerprints);
      if (share > COPY_THRESHOLD && (!best || share > best.share)) best = { applicationId: String(other.applicationId), share };
    }
    if (!best) return outcome;
    const person = await collection("applications").findOne({ _id: best.applicationId }, { projection: { name: 1 } });
    const name = String(person?.name || "another applicant");
    const percent = Math.round(best.share * 100);
    const concern = `${percent}% of the source files are identical to ${name}'s hand-in. Check for copied work.`;
    return {
      ...outcome,
      copyOf: { applicationId: best.applicationId, name, percent },
      result: outcome.result ? { ...outcome.result, concerns: [concern, ...outcome.result.concerns].slice(0, 6) } : outcome.result,
    };
  }

  async function finish(row: Row, leaseId: string, outcome: AssignmentOutcome) {
    const at = new Date(now());
    const checked = await copyCheck(row, outcome);
    const fenced = await queue.updateOne(
      { _id: row._id, leaseId, version: row.version },
      { $set: { status: checked.status, outcome: checked, completedAt: at, leaseUntil: null }, $unset: { leaseId: "", error: "", step: "" } },
    );
    // A newer hand-in (or a re-run) was queued while this one was working: drop this result.
    if (!fenced.modifiedCount) return;
    await instances.updateOne({ _id: row._id }, {
      $set: { aiReviewStatus: checked.status, aiReadiness: checked.readiness, aiReviewedOn: at.toISOString(), ...(checked.score === null ? {} : { aiScore: checked.score }) },
      ...(checked.score === null ? { $unset: { aiScore: "" } } : {}),
    });
    await events.insertOne({ _id: `EVT-${randomUUID()}`, type: "publicAssignment.aiReviewed", applicationIds: [String(row.applicationId || "")], createdAt: at });
  }

  const manualOutcome = (reason: string): AssignmentOutcome => ({ status: "manual", readiness: "Needs manual review", score: null, reason, result: null, suggestions: {}, facts: { repo: { ok: false, reason }, site: null, video: false, notChecked: [] }, fingerprints: [], model: "", promptVersion: ASSIGNMENT_PROMPT_VERSION });

  /** Scores up to `limit` due hand-ins. */
  async function process(deps: AssignmentWorkerDeps, limit = 1) {
    if (now() < pausedUntil) return 0;
    let handled = 0;
    while (handled < limit) {
      const at = new Date(now()), leaseId = randomUUID();
      const row = await queue.findOneAndUpdate(
        { status: "queued", nextAttemptAt: { $lte: at }, $or: [{ leaseUntil: null }, { leaseUntil: { $lt: at } }] },
        { $set: { leaseId, leaseUntil: new Date(at.getTime() + LEASE_MS), step: "Starting", startedAt: at } },
        { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
      );
      if (!row) break;
      handled++;
      const release = (update: Document) => queue.updateOne({ _id: row._id, leaseId }, { ...update, $set: { ...(update.$set || {}), leaseUntil: null }, $unset: { leaseId: "", step: "" } });
      const progress = async (step: string) => { await queue.updateOne({ _id: row._id, leaseId }, { $set: { step: step.slice(0, 80) } }); };
      const copy = await instances.findOne({ _id: row._id });
      if (!copy) { await queue.deleteOne({ _id: row._id, leaseId }); continue; }
      if (!copy.submission?.submittedAt) { await finish(row, leaseId, manualOutcome("Nothing has been handed in yet.")); continue; }
      try {
        const outcome = await deps.analyze({
          title: String(copy.title || "Assignment"), brief: String(copy.brief || ""),
          criteria: Array.isArray(copy.criteria) ? copy.criteria.map((item: any) => ({ id: String(item.id), label: String(item.label || item.id) })) : [],
          deliverables: Array.isArray(copy.deliverables) ? copy.deliverables.map((item: any) => ({ id: String(item.id), label: String(item.label || item.id), type: String(item.type || "link") })) : [],
          submission: copy.submission, late: copy.submission.late === true,
        }, progress);
        await finish(row, leaseId, outcome);
        if (outcome.status === "manual") deps.onManual?.(row._id, outcome.reason);
      } catch (error) {
        if (error instanceof TransientAiError && error.rateLimited) {
          // A hand-in's request uses most of a minute's token budget, so wait for the whole budget to refill
          // (Groq's retry-after only says when *some* tokens are free, and a retry then fails again).
          pausedUntil = now() + Math.max(RATE_LIMIT_WAIT_MS, error.retryAfterMs ?? 0);
          await release({ $set: { error: "Waiting for Groq's rate limit.", nextAttemptAt: new Date(pausedUntil) } });
          break;
        }
        const attempts = Number(row.attempts || 0) + 1;
        const message = String((error as Error)?.message || error).slice(0, 300);
        if (attempts >= AI_MAX_ATTEMPTS || !(error instanceof TransientAiError)) {
          await finish(row, leaseId, manualOutcome(`${failurePrefix}${message}`));
          deps.onManual?.(row._id, message);
        } else {
          await release({ $set: { attempts, error: message, nextAttemptAt: new Date(now() + Math.max(aiBackoff(attempts), error.retryAfterMs || 0)) } });
        }
        if (error instanceof TransientAiError) break;
      }
    }
    return handled;
  }

  /** Queues every hand-in that has no AI score yet (for the one-off "Score all"). */
  async function backfill(scopeFilter: Document = {}) {
    const rows = await instances.find({ "submission.submittedAt": { $exists: true }, aiReviewStatus: { $exists: false }, ...scopeFilter }, { projection: { assignmentId: 1, applicationId: 1, "submission.version": 1 } }).limit(5000).toArray();
    for (const row of rows) await enqueue(row);
    return rows.length;
  }

  async function queueStatus() {
    const at = new Date(now());
    const [queued, working, done, manual, lease] = await Promise.all([
      queue.countDocuments({ status: "queued" }),
      queue.find({ status: "queued", leaseUntil: { $gt: at } }, { projection: { step: 1, applicationId: 1 } }).limit(3).toArray(),
      queue.countDocuments({ status: "done" }),
      queue.countDocuments({ status: "manual" }),
      collection("job_leases").findOne({ _id: "ai-assignment-review" }),
    ]);
    const waiting = await queue.countDocuments({ status: "queued", error: "Waiting for Groq's rate limit.", nextAttemptAt: { $gt: at } });
    return {
      worker: !(lease?.until instanceof Date && lease.until > at) ? "off" : working.length ? "working" : !queued ? "idle" : waiting ? "rate-limited" : "running",
      queued, done, manual, processing: working.map(row => ({ applicationId: String(row.applicationId || ""), step: String(row.step || "Working") })), checkedAt: at.toISOString(),
    };
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Staff access is required.");
    const id = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 120) : "");
    if (method === "publicAssignment.aiReview") {
      const instanceId = id(params.id);
      if (!instanceId) throw new DomainError("INVALID_REQUEST", "Choose a hand-in.");
      const row = await queue.findOne({ _id: instanceId });
      if (!row) return { status: "none" };
      const { fingerprints: _fingerprints, ...outcome } = (row.outcome || {}) as AssignmentOutcome;
      return {
        status: row.status === "queued" ? "pending" : row.status, step: row.status === "queued" ? String(row.step || "") : "", attempts: row.attempts || 0,
        error: row.status === "queued" ? String(row.error || "") : "",
        queuedAt: row.queuedAt instanceof Date ? row.queuedAt.toISOString() : null, completedAt: row.completedAt instanceof Date ? row.completedAt.toISOString() : null,
        outcome: row.status === "queued" ? null : row.outcome ? outcome : null,
      };
    }
    if (method === "publicAssignment.aiQueue") return queueStatus();
    // Admin only (not in the staff permission map): score every hand-in that has no score yet.
    if (method === "publicAssignment.aiBackfill") return { queued: await backfill(params.testMode === true ? { test: true } : { test: { $ne: true } }) };
    // publicAssignment.aiRerun
    const ids = (Array.isArray(params.ids) ? params.ids : [params.id]).map(id).filter(Boolean);
    if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length) throw new DomainError("INVALID_REQUEST", "Choose up to 100 hand-ins.");
    return transact(key, actor, { method, params }, async session => {
      const eligible = params.failedOnly === true ? [...await failedAssignmentIds(queue, ids, session)] : ids;
      const rows = await instances.find({ _id: { $in: eligible }, "submission.submittedAt": { $exists: true } }, { session, projection: { assignmentId: 1, applicationId: 1, "submission.version": 1 } }).toArray();
      for (const row of rows) await enqueue(row, session);
      return { queued: rows.length, skipped: ids.length - rows.length };
    });
  }

  const clearRateLimitPause = () => { pausedUntil = 0; };
  return { initialize, enqueue, process, backfill, clearRateLimitPause, supports: (method: string) => methods.has(method), execute };
}
export type AssignmentAi = ReturnType<typeof createAssignmentAi>;
