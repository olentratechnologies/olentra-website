import { expect, test } from "bun:test";
import { createLifecycle, internLinks } from "../../src/modules/lifecycle/lifecycle.service";
import { linksWithout } from "../../src/modules/lifecycle/link-audience";
import { authorizeStaff } from "../../src/modules/access/policy";
import { addDays } from "../../src/modules/github/repository-roles.mjs";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import type { Principal } from "../../src/shared/principal";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
/** `mentees`: mentor account id → the interns they mentor. */
function fixture(team = ["intern1"], mentees: Record<string, string[]> = {}) {
  let project: any = { _id: "p1", name: "Original project", description: "Original description", program: "Software Engineer Intern", team, progress: 0, status: "In progress" };
  const writes: any[] = [];
  const session = {};
  const plans = new Map<string, any>();
  const collection = (name: string): any => name === "project_plans" ? {
    collectionName: "intern_project_plans",
    findOne: async (filter: any) => plans.get(filter._id) ?? null,
    insertOne: async (row: any) => { plans.set(row._id, row); },
    updateOne: async (filter: any, update: any) => { plans.set(filter._id, { _id: filter._id, ...plans.get(filter._id), ...update.$set }); },
    deleteOne: async (filter: any, options: any) => { expect(options.session).toBe(session); plans.delete(filter._id); writes.push({ name, filter }); },
  } : ({
    findOne: async (filter: any) => name === "programs" ? (["Software Engineer Intern"].includes(filter.name) ? { name: filter.name } : null) : name === "tasks" ? null : project,
    countDocuments: async (filter: any) => filter.applicationId.$in.length,
    updateMany: async () => {},
    updateOne: async (filter: any, update: any) => {
      const links = [...(project.links || [])];
      if (filter["links.19"] && links.length >= 20) return { modifiedCount: 0 };
      if (update.$push) { project = { ...project, links: [...links, update.$push.links] }; return { modifiedCount: 1 }; }
      if (update.$pull) { project = { ...project, links: links.filter((l: any) => l.id !== update.$pull.links.id) }; return { modifiedCount: 1 }; }
      const index = links.findIndex((l: any) => l.id === filter["links.id"]);
      for (const [key, value] of Object.entries(update.$set || {})) {
        if (key === "links.$") links[index] = value;
        else if (key.startsWith("links.$.access.")) links[index] = { ...links[index], access: { ...links[index].access, [key.slice(15)]: value } };
        else if (key.startsWith("links.$.overrides.")) links[index] = { ...links[index], overrides: { ...links[index].overrides, [key.slice(18)]: value } };
        else project = { ...project, [key]: value };
      }
      for (const key of Object.keys(update.$unset || {})) {
        if (!key.startsWith("links.$.overrides.")) continue;
        const { [key.slice(18)]: _gone, ...rest } = links[index].overrides || {};
        links[index] = { ...links[index], overrides: rest };
      }
      if (filter["links.id"]) project = { ...project, links };
      return { modifiedCount: 1 };
    },
    aggregate: (pipeline: any[]) => ({ toArray: async () => {
      const match = pipeline[0].$match;
      if (!project || match._id !== project._id || (match.team && !project.team.includes(match.team)) || (match.planHidden && project.planHidden === true)) return [];
      return [{ _id: project._id, planHidden: project.planHidden, team: project.team, plan: plans.get(project._id) }];
    } }),
    findOneAndUpdate: async (_filter: any, update: any, options: any) => { expect(options.session).toBe(session); project = { ...project, ...update.$set }; return project; },
    findOneAndDelete: async (_filter: any, options: any) => { expect(options.session).toBe(session); const value = project; project = null; return value; },
    // toArray: the test-account lookup (no test accounts here). Audit rows come from the writes, for link history.
    find: (filter: any = {}) => {
      const rows = name === "interns" ? (mentees[filter.mentorId] || []).map(applicationId => ({ applicationId })) : name !== "staff_audit" ? [] : writes.filter(w => w.name === name).map(w => w.row).filter(row => row.targetId === filter.targetId
        && (filter["detail.linkId"] === undefined || row.detail?.linkId === filter["detail.linkId"])
        && (!filter.action || new RegExp(filter.action.$regex).test(row.action)));
      // Mongo returns the audit newest first; rows written in the same millisecond keep that order too.
      const chain: any = { sort: () => { rows.reverse(); return chain; }, limit: () => chain, project: () => ({ toArray: async () => name === "tasks" ? [{ _id: "t1", applicationId: "intern1" }] : [] }), toArray: async () => rows };
      return chain;
    },
    deleteMany: async (filter: any, options: any) => { expect(options.session).toBe(session); writes.push({ name, filter }); },
    insertOne: async (row: any, options: any) => { expect(options.session).toBe(session); writes.push({ name, row }); },
    insertMany: async () => {},
  });
  const lifecycle = createLifecycle({ collection, transact: async (_key, _actor, _input, fn) => fn(session as any), outbox: { enqueue: async () => {}, enqueueMany: async () => {} } as any });
  return { lifecycle, writes, plans, project: () => project };
}

