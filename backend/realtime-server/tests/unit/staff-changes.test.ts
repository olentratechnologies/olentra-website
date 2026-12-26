import { expect, test } from "bun:test";
import { DomainError } from "../../src/shared/errors";
import { CHANGE_LIMITS, createStaffChanges, type SessionKey } from "../../src/modules/staff-access/changes";
import type { ChangeRule } from "../../src/modules/staff-access/write-rules";
import { applicationsFor, peopleOf, who } from "../../src/modules/staff-access/writes/helpers";
import { memoryDb } from "./memory-db";

/** The change engine (modules/staff-access/changes.ts) on a table of its own: who may prepare, what a card is, and that only the person's own click runs it. */

const admin = { id: "ACC-A", role: "company" as const, name: "Asha", email: "asha@example.test", staffRole: "admin", sessionVersion: 3 } as any;
const other = { ...admin, id: "ACC-B", name: "Bina", email: "bina@example.test" };
const reviewer = { ...admin, id: "ACC-R", name: "Ravi", staffRole: "reviewer", permissions: ["applications.read", "applications.review"] };
const person = (id: string, name: string, extra = {}) => ({ _id: id, name, email: `${id.toLowerCase()}@example.test`, status: "Applied", version: 1, ...extra });

const rule = (over: Partial<ChangeRule>): ChangeRule => ({
  page: "Applications", title: "Greet people", description: "Sends a greeting.", words: "hello", methods: ["application.update"], level: "approve", test: "people", repeat: "key",
  params: { application_ids: { type: "list", of: { type: "id" }, max: 100 }, text: { type: "text", max: 50 } }, required: ["application_ids"],
  async plan(input, ctx) { const rows = await applicationsFor(ctx, input.application_ids), people = peopleOf(rows); return { params: { ids: rows.map(row => row.id), text: input.text ?? "", ...(ctx.scope === "test" ? { testMode: true } : {}) }, people, title: `Greet ${rows.length}`, fields: [who(people), { label: "Status", value: rows.map(row => row.status).join() }] }; },
  outcome: result => `Greeted ${result.count}.`, ...over,
});
const greet = rule({});
const table: Record<string, ChangeRule> = {
  greet,
  greet_once: rule({ title: "Greet once", repeat: "never" }),
  pin: rule({ title: "Pin people", level: "now" }),
  erase: rule({ title: "Erase", level: "typed", methods: ["applicant.erase"], async plan(input, ctx) { return { ...(await greet.plan(input, ctx)), phrase: "erase me" }; } }),
  everyone: rule({ title: "Change a shared setting", methods: ["settings.update"], test: "refuse", params: {}, required: [], async plan() { return { params: {}, title: "Everyone", fields: [] }; } }),
  batch: rule({ title: "Greet a group", group: true, params: {}, required: [], async plan(_input, ctx) { const rows = await ctx.collection("applications").find({ status: "Shortlisted" }).toArray(), people = [{ id: "OL-1", name: "Meera" }, ...rows.map((row: any) => ({ id: row._id, name: row.name }))]; return { params: {}, people, title: `Greet ${people.length}`, fields: [who(people)] }; } }),
  nobody: rule({ title: "Names nobody", params: {}, required: [], async plan() { return { params: {}, title: "Nobody", fields: [] }; } }),
};

