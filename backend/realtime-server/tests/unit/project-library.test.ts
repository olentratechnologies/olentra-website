import { expect, test } from "bun:test";
import { memoryDb } from "./memory-db";
import { buildIndex, createSkillCatalog, mapSkills, nearestSkills, SKILL_SEED } from "../../src/modules/project-library/skill-catalog";
import { readLibraryItem } from "../../src/modules/project-library/library-input";
import { createProjectLibrary } from "../../src/modules/project-library/library.service";
import { createAssignments, stepKey } from "../../src/modules/project-library/assignments.service";
import { addDays, checkPair, planDates, suggestSolo, suggestTeams, type Item, type Person } from "../../src/modules/project-library/matching";
import { createAgentApi } from "../../src/modules/agent-access/agent-api";
import { DEFAULT_AGENT_CAPS, type AgentKey } from "../../src/modules/agent-access/agent-keys";
import { authorizeStaff } from "../../src/modules/access/policy";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { DomainError } from "../../src/shared/errors";

const admin = { id: "admin", role: "company" as const, staffRole: "admin", name: "Asha Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const manager = { ...admin, id: "mgr", staffRole: "manager", name: "Manu Manager", permissions: ["overview.read", "projects.summary", "interns.read", "projects.read", "projects.manage", "teams.read", "teams.manage", "tasks.read", "tasks.manage"] };
const recruiterManager = { ...manager, id: "rm", name: "Rita", permissions: [...manager.permissions, "applications.read"] };
const mentor = { ...admin, id: "men", staffRole: "mentor", name: "Mo Mentor", permissions: ["interns.read", "projects.read", "projects.summary", "tasks.read"] };
const viewer = { ...admin, id: "view", staffRole: "viewer", name: "Vee", permissions: ["projects.read"] };
const intern = { id: "acct", role: "intern" as const, name: "Intern", email: "i@example.test", applicationId: "A1", sessionVersion: 1 };
const today = civilToday();
const key: AgentKey = { id: "AGK-1", label: "Software Engineer · Paperclip", programIds: ["software-engineer"], scope: "real", caps: DEFAULT_AGENT_CAPS };
const index = buildIndex(SKILL_SEED);
const names = (slug: string) => index.bySlug.get(slug)?.name ?? slug;
const fails = async (promise: Promise<unknown>, code: string) => {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(DomainError); expect((error as DomainError).code).toBe(code); return (error as DomainError).message; }
  throw new Error(`expected ${code}`);
};
const project = (over: Record<string, unknown> = {}) => ({
  externalRef: "OLE-24", programIds: ["software-engineer"], title: "AI resume screener", summary: "Rank resumes against a job description, with reasons.",
  plan: "# Plan", category: "AI Product Studio", skills: { required: ["react", "node-js"], nice: ["docker"] }, level: "beginner", mode: "solo",
  schedules: ["full_time", "part_time"], durationDays: 21, maxPerBatch: 2,
  tasks: [{ title: "Research parsers", description: "Compare three parsers.", dayOffset: 5 }, { title: "Build the API", description: "Score resumes.", dayOffset: 18 }],
  ...over,
});

test("typed and resume skills map onto the skill list", () => {
  expect(mapSkills(["ReactJS", "node js", "Express.js", "Python3", "C++", "CI/CD", "React and TypeScript", "Underwater basket weaving"], index)).toEqual({
    slugs: ["react", "node-js", "python", "c-cplusplus", "devops-ci-cd", "typescript"], unmatched: ["CD", "Underwater basket weaving"],
  });
  expect(mapSkills(["next.js", "Postgres", "GA4", "reels"], index).slugs).toEqual(["next-js", "postgresql", "google-analytics", "short-form-video"]);
  expect(mapSkills("not a list", index).slugs).toEqual([]);
  expect(nearestSkills("reac", SKILL_SEED)).toContain("react");
});

