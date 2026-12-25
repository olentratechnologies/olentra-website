import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "./domain";
import { createInternshipServer } from "./server";
import { STAFF_API_READS } from "../../src/modules/staff-access/read-table";
import { createStaffKeys } from "../../src/modules/staff-access/staff-keys";

/**
 * The staff API end to end on a real replica set: keys made the way the operator makes them, the
 * server's own loopback listener called over HTTP, and the portal's real queries behind it. This is
 * where the five lists built on aggregations (interns, tasks, hand-ins, projects, certificates)
 * are checked: the unit tests' in-memory database cannot run them.
 */
const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for the isolated integration test.");
const prefix = `test_staff_api_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
let server: Awaited<ReturnType<typeof createInternshipServer>>;
let staffKeys: ReturnType<typeof createStaffKeys>;
let admin: Principal;
let staffPort = 0, agentPort = 0;
/** The secrets of the keys made in beforeAll: the admin's regular and Test-mode keys, and a viewer's regular key. */
const secrets = { real: "", test: "", viewer: "" };

const ADMIN_EMAIL = "asha.admin@example.com", VIEWER_EMAIL = "vik.viewer@example.com";
/** One real intern and one test account, each with the same kinds of records. Application ids are shaped as the portal makes them. */
const person = (tag: string, name: string) => ({ tag, name, email: `${name.toLowerCase().replace(" ", ".")}@example.com`, application: `OL-${randomUUID()}`, certificate: `OLENTRA-${randomUUID()}` });
const REAL = person("real", "Riya Kapoor"), TEST = person("test", "Tessa Trial");

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 10_000) {
  const until = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > until) return value;
    await Bun.sleep(100);
  }
}
/** A free loopback port in 43000-44999: away from every port the stack or its docs use. */
async function freePort(taken: number[] = []) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = 43000 + Math.floor(Math.random() * 2000);
    if (taken.includes(port)) continue;
    try { await Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("") }).stop(true); return port; } catch { /* taken: try another */ }
  }
  throw new Error("No free port for the test between 43000 and 44999.");
}

beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix });
  await domain.initialize();
  await domain.collection("accounts").insertOne({ _id: "staff-api-admin", role: "company", staffRole: "admin", name: "Asha Admin", email: ADMIN_EMAIL, sessionVersion: 1 });
  await domain.collection("accounts").insertOne({ _id: "staff-api-viewer", role: "company", staffRole: "viewer", name: "Vik Viewer", email: VIEWER_EMAIL, sessionVersion: 1 });
  admin = (await domain.account("staff-api-admin"))!;
  for (const who of [REAL, TEST]) {
    const test = who === TEST ? { test: true } : {};
    await domain.collection("applications").insertOne({
      _id: who.application, name: who.name, email: who.email, programId: "software-engineer", program: "Software Engineer Intern", status: "Joined", batch: "Batch 1", schedule: "full_time", skills: ["React"], phone: "+91 00000 00000", notes: [{ text: `A ${who.tag}-only staff note.` }], appliedOn: "2026-10-01", version: 1,
      // As the portal stores them: a timeline with one entry a staff member typed into, and the person's place in Slack.
      history: [{ id: "HST-1", title: "Interview scheduled", detail: "Interview scheduled for 2026-11-20T04:30:00.000Z.", date: "2026-10-05T00:00:00.000Z" }, { id: "HST-2", title: "Internship offer accepted in person", detail: `A ${who.tag}-only agreement.`, date: "2026-10-20T00:00:00.000Z" }],
      slackAccount: { id: `U0SLACK${who.tag}`, email: `slack.${who.tag}@example.com`, name: `Slack ${who.tag}`, linkedOn: "2026-11-01T00:00:00.000Z", linkedBy: "email" }, githubAccount: { id: who === TEST ? 987650002 : 987650001, login: `${who.tag}-only-login`, connectedOn: "2026-11-01T00:00:00.000Z" }, ...test,
    });
    await domain.collection("interns").insertOne({ _id: `INT-${who.tag}`, applicationId: who.application, batch: "Batch 1", status: "Active", startOn: "2026-11-01", endOn: "2099-12-31", projectIds: [`PRJ-${who.tag}`], revision: 1 });
    // A link the interns can see and one for staff only, on the project and on the task.
    const links = [{ id: "LNK-shared", kind: "docs", label: "Spec", url: `https://docs.example.com/${who.tag}-only`, note: "", visibleToInterns: true }, { id: "LNK-staff", kind: "environment", label: "Admin panel", url: "https://admin.example.com/panel?token=STAFF-ONLY", note: "Sign in with STAFF-ONLY.", visibleToInterns: false }];
    await domain.collection("projects").insertOne({ _id: `PRJ-${who.tag}`, name: `A ${who.tag}-only project`, description: "Tidy the portal.", team: [who.application], status: "In progress", progress: 10, program: "Software Engineer Intern", programId: "software-engineer", createdOn: "2026-11-01", handIn: "tasks", links });
    await domain.collection("tasks").insertOne({ _id: `TASK-${who.tag}`, projectId: `PRJ-${who.tag}`, applicationId: who.application, title: `A ${who.tag}-only task`, status: "Changes requested", submissionVersion: 1, required: true, dueOn: "2099-01-01", createdOn: "2026-11-02", links });
    await domain.collection("submissions").insertOne({ _id: `SUB-${who.tag}`, taskId: `TASK-${who.tag}`, applicationId: who.application, version: 1, status: "Changes requested", notes: `A ${who.tag}-only hand-in.`, submittedOn: "2026-11-03T10:00:00.000Z", feedback: `A ${who.tag}-only feedback.`, reviewedOn: "2026-11-04T10:00:00.000Z", reviewerAccountId: "staff-api-admin" });
    await domain.collection("certificates").insertOne({ _id: `CERT-${who.tag}`, certificateNumber: who.certificate, internId: `INT-${who.tag}`, applicationId: who.application, recipient: who.name, program: "Software Engineer Intern", programId: "software-engineer", issuedOn: "2026-12-01", status: "Issued" });
  }
  staffPort = await freePort();
  agentPort = await freePort([staffPort]);
  server = await createInternshipServer({ domain, secret: "staff-api-test-secret-with-at-least-32-bytes", port: 0, agentApiPort: agentPort, staffApiPort: staffPort });
  // The portal keeps its list of test accounts for a few seconds. Wait until that list holds the test account, so no read below sees an older one.
  await waitFor(() => domain.execute("intern.list", { testMode: true }, admin, ""), result => result.total === 1);
  staffKeys = createStaffKeys(domain);
  secrets.real = (await staffKeys.operator.issue({ email: ADMIN_EMAIL, label: "Asha · regular key", scope: "real" })).secret;
  secrets.test = (await staffKeys.operator.issue({ email: ADMIN_EMAIL, label: "Asha · Test-mode key", scope: "test", expiresInDays: 1 })).secret;
  secrets.viewer = (await staffKeys.operator.issue({ email: VIEWER_EMAIL, label: "Vik · regular key", scope: "real" })).secret;
}, 60_000);

