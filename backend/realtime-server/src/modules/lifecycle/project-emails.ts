import type { ClientSession, Collection, Document } from "mongodb";
import type { Principal } from "../../shared/principal";

type Row = Document & { _id: string };
type CollectionFactory = (name: string) => Collection<Row>;
export type EnqueueProjectEmail = (payload: Record<string, string>, session: ClientSession, delayMs: number) => Promise<unknown>;

/** How long a new project's email waits, so the first tasks staff add are listed in it instead of emailed one by one. */
export const PROJECT_EMAIL_DELAY_MS = 30 * 60_000;

/** The email still waiting to go out to this intern about this project. One already being sent, or retried, doesn't count. */
const waiting = (applicationId: string, projectId: string) => ({
  type: "applicantStatus", status: "pending", attempts: 0, "payload.status": "project-assigned", "payload.applicationId": applicationId, "payload.projectId": projectId,
});

/** A library assignment that is still being created. It sends its own project email when it finishes. */
export async function libraryAssignmentRunning(collection: CollectionFactory, assignmentId: unknown, actor: Principal | null, session: ClientSession) {
  if (typeof assignmentId !== "string" || !assignmentId || !actor) return false;
  return Boolean(await collection("project_assignments").findOne({ _id: assignmentId, status: "approving", "approval.runAs": actor.id }, { session, projection: { _id: 1 } }));
}

/** Queues one "new project" email for each intern just put on a project, unless one is already waiting. */
export async function queueProjectEmails(collection: CollectionFactory, enqueue: EnqueueProjectEmail, projectId: string, applicationIds: string[], session: ClientSession) {
  for (const applicationId of new Set(applicationIds)) {
    if (await collection("outbox").findOne(waiting(applicationId, projectId), { session, projection: { _id: 1 } })) continue;
    // "quiet" keeps the wait out of the dashboard's "Sending emails" bar.
    await enqueue({ applicationId, status: "project-assigned", projectId, quiet: "1" }, session, PROJECT_EMAIL_DELAY_MS);
  }
}

/**
 * Whether a new task will be listed in a project email that hasn't gone out yet, so it needs no email
 * of its own. Writing to the waiting row makes this safe against the email worker: if the worker takes
 * the row first, this transaction conflicts, runs again and finds nothing waiting.
 */
export async function coveredByProjectEmail(collection: CollectionFactory, projectId: string, applicationId: string, session: ClientSession) {
  const row = await collection("outbox").updateOne(waiting(applicationId, projectId), { $set: { "payload.tasksAddedAt": new Date().toISOString() } }, { session });
  return row.matchedCount > 0;
}