test("library projects are checked completely: skills from the list, day offsets, no repository links", () => {
  const skills = SKILL_SEED, limits = { maxTasks: 20, maxDurationDays: 120 };
  const { errors } = readLibraryItem(project({ externalRef: "", skills: { required: ["reac", "seo"] }, durationDays: 10, mode: "duo", links: [{ kind: "repository", label: "Repo", url: "https://github.com/o/r" }] }), { skills, programIds: ["software-engineer"], limits, requireRef: true });
  const all = errors.join("\n");
  expect(all).toContain("externalRef");
  expect(all).toContain("\"reac\" isn't on the skill list for these roles; did you mean react");
  expect(all).toContain("\"seo\" isn't on the skill list");
  expect(all).toContain("mode: use solo or team");
  expect(all).toContain("Repository and environment links are added by staff");
  expect(all).toContain("tasks[1].dayOffset");
  expect(readLibraryItem(project({ programIds: ["business-development"] }), { skills, programIds: ["software-engineer"], limits, requireRef: true }).errors.join()).toContain("use only software-engineer");
  const ok = readLibraryItem(project(), { skills, programIds: ["software-engineer"], limits, requireRef: true });
  expect(ok.errors).toEqual([]);
  expect(ok.value).toMatchObject({ mode: "solo", teamSize: { min: 1, max: 1 }, maxPerBatch: 2, skills: { required: ["react", "node-js"], nice: ["docker"] } });
  expect(ok.value!.tasks[0]).toMatchObject({ dayOffset: 5, required: true, reminderAfterDays: 1 });
});

test("dates follow each intern's own start and are squeezed into the days they have left", () => {
  const full = planDates({ today: "2026-12-08", startOn: "2026-12-01", endOn: "2027-01-31", durationDays: 21, offsets: [5, 18] })!;
  expect(full).toEqual({ start: "2026-12-08", dueOn: "2026-12-29", taskDue: ["2026-12-13", "2026-12-26"], daysLeft: 55, shortened: false, endUnknown: false });
  // Starting later: the project starts with the internship.
  expect(planDates({ today: "2026-12-08", startOn: "2026-12-15", endOn: "2027-01-14", durationDays: 21, offsets: [5] })!.start).toBe("2026-12-15");
  // endOn is the last day, so 14 days are left from Dec 8 to Dec 21 (inclusive): shortened, still in order.
  const short = planDates({ today: "2026-12-08", startOn: null, endOn: "2026-12-21", durationDays: 21, offsets: [5, 18, 18] })!;
  expect(short).toMatchObject({ dueOn: "2026-12-21", shortened: true, daysLeft: 14 });
  expect(short.taskDue).toEqual(["2026-12-11", "2026-12-19", "2026-12-19"]);
  expect(short.taskDue.every(day => day > "2026-12-08" && day <= "2026-12-21")).toBe(true);
  expect(planDates({ today: "2026-12-08", startOn: null, endOn: "2026-12-12", durationDays: 21, offsets: [5] })).toBeNull();
  expect(planDates({ today: "2026-12-08", startOn: null, endOn: "2026-12-01", durationDays: 7, offsets: [1] })).toBeNull();
  expect(planDates({ today: "2026-12-08", startOn: null, endOn: null, durationDays: 7, offsets: [3] })).toMatchObject({ endUnknown: true, dueOn: "2026-12-15", taskDue: ["2026-12-11"] });
});

const person = (over: Partial<Person> & { applicationId: string }): Person => ({
  name: over.applicationId, programId: "software-engineer", batch: "Batch 1", schedule: "full_time", skills: new Set(), resumeSkills: new Set(), openTasks: 0, hasActiveProject: false,
  startOn: "2026-12-01", endOn: "2027-02-28", done: new Set(), dismissed: new Set(), test: false, ...over,
});
const item = (over: Partial<Item> & { id: string }): Item => ({
  title: over.id, programIds: ["software-engineer"], skills: { required: ["react", "node-js"], nice: ["docker"] }, mode: "solo", teamSize: { min: 1, max: 1 },
  schedules: ["full_time", "part_time"], durationDays: 21, tasks: [{ dayOffset: 5 }, { dayOffset: 18 }], maxPerBatch: 2, ...over,
});

