import { DomainError } from "../../shared/errors";
import { activeDeadlineExtension, normalizeDeadline, type PublicDeadlineExtension } from "./deadline";

/** Latest a window time may be set, as for the program deadline: about two years ahead. */
const MAX_AHEAD_MS = 2 * 366 * 24 * 60 * 60 * 1000;

/**
 * Where a track's application window stands right now.
 * - off: the track (or the whole program) is switched off, or the role isn't published
 * - upcoming: switched on, but its opening time is still ahead
 * - open: taking applications
 * - closed: its deadline has passed
 */
export type RolePhase = "off" | "upcoming" | "open" | "closed";
/** "inherit" follows the program-wide deadline (how every track worked before); "custom" has its own times. */
export type WindowMode = "inherit" | "custom";
export type PublicRoleWindow = {
  mode: WindowMode;
  phase: RolePhase;
  opensAt: string | null;
  closesAt: string | null;
  extension: PublicDeadlineExtension | null;
  /** When the phase next changes by itself (an opening time or a deadline), as an ISO time. */
  nextChangeAt: string | null;
};
export type StoredWindow = { mode: WindowMode; opensAt: string | null; closesAt: string | null; extension: Record<string, any> | null };

/** A role's saved window. A role saved before windows existed follows the program. */
export function storedWindow(row: any): StoredWindow {
  const w = row?.window;
  if (!w || w.mode !== "custom") return { mode: "inherit", opensAt: null, closesAt: null, extension: null };
  return { mode: "custom", opensAt: normalizeDeadline(w.opensAt), closesAt: normalizeDeadline(w.closesAt), extension: w.extension && typeof w.extension === "object" ? w.extension : null };
}

const published = (row: any) => row?.status !== "draft" && row?.status !== "archived";

/**
 * Whether one track takes applications now, and why not. The single source of truth for the
 * submit check, the public payloads and insights. Fee and compensation checks stay separate.
 * `settings` may be the raw program settings or the public copy.
 */
export function resolveRoleWindow(row: any, settings: any, now = Date.now()): PublicRoleWindow {
  const stored = storedWindow(row);
  const custom = stored.mode === "custom";
  const opensAt = custom ? stored.opensAt : null;
  const closesAt = custom ? stored.closesAt : normalizeDeadline(settings?.applicationDeadline);
  const extension = custom
    ? activeDeadlineExtension({ deadlineExtension: stored.extension, applicationDeadline: closesAt })
    : activeDeadlineExtension(settings);
  const opens = opensAt ? Date.parse(opensAt) : null, closes = closesAt ? Date.parse(closesAt) : null;
  let phase: RolePhase;
  if (!settings?.programEnabled || row?.enabled !== true || !published(row)) phase = "off";
  else if (opens !== null && opens > now) phase = "upcoming";
  else if (closes !== null && closes <= now) phase = "closed";
  else phase = "open";
  const nextChangeAt = phase === "upcoming" ? opensAt : phase === "open" ? closesAt : null;
  return { mode: stored.mode, phase, opensAt, closesAt, extension, nextChangeAt };
}

/** The earliest moment any of these windows changes by itself, or null when none will. */
export function nextWindowChange(windows: Pick<PublicRoleWindow, "nextChangeAt">[]): number | null {
  const times = windows.map(w => (w.nextChangeAt ? Date.parse(w.nextChangeAt) : NaN)).filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

function windowTime(value: unknown, label: string, now: number, { future }: { future: boolean }): string | null {
  if (value === null || value === undefined || value === "") return null;
  const time = normalizeDeadline(value);
  if (!time) throw new DomainError("INVALID_REQUEST", `Enter a valid ${label}.`);
  const at = Date.parse(time);
  if (future && at <= now) throw new DomainError("INVALID_REQUEST", `Choose a ${label} in the future.`);
  if (at - now > MAX_AHEAD_MS) throw new DomainError("INVALID_REQUEST", `Choose a ${label} within the next two years.`);
  return time;
}

/**
 * Validates a track window sent from the dashboard. An opening time in the past just means
 * "open now", so it is dropped. A deadline must be in the future unless it is the one already
 * saved (so a closed track can be edited without moving its deadline).
 */
export function parseWindowPatch(input: { mode?: unknown; opensAt?: unknown; closesAt?: unknown }, current: StoredWindow, now = Date.now()): StoredWindow {
  if (input.mode === "inherit") return { mode: "inherit", opensAt: null, closesAt: null, extension: null };
  if (input.mode !== "custom") throw new DomainError("INVALID_REQUEST", "Choose the program window or a window for this track.");
  let opensAt = windowTime(input.opensAt, "opening time", now, { future: false });
  if (opensAt && Date.parse(opensAt) <= now) opensAt = null;
  const unchanged = current.mode === "custom" && normalizeDeadline(input.closesAt) === current.closesAt && current.closesAt !== null;
  const closesAt = windowTime(input.closesAt, "application deadline", now, { future: !unchanged });
  if (opensAt && closesAt && Date.parse(opensAt) >= Date.parse(closesAt)) throw new DomainError("INVALID_REQUEST", "The deadline must be after the opening time.");
  // An extension stays on show only while it still sets this deadline.
  const extension = current.extension && normalizeDeadline(current.extension.deadline) === closesAt ? current.extension : null;
  return { mode: "custom", opensAt, closesAt, extension };
}
