import { createHash, randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";

type Row = Document & { _id: string };
type CollectionFactory = (name: string) => Collection<Row>;
type Tx = <T>(key: string, actor: null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

/**
 * Handing in a whole project. When a project's `handIn` is "project", each intern on it has one task
 * of this kind, so submissions, reviews, reminders, warnings and the certificate rule treat it like
 * any other work. Staff don't create or edit it: it follows the project.
 */
export const PROJECT_WORK = "project";
export type HandIn = "project" | "tasks";
export const isProjectWork = (task: Record<string, any> | null | undefined) => task?.kind === PROJECT_WORK;
/** Nothing has been handed in for it, so it can go when the intern leaves or the setting changes. */
const UNTOUCHED = { kind: PROJECT_WORK, submissionVersion: 0 };
export const isUntouched = (task: Record<string, any>) => isProjectWork(task) && !task.submissionVersion;
/** Tasks and projects with real work behind them: everything but an untouched project hand-in. */
export const REAL_WORK = { $or: [{ kind: { $ne: PROJECT_WORK } }, { submissionVersion: { $gt: 0 } }] };
/** Interns who can still be asked for work. Someone who has finished must never gain a required item. */
const WORKING = ["Active", "Paused"];

export const projectWorkTitle = (name: unknown) => `Submit project: ${String(name || "Project")}`;
/** The project's due date, or this intern's own later one ("Give more time"). */
export const projectWorkDue = (project: Record<string, any>, extendedDueOn?: unknown) => {
  const due = String(project.dueOn || ""), own = typeof extendedDueOn === "string" ? extendedDueOn : "";
  return own > due ? own : due;
};

export const createProjectWorkIndexes = (collection: CollectionFactory) =>
  collection("tasks").createIndex({ projectId: 1, applicationId: 1, kind: 1 }, { unique: true, partialFilterExpression: { kind: PROJECT_WORK } });

/**
 * Makes the project's hand-ins match the project: one for each intern on it, none (untouched) for
 * people who left, and the project's name, due date and "required". Call it in the same transaction,
 * after changing the project, so two changes at once conflict on the project instead of doubling up.
 */
export async function syncProjectWork(collection: CollectionFactory, projectId: string, session: ClientSession, now = new Date().toISOString()) {
  const tasks = collection("tasks"), opts = { session };
  const project = await collection("projects").findOne({ _id: projectId }, { ...opts, projection: { name: 1, dueOn: 1, team: 1, handIn: 1, handInRequired: 1 } });
  if (project?.handIn !== "project") { await tasks.deleteMany({ projectId, ...UNTOUCHED }, opts); return; }
  const team: string[] = project.team || [];
  await tasks.deleteMany({ projectId, ...UNTOUCHED, applicationId: { $nin: team } }, opts);
  const rows = await tasks.find({ projectId, kind: PROJECT_WORK }, opts).toArray();
  const title = projectWorkTitle(project.name), wanted = project.handInRequired !== false;
  const people = [...new Set([...team, ...rows.map(row => String(row.applicationId))])];
  const working = new Set((people.length ? await collection("interns").find({ applicationId: { $in: people }, status: { $in: WORKING } }, { ...opts, projection: { applicationId: 1 } }).toArray() : []).map(intern => String(intern.applicationId)));
  for (const row of rows) {
    if (row.status === "Approved") continue;
    // Making a project required later must not hold back the certificate of someone who has already finished.
    const dueOn = projectWorkDue(project, row.extendedDueOn), required = wanted && (row.required === true || working.has(String(row.applicationId)));
    if (row.title !== title || row.dueOn !== dueOn || row.required !== required) await tasks.updateOne({ _id: row._id }, { $set: { title, dueOn, required } }, opts);
  }
  const have = new Set(rows.map(row => String(row.applicationId))), missing = team.filter(id => !have.has(id) && working.has(id));
  if (missing.length) await tasks.insertMany(missing.map(applicationId => ({
    _id: `TASK-${randomUUID()}`, kind: PROJECT_WORK, projectId, applicationId, title, description: "", links: [],
    dueOn: projectWorkDue(project), required: wanted, status: "Todo", createdOn: now, submissionVersion: 0, reminderAfterDays: null, reminderDueAt: null,
  })), opts);
}

/**
 * Once per project from before this existed: an unfinished one with no tasks lets its interns hand in
 * the whole project; every other keeps collecting work task by task. Nobody is emailed or notified.
 */
export async function backfillProjectWork(collection: CollectionFactory, transact: Tx) {
  const pending = await collection("projects").find({ handIn: { $exists: false } }, { projection: { _id: 1 } }).toArray();
  let opened = 0;
  for (const { _id } of pending) {
    opened += await transact(createHash("sha256").update(`project-hand-in:${_id}`).digest("hex"), null, { projectId: _id }, async session => {
      const project = await collection("projects").findOne({ _id, handIn: { $exists: false } }, { session, projection: { status: 1 } });
      if (!project) return 0;
      const whole = project.status !== "Completed" && !await collection("tasks").findOne({ projectId: _id }, { session, projection: { _id: 1 } });
      await collection("projects").updateOne({ _id }, { $set: { handIn: whole ? "project" : "tasks" } }, { session });
      if (whole) await syncProjectWork(collection, _id, session);
      return whole ? 1 : 0;
    });
  }
  return { checked: pending.length, opened };
}
