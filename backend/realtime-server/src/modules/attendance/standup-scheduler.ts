import { addDays, weekdayOf, zonedTime } from "./attendance-calculator";

/**
 * The rules for standups the portal runs itself, free of Zoom and MongoDB so they can be tested on
 * their own: which times are free, and what the Zoom meeting looks like.
 *
 * Every one of these meetings is hosted by the company's one Zoom account, which can only run one
 * meeting at a time ("The host has another meeting in progress"). So no two may overlap, with a gap
 * between them: people can join 5 minutes early, and a room still open 10 minutes after its end is
 * closed (CLOSE_AFTER + JOIN_EARLY = GAP).
 *
 * Zoom ignores `jbh_time` on these meetings and lets people in at any hour, which would lock every
 * other team out. So the portal is the only way in (Zoom doesn't email the links) and gives a link
 * only from 5 minutes before; a room opened early anyway is closed once another team needs the account.
 */
export const STANDUP_LIMITS = { maxMinutes: 30, minDays: 3, minDaysSolo: 2, earliest: "08:00", latest: "21:00" } as const;
export const JOIN_EARLY_MINUTES = 5;
export const CLOSE_AFTER_MINUTES = 10;
export const GAP_MINUTES = JOIN_EARLY_MINUTES + CLOSE_AFTER_MINUTES;
/** Zoom caps how often one meeting can repeat (50 to 60 dates); longer internships are extended later. */
export const MAX_DATES = 50;
/** A standup is extended once this few dates are left, because extending gives everyone a new link. */
export const EXTEND_WITHIN_DATES = 10;
const STEP_MINUTES = 5;
const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
/** Zoom numbers weekdays from Sunday = 1. */
const ZOOM_DAY: Record<string, number> = { sun: 1, mon: 2, tue: 3, wed: 4, thu: 5, fri: 6, sat: 7 };

export type Slot = { days: string[]; startTime: string; durationMinutes: number };
export const minutesOf = (time: string) => { const [hours, minutes] = time.split(":").map(Number); return hours! * 60 + minutes!; };
const timeOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export const orderDays = (days: unknown) => (Array.isArray(days) ? WEEK.filter(day => days.includes(day)) : []);

/** Whether two meetings on the same account get in each other's way, including the gap between them. */
export function clashes(a: Slot, b: Slot) {
  if (!a.days.some(day => b.days.includes(day))) return false;
  const startA = minutesOf(a.startTime), startB = minutesOf(b.startTime);
  return startA < startB + b.durationMinutes + GAP_MINUTES && startB < startA + a.durationMinutes + GAP_MINUTES;
}

/** The first free time at or after `from`, then from the start of the day; null when the day is full. */
export function freeTime({ days, durationMinutes, from, taken }: { days: string[]; durationMinutes: number; from: string; taken: Slot[] }) {
  const first = minutesOf(STANDUP_LIMITS.earliest), last = minutesOf(STANDUP_LIMITS.latest) - durationMinutes;
  const wanted = Math.min(last, Math.max(first, minutesOf(from)));
  const free = (start: number) => !taken.some(slot => clashes({ days, durationMinutes, startTime: timeOf(start) }, slot));
  for (let start = wanted; start <= last; start += STEP_MINUTES) if (free(start)) return timeOf(start);
  for (let start = first; start < wanted; start += STEP_MINUTES) if (free(start)) return timeOf(start);
  return null;
}

/** A time for each of `count` standups, none in another's way. Null where the day is full. */
export function planTimes({ count, days, durationMinutes, from, taken }: { count: number; days: string[]; durationMinutes: number; from: string; taken: Slot[] }) {
  const used = [...taken];
  return Array.from({ length: count }, () => {
    const startTime = freeTime({ days, durationMinutes, from, taken: used });
    if (startTime) used.push({ days, durationMinutes, startTime });
    return startTime;
  });
}

/** What's wrong with a standup's days, time or length ("" when nothing is). The same rules for everyone. */
export function slotProblem({ days, startTime, durationMinutes }: Slot, memberCount: number) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) return "Choose a start time.";
  if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > STANDUP_LIMITS.maxMinutes) return `A standup lasts 5 to ${STANDUP_LIMITS.maxMinutes} minutes.`;
  const minimum = memberCount === 1 ? STANDUP_LIMITS.minDaysSolo : STANDUP_LIMITS.minDays;
  if (days.length < minimum) return `Choose at least ${minimum} days a week.`;
  const start = minutesOf(startTime);
  if (start < minutesOf(STANDUP_LIMITS.earliest) || start + durationMinutes > minutesOf(STANDUP_LIMITS.latest)) return `Standups must be between ${STANDUP_LIMITS.earliest} and ${STANDUP_LIMITS.latest} IST.`;
  return "";
}

/**
 * The first and last date of the Zoom meeting: from the next day it can be held, to the team's last
 * internship date, or as many dates as Zoom allows. Null when no date is left.
 */
export function standupDates({ slot, at, timezone, startOn, endOn }: { slot: Slot; at: Date; timezone: string; startOn: string; endOn: string | null }) {
  let first: string | null = null, last = "", count = 0;
  for (let date = startOn, looked = 0; looked < 400 && count < MAX_DATES && (!endOn || date <= endOn); date = addDays(date, 1), looked++) {
    if (!slot.days.includes(weekdayOf(date))) continue;
    if (zonedTime(date, slot.startTime, timezone) <= at.getTime()) continue;
    first ??= date; last = date; count++;
  }
  return first ? { first, last, count } : null;
}

/**
 * The Zoom meeting for a standup: weekly on its days, open without a host, with a personal link per
 * person. `start_time` is local to `timezone`; Zoom wants the end date in UTC.
 */
export function zoomMeeting({ title, slot, first, last, timezone }: { title: string; slot: Slot; first: string; last: string; timezone: string }) {
  return {
    topic: title, type: 8, start_time: `${first}T${slot.startTime}:00`, duration: slot.durationMinutes, timezone,
    recurrence: { type: 2, repeat_interval: 1, weekly_days: slot.days.map(day => ZOOM_DAY[day]).sort().join(","), end_date_time: new Date(zonedTime(last, "23:59", timezone)).toISOString().replace(/\.\d{3}Z$/, "Z") },
    settings: {
      join_before_host: true, jbh_time: JOIN_EARLY_MINUTES, waiting_room: false, meeting_authentication: false,
      approval_type: 0, registration_type: 3, auto_recording: "none", registrants_email_notification: false, registrants_confirmation_email: false,
    },
  };
}