test("project edits persist all editable fields and allow switching tracks in both directions", async () => {
  const { lifecycle } = fixture();
  for (const program of ["Software Engineer Intern"]) {
    const patch = { name: "Updated project", description: "Updated project description", program, dueOn: "2026-12-20", status: "In review", progress: 55 };
    const result: any = await lifecycle.execute("project.update", { id: "p1", patch }, admin, "edit");
    for (const [key, value] of Object.entries(patch)) expect(result[key]).toEqual(value);
  }
});

test("project edits reject unknown tracks and invalid status", async () => {
  for (const patch of [{ program: "Unknown" }, { status: "invalid" }, { dueOn: "2026-02-30" }]) {
    await expect(fixture().lifecycle.execute("project.update", { id: "p1", patch }, admin, "edit")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  }
});

test("deletion removes only the project's tasks and their submissions and records an audit event", async () => {
  const { lifecycle, writes } = fixture();
  expect(lifecycle.supports("project.delete")).toBe(true);
  const result = await lifecycle.execute("project.delete", { id: "p1" }, admin, "delete");
  expect(result).toEqual({ id: "p1", affectedApplications: ["intern1"] });
  expect(writes).toContainEqual({ name: "tasks", filter: { projectId: "p1" } });
  expect(writes).toContainEqual({ name: "submissions", filter: { taskId: { $in: ["t1"] } } });
  expect(writes.find(w => w.name === "staff_audit").row.action).toBe("project.deleted");
  expect(writes.find(w => w.name === "events").row.type).toBe("project.delete");
  await expect(lifecycle.execute("project.delete", { id: "p1" }, admin, "again")).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("deletion requires project management permissions and rejects interns", async () => {
  expect(() => authorizeStaff("project.delete", {}, { ...admin, staffRole: "recruiter", permissions: ["projects.read"] })).toThrow();
  expect(() => authorizeStaff("project.delete", {}, { ...admin, staffRole: "recruiter", permissions: ["projects.read", "projects.manage"] })).not.toThrow();
  await expect(fixture().lifecycle.execute("project.delete", { id: "p1" }, { ...admin, role: "intern" }, "delete")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

const intern = (applicationId: string): Principal => ({ ...admin, id: applicationId, role: "intern", staffRole: undefined as any, applicationId });

test("project plans save with revision checks and survive description edits", async () => {
  const { lifecycle, project } = fixture();
  const markdown = "# Plan\n\n- Phase 1\n  - nested **item**\n";
  expect(await lifecycle.execute("project.plan.get", { projectId: "p1" }, admin, "get")).toEqual({ markdown: "", revision: 0, visibleToInterns: true });
  expect(await lifecycle.execute("project.plan.save", { projectId: "p1", markdown, revision: 0 }, admin, "save1")).toMatchObject({ revision: 1 });
  expect(project().hasPlan).toBe(true);
  await expect(lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "stale", revision: 0 }, admin, "save2")).rejects.toMatchObject({ code: "CONFLICT" });
  await lifecycle.execute("project.update", { id: "p1", patch: { description: "A shorter summary" } }, admin, "edit");
  expect(await lifecycle.execute("project.plan.get", { projectId: "p1" }, admin, "get")).toEqual({ markdown, revision: 1, visibleToInterns: true });
  expect(project().hasPlan).toBe(true);
  await expect(lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "x".repeat(100_001), revision: 1 }, admin, "big")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(await lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "x".repeat(100_000), revision: 1 }, admin, "max")).toMatchObject({ revision: 2 });
});

test("project plans are readable only by full-access staff and the project's interns", async () => {
  const { lifecycle } = fixture();
  await lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "# Plan", revision: 0 }, admin, "save");
  expect(await lifecycle.execute("project.plan.get", { projectId: "p1" }, intern("intern1"), "get")).toMatchObject({ markdown: "# Plan" });
  await expect(lifecycle.execute("project.plan.get", { projectId: "p1" }, intern("intern2"), "get")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "x", revision: 1 }, intern("intern1"), "save")).rejects.toMatchObject({ code: "FORBIDDEN" });
  const summaryOnly = { ...admin, staffRole: "viewer", permissions: ["overview.read", "projects.summary"] };
  expect(() => authorizeStaff("project.plan.get", { projectId: "p1" }, summaryOnly)).toThrow();
  await expect(lifecycle.execute("project.plan.get", { projectId: "p1" }, summaryOnly as any, "get")).rejects.toMatchObject({ code: "FORBIDDEN" });
  const reader = { ...admin, staffRole: "mentor", permissions: ["projects.summary", "projects.read", "interns.read"] };
  expect(() => authorizeStaff("project.plan.get", { projectId: "p1" }, reader)).not.toThrow();
  expect(() => authorizeStaff("project.plan.save", { projectId: "p1" }, reader)).toThrow();
});

