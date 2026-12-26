import { CONTENT, FORCE, REFUSE, testPerson, testRecord, under, type MoreLookup } from "./define";

const id = { type: "id" } as const, day = { type: "day" } as const, batch = { type: "text", max: 120 } as const, schedule = { type: "enum", values: ["full_time", "part_time"] } as const;
const person = ["id", "name", "college", "program", "batch"];

/**
 * Further lookups about interns, projects, tasks, teams, warnings and check-ins.
 *
 * activity.live and activity.timeline write a line in the staff log when opened, as in the dashboard
 * (modules/activity/activity.service.ts, auditView). activity.feed can show one intern without
 * writing one, so its applicationId isn't offered: intern_timeline is for that.
 */
export const INTERN_LOOKUPS: Record<string, MoreLookup> = {
  online_now: {
    method: "activity.live", page: "Live activity", title: "Who is online now", words: "live present active idle portal watching today", test: FORCE,
    description: "The interns in the portal right now, whether each is active or idle, since when and on which page, with today's totals and the latest events. That you looked is recorded in the activity log.", params: { batch, schedule },
    keep: ["at", ...under("counts", "present", "online", "idle", "activeInterns", "offline"), ...under("online.*", "applicationId", "name", "program", "batch", "schedule", "status", "connected", "onlineSince", "statusSince", "page.label", "lastSeenAt"), ...under("today", "interns", "onlineMs", "activeMs", "idleMs", "sessions", "pageViews", "actions"), ...under("recent.*", "at", "applicationId", "name", "kind", "label")],
  },
  intern_timeline: {
    method: "activity.timeline", page: "Live activity", title: "One intern's activity", words: "timeline history sessions time spent portal last seen", test: testPerson("applicationId"),
    description: "What one intern did in the portal: time and visits per day for the last weeks, their latest sessions, and events, newest first. next is the value of before for older ones. That you looked is recorded in the activity log.",
    params: { applicationId: { type: "id" }, limit: { type: "int", min: 1, max: 100 }, before: { type: "text", max: 120 } }, required: ["applicationId"],
    keep: [...under("events.*", "at", "kind", "label", "durationMs"), "next", "retentionDays", ...under("live", "status", "onlineSince", "page.label"), ...under("days.*", "day", "onlineMs", "activeMs", "idleMs", "sessions", "pageViews", "actions"), ...under("sessions.*", "startedAt", "endedAt", "activeMs", "idleMs", "pageViews", "actions")],
  },
  mentors: { method: "staff.mentors", page: "Interns", title: "Mentors", description: "The staff who can be an intern's or a team's mentor, by name (admins only).", words: "mentor staff", test: CONTENT, keep: ["*.name"] },
  // A staff-only link says that it is there, never its address or note.
  project_links: {
    method: "project.list", page: "Projects", title: "A project's links", description: "One project's links with their link ids, who can use each (application ids and team ids), and for repositories the access level and what is set per intern. id is the project_id. Staff-only links show no address.",
    words: "repository github resource access", params: { id }, required: ["id"], test: testRecord("id", "project"),
    keep: [...under("items.*", "id", "name"), ...under("items.*.members.*", "id", "name"), ...under("items.*.resourceTeams.*", "id", "name", "status"), ...under("items.*.links.*", "id", "kind", "label", "url", "note", "visibleToInterns", "role", "members", "teamIds", "resolvedMemberIds"), "items.*.links.*.access.*.status", ...under("items.*.links.*.overrides.*", "role", "paused", "until")],
    dropByValue: [{ path: "items.*.links.*", where: "visibleToInterns", is: [false], remove: ["url", "note"] }],
  },
  // modules/lifecycle/lifecycle.service.ts, project.link.history: the last 50 lines, read only.
  link_history: {
    method: "project.link.history", page: "Projects", title: "Who changed a project link", description: "The last 50 changes to one project link and who made them, and what the GitHub sync did for a repository. Needs the project_id and the link id from project_links.", words: "audit log access changes",
    params: { projectId: id, linkId: id }, required: ["projectId", "linkId"], test: testRecord("projectId", "project"),
    keep: [...under("items.*", "action", "actorName", "createdAt"), ...under("items.*.detail", "label", "kind", "role", "status", "applicationId", "applicationIds", "added", "removed", "teamName"), ...under("items.*.detail.change", "role", "paused", "until", "reset")],
  },
  team_updates: {
    method: "team.get", page: "Teams", title: "A team's announcements and milestones", description: "One team's announcements and milestones in full, with their ids, and its members and projects by id. id is the team_id.", words: "news goals pinned", params: { id }, required: ["id"], test: testRecord("id", "team"),
    keep: ["id", "name", "status", "leadId", ...under("members.*", "id", "name"), ...under("projects.*", "id", "name"), ...under("announcements.*", "id", "title", "body", "pinned", "createdOn"), ...under("milestones.*", "id", "title", "projectId", "ownerId", "ownerName", "dueOn", "status")],
  },
  team_defaults: { method: "team.settings", page: "Teams", title: "Team size default", description: "The team size and leftover choice that Build teams starts with.", words: "settings leftover", test: CONTENT, keep: ["size", "leftover"] },
  // modules/teams/teams.service.ts, team.plan: works out groups and saves nothing.
  team_plan: {
    method: "team.plan", page: "Teams", title: "Suggest teams for a batch", description: "Splits a batch's active interns who are in no team into groups, and saves nothing. The same seed gives the same groups; another seed shuffles them. program is the role's name. Pass the groups to create_teams as they are.", words: "build balance shuffle group split",
    params: { batch, program: batch, size: { type: "int", min: 1, max: 50 }, leftover: { type: "enum", values: ["smaller", "spread", "individual"] }, mix: { type: "enum", values: ["random", "alphabetical", "college", "strength"] }, seed: { type: "int", min: 1, max: 1_000_000 }, prefix: { type: "text", max: 40 } }, required: ["batch"], test: FORCE,
    keep: ["size", "leftover", "mix", "seed", "total", "teams.*.name", ...under("teams.*.members.*", ...person), ...under("individuals.*", ...person)],
  },
  // The words staff wrote stay with the standing lookup, which asks for them on purpose: a leave reason can be about health.
  warnings: {
    method: "warnings.history", page: "Interns", title: "An intern's warnings", description: "One intern's warnings, pauses and leave with their ids and dates, their standing, and what the work check finds now. Nothing is issued.", words: "warning standing strike leave", params: { applicationId: id }, required: ["applicationId"], test: testPerson("applicationId"),
    keep: ["name", "canManage", ...under("standing", "status", "level", "lastWarningAt", "pausedAt", "excusedUntil"), ...under("policy", "mode", "autoPause"), ...under("evaluation", "state", "action", "nextLevel", "checkableOn", "openTasks"), ...under("evaluation.reasons.*", "label", "detail"), ...under("rows.*", "id", "kind", "level", "label", "source", "issuedAt", "issuedBy", "status", "until", "withdrawnAt", "acknowledgedAt"), "rows.*.reasons.*.label"],
  },
  warning_policy: {
    method: "warnings.policy.get", page: "Settings", title: "The warning policy", description: "How the daily work check warns and pauses interns: its mode, limits, rules and next run.", words: "settings automatic rules", test: CONTENT,
    keep: ["mode", "inactiveDays", "weekends", "overdueGraceDays", "missedMeetings", "autoPause", "headsUp", ...under("rules", "notStarted", "noActivity", "overdue", "changesPending", "checkins", "meetings"), "supportEmail", "enforcedSince", "nextRunAt", "canEdit"],
  },
  checkins: {
    method: "checkin.list", page: "Interns", title: "An intern's weekly check-ins", description: "One intern's last 12 weekly check-ins with their ids: what they did, what blocks them, and whether someone replied.", words: "weekly update mood blockers", params: { applicationId: id }, required: ["applicationId"], test: testPerson("applicationId"),
    keep: ["week", "streak", "canReply", ...under("recent.*", "id", "week", "done", "blockers", "mood", "submittedOn", "repliedBy", "repliedOn")],
  },
  // modules/queries/skill-profile.ts. Not kept: what was read out of the résumé, links, hand-in answers, and concerns, which can name someone else.
  skill_profile: {
    method: "intern.skillProfile", page: "Teams", title: "An intern's skills", description: "One joined intern's skills, the AI's scores of their résumé and assignment, and how their tasks are going. For forming teams.", words: "ai score strengths assignment result", params: { applicationId: id }, required: ["applicationId"], test: testPerson("applicationId"),
    keep: [
      ...under("profile", "name", "program", "college", "schedule", "batch", "skills", "bio", "aiScore", "aiRecommendation"), ...under("resumeReview", "status", "score", "recommendation", "reviewedAt", "summary", "strengths"), ...under("resumeReview.criteria.*", "label", "score"),
      ...under("handIn", "title", "status", "submittedAt", "late"), ...under("handIn.review", "decision", "total", "max"), ...under("handIn.review.scores.*", "label", "score"), ...under("handIn.ai", "score", "readiness", "summary", "strengths", "similarPercent"),
      ...under("internship", "status", "startOn", "endOn"), ...under("internship.tasks", "total", "approved", "open", "overdue"), ...under("internship.projects.*", "id", "name", "status"),
    ],
  },
  // modules/feedback/feedback.service.ts has no view limited to test accounts.
  exit_feedback: {
    method: "feedback.summary", page: "Insights", title: "Feedback from finished interns", description: "What interns said when they completed: average ratings and how many recommend the program. Admins also see up to 50 comments with names.", words: "rating survey nps comments", test: REFUSE,
    keep: ["count", "program", "mentor", "recommendPercent", ...under("comments.*", "comment", "programRating", "mentorRating", "submittedOn", "name", "program")],
  },
  portal_activity: {
    method: "activity.feed", page: "Activity", title: "What interns did in the portal", description: "Sign-ins, visits, pages and actions in the intern portal, newest first, for a batch, role or period. search matches names. Pass next back as before for older ones. How long someone was online is in portal_activity_totals.", words: "log login page online visit",
    params: { batch, schedule, programId: id, search: { type: "text", max: 80 }, from: day, to: day, kinds: { type: "enumList", values: ["signin", "sessions", "pages", "actions", "idle"], max: 5 }, limit: { type: "int", min: 1, max: 100 }, before: { type: "text", max: 200 } }, test: FORCE,
    keep: [...under("items.*", "kind", "label", "at", "applicationId", "name", "programId", "reason", "durationMs"), "items.*.page.label", "next"],
  },
  portal_activity_totals: {
    method: "activity.history", page: "Activity", title: "Time interns spent in the portal", description: "Time online, visits and actions per day and per intern over a period (the last 7 days by default), and the active interns not seen lately.", words: "hours online attendance inactive absent usage",
    params: { from: day, to: day, programId: id, batch, schedule }, test: FORCE,
    keep: ["from", "to", "notSeenDays", "retentionDays", ...under("totals", "interns", "onlineMs", "activeMs", "sessions", "actions"), ...under("days.*", "day", "interns", "onlineMs", "sessions"), ...under("interns.*", "applicationId", "name", "programId", "daysActive", "onlineMs", "activeMs", "sessions", "actions", "lastSeenAt"), ...under("notSeen.*", "applicationId", "name", "lastDay", "daysAway")],
  },
};
