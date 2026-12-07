// A public assignment: a take-home task emailed to applicants of chosen roles as soon as they
// apply, opened from a personal link (no sign-in) and handed in on the website. Shared with the
// dashboard and the applicant page, so keep it dependency-free apart from the Day-1 config it builds on.
import { AssessmentConfigError, DEFAULT_CHECKLIST, DEFAULT_CRITERIA, normalizeAssessmentConfig } from "../assessments/assessment-config.mjs";

export const PUBLIC_ASSIGNMENT_LIMITS = { title: 160, brief: 20_000, minHours: 1, maxHours: 336, minStartDays: 1, maxStartDays: 30, minReminderHours: 1, maxReminderHours: 72, minSecondChanceHours: 1, maxSecondChanceHours: 168, assignments: 20, roles: 12 };
export const TIMER_MODES = [
  { id: "sent", label: "When the email is sent", hint: "The deadline is the time it was sent plus the time limit." },
  { id: "start", label: "When they press Start", hint: "They read the instructions, then start the clock themselves (within a number of days)." },
];
export const EXTEND_HOURS = [12, 24, 48];
export const PUBLIC_ASSIGNMENT_DECISIONS = ["Qualified", "Not qualified", "On hold"];
/** Statuses, in the order the dashboard shows them. */
export const PUBLIC_ASSIGNMENT_STATUSES = ["Not opened", "Opened", "Started", "Submitted", "Submitted late", "Missed", "Reviewed"];
/** Application statuses that close the assignment link. */
export const CLOSED_APPLICATION_STATUSES = ["Withdrawn", "Declined", "Rejected"];

/** What applicants hand in by default: the repository and the live site, plus an optional video. */
export const DEFAULT_PUBLIC_DELIVERABLES = Object.freeze([
  { id: "repoUrl", label: "GitHub repository", type: "github", required: true, hint: "A public repository with a README covering setup, environment variables and deployment." },
  { id: "liveUrl", label: "Live deployment", type: "website", required: true, hint: "The working site, including the contact form." },
  { id: "videoUrl", label: "Video walkthrough", type: "video", required: false, hint: "Optional: 5–10 minutes. Make sure anyone with the link can view it." },
]);

export const PUBLIC_ASSIGNMENT_DEFAULTS = Object.freeze({
  timer: { mode: "sent", hours: 24, startWithinDays: 3 },
  acceptLate: true,
  allowChanges: true,
  reminder: { enabled: true, hoursBefore: 4, ladder: true },
  secondChance: { enabled: true, hours: 24 },
});

export class PublicAssignmentConfigError extends Error {}
const plain = (value) => (typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim() : "");
const whole = (value, min, max, label) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new PublicAssignmentConfigError(`Set ${label} from ${min} to ${max}.`);
  return number;
};

/**
 * Cleans and checks an assignment's setup: its text, which roles get it, the time limit and how
 * the timer starts, late and change rules, the reminder, and what to hand in, score and self-check.
 */
