import { expect, test } from "bun:test";
import { keepPaths } from "../../src/modules/staff-access/redact";
import { createStaffApi } from "../../src/modules/staff-access/staff-api";
import { memoryDb } from "./memory-db";

/** The further lookups: only the fields an entry names leave, whatever the portal answers with. */

test("only named fields are kept, at any depth, and never a whole object by mistake", () => {
  const data = { total: 2, secret: "s", items: [{ id: "A", name: "One", tags: ["x"], owner: { name: "Asha", email: "a@example.test" }, extra: { deep: 1 } }, { id: "B" }, { hidden: 1 }], byBatch: { "Batch 1": 3 }, empty: [] };
  expect(keepPaths(data, ["total", "items.*.id", "items.*.tags", "items.*.owner.name", "items.*.extra", "byBatch.*", "empty", "missing.*.x"])).toEqual({ total: 2, items: [{ id: "A", tags: ["x"], owner: { name: "Asha" } }, { id: "B" }], byBatch: { "Batch 1": 3 }, empty: [] });
  expect(keepPaths([{ name: "a", id: 1 }], ["*.name"])).toEqual([{ name: "a" }]);
  expect(keepPaths([], ["*.name"])).toEqual([]);
  expect(keepPaths({ items: [] }, ["items.*.name"])).toEqual({ items: [] });
  expect(keepPaths({ a: { b: 1 } }, ["a"])).toBeNull();
  expect(keepPaths("text", ["a"])).toBeNull();
  expect(Object.getPrototypeOf(keepPaths(JSON.parse('{"__proto__": {"x": 1}, "a": 1}'), ["__proto__.x", "a"]))).toBe(Object.prototype);
});

test("a lookup runs with the person's role, its fixed params and the Test-mode wall", async () => {
  const db = memoryDb(), ran: any[] = [];
  await db.collection("applications").insertMany([{ _id: "OL-1", name: "Real" }, { _id: "OL-T", name: "Tess", test: true }]);
  const staff: Record<string, any> = { A: { id: "A", role: "company", staffRole: "admin", name: "Asha", sessionVersion: 1 }, V: { id: "V", role: "company", staffRole: "viewer", permissions: [], name: "Vik", sessionVersion: 1 } };
  const entry = { page: "P", title: "T", description: "D.", keep: ["*.name"] };
  const api = createStaffApi({
    account: async id => staff[id] ?? null, collection: db.collection, execute: async (method, params) => { ran.push({ method, params }); return [{ name: "n", secret: "s" }]; },
    lookups: { all: { ...entry, method: "staff.list", test: { kind: "refuse" } }, scoped: { ...entry, method: "invite.list", test: { kind: "force" }, fixed: { kind: "x" }, params: { page: { type: "int", min: 1, max: 9 } } }, one: { ...entry, method: "activity.history", test: { kind: "person", param: "applicationId" }, params: { applicationId: { type: "id" } }, required: ["applicationId"] } },
  });
  const key = (accountId: string, scope = "real") => ({ id: "K", accountId, scope, label: "", readOnly: true, expiresAt: null }) as any;
  const refusal = (promise: Promise<unknown>) => promise.then(() => "allowed", error => error.code);
  expect(await api.lookup(key("A"), { lookup: "scoped", params: { page: 2 } })).toEqual({ data: [{ name: "n" }] });
  await api.lookup(key("A", "test"), { lookup: "scoped" });
  expect(ran).toEqual([{ method: "invite.list", params: { page: 2, kind: "x" } }, { method: "invite.list", params: { kind: "x", testMode: true } }]);
  expect(await refusal(api.lookup(key("A", "test"), { lookup: "all" }))).toBe("TEST_SCOPE");
  expect(await refusal(api.lookup(key("A", "test"), { lookup: "one", params: { applicationId: "OL-1" } }))).toBe("TEST_SCOPE");
  expect(await refusal(api.lookup(key("A", "test"), { lookup: "one", params: { applicationId: "OL-T" } }))).toBe("allowed");
  expect(await refusal(api.lookup(key("V"), { lookup: "all" }))).toBe("FORBIDDEN");
  for (const request of [{ lookup: "scoped", params: { kind: "y" } }, { lookup: "scoped", params: { testMode: false } }, { lookup: "one" }, { lookup: "staff.list" }, { lookup: "constructor" }, { lookup: "all", extra: 1 }, null]) expect(await refusal(api.lookup(key("A"), request))).toBe("INVALID_REQUEST");
  expect(ran).toHaveLength(3);
});
