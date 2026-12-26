import { isProjectWork } from "../lifecycle/project-work";
import { createHash, randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { can, isAdmin } from "../access/policy";
import { mentorScope, requireMentorIntern } from "../access/mentor-scope";
import { batchParam, inBatch } from "../programs/batches";
import { auditDecision } from "../audit/decision-audit";
import { isoWeek } from "../checkins/weeks";
import { createTestDirectory, dataScope, type TestDirectory } from "../../shared/test-scope";
import {
  HEADS_UP_HOURS_IST, LEVEL_LABELS, MAX_WARNINGS, RULE_LABELS, RUN_HOUR_IST,
  addDays, evaluateIntern, istDate, istHour, isWorkingDay, nextRunAt, normalizePolicy, validatePolicyInput,
  type Evaluation, type InternFacts, type Lapse, type WarningPolicy,
} from "./policy";
import { headsUpFor, standingOutlook, type StandingOutlook } from "./forecast";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
/** Queues an applicant status email (the outbox). */
type Enqueue = (payload: Record<string, string>, session?: ClientSession) => Promise<unknown>;
/** Queues a plain staff email (the outbox's "notice" type). */
type Notice = (payload: { to: string; subject: string; intro: string; items: string; ctaLabel: string; ctaPath: string }) => Promise<unknown>;
export type WarningEmailStatus = "warning-first" | "warning-second" | "warning-final" | "internship-paused" | "internship-resumed" | "warning-upcoming";
export const WARNING_EMAILS: WarningEmailStatus[] = ["warning-first", "warning-second", "warning-final", "internship-paused", "internship-resumed", "warning-upcoming"];
const LEVEL_EMAIL: Record<number, WarningEmailStatus> = { 1: "warning-first", 2: "warning-second", 3: "warning-final" };
/** Lapses the next step would follow from, by level, in the intern's words. */
const NEXT_STEP: Record<number, string> = {
  1: "If it happens again, you will receive a second warning.",
  2: "If it happens again, you will receive a final warning.",
  3: "This is your final warning. If it happens again, your internship will be suspended.",
};

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const newId = (prefix: string) => `${prefix}-${randomUUID()}`;
const validCivil = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const validUrl = (value: string) => { try { return ["http:", "https:"].includes(new URL(value).protocol) && value.length <= 2000; } catch { return false; } };
const latest = (...values: unknown[]) => values.filter((v): v is string => typeof v === "string" && Number.isFinite(Date.parse(v))).sort().at(-1) ?? null;
/** What comes next, as the day-before email names it: "Act today to avoid …". */
const STEP_NAME: Record<string, string> = { 1: "a first warning", 2: "a second warning", 3: "a final warning", pause: "suspension", recommend: "a review of your internship" };
const levelName = (level: number) => LEVEL_LABELS[level] || "Warning";
/** Interns read "suspended" where staff read "paused" (the stored status is still Paused). */
const internWords = (label: string) => label.replace(/^Paused\b/, "Suspended").replace(/\bpaused\b/g, "suspended");

/**
 * Intern work standards: a daily check (10:00 IST, working days) finds interns whose work has
 * stalled, warns them up to three times, then pauses the internship. Staff can preview who is
 * due, warn by hand, withdraw a warning, excuse someone on leave, pause and resume.
 * The working day before a step, the intern is told while they can still act.
 * Interns post a daily work update (the "report"), see their standing and acknowledge warnings.
 * See docs/intern-warnings.md.
 */
export function createWarnings({ collection, transact, enqueue, notice, tests = createTestDirectory(collection("applications")), now = () => new Date() }: {
  collection: (name: string) => Collection<Row>; transact: Tx; enqueue: Enqueue; notice?: Notice; tests?: TestDirectory; now?: () => Date;
}) {
  const settings = collection("settings"), interns = collection("interns"), applications = collection("applications"), accounts = collection("accounts");
  const tasks = collection("tasks"), submissions = collection("submissions"), checkins = collection("checkins"), records = collection("attendance_records");
  const warnings = collection("warnings"), worklogs = collection("worklogs"), notifications = collection("notifications"), events = collection("events"), audit = collection("staff_audit");
  const methods = new Set(["warnings.policy.get", "warnings.policy.save", "warnings.overview", "warnings.history", "warnings.check", "warnings.issue", "warnings.withdraw", "warnings.pause", "warnings.resume", "warnings.excuse", "warnings.mine", "warnings.acknowledge", "worklog.submit", "worklog.mine", "worklog.list"]);

  async function initialize() {
    await Promise.all([
      warnings.createIndex({ applicationId: 1, issuedAt: -1 }),
      warnings.createIndex({ applicationId: 1, kind: 1, status: 1 }),
      worklogs.createIndex({ applicationId: 1, day: -1 }, { unique: true }),
    ]);
  }
  async function readPolicy(): Promise<WarningPolicy & { lastRun: Record<string, any> | null }> {
    const row = await settings.findOne({ _id: "warnings" });
    return { ...normalizePolicy(row), lastRun: row?.lastRun ?? null };
  }

  // ---- Facts ------------------------------------------------------------------------------
  /** What the policy needs to know about each intern, in a fixed number of queries. */
  async function loadFacts(internRows: Row[]): Promise<Map<string, InternFacts>> {
    const ids = internRows.map(row => String(row.applicationId));
    if (!ids.length) return new Map();
    const at = now(), today = istDate(at);
    const recentDays = Array.from({ length: 31 }, (_, i) => addDays(today, -i));
    const recentWeeks = [...new Set(Array.from({ length: 4 }, (_, i) => isoWeek(new Date(Date.parse(`${today}T12:00:00Z`) - i * 7 * 86_400_000))))];
    const [taskRows, submissionRows, logRows, checkinRows, absenceRows, warnedRows] = await Promise.all([
      tasks.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, projectId: 1, title: 1, kind: 1, status: 1, createdOn: 1, dueOn: 1, startedOn: 1, lastWorkedOn: 1, reviewedOn: 1 } }).limit(50_000).toArray(),
      submissions.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, taskId: 1, submittedOn: 1, reviewedOn: 1, status: 1 } }).limit(50_000).toArray(),
      worklogs.find({ applicationId: { $in: ids }, day: { $in: recentDays } }, { projection: { applicationId: 1, createdAt: 1, updatedAt: 1 } }).limit(50_000).toArray(),
      checkins.find({ applicationId: { $in: ids }, week: { $in: recentWeeks } }, { projection: { applicationId: 1, week: 1, submittedOn: 1 } }).limit(50_000).toArray(),
      records.find({ applicationId: { $in: ids }, effectiveStatus: "Absent", date: { $in: recentDays } }, { projection: { applicationId: 1, date: 1, required: 1 } }).limit(50_000).toArray(),
      warnings.find({ applicationId: { $in: ids }, kind: "warning", status: "active" }, { projection: { applicationId: 1, reasons: 1 } }).limit(50_000).toArray(),
    ]);
    const facts = new Map<string, InternFacts>();
    for (const row of internRows) {
      const standing = row.standing || {};
      facts.set(String(row.applicationId), {
        applicationId: String(row.applicationId), startOn: typeof row.startOn === "string" ? row.startOn : null,
        level: Number(standing.level) || 0, lastWarningAt: standing.lastWarningAt ?? null, resumedAt: standing.resumedAt ?? null,
        pauseRecommendedAt: standing.pauseRecommendedAt ?? null, excusedUntil: standing.excusedUntil ?? null,
        tasks: [], lastActivityAt: null, checkinWeeks: [], warnedWeeks: [], absences: [],
      });
    }
    const bump = (applicationId: string, at: unknown) => { const f = facts.get(applicationId); if (f) f.lastActivityAt = latest(f.lastActivityAt, at); };
    const changesOn = new Map<string, string>();
    for (const sub of submissionRows) {
      bump(String(sub.applicationId), sub.submittedOn);
      if (sub.status === "Changes requested") { const key = String(sub.taskId); changesOn.set(key, latest(changesOn.get(key), sub.reviewedOn) || ""); }
    }
    for (const task of taskRows) {
      const f = facts.get(String(task.applicationId)); if (!f) continue;
      bump(f.applicationId, task.startedOn); bump(f.applicationId, task.lastWorkedOn);
      f.tasks.push({ id: String(task._id), title: String(task.title || "Task"), projectId: String(task.projectId || ""), status: String(task.status), createdOn: String(task.createdOn || ""), dueOn: typeof task.dueOn === "string" ? task.dueOn : null, changesRequestedOn: latest(task.reviewedOn, changesOn.get(String(task._id))), ...(isProjectWork(task) ? { wholeProject: true } : {}) });
    }
    // A task in a project becomes available when the earlier-due task before it was handed in.
    const handedIn = new Map<string, string>();
    for (const sub of submissionRows) { const key = String(sub.taskId); handedIn.set(key, latest(handedIn.get(key), sub.submittedOn) || ""); }
    for (const f of facts.values()) for (const task of f.tasks) {
      if (!task.dueOn) continue;
      for (const other of f.tasks) if (!other.wholeProject && other.projectId === task.projectId && other.dueOn && other.dueOn < task.dueOn) task.availableFrom = latest(task.availableFrom ?? task.createdOn, handedIn.get(other.id)) || task.createdOn;
    }
    for (const log of logRows) bump(String(log.applicationId), latest(log.createdAt, log.updatedAt));
    for (const row of checkinRows) { const f = facts.get(String(row.applicationId)); if (!f) continue; f.checkinWeeks.push(String(row.week)); bump(f.applicationId, row.submittedOn); }
    for (const row of absenceRows) if (row.required !== false) facts.get(String(row.applicationId))?.absences.push(String(row.date));
    for (const row of warnedRows) for (const reason of row.reasons || []) if (reason?.code === "checkins" && reason.week) facts.get(String(row.applicationId))?.warnedWeeks.push(String(reason.week));
    return facts;
  }
  /** Active interns (optionally some) with their applications, in a scope. */
  async function activeInterns(filter: { ids?: string[] | null; scope?: "real" | "test" | "any" } = {}) {
    const rows = await interns.find({ status: "Active", ...(filter.ids ? { applicationId: { $in: filter.ids } } : {}) }).limit(5000).toArray();
    if (filter.scope === "any") return rows;
    const testIds = await tests.ids();
    return rows.filter(row => testIds.has(String(row.applicationId)) === (filter.scope === "test"));
  }
  async function people(ids: string[]) {
    const rows = await applications.find({ _id: { $in: ids } }, { projection: { name: 1, email: 1, program: 1, programId: 1, schedule: 1, batch: 1 } }).toArray();
    return new Map(rows.map(row => [String(row._id), row]));
  }

  // ---- Issuing ----------------------------------------------------------------------------
  type Plan = { action: Evaluation["action"]; reasons: Lapse[]; source: "automatic" | "manual"; note?: string };
  /**
   * Gives one intern the next step on the ladder (a warning, a pause, or a pause recommendation
   * for staff), with its emails and notifications, inside the caller's transaction.
   */
  async function apply(applicationId: string, plan: Plan, actor: Principal | null, session: ClientSession): Promise<{ action: "warning" | "pause" | "recommend"; id: string; level?: number; applicationId: string; name: string }> {
    const opts = { session }, at = now().toISOString();
    const intern = await interns.findOne({ applicationId, status: "Active" }, opts);
    if (!intern) throw new DomainError("CONFLICT", "Warnings apply to active internships only.");
    const app = await applications.findOne({ _id: applicationId }, { ...opts, projection: { name: 1 } });
    const name = String(app?.name || "An intern"), policy = await readPolicy();
    const level = await warnings.countDocuments({ applicationId, kind: "warning", status: "active" }, opts);
    const by = actor?.role === "company" ? { id: actor.id, name: actor.name } : null;
    const staffNotice = async (title: string, body: string) => notifications.insertOne({ _id: newId("NTF"), recipientRole: "company", applicationId, title, body, href: `/intern/dashboard/interns?schedule=all&standing=${encodeURIComponent(applicationId)}`, createdOn: at }, opts);
    const internNotice = async (title: string, body: string) => notifications.insertOne({ _id: newId("NTF"), recipientRole: "intern", applicationId, title, body, href: "/intern/portal/performance", createdOn: at }, opts);
    const row: Row = { _id: newId("WRN"), applicationId, internId: intern._id, source: plan.source, reasons: plan.reasons, ...(plan.note ? { note: plan.note } : {}), issuedAt: at, day: istDate(at), issuedBy: by, status: "active" };
    // The level is counted again here, so a warning withdrawn meanwhile is respected.
    const action = plan.action === "pause" && plan.source === "manual" ? "pause" : level < MAX_WARNINGS ? "warning" : policy.autoPause ? "pause" : "recommend";
    let result: { action: "warning" | "pause" | "recommend"; id: string; level?: number };
    if (action === "warning") {
      const next = level + 1;
      Object.assign(row, { kind: "warning", level: next });
      await warnings.insertOne(row, opts);
      await interns.updateOne({ _id: intern._id }, { $set: { "standing.level": next, "standing.lastWarningAt": at }, $unset: { "standing.pauseRecommendedAt": "" }, $inc: { revision: 1 } }, opts);
      await enqueue({ applicationId, status: LEVEL_EMAIL[next]!, warningId: row._id }, session);
      await internNotice(`${levelName(next)}: please get back on track`, plan.reasons.map(reason => reason.label).join(" · ").slice(0, 200));
      await staffNotice(`${name}: ${levelName(next).toLowerCase()}`, plan.reasons.map(reason => reason.label).join(" · ").slice(0, 200));
      result = { action: "warning", level: next, id: row._id };
    } else if (action === "recommend") {
      Object.assign(row, { kind: "pause-recommended" });
      await warnings.insertOne(row, opts);
      await interns.updateOne({ _id: intern._id }, { $set: { "standing.pauseRecommendedAt": at }, $inc: { revision: 1 } }, opts);
      await staffNotice(`${name}: pause recommended`, `After a final warning: ${plan.reasons.map(reason => reason.label).join(" · ")}`.slice(0, 200));
      result = { action: "recommend", id: row._id };
    } else {
      Object.assign(row, { kind: "pause" });
      await warnings.insertOne(row, opts);
      await interns.updateOne({ _id: intern._id, status: "Active" }, { $set: { status: "Paused", "standing.pausedAt": at, "standing.pausedReason": plan.note || plan.reasons.map(reason => reason.label).join(" · "), "standing.pausedBy": by }, $unset: { "standing.pauseRecommendedAt": "" }, $inc: { revision: 1 } }, opts);
      await enqueue({ applicationId, status: "internship-paused", warningId: row._id }, session);
      await internNotice("Your internship is suspended", `Contact ${policy.supportEmail} to discuss your internship.`);
      await staffNotice(`${name}: internship paused`, (plan.note || plan.reasons.map(reason => reason.label).join(" · ")).slice(0, 200));
      result = { action: "pause", id: row._id };
    }
    await events.insertOne({ _id: newId("EVT"), type: "warning.issued", applicationIds: [applicationId], createdAt: new Date() }, opts);
    if (actor?.role === "company") await auditDecision(audit, session, actor, `warnings.${result.action === "warning" ? "issued" : result.action === "pause" ? "paused" : "pauseRecommended"}`, applicationId, { level: result.level ?? null, reasons: plan.reasons.map(reason => reason.code), note: plan.note || "" });
    return { ...result, applicationId, name };
  }

  // ---- The daily check --------------------------------------------------------------------
  /**
   * Once per working day from 10:00 IST: warns (or pauses) every intern with a lapse.
   * Preview mode records who would have been warned and sends nothing.
   */
  async function run(at = now()) {
    const policy = await readPolicy();
    if (policy.mode === "off") return { skipped: "off" as const };
    const day = istDate(at);
    if (!isWorkingDay(day, policy.weekends) || istHour(at) < RUN_HOUR_IST) return { skipped: "not-due" as const };
    const claimed = await settings.updateOne({ _id: "warnings", "lastRun.day": { $ne: day } }, { $set: { "lastRun.day": day, "lastRun.startedAt": at.toISOString(), "lastRun.mode": policy.mode } });
    if (!claimed.modifiedCount) return { skipped: "done" as const };
    // Real interns only: test accounts are left out of bulk work, as everywhere else (test one with "Issue now").
    const rows = await activeInterns({ scope: "real" });
    const facts = await loadFacts(rows);
    const due = rows.map(row => ({ row, evaluation: evaluateIntern(facts.get(String(row.applicationId))!, policy, at) })).filter(item => item.evaluation.state === "due");
    const outcome = { mode: policy.mode, checked: rows.length, due: due.length, warned: 0, paused: 0, recommended: 0, failed: 0 };
    const issued: { applicationId: string; name: string; action: string; level?: number; mentorId?: string; reasons: Lapse[] }[] = [];
    if (policy.mode === "on") {
      for (const { row, evaluation } of due) {
        const applicationId = String(row.applicationId);
        try {
          // One request ID per intern per day, hashed like the reminder jobs' so it passes transact's key check
          // (letters, digits, - and _ only); the colons in the readable form made every automatic run fail.
          const key = createHash("sha256").update(`warning-run:${applicationId}:${day}`).digest("hex");
          const result = await transact(key, null, { applicationId, day }, session => apply(applicationId, { action: evaluation.action, reasons: evaluation.reasons, source: "automatic" }, null, session));
          if (result.action === "warning") outcome.warned++; else if (result.action === "pause") outcome.paused++; else outcome.recommended++;
          issued.push({ applicationId, name: result.name, action: result.action, level: result.level, mentorId: row.mentorId, reasons: evaluation.reasons });
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          outcome.failed++;
        }
      }
      if (issued.length) await emailStaff(issued, day);
    }
    await settings.updateOne({ _id: "warnings" }, { $set: { lastRun: { day, at: now().toISOString(), ...outcome } } });
    return outcome;
  }
  /** One email per admin (everyone) and per mentor (their interns) listing what the check did. */
  async function emailStaff(issued: { applicationId: string; name: string; action: string; level?: number; mentorId?: string; reasons: Lapse[] }[], day: string) {
    if (!notice) return;
    const staffRows = await accounts.find({ role: "company", disabled: { $ne: true } }, { projection: { email: 1, staffRole: 1 } }).limit(2000).toArray();
    const line = (item: typeof issued[number]) => `${item.name}: ${item.action === "warning" ? levelName(item.level || 1) : item.action === "pause" ? "internship paused" : "pause recommended (decide on the Interns page)"} — ${item.reasons.map(reason => reason.label).join(", ")}`;
    for (const person of staffRows) {
      if (typeof person.email !== "string" || !person.email) continue;
      const mine = person.staffRole === "admin" ? issued : issued.filter(item => item.mentorId === person._id);
      if (!mine.length) continue;
      await notice({
        to: person.email,
        subject: `Intern warnings for ${day}: ${mine.length} ${mine.length === 1 ? "intern" : "interns"}`,
        intro: "Today's work-standards check found interns whose work has stalled. They have been emailed and told in their portal.",
        items: mine.slice(0, 40).map(line).join("\n") + (mine.length > 40 ? `\n…and ${mine.length - 40} more` : ""),
        ctaLabel: "Open interns", ctaPath: "/intern/dashboard/interns",
      });
    }
  }

  // ---- The day before ---------------------------------------------------------------------
  /** One active intern's coming step, if the very next check would take it (forecast.ts). */
  const headsUpOf = (row: Row, facts: InternFacts, policy: Awaited<ReturnType<typeof readPolicy>>, at: Date) =>
    headsUpFor(facts, policy, at, { lastRunDay: policy.lastRun?.day ?? null, endOn: typeof row.endOn === "string" ? row.endOn : null });
  /**
   * On working days from 16:00 IST: tells interns whom the next check would warn or suspend, while they
   * can still act. One email and one notification per intern and expected step, however often this runs.
   */
  async function remind(at = now()) {
    const policy = await readPolicy(), day = istDate(at), hour = istHour(at);
    if (policy.mode !== "on" || !policy.headsUp) return { skipped: "off" as const };
    if (!isWorkingDay(day, policy.weekends) || hour < HEADS_UP_HOURS_IST[0] || hour >= HEADS_UP_HOURS_IST[1]) return { skipped: "not-due" as const };
    if ((await settings.findOne({ _id: "warnings" }, { projection: { lastHeadsUp: 1 } }))?.lastHeadsUp?.day === day) return { skipped: "done" as const };
    const rows = await activeInterns({ scope: "real" }), facts = await loadFacts(rows);
    let told = 0, failed = 0;
    for (const row of rows) {
      const applicationId = String(row.applicationId), coming = headsUpOf(row, facts.get(applicationId)!, policy, at);
      if (!coming) continue;
      const step = coming.kind === "warning" ? String(coming.level) : coming.kind;
      // The request ID names the intern and the step, so running again after a failure never tells anyone twice.
      const key = createHash("sha256").update(`warning-upcoming:${applicationId}:${coming.on}:${step}`).digest("hex");
      try {
        await transact(key, null, { applicationId, on: coming.on, step }, async session => {
          await enqueue({ applicationId, status: "warning-upcoming", stepOn: coming.on, step }, session);
          await notifications.insertOne({ _id: newId("NTF"), recipientRole: "intern", applicationId, title: `Act today to avoid ${STEP_NAME[step]}`, body: coming.todo.join(" ").slice(0, 200), href: "/intern/portal/performance", createdOn: at.toISOString() }, { session });
          await events.insertOne({ _id: newId("EVT"), type: "warning.upcoming", applicationIds: [applicationId], createdAt: new Date() }, { session });
          return { applicationId, on: coming.on };
        });
        told++;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        failed++;
      }
    }
    // Anyone who failed is tried again at the next pass.
    if (!failed) await settings.updateOne({ _id: "warnings" }, { $set: { lastHeadsUp: { day, at: now().toISOString(), told } } });
    return { checked: rows.length, told, failed };
  }

  // ---- Shapes -----------------------------------------------------------------------------
  const shapeRow = (row: Row, forIntern: boolean) => ({
    id: row._id, kind: row.kind, level: row.level ?? null, label: row.kind === "warning" ? levelName(Number(row.level)) : row.kind === "pause" ? (forIntern ? "Internship suspended" : "Internship paused") : row.kind === "resume" ? "Internship resumed" : row.kind === "excuse" ? (row.until ? "Leave recorded" : "Leave cleared") : "Pause recommended",
    reasons: (row.reasons || []).map((reason: Lapse) => ({ code: reason.code, label: forIntern ? internWords(reason.label) : reason.label, detail: reason.detail })),
    note: row.note || "", source: row.source, issuedAt: row.issuedAt, status: row.status, until: row.until ?? null,
    issuedBy: forIntern ? (row.issuedBy ? "Olentra internship team" : "Automatic check") : row.issuedBy?.name || "Automatic check",
    withdrawnAt: row.withdrawnAt ?? null, withdrawReason: row.withdrawReason || "", ...(forIntern ? {} : { withdrawnBy: row.withdrawnBy?.name || "" }),
    acknowledgedAt: row.acknowledgedAt ?? null, response: row.response || "",
  });
  const shapeStanding = (intern: Row | null) => {
    const standing = intern?.standing || {};
    return { status: intern?.status ?? null, level: Number(standing.level) || 0, lastWarningAt: standing.lastWarningAt ?? null, pausedAt: standing.pausedAt ?? null, pausedReason: standing.pausedReason || "", resumedAt: standing.resumedAt ?? null, excusedUntil: standing.excusedUntil ?? null, excusedReason: standing.excusedReason || "", pauseRecommendedAt: standing.pauseRecommendedAt ?? null };
  };
  const shapeLog = (row: Row) => ({ id: row._id, day: row.day, summary: row.summary, link: row.link || "", hours: row.hours ?? null, taskId: row.taskId || null, taskTitle: row.taskTitle || "", createdAt: row.createdAt, updatedAt: row.updatedAt });
  /** What an intern may see: never that a suspension was only recommended to staff, nor staff's note about their leave. */
  const shapeForIntern = (row: Row | null, rows: Row[]) => {
    const { pauseRecommendedAt: _recommended, excusedReason: _reason, ...standing } = shapeStanding(row);
    return { standing, history: rows.filter(item => item.kind !== "pause-recommended" && item.kind !== "excuse").map(item => shapeRow(item, true)) };
  };
  const policyForIntern = (policy: WarningPolicy) => ({ mode: policy.mode, inactiveDays: policy.inactiveDays, weekends: policy.weekends, overdueGraceDays: policy.overdueGraceDays, missedMeetings: policy.missedMeetings, rules: policy.rules, supportEmail: policy.supportEmail, autoPause: policy.autoPause, headsUp: policy.headsUp });

  // ---- Commands ---------------------------------------------------------------------------
  const company = (actor: Principal | null): Principal => { if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required."); return actor; };
  const intern = (actor: Principal | null) => { if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in to your intern account."); return actor.applicationId; };
  const manager = (actor: Principal | null) => { const staff = company(actor); if (!isAdmin(staff) && !can(staff, "warnings.manage")) throw new DomainError("FORBIDDEN", "Your role can't issue warnings or pause internships."); return staff; };
  const inMentorScope = (actor: Principal, applicationId: string) => requireMentorIntern(actor, interns, applicationId, "You can only manage interns you mentor.");
  async function recount(applicationId: string, session: ClientSession) {
    const level = await warnings.countDocuments({ applicationId, kind: "warning", status: "active" }, { session });
    await interns.updateOne({ applicationId }, { $set: { "standing.level": level }, $inc: { revision: 1 } }, { session });
    return level;
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    const at = () => now().toISOString();
    if (method === "warnings.policy.get") {
      company(actor);
      const policy = await readPolicy();
      return { ...policy, nextRunAt: policy.mode === "off" ? null : nextRunAt(now(), policy.weekends, policy.lastRun?.day), canEdit: isAdmin(actor) };
    }
    if (method === "warnings.policy.save") {
      const staff = company(actor);
      if (!isAdmin(staff)) throw new DomainError("FORBIDDEN", "Only an admin can change the warning policy.");
      const current = await readPolicy();
      const next = validatePolicyInput(params, current);
      // Switching on starts a fresh count: lapses before this moment never lead to a warning.
      const enforcedSince = next.mode === "on" ? (current.mode === "on" ? current.enforcedSince || at() : at()) : current.enforcedSince;
      return transact(key, actor, { method, params }, async session => {
        await settings.updateOne({ _id: "warnings" }, { $set: { ...next, enforcedSince, updatedAt: at(), updatedBy: { id: staff.id, name: staff.name } } }, { session, upsert: true });
        await auditDecision(audit, session, staff, "warnings.policy", "warnings", { mode: next.mode, previousMode: current.mode, inactiveDays: next.inactiveDays, weekends: next.weekends, overdueGraceDays: next.overdueGraceDays, missedMeetings: next.missedMeetings, autoPause: next.autoPause, headsUp: next.headsUp, rules: next.rules });
        await events.insertOne({ _id: newId("EVT"), type: "warnings.policy", applicationIds: [], createdAt: new Date() }, { session });
        const saved = await readPolicy();
        return { ...saved, nextRunAt: saved.mode === "off" ? null : nextRunAt(now(), saved.weekends, saved.lastRun?.day), canEdit: true };
      });
    }
    if (method === "warnings.overview") {
      // Who the next check would warn, and everyone's standing, worked out now (nothing is sent).
      const staff = company(actor);
      const policy = await readPolicy(), scope = await mentorScope(staff, interns), view = dataScope(params, staff);
      const testIds = await tests.ids();
      const [active, pausedRows] = await Promise.all([
        activeInterns({ ids: scope, scope: view }),
        interns.find({ status: "Paused", ...(scope ? { applicationId: { $in: scope } } : {}) }).limit(2000).toArray().then(found => found.filter(row => testIds.has(String(row.applicationId)) === (view === "test"))),
      ]);
      const who = await people([...active, ...pausedRows].map(row => String(row.applicationId)));
      // Only the page's batch (the intern's own) and schedule, when given.
      const batch = batchParam(params.batch), schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null;
      const wanted = (row: Row) => { const app = who.get(String(row.applicationId)); return inBatch(batch, app, row) && (!schedule || app?.schedule === schedule); };
      const rows = active.filter(wanted);
      const paused = pausedRows.filter(wanted);
      const facts = await loadFacts(rows), at0 = now();
      const person = (row: Row) => { const app = who.get(String(row.applicationId)); return { applicationId: String(row.applicationId), internId: row._id, name: String(app?.name || "Intern"), email: String(app?.email || ""), program: String(app?.program || ""), programId: app?.programId ?? null, schedule: app?.schedule ?? null, mentorName: row.mentorName || "" }; };
      const due: any[] = [], noWork: any[] = [], counts = { active: rows.length, good: 0, level1: 0, level2: 0, level3: 0, excused: 0, paused: paused.length, due: 0, noWork: 0, pauseRecommended: 0 };
      for (const row of rows) {
        const f = facts.get(String(row.applicationId))!, evaluation = evaluateIntern(f, policy, at0);
        const level = f.level;
        if (level === 0) counts.good++; else if (level === 1) counts.level1++; else if (level === 2) counts.level2++; else counts.level3++;
        if (evaluation.state === "excused") counts.excused++;
        if (row.standing?.pauseRecommendedAt) counts.pauseRecommended++;
        if (evaluation.state === "due") { counts.due++; due.push({ ...person(row), level, action: evaluation.action, nextLevel: evaluation.nextLevel, reasons: evaluation.reasons, pauseRecommendedAt: row.standing?.pauseRecommendedAt ?? null }); }
        if (!evaluation.openTasks && evaluation.state !== "not-started") { counts.noWork++; noWork.push(person(row)); }
      }
      due.sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
      return {
        policy: { ...policy, nextRunAt: policy.mode === "off" ? null : nextRunAt(at0, policy.weekends, policy.lastRun?.day) },
        counts, due: due.slice(0, 200), noWork: noWork.slice(0, 200).sort((a, b) => a.name.localeCompare(b.name)),
        paused: paused.map(row => ({ ...person(row), pausedAt: row.standing?.pausedAt ?? null, pausedReason: row.standing?.pausedReason || "" })).sort((a, b) => String(b.pausedAt).localeCompare(String(a.pausedAt))),
        canManage: isAdmin(staff) || can(staff, "warnings.manage"),
      };
    }
    if (method === "warnings.history" || method === "warnings.check") {
      const staff = company(actor), applicationId = text(params.applicationId, 120);
      if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
      await inMentorScope(staff, applicationId);
      const row = await interns.findOne({ applicationId });
      if (!row) throw new DomainError("NOT_FOUND", "Intern not found.");
      const policy = await readPolicy();
      const evaluation = row.status === "Active" ? evaluateIntern((await loadFacts([row])).get(applicationId)!, policy, now()) : null;
      if (method === "warnings.check") {
        // "Check now": the same check the daily run makes, for one intern. With apply, an admin issues the result at once.
        if (params.apply !== true) return { evaluation };
        manager(staff);
        if (policy.mode !== "on") throw new DomainError("CONFLICT", "Switch warnings on in Settings before issuing them from a check.");
        if (evaluation?.state !== "due") throw new DomainError("CONFLICT", "This intern has nothing to warn about right now.");
        return transact(key, actor, { method, applicationId }, session => apply(applicationId, { action: evaluation.action, reasons: evaluation.reasons, source: "automatic" }, staff, session));
      }
      const [rows, logs, app] = await Promise.all([
        warnings.find({ applicationId }).sort({ issuedAt: -1 }).limit(100).toArray(),
        worklogs.find({ applicationId }).sort({ day: -1 }).limit(21).toArray(),
        applications.findOne({ _id: applicationId }, { projection: { name: 1, email: 1 } }),
      ]);
      return { name: String(app?.name || "Intern"), email: String(app?.email || ""), standing: shapeStanding(row), evaluation, policy: { mode: policy.mode, inactiveDays: policy.inactiveDays, autoPause: policy.autoPause }, rows: rows.map(item => shapeRow(item, false)), worklogs: logs.map(shapeLog), canManage: isAdmin(staff) || can(staff, "warnings.manage") };
    }
    if (method === "warnings.issue") {
      const staff = manager(actor), applicationId = text(params.applicationId, 120), note = text(params.note, 1000);
      if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
      if (note.length < 10) throw new DomainError("INVALID_REQUEST", "Explain the warning in at least 10 characters. The intern will read it.");
      await inMentorScope(staff, applicationId);
      return transact(key, actor, { method, applicationId, note }, async session => {
        const level = await warnings.countDocuments({ applicationId, kind: "warning", status: "active" }, { session });
        if (level >= MAX_WARNINGS) throw new DomainError("CONFLICT", "They already have a final warning. Pause the internship instead.");
        return apply(applicationId, { action: "warning", source: "manual", note, reasons: [{ code: "manual" as any, label: RULE_LABELS.manual, detail: note }] }, staff, session);
      });
    }
    if (method === "warnings.withdraw") {
      const staff = manager(actor), id = text(params.id, 120), reason = text(params.reason, 500);
      if (reason.length < 5) throw new DomainError("INVALID_REQUEST", "Give a reason for withdrawing the warning.");
      return transact(key, actor, { method, id, reason }, async session => {
        const row = await warnings.findOne({ _id: id, kind: "warning", status: "active" }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "This warning was already withdrawn or cleared.");
        await inMentorScope(staff, String(row.applicationId));
        await warnings.updateOne({ _id: id, status: "active" }, { $set: { status: "withdrawn", withdrawnAt: at(), withdrawnBy: { id: staff.id, name: staff.name }, withdrawReason: reason } }, { session });
        const level = await recount(String(row.applicationId), session);
        await notifications.insertOne({ _id: newId("NTF"), recipientRole: "intern", applicationId: row.applicationId, title: `Your ${levelName(Number(row.level)).toLowerCase()} was withdrawn`, body: reason.slice(0, 200), href: "/intern/portal", createdOn: at() }, { session });
        await events.insertOne({ _id: newId("EVT"), type: "warning.withdrawn", applicationIds: [row.applicationId], createdAt: new Date() }, { session });
        await auditDecision(audit, session, staff, "warnings.withdrawn", String(row.applicationId), { warningId: id, level: row.level, reason });
        return { id, applicationId: row.applicationId, level };
      });
    }
    if (method === "warnings.pause") {
      const staff = manager(actor), applicationId = text(params.applicationId, 120), note = text(params.reason, 1000);
      if (note.length < 10) throw new DomainError("INVALID_REQUEST", "Explain why in at least 10 characters. The intern will read it.");
      await inMentorScope(staff, applicationId);
      return transact(key, actor, { method, applicationId, note }, session => apply(applicationId, { action: "pause", source: "manual", note, reasons: [{ code: "manual" as any, label: "Paused by the internship team", detail: note }] }, staff, session));
    }
    if (method === "warnings.resume") {
      const staff = manager(actor), applicationId = text(params.applicationId, 120), note = text(params.note, 1000), clear = params.clear === true;
      if (note.length < 5) throw new DomainError("INVALID_REQUEST", "Add a short note on why the internship resumes.");
      await inMentorScope(staff, applicationId);
      return transact(key, actor, { method, applicationId, note, clear }, async session => {
        const row = await interns.findOne({ applicationId, status: "Paused" }, { session });
        if (!row) throw new DomainError("CONFLICT", "This internship isn't paused.");
        const stamp = at();
        if (clear) await warnings.updateMany({ applicationId, kind: "warning", status: "active" }, { $set: { status: "cleared", clearedAt: stamp, clearedBy: { id: staff.id, name: staff.name } } }, { session });
        await interns.updateOne({ _id: row._id, status: "Paused" }, { $set: { status: "Active", "standing.resumedAt": stamp }, $unset: { "standing.pausedAt": "", "standing.pausedReason": "", "standing.pausedBy": "", "standing.pauseRecommendedAt": "" }, $inc: { revision: 1 } }, { session });
        const level = await recount(applicationId, session);
        const resume: Row = { _id: newId("WRN"), applicationId, internId: row._id, kind: "resume", source: "manual", note, cleared: clear, reasons: [], issuedAt: stamp, day: istDate(stamp), issuedBy: { id: staff.id, name: staff.name }, status: "active" };
        await warnings.insertOne(resume, { session });
        await enqueue({ applicationId, status: "internship-resumed", warningId: resume._id }, session);
        await notifications.insertOne({ _id: newId("NTF"), recipientRole: "intern", applicationId, title: "Your internship has resumed", body: clear ? "Your earlier warnings were cleared. Welcome back." : "Your earlier warnings still stand. Performance shows what comes next, and when.", href: "/intern/portal/performance", createdOn: stamp }, { session });
        await events.insertOne({ _id: newId("EVT"), type: "warning.resumed", applicationIds: [applicationId], createdAt: new Date() }, { session });
        await auditDecision(audit, session, staff, "warnings.resumed", applicationId, { note, clear });
        return { applicationId, level, status: "Active" };
      });
    }
    if (method === "warnings.excuse") {
      // Leave: no lapses count up to and including `until`. An empty date ends the leave.
      const staff = manager(actor), applicationId = text(params.applicationId, 120), until = text(params.until, 10), reason = text(params.reason, 500);
      const today = istDate(now());
      if (until && (!validCivil(until) || until < today || until > addDays(today, 90))) throw new DomainError("INVALID_REQUEST", "Choose a date from today up to 90 days ahead.");
      if (until && reason.length < 3) throw new DomainError("INVALID_REQUEST", "Say why they're excused (for example sick leave or exams).");
      await inMentorScope(staff, applicationId);
      return transact(key, actor, { method, applicationId, until, reason }, async session => {
        const row = await interns.findOne({ applicationId, status: { $in: ["Active", "Paused"] } }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Leave applies to current internships only.");
        const stamp = at();
        await interns.updateOne({ _id: row._id }, until ? { $set: { "standing.excusedUntil": until, "standing.excusedReason": reason }, $inc: { revision: 1 } } : { $unset: { "standing.excusedUntil": "", "standing.excusedReason": "" }, $inc: { revision: 1 } }, { session });
        await warnings.insertOne({ _id: newId("WRN"), applicationId, internId: row._id, kind: "excuse", source: "manual", until: until || null, note: reason, reasons: [], issuedAt: stamp, day: istDate(stamp), issuedBy: { id: staff.id, name: staff.name }, status: "active" }, { session });
        await events.insertOne({ _id: newId("EVT"), type: "warning.excused", applicationIds: [applicationId], createdAt: new Date() }, { session });
        await auditDecision(audit, session, staff, until ? "warnings.excused" : "warnings.excuseEnded", applicationId, { until: until || null, reason });
        return { applicationId, excusedUntil: until || null };
      });
    }
    if (method === "warnings.mine") {
      const applicationId = intern(actor);
      const [policy, row, rows] = await Promise.all([readPolicy(), interns.findOne({ applicationId }), warnings.find({ applicationId }).sort({ issuedAt: -1 }).limit(30).toArray()]);
      const { standing, history } = shapeForIntern(row, rows);
      // Interns see the policy (and the daily update card) only once warnings are on; Preview is staff-only.
      return { policy: policy.mode === "on" ? policyForIntern(policy) : null, standing, warnings: history };
    }
    if (method === "warnings.acknowledge") {
      const applicationId = intern(actor), id = text(params.id, 120), response = text(params.response, 1000);
      return transact(key, actor, { method, id, response }, async session => {
        const row = await warnings.findOne({ _id: id, applicationId, kind: { $in: ["warning", "pause"] } }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Warning not found.");
        if (row.acknowledgedAt) return shapeRow(row, true);
        const stamp = at();
        await warnings.updateOne({ _id: id }, { $set: { acknowledgedAt: stamp, ...(response ? { response } : {}) } }, { session });
        if (response) await notifications.insertOne({ _id: newId("NTF"), recipientRole: "company", applicationId, title: `${actor!.name} replied to a warning`, body: response.slice(0, 200), href: `/intern/dashboard/interns?schedule=all&standing=${encodeURIComponent(applicationId)}`, createdOn: stamp }, { session });
        await events.insertOne({ _id: newId("EVT"), type: "warning.acknowledged", applicationIds: [applicationId], createdAt: new Date() }, { session });
        return shapeRow({ ...row, acknowledgedAt: stamp, response: response || row.response }, true);
      });
    }
    if (method === "worklog.submit") {
      const applicationId = intern(actor), summary = text(params.summary, 2000), link = text(params.link, 2000), taskId = text(params.taskId, 120);
      const hours = params.hours === undefined || params.hours === null || params.hours === "" ? null : Number(params.hours);
      if (summary.length < 15) throw new DomainError("INVALID_REQUEST", "Describe what you worked on today in at least 15 characters.");
      if (link && !validUrl(link)) throw new DomainError("INVALID_REQUEST", "Use an http or https link.");
      if (hours !== null && (!Number.isFinite(hours) || hours < 0.5 || hours > 16)) throw new DomainError("INVALID_REQUEST", "Hours must be between 0.5 and 16.");
      return transact(key, actor, { method, summary, link, taskId, hours }, async session => {
        const row = await interns.findOne({ applicationId }, { session, projection: { status: 1 } });
        if (row?.status === "Paused") throw new DomainError("CONFLICT", "Your internship is suspended. Contact support to discuss coming back.");
        if (row?.status !== "Active") throw new DomainError("CONFLICT", "Daily updates open once your internship starts.");
        const task = taskId ? await tasks.findOne({ _id: taskId, applicationId }, { session, projection: { title: 1 } }) : null;
        if (taskId && !task) throw new DomainError("FORBIDDEN", "Choose one of your own tasks.");
        const stamp = at(), day = istDate(stamp), logId = `WLG-${applicationId}-${day}`;
        const existing = await worklogs.findOne({ _id: logId }, { session });
        const fields = { summary, link, hours, taskId: task ? task._id : null, taskTitle: task ? String(task.title || "") : "", updatedAt: stamp };
        if (existing) await worklogs.updateOne({ _id: logId }, { $set: fields }, { session });
        else await worklogs.insertOne({ _id: logId, applicationId, day, createdAt: stamp, ...fields }, { session });
        await events.insertOne({ _id: newId("EVT"), type: "worklog.submitted", applicationIds: [applicationId], createdAt: new Date() }, { session });
        return shapeLog((await worklogs.findOne({ _id: logId }, { session }))!);
      });
    }
    if (method === "worklog.mine") {
      const applicationId = intern(actor);
      const rows = await worklogs.find({ applicationId }).sort({ day: -1 }).limit(14).toArray();
      const today = istDate(now());
      return { today, current: rows.find(row => row.day === today) ? shapeLog(rows.find(row => row.day === today)!) : null, recent: rows.map(shapeLog) };
    }
    // worklog.list
    const staff = company(actor), applicationId = text(params.applicationId, 120);
    if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
    if (!isAdmin(staff) && !can(staff, "interns.read")) throw new DomainError("FORBIDDEN", "Your role can't view intern updates.");
    await inMentorScope(staff, applicationId);
    const rows = await worklogs.find({ applicationId }).sort({ day: -1 }).limit(30).toArray();
    return { items: rows.map(shapeLog) };
  }

  /**
   * An intern's coming warnings and what would move them (forecast.ts). Null while warnings aren't On
   * (Preview is staff-only) and for anyone who isn't active.
   */
  async function outlookFor(row: Row, updatedToday = false): Promise<(StandingOutlook & { policy: ReturnType<typeof policyForIntern> }) | null> {
    const policy = await readPolicy();
    if (policy.mode !== "on" || row.status !== "Active") return null;
    const facts = (await loadFacts([row])).get(String(row.applicationId))!;
    return { policy: policyForIntern(policy), ...standingOutlook(facts, policy, now(), { lastRunDay: policy.lastRun?.day ?? null, endOn: typeof row.endOn === "string" ? row.endOn : null, updatedToday }) };
  }

  /** Checked just before a warning email goes out: what it says, or null to drop it. */
  async function deliveryCheck(applicationId: string, status: string, warningId: string, upcoming: { on: string; step: string } | null = null) {
    // The day before: worked out again, so it's dropped if they acted meanwhile or the day has come.
    if (status === "warning-upcoming") {
      const [row, policy] = await Promise.all([interns.findOne({ applicationId, status: "Active" }), readPolicy()]);
      if (!row || !upcoming || policy.mode !== "on" || !policy.headsUp) return null;
      const coming = headsUpOf(row, (await loadFacts([row])).get(applicationId)!, policy, now());
      if (!coming || coming.on !== upcoming.on || (coming.kind === "warning" ? String(coming.level) : coming.kind) !== upcoming.step) return null;
      return {
        level: coming.level ?? MAX_WARNINGS, label: "", reasons: coming.reasons.map(reason => `${reason.label}: ${reason.detail}`), nextStep: STEP_NAME[upcoming.step]!,
        note: "", cleared: false, supportEmail: policy.supportEmail, inactiveDays: policy.inactiveDays, on: coming.on, todo: coming.todo,
      };
    }
    if (!WARNING_EMAILS.includes(status as WarningEmailStatus) || !warningId) return null;
    const [row, internRow, policy] = await Promise.all([warnings.findOne({ _id: warningId, applicationId }), interns.findOne({ applicationId }, { projection: { status: 1 } }), readPolicy()]);
    if (!row || row.status !== "active") return null;
    if (status === "internship-paused" && internRow?.status !== "Paused") return null;
    if (status === "internship-resumed" && internRow?.status !== "Active") return null;
    if (status.startsWith("warning-") && internRow?.status !== "Active") return null;
    const level = Number(row.level) || 0;
    return {
      level, label: row.kind === "warning" ? levelName(level) : row.kind === "pause" ? "Internship suspended" : "Internship resumed",
      reasons: (row.reasons || []).map((reason: Lapse) => `${internWords(reason.label)}: ${reason.detail}`),
      nextStep: row.kind === "warning" ? NEXT_STEP[level] || "" : "",
      note: String(row.note || ""), cleared: row.cleared === true,
      supportEmail: policy.supportEmail, inactiveDays: policy.inactiveDays,
    };
  }

  return { initialize, supports: (method: string) => methods.has(method), execute, run, remind, deliveryCheck, readPolicy, outlookFor, shapeForIntern };
}
export type Warnings = ReturnType<typeof createWarnings>;
