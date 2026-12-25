import test from "node:test";
import assert from "node:assert/strict";
import { AUDIT_FILTERS, describeAudit } from "../src/lib/intern/audit-labels.mjs";

test("audit rows read as plain sentences, with a fallback for unknown actions", () => {
  assert.equal(describeAudit({ action: "application.status", detail: { from: "Applied", to: "Shortlisted" } }), "Moved an application from Applied to Shortlisted");
  assert.equal(describeAudit({ action: "certificate.issued", detail: { certificateNumber: "OLENTRA-1" } }), "Issued certificate OLENTRA-1");
  assert.equal(describeAudit({ action: "staff.create" }), "Created a staff account");
  assert.equal(describeAudit({ action: "something.new" }), "something.new");
  assert.equal(describeAudit(null), "Change");
});

test("repository access changes and the GitHub sync read as sentences", () => {
  assert.equal(describeAudit({ action: "project.link.overrides", detail: { label: "API", applicationIds: ["a", "b"], change: { role: "pull" } } }), "Repository access for 2 interns on API: set to Read");
  assert.equal(describeAudit({ action: "project.link.overrides", detail: { applicationIds: ["a"], change: { paused: true, until: "2027-01-12" } } }), "Repository access for 1 intern: paused, given access until 12 Jan 2027");
  assert.equal(describeAudit({ action: "project.link.overrides", detail: { label: "API", applicationIds: ["a"], change: { reset: true } } }), "Reset repository access for 1 intern on API to the default");
  assert.equal(describeAudit({ action: "github.roleChanged", detail: { login: "asha", from: "push", to: "pull" } }), "Changed @asha from Write to Read");
  assert.equal(describeAudit({ action: "github.revoked", detail: { login: "asha", reason: "ended" } }), "Removed access for @asha: end date passed");
  assert.equal(describeAudit({ action: "github.invited", detail: { login: "asha", role: "triage" } }), "Invited @asha with Triage access");
  assert.equal(describeAudit({ action: "github.accountEnabled", detail: { account: "olentra-technologies" } }), "Switched on the GitHub account olentra-technologies for internships");
  assert.equal(describeAudit({ action: "project.link.members", detail: { label: "vasudha-hotel", added: ["a", "b"], role: "pull" } }), "Gave 2 interns Read access to vasudha-hotel");
  assert.equal(describeAudit({ action: "project.link.members", detail: { label: "Notes", removed: ["a"] } }), "Removed 1 intern from Notes");
  assert.equal(describeAudit({ action: "project.link.members", detail: { label: "Notes", added: ["a"], removed: ["b"] } }), "Gave 1 intern access to Notes; removed 1 intern from Notes");
  assert.equal(describeAudit({ action: "github.accountDisabled", detail: { account: "olentratechnologies" } }), "Switched off the GitHub account olentratechnologies for internships");
  assert.equal(describeAudit({ action: "github.accountLinked", detail: { login: "svg-Adnan", previous: null } }), "Linked the GitHub account @svg-Adnan to an intern");
  assert.equal(describeAudit({ action: "github.accountUnlinked", detail: { login: "svg-Adnan" } }), "Unlinked the GitHub account @svg-Adnan from an intern");
});

