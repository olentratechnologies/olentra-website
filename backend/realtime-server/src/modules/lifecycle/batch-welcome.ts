import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { applicationScope, dataScope, rowInScope, type DataScope } from "../../shared/test-scope";
import { requireAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { interviewTimeLabel } from "../interviews/ics";
import { batchOf, batchParam } from "../programs/batches";
import { CLOSED_APPLICATION, stillInterning } from "./still-interning";
import { latestDeliveries, type ReminderDelivery } from "./deliveries";

/**
 * A batch's welcome email: sent once per batch, by an admin, to everyone in the batch who accepted
 * an offer, inviting them to the batch's first live session (with a calendar invite).
 *
 * - `batch_welcomes` has one row per batch and mode (`real:Batch 2`, `test:Batch 2`). Its id is the
 *   lock: a second send can't insert it, so the button works once.
 * - `batch_welcome_recipients` has one row per person (`<welcome id>#<application id>`), so nobody
 *   gets it twice, including from "Send to new people" for those who accept later.
 * - Emails go through the outbox as the automated "batch-welcome" email, so the copy is editable in
 *   Settings → Templates, and the Email log and the "Sending emails" bar show them.
 */
type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

export const BATCH_WELCOME_STATUS = "batch-welcome";
/** The email log names entries after the automated email. */
export const BATCH_WELCOME_LABEL = "Batch welcome & first session";
export const MAX_WELCOME_RECIPIENTS = 500;
/** One test email per admin every 30 seconds (double-click safety). */
const TEST_GAP_MS = 30_000;
const MAX_LEAD_DAYS = 180;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const oneLine = (value: unknown) => text(value).replace(/\s+/g, " ");
const makeId = (prefix: string) => `${prefix}-${randomUUID()}`;

export type WelcomeSession = { title: string; startsAt: string; minutes: number; meetingUrl: string };
export type WelcomePerson = { applicationId: string; name: string; email: string; program: string; scheduleId: string; startOn: string | null; joined: boolean };

/** The id of a batch's welcome record in a mode: the lock that makes it a one-time send. */
export const welcomeIdFor = (scope: DataScope, batch: string) => `${scope}:${batch}`;
const recipientId = (welcomeId: string, applicationId: string) => `${welcomeId}#${applicationId}`;

/** The batch a request is about. Never "all batches": a welcome email is for one batch. */
export function welcomeBatch(value: unknown) {
  const batch = batchParam(value);
  if (!batch) throw new DomainError("INVALID_REQUEST", "Choose one batch in the top bar first.");
  return batch;
}

/** The session the email invites people to, checked: a future start, 15–240 minutes and an https link. */
export function welcomeSession(input: unknown, now = Date.now()): WelcomeSession {
  const value = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const title = oneLine(value.title);
  if (!title || title.length > 120) throw new DomainError("INVALID_REQUEST", "Give the session a title of up to 120 characters.");
  const start = Date.parse(text(value.startsAt));
  if (!Number.isFinite(start)) throw new DomainError("INVALID_REQUEST", "Choose the session's date and start time.");
  if (start <= now) throw new DomainError("INVALID_REQUEST", "Choose a session time in the future.");
  if (start > now + MAX_LEAD_DAYS * 86_400_000) throw new DomainError("INVALID_REQUEST", `Choose a session within the next ${MAX_LEAD_DAYS} days.`);
  const minutes = Number(value.minutes);
  if (!Number.isInteger(minutes) || minutes < 15 || minutes > 240) throw new DomainError("INVALID_REQUEST", "Make the session 15 to 240 minutes long.");
  const link = text(value.meetingUrl);
  let meetingUrl = "";
  try { const url = new URL(link); if (url.protocol === "https:" && link.length <= 500) meetingUrl = url.href; } catch { /* reported below */ }
  if (!meetingUrl) throw new DomainError("INVALID_REQUEST", "Paste the session's https meeting link (for example your Zoom link).");
  return { title, startsAt: new Date(start).toISOString(), minutes, meetingUrl };
}

/** An optional plain-text note from the team, shown in the email. */
export function welcomeNote(value: unknown) {
  const note = text(value).replace(/\r\n/g, "\n");
  if (note.length > 1000) throw new DomainError("INVALID_REQUEST", "Keep the note to 1,000 characters.");
  return note;
}

/** The admin types the batch name to confirm; spacing and capitals don't matter. */
export function confirmsBatch(batch: string, confirm: unknown) {
  return oneLine(confirm).toLowerCase() === batch.toLowerCase();
}

/** "3 Jan 2027, 6:00 pm IST (12:30 UTC)". */
export const sessionTimeLabel = (startsAt: string) => interviewTimeLabel(startsAt);

/**
 * Who a batch's welcome email is for: everyone with an accepted offer who is still on track to intern
 * (not withdrawn, declined or rejected; a paused intern still counts; completed and dropped don't),
 * whose batch is this one (the intern's own batch once they joined, else the batch they applied in),
 * in the request's mode (real people, or test accounts in Test mode). Staff email addresses are left out.
 */
export function welcomeAudience({ offers, applications, interns, staffEmails = new Set<string>() }: { offers: Document[]; applications: Document[]; interns: Document[]; staffEmails?: Set<string> }, batch: string, scope: DataScope): WelcomePerson[] {
  const appBy = new Map(applications.map(row => [String(row._id), row]));
  const internBy = new Map(interns.map(row => [String(row.applicationId), row]));
  const people = new Map<string, WelcomePerson>();
  for (const offer of offers) {
    const applicationId = String(offer.applicationId || ""), application = appBy.get(applicationId), intern = internBy.get(applicationId);
    if (!application || !text(application.email) || people.has(applicationId)) continue;
    if (!stillInterning({ offer, application, intern })) continue;
    if (!["Selected", "Joined"].includes(String(application.status))) continue;
    if (!rowInScope(application, scope)) continue;
    if (batchOf(application, intern) !== batch) continue;
    const email = text(application.email).toLowerCase();
    if (staffEmails.has(email)) continue;
    people.set(applicationId, {
      applicationId, name: text(application.name), email,
      program: text(offer.program) || text(application.program), scheduleId: text(application.schedule),
      startOn: typeof offer.startOn === "string" ? offer.startOn : null, joined: application.status === "Joined",
    });
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export type WelcomeDelivery = { batch: string; title: string; startsAt: string; minutes: number; meetingUrl: string; note: string; uid: string; test?: { to: string; name: string } };

export function createBatchWelcome({ collection, transact, enqueue, render }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  /** Queues one applicant-status email inside the transaction. */
  enqueue: (payload: Record<string, string>, session: ClientSession) => Promise<unknown>;
  /** The email as one person would get it (subject, HTML, text), for the dialog's preview. */
  render: (input: { applicationId: string | null; welcome: WelcomeDelivery }) => Promise<{ subject: string; html: string; text: string }>;
}) {
  const welcomes = collection("batch_welcomes"), recipients = collection("batch_welcome_recipients");
  const offers = collection("offers"), applications = collection("applications"), interns = collection("interns"), accounts = collection("accounts");
  const audit = collection("staff_audit");
  const methods = new Set(["batchWelcome.status", "batchWelcome.preview", "batchWelcome.test", "batchWelcome.send", "batchWelcome.sendNewcomers", "batchWelcome.retry"]);

  async function initialize() {
    await recipients.createIndex({ welcomeId: 1 });
  }

  async function audience(batch: string, scope: DataScope, session?: ClientSession) {
    const opts = session ? { session } : {};
    const accepted = await offers.find({ status: "Accepted" }, { ...opts, projection: { applicationId: 1, status: 1, startOn: 1, program: 1 } }).limit(20_000).toArray();
    const ids = accepted.map(row => String(row.applicationId));
    const [apps, internRows] = await Promise.all([
      applications.find({ _id: { $in: ids }, ...applicationScope(scope) }, { ...opts, projection: { name: 1, email: 1, status: 1, test: 1, batch: 1, program: 1, schedule: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids } }, { ...opts, projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
    ]);
    const emails = apps.map(row => text(row.email).toLowerCase()).filter(Boolean);
    const staff = await accounts.find({ role: "company", email: { $in: emails } }, { ...opts, projection: { email: 1 } }).toArray();
    return welcomeAudience({ offers: accepted, applications: apps, interns: internRows, staffEmails: new Set(staff.map(row => text(row.email).toLowerCase())) }, batch, scope);
  }

  /** Offers in the batch still waiting for an answer: those people can be sent it later. */
  async function openOffers(batch: string, scope: DataScope) {
    const now = new Date().toISOString();
    const open = await offers.find({ status: "Sent", expiresOn: { $gt: now } }, { projection: { applicationId: 1, expiresOn: 1 } }).limit(20_000).toArray();
    const apps = await applications.find({ _id: { $in: open.map(row => String(row.applicationId)) }, ...applicationScope(scope) }, { projection: { batch: 1, status: 1 } }).toArray();
    // An unanswered offer means they haven't joined, so their batch is the one they applied in.
    const inBatch = new Set(apps.filter(row => batchOf(row) === batch && !CLOSED_APPLICATION.has(String(row.status))).map(row => String(row._id)));
    const rows = open.filter(row => inBatch.has(String(row.applicationId)));
    return { count: rows.length, latestDeadline: rows.map(row => String(row.expiresOn)).sort().at(-1) || null };
  }

  const publicRecord = (row: Row | null) => row && ({
    id: row._id, batch: row.batch, session: row.session, note: row.note || "", sentAt: row.sentAt, sentByName: row.sentByName || "An admin",
    recipientCount: Number(row.recipientCount || 0), followUps: Array.isArray(row.followUps) ? row.followUps : [],
  });
  const started = (record: Row) => Date.parse(record.session?.startsAt) <= Date.now();

  /** Records, queues and announces the email for these people (inside the send's transaction). */
  async function queueFor(record: { _id: string; batch: string; session: WelcomeSession }, people: WelcomePerson[], round: "first" | "late", session: ClientSession) {
    const now = new Date();
    await recipients.insertMany(people.map(person => ({ _id: recipientId(record._id, person.applicationId), welcomeId: record._id, applicationId: person.applicationId, email: person.email, name: person.name, round, queuedAt: now })), { session });
    for (const person of people) await enqueue({ applicationId: person.applicationId, status: BATCH_WELCOME_STATUS, welcomeId: record._id }, session);
    const when = sessionTimeLabel(record.session.startsAt);
    await collection("notifications").insertMany(people.map(person => ({
      _id: makeId("NTF"), recipientRole: "intern", applicationId: person.applicationId, createdOn: now.toISOString(),
      title: `Your first ${record.batch} session`, body: `${record.session.title} · ${when}. The invite and joining link are in your email.`, href: "/intern/portal",
    })), { session });
    await collection("events").insertOne({ _id: makeId("EVT"), type: "changed", applicationIds: people.map(person => person.applicationId), public: false, createdAt: now }, { session });
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    requireAdmin(actor);
    const batch = welcomeBatch(params.batch), scope = dataScope(params, actor), welcomeId = welcomeIdFor(scope, batch);

    if (method === "batchWelcome.status") {
      const [record, people, open] = await Promise.all([welcomes.findOne({ _id: welcomeId }), audience(batch, scope), openOffers(batch, scope)]);
      const sentRows = record ? await recipients.find({ welcomeId }, { projection: { applicationId: 1, email: 1, name: 1, round: 1, queuedAt: 1 } }).toArray() : [];
      const sent = new Set(sentRows.map(row => String(row.applicationId)));
      const delivery = sentRows.length ? await latestDeliveries(collection, BATCH_WELCOME_STATUS, BATCH_WELCOME_LABEL, [...sent]) : new Map<string, ReminderDelivery>();
      const inAudience = new Map(people.map(person => [person.applicationId, person]));
      const recipientsOut = sentRows.map(row => ({
        applicationId: String(row.applicationId), name: text(row.name), email: text(row.email), round: row.round === "late" ? "late" : "first",
        // Withdrew or was dropped since: nothing more goes to them.
        stillInAudience: inAudience.has(String(row.applicationId)),
        delivery: delivery.get(String(row.applicationId)) ?? null,
      })).sort((a, b) => a.name.localeCompare(b.name));
      const count = (status: ReminderDelivery["status"]) => recipientsOut.filter(row => row.delivery?.status === status).length;
      return {
        batch, record: publicRecord(record), audience: people, open,
        newcomers: record ? people.filter(person => !sent.has(person.applicationId)) : [],
        recipients: recipientsOut,
        counts: { total: recipientsOut.length, sent: count("sent"), failed: count("failed"), skipped: count("skipped"), queued: count("queued"), retrying: count("retrying") },
        sessionStarted: record ? started(record) : false,
      };
    }

    if (method === "batchWelcome.preview") {
      const session = welcomeSession(params.session), note = welcomeNote(params.note);
      const [first] = await audience(batch, scope);
      const rendered = await render({ applicationId: first?.applicationId || null, welcome: { batch, ...session, note, uid: welcomeId } });
      return { ...rendered, previewFor: first ? { name: first.name, email: first.email } : null };
    }

    if (method === "batchWelcome.test") {
      const session = welcomeSession(params.session), note = welcomeNote(params.note);
      const to = text(actor!.email).toLowerCase();
      if (!to) throw new DomainError("INVALID_REQUEST", "Your staff account has no email address to send the test to.");
      return transact(key, actor, { method, params }, async tx => {
        const recent = await collection("outbox").findOne({ "payload.status": BATCH_WELCOME_STATUS, "payload.testTo": to, createdAt: { $gt: new Date(Date.now() - TEST_GAP_MS) } }, { session: tx, projection: { _id: 1 } });
        if (recent) throw new DomainError("INVALID_REQUEST", "A test email went to you a moment ago. Check your inbox, or wait 30 seconds.");
        const [first] = await audience(batch, scope, tx);
        if (!first) throw new DomainError("INVALID_REQUEST", `Nobody in ${batch} has accepted an offer yet, so there's no one to base the test on.`);
        await enqueue({ applicationId: first.applicationId, status: BATCH_WELCOME_STATUS, testTo: to, testName: text(actor!.name) || "there", draft: JSON.stringify({ batch, ...session, note }) }, tx);
        return { to };
      });
    }

    if (method === "batchWelcome.send") {
      if (!confirmsBatch(batch, params.confirm)) throw new DomainError("INVALID_REQUEST", `Type “${batch}” to confirm.`);
      const session = welcomeSession(params.session), note = welcomeNote(params.note);
      return transact(key, actor, { method, params }, async tx => {
        const existing = await welcomes.findOne({ _id: welcomeId }, { session: tx, projection: { sentAt: 1 } });
        if (existing) throw new DomainError("CONFLICT", `${batch}'s welcome email was already sent on ${new Date(existing.sentAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}. Use “Send to new people” for anyone who accepted since.`);
        const people = await audience(batch, scope, tx);
        if (!people.length) throw new DomainError("INVALID_REQUEST", `Nobody in ${batch} has accepted an offer yet.`);
        if (people.length > MAX_WELCOME_RECIPIENTS) throw new DomainError("INVALID_REQUEST", `A welcome email goes to at most ${MAX_WELCOME_RECIPIENTS} people at once.`);
        const now = new Date().toISOString();
        const record = { _id: welcomeId, batch, scope, session, note, sentAt: now, sentBy: actor!.id, sentByName: text(actor!.name), recipientCount: people.length, followUps: [] as Document[] };
        // Inserting the lock fails if another send got there first, rolling this one back.
        await welcomes.insertOne(record, { session: tx });
        await queueFor(record, people, "first", tx);
        const when = sessionTimeLabel(session.startsAt);
        await collection("activity").insertOne({ _id: makeId("ACT"), title: `${batch} welcome email sent${scope === "test" ? " (test)" : ""}`, detail: `${people.length} ${people.length === 1 ? "person" : "people"} · ${session.title}, ${when}`, applicationId: null, icon: "send", tone: "blue", occurredOn: now }, { session: tx });
        await auditDecision(audit, tx, actor, "program.batchWelcomeSent", batch, { batch, scope, count: people.length, title: session.title, startsAt: session.startsAt });
        return { welcomeId, queued: people.length };
      });
    }

    if (method === "batchWelcome.sendNewcomers") {
      if (!confirmsBatch(batch, params.confirm)) throw new DomainError("INVALID_REQUEST", `Type “${batch}” to confirm.`);
      return transact(key, actor, { method, params }, async tx => {
        const record = await welcomes.findOne({ _id: welcomeId }, { session: tx });
        if (!record) throw new DomainError("INVALID_REQUEST", `Send ${batch}'s welcome email first.`);
        if (started(record)) throw new DomainError("INVALID_REQUEST", "The session has already started, so there's nothing left to invite people to.");
        const sent = new Set((await recipients.find({ welcomeId }, { session: tx, projection: { applicationId: 1 } }).toArray()).map(row => String(row.applicationId)));
        const people = (await audience(batch, scope, tx)).filter(person => !sent.has(person.applicationId));
        if (!people.length) throw new DomainError("INVALID_REQUEST", `Everyone in ${batch} who accepted has it already.`);
        if (people.length > MAX_WELCOME_RECIPIENTS) throw new DomainError("INVALID_REQUEST", `A welcome email goes to at most ${MAX_WELCOME_RECIPIENTS} people at once.`);
        const now = new Date().toISOString();
        await welcomes.updateOne({ _id: welcomeId }, { $inc: { recipientCount: people.length }, $push: { followUps: { at: now, by: actor!.id, byName: text(actor!.name), count: people.length } } } as any, { session: tx });
        await queueFor(record as any, people, "late", tx);
        await auditDecision(audit, tx, actor, "program.batchWelcomeNewcomers", batch, { batch, scope, count: people.length });
        return { welcomeId, queued: people.length };
      });
    }

    if (method === "batchWelcome.retry") {
      const applicationId = text(params.applicationId);
      if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose whose email to send again.");
      return transact(key, actor, { method, params }, async tx => {
        const record = await welcomes.findOne({ _id: welcomeId }, { session: tx });
        if (!record || !await recipients.findOne({ _id: recipientId(welcomeId, applicationId) }, { session: tx, projection: { _id: 1 } })) throw new DomainError("NOT_FOUND", "This person wasn't sent the welcome email.");
        if (started(record)) throw new DomainError("INVALID_REQUEST", "The session has already started.");
        const latest = (await latestDeliveries(collection, BATCH_WELCOME_STATUS, BATCH_WELCOME_LABEL, [applicationId], tx)).get(applicationId);
        if (latest?.status !== "failed") throw new DomainError("INVALID_REQUEST", "Only an email that failed can be sent again.");
        if (!(await audience(batch, scope, tx)).some(person => person.applicationId === applicationId)) throw new DomainError("INVALID_REQUEST", "This person is no longer in the batch's accepted list.");
        await enqueue({ applicationId, status: BATCH_WELCOME_STATUS, welcomeId }, tx);
        await auditDecision(audit, tx, actor, "program.batchWelcomeRetried", batch, { batch, scope, applicationId });
        return { queued: 1 };
      });
    }
    throw new DomainError("INVALID_REQUEST", "Unknown batch welcome action.");
  }

  /**
   * What one queued email needs at sending time, or null when it should not go out any more: the
   * record is gone, the person withdrew or was dropped, or the session is over. A test send carries
   * its own draft and goes to the admin who asked for it.
   */
  async function deliveryCheck(applicationId: string, payload: Record<string, string>): Promise<WelcomeDelivery | null> {
    if (payload.testTo) {
      let draft: Record<string, any>;
      try { draft = JSON.parse(payload.draft || ""); } catch { return null; }
      return { batch: text(draft.batch), title: text(draft.title), startsAt: text(draft.startsAt), minutes: Number(draft.minutes) || 60, meetingUrl: text(draft.meetingUrl), note: text(draft.note), uid: `test-${randomUUID()}`, test: { to: payload.testTo, name: payload.testName || "there" } };
    }
    const welcomeId = text(payload.welcomeId);
    const [record, recipient, offer, application, intern] = await Promise.all([
      welcomes.findOne({ _id: welcomeId }),
      recipients.findOne({ _id: recipientId(welcomeId, applicationId) }, { projection: { _id: 1 } }),
      offers.findOne({ applicationId }, { projection: { status: 1 } }),
      applications.findOne({ _id: applicationId }, { projection: { status: 1 } }),
      interns.findOne({ applicationId }, { projection: { status: 1 } }),
    ]);
    if (!record || !recipient || !stillInterning({ offer, application, intern })) return null;
    const session = record.session as WelcomeSession;
    if (Date.parse(session.startsAt) + session.minutes * 60_000 <= Date.now()) return null;
    return { batch: String(record.batch), ...session, note: text(record.note), uid: welcomeId };
  }

  return { initialize, supports: (method: string) => methods.has(method), execute, deliveryCheck };
}
export type BatchWelcome = ReturnType<typeof createBatchWelcome>;