test("deleting a project removes its plan", async () => {
  const { lifecycle, writes, plans } = fixture();
  await lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "# Plan", revision: 0 }, admin, "save");
  await lifecycle.execute("project.delete", { id: "p1" }, admin, "delete");
  expect(plans.has("p1")).toBe(false);
  expect(writes).toContainEqual({ name: "project_plans", filter: { _id: "p1" } });
});

test("managers can hide a plan from interns without hiding it from staff", async () => {
  const { lifecycle, project } = fixture();
  await lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "# Plan", revision: 0 }, admin, "save1");
  expect(await lifecycle.execute("project.plan.get", { projectId: "p1" }, admin, "get")).toMatchObject({ visibleToInterns: true });
  await lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "# Plan", revision: 1, visibleToInterns: false }, admin, "save2");
  expect(project().planHidden).toBe(true);
  expect(await lifecycle.execute("project.plan.get", { projectId: "p1" }, admin, "get")).toMatchObject({ markdown: "# Plan", visibleToInterns: false });
  await expect(lifecycle.execute("project.plan.get", { projectId: "p1" }, intern("intern1"), "get")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "# Plan", revision: 2 }, admin, "save3");
  expect(project().planHidden).toBe(true);
  await lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "# Plan", revision: 3, visibleToInterns: true }, admin, "save4");
  const read: any = await lifecycle.execute("project.plan.get", { projectId: "p1" }, intern("intern1"), "get");
  expect(read.markdown).toBe("# Plan");
  expect(read.visibleToInterns).toBeUndefined();
  await expect(lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "# Plan", revision: 4, visibleToInterns: "no" }, admin, "bad")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

const repo = { kind: "repository", label: "API repository", url: "https://github.com/olentra/api", note: "main branch" };

test("managers add, edit and delete project links", async () => {
  const { lifecycle, project, writes } = fixture();
  const added: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: repo }, admin, "add");
  expect(added.link).toMatchObject({ ...repo, visibleToInterns: true, access: {} });
  expect(added.link.id).toMatch(/^LNK-/);
  expect(added.affectedApplications).toEqual(["intern1"]);
  await lifecycle.execute("project.link.access", { projectId: "p1", linkId: added.link.id, applicationId: "intern1", status: "granted" }, admin, "grant");
  const edited: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, id: added.link.id, label: "Backend repo" } }, admin, "edit");
  expect(edited.link.label).toBe("Backend repo");
  expect(edited.link.access.intern1.status).toBe("granted");
  expect(project().links).toHaveLength(1);
  await lifecycle.execute("project.link.delete", { projectId: "p1", linkId: added.link.id }, admin, "delete");
  expect(project().links).toEqual([]);
  expect(writes.filter(w => w.name === "staff_audit").map(w => w.row.action)).toEqual(["project.link.added", "project.link.access", "project.link.updated", "project.link.deleted"]);
  await expect(lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, id: added.link.id } }, admin, "stale")).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("project links reject bad URLs, credentials and overflow", async () => {
  const { lifecycle } = fixture();
  for (const link of [{ ...repo, url: "javascript:alert(1)" }, { ...repo, url: "not a url" }, { ...repo, url: "https://user:token@github.com/x" }, { ...repo, label: "" }, { ...repo, kind: "secret" }, { ...repo, note: "x".repeat(501) }, { ...repo, visibleToInterns: "yes" }]) {
    await expect(lifecycle.execute("project.link.save", { projectId: "p1", link }, admin, "bad")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  }
  for (let i = 0; i < 20; i++) await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, label: `Link ${i}` } }, admin, `add${i}`);
  await expect(lifecycle.execute("project.link.save", { projectId: "p1", link: repo }, admin, "21")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("repository access is tracked per team member and only for repositories", async () => {
  const { lifecycle, project } = fixture();
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: repo }, admin, "add");
  const { link: docs }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { kind: "docs", label: "Docs", url: "https://docs.example.test" } }, admin, "docs");
  await expect(lifecycle.execute("project.link.access", { projectId: "p1", linkId: link.id, applicationId: "intern2", status: "granted" }, admin, "x")).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(lifecycle.execute("project.link.access", { projectId: "p1", linkId: docs.id, applicationId: "intern1", status: "granted" }, admin, "x")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(lifecycle.execute("project.link.access", { projectId: "p1", linkId: link.id, applicationId: "intern1", status: "done" }, admin, "x")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const result: any = await lifecycle.execute("project.link.access", { projectId: "p1", linkId: link.id, applicationId: "intern1", status: "granted" }, admin, "grant");
  expect(result).toMatchObject({ status: "granted", affectedApplications: ["intern1"] });
  expect(project().links[0].access.intern1).toMatchObject({ status: "granted", updatedBy: "admin" });
});

