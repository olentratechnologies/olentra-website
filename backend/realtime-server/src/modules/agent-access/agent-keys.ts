import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { digest, id, stringValue, token } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { isAdmin } from "../access/policy";
import { auditDecision, auditEvent } from "../audit/decision-audit";
import { roleStatus } from "../programs/programs.service";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

/**
 * Keys that let an AI agent (through the Olentra MCP server or any other client) reach the
 * private agent API for one internship program. Only the SHA-256 hash is stored; the key itself
 * is shown once, to the admin who created it. See docs/agent-portal-connection.md.
 */
export const AGENT_KEY_PATTERN = /^olk_[A-Za-z0-9_-]{43}$/;
export const AGENT_KEY_METHODS = new Set(["agentKey.list", "agentKey.create", "agentKey.revoke", "agentKey.setConnection"]);

export type AgentScope = "real" | "test";
export type AgentCaps = {
  /** Library projects in one submit call. */
  maxItemsPerCall: number;
  maxTasksPerItem: number;
  /** Library projects waiting for review at any one time. */
  maxPending: number;
  /** Library projects submitted in any 24 hours. */
  maxPerDay: number;
  /** The longest a library project may run. */
  maxDurationDays: number;
};
export const DEFAULT_AGENT_CAPS: AgentCaps = { maxItemsPerCall: 20, maxTasksPerItem: 20, maxPending: 50, maxPerDay: 100, maxDurationDays: 120 };

/** What the agent API knows about the caller: the program it acts for, never a person. */
export type AgentKey = {
  id: string; label: string; programIds: string[]; scope: AgentScope; caps: AgentCaps;
  /** The Paperclip program (project-request connection) this key belongs to; only it sees that program's requests. */
  connectionId?: string | null;
};

const LIST_LIMIT = 200, MAX_PROGRAMS = 10;

