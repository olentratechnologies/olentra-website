import { dataScope, rowInScope, type DataScope } from "../../shared/test-scope";
import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isAdmin } from "../access/policy";
import { batchOf, batchParam, inBatch } from "../programs/batches";
import { auditDecision } from "../audit/decision-audit";
import { AssessmentConfigError, DEFAULT_CHECKLIST, DEFAULT_CRITERIA, DEFAULT_DELIVERABLES, handInSentence, normalizeAssessmentConfig } from "./assessment-config.mjs";

/**
 * The Day-1 assignment for interns who accepted an offer: one brief, sent per intern with their own
 * 24-hour deadline, handed in as three links (video, live site, public GitHub repo), then scored by
 * an admin. It hangs off the accepted offer rather than a project, because interns who accepted a
 * formal offer aren't active interns (and so can't get tasks) until onboarding is approved.
 */
export const ASSESSMENT_HOURS = 24;
export const ASSESSMENT_REMINDER_HOURS = 4;
export const MAX_ASSESSMENT_SENDS = 500;
export const EXTEND_HOURS = [12, 24, 48];
/** The original (Software Engineer) scoring criteria, used when an assignment doesn't set its own. */
export const ASSESSMENT_CRITERIA = DEFAULT_CRITERIA;
type Deliverable = { id: string; label: string; type: string; required: boolean; hint?: string };
type Criterion = { id: string; label: string };
export const ASSESSMENT_DECISIONS = ["Qualified", "Not qualified", "On hold"] as const;
/** The email log names entries after the automated email. */
const ASSIGNED_LABEL = "Day-1 assignment";
const REMINDER_LABEL = "Day-1 assignment reminder";
const EXTENDED_LABEL = "Day-1 assignment extended";
/** A manual reminder can go to the same intern at most once an hour. */
export const MANUAL_REMINDER_GAP_MS = 3600_000;
const CLOSED_APPLICATION = ["Withdrawn", "Declined", "Rejected"];

export const DEFAULT_ASSESSMENT_TITLE = "Day-1 Assignment: Build a Professional 3D Website";
export const DEFAULT_ASSESSMENT_BRIEF = `Welcome aboard! This is your first task at Olentra. You have **24 hours** from when you receive it.

## What to build
Build **any professional, responsive 3D website you like**. It can be your own portfolio, a supermarket, a product launch: the idea is yours. Whatever you choose, it should feel **enterprise-level**: a 3D experience at its heart, clear sections, an about or details area and a working contact section. Make it polished, fast and accessible, something a real company would be proud to launch.

## Need an idea? Pick one of these, or bring your own
1. **Developer or designer portfolio:** an interactive 3D workspace scene that opens into your project showcase, skills, experience and a "hire me" contact form.
2. **Smart supermarket / online grocery store:** a 3D storefront or aisle where visitors browse categories, rotate products in 3D, see today's offers and contact the store.
3. **Real-estate developer:** a 3D tour of an apartment project with a floor-plan explorer, amenities, location highlights and a site-visit enquiry form.
4. **Electric vehicle brand launch:** a 360° 3D car configurator (colours, wheels, interior), key specifications and a test-drive booking form.
5. **SaaS or fintech product:** a 3D animated product hero (for example a payment card or a dashboard), features, pricing plans and a "request a demo" form.

## Tech stack (required)
- **Frontend:** Next.js, with 3D using Three.js, React Three Fiber or similar
- **Backend:** Bun with Elysia
- **Contact section:** the form must send a real email through your Elysia backend over **SMTP using an app password** (for example a Gmail app password)

## Keep it secure
- Keep the app password and every other secret in **environment variables**
- **Never commit secrets** to your repository

## Deploy it
Deploy anywhere you like. **Vercel** is a good choice for the Next.js frontend; host the backend on any platform. The live site must work, **including the contact form**.

## What to hand in (all three)
1. **Video link** (5–10 minutes) explaining your website, its architecture, how the contact email works and the decisions you made. Use YouTube (unlisted), Loom or Google Drive (anyone with the link can view).
2. **Live website link**
3. **Public GitHub repository link**, with a README covering setup, environment variables and deployment

## AI tools
You may use **any AI tools** you like. Be ready to explain everything you submit.

## Why this matters
This is a short test. Based on it, you'll be qualified to join upcoming projects and the selection process. If your skills and output match what we expect, the next steps will come from the Olentra team. Within **two days** we'll assign projects and divide everyone into teams working on individual projects. AI tools will be provided to you soon.

## How we evaluate
3D & frontend quality · Backend (Bun + Elysia) · Working SMTP contact email · Deployment · Code quality & GitHub · Communication in your video

Good luck. We're excited to see what you build!`;