afterAll(async () => {
  await server?.stop();
  if (!connection) return;
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 30_000);

/** One request to the staff API's own listener. */
async function staff(secret: string | null, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${staffPort}/staff/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, headers: response.headers, body: await response.json() as any };
}
const read = (secret: string, method: string, params: Record<string, unknown> = {}) => staff(secret, "/call", { method, params });

test("the staff API answers on its own loopback port, as the key's staff member, and nowhere else", async () => {
  expect(server.staffServer?.hostname).toBe("127.0.0.1");
  expect(server.staffServer?.port).toBe(staffPort);
  const who = await staff(secrets.real, "/whoami");
  expect(who.status).toBe(200);
  expect(who.headers.get("cache-control")).toBe("no-store");
  expect(who.headers.get("x-content-type-options")).toBe("nosniff");
  expect(who.headers.get("access-control-allow-origin")).toBeNull();
  expect(who.body).toMatchObject({ ok: true, data: { key: { label: "Asha · regular key", scope: "real", readOnly: true }, staff: { name: "Asha Admin", role: "admin", admin: true } } });
  expect(who.body.data.methods).toEqual(Object.keys(STAFF_API_READS));
  // A Test-mode key is told which reads it would be refused; a viewer only what that role may read.
  const forTest = await staff(secrets.test, "/whoami");
  expect(forTest.body.data.key.scope).toBe("test");
  expect(forTest.body.data.methods).toEqual(Object.keys(STAFF_API_READS).filter(method => STAFF_API_READS[method]!.test.kind !== "refuse"));
  const forViewer = await staff(secrets.viewer, "/whoami");
  expect(forViewer.body.data.staff).toMatchObject({ name: "Vik Viewer", role: "viewer", admin: false });
  expect(forViewer.body.data.methods).toContain("project.list");
  expect(forViewer.body.data.methods).not.toContain("application.list");

  // No key, a made-up key and an agent key are turned away with a Bearer challenge.
  for (const secret of [null, `osk_${"a".repeat(43)}`, `olk_${"a".repeat(43)}`]) {
    const refused = await staff(secret, "/whoami");
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe("Bearer realm=\"olentra-staff\"");
    expect(refused.body).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
  }
  // A browser always names the page it runs on, and no browser may call this API.
  expect(await staff(secrets.real, "/whoami", undefined, { origin: "https://example.com" })).toMatchObject({ status: 403, body: { ok: false, error: { code: "FORBIDDEN" } } });

  // The public port and the agent API's port do not serve the staff API at all, valid key or not.
  const headers = { authorization: `Bearer ${secrets.real}` };
  expect((await fetch(`http://127.0.0.1:${server.server.port}/staff/v1/whoami`, { headers })).status).toBe(404);
  expect((await fetch(`http://127.0.0.1:${agentPort}/staff/v1/whoami`, { headers })).status).toBe(404);
});

