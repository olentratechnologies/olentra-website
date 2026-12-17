import { expect, test } from "bun:test";
import { createLifecycle, internLinks } from "../../src/modules/lifecycle/lifecycle.service";
import { createTeams } from "../../src/modules/teams/teams.service";
import { authorizeStaff } from "../../src/modules/access/policy";
import { resolveProjectAudiences } from "../../src/modules/lifecycle/link-audience";
import { memoryDb } from "./memory-db";

// Sharing project resources with a whole team in one request, and keeping them in step with the team.

const admin = { id: "admin", role: "company" as const, staffRole: "admin", name: "Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const manager = { ...admin, id: "mgr", staffRole: "manager", permissions: ["projects.read", "projects.manage", "interns.read"] };
const mentor = { ...admin, id: "men1", staffRole: "mentor", permissions: ["projects.read", "projects.manage"] };
const person = (n: number) => `A${String(n).padStart(3, "0")}`;
const people = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => person(from + i));
const repo = (name: string, extra = {}) => ({ kind: "repository", label: name, url: `https://github.com/olentra/${name}`, ...extra });
const doc = (name: string) => ({ kind: "docs", label: name, url: `https://docs.example.test/${name}` });

/** Orion (T1) has `size` interns, Lyra (T2) has three, and both work on P1. */
function setup({ size = 12, links = [] as any[], direct = [] as string[] } = {}) {
  const db = memoryDb();
  const orion = people(1, size), lyra = people(201, 203);
  for (const id of [...orion, ...lyra, "A300"]) {
    void db.collection("applications").insertOne({ _id: id, name: `Intern ${id}`, ...(id === "A001" ? { githubAccount: { id: 1, login: "first-dev" } } : {}) });
    void db.collection("interns").insertOne({ _id: `INT-${id}`, applicationId: id, status: "Active", revision: 1 });
  }
  for (const [id, name, members] of [["T1", "Orion", orion], ["T2", "Lyra", lyra]] as const) {
    void db.collection("teams").insertOne({ _id: id, name, batch: "Batch 1", status: "Active", members: [...members], projectIds: ["P1"], revision: 1 });
    for (const member of members) void db.collection("team_memberships").insertOne({ _id: member, teamId: id });
  }
  void db.collection("projects").insertOne({
    _id: "P1", name: "Customer platform", team: [...orion, ...lyra, ...direct], teamIds: ["T1", "T2"], links,
    teamSources: Object.fromEntries([...orion.map(id => [id, "T1"]), ...lyra.map(id => [id, "T2"])]),
  });
  const transact = async (_k: any, _a: any, _i: any, fn: any) => fn({} as any);
  const lifecycle = createLifecycle({ collection: db.collection, transact, outbox: { enqueue: async () => {}, enqueueMany: async () => {} } as any });
  const teams = createTeams({ collection: db.collection, transact });
  let n = 0;
  const key = () => `team-resources-key-${++n}-padding`;
  return {
    db, orion, lyra,
    share: (params: any, actor: any = admin) => lifecycle.execute("project.link.shareTeam", { projectId: "P1", teamId: "T1", ...params }, actor, key()) as Promise<any>,
    unshare: (linkIds: string[], params: any = {}, actor: any = admin) => lifecycle.execute("project.link.unshareTeam", {
      projectId: "P1", teamId: "T1", linkIds, expectedVersions: Object.fromEntries(db.rows("projects").get("P1").links.map((link: any) => [link.id, link.audienceVersion ?? 0])), ...params,
    }, actor, key()) as Promise<any>,
    team: (method: string, params: any) => teams.execute(method, params, admin, key()) as Promise<any>,
    links: () => structuredClone(db.rows("projects").get("P1").links) as any[],
    /** Names of the resources an intern's portal would show. */
    sees: async (id: string) => {
      const project = structuredClone(db.rows("projects").get("P1"));
      if (!project.team.includes(id)) return [];
      const [resolved] = await resolveProjectAudiences([project], db.collection);
      return internLinks(resolved.links, id).map((link: any) => link.label);
    },
    notices: () => [...db.rows("notifications").values()].filter(row => row.title === "New project resources"),
  };
}

