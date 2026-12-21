import { expect, test } from "bun:test";
import { createInternshipQueries, INTERN_PROFILE_FIELDS } from "../../src/modules/queries/query.service";
import { createStaffManagement, STAFF_PERMISSIONS } from "../../src/modules/staff/staff.service";
import type { Principal } from "../../src/shared/principal";

/**
 * "View intern profiles" lets staff who form teams see each joined intern's skills, bio and work
 * links in the Interns list, without the applicant records (phone, location, résumé, notes, offer).
 */
const staff = (permissions: string[], extra: Partial<Principal> = {}): Principal => ({ id: "S1", role: "company", staffRole: "ROLE-teams", name: "Tess", email: "t@example.test", applicationId: null, sessionVersion: 1, permissions, ...extra });

function recorder() {
  const sent: { name: string; kind: string; query: any }[] = [];
  const cursor = () => { const api: any = { sort: () => api, skip: () => api, limit: () => api, project: () => api, toArray: async () => [] }; return api; };
  const collection = (name: string): any => ({
    collectionName: name,
    find: (filter: any) => { sent.push({ name, kind: "find", query: filter }); return cursor(); },
    findOne: async () => null,
    countDocuments: async () => 0,
    aggregate: (pipeline: any[]) => { sent.push({ name, kind: "aggregate", query: pipeline }); return { toArray: async () => [] }; },
  });
  return { sent, collection };
}

const applicationLookup = (pipeline: any[]) => pipeline.find((stage: any) => stage.$lookup?.as === "application").$lookup.pipeline[0].$project;
const searchStage = (pipeline: any[]) => JSON.stringify(pipeline.filter((stage: any) => stage.$match && JSON.stringify(stage.$match).includes("$regex")));

test("the permission is offered and needs basic intern information", () => {
  expect(STAFF_PERMISSIONS.map(permission => permission.id)).toContain("interns.profiles");
  expect(Object.keys(INTERN_PROFILE_FIELDS).sort()).toEqual(["aiRecommendation", "aiScore", "bio", "github", "hasResume", "linkedin", "resumeSummary", "skills", "videoUrl"]);
  for (const hidden of ["phone", "location", "resumeAttachmentId", "offer", "notes", "address"]) expect(INTERN_PROFILE_FIELDS).not.toHaveProperty(hidden);
});

test("intern rows carry skills and work links only for staff with the permission, and skills are searchable", async () => {
  const { sent, collection } = recorder();
  const queries = createInternshipQueries(collection);
  await queries.execute("intern.list", { search: "react" }, staff(["interns.read", "interns.profiles"]));
  const withProfiles = sent.find(row => row.name === "interns" && row.kind === "aggregate")!.query;
  expect(applicationLookup(withProfiles)).toMatchObject({ name: 1, skills: 1, bio: 1, github: 1, linkedin: 1 });
  expect(applicationLookup(withProfiles)).not.toHaveProperty("phone");
  expect(searchStage(withProfiles)).toContain("application.skills");

  sent.length = 0;
  await queries.execute("intern.list", { search: "react" }, staff(["interns.read"]));
  const basic = sent.find(row => row.name === "interns" && row.kind === "aggregate")!.query;
  expect(applicationLookup(basic)).not.toHaveProperty("skills");
  expect(applicationLookup(basic)).not.toHaveProperty("github");
  expect(searchStage(basic)).not.toContain("application.skills");
});

