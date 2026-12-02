import test from "node:test";
import assert from "node:assert/strict";
import { ALL_ROLES, RANKING_PREVIEW, funnelRows, monthChange, percent, roleRanking, scopeView, shortRoleName } from "../src/lib/intern/insights-view.mjs";

const month = (label, values) => ({ label, month: `2026-${label}`, ...values, applications: Object.values(values).reduce((sum, value) => sum + value, 0) });
const insights = {
  programs: [
    { id: "software-engineer", name: "Software Engineer Intern", accent: "#2583ff" },
    { id: "seo", name: "SEO & Organic Growth Intern", accent: "#d97706" },
    { id: "bd", name: "Business Development Intern", accent: "#16a34a" },
  ],
  totals: { applied: 40, reviewed: 12, shortlisted: 10, selected: 8, onboarded: 4, certified: 1, projects: 3 },
  roleStats: {
    "software-engineer": { applied: 30, thisMonth: 5, lastMonth: 9, stages: { reviewed: 10, shortlisted: 9, selected: 7, onboarded: 4, certified: 1 } },
    seo: { applied: 4, thisMonth: 2, lastMonth: 1, stages: null },
    bd: { applied: 6, thisMonth: 3, lastMonth: 3, stages: null },
  },
  thisMonth: 10, lastMonth: 13,
  months: [month("11", { "software-engineer": 9, seo: 1, bd: 3 }), month("12", { "software-engineer": 5, seo: 2, bd: 3 })],
};

test("all roles: the overall totals, the whole funnel and the combined months", () => {
  const view = scopeView(insights, ALL_ROLES);
  assert.equal(view.name, "All roles");
  assert.equal(view.applied, 40);
  assert.deepEqual(view.months.map((entry) => entry.count), [13, 10]);
  const rows = funnelRows(view);
  assert.deepEqual(rows.map((row) => row.id), ["applied", "reviewed", "shortlisted", "selected", "onboarded", "certified"]);
  assert.deepEqual(rows.map((row) => row.share), [100, 30, 25, 20, 10, 3]);
});

test("one role: its own numbers and colour; a small role shows applications only", () => {
  const engineer = scopeView(insights, "software-engineer");
  assert.equal(engineer.accent, "#2583ff");
  assert.equal(engineer.applied, 30);
  assert.deepEqual(engineer.months.map((entry) => entry.count), [9, 5]);
  assert.equal(funnelRows(engineer).find((row) => row.id === "shortlisted").share, 30);
  const seo = scopeView(insights, "seo");
  assert.equal(seo.stages, null);
  assert.deepEqual(funnelRows(seo).map((row) => row.id), ["applied"]);
  // A role that is no longer listed falls back to every role.
  assert.equal(scopeView(insights, "gone").id, ALL_ROLES);
});

test("roles rank by applications with their share of the total", () => {
  const ranking = roleRanking(insights);
  assert.deepEqual(ranking.map((row) => [row.id, row.applied, row.share]), [["software-engineer", 30, 75], ["bd", 6, 15], ["seo", 4, 10]]);
  assert.ok(RANKING_PREVIEW >= 4);
});

test("month changes, percentages and short role names", () => {
  assert.deepEqual(monthChange(10, 13), { direction: "down", label: "−3 vs last month" });
  assert.deepEqual(monthChange(4, 1), { direction: "up", label: "+3 vs last month" });
  assert.deepEqual(monthChange(2, 2), { direction: "flat", label: "Same as last month" });
  assert.equal(percent(1, 0), 0);
  assert.equal(percent(5, 3), 100);
  assert.equal(shortRoleName("SEO & Organic Growth Intern"), "SEO & Organic Growth");
});
