import { expect, test } from "bun:test";
import { MongoError } from "mongodb";
import { memoryDb } from "./memory-db";
import { DomainError } from "../../src/shared/errors";
import type { Principal } from "../../src/shared/principal";
import { authorizeStaff } from "../../src/modules/access/policy";
import { STAFF_API_READS, type ParamSpec, type ReadRule, type ValueRule } from "../../src/modules/staff-access/read-table";
import { NEVER_KEYS, applicationIdsIn, applicationIdsNamedIn, applyValueRules, removeNeverFields, removePaths, sliceRows } from "../../src/modules/staff-access/redact";
import { STAFF_API_LIMITS, createStaffApi, staffApiStatus } from "../../src/modules/staff-access/staff-api";
import type { StaffKey } from "../../src/modules/staff-access/staff-keys";

// No database: the account lookup, the domain and the collections are fakes, and a spy records
// every call that reaches the domain. The tables below are small stand-ins for the real read table.

// Application ids as the portal makes them: "OL-" and a random UUID. All invented.
const TEST_APP = "OL-11111111-aaaa-4111-8111-1111111111aa", TEST_APP_2 = "OL-22222222-bbbb-4222-8222-2222222222bb";
const REAL_APP = "OL-99999999-cccc-4999-8999-9999999999cc", NO_SUCH_APP = "OL-00000000-dddd-4000-8000-0000000000dd";
// Ids of another shape, as rows brought in from an older system might carry. Today's code makes only the shape above.
const OLD_TEST_APP = "APP-2019-0007", OLD_REAL_APP = "APP-2019-0042";

const admin: Principal = { id: "ACC-admin", role: "company", name: "Asha Admin", email: "asha@example.com", applicationId: null, sessionVersion: 3, staffRole: "admin", staffRoleName: "Admin", permissions: [] };
const reviewer: Principal = { ...admin, id: "ACC-reviewer", name: "Ravi Reviewer", email: "ravi@example.com", staffRole: "reviewer", staffRoleName: "Reviewer", permissions: ["applications.read"] };
const mentor: Principal = { ...admin, id: "ACC-mentor", name: "Meera Mentor", email: "meera@example.com", staffRole: "mentor", staffRoleName: "Mentor", permissions: ["interns.read", "projects.summary", "projects.read", "tasks.read", "teams.read"], mentoring: true };
const messenger: Principal = { ...admin, id: "ACC-messenger", name: "Mohan Messenger", email: "mohan@example.com", staffRole: "ROLE-messenger", staffRoleName: "Messenger", permissions: ["applications.read", "messages.applicants"] };

const realKey: StaffKey = { id: "STK-real", accountId: admin.id, label: "Asha's laptop", scope: "real", readOnly: true, expiresAt: new Date("2027-01-31T00:00:00.000Z"), tokenHint: "abcd" };
const testKey: StaffKey = { ...realKey, id: "STK-test", label: "Test mode", scope: "test", expiresAt: null };
const keyOf = (principal: Principal, scope: "real" | "test" = "real"): StaffKey => ({ ...realKey, id: `STK-${principal.id}-${scope}`, accountId: principal.id, scope });

const id = { type: "id" } as const, page = { type: "int", min: 1, max: 100000 } as const, pageSize = { type: "int", min: 1, max: 100 } as const;
const schedule = { type: "enum", values: ["full_time", "part_time"] } as const;
const READS: Record<string, ReadRule> = {
  "application.list": {
    params: { page, pageSize, schedule, search: { type: "text", max: 120 }, bookmarked: { type: "bool" }, dateFrom: { type: "day" } },
    test: { kind: "force" }, contact: ["items.*.phone", "items.*.location"], notes: ["items.*.notes"],
  },
  "application.get": { params: { id }, required: ["id"], test: { kind: "person", param: "id" }, person: "id", contact: ["phone", "location"], notes: ["notes", "history.*.staffNote"] },
  "offer.list": { params: { status: { type: "enumList", values: ["Open", "Accepted", "Declined"], max: 3 }, page, pageSize }, test: { kind: "force" }, drop: ["items.*.receipt.signature"] },
  "email.log": { params: { q: { type: "text", max: 120 } }, test: { kind: "refuse" } },
  "email.progress": { params: { since: { type: "instant" } }, test: { kind: "refuse" } },
  "program.list": { params: {}, test: { kind: "content" }, dropForTest: ["items.*.applications", "items.*.interns"] },
  "program.get": { params: { id }, required: ["id"], test: { kind: "content" }, drop: ["media"] },
  "certificate.verify": { params: { number: id }, required: ["number"], test: { kind: "verify" } },
  "task.list": { params: { page, pageSize, projectId: id, applicationId: id }, test: { kind: "force" }, testParams: { applicationId: { kind: "person" } } },
  "submission.list": { params: { taskId: id, applicationId: id }, test: { kind: "force" }, testParams: { taskId: { kind: "record", record: "task" }, applicationId: { kind: "person" } } },
  "project.list": { params: { id, applicationId: id, page, pageSize }, test: { kind: "force" }, testParams: { id: { kind: "record", record: "project" }, applicationId: { kind: "person" } } },
  "project.plan.get": { params: { projectId: id }, required: ["projectId"], test: { kind: "record", param: "projectId", record: "project" } },
  "team.get": { params: { id }, required: ["id"], test: { kind: "record", param: "id", record: "team" } },
  "attendance.sessions": { params: { id, limit: { type: "int", min: 1, max: 120 } }, required: ["id"], test: { kind: "record", param: "id", record: "series" } },
  "attendance.session": { params: { sessionId: id }, required: ["sessionId"], test: { kind: "record", param: "sessionId", record: "session" } },
  "attendance.report": { params: { seriesId: id, from: { type: "day" }, to: { type: "day" } }, test: { kind: "force" }, testParams: { seriesId: { kind: "record", record: "series" } } },
  "publicAssignment.aiReview": { params: { id }, required: ["id"], test: { kind: "record", param: "id", record: "handIn" } },
  "onboarding.pending": { params: { schedule, batch: { type: "text", max: 120 } }, test: { kind: "force" }, rows: "items" },
  "template.list": { params: {}, test: { kind: "content" } },
  "checkin.list": { params: { applicationId: id }, required: ["applicationId"], test: { kind: "person", param: "applicationId" } },
  "attendance.standup.get": { params: { teamId: id }, required: ["teamId"], test: { kind: "record", param: "teamId", record: "team" } },
  "attendance.standup.session": { params: { teamId: id, sessionId: id }, required: ["teamId", "sessionId"], test: { kind: "record", param: "teamId", record: "team" } },
  "program.batches": { params: {}, test: { kind: "force" } },
};
const FORCE_READS = Object.keys(READS).filter(name => READS[name]!.test.kind === "force");

type Executed = { method: string; params: Record<string, any>; actor: Principal | null; key: string | undefined };
type Result = unknown | ((params: Record<string, any>, actor: Principal | null) => unknown);

function setup(options: { reads?: Record<string, ReadRule>; results?: Record<string, Result>; now?: () => Date } = {}) {
  const db = memoryDb();
  const seed = (name: string, rows: Record<string, unknown>[]) => { for (const row of rows) void db.collection(name).insertOne(row); };
  seed("applications", [{ _id: TEST_APP, name: "Tara Test", test: true }, { _id: TEST_APP_2, name: "Tejas Test", test: true }, { _id: REAL_APP, name: "Rhea Real" }, { _id: OLD_TEST_APP, name: "Tanvi Test", test: true }, { _id: OLD_REAL_APP, name: "Rohan Real" }]);
  seed("projects", [
    { _id: "PRJ-flag", test: true, team: [] }, { _id: "PRJ-team", team: [TEST_APP, TEST_APP_2] }, { _id: "PRJ-mixed", team: [TEST_APP, REAL_APP] },
    { _id: "PRJ-real", team: [REAL_APP] }, { _id: "PRJ-empty", team: [] }, { _id: "PRJ-gone", team: [TEST_APP, NO_SUCH_APP] },
  ]);
  seed("teams", [
    { _id: "TEAM-flag", test: true, members: [] }, { _id: "TEAM-members", members: [TEST_APP, TEST_APP_2] }, { _id: "TEAM-mixed", members: [TEST_APP, REAL_APP] },
    { _id: "TEAM-real", members: [REAL_APP] }, { _id: "TEAM-empty", members: [] }, { _id: "TEAM-gone", members: [NO_SUCH_APP] },
  ]);
  seed("attendance_series", [{ _id: "ATS-test", audience: "test" }, { _id: "ATS-real", audience: "real" }, { _id: "ATS-plain" }]);
  seed("attendance_sessions", [{ _id: "SES-test", seriesId: "ATS-test" }, { _id: "SES-real", seriesId: "ATS-real" }, { _id: "SES-orphan", seriesId: "ATS-missing" }]);
  seed("tasks", [{ _id: "TASK-test", applicationId: TEST_APP }, { _id: "TASK-real", applicationId: REAL_APP }]);
  seed("applicant_assignments", [{ _id: "PAS-test", applicationId: TEST_APP }, { _id: "PAS-real", applicationId: REAL_APP }]);

  // Only the two read calls exist here, so any attempt by the staff API to write would throw.
  const lookups: { collection: string; filter: any }[] = [];
  const collection = (name: string): any => ({
    findOne: async (filter: any) => { lookups.push({ collection: name, filter }); return db.collection(name).findOne(filter); },
    find: (filter: any) => { lookups.push({ collection: name, filter }); return db.collection(name).find(filter); },
  });
  const accounts = new Map<string, Principal | null>([admin, reviewer, mentor, messenger].map(principal => [principal.id, principal]));
  let accountReads = 0;
  const account = async (userId: string) => { accountReads++; const found = accounts.get(userId); return found ? { ...found } : null; };
  const executed: Executed[] = [], results: Record<string, Result> = { ...options.results };
  const execute = async (method: string, params: Record<string, any>, actor: Principal | null, key?: string) => {
    executed.push({ method, params, actor, key });
    const result = results[method];
    return typeof result === "function" ? result(params, actor) : result === undefined ? { ok: true } : result;
  };
  const logs: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
  const logger = { info: (message: string, fields?: Record<string, unknown>) => { logs.push({ level: "info", message, fields }); }, warn: (message: string, fields?: Record<string, unknown>) => { logs.push({ level: "warn", message, fields }); } };
  // `reads: undefined` leaves the option out, so the API falls back to the real table.
  const api = createStaffApi({ account, execute, collection, logger, reads: "reads" in options ? options.reads : READS, now: options.now });
  return { api, accounts, executed, results, logs, lookups, accountReads: () => accountReads };
}

async function refused(promise: Promise<unknown>, code: string, message?: RegExp | string): Promise<DomainError> {
  const error = await promise.then(() => null, caught => caught);
  expect(error).toBeInstanceOf(DomainError);
  expect(`${error.code}: ${error.message}`).toStartWith(`${code}: `);
  if (typeof message === "string") expect(error.message).toBe(message); else if (message) expect(error.message).toMatch(message);
  return error;
}
const NOT_AVAILABLE = "This is not available through the read-only staff API.";
/** Lets promises and timers run until something that was started has got where the test expects it. */
const until = async (ready: () => boolean) => { for (let turn = 0; turn < 500 && !ready(); turn++) await Bun.sleep(1); expect(ready()).toBe(true); };

// ---- Step 0: shape ----

test("a request that is not a plain JSON object is refused before the account is read", async () => {
  const { api, executed, accountReads } = setup();
  class Request { method = "program.list"; }
  const bareList = Object.setPrototypeOf([{ method: "program.list" }], null);
  for (const request of [null, undefined, [], [{ method: "program.list" }], bareList, "program.list", 7, true, new Date(), new Map(), new Request(), Object.create({ method: "program.list" })]) {
    await refused(api.call(realKey, request), "INVALID_REQUEST", /one JSON object/);
  }
  for (const method of [undefined, null, 5, ["program.list"], { name: "program.list" }]) await refused(api.call(realKey, { method }), "INVALID_REQUEST", /"method"/);
  await refused(api.call(realKey, { method: "program.list", testMode: true }), "INVALID_REQUEST", /"testMode" is not part of a request/);
  await refused(api.call(realKey, { method: "program.list", page: 2 }), "INVALID_REQUEST", /"page" is not part of a request/);
  // The shape is judged first, also for a method that is not in the table.
  await refused(api.call(realKey, { method: "application.update", params: null }), "INVALID_REQUEST", /"params" must be a JSON object/);
  await refused(api.call(realKey, { method: "application.update", include: "contact" }), "INVALID_REQUEST", /"include" must be a list/);
  await refused(api.call(realKey, { method: "application.update", slice: { limit: 0 } }), "INVALID_REQUEST", /"slice" must be/);
  expect(executed).toEqual([]);
  expect(accountReads()).toBe(0);
});

test("params must be a plain object or be left out", async () => {
  const { api, executed } = setup();
  class Params { id = "A1"; }
  for (const params of [null, [], ["A1"], Object.setPrototypeOf(["A1"], Object.prototype), "id=A1", 5, true, new Params(), Object.create({ id: "A1" })]) {
    await refused(api.call(realKey, { method: "application.get", params }), "INVALID_REQUEST", /"params" must be a JSON object/);
  }
  expect(executed).toEqual([]);
  await api.call(realKey, { method: "program.list" });
  await api.call(realKey, { method: "program.list", params: {} });
  // An object without a prototype is as plain as one can be.
  await api.call(realKey, { method: "application.get", params: Object.assign(Object.create(null), { id: "A1" }) });
  expect(executed.map(call => call.params)).toEqual([{}, {}, { id: "A1" }]);
});

test("every kind of param is checked, and the message names the param", async () => {
  const { api, executed, accountReads, lookups } = setup();
  const long = "x".repeat(121);
  const bad: [string, Record<string, unknown>, string][] = [
    // id
    ...["", long, "has space", "a/b", "a.b", "abc\n", "$ne", 5, null, true, ["A1"], { $ne: "" }, { $regex: ".*" }].map(value => ["application.get", { id: value }, "id"] as [string, Record<string, unknown>, string]),
    // text
    ...[5, null, false, long, ["a"], { $regex: ".*" }].map(value => ["application.list", { search: value }, "search"] as [string, Record<string, unknown>, string]),
    // enum: an exact match only
    ...["FULL_TIME", "full_time ", "", 1, null, ["full_time"]].map(value => ["application.list", { schedule: value }, "schedule"] as [string, Record<string, unknown>, string]),
    // int: a real whole number in range
    ...[0, 100001, 1.5, -1, "2", NaN, Infinity, null, true, [1]].map(value => ["application.list", { page: value }, "page"] as [string, Record<string, unknown>, string]),
    ["application.list", { pageSize: 101 }, "pageSize"],
    // bool: a real boolean
    ...["true", 1, 0, null].map(value => ["application.list", { bookmarked: value }, "bookmarked"] as [string, Record<string, unknown>, string]),
    // day
    ...["2026-02-30", "2026-13-01", "2026-1-05", "20260105", "2026-01-05T00:00:00Z", " 2026-01-05", 20260105, null].map(value => ["application.list", { dateFrom: value }, "dateFrom"] as [string, Record<string, unknown>, string]),
    // instant
    ...["2026-01-05", "2026-01-05T10:00:00", "2026-02-30T10:00:00Z", "2026-01-05T24:00:00Z", "2026-01-05T10:60:00Z", "2026-01-05 10:00:00Z", "yesterday", 1767607200000, null].map(value => ["email.progress", { since: value }, "since"] as [string, Record<string, unknown>, string]),
    // enumList
    ...["Open", ["Open", "Nope"], ["Open", "Accepted", "Declined", "Open"], [1], [["Open"]], [, "Open"], { 0: "Open" }, null].map(value => ["offer.list", { status: value }, "status"] as [string, Record<string, unknown>, string]),
    // required, and names the table does not list
    ["application.get", {}, "id"],
    ["attendance.standup.session", { teamId: "TEAM-1" }, "sessionId"],
    ["application.get", { id: "A1", taskId: "T1" }, "taskId"],
    ["program.list", { batch: "Batch 1" }, "batch"],
  ];
  for (const [method, params, name] of bad) {
    const error = await refused(api.call(realKey, { method, params }), "INVALID_REQUEST");
    expect(error.message).toContain(`"${name}"`);
  }
  await refused(api.call(realKey, { method: "application.get" }), "INVALID_REQUEST", "application.get needs \"id\".");
  await refused(api.call(realKey, { method: "application.get", params: { id: "A1", rows: true } }), "INVALID_REQUEST", "\"rows\" is not a param of application.get. It takes: id.");
  await refused(api.call(realKey, { method: "program.list", params: { id: "A1" } }), "INVALID_REQUEST", "\"id\" is not a param of program.list. It takes no params.");
  // A huge or odd name is quoted and cut, never echoed whole.
  expect((await refused(api.call(realKey, { method: "program.list", params: { ["n".repeat(5000)]: 1 } }), "INVALID_REQUEST")).message.length).toBeLessThan(200);
  expect(executed).toEqual([]);
  expect(lookups).toEqual([]);
  expect(accountReads()).toBe(0);
  // Text that is only spaces does not count as given when the read needs it; where it is optional it arrives empty.
  const named = setup({ reads: { "named.read": { params: { name: { type: "text", max: 20 }, note: { type: "text", max: 20 } }, required: ["name"], test: { kind: "content" } } } });
  for (const name of ["", "   "]) await refused(named.api.call(realKey, { method: "named.read", params: { name } }), "INVALID_REQUEST", "named.read needs \"name\".");
  await named.api.call(realKey, { method: "named.read", params: { name: " Batch 1 ", note: "  " } });
  expect(named.executed.map(call => call.params)).toEqual([{ name: "Batch 1", note: "" }]);
});

