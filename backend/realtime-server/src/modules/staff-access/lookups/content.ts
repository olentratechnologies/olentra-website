import { CONTENT, FORCE, REFUSE, testPerson, under, type MoreLookup } from "./define";

/** Further lookups about messages, emails, templates, handbooks, assignments, roles, batches, stories and media. */
const PAGE_NUMBER = { type: "int", min: 1, max: 1000 } as const, PAGE_SIZE = { type: "int", min: 1, max: 100 } as const;
const DELIVERY = ["campaignId", "subject", "total", "sent", "queued", "failed", "retrying", "complete", "createdAt", "lastError", "nextRetryAt", "skipped", "failedRecipients"];
const HERO = ["eyebrow", "title", "titleAccent", "tagline", "description", "workMode", "schedule", "imageAlt"];

export const CONTENT_LOOKUPS: Record<string, MoreLookup> = {
  // modules/communications/communications.service.ts (message.list).
  portal_messages: {
    method: "message.list", page: "Applications", title: "Portal messages with one person", words: "conversation chat inbox history reply", test: testPerson("applicationId"),
    description: "The messages between staff and one applicant or intern in the portal, newest first. Emails are not included.",
    params: { applicationId: { type: "id" }, page: PAGE_NUMBER, pageSize: PAGE_SIZE }, required: ["applicationId"],
    keep: [...under("items.*", "id", "applicationId", "senderRole", "subject", "body", "createdOn"), "total", "page", "pageSize"],
  },
  // The same file (notification.list): the caller's own, and reading marks nothing as read.
  notifications: {
    method: "notification.list", page: "Notifications", title: "My dashboard notifications", words: "alerts bell unread", test: REFUSE,
    description: "The staff member's own dashboard notifications, newest first, each with its id and whether it is unread.",
    params: { page: PAGE_NUMBER, pageSize: PAGE_SIZE }, keep: [...under("items.*", "id", "title", "body", "applicationId", "createdOn", "unread"), "total", "page", "pageSize"],
  },
  // modules/communications/communications.service.ts (customEmail.latest and .status): only the caller's own.
  latest_custom_email: {
    method: "customEmail.latest", page: "Custom email", title: "How my last custom email is doing", words: "campaign delivery sent failed bulk", test: REFUSE,
    description: "Delivery of the last custom email or invitation round this staff member sent: how many are sent, waiting and failed, and to whom it failed. Empty when they sent none.", keep: DELIVERY,
  },
  custom_email_status: {
    method: "customEmail.status", page: "Custom email", title: "How one custom email is doing", words: "campaign delivery sent failed bulk", test: REFUSE,
    description: "Delivery of one custom email this staff member sent, by its campaignId (from latest_custom_email or application_invites).", params: { campaignId: { type: "id" } }, required: ["campaignId"], keep: DELIVERY,
  },
  // modules/templates (automatedEmail.list).
  automated_emails: {
    method: "automatedEmail.list", page: "Settings", title: "Automated emails and their text", words: "template wording offer shortlist rejection confirmation", test: CONTENT,
    description: "Every email the portal sends by itself: its id, when it goes out, the subject and text it uses now, the placeholders it can hold and whether staff changed it.",
    keep: under("*", "id", "name", "trigger", "subject", "body", "placeholders", "customized"),
  },
  // modules/public-assignments/public-assignments.ts (publicAssignment.get, .eligible).
  assignment_setup: {
    method: "publicAssignment.get", page: "Public assignments", title: "A public assignment's whole setup", words: "brief criteria deliverables timer test task", test: CONTENT,
    description: "One assignment (assignment_id, starts with PA-): the full instructions, roles, time limit, reminders, second chance, what to hand in, the scoring criteria with their ids, and the checklist.", params: { id: { type: "id" } }, required: ["id"],
    keep: under("assignment", "id", "title", "brief", "programIds", "autoSend", "archived", "acceptLate", "allowChanges", "timer.mode", "timer.hours", "timer.startWithinDays", "reminder.enabled", "reminder.hoursBefore", "reminder.ladder", "secondChance.enabled", "secondChance.hours", "sampleVideo.url", "sampleVideo.caption", "deliverables.*.id", "deliverables.*.label", "deliverables.*.type", "deliverables.*.required", "deliverables.*.hint", "criteria.*.id", "criteria.*.label", "checklist"),
  },
  assignment_eligible: {
    method: "publicAssignment.eligible", page: "Public assignments", title: "Who can still be sent an assignment", words: "waiting not sent applicants test task", test: FORCE,
    description: "The open applicants of an assignment's roles who don't have it yet, newest application first, with their application ids. Narrow it by batch or schedule.",
    params: { assignmentId: { type: "id" }, batch: { type: "text", max: 120 }, schedule: { type: "enum", values: ["full_time", "part_time"] } }, required: ["assignmentId"],
    keep: ["count", "title", ...under("items.*", "applicationId", "name", "email", "program", "status", "appliedOn", "batch", "schedule")],
  },
  // modules/ai-review/assignment-ai.service.ts (publicAssignment.aiQueue).
  assignment_ai_queue: {
    method: "publicAssignment.aiQueue", page: "Public assignments", title: "AI scoring of hand-ins: the queue", words: "ai review waiting stuck rate limit worker", test: REFUSE,
    description: "Whether the AI that scores assignment hand-ins is running, and how many are waiting, done, or need a person.", keep: ["worker", "queued", "done", "manual", ...under("processing.*", "applicationId", "step"), "checkedAt"],
  },
  // modules/programs/programs.service.ts (program.revisions).
  role_history: {
    method: "program.revisions", page: "Internship roles", title: "Published versions of a role's page", words: "revision history rollback track", test: CONTENT,
    description: "Every published revision of one role (role_id): its number, note, date and who published it. Use the number with restore_role_revision.", params: { id: { type: "id" } }, required: ["id"],
    keep: under("items.*", "revision", "note", "publishedAt", "publishedBy"),
  },
  // modules/programs/careers-page.ts (program.careers.get).
  careers_page: {
    method: "program.careers.get", page: "Internship roles", title: "The careers page: draft and versions", words: "website public hero faq why prerequisites revision", test: CONTENT,
    description: "The careers page's own text as its draft says it, whether that differs from the website, and the published revisions with their numbers.",
    keep: [
      "publishedRevision", "hasUnpublishedChanges", ...under("draft.hero", ...HERO), ...under("draft.roles", "eyebrow", "title", "intro"), ...under("draft.why", "title", "intro", "items.*.line1", "items.*.line2", "items.*.art"),
      ...under("draft.prerequisites", "eyebrow", "title", "intro", "items.*.title", "items.*.text", "items.*.icon"), ...under("draft.faq.items.*", "question", "answer"), "draft.contactEmail", ...under("revisions.*", "revision", "note", "publishedAt", "publishedBy"),
    ],
  },
  // modules/lifecycle/batch-welcome.ts (batchWelcome.status). The meeting and the host's account stay in.
  batch_welcome: {
    method: "batchWelcome.status", page: "Offers", title: "A batch's welcome email and first session", words: "orientation kickoff newcomers zoom delivery", test: FORCE,
    description: "For one batch: the first session and note, who accepted an offer, who got the welcome email and whether it arrived, who accepted since, who was left out, and whether Zoom is ready. Admins only.", params: { batch: { type: "text", max: 120 } }, required: ["batch"],
    keep: [
      "batch", ...under("record", "session.title", "session.startsAt", "session.minutes", "note", "sentAt"), ...under("audience.*", "applicationId", "name", "email"), "open.count", "open.latestDeadline", "zoom.ready", "zoom.problem", ...under("newcomers.*", "applicationId", "name", "email"), ...under("leftOut.*", "applicationId", "name", "email"),
      ...under("recipients.*", "applicationId", "name", "email", "round", "stillInAudience", "delivery.status", "delivery.error"), ...under("counts", "total", "sent", "failed", "skipped", "queued", "retrying"), "sessionStarted",
    ],
  },
  // modules/media/media.service.ts (media.list). Its picture links are signed, so they stay in.
  image_library: {
    method: "media.list", page: "Internship roles", title: "The website's image library", words: "media photo picture consent alt", test: REFUSE,
    description: "Every image in the library: its id, what it shows, caption, whether it shows a person and how they consented, and which pages use it. The pictures themselves are on the dashboard page.",
    keep: [...under("items.*", "id", "alt", "caption", "kind", "visibility", "width", "height", "createdAt", "consent.subjectName", "consent.method", "consent.notes", "consent.recordedAt", "usedBy.*.name", "usedBy.*.published"), "max"],
  },
  // modules/invites/applicant-invites.ts (invite.list). It never returns the links.
  application_invites: {
    method: "invite.list", page: "Custom email", title: "Invitations to apply", words: "invite link candidate used expired revoked", test: REFUSE,
    description: "The invites to apply, newest first, each with its id, who it is for, and whether it is active, used, expired or revoked. search narrows it by name or address. The links are never shown.", params: { search: { type: "text", max: 120 } },
    keep: under("*", "id", "source", "email", "name", "campaignId", "createdAt", "sentAt", "expiresAt", "usedAt", "applicationId", "revokedAt", "status"),
  },
};
