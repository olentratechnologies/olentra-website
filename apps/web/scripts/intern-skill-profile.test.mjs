import test from "node:test";
import assert from "node:assert/strict";
import { deliverableLink, handInSummary, mergeSkills } from "../src/lib/intern/skill-profile.mjs";
import { averageScore } from "../src/lib/intern/teams-model.mjs";

test("skills an intern listed and skills found on the résumé merge into one list, confirmed first", () => {
  assert.deepEqual(mergeSkills(["Python", "React", " sql "], ["react", "Docker", "python", ""]), [
    { skill: "Python", source: "both" },
    { skill: "React", source: "both" },
    { skill: "sql", source: "profile" },
    { skill: "Docker", source: "resume" },
  ]);
  assert.deepEqual(mergeSkills(undefined, null), []);
  assert.deepEqual(mergeSkills([], ["Go"]), [{ skill: "Go", source: "resume" }]);
});

test("a hand-in reads as its score and decision, or where it stands", () => {
  assert.equal(handInSummary(null), "No assignment");
  assert.equal(handInSummary({ review: { decision: "Qualified", total: 18, max: 25 } }), "18 / 25 · Qualified");
  assert.equal(handInSummary({ review: { decision: "Qualified", total: 0, max: 0 } }), "Qualified");
  assert.equal(handInSummary({ submittedAt: "2026-12-10T10:00:00Z" }), "Not reviewed yet");
  assert.equal(handInSummary({ status: "Missed" }), "Missed the deadline");
  assert.equal(handInSummary({ status: "Opened" }), "Not handed in");
});

test("only web addresses become links", () => {
  assert.equal(deliverableLink("https://github.com/a/b"), "https://github.com/a/b");
  assert.equal(deliverableLink("javascript:alert(1)"), null);
  assert.equal(deliverableLink("I built a to-do app"), null);
});

test("a planned team's average résumé score ignores members without one", () => {
  assert.equal(averageScore([{ aiScore: 8 }, { aiScore: 7.25 }, {}, { aiScore: null }]), 7.6);
  assert.equal(averageScore([{}, {}]), null);
  assert.equal(averageScore([]), null);
});
