import test from "node:test";
import assert from "node:assert/strict";
import {
  agenda, applicationTabCounts, attentionItems, civilDay, daysFrom, greeting, groupActivity, internsSummary,
  monthOverMonth, monthlySeries, overviewKpis, pipeline, receivedAt, recentApplications, rolePerformance,
  summaryRows, topSkills, windowStatus,
} from "../src/lib/intern/overview-model.mjs";

// 7 Dec 2026, 10:00 India time (04:30 UTC).
const NOW = Date.parse("2026-12-07T04:30:00Z");
const HOUR = 3_600_000, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const admin = { can: () => true, isAdmin: true };
const only = (...permissions) => ({ can: (permission) => permissions.includes(permission), isAdmin: false });

const months = Array.from({ length: 12 }, (_, index) => ({ label: `M${index + 1}`, month: `2026-${String(index + 1).padStart(2, "0")}`, applications: [0, 0, 0, 0, 0, 0, 0, 0, 10, 20, 40, 50][index], programs: { se: [0, 0, 0, 0, 0, 0, 0, 0, 8, 15, 30, 40][index], bd: [0, 0, 0, 0, 0, 0, 0, 0, 2, 5, 10, 10][index] } }));
const analytics = { totalApplications: 120, statusCounts: { Applied: 30, "Under Review": 10, Shortlisted: 15, Selected: 5, Joined: 20, Rejected: 30, Declined: 4, Withdrawn: 6 }, byProgram: { se: 93, bd: 27 }, months, skills: [{ name: "React", count: 40 }, { name: "Python", count: 20 }, { name: "SEO", count: 10 }] };
const application = (id, status, received, extra = {}) => ({ id, name: `Person ${id}`, status, appliedOn: civilDay(received), history: [{ title: "Application received", date: iso(received) }], ...extra });
const data = {
  analytics,
  programs: [
    { id: "se", name: "Software Engineer Intern", status: "published", color: "#00f", window: { phase: "open", closesAt: iso(NOW + 2 * DAY) } },
    { id: "bd", name: "Business Development Intern", status: "published", color: "#0f0", window: { phase: "open", closesAt: iso(NOW + 20 * DAY) } },
    { id: "draft", name: "Draft role", status: "draft" },
  ],
  applications: [
    application("a1", "Applied", NOW - 2 * HOUR, { aiReviewStatus: "pending" }),
    application("a2", "Under Review", NOW - 9 * DAY),
    application("a3", "Shortlisted", NOW - 3 * DAY),
    application("a4", "Joined", NOW - 30 * DAY),
    application("a5", "Selected", NOW - 5 * DAY),
  ],
  interviews: [
    { id: "i1", applicationId: "a3", status: "Scheduled", scheduledAt: iso(NOW + 5 * HOUR) },
    { id: "i2", applicationId: "a3", status: "Scheduled", scheduledAt: iso(NOW + 3 * DAY) },
    { id: "i3", applicationId: "a3", status: "Cancelled", scheduledAt: iso(NOW + 2 * HOUR) },
  ],
  offers: [
    { id: "o1", applicationId: "a5", status: "Sent", expiresOn: iso(NOW + 12 * HOUR) },
    { id: "o2", applicationId: "a5", status: "Sent", expiresOn: iso(NOW + 10 * DAY) },
    { id: "o3", applicationId: "a4", status: "Accepted", expiresOn: iso(NOW - 10 * DAY) },
  ],
  onboarding: [{ applicationId: "a4", status: "Submitted" }, { applicationId: "x", status: "Approved" }],
  interns: [
    { applicationId: "a4", status: "Active", startOn: "2026-11-10", endOn: "2026-12-10", batch: "Batch 1" },
    { applicationId: "a9", status: "Active", startOn: "2026-12-09", endOn: "2027-01-08", batch: "Batch 2" },
    { applicationId: "a8", status: "Paused", startOn: "2026-11-01", endOn: "2026-12-08" },
    { applicationId: "a7", status: "Completed", startOn: "2026-10-01", endOn: "2026-10-31" },
  ],
  tasks: [
    { id: "t1", status: "Todo", dueOn: "2026-12-05" },
    { id: "t2", status: "Approved", dueOn: "2026-12-01" },
    { id: "t3", status: "In progress", dueOn: "2026-12-08" },
    { id: "t4", status: "Todo", dueOn: "2026-12-08" },
  ],
  submissions: [{ status: "Under review" }, { status: "Approved" }],
  certificates: [{ status: "Issued", issuedOn: "2026-12-01" }, { status: "Revoked", issuedOn: "2026-11-01" }],
  projects: [
    { id: "p1", name: "Portal", status: "In progress", progress: 140, dueOn: "2026-12-20", team: ["a4"] },
    { id: "p2", name: "Done", status: "Completed", progress: 100, dueOn: "2026-11-20", team: [] },
  ],
  activity: [
    { id: "x1", title: "New application", icon: "application", occurredOn: iso(NOW - HOUR) },
    { id: "x2", title: "Offer sent", icon: "send", occurredOn: iso(NOW - 26 * HOUR) },
    { id: "x3", title: "Settings", icon: "settings", occurredOn: iso(NOW - 3 * HOUR) },
    { id: "x4", title: "Broken", icon: "send", occurredOn: "not a date" },
  ],
};