test("text with a control character in it is refused, so none can reach a search pattern", async () => {
  const { api, executed, accountReads } = setup();
  // NUL is the one the database refuses inside a pattern; the others have no place in a search or a name either.
  for (const value of ["a\u0000b", "\u0000", "tara\tbose", "line one\nline two", "line one\r\nline two", "\u001b[31mred", "del\u007f", "bell\u0007"]) {
    await refused(api.call(realKey, { method: "application.list", params: { search: value } }), "INVALID_REQUEST", "\"search\" must be text of at most 120 characters, on one line and without control characters.");
    await refused(api.call(testKey, { method: "onboarding.pending", params: { batch: value } }), "INVALID_REQUEST", /"batch" must be text/);
    expect((await api.batch(realKey, [{ method: "email.log", params: { q: value } }])).map(item => item.ok ? 200 : item.status)).toEqual([400]);
  }
  expect(executed).toEqual([]);
  expect(accountReads()).toBe(2 * 8);
  // White space at the ends goes with the trim, as before, and letters of any script are text like any other.
  for (const [sent, arrives] of [["\n tara \t", "tara"], ["Zoë Ünal", "Zoë Ünal"], ["田中 さくら", "田中 さくら"], ["O'Brien-Smith (2nd)", "O'Brien-Smith (2nd)"], ["a\u00a0b", "a\u00a0b"]] as const) {
    await api.call(realKey, { method: "application.list", params: { search: sent } });
    expect(executed.at(-1)!.params).toEqual({ search: arrives });
  }
});

test("valid params reach the domain as given: text trimmed, lists copied, limits inclusive", async () => {
  const { api, executed } = setup();
  const status = ["Open", "Accepted"];
  await api.call(realKey, { method: "application.list", params: { page: 100000, pageSize: 100, schedule: "part_time", search: `  ${"x".repeat(120)}  `, bookmarked: false, dateFrom: "2028-02-29" } });
  await api.call(realKey, { method: "offer.list", params: { status, page: 1, pageSize: 1 } });
  await api.call(realKey, { method: "offer.list", params: { status: [] } });
  for (const since of ["2026-01-05T10:00:00Z", "2026-01-05T10:00:00.123456789Z", "2026-01-05T10:00+05:30", "2026-01-05T23:59:59.9-08:00"]) await api.call(realKey, { method: "email.progress", params: { since } });
  await api.call(realKey, { method: "application.get", params: { id: "a".repeat(120) } });
  expect(executed[0]!.params).toEqual({ page: 100000, pageSize: 100, schedule: "part_time", search: "x".repeat(120), bookmarked: false, dateFrom: "2028-02-29" });
  expect(executed[1]!.params).toEqual({ status: ["Open", "Accepted"], page: 1, pageSize: 1 });
  expect(executed[1]!.params.status).not.toBe(status);
  expect(executed[2]!.params).toEqual({ status: [] });
  expect(executed.slice(3, 7).map(call => call.params.since)).toEqual(["2026-01-05T10:00:00Z", "2026-01-05T10:00:00.123456789Z", "2026-01-05T10:00+05:30", "2026-01-05T23:59:59.9-08:00"]);
});