test("five resources reach a 12-member team in one request, with one notice each, and stay private to it", async () => {
  const { share, links, sees, notices, orion, db } = setup();
  const result = await share({ links: [repo("crm-frontend"), repo("crm-backend", { role: "pull" }), doc("api"), { kind: "design", label: "Figma", url: "https://figma.com/file/1" }, { kind: "board", label: "Jira", url: "https://jira.example.test/1" }] }, manager);
  expect(result).toMatchObject({ created: 5, shared: 0, alreadyShared: 0, recipientCount: 12, connectedCount: 1 });
  expect(result.affectedApplications.sort()).toEqual(orion);
  for (const id of orion) expect(await sees(id)).toEqual(["crm-frontend", "crm-backend", "api", "Figma", "Jira"]);
  expect(await sees("A201")).toEqual([]);
  // Stored with an empty members list, so a reader that ignores teamIds hides it instead of opening it.
  expect(links().every(link => link.teamIds[0] === "T1" && link.members.length === 0 && !("resolvedMemberIds" in link))).toBe(true);
  expect(links()[1].role).toBe("pull");
  expect(notices().map(row => row.applicationId).sort()).toEqual(orion);
  expect([...db.rows("staff_audit").values()].filter(row => row.action === "project.link.shareTeam")).toHaveLength(5);
});

test("one bad entry rejects the whole batch and leaves no trace", async () => {
  const { share, links, notices, db } = setup({ links: [{ id: "L1", ...doc("existing"), visibleToInterns: true, access: {} }, { id: "L2", ...doc("admin-console"), visibleToInterns: false, access: {} }] });
  const before = links();
  const good = [repo("a"), doc("b")];
  const bad: [any, string][] = [
    [{ links: [...good, { kind: "docs", label: "Broken", url: "javascript:alert(1)" }] }, "INVALID_REQUEST"],
    [{ links: [...good, { kind: "docs", label: "Secret", url: "https://user:pass@example.test" }] }, "INVALID_REQUEST"],
    [{ links: [...good, { ...repo("A.git"), label: "Same repository" }] }, "INVALID_REQUEST"],
    [{ links: [...good, doc("b")] }, "INVALID_REQUEST"],
    [{ links: [...good, { ...doc("c"), members: ["A001"] }] }, "INVALID_REQUEST"],
    [{ links: good, linkIds: ["gone"] }, "CONFLICT"],
    [{ links: good, linkIds: ["L2"] }, "CONFLICT"],
    [{ links: good, teamId: "T9" }, "CONFLICT"],
    [{ links: [] }, "INVALID_REQUEST"],
  ];
  for (const [params, code] of bad) await expect(share(params)).rejects.toMatchObject({ code });
  expect(links()).toEqual(before);
  expect(notices()).toHaveLength(0);
  expect(db.rows("staff_audit").size).toBe(0);
});

test("sharing again adds nothing, and a project-wide link stays project-wide", async () => {
  const { share, links, notices, sees } = setup({ links: [{ id: "L1", ...doc("handbook"), visibleToInterns: true, access: {} }] });
  const batch = { links: [repo("api"), doc("handbook")] };
  expect(await share(batch)).toMatchObject({ created: 1, alreadyShared: 1 });
  const after = links();
  expect(await share(batch)).toMatchObject({ created: 0, shared: 0, alreadyShared: 2, affectedApplications: [] });
  expect(links()).toEqual(after);
  expect(after[0].teamIds).toBeUndefined();
  expect(await sees("A201")).toEqual(["handbook"]);
  expect(notices()).toHaveLength(12);
});

test("two teams share one record; a pasted URL reuses it, and leaving one team's share keeps the other's", async () => {
  const { share, unshare, links, sees, notices } = setup();
  await share({ links: [repo("api", { role: "pull" })] });
  expect(await share({ teamId: "T2", links: [{ ...repo("API.git"), role: "push" }] })).toMatchObject({ created: 0, shared: 1 });
  expect(links()).toHaveLength(1);
  expect(links()[0]).toMatchObject({ teamIds: ["T1", "T2"], role: "pull", audienceVersion: 2 });
  expect(notices().filter(row => row.applicationId === "A001")).toHaveLength(1);
  const id = links()[0].id;
  // A selected resource must still be the version the manager was looking at.
  await expect(unshare([id], { expectedVersions: { [id]: 1 } })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await unshare([id])).toMatchObject({ unshared: 1 });
  expect(await sees("A001")).toEqual([]);
  expect(await sees("A201")).toEqual(["api"]);
  // With no recipients left it becomes staff only, never project-wide.
  await unshare([id], { teamId: "T2" });
  expect(links()[0]).toMatchObject({ visibleToInterns: false });
  expect(links()[0].teamIds).toBeUndefined();
  expect(await sees("A201")).toEqual([]);
});

