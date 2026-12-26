import { DomainError } from "../../shared/errors";
import { isoWeek } from "../checkins/weeks";

/**
 * The intern work-standards policy: what counts as a lapse, and the warning ladder
 * (first warning → second warning → final warning → internship paused).
 * Everything here is pure, so the daily run, the dashboard preview and the tests agree.
 * Dates are India time (IST, UTC+5:30), like the rest of the programme.
 */
export type WarningMode = "off" | "preview" | "on";
export const RULE_IDS = ["notStarted", "noActivity", "overdue", "changesPending", "checkins", "meetings"] as const;
export type RuleId = typeof RULE_IDS[number];
export type WarningPolicy = {
  /** off: nothing happens. preview: staff see who would be warned; nothing is sent. on: warnings go out. */
  mode: WarningMode;
  /** Working days without work before a lapse counts, and the time an intern gets to recover after each warning. */
  inactiveDays: number;
  /** Count Saturdays and Sundays as working days. */
  weekends: boolean;
  /** Calendar days after a task's due date before it counts as overdue. */
  overdueGraceDays: number;
  /** Required stand-up meetings missed (marked Absent) since the last warning that count as a lapse. */
  missedMeetings: number;
  /** After the final warning, the next lapse pauses the internship. Off: staff are asked to decide. */
  autoPause: boolean;
  /** Email interns the working day before a warning or a pause, while they can still act. */
  headsUp: boolean;
  rules: Record<RuleId, boolean>;
  supportEmail: string;
  /** When the policy was last switched on. Lapses before it never count. */
  enforcedSince: string | null;
};

export const RUN_HOUR_IST = 10;
/** The day-before heads-up goes out between these hours (IST), late enough that today's work counts. */
export const HEADS_UP_HOURS_IST = [16, 21] as const;
export const MAX_WARNINGS = 3;
export const SUPPORT_EMAIL = "intern.support@olentratechnologies.com";
export const DEFAULT_POLICY: WarningPolicy = {
  mode: "off", inactiveDays: 2, weekends: false, overdueGraceDays: 1, missedMeetings: 2, autoPause: true, headsUp: true,
  rules: { notStarted: true, noActivity: true, overdue: true, changesPending: true, checkins: true, meetings: true },
  supportEmail: SUPPORT_EMAIL, enforcedSince: null,
};
export const LEVEL_LABELS: Record<number, string> = { 1: "First warning", 2: "Second warning", 3: "Final warning" };
export const RULE_LABELS: Record<RuleId | "manual", string> = {
  notStarted: "Task not started",
  noActivity: "No work reported",
  overdue: "Task overdue",
  changesPending: "Requested changes not made",
  checkins: "Weekly check-in missed",
  meetings: "Stand-up meetings missed",
  manual: "Warning from the internship team",
};
/** The task states that still wait for the intern. */
export const OPEN_TASK_STATUSES = ["Todo", "In progress", "Changes requested"];

const MODES: WarningMode[] = ["off", "preview", "on"];
const int = (value: unknown, fallback: number, min: number, max: number) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 200;

/** The stored policy with every field filled in (older or missing rows get the defaults). */
export function normalizePolicy(row: Record<string, any> | null | undefined): WarningPolicy {
  const rules = { ...DEFAULT_POLICY.rules };
  for (const id of RULE_IDS) if (typeof row?.rules?.[id] === "boolean") rules[id] = row.rules[id];
  const email = typeof row?.supportEmail === "string" ? row.supportEmail.trim() : "";
  return {
    mode: MODES.includes(row?.mode) ? row!.mode : DEFAULT_POLICY.mode,
    inactiveDays: int(row?.inactiveDays, DEFAULT_POLICY.inactiveDays, 1, 10),
    weekends: row?.weekends === true,
    overdueGraceDays: int(row?.overdueGraceDays, DEFAULT_POLICY.overdueGraceDays, 0, 7),
    missedMeetings: int(row?.missedMeetings, DEFAULT_POLICY.missedMeetings, 1, 10),
    autoPause: row?.autoPause !== false,
    headsUp: row?.headsUp !== false,
    rules,
    supportEmail: email && validEmail(email) ? email : SUPPORT_EMAIL,
    enforcedSince: typeof row?.enforcedSince === "string" ? row.enforcedSince : null,
  };
}

