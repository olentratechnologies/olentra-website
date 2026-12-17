import assert from "node:assert/strict";
import test from "node:test";
import { audienceProblem, canEditAudience, inheritsLink, internProgress, linkAudienceMode, linkAudienceSize, linkIsForIntern, linkIsOnlyFor, linksNotFor, previewRecipients, projectLinkInput, removalSummary, repositoryChoice, repositoryKey, tasksLabel } from "../src/lib/intern/project-membership.mjs";
import { describeAudit } from "../src/lib/intern/audit-labels.mjs";

test("an intern's progress counts only their approved tasks", () => {
  assert.deepEqual(internProgress({ Approved: 3, Todo: 1, "Under review": 1 }, 5), { approved: 3, total: 5, open: 2, percent: 60 });
  assert.deepEqual(internProgress({}, 0), { approved: 0, total: 0, open: 0, percent: 0 });
  assert.equal(internProgress({ Approved: 2, Todo: 1 }).total, 3);
  assert.equal(internProgress({ Approved: 1 }, 3).percent, 33);
});

test("removing keeps approved work unless everything is deleted", () => {
  const counts = { Approved: 2, Todo: 1, "Changes requested": 1 };
  assert.deepEqual(removalSummary(counts, 4), { deleted: 2, kept: 2 });
  assert.deepEqual(removalSummary(counts, 4, "deleteAll"), { deleted: 4, kept: 0 });
  assert.deepEqual(removalSummary({}, 0), { deleted: 0, kept: 0 });
  assert.equal(tasksLabel(1), "1 task");
  assert.equal(tasksLabel(0), "0 tasks");
});

test("links on an intern's page: theirs to use, and theirs alone to change", () => {
  assert.equal(linkIsForIntern({ kind: "docs" }, "a1"), true);
  assert.equal(linkIsForIntern({ members: ["a2"] }, "a1"), false);
  assert.equal(linkIsForIntern({ visibleToInterns: false }, "a1"), false);
  assert.equal(linkIsOnlyFor({ members: ["a1"] }, "a1"), true);
  assert.equal(linkIsOnlyFor({ members: ["a1", "a2"] }, "a1"), false);
  assert.equal(linkIsOnlyFor({ kind: "docs" }, "a1"), false);
});

const resourceTeams = [
  { id: "T1", name: "Orion", status: "Active", members: ["a1", "a2"] },
  { id: "T2", name: "Lyra", status: "Active", members: ["a3"] },
  { id: "T3", name: "Archived", status: "Archived", members: ["a4"] },
];
const sharedRepo = {
  id: "L1", label: "Main", url: "https://github.com/Olentra/Main", kind: "repository", role: "push",
  members: ["a1", "a4"], teamIds: ["T1", "T2"], resolvedMemberIds: ["a1", "a2", "a3", "a4"], audienceVersion: 7,
};

test("mixed team and individual sharing counts each person once, including overlapping grants", () => {
  assert.equal(linkAudienceMode(sharedRepo), "mixed");
  assert.equal(linkAudienceSize(sharedRepo), 4);
  assert.deepEqual(previewRecipients(sharedRepo, resourceTeams), new Set(sharedRepo.resolvedMemberIds));
  assert.deepEqual(previewRecipients({ teamIds: ["T1", "T3"] }, resourceTeams), new Set(["a1", "a2"]));
  assert.equal(inheritsLink(sharedRepo, "a1", resourceTeams), true);
  assert.equal(inheritsLink(sharedRepo, "a2", resourceTeams), true);
  assert.equal(inheritsLink(sharedRepo, "a4", resourceTeams), false);
  assert.equal(linkIsForIntern(sharedRepo, "a5"), false);
  assert.equal(linkIsForIntern({ ...sharedRepo, visibleToInterns: false }, "a2"), false);
});

test("role and form edits preserve team scope and send only direct IDs and the original version", () => {
  const input = projectLinkInput({ ...sharedRepo, role: "pull", access: { a2: {} }, overrides: { a2: {} } });
  assert.deepEqual(input, {
    id: "L1", label: "Main", kind: "repository", url: sharedRepo.url, note: "", visibleToInterns: true, role: "pull",
    teamIds: ["T1", "T2"], members: ["a1", "a4"], audienceVersion: 7,
  });
  assert.deepEqual(projectLinkInput(sharedRepo, "teams").members, []);
  assert.deepEqual(projectLinkInput(sharedRepo, "selected").teamIds, []);
  const everyone = projectLinkInput(sharedRepo, "all");
  assert.deepEqual(everyone.teamIds, []);
  assert.equal(everyone.members, undefined);
  assert.equal(everyone.visibleToInterns, true);
  const staff = projectLinkInput(sharedRepo, "staff");
  assert.deepEqual(staff.teamIds, []);
  assert.equal(staff.members, undefined);
  assert.equal(staff.visibleToInterns, false);
  assert.equal(linkAudienceMode({ members: ["a1"] }), "selected");
  assert.equal(linkAudienceMode({ visibleToInterns: false }), "staff");
  assert.equal(linkAudienceMode({}), "all");
  assert.equal(linkAudienceMode({ members: [], teamIds: ["T1"] }), "teams");
  assert.match(audienceProblem({ members: ["a1"] }, "mixed"), /team/);
  assert.match(audienceProblem({ teamIds: ["T1"] }, "mixed"), /intern/);
  assert.equal(audienceProblem({ members: [], teamIds: ["T1"] }, "teams"), "");
});

