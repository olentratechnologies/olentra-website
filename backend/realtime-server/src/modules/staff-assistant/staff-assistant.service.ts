import { randomUUID } from "node:crypto";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { can, isAdmin } from "../access/policy";
import { auditEvent } from "../audit/decision-audit";
import { costMicros, dayKey, dollars, istDayStart, monthKey, PRICES } from "../assistant/budget";
import { addUsage, emptyUsage, ModelError, type ModelAdapter, type NeutralMessage, type ToolCall, type ToolResult, type ToolSpec } from "../assistant/model-adapter";
import type { ChangeGrant, PublicAction, StaffChanges } from "../staff-access/changes";
import { applicationIdsIn } from "../staff-access/redact";
import type { StaffKeyScope } from "../staff-access/staff-keys";
import { McpError, type AdminMcp, type McpTool } from "./mcp-client";
import { CHANGE_INSTRUCTIONS, CHANGE_INSTRUCTIONS_HASH, CHANGE_TOOLS, followUpsFor, INSTRUCTIONS, INSTRUCTIONS_HASH, POLICY_VERSION, STAFF_AGENT, suggestionsFor, TOOLS } from "./prompt";
import type { SessionKeys } from "./session-keys";

/**
 * The Olentra Assistant for staff, in the internship dashboard (docs/staff-assistant.md).
 *
 * - It reaches the portal only through the admin MCP server's tools. It has no other way to read
 *   anything.
 * - It can prepare a change when an admin has switched changes on (their own setting, Off at first).
 *   All but small staff-only edits wait on a card until the person presses Approve, which goes over
 *   their own signed-in connection (`staffAssistant.approve`) and never through the MCP server
 *   (modules/staff-access/changes.ts).
 * - Every lookup runs as the signed-in staff member, with a key made for that one answer.
 * - In the dashboard's Test mode, and while the setting is "Test mode only", it sees test accounts only.
 * - Its chats, limits, budget and switch are apart from the candidate and intern assistant's. It is
 *   Off until an admin turns it on.
 */
export type StaffAssistantSettings = {
  mode: "off" | "test" | "on";
  /** Who can use it when it is on: admins, or every staff member (each with their own role). */
  who: "admins" | "staff";
  model: string;
  effort: "low" | "medium" | "high";
  monthlyBudgetUsd: number;
  personMonthlyUsd: number;
  dailyLimit: number;
  retentionDays: number;
  /** Apart from `mode`: whether it may prepare changes, and on whom. */
  changes: "off" | "test" | "on";
  /** Changes one person may make through it in a day. */
  dailyChanges: number;
  revision: number;
};
export const DEFAULT_STAFF_SETTINGS: StaffAssistantSettings = { mode: "off", who: "admins", model: "claude-haiku-5-5", effort: "low", monthlyBudgetUsd: 20, personMonthlyUsd: 5, dailyLimit: 60, retentionDays: 30, changes: "off", dailyChanges: 100, revision: 0 };
type PushEvent = (event: string, data: Record<string, unknown>) => void;
type Call = { tool: string; ok: boolean; ms: number; error?: string };
type Base = { conversationId: string; accountId: string; turnId: string; expiresAt: Date };

const METHODS = new Set(["status", "open", "send", "cancel", "history", "forget", "feedback", "list", "delete", "approve", "reject"].map(name => `staffAssistant.${name}`));
const ADMIN_METHODS = new Set(["staffAssistantSettings.save", "staffAssistant.stats"]);
const REASONS = ["wrong", "not_mine", "not_done", "too_long", "other"];
const MAX_TEXT = 2000, MAX_OUTPUT_TOKENS = 2000, TITLE_CHARS = 60;
/** Model calls and lookups for one question. */
const MAX_STEPS = 6, MAX_LOOKUPS = 12;
/** A change takes finding the person, finding the action and preparing it, on top of an answer. */
const CHANGE_STEPS = 9, CHANGE_LOOKUPS = 20;
/** Earlier questions sent along, and how much of each earlier lookup. */
const HISTORY_TURNS = 6, REPLAY_CHARS = 6_000;
/** The MCP server stops at 48 KB; this only guards against something else answering. */
const MAX_TOOL_CHARS = 60_000;
/** One answer may take this long in all; the lock that keeps a person to one answer at a time outlives it. */
const TURN_MS = 110_000, LOCK_MS = 2 * 60_000;
/** Lookups at once: the staff API takes 6 requests at a time from one key, and one lookup can make several. */
const PARALLEL = 2;
const TOOLS_FRESH_MS = 60_000;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

