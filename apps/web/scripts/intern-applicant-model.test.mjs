import test from "node:test";
import assert from "node:assert/strict";
import {
  APPLICATION_STATUSES, applicantTabs, canQuickDecide, isGithub, neighbours, readTab, safeUrl, stageOf, statusDisabled, timeline,
} from "../src/lib/intern/applicant-model.mjs";

test("the stage tracker follows the status, and closed applications keep how far they got", () => {
  assert.deepEqual(stageOf("Shortlisted"), { index: 2, closed: false, closedLabel: "", reached: 2 });
  assert.equal(stageOf("Joined").index, 4);
  const rejected = stageOf("Rejected", [{ title: "Application received" }, { title: "Moved to Under Review" }, { title: "Moved to Shortlisted" }]);
  assert.deepEqual(rejected, { index: -1, closed: true, closedLabel: "Not selected", reached: 2 });
  assert.equal(stageOf("Withdrawn", []).reached, 0);
  assert.equal(stageOf("Declined").closedLabel, "Declined the offer");
});

test("status picker rules match the server", () => {
  const allowed = (current, isAdmin) => APPLICATION_STATUSES.filter((value) => !statusDisabled(value, current, isAdmin));
  assert.deepEqual(allowed("Applied", false), ["Applied", "Under Review", "Shortlisted"]);
  assert.deepEqual(allowed("Selected", false), ["Applied", "Under Review", "Shortlisted", "Selected"], "a reviewer keeps the current status visible");
  assert.deepEqual(allowed("Applied", true), ["Applied", "Under Review", "Shortlisted", "Selected", "Rejected", "Declined", "Withdrawn"], "Joined only comes from onboarding");
  assert.deepEqual(allowed("Joined", true), ["Joined"]);
  assert.equal(canQuickDecide("Under Review", true), true);
  assert.equal(canQuickDecide("Selected", true), false);
  assert.equal(canQuickDecide("Under Review", false), false, "only admins make final decisions, as the server requires");
});

test("tabs depend on the role, and ?tab= picks one", () => {
  assert.deepEqual(applicantTabs({ isAdmin: true, canReview: true, canProjects: true }).map((tab) => tab.id), ["overview", "decision", "notes", "projects", "activity", "admin"]);
  assert.deepEqual(applicantTabs({}).map((tab) => tab.id), ["overview", "notes", "activity"]);
  assert.equal(applicantTabs({ notes: 3 }).find((tab) => tab.id === "notes").count, 3);
  const tabs = applicantTabs({ canReview: true });
  assert.equal(readTab("?tab=notes", tabs), "notes");
  assert.equal(readTab("?tab=application", tabs), "decision", "older links to the Application tab still work");
  assert.equal(readTab("?tab=admin", tabs), "overview", "a tab this role doesn't have falls back");
});

test("the timeline merges status changes and emails, oldest first", () => {
  const { events, current } = timeline(
    [{ title: "Application received", date: "2026-12-01T10:00:00Z" }, { title: "Moved to Shortlisted", date: "2026-12-03T10:00:00Z" }],
    [{ id: "e1", label: "You've been shortlisted", to: "a@example.com", at: "2026-12-03T10:01:00Z", status: "sent" }, { id: "e0", label: "Application received", to: "a@example.com", at: "2026-12-01T10:01:00Z", status: "failed", error: "mailbox full" }],
  );
  assert.deepEqual(events.map((event) => event.kind), ["status", "email", "status", "email"]);
  assert.equal(current, 2, "the latest status change is current, not the email after it");
  assert.equal(events[1].title, "Email failed: Application received");
  assert.match(events[1].detail, /mailbox full/);
  assert.deepEqual(timeline(undefined, undefined), { events: [], current: -1 });
});

test("previous / next follow the list the reviewer came from", () => {
  const browse = { ids: ["a", "b", "c"], href: "/intern/dashboard/applications?schedule=all&status=Applied" };
  assert.deepEqual(neighbours(browse, "b"), { prev: "a", next: "c", position: 2, total: 3, href: browse.href });
  assert.equal(neighbours(browse, "a").prev, null);
  assert.equal(neighbours(browse, "z"), null);
  assert.equal(neighbours({ ids: ["a"], href: "https://evil.example" }, "a").href, "/intern/dashboard/applications", "only links back into Applications");
  assert.equal(neighbours(null, "a"), null);
});

test("links typed by applicants are only shown when they are http(s)", () => {
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(safeUrl("https://github.com/asha"), "https://github.com/asha");
  assert.equal(safeUrl("not a url"), null);
  assert.equal(isGithub("https://www.github.com/asha"), true);
  assert.equal(isGithub("https://gitlab.com/asha"), false);
});
