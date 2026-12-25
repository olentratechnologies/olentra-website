import { DomainError } from "../../../shared/errors";
import type { Principal } from "../../../shared/principal";
import { isMentoring } from "../../access/mentor-scope";
import { linkIsFor, resolveProjectAudiences, type ResourceTeam } from "../../lifecycle/link-audience";
import { isKnownBatch } from "../../programs/batches";
import { istDate } from "../../warnings/policy";
import { invalid } from "../param-check";
import type { CardField, FieldSpec, Person, PlanContext } from "../write-rules";
import { id, missing, names, plural, refuse, str } from "./helpers";

/** Shared by the change tables about interns, projects, tasks and teams. */

export type Row = Record<string, any>;
export type Intern = { id: string; name: string; email: string; program: string; status: string; intern: Row | null; test: boolean };
export type Project = { id: string; name: string; row: Row; team: Intern[]; shared: boolean };
export type Team = { id: string; name: string; row: Row; members: Intern[] };
export type Link = Row & { id: string; label: string; kind: string; url: string };

export const day = (about?: string): FieldSpec => ({ type: "day", about });
export const projectId = id("project_id, from the projects lookup.");
export const taskId = id("task_id, from the tasks lookup.");
export const teamId = id("team_id, from the teams lookup.");
export const linkId = id("The link's id, from the project_links lookup.");

/** "2026-12-31" as "31 Dec 2026". */
export const onDay = (value: unknown) => /^\d{4}-\d{2}-\d{2}/.test(str(value)) ? new Date(`${str(value).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "no date";
export const today = (ctx: PlanContext) => istDate(ctx.now);
export const yesNo = (value: unknown) => value ? "Yes" : "No";
export const turns = (label: string, before: unknown, after: unknown): CardField => ({ label, value: `${str(before) || "None"} → ${str(after) || "None"}` });
export const toPeople = (rows: readonly Intern[]): Person[] => rows.map(({ id, name, email }) => ({ id, name, ...(email ? { email } : {}) }));
export const told = (people: number, what: string, email = " No email."): CardField => ({ label: "They're told", value: people ? `${plural(people, "portal notification")} (${what}).${email}` : "Nobody." });

const sides = (test: boolean, ctx: PlanContext) => { if (test !== (ctx.scope === "test")) throw new DomainError("TEST_SCOPE", ctx.scope === "test" ? "Only test accounts and their records can be changed in Test mode." : "Test accounts and their records are changed in Test mode."); };
const mentors = (ctx: PlanContext) => isMentoring(ctx.actor as Principal);
const isTheirs = (ctx: PlanContext, person: Intern) => person.intern?.mentorId === ctx.actor.id;

/** People by application id, in the order given; an id with nobody behind it is left out. */
export async function lookFor(ctx: PlanContext, ids: readonly string[]): Promise<Intern[]> {
  if (!ids.length) return [];
  const [rows, interns] = await Promise.all([
    ctx.collection("applications").find({ _id: { $in: [...ids] } }, { projection: { name: 1, email: 1, program: 1, test: 1 } }).toArray(),
    ctx.collection("interns").find({ applicationId: { $in: [...ids] } }).toArray(),
  ]) as [Row[], Row[]];
  const byId = new Map(rows.map(row => [String(row._id), row])), internBy = new Map(interns.map(row => [String(row.applicationId), row]));
  return ids.flatMap(one => {
    const row = byId.get(one), intern = internBy.get(one) ?? null;
    return row ? [{ id: one, name: str(row.name) || "Unnamed intern", email: str(row.email), program: str(row.program), status: str(intern?.status), intern, test: row.test === true }] : [];
  });
}

/**
 * The interns a change names. A mentor reaches only the interns they mentor: some portal commands
 * leave that to the page, so it is checked here for all of them.
 */
export async function internsFor(ctx: PlanContext, ids: readonly string[]): Promise<Intern[]> {
  const found = new Map((await lookFor(ctx, ids)).map(person => [person.id, person]));
  return ids.map(one => {
    const person = found.get(one);
    if (!person || (mentors(ctx) && !isTheirs(ctx, person))) return missing(`There is no intern ${one}${mentors(ctx) ? " among the interns this person mentors" : ""}. Search for the person and use the application_id from the result.`);
    sides(person.test, ctx);
    if (!person.intern) refuse(`${person.name} hasn't joined the internship.`);
    return person;
  });
}
export async function internFor(ctx: PlanContext, one: string) { return (await internsFor(ctx, [one]))[0]!; }
export function needActive(people: readonly Intern[]) {
  const not = people.filter(person => person.status !== "Active");
  if (not.length) refuse(`This needs an active internship. ${not.slice(0, 5).map(person => `${person.name}: ${person.status || "not an intern"}`).join(", ")}.`);
}