/** A staff edit to the policy: refuses anything out of range instead of quietly changing it. */
export function validatePolicyInput(input: Record<string, any>, current: WarningPolicy): Omit<WarningPolicy, "enforcedSince"> {
  const fail = (message: string): never => { throw new DomainError("INVALID_REQUEST", message); };
  const mode = input.mode ?? current.mode;
  if (!MODES.includes(mode)) fail("Choose Off, Preview or On.");
  const ranged = (name: string, label: string, min: number, max: number) => {
    const value = input[name] ?? (current as any)[name];
    if (!Number.isInteger(value) || value < min || value > max) fail(`${label} must be a whole number from ${min} to ${max}.`);
    return value as number;
  };
  const rules = { ...current.rules };
  if (input.rules !== undefined) {
    if (!input.rules || typeof input.rules !== "object") fail("Choose which rules apply.");
    for (const [id, on] of Object.entries(input.rules)) {
      if (!(RULE_IDS as readonly string[]).includes(id) || typeof on !== "boolean") fail("Choose which rules apply.");
      rules[id as RuleId] = on as boolean;
    }
  }
  if (mode !== "off" && !RULE_IDS.some(id => rules[id])) fail("Turn on at least one rule, or switch warnings off.");
  const supportEmail = typeof input.supportEmail === "string" ? input.supportEmail.trim() : current.supportEmail;
  if (!validEmail(supportEmail)) fail("Enter the support email interns should write to.");
  for (const name of ["weekends", "autoPause", "headsUp"]) if (input[name] !== undefined && typeof input[name] !== "boolean") fail("Choose on or off.");
  return {
    mode,
    inactiveDays: ranged("inactiveDays", "Days without work", 1, 10),
    weekends: input.weekends ?? current.weekends,
    overdueGraceDays: ranged("overdueGraceDays", "Days after a due date", 0, 7),
    missedMeetings: ranged("missedMeetings", "Missed meetings", 1, 10),
    autoPause: input.autoPause ?? current.autoPause,
    headsUp: input.headsUp ?? current.headsUp,
    rules,
    supportEmail,
  };
}

// ---- India-time calendar ----------------------------------------------------------------
const IST_MS = 330 * 60_000, DAY_MS = 86_400_000;
const ms = (value: string | Date | null | undefined) => value == null ? NaN : value instanceof Date ? value.getTime() : Date.parse(value);
/** The IST calendar date (YYYY-MM-DD) of an instant. */
export const istDate = (value: string | Date) => new Date(ms(value) + IST_MS).toISOString().slice(0, 10);
export const istHour = (value: Date) => new Date(value.getTime() + IST_MS).getUTCHours();
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const isWorkingDay = (date: string, weekends: boolean) => weekends || ![0, 6].includes(weekday(date));
/** The instant an IST calendar day starts. */
export const istDayStart = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - IST_MS).toISOString();
/** The Monday that starts the ISO week holding `date`. */
export const weekMonday = (date: string) => addDays(date, -((weekday(date) + 6) % 7));

/**
 * Working days that have begun since `from`: the IST dates after `from`'s date, up to and including `now`'s.
 * Assigned on Monday, a task has had 1 working day on Tuesday and 2 on Wednesday.
 */
export function workingDaysSince(from: string | Date | null | undefined, now: Date, weekends: boolean) {
  if (!Number.isFinite(ms(from))) return Infinity;
  const end = istDate(now);
  let day = istDate(from as string | Date), count = 0;
  for (let guard = 0; day < end && guard < 800; guard++) {
    day = addDays(day, 1);
    if (isWorkingDay(day, weekends)) count++;
  }
  return count;
}
/** The first IST date on which `workingDaysSince(from)` reaches `days`. */
export function dateAfterWorkingDays(from: string | Date, days: number, weekends: boolean) {
  let day = istDate(from), count = 0;
  for (let guard = 0; count < days && guard < 800; guard++) {
    day = addDays(day, 1);
    if (isWorkingDay(day, weekends)) count++;
  }
  return day;
}
/** The next daily check (10:00 IST on a working day) after `now`. */
export function nextRunAt(now: Date, weekends: boolean, lastRunDay?: string | null) {
  let day = istDate(now);
  const doneToday = lastRunDay === day || istHour(now) >= RUN_HOUR_IST + 1;
  if (doneToday || !isWorkingDay(day, weekends)) day = addDays(day, 1);
  while (!isWorkingDay(day, weekends)) day = addDays(day, 1);
  return new Date(Date.parse(`${day}T${String(RUN_HOUR_IST).padStart(2, "0")}:00:00Z`) - IST_MS).toISOString();
}

