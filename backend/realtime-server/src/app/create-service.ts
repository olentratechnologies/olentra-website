import { APPLICATIONS_PATH, createApplicationRoutes } from "../interfaces/http/applications.routes";
import { INVITE_CHECK_PATH, createInviteRoutes } from "../interfaces/http/invites.routes";
import { PUBLIC_ASSIGNMENT_PATHS, createPublicAssignmentRoutes } from "../interfaces/http/public-assignments.routes";
import { PUBLIC_ASSIGNMENT_PUBLIC_METHODS } from "../modules/public-assignments/public-assignments";
import { ZOOM_WEBHOOK_PATH, createZoomWebhookRoutes } from "../interfaces/http/zoom-webhook.routes";
import { SLACK_EVENTS_PATH, createSlackEventRoutes } from "../interfaces/http/slack-events.routes";
import { inviteUrl } from "../modules/invites/applicant-invites";
import { applicationInviteSubject, renderApplicationInviteEmail } from "../modules/email-templates/application-invite-email.mjs";
import type { Server, ServerWebSocket } from "bun";
import { DomainError } from "../shared/errors";
import type { createInternshipDomain } from "./command-dispatcher";
import { backgroundJobsEnabled, internshipEnv, siteOriginProblem } from "../config/env";
import { createInternshipMailer } from "../infrastructure/email/mailer";
import { can, isAdmin } from "../modules/access/policy";
import { logger } from "../infrastructure/observability/logger";
import { createOciStore } from "../infrastructure/files/oci.store";
import { createFileScanner, fileScanMode } from "../infrastructure/files/clamav";
import { createDirectUploads, uploadTopic, type DirectUploads } from "../modules/files/direct-uploads";
import { createGridFsStore } from "../infrastructure/files/gridfs.store";
import { createInternshipContainer } from "./container";
import { createCorsHeaders, errorResult, sendJson as sendJsonResponse, statusFor } from "../interfaces/http/router";
import { CORS_HEADERS, CORS_METHODS, createOriginGuard, requestId } from "../interfaces/http/middleware";
import { createAuthRoutes, AUTH_PATHS } from "../interfaces/http/auth.routes";
import { clientAddress, mongoAttemptStore } from "../modules/auth/login-throttle";
import { PermanentOutboxError, runLeasedJob as runLeasedJobAlways } from "../modules/outbox/outbox";
import { SITE_FEATURES_PATH, canControlWebsite, createSiteFeatureStore } from "../modules/site-features/site-features";
import { createSigninEmailTemplateSettings } from "../modules/email-templates/signin-template-settings";
import { bearerToken } from "../interfaces/http/middleware";
import { removeOrphanedUploads } from "../modules/files/cleanup";
import { createGroq } from "../modules/ai-review/groq";
import { analyzeResume } from "../modules/ai-review/review";
import { analyzeSubmission } from "../modules/ai-review/assignment-review";
import { Readable } from "node:stream";
import { createRateLimiter, type RateLimiter } from "../modules/auth/rate-limit";
import { createFilesRoutes, isFileDownloadPath, isFileUploadPath } from "../interfaces/http/files.routes";
import { createResumeGrants, RESUME_GRANT_PATH } from "../modules/files/resume-grant";
import { healthResponse as internshipHealthResponse } from "../interfaces/http/health.routes";
import { healthResponse as presenceHealthResponse } from "../interfaces/http/presence-health.route";
import { statsResponse as presenceStatsResponse } from "../interfaces/http/presence-stats.route";
import { createPresenceWebSocketHandlers } from "../interfaces/websocket/presence-connection.adapter";
import { parseConnectionQuery } from "../interfaces/websocket/presence-protocol";
import { PRESENCE_TOPIC, type PresenceSocketData } from "../interfaces/websocket/presence-topics";
import { clearSubscriptions, subscribeForPrincipal } from "../interfaces/websocket/router";
import { StaffSocketRegistry } from "../interfaces/websocket/session";
import { isPresenceFrame, parseInternRpcFrame, readyMessage, rpcErrorResponse, rpcResponse, type InternSocketData } from "../interfaces/websocket/protocol";
import { INTERN_TOPICS } from "../interfaces/websocket/topics";
import { createPresenceTracker } from "../modules/presence/presence-tracker";
import { affectsInsights, createPublicInsights, throttle } from "../modules/insights/insights.service";
import { createMediaStore } from "../infrastructure/files/media-store";
import { MEDIA_READ_PATTERN, MEDIA_UPLOAD_PATH, createMediaRoutes } from "../interfaces/http/media.routes";
import { MAX_AGENT_BODY_BYTES, createAgentRoutes } from "../interfaces/http/agent.routes";
import { createStaffRoutes, type StaffRoutes } from "../interfaces/http/staff.routes";
import { createStaffKeys } from "../modules/staff-access/staff-keys";
import { STAFF_API_LIMITS, createStaffApi } from "../modules/staff-access/staff-api";

type Domain = ReturnType<typeof createInternshipDomain>;
/** Portal actions that record an intern's agreement to offer terms; their receipts note the connection's IP address and browser. */
const SIGNING_METHODS = new Set(["offer.accept", "offer.revision.accept", "offer.confirmPolicy"]);
type RealtimeSocketData = PresenceSocketData | InternSocketData;

type InternshipRuntime = {
  auth: ReturnType<typeof createInternshipContainer>["auth"];
  domain: Domain;
  authRoutes: ReturnType<typeof createAuthRoutes>;
  zoomRoutes: ReturnType<typeof createZoomWebhookRoutes>;
  slackRoutes: ReturnType<typeof createSlackEventRoutes>;
  fileRoutes: ReturnType<typeof createFilesRoutes>;
  applicationRoutes: ReturnType<typeof createApplicationRoutes>;
  inviteRoutes: ReturnType<typeof createInviteRoutes>;
  publicAssignmentRoutes: ReturnType<typeof createPublicAssignmentRoutes>;
  mediaRoutes: ReturnType<typeof createMediaRoutes>;
  agentRoutes: ReturnType<typeof createAgentRoutes>;
  /** Null unless the staff API's own port is set. */
  staffRoutes: StaffRoutes | null;
  directUploads?: DirectUploads;
  limiter: RateLimiter;
  siteFeatures: ReturnType<typeof createSiteFeatureStore>;
  signinEmailTemplates: ReturnType<typeof createSigninEmailTemplateSettings>;
  staffSockets: StaffSocketRegistry;
  insights: ReturnType<typeof createPublicInsights>;
  insightsViewers: () => number;
  broadcastInsights: () => void;
  broadcastViewers: () => void;
  close: () => Promise<void>;
};

type RealtimeServerOptions = {
  port?: number;
  hostname?: string;
  allowedOrigins?: string[];
  presenceBroadcastIntervalMs?: number;
  presenceLog?: boolean;
  /** Loopback-only port for the AI agent API; omitted or null keeps it off. */
  agentApiPort?: number | null;
  /** Loopback-only port for the staff API (docs/admin-mcp-server.md); omitted or null keeps it off. */
  staffApiPort?: number | null;
};

type InternshipAttachOptions = {
  domain: Domain;
  secret: string;
  mailer?: ReturnType<typeof createInternshipMailer>;
  siteOrigin?: string;
};

const unavailable = (origin: string | null, sendJson: (body: unknown, origin: string | null, status?: number) => Response) =>
  sendJson({ ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "The internship service is temporarily unavailable. Please retry." } }, origin, 503);

