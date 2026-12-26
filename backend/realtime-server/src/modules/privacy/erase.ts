import { GridFSBucket, type ClientSession, type Collection, type Db, type MongoClient } from "mongodb";
import { accountApplicationIds } from "../../shared/account-applications";
import { DomainError } from "../../shared/errors";
import { careersMediaRefs } from "../programs/careers-content.mjs";
import { roleMediaRefs } from "../programs/role-content.mjs";
import { groupKey } from "../attendance/attendance-identity";

type Row = Record<string, any> & { _id: any };

/**
 * Permanently removes one applicant: their application, account, sign-in data,
 * internship records, attendance, AI reviews, handbook progress, portal activity, messages,
 * uploads and queued emails. Projects and teams are kept but no longer list them. Only the staff
 * log (`staff_audit`) stays, as the record of what staff did. Rows about access the portal gave
 * (`github_grants`, `slack_grants`) stay until the next sync has used them to take that access away.
 * Zoom and Quidlo are the caller's job, before this. Database rows go in one transaction; stored file
 * bytes are deleted after it commits. A photo of them that only their success
 * story used is deleted too (its bytes are purged by the media service, see
 * `purgePending`). Returns how many rows each area lost.
 */
export async function eraseApplicant({ db, client, prefix, applicationId, beforeCommit, testAccount = false }: {
  db: Db; client: MongoClient; prefix: string; applicationId: string;
  /** A test account: may be erased while Active. */
  testAccount?: boolean;
  /** Runs inside the transaction (used to write the audit row). */
  beforeCommit?: (session: ClientSession, application: Row) => Promise<void>;
}) {
  const c = (name: string) => db.collection<any>(prefix + name);
  const session = client.startSession();
  const removed: Record<string, number> = {};
  let gridIds: unknown[] = [];
  try {
    await session.withTransaction(async () => {
      for (const key of Object.keys(removed)) delete removed[key];
      const opts = { session };
      const application = await c("applications").findOne({ _id: applicationId }, opts);
      if (!application) throw new DomainError("NOT_FOUND", "Application not found.");
      if (testAccount && application.test !== true) throw new DomainError("FORBIDDEN", "Only test accounts can be deleted this way.");
      if (!testAccount && await c("interns").findOne({ applicationId, status: { $in: ["Active", "Paused"] } }, opts)) throw new DomainError("CONFLICT", "End this internship before erasing the applicant's data.");
      const email = String(application.email || "").toLowerCase();
      // An account goes with its last application. A person with applications to other roles
      // keeps their account; this application is just taken off it.
      const holders = await c("accounts").find({ role: "intern", $or: [{ applicationId }, { applicationIds: applicationId }] }, { ...opts, projection: { _id: 1, applicationId: 1, applicationIds: 1 } }).toArray();
      const remainingOf = (row: Row) => accountApplicationIds(row).filter(id => id !== applicationId);
      const accountIds = holders.filter(row => !remainingOf(row).length).map(row => row._id);
      const keptAccounts = holders.filter(row => remainingOf(row).length);
      for (const row of keptAccounts) {
        const remaining = remainingOf(row);
        await c("accounts").updateOne({ _id: row._id }, { $set: { applicationIds: remaining, applicationId: row.applicationId === applicationId ? remaining[0] : row.applicationId } }, opts);
        // Sign-ins that were working on this application move back to the account's main one.
        await c("sessions").updateMany({ userId: row._id, applicationId }, { $unset: { applicationId: "" } }, opts);
      }
      const internIds = (await c("interns").find({ applicationId }, { ...opts, projection: { _id: 1 } }).toArray()).map(row => row._id);
      const uploads = await c("files").find({ $or: [{ applicationId }, { ownerApplicationId: applicationId }] }, { ...opts, projection: { gridId: 1, storage: 1 } }).toArray();
      gridIds = uploads.map(row => row.gridId).filter(Boolean);
      const wipe = async (name: string, filter: Record<string, unknown>) => { removed[name] = (await c(name).deleteMany(filter, opts)).deletedCount; };
      await wipe("applications", { _id: applicationId });
      await wipe("accounts", { _id: { $in: accountIds } });
      await wipe("test_credentials", { userId: { $in: accountIds } });
      await wipe("sessions", { userId: { $in: accountIds } });
      await wipe("notification_reads", { accountId: { $in: accountIds } });
      // Their story's photo goes with the story, unless a role, the careers page or another story also uses it.
      const storyPhotos = (await c("stories").find({ applicationId, photoId: { $type: "string" } }, { ...opts, projection: { photoId: 1 } }).toArray()).map(row => String(row.photoId));
      if (storyPhotos.length) {
        const [roleDocs, page, sharedStories] = await Promise.all([
          c("program_content").find({}, { ...opts, projection: { draft: 1, published: 1 } }).toArray(),
          c("site_content").findOne({ _id: "careers" }, { ...opts, projection: { draft: 1, published: 1 } }),
          c("stories").find({ applicationId: { $ne: applicationId }, photoId: { $in: storyPhotos } }, { ...opts, projection: { photoId: 1 } }).toArray(),
        ]);
        const elsewhere = new Set<string>([
          ...roleDocs.flatMap(doc => [...roleMediaRefs(doc.draft), ...roleMediaRefs(doc.published)]),
          ...careersMediaRefs(page?.draft), ...careersMediaRefs(page?.published), ...sharedStories.map(row => String(row.photoId)),
        ]);
        const only = storyPhotos.filter(id => !elsewhere.has(id));
        if (only.length) removed.media = (await c("media").updateMany({ _id: { $in: only }, deletedAt: { $exists: false } }, { $set: { deletedAt: new Date(), deletedBy: "erasure", visibility: "private", alt: "", caption: "", purgePending: true }, $unset: { consent: "" } }, opts)).modifiedCount;
      }
      for (const name of ["offers", "offer_versions", "onboarding", "interns", "tasks", "submissions", "messages", "notifications", "stories", "interviews", "activity", "reviews", "checkins", "feedback", "resource_progress", "email_log", "activity_events", "activity_sessions", "activity_days", "slack_overrides", "slack_invites", "applicant_assignments", "warnings", "worklogs", "project_requests", "assistant_conversations", "assistant_messages", "assistant_turns", "assistant_actions", "assistant_feedback", "assistant_speech"]) await wipe(name, { applicationId });
      // Hand-ins to the removed Day-1 assignment are still in the database; they go with the person.
      await wipe("assessments", { applicationId });
      // Their acknowledgement of the portal activity notice goes with their account.
      await wipe("activity_notices", { _id: { $in: accountIds } });
      // Their assistant chats on any application of a removed account.
      for (const name of ["assistant_conversations", "assistant_messages", "assistant_turns", "assistant_actions", "assistant_usage", "assistant_feedback", "assistant_speech"]) removed[name] = (removed[name] || 0) + (await c(name).deleteMany({ accountId: { $in: accountIds } }, opts)).deletedCount;
      await wipe("assistant_locks", { _id: { $in: accountIds } });
      // Staff assistant chats whose lookups or text hold this person's id or address. The whole chat goes:
      // the names in it can't be told apart (docs/staff-assistant.md).
      const staffChats = await c("staff_assistant_messages").distinct("conversationId", { people: { $in: [applicationId, ...(email ? [email] : [])] } }, opts);
      if (staffChats.length) {
        await wipe("staff_assistant_conversations", { _id: { $in: staffChats } });
        for (const name of ["staff_assistant_messages", "staff_assistant_feedback"]) await wipe(name, { conversationId: { $in: staffChats } });
      }
      // Changes prepared or made through it that name this person, in any chat.
      await wipe("staff_assistant_actions", { $or: [{ conversationId: { $in: staffChats } }, { people: { $in: [applicationId, ...(email ? [email] : [])] } }] });
      await wipe("certificates", { $or: [{ applicationId }, { internId: { $in: internIds } }] });
      // OCI bytes are deleted by the durable cleanup worker after commit.
      await c("files").updateMany({ _id: { $in: uploads.filter(row => row.storage === "oci").map(row => row._id) } }, { $set: { status: "deleting" }, $unset: { applicationId: "", ownerApplicationId: "", accessTokenHash: "", name: "", type: "", size: "" } }, opts);
      await wipe("files", { _id: { $in: uploads.filter(row => row.storage !== "oci").map(row => row._id) } });
      // What is found by address alone goes too, unless the person still has another application
      // (then only this one's), or a test account's address is also on a real one.
      const shared = email ? await c("applications").findOne({ email, test: { $ne: true } }, { ...opts, projection: { _id: 1 } }) : null;
      const onlyHere = email && !keptAccounts.length && !shared ? email : "";
      await wipe("outbox", { $or: [{ "payload.applicationId": applicationId }, ...(onlyHere ? [{ "payload.to": onlyHere }] : [])] });
      await wipe("applicant_invites", { $or: [{ applicationId }, ...(onlyHere ? [{ email: onlyHere }] : [])] });
      if (onlyHere) {
        removed.emailCampaigns = (await c("custom_email_campaigns").updateMany({ "recipients.email": onlyHere }, { $pull: { recipients: { email: onlyHere } } } as any, opts)).modifiedCount;
        await wipe("slack_events", { "member.email": onlyHere });
      }
      // Their connections to meetings: found by their registration, their Zoom account, their address,
      // or an admin's decision that a connection was theirs. This comes before the registrations go.
      const registrations = await c("attendance_registrations").find({ applicationId }, { ...opts, projection: { registrantId: 1, knownParticipantIds: 1 } }).toArray();
      const registrantIds = registrations.map(row => String(row.registrantId || "")).filter(Boolean);
      const zoomIds = onlyHere ? registrations.flatMap(row => (row.knownParticipantIds || []).map(String)) : [];
      const decided = await c("attendance_resolutions").find({ applicationId }, { ...opts, projection: { sessionId: 1, groupKey: 1 } }).toArray();
      const groups = new Set(decided.map(row => `${row.sessionId} ${row.groupKey}`));
      const connections = decided.length ? await c("attendance_intervals").find({ sessionId: { $in: [...new Set(decided.map(row => row.sessionId))] } }, opts).toArray() : [];
      await wipe("attendance_intervals", { $or: [
        { _id: { $in: connections.filter(row => groups.has(`${row.sessionId} ${groupKey(row)}`)).map(row => row._id) } },
        { registrantId: { $in: registrantIds } }, { participantUserId: { $in: zoomIds } }, ...(onlyHere ? [{ email: onlyHere }] : []),
      ] });
      const zoomPerson = "payload.object.participant";
      await wipe("zoom_webhook_events", { $or: [
        { [`${zoomPerson}.registrant_id`]: { $in: registrantIds } }, { [`${zoomPerson}.participant_user_id`]: { $in: zoomIds } }, { [`${zoomPerson}.id`]: { $in: zoomIds } },
        ...(onlyHere ? [{ [`${zoomPerson}.email`]: onlyHere }] : []),
      ] });
      await wipe("events", { applicationIds: applicationId });
      // What their standup calendar invites were last sent as (name and email).
      await wipe("standup_invites", { applicationId });
      // Slack messages sent from the dashboard list their recipients; this person comes off those lists.
      removed.slackMessages = (await c("slack_messages").updateMany({ "recipients.applicationId": applicationId }, { $pull: { recipients: { applicationId } } } as any, opts)).modifiedCount;
      // Saved request results (kept a week for safe retries) can echo the application.
      await wipe("commands", { $or: [{ "result.id": applicationId }, { "result.applicationId": applicationId }] });
      removed.projects = (await c("projects").updateMany({ team: applicationId }, { $pull: { team: applicationId } } as any, opts)).modifiedCount;
      // Project library assignments and suggestions that named this person (docs/agent-portal-connection.md).
      removed.projectAssignments = (await c("project_assignments").updateMany(
        { $or: [{ "target.applicationIds": applicationId }, { "final.applicationIds": applicationId }, { "approval.members": applicationId }] },
        { $pull: { "target.applicationIds": applicationId, "final.applicationIds": applicationId, "approval.members": applicationId } } as any, opts,
      )).modifiedCount;
      await wipe("assignment_dismissals", { targetKey: applicationId });
      await wipe("assignment_claims", { applicationId });
      // Older AI agent proposals (replaced by the library) that named this person.
      removed.agentProposals = (await c("agent_proposals").updateMany(
        { $or: [{ applicationIds: applicationId }, { "approval.final.applicationIds": applicationId }, { "approval.members": applicationId }] },
        { $pull: { applicationIds: applicationId, "approval.final.applicationIds": applicationId, "approval.members": applicationId } } as any, opts,
      )).modifiedCount;
      for (const name of ["handbook_progress", "handbook_acknowledgements", "attendance_registrations", "attendance_records", "attendance_resolutions", "batch_welcome_recipients", "assignment_ai_reviews"]) await wipe(name, { applicationId });
      for (const name of ["quidlo_invites", "team_memberships", "project_request_idle"]) await wipe(name, { _id: applicationId });
      await wipe("ai_reviews", { $or: [{ _id: applicationId }, { applicationId }] });
      // Another applicant's review can say their hand-in matched this person's.
      const matched = await c("assignment_ai_reviews").find({ "outcome.copyOf.applicationId": applicationId }, { ...opts, projection: { "outcome.copyOf": 1, "outcome.result.concerns": 1 } }).toArray();
      for (const row of matched) {
        const name = String(row.outcome.copyOf.name || ""), concerns = row.outcome.result?.concerns;
        await c("assignment_ai_reviews").updateOne({ _id: row._id }, { $set: {
          "outcome.copyOf.applicationId": "", "outcome.copyOf.name": "another applicant",
          ...(Array.isArray(concerns) && name ? { "outcome.result.concerns": concerns.map(text => String(text).replaceAll(name, "another applicant")) } : {}),
        } }, opts);
      }
      removed.batchMoves = (await c("batch_moves").updateMany({ "items.applicationId": applicationId }, { $pull: { items: { applicationId } } } as any, opts)).modifiedCount;
      removed.teams = (await c("teams").updateMany({ members: applicationId }, { $pull: { members: applicationId } } as any, opts)).modifiedCount;
      await c("teams").updateMany({ leadId: applicationId }, { $set: { leadId: null } }, opts);
      await c("teams").updateMany({ "milestones.ownerId": applicationId }, { $set: { "milestones.$[theirs].ownerId": null } }, { ...opts, arrayFilters: [{ "theirs.ownerId": applicationId }] });
      await beforeCommit?.(session, application);
    });
  } finally {
    await session.endSession();
  }
  const bucket = new GridFSBucket(db, { bucketName: prefix + "uploads" });
  for (const gridId of gridIds) await bucket.delete(gridId as any).catch(() => undefined);
  return removed;
}

export const FINAL_STATUSES = ["Rejected", "Declined", "Withdrawn"];

/** Applications whose final status (rejected, declined or withdrawn) is older than `days`. */
export async function expiredApplicationIds(applications: Collection<Row>, days: number, now = Date.now(), limit = 100) {
  const cutoff = new Date(now - days * 86_400_000).toISOString();
  const rows = await applications.find({ status: { $in: FINAL_STATUSES }, statusChangedOn: { $lt: cutoff } }, { projection: { _id: 1 }, limit }).toArray();
  return rows.map(row => String(row._id));
}
