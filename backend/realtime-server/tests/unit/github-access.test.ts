import { expect, test } from "bun:test";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { createGithubAccess, githubLogin, MAX_REVOCATIONS_PER_RUN, ROLE_CHECK_MS } from "../../src/modules/github/github-access";
import { createGithubApp, parseGithubRepo, readGithubConfig } from "../../src/modules/github/github-app";
import { markTeamRevocations } from "../../src/modules/github/team-revocations";
import { internLinks } from "../../src/modules/lifecycle/lifecycle.service";

// ---- A small in-memory stand-in for the MongoDB calls the module makes. ----
const get = (doc: any, path: string): any[] => {
  const [head, ...rest] = path.split(".");
  const value = doc?.[head!];
  if (!rest.length) return Array.isArray(value) ? [value, ...value] : [value];
  return (Array.isArray(value) ? value : [value]).flatMap(item => get(item, rest.join(".")));
};
const matches = (doc: any, filter: any): boolean => Object.entries(filter || {}).every(([key, condition]: [string, any]) => {
  const values = get(doc, key);
  if (condition && typeof condition === "object" && !Array.isArray(condition) && !(condition instanceof Date)) {
    if ("$in" in condition) return values.some(v => condition.$in.includes(v));
    if ("$exists" in condition) return values.some(v => v !== undefined) === condition.$exists;
    if ("$ne" in condition) return values.every(v => v !== condition.$ne);
  }
  return values.some(v => v === condition);
});
function setPath(doc: any, path: string, value: any, filters: any[] = []) {
  const parts = path.split(".");
  let target = doc;
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1;
    const filtered = /^\$\[(\w+)\]$/.exec(part);
    if (filtered) {
      const name = filtered[1]!, filter = filters.find(f => Object.keys(f)[0]!.startsWith(`${name}.`));
      const criteria = Object.fromEntries(Object.entries(filter).map(([field, wanted]) => [field.slice(name.length + 1), wanted]));
      const items = target.filter((item: any) => matches(item, criteria));
      for (const item of items) setPath(item, parts.slice(i + 1).join("."), value, filters);
      return;
    }
    if (last) { if (value === undefined) delete target[part]; else target[part] = value; return; }
    target[part] ??= {};
    target = target[part];
  }
}
function fakeDb() {
  const tables = new Map<string, Map<string, any>>();
  const writes: { name: string; op: string; args: any[] }[] = [];
  const collection = (name: string): any => {
    if (!tables.has(name)) tables.set(name, new Map());
    const rows = tables.get(name)!;
    const find = (filter: any) => [...rows.values()].filter(doc => matches(doc, filter));
    const update = (doc: any, update: any, options: any = {}) => {
      for (const [key, value] of Object.entries(update.$set || {})) setPath(doc, key, structuredClone(value), options.arrayFilters);
      for (const key of Object.keys(update.$unset || {})) setPath(doc, key, undefined, options.arrayFilters);
    };
    return {
      collectionName: name,
      createIndex: async () => {},
      find: (filter: any) => {
        const rows = find(filter);
        const cursor = { limit: (n: number) => { rows.splice(n); return cursor; }, toArray: async () => structuredClone(rows) };
        return cursor;
      },
      findOne: async (filter: any) => structuredClone(find(filter)[0] ?? null),
      insertOne: async (doc: any) => { rows.set(doc._id, structuredClone(doc)); },
      insertMany: async (docs: any[]) => { for (const doc of docs) rows.set(doc._id, structuredClone(doc)); writes.push({ name, op: "insertMany", args: [docs] }); },
      findOneAndDelete: async (filter: any) => { const doc = find(filter)[0]; if (doc) rows.delete(doc._id); return doc ?? null; },
      deleteOne: async (filter: any) => { const doc = find(filter)[0]; if (doc) rows.delete(doc._id); },
      updateOne: async (filter: any, change: any, options: any = {}) => {
        writes.push({ name, op: "updateOne", args: [filter, change, options] });
        let doc = find(filter)[0];
        if (!doc && options.upsert) { doc = { _id: filter._id }; rows.set(doc._id, doc); }
        if (doc) update(doc, change, options);
        return { modifiedCount: doc ? 1 : 0 };
      },
      updateMany: async (filter: any, change: any) => { const docs = find(filter); for (const doc of docs) update(doc, change); return { modifiedCount: docs.length }; },
    };
  };
  return { collection, rows: (name: string) => tables.get(name) ?? new Map(), writes };
}

// ---- A fake GitHub that records what it was asked to do. ----
// Collaborators are "owner/repo:login", optionally "=role" (Write by default).
function fakeGithub({ installed = ["olentra/api"], collaborators = [] as string[], ownerType = "Organization", accounts = ["olentra", "olentra-org"], defaults = ["olentra", "olentra-org"] } = {}) {
  const members = new Map<string, string>(collaborators.map(item => { const [who, role] = item.split("="); return [who!, role || "push"]; }));
  /** Accounts the app is installed on. */
  const installations = accounts.map((login, index) => ({ id: index + 1, login, key: login.toLowerCase(), type: login.includes("org") ? "Organization" : "User", repositorySelection: "all", suspended: false, settingsUrl: `https://github.com/settings/installations/${index + 1}` }));
  /** GitHub users that can be looked up by username. */
  const users: Record<string, { id: number; login: string; type: string }> = { "svg-adnan": { id: 193729953, login: "svg-Adnan", type: "User" }, "asha-dev": { id: 42, login: "asha-dev", type: "User" }, "olentra-org": { id: 5, login: "Olentra-Org", type: "Organization" } };
  /** Repositories moved to an account with its own installation: the old name is no longer covered. */
  const movedAcross: Record<string, { fullName: string; ownerType: string }> = {};
  /** Repositories looked for in the other accounts (reads, so not in `calls`). */
  const lookups: string[] = [];
  const invites = new Map<number, { key: string; role: string }>();
  /** Roles GitHub reports no matter what is set, like an organization member's base role. */
  const sticky = new Map<string, string>();
  const moved: Record<string, string> = {};
  const calls: string[] = [];
  let next = 100;
  const key = (owner: string, repo: string, login: string) => `${owner}/${repo}:${login.toLowerCase()}`;
  return {
    calls, members, invites, sticky, installations, users, lookups,
    /**
     * Transfers a repository to another account that has its own installation, as when a personal
     * repository moves to the organization: the app no longer sees the old name at all.
     */
    moveAcross(from: string, to: string, type = "Organization") {
      movedAcross[from] = { fullName: to, ownerType: type };
      installed.splice(installed.indexOf(from), 1);
      installed.push(to.toLowerCase());
      for (const [k, role] of [...members]) if (k.startsWith(`${from}:`)) { members.delete(k); members.set(`${to.toLowerCase()}${k.slice(from.length)}`, role); }
    },
    accept(owner: string, repo: string, login: string) {
      const k = key(owner, repo, login), invite = [...invites.entries()].find(([, item]) => item.key === k);
      members.set(k, invite?.[1].role || "push");
      if (invite) invites.delete(invite[0]);
    },
    /** Transfers a repository: GitHub then reports the new name, and collaborators move with it. */
    move(from: string, to: string) {
      moved[from] = to;
      installed.push(to.toLowerCase());
      for (const [k, role] of [...members]) if (k.startsWith(`${from}:`)) { members.delete(k); members.set(`${to.toLowerCase()}${k.slice(from.length)}`, role); }
    },
    app: {
      config: { slug: "olentra-intern-access", companyAccounts: defaults.filter(login => login !== "olentra") } as any,
      resetCache() {},
      owner: async () => "olentra",
      defaultAccounts: async () => new Set(defaults),
      installations: async () => installations,
      findMoved: async (owner: string, repo: string, candidates: { id: number; key: string }[]) => {
        lookups.push(`${owner}/${repo}`);
        const found = movedAcross[`${owner}/${repo}`];
        return found && candidates.some(candidate => candidate.key === found.fullName.split("/")[0]!.toLowerCase()) ? found : null;
      },
      lookupUser: async (login: string) => { const user = users[login.toLowerCase()]; return user ? { ...user, name: "", avatarUrl: "", url: `https://github.com/${user.login}` } : null; },
      installed: async (owner: string, repo: string) => installed.includes(`${owner}/${repo}`),
      repository: async (owner: string, repo: string) => ({ fullName: moved[`${owner}/${repo}`] || `${owner}/${repo}`, ownerType }),
      isCollaborator: async (owner: string, repo: string, login: string) => members.has(key(owner, repo, login)),
      collaboratorRole: async (owner: string, repo: string, login: string) => { const k = key(owner, repo, login); return members.has(k) ? sticky.get(k) || members.get(k)! : null; },
      invite: async (owner: string, repo: string, login: string, role = "push") => {
        calls.push(`invite ${owner}/${repo} ${login} ${role}`);
        const k = key(owner, repo, login);
        if (members.has(k)) { members.set(k, role); return null; }
        const id = next++; invites.set(id, { key: k, role }); return id;
      },
      updateInvite: async (owner: string, repo: string, id: number, role: string) => { calls.push(`update-invite ${owner}/${repo} ${id} ${role}`); const invite = invites.get(id); if (!invite) throw new Error("Changing the GitHub invite failed (404)"); invite.role = role; },
      cancelInvite: async (owner: string, repo: string, id: number) => { calls.push(`cancel ${owner}/${repo} ${id}`); invites.delete(id); },
      removeCollaborator: async (owner: string, repo: string, login: string) => { calls.push(`remove ${owner}/${repo} ${login}`); members.delete(key(owner, repo, login)); },
      authorizeUrl: (state: string) => `https://github.com/login/oauth/authorize?state=${state}`,
      verifyUser: async (code: string) => code === "good" ? { id: 42, login: "asha-dev" } : code === "other" ? { id: 7, login: "dev-p" } : Promise.reject(new Error("bad")),
    } as any,
  };
}

