/** A saved deadline as epoch milliseconds, or null when none (or an unreadable value) is set. */
export function deadlineTime(value) {
  if (typeof value !== "string" || !value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

export function isDeadlinePassed(value, now = Date.now()) {
  const time = deadlineTime(value);
  return time !== null && time <= now;
}

/**
 * Whether the public application window is open: the program is switched on and its
 * deadline, if any, hasn't passed. `window` is what /intern/public/window (or the
 * dashboard's settings) returns. A role also needs its own switch on to take applications.
 */
export function isApplicationWindowOpen(window, now = Date.now()) {
  if (!window?.programEnabled) return false;
  // Each track has its own window: applications are open while any track is.
  if (Array.isArray(window.roles)) return window.roles.some((role) => publicRolePhase(role, true, now) === "open");
  return !isDeadlinePassed(window.applicationDeadline, now);
}

/**
 * One track from /intern/public/window's `roles` list (phase, opensAt, closesAt), re-checked
 * against the clock: "off", "upcoming", "open" or "closed".
 */
export function publicRolePhase(entry, programEnabled, now = Date.now()) {
  if (!programEnabled || !entry || entry.phase === "off") return "off";
  const opens = deadlineTime(entry.opensAt), closes = deadlineTime(entry.closesAt);
  if (opens !== null && opens > now) return "upcoming";
  if (closes !== null && closes <= now) return "closed";
  return "open";
}

/** When the public window next changes by itself (a track opening or closing), as epoch ms; null if never. */
export function nextApplicationWindowChange(window, now = Date.now()) {
  const times = Array.isArray(window?.roles)
    ? window.roles.flatMap((role) => [deadlineTime(role.opensAt), deadlineTime(role.closesAt)])
    : [deadlineTime(window?.applicationDeadline)];
  const future = times.filter((time) => time !== null && time > now);
  return future.length ? Math.min(...future) : null;
}

/** Whole days, hours, minutes and seconds left until `time` (all zero once it has passed). */
export function timeRemaining(time, now = Date.now()) {
  const total = Math.max(0, time - now);
  const seconds = Math.floor(total / 1000);
  return {
    total,
    days: Math.floor(seconds / 86400),
    hours: Math.floor((seconds % 86400) / 3600),
    minutes: Math.floor((seconds % 3600) / 60),
    seconds: seconds % 60,
  };
}

/** "Sat, 28 Nov 2026 · 11:59 PM GMT+5:30" in the viewer's own time zone. */
export function formatDeadline(time, locale) {
  const date = new Date(time);
  const day = date.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const clock = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return `${day} · ${clock}`;
}

/** The value for an <input type="datetime-local"> showing `iso` in local time. */
export function toLocalInputValue(iso) {
  const time = deadlineTime(iso);
  if (time === null) return "";
  const date = new Date(time);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** An ISO timestamp from a datetime-local value (read as local time), or null when blank/invalid. */
export function fromLocalInputValue(value) {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** After applications close, the team reviews them; results go out within this many days. */
export const REVIEW_DAYS = 3;

/** When results are due after the deadline at `time`. */
export function resultsBy(time, days = REVIEW_DAYS) {
  return time + days * 86_400_000;
}

/** "Mon, 30 Nov 2026" in the viewer's own time zone. */
export function formatDay(time, locale) {
  return new Date(time).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

/** Most an application window can be extended by in one go (matches the server). */
export const EXTENSION_LIMITS = { hours: 720, days: 60 };
const EXTENSION_UNIT_MS = { hours: 3_600_000, days: 86_400_000 };

/**
 * Previews an extension the way the server applies it: an open window gets
 * the time added to its deadline; a closed one (deadline passed, or the
 * program switched off) reopens, counted from now.
 */
export function previewExtension(currentDeadline, amount, unit, now = Date.now(), programEnabled = true) {
  const current = deadlineTime(currentDeadline);
  if (!(unit in EXTENSION_UNIT_MS)) return { error: "Extend by hours or days." };
  const count = Number(amount);
  if (!Number.isInteger(count) || count < 1 || count > EXTENSION_LIMITS[unit]) return { error: `Extend by 1 to ${EXTENSION_LIMITS[unit]} ${unit}.` };
  if (programEnabled && current === null) return { error: "Applications are open with no end date, so there’s nothing to extend. Set a deadline above instead." };
  const reopened = !programEnabled || current <= now;
  const deadline = (reopened ? now : current) + count * EXTENSION_UNIT_MS[unit];
  return { deadline, reopened, error: "" };
}

/** "2 days", "1 hour". */
export function extensionLabel({ amount, unit }) {
  const count = Number(amount);
  return `${count} ${count === 1 ? String(unit).replace(/s$/, "") : unit}`;
}
