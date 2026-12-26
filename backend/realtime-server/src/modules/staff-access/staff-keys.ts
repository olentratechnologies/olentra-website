import type { ClientSession, Collection, Document, Filter, MongoClient } from "mongodb";
import { DomainError } from "../../shared/errors";
import { digest, emailValue, id, stringValue, token } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { isAdmin } from "../access/policy";

type Row = Document & { _id: string };

/**
 * Keys that let an AI tool read the internship portal as one staff member, through the staff API
 * (`/staff/v1`). An operator may let a key prepare changes too; each one then waits until that person
 * approves it in the dashboard (changes.ts). A key carries no rights of its own: every request looks the staff member
 * up again and applies their current role. Only the SHA-256 hash is stored; the key itself is shown
 * once, to the operator who created it. The `osk_` prefix keeps these apart from `olk_` agent keys.
 */
export const STAFF_KEY_PATTERN = /^osk_[A-Za-z0-9_-]{43}$/;
export type StaffKeyScope = "real" | "test";

/** What the staff API knows about the caller's key. Never the secret or its hash. */
export type StaffKey = {
  /** "STK-<uuid>". */
  id: string;
  accountId: string;
  label: string;
  scope: StaffKeyScope;
  /** False when the tool may also prepare changes. No key can approve one. */
  readOnly: boolean;
  expiresAt: Date | null;
  /** The last 4 characters of the secret, so a person can tell their keys apart. */
  tokenHint: string;
};

/** A key as the operator CLI lists it. */
export type PublicStaffKey = StaffKey & {
  accountName: string;
  staffRole: string | null;
  createdBy: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  status: "active" | "revoked" | "expired";
};

/** The three things taken from the domain (structural, so tests can pass fakes). */
export type StaffKeyDomain = {
  /** `domain.collection`: adds the "intern_" prefix. */
  collection: (name: string) => Collection<any>;
  /** `domain.client`: for the operator's own transaction. */
  client: MongoClient;
  /** `domain.account`: the person as they are right now, or null. */
  account: (userId: string) => Promise<Principal | null>;
};

export type StaffKeys = {
  /**
   * Shape check, hash, short cache of unknown keys, then one read on the unique tokenHash index.
   * Null when the value is malformed, unknown, revoked or expired. A working key is never cached.
   * Never creates the collection or an index. Stamps lastUsedAt at most once a minute, without waiting.
   * Throws RATE_LIMITED instead of reading when too many values that never worked here were looked up this minute.
   */
  resolve(bearer: string): Promise<StaffKey | null>;
  /** For the operator CLI only. Never reachable from the staff API. */
  operator: {
    issue(input: { email: string; label: string; scope: StaffKeyScope; expiresInDays?: number; prepareChanges?: boolean }): Promise<{ key: PublicStaffKey; secret: string }>;
    list(input?: { email?: string }): Promise<PublicStaffKey[]>;
    revoke(input: { id: string }): Promise<PublicStaffKey>;
  };
};

/** The operator's rules in one place; the CLI's help text and plan read them from here. */
export const STAFF_KEY_LIMITS = { labelMin: 3, labelMax: 80, defaultDays: 30, maxDays: 365, activePerAccount: 5, listMax: 200 } as const;

/**
 * What to tell the operator about the folder a key file went into, or null when nobody else can get
 * into that folder. The CLI makes a new folder private but leaves an existing one as it is (it may
 * be the home folder), so it says when others can see the file is there or put another in its place.
 * `mode` is the folder's mode as `stat` gives it.
 */
export function keyFolderWarning(folder: string, mode: number): string | null {
  const others = mode & 0o077;
  if (!others) return null;
  return `Other users on this machine can ${others & 0o022 ? "change what is in" : "look into"} the folder ${folder} (mode ${(mode & 0o777).toString(8).padStart(3, "0")}). The key file itself can be read only by you. If nobody else needs that folder, close it too: chmod 700 ${folder}`;
}

const MINUTE = 60_000, DAY = 86_400_000, MAX_REMEMBERED_MISSES = 5000, MAX_REMEMBERED_KEYS = 1000;
/** The CLI has no staff member behind it, so it signs its rows the way scripts/admin-access.ts does. */
const OPERATOR_ID = "staff-keys CLI", OPERATOR_NAME = "Server operator";

