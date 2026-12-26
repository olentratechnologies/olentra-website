import { isoWeek } from "../checkins/weeks";
import {
  LEVEL_LABELS, MAX_WARNINGS, OPEN_TASK_STATUSES, RULE_IDS, RULE_LABELS, RUN_HOUR_IST,
  addDays, evaluateIntern, isWorkingDay, istDate, istDayStart, istHour, weekMonday,
  type Evaluation, type InternFacts, type Lapse, type RuleId, type TaskFact, type WarningPolicy,
} from "./policy";

/**
 * What the daily check will do to an intern, and when, if nothing changes. It asks `evaluateIntern`
 * the same question the real check asks, once per coming check day, and carries each answer forward
 * the way a real warning would. So the dates an intern sees and the warnings they get can't disagree
 * (tests/unit/standing-forecast.test.ts runs both side by side). Pure: nothing is stored or sent.
 */

/** Check days looked at: eight working weeks. */
export const HORIZON_CHECKS = 40;

export type ForecastStep = {
  kind: "warning" | "pause" | "recommend";
  /** 1 to 3 for a warning, null for the last step. */
  level: number | null;
  label: string;
  /** The IST date and instant of the check that would do it. */
  on: string;
  at: string;
  rules: RuleId[];
  reasons: Lapse[];
};
export type Forecast = {
  state: Evaluation["state"];
  /** While recovering from a warning, on leave or before the start: the first day a lapse can count again. */
  countsFrom: string | null;
  nextCheckAt: string;
  openTasks: number;
  steps: ForecastStep[];
  /** The date of the last step (suspended, or the team decides). Null when it isn't reached in time. */
  endsOn: string | null;
  /** The last day looked at: the internship's end, or the horizon. */
  until: string;
};
export type RuleOutlook = {
  code: RuleId;
  label: string;
  /** lapsed: the next check counts it. upcoming: it counts from `on` if nothing changes. clear: nothing in sight. */
  state: "lapsed" | "upcoming" | "clear";
  on: string | null;
  tasks: { id: string; title: string; projectId: string; dueOn?: string | null }[];
  /** Stand-ups missed since the last warning, and how many count as a lapse. */
  missed?: number;
  limit?: number;
  /** Weekly check-ins: whether this week's is sent. */
  sent?: boolean;
  /** Last week's check-in is missing, and can't be sent any more. */
  tooLate?: boolean;
};
export type ActionId = "update" | "checkin" | "start" | "submit" | "all";
export type ActionPreview = {
  id: ActionId;
  task: { id: string; title: string; projectId: string } | null;
  steps: ForecastStep[];
  endsOn: string | null;
  /** The first step comes later, or not at all. */
  helps: boolean;
  /** What would still lead to the first step. */
  remaining: RuleId[];
};
export type StandingOutlook = { forecast: Forecast; rules: RuleOutlook[]; actions: ActionPreview[] };

/** The instants of the coming checks: 10:00 IST on working days, today's too while it hasn't run. */
export function* checkTimes(now: Date, policy: Pick<WarningPolicy, "weekends">, lastRunDay?: string | null): Generator<Date> {
  const today = istDate(now);
  const start = (day: string) => new Date(Date.parse(istDayStart(day)) + RUN_HOUR_IST * 3_600_000);
  if (isWorkingDay(today, policy.weekends) && lastRunDay !== today) yield istHour(now) >= RUN_HOUR_IST ? now : start(today);
  for (let day = addDays(today, 1); ; day = addDays(day, 1)) if (isWorkingDay(day, policy.weekends)) yield start(day);
}

