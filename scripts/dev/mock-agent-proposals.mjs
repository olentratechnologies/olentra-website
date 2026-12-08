// Agent proposals and agent keys for the database-free preview (scripts/dev/mock-intern-backend.mjs).
// Runs the real backend modules on an in-memory store with synthetic interns (example.com) and a
// made-up "Software Engineer program · Paperclip" agent that has sent a few proposals. Approving
// runs the real approval steps against a stand-in for the project and task commands, a second per
// step so the progress shows; "Campus placement tracker" fails once at its second task, to show the
// recovery actions. Nothing is emailed or stored. See docs/agent-portal-connection.md.
import crypto from "node:crypto";
import { memoryDb } from "../../backend/realtime-server/tests/unit/memory-db.ts";
import { createAgentKeys } from "../../backend/realtime-server/src/modules/agent-access/agent-keys.ts";
import { createAgentApi } from "../../backend/realtime-server/src/modules/agent-access/agent-api.ts";
import { createAgentProposals } from "../../backend/realtime-server/src/modules/agent-proposals/agent-proposals.service.ts";
import { DEFAULT_AGENT_CAPS } from "../../backend/realtime-server/src/modules/agent-access/agent-keys.ts";
import { DomainError } from "../../backend/realtime-server/src/shared/errors.ts";

const DAY = 86_400_000;
const civil = (offsetDays = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * DAY));
const PEOPLE = [
  ["anika", "Anika Rao", "software-engineer", ["TypeScript", "React", "Node.js"]], ["bharat", "Bharat Iyer", "software-engineer", ["Python", "FastAPI", "LLMs"]],
  ["deepak", "Deepak Nair", "software-engineer", ["Go", "PostgreSQL"]], ["farid", "Farid Khan", "software-engineer", ["Flutter", "Firebase"]],
  ["gauri", "Gauri Shah", "software-engineer", ["Data analysis", "SQL"]], ["chaya", "Chaya Menon", "business-development", ["Market research"]],
];
const appId = (key) => `OL-MOCK-AG-${key.toUpperCase()}`;