test("Slack links, unlinks and ignores read as sentences, and integrations have a filter", () => {
  assert.equal(describeAudit({ action: "slack.linked", detail: { slackUserId: "U01", by: "email" } }), "Linked an intern to their Slack account by matching emails");
  assert.equal(describeAudit({ action: "slack.linked", detail: { slackUserId: "U01", by: "staff" } }), "Linked a Slack account to an intern");
  assert.equal(describeAudit({ action: "slack.linked", detail: { slackUserId: "U02", by: "staff", replaced: "U01" } }), "Linked a different Slack account to an intern");
  assert.equal(describeAudit({ action: "slack.unlinked", detail: { slackUserId: "U01" } }), "Unlinked a Slack account from an intern");
  assert.equal(describeAudit({ action: "slack.ignored" }), "Ignored a Slack member on the Unmatched list");
  assert.equal(describeAudit({ action: "slack.unignored" }), "Stopped ignoring a Slack member");
  // Rows name the intern and the Slack account when the server recorded them.
  assert.equal(describeAudit({ action: "slack.linked", detail: { name: "Farah Formal", slackName: "farah", by: "email" } }), "Linked Farah Formal to their Slack account (farah) by matching emails");
  assert.equal(describeAudit({ action: "slack.linked", detail: { name: "Rahul Kumar", slackName: "Rahul K", by: "staff" } }), "Linked Rahul Kumar to a Slack account (Rahul K)");
  assert.equal(describeAudit({ action: "slack.unlinked", detail: { name: "Farah Formal", slackName: "farah" } }), "Unlinked Farah Formal from their Slack account (farah)");
  assert.equal(describeAudit({ action: "slack.ignored", detail: { slackName: "Zed" } }), "Ignored Zed on the Unmatched list");
  assert.ok(AUDIT_FILTERS.some(filter => filter.id === "integrations"));
});

test("Slack channels, user groups and access rules read as sentences", () => {
  // The sync adds and removes people (signed "Slack sync"), saying why when it can.
  assert.equal(describeAudit({ action: "slack.channelAdded", detail: { name: "Asha Rao", slackUserId: "U01", slackName: "asha", channel: "#interns", why: "rule" } }), "Added Asha Rao to #interns (access rule)");
  assert.equal(describeAudit({ action: "slack.channelAdded", detail: { name: "Asha Rao", channel: "#design", why: "manual" } }), "Added Asha Rao to #design (added by hand)");
  assert.equal(describeAudit({ action: "slack.channelAdded", detail: { name: "", slackName: "asha", channel: "#interns" } }), "Added asha to #interns");
  assert.equal(describeAudit({ action: "slack.channelRemoved", detail: { name: "Asha Rao", channel: "#interns" } }), "Took Asha Rao out of #interns");
  assert.equal(describeAudit({ action: "slack.groupAdded", detail: { name: "Asha Rao", group: "@engineers" } }), "Added Asha Rao to @engineers");
  assert.equal(describeAudit({ action: "slack.groupRemoved", detail: {} }), "Took an intern out of a Slack user group");
  // Admins' changes.
  assert.equal(describeAudit({ action: "slack.ruleSaved", detail: { name: "Engineers", created: true, channels: ["#engineering"], groups: ["@engineers"] } }), "Created the Slack access rule “Engineers” (#engineering and @engineers)");
  assert.equal(describeAudit({ action: "slack.ruleSaved", detail: { name: "Every intern", created: false, channels: ["#a", "#b", "#c", "#d"], groups: ["@e"] } }), "Edited the Slack access rule “Every intern” (#a, #b, #c and 2 more)");
  assert.equal(describeAudit({ action: "slack.ruleSaved", detail: { name: "Alumni", created: false, channels: [], groups: [] } }), "Edited the Slack access rule “Alumni”");
  assert.equal(describeAudit({ action: "slack.ruleDeleted", detail: { name: "Engineers" } }), "Deleted the Slack access rule “Engineers”");
  assert.equal(describeAudit({ action: "slack.channelCreated", detail: { channel: "#mentors", private: true } }), "Created the private Slack channel #mentors");
  assert.equal(describeAudit({ action: "slack.channelCreated", detail: { channel: "#batch-3", private: false } }), "Created the Slack channel #batch-3");
  assert.equal(describeAudit({ action: "slack.groupCreated", detail: { group: "@batch-3", name: "Batch 3" } }), "Created the Slack user group @batch-3 (Batch 3)");
  assert.equal(describeAudit({ action: "slack.groupCreated", detail: {} }), "Created the Slack user group");
  assert.equal(describeAudit({ action: "slack.accessAdded", detail: { name: "Dina Dev", channel: "#mentors" } }), "Added Dina Dev to #mentors by hand");
  assert.equal(describeAudit({ action: "slack.accessRemoved", detail: { name: "Farah Formal", group: "@engineers" } }), "Took Farah Formal out of @engineers by hand");
});

