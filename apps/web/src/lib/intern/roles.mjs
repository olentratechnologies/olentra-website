// Internship roles: the schema shared with the realtime service, plus the browser's catalog reader.
export {
  DEFAULT_ACCENT, DEFAULT_APPLICANT_COUNTRIES, MAX_ROLES, PREREQUISITE_ICONS, RESERVED_ROLE_SLUGS, ROLE_ART, ROLE_ILLUSTRATIONS, ROLE_PICTURES, ROLE_FORM_FIELDS, ROLE_FORM_MODES, ROLE_LIMITS,
  RoleContentError, changedRoleFields, emptyRoleContent, normalizeRoleContent, roleSlugProblem, rolePublishProblem, slugifyRole,
} from "../../../../../backend/realtime-server/src/modules/programs/role-content.mjs";
export { DEFAULT_ROLE_ID, SOFTWARE_ENGINEER_CONTENT, softwareEngineerContent } from "../../../../../backend/realtime-server/src/modules/programs/default-content.mjs";
import { DEFAULT_ROLE_ID, SOFTWARE_ENGINEER_CONTENT } from "../../../../../backend/realtime-server/src/modules/programs/default-content.mjs";
import { DEFAULT_ACCENT } from "../../../../../backend/realtime-server/src/modules/programs/role-content.mjs";

export const ROLE_CATALOG_PATH = "/intern/public/catalog";

/** The published roles and intake window, or null when the service can't be reached. */
export async function fetchRoleCatalog(backendUrl, { signal } = {}) {
  try {
    const response = await fetch(`${String(backendUrl).replace(/\/$/, "")}${ROLE_CATALOG_PATH}`, { credentials: "omit", signal });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.ok && Array.isArray(body.data?.roles) ? body.data : null;
  } catch {
    return null;
  }
}

/**
 * The cards to show: every public program from the live snapshot, in order, with its published
 * content from the catalog. Until the catalog arrives (or if it can't), the original role keeps
 * its built-in content and other roles wait, so a card is never shown half-empty.
 */
export function rolesForPrograms(programs, catalogRoles) {
  const byId = new Map((Array.isArray(catalogRoles) ? catalogRoles : []).map(role => [role.id, role]));
  return [...(Array.isArray(programs) ? programs : [])]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(String(b.id)))
    .flatMap(program => {
      const content = byId.get(program.id)?.content || (program.id === DEFAULT_ROLE_ID ? SOFTWARE_ENGINEER_CONTENT : null);
      return content ? [{ id: program.id, program, content }] : [];
    });
}

/** The role's colour as a CSS variable, for its card, emblem and form option; a missing or odd value uses the default blue. */
export function roleAccentStyle(accent) {
  return { "--role-accent": /^#[0-9a-f]{6}$/i.test(accent || "") ? accent : DEFAULT_ACCENT };
}
