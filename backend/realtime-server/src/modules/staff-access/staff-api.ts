import type { Collection } from "mongodb";
import { errorResult, statusFor } from "../../interfaces/http/router";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isMentoring } from "../access/mentor-scope";
import { authorizeStaff, can, isAdmin } from "../access/policy";
import { STAFF_API_READS } from "./read-table";
import type { ParamSpec, ReadRule, RecordKind } from "./read-table";
import { applicationIdsIn, applicationIdsNamedIn, applyValueRules, removeNeverFields, removePaths, sliceRows } from "./redact";
import type { StaffKey, StaffKeyScope } from "./staff-keys";

/**
 * The read-only staff API behind `/staff/v1`: what an AI tool may read as one staff member.
 * The tool holds the key and can call this API directly, so the rules live here and not in the
 * tool's own server. One request goes through these steps (the comments below use the numbers):
 *
 *   0  shape: the request and its params are checked against the read table
 *   1  the key is looked up (by the routes, before this module is called)
 *   2  the staff member is read fresh; a Test-mode key needs an admin
 *   3  the method must be in the read table
 *   4  a Test-mode key is kept inside test data
 *   5  the domain runs the read and applies the person's own role, as it does for the dashboard
 *   6  private fields are removed, and a Test-mode result is proved to hold test data only
 *   7  the staff member is read again: if their access changed meanwhile, the result is dropped
 */

/**
 * The API's limits in one place. The routes apply the ones about requests, and whoami reports them all.
 * maxInFlight is applied twice for each key: the routes answer that many requests at a time, and this
 * module runs that many reads at a time, however they arrive (the reads of a batch wait their turn).
 */
export const STAFF_API_LIMITS = {
  maxBatch: 16, maxBodyBytes: 64 * 1024, maxResponseBytes: 2 * 1024 * 1024,
  readsPerMinute: 300, maxInFlight: 6, includePerTenMinutes: 20, maxSlice: 100,
} as const;

export type StaffApiResult = { data: unknown; slice?: { offset: number; limit: number; total: number } };
export type StaffApiItem = ({ ok: true } & StaffApiResult) | { ok: false; status: number; error: { code: string; message: string } };

export type WhoAmI = {
  key: { id: string; label: string; scope: StaffKeyScope; readOnly: true; expiresAt: string | null };
  staff: { name: string; role: string; roleName: string | null; admin: boolean; mentoring: boolean; permissions: string[] };
  /** Read methods this role passes the policy for. A few are also checked per record inside their service. */
  methods: string[];
  /** YYYY-MM-DD in Asia/Kolkata. */
  today: string;
  /** ISO instant. */
  now: string;
  limits: typeof STAFF_API_LIMITS;
};

export type StaffApi = {
  whoami(key: StaffKey): Promise<WhoAmI>;
  /** One read, steps 0 and 2 to 7. `request` is the parsed JSON body. Throws DomainError. */
  call(key: StaffKey, request: unknown): Promise<StaffApiResult>;
  /**
   * `requests` is the parsed `calls` array. One sign-in check before and one after for the whole
   * batch; each item goes through steps 0 and 3 to 6 on its own, and a failed item does not fail the
   * others. The results together stay within the size of one answer: a read that no longer fits
   * comes back as a failed item (413). Throws only for a bad batch shape, a failed sign-in check, or
   * access that changed while the batch ran (CONFLICT: send the batch again).
   */
  batch(key: StaffKey, requests: unknown): Promise<StaffApiItem[]>;
};

type Logger = { info: (message: string, fields?: Record<string, unknown>) => void; warn: (message: string, fields?: Record<string, unknown>) => void };
type Bag = Record<string, unknown>;
type Include = "contact" | "notes";
type Slice = { offset: number; limit: number };
/** One method of the read table, with its params ready to look up by name. */
type Listed = { name: string; rule: ReadRule; specs: Map<string, ParamSpec> };
/** A request after step 0. `listed` is null for a method outside the table: that is answered only after the sign-in check. */
type Parsed = { listed: Listed | null; params: Record<string, any>; include: Set<Include>; slice: Slice | null };
type SignedIn = { principal: Principal; staffRole: string; sessionVersion: number };

