import { expect, test } from "bun:test";
import { createTeams } from "../../src/modules/teams/teams.service";
import { authorizeStaff } from "../../src/modules/access/policy";
import { memoryDb } from "./memory-db";

const admin = { id: "admin", role: "company" as const, staffRole: "admin", name: "Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const manager = { ...admin, id: "mgr", staffRole: "manager", permissions: ["interns.read", "projects.read", "projects.manage"] };
const viewer = { ...admin, id: "view", staffRole: "mentor-like", permissions: ["interns.read", "projects.read"] };
const intern = { id: "acct", role: "intern" as const, name: "I", email: "i@example.test", applicationId: "A001", sessionVersion: 1 };

function setup(count = 52) {
  const db = memoryDb();
  for (let i = 1; i <= count; i++) {
    const appId = `A${String(i).padStart(3, "0")}`;
    void db.collection("applications").insertOne({ _id: appId, name: `Intern ${String(i).padStart(3, "0")}`, email: `${appId}@example.test`, college: ["IIT", "NIT"][i % 2], program: "Software Engineer Intern", githubAccount: i === 1 ? { login: "first-dev" } : undefined });
    void db.collection("interns").insertOne({ _id: `INT-${appId}`, applicationId: appId, batch: i <= 50 ? "Batch 1" : "Batch 2", status: "Active" });
  }
  void db.collection("projects").insertOne({ _id: "P1", name: "Orchestrator", team: ["A099"], links: [{ id: "L1", kind: "repository", url: "https://github.com/o/r", members: ["A001"], access: { A001: { status: "granted" } } }] });
  const teams = createTeams({ collection: db.collection, transact: async (_key, _actor, _input, fn) => fn({} as any) });
  let n = 0;
  const run = (method: string, params: any = {}, actor: any = admin) => teams.execute(method, params, actor, `k${++n}`);
  return { db, teams, run };
}

test("build teams for a batch: preview, then create exactly what was shown", async () => {
  const { run, db } = setup();
  expect(await run("team.settings")).toEqual({ size: 5, leftover: "smaller" });
  const plan: any = await run("team.plan", { batch: "Batch 1", leftover: "smaller", mix: "random", seed: 9 });
  expect(plan.total).toBe(50);
  expect(plan.teams).toHaveLength(10);
  expect(plan.teams.every((team: any) => team.members.length === 5)).toBe(true);
  const created: any = await run("team.createMany", { batch: "Batch 1", program: "Software Engineer Intern", teams: plan.teams.map((team: any) => ({ name: team.name, members: team.members.map((m: any) => m.id) })) });
  expect(created.created).toBe(10);
  expect(db.rows("team_memberships").size).toBe(50);
  expect((await run("team.unassigned", { batch: "Batch 1" }) as any).total).toBe(0);
  expect((await run("team.batches") as any).batches).toEqual([{ batch: "Batch 1", active: 50, unassigned: 0 }, { batch: "Batch 2", active: 2, unassigned: 2 }]);
  const next: any = await run("team.plan", { batch: "Batch 2", size: 5, leftover: "individual" });
  expect(next.teams).toHaveLength(0);
  expect(next.individuals).toHaveLength(2);
  const list: any = await run("team.list", { batch: "Batch 1" });
  expect(list.total).toBe(10);
  expect(list.counts).toEqual({ Active: 10 });
});

test("the Active / Archived counts match the list: same batch, mode and search", async () => {
  const { run, db } = setup(12);
  await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001"] });
  const { ids: [vega] }: any = await run("team.create", { name: "Vega", batch: "Batch 1", members: ["A002"] });
  await run("team.archive", { id: vega });
  await db.collection("teams").insertOne({ _id: "TEAM-test", test: true, name: "Test team", nameKey: "test team", batch: "Batch 1", members: [], projectIds: [], status: "Active", createdOn: new Date().toISOString(), revision: 1 });
  await db.collection("teams").insertOne({ _id: "TEAM-b2", name: "Other batch", nameKey: "other batch", batch: "Batch 2", members: [], projectIds: [], status: "Active", createdOn: new Date().toISOString(), revision: 1 });
  const list: any = await run("team.list", { batch: "Batch 1" });
  expect(list.items.map((team: any) => team.name)).toEqual(["Orion"]);
  expect(list.counts).toEqual({ Active: 1, Archived: 1 });
  expect((await run("team.list", { batch: "Batch 1", search: "vega" }) as any).counts).toEqual({ Archived: 1 });
  expect((await run("team.list", { batch: "all" }) as any).counts).toEqual({ Active: 2, Archived: 1 });
});

test("an intern can be in only one active team, and only active interns can join", async () => {
  const { run, db } = setup(12);
  await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] });
  await expect(run("team.create", { name: "Vega", batch: "Batch 1", members: ["A002", "A003"] })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Intern 002 (Orion)") });
  await expect(run("team.create", { name: "orion", batch: "Batch 1", members: ["A004"] })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(run("team.createMany", { batch: "Batch 1", teams: [{ name: "X", members: ["A005"] }, { name: "Y", members: ["A005"] }] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await db.collection("interns").updateOne({ _id: "INT-A006" }, { $set: { status: "Completed" } });
  await expect(run("team.create", { name: "Lyra", batch: "Batch 1", members: ["A006"] })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Only active interns") });
  await expect(run("team.create", { name: "Big", batch: "Batch 1", members: Array.from({ length: 51 }, (_, i) => `B${i}`) })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("assigning a project adds the team; removing members only removes who the team added", async () => {
  const { run, db } = setup(12);
  const { ids: [teamId] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002", "A099"].filter(id => id !== "A099") });
  await run("team.addMembers", { id: teamId, members: ["A003"] });
  await run("team.assignProject", { id: teamId, projectId: "P1" });
  let project = db.rows("projects").get("P1");
  expect(project.team.sort()).toEqual(["A001", "A002", "A003", "A099"]);
  expect(project.teamSources).toEqual({ A001: teamId, A002: teamId, A003: teamId });
  expect(project.teamIds).toEqual([teamId]);
  // Joining later puts them on the team's projects too.
  await run("team.addMembers", { id: teamId, members: ["A004"] });
  expect(db.rows("projects").get("P1").team).toContain("A004");
  // Unfinished work blocks removal, with the task named.
  await db.collection("tasks").insertOne({ _id: "T1", projectId: "P1", applicationId: "A001", title: "API design", status: "In progress" });
  await expect(run("team.removeMember", { id: teamId, applicationId: "A001" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("“API design”") });
  await db.collection("tasks").updateOne({ _id: "T1" }, { $set: { status: "Approved" } });
  await run("team.removeMember", { id: teamId, applicationId: "A001" });
  project = db.rows("projects").get("P1");
  expect(project.team).not.toContain("A001");
  expect(project.links[0].access).toEqual({});
  expect(project.links[0].visibleToInterns).toBe(false);
  expect(db.rows("team_memberships").has("A001")).toBe(false);
  // Someone added to the project directly stays when the team leaves.
  await run("team.unassignProject", { id: teamId, projectId: "P1" });
  expect(db.rows("projects").get("P1").team).toEqual(["A099"]);
  expect(db.rows("teams").get(teamId).projectIds).toEqual([]);
});

test("moving a member between teams carries them to the new team's projects", async () => {
  const { run, db } = setup(12);
  const { ids: [a] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] });
  const { ids: [b] }: any = await run("team.create", { name: "Vega", batch: "Batch 1", members: ["A003"] });
  await run("team.assignProject", { id: b, projectId: "P1" });
  await run("team.update", { id: a, patch: { leadId: "A002" } });
  await run("team.moveMember", { id: a, toId: b, applicationId: "A002" });
  expect(db.rows("teams").get(a).members).toEqual(["A001"]);
  expect(db.rows("teams").get(a).leadId).toBeNull();
  expect(db.rows("teams").get(b).members).toEqual(["A003", "A002"]);
  expect(db.rows("projects").get("P1").team).toContain("A002");
  expect(db.rows("team_memberships").get("A002").teamId).toBe(b);
  await expect(run("team.update", { id: b, patch: { leadId: "A009" } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("archiving frees members; restoring checks they're still free", async () => {
  const { run } = setup(12);
  const { ids: [a] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001"] });
  await run("team.archive", { id: a });
  await expect(run("team.addMembers", { id: a, members: ["A002"] })).rejects.toMatchObject({ code: "CONFLICT" });
  await run("team.create", { name: "Vega", batch: "Batch 1", members: ["A001"] });
  await expect(run("team.restore", { id: a })).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await run("team.list", { status: "Archived" }) as any).total).toBe(1);
});

test("team size and leftover defaults are settings", async () => {
  const { run } = setup(30);
  await run("team.settings.save", { size: 10, leftover: "spread" });
  expect(await run("team.settings")).toEqual({ size: 10, leftover: "spread" });
  expect((await run("team.plan", { batch: "Batch 1" }) as any).teams.map((team: any) => team.members.length)).toEqual([10, 10, 10]);
  await expect(run("team.settings.save", { size: 0, leftover: "spread" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("team.settings.save", { size: 51, leftover: "spread" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("who may view and manage teams", async () => {
  const { run } = setup(5);
  expect((await run("team.list", {}, viewer) as any).total).toBe(0);
  await expect(run("team.create", { name: "X", batch: "Batch 1", members: [] }, viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await run("team.create", { name: "X", batch: "Batch 1", members: [] }, manager);
  await expect(run("team.list", {}, intern)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(() => authorizeStaff("team.create", {}, viewer as any)).toThrow();
  expect(() => authorizeStaff("team.list", {}, viewer as any)).not.toThrow();
  expect(() => authorizeStaff("team.create", {}, manager as any)).not.toThrow();
  expect(() => authorizeStaff("team.list", {}, { ...viewer, permissions: ["overview.read"] } as any)).toThrow();
  expect(() => authorizeStaff("team.create", {}, { ...viewer, permissions: ["interns.read", "teams.read", "teams.manage"] } as any)).not.toThrow();
});

test("an intern sees their own team with names and GitHub usernames, never emails", async () => {
  const { run, teams } = setup(6);
  const { ids: [a] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] });
  await run("team.update", { id: a, patch: { leadId: "A002" } });
  await run("team.assignProject", { id: a, projectId: "P1" });
  const mine: any = await teams.myTeam("A001");
  expect(mine).toMatchObject({ name: "Orion", leadId: "A002", projects: [{ id: "P1", name: "Orchestrator" }] });
  expect(mine.members.find((m: any) => m.id === "A001")).toMatchObject({ isYou: true, githubLogin: "first-dev" });
  expect(mine.members.find((m: any) => m.id === "A002").isLead).toBe(true);
  expect(JSON.stringify(mine)).not.toContain("@example.test");
  expect(await teams.myTeam("A005")).toBeNull();
});

// ---- Part 2: team tasks, mentors, notifications, progress and export ----
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";

function withLifecycle(count = 6) {
  const base = setup(count);
  const queued: any[] = [];
  const lifecycle = createLifecycle({ collection: base.db.collection, transact: async (_k, _a, _i, fn) => fn({} as any), outbox: { enqueue: async (type: string, payload: any) => { queued.push({ type, payload }); }, enqueueMany: async (items: any[]) => { queued.push(...items); } } as any });
  return { ...base, lifecycle, queued };
}

test("a task for the whole team creates one task per member, grouped, each reviewed on its own", async () => {
  const { run, db, lifecycle, queued } = withLifecycle();
  const { ids: [teamId] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002", "A003"] });
  await run("team.assignProject", { id: teamId, projectId: "P1" });
  const created: any = await lifecycle.execute("task.createMany", { projectId: "P1", teamId, applicationIds: ["A001", "A002", "A003"], title: "API design", description: "Design the API", dueOn: "2030-01-10", required: true }, admin, "tc1");
  expect(created).toHaveLength(3);
  expect(new Set(created.map((task: any) => task.teamTaskId)).size).toBe(1);
  expect(created.every((task: any) => task.teamId === teamId && task.status === "Todo")).toBe(true);
  expect(queued.filter(item => item.type === "taskAssigned")).toHaveLength(3);
  await db.collection("tasks").updateOne({ _id: created[0].id }, { $set: { status: "Approved" } });
  await db.collection("tasks").updateOne({ _id: created[1].id }, { $set: { status: "Under review" } });
  const grouped: any = await run("team.tasks", { id: teamId });
  expect(grouped.items).toHaveLength(1);
  expect(grouped.items[0]).toMatchObject({ title: "API design", projectName: "Orchestrator", approved: 1, underReview: 1, total: 3 });
  const list: any = await run("team.list", {});
  expect(list.items[0].progress).toEqual({ approved: 1, total: 3 });
  // Interns outside the team or the project are refused.
  await expect(lifecycle.execute("task.createMany", { projectId: "P1", teamId, applicationIds: ["A001", "A004"], title: "X", description: "Y", dueOn: "2030-01-10" }, admin, "tc2")).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(lifecycle.execute("task.createMany", { projectId: "P1", applicationIds: [], title: "X", description: "Y", dueOn: "2030-01-10" }, admin, "tc3")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(() => authorizeStaff("task.createMany", {}, viewer as any)).toThrow();
});

test("team task changes refresh teammates while private copy edits stay with the assignee", async () => {
  const { run, db, teams, lifecycle } = withLifecycle();
  const { ids: [teamId] }: any = await run("team.create", { name: "Orion", members: ["A001", "A002"] });
  await run("team.assignProject", { id: teamId, projectId: "P1" });
  const created: any = await lifecycle.execute("task.createMany", { projectId: "P1", teamId, applicationIds: ["A001"], title: "Team test report", description: "Write the report", dueOn: "2030-01-15" }, admin, "subset-task");
  const task = created[0];
  await db.collection("tasks").updateOne({ _id: task.id }, { $set: { title: "Private rewrite", dueOn: "2030-01-20" } });
  await db.collection("tasks").insertOne({ _id: "TASK-LEGACY", projectId: "P1", applicationId: "A001", teamId, teamTaskId: "GROUP-LEGACY", title: "Private legacy title", dueOn: "2030-01-21", status: "Todo" });

  const mine = await teams.myTeam("A001");
  const teammate = await teams.myTeam("A002");
  expect(mine?.taskGroups[0]).toMatchObject({ title: "Private rewrite", dueOn: "2030-01-20", myTaskId: task.id });
  expect(teammate?.taskGroups).toMatchObject([
    { title: "Team test report", dueOn: "2030-01-15", myTaskId: null, myStatus: null },
    { title: "Team assignment", dueOn: null, myTaskId: null, myStatus: null },
  ]);
  expect([...db.rows("events").values()].find(row => row.type === "task.createMany")?.applicationIds).toEqual(["A001", "A002"]);
  const recipients = [...db.rows("notifications").values()].filter(row => row.title === "A new task is ready").map(row => row.applicationId);
  expect(recipients).toEqual(["A001"]);
});

test("a team mentor becomes every member's mentor, including people who join later; only admins set it", async () => {
  const { run, db } = setup(6);
  await db.collection("accounts").insertOne({ _id: "M1", role: "company", staffRole: "mentor", name: "Meera Mentor" });
  await db.collection("accounts").insertOne({ _id: "R1", role: "company", staffRole: "recruiter", name: "Not a mentor" });
  const { ids: [teamId] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] });
  await expect(run("team.setMentor", { id: teamId, mentorId: "M1" }, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(() => authorizeStaff("team.setMentor", {}, manager as any)).toThrow();
  await expect(run("team.setMentor", { id: teamId, mentorId: "R1" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  // Staff in a custom role marked as a mentor role can be a team's mentor too.
  await db.collection("staff_roles").insertOne({ _id: "ROLE-senior", mentoring: true });
  await db.collection("accounts").insertOne({ _id: "S1", role: "company", staffRole: "ROLE-senior", name: "Sona Senior" });
  await run("team.setMentor", { id: teamId, mentorId: "S1" });
  expect(db.rows("teams").get(teamId).mentorId).toBe("S1");
  await run("team.setMentor", { id: teamId, mentorId: "M1" });
  expect(db.rows("interns").get("INT-A001")).toMatchObject({ mentorId: "M1", mentorName: "Meera Mentor" });
  await run("team.addMembers", { id: teamId, members: ["A003"] });
  expect(db.rows("interns").get("INT-A003").mentorId).toBe("M1");
  await run("team.setMentor", { id: teamId, mentorId: null });
  expect(db.rows("teams").get(teamId).mentorId).toBeUndefined();
  expect(db.rows("interns").get("INT-A001").mentorId).toBe("M1");
});

test("interns are notified when they join, move, leave or get a team project", async () => {
  const { run, db } = setup(6);
  const { ids: [a] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] });
  const { ids: [b] }: any = await run("team.create", { name: "Vega", batch: "Batch 1", members: ["A003"] });
  await run("team.assignProject", { id: a, projectId: "P1" });
  await run("team.moveMember", { id: a, toId: b, applicationId: "A002" });
  await run("team.removeMember", { id: b, applicationId: "A003" });
  const titles = (appId: string) => [...db.rows("notifications").values()].filter((row: any) => row.applicationId === appId).map((row: any) => row.title);
  expect(titles("A001")).toEqual(["You joined team Orion", "Your team has a new project"]);
  expect(titles("A002")).toEqual(["You joined team Orion", "Your team has a new project", "You moved to team Vega"]);
  expect(titles("A003")).toEqual(["You joined team Vega", "You're no longer in team Vega"]);
  expect([...db.rows("notifications").values()].every((row: any) => row.recipientRole === "intern")).toBe(true);
});

test("the export lists one row per member, including empty teams", async () => {
  const { run } = setup(6);
  const { ids: [a] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] });
  await run("team.update", { id: a, patch: { leadId: "A001" } });
  await run("team.assignProject", { id: a, projectId: "P1" });
  await run("team.create", { name: "Empty", batch: "Batch 1", members: [] });
  const { rows }: any = await run("team.export", { status: "Active" });
  expect(rows).toHaveLength(3);
  expect(rows.find((row: any) => row.member === "Intern 001")).toMatchObject({ team: "Orion", lead: "Yes", projects: "Orchestrator", email: "A001@example.test", github: "first-dev" });
  expect(rows.find((row: any) => row.team === "Empty")).toMatchObject({ member: "" });
  expect((await run("team.list", { projectId: "P1" }) as any).items.map((team: any) => team.name)).toEqual(["Orion"]);
});

test("the intern team view shows accessible projects, aggregate progress and only the viewer's task details", async () => {
  const { run, db, teams } = setup(6);
  const { ids: [teamId] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002", "A003"] });
  await db.collection("projects").updateOne({ _id: "P1" }, { $set: { status: "In progress", dueOn: "2030-01-31" } });
  await db.collection("projects").insertOne({ _id: "P2", name: "Restricted project", team: [] });
  await run("team.assignProject", { id: teamId, projectId: "P1" });
  await run("team.assignProject", { id: teamId, projectId: "P2" });
  await db.collection("projects").updateOne({ _id: "P1" }, { $pull: { team: "A003" } });
  await db.collection("projects").updateOne({ _id: "P2" }, { $pull: { team: "A001" } });

  const shared = { projectId: "P1", teamId, teamTaskId: "GROUP-1", title: "Test the onboarding flow", dueOn: "2030-01-15" };
  await db.collection("tasks").insertMany([
    { ...shared, _id: "TASK-MINE", applicationId: "A001", status: "Under review" },
    { ...shared, _id: "TASK-TEAMMATE", applicationId: "A002", status: "Approved", description: "Private task instructions" },
    { ...shared, _id: "TASK-REMOVED", applicationId: "A003", status: "Approved" },
    { _id: "TASK-INDIVIDUAL", projectId: "P1", applicationId: "A001", status: "Todo" },
    { ...shared, _id: "TASK-RESTRICTED", projectId: "P2", teamTaskId: "GROUP-2", applicationId: "A002", status: "Approved" },
  ]);

  const mine = await teams.myTeam("A001");
  expect(mine?.projects).toEqual([{ id: "P1", name: "Orchestrator", status: "In progress", dueOn: "2030-01-31" }]);
  expect(mine?.progress).toEqual({ total: 3, approved: 1, underReview: 1 });
  expect(mine?.taskGroups).toEqual([{
    id: "GROUP-1", projectId: "P1", title: "Test the onboarding flow", dueOn: "2030-01-15",
    total: 2, approved: 1, underReview: 1, myTaskId: "TASK-MINE", myStatus: "Under review",
  }]);
  const json = JSON.stringify(mine);
  for (const value of ["TASK-TEAMMATE", "Private task instructions", "TASK-REMOVED", "Restricted project"]) expect(json).not.toContain(value);
});

test("staff publish announcements and milestones to their team, with normal edit and archive rules", async () => {
  const { run, db, teams } = setup(6);
  const { ids: [teamId] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] });
  await run("team.assignProject", { id: teamId, projectId: "P1" });
  const announcement = { title: "Friday demo", body: "Bring the onboarding dashboard.", pinned: true };
  const milestone = { title: "Prototype", projectId: "P1", ownerId: "A002", dueOn: "2030-01-15", status: "Planned" };
  await expect(run("team.announcement.save", { id: teamId, announcement }, viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("team.milestone.save", { id: teamId, milestone }, intern)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("team.milestone.save", { id: teamId, milestone: { ...milestone, dueOn: "2030-02-30" } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("team.milestone.save", { id: teamId, milestone: { ...milestone, ownerId: "A003" } })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(() => authorizeStaff("team.announcement.save", {}, manager as any)).not.toThrow();
  await run("team.announcement.save", { id: teamId, announcement }, manager);
  await run("team.milestone.save", { id: teamId, milestone }, manager);

  const mine = await teams.myTeam("A001");
  expect(mine?.announcements).toHaveLength(1);
  expect(mine?.milestones).toHaveLength(1);
  const savedAnnouncement = mine!.announcements[0]!;
  const savedMilestone = mine!.milestones[0]!;
  expect(savedAnnouncement).toMatchObject(announcement);
  expect(savedMilestone).toMatchObject({ ...milestone, ownerName: "Intern 002" });
  expect(await teams.myTeam("A003")).toBeNull();

  await db.collection("projects").updateOne({ _id: "P1" }, { $pull: { team: "A001" } });
  expect(await teams.myTeam("A001")).toMatchObject({ milestones: [] });
  expect(await teams.myTeam("A002")).toMatchObject({ milestones: [savedMilestone] });
  await run("team.removeMember", { id: teamId, applicationId: "A002" });
  expect(await teams.myTeam("A002")).toBeNull();
  await db.collection("projects").updateOne({ _id: "P1" }, { $addToSet: { team: "A001" } } as any);
  expect(await teams.myTeam("A001")).toMatchObject({ milestones: [{ id: savedMilestone.id, ownerId: null, ownerName: null }] });

  await run("team.announcement.save", { id: teamId, announcement: { ...savedAnnouncement, body: "The demo starts at 3 p.m.", pinned: false } });
  await run("team.milestone.save", { id: teamId, milestone: { ...savedMilestone, ownerId: null, status: "Completed" } });
  const details: any = await run("team.get", { id: teamId });
  expect(details.announcements).toMatchObject([{ id: savedAnnouncement.id, body: "The demo starts at 3 p.m.", pinned: false }]);
  expect(details.milestones).toMatchObject([{ id: savedMilestone.id, status: "Completed" }]);

  await run("team.archive", { id: teamId });
  expect(await teams.myTeam("A001")).toBeNull();
  await expect(run("team.announcement.delete", { id: teamId, announcementId: savedAnnouncement.id })).rejects.toMatchObject({ code: "CONFLICT" });
  await run("team.restore", { id: teamId });
  await run("team.announcement.delete", { id: teamId, announcementId: savedAnnouncement.id });
  await run("team.milestone.delete", { id: teamId, milestoneId: savedMilestone.id });
  expect(await teams.myTeam("A001")).toMatchObject({ announcements: [], milestones: [] });
});

test("a mentor sees only their own interns in teams, tasks, the export and the batch tiles, and can't plan teams", async () => {
  const { run, db } = setup(12);
  const mentor = { ...admin, id: "M1", staffRole: "mentor", permissions: ["interns.read", "projects.read", "teams.read", "tasks.read"] };
  for (const id of ["INT-A001", "INT-A004"]) await db.collection("interns").updateOne({ _id: id }, { $set: { mentorId: "M1" } });
  // Orion mixes the mentor's A001 with someone else's A002; Vega is only someone else's.
  const { ids: [orion] }: any = await run("team.create", { name: "Orion", batch: "Batch 1", members: ["A001", "A002"] });
  await run("team.create", { name: "Vega", batch: "Batch 1", members: ["A003"] });
  await run("team.update", { id: orion, patch: { leadId: "A002" } });
  const list: any = await run("team.list", { batch: "Batch 1" }, mentor);
  expect(list.items.map((team: any) => team.name)).toEqual(["Orion"]);
  expect(list.items[0]).toMatchObject({ memberCount: 1, members: [{ id: "A001" }], leadId: null });
  expect(list.counts).toEqual({ Active: 1 });
  const team: any = await run("team.get", { id: orion }, mentor);
  expect(team.members.map((member: any) => member.id)).toEqual(["A001"]);
  expect(JSON.stringify(team)).not.toContain("A002");
  const vega = (await db.collection("teams").findOne({ name: "Vega" }))!._id;
  await expect(run("team.get", { id: vega }, mentor)).rejects.toMatchObject({ code: "NOT_FOUND" });
  const exported: any = await run("team.export", { status: "Active" }, mentor);
  expect(exported.rows.map((row: any) => [row.team, row.member])).toEqual([["Orion", "Intern 001"]]);
  await expect(run("team.plan", { batch: "Batch 1" }, mentor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect((await run("team.batches", {}, mentor) as any).batches).toEqual([{ batch: "Batch 1", active: 2, unassigned: 1 }]);
  // Admins still see everyone.
  expect((await run("team.get", { id: orion }) as any).members.map((member: any) => member.id).sort()).toEqual(["A001", "A002"]);
});

test("the batch tiles count real interns, or test accounts only in Test mode, like the list", async () => {
  const { run, db } = setup(12);
  await db.collection("applications").updateOne({ _id: "A012" }, { $set: { test: true } });
  expect((await run("team.batches", {}) as any).batches).toEqual([{ batch: "Batch 1", active: 11, unassigned: 11 }]);
  expect((await run("team.batches", { testMode: true }) as any).batches).toEqual([{ batch: "Batch 1", active: 1, unassigned: 1 }]);
});