test("scores explain themselves, and ineligible pairings say why", () => {
  const riya = person({ applicationId: "A1", skills: new Set(["react"]), resumeSkills: new Set(["node-js", "docker"]) });
  const match: any = checkPair([riya], item({ id: "LIB-1" }), 0, "2026-12-08", names);
  expect(match.score).toBe(50 + 15 + 15 + 10 + 10);
  expect(match.reasons).toEqual(["Matches React, Node.js (2 of 2 required)", "Node.js, Docker from resume", "Also Docker", "0 open tasks", "Fits 83 days left", "Used 0 of 2 this batch"]);
  const plain: any = checkPair([{ ...riya, resumeSkills: new Set() }], item({ id: "LIB-1" }), 1, "2026-12-08", names);
  expect(plain.score).toBe(25 + 0 + 15 + 10 + 5);
  expect(plain.reasons).toContain("Missing Node.js");
  expect((checkPair([riya], item({ id: "LIB-2", programIds: ["business-development"] }), 0, "2026-12-08", names) as any).why).toBe("Not for this intern's role.");
  expect((checkPair([riya], item({ id: "LIB-3", schedules: ["part_time"] }), 0, "2026-12-08", names) as any).why).toBe("Doesn't suit their schedule.");
  expect((checkPair([{ ...riya, done: new Set(["LIB-4"]) }], item({ id: "LIB-4" }), 0, "2026-12-08", names) as any).why).toBe("Already had this project.");
  expect((checkPair([riya], item({ id: "LIB-5" }), 2, "2026-12-08", names) as any).why).toBe("Used as often as allowed in this batch.");
  expect((checkPair([{ ...riya, endOn: "2026-12-10" }], item({ id: "LIB-6" }), 0, "2026-12-08", names) as any).why).toBe("Not enough internship time left.");
});

test("batch suggestions give the scarce interns first pick and respect each project's batch allowance", () => {
  const people = [
    person({ applicationId: "A1", skills: new Set(["react", "node-js"]) }), person({ applicationId: "A2", skills: new Set(["react", "node-js"]) }),
    person({ applicationId: "A3", skills: new Set(["react", "node-js"]), schedule: "part_time" }),
  ];
  const items = [item({ id: "LIB-A", maxPerBatch: 2 }), item({ id: "LIB-B", schedules: ["full_time"], maxPerBatch: 1, skills: { required: ["python"], nice: [] } })];
  const result = suggestSolo(people, items, new Map(), "2026-12-08", names);
  const pick = Object.fromEntries(result.map(entry => [entry.person.applicationId, entry.suggestion?.libraryId ?? null]));
  // A3 (part-time) can only do LIB-A, so it is served first; A1 and A2 share what's left.
  expect(pick.A3).toBe("LIB-A");
  expect([pick.A1, pick.A2].sort()).toEqual(["LIB-A", "LIB-B"]);
  const full = suggestSolo(people, [item({ id: "LIB-A", maxPerBatch: 1 })], new Map(), "2026-12-08", names);
  expect(full.filter(entry => entry.suggestion).length).toBe(1);
  expect(full.find(entry => !entry.suggestion)!.noMatch).toBe("Every suitable project is used up for this batch.");
  expect(suggestSolo(people, [], new Map(), "2026-12-08", names)[0]!.noMatch).toBe("The library has no approved solo projects yet.");
});

test("team projects need every member in the project's role and a team of the right size", () => {
  const members = [person({ applicationId: "A1", skills: new Set(["react"]) }), person({ applicationId: "A2", skills: new Set(["node-js"]) })];
  const teamItem = item({ id: "LIB-T", mode: "team", teamSize: { min: 2, max: 4 } });
  const [ok] = suggestTeams([{ teamId: "T1", name: "Orbit", batch: "Batch 1", members, hasActiveProject: false, dismissed: new Set() }], [teamItem], new Map(), "2026-12-08", names);
  expect(ok!.suggestion?.reasons[0]).toBe("Matches React, Node.js (2 of 2 required)");
  const mixed = [...members, person({ applicationId: "A3", programId: "business-development" })];
  const [no] = suggestTeams([{ teamId: "T2", name: "Mixed", batch: "Batch 1", members: mixed, hasActiveProject: false, dismissed: new Set() }], [teamItem], new Map(), "2026-12-08", names);
  expect(no!.noMatch).toBe("Not every member is in this project's role.");
  const [small] = suggestTeams([{ teamId: "T3", name: "Solo", batch: "Batch 1", members: [members[0]!], hasActiveProject: false, dismissed: new Set() }], [teamItem], new Map(), "2026-12-08", names);
  expect(small!.noMatch).toBe("Needs a team of 2–4.");
});

// ---- Services on the in-memory database -------------------------------------------------------

