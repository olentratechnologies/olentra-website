import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { addDays } from "../../src/modules/project-library/matching";
import { CONNECTED_LOOKUPS } from "../../src/modules/staff-access/lookups/connected";
import { PROJECT_CHANGES } from "../../src/modules/staff-access/writes/connected-projects";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/**
 * The changes to the project library, assignments, automation and project requests that the staff
 * assistant can prepare. The research program (Paperclip) is a stand-in: every web call the portal
 * makes is recorded here and none leaves.
 */
let w: World;
const people: Record<string, Awaited<ReturnType<World["applicant"]>>> = {}, calls: { url: string; body: string }[] = [], today = civilToday();
const id = (name: string) => people[name]!.application;
const kept = { fetch: globalThis.fetch, key: process.env.PROJECT_REQUEST_SECRET_KEY, url: process.env.PAPERCLIP_LOCAL_URL }, SECRET = "s".repeat(40);
const row = (name: string, id: string) => w.c(name).findOne({ _id: id } as any) as Promise<any>;
async function until(check: () => Promise<boolean>, what: string) { for (let n = 0; n < 150; n++) { if (await check()) return; await Bun.sleep(100); } throw new Error(`Waited 15 s for ${what}.`); }
const projectEmails = (name: string) => w.c("outbox").countDocuments({ type: "applicantStatus", "payload.status": "project-assigned", "payload.applicationId": id(name) } as any);
/** Setting a project up carries on after the answer: wait until everyone on it has their one email. */
const assigned = async (...names: string[]) => { for (const name of names) await until(async () => await projectEmails(name) > 0, `${name}'s project email`); await Bun.sleep(200); expect(await Promise.all(names.map(projectEmails))).toEqual(names.map(() => 1)); };

