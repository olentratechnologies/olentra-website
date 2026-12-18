import { expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { memoryDb } from "./memory-db";
import { createSkillCatalog } from "../../src/modules/project-library/skill-catalog";
import { createProjectLibrary } from "../../src/modules/project-library/library.service";
import { createAssignments } from "../../src/modules/project-library/assignments.service";
import { addDays } from "../../src/modules/project-library/matching";
import { createAgentApi } from "../../src/modules/agent-access/agent-api";
import { DEFAULT_AGENT_CAPS, type AgentKey } from "../../src/modules/agent-access/agent-keys";
import { createProjectRequests } from "../../src/modules/project-requests/requests.service";
import { createPaperclipTrigger, signedHeaders, triggerPublicId } from "../../src/modules/project-requests/paperclip-trigger";
import { daysLeftFor, lengthBounds } from "../../src/modules/project-requests/brief";
import { authorizeStaff } from "../../src/modules/access/policy";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { createSecretBox } from "../../src/shared/secret-box";
import { DomainError } from "../../src/shared/errors";

const admin = { id: "admin", role: "company" as const, staffRole: "admin", name: "Asha Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
const manager = { ...admin, id: "mgr", staffRole: "manager", name: "Manu Manager", permissions: ["interns.read", "projects.read", "projects.manage", "tasks.read", "tasks.manage"] };
const viewer = { ...admin, id: "view", staffRole: "viewer", name: "Vee", permissions: ["projects.read", "interns.read"] };
const today = civilToday();
const SECRET = "whsec_" + "s".repeat(40);
const TRIGGER_URL = "https://intelligence.example.test/api/routine-triggers/public/pub_softwareEng01/fire";
const seKey: AgentKey = { id: "AGK-SE", label: "Software Engineer · Paperclip", programIds: ["software-engineer"], scope: "real", caps: DEFAULT_AGENT_CAPS, connectionId: "software-engineer" };
const socialKey: AgentKey = { id: "AGK-SOC", label: "Social Media · Paperclip", programIds: ["social-creative"], scope: "real", caps: DEFAULT_AGENT_CAPS, connectionId: "social-media" };
const fails = async (promise: Promise<unknown>, code: string) => {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(DomainError); expect((error as DomainError).code).toBe(code); return (error as DomainError).message; }
  throw new Error(`expected ${code}`);
};
const project = (requestId: string, over: Record<string, unknown> = {}) => ({
  requestId, externalRef: "OLE-30", programIds: ["software-engineer"], title: "Weekly AI release scorecard", summary: "Test this week's AI releases and score what Olentra can use.",
  skills: { required: ["react"] }, mode: "solo", durationDays: 14,
  tasks: [{ title: "Pick three releases", description: "Shortlist with sources.", dayOffset: 3 }, { title: "Write the scorecard", description: "Score and recommend.", dayOffset: 14 }],
  ...over,
});

async function setup({ status = 200 }: { status?: number } = {}) {
  const db = memoryDb(), c = db.collection, clock = { now: new Date() };
  const now = () => clock.now;
  await c("programs").insertOne({ _id: "software-engineer", name: "Software Engineer Intern", status: "published", terms: { durationSpec: { quantity: 1, unit: "months" } } });
  await c("programs").insertOne({ _id: "social-creative", name: "Social Media & Creative Content Intern", status: "published" });
  const people: [string, string, Record<string, unknown>][] = [
    ["A1", "Riya Sharma", { skills: ["React", "Node.js"] }], ["A2", "Arjun Rao", { skills: ["React"] }], ["A4", "Kiran Das", { skills: ["React"] }],
    ["A6", "Sana Khan", { programId: "social-creative", skills: ["Canva"] }], ["A7", "Short Stay", { skills: ["React"] }],
  ];
  for (const [appId, name, extra] of people) {
    await c("applications").insertOne({ _id: appId, name, email: `${appId}@example.test`, programId: "software-engineer", status: "Joined", batch: "Batch 1", schedule: "full_time", ...extra });
    await c("interns").insertOne({ _id: `INT-${appId}`, applicationId: appId, batch: "Batch 1", status: "Active", startOn: addDays(today, -7), endOn: addDays(today, appId === "A7" ? 4 : 30) });
  }
  await c("ai_reviews").insertOne({ _id: "A2", status: "done", outcome: { result: { skills: ["Docker"], projects: [] } } });
  await c("projects").insertOne({ _id: "P-busy", name: "Campus bot", programId: "software-engineer", createdOn: today, team: ["A4"], status: "In progress" });
  await c("agent_keys").insertOne({ _id: "AGK-SE", label: seKey.label, programIds: ["software-engineer"], scope: "real", connectionId: "software-engineer", tokenHash: "x" });

  const calls: any[] = [];
  const execute = async (method: string, params: any, actor: any, key: string) => {
    calls.push({ method, params, actor: actor.id, key });
    if (method === "project.create") { await c("projects").insertOne({ _id: `PRJ-${calls.length}`, name: params.project.name, team: params.project.team, programId: params.project.programId, createdOn: today, status: "In progress" }); return { id: `PRJ-${calls.length}` }; }
    if (method === "task.createMany") return params.applicationIds.map((applicationId: string, i: number) => ({ id: `TASK-${calls.length}-${i}`, applicationId }));
    return {};
  };
  const catalog = createSkillCatalog({ collection: c, now });
  await catalog.initialize();
  const library = createProjectLibrary({ collection: c, catalog, now });
  const pending: Promise<void>[] = [];
  const accounts: Record<string, any> = { admin, mgr: manager };
  const assignments = createAssignments({ collection: c, execute, account: async (userId: string) => accounts[userId] ?? null, library, catalog, now, background: task => { pending.push(task()); } });
  const fired: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => { fired.push({ url, headers: init!.headers as Record<string, string>, body: String(init!.body) }); return new Response("{}", { status }); };
  const notices: Record<string, string>[] = [];
  const updates: [string, string][] = [];
  const requests = createProjectRequests({
    collection: c, assignments, library, account: async (userId: string) => accounts[userId] ?? null,
    trigger: createPaperclipTrigger({ baseUrl: "http://127.0.0.1:3100" }, fetcher, now), box: createSecretBox(randomBytes(32)),
    notice: async payload => { notices.push(payload); }, now, background: task => { pending.push(task()); },
    internUpdate: async (applicationId, text) => { updates.push([applicationId, text]); },
  });
  library.useRequestGate(requests.gate);
  await requests.initialize();
  const api = createAgentApi({ collection: c, library, assignments, catalog, requests, now });
  const settle = async () => { while (pending.length) await pending.shift(); };
  const run = async (method: string, params: any, actor: any) => {
    if (actor?.role === "company") authorizeStaff(method, params, actor);
    if (method.startsWith("library.")) return library.execute(method, params, actor) as Promise<any>;
    return requests.execute(method, params, actor, `key-${method}-${Math.random().toString(36).slice(2, 12)}`) as Promise<any>;
  };
  const connect = () => run("requestSetup.saveConnection", { connection: { id: "software-engineer", label: "Software Engineer Interns", programIds: ["software-engineer"], directorName: "Program Director", plannerName: "Project Architect", trigger: { url: TRIGGER_URL, secret: SECRET } } }, admin);
  return { db, c, clock, calls, fired, notices, updates, library, assignments, requests, api, settle, run, connect };
}

test("the brief's days left and the length staff may ask for", () => {
  expect(daysLeftFor({ startOn: addDays(today, -3), endOn: addDays(today, 9) }, today)).toBe(10);
  expect(daysLeftFor({ startOn: addDays(today, 5), endOn: addDays(today, 20) }, today)).toBe(16);
  expect(daysLeftFor({ startOn: null, endOn: null }, today)).toBeNull();
  expect(lengthBounds(10, 30)).toEqual({ min: 7, max: 10, default: 10, possible: true });
  expect(lengthBounds(null, 30)).toEqual({ min: 7, max: 30, default: 14, possible: true });
  expect(lengthBounds(5, 30).possible).toBe(false);
});

test("the trigger is signed the way Paperclip's hmac_sha256 webhooks check it", () => {
  const at = new Date("2026-12-09T10:00:00Z"), body = JSON.stringify({ requestId: "PRQ-1" });
  const headers = signedHeaders(SECRET, body, at);
  expect(headers["X-Paperclip-Timestamp"]).toBe(String(at.getTime() / 1000));
  expect(headers["X-Paperclip-Signature"]).toBe(`sha256=${createHmac("sha256", SECRET).update(`${headers["X-Paperclip-Timestamp"]}.${body}`).digest("hex")}`);
  expect(triggerPublicId(TRIGGER_URL)).toBe("pub_softwareEng01");
  expect(triggerPublicId("pub_softwareEng01")).toBe("pub_softwareEng01");
  expect(triggerPublicId("https://evil.example/not-a-trigger")).toBeNull();
});

test("staff see the categories of the intern's role, and only an anonymised brief goes to agents", async () => {
  const { run, connect } = await setup();
  const before = await run("projectRequest.options", { applicationId: "A2" }, manager);
  expect(before.eligible).toBe(true);
  const se = before.groups.find((group: any) => group.connectionId === "software-engineer");
  expect(se.connected).toBe(false);
  expect(se.why).toContain("trigger");
  expect(se.categories.map((category: any) => category.label)).toEqual(["Let the Director choose", "AI Product Studio", "AI Updates Lab", "Client Solution Prototypes", "AI Agents & Integrations", "Voice & Multimodal AI", "AI Trust, Safety & Evaluation", "Vertical AI Solutions", "Agentic Commerce", "Edge & Physical AI"]);
  expect(se.categories.find((category: any) => category.label === "AI Updates Lab").leadName).toBe("AI Updates Lab Lead");
  // Typed skills only: Arjun's resume skill (Docker) never reaches the agents, nor his name or email.
  expect(before.brief.skills.map((skill: any) => skill.slug)).toEqual(["react"]);
  expect(JSON.stringify(before.brief)).not.toMatch(/Arjun|example\.test|docker/i);
  expect(before.length).toMatchObject({ min: 7, max: 30, default: 14 });

  // Social Media & Creative Content interns choose from two Paperclip programs.
  const social = await run("projectRequest.options", { applicationId: "A6" }, manager);
  expect(social.groups.map((group: any) => group.label).sort()).toEqual(["Design & Creative Interns", "Social Media Interns"]);
  expect(social.groups.flatMap((group: any) => group.categories).length).toBe(12);

  await connect();
  const after = await run("projectRequest.options", { applicationId: "A2" }, manager);
  expect(after.groups.find((group: any) => group.connectionId === "software-engineer").connected).toBe(true);
  expect((await run("projectRequest.options", { applicationId: "A4" }, manager)).why).toBe("This intern is already on a project.");
  expect((await run("projectRequest.options", { applicationId: "A7" }, manager)).why).toContain("Fewer than 7 days");
  await fails(run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, viewer), "FORBIDDEN");
  await fails(run("requestSetup.get", {}, manager), "FORBIDDEN");
});