export async function projectOf(ctx: PlanContext, one: string): Promise<Project> {
  const row: Row | null = await ctx.collection("projects").findOne({ _id: one }), all = row ? await lookFor(ctx, row.team ?? []) : [];
  const team = mentors(ctx) ? all.filter(person => isTheirs(ctx, person)) : all;
  if (!row || (mentors(ctx) && !team.length)) return missing(`There is no project ${one}. Search the projects and use the project_id from the result.`);
  sides(row.test === true || all.some(person => person.test), ctx);
  return { id: one, name: str(row.name), row, team, shared: team.length < all.length };
}
/** For a change that reaches everyone on the project. */
export function wholeProject(project: Project) {
  if (project.shared) refuse(`${project.name} also has interns this person doesn't mentor, so the whole project can't be changed here. Ask an admin to change it.`);
  return project;
}
export const projectRecord = (project: Project) => ({ people: toPeople(project.team), records: [{ kind: "project" as const, id: project.id }] });
export const onProject = (project: Project): CardField => ({ label: "Project", value: `${project.name} (${plural(project.team.length, "intern")})` });
export function memberOf(project: Project, one: string) {
  return project.team.find(person => person.id === one) ?? missing(`That intern isn't on ${project.name}. Use an application_id of someone on the project.`);
}

export async function teamOf(ctx: PlanContext, one: string, status: "Active" | "Archived" = "Active"): Promise<Team> {
  const row: Row | null = await ctx.collection("teams").findOne({ _id: one }), all = row ? await lookFor(ctx, row.members ?? []) : [];
  if (!row || (mentors(ctx) && !all.some(person => isTheirs(ctx, person)))) return missing(`There is no team ${one}. Search the teams and use the team_id from the result.`);
  sides(row.test === true || all.some(person => person.test), ctx);
  if (mentors(ctx) && !all.every(person => isTheirs(ctx, person))) refuse(`${str(row.name)} also has interns this person doesn't mentor, so it can't be changed here. Ask an admin to change it.`);
  if (row.status !== status) refuse(status === "Active" ? `${str(row.name)} is archived. Restore it with restore_team first.` : `${str(row.name)} is already active.`);
  return { id: one, name: str(row.name), row, members: all };
}
export const teamRecord = (...teams: Team[]) => ({ people: toPeople(teams.flatMap(team => team.members)), records: teams.map(team => ({ kind: "team" as const, id: team.id })) });
export const onTeam = (team: Team): CardField => ({ label: "Team", value: `${team.name}${team.members.length ? `: ${names(toPeople(team.members))}` : " (no members)"}` });

/**
 * What a change to a team does to its standup. The commands don't say: every minute the attendance job
 * compares who is in the team with the calendar invites sent (modules/attendance/standup-invites.ts).
 */
export async function standupField(ctx: PlanContext, team: string, running: string, waiting = ""): Promise<CardField[]> {
  const on = await ctx.collection("attendance_series").findOne({ teamId: team, active: true, zoomDeletedAt: { $in: [null, ""] } }, { projection: { _id: 1 } });
  if (on) return [{ label: "Standup", value: running }];
  return waiting && await ctx.collection("standup_plans").findOne({ _id: team, status: { $in: ["waiting", "failed"] } }, { projection: { _id: 1 } }) ? [{ label: "Standup", value: waiting }] : [];
}
/** The same for one person, through the team they are in. */
export async function theirStandup(ctx: PlanContext, person: Intern, running: string) {
  const row: Row | null = await ctx.collection("team_memberships").findOne({ _id: person.id });
  return row ? standupField(ctx, String(row.teamId), running) : [];
}

export async function taskOf(ctx: PlanContext, one: string) {
  const row: Row = await ctx.collection("tasks").findOne({ _id: one }) ?? missing(`There is no task ${one}. Search the tasks and use the task_id from the result.`);
  const person = await internFor(ctx, String(row.applicationId));
  const project: Row | null = await ctx.collection("projects").findOne({ _id: row.projectId }, { projection: { name: 1, dueOn: 1, team: 1 } });
  return { id: one, title: str(row.title), row, person, project, projectName: str(project?.name) || "a removed project" };
}

/** Staff are named, never sent as an id. */
export async function mentorNamed(ctx: PlanContext, name: string): Promise<{ id: string; name: string }> {
  const all: { id: string; name: string }[] = await ctx.read("staff.mentors"), wanted = name.toLowerCase();
  const exact = all.filter(row => row.name.toLowerCase() === wanted), found = exact.length ? exact : all.filter(row => row.name.toLowerCase().includes(wanted));
  if (found.length === 1) return found[0]!;
  return found.length ? refuse(`More than one mentor matches "${name}": ${found.slice(0, 10).map(row => row.name).join(", ")}. Ask which one.`) : missing(`No mentor is called "${name}". ${all.length ? `Mentors: ${all.slice(0, 20).map(row => row.name).join(", ")}.` : "Nobody has a mentor role yet."}`);
}
export const mentorOrClear = (input: Row) => { if (Boolean(input.mentor) === (input.clear === true)) throw invalid("Give either a \"mentor\" or \"clear\": true."); };

