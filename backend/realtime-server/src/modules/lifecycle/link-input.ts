import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isAdmin } from "../access/policy";
import { DEFAULT_ROLE, isElevated, isRole, rolesSupported } from "../github/repository-roles.mjs";

const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const LINK_KINDS = ["repository", "docs", "design", "board", "environment", "other"];
export const MAX_PROJECT_LINKS = 20;
/** One company link. Credentials in the URL are refused so secrets never land in project data. */
export function validateLink(value: any, projectAudience = false) {
  if (!value || typeof value !== "object") throw new DomainError("INVALID_REQUEST", "Add a link.");
  const kind = text(value.kind) || "other";
  if (!LINK_KINDS.includes(kind)) throw new DomainError("INVALID_REQUEST", "Choose a link type.");
  const label = text(value.label);
  if (!label || label.length > 120) throw new DomainError("INVALID_REQUEST", "Give the link a name of up to 120 characters.");
  const url = text(value.url);
  let parsed: URL | null = null; try { parsed = new URL(url); } catch { /* invalid */ }
  if (!parsed || !["http:", "https:"].includes(parsed.protocol) || url.length > 2000) throw new DomainError("INVALID_REQUEST", "Enter a valid http or https link.");
  if (parsed.username || parsed.password) throw new DomainError("INVALID_REQUEST", "Remove the username or password from the link. Don't paste passwords or tokens.");
  const note = text(value.note);
  if (note.length > 500) throw new DomainError("INVALID_REQUEST", "Keep link notes to 500 characters.");
  if (value.visibleToInterns !== undefined && typeof value.visibleToInterns !== "boolean") throw new DomainError("INVALID_REQUEST", "Choose whether interns can see the link.");
  const visibleToInterns = value.visibleToInterns !== false;
  const link: { kind: string; label: string; url: string; note: string; visibleToInterns: boolean; members?: string[]; teamIds?: string[]; role?: string } = { kind, label, url, note, visibleToInterns };
  // The access level interns get on a repository; omitted means Write.
  if (kind === "repository" && value.role !== undefined && value.role !== null) {
    if (!isRole(value.role)) throw new DomainError("INVALID_REQUEST", "Choose an access level: Read, Triage, Write, Maintain or Admin.");
    link.role = value.role;
  }
  // Keep an explicit empty members array for team-only grants. Older readers then fail closed.
  if (value.teamIds !== undefined) {
    if (!Array.isArray(value.teamIds) || value.teamIds.some((id: unknown) => typeof id !== "string" || !/^[\w-]{1,80}$/.test(id))) throw new DomainError("INVALID_REQUEST", "Choose valid teams.");
    if (value.teamIds.length) {
      if (!projectAudience || !visibleToInterns) throw new DomainError("INVALID_REQUEST", "Team sharing needs a visible link on an assigned project.");
      link.teamIds = [...new Set(value.teamIds as string[])];
      link.members = [];
    }
  }
  if (visibleToInterns && value.members !== undefined && value.members !== null) {
    if (!Array.isArray(value.members) || value.members.length > 100 || value.members.some((id: unknown) => typeof id !== "string" || !/^[\w-]{1,80}$/.test(id))) throw new DomainError("INVALID_REQUEST", "Choose valid interns for this link.");
    if (!value.members.length && !link.teamIds?.length) throw new DomainError("INVALID_REQUEST", "Choose at least one intern, or make the link available to everyone on this project.");
    link.members = [...new Set(value.members as string[])];
  }
  return link;
}

const ELEVATED_ROLE_MESSAGE = "Only an internship admin can give Maintain or Admin access.";
const PERSONAL_REPOSITORY_MESSAGE = "GitHub gives every collaborator Write access on repositories owned by a personal account. Move the repository to an organization to choose another level.";
/** A role change that needs more than `projects.manage`, or that GitHub can't apply. */
export function checkRoleChange(actor: Principal | null, role: unknown, before: unknown, link: any) {
  if (!isRole(role) || role === before) return;
  if (isElevated(role) && !isAdmin(actor)) throw new DomainError("FORBIDDEN", ELEVATED_ROLE_MESSAGE);
  if (role !== DEFAULT_ROLE && !rolesSupported(link)) throw new DomainError("INVALID_REQUEST", PERSONAL_REPOSITORY_MESSAGE);
}
