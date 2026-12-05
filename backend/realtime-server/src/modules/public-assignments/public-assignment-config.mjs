// A public assignment: a take-home task emailed to applicants of chosen roles as soon as they
// apply, opened from a personal link (no sign-in) and handed in on the website. Shared with the
// dashboard and the applicant page, so keep it dependency-free apart from the Day-1 config it builds on.
import { AssessmentConfigError, DEFAULT_CHECKLIST, DEFAULT_CRITERIA, normalizeAssessmentConfig } from "../assessments/assessment-config.mjs";

export const PUBLIC_ASSIGNMENT_LIMITS = { title: 160, brief: 20_000, minHours: 1, maxHours: 336, minStartDays: 1, maxStartDays: 30, minReminderHours: 1, maxReminderHours: 72, assignments: 20, roles: 12 };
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
  reminder: { enabled: true, hoursBefore: 4 },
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
  return { title, brief, programIds, autoSend, timer, acceptLate: input.acceptLate !== false, allowChanges: input.allowChanges !== false, reminder, sampleVideo: normalizeSampleVideo(input.sampleVideo), ...config };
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
