import { afterAll, beforeAll, expect, test } from "bun:test";
import type { GithubApp } from "../../src/modules/github/github-app";
import { grantKey } from "../../src/modules/github/team-revocations";
import { GITHUB_CHANGES } from "../../src/modules/staff-access/writes/connected-github";
import { changed, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** The changes to GitHub access that the staff assistant can prepare, run against a stand-in GitHub that records every call. */
let w: World;
const people: Record<string, Awaited<ReturnType<World["applicant"]>>> = {}, calls: string[] = [];
const id = (name: string) => people[name]!.application;
const row = (name: string) => w.c("applications").findOne({ _id: id(name) } as any) as Promise<any>;
const grant = (name: string) => w.c("github_grants").findOne({ applicationId: id(name) } as any) as Promise<any>;

const users: Record<string, { id: number; login: string }> = { "ravi-dev": { id: 41, login: "Ravi-Dev" }, "sara-codes": { id: 42, login: "sara-codes" } }, members = new Set<string>(["sara-codes"]);
const github = {
  config: { slug: "example-app", companyAccounts: [] }, resetCache() {}, owner: async () => "example-co", defaultAccounts: async () => new Set(["example-co"]),
  installations: async () => [{ id: 1, login: "example-co", key: "example-co", type: "Organization", repositorySelection: "all", suspended: false, settingsUrl: "https://github.com/settings" }],
  findMoved: async () => null, lookupUser: async (login: string) => { calls.push(`look up ${login}`); const user = users[login.toLowerCase()]; return user ? { ...user, type: "User", name: "", avatarUrl: "", url: "" } : null; },
  installed: async (owner: string, repo: string) => { calls.push(`installed ${owner}/${repo}`); return owner === "example-co"; }, repository: async (owner: string, repo: string) => ({ fullName: `${owner}/${repo}`, ownerType: "Organization" }),
  isCollaborator: async (_owner: string, _repo: string, login: string) => members.has(login.toLowerCase()), collaboratorRole: async (_owner: string, _repo: string, login: string) => members.has(login.toLowerCase()) ? "push" : null,
  invite: async (owner: string, repo: string, login: string) => { calls.push(`invite ${owner}/${repo} ${login}`); return 100 + calls.length; }, updateInvite: async () => { calls.push("update invite"); },
  cancelInvite: async (owner: string, repo: string) => { calls.push(`cancel ${owner}/${repo}`); }, removeCollaborator: async (owner: string, repo: string, login: string) => { calls.push(`remove ${owner}/${repo} ${login}`); members.delete(login.toLowerCase()); },
} as unknown as GithubApp;
/** What the change itself asked GitHub, then what the next sync does because of it. */
const asked = () => calls.splice(0), sync = async () => { await w.domain.runGithubAccess(); return asked().filter(call => !call.startsWith("installed")); };

beforeAll(async () => {
  w = await createWorld("github", { github });
  for (const name of ["Ravi Das", "Sara Menon", "Nila Joy"]) people[name] = await w.intern(name);
  people["Tess Trial"] = await w.intern("Tess Trial", { application: { test: true, githubAccount: { id: 7, login: "tess-trial" } } });
  const link = (id: string, name: string) => ({ id, kind: "repository", label: name, url: `https://github.com/example-co/${name}`, access: {} });
  await w.c("projects").insertMany([
    { _id: "PRJ-api", name: "Orchestrator", status: "In progress", team: [id("Ravi Das"), id("Sara Menon"), id("Nila Joy")], links: [link("LNK-1", "api")] },
    { _id: "PRJ-two", name: "Two repositories", status: "In progress", team: [id("Nila Joy")], links: [link("LNK-2", "web"), link("LNK-3", "docs"), { id: "LNK-4", kind: "docs", label: "Guide", url: "https://docs.example.com" }] },
    { _id: "PRJ-test", name: "Trial project", status: "In progress", test: true, team: [id("Tess Trial")], links: [link("LNK-5", "trial")] },
  ] as any);
}, 60_000);
afterAll(() => w?.close(), 60_000);

const samples: Sample[] = [
  { action: "link_github_account", input: () => ({ application_id: id("Ravi Das"), github_username: "@ravi-dev" }), card: ["No GitHub account", "@ravi-dev", "None from the portal"], after: async (_w, outcome) => { expect(outcome).toBe("Ravi Das is linked to @Ravi-Dev on GitHub."); expect(asked()).toEqual(["look up ravi-dev"]); expect(await sync()).toEqual(["invite example-co/api Ravi-Dev"]); expect((await grant("Ravi Das")).status).toBe("invited"); } },
  { action: "resend_repository_invite", input: () => ({ application_id: id("Ravi Das"), project_id: "PRJ-api" }), card: ["Invited, not accepted yet", "Orchestrator"], after: async () => { expect(asked()).toEqual([]); expect(await sync()).toContain("invite example-co/api Ravi-Dev"); } },
  { action: "link_github_account", input: () => ({ application_id: id("Sara Menon"), github_username: "sara-codes" }), after: async () => { await sync(); expect((await grant("Sara Menon")).status).toBe("preexisting"); } },
  { action: "take_over_repository_access", input: () => ({ application_id: id("Sara Menon"), project_id: "PRJ-api", repository: "https://github.com/Example-Co/api" }), card: ["Added by hand, Write access. The portal never removes it"], after: async () => { expect(asked()).toEqual([]); expect((await grant("Sara Menon")).status).toBe("granted"); } },
  { action: "check_repository_link", input: () => ({ project_id: "PRJ-two", repository: "example-co/docs" }), card: ["Two repositories"], after: (_w, outcome) => { expect(outcome).toBe("The portal manages example-co/docs."); expect(new Set(asked())).toEqual(new Set(["installed example-co/docs"])); } },
  { action: "unlink_github_account", input: () => ({ application_id: id("Sara Menon") }), card: ["example-co/api", "@sara-codes"], after: async () => { expect((await row("Sara Menon")).githubAccount ?? null).toBeNull(); expect(asked()).toEqual([]); expect(await sync()).toEqual(["remove example-co/api sara-codes"]); } },
  { action: "use_github_account", input: () => ({ account: "example-co", use: false }), card: ["Projects there (2)", "Orchestrator"], after: async (_w, outcome) => { expect(outcome).toBe("example-co is not used."); expect(await sync()).toEqual([]); } },
  { action: "use_github_account", input: () => ({ account: "example-co", use: true }), after: async () => { await sync(); } },
  { action: "link_github_account", test: true, input: () => ({ application_id: id("Tess Trial"), github_username: "sara-codes" }), card: ["@tess-trial"] },
];

test("every change does what its card says, and asks GitHub for exactly that", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(GITHUB_CHANGES).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
}, 60_000);

