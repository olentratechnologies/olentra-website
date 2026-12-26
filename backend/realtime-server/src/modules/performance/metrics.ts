import { isoWeek } from "../checkins/weeks";
import { summarizeAttendance } from "../attendance/attendance-calculator";
import { isProjectWork } from "../lifecycle/project-work";
import { OPEN_TASK_STATUSES, addDays, isWorkingDay, istDate, weekMonday } from "../warnings/policy";

/**
 * An intern's own numbers for the portal's Performance page, worked out from their records. Pure: the
 * service reads, this counts. Days and weeks are India time. Nothing here warns or suspends anyone
 * (that is modules/warnings); the score is only a summary the intern can check against its parts.
 * How each number is worked out, in words: docs/intern-performance.md.
 */

type Row = Record<string, any>;
export type PerformanceInput = {
  intern: { status: string; startOn?: string | null; endOn?: string | null; completedOn?: string | null; standing?: Row | null };
  tasks: Row[];
  /** Every version handed in. */
  submissions: Row[];
  worklogs: Row[];
  checkins: Row[];
  attendance: Row[];
  /** Every standing record: warnings, suspensions, returns and leave. */
  records: Row[];
  projects: Row[];
  /** Whether weekends are working days, and since when daily updates have been asked for (null: they aren't). */
  weekends: boolean;
  updatesSince: string | null;
  now: Date;
};

/** What each part of the score counts for. They add up to 100. */
export const SCORE_WEIGHTS = { delivery: 40, quality: 25, attendance: 20, consistency: 15 } as const;
export type ScorePart = keyof typeof SCORE_WEIGHTS;
/** Fewer results than this say too little, so the part is left out. */
export const MIN_RESULTS = 3;
/** With fewer parts than this there is no overall score yet. */
export const MIN_PARTS = 2;
/** Late work still counts for half. */
export const LATE_CREDIT = 0.5;
/** The most days and weeks the charts go back. */
export const MAX_DAYS = 371;

const dayOf = (value: unknown) => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : istDate(value)) : null);
const civil = (value: unknown) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
const weekOf = (day: string) => isoWeek(new Date(`${day}T12:00:00Z`));
const count = <T>(rows: T[], match: (row: T) => boolean) => rows.reduce((sum, row) => sum + (match(row) ? 1 : 0), 0);

/** The days nothing was expected of them: on leave, or suspended (up to the day they came back). */
export function daysOff({ intern, records, now }: Pick<PerformanceInput, "intern" | "records" | "now">) {
  const off = new Map<string, "leave" | "suspended">(), today = istDate(now);
  const fill = (from: string, to: string, kind: "leave" | "suspended") => { for (let day = from, n = 0; day <= to && n < 800; day = addDays(day, 1), n++) off.set(day, kind); };
  const inOrder = [...records].filter(row => dayOf(row.issuedAt)).sort((a, b) => String(a.issuedAt).localeCompare(String(b.issuedAt)));
  // Each leave record replaces the one before it; an empty date ends the leave that day.
  const leaves = inOrder.filter(row => row.kind === "excuse");
  leaves.forEach((row, index) => {
    if (!civil(row.until)) return;
    const next = leaves[index + 1], replaced = next ? addDays(dayOf(next.issuedAt)!, -1) : null;
    fill(dayOf(row.issuedAt)!, replaced && replaced < row.until ? replaced : row.until, "leave");
  });
  let since: string | null = null;
  for (const row of inOrder) {
    if (row.kind === "pause") since ??= dayOf(row.issuedAt);
    if (row.kind === "resume" && since) { fill(since, addDays(dayOf(row.issuedAt)!, -1), "suspended"); since = null; }
  }
  if (intern.status === "Paused") { since ??= dayOf(intern.standing?.pausedAt) ?? today; fill(since, today, "suspended"); }
  return off;
}