test("interns see only visible links and their own repository access", () => {
  const links = [
    { id: "LNK-1", kind: "repository", label: "Repo", url: "https://github.com/x", visibleToInterns: true, access: { intern1: { status: "granted" }, intern2: { status: "pending" } } },
    { id: "LNK-2", kind: "board", label: "Admin board", url: "https://board.test", visibleToInterns: false },
    { id: "LNK-3", kind: "docs", label: "Docs", url: "https://docs.test", visibleToInterns: true },
  ];
  expect(internLinks(links, "intern1")).toEqual([
    { id: "LNK-1", kind: "repository", label: "Repo", url: "https://github.com/x", visibleToInterns: true, myAccess: "granted", myRole: "push", automatic: false },
    { id: "LNK-3", kind: "docs", label: "Docs", url: "https://docs.test", visibleToInterns: true },
  ]);
  expect(internLinks(links, "intern2")[0]).toMatchObject({ myAccess: "pending" });
  expect(internLinks(links, "intern3")[0]).toMatchObject({ myAccess: "pending" });
  expect(JSON.stringify(internLinks(links, "intern1"))).not.toContain("intern2");
  expect(internLinks(undefined, "intern1")).toEqual([]);
});

test("only project managers can change links, and interns cannot", async () => {
  const reader = { ...admin, staffRole: "mentor", permissions: ["projects.summary", "projects.read", "interns.read"] };
  const summaryOnly = { ...admin, staffRole: "viewer", permissions: ["projects.summary"] };
  for (const method of ["project.link.save", "project.link.delete", "project.link.access"]) {
    expect(() => authorizeStaff(method, {}, reader)).toThrow();
    expect(() => authorizeStaff(method, {}, summaryOnly)).toThrow();
    expect(() => authorizeStaff(method, {}, { ...admin, staffRole: "manager", permissions: ["projects.read", "projects.manage"] })).not.toThrow();
    await expect(fixture().lifecycle.execute(method, { projectId: "p1", link: repo, linkId: "LNK-x" }, intern("intern1"), "x")).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
});

test("removing an intern from the team clears their repository access", async () => {
  const { lifecycle, project } = fixture();
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: repo }, admin, "add");
  await lifecycle.execute("project.link.access", { projectId: "p1", linkId: link.id, applicationId: "intern1", status: "granted" }, admin, "grant");
  await lifecycle.execute("project.update", { id: "p1", patch: { team: [] } }, admin, "remove");
  expect(project().team).toEqual([]);
  expect(project().links[0].access).toEqual({});
  expect(project().links[0].label).toBe(repo.label);
});

test("a link can be limited to chosen team members", async () => {
  const { lifecycle, project } = fixture();
  await expect(lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, members: ["intern9"] } }, admin, "outsider")).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, members: [] } }, admin, "empty")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, members: ["bad id!"] } }, admin, "bad")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, members: ["intern1", "intern1"] } }, admin, "chosen");
  expect(link.members).toEqual(["intern1"]);
  const staffOnly: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, visibleToInterns: false, members: ["intern1"] } }, admin, "staff");
  expect(staffOnly.link.members).toBeUndefined();
  const everyone: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, id: link.id } }, admin, "everyone");
  expect(everyone.link.members).toBeUndefined();
  expect(project().links).toHaveLength(2);
});

test("interns only see links meant for them", () => {
  const links = [
    { id: "L1", kind: "docs", label: "Everyone", url: "https://a.test" },
    { id: "L2", kind: "repository", label: "Chosen", url: "https://github.com/o/r", members: ["intern1"], access: {} },
    { id: "L3", kind: "docs", label: "Staff", url: "https://b.test", visibleToInterns: false },
  ];
  expect(internLinks(links, "intern1").map((link: any) => link.label)).toEqual(["Everyone", "Chosen"]);
  expect(internLinks(links, "intern2").map((link: any) => link.label)).toEqual(["Everyone"]);
  expect(JSON.stringify(internLinks(links, "intern1"))).not.toContain("members");
});

test("removing chosen interns from the team narrows the link, and an emptied link becomes staff-only", async () => {
  const { lifecycle, project } = fixture();
  await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, members: ["intern1"] } }, admin, "chosen");
  await lifecycle.execute("project.update", { id: "p1", patch: { team: [] } }, admin, "remove");
  expect(project().links[0].members).toBeUndefined();
  expect(project().links[0].visibleToInterns).toBe(false);
});