async function setup({ settings = {} as Record<string, unknown>, run = (async (_method: string, params: any) => ({ count: params.ids?.length ?? 0 })) as (method: string, params: any, actor: any, key?: string) => Promise<any> } = {}) {
  const db = memoryDb(), clock = { now: new Date("2026-12-26T06:00:00Z") }, ran: { method: string; params: any; actor: string; key?: string }[] = [], errors: unknown[] = [];
  const accounts = new Map<string, any>([admin, other, reviewer].map(row => [row.id, { ...row }]));
  const limits = { mode: "on", who: "staff", changes: "on", dailyChanges: 100, ...settings } as any;
  await db.collection("applications").insertMany([person("OL-1", "Meera"), person("OL-2", "Dev"), person("OL-3", "Dev"), person("OL-T", "Tester", { test: true })]);
  await db.collection("staff_assistant_conversations").insertOne({ _id: "CHAT-1", accountId: admin.id });
  const changes = createStaffChanges({
    collection: db.collection, table, account: async id => accounts.get(id) ?? null, settings: async () => limits, now: () => clock.now, logError: error => errors.push(error),
    execute: async (method, params, actor, key) => { ran.push({ method, params, actor: actor!.id, key }); return run(method, params, actor, key); },
  });
  await changes.initialize();
  const key = (over: Partial<SessionKey> = {}, turnId = "TURN-1"): SessionKey => ({ id: "K", accountId: admin.id, label: "", scope: "real", readOnly: false, expiresAt: null, change: { conversationId: "CHAT-1", turnId, model: "m", promptHash: "h", keepUntil: new Date("2027-06-01") }, ...over } as any);
  const card = async (turnId = "TURN-1") => (await changes.cards({ turnId })).at(-1)!;
  /** What the browser sends for the card on the screen. */
  const seen = async () => { const { id, version } = await card(); return { actionId: id, version }; };
  const prepare = (action: string, params: unknown = { application_ids: ["OL-1"] }, over?: Partial<SessionKey>, turnId?: string) => changes.prepare(key(over, turnId), { action, params });
  const audit = async () => (await db.collection("staff_audit").find({ action: "staffAssistant.change" }).toArray()).map((row: any) => row.detail ?? row);
  return { db, clock, ran, errors, accounts, limits, changes, key, card, seen, prepare, audit };
}
const refusal = async (promise: Promise<unknown>) => { try { await promise; } catch (error) { if (error instanceof DomainError) return `${error.code}: ${error.message}`; throw error; } throw new Error("expected a refusal"); };

test("a risky change only makes a card; it runs once, as the person, when they approve", async () => {
  const t = await setup();
  expect(await t.prepare("greet")).toMatchObject({ status: "waiting_for_approval", title: "Greet 1" });
  expect(t.ran).toEqual([]);
  const card = await t.card();
  expect(card).toMatchObject({ status: "proposed", effect: "approve", confirmPhrase: null, title: "Greet 1", preview: { title: "Greet 1", fields: [{ label: "Person", value: "Meera (ol-1@example.test)" }, { label: "Status", value: "Applied" }] } });
  const [first, second] = await Promise.all([t.changes.approve(admin, { actionId: card.id, version: card.version }), t.changes.approve(admin, { actionId: card.id, version: card.version })]);
  expect(t.ran).toEqual([{ method: "application.update", params: { ids: ["OL-1"], text: "" }, actor: admin.id, key: card.id }]);
  expect([first, second].filter(row => row.finished)).toHaveLength(1);
  expect(await t.changes.approve(admin, { actionId: card.id, version: card.version })).toMatchObject({ finished: false, action: { status: "executed", outcome: "Greeted 1." } });
  expect(t.ran).toHaveLength(1);
  expect(await t.audit()).toEqual([expect.objectContaining({ change: "Greet people", result: "done", asked: "approve", people: 1 })]);
  expect(JSON.stringify(await t.audit())).not.toContain("Meera");
});

test("two people with the same name are told apart on the card", async () => {
  const t = await setup();
  await t.prepare("greet", { application_ids: ["OL-1", "OL-2", "OL-3"] });
  expect((await t.card()).preview).toMatchObject({ fields: [{ label: "People (3)", value: "Meera, Dev (ol-2@example.test), Dev (ol-3@example.test)" }, {}] });
});

test("another AI tool's key only prepares: everything waits in a chat of its own for the person", async () => {
  const t = await setup(), tool = { id: "STK-1", label: "Asha · Claude Code", change: undefined };
  // Even what the assistant's own answers may do at once.
  expect(await t.prepare("pin", { application_ids: ["OL-1"] }, tool)).toMatchObject({ status: "waiting_for_approval", summary: expect.stringContaining("dashboard's assistant") });
  await t.prepare("erase", { application_ids: ["OL-2"] }, tool);
  expect(await t.prepare("pin", { application_ids: ["OL-1"] }, tool)).toMatchObject({ summary: expect.stringContaining("already waiting") });
  expect(t.ran).toEqual([]);
  expect(await t.db.collection("staff_assistant_conversations").findOne({ _id: "SASC-tool-STK-1" })).toMatchObject({ accountId: admin.id, scope: "real", title: "From Asha · Claude Code" });
  expect(await t.changes.waitingFromTools(admin.id, "real")).toEqual([{ conversationId: "SASC-tool-STK-1", from: "Asha · Claude Code", count: 2 }]);
  expect(await t.changes.waitingFromTools(admin.id, "test")).toEqual([]);
  expect(await t.changes.waitingFromTools(other.id, "real")).toEqual([]);
  const [pin, erase] = await t.changes.cards({ conversationId: "SASC-tool-STK-1" });
  expect(pin).toMatchObject({ from: "Asha · Claude Code", effect: "approve", status: "proposed" });
  expect(erase).toMatchObject({ effect: "confirm", confirmPhrase: "erase me" });
  expect(await refusal(t.changes.approve(other, { actionId: pin!.id, version: pin!.version }))).toMatch(/NOT_FOUND/);
  // Nobody watches it, so a card lasts a day rather than half an hour.
  t.clock.now = new Date(t.clock.now.getTime() + 23 * 3_600_000);
  expect((await t.changes.approve(admin, { actionId: pin!.id, version: pin!.version })).action.status).toBe("executed");
  expect(t.ran).toHaveLength(1);
  expect(await t.audit()).toEqual([expect.objectContaining({ from: "Asha · Claude Code", asked: "approve", result: "done" })]);
  t.clock.now = new Date(t.clock.now.getTime() + 2 * 3_600_000);
  expect(await refusal(t.changes.approve(admin, { actionId: erase!.id, version: erase!.version, typedText: "erase me" }))).toMatch(/expired/);
});