test("\"__proto__\", \"constructor\" and \"toString\" are neither methods nor param names", async () => {
  const { api, executed } = setup();
  for (const method of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", ""]) await refused(api.call(realKey, { method }), "FORBIDDEN", NOT_AVAILABLE);
  // As JSON.parse builds it: "__proto__" is an ordinary key of params carrying a smuggled id.
  const smuggled = JSON.parse(`{ "method": "task.list", "params": { "page": 1, "__proto__": { "id": "TASK-1", "taskId": "TASK-1" } } }`);
  await refused(api.call(realKey, smuggled), "INVALID_REQUEST", /"__proto__" is not a param of task\.list/);
  for (const name of ["constructor", "toString", "hasOwnProperty"]) await refused(api.call(realKey, { method: "task.list", params: { page: 1, [name]: "x" } }), "INVALID_REQUEST", new RegExp(`"${name}" is not a param`));
  await refused(api.call(realKey, { method: "task.list", params: { [Symbol("id")]: "x" } }), "INVALID_REQUEST", /Symbol\(id\)/);
  await refused(api.call(realKey, JSON.parse(`{ "method": "task.list", "__proto__": { "params": { "id": "TASK-1" } } }`)), "INVALID_REQUEST", /"__proto__" is not part of a request/);
  expect(executed).toEqual([]);
  // A method a table only inherits is not listed either.
  const inherited = setup({ reads: Object.create({ "program.list": READS["program.list"] }) });
  await refused(inherited.api.call(realKey, { method: "program.list" }), "FORBIDDEN", NOT_AVAILABLE);
  // Even a table that listed such a name could not turn it into the prototype of what the domain gets.
  const odd = setup({ reads: { "odd.read": { params: JSON.parse(`{ "__proto__": { "type": "enumList", "values": ["id"], "max": 3 } }`), test: { kind: "content" } } } });
  await odd.api.call(realKey, JSON.parse(`{ "method": "odd.read", "params": { "__proto__": ["id"] } }`));
  const handed = odd.executed[0]!.params;
  expect(Object.getPrototypeOf(handed)).toBe(Object.prototype);
  expect(Object.keys(handed)).toEqual(["__proto__"]);
  expect(handed.id).toBeUndefined();
});

test("an object where an id is expected is refused before any lookup, so no database operator gets through", async () => {
  const { api, executed, lookups } = setup();
  for (const key of [realKey, testKey]) {
    await refused(api.call(key, { method: "application.get", params: { id: { $ne: "" } } }), "INVALID_REQUEST", /"id" must be an id/);
    await refused(api.call(key, { method: "task.list", params: { applicationId: { $gt: "" } } }), "INVALID_REQUEST", /"applicationId" must be an id/);
    await refused(api.call(key, { method: "project.plan.get", params: { projectId: ["PRJ-flag"] } }), "INVALID_REQUEST", /"projectId" must be an id/);
  }
  expect(lookups).toEqual([]);
  expect(executed).toEqual([]);
});

// ---- Step 3: the read table is the only thing that keeps writes out ----

test("a method outside the table is refused for an admin and never reaches the domain", async () => {
  const { api, executed, accounts } = setup();
  const outside: [string, Record<string, unknown>][] = [
    ["application.update", { id: "does-not-exist", patch: { status: "Selected" } }], ["agentKey.create", { label: "Key", programIds: ["software-engineer"], scope: "real" }],
    ["notification.markRead", { id: "NTF-1" }], ["warnings.check", { apply: true }], ["team.update", { id: "TEAM-flag", name: "Renamed" }], ["program.previewToken", { id: "software-engineer" }],
  ];
  for (const key of [realKey, testKey, keyOf(reviewer)]) {
    for (const [method, params] of outside) {
      await refused(api.call(key, { method, params }), "FORBIDDEN", NOT_AVAILABLE);
      await refused(api.call(key, { method }), "FORBIDDEN", NOT_AVAILABLE);
    }
    const items = await api.batch(key, outside.map(([method, params]) => ({ method, params })));
    expect(items).toEqual(outside.map(() => ({ ok: false, status: 403, error: { code: "FORBIDDEN", message: NOT_AVAILABLE } })));
  }
  expect(executed).toEqual([]);
  // The sign-in check comes first: a key whose account is gone learns nothing about the table.
  accounts.set(admin.id, null);
  await refused(api.call(realKey, { method: "application.update", params: { id: "A1" } }), "UNAUTHENTICATED");
});

test("the domain gets a new params object that holds only the allowed names", async () => {
  const { api, executed } = setup();
  const sent = { id: "A1" };
  await api.call(realKey, { method: "application.get", params: sent });
  const [call] = executed;
  expect(call!.params).toEqual({ id: "A1" });
  expect(call!.params).not.toBe(sent);
  expect(Object.keys(call!.params)).toEqual(["id"]);
  expect(Object.getPrototypeOf(call!.params)).toBe(Object.prototype);
  // Reads need no request key; the person is the one just read from the account, not a cached copy.
  expect(call!.key).toBe("");
  expect(call!.actor).toEqual(admin);
  expect(call!.method).toBe("application.get");
  // Changing what the domain was handed changes nothing for the caller.
  call!.params.id = "changed";
  expect(sent).toEqual({ id: "A1" });
});

test("a real key never sends testMode, even when the caller or the table itself tries", async () => {
  const { api, executed } = setup();
  for (const value of [true, false, "true", 1]) await refused(api.call(realKey, { method: "application.list", params: { testMode: value } }), "INVALID_REQUEST", /"testMode" cannot be sent/);
  await refused(api.call(realKey, { method: "application.list", testMode: true }), "INVALID_REQUEST");
  expect(executed).toEqual([]);
  for (const method of Object.keys(READS)) {
    const required = Object.fromEntries((READS[method]!.required || []).map(name => [name, "A1"]));
    await api.call(realKey, { method, params: required });
  }
  expect(executed.length).toBe(Object.keys(READS).length);
  for (const call of executed) expect("testMode" in call.params).toBe(false);

  // A table that lists these names by mistake still cannot let them through.
  const flag = { type: "bool" } as const;
  const careless = setup({ reads: { "warnings.history": { params: { applicationId: id, testMode: flag, apply: flag, refresh: flag, opened: flag, signedFrom: { type: "text", max: 10 } }, test: { kind: "force" } } } });
  for (const key of [realKey, testKey]) {
    await refused(careless.api.call(key, { method: "warnings.history", params: { testMode: true } }), "INVALID_REQUEST", /"testMode" cannot be sent/);
    for (const name of ["apply", "refresh", "opened", "signedFrom"]) await refused(careless.api.call(key, { method: "warnings.history", params: { [name]: true } }), "INVALID_REQUEST", `"${name}" is not a param of warnings.history. It takes: applicationId.`);
  }
  expect(careless.executed).toEqual([]);
});

// ---- Step 4: the Test-mode wall ----

test("a Test-mode key always sends testMode true on force reads, and only there", async () => {
  const { api, executed, results } = setup();
  expect(FORCE_READS.length).toBeGreaterThan(5);
  for (const method of FORCE_READS) await api.call(testKey, { method });
  expect(executed.map(call => call.method)).toEqual(FORCE_READS);
  for (const call of executed) expect(call.params).toEqual({ testMode: true });
  await api.call(testKey, { method: "application.list", params: { page: 2, schedule: "full_time" } });
  expect(executed.at(-1)!.params).toEqual({ page: 2, schedule: "full_time", testMode: true });
  for (const value of [true, false, "true"]) await refused(api.call(testKey, { method: "application.list", params: { testMode: value } }), "INVALID_REQUEST", /"testMode" cannot be sent/);

  // The other rules decide by lookup, not by the flag.
  executed.length = 0;
  results["certificate.verify"] = { valid: false };
  await api.call(testKey, { method: "application.get", params: { id: TEST_APP } });
  await api.call(testKey, { method: "project.plan.get", params: { projectId: "PRJ-flag" } });
  await api.call(testKey, { method: "program.list" });
  await api.call(testKey, { method: "certificate.verify", params: { number: "OLENTRA-1" } });
  expect(executed.map(call => call.params)).toEqual([{ id: TEST_APP }, { projectId: "PRJ-flag" }, {}, { number: "OLENTRA-1" }]);
});

test("a Test-mode key is refused every read marked refuse, without the domain or the database being touched", async () => {
  const { api, executed, lookups } = setup();
  await refused(api.call(testKey, { method: "email.log" }), "TEST_SCOPE", /cannot use email\.log/);
  await refused(api.call(testKey, { method: "email.log", params: { q: "tara" } }), "TEST_SCOPE");
  await refused(api.call(testKey, { method: "email.progress", params: { since: "2026-01-05T10:00:00Z" } }), "TEST_SCOPE", /cannot use email\.progress/);
  expect(executed).toEqual([]);
  expect(lookups).toEqual([]);
  // The same reads work with a regular key.
  await api.call(realKey, { method: "email.log", params: { q: "tara" } });
  expect(executed.map(call => call.params)).toEqual([{ q: "tara" }]);
});

test("a Test-mode key opens a person only when the application is a test account", async () => {
  const { api, executed, lookups } = setup();
  await api.call(testKey, { method: "application.get", params: { id: TEST_APP } });
  await api.call(testKey, { method: "checkin.list", params: { applicationId: TEST_APP_2 } });
  expect(executed.map(call => call.params)).toEqual([{ id: TEST_APP }, { applicationId: TEST_APP_2 }]);
  expect(lookups.slice(0, 2)).toEqual([{ collection: "applications", filter: { _id: TEST_APP, test: true } }, { collection: "applications", filter: { _id: TEST_APP_2, test: true } }]);
  executed.length = 0;
  for (const person of [REAL_APP, NO_SUCH_APP, "A1"]) {
    await refused(api.call(testKey, { method: "application.get", params: { id: person } }), "TEST_SCOPE", /test accounts and their records only/);
    await refused(api.call(testKey, { method: "checkin.list", params: { applicationId: person } }), "TEST_SCOPE");
  }
  expect(executed).toEqual([]);
  // A regular key opens the same real person.
  await api.call(realKey, { method: "application.get", params: { id: REAL_APP } });
  expect(executed.map(call => call.params)).toEqual([{ id: REAL_APP }]);
});

test("a Test-mode key opens a record only when the stored record is test data", async () => {
  const { api, executed } = setup();
  const allowed: [string, Record<string, unknown>][] = [
    ["project.plan.get", { projectId: "PRJ-flag" }], ["project.plan.get", { projectId: "PRJ-team" }],
    ["team.get", { id: "TEAM-flag" }], ["team.get", { id: "TEAM-members" }], ["attendance.standup.get", { teamId: "TEAM-members" }], ["attendance.standup.session", { teamId: "TEAM-flag", sessionId: "SES-test" }],
    ["attendance.sessions", { id: "ATS-test", limit: 5 }], ["attendance.session", { sessionId: "SES-test" }], ["publicAssignment.aiReview", { id: "PAS-test" }],
  ];
  for (const [method, params] of allowed) await api.call(testKey, { method, params });
  expect(executed.map(call => [call.method, call.params])).toEqual(allowed);

  executed.length = 0;
  const walled: [string, Record<string, unknown>][] = [
    // A project or team with one real member, only real members, nobody, a member that no longer exists, or that does not exist itself.
    ...["PRJ-mixed", "PRJ-real", "PRJ-empty", "PRJ-gone", "PRJ-missing"].map(projectId => ["project.plan.get", { projectId }] as [string, Record<string, unknown>]),
    ...["TEAM-mixed", "TEAM-real", "TEAM-empty", "TEAM-gone", "TEAM-missing"].map(team => ["team.get", { id: team }] as [string, Record<string, unknown>]),
    ["attendance.standup.get", { teamId: "TEAM-real" }], ["attendance.standup.session", { teamId: "TEAM-mixed", sessionId: "SES-test" }],
    // A meeting series for real interns, one with no audience, a missing one; a session of a real or missing series.
    ...["ATS-real", "ATS-plain", "ATS-missing"].map(seriesId => ["attendance.sessions", { id: seriesId }] as [string, Record<string, unknown>]),
    ...["SES-real", "SES-orphan", "SES-missing"].map(sessionId => ["attendance.session", { sessionId }] as [string, Record<string, unknown>]),
    ["publicAssignment.aiReview", { id: "PAS-real" }], ["publicAssignment.aiReview", { id: "PAS-missing" }],
  ];
  for (const [method, params] of walled) await refused(api.call(testKey, { method, params }), "TEST_SCOPE", /test accounts and their records only/);
  expect(executed).toEqual([]);
  // None of this limits a regular key.
  for (const [method, params] of walled) await api.call(realKey, { method, params });
  expect(executed.length).toBe(walled.length);
});

test("on a force read, an id that would switch the handler's own filter off must itself be test data", async () => {
  const { api, executed } = setup();
  const allowed: [string, Record<string, unknown>][] = [
    ["task.list", { applicationId: TEST_APP }], ["task.list", { projectId: "PRJ-real" }], ["submission.list", { taskId: "TASK-test" }], ["submission.list", { taskId: "TASK-test", applicationId: TEST_APP }],
    ["project.list", { id: "PRJ-team" }], ["project.list", { applicationId: TEST_APP_2, page: 1 }], ["attendance.report", { seriesId: "ATS-test", from: "2026-01-01" }], ["attendance.report", { from: "2026-01-01", to: "2026-01-31" }],
  ];
  for (const [method, params] of allowed) await api.call(testKey, { method, params });
  expect(executed.map(call => [call.method, call.params])).toEqual(allowed.map(([method, params]) => [method, { ...params, testMode: true }]));

  executed.length = 0;
  const walled: [string, Record<string, unknown>][] = [
    ["task.list", { applicationId: REAL_APP }], ["task.list", { applicationId: NO_SUCH_APP }], ["submission.list", { taskId: "TASK-real" }], ["submission.list", { taskId: "TASK-missing" }],
    ["submission.list", { taskId: "TASK-test", applicationId: REAL_APP }], ["project.list", { id: "PRJ-mixed" }], ["project.list", { id: "PRJ-real" }], ["project.list", { applicationId: REAL_APP }],
    ["attendance.report", { seriesId: "ATS-real" }], ["attendance.report", { seriesId: "ATS-missing" }],
  ];
  for (const [method, params] of walled) await refused(api.call(testKey, { method, params }), "TEST_SCOPE");
  expect(executed).toEqual([]);
});

test("a rule this version does not know, a missing rule and an unreadable key scope all fail closed", async () => {
  const rule = (test: unknown): ReadRule => ({ params: { id }, test } as ReadRule);
  const odd = setup({ reads: { "later.read": rule({ kind: "later" }), "bare.read": rule(undefined), "person.read": rule({ kind: "person", param: "id" }), "record.read": rule({ kind: "record", param: "id", record: "galaxy" }), "extra.read": { params: { id }, test: { kind: "force" }, testParams: { id: { kind: "later" } as any } } } });
  await refused(odd.api.call(testKey, { method: "later.read" }), "TEST_SCOPE");
  await refused(odd.api.call(testKey, { method: "bare.read" }), "TEST_SCOPE");
  // No id to prove anything with.
  await refused(odd.api.call(testKey, { method: "person.read" }), "TEST_SCOPE");
  await refused(odd.api.call(testKey, { method: "record.read", params: { id: "PRJ-flag" } }), "TEST_SCOPE");
  await refused(odd.api.call(testKey, { method: "extra.read", params: { id: TEST_APP } }), "TEST_SCOPE");
  expect(odd.executed).toEqual([]);
  // A kind of param this version does not know is refused for every key, never passed through unchecked.
  const pattern = setup({ reads: { "later.read": { params: { match: { type: "pattern" } as unknown as ParamSpec }, test: { kind: "content" } } } });
  for (const key of [realKey, testKey]) await refused(pattern.api.call(key, { method: "later.read", params: { match: ".*" } }), "INVALID_REQUEST", /"match" cannot be checked/);
  expect(pattern.executed).toEqual([]);
  // whoami leaves out the two it can tell are closed; the others are refused record by record, as above.
  expect((await odd.api.whoami(testKey)).methods).toEqual(["person.read", "record.read", "extra.read"]);
  expect((await odd.api.whoami(realKey)).methods).toEqual(["later.read", "bare.read", "person.read", "record.read", "extra.read"]);

  // A key whose scope is neither "real" nor "test" gets the wall, never real data.
  const { api, executed } = setup();
  const strange = { ...realKey, scope: "sandbox" } as unknown as StaffKey;
  await refused(api.call(strange, { method: "email.log" }), "TEST_SCOPE");
  await api.call(strange, { method: "application.list" });
  expect(executed.map(call => call.params)).toEqual([{ testMode: true }]);
});

test("a Test-mode key on an account that is not an admin is refused before anything else happens", async () => {
  const { api, executed, lookups, accounts } = setup();
  const key = keyOf(reviewer, "test");
  await refused(api.call(key, { method: "application.list" }), "FORBIDDEN", /works only while its account is an internship admin/);
  await refused(api.call(key, { method: "application.get", params: { id: TEST_APP } }), "FORBIDDEN");
  await refused(api.whoami(key), "FORBIDDEN");
  await refused(api.batch(key, [{ method: "application.list" }]), "FORBIDDEN");
  expect(executed).toEqual([]);
  expect(lookups).toEqual([]);
  // The same person's regular key works, with their own role.
  await api.call(keyOf(reviewer), { method: "application.list" });
  expect(executed.map(call => call.actor!.staffRole)).toEqual(["reviewer"]);

  // A Test-mode key stops working on the next request once its account is no longer an admin.
  await api.call(testKey, { method: "application.list" });
  accounts.set(admin.id, { ...admin, staffRole: "reviewer", permissions: ["applications.read"], sessionVersion: 4 });
  await refused(api.call(testKey, { method: "application.list" }), "FORBIDDEN");
  expect(executed.length).toBe(2);
});

test("after the read, a Test-mode result that holds one real application id is dropped", async () => {
  const rows = (ids: string[]) => ({ items: ids.map((applicationId, index) => ({ id: `TASK-${index}`, applicationId, title: "Build the page" })), total: ids.length });
  const { api, results, lookups, logs, executed } = setup();
  results["task.list"] = rows([TEST_APP, TEST_APP_2, TEST_APP]);
  expect(await api.call(testKey, { method: "task.list" })).toEqual({ data: rows([TEST_APP, TEST_APP_2, TEST_APP]) });
  // One query for all the ids, each asked about once.
  expect(lookups).toEqual([{ collection: "applications", filter: { _id: { $in: [TEST_APP, TEST_APP_2] }, test: { $ne: true } } }]);

  lookups.length = 0;
  results["task.list"] = rows([TEST_APP, REAL_APP, TEST_APP_2]);
  await refused(api.call(testKey, { method: "task.list" }), "TEST_SCOPE", /holds data from outside Test mode/);
  expect(lookups.length).toBe(1);
  expect(logs).toEqual([{ level: "warn", message: "Staff API Test-mode wall stopped a result", fields: { keyId: testKey.id, method: "task.list" } }]);

  // The id counts wherever it sits: deep inside, in a link, or as a key.
  for (const result of [{ a: [{ b: { c: [REAL_APP] } }] }, { href: `/intern/dashboard/applications/${REAL_APP}?tab=notes` }, { byPerson: { [REAL_APP]: 3 } }, `Assigned to ${REAL_APP}`]) {
    results["program.list"] = result;
    await refused(api.call(testKey, { method: "program.list" }), "TEST_SCOPE");
  }
  // It covers every row, not only the page that was asked for.
  results["onboarding.pending"] = { items: [...Array.from({ length: 30 }, () => ({ applicationId: TEST_APP })), { applicationId: REAL_APP }] };
  await refused(api.call(testKey, { method: "onboarding.pending", slice: { offset: 0, limit: 5 } }), "TEST_SCOPE");
  await refused(api.batch(testKey, [{ method: "onboarding.pending", slice: { offset: 0, limit: 5 } }]).then(items => { throw new DomainError(String((items[0] as any).error.code), "from the batch item"); }), "TEST_SCOPE");

  // A result with no application id needs no query, and a regular key is never checked.
  lookups.length = 0;
  results["program.list"] = { items: [{ id: "software-engineer", name: "Software Engineer Intern" }] };
  await api.call(testKey, { method: "program.list" });
  results["task.list"] = rows([REAL_APP]);
  expect(await api.call(realKey, { method: "task.list" })).toEqual({ data: rows([REAL_APP]) });
  expect(lookups).toEqual([]);
  expect(executed.at(-1)!.params).toEqual({});
});

test("after the read, a person named by an id of another shape is checked as well, in the same one query", async () => {
  const { api, results, lookups, logs } = setup();
  // Test accounts only, named under applicationId and in a list under applicationIds, with ids of both shapes: returned.
  const testOnly = { items: [{ id: "TASK-1", applicationId: OLD_TEST_APP }, { id: "TASK-2", applicationId: TEST_APP }], groups: [{ name: "Team Kite", applicationIds: [TEST_APP_2, OLD_TEST_APP] }] };
  results["task.list"] = testOnly;
  expect(await api.call(testKey, { method: "task.list" })).toEqual({ data: testOnly });
  // Still one query: the ids found by their shape, then the ones found only under the two keys, each asked about once.
  expect(lookups).toEqual([{ collection: "applications", filter: { _id: { $in: [TEST_APP, TEST_APP_2, OLD_TEST_APP] }, test: { $ne: true } } }]);
  expect(logs).toEqual([]);

  // A real person named only by an id the pattern does not know is found by the key the id stands under.
  const named: unknown[] = [
    { items: [{ id: "TASK-1", applicationId: OLD_REAL_APP, title: "Build the page" }], total: 1 },
    { items: [{ applicationId: TEST_APP }, { applicationId: OLD_TEST_APP }, { applicationId: OLD_REAL_APP }] },
    { groups: [{ name: "Team Kite", applicationIds: [OLD_TEST_APP, OLD_REAL_APP] }] },
    { a: [{ b: { c: [[{ applicationId: OLD_REAL_APP }]] } }] },
    [{ applicationIds: [[OLD_REAL_APP]] }],
    // A result shaped differently from what was expected is still checked: a list under the one key, one id under the other.
    { applicationId: [OLD_TEST_APP, OLD_REAL_APP] }, { applicationIds: OLD_REAL_APP },
  ];
  for (const result of named) {
    lookups.length = 0;
    results["task.list"] = result;
    await refused(api.call(testKey, { method: "task.list" }), "TEST_SCOPE", /holds data from outside Test mode/);
    expect(lookups.length).toBe(1);
  }
  expect(logs).toEqual(named.map(() => ({ level: "warn", message: "Staff API Test-mode wall stopped a result", fields: { keyId: testKey.id, method: "task.list" } })));
  // In a batch only that read is refused, and on a sliced list the rows outside the page count too.
  results["task.list"] = named[0];
  results["onboarding.pending"] = { items: [...Array.from({ length: 30 }, () => ({ applicationId: OLD_TEST_APP })), { applicationId: OLD_REAL_APP }] };
  expect((await api.batch(testKey, [{ method: "task.list" }, { method: "program.list" }, { method: "onboarding.pending", slice: { offset: 0, limit: 5 } }])).map(item => item.ok ? "ok" : `${item.status} ${item.error.code}`)).toEqual(["403 TEST_SCOPE", "ok", "403 TEST_SCOPE"]);

  // As before, only an id that belongs to a real application stops a result: one with no application behind it names nobody.
  const nobody = { items: [{ applicationId: "APP-2019-9999" }, { applicationId: OLD_TEST_APP }, { applicationId: "" }, { applicationId: null }] };
  results["task.list"] = nobody;
  expect(await api.call(testKey, { method: "task.list" })).toEqual({ data: nobody });
  // What was taken out of a result is not about to leave, so it is not asked about.
  lookups.length = 0;
  results["offer.list"] = { items: [{ id: "OFF-1", receipt: { signature: { applicationId: OLD_REAL_APP }, signedOn: "2026-12-01" } }] };
  expect(await api.call(testKey, { method: "offer.list" })).toEqual({ data: { items: [{ id: "OFF-1", receipt: { signedOn: "2026-12-01" } }] } });
  expect(lookups).toEqual([]);
  // A regular key is never checked.
  results["task.list"] = named[0];
  expect(await api.call(realKey, { method: "task.list" })).toEqual({ data: named[0] });
  expect(lookups).toEqual([]);
});

test("certificate.verify answers a Test-mode key only with a test certificate or \"not valid\"", async () => {
  const { api, results, executed } = setup();
  const request = { method: "certificate.verify", params: { number: "OLENTRA-0000" } };
  const testCertificate = { valid: false, test: true, certificateNumber: "OLENTRA-0000", recipient: "Tara Test", program: "Software Engineer Intern", issuedOn: "2026-12-01" };
  const realCertificate = { valid: true, certificateNumber: "OLENTRA-0000", recipient: "Rhea Real", program: "Software Engineer Intern", issuedOn: "2026-12-01", status: "Issued" };
  results["certificate.verify"] = { valid: false };
  expect(await api.call(testKey, request)).toEqual({ data: { valid: false } });
  results["certificate.verify"] = testCertificate;
  expect(await api.call(testKey, request)).toEqual({ data: testCertificate });
  for (const result of [realCertificate, { ...realCertificate, status: "Revoked" }, { valid: false, recipient: "Rhea Real" }, { recipient: "Rhea Real" }, null, "valid", [realCertificate]]) {
    results["certificate.verify"] = result;
    await refused(api.call(testKey, request), "TEST_SCOPE");
  }
  // This rule can only be judged from the answer, so the domain is asked every time.
  expect(executed.length).toBe(9);
  results["certificate.verify"] = realCertificate;
  expect(await api.call(realKey, request)).toEqual({ data: realCertificate });
});

// ---- Step 6: what leaves the server ----

test("never-fields are removed at any depth for every key, and names that only contain one are kept", async () => {
  const canary = (name: string) => `CANARY-${name}`;
  const never = Object.fromEntries(NEVER_KEYS.map(name => [name, canary(name)]));
  const kept = { tip: "Keep going", description: "A shipping zip", zip: "500001", membership: "Gold", ipCount: 2, userAgentFamily: "kept", sessionVersions: [1], accountIdentity: "kept" };
  const result = { ...never, ...kept, offer: { ...never, policyAcceptance: { ...never, acceptedOn: "2026-12-01" } }, items: [{ ...never, name: "Tara Test", documents: [{ ...never, label: "ID proof" }, [{ ...never, deep: true }]] }] };
  // Of a resume id and an attachment id, the one thing left is that there was one, in each object that held them.
  const had = { hasResume: true, hasAttachment: true };
  for (const key of [realKey, testKey]) {
    for (const include of [undefined, ["contact", "notes"]]) {
      const { api, results } = setup();
      results["application.get"] = result;
      const { data } = await api.call(key, { method: "application.get", params: { id: TEST_APP }, ...(include ? { include } : {}) });
      const text = JSON.stringify(data);
      expect(text).not.toContain("CANARY-");
      for (const name of NEVER_KEYS) expect(text).not.toContain(`"${name}":`);
      expect(data).toEqual({ ...kept, ...had, offer: { ...had, policyAcceptance: { ...had, acceptedOn: "2026-12-01" } }, items: [{ ...had, name: "Tara Test", documents: [{ ...had, label: "ID proof" }, [{ ...had, deep: true }]] }] });
    }
  }
  expect(NEVER_KEYS).toEqual(["ip", "ipAddress", "userAgent", "typedName", "resumeAttachmentId", "attachmentId", "fileId", "coverImageId", "zoomMeetingId", "joinUrl", "startUrl", "hostEmail", "meetingUrl", "inviteLink", "tokenHash", "claimHash", "passwordHash", "sessionVersion", "signedFrom", "accountId", "reviewerAccountId", "actorId"]);
});

test("where a resume or attachment id is taken out, the result says whether there was one, and never which", async () => {
  const { api, results } = setup();
  // Rows as the portal stores them: an id where there is a file, empty text on an application without a resume, null on a hand-in without a file.
  results["application.list"] = { items: [
    { id: TEST_APP, name: "Tara Test", resumeAttachmentId: "FILE-CANARY-1" },
    { id: TEST_APP_2, name: "Tejas Test", resumeAttachmentId: "" },
    // A row that never carried the id says nothing either way.
    { id: TEST_APP, name: "Tara Test" },
    // A handler that answers the question itself is not overruled.
    { id: TEST_APP_2, name: "Tejas Test", hasResume: false, resumeAttachmentId: "FILE-CANARY-2" },
  ], total: 4 };
  results["task.list"] = { items: [
    { id: "TASK-1", applicationId: TEST_APP, submission: { url: "https://example.com/work", links: [], attachmentId: "FILE-CANARY-3" } },
    { id: "TASK-2", applicationId: TEST_APP, submission: { url: "", links: [], attachmentId: null } },
    { id: "TASK-3", applicationId: TEST_APP },
  ], total: 3 };
  const person = { id: TEST_APP, phone: "+91 90000 00000", notes: ["Strong portfolio."], resumeAttachmentId: "FILE-CANARY-4", onboarding: { resumeAttachmentId: "", documents: { "id-proof": { attachmentId: "FILE-CANARY-5", name: "id-proof.pdf" } } } };
  results["application.get"] = person;

  const listed = { items: [{ id: TEST_APP, name: "Tara Test", hasResume: true }, { id: TEST_APP_2, name: "Tejas Test", hasResume: false }, { id: TEST_APP, name: "Tara Test" }, { id: TEST_APP_2, name: "Tejas Test", hasResume: false }], total: 4 };
  const tasks = { items: [{ id: "TASK-1", applicationId: TEST_APP, submission: { url: "https://example.com/work", links: [], hasAttachment: true } }, { id: "TASK-2", applicationId: TEST_APP, submission: { url: "", links: [], hasAttachment: false } }, { id: "TASK-3", applicationId: TEST_APP }], total: 3 };
  const opened = { id: TEST_APP, hasResume: true, onboarding: { hasResume: false, documents: { "id-proof": { name: "id-proof.pdf", hasAttachment: true } } } };
  for (const key of [realKey, testKey]) {
    const answers = [
      (await api.call(key, { method: "application.list" })).data,
      (await api.call(key, { method: "task.list" })).data,
      // The flags are neither contact details nor notes: they come with and without include.
      (await api.call(key, { method: "application.get", params: { id: TEST_APP } })).data,
      (await api.call(key, { method: "application.get", params: { id: TEST_APP }, include: ["contact", "notes"] })).data,
      await api.batch(key, [{ method: "application.list" }, { method: "task.list" }]),
    ];
    expect(answers).toEqual([listed, tasks, opened, { ...opened, phone: person.phone, notes: person.notes }, [{ ok: true, data: listed }, { ok: true, data: tasks }]]);
    expect(JSON.stringify(answers)).not.toContain("FILE-CANARY");
    expect(JSON.stringify(answers)).not.toMatch(/attachmentId/i);
  }
  // One page of a list carries them like the whole list.
  results["onboarding.pending"] = { items: [{ applicationId: TEST_APP, resumeAttachmentId: "FILE-CANARY-6" }, { applicationId: TEST_APP_2, resumeAttachmentId: null }] };
  expect(await api.call(realKey, { method: "onboarding.pending", slice: { offset: 1, limit: 1 } })).toEqual({ data: { items: [{ applicationId: TEST_APP_2, hasResume: false }] }, slice: { offset: 1, limit: 1, total: 2 } });
  // What the domain handed over still holds its ids: only the copy that leaves was changed.
  expect(person.onboarding.documents["id-proof"]).toEqual({ attachmentId: "FILE-CANARY-5", name: "id-proof.pdf" });
});

test("drop paths go for every key, dropForTest paths only for a Test-mode key", async () => {
  const { api, results } = setup();
  results["program.get"] = { id: "software-engineer", media: { cover: "/media/signed?sig=1" }, draft: { title: "Software Engineer Intern", media: "kept: only the top-level media is listed" } };
  results["offer.list"] = { items: [{ id: "OFF-1", receipt: { signature: "drawn", signedOn: "2026-12-01" } }, { id: "OFF-2", receipt: null }, { id: "OFF-3" }], total: 3 };
  results["program.list"] = { items: [{ id: "software-engineer", applications: 41, interns: 7 }, { id: "designer", applications: 12, interns: 0 }] };
  for (const key of [realKey, testKey]) {
    expect((await api.call(key, { method: "program.get", params: { id: "software-engineer" } })).data).toEqual({ id: "software-engineer", draft: { title: "Software Engineer Intern", media: "kept: only the top-level media is listed" } });
    expect((await api.call(key, { method: "offer.list" })).data).toEqual({ items: [{ id: "OFF-1", receipt: { signedOn: "2026-12-01" } }, { id: "OFF-2", receipt: null }, { id: "OFF-3" }], total: 3 });
  }
  expect((await api.call(realKey, { method: "program.list" })).data).toEqual({ items: [{ id: "software-engineer", applications: 41, interns: 7 }, { id: "designer", applications: 12, interns: 0 }] });
  expect((await api.call(testKey, { method: "program.list" })).data).toEqual({ items: [{ id: "software-engineer" }, { id: "designer" }] });
});

test("contact details and notes are removed unless include asks for them on a read about one person", async () => {
  const person = { id: TEST_APP, name: "Tara Test", email: "tara@example.com", phone: "+91 90000 00000", location: "Hyderabad", notes: [{ text: "Strong portfolio" }], history: [{ title: "Applied", staffNote: "Called twice" }, { title: "Shortlisted" }] };
  const { api, results } = setup();
  results["application.get"] = person;
  const read = async (include?: unknown) => (await api.call(realKey, { method: "application.get", params: { id: TEST_APP }, ...(include === undefined ? {} : { include }) })).data;
  const bare = { id: TEST_APP, name: "Tara Test", email: "tara@example.com", history: [{ title: "Applied" }, { title: "Shortlisted" }] };
  expect(await read()).toEqual(bare);
  expect(await read([])).toEqual(bare);
  expect(await read(["contact"])).toEqual({ ...bare, phone: "+91 90000 00000", location: "Hyderabad" });
  expect(await read(["notes"])).toEqual({ ...bare, notes: person.notes, history: person.history });
  expect(await read(["notes", "contact", "notes"])).toEqual(person);
  expect((await api.call(testKey, { method: "application.get", params: { id: TEST_APP } })).data).toEqual(bare);
  expect((await api.call(testKey, { method: "application.get", params: { id: TEST_APP }, include: ["contact", "notes"] })).data).toEqual(person);

  // A list has no include, so its rows never carry them.
  results["application.list"] = { items: [person, { ...person, id: TEST_APP_2 }], total: 2 };
  expect((await api.call(realKey, { method: "application.list" })).data).toEqual({ items: [{ id: TEST_APP, name: "Tara Test", email: "tara@example.com", history: person.history }, { id: TEST_APP_2, name: "Tara Test", email: "tara@example.com", history: person.history }], total: 2 });
});

test("value rules take out what only a value can tell apart: always for drop rules, unless notes are asked for note rules", async () => {
  const timeline: ValueRule = { path: "history.*", where: "title", is: ["Offer sent", "Interview cancelled"], remove: ["detail"] };
  const { api, results } = setup({ reads: {
    "application.get": { params: { id }, required: ["id"], test: { kind: "person", param: "id" }, person: "id", notes: ["notes"], notesByValue: [timeline],
      dropByValue: [{ path: "review.concerns.*", startsWith: "The name on the resume (", becomes: "The name on the resume doesn't match." }, { path: "review.reason", startsWith: "The AI review failed: ", becomes: "The AI review failed." }] },
    "application.list": { params: {}, test: { kind: "force" }, notesByValue: [{ ...timeline, path: "items.*.history.*" }], dropByValue: [{ path: "items.*.links.*", where: "visibleToInterns", is: [false], remove: ["url", "note"] }] },
  } });
  const history = [{ title: "Offer sent", detail: "2 months. Reason: a late start.", date: "2026-12-01" }, { title: "Interview scheduled", detail: "Interview scheduled for 2026-12-05T04:30:00.000Z.", date: "2026-12-02" }, { title: "Interview cancelled", detail: "Interview cancelled: no panel.", date: "2026-12-03" }];
  const person = { id: TEST_APP, notes: ["Strong portfolio."], history, review: { reason: "The AI review failed: Vendor said org_1 is over its limit.", concerns: ["No internships yet.", "The name on the resume (Zara Other) doesn't match the applicant (Tara Test)."] } };
  const bare = { title: "Offer sent", date: "2026-12-01" }, cancelled = { title: "Interview cancelled", date: "2026-12-03" };
  const review = { reason: "The AI review failed.", concerns: ["No internships yet.", "The name on the resume doesn't match."] };
  results["application.get"] = person;
  for (const key of [realKey, testKey]) {
    expect((await api.call(key, { method: "application.get", params: { id: TEST_APP } })).data).toEqual({ id: TEST_APP, history: [bare, history[1], cancelled], review });
    expect((await api.call(key, { method: "application.get", params: { id: TEST_APP }, include: ["contact"] })).data).toEqual({ id: TEST_APP, history: [bare, history[1], cancelled], review });
    // Notes bring the typed details back; nothing brings back what a drop rule took.
    expect((await api.call(key, { method: "application.get", params: { id: TEST_APP }, include: ["notes"] })).data).toEqual({ id: TEST_APP, notes: person.notes, history, review });
  }
  // A list has no include, so there the details never leave. A link for staff only keeps its name and loses its address.
  const links = [{ label: "Spec", url: "https://docs.example.com/spec", note: "Start here.", visibleToInterns: true }, { label: "Admin panel", url: "https://admin.example.com", note: "Staff only.", visibleToInterns: false }, { label: "Older link", url: "https://example.com/old" }];
  results["application.list"] = { items: [{ id: TEST_APP, history, links }, { id: TEST_APP_2, history: [] }, { id: TEST_APP }], total: 3 };
  expect((await api.call(realKey, { method: "application.list" })).data).toEqual({ items: [{ id: TEST_APP, history: [bare, history[1], cancelled], links: [links[0], { label: "Admin panel", visibleToInterns: false }, links[2]] }, { id: TEST_APP_2, history: [] }, { id: TEST_APP }], total: 3 });
  // What the domain handed over is left as it was.
  expect(person.history).toEqual(history);
  expect(history[0]).toEqual({ title: "Offer sent", detail: "2 months. Reason: a late start.", date: "2026-12-01" });
});

test("a list that takes include only when narrowed to one person never gives notes about several people", async () => {
  // As submission.list is listed: the person is optional, and a Test-mode key must prove them.
  const reads: Record<string, ReadRule> = { "submission.list": { params: { applicationId: id, taskId: id, page }, test: { kind: "force" }, testParams: { applicationId: { kind: "person" }, taskId: { kind: "record", record: "task" } }, person: "applicationId", notes: ["items.*.feedback"] } };
  const { api, results, executed, logs } = setup({ reads });
  const rows = (ids: string[]) => ({ items: ids.map((applicationId, index) => ({ id: `SUB-${index}`, applicationId, status: "Changes requested", feedback: "Tighten the tests." })), total: ids.length });
  const without = (ids: string[]) => ({ items: rows(ids).items.map(({ feedback: _feedback, ...row }) => row), total: ids.length });
  results["submission.list"] = (params: Record<string, any>) => rows(params.applicationId ? [params.applicationId] : [TEST_APP, TEST_APP_2]);
  // The whole list: no feedback, and no way to ask for it.
  expect((await api.call(realKey, { method: "submission.list" })).data).toEqual(without([TEST_APP, TEST_APP_2]));
  expect((await api.call(realKey, { method: "submission.list", include: [] })).data).toEqual(without([TEST_APP, TEST_APP_2]));
  for (const request of [{ method: "submission.list", include: ["notes"] }, { method: "submission.list", params: { taskId: "TASK-test" }, include: ["notes"] }, { method: "submission.list", params: { page: 2 }, include: ["contact", "notes"] }]) {
    await refused(api.call(realKey, request), "INVALID_REQUEST", "Send \"applicationId\" together with \"include\", so it is clear whose details are wanted.");
  }
  expect(executed.length).toBe(2);
  // One person's hand-ins: still without it by default, with it when notes are asked for.
  expect((await api.call(realKey, { method: "submission.list", params: { applicationId: REAL_APP } })).data).toEqual(without([REAL_APP]));
  expect((await api.call(realKey, { method: "submission.list", params: { applicationId: REAL_APP }, include: ["notes"] })).data).toEqual(rows([REAL_APP]));
  expect(logs.filter(entry => entry.message === "Staff API read with include").map(entry => entry.fields)).toEqual([{ keyId: realKey.id, method: "submission.list", applicationId: REAL_APP }]);
  // A Test-mode key gets them for a test account only, and the refusal comes before the read.
  executed.length = 0;
  await refused(api.call(testKey, { method: "submission.list", params: { applicationId: REAL_APP }, include: ["notes"] }), "TEST_SCOPE");
  expect(executed).toEqual([]);
  expect((await api.call(testKey, { method: "submission.list", params: { applicationId: TEST_APP }, include: ["notes"] })).data).toEqual(rows([TEST_APP]));
  expect(executed.map(call => call.params)).toEqual([{ applicationId: TEST_APP, testMode: true }]);
});

test("include is refused on a read that is not about one person, and in any other shape", async () => {
  const { api, executed } = setup();
  for (const include of [["contact"], ["notes"], ["contact", "notes"], []]) {
    await refused(api.call(realKey, { method: "application.list", include }), "INVALID_REQUEST", /application\.list does not take "include"/);
    await refused(api.call(realKey, { method: "program.list", include }), "INVALID_REQUEST");
  }
  for (const include of ["contact", null, { contact: true }, ["phone"], ["contact", "everything"], [["contact"]], [, "contact"], true]) {
    await refused(api.call(realKey, { method: "application.get", params: { id: TEST_APP }, include }), "INVALID_REQUEST", /"include" must be a list/);
  }
  expect(executed).toEqual([]);
  // The person must be named, or there is nobody to log the read against.
  const loose = setup({ reads: { "checkin.list": { params: { applicationId: id }, test: { kind: "person", param: "applicationId" }, person: "applicationId" } } });
  await refused(loose.api.call(realKey, { method: "checkin.list", include: ["contact"] }), "INVALID_REQUEST", /Send "applicationId" together with "include"/);
  await loose.api.call(realKey, { method: "checkin.list", include: [] });
  expect(loose.executed.length).toBe(1);
});

test("reads with include have their own budget per key and each one is logged with the person's id only", async () => {
  let clock = Date.parse("2026-12-24T06:00:00.000Z");
  const { api, results, executed, logs } = setup({ now: () => new Date(clock) });
  results["application.get"] = { id: TEST_APP, name: "Tara Test", phone: "+91 90000 00000", notes: "Private note" };
  const withContact = (key: StaffKey, person = TEST_APP) => api.call(key, { method: "application.get", params: { id: person }, include: ["contact"] });
  expect(STAFF_API_LIMITS.includePerTenMinutes).toBe(20);
  for (let count = 0; count < 20; count++) { await withContact(realKey); clock += 1000; }
  const error = await refused(withContact(realKey), "RATE_LIMITED", /20 times in 10 minutes/);
  expect(staffApiStatus(error)).toBe(429);
  expect(executed.length).toBe(20);
  // Reads without include are not counted, another key has its own budget, and an empty include asks for nothing.
  await api.call(realKey, { method: "application.get", params: { id: TEST_APP } });
  await api.call(realKey, { method: "application.get", params: { id: TEST_APP }, include: [] });
  await withContact(testKey);
  expect(executed.length).toBe(23);
  // The window slides: the first read was 20 s before the refusal, so one slot frees ten minutes after it.
  clock = Date.parse("2026-12-24T06:00:00.000Z") + 10 * 60_000 - 1;
  await refused(withContact(realKey), "RATE_LIMITED");
  clock += 1;
  await withContact(realKey, REAL_APP);
  await refused(withContact(realKey), "RATE_LIMITED");
  expect((await api.batch(realKey, [{ method: "application.get", params: { id: TEST_APP }, include: ["notes"] }, { method: "program.list" }])).map(item => item.ok ? 200 : item.status)).toEqual([429, 200]);

  // A read the Test-mode wall refuses costs nothing and is not logged as a contact read.
  for (let count = 0; count < 25; count++) await refused(withContact(testKey, REAL_APP), "TEST_SCOPE");
  await withContact(testKey);
  expect(executed.at(-1)!.params).toEqual({ id: TEST_APP });

  const reads = logs.filter(entry => entry.message === "Staff API read with include");
  expect(reads.length).toBe(23);
  expect(reads[0]).toEqual({ level: "info", message: "Staff API read with include", fields: { keyId: realKey.id, method: "application.get", applicationId: TEST_APP } });
  expect(reads.at(-2)!.fields).toEqual({ keyId: realKey.id, method: "application.get", applicationId: REAL_APP });
  expect(reads.at(-1)!.fields).toEqual({ keyId: testKey.id, method: "application.get", applicationId: TEST_APP });
  expect(reads.filter(entry => entry.fields!.keyId === testKey.id).length).toBe(2);
  expect(logs.filter(entry => entry.message === "Staff API include limit reached").map(entry => entry.fields)).toEqual(Array.from({ length: 4 }, () => ({ keyId: realKey.id, method: "application.get" })));
  expect(JSON.stringify(logs)).not.toContain("90000");
  expect(JSON.stringify(logs)).not.toContain("Private note");
});

test("the include budget of a key in use survives the forgetting of idle keys", async () => {
  let clock = Date.parse("2026-12-24T06:00:00.000Z");
  const { api, executed } = setup({ now: () => new Date(clock) });
  const request = { method: "application.get", params: { id: TEST_APP }, include: ["notes"] };
  const busy = { ...realKey, id: "STK-busy" };
  for (let count = 0; count < 19; count++) await api.call(busy, request);
  // Many other keys come and go; each read below makes the API look for keys to forget.
  for (let other = 0; other < 250; other++) { clock += 10; await api.call({ ...realKey, id: `STK-other-${other}` }, request); }
  await api.call(busy, request);
  await refused(api.call(busy, request), "RATE_LIMITED");
  // Eleven minutes on, the idle keys are forgotten and everyone starts again.
  clock += 11 * 60_000;
  for (let count = 0; count < 20; count++) await api.call(busy, request);
  await refused(api.call(busy, request), "RATE_LIMITED");
  await api.call({ ...realKey, id: "STK-other-0" }, request);
  expect(executed.length).toBe(19 + 250 + 1 + 20 + 1);
});

test("slice returns one page of an unpaged list and its total, and is refused anywhere else", async () => {
  const { api, results, executed } = setup();
  const items = Array.from({ length: 250 }, (_, index) => ({ applicationId: `A${index}`, name: `Person ${index}` }));
  results["onboarding.pending"] = { count: 250, items };
  expect(await api.call(realKey, { method: "onboarding.pending", slice: { offset: 100, limit: 50 } })).toEqual({ data: { count: 250, items: items.slice(100, 150) }, slice: { offset: 100, limit: 50, total: 250 } });
  expect(await api.call(realKey, { method: "onboarding.pending", slice: { offset: 240, limit: 100 } })).toEqual({ data: { count: 250, items: items.slice(240) }, slice: { offset: 240, limit: 100, total: 250 } });
  expect(await api.call(realKey, { method: "onboarding.pending", slice: { offset: 900, limit: 1 } })).toEqual({ data: { count: 250, items: [] }, slice: { offset: 900, limit: 1, total: 250 } });
  // Without slice the whole list comes back and nothing is said about pages.
  expect(await api.call(realKey, { method: "onboarding.pending" })).toEqual({ data: { count: 250, items } });
  // A result with no list where the table expects one is returned as it is.
  results["onboarding.pending"] = { count: 0, items: null };
  expect(await api.call(realKey, { method: "onboarding.pending", slice: { offset: 0, limit: 10 } })).toEqual({ data: { count: 0, items: null } });
  expect(executed.length).toBe(5);

  executed.length = 0;
  for (const slice of [{ offset: 0, limit: 0 }, { offset: 0, limit: 101 }, { offset: 0, limit: 1.5 }, { offset: -1, limit: 10 }, { offset: 0.5, limit: 10 }, { offset: "0", limit: 10 }, { offset: 0 }, { limit: 10 }, {}, { offset: 0, limit: 10, total: 5 }, null, [0, 10], "0-10", 10, { offset: 2 ** 53, limit: 10 }]) {
    await refused(api.call(realKey, { method: "onboarding.pending", slice }), "INVALID_REQUEST", /"slice" must be/);
  }
  await refused(api.call(realKey, { method: "application.list", slice: { offset: 0, limit: 10 } }), "INVALID_REQUEST", /application\.list does not take "slice"/);
  await refused(api.call(realKey, { method: "application.get", params: { id: TEST_APP }, slice: { offset: 0, limit: 10 } }), "INVALID_REQUEST");
  expect(executed).toEqual([]);
});

test("a result over 2 MB is refused, counted in bytes and after slicing", async () => {
  const { api, results } = setup();
  const max = STAFF_API_LIMITS.maxResponseBytes;
  expect(max).toBe(2 * 1024 * 1024);
  // A JSON string adds its two quotes.
  results["program.list"] = "x".repeat(max - 2);
  expect(((await api.call(realKey, { method: "program.list" })).data as string).length).toBe(max - 2);
  results["program.list"] = "x".repeat(max - 1);
  const error = await refused(api.call(realKey, { method: "program.list" }), "RESPONSE_TOO_LARGE", "The result is too large. Narrow by batch or schedule, or ask for a smaller page.");
  expect(staffApiStatus(error)).toBe(413);
  // Fewer characters than the limit, more bytes.
  results["program.list"] = "é".repeat(max / 2);
  await refused(api.call(realKey, { method: "program.list" }), "RESPONSE_TOO_LARGE");
  // The whole list is too large, one page of it is not.
  results["onboarding.pending"] = { items: Array.from({ length: 300 }, (_, index) => ({ index, text: "y".repeat(10_000) })) };
  await refused(api.call(realKey, { method: "onboarding.pending" }), "RESPONSE_TOO_LARGE");
  const paged = await api.call(realKey, { method: "onboarding.pending", slice: { offset: 200, limit: 100 } });
  expect(paged.slice).toEqual({ offset: 200, limit: 100, total: 300 });
  expect((await api.batch(realKey, [{ method: "onboarding.pending" }, { method: "onboarding.pending", slice: { offset: 0, limit: 1 } }])).map(item => item.ok ? 200 : [item.status, item.error.code])).toEqual([[413, "RESPONSE_TOO_LARGE"], 200]);
});

test("what the domain returned is copied before anything is removed, and dates come back as JSON text", async () => {
  const { api, results } = setup();
  // Stands in for an object the domain keeps in a cache and hands to every caller.
  const cached = { organization: { name: "Olentra", accountId: "ACC-1" }, items: [{ id: TEST_APP, phone: "+91 90000 00000", notes: ["a"], ip: "203.0.113.7" }], at: new Date("2026-12-24T06:00:00.000Z"), missing: undefined, list: [undefined, 1] };
  const before = structuredClone(cached);
  results["application.list"] = cached;
  const { data } = await api.call(realKey, { method: "application.list" });
  expect(data).toEqual({ organization: { name: "Olentra" }, items: [{ id: TEST_APP }], at: "2026-12-24T06:00:00.000Z", list: [null, 1] });
  expect(cached).toEqual(before);
  expect((data as any).organization).not.toBe(cached.organization);
  // A handler that returns nothing gives null, as JSON has no undefined.
  results["program.list"] = () => undefined;
  expect(await api.call(realKey, { method: "program.list" })).toEqual({ data: null });
  for (const value of [0, false, "", [], null]) {
    results["program.list"] = () => value;
    expect(await api.call(realKey, { method: "program.list" })).toEqual({ data: value });
  }
});

test("errors from the domain pass through unchanged", async () => {
  const { api, results } = setup();
  const notFound = new DomainError("NOT_FOUND", "Application not found."), forbidden = new DomainError("FORBIDDEN", "Your internship staff role does not allow this action."), broken = new TypeError("Cannot read properties of undefined");
  for (const error of [notFound, forbidden, broken]) {
    results["application.get"] = () => { throw error; };
    expect(await api.call(realKey, { method: "application.get", params: { id: TEST_APP } }).then(() => null, caught => caught)).toBe(error);
  }
});

test("the domain's own policy still decides what a role may read", async () => {
  const { api, results, executed } = setup();
  // The first thing the real execute does for staff (app/command-dispatcher.ts).
  const withPolicy = (method: string) => (params: Record<string, any>, actor: Principal | null) => { authorizeStaff(method, params, actor!); return { method }; };
  for (const method of Object.keys(READS)) results[method] = withPolicy(method);
  const key = keyOf(reviewer);
  expect(await api.call(key, { method: "application.list" })).toEqual({ data: { method: "application.list" } });
  expect(await api.call(key, { method: "application.get", params: { id: REAL_APP } })).toEqual({ data: { method: "application.get" } });
  await refused(api.call(key, { method: "email.log" }), "FORBIDDEN", "Internship admin access is required.");
  await refused(api.call(key, { method: "offer.list" }), "FORBIDDEN", "Internship admin access is required.");
  await refused(api.call(key, { method: "task.list" }), "FORBIDDEN", "Your internship staff role does not allow this action.");
  await refused(api.call(key, { method: "team.get", params: { id: "TEAM-real" } }), "FORBIDDEN", "Your internship staff role does not allow this action.");
  expect((await api.batch(key, [{ method: "email.log" }, { method: "application.list" }])).map(item => item.ok ? 200 : item.status)).toEqual([403, 200]);
  // An admin passes every check of that policy, which is why the read table has to exist.
  for (const method of ["email.log", "offer.list", "task.list"]) expect(await api.call(realKey, { method })).toEqual({ data: { method } });
  expect(executed.every(call => call.actor!.role === "company")).toBe(true);
});

// ---- Steps 2 and 7: the staff member is read fresh, before and after ----

test("a key whose account is gone, disabled, not staff or without a role is refused on the next request", async () => {
  const { api, accounts, executed } = setup();
  await api.call(realKey, { method: "program.list" });
  const intern = { ...admin, role: "intern", staffRole: undefined, applicationId: TEST_APP } as Principal;
  for (const state of [null, intern, { ...admin, role: "intern" } as Principal, { ...admin, staffRole: null }, { ...admin, staffRole: undefined }, { ...admin, staffRole: "" }]) {
    accounts.set(admin.id, state);
    await refused(api.call(realKey, { method: "program.list" }), "UNAUTHENTICATED", /disabled or has no role/);
    await refused(api.whoami(realKey), "UNAUTHENTICATED");
    await refused(api.batch(realKey, [{ method: "program.list" }]), "UNAUTHENTICATED");
  }
  await refused(api.call({ ...realKey, accountId: "ACC-nobody" }, { method: "program.list" }), "UNAUTHENTICATED");
  expect(executed.length).toBe(1);
  // A role edit applies at once: the next read runs as the new role.
  accounts.set(admin.id, { ...reviewer, id: admin.id });
  await api.call(realKey, { method: "program.list" });
  expect(executed.at(-1)!.actor!.staffRole).toBe("reviewer");
});

const ACCOUNT_GONE = "This key's staff account was disabled or lost its role while the request ran, so nothing was returned. Ask an internship admin to restore the account.";
const ACCESS_CHANGED = "This staff account's access changed while the request ran, so nothing was returned. Ask again.";

test("a result is dropped when the account disappears or its access changes while the read runs", async () => {
  const changes: [string, Principal | null, string, number, string][] = [
    // Gone, disabled or no longer staff: the key signs nobody in any more.
    ["the account disappears", null, "UNAUTHENTICATED", 401, ACCOUNT_GONE],
    ["the account stops being staff", { ...admin, role: "intern", staffRole: undefined } as Principal, "UNAUTHENTICATED", 401, ACCOUNT_GONE],
    ["the account stops being staff but keeps a role", { ...admin, role: "intern" } as Principal, "UNAUTHENTICATED", 401, ACCOUNT_GONE],
    ["the role is taken away", { ...admin, staffRole: null }, "UNAUTHENTICATED", 401, ACCOUNT_GONE],
    // Still staff, with other access than when the read began: the key is as good as before, so the caller is told to ask again.
    ["the role changes", { ...admin, staffRole: "reviewer", permissions: ["applications.read"] }, "CONFLICT", 409, ACCESS_CHANGED],
    ["sessionVersion changes", { ...admin, sessionVersion: admin.sessionVersion + 1 }, "CONFLICT", 409, ACCESS_CHANGED],
    ["both change, as when an admin gives the person another role", { ...reviewer, id: admin.id, sessionVersion: admin.sessionVersion + 1 }, "CONFLICT", 409, ACCESS_CHANGED],
  ];
  for (const [, after, code, status, message] of changes) {
    const { api, accounts, results, executed, accountReads } = setup();
    results["application.list"] = () => { accounts.set(admin.id, after); return { items: [{ name: "Rhea Real" }] }; };
    const error = await refused(api.call(realKey, { method: "application.list" }), code, message);
    expect(staffApiStatus(error)).toBe(status);
    expect(executed.length).toBe(1);
    expect(accountReads()).toBe(2);
  }
  // Asked again after a conflict, the same key answers, and the read runs as the person is now.
  const again = setup();
  let edits = 0;
  again.results["application.list"] = (_params: Record<string, any>, actor: Principal | null) => { if (!edits++) again.accounts.set(admin.id, { ...reviewer, id: admin.id, sessionVersion: 4 }); return { readAs: actor!.staffRole }; };
  await refused(again.api.call(realKey, { method: "application.list" }), "CONFLICT", ACCESS_CHANGED);
  expect(await again.api.call(realKey, { method: "application.list" })).toEqual({ data: { readAs: "reviewer" } });
  expect(again.executed.map(call => call.actor!.staffRole)).toEqual(["admin", "reviewer"]);

  // A Test-mode key that is no longer an admin gets the same answer during a read as on the next one,
  // although its role and sessionVersion changed as well: asking again would not help.
  const lost = setup();
  lost.results["application.list"] = () => { lost.accounts.set(admin.id, { ...admin, staffRole: "reviewer", permissions: ["applications.read"], sessionVersion: 4 }); return { items: [] }; };
  await refused(lost.api.call(testKey, { method: "application.list" }), "FORBIDDEN", /internship admin/);
  await refused(lost.api.call(testKey, { method: "application.list" }), "FORBIDDEN");
  expect(lost.executed.length).toBe(1);
  // While its account is still an admin, a Test-mode key is told to ask again like any other.
  const bumped = setup();
  bumped.results["application.list"] = () => { bumped.accounts.set(admin.id, { ...admin, sessionVersion: 4 }); return { items: [] }; };
  await refused(bumped.api.call(testKey, { method: "application.list" }), "CONFLICT", ACCESS_CHANGED);

  // Nothing changed: the result is returned, after exactly one read of the account before and one after.
  const steady = setup();
  steady.results["application.list"] = { items: [{ name: "Rhea Real" }] };
  expect(await steady.api.call(realKey, { method: "application.list" })).toEqual({ data: { items: [{ name: "Rhea Real" }] } });
  expect(steady.accountReads()).toBe(2);
  await steady.api.whoami(realKey);
  expect(steady.accountReads()).toBe(3);
});

// ---- Batches ----

test("a batch must be a list of 1 to 16 calls", async () => {
  const { api, executed, accountReads } = setup();
  for (const requests of [undefined, null, {}, { calls: [] }, "program.list", 3, [], Array.from({ length: 17 }, () => ({ method: "program.list" }))]) {
    await refused(api.batch(realKey, requests), "INVALID_REQUEST", /"calls" must be a list of 1 to 16 requests/);
  }
  expect(accountReads()).toBe(0);
  expect(executed).toEqual([]);
  const items = await api.batch(realKey, Array.from({ length: 16 }, () => ({ method: "program.list" })));
  expect(items.length).toBe(16);
  expect(items.every(item => item.ok)).toBe(true);
  expect(STAFF_API_LIMITS.maxBatch).toBe(16);
});

test("each batch item fails or succeeds on its own, in the order it was sent", async () => {
  const { api, results, executed, logs, accountReads } = setup();
  results["application.get"] = (params: Record<string, any>) => { if (params.id === "A404") throw new DomainError("NOT_FOUND", "Application not found."); return { id: params.id, name: "Tara Test", phone: "+91 90000 00000" }; };
  results["team.get"] = () => { throw new TypeError("row 42 of intern_teams has no members"); };
  results["onboarding.pending"] = { items: [{ n: 1 }, { n: 2 }, { n: 3 }] };
  const items = await api.batch(realKey, [
    { method: "application.get", params: { id: "A1" } },
    { method: "application.update", params: { id: "A1", patch: { status: "Selected" } } },
    { method: "application.get", params: { id: { $ne: "" } } },
    null,
    { method: "application.get", params: { id: "A404" } },
    { method: "team.get", params: { id: "TEAM-flag" } },
    { method: "onboarding.pending", slice: { offset: 1, limit: 1 } },
    { method: "application.get", params: { id: "A2" }, include: ["contact"] },
    "program.list",
  ]);
  expect(items).toEqual([
    { ok: true, data: { id: "A1", name: "Tara Test" } },
    { ok: false, status: 403, error: { code: "FORBIDDEN", message: NOT_AVAILABLE } },
    { ok: false, status: 400, error: { code: "INVALID_REQUEST", message: "\"id\" must be an id: 1 to 120 letters, digits, \"-\" or \"_\"." } },
    { ok: false, status: 400, error: { code: "INVALID_REQUEST", message: "Send one JSON object with a \"method\" and, when the read takes any, \"params\"." } },
    { ok: false, status: 404, error: { code: "NOT_FOUND", message: "Application not found." } },
    // An unexpected failure says nothing about its cause to the caller; the cause goes to the log.
    { ok: false, status: 500, error: { code: "INTERNAL", message: "The internship service is temporarily unavailable. Please retry." } },
    { ok: true, data: { items: [{ n: 2 }] }, slice: { offset: 1, limit: 1, total: 3 } },
    { ok: true, data: { id: "A2", name: "Tara Test", phone: "+91 90000 00000" } },
    { ok: false, status: 400, error: { code: "INVALID_REQUEST", message: "Send one JSON object with a \"method\" and, when the read takes any, \"params\"." } },
  ]);
  expect(executed.map(call => call.method)).toEqual(["application.get", "application.get", "team.get", "onboarding.pending", "application.get"]);
  // One sign-in check for the whole batch before, one after.
  expect(accountReads()).toBe(2);
  const failure = logs.find(entry => entry.message === "Staff API batch read failed")!;
  expect(failure.level).toBe("warn");
  expect(Object.keys(failure.fields!)).toEqual(["keyId", "method", "error"]);
  expect([failure.fields!.keyId, failure.fields!.method]).toEqual([realKey.id, "team.get"]);

  // A Test-mode key's wall applies item by item.
  const walled = await api.batch(testKey, [{ method: "email.log" }, { method: "application.get", params: { id: REAL_APP } }, { method: "program.list" }]);
  expect(walled.map(item => item.ok ? "ok" : `${item.status} ${item.error.code}`)).toEqual(["403 TEST_SCOPE", "403 TEST_SCOPE", "ok"]);
});

test("a batch does one sign-in check before and one after, and returns nothing when the second fails", async () => {
  const { api, accounts, results, executed, accountReads } = setup();
  const sixteen = Array.from({ length: 16 }, (_, index) => ({ method: "application.list", params: { page: index + 1 } }));
  await api.batch(realKey, sixteen);
  expect(accountReads()).toBe(2);
  expect(executed.length).toBe(16);

  // Access changes during the last read: none of the sixteen results is returned, and the caller is told to ask again.
  results["application.list"] = (params: Record<string, any>) => { if (params.page === 16) accounts.set(admin.id, { ...admin, sessionVersion: 9 }); return { items: [{ name: "Rhea Real" }] }; };
  const changed = await refused(api.batch(realKey, sixteen), "CONFLICT", ACCESS_CHANGED);
  expect(staffApiStatus(changed)).toBe(409);
  expect(executed.length).toBe(32);
  expect(accountReads()).toBe(4);
  // Sent again, the same batch is answered in full: nothing changes under it this time.
  expect((await api.batch(realKey, sixteen)).map(item => item.ok)).toEqual(Array.from({ length: 16 }, () => true));
  expect(executed.length).toBe(48);
  expect(accountReads()).toBe(6);
  // The account is disabled during the last read: that is a failed sign-in, not something to ask again about.
  results["application.list"] = (params: Record<string, any>) => { if (params.page === 16) accounts.set(admin.id, null); return { items: [{ name: "Rhea Real" }] }; };
  const gone = await refused(api.batch(realKey, sixteen), "UNAUTHENTICATED", ACCOUNT_GONE);
  expect(staffApiStatus(gone)).toBe(401);
  expect(executed.length).toBe(64);
  // Signed out before the batch starts: nothing runs.
  await refused(api.batch(realKey, sixteen), "UNAUTHENTICATED", /disabled or has no role/);
  expect(executed.length).toBe(64);
});

test("a batch never runs more than 6 reads at once and keeps the order of its items", async () => {
  const { api, results } = setup();
  let running = 0, peak = 0;
  const finished: number[] = [];
  results["application.list"] = async (params: Record<string, any>) => {
    peak = Math.max(peak, ++running);
    // Later items finish sooner, so order has to come from the request, not from timing.
    await new Promise(resolve => setTimeout(resolve, 2 + (16 - params.page) % 4 * 3));
    running--;
    finished.push(params.page);
    return { page: params.page };
  };
  const items = await api.batch(realKey, Array.from({ length: 16 }, (_, index) => ({ method: "application.list", params: { page: index + 1 } })));
  expect(peak).toBe(6);
  expect(STAFF_API_LIMITS.maxInFlight).toBe(6);
  expect(items).toEqual(Array.from({ length: 16 }, (_, index) => ({ ok: true, data: { page: index + 1 } })));
  expect(finished).not.toEqual(Array.from({ length: 16 }, (_, index) => index + 1));
  // Fewer items than 6 all run together.
  peak = 0;
  await api.batch(realKey, [{ method: "application.list", params: { page: 1 } }, { method: "application.list", params: { page: 2 } }]);
  expect(peak).toBe(2);
});

test("one key never has more than 6 reads running, however many calls and batches it sends at once", async () => {
  const { api, results } = setup();
  const running = new Map<string, number>(), peak = new Map<string, number>();
  let together = 0, most = 0, started = 0;
  results["application.list"] = async (_params: Record<string, any>, actor: Principal | null) => {
    const who = actor!.id, now = (running.get(who) || 0) + 1;
    running.set(who, now);
    peak.set(who, Math.max(peak.get(who) || 0, now));
    most = Math.max(most, ++together);
    started++;
    await Bun.sleep(2);
    running.set(who, running.get(who)! - 1);
    together--;
    return { ok: true };
  };
  const sixteen = Array.from({ length: 16 }, (_, index) => ({ method: "application.list", params: { page: index + 1 } }));
  // Six batches of sixteen and six single calls in the same moment: what six requests in flight can bring.
  const answers = await Promise.all([
    ...Array.from({ length: 6 }, () => api.batch(realKey, sixteen)), ...Array.from({ length: 6 }, () => api.call(realKey, { method: "application.list" })),
    // Another person's key at the same time has places of its own.
    api.batch(keyOf(reviewer), sixteen),
  ]);
  expect(started).toBe(6 * 16 + 6 + 16);
  expect([peak.get(admin.id), peak.get(reviewer.id)]).toEqual([6, 6]);
  expect(most).toBeGreaterThan(6);
  expect(most).toBeLessThanOrEqual(12);
  expect(answers.slice(0, 6).every(items => (items as unknown[]).length === 16 && (items as { ok: boolean }[]).every(item => item.ok))).toBe(true);
  expect(STAFF_API_LIMITS.maxInFlight).toBe(6);
  // Two keys of the same person are two keys: each has its own six.
  peak.clear();
  await Promise.all([api.batch(realKey, sixteen), api.batch({ ...realKey, id: "STK-second" }, sixteen)]);
  expect(peak.get(admin.id)).toBe(12);
});

test("reads wait their turn in the order they came, a failed read frees its place, and a single call is not kept behind a whole batch", async () => {
  const { api, results } = setup();
  const reads: { page: number; who: string; finish: (fail?: boolean) => void }[] = [];
  results["application.list"] = (params: Record<string, any>, actor: Principal | null) => new Promise((resolve, reject) => {
    reads.push({ page: params.page, who: actor!.id, finish: fail => fail ? reject(new DomainError("NOT_FOUND", "That page is gone.")) : resolve({ page: params.page }) });
  });
  const single = (page: number, key = realKey) => api.call(key, { method: "application.list", params: { page } }).then(result => (result.data as { page: number }).page, error => String(error.code));
  const pages = () => reads.map(read => read.page);

  const nine = Array.from({ length: 9 }, (_, index) => single(index + 1));
  await until(() => reads.length === 6);
  await Bun.sleep(5);
  expect(pages()).toEqual([1, 2, 3, 4, 5, 6]);
  // The third fails: its place goes to the read that has waited longest.
  reads[2]!.finish(true);
  await until(() => reads.length === 7);
  expect(pages().at(-1)).toBe(7);
  // A read that arrives now stands behind the two still waiting, and another key is not held up at all.
  const late = single(10), elsewhere = single(77, keyOf(reviewer));
  await until(() => reads.length === 8);
  expect([reads.at(-1)!.page, reads.at(-1)!.who]).toEqual([77, reviewer.id]);
  reads[0]!.finish();
  await until(() => reads.length === 9);
  reads[1]!.finish();
  await until(() => reads.length === 10);
  reads[3]!.finish();
  await until(() => reads.length === 11);
  expect(pages().slice(8)).toEqual([8, 9, 10]);
  for (const read of reads) read.finish();
  expect(await Promise.all([...nine, late, elsewhere])).toEqual([1, 2, "NOT_FOUND", 4, 5, 6, 7, 8, 9, 10, 77]);

  // A batch holds all six places and has ten more reads to make. A single call that comes now is next, not seventeenth.
  reads.length = 0;
  const batch = api.batch(realKey, Array.from({ length: 16 }, (_, index) => ({ method: "application.list", params: { page: index + 1 } })));
  await until(() => reads.length === 6);
  const between = single(100);
  await Bun.sleep(5);
  expect(reads.length).toBe(6);
  reads[0]!.finish();
  await until(() => reads.length === 7);
  expect(pages().at(-1)).toBe(100);
  // Everything left is finished as it starts; the key's places are all free again afterwards.
  let done = 0;
  const finishing = (async () => { while (done < 17) { await until(() => reads.length > done); reads[done++]!.finish(); } })();
  expect((await batch).map(item => item.ok)).toEqual(Array.from({ length: 16 }, () => true));
  expect(await between).toBe(100);
  await finishing;
  reads.length = 0;
  const again = Array.from({ length: 6 }, (_, index) => single(index + 1));
  await until(() => reads.length === 6);
  for (const read of reads) read.finish();
  expect(await Promise.all(again)).toEqual([1, 2, 3, 4, 5, 6]);
});

test("the results of a batch together fit one answer, and a read that no longer fits is left out in its place", async () => {
  const { api, results, executed } = setup();
  const max = STAFF_API_LIMITS.maxResponseBytes;
  /** The answer as the routes send it. */
  const sent = (items: unknown) => Buffer.byteLength(JSON.stringify({ ok: true, data: { results: items } }));
  const outcome = (item: { ok: true } | { ok: false; status: number; error: { code: string } }) => item.ok ? "ok" : `${item.status} ${item.error.code}`;
  // 900 KB each: fine one at a time, too much three times over.
  results["program.list"] = "x".repeat(900 * 1024);
  results["template.list"] = { note: "small" };
  const items = await api.batch(realKey, [{ method: "program.list" }, { method: "program.list" }, { method: "program.list" }, { method: "template.list" }, { method: "application.update" }, { method: "program.list" }]);
  // Kept in the order asked for: the first two fit, the small one after them still does, the large ones no longer do.
  expect(items.map(outcome)).toEqual(["ok", "ok", "413 RESPONSE_TOO_LARGE", "ok", "403 FORBIDDEN", "413 RESPONSE_TOO_LARGE"]);
  expect(items[2]).toEqual({ ok: false, status: 413, error: { code: "RESPONSE_TOO_LARGE", message: "The results of this batch together are larger than 2 MB, so this read was left out. Ask for it again on its own, or in a smaller batch." } });
  expect(items[3]).toEqual({ ok: true, data: { note: "small" } });
  expect(sent(items)).toBeLessThanOrEqual(max);
  // Every read ran: which of them fit is known only once all are in.
  expect(executed.length).toBe(5);
  // What was left out answers when asked for again.
  expect((await api.batch(realKey, [{ method: "program.list" }, { method: "program.list" }])).map(outcome)).toEqual(["ok", "ok"]);

  // Around the limit, with a sliced read in the batch: the answer never passes the limit, and
  // nothing is left out while there is clearly still room.
  results["onboarding.pending"] = { items: [{ n: 1 }, { n: 2 }, { n: 3 }] };
  const others = [{ method: "template.list" }, { method: "onboarding.pending", slice: { offset: 1, limit: 1 } }, { method: "application.update" }];
  for (const short of [64 * 1024, 8 * 1024, 2048, 1024, 700, 512, 400, 300, 200, 100, 50, 20, 2, 1]) {
    results["program.list"] = "x".repeat(max - short);
    for (const calls of [[{ method: "program.list" }, ...others], [...others, { method: "program.list" }]]) {
      const answer = await api.batch(realKey, calls);
      expect(sent(answer)).toBeLessThanOrEqual(max);
      const large = answer[calls.findIndex(call => call.method === "program.list")]!;
      if (short >= 8 * 1024) expect(large.ok).toBe(true);
      if (!large.ok) expect(large.error.code).toBe("RESPONSE_TOO_LARGE");
      // The small reads around it are never the ones to go.
      expect(answer.filter(item => item !== large).map(outcome)).toEqual(["ok", "ok", "403 FORBIDDEN"]);
    }
  }
  // A read that all but fills the answer, followed by fifteen more: there is always room left to tell each of them it was left out.
  for (const short of [6000, 3000, 1000, 400]) {
    results["program.list"] = "x".repeat(max - short);
    const crowded = await api.batch(realKey, Array.from({ length: 16 }, () => ({ method: "program.list" })));
    expect(sent(crowded)).toBeLessThanOrEqual(max);
    expect(crowded.filter(item => item.ok).length).toBeLessThanOrEqual(1);
    expect(crowded.filter(item => !item.ok).every(item => !item.ok && item.error.code === "RESPONSE_TOO_LARGE")).toBe(true);
  }
  // Sixteen reads of 150 KB: thirteen fit in 2 MB, and the three after them are told so.
  results["program.list"] = "x".repeat(150 * 1024);
  const sixteen = await api.batch(realKey, Array.from({ length: 16 }, () => ({ method: "program.list" })));
  expect(sixteen.map(outcome)).toEqual([...Array.from({ length: 13 }, () => "ok"), "413 RESPONSE_TOO_LARGE", "413 RESPONSE_TOO_LARGE", "413 RESPONSE_TOO_LARGE"]);
  expect(sent(sixteen)).toBeLessThanOrEqual(max);
});

// ---- whoami ----

test("whoami tells an admin who they are, what the key is and every read in the table", async () => {
  const { api, executed, accountReads } = setup({ now: () => new Date("2026-12-24T18:29:59.000Z") });
  expect(await api.whoami(realKey)).toEqual({
    key: { id: "STK-real", label: "Asha's laptop", scope: "real", readOnly: true, expiresAt: "2027-01-31T00:00:00.000Z" },
    staff: { name: "Asha Admin", role: "admin", roleName: "Admin", admin: true, mentoring: false, permissions: [] },
    methods: Object.keys(READS),
    today: "2026-12-24", now: "2026-12-24T18:29:59.000Z", limits: STAFF_API_LIMITS,
  });
  expect(accountReads()).toBe(1);
  expect(executed).toEqual([]);
  // Midnight in India is 18:30 UTC.
  expect((await setup({ now: () => new Date("2026-12-24T18:30:00.000Z") }).api.whoami(realKey)).today).toBe("2026-12-25");
  expect((await setup({ now: () => new Date("2026-12-31T20:00:00.000Z") }).api.whoami(realKey)).today).toBe("2027-01-01");
  expect(STAFF_API_LIMITS).toEqual({ maxBatch: 16, maxBodyBytes: 65536, maxResponseBytes: 2097152, readsPerMinute: 300, maxInFlight: 6, includePerTenMinutes: 20, maxSlice: 100 });
});

test("whoami lists only the reads a role may use, including the three checked inside their services", async () => {
  const { api } = setup();
  const reviewerView = await api.whoami(keyOf(reviewer));
  expect(reviewerView.staff).toEqual({ name: "Ravi Reviewer", role: "reviewer", roleName: "Reviewer", admin: false, mentoring: false, permissions: ["applications.read"] });
  // The policy alone would also pass template.list, checkin.list and the standup reads: their services would then refuse.
  expect(reviewerView.methods).toEqual(["application.list", "application.get", "email.progress", "certificate.verify", "publicAssignment.aiReview", "program.batches"]);
  const mentorView = await api.whoami(keyOf(mentor));
  expect(mentorView.staff.mentoring).toBe(true);
  expect(mentorView.methods).toEqual(["email.progress", "certificate.verify", "task.list", "project.list", "project.plan.get", "team.get", "checkin.list", "attendance.standup.get", "attendance.standup.session", "program.batches"]);
  expect((await api.whoami(keyOf(messenger))).methods).toEqual(["application.list", "application.get", "email.progress", "certificate.verify", "publicAssignment.aiReview", "template.list", "program.batches"]);
  // The standup service lets a mentor in only if their role can see teams or projects, so a mentoring role with neither is not offered the two reads.
  const { api: coached, accounts: coaches } = setup();
  coaches.set(mentor.id, { ...mentor, staffRole: "ROLE-coach", staffRoleName: "Coach", permissions: ["interns.read"] });
  expect((await coached.whoami(keyOf(mentor))).methods).toEqual(["email.progress", "certificate.verify", "checkin.list", "program.batches"]);
  coaches.set(mentor.id, { ...mentor, staffRole: "ROLE-coach", staffRoleName: "Coach", permissions: ["interns.read", "projects.summary", "projects.read"] });
  expect((await coached.whoami(keyOf(mentor))).methods).toEqual(["email.progress", "certificate.verify", "project.list", "project.plan.get", "team.get", "checkin.list", "attendance.standup.get", "attendance.standup.session", "program.batches"]);
  // Seeing teams is not enough without a mentoring role.
  coaches.set(mentor.id, { ...mentor, staffRole: "ROLE-coach", staffRoleName: "Coach", mentoring: false, permissions: ["interns.read", "teams.read"] });
  expect((await coached.whoami(keyOf(mentor))).methods).toEqual(["email.progress", "certificate.verify", "team.get", "checkin.list", "program.batches"]);
  // No role name stored, and a key with no end date.
  const { api: bare, accounts } = setup();
  accounts.set(reviewer.id, { ...reviewer, staffRoleName: undefined, permissions: undefined });
  const view = await bare.whoami({ ...keyOf(reviewer), expiresAt: null });
  expect([view.staff.roleName, view.staff.permissions, view.key.expiresAt]).toEqual([null, [], null]);
  expect(view.methods).toEqual(["email.progress", "certificate.verify", "program.batches"]);
});

test("whoami for a Test-mode key leaves out the reads it would be refused", async () => {
  const { api } = setup();
  const view = await api.whoami(testKey);
  expect(view.key).toEqual({ id: "STK-test", label: "Test mode", scope: "test", readOnly: true, expiresAt: null });
  expect(view.staff.admin).toBe(true);
  expect(view.methods).toEqual(Object.keys(READS).filter(name => name !== "email.log" && name !== "email.progress"));
  // Nothing about the key's secret or the account's id is given out.
  expect(JSON.stringify(view)).not.toContain(admin.id);
  expect(JSON.stringify(view)).not.toContain("abcd");
});

// ---- The real read table ----

test("with the real read table, no key can send testMode and a Test-mode key reaches the domain only where the table says so", async () => {
  const sample = (spec: ParamSpec): unknown => spec.type === "id" ? "A1" : spec.type === "text" ? "x" : spec.type === "enum" ? spec.values[0] : spec.type === "int" ? spec.min : spec.type === "bool" ? false : spec.type === "day" ? "2026-01-05" : spec.type === "instant" ? "2026-01-05T10:00:00Z" : [];
  const requestFor = (method: string) => ({ method, params: Object.fromEntries((STAFF_API_READS[method]!.required || []).map(name => [name, sample(STAFF_API_READS[method]!.params[name]!)])) });
  const methods = Object.keys(STAFF_API_READS);
  expect(methods.length).toBeGreaterThan(40);
  // No `reads` option: this is the table the server runs with. The fake database holds no record
  // called "A1", so every check a Test-mode key needs before a read fails.
  const { api, executed, results } = setup({ reads: undefined });
  expect((await api.whoami(realKey)).methods).toEqual(methods);
  results["certificate.verify"] = { valid: false };

  for (const method of methods) {
    const request = requestFor(method);
    await api.call(realKey, request);
    expect(executed.at(-1)).toMatchObject({ method, params: request.params, key: "" });
    expect("testMode" in executed.at(-1)!.params).toBe(false);
    for (const key of [realKey, testKey]) await refused(api.call(key, { method, params: { ...request.params, testMode: true } }), "INVALID_REQUEST", /"testMode" cannot be sent/);
  }
  expect(executed.length).toBe(methods.length);

  executed.length = 0;
  const reached: string[] = [];
  // Open to a Test-mode key without proving a record first: the rule needs no lookup, and no required param is an id that must be test data.
  const open = (method: string) => ["force", "content", "verify"].includes(STAFF_API_READS[method]!.test.kind) && !(STAFF_API_READS[method]!.required || []).some(name => Object.hasOwn(STAFF_API_READS[method]!.testParams || {}, name));
  for (const method of methods) {
    const request = requestFor(method), before = executed.length;
    const error = await api.call(testKey, request).then(() => null, caught => caught);
    if (executed.length > before) reached.push(method);
    if (!open(method)) expect(error?.code).toBe("TEST_SCOPE");
    else expect(executed.at(-1)!.params).toEqual(STAFF_API_READS[method]!.test.kind === "force" ? { ...request.params, testMode: true } : request.params);
  }
  expect(reached).toEqual(methods.filter(open));
  expect((await api.whoami(testKey)).methods).toEqual(methods.filter(method => STAFF_API_READS[method]!.test.kind !== "refuse"));
});

// ---- Status codes and logs ----

test("staffApiStatus maps the staff API's own codes and leaves the rest to the shared table", () => {
  const status = (code: string) => staffApiStatus(new DomainError(code, "x"));
  expect(status("TEST_SCOPE")).toBe(403);
  expect(status("RESPONSE_TOO_LARGE")).toBe(413);
  expect(["INVALID_REQUEST", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "RATE_LIMITED", "CONFLICT", "SERVICE_UNAVAILABLE", "SOMETHING_NEW"].map(status)).toEqual([400, 401, 403, 404, 429, 409, 503, 400]);
  expect(staffApiStatus(new MongoError("connection closed"))).toBe(503);
  expect(staffApiStatus(new TypeError("boom"))).toBe(500);
  expect(staffApiStatus("TEST_SCOPE")).toBe(500);
  expect(staffApiStatus(undefined)).toBe(500);
});

test("logs never carry params or results", async () => {
  const { api, results, logs } = setup();
  results["application.list"] = { items: [{ id: REAL_APP, name: "RESULT-CANARY" }] };
  results["application.get"] = { id: TEST_APP, name: "RESULT-CANARY", phone: "RESULT-CANARY" };
  await api.call(realKey, { method: "application.list", params: { search: "PARAM-CANARY" } });
  await api.call(testKey, { method: "application.list", params: { search: "PARAM-CANARY" } }).catch(() => undefined);
  await api.call(realKey, { method: "application.get", params: { id: TEST_APP }, include: ["contact", "notes"] });
  await api.call(realKey, { method: "application.update", params: { id: "PARAM-CANARY" } }).catch(() => undefined);
  await api.call(realKey, { method: "application.list", params: { search: 5, extra: "PARAM-CANARY" } }).catch(() => undefined);
  await api.batch(realKey, [{ method: "application.list", params: { search: "PARAM-CANARY" } }, { method: "PARAM-CANARY" }]);
  await api.whoami(realKey);
  expect(logs.map(entry => entry.message)).toEqual(["Staff API Test-mode wall stopped a result", "Staff API read with include"]);
  expect(JSON.stringify(logs)).not.toContain("CANARY");
  // The API works the same with no logger at all.
  const quiet = createStaffApi({ account: async () => ({ ...admin }), execute: async () => ({ items: [{ applicationId: REAL_APP }] }), collection: () => ({ findOne: async () => ({ _id: REAL_APP }) }) as any, reads: READS });
  await refused(quiet.call(testKey, { method: "task.list" }), "TEST_SCOPE");
  await quiet.call(realKey, { method: "application.get", params: { id: TEST_APP }, include: ["contact"] });
});

// ---- redact.ts: the pure helpers ----

test("removeNeverFields removes whole key names at any depth and leaves its input alone", () => {
  const input = { ip: "203.0.113.7", tip: "kept", nested: { userAgent: "Browser", list: [{ fileId: "FILE-1", name: "kept" }, [{ accountId: "ACC-1" }], "ip", 4, null] }, clean: { description: "kept", items: [1, 2] } };
  const before = structuredClone(input);
  const output = removeNeverFields(input);
  expect(output).toEqual({ tip: "kept", nested: { list: [{ name: "kept" }, [{}], "ip", 4, null] }, clean: { description: "kept", items: [1, 2] } } as any);
  expect(input).toEqual(before);
  // Parts with nothing to remove are shared, not copied; a value with nothing to remove is returned as it is.
  expect(output.clean).toBe(input.clean);
  expect(removeNeverFields(input.clean)).toBe(input.clean);
  for (const value of [null, undefined, 0, "ip", true]) expect(removeNeverFields(value)).toBe(value);
  expect(removeNeverFields<unknown>([{ ip: 1 }, { ok: 1 }])).toEqual([{}, { ok: 1 }]);
  // Matching is by exact name and case.
  expect(removeNeverFields({ IP: 1, Ip: 1, ipaddress: 1, "ip ": 1, zip: 1, script: 1 })).toEqual({ IP: 1, Ip: 1, ipaddress: 1, "ip ": 1, zip: 1, script: 1 });
  // A "__proto__" key from JSON stays an ordinary key and is cleaned like any other.
  const parsed = removeNeverFields(JSON.parse(`{ "__proto__": { "ip": "203.0.113.7", "kept": 1 }, "ip": "203.0.113.7" }`));
  expect(Object.keys(parsed)).toEqual(["__proto__"]);
  expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
  expect(JSON.stringify(parsed)).toBe(`{"__proto__":{"kept":1}}`);
});

test("removeNeverFields leaves a flag where it takes a resume or attachment id out: true for an id, false for none", () => {
  const input = {
    name: "kept", resumeAttachmentId: "FILE-1",
    // Documents are a map keyed by checklist id; rows are lists, and lists inside lists.
    onboarding: { resumeAttachmentId: "", documents: { "id-proof": { attachmentId: "FILE-2", name: "id-proof.pdf" }, "address-proof": { attachmentId: null, name: "" } } },
    items: [{ id: 1, attachmentId: "FILE-3" }, { id: 2, attachmentId: null }, { id: 3 }, [{ id: 4, resumeAttachmentId: "FILE-4", attachmentId: "" }], "attachmentId", null],
    untouched: { hasResume: "nothing was taken out here, so this stays as it is", list: [1, 2] },
  };
  const before = structuredClone(input);
  const output = removeNeverFields(input);
  expect(output).toEqual({
    name: "kept", hasResume: true,
    onboarding: { hasResume: false, documents: { "id-proof": { name: "id-proof.pdf", hasAttachment: true }, "address-proof": { name: "", hasAttachment: false } } },
    items: [{ id: 1, hasAttachment: true }, { id: 2, hasAttachment: false }, { id: 3 }, [{ id: 4, hasResume: true, hasAttachment: false }], "attachmentId", null],
    untouched: { hasResume: "nothing was taken out here, so this stays as it is", list: [1, 2] },
  } as any);
  // The id itself is in nothing that comes out, and nothing that went in was changed.
  expect(JSON.stringify(output)).not.toContain("FILE-");
  expect(JSON.stringify(output)).not.toMatch(/attachmentId":/i);
  expect(input).toEqual(before);
  expect(output.untouched).toBe(input.untouched);
  expect(output.items[2]).toBe(input.items[2]);

  // An id is text that is not empty, and where there is no file the portal writes empty text or null.
  for (const id of ["FILE-1", "7", "00000000-0000-4000-8000-000000000001"]) expect(removeNeverFields<unknown>({ resumeAttachmentId: id, attachmentId: id })).toEqual({ hasResume: true, hasAttachment: true });
  for (const none of ["", null]) expect(removeNeverFields<unknown>({ resumeAttachmentId: none, attachmentId: none })).toEqual({ hasResume: false, hasAttachment: false });
  // A value of any other kind was never a file's id: the key only shares the name. It goes like any never-key and leaves no flag.
  for (const other of [0, 7, true, false, [], ["FILE-1"], {}, { id: "FILE-1" }]) expect(removeNeverFields<unknown>({ resumeAttachmentId: other, attachmentId: other, kept: 1 })).toEqual({ kept: 1 });
  // As with a review's scores, keyed by criterion: one labelled "Attachment id" gets the id "attachmentId" (modules/public-assignments/assignment-config.mjs).
  expect(removeNeverFields<unknown>({ review: { scores: { quality: 4, attachmentId: 3 }, total: 7 } })).toEqual({ review: { scores: { quality: 4 }, total: 7 } });
  // Each id has its own flag, and no other never-key leaves one.
  expect(removeNeverFields<unknown>({ resumeAttachmentId: "FILE-1" })).toEqual({ hasResume: true });
  expect(removeNeverFields<unknown>({ attachmentId: "FILE-1" })).toEqual({ hasAttachment: true });
  expect(removeNeverFields<unknown>({ fileId: "FILE-1", coverImageId: "MED-1", accountId: "ACC-1", tokenHash: "hash" })).toEqual({});

  // A field of that name the result already has is the handler's own answer. It is never overwritten,
  // whichever of the two comes first and whatever it holds, and it is cleaned like any other field.
  expect(removeNeverFields<unknown>({ hasResume: false, resumeAttachmentId: "FILE-1" })).toEqual({ hasResume: false });
  expect(removeNeverFields<unknown>({ resumeAttachmentId: "", hasResume: true })).toEqual({ hasResume: true });
  expect(removeNeverFields<unknown>({ attachmentId: "FILE-1", hasAttachment: null })).toEqual({ hasAttachment: null });
  expect(removeNeverFields<unknown>({ hasAttachment: { count: 2, fileId: "FILE-2" }, attachmentId: "FILE-1", hasResume: "yes" })).toEqual({ hasAttachment: { count: 2 }, hasResume: "yes" });
  // A name an object only inherits is not a field of it.
  expect(removeNeverFields<unknown>(Object.assign(Object.create({ hasResume: "inherited" }), { resumeAttachmentId: "FILE-1" }))).toEqual({ hasResume: true });

  // A "__proto__" key from JSON stays an ordinary key here too, with its own flag inside.
  const parsed = removeNeverFields(JSON.parse(`{ "__proto__": { "attachmentId": "FILE-1" }, "resumeAttachmentId": "FILE-2" }`));
  expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
  expect(JSON.stringify(parsed)).toBe(`{"__proto__":{"hasAttachment":true},"hasResume":true}`);
});

test("removePaths follows dotted paths with \"*\" for every item, skips paths that lead nowhere and leaves its input alone", () => {
  const input = {
    phone: "1", offer: { policyAcceptance: { ip: "203.0.113.7", acceptedOn: "2026-12-01" }, status: "Accepted" },
    items: [{ id: 1, phone: "1", notes: ["a"], tags: [{ secret: 1, label: "x" }] }, { id: 2, phone: "2", tags: [] }, "text", null, [{ id: 3, phone: "3" }]],
    byPerson: { a: { phone: "1", name: "A" }, b: { phone: "2", name: "B" } }, untouched: { list: [1, 2, 3] },
  };
  const before = structuredClone(input);
  expect(removePaths(input, ["phone"])).toEqual({ ...before, phone: undefined } as any);
  expect(removePaths(input, ["offer.policyAcceptance.ip"]).offer).toEqual({ policyAcceptance: { acceptedOn: "2026-12-01" }, status: "Accepted" } as any);
  const output = removePaths(input, ["items.*.phone", "items.*.tags.*.secret", "items.*.notes"]);
  expect(output.items).toEqual([{ id: 1, tags: [{ label: "x" }] }, { id: 2, tags: [] }, "text", null, [{ id: 3 }]] as any);
  expect(output.untouched).toBe(input.untouched);
  expect(output.offer).toBe(input.offer);
  expect(input).toEqual(before);
  // Paths that lead nowhere change nothing and return the very same value.
  expect(removePaths(input, ["missing", "offer.missing.deeper", "items.*.missing", "phone.deeper", "untouched.list.*.x", ""])).toBe(input);
  // Names an object only inherits are not fields of it.
  expect(removePaths(input, ["constructor", "toString", "__proto__", "hasOwnProperty.call", "offer.constructor.name"])).toBe(input);
  const heir = Object.create({ phone: "1" });
  expect(removePaths(heir, ["phone"])).toBe(heir);
  expect(removePaths(input, undefined)).toBe(input);
  expect(removePaths(input, [])).toBe(input);
  for (const value of [null, undefined, 3, "text"]) expect(removePaths(value, ["a.b", "*.a"])).toBe(value);
  // "*" as the last part empties the list.
  expect(removePaths(input, ["items.*"]).items).toEqual([]);
  // A result shaped differently from what the author expected still loses the field: a plain name
  // met at a list is looked up in every item, and "*" met at an object means every value.
  expect(removePaths(input, ["items.phone"]).items).toEqual([{ id: 1, notes: ["a"], tags: [{ secret: 1, label: "x" }] }, { id: 2, tags: [] }, "text", null, [{ id: 3 }]] as any);
  expect(removePaths(input, ["byPerson.*.phone"]).byPerson).toEqual({ a: { name: "A" }, b: { name: "B" } } as any);
  expect(removePaths([{ phone: "1", name: "A" }], ["*.phone"])).toEqual([{ name: "A" }] as any);
  expect(removePaths(JSON.parse(`{ "__proto__": { "phone": "1", "name": "A" } }`), ["__proto__.phone"])).toEqual(JSON.parse(`{ "__proto__": { "name": "A" } }`));
});

test("applyValueRules changes only what a rule's path leads to and its value matches, and leaves its input alone", () => {
  const input = {
    reason: "The AI review failed: vendor text", other: "The AI review failed: kept, no rule names this field", empty: "", none: null,
    concerns: ["Fine.", "The name on the resume (A) doesn't match.", ["The name on the resume (nested)"], 7, null],
    history: [{ title: "Offer sent", detail: "typed", date: "d1" }, { title: "Interview scheduled", detail: "kept", date: "d2" }, { title: "Offer sent", date: "d3" }, { detail: "no title" }, "text", null],
    byId: { a: { hidden: true, url: "u1", note: "n1", label: "A" }, b: { hidden: false, url: "u2", label: "B" } }, untouched: { list: [1, 2, 3] },
  };
  const before = structuredClone(input);
  const rules: ValueRule[] = [
    { path: "reason", startsWith: "The AI review failed: ", becomes: "The AI review failed." },
    { path: "concerns.*", startsWith: "The name on the resume (", becomes: "The name on the resume doesn't match." },
    { path: "history.*", where: "title", is: ["Offer sent"], remove: ["detail"] },
    { path: "byId.*", where: "hidden", is: [true], remove: ["url", "note", "missing"] },
  ];
  const output = applyValueRules(input, rules);
  expect(output).toEqual({
    ...before, reason: "The AI review failed.",
    concerns: ["Fine.", "The name on the resume doesn't match.", ["The name on the resume doesn't match."], 7, null],
    history: [{ title: "Offer sent", date: "d1" }, { title: "Interview scheduled", detail: "kept", date: "d2" }, { title: "Offer sent", date: "d3" }, { detail: "no title" }, "text", null],
    byId: { a: { hidden: true, label: "A" }, b: { hidden: false, url: "u2", label: "B" } },
  } as any);
  expect(input).toEqual(before);
  // Parts with nothing to change are shared, and a value with nothing to change is returned as it is.
  expect(output.untouched).toBe(input.untouched);
  expect(output.history[1]).toBe(input.history[1]);
  expect(output.byId.b).toBe(input.byId.b);
  expect(applyValueRules(output, rules)).toBe(output);
  expect(applyValueRules(input, undefined)).toBe(input);
  expect(applyValueRules(input, [])).toBe(input);
  // Paths that lead nowhere, and values of another kind than the rule expects, change nothing.
  expect(applyValueRules(input, [{ path: "missing.reason", startsWith: "", becomes: "x." }, { path: "none", startsWith: "", becomes: "x." }, { path: "empty", startsWith: "", becomes: "x." }, { path: "untouched", startsWith: "", becomes: "x." }, { path: "reason", where: "title", is: ["Offer sent"], remove: ["detail"] }, { path: "history.*", where: "constructor", is: ["Offer sent"], remove: ["detail"] }])).toBe(input);
  for (const value of [null, undefined, 3, "The AI review failed: bare"]) expect(applyValueRules(value, rules)).toBe(value);
  // An empty beginning stands for any text that is not empty: the text is the only sign of a failure, whatever it says.
  expect(applyValueRules({ plan: { error: "Zoom said: meeting 123" }, ok: { error: "" }, off: { error: null } }, [{ path: "*.error", startsWith: "", becomes: "This step failed." }])).toEqual({ plan: { error: "This step failed." }, ok: { error: "" }, off: { error: null } });
  // A result shaped differently from what the rule's author expected is still changed: a list where one value was expected, a list of lists.
  expect(applyValueRules({ reason: ["The AI review failed: a", "fine"] }, rules)).toEqual({ reason: ["The AI review failed.", "fine"] } as any);
  expect(applyValueRules([{ history: [[{ title: "Offer sent", detail: "typed" }]] }], rules)).toEqual([{ history: [[{ title: "Offer sent" }]] }] as any);
  // Matching is exact: by whole value for "where" rules, from the first character for texts.
  expect(applyValueRules({ history: [{ title: "offer sent", detail: "kept" }, { title: "Offer sent again", detail: "kept" }], reason: " The AI review failed: kept" }, rules)).toEqual({ history: [{ title: "offer sent", detail: "kept" }, { title: "Offer sent again", detail: "kept" }], reason: " The AI review failed: kept" });
  // A "__proto__" key from JSON is an ordinary key here too.
  const parsed = applyValueRules(JSON.parse(`{ "history": [{ "title": "Offer sent", "detail": "typed", "__proto__": { "detail": "kept" } }] }`), rules);
  expect(JSON.stringify(parsed)).toBe(`{"history":[{"title":"Offer sent","__proto__":{"detail":"kept"}}]}`);
});

test("applicationIdsIn finds every application id in a text once, wherever it sits", () => {
  const text = JSON.stringify({ id: TEST_APP, again: TEST_APP, href: `/intern/dashboard/applications/${REAL_APP}?tab=notes`, joined: `${TEST_APP_2},${TEST_APP}`, keyed: { [NO_SUCH_APP]: 1 } });
  expect(applicationIdsIn(text)).toEqual([TEST_APP, REAL_APP, TEST_APP_2, NO_SUCH_APP]);
  // The shared pattern keeps no position between calls.
  expect(applicationIdsIn(text)).toEqual([TEST_APP, REAL_APP, TEST_APP_2, NO_SUCH_APP]);
  expect(applicationIdsIn("")).toEqual([]);
  expect(applicationIdsIn(JSON.stringify({ id: "OL-SAMPLE-123", other: "OL-1111", upper: TEST_APP.toUpperCase(), team: `TEAM-${TEST_APP.slice(3)}`, number: `OLENTRA-${TEST_APP.slice(3)}`, short: TEST_APP.slice(0, -1) }))).toEqual([]);
  // A longer id that ends in an application id is still caught.
  expect(applicationIdsIn(`POOL-${TEST_APP.slice(3)}`)).toEqual([TEST_APP]);
});

test("applicationIdsNamedIn finds every id under applicationId and applicationIds once, whatever the id looks like", () => {
  const input = {
    applicationId: "APP-2019-0001", again: { applicationId: "APP-2019-0001" },
    items: [{ id: "TASK-1", applicationId: TEST_APP, task: { applicationId: "legacy 7/A" } }, [{ applicationId: REAL_APP }], { applicationIds: ["APP-2019-0002", TEST_APP, ["APP-2019-0003"]] }],
    byTeam: { "TEAM-1": { applicationIds: [], lead: { applicationId: "" } } },
  };
  const before = structuredClone(input);
  // In the order they are met. Empty text is taken like any other: asked about, it is nobody's.
  expect(applicationIdsNamedIn(input)).toEqual(["APP-2019-0001", TEST_APP, "legacy 7/A", REAL_APP, "APP-2019-0002", "APP-2019-0003", ""]);
  expect(input).toEqual(before);
  // Only text is an id. Either key may hold one id or a list, and what lies under a key is looked through like the rest.
  expect(applicationIdsNamedIn({
    a: { applicationId: 7 }, b: { applicationId: null }, c: { applicationId: true }, d: { applicationIds: [5, null, { name: "not an id" }] },
    e: { applicationIds: "APP-one" }, f: { applicationId: ["APP-list-1", 5, null, "APP-list-2"] }, g: { applicationIds: { applicationId: "APP-inside" } }, h: { applicationId: { applicationIds: ["APP-deeper"] } },
  })).toEqual(["APP-one", "APP-list-1", "APP-list-2", "APP-inside", "APP-deeper"]);
  // Only these two names, written exactly so. An id under any other name is found by its shape alone (applicationIdsIn).
  expect(applicationIdsNamedIn({ id: "APP-2019-0001", ApplicationId: "APP-1", applicationID: "APP-2", application_id: "APP-3", applicationIdList: ["APP-4"], members: ["APP-5"], note: "applicationId: APP-6", "APP-7": { name: "keyed by id" } })).toEqual([]);
  for (const value of [null, undefined, "applicationId", 3, true, [], {}, ["applicationId", "APP-1"]]) expect(applicationIdsNamedIn(value)).toEqual([]);
  // A "__proto__" key from JSON is an ordinary key, and a name an object only inherits is not a key of it.
  expect(applicationIdsNamedIn(JSON.parse(`{ "__proto__": { "applicationId": "APP-proto" } }`))).toEqual(["APP-proto"]);
  expect(applicationIdsNamedIn(Object.create({ applicationId: "APP-inherited" }))).toEqual([]);
});

test("sliceRows pages the list at a path, reports the total and leaves its input alone", () => {
  const input = { count: 5, page: { items: [1, 2, 3, 4, 5], note: "kept" }, other: { list: ["a"] } };
  const before = structuredClone(input);
  const paged = sliceRows(input, "page.items", { offset: 1, limit: 2 })!;
  expect(paged).toEqual({ value: { count: 5, page: { items: [2, 3], note: "kept" }, other: { list: ["a"] } }, slice: { offset: 1, limit: 2, total: 5 } });
  expect(input).toEqual(before);
  expect(paged.value.other).toBe(input.other);
  expect(sliceRows(input, "page.items", { offset: 4, limit: 100 })!.value.page.items).toEqual([5]);
  expect(sliceRows(input, "page.items", { offset: 5, limit: 100 })).toEqual({ value: { ...before, page: { items: [], note: "kept" } }, slice: { offset: 5, limit: 100, total: 5 } });
  // The result itself can be the list.
  expect(sliceRows(["a", "b", "c"], "", { offset: 1, limit: 1 })).toEqual({ value: ["b"], slice: { offset: 1, limit: 1, total: 3 } });
  // No list at the path: null, so the caller leaves the result alone.
  for (const path of ["count", "page", "page.note", "page.missing", "missing.items", "page.items.0", ""]) expect(sliceRows(input, path, { offset: 0, limit: 1 })).toBeNull();
  for (const value of [null, undefined, "text", 3]) expect(sliceRows(value, "items", { offset: 0, limit: 1 })).toBeNull();
  // "*" has no meaning in a rows path, and an inherited name is not a path.
  expect(sliceRows({ a: { items: [1] } }, "*.items", { offset: 0, limit: 1 })).toBeNull();
  expect(sliceRows({}, "constructor", { offset: 0, limit: 1 })).toBeNull();
  expect(sliceRows(Object.create({ items: [1, 2, 3] }), "items", { offset: 0, limit: 1 })).toBeNull();
});