test("time helpers use India time", () => {
  assert.equal(civilDay(Date.parse("2026-12-06T19:00:00Z")), "2026-12-07"); // 00:30 IST next day
  assert.equal(daysFrom(NOW, "2026-12-08"), 1);
  assert.equal(daysFrom(NOW, "2026-12-05"), -2);
  assert.equal(greeting(NOW), "Good morning");
  assert.equal(greeting(Date.parse("2026-12-07T09:00:00Z")), "Good afternoon"); // 14:30 IST
  assert.equal(greeting(Date.parse("2026-12-07T15:00:00Z")), "Good evening"); // 20:30 IST
  assert.equal(receivedAt({ appliedOn: "2026-12-01" }), "2026-12-01T00:00:00+05:30");
  assert.equal(receivedAt({ history: [{ title: "Application received", date: "2026-12-02T10:00:00.000Z" }], appliedOn: "2026-12-02" }), "2026-12-02T10:00:00.000Z");
  assert.equal(receivedAt(null), null);
});

test("headline numbers follow the analytics and the viewer's permissions", () => {
  const kpis = overviewKpis({ data, ...admin, now: NOW });
  assert.deepEqual(kpis.map((tile) => tile.id), ["applications", "awaiting", "shortlisted", "selected", "interns", "certificates"]);
  const byId = Object.fromEntries(kpis.map((tile) => [tile.id, tile]));
  assert.equal(byId.applications.value, 120);
  assert.equal(byId.applications.delta.value, 25); // 40 → 50
  assert.equal(byId.awaiting.value, 40);
  assert.equal(byId.awaiting.href, "/intern/dashboard/applications?status=Applied");
  assert.equal(byId.selected.footnote, "21% selection rate"); // (5 + 20) / 120
  assert.equal(byId.interns.value, 2);
  assert.equal(byId.interns.footnote, "1 finishing this week");
  assert.equal(byId.certificates.value, 1, "revoked certificates don't count");

  const viewer = overviewKpis({ data, ...only("overview.read"), now: NOW });
  assert.deepEqual(viewer.map((tile) => tile.id), ["applications", "awaiting", "shortlisted", "selected"]);
  assert.equal(viewer[0].href, null, "no link without applications.read");
  assert.deepEqual(overviewKpis({ data: {}, ...only(), now: NOW }), []);
});

test("month-over-month change needs two months and a non-zero baseline", () => {
  assert.equal(monthOverMonth(months), 25);
  assert.equal(monthOverMonth([{ applications: 0 }, { applications: 5 }]), null);
  assert.equal(monthOverMonth([{ applications: 5 }]), null);
  assert.equal(monthOverMonth(undefined), null);
});

test("the trend series slices months and leaves out draft roles", () => {
  const series = monthlySeries(analytics, { span: 3, programs: data.programs });
  assert.deepEqual(series.months.map((month) => month.total), [20, 40, 50]);
  assert.deepEqual(series.series.map((row) => row.id), ["se", "bd"]);
  assert.deepEqual(series.series[0].values, [15, 30, 40]);
  assert.equal(series.total, 110);
  assert.deepEqual(monthlySeries(null).months, []);
});

test("the pipeline keeps open and closed statuses apart, and shares add up", () => {
  const flow = pipeline(analytics, { canApplications: true });
  assert.deepEqual(flow.stages.map((stage) => stage.status), ["Applied", "Under Review", "Shortlisted", "Selected", "Joined"]);
  assert.equal(flow.open, 80);
  const shares = [...flow.stages, ...flow.closed].reduce((sum, stage) => sum + stage.share, 0);
  assert.ok(Math.abs(shares - 100) < 0.5, `shares add up to ${shares}`);
  assert.equal(flow.stages[2].href, "/intern/dashboard/applications?status=Shortlisted");
  assert.equal(pipeline(analytics).stages[0].href, null);
  assert.equal(pipeline(null).total, 0);
});