// ---- Evaluation -------------------------------------------------------------------------
export type TaskFact = {
  id: string; title: string; projectId: string; status: string; createdOn: string; dueOn?: string | null; changesRequestedOn?: string | null;
  /** When the intern could start it: its creation, or the latest hand-in of an earlier-due task in the same project. */
  availableFrom?: string | null;
  /** The whole project, handed in once at the end: there is nothing to start, so it never counts as "not started". */
  wholeProject?: boolean;
};
export type InternFacts = {
  applicationId: string;
  /** The internship's first day (civil date), from the accepted offer. */
  startOn?: string | null;
  level: number;
  lastWarningAt?: string | null;
  resumedAt?: string | null;
  pauseRecommendedAt?: string | null;
  /** Leave: no lapses count up to and including this civil date. */
  excusedUntil?: string | null;
  tasks: TaskFact[];
  /** Latest of: a task started, work submitted, a daily update, a weekly check-in. */
  lastActivityAt: string | null;
  checkinWeeks: string[];
  /** Weeks a missed check-in was already warned about. */
  warnedWeeks: string[];
  /** Civil dates of required meetings marked Absent. */
  absences: string[];
};
export type Lapse = { code: RuleId; label: string; detail: string; tasks?: { id: string; title: string; projectId: string; dueOn?: string | null }[]; week?: string; dates?: string[]; since?: string | null };
export type Evaluation = {
  state: "due" | "clear" | "cooldown" | "excused" | "not-started";
  reasons: Lapse[];
  /** What a lapse now leads to. */
  action: "warning" | "pause" | "recommend";
  nextLevel: number;
  /** The instant lapses are counted from (the latest warning, resume, leave or policy start). */
  anchor: string | null;
  /** The IST date the next lapse can count, while recovering from a warning. */
  checkableOn: string | null;
  openTasks: number;
};

