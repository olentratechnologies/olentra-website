/**
 * Approvals for the assistant's actions, kept in the database so they survive restarts.
 *
 *   proposed ──approve──▶ approved ──▶ executed
 *      │                     └──────▶ failed     (the portal refused it)
 *      ├──reject──▶ rejected
 *      └──(decideBy passes)──▶ expired
 *
 * Every change of state is a conditional update, so a double click, two tabs or a retry can't move
 * an action twice. An action stuck in "approved" (the server stopped mid-run) is run again only
 * when the person retries, with the same idempotency key, so the portal returns the first result
 * instead of acting twice. This interface is what a workflow engine (Temporal) would implement
 * later, without changes to the assistant.
 */
export type ActionStatus = "proposed" | "approved" | "executed" | "failed" | "rejected" | "expired";
/** Whose card it is: a portal user on one application, or a staff member. */
export type Owner = { accountId: string; applicationId: string } | { accountId: string; staff: true };
export type ActionRecord = {
  _id: string;
  conversationId: string; turnId: string; accountId: string; applicationId: string | null; sessionVersion: number; test: boolean; stage: string;
  agent: { id: string; version: string }; model: string | null; promptHash: string | null; policyVersion: string; ruleId: string; effect: "approve" | "confirm";
  tool: string; toolVersion: string; method: string; title: string;
  params: Record<string, unknown>; context: Record<string, unknown>; preview: unknown;
  status: ActionStatus; edited: boolean; confirmed: boolean; attempts: number;
  proposedAt: Date; decideBy: Date; decidedAt?: Date | null; executedAt?: Date | null;
  /** While a run is under way: no second run starts before this time. */
  runUntil?: Date | null;
  outcome?: string | null; error?: string | null;
  /** When the record itself is deleted (retention). */
  keepUntil: Date;
  /** Budget month in IST, for the admin figures. */
  month: string;
};

export interface ApprovalStore {
  initialize(): Promise<void>;
  propose(record: ActionRecord): Promise<ActionRecord>;
  get(id: string, owner: Owner): Promise<ActionRecord | null>;
  /** proposed → approved, only while it can still be decided and still holds what `match` says. Null if it wasn't proposed or has passed its time. */
  approve(id: string, owner: Owner, change: { params: Record<string, unknown>; preview: unknown; edited: boolean; confirmed: boolean; at: Date; runUntil: Date }, match?: Record<string, unknown>): Promise<ActionRecord | null>;
  /** Claims the next run of an approved action (after an unknown result or a stopped run). False if a run is under way. */
  claimRun(id: string, at: Date, until: Date): Promise<boolean>;
  markExecuted(id: string, outcome: string, at: Date): Promise<void>;
  markFailed(id: string, error: string, at: Date): Promise<void>;
  /** A run whose result is unknown (the action stays approved, for the person to retry). */
  noteAttempt(id: string, error: string): Promise<void>;
  reject(id: string, owner: Owner, at: Date): Promise<ActionRecord | null>;
  expire(at: Date): Promise<number>;
  forConversation(conversationId: string): Promise<ActionRecord[]>;
  /** The person deleted their chats: drop everything that never ran. Executed actions stay as the record of what was done. */
  dropUnexecuted(accountId: string, conversationId?: string): Promise<number>;
  /** Keep records for actions that ran or may still be in flight, with chat details removed. */
  redactRetained(accountId: string, conversationId?: string): Promise<number>;
}

export function createApprovalStore(actions: any): ApprovalStore {
  const mine = (id: string, owner: Owner) => ({ _id: id, accountId: owner.accountId, ...("staff" in owner ? {} : { applicationId: owner.applicationId }) });
  return {
    async initialize() {
      await Promise.all([
        actions.createIndex({ conversationId: 1, proposedAt: 1 }),
        actions.createIndex({ accountId: 1, status: 1 }),
        actions.createIndex({ applicationId: 1 }),
        actions.createIndex({ status: 1, decideBy: 1 }),
        actions.createIndex({ keepUntil: 1 }, { expireAfterSeconds: 0 }),
      ]);
    },
    async propose(record) { await actions.insertOne(record); return record; },
    get: (id, owner) => actions.findOne(mine(id, owner)),
    async approve(id, owner, { params, preview, edited, confirmed, at, runUntil }, match = {}) {
      const done = await actions.updateOne({ ...match, ...mine(id, owner), status: "proposed", decideBy: { $gt: at } }, { $set: { status: "approved", params, preview, edited, confirmed, decidedAt: at, runUntil } });
      return done.matchedCount ? actions.findOne({ _id: id }) : null;
    },
    async claimRun(id, at, until) {
      const done = await actions.updateOne({ _id: id, status: "approved", $or: [{ runUntil: null }, { runUntil: { $exists: false } }, { runUntil: { $lte: at } }] }, { $set: { runUntil: until } });
      return done.matchedCount > 0;
    },
    async markExecuted(id, outcome, at) { await actions.updateOne({ _id: id, status: "approved" }, { $set: { status: "executed", outcome, executedAt: at, error: null }, $inc: { attempts: 1 } }); },
    async markFailed(id, error, at) { await actions.updateOne({ _id: id, status: "approved" }, { $set: { status: "failed", error, executedAt: at }, $inc: { attempts: 1 } }); },
    async noteAttempt(id, error) { await actions.updateOne({ _id: id, status: "approved" }, { $set: { error, runUntil: null }, $inc: { attempts: 1 } }); },
    async reject(id, owner, at) {
      const done = await actions.updateOne({ ...mine(id, owner), status: "proposed" }, { $set: { status: "rejected", decidedAt: at } });
      return done.matchedCount ? actions.findOne({ _id: id }) : null;
    },
    async expire(at) { return (await actions.updateMany({ status: "proposed", decideBy: { $lte: at } }, { $set: { status: "expired" } })).modifiedCount ?? 0; },
    async forConversation(conversationId) { return (await actions.find({ conversationId }).toArray()).sort((a: ActionRecord, b: ActionRecord) => +new Date(a.proposedAt) - +new Date(b.proposedAt)); },
    async dropUnexecuted(accountId, conversationId) { return (await actions.deleteMany({ accountId, ...(conversationId ? { conversationId } : {}), status: { $in: ["proposed", "rejected", "expired", "failed"] } })).deletedCount ?? 0; },
    async redactRetained(accountId, conversationId) {
      return (await actions.updateMany({ accountId, ...(conversationId ? { conversationId } : {}), status: { $in: ["approved", "executed"] } }, { $set: { params: {}, context: {}, preview: { fields: [], note: "Details removed when you deleted your chats." }, redactedAt: new Date() } })).modifiedCount ?? 0;
    },
  };
}