test("another AI tool keeps to the switches and limits, and a read-only key prepares nothing", async () => {
  const t = await setup(), tool = { id: "STK-1", label: "Claude Code", change: undefined };
  const found = await t.changes.find(t.key(tool), { query: "pin" });
  expect(found.changes_off).toBeUndefined(); expect(found.actions[0]).toMatchObject({ action: "pin", confirmation: "needs approval on a card" });
  for (let i = 0; i < CHANGE_LIMITS.waitingPerTool; i++) await t.prepare("greet", { application_ids: ["OL-1"], text: `Hi ${i}` }, tool);
  expect(await refusal(t.prepare("greet", { application_ids: ["OL-2"] }, tool))).toMatch(/waiting already/);
  // The assistant's own questions are counted apart.
  expect(await t.prepare("greet")).toMatchObject({ status: "waiting_for_approval" });
  t.limits.changes = "off";
  expect(await refusal(t.prepare("greet", { application_ids: ["OL-3"] }, tool))).toMatch(/switched off/);
  t.limits.changes = "on";
  const readOnly = { ...tool, id: "STK-2", readOnly: true };
  expect(await refusal(t.prepare("greet", { application_ids: ["OL-1"] }, readOnly))).toMatch(/only look things up/);
  expect((await t.changes.find(t.key(readOnly), { query: "pin" })).changes_off).toBeTruthy();
  expect(await t.db.collection("staff_assistant_conversations").countDocuments({ _id: "SASC-tool-STK-2" })).toBe(0);
});

test("what the staff API's routes get can't approve anything", async () => {
  const t = await setup();
  await t.prepare("greet");
  const id = (await t.card()).id;
  for (const name of ["approve", "reject", "start", "staffAssistant.approve"]) expect(await refusal(t.prepare(name, { actionId: id }))).toStartWith("NOT_FOUND");
  expect(await refusal(t.changes.prepare(t.key(), { action: "greet", params: { application_ids: ["OL-1"] }, approved: true }))).toStartWith("INVALID_REQUEST");
  expect(await refusal(t.prepare("greet", { application_ids: ["OL-1"], approved: true }))).toStartWith("INVALID_REQUEST");
  expect(t.ran).toEqual([]);
});

test("a key made on the command line can look at the catalogue and change nothing", async () => {
  const t = await setup();
  expect(await refusal(t.prepare("pin", undefined, { change: undefined, readOnly: true }))).toMatch(/^FORBIDDEN: This key can only look things up/);
  expect(await t.changes.find(t.key({ change: undefined, readOnly: true }), { query: "greet people" })).toMatchObject({ changes_off: "This key can only look things up.", actions: [] });
  expect(t.ran).toEqual([]);
});

