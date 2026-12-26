import { CONTENT, FORCE, REFUSE, testPerson, testRecord, under, type MoreLookup } from "./define";

/**
 * Meetings, Slack, GitHub, and the project library with its assignments and requests. Every handler
 * answers from what the portal has stored for the params listed, except these, which ask the other
 * service: the github.* ones (the lists are kept for a minute) and slack.list (after ten minutes).
 * They only read there. Left out: attendance.standup.preview.
 */
const page = { type: "int", min: 1, max: 1000 } as const, days = { type: "enumList", values: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], max: 7 } as const, time = { type: "text", max: 5 } as const;
const participant = (list: string) => under(`${list}.*`, "names", "email", "connections", "firstJoinAt", "lastLeaveAt", "minutes", "suggestions.*.applicationId", "suggestions.*.name");
const library = (place: string) => under(place, "id", "title", "summary", "status", "programIds", "category", "skills.required", "skills.nice", "level", "mode", "teamSize.min", "teamSize.max", "schedules", "hoursPerWeek", "durationDays", "maxPerBatch", "timesAssigned", "source.kind", "source.keyLabel", "source.byName", "reviewerName", "decidedAt", "reason", "createdAt", "updatedAt", "expiresAt", "request.id", "request.applicationId", "request.internName", "request.category", "request.status", "request.lengthDays");
const request = (place: string) => under(place, "id", "applicationId", "internName", "programId", "status", "origin", "requestedBy.name", "connectionLabel", "category.id", "category.label", "category.leadName", "lengthDays", "history.*.status", "history.*.at", "history.*.by", "history.*.note", "lastError", "libraryId", "assignmentId", "createdAt", "updatedAt", "sentAt");
const brief = (place: string) => under(place, "programName", "daysLeft", "schedule", "skills.*.name");