const str = (value: unknown, max = 200) => typeof value === "string" ? value.trim().slice(0, max) : "";
const newId = (prefix: string) => `${prefix}-${randomUUID()}`;
async function pooled<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const at = next++; out[at] = await run(items[at]!); } }));
  return out;
}
const escapeTags = (text: string) => text.replace(/</g, "\\u003c");
const wrap = (text: string, max: number) => { const safe = escapeTags(text); return `<tool_data>${safe.length > max ? `${safe.slice(0, max)}… [cut: look it up again for the rest]` : safe}</tool_data>`; };
/**
 * An earlier question's own turns, minus the thinking. A model ties its thinking to the exact messages
 * before it, and earlier lookups are shortened here, so sending it back would be refused.
 */
const withoutThinking = (raw: unknown) => {
  if (!Array.isArray(raw)) return raw;
  const kept = raw.filter(block => block?.type !== "thinking" && block?.type !== "redacted_thinking");
  return kept.length ? kept : undefined;
};
const titleOf = (text: string) => { const clean = text.replace(/\s+/g, " ").trim(); return clean.length > TITLE_CHARS ? `${clean.slice(0, TITLE_CHARS - 1).trimEnd()}…` : clean; };
/** Whom a message is about, so erasing an applicant can find the chats that hold their data (privacy/erase.ts). */
const peopleIn = (text: string) => [...new Set([...applicationIdsIn(text), ...(text.match(EMAIL) || []).map(email => email.toLowerCase())])].slice(0, 2000);

export function normalizeStaffSettings(row: any): StaffAssistantSettings {
  const base = DEFAULT_STAFF_SETTINGS;
  const n = (value: unknown, min: number, max: number, fallback: number) => value !== null && value !== "" && Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Math.round(Number(value) * 100) / 100)) : fallback;
  return {
    mode: ["off", "test", "on"].includes(row?.mode) ? row.mode : base.mode,
    who: row?.who === "staff" ? "staff" : "admins",
    model: typeof row?.model === "string" && Object.hasOwn(PRICES, row.model) ? row.model : base.model,
    effort: ["low", "medium", "high"].includes(row?.effort) ? row.effort : base.effort,
    monthlyBudgetUsd: n(row?.monthlyBudgetUsd, 1, 1000, base.monthlyBudgetUsd),
    personMonthlyUsd: n(row?.personMonthlyUsd, 0.1, 100, base.personMonthlyUsd),
    dailyLimit: Math.round(n(row?.dailyLimit, 1, 500, base.dailyLimit)),
    retentionDays: Math.round(n(row?.retentionDays, 1, 365, base.retentionDays)),
    changes: ["off", "test", "on"].includes(row?.changes) ? row.changes : base.changes,
    dailyChanges: Math.round(n(row?.dailyChanges, 1, 1000, base.dailyChanges)),
    revision: Math.max(0, Math.floor(Number(row?.revision) || 0)),
  };
}

