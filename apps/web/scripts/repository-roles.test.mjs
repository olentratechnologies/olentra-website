import assert from "node:assert/strict";
import test from "node:test";
import { REPOSITORY_ROLES, ROLE_CAPABILITIES, accessStatus, accessSummary, canHaveCapability, effectiveAccess, endDatePresets, invitationPermission, isElevated, roleFromGithub, untilLabel } from "../src/lib/intern/repository-roles.mjs";

const today = "2026-12-02";
const link = (extra = {}) => ({ id: "L", kind: "repository", url: "https://github.com/o/r", github: { installed: true, ownerType: "Organization" }, access: {}, ...extra });
const member = { id: "a1", name: "Asha", githubAccount: { login: "asha" } };

test("roles run from Read to Admin, and only Maintain and Admin are elevated", () => {
  assert.deepEqual(REPOSITORY_ROLES.map(role => role.name), ["Read", "Triage", "Write", "Maintain", "Admin"]);
  assert.deepEqual(REPOSITORY_ROLES.filter(role => isElevated(role.key)).map(role => role.key), ["maintain", "admin"]);
  assert.equal(invitationPermission("pull"), "read");
  assert.equal(invitationPermission("push"), "write");
  assert.equal(roleFromGithub("write"), "push");
  assert.equal(roleFromGithub("none"), null);
  const readCan = ROLE_CAPABILITIES.filter(capability => canHaveCapability("pull", capability)).length;
  const adminCan = ROLE_CAPABILITIES.filter(capability => canHaveCapability("admin", capability)).length;
  assert.equal(readCan, 2);
  assert.equal(adminCan, ROLE_CAPABILITIES.length);
});

test("an intern's role comes from their override, then the repository default, then Write", () => {
  assert.equal(effectiveAccess(link(), "a1", today).role, "push");
  assert.equal(effectiveAccess(link({ role: "pull" }), "a1", today).role, "pull");
  const own = effectiveAccess(link({ role: "pull", overrides: { a1: { role: "maintain" } } }), "a1", today);
  assert.equal(own.role, "maintain");
  assert.equal(own.inherited, false);
  // GitHub gives Write on a personal account's repositories, whatever is chosen.
  assert.equal(effectiveAccess(link({ role: "pull", github: { installed: true, ownerType: "User" } }), "a1", today).githubRole, "push");
  // The end date is the last day with access.
  assert.equal(effectiveAccess(link({ overrides: { a1: { until: today } } }), "a1", today).active, true);
  assert.equal(effectiveAccess(link({ overrides: { a1: { until: "2026-12-01" } } }), "a1", today).ended, true);
  assert.equal(effectiveAccess(link({ members: ["a2"] }), "a1", today).forIntern, false);
});

test("the dashboard badge follows what GitHub has done", () => {
  // What the GitHub sync records always carries source "github".
  const status = (entry, extra = {}, who = member) => accessStatus({ link: link(extra), member: who, entry: { source: "github", ...entry }, today, automatic: true });
  assert.equal(status({}, {}, { id: "a1" }).kind, "waiting");
  assert.equal(status({}).kind, "pending");
  assert.equal(status({ status: "invited", role: "push" }).kind, "invited");
  assert.equal(status({ status: "invited", role: "push" }, { role: "pull" }).kind, "applying");
  assert.equal(status({ status: "granted", role: "push" }).kind, "granted");
  assert.equal(status({ status: "granted", role: "push" }, { role: "triage" }).label, "Updating role…");
  assert.equal(status({ status: "granted", role: "push", actualRole: "admin" }).kind, "mismatch");
  assert.equal(status({ status: "granted", role: "push", actualRole: "none" }).kind, "removed");
  assert.equal(status({ status: "pending", error: "boom" }).kind, "failed");
  assert.equal(status({ status: "granted", role: "admin", handAdded: true }, { role: "pull" }).kind, "granted");
  assert.equal(status({ status: "granted", role: "push" }, { overrides: { a1: { paused: true } } }).kind, "pausing");
  assert.equal(status({ status: "pending" }, { overrides: { a1: { paused: true } } }).kind, "paused");
  assert.equal(status({ status: "pending" }, { overrides: { a1: { until: "2026-11-30" } } }).kind, "ended");
  // Repositories tracked by hand show what staff ticked.
  assert.equal(accessStatus({ link: link(), member, entry: { status: "granted" }, today, automatic: false }).kind, "granted");
  // Where the dashboard manages access, a note made by hand doesn't count: GitHub's answer does.
  assert.equal(accessStatus({ link: link(), member: { id: "a1" }, entry: { status: "granted" }, today, automatic: true }).kind, "waiting");
  assert.equal(accessStatus({ link: link({ role: "admin" }), member, entry: { status: "granted" }, today, automatic: true }).kind, "pending");
  const summary = accessSummary([status({ status: "granted", role: "push" }), status({ status: "invited", role: "push" }), status({ status: "pending" }, { overrides: { a1: { paused: true } } })]);
  assert.deepEqual(summary, { total: 3, active: 1, waiting: 1, off: 1, problems: 0 });
});

test("end dates read naturally and offer the internship's end first", () => {
  assert.equal(untilLabel("2027-01-12", today), "Until 12 Jan 2027");
  assert.equal(untilLabel(today, today), "Last day today");
  assert.equal(untilLabel("2026-11-03", today), "Ended 3 Nov 2026");
  assert.equal(untilLabel(null, today), "");
  assert.deepEqual(endDatePresets(today, "2027-02-28").map(preset => preset.label), ["Internship end", "1 week", "2 weeks", "1 month"]);
  assert.equal(endDatePresets(today, "2026-01-01")[0].label, "1 week");
  assert.equal(endDatePresets(today)[0].value, "2026-12-09");
});