/** At most 20 certificate checks per connection per minute. */
const VERIFY_LIMIT = 20, VERIFY_WINDOW_MS = 60_000;
/** Commands whose payload may exceed 64 KB (long project plans, role content). Frames are capped at 768 KB. */
const LARGE_FRAME_METHODS = new Set(["project.plan.save", "project.create", "program.saveDraft", "program.create", "library.save", "library.approve"]);
export const ROLE_CATALOG_PATH = "/intern/public/catalog";
export const ROLE_PREVIEW_PATH = "/intern/public/catalog/preview";

export function allowVerify(socket: { data: { verifyWindow?: { start: number; count: number } } }, now = Date.now()) {
  const window = socket.data.verifyWindow;
  if (!window || now - window.start >= VERIFY_WINDOW_MS) { socket.data.verifyWindow = { start: now, count: 1 }; return true; }
  window.count++;
  return window.count <= VERIFY_LIMIT;
}

/**
 * The LinkedIn post suggested in the "offer accepted" email. Role-neutral, so the same text suits
 * engineering, business, creative and marketing interns.
 */
export function offerAcceptedShareText(programName: string) {
  return `I'm thrilled to share that I have been accepted into the Olentra Internship Program (${programName})! 🚀 Looking forward to learning, contributing and growing with Olentra Technologies.\n\n#OlentraInternship #Internship #NewBeginnings`;
}