test("a request wakes Paperclip with a signed webhook carrying only its ID", async () => {
  const { run, connect, fired, settle, c, requests } = await setup();
  await fails(run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, manager), "CONFLICT");
  await connect();
  await fails(run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 40 }, manager), "INVALID_REQUEST");
  await fails(run("projectRequest.create", { applicationId: "A6", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, manager), "INVALID_REQUEST");
  const made = await run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, manager);
  expect(made).toMatchObject({ status: "queued", category: { label: "AI Updates Lab", leadName: "AI Updates Lab Lead" }, lengthDays: 14, origin: "staff", requestedBy: { id: "mgr" } });
  await fails(run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-product-studio", lengthDays: 14 }, manager), "CONFLICT");
  await settle();
  expect(fired).toHaveLength(1);
  expect(fired[0]!.url).toBe("http://127.0.0.1:3100/api/routine-triggers/public/pub_softwareEng01/fire");
  expect(JSON.parse(fired[0]!.body)).toEqual({ requestId: made.id });
  const ts = fired[0]!.headers["X-Paperclip-Timestamp"];
  expect(fired[0]!.headers["X-Paperclip-Signature"]).toBe(`sha256=${createHmac("sha256", SECRET).update(`${ts}.${fired[0]!.body}`).digest("hex")}`);
  expect((await c("project_requests").findOne({ _id: made.id })).status).toBe("sent");
  // The sealed secret never appears in what staff or the database show.
  expect(JSON.stringify(await c("project_request_connections").findOne({ _id: "software-engineer" }))).not.toContain(SECRET);
  expect(JSON.stringify(await run("requestSetup.get", {}, admin))).not.toContain(SECRET);
  expect((await requests.maintain()).sent).toBe(0);
});

