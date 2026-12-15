import test from "node:test";
import assert from "node:assert/strict";
import { civilDay, daysUntil, dueLabel, filterTasks, greeting, homeKpis, internshipProgress, nextSteps, taskSummary } from "../src/lib/intern/portal-home-model.mjs";

// 8 Dec 2026, 10:30 IST.
const NOW = Date.parse("2026-12-08T05:00:00Z");

test("civil day and greeting use India time", () => {
  assert.equal(civilDay(Date.parse("2026-12-08T20:00:00Z")), "2026-12-09");
  assert.equal(greeting(NOW), "Good morning");
  assert.equal(greeting(Date.parse("2026-12-08T09:00:00Z")), "Good afternoon");
  assert.equal(greeting(Date.parse("2026-12-08T13:00:00Z")), "Good evening");
});

test("internship progress before, during and after", () => {
  assert.equal(internshipProgress({}), null);
  const upcoming = internshipProgress({ offer: { startOn: "2026-12-18", endOn: "2027-02-17" } }, NOW);
  assert.equal(upcoming.phase, "upcoming");
  assert.equal(upcoming.daysUntilStart, 10);
  assert.equal(upcoming.percent, 0);
  const running = internshipProgress({ intern: { startOn: "2026-12-01", endOn: "2026-12-30", status: "Active" } }, NOW);
  assert.equal(running.phase, "running");
  assert.equal(running.totalDays, 30);
  assert.equal(running.elapsedDays, 8);
  assert.equal(running.remainingDays, 22);
  assert.equal(running.percent, 27);
  const ended = internshipProgress({ intern: { startOn: "2026-10-01", endOn: "2026-11-30", status: "Completed" } }, NOW);
  assert.equal(ended.phase, "ended");
  assert.equal(ended.percent, 100);
  assert.equal(internshipProgress({ offer: { startOn: "2026-12-10", endOn: "2026-12-01" } }), null);
});

test("task summary ranks changes requested, then overdue, then in progress, then by due date", () => {
  const tasks = [
    { id: "a", title: "A", status: "Todo", dueOn: "2026-12-20" },
    { id: "b", title: "B", status: "In progress", dueOn: "2026-12-15" },
    { id: "c", title: "C", status: "Changes requested", dueOn: "2026-12-30" },
    { id: "d", title: "D", status: "Todo", dueOn: "2026-12-05" },
    { id: "e", title: "E", status: "Approved" },
    { id: "f", title: "F", status: "Under review" },
    { id: "g", title: "G", status: "Todo" },
  ];
  const summary = taskSummary(tasks, NOW);
  assert.deepEqual(summary.upNext.map((task) => task.id), ["c", "d", "b", "a", "g"]);
  assert.equal(summary.overdue, 1);
  assert.equal(summary.approved, 1);
  assert.equal(summary.approvedPercent, 14);
  assert.equal(taskSummary([], NOW).approvedPercent, 0);
});

test("due labels", () => {
  assert.equal(dueLabel("2026-12-08", NOW), "Due today");
  assert.equal(dueLabel("2026-12-09", NOW), "Due tomorrow");
  assert.equal(dueLabel("2026-12-13", NOW), "Due in 5 days");
  assert.equal(dueLabel("2026-12-07", NOW), "1 day overdue");
  assert.equal(dueLabel("2026-12-05", NOW), "3 days overdue");
  assert.equal(dueLabel("", NOW), "");
  assert.equal(daysUntil(null), null);
});

test("next steps: an offer waiting, then onboarding", () => {
  const offerSteps = nextSteps({ my: { offer: { expiresOn: new Date(NOW + 30 * 3_600_000).toISOString() } }, journey: { pending: true, offerHref: "/x" } }, NOW);
  assert.equal(offerSteps[0].id, "offer");
  assert.equal(offerSteps[0].tone, "warning");
  assert.match(offerSteps[0].detail, /30 more hours/);
  const onboarding = nextSteps({ my: { onboarding: { status: "Submitted" }, application: { status: "Selected" } }, journey: { accepted: true } }, NOW);
  assert.deepEqual(onboarding.map((step) => [step.id, step.tone]), [["onboarding", "green"]]);
});

test("next steps for an active intern, handbook first", () => {
  const my = { application: { status: "Joined" }, intern: { status: "Active" }, tasks: [{ status: "Changes requested" }, { status: "Todo", dueOn: "2026-12-01" }] };
  const steps = nextSteps({
    my, journey: { accepted: true },
    handbook: { pending: 1, locked: true, next: { title: "Intern Handbook", status: "Not opened" } },
    worklog: { current: null }, checkin: { current: { id: 1 } }, standards: { policy: {} }, repository: { stage: "connect", project: { name: "Portal" } },
  }, NOW);
  assert.deepEqual(steps.map((step) => step.id), ["handbook", "changes", "overdue", "github", "worklog"]);
  assert.equal(steps[0].tone, "danger");
  assert.deepEqual(nextSteps({}, NOW), []);
});

