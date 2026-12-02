/**
 * Intern activity is counted per calendar day in India Standard Time (UTC+5:30 all year, no
 * daylight saving), because the company and its interns work in IST.
 */
export const IST_OFFSET_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** The IST calendar day ("2026-12-02") a moment falls on. */
export function istDay(at: number | Date): string {
  const ms = typeof at === "number" ? at : at.getTime();
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Whether a value is a real calendar day written as YYYY-MM-DD. */
export function isDayKey(value: unknown): value is string {
  if (typeof value !== "string" || !DAY_KEY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** The instant (UTC milliseconds) an IST day starts. */
export function istDayStart(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`) - IST_OFFSET_MS;
}

/** The day `days` after (or before, when negative) an IST day. */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (0 when they are the same day). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS);
}

/** Every day from `from` to `to`, both included. */
export function dayRange(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Splits the span [from, to) at IST midnights, so time online lands on the day it happened. */
export function splitByIstDay(from: number, to: number): { day: string; ms: number }[] {
  const parts: { day: string; ms: number }[] = [];
  let start = from;
  while (start < to) {
    const day = istDay(start);
    const end = Math.min(to, istDayStart(addDays(day, 1)));
    parts.push({ day, ms: end - start });
    start = end;
  }
  return parts;
}
