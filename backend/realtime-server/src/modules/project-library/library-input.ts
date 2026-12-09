import { DomainError } from "../../shared/errors";
import { validateLink } from "../lifecycle/lifecycle.service";
import { nearestSkills, skillAppliesTo, type Skill } from "./skill-catalog";

/**
 * Checks one library project (from an agent or staff), collecting every problem at once so it can
 * all be fixed in one retry. Dates are day offsets from whenever the project is later assigned, so
 * an approved project never goes stale.
 */
export type LibraryLink = { kind: string; label: string; url: string; note: string; visibleToInterns: boolean };
export type LibraryTask = { title: string; description: string; dayOffset: number; required: boolean; reminderAfterDays: number | null };
export type LibraryLevel = "beginner" | "intermediate" | "advanced";
export type LibraryMode = "solo" | "team";
export type LibraryInput = {
  externalRef: string | null;
  /** The on-demand project request this project answers (agents only), or null. */
  requestId: string | null;
  programIds: string[]; title: string; summary: string; plan: string; category: string; links: LibraryLink[];
  skills: { required: string[]; nice: string[] }; level: LibraryLevel; mode: LibraryMode; teamSize: { min: number; max: number };
  schedules: ("full_time" | "part_time")[]; hoursPerWeek: number | null; durationDays: number; tasks: LibraryTask[]; maxPerBatch: number;
};
export type LibraryLimits = { maxTasks: number; maxDurationDays: number };