type Fail = (method: string, params: any, calls: any[]) => Error | null;
async function setup({ fail, hold = false, clock }: { fail?: Fail; hold?: boolean; clock?: { now: Date } } = {}) {
  const db = memoryDb(), c = db.collection;
  const now = () => clock?.now ?? new Date();
  await c("programs").insertOne({ _id: "software-engineer", name: "Software Engineer Intern", status: "published", terms: { durationSpec: { quantity: 2, unit: "months" } } });
  await c("programs").insertOne({ _id: "business-development", name: "Business Development Intern", status: "published" });
  const people: [string, string, Record<string, unknown>][] = [
    ["A1", "Riya Sharma", { skills: ["React", "Node.js"] }], ["A2", "Arjun Rao", { skills: ["React"] }], ["A3", "Meera Iyer", { skills: ["Python"], schedule: "part_time" }],
    ["A4", "Kiran Das", { skills: ["React", "Node.js"] }], ["A5", "Test Intern", { skills: ["React", "Node.js"], test: true }], ["A6", "Sana Khan", { programId: "business-development", skills: ["Cold calling"] }],
  ];
  for (const [appId, name, extra] of people) {
    await c("applications").insertOne({ _id: appId, name, email: `${appId}@example.test`, programId: "software-engineer", status: "Joined", batch: "Batch 1", schedule: "full_time", ...extra });
    await c("interns").insertOne({ _id: `INT-${appId}`, applicationId: appId, batch: "Batch 1", status: "Active", startOn: addDays(today, -7), endOn: addDays(today, 60), ...(appId === "A2" ? { mentorId: "men" } : {}) });
  }
  await c("ai_reviews").insertOne({ _id: "A2", status: "done", outcome: { result: { skills: ["Express.js", "Docker"], projects: [] } } });
  await c("teams").insertOne({ _id: "TEAM-1", name: "Orbit", batch: "Batch 1", status: "Active", members: ["A1", "A4"] });
  await c("projects").insertOne({ _id: "P-busy", name: "Campus event bot", programId: "software-engineer", createdOn: today, team: ["A4"], status: "In progress" });

  const calls: any[] = [];
  const accounts: Record<string, any> = { admin, mgr: manager, rm: recruiterManager };
  const execute = async (method: string, params: any, actor: any, requestKey: string) => {
    const saved = await c("commands").findOne({ _id: `${actor.id}:${requestKey}` });
    if (saved) return saved.result;
    calls.push({ method, params, actor: actor.id, key: requestKey });
    const error = fail?.(method, params, calls);
    if (error) throw error;
    let result: any;
    if (method === "project.create") {
      const projectId = `PRJ-${calls.length}`;
      await c("projects").insertOne({ _id: projectId, name: params.project.name, team: params.project.team, programId: params.project.programId, test: params.testMode === true, createdOn: today, status: "In progress" });
      result = { id: projectId };
    } else if (method === "team.assignProject") {
      const team = await c("teams").findOne({ _id: params.id });
      await c("projects").updateOne({ _id: params.projectId }, { $addToSet: { team: { $each: team.members } } });
      result = { id: params.id, projectId: params.projectId };
    } else if (method === "task.createMany") {
      result = params.applicationIds.map((applicationId: string, i: number) => ({ id: `TASK-${calls.length}-${i}`, applicationId, teamTaskId: `TT-${calls.length}` }));
    }
    await c("commands").insertOne({ _id: `${actor.id}:${requestKey}`, result });
    return result;
  };
  const catalog = createSkillCatalog({ collection: c, now });
  await catalog.initialize();
  const library = createProjectLibrary({ collection: c, catalog, now });
  const pending: Promise<void>[] = [], held: (() => Promise<void>)[] = [];
  const assignments = createAssignments({ collection: c, execute, account: async (userId: string) => accounts[userId] ?? null, library, catalog, now, background: task => { if (hold) held.push(task); else pending.push(task()); } });
  const api = createAgentApi({ collection: c, library, assignments, catalog, now });
  const settle = async () => { while (pending.length) await pending.shift(); };
  const run = async (method: string, params: any, actor: any) => {
    if (actor?.role === "company") authorizeStaff(method, params, actor);
    const target = method.startsWith("library.") ? library : method.startsWith("skill.") ? catalog : assignments;
    return target.execute(method, params, actor) as Promise<any>;
  };
  const approvedItem = async (over: Record<string, unknown> = {}) => {
    const out: any = await api.submit(key, [project(over)]);
    if (out.results[0].status !== "accepted") throw new Error(JSON.stringify(out.results[0].errors));
    await run("library.approve", { id: out.results[0].libraryId }, manager);
    return out.results[0].libraryId as string;
  };
  return { db, c, calls, accounts, catalog, library, assignments, api, settle, held, run, approvedItem };
}