test("a refused trigger is retried with back-off, then the request fails and staff are told", async () => {
  const { run, connect, fired, settle, c, clock, requests, notices } = await setup({ status: 401 });
  await connect();
  const made = await run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, manager);
  await settle();
  expect((await c("project_requests").findOne({ _id: made.id })).attempts).toBe(1);
  clock.now = new Date(clock.now.getTime() + 2 * 60_000); await requests.sendDue();
  clock.now = new Date(clock.now.getTime() + 6 * 60_000); await requests.sendDue();
  const row = await c("project_requests").findOne({ _id: made.id });
  expect(fired).toHaveLength(3);
  // A retry inside Paperclip's replay window is signed exactly like the first attempt, so Paperclip
  // never starts a second run if the first one went through; a later retry is signed afresh.
  const stamp = (n: number) => fired[n]!.headers["X-Paperclip-Timestamp"];
  expect(stamp(1)).toBe(stamp(0));
  expect(fired[1]!.headers["X-Paperclip-Signature"]).toBe(fired[0]!.headers["X-Paperclip-Signature"]);
  expect(stamp(2)).not.toBe(stamp(0));
  expect(row.status).toBe("failed");
  expect(row.open).toBeUndefined();
  expect(row.lastError).toContain("Check the trigger's secret");
  expect(notices[0]).toMatchObject({ to: manager.email, subject: expect.stringContaining("A project request failed") });
  // Retrying reopens it.
  const retried = await run("projectRequest.retry", { id: made.id }, manager);
  expect(retried.status).toBe("queued");
});

