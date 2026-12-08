/**
 * Number and time formatting for dashboard pages. Numbers and dates follow the viewer's own locale;
 * exact times are always shown in India time (the program runs on IST) and say so.
 */
const IST = "Asia/Kolkata";
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

export const viewerLocale = () => (typeof navigator !== "undefined" && navigator.language) || "en-IN";

/** 1,234 or, from 10,000 up with `compact`, 12.3K. */
export function formatNumber(value, { compact = false, maximumFractionDigits = 0 } = {}) {
  const number = Number(value) || 0;
  const options = compact && Math.abs(number) >= 10_000 ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits };
  return new Intl.NumberFormat(viewerLocale(), options).format(number);
}

/** "12%" from 12 (a whole percentage). */
export const formatPercent = (value, digits = 0) => new Intl.NumberFormat(viewerLocale(), { style: "percent", maximumFractionDigits: digits }).format((Number(value) || 0) / 100);

/** "just now", "5 min ago", "3 hours ago", "yesterday", "4 days ago", else a short date. */
export function formatRelative(value, now = Date.now()) {
  const time = typeof value === "number" ? value : Date.parse(value || "");
  if (!Number.isFinite(time)) return "";
  const diff = time - now, abs = Math.abs(diff);
  if (abs < 45_000) return "just now";
  const rtf = new Intl.RelativeTimeFormat(viewerLocale(), { numeric: "auto", style: "short" });
  if (abs < HOUR) return rtf.format(Math.round(diff / MINUTE), "minute");
  if (abs < DAY) return rtf.format(Math.round(diff / HOUR), "hour");
  if (abs < 7 * DAY) return rtf.format(Math.round(diff / DAY), "day");
  return new Date(time).toLocaleDateString(viewerLocale(), { day: "numeric", month: "short", year: new Date(time).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric", timeZone: IST });
}

/** "Mon, 7 Dec 2026, 3:05 pm IST": the exact moment, for tooltips and screen readers. */
export function formatExact(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.toLocaleString(viewerLocale(), { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: IST })} IST`;
}

/** "Monday, 7 December 2026", today's date in India time. */
export const formatToday = (now = Date.now()) => new Date(now).toLocaleDateString(viewerLocale(), { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: IST });

/** "10 Dec" for a civil "YYYY-MM-DD" day. */
export const formatDay = (day) => (day ? new Date(`${day}T12:00:00+05:30`).toLocaleDateString(viewerLocale(), { day: "numeric", month: "short", timeZone: IST }) : "");
