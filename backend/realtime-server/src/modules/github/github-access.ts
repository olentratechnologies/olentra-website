import { randomBytes } from "node:crypto";
import type { Collection } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import type { InternshipRow } from "../../infrastructure/database/collections";
import { can, isAdmin } from "../access/policy";
import { mentorScope } from "../access/mentor-scope";
import { resolveProjectAudiences } from "../lifecycle/link-audience";
import { GithubError, parseGithubRepo, type GithubApp, type GithubInstallation } from "./github-app";
import { civilToday } from "../programs/schedule.mjs";
import { DEFAULT_ROLE, effectiveAccess, roleOf, roleRank } from "./repository-roles.mjs";
import { grantKey } from "./team-revocations";
import { githubLogin } from "./github-login";
import { createRepositoryManager } from "./repositories";

export { githubLogin } from "./github-login";

type Row = Record<string, any>;
/** GitHub repository invitations expire after seven days; send a fresh one after that. */
export const INVITE_TTL_MS = 7 * 86_400_000;
/** An unexplained drop larger than this is treated as a bug. */
export const MAX_REVOCATIONS_PER_RUN = 20;
/** How often each person's role is read back from GitHub to catch changes made there by hand. */
export const ROLE_CHECK_MS = 30 * 60_000;
/** A role changed on GitHub by hand is put back at most this often, so the sync never fights a setting it can't change. */
export const ROLE_ENFORCE_MS = 24 * 3600_000;
/** A repository the app can't see is looked for in the other accounts at most this often. */
export const MOVE_CHECK_MS = 30 * 60_000;
const STATE_TTL_MS = 10 * 60_000;
type Desired = { key: string; owner: string; repo: string; applicationId: string; login: string; githubUserId: number; role: string };
type Logger = { warn: (message: string, fields?: Record<string, unknown>) => void; error: (message: string, fields?: Record<string, unknown>) => void };
/** Why someone who used to have access shouldn't any more. Deliberate ones are a staff decision about this intern. */
type OffReason = { reason: string; deliberate: boolean };

const errorText = (error: unknown) => String((error as Error)?.message || error).slice(0, 300);
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

/**
 * Keeps GitHub repository access in line with project teams. Each run compares
 * "active team members with a connected GitHub account" against the invites and
 * access this app has given, and fixes the difference: who has access, at which
 * role, and until when. Only access recorded in `github_grants` is ever changed
 * or removed, so people added by hand are never touched unless an admin adopts them.
 */