test("a role can't have intern profiles without basic intern information", async () => {
  const roles: any[] = [];
  const collection = (name: string): any => ({
    findOne: async () => null,
    find: () => ({ sort: () => ({ toArray: async () => roles }) }),
    insertOne: async (row: any) => { if (name === "staff_roles") roles.push(row); },
    countDocuments: async () => 0,
  });
  const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
  const management = createStaffManagement({ collection, transact: async (_key: string, _actor: any, _input: any, fn: any) => fn({}) } as any);
  await expect(management.execute("role.create", { name: "Teams", permissions: ["interns.profiles"] }, admin, "k1")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("Build teams and the Not in a team list carry skills only for staff who may see profiles", async () => {
  const { createTeams } = await import("../../src/modules/teams/teams.service");
  const { memoryDb } = await import("./memory-db");
  const db = memoryDb();
  for (const [id, skills] of [["A1", ["Python", "Django"]], ["A2", ["React"]], ["A3", []]] as const) {
    await db.collection("applications").insertOne({ _id: id, name: `Intern ${id}`, email: `${id}@example.test`, college: "IIT", program: "Software Engineer Intern", skills, phone: "+91 90000 00000" });
    await db.collection("interns").insertOne({ _id: `INT-${id}`, applicationId: id, batch: "Batch 2", status: "Active" });
  }
  const teams = createTeams({ collection: db.collection, transact: async (_key: string, _actor: any, _input: any, fn: any) => fn({} as any) });
  const former = staff(["interns.read", "interns.profiles", "teams.read", "teams.manage"]);
  const plan: any = await teams.execute("team.plan", { batch: "Batch 2", size: 3 }, former, "k1");
  const people = [...plan.teams.flatMap((team: any) => team.members), ...plan.individuals];
  expect(people.find((person: any) => person.id === "A1").skills).toEqual(["Python", "Django"]);
  expect(people.every((person: any) => !("phone" in person))).toBe(true);
  const free: any = await teams.execute("team.unassigned", { batch: "Batch 2" }, former, "k2");
  expect(free.items.find((person: any) => person.id === "A2").skills).toEqual(["React"]);

  const plain = staff(["interns.read", "teams.read", "teams.manage"]);
  const without: any = await teams.execute("team.plan", { batch: "Batch 2", size: 3 }, plain, "k3");
  expect([...without.teams.flatMap((team: any) => team.members), ...without.individuals].some((person: any) => "skills" in person)).toBe(false);
});

async function people() {
  const { memoryDb } = await import("./memory-db");
  const db = memoryDb(), c = db.collection;
  await c("applications").insertOne({ _id: "A1", status: "Joined", name: "Asha", email: "asha@example.test", phone: "+91 90000 00001", college: "IIT", skills: ["Python", "React"], github: "https://github.com/asha", linkedin: "javascript:alert(1)", resumeAttachmentId: "FILE-1", aiScore: 8.2, aiRecommendation: "Strongly recommended" });
  await c("interns").insertOne({ _id: "INT-A1", applicationId: "A1", status: "Active", batch: "Batch 2", mentorId: "M1" });
  await c("applications").insertOne({ _id: "A2", status: "Shortlisted", name: "Ravi", email: "ravi@example.test", resumeAttachmentId: "FILE-2" });
  await c("applications").insertOne({ _id: "A3", status: "Joined", name: "Meera", email: "meera@example.test", resumeAttachmentId: "FILE-3" });
  await c("interns").insertOne({ _id: "INT-A3", applicationId: "A3", status: "Active", batch: "Batch 2", mentorId: "M2" });
  await c("ai_reviews").insertOne({ _id: "A1", status: "done", completedAt: new Date("2026-12-10T10:00:00Z"), outcome: { score: 8.2, recommendation: "Strongly recommended", result: {
    candidate: { name: "Asha", email: "asha@example.test", phone: "+91 90000 00001", location: "Hyderabad" },
    scores: { skillsFit: 9, projects: 8, experience: 7, education: 8, presentation: 9 }, summary: "Strong full-stack fundamentals.", strengths: ["Shipped two apps"], concerns: ["No internship yet"],
    skills: ["python", "Docker"], links: ["https://asha.dev", "mailto:asha@example.test"],
    education: [{ institution: "IIT", degree: "B.Tech", field: "CSE", years: "2023-2027" }], experience: [], projects: [{ name: "Todo", description: "A to-do app", technologies: ["React", "Node"] }],
  } } });
  await c("applicant_assignments").insertOne({ _id: "PA-1", applicationId: "A1", title: "Build a URL shortener", sentAt: new Date("2026-12-01"), criteria: [{ id: "quality", label: "Code quality" }], deliverables: [{ id: "repo", label: "Repository", type: "url" }], submission: { submittedAt: "2026-12-02T10:00:00Z", repo: "https://github.com/asha/short" }, review: { decision: "Qualified", total: 4, max: 5, scores: { quality: 4 }, notes: "Private reviewer note" } });
  await c("assignment_ai_reviews").insertOne({ _id: "PA-1", status: "done", outcome: { score: 7.5, readiness: "Ready with mentoring", result: { summary: "Clean code.", strengths: ["Tests"], concerns: [] }, copyOf: { applicationId: "A9", name: "Someone Else", percent: 82 } } });
  await c("tasks").insertOne({ _id: "T1", applicationId: "A1", status: "Approved", dueOn: "2026-12-05" });
  await c("tasks").insertOne({ _id: "T2", applicationId: "A1", status: "Todo", dueOn: "2026-01-01" });
  return db;
}

test("a joined intern's skill profile: AI review without contact details, the hand-in, task counts", async () => {
  const { createSkillProfiles } = await import("../../src/modules/queries/skill-profile");
  const db = await people();
  const profiles = createSkillProfiles(db.collection);
  const former = staff(["interns.read", "interns.profiles", "teams.read", "teams.manage"]);
  const result: any = await profiles.execute({ applicationId: "A1" }, former);
  expect(result.profile).toMatchObject({ skills: ["Python", "React"], github: "https://github.com/asha", linkedin: "", hasResume: true, canViewResume: false, aiScore: 8.2 });
  expect(result.resumeReview).toMatchObject({ status: "done", score: 8.2, summary: "Strong full-stack fundamentals.", skills: ["python", "Docker"], links: ["https://asha.dev"] });
  expect(result.resumeReview.criteria.find((row: any) => row.id === "skillsFit")).toMatchObject({ score: 9 });
  expect(result.handIn).toMatchObject({ title: "Build a URL shortener", status: "Reviewed", deliverables: [{ label: "Repository", value: "https://github.com/asha/short" }], review: { decision: "Qualified", total: 4, max: 5, scores: [{ label: "Code quality", score: 4 }] }, ai: { score: 7.5, similarPercent: 82 } });
  expect(result.internship.tasks).toEqual({ total: 2, approved: 1, open: 1, overdue: 1 });
  const json = JSON.stringify(result);
  for (const secret of ["+91 90000 00001", "Hyderabad", "asha@example.test", "Private reviewer note", "Someone Else", "FILE-1"]) expect(json).not.toContain(secret);
  // Applicants never; the permission is needed; mentor roles only reach their own interns.
  await expect(profiles.execute({ applicationId: "A2" }, former)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(profiles.execute({ applicationId: "A1" }, staff(["interns.read"]))).rejects.toMatchObject({ code: "FORBIDDEN" });
  const mentorWithProfiles = staff(["interns.read", "interns.profiles"], { id: "M2", staffRole: "ROLE-mentor", mentoring: true });
  await expect(profiles.execute({ applicationId: "A1" }, mentorWithProfiles)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(((await profiles.execute({ applicationId: "A3" }, mentorWithProfiles)) as any).applicationId).toBe("A3");
  expect(((await profiles.execute({ applicationId: "A1" }, staff(["interns.read", "interns.profiles", "interns.resumes"]))) as any).profile.canViewResume).toBe(true);
});

test("\"View intern résumés\" opens joined interns' résumés only, and a mentor role only their own", async () => {
  const { createResumeAccess, internResumeAllowed } = await import("../../src/modules/files/resume-access");
  const { authorizeStaff } = await import("../../src/modules/access/policy");
  const db = await people();
  const deps = { applications: db.collection("applications"), interns: db.collection("interns") };
  const reader = staff(["interns.read", "interns.resumes"]);
  expect(await internResumeAllowed(reader, "A1", deps)).toBe(true);
  expect(await internResumeAllowed(reader, "A2", deps)).toBe(false);
  expect(await internResumeAllowed(staff(["interns.read"]), "A1", deps)).toBe(false);
  const mentor = staff(["interns.read", "interns.resumes"], { id: "M2", staffRole: "ROLE-mentor", mentoring: true });
  expect(await internResumeAllowed(mentor, "A1", deps)).toBe(false);
  expect(await internResumeAllowed(mentor, "A3", deps)).toBe(true);
  // The request passes the staff gate, then the résumé service checks they joined.
  expect(() => authorizeStaff("application.resume", { applicationId: "A2" }, reader)).not.toThrow();
  expect(() => authorizeStaff("application.resume", { applicationId: "A2" }, staff(["interns.read", "interns.profiles"]))).toThrow();
  const access = createResumeAccess({ ...deps, files: db.collection("files") });
  await expect(access.execute({ applicationId: "A2" }, reader)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await access.execute({ applicationId: "A1" }, reader)).toEqual({ resume: null });
});

test("Build teams can balance strength by résumé score, only for staff who may see profiles", async () => {
  const { planTeams } = await import("../../src/modules/teams/team-planner");
  const scores = [9.5, 9, 8.5, 8, 7.5, 7, 6.5, 6, 5.5, 5, 4.5, 4];
  const group = scores.map((aiScore, index) => ({ id: `P${index}`, name: `Person ${index}`, aiScore }));
  const plan = planTeams(group, { size: 4, leftover: "smaller", mix: "strength", seed: 3 });
  expect(planTeams(group, { size: 4, leftover: "smaller", mix: "strength", seed: 3 })).toEqual(plan);
  const byId = new Map(group.map(person => [person.id, person.aiScore]));
  const averages = plan.teams.map(team => team.members.reduce((sum, id) => sum + byId.get(id)!, 0) / team.members.length);
  expect(Math.max(...averages) - Math.min(...averages)).toBeLessThan(0.5);
  // The three strongest each lead a different team.
  expect(plan.teams.map(team => team.members[0])).toEqual(["P0", "P1", "P2"]);

  const { createTeams } = await import("../../src/modules/teams/teams.service");
  const db = await people();
  const teams = createTeams({ collection: db.collection, transact: async (_key: string, _actor: any, _input: any, fn: any) => fn({} as any) });
  await expect(teams.execute("team.plan", { batch: "Batch 2", mix: "strength" }, staff(["interns.read", "teams.read", "teams.manage"]), "k1")).rejects.toMatchObject({ code: "FORBIDDEN" });
  const planned: any = await teams.execute("team.plan", { batch: "Batch 2", mix: "strength", size: 5 }, staff(["interns.read", "interns.profiles", "teams.read", "teams.manage"]), "k2");
  expect(planned.teams[0].members.find((person: any) => person.id === "A1").aiScore).toBe(8.2);
});
