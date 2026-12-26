import type { Collection } from "mongodb";
import type { InternshipRow } from "../../infrastructure/database/collections";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { can, isAdmin } from "../access/policy";
import { GithubError, parseGithubRepo, type BranchProtection, type GithubApp, type GithubRepositoryDetails } from "./github-app";
import { githubLogin } from "./github-login";
import { isRole } from "./repository-roles.mjs";

type Row = Record<string, any>;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const word = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** The name of a new repository, or why GitHub wouldn't take it. GitHub turns other characters into "-" without asking. */
export function repositoryNameProblem(name: string) {
  if (!NAME.test(name)) return "Use letters, numbers, dots, hyphens and underscores only, at most 100, such as habit-tracker.";
  return name === "." || name === ".." || /\.(git|wiki)$/i.test(name) ? "GitHub doesn't allow that name." : null;
}

/**
 * Creating and managing the company's repositories with the GitHub App. Admins only, and only in the
 * accounts the dashboard uses. What keeps it safe:
 *
 * - A new repository is always private; making one public is a command of its own.
 * - Every change names the repository by GitHub's own id as well, so a repository that was renamed or
 *   replaced since the person looked at it is never changed by mistake.
 * - Only a repository the portal created can be deleted, and not while a project links to it.
 * - Rules on a main branch that the portal can't put back (status checks, who may push) are never replaced.
 * - Access the project sync manages (github_grants) is never changed here: the two would fight.
 */
