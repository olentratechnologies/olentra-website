// The project library for the database-free preview (scripts/dev/mock-intern-backend.mjs): the real
// skill list, library, matching and assignment modules on an in-memory store, with synthetic interns
// (example.com), a team, and an AI agent ("Software Engineer program · Paperclip") that has sent a few
// projects. Assigning runs the real steps against a stand-in for the project and task commands, a
// second per step so progress shows; "Campus placement tracker" fails once at its second task, to show
// the recovery actions. Automation (off at first) can be switched on under "Priya Manager" and run
// with "Run now". Nothing is emailed or stored. See docs/agent-portal-connection.md.
import crypto from "node:crypto";
import { memoryDb } from "../../backend/realtime-server/tests/unit/memory-db.ts";
import { createAgentKeys, DEFAULT_AGENT_CAPS } from "../../backend/realtime-server/src/modules/agent-access/agent-keys.ts";
import { createSkillCatalog } from "../../backend/realtime-server/src/modules/project-library/skill-catalog.ts";
import { createProjectLibrary } from "../../backend/realtime-server/src/modules/project-library/library.service.ts";
import { createAssignments } from "../../backend/realtime-server/src/modules/project-library/assignments.service.ts";
import { createAutomation } from "../../backend/realtime-server/src/modules/project-library/automation.service.ts";
import { DomainError } from "../../backend/realtime-server/src/shared/errors.ts";

const DAY = 86_400_000;
const civil = (offsetDays = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * DAY));
const PEOPLE = [
  ["anika", "Anika Rao", "software-engineer", ["React", "TypeScript", "Node.js"], "full_time", -20, 40],
  ["bharat", "Bharat Iyer", "software-engineer", ["Python", "FastAPI", "LLMs"], "full_time", -10, 50],
  ["deepak", "Deepak Nair", "software-engineer", ["Go", "PostgreSQL"], "part_time", -5, 25],
  ["farid", "Farid Khan", "software-engineer", ["Flutter", "Firebase"], "full_time", 3, 63],
  ["gauri", "Gauri Shah", "software-engineer", ["Data analysis", "SQL", "Python"], "full_time", -40, 12],
  ["hari", "Hari Menon", "software-engineer", ["ReactJS", "Express"], "full_time", -15, 45],
  ["isha", "Isha Verma", "software-engineer", ["Node js", "MongoDB"], "full_time", -15, 45],
  ["chaya", "Chaya Menon", "business-development", ["Market research", "Cold calling"], "part_time", -8, 22],
  ["esha", "Esha Kapoor", "social-media-creative-content", ["Reels", "Canva", "Copywriting"], "part_time", -6, 24],
  ["jaya", "Jaya Pillai", "software-engineer", ["React", "Node.js", "MongoDB"], "full_time", -2, 58],
];
const MANAGER = { id: "mock-manager", role: "company", staffRole: "manager", name: "Priya Manager", email: "priya@example.com", applicationId: null, sessionVersion: 1, permissions: ["overview.read", "interns.read", "projects.read", "projects.manage", "teams.read", "tasks.read", "tasks.manage"] };
const appId = (key) => `OL-MOCK-PL-${key.toUpperCase()}`;

