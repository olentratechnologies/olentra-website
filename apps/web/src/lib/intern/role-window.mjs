// One internship track's application window, as the careers pages and the dashboard see it.
// Mirrors backend/realtime-server/src/modules/programs/window.ts: the server sends each role's
// window (its own opening time and deadline, or the program's), and the page works out the phase
// from the clock so a track opens or closes on time without reloading.
import { deadlineTime } from "./application-deadline.mjs";

/**
 * - off: the track or the whole program is switched off (or the role isn't published)
 * - upcoming: switched on, opening time still ahead
 * - open: taking applications
 * - closed: deadline passed
 */
export function roleWindow(program, settings, now = Date.now()) {
  const w = program?.window;
  // An older server sends no per-track window: every track follows the program deadline.
  const mode = w?.mode === "custom" ? "custom" : "inherit";
  const opensAt = w ? w.opensAt ?? null : null;
  const closesAt = w ? w.closesAt ?? null : settings?.applicationDeadline ?? null;
  const extension = w ? w.extension ?? null : settings?.deadlineExtension && settings.deadlineExtension.deadline === closesAt ? settings.deadlineExtension : null;
  const opens = deadlineTime(opensAt), closes = deadlineTime(closesAt);
  let phase;
  if (!settings?.programEnabled || program?.enabled !== true || program?.status === "draft" || program?.status === "archived") phase = "off";
  else if (opens !== null && opens > now) phase = "upcoming";
  else if (closes !== null && closes <= now) phase = "closed";
  else phase = "open";
  return { mode, phase, opensAt, closesAt, extension, nextChangeAt: phase === "upcoming" ? opens : phase === "open" ? closes : null };
}

export const isRoleWindowOpen = (program, settings, now = Date.now()) => roleWindow(program, settings, now).phase === "open";

/** The earliest moment any of these tracks opens or closes by itself (epoch ms), or null. */
export function nextRoleWindowChange(programs, settings, now = Date.now()) {
  const times = (programs || []).map((program) => roleWindow(program, settings, now).nextChangeAt).filter((time) => time !== null);
  return times.length ? Math.min(...times) : null;
}

/** The soonest deadline among the open tracks (epoch ms), for the page's single countdown; null when none. */
export function soonestOpenDeadline(programs, settings, now = Date.now()) {
  const times = (programs || []).map((program) => roleWindow(program, settings, now)).filter((w) => w.phase === "open").map((w) => deadlineTime(w.closesAt)).filter((time) => time !== null);
  return times.length ? Math.min(...times) : null;
}

export { publicRolePhase } from "./application-deadline.mjs";
