import { createHash } from "node:crypto";
import type { Collection } from "mongodb";
import { DomainError } from "../../shared/errors";
import { id as makeId } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { authorizeStaff, isAdmin } from "../access/policy";
import { createApprovalStore, type ActionRecord, type ActionStatus } from "../assistant/approval-store";
import { dayKey, istDayStart, monthKey } from "../assistant/budget";
import { auditEvent } from "../audit/decision-audit";
import { MORE_LOOKUPS, type MoreLookup } from "./more-lookups";
import { invalid, isPlainObject, own, quoted } from "./param-check";
import type { StaffKey, StaffKeyScope } from "./staff-keys";
import { createTestWall } from "./test-wall";
import { isMediaId } from "../media/media.service";
import { checkFields, fieldsSchema, type CardFile, type ChangeLevel, type ChangeRule, type HandOver, type Plan, type PlanContext } from "./write-rules";
import { DASHBOARD_ONLY, STAFF_CHANGES, type DashboardOnly } from "./write-table";

/**
 * Changes the staff assistant prepares and a person approves (docs/staff-assistant.md).
 *
 *   find, prepare    reached through the staff API, with a key the assistant made for one answer, or
 *                    with a key an operator made for another AI tool that may prepare changes
 *   approve, reject  reached only over the person's own signed-in dashboard connection
 *
 * The staff API's routes are handed `find` and `prepare` and nothing else, so nothing an AI model or
 * a key can send approves a change. On approval the plan is made again from today's records. If the
 * card would now say something else, the card is updated and the person has to approve again.
 *
 * Another AI tool's cards wait in a chat of their own in the person's assistant, one per key. Nothing
 * it asks for runs at once, not even what the assistant's own answers may do: nobody is watching it.
 */

/** What a key made for one answer may prepare changes for. A key without it can only look things up. */
export type ChangeGrant = { conversationId: string; turnId: string; model: string; promptHash: string; keepUntil: Date };
export type SessionKey = StaffKey & { change?: ChangeGrant };

export type ChangeSettings = { mode: "off" | "test" | "on"; who: "admins" | "staff"; changes: "off" | "test" | "on"; dailyChanges: number; retentionDays?: number };
export const CHANGE_LIMITS = { nowPerQuestion: 10, cardsPerQuestion: 5, waitingPerTool: 10, decideToolWithinMs: 24 * 60 * 60_000, found: 6, decideWithinMs: 30 * 60_000, runLeaseMs: 2 * 60_000, retryWindowMs: 60 * 60_000 } as const;
const AGENT = { id: "olentra-staff-assistant", version: "2.0.0" } as const;
/** Refusals that mean "not now": the card stays approved, with Try again. */
const TEMPORARY = new Set(["SERVICE_UNAVAILABLE", "RATE_LIMITED"]);
const TIMED_OUT = "This couldn't be confirmed in time. Check the dashboard, and ask again if it isn't done.";
const CHANGED = "Something changed since this card was made. Check it again before you approve.";

export type StaffAction = ActionRecord & {
  scope: StaffKeyScope; level: ChangeLevel; staffRole: string; input: Record<string, unknown>; phrase: string | null; facts: string;
  /** Ids and addresses of everyone on the card, so erasing an applicant finds it (privacy/erase.ts). */
  people: string[]; notice?: string | null;
  /** The operator-made key of another AI tool that prepared it. */
  from?: { keyId: string; label: string };
};
export type PublicAction = {
  id: string; turnId: string; tool: string; title: string; effect: "approve" | "confirm"; status: ActionStatus; preview: unknown; confirmPhrase: string | null; approveLabel: string | null; /** The card asks the person for a file. */ file: { label: string; accept: string } | null;
  /** What the card says, as a fingerprint. Approve sends it back, so nobody approves a card they were not shown. */
  version: string;
  /** The other AI tool that prepared it; null when it was this assistant. */
  from: string | null;
  editable: []; decideBy: string; outcome: string | null; error: string | null; canRetry: boolean; notice: string | null; at: string;
};
export type FoundActions = {
  /** Why no action can be prepared, when none can. */
  changes_off?: string;
  /** For look_up_more. */
  lookups: { lookup: string; page: string; title: string; description: string; params: Record<string, unknown> }[];
  actions: { action: string; page: string; title: string; description: string; confirmation: "runs at once" | "needs approval on a card" | "needs approval with typed confirmation"; params: Record<string, unknown> }[];
  only_in_dashboard: { title: string; page: string; why: string }[];
  /** When nothing matched: every action name of this role, by page. */
  all_actions?: Record<string, string[]>;
};
export type Prepared = { status: "done" | "waiting_for_approval" | "failed"; title: string; summary: string };