test("taking over access says when the role changes and the person is told", async () => {
  const input = { application_id: id("Sara Menon"), project_id: "PRJ-api", repository: "example-co/api" }, project = await w.c("projects").findOne({ _id: "PRJ-api" } as any) as any, links = project.links, at = links.findIndex((link: any) => /example-co\/api$/i.test(link.url));
  await w.c("projects").updateOne({ _id: "PRJ-api" } as any, { $set: { [`links.${at}.role`]: "pull" } });
  const _id = grantKey("example-co", "api", id("Sara Menon")), before = await w.c("github_grants").findOne({ _id } as any);
  await w.c("github_grants").replaceOne({ _id } as any, { owner: "example-co", repo: "api", applicationId: id("Sara Menon"), login: "sara-codes", status: "preexisting", role: "push" } as any, { upsert: true });
  const turnId = crypto.randomUUID(); await w.changes.prepare(w.key("real", turnId), { action: "take_over_repository_access", params: input });
  const [card] = await w.changes.cards({ turnId }), shown = JSON.stringify(card!.preview);
  for (const words of ["by hand, Write access", "sets it to Read", "Repository access changed"]) expect(shown).toContain(words);
  await w.changes.reject(w.admin, { actionId: card!.id });
  await w.c("projects").updateOne({ _id: "PRJ-api" } as any, { $set: { links } }); await w.c("github_grants").deleteOne({ _id } as any); if (before) await w.c("github_grants").insertOne(before);
}, 60_000);

test("Test mode reaches no real person, and a real chat no test account", async () => {
  const real = id("Ravi Das"), before = await w.dump(), through: string[] = [];
  asked();
  const attempts: [string, Record<string, unknown>][] = [["link_github_account", { application_id: real, github_username: "x-y" }], ["unlink_github_account", { application_id: real }], ["use_github_account", { account: "example-co", use: false }], ["check_repository_link", { project_id: "PRJ-api" }], ["resend_repository_invite", { application_id: real, project_id: "PRJ-api" }], ["take_over_repository_access", { application_id: real, project_id: "PRJ-api" }]];
  for (const [action, params] of attempts) await w.changes.prepare(w.key("test"), { action, params }).then(() => through.push(action), error => { if (!["TEST_SCOPE", "CONFLICT", "NOT_FOUND", "INVALID_REQUEST"].includes(error.code)) through.push(`${action} ${error.code}: ${error.message}`); });
  for (const [action, params] of [["unlink_github_account", { application_id: id("Tess Trial") }], ["resend_repository_invite", { application_id: id("Tess Trial"), project_id: "PRJ-test" }]] as [string, Record<string, unknown>][]) await w.changes.prepare(w.key("real"), { action, params }).then(() => through.push(`${action} on a test account`), error => expect(error.code).toBe("TEST_SCOPE"));
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
  expect(asked()).toEqual([]);
});

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = async (action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
  expect(await refused("link_github_account", { application_id: id("Ravi Das"), github_username: "RAVI-dev" })).toMatch(/already linked/);
  expect(await refused("link_github_account", { application_id: id("Nila Joy"), github_username: "ravi-dev" })).toMatch(/already connected to another intern/);
  expect(await refused("link_github_account", { application_id: id("Nila Joy"), github_username: "not a name" })).toMatch(/^INVALID_REQUEST/);
  expect(await refused("unlink_github_account", { application_id: id("Nila Joy") })).toMatch(/no GitHub account linked/);
  expect(await refused("resend_repository_invite", { application_id: id("Nila Joy"), project_id: "PRJ-api" })).toMatch(/hasn't connected/);
  expect(await refused("resend_repository_invite", { application_id: id("Ravi Das"), project_id: "PRJ-two", repository: "example-co/web" })).toMatch(/isn't on Two repositories/);
  expect(await refused("take_over_repository_access", { application_id: id("Ravi Das"), project_id: "PRJ-api" })).toMatch(/wasn't added by hand/);
  expect(await refused("check_repository_link", { project_id: "PRJ-two" })).toMatch(/Say which repository: Two repositories has example-co\/web, example-co\/docs/);
  expect(await refused("check_repository_link", { project_id: "PRJ-two", repository: "example-co/none" })).toMatch(/^NOT_FOUND/);
  expect(await refused("check_repository_link", { project_id: "PRJ-test" })).toMatch(/test projects/);
  expect(await refused("use_github_account", { account: "example-co", use: true })).toMatch(/already used/);
});