const display = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const quoted = (tasks: { title: string }[]) => tasks.slice(0, 3).map(task => `“${task.title}”`).join(", ") + (tasks.length > 3 ? ` and ${tasks.length - 3} more` : "");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Whether an intern has a lapse now, why, and what it leads to. */
export function evaluateIntern(facts: InternFacts, policy: WarningPolicy, now: Date): Evaluation {
  const today = istDate(now), N = policy.inactiveDays, wd = (from: string | null | undefined) => workingDaysSince(from, now, policy.weekends);
  const open = facts.tasks.filter(task => OPEN_TASK_STATUSES.includes(task.status));
  const level = Math.max(0, Math.min(MAX_WARNINGS, facts.level || 0));
  const action: Evaluation["action"] = level < MAX_WARNINGS ? "warning" : policy.autoPause ? "pause" : "recommend";
  const base = { action, nextLevel: Math.min(level + 1, MAX_WARNINGS + 1), openTasks: open.length };
  if (facts.startOn && facts.startOn > today) return { ...base, state: "not-started", reasons: [], anchor: null, checkableOn: null };
  if (facts.excusedUntil && facts.excusedUntil >= today) return { ...base, state: "excused", reasons: [], anchor: null, checkableOn: addDays(facts.excusedUntil, 1) };
  const candidates = [
    facts.startOn ? istDayStart(facts.startOn) : null,
    policy.enforcedSince, facts.lastWarningAt, facts.resumedAt, facts.pauseRecommendedAt,
    facts.excusedUntil ? istDayStart(addDays(facts.excusedUntil, 1)) : null,
  ].filter((value): value is string => Number.isFinite(ms(value)));
  const anchor = candidates.length ? candidates.reduce((a, b) => (ms(a) >= ms(b) ? a : b)) : null;
  if (anchor && wd(anchor) < N) return { ...base, state: "cooldown", reasons: [], anchor, checkableOn: dateAfterWorkingDays(anchor, N, policy.weekends) };
  const later = (value: string | null | undefined) => (!anchor ? value : !value || ms(value) < ms(anchor) ? anchor : value);
  const reasons: Lapse[] = [];
  const pick = (task: TaskFact) => ({ id: task.id, title: task.title, projectId: task.projectId, dueOn: task.dueOn ?? null });

  if (policy.rules.notStarted) {
    // Interns work through a project in order: a task waits while an earlier-due one in the same project
    // is still open, and its clock starts when the one before it was handed in.
    const validDue = (task: TaskFact) => typeof task.dueOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(task.dueOn);
    const waiting = (task: TaskFact) => validDue(task) && open.some(other => other.id !== task.id && !other.wholeProject && other.projectId === task.projectId && validDue(other) && other.dueOn! < task.dueOn!);
    const stale = open.filter(task => task.status === "Todo" && !task.wholeProject && !waiting(task) && wd(later(task.availableFrom && ms(task.availableFrom) > ms(task.createdOn) ? task.availableFrom : task.createdOn)) >= N);
    if (stale.length) reasons.push({ code: "notStarted", label: RULE_LABELS.notStarted, detail: `${quoted(stale)} ${stale.length === 1 ? "was" : "were"} assigned more than ${plural(N, "working day")} ago and ${stale.length === 1 ? "hasn't" : "haven't"} been started.`, tasks: stale.map(pick) });
  }
  // The no-work clock starts when they last worked, or when work first waited for them, whichever is later.
  const waitingSince = open.map(task => task.createdOn).filter(value => Number.isFinite(ms(value))).sort()[0] ?? null;
  if (policy.rules.noActivity && open.length && wd(later(facts.lastActivityAt && (!waitingSince || ms(facts.lastActivityAt) > ms(waitingSince)) ? facts.lastActivityAt : waitingSince)) >= N) {
    const since = facts.lastActivityAt ? istDate(facts.lastActivityAt) : null;
    reasons.push({ code: "noActivity", label: RULE_LABELS.noActivity, detail: `No task started, work submitted, daily update or check-in ${since ? `since ${display(since)}` : "yet"}, while ${plural(open.length, "task")} ${open.length === 1 ? "waits" : "wait"} for you.`, since: facts.lastActivityAt });
  }
  if (policy.rules.overdue) {
    // A whole project can be opened after its due date (an intern who joins late): its days start when it was given.
    const from = (task: TaskFact) => { const given = task.wholeProject && task.createdOn ? istDate(task.createdOn) : ""; return given > task.dueOn! ? given : task.dueOn!; };
    const late = open.filter(task => typeof task.dueOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(task.dueOn) && addDays(from(task), policy.overdueGraceDays) < today);
    if (late.length) reasons.push({ code: "overdue", label: RULE_LABELS.overdue, detail: late.length === 1 ? `“${late[0]!.title}” was due on ${display(late[0]!.dueOn!)} and hasn't been submitted.` : `${quoted(late)} are past their due dates and haven't been submitted.`, tasks: late.map(pick) });
  }
  if (policy.rules.changesPending) {
    const waiting = open.filter(task => task.status === "Changes requested" && wd(later(task.changesRequestedOn || task.createdOn)) >= N);
    if (waiting.length) reasons.push({ code: "changesPending", label: RULE_LABELS.changesPending, detail: `Changes were requested on ${quoted(waiting)} more than ${plural(N, "working day")} ago and ${waiting.length === 1 ? "it hasn't" : "they haven't"} been resubmitted.`, tasks: waiting.map(pick) });
  }
  if (policy.rules.checkins) {
    // Last week's check-in, for interns who were interning that whole week while the policy was on.
    const monday = addDays(weekMonday(today), -7), week = isoWeek(new Date(`${monday}T12:00:00Z`));
    const interning = !facts.startOn || facts.startOn <= monday;
    const enforced = !policy.enforcedSince || istDate(policy.enforcedSince) <= monday;
    const onLeave = Boolean(facts.excusedUntil && facts.excusedUntil >= monday);
    if (interning && enforced && !onLeave && !facts.checkinWeeks.includes(week) && !facts.warnedWeeks.includes(week)) {
      reasons.push({ code: "checkins", label: RULE_LABELS.checkins, detail: `No weekly check-in for the week of ${display(monday)}.`, week });
    }
  }
  if (policy.rules.meetings) {
    const since = anchor ? istDate(anchor) : "";
    const missed = [...new Set(facts.absences)].filter(date => date > since && date <= today).sort();
    if (missed.length >= policy.missedMeetings) reasons.push({ code: "meetings", label: RULE_LABELS.meetings, detail: `Absent from ${plural(missed.length, "required stand-up meeting")}${anchor ? ` since ${display(since)}` : ""} (${missed.map(display).join(", ")}).`, dates: missed });
  }
  return { ...base, state: reasons.length ? "due" : "clear", reasons, anchor, checkableOn: null };
}
