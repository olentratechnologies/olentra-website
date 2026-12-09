import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { roleStatus } from "../programs/programs.service";
import { civilToday, parseDuration } from "../programs/schedule.mjs";
import { LEVELS, LINK_KINDS, SCHEDULES } from "../project-library/library-input";
import type { ProjectLibrary } from "../project-library/library.service";
import type { Assignments } from "../project-library/assignments.service";
import type { SkillCatalog } from "../project-library/skill-catalog";
import type { AgentKey } from "./agent-keys";

/** On-demand project requests for the key's Paperclip program (project-requests/requests.service.ts). */
type RequestAccess = {
  forKey: (key: AgentKey) => Promise<unknown>;
  report: (key: AgentKey, requestId: string, input: unknown) => Promise<unknown>;
};

type Row = Document & { _id: string };

/**
 * What an AI agent may read and do through `/agent/v1` (docs/agent-portal-connection.md): read
 * its roles, the skill list and what the library lacks, and add projects to the library for staff
 * to review. Agents never see individual interns; staff match projects to people in the portal.
 */
const pageOf = (value: unknown, max: number, fallback: number) => Math.min(Math.max(Number(value) || fallback, 1), max);

export const AGENT_RULES = [
  "You write reusable projects for the library. You can't assign projects, see individual interns, create tasks or email anyone.",
  "Staff review every library project in the internship portal, then the portal matches approved projects to suitable interns by skills.",
  "Use skills from the skill list only (their slugs). Give task due dates as dayOffset: days after the project starts.",
  "Keep durationDays within the role's internship length. Use a stable externalRef per project; sending it again returns the same project.",
  "Build where demand shows gaps: interns without work, joiners coming soon, and idle interns' skills the library doesn't cover.",
  "Interns must never be given access to Olentra's own website, portals or internal systems.",
  "Staff may request a project for one intern: list_project_requests shows an anonymised brief. Write exactly one solo project to its length and set requestId on it.",
];

/** Approximate days in an internship length such as "1 calendar month" or "8 weeks". */
export const lengthDays = (spec: unknown) => {
  const value = parseDuration(spec);
  if (!value) return null;
  return value.unit === "months" ? value.quantity * 30 : value.unit === "weeks" ? value.quantity * 7 : value.quantity;
};

export function createAgentApi({ collection, library, assignments, catalog, requests, now = () => new Date() }: {
  collection: (name: string) => Collection<Row>; library: ProjectLibrary; assignments: Assignments; catalog: SkillCatalog; requests?: RequestAccess; now?: () => Date;
}) {
  const programs = collection("programs"), settings = collection("settings"), projects = collection("projects");
  const projectScope = (key: AgentKey): Document => key.scope === "test" ? { test: true } : { test: { $ne: true } };

  async function context(key: AgentKey) {
    const [rows, shared, skills, demand] = await Promise.all([
      programs.find({ _id: { $in: key.programIds } }, { projection: { name: 1, status: 1, terms: 1 } }).toArray(),
      settings.findOne({ _id: "program" }, { projection: { durationSpec: 1, duration: 1 } }),
      catalog.forPrograms(key.programIds),
      assignments.demand(key),
    ]);
    const sharedDays = lengthDays(shared?.durationSpec ?? shared?.duration);
    return {
      key: { id: key.id, label: key.label, scope: key.scope },
      programs: key.programIds.map(programId => {
        const row = rows.find(item => item._id === programId);
        const days = lengthDays(row?.terms?.durationSpec) ?? sharedDays;
        return { id: programId, name: String(row?.name || programId), status: row ? roleStatus(row) : "missing", internshipLengthDays: days, schedules: row?.terms?.schedules?.length ? row.terms.schedules : [...SCHEDULES] };
      }),
      today: civilToday(now()), timezone: "Asia/Kolkata",
      skills: skills.map(skill => ({ slug: skill.slug, name: skill.name, programIds: skill.programIds })),
      levels: LEVELS, linkKinds: LINK_KINDS, caps: key.caps, demand, rules: AGENT_RULES,
    };
  }

  /** Recent projects in the key's roles and this key's library projects, to keep new ideas original. */
  async function recentProjects(key: AgentKey, query: Record<string, unknown>) {
    const days = pageOf(query.sinceDays, 365, 180), limit = pageOf(query.limit, 200, 100), offset = Math.max(Number(query.cursor) || 0, 0);
    const since = new Date(now().getTime() - days * 86_400_000);
    const rows = await projects.find({ programId: { $in: key.programIds }, createdOn: { $gte: civilToday(since) }, ...projectScope(key) }, { projection: { name: 1, description: 1, createdOn: 1, status: 1, programId: 1, libraryId: 1 } })
      .sort({ createdOn: -1 }).skip(offset).limit(limit + 1).toArray();
    return {
      projects: rows.slice(0, limit).map(row => ({ id: row._id, name: String(row.name || ""), summary: String(row.description || "").slice(0, 300), programId: row.programId, createdOn: row.createdOn, status: row.status || "", fromLibrary: Boolean(row.libraryId) })),
      nextCursor: rows.length > limit ? String(offset + limit) : null,
    };
  }

  return {
    context, recentProjects,
    listLibrary: library.agentList,
    submit: (key: AgentKey, items: unknown) => library.submit(key, items),
    withdraw: library.withdraw,
    requests: (key: AgentKey) => requests ? requests.forKey(key) : Promise.resolve({ requests: [], note: "Project requests aren't available on this portal." }),
    reportRequest: (key: AgentKey, requestId: string, input: unknown) => {
      if (!requests) throw new DomainError("NOT_FOUND", "Project requests aren't available on this portal.");
      return requests.report(key, requestId, input);
    },
  };
}
export type AgentApi = ReturnType<typeof createAgentApi>;