export function createStaffAssistant({ collection, model, mcp, keys, changes = null, now = () => new Date(), logError = () => {} }: {
  collection: (name: string) => any;
  /** Null when no API key is set. */
  model: ModelAdapter | null;
  /** Null when this server has no staff API, which the MCP server reads from. */
  mcp: AdminMcp | null;
  keys: SessionKeys;
  /** Preparing and approving changes. Null leaves the assistant read-only. */
  changes?: StaffChanges | null;
  now?: () => Date;
  logError?: (error: unknown, detail: Record<string, unknown>) => void;
}) {
  const conversations = collection("staff_assistant_conversations"), messages = collection("staff_assistant_messages"), turns = collection("staff_assistant_turns");
  const usage = collection("staff_assistant_usage"), locks = collection("staff_assistant_locks"), feedbackRows = collection("staff_assistant_feedback");
  const settingsRows = collection("settings"), audit = collection("staff_audit");
  const running = new Map<string, { controller: AbortController; accountId: string; conversationId: string }>();
  let toolList: { at: number; tools: ToolSpec[]; changeTools: ToolSpec[] } | null = null;

  async function initialize() {
    const expiring = [conversations, messages, turns, usage, feedbackRows].map(rows => rows.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }));
    await Promise.all([
      ...expiring,
      conversations.createIndex({ accountId: 1, scope: 1, updatedAt: -1 }),
      messages.createIndex({ conversationId: 1, seq: 1 }),
      messages.createIndex({ accountId: 1 }),
      messages.createIndex({ people: 1 }),
      turns.createIndex({ conversationId: 1, createdAt: -1 }),
      turns.createIndex({ month: 1, createdAt: -1 }),
      feedbackRows.createIndex({ conversationId: 1 }),
      feedbackRows.createIndex({ month: 1, updatedAt: -1 }),
    ]);
  }

  const readSettings = async () => normalizeStaffSettings(await settingsRows.findOne({ _id: "staffAssistant" }));
  const spent = async (id: string) => Number((await usage.findOne({ _id: id }))?.costMicros || 0);
  const personMonth = (accountId: string, at: Date) => `${monthKey(at)}:${accountId}`;
  const dayCounter = (accountId: string, at: Date) => `day:${dayKey(at)}:${accountId}`;
  const usedToday = async (accountId: string) => Number((await usage.findOne({ _id: dayCounter(accountId, now()) }))?.questions || 0);
  const exists = async (conversationId: string) => Boolean(await conversations.findOne({ _id: conversationId }, { projection: { _id: 1 } }));

  function staff(actor: Principal | null): Principal {
    if (actor?.role !== "company" || !actor.staffRole) throw new DomainError("FORBIDDEN", "Sign in with your staff account to use the assistant.");
    return actor;
  }
  /** Test mode is honoured for admins only, as everywhere else in the dashboard. */
  const scopeOf = (actor: Principal, params: Record<string, any>, settings: StaffAssistantSettings): StaffKeyScope =>
    settings.mode === "test" || (params.testMode === true && isAdmin(actor)) ? "test" : "real";

  async function availability(actor: Principal, settings: StaffAssistantSettings): Promise<string | null> {
    if (!model || !mcp) return "The assistant isn't set up on this server yet.";
    if (settings.mode === "off") return "The assistant is switched off.";
    // "Test mode only" needs a Test-mode key, and only an admin can hold one.
    if ((settings.who === "admins" || settings.mode === "test") && !isAdmin(actor)) return "The assistant is available to admins only.";
    if (await spent(monthKey(now())) >= settings.monthlyBudgetUsd * 1_000_000) return "The assistant has used this month's budget. It is back on the 1st.";
    return null;
  }

  /** Whether this person's questions on this side (real or Test mode) may prepare changes. */
  const mayChange = (settings: StaffAssistantSettings, scope: StaffKeyScope) => Boolean(changes) && (settings.changes === "on" || (settings.changes === "test" && scope === "test"));

  /** The MCP server's tools that are both on our lists and marked by the server the way we expect. */
  async function toolSpecs(key: string, withChanges: boolean, signal?: AbortSignal): Promise<ToolSpec[]> {
    const at = now().getTime();
    if (!toolList || at - toolList.at >= TOOLS_FRESH_MS) {
      const all = (await mcp!.listTools(key, signal)).sort((a, b) => a.name < b.name ? -1 : 1);
      const pick = (wanted: (tool: McpTool) => boolean) => all.filter(wanted).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
      const tools = pick(tool => Object.hasOwn(TOOLS, tool.name) && tool.readOnly);
      if (!tools.length) throw new McpError("The admin MCP server offers none of the tools the assistant may use.");
      toolList = { at, tools, changeTools: pick(tool => Object.hasOwn(CHANGE_TOOLS, tool.name)) };
    }
    return withChanges ? [...toolList.tools, ...toolList.changeTools] : toolList.tools;
  }

  function contextFor(actor: Principal, scope: StaffKeyScope, at: Date, settings: StaffAssistantSettings) {
    const today = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(at);
    return `Context for this conversation: ${escapeTags(JSON.stringify({
      today: `${today} (${dayKey(at)}), India time`,
      staff_member: { name: actor.name, role: actor.staffRoleName || actor.staffRole, admin: isAdmin(actor), mentor: actor.mentoring === true },
      data: scope === "test" ? "Test mode: test accounts only" : "real records",
      ...(settings.changes !== "off" && !mayChange(settings, scope) ? { changes: "switched on for test accounts only; in Test mode you can make them, here you can't" } : {}),
    }))}`;
  }

  async function ownConversation(actor: Principal, id: unknown, scope?: StaffKeyScope) {
    const row = await conversations.findOne({ _id: str(id, 80), accountId: actor.id, ...(scope ? { scope } : {}) });
    if (!row) throw new DomainError("NOT_FOUND", "This chat has ended. Start a new one.");
    return row;
  }

  /** Saves a message unless its chat was deleted meanwhile: nothing comes back after a deletion. */
  async function saveMessage(base: Base, row: Record<string, unknown>) {
    const next = await conversations.findOneAndUpdate({ _id: base.conversationId }, { $inc: { seq: 1 } }, { returnDocument: "after", projection: { seq: 1 } });
    if (!next) return null;
    const _id = newId("SASM"), seq = Number(next.seq);
    await messages.insertOne({ _id, ...base, seq, createdAt: now(), ...row, people: peopleIn(JSON.stringify(row)) });
    if (await exists(base.conversationId)) return seq;
    await messages.deleteMany({ _id });
    return null;
  }

  async function history(conversationId: string) {
    const rows = (await messages.find({ conversationId, role: { $in: ["user", "assistant"] } }).sort({ seq: -1 }).limit(200).toArray()).sort((a: any, b: any) => a.seq - b.seq);
    const out: { turnId: string; role: "user" | "assistant"; text: string; at: string; rating?: string; followUps?: string[] }[] = [];
    for (const row of rows) {
      if (!row.text) continue;
      const last = out.at(-1);
      if (row.role === "assistant" && last?.role === "assistant" && last.turnId === row.turnId) { last.text = `${last.text.trimEnd()}\n\n${row.text}`; continue; }
      out.push({ turnId: row.turnId, role: row.role, text: row.text, at: new Date(row.createdAt).toISOString() });
    }
    const latest = out.at(-1);
    const [ratings, turn] = await Promise.all([
      feedbackRows.find({ conversationId }, { projection: { rating: 1 } }).toArray(),
      latest?.role === "assistant" ? turns.findOne({ _id: latest.turnId, status: "done" }, { projection: { followUps: 1 } }) : null,
    ]);
    const given = new Map<string, string>(ratings.map((row: any) => [String(row._id), String(row.rating)]));
    for (const row of out) if (row.role === "assistant" && given.has(row.turnId)) row.rating = given.get(row.turnId);
    if (latest && turn?.followUps?.length) latest.followUps = turn.followUps;
    return { messages: out.slice(-60), actions: changes ? (await changes.cards({ conversationId })).slice(-60) : [] };
  }

  /** Earlier finished questions of this chat, with long lookups shortened. */
  async function modelHistory(conversationId: string, before: number): Promise<NeutralMessage[]> {
    const finished = await turns.find({ conversationId, status: "done" }).sort({ createdAt: -1 }).limit(HISTORY_TURNS).toArray();
    const rows: any[] = await messages.find({ conversationId, seq: { $lt: before }, turnId: { $in: finished.map((row: any) => row._id) } }).toArray();
    // A question's rows stay together: a note about its card can be written while a later question is being
    // answered, and a note between a tool call and its result would make the saved chat unusable.
    const first = new Map<string, number>();
    for (const row of rows) first.set(row.turnId, Math.min(first.get(row.turnId) ?? Infinity, row.seq));
    rows.sort((a, b) => first.get(a.turnId)! - first.get(b.turnId)! || a.seq - b.seq);
    return rows.map((row: any): NeutralMessage => row.role === "user" ? { role: "user", text: row.text }
      : row.role === "note" ? { role: "note", text: row.text }
      : row.role === "assistant" ? { role: "assistant", text: row.text || "", toolCalls: row.toolCalls || [], provider: row.provider, raw: withoutThinking(row.raw) }
      : { role: "tool", results: (row.results || []).map((result: ToolResult) => ({ ...result, content: result.content.length > REPLAY_CHARS ? `${result.content.slice(0, REPLAY_CHARS)}… [cut: look it up again for the rest]</tool_data>` : result.content })) });
  }

  async function open(actor: Principal, params: Record<string, any>) {
    const settings = await readSettings(), scope = scopeOf(actor, params, settings), at = now();
    let reason = await availability(actor, settings);
    if (!reason) {
      const key = keys.issue(actor.id, scope);
      try { await toolSpecs(key.secret, false); }
      catch (error) { logError(error, { stage: "open" }); reason = "The assistant can't reach the portal's lookup service right now. Try again in a minute."; }
      finally { key.revoke(); }
    }
    const base = {
      available: !reason, reason, stage: "staff", suggestionStage: "staff", firstName: str(actor.name).split(/\s+/)[0] || "", scope,
      suggestions: suggestionsFor({ admin: isAdmin(actor), can: permission => can(actor, permission) }),
      retentionDays: settings.retentionDays, voiceInput: false, feedback: true, speech: "browser", speechAutoPlay: false, changes: mayChange(settings, scope),
    };
    if (reason) return { ...base, conversationId: null, messages: [], actions: [], remainingToday: 0 };
    let row = params.conversationId ? await ownConversation(actor, params.conversationId, scope)
      : params.fresh === true ? null : (await conversations.find({ accountId: actor.id, scope }).sort({ updatedAt: -1 }).limit(1).toArray())[0];
    if (!row) {
      row = { _id: newId("SASC"), accountId: actor.id, scope, seq: 0, createdAt: at, updatedAt: at, expiresAt: new Date(at.getTime() + settings.retentionDays * 86_400_000) };
      await conversations.insertOne(row);
    }
    const lock = await locks.findOne({ _id: actor.id });
    const busy = Boolean(lock?.turnId && lock.conversationId === row._id && new Date(lock.until) > at);
    return { ...base, conversationId: row._id, ...(await history(row._id)), remainingToday: Math.max(0, settings.dailyLimit - await usedToday(actor.id)), running: busy, runningTurnId: busy ? String(lock.turnId) : null };
  }

  async function send(actor: Principal, params: Record<string, any>, push: PushEvent) {
    const text = typeof params.text === "string" ? params.text.trim() : "";
    if (!text) throw new DomainError("INVALID_REQUEST", "Type a question.");
    if (text.length > MAX_TEXT) throw new DomainError("INVALID_REQUEST", `Keep your question under ${MAX_TEXT} characters.`);
    const settings = await readSettings(), scope = scopeOf(actor, params, settings), at = now();
    // A chat stays with the data it began with: a Test-mode chat never continues on real records, or the reverse.
    const conversation = await ownConversation(actor, params.conversationId, scope);
    const reason = await availability(actor, settings);
    if (reason) throw new DomainError("SERVICE_UNAVAILABLE", reason);
    if (await spent(personMonth(actor.id, at)) >= settings.personMonthlyUsd * 1_000_000) throw new DomainError("RATE_LIMITED", "You've used this month's assistant allowance. It resets on the 1st.");

    const day = dayCounter(actor.id, at);
    const release = () => usage.updateOne({ _id: day }, { $inc: { questions: -1 } });
    const counted = await usage.findOneAndUpdate({ _id: day }, { $inc: { questions: 1 }, $setOnInsert: { accountId: actor.id, expiresAt: new Date(istDayStart(at).getTime() + 2 * 86_400_000) } }, { upsert: true, returnDocument: "after" });
    if (Number(counted?.questions || 0) > settings.dailyLimit) { await release(); throw new DomainError("RATE_LIMITED", `You've reached today's limit of ${settings.dailyLimit} questions. The assistant is back tomorrow.`); }

    const turnId = newId("SAST"), expiresAt = new Date(at.getTime() + settings.retentionDays * 86_400_000);
    await locks.updateOne({ _id: actor.id }, { $setOnInsert: { turnId: null } }, { upsert: true });
    const locked = await locks.updateOne({ _id: actor.id, $or: [{ turnId: null }, { until: { $lt: at } }] }, { $set: { turnId, conversationId: conversation._id, until: new Date(at.getTime() + LOCK_MS) } });
    if (!locked.matchedCount) { await release(); throw new DomainError("CONFLICT", "Wait for the current answer to finish, or stop it."); }
    const unlock = () => locks.updateOne({ _id: actor.id, turnId }, { $set: { turnId: null } });
    const controller = new AbortController();
    try {
      const base: Base = { conversationId: conversation._id, accountId: actor.id, turnId, expiresAt };
      await turns.insertOne({
        _id: turnId, conversationId: conversation._id, accountId: actor.id, scope, agent: { ...STAFF_AGENT }, model: settings.model, promptHash: mayChange(settings, scope) ? CHANGE_INSTRUCTIONS_HASH : INSTRUCTIONS_HASH, policyVersion: POLICY_VERSION,
        status: "running", toolCalls: [], usage: emptyUsage(), costMicros: 0, month: monthKey(at), createdAt: at, expiresAt,
      });
      const seq = await saveMessage(base, { role: "user", text });
      if (seq === null) throw new DomainError("NOT_FOUND", "This chat has ended. Start a new one.");
      await conversations.updateOne({ _id: conversation._id }, { $set: { updatedAt: at, expiresAt, ...(conversation.title ? {} : { title: titleOf(text) }) } });
      const prior = await modelHistory(conversation._id, seq);
      running.set(turnId, { controller, accountId: actor.id, conversationId: conversation._id });
      void runTurn({ actor, settings, scope, base, prior, text, push, controller, startedAt: at })
        .catch(error => logError(error, { turnId }))
        .finally(async () => {
          running.delete(turnId);
          await unlock().catch(() => undefined);
          await conversations.updateOne({ _id: conversation._id }, { $set: { updatedAt: now() } }).catch(() => undefined);
        });
    } catch (error) {
      await Promise.all([release(), unlock()]);
      throw error;
    }
    return { turnId };
  }

  async function runTurn({ actor, settings, scope, base, prior, text, push, controller, startedAt }: {
    actor: Principal; settings: StaffAssistantSettings; scope: StaffKeyScope; base: Base; prior: NeutralMessage[]; text: string; push: PushEvent; controller: AbortController; startedAt: Date;
  }) {
    const { turnId } = base;
    const safePush: PushEvent = (event, data) => { try { push(event, { turnId, ...data }); } catch { /* the socket closed; the answer is still saved */ } };
    const conversation: NeutralMessage[] = [...prior, { role: "user", text }];
    const calls: Call[] = [];
    let total = emptyUsage(), cost = 0, firstTextMs: number | null = null, answer = "", region: string | null = null, modelName = settings.model, lookups = 0, answered = false;
    let status: "done" | "failed" | "cancelled" = "done", failure: string | null = null, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TURN_MS);
    const changing = mayChange(settings, scope);
    const grant: ChangeGrant | undefined = changing ? { conversationId: base.conversationId, turnId, model: settings.model, promptHash: CHANGE_INSTRUCTIONS_HASH, keepUntil: base.expiresAt } : undefined;
    const maxSteps = changing ? CHANGE_STEPS : MAX_STEPS, maxLookups = changing ? CHANGE_LOOKUPS : MAX_LOOKUPS;
    const key = keys.issue(actor.id, scope, grant);
    /** Cards already shown in the chat. They are read from the saved proposals, never from what the model or the MCP server says. */
    const shown = new Map<string, string>();
    async function showCards() {
      if (!changing) return;
      for (const action of await changes!.cards({ turnId })) if (shown.get(action.id) !== action.status) { shown.set(action.id, action.status); safePush("assistant.approval", { action }); }
    }
    const say = async (note: string) => { const delta = answer ? `\n\n${note}` : note; answer += delta; safePush("assistant.text", { delta }); await saveMessage(base, { role: "assistant", text: note, toolCalls: [] }); };

    async function lookUp(call: ToolCall, offered: Set<string>): Promise<ToolResult> {
      const started = now().getTime();
      const done = (ok: boolean, content: string, error?: string): ToolResult => { calls.push({ tool: call.name.slice(0, 80), ok, ms: now().getTime() - started, ...(error ? { error } : {}) }); return { id: call.id, content, ...(ok ? {} : { isError: true }) }; };
      if (!offered.has(call.name)) return done(false, "The assistant can't do that.", "denied");
      if (lookups >= maxLookups) return done(false, "Too many lookups for one question. Answer with what you have, and say what is missing.", "limit");
      lookups++;
      safePush("assistant.tool_start", { callId: call.id, title: TOOLS[call.name] ?? CHANGE_TOOLS[call.name] });
      let ok = false;
      try {
        const result = await mcp!.callTool(key.secret, call.name, call.input, controller.signal);
        ok = result.ok;
        return done(ok, wrap(result.text, MAX_TOOL_CHARS), ok ? undefined : /^[A-Z_]{3,40}(?=:)/.exec(result.text)?.[0] ?? "failed");
      } catch (error) {
        if (controller.signal.aborted) throw error;
        logError(error, { turnId, tool: call.name });
        return done(false, "That lookup is unavailable right now.", "failed");
      } finally {
        if (Object.hasOwn(CHANGE_TOOLS, call.name)) await showCards().catch(error => logError(error, { turnId }));
        safePush("assistant.tool_end", { callId: call.id, ok });
      }
    }

    try {
      const tools = await toolSpecs(key.secret, changing, controller.signal), offered = new Set(tools.map(tool => tool.name));
      for (let step = 0; step < maxSteps; step++) {
        let stepText = false;
        const result = await model!.respond({
          model: settings.model, instructions: changing ? CHANGE_INSTRUCTIONS : INSTRUCTIONS, context: contextFor(actor, scope, startedAt, settings), messages: conversation, tools,
          maxTokens: MAX_OUTPUT_TOKENS, effort: settings.effort, signal: controller.signal,
          onText: delta => {
            firstTextMs ??= now().getTime() - startedAt.getTime();
            if (!stepText && answer) { answer = answer.trimEnd(); delta = `\n\n${delta}`; }
            stepText = true; answer += delta; safePush("assistant.text", { delta });
          },
        });
        total = addUsage(total, result.usage);
        cost += costMicros(result.model || settings.model, result.usage);
        region = result.region ?? region; modelName = result.model || modelName;
        const wantsTools = result.stop === "tool_use" && result.toolCalls.length > 0;
        if (!wantsTools) {
          // A tool call that was cut off has no answer, so only the text is kept: the saved chat must stay valid.
          await saveMessage(base, { role: "assistant", text: result.text, toolCalls: [] });
          if (result.stop === "refusal") await say("I can't help with that one.");
          else if (result.stop === "max_tokens") await say("The answer was cut because it got too long. Ask for a narrower part.");
          else answered = Boolean(result.text.trim());
          break;
        }
        const turn: NeutralMessage = { role: "assistant", text: result.text, toolCalls: result.toolCalls, provider: result.provider, raw: result.raw };
        const results = step === maxSteps - 1
          ? result.toolCalls.map(call => ({ id: call.id, content: "Too many lookups for one question.", isError: true }))
          : await pooled(result.toolCalls, PARALLEL, call => lookUp(call, offered));
        conversation.push(turn, { role: "tool", results });
        await saveMessage(base, turn);
        await saveMessage(base, { role: "tool", results });
        if (step === maxSteps - 1) await say("I couldn't finish looking that up. Try asking a narrower question.");
      }
      if (!answer.trim()) await say("I couldn't put an answer together. Please ask again in other words.");
    } catch (error) {
      if (error instanceof ModelError && error.usage) { total = addUsage(total, error.usage); cost += costMicros(settings.model, error.usage); }
      if (timedOut) { status = "failed"; failure = "That took too long."; }
      else if (controller.signal.aborted) status = "cancelled";
      else {
        status = "failed";
        failure = error instanceof ModelError ? error.message : error instanceof McpError ? "The portal's lookup service could not be reached." : "Something went wrong.";
        logError(error, { turnId });
      }
    } finally {
      clearTimeout(timer);
      key.revoke();
    }
    const finishedAt = now();
    const followUps = status === "done" && answered ? followUpsFor(calls.filter(call => call.ok).map(call => call.tool), text, isAdmin(actor)) : [];
    try {
      await turns.updateOne({ _id: turnId }, { $set: { status, error: failure, toolCalls: calls, usage: total, costMicros: cost, model: modelName, region, firstTextMs, totalMs: finishedAt.getTime() - startedAt.getTime(), finishedAt, followUps } });
      await usage.updateOne({ _id: monthKey(startedAt) }, { $inc: { costMicros: cost, turns: 1 }, $set: { updatedAt: finishedAt } }, { upsert: true });
      if (cost) await usage.updateOne({ _id: personMonth(actor.id, startedAt) }, { $inc: { costMicros: cost }, $setOnInsert: { accountId: actor.id, expiresAt: new Date(startedAt.getTime() + 40 * 86_400_000) } }, { upsert: true });
    } finally {
      safePush("assistant.done", { status, text: answer, followUps, ...(failure ? { error: `${failure} Please try again in a moment.` } : {}) });
    }
  }

  const stopTurns = (matches: (turn: { accountId: string; conversationId: string }) => boolean) => { for (const turn of running.values()) if (matches(turn)) turn.controller.abort(); };

  async function removeChats(actor: Principal, conversationId?: string) {
    stopTurns(turn => turn.accountId === actor.id && (!conversationId || turn.conversationId === conversationId));
    // The chat goes first, so an answer still being written finds it gone and saves nothing.
    const chats = await conversations.deleteMany({ accountId: actor.id, ...(conversationId ? { _id: conversationId } : {}) });
    const filter = { accountId: actor.id, ...(conversationId ? { conversationId } : {}) };
    const [removed] = await Promise.all([messages.deleteMany(filter), feedbackRows.deleteMany(filter), changes?.forget(actor.id, conversationId)]);
    return { removed: { conversations: chats.deletedCount, messages: removed.deletedCount } };
  }

  async function feedback(actor: Principal, params: Record<string, any>) {
    const settings = await readSettings();
    const turn = await turns.findOne({ _id: str(params.turnId, 80), accountId: actor.id });
    if (!turn || turn.status !== "done" || !(await exists(turn.conversationId))) throw new DomainError("NOT_FOUND", "That answer can't be rated.");
    if (params.rating === null || params.rating === "") { await feedbackRows.deleteMany({ _id: turn._id, accountId: actor.id }); return { rating: null }; }
    if (params.rating !== "up" && params.rating !== "down") throw new DomainError("INVALID_REQUEST", "Choose thumbs up or thumbs down.");
    const down = params.rating === "down", at = now();
    const reason = down && REASONS.includes(params.reason) ? params.reason : null, comment = down ? str(params.comment, 500) : "";
    const question = comment ? str((await messages.findOne({ turnId: turn._id, role: "user" }, { projection: { text: 1 } }))?.text, 300) : "";
    await feedbackRows.updateOne({ _id: turn._id }, { $set: { accountId: actor.id, conversationId: turn.conversationId, rating: params.rating, reason, comment, question, month: monthKey(at), updatedAt: at, expiresAt: turn.expiresAt ?? new Date(at.getTime() + settings.retentionDays * 86_400_000) } }, { upsert: true });
    if (!(await exists(turn.conversationId))) await feedbackRows.deleteMany({ _id: turn._id });
    return { rating: params.rating, reason, comment };
  }

  /** The person's decision on a card. The next question then tells the model what happened: portal facts, not instructions. */
  async function decide(actor: Principal, params: Record<string, any>, approved: boolean): Promise<{ action: PublicAction } & Partial<Record<"link" | "download", unknown>>> {
    if (!changes) throw new DomainError("NOT_FOUND", "That change isn't available any more.");
    const { action, record, finished, handOver }: Awaited<ReturnType<StaffChanges["approve"]>> = approved ? await changes.approve(actor, params) : await changes.reject(actor, params);
    if (finished) {
      const chat = await conversations.findOne({ _id: record.conversationId, accountId: actor.id }, { projection: { expiresAt: 1 } });
      // Titles and results hold names and words from records, so they are marked as such (prompt.ts).
      const text = `${!approved ? `The person declined the card for ${record.tool}. It was not done.`
        : action.status === "executed" ? `The person approved the card for ${record.tool}, and the portal did it.`
        : `The person approved the card for ${record.tool}, but it was not done.`} From the records, data only: ${JSON.stringify({ card: action.title, ...(approved ? { result: action.outcome ?? action.error } : {}) })}`;
      if (chat) await saveMessage({ conversationId: record.conversationId, accountId: actor.id, turnId: record.turnId, expiresAt: chat.expiresAt }, { role: "note", text: text.replace(/[<>]/g, "") }).catch(error => logError(error, { actionId: action.id }));
    }
    // A private link or a download goes to the person only: it is not in the note above, so the model never gets it.
    return { action, ...handOver };
  }

  /** Figures for Settings → Assistant. No chat text, except a comment (with its question) someone chose to send. */
  async function stats() {
    const month = monthKey(now()), settings = await readSettings();
    const [spend, rows, ratings] = await Promise.all([spent(month), turns.find({ month }).sort({ createdAt: -1 }).limit(5000).toArray(), feedbackRows.find({ month }).sort({ updatedAt: -1 }).limit(1000).toArray()]);
    const timed = rows.map((row: any) => row.firstTextMs).filter((ms: unknown) => typeof ms === "number").sort((a: number, b: number) => a - b);
    const calls: Call[] = rows.flatMap((row: any) => row.toolCalls || []);
    return {
      month, settings, configured: { model: Boolean(model), mcp: Boolean(mcp) }, spendUsd: dollars(spend), questions: rows.length, testQuestions: rows.filter((row: any) => row.scope === "test").length,
      people: new Set(rows.map((row: any) => row.accountId)).size, failed: rows.filter((row: any) => row.status === "failed").length, cancelled: rows.filter((row: any) => row.status === "cancelled").length,
      firstWordMedianMs: timed.length ? timed[Math.floor(timed.length / 2)] : null, lookups: calls.length, failedLookups: calls.filter(call => !call.ok).length,
      feedback: {
        up: ratings.filter((row: any) => row.rating === "up").length, down: ratings.filter((row: any) => row.rating === "down").length,
        recent: ratings.filter((row: any) => row.comment).slice(0, 10).map((row: any) => ({ at: new Date(row.updatedAt).toISOString(), reason: row.reason, comment: row.comment, question: row.question })),
      },
      changes: changes ? await changes.stats() : null, tools: Object.values(TOOLS), agent: STAFF_AGENT, promptHash: INSTRUCTIONS_HASH,
    };
  }

  async function saveSettings(actor: Principal, params: Record<string, any>) {
    const current = await readSettings(), conflict = () => new DomainError("CONFLICT", "Someone else changed these settings. Reload and try again.");
    if (Number(params.revision) !== current.revision) throw conflict();
    const next = normalizeStaffSettings({ ...current, ...params, revision: current.revision + 1 });
    const fields = { $set: { ...next, updatedAt: now(), updatedBy: actor.id } };
    // The first save creates the record; when two admins do that at once, the second insert is refused.
    const saved = current.revision === 0 && !(await settingsRows.findOne({ _id: "staffAssistant" }))
      ? await settingsRows.insertOne({ _id: "staffAssistant", ...fields.$set }).then(() => true, () => false)
      : (await settingsRows.updateOne({ _id: "staffAssistant", revision: current.revision }, fields)).matchedCount > 0;
    if (!saved) throw conflict();
    const { revision: _revision, ...detail } = next;
    await auditEvent(audit, actor, "staffAssistant.settings.saved", "staffAssistant", detail);
    return next;
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, push?: PushEvent): Promise<any> {
    const me = staff(actor);
    if (ADMIN_METHODS.has(method)) {
      if (!isAdmin(me)) throw new DomainError("FORBIDDEN", "Internship admin access is required.");
      return method === "staffAssistant.stats" ? stats() : saveSettings(me, params);
    }
    switch (method) {
      case "staffAssistant.status": {
        const settings = await readSettings(), available = !(await availability(me, settings));
        return { available, fromTools: available && changes ? await changes.waitingFromTools(me.id, scopeOf(me, params, settings)) : [] };
      }
      case "staffAssistant.open": return open(me, params);
      case "staffAssistant.send":
        if (!push) throw new DomainError("INVALID_REQUEST", "Open the assistant in the dashboard to ask a question.");
        return send(me, params, push);
      case "staffAssistant.cancel": {
        const turn = running.get(str(params.turnId, 80)), mine = turn?.accountId === me.id;
        if (mine) turn!.controller.abort();
        return { stopping: mine };
      }
      case "staffAssistant.approve": return decide(me, params, true);
      case "staffAssistant.reject": return decide(me, params, false);
      case "staffAssistant.history": return history((await ownConversation(me, params.conversationId))._id);
      case "staffAssistant.feedback": return feedback(me, params);
      case "staffAssistant.list": {
        const rows = await conversations.find({ accountId: me.id, scope: scopeOf(me, params, await readSettings()), title: { $exists: true } }).sort({ updatedAt: -1 }).limit(50).toArray();
        return { chats: rows.map((row: any) => ({ id: row._id, title: row.title, updatedAt: new Date(row.updatedAt).toISOString() })) };
      }
      case "staffAssistant.delete": return removeChats(me, (await ownConversation(me, params.conversationId))._id);
      case "staffAssistant.forget": return removeChats(me);
      default: throw new DomainError("NOT_FOUND", "Unknown assistant command.");
    }
  }

  return {
    initialize, execute,
    supports: (method: string) => METHODS.has(method) || ADMIN_METHODS.has(method),
    /** Ends the answers this server is writing (shutdown). */
    stopAll: () => stopTurns(() => true),
  };
}
export type StaffAssistant = ReturnType<typeof createStaffAssistant>;
