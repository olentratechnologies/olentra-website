import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { createSecretBox } from "../../shared/secret-box";
import { applicationScope, dataScope, rowInScope, type DataScope } from "../../shared/test-scope";
import { requireAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { sessionTimeLabel as sessionLabel } from "../interviews/ics";
import { batchOf, batchParam } from "../programs/batches";
import { meetingGone, ZoomError, type ZoomClient } from "../zoom/zoom-client";
import { localDate, weekdayOf } from "../attendance/attendance-calculator";
import { registrantName } from "../attendance/attendance-setup";
import { clashes, GAP_MINUTES, type Slot } from "../attendance/standup-scheduler";
import { CLOSED_APPLICATION, stillInterning } from "./still-interning";
import { latestDeliveries, type ReminderDelivery } from "./deliveries";

/**
 * A batch's welcome email: sent once per batch, by an admin, to everyone in the batch who accepted
 * an offer, inviting them to the batch's first live session.
 *
 * - Sending creates the session as a Zoom meeting on the company's Zoom account (the one that hosts
 *   standups), with registration on. Each person is registered just before their email goes out, so
 *   everyone gets their own joining link (stored encrypted), and the calendar invite carries it.
 * - `batch_welcomes` has one row per batch and mode (`real:Batch 2`, `test:Batch 2`). Its id is the
 *   lock: a second send can't insert it, so the button works once.
 * - `batch_welcome_recipients` has one row per person (`<welcome id>#<application id>`), so nobody
 *   gets it twice, including from "Send to new people" for those who accept later. People an admin
 *   unticks are kept in `leftOut` and aren't offered again until an admin ticks them.
 * - Moving the session moves the Zoom meeting and emails everyone who already got the welcome the
 *   new time, with a calendar update (same event, higher SEQUENCE). Their links stay the same.
 * - Emails go through the outbox as automated emails ("batch-welcome", "batch-welcome-moved"), so the
 *   copy is editable in Settings → Templates, and the Email log and the "Sending emails" bar show them.
 */
type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

export const BATCH_WELCOME_STATUS = "batch-welcome";
export const BATCH_MOVED_STATUS = "batch-welcome-moved";
/** The email log names entries after the automated email. */
export const BATCH_WELCOME_LABEL = "Batch welcome & first session";
export const MAX_WELCOME_RECIPIENTS = 500;
/** One test email per admin every 30 seconds (double-click safety). */
const TEST_GAP_MS = 30_000;
const MAX_LEAD_DAYS = 180;
const TIMEZONE = "Asia/Kolkata";
/** Where standup hosting is configured (Attendance → standups): the same company Zoom account. */
const HOST_SETTINGS_ID = "standups";
/** What a test email shows instead of a personal link (nobody is registered for a test). */
export const SAMPLE_JOIN_LINK = "https://zoom.us/j/your-personal-link";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const lower = (value: unknown) => text(value).toLowerCase();
const oneLine = (value: unknown) => text(value).replace(/\s+/g, " ");
const makeId = (prefix: string) => `${prefix}-${randomUUID()}`;
const ids = (value: unknown) => (Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 100))] : []);

export type WelcomeSession = { title: string; startsAt: string; minutes: number };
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

/** The session the email invites people to, checked: a title, a future start and 15–240 minutes. */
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
  return { title, startsAt: new Date(start).toISOString(), minutes };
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

/** "Sunday, 3 Jan 2027, 6:00 pm IST (12:30 UTC)". */
export const sessionTimeLabel = (startsAt: string) => sessionLabel(startsAt);

/** The session as a slot on the company Zoom account, to compare with standups there. */
export function sessionSlot(session: Pick<WelcomeSession, "startsAt" | "minutes">): Slot & { date: string } {
  const date = localDate(session.startsAt, TIMEZONE);
  const startTime = new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(session.startsAt));
  return { date, days: [weekdayOf(date)], startTime, durationMinutes: session.minutes };
}