test("sharing an existing link keeps its people, roles, pauses and end dates", async () => {
  const overrides = { A300: { role: "pull", paused: true, until: "2027-03-01" } };
  const { share, unshare, links, sees } = setup({ direct: ["A300"], links: [{ id: "L1", ...repo("api"), visibleToInterns: true, members: ["A300", "A001"], overrides, access: { A300: { status: "granted" } }, audienceVersion: 4 }] });
  await expect(share({ linkIds: ["L1"], expectedVersions: { L1: 3 } })).rejects.toMatchObject({ code: "CONFLICT" });
  const result = await share({ linkIds: ["L1"], expectedVersions: { L1: 4 } });
  expect(result.affectedApplications).toHaveLength(11); // A001 already had it.
  expect(links()[0]).toMatchObject({ members: ["A300", "A001"], overrides, access: { A300: { status: "granted" } } });
  await unshare(["L1"]);
  expect(await sees("A300")).toEqual(["api"]);
  expect(await sees("A001")).toEqual(["api"]);
  expect(await sees("A002")).toEqual([]);
  expect(links()[0].overrides).toEqual(overrides);
});

test("at 20 links new ones are refused, while existing ones can still be shared", async () => {
  const full = Array.from({ length: 20 }, (_, i) => ({ id: `L${i}`, ...doc(`d${i}`), visibleToInterns: true, members: ["A201"], access: {} }));
  const { share, links } = setup({ links: full });
  await expect(share({ links: [doc("one-more")] })).rejects.toMatchObject({ code: "INVALID_REQUEST", message: expect.stringContaining("20 links") });
  expect(await share({ linkIds: full.map(link => link.id) })).toMatchObject({ shared: 20 });
  expect(links()).toHaveLength(20);
});

test("resources follow the roster: joining, moving, leaving, archive and restore", async () => {
  const { share, team, sees, links, db } = setup({ size: 3 });
  await share({ links: [repo("api"), doc("guide")] });
  await share({ teamId: "T2", links: [doc("lyra-only")] });
  await team("team.addMembers", { id: "T1", members: ["A300"] });
  expect(await sees("A300")).toEqual(["api", "guide"]);
  await db.collection("github_grants").insertOne({ _id: "olentra/api#A001", applicationId: "A001", status: "granted" });
  await team("team.moveMember", { id: "T1", toId: "T2", applicationId: "A001" });
  expect(await sees("A001")).toEqual(["lyra-only"]);
  expect(db.rows("github_grants").get("olentra/api#A001").teamRevocation).toMatchObject({ projectId: "P1", linkId: links()[0].id });
  await team("team.removeMember", { id: "T1", applicationId: "A002" });
  expect(await sees("A002")).toEqual([]);
  await team("team.archive", { id: "T1" });
  expect(await sees("A003")).toEqual([]);
  expect(links()[0].teamIds).toEqual(["T1"]);
  await expect(share({ links: [doc("late")] })).rejects.toMatchObject({ code: "CONFLICT" });
  await team("team.restore", { id: "T1" });
  expect(await sees("A003")).toEqual(["api", "guide"]);
});

test("an emptied team keeps its resources closed, and they open to whoever joins next", async () => {
  const { share, team, sees, links } = setup({ size: 1 });
  await share({ links: [doc("guide")] });
  await team("team.removeMember", { id: "T1", applicationId: "A001" });
  expect(links()[0]).toMatchObject({ teamIds: ["T1"], members: [] });
  expect(await sees("A201")).toEqual([]);
  await team("team.addMembers", { id: "T1", members: ["A300"] });
  expect(await sees("A300")).toEqual(["guide"]);
});