export function createGithubAccess({ collection, github, now = Date.now, logger = console }: {
  collection: (name: string) => Collection<InternshipRow>;
  github: GithubApp | null;
  now?: () => number;
  logger?: Logger;
}) {
  const applications = collection("applications"), projects = collection("projects"), interns = collection("interns");
  const grants = collection("github_grants"), states = collection("github_states"), notifications = collection("notifications"), audit = collection("staff_audit");
  /** Which GitHub accounts the dashboard uses, as chosen by an admin: { _id: lower-case login, enabled }. */
  const accountChoices = collection("github_accounts");
  const methods = new Set(["github.connectUrl", "github.connect", "github.disconnect", "github.resend", "github.resendMine", "github.repositories", "github.adopt", "github.accounts", "github.setAccount", "github.linkAccount", "github.unlinkAccount", "github.checkLink",
    "github.repository.get", "github.repository.create", "github.repository.update", "github.repository.setVisibility", "github.repository.setArchived", "github.repository.delete", "github.repository.addPerson", "github.repository.removePerson", "github.repository.setProtection"]);
  let repositoryCache: { at: number; items: unknown[]; accounts: unknown[] } | null = null;
  /** Repositories recently looked for in the other accounts and not found there: key → retry after. */
  const notMoved = new Map<string, number>();

  async function initialize() {
    await Promise.all([
      states.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      grants.createIndex({ applicationId: 1 }),
      applications.createIndex({ "githubAccount.id": 1 }, { unique: true, partialFilterExpression: { "githubAccount.id": { $exists: true } } }),
    ]);
  }

  function requireIntern(actor: Principal | null) {
    if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in to your intern portal to connect GitHub.");
    return actor.applicationId;
  }
  function requireGithub() {
    if (!github) throw new DomainError("SERVICE_UNAVAILABLE", "GitHub access isn't set up yet. Your mentor will add you to the repository.");
    return github;
  }

  /** Staff audit rows for what happens on GitHub. The sync signs its own rows as "GitHub sync". */
  async function record(action: string, repository: string, detail: Row, actor?: Principal | null) {
    await audit.insertOne({ _id: id("AUD"), action, actorId: actor?.id || "github", actorName: actor?.name || "GitHub sync", targetId: repository, detail, createdAt: new Date(now()) } as any);
  }
  function requireGithubForStaff() {
    if (!github) throw new DomainError("SERVICE_UNAVAILABLE", "GitHub isn't connected on this server yet.");
    return github;
  }

  /**
   * The GitHub accounts whose repositories the dashboard manages: the app owner and
   * GITHUB_COMPANY_ACCOUNTS unless an admin turned them off, plus every account an admin turned on.
   */
  async function enabledAccounts(app: GithubApp) {
    const [defaults, rows] = await Promise.all([app.defaultAccounts(), accountChoices.find({}).toArray()]);
    const choice = new Map(rows.map(row => [String(row._id), row.enabled === true]));
    const enabled = new Set<string>();
    for (const login of defaults) if (choice.get(login) !== false) enabled.add(login);
    for (const [login, on] of choice) if (on) enabled.add(login);
    return { enabled, defaults, choice };
  }

  /** Every account the app is installed on, plus accounts that are switched on but still need the app. */
  async function accountList(app: GithubApp) {
    const [{ enabled, defaults, choice }, installs, appOwner] = await Promise.all([enabledAccounts(app), app.installations(), app.owner()]);
    const fromEnv = new Set((app.config.companyAccounts || []).map(login => login.toLowerCase()));
    const describe = (key: string) => ({
      enabled: enabled.has(key),
      appOwner: key === appOwner,
      /** Why it's on unless an admin says otherwise. */
      byDefault: defaults.has(key) ? (key === appOwner ? "owner" : fromEnv.has(key) ? "env" : null) : null,
      chosen: choice.has(key) ? choice.get(key)! : null,
    });
    const rows: Row[] = installs.map(item => ({ login: item.login, key: item.key, type: item.type, installed: true, installationId: item.id, repositorySelection: item.repositorySelection, suspended: item.suspended, settingsUrl: item.settingsUrl, rolesSupported: item.type === "Organization", readsCode: item.readsCode === true, ...describe(item.key) }));
    for (const key of new Set([...enabled, ...defaults])) {
      if (!installs.some(item => item.key === key)) rows.push({ login: key, key, type: null, installed: false, installationId: null, repositorySelection: null, suspended: false, settingsUrl: null, rolesSupported: null, ...describe(key) });
    }
    const rank = (row: Row) => (row.enabled ? 0 : 2) + (row.installed ? 0 : 1);
    return rows.sort((a, b) => rank(a) - rank(b) || Number(b.appOwner) - Number(a.appOwner) || String(a.key).localeCompare(String(b.key)));
  }
  const installUrlOf = (app: GithubApp) => `https://github.com/apps/${app.config.slug}/installations/new`;

  const repositoryManager = github ? createRepositoryManager({
    collection, app: github, record, logger, now,
    enabledAccounts: async () => (await enabledAccounts(github)).enabled,
    changed: () => { github.resetCache(); repositoryCache = null; notMoved.clear(); },
  }) : null;

  /** What the sync records for one repository link: whether the dashboard manages it, and who owns it. */
  async function linkState(app: GithubApp, owner: string, repo: string): Promise<Row> {
    const { enabled } = await enabledAccounts(app);
    if (enabled.has(owner) && await app.installed(owner, repo)) {
      const details = await app.repository(owner, repo);
      return { installed: true, ownerType: details.ownerType };
    }
    const accountOff = !enabled.has(owner) && (await app.installations()).some(item => item.key === owner);
    return { installed: false, ...(accountOff ? { accountOff: true } : {}) };
  }

  /** Resolve exactly the same audience as the portal before acting on an invitation or grant. */
  async function repositoryLinks(projectId: string, actor: Principal | null, applicationId?: string) {
    const project = await projects.findOne({ _id: projectId }, { projection: { team: 1, teamIds: 1, links: 1, test: 1 } });
    const scope = await mentorScope(actor, interns);
    if (!project || (scope && !project.team?.some((id: string) => scope.includes(id)))) {
      throw new DomainError("NOT_FOUND", "Project unavailable.");
    }
    const test = project.test === true || !!await applications.findOne({ _id: { $in: project.team || [] }, test: true }, { projection: { _id: 1 } });
    if (applicationId !== undefined) {
      if (!applicationId || !project.team?.includes(applicationId) || (scope && !scope.includes(applicationId))) {
        throw new DomainError("NOT_FOUND", "This intern isn't on the project team.");
      }
      if (test || !await interns.findOne({ applicationId, status: "Active" }, { projection: { _id: 1 } })) {
        throw new DomainError("CONFLICT", "GitHub access requires an active internship on a live project.");
      }
    }
    const [resolved] = await resolveProjectAudiences([project], collection, undefined, scope);
    const today = civilToday(new Date(now()));
    const links: Row[] = (resolved.links || []).filter((link: Row) => link.kind === "repository"
      && (applicationId === undefined || effectiveAccess(link, applicationId, today).active));
    return { links, test };
  }

  function inviteKeys(links: Row[], applicationId: string) {
    return links.flatMap(link => {
      const repo = parseGithubRepo(link.url);
      return repo ? [grantKey(repo.owner, repo.repo, applicationId)] : [];
    });
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null) {
    if (method.startsWith("github.repository.")) { requireGithubForStaff(); return repositoryManager!.execute(method, p, actor); }
    if (method === "github.connectUrl") {
      const applicationId = requireIntern(actor), app = requireGithub();
      const state = randomBytes(24).toString("base64url");
      await states.insertOne({ _id: state, applicationId, expiresAt: new Date(now() + STATE_TTL_MS) });
      return { url: app.authorizeUrl(state) };
    }
    if (method === "github.connect") {
      const applicationId = requireIntern(actor), app = requireGithub();
      const state = typeof p.state === "string" ? p.state : "", code = typeof p.code === "string" ? p.code : "";
      if (!state || !code || code.length > 200) throw new DomainError("INVALID_REQUEST", "GitHub didn't send a sign-in code. Try connecting again.");
      const saved = await states.findOneAndDelete({ _id: state });
      if (!saved || saved.applicationId !== applicationId || saved.expiresAt.getTime() < now()) throw new DomainError("INVALID_REQUEST", "This GitHub sign-in expired. Try connecting again.");
      let user: { id: number; login: string };
      try { user = await app.verifyUser(code); }
      catch (error) { throw new DomainError("INVALID_REQUEST", error instanceof GithubError ? error.message : "GitHub sign-in failed. Try connecting again."); }
      const owner = await applications.findOne({ "githubAccount.id": user.id, _id: { $ne: applicationId } }, { projection: { _id: 1 } });
      if (owner) throw new DomainError("CONFLICT", "This GitHub account is already connected to another intern.");
      const current = await applications.findOne({ _id: applicationId }, { projection: { github: 1 } });
      const set: Row = { githubAccount: { id: user.id, login: user.login, connectedOn: new Date(now()).toISOString() } };
      if (!current?.github) set.github = `https://github.com/${user.login}`;
      await applications.updateOne({ _id: applicationId }, { $set: set });
      return { login: user.login, affectedApplications: [applicationId] };
    }
    if (method === "github.disconnect") {
      const applicationId = requireIntern(actor);
      await applications.updateOne({ _id: applicationId }, { $unset: { githubAccount: "" } });
      return { disconnected: true, affectedApplications: [applicationId] };
    }
    if (method === "github.repositories") {
      if (!can(actor, "projects.manage")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
      if (!github) throw new DomainError("SERVICE_UNAVAILABLE", "GitHub isn't connected on this server yet. Paste the repository link instead.");
      const app = github;
      // A short cache keeps the picker fast; "refresh" picks up a repository created a moment ago.
      if (p.refresh === true || !repositoryCache || now() - repositoryCache.at > 60_000) {
        if (p.refresh === true) app.resetCache();
        try {
          const { enabled } = await enabledAccounts(app);
          const items = await app.companyRepositories(enabled);
          const installs = await app.installations();
          const accounts = installs.filter(item => enabled.has(item.key) && !item.suspended).map(item => ({ login: item.login, key: item.key, type: item.type, repositorySelection: item.repositorySelection, settingsUrl: item.settingsUrl }));
          repositoryCache = { at: now(), items, accounts };
        } catch (error) {
          logger.warn("Listing GitHub repositories failed", { error: String(error) });
          throw new DomainError("SERVICE_UNAVAILABLE", "GitHub repositories couldn't be loaded. Try again, or paste the repository link instead.");
        }
      }
      return { repositories: repositoryCache.items, accounts: repositoryCache.accounts, installUrl: installUrlOf(app) };
    }
    if (method === "github.accounts") {
      if (!can(actor, "projects.manage")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
      const app = requireGithubForStaff();
      if (p.refresh === true) app.resetCache();
      try { return { accounts: await accountList(app), installUrl: installUrlOf(app), canChange: isAdmin(actor) }; }
      catch (error) {
        logger.warn("Listing GitHub accounts failed", { error: String(error) });
        throw new DomainError("SERVICE_UNAVAILABLE", "GitHub accounts couldn't be loaded. Try again in a minute.");
      }
    }
    if (method === "github.setAccount") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an internship admin can choose which GitHub accounts are used.");
      const app = requireGithubForStaff();
      const key = githubLogin(p.account).toLowerCase();
      if (!key) throw new DomainError("INVALID_REQUEST", "Choose a GitHub account.");
      if (typeof p.enabled !== "boolean") throw new DomainError("INVALID_REQUEST", "Choose whether to use this account.");
      await accountChoices.updateOne({ _id: key }, { $set: { enabled: p.enabled, updatedAt: new Date(now()), updatedBy: actor!.id, updatedByName: actor!.name || "" } }, { upsert: true });
      // The picker and the "moved?" lookups start again with the new set of accounts.
      repositoryCache = null;
      notMoved.clear();
      await record(p.enabled ? "github.accountEnabled" : "github.accountDisabled", key, { account: key }, actor);
      let accounts: Row[] | null = null;
      try { accounts = await accountList(app); } catch (error) { logger.warn("Listing GitHub accounts failed", { error: String(error) }); }
      return { account: key, enabled: p.enabled, accounts };
    }
    if (method === "github.linkAccount") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an internship admin can link an intern’s GitHub account.");
      const app = requireGithubForStaff();
      const applicationId = text(p.applicationId), login = githubLogin(p.login);
      if (!login) throw new DomainError("INVALID_REQUEST", "Enter the intern’s GitHub username, for example octocat.");
      const application = await applications.findOne({ _id: applicationId }, { projection: { githubAccount: 1, github: 1 } });
      if (!application) throw new DomainError("NOT_FOUND", "This intern wasn’t found.");
      let user: Awaited<ReturnType<GithubApp["lookupUser"]>>;
      try { user = await app.lookupUser(login); }
      catch (error) {
        logger.warn("Looking up a GitHub account failed", { login, error: String(error) });
        throw new DomainError("SERVICE_UNAVAILABLE", "GitHub couldn’t be reached. Try again in a minute.");
      }
      if (!user) throw new DomainError("NOT_FOUND", `There’s no GitHub account called @${login}. Check the spelling.`);
      if (user.type !== "User") throw new DomainError("INVALID_REQUEST", `@${user.login} is an organization. Link the intern’s own GitHub account.`);
      const taken = await applications.findOne({ "githubAccount.id": user.id, _id: { $ne: applicationId } }, { projection: { _id: 1 } });
      if (taken) throw new DomainError("CONFLICT", "This GitHub account is already connected to another intern.");
      // Interns see this record, so who linked it stays in the staff audit log, not here.
      const set: Row = { githubAccount: { id: user.id, login: user.login, connectedOn: new Date(now()).toISOString(), linkedByStaff: true } };
      if (!application.github) set.github = `https://github.com/${user.login}`;
      try { await applications.updateOne({ _id: applicationId }, { $set: set }); }
      catch (error: any) {
        if (error?.code === 11000) throw new DomainError("CONFLICT", "This GitHub account is already connected to another intern.");
        throw error;
      }
      await record("github.accountLinked", `@${user.login}`, { applicationId, login: user.login, previous: application.githubAccount?.login || null }, actor);
      return { login: user.login, name: user.name, avatarUrl: user.avatarUrl, url: user.url, affectedApplications: [applicationId] };
    }
    if (method === "github.checkLink") {
      // A repository link just added (or reopened before the sync got to it): find out now whether the
      // dashboard manages it, instead of showing manual tracking until the next sync.
      if (!can(actor, "projects.manage")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
      const app = requireGithubForStaff();
      const projectId = text(p.projectId), linkId = text(p.linkId);
      const { links, test } = await repositoryLinks(projectId, actor);
      const link = links.find(item => item.id === linkId);
      if (!link) throw new DomainError("NOT_FOUND", "This repository link was removed. Reopen the project to see the latest links.");
      if (test) return { link: { ...link, github: { installed: false } } };
      const repo = parseGithubRepo(link.url);
      if (!repo) return { link };
      let state: Row;
      try { state = await linkState(app, repo.owner, repo.repo); }
      catch (error) {
        logger.warn("Checking a repository link failed", { repo: `${repo.owner}/${repo.repo}`, error: String(error) });
        throw new DomainError("SERVICE_UNAVAILABLE", "GitHub couldn’t be checked right now. The sync tries again within two minutes.");
      }
      await projects.updateOne({ _id: projectId }, { $set: { "links.$[link].github": state } }, { arrayFilters: [{ "link.id": linkId, "link.url": link.url }] });
      return { link: { ...link, github: state } };
    }
    if (method === "github.unlinkAccount") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an internship admin can unlink an intern’s GitHub account.");
      const applicationId = text(p.applicationId);
      const application = await applications.findOne({ _id: applicationId }, { projection: { githubAccount: 1 } });
      if (!application) throw new DomainError("NOT_FOUND", "This intern wasn’t found.");
      if (!application.githubAccount?.login) throw new DomainError("CONFLICT", "This intern has no GitHub account linked.");
      await applications.updateOne({ _id: applicationId }, { $unset: { githubAccount: "" } });
      await record("github.accountUnlinked", `@${application.githubAccount.login}`, { applicationId, login: application.githubAccount.login }, actor);
      return { unlinked: true, affectedApplications: [applicationId] };
    }
    if (method === "github.resend") {
      if (!can(actor, "projects.manage")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
      requireGithub();
      const applicationId = typeof p.applicationId === "string" ? p.applicationId : "", projectId = typeof p.projectId === "string" ? p.projectId : "";
      const { links } = await repositoryLinks(projectId, actor, applicationId);
      const keys = inviteKeys(links.filter(link => p.linkId === undefined || link.id === p.linkId), applicationId);
      // Clearing invitedAt makes the next run send a fresh invite.
      const result = await grants.updateMany({ _id: { $in: keys }, status: { $in: ["invited", "error"] } }, { $set: { invitedAt: new Date(0) } });
      // Someone removed on GitHub by hand is invited again only when staff ask for it.
      const removed = await grants.updateMany({ _id: { $in: keys }, status: "granted", actualRole: "none" }, { $set: { status: "error", invitedAt: new Date(0) }, $unset: { actualRole: "" } });
      if (!result.modifiedCount && !removed.modifiedCount) throw new DomainError("CONFLICT", "There is no open invite to resend.");
      return { resent: result.modifiedCount + removed.modifiedCount };
    }
    if (method === "github.resendMine") {
      // The intern's own, through the portal assistant: only an invite that is still open or failed,
      // on a project they're on, at most once an hour. Re-adding someone removed by hand stays with staff.
      const applicationId = requireIntern(actor);
      requireGithub();
      const projectId = typeof p.projectId === "string" ? p.projectId : "";
      const { links } = await repositoryLinks(projectId, actor, applicationId);
      const application = await applications.findOne({ _id: applicationId }, { projection: { githubAccount: 1 } });
      if (!application?.githubAccount?.login) throw new DomainError("CONFLICT", "Connect your GitHub account on the project page first; the invite goes to that account.");
      const keys = inviteKeys(links, applicationId);
      if (!keys.length) throw new DomainError("CONFLICT", "This project has no GitHub repository.");
      const open = await grants.find({ _id: { $in: keys }, status: { $in: ["invited", "error"] } }).toArray();
      if (!open.length) throw new DomainError("CONFLICT", "There's no open invite to send again. If you lost access, message the team.");
      const due = open.filter((row: Row) => row.status === "error" || !row.invitedAt || new Date(row.invitedAt).getTime() < now() - 60 * 60_000);
      if (!due.length) throw new DomainError("CONFLICT", "An invite was sent less than an hour ago. Check your GitHub email or github.com/notifications.");
      // Clearing invitedAt makes the next GitHub run (within two minutes) send a fresh invite.
      await grants.updateMany({ _id: { $in: due.map((row: Row) => row._id) }, status: { $in: ["invited", "error"] } }, { $set: { invitedAt: new Date(0) } });
      return { resent: due.length, login: application.githubAccount.login, affectedApplications: [applicationId] };
    }
    if (method === "github.adopt") {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an internship admin can manage access that was added by hand on GitHub.");
      requireGithub();
      const applicationId = text(p.applicationId), projectId = text(p.projectId), linkId = text(p.linkId);
      const { links } = await repositoryLinks(projectId, actor, applicationId);
      const link = links.find(item => item.id === linkId);
      const repo = link ? parseGithubRepo(link.url) : null;
      if (!repo) throw new DomainError("NOT_FOUND", "This repository link was removed. Reopen the project to see the latest links.");
      const key = grantKey(repo.owner, repo.repo, applicationId);
      const row = await grants.findOne({ _id: key });
      if (row?.status !== "preexisting") throw new DomainError("CONFLICT", "Only access that was added by hand on GitHub can be taken over.");
      await grants.updateOne({ _id: key, status: "preexisting" }, { $set: { status: "granted", role: row.role || DEFAULT_ROLE, grantedAt: new Date(now()), adoptedAt: new Date(now()), adoptedBy: actor!.id, updatedAt: new Date(now()) }, $unset: { checkedAt: "" } });
      await record("github.adopted", `${repo.owner}/${repo.repo}`, { applicationId, projectId, linkId, role: row.role || null }, actor);
      return { adopted: true, affectedApplications: [applicationId] };
    }
    throw new DomainError("INVALID_REQUEST", "Unknown GitHub action.");
  }

  /** One reconciliation pass. Safe to run on several servers under a job lease. */
  async function reconcile() {
    if (!github) return { skipped: true };
    const app = github;
    app.resetCache();
    const today = civilToday(new Date(now()));
    const stats = { invited: 0, granted: 0, revoked: 0, roleChanged: 0, roleRestored: 0, moved: 0, errors: 0 };
    const notices: Row[] = [];
    const notify = (applicationId: string, title: string, body: string) => notices.push({ _id: `NTF-${randomBytes(9).toString("hex")}`, recipientRole: "intern", applicationId, title, body, href: "/intern/portal/projects", createdOn: new Date(now()).toISOString() });

    // Repositories in accounts the dashboard doesn't use are treated like ones without the app:
    // nothing is invited, changed or removed there, and their records wait until the account is back.
    const { enabled } = await enabledAccounts(app);
    const installed = new Map<string, boolean>();
    async function isInstalled(owner: string, repo: string) {
      const key = `${owner}/${repo}`;
      if (!installed.has(key)) installed.set(key, enabled.has(owner) && await app.installed(owner, repo).catch(error => { logger.warn("GitHub installation check failed", { repo: key, error: String(error) }); return false; }));
      return installed.get(key)!;
    }
    let installs: Promise<GithubInstallation[]> | null = null;
    const installations = () => installs ??= app.installations().catch(error => { logger.warn("Listing GitHub App installations failed", { error: String(error) }); return [] as GithubInstallation[]; });
    /** The app is installed on this account but an admin turned the account off. */
    const accountOff = async (owner: string) => !enabled.has(owner) && (await installations()).some(item => item.key === owner);
    /** For a repository the app can't see: has it moved into another account the dashboard uses? */
    async function movedElsewhere(owner: string, repo: string) {
      const key = `${owner}/${repo}`;
      if ((notMoved.get(key) || 0) > now()) return null;
      const candidates = (await installations()).filter(item => !item.suspended && enabled.has(item.key) && item.key !== owner);
      const found = candidates.length ? await app.findMoved(owner, repo, candidates).catch(error => { logger.warn("Looking for a moved GitHub repository failed", { repo: key, error: String(error) }); return null; }) : null;
      if (!found) notMoved.set(key, now() + MOVE_CHECK_MS);
      return found;
    }

    // Read intent before the rosters. A team change committed during this pass must
    // not have its new marker cleared by an older view of the project.
    const [marked, testApplications] = await Promise.all([
      grants.find({ "teamRevocation.token": { $exists: true } }, { projection: { teamRevocation: 1 } }).toArray(),
      applications.find({ test: true }, { projection: { _id: 1 } }).toArray(),
    ]);
    const marks = new Set(marked.map(row => row.teamRevocation.token));
    const testIds = new Set(testApplications.map(row => row._id));
    const rows = await projects.find({ "links.kind": "repository", test: { $ne: true } }, { projection: { team: 1, teamIds: 1, links: 1, name: 1 } }).toArray();
    const projectRows = await resolveProjectAudiences(rows.filter(project => !project.team?.some((id: string) => testIds.has(id))), collection);
    const ownerTypes = await followMoves(projectRows, isInstalled, installed, stats, movedElsewhere, enabled);

    const memberIds = [...new Set(projectRows.flatMap(project => project.team || []))];
    const [activeRows, accountRows, allGrants] = await Promise.all([
      interns.find({ applicationId: { $in: memberIds }, status: { $in: ["Active", "Paused"] } }, { projection: { applicationId: 1, status: 1 } }).toArray(),
      applications.find({ _id: { $in: memberIds }, githubAccount: { $exists: true } }, { projection: { githubAccount: 1 } }).toArray(),
      grants.find({}).toArray(),
    ]);
    const grantRows = allGrants.filter(row => !testIds.has(row.applicationId));
    const active = new Set(activeRows.filter(row => row.status === "Active").map(row => row.applicationId));
    // A paused internship (work standards) loses repository access until it resumes.
    const paused = new Set(activeRows.filter(row => row.status === "Paused").map(row => row.applicationId));
    const accounts = new Map(accountRows.map(row => [row._id, row.githubAccount]));
    const desired = new Map<string, Desired>();
    const off = new Map<string, OffReason>();
    const noteOff = (key: string, reason: string, deliberate = false) => {
      const previous = off.get(key);
      if (!previous || (deliberate && !previous.deliberate)) off.set(key, { reason, deliberate });
    };
    for (const project of projectRows) for (const link of project.links || []) {
      const repo = link.kind === "repository" ? parseGithubRepo(link.url) : null;
      if (!repo) continue;
      // GitHub only honours roles on organization repositories; everyone else gets Write.
      const rolesWork = ownerTypes.get(`${repo.owner}/${repo.repo}`) === "Organization";
      for (const applicationId of project.team || []) {
        const key = grantKey(repo.owner, repo.repo, applicationId);
        const access = effectiveAccess(link, applicationId, today), account = accounts.get(applicationId);
        if (paused.has(applicationId)) { noteOff(key, "internshipPaused", true); continue; }
        if (!access.forIntern) { noteOff(key, "notSelected"); continue; }
        if (!active.has(applicationId)) { noteOff(key, "internshipEnded"); continue; }
        if (!account?.login) { noteOff(key, "githubDisconnected"); continue; }
        if (access.paused) { noteOff(key, "paused", true); continue; }
        if (access.ended) { noteOff(key, "ended", true); continue; }
        const role = rolesWork ? access.role : DEFAULT_ROLE;
        // Two links to one repository: the higher role wins.
        const existing = desired.get(key);
        if (!existing || roleRank(role) > roleRank(existing.role)) desired.set(key, { key, ...repo, applicationId, login: account.login, githubUserId: account.id, role });
      }
    }

    const byKey = new Map(grantRows.map(row => [row._id, row]));

    // A transfer, restore, direct grant or a second project can still entitle
    // this person to the same repository. Do not let that intent linger.
    const concurrent = new Set<string>();
    const retained = new Map<string, string[]>();
    for (const row of grantRows) {
      const token = row.teamRevocation?.token;
      if (!token) continue;
      if (!marks.has(token)) { concurrent.add(row._id); continue; }
      if (!desired.has(row._id)) { noteOff(row._id, "teamAccessRemoved", true); continue; }
      const ids = retained.get(token) || [];
      ids.push(row._id);
      retained.set(token, ids);
    }
    for (const [token, ids] of retained) {
      await grants.updateMany({ _id: { $in: ids }, "teamRevocation.token": token }, { $unset: { teamRevocation: "" } });
    }

    // Remove what is no longer wanted, or what belongs to an old GitHub account.
    const stale = grantRows.filter(row => {
      const want = desired.get(row._id);
      return !concurrent.has(row._id) && (!want || want.githubUserId !== row.githubUserId);
    });
    const deliberate = (row: Row) => !desired.has(row._id) && off.get(row._id)?.deliberate === true;
    // Pausing or ending a whole cohort is a staff decision, so only unexplained removals count toward the safety limit.
    const unexplained = stale.filter(row => row.status !== "preexisting" && !deliberate(row));
    const capped = unexplained.length > MAX_REVOCATIONS_PER_RUN;
    if (capped) logger.error("GitHub access: too many removals in one run; skipped them", { count: unexplained.length });
    for (const row of stale) {
      if (capped && !deliberate(row)) continue;
      try {
        if (row.status !== "preexisting") {
          // Without the app on the repository we can't remove access; keep the record and retry later.
          if (!await isInstalled(row.owner, row.repo)) continue;
          if (row.status === "granted") await app.removeCollaborator(row.owner, row.repo, row.login);
          else if (row.status === "invited" || (row.status === "error" && row.invitationId)) {
            if (row.invitationId) await app.cancelInvite(row.owner, row.repo, row.invitationId);
            // They may have accepted between the last sync and removal from the team.
            if (await app.isCollaborator(row.owner, row.repo, row.login)) await app.removeCollaborator(row.owner, row.repo, row.login);
          }
          stats.revoked++;
          if (row.status === "invited" || row.status === "granted") {
            const reason = desired.has(row._id) ? "githubAccountChanged" : off.get(row._id)?.reason || "leftProject";
            await record("github.revoked", `${row.owner}/${row.repo}`, { applicationId: row.applicationId, login: row.login, role: row.role || DEFAULT_ROLE, reason });
            if (reason === "paused") notify(row.applicationId, "Repository access paused", `Your access to ${row.owner}/${row.repo} is paused. Ask your mentor if you need it back.`);
            if (reason === "ended") notify(row.applicationId, "Repository access ended", `Your access to ${row.owner}/${row.repo} has ended.`);
            if (reason === "internshipPaused") notify(row.applicationId, "Repository access paused", `Your access to ${row.owner}/${row.repo} is paused while your internship is paused. It comes back when your internship resumes.`);
          }
        }
        await grants.deleteOne({ _id: row._id });
        byKey.delete(row._id);
      } catch (error) {
        stats.errors++;
        await grants.updateOne({ _id: row._id }, { $set: { lastError: errorText(error), updatedAt: new Date(now()) } });
      }
    }

    const newlyGranted: Desired[] = [];
    for (const want of desired.values()) {
      if (concurrent.has(want.key)) continue;
      const row = byKey.get(want.key);
      if (row && row.githubUserId !== want.githubUserId) continue; // Old account still being removed.
      if (row?.status === "preexisting") continue; // Added by hand: never changed unless an admin adopts it.
      if (!await isInstalled(want.owner, want.repo)) continue;
      const repository = `${want.owner}/${want.repo}`;
      if (row?.status === "granted") {
        try { await keepRole(row, want); }
        catch (error) {
          stats.errors++;
          await grants.updateOne({ _id: want.key }, { $set: { roleError: errorText(error), updatedAt: new Date(now()) } });
        }
        continue;
      }
      const base = { owner: want.owner, repo: want.repo, applicationId: want.applicationId, login: want.login, githubUserId: want.githubUserId, updatedAt: new Date(now()) };
      try {
        const member = await app.isCollaborator(want.owner, want.repo, want.login);
        if (member) {
          // Already a collaborator: if we never invited them, they were added by hand and stay untouched later.
          if (row) {
            await grants.updateOne({ _id: want.key }, { $set: { ...base, status: "granted", role: row.role || DEFAULT_ROLE, grantedAt: new Date(now()) }, $unset: { lastError: "" } }, { upsert: true });
            stats.granted++; newlyGranted.push({ ...want, role: row.role || DEFAULT_ROLE });
            await record("github.granted", repository, { applicationId: want.applicationId, login: want.login, role: row.role || DEFAULT_ROLE });
          } else {
            const observed = await app.collaboratorRole(want.owner, want.repo, want.login).catch(() => null);
            await grants.updateOne({ _id: want.key }, { $set: { ...base, status: "preexisting", ...(observed ? { role: observed } : {}), grantedAt: new Date(now()) }, $unset: { lastError: "" } }, { upsert: true });
          }
          continue;
        }
        const expired = !row || row.status === "error" || now() - new Date(row.invitedAt || 0).getTime() > INVITE_TTL_MS;
        if (!expired) {
          // An invite is still open: keep its role in line with the dashboard.
          const current = row?.role || DEFAULT_ROLE;
          if (row?.status === "invited" && row.invitationId && current !== want.role) {
            await app.updateInvite(want.owner, want.repo, row.invitationId, want.role);
            await grants.updateOne({ _id: want.key }, { $set: { role: want.role, updatedAt: new Date(now()) }, $unset: { lastError: "" } });
            stats.roleChanged++;
            await record("github.roleChanged", repository, { applicationId: want.applicationId, login: want.login, from: current, to: want.role, pending: true });
          }
          continue;
        }
        const invitationId = await app.invite(want.owner, want.repo, want.login, want.role);
        await grants.updateOne({ _id: want.key }, invitationId === null
          ? { $set: { ...base, status: "granted", role: want.role, grantedAt: new Date(now()), checkedAt: new Date(now()) }, $unset: { lastError: "", actualRole: "" } }
          : { $set: { ...base, status: "invited", role: want.role, invitationId, invitedAt: new Date(now()) }, $unset: { lastError: "", actualRole: "" } }, { upsert: true });
        if (invitationId === null) { stats.granted++; newlyGranted.push(want); } else stats.invited++;
        await record(invitationId === null ? "github.granted" : "github.invited", repository, { applicationId: want.applicationId, login: want.login, role: want.role });
      } catch (error) {
        stats.errors++;
        await grants.updateOne({ _id: want.key }, { $set: { ...base, status: "error", lastError: errorText(error) } }, { upsert: true });
      }
    }

    /**
     * Someone who has access: apply a new role, and now and then read the role back
     * from GitHub in case it was changed there by hand.
     */
    async function keepRole(row: Row, want: Desired) {
      const repository = `${want.owner}/${want.repo}`, current = row.role || DEFAULT_ROLE;
      const set: Row = { updatedAt: new Date(now()) }, unset: Row = { roleError: "" };
      const save = () => grants.updateOne({ _id: want.key }, { $set: set, $unset: unset });
      if (current !== want.role) {
        const invitationId = await app.invite(want.owner, want.repo, want.login, want.role);
        if (invitationId !== null) {
          // They had left the repository on GitHub, so this is a fresh invite.
          Object.assign(set, { status: "invited", invitationId, invitedAt: new Date(now()), role: want.role });
          unset.actualRole = "";
          await save();
          stats.invited++;
          await record("github.invited", repository, { applicationId: want.applicationId, login: want.login, role: want.role });
          return;
        }
        const actual = await app.collaboratorRole(want.owner, want.repo, want.login);
        Object.assign(set, { role: want.role, checkedAt: new Date(now()) });
        if (actual && actual !== want.role) set.actualRole = actual; else unset.actualRole = "";
        await save();
        stats.roleChanged++;
        await record("github.roleChanged", repository, { applicationId: want.applicationId, login: want.login, from: current, to: want.role });
        notify(want.applicationId, "Repository access changed", `Your access to ${repository} is now ${roleOf(want.role).label}.`);
        return;
      }
      if (row.checkedAt && now() - new Date(row.checkedAt).getTime() < ROLE_CHECK_MS) return;
      const actual = await app.collaboratorRole(want.owner, want.repo, want.login);
      set.checkedAt = new Date(now());
      if (actual === null) {
        // Removed on GitHub by hand. Reported, not undone: "Resend invite" brings them back.
        set.actualRole = "none";
      } else if (actual === want.role) {
        unset.actualRole = "";
      } else if (!row.enforcedAt || now() - new Date(row.enforcedAt).getTime() > ROLE_ENFORCE_MS) {
        await app.invite(want.owner, want.repo, want.login, want.role);
        const after = await app.collaboratorRole(want.owner, want.repo, want.login);
        set.enforcedAt = new Date(now());
        // Still different (for example an organization member's base role): show it instead of retrying.
        if (after && after !== want.role) set.actualRole = after; else unset.actualRole = "";
        stats.roleRestored++;
        await record("github.roleRestored", repository, { applicationId: want.applicationId, login: want.login, from: actual, to: want.role });
      } else {
        set.actualRole = actual;
      }
      await save();
    }

    await syncProjects(projectRows, desired, accounts, isInstalled, ownerTypes, accountOff, today);
    for (const want of newlyGranted) notify(want.applicationId, "Repository access granted", `You now have ${roleOf(want.role).label} access to ${want.owner}/${want.repo} on GitHub.`);
    if (notices.length) await notifications.insertMany(notices as any);
    if (stats.errors) logger.warn("GitHub access run finished with errors", stats);
    return stats;
  }

  /**
   * Learns whether an organization owns each repository, and follows repositories that
   * were transferred or renamed: their links get the new address and their grants move
   * with them, so interns stay managed instead of looking like people added by hand.
   */
  async function followMoves(projectRows: Row[], isInstalled: (owner: string, repo: string) => Promise<boolean>, installed: Map<string, boolean>, stats: { moved: number }, movedElsewhere: (owner: string, repo: string) => Promise<{ fullName: string; ownerType: string } | null>, enabled: Set<string>) {
    const ownerTypes = new Map<string, string>();
    const repositories = new Map<string, { owner: string; repo: string }>();
    for (const project of projectRows) for (const link of project.links || []) {
      const repo = link.kind === "repository" ? parseGithubRepo(link.url) : null;
      if (repo) repositories.set(`${repo.owner}/${repo.repo}`, repo);
    }
    for (const [key, { owner, repo }] of repositories) {
      let details: { fullName: string; ownerType: string } | null;
      if (await isInstalled(owner, repo)) {
        try { details = await github!.repository(owner, repo); }
        catch (error) { logger.warn("Reading a GitHub repository failed", { repo: key, error: String(error) }); continue; }
      } else {
        // Moved to an account with its own installation (a personal repository transferred to the organization).
        details = await movedElsewhere(owner, repo);
        if (!details) continue;
      }
      const moved = parseGithubRepo(`https://github.com/${details.fullName}`);
      if (!moved) continue;
      const next = `${moved.owner}/${moved.repo}`;
      ownerTypes.set(next, details.ownerType);
      if (next === key) continue;
      installed.set(next, enabled.has(moved.owner) && await github!.installed(moved.owner, moved.repo).catch(() => false));
      stats.moved++;
      for (const project of projectRows) {
        const set: Row = {}, arrayFilters: Row[] = [];
        for (const [index, link] of (project.links || []).entries()) {
          const repoOfLink = link.kind === "repository" ? parseGithubRepo(link.url) : null;
          if (!repoOfLink || `${repoOfLink.owner}/${repoOfLink.repo}` !== key || typeof link.id !== "string") continue;
          const url = new URL(link.url);
          const rest = url.pathname.split("/").filter(Boolean).slice(2);
          url.pathname = `/${[details.fullName, ...rest].join("/")}`;
          link.url = url.href;
          set[`links.$[m${index}].url`] = url.href;
          arrayFilters.push({ [`m${index}.id`]: link.id });
        }
        if (arrayFilters.length) await projects.updateOne({ _id: project._id }, { $set: set }, { arrayFilters });
      }
      for (const row of await grants.find({ owner, repo }).toArray()) {
        const nextKey = grantKey(moved.owner, moved.repo, row.applicationId);
        if (!await grants.findOne({ _id: nextKey })) await grants.insertOne({ ...row, _id: nextKey, owner: moved.owner, repo: moved.repo } as any);
        await grants.deleteOne({ _id: row._id });
      }
      await record("github.repositoryMoved", next, { from: key, to: next });
    }
    return ownerTypes;
  }

  /** Mirrors GitHub state into each repository link so the portal and dashboard show it. Writes only on change. */
  async function syncProjects(projectRows: Row[], desired: Map<string, Desired>, accounts: Map<string, Row>, isInstalled: (owner: string, repo: string) => Promise<boolean>, ownerTypes: Map<string, string>, accountOff: (owner: string) => Promise<boolean>, today: string) {
    const latest = new Map((await grants.find({}).toArray()).map(row => [row._id, row]));
    for (const project of projectRows) {
      // Links are addressed by id, not position, so a link edited meanwhile is never confused with another.
      const set: Row = {}, unset: Row = {}, arrayFilters: Row[] = [];
      for (const [index, link] of (project.links || []).entries()) {
        const target = `links.$[l${index}]`;
        if (typeof link.id !== "string") continue;
        const repo = link.kind === "repository" ? parseGithubRepo(link.url) : null;
        if (!repo) continue;
        const appInstalled = await isInstalled(repo.owner, repo.repo);
        const ownerType = appInstalled ? ownerTypes.get(`${repo.owner}/${repo.repo}`) ?? link.github?.ownerType : undefined;
        const off = !appInstalled && await accountOff(repo.owner);
        const before = Object.keys(set).length + Object.keys(unset).length;
        if (link.github?.installed !== appInstalled || (link.github?.ownerType ?? null) !== (ownerType ?? null) || Boolean(link.github?.accountOff) !== off) set[`${target}.github`] = { installed: appInstalled, ...(ownerType ? { ownerType } : {}), ...(off ? { accountOff: true } : {}) };
        for (const applicationId of project.team || []) {
          const key = grantKey(repo.owner, repo.repo, applicationId), grant = latest.get(key), account = accounts.get(applicationId);
          const previous = link.access?.[applicationId];
          // A grant for this repo on a different project cannot populate an
          // unrelated, suspended or staff-only link on this project.
          const access = effectiveAccess(link, applicationId, today);
          if (!access.forIntern) {
            if (previous?.source === "github") unset[`${target}.access.${applicationId}`] = "";
            continue;
          }
          let next: Row | null = null;
          if (access.active && desired.has(key) && grant) {
            const status = grant.status === "preexisting" ? "granted" : grant.status === "error" ? "pending" : grant.status;
            next = {
              status, source: "github", login: grant.login,
              ...(grant.role ? { role: grant.role } : {}),
              ...(grant.actualRole ? { actualRole: grant.actualRole } : {}),
              ...(grant.status === "preexisting" ? { handAdded: true } : {}),
              ...(grant.lastError ? { error: grant.lastError } : {}),
              ...(grant.roleError ? { roleError: grant.roleError } : {}),
            };
          } else if (previous?.source === "github" || (previous && appInstalled)) {
            // Not invited by the sync (disconnected, paused, removed, or never invited). On a repository the
            // dashboard manages, the status comes from GitHub, so a note made by hand is replaced; elsewhere
            // manual tracking takes over from "pending".
            next = appInstalled
              ? { status: "pending", source: "github", ...(account?.login ? { login: account.login } : {}) }
              : { status: "pending", ...(account?.login ? { source: "github", login: account.login } : {}) };
          }
          if (!next) continue;
          const same = previous && ["status", "source", "login", "role", "actualRole", "handAdded", "error", "roleError"].every(field => (previous[field] ?? null) === (next![field] ?? null));
          if (!same) set[`${target}.access.${applicationId}`] = { ...next, updatedOn: new Date(now()).toISOString(), updatedBy: "github" };
        }
        if (Object.keys(set).length + Object.keys(unset).length > before) arrayFilters.push({
          [`l${index}.id`]: link.id, [`l${index}.url`]: link.url,
          [`l${index}.audienceVersion`]: link.audienceVersion ?? { $exists: false },
        });
      }
      if (arrayFilters.length) await projects.updateOne({ _id: project._id }, {
        ...(Object.keys(set).length ? { $set: set } : {}),
        ...(Object.keys(unset).length ? { $unset: unset } : {}),
      }, { arrayFilters });
    }
  }

  return { initialize, supports: (method: string) => methods.has(method), execute, reconcile, enabled: Boolean(github), installUrl: github ? `https://github.com/apps/${github.config.slug}/installations/new` : null };
}