export function normalizePublicAssignmentSetup(input = {}) {
  const title = plain(input.title).replace(/\s+/g, " ");
  if (!title || title.length > PUBLIC_ASSIGNMENT_LIMITS.title) throw new PublicAssignmentConfigError(`Enter a title of up to ${PUBLIC_ASSIGNMENT_LIMITS.title} characters.`);
  const brief = plain(input.brief);
  if (!brief || brief.length > PUBLIC_ASSIGNMENT_LIMITS.brief) throw new PublicAssignmentConfigError(`Write the brief (up to ${PUBLIC_ASSIGNMENT_LIMITS.brief.toLocaleString("en-US")} characters).`);
  const programIds = [...new Set((Array.isArray(input.programIds) ? input.programIds : []).map((id) => plain(id)).filter((id) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)))];
  if (programIds.length > PUBLIC_ASSIGNMENT_LIMITS.roles) throw new PublicAssignmentConfigError(`Choose at most ${PUBLIC_ASSIGNMENT_LIMITS.roles} roles.`);
  const autoSend = input.autoSend === true;
  if (autoSend && !programIds.length) throw new PublicAssignmentConfigError("Choose at least one role to send it to automatically.");

  const timerIn = input.timer && typeof input.timer === "object" ? input.timer : {};
  const mode = timerIn.mode === "start" ? "start" : timerIn.mode === "sent" || timerIn.mode === undefined ? "sent" : null;
  if (!mode) throw new PublicAssignmentConfigError("Choose when the time limit starts.");
  const timer = {
    mode,
    hours: whole(timerIn.hours ?? PUBLIC_ASSIGNMENT_DEFAULTS.timer.hours, PUBLIC_ASSIGNMENT_LIMITS.minHours, PUBLIC_ASSIGNMENT_LIMITS.maxHours, "the time limit (hours)"),
    startWithinDays: whole(timerIn.startWithinDays ?? PUBLIC_ASSIGNMENT_DEFAULTS.timer.startWithinDays, PUBLIC_ASSIGNMENT_LIMITS.minStartDays, PUBLIC_ASSIGNMENT_LIMITS.maxStartDays, "the days they have to start"),
  };
  const reminderIn = input.reminder && typeof input.reminder === "object" ? input.reminder : {};
  const reminder = {
    enabled: reminderIn.enabled !== false,
    hoursBefore: whole(reminderIn.hoursBefore ?? PUBLIC_ASSIGNMENT_DEFAULTS.reminder.hoursBefore, PUBLIC_ASSIGNMENT_LIMITS.minReminderHours, PUBLIC_ASSIGNMENT_LIMITS.maxReminderHours, "the reminder (hours before the deadline)"),
    ladder: reminderIn.ladder !== false,
  };
  const secondChanceIn = input.secondChance && typeof input.secondChance === "object" ? input.secondChance : {};
  const secondChance = {
    enabled: secondChanceIn.enabled !== false,
    hours: whole(secondChanceIn.hours ?? PUBLIC_ASSIGNMENT_DEFAULTS.secondChance.hours, PUBLIC_ASSIGNMENT_LIMITS.minSecondChanceHours, PUBLIC_ASSIGNMENT_LIMITS.maxSecondChanceHours, "the second chance (hours)"),
  };
  if (reminder.enabled && reminder.hoursBefore >= timer.hours) throw new PublicAssignmentConfigError("Send the reminder fewer hours before the deadline than the time limit itself.");

  let config;
  try {
    config = normalizeAssessmentConfig({
      deliverables: Array.isArray(input.deliverables) ? input.deliverables : DEFAULT_PUBLIC_DELIVERABLES,
      criteria: Array.isArray(input.criteria) ? input.criteria : DEFAULT_CRITERIA,
      checklist: Array.isArray(input.checklist) ? input.checklist : DEFAULT_CHECKLIST,
    });
  } catch (error) {
    if (error instanceof AssessmentConfigError) throw new PublicAssignmentConfigError(error.message);
    throw error;
  }
  return { title, brief, programIds, autoSend, timer, acceptLate: input.acceptLate !== false, allowChanges: input.allowChanges !== false, reminder, secondChance, sampleVideo: normalizeSampleVideo(input.sampleVideo), ...config };
}

/**
 * An optional sample video shown above the brief: a video file on the website (a path under
 * /videos/) or an https link (YouTube, Loom, Vimeo, Google Drive, or a direct video file).
 */
