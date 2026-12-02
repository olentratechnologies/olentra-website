import test from "node:test";
import assert from "node:assert/strict";
import { describeAudit } from "../src/lib/intern/audit-labels.mjs";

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
});
