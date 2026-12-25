import type { ChangeRule } from "./write-rules";
import { APPLICATION_CHANGES } from "./writes/applications";
import { INTERN_CHANGES } from "./writes/interns";
import { OFFER_CHANGES } from "./writes/offers";
import { CONTENT_CHANGES } from "./writes/content";
import { CONNECTED_CHANGES } from "./writes/connected";
import { SENSITIVE_CHANGES } from "./writes/sensitive";

/**
 * Every change the assistant can prepare, by action name (docs/admin-mcp-server.md). An admin passes
 * every permission check in the portal, so this list is what limits the AI: a command that is not
 * here can't be reached. Before adding one, read its handler end to end, then update
 * tests/unit/staff-write-table.test.ts, which pins this table on purpose.
 */
export const STAFF_CHANGES: Readonly<Record<string, ChangeRule>> = Object.freeze({
  ...APPLICATION_CHANGES, ...INTERN_CHANGES, ...OFFER_CHANGES, ...CONTENT_CHANGES, ...CONNECTED_CHANGES, ...SENSITIVE_CHANGES,
});

/**
 * What staff do in the dashboard only, with the reason the assistant gives. `methods` are the portal
 * commands behind it, so the completeness test can tell "left out on purpose" from "forgotten".
 */
export type DashboardOnly = { title: string; page: string; words: string; why: string; methods: readonly string[] };
export const DASHBOARD_ONLY: readonly DashboardOnly[] = Object.freeze([
  { title: "Set or reset a password, or create a portal account", page: "Staff & Roles, or the person's page", words: "password reset login account credentials", why: "Passwords are only ever typed in the dashboard.", methods: ["staff.create", "staff.resetPassword", "account.createForApplication", "account.resetPassword", "account.changePassword"] },
  { title: "Agent keys and connection secrets", page: "Settings", words: "api key secret token connection", why: "Secret keys are never shown to or handled by the assistant.", methods: ["agentKey.create", "agentKey.revoke", "requestSetup.saveConnection"] },
  { title: "Sign-in, host and meeting links", page: "Attendance, or Test Accounts", words: "join host link meeting sign in portal", why: "These links sign the holder in, so they stay out of the chat.", methods: ["testAccount.portalLink", "batchWelcome.hostLink", "attendance.join", "attendance.standup.join", "publicAssignment.previewToken", "attendance.standups.host", "program.previewToken", "program.careers.previewToken"] },
  { title: "Connect GitHub", page: "Projects", words: "github connect authorise app", why: "GitHub asks for your approval on its own page.", methods: ["github.connect", "github.connectUrl"] },
  { title: "Upload a file or image", page: "Where the file is used", words: "upload file image photo attach resume submit test application", why: "Files can't be sent through this chat. A test application needs a resume file.", methods: ["application.submitTest", "story.setPhoto"] },
  { title: "Export to a file", page: "The page you want to export", words: "export download csv excel", why: "Exports download in your browser.", methods: ["activity.export", "team.export"] },
  { title: "See who is online now, or one intern's activity timeline", page: "Live activity", words: "online now live timeline watching", why: "Opening it is recorded, so it is only opened by you.", methods: ["activity.live", "activity.timeline"] },
  { title: "Get a new invite link to copy", page: "Custom email", words: "invite link renew reissue copy", why: "Invite links are never shown in this chat. Press New link beside the invite; the old link stops working.", methods: ["invite.reissue"] },
  { title: "Browse GitHub accounts, repositories or all Slack members", page: "Projects, or Slack", words: "github repositories accounts slack members list", why: "These lists are read live from GitHub or Slack.", methods: ["github.accounts", "github.repositories", "slack.list"] },
  { title: "The assistant's own settings", page: "Settings", words: "assistant limits budget switch changes on off", why: "The assistant can't change its own limits.", methods: ["staffAssistantSettings.save"] },
]);
