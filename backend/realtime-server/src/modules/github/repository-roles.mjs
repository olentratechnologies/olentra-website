/**
 * GitHub repository roles an intern can be given, shared by server and browser.
 *
 * Keys are the values GitHub's "add a collaborator" call takes. Roles other than
 * Write only work on repositories owned by an organization: GitHub gives every
 * collaborator on a personal account's repository Write access.
 */
export const REPOSITORY_ROLES = [
  { key: "pull", name: "Read", label: "Read only", summary: "View and clone the code, open issues and comment.", tone: "slate", elevated: false, invitation: "read" },
  { key: "triage", name: "Triage", label: "Triage", summary: "Manage issues and pull requests without pushing code.", tone: "purple", elevated: false, invitation: "triage" },
  { key: "push", name: "Write", label: "Write", summary: "Push code, create branches and merge pull requests.", tone: "blue", elevated: false, invitation: "write" },
  { key: "maintain", name: "Maintain", label: "Maintain", summary: "Manage the repository’s settings, without destructive actions.", tone: "amber", elevated: true, invitation: "maintain" },
  { key: "admin", name: "Admin", label: "Admin", summary: "Full control, including access, security and deleting the repository.", tone: "red", elevated: true, invitation: "admin" },
];

/** What each role adds. A role can do everything listed from its own row upwards. */
export const ROLE_CAPABILITIES = [
  { label: "View and clone the code", from: "pull" },
  { label: "Open issues and comment on pull requests", from: "pull" },
  { label: "Label, assign and close issues and pull requests", from: "triage" },
  { label: "Push code, create branches and merge pull requests", from: "push" },
  { label: "Change settings, topics, the wiki and Pages", from: "maintain" },
  { label: "Manage collaborators and security, delete the repository", from: "admin" },
];

export const DEFAULT_ROLE = "push";
export const ROLE_KEYS = REPOSITORY_ROLES.map(role => role.key);
/** Access can be given until a date at most this far ahead. */
export const MAX_ACCESS_DAYS = 730;

export const isRole = value => typeof value === "string" && ROLE_KEYS.includes(value);
const WRITE = REPOSITORY_ROLES[2];
/** The catalog entry for a key; Write for anything unknown. */
export const roleOf = key => REPOSITORY_ROLES.find(role => role.key === key) || WRITE;
export const roleRank = key => ROLE_KEYS.indexOf(key);
/** Maintain and Admin can change or destroy the repository, so only internship admins give them. */
export const isElevated = key => isRole(key) && roleOf(key).elevated;
export const canHaveCapability = (role, capability) => roleRank(role) >= roleRank(capability.from);
/** The name GitHub's invitation API uses for a role (it says read/write where collaborators say pull/push). */
export const invitationPermission = key => roleOf(key).invitation;

/** GitHub's `role_name` or legacy `permission` back to a role key; null for "none" or an unknown custom role. */
export function roleFromGithub(name) {
  const value = String(name || "").toLowerCase();
  const map = { read: "pull", pull: "pull", triage: "triage", write: "push", push: "push", maintain: "maintain", admin: "admin" };
  return map[value] || null;
}

/**
 * GitHub only honours roles on organization repositories. Unknown (not checked yet,
 * or tracked by hand) counts as supported so staff can still record their choice.
 */
export const rolesSupported = link => link?.github?.ownerType !== "User";

/** A team link needs an explicit resolution. A missing roster must never grant project-wide access. */
export function linkIsFor(link, applicationId) {
  if (!link || link.visibleToInterns === false) return false;
  if (link.teamIds !== undefined) {
    const audience = Array.isArray(link.resolvedMemberIds) ? link.resolvedMemberIds : link.members;
    return Array.isArray(audience) && audience.includes(applicationId);
  }
  return !Array.isArray(link.members) || link.members.includes(applicationId);
}

const civilDate = value => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
export const validAccessDate = civilDate;

/** `YYYY-MM-DD` plus whole days. */
export function addDays(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * One intern's access to one repository link.
 * - role: their override, else the repository default, else Write
 * - githubRole: what GitHub will actually apply (Write on personal-account repositories)
 * - until: last day of access, inclusive, as an IST calendar date
 * - active: they should have access right now
 */
export function effectiveAccess(link, applicationId, today) {
  const override = (link?.overrides && typeof link.overrides === "object" ? link.overrides[applicationId] : null) || {};
  const forIntern = linkIsFor(link, applicationId);
  const inherited = !isRole(override.role);
  const role = inherited ? (isRole(link?.role) ? link.role : DEFAULT_ROLE) : override.role;
  const until = civilDate(override.until) ? override.until : null;
  const paused = override.paused === true;
  const ended = Boolean(until && today && until < today);
  return { role, githubRole: rolesSupported(link) ? role : DEFAULT_ROLE, inherited, paused, until, ended, forIntern, active: forIntern && !paused && !ended };
}