export async function knownBatch(ctx: PlanContext, batch: string) {
  if (!await isKnownBatch({ applications: ctx.collection("applications"), interns: ctx.collection("interns"), settings: ctx.collection("settings") }, batch)) missing(`There is no batch called "${batch}". Look up the batches and use the exact name.`);
  return batch;
}
export async function roleNamed(ctx: PlanContext, roleId: string): Promise<{ id: string; name: string }> {
  const row: Row | null = await ctx.collection("programs").findOne({ _id: roleId }, { projection: { name: 1, status: 1 } });
  return row && row.status !== "draft" ? { id: roleId, name: str(row.name) } : missing(`There is no published internship role ${roleId}. Search the roles and use the role_id from the result.`);
}

// ---- Links ----

export const LINK_KINDS = ["repository", "docs", "design", "board", "environment", "other"];
export const ACCESS_LEVELS = ["Read", "Triage", "Write", "Maintain", "Admin"];
const ROLE_KEYS = ["pull", "triage", "push", "maintain", "admin"];
export const roleKey = (level: string) => ROLE_KEYS[ACCESS_LEVELS.indexOf(level)]!;
export const levelOf = (role: unknown) => ACCESS_LEVELS[ROLE_KEYS.indexOf(str(role))] ?? "Write";
export function safeUrl(url: string) {
  let parsed: URL | null = null;
  try { parsed = new URL(url); } catch { /* refused below */ }
  if (!parsed) throw invalid(`"${url.slice(0, 80)}" isn't a full web address.`);
  if (parsed.username || parsed.password) refuse("The address holds a user name or password. Ask for the plain address, without them.");
  return url;
}
/** One link as it reads on a card. */
export const linkText = (link: Row) => `${str(link.label)} (${str(link.kind) || "other"}): ${str(link.url)}${str(link.note) ? `. Note: ${str(link.note)}` : ""}${str(link.kind) === "repository" ? `. Access level: ${levelOf(link.role)}` : ""}${link.visibleToInterns === false ? ". Staff only" : ""}`;

/** One link of a project, with everyone who can use it now. */
export async function linkOf(ctx: PlanContext, project: Project, one: string) {
  const link: Link = (project.row.links ?? []).find((item: Row) => item.id === one) ?? missing(`${project.name} has no link ${one}. Look up the project's links with project_links.`);
  const { resourceTeams, users } = await audiences(ctx, project);
  return { link, resourceTeams, users: users(link) };
}
export async function audiences(ctx: PlanContext, project: Project) {
  const [resolved] = await resolveProjectAudiences([project.row], ctx.collection), resourceTeams: ResourceTeam[] = resolved.resourceTeams ?? [];
  const inTeams = (link: Row) => new Set(resourceTeams.filter(team => team.status === "Active" && link.teamIds?.includes(team.id)).flatMap(team => team.members));
  const users = (link: Row) => project.team.filter(person => linkIsFor(link.teamIds ? { ...link, resolvedMemberIds: [...(link.members ?? []), ...inTeams(link)] } : link, person.id));
  return { resourceTeams, users };
}
export const usersText = (link: Row, users: readonly Intern[]) => link.visibleToInterns === false ? "Staff only" : !link.teamIds && !Array.isArray(link.members) ? `Everyone on the project, now and later (${users.length} now)` : users.length ? names(toPeople(users)) : "Nobody right now";
export const GITHUB: CardField = { label: "GitHub", value: "If GitHub is connected, the portal updates repository access to match: people who gain it get an invitation from GitHub, and people who lose it are removed." };
export const githubFor = (links: readonly Row[]): CardField[] => links.some(link => link.kind === "repository") ? [GITHUB] : [];

/** Runs one command per person, each with its own key, and keeps what was refused. */
export async function each<T>(items: readonly T[], run: (item: T, index: number) => Promise<unknown>) {
  const failed: { item: T; error: string }[] = [];
  for (const [index, item] of items.entries()) {
    try { await run(item, index); } catch (error) {
      if (!(error instanceof DomainError) || ["SERVICE_UNAVAILABLE", "RATE_LIMITED"].includes(error.code)) throw error;
      if (items.length === 1) throw error;
      failed.push({ item, error: error.message });
    }
  }
  return { done: items.length - failed.length, failed };
}
