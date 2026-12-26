import { generateKeyPairSync } from "node:crypto";
import { expect, test } from "bun:test";
import { createGithubApp } from "../../src/modules/github/github-app";
import { repositoryNameProblem } from "../../src/modules/github/repositories";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const repo = { id: 7, name: "app", full_name: "olentra/app", html_url: "https://github.com/olentra/app", private: true, archived: false, has_issues: true, has_wiki: false, default_branch: "main", owner: { type: "Organization" }, description: null, homepage: null, created_at: "2026-12-01T00:00:00Z", pushed_at: null };
/** The client with a stand-in GitHub: `answers` by "METHOD /path". */
function client(answers: Record<string, { status?: number; body?: unknown }>) {
  const requests: { what: string; body: any }[] = [];
  const fetcher = async (input: any, init: any = {}) => {
    const url = new URL(String(input)), what = `${init.method ?? "GET"} ${url.pathname}${url.search}`;
    if (url.pathname.endsWith("/access_tokens")) return Response.json({ token: "t", expires_at: new Date(Date.now() + 3_600_000).toISOString() }, { status: 201 });
    if (url.pathname === "/app/installations") return Response.json([{ id: 1, account: { login: "Olentra", type: "Organization" }, repository_selection: "all" }, { id: 2, account: { login: "someone", type: "User" }, repository_selection: "all" }]);
    if (url.pathname.endsWith("/installation")) return Response.json({ id: 1 });
    requests.push({ what, body: init.body ? JSON.parse(init.body) : null });
    const answer = answers[what] ?? answers[`${init.method ?? "GET"} ${url.pathname}`] ?? { status: 404, body: { message: "Not Found" } };
    return answer.status === 204 ? new Response(null, { status: 204 }) : Response.json(answer.body ?? {}, { status: answer.status ?? 200 });
  };
  return { requests, app: createGithubApp({ appId: "123", slug: "s", clientId: "c", clientSecret: "x", privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(), callbackUrl: "https://site/cb" }, fetcher as any) };
}

test("a new repository is always private and only ever made in an organization", async () => {
  const { app, requests } = client({ "POST /orgs/Olentra/repos": { status: 201, body: repo } });
  expect(await app.createRepository("olentra", { name: "app", description: "", readme: true })).toMatchObject({ id: 7, fullName: "olentra/app", private: true, ownerType: "Organization", description: "" });
  expect(requests).toEqual([{ what: "POST /orgs/Olentra/repos", body: { name: "app", description: "", private: true, auto_init: true } }]);
  await expect(app.createRepository("someone", { name: "app", description: "", readme: true })).rejects.toThrow("personal account");
  await expect(app.createRepository("stranger", { name: "app", description: "", readme: true })).rejects.toThrow("isn't installed");
  expect(requests).toHaveLength(1);
});

test("GitHub's own reason is passed on", async () => {
  const { app } = client({ "POST /orgs/Olentra/repos": { status: 422, body: { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] } } });
  await expect(app.createRepository("olentra", { name: "app", description: "", readme: true })).rejects.toThrow("name already exists on this account");
});

test("a repository is read, changed and deleted by name, and who has access is told apart", async () => {
  const { app, requests } = client({
    "GET /repos/olentra/app": { body: repo }, "PATCH /repos/olentra/app": { body: { ...repo, archived: true } }, "DELETE /repos/olentra/app": { status: 204 },
    "GET /repos/olentra/app/collaborators?affiliation=all&per_page=100&page=1": { body: [{ login: "Owner", role_name: "admin" }, { login: "helper", role_name: "write" }] },
    "GET /repos/olentra/app/collaborators?affiliation=direct&per_page=100&page=1": { body: [{ login: "helper", role_name: "write" }] },
    "GET /repos/olentra/app/invitations": { body: [{ id: 5, invitee: { login: "new" }, permissions: "read", created_at: "2026-12-20T00:00:00Z", expired: false }, { id: 6, invitee: null, email: "x@example.com" }] },
  });
  expect(await app.readRepository("olentra", "app")).toMatchObject({ issues: true, wiki: false });
  expect(await app.readRepository("olentra", "gone")).toBeNull();
  expect((await app.updateRepository("olentra", "app", { archived: true })).archived).toBe(true);
  expect(await app.repositoryPeople("olentra", "app")).toEqual({ people: [{ login: "Owner", role: "admin", direct: false }, { login: "helper", role: "push", direct: true }], invites: [{ id: 5, login: "new", role: "pull", sentAt: "2026-12-20T00:00:00Z", expired: false }] });
  await app.deleteRepository("olentra", "app");
  expect(requests.at(-1)!.what).toBe("DELETE /repos/olentra/app");
  await expect(app.deleteRepository("olentra", "gone")).rejects.toMatchObject({ status: 404 });
});

test("names GitHub would change without asking are refused", () => {
  for (const name of ["my app", "", "..", "x.git", "a/b", "é", "a".repeat(101)]) expect(repositoryNameProblem(name)).toBeTruthy();
  for (const name of ["habit-tracker", "Site_2", ".github"]) expect(repositoryNameProblem(name)).toBeNull();
});