const intern = (applicationId: string) => ({ id: `acct-${applicationId}`, role: "intern" as const, name: "Intern", email: "i@example.test", applicationId, sessionVersion: 1 });
const manager = { id: "m1", role: "company" as const, staffRole: "manager", permissions: ["projects.read", "projects.manage"], name: "M", email: "m@example.test", applicationId: null, sessionVersion: 1 };
const admin = { ...manager, id: "admin1", staffRole: "admin", name: "Admin" };

function setup({ github = fakeGithub(), team = ["a1"], repoUrl = "https://github.com/Olentra/API" } = {}) {
  const db = fakeDb();
  let clock = Date.parse("2026-11-24T10:00:00Z");
  const logs: string[] = [];
  const access = createGithubAccess({ collection: db.collection, github: github.app, now: () => clock, logger: { warn: m => logs.push(m), error: m => logs.push(m) } });
  const projects = db.collection("projects"), applications = db.collection("applications"), interns = db.collection("interns");
  void projects.insertOne({ _id: "p1", name: "Orchestrator", team, links: [{ id: "LNK-1", kind: "repository", label: "API", url: repoUrl, access: {} }, { id: "LNK-2", kind: "docs", label: "Docs", url: "https://docs.test" }] });
  for (const id of ["a1", "a2"]) {
    void applications.insertOne({ _id: id, name: id });
    void interns.insertOne({ _id: `INT-${id}`, applicationId: id, status: "Active" });
  }
  const connect = (id: string, login: string, githubId: number) => applications.updateOne({ _id: id }, { $set: { githubAccount: { id: githubId, login } } });
  /** Sets a field on the repository link, for example "role" or "overrides". */
  const setLink = (field: string, value: unknown) => projects.updateOne({ _id: "p1" }, { $set: { [`links.0.${field}`]: value } });
  const audits = () => [...db.rows("staff_audit").values()].map((row: any) => row.action);
  return { db, access, github, logs, connect, setLink, audits, advance: (ms: number) => { clock += ms; }, project: () => db.rows("projects").get("p1") };
}

test("parses only github.com repository URLs", () => {
  expect(parseGithubRepo("https://github.com/Olentra/API.git")).toEqual({ owner: "olentra", repo: "api" });
  expect(parseGithubRepo("https://github.com/olentra/api/tree/dev")).toEqual({ owner: "olentra", repo: "api" });
  for (const url of ["http://github.com/a/b", "https://gitlab.com/a/b", "https://github.com/a", "https://evil.com/github.com/a/b", "not a url", null]) expect(parseGithubRepo(url)).toBeNull();
});

test("the feature stays off until every GitHub setting is present", () => {
  expect(readGithubConfig({ GITHUB_APP_ID: "1" } as any)).toBeNull();
  const config = readGithubConfig({ GITHUB_APP_ID: "1", GITHUB_APP_SLUG: "s", GITHUB_APP_CLIENT_ID: "c", GITHUB_APP_CLIENT_SECRET: "x", GITHUB_APP_PRIVATE_KEY: "line1\\nline2", INTERNSHIP_SITE_ORIGIN: "https://www.olentratechnologies.com/" } as any);
  expect(config).toMatchObject({ privateKey: "line1\nline2", callbackUrl: "https://www.olentratechnologies.com/intern/portal/github/callback" });
});

test("invites a connected team member, then marks access granted once they accept", async () => {
  const { access, github, connect, project, db } = setup();
  expect(await access.reconcile()).toMatchObject({ invited: 0 });
  expect(github.calls).toEqual([]);
  await connect("a1", "asha-dev", 42);
  expect(await access.reconcile()).toMatchObject({ invited: 1 });
  expect(github.calls).toEqual(["invite olentra/api asha-dev push"]);
  expect(project().links[0].access.a1).toMatchObject({ status: "invited", source: "github", login: "asha-dev", role: "push" });
  expect(project().links[0].github).toEqual({ installed: true, ownerType: "Organization" });
  expect(project().links[1].access).toBeUndefined();

  await access.reconcile();
  expect(github.calls).toHaveLength(1);
  github.accept("olentra", "api", "asha-dev");
  expect(await access.reconcile()).toMatchObject({ granted: 1 });
  expect(project().links[0].access.a1).toMatchObject({ status: "granted", source: "github" });
  const [notice] = [...db.rows("notifications").values()];
  expect(notice).toMatchObject({ applicationId: "a1", title: "Repository access granted" });
  const projectWrites = db.writes.filter(w => w.name === "projects").length;
  await access.reconcile();
  expect(db.writes.filter(w => w.name === "projects").length).toBe(projectWrites);
});

test("interns see invited and granted states, never other interns' access", () => {
  const links = [{ id: "L", kind: "repository", url: "https://github.com/o/r", github: { installed: true }, access: { a1: { status: "invited", source: "github" }, a2: { status: "granted", source: "github" } } }];
  expect(internLinks(links, "a1")[0]).toMatchObject({ myAccess: "invited", automatic: true });
  expect(internLinks(links, "a2")[0]).toMatchObject({ myAccess: "granted" });
  expect(JSON.stringify(internLinks(links, "a1"))).not.toContain("a2");
});

test("removing an intern from the team, finishing, or disconnecting takes access away", async () => {
  const { access, github, connect, db } = setup({ team: ["a1", "a2"] });
  await connect("a1", "asha-dev", 42); await connect("a2", "dev-p", 7);
  await access.reconcile();
  github.accept("olentra", "api", "asha-dev");
  await access.reconcile();
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: { team: [] } });
  await access.reconcile();
  expect(github.calls).toContain("remove olentra/api asha-dev");
  expect(github.calls.some(call => call.startsWith("cancel olentra/api"))).toBe(true);
  expect(db.rows("github_grants").size).toBe(0);

  const second = setup();
  await second.connect("a1", "asha-dev", 42);
  await second.access.reconcile();
  await second.db.collection("interns").updateOne({ _id: "INT-a1" }, { $set: { status: "Completed" } });
  await second.access.reconcile();
  expect(second.github.calls).toEqual(["invite olentra/api asha-dev push", "cancel olentra/api 100"]);
  expect(second.project().links[0].access.a1).toMatchObject({ status: "pending" });
});