type Row = Document & { _id: string };
type Delivery = { status: "queued" | "retrying" | "sent" | "failed" | "skipped"; at: string; error: string | null };
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "string" ? value : "";

/** An https link, or why it isn't one. */
function httpsUrl(value: unknown, label: string) {
  const raw = text(value);
  if (!raw) throw new DomainError("INVALID_REQUEST", `Add your ${label}.`);
  let url: URL;
  try { url = new URL(raw); } catch { throw new DomainError("INVALID_REQUEST", `Your ${label} isn't a valid link. Copy it from the browser's address bar.`); }
  if (url.protocol !== "https:") throw new DomainError("INVALID_REQUEST", `Your ${label} must start with https://.`);
  if (url.username || url.password) throw new DomainError("INVALID_REQUEST", `Remove the username or password from your ${label}.`);
  if (raw.length > 500) throw new DomainError("INVALID_REQUEST", `Your ${label} is too long.`);
  return url;
}

/** How the original hand-in items are named in messages. */
const MESSAGE_LABELS: Record<string, string> = { videoUrl: "video link", liveUrl: "live website link", repoUrl: "GitHub repository link" };

/**
 * Validates a hand-in against what the assignment asked for (by default the original three links:
 * video, live site, public GitHub repository). Exported for tests.
 */
export function validateDeliverables(input: Record<string, unknown>, deliverables: readonly Deliverable[] = DEFAULT_DELIVERABLES) {
  const values: Record<string, string> & { videoUrl?: string; liveUrl?: string; repoUrl?: string } = {};
  for (const item of deliverables) {
    const label = MESSAGE_LABELS[item.id] || item.label.toLowerCase();
    const raw = text(input[item.id]);
    if (!raw) {
      if (item.required) throw new DomainError("INVALID_REQUEST", `Add your ${label}.`);
      values[item.id] = "";
      continue;
    }
    if (item.type === "text") {
      if (raw.length > 3000) throw new DomainError("INVALID_REQUEST", `Keep your ${label} to 3,000 characters.`);
      values[item.id] = raw;
      continue;
    }
    const url = httpsUrl(raw, label);
    if (item.type === "github" && (url.hostname.replace(/^www\./, "") !== "github.com" || !/^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname.replace(/\.git$/, "")))) {
      throw new DomainError("INVALID_REQUEST", "Your GitHub link must point to a repository, like https://github.com/your-name/your-repo.");
    }
    if (item.type === "website" && ["github.com", "www.github.com"].includes(url.hostname)) throw new DomainError("INVALID_REQUEST", `Your ${label} should be the deployed site (for example on Vercel), not the GitHub repository.`);
    values[item.id] = item.type === "github" ? url.toString().replace(/\/$/, "") : url.toString();
  }
  const notes = text(input.notes);
  if (notes.length > 3000) throw new DomainError("INVALID_REQUEST", "Keep your notes to 3,000 characters.");
  return { ...values, notes };
}
/** What an assignment that was sent asked for (older ones asked for the original three links). */
const deliverablesOf = (row: Document): Deliverable[] => Array.isArray(row?.deliverables) && row.deliverables.length ? row.deliverables : [...DEFAULT_DELIVERABLES];
const criteriaOf = (row: Document): Criterion[] => Array.isArray(row?.criteria) && row.criteria.length ? row.criteria : [...DEFAULT_CRITERIA];
const checklistOf = (row: Document): string[] => Array.isArray(row?.checklist) ? row.checklist : [...DEFAULT_CHECKLIST];

/** More time counts from the later of the current deadline and now, so a missed deadline still gets real time. */
export function extendedDueAt(dueAt: string, hours: number, now = Date.now()) {
  const current = Date.parse(dueAt);
  return new Date(Math.max(Number.isFinite(current) ? current : now, now) + hours * 3600_000).toISOString();
}

export type AssessmentStatus = "Not opened" | "Opened" | "Submitted" | "Submitted late" | "Missed" | "Reviewed";
export function assessmentStatus(row: Document, now = Date.now()): AssessmentStatus {
  if (row.review?.decision) return "Reviewed";
  if (row.submission?.submittedAt) return row.submission.late ? "Submitted late" : "Submitted";
  if (Date.parse(row.dueAt) <= now) return "Missed";
  return row.openedAt ? "Opened" : "Not opened";
}