test("Slack invite emails and invite settings read as sentences, without the link", () => {
  assert.equal(describeAudit({ action: "slack.inviteSent", detail: { name: "Asha Rao", email: "asha@example.com", auto: false } }), "Emailed the Slack invite to Asha Rao");
  assert.equal(describeAudit({ action: "slack.inviteSent", detail: { name: "", email: "asha@example.com", auto: true } }), "Emailed the Slack invite to asha@example.com (automatic)");
  assert.equal(describeAudit({ action: "slack.inviteSent", detail: {} }), "Emailed the Slack invite to an intern");
  assert.equal(describeAudit({ action: "slack.settingsSaved", detail: { linkChanged: true, linkRemoved: false, expiresOn: "2027-01-02", autoInvite: false, autoInviteChanged: false } }), "Saved a new Slack invite link (works until 2 Jan 2027)");
  assert.equal(
    describeAudit({ action: "slack.settingsSaved", detail: { linkChanged: true, linkRemoved: false, expiresOn: "2027-01-02", autoInvite: true, autoInviteChanged: true } }),
    "Saved a new Slack invite link (works until 2 Jan 2027) and turned on automatic Slack invite emails",
  );
  assert.equal(describeAudit({ action: "slack.settingsSaved", detail: { linkChanged: true, linkRemoved: true, expiresOn: null, autoInvite: false, autoInviteChanged: true } }), "Removed the Slack invite link and turned off automatic Slack invite emails");
  assert.equal(describeAudit({ action: "slack.settingsSaved", detail: { linkChanged: false, linkRemoved: false, expiresOn: "2026-12-20", autoInvite: true, autoInviteChanged: true } }), "Turned on automatic Slack invite emails");
  assert.equal(describeAudit({ action: "slack.settingsSaved", detail: { linkChanged: false, linkRemoved: false, expiresOn: "2026-12-20", autoInvite: false, autoInviteChanged: false } }), "Saved the Slack invite settings (link works until 20 Dec 2026)");
  assert.equal(describeAudit({ action: "slack.settingsSaved", detail: {} }), "Saved the Slack invite settings");
});

test("Slack messages, offboarding and approvals read as sentences", () => {
  assert.equal(describeAudit({ action: "slack.removalsApproved", detail: { count: 34 } }), "Approved a paused wave of 34 removals from the Slack channels and groups the portal added");
  assert.equal(describeAudit({ action: "slack.welcomeSent", detail: { name: "Asha Rao", slackUserId: "U01" } }), "Sent the Slack welcome message to Asha Rao");
  assert.equal(describeAudit({ action: "slack.farewellSent", detail: { name: "Meera Iyer", slackUserId: "U02" } }), "Sent the Slack farewell message to Meera Iyer");
  assert.equal(describeAudit({ action: "slack.messageSent", detail: { kind: "dm", recipients: 12, preview: "Hi {firstName}, the stand-up moves to 11 today." } }), "Messaged 12 people on Slack: “Hi {firstName}, the stand-up moves to 11 today.”");
  assert.equal(describeAudit({ action: "slack.messageSent", detail: { kind: "dm", recipients: 1, preview: "" } }), "Messaged 1 person on Slack");
  assert.equal(describeAudit({ action: "slack.messageSent", detail: { kind: "channel", channel: "#interns", preview: "x".repeat(120) } }), `Posted in #interns: “${"x".repeat(79)}…”`);
  assert.equal(describeAudit({ action: "slack.messagesSaved", detail: { welcome: true, farewell: false } }), "Saved the Slack welcome and farewell messages (welcome on, farewell off)");
  assert.equal(describeAudit({ action: "slack.kept", detail: { name: "Hariharan M", slackUserId: "U03", slackName: "hari" } }), "Kept Hariharan M in Slack on purpose after their internship");
  assert.equal(describeAudit({ action: "slack.unkept", detail: { name: "", slackName: "hari" } }), "Stopped keeping hari in Slack on purpose");
  assert.equal(describeAudit({ action: "slack.unlinked", detail: { name: "Farah Formal", slackName: "farah", removals: 3 } }), "Unlinked Farah Formal from their Slack account (farah); the portal takes that account out of the 3 channels and groups it added");
  assert.equal(describeAudit({ action: "slack.unlinked", detail: { name: "Farah Formal", slackName: "farah", removals: 0 } }), "Unlinked Farah Formal from their Slack account (farah)");
});