/** The Zoom meeting for a session: one date, hosted (nobody joins before the host), a personal link per person, no Zoom emails. */
export function sessionMeeting(session: WelcomeSession) {
  return {
    topic: session.title, type: 2, start_time: session.startsAt.replace(/\.\d{3}Z$/, "Z"), duration: session.minutes, timezone: TIMEZONE,
    settings: {
      join_before_host: false, waiting_room: false, mute_upon_entry: true, meeting_authentication: false,
      approval_type: 0, registration_type: 1, auto_recording: "none", registrants_email_notification: false, registrants_confirmation_email: false,
    },
  };
}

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

export type WelcomeDelivery = {
  batch: string; title: string; startsAt: string; minutes: number; meetingUrl: string; note: string; uid: string; sequence: number;
  /** For a "moved" email: when it was before. */
  previousStartsAt?: string;
  test?: { to: string; name: string };
};

export function createBatchWelcome({ collection, transact, enqueue, render, zoom, linkKey, now = () => new Date() }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  /** Queues one applicant-status email inside the transaction. */
  enqueue: (payload: Record<string, string>, session: ClientSession) => Promise<unknown>;
  /** The email as one person would get it (subject, HTML, text), for the dialog's preview. */
  render: (input: { applicationId: string | null; welcome: WelcomeDelivery }) => Promise<{ subject: string; html: string; text: string }>;
  /** The company Zoom account's API, or null when Zoom isn't connected. */
  zoom: ZoomClient | null;
  /** Encrypts personal joining links at rest (ATTENDANCE_LINK_KEY). */
  linkKey: Buffer | null;
  now?: () => Date;
}) {
  const welcomes = collection("batch_welcomes"), recipients = collection("batch_welcome_recipients");
  const offers = collection("offers"), applications = collection("applications"), interns = collection("interns"), accounts = collection("accounts");
  const audit = collection("staff_audit"), settings = collection("settings");
  const box = linkKey ? createSecretBox(linkKey) : null;
  const methods = new Set(["batchWelcome.status", "batchWelcome.preview", "batchWelcome.test", "batchWelcome.send", "batchWelcome.sendNewcomers", "batchWelcome.retry", "batchWelcome.move", "batchWelcome.hostLink"]);

  async function initialize() {
    await recipients.createIndex({ welcomeId: 1 });
  }

  /** The company Zoom account that hosts sessions, and what's missing before one can be created. */
  async function zoomSetup() {
    const host = lower((await settings.findOne({ _id: HOST_SETTINGS_ID }, { projection: { hostEmail: 1 } }))?.hostEmail);
    const problem = !zoom ? "Zoom isn't connected to the portal yet."
      : !box ? "Personal Zoom links can't be stored yet: ATTENDANCE_LINK_KEY isn't set on the server."
        : !host ? "Choose the company Zoom account first: Attendance → standups → Zoom account."
          : null;
    return { ready: !problem, hostEmail: host || null, problem };
  }
  async function requireZoom() {
    const setup = await zoomSetup();
    if (!setup.ready) throw new DomainError("CONFLICT", setup.problem!);
    return setup.hostEmail!;
  }

  /**
   * What else is on the company Zoom account at that time: a standup on that weekday (the account can
   * run only one meeting at a time, with a gap around each), or another batch's session. Null when free.
   */
  async function clashFor(session: WelcomeSession, host: string, exceptWelcome = "") {
    const slot = sessionSlot(session);
    const series = await collection("attendance_series").find({ zoomDeletedAt: { $exists: false } }, { projection: { title: 1, teamId: 1, active: 1, hostEmail: 1, days: 1, startTime: 1, durationMinutes: 1, lastDate: 1 } }).toArray();
    const teamIds = series.map(row => String(row.teamId || "")).filter(Boolean);
    const activeTeams = new Set((await collection("teams").find({ _id: { $in: teamIds }, status: "Active" }, { projection: { _id: 1 } }).toArray()).map(row => String(row._id)));
    for (const row of series) {
      const running = row.teamId ? activeTeams.has(String(row.teamId)) : Boolean(row.active);
      if (!running || (row.hostEmail && lower(row.hostEmail) !== host) || (row.lastDate && String(row.lastDate) < slot.date)) continue;
      const other = { days: row.days || [], startTime: String(row.startTime || ""), durationMinutes: Number(row.durationMinutes) || 0 };
      if (other.startTime && clashes(slot, other)) return `It overlaps “${text(row.title) || "a standup"}” (${other.startTime} IST, ${other.durationMinutes} min) on the company Zoom account, which can run only one meeting at a time. Choose a time at least ${GAP_MINUTES} minutes clear of it.`;
    }
    const start = Date.parse(session.startsAt), end = start + session.minutes * 60_000, gap = GAP_MINUTES * 60_000;
    for (const other of await welcomes.find({ _id: { $ne: exceptWelcome }, "meeting.hostEmail": host }, { projection: { batch: 1, session: 1 } }).toArray()) {
      const otherStart = Date.parse(other.session?.startsAt), otherEnd = otherStart + Number(other.session?.minutes || 0) * 60_000;
      if (start < otherEnd + gap && otherStart < end + gap) return `It overlaps ${other.batch}'s session (${sessionTimeLabel(other.session.startsAt)}) on the company Zoom account.`;
    }
    return null;
  }

  async function audience(batch: string, scope: DataScope, session?: ClientSession) {
    const opts = session ? { session } : {};
    const accepted = await offers.find({ status: "Accepted" }, { ...opts, projection: { applicationId: 1, status: 1, startOn: 1, program: 1 } }).limit(20_000).toArray();
    const appIds = accepted.map(row => String(row.applicationId));
    const apps = await applications.find({ _id: { $in: appIds }, ...applicationScope(scope) }, { ...opts, projection: { name: 1, email: 1, status: 1, test: 1, batch: 1, program: 1, schedule: 1 } }).toArray();
    const internRows = await interns.find({ applicationId: { $in: appIds } }, { ...opts, projection: { applicationId: 1, status: 1, batch: 1 } }).toArray();
    const emails = apps.map(row => text(row.email).toLowerCase()).filter(Boolean);
    const staff = await accounts.find({ role: "company", email: { $in: emails } }, { ...opts, projection: { email: 1 } }).toArray();
    return welcomeAudience({ offers: accepted, applications: apps, interns: internRows, staffEmails: new Set(staff.map(row => text(row.email).toLowerCase())) }, batch, scope);
  }

  /** Offers in the batch still waiting for an answer: those people can be sent it later. */
  async function openOffers(batch: string, scope: DataScope) {
    const nowIso = now().toISOString();
    const open = await offers.find({ status: "Sent", expiresOn: { $gt: nowIso } }, { projection: { applicationId: 1, expiresOn: 1 } }).limit(20_000).toArray();
    const apps = await applications.find({ _id: { $in: open.map(row => String(row.applicationId)) }, ...applicationScope(scope) }, { projection: { batch: 1, status: 1 } }).toArray();
    // An unanswered offer means they haven't joined, so their batch is the one they applied in.
    const inBatch = new Set(apps.filter(row => batchOf(row) === batch && !CLOSED_APPLICATION.has(String(row.status))).map(row => String(row._id)));
    const rows = open.filter(row => inBatch.has(String(row.applicationId)));
    return { count: rows.length, latestDeadline: rows.map(row => String(row.expiresOn)).sort().at(-1) || null };
  }

  const publicRecord = (row: Row | null) => row && ({
    id: row._id, batch: row.batch, session: row.session, note: row.note || "", sentAt: row.sentAt, sentByName: row.sentByName || "An admin",
    recipientCount: Number(row.recipientCount || 0), followUps: Array.isArray(row.followUps) ? row.followUps : [], moves: Array.isArray(row.moves) ? row.moves : [],
    zoomMeetingId: row.meeting?.id ? String(row.meeting.id) : null, hostEmail: row.meeting?.hostEmail || null,
  });
  const started = (record: Row) => Date.parse(record.session?.startsAt) <= now().getTime();

  /** Records, queues and announces the email for these people (inside the send's transaction). */
  async function queueFor(record: { _id: string; batch: string; session: WelcomeSession }, people: WelcomePerson[], round: "first" | "late", session: ClientSession) {
    const at = now();
    await recipients.insertMany(people.map(person => ({ _id: recipientId(record._id, person.applicationId), welcomeId: record._id, applicationId: person.applicationId, email: person.email, name: person.name, round, queuedAt: at })), { session });
    for (const person of people) await enqueue({ applicationId: person.applicationId, status: BATCH_WELCOME_STATUS, welcomeId: record._id }, session);
    await notify(record.batch, people.map(person => person.applicationId), `Your first ${record.batch} session`, `${record.session.title} · ${sessionTimeLabel(record.session.startsAt)}. Your joining link and calendar invite are in your email.`, session);
  }
  async function notify(batch: string, applicationIds: string[], title: string, body: string, session: ClientSession) {
    if (!applicationIds.length) return;
    const createdOn = now().toISOString();
    await collection("notifications").insertMany(applicationIds.map(applicationId => ({ _id: makeId("NTF"), recipientRole: "intern", applicationId, createdOn, title, body, href: "/intern/portal" })), { session });
    await collection("events").insertOne({ _id: makeId("EVT"), type: "changed", applicationIds, public: false, createdAt: new Date(createdOn) }, { session });
  }

  /** The people chosen for a send: everyone offered, minus those ticked off. At least one must be left. */
  function pick(offered: WelcomePerson[], leaveOut: string[]) {
    const skip = new Set(leaveOut);
    const chosen = offered.filter(person => !skip.has(person.applicationId));
    return { chosen, skipped: offered.filter(person => skip.has(person.applicationId)).map(person => person.applicationId) };
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    requireAdmin(actor);
    const batch = welcomeBatch(params.batch), scope = dataScope(params, actor), welcomeId = welcomeIdFor(scope, batch);

    if (method === "batchWelcome.status") {
      const [record, people, open, zoomStatus] = await Promise.all([welcomes.findOne({ _id: welcomeId }), audience(batch, scope), openOffers(batch, scope), zoomSetup()]);
      const sentRows = record ? await recipients.find({ welcomeId }, { projection: { applicationId: 1, email: 1, name: 1, round: 1, queuedAt: 1 } }).toArray() : [];
      const sent = new Set(sentRows.map(row => String(row.applicationId)));
      const leftOut = new Set<string>(Array.isArray(record?.leftOut) ? record!.leftOut.map(String) : []);
      const delivery = sentRows.length ? await latestDeliveries(collection, BATCH_WELCOME_STATUS, BATCH_WELCOME_LABEL, [...sent]) : new Map<string, ReminderDelivery>();
      const inAudience = new Map(people.map(person => [person.applicationId, person]));
      const recipientsOut = sentRows.map(row => ({
        applicationId: String(row.applicationId), name: text(row.name), email: text(row.email), round: row.round === "late" ? "late" : "first",
        // Withdrew or was dropped since: nothing more goes to them.
        stillInAudience: inAudience.has(String(row.applicationId)),
        delivery: delivery.get(String(row.applicationId)) ?? null,
      })).sort((a, b) => a.name.localeCompare(b.name));
      const count = (status: ReminderDelivery["status"]) => recipientsOut.filter(row => row.delivery?.status === status).length;
      const unsent = record ? people.filter(person => !sent.has(person.applicationId)) : [];
      return {
        batch, record: publicRecord(record), audience: people, open, zoom: zoomStatus,
        newcomers: unsent.filter(person => !leftOut.has(person.applicationId)),
        leftOut: unsent.filter(person => leftOut.has(person.applicationId)),
        recipients: recipientsOut,
        counts: { total: recipientsOut.length, sent: count("sent"), failed: count("failed"), skipped: count("skipped"), queued: count("queued"), retrying: count("retrying") },
        sessionStarted: record ? started(record) : false,
      };
    }

    if (method === "batchWelcome.preview") {
      const session = welcomeSession(params.session, now().getTime()), note = welcomeNote(params.note);
      const [first] = await audience(batch, scope);
      const setup = await zoomSetup();
      const clash = setup.hostEmail ? await clashFor(session, setup.hostEmail, welcomeId) : null;
      const rendered = await render({ applicationId: first?.applicationId || null, welcome: { batch, ...session, meetingUrl: SAMPLE_JOIN_LINK, note, uid: welcomeId, sequence: 0 } });
      return { ...rendered, previewFor: first ? { name: first.name, email: first.email } : null, clash };
    }

    if (method === "batchWelcome.hostLink") {
      // Starts the session as the host: a fresh link from Zoom, never stored (it lets anyone start the meeting).
      const record = await welcomes.findOne({ _id: welcomeId }, { projection: { meeting: 1 } });
      if (!record?.meeting?.id) throw new DomainError("NOT_FOUND", `${batch}'s session hasn't been created yet.`);
      if (!zoom) throw new DomainError("CONFLICT", "Zoom isn't connected to the portal.");
      try {
        const meeting = await zoom.getMeeting(String(record.meeting.id));
        if (!meeting?.start_url) throw new ZoomError("Zoom didn't return a host link.", 200);
        return { startUrl: meeting.start_url, zoomMeetingId: String(record.meeting.id) };
      } catch (error) {
        if (meetingGone(error)) throw new DomainError("NOT_FOUND", "This session's Zoom meeting was deleted in Zoom.");
        throw error;
      }
    }

    if (method === "batchWelcome.test") {
      const session = welcomeSession(params.session, now().getTime()), note = welcomeNote(params.note);
      const to = text(actor!.email).toLowerCase();
      if (!to) throw new DomainError("INVALID_REQUEST", "Your staff account has no email address to send the test to.");
      return transact(key, actor, { method, params }, async tx => {
        const recent = await collection("outbox").findOne({ "payload.status": BATCH_WELCOME_STATUS, "payload.testTo": to, createdAt: { $gt: new Date(now().getTime() - TEST_GAP_MS) } }, { session: tx, projection: { _id: 1 } });
        if (recent) throw new DomainError("INVALID_REQUEST", "A test email went to you a moment ago. Check your inbox, or wait 30 seconds.");
        const [first] = await audience(batch, scope, tx);
        if (!first) throw new DomainError("INVALID_REQUEST", `Nobody in ${batch} has accepted an offer yet, so there's no one to base the test on.`);
        await enqueue({ applicationId: first.applicationId, status: BATCH_WELCOME_STATUS, testTo: to, testName: text(actor!.name) || "there", draft: JSON.stringify({ batch, ...session, note }) }, tx);
        return { to };
      });
    }

    if (method === "batchWelcome.send") {
      if (!confirmsBatch(batch, params.confirm)) throw new DomainError("INVALID_REQUEST", `Type “${batch}” to confirm.`);
      const session = welcomeSession(params.session, now().getTime()), note = welcomeNote(params.note), leaveOut = ids(params.leaveOut);
      const existing = await welcomes.findOne({ _id: welcomeId }, { projection: { sentAt: 1, requestKey: 1, recipientCount: 1 } });
      // The same request again (a lost answer, a reconnect): the first one's result, and no second meeting.
      if (existing?.requestKey === key) return { welcomeId, queued: Number(existing.recipientCount) };
      const sentAlready = (row: Row) => new DomainError("CONFLICT", `${batch}'s welcome email was already sent on ${new Date(row.sentAt).toLocaleDateString("en-IN", { timeZone: TIMEZONE, day: "numeric", month: "short", year: "numeric" })}. Use “Send to new people” for anyone who accepted since.`);
      if (existing) throw sentAlready(existing);
      const { chosen } = pick(await audience(batch, scope), leaveOut);
      if (!chosen.length) throw new DomainError("INVALID_REQUEST", `Nobody in ${batch} is ticked to get it.`);
      const host = await requireZoom();
      const clash = await clashFor(session, host, welcomeId);
      if (clash) throw new DomainError("CONFLICT", clash);
      // Zoom first (it can't be part of the transaction); a send that then fails deletes the meeting again.
      const meeting = await zoom!.createMeeting(host, sessionMeeting(session));
      if (!meeting?.id) throw new ZoomError("Zoom didn't return the new meeting.", 200);
      try {
        return await transact(key, actor, { method, params }, async tx => {
          const again = await welcomes.findOne({ _id: welcomeId }, { session: tx, projection: { sentAt: 1 } });
          if (again) throw sentAlready(again);
          const offered = await audience(batch, scope, tx), { chosen: people, skipped } = pick(offered, leaveOut);
          if (!people.length) throw new DomainError("INVALID_REQUEST", `Nobody in ${batch} is ticked to get it.`);
          if (people.length > MAX_WELCOME_RECIPIENTS) throw new DomainError("INVALID_REQUEST", `A welcome email goes to at most ${MAX_WELCOME_RECIPIENTS} people at once.`);
          const sentAt = now().toISOString();
          const record = { _id: welcomeId, batch, scope, session, note, sentAt, sentBy: actor!.id, sentByName: text(actor!.name), recipientCount: people.length, leftOut: skipped, followUps: [] as Document[], moves: [] as Document[], sequence: 0, requestKey: key, meeting: { id: String(meeting.id), hostEmail: host, createdAt: sentAt } };
          // Inserting the lock fails if another send got there first, rolling this one back.
          await welcomes.insertOne(record, { session: tx });
          await queueFor(record, people, "first", tx);
          await collection("activity").insertOne({ _id: makeId("ACT"), title: `${batch} welcome email sent${scope === "test" ? " (test)" : ""}`, detail: `${people.length} ${people.length === 1 ? "person" : "people"} · ${session.title}, ${sessionTimeLabel(session.startsAt)}`, applicationId: null, icon: "send", tone: "blue", occurredOn: sentAt }, { session: tx });
          await auditDecision(audit, tx, actor, "program.batchWelcomeSent", batch, { batch, scope, count: people.length, leftOut: skipped.length, title: session.title, startsAt: session.startsAt, zoomMeetingId: String(meeting.id) });
          return { welcomeId, queued: people.length, zoomMeetingId: String(meeting.id) };
        });
      } catch (error) {
        await zoom!.deleteMeeting(String(meeting.id)).catch(() => undefined);
        throw error;
      }
    }

    if (method === "batchWelcome.sendNewcomers") {
      if (!confirmsBatch(batch, params.confirm)) throw new DomainError("INVALID_REQUEST", `Type “${batch}” to confirm.`);
      await requireZoom();
      return transact(key, actor, { method, params }, async tx => {
        const record = await welcomes.findOne({ _id: welcomeId }, { session: tx });
        if (!record) throw new DomainError("INVALID_REQUEST", `Send ${batch}'s welcome email first.`);
        if (started(record)) throw new DomainError("INVALID_REQUEST", "The session has already started, so there's nothing left to invite people to.");
        const sent = new Set((await recipients.find({ welcomeId }, { session: tx, projection: { applicationId: 1 } }).toArray()).map(row => String(row.applicationId)));
        const unsent = (await audience(batch, scope, tx)).filter(person => !sent.has(person.applicationId));
        // Who to send to: the ones ticked (anyone not sent yet, including people left out before), else everyone new.
        const wanted = Array.isArray(params.applicationIds) ? new Set(ids(params.applicationIds)) : null;
        const before = new Set<string>(Array.isArray(record.leftOut) ? record.leftOut.map(String) : []);
        const people = unsent.filter(person => wanted ? wanted.has(person.applicationId) : !before.has(person.applicationId));
        if (!people.length) throw new DomainError("INVALID_REQUEST", wanted ? "Tick at least one person." : `Everyone in ${batch} who accepted has it already.`);
        if (people.length > MAX_WELCOME_RECIPIENTS) throw new DomainError("INVALID_REQUEST", `A welcome email goes to at most ${MAX_WELCOME_RECIPIENTS} people at once.`);
        const chosen = new Set(people.map(person => person.applicationId));
        // Unticked now: left out from here on, so they stop being offered.
        const leftOut = [...new Set([...before, ...unsent.filter(person => !chosen.has(person.applicationId)).map(person => person.applicationId)])].filter(id => !chosen.has(id));
        const at = now().toISOString();
        await welcomes.updateOne({ _id: welcomeId }, { $inc: { recipientCount: people.length }, $set: { leftOut }, $push: { followUps: { at, by: actor!.id, byName: text(actor!.name), count: people.length } } } as any, { session: tx });
        await queueFor(record as any, people, "late", tx);
        await auditDecision(audit, tx, actor, "program.batchWelcomeNewcomers", batch, { batch, scope, count: people.length });
        return { welcomeId, queued: people.length };
      });
    }

    if (method === "batchWelcome.move") {
      // A new date, time or length. Zoom moves first; then everyone who already got the welcome hears about it.
      if (!confirmsBatch(batch, params.confirm)) throw new DomainError("INVALID_REQUEST", `Type “${batch}” to confirm.`);
      const record = await welcomes.findOne({ _id: welcomeId });
      if (!record) throw new DomainError("NOT_FOUND", `${batch}'s welcome email hasn't been sent yet.`);
      if (started(record)) throw new DomainError("INVALID_REQUEST", "The session has already started, so it can't be moved.");
      const before = record.session as WelcomeSession;
      const session = welcomeSession({ title: before.title, startsAt: params.startsAt, minutes: params.minutes }, now().getTime());
      if (session.startsAt === before.startsAt && session.minutes === before.minutes) throw new DomainError("INVALID_REQUEST", "That's the time it already has.");
      if (!zoom || !record.meeting?.id) throw new DomainError("CONFLICT", "Zoom isn't connected to the portal, so the meeting can't be moved.");
      const clash = await clashFor(session, String(record.meeting.hostEmail), welcomeId);
      if (clash) throw new DomainError("CONFLICT", clash);
      const patch = (s: WelcomeSession) => ({ start_time: s.startsAt.replace(/\.\d{3}Z$/, "Z"), duration: s.minutes, timezone: TIMEZONE });
      try { await zoom.updateMeeting(String(record.meeting.id), patch(session)); }
      catch (error) {
        if (meetingGone(error)) throw new DomainError("CONFLICT", "This session's Zoom meeting was deleted in Zoom, so it can't be moved.");
        throw error;
      }
      try {
        return await transact(key, actor, { method, params }, async tx => {
          const current = await welcomes.findOne({ _id: welcomeId }, { session: tx, projection: { sequence: 1 } });
          const sequence = Number(current?.sequence || 0) + 1, at = now().toISOString();
          await welcomes.updateOne({ _id: welcomeId }, { $set: { session, sequence }, $push: { moves: { at, by: actor!.id, byName: text(actor!.name), from: before.startsAt, to: session.startsAt, minutes: session.minutes } } } as any, { session: tx });
          // Those whose welcome hasn't gone out yet get the new time in it, so only the others are told.
          const rows = await recipients.find({ welcomeId }, { session: tx, projection: { applicationId: 1 } }).toArray();
          const delivery = await latestDeliveries(collection, BATCH_WELCOME_STATUS, BATCH_WELCOME_LABEL, rows.map(row => String(row.applicationId)), tx);
          const told = rows.map(row => String(row.applicationId)).filter(id => delivery.get(id)?.status === "sent");
          for (const applicationId of told) await enqueue({ applicationId, status: BATCH_MOVED_STATUS, welcomeId, sequence: String(sequence), previousStartsAt: before.startsAt }, tx);
          await notify(batch, rows.map(row => String(row.applicationId)), `Your first ${batch} session has moved`, `${session.title} is now ${sessionTimeLabel(session.startsAt)}. Your joining link stays the same.`, tx);
          await auditDecision(audit, tx, actor, "program.batchWelcomeMoved", batch, { batch, scope, from: before.startsAt, to: session.startsAt, minutes: session.minutes, told: told.length });
          return { welcomeId, told: told.length, startsAt: session.startsAt };
        });
      } catch (error) {
        // Put Zoom back, so the meeting and the emails people have still agree.
        await zoom.updateMeeting(String(record.meeting.id), patch(before)).catch(() => undefined);
        throw error;
      }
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
   * The person's own Zoom link: registered the first time it's needed (just before their first email),
   * then kept, encrypted. A "moved" email asks Zoom again, so a link Zoom replaced is picked up.
   */
  async function joinLink(welcomeId: string, meetingId: string, applicationId: string, refresh: boolean) {
    const id = recipientId(welcomeId, applicationId);
    const row = await recipients.findOne({ _id: id }, { projection: { email: 1, name: 1, joinUrl: 1 } });
    if (!row) return null;
    if (row.joinUrl && !refresh) return box!.open(String(row.joinUrl));
    try {
      const created = await zoom!.addRegistrant(meetingId, { email: text(row.email), ...registrantName(text(row.name)) });
      if (!created?.registrant_id || !created.join_url) throw new ZoomError("Zoom didn't return a registrant ID and join link.", 200);
      await recipients.updateOne({ _id: id }, { $set: { registrantId: created.registrant_id, joinUrl: box!.seal(created.join_url), registeredAt: now().toISOString() } });
      return created.join_url;
    } catch (error) {
      // Zoom allows only a few registrations a day per person: an existing link still works.
      if (refresh && row.joinUrl) return box!.open(String(row.joinUrl));
      throw error;
    }
  }

  /**
   * What one queued email needs at sending time, or null when it should not go out any more: the
   * record is gone, the person withdrew or was dropped, the session is over, or (a "moved" email) a
   * newer move replaced it. A test send carries its own draft and goes to the admin who asked for it.
   * Throws when Zoom can't register the person yet, so the outbox tries again.
   */
  async function deliveryCheck(applicationId: string, payload: Record<string, string>): Promise<WelcomeDelivery | null> {
    if (payload.testTo) {
      let draft: Record<string, any>;
      try { draft = JSON.parse(payload.draft || ""); } catch { return null; }
      return { batch: text(draft.batch), title: text(draft.title), startsAt: text(draft.startsAt), minutes: Number(draft.minutes) || 60, meetingUrl: SAMPLE_JOIN_LINK, note: text(draft.note), uid: `test-${randomUUID()}`, sequence: 0, test: { to: payload.testTo, name: payload.testName || "there" } };
    }
    const welcomeId = text(payload.welcomeId), moved = payload.status === BATCH_MOVED_STATUS;
    const [record, offer, application, intern] = await Promise.all([
      welcomes.findOne({ _id: welcomeId }),
      offers.findOne({ applicationId }, { projection: { status: 1 } }),
      applications.findOne({ _id: applicationId }, { projection: { status: 1 } }),
      interns.findOne({ applicationId }, { projection: { status: 1 } }),
    ]);
    if (!record?.meeting?.id || !stillInterning({ offer, application, intern })) return null;
    const session = record.session as WelcomeSession, sequence = Number(record.sequence || 0);
    if (Date.parse(session.startsAt) + session.minutes * 60_000 <= now().getTime()) return null;
    if (moved && Number(payload.sequence) !== sequence) return null;
    if (!zoom || !box) throw new Error("Zoom isn't connected, so the joining link can't be made yet.");
    const meetingUrl = await joinLink(welcomeId, String(record.meeting.id), applicationId, moved);
    if (!meetingUrl) return null;
    return { batch: String(record.batch), ...session, meetingUrl, note: text(record.note), uid: welcomeId, sequence, ...(moved && payload.previousStartsAt ? { previousStartsAt: payload.previousStartsAt } : {}) };
  }

  return { initialize, supports: (method: string) => methods.has(method), execute, deliveryCheck };
}
export type BatchWelcome = ReturnType<typeof createBatchWelcome>;