test("agents see only their program's requests, report progress and submit exactly one fitting project", async () => {
  const { run, connect, settle, api, c, notices } = await setup();
  await connect();
  const made = await run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, manager);
  await settle();
  expect(((await api.requests(socialKey)) as any).requests).toEqual([]);
  expect(((await api.requests({ ...seKey, connectionId: null })) as any).note).toContain("isn't linked");
  const listed: any = await api.requests(seKey);
  expect(listed.requests).toHaveLength(1);
  expect(listed.requests[0]).toMatchObject({ id: made.id, lengthDays: 14, category: { label: "AI Updates Lab", leadName: "AI Updates Lab Lead" }, plannerName: "Project Architect" });
  expect(JSON.stringify(listed)).not.toMatch(/Arjun|example\.test/);
  await api.reportRequest(seKey, made.id, { status: "researching", note: "Lead is on it" });
  expect((await c("project_requests").findOne({ _id: made.id })).status).toBe("researching");
  await fails(api.reportRequest(seKey, made.id, { status: "ready" }) as Promise<unknown>, "INVALID_REQUEST");
  await fails(api.reportRequest(socialKey, made.id, { status: "writing" }) as Promise<unknown>, "NOT_FOUND");

  const wrong: any = await api.submit(seKey, [project(made.id, { durationDays: 21, mode: "team", teamSize: { min: 2, max: 3 } })]);
  expect(wrong.results[0].status).toBe("rejected");
  expect(wrong.results[0].errors.join(" ")).toContain("exactly 14 days");
  expect(wrong.results[0].errors.join(" ")).toContain("solo");
  const foreign: any = await api.submit(socialKey, [project(made.id, { programIds: ["social-creative"], skills: { required: [] } })]);
  expect(foreign.results[0].errors[0]).toContain("no such project request");

  const ok: any = await api.submit(seKey, [project(made.id)]);
  expect(ok.results[0]).toMatchObject({ status: "accepted", existing: false });
  const row = await c("project_requests").findOne({ _id: made.id });
  expect(row).toMatchObject({ status: "ready", libraryId: ok.results[0].libraryId });
  const item = await c("project_library").findOne({ _id: ok.results[0].libraryId });
  expect(item).toMatchObject({ category: "AI Updates Lab", source: { requestId: made.id } });
  expect(notices.some(notice => notice.subject.startsWith("A requested project is ready"))).toBe(true);
  // A retry of the same project is fine; a second, different one is refused.
  expect(((await api.submit(seKey, [project(made.id)])) as any).results[0].existing).toBe(true);
  const second: any = await api.submit(seKey, [project(made.id, { externalRef: "OLE-31", title: "Another idea entirely" })]);
  expect(second.results[0].errors[0]).toContain("takes no more projects");
  // Staff see who it was written for.
  const shown = await run("library.get", { id: item._id }, manager);
  expect(shown.request).toMatchObject({ id: made.id, internName: "Arjun Rao", category: "AI Updates Lab", status: "ready" });
});

