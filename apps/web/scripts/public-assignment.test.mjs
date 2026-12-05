import test from "node:test";
import assert from "node:assert/strict";
import { ASSIGNMENT_TOKEN_RE, DEFAULT_PUBLIC_DELIVERABLES, countdownText, handInProblem, hoursLabel, linkErrorMessage, publicAssignmentStatus } from "../src/lib/intern/public-assignment.mjs";
import { describeAudit } from "../src/lib/intern/audit-labels.mjs";

const fields = DEFAULT_PUBLIC_DELIVERABLES;
const good = { repoUrl: "https://github.com/ana/3d-site", liveUrl: "https://ana-3d.vercel.app" };

test("hand-ins are checked like the service checks them", () => {
  assert.equal(handInProblem(good, fields), "");
  assert.equal(handInProblem({ ...good, videoUrl: "" }, fields), "");
  assert.equal(handInProblem({ liveUrl: good.liveUrl }, fields), "Add your github repository.");
  assert.match(handInProblem({ ...good, repoUrl: "https://gitlab.com/ana/site" }, fields), /must point to a repository/);
  assert.match(handInProblem({ ...good, repoUrl: "https://github.com/ana" }, fields), /must point to a repository/);
  assert.match(handInProblem({ ...good, liveUrl: "https://github.com/ana/site" }, fields), /deployed site/);
  assert.match(handInProblem({ ...good, liveUrl: "http://ana.example" }, fields), /https/);
  assert.match(handInProblem({ ...good, liveUrl: "not a link" }, fields), /isn't a valid link/);
  assert.match(handInProblem({ ...good, notes: "x".repeat(3001) }, fields), /3,000/);
});

test("countdown, labels and link errors", () => {
  assert.equal(countdownText(3 * 3600_000 + 4 * 60_000 + 5_000), "03:04:05");
  assert.equal(countdownText(2 * 86_400_000 + 3 * 3600_000 + 10 * 60_000), "2d 03h 10m");
  assert.equal(countdownText(-(2 * 3600_000 + 5 * 60_000)), "2h 5m");
  assert.equal(hoursLabel(24), "24 hours");
  assert.equal(hoursLabel(96), "4 days");
  assert.ok(ASSIGNMENT_TOKEN_RE.test("a".repeat(43)));
  assert.ok(!ASSIGNMENT_TOKEN_RE.test("short"));
  assert.equal(linkErrorMessage({ code: "NOT_FOUND" }).title, "This link doesn’t work");
  assert.equal(linkErrorMessage({ code: "RATE_LIMITED" }).title, "Too many tries");
  assert.equal(linkErrorMessage({}).title, "We couldn’t open your assignment");
  assert.equal(publicAssignmentStatus({ review: { decision: "Qualified" } }), "Reviewed");
});

test("public assignment changes read as sentences in the audit log", () => {
  assert.equal(describeAudit({ action: "publicAssignment.sent", detail: { title: "3D site" } }), "Sent the public assignment “3D site”");
  assert.equal(describeAudit({ action: "publicAssignment.reviewed", detail: { title: "3D site", decision: "Qualified", total: 24, max: 30 } }), "Reviewed “3D site”: Qualified (24/30)");
  assert.equal(describeAudit({ action: "publicAssignment.extended", detail: { title: "3D site", hours: 24 } }), "Gave 24 more hours on “3D site”");
  assert.equal(describeAudit({ action: "publicAssignment.saved", detail: { title: "3D site", fields: ["brief", "timer"] } }), "Edited the public assignment “3D site” (brief, timer)");
});