test("agents add library projects once; staff approve, edit, reject, write their own and retire them", async () => {
  const { api, run, c } = await setup();
  const first: any = await api.submit(key, [project()]);
  expect(first.results[0]).toMatchObject({ status: "accepted", existing: false, libraryStatus: "pending" });
  expect(((await api.submit(key, [project()])) as any).results[0]).toMatchObject({ existing: true, libraryId: first.results[0].libraryId });
  const dup: any = await api.submit(key, [project({ externalRef: "X", title: "Campus Event Bot!" })]);
  expect(dup.results[0].errors[0]).toContain("matches the existing project");
  await fails(run("library.approve", { id: first.results[0].libraryId }, viewer), "FORBIDDEN");
  await fails(run("library.approve", { id: first.results[0].libraryId, edits: { tasks: [{ index: 0, include: false }, { index: 1, include: false }] } }, manager), "INVALID_REQUEST");
  expect(await run("library.approve", { id: first.results[0].libraryId, edits: { title: "Resume ranker", durationDays: 28 } }, manager)).toEqual({ id: first.results[0].libraryId, status: "approved" });
  const approved: any = await c("project_library").findOne({ _id: first.results[0].libraryId });
  expect(approved).toMatchObject({ title: "Resume ranker", durationDays: 28, status: "approved", review: { by: "mgr", edited: true } });
  const second: any = await api.submit(key, [project({ externalRef: "OLE-30", title: "Voice notes to tasks" })]);
  await fails(run("library.reject", { id: second.results[0].libraryId, reason: "no" }, manager), "INVALID_REQUEST");
  await run("library.reject", { id: second.results[0].libraryId, reason: "Too close to an old project." }, manager);
  const status: any = await api.listLibrary(key, { refs: ["OLE-30"] });
  expect(status.items[0]).toMatchObject({ status: "rejected", reason: "Too close to an old project." });
  expect(((await api.submit(key, [project({ externalRef: "OLE-30", title: "Voice notes, smaller" })])) as any).results[0]).toMatchObject({ status: "accepted", existing: false });
  const own: any = await run("library.save", { item: project({ externalRef: undefined, title: "Staff-written onboarding bot" }) }, manager);
  expect(own).toMatchObject({ status: "approved", source: { kind: "staff" }, revision: 1 });
  const edited: any = await run("library.save", { id: own.id, item: project({ externalRef: undefined, title: "Staff-written onboarding bot", durationDays: 30 }) }, manager);
  expect(edited).toMatchObject({ durationDays: 30, revision: 2 });
  expect(await run("library.retire", { id: own.id }, manager)).toEqual({ id: own.id, status: "retired" });
  expect(await run("library.restore", { id: own.id }, manager)).toEqual({ id: own.id, status: "approved" });
  const listed: any = await run("library.list", { status: "approved" }, viewer);
  expect(listed.items.map((item: any) => item.title).sort()).toEqual(["Resume ranker", "Staff-written onboarding bot"]);
});

test("suggestions cover interns without work, hide resume skills from staff without resume access, and follow mentor scope", async () => {
  const { run, approvedItem } = await setup();
  await approvedItem({ schedules: ["full_time"] });
  await fails(run("assignment.suggest", {}, intern), "FORBIDDEN");
  await fails(run("assignment.suggest", {}, null), "FORBIDDEN");
  const seen: any = await run("assignment.suggest", {}, manager);
  // A4 has an active project, A5 is a test account, A6 is in another role (and nothing matches it).
  expect(seen.items.map((row: any) => row.key).sort()).toEqual(["A1", "A2", "A3", "A6"]);
  const arjun = seen.items.find((row: any) => row.key === "A2");
  expect(arjun.resumeSkills).toBeUndefined();
  expect(arjun.suggestion.reasons.join(" ")).not.toContain("resume");
  expect(seen.items.find((row: any) => row.key === "A3").noMatch).toBe("Doesn't suit their schedule.");
  expect(seen.gaps.count).toBe(2);
  const withResume: any = await run("assignment.suggest", {}, recruiterManager);
  const arjun2 = withResume.items.find((row: any) => row.key === "A2");
  expect(arjun2.resumeSkills.map((skill: any) => skill.name)).toEqual(["Node.js", "Docker"]);
  expect(arjun2.suggestion.score).toBeGreaterThan(arjun.suggestion.score);
  const mentorView: any = await run("assignment.suggest", { filter: "all" }, mentor);
  expect(mentorView.items.map((row: any) => row.key)).toEqual(["A2"]);
  const everyone: any = await run("assignment.suggest", { filter: "all" }, manager);
  expect(everyone.items.map((row: any) => row.key)).toContain("A4");
});