export const LINK_KINDS = ["docs", "design", "board", "other"];
export const LEVELS: LibraryLevel[] = ["beginner", "intermediate", "advanced"];
export const SCHEDULES = ["full_time", "part_time"] as const;
const REF = /^[A-Za-z0-9][\w.:#/-]{0,79}$/;
const REQUEST = /^PRQ-[0-9a-f-]{36}$/;
const ID = /^[\w-]{1,80}$/;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
/** Lower-case words only, so "AI Resume  Screener!" and "ai resume screener" count as the same title. */
export const titleKey = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function readLibraryItem(raw: unknown, { skills, programIds: allowed, limits, requireRef }: { skills: Skill[]; programIds: string[]; limits: LibraryLimits; requireRef: boolean }): { value: LibraryInput | null; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { value: null, errors: ["Each library project must be an object."] };
  const p = raw as Record<string, any>;
  const sized = (value: unknown, label: string, min: number, max: number) => {
    const v = text(value);
    if (v.length < min || v.length > max) errors.push(`${label}: write ${min} to ${max} characters.`);
    return v;
  };
  const whole = (value: unknown, label: string, min: number, max: number, fallback?: number) => {
    const n = value === undefined || value === null || value === "" ? fallback : Number(value);
    if (n === undefined || !Number.isInteger(n) || n < min || n > max) { errors.push(`${label}: use a whole number from ${min} to ${max}.`); return fallback ?? min; }
    return n;
  };

  const ref = text(p.externalRef);
  if (requireRef && !REF.test(ref)) errors.push("externalRef: give your own ID for this project (for example the task ID \"OLE-24\"), up to 80 letters, digits or . : # / _ -.");
  if (!requireRef && ref && !REF.test(ref)) errors.push("externalRef: use up to 80 letters, digits or . : # / _ -.");

  const requestId = text(p.requestId);
  if (requestId && !REQUEST.test(requestId)) errors.push("requestId: use the request's ID exactly as list_project_requests gave it (PRQ-…).");

  const programIds = Array.isArray(p.programIds) ? [...new Set(p.programIds.map(text).filter(Boolean))] as string[] : text(p.programId) ? [text(p.programId)] : [];
  if (!programIds.length || programIds.length > 10 || programIds.some(id => !ID.test(id))) errors.push("programIds: choose 1 to 10 internship role IDs.");
  else if (programIds.some(id => !allowed.includes(id))) errors.push(`programIds: use only ${allowed.join(", ")}.`);

  const title = sized(p.title, "title", 3, 200);
  const summary = sized(p.summary ?? p.description, "summary", 12, 5000);
  let plan = "";
  if (p.plan !== undefined && p.plan !== null) {
    if (typeof p.plan !== "string" || p.plan.length > 100_000) errors.push("plan: send Markdown of up to 100,000 characters.");
    else plan = p.plan.trim() ? p.plan : "";
  }
  const category = text(p.category).slice(0, 60);

  const links: LibraryLink[] = [];
  if (p.links !== undefined && p.links !== null) {
    if (!Array.isArray(p.links) || p.links.length > 20) errors.push("links: send up to 20 links.");
    else p.links.forEach((link: any, index: number) => {
      const kind = text(link?.kind) || "other";
      if (!LINK_KINDS.includes(kind)) { errors.push(`links[${index}]: use kind ${LINK_KINDS.join(", ")}. Repository and environment links are added by staff.`); return; }
      try {
        const { kind: checked, label, url, note, visibleToInterns } = validateLink({ kind, label: link?.label, url: link?.url, note: link?.note, visibleToInterns: link?.visibleToInterns });
        links.push({ kind: checked, label, url, note, visibleToInterns });
      } catch (error) { errors.push(`links[${index}]: ${error instanceof DomainError ? error.message : "invalid link."}`); }
    });
  }

  // Skills come from the standard list, and must suit at least one of the project's roles.
  const usable = skills.filter(skill => skill.active && skillAppliesTo(skill, programIds));
  const known = new Map(usable.map(skill => [skill.slug, skill]));
  const readSkills = (value: unknown, label: string, max: number) => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > max) { errors.push(`${label}: send up to ${max} skills from the skill list.`); return []; }
    const out: string[] = [];
    for (const entry of value) {
      const slug = text(entry).toLowerCase();
      if (known.has(slug)) { if (!out.includes(slug)) out.push(slug); continue; }
      const near = nearestSkills(text(entry), usable);
      errors.push(`${label}: "${text(entry)}" isn't on the skill list for these roles${near.length ? `; did you mean ${near.join(", ")}?` : "."}`);
    }
    return out;
  };
  const required = readSkills(p.skills?.required ?? p.requiredSkills, "skills.required", 8);
  const nice = readSkills(p.skills?.nice ?? p.niceSkills, "skills.nice", 8).filter(slug => !required.includes(slug));

  const level = (LEVELS as string[]).includes(text(p.level)) ? text(p.level) as LibraryLevel : (p.level === undefined ? "beginner" : (errors.push(`level: use ${LEVELS.join(", ")}.`), "beginner"));
  const mode: LibraryMode = p.mode === "team" ? "team" : p.mode === undefined || p.mode === "solo" ? "solo" : (errors.push("mode: use solo or team."), "solo");
  let teamSize = { min: 1, max: 1 };
  if (mode === "team") {
    const min = whole(p.teamSize?.min, "teamSize.min", 2, 8, 2), max = whole(p.teamSize?.max, "teamSize.max", 2, 8, Math.max(min, 5));
    if (max < min) errors.push("teamSize: max must be at least min.");
    teamSize = { min, max: Math.max(min, max) };
  }
  let schedules = (Array.isArray(p.schedules) ? [...new Set(p.schedules.map(text))] : [...SCHEDULES]) as ("full_time" | "part_time")[];
  if (!schedules.length || schedules.some(item => !(SCHEDULES as readonly string[]).includes(item))) { errors.push("schedules: use full_time and/or part_time."); schedules = [...SCHEDULES]; }
  const hoursPerWeek = p.hoursPerWeek === undefined || p.hoursPerWeek === null ? null : whole(p.hoursPerWeek, "hoursPerWeek", 2, 60);
  const durationDays = whole(p.durationDays, "durationDays", 7, limits.maxDurationDays);
  const maxPerBatch = whole(p.maxPerBatch, "maxPerBatch", 1, 50, 3);

  const tasks: LibraryTask[] = [];
  if (!Array.isArray(p.tasks) || !p.tasks.length || p.tasks.length > limits.maxTasks) errors.push(`tasks: send 1 to ${limits.maxTasks} tasks.`);
  else p.tasks.forEach((task: any, index: number) => {
    if (!task || typeof task !== "object") { errors.push(`tasks[${index}]: each task must be an object.`); return; }
    const reminder = task.reminderAfterDays === undefined ? 1 : task.reminderAfterDays;
    if (reminder !== null && (!Number.isInteger(reminder) || reminder < 1 || reminder > 30)) errors.push(`tasks[${index}].reminderAfterDays: use null (off) or 1 to 30.`);
    if (task.required !== undefined && typeof task.required !== "boolean") errors.push(`tasks[${index}].required: use true or false.`);
    tasks.push({
      title: sized(task.title, `tasks[${index}].title`, 3, 200),
      description: sized(task.description, `tasks[${index}].description`, 1, 5000),
      dayOffset: whole(task.dayOffset, `tasks[${index}].dayOffset (days after the project starts)`, 1, durationDays),
      required: task.required !== false,
      reminderAfterDays: reminder,
    });
  });
  if (new Set(tasks.map(task => titleKey(task.title))).size !== tasks.length) errors.push("tasks: give every task a different title.");

  return errors.length ? { value: null, errors } : {
    value: { externalRef: ref || null, requestId: requestId || null, programIds, title, summary, plan, category, links, skills: { required, nice }, level: level as LibraryLevel, mode, teamSize, schedules, hoursPerWeek, durationDays, tasks, maxPerBatch },
    errors,
  };
}