test("staff approve a requested project and assign it to the intern in one step", async () => {
  const { run, connect, settle, api, c, calls } = await setup();
  await connect();
  const made = await run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, manager);
  await settle();
  await fails(run("projectRequest.approveAndAssign", { id: made.id }, manager), "CONFLICT");
  const ok: any = await api.submit(seKey, [project(made.id)]);
  const done = await run("projectRequest.approveAndAssign", { id: made.id }, manager);
  expect(done).toMatchObject({ assigned: true, status: "assigned" });
  await settle();
  expect((await c("project_library").findOne({ _id: ok.results[0].libraryId })).status).toBe("approved");
  expect(calls.map(call => call.method)).toContain("project.create");
  expect((await c("project_assignments").findOne({ _id: done.assignmentId })).target.applicationIds).toEqual(["A2"]);
  expect((await c("project_requests").findOne({ _id: made.id })).open).toBeUndefined();
});

test("stalled requests wait for staff; requests close when the intern gets work or staff reject the project", async () => {
  const { run, connect, settle, api, c, clock, requests } = await setup();
  await connect();
  const stuck = await run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, manager);
  const other = await run("projectRequest.create", { applicationId: "A1", categoryId: "director:software-engineer", lengthDays: 10 }, manager);
  expect(other.category).toBeNull();
  await settle();
  const listed: any = await api.requests(seKey);
  expect(listed.requests.find((item: any) => item.id === other.id).availableCategories).toHaveLength(9);
  clock.now = new Date(clock.now.getTime() + 3 * 3_600_000);
  await requests.maintain();
  expect((await c("project_requests").findOne({ _id: stuck.id })).status).toBe("stalled");
  expect((await run("projectRequest.retry", { id: stuck.id }, manager)).status).toBe("queued");

  // A1 gets a project another way: the request closes.
  await c("projects").insertOne({ _id: "P-new", name: "Other", programId: "software-engineer", createdOn: today, team: ["A1"], status: "In progress" });
  clock.now = new Date(clock.now.getTime() + 2 * 60_000);
  await requests.maintain();
  expect((await c("project_requests").findOne({ _id: other.id })).status).toBe("cancelled");

  // Staff reject A2's requested project: the request closes as rejected.
  await settle();
  const ok: any = await api.submit(seKey, [project(stuck.id)]);
  await run("library.reject", { id: ok.results[0].libraryId, reason: "Too close to last month's project." }, manager);
  clock.now = new Date(clock.now.getTime() + 2 * 60_000);
  await requests.maintain();
  const closed = await c("project_requests").findOne({ _id: stuck.id });
  expect(closed.status).toBe("rejected");
  expect(closed.history.at(-1).note).toContain("Too close");
});

