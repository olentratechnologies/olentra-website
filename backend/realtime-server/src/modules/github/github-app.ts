import { createPrivateKey, createSign } from "node:crypto";
import { DEFAULT_ROLE, invitationPermission, roleFromGithub } from "./repository-roles.mjs";

/**
 * Minimal GitHub App client. The app only needs the repository "Administration"
 * permission (to create and manage repositories and their collaborators); it never reads code.
 */
export type GithubConfig = {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
  /** Where GitHub sends interns back after "Connect GitHub". */
  callbackUrl: string;
  /** Other accounts whose repositories count as the company's, such as an organization the repositories are moving to. */
  companyAccounts?: string[];
};

export type GithubFetch = (url: string, init?: RequestInit) => Promise<Response>;

export function readGithubConfig(env: NodeJS.ProcessEnv = process.env): GithubConfig | null {
  const appId = env.GITHUB_APP_ID?.trim(), slug = env.GITHUB_APP_SLUG?.trim(), clientId = env.GITHUB_APP_CLIENT_ID?.trim(), clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim();
  // Hosting dashboards often store multi-line keys with literal "\n".
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
  if (!appId || !slug || !clientId || !clientSecret || !privateKey) return null;
  const site = (env.INTERNSHIP_SITE_ORIGIN || env.INTERN_SITE_ORIGIN || env.SITE_ORIGIN || "http://localhost:3000").replace(/\/$/, "");
  const companyAccounts = (env.GITHUB_COMPANY_ACCOUNTS || "").split(",").map(login => login.trim().toLowerCase()).filter(login => /^[a-z0-9-]{1,39}$/.test(login));
  return { appId, slug, clientId, clientSecret, privateKey, callbackUrl: `${site}/intern/portal/github/callback`, companyAccounts };
}

/** `https://github.com/owner/repo` (with optional .git or sub-path) → lower-case owner and repo. */
export function parseGithubRepo(url: unknown): { owner: string; repo: string } | null {
  if (typeof url !== "string") return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== "https:" || !/^(www\.)?github\.com$/i.test(parsed.hostname)) return null;
  const [owner, rawRepo] = parsed.pathname.split("/").filter(Boolean);
  const repo = rawRepo?.replace(/\.git$/i, "");
  if (!owner || !repo || !/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
  return { owner: owner.toLowerCase(), repo: repo.toLowerCase() };
}

export class GithubError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "GithubError"; }
}