test("people who already had access are never removed", async () => {
  const github = fakeGithub({ collaborators: ["olentra/api:asha-dev"] });
  const { access, connect, db } = setup({ github });
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  expect(github.calls).toEqual([]);
  expect(db.rows("github_grants").get("olentra/api#a1").status).toBe("preexisting");
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: { team: [] } });
  await access.reconcile();
  expect(github.calls).toEqual([]);
  expect(github.members.has("olentra/api:asha-dev")).toBe(true);
});

test("repositories without the app, or not on GitHub, are left to manual tracking", async () => {
  for (const repoUrl of ["https://github.com/someone-else/repo", "https://gitlab.com/olentra/api"]) {
    const { access, github, connect, project } = setup({ repoUrl });
    await connect("a1", "asha-dev", 42);
    await access.reconcile();
    expect(github.calls).toEqual([]);
    expect(project().links[0].access.a1).toBeUndefined();
  }
  const { access, connect, project } = setup({ repoUrl: "https://github.com/someone-else/repo" });
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  expect(project().links[0].github).toEqual({ installed: false });
});

test("expired invites are sent again, and staff can resend sooner", async () => {
  const { access, github, connect, advance } = setup();
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  advance(8 * 86_400_000);
  await access.reconcile();
  expect(github.calls.filter(call => call.startsWith("invite"))).toHaveLength(2);
  await access.execute("github.resend", { projectId: "p1", applicationId: "a1" }, manager);
  await access.reconcile();
  expect(github.calls.filter(call => call.startsWith("invite"))).toHaveLength(3);
  await expect(access.execute("github.resend", { projectId: "p1", applicationId: "a1" }, intern("a1"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(access.execute("github.resend", { projectId: "p1", applicationId: "a9" }, manager)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("a large unexpected drop in access is not applied", async () => {
  const github = fakeGithub();
  const { access, db, logs } = setup({ github });
  const grants = db.collection("github_grants");
  for (let i = 0; i <= MAX_REVOCATIONS_PER_RUN; i++) await grants.insertOne({ _id: `olentra/api#x${i}`, owner: "olentra", repo: "api", applicationId: `x${i}`, login: `u${i}`, githubUserId: i, status: "granted" });
  await access.reconcile();
  expect(github.calls).toEqual([]);
  expect(db.rows("github_grants").size).toBe(MAX_REVOCATIONS_PER_RUN + 1);
  expect(logs.some(line => line.includes("too many removals"))).toBe(true);
});

test("connecting GitHub verifies the sign-in belongs to this intern", async () => {
  const { access, db } = setup();
  const { url } = await access.execute("github.connectUrl", {}, intern("a1")) as { url: string };
  const state = new URL(url).searchParams.get("state")!;
  await expect(access.execute("github.connect", { code: "good", state }, intern("a2"))).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  // The state is single-use, even after a mismatch.
  await expect(access.execute("github.connect", { code: "good", state }, intern("a1"))).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const fresh = new URL((await access.execute("github.connectUrl", {}, intern("a1")) as { url: string }).url).searchParams.get("state")!;
  expect(await access.execute("github.connect", { code: "good", state: fresh }, intern("a1"))).toMatchObject({ login: "asha-dev" });
  expect(db.rows("applications").get("a1")).toMatchObject({ githubAccount: { id: 42, login: "asha-dev" }, github: "https://github.com/asha-dev" });

  const other = new URL((await access.execute("github.connectUrl", {}, intern("a2")) as { url: string }).url).searchParams.get("state")!;
  await expect(access.execute("github.connect", { code: "good", state: other }, intern("a2"))).rejects.toMatchObject({ code: "CONFLICT" });
  const bad = new URL((await access.execute("github.connectUrl", {}, intern("a2")) as { url: string }).url).searchParams.get("state")!;
  await expect(access.execute("github.connect", { code: "nope", state: bad }, intern("a2"))).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  await access.execute("github.disconnect", {}, intern("a1"));
  expect(db.rows("applications").get("a1").githubAccount).toBeUndefined();
  await expect(access.execute("github.connectUrl", {}, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("connect fails with a clear message when GitHub isn't set up", async () => {
  const db = fakeDb();
  const access = createGithubAccess({ collection: db.collection, github: null });
  expect(access.enabled).toBe(false);
  await expect(access.execute("github.connectUrl", {}, intern("a1"))).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  await expect(access.execute("github.repositories", {}, manager)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: expect.stringContaining("Paste the repository link") });
  expect(await access.reconcile()).toEqual({ skipped: true });
});

test("the GitHub client signs as the app and sends the invite with an installation token", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const requests: { url: string; init: RequestInit }[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/repos/olentra/api/installation")) return Response.json({ id: 9 });
    if (url.endsWith("/app/installations/9/access_tokens")) return Response.json({ token: "inst-token", expires_at: "2099-01-01T00:00:00Z" }, { status: 201 });
    if (url.includes("/collaborators/asha-dev") && init.method === "PUT") return Response.json({ id: 555 }, { status: 201 });
    return new Response(null, { status: 404 });
  };
  const app = createGithubApp({ appId: "123", slug: "s", clientId: "c", clientSecret: "x", privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(), callbackUrl: "https://site/cb" }, fetcher);
  expect(await app.invite("olentra", "api", "asha-dev")).toBe(555);
  const jwt = String((requests[0]!.init.headers as any).Authorization).replace("Bearer ", "");
  const [header, payload, signature] = jwt.split(".");
  expect(createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(publicKey, Buffer.from(signature!, "base64url"))).toBe(true);
  expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toMatchObject({ iss: "123" });
  expect((requests[2]!.init.headers as any).Authorization).toBe("Bearer inst-token");
  expect(JSON.parse(String(requests[2]!.init.body))).toEqual({ permission: "push" });
  expect(await app.isCollaborator("olentra", "api", "asha-dev")).toBe(false);
  expect(requests.filter(r => r.url.endsWith("/access_tokens"))).toHaveLength(1);
  expect(await app.installed("someone", "repo")).toBe(false);
});

test("only interns chosen for a repository link are invited", async () => {
  const { access, github, connect, db } = setup({ team: ["a1", "a2"] });
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: { "links.0.members": ["a2"] } });
  await connect("a1", "asha-dev", 42); await connect("a2", "dev-p", 7);
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api dev-p push"]);
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: { "links.0.visibleToInterns": false } });
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api dev-p push", "cancel olentra/api 100"]);
});

async function shareWithTeam(db: ReturnType<typeof fakeDb>, members: string[], explicit: string[] = []) {
  await db.collection("teams").insertOne({ _id: "T1", name: "Orion", status: "Active", members, projectIds: ["p1"] });
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: {
    teamIds: ["T1"], "links.0.teamIds": ["T1"], "links.0.members": explicit, "links.0.audienceVersion": 1,
  } });
}

test("private repository grants follow the live team roster and require project membership", async () => {
  const { access, db, connect, github, project } = setup({ team: ["a1", "a2"] });
  await shareWithTeam(db, ["a1"]);
  await connect("a1", "asha-dev", 42);
  await connect("a2", "dev-p", 7);
  const check = await access.execute("github.checkLink", { projectId: "p1", linkId: "LNK-1" }, manager);
  expect(check).toMatchObject({ link: { members: [], teamIds: ["T1"], resolvedMemberIds: ["a1"] } });
  expect(project().links[0].resolvedMemberIds).toBeUndefined();
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api asha-dev push"]);
  expect(project().links[0].access.a2).toBeUndefined();

  // The initial member was added directly to the project before joining Orion.
  // Leaving Orion takes only their team entitlement away.
  await db.collection("teams").updateOne({ _id: "T1" }, { $set: { members: ["a2"] } });
  await access.reconcile();
  expect(github.calls.slice(1)).toEqual(["cancel olentra/api 100", "invite olentra/api dev-p push"]);
  expect(project().links[0].access.a1).toBeUndefined();
  await db.collection("teams").updateOne({ _id: "T1" }, { $set: { status: "Archived" } });
  await access.reconcile();
  expect(github.calls.at(-1)).toBe("cancel olentra/api 101");
  await db.collection("teams").updateOne({ _id: "T1" }, { $set: { status: "Active" } });
  await access.reconcile();
  expect(github.calls.at(-1)).toBe("invite olentra/api dev-p push");
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: { team: ["a1"] } });
  await access.reconcile();
  expect(github.calls.at(-1)).toBe("cancel olentra/api 102");
});