export function createRepositoryManager({ collection, app, enabledAccounts, record, changed, logger, now = Date.now }: {
  collection: (name: string) => Collection<InternshipRow>;
  app: GithubApp;
  enabledAccounts: () => Promise<Set<string>>;
  record: (action: string, repository: string, detail: Row, actor: Principal | null) => Promise<void>;
  /** Forget what was cached about repositories. */
  changed: () => void;
  logger: { warn: (message: string, fields?: Record<string, unknown>) => void };
  now?: () => number;
}) {
  const created = collection("github_repositories"), projects = collection("projects"), grants = collection("github_grants");

  /** `unsure`: the request may have reached GitHub, so nobody should simply repeat it. */
  function explain(error: unknown, what: string, unsure = false): never {
    if (error instanceof DomainError) throw error;
    if (error instanceof GithubError && error.status === 404) throw new DomainError("NOT_FOUND", `${what} didn't work: GitHub can't find it, or the portal's GitHub app can't reach it.`);
    if (error instanceof GithubError && error.status === 403 && /not accessible by integration/i.test(error.message)) throw new DomainError("CONFLICT", `${what} didn't work: the portal's GitHub app isn't allowed to do it. Add the permission in the app's settings on GitHub, and approve it for the organization.`);
    if (error instanceof GithubError && error.status >= 400 && error.status < 500) throw new DomainError("CONFLICT", `GitHub refused. ${error.message}`);
    logger.warn("A GitHub repository request failed", { what, error: String(error) });
    throw new DomainError("SERVICE_UNAVAILABLE", unsure ? `GitHub didn't answer, so ${what.toLowerCase()} may or may not have worked. Check GitHub before you try again.` : "GitHub couldn't be reached. Try again in a minute.");
  }

  async function linkedProjects(owner: string, repo: string) {
    const rows = await projects.find({ "links.kind": "repository" }, { projection: { name: 1, links: 1 } }).toArray();
    return rows.filter((row: Row) => (row.links || []).some((link: Row) => { const at = link.kind === "repository" ? parseGithubRepo(link.url) : null; return at?.owner === owner && at.repo === repo; })).map(row => ({ id: String(row._id), name: String(row.name || "") }));
  }

  /** The repository as it is on GitHub now. "owner/name", its web address, or just the name when only one account has it. */
  async function open(p: Row): Promise<{ details: GithubRepositoryDetails; owner: string; repo: string }> {
    const wanted = word(p.repository).replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/\.git$|\/$/g, ""), enabled = await enabledAccounts();
    if (!wanted) throw new DomainError("INVALID_REQUEST", "Name the repository, for example olentra/habit-tracker.");
    try {
      let full = wanted;
      if (!wanted.includes("/")) {
        const same = (await app.companyRepositories(enabled)).filter(item => item.name.toLowerCase() === wanted.toLowerCase());
        if (!same.length) throw new DomainError("NOT_FOUND", `There is no repository called ${wanted.slice(0, 100)} in the company's GitHub accounts.`);
        if (same.length > 1) throw new DomainError("CONFLICT", `Say which one: ${same.map(item => item.fullName).join(", ")}.`);
        full = same[0]!.fullName;
      }
      const at = parseGithubRepo(`https://github.com/${full}`);
      if (!at) throw new DomainError("INVALID_REQUEST", "That isn't a GitHub repository name. Use owner/name.");
      const missing = () => new DomainError("NOT_FOUND", `There is no repository ${at.owner}/${at.repo} that the portal can manage.`);
      if (!enabled.has(at.owner) || !await app.installed(at.owner, at.repo)) throw missing();
      const details = await app.readRepository(at.owner, at.repo);
      const [owner = "", repo = ""] = (details?.fullName ?? "").toLowerCase().split("/");
      // GitHub follows a renamed or moved repository to its new place, which may be somebody else's account.
      if (!details || !enabled.has(owner)) throw missing();
      if (p.repositoryId !== undefined && p.repositoryId !== details.id) throw new DomainError("CONFLICT", `${details.fullName} isn't the same repository any more. Look at it again first.`);
      return { details, owner, repo };
    } catch (error) { return explain(error, "Opening the repository"); }
  }
  const admin = (actor: Principal | null) => { if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an internship admin can manage GitHub repositories."); };
  const notArchived = (details: GithubRepositoryDetails) => { if (details.archived) throw new DomainError("CONFLICT", `${details.fullName} is archived, so it is read-only. Restore it first.`); };
  /** One request that changes something, then forgets what was cached. */
  async function change<T>(what: string, request: () => Promise<T>): Promise<T> {
    try { return await request(); } catch (error) { return explain(error, what, true); } finally { changed(); }
  }
  /** The person's project access to this repository, when the sync manages it. */
  const managed = async (owner: string, repo: string, login: string) => (await grants.find({ owner, repo, status: { $in: ["granted", "invited"] } }).toArray()).some((row: Row) => word(row.login).toLowerCase() === login.toLowerCase());

  async function execute(method: string, p: Row, actor: Principal | null) {
    if (method === "github.repository.get") {
      if (!can(actor, "projects.manage")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
      const { details, owner, repo } = await open(p);
      let people: Awaited<ReturnType<GithubApp["repositoryPeople"]>>;
      try { people = await app.repositoryPeople(owner, repo); } catch (error) { return explain(error, "Reading who has access"); }
      const protection = await app.branchProtection(owner, repo, details.defaultBranch).catch((error): BranchProtection => { logger.warn("Reading branch rules failed", { repository: details.fullName, error: String(error) }); return { state: "unavailable", why: "GitHub didn't say. Try again in a minute." }; });
      return { repository: { ...details, createdByPortal: !!await created.findOne({ _id: String(details.id) }) }, protection, ...people, projects: await linkedProjects(owner, repo) };
    }
    admin(actor);
    if (method === "github.repository.create") {
      const account = githubLogin(p.account).toLowerCase(), name = word(p.name), description = word(p.description), problem = repositoryNameProblem(name);
      if (problem) throw new DomainError("INVALID_REQUEST", problem);
      if (description.length > 350 || /[\u0000-\u001f]/.test(description)) throw new DomainError("INVALID_REQUEST", "Keep the description to one line of at most 350 characters.");
      if (!account || !(await enabledAccounts()).has(account)) throw new DomainError("INVALID_REQUEST", "Choose one of the GitHub accounts the dashboard uses.");
      const template = p.template === undefined ? null : await open({ repository: p.template, repositoryId: p.templateId });
      if (template && !template.details.template) throw new DomainError("CONFLICT", `${template.details.fullName} isn't a template. Mark it as one first.`);
      const details = await change("Creating the repository", () => template ? app.createFromTemplate(account, template, { name, description }) : app.createRepository(account, { name, description, readme: p.readme !== false }));
      await created.updateOne({ _id: String(details.id) }, { $set: { fullName: details.fullName, createdAt: new Date(now()), createdBy: actor!.id } }, { upsert: true });
      await record("github.repositoryCreated", details.fullName, template ? { template: template.details.fullName } : {}, actor);
      return { repository: details };
    }
    const { details, owner, repo } = await open(p);
    if (method === "github.repository.update") {
      notArchived(details);
      const patch: Row = {};
      if (p.name !== undefined && word(p.name) !== details.name) { const problem = repositoryNameProblem(word(p.name)); if (problem) throw new DomainError("INVALID_REQUEST", problem); patch.name = word(p.name); }
      if (p.description !== undefined) { if (word(p.description).length > 350 || /[\u0000-\u001f]/.test(word(p.description))) throw new DomainError("INVALID_REQUEST", "Keep the description to one line of at most 350 characters."); patch.description = word(p.description); }
      if (p.homepage !== undefined) { const url = word(p.homepage); if (url && !/^https?:\/\/[^\s<>"]{1,250}$/i.test(url)) throw new DomainError("INVALID_REQUEST", "The website must start with http:// or https://."); patch.homepage = url; }
      for (const [from, to] of [["issues", "has_issues"], ["wiki", "has_wiki"], ["template", "is_template"]] as const) if (typeof p[from] === "boolean") patch[to] = p[from];
      if (!Object.keys(patch).length) throw new DomainError("INVALID_REQUEST", "Nothing would change.");
      const next = await change("Changing the repository", () => app.updateRepository(owner, repo, patch));
      if (next.fullName !== details.fullName) await created.updateOne({ _id: String(details.id) }, { $set: { fullName: next.fullName } });
      await record("github.repositoryChanged", next.fullName, { ...(next.fullName === details.fullName ? {} : { from: details.fullName }), changed: Object.keys(patch) }, actor);
      return { repository: next };
    }
    if (method === "github.repository.setVisibility") {
      notArchived(details);
      if (typeof p.private !== "boolean") throw new DomainError("INVALID_REQUEST", "Choose private or public.");
      if (details.private === p.private) throw new DomainError("CONFLICT", `${details.fullName} is already ${p.private ? "private" : "public"}.`);
      const next = await change("Changing who can see the repository", () => app.updateRepository(owner, repo, { private: p.private }));
      await record("github.repositoryVisibility", next.fullName, { to: p.private ? "private" : "public" }, actor);
      return { repository: next };
    }
    if (method === "github.repository.setProtection") {
      notArchived(details);
      const branch = details.defaultBranch, approvals = p.approvals ?? 0;
      if (typeof p.on !== "boolean" || !Number.isInteger(approvals) || approvals < 0 || approvals > 6) throw new DomainError("INVALID_REQUEST", "Choose whether to protect the branch, and 0 to 6 approvals.");
      let current: BranchProtection;
      try { current = await app.branchProtection(owner, repo, branch); } catch (error) { return explain(error, "Reading the branch rules"); }
      if (current.state === "unavailable") throw new DomainError("CONFLICT", `${details.fullName} can't be protected. ${current.why}`);
      if (current.state === "on" && current.custom) throw new DomainError("CONFLICT", `${branch} in ${details.fullName} has rules set on GitHub that the portal can't keep. Change them on GitHub.`);
      if (!p.on && current.state === "off") throw new DomainError("CONFLICT", `${branch} in ${details.fullName} isn't protected.`);
      await change(p.on ? "Protecting the branch" : "Removing the branch rules", () => p.on ? app.protectBranch(owner, repo, branch, { approvals, admins: p.admins === true }) : app.unprotectBranch(owner, repo, branch));
      await record(p.on ? "github.repositoryProtected" : "github.repositoryUnprotected", details.fullName, { branch, ...(p.on ? { approvals, admins: p.admins === true } : {}) }, actor);
      return { repository: details, branch };
    }
    if (method === "github.repository.setArchived") {
      if (typeof p.archived !== "boolean") throw new DomainError("INVALID_REQUEST", "Choose whether to archive it.");
      if (details.archived === p.archived) throw new DomainError("CONFLICT", `${details.fullName} is ${p.archived ? "archived already" : "not archived"}.`);
      const next = await change(p.archived ? "Archiving the repository" : "Restoring the repository", () => app.updateRepository(owner, repo, { archived: p.archived }));
      await record(p.archived ? "github.repositoryArchived" : "github.repositoryRestored", next.fullName, {}, actor);
      return { repository: next };
    }
    if (method === "github.repository.delete") {
      if (!await created.findOne({ _id: String(details.id) })) throw new DomainError("CONFLICT", `${details.fullName} wasn't created by the portal, so it can only be deleted on GitHub.`);
      const used = await linkedProjects(owner, repo);
      if (used.length) throw new DomainError("CONFLICT", `${details.fullName} is linked to ${used.map(project => project.name).join(", ")}. Remove the link first.`);
      await change("Deleting the repository", () => app.deleteRepository(owner, repo));
      await created.deleteOne({ _id: String(details.id) });
      await record("github.repositoryDeleted", details.fullName, {}, actor);
      return { deleted: true, repository: { id: details.id, fullName: details.fullName } };
    }
    const login = githubLogin(p.login);
    if (!login) throw new DomainError("INVALID_REQUEST", "Enter a GitHub username, for example octocat.");
    if (method === "github.repository.addPerson") {
      notArchived(details);
      if (!isRole(p.role)) throw new DomainError("INVALID_REQUEST", "Choose an access level.");
      let user: Awaited<ReturnType<GithubApp["lookupUser"]>>;
      try { user = await app.lookupUser(login); } catch (error) { return explain(error, "Looking up the GitHub account"); }
      if (!user || user.type !== "User") throw new DomainError("NOT_FOUND", `There is no person on GitHub called @${login}. Check the spelling.`);
      if (await managed(owner, repo, user.login)) throw new DomainError("CONFLICT", `@${user.login} gets access to ${details.fullName} through a project. Change it on the project's link.`);
      const invitation = await change("Giving access", () => app.invite(owner, repo, user!.login, p.role));
      await record("github.repositoryPersonAdded", details.fullName, { login: user.login, role: p.role }, actor);
      return { login: user.login, invited: invitation !== null, repository: details };
    }
    if (method === "github.repository.removePerson") {
      if (await managed(owner, repo, login)) throw new DomainError("CONFLICT", `@${login} has access to ${details.fullName} through a project, which would give it back. Change it on the project's link.`);
      let people: Awaited<ReturnType<GithubApp["repositoryPeople"]>>;
      try { people = await app.repositoryPeople(owner, repo); } catch (error) { return explain(error, "Reading who has access"); }
      const same = (row: { login: string }) => row.login.toLowerCase() === login.toLowerCase(), invite = people.invites.find(same), person = people.people.find(same);
      if (!invite && !person) throw new DomainError("CONFLICT", `@${login} has no access to ${details.fullName}.`);
      if (!invite && !person!.direct) throw new DomainError("CONFLICT", `@${login} has access because they belong to the organization, so it can only be taken away on GitHub.`);
      await change("Removing access", async () => { if (invite) await app.cancelInvite(owner, repo, invite.id); if (person?.direct) await app.removeCollaborator(owner, repo, login); });
      await record("github.repositoryPersonRemoved", details.fullName, { login }, actor);
      return { login, repository: details };
    }
    throw new DomainError("INVALID_REQUEST", "Unknown GitHub action.");
  }
  return { execute };
}