test("needs-attention items are ranked by severity, then size", () => {
  const items = attentionItems({ data, ...admin, now: NOW });
  const ids = items.map((item) => item.id);
  assert.equal(ids[0], "offers", "an offer expiring within a day is critical");
  assert.equal(items[0].severity, "critical");
  assert.equal(items[0].count, 1, "offers expiring after 3 days are left out");
  for (const id of ["review", "ai", "interviews", "onboarding", "submissions", "tasks", "ending", "windows"]) assert.ok(ids.includes(id), `${id} is listed`);
  const review = items.find((item) => item.id === "review");
  assert.equal(review.count, 40);
  assert.equal(review.severity, "warning", "the oldest has waited 9 days");
  assert.match(review.detail, /9 days/);
  assert.equal(items.find((item) => item.id === "interviews").count, 1, "cancelled and later interviews don't count for today");
  assert.equal(items.find((item) => item.id === "tasks").count, 1, "approved tasks and future due dates are not overdue");
  assert.equal(items.find((item) => item.id === "windows").title, "Software Engineer Intern closes soon");
  const order = items.map((item) => ({ critical: 0, warning: 1, info: 2 })[item.severity]);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));

  const recruiter = attentionItems({ data, ...only("applications.read"), now: NOW }).map((item) => item.id);
  assert.ok(!recruiter.includes("offers") && !recruiter.includes("onboarding"), "offers and onboarding are for admins");
  assert.ok(recruiter.includes("review"));
  assert.deepEqual(attentionItems({ data: {}, ...admin, now: NOW }), []);
});

test("the agenda groups the next seven days by India-time day", () => {
  const days = agenda({ data, ...admin, now: NOW });
  assert.equal(days[0].label, "Today");
  assert.ok(days[0].isToday);
  const today = days[0].items.map((item) => item.kind);
  assert.ok(today.includes("interview") && today.includes("offer"));
  assert.ok(!days.flatMap((day) => day.items).some((item) => item.id === "interview-i3"), "cancelled interviews are left out");
  const tomorrow = days.find((day) => day.label === "Tomorrow");
  assert.ok(tomorrow.items.some((item) => item.kind === "tasks" && item.title === "2 tasks due"));
  assert.ok(days.flatMap((day) => day.items).some((item) => item.kind === "start" && item.day === "2026-12-09"));
  assert.ok(days.flatMap((day) => day.items).some((item) => item.kind === "window"));
  assert.ok(!days.flatMap((day) => day.items).some((item) => item.id === "offer-o2"), "an offer expiring in 10 days is outside the week");
  // Times sort within a day; all-day items go last.
  const timed = days[0].items.map((item) => (item.at ? Date.parse(item.at) : Infinity));
  assert.deepEqual(timed, [...timed].sort((a, b) => a - b));
  // A moment late at night UTC already belongs to the next IST day.
  const late = agenda({ data: { applications: data.applications, interviews: [{ id: "n", applicationId: "a3", status: "Scheduled", scheduledAt: "2026-12-07T19:00:00Z" }] }, ...admin, now: NOW });
  assert.equal(late[0].day, "2026-12-08");
  assert.deepEqual(agenda({ data, ...only(), now: NOW }), []);
});

test("recent applications sort by arrival time and filter by tab", () => {
  assert.deepEqual(recentApplications(data.applications, { now: NOW }).map((row) => row.id), ["a1", "a3", "a5", "a2", "a4"]);
  assert.deepEqual(recentApplications(data.applications, { tab: "awaiting", now: NOW }).map((row) => row.id), ["a1", "a2"]);
  assert.deepEqual(recentApplications(data.applications, { tab: "today", now: NOW }).map((row) => row.id), ["a1"]);
  assert.deepEqual(applicationTabCounts(data.applications, NOW), { all: 5, awaiting: 2, shortlisted: 1, today: 1 });
  assert.deepEqual(recentApplications(undefined), []);
});

test("activity groups by day, skips bad dates and filters by kind", () => {
  const groups = groupActivity(data.activity, { now: NOW });
  assert.deepEqual(groups.map((group) => group.label), ["Today", "Yesterday"]);
  assert.deepEqual(groups[0].items.map((row) => row.id), ["x1", "x3"]);
  assert.deepEqual(groupActivity(data.activity, { now: NOW, filter: "offers" }).flatMap((group) => group.items.map((row) => row.id)), ["x2"]);
  assert.deepEqual(groupActivity(null, { now: NOW }), []);
});

test("roles: windows, shares and trends", () => {
  const rows = rolePerformance({ data, now: NOW });
  assert.deepEqual(rows.map((row) => row.id), ["se", "bd"]);
  assert.equal(rows[0].share, 78);
  assert.equal(rows[0].window.tone, "warning");
  assert.equal(rows[0].window.label, "Closes in 2 days");
  assert.equal(rows[1].window.label, "Open");
  assert.deepEqual(rows[0].trend.slice(-2), [30, 40]);
  assert.equal(windowStatus({ enabled: false }, NOW).label, "Switched off");
  assert.equal(windowStatus({ window: { phase: "upcoming", opensAt: iso(NOW + 30 * 60_000) } }, NOW).label, "Opens in 30 min");
  assert.equal(windowStatus({ window: { phase: "closed", closesAt: iso(NOW - DAY) } }, NOW).label, "Closed");
});