test("resend, inspection by mentors, and adoption respect the resource's team audience", async () => {
  const { db, access, connect, advance } = setup({ team: ["a1", "a2"] });
  await shareWithTeam(db, ["a1"]);
  await connect("a1", "asha-dev", 42);
  await connect("a2", "dev-p", 7);
  await access.reconcile();
  const mentor = { ...manager, staffRole: "mentor" };
  await db.collection("interns").updateOne({ applicationId: "a2" }, { $set: { mentorId: mentor.id } });
  const params = { applicationId: "a1", projectId: "p1", linkId: "LNK-1" };
  await expect(access.execute("github.checkLink", params, mentor)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(access.execute("github.resend", params, mentor)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(access.execute("github.resend", { ...params, linkId: "LNK-2" }, manager)).rejects.toMatchObject({ code: "CONFLICT" });
  // The worker has not yet reconciled this departure.
  advance(2 * 3600_000);
  await db.collection("teams").updateOne({ _id: "T1" }, { $set: { members: ["a2"] } });
  await expect(access.execute("github.resendMine", { projectId: "p1" }, intern("a1"))).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(access.execute("github.resend", params, manager)).rejects.toMatchObject({ code: "CONFLICT" });
  const grant = db.rows("github_grants").get("olentra/api#a1");
  expect(grant.invitedAt.getTime()).toBeGreaterThan(0);
  grant.status = "preexisting";
  await expect(access.execute("github.adopt", params, admin)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(grant.status).toBe("preexisting");
});

test("overlapping project access keeps the lower remaining role and consumes a team removal only once", async () => {
  const { access, db, connect, github, project, setLink } = setup({ team: ["a1", "a2"] });
  await shareWithTeam(db, ["a1"], ["a2"]);
  await setLink("role", "maintain");
  await db.collection("projects").insertOne({ _id: "p2", team: ["a1"], links: [
    { id: "other", kind: "repository", url: "https://github.com/olentra/api.git", role: "pull", access: {} },
  ] });
  await connect("a1", "asha-dev", 42);
  await connect("a2", "dev-p", 7);
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api asha-dev maintain", "invite olentra/api dev-p maintain"]);
  await markTeamRevocations(db.collection, {} as any, project(), project().links[0], ["a1"]);
  await db.collection("teams").updateOne({ _id: "T1" }, { $set: { status: "Archived" } });
  await access.reconcile();
  expect(github.calls.slice(2)).toEqual(["update-invite olentra/api 100 pull"]);
  expect(project().links[0].access.a1).toBeUndefined();
  expect(project().links[0].access.a2).toMatchObject({ role: "maintain" });
  expect(db.rows("projects").get("p2").links[0].access.a1).toMatchObject({ role: "pull" });
  expect(db.rows("github_grants").get("olentra/api#a1").teamRevocation).toBeUndefined();
});

test("50 deliberate team removals revoke collaborators and cancel invites despite unrelated unexplained drops", async () => {
  const team = Array.from({ length: 50 }, (_, i) => `m${i}`);
  const { access, db, github, project, logs } = setup({ team });
  await shareWithTeam(db, team);
  for (const [i, id] of team.entries()) {
    await db.collection("applications").insertOne({ _id: id, githubAccount: { id: 1000 + i, login: id } });
    await db.collection("interns").insertOne({ _id: `INT-${id}`, applicationId: id, status: "Active" });
  }
  expect(await access.reconcile()).toMatchObject({ invited: 50 });
  for (const id of team.slice(0, 24)) github.accept("olentra", "api", id);
  expect(await access.reconcile()).toMatchObject({ granted: 24 });
  github.accept("olentra", "api", "m24"); // Accepted just before archive.

  for (let i = 0; i <= MAX_REVOCATIONS_PER_RUN; i++) {
    await db.collection("github_grants").insertOne({ _id: `olentra/api#x${i}`, owner: "olentra", repo: "api", applicationId: `x${i}`, login: `u${i}`, githubUserId: i, status: "granted" });
  }
  await markTeamRevocations(db.collection, {} as any, project(), project().links[0], team);
  await db.collection("teams").updateOne({ _id: "T1" }, { $set: { status: "Archived" } });
  // Retry while the account is disabled. The intent stays on the original grant.
  await access.execute("github.setAccount", { account: "olentra", enabled: false }, admin);
  expect(await access.reconcile()).toMatchObject({ revoked: 0 });
  expect(db.rows("github_grants").get("olentra/api#m1").teamRevocation).toMatchObject({ projectId: "p1", linkId: "LNK-1" });
  await access.execute("github.setAccount", { account: "olentra", enabled: true }, admin);
  expect(await access.reconcile()).toMatchObject({ revoked: 50 });
  expect(github.calls.filter(call => call.startsWith("remove "))).toHaveLength(25);
  expect(github.members.size).toBe(0);
  expect(github.invites.size).toBe(0);
  expect(db.rows("github_grants").size).toBe(MAX_REVOCATIONS_PER_RUN + 1);
  expect(logs.some(message => message.includes("too many removals"))).toBe(true);
});

test("test accounts and test projects never generate team GitHub invitations", async () => {
  const { db, connect, access, github } = setup();
  await shareWithTeam(db, ["a1"]);
  await connect("a1", "asha-dev", 42);
  await db.collection("applications").updateOne({ _id: "a1" }, { $set: { test: true } });
  await access.reconcile();
  const params = { projectId: "p1", applicationId: "a1", linkId: "LNK-1" };
  expect(await access.execute("github.checkLink", params, admin)).toMatchObject({ link: { github: { installed: false } } });
  await expect(access.execute("github.resend", params, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  await db.collection("applications").updateOne({ _id: "a1" }, { $unset: { test: "" } });
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: { test: true } });
  await access.reconcile();
  expect(github.calls).toEqual([]);
  expect(db.rows("github_grants").size).toBe(0);
});

test("staff can list company repositories; results are cached until refreshed", async () => {
  const github = fakeGithub();
  let calls = 0;
  github.app.companyRepositories = async () => { calls++; return [{ fullName: "olentra/api", name: "api", owner: "olentra", url: "https://github.com/olentra/api", private: true, archived: false, description: "API", updatedAt: "2026-11-24T00:00:00Z" }]; };
  const { access } = setup({ github });
  const first: any = await access.execute("github.repositories", {}, manager);
  expect(first.repositories.map((repo: any) => repo.fullName)).toEqual(["olentra/api"]);
  expect(first.installUrl).toContain("/apps/olentra-intern-access/");
  await access.execute("github.repositories", {}, manager);
  expect(calls).toBe(1);
  await access.execute("github.repositories", { refresh: true }, manager);
  expect(calls).toBe(2);
  await expect(access.execute("github.repositories", {}, intern("a1"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  github.app.companyRepositories = async () => { throw new Error("boom"); };
  await expect(access.execute("github.repositories", { refresh: true }, manager)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});

test("the repository list only includes the company account's repositories", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const repo = (owner: string, name: string, pushed: string, extra = {}) => ({ full_name: `${owner}/${name}`, name, owner: { login: owner }, html_url: `https://github.com/${owner}/${name}`, private: true, archived: false, description: null, pushed_at: pushed, ...extra });
  const fetcher = async (url: string) => {
    if (url.endsWith("/app")) return Response.json({ owner: { login: "OlentraTech" } });
    if (url.includes("/app/installations?")) return Response.json([{ id: 1, account: { login: "olentratech" } }, { id: 2, account: { login: "stranger" } }]);
    if (url.endsWith("/app/installations/1/access_tokens")) return Response.json({ token: "t1", expires_at: "2099-01-01T00:00:00Z" }, { status: 201 });
    if (url.includes("/installation/repositories")) return Response.json({ repositories: [repo("olentratech", "old", "2026-01-01T00:00:00Z"), repo("olentratech", "new", "2026-11-01T00:00:00Z", { description: "Fresh" })] });
    throw new Error(`unexpected ${url}`);
  };
  const app = createGithubApp({ appId: "1", slug: "s", clientId: "c", clientSecret: "x", privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(), callbackUrl: "https://site/cb" }, fetcher as any);
  const repositories = await app.companyRepositories();
  expect(repositories.map(item => item.fullName)).toEqual(["olentratech/new", "olentratech/old"]);
  expect(repositories[0]).toMatchObject({ url: "https://github.com/olentratech/new", private: true, description: "Fresh" });
  expect(repositories[1]!.description).toBe("");
});

// ---- Access levels, pause, end dates, repository moves and hand-added access. ----

test("invites with the chosen role and keeps it in line while the invite is open and after it's accepted", async () => {
  const { access, github, connect, setLink, project, db, audits } = setup();
  await setLink("role", "pull");
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api asha-dev pull"]);
  expect(project().links[0].access.a1).toMatchObject({ status: "invited", role: "pull" });

  // A per-intern role changes the open invite instead of sending another.
  await setLink("overrides", { a1: { role: "triage" } });
  expect(await access.reconcile()).toMatchObject({ roleChanged: 1 });
  expect(github.calls.at(-1)).toBe("update-invite olentra/api 100 triage");
  expect(db.rows("github_grants").get("olentra/api#a1")).toMatchObject({ status: "invited", role: "triage" });

  github.accept("olentra", "api", "asha-dev");
  await access.reconcile();
  expect(project().links[0].access.a1).toMatchObject({ status: "granted", role: "triage" });
  expect([...db.rows("notifications").values()].at(-1)).toMatchObject({ title: "Repository access granted", body: expect.stringContaining("Triage access") });

  // Once they have access, a new role is applied to the collaborator.
  await setLink("overrides", { a1: { role: "push" } });
  expect(await access.reconcile()).toMatchObject({ roleChanged: 1 });
  expect(github.calls.at(-1)).toBe("invite olentra/api asha-dev push");
  expect(github.members.get("olentra/api:asha-dev")).toBe("push");
  expect(project().links[0].access.a1).toMatchObject({ status: "granted", role: "push" });
  expect([...db.rows("notifications").values()].at(-1)).toMatchObject({ title: "Repository access changed", body: "Your access to olentra/api is now Write." });
  expect(audits()).toEqual(expect.arrayContaining(["github.invited", "github.roleChanged", "github.granted"]));
});

test("two links to one repository give the higher role", async () => {
  const { access, github, connect, db } = setup();
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: { links: [
    { id: "LNK-1", kind: "repository", label: "API", url: "https://github.com/olentra/api", role: "pull", access: {} },
    { id: "LNK-3", kind: "repository", label: "API (dev)", url: "https://github.com/olentra/api/tree/dev", role: "maintain", access: {} },
  ] } });
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api asha-dev maintain"]);
});

test("repositories owned by a personal account always get Write, whatever the dashboard says", async () => {
  const github = fakeGithub({ ownerType: "User" });
  const { access, connect, setLink, project } = setup({ github });
  await setLink("role", "pull");
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api asha-dev push"]);
  expect(project().links[0].github).toEqual({ installed: true, ownerType: "User" });
  expect(internLinks(project().links, "a1")[0]).toMatchObject({ myRole: "push", myAccess: "invited" });
});

test("pausing or ending access removes it, and resuming invites again", async () => {
  const { access, github, connect, setLink, project, db, audits } = setup();
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  github.accept("olentra", "api", "asha-dev");
  await access.reconcile();

  await setLink("overrides", { a1: { paused: true } });
  await access.reconcile();
  expect(github.calls.at(-1)).toBe("remove olentra/api asha-dev");
  expect(db.rows("github_grants").size).toBe(0);
  expect(project().links[0].access.a1).toMatchObject({ status: "pending" });
  expect(internLinks(project().links, "a1")[0]).toMatchObject({ myAccess: "paused" });
  expect([...db.rows("notifications").values()].at(-1)).toMatchObject({ title: "Repository access paused" });
  const revoked: any = [...db.rows("staff_audit").values()].find((row: any) => row.action === "github.revoked");
  expect(revoked).toMatchObject({ actorName: "GitHub sync", targetId: "olentra/api", detail: { applicationId: "a1", reason: "paused" } });

  await setLink("overrides", {});
  await access.reconcile();
  expect(github.calls.at(-1)).toBe("invite olentra/api asha-dev push");

  // The clock reads 24 Nov 2026; access that ended on the 23rd is removed.
  await setLink("overrides", { a1: { until: "2026-11-23" } });
  await access.reconcile();
  expect(github.calls.at(-1)).toBe("cancel olentra/api 101");
  expect(internLinks(project().links, "a1", "2026-11-24")[0]).toMatchObject({ myAccess: "ended", myUntil: "2026-11-23" });
  expect([...db.rows("notifications").values()].at(-1)).toMatchObject({ title: "Repository access ended" });
  expect(audits().filter(action => action === "github.revoked")).toHaveLength(2);

  // The last day itself still has access.
  await setLink("overrides", { a1: { until: "2026-11-24" } });
  await access.reconcile();
  expect(github.calls.at(-1)).toBe("invite olentra/api asha-dev push");
});

test("pausing a whole cohort isn't blocked by the safety limit on removals", async () => {
  const github = fakeGithub();
  const team = Array.from({ length: MAX_REVOCATIONS_PER_RUN + 3 }, (_, i) => `x${i}`);
  const { access, db, setLink, logs } = setup({ github, team });
  for (const [i, id] of team.entries()) {
    await db.collection("applications").insertOne({ _id: id, githubAccount: { id: 1000 + i, login: `u${i}` } });
    await db.collection("interns").insertOne({ _id: `INT-${id}`, applicationId: id, status: "Active" });
    await db.collection("github_grants").insertOne({ _id: `olentra/api#${id}`, owner: "olentra", repo: "api", applicationId: id, login: `u${i}`, githubUserId: 1000 + i, status: "granted", role: "push", checkedAt: new Date("2026-11-24T10:00:00Z") });
    github.members.set(`olentra/api:u${i}`, "push");
  }
  await setLink("overrides", Object.fromEntries(team.map(id => [id, { paused: true }])));
  expect(await access.reconcile()).toMatchObject({ revoked: team.length });
  expect(db.rows("github_grants").size).toBe(0);
  expect(logs.some(line => line.includes("too many removals"))).toBe(false);
});

test("a role changed on GitHub by hand is put back once a day, then reported", async () => {
  const { access, github, connect, project, advance, audits } = setup();
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  github.accept("olentra", "api", "asha-dev");
  await access.reconcile();
  const calls = github.calls.length;

  github.members.set("olentra/api:asha-dev", "admin");
  advance(ROLE_CHECK_MS + 1);
  expect(await access.reconcile()).toMatchObject({ roleRestored: 1 });
  expect(github.calls.slice(calls)).toEqual(["invite olentra/api asha-dev push"]);
  expect(github.members.get("olentra/api:asha-dev")).toBe("push");
  expect(audits()).toContain("github.roleRestored");

  // Something the sync can't change (such as an organization's base role) is shown, not fought.
  github.sticky.set("olentra/api:asha-dev", "maintain");
  advance(ROLE_CHECK_MS + 1);
  await access.reconcile();
  expect(github.calls.length).toBe(calls + 1);
  expect(project().links[0].access.a1).toMatchObject({ status: "granted", role: "push", actualRole: "maintain" });
  github.sticky.clear();

  // Removed on GitHub by hand: reported, and only invited again when staff resend.
  github.members.delete("olentra/api:asha-dev");
  advance(ROLE_CHECK_MS + 1);
  await access.reconcile();
  expect(project().links[0].access.a1).toMatchObject({ actualRole: "none" });
  expect(github.calls.length).toBe(calls + 1);
  await access.execute("github.resend", { projectId: "p1", applicationId: "a1" }, manager);
  await access.reconcile();
  expect(github.calls.at(-1)).toBe("invite olentra/api asha-dev push");
});

test("a repository moved to an organization keeps its interns managed", async () => {
  const { access, github, connect, project, db, audits } = setup();
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  github.accept("olentra", "api", "asha-dev");
  await access.reconcile();
  const calls = github.calls.length;

  github.move("olentra/api", "Olentra-Org/api");
  expect(await access.reconcile()).toMatchObject({ moved: 1 });
  expect(project().links[0].url).toBe("https://github.com/Olentra-Org/api");
  expect([...db.rows("github_grants").keys()]).toEqual(["olentra-org/api#a1"]);
  expect(project().links[0].access.a1).toMatchObject({ status: "granted" });
  expect(github.calls.slice(calls)).toEqual([]);
  expect(audits()).toContain("github.repositoryMoved");
});

test("access added by hand is left alone until an admin takes it over", async () => {
  const github = fakeGithub({ collaborators: ["olentra/api:asha-dev=admin"] });
  const { access, connect, setLink, project, db, audits } = setup({ github });
  await setLink("role", "pull");
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  expect(github.calls).toEqual([]);
  expect(project().links[0].access.a1).toMatchObject({ status: "granted", role: "admin", handAdded: true });

  const params = { projectId: "p1", linkId: "LNK-1", applicationId: "a1" };
  await expect(access.execute("github.adopt", params, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(access.execute("github.adopt", { ...params, linkId: "LNK-2" }, admin)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await access.execute("github.adopt", params, admin)).toMatchObject({ adopted: true });
  expect(db.rows("github_grants").get("olentra/api#a1")).toMatchObject({ status: "granted", role: "admin", adoptedBy: "admin1" });
  expect(audits()).toContain("github.adopted");
  await expect(access.execute("github.adopt", params, admin)).rejects.toMatchObject({ code: "CONFLICT" });

  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api asha-dev pull"]);
  expect(project().links[0].access.a1).toMatchObject({ status: "granted", role: "pull" });
  expect(project().links[0].access.a1.handAdded).toBeUndefined();
});

test("the GitHub client sends roles, changes open invites and reads roles back", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const requests: { url: string; init: RequestInit }[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/installation")) return Response.json({ id: 9 });
    if (url.endsWith("/access_tokens")) return Response.json({ token: "t", expires_at: "2099-01-01T00:00:00Z" }, { status: 201 });
    if (url.endsWith("/collaborators/asha-dev") && init.method === "PUT") return new Response(null, { status: 204 });
    if (url.endsWith("/invitations/77") && init.method === "PATCH") return Response.json({ id: 77 });
    if (url.endsWith("/collaborators/asha-dev/permission")) return Response.json({ permission: "write", role_name: "maintain" });
    if (url.endsWith("/collaborators/nobody/permission")) return Response.json({ permission: "none", role_name: "" });
    if (url.endsWith("/repos/olentra/api")) return Response.json({ full_name: "Olentra-Org/api", owner: { type: "Organization" } });
    return new Response(null, { status: 404 });
  };
  const app = createGithubApp({ appId: "1", slug: "s", clientId: "c", clientSecret: "x", privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(), callbackUrl: "https://site/cb" }, fetcher as any);
  expect(await app.invite("olentra", "api", "asha-dev", "pull")).toBeNull();
  expect(JSON.parse(String(requests.find(r => r.init.method === "PUT")!.init.body))).toEqual({ permission: "pull" });
  await app.updateInvite("olentra", "api", 77, "push");
  expect(JSON.parse(String(requests.find(r => r.init.method === "PATCH")!.init.body))).toEqual({ permissions: "write" });
  expect(await app.collaboratorRole("olentra", "api", "asha-dev")).toBe("maintain");
  expect(await app.collaboratorRole("olentra", "api", "nobody")).toBeNull();
  expect(await app.repository("olentra", "api")).toEqual({ fullName: "Olentra-Org/api", ownerType: "Organization" });
  await expect(app.updateInvite("olentra", "api", 78, "push")).rejects.toThrow("Changing the GitHub invite failed (404)");
});

test("extra company accounts make an organization's repositories appear in the picker", async () => {
  const config = readGithubConfig({ GITHUB_APP_ID: "1", GITHUB_APP_SLUG: "s", GITHUB_APP_CLIENT_ID: "c", GITHUB_APP_CLIENT_SECRET: "x", GITHUB_APP_PRIVATE_KEY: "k", GITHUB_COMPANY_ACCOUNTS: "Olentra-Org, not a login!," } as any);
  expect(config!.companyAccounts).toEqual(["olentra-org"]);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const repo = (owner: string, name: string, type: string) => ({ full_name: `${owner}/${name}`, name, owner: { login: owner, type }, html_url: `https://github.com/${owner}/${name}`, private: true, archived: false, description: null, pushed_at: "2026-11-01T00:00:00Z" });
  const fetcher = async (url: string) => {
    if (url.endsWith("/app")) return Response.json({ owner: { login: "olentratech" } });
    if (url.includes("/app/installations?")) return Response.json([{ id: 1, account: { login: "olentratech" } }, { id: 2, account: { login: "Olentra-Org" } }, { id: 3, account: { login: "stranger" } }]);
    if (url.endsWith("/access_tokens")) return Response.json({ token: "t", expires_at: "2099-01-01T00:00:00Z" }, { status: 201 });
    if (url.includes("/installation/repositories")) return Response.json({ repositories: [repo("olentratech", "old", "User"), repo("Olentra-Org", "api", "Organization"), repo("stranger", "x", "User")] });
    throw new Error(`unexpected ${url}`);
  };
  const app = createGithubApp({ ...config!, privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString() }, fetcher as any);
  const repositories = await app.companyRepositories();
  // Both company installations are read (this fake returns the same list for each); strangers never appear.
  expect([...new Set(repositories.map(item => `${item.fullName}:${item.ownerType}`))].sort()).toEqual(["Olentra-Org/api:Organization", "olentratech/old:User"]);
});

// ---- Several GitHub accounts: a personal account and an organization, chosen from the dashboard. ----

test("staff see every account the app is installed on, and only admins choose which ones are used", async () => {
  const github = fakeGithub({ accounts: ["olentra", "olentra-org", "stranger"], defaults: ["olentra"] });
  const { access, audits, db } = setup({ github });
  const list = async (actor: any = manager) => ((await access.execute("github.accounts", {}, actor)) as any);
  const first = await list();
  expect(first.canChange).toBe(false);
  expect(first.installUrl).toContain("/apps/olentra-intern-access/installations/new");
  expect(first.accounts.map((row: any) => `${row.key}:${row.enabled}:${row.type}`)).toEqual(["olentra:true:User", "olentra-org:false:Organization", "stranger:false:User"]);
  expect(first.accounts[0]).toMatchObject({ appOwner: true, byDefault: "owner", chosen: null, installed: true, rolesSupported: false });
  expect(first.accounts[1]).toMatchObject({ appOwner: false, byDefault: null, rolesSupported: true, settingsUrl: expect.stringContaining("/installations/2") });

  await expect(access.execute("github.setAccount", { account: "olentra-org", enabled: true }, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(access.execute("github.accounts", {}, intern("a1"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(access.execute("github.setAccount", { account: "not an account!", enabled: true }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(access.execute("github.setAccount", { account: "olentra-org", enabled: "yes" }, admin)).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  const turnedOn: any = await access.execute("github.setAccount", { account: "Olentra-Org", enabled: true }, admin);
  expect(turnedOn).toMatchObject({ account: "olentra-org", enabled: true });
  expect(turnedOn.accounts.find((row: any) => row.key === "olentra-org")).toMatchObject({ enabled: true, chosen: true });
  expect(db.rows("github_accounts").get("olentra-org")).toMatchObject({ enabled: true, updatedBy: "admin1" });
  // Even the app owner's own account can be switched off.
  await access.execute("github.setAccount", { account: "olentra", enabled: false }, admin);
  expect((await list(admin)).accounts.map((row: any) => `${row.key}:${row.enabled}`)).toEqual(["olentra-org:true", "olentra:false", "stranger:false"]);
  expect((await list(admin)).canChange).toBe(true);
  expect(audits()).toEqual(["github.accountEnabled", "github.accountDisabled"]);
});

test("an account that is switched on but doesn't have the app yet is listed with what to do", async () => {
  const github = fakeGithub({ accounts: ["olentra"], defaults: ["olentra"] });
  const { access } = setup({ github });
  await access.execute("github.setAccount", { account: "olentra-org", enabled: true }, admin);
  const { accounts } = await access.execute("github.accounts", {}, manager) as any;
  expect(accounts.map((row: any) => `${row.key}:${row.installed}`)).toEqual(["olentra:true", "olentra-org:false"]);
  expect(accounts[1]).toMatchObject({ enabled: true, type: null, installationId: null, settingsUrl: null });
});

test("the picker lists repositories from every account that is switched on", async () => {
  const github = fakeGithub({ accounts: ["olentra", "olentra-org"], defaults: ["olentra"] });
  const asked: string[][] = [];
  github.app.companyRepositories = async (accounts: Set<string>) => { asked.push([...accounts].sort()); return []; };
  const { access } = setup({ github });
  const first: any = await access.execute("github.repositories", {}, manager);
  expect(asked).toEqual([["olentra"]]);
  expect(first.accounts.map((row: any) => `${row.key}:${row.type}`)).toEqual(["olentra:User"]);
  await access.execute("github.setAccount", { account: "olentra-org", enabled: true }, admin);
  // Switching an account on or off empties the cache, so the picker shows the change straight away.
  const second: any = await access.execute("github.repositories", {}, manager);
  expect(asked).toEqual([["olentra"], ["olentra", "olentra-org"]]);
  expect(second.accounts.map((row: any) => `${row.key}:${row.type}`)).toEqual(["olentra:User", "olentra-org:Organization"]);
});

test("repositories in an account that is switched off are left alone until it's back", async () => {
  const { access, github, connect, project, db } = setup();
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api asha-dev push"]);
  await access.execute("github.setAccount", { account: "olentra", enabled: false }, admin);
  await access.reconcile();
  // Nothing is cancelled or removed: the invite and its record stay as they are.
  expect(github.calls).toEqual(["invite olentra/api asha-dev push"]);
  expect([...db.rows("github_grants").keys()]).toEqual(["olentra/api#a1"]);
  expect(project().links[0].github).toEqual({ installed: false, accountOff: true });
  await access.execute("github.setAccount", { account: "olentra", enabled: true }, admin);
  await access.reconcile();
  expect(project().links[0].github).toEqual({ installed: true, ownerType: "Organization" });
  expect(github.calls).toEqual(["invite olentra/api asha-dev push"]);
});

test("a repository moved to an account with its own installation is found there and stays managed", async () => {
  const { access, github, connect, project, db, audits } = setup();
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  github.accept("olentra", "api", "asha-dev");
  await access.reconcile();
  const calls = github.calls.length;

  github.moveAcross("olentra/api", "Olentra-Org/api");
  expect(await access.reconcile()).toMatchObject({ moved: 1 });
  expect(github.lookups).toEqual(["olentra/api"]);
  expect(project().links[0].url).toBe("https://github.com/Olentra-Org/api");
  expect(project().links[0].github).toEqual({ installed: true, ownerType: "Organization" });
  expect([...db.rows("github_grants").keys()]).toEqual(["olentra-org/api#a1"]);
  expect(project().links[0].access.a1).toMatchObject({ status: "granted" });
  expect(github.calls.slice(calls)).toEqual([]);
  expect(audits()).toContain("github.repositoryMoved");
});

test("a moved repository is only looked for in accounts that are switched on, and not on every run", async () => {
  const github = fakeGithub({ accounts: ["olentra", "olentra-org"], defaults: ["olentra"] });
  const { access, connect, project } = setup({ github });
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  github.moveAcross("olentra/api", "Olentra-Org/api");
  await access.reconcile();
  // The organization isn't used yet, so the move can't be confirmed there.
  expect(project().links[0].url).toBe("https://github.com/Olentra/API");
  expect(project().links[0].github).toEqual({ installed: false });
  expect(github.lookups).toEqual([]);
  await access.execute("github.setAccount", { account: "olentra-org", enabled: true }, admin);
  expect(await access.reconcile()).toMatchObject({ moved: 1 });
  expect(project().links[0].url).toBe("https://github.com/Olentra-Org/api");

  // A repository that isn't anywhere the app can see is looked for again only after a while.
  const other = setup({ github: fakeGithub(), repoUrl: "https://github.com/olentra/gone" });
  await other.access.reconcile();
  await other.access.reconcile();
  expect(other.github.lookups).toEqual(["olentra/gone"]);
  other.advance(31 * 60_000);
  await other.access.reconcile();
  expect(other.github.lookups).toEqual(["olentra/gone", "olentra/gone"]);
});

test("an admin can link an intern's GitHub username, and the sync then invites them", async () => {
  const { access, github, project, db, audits } = setup();
  const link = (login: string, applicationId = "a1", actor: any = admin) => access.execute("github.linkAccount", { applicationId, login }, actor);
  await expect(link("svg-Adnan", "a1", manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(link("not a name!")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(link("nobody-here")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(link("olentra-org")).rejects.toMatchObject({ code: "INVALID_REQUEST", message: expect.stringContaining("organization") });
  await expect(link("svg-Adnan", "missing")).rejects.toMatchObject({ code: "NOT_FOUND" });

  expect(await link("https://github.com/svg-Adnan")).toMatchObject({ login: "svg-Adnan", affectedApplications: ["a1"] });
  expect(db.rows("applications").get("a1").githubAccount).toEqual({ id: 193729953, login: "svg-Adnan", connectedOn: "2026-11-24T10:00:00.000Z", linkedByStaff: true });
  expect([...db.rows("staff_audit").values()].find((row: any) => row.action === "github.accountLinked")).toMatchObject({ actorId: "admin1", detail: { applicationId: "a1", login: "svg-Adnan" } });
  expect(db.rows("applications").get("a1").github).toBe("https://github.com/svg-Adnan");
  await expect(link("@svg-adnan", "a2")).rejects.toMatchObject({ code: "CONFLICT" });

  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api svg-Adnan push"]);
  expect(project().links[0].access.a1).toMatchObject({ status: "invited", login: "svg-Adnan" });

  expect(await access.execute("github.unlinkAccount", { applicationId: "a1" }, admin)).toMatchObject({ unlinked: true });
  expect(db.rows("applications").get("a1").githubAccount).toBeUndefined();
  await expect(access.execute("github.unlinkAccount", { applicationId: "a1" }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(access.execute("github.unlinkAccount", { applicationId: "a1" }, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(audits()).toEqual(["github.accountLinked", "github.invited", "github.accountUnlinked"]);
  // Unlinking works like the intern disconnecting: the open invite is withdrawn on the next run.
  await access.reconcile();
  expect(github.calls).toEqual(["invite olentra/api svg-Adnan push", "cancel olentra/api 100"]);
});

test("GitHub usernames are read from a username, an @handle or a profile link", () => {
  expect(githubLogin("svg-Adnan")).toBe("svg-Adnan");
  expect(githubLogin(" @svg-Adnan ")).toBe("svg-Adnan");
  expect(githubLogin("https://github.com/svg-Adnan/")).toBe("svg-Adnan");
  expect(githubLogin("github.com/svg-Adnan?tab=repositories")).toBe("svg-Adnan");
  for (const bad of ["", "-start", "end-", "two--hyphens", "a".repeat(40), "https://github.com/a/b", "https://gitlab.com/svg", 42]) expect(githubLogin(bad)).toBe("");
});

test("the GitHub client lists installations, finds moved repositories and looks up users", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const seen: string[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    seen.push(`${url.replace("https://api.github.com", "")} ${(init.headers as any)?.Authorization || ""}`);
    if (url.includes("/app/installations?")) return Response.json([
      { id: 1, account: { login: "olentratech", type: "User" }, target_type: "User", repository_selection: "all" },
      { id: 2, account: { login: "Olentra-Org", type: "Organization" }, target_type: "Organization", repository_selection: "selected", suspended_at: null },
      { id: 3, account: { login: "paused-org", type: "Organization" }, target_type: "Organization", repository_selection: "all", suspended_at: "2026-01-01T00:00:00Z" },
    ]);
    const token = /\/app\/installations\/(\d+)\/access_tokens$/.exec(url);
    if (token) return Response.json({ token: `t${token[1]}`, expires_at: "2099-01-01T00:00:00Z" }, { status: 201 });
    // GitHub follows the old name for the installation that can see the repository now.
    if (url.endsWith("/repos/olentratech/web")) return String((init.headers as any)?.Authorization) === "Bearer t2"
      ? Response.json({ full_name: "Olentra-Org/web", owner: { login: "Olentra-Org", type: "Organization" } })
      : new Response(null, { status: 404 });
    if (url.endsWith("/repos/olentratech/same")) return Response.json({ full_name: "olentratech/same", owner: { login: "olentratech", type: "User" } });
    if (url.endsWith("/users/svg-Adnan")) return Response.json({ id: 193729953, login: "svg-Adnan", type: "User", name: "Adnan", avatar_url: "https://avatars/x", html_url: "https://github.com/svg-Adnan" });
    if (url.includes("/users/")) return new Response(null, { status: 404 });
    throw new Error(`unexpected ${url}`);
  };
  const app = createGithubApp({ appId: "1", slug: "s", clientId: "c", clientSecret: "x", privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(), callbackUrl: "https://site/cb" }, fetcher as any);
  const installs = await app.installations();
  expect(installs.map(item => `${item.key}:${item.type}:${item.repositorySelection}:${item.suspended}`)).toEqual(["olentratech:User:all:false", "olentra-org:Organization:selected:false", "paused-org:Organization:all:true"]);
  expect(installs[0]!.settingsUrl).toBe("https://github.com/settings/installations/1");
  expect(installs[1]!.settingsUrl).toBe("https://github.com/organizations/Olentra-Org/settings/installations/2");
  await app.installations();
  expect(seen.filter(line => line.includes("/app/installations?"))).toHaveLength(1);

  const candidates = installs.filter(item => !item.suspended);
  expect(await app.findMoved("olentratech", "web", candidates)).toEqual({ fullName: "Olentra-Org/web", ownerType: "Organization" });
  // The new home is now known, so later calls for it don't ask GitHub for the installation again.
  expect(await app.installed("olentra-org", "web")).toBe(true);
  expect(await app.findMoved("olentratech", "same", candidates)).toBeNull();
  expect(await app.findMoved("olentratech", "web", [candidates[0]!])).toBeNull();

  expect(await app.lookupUser("svg-Adnan")).toEqual({ id: 193729953, login: "svg-Adnan", type: "User", name: "Adnan", avatarUrl: "https://avatars/x", url: "https://github.com/svg-Adnan" });
  expect(await app.lookupUser("nobody")).toBeNull();
});

test("a new repository link is checked straight away, so it isn't shown as tracked by hand", async () => {
  const { access, project, db } = setup();
  const check = (actor: any = manager, linkId = "LNK-1") => access.execute("github.checkLink", { projectId: "p1", linkId }, actor) as Promise<any>;
  // Managed by the dashboard: an organization repository with the app installed.
  expect((await check()).link.github).toEqual({ installed: true, ownerType: "Organization" });
  expect(project().links[0].github).toEqual({ installed: true, ownerType: "Organization" });
  // Its account switched off: not managed, and said so.
  await access.execute("github.setAccount", { account: "olentra", enabled: false }, admin);
  expect((await check()).link.github).toEqual({ installed: false, accountOff: true });
  // Not a GitHub repository: nothing to check. Docs links and unknown links aren't repositories.
  await db.collection("projects").updateOne({ _id: "p1" }, { $set: { "links.0.url": "https://gitlab.com/olentra/api", "links.0.github": undefined } });
  expect((await check()).link.github).toBeUndefined();
  await expect(check(manager, "LNK-2")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(check(intern("a1"))).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("on a repository the dashboard manages, a note made by hand gives way to what GitHub says", async () => {
  const { access, project, setLink, db } = setup();
  // Marked "granted" with the switch while the link was new; the intern has no GitHub account.
  await setLink("access", { a1: { status: "granted", updatedOn: "2026-12-03T05:53:50.018Z", updatedBy: "staff" } });
  await access.reconcile();
  expect(project().links[0].access.a1).toMatchObject({ status: "pending", source: "github" });
  // Nothing changes on the next run.
  const writes = db.writes.filter(w => w.name === "projects").length;
  await access.reconcile();
  expect(db.writes.filter(w => w.name === "projects").length).toBe(writes);
});

test("on a repository without the app, notes made by hand are kept", async () => {
  const { access, project, setLink } = setup({ repoUrl: "https://github.com/someone-else/repo" });
  await setLink("access", { a1: { status: "granted", updatedBy: "staff" } });
  await access.reconcile();
  await access.reconcile();
  expect(project().links[0].access.a1).toEqual({ status: "granted", updatedBy: "staff" });
});

test("an intern can re-send their own open invite (through the portal assistant), at most hourly", async () => {
  const { access, github, connect, advance } = setup();
  // The invite goes to their connected GitHub account, so that comes first.
  await expect(access.execute("github.resendMine", { projectId: "p1" }, intern("a1"))).rejects.toMatchObject({ code: "CONFLICT" });
  await connect("a1", "asha-dev", 42);
  await access.reconcile();
  expect(github.calls.filter(call => call.startsWith("invite"))).toHaveLength(1);
  await expect(access.execute("github.resendMine", { projectId: "p1" }, intern("a1"))).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("less than an hour ago") });
  advance(2 * 60 * 60_000);
  expect(await access.execute("github.resendMine", { projectId: "p1" }, intern("a1"))).toMatchObject({ resent: 1, login: "asha-dev" });
  await access.reconcile();
  expect(github.calls.filter(call => call.startsWith("invite"))).toHaveLength(2);
  // Only their own projects, and staff keep their own resend.
  await expect(access.execute("github.resendMine", { projectId: "p1" }, intern("a9"))).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(access.execute("github.resendMine", { projectId: "p1" }, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });
});