/** Every step that would follow if the intern did nothing from now on. */
export function forecastStanding(start: InternFacts, policy: WarningPolicy, now: Date, { lastRunDay = null, endOn = null }: { lastRunDay?: string | null; endOn?: string | null } = {}): Forecast {
  const today = evaluateIntern(start, policy, now), facts: InternFacts = { ...start, warnedWeeks: [...start.warnedWeeks] };
  // The check goes on for an intern who is still active after their last day, so only a coming end stops the forecast.
  const last = endOn && endOn >= istDate(now) ? endOn : null;
  const steps: ForecastStep[] = [];
  let nextCheckAt = "", endsOn: string | null = null, until = istDate(now), checks = 0;
  for (const at of checkTimes(now, policy, lastRunDay)) {
    const on = istDate(at);
    nextCheckAt ||= at.toISOString();
    if (last && on > last) { until = last; break; }
    if (checks++ >= HORIZON_CHECKS) break;
    until = on;
    const found = evaluateIntern(facts, policy, at);
    if (found.state !== "due") continue;
    const level = found.action === "warning" ? found.nextLevel : null, stamp = at.toISOString();
    steps.push({ kind: found.action, level, label: level ? LEVEL_LABELS[level]! : found.action === "pause" ? "Suspended" : "The team decides", on, at: stamp, rules: found.reasons.map(reason => reason.code), reasons: found.reasons });
    if (!level) { endsOn = on; break; }
    facts.level = Math.min(level, MAX_WARNINGS);
    facts.lastWarningAt = stamp;
    for (const reason of found.reasons) if (reason.code === "checkins" && reason.week) facts.warnedWeeks.push(reason.week);
  }
  return { state: today.state, countsFrom: today.checkableOn ?? (today.state === "not-started" ? start.startOn ?? null : null), nextCheckAt, openTasks: today.openTasks, steps, endsOn, until };
}

/** What an intern can still do about each reason, in their words. */
function whatToDo(reasons: Lapse[], now: Date, { supportEmail, inactiveDays }: WarningPolicy): string[] {
  const names = (reason: Lapse) => { const tasks = reason.tasks ?? []; return tasks.slice(0, 2).map(task => `“${task.title}”`).join(" and ") + (tasks.length > 2 ? ` and ${tasks.length - 2} more` : ""); };
  const say: Record<RuleId, (reason: Lapse) => string> = {
    notStarted: reason => `Start ${names(reason)} in your portal.`,
    // With one day allowed, yesterday's work is already too old at the check: only work that morning counts.
    noActivity: () => inactiveDays > 1 ? "Post today's update, start a task or hand in work." : `Post an update or hand in work on the morning of the check, before ${RUN_HOUR_IST}:00 AM India time.`,
    overdue: reason => `Hand in ${names(reason)}.`,
    changesPending: reason => `Make the changes your mentor asked for on ${names(reason)}, then hand it in again.`,
    checkins: reason => reason.week === isoWeek(now) ? "Send this week's check-in by Sunday." : `Last week's check-in can't be sent any more. If something kept you from it, write to ${supportEmail} today.`,
    meetings: () => `Missed stand-ups can't be undone. If something kept you from them, write to ${supportEmail} today.`,
  };
  return reasons.map(reason => say[reason.code](reason));
}

export type HeadsUp = { on: string; at: string; kind: ForecastStep["kind"]; level: number | null; reasons: Lapse[]; todo: string[] };
/** The step the very next check would take, on a later day, for an intern who can still act today. */
export function headsUpFor(facts: InternFacts, policy: WarningPolicy, now: Date, options: { lastRunDay?: string | null; endOn?: string | null } = {}): HeadsUp | null {
  if (facts.excusedUntil && facts.excusedUntil >= istDate(now)) return null;
  const { steps, nextCheckAt } = forecastStanding(facts, policy, now, options), step = steps[0];
  if (!step || step.at !== nextCheckAt || step.on <= istDate(now)) return null;
  return { on: step.on, at: step.at, kind: step.kind, level: step.level, reasons: step.reasons, todo: whatToDo(step.reasons, now, policy) };
}

const only = (policy: WarningPolicy, code: RuleId): WarningPolicy => ({ ...policy, rules: Object.fromEntries(RULE_IDS.map(id => [id, id === code])) as Record<RuleId, boolean> });
const dueDate = (task: TaskFact) => (typeof task.dueOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(task.dueOn) ? task.dueOn : null);
const brief = (task: { id: string; title: string; projectId: string }) => ({ id: task.id, title: task.title, projectId: task.projectId });

type Options = { lastRunDay?: string | null; endOn?: string | null };

/** Each rule on its own: whether it has lapsed, or when it would. */
export function outlookByRule(facts: InternFacts, policy: WarningPolicy, now: Date, options: Options = {}): RuleOutlook[] {
  const today = istDate(now);
  return RULE_IDS.filter(code => policy.rules[code]).map(code => {
    const alone = only(policy, code), current = evaluateIntern(facts, alone, now), first = forecastStanding(facts, alone, now, options).steps[0];
    const reason = current.state === "due" ? current.reasons[0] : first?.reasons[0];
    const row: RuleOutlook = { code, label: RULE_LABELS[code], state: current.state === "due" ? "lapsed" : first ? "upcoming" : "clear", on: first?.on ?? null, tasks: reason?.tasks ?? [] };
    if (code === "meetings") {
      const since = current.anchor ? istDate(current.anchor) : "";
      row.missed = new Set(facts.absences.filter(date => date > since && date <= today)).size;
      row.limit = policy.missedMeetings;
    }
    if (code === "checkins") {
      row.sent = facts.checkinWeeks.includes(isoWeek(now));
      row.tooLate = reason?.week === isoWeek(new Date(`${addDays(weekMonday(today), -7)}T12:00:00Z`));
    }
    return row;
  });
}