test("automatic requests stay off until switched on, then wait for idle days and respect the daily cap", async () => {
  const { run, connect, c, clock, requests } = await setup();
  await connect();
  expect(await requests.automatic()).toBe(0);
  await run("requestSetup.saveSettings", { settings: { roles: { "software-engineer": { mode: "auto", categoryId: "software-engineer.ai-product-studio", lengthDays: 14, dailyCap: 1 } } } }, admin);
  // First seen without work now: not yet idle for the Warnings' 2 working days.
  expect(await requests.automatic()).toBe(0);
  clock.now = new Date(clock.now.getTime() + 4 * 86_400_000);
  expect(await requests.automatic()).toBe(1);
  const made = await c("project_requests").find({ origin: "automatic" }).toArray();
  expect(made).toHaveLength(1);
  expect(made[0]).toMatchObject({ categoryLabel: "AI Product Studio", requestedBy: null, scope: "real" });
  // The cap of one a day holds.
  expect(await requests.automatic()).toBe(0);
  await fails(run("requestSetup.saveSettings", { settings: { roles: { "software-engineer": { mode: "auto", categoryId: "social-media.trend-response", lengthDays: 14, dailyCap: 1 } } } }, admin), "INVALID_REQUEST");
});

test("an intern can ask for a project only when an admin allows it, and hears how it goes", async () => {
  const { run, connect, settle, api, c, notices, updates, clock } = await setup();
  const arjun = { id: "ACC-A2", role: "intern" as const, name: "Arjun Rao", email: "A2@example.test", applicationId: "A2", sessionVersion: 1 };
  await connect();
  // Off until an admin allows it.
  expect(await run("projectRequest.mine", {}, arjun)).toMatchObject({ enabled: false, canAsk: false, request: null });
  await fails(run("projectRequest.ask", {}, arjun), "CONFLICT");
  await run("requestSetup.saveSettings", { settings: { internRequests: { enabled: true, dailyCap: 2 } } }, admin);
  await fails(run("requestSetup.saveSettings", { settings: { internRequests: { enabled: true, dailyCap: 0 } } }, admin), "INVALID_REQUEST");
  const view = await run("projectRequest.mine", {}, arjun);
  expect(view).toMatchObject({ enabled: true, canAsk: true, why: null, length: { min: 7, max: 30, default: 14 } });
  expect(view.areas[0].label).toBe("Let the program director choose");
  expect(view.areas.map((area: any) => area.label)).toContain("AI Updates Lab");
  // Interns never reach the staff methods, and staff-only details stay out of their view.
  await fails(run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, arjun), "FORBIDDEN");
  await fails(run("projectRequest.mine", {}, manager), "FORBIDDEN");

  const asked = await run("projectRequest.ask", {}, arjun);
  expect(asked).toMatchObject({ status: "queued", area: "Chosen by the program director", lengthDays: 14, askedByMe: true });
  expect(JSON.stringify(asked)).not.toMatch(/brief|Architect|leadName|connection/i);
  const row = await c("project_requests").findOne({ _id: asked.id });
  expect(row).toMatchObject({ origin: "intern", applicationId: "A2", requestedBy: { id: "ACC-A2" }, categoryId: null });
  expect(row.history[0].note).toContain("asked by the intern");
  await settle();
  await fails(run("projectRequest.ask", {}, arjun), "CONFLICT");
  expect((await run("projectRequest.mine", {}, arjun)).request).toMatchObject({ id: asked.id, progress: "Sent to the research team" });

  // The agents couldn't write one: the intern hears it in the portal (never a staff email), staff are told as usual.
  await api.reportRequest(seKey, asked.id, { status: "failed", note: "No good fit" });
  expect(updates).toEqual([["A2", expect.stringContaining("couldn't be prepared")]]);
  expect(await c("notifications").findOne({ recipientRole: "intern", applicationId: "A2" })).toMatchObject({ title: "Your project suggestion couldn't be prepared", href: "/intern/portal" });
  expect(await c("notifications").findOne({ recipientRole: "company", applicationId: "A2" })).toBeTruthy();
  expect(notices.some(notice => notice.to === "A2@example.test")).toBe(false);
  expect((await run("projectRequest.mine", {}, arjun)).why).toContain("tomorrow");

  // A day later they can ask again, for a chosen area and length.
  clock.now = new Date(clock.now.getTime() + 25 * 60 * 60_000);
  const again = await run("projectRequest.ask", { categoryId: "software-engineer.ai-updates-lab", lengthDays: 10 }, arjun);
  expect(again).toMatchObject({ area: "AI Updates Lab", lengthDays: 10 });
  await fails(run("projectRequest.ask", {}, { ...arjun, id: "ACC-A4", applicationId: "A4" }), "CONFLICT");
});

