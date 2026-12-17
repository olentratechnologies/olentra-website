/**
 * The attendance rules, free of Zoom, MongoDB and the UI so they can be tested on their own.
 *
 * - Connections are merged into their union first, so reconnects add up and two devices at once
 *   are never counted twice.
 * - Only time inside the attendance window counts towards "credited" time. The window is the
 *   scheduled meeting, moved later if the host started late, and cut short if the meeting ended
 *   early (nobody is penalised for minutes that never happened).
 * - Present: credited time meets the policy and the first credited moment is within the grace
 *   period. Late: meets the policy but arrived after the grace period. Partial: connected but
 *   below the policy. Absent: no connection at all, and only once a sync has succeeded.
 *
 * All times are UTC milliseconds; local dates and times only appear at the edges (zonedTime,
 * localDate) and are shown in the series' time zone.
 */
export type AttendanceStatus = "Present" | "Late" | "Partial" | "Absent" | "Excused" | "Pending" | "Requires review" | "Cancelled";
/** Statuses an admin can set by hand. */
export const CORRECTABLE_STATUSES = ["Present", "Late", "Partial", "Absent", "Excused"] as const;
export type Interval = { start: number; end: number };
export type AttendancePolicy = { graceMinutes: number; minPercent: number; minMinutes: number; required: boolean };
export type AttendanceWindow = { start: number; end: number };
export type AttendanceMetrics = {
  firstJoinAt: string | null; lastLeaveAt: string | null; connectedSeconds: number; creditedSeconds: number;
  percent: number; lateSeconds: number; earlyLeaveSeconds: number; connections: number;
};

const MINUTE = 60_000;
const isoOf = (ms: number | undefined) => (ms === undefined || !Number.isFinite(ms) ? null : new Date(ms).toISOString());

/** The union of intervals: overlapping or touching intervals become one. Empty or broken ones are dropped. */
export function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = list.filter(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [];
  for (const item of sorted) {
    const last = merged.at(-1);
    if (last && item.start <= last.end) last.end = Math.max(last.end, item.end);
    else merged.push({ start: item.start, end: item.end });
  }
  return merged;
}

/**
 * The part of the meeting that counts. Starts at the scheduled time, or when the host actually
 * started if that was later; lasts the scheduled length, or until the meeting actually ended if
 * that was sooner. A meeting held entirely before its scheduled time uses its actual times.
 *
 * An open room (a standup the portal runs, with nobody hosting) is open on time every day, so it
 * can't start late because of a host: the team gets `openRoomGrace` minutes to gather, then the
 * clock runs, and time before the scheduled start never counts.
 */
export function attendanceWindow({ scheduledStart, durationMinutes, actualStart, actualEnd, openRoomGrace }: { scheduledStart: number; durationMinutes: number; actualStart?: number | null; actualEnd?: number | null; openRoomGrace?: number | null }): AttendanceWindow {
  const length = durationMinutes * MINUTE;
  const started = actualStart != null && Number.isFinite(actualStart) ? actualStart : null;
  const ended = actualEnd != null && Number.isFinite(actualEnd) ? actualEnd : null;
  const openRoom = openRoomGrace != null;
  if (!openRoom && started !== null && ended !== null && ended <= scheduledStart) return { start: started, end: Math.min(started + length, ended) };
  const opened = Math.max(scheduledStart, started ?? scheduledStart);
  const start = openRoom ? Math.min(opened, scheduledStart + openRoomGrace * MINUTE) : opened;
  let end = start + length;
  if (ended !== null && ended > start) end = Math.min(end, ended);
  return { start, end };
}

