import test from "node:test";
import assert from "node:assert/strict";
import { draftConflict, requiresAdmin, resourceScope, teamResourceRequest, teamResourceView } from "../src/lib/intern/team-resources.mjs";

const team = {
  id: "T1", status: "Active", members: [
    { id: "A", githubLogin: "alice", internStatus: "Active" },
    { id: "B", internStatus: "Active" },
    { id: "C", internStatus: "Active" },
    { id: "D", internStatus: "Paused" },
  ],
};
const common = { id: "all", kind: "docs", url: "https://example.org" };
const direct = { id: "direct", kind: "design", label: "Design", members: ["A", "B"], url: "https://example.org/design", audienceVersion: 8 };
const scoped = { id: "repo", kind: "repository", teamIds: ["T1", "T2"], members: [], url: "https://github.com/Org/Repo" };
const staff = { id: "staff", kind: "docs", visibleToInterns: false, url: "https://example.org/staff" };
const project = { id: "P1", team: ["A", "B", "D", "Z"], members: [{ id: "A" }, { id: "B" }], links: [common, direct, scoped, staff] };

test("the team list includes team and project links, not individual assignments with the same roster", () => {
  const view = teamResourceView(team, project);
  assert.deepEqual(view.shared, [common, scoped]);
  assert.deepEqual(view.available, [direct]);
  assert.equal(view.remaining, 16);
  assert.equal(resourceScope(scoped, "T3"), "restricted");
  assert.equal(resourceScope({ ...scoped, members: undefined }, "T3"), "restricted");
  assert.equal(resourceScope({ ...scoped, members: ["A"] }, "T2"), "team");
  assert.equal(resourceScope({ ...staff, teamIds: ["T1"] }, "T1"), "staff");
});

test("preview counts active team members on the project and those needing GitHub", () => {
  const view = teamResourceView(team, project);
  assert.deepEqual(view.recipients.map(member => member.id), ["A", "B"]);
  assert.deepEqual(view.disconnected.map(member => member.id), ["B"]);
  assert.equal(view.recipients[0].githubAccount.login, "alice");
  const changed = teamResourceView(team, { ...project, teamInterns: [{ applicationId: "A", status: "Completed" }] });
  assert.deepEqual(changed.recipients.map(member => member.id), ["B"]);
  assert.equal(teamResourceView({ ...team, status: "Archived" }, project).recipients.length, 0);
  assert.equal(teamResourceView(team, { ...project, team: [] }).recipients.length, 0);
});

test("single request sends only typed link values and the versions selected by the manager", () => {
  const result = teamResourceRequest("P1", "T1", [direct, scoped], [
    { kind: "docs", key: 1, label: " Guide ", url: " https://example.org/guide ", role: "push", note: " OK ", members: ["C"], teamIds: ["T2"] },
    { kind: "repository", label: "API", url: "https://github.com/Org/API", ownerType: "Organization", role: "pull" },
    { kind: "repository", label: "Tools", url: "https://github.com/Org/Tools" },
    { kind: "repository", label: "Personal", url: "https://github.com/me/Tools", ownerType: "User", role: "admin" },
  ]);
  assert.deepEqual(result, {
    projectId: "P1", teamId: "T1", linkIds: ["direct", "repo"], expectedVersions: { direct: 8, repo: 0 },
    links: [
      { kind: "docs", label: "Guide", url: "https://example.org/guide", note: "OK" },
      { kind: "repository", label: "API", url: "https://github.com/Org/API", note: "", role: "pull" },
      { kind: "repository", label: "Tools", url: "https://github.com/Org/Tools", note: "", role: "push" },
      { kind: "repository", label: "Personal", url: "https://github.com/me/Tools", note: "", role: "push" },
    ],
  });
  assert.deepEqual(teamResourceRequest("P1", "T1", [scoped]), { projectId: "P1", teamId: "T1", linkIds: ["repo"], expectedVersions: { repo: 0 } });
});

test("duplicates are blocked, existing resources can be reused, elevated choices are identifiable", () => {
  const repo = { kind: "repository", url: "https://www.github.com/org/REPO.git/" };
  assert.match(draftConflict(repo, [repo, scoped], [], "T1"), /twice/);
  assert.match(draftConflict(repo, [repo], project.links, "T1"), /already shared/);
  assert.match(draftConflict({ ...common, url: "https://EXAMPLE.ORG/" }, [], project.links, "T1"), /already shared/);
  assert.match(draftConflict(staff, [], project.links, "T1"), /staff only/);
  assert.match(draftConflict(direct, [], project.links, "T1"), /Use existing/);
  assert.equal(draftConflict(repo, [repo], [], "T1"), "");
  assert.equal(requiresAdmin({ ...repo, role: "maintain" }), true);
  assert.equal(requiresAdmin({ ...repo, role: "admin" }), true);
  assert.equal(requiresAdmin({ ...repo, role: "push" }), false);
});

test("a full project retains existing options and a 50-member preview stays complete", () => {
  const members = Array.from({ length: 50 }, (_, index) => ({ id: String(index), internStatus: "Active" }));
  const links = Array.from({ length: 20 }, (_, index) => ({ ...direct, id: String(index) }));
  const view = teamResourceView({ ...team, members }, { ...project, team: members.map(member => member.id), links });
  assert.equal(view.remaining, 0);
  assert.equal(view.available.length, 20);
  assert.equal(view.recipients.length, 50);
});