test("an intern whose role two programs serve can choose either program's director", async () => {
  const { run, c } = await setup();
  const sana = { id: "ACC-A6", role: "intern" as const, name: "Sana Khan", email: "A6@example.test", applicationId: "A6", sessionVersion: 1 };
  for (const [id, label] of [["social-media", "Social Media Interns"], ["design-creative", "Design & Creative Interns"]]) {
    await run("requestSetup.saveConnection", { connection: { id, label, programIds: ["social-creative"], directorName: "Program Director", plannerName: "Project Planner", trigger: { url: TRIGGER_URL.replace("softwareEng01", id.replace("-", "")), secret: SECRET } } }, admin);
    await c("agent_keys").insertOne({ _id: `AGK-${id}`, label, programIds: ["social-creative"], scope: "real", connectionId: id, tokenHash: "x" });
  }
  await run("requestSetup.saveSettings", { settings: { internRequests: { enabled: true, dailyCap: 5 } } }, admin);
  const labels = (await run("projectRequest.mine", {}, sana)).areas.map((area: any) => area.label);
  expect(labels).toContain("Design & Creative Interns: let the program director choose");
  expect(labels).toContain("Social Media Interns: let the program director choose");
  expect(new Set(labels).size).toBe(labels.length);
});

test("a mentor sees requests, and who a requested project was for, only for the interns they mentor", async () => {
  const { run, connect, settle, api, c } = await setup();
  await connect();
  const made = await run("projectRequest.create", { applicationId: "A2", categoryId: "software-engineer.ai-updates-lab", lengthDays: 14 }, manager);
  await settle();
  const libraryId = ((await api.submit(seKey, [project(made.id)])) as any).results[0].libraryId;
  const mentor = { ...admin, id: "men", staffRole: "mentor", name: "Mo Mentor", permissions: ["interns.read", "projects.read", "projects.summary", "tasks.read"] };
  const mentors = (applicationId: string) => c("interns").updateOne({ applicationId }, { $set: { mentorId: "men" } });
  await mentors("A1");
  // Arjun (A2) is someone else's intern: his request and its project's "requested for" stay hidden.
  await fails(run("projectRequest.options", { applicationId: "A2" }, mentor), "FORBIDDEN");
  await fails(run("projectRequest.get", { id: made.id }, mentor), "FORBIDDEN");
  await fails(run("projectRequest.list", { applicationId: "A2" }, mentor), "FORBIDDEN");
  expect((await run("projectRequest.list", {}, mentor)).items).toEqual([]);
  expect((await run("library.get", { id: libraryId }, mentor)).request).toBeNull();
  expect((await run("library.list", { status: "all" }, mentor)).items.find((item: any) => item.id === libraryId).request).toBeNull();
  expect((await run("library.get", { id: libraryId }, manager)).request).toMatchObject({ internName: "Arjun Rao" });
  // Once Arjun is theirs, they see both.
  await mentors("A2");
  expect((await run("projectRequest.get", { id: made.id }, mentor)).id).toBe(made.id);
  expect((await run("projectRequest.list", {}, mentor)).items.map((item: any) => item.id)).toEqual([made.id]);
  expect((await run("library.get", { id: libraryId }, mentor)).request).toMatchObject({ internName: "Arjun Rao" });
});