test("only the person who asked can approve, with the access they had, before it expires", async () => {
  const t = await setup();
  await t.prepare("greet");
  const { id } = await t.card();
  expect(await refusal(t.changes.approve(other, { actionId: id }))).toStartWith("NOT_FOUND");
  expect(await refusal(t.changes.reject(other, { actionId: id }))).toStartWith("NOT_FOUND");
  expect(await refusal(t.changes.approve({ ...admin, staffRole: "reviewer", permissions: ["applications.read", "applications.review"] }, { actionId: id }))).toMatch(/access changed/);
  expect(await refusal(t.changes.approve({ ...admin, sessionVersion: 4 }, { actionId: id }))).toMatch(/access changed/);
  t.clock.now = new Date(t.clock.now.getTime() + CHANGE_LIMITS.decideWithinMs + 1000);
  expect(await refusal(t.changes.approve(admin, await t.seen()))).toMatch(/expired/);
  expect((await t.card()).status).toBe("expired");
  expect(t.ran).toEqual([]);
});

test("a card whose facts changed is shown again and needs a new approval", async () => {
  const t = await setup();
  await t.prepare("greet");
  const { id } = await t.card();
  await t.db.collection("applications").updateOne({ _id: "OL-1" }, { $set: { status: "Shortlisted" } });
  const again = await t.changes.approve(admin, await t.seen());
  expect(again).toMatchObject({ finished: false, action: { status: "proposed", notice: expect.stringContaining("Something changed"), preview: { fields: [{}, { value: "Shortlisted" }] } } });
  expect(t.ran).toEqual([]);
  expect((await t.changes.approve(admin, await t.seen())).action.status).toBe("executed");
  // Only the version moved: nothing on the card is different, so nobody is asked twice.
  await t.prepare("greet", { application_ids: ["OL-2"] });
  await t.db.collection("applications").updateOne({ _id: "OL-2" }, { $set: { version: 9 } });
  expect((await t.changes.approve(admin, await t.seen())).action.status).toBe("executed");
});

test("a declined card never runs", async () => {
  const t = await setup();
  await t.prepare("greet");
  const { id } = await t.card();
  expect(await t.changes.reject(admin, { actionId: id })).toMatchObject({ finished: true, action: { status: "rejected" } });
  expect(await refusal(t.changes.approve(admin, await t.seen()))).toMatch(/declined/);
  expect(t.ran).toEqual([]);
});

test("a typed confirmation must match, whatever its capitals", async () => {
  const t = await setup();
  await t.prepare("erase");
  const { id, effect, confirmPhrase } = await t.card();
  expect([effect, confirmPhrase]).toEqual(["confirm", "erase me"]);
  for (const typedText of [undefined, "", "erase", "erase me now"]) expect(await refusal(t.changes.approve(admin, { ...await t.seen(), typedText }))).toBe("INVALID_REQUEST: Type erase me to confirm.");
  expect(t.ran).toEqual([]);
  expect((await t.changes.approve(admin, { ...await t.seen(), typedText: " Erase Me " })).action.status).toBe("executed");
});

test("a small change runs at once, at most ten for one question", async () => {
  const t = await setup();
  for (let n = 0; n < CHANGE_LIMITS.nowPerQuestion; n++) expect(await t.prepare("pin", { application_ids: ["OL-1"], text: `${n}` })).toMatchObject({ status: "done", summary: "Greeted 1." });
  expect(await refusal(t.prepare("pin", { application_ids: ["OL-1"], text: "more" }))).toMatch(/At most 10/);
  expect(await t.prepare("pin", { application_ids: ["OL-1"] }, {}, "TURN-2")).toMatchObject({ status: "done" });
  expect(t.ran).toHaveLength(11);
});

test("the same card is made once, and one question gets at most five", async () => {
  const t = await setup();
  await t.prepare("greet"); await t.prepare("greet");
  expect(await t.changes.cards({ turnId: "TURN-1" })).toHaveLength(1);
  for (let n = 1; n < CHANGE_LIMITS.cardsPerQuestion; n++) await t.prepare("greet", { application_ids: ["OL-1"], text: `${n}` });
  expect(await refusal(t.prepare("greet", { application_ids: ["OL-1"], text: "more" }))).toMatch(/At most 5 cards/);
});