test("home numbers change once the internship starts", () => {
  const before = homeKpis({ my: { application: { status: "Selected", appliedOn: "2026-11-01" }, offer: { startOn: "2026-12-18", endOn: "2027-02-17" }, messages: [1, 2] } }, NOW);
  assert.deepEqual(before.map((kpi) => kpi.id), ["status", "applied", "start", "updates"]);
  assert.equal(before[2].value, 10);
  const offer = homeKpis({ my: { application: { status: "Selected" }, offer: { status: "Sent", expiresOn: new Date(NOW + 2.5 * 86_400_000).toISOString() } } }, NOW);
  assert.equal(offer[3].id, "offer");
  assert.equal(offer[3].value, 3);
  const during = homeKpis({ my: { application: { status: "Joined" }, intern: { status: "Active", startOn: "2026-12-01", endOn: "2026-12-30" }, tasks: [{ status: "Approved" }, { status: "Todo" }], submissions: [{ status: "Submitted" }] }, attendancePercent: 80 }, NOW);
  assert.deepEqual(during.map((kpi) => kpi.value), [1, 1, 80, 22]);
  assert.equal(during[0].percent, 50);
});

test("project task tabs: counts, working order and unknown tabs", () => {
  const tasks = [
    { id: "a", title: "A", status: "Approved", dueOn: "2026-12-01" },
    { id: "b", title: "B", status: "Under review", dueOn: "2026-12-02" },
    { id: "c", title: "C", status: "Todo", dueOn: "2026-12-20" },
    { id: "d", title: "D", status: "Changes requested", dueOn: "2026-12-30" },
    { id: "e", title: "E", status: "Todo", dueOn: "2026-12-03" },
  ];
  const all = filterTasks(tasks, "all", NOW);
  assert.deepEqual(all.items.map((task) => task.id), ["d", "e", "c", "b", "a"]);
  assert.deepEqual(all.counts, { all: 5, open: 3, review: 1, done: 1 });
  assert.deepEqual(filterTasks(tasks, "open", NOW).items.map((task) => task.id), ["d", "e", "c"]);
  const unknown = filterTasks(tasks, "nonsense", NOW);
  assert.equal(unknown.filter, "all");
  assert.equal(unknown.items.length, 5);
});

test("a completed intern is pointed at their certificate", () => {
  const steps = nextSteps({ my: { application: { status: "Joined" }, intern: { status: "Completed" }, certificates: [{ status: "Issued" }] }, journey: { accepted: true } }, NOW);
  assert.deepEqual(steps.map((step) => [step.id, step.tone]), [["certificate", "green"]]);
});

test("every stage that waits on the team says so, instead of \"all caught up\"", () => {
  const ids = (my, journey) => nextSteps({ my, journey }, NOW).map((step) => [step.id, step.tone]);
  // Selected, offer not sent yet (Abhishek's case).
  const waiting = nextSteps({ my: { application: { status: "Selected" } }, journey: { waiting: true } }, NOW);
  assert.deepEqual(waiting.map((step) => [step.id, step.tone]), [["offer-waiting", "green"]]);
  assert.equal(waiting[0].title, "Your offer is being prepared");
  assert.match(waiting[0].detail, /nothing you need to do/);
  // Declined or withdrawn: a plain closing note with the support address.
  const declined = nextSteps({ my: { application: { status: "Declined" } }, journey: { declined: true } }, NOW);
  assert.deepEqual(declined.map((step) => [step.id, step.tone]), [["offer-declined", "neutral"]]);
  assert.match(declined[0].detail, /intern\.support@olentratechnologies\.com/);
  assert.deepEqual(ids({ application: { status: "Withdrawn" } }, { withdrawn: true }), [["withdrawn", "neutral"]]);
  // Onboarding approved, starting next week.
  const starts = nextSteps({ my: { application: { status: "Joined" }, onboarding: { status: "Approved" }, offer: { startOn: "2026-12-15", endOn: "2027-02-14" }, intern: { status: "Active" } }, journey: { accepted: true } }, NOW);
  assert.equal(starts[0].id, "starts");
  assert.equal(starts[0].title, "Your internship starts Tuesday, 15 December 2026");
  // Once it has started, that card goes away.
  const running = nextSteps({ my: { application: { status: "Joined" }, onboarding: { status: "Approved" }, intern: { status: "Active", startOn: "2026-12-01", endOn: "2027-01-30" } }, journey: { accepted: true } }, NOW);
  assert.ok(!running.some((step) => step.id === "starts"));
  // Completed: the certificate is either ready or being prepared.
  assert.deepEqual(ids({ application: { status: "Joined" }, intern: { status: "Completed" }, certificates: [] }, { accepted: true }), [["certificate-pending", "green"]]);
  assert.deepEqual(ids({ application: { status: "Joined" }, intern: { status: "Completed" }, certificates: [{ status: "Revoked" }] }, { accepted: true }), [["certificate-pending", "green"]]);
  // An active intern with nothing open still gets the empty "all caught up" state.
  assert.deepEqual(nextSteps({ my: { application: { status: "Joined" }, intern: { status: "Active" }, tasks: [] }, journey: { accepted: true } }, NOW), []);
});

test("with no offer yet, the start date tile says where the date will come from", () => {
  const waiting = homeKpis({ my: { application: { status: "Selected" } } }, NOW);
  assert.equal(waiting[2].civil, null);
  assert.equal(waiting[2].footnote, "Comes with your offer");
  const offered = homeKpis({ my: { application: { status: "Selected" }, offer: { status: "Sent", startOn: "2026-12-18", endOn: "2027-02-17" } } }, NOW);
  assert.equal(offered[2].footnote, undefined);
});
