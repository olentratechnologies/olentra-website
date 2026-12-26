import { afterAll, beforeAll, expect, test } from "bun:test";
import { GithubError, type GithubApp } from "../../src/modules/github/github-app";
import { REPOSITORY_CHANGES } from "../../src/modules/staff-access/writes/connected-repositories";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** Creating and managing repositories from the staff assistant, against a stand-in GitHub that keeps repositories in memory. */
type Repo = { id: number; owner: string; name: string; description: string; homepage: string; private: boolean; archived: boolean; issues: boolean; wiki: boolean; template?: boolean; from?: string; rules?: any; readme?: boolean; people: { login: string; role: string; direct: boolean }[]; invites: { id: number; login: string; role: string; sentAt: string; expired: boolean }[] };
let w: World, nextId = 100, down = false;
const repos: Repo[] = [], calls: string[] = [];
const add = (owner: string, name: string, over: Partial<Repo> = {}) => { const repo: Repo = { id: nextId++, owner, name, description: "", homepage: "", private: true, archived: false, issues: true, wiki: false, people: [{ login: "Org-Owner", role: "admin", direct: false }], invites: [], ...over }; repos.push(repo); return repo; };
const get = (owner: string, name: string) => repos.find(repo => repo.owner === owner && repo.name.toLowerCase() === name.toLowerCase());
const details = (repo: Repo) => ({ id: repo.id, fullName: `${repo.owner}/${repo.name}`, name: repo.name, url: `https://github.com/${repo.owner}/${repo.name}`, description: repo.description, homepage: repo.homepage, private: repo.private, template: repo.template === true, archived: repo.archived, issues: repo.issues, wiki: repo.wiki, defaultBranch: "main", ownerType: repo.owner === "someone" ? "User" : "Organization", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" });
const place = (id: number, login: string, type: string) => ({ id, login, key: login, type, repositorySelection: "all", suspended: false, settingsUrl: "https://github.com/settings", readsCode: true });
const accounts = [place(1, "example-co", "Organization"), place(2, "someone", "User")];
const act = (what: string) => { calls.push(what); if (down) throw new Error("socket hang up"); };
const github = {
  config: { slug: "example-app", companyAccounts: [] }, resetCache() {}, owner: async () => "example-co", defaultAccounts: async () => new Set(["example-co", "someone"]), installations: async () => accounts, listInstallations: async () => accounts,
  companyRepositories: async (enabled: Set<string>) => repos.filter(repo => enabled.has(repo.owner)).map(repo => ({ ...details(repo) })),
  findMoved: async () => null, installed: async (owner: string, repo: string) => Boolean(get(owner, repo)), repository: async (owner: string, repo: string) => { const found = get(owner, repo); return found ? details(found) : null; },
  lookupUser: async (login: string) => login.toLowerCase() === "nobody-here" ? null : { id: 9, login, type: "User", name: "", avatarUrl: "", url: "" },
  isCollaborator: async () => false, collaboratorRole: async () => null,
  createRepository: async (account: string, input: { name: string; description: string; readme: boolean }) => { act(`create ${account}/${input.name}`); if (get(account, input.name)) throw new GithubError("name already exists on this account", 422); return details(add(account, input.name, { description: input.description, readme: input.readme })); },
  createFromTemplate: async (account: string, from: { owner: string; repo: string }, input: { name: string; description: string }) => { act(`copy ${from.owner}/${from.repo} to ${account}/${input.name}`); return details(add(account, input.name, { description: input.description, from: from.repo })); },
  branchProtection: async (owner: string, repo: string) => { const found = get(owner, repo)!; return found.rules ? { state: "on", custom: false, ...found.rules } : found.private ? { state: "unavailable", why: "GitHub offers branch protection for private repositories on a paid plan only." } : { state: "off" }; },
  protectBranch: async (owner: string, repo: string, branch: string, rules: any) => { act(`protect ${owner}/${repo} ${branch} ${rules.approvals} ${rules.admins}`); get(owner, repo)!.rules = rules; },
  unprotectBranch: async (owner: string, repo: string, branch: string) => { act(`unprotect ${owner}/${repo} ${branch}`); delete get(owner, repo)!.rules; },
  readRepository: async (owner: string, repo: string) => { const found = get(owner, repo); return found ? details(found) : null; },
  updateRepository: async (owner: string, repo: string, patch: Record<string, any>) => { act(`update ${owner}/${repo} ${Object.keys(patch).join(",")}`); const found = get(owner, repo)!; Object.assign(found, patch, "is_template" in patch ? { template: patch.is_template } : {}, "has_issues" in patch ? { issues: patch.has_issues } : {}, "has_wiki" in patch ? { wiki: patch.has_wiki } : {}); return details(found); },
  deleteRepository: async (owner: string, repo: string) => { act(`delete ${owner}/${repo}`); repos.splice(repos.indexOf(get(owner, repo)!), 1); },
  repositoryPeople: async (owner: string, repo: string) => ({ people: get(owner, repo)!.people, invites: get(owner, repo)!.invites }),
  invite: async (owner: string, repo: string, login: string, role: string) => { act(`invite ${owner}/${repo} ${login} ${role}`); const id = nextId++; get(owner, repo)!.invites.push({ id, login, role, sentAt: "2026-12-20T00:00:00Z", expired: false }); return id; },
  updateInvite: async () => {}, cancelInvite: async (owner: string, repo: string, id: number) => { act(`cancel ${owner}/${repo}`); const found = get(owner, repo)!; found.invites = found.invites.filter(row => row.id !== id); },
  removeCollaborator: async (owner: string, repo: string, login: string) => { act(`remove ${owner}/${repo} ${login}`); const found = get(owner, repo)!; found.people = found.people.filter(row => row.login !== login); },
} as unknown as GithubApp;
const asked = () => calls.splice(0), refused = (action: string, params: Record<string, unknown>, scope: "real" | "test" = "real") => w.changes.prepare(w.key(scope), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
const audits = (action: string) => w.c("staff_audit").countDocuments({ action } as any);

beforeAll(async () => {
  w = await createWorld("repos", { github });
  w.bag.ravi = await w.intern("Ravi Das");
  await w.c("applications").updateOne({ _id: w.bag.ravi.application } as any, { $set: { githubAccount: { id: 41, login: "ravi-dev" } } } as any);
  await w.c("projects").insertOne({ _id: "PRJ-1", name: "Habit tracker", status: "In progress", team: [w.bag.ravi.application], links: [] } as any);
  add("example-co", "old-site", { people: [{ login: "Org-Owner", role: "admin", direct: false }, { login: "helper", role: "push", direct: true }] });
  add("example-co", "starter", { template: true, private: false });
  add("someone", "personal"); add("elsewhere", "secret");
}, 60_000);
afterAll(() => w?.close(), 60_000);

const samples: Sample[] = [
  { action: "create_repository", input: () => ({ name: "habit-tracker", description: "Track habits.", project_id: "PRJ-1", access_level: "Maintain" }), card: ["example-co/habit-tracker", "Private", "Habit tracker", "Maintain", "Everyone on the project"], after: async (_w, outcome) => {
    expect(outcome).toBe("example-co/habit-tracker was created as a private repository. It is linked to Habit tracker, and its interns are invited within a few minutes.");
    expect(asked()).toEqual(["create example-co/habit-tracker"]); expect(get("example-co", "habit-tracker")).toMatchObject({ private: true, readme: true });
    expect(((await w.c("projects").findOne({ _id: "PRJ-1" } as any)) as any).links).toMatchObject([{ kind: "repository", url: "https://github.com/example-co/habit-tracker", role: "maintain", visibleToInterns: true }]);
    await w.domain.runGithubAccess(); expect(asked()).toEqual(["invite example-co/habit-tracker ravi-dev maintain"]);
  } },
  { action: "create_repository", input: () => ({ name: "scratch", account: "Example-Co", readme: false }), card: ["Nothing in it", "Nobody yet"], after: () => { expect(get("example-co", "scratch")!.readme).toBe(false); asked(); } },
  { action: "change_repository", input: () => ({ repository: "scratch", name: "sandbox", description: "For trying things.", wiki: true }), card: ["scratch → sandbox", "Off → On", "may need the new one"], after: () => { expect(asked()).toEqual(["update example-co/scratch name,description,has_wiki"]); } },
  { action: "set_repository_visibility", input: () => ({ repository: "example-co/sandbox", visibility: "public" }), card: ["Anyone on the internet", "no passwords or keys"], after: (_w, outcome) => { expect(outcome).toBe("example-co/sandbox is public."); asked(); } },
  { action: "protect_main_branch", input: () => ({ repository: "sandbox" }), card: ["Not protected", "Pull requests only, with 1 approval", "Admins can go around it"], after: (_w, outcome) => { expect(outcome).toBe("main in example-co/sandbox is protected."); expect(asked()).toEqual(["protect example-co/sandbox main 1 false"]); } },
  { action: "protect_main_branch", input: () => ({ repository: "sandbox", include_admins: true }), card: ["with 1 approval. Admins too"], after: () => { expect(asked()).toEqual(["protect example-co/sandbox main 1 true"]); } },
  { action: "unprotect_main_branch", input: () => ({ repository: "sandbox" }), card: ["Admins too", "anyone with Write access"], after: () => { expect(asked()).toEqual(["unprotect example-co/sandbox main"]); } },
  { action: "change_repository", input: () => ({ repository: "sandbox", template: true }), card: ["Template for new repositories", "Off → On"], after: () => { expect(asked()).toEqual(["update example-co/sandbox is_template"]); } },
  { action: "create_repository", input: () => ({ name: "from-sandbox", template: "sandbox" }), card: ["A copy of example-co/sandbox's files", "Private"], after: () => { expect(asked()).toEqual(["copy example-co/sandbox to example-co/from-sandbox"]); } },
  { action: "add_person_to_repository", input: () => ({ repository: "https://github.com/example-co/sandbox", github_username: "@new-helper", access_level: "Admin" }), card: ["@new-helper", "None → Admin", "delete it"], after: (_w, outcome) => { expect(outcome).toContain("was invited"); expect(asked()).toEqual(["invite example-co/sandbox new-helper admin"]); } },
  { action: "remove_person_from_repository", input: () => ({ repository: "sandbox", github_username: "new-helper" }), card: ["Invited, not accepted yet → None"], after: () => { expect(asked()).toEqual(["cancel example-co/sandbox"]); } },
  { action: "remove_person_from_repository", input: () => ({ repository: "old-site", github_username: "Helper" }), card: ["Write → None"], after: () => { expect(asked()).toEqual(["remove example-co/old-site helper"]); } },
  { action: "archive_repository", input: () => ({ repository: "old-site" }), card: ["Read-only"], after: () => { expect(get("example-co", "old-site")!.archived).toBe(true); asked(); } },
  { action: "restore_repository", input: () => ({ repository: "old-site" }), card: ["private, archived"], after: () => { expect(get("example-co", "old-site")!.archived).toBe(false); asked(); } },
  { action: "delete_repository", input: () => ({ repository: "sandbox" }), card: ["All code and history", "can't undo"], after: async () => { expect(asked()).toEqual(["delete example-co/sandbox"]); expect(get("example-co", "sandbox")).toBeUndefined(); expect((await w.c("github_repositories").find({}).toArray() as any[]).map(row => row.fullName).sort()).toEqual(["example-co/from-sandbox", "example-co/habit-tracker"]); } },
];
test("every repository change does what its card says, and asks GitHub for exactly that", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(REPOSITORY_CHANGES).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
  for (const action of ["Created", "Changed", "Visibility", "Archived", "Restored", "Deleted", "Protected", "Unprotected", "PersonAdded", "PersonRemoved"]) expect(`${action} ${await audits(`github.repository${action}`) > 0}`).toBe(`${action} true`);
}, 60_000);

test("the GitHub lookups show the company's repositories only, and change nothing", async () => {
  expect(await checkLookups(w, [
    { lookup: "github_accounts", shows: () => ["example-co", "Organization"] }, { lookup: "github_repositories", shows: () => ["example-co/habit-tracker"], hides: () => ["elsewhere"] },
    { lookup: "github_repository", params: () => ({ repository: "habit-tracker" }), shows: () => ["Habit tracker", "ravi-dev", "\"createdByPortal\":true"] },
    { lookup: "github_repository", params: () => { get("example-co", "starter")!.rules = { approvals: 2, admins: true }; return { repository: "starter" }; }, shows: () => ["\"approvals\":2", "\"custom\":false"] },
  ])).toEqual([]);
  await expect(w.lookUp("github_repository", { repository: "elsewhere/secret" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(w.lookUp("github_repositories", {}, "test")).rejects.toMatchObject({ code: "TEST_SCOPE" });
}, 60_000);

test("what isn't safe is refused before there is a card", async () => {
  const before = await w.dump();
  expect(await refused("create_repository", { name: "old-site" })).toMatch(/exists already/);
  expect(await refused("create_repository", { name: "my app" })).toMatch(/^INVALID_REQUEST.*letters, numbers/i);
  expect(await refused("create_repository", { name: "x", account: "someone" })).toMatch(/personal account/);
  expect(await refused("create_repository", { name: "x", access_level: "Read" })).toMatch(/project_id/);
  expect(await refused("create_repository", { name: "x", template: "old-site" })).toMatch(/isn't a template yet/);
  accounts[0]!.readsCode = false;
  expect(await refused("create_repository", { name: "x", template: "starter" })).toMatch(/may not read code/);
  accounts[0]!.readsCode = true;
  expect(await refused("protect_main_branch", { repository: "old-site" })).toMatch(/can't be protected.*paid plan/);
  delete get("example-co", "starter")!.rules;
  expect(await refused("unprotect_main_branch", { repository: "starter" })).toMatch(/isn't protected/);
  get("example-co", "starter")!.rules = { approvals: 1, admins: false, custom: true };
  expect(await refused("protect_main_branch", { repository: "starter" })).toMatch(/can't keep/);
  delete get("example-co", "starter")!.rules;
  expect(await refused("delete_repository", { repository: "old-site" })).toMatch(/wasn't created by the portal/);
  expect(await refused("delete_repository", { repository: "habit-tracker" })).toMatch(/linked to Habit tracker/);
  expect(await refused("remove_person_from_repository", { repository: "old-site", github_username: "org-owner" })).toMatch(/belong to the organization/);
  expect(await refused("add_person_to_repository", { repository: "elsewhere/secret", github_username: "x", access_level: "Read" })).toMatch(/^NOT_FOUND/);
  expect(await refused("set_repository_visibility", { repository: "old-site", visibility: "private" })).toMatch(/already private/);
  for (const sample of samples) expect(`${sample.action} ${await refused(sample.action, { repository: "old-site", name: "x", github_username: "helper", access_level: "Read", visibility: "public" }, "test")}`).toMatch(/TEST_SCOPE|INVALID_REQUEST/);
  expect(asked()).toEqual([]); expect(changed(before, await w.dump())).toEqual([]);
}, 60_000);

test("the commands hold on their own, whoever calls them", async () => {
  const run = (method: string, params: Record<string, unknown>, actor: any = w.admin) => w.domain.execute(method, params, actor, crypto.randomUUID()).then(() => "done", (error: any) => `${error.code}: ${error.message}`);
  await w.c("accounts").insertOne({ _id: "ACC-pm", role: "company", staffRole: "program_manager", name: "Pia Manager", email: "pia@example.com", sessionVersion: 1 } as any);
  const manager = await w.domain.account("ACC-pm");
  for (const method of ["create", "update", "setVisibility", "setArchived", "delete", "addPerson", "removePerson", "setProtection"]) expect(await run(`github.repository.${method}`, { repository: "old-site", account: "example-co", name: "x" }, manager)).toMatch(/^FORBIDDEN/);
  const linked = get("example-co", "habit-tracker")!;
  expect(await run("github.repository.delete", { repository: "example-co/habit-tracker" })).toMatch(/linked to Habit tracker/);
  expect(await run("github.repository.delete", { repository: "example-co/habit-tracker", repositoryId: linked.id + 1 })).toMatch(/isn't the same repository/);
  expect(await run("github.repository.addPerson", { repository: "habit-tracker", login: "RAVI-dev", role: "pull" })).toMatch(/through a project/);
  expect(await run("github.repository.removePerson", { repository: "habit-tracker", login: "ravi-dev" })).toMatch(/through a project/);
  expect(await run("github.repository.addPerson", { repository: "old-site", login: "nobody-here", role: "pull" })).toMatch(/no person on GitHub/);
  expect(asked()).toEqual([]);
}, 60_000);

test("when GitHub doesn't answer, the card says to look there first and is never repeated", async () => {
  down = true;
  try {
    const { done } = await w.make("create_repository", { name: "maybe" });
    expect(done.status).not.toBe("executed"); expect(JSON.stringify(done)).toMatch(/Check GitHub|check/i); expect(asked()).toEqual(["create example-co/maybe"]);
  } finally { down = false; }
}, 60_000);