test("a regular key reads real people and a Test-mode key reads test accounts, in every list", async () => {
  const text = async (secret: string, method: string, params: Record<string, unknown> = {}) => {
    const answer = await read(secret, method, params);
    expect(`${method}: ${answer.status}`).toBe(`${method}: 200`);
    return JSON.stringify(answer.body);
  };
  // application.list filters by the application's own flag; the other five are aggregations that filter by the list of test accounts.
  for (const method of ["application.list", "intern.list", "task.list", "submission.list", "project.list", "certificate.list"]) {
    const forReal = await text(secrets.real, method), forTest = await text(secrets.test, method);
    expect(`${method} with a regular key holds the real intern: ${forReal.includes(REAL.application)}`).toBe(`${method} with a regular key holds the real intern: true`);
    expect(`${method} with a regular key holds the test account: ${forReal.includes(TEST.application)}`).toBe(`${method} with a regular key holds the test account: false`);
    expect(`${method} with a Test-mode key holds the test account: ${forTest.includes(TEST.application)}`).toBe(`${method} with a Test-mode key holds the test account: true`);
    for (const marker of [REAL.application, REAL.name, REAL.email, "real-only"]) expect(`${method} with a Test-mode key holds "${marker}": ${forTest.includes(marker)}`).toBe(`${method} with a Test-mode key holds "${marker}": false`);
  }
  // Lists never carry phone numbers or staff notes, for any key: not in the notes field, and not in a timeline entry staff typed into.
  const listed = await text(secrets.real, "application.list");
  expect(listed).not.toContain("+91 00000");
  expect(listed).not.toContain("staff note");
  expect(listed).not.toContain("agreement.");
  // Nor the person's accounts with outside services. The timeline itself stays, with the sentence interview times are read from.
  for (const marker of ["U0SLACK", "slack.real@", "987650001", "real-only-login"]) expect(`application.list holds "${marker}": ${listed.includes(marker)}`).toBe(`application.list holds "${marker}": false`);
  expect(listed).toContain("Interview scheduled for 2026-11-20T04:30:00.000Z.");
  expect(listed).toContain("Internship offer accepted in person");
  const opened = JSON.stringify((await read(secrets.real, "application.get", { id: REAL.application })).body);
  expect(opened).toContain("real-only-login");
  for (const marker of ["U0SLACK", "987650001", "agreement."]) expect(`application.get holds "${marker}": ${opened.includes(marker)}`).toBe(`application.get holds "${marker}": false`);
  expect(JSON.stringify((await staff(secrets.real, "/call", { method: "application.get", params: { id: REAL.application }, include: ["notes"] })).body)).toContain("A real-only agreement.");

  // What a reviewer wrote about a hand-in leaves only for one person's hand-ins, when notes are asked for.
  const handIns = await text(secrets.real, "submission.list");
  expect(handIns).toContain("A real-only hand-in.");
  expect(handIns).not.toContain("feedback");
  expect((await staff(secrets.real, "/call", { method: "submission.list", include: ["notes"] })).status).toBe(400);
  const onePerson = await staff(secrets.real, "/call", { method: "submission.list", params: { applicationId: REAL.application }, include: ["notes"] });
  expect(onePerson.status).toBe(200);
  expect(JSON.stringify(onePerson.body)).toContain("A real-only feedback.");
  expect((await staff(secrets.test, "/call", { method: "submission.list", params: { applicationId: REAL.application }, include: ["notes"] })).body).toMatchObject({ ok: false, error: { code: "TEST_SCOPE" } });
  expect(JSON.stringify((await staff(secrets.test, "/call", { method: "submission.list", params: { applicationId: TEST.application }, include: ["notes"] })).body)).toContain("A test-only feedback.");

  // A link for staff only leaves without its address and note; a link interns can see stays whole.
  for (const method of ["project.list", "task.list"]) {
    const rows = await text(secrets.real, method);
    expect(`${method}: ${rows.includes("https://docs.example.com/real-only")} ${rows.includes("Admin panel")} ${rows.includes("STAFF-ONLY")}`).toBe(`${method}: true true false`);
  }

  // One record opened by id: a Test-mode key cannot open the real person, and a regular key can.
  expect(await read(secrets.test, "application.get", { id: REAL.application })).toMatchObject({ status: 403, body: { ok: false, error: { code: "TEST_SCOPE" } } });
  expect(await read(secrets.test, "application.get", { id: TEST.application })).toMatchObject({ status: 200, body: { ok: true, data: { id: TEST.application, name: TEST.name } } });
  expect(await read(secrets.real, "application.get", { id: REAL.application })).toMatchObject({ status: 200, body: { ok: true, data: { id: REAL.application, name: REAL.name } } });
  // The ids that would switch a list's own filter off are checked first, and the ones that filter nothing are not accepted at all.
  expect((await read(secrets.test, "task.list", { applicationId: REAL.application })).body).toMatchObject({ ok: false, error: { code: "TEST_SCOPE" } });
  expect((await read(secrets.test, "submission.list", { taskId: "TASK-real" })).body).toMatchObject({ ok: false, error: { code: "TEST_SCOPE" } });
  expect((await read(secrets.test, "project.list", { id: "PRJ-real" })).body).toMatchObject({ ok: false, error: { code: "TEST_SCOPE" } });
  expect(await text(secrets.test, "task.list", { applicationId: TEST.application })).toContain("TASK-test");
  for (const secret of [secrets.real, secrets.test]) expect((await read(secret, "task.list", { taskId: "TASK-real" })).status).toBe(400);
  // A certificate number answers a Test-mode key only when the certificate is a test one.
  expect((await read(secrets.test, "certificate.verify", { number: REAL.certificate })).body).toMatchObject({ ok: false, error: { code: "TEST_SCOPE" } });
  expect((await read(secrets.test, "certificate.verify", { number: TEST.certificate })).body).toMatchObject({ ok: true, data: { valid: false, test: true } });

  // Several reads in one request: each answers on its own.
  const batch = await staff(secrets.test, "/batch", { calls: [{ method: "application.list" }, { method: "application.get", params: { id: REAL.application } }, { method: "email.log" }, { method: "intern.list", params: { pageSize: 1 } }] });
  expect(batch.status).toBe(200);
  expect((batch.body.data.results as any[]).map(item => item.ok ? "ok" : `${item.status} ${item.error.code}`)).toEqual(["ok", "403 TEST_SCOPE", "403 TEST_SCOPE", "ok"]);
  expect(JSON.stringify(batch.body)).not.toContain(REAL.application);
});