const dateOf = (value: unknown): Date | null => {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? null : date;
};
/** When a key stops working; null means it has no end date. A stored value that can't be read as a date counts as already over. */
const expiryOf = (row: Row): Date | null => row.expiresAt == null ? null : dateOf(row.expiresAt) ?? new Date(0);
const over = (expiresAt: Date | null, at: number) => expiresAt !== null && expiresAt.getTime() <= at;
/** Null for a scope this version doesn't know. It is never guessed: guessing "real" would open live records. */
const scopeOf = (row: Row): StaffKeyScope | null => row.scope === "real" || row.scope === "test" ? row.scope : null;

export function createStaffKeys(domain: StaffKeyDomain, options: { now?: () => Date; unknownCacheMs?: number; unknownLookupsPerMinute?: number } = {}): StaffKeys {
  const { now = () => new Date(), unknownCacheMs = 30_000, unknownLookupsPerMinute = 120 } = options;
  const keys: Collection<Row> = domain.collection("staff_keys"), accounts: Collection<Row> = domain.collection("accounts"), audit: Collection<Row> = domain.collection("staff_audit");
  /** Hashes that matched no working key, and until when to believe that, so a wrong key sent again and again doesn't reach the database each time. */
  const misses = new Map<string, number>();
  /** Hashes of the keys that worked in this process, most recently used last. */
  const worked = new Set<string>();
  /** The minute now running, and how many values that never worked here were looked up in it. */
  let unknownLookups = { since: -Infinity, count: 0 };
  /** When this process last stamped each key's lastUsedAt. */
  const touched = new Map<string, number>();

  const asKey = (row: Row, scope: StaffKeyScope): StaffKey => ({ id: row._id, accountId: String(row.accountId), label: String(row.label ?? ""), scope, readOnly: row.readOnly !== false, expiresAt: expiryOf(row), tokenHint: String(row.tokenHint ?? "") });
  // Built field by field, so the hash can never ride along. A row whose scope can't be read is
  // listed under the narrower one; resolve() refuses such a row anyway.
  const asPublic = (row: Row, account: Row | null | undefined, at: number): PublicStaffKey => {
    const key = asKey(row, scopeOf(row) ?? "test");
    return {
      ...key, accountName: String(account?.name ?? ""), staffRole: typeof account?.staffRole === "string" ? account.staffRole : null,
      createdBy: String(row.createdBy ?? ""), createdAt: dateOf(row.createdAt) ?? new Date(0), lastUsedAt: dateOf(row.lastUsedAt), revokedAt: dateOf(row.revokedAt),
      // "Revoked" is the field being there at all, exactly as resolve() asks the database.
      status: row.revokedAt !== undefined ? "revoked" : over(key.expiresAt, at) ? "expired" : "active",
    };
  };

  /** Best effort and never waited for: a failed stamp must not fail or slow a read. */
  function touch(keyId: string, at: number) {
    const last = touched.get(keyId);
    if (last !== undefined && last >= at - MINUTE) return;
    touched.set(keyId, at);
    void keys.updateOne({ _id: keyId }, { $set: { lastUsedAt: new Date(at) } }).catch(() => undefined);
  }

  /**
   * Each made-up key is a new value, so remembering misses cannot stop a program on this machine
   * from sending the database one read per request. Values that never worked here therefore share
   * a small number of lookups a minute. A key that has worked is never counted, so it is never
   * slowed and is still looked up every time. What the limit can hold back, for up to a minute and
   * only while such a flood runs, is a valid key on its first use since the server started.
   */
  function mayLookUp(hash: string, at: number) {
    if (worked.has(hash)) return true;
    if (at - unknownLookups.since >= MINUTE) unknownLookups = { since: at, count: 0 };
    if (unknownLookups.count >= unknownLookupsPerMinute) return false;
    unknownLookups.count++;
    return true;
  }

  async function resolve(bearer: string): Promise<StaffKey | null> {
    // Shape first: an `olk_` agent key, or anything else, is never hashed or looked up.
    if (typeof bearer !== "string" || !STAFF_KEY_PATTERN.test(bearer)) return null;
    const hash = digest(bearer), at = now().getTime();
    if ((misses.get(hash) ?? -Infinity) > at) return null;
    if (!mayLookUp(hash, at)) throw new DomainError("RATE_LIMITED", "Too many unknown staff keys were tried in the last minute, so new sign-ins are paused. Wait a minute, then send your key again.");
    const row = await keys.findOne({ tokenHash: hash, revokedAt: { $exists: false } }, { projection: { tokenHash: 0 } });
    // A working key is never remembered as working. The operator revokes from another process, so
    // any cache time here would be exactly how long a revoked or expired key kept working.
    const scope = row ? scopeOf(row) : null, key = row && scope ? asKey(row, scope) : null;
    if (!key || over(key.expiresAt, at)) {
      // Unknown, revoked, expired or unreadable: none of these becomes a working key again, so the
      // answer is remembered for a short while, and the value counts as unknown from now on.
      worked.delete(hash);
      if (misses.size > MAX_REMEMBERED_MISSES) misses.clear();
      misses.set(hash, at + unknownCacheMs);
      return null;
    }
    // Moved to the end, so the keys forgotten when the set is full are the ones unused longest.
    worked.delete(hash);
    if (worked.size >= MAX_REMEMBERED_KEYS) worked.delete(worked.values().next().value!);
    worked.add(hash);
    touch(key.id, at);
    return key;
  }

  // The operator's own transaction. Unlike the dashboard's staff changes it takes no shared lock
  // and announces nothing: a key changes no account, and every request re-checks the account anyway.
  async function transaction<T>(operation: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = domain.client.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => { result = await operation(session); });
      return result;
    } finally { await session.endSession(); }
  }

  async function shapeAll(rows: Row[]): Promise<PublicStaffKey[]> {
    const accountIds = [...new Set(rows.map(row => String(row.accountId)))];
    const people = new Map((accountIds.length ? await accounts.find({ _id: { $in: accountIds } }, { projection: { name: 1, staffRole: 1 } }).toArray() : []).map(row => [row._id, row]));
    const at = now().getTime();
    return rows.map(row => asPublic(row, people.get(String(row.accountId)), at));
  }

  async function issue(input: { email: string; label: string; scope: StaffKeyScope; expiresInDays?: number; prepareChanges?: boolean }): Promise<{ key: PublicStaffKey; secret: string }> {
    const email = emailValue(input?.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new DomainError("INVALID_REQUEST", "Give the staff member's email address.");
    // Line breaks and control characters would garble the key list in a terminal.
    const label = stringValue(input.label).replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
    if (label.length < STAFF_KEY_LIMITS.labelMin || label.length > STAFF_KEY_LIMITS.labelMax) throw new DomainError("INVALID_REQUEST", `Name the key in ${STAFF_KEY_LIMITS.labelMin} to ${STAFF_KEY_LIMITS.labelMax} characters, for example "Asha · Claude Code".`);
    const scope = input.scope;
    if (scope !== "real" && scope !== "test") throw new DomainError("INVALID_REQUEST", "Choose the key's scope: \"real\" for live records, or \"test\" for Test mode accounts only.");
    const days = input.expiresInDays ?? STAFF_KEY_LIMITS.defaultDays;
    if (!Number.isInteger(days) || days < 1 || days > STAFF_KEY_LIMITS.maxDays) throw new DomainError("INVALID_REQUEST", `Choose how long the key lasts: a whole number of days from 1 to ${STAFF_KEY_LIMITS.maxDays}.`);

    const account = await accounts.findOne({ email }, { projection: { name: 1, role: 1, staffRole: 1, disabled: 1, invite: 1 } });
    if (!account) throw new DomainError("NOT_FOUND", `No account exists for ${email}. Check the address and try again.`);
    const who = stringValue(account.name) || email;
    if (account.role !== "company") throw new DomainError("FORBIDDEN", `${email} is not a staff account. Staff keys are only for staff.`);
    if (account.disabled === true) throw new DomainError("CONFLICT", `${who}'s account is disabled. Reactivate it in Staff & Roles before creating a key.`);
    if (typeof account.staffRole !== "string" || !account.staffRole) throw new DomainError("CONFLICT", `${who} has no staff role. Assign one in Staff & Roles before creating a key.`);
    // An invited person has never set a password, so nobody has yet shown that the account is theirs.
    if (account.invite) throw new DomainError("CONFLICT", `${who} hasn't set a password yet (their invite is still open). Create the key after they accept it.`);
    // The same lookup the staff API makes on every request. It also catches a role that was deleted.
    const principal = await domain.account(account._id);
    if (!principal || principal.role !== "company" || !principal.staffRole) throw new DomainError("CONFLICT", `${who}'s staff role no longer exists. Assign a role in Staff & Roles before creating a key.`);
    // Test mode is honoured for admins only: for anyone else a "test" key would quietly read live records.
    if (scope === "test" && !isAdmin(principal)) throw new DomainError("FORBIDDEN", `Only an admin account can have a test key, because Test mode is ignored for other roles. Choose the scope "real" for ${who}, or pick an admin account.`);

    const createdAt = now();
    const unrevoked = await keys.find({ accountId: account._id, revokedAt: { $exists: false } }, { projection: { expiresAt: 1 } }).toArray();
    if (unrevoked.filter(row => !over(expiryOf(row), createdAt.getTime())).length >= STAFF_KEY_LIMITS.activePerAccount) throw new DomainError("CONFLICT", `${who} already has ${STAFF_KEY_LIMITS.activePerAccount} active keys. Revoke one before creating another.`);

    // Before and outside the transaction, so the collection is never created implicitly inside one.
    // Plain createIndex calls on purpose: the start-up routine (domain.initialize) is not run here.
    await keys.createIndex({ tokenHash: 1 }, { unique: true });
    await keys.createIndex({ accountId: 1, createdAt: -1 });

    // Made here, returned once and never stored: only its hash and last 4 characters are.
    const secret = `osk_${token()}`;
    const row: Row = { _id: id("STK"), accountId: account._id, label, tokenHash: digest(secret), tokenHint: secret.slice(-4), scope, readOnly: input.prepareChanges !== true, createdBy: OPERATOR_ID, createdAt, expiresAt: new Date(createdAt.getTime() + days * DAY) };
    await transaction(async session => {
      await keys.insertOne(row, { session });
      await audit.insertOne({ _id: id("AUD"), action: "staff.keyCreated", actorId: OPERATOR_ID, actorName: OPERATOR_NAME, targetId: row._id, detail: { label, accountId: account._id, accountName: who, staffRole: principal.staffRole, scope, readOnly: row.readOnly, expiresAt: row.expiresAt, via: "cli" }, createdAt }, { session });
    });
    return { key: asPublic(row, account, createdAt.getTime()), secret };
  }

  async function list(input: { email?: string } = {}): Promise<PublicStaffKey[]> {
    let filter: Filter<Row> = {};
    if (input?.email !== undefined) {
      const email = emailValue(input.email);
      // A blank filter must not quietly turn into "every key".
      if (!email) throw new DomainError("INVALID_REQUEST", "Give the staff member's email address, or leave it out to list every key.");
      const account = await accounts.findOne({ email }, { projection: { _id: 1 } });
      if (!account) throw new DomainError("NOT_FOUND", `No account exists for ${email}. Check the address and try again.`);
      filter = { accountId: account._id };
    }
    // The hash stays in the database: nothing that lists keys needs it.
    const rows = await keys.find(filter, { projection: { tokenHash: 0 } }).sort({ createdAt: -1 }).limit(STAFF_KEY_LIMITS.listMax).toArray();
    return shapeAll(rows);
  }

  async function revoke(input: { id: string }): Promise<PublicStaffKey> {
    const keyId = stringValue(input?.id);
    // Checked before it is used or repeated in a message, in case the key itself was pasted here.
    if (!/^STK-[0-9a-f-]{36}$/.test(keyId)) throw new DomainError("INVALID_REQUEST", "Give the key's id as the list shows it (STK-…), not the key itself.");
    const row = await transaction(async session => {
      const found = await keys.findOne({ _id: keyId }, { session, projection: { tokenHash: 0 } });
      if (!found) throw new DomainError("NOT_FOUND", `No staff key has the id ${keyId}. List the keys to check the id.`);
      // Revoking twice is not an error, and leaves one audit row, not two.
      if (found.revokedAt !== undefined) return found;
      const revokedAt = now();
      await keys.updateOne({ _id: keyId }, { $set: { revokedAt, revokedBy: OPERATOR_ID } }, { session });
      // What it prepared and nobody approved goes with it: a key is often revoked because someone else had it.
      await domain.collection("staff_assistant_actions").deleteMany({ "from.keyId": keyId, status: "proposed" }, { session });
      await audit.insertOne({ _id: id("AUD"), action: "staff.keyRevoked", actorId: OPERATOR_ID, actorName: OPERATOR_NAME, targetId: keyId, detail: { label: found.label, accountId: found.accountId, scope: found.scope, via: "cli" }, createdAt: revokedAt }, { session });
      return { ...found, revokedAt, revokedBy: OPERATOR_ID };
    });
    const [shaped] = await shapeAll([row]);
    return shaped!;
  }

  return { resolve, operator: { issue, list, revoke } };
}
