// Public assignments on the website: the setup rules and statuses shared with the realtime
// service, plus the applicant page's own checks and wording.
export {
  CLOSED_APPLICATION_STATUSES, DEFAULT_PUBLIC_DELIVERABLES, EXTEND_HOURS, PUBLIC_ASSIGNMENT_DECISIONS, PUBLIC_ASSIGNMENT_DEFAULTS, PUBLIC_ASSIGNMENT_LIMITS,
  PUBLIC_ASSIGNMENT_STATUSES, PublicAssignmentConfigError, TIMER_MODES, applicantPhase, canHandIn, hoursLabel, normalizePublicAssignmentSetup, publicAssignmentStatus,
} from "../../../../../backend/realtime-server/src/modules/public-assignments/public-assignment-config.mjs";

/** A personal link token, as the email carries it. */
export const ASSIGNMENT_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The first problem with a hand-in, in the same words the service uses, or "" when it looks fine.
 * The service checks again; this only saves a round trip.
 */
export function handInProblem(values = {}, deliverables = []) {
  for (const item of deliverables) {
    const raw = typeof values[item.id] === "string" ? values[item.id].trim() : "";
    const label = String(item.label || "link").toLowerCase();
    if (!raw) { if (item.required) return `Add your ${label}.`; continue; }
    if (item.type === "text") { if (raw.length > 3000) return `Keep your ${label} to 3,000 characters.`; continue; }
    let url;
    try { url = new URL(raw); } catch { return `Your ${label} isn't a valid link. Copy it from the browser's address bar.`; }
    if (url.protocol !== "https:") return `Your ${label} must start with https://.`;
    if (url.username || url.password) return `Remove the username or password from your ${label}.`;
    if (raw.length > 500) return `Your ${label} is too long.`;
    if (item.type === "github" && (url.hostname.replace(/^www\./, "") !== "github.com" || !/^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname.replace(/\.git$/, "")))) return "Your GitHub link must point to a repository, like https://github.com/your-name/your-repo.";
    if (item.type === "website" && ["github.com", "www.github.com"].includes(url.hostname)) return `Your ${label} should be the deployed site (for example on Vercel), not the GitHub repository.`;
  }
  const notes = typeof values.notes === "string" ? values.notes.trim() : "";
  if (notes.length > 3000) return "Keep your notes to 3,000 characters.";
  return "";
}

/** "Tue, 8 Dec, 11:59 pm" in the reader's own time zone, with the zone named. */
export function formatWhen(iso, locale) {
  const time = Date.parse(iso || "");
  if (!Number.isFinite(time)) return "";
  return new Date(time).toLocaleString(locale, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}

/** The countdown: "23:59:58" under a day, "2d 03h 10m" beyond; and how long past a deadline. */
export function countdownText(ms) {
  const abs = Math.max(0, Math.abs(ms));
  const days = Math.floor(abs / 86_400_000), h = Math.floor((abs % 86_400_000) / 3600_000), m = Math.floor((abs % 3600_000) / 60_000), s = Math.floor((abs % 60_000) / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  if (ms < 0) return days ? `${days}d ${h}h` : `${h}h ${m}m`;
  return days ? `${days}d ${pad(h)}h ${pad(m)}m` : `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/** Messages for the link's own failures (the page shows these instead of the assignment). */
export function linkErrorMessage(error) {
  if (error?.code === "NOT_FOUND") return { title: "This link doesn’t work", body: error.message || "Use the button in your most recent assignment email." };
  if (error?.code === "RATE_LIMITED") return { title: "Too many tries", body: error.message || "Please wait a few minutes and open the link again." };
  return { title: "We couldn’t open your assignment", body: "The internship service is unavailable right now. Please try again in a few minutes." };
}