const ID = /^[A-Za-z0-9_-]{1,120}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// The zone is required: without one the same text means a different moment on a server in another time zone.
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const REQUEST_FIELDS = new Set(["method", "params", "include", "slice"]);
/**
 * Never taken from a caller, whatever a read table lists. The API sets testMode itself from the
 * key. The others make a handler write or call out: apply issues a warning, refresh calls GitHub
 * or Slack, opened records who looked, and signedFrom is consent evidence only the server may set.
 */
const NEVER_PARAMS = new Set(["testMode", "signedFrom", "apply", "refresh", "opened"]);
/** The Test-mode rules that let a read through. "refuse", and any kind this version does not know, do not. */
const TEST_VIEWS = new Set(["force", "content", "person", "record", "verify"]);
const INCLUDE_WINDOW_MS = 10 * 60_000;
// A search or a name holds no tab, line break or other control character, and the database refuses a pattern that holds a NUL.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
/** Room kept for what the routes put around a batch's results: { "ok": true, "data": { "results": [ ] } }. */
const BATCH_ENVELOPE_BYTES = 64;

const invalid = (message: string) => new DomainError("INVALID_REQUEST", message);
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
/** A caller's own text inside an error message: quoted and cut short, so an odd or huge name can't flood a reply. */
const quoted = (name: string | symbol) => JSON.stringify(String(name).slice(0, 60));
const isPlainObject = (value: unknown): value is Bag => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
/** A caller's field, only when it is the object's own: nothing is ever read through a prototype. */
const own = (bag: Bag, name: string): unknown => Object.hasOwn(bag, name) ? bag[name] : undefined;
/** Sets an own field even for a name like "__proto__", which a plain assignment would turn into the prototype. */
const put = (bag: Bag, name: string, value: unknown) => { Object.defineProperty(bag, name, { value, writable: true, enumerable: true, configurable: true }); };

// Checked by hand because Date accepts "2026-02-30" and quietly moves it into March.
function isDay(value: string) {
  if (!DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function isInstant(value: string) {
  const match = INSTANT.exec(value);
  return !!match && isDay(match[1]!) && Number.isFinite(Date.parse(value));
}

/** One param value, checked against the read table. Returns what the domain gets: text trimmed, lists copied. */
function checked(name: string, spec: ParamSpec, value: unknown): unknown {
  const label = `"${name}"`;
  switch (spec.type) {
    case "id":
      if (typeof value === "string" && ID.test(value)) return value;
      throw invalid(`${label} must be an id: 1 to 120 letters, digits, "-" or "_".`);
    case "text": {
      const text = typeof value === "string" ? value.trim() : null;
      if (text !== null && text.length <= spec.max && !CONTROL_CHARACTER.test(text)) return text;
      throw invalid(`${label} must be text of at most ${spec.max} characters, on one line and without control characters.`);
    }
    case "enum":
      if (typeof value === "string" && spec.values.includes(value)) return value;
      throw invalid(`${label} must be one of: ${spec.values.join(", ")}.`);
    case "int":
      if (typeof value === "number" && Number.isInteger(value) && value >= spec.min && value <= spec.max) return value;
      throw invalid(`${label} must be a whole number from ${spec.min} to ${spec.max}.`);
    case "bool":
      if (typeof value === "boolean") return value;
      throw invalid(`${label} must be true or false.`);
    case "day":
      if (typeof value === "string" && isDay(value)) return value;
      throw invalid(`${label} must be a date written as YYYY-MM-DD.`);
    case "instant":
      if (typeof value === "string" && isInstant(value)) return value;
      throw invalid(`${label} must be a date and time with its zone, such as 2026-01-31T09:30:00Z.`);
    case "enumList": {
      // Array.from, so a hole in the list becomes a value that fails the check instead of being skipped.
      const list = Array.isArray(value) ? Array.from(value) : null;
      if (list && list.length <= spec.max && list.every(item => typeof item === "string" && spec.values.includes(item))) return list;
      throw invalid(`${label} must be a list of at most ${spec.max} of: ${spec.values.join(", ")}.`);
    }
    default:
      // A kind of param this version does not know is refused, never passed through unchecked.
      throw invalid(`${label} cannot be checked by this version of the staff API, so it was refused.`);
  }
}

/** Null when `include` was not sent at all, which is the only form a read about no one person accepts. */
function includeOf(value: unknown): Set<Include> | null {
  if (value === undefined) return null;
  const list = Array.isArray(value) ? Array.from(value) : null;
  if (!list || !list.every(item => item === "contact" || item === "notes")) throw invalid("\"include\" must be a list holding \"contact\", \"notes\" or both.");
  return new Set(list as Include[]);
}

function sliceOf(value: unknown): Slice | null {
  if (value === undefined) return null;
  const problem = invalid(`"slice" must be { "offset": 0 or more, "limit": 1 to ${STAFF_API_LIMITS.maxSlice} }, both whole numbers.`);
  if (!isPlainObject(value) || Reflect.ownKeys(value).some(name => name !== "offset" && name !== "limit")) throw problem;
  const offset = own(value, "offset"), limit = own(value, "limit");
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw problem;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > STAFF_API_LIMITS.maxSlice) throw problem;
  return { offset, limit };
}

/**
 * The result as it would travel over the WebSocket (dates as ISO text, undefined fields gone).
 * It is also a private copy, so nothing done to it can reach an object the domain still holds.
 */
function asJson(value: unknown): unknown {
  const text = JSON.stringify(value);
  return text === undefined ? null : JSON.parse(text);
}

/** certificate.verify for a Test-mode key: only "this is a test certificate" or "no such certificate" may pass. */
const isTestVerdict = (data: unknown) => isPlainObject(data) && (data.test === true || (data.valid === false && (data.recipient === undefined || data.recipient === null || data.recipient === "")));

/** The calendar day in India (UTC+05:30, no daylight saving): the day the dashboard works in. */
const indiaDay = (at: Date) => new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);