test("approving creates the project and tasks with each intern's dates, and the database stops double assignment", async () => {
  const { run, approvedItem, settle, calls, c } = await setup();
  const libraryId = await approvedItem({ maxPerBatch: 2, schedules: ["full_time"] });
  await fails(run("assignment.approve", { items: [{ libraryId, applicationIds: ["A1"] }] }, viewer), "FORBIDDEN");
  const result: any = await run("assignment.approve", { items: [{ libraryId, applicationIds: ["A1"] }, { libraryId, applicationIds: ["A1"] }, { libraryId, applicationIds: ["A3"] }, { libraryId: "LIB-nope", applicationIds: ["A2"] }] }, manager);
  expect(result.started).toBe(1);
  expect(result.results.map((row: any) => row.reason ?? row.status)).toEqual(["started", "Already had this project.", "Doesn't suit their schedule.", "This library project isn't approved any more."]);
  await settle();
  const assignmentId = result.results[0].assignmentId;
  expect(calls.map(call => [call.method, call.key])).toEqual([
    ["project.create", stepKey(assignmentId, "project")], ["task.createMany", stepKey(assignmentId, "task-0")], ["task.createMany", stepKey(assignmentId, "task-1")],
  ]);
  expect(calls[0].params.project).toMatchObject({ name: "AI resume screener", team: ["A1"], programId: "software-engineer", dueOn: addDays(today, 21) });
  // The reminder comes about two days before the task is due, not the next morning.
  expect(calls[1].params).toMatchObject({ applicationIds: ["A1"], dueOn: addDays(today, 5), reminderAfterDays: 3 });
  expect(calls[2].params).toMatchObject({ dueOn: addDays(today, 18), reminderAfterDays: 16 });
  const row: any = await c("project_assignments").findOne({ _id: assignmentId });
  expect(row.status).toBe("assigned");
  expect((await c("projects").findOne({ _id: row.approval.projectId }))).toMatchObject({ libraryId, assignmentId });
  // Two staff approving A2 at the same moment: the database claim lets exactly one through.
  const both: any[] = await Promise.all([run("assignment.approve", { items: [{ libraryId, applicationIds: ["A2"] }] }, manager), run("assignment.approve", { items: [{ libraryId, applicationIds: ["A2"] }] }, admin)]);
  expect(both.map(out => out.started).sort()).toEqual([0, 1]);
  // The intern's "one project being created at a time" claim stops the second one first.
  expect(both.flatMap(out => out.results.map((row: any) => row.reason)).filter(Boolean)).toEqual(["Already being given a project."]);
  await settle();
  // A third intern would exceed this batch's allowance of two.
  await c("projects").updateOne({ _id: "P-busy" }, { $set: { status: "Completed" } });
  expect(((await run("assignment.approve", { items: [{ libraryId, applicationIds: ["A4"] }] }, manager)) as any).results[0].reason).toBe("Used as often as allowed in this batch.");
  const history: any = await run("assignment.list", {}, viewer);
  expect(history.items.map((item: any) => item.status)).toEqual(["assigned", "assigned"]);
  expect(history.items[0].target.people[0].name).toMatch(/Riya|Arjun/);
});