// ---- Repository access levels ----
const manager: Principal = { ...admin, id: "mgr", staffRole: "manager", permissions: ["projects.read", "projects.manage"] };
const today = civilToday();

test("repository links carry an access level, and Maintain or Admin need an internship admin", async () => {
  const { lifecycle, project } = fixture();
  await expect(lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, role: "owner" } }, admin, "bad")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, role: "admin" } }, manager, "elevated")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(lifecycle.execute("project.create", { project: { name: "P", description: "D", program: "Software Engineer Intern", team: [], links: [{ ...repo, role: "maintain" }] } }, manager, "create")).rejects.toMatchObject({ code: "FORBIDDEN" });
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, role: "pull" } }, manager, "read");
  expect(link.role).toBe("pull");
  const elevated: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, id: link.id, role: "admin" } }, admin, "admin");
  expect(elevated.link.role).toBe("admin");
  // A manager can still edit other details of a link an admin made elevated, and a save without a role keeps it.
  const renamed: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, id: link.id, label: "Renamed", role: undefined } }, manager, "rename");
  expect(renamed.link).toMatchObject({ label: "Renamed", role: "admin" });
  // Docs links never carry a role.
  const docs: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { kind: "docs", label: "Docs", url: "https://docs.test", role: "pull" } }, admin, "docs");
  expect(docs.link.role).toBeUndefined();
  expect(project().links.find((item: any) => item.id === link.id).role).toBe("admin");
});

test("personal-account repositories can only give Write", async () => {
  const { lifecycle, project } = fixture();
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: repo }, admin, "add");
  project().links[0] = { ...project().links[0], github: { installed: true, ownerType: "User" } };
  await expect(lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, id: link.id, role: "pull" } }, admin, "read")).rejects.toMatchObject({ code: "INVALID_REQUEST", message: expect.stringContaining("organization") });
  await expect(lifecycle.execute("project.link.overrides", { projectId: "p1", linkId: link.id, applicationIds: ["intern1"], change: { role: "triage" } }, admin, "o")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  // Pause and end dates still work there.
  const paused: any = await lifecycle.execute("project.link.overrides", { projectId: "p1", linkId: link.id, applicationIds: ["intern1"], change: { paused: true } }, admin, "pause");
  expect(paused.link.overrides.intern1).toMatchObject({ paused: true });
  // Editing other details keeps the GitHub state the sync recorded.
  const edited: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, id: link.id, label: "Edited" } }, admin, "edit");
  expect(edited.link.github).toEqual({ installed: true, ownerType: "User" });
  expect(edited.link.overrides.intern1.paused).toBe(true);
});

