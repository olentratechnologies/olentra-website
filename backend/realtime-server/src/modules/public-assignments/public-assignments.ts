import { failedAssignmentIds } from "../ai-review/assignment-failures";
import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { digest, token as newToken } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { dataScope, rowInScope } from "../../shared/test-scope";
import { batchParam } from "../programs/batches";
import { can, isAdmin } from "../access/policy";
import { DEFAULT_ASSIGNMENT_BRIEF, DEFAULT_ASSIGNMENT_TITLE, extendedDueAt, validateDeliverables } from "./assignment-defaults";
import { DEFAULT_CHECKLIST, DEFAULT_CRITERIA, handInSentence } from "./assignment-config.mjs";
import { auditDecision } from "../audit/decision-audit";
import {
  CLOSED_APPLICATION_STATUSES, DEFAULT_PUBLIC_DELIVERABLES, EXTEND_HOURS, PUBLIC_ASSIGNMENT_DECISIONS, PUBLIC_ASSIGNMENT_DEFAULTS, PUBLIC_ASSIGNMENT_LIMITS,
  PublicAssignmentConfigError, applicantPhase, canHandIn, normalizePublicAssignmentSetup, publicAssignmentStatus,
} from "./public-assignment-config.mjs";

/**
 * Public assignments: a take-home task emailed to applicants of chosen roles as soon as they apply.
 * Each applicant gets their own copy (`applicant_assignments`) of what the assignment asked when it
 * was sent, opened from a personal link: only hashes of the link tokens are stored, a new token is
 * made for every email, and every emailed link keeps working. They hand in on the website, with no
 * sign-in. Staff configure assignments (`public_assignments`), send them to earlier applicants,
 * remind, extend and review.
 */
type Row = Document & { _id: string };
type Delivery = { status: "queued" | "retrying" | "sent" | "failed" | "skipped"; at: string; error: string | null };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

export const PUBLIC_ASSIGNMENT_PUBLIC_METHODS = new Set(["publicAssignment.view", "publicAssignment.start", "publicAssignment.submit"]);
export const SEEDED_ASSIGNMENT_ID = "PA-software-engineer";
const SEED_FLAG = "publicAssignments:seeded";
const MAX_SENDS = 500;
const PREVIEW_MINUTES = 15;
const KEEP_TOKENS = 10;
const MANUAL_REMINDER_GAP_MS = 3600_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Email-log labels: the automated email names. */
const LABELS: Record<string, string> = { "public-assignment-sent": "Public assignment", "public-assignment-reminder": "Public assignment reminder", "public-assignment-not-opened": "Public assignment not opened", "public-assignment-halfway": "Public assignment halfway", "public-assignment-last-hour": "Public assignment last hour", "public-assignment-start-nudge": "Public assignment not started", "public-assignment-extended": "Public assignment extended", "public-assignment-second-chance": "Public assignment second chance" };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : typeof value === "string" ? value : "");
const ids = (value: unknown) => (Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && !!item).map(String))] : []);
const firstName = (name: unknown) => text(name).split(/\s+/)[0] || "";
const hours = (n: number) => n * 3600_000;