test("team assignments start empty, add the team, and give tasks to its members", async () => {
  const { run, approvedItem, settle, calls, c } = await setup();
  await c("projects").updateOne({ _id: "P-busy" }, { $set: { status: "Completed" } });
  const libraryId = await approvedItem({ mode: "team", teamSize: { min: 2, max: 4 }, externalRef: "T-1", title: "Team chat summarizer" });
  const teamView: any = await run("assignment.suggest", { view: "team" }, manager);
  expect(teamView.items[0]).toMatchObject({ key: "TEAM-1", kind: "team", suggestion: { libraryId } });
  const out: any = await run("assignment.approve", { items: [{ libraryId, teamId: "TEAM-1" }] }, manager);
  expect(out.started).toBe(1);
  await settle();
  expect(calls.map(call => call.method)).toEqual(["project.create", "team.assignProject", "task.createMany", "task.createMany"]);
  expect(calls[0].params.project.team).toEqual([]);
  expect(calls[2].params).toMatchObject({ applicationIds: ["A1", "A4"], teamId: "TEAM-1" });
  expect(((await run("assignment.approve", { items: [{ libraryId, applicationIds: ["A1"] }] }, manager)) as any).results[0].reason).toBe("This is a team project.");
});

test("a stopped run resumes without repeating steps; an admin can take over, finish without, or cancel and free the claims", async () => {
  let failures = 1;
  const { run, approvedItem, settle, calls, c, accounts } = await setup({ fail: (method, params) => method === "task.createMany" && params.title === "Build the API" && failures-- > 0 ? new DomainError("SERVICE_UNAVAILABLE", "Busy.") : null });
  const libraryId = await approvedItem();
  const { results: [first] }: any = await run("assignment.approve", { items: [{ libraryId, applicationIds: ["A1"] }] }, manager);
  await settle();
  expect(((await c("project_assignments").findOne({ _id: first.assignmentId })) as any).approval.error).toMatchObject({ step: "task-1", message: "Busy." });
  await fails(run("assignment.retry", { id: first.assignmentId }, recruiterManager), "FORBIDDEN");
  await run("assignment.retry", { id: first.assignmentId }, manager);
  await settle();
  expect(((await c("project_assignments").findOne({ _id: first.assignmentId })) as any).status).toBe("assigned");
  expect(calls.filter(call => call.method === "project.create")).toHaveLength(1);

  // The approver leaves before anything was made: an admin cancels, and the intern can get it again.
  const { held, run: run2, approvedItem: approved2, c: c2 } = await setup({ hold: true });
  const lib2 = await approved2();
  const { results: [second] }: any = await run2("assignment.approve", { items: [{ libraryId: lib2, applicationIds: ["A2"] }] }, manager);
  // The intern (one project being created at a time), the project for this intern, and a batch slot.
  expect(await c2("assignment_claims").countDocuments({})).toBe(3);
  await fails(run2("assignment.cancel", { id: second.assignmentId }, manager), "FORBIDDEN");
  expect(await run2("assignment.cancel", { id: second.assignmentId, reason: "Wrong intern." }, admin)).toEqual({ id: second.assignmentId, status: "cancelled" });
  expect(await c2("assignment_claims").countDocuments({})).toBe(0);
  for (const task of held) await task();
  expect(((await run2("assignment.approve", { items: [{ libraryId: lib2, applicationIds: ["A2"] }] }, manager)) as any).started).toBe(1);
  void accounts;
});

test("a run that waited past its start date re-dates everything before creating it", async () => {
  const clock = { now: new Date() };
  const { run, approvedItem, held, calls } = await setup({ hold: true, clock });
  const libraryId = await approvedItem();
  await run("assignment.approve", { items: [{ libraryId, applicationIds: ["A1"] }] }, manager);
  clock.now = new Date(clock.now.getTime() + 3 * 86_400_000);
  for (const task of held) await task();
  const later = civilToday(clock.now);
  expect(calls[0].params.project.dueOn).toBe(addDays(later, 21));
  expect(calls[1].params.dueOn).toBe(addDays(later, 5));
});

test("agents read demand with no names, and small groups are hidden", async () => {
  const { api, approvedItem } = await setup();
  await approvedItem();
  const context: any = await api.context(key);
  expect(context.programs).toEqual([{ id: "software-engineer", name: "Software Engineer Intern", status: "published", internshipLengthDays: 60, schedules: ["full_time", "part_time"] }]);
  expect(context.skills.some((skill: any) => skill.slug === "react")).toBe(true);
  expect(context.skills.some((skill: any) => skill.slug === "cold-outreach")).toBe(false);
  expect(context.demand.internsWithoutWork).toEqual([]);
  expect(context.demand.library).toMatchObject({ approved: 1 });
  expect(JSON.stringify(context)).not.toMatch(/Riya|Arjun|example\.test/);
});