test("interns summary, skills and the summary export", () => {
  const summary = internsSummary({ data, now: NOW, can: () => true });
  assert.deepEqual(summary.counts, { Active: 2, Paused: 1, Completed: 1, Dropped: 0 });
  assert.equal(summary.endingSoon[0].applicationId, "a4");
  assert.equal(summary.endingSoon[0].daysLeft, 3);
  assert.deepEqual(summary.projects.map((project) => project.id), ["p1"], "completed projects are counted, not listed");
  assert.equal(summary.projects[0].progress, 100, "progress is clamped");
  assert.equal(summary.completedProjects, 1);
  assert.equal(internsSummary({ data, now: NOW }).total, 0, "nothing without interns.read");

  const skills = topSkills(analytics, 2);
  assert.deepEqual(skills.map((skill) => [skill.name, skill.ratio]), [["React", 1], ["Python", 0.5]]);

  const rows = summaryRows({ kpis: overviewKpis({ data, ...admin, now: NOW }), flow: pipeline(analytics), roles: rolePerformance({ data, now: NOW }) });
  assert.deepEqual(rows[0], ["Section", "Metric", "Value"]);
  assert.ok(rows.some((row) => row[0] === "Pipeline" && row[1] === "Joined" && row[2] === "20 (16.7%)"));
});

test("saved layouts merge safely and pack into rows", async () => {
  const { DEFAULT_LAYOUT, WIDGETS, mergeLayout, moveWidget, packRows, visibleWidgets } = await import("../src/components/intern/dashboard/overview/layout.mjs");
  assert.deepEqual(mergeLayout(null), { ...DEFAULT_LAYOUT, order: [...DEFAULT_LAYOUT.order], hidden: [] });
  // Unknown ids are dropped; a widget the saved layout never had goes back after its default neighbour.
  const merged = mergeLayout({ order: ["recent", "gone", "attention"], hidden: ["gone", "skills", "skills"], density: "compact" });
  assert.equal(merged.order.length, WIDGETS.length);
  assert.deepEqual(merged.order.slice(0, 3), ["recent", "activity", "roles"]);
  assert.ok(merged.order.indexOf("agenda") === merged.order.indexOf("attention") + 1);
  assert.deepEqual(merged.hidden, ["skills"]);
  assert.equal(merged.density, "compact");
  assert.equal(mergeLayout({ density: "huge" }).density, "comfortable");

  const moved = moveWidget(DEFAULT_LAYOUT, "agenda", -1);
  assert.deepEqual(moved.order.slice(0, 2), ["agenda", "attention"]);
  assert.equal(moveWidget(DEFAULT_LAYOUT, "attention", -1), DEFAULT_LAYOUT, "the first widget can't move up");

  assert.deepEqual(packRows(["attention", "agenda", "trend", "recent", "skills", "quick"]).map((row) => row.pattern), ["wn", "w", "wn", "n"]);
  assert.deepEqual(packRows(["agenda", "pipeline"]).map((row) => row.pattern), ["nn"]);

  const viewer = visibleWidgets(DEFAULT_LAYOUT, { data: { analytics: {} }, can: () => false, isAdmin: false });
  assert.ok(!viewer.includes("recent") && !viewer.includes("activity") && !viewer.includes("agenda"));
  assert.ok(viewer.includes("trend") && viewer.includes("attention") && viewer.includes("quick"));
});

test("admins are reminded about selected candidates who haven't been sent an offer", () => {
  // 5 Selected, 2 of them with a sent offer: 3 are still waiting.
  const item = attentionItems({ data, ...admin, now: NOW }).find((entry) => entry.id === "offers-to-send");
  assert.equal(item.count, 3);
  assert.equal(item.severity, "warning");
  assert.equal(item.title, "3 selected candidates, no offer sent yet");
  assert.equal(item.href, "/intern/dashboard/applications?status=Selected");
  assert.equal(item.action, "Send offers");
  // Everyone selected has an offer: nothing to show.
  const allSent = { ...data, analytics: { ...analytics, statusCounts: { ...analytics.statusCounts, Selected: 2 } } };
  assert.ok(!attentionItems({ data: allSent, ...admin, now: NOW }).some((entry) => entry.id === "offers-to-send"));
  // More offers than the dashboard loads: no number rather than a wrong one.
  assert.ok(!attentionItems({ data: { ...data, truncated: { offers: true } }, ...admin, now: NOW }).some((entry) => entry.id === "offers-to-send"));
  // Only admins send offers.
  assert.ok(!attentionItems({ data, ...only("applications.read"), now: NOW }).some((entry) => entry.id === "offers-to-send"));
});