test("a search is matched as plain text by the database at every length the staff API lets through", async () => {
  // The unit tests' stand-in for the database refuses a broken pattern the way MongoDB does. This is the same check on the real one.
  const status = async (method: string, params: Record<string, unknown>) => (await read(secrets.real, method, params)).status;
  for (const [method, name] of [["application.list", "search"], ["application.list", "query"], ["team.list", "search"], ["team.unassigned", "search"]] as const) {
    // These handlers cut the escaped text at 120 characters, so 60 is the longest search that can never end in half an escape.
    for (const value of [`${"a".repeat(59)}.`, ".".repeat(60), `${"a".repeat(59)}\\`, "(".repeat(60), "[".repeat(60), "*+?^${}|"]) expect(`${method} ${name} ${JSON.stringify(value.slice(-2))}: ${await status(method, { [name]: value })}`).toBe(`${method} ${name} ${JSON.stringify(value.slice(-2))}: 200`);
    // Longer, or with a control character: a request the caller can fix, never "the database is unavailable".
    for (const value of [`${"a".repeat(119)}.`, `${"a".repeat(60)}.`, "a\u0000b", "riya\nkapoor"]) expect(`${method} ${name}: ${await status(method, { [name]: value })}`).toBe(`${method} ${name}: 400`);
  }
  for (const method of ["offer.list", "intern.list", "task.list", "submission.list", "project.list", "certificate.list"]) {
    for (const value of [`${"a".repeat(119)}.`, ".".repeat(120), `${"a".repeat(119)}\\`]) expect(`${method}: ${await status(method, { search: value })}`).toBe(`${method}: 200`);
  }
  expect(await status("email.log", { q: `${"a".repeat(119)}.` })).toBe(200);
  // A pattern character in a search is only a character: "R.ya" is not "Riya".
  expect(JSON.stringify((await read(secrets.real, "application.list", { search: "riya kap" })).body)).toContain(REAL.application);
  expect(JSON.stringify((await read(secrets.real, "application.list", { search: "R.ya" })).body)).not.toContain(REAL.application);
  expect(JSON.stringify((await read(secrets.real, "intern.list", { search: "R.ya" })).body)).not.toContain(REAL.application);
});

