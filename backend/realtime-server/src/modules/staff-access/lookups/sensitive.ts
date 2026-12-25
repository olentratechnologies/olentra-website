import { CONTENT, FORCE, REFUSE, under, type MoreLookup } from "./define";

export const SENSITIVE_LOOKUPS: Record<string, MoreLookup> = {
  // modules/staff/staff.service.ts. Account ids stay in: staff are named by email.
  staff: {
    method: "staff.list", page: "Staff & Roles", title: "Staff accounts", words: "team members admins mentors who has access invite", test: REFUSE,
    description: "Every staff account with its email, role (staffRole is a role id from staff_roles), whether it is disabled, and an invite not yet accepted. Admins only.",
    params: { page: { type: "int", min: 1, max: 1000 }, pageSize: { type: "int", min: 1, max: 100 } }, keep: ["total", "page", "pageSize", ...under("items.*", "name", "email", "staffRole", "disabled", "createdAt", "invite.sentAt", "invite.expiresAt")],
  },
  staff_roles: { method: "role.list", page: "Staff & Roles", title: "Staff roles and what they allow", description: "Every staff role with its permission ids, and the list of all permissions with what each means. Admins only.", words: "permissions access", test: CONTENT, keep: [...under("roles.*", "id", "name", "permissions", "mentoring", "builtin"), ...under("permissions.*", "id", "label")] },
  // An entry's detail differs by action; only what names a thing or says what changed is kept.
  activity_log: {
    method: "audit.list", page: "Staff & Roles", title: "What staff did", words: "audit history who changed log", test: REFUSE,
    description: "The log of staff actions, newest first: who did what, when, and to which record. Narrow it with area. Admins only.",
    params: { page: { type: "int", min: 1, max: 100_000 }, pageSize: { type: "int", min: 1, max: 100 }, area: { type: "enum", values: ["staff", "applications", "attendance", "testAccounts", "programs", "publicAssignments", "projects", "activity", "integrations", "warnings", "agent", "assistant"] } },
    keep: ["total", "page", "pageSize", ...under("items.*", "action", "actorName", "targetId", "createdAt"), ...under("items.*.detail", "name", "label", "title", "from", "to", "status", "change", "result", "count", "batch")],
    dropByValue: [
      { path: "items.*.targetId", startsWith: "ACC-", becomes: "a staff or intern account" },
      // These lines outlive an erased applicant, so their name and address stay in.
      { path: "items.*", where: "action", is: ["applicant.portalViewed", "testAccount.deleted", "attendance.recordCorrected", "attendance.correctionCleared"], remove: ["detail"] },
      { path: "items.*", where: "action", is: ["email.retried"], remove: ["targetId"] },
    ],
  },
  // The dashboard's own snapshot (app/command-dispatcher.ts, intern.snapshot): the only read with the settings. Nothing about people is kept.
  program_settings: {
    method: "intern.snapshot", page: "Settings", title: "Program settings", words: "rubric criteria documents deadline duration retention notifications general", test: CONTENT,
    description: "The program's settings: name, whether it takes applications, default deadline and length, scoring criteria, onboarding documents, automatic emails and data deletion (retentionDays).",
    keep: [...under("data.settings", "programName", "programEnabled", "compensationMode", "duration", "applicationDeadline", "onboardingLeadDays", "applicationAlerts", "rejectionEmails", "weeklyDigest", "reviewReminder", "retentionDays", "resultsSharedAt", "defaultBatch", "maxStipend"), ...under("data.settings.rubric.*", "label", "weight"), ...under("data.settings.onboardingDocuments.*", "label", "required")],
  },
  activity_settings: { method: "activity.settings.get", page: "Settings", title: "How long intern activity is kept", description: "The number of days intern portal activity is kept, with the least and most allowed.", words: "retention", test: CONTENT, keep: ["retentionDays", "min", "max", "default"] },
  portal_assistant: {
    method: "assistant.stats", page: "Settings", title: "The candidates' and interns' assistant", words: "ai chat usage cost budget settings", test: REFUSE,
    description: "Settings and this month's use of the assistant in the candidate and intern portal: questions, people, cost and limits. No chat text. Admins only.",
    params: { month: { type: "text", max: 7 } }, keep: ["month", "configured", "spendUsd", "budgetUsd", "questions", "testQuestions", "people", "failed", "cancelled", "firstWordMs.median", "actions.*", ...under("settings", "mode", "stages.candidate", "stages.intern", "monthlyBudgetUsd", "dailyLimit", "personMonthlyUsd", "voiceInput", "feedback", "retentionDays")],
  },
  // modules/agent-access/agent-keys.ts. The key itself is never stored; its last four characters stay in.
  agent_keys: { method: "agentKey.list", page: "Settings", title: "AI agent keys", description: "The keys AI agents use for the project library: label, roles, linked program (connectionId), last use and status. Never the keys themselves. Admins only.", words: "paperclip connection", test: REFUSE, keep: under("items.*", "id", "label", "scope", "connectionId", "programs.*.name", "createdByName", "createdAt", "lastUsedAt", "revokedAt", "status") },
  // modules/test-accounts/test-accounts.ts: lists test accounts only, whoever asks.
  test_accounts: {
    method: "testAccount.list", page: "Test Accounts", title: "Test accounts", description: "Every test account with its status, stage and what it has done so far. Admins only.", words: "practice trial", test: FORCE,
    params: { schedule: { type: "enum", values: ["full_time", "part_time"] }, batch: { type: "text", max: 120 } }, keep: ["total", "counts.*", ...under("items.*", "applicationId", "name", "email", "scheduleId", "program", "appliedOn", "createdBy", "batch", "status", "stage", "internship.startOn", "internship.endOn", "checks.*", "canOpenPortal")],
  },
  // modules/ai-review/ai-review.service.ts (queueStatus). The reason of a review that broke can quote the AI service.
  ai_review_queue: { method: "application.aiQueue", page: "Applications", title: "The AI review queue", description: "How many applications wait for an AI review, how fast it goes, and whether it is running.", words: "scoring progress resume", test: REFUSE, keep: ["worker", "queued", "done", "manual", "perMinute", "etaMinutes", "checkedAt", ...under("processing.*", "applicationId", "name", "step"), ...under("next.*", "applicationId", "name", "waiting"), ...under("recent.*", "applicationId", "name", "status", "score", "recommendation", "completedAt")] },
};
