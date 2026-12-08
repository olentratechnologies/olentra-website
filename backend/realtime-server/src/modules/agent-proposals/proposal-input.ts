import { DomainError } from "../../shared/errors";
import { validateLink } from "../lifecycle/lifecycle.service";
import { validCivilDate } from "../programs/schedule.mjs";
import type { AgentCaps } from "../agent-access/agent-keys";

/**
 * Checks one AI-agent project proposal, collecting every problem at once so the agent can
 * fix them all in a single retry. Limits match `project.create` and `task.createMany`, so an
 * accepted proposal can always be created as it stands.
 */

export type ProposalLink = { kind: string; label: string; url: string; note: string; visibleToInterns: boolean };
export type ProposalTask = { title: string; description: string; dueOn: string; required: boolean; reminderAfterDays: number | null };
export type ProposalInput = {
  externalRef: string; programId: string; title: string; description: string; plan: string; category: string;
  links: ProposalLink[]; teamId: string | null; applicationIds: string[]; dueOn: string; tasks: ProposalTask[];
};

/** Agents may link to documents, designs, boards and references, never to repositories or environments (those grant access). */
export const AGENT_LINK_KINDS = ["docs", "design", "board", "other"];
const REF = /^[A-Za-z0-9][\w.:#/-]{0,79}$/;
const ID = /^[\w-]{1,80}$/;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Lower-case words only, so "AI Resume  Screener!" and "ai resume screener" count as the same title. */
export const titleKey = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function readProposal(raw: unknown, caps: AgentCaps, today: string): { value: ProposalInput | null; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { value: null, errors: ["Each proposal must be an object."] };
  const p = raw as Record<string, any>;
  const earliest = addDays(today, 1), latest = addDays(today, caps.maxDueDays);
  const date = (value: unknown, label: string, last = latest) => {
    const day = text(value);
    if (!validCivilDate(day)) { errors.push(`${label}: use a date like ${earliest} (YYYY-MM-DD).`); return day; }
    if (day < earliest || day > last) errors.push(`${label}: choose a date from ${earliest} to ${last}.`);
    return day;
  };
  const sized = (value: unknown, label: string, min: number, max: number) => {
    const v = text(value);
    if (v.length < min || v.length > max) errors.push(`${label}: write ${min} to ${max} characters.`);
    return v;
  };

  const externalRef = text(p.externalRef);
  if (!REF.test(externalRef)) errors.push("externalRef: give your own ID for this plan (for example the task ID \"OLE-24\"), up to 80 letters, digits or . : # / _ -.");
  const programId = text(p.programId);
  if (!ID.test(programId)) errors.push("programId: choose one of the role IDs from get_program_context.");
  const title = sized(p.title, "title", 3, 200);
  const description = sized(p.description, "description", 12, 5000);
  let plan = "";
  if (p.plan !== undefined && p.plan !== null) {
    if (typeof p.plan !== "string" || p.plan.length > 100_000) errors.push("plan: send Markdown of up to 100,000 characters.");
    else plan = p.plan.trim() ? p.plan : "";
  }
  const category = text(p.category).slice(0, 60);

  const links: ProposalLink[] = [];
  if (p.links !== undefined && p.links !== null) {
    if (!Array.isArray(p.links) || p.links.length > 20) errors.push("links: send up to 20 links.");
    else p.links.forEach((link: any, index: number) => {
      const kind = text(link?.kind) || "other";
      if (!AGENT_LINK_KINDS.includes(kind)) { errors.push(`links[${index}]: use kind ${AGENT_LINK_KINDS.join(", ")}. Repository and environment links are added by staff.`); return; }
      try {
        const { kind: checked, label, url, note, visibleToInterns } = validateLink({ kind, label: link?.label, url: link?.url, note: link?.note, visibleToInterns: link?.visibleToInterns });
        links.push({ kind: checked, label, url, note, visibleToInterns });
      } catch (error) { errors.push(`links[${index}]: ${error instanceof DomainError ? error.message : "invalid link."}`); }
    });
  }

  const teamId = text(p.teamId) || null;
  let applicationIds: string[] = [];
  const hasPeople = Array.isArray(p.applicationIds) && p.applicationIds.length > 0;
  if (teamId && hasPeople) errors.push("Assign the project to a team (teamId) or to interns (applicationIds), not both.");
  else if (!teamId && !hasPeople) errors.push("Assign the project: give a teamId from list_teams or applicationIds from list_interns.");
  if (teamId && !ID.test(teamId)) errors.push("teamId: use a team ID from list_teams.");
  if (!teamId && hasPeople) {
    if (p.applicationIds.some((value: unknown) => typeof value !== "string" || !ID.test(value))) errors.push("applicationIds: use intern IDs from list_interns.");
    applicationIds = [...new Set((p.applicationIds as unknown[]).filter((value): value is string => typeof value === "string"))];
    if (applicationIds.length > caps.maxInternsPerProposal) errors.push(`applicationIds: assign at most ${caps.maxInternsPerProposal} interns to one project.`);
  }

  const dueOn = date(p.dueOn, "dueOn");
  const tasks: ProposalTask[] = [];
  if (!Array.isArray(p.tasks) || !p.tasks.length || p.tasks.length > caps.maxTasksPerProposal) errors.push(`tasks: send 1 to ${caps.maxTasksPerProposal} tasks.`);
  else p.tasks.forEach((task: any, index: number) => {
    if (!task || typeof task !== "object") { errors.push(`tasks[${index}]: each task must be an object.`); return; }
    const reminder = task.reminderAfterDays === undefined ? 1 : task.reminderAfterDays;
    if (reminder !== null && (!Number.isInteger(reminder) || reminder < 1 || reminder > 30)) errors.push(`tasks[${index}].reminderAfterDays: use null (off) or 1 to 30.`);
    if (task.required !== undefined && typeof task.required !== "boolean") errors.push(`tasks[${index}].required: use true or false.`);
    tasks.push({
      title: sized(task.title, `tasks[${index}].title`, 3, 200),
      description: sized(task.description, `tasks[${index}].description`, 1, 5000),
      dueOn: date(task.dueOn, `tasks[${index}].dueOn`, validCivilDate(dueOn) && dueOn <= latest ? dueOn : latest),
      required: task.required !== false,
      reminderAfterDays: reminder,
    });
  });
  if (new Set(tasks.map(task => titleKey(task.title))).size !== tasks.length) errors.push("tasks: give every task a different title.");

  return errors.length ? { value: null, errors } : { value: { externalRef, programId, title, description, plan, category, links, teamId, applicationIds, dueOn, tasks }, errors };
}
