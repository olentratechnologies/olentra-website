import { applicationScope, createTestDirectory, dataScope, rowInScope, type DataScope, type TestDirectory } from "../../shared/test-scope";
import { listOffers } from "./offer-list";
import { createOfferSchedules } from "./offer-schedules";
import { needsPolicyConfirmation } from "./offer-agreement";
import type { Outbox } from "../outbox/outbox";
import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { can, isAdmin, requirePermission } from "../access/policy";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const newId = (p: string) => `${p}-${randomUUID()}`;
import { auditDecision } from "../audit/decision-audit";
import { dropAccess, linkIsFor, linksWithout, recordProjectDepartures, requireLinkVersion, resolveLink, resolveProjectAudiences } from "./link-audience";
import { checkRoleChange, MAX_PROJECT_LINKS, validateLink } from "./link-input";
import { changeTeamShares, notifyShared, requireResourceTeams, resourceKey } from "./team-links";
import { coveredByProjectEmail, libraryAssignmentRunning, queueProjectEmails } from "./project-emails";
import { createProjectWorkIndexes, isProjectWork, isUntouched, projectWorkDue, PROJECT_WORK, REAL_WORK, syncProjectWork, type HandIn } from "./project-work";
import { markTeamRevocations } from "../github/team-revocations";
export { validateLink } from "./link-input";
import { DEFAULT_ROLE, MAX_ACCESS_DAYS, addDays, effectiveAccess, isRole, validAccessDate } from "../github/repository-roles.mjs";
import { parseGithubRepo } from "../github/github-app";
import { civilToday } from "../programs/schedule.mjs";
import { decisionDeadline, extendedDeadline, formatDeadline, normalizeLeadDays, offerWindowProblem } from "../programs/offer-policy.mjs";
import { mentoringRoleIds, mentorProjectFilter, mentorScope, requireMentorProject, trimProjectForMentor } from "../access/mentor-scope";
import { missingDocuments, type ChecklistItem } from "../onboarding/documents";
import { batchOf, batchParam, inBatch, isKnownBatch, joiningBatchFor } from "../programs/batches";
import { latestDeliveries as readLatestDeliveries } from "./deliveries";
/** The moment an offer stops accepting answers: 11:59 PM IST, `days` calendar days after `fromIso`. */
export const offerDeadline = (fromIso: string, days: number) => decisionDeadline(fromIso, days);
/** Offers without a deadline (sent before expiry existed) never expire. */
export const isOfferExpired = (offer: Record<string, unknown>, nowIso: string) => typeof offer.expiresOn === "string" && offer.expiresOn < nowIso;
const plain = (row: Row) => { const { _id, ...data } = row; return { ...data, id: _id }; };
const required = (value: unknown, label: string, max = 500) => { const v = text(value); if (!v || v.length > max) throw new DomainError("INVALID_REQUEST", `Enter a valid ${label}.`); return v; };
const own = (actor: Principal | null, app: string) => { if (actor?.role !== "intern" || actor.applicationId !== app) throw new DomainError("FORBIDDEN", "This record belongs to another account."); };
const staff = (actor: Principal | null) => { if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required."); };
const day = () => civilToday();
const validDate = (v: unknown) => { const value = text(v), parsed = new Date(value); return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value; };
/** Who a list or bulk action covers: a schedule and a batch, each optional (the request's params). */
type Audience = { schedule?: unknown; batch?: unknown };
const scheduleParam = (value: unknown) => value === "full_time" || value === "part_time" ? value : null;
const validUrl = (value: unknown) => { const v = text(value); if (v) { try { if (!["https:", "http:"].includes(new URL(v).protocol)) throw 0; } catch { throw new DomainError("INVALID_REQUEST", "Use an http or https link."); } } return v; };

/** Days to add to each offer's deadline in a bulk extension. */
function extensionDays(value: unknown) {
  const days = Number(value ?? 3);
  if (!Number.isInteger(days) || days < 1 || days > OFFER_EXTENSION_DAYS) throw new DomainError("INVALID_REQUEST", `Extend by 1 to ${OFFER_EXTENSION_DAYS} days.`);
  return days;
}

function reminderSchedule(days: unknown, assignedOn: string) {
  if (days !== null && (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 30)) {
    throw new DomainError("INVALID_REQUEST", "Choose Off or a reminder delay of 1 to 30 days.");
  }
  return { reminderAfterDays: days, reminderDueAt: days === null ? null : new Date(Date.parse(assignedOn) + days * 86_400_000).toISOString(), reminderVersion: randomUUID() };
}

function projectMarkdown(value: unknown) {
  if (typeof value !== "string" || value.length > 100_000) throw new DomainError("INVALID_REQUEST", "Project plans can contain up to 100,000 characters.");
  return value.trim() ? value : "";
}

/** How a project's interns hand in: the whole project once, or task by task. */
function handInMode(value: unknown): HandIn {
  if (value !== "project" && value !== "tasks") throw new DomainError("INVALID_REQUEST", "Choose how interns submit their work.");
  return value;
}
/** Links beside the main one on a submission (a live site, a document…). */
const MAX_EXTRA_LINKS = 5;
/** Projects copied into a batch in one request. */
const MAX_PROJECT_COPIES = 50;
function submissionLinks(value: unknown, main: string) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) throw new DomainError("INVALID_REQUEST", `Add up to ${MAX_EXTRA_LINKS + 1} links.`);
  const seen = new Set([main]), links: { label: string; url: string }[] = [];
  for (const item of value) {
    const url = validUrl(item?.url);
    if (!url || seen.has(url)) continue;
    if (url.length > 2000) throw new DomainError("INVALID_REQUEST", "That link is too long.");
    seen.add(url); links.push({ label: text(item?.label).replace(/[\r\n]+/g, " ").slice(0, 80), url });
  }
  if (links.length > MAX_EXTRA_LINKS) throw new DomainError("INVALID_REQUEST", `Add up to ${MAX_EXTRA_LINKS + 1} links.`);
  return links;
}

const MAX_TASK_LINKS = 10;
/** A link that exactly one intern can use, so changing it affects nobody else. */
export const onlyFor = (link: any, applicationId: string) => !link?.teamIds && link?.visibleToInterns !== false && Array.isArray(link?.members) && link.members.length === 1 && link.members[0] === applicationId;
/** Selected interns must be on the project team. */
function requireTeamMembers(link: { members?: string[] }, team: string[]) {
  if (Array.isArray(link.members) && link.members.some((id: string) => !team.includes(id))) throw new DomainError("CONFLICT", "Choose interns who are on this project team.");
}
function validateTaskLinks(value: unknown) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_TASK_LINKS) throw new DomainError("INVALID_REQUEST", `Add up to ${MAX_TASK_LINKS} links to a task.`);
  return value.map((link: any) => ({ id: typeof link?.id === "string" && /^LNK-[\w-]{1,64}$/.test(link.id) ? link.id : newId("LNK"), ...validateLink({ ...link, members: undefined, role: undefined }) }));
}
/**
 * What an intern may see of a link list: no staff-only links, and only their own repository
 * access: its state, their role, and the last day of access.
 */
export function internLinks(links: unknown, applicationId: string, today = civilToday()) {
  if (!Array.isArray(links)) return [];
  return links.filter((link: any) => linkIsFor(link, applicationId)).map(({ access, members, teamIds, resolvedMemberIds, audienceVersion, overrides, role, ...link }: any) => {
    if (link.kind !== "repository") return link;
    const mine = effectiveAccess({ ...link, members, overrides, role }, applicationId, today);
    const automatic = link.github?.installed === true, recorded = access?.[applicationId];
    // Where the dashboard manages access, only what the GitHub sync recorded counts, not a note made by hand.
    const status = automatic && recorded?.source !== "github" ? undefined : recorded?.status;
    const myAccess = mine.paused ? "paused" : mine.ended ? "ended" : ["granted", "invited"].includes(status) ? status : "pending";
    return { ...link, myAccess, myRole: mine.githubRole, ...(mine.until ? { myUntil: mine.until } : {}), automatic };
  });
}
/** One onboarding reminder per intern per day; one click reminds at most this many. */
const ONBOARDING_REMINDER_GAP_MS = 24 * 3600_000;
const MAX_ONBOARDING_REMINDERS = 500;
/** One "Approve selected" request handles this many; the dashboard sends bigger selections in chunks. */
const MAX_ONBOARDING_APPROVALS = 100;
const MAX_BULK_REVIEWS = 100;
/** The email log names entries after the automated email. */
const ONBOARDING_REMINDER_LABEL = "Onboarding reminder";
/** One extended-offer email per offer per 10 minutes (double-click safety); one click extends at most this many. */
const OFFER_EXTENSION_GAP_MS = 10 * 60_000;
const MAX_OFFER_EXTENSIONS = 500;
const OFFER_EXTENSION_DAYS = 30;
const OFFER_EXTENDED_LABEL = "Extended offer";
const OFFER_EXPIRED_LABEL = "Offer expired";
const MAX_EXPIRY_NOTICES = 500;