test("a key carries its staff member's own role, and only an admin can hold a Test-mode key", async () => {
  // A viewer sees project summaries and nothing about applicants, exactly as in the dashboard.
  const summary = await read(secrets.viewer, "project.list");
  expect(summary.status).toBe(200);
  expect(JSON.stringify(summary.body)).toContain("A real-only project");
  // The summary is cut down in the database query: no team, so nobody's application id.
  expect(JSON.stringify(summary.body)).not.toContain(REAL.application);
  expect(await read(secrets.viewer, "application.list")).toMatchObject({ status: 403, body: { ok: false, error: { code: "FORBIDDEN" } } });
  expect(await read(secrets.viewer, "application.get", { id: REAL.application })).toMatchObject({ status: 403, body: { ok: false, error: { code: "FORBIDDEN" } } });
  await expect(staffKeys.operator.issue({ email: VIEWER_EMAIL, label: "Vik · Test-mode key", scope: "test" })).rejects.toThrow("Only an admin account can have a test key");
  // A key is listed without its secret or hash, and using it records when.
  const stamped = await waitFor(() => staffKeys.operator.list({ email: VIEWER_EMAIL }), keys => keys[0]?.lastUsedAt instanceof Date);
  expect(stamped).toHaveLength(1);
  expect(stamped[0]).toMatchObject({ accountName: "Vik Viewer", staffRole: "viewer", scope: "real", status: "active" });
  expect(stamped[0]!.lastUsedAt).toBeInstanceOf(Date);
  expect(JSON.stringify(stamped)).not.toContain(secrets.viewer.slice(4));
  const stored = await domain.collection("staff_keys").findOne({ _id: stamped[0]!.id });
  expect(Object.keys(stored!).sort()).toEqual(["_id", "accountId", "createdAt", "createdBy", "expiresAt", "label", "lastUsedAt", "readOnly", "scope", "tokenHash", "tokenHint"]);
  expect(stored!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
});

test("nothing can be changed through the staff API", async () => {
  const stored = async () => { const row = await domain.collection("applications").findOne({ _id: TEST.application }); return { status: row?.status, version: row?.version }; };
  const before = await stored(), auditRows = await domain.collection("staff_audit").countDocuments({});
  expect(before.status).toBe("Joined");
  for (const secret of [secrets.real, secrets.test]) {
    const refused = await read(secret, "application.update", { id: TEST.application, status: "Rejected", expectedVersion: 1 });
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ ok: false, error: { code: "FORBIDDEN", message: "This is not available through the read-only staff API." } });
    // The mode cannot be chosen by the caller either: it belongs to the key.
    expect((await read(secret, "application.list", { testMode: secret === secrets.real })).status).toBe(400);
    expect((await read(secret, "application.get", { id: TEST.application })).status).toBe(200);
  }
  expect(await stored()).toEqual(before);
  // Reads, and writes that were refused, leave no row in the audit log.
  expect(await domain.collection("staff_audit").countDocuments({})).toBe(auditRows);
});

test("a revoked key stops working on its next request", async () => {
  const { key, secret } = await staffKeys.operator.issue({ email: ADMIN_EMAIL, label: "Asha · revoked in this test", scope: "real", expiresInDays: 1 });
  expect((await staff(secret, "/whoami")).status).toBe(200);
  expect((await read(secret, "application.list")).status).toBe(200);
  const revoked = await staffKeys.operator.revoke({ id: key.id });
  expect(revoked).toMatchObject({ id: key.id, status: "revoked" });
  // No waiting: found keys are never cached, so the very next request is refused.
  const refused = await staff(secret, "/whoami");
  expect(refused.status).toBe(401);
  expect(refused.headers.get("www-authenticate")).toBe("Bearer realm=\"olentra-staff\"");
  expect((await read(secret, "application.list")).status).toBe(401);
  // The admin's other keys are untouched.
  expect((await staff(secrets.real, "/whoami")).status).toBe(200);
  expect((await domain.collection("staff_audit").find({ targetId: key.id }).sort({ createdAt: 1 }).toArray()).map(row => row.action)).toEqual(["staff.keyCreated", "staff.keyRevoked"]);
});
