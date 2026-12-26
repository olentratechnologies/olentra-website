import { expect, test } from "bun:test";
import { createStaffKeys, keyFolderWarning, STAFF_KEY_LIMITS, STAFF_KEY_PATTERN, type PublicStaffKey, type StaffKey, type StaffKeyScope } from "../../src/modules/staff-access/staff-keys";
import { digest } from "../../src/shared/ids";
import { createInternshipDomain, DomainError, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const START = Date.parse("2026-03-02T09:00:00.000Z"), SECOND = 1000, MINUTE = 60 * SECOND, DAY = 24 * 60 * MINUTE;
const OPERATOR = "staff-keys CLI";
/** Collection calls that change nothing. Every other call counts as a write, index creation included. */
const READS = new Set(["find", "findOne", "countDocuments"]);

// The shapes shared with the staff API and its routes. A change to either fails the type check.
type Same<A, B> = [A] extends [B] ? [B] extends [A] ? true : false : false;
const staffKeyShape: Same<StaffKey, { id: string; accountId: string; label: string; scope: StaffKeyScope; readOnly: boolean; expiresAt: Date | null; tokenHint: string }> = true;
const publicKeyShape: Same<PublicStaffKey, StaffKey & { accountName: string; staffRole: string | null; createdBy: string; createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null; status: "active" | "revoked" | "expired" }> = true;
void staffKeyShape; void publicKeyShape;

const secretOf = (letter: string) => `osk_${letter.repeat(43)}`;
const numbered = (n: number) => `osk_${String(n).padStart(43, "0")}`;
const agentKey = `olk_${"a".repeat(43)}`;
const stk = (n: number) => `STK-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** A key row as `issue` stores it, for tests that must not call `issue` first. */
const keyRow = (n: number, secret: string, extra: Record<string, unknown> = {}) => ({
  _id: stk(n), accountId: "ACC-asha", label: `Seeded key ${n}`, tokenHash: digest(secret), tokenHint: secret.slice(-4), scope: "real", readOnly: true,
  createdBy: OPERATOR, createdAt: new Date(START - DAY), expiresAt: new Date(START + 30 * DAY), ...extra,
});
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const fails = async (promise: Promise<unknown>, code: string, message?: RegExp) => {
  const error = await promise.then(() => null, caught => caught);
  expect(error).toBeInstanceOf(DomainError);
  expect(error.code).toBe(code);
  if (message) expect(error.message).toMatch(message);
  return error as DomainError;
};

/**
 * The real domain on an in-memory database, with every collection call recorded so a test can say
 * exactly what was read and written, and in which order. The clock is the test's own.
 */
function world(options: { unknownCacheMs?: number; unknownLookupsPerMinute?: number } = {}) {
  const store = createMemoryDb({ test_staff_keys: ["tokenHash"], test_accounts: ["email"] });
  store.seed("test_staff_roles", [
    { _id: "admin", name: "Admin", permissions: [] },
    { _id: "manager", name: "Internship manager", permissions: ["overview.read", "interns.read"] },
    { _id: "mentor", name: "Mentor", permissions: ["interns.read"] },
    // A custom role that is only called "Admin".
    { _id: "ROLE-lead", name: "Admin", permissions: ["overview.read"] },
  ]);
  store.seed("test_accounts", [
    { _id: "ACC-asha", role: "company", staffRole: "admin", name: "Asha Admin", email: "asha@example.com", sessionVersion: 1, disabled: false },
    { _id: "ACC-mira", role: "company", staffRole: "manager", name: "Mira Manager", email: "mira@example.com", sessionVersion: 1 },
    { _id: "ACC-lena", role: "company", staffRole: "ROLE-lead", name: "Lena Lookalike", email: "lena@example.com", sessionVersion: 1 },
    { _id: "ACC-dev", role: "company", staffRole: "manager", name: "Dev Disabled", email: "dev@example.com", sessionVersion: 1, disabled: true },
    { _id: "ACC-nora", role: "company", name: "Nora Norole", email: "nora@example.com", sessionVersion: 1 },
    { _id: "ACC-nil", role: "company", staffRole: null, name: "Nil Norole", email: "nil@example.com", sessionVersion: 1 },
    { _id: "ACC-gita", role: "company", staffRole: "ROLE-gone", name: "Gita Gone", email: "gita@example.com", sessionVersion: 1 },
    { _id: "ACC-ivan", role: "company", staffRole: "mentor", name: "Ivan Invited", email: "ivan@example.com", sessionVersion: 1, invite: { id: "invite-1", by: "Asha Admin", sentAt: new Date(START - DAY), expiresAt: new Date(START + 2 * DAY) } },
    { _id: "ACC-ina", role: "intern", name: "Ina Intern", email: "ina@example.com", applicationId: "OL-ina", applicationIds: ["OL-ina"], sessionVersion: 1 },
  ]);

  const calls: { collection: string; method: string; args: any[] }[] = [];
  /** Writes and transaction boundaries, in the order they happened. */
  const trail: string[] = [];
  /** One-shot faults, keyed like "staff_keys.updateOne". */
  const faults = new Map<string, "fail" | "hang">();
  let clock = START, started = 0, ended = 0, open: unknown = null;

  const recorded = new Map<string, any>();
  const db = {
    collection(name: string) {
      if (!recorded.has(name)) {
        const target: any = store.collection(name), short = name.replace(/^test_/, "");
        recorded.set(name, new Proxy(target, {
          get(_target, property) {
            const value = target[property];
            if (typeof value !== "function") return value;
            return (...args: any[]) => {
              const method = String(property), last = args.length > 1 ? args.at(-1) : null;
              calls.push({ collection: short, method, args });
              if (!READS.has(method)) trail.push(`${short}.${method}${last?.session && last.session === open ? " in transaction" : ""}`);
              const fault = faults.get(`${short}.${method}`);
              if (fault) faults.delete(`${short}.${method}`);
              if (fault === "fail") return Promise.reject(new Error("the database went away"));
              if (fault === "hang") return new Promise(() => {});
              return value.apply(target, args);
            };
          },
        }));
      }
      return recorded.get(name);
    },
  };
  // The fake cannot roll back, so the tests check that both rows carry the transaction's session:
  // that is what makes them one unit in MongoDB.
  const client = {
    startSession() {
      started++;
      const session = {
        async withTransaction(run: () => Promise<unknown>) {
          trail.push("transaction starts");
          open = session;
          try { await run(); trail.push("transaction commits"); }
          catch (error) { trail.push("transaction aborts"); throw error; }
          finally { open = null; }
        },
        async endSession() { ended++; },
      };
      return session;
    },
  };

  const domain = createInternshipDomain({ db: db as any, client: client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: null, webhookSecret: null, linkKey: null }, assistantModel: null, assistantSpeech: null });
  // The domain is passed as it is, with no cast: the compiler checks that it gives the key store what it needs.
  const keys = createStaffKeys(domain, { now: () => new Date(clock), ...options });
  const rows = (name: string) => store.collection(`test_${name}`).rows as any[];
  return {
    store, domain, keys, calls, trail, faults, rows,
    advance: (ms: number) => { clock += ms; },
    sessions: () => ({ started, ended }),
    writes: () => calls.filter(call => !READS.has(call.method)).map(call => `${call.collection}.${call.method}`),
    count: (collection: string, method: string) => calls.filter(call => call.collection === collection && call.method === method).length,
    /** Start counting afresh, after a test's own set-up. */
    forget: () => { calls.length = 0; trail.length = 0; started = 0; ended = 0; },
    /** Names of the collections that hold at least one row. */
    holding: () => [...recorded.keys()].filter(name => store.collection(name).rows.length).map(name => name.replace(/^test_/, "")).sort(),
    everything: () => [...recorded.keys()].map(name => [name, store.collection(name).rows]),
  };
}
type World = ReturnType<typeof world>;
const issue = (w: World, input: Partial<Parameters<World["keys"]["operator"]["issue"]>[0]> = {}) =>
  w.keys.operator.issue({ email: "asha@example.com", label: "Asha · Claude Code", scope: "real", ...input });

test("a new key is shown once; only its hash and last 4 characters are stored", async () => {
  const w = world();
  const { key, secret } = await w.keys.operator.issue({ email: "  ASHA@Example.com ", label: "  Asha \n Admin ·\tClaude  Code ", scope: "real" });
  expect(secret).toMatch(STAFF_KEY_PATTERN);
  expect(secret.slice(0, 4)).toBe("osk_");
  expect(secret.slice(4)).toHaveLength(43);
  expect(key).toEqual({
    id: expect.stringMatching(/^STK-[0-9a-f-]{36}$/), accountId: "ACC-asha", label: "Asha Admin · Claude Code", scope: "real", readOnly: true,
    expiresAt: new Date(START + 30 * DAY), tokenHint: secret.slice(-4), accountName: "Asha Admin", staffRole: "admin",
    createdBy: OPERATOR, createdAt: new Date(START), lastUsedAt: null, revokedAt: null, status: "active",
  });
  expect(w.rows("staff_keys")).toEqual([{
    _id: key.id, accountId: "ACC-asha", label: "Asha Admin · Claude Code", tokenHash: digest(secret), tokenHint: secret.slice(-4), scope: "real", readOnly: true,
    createdBy: OPERATOR, createdAt: new Date(START), expiresAt: new Date(START + 30 * DAY),
  }]);
  expect(w.rows("staff_audit")).toEqual([{
    _id: expect.stringMatching(/^AUD-[0-9a-f-]{36}$/), action: "staff.keyCreated", actorId: OPERATOR, actorName: "Server operator", targetId: key.id,
    detail: { label: "Asha Admin · Claude Code", accountId: "ACC-asha", accountName: "Asha Admin", staffRole: "admin", scope: "real", readOnly: true, expiresAt: new Date(START + 30 * DAY), via: "cli" },
    createdAt: new Date(START),
  }]);
  // Nowhere in the database: not the key, and not the part after the prefix either.
  const everything = JSON.stringify(w.everything());
  expect(everything).not.toContain(secret);
  expect(everything).not.toContain(secret.slice(4));
  // And what the operator gets back holds the key itself, never its hash.
  expect(JSON.stringify(key)).not.toContain(digest(secret));
  // Two keys never share a secret.
  expect((await issue(w, { label: "Asha · Cursor" })).secret).not.toBe(secret);
});

test("creating a key writes two indexes, the key and one audit row, and nothing else", async () => {
  const w = world();
  const before = structuredClone({ accounts: w.rows("accounts"), roles: w.rows("staff_roles") });
  await issue(w, { scope: "test", expiresInDays: 7 });
  // The indexes come first and outside the transaction, so the collection is never created inside one.
  expect(w.trail).toEqual([
    "staff_keys.createIndex", "staff_keys.createIndex",
    "transaction starts", "staff_keys.insertOne in transaction", "staff_audit.insertOne in transaction", "transaction commits",
  ]);
  expect(w.calls.filter(call => call.method === "createIndex").map(call => call.args)).toEqual([[{ tokenHash: 1 }, { unique: true }], [{ accountId: 1, createdAt: -1 }]]);
  expect(w.sessions()).toEqual({ started: 1, ended: 1 });
  // No start-up routine, no admin-guard bump, no "staff changed" event, no saved request, no email.
  expect(w.holding()).toEqual(["accounts", "staff_audit", "staff_keys", "staff_roles"]);
  for (const name of ["settings", "events", "commands", "outbox"]) expect(w.rows(name)).toEqual([]);
  expect({ accounts: w.rows("accounts"), roles: w.rows("staff_roles") }).toEqual(before);
  expect(w.rows("staff_keys")).toHaveLength(1);
  expect(w.rows("staff_audit")).toHaveLength(1);
  // Everything else it did was a read: the account, its role and the person's existing keys.
  expect([...new Set(w.calls.filter(call => READS.has(call.method)).map(call => call.collection))].sort()).toEqual(["accounts", "staff_keys", "staff_roles"]);
});

test("a key prepares changes only when the operator said so, and an older row without a clear answer stays read-only", async () => {
  const w = world();
  const { key, secret } = await issue(w, { prepareChanges: true });
  expect(key.readOnly).toBe(false);
  expect((await w.keys.resolve(secret))!.readOnly).toBe(false);
  expect(w.rows("staff_audit")[0]!.detail).toMatchObject({ readOnly: false });
  const plain = await issue(w, { prepareChanges: "yes" as any });
  expect((await w.keys.resolve(plain.secret))!.readOnly).toBe(true);
});

test("a key resolves to its staff member; a malformed value, an agent key and an unknown key do not", async () => {
  const w = world();
  const { key, secret } = await issue(w, { scope: "test" });
  // Exactly these fields: no hash, and nothing about the person beyond the account id.
  expect(await w.keys.resolve(secret)).toEqual({ id: key.id, accountId: "ACC-asha", label: "Asha · Claude Code", scope: "test", readOnly: true, expiresAt: new Date(START + 30 * DAY), tokenHint: secret.slice(-4) });

  // An agent key is refused by its shape, even if a row with its hash somehow sat in this collection.
  w.store.seed("test_staff_keys", [keyRow(1, agentKey)]);
  w.forget();
  const malformed = ["", "osk_", "osk_short", `osk_${"A".repeat(42)}`, `osk_${"A".repeat(44)}`, `osk_${"A".repeat(42)}!`, `osk_${"A".repeat(42)}=`, ` ${secret}`, `${secret} `, `${secret}\n`, `Bearer ${secret}`, `OSK_${secret.slice(4)}`, secret.slice(4), agentKey, `olk_${secret.slice(4)}`];
  for (const value of malformed) expect(await w.keys.resolve(value)).toBeNull();
  for (const value of [undefined, null, 42, {}, [secret]]) expect(await w.keys.resolve(value as any)).toBeNull();
  // None of them was hashed and looked up.
  expect(w.calls).toEqual([]);

  expect(await w.keys.resolve(secretOf("z"))).toBeNull();
  expect(w.calls.map(call => `${call.collection}.${call.method}`)).toEqual(["staff_keys.findOne"]);
  expect(w.calls[0]!.args[0]).toEqual({ tokenHash: digest(secretOf("z")), revokedAt: { $exists: false } });
});

test("an unknown key is remembered for 30 seconds, so made-up keys do not reach the database each time", async () => {
  const w = world();
  const lookups = () => w.count("staff_keys", "findOne");
  for (let round = 0; round < 3; round++) expect(await w.keys.resolve(secretOf("x"))).toBeNull();
  expect(lookups()).toBe(1);
  // Another made-up key is its own lookup.
  expect(await w.keys.resolve(secretOf("y"))).toBeNull();
  expect(lookups()).toBe(2);
  w.advance(30 * SECOND - 1);
  expect(await w.keys.resolve(secretOf("x"))).toBeNull();
  expect(lookups()).toBe(2);
  w.advance(1);
  expect(await w.keys.resolve(secretOf("x"))).toBeNull();
  expect(lookups()).toBe(3);
  // A revoked key is unknown from then on, and is remembered the same way.
  const { key, secret } = await issue(w);
  await w.keys.operator.revoke({ id: key.id });
  w.forget();
  for (let round = 0; round < 3; round++) expect(await w.keys.resolve(secret)).toBeNull();
  expect(lookups()).toBe(1);
  expect(w.writes()).toEqual([]);
  // The time is a setting; zero remembers nothing.
  const forgetful = world({ unknownCacheMs: 0 });
  for (let round = 0; round < 3; round++) expect(await forgetful.keys.resolve(secretOf("x"))).toBeNull();
  expect(forgetful.count("staff_keys", "findOne")).toBe(3);
});

test("the memory of unknown keys is emptied once it passes 5,000 entries", async () => {
  // Far more new values in one moment than the limit on lookups lets through, so that limit is lifted here.
  const w = world({ unknownLookupsPerMinute: Infinity });
  const lookups = () => w.count("staff_keys", "findOne");
  for (let n = 0; n <= 5000; n++) await w.keys.resolve(numbered(n));
  expect(lookups()).toBe(5001);
  await w.keys.resolve(numbered(0));
  expect(lookups()).toBe(5001);
  // One more made-up key: everything remembered so far is dropped, then this one is remembered.
  await w.keys.resolve(numbered(5001));
  expect(lookups()).toBe(5002);
  await w.keys.resolve(numbered(5001));
  expect(lookups()).toBe(5002);
  await w.keys.resolve(numbered(0));
  expect(lookups()).toBe(5003);
});

test("values that never worked share 120 database lookups a minute, and a key that has worked is never counted or slowed", async () => {
  const w = world();
  const lookups = () => w.count("staff_keys", "findOne");
  const first = await issue(w), second = await issue(w, { label: "Asha · Cursor" });
  expect((await w.keys.resolve(first.secret))?.id).toBe(first.key.id);
  // A new minute, and a program on this machine that makes up a new key for every request.
  w.advance(MINUTE);
  w.forget();
  for (let n = 0; n < 120; n++) expect(await w.keys.resolve(numbered(n))).toBeNull();
  expect(lookups()).toBe(120);
  for (let n = 120; n < 400; n++) await fails(w.keys.resolve(numbered(n)), "RATE_LIMITED", /^Too many unknown staff keys were tried in the last minute, so new sign-ins are paused\. Wait a minute, then send your key again\.$/);
  // None of those 280 reached the database.
  expect(lookups()).toBe(120);
  // A value already found wrong is answered from memory, and what is not shaped like a key was never looked up at all.
  expect(await w.keys.resolve(numbered(7))).toBeNull();
  for (const value of [agentKey, "osk_short", ""]) expect(await w.keys.resolve(value)).toBeNull();
  expect(lookups()).toBe(120);

  // The key that worked before is read from the database on every request, as always: not held back, and not cached.
  for (let round = 0; round < 3; round++) expect((await w.keys.resolve(first.secret))?.id).toBe(first.key.id);
  expect(lookups()).toBe(123);
  // What the limit costs: a valid key on its first use since the server started waits out the minute with the made-up ones.
  await fails(w.keys.resolve(second.secret), "RATE_LIMITED");
  w.advance(MINUTE - 1);
  await fails(w.keys.resolve(second.secret), "RATE_LIMITED");
  expect(lookups()).toBe(123);
  w.advance(1);
  expect((await w.keys.resolve(second.secret))?.id).toBe(second.key.id);
  // From then on it is known here too, whatever else is tried in that minute.
  for (let n = 1000; n < 1119; n++) await w.keys.resolve(numbered(n));
  await fails(w.keys.resolve(numbered(2000)), "RATE_LIMITED");
  expect((await w.keys.resolve(second.secret))?.id).toBe(second.key.id);
  expect((await w.keys.resolve(first.secret))?.id).toBe(first.key.id);
  // The limit is a setting, and nothing but the two keys' last-used stamps was written.
  const strict = world({ unknownLookupsPerMinute: 2 });
  await strict.keys.resolve(numbered(1));
  await strict.keys.resolve(numbered(2));
  await fails(strict.keys.resolve(numbered(3)), "RATE_LIMITED");
  expect([...new Set(w.writes())]).toEqual(["staff_keys.updateOne"]);
});

test("a key that stops working is refused at once even during a flood, then counts as unknown like any other value", async () => {
  const w = world();
  const lookups = () => w.count("staff_keys", "findOne");
  const revoked = await issue(w), expired = await issue(w, { label: "Asha · Cursor", expiresInDays: 1 }), odd = await issue(w, { label: "Asha · Inspector" });
  for (const { secret } of [revoked, expired, odd]) expect(await w.keys.resolve(secret)).not.toBeNull();
  // A day on, one key has run out. The operator revokes another from another process, and a third row becomes unreadable.
  w.advance(DAY);
  const stored = (id: string) => w.rows("staff_keys").find(row => row._id === id);
  stored(revoked.key.id).revokedAt = new Date(START);
  stored(odd.key.id).scope = "everything";
  // Meanwhile made-up keys have used up this minute's lookups.
  for (let n = 0; n < 120; n++) await w.keys.resolve(numbered(n));
  await fails(w.keys.resolve(numbered(120)), "RATE_LIMITED");
  w.forget();
  // Each of the three is still looked up straight away, and so is refused straight away: "unknown", not "wait".
  for (const { secret } of [revoked, expired, odd]) expect(await w.keys.resolve(secret)).toBeNull();
  expect(lookups()).toBe(3);
  // The answer is remembered like any unknown key's, so asking again and again sends no more reads…
  for (let round = 0; round < 5; round++) for (const { secret } of [revoked, expired, odd]) expect(await w.keys.resolve(secret)).toBeNull();
  expect(lookups()).toBe(3);
  // …and once that memory has run out, the value is one of the unknown ones and shares their limit. A dead key cannot send a read per request.
  w.advance(30 * SECOND);
  for (const { secret } of [revoked, expired, odd]) await fails(w.keys.resolve(secret), "RATE_LIMITED");
  expect(lookups()).toBe(3);
  w.advance(30 * SECOND);
  for (const { secret } of [revoked, expired, odd]) expect(await w.keys.resolve(secret)).toBeNull();
  expect(lookups()).toBe(6);
  expect(w.writes()).toEqual([]);
});

test("the memory of keys that worked holds the 1,000 used most recently", async () => {
  const w = world({ unknownLookupsPerMinute: 2000 });
  w.store.seed("test_staff_keys", Array.from({ length: 1001 }, (_, n) => keyRow(n, numbered(n))));
  for (let n = 0; n < 1000; n++) expect((await w.keys.resolve(numbered(n)))?.id).toBe(stk(n));
  // The first key is used again, so the one unused longest is now the second. One more key that works pushes that one out.
  await w.keys.resolve(numbered(0));
  expect((await w.keys.resolve(numbered(1000)))?.id).toBe(stk(1000));
  // 1,001 first uses so far; made-up values take the 999 lookups left in this minute.
  for (let n = 0; n < 999; n++) expect(await w.keys.resolve(secretOf("m").slice(0, -4) + String(n).padStart(4, "0"))).toBeNull();
  await fails(w.keys.resolve(secretOf("n")), "RATE_LIMITED");
  expect((await w.keys.resolve(numbered(0)))?.id).toBe(stk(0));
  expect((await w.keys.resolve(numbered(1000)))?.id).toBe(stk(1000));
  expect((await w.keys.resolve(numbered(2)))?.id).toBe(stk(2));
  // Forgotten, so it waits with the unknown values until the minute is over. It was never unsafe to forget: a forgotten key is only counted.
  await fails(w.keys.resolve(numbered(1)), "RATE_LIMITED");
  w.advance(MINUTE);
  expect((await w.keys.resolve(numbered(1)))?.id).toBe(stk(1));
});

test("a found key is never cached, so a revoke applies on the very next request", async () => {
  const w = world();
  const first = await issue(w), second = await issue(w, { label: "Asha · Cursor" });
  w.forget();
  for (let round = 0; round < 3; round++) expect((await w.keys.resolve(first.secret))?.id).toBe(first.key.id);
  expect(w.count("staff_keys", "findOne")).toBe(3);
  // The operator CLI is another process: it changes the row and tells this one nothing.
  w.rows("staff_keys").find(row => row._id === first.key.id).revokedAt = new Date(START);
  expect(await w.keys.resolve(first.secret)).toBeNull();
  expect((await w.keys.resolve(second.secret))?.id).toBe(second.key.id);
  // The same through the operator functions, with no time passing.
  await w.keys.operator.revoke({ id: second.key.id });
  expect(await w.keys.resolve(second.secret)).toBeNull();
});

test("a key stops working the moment it expires, and an unreadable row is refused rather than guessed", async () => {
  const w = world();
  const day = await issue(w, { expiresInDays: 1 }), month = await issue(w, { label: "Asha · Cursor" }), odd = await issue(w, { label: "Asha · Inspector" }), wide = await issue(w, { label: "Asha · Other" });
  w.advance(DAY - 1);
  expect((await w.keys.resolve(day.secret))?.id).toBe(day.key.id);
  w.advance(1);
  expect(await w.keys.resolve(day.secret)).toBeNull();
  expect((await w.keys.resolve(month.secret))?.id).toBe(month.key.id);
  // Shortened by another process: applies at once, like a revoke.
  const stored = (id: string) => w.rows("staff_keys").find(row => row._id === id);
  stored(month.key.id).expiresAt = new Date(START);
  expect(await w.keys.resolve(month.secret)).toBeNull();
  // An end date that can't be read counts as over, and a scope this version doesn't know is never read as "real".
  stored(odd.key.id).expiresAt = "next week";
  stored(wide.key.id).scope = "everything";
  expect(await w.keys.resolve(odd.secret)).toBeNull();
  expect(await w.keys.resolve(wide.secret)).toBeNull();
  const statuses = Object.fromEntries((await w.keys.operator.list()).map(key => [key.label, `${key.status} ${key.scope}`]));
  expect(statuses).toEqual({ "Asha · Claude Code": "expired real", "Asha · Cursor": "expired real", "Asha · Inspector": "expired real", "Asha · Other": "active test" });
});

test("lastUsedAt is stamped at most once a minute per key, without waiting, and a failed stamp never fails the read", async () => {
  const w = world();
  const first = await issue(w), second = await issue(w, { label: "Asha · Cursor" });
  const stamps = () => w.calls.filter(call => call.collection === "staff_keys" && call.method === "updateOne");
  const lastUsed = (id: string) => w.rows("staff_keys").find(row => row._id === id).lastUsedAt;
  w.advance(5 * MINUTE);
  for (let round = 0; round < 3; round++) await w.keys.resolve(first.secret);
  // One update of that one row. No upsert, so it can never create anything.
  expect(stamps().map(call => call.args)).toEqual([[{ _id: first.key.id }, { $set: { lastUsedAt: new Date(START + 5 * MINUTE) } }]]);
  expect(lastUsed(first.key.id)).toEqual(new Date(START + 5 * MINUTE));
  w.advance(MINUTE);
  await w.keys.resolve(first.secret);
  expect(stamps()).toHaveLength(1);
  w.advance(1);
  await w.keys.resolve(first.secret);
  expect(stamps()).toHaveLength(2);
  expect(lastUsed(first.key.id)).toEqual(new Date(START + 6 * MINUTE + 1));
  // Each key has its own minute.
  expect(lastUsed(second.key.id)).toBeUndefined();
  await w.keys.resolve(second.secret);
  expect(stamps()).toHaveLength(3);
  // Only a key that worked is stamped.
  await w.keys.resolve(secretOf("x"));
  await w.keys.resolve(agentKey);
  expect(stamps()).toHaveLength(3);

  // The write is not waited for: here it never finishes, and the key still resolves.
  w.advance(2 * MINUTE);
  w.faults.set("staff_keys.updateOne", "hang");
  expect((await w.keys.resolve(first.secret))?.id).toBe(first.key.id);
  expect(stamps()).toHaveLength(4);

  // And when it fails, nobody hears about it: the read succeeds and no rejection is left unhandled.
  const unhandled: unknown[] = [], onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  w.advance(2 * MINUTE);
  w.faults.set("staff_keys.updateOne", "fail");
  process.on("unhandledRejection", onUnhandled);
  try {
    expect((await w.keys.resolve(first.secret))?.id).toBe(first.key.id);
    await settle();
  } finally { process.off("unhandledRejection", onUnhandled); }
  expect(unhandled).toEqual([]);
  expect(stamps()).toHaveLength(5);
  expect(lastUsed(first.key.id)).toEqual(new Date(START + 6 * MINUTE + 1));
});

test("resolving and listing keys never create a collection or an index", async () => {
  // With nothing there yet, as on a database that has never had a staff key.
  const empty = world();
  expect(await empty.keys.resolve(secretOf("a"))).toBeNull();
  expect(await empty.keys.operator.list()).toEqual([]);
  expect(await empty.keys.operator.list({ email: "asha@example.com" })).toEqual([]);
  expect(empty.writes()).toEqual([]);
  expect(empty.holding()).toEqual(["accounts", "staff_roles"]);

  const w = world();
  w.store.seed("test_staff_keys", [keyRow(1, secretOf("a")), keyRow(2, secretOf("b"), { revokedAt: new Date(START - MINUTE) })]);
  expect((await w.keys.resolve(secretOf("a")))?.id).toBe(stk(1));
  expect(await w.keys.resolve(secretOf("b"))).toBeNull();
  expect(await w.keys.resolve(secretOf("c"))).toBeNull();
  expect(await w.keys.resolve("not a key")).toBeNull();
  expect(await w.keys.operator.list()).toHaveLength(2);
  expect(await w.keys.operator.list({ email: "asha@example.com" })).toHaveLength(2);
  // The single write is the lastUsedAt stamp of the key that worked.
  expect(w.writes()).toEqual(["staff_keys.updateOne"]);
  expect(w.calls.some(call => call.method === "createIndex")).toBe(false);
  expect(w.sessions().started).toBe(0);
  expect(w.holding()).toEqual(["accounts", "staff_keys", "staff_roles"]);
});

test("a test key is only for an admin account", async () => {
  const w = world();
  await fails(issue(w, { email: "mira@example.com", scope: "test" }), "FORBIDDEN", /Only an admin account can have a test key/);
  // A custom role that is merely named "Admin" is not the admin role.
  await fails(issue(w, { email: "lena@example.com", scope: "test" }), "FORBIDDEN", /Lena Lookalike/);
  expect(w.writes()).toEqual([]);
  expect(w.rows("staff_keys")).toEqual([]);

  const real = await issue(w, { email: "mira@example.com", scope: "real", label: "Mira · Claude Code" });
  expect(real.key).toMatchObject({ accountId: "ACC-mira", accountName: "Mira Manager", staffRole: "manager", scope: "real" });
  const testKey = await issue(w, { scope: "test" });
  expect(testKey.key.scope).toBe("test");
  expect((await w.keys.resolve(testKey.secret))?.scope).toBe("test");
  expect((await w.keys.resolve(real.secret))?.scope).toBe("real");
});

test("an account that is missing, not staff, disabled, without a role or still invited gets no key, and nothing is written", async () => {
  const w = world();
  await fails(issue(w, { email: "nobody@example.com" }), "NOT_FOUND", /No account exists for nobody@example\.com/);
  await fails(issue(w, { email: "ina@example.com" }), "FORBIDDEN", /not a staff account/);
  await fails(issue(w, { email: "dev@example.com" }), "CONFLICT", /Dev Disabled's account is disabled\. Reactivate it/);
  await fails(issue(w, { email: "nora@example.com" }), "CONFLICT", /Nora Norole has no staff role\. Assign one/);
  await fails(issue(w, { email: "nil@example.com" }), "CONFLICT", /has no staff role/);
  // The role id is still on the account, but the role itself was deleted.
  await fails(issue(w, { email: "gita@example.com" }), "CONFLICT", /staff role no longer exists/);
  await fails(issue(w, { email: "ivan@example.com" }), "CONFLICT", /Ivan Invited hasn't set a password yet/);
  for (const email of ["", "   ", "not-an-email", "asha@example", "a b@example.com"]) await fails(issue(w, { email }), "INVALID_REQUEST", /email address/);
  await fails(w.keys.operator.issue(undefined as any), "INVALID_REQUEST");
  // Not even an index: a refused request leaves the database exactly as it was.
  expect(w.writes()).toEqual([]);
  expect(w.sessions().started).toBe(0);
  expect(w.holding()).toEqual(["accounts", "staff_roles"]);
});

test("an invited staff member gets a key only once they have set a password", async () => {
  const w = world();
  w.store.seed("test_settings", [{ _id: "staff_admin_guard", revision: 0 }]);
  const admin: Principal = { id: "ACC-asha", role: "company", staffRole: "admin", name: "Asha Admin", email: "asha@example.com", applicationId: null, sessionVersion: 1 };
  // Invited the way the dashboard does it, so this follows however the portal stores an open invite.
  const person: any = await w.domain.execute("staff.invite", { name: "Pia Pending", email: "pia@example.com", staffRole: "mentor" }, admin, "staff-keys-invite-0001");
  await fails(issue(w, { email: "pia@example.com", label: "Pia · Claude Code" }), "CONFLICT", /Pia Pending hasn't set a password yet/);
  expect(w.rows("staff_keys")).toEqual([]);
  // Accepting an invite is setting a password.
  await w.domain.selfResetPassword(person.id, "a long enough password", 1);
  const { key } = await issue(w, { email: "pia@example.com", label: "Pia · Claude Code" });
  expect(key).toMatchObject({ accountId: person.id, accountName: "Pia Pending", staffRole: "mentor", status: "active" });
});

test("an account holds at most 5 active keys; revoked and expired ones do not count", async () => {
  const w = world();
  expect(STAFF_KEY_LIMITS.activePerAccount).toBe(5);
  const made = [];
  for (let n = 1; n <= 5; n++) made.push(await issue(w, { label: `Asha · tool ${n}`, expiresInDays: n === 5 ? 1 : 30 }));
  w.forget();
  await fails(issue(w, { label: "Asha · one too many" }), "CONFLICT", /Asha Admin already has 5 active keys\. Revoke one/);
  expect(w.writes()).toEqual([]);
  // Another person's keys are counted on their own.
  await issue(w, { email: "mira@example.com", label: "Mira · Claude Code" });
  // Revoking one makes room for one.
  await w.keys.operator.revoke({ id: made[0]!.key.id });
  await issue(w, { label: "Asha · replacement" });
  await fails(issue(w, { label: "Asha · one too many" }), "CONFLICT");
  // So does one running out.
  w.advance(DAY);
  await issue(w, { label: "Asha · after expiry" });
  await fails(issue(w, { label: "Asha · one too many" }), "CONFLICT");
  const mine = await w.keys.operator.list({ email: "asha@example.com" });
  expect(mine.filter(key => key.status === "active")).toHaveLength(5);
  expect(mine.map(key => key.status).sort()).toEqual(["active", "active", "active", "active", "active", "expired", "revoked"]);
});

test("a key lasts a whole number of days from 1 to 365, and 30 when nothing is said", async () => {
  const w = world();
  expect(STAFF_KEY_LIMITS).toMatchObject({ defaultDays: 30, maxDays: 365 });
  for (const expiresInDays of [0, -1, 366, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "7" as any, true as any]) await fails(issue(w, { expiresInDays }), "INVALID_REQUEST", /whole number of days from 1 to 365/);
  expect(w.writes()).toEqual([]);
  expect((await issue(w, { label: "Asha · one day", expiresInDays: 1 })).key.expiresAt).toEqual(new Date(START + DAY));
  expect((await issue(w, { label: "Asha · one year", expiresInDays: 365 })).key.expiresAt).toEqual(new Date(START + 365 * DAY));
  expect((await issue(w, { label: "Asha · default" })).key.expiresAt).toEqual(new Date(START + 30 * DAY));
  expect((await issue(w, { label: "Asha · also default", expiresInDays: undefined })).key.expiresAt).toEqual(new Date(START + 30 * DAY));
  // Every stored key has an end date.
  expect(w.rows("staff_keys").every(row => row.expiresAt instanceof Date)).toBe(true);
});

test("a key needs a label of 3 to 80 characters and a stated scope", async () => {
  const w = world();
  for (const label of ["", "  ", "ab", " a \n ", "x".repeat(81), undefined as any, 12345 as any]) await fails(issue(w, { label }), "INVALID_REQUEST", /Name the key in 3 to 80 characters/);
  for (const scope of [undefined, "", "Real", "TEST", "all", "admin", true] as any[]) await fails(issue(w, { scope }), "INVALID_REQUEST", /Choose the key's scope/);
  expect(w.writes()).toEqual([]);
  expect((await issue(w, { label: " a   b " })).key.label).toBe("a b");
  expect((await issue(w, { label: "x".repeat(80) })).key.label).toHaveLength(80);
  // Line breaks, tabs and control characters would garble the list in a terminal.
  expect((await issue(w, { label: "Asha\r\n·\tClaude\u0007Code\u001b[2J" })).key.label).toBe("Asha · Claude Code [2J");
});

test("the list shows the newest 200 keys with their status and staff member, and never a hash", async () => {
  const w = world();
  expect(STAFF_KEY_LIMITS.listMax).toBe(200);
  // 205 keys, one a minute, alternating between two people. Number 204 is the newest.
  const rows = Array.from({ length: 205 }, (_, n) => keyRow(n, numbered(n), { accountId: n % 2 ? "ACC-asha" : "ACC-mira", createdAt: new Date(START - (205 - n) * MINUTE) }));
  Object.assign(rows[204]!, { revokedAt: new Date(START - MINUTE), revokedBy: OPERATOR, expiresAt: new Date(START - DAY) });
  Object.assign(rows[203]!, { expiresAt: new Date(START) });
  Object.assign(rows[202]!, { lastUsedAt: new Date(START - 5 * MINUTE), scope: "test" });
  Object.assign(rows[201]!, { accountId: "ACC-deleted" });
  // Stored in no useful order: the order has to come from createdAt.
  w.store.seed("test_staff_keys", [...rows.filter((_, n) => n % 3 === 0), ...rows.filter((_, n) => n % 3 !== 0).reverse()]);

  const listed = await w.keys.operator.list();
  expect(listed).toHaveLength(200);
  expect(listed.map(key => key.id)).toEqual(rows.slice(5).reverse().map(row => row._id));
  // Revoked wins over expired; a key ends at its expiry time exactly.
  expect(listed[0]).toEqual({
    id: stk(204), accountId: "ACC-mira", label: "Seeded key 204", scope: "real", readOnly: true, expiresAt: new Date(START - DAY), tokenHint: numbered(204).slice(-4),
    accountName: "Mira Manager", staffRole: "manager", createdBy: OPERATOR, createdAt: new Date(START - MINUTE), lastUsedAt: null, revokedAt: new Date(START - MINUTE), status: "revoked",
  });
  expect(listed[1]).toMatchObject({ id: stk(203), accountName: "Asha Admin", staffRole: "admin", status: "expired", revokedAt: null });
  expect(listed[2]).toMatchObject({ id: stk(202), status: "active", scope: "test", lastUsedAt: new Date(START - 5 * MINUTE) });
  // The key outlives a deleted account in the list; it is shown without a name.
  expect(listed[3]).toMatchObject({ id: stk(201), accountId: "ACC-deleted", accountName: "", staffRole: null, status: "active" });
  const fields = ["accountId", "accountName", "createdAt", "createdBy", "expiresAt", "id", "label", "lastUsedAt", "readOnly", "revokedAt", "scope", "staffRole", "status", "tokenHint"];
  for (const key of listed) expect(Object.keys(key).sort()).toEqual(fields);
  const text = JSON.stringify(listed);
  expect(text).not.toContain("tokenHash");
  for (const row of rows) expect(text).not.toContain(row.tokenHash);

  // One person's keys, by email in any spelling.
  const miras = await w.keys.operator.list({ email: "  MIRA@Example.com " });
  expect(miras).toHaveLength(103);
  expect(miras.every(key => key.accountId === "ACC-mira" && key.accountName === "Mira Manager" && key.staffRole === "manager")).toBe(true);
  expect(miras[0]!.id).toBe(stk(204));
  expect(await w.keys.operator.list({ email: "asha@example.com" })).toHaveLength(101);
  expect(await w.keys.operator.list({ email: "lena@example.com" })).toEqual([]);
  // A mistyped address must not look like "this person has no keys", and a blank one must not list everyone.
  await fails(w.keys.operator.list({ email: "nobody@example.com" }), "NOT_FOUND", /No account exists/);
  await fails(w.keys.operator.list({ email: "  " }), "INVALID_REQUEST", /leave it out to list every key/);
  expect(w.writes()).toEqual([]);
});

test("revoking a key is one update and one audit row, and is safe to repeat", async () => {
  const w = world();
  const { key, secret } = await issue(w, { scope: "test" });
  w.forget();
  w.advance(2 * DAY);
  const revoked = await w.keys.operator.revoke({ id: ` ${key.id} ` });
  expect(revoked).toEqual({ ...key, revokedAt: new Date(START + 2 * DAY), status: "revoked" });
  expect(JSON.stringify(revoked)).not.toContain(digest(secret));
  expect(w.trail).toEqual(["transaction starts", "staff_keys.updateOne in transaction", "staff_assistant_actions.deleteMany in transaction", "staff_audit.insertOne in transaction", "transaction commits"]);
  expect(w.sessions()).toEqual({ started: 1, ended: 1 });
  expect(w.rows("staff_keys")[0]).toMatchObject({ _id: key.id, revokedAt: new Date(START + 2 * DAY), revokedBy: OPERATOR, tokenHash: digest(secret) });
  expect(w.rows("staff_audit").map(row => row.action)).toEqual(["staff.keyCreated", "staff.keyRevoked"]);
  expect(w.rows("staff_audit")[1]).toEqual({
    _id: expect.stringMatching(/^AUD-[0-9a-f-]{36}$/), action: "staff.keyRevoked", actorId: OPERATOR, actorName: "Server operator", targetId: key.id,
    detail: { label: "Asha · Claude Code", accountId: "ACC-asha", scope: "test", via: "cli" }, createdAt: new Date(START + 2 * DAY),
  });
  expect(await w.keys.resolve(secret)).toBeNull();

  // A second revoke answers the same key and changes nothing: no second audit row, the first date kept.
  w.forget();
  w.advance(DAY);
  expect(await w.keys.operator.revoke({ id: key.id })).toEqual(revoked);
  expect(w.writes()).toEqual([]);
  expect(w.rows("staff_audit")).toHaveLength(2);
  expect(w.sessions()).toEqual({ started: 1, ended: 1 });

  await fails(w.keys.operator.revoke({ id: stk(999) }), "NOT_FOUND", /No staff key has the id STK-/);
  // The key itself pasted where its id belongs is refused, and never repeated back.
  const other = await issue(w, { label: "Asha · Cursor" });
  w.forget();
  for (const id of ["", "STK-1", "AGK-00000000-0000-4000-8000-000000000001", other.secret, undefined as any]) {
    const error = await fails(w.keys.operator.revoke({ id }), "INVALID_REQUEST", /not the key itself/);
    expect(error.message).not.toContain(other.secret);
  }
  await fails(w.keys.operator.revoke(undefined as any), "INVALID_REQUEST");
  expect(w.writes()).toEqual([]);
  expect((await w.keys.resolve(other.secret))?.id).toBe(other.key.id);
  // Nothing but keys and audit rows, ever.
  expect(w.holding()).toEqual(["accounts", "staff_audit", "staff_keys", "staff_roles"]);
  expect(w.calls.some(call => call.method === "createIndex")).toBe(false);
});

test("a write that fails ends its session and surfaces the error", async () => {
  const w = world();
  w.faults.set("staff_audit.insertOne", "fail");
  await expect(issue(w)).rejects.toThrow("the database went away");
  expect(w.trail.slice(2)).toEqual(["transaction starts", "staff_keys.insertOne in transaction", "staff_audit.insertOne in transaction", "transaction aborts"]);
  expect(w.sessions()).toEqual({ started: 1, ended: 1 });

  const fresh = world();
  const { key } = await issue(fresh);
  fresh.forget();
  fresh.faults.set("staff_keys.updateOne", "fail");
  await expect(fresh.keys.operator.revoke({ id: key.id })).rejects.toThrow("the database went away");
  expect(fresh.trail).toEqual(["transaction starts", "staff_keys.updateOne in transaction", "transaction aborts"]);
  expect(fresh.sessions()).toEqual({ started: 1, ended: 1 });
  expect(fresh.rows("staff_audit").map(row => row.action)).toEqual(["staff.keyCreated"]);
});

test("the operator is told when the folder of a key file is open to other users", () => {
  // The mode as stat gives it for a folder: the folder bit, then owner, group and others.
  const folder = (mode: number) => 0o040000 | mode;
  for (const mode of [0o700, 0o500, 0o300, 0o000]) expect(keyFolderWarning("/home/asha/.olentra", folder(mode))).toBeNull();
  expect(keyFolderWarning("/home/asha/.olentra", folder(0o755))).toBe("Other users on this machine can look into the folder /home/asha/.olentra (mode 755). The key file itself can be read only by you. If nobody else needs that folder, close it too: chmod 700 /home/asha/.olentra");
  for (const mode of [0o750, 0o705, 0o701, 0o710, 0o711, 0o740, 0o704]) expect(keyFolderWarning("/keys", folder(mode))).toStartWith("Other users on this machine can look into the folder /keys (mode ");
  // Write access is the worse case: someone else could put another file in the key file's place.
  for (const mode of [0o777, 0o775, 0o770, 0o707, 0o720, 0o702, 0o1777]) expect(keyFolderWarning("/keys", folder(mode))).toStartWith("Other users on this machine can change what is in the folder /keys (mode ");
  expect(keyFolderWarning("/keys", folder(0o1777))).toContain("(mode 777)");
  expect(keyFolderWarning("/keys", folder(0o70))).toContain("(mode 070)");
});