/** The same facts after the intern did something now. */
const worked = (facts: InternFacts, now: Date): InternFacts => ({ ...facts, lastActivityAt: now.toISOString() });
function submitted(facts: InternFacts, taskId: string, now: Date): InternFacts {
  const task = facts.tasks.find(row => row.id === taskId)!, stamp = now.toISOString(), due = dueDate(task);
  return worked({ ...facts, tasks: facts.tasks.map(row => row.id === taskId ? { ...row, status: "Under review" }
    // The next task of the project becomes theirs to start now.
    : due && !task.wholeProject && row.projectId === task.projectId && dueDate(row) && dueDate(row)! > due ? { ...row, availableFrom: stamp } : row) }, now);
}
const started = (facts: InternFacts, taskId: string, now: Date): InternFacts => worked({ ...facts, tasks: facts.tasks.map(row => row.id === taskId ? { ...row, status: "In progress" } : row) }, now);
const checkedIn = (facts: InternFacts, now: Date): InternFacts => worked({ ...facts, checkinWeeks: [...new Set([...facts.checkinWeeks, isoWeek(now)])] }, now);

/** What each thing the intern can do today would change. `updatedToday`: today's update is posted already. */
export function previewActions(facts: InternFacts, policy: WarningPolicy, now: Date, { updatedToday = false, ...options }: Options & { updatedToday?: boolean } = {}): ActionPreview[] {
  const base = forecastStanding(facts, policy, now, options), open = facts.tasks.filter(task => OPEN_TASK_STATUSES.includes(task.status));
  if (!open.length && !policy.rules.checkins) return [];
  const byDue = (a: TaskFact, b: TaskFact) => (dueDate(a) ?? "9999").localeCompare(dueDate(b) ?? "9999") || a.title.localeCompare(b.title);
  // Changes asked for come first, then whatever is due soonest.
  const next = [...open].sort((a, b) => Number(b.status === "Changes requested") - Number(a.status === "Changes requested") || byDue(a, b))[0];
  const waits = (task: TaskFact) => dueDate(task) && open.some(other => other.id !== task.id && !other.wholeProject && other.projectId === task.projectId && dueDate(other) && dueDate(other)! < dueDate(task)!);
  const toStart = open.filter(task => task.status === "Todo" && !task.wholeProject && !waits(task)).sort(byDue)[0];
  const choices: { id: ActionId; task: TaskFact | null; facts: InternFacts }[] = [];
  if (open.length && !updatedToday) choices.push({ id: "update", task: null, facts: worked(facts, now) });
  if (toStart) choices.push({ id: "start", task: toStart, facts: started(facts, toStart.id, now) });
  if (next) choices.push({ id: "submit", task: next, facts: submitted(facts, next.id, now) });
  if (policy.rules.checkins && !facts.checkinWeeks.includes(isoWeek(now))) choices.push({ id: "checkin", task: null, facts: checkedIn(facts, now) });
  if (choices.length > 1) {
    let all = worked(facts, now);
    if (toStart && toStart.id !== next?.id) all = started(all, toStart.id, now);
    if (next) all = submitted(all, next.id, now);
    if (choices.some(choice => choice.id === "checkin")) all = checkedIn(all, now);
    choices.push({ id: "all", task: null, facts: all });
  }
  return choices.map(({ id, task, facts: after }) => {
    const result = forecastStanding(after, policy, now, options), before = base.steps[0]?.on, first = result.steps[0];
    return { id, task: task ? brief(task) : null, steps: result.steps, endsOn: result.endsOn, helps: Boolean(before && (!first || first.on > before)), remaining: first?.rules ?? [] };
  });
}

export function standingOutlook(facts: InternFacts, policy: WarningPolicy, now: Date, options: Options & { updatedToday?: boolean } = {}): StandingOutlook {
  return { forecast: forecastStanding(facts, policy, now, options), rules: outlookByRule(facts, policy, now, options), actions: previewActions(facts, policy, now, options) };
}
