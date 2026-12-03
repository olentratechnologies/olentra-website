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

test("staff opening, exporting or configuring intern activity reads as sentences", () => {
  assert.equal(describeAudit({ action: "activity.viewed", detail: {} }), "Opened live intern activity");
  assert.equal(describeAudit({ action: "activity.viewed", detail: { testMode: true } }), "Opened live intern activity (Test mode)");
  assert.equal(describeAudit({ action: "activity.timelineViewed", detail: { name: "Asha Rao" } }), "Viewed Asha Rao’s portal activity");
  assert.equal(describeAudit({ action: "activity.timelineViewed", detail: {} }), "Viewed an intern’s portal activity");
  assert.equal(describeAudit({ action: "activity.exported", detail: { kind: "events", from: "2026-11-26", to: "2026-12-02", rows: 314 } }), "Exported intern activity (activity log, 2026-11-26 to 2026-12-02, 314 rows)");
  assert.equal(describeAudit({ action: "activity.exported", detail: { kind: "summary", from: "2026-12-01", to: "2026-12-02", rows: 1, truncated: true } }), "Exported intern activity (per-intern summary, 2026-12-01 to 2026-12-02, 1 row, cut at 10,000)");
  assert.equal(describeAudit({ action: "activity.settingsChanged", detail: { from: 90, to: 30 } }), "Changed how long intern activity is kept from 90 to 30 days");
});
