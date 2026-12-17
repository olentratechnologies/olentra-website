import test from "node:test";
import assert from "node:assert/strict";
import { buildTeams, spreadMentors } from "../src/lib/intern/team-setup.mjs";
import { joinWords, opensLater, portalReady, zoomUrl } from "../src/lib/intern/team-standup.mjs";

const person = (id, name = id) => ({ id, name });
const plan = {
  teams: [{ key: 0, name: " Orbit ", members: [person("a"), person("b")] }, { key: 1, name: "Empty", members: [] }, { key: 2, name: "Ana Rao", members: [person("c")] }],
  individuals: [person("d", "Ana Rao"), person("e", "Ana Rao"), person("f", "")],
};

test("teams are shared out evenly between mentors", () => {
  const rows = ["t1", "t2", "t3"].map((key) => ({ key }));
  assert.deepEqual(spreadMentors(rows, [person("m1"), person("m2")]), { t1: "m1", t2: "m2", t3: "m1" });
  assert.deepEqual(spreadMentors(rows, []), {});
});
test("without choices only the teams are created, as before", () => {
  assert.deepEqual(buildTeams(plan), [{ name: "Orbit", members: ["a", "b"] }, { name: "Ana Rao", members: ["c"] }]);
});
test("each team gets its own mentor, project and standup, and people alone get a team of one", () => {
  const standup = { days: ["mon"], startTime: "10:00", durationMinutes: 15 };
  const teams = buildTeams(plan, { alone: true, mentors: { "team-0": "m1", "solo-d": "m2" }, project: { "team-0": "P1" }, standups: { "team-0": standup, "solo-d": standup } });
  assert.deepEqual(teams, [
    { name: "Orbit", members: ["a", "b"], mentorId: "m1", projectId: "P1", standup },
    { name: "Ana Rao", members: ["c"] },
    { name: "Ana Rao (2)", members: ["d"], solo: true, mentorId: "m2", standup },
    { name: "Ana Rao (3)", members: ["e"], solo: true },
    { name: "Intern", members: ["f"], solo: true },
  ]);
  assert.equal(buildTeams(plan, { alone: false }).length, 2);
});
test("a missing project or mentor doesn't stop a standup being planned; a missing Zoom account does", () => {
  const data = { zoomReady: true, portal: { ready: true }, team: { status: "Active", memberCount: 0, hasProject: false } };
  assert.equal(portalReady(data), "");
  assert.match(portalReady({ ...data, portal: { ready: false } }), /Zoom account/);
  assert.match(portalReady({ ...data, team: { status: "Archived" } }), /archived/);
  assert.equal(joinWords(["a mentor"]), "a mentor");
  assert.equal(joinWords(["members", "a mentor", "a project"]), "members, a mentor and a project");
});
test("a closed room says when it opens, in India time", () => {
  const next = { opensAt: "2026-12-17T11:55:00.000Z" };
  assert.match(opensLater(next, Date.parse("2026-12-17T11:54:59Z")), /5:25\spm/i);
  assert.equal(opensLater(next, Date.parse("2026-12-17T11:55:00Z")), "");
  assert.equal(opensLater({ opensAt: null }), "");
});
test("only Zoom's own secure links are opened", () => {
  assert.equal(zoomUrl("https://us06web.zoom.us/w/1?tk=a"), "https://us06web.zoom.us/w/1?tk=a");
  for (const bad of ["http://zoom.us/w/1", "https://zoom.us.evil.test/w/1", "https://notzoom.us/1", "javascript:alert(1)", "", null]) assert.equal(zoomUrl(bad), null);
});