export function createPublicAssignments({ collection, transact, enqueue, onSubmitted }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  enqueue: (payload: Record<string, string>, session: ClientSession) => Promise<unknown>;
  /** Called in the hand-in's transaction (first hand-in and every update), e.g. to queue its AI score. */
  onSubmitted?: (row: Row, session: ClientSession) => Promise<unknown>;
}) {
  const definitions = collection("public_assignments"), instances = collection("applicant_assignments"), previews = collection("public_assignment_previews");
  const applications = collection("applications"), programs = collection("programs"), audit = collection("staff_audit");

  async function initialize() {
    await Promise.all([
      instances.createIndex({ applicationId: 1, assignmentId: 1 }, { unique: true }),
      instances.createIndex({ tokenHashes: 1 }),
      instances.createIndex({ assignmentId: 1, sentAt: -1 }),
      instances.createIndex({ dueAt: 1 }),
      previews.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
  }

  /**
   * Adds the Software Engineer assignment once (the default brief, as it stands), sending
   * automatically to new applicants of that role. Deleting or changing it afterwards sticks.
   */
  async function seed(now = new Date()) {
    const settings = collection("settings");
    if (await settings.findOne({ _id: SEED_FLAG }, { projection: { _id: 1 } })) return;
    const role = await programs.findOne({ _id: "software-engineer" }, { projection: { _id: 1 } });
    if (role) {
      const setup = normalizePublicAssignmentSetup({ title: DEFAULT_ASSIGNMENT_TITLE, brief: DEFAULT_ASSIGNMENT_BRIEF, programIds: ["software-engineer"], autoSend: true, ...PUBLIC_ASSIGNMENT_DEFAULTS, deliverables: DEFAULT_PUBLIC_DELIVERABLES, criteria: DEFAULT_CRITERIA, checklist: DEFAULT_CHECKLIST });
      await definitions.updateOne({ _id: SEEDED_ASSIGNMENT_ID }, { $setOnInsert: { ...setup, archived: false, version: 1, createdAt: now, createdBy: "system", createdByName: "System", updatedAt: now, updatedByName: "System" } }, { upsert: true });
    }
    await settings.updateOne({ _id: SEED_FLAG }, { $setOnInsert: { seededAt: now } }, { upsert: true });
  }

  // ---- Sending ----

  /** The applicant's own copy: what the assignment asked at this moment, and their deadline (or start-by date). */
  async function createCopy(definition: Row, app: { _id: string; programId: string; program: string; name: string; email: string; test?: boolean }, sentBy: string, session: ClientSession, now = new Date()) {
    const timer = definition.timer || PUBLIC_ASSIGNMENT_DEFAULTS.timer;
    const sentAt = now.toISOString();
    const row: Row = {
      _id: `PAS-${randomUUID()}`, assignmentId: definition._id, revision: Number(definition.version || 1),
      applicationId: app._id, programId: app.programId, program: app.program, name: app.name, email: app.email, test: app.test === true,
      title: definition.title, brief: definition.brief, deliverables: definition.deliverables, criteria: definition.criteria, checklist: definition.checklist,
      timer, acceptLate: definition.acceptLate !== false, allowChanges: definition.allowChanges !== false, reminder: definition.reminder || PUBLIC_ASSIGNMENT_DEFAULTS.reminder, secondChance: definition.secondChance || PUBLIC_ASSIGNMENT_DEFAULTS.secondChance,
      sampleVideo: definition.sampleVideo || null,
      sentAt, sentBy, tokenHashes: [],
      dueAt: timer.mode === "start" ? null : new Date(now.getTime() + hours(Number(timer.hours))).toISOString(),
      startBy: timer.mode === "start" ? new Date(now.getTime() + Number(timer.startWithinDays) * 86_400_000).toISOString() : null,
    };
    // The unique index on (applicationId, assignmentId) stops a double send racing past any check.
    await instances.insertOne(row, { session });
    // Sent because someone applied: not a staff send, so it stays out of the dashboard's email progress.
    await enqueue({ applicationId: app._id, status: "public-assignment-sent", assignmentInstanceId: row._id, ...(sentBy === "auto" ? { quiet: "1" } : {}) }, session);
    return row;
  }

  /** Called inside the transaction that saves a new application: sends the role's assignment, if one is set to go automatically. */
  async function assignOnApply(app: { _id: string; programId: string; program: string; name: string; email: string; test?: boolean }, session: ClientSession) {
    if (!app.programId) return null;
    const definition = await definitions.findOne({ archived: { $ne: true }, autoSend: true, programIds: app.programId }, { session });
    if (!definition) return null;
    return createCopy(definition, app, "auto", session);
  }

  /**
   * Checked by the email outbox just before an assignment email goes: still relevant, and (for the
   * emails with a link) a new link token, whose hash joins the ones that already work.
   */
  async function deliveryCheck(payload: Record<string, any>, application: Row) {
    const status = String(payload.status || "");
    const row = await instances.findOne({ _id: text(payload.assignmentInstanceId) });
    if (!row || String(row.applicationId) !== String(application._id)) return null;
    const now = Date.now();
    const phase = applicantPhase(row, application.status, now);
    if (phase === "closed" || phase === "reviewed") return null;
    const submitted = Boolean(row.submission?.submittedAt);
    if (status === "public-assignment-received") {
      // Only the latest hand-in is confirmed.
      if (!submitted || text(payload.version) !== String(row.submission.version)) return null;
    } else if (status === "public-assignment-reminder" || status === "public-assignment-halfway" || status === "public-assignment-last-hour") {
      if (submitted || phase !== "open") return null;
    } else if (status === "public-assignment-not-opened") {
      // Dropped once they've opened it.
      if (submitted || phase !== "open" || row.openedAt) return null;
    } else if (status === "public-assignment-start-nudge") {
      // Dropped once they've started.
      if (submitted || phase !== "not-started") return null;
    } else if (status === "public-assignment-second-chance") {
      // Only while that new deadline stands and nothing is handed in.
      const deadline = iso(row.dueAt) || iso(row.startBy);
      if (submitted || text(payload.dueAt) !== deadline || !(Date.parse(deadline) > now)) return null;
    } else if (status === "public-assignment-extended") {
      const deadline = iso(row.dueAt) || iso(row.startBy);
      if (text(payload.dueAt) !== deadline || !(Date.parse(deadline) > now)) return null;
    } else if (status === "public-assignment-sent") {
      if (phase === "ended" || phase === "start-expired") return null;
    } else return null;
    let token: string | undefined;
    if (status !== "public-assignment-received") {
      token = newToken();
      const kept = [...(Array.isArray(row.tokenHashes) ? row.tokenHashes : []), digest(token)].slice(-KEEP_TOKENS);
      await instances.updateOne({ _id: row._id }, { $set: { tokenHashes: kept } });
    }
    return { token, assessment: emailDetails(row) };
  }

  /** What the assignment emails show. */
  function emailDetails(row: Row) {
    const items = (row.deliverables || []).flatMap((item: any) => {
      const value = text(row.submission?.[item.id]);
      return value ? [{ label: String(item.label), value: item.type === "text" && value.length > 300 ? `${value.slice(0, 300)}…` : value }] : [];
    });
    return {
      title: String(row.title || "Assignment"), dueAt: iso(row.dueAt) || iso(row.startBy), handIn: handInSentence(row.deliverables || DEFAULT_PUBLIC_DELIVERABLES),
      hours: Number(row.timer?.hours || 24), mode: row.timer?.mode === "start" && !row.startedAt ? "start" as const : "sent" as const,
      ...(row.previousDueAt ? { previousDueAt: iso(row.previousDueAt) } : {}),
      ...(row.submission?.submittedAt ? { submitted: true, late: Boolean(row.submission.late), items } : {}),
      allowChanges: row.allowChanges !== false,
    };
  }

  // ---- Reading ----

  async function deliveries(applicationIds: string[], status = "public-assignment-sent") {
    const label = LABELS[status] || status;
    const [queued, logged] = await Promise.all([
      collection("outbox").find({ type: "applicantStatus", "payload.status": status, "payload.applicationId": { $in: applicationIds } }, { projection: { payload: 1, status: 1, attempts: 1, lastError: 1, createdAt: 1, sentAt: 1 } }).toArray(),
      collection("email_log").find({ applicationId: { $in: applicationIds }, label }, { projection: { applicationId: 1, status: 1, error: 1, at: 1 } }).toArray(),
    ]);
    const latest = new Map<string, Delivery & { queuedAt: string }>();
    const keep = (id: string, next: Delivery & { queuedAt: string }) => { const current = latest.get(id); if (!current || next.queuedAt > current.queuedAt) latest.set(id, next); };
    for (const row of logged) keep(String(row.applicationId), { status: row.status === "failed" ? "failed" : "sent", queuedAt: iso(row.at), at: iso(row.at), error: row.error ? String(row.error) : null });
    for (const row of queued) {
      const state = row.status === "sent" ? "sent" : row.status === "failed" ? "failed" : row.status === "superseded" ? "skipped" : row.attempts > 0 ? "retrying" : "queued";
      keep(String(row.payload?.applicationId), { status: state, queuedAt: iso(row.createdAt), at: iso(row.sentAt) || iso(row.createdAt), error: state === "failed" || state === "retrying" ? String(row.lastError || "") || null : null });
    }
    return latest;
  }

  const profileProjection = {
    name: 1, email: 1, program: 1, programId: 1, status: 1, test: 1, batch: 1, schedule: 1,
    aiScore: 1, aiReviewStatus: 1, aiRecommendation: 1, resumeAttachmentId: 1, version: 1,
    skills: 1, college: 1, github: 1, linkedin: 1, videoUrl: 1,
  } as const;

  function staffRow(row: Row, app: Row | null | undefined, delivery: Delivery | null, now = Date.now()) {
    return {
      id: row._id, assignmentId: String(row.assignmentId), title: String(row.title || ""), applicationId: String(row.applicationId),
      name: String(app?.name || row.name || ""), email: String(app?.email || row.email || ""), program: String(app?.program || row.program || ""), programId: String(row.programId || ""),
      applicationStatus: String(app?.status || ""), applicationVersion: typeof app?.version === "number" ? app.version : null, test: row.test === true, batch: String(app?.batch || ""), schedule: String(app?.schedule || ""),
      sentAt: iso(row.sentAt), sentBy: String(row.sentBy || ""), dueAt: iso(row.dueAt) || null, startBy: iso(row.startBy) || null, startedAt: iso(row.startedAt) || null,
      openedAt: iso(row.openedAt) || null, extendedAt: iso(row.extendedAt) || null, previousDueAt: iso(row.previousDueAt) || null, secondChanceAt: iso(row.secondChanceAt) || null, lastReminderAt: [iso(row.lastManualReminderAt), iso(row.reminderSentAt), iso(row.lastAutoReminderAt)].filter(Boolean).sort().pop() || null,
      status: publicAssignmentStatus(row, now), submission: row.submission || null, review: row.review || null, delivery,
      deliverables: row.deliverables || [], criteria: row.criteria || [], timer: row.timer || PUBLIC_ASSIGNMENT_DEFAULTS.timer, acceptLate: row.acceptLate !== false, allowChanges: row.allowChanges !== false,
      college: String(app?.college || ""), skills: Array.isArray(app?.skills) ? app.skills : [],
      github: String(app?.github || ""), linkedin: String(app?.linkedin || ""), videoUrl: String(app?.videoUrl || ""),
      hasResume: Boolean(app?.resumeAttachmentId), resumeRecommendation: String(app?.aiRecommendation || ""),
      resumeAiScore: typeof app?.aiScore === "number" ? app.aiScore : null,
      resumeAiReviewStatus: String(app?.aiReviewStatus || ""),
      aiScore: typeof row.aiScore === "number" ? row.aiScore : null, aiReadiness: String(row.aiReadiness || ""), aiReviewStatus: String(row.aiReviewStatus || ""), aiReviewedOn: String(row.aiReviewedOn || ""),
    };
  }

  function definitionView(row: Row, counts?: { sent: number; submitted: number }) {
    return {
      id: row._id, title: row.title, brief: row.brief, programIds: row.programIds || [], autoSend: row.autoSend === true, archived: row.archived === true,
      timer: row.timer, acceptLate: row.acceptLate !== false, allowChanges: row.allowChanges !== false, reminder: row.reminder, secondChance: row.secondChance || PUBLIC_ASSIGNMENT_DEFAULTS.secondChance,
      deliverables: row.deliverables, criteria: row.criteria, checklist: row.checklist, sampleVideo: row.sampleVideo || null, version: Number(row.version || 1),
      updatedAt: iso(row.updatedAt), updatedBy: String(row.updatedByName || ""), ...(counts ? { counts } : {}),
    };
  }

  /** What the applicant's page shows. Before a "Start" assignment is started, the brief stays hidden so the clock is fair. */
  function applicantView(row: Row, phase: string, now: Date) {
    const base = { phase, title: String(row.title || ""), program: String(row.program || ""), firstName: firstName(row.name), now: now.toISOString() };
    if (phase === "closed") return base;
    const timer = row.timer || PUBLIC_ASSIGNMENT_DEFAULTS.timer;
    const started = phase !== "not-started" && phase !== "start-expired";
    return {
      ...base,
      brief: started ? String(row.brief || "") : "", checklist: started ? row.checklist || [] : [], sampleVideo: started ? row.sampleVideo || null : null,
      deliverables: (row.deliverables || []).map((item: any) => ({ id: item.id, label: item.label, type: item.type, required: item.required !== false, hint: item.hint || "" })),
      timer: { mode: timer.mode, hours: Number(timer.hours) }, acceptLate: row.acceptLate !== false, allowChanges: row.allowChanges !== false,
      sentAt: iso(row.sentAt), startBy: iso(row.startBy) || null, startedAt: iso(row.startedAt) || null, dueAt: iso(row.dueAt) || null, extendedAt: iso(row.extendedAt) || null, secondChance: Boolean(row.secondChanceAt),
      submission: row.submission ? submissionView(row) : null,
      canHandIn: canHandIn(row, phase), canStart: phase === "not-started",
    };
  }
  function submissionView(row: Row) {
    const values: Record<string, string> = {};
    for (const item of row.deliverables || []) values[item.id] = text(row.submission?.[item.id]);
    return { values, notes: text(row.submission?.notes), submittedAt: iso(row.submission?.submittedAt), late: Boolean(row.submission?.late), version: Number(row.submission?.version || 1) };
  }

  async function byToken(raw: unknown, session?: ClientSession) {
    const value = text(raw);
    if (!TOKEN_RE.test(value)) return null;
    return instances.findOne({ tokenHashes: { $eq: digest(value) } }, session ? { session } : {});
  }
  const invalidLink = () => new DomainError("NOT_FOUND", "This assignment link isn't valid. Use the button in your most recent assignment email.");
  async function applicationOf(row: Row, session?: ClientSession) {
    return applications.findOne({ _id: String(row.applicationId) }, { ...(session ? { session } : {}), projection: { status: 1, name: 1, email: 1, program: 1, test: 1 } });
  }

  /**
   * The page's batch and schedule, as an applications filter. These are applicants, so their batch
   * is the one they applied in.
   */
  function audienceFilter(who: { batch?: unknown; schedule?: unknown }) {
    const batch = batchParam(who.batch), schedule = who.schedule === "full_time" || who.schedule === "part_time" ? who.schedule : null;
    return { ...(batch ? { batch } : {}), ...(schedule ? { schedule } : {}) };
  }
  const inAudience = (app: Row | null | undefined, who: { batch?: unknown; schedule?: unknown }) => {
    const filter = audienceFilter(who);
    return (!filter.batch || app?.batch === filter.batch) && (!filter.schedule || app?.schedule === filter.schedule);
  };

  /** Applications to the assignment's roles that don't have it yet and are still open. */
  async function eligible(definition: Row, scope: "real" | "test", only?: string[], session?: ClientSession, who: { batch?: unknown; schedule?: unknown } = {}) {
    const opts = session ? { session } : {};
    const programIds = Array.isArray(definition.programIds) ? definition.programIds : [];
    if (!programIds.length) return [];
    const rows = await applications.find({ programId: { $in: programIds }, status: { $nin: CLOSED_APPLICATION_STATUSES }, ...audienceFilter(who), ...(only ? { _id: { $in: only } } : {}) }, { ...opts, projection: { name: 1, email: 1, program: 1, programId: 1, status: 1, appliedOn: 1, test: 1, batch: 1, schedule: 1 } }).limit(20_000).toArray();
    const have = new Set((await instances.find({ assignmentId: definition._id, applicationId: { $in: rows.map(row => row._id) } }, { ...opts, projection: { applicationId: 1 } }).toArray()).map(row => String(row.applicationId)));
    return rows.filter(row => row.email && rowInScope(row, scope) && !have.has(String(row._id)))
      .map(row => ({ applicationId: String(row._id), name: String(row.name || ""), email: String(row.email), program: String(row.program || ""), programId: String(row.programId || ""), status: String(row.status || ""), appliedOn: String(row.appliedOn || ""), test: row.test === true, batch: String(row.batch || ""), schedule: String(row.schedule || "") }))
      .sort((a, b) => b.appliedOn.localeCompare(a.appliedOn) || a.name.localeCompare(b.name));
  }

  async function findDefinition(id: string, session?: ClientSession) {
    const row = await definitions.findOne({ _id: id }, session ? { session } : {});
    if (!row) throw new DomainError("NOT_FOUND", "This assignment no longer exists.");
    return row;
  }
  async function roleOptions() {
    const rows = await programs.find({ status: { $ne: "archived" } }, { projection: { name: 1, status: 1, order: 1 } }).sort({ order: 1, _id: 1 }).toArray();
    return rows.map(row => ({ id: String(row._id), name: String(row.name || row._id), status: row.status === "draft" ? "draft" : "published" }));
  }

  // ---- Commands ----

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string): Promise<any> {
    const now = new Date(), nowIso = now.toISOString();

    // ---- Applicants (a personal link, no account) ----
    if (method === "publicAssignment.view") {
      if (p.preview) return previewView(p.preview, now);
      const row = await byToken(p.token);
      if (!row) throw invalidLink();
      const app = await applicationOf(row);
      if (!app) throw invalidLink();
      const phase = applicantPhase(row, app.status, now.getTime());
      // Only the applicant's first real visit counts as opened.
      if (!row.openedAt && phase !== "closed") await instances.updateOne({ _id: row._id, openedAt: { $exists: false } }, { $set: { openedAt: nowIso } });
      return applicantView(row, phase, now);
    }
    if (method === "publicAssignment.start") {
      const row = await byToken(p.token);
      if (!row) throw invalidLink();
      const app = await applicationOf(row);
      if (!app) throw invalidLink();
      const phase = applicantPhase(row, app.status, now.getTime());
      if (phase === "not-started") {
        const dueAt = new Date(now.getTime() + hours(Number(row.timer?.hours || 24))).toISOString();
        const started = await instances.findOneAndUpdate({ _id: row._id, startedAt: { $exists: false } }, { $set: { startedAt: nowIso, dueAt, ...(row.openedAt ? {} : { openedAt: nowIso }) } }, { returnDocument: "after" });
        if (started) {
          await collection("events").insertOne({ _id: `EVT-${randomUUID()}`, type: "publicAssignment.started", applicationIds: [String(row.applicationId)], createdAt: now });
          return applicantView(started, applicantPhase(started, app.status, now.getTime()), now);
        }
      }
      if (phase === "start-expired") throw new DomainError("CLOSED", "The time to start this assignment has passed. Write to intern.support@olentratechnologies.com if you need more time.");
      // Already started (another tab, or a retry): show where it stands.
      const current = (await instances.findOne({ _id: row._id })) || row;
      return applicantView(current, applicantPhase(current, app.status, now.getTime()), now);
    }
    if (method === "publicAssignment.submit") {
      const found = await byToken(p.token);
      if (!found) throw invalidLink();
      // Checked against what this applicant's assignment asked for, before the transaction.
      const values = validateDeliverables(p, found.deliverables || []);
      return transact(key, null, { method, params: { ...p, token: digest(text(p.token)) } }, async session => {
        const row = await byToken(p.token, session);
        if (!row) throw invalidLink();
        const app = await applicationOf(row, session);
        if (!app) throw invalidLink();
        const phase = applicantPhase(row, app.status, now.getTime());
        if (phase === "closed") throw new DomainError("CLOSED", "This assignment is closed because the application is no longer active.");
        if (phase === "reviewed") throw new DomainError("CONFLICT", "Your assignment has already been reviewed, so it can't be changed.");
        if (phase === "not-started") throw new DomainError("CONFLICT", "Start the assignment before handing it in.");
        if (phase === "start-expired" || phase === "ended") throw new DomainError("CLOSED", "The deadline for this assignment has passed.");
        if (!canHandIn(row, phase)) throw new DomainError("CONFLICT", row.submission?.submittedAt && phase === "late" ? "You handed in on time, so your hand-in can't be changed after the deadline." : "You've already handed in this assignment.");
        const late = phase === "late";
        const version = Number(row.submission?.version || 0) + 1;
        const submission = { ...values, submittedAt: nowIso, late, version, firstSubmittedAt: row.submission?.firstSubmittedAt || nowIso };
        await instances.updateOne({ _id: row._id }, { $set: { submission, ...(row.openedAt ? {} : { openedAt: nowIso }) } }, { session });
        await onSubmitted?.({ ...row, submission }, session);
        const applicationId = String(row.applicationId), name = String(app.name || row.name || "An applicant");
        await enqueue({ applicationId, status: "public-assignment-received", assignmentInstanceId: row._id, version: String(version), quiet: "1" }, session);
        await collection("notifications").insertOne({ _id: `NTF-${randomUUID()}`, recipientRole: "company", applicationId, title: version > 1 ? "Assignment hand-in updated" : late ? "Assignment handed in late" : "Assignment handed in", body: `${name} handed in “${row.title}”.`, href: `/intern/dashboard/applications/${applicationId}`, createdOn: nowIso }, { session });
        await collection("activity").insertOne({ _id: `ACT-${randomUUID()}`, title: version > 1 ? "Assignment hand-in updated" : "Assignment handed in", detail: `${name} handed in “${row.title}”${late ? " after the deadline" : ""}.`, applicationId, icon: "application", tone: late ? "orange" : "green", occurredOn: nowIso }, { session });
        await collection("events").insertOne({ _id: `EVT-${randomUUID()}`, type: "publicAssignment.submitted", applicationIds: [applicationId], createdAt: now }, { session });
        const saved = { ...row, submission };
        const next = applicantPhase(saved, app.status, now.getTime());
        return { phase: next, submission: submissionView(saved), canHandIn: canHandIn(saved, next) };
      });
    }

    // ---- Staff ----
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Staff access is required.");
    const admin = isAdmin(actor);
    const requireAdmin = () => { if (!admin) throw new DomainError("FORBIDDEN", "Only an admin can change public assignments."); };
    const scope = dataScope(p, actor);

    if (method === "publicAssignment.submissions" || method === "publicAssignment.forApplication") {
      if (!admin && !can(actor, "applications.read")) throw new DomainError("FORBIDDEN", "Your staff role can't see applications.");
      if (method === "publicAssignment.forApplication") {
        const applicationId = text(p.applicationId);
        const app = await applications.findOne({ _id: applicationId }, { projection: profileProjection });
        if (!app) throw new DomainError("NOT_FOUND", "Application not found.");
        const rows = await instances.find({ applicationId }).sort({ sentAt: -1 }).toArray();
        const delivery = await deliveries([applicationId]);
        const sentIds = new Set(rows.map(row => String(row.assignmentId)));
        const open = !CLOSED_APPLICATION_STATUSES.includes(String(app.status));
        const available = open && admin ? (await definitions.find({ archived: { $ne: true }, programIds: String(app.programId || "") }, { projection: { title: 1 } }).toArray()).filter(row => !sentIds.has(row._id)).map(row => ({ assignmentId: row._id, title: String(row.title) })) : [];
        return { items: rows.map(row => ({ ...staffRow(row, app, delivery.get(applicationId) ?? null, now.getTime()), brief: row.brief || "", checklist: row.checklist || [] })), available, canManage: admin, canReview: admin || can(actor, "applications.review") };
      }
      const assignmentId = text(p.assignmentId);
      const rows = await instances.find(assignmentId ? { assignmentId } : {}).sort({ sentAt: -1 }).limit(20_000).toArray();
      const appIds = rows.map(row => String(row.applicationId));
      const [apps, delivery] = await Promise.all([
        applications.find({ _id: { $in: appIds } }, { projection: profileProjection }).toArray(),
        deliveries(appIds),
      ]);
      const appBy = new Map(apps.map(row => [String(row._id), row]));
      const items = rows.filter(row => rowInScope(appBy.get(String(row.applicationId)) || row, scope) && inAudience(appBy.get(String(row.applicationId)), p)).map(row => staffRow(row, appBy.get(String(row.applicationId)), delivery.get(String(row.applicationId)) ?? null, now.getTime()));
      const failed = await failedAssignmentIds(collection("assignment_ai_reviews"),
        items.filter(item => item.aiReviewStatus === "manual").map(item => String(item.id)));
      for (const item of items) {
        if (failed.has(String(item.id))) item.aiReviewStatus = "failed";
      }
      const counts: Record<string, number> = {}, decisions: Record<string, number> = {};
      for (const item of items) {
        counts[item.status] = (counts[item.status] || 0) + 1;
        if (item.review?.decision) decisions[item.review.decision] = (decisions[item.review.decision] || 0) + 1;
      }
      return { total: items.length, counts, decisions, items, canManage: admin, canQualify: can(actor, "assignments.qualify"), canReview: admin || can(actor, "applications.review") };
    }
    if (method === "publicAssignment.review" || method === "publicAssignment.reopen") {
      const qualifyOnly = !admin && !can(actor, "applications.review");
      if (qualifyOnly && !(method === "publicAssignment.review" && p.decision === "Qualified" && can(actor, "applications.read") && can(actor, "assignments.qualify"))) throw new DomainError("FORBIDDEN", "Your staff role can't review applications.");
      if (method === "publicAssignment.reopen") {
        return transact(key, actor, { method, params: p }, async session => {
          const row = await instances.findOneAndUpdate({ _id: text(p.id), review: { $exists: true } }, { $unset: { review: "" } }, { session, returnDocument: "after" });
          if (!row) throw new DomainError("CONFLICT", "This assignment hasn't been reviewed.");
          await auditDecision(audit, session, actor, "publicAssignment.reopened", String(row.applicationId), { title: row.title });
          return staffRow(row, null, null, now.getTime());
        });
      }
      const decision = text(p.decision);
      if (!PUBLIC_ASSIGNMENT_DECISIONS.includes(decision)) throw new DomainError("INVALID_REQUEST", "Choose Qualified, Not qualified or On hold.");
      const notes = text(p.notes);
      if (notes.length > 5000) throw new DomainError("INVALID_REQUEST", "Keep review notes to 5,000 characters.");
      return transact(key, actor, { method, params: p }, async session => {
        const row = await instances.findOne({ _id: text(p.id) }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Assignment not found.");
        if (qualifyOnly && row.review) throw new DomainError("FORBIDDEN", "This submission has already been reviewed.");
        const criteria = Array.isArray(row.criteria) ? row.criteria : [];
        const scores: Record<string, number> = {};
        for (const criterion of criteria) {
          const value = Number(p.scores?.[criterion.id]);
          if (!Number.isInteger(value) || value < 1 || value > 5) throw new DomainError("INVALID_REQUEST", `Score “${criterion.label}” from 1 to 5.`);
          scores[criterion.id] = value;
        }
        if (!row.submission?.submittedAt && decision !== "Not qualified") throw new DomainError("CONFLICT", "Nothing was handed in. Only “Not qualified” can be recorded without a hand-in.");
        const total = Object.values(scores).reduce((sum, value) => sum + value, 0);
        const review = { scores, total, max: criteria.length * 5, notes, decision, reviewerId: actor.id, reviewerName: actor.name, reviewedAt: nowIso };
        await instances.updateOne({ _id: row._id }, { $set: { review } }, { session });
        await auditDecision(audit, session, actor, "publicAssignment.reviewed", String(row.applicationId), { title: row.title, decision, total, max: review.max });
        return staffRow({ ...row, review }, null, null, now.getTime());
      });
    }

    if (method === "publicAssignment.qualifyMany") {
      // Marks many hand-ins Qualified at once (e.g. everyone with a résumé AI score of 9 or more).
      // Only hand-ins that nobody has reviewed yet: a manual review is never overwritten.
      if (!admin && !can(actor, "applications.review") && !(can(actor, "applications.read") && can(actor, "assignments.qualify"))) {
        throw new DomainError("FORBIDDEN", "Your staff role can't qualify submissions.");
      }
      const chosen = ids(p.ids);
      if (!chosen.length || chosen.length > MAX_SENDS) throw new DomainError("INVALID_REQUEST", `Choose 1 to ${MAX_SENDS} submissions.`);
      const threshold = p.minResume === undefined || p.minResume === null || p.minResume === "" ? null : Number(p.minResume);
      if (threshold !== null && !(Number.isFinite(threshold) && threshold >= 0 && threshold <= 10)) throw new DomainError("INVALID_REQUEST", "Enter a résumé score between 0 and 10.");
      const notes = threshold === null ? "Qualified in bulk." : `Qualified in bulk (résumé AI score ≥ ${threshold}).`;
      const qualified: string[] = [], skipped: { id: string; reason: string }[] = [];
      // One transaction per hand-in, so one that can't be qualified never holds back the rest.
      for (const [index, id] of chosen.entries()) {
        try {
          const reason = await transact(`${key}-${index}`, actor, { method, params: { id, minResume: threshold } }, async session => {
            const row = await instances.findOne({ _id: id }, { session });
            if (!row) return "This submission no longer exists.";
            const app = await applications.findOne({ _id: String(row.applicationId) }, { session, projection: { test: 1 } });
            if (!rowInScope(app || row, scope)) return scope === "test" ? "Only test accounts can be changed in Test mode." : "Test accounts are changed in Test mode.";
            if (!row.submission?.submittedAt) return "Nothing handed in yet.";
            if (row.review) return "Already reviewed.";
            const review = { scores: {}, total: 0, max: 0, notes, decision: "Qualified", bulk: true, ...(threshold === null ? {} : { minResume: threshold }), reviewerId: actor.id, reviewerName: actor.name, reviewedAt: nowIso };
            const saved = await instances.updateOne({ _id: row._id, review: { $exists: false } }, { $set: { review } }, { session });
            if (!saved.modifiedCount) return "Already reviewed.";
            await auditDecision(audit, session, actor, "publicAssignment.reviewed", String(row.applicationId), { title: row.title, decision: "Qualified", total: 0, max: 0, bulk: true, ...(threshold === null ? {} : { minResume: threshold }) });
            return "";
          });
          if (reason) skipped.push({ id, reason }); else qualified.push(id);
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          skipped.push({ id, reason: error.message });
        }
      }
      return { qualified, skipped };
    }

    // Everything below is admin-only.
    requireAdmin();
    if (method === "publicAssignment.list") {
      const rows = await definitions.find({}).sort({ archived: 1, createdAt: 1 }).toArray();
      const copies = await instances.find({ assignmentId: { $in: rows.map(row => row._id) } }, { projection: { assignmentId: 1, applicationId: 1, submission: 1, test: 1 } }).toArray();
      // With a batch or schedule, the counts cover only its applicants.
      const narrowed = Object.keys(audienceFilter(p)).length > 0;
      const appBy = narrowed ? new Map((await applications.find({ _id: { $in: copies.map(copy => String(copy.applicationId)) } }, { projection: { batch: 1, schedule: 1 } }).toArray()).map(row => [String(row._id), row])) : null;
      const counts = new Map<string, { sent: number; submitted: number }>();
      for (const copy of copies) {
        if (!rowInScope(copy, scope)) continue;
        if (appBy && !inAudience(appBy.get(String(copy.applicationId)), p)) continue;
        const entry = counts.get(String(copy.assignmentId)) || { sent: 0, submitted: 0 };
        entry.sent++; if (copy.submission?.submittedAt) entry.submitted++;
        counts.set(String(copy.assignmentId), entry);
      }
      return { items: rows.map(row => definitionView(row, counts.get(row._id) || { sent: 0, submitted: 0 })), roles: await roleOptions(), max: PUBLIC_ASSIGNMENT_LIMITS.assignments };
    }
    if (method === "publicAssignment.get") {
      const id = text(p.id);
      return {
        assignment: id ? definitionView(await findDefinition(id)) : null, roles: await roleOptions(),
        defaults: { title: DEFAULT_ASSIGNMENT_TITLE, brief: DEFAULT_ASSIGNMENT_BRIEF, ...PUBLIC_ASSIGNMENT_DEFAULTS, deliverables: DEFAULT_PUBLIC_DELIVERABLES, criteria: DEFAULT_CRITERIA, checklist: DEFAULT_CHECKLIST },
      };
    }
    if (method === "publicAssignment.save") {
      let setup: ReturnType<typeof normalizePublicAssignmentSetup>;
      try { setup = normalizePublicAssignmentSetup(p); }
      catch (error) { if (error instanceof PublicAssignmentConfigError) throw new DomainError("INVALID_REQUEST", error.message); throw error; }
      const id = text(p.id);
      return transact(key, actor, { method, params: p }, async session => {
        const known = new Set((await programs.find({ _id: { $in: setup.programIds }, status: { $ne: "archived" } }, { session, projection: { _id: 1 } }).toArray()).map(row => String(row._id)));
        const missing = setup.programIds.find(programId => !known.has(programId));
        if (missing) throw new DomainError("INVALID_REQUEST", "One of the chosen roles no longer exists or is archived. Reload and choose again.");
        // A role can only send one assignment automatically.
        if (setup.autoSend) {
          const clash = await definitions.findOne({ _id: { $ne: id || "" }, archived: { $ne: true }, autoSend: true, programIds: { $in: setup.programIds } }, { session, projection: { title: 1, programIds: 1 } });
          if (clash) throw new DomainError("CONFLICT", `“${clash.title}” already goes automatically to one of these roles. Turn that off first, or choose other roles.`);
        }
        if (!id) {
          if (await definitions.countDocuments({}, { session }) >= PUBLIC_ASSIGNMENT_LIMITS.assignments) throw new DomainError("INVALID_REQUEST", `Keep at most ${PUBLIC_ASSIGNMENT_LIMITS.assignments} public assignments.`);
          const row: Row = { _id: `PA-${randomUUID()}`, ...setup, archived: false, version: 1, createdAt: now, createdBy: actor.id, createdByName: actor.name, updatedAt: now, updatedBy: actor.id, updatedByName: actor.name };
          await definitions.insertOne(row, { session });
          await auditDecision(audit, session, actor, "publicAssignment.created", row._id, { title: row.title, programIds: row.programIds, autoSend: row.autoSend });
          return definitionView(row);
        }
        const expected = Number(p.expectedVersion);
        const current = await findDefinition(id, session);
        if (!Number.isInteger(expected) || expected !== Number(current.version || 1)) throw new DomainError("CONFLICT", "Someone else changed this assignment. Reload to see their changes, then try again.");
        const changed = Object.keys(setup).filter(field => JSON.stringify((setup as any)[field]) !== JSON.stringify(current[field]));
        const row = await definitions.findOneAndUpdate({ _id: id, version: expected }, { $set: { ...setup, updatedAt: now, updatedBy: actor.id, updatedByName: actor.name }, $inc: { version: 1 } }, { session, returnDocument: "after" });
        if (!row) throw new DomainError("CONFLICT", "Someone else changed this assignment. Reload to see their changes, then try again.");
        await auditDecision(audit, session, actor, "publicAssignment.saved", id, { title: row.title, fields: changed, autoSend: row.autoSend, programIds: row.programIds });
        return definitionView(row);
      });
    }
    if (method === "publicAssignment.archive") {
      const archived = p.archived !== false;
      return transact(key, actor, { method, params: p }, async session => {
        const current = await findDefinition(text(p.id), session);
        if (Boolean(current.archived) === archived) return definitionView(current);
        // Archiving stops automatic sending; links already emailed keep working.
        const row = await definitions.findOneAndUpdate({ _id: current._id }, { $set: { archived, ...(archived ? { autoSend: false } : {}), updatedAt: now, updatedBy: actor.id, updatedByName: actor.name }, $inc: { version: 1 } }, { session, returnDocument: "after" });
        await auditDecision(audit, session, actor, archived ? "publicAssignment.archived" : "publicAssignment.unarchived", current._id, { title: current.title });
        return definitionView(row!);
      });
    }
    if (method === "publicAssignment.previewToken") {
      const definition = await findDefinition(text(p.id));
      const value = newToken(), expiresAt = new Date(now.getTime() + PREVIEW_MINUTES * 60_000);
      await previews.insertOne({ _id: digest(value), assignmentId: definition._id, createdBy: actor.id, expiresAt });
      return { token: value, expiresAt: expiresAt.toISOString() };
    }
    if (method === "publicAssignment.eligible") {
      const definition = await findDefinition(text(p.assignmentId));
      const items = await eligible(definition, scope, undefined, undefined, p);
      return { count: items.length, items, assignmentId: definition._id, title: definition.title };
    }
    if (method === "publicAssignment.send") {
      const chosen = ids(p.applicationIds);
      if (!chosen.length || chosen.length > MAX_SENDS) throw new DomainError("INVALID_REQUEST", `Choose 1 to ${MAX_SENDS} applicants.`);
      return transact(key, actor, { method, params: p }, async session => {
        const definition = await findDefinition(text(p.assignmentId), session);
        if (definition.archived) throw new DomainError("CONFLICT", "This assignment is archived. Restore it before sending it.");
        const items = await eligible(definition, scope, chosen, session, p);
        const found = new Set(items.map(item => item.applicationId));
        const skipped = chosen.filter(id => !found.has(id)).map(applicationId => ({ applicationId, reason: "Already has it, isn't for one of its roles, or the application is closed." }));
        const sent: string[] = [];
        for (const item of items) {
          const row = await createCopy(definition, { _id: item.applicationId, programId: item.programId, program: item.program, name: item.name, email: item.email, test: item.test }, actor.id, session, now);
          await auditDecision(audit, session, actor, "publicAssignment.sent", item.applicationId, { title: definition.title, dueAt: row.dueAt, startBy: row.startBy });
          sent.push(item.applicationId);
        }
        return { sent: sent.length, applicationIds: sent, skipped };
      });
    }
    if (method === "publicAssignment.remind") {
      const chosen = ids(p.ids);
      if (!chosen.length || chosen.length > MAX_SENDS) throw new DomainError("INVALID_REQUEST", "Choose who to remind.");
      return transact(key, actor, { method, params: p }, async session => {
        const rows = await instances.find({ _id: { $in: chosen } }, { session }).toArray();
        const apps = new Map((await applications.find({ _id: { $in: rows.map(row => String(row.applicationId)) } }, { session, projection: { status: 1, batch: 1, schedule: 1 } }).toArray()).map(row => [String(row._id), row]));
        const reminded: string[] = [], skipped: { id: string; reason: string }[] = chosen.filter(id => !rows.some(row => row._id === id)).map(id => ({ id, reason: "Not found." }));
        for (const row of rows) {
          // Never anyone outside the page's batch or schedule.
          if (!inAudience(apps.get(String(row.applicationId)), p)) { skipped.push({ id: row._id, reason: "Not in this batch or schedule." }); continue; }
          const phase = applicantPhase(row, apps.get(String(row.applicationId))?.status, now.getTime());
          const reason = row.submission?.submittedAt ? "Already handed in." : phase !== "open" ? (phase === "not-started" ? "Not started yet: resend the link instead." : "The deadline has passed or the application is closed.")
            : Date.parse(iso(row.lastManualReminderAt)) > now.getTime() - MANUAL_REMINDER_GAP_MS ? "Reminded in the last hour." : "";
          if (reason) { skipped.push({ id: row._id, reason }); continue; }
          await instances.updateOne({ _id: row._id }, { $set: { lastManualReminderAt: nowIso } }, { session });
          await enqueue({ applicationId: String(row.applicationId), status: "public-assignment-reminder", assignmentInstanceId: row._id }, session);
          await auditDecision(audit, session, actor, "publicAssignment.reminded", String(row.applicationId), { title: row.title });
          reminded.push(row._id);
        }
        return { reminded: reminded.length, ids: reminded, skipped };
      });
    }
    if (method === "publicAssignment.extend") {
      const extra = Number(p.hours);
      if (!EXTEND_HOURS.includes(extra)) throw new DomainError("INVALID_REQUEST", `Extend by ${EXTEND_HOURS.join(", ")} hours.`);
      const notify = p.notify === true;
      return transact(key, actor, { method, params: p }, async session => {
        const row = await instances.findOne({ _id: text(p.id) }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Assignment not found.");
        if (row.review?.decision) throw new DomainError("CONFLICT", "This assignment has been reviewed. Reopen it first.");
        // Not started yet ("Start" mode): they get longer to start. Otherwise the deadline moves.
        const field = row.dueAt ? "dueAt" : "startBy";
        const before = iso(row[field]);
        const next = extendedDueAt(before, extra, now.getTime());
        const onTime = Boolean(row.submission?.late) && Date.parse(iso(row.submission?.submittedAt)) <= Date.parse(next);
        await instances.updateOne({ _id: row._id }, { $set: { [field]: next, extendedAt: nowIso, previousDueAt: before, ...(onTime ? { "submission.late": false } : {}) }, $unset: { reminderSentAt: "" } }, { session });
        if (notify) await enqueue({ applicationId: String(row.applicationId), status: "public-assignment-extended", assignmentInstanceId: row._id, dueAt: next }, session);
        await auditDecision(audit, session, actor, "publicAssignment.extended", String(row.applicationId), { title: row.title, from: before, to: next, hours: extra, notify });
        const updated = await instances.findOne({ _id: row._id }, { session });
        return staffRow(updated || row, null, null, now.getTime());
      });
    }
    if (method === "publicAssignment.resend") {
      return transact(key, actor, { method, params: p }, async session => {
        const row = await instances.findOne({ _id: text(p.id) }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Assignment not found.");
        const app = await applicationOf(row, session);
        const phase = applicantPhase(row, app?.status, now.getTime());
        if (phase === "closed" || phase === "reviewed") throw new DomainError("CONFLICT", phase === "closed" ? "The application is closed." : "This assignment has been reviewed.");
        if (phase === "ended" || phase === "start-expired") throw new DomainError("CONFLICT", "The deadline has passed. Give more time first.");
        // A new link is made when the email goes; the links already sent keep working.
        await enqueue({ applicationId: String(row.applicationId), status: "public-assignment-sent", assignmentInstanceId: row._id, resend: "1" }, session);
        await auditDecision(audit, session, actor, "publicAssignment.resent", String(row.applicationId), { title: row.title });
        return staffRow(row, app, null, now.getTime());
      });
    }
    throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
  }

  /** A staff member's 15-minute preview of an assignment as applicants see it (nothing can be handed in). */
  async function previewView(raw: unknown, now: Date) {
    const value = text(raw);
    const grant = TOKEN_RE.test(value) ? await previews.findOne({ _id: digest(value) }) : null;
    const expiresAt = grant?.expiresAt instanceof Date ? grant.expiresAt.getTime() : Date.parse(iso(grant?.expiresAt));
    if (!grant || !(expiresAt > now.getTime())) throw new DomainError("NOT_FOUND", "This preview link has expired. Open a new preview from the dashboard.");
    const definition = await findDefinition(String(grant.assignmentId));
    const role = definition.programIds?.length ? await programs.findOne({ _id: definition.programIds[0] }, { projection: { name: 1 } }) : null;
    const mode = definition.timer?.mode === "start" ? "start" : "sent";
    const sample: Row = {
      _id: "preview", title: definition.title, brief: definition.brief, deliverables: definition.deliverables, checklist: definition.checklist, timer: definition.timer,
      acceptLate: definition.acceptLate, allowChanges: definition.allowChanges, sampleVideo: definition.sampleVideo || null, program: String(role?.name || ""), name: "",
      sentAt: now.toISOString(), dueAt: new Date(now.getTime() + hours(Number(definition.timer?.hours || 24))).toISOString(), startBy: mode === "start" ? new Date(now.getTime() + Number(definition.timer?.startWithinDays || 3) * 86_400_000).toISOString() : null,
    };
    return { ...applicantView(sample, "open", now), phase: "preview", canHandIn: false, canStart: false, previewMode: mode };
  }

  return {
    initialize, seed, assignOnApply, deliveryCheck,
    supports: (method: string) => method.startsWith("publicAssignment."),
    execute,
  };
}
