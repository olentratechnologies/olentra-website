import { randomUUID } from "node:crypto";
import type { ClientSession, Collection } from "mongodb";

/**
 * Transactional email outbox. A command writes a row inside its transaction,
 * so a rolled-back or retried transaction never sends mail. A worker sends
 * committed rows afterwards and retries failures with backoff. Each row is
 * claimed with a short lease, so several server instances can run the worker
 * and still send every email once.
 */
export type OutboxType = "applicationConfirmation" | "magicLink" | "applicantStatus" | "notice" | "taskReminder" | "taskAssigned" | "interview" | "interviewReminder" | "customEmail" | "standupInvite" | "staffInvite";
export type OutboxRow = {
  _id: string;
  type: OutboxType;
  payload: Record<string, string>;
  status: "pending" | "sent" | "failed" | "superseded";
  attempts: number;
  nextAttemptAt: Date;
  leaseUntil?: Date | null;
  lastError?: string;
  createdAt: Date;
  sentAt?: Date;
  /** Sent and failed rows are removed by a TTL index after a week. */
  expiresAt?: Date;
};

export const OUTBOX_MAX_ATTEMPTS = 6;
const LEASE_MS = 60_000;
const WEEK_MS = 7 * 86_400_000;
/** 30 s, 1 min, 2 min, 4 min, 8 min between attempts. */
export const outboxBackoff = (attempts: number) => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);

/** A delivery error caused by configuration or invalid input that retrying cannot fix. */
export class PermanentOutboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentOutboxError";
  }
}

export function createOutbox(rows: Collection<OutboxRow>, now: () => number = Date.now) {
  return {
    async initialize() {
      await Promise.all([
        rows.createIndex({ status: 1, nextAttemptAt: 1 }),
        rows.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        // The dashboard's live "Sending emails" bar reads recent rows by time.
        rows.createIndex({ createdAt: 1 }),
      ]);
    },
    /** `delayMs` holds the email back that long before it is first sent. */
    async enqueue(type: OutboxType, payload: Record<string, string>, session?: ClientSession, delayMs = 0) {
      const at = new Date(now());
      await rows.insertOne({ _id: `MAIL-${randomUUID()}`, type, payload, status: "pending", attempts: 0, nextAttemptAt: new Date(at.getTime() + delayMs), leaseUntil: null, createdAt: at }, session ? { session } : undefined);
    },
    async enqueueMany(items: { type: OutboxType; payload: Record<string, string> }[], session?: ClientSession) {
      if (!items.length) return;
      const at = new Date(now());
      await rows.insertMany(items.map(({ type, payload }) => ({ _id: `MAIL-${randomUUID()}`, type, payload, status: "pending" as const, attempts: 0, nextAttemptAt: at, leaseUntil: null, createdAt: at })), session ? { session } : undefined);
    },
    /** Sends up to `limit` due rows through `send`, which must throw when delivery fails. */
    /**
     * `onSettled` hears each row's final outcome once: sent, superseded (the
     * sender chose not to send it) or failed (no more retries). It never
     * affects delivery; its own errors are swallowed.
     */
    async process(send: (row: OutboxRow) => Promise<void | {suppressed:boolean}>, limit = 20, onSettled?: (row: OutboxRow, outcome: "sent" | "superseded" | "failed", error?: string) => Promise<unknown>) {
      const settle = async (row: OutboxRow, outcome: "sent" | "superseded" | "failed", error?: string) => { try { await onSettled?.(row, outcome, error); } catch { /* logging must not affect delivery */ } };
      let handled = 0;
      while (handled < limit) {
        const at = new Date(now());
        const row = await rows.findOneAndUpdate(
          { status: "pending", nextAttemptAt: { $lte: at }, $or: [{ leaseUntil: null }, { leaseUntil: { $lt: at } }] },
          { $set: { leaseUntil: new Date(at.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
          { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
        );
        if (!row) break;
        handled++;
        try {
          const delivery=await send(row);
          await rows.updateOne({ _id: row._id, leaseUntil: row.leaseUntil }, { $set: { status: delivery?.suppressed ? "superseded" : "sent", sentAt: new Date(now()), leaseUntil: null, expiresAt: new Date(now() + WEEK_MS) } });
          await settle(row, delivery?.suppressed ? "superseded" : "sent");
        } catch (error) {
          const lastError = String((error as Error)?.message || error).slice(0, 300);
          const failed = error instanceof PermanentOutboxError || row.attempts >= OUTBOX_MAX_ATTEMPTS;
          await rows.updateOne({ _id: row._id, leaseUntil: row.leaseUntil }, {
            $set: failed
              ? { status: "failed", leaseUntil: null, lastError, expiresAt: new Date(now() + WEEK_MS) }
              : { leaseUntil: null, lastError, nextAttemptAt: new Date(now() + outboxBackoff(row.attempts)) },
          });
          if (failed) await settle(row, "failed", lastError);
        }
      }
      return handled;
    },
  };
}
export type Outbox = ReturnType<typeof createOutbox>;

/** How long stopping a job waits for a run in progress before giving up on handing its lease back. */
export const STOP_WAIT_MS = 5000;

/**
 * Runs `task` every `intervalMs` on at most one server instance at a time,
 * using a lease row per job name. Returns a stop function that, once any run in
 * progress has finished, hands the lease back so the next server process (after a
 * restart or deploy) runs the job straight away instead of waiting for the lease to
 * expire. A run still going after `stopWaitMs` keeps its lease, so no other
 * instance starts the same job while it might still be working.
 */
export function runLeasedJob(leases: Collection<{ _id: string; until: Date; owner: string }>, name: string, intervalMs: number, task: () => Promise<unknown>, onError: (error: unknown) => void, now: () => number = Date.now, stopWaitMs = STOP_WAIT_MS) {
  const owner = randomUUID();
  let stopped = false;
  let current: Promise<void> | null = null;
  const run = async () => {
    try {
      const at = new Date(now());
      try {
        await leases.updateOne(
          { _id: name, $or: [{ until: { $lt: at } }, { owner }] },
          { $set: { until: new Date(at.getTime() + intervalMs * 3), owner } },
          { upsert: true },
        );
      } catch (error: any) {
        if (error?.code === 11000) return; // another instance holds the lease
        throw error;
      }
      await task();
    } catch (error) { onError(error); }
  };
  const tick = () => {
    if (stopped || current) return;
    current = run().finally(() => { current = null; });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    const busy = current;
    if (busy) {
      let wait: ReturnType<typeof setTimeout> | undefined;
      const finished = await Promise.race([busy.then(() => true), new Promise<boolean>(resolve => { wait = setTimeout(() => resolve(false), stopWaitMs); })]);
      clearTimeout(wait);
      if (!finished) return;
    }
    // Only a lease this process holds is handed back; an expired date lets anyone take it at once.
    await leases.updateOne({ _id: name, owner }, { $set: { until: new Date(0) } }).catch(() => {});
  };
}