test("staff opening, exporting or configuring intern activity reads as sentences", () => {
  assert.equal(describeAudit({ action: "activity.viewed", detail: {} }), "Opened live intern activity");
  assert.equal(describeAudit({ action: "activity.viewed", detail: { testMode: true } }), "Opened live intern activity (Test mode)");
  assert.equal(describeAudit({ action: "activity.timelineViewed", detail: { name: "Asha Rao" } }), "Viewed Asha Rao’s portal activity");
  assert.equal(describeAudit({ action: "activity.timelineViewed", detail: {} }), "Viewed an intern’s portal activity");
  assert.equal(describeAudit({ action: "activity.exported", detail: { kind: "events", from: "2026-11-26", to: "2026-12-02", rows: 314 } }), "Exported intern activity (activity log, 2026-11-26 to 2026-12-02, 314 rows)");
  assert.equal(describeAudit({ action: "activity.exported", detail: { kind: "summary", from: "2026-12-01", to: "2026-12-02", rows: 1, truncated: true } }), "Exported intern activity (per-intern summary, 2026-12-01 to 2026-12-02, 1 row, cut at 10,000)");
  assert.equal(describeAudit({ action: "activity.settingsChanged", detail: { from: 90, to: 30 } }), "Changed how long intern activity is kept from 90 to 30 days");
});

test("project library automation reads as sentences", () => {
  assert.equal(describeAudit({ action: "assignment.approved", detail: { started: 3, skipped: 1, automatic: true } }), "Automatically started 3 library assignments (1 skipped)");
  assert.equal(describeAudit({ action: "assignment.approved", detail: { started: 1 } }), "Started 1 library assignment");
  assert.equal(describeAudit({ action: "automation.saved", detail: { switched: "on" } }), "Turned on automatic project assignment");
  assert.equal(describeAudit({ action: "automation.saved", detail: {} }), "Changed the project automation rules");
  assert.equal(describeAudit({ action: "automation.ranNow", detail: { status: "done", assigned: 2 } }), "Ran the project automation sweep (2 assigned)");
});

test("changes made through the dashboard assistant read as sentences", () => {
  const change = detail => describeAudit({ action: "staffAssistant.change", detail });
  assert.equal(change({ change: "Reject applications", result: "done", asked: "approve", people: 12 }), "Made a change through the assistant: Reject applications (12 people), approved on a card");
  assert.equal(change({ change: "Bookmark applications", result: "done", asked: "now", people: 1, test: true }), "Made a change through the assistant: Bookmark applications (Test mode)");
  assert.equal(change({ change: "Erase an applicant", result: "declined", asked: "typed", people: 1 }), "Declined a change the assistant prepared: Erase an applicant");
  assert.equal(describeAudit({ action: "staffAssistant.settings.saved", detail: { mode: "on", who: "admins", monthlyBudgetUsd: 20, dailyLimit: 60, changes: "test" } }), "Set the dashboard assistant to on for admins (budget US$20 a month, 60 questions a day), changes for test accounts only");
});