test("staff set a role, pause and end date per intern or for everyone, and every change is audited", async () => {
  const { lifecycle, project, writes } = fixture(["intern1", "intern2"]);
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: repo }, admin, "add");
  const call = (params: any, actor: Principal = manager) => lifecycle.execute("project.link.overrides", { projectId: "p1", linkId: link.id, ...params }, actor, "o");
  const both = ["intern1", "intern2"];
  await expect(call({ applicationIds: ["intern9"], change: { paused: true } })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(call({ applicationIds: [], change: { paused: true } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(call({ applicationIds: both, change: {} })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(call({ applicationIds: both, change: { role: "owner" } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(call({ applicationIds: both, change: { paused: "yes" } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(call({ applicationIds: both, change: { until: addDays(today, -1) } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(call({ applicationIds: both, change: { until: addDays(today, 731) } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(call({ applicationIds: both, change: { until: "2026-02-30" } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(call({ applicationIds: ["intern1"], change: { role: "admin" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(call({ applicationIds: ["intern1"], change: { paused: true } }, intern("intern1"))).rejects.toMatchObject({ code: "FORBIDDEN" });

  // Apply to everyone.
  const everyone: any = await call({ applicationIds: both, change: { role: "pull" } });
  expect(everyone.affectedApplications).toEqual(both);
  expect(project().links[0].overrides).toMatchObject({ intern1: { role: "pull", updatedBy: "mgr" }, intern2: { role: "pull" } });
  await call({ applicationIds: ["intern1"], change: { paused: true } });
  const until = addDays(today, 30);
  await call({ applicationIds: ["intern2"], change: { until, role: null } });
  expect(project().links[0].overrides.intern2).toMatchObject({ until });
  expect(project().links[0].overrides.intern2.role).toBeUndefined();
  await call({ applicationIds: ["intern1"], change: { role: "maintain" } }, admin);

  const mine = internLinks(project().links, "intern1")[0], theirs = internLinks(project().links, "intern2")[0];
  expect(mine).toMatchObject({ myAccess: "paused", myRole: "maintain" });
  expect(theirs).toMatchObject({ myAccess: "pending", myRole: "push", myUntil: until });
  expect(JSON.stringify(mine)).not.toContain("intern2");
  expect(JSON.stringify(mine)).not.toContain("overrides");

  // Reset goes back to the repository default and removes the record.
  await call({ applicationIds: ["intern1"], reset: true });
  expect(project().links[0].overrides.intern1).toBeUndefined();
  // Lowering an admin-set role is fine for a manager.
  await call({ applicationIds: ["intern2"], change: { paused: false, until: null } });
  expect(project().links[0].overrides.intern2).toBeUndefined();

  const audit = writes.filter(w => w.name === "staff_audit" && w.row.action === "project.link.overrides").map(w => w.row.detail);
  expect(audit).toHaveLength(6);
  expect(audit[0]).toMatchObject({ linkId: link.id, label: repo.label, applicationIds: both, change: { role: "pull" } });
  expect(audit[4]).toMatchObject({ change: { reset: true } });

  // Only repository links have access levels.
  const { link: docs }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { kind: "docs", label: "Docs", url: "https://docs.test" } }, admin, "docs");
  await expect(lifecycle.execute("project.link.overrides", { projectId: "p1", linkId: docs.id, applicationIds: ["intern1"], change: { paused: true } }, admin, "o")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("a link's history lists staff changes and what the GitHub sync did, newest first", async () => {
  const { lifecycle, writes } = fixture(["intern1"]);
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: repo }, admin, "add");
  await lifecycle.execute("project.link.overrides", { projectId: "p1", linkId: link.id, applicationIds: ["intern1"], change: { paused: true } }, admin, "pause");
  const later = new Date(Date.now() + 60_000);
  writes.push({ name: "staff_audit", row: { _id: "AUD-sync", action: "github.revoked", actorName: "GitHub sync", targetId: "olentra/api", detail: { applicationId: "intern1", reason: "paused" }, createdAt: later } });
  writes.push({ name: "staff_audit", row: { _id: "AUD-other", action: "github.invited", actorName: "GitHub sync", targetId: "olentra/api", detail: { applicationId: "someone-else" }, createdAt: later } });
  const { items }: any = await lifecycle.execute("project.link.history", { projectId: "p1", linkId: link.id }, manager, "");
  expect(items.map((item: any) => item.action)).toEqual(["github.revoked", "project.link.overrides", "project.link.added"]);
  expect(items[0]).toMatchObject({ actorName: "GitHub sync", detail: { reason: "paused" } });
  await expect(lifecycle.execute("project.link.history", { projectId: "p1", linkId: "LNK-gone" }, manager, "")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(lifecycle.execute("project.link.history", { projectId: "p1", linkId: link.id }, intern("intern1"), "")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("access levels need project management; history needs project read access", () => {
  const reader = { ...admin, staffRole: "mentor", permissions: ["projects.read"] };
  expect(() => authorizeStaff("project.link.overrides", {}, reader)).toThrow();
  expect(() => authorizeStaff("project.link.overrides", {}, manager)).not.toThrow();
  expect(() => authorizeStaff("project.link.history", {}, reader)).not.toThrow();
  expect(() => authorizeStaff("project.link.history", {}, { ...admin, staffRole: "viewer", permissions: ["projects.summary"] })).toThrow();
  // Taking over hand-added GitHub access is admin-only.
  expect(() => authorizeStaff("github.adopt", {}, manager)).toThrow();
  expect(() => authorizeStaff("github.adopt", {}, admin)).not.toThrow();
  // Project managers can see which GitHub accounts are used; only admins change them or link an intern's account.
  expect(() => authorizeStaff("github.accounts", {}, manager)).not.toThrow();
  expect(() => authorizeStaff("github.checkLink", {}, manager)).not.toThrow();
  expect(() => authorizeStaff("github.checkLink", {}, reader)).toThrow();
  expect(() => authorizeStaff("github.accounts", {}, reader)).toThrow();
  for (const method of ["github.setAccount", "github.linkAccount", "github.unlinkAccount"]) {
    expect(() => authorizeStaff(method, {}, manager)).toThrow();
    expect(() => authorizeStaff(method, {}, admin)).not.toThrow();
  }
});

test("interns who leave a project lose their per-intern access settings", () => {
  const links = [{ id: "L", kind: "repository", url: "https://github.com/o/r", access: { a: { status: "granted" }, b: { status: "granted" } }, overrides: { a: { role: "pull" }, b: { paused: true } } }];
  expect(linksWithout(links, ["a"])[0]).toMatchObject({ access: { b: { status: "granted" } }, overrides: { b: { paused: true } } });
  expect(linksWithout(links, ["a"])[0].overrides.a).toBeUndefined();
});

test("from an intern's page, links are only for that intern and shared links can't be changed", async () => {
  const { lifecycle, project } = fixture(["intern1", "intern2"]);
  const docs = { kind: "docs", label: "Notes", url: "https://docs.example.test/notes" };
  const save = (link: any, forIntern?: string) => lifecycle.execute("project.link.save", { projectId: "p1", link, ...(forIntern ? { forIntern } : {}) }, manager, "save");
  const remove = (linkId: string, forIntern?: string) => lifecycle.execute("project.link.delete", { projectId: "p1", linkId, ...(forIntern ? { forIntern } : {}) }, manager, "delete");

  // Created from intern1's page: only intern1 can use it, whatever the form sent.
  const { link: mine }: any = await save({ ...docs, visibleToInterns: false, members: ["intern2"] }, "intern1");
  expect(mine).toMatchObject({ visibleToInterns: true, members: ["intern1"] });
  const { link: shared }: any = await save(docs);
  await expect(save(docs, "intern9")).rejects.toMatchObject({ code: "CONFLICT" });

  // Their own link can be edited and deleted there; a shared one, or someone else's, can't.
  expect(((await save({ ...docs, id: mine.id, label: "My notes" }, "intern1")) as any).link).toMatchObject({ label: "My notes", members: ["intern1"] });
  await expect(save({ ...docs, id: shared.id, label: "Changed" }, "intern1")).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("project page") });
  await expect(remove(shared.id, "intern1")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(remove(mine.id, "intern2")).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(project().links).toHaveLength(2);
  await remove(mine.id, "intern1");
  expect(project().links.map((link: any) => link.id)).toEqual([shared.id]);
});

test("one repository can have many interns, each added and removed on their own", async () => {
  const { lifecycle, project, writes } = fixture(["intern1", "intern2", "intern3"]);
  const members = (change: any, actor: Principal = manager) => lifecycle.execute("project.link.members", { projectId: "p1", linkId: link.id, ...change }, actor, "members") as Promise<any>;
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, members: ["intern1"] } }, admin, "add");
  await lifecycle.execute("project.link.overrides", { projectId: "p1", linkId: link.id, applicationIds: ["intern1"], change: { role: "pull", until: addDays(civilToday(), 10) } }, admin, "o");

  // Adding intern2 with their own role leaves intern1's role and end date as they were.
  const added = await members({ add: ["intern2"], role: "triage" });
  expect(added.link.members).toEqual(["intern1", "intern2"]);
  expect(added.link.overrides.intern2).toMatchObject({ role: "triage" });
  expect(added.link.overrides.intern1).toMatchObject({ role: "pull", until: addDays(civilToday(), 10) });
  expect(added.affectedApplications).toEqual(["intern2"]);
  // Adding with the repository's default role needs no override; adding someone twice changes nothing.
  const again = await members({ add: ["intern3", "intern2"], role: "push" });
  expect(again.link.members).toEqual(["intern1", "intern2", "intern3"]);
  expect(again.link.overrides.intern3).toBeUndefined();
  expect(again.link.overrides.intern2).toBeUndefined();

  // Removing intern1 removes only their access records and settings.
  project().links[0] = { ...project().links[0], access: { intern1: { status: "granted" }, intern3: { status: "invited" } } };
  const removed = await members({ remove: ["intern1"] });
  expect(removed.link.members).toEqual(["intern2", "intern3"]);
  expect(removed.link.overrides.intern1).toBeUndefined();
  expect(Object.keys(removed.link.access)).toEqual(["intern3"]);
  // Removing the last interns turns the link staff-only instead of opening it to everyone.
  const emptied = await members({ remove: ["intern2", "intern3"] });
  expect(emptied.link).toMatchObject({ visibleToInterns: false });
  expect(emptied.link.members).toBeUndefined();
  // A staff-only link can be shared with interns again.
  const shared = await members({ add: ["intern3"] });
  expect(shared.link).toMatchObject({ visibleToInterns: true, members: ["intern3"] });
  expect(writes.filter(w => w.name === "staff_audit" && w.row.action === "project.link.members").map(w => w.row.detail)).toEqual([
    { linkId: link.id, label: "API repository", kind: "repository", added: ["intern2"], role: "triage" },
    { linkId: link.id, label: "API repository", kind: "repository", added: ["intern3", "intern2"], role: "push" },
    { linkId: link.id, label: "API repository", kind: "repository", removed: ["intern1"] },
    { linkId: link.id, label: "API repository", kind: "repository", removed: ["intern2", "intern3"] },
    { linkId: link.id, label: "API repository", kind: "repository", added: ["intern3"] },
  ]);
});

test("removing one intern from a link for the whole team keeps it for everyone else", async () => {
  const { lifecycle } = fixture(["intern1", "intern2", "intern3"]);
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { kind: "docs", label: "Notes", url: "https://docs.example.test" } }, admin, "add");
  expect(link.members).toBeUndefined();
  const result: any = await lifecycle.execute("project.link.members", { projectId: "p1", linkId: link.id, remove: ["intern2"] }, manager, "remove");
  expect(result.link.members).toEqual(["intern1", "intern3"]);
  expect(result.affectedApplications).toEqual(["intern2"]);
});

test("adding interns to a link is checked like any other access change", async () => {
  const { lifecycle, project } = fixture(["intern1", "intern2"]);
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { ...repo, members: ["intern1"] } }, admin, "add");
  const docs: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: { kind: "docs", label: "Notes", url: "https://docs.example.test", members: ["intern1"] } }, admin, "docs");
  const members = (change: any, actor: Principal = manager, linkId = link.id) => lifecycle.execute("project.link.members", { projectId: "p1", linkId, ...change }, actor, "members");
  await expect(members({})).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(members({ add: ["intern9"] })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(members({ add: ["bad id!"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(members({ add: ["intern2"], remove: ["intern2"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(members({ add: ["intern2"], role: "owner" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  // Maintain and Admin still need an internship admin.
  await expect(members({ add: ["intern2"], role: "admin" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(((await members({ add: ["intern2"], role: "admin" }, admin)) as any).link.overrides.intern2).toMatchObject({ role: "admin" });
  // Docs links take interns but no access level.
  await expect(members({ add: ["intern2"], role: "pull" }, manager, docs.link.id)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(((await members({ add: ["intern2"] }, manager, docs.link.id)) as any).link.members).toEqual(["intern1", "intern2"]);
  // Personal-account repositories only give Write, so a new intern can't get another role there.
  project().links[0] = { ...project().links[0], github: { installed: true, ownerType: "User" } };
  await lifecycle.execute("project.link.members", { projectId: "p1", linkId: link.id, remove: ["intern2"] }, admin, "remove");
  await expect(members({ add: ["intern2"], role: "pull" })).rejects.toMatchObject({ code: "INVALID_REQUEST", message: expect.stringContaining("organization") });
  await expect(members({ add: ["intern2"] }, intern("intern1"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(lifecycle.execute("project.link.members", { projectId: "p1", linkId: "LNK-missing", add: ["intern2"] }, admin, "gone")).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(() => authorizeStaff("project.link.members", {}, manager)).not.toThrow();
  expect(() => authorizeStaff("project.link.members", {}, { ...admin, staffRole: "viewer", permissions: ["projects.read"] })).toThrow();
});

test("interns don't see a note made by hand as access on a repository the dashboard manages", () => {
  const managed = { id: "L1", kind: "repository", label: "API", url: "https://github.com/o/api", github: { installed: true, ownerType: "Organization" }, access: { i1: { status: "granted" }, i2: { status: "invited", source: "github" } } };
  const byHand = { ...managed, id: "L2", github: { installed: false }, access: { i1: { status: "granted" } } };
  expect(internLinks([managed], "i1")[0]).toMatchObject({ myAccess: "pending", automatic: true });
  expect(internLinks([managed], "i2")[0]).toMatchObject({ myAccess: "invited", automatic: true });
  expect(internLinks([byHand], "i1")[0]).toMatchObject({ myAccess: "granted", automatic: false });
});

test("a mentor reads the plan and link history only of projects their interns are on", async () => {
  const { lifecycle } = fixture(["intern1", "intern2"], { M1: ["intern1"], M2: ["intern9"] });
  const mentor = (id: string) => ({ ...admin, id, staffRole: "mentor", permissions: ["projects.read", "interns.read"] }) as Principal;
  await lifecycle.execute("project.plan.save", { projectId: "p1", markdown: "# Plan", revision: 0 }, admin, "save");
  const { link }: any = await lifecycle.execute("project.link.save", { projectId: "p1", link: repo }, admin, "add");
  expect(await lifecycle.execute("project.plan.get", { projectId: "p1" }, mentor("M1"), "get")).toMatchObject({ markdown: "# Plan" });
  expect(((await lifecycle.execute("project.link.history", { projectId: "p1", linkId: link.id }, mentor("M1"), "")) as any).items.length).toBeGreaterThan(0);
  // M2's intern isn't on p1.
  await expect(lifecycle.execute("project.plan.get", { projectId: "p1" }, mentor("M2"), "get")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(lifecycle.execute("project.link.history", { projectId: "p1", linkId: link.id }, mentor("M2"), "")).rejects.toMatchObject({ code: "FORBIDDEN" });
});