export function normalizeSampleVideo(value) {
  const input = value && typeof value === "object" ? value : {};
  const url = plain(input.url);
  if (!url) return null;
  const caption = plain(input.caption).replace(/\s+/g, " ");
  if (caption.length > 200) throw new PublicAssignmentConfigError("Keep the sample video caption to 200 characters.");
  if (url.length > 500) throw new PublicAssignmentConfigError("The sample video link is too long.");
  if (url.startsWith("/")) {
    if (!/^\/videos\/[A-Za-z0-9._/-]+\.(mp4|webm)$/i.test(url) || url.includes("..")) throw new PublicAssignmentConfigError("A sample video on the website must be a path like /videos/intern/sample.mp4.");
    return { url, caption };
  }
  let parsed;
  try { parsed = new URL(url); } catch { throw new PublicAssignmentConfigError("Enter a valid sample video link."); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new PublicAssignmentConfigError("The sample video link must start with https:// and have no username or password.");
  return { url: parsed.toString(), caption };
}

const time = (value) => {
  const parsed = Date.parse(typeof value === "string" ? value : value instanceof Date ? value.toISOString() : "");
  return Number.isFinite(parsed) ? parsed : null;
};

/** Where one applicant's assignment stands, for staff lists. */
export function publicAssignmentStatus(row, now = Date.now()) {
  if (row?.review?.decision) return "Reviewed";
  if (row?.submission?.submittedAt) return row.submission.late ? "Submitted late" : "Submitted";
  const due = time(row?.dueAt), startBy = time(row?.startBy);
  if (due !== null && due <= now) return "Missed";
  if (due === null && startBy !== null && startBy <= now) return "Missed";
  if (row?.startedAt) return "Started";
  return row?.openedAt ? "Opened" : "Not opened";
}

/**
 * What the applicant can do on the page right now.
 * - closed: the application was withdrawn or rejected
 * - reviewed: the team has reviewed it (read-only)
 * - not-started: "Start" mode, waiting for them to start (before `startBy`)
 * - start-expired: "Start" mode, never started in time
 * - open: before the deadline
 * - late: deadline passed, late hand-ins accepted (marked late)
 * - ended: deadline passed, no late hand-ins
 */
export function applicantPhase(row, applicationStatus, now = Date.now()) {
  if (CLOSED_APPLICATION_STATUSES.includes(String(applicationStatus || ""))) return "closed";
  if (row?.review?.decision) return "reviewed";
  const due = time(row?.dueAt);
  if (due === null) {
    const startBy = time(row?.startBy);
    return startBy !== null && startBy <= now ? "start-expired" : "not-started";
  }
  if (due > now) return "open";
  return row?.acceptLate ? "late" : "ended";
}

/**
 * Whether the applicant may hand in (or change their hand-in) now. Before the deadline: a first
 * hand-in, or changes when allowed. After it, with late hand-ins accepted: a first (late) hand-in,
 * and changes to a hand-in that was already late; an on-time hand-in stays as it was.
 */
export function canHandIn(row, phase) {
  const submitted = Boolean(row?.submission?.submittedAt);
  if (phase === "open") return !submitted || row?.allowChanges !== false;
  if (phase === "late") return !submitted || (row?.allowChanges !== false && Boolean(row?.submission?.late));
  return false;
}

/** "24 hours", "48 hours", "3 days", "4 days and 12 hours". */
export function hoursLabel(hours) {
  const total = Math.max(0, Math.round(Number(hours) || 0));
  if (total <= 48) return `${total} ${total === 1 ? "hour" : "hours"}`;
  const days = Math.floor(total / 24), rest = total % 24;
  return `${days} ${days === 1 ? "day" : "days"}${rest ? ` and ${rest} ${rest === 1 ? "hour" : "hours"}` : ""}`;
}

const HOUR = 3_600_000;
/** The least time between two automatic reminders (manual ones count too). */
export const REMINDER_GAP_MS = 2 * HOUR;
/** Each automatic reminder and the email it sends. `final` is the "hours before the deadline" one. */
export const REMINDER_STAGE_STATUS = Object.freeze({
  notOpened: "public-assignment-not-opened",
  halfway: "public-assignment-halfway",
  final: "public-assignment-reminder",
  lastHour: "public-assignment-last-hour",
  startNudge: "public-assignment-start-nudge",
  startLastDay: "public-assignment-start-nudge",
});

/**
 * The automatic reminders an applicant's assignment has, and when each is due:
 * - while the timer runs: not opened yet (a quarter of the way in, at least 2 hours after it was sent),
 *   halfway, the chosen hours before the deadline, and 1 hour before (for time limits of 8 hours or more)
 * - "Start" mode before they start: halfway through the time they have to start, and a day before it closes
 * With extra reminders switched off, only the "hours before the deadline" one.
 */
export function reminderSchedule(row) {
  const reminder = row?.reminder || PUBLIC_ASSIGNMENT_DEFAULTS.reminder;
  const ladder = reminder.ladder !== false;
  const due = time(row?.dueAt), stages = [];
  if (due !== null) {
    // After a second chance, its reminders count from when it was given.
    const chance = time(row?.secondChanceAt), began = [chance, time(row?.startedAt)].filter((value) => value !== null && value < due);
    const start = began.length ? Math.max(...began) : time(row?.sentAt) ?? due - Number(row?.timer?.hours || 24) * HOUR;
    const total = due - start;
    const final = reminder.enabled !== false ? due - Number(reminder.hoursBefore || 4) * HOUR : due;
    // "Not opened" and "halfway" only make sense before the "hours before" reminder (on short time limits they'd come after it).
    if (ladder && !row?.openedAt) stages.push({ stage: "notOpened", at: start + Math.max(total / 4, 2 * HOUR) });
    if (ladder) stages.push({ stage: "halfway", at: start + total / 2 });
    if (stages.length) stages.splice(0, stages.length, ...stages.filter((item) => item.at < final));
    if (reminder.enabled !== false) stages.push({ stage: "final", at: final });
    if (ladder && total >= 8 * HOUR) stages.push({ stage: "lastHour", at: due - HOUR });
    // The "hours before" reminder is kept even if the deadline was moved closer than that; the others fall inside the time limit.
    return stages.filter((item) => item.at < due && (item.stage === "final" || item.at > start)).sort((a, b) => a.at - b.at);
  }
  const startBy = time(row?.startBy), chance = time(row?.secondChanceAt), sent = chance !== null && startBy !== null && chance < startBy ? chance : time(row?.sentAt);
  if (!ladder || startBy === null || sent === null) return [];
  const nudge = sent + (startBy - sent) / 2;
  stages.push({ stage: "startNudge", at: nudge });
  if (startBy - 24 * HOUR >= nudge + REMINDER_GAP_MS) stages.push({ stage: "startLastDay", at: startBy - 24 * HOUR });
  return stages.filter((item) => item.at > sent && item.at < startBy);
}

/** The deadline a reminder belongs to: the hand-in deadline, or the start-by date before they start. */
export const reminderDeadline = (row) => (row?.dueAt ? String(row.dueAt) : String(row?.startBy || ""));

/**
 * Whether a reminder was already sent (or passed over). Most go once per assignment; the last two
 * before the deadline go again if the deadline is extended.
 */
export function reminderSent(row, stage) {
  if (stage === "final") return Boolean(row?.reminderSentAt);
  const value = row?.remindersSent?.[stage];
  if (stage === "lastHour" || stage === "startLastDay") return typeof value === "string" && value.endsWith(reminderDeadline(row));
  return Boolean(value);
}

/**
 * The one automatic reminder to send now, if any, for an assignment with nothing handed in. When
 * several are overdue (say, after a pause), only the latest goes and the earlier ones are passed
 * over, and so is any that comes before one already sent. Nothing goes within 2 hours of the last reminder.
 * Returns { stage, status, skipped: [earlier stages to mark as passed over] } or null.
 */
export function reminderStageDue(row, now = Date.now()) {
  if (row?.submission?.submittedAt || row?.review) return null;
  const phase = applicantPhase(row, "", now);
  if (phase !== "open" && phase !== "not-started") return null;
  // A reminder that comes before one already sent is passed over: it would arrive out of order.
  const schedule = reminderSchedule(row);
  let after = -1;
  schedule.forEach((item, index) => { if (reminderSent(row, item.stage)) after = index; });
  const due = schedule.slice(after + 1).filter((item) => item.at <= now);
  if (!due.length) return null;
  const last = Math.max(time(row?.lastAutoReminderAt) ?? 0, time(row?.lastManualReminderAt) ?? 0, time(row?.reminderSentAt) ?? 0);
  if (now - last < REMINDER_GAP_MS) return null;
  const pick = due[due.length - 1];
  return { stage: pick.stage, status: REMINDER_STAGE_STATUS[pick.stage], skipped: due.slice(0, -1).map((item) => item.stage) };
}

/** A missed deadline older than this gets no second chance (so old assignments aren't reopened in bulk). */
export const SECOND_CHANCE_WINDOW_MS = 48 * HOUR;

/**
 * The automatic second chance: once per assignment, when the deadline (or, in "Start" mode, the
 * time to start) passes with nothing handed in, it moves on by the chosen hours, counted from now.
 * Returns { field, before, next, hours } or null.
 */
export function secondChanceDue(row, applicationStatus, now = Date.now()) {
  const settings = row?.secondChance || PUBLIC_ASSIGNMENT_DEFAULTS.secondChance;
  if (settings.enabled === false || row?.secondChanceAt || row?.submission?.submittedAt || row?.review) return null;
  const phase = applicantPhase(row, applicationStatus, now);
  if (phase !== "late" && phase !== "ended" && phase !== "start-expired") return null;
  const field = row?.dueAt ? "dueAt" : "startBy";
  const before = time(row?.[field]);
  if (before === null || before > now || now - before > SECOND_CHANCE_WINDOW_MS) return null;
  const hours = Number(settings.hours || PUBLIC_ASSIGNMENT_DEFAULTS.secondChance.hours);
  return { field, before: new Date(before).toISOString(), next: new Date(now + hours * HOUR).toISOString(), hours };
}
