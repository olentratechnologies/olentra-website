import { formatAccessDate, roleOf } from "./repository-roles.mjs";

const interns = (count) => `${count || "?"} ${count === 1 ? "intern" : "interns"}`;
const who = (detail) => detail?.login ? `@${detail.login}` : "an intern";
const roleName = (key) => roleOf(key).name;
const REVOKE_REASONS = {
  paused: "access paused",
  ended: "end date passed",
  leftProject: "left the project",
  internshipEnded: "internship ended",
  internshipPaused: "internship paused",
  githubDisconnected: "disconnected GitHub",
  notSelected: "no longer selected for the repository",
  githubAccountChanged: "switched GitHub account",
};

/** "Set 2 interns to Read on API repository", "Paused access for 1 intern", ... */
function describeOverrides(detail) {
  const count = detail?.applicationIds?.length, change = detail?.change || {}, on = detail?.label ? ` on ${detail.label}` : "";
  if (change.reset) return `Reset repository access for ${interns(count)}${on} to the default`;
  const parts = [];
  if (change.role === null) parts.push("went back to the default role");
  else if (change.role) parts.push(`set to ${roleName(change.role)}`);
  if (change.paused === true) parts.push("paused");
  if (change.paused === false) parts.push("resumed");
  if (change.until) parts.push(`given access until ${formatAccessDate(change.until)}`);
  if (change.until === null) parts.push("end date removed");
  return `Repository access for ${interns(count)}${on}: ${parts.join(", ") || "updated"}`;
}

/** "Gave 2 interns Read access to API repository", "Removed 1 intern from Notes". */
function describeMembers(detail) {
  const on = detail?.label || "a project link";
  const parts = [];
  if (detail?.added?.length) parts.push(`Gave ${interns(detail.added.length)}${detail.role ? ` ${roleName(detail.role)}` : ""} access to ${on}`);
  if (detail?.removed?.length) parts.push(`${parts.length ? "removed" : "Removed"} ${interns(detail.removed.length)} from ${on}`);
  return parts.join("; ") || `Changed who can use ${on}`;
}

/** The intern a Slack row is about: their name, else their Slack name. */
const slackPerson = (detail) => detail?.name || detail?.slackName || "an intern";
/** "1 person", "3 people" ("some people" when the count is missing). */
const slackCount = (count) => { const number = Number(count); return Number.isFinite(number) && number > 0 ? `${number} ${number === 1 ? "person" : "people"}` : "some people"; };
/** "#interns" or "@engineers" from a Slack row, with a fallback. */
const slackTarget = (detail) => detail?.channel || detail?.group || "a Slack channel or group";
/** "#a, #b, #c and 2 more" for the channels and groups an access rule uses. */
function slackTargets(detail) {
  const names = [...(Array.isArray(detail?.channels) ? detail.channels : []), ...(Array.isArray(detail?.groups) ? detail.groups : [])].filter(Boolean);
  if (!names.length) return "";
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return ` (${shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : shown[0]})`;
}

/**
 * "Saved a new Slack invite link (works until 2 Jan 2027) and turned on automatic Slack invite
 * emails". The audit never holds the link itself, only that it changed.
 */
function describeSlackSettings(detail) {
  const until = formatAccessDate(detail?.expiresOn);
  const parts = [];
  if (detail?.linkRemoved) parts.push("Removed the Slack invite link");
  else if (detail?.linkChanged) parts.push(`Saved a new Slack invite link${until ? ` (works until ${until})` : ""}`);
  if (detail?.autoInviteChanged) parts.push(`${detail?.autoInvite ? "Turned on" : "Turned off"} automatic Slack invite emails`);
  if (!parts.length) return `Saved the Slack invite settings${until ? ` (link works until ${until})` : ""}`;
  return parts.map((part, index) => (index ? part[0].toLowerCase() + part.slice(1) : part)).join(" and ");
}

/** “Hello everyone, the stand-up moves to…”: an audit preview, cut at 80 characters. */
function quoted(preview) {
  const text = typeof preview === "string" ? preview.replace(/\s+/g, " ").trim() : "";
  if (!text) return "";
  return `: “${text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text}”`;
}

/** Plain-language lines for audit log rows. Unknown actions fall back to their raw name. */
const istTime = (iso) => { const time = Date.parse(iso || ""); return Number.isFinite(time) ? `${new Date(time).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} IST` : null; };
const windowText = (detail) => detail?.mode === "inherit" ? "following the program deadline" : `${detail?.opensAt ? `opening ${istTime(detail.opensAt)}` : "open now"}${detail?.closesAt ? `, closing ${istTime(detail.closesAt)}` : ", no deadline"}`;
const track = (detail) => detail?.name || "a track";