export const CONNECTED_LOOKUPS: Record<string, MoreLookup> = {
  // ---- Meetings ----
  meeting_registrations: {
    method: "attendance.registrations", page: "Attendance", title: "Zoom registrations of a meeting",
    description: "Everyone expected at a meeting or standup, whether they are registered in Zoom for their own dates, and why not. id is the series_id from the attendance tool. Links aren't shown.",
    words: "registered failed link who expected", params: { id: { type: "id" }, schedule: { type: "enum", values: ["full_time", "part_time"] }, batch: { type: "text", max: 80 } }, required: ["id"], test: testRecord("id", "series"),
    keep: ["series.id", "series.title", "total", "counts.*", ...under("items.*", "applicationId", "name", "email", "batch", "zoomEmail", "status", "meetings", "firstMeeting", "lastMeeting", "registeredAt", "lastError")],
  },
  meeting_identity_check: {
    method: "attendance.identity", page: "Attendance", title: "Who Zoom saw at a meeting",
    description: "The latest joins and leaves Zoom reported for a meeting or standup, and which intern each was matched to and how. id is the series_id from the attendance tool. Use it to see why someone isn't recognised.",
    words: "events matched unmatched participants identity", params: { id: { type: "id" }, limit: { type: "int", min: 1, max: 200 } }, required: ["id"], test: testRecord("id", "series"),
    keep: ["series.id", "series.title", "total", ...under("summary", "joins", "byRegistrant", "byEmail", "unmatched"), ...under("items.*", "event", "receivedAt", "userName", "email", "joinTime", "leaveTime", "match.applicationId", "match.name", "match.by")],
  },
  meeting_participants: {
    method: "attendance.session", page: "Attendance", title: "Participants nobody recognised",
    description: "The people Zoom showed on one meeting day whom the portal couldn't match to an intern, and those marked as guests, with likely matches. sessionId is the session_id from the attendance tool. For identify_participant.",
    words: "unidentified unknown guests unresolved suggestions", params: { sessionId: { type: "id" } }, required: ["sessionId"], test: testRecord("sessionId", "session"),
    keep: ["session.id", "session.date", "session.status", "final", ...participant("unresolved"), ...participant("guests")],
  },
  standup_time_check: {
    method: "attendance.standup.free", page: "Teams → Standup", title: "Is a standup time free?",
    description: "Whether a team's standup can be at a time, and the next free time if not. Needs the team's id, the days, a start time in India such as 09:30, and the length in minutes.",
    words: "slot available clash schedule", params: { teamId: { type: "id" }, days, startTime: time, durationMinutes: { type: "int", min: 5, max: 30 } }, required: ["teamId", "days", "startTime", "durationMinutes"], test: testRecord("teamId", "team"),
    keep: ["free", "next", "problem", "startsOn"],
  },
  free_standup_times: {
    method: "attendance.standups.times", page: "Attendance", title: "Free standup times",
    description: "Suggests start times for several standups that don't clash with each other or with other meetings on the company's Zoom account. A null means the day is full. For plan_standups_for_teams.",
    words: "slots suggest schedule many teams", params: { count: { type: "int", min: 1, max: 100 }, days, startTime: time, durationMinutes: { type: "int", min: 5, max: 30 } }, required: ["count", "days", "durationMinutes"], test: REFUSE,
    keep: ["times"],
  },

  // ---- Slack ----
  slack_overview: {
    method: "slack.overview", page: "Slack", title: "Slack status and problems",
    description: "Whether Slack is connected and to which workspace, when it last synced, how many interns are linked or still to be invited, whether the invite link is valid, and every problem with what to do.",
    words: "connected sync invite link expired workspace health", test: FORCE,
    keep: ["enabled", "workspace.name", "workspace.domain", "workspace.checkedAt", "scopes.missing", "userGroups", ...under("events", "lastReceivedAt", "pending", "failed"), ...under("sync", "syncedAt", "error", "failedAt"), ...under("counts", "members", "linked", "unmatched"), "problems.*.code", "problems.*.message", ...under("invite", "expiresOn", "autoInvite", "status", "daysLeft", "updatedOn", "updatedByName", "notInvited", "emailEnabled"), ...under("workspaceSwitch", "from.name", "to.name", "linked"), "scope.fromBatch", "scope.leftOut"],
  },
  slack_batches: {
    method: "slack.batches", page: "Slack", title: "Slack channels of each batch",
    description: "Each batch's three Slack channels and whether they are ready, waiting or stuck and why, the batch Slack starts with, and whether new batches get channels by themselves.",
    words: "announcements help auto create setup", test: REFUSE,
    keep: ["enabled", "autoCreate", "fromBatch", ...under("batches.*", "batch", "status", "error", "channels.*.name", "channels.*.isPrivate", "channels.*.exists", "requestedBy", "requestedOn", "readyOn", "outside")],
  },
  slack_access: {
    method: "slack.access", page: "Slack", title: "One person's Slack access",
    description: "Which Slack channels and user groups one intern is in or should be in, why (which rule, or by hand), and what went wrong. An item's id is the target_id for set_slack_access.",
    words: "channels groups member why missing", params: { applicationId: { type: "id" } }, required: ["applicationId"], test: testPerson("applicationId"),
    keep: ["applicationId", "name", "eligible", "inSlack", ...under("items.*", "kind", "id", "name", "status", "lastError", "reasons.*.type", "reasons.*.name", "byRule", "problem")],
  },
  slack_access_rules: {
    method: "slack.rules.list", page: "Slack", title: "Slack access rules",
    description: "The rules that put interns in Slack channels and user groups by role, batch and schedule: who each matches, how many are in Slack, and any problem. Also the role ids and batches a rule can use.",
    words: "automatic channels groups audience", test: FORCE,
    keep: [...under("rules.*", "id", "name", "audience.programIds", "audience.schedules", "audience.batches", "keepAfterEnd", "enabled", "batchChannels", "channels.*.id", "channels.*.name", "channels.*.problem", "userGroups.*.id", "userGroups.*.name", "userGroups.*.problem", "matches", "inSlack", "updatedOn", "updatedByName"), "options.programs.*.id", "options.programs.*.name", "options.batches", "userGroupsAvailable"],
  },
  slack_channels: {
    method: "slack.targets", page: "Slack", title: "Slack channels and user groups",
    description: "The Slack channels and user groups the portal knows, with their ids, members, whether the app is in them, and which rules use them. From the last time the list was read; sync_slack reads it again.",
    words: "list channel id handle", test: REFUSE,
    keep: [...under("channels.*", "id", "name", "isPrivate", "isGeneral", "botIsMember", "memberCount", "usedBy"), ...under("userGroups.*", "id", "handle", "name", "description", "members", "usedBy"), "userGroupsAvailable", "syncedAt", "error"],
  },
  slack_unmatched_members: {
    method: "slack.unmatched", page: "Slack", title: "Slack members not matched to anyone",
    description: "People in the Slack workspace the portal couldn't match to an intern, with likely matches. show picks unknown (default), staff or ignored ones. An item's id is the slack_member_id for link_slack_account and ignore_slack_member.",
    words: "unknown guest link who", params: { show: { type: "enum", values: ["unknown", "staff", "ignored"] }, search: { type: "text", max: 120 } }, test: REFUSE,
    keep: [...under("items.*", "id", "name", "realName", "email", "guest", "kind", "suggestions.*.applicationId", "suggestions.*.name", "suggestions.*.email", "suggestions.*.program"), "total", ...under("counts", "unknown", "staff", "ignored"), "syncedAt"],
  },
  slack_messages: {
    method: "slack.messages", page: "Slack", title: "Slack messages from the portal",
    description: "The automatic welcome and farewell messages and whether they are on, and the last 20 messages staff sent from the portal with how many people got them.",
    words: "sent history welcome farewell dm", test: REFUSE,
    keep: [...under("welcome", "enabled", "text", "since"), ...under("farewell", "enabled", "text", "since"), "placeholders", ...under("recent.*", "id", "kind", "text", "channel", "status", "error", "createdOn", "createdByName", "doneOn", "counts.sent", "counts.failed", "counts.pending", "counts.skipped")],
  },
  slack_message_status: {
    method: "slack.message.status", page: "Slack", title: "Who got a Slack message",
    description: "One message sent on Slack from the portal: who got it, who didn't and why. id comes from slack_messages or from the answer when it was sent.",
    words: "delivered failed recipients", params: { id: { type: "id" } }, required: ["id"], test: REFUSE,
    keep: ["id", "kind", "text", "channel", "status", "error", "createdOn", "createdByName", "doneOn", ...under("counts", "sent", "failed", "pending", "skipped"), ...under("recipients.*", "applicationId", "name", "status", "reason", "error")],
  },

  slack_people: {
    method: "slack.list", page: "Slack", title: "Interns and their Slack accounts",
    description: "Every intern who should be or is in Slack: whether they are in, invited, not in yet, or should be removed, their Slack name and how it was matched. For everyone else in the workspace use slack_unmatched_members.",
    words: "members all list who joined missing invited", params: { status: { type: "enum", values: ["in_slack", "invited", "not_in_slack", "should_deactivate", "kept", "deactivated"] }, batch: { type: "text", max: 80 }, search: { type: "text", max: 120 }, page, pageSize: { type: "int", min: 1, max: 100 } }, test: FORCE,
    keep: ["total", "page", "counts.*", "enabled", "syncedAt", "syncError", ...under("items.*", "applicationId", "name", "email", "program", "scheduleId", "batch", "startOn", "internStatus", "eligible", "status", "slack.name", "slack.email", "slack.linkedBy", "slack.linkedOn", "slack.deactivated", "invite.sentAt", "invite.count", "invite.auto")],
  },

  // ---- GitHub ----
  github_accounts: {
    method: "github.accounts", page: "Projects → Repositories", title: "GitHub accounts",
    description: "The GitHub accounts and organizations the portal knows: whether it uses them, whether its GitHub app is installed there and on all repositories. New repositories can be created in an organization only.",
    words: "organization installed app company", test: REFUSE,
    keep: ["canChange", ...under("accounts.*", "login", "type", "installed", "repositorySelection", "suspended", "enabled", "appOwner", "rolesSupported", "readsCode")],
  },
  github_repositories: {
    method: "github.repositories", page: "Projects → Repositories", title: "GitHub repositories",
    description: "Every repository in the GitHub accounts the portal uses, newest activity first: its owner/name, description, and whether it is private or archived.",
    words: "repos list browse code", test: REFUSE,
    keep: [...under("repositories.*", "fullName", "description", "private", "archived", "ownerType", "updatedAt"), ...under("accounts.*", "login", "type", "repositorySelection")],
  },
  github_repository: {
    method: "github.repository.get", page: "Projects → Repositories", title: "One GitHub repository",
    description: "One repository as it is on GitHub now: its settings, how its main branch is protected, who has access and at which level, invitations not accepted yet, and which projects link to it. repository is owner/name, or just the name.",
    words: "repo collaborators access people members settings", params: { repository: { type: "text", max: 200 } }, required: ["repository"], test: REFUSE,
    keep: [...under("repository", "fullName", "description", "homepage", "private", "archived", "template", "issues", "wiki", "defaultBranch", "ownerType", "createdAt", "updatedAt", "createdByPortal"), ...under("protection", "state", "approvals", "admins", "custom", "why"), ...under("people.*", "login", "role", "direct"), ...under("invites.*", "login", "role", "sentAt", "expired"), ...under("projects.*", "id", "name")],
  },

  // ---- Project library ----
  library_projects: {
    method: "library.list", page: "Project library", title: "Library projects",
    description: "Ready-made projects in the library, approved ones unless status says otherwise (pending means waiting for review). Shows who each suits and how often it was assigned. skill is a slug from skill_list.",
    words: "templates pending review search", params: { status: { type: "enum", values: ["pending", "approved", "rejected", "retired", "expired", "withdrawn", "all"] }, programId: { type: "id" }, skill: { type: "id" }, mode: { type: "enum", values: ["solo", "team"] }, search: { type: "text", max: 80 }, page, pageSize: { type: "int", min: 1, max: 50 } }, test: FORCE,
    keep: [...library("items.*"), "items.*.tasks", "total", "page", "counts.*"],
  },
  library_project: {
    method: "library.get", page: "Project library", title: "One library project in full",
    description: "One library project with its full plan, links and tasks, and the request it was written for if there is one. id starts with LIB-, from library_projects.",
    words: "plan tasks read review", params: { id: { type: "id" } }, required: ["id"], test: REFUSE,
    keep: [...library("X").map(path => path.slice(2)), "plan", ...under("links.*", "kind", "label", "url", "note", "visibleToInterns"), ...under("tasks.*", "title", "description", "dayOffset", "required", "reminderAfterDays")],
  },
  skill_list: {
    method: "skill.list", page: "Project library → Skills", title: "The skill list",
    description: "The standard skills interns and library projects are matched with: each one's slug, other spellings, the roles it is for (none means every role) and whether it is in use.",
    words: "skills slug alias technology", test: CONTENT, keep: under("items.*", "slug", "name", "aliases", "programIds", "active"),
  },
  project_assignments: {
    method: "assignment.list", page: "Project library", title: "Library projects given to people",
    description: "Library projects assigned to interns and teams, and those still being set up or stopped with an error. status approving means not finished. An item's id is the assignment_id for the actions that repair one.",
    words: "assignments stuck error approving history", params: { status: { type: "enum", values: ["approving", "assigned", "cancelled", "all"] }, batch: { type: "text", max: 80 }, page, pageSize: { type: "int", min: 1, max: 50 } }, test: FORCE,
    keep: [...under("items.*", "id", "libraryId", "title", "status", "batch", "score", "automatic", "target.kind", "target.teamId", "target.teamName", "target.people.*.id", "target.people.*.name", "start", "dueOn", "shortened", "createdAt", "assignedAt", "cancelledReason", "approval.by", "approval.mine", "approval.projectId", "approval.tasksDone", "approval.skippedTasks", "approval.error.step", "approval.error.message", "approval.error.at", "approval.running", "tasks.*.index", "tasks.*.title", "tasks.*.dueOn"), "total", "page", "counts.*"],
  },
  project_automation: {
    method: "automation.get", page: "Project library → Automation", title: "Project automation settings",
    description: "Whether the portal assigns library projects by itself, in whose name, how for each role (with role ids), and what its last run did.",
    words: "automatic assign threshold sweep", test: REFUSE,
    keep: ["enabled", "runAs.name", "defaults.mode", "defaults.threshold", "summary", "maxPerSweep", ...under("roles.*", "id", "name", "status", "override.mode", "override.threshold", "effective.mode", "effective.threshold"), ...under("lastSweep", "at", "trigger", "needWork", "assigned", "skipped", "belowThreshold", "suggestOnly", "noMatch", "deferred", "off", "paused"), "nextSummaryAt"],
  },
  automation_staff: {
    method: "automation.staffOptions", page: "Project library → Automation", title: "Who automation can assign as",
    description: "Staff whose name projects can be assigned under by project automation.",
    words: "run as staff choose", test: REFUSE, keep: under("items.*", "name", "email", "role"),
  },
  project_request_options: {
    method: "projectRequest.options", page: "Project library → Requests", title: "Can this intern get a requested project?",
    description: "Whether the research agents can be asked to write a project for one intern now, why not, the length it can have, the categories with their ids, and library projects that already suit them.",
    words: "categories length eligible paperclip on-demand", params: { applicationId: { type: "id" } }, required: ["applicationId"], test: FORCE, testParams: { applicationId: { kind: "person" } },
    keep: ["eligible", "why", "open.id", "open.status", "intern.applicationId", "intern.programId", "intern.programName", "intern.schedule", "intern.hasActiveProject", "fits", "best.libraryId", "best.title", "best.score", ...under("length", "min", "max", "default", "possible"), "capLeft", ...brief("brief"), ...under("groups.*", "connectionId", "label", "directorName", "connected", "why", "categories.*.id", "categories.*.label", "categories.*.description", "categories.*.leadName")],
  },
  project_requests: {
    method: "projectRequest.list", page: "Project library → Requests", title: "Requests for projects",
    description: "Projects the research agents were asked to write for interns, and how far each is. status open means not finished; ready means waiting for staff to review. libraryId is the project written for it.",
    words: "paperclip on-demand waiting ready failed", params: { applicationId: { type: "id" }, status: { type: "enum", values: ["open", "all", "queued", "sent", "routed", "researching", "writing", "ready", "stalled", "assigned", "rejected", "failed", "cancelled"] }, pageSize: { type: "int", min: 1, max: 100 } }, test: FORCE, testParams: { applicationId: { kind: "person" } },
    keep: request("items.*"),
  },
  project_request: {
    method: "projectRequest.get", page: "Project library → Requests", title: "One request for a project",
    description: "One request for a project with its full history and what the agents were told about the intern. id starts with PRQ-, from project_requests.",
    words: "paperclip history brief", params: { id: { type: "id" } }, required: ["id"], test: REFUSE,
    keep: [...request("X").map(path => path.slice(2)), ...brief("brief")],
  },
  project_request_setup: {
    method: "requestSetup.get", page: "Project library → Request setup", title: "How project requests are set up",
    description: "The research programs that write requested projects: their roles, whether they are ready, and their categories with ids. Also the daily limits, automatic requests for each role, and the role ids.",
    words: "paperclip connection category lead limits automatic", test: REFUSE,
    keep: ["secretsAvailable", "paperclipReachable", ...under("connections.*", "id", "label", "programIds", "directorName", "plannerName", "enabled", "trigger.setAt", "trigger.setByName", "ready.real", "ready.test", "lastRequestAt", "categories.*.id", "categories.*.label", "categories.*.description", "categories.*.leadName", "categories.*.enabled", "categories.*.order"), "settings.manualDailyCap", ...under("settings.roles.*", "mode", "categoryId", "lengthDays", "dailyCap"), "settings.internRequests.enabled", "settings.internRequests.dailyCap", ...under("roles.*", "id", "name", "status")],
  },
};