export function createAgentKeys({ collection, transact, now = () => new Date(), cacheMs = 30_000 }: {
  collection: (name: string) => Collection<Row>; transact: Tx; now?: () => Date; cacheMs?: number;
}) {
  const keys = collection("agent_keys"), programs = collection("programs"), accounts = collection("accounts"), audit = collection("staff_audit");
  const connections = collection("project_request_connections");
  /** Recent lookups by hash, found or not, so a flood of made-up keys doesn't reach the database each time. */
  const cache = new Map<string, { key: AgentKey | null; until: number }>();
  const touched = new Map<string, number>();

  async function initialize() {
    await Promise.all([
      keys.createIndex({ tokenHash: 1 }, { unique: true }),
      keys.createIndex({ createdAt: -1 }),
    ]);
  }

  // Only known limits are read, so limits stored by older versions are ignored.
  const caps = (row: Row): AgentCaps => Object.fromEntries(Object.entries(DEFAULT_AGENT_CAPS).map(([name, fallback]) => [name, Number.isInteger(row.caps?.[name]) && row.caps[name] > 0 ? row.caps[name] : fallback])) as AgentCaps;
  const asKey = (row: Row): AgentKey => ({ id: row._id, label: String(row.label || ""), programIds: (row.programIds || []).map(String), scope: row.scope === "test" ? "test" : "real", caps: caps(row), connectionId: typeof row.connectionId === "string" && row.connectionId ? row.connectionId : null });

  /** The key behind a bearer value, or null (wrong shape, unknown or revoked). */
  async function resolve(bearer: string): Promise<AgentKey | null> {
    if (!AGENT_KEY_PATTERN.test(bearer)) return null;
    const hash = digest(bearer), at = now().getTime();
    const hit = cache.get(hash);
    if (hit && hit.until > at) return hit.key;
    const row = await keys.findOne({ tokenHash: hash, revokedAt: { $exists: false } });
    const key = row ? asKey(row) : null;
    if (cache.size > 5000) cache.clear();
    cache.set(hash, { key, until: at + cacheMs });
    if (key && (touched.get(key.id) ?? 0) < at - 60_000) {
      touched.set(key.id, at);
      void keys.updateOne({ _id: key.id }, { $set: { lastUsedAt: new Date(at) } }).catch(() => undefined);
    }
    return key;
  }

  async function programRows(ids: string[]) {
    const rows = ids.length ? await programs.find({ _id: { $in: ids } }, { projection: { name: 1, status: 1 } }).toArray() : [];
    return new Map(rows.map(row => [row._id, { id: row._id, name: String(row.name || row._id), status: roleStatus(row) }]));
  }

  async function shapeAll(rows: Row[]) {
    const roles = await programRows([...new Set(rows.flatMap(row => row.programIds || []))]);
    const creatorIds = [...new Set(rows.map(row => row.createdBy).filter(Boolean))];
    const creators = new Map((creatorIds.length ? await accounts.find({ _id: { $in: creatorIds } }, { projection: { name: 1 } }).toArray() : []).map(row => [row._id, String(row.name || "")]));
    return rows.map(row => ({
      id: row._id, label: row.label, scope: row.scope === "test" ? "test" : "real", caps: caps(row), connectionId: row.connectionId ?? null,
      programs: (row.programIds || []).map((programId: string) => roles.get(programId) ?? { id: programId, name: programId, status: "archived" }),
      tokenHint: row.tokenHint, createdBy: row.createdBy, createdByName: creators.get(row.createdBy) || "", createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt ?? null, revokedAt: row.revokedAt ?? null, status: row.revokedAt ? "revoked" : "active",
    }));
  }

  /** A Paperclip program that exists and covers every role of the key, or a refusal. */
  async function connectionFor(connectionId: string, programIds: string[]) {
    const row = await connections.findOne({ _id: connectionId }, { projection: { label: 1, programIds: 1 } });
    if (!row) throw new DomainError("INVALID_REQUEST", "Choose a Paperclip program from Project library → Categories.");
    if (!programIds.every(programId => (row.programIds || []).includes(programId))) throw new DomainError("INVALID_REQUEST", `${row.label} doesn't write projects for every role of this key.`);
    return row;
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    // Checked here, not only in the staff policy: that policy only runs for staff callers.
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an internship admin can manage agent keys.");
    if (method === "agentKey.list") {
      const rows = await keys.find({}).sort({ createdAt: -1 }).limit(LIST_LIMIT).toArray();
      return { items: await shapeAll(rows) };
    }
    if (method === "agentKey.create") {
      const label = stringValue(params.label).replace(/\s+/g, " ");
      if (label.length < 3 || label.length > 80) throw new DomainError("INVALID_REQUEST", "Name the key in 3 to 80 characters, for example \"Software Engineer program · Paperclip\".");
      const programIds = Array.isArray(params.programIds) ? [...new Set(params.programIds.map(stringValue).filter(Boolean))] as string[] : [];
      if (!programIds.length || programIds.length > MAX_PROGRAMS) throw new DomainError("INVALID_REQUEST", `Choose 1 to ${MAX_PROGRAMS} internship roles for this key.`);
      const roles = await programRows(programIds);
      if (programIds.some(programId => !roles.has(programId) || roles.get(programId)!.status === "archived")) throw new DomainError("INVALID_REQUEST", "Choose internship roles that exist and aren't archived.");
      const scope: AgentScope = params.scope === "test" ? "test" : params.scope === "real" ? "real" : (() => { throw new DomainError("INVALID_REQUEST", "Choose whether the key works with test accounts or real interns."); })();
      const connectionId = stringValue(params.connectionId) || null;
      if (connectionId) await connectionFor(connectionId, programIds);
      // The key is made before the transaction and never stored: only its hash is, and the
      // saved request result (kept a week for safe retries) holds only the key's ID.
      const secret = `olk_${token()}`;
      const { keyId } = await transact(key, actor, { method, params: { label, programIds, scope, connectionId } }, async session => {
        const row: Row = { _id: id("AGK"), label, programIds, scope, ...(connectionId ? { connectionId } : {}), caps: DEFAULT_AGENT_CAPS, tokenHash: digest(secret), tokenHint: secret.slice(-4), createdBy: actor!.id, createdAt: now() };
        await keys.insertOne(row, { session });
        await auditDecision(audit, session, actor, "agentKey.created", row._id, { label, programIds, scope });
        return { keyId: row._id };
      });
      const row = await keys.findOne({ _id: keyId });
      if (!row) throw new DomainError("NOT_FOUND", "The key could not be found. Create it again.");
      const [shaped] = await shapeAll([row]);
      // A retried request returns the key made the first time; its secret can't be shown again.
      return row.tokenHash === digest(secret) ? { key: shaped, secret } : { key: shaped, secret: null };
    }
    if (method === "agentKey.revoke") {
      const keyId = stringValue(params.id);
      if (!keyId) throw new DomainError("INVALID_REQUEST", "Choose a key to revoke.");
      const result = await transact(key, actor, { method, params: { id: keyId } }, async session => {
        const row = await keys.findOne({ _id: keyId }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "That key no longer exists.");
        if (row.revokedAt) return { id: keyId, revoked: true };
        await keys.updateOne({ _id: keyId }, { $set: { revokedAt: now(), revokedBy: actor!.id } }, { session });
        await auditDecision(audit, session, actor, "agentKey.revoked", keyId, { label: row.label });
        return { id: keyId, revoked: true };
      });
      cache.clear();
      return result;
    }
    if (method === "agentKey.setConnection") {
      const keyId = stringValue(params.id), connectionId = stringValue(params.connectionId) || null;
      const row = keyId ? await keys.findOne({ _id: keyId }) : null;
      if (!row || row.revokedAt) throw new DomainError("NOT_FOUND", "That key no longer exists or is revoked.");
      if (connectionId) await connectionFor(connectionId, (row.programIds || []).map(String));
      await keys.updateOne({ _id: keyId }, connectionId ? { $set: { connectionId } } : { $unset: { connectionId: "" } });
      await auditEvent(audit, actor, "agentKey.linked", keyId, { label: row.label, connectionId });
      cache.clear();
      const [shaped] = await shapeAll([{ ...row, connectionId: connectionId ?? undefined }]);
      return { key: shaped };
    }
    throw new DomainError("NOT_IMPLEMENTED", "This agent key action is not available.");
  }

  return { initialize, resolve, execute, supports: (method: string) => AGENT_KEY_METHODS.has(method) };
}
export type AgentKeys = ReturnType<typeof createAgentKeys>;