const CONFIRMATION = { now: "runs at once", approve: "needs approval on a card", typed: "needs approval with typed confirmation" } as const;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const wordsOf = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) || []).filter(word => word.length > 1).map(word => word.length > 4 ? word.replace(/(ing|ed|es|s)$/, "") : word);
const COMMON = new Set(["an", "the", "to", "of", "for", "and", "or", "in", "on", "with", "all", "this", "that", "from", "their", "them", "is", "it", "me", "my", "please", "can", "you"]);
/** Same facts, same text, whatever order the keys were made in. Versions are left out: the card doesn't show them, and the latest one is used. */
const canonical = (value: unknown): string => JSON.stringify(value, (key, item) => key === "expectedVersion" ? undefined : isPlainObject(item) ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]])) : item);
const factsOf = (plan: Plan) => createHash("sha256").update(canonical({ params: plan.params, people: plan.people ?? [], title: plan.title, fields: plan.fields, note: plan.note ?? "", phrase: plan.phrase ?? "" })).digest("hex");

export function createStaffChanges({ account, execute, collection, settings, now = () => new Date(), logError = () => {}, table = STAFF_CHANGES, dashboardOnly = DASHBOARD_ONLY, moreLookups = MORE_LOOKUPS }: {
  account: (userId: string) => Promise<Principal | null>;
  execute: (method: string, params: Record<string, any>, actor: Principal | null, key?: string) => Promise<any>;
  collection: (name: string) => Collection<any>;
  settings: () => Promise<ChangeSettings>;
  now?: () => Date;
  logError?: (error: unknown, detail: Record<string, unknown>) => void;
  table?: Readonly<Record<string, ChangeRule>>;
  dashboardOnly?: readonly DashboardOnly[];
  moreLookups?: Readonly<Record<string, MoreLookup>>;
}) {
  const actions = collection("staff_assistant_actions"), usage = collection("staff_assistant_usage"), conversations = collection("staff_assistant_conversations");
  const applications = collection("applications"), store = createApprovalStore(actions), wall = createTestWall(collection);
  const rules = new Map(Object.entries(table));

  async function initialize() {
    await store.initialize();
    await Promise.all([actions.createIndex({ people: 1 }), actions.createIndex({ turnId: 1 })]);
  }

  // ---- Who may change what ----

  const allowed = (method: string, actor: Principal) => { try { authorizeStaff(method, {}, actor); return true; } catch { return false; } };

  async function changesOpen(actor: Principal, scope: StaffKeyScope): Promise<ChangeSettings> {
    const current = await settings();
    if (current.mode === "off" || current.changes === "off") throw new DomainError("FORBIDDEN", "Changes through the assistant are switched off. An admin can turn them on in Settings → Assistant.");
    if ((current.changes === "test" || current.mode === "test") && scope !== "test") throw new DomainError("FORBIDDEN", "The assistant can change test accounts only for now. Turn on Test mode, or make this change in the dashboard.");
    if (current.who === "admins" && !isAdmin(actor)) throw new DomainError("FORBIDDEN", "The assistant is available to admins only.");
    return current;
  }

  /** The staff member behind a key, read fresh. */
  async function signedIn(key: SessionKey): Promise<Principal> {
    const actor = await account(key.accountId);
    if (actor?.role !== "company" || !actor.staffRole) throw new DomainError("UNAUTHENTICATED", "This staff account is disabled or has no role.");
    if (key.scope !== "real" && !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Test mode is for admins only.");
    return actor;
  }
  const mayPrepare = (key: SessionKey) => Boolean(key.change) || !key.readOnly;
  const mustPrepare = (key: SessionKey) => { if (!mayPrepare(key)) throw new DomainError("FORBIDDEN", "This key can only look things up. Changes are made from the assistant in the dashboard, or in the dashboard itself."); };
  /** Where another tool's cards wait: a chat of its own, made again if the person deleted it. */
  async function toolGrant(key: SessionKey, retentionDays = 30): Promise<ChangeGrant> {
    const at = now(), conversationId = `SASC-tool-${key.id}`, keepUntil = new Date(at.getTime() + retentionDays * 86_400_000);
    await conversations.updateOne({ _id: conversationId }, { $set: { updatedAt: at, expiresAt: keepUntil, title: `From ${key.label}` }, $setOnInsert: { accountId: key.accountId, scope: key.scope, seq: 0, createdAt: at, tool: true } }, { upsert: true });
    return { conversationId, turnId: makeId("SAST"), model: "another AI tool", promptHash: "", keepUntil };
  }

  // ---- Finding an action ----

  async function find(key: SessionKey, request: unknown): Promise<FoundActions> {
    if (!isPlainObject(request) || Reflect.ownKeys(request).some(name => name !== "query")) throw invalid("Send { \"query\": \"what should be done\" }.");
    const query = own(request, "query");
    if (typeof query !== "string" || !query.trim() || query.length > 200) throw invalid("\"query\" must say what should be done, in at most 200 characters.");
    const actor = await signedIn(key);
    const off = mayPrepare(key) ? await changesOpen(actor, key.scope).then(() => null, error => { if (error instanceof DomainError) return error.message; throw error; }) : "This key can only look things up.";
    const mine = off ? [] : [...rules].filter(([, rule]) => allowed(rule.methods[0], actor) && (key.scope === "real" || rule.test !== "refuse"));
    const wanted = [...new Set(wordsOf(query))].filter(word => !COMMON.has(word));
    const score = (strong: string, weak: string) => {
      const heavy = new Set(wordsOf(strong)), light = new Set(wordsOf(weak));
      return wanted.reduce((sum, word) => sum + (heavy.has(word) ? 3 : light.has(word) ? 1 : 0), 0);
    };
    const best = <T>(items: { item: T; points: number }[], most: number) => {
      const top = Math.max(0, ...items.map(row => row.points));
      return items.filter(row => row.points > 0 && row.points * 3 >= top).sort((a, b) => b.points - a.points).slice(0, most).map(row => row.item);
    };
    const exact = mine.find(([name]) => name === query.trim());
    const found = exact ? [exact] : best(mine.map(entry => ({ item: entry, points: score(`${entry[0].replaceAll("_", " ")} ${entry[1].title} ${entry[1].words ?? ""}`, `${entry[1].page} ${entry[1].description}`) })), CHANGE_LIMITS.found);
    const lookups = Object.entries(moreLookups).filter(([, entry]) => allowed(entry.method, actor) && (key.scope === "real" || entry.test.kind !== "refuse"));
    const seen = lookups.filter(([name]) => name === query.trim());
    const wantedLookups = seen.length ? seen : exact ? [] : best(lookups.map(entry => ({ item: entry, points: score(`${entry[0].replaceAll("_", " ")} ${entry[1].title} ${entry[1].words ?? ""}`, `${entry[1].page} ${entry[1].description}`) })), 4);
    const elsewhere = exact ? [] : best(dashboardOnly.map(entry => ({ item: entry, points: score(`${entry.title} ${entry.words}`, entry.page) })), 2);
    const byPage: Record<string, string[]> = {};
    if (!found.length && !wantedLookups.length) for (const [name, rule] of mine) (byPage[rule.page] ??= []).push(name);
    return {
      ...(off ? { changes_off: off } : {}),
      lookups: wantedLookups.map(([name, entry]) => ({ lookup: name, page: entry.page, title: entry.title, description: entry.description, params: fieldsSchema(entry.params ?? {}, entry.required) })),
      actions: found.map(([name, rule]) => ({ action: name, page: rule.page, title: rule.title, description: rule.description, confirmation: CONFIRMATION[!key.change && rule.level === "now" ? "approve" : rule.level], params: fieldsSchema(rule.params, rule.required) })),
      only_in_dashboard: elsewhere.map(({ title, page, why }) => ({ title, page, why })),
      ...(Object.keys(byPage).length ? { all_actions: byPage } : {}),
    };
  }

  // ---- Planning ----

  async function keepToScope(rule: ChangeRule, plan: Plan, scope: StaffKeyScope) {
    const people = [...new Set((plan.people ?? []).map(person => person.id))];
    if (scope === "real") {
      // Test accounts are changed in Test mode, so a real change never names one.
      if (people.length && await applications.findOne({ _id: { $in: people }, test: true }, { projection: { _id: 1 } })) throw new DomainError("TEST_SCOPE", "Test accounts are changed in Test mode.");
      return;
    }
    const outside = () => new DomainError("TEST_SCOPE", "In Test mode only test accounts and their records can be changed.");
    if (rule.test === "own") return;
    if (rule.test === "scoped") { if (plan.params.testMode !== true) throw outside(); }
    else if (rule.test !== "people") throw new DomainError("TEST_SCOPE", `"${rule.title}" affects more than test accounts, so it isn't available in Test mode.`);
    else if (!people.length && !plan.records?.length) throw outside();
    if (people.length && !await wall.allTestPeople(people)) throw outside();
    for (const record of plan.records ?? []) if (!await wall.isTestRecord(record.kind, record.id)) throw outside();
  }

  async function makePlan(name: string, input: Record<string, any>, actor: Principal, scope: StaffKeyScope): Promise<{ rule: ChangeRule; plan: Plan }> {
    const rule = rules.get(name);
    if (!rule) throw new DomainError("NOT_FOUND", `There is no action ${quoted(name)}. Search for one with find_portal_actions.`);
    // Before anything is read: a role that can't do it learns nothing from trying.
    authorizeStaff(rule.methods[0], {}, actor);
    if (scope !== "real" && rule.test === "refuse") throw new DomainError("TEST_SCOPE", `"${rule.title}" affects more than test accounts, so it isn't available in Test mode.`);
    const ctx: PlanContext = {
      actor, scope, now: now(), collection,
      read: (method, params = {}) => {
        authorizeStaff(method, params, actor);
        return execute(method, scope === "test" ? { ...params, testMode: true } : params, actor, "");
      },
    };
    const plan = await rule.plan(input, ctx);
    // Some rights depend on the values, such as who may make a final decision.
    authorizeStaff(rule.methods[0], plan.params, actor);
    await keepToScope(rule, plan, scope);
    if (rule.level === "typed" && !plan.phrase) throw new Error(`${name} needs a phrase to type`);
    return { rule, plan };
  }

  // ---- Limits ----

  const dayRow = (accountId: string, at: Date) => `changes:${dayKey(at)}:${accountId}`;
  async function countChange(actor: Principal, at: Date, limit: number) {
    const counted = await usage.findOneAndUpdate({ _id: dayRow(actor.id, at) }, { $inc: { changes: 1 }, $setOnInsert: { accountId: actor.id, expiresAt: new Date(istDayStart(at).getTime() + 2 * 86_400_000) } }, { upsert: true, returnDocument: "after" });
    if (Number(counted?.changes || 0) <= limit) return;
    await uncount(actor, at);
    throw new DomainError("CONFLICT", `You've reached today's limit of ${limit} changes through the assistant. Make this one in the dashboard, or ask an admin to raise the limit.`);
  }
  const uncount = (actor: Principal, at: Date) => usage.updateOne({ _id: dayRow(actor.id, at) }, { $inc: { changes: -1 } });

  // ---- The record ----

  const canRunAgain = (action: ActionRecord, at: Date) => rules.get(action.tool)?.repeat === "key" && !!action.decidedAt && at.getTime() - +new Date(action.decidedAt) < CHANGE_LIMITS.retryWindowMs && (!action.runUntil || new Date(action.runUntil) <= at);
  function publicAction(action: StaffAction): PublicAction {
    return {
      id: action._id, turnId: action.turnId, tool: action.tool, title: action.title, effect: action.effect, status: action.status, preview: action.preview, confirmPhrase: action.phrase, approveLabel: rules.get(action.tool)?.approveLabel ?? null, file: rules.get(action.tool)?.file ?? null, version: action.facts, from: action.from?.label ?? null, editable: [],
      decideBy: new Date(action.decideBy).toISOString(), outcome: action.outcome ?? null, error: action.error ?? null, notice: action.status === "proposed" ? action.notice ?? null : null,
      canRetry: action.status === "approved" && canRunAgain(action, now()), at: new Date(action.proposedAt).toISOString(),
    };
  }
  const cardFields = (plan: Plan) => ({
    params: plan.params, context: plan.detail ?? {}, title: plan.title, preview: { title: plan.title, fields: plan.fields, ...(plan.note ? { note: plan.note } : {}) }, phrase: plan.phrase ?? null, facts: factsOf(plan),
    people: [...new Set([...(plan.people ?? []).map(person => person.id), ...(canonical([plan.params, plan.fields]).match(EMAIL) || []).map(email => email.toLowerCase())])].slice(0, 5000),
  });
  const mine = (actor: Principal) => ({ accountId: actor.id, staff: true as const });
  const chatExists = async (conversationId: string) => Boolean(await conversations.findOne({ _id: conversationId }, { projection: { _id: 1 } }));

  /** One line in Staff & Roles → Activity. The command writes its own line too; this one says it came through the assistant. No names: they would outlive an erased applicant. */
  async function record(actor: Principal, action: StaffAction, result: "done" | "refused" | "unconfirmed" | "declined") {
    const rule = rules.get(action.tool), ids = action.people.filter(entry => !entry.includes("@"));
    await auditEvent(collection("staff_audit"), actor, "staffAssistant.change", ids.length === 1 ? ids[0]! : action.tool, { change: rule?.title ?? action.tool, result, asked: action.level, people: ids.length, ...(action.from ? { from: action.from.label } : {}), ...(action.scope === "test" ? { test: true } : {}) }, now())
      .catch(error => logError(error, { actionId: action._id }));
  }

  // ---- Preparing ----

  /** `stillValid`: the key may have been taken back (Stop, sign-out) while the plan was made. Then nothing is left behind and nothing runs. */
  async function prepare(key: SessionKey, request: unknown, stillValid: () => Promise<boolean> = async () => true): Promise<Prepared> {
    mustPrepare(key);
    if (!isPlainObject(request) || Reflect.ownKeys(request).some(name => name !== "action" && name !== "params")) throw invalid("Send { \"action\": \"…\", \"params\": { … } }.");
    const name = own(request, "action");
    if (typeof name !== "string") throw invalid("Name the action in \"action\". Search for one with find_portal_actions.");
    const actor = await signedIn(key), limits = await changesOpen(actor, key.scope);
    const listed = rules.get(name), input = listed ? checkFields(name, listed.params, listed.required, own(request, "params")) : {};
    const { rule, plan } = await makePlan(name, input, actor, key.scope);
    const tool = !key.change, grant = key.change ?? await toolGrant(key, limits.retentionDays), level: ChangeLevel = tool && rule.level === "now" ? "approve" : rule.level;
    const at = now(), earlier = await actions.find(tool ? { conversationId: grant.conversationId, status: "proposed", decideBy: { $gt: at } } : { turnId: grant.turnId }).toArray() as StaffAction[];
    const fields = cardFields(plan);
    // The model sometimes asks for the same thing twice.
    const same = (await actions.find({ conversationId: grant.conversationId, tool: name, facts: fields.facts, status: "proposed" }).toArray() as StaffAction[]).find(row => new Date(row.decideBy) > at);
    if (same) return { status: "waiting_for_approval", title: same.title, summary: "This card is already waiting for the person to press Approve in the dashboard's assistant." };
    if (tool && earlier.length >= CHANGE_LIMITS.waitingPerTool) throw new DomainError("CONFLICT", `${earlier.length} cards from this key are waiting already. Let the person decide on them in the dashboard's assistant first.`);
    const atOnce = level === "now", most = atOnce ? CHANGE_LIMITS.nowPerQuestion : CHANGE_LIMITS.cardsPerQuestion;
    if (!tool && earlier.filter(row => (row.level === "now") === atOnce).length >= most) throw new DomainError("CONFLICT", atOnce ? `At most ${most} changes run for one question. Tell the person what is done and what is left.` : `At most ${most} cards are made for one question. Let the person decide on these first. One card can cover many people.`);
    const action: StaffAction = {
      _id: makeId("SCHG"), conversationId: grant.conversationId, turnId: grant.turnId, accountId: actor.id, applicationId: null, sessionVersion: Number(actor.sessionVersion || 0), staffRole: actor.staffRole!, test: key.scope === "test", scope: key.scope, stage: "staff",
      agent: { ...AGENT }, model: grant.model, promptHash: grant.promptHash, policyVersion: AGENT.version, ruleId: name, effect: level === "typed" ? "confirm" : "approve", level, tool: name, toolVersion: AGENT.version, method: rule.methods[0],
      input, ...fields, status: "proposed", edited: false, confirmed: false, attempts: 0, proposedAt: at, decideBy: new Date(at.getTime() + (tool ? CHANGE_LIMITS.decideToolWithinMs : CHANGE_LIMITS.decideWithinMs)), keepUntil: grant.keepUntil, month: monthKey(at), ...(tool ? { from: { keyId: key.id, label: key.label } } : {}),
    };
    await store.propose(action);
    // The chat was deleted meanwhile: nothing is left behind, and nothing runs.
    if (!await chatExists(grant.conversationId)) { await actions.deleteMany({ _id: action._id }); throw new DomainError("CONFLICT", "This chat was deleted."); }
    if (!await stillValid()) { await actions.deleteMany({ _id: action._id, status: "proposed" }); throw new DomainError("UNAUTHENTICATED", "This question was stopped, so nothing was changed."); }
    if (!atOnce) return { status: "waiting_for_approval", title: action.title, summary: `Nothing has changed yet. A card in ${tool ? "the dashboard's assistant" : "the chat"} shows the details, and it happens only when the person presses Approve${level === "typed" ? " and types the confirmation" : ""}.` };
    const done = await start(actor, action, plan, limits.dailyChanges).catch(async error => { await actions.updateOne({ _id: action._id, status: "proposed" }, { $set: { status: "failed", error: error instanceof DomainError ? error.message : "This couldn't be done.", executedAt: now() } }); throw error; });
    return done.status === "executed" ? { status: "done", title: done.title, summary: done.outcome ?? "Done." } : { status: "failed", title: done.title, summary: done.error ?? "We couldn't confirm this went through. The person can check it in the dashboard." };
  }

  // ---- Running ----

  /** Goes around the record: the file the person picked, and what only they get back. Neither is saved. */
  type Side = { file?: CardFile; handOver?: HandOver };

  /** proposed → approved → run, once. */
  async function start(actor: Principal, action: StaffAction, plan: Plan, dailyChanges: number, side: Side = {}): Promise<StaffAction> {
    const at = now();
    await countChange(actor, at, dailyChanges);
    const fields = cardFields(plan);
    const approved = await store.approve(action._id, mine(actor), { params: plan.params, preview: fields.preview, edited: false, confirmed: action.effect === "confirm", at, runUntil: new Date(at.getTime() + CHANGE_LIMITS.runLeaseMs) }, { facts: fields.facts }) as StaffAction | null;
    if (!approved) {
      await uncount(actor, at);
      // Another tab or a double click got there first.
      const current = await store.get(action._id, mine(actor)) as StaffAction | null;
      if (current && ["approved", "executed", "failed"].includes(current.status)) return current;
      throw new DomainError("CONFLICT", "This card can't be approved any more. Ask the assistant again.");
    }
    await actions.updateOne({ _id: action._id }, { $set: { context: fields.context } });
    return run(actor, { ...approved, context: fields.context }, false, side);
  }

  async function run(actor: Principal, action: StaffAction, again = false, side: Side = {}): Promise<StaffAction> {
    const rule = rules.get(action.tool)!, plan = { params: action.params, detail: action.context }, id = action._id;
    // The record itself can be gone afterwards: erasing an applicant also erases this card.
    const latest = async (change: Partial<StaffAction>) => (await store.get(id, mine(actor)) as StaffAction | null) ?? { ...action, ...change };
    try {
      const result = rule.run
        ? await rule.run(plan, { actor, key: id, again, ...(side.file ? { file: side.file } : {}), execute: (method, params, key) => execute(method, params, actor, key) })
        : await execute(rule.methods[0], action.params, actor, id);
      const outcome = rule.outcome(result, plan);
      if (rule.handOver) side.handOver = rule.handOver(result, plan);
      await store.markExecuted(id, outcome, now());
      // It took longer than the lease and was given up on, but it did work.
      await actions.updateOne({ _id: id, status: "failed", error: TIMED_OUT }, { $set: { status: "executed", outcome, executedAt: now(), error: null } });
      await record(actor, action, "done");
      return latest({ status: "executed", outcome });
    } catch (error) {
      if (!(error instanceof DomainError)) {
        logError(error, { actionId: id, action: action.tool });
        await record(actor, action, "unconfirmed");
        if (rule.repeat === "key") { await store.noteAttempt(id, "We couldn't confirm this went through."); throw new DomainError("SERVICE_UNAVAILABLE", "We couldn't confirm this went through. Try again: it won't be done twice."); }
        const message = "We couldn't confirm this went through. Check the dashboard before asking again.";
        await store.markFailed(id, message, now());
        return latest({ status: "failed", error: message });
      }
      if (TEMPORARY.has(error.code) && rule.repeat === "key") { await store.noteAttempt(id, error.message); throw error; }
      await store.markFailed(id, error.message, now());
      await uncount(actor, now());
      await record(actor, action, "refused");
      return latest({ status: "failed", error: error.message });
    }
  }

  // ---- Deciding: only from the person's own dashboard connection ----

  const gone = () => new DomainError("NOT_FOUND", "That change isn't available any more.");
  const actionId = (params: Record<string, any>) => typeof params.actionId === "string" ? params.actionId.slice(0, 80) : "";

  /** The person approves a card. `finished` is true when this call ran it, so the chat gets one note. */
  async function approve(actor: Principal, params: Record<string, any>): Promise<{ action: PublicAction; record: StaffAction; finished: boolean; handOver?: HandOver }> {
    const at = now(), action = await store.get(actionId(params), mine(actor)) as StaffAction | null;
    if (!action || !await chatExists(action.conversationId)) throw gone();
    const answer = (row: StaffAction, finished = false) => ({ action: publicAction(row), record: row, finished });
    if (action.status === "executed" || action.status === "failed") return answer(action);
    if (Number(action.sessionVersion) !== Number(actor.sessionVersion || 0) || action.staffRole !== actor.staffRole) throw new DomainError("FORBIDDEN", "Your access changed after this card was made. Ask the assistant again.");
    if (action.scope === "test" && !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Test mode is for admins only.");
    const limits = await changesOpen(actor, action.scope);
    if (action.status === "rejected") throw new DomainError("CONFLICT", "You declined this change.");
    if (action.status === "expired" || (action.status === "proposed" && new Date(action.decideBy) <= at)) {
      await store.expire(at);
      throw new DomainError("CONFLICT", "This card has expired. Ask the assistant again, so it uses the latest records.");
    }
    if (action.status === "approved") {
      // Approved earlier, and its result is unknown.
      if (!canRunAgain(action, at)) {
        const stuck = !action.runUntil || new Date(action.runUntil) <= at;
        if (stuck) await store.markFailed(action._id, TIMED_OUT, at);
        return answer(await store.get(action._id, mine(actor)) as StaffAction ?? action);
      }
      if (!await store.claimRun(action._id, at, new Date(at.getTime() + CHANGE_LIMITS.runLeaseMs))) return answer(action);
      // The command picks its people itself, so another try could reach someone who wasn't on the card.
      if (rules.get(action.tool)!.group) {
        const today = await makePlan(action.tool, action.input, actor, action.scope).then(made => made.plan, error => { if (error instanceof DomainError) return null; throw error; });
        if (today?.people?.some(person => !action.people.includes(person.id))) {
          await store.markFailed(action._id, "Other people belong to this group now, so it wasn't tried again. Check the dashboard for what was done, and ask again for the rest.", at);
          return answer(await store.get(action._id, mine(actor)) as StaffAction ?? action);
        }
      }
      const side: Side = {}, done = await run(actor, action, true, side);
      return { ...answer(done, true), ...(done.status === "executed" && side.handOver ? { handOver: side.handOver } : {}) };
    }
    // Another tab may still show the card as it was before it was updated.
    if (params.version !== action.facts) {
      await actions.updateOne({ _id: action._id, status: "proposed" }, { $set: { notice: CHANGED } });
      return answer(await store.get(action._id, mine(actor)) as StaffAction ?? action);
    }
    const { plan } = await makePlan(action.tool, action.input, actor, action.scope);
    const fields = cardFields(plan);
    if (fields.facts !== action.facts) {
      await actions.updateOne({ _id: action._id, status: "proposed", facts: action.facts }, { $set: { ...fields, notice: CHANGED, decideBy: new Date(at.getTime() + CHANGE_LIMITS.decideWithinMs) } });
      return answer(await store.get(action._id, mine(actor)) as StaffAction ?? action);
    }
    if (action.level === "typed" && String(params.typedText ?? "").trim().toLowerCase() !== action.phrase!.toLowerCase()) throw new DomainError("INVALID_REQUEST", `Type ${action.phrase} to confirm.`);
    const side: Side = {};
    const wanted = rules.get(action.tool)!.file;
    if (wanted) {
      const file = params.file, image = wanted.kind === "image", part = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
      if (!isPlainObject(file) || !(image ? isMediaId(file.id) : part(file.id) && part(file.accessToken))) throw new DomainError("INVALID_REQUEST", "Choose the file on the card first.");
      side.file = { id: file.id as string, ...(image ? {} : { accessToken: file.accessToken as string }) };
    }
    const done = await start(actor, action, plan, limits.dailyChanges, side);
    return { ...answer(done, done.status !== "approved"), ...(done.status === "executed" && side.handOver ? { handOver: side.handOver } : {}) };
  }

  async function reject(actor: Principal, params: Record<string, any>): Promise<{ action: PublicAction; record: StaffAction; finished: boolean }> {
    const action = await store.reject(actionId(params), mine(actor), now()) as StaffAction | null;
    if (action) { await record(actor, action, "declined"); return { action: publicAction(action), record: action, finished: true }; }
    const current = await store.get(actionId(params), mine(actor)) as StaffAction | null;
    if (!current) throw gone();
    return { action: publicAction(current), record: current, finished: false };
  }

  return {
    initialize, find, prepare, approve, reject,
    /** Cards of one answer, or of a whole chat, oldest first. */
    async cards(where: { turnId: string } | { conversationId: string }): Promise<PublicAction[]> {
      await store.expire(now());
      return (await actions.find(where).toArray() as StaffAction[]).sort((a, b) => +new Date(a.proposedAt) - +new Date(b.proposedAt)).map(publicAction);
    },
    /** Cards of other AI tools that wait for this person, one line per tool. */
    async waitingFromTools(accountId: string, scope: StaffKeyScope): Promise<{ conversationId: string; from: string; count: number }[]> {
      const rows = await actions.find({ accountId, scope, status: "proposed", from: { $exists: true }, decideBy: { $gt: now() } }, { projection: { conversationId: 1, from: 1 } }).limit(500).toArray() as StaffAction[], by = new Map<string, { conversationId: string; from: string; count: number }>();
      for (const row of rows) { const line = by.get(row.conversationId) ?? { conversationId: row.conversationId, from: row.from!.label, count: 0 }; line.count++; by.set(row.conversationId, line); }
      return [...by.values()];
    },
    /** The person deleted their chats: cards that never ran go, and what ran keeps no details. */
    async forget(accountId: string, conversationId?: string) { await store.dropUnexecuted(accountId, conversationId); await store.redactRetained(accountId, conversationId); await actions.updateMany({ accountId, ...(conversationId ? { conversationId } : {}) }, { $set: { input: {}, people: [], phrase: null, outcome: null, error: null, title: "Change through the assistant" } }); },
    /** This month's figures for Settings → Assistant. */
    async stats() {
      const rows = await actions.find({ month: monthKey(now()) }).limit(5000).toArray() as StaffAction[], count = (status: ActionStatus) => rows.filter(row => row.status === status).length;
      return { prepared: rows.length, done: count("executed"), declined: count("rejected"), refused: count("failed"), waiting: rows.filter(row => row.status === "proposed" && new Date(row.decideBy) > now()).length };
    },
  };
}
export type StaffChanges = ReturnType<typeof createStaffChanges>;
/** The part the staff API's routes get. */
export type ChangePreparer = Pick<StaffChanges, "find" | "prepare">;