/** Unified Bun composition root for presence and internship real-time modules. */
export function createRealtimeServer(options: RealtimeServerOptions = {}) {
  const allowedOrigins = options.allowedOrigins ?? [];
  const internshipAllowed = createOriginGuard(allowedOrigins);
  const presenceAllowed = (origin: string | null) => !origin || allowedOrigins.length === 0 || allowedOrigins.includes("*") || allowedOrigins.some(value => value.toLowerCase() === origin.toLowerCase());
  const presenceCors = (origin: string | null) => !origin
    ? { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" }
    : { "Access-Control-Allow-Origin": presenceAllowed(origin) ? origin : "*", "Cache-Control": "no-store" };
  const presence = createPresenceTracker({
    broadcastIntervalMs: options.presenceBroadcastIntervalMs,
    broadcast: payload => publishPresence(payload),
  });
  let server: Server<RealtimeSocketData>;
  let runtime: InternshipRuntime | null = null;
  let stopped = false;

  function publishPresence(payload: string) {
    return server ? server.publish(PRESENCE_TOPIC, payload, false) : 0;
  }

  const presenceHandlers = createPresenceWebSocketHandlers({
    presence,
    publish: payload => { publishPresence(payload); },
    log: options.presenceLog === true,
  });

  const withCors = (origin: string | null, extra: Record<string, string> = {}) => createCorsHeaders(origin, internshipAllowed, extra);
  const sendJson = (body: unknown, origin: string | null, status = 200, extra: Record<string, string> = {}) => sendJsonResponse(body, origin, internshipAllowed, status, extra);

  function presenceFetch(request: Request, instance: Server<RealtimeSocketData> | Server<PresenceSocketData>) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    const cors = presenceCors(origin);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" } });
    if (url.pathname === "/health") return presenceHealthResponse(presence, cors);
    if (url.pathname === "/stats") return presenceStatsResponse(presence, cors);
    if (url.pathname !== "/ws" && url.pathname !== "/") return new Response("Not Found", { status: 404 });
    if (!presenceAllowed(origin)) return new Response("Origin not allowed", { status: 403 });
    const query = parseConnectionQuery(url);
    if ("error" in query) return new Response(query.error, { status: 400 });
    const socketServer = instance as unknown as Server<RealtimeSocketData>;
    if (socketServer.upgrade(request, { data: { kind: "presence", connectionId: crypto.randomUUID(), ...query } })) return;
    return new Response("WebSocket upgrade failed", { status: 400 });
  }

  async function attachInternship({ domain, secret, mailer = createInternshipMailer(undefined, undefined, id => domain.readAutomatedEmailTemplate(id)), siteOrigin = internshipEnv("INTERNSHIP_SITE_ORIGIN", "INTERN_SITE_ORIGIN") || "http://localhost:3000" }: InternshipAttachOptions) {
    if (stopped) throw new Error("Realtime server is stopped.");
    if (runtime) await runtime.close();
    const container = createInternshipContainer({ domain, secret, mailer, siteOrigin });
    const auth = container.auth;
    /** Custom email deliveries: a missing or switched-off sender is permanent, anything else is retried. */
    const throwUndelivered = (result: { ok: boolean; error?: string }, fallback: string) => {
      if (result.ok) return;
      const message = result.error || fallback;
      if (/not configured|failed \(503\)/i.test(message)) throw new PermanentOutboxError(message);
      throw new Error(message);
    };
    domain.setHooks({
      // These two are sent by the email outbox, which retries when they throw.
      async sendApplicationConfirmation(to, name, programName, applicationId, duration) {
        const result = await mailer.sendApplicationConfirmation({ to, name, programName, applicationId, schedule:{durationLabel:duration} });
        if (!result.ok) throw new Error(result.error || "Application confirmation was not delivered.");
      },
      async portalSignInLink(email, applicationId) {
        const token = await auth.generateMagicLinkToken(email, applicationId, 15 * 60);
        return `${siteOrigin}/intern/verify?token=${token}`;
      },
      async staffInvitePath(email, userId, version, seconds) {
        return `/intern/reset-password?invite=1&token=${await auth.generatePasswordResetToken(email, userId, version, seconds)}`;
      },
      async sendMagicLink(to, name, applicationId) {
        const token = await auth.generateMagicLinkToken(to, applicationId);
        const { variantId: templateVariant } = await signinEmailTemplates.read();
        const result = await mailer.sendMagicLink({ to, name, magicLinkUrl: `${siteOrigin}/intern/verify?token=${token}`, templateVariant });
        if (!result.ok) throw new Error(result.error || "Sign-in link was not delivered.");
      },
      async sendApplicantStatus(notice) {
        const certificateVerifyUrl = notice.certificateNumber
          ? `${siteOrigin}/certificates/verify/${encodeURIComponent(notice.certificateNumber)}`
          : undefined;
        let linkedinShareUrl = certificateVerifyUrl
          ? `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(certificateVerifyUrl)}`
          : undefined;
        let portalUrl = `${siteOrigin}/intern/portal${notice.status.startsWith("offer-revi")?"/application#schedule-revision":""}`;
        if (notice.status === "offer-manual-reminder" || notice.status === "offer-extended") portalUrl = `${siteOrigin}/intern/portal/application`;
        if (notice.status === "onboarding-reminder" || notice.status === "offer-terms-confirmed") portalUrl = `${siteOrigin}/intern/portal/onboarding`;
        // A public assignment's personal link (a new token for every email; the page sends it back in a POST body).
        if (notice.status.startsWith("public-assignment-")) portalUrl = notice.assignmentToken ? `${siteOrigin}/careers/intern/assignment?token=${encodeURIComponent(notice.assignmentToken)}` : `${siteOrigin}/careers/intern`;
        if (notice.status.startsWith("handbook-")) portalUrl = `${siteOrigin}/intern/portal/handbook`;
        // Where the coming dates are, and what moves them.
        if (notice.status.startsWith("warning-") || notice.status.startsWith("internship-")) portalUrl = `${siteOrigin}/intern/portal/performance`;
        if (notice.status === "project-assigned") portalUrl = notice.project ? `${siteOrigin}/intern/portal/projects/${encodeURIComponent(notice.project.id)}` : `${siteOrigin}/intern/portal/projects`;
        if (["selected", "direct-enrolled", "instant-offer"].includes(notice.status)) {
          // The application this notice is about, not just any application with this email.
          const app = notice.applicationId ? await domain.collection("applications").findOne({ _id: notice.applicationId }, { projection: { _id: 1, status: 1 } }) : await domain.findApplicationByEmail(notice.to);
          const appId = app ? String(app._id) : "";
          if (!app || !["Selected", "Joined"].includes(String(app.status))) return { suppressed: true };
          const token = appId ? await auth.generateMagicLinkToken(notice.to, appId) : "";
          portalUrl = token ? `${siteOrigin}/intern/verify?token=${token}` : `${siteOrigin}/intern/login?role=intern`;
        }
        if (notice.status === "offer-accepted") {
          linkedinShareUrl = `https://www.linkedin.com/feed/?shareActive=true&text=${encodeURIComponent(offerAcceptedShareText(notice.programName))}`;
        }
        const result = await mailer.sendApplicantStatus({
          ...notice,
          portalUrl,
          certificateVerifyUrl,
          linkedinShareUrl,
        });
        // Throwing lets the email outbox retry; direct callers already catch and log.
        if (!result.ok) throw new Error(result.error || "Applicant status email was not delivered.");
      },
      async sendInterviewScheduled(notice) {
        const result = await mailer.sendInterviewScheduled({ ...notice, portalUrl: `${siteOrigin}/intern/portal` });
        if (!result.ok) throw new Error(result.error || "Interview email was not delivered.");
      },
      async sendInterviewReminder(notice) {
        const result = await mailer.sendInterviewReminder({ ...notice, portalUrl: `${siteOrigin}/intern/portal` });
        if (!result.ok) throw new Error(result.error || "Interview reminder was not delivered.");
      },
      async sendNotice(notice) {
        const result = await mailer.sendNotice({ ...notice, ctaUrl: `${siteOrigin}${notice.ctaPath}` });
        if (!result.ok) throw new Error(result.error || "Reminder email was not delivered.");
      },
      async sendCustomEmail(notice) {
        throwUndelivered(await mailer.sendCustomEmail(notice), "Custom email was not delivered.");
      },
      async sendApplicationInvite({ to, name, token, expiresAt, programId = "", programName = "" }) {
        const body = renderApplicationInviteEmail({ name, inviteUrl: inviteUrl(token, siteOrigin, programId), expiresAt, programName });
        throwUndelivered(await mailer.sendCustomEmail({ to, subject: applicationInviteSubject(programName), body, format: "html" }), "Invite email was not delivered.");
      },
      async sendInterviewCancelled(notice) {
        const result = await mailer.sendInterviewCancelled({ ...notice, portalUrl: `${siteOrigin}/intern/portal` });
        if (!result.ok) throw new Error(result.error || "Interview cancellation email was not delivered.");
      },
    });
    await domain.initialize();
    await auth.initialize();
    const bucket = createGridFsStore(domain.db, domain.prefix + "uploads").bucket;
    const files = domain.collection("files");
    const directEnabled = process.env.INTERNSHIP_FILE_STORAGE === "oci";
    // Keep OCI reads and pending jobs available when rolling new uploads back to GridFS.
    const objectStore = directEnabled && process.env.OCI_STORAGE_BUCKET ? await createOciStore() : undefined;
    if (objectStore && fileScanMode(process.env.INTERNSHIP_FILE_SCAN_MODE) === "disabled") logger.warn("Uploaded files will not be scanned for malware", { scanMode: "disabled" });
    const directUploads = objectStore ? createDirectUploads({ files, store: objectStore, scan: createFileScanner(),
      notify: async (id, status) => {
        await domain.collection("events").insertOne({ _id: crypto.randomUUID(), type: "file.status", uploadId: id, status, public: false, applicationIds: [], createdAt: new Date() });
      },
    }) : undefined;
    await directUploads?.initialize();
    // Careers images live beside the other files and are served through this service.
    domain.configureMedia({ store: createMediaStore({ db: domain.db, bucketName: domain.prefix + "media_files", objectStore }), secret });
    const staffSockets = new StaffSocketRegistry();
    const openChanges = () => domain.collection("events").watch([{ $match: { operationType: "insert" } }], { maxAwaitTimeMS: 1000 });
    let changes = openChanges();
    let localStopped = false;
    const insights = createPublicInsights({ collection: domain.collection });
    const insightsViewers = () => server ? server.subscriberCount(INTERN_TOPICS.insights) : 0;
    // One aggregation per burst serves every open careers page; viewers never re-query.
    const broadcastInsights = throttle(() => {
      if (localStopped || !insightsViewers()) return;
      void insights.get()
        .then(data => { if (!localStopped) server?.publish(INTERN_TOPICS.insights, JSON.stringify({ type: "event", event: "intern.insights", data: { ...data, viewers: insightsViewers() } }), false); })
        .catch(error => logger.warn("Failed to publish internship insights", { error }));
    }, 2000);
    const broadcastViewers = throttle(() => {
      if (!localStopped) server?.publish(INTERN_TOPICS.insights, JSON.stringify({ type: "event", event: "intern.insights.viewers", viewers: insightsViewers() }), false);
    }, 1000);

    // Named "new application" alerts go only to staff who may read applications.
    const announceApplication = async (applicationId: string | undefined) => {
      if (!applicationId) return;
      try {
        const row = await domain.collection("applications").findOne({ _id: applicationId }, { projection: { name: 1, programId: 1, hasVideo: 1 } });
        if (!row) return;
        const frame = JSON.stringify({ type: "event", event: "intern.application_created", applicationId, name: String(row.name || ""), programId: String(row.programId || ""), hasVideo: row.hasVideo === true });
        for (const group of staffSockets.all()) for (const socket of group) {
          const principal = socket.data.principal;
          if (principal && (isAdmin(principal) || can(principal, "applications.read"))) socket.send(frame);
        }
      } catch (error) { logger.warn("Failed to announce new application", { error }); }
    };

    const publishChange = (change: any) => {
      if (change?.operationType !== "insert") return;
      const record = change.fullDocument;
      if (record.type === "file.status") {
        server?.publish(uploadTopic(record.uploadId), JSON.stringify({ type: "event", event: "intern.file_status", data: { id: record.uploadId, status: record.status } }), false);
        return;
      }
      if (["application.created", "application.updated", "onboarding.save", "onboarding.submit", "onboarding.approve", "offer.decline", "offer.enrollDirect", "profile.update"].includes(record.type)) domain.invalidateAnalytics();
      if (record.public === true || record.type === "program.configure") (domain as any).invalidatePublicData?.();
      // Public events include program/track toggles, which change which tracks insights cover.
      if (affectsInsights(record.type) || record.public === true) { insights.invalidate(); broadcastInsights(); }
      const ids = new Set<string>([...(Array.isArray(record.applicationIds) ? record.applicationIds : []), record.applicationId].filter((value): value is string => typeof value === "string" && !!value));
      const event = JSON.stringify({ type: "event", event: "intern.changed" });
      server?.publish(INTERN_TOPICS.company, event, false);
      if (record.type === "application.created") void announceApplication([...ids][0]);
      // Only the person assigned hears about it, and never about their own assignment.
      if (record.type === "application.assigned" && typeof record.assigneeId === "string" && record.assigneeId !== record.assignedBy) {
        const frame = JSON.stringify({ type: "event", event: "intern.assigned", count: ids.size, applicationId: ids.size === 1 ? [...ids][0] : null });
        for (const socket of staffSockets.forAccount(record.assigneeId)) socket.send(frame);
      }
      if (record.type === "staff.changed") {
        for (const accountId of Array.isArray(record.staffAccountIds) ? record.staffAccountIds : []) {
          for (const socket of staffSockets.forAccount(accountId)) {
            socket.send(JSON.stringify({ type: "event", event: "intern.session_changed" }));
            socket.close(4003, "Staff access changed");
          }
        }
      } else if (record.type === "changed") {
        const applicationIds = [...ids];
        if (applicationIds.length) void (async () => {
          try {
            const rows = await domain.collection("applications").find({ _id: { $in: applicationIds } }, { projection: { status: 1 } }).toArray();
            if (rows.some(row => row.status === "Joined")) server?.publish(INTERN_TOPICS.internMessages, event, false);
            if (rows.some(row => row.status !== "Joined")) server?.publish(INTERN_TOPICS.applicantMessages, event, false);
          } catch {
            for (const group of staffSockets.all()) for (const socket of group) {
              const principal = socket.data.principal;
              if (!isAdmin(principal) && (can(principal, "messages.applicants") || can(principal, "messages.interns"))) socket.close(1011, "Live updates temporarily unavailable");
            }
          }
        })();
      } else if (/^(project|task|submission|intern|certificate|team|projectLibrary)\./.test(String(record.type))) {
        server?.publish(INTERN_TOPICS.work, event, false);
      } else {
        server?.publish(INTERN_TOPICS.applications, event, false);
      }
      for (const applicationId of ids) server?.publish(`intern:application:${applicationId}`, event, false);
      if (record.public === true) server?.publish(INTERN_TOPICS.public, event, false);
    };

    const firstChange = await changes.tryNext();
    if (firstChange) publishChange(firstChange);
    void (async () => {
      let delay = 1000;
      while (!localStopped && !stopped) {
        try {
          for await (const change of changes) publishChange(change);
          if (localStopped || stopped) break;
        } catch (error) {
          if (localStopped || stopped) break;
          logger.error("Reconnecting database change stream", { error });
        }
        while (!localStopped && !stopped) {
          await new Promise<void>(resolve => { const timer = setTimeout(resolve, delay); timer.unref?.(); });
          if (localStopped || stopped) break;
          try {
            changes = openChanges();
            const first = await changes.tryNext();
            if (first) publishChange(first);
            domain.invalidateAnalytics();
            (domain as any).invalidatePublicData?.();
            insights.invalidate(); broadcastInsights();
            server?.publish(INTERN_TOPICS.public, JSON.stringify({ type: "event", event: "intern.changed" }), false);
            delay = 1000;
            break;
          } catch { await changes.close().catch(() => {}); delay = Math.min(delay * 2, 10000); }
        }
      }
    })();

    const workspaceOrigin = (process.env.INTERNSHIP_WORKSPACE_ORIGIN || "http://localhost:3002").replace(/\/$/, "");
    const jobLeases = domain.collection("job_leases") as any;
    const originProblem = siteOriginProblem(siteOrigin);
    if (originProblem) logger.error(originProblem);
    // Development machines can share the production database; they must not run its background work.
    const runJobs = backgroundJobsEnabled();
    if (!runJobs) logger.warn("Background jobs are off on this machine (not production). Queued emails, reminders and GitHub invites are handled by the production server. Set REALTIME_BACKGROUND_JOBS=on to run them here.");
    const runLeasedJob: typeof runLeasedJobAlways = (...args) => runJobs ? runLeasedJobAlways(...args) : async () => {};
    const stopDirectWorker = directUploads ? runLeasedJob(jobLeases, "oci-upload-worker", 2000, () => directUploads.process(), error => logger.error("Upload worker failed", { error })) : async () => {};
    const stopDirectCleanup = directUploads ? runLeasedJob(jobLeases, "oci-upload-cleanup", 60_000, () => directUploads.cleanup(), error => logger.error("Upload cleanup failed", { error })) : async () => {};
    const stopUploadCleanup = runLeasedJob(jobLeases, "orphaned-upload-cleanup", 60 * 60_000, () => removeOrphanedUploads(files as any, bucket), error => logger.error("Orphaned upload cleanup failed", { error }));
    const stopRetention = runLeasedJob(jobLeases, "applicant-retention", 6 * 60 * 60_000, () => domain.runRetention(), error => logger.error("Applicant retention run failed", { error }));
    // Tells staff when a track opens on schedule or reaches its deadline (whether it is open is always worked out live).
    const stopTrackWindows = runLeasedJob(jobLeases, "track-windows", 60_000, () => domain.runTrackWindows(), error => logger.error("Track window check failed", { error }));
    const stopReminders = runLeasedJob(jobLeases, "reminders", 60 * 60_000, () => domain.runReminders(), error => logger.error("Reminder run failed", { error }));
    // Work standards: checked every 15 minutes, acts once per working day from 10:00 IST (off until an admin switches it on),
    // and tells interns from 16:00 IST what the next check would do.
    const stopWarnings = runLeasedJob(jobLeases, "intern-warnings", 15 * 60_000, () => domain.runWarnings(), error => logger.error("Intern warning check failed", { error }));
    // Intern portal activity: delete what is older than the retention period, and close sessions a stopped server left open.
    const stopActivityRetention = runLeasedJob(jobLeases, "activity-retention", 60 * 60_000, () => domain.runActivityRetention(), error => logger.error("Intern activity retention run failed", { error }));
    const stopActivitySessions = runLeasedJob(jobLeases, "activity-sessions", 2 * 60_000, () => domain.closeStaleActivitySessions(), error => logger.error("Closing stale intern portal sessions failed", { error }));
    // Presence timers run on every server: each one owns its own sockets.
    domain.activity.start();
    const stopOutbox = runLeasedJob(jobLeases, "email-outbox", 2000, () => domain.processOutbox(), error => logger.error("Email outbox run failed", { error }));
    if (!domain.githubAccessEnabled) logger.warn("Automatic GitHub repository access is off: GITHUB_APP_* settings are not set");
    const stopGithubAccess = domain.githubAccessEnabled ? runLeasedJob(jobLeases, "github-access", 2 * 60_000, () => domain.runGithubAccess(), error => logger.error("GitHub access run failed", { error })) : async () => {};
    // Quidlo: keeps invitation status current (invited → joined, removed inside Quidlo). Invites are only ever sent by an admin.
    if (!domain.quidloEnabled) logger.warn("Quidlo invites are off: QUIDLO_EMAIL and QUIDLO_PASSWORD are not set");
    // Zoom attendance: registers newly eligible interns for each active meeting series, hourly.
    if (!domain.zoomEnabled) logger.warn("Zoom attendance is off: ZOOM_ENABLED, ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET are not all set");
    const stopRegistrations = domain.zoomEnabled ? runLeasedJob(jobLeases, "zoom-registrations", 60 * 60_000, () => domain.runAttendanceSync(), error => logger.error("Zoom registration sync failed", { error })) : async () => {};
    // Zoom attendance, every minute: applies webhook events, creates the day's session (with its
    // expected attendees), recovers meetings whose end never arrived and runs the post-meeting syncs.
    // State lives in MongoDB (sessions carry nextSyncAt), so a restart loses nothing.
    const stopAttendanceTick = domain.zoomEnabled ? runLeasedJob(jobLeases, "zoom-attendance", 60_000, () => domain.runAttendanceTick(), error => logger.error("Zoom attendance run failed", { error })) : async () => {};
    const stopAttendance = async () => { await Promise.all([stopRegistrations(), stopAttendanceTick()]); };
    const stopQuidloSync = domain.quidloEnabled ? runLeasedJob(jobLeases, "quidlo-sync", 10 * 60_000, () => domain.runQuidloSync(), error => logger.error("Quidlo sync failed", { error })) : async () => {};
    // Slack, every two minutes: applies events Slack sent (new joiners, profile changes), re-reads the
    // member list every ten minutes, links interns to their Slack accounts by email, applies the access
    // rules, delivers messages and (only when switched on) emails the invite link.
    if (!domain.slackEnabled) logger.warn("Slack is off: SLACK_ENABLED, SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET are not all set");
    const stopSlackSync = domain.slackEnabled ? runLeasedJob(jobLeases, "slack-sync", 2 * 60_000, () => domain.runSlackSync(), error => logger.error("Slack sync failed", { error })) : async () => {};
    // AI resume review: off until GROQ_API_KEY is set; one resume at a time keeps within Groq's rate limits.
    const groqKey = process.env.GROQ_API_KEY?.trim();
    if (!groqKey) logger.warn("AI resume review is off: GROQ_API_KEY is not set");
    const groq = groqKey ? createGroq({ apiKey: groqKey, reviewModel: process.env.GROQ_REVIEW_MODEL?.trim() || undefined, fallbackModels: process.env.GROQ_FALLBACK_MODELS !== undefined ? process.env.GROQ_FALLBACK_MODELS.split(",").map(model => model.trim()).filter(Boolean) : undefined, visionModel: process.env.GROQ_VISION_MODEL?.trim() || undefined, reasoningEffort: ["low", "medium", "high"].includes(process.env.GROQ_REASONING_EFFORT?.trim() || "") ? process.env.GROQ_REASONING_EFFORT!.trim() as "low" | "medium" | "high" : undefined }) : null;
    const readResume = async (file: any) => {
      const stream = file.storage === "oci"
        ? objectStore && file.cleanKey ? await objectStore.download(file.cleanKey) : null
        : Readable.toWeb(bucket.openDownloadStream(file.gridId)) as ReadableStream;
      if (!stream) throw new Error("Object storage is unavailable.");
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      if (bytes.length > 6 * 1024 * 1024) throw new Error("The resume file is larger than allowed.");
      return bytes;
    };
    const stopAiReview = groq ? runLeasedJob(jobLeases, "ai-resume-review", 5000, () => domain.aiReviews.process({
      readFile: readResume,
      analyze: (file, applicant, progress) => analyzeResume(file, applicant, groq, progress),
      // Only the reason is logged, never resume content.
      onManual: (applicationId, reason) => logger.warn("AI resume review needs a person", { applicationId, reason }),
    }), error => logger.error("AI resume review run failed", { error })) : async () => {};
    // AI scoring of public-assignment hand-ins: reads the GitHub repo and live site, then scores with a
    // stronger model by default (code review). The code sample size fits Groq's per-request token limit.
    const assignmentGroq = groqKey ? createGroq({ apiKey: groqKey, reviewModel: process.env.GROQ_ASSIGNMENT_MODEL?.trim() || "openai/gpt-oss-120b", fallbackModels: (process.env.GROQ_ASSIGNMENT_FALLBACK_MODELS ?? "openai/gpt-oss-20b").split(",").map(model => model.trim()).filter(Boolean), reasoningEffort: "low", timeoutMs: 120_000 }) : null;
    const assignmentCodeBudget = Math.max(4_000, Math.min(200_000, Number(process.env.GROQ_ASSIGNMENT_CODE_CHARS) || 16_000));
    const stopAssignmentAi = assignmentGroq ? runLeasedJob(jobLeases, "ai-assignment-review", 5000, () => domain.assignmentAi.process({
      analyze: (context, progress) => analyzeSubmission(context, assignmentGroq, progress, { codeBudget: assignmentCodeBudget }),
      onManual: (instanceId, reason) => logger.warn("AI assignment review needs a person", { instanceId, reason }),
    }), error => logger.error("AI assignment review run failed", { error })) : async () => {};
    const limiter = createRateLimiter(mongoAttemptStore(domain.collection("rate_limits")));
    await domain.collection("rate_limits").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    const signinEmailTemplates = createSigninEmailTemplateSettings(domain.collection("email_template_settings"));
    const authRoutes = createAuthRoutes({ auth, domain, mailer, siteOrigin, workspaceOrigin, sendJson, limiter, signinEmailTemplates, onSignIn: (account, how) => domain.activity.recordSignIn(account, how) });
    const turnstileSecret = process.env.INTERNSHIP_TURNSTILE_SECRET_KEY;
    const resumeGrants = turnstileSecret ? createResumeGrants(secret, turnstileSecret) : undefined;
    const fileRoutes = createFilesRoutes({ auth, bucket, files, withCors, sendJson, limiter, resumeGrants, direct: directUploads, directEnabled, objectStore, people: { applications: domain.collection("applications"), interns: domain.collection("interns") } });
    const applicationRoutes = createApplicationRoutes({ execute: (method, params, actor, key) => domain.execute(method, params, actor, key), limiter, sendJson });
    const zoomRoutes = createZoomWebhookRoutes({ secret: domain.zoomWebhookSecret, ingest: event => domain.ingestZoomEvent(event), sendJson, logger });
    const slackRoutes = createSlackEventRoutes({ secret: domain.slackSigningSecret, teamId: domain.slackTeamId, ingest: delivery => domain.ingestSlackEvent(delivery), sendJson, logger });
    const mediaRoutes = createMediaRoutes({ verify: async token => (await auth.verify(token)).account, ingest: domain.mediaIngest, read: domain.mediaRead, sendJson, limiter });
    const inviteRoutes = createInviteRoutes({ execute: (method, params, actor) => domain.execute(method, params, actor), limiter, sendJson });
    const agentRoutes = createAgentRoutes({ resolveKey: bearer => domain.resolveAgentKey(bearer), api: domain.agentApi, limiter, logger });
    // The staff API is built only when its port is set, so a server without STAFF_API_PORT never reads the staff keys.
    const staffKeys = createStaffKeys(domain);
    // A key the staff assistant made for one answer, else a key an operator made.
    const resolveKey = async (bearer: string) => domain.staffSessionKeys.resolve(bearer) ?? staffKeys.resolve(bearer);
    const staffRoutes = options.staffApiPort ? createStaffRoutes({ resolveKey, api: createStaffApi({ account: domain.account, execute: domain.execute, collection: domain.collection, logger }), changes: { find: domain.staffChanges.find, prepare: domain.staffChanges.prepare }, port: options.staffApiPort, logger }) : null;
    // Project library: expire unreviewed projects and resume assignments a restart interrupted.
    const stopProjectLibrary = runLeasedJob(jobLeases, "project-library", 15_000, () => domain.runProjectLibrary(), error => logger.error("Project library upkeep failed", { error }));
    // Project automation: assign strong library matches to interns who need work (when an admin has
    // switched it on), and the daily staff summary after 10:00 IST.
    const stopProjectAutomation = runLeasedJob(jobLeases, "project-automation", 15 * 60_000, () => domain.runProjectAutomation(), error => logger.error("Project automation run failed", { error }));
    // Project requests: wake Paperclip for new requests, flag stalled ones, and (when switched on per
    // role) request projects for interns left without work.
    const stopProjectRequests = runLeasedJob(jobLeases, "project-requests", 15_000, () => domain.runProjectRequests(), error => logger.error("Project request upkeep failed", { error }));
    // Portal assistant: cards nobody approved within their time expire.
    const stopAssistant = runLeasedJob(jobLeases, "assistant", 60_000, () => domain.runAssistant(), error => logger.error("Portal assistant upkeep failed", { error }));
    const publicAssignmentRoutes = createPublicAssignmentRoutes({ execute: (method, params, actor, key) => domain.execute(method, params, actor, key ?? ""), limiter, sendJson });
    const siteFeatures = createSiteFeatureStore(domain.collection("site_features") as any);
    const nextRuntime: InternshipRuntime = {
      auth,
      domain,
      authRoutes,
      zoomRoutes,
      slackRoutes,
      fileRoutes,
      applicationRoutes,
      inviteRoutes,
      publicAssignmentRoutes,
      mediaRoutes,
      agentRoutes,
      staffRoutes,
      directUploads,
      limiter,
      siteFeatures,
      signinEmailTemplates,
      staffSockets,
      insights,
      insightsViewers,
      broadcastInsights,
      broadcastViewers,
      async close() {
        localStopped = true;
        // Each job finishes its run in progress (briefly) and hands its lease back, so the next process picks it up at once.
        domain.assistant.stopAll();
        domain.staffAssistant.stopAll();
        await Promise.all([stopProjectLibrary(), stopProjectAutomation(), stopProjectRequests(), stopAssistant(), stopDirectWorker(), stopDirectCleanup(), stopOutbox(), stopGithubAccess(), stopQuidloSync(), stopSlackSync(), stopAttendance(), stopAiReview(), stopAssignmentAi(), stopUploadCleanup(), stopRetention(), stopReminders(), stopWarnings(), stopTrackWindows(), stopActivityRetention(), stopActivitySessions()]);
        await domain.activity.stop().catch(error => logger.warn("Intern activity could not be saved on shutdown", { error }));
        broadcastInsights.cancel(); broadcastViewers.cancel();
        await changes.close().catch(() => {});
        if (runtime === nextRuntime) runtime = null;
      },
    };
    runtime = nextRuntime;
    logger.info("Internship modules attached to realtime server");
    return nextRuntime;
  }

  server = Bun.serve<RealtimeSocketData>({
    port: options.port ?? 3003,
    hostname: options.hostname ?? "127.0.0.1",
    idleTimeout: 30,
    async fetch(request, instance) {
      const url = new URL(request.url);
      const origin = request.headers.get("origin");
      if (url.pathname === "/health" || url.pathname === "/stats" || url.pathname === "/ws" || url.pathname === "/") return presenceFetch(request, instance);
      if (!internshipAllowed(origin)) return sendJson({ ok: false, error: { code: "FORBIDDEN", message: "Origin not allowed." } }, null, 403);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: withCors(origin, { "Access-Control-Allow-Methods": CORS_METHODS, "Access-Control-Allow-Headers": CORS_HEADERS }) });
      try {
        if (url.pathname === "/intern/health") return runtime ? sendJson(internshipHealthResponse(), origin) : unavailable(origin, sendJson);
        if (url.pathname === "/ws/intern") {
          if (!runtime) return unavailable(origin, sendJson);
          if (instance.upgrade(request, { data: { kind: "intern", id: crypto.randomUUID(), token: null, principal: null, address: clientAddress(request, instance.requestIP(request)?.address, /^(true|1)$/i.test(process.env.REALTIME_TRUST_PROXY || "")), userAgent: (request.headers.get("user-agent") || "").slice(0, 500) } })) return;
          return sendJson({ ok: false, error: { code: "BAD_UPGRADE", message: "WebSocket upgrade failed." } }, origin, 400);
        }
        if (!runtime) return unavailable(origin, sendJson);
        // Await route adapters inside this boundary so rejected asynchronous
        // DomainError/MongoDB operations are converted to the API contract
        // rather than escaping Bun as a raw 500 error page.
        if (url.pathname === AUTH_PATHS.login && request.method === "POST") return await runtime.authRoutes.login(request, origin, instance.requestIP(request)?.address);
        if (url.pathname === AUTH_PATHS.magicLink && request.method === "POST") return await runtime.authRoutes.magicLink(request, origin, instance.requestIP(request)?.address);
        if (url.pathname === AUTH_PATHS.verifyMagicLink && request.method === "POST") return await runtime.authRoutes.verifyMagicLink(request, origin);
        if (url.pathname === AUTH_PATHS.requestPasswordReset && request.method === "POST") return await runtime.authRoutes.requestPasswordReset(request, origin, instance.requestIP(request)?.address);
        if (url.pathname === AUTH_PATHS.resetPassword && request.method === "POST") return await runtime.authRoutes.resetPassword(request, origin);
        if (url.pathname === AUTH_PATHS.refresh && request.method === "POST") return await runtime.authRoutes.refresh(request, origin);
        if (url.pathname === AUTH_PATHS.logout && request.method === "POST") return await runtime.authRoutes.logout(request, origin);
        if (url.pathname === AUTH_PATHS.session && request.method === "GET") return await runtime.authRoutes.session(request, origin);
        if (url.pathname === AUTH_PATHS.changePassword && request.method === "POST") return await runtime.authRoutes.changePassword(request, origin);
        if (url.pathname === AUTH_PATHS.switchApplication && request.method === "POST") return await runtime.authRoutes.switchApplication(request, origin);
        if (url.pathname === SITE_FEATURES_PATH && request.method === "GET") return sendJson({ ok: true, data: await runtime.siteFeatures.read() }, origin);
        // The application window for the website's site-wide "applications extended" bar.
        if (url.pathname === "/intern/public/window" && request.method === "GET") {
          const { settings, programs } = await runtime.domain.execute("intern.public", {}, null, "") as { settings: { programEnabled: boolean; applicationDeadline: string | null; deadlineExtension: unknown }; programs: { id: string; name: string; window: { phase: string; opensAt: string | null; closesAt: string | null; extension: unknown } }[] };
          // Each published track's own window, so the site can say which tracks are open and until when.
          const roles = programs.map(({ id, name, window }) => ({ id, name, phase: window.phase, opensAt: window.opensAt, closesAt: window.closesAt, extension: window.extension }));
          return sendJson({ ok: true, data: { programEnabled: settings.programEnabled, applicationDeadline: settings.applicationDeadline, deadlineExtension: settings.deadlineExtension, roles } }, origin);
        }
        // Published internship roles and the intake window, for the careers pages (server-rendered and cached).
        if (url.pathname === ROLE_CATALOG_PATH && request.method === "GET") {
          const { data, etag } = await runtime.domain.roleCatalog();
          const headers = { ETag: etag, "Cache-Control": "public, max-age=30, stale-while-revalidate=60" };
          if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: withCors(origin, headers) });
          return sendJson({ ok: true, data }, origin, 200, headers);
        }
        // One role's unpublished draft, opened from the dashboard with a short-lived preview token.
        if (url.pathname === ROLE_PREVIEW_PATH && request.method === "GET") {
          const data = await runtime.domain.rolePreview(url.searchParams.get("token") || "");
          return sendJson({ ok: true, data }, origin, 200, { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
        }
        if (url.pathname === SITE_FEATURES_PATH && request.method === "PUT") {
          // Only owners and workspace administrators may change live website switches.
          const token = bearerToken(request);
          const account = token ? (await runtime.auth.verify(token)).account : null;
          if (!account) throw new DomainError("UNAUTHENTICATED", "Sign in to change website settings.");
          if (!canControlWebsite(account)) throw new DomainError("FORBIDDEN", "Only workspace owners and administrators can change live website switches.");
          if (Number(request.headers.get("content-length") || 0) > 16_384) throw new DomainError("INVALID_REQUEST", "The website settings are too large.");
          const body = await request.json() as { state?: unknown; expectedRevision?: unknown };
          return sendJson({ ok: true, data: await runtime.siteFeatures.write(body.state, Number(body.expectedRevision)) }, origin);
        }
        if (url.pathname === MEDIA_UPLOAD_PATH && request.method === "POST") return await runtime.mediaRoutes.upload(request, origin);
        const mediaRead = request.method === "GET" ? MEDIA_READ_PATTERN.exec(url.pathname) : null;
        if (mediaRead) return await runtime.mediaRoutes.read(request, mediaRead[1]!, Number(mediaRead[2]));
        if (url.pathname === ZOOM_WEBHOOK_PATH && request.method === "POST") return await runtime.zoomRoutes.receive(request);
        if (url.pathname === SLACK_EVENTS_PATH && request.method === "POST") return await runtime.slackRoutes.receive(request);
        if (url.pathname === APPLICATIONS_PATH && request.method === "POST") return await runtime.applicationRoutes.submit(request, origin);
        if (url.pathname === INVITE_CHECK_PATH && request.method === "POST") return await runtime.inviteRoutes.check(request, origin, clientAddress(request, instance.requestIP(request)?.address, /^(true|1)$/i.test(process.env.REALTIME_TRUST_PROXY || "")));
        // A public assignment's page: open, start and hand in with the personal link (rate-limited per address).
        const assignmentRoute = request.method === "POST" ? (Object.entries(PUBLIC_ASSIGNMENT_PATHS).find(([, path]) => path === url.pathname)?.[0] as keyof typeof PUBLIC_ASSIGNMENT_PATHS | undefined) : undefined;
        if (assignmentRoute) return await runtime.publicAssignmentRoutes[assignmentRoute](request, origin, clientAddress(request, instance.requestIP(request)?.address, /^(true|1)$/i.test(process.env.REALTIME_TRUST_PROXY || "")));
        if (url.pathname === RESUME_GRANT_PATH && request.method === "POST") return await runtime.fileRoutes.authorizeResume(request, origin);
        if (url.pathname === "/intern/files/config" && request.method === "GET") return sendJson({ ok: true, data: { directUploads: Boolean(runtime.directUploads) } }, origin);
        if (runtime.directUploads) {
          if (url.pathname === "/intern/files/uploads" && request.method === "POST") return await runtime.fileRoutes.upload(request, origin, instance.requestIP(request)?.address);
          const uploadRoute = /^\/intern\/files\/uploads\/([a-f0-9-]{36})(\/complete)?$/.exec(url.pathname);
          if (uploadRoute && ((uploadRoute[2] && request.method === "POST") || (!uploadRoute[2] && request.method === "GET"))) return await runtime.fileRoutes.uploadStatus(request, origin, uploadRoute[1]!, Boolean(uploadRoute[2]));
        }
        if (isFileUploadPath(url.pathname, request.method)) return await runtime.fileRoutes.upload(request, origin, instance.requestIP(request)?.address);
        if (isFileDownloadPath(url.pathname, request.method)) return await runtime.fileRoutes.download(request, origin);
        throw new DomainError("NOT_FOUND", "Endpoint not found.");
      } catch (error) {
        const status = statusFor(error);
        const fields = { requestId: requestId(request), method: request.method, path: url.pathname, status, error };
        // 4xx answers (signed out, bad input, forbidden) are the API working as
        // designed; only requests the service could not handle are errors.
        if (status >= 500) logger.error("HTTP request failed", fields);
        else logger.info("HTTP request rejected", fields);
        return sendJson({ ok: false, error: errorResult(error) }, origin, status);
      }
    },
    websocket: {
      idleTimeout: 30,
      sendPings: true,
      maxPayloadLength: 768 * 1024,
      backpressureLimit: 1024 * 1024,
      closeOnBackpressureLimit: true,
      open(socket) {
        if (socket.data.kind === "presence") {
          presenceHandlers.open(socket as ServerWebSocket<PresenceSocketData>);
          return;
        }
        if (!runtime) { socket.close(1013, "Internship service unavailable"); return; }
        socket.subscribe(INTERN_TOPICS.public);
        socket.send(JSON.stringify(readyMessage()));
      },
      async message(socket, frame) {
        const largeFrame = Buffer.byteLength(frame) > 65536;
        if (largeFrame && (socket.data.kind === "presence" || !socket.data.token)) { socket.close(1009, "Message too large"); return; }
        if (socket.data.kind === "presence") {
          presenceHandlers.message(socket as ServerWebSocket<PresenceSocketData>, frame);
          return;
        }
        if (!runtime) { socket.close(1013, "Internship service unavailable"); return; }
        const request = parseInternRpcFrame(frame);
        if (isPresenceFrame(request)) {
          // A portal tab's presence report (fire and forget). Only intern sockets are counted.
          const data = socket.data as InternSocketData;
          if (data.principal?.role === "intern") runtime.domain.activity?.report(data.id, data.principal, request);
          return;
        }
        if (!request || request.type !== "request" || typeof request.id !== "string" || typeof request.method !== "string") return;
        try {
          if (largeFrame && !LARGE_FRAME_METHODS.has(request.method)) throw new DomainError("INVALID_REQUEST", "Message too large.");
          let result: unknown;
          if (request.method === "files.subscribe") {
            if (!runtime.directUploads) throw new DomainError("NOT_FOUND", "Uploads unavailable.");
            const id = String(request.params?.id || ""), token = String(request.params?.accessToken || "");
            const subscriptions = (socket.data as InternSocketData).uploadSubscriptions ||= new Set();
            if (subscriptions.size >= 8) throw new DomainError("RATE_LIMITED", "Too many upload subscriptions.");
            result = await runtime.directUploads.status(id, token);
            socket.subscribe(uploadTopic(id)); subscriptions.add(id);
          } else if (request.method === "auth.authenticate") {
            const data = socket.data as InternSocketData;
            const previousAccount = data.principal?.id ?? null;
            runtime.staffSockets.remove(socket as ServerWebSocket<InternSocketData>);
            clearSubscriptions(socket as ServerWebSocket<InternSocketData>);
            socket.data.token = null;
            socket.data.principal = null;
            const token = typeof request.params?.token === "string" ? request.params.token : null;
            let principal: InternSocketData["principal"] = null;
            try { principal = token ? (await runtime.auth.verify(token)).account : null; }
            finally {
              // An activity dashboard keeps watching across token refreshes, but not for another account or without the permission.
              if (data.activity && (principal?.id !== previousAccount || !can(principal, "activity.read"))) { runtime.domain.activity?.unwatch(data.id); data.activity = false; }
              // Interns join the portal presence; anyone else (including a sign-out) leaves it.
              void runtime.domain.activity?.connect(data.id, principal);
            }
            socket.data.token = token;
            socket.data.principal = principal;
            if (principal?.role === "company") runtime.staffSockets.add(principal.id, socket as ServerWebSocket<InternSocketData>);
            subscribeForPrincipal(socket as ServerWebSocket<InternSocketData>, principal);
            result = principal;
          } else if (request.method === "insights.subscribe") {
            socket.subscribe(INTERN_TOPICS.insights);
            (socket.data as InternSocketData).insights = true;
            result = { ...(await runtime.insights.get()), viewers: runtime.insightsViewers() };
            runtime.broadcastViewers();
          } else if (request.method === "activity.subscribe") {
            // Live intern presence and activity for a staff dashboard; scoped and audited by the activity service.
            const data = socket.data as InternSocketData;
            const principal = data.token ? (await runtime.auth.verify(data.token)).account : null;
            result = await runtime.domain.activity.watch(data.id, principal, request.params || {}, payload => { socket.send(payload); });
            data.activity = true;
          } else if (request.method === "assistant.send" || request.method === "staffAssistant.send") {
            // The portal and staff assistants stream their answer to this socket as assistant.* events; the
            // reply here only says the answer has started (docs/portal-assistant.md, docs/staff-assistant.md).
            const data = socket.data as InternSocketData;
            const principal = data.token ? (await runtime.auth.verify(data.token)).account : null;
            await runtime.limiter.consume("assistant", null, principal?.id ?? null);
            // Only while this socket is still signed in as the same person (not after a sign-out or another sign-in).
            result = await (request.method === "assistant.send" ? runtime.domain.assistant : runtime.domain.staffAssistant).execute(request.method, request.params || {}, principal, (event, payload) => {
              if ((socket.data as InternSocketData).principal?.id !== principal?.id) return;
              socket.send(JSON.stringify({ type: "event", event, data: payload }));
            });
          } else if (request.method === "activity.unsubscribe") {
            const data = socket.data as InternSocketData;
            runtime.domain.activity?.unwatch(data.id);
            data.activity = false;
            result = null;
          } else if (request.method === "insights.unsubscribe") {
            socket.unsubscribe(INTERN_TOPICS.insights);
            (socket.data as InternSocketData).insights = false;
            runtime.broadcastViewers();
            result = null;
          } else if (request.method === "certificate.verify" && !allowVerify(socket as ServerWebSocket<InternSocketData>)) {
            throw new DomainError("RATE_LIMITED", "Too many certificate checks. Please wait a minute and try again.");
          } else if (request.method === "application.submit" && !socket.data.token) {
            // A shared campus network must not exhaust a quota for other applicants.
            const email = typeof request.params?.email === "string" ? request.params.email : null;
            await runtime.limiter.consume("apply", null, email);
            result = await runtime.domain.execute(request.method, request.params || {}, null, request.idempotencyKey);
          } else if (PUBLIC_ASSIGNMENT_PUBLIC_METHODS.has(request.method)) {
            // Only the assignment page's HTTP endpoints open assignments, so their rate limits always apply.
            throw new DomainError("FORBIDDEN", "Open the assignment from the link in your email.");
          } else if (request.method === "invite.check") {
            // Same per-address limit as the HTTP check, so the socket isn't a way around it.
            await runtime.limiter.consume("inviteCheck", (socket.data as InternSocketData).address ?? null);
            result = await runtime.domain.execute(request.method, request.params || {}, null);
          } else if (request.method === "intern.insights") {
            result = { ...(await runtime.insights.get()), viewers: runtime.insightsViewers() };
          } else {
            const principal = socket.data.token ? (await runtime.auth.verify(socket.data.token)).account : null;
            // Each portal-assistant chat stores a copy of the person's context: don't let a script open them endlessly.
            const chatMethod = request.method.replace(/^staffAssistant\./, "assistant.");
            if ((chatMethod === "assistant.open" || chatMethod === "assistant.list" || chatMethod === "assistant.delete") && principal) await runtime.limiter.consume("assistantOpen", null, principal.id);
            if (chatMethod === "assistant.feedback" && principal) await runtime.limiter.consume("assistantFeedback", null, principal.id);
            if (request.method === "assistant.help" && principal) await runtime.limiter.consume("assistantHelp", null, principal.id);
            if (request.method === "assistant.speak" && principal) await runtime.limiter.consume("assistantSpeak", null, principal.id);
            // Consent evidence comes from this connection only, never from the browser's own params.
            const { signedFrom: _ignored, ...params } = request.params || {};
            if (principal?.role === "intern" && SIGNING_METHODS.has(request.method)) params.signedFrom = { ip: socket.data.address, userAgent: socket.data.userAgent };
            result = await runtime.domain.execute(request.method, params, principal, request.idempotencyKey);
            if (principal?.role === "company" && socket.data.token) await runtime.auth.verify(socket.data.token);
            // Portal actions on the allow-list go into the intern activity log; logging never fails the request.
            if (principal?.role === "intern") void runtime.domain.activity?.recordAction(principal, request.method, request.params || {}).catch(error => logger.warn("Intern activity could not be saved", { error }));
          }
          socket.send(JSON.stringify(rpcResponse(request.id, result)));
        } catch (error) { socket.send(JSON.stringify(rpcErrorResponse(request.id, errorResult(error)))); }
      },
      close(socket) {
        if (socket.data.kind === "presence") presenceHandlers.close(socket as ServerWebSocket<PresenceSocketData>);
        else {
          const data = socket.data as InternSocketData;
          runtime?.staffSockets.remove(socket as ServerWebSocket<InternSocketData>);
          runtime?.domain.activity?.disconnect(data.id, "closed");
          if (data.activity) runtime?.domain.activity?.unwatch(data.id);
          if (data.insights) runtime?.broadcastViewers();
        }
      },
      error(error) { logger.error("Realtime WebSocket handler error", { error }); },
    },
  });

  // The AI agent API has its own loopback-only listener, so nothing that reaches the public port
  // (Caddy, browsers) can reach it; only the MCP server on this machine does (docs/agent-portal-connection.md).
  const agentServer = options.agentApiPort ? Bun.serve({
    port: options.agentApiPort,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    maxRequestBodySize: MAX_AGENT_BODY_BYTES + 64 * 1024,
    fetch: request => runtime
      ? runtime.agentRoutes.handle(request)
      : Response.json({ ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "The internship service is starting. Retry shortly." } }, { status: 503, headers: { "Cache-Control": "no-store" } }),
  }) : null;

  // The staff API (docs/admin-mcp-server.md) has its own loopback-only listener as well, for the admin
  // MCP server on this machine. A busy port must not keep the realtime server from starting, so a
  // failed start only leaves the staff API off.
  function startStaffServer(port: number) {
    try {
      return Bun.serve({
        port,
        hostname: "127.0.0.1",
        idleTimeout: 60,
        maxRequestBodySize: STAFF_API_LIMITS.maxBodyBytes + 16 * 1024,
        fetch: request => runtime?.staffRoutes
          ? runtime.staffRoutes.handle(request)
          : Response.json({ ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "The internship service is starting. Retry shortly." } }, { status: 503, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }),
      });
    } catch (error) {
      logger.warn(`The staff API could not start on port ${port}; it stays off.`, { error });
      return null;
    }
  }
  const staffServer = options.staffApiPort ? startStaffServer(options.staffApiPort) : null;

  return {
    server,
    agentServer,
    staffServer,
    getStats: presence.getStats,
    attachInternship,
    async stop() {
      if (stopped) return;
      stopped = true;
      await runtime?.close();
      presence.stop();
      await Promise.all([server.stop(true), agentServer?.stop(true)]);
      await staffServer?.stop(true);
    },
  };
}