beforeAll(async () => {
  process.env.PROJECT_REQUEST_SECRET_KEY = randomBytes(32).toString("hex"); process.env.PAPERCLIP_LOCAL_URL = "http://paperclip.example.com";
  globalThis.fetch = (async (url: any, init: any) => { calls.push({ url: String(url), body: String(init?.body ?? "") }); return Response.json({ status: "issue_created", linkedIssueId: "issue-1", id: "run-1" }, { status: 202 }); }) as any;
  w = await createWorld("projects");
  const names = ["Asha Pillai", "Bela Nair", "Chand Roy", "Devi Shah", "Eshan Jain", "Fara Khan", "Gopal Sen", "Hema Das", "Isha Rao", "Jai Bose", "Kira Mehta"];
  for (const name of names) people[name] = await w.intern(name, { application: { skills: ["React", "Node.js"] }, intern: { startOn: addDays(today, -5), endOn: addDays(today, 70) } });
  people["Tess Trial"] = await w.intern("Tess Trial", { application: { test: true, skills: ["React"] }, intern: { startOn: addDays(today, -5), endOn: addDays(today, 70) } });
  await w.c("teams").insertOne({ _id: "TEAM-orbit", name: "Orbit", batch: "Batch 1", status: "Active", members: [id("Bela Nair"), id("Chand Roy")], projectIds: [], revision: 1 } as any);
  await w.c("team_memberships").insertMany([{ _id: id("Bela Nair"), teamId: "TEAM-orbit" }, { _id: id("Chand Roy"), teamId: "TEAM-orbit" }] as any);
  await w.c("agent_keys").insertMany(["real", "test"].map(scope => ({ _id: `KEY-${scope}`, label: `Agents ${scope}`, programIds: ["software-engineer"], scope, connectionId: "software-engineer", tokenHash: `made-up-${scope}` })) as any);
  await w.domain.execute("requestSetup.saveConnection", { connection: { id: "software-engineer", label: "Software Engineer program", programIds: ["software-engineer"], directorName: "Program Director", plannerName: "Planner", trigger: { url: "https://intelligence.example.com/api/routine-triggers/public/pub_softwareEng01/fire", secret: SECRET } } }, w.admin, "save-connection-setup-1");
}, 60_000);
afterAll(async () => {
  globalThis.fetch = kept.fetch;
  for (const [name, value] of [["PROJECT_REQUEST_SECRET_KEY", kept.key], ["PAPERCLIP_LOCAL_URL", kept.url]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  await w?.close();
}, 60_000);

const content = { role_ids: ["software-engineer"], summary: "Rank resumes against a job description, with reasons.", plan: "# Plan\nResearch, build, demo.", needed_skills: ["react"], duration_days: 21, tasks: [{ title: "Research parsers", description: "Compare three parsers.", day: 5 }, { title: "Build the API", description: "Score resumes.", day: 18, required: false }] };
/** A library project an agent sent, waiting for review. */
async function fromAgent(key: string, title: string, more = {}) {
  const base = await row("project_library", w.bag.solo), _id = `LIB-${key}`;
  await w.c("project_library").insertOne({ ...base, _id, title, titleKey: title.toLowerCase(), status: "pending", source: { kind: "agent", keyLabel: "Agents real", keyId: "KEY-real", externalRef: key }, createdAt: new Date(), updatedAt: new Date(), ...more } as any);
  return _id;
}
/** An assignment that stopped: a finished one, copied for someone else. */
async function stoppedFor(key: string, name: string, approval: Record<string, unknown>) {
  const base = await w.c("project_assignments").findOne({ status: "assigned", "target.applicationIds": id("Asha Pillai") } as any) as any, _id = `ASG-${key}`;
  const { assignedAt: _at, ...rest } = base;
  await w.c("project_assignments").insertOne({ ...rest, _id, status: "approving", target: { ...base.target, applicationIds: [id(name)] }, final: { ...base.final, applicationIds: [id(name)] }, claims: [], approval: { runAs: "ACC-admin", claimedByName: "Asha Admin", error: { step: "project", message: "The portal was busy.", at: new Date() }, taskResults: {}, ...approval } } as any);
  return { assignment_id: _id };
}
const requestFor = async (name: string) => (await w.c("project_requests").find({ applicationId: id(name) } as any).sort({ createdAt: -1 }).toArray())[0] as any;
const setup = async () => { const view = await w.lookUp("project_request_setup"); return { settings: view.settings, categories: view.connections.find((item: any) => item.id === "software-engineer").categories as any[] }; };
const samples: Sample[] = [
  // The library
  { action: "add_library_project", input: () => ({ title: "Resume screener", ...content, links: [{ label: "Guide", url: "https://docs.example.com/guide" }] }), card: ["Software Engineer", "# Plan\\nResearch, build, demo.", "Compare three parsers.", "https://docs.example.com/guide", "Day 18: Build the API (optional)"], after: async (_w, outcome) => { w.bag.solo = outcome.match(/id is (\S+)\./)![1]; expect(await row("project_library", w.bag.solo)).toMatchObject({ status: "approved", scope: "real" }); } },
  { action: "add_library_project", input: () => ({ title: "Team dashboard", ...content, team: { min: 2, max: 4 } }), card: ["teams of 2 to 4"], after: (_w, outcome) => { w.bag.team = outcome.match(/id is (\S+)\./)![1]; } },
  { action: "add_library_project", test: true, input: () => ({ title: "Trial project", ...content }), after: async (_w, outcome) => { w.bag.trial = outcome.match(/id is (\S+)\./)![1]; expect((await row("project_library", w.bag.trial)).scope).toBe("test"); } },
  { action: "change_library_project", input: () => ({ library_project_id: w.bag.solo, title: "AI resume screener", max_per_batch: 20 }), card: ["Resume screener", "AI resume screener", "At most 20 times"], after: async () => { const item = await row("project_library", w.bag.solo); expect(item).toMatchObject({ title: "AI resume screener", maxPerBatch: 20, status: "approved" }); expect(item.tasks.length).toBe(2); expect(item.links.length).toBe(1); } },
  { action: "approve_library_project", input: async () => ({ library_project_id: await fromAgent("agent1", "Chat widget") }), card: ["Written by an agent (Agents real)", "Compare three parsers."], after: async () => expect((await row("project_library", "LIB-agent1")).status).toBe("approved") },
  { action: "reject_library_project", input: async () => ({ library_project_id: await fromAgent("agent2", "Vague idea"), reason: "Too vague" }), card: ["Too vague"], after: async () => expect(await row("project_library", "LIB-agent2")).toMatchObject({ status: "rejected" }) },
  { action: "retire_library_project", input: () => ({ library_project_id: "LIB-agent1" }), after: (_w, outcome) => expect(outcome).toContain("Before, it was approved") },
  { action: "restore_library_project", input: () => ({ library_project_id: "LIB-agent1" }), card: ["None"], after: async () => { expect((await row("project_library", "LIB-agent1")).status).toBe("approved"); await w.c("project_library").deleteOne({ _id: "LIB-agent1" } as any); } },
  // Skills
  { action: "add_skill", input: () => ({ name: "Paper Craft", also_called: ["papercraft"] }), card: ["Every role"], after: async () => expect(JSON.stringify(await w.lookUp("skill_list"))).toContain("Paper Craft") },
  { action: "change_skill", input: () => ({ skill: "paper-craft", role_ids: ["software-engineer"] }), card: ["Every role → Software Engineer"], after: async () => expect((await w.lookUp("skill_list")).items.find((item: any) => item.slug === "paper-craft")).toMatchObject({ aliases: ["papercraft"], programIds: ["software-engineer"], active: true }) },
  { action: "archive_skill", input: () => ({ skill: "paper-craft" }), after: async () => expect((await w.lookUp("skill_list")).items.find((item: any) => item.slug === "paper-craft").active).toBe(false) },
  // Assignments
  { action: "assign_library_projects", input: () => ({ assignments: [{ library_project_id: w.bag.solo, application_id: id("Asha Pillai") }, { library_project_id: w.bag.team, team_id: "TEAM-orbit" }] }), card: ["Asha Pillai, Bela Nair, Chand Roy", "AI resume screener, 21 days, 2 tasks", "3 \\\"new project\\\" emails"], after: async (_w, outcome) => { expect(outcome).toMatch(/^2 assignments started/); await assigned("Asha Pillai", "Bela Nair", "Chand Roy"); } },
  { action: "dismiss_project_suggestion", input: () => ({ library_project_id: w.bag.solo, application_id: id("Kira Mehta"), reason: "Did this before" }), card: ["Kira Mehta", "Did this before"], after: async () => expect(await row("assignment_dismissals", `${w.bag.solo}:${id("Kira Mehta")}`)).toBeTruthy() },
  { action: "retry_assignment", input: () => stoppedFor("retry", "Devi Shah", {}), card: ["Stopped: The portal was busy.", "0 of 2 tasks"], after: () => assigned("Devi Shah") },
  { action: "take_over_assignment", input: () => stoppedFor("take", "Eshan Jain", { runAs: "ACC-second", claimedByName: "Bina Admin" }), card: ["Bina Admin", "in your name"], after: () => assigned("Eshan Jain") },
  { action: "cancel_assignment", input: async () => ({ ...await stoppedFor("cancel", "Fara Khan", {}), reason: "Not now" }), card: ["Fara Khan", "Not now"], after: async () => { expect((await row("project_assignments", "ASG-cancel")).status).toBe("cancelled"); expect(await projectEmails("Fara Khan")).toBe(0); } },
  { action: "finish_assignment_without_tasks", input: async () => {
    await w.c("projects").insertOne({ _id: "PRJ-half", name: "AI resume screener", status: "In progress", team: [id("Gopal Sen")], links: [], programId: "software-engineer", assignmentId: "ASG-finish" } as any);
    return stoppedFor("finish", "Gopal Sen", { projectId: "PRJ-half", members: [id("Gopal Sen")] });
  }, card: ["Research parsers, Build the API"], emails: 1, after: () => assigned("Gopal Sen") },
  // Automation
  { action: "change_automation_settings", input: () => ({ run_as: "bina", max_per_run: 1, daily_summary: false }), card: ["Bina Admin"], after: async () => expect(await w.lookUp("project_automation")).toMatchObject({ runAs: { name: "Bina Admin" }, maxPerSweep: 1, enabled: false }) },
  { action: "set_automation_mode", input: () => ({ mode: "all" }), card: ["Assigns every suitable match", "Off, so nothing is assigned yet"] },
  { action: "set_automation_mode", input: () => ({ role_id: "software-engineer", mode: "auto", min_score: 1 }), card: ["at or above the score (1)"], after: async () => expect((await w.lookUp("project_automation")).roles.find((role: any) => role.id === "software-engineer").override).toEqual({ mode: "auto", threshold: 1 }) },
  { action: "turn_on_project_automation", input: () => ({}), card: ["Bina Admin", "Fara Khan, Hema Das"], after: async () => expect((await w.lookUp("project_automation")).enabled).toBe(true) },
  { action: "run_automation_now", input: () => ({}), card: ["Hema Das", "1 assignment"], after: async (_w, outcome) => {
    expect(outcome).toMatch(/^1 project being assigned/);
    const names = ["Fara Khan", "Hema Das", "Isha Rao", "Jai Bose", "Kira Mehta"]; await until(async () => (await Promise.all(names.map(projectEmails))).some(Boolean), "the automatic project");
    w.bag.free = []; for (const name of names) if (!await projectEmails(name)) w.bag.free.push(name);
    expect(w.bag.free.length).toBe(4);
  } },
  { action: "turn_off_project_automation", input: () => ({}), after: async () => expect((await w.lookUp("project_automation")).enabled).toBe(false) },
  // Requests
  { action: "request_project", input: async () => { w.bag.category = (await setup()).categories.find((item: any) => item.enabled)?.id; return { application_id: id(w.bag.free[0]), category_id: w.bag.category, length_days: 14 }; }, card: ["14 days", "No name or email", "The intern isn't told"], after: async () => {
    await until(async () => calls.length > 0, "the call to the research program");
    expect(calls.length).toBe(1); expect(calls[0]!.url).toStartWith("http://paperclip.example.com/api/routine-triggers/public/pub_softwareEng01/fire");
    for (const never of [w.bag.free[0], id(w.bag.free[0]), "@example.com", SECRET]) expect(calls[0]!.body).not.toContain(never);
  } },
  { action: "approve_requested_project", input: async () => {
    const request = await requestFor(w.bag.free[0]), libraryId = await fromAgent("asked", "Made to order", { source: { kind: "agent", keyLabel: "Agents real", keyId: "KEY-real", externalRef: "asked", requestId: request._id } });
    await w.c("project_requests").updateOne({ _id: request._id }, { $set: { status: "ready", libraryId } }); w.bag.request = request._id;
    return { request_id: request._id };
  }, card: ["Made to order", "Compare three parsers.", "1 \\\"new project\\\" email"], after: async () => { await assigned(w.bag.free[0]); expect((await row("project_requests", w.bag.request)).status).toBe("assigned"); } },
  { action: "request_project", test: true, input: () => ({ application_id: id("Tess Trial"), category_id: w.bag.category }), card: ["Tess Trial"] },
  { action: "retry_project_request", input: async () => {
    await w.make("request_project", { application_id: id(w.bag.free[1]), category_id: w.bag.category }); await until(async () => (await requestFor(w.bag.free[1])).status === "sent", "the request to be sent");
    const request = await requestFor(w.bag.free[1]); await w.c("project_requests").updateOne({ _id: request._id }, { $set: { status: "failed", lastError: "It took too long." }, $unset: { open: "" } }); calls.length = 0;
    return { request_id: request._id };
  }, card: ["failed: It took too long."], after: () => until(async () => calls.length === 1, "the second call") },
  { action: "cancel_project_request", input: async () => ({ request_id: (await requestFor(w.bag.free[1]))._id, reason: "Has other work" }), card: ["Has other work", "Nobody"], after: async () => expect((await requestFor(w.bag.free[1])).status).toBe("cancelled") },
  // Settings for requests
  { action: "add_request_category", input: () => ({ program_id: "software-engineer", name: "Compilers", lead_agent: "Compiler Lead", description: "Small languages." }), card: ["Compiler Lead"], after: async () => { w.bag.compilers = (await setup()).categories.find((item: any) => item.label === "Compilers").id; } },
  { action: "change_request_category", input: () => ({ category_id: w.bag.compilers, name: "Languages", on: false }), card: ["Compilers → Languages", "Yes → No"], after: async () => expect((await setup()).categories.find((item: any) => item.id === w.bag.compilers)).toMatchObject({ label: "Languages", leadName: "Compiler Lead", description: "Small languages.", enabled: false }) },
  { action: "change_request_limits", input: () => ({ staff_per_day: 7 }), card: ["→ 7"], after: async () => expect((await setup()).settings.manualDailyCap).toBe(7) },
  { action: "switch_intern_project_requests", input: async () => { w.bag.internsAsk = !(await setup()).settings.internRequests.enabled; return { on: w.bag.internsAsk }; }, after: async () => expect((await setup()).settings).toMatchObject({ manualDailyCap: 7, internRequests: { enabled: w.bag.internsAsk } }) },
  { action: "turn_on_automatic_requests", input: () => ({ role_id: "software-engineer", category_id: w.bag.category, length_days: 28, per_day: 2 }), card: ["28 days, at most 2 a day"], after: async () => expect((await setup()).settings.roles["software-engineer"]).toEqual({ mode: "auto", categoryId: w.bag.category, lengthDays: 28, dailyCap: 2 }) },
  { action: "turn_off_automatic_requests", input: () => ({ role_id: "software-engineer" }), after: async () => expect((await setup()).settings.roles["software-engineer"].mode).toBe("off") },
];

test("every change does what its card says, and only the research program is called", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(PROJECT_CHANGES).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
  expect(calls.filter(call => !call.url.startsWith("http://paperclip.example.com/"))).toEqual([]);
}, 90_000);

test("Test mode reaches no real person or project, and a real chat no test one", async () => {
  await Bun.sleep(500);
  await stoppedFor("wall", "Jai Bose", {});
  const real = id("Isha Rao"), request_id = w.bag.request, library_project_id = w.bag.solo, assignment_id = "ASG-wall", before = await w.dump(), through: string[] = [], made = calls.length;
  const attempts: [string, Record<string, unknown>][] = [
    ["change_library_project", { library_project_id, title: "x" }], ["approve_library_project", { library_project_id }], ["reject_library_project", { library_project_id, reason: "Too vague" }], ["retire_library_project", { library_project_id }], ["restore_library_project", { library_project_id }], ["add_skill", { name: "x1" }], ["change_skill", { skill: "react", name: "x" }], ["archive_skill", { skill: "react" }],
    ["assign_library_projects", { assignments: [{ library_project_id: w.bag.trial, application_id: real }] }], ["assign_library_projects", { assignments: [{ library_project_id, application_id: id("Tess Trial") }] }], ["assign_library_projects", { assignments: [{ library_project_id: w.bag.trial, team_id: "TEAM-orbit" }] }], ["dismiss_project_suggestion", { library_project_id: w.bag.trial, application_id: real }],
    ["retry_assignment", { assignment_id }], ["take_over_assignment", { assignment_id }], ["finish_assignment_without_tasks", { assignment_id }], ["cancel_assignment", { assignment_id }], ["turn_on_project_automation", {}], ["turn_off_project_automation", {}], ["set_automation_mode", { mode: "off" }], ["change_automation_settings", { max_per_run: 5 }], ["run_automation_now", {}],
    ["request_project", { application_id: real, category_id: w.bag.category }], ["cancel_project_request", { request_id }], ["retry_project_request", { request_id }], ["approve_requested_project", { request_id }], ["add_request_category", { program_id: "software-engineer", name: "xxx", lead_agent: "xxx" }], ["change_request_category", { category_id: w.bag.category, name: "xxx" }], ["change_request_limits", { staff_per_day: 9 }], ["switch_intern_project_requests", { on: false }],
    ["turn_on_automatic_requests", { role_id: "software-engineer" }], ["turn_off_automatic_requests", { role_id: "software-engineer" }],
  ];
  for (const [action, params] of attempts) await w.changes.prepare(w.key("test"), { action, params }).then(() => through.push(action), error => { if (!["TEST_SCOPE", "CONFLICT", "NOT_FOUND", "INVALID_REQUEST"].includes(error.code)) through.push(`${action} ${error.code}: ${error.message}`); });
  const trial = await requestFor("Tess Trial");
  for (const [action, params] of [["retire_library_project", { library_project_id: w.bag.trial }], ["assign_library_projects", { assignments: [{ library_project_id, application_id: id("Tess Trial") }] }], ["cancel_project_request", { request_id: trial._id }], ["request_project", { application_id: id("Tess Trial"), category_id: w.bag.category }]] as [string, Record<string, unknown>][]) await w.changes.prepare(w.key("real"), { action, params }).then(() => through.push(`${action} on a test record`), error => expect(error.code).toBe("TEST_SCOPE"));
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
  expect(calls.length).toBe(made);
}, 60_000);

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = async (action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`), library_project_id = w.bag.solo;
  expect(await refused("add_library_project", { title: "Late task", ...content, duration_days: 10 })).toMatch(/^INVALID_REQUEST: This library project can't be saved/);
  expect(await refused("add_library_project", { title: "No role", ...content, role_ids: ["nobody"] })).toMatch(/no role nobody/);
  expect(await refused("change_library_project", { library_project_id, title: "AI resume screener" })).toMatch(/already like that/);
  expect(await refused("change_library_project", { library_project_id: "LIB-agent2", title: "x" })).toMatch(/is rejected/);
  expect(await refused("approve_library_project", { library_project_id })).toMatch(/already approved/);
  expect(await refused("restore_library_project", { library_project_id })).toMatch(/Only a retired project/);
  expect(await refused("add_skill", { name: "React" })).toMatch(/already on the list/);
  expect(await refused("assign_library_projects", { assignments: [{ library_project_id }] })).toMatch(/needs "application_id" or "team_id"/);
  expect(await refused("assign_library_projects", { assignments: [{ library_project_id, application_id: id("Isha Rao") }, { library_project_id: w.bag.team, application_id: id("Isha Rao") }] })).toMatch(/listed twice/);
  expect(await refused("dismiss_project_suggestion", { library_project_id, application_id: id("Kira Mehta") })).toMatch(/already dismissed/);
  expect(await refused("take_over_assignment", { assignment_id: "ASG-wall" })).toMatch(/You started this one/);
  expect(await refused("finish_assignment_without_tasks", { assignment_id: "ASG-wall" })).toMatch(/No project was made yet/);
  expect(await refused("cancel_assignment", { assignment_id: "ASG-cancel" })).toMatch(/already cancelled/);
  expect(await refused("turn_off_project_automation", {})).toMatch(/already off/);
  expect(await refused("run_automation_now", {})).toMatch(/Turn it on first/);
  expect(await refused("change_automation_settings", { run_as: "Zoe" })).toMatch(/Nobody called Zoe/);
  expect(await refused("change_automation_settings", { run_as: "admin" })).toMatch(/More than one person/);
  expect(await refused("set_automation_mode", { mode: "same_as_others" })).toMatch(/only for one role/);
  expect(await refused("request_project", { application_id: id("Asha Pillai"), category_id: w.bag.category })).toMatch(/can't get a requested project now/);
  expect(await refused("approve_requested_project", { request_id: w.bag.request })).toMatch(/Only a ready project/);
  expect(await refused("change_request_category", { category_id: "none" })).toMatch(/no such category/);
}, 60_000);

test("the project lookups show what they keep, no secrets, and change nothing", async () => {
  const hides = () => [SECRET, "pub_softwareEng01", "KEY-real", "ACC-"], lookups = [
    { lookup: "library_projects", params: () => ({ status: "all" }), shows: () => ["AI resume screener", "Made to order"], hides: () => ["Trial project"] }, { lookup: "library_projects", test: true, shows: () => ["Trial project"], hides: () => ["AI resume screener"] },
    { lookup: "library_project", params: () => ({ id: w.bag.solo }), shows: () => ["Compare three parsers."], hides }, { lookup: "library_project", params: () => ({ id: "LIB-asked" }), hides }, { lookup: "skill_list", shows: () => ["react"] },
    { lookup: "project_assignments", params: () => ({ status: "all" }), shows: () => ["Asha Pillai", "Orbit", "The portal was busy."], hides }, { lookup: "project_automation", shows: () => ["Bina Admin"], hides }, { lookup: "automation_staff", shows: () => ["Asha Admin"], hides },
    { lookup: "project_request_options", params: () => ({ applicationId: id(w.bag.free[2]) }), shows: () => ["Software Engineer program"], hides }, { lookup: "project_request_options", test: true, params: () => ({ applicationId: id("Tess Trial") }) }, { lookup: "project_requests", params: () => ({ status: "all" }), shows: () => [w.bag.request], hides: () => ["Tess Trial"] }, { lookup: "project_requests", test: true, shows: () => ["Tess Trial"] },
    { lookup: "project_request", params: () => ({ id: w.bag.request }), hides }, { lookup: "project_request_setup", shows: () => ["Languages"], hides },
  ];
  expect(await checkLookups(w, lookups)).toEqual([]);
  const elsewhere = /^(meeting_|slack_|github_(accounts|repositories|repository)$|standup_time_check$|free_standup_times$)/;
  expect(Object.keys(CONNECTED_LOOKUPS).filter(name => !elsewhere.test(name) && !lookups.some(sample => sample.lookup === name))).toEqual([]);
}, 60_000);

test("an intern's own request is on the card of whatever would close it", async () => {
  const asks = async (name: string, status: string, more = {}) => { people[name] = await w.intern(name, { application: { skills: ["React"] }, intern: { startOn: addDays(today, -5), endOn: addDays(today, 70) } }); await w.c("project_requests").insertOne({ _id: `PRQ-${name}`, scope: "real", open: true, status, origin: "intern", applicationId: id(name), internName: name, programId: "software-engineer", batch: "Batch 1", lengthDays: 14, connectionId: "software-engineer", connectionLabel: "Software Engineer program", category: null, history: [], createdAt: new Date(), updatedAt: new Date(), ...more } as any); };
  const told = async (name: string) => (await w.c("notifications").find({ applicationId: id(name) } as any).toArray()).map((row: any) => row.title);
  await asks("Lina Paul", "ready", { libraryId: await fromAgent("own1", "For Lina", { status: "approved" }) });
  await asks("Moni Dey", "ready", { libraryId: await fromAgent("own2", "For Moni") });
  await asks("Nila Sen", "researching");
  await expect(w.changes.prepare(w.key("real"), { action: "retire_library_project", params: { library_project_id: "LIB-own1" } })).rejects.toThrow(/written for Lina Paul.*approve_requested_project/);
  const rejected = await w.make("reject_library_project", { library_project_id: "LIB-own2", reason: "Too vague" });
  expect(JSON.stringify(rejected.card.preview)).toContain("Moni Dey asked for it, and gets the portal notification");
  const given = await w.make("assign_library_projects", { assignments: [{ library_project_id: w.bag.solo, application_id: id("Nila Sen") }] });
  expect(JSON.stringify(given.card.preview)).toContain("The project asked for Nila Sen is no longer needed");
  await assigned("Nila Sen"); await w.domain.runProjectRequests();
  expect([await told("Moni Dey"), await told("Nila Sen"), (await row("project_requests", "PRQ-Lina Paul")).status]).toEqual([expect.arrayContaining(["Your project suggestion wasn't approved"]), expect.arrayContaining(["Your project request was closed"]), "ready"]);
  await w.c("project_requests").updateOne({ _id: "PRQ-Lina Paul" } as any, { $set: { status: "cancelled" }, $unset: { open: "" } });
}, 60_000);

test("a paused automation isn't started again by a settings change", async () => {
  await w.c("accounts").insertOne({ _id: "ACC-third", role: "company", staffRole: "admin", name: "Cora Smith", email: "cora@example.com", sessionVersion: 1 } as any);
  const before = await w.lookUp("project_automation"); if (before.enabled) await w.make("turn_off_project_automation", {});
  await w.make("set_automation_mode", { mode: "off" }).catch(() => null);
  await w.make("turn_on_project_automation", { run_as: "Cora" });
  await w.c("accounts").updateOne({ _id: "ACC-third" } as any, { $set: { disabled: true } });
  await w.domain.runProjectAutomation(); expect((await w.lookUp("project_automation")).lastSweep.paused).toBeTruthy();
  await expect(w.changes.prepare(w.key("real"), { action: "change_automation_settings", params: { run_as: "Bina" } })).rejects.toThrow(/on but paused.*turn_on_project_automation/);
  const { card } = await w.make("change_automation_settings", { max_per_run: 3 }); expect(JSON.stringify(card.preview)).toContain("Interns without a project now");
  await w.make("turn_off_project_automation", {}); await w.c("accounts").deleteOne({ _id: "ACC-third" } as any);
}, 60_000);