const assignmentName = (detail) => (detail?.title ? `“${detail.title}”` : "a public assignment");

const LABELS = {
  "publicAssignment.created": (detail) => `Created the public assignment ${assignmentName(detail)}`,
  "publicAssignment.saved": (detail) => `Edited the public assignment ${assignmentName(detail)}${Array.isArray(detail?.fields) && detail.fields.length ? ` (${detail.fields.join(", ")})` : ""}`,
  "publicAssignment.archived": (detail) => `Archived the public assignment ${assignmentName(detail)}`,
  "publicAssignment.unarchived": (detail) => `Restored the public assignment ${assignmentName(detail)}`,
  "publicAssignment.sent": (detail) => `Sent the public assignment ${assignmentName(detail)}`,
  "publicAssignment.resent": (detail) => `Resent the link to ${assignmentName(detail)}`,
  "publicAssignment.reminded": (detail) => `Reminded an applicant about ${assignmentName(detail)}`,
  "publicAssignment.extended": (detail) => `Gave ${detail?.hours ?? "more"} more hours on ${assignmentName(detail)}`,
  "publicAssignment.reviewed": (detail) => detail?.bulk
    ? `Qualified ${assignmentName(detail)} in bulk${Number.isFinite(Number(detail?.minResume)) && detail?.minResume !== null && detail?.minResume !== undefined ? ` (résumé AI score ≥ ${detail.minResume})` : ""}`
    : `Reviewed ${assignmentName(detail)}: ${detail?.decision || "?"}${Number.isFinite(Number(detail?.total)) && detail?.max ? ` (${detail.total}/${detail.max})` : ""}`,
  "publicAssignment.reopened": (detail) => `Reopened the review of ${assignmentName(detail)}`,
  "program.launched": (detail) => `Opened ${track(detail)} for applications, ${windowText({ mode: "custom", ...detail })}`,
  "program.windowSet": (detail) => detail?.enabled === false ? `Closed applications for ${track(detail)}` : `Set the application window for ${track(detail)}: ${windowText(detail)}`,
  "program.windowExtended": (detail) => `${detail?.reopened ? "Reopened" : "Extended"} ${track(detail)} by ${detail?.amount ?? "?"} ${detail?.unit || ""}, until ${istTime(detail?.to) || "?"}`.replace(/\s+,/, ","),
  "program.windowOpened": (detail) => `${track(detail)} opened on schedule`,
  "program.windowClosed": (detail) => `${track(detail)} reached its deadline and closed`,
  // Recorded by the first Batches screen (13 Dec 2026): started a batch and sent new applications to it.
  "program.batchStarted": (detail) => `Started ${detail?.to || "a new batch"}: new applications go to it${detail?.from ? ` (was ${detail.from})` : ""}`,
  "program.batchCreated": (detail) => `Created ${detail?.name || "a batch"}`,
  "program.batchWelcomeSent": (detail) => `Sent ${detail?.batch ? `${detail.batch}’s` : "a batch’s"} welcome email and first-session invite to ${detail?.count ?? "everyone"} ${detail?.count === 1 ? "person" : "people"}${detail?.scope === "test" ? " (Test mode)" : ""}`,
  "program.batchWelcomeNewcomers": (detail) => `Sent ${detail?.batch ? `${detail.batch}’s` : "a batch’s"} welcome email to ${detail?.count ?? "some"} ${detail?.count === 1 ? "person" : "people"} who accepted since${detail?.scope === "test" ? " (Test mode)" : ""}`,
  "program.batchWelcomeMoved": (detail) => `Moved ${detail?.batch ? `${detail.batch}’s` : "a batch’s"} first session${detail?.to ? ` to ${new Date(detail.to).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} IST` : ""} and told ${detail?.told ?? "everyone"} ${detail?.told === 1 ? "person" : "people"}`,
  "program.batchWelcomeRetried": (detail) => `Sent a failed ${detail?.batch ? `${detail.batch} ` : ""}welcome email again`,
  "program.batchRouting": (detail) => [
    detail?.intake ? `New applications now go to ${detail.intake.to}` : "",
    detail?.joining ? (detail.joining.to ? `People who join now go to ${detail.joining.to}` : "People who join now stay in the batch they applied in") : "",
  ].filter(Boolean).join("; ") || "Changed batch routing",
  "application.batchMoved": (detail) => {
    const parts = detail?.byStatus ? Object.entries(detail.byStatus).map(([status, n]) => `${n} ${status}`).join(", ") : `${detail?.applications ?? "some"} ${detail?.applications === 1 ? "person" : "people"}`;
    const from = detail?.assignment ? ` who received “${detail.assignment}”` : detail?.from ? ` from ${detail.from}` : "";
    return `Moved ${parts}${from} to ${detail?.to || "another batch"}`;
  },
  "application.batchMoveUndone": (detail) => `Undid a move to ${detail?.to || "a batch"} (${detail?.restored ?? 0} put back${detail?.skipped ? `, ${detail.skipped} left as moved again since` : ""})`,
  "program.resultsShared": (detail) => detail?.resultsSharedAt ? `Marked results as shared (${istTime(detail.resultsSharedAt)})` : "Unmarked results as shared",
  "program.defaultsSet": (detail) => [detail?.programEnabled !== undefined && (detail.programEnabled ? "Switched the internship program on" : "Switched the internship program off"), detail?.applicationDeadline !== undefined && (detail.applicationDeadline ? `Set the program deadline to ${istTime(detail.applicationDeadline)}` : "Removed the program deadline")].filter(Boolean).join("; ") || "Changed program settings",
  "application.status": (detail) => `Moved an application from ${detail?.from || "?"} to ${detail?.to || "?"}`,
  "offer.sent": () => "Sent an internship offer",
  "application.enrolledDirectly": () => "Enrolled an applicant directly",
  "onboarding.approved": () => "Approved onboarding",
  "certificate.issued": (detail) => `Issued certificate ${detail?.certificateNumber || ""}`.trim(),
  "applicant.erased": () => "Erased an applicant's data",
  "applicant.portalViewed": (detail) => `Viewed ${detail?.name || "a candidate"}'s portal (view only)`,
  "application.emailCorrected": (detail) => `Corrected an applicant's email address${Number(detail?.applications) > 1 ? ` on ${detail.applications} applications` : ""}`,
  "staff.create": () => "Created a staff account",
  "staff.invited": (detail) => `Invited ${detail?.name || "a staff member"}${detail?.staffRole ? ` as ${detail.staffRole}` : ""}`,
  "staff.inviteResent": (detail) => `Sent ${detail?.name || "a staff member"} a new invite`,
  "staff.update": () => "Updated a staff account",
  "staff.resetPassword": () => "Reset a staff password",
  "role.create": () => "Created a role",
  "role.update": () => "Updated a role",
  "admin.bootstrap": () => "Created the first admin",
  "project.link.added": (detail) => `Added project link ${detail?.label || ""}`.trim(),
  "project.link.updated": (detail) => `Updated project link ${detail?.label || ""}`.trim(),
  "project.link.deleted": (detail) => `Deleted project link ${detail?.label || ""}`.trim(),
  "team.created": (detail) => `Created team ${detail?.names?.[0] || ""}`.trim(),
  "team.createdMany": (detail) => `Created ${detail?.count || ""} teams`.replace("  ", " "),
  "team.membersAdded": (detail) => `Added ${detail?.added?.length || ""} team ${detail?.added?.length === 1 ? "member" : "members"}`,
  "team.memberRemoved": () => "Removed a team member",
  "team.memberMoved": () => "Moved an intern to another team",
  "team.projectAssigned": (detail) => `Assigned a team to ${detail?.name || "a project"}`,
  "team.projectRemoved": (detail) => `Took a team off ${detail?.name || "a project"}`,
  "team.archived": (detail) => `Archived team ${detail?.name || ""}`.trim(),
  "team.restored": (detail) => `Restored team ${detail?.name || ""}`.trim(),
  "team.mentorSet": (detail) => detail?.mentorName ? `Made ${detail.mentorName} a team's mentor` : "Cleared a team's mentor",
  "team.settings": (detail) => `Set the usual team size to ${detail?.size ?? "?"}`,
  "team.announcement.save": () => "Saved a team announcement",
  "team.announcement.delete": () => "Deleted a team announcement",
  "team.milestone.save": () => "Saved a team milestone",
  "team.milestone.delete": () => "Deleted a team milestone",
  "onboarding.reminded": () => "Sent an onboarding reminder",
  "application.rejectionEmailSent": () => "Sent a rejection email",
  "offer.expiryNotified": () => "Told a candidate their offer expired",
  // The Day-1 assignment was removed (2026-12-08); these label its entries in older audit history.
  "assessment.sent": () => "Sent the Day-1 assignment",
  "assessment.reminded": () => "Reminded an intern about the Day-1 assignment",
  "assessment.reviewed": (detail) => `Reviewed a Day-1 assignment: ${detail?.decision || "?"}${detail?.total != null ? ` (${detail.total}/30)` : ""}`,
  "assessment.reopened": () => "Reopened a Day-1 assignment review",
  "assessment.extended": (detail) => `Extended a Day-1 assignment by ${detail?.hours ?? "?"} hours${detail?.bulk ? " (bulk)" : ""}${detail?.notify ? " and emailed the intern" : ""}`,
  "handbook.created": (detail) => `Created the handbook “${detail?.title || "?"}”`,
  "handbook.saved": (detail) => `Edited the handbook “${detail?.title || "?"}”`,
  "handbook.published": (detail) => `Published “${detail?.title || "handbook"}” v${detail?.version ?? "?"}${detail?.important ? " (everyone re-acknowledges)" : " (minor fix)"}`,
  "handbook.duplicated": (detail) => `Made a ${detail?.schedule === "part_time" ? "Part-time" : detail?.schedule === "full_time" ? "Full-time" : "separate"} version of “${detail?.title || "?"}”`,
  "attendance.seriesCreated": (detail) => `Added the attendance meeting “${detail?.title || "?"}”`,
  "attendance.seriesSaved": (detail) => `Edited the attendance meeting “${detail?.title || "?"}”`,
  "attendance.standupCreated": (detail) => `Set up a standup for ${detail?.team || "a team"}`,
  "attendance.standupPlanned": (detail) => `Set ${detail?.title || "a standup"} for ${detail?.when || "new times"}`,
  "attendance.standupPlanCancelled": (detail) => `Cancelled the planned ${detail?.title || "standup"}`,
  "attendance.standupHostSet": (detail) => `Chose ${detail?.hostEmail || "a Zoom account"} to host team standups`,
  "attendance.standupUpdated": (detail) => `Updated ${detail?.team || "a team"}'s standup`,
  "attendance.registrationEnabled": () => "Turned on registration for the Zoom meeting",
  "attendance.registrationsSynced": (detail) => `Registered interns for the Zoom meeting (${detail?.registered ?? 0} new${detail?.updated ? `, ${detail.updated} re-registered with their dates` : ""}${detail?.reused ? `, ${detail.reused} reused` : ""}, ${detail?.failed ?? 0} failed)`,
  "attendance.zoomEmailChanged": (detail) => `Changed an intern's Zoom email to ${detail?.email || "?"}`,
  "attendance.recordCorrected": (detail) => `Marked ${detail?.name || "an intern"} ${detail?.to || "?"} for ${detail?.date || "a meeting"} (was ${detail?.from || "?"}): ${detail?.reason || ""}`.trim(),
  "attendance.correctionCleared": (detail) => `Removed the attendance correction for ${detail?.name || "an intern"} on ${detail?.date || "a meeting"}: ${detail?.reason || ""}`.trim(),
  "attendance.identityResolved": (detail) => detail?.cleared ? `Undid an identity decision for the ${detail?.date || ""} meeting`.replace("  ", " ") : detail?.guest ? `Marked a Zoom participant as not an intern (${detail?.date || "meeting"})` : `Matched a Zoom participant to an intern (${detail?.date || "meeting"})`,
  "attendance.syncRequested": (detail) => `Synced the ${detail?.date || ""} meeting with Zoom${detail?.ok ? "" : " (not final yet)"}`.replace("  ", " "),
  "attendance.sessionFinalized": (detail) => `Finalized the ${detail?.date || ""} meeting with the data available: ${detail?.reason || ""}`.replace("  ", " ").trim(),
  "attendance.sessionCancelled": (detail) => `Cancelled the ${detail?.date || ""} meeting: ${detail?.reason || ""}`.replace("  ", " ").trim(),
  "attendance.sessionRestored": (detail) => `Restored the ${detail?.date || ""} meeting: ${detail?.reason || ""}`.replace("  ", " ").trim(),
  "testAccount.portalOpened": (detail) => `Opened the intern portal as test account ${detail?.name || ""}`.trim(),
  "testAccount.deleted": (detail) => `Deleted test account ${detail?.name || ""}`.trim(),
  "attendance.autoDecisionsOn": (detail) => `Turned on automatic attendance decisions for “${detail?.title || "?"}”: ${detail?.reason || ""}`.trim(),
  "attendance.meetingsOff": (detail) => `Turned off the meetings of “${detail?.title || "?"}”${detail?.reason ? `: ${detail.reason}` : ""}`,
  "attendance.meetingsOn": (detail) => `Turned on the meetings of “${detail?.title || "?"}”${detail?.reason ? `: ${detail.reason}` : ""}`,
  "attendance.autoDecisionsOff": (detail) => `Turned off automatic attendance decisions for “${detail?.title || "?"}”: ${detail?.reason || ""}`.trim(),
  "handbook.archived": (detail) => `Archived the handbook “${detail?.title || "?"}”`,
  "handbook.restored": (detail) => `Restored the handbook “${detail?.title || "?"}”`,
  "handbook.deleted": (detail) => `Deleted the handbook draft “${detail?.title || "?"}”`,
  "handbook.reminded": (detail) => `Reminded an intern to acknowledge “${detail?.title || "the handbook"}”`,
  "assessment.briefSaved": (detail) => detail?.reset ? "Reset the Day-1 assignment brief" : "Edited the Day-1 assignment brief",
  "offer.extended": (detail) => `Extended an offer by ${detail?.days ?? "?"} ${detail?.days === 1 ? "day" : "days"}`,
  "quidlo.invite": (detail) => `Invited ${detail?.email || "an intern"} to Quidlo`,
  "quidlo.resend": (detail) => `Resent the Quidlo invitation to ${detail?.email || "an intern"}`,
  "quidlo.remove": (detail) => `Removed ${detail?.email || "an intern"} from Quidlo`,
  // The Slack sync links people whose emails match; it signs those rows "Slack sync".
  "slack.linked": (detail) => {
    const who = detail?.name || "an intern", account = detail?.slackName ? ` (${detail.slackName})` : "";
    if (detail?.by === "email") return `Linked ${who} to their Slack account${account} by matching emails`;
    return detail?.name ? `Linked ${who} to ${detail?.replaced ? "a different" : "a"} Slack account${account}` : `Linked ${detail?.replaced ? "a different" : "a"} Slack account${account} to an intern`;
  },
  "slack.unlinked": (detail) => {
    const removals = Number(detail?.removals) || 0;
    const base = detail?.name ? `Unlinked ${detail.name} from their Slack account${detail?.slackName ? ` (${detail.slackName})` : ""}` : "Unlinked a Slack account from an intern";
    return removals ? `${base}; the portal takes that account out of the ${removals} ${removals === 1 ? "channel or group" : "channels and groups"} it added` : base;
  },
  "slack.ignored": (detail) => `Ignored ${detail?.slackName || "a Slack member"} on the Unmatched list`,
  "slack.unignored": (detail) => `Stopped ignoring ${detail?.slackName || "a Slack member"}`,
  // Channels and user groups. The sync's own changes are signed "Slack sync".
  "slack.channelAdded": (detail) => `Added ${slackPerson(detail)} to ${detail?.channel || "a Slack channel"}${detail?.why === "manual" ? " (added by hand)" : detail?.why === "rule" ? " (access rule)" : ""}`,
  "slack.channelRemoved": (detail) => `Took ${slackPerson(detail)} out of ${detail?.channel || "a Slack channel"}`,
  "slack.groupAdded": (detail) => `Added ${slackPerson(detail)} to ${detail?.group || "a Slack user group"}`,
  "slack.groupRemoved": (detail) => `Took ${slackPerson(detail)} out of ${detail?.group || "a Slack user group"}`,
  "slack.ruleSaved": (detail) => `${detail?.created ? "Created" : "Edited"} the Slack access rule “${detail?.name || "?"}”${slackTargets(detail)}`,
  "slack.ruleDeleted": (detail) => `Deleted the Slack access rule “${detail?.name || "?"}”`,
  "slack.channelCreated": (detail) => [`Created the ${detail?.private ? "private " : ""}Slack channel`, detail?.channel].filter(Boolean).join(" "),
  "slack.batchChannelsCreated": (detail) => `Set up ${detail?.batch || "a batch"}’s Slack channels${Array.isArray(detail?.channels) && detail.channels.length ? ` (${detail.channels.join(", ")})` : ""}${detail?.requestedBy ? `, asked for by ${detail.requestedBy}` : ""}`,
  "slack.batchSettingsSaved": (detail) => [
    `Saved the Slack batch settings: channels for new batches ${detail?.autoCreate === false ? "off" : "on"}`,
    detail?.fromBatch ? `Slack starts with ${detail.fromBatch}` : "every batch included",
  ].join(", "),
  "slack.workspaceSwitched": (detail) => `Switched the portal’s Slack workspace from ${detail?.from?.name || detail?.from?.id || "?"} to ${detail?.to?.name || detail?.to?.id || "?"}: ${Number(detail?.unlinked) || 0} links removed, ${Number(detail?.rulesSwitchedOff) || 0} rules switched off`,
  "slack.groupCreated": (detail) => ["Created the Slack user group", detail?.group, detail?.name ? `(${detail.name})` : ""].filter(Boolean).join(" "),
  "slack.accessAdded": (detail) => `Added ${slackPerson(detail)} to ${slackTarget(detail)} by hand`,
  "slack.accessRemoved": (detail) => `Took ${slackPerson(detail)} out of ${slackTarget(detail)} by hand`,
  // Invites. Automatic ones are signed "Slack sync".
  "slack.inviteSent": (detail) => `Emailed the Slack invite to ${detail?.name || detail?.email || "an intern"}${detail?.auto ? " (automatic)" : ""}`,
  "slack.settingsSaved": describeSlackSettings,
  // Messages and offboarding. Welcome and farewell messages are signed "Slack sync".
  "slack.removalsApproved": (detail) => { const count = Number(detail?.count) || 0; return `Approved a paused wave of ${count || "?"} ${count === 1 ? "removal" : "removals"} from the Slack channels and groups the portal added`; },
  "slack.welcomeSent": (detail) => `Sent the Slack welcome message to ${slackPerson(detail)}`,
  "slack.farewellSent": (detail) => `Sent the Slack farewell message to ${slackPerson(detail)}`,
  "slack.messageSent": (detail) => detail?.kind === "channel"
    ? `Posted in ${detail?.channel || "a Slack channel"}${quoted(detail?.preview)}`
    : `Messaged ${slackCount(detail?.recipients)} on Slack${quoted(detail?.preview)}`,
  "slack.messagesSaved": (detail) => `Saved the Slack welcome and farewell messages (welcome ${detail?.welcome ? "on" : "off"}, farewell ${detail?.farewell ? "on" : "off"})`,
  "slack.kept": (detail) => `Kept ${slackPerson(detail)} in Slack on purpose after their internship`,
  "slack.unkept": (detail) => `Stopped keeping ${slackPerson(detail)} in Slack on purpose`,
  "project.link.access": (detail) => detail?.status === "granted" ? "Marked repository access as granted" : "Marked repository access as pending",
  "project.link.overrides": describeOverrides,
  "project.link.members": describeMembers,
  "project.link.shareTeam": (detail) => `Shared ${detail?.label || "a resource"} with ${detail?.teamName || "a team"}`,
  "project.link.unshareTeam": (detail) => `Stopped sharing ${detail?.label || "a resource"} with ${detail?.teamName || "a team"}`,
  "project.memberRemoved": (detail) => {
    const parts = [];
    if (detail?.deletedTasks) parts.push(`deleted ${detail.deletedTasks} ${detail.deletedTasks === 1 ? "task" : "tasks"}`);
    if (detail?.keptTasks) parts.push(`kept ${detail.keptTasks} approved ${detail.keptTasks === 1 ? "task" : "tasks"}`);
    return `Removed an intern from ${detail?.name || "a project"}${parts.length ? `: ${parts.join(", ")}` : ""}`;
  },
  "project.copied": (detail) => `Copied ${detail?.count === 1 ? `project ${detail?.names?.[0] || ""}`.trim() : `${detail?.count ?? "?"} projects`} to ${detail?.batch || "a batch"}`,
  "project.deleted": (detail) => `Deleted project ${detail?.name || ""}`.trim(),
  "github.invited": (detail) => `Invited ${who(detail)} with ${roleName(detail?.role)} access`,
  "github.granted": (detail) => `${who(detail)} now has ${roleName(detail?.role)} access`,
  "github.roleChanged": (detail) => `Changed ${who(detail)} from ${roleName(detail?.from)} to ${roleName(detail?.to)}${detail?.pending ? " on their open invite" : ""}`,
  "github.roleRestored": (detail) => `Put ${who(detail)} back to ${roleName(detail?.to)} after a change on GitHub (${roleName(detail?.from)})`,
  "github.revoked": (detail) => `Removed access for ${who(detail)}${REVOKE_REASONS[detail?.reason] ? `: ${REVOKE_REASONS[detail.reason]}` : ""}`,
  "github.adopted": () => "Took over access that was added by hand on GitHub",
  "github.repositoryMoved": (detail) => `Followed the repository’s move from ${detail?.from || "?"} to ${detail?.to || "?"}`,
  "github.repositoryCreated": (detail) => detail?.template ? `Created this private repository from ${detail.template}` : "Created this private repository",
  "github.repositoryProtected": (detail) => `Protected the branch ${detail?.branch || "main"}`,
  "github.repositoryUnprotected": (detail) => `Stopped protecting the branch ${detail?.branch || "main"}`,
  "github.repositoryChanged": (detail) => detail?.from ? `Renamed the repository from ${detail.from}` : "Changed the repository’s details",
  "github.repositoryVisibility": (detail) => `Made the repository ${detail?.to === "public" ? "public" : "private"}`,
  "github.repositoryArchived": () => "Archived the repository (read-only)",
  "github.repositoryRestored": () => "Restored the archived repository",
  "github.repositoryDeleted": () => "Deleted the repository",
  "github.repositoryPersonAdded": (detail) => `Gave ${who(detail)} ${roleName(detail?.role)} access to the repository`,
  "github.repositoryPersonRemoved": (detail) => `Took away ${who(detail)}’s access to the repository`,
  "github.accountEnabled": (detail) => `Switched on the GitHub account ${detail?.account || "?"} for internships`,
  "github.accountDisabled": (detail) => `Switched off the GitHub account ${detail?.account || "?"} for internships`,
  "github.accountLinked": (detail) => `Linked the GitHub account ${who(detail)} to an intern${detail?.previous ? ` (was @${detail.previous})` : ""}`,
  "github.accountUnlinked": (detail) => `Unlinked the GitHub account ${who(detail)} from an intern`,
  "activity.viewed": (detail) => `Opened live intern activity${detail?.testMode ? " (Test mode)" : ""}`,
  "activity.timelineViewed": (detail) => `Viewed ${detail?.name ? `${detail.name}’s` : "an intern’s"} portal activity`,
  "activity.exported": (detail) => `Exported intern activity (${detail?.kind === "summary" ? "per-intern summary" : "activity log"}, ${detail?.from || "?"} to ${detail?.to || "?"}, ${Number(detail?.rows) || 0} ${Number(detail?.rows) === 1 ? "row" : "rows"}${detail?.truncated ? ", cut at 10,000" : ""})`,
  "warnings.policy": (detail) => `Set intern warnings to ${detail?.mode === "on" ? "On" : detail?.mode === "preview" ? "Preview" : "Off"} (${detail?.inactiveDays ?? "?"} working days without work${detail?.autoPause === false ? ", staff decide on pauses" : ", automatic pause after the final warning"})`,
  "warnings.issued": (detail) => `Issued a ${["", "first", "second", "final"][Number(detail?.level)] || ""} warning`.replace("a  ", "a ") + (detail?.note ? quoted(detail.note) : ""),
  "warnings.withdrawn": (detail) => `Withdrew a ${["", "first", "second", "final"][Number(detail?.level)] || ""} warning`.replace("a  ", "a ") + quoted(detail?.reason),
  "warnings.paused": (detail) => `Paused an internship${quoted(detail?.note)}`,
  "warnings.pauseRecommended": () => "Recommended pausing an internship",
  "warnings.resumed": (detail) => `Resumed an internship${detail?.clear ? " and cleared its warnings" : ""}${quoted(detail?.note)}`,
  "warnings.excused": (detail) => `Recorded leave until ${formatAccessDate(detail?.until) || detail?.until || "?"}${quoted(detail?.reason)}`,
  "warnings.excuseEnded": () => "Ended an intern's leave",
  "activity.settingsChanged": (detail) => `Changed how long intern activity is kept from ${detail?.from ?? "?"} to ${detail?.to ?? "?"} days`,
  // AI agents (docs/agent-portal-connection.md).
  "agentKey.created": (detail) => `Made the agent key "${detail?.label || "?"}" (${detail?.scope === "test" ? "test accounts" : "real interns"})`,
  "agentKey.revoked": (detail) => `Revoked the agent key "${detail?.label || "?"}"`,
  "agentProposal.submitted": (detail) => `Sent ${detail?.accepted?.length ?? 0} project ${detail?.accepted?.length === 1 ? "proposal" : "proposals"}${detail?.rejected ? ` (${detail.rejected} refused)` : ""}`,
  "agentProposal.withdrawn": () => "Withdrew a project proposal",
  "agentProposal.approved": (detail) => `Approved an agent proposal: ${detail?.tasks ?? "?"} ${detail?.tasks === 1 ? "task" : "tasks"} for ${interns(detail?.interns)}${detail?.edited ? ", with edits" : ""}${detail?.skippedTasks ? `, ${detail.skippedTasks} skipped` : ""}`,
  "agentProposal.rejected": (detail) => `Rejected an agent proposal${quoted(detail?.reason)}`,
  "agentProposal.takenOver": () => "Took over an agent proposal's approval",
  "agentProposal.released": () => "Returned an agent proposal to the queue",
  // Project library (docs/agent-portal-connection.md).
  "library.submitted": (detail) => `Sent ${detail?.accepted?.length ?? 0} library ${detail?.accepted?.length === 1 ? "project" : "projects"}${detail?.rejected ? ` (${detail.rejected} refused)` : ""}`,
  "library.withdrawn": () => "Withdrew a library project",
  "library.approved": (detail) => `Approved the library project "${detail?.title || "?"}"${detail?.edited ? " with edits" : ""}`,
  "library.rejected": (detail) => `Rejected a library project${quoted(detail?.reason)}`,
  "library.created": (detail) => `Added "${detail?.title || "?"}" to the library`,
  "library.edited": (detail) => `Edited the library project "${detail?.title || "?"}"`,
  "library.retired": (detail) => `Retired the library project "${detail?.title || "?"}"`,
  "library.restored": (detail) => `Restored the library project "${detail?.title || "?"}"`,
  "assignment.approved": (detail) => `${detail?.automatic ? "Automatically started" : "Started"} ${detail?.started ?? "?"} library ${detail?.started === 1 ? "assignment" : "assignments"}${detail?.skipped ? ` (${detail.skipped} skipped)` : ""}`,
  "assignment.created": (detail) => `Assigned a library project: ${detail?.tasks ?? "?"} ${detail?.tasks === 1 ? "task" : "tasks"} for ${interns(detail?.interns)}${detail?.skippedTasks ? `, ${detail.skippedTasks} skipped` : ""}`,
  "assignment.cancelled": (detail) => `Cancelled a library assignment${quoted(detail?.reason)}`,
  "assignment.takenOver": () => "Took over a library assignment",
  "automation.saved": (detail) => detail?.switched === "on" ? "Turned on automatic project assignment" : detail?.switched === "off" ? "Turned off automatic project assignment" : "Changed the project automation rules",
  "automation.ranNow": (detail) => `Ran the project automation sweep (${detail?.status === "done" ? `${detail?.assigned ?? 0} assigned` : detail?.status || "?"})`,
  "skill.saved": (detail) => `Saved the skill "${detail?.name || "?"}"`,
  "skill.archived": () => "Retired a skill",
  "skill.restored": () => "Restored a skill",
  // The staff assistant (docs/staff-assistant.md).
  "staffAssistant.settings.saved": (detail) => detail?.mode === "off" ? "Turned off the dashboard assistant" : `Set the dashboard assistant to ${detail?.mode === "test" ? "Test mode only" : "on"} for ${detail?.who === "staff" ? "all staff" : "admins"} (budget US$${detail?.monthlyBudgetUsd ?? "?"} a month, ${detail?.dailyLimit ?? "?"} questions a day)${detail?.changes ? `, changes ${{ off: "off", test: "for test accounts only", on: "on" }[detail.changes] ?? "off"}` : ""}`,
  "staffAssistant.change": (detail) => `${{ done: "Made a change through the assistant", refused: "A change through the assistant was refused by the portal", unconfirmed: "A change through the assistant could not be confirmed", declined: "Declined a change the assistant prepared" }[detail?.result] ?? "Change through the assistant"}: ${detail?.change ?? "unknown"}${detail?.people > 1 ? ` (${detail.people} people)` : ""}${detail?.asked && detail.asked !== "now" && detail.result !== "declined" ? ", approved on a card" : ""}${detail?.from ? `, prepared by ${detail.from}` : ""}${detail?.test ? " (Test mode)" : ""}`,
  // The portal assistant (docs/portal-assistant.md).
  "assistant.settings.saved": (detail) => detail?.mode === "off" ? "Turned off the portal assistant" : `Set the portal assistant to ${detail?.mode === "test" ? "test accounts only" : "on"} (budget US$${detail?.monthlyBudgetUsd ?? "?"} a month, ${detail?.dailyLimit ?? "?"} questions a day)`,
};

export function describeAudit(entry) {
  const label = LABELS[entry?.action];
  return label ? label(entry.detail) : entry?.action || entry?.type || "Change";
}

export const AUDIT_FILTERS = [
  { id: "all", label: "All activity" },
  { id: "applications", label: "Application decisions" },
  { id: "staff", label: "Staff & roles" },
  { id: "attendance", label: "Attendance" },
  { id: "testAccounts", label: "Test accounts" },
  { id: "projects", label: "Projects & repositories" },
  { id: "integrations", label: "Integrations" },
  { id: "activity", label: "Intern activity access" },
  { id: "publicAssignments", label: "Public assignments" },
  { id: "warnings", label: "Warnings & pauses" },
  { id: "agent", label: "AI agents" },
  { id: "assistant", label: "Assistants" },
];