export function createLifecycle({ collection, transact, outbox, onResumeChanged, tests = createTestDirectory(collection("applications")) }: { collection: (name: string) => Collection<Row>; transact: Tx; outbox: Pick<Outbox, "enqueue" | "enqueueMany">; onResumeChanged?: (applicationId: string, fileId: string, session: ClientSession) => Promise<void>; tests?: TestDirectory }) {
  const applications = collection("applications"), accounts = collection("accounts"), programs = collection("programs"), settings = collection("settings"), files = collection("files");
  /** A project's role, by id (or, from older clients, by name). Draft roles have no interns yet. */
  const projectRole = async (input: Record<string, any>, opts: Record<string, unknown>) => {
    const programId = text(input.programId), name = text(input.program);
    if (!programId && !name) return null;
    const role = await programs.findOne(programId ? { _id: programId } : { name }, { ...opts, projection: { name: 1, status: 1 } });
    return role && role.status !== "draft" ? role : null;
  };
  const audit = collection("staff_audit");
  const events = collection("events"), notifications = collection("notifications"), activity = collection("activity"), offers = collection("offers"), onboarding = collection("onboarding"), interns = collection("interns"), projects = collection("projects"), tasks = collection("tasks"), submissions = collection("submissions"), certificates = collection("certificates"), interviews = collection("interviews");
  const plans = collection("project_plans");
  const schedules = createOfferSchedules(collection);
  const names = new Set(["offer.list", "task.createMany", "project.link.shareTeam", "project.link.unshareTeam", "project.link.save", "project.link.delete", "project.link.access", "project.link.overrides", "project.link.members", "project.link.history", "project.removeMember", "offer.enrollDirect", "offer.preview", "offer.versions", "offer.revise", "offer.revision.accept", "offer.revision.decline", "offer.revision.withdraw","intern.assignMentor", "onboarding.document", "onboarding.reviewDocument", "offer.remind", "onboarding.pending", "onboarding.remind", "onboarding.remindAll", "onboarding.reviewQueue", "onboarding.approveMany", "offer.extendable", "offer.extendMany", "offer.expiredNotices", "offer.notifyExpired", "offer.extend", "application.withdraw", "interview.cancel", "offer.send", "offer.accept", "offer.decline", "onboarding.save", "onboarding.submit", "onboarding.approve", "profile.update", "project.plan.get", "project.plan.save", "project.create", "project.copyMany", "project.assign", "project.update", "project.delete", "task.remind", "task.create", "task.update", "task.delete", "task.start", "submission.create", "submission.review", "submission.reviewMany", "intern.update", "certificate.generate", "interview.schedule"]);
  const emailProject = (projectId: string, applicationIds: string[], session: ClientSession) =>
    queueProjectEmails(collection, (payload, tx) => outbox.enqueue("applicantStatus", payload, tx), projectId, applicationIds, session);
  async function initialize() {
    await Promise.all([
      schedules.initialize(),
      offers.createIndex({ applicationId: 1 }, { unique: true }),
      onboarding.createIndex({ applicationId: 1 }, { unique: true }),
      interns.createIndex({ applicationId: 1 }, { unique: true }),
      tasks.createIndex({ applicationId: 1, status: 1, required: 1 }),
      tasks.createIndex({ projectId: 1, applicationId: 1 }),
      submissions.createIndex({ taskId: 1, version: 1 }, { unique: true }),
      submissions.createIndex({ submittedOn: -1 }),
      submissions.createIndex({ applicationId: 1, submittedOn: -1 }),
      certificates.createIndex({ internId: 1 }, { unique: true }),
      certificates.createIndex({ applicationId: 1 }),
      // Public certificate checks look a certificate up by its number.
      // Partial, so older rows without a number are skipped. Queries must say `$type: "string"` for MongoDB to use it.
      certificates.createIndex({ certificateNumber: 1 }, { unique: true, partialFilterExpression: { certificateNumber: { $type: "string" } } }),
      interviews.createIndex({ applicationId: 1 }, { unique: true }),
      projects.createIndex({ team: 1 }),
      tasks.createIndex({ status: 1, reminderDueAt: 1 }),
      createProjectWorkIndexes(collection),
    ]);
  }
  /**
   * Interns who accepted an offer but haven't submitted onboarding (no form yet, or a draft),
   * and are still on track to intern: the application wasn't closed and the internship isn't over.
   */
  async function pendingOnboarding(who: Audience = {}, ids?: string[], session?: ClientSession, scope: DataScope | "any" = "real") {
    const opts = session ? { session } : {};
    const accepted = await offers.find({ status: "Accepted", ...(ids ? { applicationId: { $in: ids } } : {}) }, { ...opts, projection: { applicationId: 1, startOn: 1, onboardingReminderAt: 1, route: 1 } }).limit(20_000).toArray();
    const appIds = accepted.map(row => String(row.applicationId));
    const [apps, forms, internRows, delivery] = await Promise.all([
      applications.find({ _id: { $in: appIds } }, { ...opts, projection: { name: 1, email: 1, schedule: 1, status: 1, test: 1, batch: 1 } }).toArray(),
      onboarding.find({ applicationId: { $in: appIds } }, { ...opts, projection: { applicationId: 1, status: 1 } }).toArray(),
      interns.find({ applicationId: { $in: appIds } }, { ...opts, projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
      latestDeliveries("onboarding-reminder", ONBOARDING_REMINDER_LABEL, appIds, session),
    ]);
    const cutoff = Date.now() - ONBOARDING_REMINDER_GAP_MS;
    const appBy = new Map(apps.map(row => [String(row._id), row])), formBy = new Map(forms.map(row => [String(row.applicationId), row])), internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
    const wanted = scheduleParam(who.schedule), batch = batchParam(who.batch);
    return accepted.flatMap(offer => {
      const applicationId = String(offer.applicationId), app = appBy.get(applicationId), form = formBy.get(applicationId), intern = internBy.get(applicationId);
      if (!app || !app.email || ["Withdrawn", "Declined", "Rejected"].includes(String(app.status))) return [];
      if (!rowInScope(app, scope)) return [];
      if (intern && intern.status !== "Active") return [];
      if (form && ["Submitted", "Approved"].includes(String(form.status))) return [];
      if (wanted && app.schedule !== wanted) return [];
      if (!inBatch(batch, app, intern)) return [];
      const lastReminderAt = typeof offer.onboardingReminderAt === "string" ? offer.onboardingReminderAt : null;
      const lastDelivery = delivery.get(applicationId) ?? null;
      // A reminder that failed can be sent again straight away; otherwise once a day.
      const remindedRecently = Date.parse(lastReminderAt || "") > cutoff && lastDelivery?.status !== "failed";
      return [{ applicationId, name: String(app.name || ""), email: String(app.email), scheduleId: String(app.schedule || ""), startOn: typeof offer.startOn === "string" ? offer.startOn : null, onboardingStatus: form ? String(form.status) : "Not started", lastReminderAt, remindedRecently, delivery: lastDelivery }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  /** How each person's latest email of this kind went: the email queue keeps a week of rows, the email log keeps final results. */
  async function latestDeliveries(status: string, label: string, appIds: string[], session?: ClientSession) {
    return readLatestDeliveries(collection, status, label, appIds, session);
  }
  /**
   * Offers nobody answered (Open, or past the deadline), each with the deadline `days` more days would give
   * and why that can't be done, if it can't. Accepted, declined and withdrawn offers aren't included.
   */
  async function extendableOffers(days: number, who: Audience = {}, ids?: string[], session?: ClientSession, scope: DataScope | "any" = "real") {
    const opts = session ? { session } : {};
    const now = new Date().toISOString();
    const [open, config] = await Promise.all([
      offers.find({ status: "Sent", ...(ids ? { applicationId: { $in: ids } } : {}) }, { ...opts, projection: { applicationId: 1, startOn: 1, expiresOn: 1, route: 1, lastExtendedAt: 1 } }).limit(20_000).toArray(),
      settings.findOne({ _id: "program" }, opts),
    ]);
    const leadDays = normalizeLeadDays(config?.onboardingLeadDays);
    const appIds = open.map(row => String(row.applicationId));
    const [apps, delivery] = await Promise.all([
      applications.find({ _id: { $in: appIds } }, { ...opts, projection: { name: 1, email: 1, schedule: 1, status: 1, test: 1, batch: 1 } }).toArray(),
      latestDeliveries("offer-extended", OFFER_EXTENDED_LABEL, appIds, session),
    ]);
    const appBy = new Map(apps.map(row => [String(row._id), row]));
    const wanted = scheduleParam(who.schedule), batch = batchParam(who.batch);
    const cutoff = Date.parse(now) - OFFER_EXTENSION_GAP_MS;
    return open.flatMap(offer => {
      const applicationId = String(offer.applicationId), app = appBy.get(applicationId);
      if (!app || !app.email || ["Withdrawn", "Declined", "Rejected", "Joined"].includes(String(app.status))) return [];
      if (!rowInScope(app, scope)) return [];
      if (wanted && app.schedule !== wanted) return [];
      // An unanswered offer means they haven't joined, so their batch is the one they applied in.
      if (!inBatch(batch, app)) return [];
      const expiresOn = typeof offer.expiresOn === "string" ? offer.expiresOn : null;
      const newExpiresOn = extendedDeadline(expiresOn, days, now);
      const lastExtendedAt = typeof offer.lastExtendedAt === "string" ? offer.lastExtendedAt : null;
      let blocked: string | null = null;
      if (offer.route === "instant") blocked = "Instant offers stay open until the start date. Use Revise schedule instead.";
      else if (!expiresOn) blocked = "This offer has no deadline, so it never expires.";
      else if (typeof offer.startOn === "string" && offerWindowProblem({ startOn: offer.startOn, deadlineIso: newExpiresOn, leadDays })) blocked = `Too close to the start date (${leadDays}-day onboarding lead time). Use Revise schedule to move it.`;
      else if (Date.parse(lastExtendedAt || "") > cutoff) blocked = "Extended in the last 10 minutes.";
      return [{ applicationId, name: String(app.name || ""), email: String(app.email), scheduleId: String(app.schedule || ""), startOn: typeof offer.startOn === "string" ? offer.startOn : null, state: expiresOn && expiresOn <= now ? "Expired" : "Open", expiresOn, newExpiresOn, blocked, lastExtendedAt, delivery: delivery.get(applicationId) ?? null }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  /**
   * Offers whose deadline passed with no answer, however long ago, and whether each candidate has
   * been told (the automatic "Offer expired" email or an earlier click). A failed email can be resent.
   */
  async function expiredOffers(who: Audience = {}, ids?: string[], session?: ClientSession, scope: DataScope | "any" = "real") {
    const opts = session ? { session } : {};
    const now = new Date().toISOString();
    const rows = await offers.find({ status: "Sent", expiresOn: { $type: "string", $lte: now }, ...(ids ? { applicationId: { $in: ids } } : {}) }, { ...opts, projection: { applicationId: 1, expiresOn: 1, startOn: 1, expiredNoticeFor: 1, expiredNoticeAt: 1, route: 1 } }).limit(20_000).toArray();
    const appIds = rows.map(row => String(row.applicationId));
    const [apps, delivery] = await Promise.all([
      applications.find({ _id: { $in: appIds } }, { ...opts, projection: { name: 1, email: 1, schedule: 1, status: 1, test: 1, batch: 1 } }).toArray(),
      latestDeliveries("offer-expired", OFFER_EXPIRED_LABEL, appIds, session),
    ]);
    const appBy = new Map(apps.map(row => [String(row._id), row]));
    const wanted = scheduleParam(who.schedule), batch = batchParam(who.batch);
    return rows.flatMap(offer => {
      const applicationId = String(offer.applicationId), app = appBy.get(applicationId);
      if (!app || !app.email || ["Withdrawn", "Declined", "Rejected", "Joined"].includes(String(app.status))) return [];
      if (!rowInScope(app, scope)) return [];
      if (wanted && app.schedule !== wanted) return [];
      // Not joined, so the batch they applied in.
      if (!inBatch(batch, app)) return [];
      const latest = delivery.get(applicationId) ?? null;
      const told = offer.expiredNoticeFor === offer.expiresOn;
      const blocked = latest?.status === "queued" || latest?.status === "retrying" ? "The email is already on its way." : null;
      // Told and not failed: nothing more to send. A failed one can go again.
      const notified = told && latest?.status !== "failed" && latest?.status !== "skipped" && !blocked;
      return [{ applicationId, name: String(app.name || ""), email: String(app.email), scheduleId: String(app.schedule || ""), expiresOn: String(offer.expiresOn), startOn: typeof offer.startOn === "string" ? offer.startOn : null, notified, notifiedAt: told && typeof offer.expiredNoticeAt === "string" ? offer.expiredNoticeAt : null, blocked, delivery: latest }];
    }).sort((a, b) => b.expiresOn.localeCompare(a.expiresOn));
  }
  /**
   * Everyone waiting for an admin to approve onboarding: submitted forms of interns who accepted an
   * offer (and directly-joined interns whose documents aren't signed off), with their details,
   * documents and whether one click can approve them.
   */
  async function onboardingQueue(who: Audience = {}, ids?: string[], scope: DataScope | "any" = "real") {
    const [forms, config] = await Promise.all([
      onboarding.find({ status: { $in: ["Submitted", "Draft"] }, ...(ids ? { applicationId: { $in: ids } } : {}) }).limit(20_000).toArray(),
      settings.findOne({ _id: "program" }, { projection: { onboardingDocuments: 1 } }),
    ]);
    const checklist = (config?.onboardingDocuments || []) as ChecklistItem[];
    const appIds = forms.map(row => String(row.applicationId));
    const [apps, acceptedOffers, internRows] = await Promise.all([
      applications.find({ _id: { $in: appIds } }, { projection: { name: 1, email: 1, schedule: 1, status: 1, program: 1, college: 1, test: 1, batch: 1 } }).toArray(),
      offers.find({ applicationId: { $in: appIds }, status: "Accepted" }, { projection: { applicationId: 1, startOn: 1, endOn: 1, route: 1, currentVersion: 1, "policy.digest": 1, "policyAcceptance.digest": 1, "policyAcceptance.version": 1 } }).toArray(),
      interns.find({ applicationId: { $in: appIds } }, { projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
    ]);
    const appBy = new Map(apps.map(row => [String(row._id), row])), offerBy = new Map(acceptedOffers.map(row => [String(row.applicationId), row])), internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
    const wanted = scheduleParam(who.schedule), batch = batchParam(who.batch);
    const today = day();
    const items = forms.flatMap(form => {
      const applicationId = String(form.applicationId), app = appBy.get(applicationId), offer = offerBy.get(applicationId), intern = internBy.get(applicationId);
      if (!app || !offer) return [];
      if (!rowInScope(app, scope)) return [];
      // Formal offers: waiting once the form is submitted. Direct/instant joins: already interning, documents still to sign off.
      const joinedPending = app.status === "Joined" && intern?.status === "Active";
      if (!(app.status === "Selected" && form.status === "Submitted") && !joinedPending) return [];
      if (wanted && app.schedule !== wanted) return [];
      if (!inBatch(batch, app, intern)) return [];
      const documents = (form.documents || {}) as Record<string, any>;
      const missing = checklist.filter(item => item.required && !documents[item.id]).map(item => item.label);
      const pendingDocs = checklist.filter(item => documents[item.id] && documents[item.id].status !== "Approved").map(item => item.id);
      const changesRequested = checklist.filter(item => documents[item.id]?.status === "Changes requested").map(item => item.label);
      const startPassed = !joinedPending && typeof offer.startOn === "string" && offer.startOn < today;
      const blocked = needsPolicyConfirmation(offer) ? "Waiting for the intern to confirm the offer policies."
        : missing.length ? `Missing: ${missing.join(", ")}.`
        : changesRequested.length ? `Waiting for a new upload: ${changesRequested.join(", ")}.`
        : startPassed ? "The start date has passed. Use Revise schedule first." : null;
      return [{
        applicationId, name: String(app.name || ""), email: String(app.email || ""), scheduleId: String(app.schedule || ""), program: String(app.program || ""),
        startOn: typeof offer.startOn === "string" ? offer.startOn : null, route: String(offer.route || "formal"), joined: joinedPending,
        submittedOn: typeof form.submittedOn === "string" ? form.submittedOn : null,
        details: { phone: form.phone || "", college: form.college || app.college || "", location: form.location || "", skills: Array.isArray(form.skills) ? form.skills : [], resumeAttachmentId: form.resumeAttachmentId || "", acknowledged: Boolean(form.acknowledged) },
        documents, missing, pendingDocs: changesRequested.length ? [] : pendingDocs, blocked, ready: !blocked,
      }];
    }).sort((a, b) => a.name.localeCompare(b.name));
    return Object.assign(items, { checklist });
  }
  async function active(applicationId: string, session: ClientSession) {
    const intern = await interns.findOne({ applicationId, status: "Active" }, { session });
    if (!intern) throw new DomainError("CONFLICT", "An active internship is required.");
    return intern;
  }
  async function touch(intern: Row, session: ClientSession) { await interns.updateOne({ _id: intern._id, status: "Active" }, { $inc: { revision: 1 } }, { session }); }
  /** A test project (made in Test mode, or with test members) only ever has test accounts on it; a real one only real interns. */
  /** The batch chosen for a project: an existing one, or "" for none. */
  async function projectBatch(value: unknown, opts: any) {
    const batch = text(value).slice(0, 120);
    if (batch && !await isKnownBatch({ applications, interns, settings }, batch, opts)) throw new DomainError("INVALID_REQUEST", "Choose an existing batch.");
    return batch;
  }
  /** The one batch everyone on a new project is in, or "" when they're from several (or there's nobody). */
  async function sharedBatch(team: string[], opts: any) {
    if (!team.length) return "";
    const batches = new Set((await interns.find({ applicationId: { $in: team } }, opts).toArray()).map(row => text(row.batch)));
    return batches.size === 1 ? [...batches][0]! : "";
  }
  async function projectIsTest(project: Row) {
    if (project.test === true) return true;
    const testIds = await tests.ids();
    return (project.team || []).some((id: string) => testIds.has(String(id)));
  }
  async function validateTeam(team: unknown, session: ClientSession, test = false) {
    if (!Array.isArray(team) || team.length > 100 || team.some(v => typeof v !== "string" || !v)) throw new DomainError("INVALID_REQUEST", "Choose a valid project team.");
    const ids = [...new Set(team as string[])];
    if ((await tests.keep(ids, test ? "test" : "real")).length !== ids.length) throw new DomainError("CONFLICT", test ? "A test project's team can only have test accounts." : "Test accounts can't join real projects. Use Test mode.");
    // One read and one write for the whole team, instead of two per member.
    const activeCount = await interns.countDocuments({ applicationId: { $in: ids }, status: "Active" }, { session });
    if (activeCount !== ids.length) throw new DomainError("CONFLICT", "An active internship is required.");
    if (ids.length) await interns.updateMany({ applicationId: { $in: ids }, status: "Active" }, { $inc: { revision: 1 } }, { session });
    return ids;
  }
  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    if (method === "project.link.history") {
      // Who changed access to one repository link, and what the GitHub sync did about it.
      staff(actor);
      if (!can(actor, "projects.read")) throw new DomainError("FORBIDDEN", "Project access is required.");
      const projectId = required(p.projectId, "project"), linkId = required(p.linkId, "link", 100);
      const raw = await projects.findOne({ _id: projectId }, { projection: { links: 1, team: 1, teamIds: 1 } });
      const scope = await mentorScope(actor, interns);
      requireMentorProject(raw, scope);
      const [project] = await resolveProjectAudiences(raw ? [raw] : [], collection, undefined, scope);
      const link = (project?.links || []).find((item: any) => item.id === linkId);
      if (!project || !link) throw new DomainError("NOT_FOUND", "This link was removed. Reopen the project to see the latest links.");
      const repo = link.kind === "repository" ? parseGithubRepo(link.url) : null;
      const team: string[] = (project.team || []).filter((id: string) => linkIsFor(link, id) && (!scope || scope.includes(id)));
      const [own, synced] = await Promise.all([
        audit.find({ targetId: projectId, "detail.linkId": linkId }).sort({ createdAt: -1 }).limit(50).toArray(),
        repo ? audit.find({ targetId: `${repo.owner}/${repo.repo}`, action: { $regex: "^github\\." } }).sort({ createdAt: -1 }).limit(100).toArray() : [],
      ]);
      // A repository shared by several projects: show only this team's interns.
      const relevant = synced.filter((row: any) => !row.detail?.applicationId || team.includes(row.detail.applicationId));
      const items = [...own, ...relevant].sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 50)
        .map((row: any) => ({ id: row._id, action: row.action, actorName: row.actorName || "", detail: row.detail || {}, createdAt: new Date(row.createdAt).toISOString() }));
      return { items };
    }
    if (method === "project.plan.get") {
      if (!actor || (actor.role === "company" ? !can(actor, "projects.read") : actor.role !== "intern" || !actor.applicationId)) throw new DomainError("FORBIDDEN", "Project access is required.");
      const [project] = await projects.aggregate([
        { $match: { _id: required(p.projectId, "project"), ...(actor.role === "intern" ? { team: actor.applicationId, planHidden: { $ne: true } } : {}) } },
        { $lookup: { from: plans.collectionName, localField: "_id", foreignField: "_id", as: "plan" } },
        { $project: { planHidden: 1, team: 1, plan: { $arrayElemAt: ["$plan", 0] } } },
      ]).toArray();
      if (!project) throw new DomainError("NOT_FOUND", "Project unavailable.");
      if (actor.role === "company") requireMentorProject(project, await mentorScope(actor, interns));
      return { markdown: project.plan?.markdown ?? "", revision: project.plan?.revision ?? 0, ...(actor.role === "intern" ? {} : { visibleToInterns: project.planHidden !== true }) };
    }
    if (method === "offer.list") return listOffers(collection, p, isAdmin(actor), await tests.idFilter(dataScope(p, actor)));
    if (method === "onboarding.reviewQueue") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to review onboarding.");
      const items = await onboardingQueue(p, undefined, dataScope(p, actor));
      return { count: items.length, ready: items.filter(item => item.ready).length, checklist: items.checklist, items };
    }
    if (method === "onboarding.approveMany") {
      // Each intern goes through the normal single-intern steps (document review, then approval),
      // each in its own transaction, so emails, intern creation and audit are exactly the same.
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to approve onboarding.");
      const chosen = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : [];
      if (!chosen.length || chosen.length > MAX_ONBOARDING_APPROVALS || key.length > 100) throw new DomainError("INVALID_REQUEST", `Choose up to ${MAX_ONBOARDING_APPROVALS} interns to approve.`);
      // Chosen by ID in any schedule (as before), but never outside the page's batch.
      const queue = new Map((await onboardingQueue({ batch: p.batch }, chosen, dataScope(p, actor))).map(item => [item.applicationId, item]));
      const approved: string[] = [], skipped: { applicationId: string; reason: string }[] = [];
      for (const [index, applicationId] of chosen.entries()) {
        const item = queue.get(applicationId);
        if (!item) { skipped.push({ applicationId, reason: "Onboarding isn't waiting for approval." }); continue; }
        if (!item.ready) { skipped.push({ applicationId, reason: item.blocked || "Not ready to approve." }); continue; }
        try {
          for (const docId of item.pendingDocs) await execute("onboarding.reviewDocument", { applicationId, docId, decision: "Approved" }, actor, `${key}-${index}-doc-${docId}`);
          await execute("onboarding.approve", { applicationId }, actor, `${key}-${index}-approve`);
          approved.push(applicationId);
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          skipped.push({ applicationId, reason: error.message });
        }
      }
      return { approved: approved.length, applicationIds: approved, skipped };
    }
    if (method === "submission.reviewMany") {
      // One decision and message for several interns. Each goes through the normal single review in its
      // own transaction, so emails, notifications and limits are the same and one problem never stops the rest.
      staff(actor);
      const asked: any[] = Array.isArray(p.items) ? p.items : [], seen = new Map<string, number>();
      for (const item of asked) if (typeof item?.taskId === "string" && item.taskId && Number.isSafeInteger(item.version) && item.version > 0) seen.set(item.taskId, item.version);
      if (!seen.size || seen.size > MAX_BULK_REVIEWS || seen.size !== asked.length || key.length > 100) throw new DomainError("INVALID_REQUEST", `Choose up to ${MAX_BULK_REVIEWS} submissions to review.`);
      if (!["Approved", "Changes requested"].includes(p.decision)) throw new DomainError("INVALID_REQUEST", "Choose a review decision.");
      if (p.decision === "Changes requested" && !text(p.feedback)) throw new DomainError("INVALID_REQUEST", "Explain the requested changes.");
      const versions = new Map((await submissions.find({ taskId: { $in: [...seen.keys()] } }, { projection: { taskId: 1, version: 1, applicationId: 1 } }).toArray()).map(row => [`${row.taskId}:${row.version}`, row]));
      const reviewed: string[] = [], skipped: { taskId: string; reason: string }[] = [];
      for (const [index, [taskId, version]] of [...seen].entries()) {
        // The version the reviewer was looking at: if the intern has sent another since, the single review refuses this one.
        const submission = versions.get(`${taskId}:${version}`);
        if (!submission || !await tests.inScope(String(submission.applicationId), dataScope(p, actor))) { skipped.push({ taskId, reason: "This submission is no longer available." }); continue; }
        try {
          await execute("submission.review", { id: String(submission._id), decision: p.decision, feedback: p.feedback }, actor, `${key}-${index}`);
          reviewed.push(taskId);
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          skipped.push({ taskId, reason: error.message });
        }
      }
      return { reviewed: reviewed.length, taskIds: reviewed, skipped };
    }
    if (method === "onboarding.pending") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to see pending onboarding.");
      const items = await pendingOnboarding(p, undefined, undefined, dataScope(p, actor));
      return { count: items.length, items };
    }
    if (method === "offer.expiredNotices") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to notify expired offers.");
      const items = await expiredOffers(p, undefined, undefined, dataScope(p, actor));
      return { count: items.length, pending: items.filter(item => !item.notified && !item.blocked).length, items };
    }
    if (method === "offer.extendable") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to extend offers.");
      const items = await extendableOffers(extensionDays(p.days), p, undefined, undefined, dataScope(p, actor));
      return { count: items.length, items };
    }
    if (["offer.preview", "offer.versions"].includes(method)) return schedules.execute(method, p, actor);
    return transact(key, actor, { method, params: p }, async session => {
      let submissionProjectId = "", wholeProject = false;
      // Tasks a library assignment creates: the intern gets one "new project" email when it finishes, not one per task.
      let quiet = false;
      const result = await (async () => {
      const opts = { session }, now = new Date().toISOString();
      if (schedules.supports(method)) return schedules.execute(method, p, actor, session);
      if (method === "offer.remind") {
        if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to send offer reminders.");
        const applicationId = required(p.applicationId, "application");
        const offer = await offers.findOne({ applicationId, status: "Sent", expiresOn: { $gt: now } }, opts);
        if (!offer) return { queued: false, reason: "This candidate has no open offer." };
        const version = Number(offer.currentVersion || 1);
        const finalDay = Date.parse(offer.expiresOn) <= Date.parse(now) + 86_400_000;
        const covered = finalDay && offer.reminderSentFor === offer.expiresOn && (offer.reminderSentVersion ?? version) === version;
        // "force" is an admin's deliberate second reminder on the final day; it still can't be repeated within 10 minutes.
        const force = p.force === true;
        if (covered && !force) return { queued: false, covered: true, reason: "This candidate already got the 24-hour deadline reminder for this offer." };
        if (force && Date.parse(offer.lastManualReminderAt) >= Date.parse(now) - 10 * 60_000) {
          return { queued: false, reason: "A reminder was sent in the last 10 minutes. Wait a little before sending another." };
        }
        if (!force && Date.parse(offer.lastReminderQueuedAt) >= Date.parse(now) - 2000) return { queued: false, reason: "A reminder has already been queued for this offer." };
        await offers.updateOne({ _id: offer._id }, { $set: { lastReminderQueuedAt: now, lastManualReminderAt: now, ...(finalDay ? { reminderSentFor: offer.expiresOn, reminderSentVersion: version } : {}) } }, opts);
        await outbox.enqueue("applicantStatus", { applicationId, status: "offer-manual-reminder", offerVersion: String(version), offerSnapshot: JSON.stringify({ ...offer, version }) }, session);
        if (covered) await auditDecision(audit, session, actor, "offer.reminder.resent", applicationId, { expiresOn: offer.expiresOn, version });
        return { queued: true, applicationId };
      }
      if (method === "onboarding.remind" || method === "onboarding.remindAll") {
        if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to send onboarding reminders.");
        const all = method === "onboarding.remindAll";
        const applicationId = all ? "" : required(p.applicationId, "application");
        // remindAll may name the interns to remind; otherwise it reminds everyone pending.
        const chosen = all && Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : null;
        if (chosen && (!chosen.length || chosen.length > MAX_ONBOARDING_REMINDERS)) throw new DomainError("INVALID_REQUEST", "Choose who to remind.");
        // Everyone (or a chosen group) in the current mode; one person picked by ID in either mode.
        const pending = await pendingOnboarding(all ? p : {}, all ? chosen ?? undefined : [applicationId], session, all ? dataScope(p, actor) : "any");
        if (!all && !pending.length) return { queued: 0, skipped: 0, reason: "This intern has no onboarding left to submit." };
        const due = pending.filter(item => !item.remindedRecently).slice(0, MAX_ONBOARDING_REMINDERS);
        for (const item of due) {
          await offers.updateOne({ applicationId: item.applicationId, status: "Accepted" }, { $set: { onboardingReminderAt: now } }, opts);
          await outbox.enqueue("applicantStatus", { applicationId: item.applicationId, status: "onboarding-reminder" }, session);
          await auditDecision(audit, session, actor, "onboarding.reminded", item.applicationId);
        }
        const skipped = pending.length - due.length;
        if (!all && !due.length) return { queued: 0, skipped, reason: "This intern was already reminded in the last 24 hours." };
        return { queued: due.length, skipped, applicationIds: due.map(item => item.applicationId) };
      }
      if (method === "offer.notifyExpired") {
        if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to notify expired offers.");
        const chosen = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : [];
        if (!chosen.length || chosen.length > MAX_EXPIRY_NOTICES) throw new DomainError("INVALID_REQUEST", "Choose who to notify.");
        const items = await expiredOffers(p, chosen, session, dataScope(p, actor));
        const found = new Set(items.map(item => item.applicationId));
        const skipped: { applicationId: string; reason: string }[] = chosen.filter(id => !found.has(id)).map(applicationId => ({ applicationId, reason: "This offer isn't expired, or was answered or extended." }));
        const notified: string[] = [];
        for (const item of items) {
          if (item.blocked) { skipped.push({ applicationId: item.applicationId, reason: item.blocked }); continue; }
          if (item.notified) { skipped.push({ applicationId: item.applicationId, reason: "Already told their offer expired." }); continue; }
          const offer = await offers.findOneAndUpdate({ applicationId: item.applicationId, status: "Sent", expiresOn: item.expiresOn }, { $set: { expiredNoticeFor: item.expiresOn, expiredNoticeAt: now } }, { ...opts, returnDocument: "after" });
          if (!offer) { skipped.push({ applicationId: item.applicationId, reason: "This offer changed. Refresh and try again." }); continue; }
          const version = Number(offer.currentVersion || 1);
          await outbox.enqueue("applicantStatus", { applicationId: item.applicationId, status: "offer-expired", offerVersion: String(version), offerSnapshot: JSON.stringify({ ...offer, version }) }, session);
          await auditDecision(audit, session, actor, "offer.expiryNotified", item.applicationId, { expiresOn: item.expiresOn });
          notified.push(item.applicationId);
        }
        return { notified: notified.length, applicationIds: notified, skipped };
      }
      if (method === "offer.extendMany") {
        if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required to extend offers.");
        const days = extensionDays(p.days);
        const chosen = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : [];
        if (!chosen.length || chosen.length > MAX_OFFER_EXTENSIONS) throw new DomainError("INVALID_REQUEST", "Choose whose offers to extend.");
        const items = await extendableOffers(days, p, chosen, session, dataScope(p, actor));
        const found = new Set(items.map(item => item.applicationId));
        const skipped: { applicationId: string; reason: string }[] = chosen.filter(id => !found.has(id)).map(applicationId => ({ applicationId, reason: "This offer was already answered or withdrawn." }));
        const extended: string[] = [];
        for (const item of items) {
          if (item.blocked) { skipped.push({ applicationId: item.applicationId, reason: item.blocked }); continue; }
          const offer = await offers.findOneAndUpdate(
            { applicationId: item.applicationId, status: "Sent", expiresOn: item.expiresOn },
            { $set: { expiresOn: item.newExpiresOn, extendedOn: now, lastExtendedAt: now, previousExpiresOn: item.expiresOn }, $unset: { reminderSentFor: "" } },
            { ...opts, returnDocument: "after" },
          );
          if (!offer) { skipped.push({ applicationId: item.applicationId, reason: "This offer changed while extending. Try again." }); continue; }
          await applications.updateOne({ _id: item.applicationId }, { $push: { history: { id: newId("HST"), title: "Offer extended", detail: `You now have until ${formatDeadline(item.newExpiresOn)} to decide.`, date: now } } as any }, opts);
          const version = Number(offer.currentVersion || 1);
          await outbox.enqueue("applicantStatus", { applicationId: item.applicationId, status: "offer-extended", offerVersion: String(version), offerSnapshot: JSON.stringify({ ...offer, version }) }, session);
          await auditDecision(audit, session, actor, "offer.extended", item.applicationId, { from: item.expiresOn, to: item.newExpiresOn, days, wasExpired: item.state === "Expired" });
          extended.push(item.applicationId);
        }
        // affectedApplications gives each extended candidate the usual in-portal notification below.
        return { extended: extended.length, applicationIds: extended, affectedApplications: extended, skipped };
      }
      if (method === "offer.extend") {
        staff(actor); const applicationId = required(p.applicationId, "application");
        const days = Number(p.days ?? 7);
        if (!Number.isInteger(days) || days < 1 || days > 30) throw new DomainError("INVALID_REQUEST", "Extend by 1 to 30 days.");
        const current = await offers.findOne({ applicationId, status: "Sent" }, opts);
        if (!current) throw new DomainError("CONFLICT", "Only an open offer can be extended.");
        if (current.route === "instant") throw new DomainError("INVALID_REQUEST", "Instant offers stay open until the end of the start date. Use Revise schedule to change it.");
        const config = await settings.findOne({ _id: "program" }, opts), expiresOn = offerDeadline(now, days);
        if (current.expiresOn && expiresOn <= current.expiresOn) throw new DomainError("INVALID_REQUEST", "Choose more days: that would not move the deadline later.");
        const problem = offerWindowProblem({ startOn: current.startOn, deadlineIso: expiresOn, leadDays: normalizeLeadDays(config?.onboardingLeadDays) });
        if (problem) throw new DomainError("INVALID_REQUEST", `${problem} To give more time, use Revise schedule to move the start date.`);
        const offer = await offers.findOneAndUpdate({ _id: current._id, status: "Sent" }, { $set: { expiresOn, extendedOn: now, previousExpiresOn: current.expiresOn || null }, $unset: { reminderSentFor: "" } }, { ...opts, returnDocument: "after" });
        if (!offer) throw new DomainError("CONFLICT", "Only an open offer can be extended.");
        await applications.updateOne({ _id: applicationId }, { $push: { history: { id: newId("HST"), title: "Offer extended", detail: `You now have until ${formatDeadline(offer.expiresOn)} to decide.`, date: now } } as any }, opts);
        return {...plain(offer),emailSnapshot:{...offer,version:offer.currentVersion||1},emailStatus:"offer"};
      }
      if (method === "application.withdraw") {
        // Applicants can step back at any point before they join. An open
        // offer is closed with it; staff are notified through the label below.
        const applicationId = required(p.applicationId, "application"); own(actor, applicationId);
        const withdrawable = ["Applied", "Under Review", "Shortlisted", "Selected"];
        const reason = text(p.reason).slice(0, 1000);
        const updated = await applications.findOneAndUpdate(
          { _id: applicationId, status: { $in: withdrawable } },
          { $set: { status: "Withdrawn", withdrawnOn: now, statusChangedOn: now, ...(reason ? { withdrawalReason: reason } : {}) }, $inc: { version: 1 }, $push: { history: { id: newId("HST"), title: "Application withdrawn", detail: "You withdrew your application.", date: now } } as any },
          { ...opts, returnDocument: "after" },
        );
        if (!updated) throw new DomainError("CONFLICT", "This application can no longer be withdrawn.");
        await offers.updateOne({ applicationId, status: "Sent" }, { $set: { status: "Withdrawn", decidedOn: now } }, opts);
        return { id: applicationId, applicationId, status: "Withdrawn" };
      }
      if (method === "onboarding.save" || method === "onboarding.submit") {
        const applicationId = required(p.applicationId, "application"); own(actor, applicationId);
        // Instant and direct offers mark the application Joined before onboarding is filled in.
        const app = await applications.findOne({ _id: applicationId, status: { $in: ["Selected", "Joined"] } }, opts); const offer = await offers.findOne({ applicationId, status: "Accepted" }, opts); const old = await onboarding.findOne({ applicationId }, opts);
        if (!app || !offer || ["Submitted", "Approved"].includes(old?.status)) throw new DomainError("CONFLICT", "Accept your offer before completing onboarding.");
        if (method === "onboarding.submit" && needsPolicyConfirmation(offer)) throw new DomainError("CONFLICT", "Confirm your internship policies in My Application before submitting onboarding.");
        const details = method === "onboarding.save" && p.details && typeof p.details === "object" ? p.details : {};
        const data: Row = { _id: old?._id || newId("ONB"), applicationId, phone: text(details.phone ?? old?.phone ?? app.phone).slice(0, 100), college: text(details.college ?? old?.college ?? app.college).slice(0, 200), location: text(details.location ?? old?.location ?? app.location).slice(0, 200), skills: Array.isArray(details.skills) ? details.skills.map(text).filter(Boolean).slice(0, 50) : old?.skills ?? app.skills ?? [], resumeAttachmentId: text(details.resumeAttachmentId ?? old?.resumeAttachmentId ?? app.resumeAttachmentId), acknowledged: details.acknowledged === undefined ? !!old?.acknowledged : details.acknowledged === true, status: method === "onboarding.submit" ? "Submitted" : "Draft" };
        if (data.resumeAttachmentId !== app.resumeAttachmentId) { const file = await files.findOne({ _id: data.resumeAttachmentId, kind: "resume", status: "ready", ownerApplicationId: applicationId }, opts); if (!file) throw new DomainError("FORBIDDEN", "Resume does not belong to this account."); await files.updateOne({ _id: data.resumeAttachmentId }, { $set: { applicationId } }, opts); }
        if (method === "onboarding.submit" && (!data.phone || !data.college || !data.location || !data.resumeAttachmentId || !data.acknowledged)) throw new DomainError("INVALID_REQUEST", "Complete your profile, resume, and program acknowledgment before submitting.");
        if (method === "onboarding.submit") data.submittedOn = now;
        if (old?.documents) data.documents = old.documents; // uploaded checklist documents are managed separately
        await onboarding.replaceOne({ applicationId }, data, { ...opts, upsert: true });
        await applications.updateOne({ _id: applicationId }, { $set: { phone: data.phone, college: data.college, location: data.location, skills: data.skills, resumeAttachmentId: data.resumeAttachmentId }, $inc: { version: 1 }, ...(method === "onboarding.submit" ? { $push: { history: { id: newId("HST"), title: "Onboarding submitted", detail: "The company team will review your onboarding details.", date: now } } as any } : {}) }, opts);
        // A new resume gets a fresh AI review.
        if (data.resumeAttachmentId && data.resumeAttachmentId !== app.resumeAttachmentId) await onResumeChanged?.(applicationId, data.resumeAttachmentId, session);
        return plain(data);
      }
      if (method === "intern.assignMentor") {
        // Admin only: link (or unlink, with null) a mentor to an intern.
        staff(actor); const internId = required(p.internId, "intern");
        const mentorId = p.mentorId === null || p.mentorId === "" ? null : required(p.mentorId, "mentor");
        let mentor: Row | null = null;
        if (mentorId) {
          mentor = await accounts.findOne({ _id: mentorId, role: "company", staffRole: { $in: await mentoringRoleIds(collection("staff_roles")) }, disabled: { $ne: true } }, { ...opts, projection: { name: 1 } });
          if (!mentor) throw new DomainError("INVALID_REQUEST", "Choose an active staff member in a mentor role.");
        }
        const updated = await interns.findOneAndUpdate({ _id: internId }, mentor ? { $set: { mentorId, mentorName: String(mentor.name || "") }, $inc: { revision: 1 } } : { $unset: { mentorId: "", mentorName: "" }, $inc: { revision: 1 } }, { ...opts, returnDocument: "after" });
        if (!updated) throw new DomainError("NOT_FOUND", "Intern not found.");
        return plain(updated);
      }
      if (method === "onboarding.document") {
        // An intern uploads one checklist document (again after changes are requested).
        const applicationId = required(p.applicationId, "application"); own(actor, applicationId);
        const docId = required(p.docId, "document", 40), attachmentId = required(p.attachmentId, "file", 120);
        if (!(await offers.findOne({ applicationId, status: "Accepted" }, opts))) throw new DomainError("CONFLICT", "Accept your offer before uploading onboarding documents.");
        const checklist = ((await settings.findOne({ _id: "program" }, opts))?.onboardingDocuments || []) as ChecklistItem[];
        const item = checklist.find(entry => entry.id === docId); if (!item) throw new DomainError("NOT_FOUND", "That document isn't on the checklist.");
        const file = await files.findOne({ _id: attachmentId, status: "ready", ownerApplicationId: applicationId }, opts); if (!file) throw new DomainError("FORBIDDEN", "Upload the file from this account first.");
        const existing = await onboarding.findOne({ applicationId }, opts);
        if (existing?.status === "Approved") throw new DomainError("CONFLICT", "Onboarding is already approved.");
        if (existing?.documents?.[docId]?.status === "Approved") throw new DomainError("CONFLICT", "This document is already approved.");
        const entry = { attachmentId, name: String(file.name || item.label), status: "Submitted", uploadedOn: now };
        const row = await onboarding.findOneAndUpdate({ applicationId }, { $set: { [`documents.${docId}`]: entry }, $setOnInsert: { _id: newId("ONB"), applicationId, status: "Draft", acknowledged: false } }, { ...opts, upsert: true, returnDocument: "after" });
        return plain(row!);
      }
      if (method === "onboarding.reviewDocument") {
        staff(actor); const applicationId = required(p.applicationId, "application"), docId = required(p.docId, "document", 40);
        const decision = p.decision === "Approved" ? "Approved" : p.decision === "Changes requested" ? "Changes requested" : "";
        if (!decision) throw new DomainError("INVALID_REQUEST", "Approve the document or request changes.");
        const note = text(p.note).slice(0, 500);
        if (decision === "Changes requested" && !note) throw new DomainError("INVALID_REQUEST", "Say what needs to change.");
        const row = await onboarding.findOneAndUpdate({ applicationId, [`documents.${docId}`]: { $exists: true }, status: { $ne: "Approved" } }, { $set: { [`documents.${docId}.status`]: decision, [`documents.${docId}.note`]: note, [`documents.${docId}.reviewedOn`]: now } }, { ...opts, returnDocument: "after" });
        if (!row) throw new DomainError("CONFLICT", "That document hasn't been uploaded, or onboarding is already approved.");
        return plain(row);
      }
      if (method === "onboarding.approve") {
        staff(actor); const applicationId = required(p.applicationId, "application");
        const offer = await offers.findOne({ applicationId, status: "Accepted" }, opts);
        if (needsPolicyConfirmation(offer)) throw new DomainError("CONFLICT", "The intern must confirm the offer policies before onboarding approval.");
        // Interns enrolled directly are already active: completing onboarding only signs off their documents.
        const joined = await applications.findOne({ _id: applicationId, status: "Joined" }, opts);
        if (joined && await interns.findOne({ applicationId }, opts)) {
          const checklist = ((await settings.findOne({ _id: "program" }, { ...opts, projection: { onboardingDocuments: 1 } }))?.onboardingDocuments || []) as ChecklistItem[];
          const missing = missingDocuments(checklist, (await onboarding.findOne({ applicationId }, opts))?.documents);
          if (missing.length) throw new DomainError("CONFLICT", `Approve these documents first: ${missing.map(item => item.label).join(", ")}.`);
          const completed = await onboarding.findOneAndUpdate({ applicationId, status: { $ne: "Approved" } }, { $set: { status: "Approved", approvedOn: now }, $setOnInsert: { _id: newId("ONB"), applicationId, documents: {} } }, { ...opts, upsert: true, returnDocument: "after" });
          if (!completed) throw new DomainError("CONFLICT", "Onboarding is already complete.");
          await applications.updateOne({ _id: applicationId }, { $inc: { version: 1 }, $push: { history: { id: newId("HST"), title: "Onboarding complete", detail: "Your onboarding documents have been approved.", date: now } } as any }, opts);
          return plain(completed);
        }
        const app = await applications.findOne({ _id: applicationId, status: "Selected" }, opts);
        if (!app || !offer) throw new DomainError("CONFLICT", "Only selected applicants with an accepted offer can be onboarded.");
        // Interns are never backdated: a missed start date needs a revised schedule first.
        if (offer.startOn && offer.startOn < civilToday()) throw new DomainError("CONFLICT", "This start date has passed. Use Revise schedule to set a new start date before approving onboarding.");
        const checklist = ((await settings.findOne({ _id: "program" }, { ...opts, projection: { onboardingDocuments: 1 } }))?.onboardingDocuments || []) as ChecklistItem[];
        const pendingRow = await onboarding.findOne({ applicationId }, opts);
        const missing = missingDocuments(checklist, pendingRow?.documents);
        if (missing.length) throw new DomainError("CONFLICT", `Approve these documents first: ${missing.map(item => item.label).join(", ")}.`);
        const updated = await onboarding.findOneAndUpdate({ applicationId, status: "Submitted" }, { $set: { status: "Approved", approvedOn: now } }, { ...opts, returnDocument: "after" }); if (!updated) throw new DomainError("CONFLICT", "The applicant must submit onboarding before approval.");
        await applications.updateOne({ _id: applicationId, status: "Selected" }, { $set: { status: "Joined", statusChangedOn: now }, $inc: { version: 1 }, $push: { history: { id: newId("HST"), title: "Intern onboarded", detail: "Onboarding approved. Your internship workspace is ready.", date: now } } as any }, opts);
        const config = await settings.findOne({ _id: "program" }, opts);
        // People who join go to the joining batch when one is set (Settings → Batches); the application follows.
        const batch = joiningBatchFor(config, app);
        if (config?.joiningBatch && batch !== app.batch) await applications.updateOne({ _id: applicationId }, { $set: { batch }, $push: { history: { id: newId("HST"), title: `Joined ${batch}`, detail: `Placed in ${batch}, the batch new joiners go to.`, date: now } } } as any, opts);
        const intern: Row = { _id: newId("INT"), applicationId, batch, joinedOn: day(), startOn: offer.startOn, endOn: offer.endOn, offerVersion: offer.currentVersion || 1, duration: offer.duration, durationLabel: offer.durationLabel, status: "Active", projectIds: [], revision: 1 };
        await interns.insertOne(intern, opts); return plain(intern);
      }
      if (method === "profile.update") {
        if (!actor?.applicationId) throw new DomainError("FORBIDDEN", "Intern access is required."); own(actor, actor.applicationId);
        const app = await applications.findOne({ _id: actor.applicationId }, opts); if (!app) throw new DomainError("NOT_FOUND", "Application not found.");
        const patch: Record<string, any> = {}; for (const name of ["name", "phone", "college", "location", "bio"]) if (p[name] !== undefined) patch[name] = text(p[name]).slice(0, 1000);
        if (patch.name !== undefined && patch.name.length < 2) throw new DomainError("INVALID_REQUEST", "Enter your full name.");
        for (const name of ["github", "linkedin"]) if (p[name] !== undefined) patch[name] = validUrl(p[name]);
        if (p.skills !== undefined) { if (!Array.isArray(p.skills)) throw new DomainError("INVALID_REQUEST", "Choose valid skills."); patch.skills = p.skills.map(text).filter(Boolean).slice(0, 50); }
        if (p.resumeAttachmentId && p.resumeAttachmentId !== app.resumeAttachmentId) { const file = await files.findOne({ _id: p.resumeAttachmentId, kind: "resume", status: "ready", ownerApplicationId: actor.applicationId }, opts); if (!file) throw new DomainError("FORBIDDEN", "Resume does not belong to this account."); patch.resumeAttachmentId = p.resumeAttachmentId; await files.updateOne({ _id: file._id }, { $set: { applicationId: actor.applicationId } }, opts); }
        await applications.updateOne({ _id: actor.applicationId }, { $set: patch, $inc: { version: 1 } }, opts); if (patch.name) await accounts.updateOne({ _id: actor.id }, { $set: { name: patch.name } }, opts);
        if (patch.resumeAttachmentId) await onResumeChanged?.(actor.applicationId, patch.resumeAttachmentId, session);
        return { applicationId: actor.applicationId };
      }
      if (method === "project.create") {
        staff(actor); const input = p.project || {}; const testProject = dataScope(p, actor) === "test"; const team = await validateTeam(input.team || [], session, testProject); const name = required(input.name, "project name", 200), description = required(input.description, "project description", 5000);
        if (input.dueOn && !validDate(input.dueOn)) throw new DomainError("INVALID_REQUEST", "Choose a valid due date.");
        const role = await projectRole(input, opts);
        if (!role) throw new DomainError("INVALID_REQUEST", "Choose a valid internship track.");
        const project: Row = { _id: newId("PRJ"), name, description, team, dueOn: input.dueOn || day(), createdOn: day(), art: "planet", progress: 0, status: "In progress", program: String(role.name), programId: role._id, handIn: input.handIn === undefined ? "project" : handInMode(input.handIn), ...(input.handInRequired === false ? { handInRequired: false } : {}), ...(testProject ? { test: true } : {}) };
        const batch = input.batch === undefined ? await sharedBatch(team, opts) : await projectBatch(input.batch, opts);
        if (batch) project.batch = batch;
        const markdown = projectMarkdown(input.plan ?? "");
        project.hasPlan = Boolean(markdown);
        if (input.planVisibleToInterns === false) project.planHidden = true;
        if (input.links !== undefined) {
          if (!Array.isArray(input.links) || input.links.length > MAX_PROJECT_LINKS) throw new DomainError("INVALID_REQUEST", `Add up to ${MAX_PROJECT_LINKS} links to a project.`);
          project.links = input.links.map((link: any) => { const values = validateLink(link); requireTeamMembers(values, team); if (values.kind === "repository") checkRoleChange(actor, values.role ?? DEFAULT_ROLE, DEFAULT_ROLE, values); return { ...values, id: newId("LNK"), access: {}, createdOn: now }; });
        }
        await projects.insertOne(project, opts);
        if (markdown) await plans.insertOne({ _id: project._id, markdown, revision: 1 }, opts);
        await syncProjectWork(collection, project._id, session, now);
        // The library's own step key names its assignment, which emails everyone once its tasks are ready.
        if (team.length && !await libraryAssignmentRunning(collection, /^asg-(.+)-project$/.exec(key)?.[1], actor, session)) await emailProject(project._id, team, session);
        return plain(project);
      }
      if (method === "project.copyMany") {
        // Only the project itself: its interns, teams, links, tasks and submissions stay with the original.
        // Nobody is on a copy yet, so nobody is emailed.
        staff(actor);
        const ids: unknown[] = Array.isArray(p.projectIds) ? p.projectIds : [];
        if (!ids.length || ids.length > MAX_PROJECT_COPIES || new Set(ids).size !== ids.length || ids.some(value => typeof value !== "string" || !/^[\w-]{1,80}$/.test(value))) throw new DomainError("INVALID_REQUEST", `Choose up to ${MAX_PROJECT_COPIES} projects to copy.`);
        const batch = await projectBatch(required(p.batch, "batch", 120), opts);
        if (!validDate(p.dueOn)) throw new DomainError("INVALID_REQUEST", "Choose a valid due date.");
        // A copy has no interns yet, so someone who only sees their own interns' projects couldn't open it.
        if (await mentorScope(actor, interns)) throw new DomainError("FORBIDDEN", "Mentors can't copy projects. Ask an admin to copy it for you.");
        const testProject = dataScope(p, actor) === "test";
        const sources = new Map((await projects.find({ _id: { $in: ids as string[] } }, opts).toArray()).map(row => [String(row._id), row]));
        const texts = new Map((await plans.find({ _id: { $in: ids as string[] } }, opts).toArray()).map(row => [String(row._id), text(row.markdown)]));
        // A project without a batch counts as being in its interns' batch, as on the Projects page.
        const people = (await interns.find({ batch }, { ...opts, projection: { applicationId: 1 } }).toArray()).map(row => String(row.applicationId));
        const nameKey = (value: unknown) => text(value).replace(/\s+/g, " ").toLowerCase();
        const taken = new Set<string>();
        for (const row of await projects.find({ $or: [{ batch }, { $and: [{ $or: [{ batch: { $exists: false } }, { batch: null }, { batch: "" }] }, { team: { $in: people } }] }] }, { ...opts, projection: { name: 1, test: 1, team: 1 } }).toArray()) if (await projectIsTest(row) === testProject) taken.add(nameKey(row.name));
        const copied: { id: string; name: string; from: string }[] = [], skipped: { projectId: string; name: string; reason: string }[] = [];
        for (const projectId of ids as string[]) {
          const source = sources.get(projectId);
          if (!source || await projectIsTest(source) !== testProject) { skipped.push({ projectId, name: "", reason: "This project is no longer available." }); continue; }
          if (taken.has(nameKey(source.name))) { skipped.push({ projectId, name: source.name, reason: `${batch} already has a project with this name.` }); continue; }
          taken.add(nameKey(source.name));
          const markdown = texts.get(projectId) || "";
          const copy: Row = {
            _id: newId("PRJ"), name: source.name, description: source.description || "", team: [], dueOn: p.dueOn, createdOn: day(), art: source.art || "planet", progress: 0, status: "In progress", batch,
            ...(source.program ? { program: source.program } : {}), ...(source.programId ? { programId: source.programId } : {}),
            handIn: source.handIn === "tasks" ? "tasks" : "project", ...(source.handInRequired === false ? { handInRequired: false } : {}),
            hasPlan: Boolean(markdown), ...(source.planHidden === true ? { planHidden: true } : {}), ...(testProject ? { test: true } : {}), copiedFrom: projectId,
          };
          await projects.insertOne(copy, opts);
          if (markdown) await plans.insertOne({ _id: copy._id, markdown, revision: 1 }, opts);
          copied.push({ id: String(copy._id), name: copy.name, from: projectId });
        }
        if (copied.length) await auditDecision(audit, session, actor, "project.copied", copied.length === 1 ? copied[0]!.id : batch, { batch, count: copied.length, names: copied.slice(0, 20).map(row => row.name), from: copied.map(row => row.from) });
        return { copied, skipped, batch };
      }
      if (method.startsWith("project.link.")) {
        requirePermission(actor, "projects.read", "projects.manage");
        const projectId = required(p.projectId, "project");
        const project = await projects.findOne({ _id: projectId }, opts);
        if (!project) throw new DomainError("NOT_FOUND", "Project unavailable.");
        const scope = await mentorScope(actor, interns);
        const [resolved] = await resolveProjectAudiences([project], collection, session, scope);
        const ctx = { collection, session, project, tests, view: dataScope(p, actor), resourceTeams: resolved.resourceTeams || [] };
        if (method === "project.link.shareTeam" || method === "project.link.unshareTeam") {
          return changeTeamShares(ctx, p, actor!, method === "project.link.unshareTeam");
        }
        const links: any[] = project.links || [], team: string[] = project.team || [];
        const linkId = text(method === "project.link.save" ? p.link?.id : p.linkId);
        const current = linkId ? links.find(link => link.id === linkId) : null;
        if (linkId && !current) throw new DomainError("NOT_FOUND", "This link was removed. Reopen the project to see the latest links.");
        const effective = resolveLink(current, ctx.resourceTeams);
        const canUse = (id: string) => team.includes(id) && linkIsFor(effective, id);
        if (current && scope && !resolved.links.some((link: any) => link.id === linkId)) throw new DomainError("FORBIDDEN", "This resource is outside your mentor assignments.");
        if (current && ["project.link.save", "project.link.delete", "project.link.members"].includes(method)) {
          requireLinkVersion(current, method === "project.link.save" ? p.link.audienceVersion : p.expectedVersion);
        }
        // From an intern's own page: links are only for that intern, and shared links can't be changed there.
        const forIntern = p.forIntern === undefined || p.forIntern === null ? null : required(p.forIntern, "intern", 80);
        if (forIntern && (method === "project.link.save" || method === "project.link.delete")) {
          if (!team.includes(forIntern)) throw new DomainError("CONFLICT", "This intern isn't on the project team.");
          if (current && !onlyFor(current, forIntern)) throw new DomainError("FORBIDDEN", "This link is shared with other interns. Change it from the project page.");
        }
        if (method === "project.link.delete") {
          if (!current) throw new DomainError("INVALID_REQUEST", "Choose a link.");
          await markTeamRevocations(collection, session, project, current, team.filter(canUse));
          await projects.updateOne({ _id: projectId }, { $pull: { links: { id: linkId } } } as any, opts);
          await auditDecision(audit, session, actor, "project.link.deleted", projectId, { linkId, kind: current.kind, label: current.label });
          return { id: projectId, linkId, affectedApplications: team };
        }
        if (method === "project.link.access") {
          if (!current) throw new DomainError("INVALID_REQUEST", "Choose a link.");
          if (current.kind !== "repository") throw new DomainError("INVALID_REQUEST", "Access is tracked only for repository links.");
          const applicationId = required(p.applicationId, "intern");
          if (!/^[\w-]+$/.test(applicationId) || !canUse(applicationId) || (scope && !scope.includes(applicationId))) throw new DomainError("CONFLICT", "Choose an intern who can use this repository.");
          if (!["pending", "granted"].includes(p.status)) throw new DomainError("INVALID_REQUEST", "Choose pending or granted.");
          await projects.updateOne({ _id: projectId, "links.id": linkId }, { $set: { [`links.$.access.${applicationId}`]: { status: p.status, updatedOn: now, updatedBy: actor!.id } } }, opts);
          await auditDecision(audit, session, actor, "project.link.access", projectId, { linkId, applicationId, status: p.status });
          return { id: projectId, linkId, applicationId, status: p.status, affectedApplications: [applicationId] };
        }
        if (method === "project.link.members") {
          // Who can use one resource. Each intern is added or removed on their own: nobody else's access changes.
          if (!current) throw new DomainError("INVALID_REQUEST", "Choose a link.");
          const ids = (value: unknown) => Array.isArray(value) ? [...new Set(value as unknown[])] as string[] : [];
          const add = ids(p.add), remove = ids(p.remove);
          if (!add.length && !remove.length) throw new DomainError("INVALID_REQUEST", "Choose interns to add or remove.");
          if (add.length + remove.length > 100 || [...add, ...remove].some(id => typeof id !== "string" || !/^[\w-]{1,80}$/.test(id))) throw new DomainError("INVALID_REQUEST", "Choose up to 100 interns.");
          if (add.some(id => remove.includes(id))) throw new DomainError("INVALID_REQUEST", "An intern can't be added and removed at once.");
          if ([...add, ...remove].some(id => !team.includes(id))) throw new DomainError("CONFLICT", "Choose interns who are on this project team.");
          const repository = current.kind === "repository";
          const role = p.role === undefined || p.role === null ? null : p.role;
          if (role !== null && (!repository || !isRole(role))) throw new DomainError("INVALID_REQUEST", repository ? "Choose an access level: Read, Triage, Write, Maintain or Admin." : "Access levels apply only to repository links.");
          const defaultRole = repository && isRole(current.role) ? current.role : DEFAULT_ROLE;
          if (role !== null && add.length) checkRoleChange(actor, role, defaultRole, current);
          // A link for the whole team becomes a list of the interns who keep it, so removing one leaves the others as they were.
          const before: string[] = current.visibleToInterns === false ? [] : Array.isArray(current.members) ? current.members : [...team];
          const members = [...before.filter(id => !remove.includes(id)), ...add.filter(id => !before.includes(id))];
          if (members.length > 100) throw new DomainError("INVALID_REQUEST", "A link can be shared with up to 100 interns.");
          if (scope && [...add, ...remove].some(id => !scope.includes(id))) throw new DomainError("FORBIDDEN", "Choose interns you mentor.");
          if (current.teamIds && remove.some(id => linkIsFor(resolveLink({ ...current, members: [] }, ctx.resourceTeams), id))) throw new DomainError("CONFLICT", "This intern inherits the resource from their team. Change the team assignment instead.");
          if (current.kind === "repository" && add.some(id => !canUse(id))) checkRoleChange(actor, role ?? defaultRole, DEFAULT_ROLE, current);
          const [cleaned] = linksWithout([current], remove);
          const next: any = { ...cleaned, updatedOn: now, audienceVersion: (current.audienceVersion || 0) + 1 };
          if (members.length || current.teamIds?.length) { next.members = members; next.visibleToInterns = true; }
          else { delete next.members; next.visibleToInterns = false; }
          if (repository && role !== null) {
            const overrides: Record<string, any> = { ...(next.overrides || {}) };
            for (const id of add) {
              const rest = { ...(overrides[id] || {}) };
              delete rest.updatedOn; delete rest.updatedBy;
              if (role === defaultRole) delete rest.role; else rest.role = role;
              if (Object.keys(rest).length) overrides[id] = { ...rest, updatedOn: now, updatedBy: actor!.id };
              else delete overrides[id];
            }
            next.overrides = overrides;
          }
          await markTeamRevocations(collection, session, project, current, remove.filter(canUse));
          await projects.updateOne({ _id: projectId, "links.id": linkId }, { $set: { "links.$": next } }, opts);
          await auditDecision(audit, session, actor, "project.link.members", projectId, { linkId, label: current.label, kind: current.kind, ...(add.length ? { added: add } : {}), ...(remove.length ? { removed: remove } : {}), ...(role !== null && add.length ? { role } : {}) });
          return { id: projectId, link: resolveLink(next, ctx.resourceTeams), affectedApplications: [...add, ...remove] };
        }
        if (method === "project.link.overrides") {
          // Per-intern access on one repository: role, pause and last day. One call can cover everyone.
          if (!current) throw new DomainError("INVALID_REQUEST", "Choose a link.");
          if (current.kind !== "repository") throw new DomainError("INVALID_REQUEST", "Access levels apply only to repository links.");
          const ids: string[] = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds as unknown[])] as string[] : [];
          if (!ids.length || ids.length > 100 || ids.some(id => typeof id !== "string" || !/^[\w-]{1,80}$/.test(id))) throw new DomainError("INVALID_REQUEST", "Choose up to 100 interns.");
          if (ids.some(id => !canUse(id) || (scope && !scope.includes(id)))) throw new DomainError("CONFLICT", "Choose interns who can use this repository.");
          const reset = p.reset === true, change = p.change && typeof p.change === "object" ? p.change : {};
          const role = change.role, paused = change.paused, until = change.until;
          if (role !== undefined && role !== null && !isRole(role)) throw new DomainError("INVALID_REQUEST", "Choose an access level: Read, Triage, Write, Maintain or Admin.");
          if (paused !== undefined && typeof paused !== "boolean") throw new DomainError("INVALID_REQUEST", "Choose whether access is paused.");
          const today = day();
          if (until !== undefined && until !== null && (!validAccessDate(until) || until < today || until > addDays(today, MAX_ACCESS_DAYS))) throw new DomainError("INVALID_REQUEST", "Choose an end date between today and two years from now.");
          if (!reset && role === undefined && paused === undefined && until === undefined) throw new DomainError("INVALID_REQUEST", "Choose what to change.");
          if (isRole(role)) for (const id of ids) checkRoleChange(actor, role, effectiveAccess(current, id, today).role, current);
          const overrides: Record<string, any> = { ...(current.overrides || {}) };
          const set: Record<string, unknown> = {}, unset: Record<string, ""> = {};
          for (const id of ids) {
            const next: Record<string, unknown> = reset ? {} : { ...(overrides[id] || {}) };
            delete next.updatedOn; delete next.updatedBy;
            if (!reset) {
              if (role !== undefined) { if (role === null) delete next.role; else next.role = role; }
              if (paused !== undefined) { if (paused) next.paused = true; else delete next.paused; }
              if (until !== undefined) { if (until === null) delete next.until; else next.until = until; }
            }
            if (Object.keys(next).length) {
              overrides[id] = { ...next, updatedOn: now, updatedBy: actor!.id };
              set[`links.$.overrides.${id}`] = overrides[id];
            } else {
              delete overrides[id];
              unset[`links.$.overrides.${id}`] = "";
            }
          }
          await projects.updateOne({ _id: projectId, "links.id": linkId }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) } as any, opts);
          await auditDecision(audit, session, actor, "project.link.overrides", projectId, { linkId, label: current.label, applicationIds: ids, change: reset ? { reset: true } : { ...(role !== undefined ? { role } : {}), ...(paused !== undefined ? { paused } : {}), ...(until !== undefined ? { until } : {}) } });
          return { id: projectId, link: { ...effective, overrides }, affectedApplications: ids };
        }
        if (current?.teamIds && !Array.isArray(p.link.teamIds)) throw new DomainError("CONFLICT", "Reload the resource and confirm its team audience.");
        const values = validateLink(forIntern ? { ...p.link, teamIds: undefined, visibleToInterns: true, members: [forIntern] } : p.link, true);
        requireTeamMembers(values, team);
        await requireResourceTeams(ctx, values.teamIds || [], current?.teamIds || []);
        const audience = resolveLink(values, ctx.resourceTeams);
        const nextMembers = team.filter(id => linkIsFor(audience, id));
        const gained = nextMembers.filter(id => !canUse(id));
        const lost = team.filter(id => canUse(id) && !linkIsFor(audience, id));
        if (scope && [...gained, ...lost].some(id => !scope.includes(id))) throw new DomainError("FORBIDDEN", "Choose interns you mentor.");
        if (values.teamIds && links.some(link => link.id !== linkId && resourceKey(link) === resourceKey(values))) throw new DomainError("CONFLICT", "This resource already exists. Share the existing resource with this team.");
        const repositoryLink = values.kind === "repository";
        // A client that doesn't send a role keeps the one already chosen.
        if (repositoryLink && p.link?.role === undefined && current?.kind === "repository" && isRole(current.role)) values.role = current.role;
        if (current) {
          // Staff settings and GitHub state stay with a repository link while it remains one.
          const keep = repositoryLink && current.kind === "repository";
          const sameRepository = keep && parseGithubRepo(current.url) && JSON.stringify(parseGithubRepo(current.url)) === JSON.stringify(parseGithubRepo(values.url));
          checkRoleChange(actor, values.role ?? DEFAULT_ROLE, current.role ?? DEFAULT_ROLE, sameRepository ? current : values);
          const addedTeam = values.teamIds?.some(id => !current.teamIds?.includes(id));
          if (repositoryLink && (addedTeam || gained.length || resourceKey(current) !== resourceKey(values))) checkRoleChange(actor, values.role, DEFAULT_ROLE, sameRepository ? current : values);
          const changedRepo = current.kind === "repository" && (!repositoryLink || resourceKey(current) !== resourceKey(values));
          await markTeamRevocations(collection, session, project, current, changedRepo ? team.filter(canUse) : lost);
          const retained = dropAccess(current, lost);
          const saved = { ...values, id: linkId, audienceVersion: (current.audienceVersion || 0) + 1, access: keep && !changedRepo ? retained.access || {} : {}, ...(keep && retained.overrides ? { overrides: retained.overrides } : {}), ...(sameRepository && current.github ? { github: current.github } : {}), createdOn: current.createdOn, updatedOn: now };
          await projects.updateOne({ _id: projectId, "links.id": linkId }, { $set: { "links.$": saved } }, opts);
          if (values.teamIds) await notifyShared(collection, session, project, gained);
          await auditDecision(audit, session, actor, "project.link.updated", projectId, { linkId, kind: saved.kind, label: saved.label, url: saved.url, ...(values.teamIds || current.teamIds ? { teamIds: values.teamIds || [], previousTeamIds: current.teamIds || [] } : {}), ...(repositoryLink ? { role: saved.role ?? DEFAULT_ROLE } : {}) });
          return { id: projectId, link: resolveLink(saved, ctx.resourceTeams), affectedApplications: team };
        }
        if (repositoryLink) checkRoleChange(actor, values.role ?? DEFAULT_ROLE, DEFAULT_ROLE, values);
        const saved = { ...values, id: newId("LNK"), ...(values.teamIds ? { audienceVersion: 1 } : {}), access: {}, createdOn: now };
        const added = await projects.updateOne({ _id: projectId, [`links.${MAX_PROJECT_LINKS - 1}`]: { $exists: false } }, { $push: { links: saved } } as any, opts);
        if (!added.modifiedCount) throw new DomainError("INVALID_REQUEST", `Keep at most ${MAX_PROJECT_LINKS} links on a project.`);
        if (values.teamIds) await notifyShared(collection, session, project, gained);
        await auditDecision(audit, session, actor, "project.link.added", projectId, { linkId: saved.id, kind: saved.kind, label: saved.label, url: saved.url, ...(values.teamIds ? { teamIds: values.teamIds } : {}), ...(repositoryLink ? { role: saved.role ?? DEFAULT_ROLE } : {}) });
        return { id: projectId, link: resolveLink(saved, ctx.resourceTeams), affectedApplications: team };
      }
      if (method === "project.plan.save") {
        staff(actor);
        const projectId = required(p.projectId, "project"), markdown = projectMarkdown(p.markdown);
        const project = await projects.findOne({ _id: projectId }, opts);
        if (!project) throw new DomainError("NOT_FOUND", "Project unavailable.");
        const current = await plans.findOne({ _id: projectId }, opts);
        if (p.revision !== (current?.revision ?? 0)) throw new DomainError("CONFLICT", "Another manager changed the plan. Copy your edits and reopen the latest version.");
        if (p.visibleToInterns !== undefined && typeof p.visibleToInterns !== "boolean") throw new DomainError("INVALID_REQUEST", "Choose whether interns can see the plan.");
        const revision = p.revision + 1;
        const visibility = p.visibleToInterns === undefined ? {} : { planHidden: !p.visibleToInterns };
        await projects.updateOne({ _id: projectId }, { $set: { hasPlan: Boolean(markdown), ...visibility } }, opts);
        await plans.updateOne({ _id: projectId }, { $set: { markdown, revision } }, { ...opts, upsert: true });
        return { id: projectId, revision, affectedApplications: project.team || [] };
      }
      if (method === "project.assign") {
        staff(actor);
        const projectId = required(p.projectId, "project");
        const applicationId = required(p.applicationId, "intern");
        const project = await projects.findOne({ _id: projectId }, opts);
        if (!project) throw new DomainError("NOT_FOUND", "Project not found.");
        if (project.team?.includes(applicationId)) throw new DomainError("CONFLICT", "This intern is already on the project.");
        if (project.team?.length >= 100) throw new DomainError("CONFLICT", "This project already has 100 team members.");
        if (await projectIsTest(project) !== await tests.isTest(applicationId)) throw new DomainError("CONFLICT", "Test accounts and real interns can't share a project.");
        await touch(await active(applicationId, session), session);
        await projects.updateOne({ _id: projectId }, { $addToSet: { team: applicationId } }, opts);
        await syncProjectWork(collection, projectId, session, now);
        await emailProject(projectId, [applicationId], session);
        return { id: projectId, applicationId };
      }
      if (method === "project.removeMember") {
        // One intern leaves one project. Only their own work and access change: the project,
        // its plan and every teammate's tasks, submissions and link access stay as they are.
        staff(actor);
        const projectId = required(p.projectId, "project"), applicationId = required(p.applicationId, "intern", 80);
        const work = p.work === undefined ? "keepApproved" : p.work;
        if (work !== "keepApproved" && work !== "deleteAll") throw new DomainError("INVALID_REQUEST", "Choose whether to keep their approved work.");
        const project = await projects.findOne({ _id: projectId, team: applicationId }, opts);
        if (!project) throw new DomainError("NOT_FOUND", "This intern isn't on the project.");
        const scope = await mentorScope(actor, interns);
        if (scope && !scope.includes(applicationId)) throw new DomainError("FORBIDDEN", "You can only remove interns you mentor.");
        const theirTasks = await tasks.find({ projectId, applicationId }, opts).project({ _id: 1, status: 1, kind: 1, submissionVersion: 1 }).toArray();
        // A project they never handed in isn't work: it goes with them, and needs no task permission.
        const untouched = theirTasks.filter(isUntouched).map(task => String(task._id)), theirWork = theirTasks.filter(task => !isUntouched(task));
        const doomed = theirWork.filter(task => work === "deleteAll" || task.status !== "Approved").map(task => String(task._id));
        if (doomed.length && !can(actor, "tasks.manage")) throw new DomainError("FORBIDDEN", "Removing them deletes their tasks, which needs permission to manage tasks.");
        let deletedSubmissions = 0;
        if (doomed.length) {
          deletedSubmissions = (await submissions.deleteMany({ taskId: { $in: doomed }, applicationId }, opts))?.deletedCount ?? 0;
          await tasks.deleteMany({ _id: { $in: doomed }, projectId, applicationId }, opts);
        }
        if (untouched.length) await tasks.deleteMany({ _id: { $in: untouched }, projectId, applicationId }, opts);
        const update: Record<string, any> = { $pull: { team: applicationId }, $inc: { revision: 1 } };
        // Their access and per-intern settings go; a link only they could use becomes staff-only.
        await recordProjectDepartures(collection, session, project, [applicationId]);
        if (Array.isArray(project.links)) update.$set = { links: linksWithout(project.links, [applicationId]) };
        if (project.teamSources && Object.hasOwn(project.teamSources, applicationId)) update.$unset = { [`teamSources.${applicationId}`]: "" };
        const changed = await projects.updateOne({ _id: projectId, team: applicationId }, update, opts);
        if (!changed.modifiedCount) throw new DomainError("CONFLICT", "The project changed meanwhile. Reopen it and try again.");
        // Ended internships can be removed too, so this doesn't require an active intern.
        await interns.updateOne({ applicationId }, { $inc: { revision: 1 } }, opts);
        const detail = { applicationId, work, deletedTasks: doomed.length, keptTasks: theirWork.length - doomed.length, deletedSubmissions };
        await auditDecision(audit, session, actor, "project.memberRemoved", projectId, { name: project.name, ...detail });
        return { id: projectId, ...detail, affectedApplications: [applicationId] };
      }
      if (method === "project.update") {
        staff(actor); const project = await projects.findOne({ _id: required(p.id, "project") }, opts); if (!project) throw new DomainError("NOT_FOUND", "Project not found.");
        const input = p.patch || {}, patch: Record<string, any> = {};
        for (const name of ["name", "description", "status", "program", "dueOn"]) if (input[name] !== undefined) patch[name] = required(input[name], name, 5000);
        if (patch.program || input.programId !== undefined) {
          const role = await projectRole(input, opts);
          if (!role) throw new DomainError("INVALID_REQUEST", "Choose a valid internship track.");
          patch.program = String(role.name); patch.programId = role._id;
        }
        if (patch.status && !["Planning", "In progress", "In review", "Completed"].includes(patch.status)) throw new DomainError("INVALID_REQUEST", "Choose a valid project status.");
        if (patch.name && patch.name.length > 200) throw new DomainError("INVALID_REQUEST", "Project name must be 200 characters or fewer.");
        if (patch.dueOn && !validDate(patch.dueOn)) throw new DomainError("INVALID_REQUEST", "Choose a valid due date.");
        if (input.batch !== undefined && text(input.batch) !== text(project.batch)) patch.batch = await projectBatch(input.batch, opts);
        if (input.progress !== undefined) { const n = Number(input.progress); if (!Number.isFinite(n) || n < 0 || n > 100) throw new DomainError("INVALID_REQUEST", "Progress must be between 0 and 100."); patch.progress = n; }
        if (input.team !== undefined) { patch.team = await validateTeam(input.team, session, await projectIsTest(project)); for (const removed of (project.team || []).filter((v: string) => !patch.team.includes(v))) if (await tasks.findOne({ projectId: project._id, applicationId: removed, status: { $ne: "Approved" }, ...REAL_WORK }, opts)) throw new DomainError("CONFLICT", "Finish this intern's tasks before removing them from the project."); }
        if (input.handInRequired !== undefined) patch.handInRequired = input.handInRequired !== false;
        if (input.handIn !== undefined && handInMode(input.handIn) !== (project.handIn ?? "tasks")) {
          if (input.handIn === "tasks") {
            const submitted = await tasks.countDocuments({ projectId: project._id, kind: PROJECT_WORK, submissionVersion: { $gt: 0 } }, opts);
            if (submitted) throw new DomainError("CONFLICT", `${submitted} ${submitted === 1 ? "intern has" : "interns have"} already submitted this project, so it can't change to task by task. You can still add tasks to it.`);
          }
          patch.handIn = input.handIn;
        }
        if (patch.team && Array.isArray(project.links)) {
          const removed = (project.team || []).filter((id: string) => !patch.team.includes(id));
          await recordProjectDepartures(collection, session, project, removed);
          if (removed.length) patch.links = linksWithout(project.links, removed);
        }
        // Team-sourced members removed by hand no longer belong to that team's record on the project.
        if (patch.team && project.teamSources) {
          patch.teamSources = Object.fromEntries(Object.entries(project.teamSources).filter(([id]) => patch.team.includes(id)));
        }
        if (patch.team) await emailProject(project._id, patch.team.filter((id: string) => !(project.team || []).includes(id)), session);
        const result = await projects.findOneAndUpdate({ _id: project._id }, { $set: patch }, { ...opts, returnDocument: "after" });
        if (["name", "dueOn", "team", "handIn", "handInRequired"].some(name => patch[name] !== undefined)) await syncProjectWork(collection, project._id, session, now);
        return { ...plain(result!), affectedApplications: [...new Set([...(project.team || []), ...(result?.team || [])])] };
      }
      if (method === "project.delete") {
        staff(actor);
        const projectId = required(p.id, "project");
        // Lock the project before removing work so concurrent task writes conflict.
        const project = await projects.findOneAndDelete({ _id: projectId }, opts);
        if (!project) throw new DomainError("NOT_FOUND", "Project not found.");
        await recordProjectDepartures(collection, session, project, project.team || []);
        await plans.deleteOne({ _id: projectId }, opts);
        await collection("teams").updateMany({ projectIds: projectId }, { $pull: { projectIds: projectId } } as any, opts);
        const projectTasks = await tasks.find({ projectId }, opts).project({ _id: 1, applicationId: 1 }).toArray();
        await submissions.deleteMany({ taskId: { $in: projectTasks.map(task => task._id) } }, opts);
        await tasks.deleteMany({ projectId }, opts);
        await auditDecision(audit, session, actor, "project.deleted", projectId, { name: project.name, taskCount: projectTasks.length });
        return { id: projectId, affectedApplications: [...new Set([...(project.team || []), ...projectTasks.map(task => task.applicationId)])] };
      }
      if (method === "task.create") {
        staff(actor); const projectId = required(p.projectId, "project"), applicationId = required(p.applicationId, "intern"); const project = await projects.findOne({ _id: projectId, team: applicationId }, opts); if (!project) throw new DomainError("CONFLICT", "Choose an intern on this project team."); const intern = await active(applicationId, session); await touch(intern, session); await projects.updateOne({ _id: projectId, team: applicationId }, { $inc: { revision: 1 } }, opts);
        const title = required(p.title, "task title", 200), description = required(p.description, "task description", 5000); if (!validDate(p.dueOn)) throw new DomainError("INVALID_REQUEST", "Choose a valid task due date.");
        const task: Row = { _id: newId("TASK"), projectId, applicationId, title, description, dueOn: p.dueOn, required: !!p.required, links: validateTaskLinks(p.links) ?? [], status: "Todo", createdOn: now, submissionVersion: 0, ...reminderSchedule(p.reminderAfterDays === undefined ? 1 : p.reminderAfterDays, now) };
        await tasks.insertOne(task, opts);
        // One of the project's first tasks is listed in the project email, so it isn't emailed on its own.
        if (!await coveredByProjectEmail(collection, projectId, applicationId, session)) await outbox.enqueue("taskAssigned", { taskId: task._id, applicationId }, session);
        return plain(task);
      }
      if (method === "task.createMany") {
        // One task per intern, created together and grouped by teamTaskId; each intern still submits and is reviewed on their own.
        staff(actor);
        const projectId = required(p.projectId, "project");
        if (!Array.isArray(p.applicationIds) || !p.applicationIds.length || p.applicationIds.length > 100 || p.applicationIds.some((value: unknown) => typeof value !== "string" || !/^[\w-]{1,80}$/.test(value))) throw new DomainError("INVALID_REQUEST", "Choose the interns for this task.");
        const applicationIds = [...new Set(p.applicationIds as string[])];
        const project = await projects.findOne({ _id: projectId }, opts);
        if (!project) throw new DomainError("NOT_FOUND", "This project no longer exists.");
        if (applicationIds.some(id => !(project.team || []).includes(id))) throw new DomainError("CONFLICT", "Every chosen intern must be on this project team.");
        let teamId: string | null = null;
        if (p.teamId !== undefined && p.teamId !== null) {
          const team = await collection("teams").findOne({ _id: required(p.teamId, "team"), status: "Active" }, opts);
          if (!team || applicationIds.some(id => !(team.members || []).includes(id))) throw new DomainError("CONFLICT", "Every chosen intern must be in this team.");
          teamId = team._id;
        }
        const title = required(p.title, "task title", 200), description = required(p.description, "task description", 5000), dueOn = text(p.dueOn);
        if (!validDate(dueOn)) throw new DomainError("INVALID_REQUEST", "Choose a valid task due date.");
        const links = validateTaskLinks(p.links) ?? [], schedule = reminderSchedule(p.reminderAfterDays === undefined ? 1 : p.reminderAfterDays, now);
        for (const applicationId of applicationIds) await touch(await active(applicationId, session), session);
        await projects.updateOne({ _id: projectId }, { $inc: { revision: 1 } }, opts);
        const teamTaskId = newId("TEAMTASK");
        const group = teamId ? { teamId, teamTitle: title, teamDueOn: dueOn } : {};
        const created: Row[] = applicationIds.map(applicationId => ({ _id: newId("TASK"), projectId, applicationId, title, description, dueOn, required: !!p.required, links, status: "Todo", createdOn: now, submissionVersion: 0, teamTaskId, ...group, ...schedule }));
        await tasks.insertMany(created, opts);
        // Decided here, never by a request flag: only the staff member running a library assignment that is still being created.
        quiet = await libraryAssignmentRunning(collection, project.assignmentId, actor, session);
        // Interns whose project email hasn't gone out yet see the task in it.
        const toEmail: Row[] = [];
        if (!quiet) for (const task of created) if (!await coveredByProjectEmail(collection, projectId, String(task.applicationId), session)) toEmail.push(task);
        if (toEmail.length) await outbox.enqueueMany(toEmail.map(task => ({ type: "taskAssigned" as const, payload: { taskId: task._id, applicationId: String(task.applicationId) } })), session);
        return created.map(plain);
      }
      if (method === "task.remind") {
        staff(actor);
        const task = await tasks.findOne({ _id: required(p.taskId, "task") }, opts);
        if (!task) throw new DomainError("NOT_FOUND", "Task not found.");
        const scope = await mentorScope(actor, interns);
        if (scope && !scope.includes(task.applicationId)) throw new DomainError("FORBIDDEN", "You can only remind interns you mentor.");
        await active(task.applicationId, session);
        if (!["Todo", "In progress", "Changes requested"].includes(task.status) || !await projects.findOne({ _id: task.projectId, team: task.applicationId }, opts)) {
          throw new DomainError("CONFLICT", "This task is no longer awaiting work from this intern.");
        }
        // Coalesce a rapid second click even if the browser gave it a new request key.
        const cutoff = new Date(Date.parse(now) - 2000).toISOString();
        const claim = await tasks.updateOne({ _id: task._id, $or: [{ lastManualReminderAt: { $exists: false } }, { lastManualReminderAt: { $lt: cutoff } }] }, { $set: { lastManualReminderAt: now } }, opts);
        if (claim.modifiedCount) await outbox.enqueue("taskReminder", { taskId: task._id, applicationId: task.applicationId, mode: "manual" }, session);
        return { id: task._id, applicationId: task.applicationId };
      }
      if (method === "task.delete") {
        staff(actor);
        const taskId = required(p.id, "task");
        if (await tasks.findOne({ _id: taskId, kind: PROJECT_WORK }, opts)) throw new DomainError("CONFLICT", "This is the intern's project submission. To stop collecting it, change how interns submit on the project.");
        const task = await tasks.findOneAndDelete({ _id: taskId }, opts);
        if (!task) throw new DomainError("NOT_FOUND", "Task not found.");
        const scope = await mentorScope(actor, interns);
        if (scope && !scope.includes(task.applicationId)) throw new DomainError("FORBIDDEN", "You can only delete tasks for interns you mentor.");
        await touch(await active(task.applicationId, session), session);
        await submissions.deleteMany({ taskId: task._id }, opts);
        await auditDecision(audit, session, actor, "task.deleted", task._id, { projectId: task.projectId, applicationId: task.applicationId });
        return { id: task._id, applicationId: task.applicationId, projectId: task.projectId };
      }
      if (method === "task.update") {
        staff(actor); const task = await tasks.findOne({ _id: required(p.id, "task") }, opts); if (!task) throw new DomainError("NOT_FOUND", "Task not found."); const intern = await active(task.applicationId, session); await touch(intern, session);
        const input = p.patch || {}, patch: Record<string, any> = {};
        if (isProjectWork(task)) {
          // Only their own date: everything else follows the project.
          if (Object.keys(input).some(name => name !== "dueOn")) throw new DomainError("INVALID_REQUEST", "Change this on the project. Only the due date can differ for one intern.");
          if (task.status === "Approved") throw new DomainError("CONFLICT", "This project is already approved.");
          if (!validDate(input.dueOn)) throw new DomainError("INVALID_REQUEST", "Choose a valid due date.");
          const project = await projects.findOne({ _id: task.projectId }, opts);
          if (!project) throw new DomainError("NOT_FOUND", "Project not found.");
          if (input.dueOn < day() || input.dueOn < String(project.dueOn || "")) throw new DomainError("INVALID_REQUEST", "Choose a later date than the project's due date, from today on.");
          const extended = await tasks.findOneAndUpdate({ _id: task._id }, { $set: { extendedDueOn: input.dueOn, dueOn: projectWorkDue(project, input.dueOn) } }, { ...opts, returnDocument: "after" });
          return plain(extended!);
        }
        if (input.applicationId && input.applicationId !== task.applicationId) throw new DomainError("INVALID_REQUEST", "Create a new task to change the assignee.");
        for (const name of ["title", "description", "dueOn"]) if (input[name] !== undefined) patch[name] = required(input[name], name, 5000);
        if (patch.dueOn && !validDate(patch.dueOn)) throw new DomainError("INVALID_REQUEST", "Choose a valid task due date."); if (input.required !== undefined) patch.required = !!input.required;
        if (input.links !== undefined) patch.links = validateTaskLinks(input.links);
        if (input.reminderAfterDays !== undefined && input.reminderAfterDays !== (task.reminderAfterDays ?? null)) {
          Object.assign(patch, reminderSchedule(input.reminderAfterDays, task.createdOn));
          if (task.reminderQueued) {
            // A pending automatic email may be replaced. A delivered one stays consumed even after outbox expiry.
            const mail = collection("outbox");
            const queued = await mail.findOne({ type: "taskReminder", "payload.taskId": task._id, "payload.version": task.reminderVersion, status: "pending" }, opts);
            if (queued) {
              if (queued.leaseUntil && queued.leaseUntil > new Date()) throw new DomainError("CONFLICT", "Reminder delivery is in progress. Try again shortly.");
              await mail.updateOne({ _id: queued._id }, { $set: { status: "superseded", expiresAt: new Date(Date.now() + 7 * 86_400_000) } }, opts);
              patch.reminderQueued = false;
            }
          }
        }
        const result = await tasks.findOneAndUpdate({ _id: task._id }, { $set: patch }, { ...opts, returnDocument: "after" }); return plain(result!);
      }
      if (method === "task.start" || method === "submission.create") {
        const taskId = required(p.taskId, "task"), task = await tasks.findOne({ _id: taskId }, opts); if (!task) throw new DomainError("NOT_FOUND", "Task not found."); own(actor, task.applicationId); const intern = await active(task.applicationId, session); await touch(intern, session);
        if (!(await projects.findOne({ _id: task.projectId, team: task.applicationId }, opts))) throw new DomainError("FORBIDDEN", "You are no longer assigned to this project.");
        wholeProject = isProjectWork(task);
        const replacing = method === "submission.create" && task.status === "Under review" && p.replace === true;
        if (!replacing && ["Under review", "Approved"].includes(task.status)) throw new DomainError("CONFLICT", `This ${wholeProject ? "project" : "task"} is already submitted or approved.`);
        if (method === "task.start" && wholeProject) throw new DomainError("CONFLICT", "There's nothing to start: work on the project, then submit it when it's finished.");
        // startedOn and lastWorkedOn feed the work-standards check (modules/warnings).
        if (method === "task.start") { await tasks.updateOne({ _id: taskId }, { $set: { status: "In progress", lastWorkedOn: now, ...(task.startedOn ? {} : { startedOn: now }) } }, opts); return { id: taskId, applicationId: task.applicationId }; }
        const notes = text(p.notes).slice(0, 10000), extra = submissionLinks(p.links, validUrl(p.url)), url = validUrl(p.url) || extra.shift()?.url || "", attachmentId = text(p.attachmentId); if (!notes && !url && !attachmentId) throw new DomainError("INVALID_REQUEST", "Add submission notes, a work link, or an attachment.");
        if (attachmentId && !(await files.findOne({ _id: attachmentId, kind: "work", status: "ready", ownerApplicationId: task.applicationId }, opts))) throw new DomainError("FORBIDDEN", "Attachment does not belong to this account.");
        if (replacing) {
          // The version being replaced stays in the history. If it was reviewed a moment ago, that review stands.
          const replaced = await submissions.updateOne({ taskId, version: task.submissionVersion, status: "Submitted" }, { $set: { status: "Replaced", replacedOn: now } }, opts);
          if (!replaced.modifiedCount) throw new DomainError("CONFLICT", "Your work was just reviewed. Refresh to see the feedback.");
        }
        const late = validDate(task.dueOn) && day() > task.dueOn;
        const version = (task.submissionVersion || 0) + 1; const submission: Row = { _id: newId("SUB"), taskId, applicationId: task.applicationId, version, notes, url, ...(extra.length ? { links: extra } : {}), ...(late ? { late } : {}), attachmentId: attachmentId || null, submittedOn: now, status: "Submitted", feedback: "", reviewedOn: null };
        submissionProjectId = task.projectId;
        await tasks.updateOne({ _id: taskId }, { $set: { status: "Under review", submissionVersion: version, lastWorkedOn: now, submittedOn: now, submittedLate: late } }, opts); await submissions.insertOne(submission, opts); return plain(submission);
      }
      if (method === "submission.review") {
        staff(actor); const submission = await submissions.findOne({ _id: required(p.id, "submission") }, opts);
        if (submission?.status === "Replaced") throw new DomainError("CONFLICT", "The intern has sent a newer version. Refresh to review that one.");
        if (submission?.status !== "Submitted") throw new DomainError("CONFLICT", "This submission has already been reviewed.");
        const reviewScope = await mentorScope(actor, interns);
        if (reviewScope && !reviewScope.includes(String(submission.applicationId))) throw new DomainError("FORBIDDEN", "You can only review work from interns you mentor.");
        const task = await tasks.findOne({ _id: submission.taskId, submissionVersion: submission.version, status: "Under review" }, opts); if (!task) throw new DomainError("CONFLICT", "Review the latest submission version.");
        const intern = await active(submission.applicationId, session); await touch(intern, session); if (!["Approved", "Changes requested"].includes(p.decision)) throw new DomainError("INVALID_REQUEST", "Choose a review decision."); const feedback = text(p.feedback).slice(0, 10000); if (p.decision === "Changes requested" && !feedback) throw new DomainError("INVALID_REQUEST", "Explain the requested changes.");
        const updated = await submissions.findOneAndUpdate({ _id: submission._id, status: "Submitted" }, { $set: { status: p.decision, feedback, reviewedOn: now, reviewerAccountId: actor!.id } }, { ...opts, returnDocument: "after" });
        submissionProjectId = task.projectId; wholeProject = isProjectWork(task);
        await tasks.updateOne({ _id: task._id }, { $set: { status: p.decision, reviewedOn: now } }, opts);
        await outbox.enqueue("workReviewed", { submissionId: submission._id, applicationId: String(submission.applicationId) }, session);
        return plain(updated!);
      }
      if (method === "intern.update") {
        staff(actor); const intern = await interns.findOne({ _id: required(p.id, "intern") }, opts); if (!intern) throw new DomainError("NOT_FOUND", "Intern not found.");
        const patch = p.patch || {}, next = patch.status || intern.status; if (!["Active", "Completed", "Dropped", "Paused"].includes(next) || (intern.status === "Completed" && next !== "Completed")) throw new DomainError("CONFLICT", "This internship status cannot be changed.");
        // Pausing and resuming go through Warnings & standing, which records why and tells the intern.
        if (next !== intern.status && (next === "Paused" || (intern.status === "Paused" && next === "Active"))) throw new DomainError("CONFLICT", next === "Paused" ? "Pause the internship from Warnings & standing, so the reason is recorded and the intern is told." : "Resume the internship from Warnings & standing, so the intern is told.");
        if (next === "Completed" && !["Active", "Completed"].includes(intern.status)) throw new DomainError("CONFLICT", "Only active internships can be completed.");
        if (next === "Completed") {
          const open = await tasks.find({ applicationId: intern.applicationId, required: true, status: { $ne: "Approved" } }, opts).toArray();
          if (open.length) throw new DomainError("CONFLICT", `Approve every required task and project before completing this internship. Still open: ${open.slice(0, 3).map(task => `“${text(task.title)}”`).join(", ")}${open.length > 3 ? ` and ${open.length - 3} more` : ""}.`);
        }
        const updated = await interns.findOneAndUpdate({ _id: intern._id }, { $set: { status: next, ...(patch.batch !== undefined ? { batch: text(patch.batch).slice(0, 100) } : {}), ...(next === "Completed" ? { completedOn: intern.completedOn || day() } : {}) }, $inc: { revision: 1 } }, { ...opts, returnDocument: "after" });
        // Back at work: they need a way to submit the projects they are still on.
        if (next === "Active" && intern.status !== "Active") for (const project of await projects.find({ team: intern.applicationId, handIn: "project" }, { ...opts, projection: { _id: 1 } }).toArray()) await syncProjectWork(collection, project._id, session, now);
        return plain(updated!);
      }
      if (method === "certificate.generate") {
        staff(actor); if (!Array.isArray(p.internIds) || p.internIds.length > 100 || p.internIds.some((v: unknown) => typeof v !== "string")) throw new DomainError("INVALID_REQUEST", "Choose up to 100 interns.");
        // A fixed number of queries for the whole batch, whatever its size.
        const internIds = [...new Set(p.internIds)] as string[];
        const completed = new Map((await interns.find({ _id: { $in: internIds }, status: "Completed" }, opts).toArray()).map(row => [row._id, row]));
        if (completed.size !== internIds.length) throw new DomainError("CONFLICT", "Only completed internships can receive certificates.");
        const applicationIds = [...completed.values()].map(row => row.applicationId);
        if (await tasks.findOne({ applicationId: { $in: applicationIds }, required: true, status: { $ne: "Approved" } }, opts)) throw new DomainError("CONFLICT", "Required work must be approved before issuing a certificate.");
        const [existingRows, appRows] = await Promise.all([
          certificates.find({ internId: { $in: internIds } }, opts).toArray(),
          applications.find({ _id: { $in: applicationIds } }, opts).toArray(),
        ]);
        const existing = new Map(existingRows.map(row => [row.internId, row])), apps = new Map(appRows.map(row => [row._id, row]));
        // Certificates are issued to real interns normally, to test accounts only in Test mode.
        if (appRows.some(row => !rowInScope(row, dataScope(p, actor)))) throw new DomainError("CONFLICT", dataScope(p, actor) === "test" ? "Only test accounts get certificates in Test mode." : "Test accounts get their certificates in Test mode.");
        const created: Row[] = [];
        const generated = internIds.map(internId => {
          const prior = existing.get(internId); if (prior) return plain(prior);
          const intern = completed.get(internId)!, app = apps.get(intern.applicationId); if (!app) throw new DomainError("NOT_FOUND", "Application not found.");
          // A test account's certificate is marked as a test and never verifies as real.
          const certificate: Row = { _id: newId("CERT"), certificateNumber: newId("OLENTRA"), internId, applicationId: intern.applicationId, recipient: app.name, program: app.program, programId: app.programId, issuedOn: day(), status: "Issued", ...(app.test === true ? { test: true } : {}) };
          created.push(certificate); return plain(certificate);
        });
        if (created.length) await certificates.insertMany(created, opts);
        await outbox.enqueueMany(created.map(certificate => ({ type: "applicantStatus" as const, payload: { applicationId: String(certificate.applicationId), status: "certificate", certificateNumber: String(certificate.certificateNumber) } })), session);
        for (const certificate of created) await auditDecision(audit, session, actor, "certificate.issued", String(certificate.applicationId), { certificateNumber: certificate.certificateNumber });
        return generated;
      }
      if (method === "interview.schedule") {
        staff(actor);
        const applicationId = required(p.applicationId, "application");
        const application = await applications.findOne({ _id: applicationId }, opts);
        if (!application) throw new DomainError("NOT_FOUND", "Application not found.");
        if (application.status !== "Shortlisted") throw new DomainError("CONFLICT", "Only shortlisted applicants can be scheduled for an interview.");
        const scheduledAt = required(p.scheduledAt, "interview date and time", 40);
        const date = new Date(scheduledAt);
        if (Number.isNaN(date.getTime()) || date.toISOString() !== scheduledAt || date.getTime() <= Date.now()) throw new DomainError("INVALID_REQUEST", "Choose a future interview date and time.");
        const meetingUrl = required(validUrl(p.meetingUrl), "meeting link", 2000);
        const previous = await interviews.findOne({ applicationId }, opts);
        const interview = await interviews.findOneAndUpdate(
          { applicationId },
          {
            // The sequence goes up on every change so calendar invites update in place.
            $set: { scheduledAt, meetingUrl, updatedOn: now, status: "Scheduled" },
            $unset: { cancelledOn: "", cancelReason: "", reminderSentOn: "" },
            $inc: { sequence: 1 },
            $setOnInsert: { _id: newId("INTV"), applicationId, createdOn: now },
          },
          { ...opts, upsert: true, returnDocument: "after" },
        );
        if (!interview) throw new DomainError("CONFLICT", "The interview could not be saved.");
        await applications.updateOne(
          { _id: applicationId },
          { $push: { history: { id: newId("HST"), title: previous ? "Interview rescheduled" : "Interview scheduled", detail: `Interview scheduled for ${scheduledAt}.`, date: now } } as any },
          opts,
        );
        return plain(interview);
      }
      if (method === "interview.cancel") {
        staff(actor);
        const applicationId = required(p.applicationId, "application");
        const reason = text(p.reason).slice(0, 500);
        const interview = await interviews.findOneAndUpdate(
          { applicationId, status: { $ne: "Cancelled" } },
          { $set: { status: "Cancelled", cancelledOn: now, updatedOn: now, ...(reason ? { cancelReason: reason } : {}) }, $inc: { sequence: 1 } },
          { ...opts, returnDocument: "after" },
        );
        if (!interview) throw new DomainError("CONFLICT", "There's no scheduled interview to cancel.");
        await applications.updateOne({ _id: applicationId }, { $push: { history: { id: newId("HST"), title: "Interview cancelled", detail: reason ? `Interview cancelled: ${reason}` : "Interview cancelled.", date: now } } as any }, opts);
        return plain(interview);
      }
      throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
      })();
      const scheduledResult = result as any;
      if (scheduledResult.emailStatus) await outbox.enqueue("applicantStatus", { applicationId: scheduledResult.applicationId, status: scheduledResult.emailStatus, offerVersion: String(scheduledResult.emailSnapshot.version), offerSnapshot: JSON.stringify(scheduledResult.emailSnapshot) }, session);
      if (method === "onboarding.approve") {
        const offer = await offers.findOne({applicationId:scheduledResult.applicationId}, {session});
        await outbox.enqueue("applicantStatus", { applicationId: scheduledResult.applicationId, status: "onboarding", ...(offer ? {offerVersion:String(offer.currentVersion||1),offerSnapshot:JSON.stringify(offer)} : {}) }, session);
      }
      if (method === "interview.schedule" || method === "interview.cancel") {
        const interview = result as Record<string, any>;
        await outbox.enqueue("interview", { applicationId: String(interview.applicationId), interviewId: String(interview.id), scheduledAt: String(interview.scheduledAt), meetingUrl: String(interview.meetingUrl), sequence: String(interview.sequence || 0), status: String(interview.status), cancelReason: String(interview.cancelReason || "") }, session);
      }
      const issued = scheduledResult.emailSnapshot;
      const policyAudit = issued?.policy ? { policyVersion: issued.policy.version, policyProfile: issued.policy.profile, policyDigest: issued.policy.digest, offerVersion: issued.version } : {};
      if (method.startsWith("offer.revi")) await auditDecision(audit, session, actor, method, String(scheduledResult.applicationId), {version: p.version||issued?.version, reason: String(p.reason||""), startOn:issued?.startOn, endOn:issued?.endOn, ...policyAudit});
      // Decisions are audited in the same transaction as the change itself.
      if (method === "offer.send") await auditDecision(audit, session, actor, "offer.sent", String(scheduledResult.applicationId), { startOn: scheduledResult.startOn, endOn: scheduledResult.endOn, stipend: scheduledResult.stipend, ...policyAudit });
      if (method === "onboarding.approve" && result && !Array.isArray(result)) await auditDecision(audit, session, actor, "onboarding.approved", String((result as any).applicationId));
      if (method === "offer.enrollDirect") await auditDecision(audit, session, actor, "application.enrolledDirectly", String(scheduledResult.applicationId), { startOn: scheduledResult.startOn, endOn: scheduledResult.endOn, stipend: scheduledResult.stipend, agreementNote: scheduledResult.agreementNote, ...policyAudit });
      const rows = Array.isArray(result) ? result : [result];
      const applicationIds = [...new Set(rows.flatMap((row: any) => [row.applicationId, ...(row.team || []), ...(row.affectedApplications || [])]).filter(Boolean))];
      if (actor?.applicationId && !applicationIds.includes(actor.applicationId)) applicationIds.push(actor.applicationId);
      const labels: Record<string, string> = { "offer.revise": "Internship schedule revision awaiting your decision", "offer.revision.accept": "Schedule revision accepted", "offer.revision.decline": "Schedule revision declined", "offer.revision.withdraw": "Schedule revision withdrawn", "offer.enrollDirect": "Welcome! Your internship is confirmed", "offer.send": "Your internship offer is ready", "application.withdraw": "Application withdrawn", "interview.cancel": "Interview cancelled", "offer.extend": "Your offer deadline was extended", "offer.extendMany": "Your offer deadline was extended", "onboarding.document": "Onboarding document uploaded", "intern.assignMentor": "Your mentor was updated", "onboarding.reviewDocument": "Onboarding document reviewed", "offer.accept": "Internship offer accepted", "offer.decline": "Internship offer declined", "onboarding.submit": "Onboarding ready for approval", "onboarding.approve": "Your onboarding was approved", "project.link.access": "Repository access granted", "project.create": "You joined a project", "project.assign": "You joined a project", "project.removeMember": "You were removed from a project", "project.update": "Your project was updated", "project.delete": "Your project was deleted", "task.create": "A new task is ready", "task.createMany": "A new task is ready", "task.update": "Your task was updated", "task.delete": "Your task was deleted", "submission.create": "Work ready to review", "submission.review": "Your work was reviewed", "intern.update": "Internship status updated", "certificate.generate": "Your certificate is ready", "interview.schedule": "Interview scheduled" };
      const interviewScheduledAt = method === "interview.schedule" && !Array.isArray(result) && "scheduledAt" in result ? text(result.scheduledAt) : "";
      if (wholeProject) Object.assign(labels, { "submission.create": "A project is ready to review", "submission.review": "Your project was reviewed" });
      const label = (method === "project.link.access" && (result as any)?.status !== "granted") || (method === "offer.extendMany" && !(result as any)?.extended) ? undefined : labels[method];
      if (label && actor && !quiet) {
        if (applicationIds.length) await notifications.insertMany(applicationIds.map((applicationId: string) => ({ _id: newId("NTF"), recipientRole: actor.role === "company" ? "intern" : "company", applicationId, title: label, body: method === "interview.schedule" ? `Your interview is scheduled for ${interviewScheduledAt}. Open your portal for meeting details.` : label, href: submissionProjectId ? (actor.role === "company" ? `/intern/portal/projects/${encodeURIComponent(submissionProjectId)}` : `/intern/dashboard/projects/${encodeURIComponent(submissionProjectId)}?tab=tasks`) : actor.role === "company" ? (method === "project.link.access" ? `/intern/portal/projects/${encodeURIComponent(String((result as any).id))}` : "/intern/portal") : `/intern/dashboard/applications/${applicationId}`, createdOn: new Date().toISOString() })), { session });
        const activityApplications = applicationIds.length
          ? await applications.find({ _id: { $in: applicationIds } }, { session }).project({ name: 1, program: 1 }).toArray()
          : [];
        const activityDetails = activityApplications.map((application) => {
          const name = text(application.name) || "An applicant";
          const program = text(application.program) || "the internship program";
          if (method === "offer.accept" && (result as any)?.intern?.route === "instant") return `${name} accepted an instant offer and joined ${program}.`;
          if (method === "offer.accept") return `${name} accepted the ${program} offer.`;
          if (method === "offer.enrollDirect") return `${name} joined ${program} directly.`;
          if (method === "offer.decline") return `${name} declined the ${program} offer.`;
          if (method === "application.withdraw") return `${name} withdrew from ${program}.`;
          return `${name} · ${program}`;
        });
        const detail = activityDetails.length === 1
          ? activityDetails[0]
          : activityDetails.length > 1
            ? `${activityDetails.length} applicants · ${activityDetails.slice(0, 3).join("; ")}`
            : `${label} activity recorded.`;
        await activity.insertOne({ _id: newId("ACT"), title: label, detail, applicationId: applicationIds.length === 1 ? applicationIds[0] : null, icon: "briefcase", tone: "blue", occurredOn: new Date().toISOString() }, { session });
      }
      // Refresh teammates who share the project when an individual action changes their team totals.
      // Keep this separate from the recipients of notifications about the individual task.
      const first = Array.isArray(result) ? result[0] : scheduledResult;
      let teamProgressProjectId = submissionProjectId;
      if (["task.create", "task.createMany", "task.update", "task.delete"].includes(method)) teamProgressProjectId = text(first?.projectId);
      if (method === "project.assign" || method === "project.removeMember") teamProgressProjectId = text(first?.id);
      const eventRecipients = new Set<string>(applicationIds);
      if (teamProgressProjectId && applicationIds.length) {
        const teams = await collection("teams").find({ status: "Active", projectIds: teamProgressProjectId, members: { $in: applicationIds } }, { session, projection: { members: 1 } }).toArray();
        if (teams.length) {
          const project = await projects.findOne({ _id: teamProgressProjectId }, { session, projection: { team: 1 } });
          const assigned = new Set<string>(project?.team || []);
          for (const team of teams) for (const member of team.members || []) if (assigned.has(member)) eventRecipients.add(member);
        }
      }
      await events.insertOne({ _id: newId("EVT"), type: method, applicationIds: [...eventRecipients], createdAt: new Date() }, { session });
      if (scheduledResult.emailSnapshot) { const {emailSnapshot: _snapshot, emailStatus: _status, ...response}=scheduledResult; return response; }
      return result;
    });
  }
  async function snapshot(actor: Principal | null, view: DataScope = "real") {
    const empty = { interns: [], offers: [], onboarding: [], projects: [], tasks: [], submissions: [], certificates: [], interviews: [] };
    if (!actor) return empty;
    const intern = actor.role === "intern";
    const scope = intern ? null : await mentorScope(actor, interns);
    // Staff see real interns, or test accounts only in Test mode.
    const testIds = intern ? [] : [...await tests.ids()];
    const inScope = (id: string) => testIds.includes(id) === (view === "test");
    const filter: Record<string, unknown> = intern ? { applicationId: actor.applicationId }
      : scope ? { applicationId: { $in: scope.filter(inScope) } }
      : { applicationId: view === "test" ? { $in: testIds } : { $nin: testIds } };
    const modeFilter = view === "test" ? { $or: [{ test: true }, { team: { $in: testIds } }] } : { test: { $ne: true }, team: { $nin: testIds } };
    // Mentors: only projects with one of their interns on them.
    const projectFilter = intern ? { team: actor.applicationId } : scope ? { $and: [modeFilter, mentorProjectFilter(scope)] } : modeFilter;
    const read = (permission: string) => intern || can(actor, permission);
    const projectDetails = read("projects.read");
    const projectSummary = !projectDetails && can(actor, "projects.summary");
    // Avoid querying data this role cannot receive. For summary-only viewers,
    // MongoDB returns only the public project summary fields.
    const [i0, o0, on0, p0, t0, s0, c0, iv0] = await Promise.all([
      read("interns.read") ? interns.find(filter).limit(501).toArray() : Promise.resolve([]),
      intern || isAdmin(actor) ? offers.find(filter).limit(501).toArray() : Promise.resolve([]),
      intern || isAdmin(actor) ? onboarding.find(filter).limit(501).toArray() : Promise.resolve([]),
      projectDetails || projectSummary ? projects.find(projectFilter, projectSummary ? { projection: { _id: 1, name: 1, status: 1, progress: 1, dueOn: 1, program: 1 } } : {}).limit(501).toArray() : Promise.resolve([]),
      read("tasks.read") ? tasks.find(filter).limit(1001).toArray() : Promise.resolve([]),
      read("submissions.read") ? submissions.find(filter).sort({ submittedOn: -1 }).limit(1001).toArray() : Promise.resolve([]),
      read("certificates.read") ? certificates.find(filter).limit(501).toArray() : Promise.resolve([]),
      intern || can(actor, "applications.read") ? interviews.find(filter).sort({ scheduledAt: 1 }).limit(1001).toArray() : Promise.resolve([]),
    ]);
    // Each list is read one row past its cap, so a full list can say it was cut off.
    const truncated: Record<string, boolean> = {};
    const cap = <T,>(name: string, rows: T[], max: number) => { if (rows.length > max) { truncated[name] = true; return rows.slice(0, max); } return rows; };
    const i = cap("interns", i0, 500), o = cap("offers", o0, 500), on = cap("onboarding", on0, 500), p = cap("projects", p0, 500);
    const t = cap("tasks", t0, 1000), s = cap("submissions", s0, 1000), c = cap("certificates", c0, 500), iv = cap("interviews", iv0, 1000);
    // A plan hidden from interns is not even announced to them.
    const resolvedProjects = await resolveProjectAudiences(p, collection, undefined, scope);
    const projectRows: any[] = resolvedProjects.map(row => {
      if (!intern) return plain(trimProjectForMentor(row, scope));
      const { planHidden, resourceTeams, teamIds, teamSources, ...visible } = plain(row) as any;
      return { ...visible, links: internLinks(visible.links, actor.applicationId!), hasPlan: Boolean(visible.hasPlan) && planHidden !== true, memberCount: (row.team || []).length, team: [actor.applicationId] };
    });
    // Staff: every per-person row says which batch and schedule it belongs to, so the Overview can
    // narrow itself to the top-bar batch and Full-time / Part-time (Batch → schedule → role).
    if (!intern) {
      const ids = [...new Set([i, o, on, t, s, c, iv].flatMap(rows => rows.map((row: any) => String(row.applicationId || ""))).filter(Boolean))];
      const apps = ids.length ? await applications.find({ _id: { $in: ids } }, { projection: { batch: 1, schedule: 1 } }).toArray() : [];
      const appBy = new Map(apps.map(row => [String(row._id), row]));
      const internBy = new Map(i.map((row: any) => [String(row.applicationId), row]));
      const stamp = (row: any) => { const app = appBy.get(String(row.applicationId)); row.batch = batchOf(app, internBy.get(String(row.applicationId))) || row.batch || ""; if (app?.schedule && !row.schedule) row.schedule = app.schedule; };
      for (const rows of [i, o, on, t, s, c, iv]) for (const row of rows as any[]) stamp(row);
    }
    const projectIdsByApplication = new Map<string, string[]>();
    for (const project of projectRows) for (const applicationId of new Set<string>(project.team || [])) {
      const ids = projectIdsByApplication.get(applicationId) || []; ids.push(project.id); projectIdsByApplication.set(applicationId, ids);
    }
    return { interns: i.map(row => ({ ...plain(row), projectIds: projectIdsByApplication.get(row.applicationId) || [] })), offers: o.map(plain), onboarding: on.map(plain), projects: projectRows, tasks: t.map(row => intern ? { ...plain(row), links: internLinks(row.links, actor.applicationId!) } : plain(row)), submissions: s.map(plain), certificates: c.map(plain), interviews: iv.map(plain), truncated };
  }
  return { initialize, supports: (method: string) => names.has(method) || schedules.supports(method), execute, snapshot };
}
