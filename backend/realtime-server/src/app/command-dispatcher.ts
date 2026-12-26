import { AsyncLocalStorage } from "node:async_hooks";
import { parseDuration, durationLabel, legacyDuration } from "../modules/programs/schedule.mjs";
import { isCurrentInterviewEmail } from "../modules/interviews/email-delivery";
import { createCommunications } from "../modules/communications/communications.service";
import { createLifecycle } from "../modules/lifecycle/lifecycle.service";
import { createGithubAccess } from "../modules/github/github-access";
import { createTeams } from "../modules/teams/teams.service";
import { createAgentKeys } from "../modules/agent-access/agent-keys";
import { createAgentApi } from "../modules/agent-access/agent-api";
import { createSkillCatalog } from "../modules/project-library/skill-catalog";
import { createProjectLibrary } from "../modules/project-library/library.service";
import { createAssignments } from "../modules/project-library/assignments.service";
import { createAutomation } from "../modules/project-library/automation.service";
import { createProjectRequests } from "../modules/project-requests/requests.service";
import { createPaperclipTrigger, readTriggerConfig } from "../modules/project-requests/paperclip-trigger";
import { createSecretBox, readSecretKey } from "../shared/secret-box";
import { createGithubApp, readGithubConfig, type GithubApp } from "../modules/github/github-app";
import { createQuidloClient, readQuidloConfig, type QuidloClient } from "../modules/quidlo/quidlo-client";
import { createQuidloInvites } from "../modules/quidlo/quidlo-invites";
import { createSlackClient, readSlackConfig, type SlackClient } from "../modules/slack/slack-client";
import { createSlackAccess } from "../modules/slack/slack-access";
import { createInternshipQueries } from "../modules/queries/query.service";
import { createSkillProfiles } from "../modules/queries/skill-profile";
import { createStaffManagement } from "../modules/staff/staff.service";
import { createResumeAccess } from "../modules/files/resume-access";
import { authorizeStaff, can, isAdmin } from "../modules/access/policy";
import { acceptsCompensationMode, normalizeCompensationMode, type CompensationMode } from "../modules/programs/compensation";
import { activeDeadlineExtension, normalizeDeadline, type PublicDeadlineExtension } from "../modules/programs/deadline";
import { nextWindowChange, resolveRoleWindow, type PublicRoleWindow } from "../modules/programs/window";
import { generateOfferLetterPdf } from "../modules/offer-letter/offer-letter-pdf";
import { INTERNSHIP_OPPORTUNITIES, isInternSchedule, normalizeInternshipDuration } from "../modules/programs/opportunities.mjs";
import { MongoClient, type ClientSession, type Db, type Document } from "mongodb";
import type { InternshipRow } from "../infrastructure/database/collections";
import { DomainError } from "../shared/errors";
import { logger } from "../infrastructure/observability/logger";
import type { ApplicantStatusNotice, InternshipHooks, Principal } from "../shared/principal";
import { digest, emailValue as emailOf, id, stringValue as str, token } from "../shared/ids";
import { applicantEmailProblem } from "../shared/email-domain";
import { emailDomainCheckEnabled, internshipEnv } from "../config/env";


/**
 * The address an outbox email was actually handed to. Some emails go to a copy of the
 * address (an offer's), so the email log records this rather than the application's
 * current address.
 */
const deliveryRecipient = new AsyncLocalStorage<{ to: string }>();
const recipientOf = (first: unknown) => {
  const to = typeof first === "string" ? first : first && typeof first === "object" ? (first as { to?: unknown }).to : "";
  return typeof to === "string" && to.includes("@") ? to.trim().toLowerCase() : "";
};
/** Wraps the email hooks so each call notes its recipient for the outbox row being sent. */
function recordingRecipients<T>(hooks: T): T {
  if (!hooks || typeof hooks !== "object") return hooks;
  return new Proxy(hooks as object, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const store = deliveryRecipient.getStore(), to = recipientOf(args[0]);
        if (store && to) store.to = to;
        return value.apply(target, args);
      };
    },
  }) as T;
}
/** Sends one outbox row and leaves the real recipient on it (as payload.sentTo) for the email log. */
async function withRecipient<T>(row: { payload: Record<string, string> }, send: () => Promise<T>): Promise<T> {
  const store = { to: "" };
  try { return await deliveryRecipient.run(store, send); }
  finally { if (store.to) row.payload = { ...row.payload, sentTo: store.to }; }
}
export { DomainError } from "../shared/errors";
export type { InternshipHooks, Principal } from "../shared/principal";
export { connectInternDatabase } from "../infrastructure/database/client";
import { createStories } from "../modules/stories/stories.service";
import { createTemplates } from "../modules/templates/templates.service";
import { createCustomEmails } from "../modules/templates/custom-email.service";
import { createBatchWelcome } from "../modules/lifecycle/batch-welcome";
import { createInternshipMailer } from "../infrastructure/email/mailer";
import { renderCustomEmailGreeting } from "../modules/templates/custom-email-greeting.mjs";
import { createViews } from "../modules/views/views.service";
import { createApplicantInvites } from "../modules/invites/applicant-invites";
import { AI_APPLICATION_FIELDS, createAiReviews, isRecommendation } from "../modules/ai-review/ai-review.service";
import { createResources } from "../modules/resources/resources.service";
import { createCheckins } from "../modules/checkins/checkins.service";
import { createWarnings, WARNING_EMAILS } from "../modules/warnings/warnings.service";
import { createPerformance } from "../modules/performance/performance.service";
import { createFeedback } from "../modules/feedback/feedback.service";
import { DEFAULT_RUBRIC, createReviews, type Criterion } from "../modules/reviews/reviews.service";
import { HAS_VIDEO_BACKFILL, applicationSort, hasVideoLink, videoFilter } from "../modules/applications/video-filter";
import { publicAssignmentListFilter } from "../modules/applications/assignment-filter";
import { createOutbox, OUTBOX_MAX_ATTEMPTS, PermanentOutboxError, type OutboxRow } from "../modules/outbox/outbox";
import { emailProgress } from "../modules/outbox/email-progress";
import { createRejections } from "../modules/applications/rejections";
import { createPublicAssignments } from "../modules/public-assignments/public-assignments";
import { createAssignmentAi } from "../modules/ai-review/assignment-ai.service";
import { createHandbooks, HANDBOOK_GATED_METHODS } from "../modules/handbooks/handbooks";
import { createAttendanceSetup } from "../modules/attendance/attendance-setup";
import { applicationScope, createTestDirectory, dataScope } from "../shared/test-scope";
import { createTestAccounts, PORTAL_STATUSES } from "../modules/test-accounts/test-accounts";
import { createZoomClient, readZoomConfig, type ZoomClient } from "../modules/zoom/zoom-client";
import { normalizeSkills } from "../modules/applications/skills";
import { linkedinKey } from "../modules/applications/duplicates";
import { auditDecision, auditEvent } from "../modules/audit/decision-audit";
import { statusPath } from "../modules/applications/status-path";
import { createEmailLog } from "../modules/email-log/email-log";
import { mentoringRoleIds, mentorScope } from "../modules/access/mentor-scope";
import { migrateLegacyPrograms, PROGRAM_ID, PROGRAM_NAME } from "../modules/programs/legacy-program-migration";
import { createPrograms, roleStatus, roleTerms, type RoleStatus } from "../modules/programs/programs.service";
import { accountApplicationIds } from "../shared/account-applications";
import { createMedia } from "../modules/media/media.service";
import { DEFAULT_ONBOARDING_LEAD_DAYS, normalizeLeadDays } from "../modules/programs/offer-policy.mjs";
import { backfillProjectWork, isProjectWork } from "../modules/lifecycle/project-work";
import { reviewEmail } from "../modules/lifecycle/review-email";
import { backfillBatches, INITIAL_BATCH } from "../modules/programs/batch-backfill";
import { batchParam, listBatches } from "../modules/programs/batches";
import { policyForIssue } from "../modules/programs/internship-policy-release";
import { runReminders } from "../modules/reminders/reminders";
import { deadlineEmail } from "../modules/reminders/task-deadlines";
import { FINAL_STATUSES, eraseApplicant, expiredApplicationIds } from "../modules/privacy/erase";
import { createInternActivity } from "../modules/activity/activity.service";
import { createAssistant } from "../modules/assistant/assistant.service";
import { createClaudeAdapter } from "../modules/assistant/claude-adapter";
import { createElevenLabs, type SpeechAdapter } from "../modules/assistant/speech-adapter";
import type { ModelAdapter } from "../modules/assistant/model-adapter";
import { adminMcpUrl, createMcpClient, type AdminMcp } from "../modules/staff-assistant/mcp-client";
import { createSessionKeys } from "../modules/staff-assistant/session-keys";
import { createStaffAssistant, normalizeStaffSettings } from "../modules/staff-assistant/staff-assistant.service";
import { createStaffChanges } from "../modules/staff-access/changes";
import { staffApiPort } from "../config/env";

type Row = InternshipRow;
const SNAPSHOT_APPLICATIONS = 100;
const alreadyApplied = (role = "") => new DomainError("ALREADY_APPLIED", role ? `You've already applied for ${role} with this email address. Please refer to your original confirmation email. Portal access is available only after selection. You can still apply for other roles.` : "An application already exists for this email address for this role. Please refer to your original confirmation email. Portal access is available only after selection.");
/**
 * What an admin's view-only look at a candidate's portal may read, run as that candidate.
 * Each one only reads: writes (handbook.read, attendance.join, *.acknowledge, …) are never listed.
 */
export const PORTAL_PREVIEW_READS = new Set([
  "intern.snapshot", "intern.public", "worklog.mine", "warnings.mine", "handbook.mine", "checkin.list", "story.mine", "feedback.mine", "performance.mine",
  "activity.notice.get", "activity.mine", "attendance.mine", "projectRequest.mine", "offer.versions", "notification.list", "message.list",
]);
const publicAccount = (row: Row): Principal => ({ id: row._id, role: row.role, name: row.name, email: row.email, applicationId: row.applicationId ?? null, ...(row.role === "intern" ? { applicationIds: accountApplicationIds(row) } : {}), sessionVersion: row.sessionVersion ?? 1 });
const publicApplication = (row: Row, staff: boolean) => {
  const { _id, claimHash, claimExpiresAt, communicationFence, ...record } = row;
  if (!staff) { delete record.notes; delete record.internalNotes; delete record.batch; delete record.test; delete record.testSubmittedBy; delete record.inviteId; for (const field of [...BOOKMARK_FIELDS, ...AI_APPLICATION_FIELDS]) delete record[field]; }
  return { ...record, id: _id };
};
/** Team bookmark on an application; staff-only and never shown to the applicant. */
const BOOKMARK_FIELDS = ["bookmarked", "bookmarkedBy", "bookmarkedByName", "bookmarkedOn"] as const;