const API = "https://api.github.com";
const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export function createGithubApp(config: GithubConfig, fetcher: GithubFetch = fetch, now: () => number = Date.now) {
  const key = createPrivateKey(config.privateKey);
  const installations = new Map<string, number | null>();
  const tokens = new Map<number, { token: string; expiresAt: number }>();

  function appJwt() {
    const issued = Math.floor(now() / 1000) - 60;
    const unsigned = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify({ iat: issued, exp: issued + 540, iss: config.appId }))}`;
    return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(key).toString("base64url")}`;
  }

  async function call(path: string, token: string, init: RequestInit = {}) {
    const response = await fetcher(`${API}${path}`, {
      ...init,
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "olentra-intern-access", Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
    return response;
  }
  async function failure(response: Response, action: string): Promise<never> {
    const body = await response.json().catch(() => ({})) as { message?: string; errors?: { message?: string }[] };
    // "Repository creation failed." alone says nothing; the reason is in the list.
    const reasons = Array.isArray(body.errors) ? body.errors.map(item => item?.message).filter(item => typeof item === "string").join(" ") : "";
    throw new GithubError(`${action} failed (${response.status}${body.message ? `: ${body.message}` : ""}${reasons ? ` ${reasons}` : ""})`, response.status);
  }

  /** The installation that covers this repository, or null when the app isn't installed there. */
  async function installation(owner: string, repo: string) {
    const cacheKey = `${owner}/${repo}`;
    if (installations.has(cacheKey)) return installations.get(cacheKey)!;
    const response = await call(`/repos/${owner}/${repo}/installation`, appJwt());
    if (response.status === 404) { installations.set(cacheKey, null); return null; }
    if (!response.ok) await failure(response, "Finding the GitHub App installation");
    const id = Number(((await response.json()) as { id?: number }).id);
    installations.set(cacheKey, id);
    return id;
  }
  async function installationToken(id: number) {
    const cached = tokens.get(id);
    if (cached && cached.expiresAt - now() > 5 * 60_000) return cached.token;
    const response = await call(`/app/installations/${id}/access_tokens`, appJwt(), { method: "POST" });
    if (!response.ok) await failure(response, "Getting a GitHub installation token");
    const body = await response.json() as { token: string; expires_at: string };
    tokens.set(id, { token: body.token, expiresAt: Date.parse(body.expires_at) || now() + 50 * 60_000 });
    return body.token;
  }
  async function repoToken(owner: string, repo: string) {
    const id = await installation(owner, repo);
    if (!id) throw new GithubError("The GitHub App isn't installed on this repository.", 404);
    return installationToken(id);
  }

  let ownerLogin: string | null = null;
  /** The account that owns this app (the company). Other accounts may install a public app; they are ignored. */
  async function owner() {
    if (ownerLogin) return ownerLogin;
    const response = await call("/app", appJwt());
    if (!response.ok) await failure(response, "Reading the GitHub App");
    ownerLogin = String(((await response.json()) as { owner?: { login?: string } }).owner?.login || "").toLowerCase();
    if (!ownerLogin) throw new GithubError("GitHub didn't return the app owner.", 502);
    return ownerLogin;
  }
  /** The accounts used when the dashboard hasn't chosen any: the app owner plus GITHUB_COMPANY_ACCOUNTS. */
  async function defaultAccounts() {
    return new Set([await owner(), ...(config.companyAccounts || [])]);
  }
  const repositories = new Map<string, { fullName: string; ownerType: string }>();

  let installationList: { at: number; items: GithubInstallation[] } | null = null;
  /** Every account the app is installed on (a user or an organization), cached for a minute. */
  async function listInstallations(maxPages = 10) {
    if (installationList && now() - installationList.at < 60_000) return installationList.items;
    const items: GithubInstallation[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const response = await call(`/app/installations?per_page=100&page=${page}`, appJwt());
      if (!response.ok) await failure(response, "Listing GitHub App installations");
      const list = await response.json() as any[];
      for (const item of list) {
        const login = String(item.account?.login || "");
        if (!item.id || !login) continue;
        const type = item.account?.type === "Organization" || item.target_type === "Organization" ? "Organization" : "User";
        items.push({
          id: Number(item.id),
          login,
          key: login.toLowerCase(),
          type,
          repositorySelection: item.repository_selection === "selected" ? "selected" : "all",
          suspended: Boolean(item.suspended_at),
          readsCode: item.permissions?.contents === "read" || item.permissions?.contents === "write",
          settingsUrl: type === "Organization" ? `https://github.com/organizations/${login}/settings/installations/${item.id}` : `https://github.com/settings/installations/${item.id}`,
        });
      }
      if (list.length < 100) break;
    }
    installationList = { at: now(), items };
    return items;
  }

  const patience = () => AbortSignal.timeout(20_000);
  const detailsOf = (body: any): GithubRepositoryDetails => ({
    id: Number(body.id), fullName: String(body.full_name), name: String(body.name), url: String(body.html_url), description: typeof body.description === "string" ? body.description : "", homepage: typeof body.homepage === "string" ? body.homepage : "",
    private: body.private !== false, archived: body.archived === true, template: body.is_template === true, issues: body.has_issues === true, wiki: body.has_wiki === true, defaultBranch: String(body.default_branch || ""), ownerType: body.owner?.type === "Organization" ? "Organization" : "User",
    createdAt: body.created_at || null, updatedAt: body.pushed_at || body.updated_at || null,
  });

  return {
    config,
    owner,
    // ---- Repositories themselves (repositories.ts) ----
    /** Always private. GitHub lets an app create repositories in an organization only, never in a personal account. */
    async createRepository(account: string, input: { name: string; description: string; readme: boolean }) {
      const place = (await listInstallations()).find(item => item.key === account.toLowerCase() && !item.suspended);
      if (!place) throw new GithubError(`The portal's GitHub app isn't installed on ${account}.`, 409);
      if (place.type !== "Organization") throw new GithubError(`${place.login} is a personal account. GitHub lets the portal create repositories in an organization only.`, 409);
      const response = await call(`/orgs/${place.login}/repos`, await installationToken(place.id), { method: "POST", signal: patience(), body: JSON.stringify({ name: input.name, description: input.description, private: true, auto_init: input.readme }) });
      if (!response.ok) return failure(response, "Creating the repository");
      return detailsOf(await response.json());
    },
    /** A new private repository with a copy of a template's files (its main branch, without its history). */
    async createFromTemplate(account: string, template: { owner: string; repo: string }, input: { name: string; description: string }) {
      const place = (await listInstallations()).find(item => item.key === account.toLowerCase() && !item.suspended);
      if (!place) throw new GithubError(`The portal's GitHub app isn't installed on ${account}.`, 409);
      const response = await call(`/repos/${template.owner}/${template.repo}/generate`, await installationToken(place.id), { method: "POST", signal: patience(), body: JSON.stringify({ owner: place.login, name: input.name, description: input.description, include_all_branches: false, private: true }) });
      if (!response.ok) return failure(response, "Creating the repository");
      return detailsOf(await response.json());
    },
    async branchProtection(owner: string, repo: string, branch: string): Promise<BranchProtection> {
      const response = await call(`/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}/protection`, await repoToken(owner, repo), { signal: patience() });
      if (response.status === 404) return /branch not found/i.test(String((await response.json().catch(() => ({})) as { message?: string }).message)) ? { state: "unavailable", why: `It has no ${branch} branch yet.` } : { state: "off" };
      // GitHub offers it for private repositories on a paid plan only.
      if (response.status === 403) { const { message = "" } = await response.json().catch(() => ({})) as { message?: string }; return { state: "unavailable", why: /upgrade|plan/i.test(message) ? "GitHub offers branch protection for private repositories on a paid plan only. On the Free plan it works for public ones." : `GitHub refused: ${message}` }; }
      if (!response.ok) return failure(response, "Reading the branch rules");
      const body = await response.json() as any, reviews = body.required_pull_request_reviews;
      return {
        state: "on", approvals: Number(reviews?.required_approving_review_count) || 0, admins: body.enforce_admins?.enabled === true,
        custom: Boolean(!reviews || body.required_status_checks || body.restrictions || reviews.dismissal_restrictions || reviews.bypass_pull_request_allowances || reviews.dismiss_stale_reviews || reviews.require_code_owner_reviews || reviews.require_last_push_approval
          || body.required_signatures?.enabled || body.required_linear_history?.enabled || body.required_conversation_resolution?.enabled || body.lock_branch?.enabled || body.block_creations?.enabled || body.allow_force_pushes?.enabled || body.allow_deletions?.enabled),
      };
    },
    /** Changes reach the branch through pull requests only, and nobody can delete it or rewrite its history. Replaces the rules it has. */
    async protectBranch(owner: string, repo: string, branch: string, rules: { approvals: number; admins: boolean }) {
      const response = await call(`/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}/protection`, await repoToken(owner, repo), { method: "PUT", signal: patience(), body: JSON.stringify({ required_status_checks: null, enforce_admins: rules.admins, required_pull_request_reviews: { required_approving_review_count: rules.approvals }, restrictions: null, allow_force_pushes: false, allow_deletions: false }) });
      if (!response.ok) await failure(response, "Protecting the branch");
    },
    async unprotectBranch(owner: string, repo: string, branch: string) {
      const response = await call(`/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}/protection`, await repoToken(owner, repo), { method: "DELETE", signal: patience() });
      if (response.status !== 204) await failure(response, "Removing the branch rules");
    },
    /** Everything the dashboard shows about one repository, read now; null when there is none. */
    async readRepository(owner: string, repo: string) {
      const response = await call(`/repos/${owner}/${repo}`, await repoToken(owner, repo), { signal: patience() });
      if (response.status === 404) return null;
      if (!response.ok) return failure(response, "Reading the repository");
      return detailsOf(await response.json());
    },
    async updateRepository(owner: string, repo: string, patch: Record<string, unknown>) {
      const response = await call(`/repos/${owner}/${repo}`, await repoToken(owner, repo), { method: "PATCH", signal: patience(), body: JSON.stringify(patch) });
      if (!response.ok) return failure(response, "Changing the repository");
      return detailsOf(await response.json());
    },
    async deleteRepository(owner: string, repo: string) {
      const response = await call(`/repos/${owner}/${repo}`, await repoToken(owner, repo), { method: "DELETE", signal: patience() });
      if (response.status !== 204) await failure(response, "Deleting the repository");
    },
    /** Who can use a repository, and invitations not accepted yet. `direct`: added to this repository, not through the organization. */
    async repositoryPeople(owner: string, repo: string) {
      const token = await repoToken(owner, repo);
      const list = async (path: string) => {
        const rows: any[] = [];
        for (let page = 1; page <= 5; page++) {
          const response = await call(`/repos/${owner}/${repo}/${path}per_page=100&page=${page}`, token, { signal: patience() });
          if (!response.ok) await failure(response, "Reading who has access");
          const part = await response.json() as any[];
          rows.push(...part);
          if (part.length < 100) break;
        }
        return rows;
      };
      const [all, direct, invites] = await Promise.all([list("collaborators?affiliation=all&"), list("collaborators?affiliation=direct&"), list("invitations?")]), added = new Set(direct.map(row => String(row.login).toLowerCase()));
      return {
        people: all.map(row => ({ login: String(row.login), role: roleFromGithub(row.role_name), direct: added.has(String(row.login).toLowerCase()) })),
        invites: invites.filter(row => row.invitee?.login).map(row => ({ id: Number(row.id), login: String(row.invitee.login), role: roleFromGithub(row.permissions), sentAt: row.created_at || null, expired: row.expired === true })),
      };
    },
    defaultAccounts,
    installations: listInstallations,
    /**
     * Repositories the app can manage in the given accounts (lower-case logins; the default accounts
     * when omitted), newest activity first. Suspended installations are skipped.
     */
    async companyRepositories(accounts?: Iterable<string>, maxPages = 10) {
      const company = new Set([...(accounts ?? await defaultAccounts())].map(login => login.toLowerCase()));
      const ours = (await listInstallations()).filter(item => company.has(item.key) && !item.suspended);
      const found: GithubRepository[] = [];
      for (const item of ours) {
        const token = await installationToken(item.id);
        for (let page = 1; page <= maxPages; page++) {
          const result = await call(`/installation/repositories?per_page=100&page=${page}`, token);
          if (!result.ok) await failure(result, "Listing repositories");
          const body = await result.json() as { total_count?: number; repositories?: any[] };
          for (const repo of body.repositories || []) {
            if (!company.has(String(repo.owner?.login || "").toLowerCase())) continue;
            found.push({ fullName: repo.full_name, name: repo.name, owner: repo.owner.login, ownerType: repo.owner?.type === "Organization" ? "Organization" : "User", url: repo.html_url, private: Boolean(repo.private), archived: Boolean(repo.archived), description: typeof repo.description === "string" ? repo.description.slice(0, 500) : "", updatedAt: repo.pushed_at || repo.updated_at || null });
          }
          if ((body.repositories || []).length < 100) break;
        }
      }
      const unique = new Map(found.map(repo => [repo.fullName.toLowerCase(), repo]));
      return [...unique.values()].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    },
    /**
     * Where a repository went when the app can't see it under its old name, for example after a
     * transfer from a personal account to an organization with its own installation. GitHub
     * redirects the old name for anyone who can see the repository, so each installation is asked
     * in turn. Only an answer from the installation of the account that now owns it counts.
     */
    async findMoved(owner: string, repo: string, candidates: { id: number; key: string }[]) {
      const from = `${owner}/${repo}`.toLowerCase();
      for (const candidate of candidates) {
        const response = await call(`/repos/${owner}/${repo}`, await installationToken(candidate.id));
        if (!response.ok) continue;
        const body = await response.json() as { full_name?: string; owner?: { login?: string; type?: string } };
        const fullName = String(body.full_name || "");
        if (!fullName || fullName.toLowerCase() === from) continue;
        if (String(body.owner?.login || "").toLowerCase() !== candidate.key) continue;
        const details = { fullName, ownerType: body.owner?.type === "Organization" ? "Organization" : "User" };
        repositories.set(fullName.toLowerCase(), details);
        installations.set(fullName.toLowerCase(), candidate.id);
        return details;
      }
      return null;
    },
    /** A GitHub user by username, or null when there's none. Used when staff link an intern's account. */
    async lookupUser(login: string) {
      const usable = (await listInstallations()).find(item => !item.suspended);
      const response = usable
        ? await call(`/users/${encodeURIComponent(login)}`, await installationToken(usable.id))
        : await fetcher(`${API}/users/${encodeURIComponent(login)}`, { headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "olentra-intern-access" } });
      if (response.status === 404) return null;
      if (!response.ok) return failure(response, "Looking up the GitHub account");
      const body = await response.json() as { id?: number; login?: string; type?: string; name?: string | null; avatar_url?: string; html_url?: string };
      if (!body.id || !body.login) return null;
      return { id: body.id, login: body.login, type: body.type === "Organization" ? "Organization" : body.type === "User" ? "User" : String(body.type || "User"), name: typeof body.name === "string" ? body.name.slice(0, 200) : "", avatarUrl: typeof body.avatar_url === "string" ? body.avatar_url : "", url: typeof body.html_url === "string" ? body.html_url : `https://github.com/${body.login}` };
    },
    /** Forget cached installations and repository details so changes on GitHub are picked up. */
    resetCache() { installations.clear(); repositories.clear(); installationList = null; },
    installed: async (owner: string, repo: string) => Boolean(await installation(owner, repo)),
    async isCollaborator(owner: string, repo: string, login: string) {
      const response = await call(`/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}`, await repoToken(owner, repo));
      if (response.status === 204) return true;
      if (response.status === 404) return false;
      return failure(response, "Checking repository access");
    },
    /**
     * The repository's current name and whether an organization owns it. Follows GitHub's
     * redirect, so a transferred or renamed repository reports its new name.
     */
    async repository(owner: string, repo: string) {
      const cacheKey = `${owner}/${repo}`;
      const cached = repositories.get(cacheKey);
      if (cached) return cached;
      const response = await call(`/repos/${owner}/${repo}`, await repoToken(owner, repo));
      if (!response.ok) await failure(response, "Reading the repository");
      const body = await response.json() as { full_name?: string; owner?: { type?: string } };
      if (!body.full_name) throw new GithubError("GitHub didn't return the repository name.", 502);
      const details = { fullName: body.full_name, ownerType: body.owner?.type === "Organization" ? "Organization" : "User" };
      repositories.set(cacheKey, details);
      return details;
    },
    /**
     * Invites someone with a role, or changes the role of an existing collaborator (GitHub answers
     * 204 either way for people who already have access). Returns the invitation id, or null when
     * the user already had access.
     */
    async invite(owner: string, repo: string, login: string, role: string = DEFAULT_ROLE) {
      const response = await call(`/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}`, await repoToken(owner, repo), { method: "PUT", body: JSON.stringify({ permission: role }) });
      if (response.status === 201) return Number(((await response.json()) as { id?: number }).id) || 0;
      if (response.status === 204) return null;
      return failure(response, "Sending the GitHub invite");
    },
    /** Changes the role on an invitation that hasn't been accepted yet. */
    async updateInvite(owner: string, repo: string, invitationId: number, role: string) {
      const response = await call(`/repos/${owner}/${repo}/invitations/${invitationId}`, await repoToken(owner, repo), { method: "PATCH", body: JSON.stringify({ permissions: invitationPermission(role) }) });
      if (!response.ok) await failure(response, "Changing the GitHub invite");
    },
    /** The role GitHub reports for a collaborator, or null when they have no access. */
    async collaboratorRole(owner: string, repo: string, login: string) {
      const response = await call(`/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}/permission`, await repoToken(owner, repo));
      if (response.status === 404) return null;
      if (!response.ok) return failure(response, "Reading repository access");
      const body = await response.json() as { role_name?: string; permission?: string };
      return roleFromGithub(body.role_name) || roleFromGithub(body.permission);
    },
    async cancelInvite(owner: string, repo: string, invitationId: number) {
      const response = await call(`/repos/${owner}/${repo}/invitations/${invitationId}`, await repoToken(owner, repo), { method: "DELETE" });
      if (response.status !== 204 && response.status !== 404) await failure(response, "Cancelling the GitHub invite");
    },
    async removeCollaborator(owner: string, repo: string, login: string) {
      const response = await call(`/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}`, await repoToken(owner, repo), { method: "DELETE" });
      if (response.status !== 204 && response.status !== 404) await failure(response, "Removing repository access");
    },
    authorizeUrl(state: string) {
      const query = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.callbackUrl, state, allow_signup: "true" });
      return `https://github.com/login/oauth/authorize?${query}`;
    },
    /** Exchanges the sign-in code for the user's verified GitHub id and login. The user token is revoked right away. */
    async verifyUser(code: string) {
      const exchange = await fetcher("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "olentra-intern-access" },
        body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, code, redirect_uri: config.callbackUrl }),
      });
      const grant = await exchange.json().catch(() => ({})) as { access_token?: string; error?: string };
      if (!exchange.ok || !grant.access_token) throw new GithubError("GitHub didn't confirm the sign-in. Try connecting again.", exchange.status || 400);
      try {
        const response = await call("/user", grant.access_token);
        if (!response.ok) await failure(response, "Reading your GitHub account");
        const user = await response.json() as { id?: number; login?: string };
        if (!user.id || !user.login) throw new GithubError("GitHub didn't return your account.", 502);
        return { id: user.id, login: user.login };
      } finally {
        // Best effort: the site keeps only the verified username, never the token.
        await fetcher(`${API}/applications/${config.clientId}/token`, {
          method: "DELETE",
          headers: { Accept: "application/vnd.github+json", "User-Agent": "olentra-intern-access", "Content-Type": "application/json", Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}` },
          body: JSON.stringify({ access_token: grant.access_token }),
        }).catch(() => {});
      }
    },
  };
}

export type GithubRepository = { fullName: string; name: string; owner: string; ownerType: "Organization" | "User"; url: string; private: boolean; archived: boolean; description: string; updatedAt: string | null };
export type GithubRepositoryDetails = { id: number; fullName: string; name: string; url: string; description: string; homepage: string; private: boolean; archived: boolean; template: boolean; issues: boolean; wiki: boolean; defaultBranch: string; ownerType: "Organization" | "User"; createdAt: string | null; updatedAt: string | null };
/** One account (a user or an organization) the app is installed on. `key` is the lower-case login. */
export type GithubInstallation = { id: number; login: string; key: string; type: "Organization" | "User"; repositorySelection: "all" | "selected"; suspended: boolean; settingsUrl: string; /** May the app read code there? Copying a template needs it. */ readsCode?: boolean };
/** The rules on a repository's main branch. `unavailable`: GitHub doesn't offer them for it, and says why. `custom`: rules the portal doesn't know how to keep. */
export type BranchProtection = { state: "on"; approvals: number; admins: boolean; custom: boolean } | { state: "off" } | { state: "unavailable"; why: string };
export type GithubApp = ReturnType<typeof createGithubApp>;
