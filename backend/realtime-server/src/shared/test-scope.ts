import type { Collection, Document } from "mongodb";
import type { Principal } from "./principal";

/**
 * Test accounts: applications flagged `test: true` (made from the dashboard's test application
 * form) are kept apart from real ones.
 * - "real" (the default, and the only scope for non-admins, interns and background jobs): lists,
 *   counts and bulk audiences leave test accounts out.
 * - "test": an admin working in Test mode (`testMode: true` on the request) sees and acts on test
 *   accounts only.
 * Single records opened by ID work in either scope; only groups are scoped.
 */
export type DataScope = "real" | "test";

export function dataScope(params: Record<string, any> | null | undefined, actor: Principal | null): DataScope {
  return params?.testMode === true && actor?.role === "company" && actor.staffRole === "admin" ? "test" : "real";
}

/** Filter for `applications` rows in a scope. */
export const applicationScope = (scope: DataScope): Document => (scope === "test" ? { test: true } : { test: { $ne: true } });

/**
 * The set of test application IDs (small; cached briefly) and helpers to scope collections keyed
 * by `applicationId` (offers, interns, onboarding, assessments, tasks, …) or plain ID lists.
 */
export function createTestDirectory(applications: Collection<any>, { ttlMs = 5_000, now = Date.now }: { ttlMs?: number; now?: () => number } = {}) {
  let cache: { at: number; ids: Set<string> } | null = null;
  let loading: Promise<Set<string>> | null = null;
  async function ids() {
    if (cache && now() - cache.at < ttlMs) return cache.ids;
    loading ??= applications.find({ test: true }, { projection: { _id: 1 } }).toArray()
      .then(rows => { cache = { at: now(), ids: new Set(rows.map(row => String(row._id))) }; return cache.ids; })
      .finally(() => { loading = null; });
    return loading;
  }
  return {
    ids,
    /** Call after creating or deleting a test application. */
    invalidate: () => { cache = null; },
    isTest: async (applicationId: string) => (await ids()).has(String(applicationId)),
    /** Mongo condition for an `applicationId` field in a scope. */
    async idFilter(scope: DataScope) {
      const all = [...await ids()];
      return scope === "test" ? { $in: all } : { $nin: all };
    },
    /** Keeps only the IDs that belong to the scope (bulk actions never cross between real and test). */
    async keep<T extends string>(list: T[], scope: DataScope) {
      const set = await ids();
      return list.filter(id => set.has(String(id)) === (scope === "test"));
    },
    /** Whether one application belongs to the scope. */
    async inScope(applicationId: string, scope: DataScope) {
      return (await ids()).has(String(applicationId)) === (scope === "test");
    },
  };
}
export type TestDirectory = ReturnType<typeof createTestDirectory>;

/** Whether an application row (with its `test` field) belongs to the scope ("any": one person picked by ID). */
export const rowInScope = (row: Record<string, any> | null | undefined, scope: DataScope | "any") => scope === "any" || (row?.test === true) === (scope === "test");