export function createProjectLibraryMock() {
  const store = memoryDb();
  const c = store.collection;
  const actors = new Map();
  let failedOnce = false, projectSeq = 0;
  // Stands in for project.create, team.assignProject and task.createMany: a second per step.
  const execute = async (method, params) => {
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (method === "project.create") { const id = `PRJ-MOCK-PL-${++projectSeq}`; await c("projects").insertOne({ _id: id, name: params.project.name, team: params.project.team, programId: params.project.programId, createdOn: civil(), status: "In progress" }); return { id }; }
    if (method === "team.assignProject") { const team = await c("teams").findOne({ _id: params.id }); await c("projects").updateOne({ _id: params.projectId }, { $addToSet: { team: { $each: team.members } } }); return { id: params.id, projectId: params.projectId }; }
    if (method === "task.createMany") {
      if (params.title === "Build the placement dashboard" && !failedOnce) { failedOnce = true; throw new DomainError("SERVICE_UNAVAILABLE", "The internship database is temporarily unavailable. Please retry."); }
      return params.applicationIds.map((applicationId) => ({ id: `TASK-${crypto.randomUUID()}`, applicationId, teamTaskId: "TEAMTASK-MOCK" }));
    }
    return null;
  };
  const transact = async (_key, _actor, _input, run) => run(undefined);
  const catalog = createSkillCatalog({ collection: c });
  const library = createProjectLibrary({ collection: c, catalog });
  const assignments = createAssignments({ collection: c, execute, account: async (id) => actors.get(id) ?? null, library, catalog, transact });
  const automation = createAutomation({ collection: c, transact, assignments, account: async (id) => actors.get(id) ?? null, notice: async () => {} });
  const keys = createAgentKeys({ collection: c, transact });
  const agent = { id: "AGK-MOCK-1", label: "Software Engineer program · Paperclip", programIds: ["software-engineer"], scope: "real", caps: DEFAULT_AGENT_CAPS };

  const ready = (async () => {
    await catalog.initialize();
    await automation.initialize();
    actors.set(MANAGER.id, MANAGER);
    for (const account of [{ ...MANAGER }, { id: "mock-admin", staffRole: "admin", name: "Preview Admin", email: "admin@example.com" }]) await c("accounts").insertOne({ _id: account.id, role: "company", staffRole: account.staffRole, name: account.name, email: account.email });
    for (const [id, name, status] of [["software-engineer", "Software Engineer Intern", "published"], ["business-development", "Business Development Intern", "published"], ["social-media-creative-content", "Social Media & Creative Content Intern", "published"], ["seo-organic-growth", "SEO & Organic Growth Intern", "published"]]) await c("programs").insertOne({ _id: id, name, status });
    for (const [key, name, programId, skills, schedule, start, end] of PEOPLE) {
      await c("applications").insertOne({ _id: appId(key), name, email: `${key}@example.com`, programId, status: "Joined", batch: "Batch 2", schedule, skills });
      await c("interns").insertOne({ _id: `INT-${appId(key)}`, applicationId: appId(key), batch: "Batch 2", status: "Active", startOn: civil(start), endOn: civil(end) });
    }
    await c("ai_reviews").insertOne({ _id: appId("bharat"), status: "done", outcome: { result: { skills: ["Docker", "REST APIs"], projects: [{ technologies: ["React"] }] } } });
    await c("teams").insertOne({ _id: "TEAM-MOCK-PL-1", name: "Orbit", batch: "Batch 2", status: "Active", members: [appId("hari"), appId("isha")] });
    await c("agent_keys").insertOne({ _id: agent.id, label: agent.label, programIds: agent.programIds, scope: "real", caps: DEFAULT_AGENT_CAPS, tokenHash: "mock", tokenHint: "Qx7a", createdBy: "mock-admin", createdAt: new Date(Date.now() - 2 * DAY), lastUsedAt: new Date(Date.now() - 3_600_000) });
    const plan = (title, intro) => `# ${title}\n\n${intro}\n\n## Milestones\n1. **Week 1:** research and a one-page design.\n2. **Week 2:** a working prototype.\n3. **Week 3:** demo to the team and a short write-up.\n\n## Resources\n- [Project brief](https://docs.example.com/brief)`;
    const task = (title, description, dayOffset) => ({ title, description, dayOffset });
    await library.submit(agent, [
      { externalRef: "OLE-24", programIds: ["software-engineer"], title: "AI resume screener for campus drives", category: "AI Product Studio", summary: "A prototype that ranks resumes against a job description, so recruiters at partner colleges can shortlist faster.", plan: plan("AI resume screener", "Rank resumes with explainable scores."), skills: { required: ["python", "llms-prompting"], nice: ["docker"] }, durationDays: 21, maxPerBatch: 2, tasks: [task("Compare three resume parsers", "Try three open-source parsers on 20 sample resumes.", 5), task("Build the scoring API", "A small API that scores a resume with reasons.", 15), task("Demo and write-up", "A 3-minute demo and a one-page summary.", 21)] },
      { externalRef: "OLE-25", programIds: ["software-engineer"], title: "Campus placement tracker", category: "Client Solution Prototypes", summary: "A dashboard for a college placement cell: companies, rounds, offers and student status in one place.", skills: { required: ["react", "node-js"], nice: ["mongodb"] }, durationDays: 21, maxPerBatch: 3, tasks: [task("Model the data", "Companies, drives, rounds, students and offers.", 6), task("Build the placement dashboard", "Lists, filters and a CSV import.", 18)] },
      { externalRef: "OLE-26", programIds: ["software-engineer"], title: "Team chat summarizer", category: "AI Agents & Integrations", summary: "Summarize a week of team chat into decisions, owners and open questions.", mode: "team", teamSize: { min: 2, max: 4 }, skills: { required: ["node-js", "llms-prompting"], nice: ["react"] }, durationDays: 28, maxPerBatch: 2, tasks: [task("Collect sample chats", "Anonymised sample threads.", 5), task("Build the summarizer", "Decisions, owners, questions.", 20), task("Team demo", "Show it to the team.", 28)] },
      { externalRef: "OLE-27", programIds: ["software-engineer"], title: "Offline-first expense app", category: "Vertical AI Solutions", summary: "A Flutter app that records expenses offline and syncs later.", skills: { required: ["flutter"], nice: [] }, durationDays: 28, maxPerBatch: 2, tasks: [task("Design screens", "Three core screens.", 7), task("Offline storage and sync", "Local first, sync when online.", 24)] },
      { externalRef: "OLE-28", programIds: ["software-engineer"], title: "SQL query helper for analysts", category: "AI Product Studio", summary: "Turn plain-English questions into safe, read-only SQL with an explanation.", skills: { required: ["sql", "llms-prompting"], nice: ["python"] }, durationDays: 14, maxPerBatch: 2, tasks: [task("Collect 30 sample questions", "With expected SQL.", 4), task("Build the helper", "Read-only, explains itself.", 12)] },
    ]);
    const admin = { id: "mock-admin", role: "company", staffRole: "admin", name: "Preview Admin", email: "admin@example.com", applicationId: null, sessionVersion: 1 };
    actors.set(admin.id, admin);
    const rows = await c("project_library").find({}).toArray();
    const byRef = (ref) => rows.find((row) => row.source?.externalRef === ref)._id;
    for (const ref of ["OLE-24", "OLE-25", "OLE-26", "OLE-27"]) await library.execute("library.approve", { id: byRef(ref) }, admin);
  })();

  return {
    async execute(method, params, actor) {
      await ready;
      if (actor?.id) actors.set(actor.id, actor);
      if (method.startsWith("agentKey.")) return keys.execute(method, params, actor, `mock-${crypto.randomUUID().replaceAll("-", "")}`);
      if (method.startsWith("skill.")) return catalog.execute(method, params, actor);
      if (method.startsWith("library.")) return library.execute(method, params, actor);
      if (method.startsWith("automation.")) return automation.execute(method, params, actor, `mock-${crypto.randomUUID().replaceAll("-", "")}`);
      return assignments.execute(method, params, actor);
    },
  };
}