export function createAgentProposalsMock() {
  const store = memoryDb();
  const c = store.collection;
  void c("programs").insertOne({ _id: "software-engineer", name: "Software Engineer Intern", status: "published" });
  void c("programs").insertOne({ _id: "business-development", name: "Business Development Intern", status: "published" });
  for (const [key, name, programId, skills] of PEOPLE) {
    void c("applications").insertOne({ _id: appId(key), name, email: `${key}@example.com`, programId, status: "Joined", batch: "Batch 3", schedule: key === "deepak" ? "part_time" : "full_time", skills });
    void c("interns").insertOne({ _id: `INT-${appId(key)}`, applicationId: appId(key), batch: "Batch 3", status: "Active" });
  }
  void c("teams").insertOne({ _id: "TEAM-MOCK-AG-1", name: "Orbit", batch: "Batch 3", status: "Active", members: [appId("anika"), appId("bharat"), appId("deepak")] });

  const actors = new Map();
  let failedOnce = false, projectSeq = 0;
  // Stands in for project.create, team.assignProject and task.createMany: a second per step.
  const execute = async (method, params) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (method === "project.create") return { id: `PRJ-MOCK-AG-${++projectSeq}`, ...params.project };
    if (method === "team.assignProject") return { id: params.id, projectId: params.projectId };
    if (method === "task.createMany") {
      if (params.title === "Build the placement dashboard" && !failedOnce) { failedOnce = true; throw new DomainError("SERVICE_UNAVAILABLE", "The internship database is temporarily unavailable. Please retry."); }
      return params.applicationIds.map((applicationId) => ({ id: `TASK-${crypto.randomUUID()}`, applicationId, teamTaskId: "TEAMTASK-MOCK" }));
    }
    return null;
  };
  const transact = async (_key, _actor, _input, run) => run(undefined);
  const proposals = createAgentProposals({ collection: c, execute, account: async (id) => actors.get(id) ?? null });
  const keys = createAgentKeys({ collection: c, transact });
  const api = createAgentApi({ collection: c, proposals });

  const agent = { id: "AGK-MOCK-1", label: "Software Engineer program · Paperclip", programIds: ["software-engineer"], scope: "real", caps: DEFAULT_AGENT_CAPS };
  void c("agent_keys").insertOne({ _id: agent.id, label: agent.label, programIds: agent.programIds, scope: "real", caps: DEFAULT_AGENT_CAPS, tokenHash: "mock", tokenHint: "Qx7a", createdBy: "mock-admin", createdAt: new Date(Date.now() - 2 * DAY), lastUsedAt: new Date(Date.now() - 3_600_000) });
  const plan = (title, intro) => `# ${title}\n\n${intro}\n\n## Milestones\n1. **Week 1:** research and a one-page design.\n2. **Week 2:** a working prototype.\n3. **Week 3:** demo to the team and a short write-up.\n\n## Resources\n- [Project brief](https://docs.example.com/brief)\n- Mentor office hours, Tuesdays 4 pm IST`;
  const ready = (async () => {
    await api.submit(agent, [
      { externalRef: "OLE-24", programId: "software-engineer", title: "AI resume screener for campus drives", category: "AI Product Studio", description: "A prototype that ranks resumes against a job description, so recruiters at partner colleges can shortlist faster. Interns compare open-source parsers, build a scoring API and a small review screen.", plan: plan("AI resume screener", "Rank resumes against a job description with explainable scores."), links: [{ kind: "docs", label: "Project brief", url: "https://docs.example.com/resume-screener" }], applicationIds: [appId("bharat"), appId("gauri")], dueOn: civil(28), tasks: [{ title: "Compare three resume parsers", description: "Try three open-source parsers on 20 sample resumes and write up accuracy and speed.", dueOn: civil(7) }, { title: "Build the scoring API", description: "A small API that scores a resume against a job description, with reasons.", dueOn: civil(18) }, { title: "Demo and write-up", description: "Record a 3-minute demo and a one-page summary.", dueOn: civil(27) }] },
      { externalRef: "OLE-25", programId: "software-engineer", title: "Voice notes to tasks for field teams", category: "Voice & Multimodal AI", description: "Turn short voice notes from field staff into structured tasks with due dates, in English and Hindi, as a mobile-first prototype.", plan: plan("Voice notes to tasks", "Speech to structured tasks for small field teams."), teamId: "TEAM-MOCK-AG-1", dueOn: civil(35), tasks: [{ title: "Pick a speech model", description: "Compare two speech-to-text models on Hindi and English notes.", dueOn: civil(10) }, { title: "Build the note-to-task flow", description: "Upload a note, get a task list back.", dueOn: civil(30) }] },
      { externalRef: "OLE-26", programId: "software-engineer", title: "Campus placement tracker", category: "Client Solution Prototypes", description: "A dashboard for a college placement cell: companies, rounds, offers and student status in one place, with CSV import.", applicationIds: [appId("anika"), appId("farid")], dueOn: civil(21), tasks: [{ title: "Model the data", description: "Companies, drives, rounds, students and offers.", dueOn: civil(6) }, { title: "Build the placement dashboard", description: "Lists, filters and a CSV import.", dueOn: civil(20) }] },
      { externalRef: "OLE-27", programId: "software-engineer", title: "Expense receipt reader", category: "AI Agents & Integrations", description: "Read photographed receipts and fill an expense sheet automatically, flagging unclear ones for a person.", applicationIds: [appId("deepak")], dueOn: civil(20), tasks: [{ title: "Receipt extraction", description: "Extract vendor, date, amount and tax from 30 sample receipts.", dueOn: civil(14) }] },
    ]);
    const admin = { id: "mock-admin", role: "company", staffRole: "admin", name: "Preview Admin", email: "admin@example.com", applicationId: null, sessionVersion: 1 };
    actors.set(admin.id, admin);
    const rows = await c("agent_proposals").find({}).toArray();
    const byRef = (ref) => rows.find((row) => row.externalRef === ref)._id;
    await proposals.execute("agentProposal.reject", { id: byRef("OLE-27"), reason: "Too close to the finance tool we built last batch; make it about something new." }, admin);
  })();

  return {
    async execute(method, params, actor) {
      await ready;
      if (actor?.id) actors.set(actor.id, actor);
      if (method.startsWith("agentKey.")) return keys.execute(method, params, actor, `mock-${crypto.randomUUID().replaceAll("-", "")}`);
      return proposals.execute(method, params, actor);
    },
  };
}