const isStaff = (principal: Principal | null): principal is Principal & { staffRole: string } =>
  !!principal && principal.role === "company" && typeof principal.staffRole === "string" && principal.staffRole !== "";
/** Anything but a plainly real key gets the Test-mode wall, so a scope this code can't read is never treated as real. */
const isTestKey = (key: StaffKey) => key.scope !== "real";

/** Runs `run` over the items, at most `atOnce` at a time, and keeps their order. `run` must not reject. */
async function inOrder<T, R>(items: readonly T[], atOnce: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const index = next++; results[index] = await run(items[index]!); } };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
  return results;
}

/** HTTP status for anything the staff API or the domain throws. */
export function staffApiStatus(error: unknown): number {
  if (error instanceof DomainError && error.code === "TEST_SCOPE") return 403;
  if (error instanceof DomainError && error.code === "RESPONSE_TOO_LARGE") return 413;
  return statusFor(error);
}

export function createStaffApi({ account, execute, collection, now = () => new Date(), logger, reads = STAFF_API_READS }: {
  /** `domain.account`: the person as they are right now, or null. */
  account: (userId: string) => Promise<Principal | null>;
  /** `domain.execute`. */
  execute: (method: string, params: Record<string, any>, actor: Principal | null, key?: string) => Promise<any>;
  /** `domain.collection`: adds the "intern_" prefix. */
  collection: (name: string) => Collection<any>;
  now?: () => Date;
  logger?: Logger;
  /** Defaults to STAFF_API_READS; tests may pass a small table. */
  reads?: Readonly<Record<string, ReadRule>>;
}): StaffApi {
  // A Map of the table's own entries, so "constructor" or "__proto__" is just a method that isn't listed.
  const table = new Map<string, Listed>(Object.entries(reads).map(([name, rule]) => [name, { name, rule, specs: new Map(Object.entries(rule.params)) }]));
  const applications = collection("applications"), projects = collection("projects"), teams = collection("teams"), tasks = collection("tasks");
  const series = collection("attendance_series"), sessions = collection("attendance_sessions"), handIns = collection("applicant_assignments");
  /** When each key last asked for contact details or notes. Kept in memory: a restart only resets the count. */
  const includeReads = new Map<string, number[]>();
  /** Per key: how many of its reads run right now, and the ones waiting for a place, first come first. */
  const turns = new Map<string, { running: number; waiting: (() => void)[] }>();

  /**
   * Runs `read` when this key has a free place. One key's single calls and the items of all its
   * batches share the same places, so six batches at once are still six reads at a time, not
   * thirty-six: these reads share the server and its database connections with the public portal.
   */
  async function inTurn<T>(key: StaffKey, read: () => Promise<T>): Promise<T> {
    const places = turns.get(key.id) ?? { running: 0, waiting: [] };
    turns.set(key.id, places);
    if (places.running < STAFF_API_LIMITS.maxInFlight) places.running++;
    else await new Promise<void>(free => places.waiting.push(free));
    try { return await read(); }
    finally {
      // A place is handed straight to the read that waited longest, so one that arrives in between cannot take it.
      const next = places.waiting.shift();
      if (next) next();
      else if (--places.running === 0) turns.delete(key.id);
    }
  }

  // ---- Step 0: shape ----

  /** A new object holding only names the read table lists, each value checked. The caller's own object is never passed on. */
  function paramsFor(listed: Listed, sent: Bag | undefined): Record<string, any> {
    const params: Record<string, any> = {};
    for (const name of sent ? Reflect.ownKeys(sent) : []) {
      if (name === "testMode") throw invalid("\"testMode\" cannot be sent. Each key is for real data or for Test mode, and the staff API applies that itself.");
      const spec = typeof name === "string" && !NEVER_PARAMS.has(name) ? listed.specs.get(name) : undefined;
      if (typeof name !== "string" || !spec) {
        const names = [...listed.specs.keys()].filter(known => !NEVER_PARAMS.has(known));
        throw invalid(`${quoted(name)} is not a param of ${listed.name}. ${names.length ? `It takes: ${names.join(", ")}.` : "It takes no params."}`);
      }
      put(params, name, checked(name, spec, sent![name]));
    }
    for (const name of listed.rule.required || []) if (!Object.hasOwn(params, name) || params[name] === "") throw invalid(`${listed.name} needs "${name}".`);
    return params;
  }

  function parse(request: unknown): Parsed {
    if (!isPlainObject(request)) throw invalid("Send one JSON object with a \"method\" and, when the read takes any, \"params\".");
    for (const name of Reflect.ownKeys(request)) if (typeof name !== "string" || !REQUEST_FIELDS.has(name)) throw invalid(`${quoted(name)} is not part of a request. Send only method, params, include and slice.`);
    const method = own(request, "method"), sent = own(request, "params");
    if (typeof method !== "string") throw invalid("Name the read in \"method\", for example \"application.list\".");
    if (sent !== undefined && !isPlainObject(sent)) throw invalid("\"params\" must be a JSON object of named values. Leave it out when the read takes none.");
    const include = includeOf(own(request, "include")), slice = sliceOf(own(request, "slice"));
    const listed = table.get(method);
    if (!listed) return { listed: null, params: {}, include: new Set(), slice: null };
    const params = paramsFor(listed, sent), person = listed.rule.person;
    if (include && !person) throw invalid(`${listed.name} does not take "include". Contact details and notes come only with a read about one person.`);
    if (include?.size && !Object.hasOwn(params, person!)) throw invalid(`Send "${person}" together with "include", so it is clear whose details are wanted.`);
    if (slice && listed.rule.rows === undefined) throw invalid(`${listed.name} does not take "slice". Leave it out: "slice" is only for lists that have no pages of their own.`);
    return { listed, params, include: include || new Set(), slice };
  }

  // ---- Steps 2 and 7: the staff member, read fresh each time ----

  const noStaff = (message: string) => new DomainError("UNAUTHENTICATED", message);
  const notAdmin = () => new DomainError("FORBIDDEN", "A Test-mode key works only while its account is an internship admin. Use a regular key, or ask an admin to restore the role.");

  async function signIn(key: StaffKey): Promise<SignedIn> {
    const principal = await account(key.accountId);
    if (!isStaff(principal)) throw noStaff("This key's staff account is disabled or has no role. Ask an internship admin to restore the account, or create a key for an active one.");
    // The domain honours testMode for admins only: for anyone else it would quietly answer with real data.
    if (isTestKey(key) && !isAdmin(principal)) throw notAdmin();
    return { principal, staffRole: principal.staffRole, sessionVersion: principal.sessionVersion };
  }

  /**
   * The read took time. If the person was disabled or their access changed meanwhile, what was
   * read is not handed out. Changed access is answered CONFLICT (409) and not as a failed sign-in
   * (401): the key still works, and the same request sent again runs with the access the person has now.
   */
  async function recheck(key: StaffKey, before: SignedIn) {
    const principal = await account(key.accountId);
    if (!isStaff(principal)) throw noStaff("This key's staff account was disabled or lost its role while the request ran, so nothing was returned. Ask an internship admin to restore the account.");
    if (isTestKey(key) && !isAdmin(principal)) throw notAdmin();
    // An edit to the role's permissions raises sessionVersion as well, so these two cover every change of access.
    if (principal.staffRole !== before.staffRole || principal.sessionVersion !== before.sessionVersion) throw new DomainError("CONFLICT", "This staff account's access changed while the request ran, so nothing was returned. Ask again.");
  }

  // ---- Step 4: the Test-mode wall ----

  const noTestView = (method: string) => new DomainError("TEST_SCOPE", `A Test-mode key cannot use ${method}: it has no view limited to test accounts. Use a regular key for it.`);
  const notTestData = () => new DomainError("TEST_SCOPE", "A Test-mode key opens test accounts and their records only. Check the id, or use a regular key for real records.");

  const isTestPerson = async (id: unknown) => typeof id === "string" && ID.test(id) && Boolean(await applications.findOne({ _id: id, test: true }, { projection: { _id: 1 } }));

  /**
   * True only for a list that is not empty and holds nothing but test accounts. The portal calls
   * a project or team "test" when any member is one; here every member must be, and an id with no
   * application behind it counts as not proven.
   */
  async function allTestPeople(ids: unknown) {
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === "string" && ID.test(id))) return false;
    const unique = [...new Set(ids as string[])];
    const found = await applications.find({ _id: { $in: unique }, test: true }, { projection: { _id: 1 } }).toArray();
    return found.length === unique.length;
  }

  const isTestSeries = async (id: unknown) => typeof id === "string" && ID.test(id) && Boolean(await series.findOne({ _id: id, audience: "test" }, { projection: { _id: 1 } }));

  /** Looks the record up and decides from its own stored marker, never from anything the caller says about it. */
  async function isTestRecord(kind: RecordKind, id: unknown): Promise<boolean> {
    if (typeof id !== "string" || !ID.test(id)) return false;
    switch (kind) {
      case "project": {
        const row = await projects.findOne({ _id: id }, { projection: { test: 1, team: 1 } });
        return !!row && (row.test === true || await allTestPeople(row.team));
      }
      case "team": {
        const row = await teams.findOne({ _id: id }, { projection: { test: 1, members: 1 } });
        return !!row && (row.test === true || await allTestPeople(row.members));
      }
      case "series":
        return isTestSeries(id);
      case "session": {
        const row = await sessions.findOne({ _id: id }, { projection: { seriesId: 1 } });
        return !!row && await isTestSeries(row.seriesId);
      }
      case "task": {
        const row = await tasks.findOne({ _id: id }, { projection: { applicationId: 1 } });
        return !!row && await isTestPerson(row.applicationId);
      }
      case "handIn": {
        const row = await handIns.findOne({ _id: id }, { projection: { applicationId: 1 } });
        return !!row && await isTestPerson(row.applicationId);
      }
      default:
        return false;
    }
  }

  /** Every check here runs before the read, so a refusal never reaches the domain. */
  async function keepInTestMode(listed: Listed, params: Record<string, any>) {
    const rule = listed.rule.test;
    if (!rule || !TEST_VIEWS.has(rule.kind)) throw noTestView(listed.name);
    // Boolean true: the domain reads the text "true" as "real data".
    if (rule.kind === "force") put(params, "testMode", true);
    if (rule.kind === "person" && !await isTestPerson(own(params, rule.param))) throw notTestData();
    if (rule.kind === "record" && !await isTestRecord(rule.record, own(params, rule.param))) throw notTestData();
    // Some list reads drop their own real/test filter when one of these ids is given, so the id itself must be test data.
    for (const [name, check] of Object.entries(listed.rule.testParams || {})) {
      if (!Object.hasOwn(params, name)) continue;
      const proven = check.kind === "person" ? await isTestPerson(params[name]) : check.kind === "record" ? await isTestRecord(check.record, params[name]) : false;
      if (!proven) throw notTestData();
    }
  }

  /**
   * The proof after the read, whatever the handler did: no application id anywhere in what a
   * Test-mode key is about to get may belong to a real application. Ids are found in two ways:
   * by their shape anywhere in the text (also inside a link, or as the key of a map), and under
   * the keys applicationId and applicationIds, whatever they look like. One query covers them all.
   */
  async function proveTestOnly(key: StaffKey, method: string, data: unknown, text: string) {
    const ids = [...new Set([...applicationIdsIn(text), ...applicationIdsNamedIn(data)])];
    if (!ids.length) return;
    const real = await applications.findOne({ _id: { $in: ids }, test: { $ne: true } }, { projection: { _id: 1 } });
    if (!real) return;
    logger?.warn("Staff API Test-mode wall stopped a result", { keyId: key.id, method });
    throw new DomainError("TEST_SCOPE", "This result holds data from outside Test mode, so it was not returned. Use a regular key for real records.");
  }

  // ---- Contact details and notes: a small budget per key, and a log line for each read ----

  function countInclude(key: StaffKey, listed: Listed, params: Record<string, any>) {
    const at = now().getTime(), floor = at - INCLUDE_WINDOW_MS;
    const recent = (includeReads.get(key.id) || []).filter(time => time > floor);
    includeReads.set(key.id, recent);
    if (recent.length >= STAFF_API_LIMITS.includePerTenMinutes) {
      logger?.warn("Staff API include limit reached", { keyId: key.id, method: listed.name });
      throw new DomainError("RATE_LIMITED", `This key has asked for contact details or notes ${STAFF_API_LIMITS.includePerTenMinutes} times in 10 minutes, which is the limit. Wait a few minutes, then ask again.`);
    }
    recent.push(at);
    // Keys that stopped asking are forgotten, so the map stays as small as the set of keys in use.
    if (includeReads.size > 200) for (const [id, times] of includeReads) if (!times.length || times[times.length - 1]! <= floor) includeReads.delete(id);
    // Who was looked up, never what came back.
    logger?.info("Staff API read with include", { keyId: key.id, method: listed.name, applicationId: params[listed.rule.person!] });
  }

  // ---- Steps 3 to 6: one read ----

  /** `bytes` is the size of the result's data as JSON, so a batch can add its reads up without serialising them again. */
  async function readOne(key: StaffKey, who: SignedIn, { listed, params, include, slice }: Parsed): Promise<{ result: StaffApiResult; bytes: number }> {
    // Step 3. One answer for every method outside the table, whatever the role: the table is all that keeps writes out.
    if (!listed) throw new DomainError("FORBIDDEN", "This is not available through the read-only staff API.");
    const { rule } = listed, testKey = isTestKey(key);
    // Step 4. A real key never sends testMode (step 0 refuses it), so the domain answers with real data.
    if (testKey) await keepInTestMode(listed, params);
    if (include.size) countInclude(key, listed, params);
    // Step 5. Reads need no request key, so the empty one is passed.
    const result: unknown = await execute(listed.name, params, who.principal, "");
    // Step 6.
    let data = asJson(result);
    if (testKey && rule.test.kind === "verify" && !isTestVerdict(data)) throw notTestData();
    data = applyValueRules(removePaths(removeNeverFields(data), rule.drop), rule.dropByValue);
    if (testKey) data = removePaths(data, rule.dropForTest);
    if (!include.has("contact")) data = removePaths(data, rule.contact);
    if (!include.has("notes")) data = applyValueRules(removePaths(data, rule.notes), rule.notesByValue);
    let text = JSON.stringify(data);
    if (testKey) await proveTestOnly(key, listed.name, data, text);
    const page = slice && rule.rows !== undefined ? sliceRows(data, rule.rows, slice) : null;
    if (page) { data = page.value; text = JSON.stringify(data); }
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > STAFF_API_LIMITS.maxResponseBytes) throw new DomainError("RESPONSE_TOO_LARGE", "The result is too large. Narrow by batch or schedule, or ask for a smaller page.");
    return { result: page ? { data, slice: page.slice } : { data }, bytes };
  }

  /**
   * A batch is answered in one piece, so its results together must fit the limit one answer has.
   * They are kept in the order they were asked for. A read that no longer fits is answered "too
   * large" in its place, so the reads before it still arrive and the caller knows which to ask for again.
   */
  function fitOneAnswer(reads: { item: StaffApiItem; bytes: number }[]): StaffApiItem[] {
    const megabytes = STAFF_API_LIMITS.maxResponseBytes / (1024 * 1024);
    const leftOut = (): StaffApiItem => ({ ok: false, status: 413, error: { code: "RESPONSE_TOO_LARGE", message: `The results of this batch together are larger than ${megabytes} MB, so this read was left out. Ask for it again on its own, or in a smaller batch.` } });
    // Every place is first counted as "left out" (with its comma), so whatever is left out is sure to fit.
    const place = bytesOf(leftOut()) + 1;
    let room = STAFF_API_LIMITS.maxResponseBytes - BATCH_ENVELOPE_BYTES - reads.length * place;
    return reads.map(({ item, bytes }) => {
      const more = bytes + 1 - place;
      if (more > room) return leftOut();
      room -= more;
      return item;
    });
  }

  // ---- The three entry points ----

  /** The policy, plus the three checks that sit inside services where the policy lists no permission. */
  function mayUse(method: string, principal: Principal): boolean {
    try { authorizeStaff(method, {}, principal); } catch { return false; }
    if (method === "template.list") return isAdmin(principal) || (principal.permissions || []).some(permission => permission.startsWith("messages."));
    if (method === "checkin.list") return can(principal, "interns.read");
    // The service also wants the team to be one this mentor mentors; that is decided per team, at the read.
    if (method === "attendance.standup.get" || method === "attendance.standup.session") return isAdmin(principal) || (isMentoring(principal) && (can(principal, "teams.read") || can(principal, "projects.read")));
    return true;
  }

  async function whoami(key: StaffKey): Promise<WhoAmI> {
    const { principal, staffRole } = await signIn(key);
    const at = now(), testKey = isTestKey(key);
    return {
      key: { id: key.id, label: key.label, scope: key.scope, readOnly: true, expiresAt: key.expiresAt ? key.expiresAt.toISOString() : null },
      staff: { name: principal.name, role: staffRole, roleName: principal.staffRoleName ?? null, admin: isAdmin(principal), mentoring: isMentoring(principal), permissions: [...(principal.permissions || [])] },
      methods: [...table.values()].filter(listed => (!testKey || TEST_VIEWS.has(listed.rule.test?.kind)) && mayUse(listed.name, principal)).map(listed => listed.name),
      today: indiaDay(at), now: at.toISOString(), limits: STAFF_API_LIMITS,
    };
  }

  async function call(key: StaffKey, request: unknown): Promise<StaffApiResult> {
    const parsed = parse(request);
    const who = await signIn(key);
    const { result } = await inTurn(key, () => readOne(key, who, parsed));
    await recheck(key, who);
    return result;
  }

  async function batch(key: StaffKey, requests: unknown): Promise<StaffApiItem[]> {
    if (!Array.isArray(requests) || !requests.length || requests.length > STAFF_API_LIMITS.maxBatch) throw invalid(`"calls" must be a list of 1 to ${STAFF_API_LIMITS.maxBatch} requests. Split a longer list into several batches.`);
    const who = await signIn(key);
    // No more workers than the key has places: the rest of the batch would only stand in line.
    const reads = await inOrder(Array.from(requests), STAFF_API_LIMITS.maxInFlight, async (request): Promise<{ item: StaffApiItem; bytes: number }> => {
      let method: string | undefined;
      try {
        const parsed = parse(request);
        method = parsed.listed?.name;
        const { result, bytes } = await inTurn(key, () => readOne(key, who, parsed));
        // The item's size is its data, already measured, plus what stands around it ("null" holds the data's place).
        return { item: { ok: true, ...result }, bytes: bytes + bytesOf({ ok: true, ...result, data: null }) - 4 };
      } catch (error) {
        const status = staffApiStatus(error);
        // The caller gets only a general message for these, so the cause is kept here.
        if (status >= 500) logger?.warn("Staff API batch read failed", { keyId: key.id, method, error });
        const item: StaffApiItem = { ok: false, status, error: errorResult(error) };
        return { item, bytes: bytesOf(item) };
      }
    });
    // One check for the whole batch: if it fails, the error is thrown and none of the items is returned.
    await recheck(key, who);
    return fitOneAnswer(reads);
  }

  return { whoami, call, batch };
}
