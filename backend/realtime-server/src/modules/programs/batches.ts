import type { Collection, Document } from "mongodb";
import { INITIAL_BATCH } from "./batch-backfill";
import { applicationScope, type DataScope } from "../../shared/test-scope";

/**
 * Batches are the top level of the staff dashboard: Batch → Full-time / Part-time → role.
 * A batch is just a name on each application (the intake it applied in) and each intern
 * (copied on joining; an admin can move an intern later). The current batch is
 * `settings.program.defaultBatch`, which new applications are recorded in.
 */

const name = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 120) : "");

/** The batch a request is scoped to, or null for every batch (missing, empty or "all"). */
export function batchParam(value: unknown): string | null {
  const batch = name(value);
  return batch && batch.toLowerCase() !== "all" ? batch : null;
}

/** An application or intern row (any other fields are allowed, so database rows can be passed as they are). */
type WithBatch = { batch?: unknown; [field: string]: unknown } | null | undefined;

/** Which batch a person is in: the intern's own batch once they have joined, else the batch they applied in. */
export function batchOf(application?: WithBatch, intern?: WithBatch): string {
  return name(intern?.batch) || name(application?.batch);
}

/** Whether a person belongs to the wanted batch (null: every batch). */
export function inBatch(wanted: string | null, application?: WithBatch, intern?: WithBatch) {
  return !wanted || batchOf(application, intern) === wanted;
}

/** Orders batch names the way people read them: "Batch 2" before "Batch 10". */
export const compareBatches = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

export type BatchSummary = { name: string; current: boolean; applicants: number; interns: number };

/**
 * Every batch staff can pick, with how many applicants and interns each has in the scope
 * (real records, or test accounts in Test mode). The current batch is always listed, even
 * before anyone has applied in it.
 */
export async function listBatches({ applications, interns, settings }: { applications: Collection<any>; interns: Collection<any>; settings: Collection<any> }, scope: DataScope) {
  const [config, apps, internRows] = await Promise.all([
    settings.findOne({ _id: "program" }, { projection: { defaultBatch: 1 } }),
    applications.find(applicationScope(scope), { projection: { batch: 1 } }).limit(200_000).toArray(),
    interns.find({}, { projection: { batch: 1, applicationId: 1 } }).limit(200_000).toArray(),
  ]);
  const current = name(config?.defaultBatch) || INITIAL_BATCH;
  const inScope = new Set(apps.map((row: Document) => String(row._id)));
  const rows = new Map<string, BatchSummary>();
  const entry = (batch: string) => {
    if (!rows.has(batch)) rows.set(batch, { name: batch, current: batch === current, applicants: 0, interns: 0 });
    return rows.get(batch)!;
  };
  entry(current);
  for (const row of apps) { const batch = name(row.batch); if (batch) entry(batch).applicants++; }
  for (const row of internRows) { const batch = name(row.batch); if (batch && inScope.has(String(row.applicationId))) entry(batch).interns++; }
  return { current, batches: [...rows.values()].sort((a, b) => compareBatches(a.name, b.name)) };
}