test("taking a team off the project removes only its assignment; a personal assignment survives", async () => {
  const { share, team, sees, links, db } = setup({ size: 2, links: [{ id: "L1", ...doc("design"), visibleToInterns: true, members: ["A300"], access: {} }], direct: ["A300"] });
  await share({ linkIds: ["L1"], links: [doc("guide")] });
  await share({ teamId: "T2", links: [doc("guide")] });
  await team("team.unassignProject", { id: "T1", projectId: "P1" });
  expect(links().map(link => [link.label, link.teamIds, link.members])).toEqual([["design", undefined, ["A300"]], ["guide", ["T2"], []]]);
  expect(await sees("A300")).toEqual(["design"]);
  expect(await sees("A201")).toEqual(["guide"]);
  expect(db.rows("projects").get("P1").teamIds).toEqual(["T2"]);
});

test("removing a repository from a 50-member team records every removal for the GitHub sync", async () => {
  const { share, unshare, links, db, orion } = setup({ size: 50 });
  expect(await share({ links: [repo("api")] })).toMatchObject({ recipientCount: 50 });
  for (const id of orion) await db.collection("github_grants").insertOne({ _id: `olentra/api#${id}`, applicationId: id, status: "granted" });
  expect((await unshare([links()[0].id])).affectedApplications).toHaveLength(50);
  expect([...db.rows("github_grants").values()].filter(row => row.teamRevocation?.linkId === links()[0].id)).toHaveLength(50);
});

test("who may share: project managers only, Maintain and Admin for admins only, mentors only for teams they mentor in full", async () => {
  const { share, links, db } = setup({ size: 2, links: [{ id: "L1", ...repo("infra", { role: "admin" }), visibleToInterns: true, members: ["A201"], access: {} }] });
  for (const method of ["project.link.shareTeam", "project.link.unshareTeam"]) {
    expect(() => authorizeStaff(method, {}, { ...manager, permissions: ["teams.read", "teams.manage", "projects.read"] } as any)).toThrow();
    expect(() => authorizeStaff(method, {}, manager as any)).not.toThrow();
  }
  const batch = { links: [doc("guide")] };
  await expect(share(batch, { ...manager, permissions: ["teams.read", "teams.manage", "projects.read"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(share(batch, { id: "i", role: "intern", applicationId: "A001" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  for (const role of ["maintain", "admin"]) await expect(share({ links: [repo("x", { role })] }, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(share({ linkIds: ["L1"] }, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await db.collection("interns").updateOne({ applicationId: "A001" }, { $set: { mentorId: "men1" } });
  await expect(share(batch, mentor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(links()).toHaveLength(1);
  await db.collection("interns").updateOne({ applicationId: "A002" }, { $set: { mentorId: "men1" } });
  expect(await share(batch, mentor)).toMatchObject({ created: 1 });
});

test("only active interns on the project receive team resources, and test data never mixes with real teams", async () => {
  const { share, sees, db } = setup({ size: 3 });
  await db.collection("interns").updateOne({ applicationId: "A001" }, { $set: { status: "Completed" } });
  await db.collection("projects").updateOne({ _id: "P1" }, { $pull: { team: "A002" } });
  expect(await share({ links: [doc("guide")] })).toMatchObject({ recipientCount: 1, affectedApplications: ["A003"] });
  expect(await sees("A001")).toEqual([]);
  await db.collection("teams").updateOne({ _id: "T1" }, { $set: { test: true } });
  await expect(share({ links: [doc("other")] })).rejects.toMatchObject({ code: "CONFLICT" });
});

test("an intern's copy of a link never carries who else has it or which teams it belongs to", () => {
  const [link]: any[] = internLinks([{ id: "L1", ...doc("guide"), teamIds: ["T1"], members: [], resolvedMemberIds: ["A001", "A002"], audienceVersion: 3 }], "A001");
  expect(link.label).toBe("guide");
  for (const field of ["teamIds", "members", "resolvedMemberIds", "audienceVersion"]) expect(link).not.toHaveProperty(field);
  expect(internLinks([{ id: "L1", ...doc("guide"), teamIds: ["T1"] }], "A001")).toEqual([]);
});
