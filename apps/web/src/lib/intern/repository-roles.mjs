/**
 * Repository access levels in the browser. The role catalog and the effective-access
 * rule are shared with the server; this file adds what the dashboard shows.
 */
import { DEFAULT_ROLE, addDays, effectiveAccess, roleOf } from "../../../../../backend/realtime-server/src/modules/github/repository-roles.mjs";

export * from "../../../../../backend/realtime-server/src/modules/github/repository-roles.mjs";

/** "12 Jan 2027" for an IST calendar date. */
export function formatAccessDate(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** Short wording for an end date: "Until 12 Jan 2027", "Last day today", "Ended 3 Jan 2027". */
export function untilLabel(until, today) {
  if (!until) return "";
  if (until < today) return `Ended ${formatAccessDate(until)}`;
  if (until === today) return "Last day today";
  return `Until ${formatAccessDate(until)}`;
}

/** Quick choices for an end date. The internship's own end comes first when known and still ahead. */
export function endDatePresets(today, internshipEnd) {
  const presets = [
    { label: "1 week", value: addDays(today, 7) },
    { label: "2 weeks", value: addDays(today, 14) },
    { label: "1 month", value: addDays(today, 30) },
  ];
  if (typeof internshipEnd === "string" && internshipEnd >= today) presets.unshift({ label: "Internship end", value: internshipEnd });
  return presets;
}

/**
 * The state of one intern's access to one repository, for the dashboard badge.
 * `entry` is what the GitHub sync recorded; `automatic` means the sync manages this repository.
 * kind: granted, invited, pending, waiting, failed, removed, applying, mismatch, paused, pausing, ended, ending
 */
export function accessStatus({ link, member, entry: recorded = {}, today, automatic }) {
  // On a repository the dashboard manages, only what the GitHub sync recorded counts; a note made by hand doesn't.
  const entry = automatic && recorded?.source !== "github" ? {} : recorded || {};
  const access = effectiveAccess(link, member.id, today);
  const live = entry.status === "granted" || entry.status === "invited";
  const githubRole = entry.role || DEFAULT_ROLE;
  const base = { access, role: access.githubRole, appliedRole: githubRole, handAdded: entry.handAdded === true };
  if (access.paused) return live && automatic
    ? { ...base, kind: "pausing", tone: "muted", label: "Pausing…", detail: "Access is removed on GitHub within a few minutes." }
    : { ...base, kind: "paused", tone: "muted", label: "Paused", detail: "No access until you resume it." };
  if (access.ended) return live && automatic
    ? { ...base, kind: "ending", tone: "muted", label: "Ending…", detail: "The end date has passed; access is removed within a few minutes." }
    : { ...base, kind: "ended", tone: "muted", label: "Access ended", detail: `The last day was ${formatAccessDate(access.until)}.` };
  if (!automatic) return entry.status === "granted"
    ? { ...base, kind: "granted", tone: "green", label: "Access granted", detail: "Marked as granted by staff." }
    : { ...base, kind: "pending", tone: "amber", label: "Access pending", detail: "Invite them on GitHub, then mark access as granted." };
  if (entry.error) return { ...base, kind: "failed", tone: "red", label: "Invite failed", detail: entry.error };
  if (entry.actualRole === "none") return { ...base, kind: "removed", tone: "red", label: "Removed on GitHub", detail: "Someone removed this person on GitHub. Resend the invite to restore access." };
  if (entry.status === "granted") {
    if (base.handAdded) return { ...base, kind: "granted", tone: "green", label: "Access granted", detail: `Added on GitHub by hand with ${roleOf(githubRole).name} access. The dashboard doesn’t change it until an admin takes it over.` };
    if (entry.roleError) return { ...base, kind: "failed", tone: "red", label: "Role change failed", detail: entry.roleError };
    if (githubRole !== access.githubRole) return { ...base, kind: "applying", tone: "blue", label: "Updating role…", detail: `Changing ${roleOf(githubRole).name} to ${roleOf(access.githubRole).name} on GitHub within a few minutes.` };
    if (entry.actualRole && entry.actualRole !== access.githubRole) return { ...base, kind: "mismatch", tone: "amber", label: `GitHub: ${roleOf(entry.actualRole).name}`, detail: `GitHub reports ${roleOf(entry.actualRole).name} access, which the dashboard can’t change. Check the person’s organization role on GitHub.` };
    return { ...base, kind: "granted", tone: "green", label: "Access granted", detail: `${roleOf(githubRole).name} access on GitHub.` };
  }
  if (entry.status === "invited") {
    if (githubRole !== access.githubRole) return { ...base, kind: "applying", tone: "blue", label: "Updating invite…", detail: `The open invite changes to ${roleOf(access.githubRole).name} within a few minutes.` };
    return { ...base, kind: "invited", tone: "blue", label: "Invite sent", detail: "Waiting for them to accept the invite on GitHub." };
  }
  if (!member.githubAccount?.login && !entry.login) return { ...base, kind: "waiting", tone: "amber", label: "Needs GitHub", detail: "They get an invite as soon as they connect GitHub in their portal." };
  return { ...base, kind: "pending", tone: "amber", label: "Access pending", detail: "The invite goes out within a few minutes." };
}

/** Counts for the panel summary: how many have access, are waiting, or are paused or ended. */
export function accessSummary(statuses) {
  const count = kinds => statuses.filter(status => kinds.includes(status.kind)).length;
  return {
    total: statuses.length,
    active: count(["granted", "applying", "mismatch"]),
    waiting: count(["invited", "pending", "waiting"]),
    off: count(["paused", "pausing", "ended", "ending"]),
    problems: count(["failed", "removed"]),
  };
}