/** Metrics and the calculated status for one person in one meeting. */
export function calculateAttendance(intervals: Interval[], window: AttendanceWindow, policy: AttendancePolicy): AttendanceMetrics & { status: AttendanceStatus } {
  const valid = intervals.filter(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end >= item.start);
  const windowMs = Math.max(0, window.end - window.start);
  if (!valid.length) return { firstJoinAt: null, lastLeaveAt: null, connectedSeconds: 0, creditedSeconds: 0, percent: 0, lateSeconds: 0, earlyLeaveSeconds: 0, connections: 0, status: "Absent" };
  const merged = mergeIntervals(valid);
  const connected = merged.reduce((sum, item) => sum + item.end - item.start, 0);
  const inside = merged.map(item => ({ start: Math.max(item.start, window.start), end: Math.min(item.end, window.end) })).filter(item => item.end > item.start);
  const credited = inside.reduce((sum, item) => sum + item.end - item.start, 0);
  const ratio = windowMs > 0 ? credited / windowMs : 0;
  const late = inside.length ? Math.max(0, inside[0].start - window.start) : windowMs;
  const earlyLeave = inside.length ? Math.max(0, window.end - inside.at(-1)!.end) : 0;
  const meets = credited > 0 && ratio * 100 >= policy.minPercent && credited >= policy.minMinutes * MINUTE;
  return {
    firstJoinAt: isoOf(Math.min(...valid.map(item => item.start))),
    lastLeaveAt: isoOf(Math.max(...valid.map(item => item.end))),
    connectedSeconds: Math.round(connected / 1000),
    creditedSeconds: Math.round(credited / 1000),
    percent: Math.round(ratio * 1000) / 10,
    lateSeconds: Math.round(late / 1000),
    earlyLeaveSeconds: Math.round(earlyLeave / 1000),
    connections: valid.length,
    status: !meets ? "Partial" : late <= policy.graceMinutes * MINUTE ? "Present" : "Late",
  };
}

/**
 * What a record shows. An admin's correction always wins; a cancelled meeting counts for nobody;
 * nothing is final before a successful sync; and until automatic decisions are switched on (after
 * the identity check), finalized records stay Pending so no intern is marked by an unproven match.
 */
export function effectiveStatus({ override, cancelled, finalized, autoDecisions, calculated }: { override?: { status?: string } | null; cancelled: boolean; finalized: boolean; autoDecisions: boolean; calculated: AttendanceStatus | null }): AttendanceStatus {
  if (override?.status) return override.status as AttendanceStatus;
  if (cancelled) return "Cancelled";
  if (!finalized || !calculated) return "Pending";
  if (calculated === "Requires review") return "Requires review";
  return autoDecisions ? calculated : "Pending";
}

/**
 * Attendance % = (Present + Late) ÷ (Present + Late + Partial + Absent), over required meetings
 * only. Excused, cancelled, pending and records needing review are left out of the denominator.
 */
export function summarizeAttendance(rows: { status: string; required?: boolean }[]) {
  const counts = { Present: 0, Late: 0, Partial: 0, Absent: 0, Excused: 0, Pending: 0, "Requires review": 0, Cancelled: 0 } as Record<AttendanceStatus, number>;
  let required = 0;
  for (const row of rows) {
    if (row.required === false) continue;
    required++;
    if (row.status in counts) counts[row.status as AttendanceStatus]++;
  }
  const attended = counts.Present + counts.Late, counted = attended + counts.Partial + counts.Absent;
  return { required, counts, counted, attended, percent: counted ? Math.round((attended / counted) * 1000) / 10 : null };
}
export const ATTENDANCE_PERCENT_RULE = "Attendance % = (Present + Late) ÷ (Present + Late + Partial + Absent), counting required meetings with a final result. Excused absences, cancelled meetings and results still pending are not counted.";

// ---- Time zones ----
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string) {
  if (!formatters.has(timeZone)) formatters.set(timeZone, new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  return formatters.get(timeZone)!;
}
function zoneParts(at: number, timeZone: string) {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(new Date(at)).map(part => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
}
const offsetAt = (at: number, timeZone: string) => {
  const p = zoneParts(at, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
};
/** The UTC instant of a local date ("2026-12-01") and time ("10:00") in a time zone. */
export function zonedTime(date: string, time: string, timeZone: string) {
  const [year, month, day] = date.split("-").map(Number), [hour, minute] = time.split(":").map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offsetAt(guess, timeZone);
  return guess - offsetAt(first, timeZone);
}
/** The local calendar date ("YYYY-MM-DD") of an instant in a time zone. */
export function localDate(at: number | Date | string, timeZone: string) {
  const ms = at instanceof Date ? at.getTime() : typeof at === "string" ? Date.parse(at) : at;
  const p = zoneParts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const weekdayOf = (date: string) => { const [y, m, d] = date.split("-").map(Number); return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]; };
export const addDays = (date: string, days: number) => { const [y, m, d] = date.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10); };
/** Whether a day falls inside an intern's internship dates (no dates known: every day). */
export const coversDate = (person: { startOn?: string | null; endOn?: string | null }, date: string) => (!person.startOn || date >= person.startOn) && (!person.endOn || date <= person.endOn);
export const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
