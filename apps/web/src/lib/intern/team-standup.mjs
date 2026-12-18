import { isMentorAccount } from "./mentoring.mjs";
const DAYS = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const WEEKDAYS = "mon,tue,wed,thu,fri";

/** "Mon–Fri", "Every day", or the days listed. */
export function standupDays(days = []) {
  if (days.length === 7) return "Every day";
  return String(days) === WEEKDAYS ? "Mon–Fri" : days.map((day) => DAYS[day] || day).join(", ");
}

/** Only Zoom's own https links are opened. */
export function zoomUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)zoom\.(us|com)$/i.test(url.hostname) ? url.href : null;
  } catch { return null; }
}

/** When a standup room opens, while it's still closed ("" once anyone can join). */
export function opensLater(next, now = Date.now()) {
  if (!next?.opensAt || Date.parse(next.opensAt) <= now) return "";
  return new Date(next.opensAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
}

/** "a mentor and a project" */
export const joinWords = (words = []) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** Why the portal can't run this team's standup right now ("" when it can). A missing project or mentor only delays it. */
export function portalReady({ team, zoomReady, portal }) {
  if (team.status !== "Active") return "This team is archived. Restore it to run its standup.";
  if (!zoomReady) return "Zoom isn’t connected to the portal yet. An admin needs to finish the setup on the Attendance page.";
  if (!portal?.ready) return "An admin first needs to choose the Zoom account that hosts standups, on the Attendance page.";
  return "";
}

/** Why a mentor's own Zoom meeting can't be connected or changed right now ("" when it can). */
export function standupReady({ team, zoomReady }) {
  if (team.status !== "Active") return "This team is archived. Restore it to run its standup.";
  if (!zoomReady) return "Zoom isn’t connected to the portal yet. An admin needs to finish the setup on the Attendance page.";
  if (!team.memberCount) return "Add members to this team first.";
  if (!team.hasProject) return "Assign a project to this team first. Standups start once there’s work to talk about.";
  return "";
}

/** One line on a standup day: its totals, or why there aren't any yet. */
export function standupCounts({ status, cancelReason, final, syncStatus, calculatedCounts, unresolvedCount }) {
  if (status === "Cancelled") return cancelReason || "Cancelled";
  if (!final) {
    if (syncStatus === "Requires review") return "Needs an admin: Zoom has no complete record of this meeting";
    return status === "Ended" ? "Waiting for Zoom’s final list" : status === "In progress" ? "Happening now" : "Not started";
  }
  const counts = calculatedCounts?.counts || {};
  const parts = ["Present", "Late", "Partial", "Absent", "Excused", "Requires review"].filter((name) => counts[name]).map((name) => `${counts[name]} ${name.toLowerCase()}`);
  return [parts.join(" · ") || "Nobody was expected", unresolvedCount ? `${unresolvedCount} not identified` : ""].filter(Boolean).join(" · ");
}

/** Who sees a team's Standup tab: admins, and the mentor assigned to that team. */
export const canRunStandup = (account, team) => account?.role === "company" && (account.staffRole === "admin" || (isMentorAccount(account) && Boolean(team?.mentorId) && team.mentorId === account.id));

/** The meeting to show first: one running or starting now, then the soonest. */
export function nextMeeting(meetings = []) {
  const rank = (item) => item.next?.status === "Cancelled" ? 2 : item.next?.status === "In progress" || item.next?.status === "Starting" ? 0 : 1;
  return [...meetings].sort((a, b) => Number(Boolean(b.next?.today)) - Number(Boolean(a.next?.today)) || rank(a) - rank(b) || String(a.next?.startAt || "~").localeCompare(String(b.next?.startAt || "~")))[0] || null;
}