test("empty, archived and unavailable team resources cannot open to the project or be edited as individual links", () => {
  const suspended = { ...sharedRepo, teamIds: ["T3"], members: [], resolvedMemberIds: [] };
  assert.equal(linkAudienceSize(suspended), 0);
  assert.equal(linkIsForIntern(suspended, "a4"), false);
  assert.equal(linkIsForIntern({ teamIds: ["T3"] }, "a4"), false);
  assert.equal(linkIsForIntern({ teamIds: [] }, "a4"), false);
  assert.equal(linkIsOnlyFor({ ...suspended, members: ["a2"], resolvedMemberIds: ["a2"] }, "a2"), false);
  assert.equal(canEditAudience(suspended, resourceTeams), true);
  assert.equal(canEditAudience(suspended, []), false);
  assert.equal(canEditAudience(sharedRepo, [{ ...resourceTeams[0], canShare: false }, resourceTeams[1]]), false);
  assert.equal(canEditAudience({ teamIds: [] }, resourceTeams), false);
});

test("repository picker respects inherited grants and cannot expose staff-only resources", () => {
  const url = "https://github.com/olentra/main.git";
  assert.equal(repositoryChoice(url, [sharedRepo], "a2").state, "added");
  assert.equal(repositoryChoice(url, [sharedRepo], "a5").state, "shared");
  assert.deepEqual(repositoryChoice(url, [{ ...sharedRepo, visibleToInterns: false }], "a2"), { state: "staff", link: null });
  assert.deepEqual(linksNotFor([sharedRepo], "a2"), []);
});

test("removing an intern from a project reads as a sentence in the audit log", () => {
  assert.equal(describeAudit({ action: "project.memberRemoved", detail: { name: "Orchestrator", deletedTasks: 2, keptTasks: 1 } }), "Removed an intern from Orchestrator: deleted 2 tasks, kept 1 approved task");
  assert.equal(describeAudit({ action: "project.memberRemoved", detail: { name: "Orchestrator", deletedTasks: 0, keptTasks: 0 } }), "Removed an intern from Orchestrator");
});

test("one repository, many interns: the picker only says added when this intern already has it", () => {
  const adnanOnly = { id: "L1", kind: "repository", url: "https://github.com/Olentra-Technologies/vasudha-hotel", members: ["adnan"] };
  const everyone = { id: "L2", kind: "repository", url: "https://github.com/olentra-technologies/api.git" };
  const links = [adnanOnly, everyone, { id: "L3", kind: "docs", url: "https://docs.test" }];
  assert.equal(repositoryKey("https://github.com/Olentra-Technologies/vasudha-hotel/tree/main"), "olentra-technologies/vasudha-hotel");
  assert.equal(repositoryKey("https://gitlab.com/a/b"), "");
  // Adnan has it; Gopu doesn't, so choosing it adds her to the same link.
  assert.deepEqual(repositoryChoice("https://github.com/olentra-technologies/vasudha-hotel", links, "adnan"), { state: "added", link: adnanOnly });
  assert.deepEqual(repositoryChoice("https://github.com/olentra-technologies/vasudha-hotel", links, "gopu"), { state: "shared", link: adnanOnly });
  // A link for the whole team is already everyone's.
  assert.equal(repositoryChoice("https://github.com/olentra-technologies/api", links, "gopu").state, "added");
  assert.deepEqual(repositoryChoice("https://github.com/olentra-technologies/new-repo", links, "gopu"), { state: "new", link: null });
  // On the project page, any link to the repository counts as added.
  assert.equal(repositoryChoice("https://github.com/olentra-technologies/vasudha-hotel", links).state, "added");
  // What Gopu can still be given, and who each link is for.
  assert.deepEqual(linksNotFor(links, "gopu").map(link => link.id), ["L1"]);
  assert.equal(linkAudienceSize(adnanOnly), 1);
  assert.equal(linkAudienceSize(everyone), "everyone");
  assert.equal(linkAudienceSize({ visibleToInterns: false }), 0);
});
