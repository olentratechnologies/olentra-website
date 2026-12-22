import { createHash, randomUUID } from "node:crypto";
import type { ClientSession } from "mongodb";
import type { Principal } from "../../shared/principal";
import type { Collection, Document } from "mongodb";
import type { Outbox } from "../outbox/outbox";
import { OPEN_TASK, deadlineTitle, type DeadlineItem } from "./task-deadlines";
import { isProjectWork } from "../lifecycle/project-work";
import { isoWeek } from "../checkins/weeks";
import { reminderDeadline, reminderStageDue, secondChanceDue, SECOND_CHANCE_WINDOW_MS } from "../public-assignments/public-assignment-config.mjs";

type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
type Row = Document & { _id: string };
export const REVIEW_AFTER_DAYS = 3;
const DAY = 86_400_000;
/** Offers that expired within this long get the "offer expired" email. */
export const EXPIRED_NOTICE_WINDOW_MS = 2 * DAY;

/** Monday, 9am or later, India time: when the weekly digest goes out. */
export function isDigestTime(now: Date) {
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  return ist.getUTCDay() === 1 && ist.getUTCHours() >= 9;
}

/** Overdue reminders look back this many days, so old unfinished tasks aren't all emailed at once. */
export const OVERDUE_WINDOW_DAYS = 2;
const istDay = (at: Date, days = 0) => new Date(at.getTime() + 5.5 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
/** 9am to 9pm India time: when due-date reminders go out. */
export function isTaskReminderTime(now: Date) {
  const hour = new Date(now.getTime() + 5.5 * 3_600_000).getUTCHours();
  return hour >= 9 && hour < 21;
}
/** Which due-date reminder a task needs today, if any. A new due date starts again. Exported for tests. */
export function taskDeadlineStage(task: Record<string, any>, now: Date): "due-soon" | "overdue" | null {
  const dueOn = String(task.dueOn || ""), today = istDay(now);
  if (!OPEN_TASK.includes(task.status)) return null;
  const created = Date.parse(String(task.createdOn || "")), givenToday = Number.isFinite(created) && istDay(new Date(created)) >= today;
  // A whole project can be given after its due date; the reminder waits a day, so there is time to submit it.
  if (dueOn < today && givenToday && isProjectWork(task)) return null;
  if (dueOn < today) return dueOn >= istDay(now, -OVERDUE_WINDOW_DAYS) && task.overdueReminderFor !== dueOn ? "overdue" : null;
  // Not on the day it was given: they were just told about it.
  if (givenToday) return null;
  return dueOn <= istDay(now, 1) && task.dueSoonReminderFor !== dueOn ? "due-soon" : null;
}

/**
 * Hourly reminder run. Every email is queued on the outbox (so it retries),
 * and each reminder is marked sent so it goes out once:
 * - interview reminders to applicants ~24 hours ahead (always on)
 * - offer deadline reminders ~24 hours before an unanswered offer or revision closes (always on)
 * - an "offer expired" email once an unanswered offer's deadline passes (always on)
 * - a public assignment second chance: once, when the deadline passes with nothing handed in (per assignment)
 * - public assignment reminders (not opened, halfway, hours before, last hour, not started), per the assignment's settings
 * - task reminders to interns: not started after the task's chosen days, the day before it is due, and once when it is overdue
 * - review reminders for applications waiting 3+ days (setting: reviewReminder)
 * - Monday digest for admins (setting: weeklyDigest)
 */
export async function runReminders({ collection, outbox, transact, now = new Date() }: { collection: (name: string) => Collection<Row>; outbox: Outbox; transact: Tx; now?: Date }) {
  const applications = collection("applications"), interviews = collection("interviews"), accounts = collection("accounts"), settings = collection("settings"), tasks = collection("tasks");
  const config = await settings.findOne({ _id: "program" }, { projection: { reviewReminder: 1, weeklyDigest: 1, lastDigestWeek: 1 } });
  const sent = { interviews: 0, offers: 0, expired: 0, publicAssignments: 0, secondChances: 0, reviews: 0, digests: 0 };
  const admins = async () => (await accounts.find({ role: "company", staffRole: "admin", disabled: { $ne: true } }, { projection: { email: 1, name: 1 } }).toArray()).filter(row => typeof row.email === "string" && row.email);

  // Task deadlines first: they stand in for a "not started" reminder the same task would get in this run.
  // Each intern gets one email and one notification listing all of theirs, never one per task.
  if (isTaskReminderTime(now)) {
    const byIntern = new Map<string, Row[]>();
    const deadlines = tasks.find({ status: { $in: OPEN_TASK }, dueOn: { $gte: istDay(now, -OVERDUE_WINDOW_DAYS), $lte: istDay(now, 1) } });
    for await (const task of deadlines) {
      if (!taskDeadlineStage(task, now)) continue;
      const applicationId = String(task.applicationId);
      const [project, intern] = await Promise.all([
        collection("projects").findOne({ _id: task.projectId, team: applicationId, status: { $ne: "Completed" } }, { projection: { _id: 1 } }),
        collection("interns").findOne({ applicationId, status: "Active" }, { projection: { _id: 1 } }),
      ]);
      if (project && intern) byIntern.set(applicationId, [...(byIntern.get(applicationId) || []), task]);
    }
    for (const [applicationId, list] of byIntern) {
      const wanted = list.map(task => ({ task, item: { taskId: String(task._id), dueOn: String(task.dueOn), stage: taskDeadlineStage(task, now)! } satisfies DeadlineItem }))
        .sort((a, b) => a.item.dueOn.localeCompare(b.item.dueOn) || a.item.taskId.localeCompare(b.item.taskId));
      const key = createHash("sha256").update(`task-deadlines:${applicationId}:${JSON.stringify(wanted.map(entry => entry.item))}`).digest("hex");
      await transact(key, null, { applicationId, items: wanted.map(entry => entry.item) }, async session => {
        const claimed: typeof wanted = [];
        for (const entry of wanted) {
          const { task, item } = entry, field = item.stage === "overdue" ? "overdueReminderFor" : "dueSoonReminderFor";
          const result = await tasks.updateOne({ _id: task._id, status: task.status, dueOn: item.dueOn, [field]: { $ne: item.dueOn } }, { $set: { [field]: item.dueOn, ...(task.status === "Todo" ? { reminderQueued: true } : {}) } }, { session });
          if (result.modifiedCount) claimed.push(entry);
        }
        if (!claimed.length) return false;
        await outbox.enqueue("taskReminder", { applicationId, mode: "deadlines", items: JSON.stringify(claimed.map(entry => entry.item)) }, session);
        const projectIds = new Set(claimed.map(entry => String(entry.task.projectId)));
        await collection("notifications").insertOne({
          _id: `NTF-${randomUUID()}`, recipientRole: "intern", applicationId, title: deadlineTitle(claimed.map(entry => ({ stage: entry.item.stage, title: String(entry.task.title), ...(isProjectWork(entry.task) ? { project: String(entry.task.title).replace(/^Submit project: /, "") } : {}) }))),
          body: claimed.map(entry => `${entry.task.title} (due ${entry.item.dueOn})`).join(", "),
          href: projectIds.size === 1 ? `/intern/portal/projects/${encodeURIComponent([...projectIds][0]!)}` : "/intern/portal/projects", createdOn: now.toISOString(),
        }, { session });
        await collection("events").insertOne({ _id: `EVT-${randomUUID()}`, type: "task.reminder", applicationIds: [applicationId], createdAt: now }, { session });
        return true;
      });
    }
  }

  const dueTasks = tasks.find({ status: "Todo", reminderDueAt: { $type: "string", $lte: now.toISOString() }, reminderQueued: { $ne: true } });
  for await (const task of dueTasks) {
    const version = String(task.reminderVersion);
    const key = createHash("sha256").update(`task-reminder:${task._id}:${version}`).digest("hex");
    await transact(key, null, { taskId: task._id, version }, async session => {
      const claimed = await tasks.updateOne({ _id: task._id, status: "Todo", reminderVersion: version, reminderQueued: { $ne: true } }, { $set: { reminderQueued: true } }, { session });
      if (claimed.modifiedCount) await outbox.enqueue("taskReminder", { taskId: task._id, applicationId: task.applicationId, mode: "automatic", version }, session);
      return Boolean(claimed.modifiedCount);
    });
  }

  // Interview reminders, about a day ahead.
  const soon = await interviews.find({ status: { $ne: "Cancelled" }, reminderSentOn: { $exists: false }, scheduledAt: { $gt: now.toISOString(), $lte: new Date(now.getTime() + DAY).toISOString() } }).limit(100).toArray();
  for (const interview of soon) {
    const sequence = String(interview.sequence || 0);
    const key = createHash("sha256").update(`interview-reminder:${interview._id}:${sequence}`).digest("hex");
    const queued = await transact(key, null, { interviewId: interview._id, sequence }, async session => {
      const claimed = await interviews.updateOne({ _id: interview._id, scheduledAt: interview.scheduledAt, sequence: interview.sequence ?? { $exists: false }, status: { $ne: "Cancelled" }, reminderSentOn: { $exists: false } }, { $set: { reminderSentOn: now.toISOString() } }, { session });
      if (!claimed.modifiedCount) return false;
      await outbox.enqueue("interviewReminder", { applicationId: String(interview.applicationId), interviewId: interview._id, sequence, scheduledAt: String(interview.scheduledAt), meetingUrl: String(interview.meetingUrl || "") }, session);
      return true;
    });
    if (queued) sent.interviews++;

  }

  // Offer deadline reminders: one per deadline, for offers and schedule revisions still awaiting an answer.
  const offers = collection("offers"), nowIso = now.toISOString(), dayAhead = new Date(now.getTime() + DAY).toISOString();
  const closing = await offers.find({ $or: [
    { status: "Sent", expiresOn: { $gt: nowIso, $lte: dayAhead } },
    { status: "Accepted", "pendingRevision.expiresOn": { $gt: nowIso, $lte: dayAhead } },
  ] }).limit(100).toArray();
  for (const offer of closing) {
    const revision = offer.status === "Accepted" ? offer.pendingRevision : null;
    const target = revision || offer, deadline = String(target.expiresOn);
    const version = Number(target.version || offer.currentVersion || 1);
    if (offer.reminderSentFor === deadline && (offer.reminderSentVersion ?? version) === version) continue;
    const key = createHash("sha256").update(`offer-reminder:${offer._id}:${version}:${deadline}`).digest("hex");
    const queued = await transact(key, null, { offerId: offer._id, version, deadline }, async session => {
      const deadlineField = revision ? "pendingRevision.expiresOn" : "expiresOn";
      const claimed = await offers.updateOne({ _id: offer._id, status: offer.status, [deadlineField]: deadline, $or: [{ reminderSentFor: { $ne: deadline } }, { reminderSentVersion: { $exists: true, $ne: version } }],
        [revision ? "pendingRevision.version" : "currentVersion"]: revision || offer.currentVersion ? version : { $exists: false },
      }, { $set: { reminderSentFor: deadline, reminderSentVersion: version, lastReminderQueuedAt: nowIso } }, { session });
      if (!claimed.modifiedCount) return false;
      const snapshot = revision ? { ...revision, version } : { ...offer, version };
      await outbox.enqueue("applicantStatus", { applicationId: String(offer.applicationId), status: "offer-reminder", offerVersion: String(version), offerSnapshot: JSON.stringify(snapshot) }, session);
      return true;
    });
    if (queued) sent.offers++;
  }

  // Offer expired: one email per deadline, for offers that closed unanswered in the last two days.
  // The window keeps offers that expired long before this existed from all being emailed at once.
  const expired = await offers.find({ status: "Sent", expiresOn: { $type: "string", $lte: nowIso, $gt: new Date(now.getTime() - EXPIRED_NOTICE_WINDOW_MS).toISOString() } }).limit(100).toArray();
  for (const offer of expired) {
    const deadline = String(offer.expiresOn), version = Number(offer.currentVersion || 1);
    if (offer.expiredNoticeFor === deadline) continue;
    const key = createHash("sha256").update(`offer-expired:${offer._id}:${version}:${deadline}`).digest("hex");
    const queued = await transact(key, null, { offerId: offer._id, version, deadline }, async session => {
      const claimed = await offers.updateOne({ _id: offer._id, status: "Sent", expiresOn: deadline, expiredNoticeFor: { $ne: deadline } }, { $set: { expiredNoticeFor: deadline, expiredNoticeAt: nowIso } }, { session });
      if (!claimed.modifiedCount) return false;
      await outbox.enqueue("applicantStatus", { applicationId: String(offer.applicationId), status: "offer-expired", offerVersion: String(version), offerSnapshot: JSON.stringify({ ...offer, version }) }, session);
      return true;
    });
    if (queued) sent.expired++;
  }

  // Public assignment second chance: once, when the deadline (or time to start) passes with nothing handed in,
  // it moves on by the assignment's chosen hours and they're told it's a second chance.
  const assignmentsMissed = await collection("applicant_assignments").find({
    "submission.submittedAt": { $exists: false }, review: { $exists: false }, secondChanceAt: { $exists: false },
    $or: [{ dueAt: { $lte: nowIso, $gt: new Date(now.getTime() - SECOND_CHANCE_WINDOW_MS).toISOString() } }, { dueAt: null, startBy: { $lte: nowIso, $gt: new Date(now.getTime() - SECOND_CHANCE_WINDOW_MS).toISOString() } }],
  }).limit(500).toArray();
  const missedApps = assignmentsMissed.length ? new Map((await applications.find({ _id: { $in: assignmentsMissed.map(row => String(row.applicationId)) } }, { projection: { status: 1 } }).toArray()).map(row => [String(row._id), String(row.status || "")])) : new Map<string, string>();
  for (const row of assignmentsMissed) {
    const chance = secondChanceDue(row, missedApps.get(String(row.applicationId)) || "", now.getTime());
    if (!chance) continue;
    const key = createHash("sha256").update(`public-assignment-second-chance:${row._id}`).digest("hex");
    const queued = await transact(key, null, { assignmentId: row._id, from: chance.before, to: chance.next }, async session => {
      const claimed = await collection("applicant_assignments").updateOne(
        { _id: row._id, [chance.field]: row[chance.field], secondChanceAt: { $exists: false }, "submission.submittedAt": { $exists: false }, review: { $exists: false } },
        { $set: { [chance.field]: chance.next, previousDueAt: chance.before, extendedAt: nowIso, secondChanceAt: nowIso, lastAutoReminderAt: nowIso }, $unset: { reminderSentAt: "" } },
        { session });
      if (!claimed.modifiedCount) return false;
      await outbox.enqueue("applicantStatus", { applicationId: String(row.applicationId), status: "public-assignment-second-chance", assignmentInstanceId: String(row._id), dueAt: chance.next }, session);
      return true;
    });
    if (queued) sent.secondChances++;
  }

  // Public assignment reminders, while nothing is handed in: not opened yet, halfway, the chosen hours
  // before the deadline, the last hour, and (in "Start" mode) not started yet. One per run per applicant.
  const applicantAssignments = collection("applicant_assignments");
  const assignmentsOpen = await applicantAssignments.find({
    "submission.submittedAt": { $exists: false }, review: { $exists: false },
    $or: [{ dueAt: { $gt: nowIso, $lte: new Date(now.getTime() + 15 * DAY).toISOString() } }, { dueAt: null, startBy: { $gt: nowIso } }],
  }).limit(1000).toArray();
  for (const row of assignmentsOpen) {
    const next = reminderStageDue(row, now.getTime());
    if (!next) continue;
    const deadline = reminderDeadline(row);
    const key = createHash("sha256").update(next.stage === "final" ? `public-assignment-reminder:${row._id}:${row.dueAt}` : `public-assignment-${next.stage}:${row._id}:${deadline}`).digest("hex");
    const queued = await transact(key, null, { assignmentId: row._id, stage: next.stage, deadline }, async session => {
      const set: Record<string, string> = { lastAutoReminderAt: nowIso };
      for (const stage of [...next.skipped, next.stage]) {
        const value = stage === next.stage ? deadline : `skipped:${deadline}`;
        if (stage === "final") set.reminderSentAt = nowIso; else set[`remindersSent.${stage}`] = value;
      }
      const claimed = await applicantAssignments.updateOne({
        _id: row._id, dueAt: row.dueAt ?? null, startBy: row.startBy ?? null, "submission.submittedAt": { $exists: false },
        lastAutoReminderAt: row.lastAutoReminderAt ?? { $exists: false },
        ...(next.stage === "final" ? { reminderSentAt: { $exists: false } } : {}),
      }, { $set: set }, { session });
      if (!claimed.modifiedCount) return false;
      await outbox.enqueue("applicantStatus", { applicationId: String(row.applicationId), status: next.status, assignmentInstanceId: String(row._id), stage: next.stage }, session);
      return true;
    });
    if (queued) sent.publicAssignments++;
  }

  // Review reminders: one email per reviewer listing what's waiting on them.
  if (config?.reviewReminder === true) {
    const cutoff = new Date(now.getTime() - REVIEW_AFTER_DAYS * DAY).toISOString().slice(0, 10);
    // Staff reminders and the digest count real applications only (test accounts aren't waiting on anyone).
    const waiting = await applications.find({ status: { $in: ["Applied", "Under Review"] }, appliedOn: { $lte: cutoff }, reviewReminderSentOn: { $exists: false }, test: { $ne: true } }, { projection: { name: 1, program: 1, assignedTo: 1 } }).limit(200).toArray();
    if (waiting.length) {
      const byReviewer = new Map<string, Row[]>();
      for (const application of waiting) { const key = String(application.assignedTo || ""); byReviewer.set(key, [...(byReviewer.get(key) || []), application]); }
      const adminRows = await admins();
      for (const [reviewerId, list] of byReviewer) {
        const recipients = reviewerId ? await accounts.find({ _id: reviewerId, disabled: { $ne: true } }, { projection: { email: 1 } }).toArray() : adminRows;
        for (const recipient of recipients) {
          await outbox.enqueue("notice", {
            to: String(recipient.email), subject: `${list.length} ${list.length === 1 ? "application is" : "applications are"} waiting for review`,
            intro: reviewerId ? `These applications assigned to you have waited more than ${REVIEW_AFTER_DAYS} days.` : `These unassigned applications have waited more than ${REVIEW_AFTER_DAYS} days.`,
            items: list.slice(0, 20).map(application => `${String(application.name)} · ${String(application.program || "")}`).join("\n") + (list.length > 20 ? `\n…and ${list.length - 20} more` : ""),
            ctaLabel: "Review applications", ctaPath: reviewerId ? "/intern/dashboard/applications?assignee=me" : "/intern/dashboard/applications",
          });
        }
      }
      await applications.updateMany({ _id: { $in: waiting.map(application => application._id) } }, { $set: { reviewReminderSentOn: now.toISOString() } });
      sent.reviews = waiting.length;
    }
  }

  // Weekly digest for admins, once per ISO week.
  const week = isoWeek(now);
  if (config?.weeklyDigest === true && isDigestTime(now) && config?.lastDigestWeek !== week) {
    const claimed = await settings.updateOne({ _id: "program", lastDigestWeek: { $ne: week } }, { $set: { lastDigestWeek: week } });
    if (claimed.modifiedCount) {
      const since = new Date(now.getTime() - 7 * DAY).toISOString().slice(0, 10), today = now.toISOString().slice(0, 10);
      const [newApplications, pending, shortlisted, overdue] = await Promise.all([
        applications.countDocuments({ appliedOn: { $gte: since }, test: { $ne: true } }),
        applications.countDocuments({ status: { $in: ["Applied", "Under Review"] }, test: { $ne: true } }),
        applications.countDocuments({ status: "Shortlisted", test: { $ne: true } }),
        tasks.countDocuments({ dueOn: { $lt: today }, status: { $nin: ["Approved"] }, applicationId: { $nin: (await applications.find({ test: true }, { projection: { _id: 1 } }).limit(100_000).toArray()).map(row => row._id) } }),
      ]);
      for (const admin of await admins()) {
        await outbox.enqueue("notice", {
          to: String(admin.email), subject: "Your weekly internship summary",
          intro: `Here's where things stand for ${week}.`,
          items: [`New applications in the last 7 days: ${newApplications}`, `Waiting for review: ${pending}`, `Shortlisted: ${shortlisted}`, `Overdue intern tasks: ${overdue}`].join("\n"),
          ctaLabel: "Open the dashboard", ctaPath: "/intern/dashboard",
        });
        sent.digests++;
      }
    }
  }
  return sent;
}