export function createAssessments({ collection, transact, enqueue }: {
  collection: (name: string) => Collection<Row>;
  transact: <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
  enqueue: (payload: Record<string, string>, session: ClientSession) => Promise<unknown>;
}) {
  const assessments = collection("assessments"), offers = collection("offers"), applications = collection("applications"), interns = collection("interns"), settings = collection("settings");
  const audit = collection("staff_audit");

  /**
   * The brief new assignments are sent with: a role's own, if it has one, otherwise the default
   * (`settings/assessment`, the original Software Engineer assignment unless edited).
   */
  async function brief(programId = "", session?: ClientSession) {
    const opts = session ? { session } : {};
    const own = programId ? await settings.findOne({ _id: `assessment:${programId}` }, opts) : null;
    const row = own || await settings.findOne({ _id: "assessment" }, opts);
    const config = { deliverables: deliverablesOf(row || {}), criteria: criteriaOf(row || {}), checklist: checklistOf(row || {}) };
    return { title: text(row?.title) || DEFAULT_ASSESSMENT_TITLE, brief: text(row?.brief) || DEFAULT_ASSESSMENT_BRIEF, customized: Boolean(row?.brief), ...config, programId: own ? programId : null, inherited: Boolean(programId) && !own };
  }

  async function deliveries(ids: string[], status = "assessment-assigned", label = ASSIGNED_LABEL) {
    const [queued, logged] = await Promise.all([
      collection("outbox").find({ type: "applicantStatus", "payload.status": status, "payload.applicationId": { $in: ids } }, { projection: { payload: 1, status: 1, attempts: 1, lastError: 1, createdAt: 1, sentAt: 1 } }).toArray(),
      collection("email_log").find({ applicationId: { $in: ids }, label }, { projection: { applicationId: 1, status: 1, error: 1, at: 1 } }).toArray(),
    ]);
    const latest = new Map<string, Delivery & { queuedAt: string }>();
    const keep = (id: string, next: Delivery & { queuedAt: string }) => { const current = latest.get(id); if (!current || next.queuedAt > current.queuedAt) latest.set(id, next); };
    for (const row of logged) keep(String(row.applicationId), { status: row.status === "failed" ? "failed" : "sent", queuedAt: iso(row.at), at: iso(row.at), error: row.error ? String(row.error) : null });
    for (const row of queued) {
      const status = row.status === "sent" ? "sent" : row.status === "failed" ? "failed" : row.status === "superseded" ? "skipped" : row.attempts > 0 ? "retrying" : "queued";
      keep(String(row.payload?.applicationId), { status, queuedAt: iso(row.createdAt), at: iso(row.sentAt) || iso(row.createdAt), error: status === "failed" || status === "retrying" ? String(row.lastError || "") || null : null });
    }
    return latest;
  }

  /** Everyone with an accepted offer who is still on track, and whether they already have the assignment. */
  async function eligible(params: { schedule?: unknown; batch?: unknown; ids?: string[]; scope?: DataScope }, session?: ClientSession) {
    const opts = session ? { session } : {};
    const accepted = await offers.find({ status: "Accepted", ...(params.ids ? { applicationId: { $in: params.ids } } : {}) }, { ...opts, projection: { applicationId: 1, startOn: 1 } }).limit(20_000).toArray();
    const ids = accepted.map(row => String(row.applicationId));
    const [apps, internRows, sent] = await Promise.all([
      applications.find({ _id: { $in: ids } }, { ...opts, projection: { name: 1, email: 1, schedule: 1, status: 1, program: 1, programId: 1, test: 1, batch: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids } }, { ...opts, projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
      assessments.find({ applicationId: { $in: ids } }, { ...opts, projection: { applicationId: 1, sentAt: 1, dueAt: 1 } }).toArray(),
    ]);
    const appBy = new Map(apps.map(row => [String(row._id), row])), internBy = new Map(internRows.map(row => [String(row.applicationId), row])), sentBy = new Map(sent.map(row => [String(row.applicationId), row]));
    const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null, batch = batchParam(params.batch);
    return accepted.flatMap(offer => {
      const applicationId = String(offer.applicationId), app = appBy.get(applicationId), intern = internBy.get(applicationId), already = sentBy.get(applicationId);
      if (!app?.email || CLOSED_APPLICATION.includes(String(app.status))) return [];
      // Real interns normally; test accounts only in Test mode.
      if (!rowInScope(app, params.scope || "real")) return [];
      if (intern && intern.status !== "Active") return [];
      if (schedule && app.schedule !== schedule) return [];
      if (!inBatch(batch, app, intern)) return [];
      return [{ applicationId, name: String(app.name || ""), email: String(app.email), scheduleId: String(app.schedule || ""), batch: batchOf(app, intern), program: String(app.program || ""), programId: String(app.programId || ""), startOn: typeof offer.startOn === "string" ? offer.startOn : null, sentAt: already ? iso(already.sentAt) : null, dueAt: already ? iso(already.dueAt) : null }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Assignments not reviewed yet, for interns whose application is still open: by default only those
   * not handed in; with `handedIn`, also those who handed in (they can update until it's reviewed).
   */
  async function openAssignments(params: { schedule?: unknown; batch?: unknown; ids?: string[] | null; handedIn?: boolean; scope?: DataScope }, session?: ClientSession) {
    const opts = session ? { session } : {};
    const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null, batch = batchParam(params.batch);
    const rows = await assessments.find({ ...(params.handedIn ? {} : { "submission.submittedAt": { $exists: false } }), review: { $exists: false }, ...(params.ids ? { applicationId: { $in: params.ids } } : {}) }, opts).limit(20_000).toArray();
    const ids = rows.map(row => String(row.applicationId));
    const [apps, internRows] = await Promise.all([
      applications.find({ _id: { $in: ids } }, { ...opts, projection: { name: 1, email: 1, schedule: 1, program: 1, status: 1, test: 1, batch: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids } }, { ...opts, projection: { applicationId: 1, batch: 1 } }).toArray(),
    ]);
    const appBy = new Map(apps.map(row => [String(row._id), row])), internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
    return rows.flatMap(row => {
      const app = appBy.get(String(row.applicationId)), intern = internBy.get(String(row.applicationId));
      if (!app?.email || CLOSED_APPLICATION.includes(String(app.status))) return [];
      if (!rowInScope(app, params.scope || "real")) return [];
      if (schedule && app.schedule !== schedule) return [];
      if (!inBatch(batch, app, intern)) return [];
      return [{ row, app, batch: batchOf(app, intern) }];
    }).sort((a, b) => String(a.app.name || "").localeCompare(String(b.app.name || "")));
  }

  /** What an admin sees per assignment. */
  function adminRow(row: Row, app: Row | undefined, delivery: Delivery | null, now: number, batch?: string) {
    return {
      id: row._id, applicationId: row.applicationId, name: String(app?.name || row.name || ""), email: String(app?.email || row.email || ""), scheduleId: String(app?.schedule || ""), ...(batch !== undefined ? { batch } : {}), program: String(app?.program || ""),
      sentAt: iso(row.sentAt), dueAt: iso(row.dueAt), openedAt: iso(row.openedAt) || null, extendedAt: iso(row.extendedAt) || null,
      status: assessmentStatus(row, now), submission: row.submission || null, review: row.review || null, delivery,
      deliverables: deliverablesOf(row), criteria: criteriaOf(row),
    };
  }

  /** What the intern sees: the brief they were sent, the deadline and their hand-in. */
  function internView(row: Row) {
    // The review itself stays with the company; the intern only sees that it was reviewed.
    return { id: row._id, title: row.title, brief: row.brief, deliverables: deliverablesOf(row), checklist: checklistOf(row), sentAt: iso(row.sentAt), dueAt: iso(row.dueAt), extendedAt: iso(row.extendedAt) || null, previousDueAt: iso(row.previousDueAt) || null, status: assessmentStatus(row), submission: row.submission || null, reviewed: Boolean(row.review?.decision) };
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    const now = new Date(), nowIso = now.toISOString();

    // ---- Interns ----
    if (method === "assessment.mine" || method === "assessment.submit") {
      if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in with your candidate account.");
      const applicationId = actor.applicationId;
      if (method === "assessment.mine") {
        const row = await assessments.findOne({ applicationId });
        if (!row) return { assessment: null };
        // "peek" is the portal's nav and dashboard checking for one; only opening the page counts as opened.
        if (p.peek === true) return { assessment: { id: row._id, title: row.title, dueAt: iso(row.dueAt), extendedAt: iso(row.extendedAt) || null, previousDueAt: iso(row.previousDueAt) || null, status: assessmentStatus(row), submitted: Boolean(row.submission?.submittedAt), reviewed: Boolean(row.review?.decision) } };
        if (!row.openedAt) await assessments.updateOne({ _id: row._id, openedAt: { $exists: false } }, { $set: { openedAt: nowIso } });
        return { assessment: internView({ ...row, openedAt: row.openedAt || nowIso }) };
      }
      const sent = await assessments.findOne({ applicationId }, { projection: { deliverables: 1 } });
      // Checked against what this intern's assignment asked for.
      const deliverables = validateDeliverables(p, deliverablesOf(sent || {}));
      return transact(key, actor, { method, params: p }, async session => {
        const row = await assessments.findOne({ applicationId }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "You don't have an assignment yet.");
        if (row.review?.decision) throw new DomainError("CONFLICT", "Your assignment has already been reviewed, so it can't be changed.");
        const late = Date.parse(row.dueAt) < now.getTime();
        const submission = { ...deliverables, submittedAt: nowIso, late, version: Number(row.submission?.version || 0) + 1, firstSubmittedAt: row.submission?.firstSubmittedAt || nowIso };
        await assessments.updateOne({ _id: row._id }, { $set: { submission, ...(row.openedAt ? {} : { openedAt: nowIso }) } }, { session });
        await enqueue({ applicationId, status: "assessment-received", assessmentVersion: String(submission.version) }, session);
        await collection("notifications").insertOne({ _id: `NTF-${randomUUID()}`, recipientRole: "company", applicationId, title: late ? "Day-1 assignment submitted late" : "Day-1 assignment submitted", body: `${String(row.name || "An intern")} handed in their Day-1 assignment.`, href: "/intern/dashboard/assignments", createdOn: nowIso }, { session });
        return { assessment: internView({ ...row, submission }) };
      });
    }

    // ---- Admins ----
    if (!actor || !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required for Day-1 assignments.");
    /**
     * Gives one intern more time: a new deadline, the automatic reminder re-armed, a hand-in that now
     * falls inside the deadline no longer counts as late, an in-app notice, and optionally the email.
     */
    const extendOne = async (row: Row, hours: number, notify: boolean, session: ClientSession, bulk = false) => {
      const applicationId = String(row.applicationId), dueAt = extendedDueAt(row.dueAt, hours, now.getTime());
      const handedIn = iso(row.submission?.submittedAt);
      const onTime = Boolean(handedIn) && Boolean(row.submission?.late) && Date.parse(handedIn) <= Date.parse(dueAt);
      await assessments.updateOne({ _id: row._id }, { $set: { dueAt, extendedAt: nowIso, previousDueAt: row.dueAt, ...(onTime ? { "submission.late": false } : {}) }, $unset: { reminderSentAt: "" } }, { session });
      if (notify) await enqueue({ applicationId, status: "assessment-extended", dueAt }, session);
      await collection("notifications").insertOne({ _id: `NTF-${randomUUID()}`, recipientRole: "intern", applicationId, title: "Your Day-1 assignment deadline was extended", body: handedIn ? "You can update your hand-in until the new deadline." : "Hand in your work before the new deadline.", href: "/intern/portal/assignment", createdOn: nowIso }, { session });
      await auditDecision(audit, session, actor, "assessment.extended", applicationId, { from: row.dueAt, to: dueAt, hours, notify, ...(bulk ? { bulk: true } : {}), ...(handedIn ? { handedIn: true } : {}) });
      return { applicationId, dueAt, handedIn: Boolean(handedIn) };
    };
    const programId = typeof p.programId === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.programId) ? p.programId : "";
    if (method === "assessment.brief.get") {
      return { ...(await brief(programId)), defaultTitle: DEFAULT_ASSESSMENT_TITLE, defaultBrief: DEFAULT_ASSESSMENT_BRIEF, defaults: { deliverables: DEFAULT_DELIVERABLES, criteria: DEFAULT_CRITERIA, checklist: DEFAULT_CHECKLIST }, hours: ASSESSMENT_HOURS };
    }
    if (method === "assessment.brief.save") {
      const reset = p.reset === true;
      const title = text(p.title), body = text(p.brief);
      if (!reset && (!title || title.length > 160 || !body || body.length > 20_000)) throw new DomainError("INVALID_REQUEST", "Enter a title of up to 160 characters and a brief of up to 20,000 characters.");
      let config: ReturnType<typeof normalizeAssessmentConfig> | null = null;
      if (!reset) {
        try { config = normalizeAssessmentConfig(p); }
        catch (error) { if (error instanceof AssessmentConfigError) throw new DomainError("INVALID_REQUEST", error.message); throw error; }
      }
      if (programId && !(await collection("programs").findOne({ _id: programId }, { projection: { _id: 1 } }))) throw new DomainError("NOT_FOUND", "That internship role doesn't exist.");
      // A role's own assignment lives beside the default; resetting a role makes it use the default again.
      const docId = programId ? `assessment:${programId}` : "assessment";
      return transact(key, actor, { method, params: p }, async session => {
        if (reset && programId) await settings.deleteOne({ _id: docId }, { session });
        else await settings.updateOne({ _id: docId }, reset ? { $unset: { title: "", brief: "", deliverables: "", criteria: "", checklist: "" } } : { $set: { title, brief: body, ...config, updatedAt: nowIso } }, { session, upsert: true });
        await auditDecision(audit, session, actor, "assessment.briefSaved", docId, { reset, ...(programId ? { programId } : {}) });
        return brief(programId, session);
      });
    }
    if (method === "assessment.eligible") {
      const items = await eligible({ schedule: p.schedule, batch: p.batch, scope: dataScope(p, actor) });
      const delivery = await deliveries(items.filter(item => item.sentAt).map(item => item.applicationId));
      const rows = items.map(item => ({ ...item, delivery: delivery.get(item.applicationId) ?? null }));
      return { count: rows.length, pending: rows.filter(row => !row.sentAt).length, items: rows };
    }
    if (method === "assessment.remindable" || method === "assessment.remind") {
      // Everyone who hasn't handed in, with whether they can be reminded now.
      const schedule = p.schedule === "full_time" || p.schedule === "part_time" ? p.schedule : null;
      const chosen = method === "assessment.remind" && Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : null;
      if (method === "assessment.remind" && (!chosen?.length || chosen.length > MAX_ASSESSMENT_SENDS)) throw new DomainError("INVALID_REQUEST", "Choose who to remind.");
      const list = async (session?: ClientSession) => (await openAssignments({ schedule, batch: p.batch, ids: chosen, scope: dataScope(p, actor) }, session)).map(({ row, app, batch }) => {
        const status = assessmentStatus(row, now.getTime());
        const lastReminderAt = iso(row.lastManualReminderAt) || null;
        const blocked = status === "Missed" ? "The deadline has passed. Give more time first."
          : Date.parse(lastReminderAt || "") > now.getTime() - MANUAL_REMINDER_GAP_MS ? "Reminded in the last hour." : null;
        return { id: row._id, applicationId: String(row.applicationId), name: String(app.name || ""), email: String(app.email), scheduleId: String(app.schedule || ""), batch, program: String(app.program || ""), status, dueAt: iso(row.dueAt), openedAt: iso(row.openedAt) || null, lastReminderAt, blocked };
      });
      if (method === "assessment.remindable") {
        const items = await list();
        const delivery = await deliveries(items.map(item => item.applicationId), "assessment-reminder", REMINDER_LABEL);
        const rows = items.map(item => ({ ...item, delivery: delivery.get(item.applicationId) ?? null }));
        return { count: rows.length, pending: rows.filter(row => !row.blocked).length, items: rows };
      }
      return transact(key, actor, { method, params: p }, async session => {
        const items = await list(session);
        const found = new Set(items.map(item => item.applicationId));
        const skipped: { applicationId: string; reason: string }[] = chosen!.filter(id => !found.has(id)).map(applicationId => ({ applicationId, reason: "Already handed in, or has no assignment." }));
        const reminded: string[] = [];
        for (const item of items) {
          if (item.blocked) { skipped.push({ applicationId: item.applicationId, reason: item.blocked }); continue; }
          await assessments.updateOne({ _id: item.id }, { $set: { lastManualReminderAt: nowIso } }, { session });
          await enqueue({ applicationId: item.applicationId, status: "assessment-reminder" }, session);
          await auditDecision(audit, session, actor, "assessment.reminded", item.applicationId, { status: item.status });
          reminded.push(item.applicationId);
        }
        return { reminded: reminded.length, applicationIds: reminded, skipped };
      });
    }
    if (method === "assessment.extendable") {
      // Everyone not reviewed yet (missed deadlines and hand-ins included), with their latest "extended" email.
      const items = (await openAssignments({ schedule: p.schedule, batch: p.batch, handedIn: true, scope: dataScope(p, actor) })).map(({ row, app, batch }) => ({
        id: row._id, applicationId: String(row.applicationId), name: String(app.name || ""), email: String(app.email), scheduleId: String(app.schedule || ""), batch, program: String(app.program || ""),
        status: assessmentStatus(row, now.getTime()), dueAt: iso(row.dueAt), extendedAt: iso(row.extendedAt) || null, openedAt: iso(row.openedAt) || null, submittedAt: iso(row.submission?.submittedAt) || null,
      }));
      const delivery = await deliveries(items.map(item => item.applicationId), "assessment-extended", EXTENDED_LABEL);
      return { count: items.length, hours: EXTEND_HOURS, items: items.map(item => ({ ...item, delivery: delivery.get(item.applicationId) ?? null })) };
    }
    if (method === "assessment.extendMany") {
      const hours = Number(p.hours);
      if (!EXTEND_HOURS.includes(hours)) throw new DomainError("INVALID_REQUEST", "Extend by 12, 24 or 48 hours.");
      const chosen = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : [];
      if (!chosen.length || chosen.length > MAX_ASSESSMENT_SENDS) throw new DomainError("INVALID_REQUEST", "Choose who should get more time.");
      const notify = p.notify !== false;
      return transact(key, actor, { method, params: p }, async session => {
        // Chosen by ID in any schedule (as before), but never outside the page's batch.
        const open = await openAssignments({ ids: chosen, batch: p.batch, handedIn: true, scope: dataScope(p, actor) }, session);
        const found = new Set(open.map(({ row }) => String(row.applicationId)));
        const skipped: { applicationId: string; reason: string }[] = chosen.filter(id => !found.has(id)).map(applicationId => ({ applicationId, reason: "Already reviewed, or no assignment." }));
        const extended: { applicationId: string; dueAt: string; handedIn: boolean }[] = [];
        for (const { row } of open) extended.push(await extendOne(row, hours, notify, session, true));
        return { extended: extended.length, handedIn: extended.filter(item => item.handedIn).length, items: extended, skipped, hours, notified: notify };
      });
    }
    if (method === "assessment.list") {
      const schedule = p.schedule === "full_time" || p.schedule === "part_time" ? p.schedule : null, batch = batchParam(p.batch);
      const rows = await assessments.find({}).sort({ sentAt: -1 }).limit(20_000).toArray();
      const ids = rows.map(row => String(row.applicationId));
      const [apps, internRows, delivery] = await Promise.all([
        applications.find({ _id: { $in: ids } }, { projection: { name: 1, email: 1, schedule: 1, program: 1, test: 1, batch: 1 } }).toArray(),
        interns.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, batch: 1 } }).toArray(),
        deliveries(ids),
      ]);
      const appBy = new Map(apps.map(row => [String(row._id), row])), internBy = new Map(internRows.map(row => [String(row.applicationId), row]));
      const scope = dataScope(p, actor);
      const items = rows.flatMap(row => {
        const app = appBy.get(String(row.applicationId)), intern = internBy.get(String(row.applicationId));
        if (!rowInScope(app, scope) || (schedule && app?.schedule !== schedule) || !inBatch(batch, app, intern)) return [];
        return [adminRow(row, app, delivery.get(String(row.applicationId)) ?? null, now.getTime(), batchOf(app, intern))];
      });
      const counts: Record<string, number> = {};
      for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1;
      const decisions: Record<string, number> = {};
      for (const item of items) if (item.review?.decision) decisions[item.review.decision] = (decisions[item.review.decision] || 0) + 1;
      // `criteria` here is only the original (Software Engineer) set, kept for older dashboards.
      // Each item carries the `criteria` and `deliverables` its own assignment was sent with; use those.
      return { total: items.length, counts, decisions, criteria: ASSESSMENT_CRITERIA, items };
    }
    if (method === "assessment.sendMany") {
      const chosen = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : [];
      if (!chosen.length || chosen.length > MAX_ASSESSMENT_SENDS) throw new DomainError("INVALID_REQUEST", "Choose who should get the assignment.");
      return transact(key, actor, { method, params: p }, async session => {
        // Each intern gets their role's assignment (or the default); read each brief once.
        const briefs = new Map<string, Awaited<ReturnType<typeof brief>>>();
        const briefFor = async (role: string) => { if (!briefs.has(role)) briefs.set(role, await brief(role, session)); return briefs.get(role)!; };
        // Chosen by ID in any schedule (as before), but never outside the page's batch.
        const items = await eligible({ ids: chosen, batch: p.batch, scope: dataScope(p, actor) }, session);
        const found = new Set(items.map(item => item.applicationId));
        const skipped: { applicationId: string; reason: string }[] = chosen.filter(id => !found.has(id)).map(applicationId => ({ applicationId, reason: "No accepted offer, or no longer on track." }));
        const sent: string[] = [];
        const dueAt = new Date(now.getTime() + ASSESSMENT_HOURS * 3600_000).toISOString();
        for (const item of items) {
          if (item.sentAt) { skipped.push({ applicationId: item.applicationId, reason: "Already has the assignment." }); continue; }
          const chosenBrief = await briefFor(item.programId);
          // A copy of what was asked, so later edits to the brief never change an assignment already sent.
          const row: Row = { _id: `ASM-${randomUUID()}`, applicationId: item.applicationId, programId: item.programId, name: item.name, email: item.email, title: chosenBrief.title, brief: chosenBrief.brief, deliverables: chosenBrief.deliverables, criteria: chosenBrief.criteria, checklist: chosenBrief.checklist, sentAt: nowIso, dueAt, sentBy: actor.id };
          // The unique index on applicationId stops a double send racing past the check above.
          await assessments.insertOne(row, { session });
          await enqueue({ applicationId: item.applicationId, status: "assessment-assigned" }, session);
          await auditDecision(audit, session, actor, "assessment.sent", item.applicationId, { dueAt });
          sent.push(item.applicationId);
        }
        return { sent: sent.length, applicationIds: sent, skipped, dueAt };
      });
    }
    if (method === "assessment.review") {
      const id = text(p.id);
      const decision = text(p.decision);
      if (!ASSESSMENT_DECISIONS.includes(decision as any)) throw new DomainError("INVALID_REQUEST", "Choose Qualified, Not qualified or On hold.");
      const notes = text(p.notes);
      if (notes.length > 5000) throw new DomainError("INVALID_REQUEST", "Keep review notes to 5,000 characters.");
      return transact(key, actor, { method, params: p }, async session => {
        const row = await assessments.findOne({ _id: id }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Assignment not found.");
        // Scored on the criteria this assignment was sent with.
        const criteria = criteriaOf(row);
        const scores: Record<string, number> = {};
        for (const criterion of criteria) {
          const value = Number(p.scores?.[criterion.id]);
          if (!Number.isInteger(value) || value < 1 || value > 5) throw new DomainError("INVALID_REQUEST", `Score “${criterion.label}” from 1 to 5.`);
          scores[criterion.id] = value;
        }
        if (!row.submission?.submittedAt && decision !== "Not qualified") throw new DomainError("CONFLICT", "Nothing was handed in. Only “Not qualified” can be recorded without a submission.");
        const total = Object.values(scores).reduce((sum, value) => sum + value, 0);
        const review = { scores, total, max: criteria.length * 5, notes, decision, reviewerId: actor.id, reviewerName: actor.name, reviewedAt: nowIso };
        await assessments.updateOne({ _id: row._id }, { $set: { review } }, { session });
        await auditDecision(audit, session, actor, "assessment.reviewed", String(row.applicationId), { decision, total });
        return adminRow({ ...row, review }, undefined, null, now.getTime());
      });
    }
    if (method === "assessment.reopen") {
      // Undo a review so it can be scored again (or the intern can resubmit).
      return transact(key, actor, { method, params: p }, async session => {
        const row = await assessments.findOneAndUpdate({ _id: text(p.id), review: { $exists: true } }, { $unset: { review: "" } }, { session, returnDocument: "after" });
        if (!row) throw new DomainError("CONFLICT", "This assignment hasn't been reviewed.");
        await auditDecision(audit, session, actor, "assessment.reopened", String(row.applicationId));
        return adminRow(row, undefined, null, now.getTime());
      });
    }
    if (method === "assessment.extend") {
      const hours = Number(p.hours);
      if (!EXTEND_HOURS.includes(hours)) throw new DomainError("INVALID_REQUEST", "Extend by 12, 24 or 48 hours.");
      return transact(key, actor, { method, params: p }, async session => {
        const row = await assessments.findOne({ _id: text(p.id) }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Assignment not found.");
        if (row.review?.decision) throw new DomainError("CONFLICT", "This assignment has been reviewed. Reopen it first.");
        const { dueAt } = await extendOne(row, hours, p.notify === true, session);
        const updated = await assessments.findOne({ _id: row._id }, { session });
        return adminRow(updated || { ...row, dueAt, extendedAt: nowIso }, undefined, null, now.getTime());
      });
    }
    throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
  }

  return {
    initialize: () => Promise.all([assessments.createIndex({ applicationId: 1 }, { unique: true }), assessments.createIndex({ dueAt: 1 })]),
    supports: (method: string) => method.startsWith("assessment."),
    execute,
  };
}

/** The required hand-in items in a sentence, for the assignment emails. */
export const assignmentHandIn = (row: Document | null | undefined) => handInSentence(deliverablesOf(row || {}) as any);

/** What an intern handed in, as "label: value" lines for the receipt email (the original items keep their short names). */
const SHORT_LABELS: Record<string, string> = { videoUrl: "Video", liveUrl: "Live website", repoUrl: "GitHub repository" };
export function handedInItems(row: Document) {
  return deliverablesOf(row).flatMap(item => {
    const value = text(row.submission?.[item.id]);
    if (!value) return [];
    return [{ label: SHORT_LABELS[item.id] || item.label, value: item.type === "text" && value.length > 300 ? `${value.slice(0, 300)}…` : value }];
  });
}