export async function createInternshipServer({ domain, secret, port = 3003, hostname = "127.0.0.1", allowedOrigins = [], mailer = createInternshipMailer(undefined, undefined, id => domain.readAutomatedEmailTemplate(id)), siteOrigin = internshipEnv("INTERNSHIP_SITE_ORIGIN", "INTERN_SITE_ORIGIN") || "http://localhost:3000", agentApiPort = null, staffApiPort = null }: { domain: Domain; secret: string; port?: number; hostname?: string; agentApiPort?: number | null; staffApiPort?: number | null; allowedOrigins?: string[]; mailer?: ReturnType<typeof createInternshipMailer>; siteOrigin?: string }) {
  const instance = createRealtimeServer({ port, hostname, allowedOrigins, agentApiPort, staffApiPort });
  const internship = await instance.attachInternship({ domain, secret, mailer, siteOrigin });
  return { ...instance, auth: internship.auth };
}

export function createPresenceServer(options: { port?: number; hostname?: string; allowedOrigins?: string[]; broadcastIntervalMs?: number; log?: boolean } = {}) {
  return createRealtimeServer({
    port: options.port ?? 3003,
    hostname: options.hostname,
    allowedOrigins: options.allowedOrigins,
    presenceBroadcastIntervalMs: options.broadcastIntervalMs,
    presenceLog: options.log,
  });
}