test("the switch, the daily limit and the role are checked again on approval", async () => {
  const t = await setup({ settings: { dailyChanges: 1 } });
  await t.prepare("greet"); const first = await t.card();
  await t.prepare("greet", { application_ids: ["OL-2"] }); const second = await t.card();
  t.limits.changes = "off";
  expect(await refusal(t.changes.approve(admin, { actionId: first.id, version: first.version }))).toMatch(/switched off/);
  expect(await refusal(t.prepare("greet"))).toMatch(/switched off/);
  t.limits.changes = "test";
  expect(await refusal(t.changes.approve(admin, { actionId: first.id, version: first.version }))).toMatch(/test accounts only/);
  t.limits.changes = "on";
  expect((await t.changes.approve(admin, { actionId: first.id, version: first.version })).action.status).toBe("executed");
  expect(await refusal(t.changes.approve(admin, { actionId: second.id, version: second.version }))).toMatch(/today's limit of 1/);
  t.clock.now = new Date("2026-12-26T06:20:00Z"); t.limits.dailyChanges = 2;
  expect((await t.changes.approve(admin, { actionId: second.id, version: second.version })).action.status).toBe("executed");
  expect(t.ran).toHaveLength(2);
});

test("a role without the right gets nothing: not in the search, not prepared", async () => {
  const t = await setup(), mine = { accountId: reviewer.id };
  expect((await t.changes.find(t.key(mine), { query: "erase" })).actions).toEqual([]);
  expect(await refusal(t.prepare("erase", undefined, mine))).toStartWith("FORBIDDEN");
  expect((await t.changes.find(t.key(), { query: "erase" })).actions.map(row => row.action)).toContain("erase");
  t.accounts.delete(admin.id);
  expect(await refusal(t.prepare("greet"))).toStartWith("UNAUTHENTICATED");
});

test("Test mode changes test accounts only, and never shared settings", async () => {
  const t = await setup(), testing = { scope: "test" as const };
  expect(await refusal(t.prepare("greet", { application_ids: ["OL-1"] }, testing))).toStartWith("TEST_SCOPE");
  expect(await refusal(t.prepare("greet", { application_ids: ["OL-T", "OL-1"] }, testing))).toStartWith("TEST_SCOPE");
  expect(await refusal(t.prepare("everyone", {}, testing))).toStartWith("TEST_SCOPE");
  expect(await refusal(t.prepare("nobody", {}, testing))).toStartWith("TEST_SCOPE");
  expect(await refusal(t.prepare("greet", { application_ids: ["OL-T"] }))).toStartWith("TEST_SCOPE");
  await t.prepare("greet", { application_ids: ["OL-T"] }, testing);
  expect((await t.changes.approve(admin, await t.seen())).action.status).toBe("executed");
  expect(t.ran).toEqual([expect.objectContaining({ params: { ids: ["OL-T"], text: "", testMode: true } })]);
});

test("an unknown result is retried with the same key only where that is safe", async () => {
  let broken = true;
  const t = await setup({ run: async () => { if (broken) throw new Error("socket closed"); return { count: 1 }; } });
  await t.prepare("greet"); const safe = await t.card();
  expect(await refusal(t.changes.approve(admin, { actionId: safe.id, version: safe.version }))).toMatch(/won't be done twice/);
  // Not while the first run may still be going.
  t.clock.now = new Date(t.clock.now.getTime() + CHANGE_LIMITS.runLeaseMs + 1000);
  expect(await t.card()).toMatchObject({ status: "approved", canRetry: true });
  broken = false;
  expect((await t.changes.approve(admin, { actionId: safe.id, version: safe.version })).action).toMatchObject({ status: "executed" });
  expect(new Set(t.ran.map(row => row.key))).toEqual(new Set([safe.id]));
  broken = true;
  await t.prepare("greet_once"); const risky = await t.card();
  expect((await t.changes.approve(admin, { actionId: risky.id, version: risky.version })).action).toMatchObject({ status: "failed", canRetry: false, error: expect.stringContaining("Check the dashboard") });
  const before = t.ran.length;
  await t.changes.approve(admin, { actionId: risky.id, version: risky.version });
  expect(t.ran).toHaveLength(before);
});

test("a refusal by the portal is shown on the card and doesn't use up the daily limit", async () => {
  const t = await setup({ settings: { dailyChanges: 1 }, run: async () => { throw new DomainError("CONFLICT", "Meera already joined."); } });
  await t.prepare("greet");
  expect((await t.changes.approve(admin, await t.seen())).action).toMatchObject({ status: "failed", error: "Meera already joined." });
  expect(await t.audit()).toEqual([expect.objectContaining({ result: "refused" })]);
  await t.prepare("greet", { application_ids: ["OL-2"] });
  expect((await t.changes.approve(admin, await t.seen())).action.error).toBe("Meera already joined.");
});

test("deleting a chat stops its cards and removes the people from what ran", async () => {
  const t = await setup();
  await t.prepare("greet"); await t.changes.approve(admin, await t.seen());
  await t.prepare("greet", { application_ids: ["OL-2"] }); const waiting = await t.card();
  await t.db.collection("staff_assistant_conversations").deleteMany({ _id: "CHAT-1" });
  await t.changes.forget(admin.id, "CHAT-1");
  expect(await refusal(t.changes.approve(admin, { actionId: waiting.id }))).toStartWith("NOT_FOUND");
  expect(await refusal(t.prepare("pin"))).toMatch(/chat was deleted/);
  expect(t.ran).toHaveLength(1);
  const left = JSON.stringify(await t.db.collection("staff_assistant_actions").find({}).toArray());
  for (const word of ["Meera", "Dev", "OL-1", "OL-2", "example.test"]) expect(left).not.toContain(word);
});

test("the search finds an action by how staff say it, and says when it is done elsewhere", async () => {
  const t = await setup();
  const names = async (query: string) => (await t.changes.find(t.key(), { query })).actions.map(row => row.action);
  expect(await names("greet")).toEqual(["greet"]);
  expect((await names("say hello to people"))[0]).toBeDefined();
  expect((await t.changes.find(t.key(), { query: "reset password" })).only_in_dashboard[0]).toMatchObject({ why: "Passwords are only ever typed in the dashboard." });
  expect((await t.changes.find(t.key(), { query: "zzzz" })).all_actions).toEqual({ Applications: Object.keys(table) });
  for (const query of ["", "  ", "x".repeat(201), 5, null]) expect(await refusal(t.changes.find(t.key(), { query }))).toStartWith("INVALID_REQUEST");
});

test("a tab that still shows an older card can't approve the newer one", async () => {
  for (const action of ["greet", "erase"]) {
    const t = await setup(), typedText = "erase me";
    await t.prepare(action);
    const old = await t.seen();
    await t.db.collection("applications").updateOne({ _id: "OL-1" }, { $set: { status: "Rejected" } });
    expect((await t.changes.approve(admin, { ...old, typedText })).action.status).toBe("proposed");
    // The second tab never saw the updated card.
    for (const sent of [old, { actionId: old.actionId }, { ...old, version: "x" }, { ...old, version: { $ne: "" } }]) expect((await t.changes.approve(admin, { ...sent, typedText })).action).toMatchObject({ status: "proposed", notice: expect.stringContaining("Something changed") });
    expect(t.ran).toEqual([]);
    expect((await t.changes.approve(admin, { ...await t.seen(), typedText })).action.status).toBe("executed");
  }
});

test("a question that was stopped leaves no card and changes nothing", async () => {
  const t = await setup();
  for (const action of ["pin", "greet"]) expect(await refusal(t.changes.prepare(t.key(), { action, params: { application_ids: ["OL-1"] } }, async () => false))).toMatch(/stopped/);
  expect(t.ran).toEqual([]);
  expect(await t.changes.cards({ turnId: "TURN-1" })).toEqual([]);
});

test("a change that outlasted its time and then worked is shown as done", async () => {
  let release = () => {};
  const held = new Promise<void>(done => { release = done; }), t = await setup({ run: async (_method, params) => { await held; return { count: params.ids.length }; } });
  await t.prepare("greet_once");
  const seen = await t.seen(), first = t.changes.approve(admin, seen);
  while (!t.ran.length) await Bun.sleep(1);
  t.clock.now = new Date(t.clock.now.getTime() + CHANGE_LIMITS.runLeaseMs + 1000);
  expect((await t.changes.approve(admin, seen)).action.status).toBe("failed");
  release();
  expect((await first).action).toMatchObject({ status: "executed", error: null });
  expect((await t.card()).status).toBe("executed");
  expect(t.ran).toHaveLength(1);
});

test("trying a group again never reaches someone who wasn't on the card", async () => {
  for (const joins of [false, true]) {
    let broken = true;
    const t = await setup({ run: async () => { if (broken) throw new Error("lost"); return { count: 1 }; } });
    await t.prepare("batch", {});
    expect(await refusal(t.changes.approve(admin, await t.seen()))).toMatch(/Try again/);
    broken = false;
    if (joins) await t.db.collection("applications").updateOne({ _id: "OL-2" }, { $set: { status: "Shortlisted" } });
    expect((await t.changes.approve(admin, await t.seen())).action).toMatchObject(joins ? { status: "failed", error: expect.stringContaining("Other people") } : { status: "executed" });
    expect(t.ran).toHaveLength(joins ? 1 : 2);
  }
});
