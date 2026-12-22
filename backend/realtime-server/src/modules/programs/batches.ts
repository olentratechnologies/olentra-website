import type { Collection, Document } from "mongodb";
import { INITIAL_BATCH } from "./batch-backfill";
import { applicationScope, type DataScope } from "../../shared/test-scope";

/**
 * Batches are the top level of the staff dashboard: Batch → Full-time / Part-time → role.
 * A batch is just a name on each application (the intake it applied in) and each intern
 * (copied on joining; an admin can move an intern later). Two settings route people:
 * `settings.program.defaultBatch` is where new applications are recorded (the intake), and
 * `settings.program.joiningBatch`, when set, is where people go when they join (the cohort);
 * when it is not set they keep the batch they applied in. `settings.program.batches` lists
 * batches an admin created, so an empty batch can be chosen before anyone is in it.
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

export type BatchSummary = { name: string; current: boolean; joining: boolean; applicants: number; interns: number };

type ProgramConfig = Document | null | undefined;

/** Batches an admin created (Settings → Batches), in the order they were created. */
export function createdBatches(config: ProgramConfig): string[] {
  return Array.isArray(config?.batches) ? config!.batches.map((row: any) => name(row?.name)).filter(Boolean) : [];
}

/** Where someone goes when they join: the joining batch if one is set, else the batch they applied in. */
export function joiningBatchFor(config: ProgramConfig, application?: WithBatch): string {
  return name(config?.joiningBatch) || name(application?.batch) || name(config?.defaultBatch) || "";
}

/**
 * Whether staff can pick this batch: the intake, the joining batch, one an admin created, or one
 * someone is already in. The same names `listBatches` returns, without counting everyone.
 */
export async function isKnownBatch({ applications, interns, settings }: { applications: Collection<any>; interns: Collection<any>; settings: Collection<any> }, batch: string, options: Document = {}): Promise<boolean> {
  const config = await settings.findOne({ _id: "program" }, options);
  if ([name(config?.defaultBatch) || INITIAL_BATCH, name(config?.joiningBatch), ...createdBatches(config)].includes(batch)) return true;
  return Boolean(await applications.findOne({ batch }, options) || await interns.findOne({ batch }, options));
}

/**
 * Every batch staff can pick, with how many applicants and interns each has in the scope
 * (real records, or test accounts in Test mode). The current batch is always listed, even
 * before anyone has applied in it.
 */
export async function listBatches({ applications, interns, settings }: { applications: Collection<any>; interns: Collection<any>; settings: Collection<any> }, scope: DataScope, only: string[] | null = null) {
  const [config, apps, internRows] = await Promise.all([
    settings.findOne({ _id: "program" }, { projection: { defaultBatch: 1, joiningBatch: 1, batches: 1 } }),
    // `only`: a mentor's interns, so their counts cover nobody else. Batch names stay.
    applications.find({ ...applicationScope(scope), ...(only ? { _id: { $in: only } } : {}) }, { projection: { batch: 1 } }).limit(200_000).toArray(),
    interns.find({}, { projection: { batch: 1, applicationId: 1 } }).limit(200_000).toArray(),
  ]);
  const current = name(config?.defaultBatch) || INITIAL_BATCH;
  const joining = name(config?.joiningBatch) || null;
  const inScope = new Set(apps.map((row: Document) => String(row._id)));
  const rows = new Map<string, BatchSummary>();
  const entry = (batch: string) => {
    if (!rows.has(batch)) rows.set(batch, { name: batch, current: batch === current, joining: batch === joining, applicants: 0, interns: 0 });
    return rows.get(batch)!;
  };
  entry(current);
  if (joining) entry(joining);
  for (const batch of createdBatches(config)) entry(batch);
  for (const row of apps) { const batch = name(row.batch); if (batch) entry(batch).applicants++; }
  for (const row of internRows) { const batch = name(row.batch); if (batch && inScope.has(String(row.applicationId))) entry(batch).interns++; }
  return { current, joining, batches: [...rows.values()].sort((a, b) => compareBatches(a.name, b.name)) };
}