export function performanceOf(input: PerformanceInput) {
  const { intern, tasks, submissions, worklogs, checkins, projects, weekends, now } = input;
  const today = istDate(now), finished = intern.status === "Completed";
  const startOn = civil(intern.startOn), endOn = civil(intern.endOn), completedOn = dayOf(intern.completedOn);
  // The last day that counts: today, or the day the internship was completed.
  const lastDay = finished ? [completedOn ?? endOn ?? today, today].sort()[0]! : today;
  const off = daysOff(input);
  const earliest = [...submissions.map(row => dayOf(row.submittedOn)), ...worklogs.map(row => civil(row.day)), ...checkins.map(row => dayOf(row.submittedOn))].filter((day): day is string => Boolean(day)).sort()[0];
  const firstDay = [startOn ?? earliest ?? today, addDays(lastDay, 1 - MAX_DAYS)].sort().at(-1)!;
  const started = firstDay <= lastDay;

  // ---- Work handed in ----
  const versions = new Map<string, Row[]>();
  for (const row of submissions) { const key = String(row.taskId); versions.set(key, [...(versions.get(key) ?? []), row]); }
  for (const rows of versions.values()) rows.sort((a, b) => (Number(a.version) || 0) - (Number(b.version) || 0) || String(a.submittedOn).localeCompare(String(b.submittedOn)));
  /** They had at least one day after the due date to still hand it in. */
  const couldStill = (due: string) => { for (let day = addDays(due, 1), n = 0; day <= lastDay && n < 800; day = addDays(day, 1), n++) if (!off.has(day)) return true; return false; };
  const delivery = { onTime: 0, late: 0, missed: 0 };
  const quality = { firstTime: 0, afterChanges: 0 };
  for (const task of tasks) {
    const sent = versions.get(String(task._id)) ?? [], due = civil(task.dueOn), first = dayOf(sent[0]?.submittedOn) ?? (task.status === "Approved" ? dayOf(task.submittedOn) ?? dayOf(task.reviewedOn) ?? due : null);
    if (first) { if (due && first > due) delivery.late++; else delivery.onTime++; }
    else if (due && due < today && OPEN_TASK_STATUSES.includes(task.status) && couldStill(due)) delivery.missed++;
    // The first decision settles it. A version they replaced themselves was never decided on.
    const decided = sent.find(row => row.status === "Approved" || row.status === "Changes requested");
    if (decided) { if (decided.status === "Approved") quality.firstTime++; else quality.afterChanges++; }
  }
  const due = delivery.onTime + delivery.late + delivery.missed, reviewed = quality.firstTime + quality.afterChanges;
  const decisions = submissions.filter(row => ["Approved", "Changes requested"].includes(row.status) && dayOf(row.reviewedOn) && dayOf(row.submittedOn));
  const waits = decisions.map(row => Math.max(0, Date.parse(row.reviewedOn) - Date.parse(row.submittedOn)) / 3_600_000);

  // ---- Day by day ----
  const marks = new Map<string, { updates: number; handins: number; checkins: number; starts: number; hours: number | null }>();
  const mark = (day: string | null, add: Partial<Record<"updates" | "handins" | "checkins" | "starts" | "hours", number>>) => {
    if (!day) return;
    const row = marks.get(day) ?? { updates: 0, handins: 0, checkins: 0, starts: 0, hours: null };
    for (const [key, value] of Object.entries(add) as [keyof typeof row, number][]) row[key] = (row[key] ?? 0) + value;
    marks.set(day, row);
  };
  for (const row of worklogs) mark(civil(row.day), { updates: 1, ...(typeof row.hours === "number" ? { hours: row.hours } : {}) });
  for (const row of submissions) mark(dayOf(row.submittedOn), { handins: 1 });
  for (const row of checkins) mark(dayOf(row.submittedOn), { checkins: 1 });
  for (const row of tasks) mark(dayOf(row.startedOn), { starts: 1 });
  const days: { day: string; working: boolean; off: "leave" | "suspended" | null; updates: number; handins: number; checkins: number; starts: number; hours: number | null }[] = [];
  for (let day = firstDay; started && day <= lastDay; day = addDays(day, 1)) days.push({ day, working: isWorkingDay(day, weekends), off: off.get(day) ?? null, ...(marks.get(day) ?? { updates: 0, handins: 0, checkins: 0, starts: 0, hours: null }) });
  const active = (row: typeof days[number]) => row.updates + row.handins + row.checkins + row.starts > 0;
  // Days count once updates were asked for, and today only once something is recorded.
  const updatesFrom = input.updatesSince ? addDays(istDate(input.updatesSince), 1) : null;
  const expected = updatesFrom ? days.filter(row => row.working && !row.off && row.day >= updatesFrom && (row.day < today || finished || active(row))) : [];
  const worked = count(expected, active);
  // Working days in a row with something recorded. Weekends, leave and a day not over yet don't break it.
  let run = 0, longest = 0;
  for (const row of days) {
    if (active(row)) { if (row.working) longest = Math.max(longest, ++run); }
    else if (row.working && !row.off && (row.day < today || finished)) run = 0;
  }

  // ---- Week by week ----
  const attendance = summarizeAttendance(input.attendance.map(row => ({ status: String(row.effectiveStatus), required: row.required !== false })));
  const thisWeek = weekOf(today), byWeek = new Map<string, ReturnType<typeof emptyWeek>>();
  const emptyWeek = (monday: string) => ({ week: weekOf(monday), monday, approved: 0, handins: 0, updates: 0, hours: null as number | null, attended: 0, meetings: 0, mood: null as number | null, checkin: false, off: false });
  for (let monday = weekMonday(firstDay); started && monday <= lastDay; monday = addDays(monday, 7)) byWeek.set(weekOf(monday), emptyWeek(monday));
  const inWeek = (day: string | null) => (day ? byWeek.get(weekOf(day)) : undefined);
  for (const row of days) { const week = inWeek(row.day)!; week.handins += row.handins; week.updates += row.updates; if (row.hours !== null) week.hours = Math.round(((week.hours ?? 0) + row.hours) * 10) / 10; }
  for (const row of submissions) if (row.status === "Approved") { const week = inWeek(dayOf(row.reviewedOn)); if (week) week.approved++; }
  for (const row of input.attendance) {
    const week = row.required === false ? undefined : inWeek(civil(row.date)), status = String(row.effectiveStatus);
    if (!week || !["Present", "Late", "Partial", "Absent"].includes(status)) continue;
    week.meetings++; if (status === "Present" || status === "Late") week.attended++;
  }
  for (const row of checkins) { const week = byWeek.get(String(row.week)); if (week) { week.checkin = true; week.mood = Number.isInteger(row.mood) ? row.mood : null; } }
  for (const week of byWeek.values()) { const own = days.filter(row => weekOf(row.day) === week.week && row.working); week.off = own.length > 0 && own.every(row => row.off); }
  const weeks = [...byWeek.values()];
  // Whole weeks they were here for and could send one. This week only counts once it's sent.
  const checkinWeeks = weeks.filter(row => row.checkin || (!row.off && row.week !== thisWeek && row.monday >= firstDay && addDays(row.monday, 6) <= lastDay));
  const sentCheckins = count(checkinWeeks, row => row.checkin);

  // ---- The score ----
  const consistency = [expected.length >= MIN_RESULTS ? worked / expected.length : null, checkinWeeks.length ? sentCheckins / checkinWeeks.length : null].filter((value): value is number => value !== null);
  const values: Record<ScorePart, { value: number | null; results: number }> = {
    delivery: { value: due ? (delivery.onTime + delivery.late * LATE_CREDIT) / due : null, results: due },
    quality: { value: reviewed ? quality.firstTime / reviewed : null, results: reviewed },
    attendance: { value: attendance.percent === null ? null : attendance.percent / 100, results: attendance.counted },
    consistency: { value: consistency.length ? consistency.reduce((sum, value) => sum + value, 0) / consistency.length : null, results: expected.length + checkinWeeks.length },
  };
  const parts = (Object.keys(SCORE_WEIGHTS) as ScorePart[]).map(id => {
    const { value, results } = values[id], counted = value !== null && results >= MIN_RESULTS;
    return { id, weight: SCORE_WEIGHTS[id], score: counted ? Math.round(value * 100) : null, results, needed: MIN_RESULTS };
  });
  const known = parts.filter(part => part.score !== null), weight = known.reduce((sum, part) => sum + part.weight, 0);
  const score = known.length >= MIN_PARTS ? Math.round(known.reduce((sum, part) => sum + values[part.id].value! * 100 * part.weight, 0) / weight) : null;

  // ---- Where the work stands ----
  const work = (rows: Row[]) => ({ total: rows.length, approved: count(rows, row => row.status === "Approved"), inReview: count(rows, row => row.status === "Under review"), changes: count(rows, row => row.status === "Changes requested"), open: count(rows, row => OPEN_TASK_STATUSES.includes(row.status)), overdue: count(rows, row => OPEN_TASK_STATUSES.includes(row.status) && Boolean(civil(row.dueOn)) && row.dueOn < today) });
  const names = new Map(projects.map(row => [String(row._id), row]));
  const groups = new Map<string, Row[]>();
  for (const task of tasks) { const id = String(task.projectId || ""); if (names.has(id)) groups.set(id, [...(groups.get(id) ?? []), task]); }
  const taskTitle = new Map(tasks.map(row => [String(row._id), row]));

  return {
    today, status: intern.status, startOn, endOn, completedOn, from: started ? firstDay : null, to: started ? lastDay : null,
    score: { value: score, parts, minParts: MIN_PARTS },
    delivery: { ...delivery, due, percentOnTime: percent(delivery.onTime, due) },
    quality: { ...quality, reviewed, percentFirstTime: percent(quality.firstTime, reviewed) },
    attendance: { percent: attendance.percent, attended: attendance.attended, counted: attendance.counted, present: attendance.counts.Present, late: attendance.counts.Late, partial: attendance.counts.Partial, absent: attendance.counts.Absent, excused: attendance.counts.Excused },
    consistency: { daysWorked: worked, daysExpected: expected.length, checkinsSent: sentCheckins, checkinsExpected: checkinWeeks.length, streak: run, longestStreak: longest, updatesAsked: Boolean(updatesFrom) },
    reviews: { decided: decisions.length, averageHours: waits.length ? Math.round((waits.reduce((sum, value) => sum + value, 0) / waits.length) * 10) / 10 : null, changeRounds: count(submissions, row => row.status === "Changes requested"), handins: submissions.length },
    work: work(tasks),
    projects: [...groups].map(([id, rows]) => ({ id, name: String(names.get(id)!.name || "Project"), dueOn: civil(names.get(id)!.dueOn), completed: names.get(id)!.status === "Completed", ...work(rows) }))
      .sort((a, b) => Number(a.completed) - Number(b.completed) || (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999") || a.name.localeCompare(b.name)),
    days: days.map(row => ({ ...row, active: active(row) })),
    weeks: weeks.map(row => ({ ...row, attendancePercent: percent(row.attended, row.meetings) })),
    feedback: submissions.filter(row => String(row.feedback || "").trim() && ["Approved", "Changes requested"].includes(row.status)).sort((a, b) => String(b.reviewedOn).localeCompare(String(a.reviewedOn))).slice(0, 5).map(row => {
      const task = taskTitle.get(String(row.taskId)), feedback = String(row.feedback).trim();
      return { id: String(row._id), taskId: String(row.taskId), title: String(task?.title || "Task"), projectId: task && names.has(String(task.projectId)) ? String(task.projectId) : null, wholeProject: isProjectWork(task), decision: String(row.status), version: Number(row.version) || 1, reviewedOn: row.reviewedOn ?? null, feedback: feedback.length > 600 ? `${feedback.slice(0, 600).trimEnd()}…` : feedback };
    }),
  };
}
export type Performance = ReturnType<typeof performanceOf>;
