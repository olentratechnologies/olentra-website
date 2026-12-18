import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";

/** The built-in Mentor role; custom roles can be marked as mentor roles too (`mentoring` on the role). */
export const MENTOR_ROLE = "mentor";

/** Staff in a mentor role: the built-in Mentor, or a custom role an admin marked as one. Admins never are. */
export const isMentoring = (actor: Principal | null | undefined): boolean =>
  actor?.role === "company" && actor.staffRole !== "admin" && (actor.staffRole === MENTOR_ROLE || actor.mentoring === true);

/** Every role whose staff can be chosen as a mentor: the built-in Mentor and custom mentor roles. */
export async function mentoringRoleIds(roles: Collection<Document & { _id: string }>): Promise<string[]> {
  const rows = await roles.find({ mentoring: true }, { projection: { _id: 1 } }).limit(200).toArray();
  return [...new Set([MENTOR_ROLE, ...rows.map(row => String(row._id)).filter(id => id !== "admin")])];
}

/**
 * Staff in a mentor role only see the interns assigned to them. Returns their
 * interns' application ids, or null when the person isn't limited this way
 * (admins and every other role).
 */
export async function mentorScope(actor: Principal | null, interns: Collection<Document & { _id: string }>): Promise<string[] | null> {
  if (!actor || !isMentoring(actor)) return null;
  const rows = await interns.find({ mentorId: actor.id }, { projection: { applicationId: 1 } }).limit(1000).toArray();
  return rows.map(row => String(row.applicationId));
}

/** One intern's records: a mentor may only open the interns they mentor. */
export async function requireMentorIntern(actor: Principal | null, interns: Collection<Document & { _id: string }>, applicationId: string, message = "You can only see interns you mentor.") {
  const scope = await mentorScope(actor, interns);
  if (scope && !scope.includes(String(applicationId))) throw new DomainError("FORBIDDEN", message);
  return scope;
}

/** Projects a mentor may see: those with at least one of their interns on the team. */
export function mentorProjectFilter(scope: string[] | null): Document {
  return scope ? { team: { $in: scope } } : {};
}

/** A mentor opening one project: refused unless one of their interns is on it. */
export function requireMentorProject(project: Document | null | undefined, scope: string[] | null) {
  if (!scope || !project) return;
  const team = Array.isArray(project.team) ? project.team.map(String) : [];
  if (!team.some(id => scope.includes(id))) throw new DomainError("FORBIDDEN", "This project isn't one of your interns'.");
}

// A list item is an application id, or a row keyed by one (intern rows carry `applicationId`; application rows are the id).
const idOf = (item: any) => typeof item === "string" ? item : String(item?.applicationId ?? item?._id ?? item?.id ?? "");
const keepIds = (value: unknown, allowed: Set<string>) => Array.isArray(value) ? value.filter(item => allowed.has(idOf(item))) : value;
const keepKeys = (value: unknown, allowed: Set<string>) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([id]) => allowed.has(id))) : value;

/**
 * A project row as a mentor may see it: other mentors' interns are left out of the team,
 * the member and intern lookups, and every link's per-intern lists. Name, status, progress
 * and the project's own fields stay.
 */
export function trimProjectForMentor<T extends Record<string, any>>(project: T, scope: string[] | null): T {
  if (!scope || !project) return project;
  const allowed = new Set(scope);
  const row: Record<string, any> = { ...project };
  for (const field of ["team", "members", "teamInterns"]) if (Array.isArray(row[field])) row[field] = keepIds(row[field], allowed);
  if (Array.isArray(row.links)) row.links = row.links.map((link: any) => {
    if (!link || typeof link !== "object") return link;
    const next = { ...link };
    for (const field of ["members", "resolvedMemberIds"]) if (Array.isArray(next[field])) next[field] = keepIds(next[field], allowed);
    for (const field of ["access", "overrides"]) if (next[field]) next[field] = keepKeys(next[field], allowed);
    return next;
  });
  if (row.teamSources && typeof row.teamSources === "object") row.teamSources = keepKeys(row.teamSources, allowed);
  return row as T;
}