export function createInternshipDomain({ db, client, prefix = "intern_", intakeOpen = async () => true, hooks, github, quidlo, zoom, slack, assistantModel, assistantSpeech, staffMcp }: {
  db: Db; client: MongoClient; prefix?: string; intakeOpen?: () => Promise<boolean>; hooks?: InternshipHooks;
  /** GitHub App client; read from GITHUB_APP_* when omitted. `null` turns automatic repository access off. */
  github?: GithubApp | null;
  /** Quidlo Timesheets client; read from QUIDLO_* when omitted. `null` turns Quidlo invites off. */
  quidlo?: QuidloClient | null;
  /** Zoom (attendance); read from ZOOM_* and ATTENDANCE_LINK_KEY when omitted. A null client turns it off. */
  zoom?: { client: ZoomClient | null; webhookSecret: string | null; linkKey: Buffer | null; now?: () => Date };
  /** Slack client; read from SLACK_* when omitted. `null` turns the Slack integration off. */
  slack?: SlackClient | null;
  /** The portal assistant's model; Claude from ANTHROPIC_API_KEY when omitted. `null` turns the assistant off. */
  assistantModel?: ModelAdapter | null;
  /** Read-aloud voices; ElevenLabs from ELEVENLABS_API_KEY when omitted. `null` keeps the browser's own voices. */
  assistantSpeech?: SpeechAdapter | null;
  /** The admin MCP server the staff assistant looks things up through; ADMIN_MCP_URL when omitted. `null` turns the staff assistant off. */
  staffMcp?: AdminMcp | null;
}) {
  let activeHooks = recordingRecipients(hooks);
  const setHooks = (h: InternshipHooks) => { activeHooks = recordingRecipients(h); };
  const collection = (name: string) => db.collection<Row>(prefix + name);
  const users = collection("accounts"), credentials = collection("test_credentials"), applications = collection("applications"), programs = collection("programs"), files = collection("files"), commands = collection("commands");
  const settings = collection("settings"), events = collection("events");
  // Test accounts (applications with test: true) are kept apart from real ones in every list and bulk action.
  const tests = createTestDirectory(applications);
  const outbox = createOutbox(db.collection<OutboxRow>(prefix + "outbox"));
  const emailLog = createEmailLog({ collection });
  const githubConfig = github === undefined ? readGithubConfig() : null;
  const githubAccess = createGithubAccess({ collection, github: github === undefined ? (githubConfig ? createGithubApp(githubConfig) : null) : github });
  const quidloConfig = quidlo === undefined ? readQuidloConfig() : null;
  const quidloInvites = createQuidloInvites({ collection, quidlo: quidlo === undefined ? (quidloConfig ? createQuidloClient(quidloConfig) : null) : quidlo, logger });
  const slackConfig = slack === undefined ? readSlackConfig() : null;
  const slackAccess = createSlackAccess({ collection, slack: slack === undefined ? (slackConfig ? createSlackClient(slackConfig) : null) : slack, teamId: slackConfig?.teamId ?? null, logger, enqueue: payload => outbox.enqueue("applicantStatus", payload) });
  async function initialize() {
    await Promise.all([
      githubAccess.initialize(),
      quidloInvites.initialize(),
      slackAccess.initialize(),
      teams.initialize(),
      agentKeys.initialize(),
      skillCatalog.initialize(),
      projectLibrary.initialize(),
      automation.initialize(),
      assignments.initialize(),
      projectRequests.initialize(),
      assistant.initialize(),
      staffAssistant.initialize(),
      staffChanges.initialize(),
      lifecycle.initialize(),
      stories.initialize(),
      reviews.initialize(),
      templates.initialize(),
      customEmails.initialize(),
      batchWelcome.initialize(),
      invites.initialize(),
      views.initialize(),
      aiReviews.initialize(),
      assignmentAi.initialize(),
      resources.initialize(),
      checkins.initialize(),
      warnings.initialize(),
      feedback.initialize(),
      outbox.initialize(),
      publicAssignments.initialize(),
      handbooks.initialize(),
      attendance.initialize(),
      emailLog.initialize(),
      communications.initialize(),
      staffManagement.initialize(),
      internshipRoles.initialize(),
      media.initialize(),
      activity.initialize(),
      users.createIndex({ email: 1 }, { unique: true }),
      applications.createIndex({ appliedOn: -1, _id: -1 }),
      applications.createIndex({ programId: 1, status: 1, appliedOn: -1 }),
      credentials.createIndex({ userId: 1 }, { unique: true }),
      commands.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 * 7 }),
      applications.createIndex({ status: 1, appliedOn: -1, _id: -1 }),
      // Live insights read the newest events of one type.
      events.createIndex({ type: 1, createdAt: -1, _id: -1 }),
      events.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 * 7 }),
      // Events store `applicationIds` and nothing queries `applicationId`, so this old index only slowed writes.
      events.dropIndex("applicationId_1_createdAt_-1").catch(() => undefined),
    ]);
    await Promise.all([
      programs.updateOne({ _id: PROGRAM_ID }, { $setOnInsert: { name: PROGRAM_NAME, fee: null, stipend: null, enabled: false } }, { upsert: true }),
      settings.updateOne({ _id: "program" }, { $setOnInsert: { programEnabled: false, compensationMode: "both", defaultBatch: "", onboardingLeadDays: DEFAULT_ONBOARDING_LEAD_DAYS, maxStipend: null } }, { upsert: true }),
      applications.updateMany(HAS_VIDEO_BACKFILL.filter, HAS_VIDEO_BACKFILL.update),
      applications.createIndex({ hasVideo: -1, appliedOn: -1 }),
      backfillDuplicates().catch(error => logger.warn("Duplicate backfill failed", { error })),
      // The outbox keeps sent emails for a week; copy those into applicants' email timelines once.
      emailLog.backfill(db.collection<OutboxRow>(prefix + "outbox")).catch(error => logger.warn("Email log backfill failed", { error })),
      emailLog.backfillKinds().catch(error => logger.warn("Email log type backfill failed", { error })),
      applications.createIndex({ assignedTo: 1, appliedOn: -1 }),
      applications.createIndex({ linkedinKey: 1 }, { partialFilterExpression: { linkedinKey: { $type: "string" } } }),
      applications.createIndex({ batch: 1, appliedOn: -1 }),
      // Only bookmarked rows are indexed, so the "Bookmarked" filter stays cheap.
      applications.createIndex({ bookmarked: 1, appliedOn: -1, _id: -1 }, { partialFilterExpression: { bookmarked: true } }),
      // Retention counts from when a final decision was made; older rows start counting today.
      applications.updateMany({ status: { $in: FINAL_STATUSES }, statusChangedOn: { $exists: false } }, { $set: { statusChangedOn: new Date().toISOString() } }),
    ]);
    // One application per person per role (it was one per person). The new index is built before the old one goes.
    await applications.createIndex({ email: 1, programId: 1 }, { unique: true });
    await applications.dropIndex("email_1").catch(() => undefined);
    await migrateLegacyPrograms(collection);
    // The original role gets its editable content and first revision (once).
    await internshipRoles.seed();
    // The Software Engineer public assignment (once), after the roles exist.
    await publicAssignments.seed();
    await backfillBatches(collection);
    // Older projects with no tasks let their interns hand in the whole project. Retried at the next start if it fails.
    await backfillProjectWork(collection, transact).catch(error => logger.warn("Setting up project submissions failed", { error }));
  }
  /** Adds LinkedIn keys to older applications and flags the ones that share a profile. */
  async function backfillDuplicates() {
    const rows = await applications.find({ linkedinKey: { $exists: false }, linkedin: { $type: "string", $ne: "" } }, { projection: { linkedin: 1 }, limit: 5000 }).toArray();
    const writes = rows.map(row => ({ updateOne: { filter: { _id: row._id }, update: { $set: { linkedinKey: linkedinKey(row.linkedin) } } } }));
    if (writes.length) await applications.bulkWrite(writes as any, { ordered: false });
    if (!writes.length) return;
    // Test and real applications are never flagged as duplicates of each other.
    const groups = await applications.aggregate([{ $match: { linkedinKey: { $type: "string", $ne: "" } } }, { $group: { _id: { key: "$linkedinKey", test: { $eq: ["$test", true] } }, rows: { $push: { id: "$_id", email: "$email" } }, count: { $sum: 1 } } }, { $match: { count: { $gt: 1, $lte: 6 } } }]).toArray();
    // A person's own applications to other roles (same email) aren't duplicates of each other.
    for (const group of groups) for (const row of group.rows) await applications.updateOne({ _id: row.id }, { $set: { possibleDuplicates: group.rows.filter((other: any) => other.id !== row.id && other.email !== row.email).map((other: any) => other.id) } });
  }
  async function login(email: string, password: string): Promise<Principal | null> {
    const user = await users.findOne({ email: emailOf(email), disabled: { $ne: true } });
    if (!user) return null;
    // Credentials and role resolution are independent once the account is known.
    const [secret, resolved] = await Promise.all([credentials.findOne({ userId: user._id }), resolveAccount(user)]);
    if (!secret || !(await Bun.password.verify(password, secret.passwordHash))) return null;
    return resolved;
  }
  async function resolveAccount(row: Row): Promise<Principal | null> {
    const account = publicAccount(row);
    if (account.role !== "company") return account;
    if (typeof row.staffRole !== "string") return null;
    const role = await staffManagement.resolveRole(row.staffRole);
    return role ? { ...account, staffRole: role.id, ...(role.name ? { staffRoleName: role.name } : {}), permissions: role.permissions || [], ...(role.mentoring ? { mentoring: true } : {}) } : null;
  }
  async function account(userId: string): Promise<Principal | null> {
    const row = await users.findOne({ _id: userId, disabled: { $ne: true } });
    return row ? resolveAccount(row) : null;
  }
  async function createTestStaff(email: string, password: string, name = "Internship team") {
    const normalized = emailOf(email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || password.length < 12 || password.length > 256) throw new DomainError("INVALID_REQUEST", "Provide a valid email and a password of at least 12 characters.");
    if (await users.findOne({ email: normalized })) throw new DomainError("CONFLICT", "An account already exists for this email.");
    if (await users.findOne({ role: "company", staffRole: "admin", disabled: { $ne: true } })) throw new DomainError("FORBIDDEN", "An admin already exists. Create staff accounts through the internship dashboard.");
    const secret = await Bun.password.hash(password, { algorithm: "argon2id" });
    const user: Row = { _id: id("ACC"), role: "company", name: str(name), email: normalized, applicationId: null, sessionVersion: 1, createdAt: new Date(), testAccount: true };
    const session = client.startSession();
    try { await session.withTransaction(async () => { await users.insertOne(user, { session }); await credentials.insertOne({ _id: user._id, userId: user._id, passwordHash: secret, createdAt: new Date(), testAccount: true }, { session }); }); }
    finally { await session.endSession(); }
    try { await staffManagement.bootstrapFirstAdmin(normalized); }
    catch (error) { const removed = await users.deleteOne({ _id: user._id, staffRole: { $exists: false } }); if (removed.deletedCount) await credentials.deleteOne({ userId: user._id }); throw error; }
    return (await account(user._id))!;
  }
  type PublicData = {
    opportunities: typeof INTERNSHIP_OPPORTUNITIES;
    organization: { name: string; legalName: string; website: string };
    programs: { id: string; name: string; fee: number | null; stipend: number | null; payType: string; enabled: boolean; status: RoleStatus; order: number; accent: string; duration: string | null; durationSpec: { quantity: number; unit: string } | null; schedules: string[]; window: PublicRoleWindow }[];
    settings: { programEnabled: boolean; compensationMode: CompensationMode; maxStipend: number; defaultBatch: string; onboardingLeadDays: number; programName: string; applicationAlerts: boolean; weeklyDigest: boolean; reviewReminder: boolean; rejectionEmails: boolean; retentionDays: number | null; rubric: Criterion[]; onboardingDocuments: { id: string; label: string; required: boolean }[]; emailNotifications: boolean; integrations: Record<string, unknown>; applicationDeadline: string | null; deadlineExtension: PublicDeadlineExtension | null; resultsSharedAt: string | null; duration: string; durationSpec: any; scheduleRevision: string };
  };
  let cachedPublicData: PublicData | null = null;
  // Cached until something changes, or until a track opens or closes by itself.
  let publicDataExpiresAt: number | null = null;
  function invalidatePublicData() { cachedPublicData = null; internshipRoles.invalidate(); }
  async function fetchPublicData(): Promise<PublicData> {
    // Only the operational fields: role content lives in its own collection and is read through the role catalog.
    const [rows, config] = await Promise.all([programs.find({}, { projection: { name: 1, fee: 1, stipend: 1, payType: 1, enabled: 1, status: 1, order: 1, accent: 1, terms: 1, window: 1 } }).sort({ order: 1, _id: 1 }).toArray(), settings.findOne({ _id: "program" })]);
    const duration = normalizeInternshipDuration(config?.duration);
    return { opportunities: { ...INTERNSHIP_OPPORTUNITIES, duration }, organization: { name: "Olentra", legalName: "Olentra Technologies Pvt. Ltd.", website: "/" }, programs: rows.map(row => ({ id: row._id, name: String(row.name || row._id), fee: row.fee ?? null, stipend: row.stipend ?? null, payType: row.payType === "commission" ? "commission" : "stipend", enabled: row.enabled === true, status: roleStatus(row), order: Number(row.order ?? 0), accent: typeof row.accent === "string" ? row.accent : "#2583ff", duration: roleTerms(row).duration, durationSpec: roleTerms(row).durationSpec, schedules: roleTerms(row).schedules, window: resolveRoleWindow(row, config) })), settings: { programEnabled: !!config?.programEnabled, compensationMode: normalizeCompensationMode(config?.compensationMode), maxStipend: config?.maxStipend ?? 0, defaultBatch: config?.defaultBatch || "", onboardingLeadDays: normalizeLeadDays(config?.onboardingLeadDays), programName: config?.programName || "Olentra Internship Program", applicationAlerts: config?.applicationAlerts !== false, weeklyDigest: !!config?.weeklyDigest, reviewReminder: !!config?.reviewReminder, rejectionEmails: config?.rejectionEmails === true, retentionDays: typeof config?.retentionDays === "number" ? config.retentionDays : null, rubric: Array.isArray(config?.rubric) && config.rubric.length ? config.rubric : DEFAULT_RUBRIC, onboardingDocuments: Array.isArray(config?.onboardingDocuments) ? config.onboardingDocuments : [], durationSpec:parseDuration(config?.durationSpec||config?.duration), scheduleRevision:String(config?.scheduleRevision||config?.duration||""), emailNotifications: false, integrations: {}, applicationDeadline: normalizeDeadline(config?.applicationDeadline), deadlineExtension: activeDeadlineExtension(config), resultsSharedAt: typeof config?.resultsSharedAt === "string" ? config.resultsSharedAt : null, duration } };
  }
  /**
   * What anonymous visitors and interns may see: tracks and whether they are
   * open. Staff-only settings (alerts, rejection emails, batches, integrations)
   * reach staff through their snapshot instead.
   */
  async function anonymousData() {
    const { organization, programs: tracks, settings: all, opportunities } = await publicData();
    const { programEnabled, compensationMode, programName, applicationDeadline, duration, deadlineExtension, resultsSharedAt } = all;
    // Draft and archived roles are staff-only.
    return { organization, programs: tracks.filter(track => track.status === "published"), opportunities, settings: { programEnabled, compensationMode, programName, applicationDeadline, duration, deadlineExtension, resultsSharedAt } };
  }
  async function publicData(): Promise<PublicData> {
    if (cachedPublicData && (publicDataExpiresAt === null || Date.now() < publicDataExpiresAt)) return cachedPublicData;
    const data = await fetchPublicData();
    cachedPublicData = data;
    publicDataExpiresAt = nextWindowChange(data.programs.map(program => program.window));
    return data;
  }
  /**
   * Which profile links a role's application form requires, makes optional or hides, and what the
   * role calls its link field ("Portfolio or work samples"; empty for the standard GitHub or portfolio field).
   */
  async function roleFormModes(programId: string): Promise<Record<"linkedin" | "github" | "videoUrl" | "githubLabel", string>> {
    const fallback = { linkedin: "required", github: "optional", videoUrl: "optional", githubLabel: "" };
    if (!programId) return fallback;
    const doc = await collection("program_content").findOne({ _id: programId }, { projection: { "published.form": 1, "draft.form": 1 } });
    const form = doc?.published?.form || doc?.draft?.form;
    const mode = (value: unknown, otherwise: string) => value === "required" || value === "optional" || value === "hidden" ? value : otherwise;
    return { linkedin: mode(form?.linkedin, fallback.linkedin), github: mode(form?.github, fallback.github), videoUrl: mode(form?.videoUrl, fallback.videoUrl), githubLabel: typeof form?.githubLabel === "string" ? form.githubLabel.trim() : "" };
  }
  const company = (actor: Principal | null) => { if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required."); };
  const owner = (actor: Principal | null, applicationId: string) => { if (actor?.role !== "intern" || actor.applicationId !== applicationId) throw new DomainError("FORBIDDEN", "This record belongs to another account."); };
  async function transact<T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>): Promise<T> {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new DomainError("INVALID_REQUEST", "A valid idempotency key is required.");
    const commandId = `${actor?.id || "anonymous"}:${key}`;
    const fingerprint = digest(JSON.stringify(input));
    const session = client.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        if (actor?.role === "company") {
          // A transactional write fence makes concurrent revocation conflict with
          // an in-flight mutation rather than committing on an old snapshot.
          const fence = await users.updateOne({ _id: actor.id, role: "company", staffRole: actor.staffRole, sessionVersion: actor.sessionVersion, disabled: { $ne: true } }, { $inc: { authorizationFence: 1 } }, { session });
          if (!fence.matchedCount) throw new DomainError("FORBIDDEN", "Your staff access changed. Sign in again.");
        }
        const saved = await commands.findOne({ _id: commandId }, { session });
        if (saved) {
          if (saved.fingerprint !== fingerprint) throw new DomainError("CONFLICT", "This request ID was used for a different operation.");
          result = saved.result as T; return;
        }
        result = await fn(session);
        await commands.insertOne({ _id: commandId, fingerprint, result, createdAt: new Date() }, { session });
      });
      return result;
    } catch (error: any) {
      if (error?.code === 11000) {
        const saved = await commands.findOne({ _id: commandId });
        if (saved && saved.fingerprint === fingerprint) return saved.result as T;
        if (saved) throw new DomainError("CONFLICT", "This request ID was used for a different operation.");
        if (["application.submit", "application.submitTest"].includes((input as any)?.method) && error.keyPattern?.email) throw alreadyApplied();
        throw new DomainError("CONFLICT", "A record with these details already exists.");
      }
      throw error;
    } finally { await session.endSession(); }
  }
  /** Builds and sends one status email; throws when it can't be delivered (the outbox retries). */
  async function deliverApplicantStatus(applicationId: string, status: ApplicantStatusNotice["status"], certificateNumber?: string, offerSnapshot?: string, force = false, payload: Record<string, any> = {}) {
    if (!activeHooks?.sendApplicantStatus) throw new Error("No email sender is configured.");
    {
      const application = await applications.findOne({ _id: applicationId }, { projection: { email: 1, name: 1, program: 1, college: 1, duration: 1, status: 1 } });
      if (!application) throw new Error(`Application ${applicationId} was not found after its status changed.`);
      const currentOffer = await collection("offers").findOne({applicationId});
      let pinned = offerSnapshot ? JSON.parse(offerSnapshot) : null;
      if(!pinned && currentOffer?.currentVersion>1 && ["offer","offer-accepted"].includes(status)) {
        if(status==="offer")return {suppressed:true};
        pinned=await collection("offer_versions").findOne({applicationId,version:1});
      }
      // A personal reminder or extension goes out only while that exact offer and deadline are still open.
      if ((status === "offer-manual-reminder" || status === "offer-extended") && (!pinned || !currentOffer || currentOffer.status !== "Sent" ||
        Number(currentOffer.currentVersion || 1) !== Number(pinned.version) || currentOffer.expiresOn !== pinned.expiresOn ||
        !currentOffer.expiresOn || currentOffer.expiresOn <= new Date().toISOString())) return { suppressed: true };
      if(status==="offer-reminder"&&!pinned)return {suppressed:true};
      // An expiry notice only goes out if that exact offer is still unanswered and its deadline has really passed (not extended since).
      if (status === "offer-expired" && (!pinned || !currentOffer || currentOffer.status !== "Sent" || currentOffer.expiresOn !== pinned.expiresOn ||
        !currentOffer.expiresOn || currentOffer.expiresOn > new Date().toISOString() || ["Withdrawn", "Declined", "Rejected"].includes(String(application.status)))) return { suppressed: true };
      // An onboarding reminder is dropped once the intern has submitted, or is no longer interning.
      if (status === "onboarding-reminder") {
        const [form, intern] = await Promise.all([collection("onboarding").findOne({ applicationId }, { projection: { status: 1 } }), collection("interns").findOne({ applicationId }, { projection: { status: 1 } })]);
        if (currentOffer?.status !== "Accepted" || ["Submitted", "Approved"].includes(String(form?.status)) || (intern && intern.status !== "Active")) return { suppressed: true };
      }
      if(pinned && ["offer","instant-offer","offer-revised","offer-reminder"].includes(status)) {
        const expected=currentOffer?.pendingRevision?.version || currentOffer?.currentVersion || 1;
        if(Number(expected)!==Number(pinned.version))return {suppressed:true};
        const deadline=currentOffer?.pendingRevision?.expiresOn||currentOffer?.expiresOn;
        if(pinned.expiresOn && pinned.expiresOn!==deadline)return {suppressed:true};
        if(["offer","instant-offer"].includes(status)&&currentOffer?.status!=="Sent")return {suppressed:true};
        // A reminder only goes out while that exact offer or revision is still open.
        if(status==="offer-reminder"&&(!pinned.expiresOn||pinned.expiresOn<=new Date().toISOString()||(Number(currentOffer?.pendingRevision?.version)!==Number(pinned.version)&&currentOffer?.status!=="Sent")))return {suppressed:true};
        if(status==="offer-revised"&&currentOffer?.status==="Accepted"&& !currentOffer.pendingRevision)return {suppressed:true};
      }
      const schedule = pinned || currentOffer;
      if (status === "rejected") {
        // Not sent if the decision was changed before it went out.
        if (application.status !== "Rejected") return { suppressed: true };
        // "Reject unprocessed applications" sends it on purpose (force); otherwise only when the Settings switch is on.
        if (!force) {
          const preferences = await settings.findOne({ _id: "program" }, { projection: { rejectionEmails: 1 } });
          if (preferences?.rejectionEmails !== true) return { suppressed: true };
        }
      }
      // Emails of the removed Day-1 assignment that were still queued when it went are dropped.
      if ((status as string).startsWith("assessment-")) return { suppressed: true };
      // Public assignment emails carry the assignment and a new personal link, and are dropped once they no longer apply.
      let assessment: ApplicantStatusNotice["assessment"];
      let assignmentToken: string | undefined;
      if (status.startsWith("public-assignment-")) {
        const check = await publicAssignments.deliveryCheck(payload, application as Row);
        if (!check) return { suppressed: true };
        assessment = check.assessment;
        assignmentToken = check.token;
      }
      // Handbook emails name the handbook and are dropped once it's acknowledged, archived or no longer aimed at them.
      let handbook: ApplicantStatusNotice["handbook"];
      if (status.startsWith("handbook-")) {
        const check = await handbooks.deliveryCheck(applicationId, str(payload.handbookId));
        if (!check) return { suppressed: true };
        handbook = check;
      }
      // A Slack invitation carries the current invite link, and is dropped once they’re in Slack, have stopped interning or the link has expired.
      let slackInvite: ApplicantStatusNotice["slack"];
      if (status === "slack-invite") {
        const check = await slackAccess.inviteCheck(applicationId);
        if (!check) return { suppressed: true };
        slackInvite = check;
      }
      // Warning, pause and resume emails carry what happened, and are dropped once withdrawn or no longer true.
      let warning: ApplicantStatusNotice["warning"];
      if ((WARNING_EMAILS as string[]).includes(status)) {
        const check = await warnings.deliveryCheck(applicationId, status, str(payload.warningId), payload.stepOn ? { on: str(payload.stepOn), step: str(payload.step) } : null);
        if (!check) return { suppressed: true };
        warning = check;
      }
      // A new project lists its tasks, and is dropped if the intern has left it or stopped interning.
      let project: ApplicantStatusNotice["project"];
      if (status === "project-assigned") {
        const check = await assignments.deliveryCheck(applicationId, str(payload.assignmentId), str(payload.projectId));
        if (!check) return { suppressed: true };
        project = check;
      }
      // A batch's welcome email carries its session, and is dropped once they've left or the session is over. A test goes to the admin.
      let welcome: ApplicantStatusNotice["welcome"];
      if (status === "batch-welcome" || status === "batch-welcome-moved") {
        const check = await batchWelcome.deliveryCheck(applicationId, payload);
        if (!check) return { suppressed: true };
        welcome = check;
      }
      let pdfAttachment: { filename: string; content: Buffer; contentType: string } | undefined;
      if (["offer-accepted","offer-revision-accepted","direct-enrolled","offer-terms-confirmed"].includes(status)) {
        const offer = schedule;
        const pdf = generateOfferLetterPdf({
          name: str(offer?.name||application.name),
          email: str(offer?.email||application.email),
          college: str(offer?.college ?? application.college ?? ""),
          program: str(offer?.program||application.program),
          durationLabel: offer?.durationLabel || (offer?.duration ? durationLabel(offer.duration) : legacyDuration(offer?.startOn, offer?.endOn)),
          offerVersion: offer?.version || offer?.currentVersion,
          payType: offer?.payType,
          policy: offer?.policy,
          policyAcceptance: offer?.policyAcceptance,
          ...(offer?.policy ? { workMode: offer.workMode } : {}),
          issueDate: offer?.issueDate || offer?.sentOn,
          startOn: offer?.startOn ? str(offer.startOn) : undefined,
          endOn: offer?.endOn ? str(offer.endOn) : undefined,
          stipend: typeof offer?.stipend === "number" ? offer.stipend : 0,
          stipendPeriod: offer?.stipendPeriod ? str(offer.stipendPeriod) : "month",
          applicationId,
          siteOrigin: internshipEnv("INTERNSHIP_SITE_ORIGIN", "INTERN_SITE_ORIGIN") || undefined,
        });
        pdfAttachment = {
          filename: `Olentra_Offer_Letter_${applicationId.slice(0, 15)}.pdf`,
          content: pdf,
          contentType: "application/pdf",
        };
      }
      const delivered = await activeHooks.sendApplicantStatus({
        applicationId,
        to: str(welcome?.test?.to||schedule?.email||application.email),
        name: str(welcome?.test?.name||schedule?.name||application.name),
        programName: str(schedule?.program||application.program),
        status,
        schedule: schedule ? { ...schedule, historical:Boolean(pinned && currentOffer?.currentVersion && Number(currentOffer.currentVersion)!==Number(pinned.version) && !["offer","offer-revised"].includes(status)), durationLabel:schedule.durationLabel||(schedule.duration?durationLabel(schedule.duration):legacyDuration(schedule.startOn,schedule.endOn)), workMode:schedule.workMode||"remote" } : {durationLabel: String((application as any).duration||"To be confirmed" )},
        ...(certificateNumber ? { certificateNumber } : {}),
        ...(pdfAttachment ? { pdfAttachment } : {}),
        ...(assessment ? { assessment } : {}),
        ...(assignmentToken ? { assignmentToken } : {}),
        ...(handbook ? { handbook } : {}),
        ...(slackInvite ? { slack: slackInvite } : {}),
        ...(warning ? { warning } : {}),
        ...(project ? { project } : {}),
        ...(welcome ? { welcome } : {}),
      });
      // The sender skips some emails on purpose (e.g. a selection that was undone); say so, so it isn't logged as sent.
      if ((delivered as { suppressed?: boolean } | undefined)?.suppressed) return { suppressed: true };
    }
  }
  const aiReviews = createAiReviews({ collection, transact });
  const teams = createTeams({ collection, transact, tests, planStandups: (items, actor, session) => attendance.planStandups(items, actor, session), enqueueEmail: (payload, session) => outbox.enqueue("applicantStatus", payload, session) });
  // AI agents and the project library: program keys, the skill list, reusable library projects and
  // their assignment to interns (docs/agent-portal-connection.md).
  const agentKeys = createAgentKeys({ collection, transact });
  const skillCatalog = createSkillCatalog({ collection });
  const projectLibrary = createProjectLibrary({ collection, catalog: skillCatalog });
  const assignments = createAssignments({
    collection, execute, account, library: projectLibrary, catalog: skillCatalog, transact, enqueue: (payload, session) => outbox.enqueue("applicantStatus", payload, session),
    logError: (error, detail) => logger.error("Project assignment failed", { ...detail, error }),
  });
  // Automatic assignment of library projects and the daily staff summary (ships switched off).
  const automation = createAutomation({ collection, transact, assignments, account, notice: payload => outbox.enqueue("notice", payload) });
  // On-demand projects for one intern: staff pick a research category, the portal wakes that role's
  // Paperclip program, and the project comes back for review. Off until PROJECT_REQUEST_SECRET_KEY
  // is set and an admin saves a program's trigger.
  const requestSecretKey = readSecretKey(process.env.PROJECT_REQUEST_SECRET_KEY);
  const projectRequests = createProjectRequests({
    collection, transact, assignments, library: projectLibrary, account,
    trigger: createPaperclipTrigger(readTriggerConfig()), box: requestSecretKey ? createSecretBox(requestSecretKey) : null,
    notice: payload => outbox.enqueue("notice", payload),
    logError: (error, detail) => logger.error("Project request failed", { ...detail, error }),
    // An intern who asked through the portal assistant hears how it's going in their chat.
    internUpdate: (applicationId, text) => assistant.postUpdate(applicationId, text),
  });
  projectLibrary.useRequestGate(projectRequests.gate);
  const agentApi = createAgentApi({ collection, library: projectLibrary, assignments, catalog: skillCatalog, requests: projectRequests });
  // The Olentra Assistant in the candidate and intern portal (docs/portal-assistant.md). It reaches
  // the portal only through its policy table and the same commands the person can run. Off until
  // ANTHROPIC_API_KEY is set and an admin switches it on in Settings → Assistant.
  const assistantKey = assistantModel === undefined ? process.env.ANTHROPIC_API_KEY?.trim() : undefined;
  const chatModel = assistantModel === undefined ? (assistantKey ? createClaudeAdapter({ apiKey: assistantKey }) : null) : assistantModel;
  const assistant = createAssistant({
    collection, execute: (method, params, actor, key) => execute(method, params, actor, key),
    model: chatModel,
    speech: assistantSpeech === undefined ? (process.env.ELEVENLABS_API_KEY?.trim() ? createElevenLabs({ apiKey: process.env.ELEVENLABS_API_KEY.trim() }) : null) : assistantSpeech,
    logError: (error, detail) => logger.error("Portal assistant failed", { ...detail, error }),
    // A change the person approved in the assistant is logged like the same click in the portal.
    recordAction: (actor, method, params) => activity.live.recordAction(actor, method, params),
  });
  // The Olentra Assistant for staff, in the dashboard (docs/staff-assistant.md). It reads only through the
  // admin MCP server, which reads from this process's staff API, so it needs STAFF_API_PORT as well. It can
  // prepare changes the same way; only the person's own `staffAssistant.approve` runs one.
  const staffSessionKeys = createSessionKeys();
  const mcpUrl = staffMcp === undefined && staffApiPort() ? adminMcpUrl(process.env.ADMIN_MCP_URL) : null;
  if (staffMcp === undefined && staffApiPort() && !mcpUrl) logger.warn("ADMIN_MCP_URL must be an http address on this machine; the staff assistant stays off.");
  const staffChanges = createStaffChanges({
    account, execute: (method, params, actor, key) => execute(method, params, actor, key), collection,
    settings: async () => normalizeStaffSettings(await settings.findOne({ _id: "staffAssistant" })),
    logError: (error, detail) => logger.error("A change through the staff assistant failed", { ...detail, error }),
  });
  const staffAssistant = createStaffAssistant({
    collection, model: chatModel, keys: staffSessionKeys, changes: staffChanges,
    mcp: staffMcp === undefined ? (mcpUrl ? createMcpClient({ url: mcpUrl }) : null) : staffMcp,
    logError: (error, detail) => logger.error("Staff assistant failed", { ...detail, error }),
  });
  const lifecycle = createLifecycle({ collection, transact, outbox, tests, onResumeChanged: (applicationId, fileId, session) => aiReviews.enqueue(applicationId, fileId, session) });
  const communications = createCommunications({ collection, transact, tests });
  const queries = createInternshipQueries(collection, tests);
  const media = createMedia({ collection, transact });
  const stories = createStories({ collection, transact, media });
  const reviews = createReviews({ collection, transact });
  const templates = createTemplates({ collection, transact });
  const invites = createApplicantInvites({ collection, transact });
  const customEmails = createCustomEmails({ collection, transact, outbox, invites });
  const views = createViews({ collection, transact });
  const resources = createResources({ collection, transact });
  const checkins = createCheckins({ collection, transact });
  // Work standards: daily lapse check, warnings, pauses and daily updates (docs/intern-warnings.md).
  const warnings = createWarnings({ collection, transact, tests, enqueue: (payload, session) => outbox.enqueue("applicantStatus", payload, session), notice: payload => outbox.enqueue("notice", payload) });
  // The portal's Performance page: the coming warning dates and the intern's own numbers (docs/intern-performance.md).
  const performance = createPerformance({ collection, warnings });
  const feedback = createFeedback({ collection, transact });
  const staffManagement = createStaffManagement({ collection, transact, client, enqueueInvite: (payload, session) => outbox.enqueue("staffInvite", payload, session) });
  const internshipRoles = createPrograms({ collection, transact, media, publicSettings: async () => (await anonymousData()).settings, onChange: () => { cachedPublicData = null; } });
  const resumeAccess = createResumeAccess({ applications, files, interns: collection("interns") });
  // One joined intern's skills, AI résumé review and hand-in, for staff who form teams.
  const skillProfiles = createSkillProfiles(collection);
  // Who is in the intern portal now, and the activity record staff audit later (see docs/intern-activity.md).
  const activity = createInternActivity({ collection, tests });
  const rejections = createRejections({
    collection,
    transact,
    enqueue: (payload, session) => outbox.enqueue("applicantStatus", payload, session),
    update: (params, actor, key) => execute("application.update", params, actor, key),
  });
  const assignmentAi = createAssignmentAi({ collection, transact });
  const publicAssignments = createPublicAssignments({ collection, transact, enqueue: (payload, session) => outbox.enqueue("applicantStatus", payload, session), onSubmitted: (row, session) => assignmentAi.enqueue(row, session) });
  const handbooks = createHandbooks({ collection, transact, enqueue: (payload, session) => outbox.enqueue("applicantStatus", payload, session) });
  const zoomConfig = zoom === undefined ? readZoomConfig() : null;
  const zoomSetup = zoom ?? { client: zoomConfig ? createZoomClient(zoomConfig) : null, webhookSecret: zoomConfig?.webhookSecret ?? null, linkKey: zoomConfig?.linkKey ?? null };
  const attendance = createAttendanceSetup({ collection, transact, zoom: zoomSetup.client, webhookConfigured: Boolean(zoomSetup.client && zoomSetup.webhookSecret), linkKey: zoomSetup.linkKey, logger, now: zoom?.now, enqueueInvite: (payload, session) => outbox.enqueue("standupInvite", payload, session) });
  // A batch's one-time welcome email with its first session (Offers → Follow-ups).
  const batchWelcome = createBatchWelcome({
    collection, transact, zoom: zoomSetup.client, linkKey: zoomSetup.linkKey, now: zoom?.now,
    enqueue: (payload, session) => outbox.enqueue("applicantStatus", payload, session),
    // The preview is the real email for the first person on the list, with the saved template.
    render: async ({ applicationId, welcome }) => {
      const [application, offer] = applicationId ? await Promise.all([applications.findOne({ _id: applicationId }, { projection: { name: 1, program: 1 } }), collection("offers").findOne({ applicationId })]) : [null, null];
      const origin = internshipEnv("INTERNSHIP_SITE_ORIGIN", "INTERN_SITE_ORIGIN") || "http://localhost:3000";
      const schedule = offer ? { ...offer, durationLabel: offer.durationLabel || (offer.duration ? durationLabel(offer.duration) : legacyDuration(offer.startOn, offer.endOn)), workMode: offer.workMode || "remote" } : undefined;
      const { subject, html, text } = createInternshipMailer("").renderAutomated("batch-welcome", { name: str(application?.name) || "Alex Kumar", programName: str(offer?.program || application?.program) || "Software Engineer Intern", portalUrl: `${origin}/intern/portal`, schedule, welcome }, await templates.readAutomated("batch-welcome"));
      return { subject, html, text };
    },
  });
  /** Takes someone out of Quidlo before they are erased. Returns what staff still have to do there by hand, or null. */
  async function removeFromQuidlo(applicationId: string, actor: Principal) {
    try { await quidloInvites.execute("quidlo.remove", { applicationId, erasing: true }, actor); return null; }
    catch (error) {
      // Not in Quidlo (never invited, or Quidlo isn't connected): nothing to remove.
      if (error instanceof DomainError && (error.code === "NOT_FOUND" || error.code === "CONFLICT" || /isn't connected/.test(error.message))) return null;
      return `Quidlo: ${(error as Error).message} Remove them in Quidlo by hand.`;
    }
  }
  /** Erases a real person: Zoom and Quidlo first, so nothing there is left pointing at someone the portal no longer knows. */
  async function erasePerson(applicationId: string, actor: Principal, detail?: Record<string, unknown>) {
    // Checked here too, not only in the transaction: a refused erase must not take anyone out of their meetings.
    if (await collection("interns").findOne({ applicationId, status: { $in: ["Active", "Paused"] } }, { projection: { _id: 1 } })) throw new DomainError("CONFLICT", "End this internship before erasing the applicant's data.");
    const row = await applications.findOne({ _id: applicationId }, { projection: { email: 1 } });
    const notes = await attendance.removeIntern(applicationId);
    // Quidlo knows people by address, and someone with another application may still need it.
    const elsewhere = row?.email && await applications.findOne({ email: row.email, _id: { $ne: applicationId }, test: { $ne: true } }, { projection: { _id: 1 } });
    const quidloNote = elsewhere ? null : await removeFromQuidlo(applicationId, actor);
    if (quidloNote) notes.push(quidloNote);
    const removed = await eraseApplicant({ db, client, prefix, applicationId, beforeCommit: session => auditDecision(collection("staff_audit"), session, actor, "applicant.erased", applicationId, detail) });
    if (removed.media) void media.purgePending().catch(() => undefined);
    return { removed, notes };
  }
  const testAccounts = createTestAccounts({
    collection, transact, tests,
    portalLink: async (email, applicationId) => (activeHooks?.portalSignInLink ? activeHooks.portalSignInLink(email, applicationId) : null),
    removeAttendance: applicationId => attendance.removeIntern(applicationId),
    removeQuidlo: removeFromQuidlo,
    erase: async (applicationId, beforeCommit) => {
      const removed = await eraseApplicant({ db, client, prefix, applicationId, testAccount: true, beforeCommit });
      if (removed.media) void media.purgePending().catch(() => undefined);
      return removed;
    },
    onChanged: () => {
      invalidatePublicData(); communications.invalidateAnalytics();
      void events.insertOne({ _id: id("EVT"), type: "application.updated", applicationIds: [], createdAt: new Date() });
    },
  });
  async function execute(method: string, params: Record<string, any> = {}, actor: Principal | null = null, key = ""): Promise<any> {
    if (actor?.role === "company") authorizeStaff(method, params, actor);
    if (staffManagement.supports(method)) return staffManagement.execute(method, params, actor, key);
    if (internshipRoles.supports(method)) return internshipRoles.execute(method, params, actor, key);
    if (media.supports(method)) return media.execute(method, params, actor, key);
    if (resumeAccess.supports(method)) return resumeAccess.execute(params, actor);
    if (skillProfiles.supports(method)) return skillProfiles.execute(params, actor);
    if (rejections.supports(method)) return rejections.execute(method, params, actor, key);
    // Work waits until the intern has acknowledged every locking handbook aimed at them.
    if (actor?.role === "intern" && actor.applicationId && HANDBOOK_GATED_METHODS.has(method)) await handbooks.assertClear(actor.applicationId);
    if (assignmentAi.supports(method)) return assignmentAi.execute(method, params, actor, key);
    if (publicAssignments.supports(method)) return publicAssignments.execute(method, params, actor, key);
    if (handbooks.supports(method)) return handbooks.execute(method, params, actor, key);
    if (attendance.supports(method)) return attendance.execute(method, params, actor, key);
    if (testAccounts.supports(method)) return testAccounts.execute(method, params, actor, key);
    if (activity.supports(method)) return activity.execute(method, params, actor);
    if (actor?.role === "company" && !isAdmin(actor) && (method === "message.list" || method === "message.send")) {
      const application = await applications.findOne({ _id: str(params.applicationId) }, { projection: { status: 1 } });
      if (!application || !can(actor, application.status === "Joined" ? "messages.interns" : "messages.applicants")) throw new DomainError("FORBIDDEN", "Your role cannot access this conversation.");
      const scope = await mentorScope(actor, collection("interns"));
      if (scope && !scope.includes(str(params.applicationId))) throw new DomainError("FORBIDDEN", "You can only message interns you mentor.");
    }
    if (method === "intern.public") return anonymousData();
    if (method === "email.progress") {
      if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Staff access is required.");
      return emailProgress(db.collection<OutboxRow>(prefix + "outbox"), params, { includeErrors: isAdmin(actor) });
    }
    if (method === "program.batches") {
      // The dashboard's top-level batch picker: every batch, the current one first-class.
      company(actor);
      return listBatches({ applications, interns: collection("interns"), settings }, dataScope(params, actor), await mentorScope(actor, collection("interns")));
    }
    if (method === "insights.staff") {
      // Overview and Analytics numbers for one batch and/or schedule: the snapshot's `analytics`, narrowed.
      company(actor);
      return communications.staffInsights(dataScope(params, actor), batchParam(params.batch), params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null, actor);
    }
    if (method === "application.list") {
      company(actor);
      const page = Math.max(1, Math.min(100000, Number(params.page) || 1)), limit = Math.max(1, Math.min(100, Number(params.pageSize) || 20));
      // Real applications normally; test accounts only, for an admin in Test mode.
      const filter: Document = { ...applicationScope(dataScope(params, actor)) };
      if (params.status && params.status !== "all") filter.status = str(params.status);
      if (params.programId && params.programId !== "all") filter.programId = str(params.programId);
      // Full-time and part-time applications are worked on separately in the dashboard.
      if (params.schedule === "full_time" || params.schedule === "part_time") filter.schedule = params.schedule;
      if (params.batch && params.batch !== "all") filter.batch = str(params.batch).slice(0, 120);
      Object.assign(filter, videoFilter(params.video));
      if (params.assignee === "me") filter.assignedTo = actor!.id;
      else if (params.assignee === "unassigned") filter.assignedTo = { $exists: false };
      if (params.bookmarked === true || params.bookmarked === "true") filter.bookmarked = true;
      if (isRecommendation(params.aiRecommendation)) filter.aiRecommendation = params.aiRecommendation;
      else if (params.aiRecommendation === "pending") filter.aiReviewStatus = "pending";
      if (params.aiReviewStatus === "unreviewed") filter.aiReviewStatus = null;
      else if (["pending", "done", "manual"].includes(params.aiReviewStatus)) filter.aiReviewStatus = params.aiReviewStatus;
      if (params.aiResume === "with") filter.resumeAttachmentId = { $type: "string", $ne: "" };
      if (params.aiResume === "without") filter.resumeAttachmentId = { $in: [null, ""] };
      for (const [key, operator] of [["aiScoreMin", "$gte"], ["aiScoreMax", "$lte"]]) {
        const raw = params[key];
        if (raw === "" || raw == null) continue;
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0 || value > 10) throw new DomainError("INVALID_REQUEST", "AI scores must be between 0 and 10.");
        filter.aiScore = { ...filter.aiScore, [operator]: value };
      }
      if (filter.aiScore?.$gte > filter.aiScore?.$lte) throw new DomainError("INVALID_REQUEST", "Minimum AI score exceeds the maximum.");
      const reviewedFrom = str(params.aiReviewedFrom), reviewedTo = str(params.aiReviewedTo);
      if ([reviewedFrom, reviewedTo].some(day => day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) || (reviewedFrom && reviewedTo && reviewedFrom > reviewedTo)) throw new DomainError("INVALID_REQUEST", "Choose a valid AI review date range.");
      if (reviewedFrom || reviewedTo) filter.aiReviewedOn = { ...(reviewedFrom ? { $gte: reviewedFrom } : {}), ...(reviewedTo ? { $lte: reviewedTo + "T23:59:59.999Z" } : {}) };
      const queries = [str(params.search), str(params.query)].filter(Boolean);
      if (queries.length) filter.$and = queries.map(value => { const q = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 120); return { $or: ["name", "email", "college", "program", "status", "_id", "skills"].map(field => ({ [field]: { $regex: q, $options: "i" } })) }; });
      if (params.skill && params.skill !== "all") {
        const skill = str(params.skill).slice(0, 80);
        if (skill) filter.skills = { $regex: skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
      }
      const from = str(params.dateFrom), to = str(params.dateTo);
      if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) || (from && to && from > to)) throw new DomainError("INVALID_REQUEST", "Choose a valid application date range.");
      if (from || to) filter.appliedOn = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
      // "Still needs an offer": leave out anyone whose offer is open (Sent, even past its deadline,
      // still blocks a new one) or Accepted. Declined or withdrawn offers can be offered again.
      if (params.withoutOffer === true || params.withoutOffer === "true") {
        const offered = await collection("offers").distinct("applicationId", { status: { $in: ["Sent", "Accepted"] } });
        filter._id = { $nin: offered };
      }
      // Public assignment: who handed it in, who still needs a review, or the review's decision.
      const assignmentMatch = publicAssignmentListFilter(params.assignment);
      if (assignmentMatch) {
        const matching = await collection("applicant_assignments").distinct("applicationId", assignmentMatch);
        filter._id = { ...filter._id, $in: matching.map(String) };
      }
      const allowed = ["name", "program", "college", "appliedOn", "status", "score", "aiScore"], sortField = allowed.includes(params.sortField) ? params.sortField : "appliedOn", direction = params.sortDirection === "asc" ? 1 : -1;
      const [rows, total, aggregate] = await Promise.all([
        applications.find(filter).sort(applicationSort(sortField, direction, params.videosFirst)).skip((page - 1) * limit).limit(limit).toArray(), applications.countDocuments(filter),
        // Counts are only computed when asked for; the list itself doesn't need them.
        params.facets !== true ? Promise.resolve(null) : applications.aggregate([{ $match: filter }, { $facet: { statuses: [{ $group: { _id: "$status", count: { $sum: 1 } } }], schedules: [{ $group: { _id: "$schedule", count: { $sum: 1 } } }], programs: [{ $group: { _id: "$programId", count: { $sum: 1 } } }], batches: [{ $group: { _id: "$batch" } }, { $sort: { _id: 1 } }], withVideo: [{ $match: { hasVideo: true } }, { $count: "count" }], bookmarked: [{ $match: { bookmarked: true } }, { $count: "count" }], aiRecommendations: [{ $match: { aiRecommendation: { $type: "string" } } }, { $group: { _id: "$aiRecommendation", count: { $sum: 1 } } }], aiPending: [{ $match: { aiReviewStatus: "pending" } }, { $count: "count" }], skills: [{ $unwind: "$skills" }, { $match: { skills: { $type: "string", $ne: "" } } }, { $group: { _id: { $toLower: { $trim: { input: "$skills" } } }, name: { $first: { $trim: { input: "$skills" } } }, count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } }, { $limit: 30 }] } }]).toArray(),
      ]);
      const openOffers = isAdmin(actor) && rows.length && !params.facets ? await collection("offers").find({
        applicationId: { $in: rows.map(row => row._id) }, status: "Sent", expiresOn: { $gt: new Date().toISOString() },
      }, { projection: { applicationId: 1, expiresOn: 1, currentVersion: 1, reminderSentVersion: 1, reminderSentFor: 1, lastReminderQueuedAt: 1 } }).toArray() : [];
      const offerByApplicant = new Map(openOffers.map(offer => [offer.applicationId, offer]));
      const items = rows.map(row => {
        const offer = offerByApplicant.get(row._id);
        return { ...publicApplication(row, true), ...(offer ? { offerReminder: {
          expiresOn: offer.expiresOn, covered: offer.reminderSentFor === offer.expiresOn && (offer.reminderSentVersion == null || offer.reminderSentVersion === (offer.currentVersion || 1)), lastQueuedAt: offer.lastReminderQueuedAt || null,
        } } : {}) };
      });
      if (!aggregate) return { items, total, page, pageSize: limit };
      return { items, total, page, pageSize: limit, counts: { statuses: Object.fromEntries((aggregate[0]?.statuses || []).map((item: any) => [item._id, item.count])), schedules: Object.fromEntries((aggregate[0]?.schedules || []).filter((item: any) => item._id).map((item: any) => [item._id, item.count])), programs: Object.fromEntries((aggregate[0]?.programs || []).map((item: any) => [item._id, item.count])), withVideo: aggregate[0]?.withVideo?.[0]?.count || 0, bookmarked: aggregate[0]?.bookmarked?.[0]?.count || 0, aiRecommendations: Object.fromEntries((aggregate[0]?.aiRecommendations || []).map((item: any) => [item._id, item.count])), aiPending: aggregate[0]?.aiPending?.[0]?.count || 0, skills: (aggregate[0]?.skills || []).map((item: any) => ({ name: item.name, count: item.count })) }, batches: (aggregate[0]?.batches || []).map((item: any) => item._id).filter(Boolean) };
    }
    if (method === "application.get") {
      if (!actor) throw new DomainError("UNAUTHENTICATED", "Sign in to view applications.");
      const applicationId = str(params.id);
      if (actor.role === "intern") owner(actor, applicationId);
      const row = await applications.findOne({ _id: applicationId });
      if (!row) throw new DomainError("NOT_FOUND", "Application not found.");
      if (actor.role !== "company") return publicApplication(row, false);
      // Staff see the same person's applications to other roles.
      const others = await applications.find({ email: row.email, _id: { $ne: row._id }, ...applicationScope(row.test === true ? "test" : "real") }, { projection: { program: 1, programId: 1, status: 1, appliedOn: 1 }, limit: 20 }).toArray();
      return { ...publicApplication(row, true), otherApplications: others.map(other => ({ id: other._id, program: other.program, programId: other.programId, status: other.status, appliedOn: other.appliedOn })) };
    }
    if (method === "program.configure") {
      company(actor);
      const programId = str(params.programId), fee = Number(params.fee), stipend = Number(params.stipend), payType = params.payType === "commission" ? "commission" : "stipend";
      if (!["number", "string"].includes(typeof params.fee) || !["number", "string"].includes(typeof params.stipend) || str(String(params.fee)) === "" || str(String(params.stipend)) === "" || !programId || !Number.isSafeInteger(fee) || fee < 0 || !Number.isSafeInteger(stipend) || stipend < 0 || typeof params.enabled !== "boolean") throw new DomainError("INVALID_REQUEST", "Enter a valid program, fee and stipend.");
      if (params.payType !== undefined && !["stipend", "commission"].includes(params.payType)) throw new DomainError("INVALID_REQUEST", "Choose a valid pay type.");
      if (payType === "commission" && stipend !== 0) throw new DomainError("INVALID_REQUEST", "A commission-based role has no fixed stipend.");
      // Fee, stipend and the open switch apply at once (they aren't drafted), for any role that isn't archived.
      const checkRole = (row: Row | null) => {
        if (!row) throw new DomainError("NOT_FOUND", "Program not found.");
        if (roleStatus(row) === "archived") throw new DomainError("CONFLICT", "Restore this role before changing it.");
        if (roleStatus(row) === "draft" && params.enabled) throw new DomainError("CONFLICT", "Publish this role before accepting applications.");
        return row;
      };
      const audited = (session: ClientSession, row: Row) => auditDecision(collection("staff_audit"), session, actor, "program.configured", row._id, { fee, stipend, payType, enabled: params.enabled, before: { fee: row.fee ?? null, stipend: row.stipend ?? null, payType: row.payType ?? "stipend", enabled: row.enabled === true } });
      const result = await transact(key, actor, { method, params }, async session => {
        if (communications.supportsTransactionalBulk()) {
          const row = checkRole(await programs.findOne({ _id: programId }, { session, projection: { name: 1, status: 1, fee: 1, stipend: 1, payType: 1, enabled: 1 } }));
          await communications.bulkTransactionWrites(session, [
            { namespace: programs.namespace, name: "updateOne", filter: { _id: programId }, update: { $set: { fee, stipend, payType, enabled: params.enabled } } },
            { namespace: settings.namespace, name: "updateOne", filter: { _id: "program" }, update: { $max: { maxStipend: stipend } } },
            { namespace: events.namespace, name: "insertOne", document: { _id: id("EVT"), type: "program.configure", public: true, applicationIds: [], createdAt: new Date() } },
          ]);
          await audited(session, row);
          return { id: row._id, name: row.name, fee, stipend, payType, enabled: params.enabled };
        }
        const before = checkRole(await programs.findOne({ _id: programId }, { session }));
        const row = await programs.findOneAndUpdate({ _id: programId }, { $set: { fee, stipend, payType, enabled: params.enabled } }, { session, returnDocument: "after" });
        if (!row) throw new DomainError("NOT_FOUND", "Program not found.");
        await settings.updateOne({ _id: "program" }, { $max: { maxStipend: stipend } }, { session });
        await events.insertOne({ _id: id("EVT"), type: "program.configure", public: true, applicationIds: [], createdAt: new Date() }, { session });
        await audited(session, before);
        return { id: row._id, name: row.name, fee: row.fee, stipend: row.stipend, payType: row.payType, enabled: row.enabled };
      });
      invalidatePublicData();
      return result;
    }
    if (method === "intern.snapshot") {
      // These reads have no ordering dependency. Running them together avoids
      // serial Atlas network round trips during login and every workspace reload.
      const ownApplicationPromise = actor?.role === "intern" && actor.applicationId ? applications.findOne({ _id: actor.applicationId }) : Promise.resolve(null);
      const resourcesPromise = resources.snapshot(actor);
      const hasPasswordPromise = actor ? credentials.countDocuments({ userId: actor.id }, { limit: 1 }).then(count => count > 0) : Promise.resolve(false);
      const [info, lifecycleData, communicationData, applicationItems, ownApplication, basicInternApplications, myTeam] = await Promise.all([
        actor?.role === "company" ? publicData() : anonymousData(),
        lifecycle.snapshot(actor, dataScope(params, actor)),
        ownApplicationPromise.then(app => communications.snapshot(actor, app, dataScope(params, actor))),
        actor?.role === "company" && can(actor, "applications.read")
          ? applications.find(applicationScope(dataScope(params, actor))).sort({ appliedOn: -1, _id: -1 }).limit(SNAPSHOT_APPLICATIONS + 1).toArray().then(rows => rows.map(row => publicApplication(row, true)))
          : Promise.resolve(null),
        ownApplicationPromise,
        actor?.role === "company" && !isAdmin(actor) && !can(actor, "applications.read") && can(actor, "interns.read")
          ? mentorScope(actor, collection("interns")).then(scope => applications.find({ status: "Joined", ...(scope ? { _id: { $in: scope } } : {}) }, { projection: { _id: 1, name: 1, email: 1, program: 1, programId: 1, initials: 1, avatarColor: 1, status: 1 } }).limit(500).toArray())
          : Promise.resolve([]),
        actor?.role === "intern" && actor.applicationId ? teams.myTeam(actor.applicationId) : Promise.resolve(null),
      ]);
      const data: Record<string, any> = { ...info, user: actor, applications: [], accounts: actor ? [actor] : [], interns: [], projects: [], tasks: [], submissions: [], offers: [], onboarding: [], certificates: [], interviews: [], messages: [], notifications: [], resources: [], activity: [], metrics: [] };
      Object.assign(data, lifecycleData, communicationData);
      // Don't mutate the cached public settings or break the dashboard if a
      // release is misconfigured. The issuance command performs its own check.
      if (isAdmin(actor)) data.settings = { ...data.settings, offerPoliciesEnabled: Boolean(await policyForIssue().catch(() => null)) };
      const learning = await resourcesPromise;
      if (actor?.role === "company") data.resources = learning;
      if (applicationItems) {
        // The dashboard snapshot carries the newest applications only; the
        // Applications page pages through all of them.
        if (applicationItems.length > SNAPSHOT_APPLICATIONS) data.truncated = { ...data.truncated, applications: true };
        data.applications = applicationItems.slice(0, SNAPSHOT_APPLICATIONS);
      }
      if (actor?.role === "company" && !isAdmin(actor)) {
        if (!can(actor, "interns.read")) data.interns = [];
        else if (!can(actor, "projects.read")) data.interns = data.interns.map((intern: any) => ({ ...intern, projectIds: [] }));
        if (!can(actor, "applications.read")) {
          data.applications = basicInternApplications.map(row => publicApplication(row, false));
        }
        if (!can(actor, "projects.read")) data.projects = can(actor, "projects.summary") ? data.projects.map((project: any) => ({ id: project.id, name: project.name, status: project.status, progress: project.progress, dueOn: project.dueOn, program: project.program })) : [];
        if (!can(actor, "tasks.read")) data.tasks = [];
        if (!can(actor, "submissions.read")) data.submissions = [];
        if (!can(actor, "certificates.read")) data.certificates = [];
        data.offers = []; data.onboarding = []; data.activity = [];
        if (!can(actor, "overview.read")) data.analytics = null;
      }
      if (ownApplication) data.applications = [publicApplication(ownApplication, false)];
      if (actor?.role === "intern" && actor.applicationId) data.myTeam = myTeam;
      // A person with applications to several roles can switch between them in the portal.
      const myApplications = actor?.role === "intern" && (actor.applicationIds?.length || 0) > 1
        ? (await applications.find({ _id: { $in: actor.applicationIds } }, { projection: { program: 1, programId: 1, status: 1, appliedOn: 1 } }).toArray()).map(row => ({ id: row._id, program: row.program, programId: row.programId, status: row.status, appliedOn: row.appliedOn, active: row._id === actor.applicationId }))
        : [];
      data.githubIntegration = { enabled: githubAccess.enabled, ...(actor?.role === "company" ? { installUrl: githubAccess.installUrl } : {}) };
      // Interns see only their own Slack status, channels and (while they still need it) the invite link.
      if (actor?.role === "intern") data.slackIntegration = await slackAccess.internView(actor);
      return { data, my: { applications: myApplications, application: actor?.role === "intern" ? data.applications[0] || null : null, intern: data.interns[0] || null, offer: data.offers[0] || null, interview: actor?.role === "intern" ? data.interviews[0] || null : null, onboarding: data.onboarding[0] || { applicationId: actor?.applicationId, status: "Not started", acknowledged: false }, projects: data.projects, tasks: data.tasks, submissions: data.submissions, certificates: data.certificates, messages: data.messages, notifications: data.notifications, resources: actor?.role === "intern" ? learning : [], hasPassword: await hasPasswordPromise, documentChecklist: actor?.role === "intern" ? (await publicData()).settings.onboardingDocuments : [] }, account: actor };
    }
    if (method === "application.submit" || method === "application.submitTest") {
      // A test application is the same submission, made by an admin from the
      // dashboard: it skips only the "applications are open" checks and is
      // marked as a test. Everything else (emails, AI review, timeline) is identical.
      const test = method === "application.submitTest";
      // A personal invite link from Custom email stands in for an open window the same way:
      // it skips the open/closed checks, and is checked and used up inside the transaction.
      const inviteToken = test ? "" : str(params.inviteToken);
      if (test) {
        company(actor);
        if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can submit a test application.");
      } else if (actor) throw new DomainError("FORBIDDEN", "Sign out before submitting an application.");
      // Accept stale clients that still send roleId, but do not validate or
      // persist that legacy preference. The program now has one unified scope.
      const schedule = str(params.schedule);
      if (!isInternSchedule(schedule)) throw new DomainError("INVALID_REQUEST", "Choose a part-time or full-time schedule. Refresh this page if the choices are missing.");
      const name = str(params.name), email = emailOf(params.email), programId = str(params.programId), fileId = str(params.resumeAttachmentId), fileToken = str(params.resumeAccessToken);
      if (name.length < 2 || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new DomainError("INVALID_REQUEST", "Enter your full name and a valid email address.");
      if (!fileId || !fileToken) throw new DomainError("INVALID_REQUEST", "Attach a resume before applying.");
      // Typos such as gmail.con pass the shape check, and every email to them bounces unseen.
      // Admins' test applications may use reserved test domains, so they skip this.
      if (!test) {
        const emailProblem = await applicantEmailProblem(email, { checkDns: emailDomainCheckEnabled() });
        if (emailProblem) throw new DomainError("INVALID_REQUEST", emailProblem);
      }
      // Each role says which profile links it requires, makes optional or hides (published form, else the draft's for a test).
      const form = await roleFormModes(programId);
      const take = (field: "linkedin" | "github" | "videoUrl") => form[field] === "hidden" ? "" : str(params[field]);
      const linkedin = take("linkedin"), videoUrl = take("videoUrl"), github = take("github");
      const httpUrl = (v: string) => { try { return ["http:", "https:"].includes(new URL(v).protocol); } catch { return false; } };
      if ((linkedin || form.linkedin === "required") && (linkedin.length > 500 || !httpUrl(linkedin) || !/(^|\.)linkedin\.com$/i.test(new URL(linkedin).hostname))) throw new DomainError("INVALID_REQUEST", "Enter your LinkedIn profile URL.");
      // A role that renamed its link field ("Portfolio or work samples") is asked for that, not for GitHub.
      if ((github || form.github === "required") && (github.length > 500 || !httpUrl(github))) throw new DomainError("INVALID_REQUEST", form.githubLabel ? `Enter a valid http or https link for: ${form.githubLabel}.` : "Enter a valid http or https GitHub profile or portfolio link.");
      if ((videoUrl || form.videoUrl === "required") && (videoUrl.length > 500 || !httpUrl(videoUrl))) throw new DomainError("INVALID_REQUEST", "Enter a valid http or https video link.");
      // Only a new application receives a confirmation with its reference ID.
      // Sockets and candidate accounts are only provisioned after admin selection.
      const received = (appId?: string) => ({
        received: true,
        message: "Thanks for applying. Check your email for your application reference ID and next steps.",
        applicationId: appId || undefined,
      });
      // Checked before the transaction so no transaction waits on the network; a replay of an
      // already-saved submission still returns its stored result inside `transact`.
      const open = test || Boolean(inviteToken) || await intakeOpen();
      return transact(key, test ? actor : null, { method, params }, async session => {
        if (!open) throw new DomainError("CLOSED", "Internship applications are currently closed.");
        const invite = inviteToken ? await invites.claim(inviteToken, email, session, programId) : null;
        const program = await programs.findOne({ _id: programId }, { session });
        // One application per person for each role; they can still apply for other roles.
        if (await applications.findOne({ email, programId }, { session, projection: { _id: 1 } })) throw alreadyApplied(String(program?.name || ""));
        const config = await settings.findOne({ _id: "program" }, { session });
        const file = await files.findOne({ _id: fileId, kind: "resume", status: "ready", accessTokenHash: digest(fileToken), applicationId: { $exists: false } }, { session });
        if (!program) throw test ? new DomainError("INVALID_REQUEST", "Choose an internship track.") : new DomainError("CLOSED", "This internship track is not accepting applications.");
        // An admin's test application may try out a draft role before it is published; nobody can apply to an archived one.
        if (roleStatus(program) === "archived" || (!test && roleStatus(program) === "draft")) throw new DomainError("CLOSED", "This internship track is not accepting applications.");
        // A role can offer only one schedule.
        const terms = roleTerms(program);
        if (terms.schedules.length && !terms.schedules.includes(schedule)) throw new DomainError("INVALID_REQUEST", `${program.name} is offered ${terms.schedules.map((id: string) => id === "full_time" ? "full-time" : "part-time").join(" or ")} only. Choose that schedule.`);
        // An invite skips the program switch and the deadline, but the fee and stipend setup must still be complete.
        if (!test && ((!invite && (!program.enabled || !config?.programEnabled)) || program.fee == null || !acceptsCompensationMode(program.stipend, config?.compensationMode))) throw new DomainError("CLOSED", "This internship track is not accepting applications.");
        // Each track has its own window (or follows the program deadline). An invite skips it.
        if (!test && !invite) {
          const window = resolveRoleWindow(program, config);
          if (window.phase === "upcoming") throw new DomainError("CLOSED", `Applications for ${program.name} open on ${new Date(window.opensAt!).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST.`);
          if (window.phase === "closed") throw new DomainError("CLOSED", `The application deadline for ${program.name} has passed.`);
        }
        if (!file) throw new DomainError("INVALID_REQUEST", "Upload your resume before applying.");
        const applicationId = id("OL"), now = new Date();
        const row: Row = { _id: applicationId, name, email, programId, schedule, workMode: INTERNSHIP_OPPORTUNITIES.workMode, duration: terms.duration || normalizeInternshipDuration(config?.duration), program: program.name, appliedOn: now.toISOString().slice(0, 10), status: "Applied", batch: config?.defaultBatch || INITIAL_BATCH, initials: name.split(/\s+/).slice(0, 2).map(x => x[0]).join(""), avatarColor: "#d9e5fb", college: "", phone: "", location: "", skills: normalizeSkills(params.skills), linkedin, videoUrl, hasVideo: hasVideoLink(videoUrl), github, bio: "", resumeAttachmentId: fileId, history: [{ id: id("HST"), title: "Application received", date: now.toISOString(), detail: invite ? `Applied to ${program.name} with a personal invite link.` : `Applied to ${program.name}.` }], notes: [], projectIds: [], source: invite ? "Invite" : "Website", version: 1 };
        // Flag likely duplicates: a different email with the same LinkedIn profile.
        const profileKey = linkedinKey(linkedin);
        if (profileKey) {
          row.linkedinKey = profileKey;
          // `$type` matches the partial index filter, so this lookup uses the index instead of scanning.
          // Test and real applications are never linked as duplicates of each other.
          // The same person's applications to other roles aren't duplicates.
          const matches = (await applications.find({ linkedinKey: { $eq: profileKey, $type: "string" }, email: { $ne: email }, ...applicationScope(test ? "test" : "real") }, { session, projection: { _id: 1 }, limit: 5 }).toArray()).map(match => String(match._id));
          if (matches.length) {
            row.possibleDuplicates = matches;
            await applications.updateMany({ _id: { $in: matches } }, { $addToSet: { possibleDuplicates: applicationId } } as any, { session });
          }
        }
        if (test) { row.test = true; row.testSubmittedBy = actor!.id; }
        if (invite) row.inviteId = invite._id;
        row.aiReviewStatus = "pending";
        await applications.insertOne(row, { session });
        if (invite) await invites.consume(invite._id, applicationId, session);
        await files.updateOne({ _id: fileId, applicationId: { $exists: false } }, { $set: { applicationId } }, { session });
        // Queued inside the transaction, so the AI review exists only if the application does.
        await aiReviews.enqueue(applicationId, fileId, session, { markApplication: false });
        if (config?.applicationAlerts !== false) await collection("notifications").insertOne({ _id: id("NTF"), recipientRole: "company", applicationId, title: test ? "New test application" : "New internship application", body: `${name} applied to ${program.name}.`, href: `/intern/dashboard/applications/${applicationId}`, createdOn: now.toISOString() }, { session });
        await collection("activity").insertOne({ _id: id("ACT"), title: "Application received", detail: `${name} applied to ${program.name}.`, applicationId, icon: "application", tone: "blue", occurredOn: now.toISOString() }, { session });
        await events.insertOne({ _id: id("EVT"), type: "application.created", applicationIds: [applicationId], createdAt: now }, { session });
        // Queued inside the transaction: it is sent only if the application commits.
        await outbox.enqueue("applicationConfirmation", { to: email, name, programName: program.name, applicationId }, session);
        // The role's public assignment, if it goes automatically: saved and emailed with the application, or not at all.
        await publicAssignments.assignOnApply({ _id: applicationId, programId, program: String(program.name || ""), name, email, test }, session);
        if (test) tests.invalidate();
        return received(applicationId);
      });
    }
    if (method === "staff.mentors") {
      // Who can be assigned as an intern's mentor (admins assign them).
      company(actor);
      return (await users.find({ role: "company", staffRole: { $in: await mentoringRoleIds(collection("staff_roles")) }, disabled: { $ne: true } }, { projection: { name: 1 } }).sort({ name: 1 }).limit(200).toArray()).map(row => ({ id: String(row._id), name: String(row.name || "Mentor") }));
    }
    if (method === "staff.reviewers") {
      // Who an application can be assigned to: active staff who can read applications.
      company(actor);
      const rows = await users.find({ role: "company", disabled: { $ne: true } }, { projection: { name: 1, staffRole: 1 } }).sort({ name: 1 }).limit(500).toArray();
      const reviewers: { id: string; name: string }[] = [];
      for (const row of rows) {
        const role = typeof row.staffRole === "string" ? await staffManagement.resolveRole(row.staffRole) : null;
        if (row.staffRole === "admin" || role?.permissions?.includes("applications.read")) reviewers.push({ id: String(row._id), name: String(row.name || "Staff member") });
      }
      return reviewers;
    }
    if (method === "application.assign") {
      // Assign (or unassign, with null) a reviewer to up to 100 applications.
      company(actor);
      const ids = (Array.isArray(params.applicationIds) ? params.applicationIds : [params.applicationId]).map(str).filter(Boolean);
      const assigneeId = params.assigneeId === null ? null : str(params.assigneeId);
      if (!ids.length || ids.length > 100 || [...new Set(ids)].length !== ids.length) throw new DomainError("INVALID_REQUEST", "Choose up to 100 applications.");
      return transact(key, actor, { method, params }, async session => {
        let assignee: Row | null = null;
        if (assigneeId) {
          assignee = await users.findOne({ _id: assigneeId, role: "company", disabled: { $ne: true } }, { session, projection: { name: 1, staffRole: 1 } });
          const role = assignee && typeof assignee.staffRole === "string" ? await staffManagement.resolveRole(assignee.staffRole) : null;
          if (!assignee || !(assignee.staffRole === "admin" || role?.permissions?.includes("applications.read"))) throw new DomainError("INVALID_REQUEST", "Choose a staff member who can review applications.");
        }
        const result = await applications.updateMany({ _id: { $in: ids } }, assignee
          ? { $set: { assignedTo: assigneeId, assignedToName: String(assignee.name || ""), assignedOn: new Date().toISOString() } }
          : { $unset: { assignedTo: "", assignedToName: "", assignedOn: "" } }, { session });
        await events.insertOne({ _id: id("EVT"), type: "application.assigned", applicationIds: ids, ...(assigneeId ? { assigneeId, assignedBy: actor!.id } : {}), createdAt: new Date() }, { session });
        return { updated: result.modifiedCount, assigneeId, assigneeName: assignee ? String(assignee.name || "") : null };
      });
    }
    if (method === "application.bookmark") {
      // Bookmark (or clear) up to 100 applications for the whole team. Leaves
      // `version` alone so it never conflicts with a status change in progress.
      company(actor);
      const ids = (Array.isArray(params.applicationIds) ? params.applicationIds : [params.applicationId]).map(str).filter(Boolean);
      if (!ids.length || ids.length > 100 || [...new Set(ids)].length !== ids.length || typeof params.bookmarked !== "boolean") throw new DomainError("INVALID_REQUEST", "Choose up to 100 applications to bookmark or clear.");
      const bookmarked = params.bookmarked;
      return transact(key, actor, { method, params }, async session => {
        // Rows already bookmarked keep whoever bookmarked them first.
        const result = bookmarked
          ? await applications.updateMany({ _id: { $in: ids }, bookmarked: { $ne: true } }, { $set: { bookmarked: true, bookmarkedBy: actor!.id, bookmarkedByName: String(actor!.name || ""), bookmarkedOn: new Date().toISOString() } }, { session })
          : await applications.updateMany({ _id: { $in: ids }, bookmarked: true }, { $unset: Object.fromEntries(BOOKMARK_FIELDS.map(field => [field, ""])) }, { session });
        await events.insertOne({ _id: id("EVT"), type: "application.bookmarked", applicationIds: ids, bookmarked, bookmarkedBy: actor!.id, createdAt: new Date() }, { session });
        return { updated: result.modifiedCount, bookmarked };
      });
    }
    if (method === "application.correctEmail") {
      // Admin only (not in the staff permission map). Fixes a mistyped address
      // (gmail.con, a missing letter) on every application this person made and
      // on their account, then optionally re-sends the emails that bounced.
      company(actor);
      const applicationId = str(params.applicationId), newEmail = emailOf(params.email), expectedVersion = Number(params.expectedVersion);
      const resend = (params.resend && typeof params.resend === "object" ? params.resend : {}) as Record<string, unknown>;
      if (!Number.isSafeInteger(expectedVersion)) throw new DomainError("INVALID_REQUEST", "Refresh this page and try again.");
      if (newEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) throw new DomainError("INVALID_REQUEST", "Enter the corrected email address.");
      const problem = await applicantEmailProblem(newEmail, { checkDns: emailDomainCheckEnabled() });
      if (problem) throw new DomainError("INVALID_REQUEST", problem.replace("Check your email address.", "Check the new address."));
      const result = await transact(key, actor, { method, params }, async session => {
        const now = new Date();
        const application = await applications.findOne({ _id: applicationId }, { session });
        if (!application) throw new DomainError("NOT_FOUND", "Application not found.");
        if (Number(application.version) !== expectedVersion) throw new DomainError("CONFLICT", "The application changed. Refresh and try again.");
        const oldEmail = emailOf(application.email);
        // The same person's applications to other roles share the address, so they're corrected together.
        const targets = await applications.find({ email: oldEmail }, { session, projection: { _id: 1, programId: 1, program: 1, status: 1, test: 1 } }).toArray();
        const ids = targets.map(row => String(row._id));
        // Offers keep their own copy of the address, and offer and "selected" emails go to it.
        const offerCopy = { applicationId: { $in: ids }, email: { $ne: newEmail } };
        // Saving the address the application already has only repairs copies a correction missed.
        const repairOnly = oldEmail === newEmail;
        if (repairOnly && !(await collection("offers").countDocuments(offerCopy, { session }) + await collection("offer_versions").countDocuments(offerCopy, { session }))) throw new DomainError("INVALID_REQUEST", "That is already their email address.");
        // Slack, GitHub, Zoom and Quidlo were set up with the old address once someone joined.
        if (targets.some(row => row.status === "Joined") || await collection("interns").findOne({ applicationId: { $in: ids } }, { session, projection: { _id: 1 } })) throw new DomainError("CONFLICT", "This person has joined the internship, and their Slack, GitHub and Zoom invitations used the old address. Correcting it here isn't supported yet.");
        if (await users.findOne({ email: newEmail, role: "company" }, { session, projection: { _id: 1 } })) throw new DomainError("CONFLICT", "That address belongs to a staff account.");
        const clash = await applications.findOne({ _id: { $nin: ids }, email: newEmail, programId: { $in: targets.map(row => row.programId) } }, { session, projection: { program: 1 } });
        if (clash) throw new DomainError("CONFLICT", `${newEmail} has already applied${clash.program ? ` for ${clash.program}` : ""}. Delete one of the two applications first.`);
        const holders = await users.find({ role: "intern", $or: [{ email: oldEmail }, { applicationId: { $in: ids } }, { applicationIds: { $in: ids } }] }, { session, projection: { _id: 1 } }).toArray();
        const holderIds = holders.map(row => row._id);
        if (await users.findOne({ email: newEmail, _id: { $nin: holderIds } }, { session, projection: { _id: 1 } })) throw new DomainError("CONFLICT", `Another account already uses ${newEmail}.`);
        const entry = (index: number) => ({ id: id("HST"), title: "Email address corrected", detail: `Changed from ${oldEmail} to ${newEmail} by ${actor!.name || "an admin"}.`, date: new Date(now.getTime() + index).toISOString() });
        if (!repairOnly) for (const [index, row] of targets.entries()) await applications.updateOne({ _id: row._id }, { $set: { email: newEmail }, $inc: { version: 1 }, $push: { history: entry(index) } } as any, { session });
        else await applications.updateOne({ _id: applicationId }, { $inc: { version: 1 } }, { session });
        for (const name of ["offers", "offer_versions"]) await collection(name).updateMany(offerCopy, { $set: { email: newEmail } }, { session });
        await collection("offers").updateMany({ applicationId: { $in: ids }, "pendingRevision.email": { $exists: true, $ne: newEmail } }, { $set: { "pendingRevision.email": newEmail } }, { session });
        if (holderIds.length) {
          await users.updateMany({ _id: { $in: holderIds } }, { $set: { email: newEmail } }, { session });
          // Sign-ins made under the old address end.
          await collection("sessions").deleteMany({ userId: { $in: holderIds } }, { session });
        }
        // Copies of the address: the public assignment and emails still waiting to go.
        await collection("applicant_assignments").updateMany({ applicationId: { $in: ids } }, { $set: { email: newEmail } }, { session });
        await collection("outbox").updateMany({ status: "pending", "payload.to": oldEmail }, { $set: { "payload.to": newEmail } }, { session });
        for (const row of await collection("outbox").find({ status: "pending", "payload.applicationId": { $in: ids }, "payload.offerSnapshot": { $type: "string" } }, { session, projection: { payload: 1 } }).toArray()) {
          try {
            const pinned = JSON.parse(row.payload.offerSnapshot);
            if (pinned && typeof pinned === "object" && pinned.email && pinned.email !== newEmail) await collection("outbox").updateOne({ _id: row._id }, { $set: { "payload.offerSnapshot": JSON.stringify({ ...pinned, email: newEmail }) } }, { session });
          } catch { /* not a snapshot this code wrote */ }
        }
        // The addresses stay in the application's own timeline (erased with it), not in the audit log.
        await auditDecision(collection("staff_audit"), session, actor, "application.emailCorrected", applicationId, { applications: ids.length, ...(repairOnly ? { repairedCopies: true } : {}) });
        const resent: string[] = [];
        if (resend.confirmation === true) {
          await outbox.enqueue("applicationConfirmation", { to: newEmail, name: str(application.name), programName: str(application.program), applicationId }, session);
          resent.push("confirmation");
        }
        const statusEmail = ({ Shortlisted: "shortlisted", Selected: "selected" } as const)[String(application.status) as "Shortlisted" | "Selected"];
        if (resend.status === true && statusEmail) {
          await outbox.enqueue("applicantStatus", { applicationId, status: statusEmail }, session);
          resent.push("status");
        }
        await events.insertOne({ _id: id("EVT"), type: "application.updated", applicationIds: ids, createdAt: now }, { session });
        const updated = await applications.findOne({ _id: applicationId }, { session });
        return { application: publicApplication(updated!, true), corrected: ids.length, resent };
      });
      // An assignment link goes in its own step: it refuses when the assignment is already handed in or past its deadline.
      let assignment: string | null = null;
      if (resend.assignment === true) {
        const row = await collection("applicant_assignments").findOne({ applicationId }, { projection: { _id: 1 }, sort: { createdAt: -1 } });
        if (!row) assignment = "They have no assignment to send.";
        else {
          try { await publicAssignments.execute("publicAssignment.resend", { id: String(row._id) }, actor, `${key}-assignment`); result.resent.push("assignment"); }
          catch (error) { assignment = error instanceof DomainError ? error.message : "The assignment email couldn't be queued."; }
        }
      }
      // An offer email is re-sent from Offers (reminder, or extend once it has expired), so the deadline is chosen there.
      const offer = await collection("offers").findOne({ applicationId }, { projection: { status: 1, expiresOn: 1 } });
      const offerNote = offer?.status === "Sent" ? (offer.expiresOn && offer.expiresOn <= new Date().toISOString() ? "Their offer has expired. Extend it from Offers to send it to the new address." : "Their offer is still open. Send a reminder from Offers so it reaches the new address.") : null;
      communications.invalidateAnalytics();
      return { ...result, assignment, offerNote };
    }
    if (method === "applicant.erase") {
      // Admin only (not in the staff permission map). The applicant's email
      // must be typed back as confirmation, because this can't be undone.
      company(actor);
      const applicationId = str(params.applicationId), confirmEmail = emailOf(params.confirmEmail);
      const application = await applications.findOne({ _id: applicationId }, { projection: { email: 1 } });
      if (!application) throw new DomainError("NOT_FOUND", "Application not found.");
      if (!confirmEmail || confirmEmail !== emailOf(application.email)) throw new DomainError("INVALID_REQUEST", "Type the applicant's email address to confirm.");
      const { removed, notes } = await erasePerson(applicationId, actor!);
      invalidatePublicData(); communications.invalidateAnalytics();
      await events.insertOne({ _id: id("EVT"), type: "application.updated", applicationIds: [], createdAt: new Date() });
      return { erased: true, removed, notes };
    }
    if (method === "email.log") {
      // Admins only: every email the system has sent or failed to send, newest first.
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can see the email log.");
      return emailLog.search({ status: str(params.status), kind: str(params.kind), q: str(params.q), from: str(params.from), to: str(params.to), page: Number(params.page), pageSize: Number(params.pageSize) });
    }
    if (method === "email.retry") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can resend emails.");
      const ids = Array.isArray(params.ids) ? [...new Set(params.ids.map((value: unknown) => str(value)).filter(Boolean))] as string[] : [];
      if (!ids.length || ids.length > 100) throw new DomainError("INVALID_REQUEST", "Choose 1 to 100 failed emails to resend.");
      return transact(key, actor, { method, params }, async session => {
        const result = await emailLog.retry(ids, session);
        for (const entry of result.retried) await auditDecision(collection("staff_audit"), session, actor, "email.retried", entry.applicationId || entry.to, { label: entry.label, to: entry.to });
        return { retried: result.retried.map(entry => entry.id), skipped: result.skipped };
      });
    }
    if (method === "preview.read") {
      // Admins only: one read of a candidate's portal, run as that candidate, so an admin
      // sees exactly what they see. Only reads that change nothing are allowed.
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can view a candidate's portal.");
      const applicationId = str(params.applicationId), read = str(params.method);
      if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an application.");
      if (!PORTAL_PREVIEW_READS.has(read)) throw new DomainError("FORBIDDEN", "Not available in view-only mode.");
      const application = await applications.findOne({ _id: applicationId }, { projection: { name: 1, status: 1 } });
      if (!application) throw new DomainError("NOT_FOUND", "Application not found.");
      if (!PORTAL_STATUSES.includes(String(application.status))) throw new DomainError("CONFLICT", `${application.name || "This candidate"} can't open the portal yet. It opens once they're Selected.`);
      const holder = await users.findOne({ role: "intern", $or: [{ applicationId }, { applicationIds: applicationId }] });
      if (!holder) throw new DomainError("CONFLICT", `${application.name || "This candidate"} hasn't activated their portal yet.`);
      if (holder.disabled === true) throw new DomainError("CONFLICT", `${application.name || "This candidate"}'s portal account is turned off.`);
      // The same identity their own sign-in has, working on this application.
      const candidate: Principal = { ...publicAccount(holder), applicationId };
      const inner = params.params && typeof params.params === "object" && !Array.isArray(params.params) ? params.params as Record<string, any> : {};
      const result = await execute(read, inner, candidate, "");
      // One audit row per view: the portal loads its snapshot once when it opens.
      if (read === "intern.snapshot" && params.opened === true) await auditEvent(collection("staff_audit"), actor, "applicant.portalViewed", applicationId, { name: application.name || "" });
      return result;
    }
    if (method === "application.emails") {
      // Staff-only: every email sent to this applicant, newest first.
      company(actor);
      const applicationId = str(params.applicationId);
      if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an application.");
      return { items: await emailLog.list(applicationId) };
    }
    if (method === "application.bulkUpdate") {
      // One request for many rows. Each row goes through application.update,
      // so permissions, history, emails and version checks are identical;
      // rows succeed or fail independently and report back individually.
      company(actor);
      const status = str(params.status), items = Array.isArray(params.items) ? params.items : [], path = params.path === undefined ? undefined : statusPath(params.path, status);
      if (!status || !items.length || items.length > 100 || key.length > 120) throw new DomainError("INVALID_REQUEST", "Choose up to 100 applications and a status.");
      const results: { id: string; ok: boolean; version?: number; error?: string }[] = new Array(items.length);
      // A bulk change never crosses between real applications and test accounts.
      const scope = dataScope(params, actor);
      const inScope = new Set(await tests.keep(items.map((item: any) => str(item?.id)), scope));
      let next = 0;
      const worker = async () => {
        while (next < items.length) {
          const index = next++, item = items[index], applicationId = str(item?.id);
          if (!inScope.has(applicationId)) {
            results[index] = { id: applicationId, ok: false, error: scope === "test" ? "Only test accounts can be changed in Test mode." : "Test accounts are changed in Test mode." };
            continue;
          }
          try {
            const updated = await execute("application.update", { id: applicationId, status, ...(path ? { path } : {}), expectedVersion: item?.expectedVersion }, actor, `${key}-${index}`) as { version?: number };
            results[index] = { id: applicationId, ok: true, version: updated?.version };
          } catch (error) {
            if (!(error instanceof DomainError)) throw error;
            results[index] = { id: applicationId, ok: false, error: error.message };
          }
        }
      };
      // A few rows at a time keeps a large batch well inside the client's request timeout.
      await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
      return results;
    }
    if (method === "application.update") {
      company(actor); const applicationId = str(params.id), patch = params.patch || {}, expectedVersion = Number(params.expectedVersion);
      // `path` walks the application through several statuses in one save
      // (e.g. Under Review → Shortlisted → Selected): every step is recorded in
      // the timeline and audit log, but only the final status sends an email.
      const path = params.path === undefined ? undefined : statusPath(params.path, str(params.status || patch.status));
      const status = path ? path[path.length - 1]! : str(params.status || patch.status);
      if ((!status && !Array.isArray(patch.notes)) || (status && !["Applied", "Under Review", "Shortlisted", "Selected", "Rejected", "Declined"].includes(status)) || !Number.isSafeInteger(expectedVersion)) throw new DomainError("INVALID_REQUEST", "Choose a valid change and the current application version.");
      const updated = await transact(key, actor, { method, params }, async session => {
        const now = new Date();
        const existing = await applications.findOne({ _id: applicationId, version: expectedVersion }, { session });
        if (!existing || (status && existing.status === "Joined")) throw new DomainError("CONFLICT", "The application changed or is unavailable. Refresh and try again.");
        if (!isAdmin(actor) && status && !["Applied", "Under Review", "Shortlisted"].includes(existing.status)) throw new DomainError("FORBIDDEN", "Only an admin can change a final application decision.");
        if (status === "Selected" && await users.findOne({ email: emailOf(existing.email), role: "company" }, { session })) throw new DomainError("CONFLICT", "This applicant email belongs to a staff account. Use a separate applicant email before selecting this application.");
        // With a path, skip the steps the application has already reached; if
        // it is already at the end, nothing changes and the call still succeeds.
        const steps = path ? path.slice(path.indexOf(existing.status) + 1) : status ? [status] : [];
        if (path && !steps.length) return publicApplication(existing, true);
        const update: Document = { $inc: { version: 1 } }, values: Document = {};
        if (status) {
          values.status = status;
          if (existing.status !== status) values.statusChangedOn = now.toISOString();
          // One timeline entry per step, a millisecond apart so they sort in order.
          const history = steps.map((step, index) => ({ id: id("HST"), title: step, detail: `Application moved to ${step.toLowerCase()}.`, date: new Date(now.getTime() + index).toISOString() }));
          update.$push = { history: history.length === 1 ? history[0] : { $each: history } };
        }
        if (Array.isArray(patch.notes)) {
          const old = Array.isArray(existing.notes) ? existing.notes : [], proposed = patch.notes;
          if (proposed.length > 200 || proposed.length < old.length || old.some((note: any, i: number) => JSON.stringify(note) !== JSON.stringify(proposed[i]))) throw new DomainError("CONFLICT", "Notes changed. Refresh and try again.");
          const added = proposed.slice(old.length).map((note: any) => { const body = str(note?.text); if (!body || body.length > 3000) throw new DomainError("INVALID_REQUEST", "Enter a note of up to 3,000 characters."); return { id: id("NOTE"), text: body, author: actor!.name, date: now.toISOString() }; });
          values.notes = [...old, ...added];
        }
        update.$set = values;
        const changed = await applications.findOneAndUpdate({ _id: applicationId, version: expectedVersion }, update, { session, returnDocument: "after" });
        if (!changed) throw new DomainError("CONFLICT", "The application changed or is unavailable. Refresh and try again.");
        if (status && existing.status !== status) {
          let from = existing.status;
          for (const step of steps) { if (step === from) continue; await auditDecision(collection("staff_audit"), session, actor, "application.status", applicationId, { from, to: step }); from = step; }
          const emailStatus = ({ Shortlisted: "shortlisted", Selected: "selected", Rejected: "rejected" } as const)[status as "Shortlisted" | "Selected" | "Rejected"];
          // An admin's bulk rejection can send the rejection email even with the Settings switch off.
          const force = emailStatus === "rejected" && params.sendRejectionEmail === true && isAdmin(actor);
          if (emailStatus) await outbox.enqueue("applicantStatus", { applicationId, status: emailStatus, ...(force ? { force: "1" } : {}) }, session);
        }
        if (status) await collection("notifications").insertOne({ _id: id("NTF"), recipientRole: "intern", applicationId, title: "Application status updated", body: `Your application is now ${status}.`, href: "/intern/portal/application", createdOn: now.toISOString() }, { session });
        await events.insertOne({ _id: id("EVT"), type: "application.updated", applicationIds: [applicationId], createdAt: now }, { session });
        return publicApplication(changed, true);
      });
      return updated;
    }
    if (method === "account.createForApplication") {
      company(actor);
      const applicationId = str(params.applicationId), password = typeof params.password === "string" ? params.password : "";
      if (!applicationId || password.length < 12 || password.length > 256) throw new DomainError("INVALID_REQUEST", "Choose an application and a password of at least 12 characters.");
      const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
      return transact(key, actor, { method, applicationId, passwordDigest: digest(password) }, async session => {
        const app = await applications.findOne({ _id: applicationId }, { session });
        if (!app) throw new DomainError("NOT_FOUND", "Application not found.");
        if (app.accountId) throw new DomainError("CONFLICT", "This applicant already has an account.");
        // The same person applied for another role and already has an account: this application joins it.
        const existingAccount = await users.findOne({ email: app.email }, { session });
        if (existingAccount) {
          if (existingAccount.role !== "intern" || existingAccount.disabled === true) throw new DomainError("CONFLICT", "This email already belongs to another account.");
          await users.updateOne({ _id: existingAccount._id }, { $addToSet: { applicationIds: { $each: [...accountApplicationIds(existingAccount), applicationId] } } } as any, { session });
          await applications.updateOne({ _id: applicationId, accountId: { $exists: false } }, { $set: { accountId: existingAccount._id }, $inc: { version: 1 } }, { session });
          await events.insertOne({ _id: id("EVT"), type: "account.linkedByStaff", applicationIds: [applicationId], createdAt: new Date() }, { session });
          return { ...publicAccount({ ...existingAccount, applicationIds: [...accountApplicationIds(existingAccount), applicationId] }), linked: true };
        }
        const user: Row = { _id: id("ACC"), role: "intern", name: app.name, email: app.email, applicationId, sessionVersion: 1, createdAt: new Date(), createdByStaff: actor!.id };
        await users.insertOne(user, { session });
        await credentials.insertOne({ _id: user._id, userId: user._id, passwordHash, createdAt: new Date() }, { session });
        await applications.updateOne({ _id: applicationId, accountId: { $exists: false } }, { $unset: { claimHash: "", claimExpiresAt: "" }, $set: { accountId: user._id }, $inc: { version: 1 } }, { session });
        await events.insertOne({ _id: id("EVT"), type: "account.createdByStaff", applicationIds: [applicationId], createdAt: new Date() }, { session });
        return publicAccount(user);
      });
    }
    if (method === "account.resetPassword") {
      company(actor);
      const accountId = str(params.accountId), password = str(params.password);
      if (!accountId || password.length < 12 || password.length > 256) throw new DomainError("INVALID_REQUEST", "Choose an intern and a password of at least 12 characters.");
      const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
      return transact(key, actor, { method, accountId, passwordDigest: digest(password) }, async session => {
        const user = await users.findOneAndUpdate({ _id: accountId, role: "intern" }, { $inc: { sessionVersion: 1 } }, { session, returnDocument: "after" });
        if (!user) throw new DomainError("NOT_FOUND", "Intern account not found.");
        await credentials.updateOne({ userId: accountId }, { $set: { passwordHash, updatedAt: new Date() } }, { session });
        await events.insertOne({ _id: id("EVT"), type: "account.resetPassword", applicationIds: user.applicationId ? [user.applicationId] : [], createdAt: new Date() }, { session });
        return { id: user._id, applicationId: user.applicationId };
      });
    }
    if (method === "account.changePassword") {
      if (!actor?.id) throw new DomainError("UNAUTHENTICATED", "Sign in to change your password.");
      return changePassword(actor.id, str(params.currentPassword), str(params.newPassword));
    }
    if (queries.supports(method)) {
      if (method === "application.workflow" && actor?.role === "company" && !isAdmin(actor)) return { offer: null, onboarding: null, intern: null };
      return queries.execute(method, params, actor);
    }
    if (githubAccess.supports(method)) return githubAccess.execute(method, params, actor);
    if (quidloInvites.supports(method)) return quidloInvites.execute(method, params, actor);
    if (slackAccess.supports(method)) return slackAccess.execute(method, params, actor);
    if (teams.supports(method)) return teams.execute(method, params, actor, key);
    if (agentKeys.supports(method)) return agentKeys.execute(method, params, actor, key);
    if (skillCatalog.supports(method)) return skillCatalog.execute(method, params, actor);
    if (projectLibrary.supports(method)) return projectLibrary.execute(method, params, actor);
    if (assignments.supports(method)) return assignments.execute(method, params, actor);
    if (automation.supports(method)) return automation.execute(method, params, actor, key);
    if (projectRequests.supports(method)) return projectRequests.execute(method, params, actor, key);
    if (assistant.supports(method)) return assistant.execute(method, params, actor);
    if (staffAssistant.supports(method)) return staffAssistant.execute(method, params, actor);
    if (lifecycle.supports(method)) return lifecycle.execute(method, params, actor, key);
    if (stories.supports(method)) return stories.execute(method, params, actor, key);
    if (reviews.supports(method)) return reviews.execute(method, params, actor, key);
    if (customEmails.supports(method)) return customEmails.execute(method, params, actor, key);
    if (batchWelcome.supports(method)) return batchWelcome.execute(method, params, actor, key);
    if (invites.supports(method)) return invites.execute(method, params, actor, key);
    if (templates.supports(method)) return templates.execute(method, params, actor, key);
    if (views.supports(method)) return views.execute(method, params, actor, key);
    if (aiReviews.supports(method)) return aiReviews.execute(method, params, actor, key);
    if (resources.supports(method)) return resources.execute(method, params, actor, key);
    if (checkins.supports(method)) return checkins.execute(method, params, actor, key);
    if (warnings.supports(method)) return warnings.execute(method, params, actor, key);
    if (performance.supports(method)) return performance.execute(method, params, actor);
    if (feedback.supports(method)) return feedback.execute(method, params, actor, key);
    if (method === "certificate.verify") {
      // Public check for a shared certificate link. Numbers are random UUIDs, so they can't be enumerated.
      const number = str(params.number).slice(0, 80);
      if (!/^OLENTRA-[0-9a-f-]{36}$/i.test(number)) return { valid: false };
      const row = await collection("certificates").findOne({ certificateNumber: { $eq: number, $type: "string" } }, { projection: { recipient: 1, program: 1, issuedOn: 1, status: 1, applicationId: 1, test: 1 } });
      if (!row) return { valid: false };
      // A certificate issued to a test account is never valid: it only shows that it's a test.
      if (row.test === true || (row.applicationId && await tests.isTest(String(row.applicationId)))) return { valid: false, test: true, certificateNumber: number, recipient: row.recipient, program: row.program, issuedOn: row.issuedOn };
      return { valid: true, certificateNumber: number, recipient: row.recipient, program: row.program, issuedOn: row.issuedOn, status: row.status || "Issued" };
    }
    if (communications.supports(method)) {
      const res = await communications.execute(method, params, actor, key);
      if (method === "settings.update" || method === "program.extendDeadline" || method === "program.setResultsShared" || method === "program.setBatchRouting") invalidatePublicData();
      // A new batch gets its Slack channels (when that's switched on). Slack being down never fails creating the batch.
      if (method === "program.createBatch" && typeof res?.name === "string" && await slackAccess.batchCreated(res.name, { id: actor?.id || "staff", name: actor?.name || "An admin" })) return { ...res, slackChannels: true };
      return res;
    }
    throw new DomainError("NOT_IMPLEMENTED", "This internship action is not available yet.");
  }
  async function autoProvisionAccount(applicationId: string, email: string): Promise<Principal> {
    const normalized = emailOf(email);
    const refused = () => new DomainError("UNAUTHENTICATED", "This sign-in link can't be used for this account. Sign in with your password instead.");
    const app = await applications.findOne({ _id: applicationId });
    if (!app) throw new DomainError("NOT_FOUND", "Application not found.");
    if (emailOf(String(app.email || "")) !== normalized) throw refused();
    if (!["Selected", "Joined"].includes(app.status)) {
      throw new DomainError("FORBIDDEN", "Your application is currently under review. Portal access will be granted upon official acceptance.");
    }
    // Magic links only ever sign in intern accounts. Any other account sharing
    // this email (staff, or a disabled row) must use its own password sign-in.
    const linked = async (): Promise<Principal | null> => {
      const rows = await users.find({ $or: [{ applicationId }, { applicationIds: applicationId }, { email: normalized }] }).toArray();
      if (!rows.length) return null;
      const existing = rows.length === 1 ? rows[0] : null;
      if (rows.some(row => row.role === "company")) throw new DomainError("CONFLICT", "This application uses an email address that already belongs to a staff account. A staff account cannot also be an intern account. Use a separate applicant email, or contact intern.support@olentratechnologies.com to correct the application email.");
      if (!existing || existing.role !== "intern" || existing.disabled === true) throw refused();
      const held = accountApplicationIds(existing);
      if (!held.includes(applicationId)) {
        // The person's application to another role: the link proves they own this email, and the
        // application is theirs (same email), so it joins their one account.
        if (emailOf(String(existing.email || "")) !== normalized) throw refused();
        await users.updateOne({ _id: existing._id, role: "intern" }, { $addToSet: { applicationIds: { $each: [...held, applicationId] } }, ...(existing.applicationId ? {} : { $set: { applicationId } }) } as any);
        existing.applicationIds = [...held, applicationId];
        if (!existing.applicationId) existing.applicationId = applicationId;
      }
      await applications.updateOne({ _id: applicationId, accountId: { $exists: false } }, { $set: { accountId: existing._id } });
      // This sign-in works on the application its link was for.
      const resolved = (await resolveAccount(existing)) || publicAccount(existing);
      return { ...resolved, applicationId };
    };
    const current = await linked();
    if (current) return current;
    const user: Row = {
      _id: id("ACC"),
      role: "intern",
      name: app.name,
      email: app.email,
      applicationId,
      sessionVersion: 1,
      createdAt: new Date(),
    };
    try {
      await users.insertOne(user);
    } catch (error: any) {
      // Two sign-ins racing on the same link: the unique email index lets one
      // insert win, and the other signs in to the account it created.
      if (error?.code !== 11000) throw error;
      const winner = await linked();
      if (winner) return winner;
      throw error;
    }
    await applications.updateOne(
      { _id: applicationId },
      { $unset: { claimHash: "", claimExpiresAt: "" }, $set: { accountId: user._id } }
    );
    await events.insertOne({ _id: id("EVT"), type: "account.register", applicationIds: [applicationId], createdAt: new Date() });
    return publicAccount(user);
  }
  /**
   * Erases applicants whose final decision is older than the admin's
   * retention setting. Does nothing while the setting is off (the default).
   */
  async function runRetention(limit = 50) {
    const config = await settings.findOne({ _id: "program" }, { projection: { retentionDays: 1 } });
    const days = typeof config?.retentionDays === "number" ? config.retentionDays : null;
    if (!days) return 0;
    const system = { id: "retention-policy", role: "company", staffRole: "admin", name: "Retention policy", email: "", applicationId: null, sessionVersion: 1 } as Principal;
    let erased = 0;
    for (const applicationId of await expiredApplicationIds(applications as any, days, Date.now(), limit)) {
      try {
        const { notes } = await erasePerson(applicationId, system, { reason: "retention", days });
        if (notes.length) logger?.warn("Someone the retention policy erased is still in another service", { applicationId, notes });
        erased++;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error; // e.g. it changed since the query; try again next run
      }
    }
    if (erased) { invalidatePublicData(); communications.invalidateAnalytics(); }
    return erased;
  }
  /** Hourly interview reminders, review reminders, the Monday digest and handbook invitations (all via the outbox). */
  async function remind(now = new Date()) {
    const sent = await runReminders({ collection, outbox, transact, now });
    return { ...sent, handbooks: await handbooks.sweepInvites({ now }) };
  }
  /** Sends queued emails through the hooks; a hook that throws is retried later. */
  async function processOutbox(limit = 20) {
    return outbox.process(row => withRecipient(row, async () => {
      const { to = "", name = "", programName = "", applicationId = "" } = row.payload;
      if (row.type === "applicationConfirmation") {
        if (!activeHooks?.sendApplicationConfirmation) throw new Error("No email sender is configured.");
        const application=await applications.findOne({_id:applicationId});
        await activeHooks.sendApplicationConfirmation(to, name, programName, applicationId, String(application?.duration||"As described in the program"));
      } else if (row.type === "magicLink") {
        if (!activeHooks?.sendMagicLink) throw new Error("No email sender is configured.");
        const application = await applications.findOne({ _id: applicationId });
        if (!application || !["Selected", "Joined"].includes(String(application.status))) return { suppressed: true };
        await activeHooks.sendMagicLink(to, name, applicationId);
      } else if (row.type === "interview" || row.type === "interviewReminder") {
        const p = row.payload;
        const current = await collection("interviews").findOne({ _id: p.interviewId });
        // A newer schedule/cancellation supersedes pending deliveries, including retries.
        if (!isCurrentInterviewEmail(current, p, row.type === "interviewReminder")) return { suppressed: true };
        const application = await applications.findOne({ _id: p.applicationId });
        if (!application) return { suppressed: true };
        const hook = row.type === "interviewReminder" ? activeHooks?.sendInterviewReminder : p.status === "Cancelled" ? activeHooks?.sendInterviewCancelled : activeHooks?.sendInterviewScheduled;
        if (!hook) throw new Error("No interview email sender is configured.");
        await hook({ to: str(application.email), name: str(application.name), programName: str(application.program), scheduledAt: p.scheduledAt!, meetingUrl: p.meetingUrl!, interviewId: p.interviewId, sequence: Number(p.sequence || 0), cancelReason: p.cancelReason });
      } else if (row.type === "taskReminder" && row.payload.mode === "deadlines") {
        const notice = await deadlineEmail(collection, applicationId, row.payload);
        if (!notice) return { suppressed: true };
        if (!activeHooks?.sendNotice) throw new Error("No task reminder email sender is configured.");
        await activeHooks.sendNotice(notice);
      } else if (row.type === "taskAssigned" || row.type === "taskReminder") {
        const task = await collection("tasks").findOne({ _id: row.payload.taskId, applicationId });
        if (!task) return { suppressed: true };
        const [project, recipient] = await Promise.all([
          collection("projects").findOne({ _id: task.projectId, team: applicationId }, { projection: { name: 1 } }),
          applications.findOne({ _id: applicationId }, { projection: { name: 1, email: 1 } }),
        ]);
        if (!project || !recipient) return { suppressed: true };
        let nextStep = "";
        const reminder = row.type === "taskReminder";
        if (reminder) {
          if (row.payload.mode === "automatic" && (task.status !== "Todo" || task.reminderVersion !== row.payload.version || !task.reminderAfterDays)) return { suppressed: true };
          const steps: Record<string, string> = isProjectWork(task) ? {
            Todo: "When it's finished, open it and choose Submit project.",
            "Changes requested": "Read the feedback, make the changes and submit it again.",
          } : {
            Todo: "Open the project and click Start task to begin.",
            "In progress": "Continue your task and submit your work when it is ready.",
            "Changes requested": "Review the feedback, revise your work, and resubmit it.",
          };
          nextStep = steps[task.status];
          if (!nextStep || !await collection("interns").findOne({ applicationId, status: "Active" }, { projection: { _id: 1 } })) return { suppressed: true };
        }
        if (!activeHooks?.sendNotice) throw new Error("No task assignment email sender is configured.");
        if (isProjectWork(task)) {
          await activeHooks.sendNotice({
            to: recipient.email, subject: `Project reminder: ${String(project.name).replace(/[\r\n]+/g, " ")}`,
            intro: `Hi ${recipient.name},\n\nYour project ${project.name} is waiting for your work. ${nextStep}`,
            items: [`Due date: ${task.dueOn}`, `Required for internship completion: ${task.required ? "Yes" : "No"}`],
            ctaLabel: "Open project", ctaPath: `/intern/portal/projects/${encodeURIComponent(task.projectId)}`,
          });
          return;
        }
        await activeHooks.sendNotice({
          to: recipient.email,
          subject: `${reminder ? "Task reminder" : "New task assigned"}: ${String(task.title).replace(/[\r\n]+/g, " ")}`,
          intro: `Hi ${recipient.name},\n\n${reminder ? `Your task on ${project.name} is pending. ${nextStep}` : `You have a new task on ${project.name}.`}`,
          items: [`Task: ${task.title}`, `Instructions: ${task.description}`, `Due date: ${task.dueOn}`, `Required for internship completion: ${task.required ? "Yes" : "No"}`,
            ...(Array.isArray(task.links) ? task.links : []).filter((link: any) => link?.visibleToInterns !== false && /^https?:\/\//.test(str(link?.url))).map((link: any) => `${str(link.label).replace(/[\r\n]+/g, " ")}: ${str(link.url)}`)],
          ctaLabel: "Open project",
          ctaPath: `/intern/portal/projects/${encodeURIComponent(task.projectId)}`,
        });
      } else if (row.type === "workReviewed") {
        const notice = await reviewEmail(collection, applicationId, str(row.payload.submissionId));
        if (!notice) return { suppressed: true };
        if (!activeHooks?.sendNotice) throw new Error("No review email sender is configured.");
        await activeHooks.sendNotice(notice);
      } else if (row.type === "notice") {
        if (!activeHooks?.sendNotice) throw new Error("No email sender is configured.");
        const p = row.payload;
        await activeHooks.sendNotice({ to: p.to || "", subject: p.subject || "", intro: p.intro || "", items: (p.items || "").split("\n").filter(Boolean), ctaLabel: p.ctaLabel || "", ctaPath: p.ctaPath || "/" });
      } else if (row.type === "standupInvite") {
        if (!activeHooks?.sendNotice) throw new Error("No email sender is configured.");
        // A later change to the standup or the team replaces an invite that hasn't gone yet.
        const invite = await attendance.inviteEmail(row.payload, `${internshipEnv("INTERNSHIP_SITE_ORIGIN", "INTERN_SITE_ORIGIN") || "http://localhost:3000"}/intern/portal/attendance`);
        if (!invite) return { suppressed: true };
        await activeHooks.sendNotice(invite);
      } else if (row.type === "staffInvite") {
        if (!activeHooks?.sendNotice || !activeHooks.staffInvitePath) throw new Error("No email sender is configured.");
        // The link is made now and never stored. Accepted, disabled or sent again since: nothing to send.
        const invited = await staffManagement.invitation(str(row.payload.accountId), str(row.payload.inviteId));
        if (!invited) return { suppressed: true };
        await activeHooks.sendNotice({ ...invited.notice, ctaPath: await activeHooks.staffInvitePath(invited.notice.to, invited.accountId, invited.version, invited.seconds) });
      } else if (row.type === "customEmail") {
        const campaignId = str(row.payload.campaignId), to = emailOf(row.payload.to);
        const campaigns = collection("custom_email_campaigns");
        const campaign = await campaigns.findOne({ _id: campaignId });
        if (!campaign) return { suppressed: true };
        const markRecipient = async (status: "sent" | "failed" | "skipped") => {
          await campaigns.updateOne(
            { _id: campaignId },
            { $set: { "recipients.$[recipient].status": status } },
            { arrayFilters: [{ "recipient.email": to }] },
          );
          const latest = await campaigns.findOne({ _id: campaignId }, { projection: { recipients: 1 } });
          if (Array.isArray(latest?.recipients) && latest.recipients.every((recipient: any) => recipient.status !== "queued")) {
            // Keep recipient delivery status briefly for the dashboard, then let the campaign TTL remove it.
            await campaigns.updateOne(
              { _id: campaignId },
              { $unset: { body: "", format: "" }, $set: { expiresAt: new Date(Date.now() + 45 * 24 * 60 * 60 * 1000) } },
            );
          }
        };
        try {
          // A finished campaign no longer keeps its format and text, so an invite is known by its invite ID.
          if (campaign.format === "invite" || str(row.payload.inviteId)) {
            if (!activeHooks?.sendApplicationInvite) throw new PermanentOutboxError("No invite email sender is configured.");
            // Each attempt gets a fresh link; null means the invite was revoked or used, expired, or they already applied.
            const issued = await invites.issueToken(str(row.payload.inviteId));
            if (!issued) {
              await markRecipient("skipped");
              return { suppressed: true };
            }
            await activeHooks.sendApplicationInvite({ to, name: issued.name, token: issued.token, expiresAt: issued.expiresAt.toISOString(), programId: issued.programId, programName: issued.programName });
            await markRecipient("sent");
            return;
          }
          if (!activeHooks?.sendCustomEmail) throw new PermanentOutboxError("No custom email sender is configured.");
          const format = campaign.format === "html" ? "html" : "text";
          const body = str(campaign.body);
          // Never send a blank email: a finished campaign's text is removed after it's sent.
          if (!body) throw new PermanentOutboxError("This custom email’s text is no longer kept. Send it again from Custom email.");
          await activeHooks.sendCustomEmail({
            to,
            subject: str(campaign.subject),
            body: format === "html" ? renderCustomEmailGreeting(body, name) : body,
            format,
          });
          await markRecipient("sent");
        } catch (error) {
          if (error instanceof PermanentOutboxError || row.attempts >= OUTBOX_MAX_ATTEMPTS) await markRecipient("failed");
          throw error;
        }
      } else if (row.type === "applicantStatus") {
        return deliverApplicantStatus(String(row.payload.applicationId), row.payload.status as ApplicantStatusNotice["status"], row.payload.certificateNumber || undefined, row.payload.offerSnapshot, row.payload.force === "1", row.payload);
      } else throw new Error(`Unknown outbox type ${String(row.type)}`);
    }), limit, (row, outcome, error) => emailLog.recordOutbox(row, outcome, error));
  }
  /**
   * The application to sign someone in with when only their email is known: the one furthest along
   * (Joined, then Selected), newest first. One person can have an application for each role.
   */
  async function findApplicationByEmail(email: string): Promise<Row | null> {
    const rows = await applications.find({ email: emailOf(email) }, { projection: { _id: 1, status: 1, appliedOn: 1, email: 1, name: 1 } }).limit(50).toArray();
    const rank = (row: Row) => row.status === "Joined" ? 0 : row.status === "Selected" ? 1 : 2;
    return rows.sort((a, b) => rank(a) - rank(b) || String(b.appliedOn || "").localeCompare(String(a.appliedOn || "")))[0] || null;
  }
  async function findUserByEmail(email: string): Promise<Row | null> {
    return users.findOne({ email: emailOf(email), disabled: { $ne: true } });
  }
  // Staff accounts guard both dashboards, so they need longer passwords than interns.
  const minimumPassword = (role: unknown) => role === "company" ? 12 : 8;
  const versionFilter = (version: number) => version === 1 ? { $or: [{ sessionVersion: 1 }, { sessionVersion: { $exists: false } }] } : { sessionVersion: version };
  async function savePassword(user: Row, passwordHash: string, version: number, type: string) {
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        // The version claim and credential write commit together. Concurrent
        // resets cannot reuse a link or issue sessions against the old password.
        const claimed = await users.updateOne(
          { _id: user._id, disabled: { $ne: true }, ...versionFilter(version) },
          // Setting a password is how an invited staff member accepts.
          { $set: { sessionVersion: version + 1 }, $unset: { invite: "" } },
          { session }
        );
        if (!claimed.modifiedCount) throw new DomainError("UNAUTHENTICATED", "Your account changed or this password reset link has already been used. Request a new link or sign in again.");
        await credentials.updateOne(
          { userId: user._id },
          { $set: { userId: user._id, passwordHash, updatedAt: new Date() } },
          { upsert: true, session }
        );
        await events.insertOne({ _id: id("EVT"), type, applicationIds: user.applicationId ? [user.applicationId] : [], createdAt: new Date() }, { session });
        if (user.role === "company") await events.insertOne({ _id: id("EVT"), type: "staff.changed", staffAccountIds: [user._id], createdAt: new Date() }, { session });
      });
    } finally { await session.endSession(); }
    return { id: user._id };
  }
  async function selfResetPassword(userId: string, newPassword: string, expectedVersion?: number): Promise<{ id: string }> {
    const password = str(newPassword);
    const user = await users.findOne({ _id: userId, disabled: { $ne: true } });
    if (!user) throw new DomainError("NOT_FOUND", "Account not found.");
    const version = user.sessionVersion ?? 1;
    if (expectedVersion !== undefined && expectedVersion !== version) throw new DomainError("UNAUTHENTICATED", "This password reset link has already been used or has expired. Request a new one.");
    const minimum = minimumPassword(user.role);
    if (password.length < minimum || password.length > 256) {
      throw new DomainError("INVALID_REQUEST", `Password must be at least ${minimum} characters.`);
    }
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    return savePassword(user, passwordHash, version, "account.selfResetPassword");
  }
  async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<{ id: string }> {
    const nextPassword = str(newPassword);
    const user = await users.findOne({ _id: userId, disabled: { $ne: true } });
    if (!user) throw new DomainError("NOT_FOUND", "Account not found.");
    const minimum = minimumPassword(user.role);
    if (nextPassword.length < minimum || nextPassword.length > 256) {
      throw new DomainError("INVALID_REQUEST", `New password must be at least ${minimum} characters.`);
    }
    const cred = await credentials.findOne({ userId });
    if (cred) {
      const valid = await Bun.password.verify(str(currentPassword), cred.passwordHash);
      if (!valid) throw new DomainError("UNAUTHENTICATED", "Your current password is incorrect.");
    }
    const passwordHash = await Bun.password.hash(nextPassword, { algorithm: "argon2id" });
    return savePassword(user, passwordHash, user.sessionVersion ?? 1, "account.passwordChanged");
  }
  return { recordEmail: (entry: Parameters<typeof emailLog.recordDirect>[0]) => emailLog.recordDirect(entry), resolveAgentKey: agentKeys.resolve, agentApi, runProjectLibrary: () => assignments.maintain(), runProjectAutomation: () => automation.tick(), runProjectRequests: () => projectRequests.maintain(), assistant, runAssistant: () => assistant.maintain(), staffAssistant, staffChanges, staffSessionKeys, readAutomatedEmailTemplate: templates.readAutomated, aiReviews, assignmentAi, db, client, prefix, initialize, login, account, createTestStaff, bootstrapFirstAdmin: staffManagement.bootstrapFirstAdmin, execute, publicData, anonymousData, collection, invalidateAnalytics: communications.invalidateAnalytics, invalidatePublicData, roleCatalog: internshipRoles.catalog, runTrackWindows: (at?: number) => internshipRoles.tickWindows(at), rolePreview: internshipRoles.preview, configureMedia: media.configure, mediaIngest: media.ingest, mediaRead: media.read, mediaPurgePending: media.purgePending, resolveRole: staffManagement.resolveRole, setHooks, processOutbox, runGithubAccess: githubAccess.reconcile, githubAccessEnabled: githubAccess.enabled, runQuidloSync: quidloInvites.reconcile, quidloEnabled: quidloInvites.enabled, runSlackSync: () => slackAccess.reconcile(), slackEnabled: slackAccess.enabled, ingestSlackEvent: slackAccess.ingest, slackSigningSecret: slackConfig?.signingSecret ?? null, slackTeamId: slackConfig?.teamId ?? null,ingestZoomEvent: attendance.ingest, zoomWebhookSecret: zoomSetup.client ? zoomSetup.webhookSecret : null, runAttendanceSync: attendance.syncAll, runAttendanceTick: (at?: Date) => attendance.tick(at), zoomEnabled: attendance.enabled, runRetention, runReminders: remind, runWarnings: async (at?: Date) => ({ ...await warnings.run(at), headsUp: await warnings.remind(at) }), activity: activity.live, runActivityRetention: activity.runRetention, closeStaleActivitySessions: activity.closeStaleSessions, autoProvisionAccount, findApplicationByEmail, findUserByEmail, selfResetPassword, changePassword };
}
