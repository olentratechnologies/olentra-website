import { randomUUID } from "node:crypto";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { auditEvent } from "../audit/decision-audit";
import { isAdmin } from "../access/policy";
import { helpDraft } from "./actions";
import { isVoiceId, SPEECH_MODELS, SPEECH_VOICES, SpeechError, type SpeechAdapter } from "./speech-adapter";
import { createApprovalStore, type ActionRecord, type ApprovalStore } from "./approval-store";
import { costMicros, dayKey, dollars, istDayStart, monthKey, PRICES } from "./budget";
import { condenseSnapshot, type PersonContext, type Stage } from "./context";
import { addUsage, emptyUsage, ModelError, type ModelAdapter, type NeutralMessage, type ToolCall, type ToolResult } from "./model-adapter";
import { AGENT, POLICY_RULES, POLICY_VERSION, toolsFor } from "./policy";
import { followUpsFor, INSTRUCTIONS, INSTRUCTIONS_HASH, SUGGESTIONS } from "./prompt";
import { createToolRunner, type Execute, type PreparedAction, type ToolRun } from "./run-tool";
import { TOOLS, TOOL_BY_NAME, TOOL_VERSIONS, type ActionTool } from "./tools";

/**
 * The Olentra Assistant (docs/portal-assistant.md): an AI assistant inside the candidate and
 * intern portal. It answers questions from the person's own portal data and, with their approval,
 * makes changes for them.
 *
 * - It acts only as the signed-in person, through the tool runner (policy table, then the portal command).
 * - Lookups run at once. A change is only proposed: the person sees a card with exactly what will
 *   happen and approves it (serious ones also need a typed word). The model can't approve anything.
 * - Answers stream to the person's socket as `assistant.*` events.
 * - Every turn and every action is recorded with what produced it (provenance).
 * - It stays within a monthly budget and a per-person daily limit, and is Off until an admin turns it on.
 */

export type AssistantMode = "off" | "test" | "on";
export type AssistantSettings = {
  mode: AssistantMode;
  stages: { candidate: boolean; intern: boolean };
  model: string;
  effort: "low" | "medium" | "high";
  monthlyBudgetUsd: number;
  dailyLimit: number;
  retentionDays: number;
  /** Where the AI provider processes data and the agreement in place, as recorded by an admin. */
  processingNote: string;
  /** Most one person can spend in a month, so nobody can use up everyone's budget. */
  personMonthlyUsd: number;
  /** Dictation with the browser's own speech service (in Chrome that sends audio to Google). Off unless an admin turns it on. */
  voiceInput: boolean;
  /** Thumbs up/down on answers. */
  feedback: boolean;
  /** Read aloud: the browser's own voices (free, on the device) or a speech provider's voice (same for everyone, costs per character). */
  speechProvider: "browser" | "elevenlabs";
  speechVoiceId: string;
  speechModel: string;
  /** Most characters read aloud by the provider in a month; after that, the browser's voices are used. */
  speechMonthlyChars: number;
  /** Each new answer starts reading aloud by itself; each person can turn it off in the chat. */
  speechAutoPlay: boolean;
  revision: number;
};
export const DEFAULT_SETTINGS: AssistantSettings = {
  mode: "off", stages: { candidate: true, intern: true }, model: "claude-haiku-5-5", effort: "low",
  monthlyBudgetUsd: 40, dailyLimit: 30, retentionDays: 30, processingNote: "", personMonthlyUsd: 2, voiceInput: false, feedback: true,
  speechProvider: "browser", speechVoiceId: "FGY2WhTYpPnrIDTdsKH5", speechModel: "eleven_v3", speechMonthlyChars: 300_000, speechAutoPlay: false, revision: 0,
};
export type PushEvent = (event: string, data: Record<string, unknown>) => void;
export type RecordAction = (actor: Principal, method: string, params: Record<string, unknown>) => Promise<unknown>;

const METHODS = new Set(["assistant.status", "assistant.open", "assistant.send", "assistant.cancel", "assistant.history", "assistant.forget", "assistant.approve", "assistant.reject", "assistant.feedback", "assistant.list", "assistant.delete", "assistant.help", "assistant.speak"]);
/** An answer as plain text for a voice: no Markdown marks or link targets, at most 2,500 characters. */
export function speechText(markdown: string) {
  const text = String(markdown || "")
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1").replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1$2")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "").replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm, "")
    .replace(/^[ \t]*([-*+•]|\d+[.)])[ \t]+/gm, "")
    .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, row: string) => row.split("|").map(cell => cell.trim()).filter(Boolean).join(", "))
    .replace(/https?:\/\/\S+/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return text.length > 2500 ? `${text.slice(0, 2500).replace(/\s+\S*$/, "")}…` : text;
}

/** A chat's title: the start of its first question. */
const TITLE_CHARS = 60;
const titleOf = (text: string) => { const clean = String(text || "").replace(/\s+/g, " ").trim(); return clean.length > TITLE_CHARS ? `${clean.slice(0, TITLE_CHARS - 1).trimEnd()}…` : clean; };
/** Why an answer was unhelpful, as offered on the thumbs-down form. */
export const FEEDBACK_REASONS = ["wrong", "not_mine", "not_done", "too_long", "other"] as const;
const MAX_FEEDBACK_COMMENT = 500;
const ADMIN_METHODS = new Set(["assistantSettings.get", "assistantSettings.save", "assistant.stats", "assistant.voicePreview"]);
/** What a voice sample in Settings → Assistant says. */
const PREVIEW_TEXT = "Hi! I'm the Olentra Assistant. Your next deadline is Saturday: build the checklist. After that, verify keyboard access by Tuesday. You've got this!";
const MAX_TEXT = 2000;
/**
 * An answer saying a card is ready ("I've prepared a card", "approve it below"). If no card was
 * prepared, the model is told so once and asked to prepare it or correct itself.
 */
const CLAIMS_CARD = /\bcard\b[^.!?\n]{0,60}\b(below|ready|prepared)\b|\b(prepared|set up|made|created)\b[^.!?\n]{0,60}\bcard\b/i;
const NO_CARD_NOTE = "No card was prepared in your last answer: no action tool was called, so the person sees no card. If they asked for a change, call the action tool now and write nothing else. Otherwise, say in one short sentence that no card was prepared.";

/** Model calls per turn, tool calls per turn, and changes proposed per turn. */
const MAX_STEPS = 5, MAX_TOOL_CALLS = 8, MAX_PROPOSALS = 3;
const MAX_OUTPUT_TOKENS = 1200;
/** Earlier turns sent with each question. */
const HISTORY_TURNS = 8;
/** The person's portal data is re-read when older than this (the model's cache expires after 5 minutes anyway). */
const CONTEXT_FRESH_MS = 5 * 60_000;
/** A turn that hasn't finished in this long no longer blocks the next one. */
const TURN_LOCK_MS = 2 * 60_000;
/** How long a proposed change can be approved for. After that the person asks again, with fresh data. */
const DECIDE_WITHIN_MS = 10 * 60_000;
/** An approved change still running this long after approval was cut off (a restart); the person may run it again. */
const RUN_LEASE_MS = 2 * 60_000;
/** Portal refusals that mean "not now" rather than "no": the card stays approved, with Try again. */
const TEMPORARY = new Set(["SERVICE_UNAVAILABLE", "RATE_LIMITED"]);
/** An approved change whose result is unknown may be tried again for this long, and only on the same IST day (a daily update must not land on another day). */
const RETRY_WINDOW_MS = 60 * 60_000;
const withinRetryWindow = (action: ActionRecord, at: Date) => Boolean(action.decidedAt) && at.getTime() - new Date(action.decidedAt!).getTime() < RETRY_WINDOW_MS && dayKey(new Date(action.decidedAt!)) === dayKey(at);
/** An approved change may run again within the retry window, when no run is under way (its lease has passed or was released). */
const canRunAgain = (action: ActionRecord, at: Date) => withinRetryWindow(action, at) && (!action.runUntil || new Date(action.runUntil) <= at);
/** Text from the portal put inside a note: no angle brackets, so it can't fake a tag. */
const plain = (text: string) => String(text).replace(/[<>]/g, "");
/** JSON for the model with "<" escaped (still valid JSON), so it can't close a tag. */
const safeJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
/** Tool answers from earlier turns are shortened when replayed, to keep each question cheap. */
const REPLAY_TOOL_CHARS = 2_000;

const str = (value: unknown, max = 200) => typeof value === "string" ? value.trim().slice(0, max) : "";
const newId = (prefix: string) => `${prefix}-${randomUUID()}`;

export function normalizeSettings(row: any): AssistantSettings {
  const base = DEFAULT_SETTINGS, n = (value: unknown, min: number, max: number, fallback: number) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Math.round(Number(value) * 100) / 100)) : fallback;
  return {
    mode: ["off", "test", "on"].includes(row?.mode) ? row.mode : base.mode,
    stages: { candidate: row?.stages?.candidate !== false, intern: row?.stages?.intern !== false },
    model: typeof row?.model === "string" && Object.hasOwn(PRICES, row.model) ? row.model : base.model,
    effort: ["low", "medium", "high"].includes(row?.effort) ? row.effort : base.effort,
    monthlyBudgetUsd: n(row?.monthlyBudgetUsd, 1, 1000, base.monthlyBudgetUsd),
    dailyLimit: Math.round(n(row?.dailyLimit, 1, 500, base.dailyLimit)),
    retentionDays: Math.round(n(row?.retentionDays, 1, 365, base.retentionDays)),
    processingNote: str(row?.processingNote, 500),
    personMonthlyUsd: n(row?.personMonthlyUsd, 0.1, 100, base.personMonthlyUsd),
    voiceInput: row?.voiceInput === true,
    feedback: row?.feedback !== false,
    speechProvider: row?.speechProvider === "elevenlabs" ? "elevenlabs" : "browser",
    speechVoiceId: isVoiceId(row?.speechVoiceId) ? row.speechVoiceId : base.speechVoiceId,
    speechModel: (SPEECH_MODELS as readonly string[]).includes(row?.speechModel) ? row.speechModel : base.speechModel,
    speechMonthlyChars: Math.round(n(row?.speechMonthlyChars, 1000, 10_000_000, base.speechMonthlyChars)),
    speechAutoPlay: row?.speechAutoPlay === true,
    revision: Math.max(0, Math.floor(Number(row?.revision) || 0)),
  };
}

/** Applies the person's edits on a card: only fields the tool lets them edit, each checked again. */
export function applyEdits(tool: ActionTool, params: Record<string, unknown>, edits: unknown) {
  const next = { ...params };
  let edited = false;
  if (!edits || typeof edits !== "object") return { params: next, edited };
  const input = edits as Record<string, unknown>;
  for (const field of tool.editable ?? []) {
    if (!Object.hasOwn(input, field.name) || !Object.hasOwn(params, field.name)) continue;
    const raw = input[field.name];
    let value: unknown;
    if (field.type === "number") {
      if (raw === "" || raw === null || raw === undefined) {
        if (!field.optional) throw new DomainError("INVALID_REQUEST", `${field.label} is needed.`);
        value = null;
      } else {
        const number = Number(raw);
        if (!Number.isFinite(number) || (field.min !== undefined && number < field.min) || (field.max !== undefined && number > field.max)) throw new DomainError("INVALID_REQUEST", `${field.label} must be between ${field.min} and ${field.max}.`);
        if (field.integer && !Number.isInteger(number)) throw new DomainError("INVALID_REQUEST", `${field.label} must be a whole number.`);
        value = number;
      }
    } else {
      const value_ = typeof raw === "string" ? raw.trim() : "";
      if (!value_ && !field.optional) throw new DomainError("INVALID_REQUEST", `${field.label} can't be empty.`);
      if (field.max && value_.length > field.max) throw new DomainError("INVALID_REQUEST", `${field.label} is too long (at most ${field.max} characters).`);
      if (field.min && value_ && value_.length < field.min) throw new DomainError("INVALID_REQUEST", `${field.label} needs at least ${field.min} characters.`);
      if (field.type === "url" && value_ && !/^https?:\/\/\S+$/i.test(value_)) throw new DomainError("INVALID_REQUEST", `${field.label} must be an http or https link.`);
      value = value_;
    }
    if (JSON.stringify(value) !== JSON.stringify(next[field.name])) { next[field.name] = value; edited = true; }
  }
  return { params: next, edited };
}

export function createAssistant({ collection, execute, model, speech = null, now = () => new Date(), logError = () => {}, recordAction, approvals }: {
  collection: (name: string) => any;
  execute: Execute;
  /** Null when no API key is set: the assistant then reports itself unavailable. */
  model: ModelAdapter | null;
  now?: () => Date;
  logError?: (error: unknown, detail: Record<string, unknown>) => void;
  /** Logs an approved change in the intern activity log, like the same click in the portal. */
  recordAction?: RecordAction;
  /** Where approvals are kept; the database by default. */
  approvals?: ApprovalStore;
  /** Read-aloud voices from a provider (ELEVENLABS_API_KEY); null keeps the browser's own voices. */
  speech?: SpeechAdapter | null;
}) {
  const conversations = collection("assistant_conversations"), messages = collection("assistant_messages"), turns = collection("assistant_turns");
  const usage = collection("assistant_usage"), settingsRows = collection("settings"), applications = collection("applications"), interns = collection("interns"), audit = collection("staff_audit");
  const store = approvals ?? createApprovalStore(collection("assistant_actions"));
  const locks = collection("assistant_locks");
  const feedbackRows = collection("assistant_feedback");
  // Read-aloud audio, kept with the chat so replaying an answer costs nothing.
  const speechRows = collection("assistant_speech");
  const runner = createToolRunner({ execute, now: () => now().getTime() });
  /** Turns running on this server, so the person can stop one. */
  const running = new Map<string, { controller: AbortController; accountId: string; conversationId: string }>();

  async function initialize() {
    await Promise.all([
      conversations.createIndex({ accountId: 1, updatedAt: -1 }),
      conversations.createIndex({ applicationId: 1 }),
      conversations.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      messages.createIndex({ conversationId: 1, seq: 1 }),
      messages.createIndex({ applicationId: 1 }),
      messages.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      turns.createIndex({ accountId: 1, createdAt: -1 }),
      turns.createIndex({ applicationId: 1 }),
      turns.createIndex({ month: 1, status: 1 }),
      turns.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      store.initialize(),
      usage.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      usage.createIndex({ accountId: 1 }),
      feedbackRows.createIndex({ month: 1, createdAt: -1 }),
      feedbackRows.createIndex({ accountId: 1 }),
      feedbackRows.createIndex({ applicationId: 1 }),
      feedbackRows.createIndex({ conversationId: 1 }),
      feedbackRows.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      speechRows.createIndex({ accountId: 1 }),
      speechRows.createIndex({ conversationId: 1 }),
      speechRows.createIndex({ applicationId: 1 }),
      speechRows.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
  }

  const readSettings = async () => normalizeSettings(await settingsRows.findOne({ _id: "assistant" }));
  const monthSpend = async (at: Date) => Number((await usage.findOne({ _id: monthKey(at) }))?.costMicros || 0);
  /** Monthly totals of what happened to cards, kept apart from the cards so deleting chats doesn't change them. */
  const countActions = async (at: Date, counts: Record<string, number>) => {
    const inc = Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0).map(([name, n]) => [`actions.${name}`, n]));
    if (Object.keys(inc).length) await usage.updateOne({ _id: monthKey(at) }, { $inc: inc, $set: { updatedAt: at } }, { upsert: true }).catch(() => undefined);
  };
  const expireCards = async (at: Date) => countActions(at, { expired: await store.expire(at) });
  const stageOf = async (actor: Principal): Promise<Stage> => await interns.findOne({ applicationId: actor.applicationId }, { projection: { _id: 1 } }) ? "intern" : "candidate";

  /** Whether this person can use the assistant now, and if not, why (in words they can read). */
  async function availability(actor: Principal, stage: Stage | null, settings: AssistantSettings) {
    const no = (code: string, reason: string) => ({ ok: false, code, reason: reason as string | null });
    if (!model) return no("setup", "The assistant isn't set up yet.");
    if (settings.mode === "off") return no("off", "The assistant is switched off.");
    if (settings.mode === "test") {
      const application = await applications.findOne({ _id: actor.applicationId }, { projection: { test: 1 } });
      if (application?.test !== true) return no("testing", "The assistant is being tested and isn't available yet.");
    }
    if (stage && !settings.stages[stage]) return no("stage", stage === "candidate" ? "The assistant is available once your internship starts." : "The assistant isn't available for interns yet.");
    if (await monthSpend(now()) >= settings.monthlyBudgetUsd * 1_000_000) return no("budget", "The assistant is resting until the 1st of next month. Everything is still in the portal.");
    return { ok: true, code: "ok", reason: null as string | null };
  }

  const person = (actor: Principal | null) => {
    if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in with your portal account to use the assistant.");
    return actor as Principal & { applicationId: string };
  };

  async function readContext(actor: Principal): Promise<PersonContext> {
    return condenseSnapshot(await execute("intern.snapshot", {}, actor), now());
  }

  async function saveContext(conversationId: string, context: PersonContext, at: Date) {
    await conversations.updateOne({ _id: conversationId }, { $set: {
      context: context.text, contextHash: context.hash, stage: context.stage, suggestionStage: context.suggestionStage, contextAt: at,
    } });
  }

  async function ownConversation(actor: Principal, conversationId: unknown) {
    const row = await conversations.findOne({ _id: str(conversationId, 80), accountId: actor.id, applicationId: actor.applicationId });
    if (!row) throw new DomainError("NOT_FOUND", "This chat has ended. Start a new one.");
    return row;
  }

  /** Today's questions for one account: an atomic counter, so parallel chats can't get around the limit. */
  const dayCounter = (actor: Principal, at: Date) => `day:${dayKey(at)}:${actor.id}`;
  async function usedToday(actor: Principal) {
    return Number((await usage.findOne({ _id: dayCounter(actor, now()) }))?.questions || 0);
  }
  async function reserveQuestion(actor: Principal, limit: number, at: Date) {
    const _id = dayCounter(actor, at);
    const row = await usage.findOneAndUpdate({ _id }, { $inc: { questions: 1 }, $setOnInsert: { accountId: actor.id, expiresAt: new Date(istDayStart(at).getTime() + 2 * 86_400_000) } }, { upsert: true, returnDocument: "after" });
    if (Number(row?.questions || 0) > limit) {
      await usage.updateOne({ _id }, { $inc: { questions: -1 } });
      throw new DomainError("RATE_LIMITED", `You've reached today's limit of ${limit} questions. The assistant is back tomorrow; the portal has everything in the meantime.`);
    }
    return () => usage.updateOne({ _id }, { $inc: { questions: -1 } });
  }
  const conversationExists = async (conversationId: string) =>
    Boolean(await conversations.findOne({ _id: conversationId }, { projection: { _id: 1 } }));

  /** One answer at a time per person, across all their chats and tabs. */
  async function lockAccount(accountId: string, turnId: string, conversationId: string, at: Date) {
    await locks.updateOne({ _id: accountId }, { $setOnInsert: { turnId: null } }, { upsert: true });
    return (await locks.updateOne({ _id: accountId, $or: [{ turnId: null }, { until: { $lt: at } }] }, { $set: { turnId, conversationId, until: new Date(at.getTime() + TURN_LOCK_MS) } })).matchedCount > 0;
  }
  const personMonth = (accountId: string, at: Date) => `${monthKey(at)}:${accountId}`;

  /** The next position in a chat. Atomic, so answers, notes and approvals never collide. */
  async function nextSeq(conversationId: string) {
    const row = await conversations.findOneAndUpdate({ _id: conversationId }, { $inc: { seq: 1 } }, { returnDocument: "after", projection: { seq: 1 } });
    return row ? Number(row.seq) : null;
  }
  async function firstQuestionTitle(conversationId: string) {
    const [first] = await messages.find({ conversationId, role: "user" }).sort({ seq: 1 }).limit(1).toArray();
    return titleOf(first?.text || "");
  }

  /** Saves a message, unless the chat was deleted meanwhile (by the person, or an erasure): nothing comes back after a deletion. */
  async function saveMessage(base: { conversationId: string; accountId: string; applicationId: string; turnId: string; expiresAt: Date }, row: Record<string, unknown>) {
    const seq = await nextSeq(base.conversationId);
    if (seq === null) return null;
    const _id = newId("ASTM");
    await messages.insertOne({ _id, ...base, seq, createdAt: now(), ...row });
    // Deletion can happen after the sequence is reserved but before the message is inserted.
    if (!(await conversationExists(base.conversationId))) {
      await messages.deleteMany({ _id });
      return null;
    }
    return seq;
  }

  function newProposal(prepared: PreparedAction, actor: Principal, at: Date, detail: Pick<ActionRecord, "conversationId" | "turnId" | "test" | "stage" | "model" | "promptHash" | "keepUntil">): ActionRecord {
    const { tool, decision, preview } = prepared;
    return {
      ...detail, _id: newId("ASTA"), accountId: actor.id, applicationId: actor.applicationId!, sessionVersion: Number(actor.sessionVersion || 0),
      agent: { ...AGENT }, policyVersion: decision.policyVersion, ruleId: decision.ruleId, effect: decision.effect as "approve" | "confirm",
      tool: tool.name, toolVersion: tool.version, method: tool.method, title: preview.title,
      params: prepared.prepared.params, context: prepared.prepared.context ?? {}, preview,
      status: "proposed", edited: false, confirmed: false, attempts: 0, proposedAt: at,
      decideBy: new Date(at.getTime() + DECIDE_WITHIN_MS), month: monthKey(at),
    };
  }

  async function saveProposal(action: ActionRecord) {
    if (!(await conversationExists(action.conversationId))) return false;
    await store.propose(action);
    if (await conversationExists(action.conversationId)) return true;
    await store.dropUnexecuted(action.accountId, action.conversationId);
    return false;
  }

  /** What the person's card shows. */
  function publicAction(action: ActionRecord) {
    const tool = TOOL_BY_NAME.get(action.tool) as ActionTool | undefined;
    return {
      id: action._id, turnId: action.turnId, tool: action.tool, title: action.title, effect: action.effect, status: action.status,
      preview: action.preview, confirmPhrase: action.effect === "confirm" ? tool?.confirmPhrase ?? "CONFIRM" : null, approveLabel: tool?.approveLabel ?? null,
      editable: action.status === "proposed" ? (tool?.editable ?? []).filter(field => Object.hasOwn(action.params, field.name)).map(field => ({ ...field, value: action.params[field.name] ?? "" })) : [],
      decideBy: new Date(action.decideBy).toISOString(), outcome: action.outcome ?? null, error: action.error ?? null,
      canRetry: action.status === "approved" && canRunAgain(action, now()),
    };
  }

  /** Visible history: questions and answers, one bubble per turn, plus the cards of each turn. */
  async function history(conversationId: string) {
    const rows = (await messages.find({ conversationId }).sort({ seq: -1 }).limit(200).toArray()).sort((a: any, b: any) => a.seq - b.seq);
    const out: { turnId: string; role: "user" | "assistant" | "update"; text: string; at: string; rating?: string; followUps?: string[] }[] = [];
    for (const row of rows) {
      // Updates from the portal (e.g. a requested project is ready) show as their own line.
      if (row.role === "note" && row.visible === true) { out.push({ turnId: row.turnId, role: "update", text: row.text, at: new Date(row.createdAt).toISOString() }); continue; }
      if (row.role === "tool" || row.role === "note" || (row.role === "assistant" && !row.text)) continue;
      const last = out.at(-1);
      if (row.role === "assistant" && last?.role === "assistant" && last.turnId === row.turnId) { last.text = last.text ? `${last.text.trimEnd()}\n\n${row.text}` : row.text; continue; }
      out.push({ turnId: row.turnId, role: row.role, text: row.text, at: new Date(row.createdAt).toISOString() });
    }
    const latest = out.findLast(row => row.role === "assistant" || row.role === "user");
    const [actions, feedback, turn] = await Promise.all([
      store.forConversation(conversationId),
      feedbackRows.find({ conversationId }, { projection: { rating: 1 } }).toArray(),
      latest?.role === "assistant" ? turns.findOne({ _id: latest.turnId, conversationId, status: "done" }, { projection: { followUps: 1 } }) : null,
    ]);
    // The thumbs the person already gave, so they show again when the chat is reopened.
    const ratings = new Map<string, string>(feedback.map((row: any) => [String(row._id), String(row.rating)]));
    for (const row of out) if (row.role === "assistant" && ratings.has(row.turnId)) row.rating = ratings.get(row.turnId);
    if (latest?.role === "assistant" && turn?.followUps?.length) latest.followUps = turn.followUps;
    return { messages: out.slice(-60), actions: actions.map(publicAction) };
  }

  /** Replay finished turns, with fresh portal notes attached to the new question. */
  /** Where a card stands now, in words for the model. */
  function cardStatus(card: ActionRecord) {
    if (card.status === "executed") return `approved by the person, and the portal did it: ${plain(card.outcome || "done")}`;
    if (card.status === "approved") return "approved by the person; the portal is making the change";
    if (card.status === "failed") return `approved by the person, but the portal refused it: ${plain(card.error || "not done")}`;
    if (card.status === "rejected") return "declined by the person; nothing changed";
    if (card.status === "expired" || new Date(card.decideBy) <= now()) return "expired without a decision; nothing changed";
    return "waiting for the person to approve the card";
  }

  async function modelHistory(conversationId: string, questionSeq: number): Promise<NeutralMessage[]> {
    const [finished, earlierQuestions] = await Promise.all([
      turns.find({ conversationId, status: "done" }).sort({ createdAt: -1 }).limit(HISTORY_TURNS).toArray(),
      messages.find({ conversationId, role: "user", seq: { $lt: questionSeq } }).sort({ seq: -1 }).limit(1).toArray(),
    ]);
    const rows = (await messages.find({ conversationId, seq: { $lt: questionSeq }, $or: [
      { turnId: { $in: finished.map((row: any) => row._id) }, role: { $ne: "note" } },
      { role: "note", seq: { $gt: earlierQuestions[0]?.seq ?? 0 }, text: { $ne: NO_CARD_NOTE } },
    ] }).toArray()).sort((a: any, b: any) => a.seq - b.seq);
    const notes: NeutralMessage[] = rows.filter((row: any) => row.role === "note").map((row: any) => ({ role: "note", text: row.text }));
    // Older portal notes aren't replayed, so a card's result in an earlier turn is replaced by what
    // happened to it since: the model must never believe an approved or declined card still waits.
    const cards = await store.forConversation(conversationId);
    const cardNow = (turnId: string, content: string) => {
      const match = /^<tool_data>(.*)<\/tool_data>$/s.exec(content);
      if (!match) return content;
      let data: any;
      try { data = JSON.parse(match[1]!); } catch { return content; }
      if (data?.proposed !== true) return content;
      const card = cards.find(row => row.turnId === turnId && row.title === data.card);
      if (!card) return content;
      return `<tool_data>${safeJson({ ...data, status: cardStatus(card) })}</tool_data>`;
    };
    const transcript: NeutralMessage[] = rows.filter((row: any) => row.role !== "note").map((row: any): NeutralMessage => row.role === "user" ? { role: "user", text: row.text }
      : row.role === "assistant" ? { role: "assistant", text: row.text || "", toolCalls: row.toolCalls || [], provider: row.provider, raw: row.raw }
      : { role: "tool", results: (row.results || []).map((result: ToolResult) => {
        const content = cardNow(row.turnId, result.content);
        return { ...result, content: content.length > REPLAY_TOOL_CHARS ? `${content.slice(0, REPLAY_TOOL_CHARS)}…(cut)` : content };
      }) });
    return [...transcript, ...notes];
  }

  async function open(actor: Principal, params: Record<string, any>) {
    const settings = await readSettings();
    const context = await readContext(actor);
    const available = await availability(actor, context.stage, settings);
    const base = { available: available.ok, reason: available.reason, stage: context.stage, suggestionStage: context.suggestionStage, firstName: context.firstName, suggestions: SUGGESTIONS[context.suggestionStage], retentionDays: settings.retentionDays, voiceInput: settings.voiceInput, feedback: settings.feedback, speech: await speechMode(settings), speechAutoPlay: settings.speechAutoPlay };
    if (!available.ok) return { ...base, conversationId: null, messages: [], actions: [], remainingToday: 0 };
    const at = now(), expiresAt = new Date(at.getTime() + settings.retentionDays * 86_400_000);
    // A chat picked from the history list, the latest one, or a fresh one.
    let row = params.conversationId ? await ownConversation(actor, params.conversationId)
      : params.fresh === true ? null : (await conversations.find({ accountId: actor.id, applicationId: actor.applicationId }).sort({ updatedAt: -1 }).limit(1).toArray())[0];
    if (!row) {
      row = { _id: newId("ASTC"), accountId: actor.id, applicationId: actor.applicationId, seq: 0, createdAt: at, updatedAt: at, expiresAt };
      await conversations.insertOne(row);
    }
    await saveContext(row._id, context, at);
    // The account lock covers all chats, but only show it on the chat receiving the answer.
    const lock = await locks.findOne({ _id: actor.id });
    const running = Boolean(lock?.turnId && lock.conversationId === row._id && lock.until && new Date(lock.until) > at);
    const runningTurnId = running ? String(lock.turnId) : null;
    return { ...base, conversationId: row._id, ...(await history(row._id)), remainingToday: Math.max(0, settings.dailyLimit - await usedToday(actor)), running, runningTurnId };
  }

  async function send(actor: Principal, params: Record<string, any>, push: PushEvent) {
    const text = typeof params.text === "string" ? params.text.trim() : "";
    if (!text) throw new DomainError("INVALID_REQUEST", "Type a question.");
    if (text.length > MAX_TEXT) throw new DomainError("INVALID_REQUEST", `Keep your question under ${MAX_TEXT} characters.`);
    const conversation = await ownConversation(actor, params.conversationId);
    const settings = await readSettings();
    const at = now();
    let context: PersonContext = { text: conversation.context, hash: conversation.contextHash, stage: conversation.stage, suggestionStage: conversation.suggestionStage, firstName: "" };
    if (!conversation.contextAt || at.getTime() - new Date(conversation.contextAt).getTime() > CONTEXT_FRESH_MS || !context.text || !context.suggestionStage) {
      context = await readContext(actor);
      await saveContext(conversation._id, context, at);
    }
    const available = await availability(actor, context.stage, settings);
    if (!available.ok) throw new DomainError("SERVICE_UNAVAILABLE", available.reason!);
    const spent = Number((await usage.findOne({ _id: personMonth(actor.id, at) }))?.costMicros || 0);
    if (spent >= settings.personMonthlyUsd * 1_000_000) throw new DomainError("RATE_LIMITED", "You've used this month's assistant allowance. It resets on the 1st; the portal has everything in the meantime.");
    const release = await reserveQuestion(actor, settings.dailyLimit, at);
    const turnId = newId("ASTT");
    if (!(await lockAccount(actor.id, turnId, conversation._id, at))) {
      await release();
      throw new DomainError("CONFLICT", "Wait for the current answer to finish, or stop it.");
    }
    const expiresAt = new Date(at.getTime() + settings.retentionDays * 86_400_000);
    const testAccount = (await applications.findOne({ _id: actor.applicationId }, { projection: { test: 1 } }))?.test === true;
    await turns.insertOne({
      _id: turnId, conversationId: conversation._id, accountId: actor.id, applicationId: actor.applicationId, test: testAccount,
      agent: { ...AGENT }, model: settings.model, provider: model!.provider, promptHash: INSTRUCTIONS_HASH, policyVersion: POLICY_VERSION, toolVersions: TOOL_VERSIONS,
      contextHash: context.hash, stage: context.stage, status: "running", toolCalls: [], proposals: [], usage: emptyUsage(), costMicros: 0,
      month: monthKey(at), createdAt: at, expiresAt,
    });
    const base = { conversationId: conversation._id, accountId: actor.id, applicationId: actor.applicationId!, turnId, expiresAt };
    const questionSeq = await saveMessage(base, { role: "user", text });
    if (questionSeq === null) {
      await Promise.all([release(), locks.updateOne({ _id: actor.id, turnId }, { $set: { turnId: null } })]);
      throw new DomainError("NOT_FOUND", "This chat has ended. Start a new one.");
    }
    if (!conversation.title) {
      const title = await firstQuestionTitle(conversation._id);
      if (title) await conversations.updateOne({ _id: conversation._id }, { $set: { title } }).catch(() => undefined);
    }
    const controller = new AbortController();
    running.set(turnId, { controller, accountId: actor.id, conversationId: conversation._id });
    const prior = await modelHistory(conversation._id, questionSeq);
    void runTurn({ actor, settings, context, turnId, conversationId: conversation._id, prior, text, push, save: async row => { await saveMessage(base, row); }, controller, startedAt: at, expiresAt, testAccount })
      .catch(error => logError(error, { turnId }))
      .finally(async () => {
        running.delete(turnId);
        await locks.updateOne({ _id: actor.id, turnId }, { $set: { turnId: null } }).catch(() => undefined);
        await conversations.updateOne({ _id: conversation._id }, { $set: { updatedAt: now(), expiresAt } }).catch(() => undefined);
      });
    return { turnId };
  }

  async function runTurn({ actor, settings, context, turnId, conversationId, prior, text, push, save, controller, startedAt, expiresAt, testAccount }: {
    actor: Principal; settings: AssistantSettings; context: PersonContext; turnId: string; conversationId: string; prior: NeutralMessage[]; text: string;
    push: PushEvent; save: (row: Record<string, unknown>) => Promise<void>; controller: AbortController; startedAt: Date; expiresAt: Date; testAccount: boolean;
  }) {
    const offered = toolsFor(context.stage);
    const tools = TOOLS.filter(tool => offered.has(tool.name)).map(tool => ({
      name: tool.name, inputSchema: tool.inputSchema,
      description: tool.kind === "action" ? `${tool.description} Nothing changes until the person approves the card${tool.confirmPhrase ? ` and types ${tool.confirmPhrase}` : ""}.` : tool.description,
    }));
    const conversation: NeutralMessage[] = [...prior, { role: "user", text }];
    const calls: Omit<ToolRun, "content">[] = [];
    const proposals: string[] = [];
    // Tool calls of one step run together, so the limits are reserved before any of them starts.
    let lookupsStarted = 0, proposalsStarted = 0;
    let total = emptyUsage(), cost = 0, firstTextMs: number | null = null, answer = "", region: string | null = null, modelName = settings.model;
    let status: "done" | "failed" | "cancelled" = "done", failure: string | null = null;
    let correctedCardClaim = false, correctionText = false, answered = false;
    const safePush: PushEvent = (event, data) => { try { push(event, { turnId, ...data }); } catch { /* the socket closed; the answer is still saved */ } };

    /** A change the model asked for: prepared and shown to the person as a card. Nothing runs. */
    async function propose(call: ToolCall): Promise<ToolResult> {
      const started = now().getTime(), tool = TOOL_BY_NAME.get(call.name)!;
      const record = (ok: boolean, ruleId: string, effect: ToolRun["effect"], error?: string) => { calls.push({ tool: call.name, version: tool.version, ruleId, effect, ok, ms: now().getTime() - started, ...(error ? { error } : {}) }); };
      if (proposalsStarted >= MAX_PROPOSALS) { record(false, "limit.proposals", "approve", "limit"); return { id: call.id, content: safeJson({ error: "Too many changes at once. Propose the rest after these are approved." }), isError: true }; }
      proposalsStarted++;
      try {
        const prepared = await runner.prepareAction({ agent: AGENT, name: call.name, input: call.input, actor, stage: context.stage });
        const at = now();
        const action = newProposal(prepared, actor, at, {
          conversationId, turnId, test: testAccount, stage: context.stage, model: modelName, promptHash: INSTRUCTIONS_HASH, keepUntil: expiresAt,
        });
        if (!(await saveProposal(action))) return { id: call.id, content: safeJson({ error: "This chat was deleted." }), isError: true };
        await countActions(at, { proposed: 1 });
        proposals.push(action._id);
        record(true, prepared.decision.ruleId, prepared.decision.effect);
        safePush("assistant.approval", { action: publicAction(action) });
        return { id: call.id, content: `<tool_data>${safeJson({ proposed: true, status: "waiting for the person to approve the card", card: prepared.preview.title, needsTypedConfirmation: action.effect === "confirm" })}</tool_data>` };
      } catch (error) {
        const decisionRule = POLICY_RULES.find(rule => rule.tool === call.name);
        record(false, decisionRule?.id ?? "default.deny", decisionRule?.effect ?? "deny", error instanceof DomainError ? error.code : "failed");
        return { id: call.id, content: safeJson({ error: error instanceof DomainError ? error.message : "That can't be prepared right now." }), isError: true };
      }
    }

    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        let stepText = false;
        const result = await model!.respond({
          model: settings.model, instructions: INSTRUCTIONS, context: context.text, messages: conversation, tools,
          maxTokens: MAX_OUTPUT_TOKENS, effort: settings.effort, signal: controller.signal,
          onText: delta => {
            if (firstTextMs === null) firstTextMs = now().getTime() - startedAt.getTime();
            // Text after a lookup starts a new paragraph, as it does in the saved history.
            if (!stepText && answer) { answer = answer.trimEnd(); delta = "\n\n" + delta; }
            stepText = true; answer += delta; if (correctedCardClaim) correctionText = true; safePush("assistant.text", { delta });
          },
        });
        total = addUsage(total, result.usage);
        cost += costMicros(result.model || settings.model, result.usage);
        region = result.region ?? region; modelName = result.model || modelName;
        conversation.push({ role: "assistant", text: result.text, toolCalls: result.toolCalls, provider: result.provider, raw: result.raw });
        await save({ role: "assistant", text: result.text, toolCalls: result.toolCalls, provider: result.provider, raw: result.raw });
        if (result.stop === "refusal") { const note = "I can't help with that one."; answer += note; safePush("assistant.text", { delta: note }); break; }
        if (result.stop !== "tool_use" || !result.toolCalls.length) {
          if (result.stop === "max_tokens") { answer += "…"; safePush("assistant.text", { delta: "…" }); }
          // The answer says a card is ready, but none was prepared in this turn and none is waiting from before.
          if (result.stop === "end" && !correctedCardClaim && !proposals.length && step < MAX_STEPS - 1 && CLAIMS_CARD.test(result.text)
            && !(await store.forConversation(conversationId)).some(action => action.status === "proposed")) {
            correctedCardClaim = true;
            conversation.push({ role: "note", text: NO_CARD_NOTE });
            await save({ role: "note", text: NO_CARD_NOTE });
            continue;
          }
          answered = result.stop === "end";
          break;
        }
        const lastStep = step === MAX_STEPS - 1;
        const results: ToolResult[] = await Promise.all(result.toolCalls.map(async (call: ToolCall): Promise<ToolResult> => {
          const tool = TOOL_BY_NAME.get(call.name);
          // Every tool call gets an answer, even past the limits, so the saved chat stays valid.
          if (lastStep || lookupsStarted >= MAX_TOOL_CALLS) return { id: call.id, content: safeJson({ error: "Too many lookups for one question. Answer with what you have." }), isError: true };
          lookupsStarted++;
          if (tool?.kind === "action") return propose(call);
          safePush("assistant.tool_start", { callId: call.id, title: tool?.title ?? "Checking the portal" });
          const run = await runner.runTool({ agent: AGENT, name: call.name, input: call.input, actor, stage: context.stage });
          const { content, ...record } = run;
          calls.push(record);
          safePush("assistant.tool_end", { callId: call.id, ok: run.ok });
          return { id: call.id, content, ...(run.ok ? {} : { isError: true }) };
        }));
        conversation.push({ role: "tool", results });
        await save({ role: "tool", results });
        if (lastStep) {
          const note = (answer ? "\n\n" : "") + "I couldn't finish looking that up. Try asking a narrower question.";
          answer += note; safePush("assistant.text", { delta: note });
        }
      }
    } catch (error) {
      // Tokens the provider already counted before the call stopped are billed: add them to the budget.
      if (error instanceof ModelError && error.usage) { total = addUsage(total, error.usage); cost += costMicros(settings.model, error.usage); }
      if (controller.signal.aborted) status = "cancelled";
      else {
        status = "failed";
        failure = error instanceof ModelError ? error.message : "Something went wrong.";
        if (!(error instanceof ModelError)) logError(error, { turnId });
      }
    }
    // Corrected, yet still no card and nothing said about it: say so plainly rather than leave the claim standing.
    if (correctedCardClaim && !proposals.length && !correctionText && status === "done") {
      const note = "\n\nNo card was prepared for that. Please ask again.";
      answer += note; safePush("assistant.text", { delta: note });
    }
    const finishedAt = now();
    const totalMs = finishedAt.getTime() - startedAt.getTime();
    const followUps = status === "done" && answered && answer.trim() && !proposals.length ? followUpsFor(calls, context.suggestionStage) : [];
    await turns.updateOne({ _id: turnId }, { $set: { status, error: failure, toolCalls: calls, proposals, usage: total, costMicros: cost, model: modelName, region, firstTextMs, totalMs, finishedAt, ...(followUps.length ? { followUps } : {}), ...(correctedCardClaim ? { correctedCardClaim: true } : {}) } });
    await usage.updateOne({ _id: monthKey(startedAt) }, { $inc: { costMicros: cost, turns: 1, inputTokens: total.inputTokens, outputTokens: total.outputTokens, cacheReadTokens: total.cacheReadTokens, cacheWriteTokens: total.cacheWriteTokens, ...(status === "failed" ? { failed: 1 } : {}) }, $set: { updatedAt: finishedAt } }, { upsert: true });
    // What this person spent this month (their own allowance), kept a little past the month.
    if (cost) await usage.updateOne({ _id: personMonth(actor.id, startedAt) }, { $inc: { costMicros: cost }, $setOnInsert: { accountId: actor.id, expiresAt: new Date(startedAt.getTime() + 40 * 86_400_000) } }, { upsert: true });
    safePush("assistant.done", { status, text: answer, followUps, ...(failure ? { error: `${failure} Please try again in a moment.` } : {}) });
  }

  /** Tells the model, next time, what happened to a card. Portal facts, not instructions. */
  async function note(action: ActionRecord, text: string) {
    const conversation = await conversations.findOne({ _id: action.conversationId }, { projection: { expiresAt: 1 } });
    if (!conversation) return;
    await saveMessage({ conversationId: action.conversationId, accountId: action.accountId, applicationId: action.applicationId!, turnId: action.turnId, expiresAt: conversation.expiresAt ?? action.keepUntil }, { role: "note", text: plain(text), actionId: action._id });
  }

  const owner = (actor: Principal & { applicationId: string }) => ({ accountId: actor.id, applicationId: actor.applicationId });

  /** Prepares the same editable staff-message card directly from the help menu. */
  async function help(actor: Principal & { applicationId: string }, params: Record<string, any>) {
    const input = helpDraft(params.kind, params.context);
    const [conversation, stage, settings] = await Promise.all([ownConversation(actor, params.conversationId), stageOf(actor), readSettings()]);
    const available = await availability(actor, stage, settings);
    if (!available.ok && available.code !== "budget") throw new DomainError("SERVICE_UNAVAILABLE", available.reason!);
    const [prepared, application] = await Promise.all([
      runner.prepareAction({ agent: AGENT, name: "ask_staff", input, actor, stage }),
      applications.findOne({ _id: actor.applicationId }, { projection: { test: 1 } }),
    ]);
    const at = now(), expiresAt = new Date(at.getTime() + settings.retentionDays * 86_400_000);
    const action = newProposal(prepared, actor, at, {
      conversationId: conversation._id, turnId: newId("ASTH"), stage, test: application?.test === true,
      model: null, promptHash: null, keepUntil: expiresAt,
    });
    if (!(await saveProposal(action))) throw new DomainError("NOT_FOUND", "This chat has ended. Start a new one.");
    await countActions(at, { proposed: 1 });
    await conversations.updateOne({ _id: conversation._id }, { $set: { updatedAt: at, expiresAt, helpTitle: input.subject } });
    return { action: publicAction(action) };
  }

  /** Characters the provider read aloud this month (all accounts). */
  const speechUsed = async (at: Date) => Number((await usage.findOne({ _id: monthKey(at) }))?.speechChars || 0);
  /** "cloud" when the provider's voice is on, set up and under this month's limit; otherwise the browser's voices. */
  async function speechMode(settings: AssistantSettings) {
    if (settings.speechProvider !== "elevenlabs" || !speech) return "browser";
    return await speechUsed(now()) < settings.speechMonthlyChars ? "cloud" : "browser";
  }

  /**
   * Read aloud in the provider's voice: MP3 audio of one of the person's own finished answers, as
   * plain text. Saved with the chat, so playing it again costs nothing.
   */
  async function speak(actor: Principal & { applicationId: string }, params: Record<string, any>) {
    const settings = await readSettings();
    if (settings.speechProvider !== "elevenlabs" || !speech) throw new DomainError("FORBIDDEN", "Read aloud uses your browser's voices.");
    const turn = await turns.findOne({ _id: str(params.turnId, 80), accountId: actor.id, applicationId: actor.applicationId });
    if (!turn || turn.status !== "done" || !(await conversationExists(turn.conversationId))) throw new DomainError("NOT_FOUND", "That answer can't be read aloud.");
    const _id = `${turn._id}:${settings.speechVoiceId}:${settings.speechModel}`;
    const cached = await speechRows.findOne({ _id, accountId: actor.id });
    if (cached?.audio) return { audio: String(cached.audio), mime: "audio/mpeg" };
    const rows = (await messages.find({ conversationId: turn.conversationId, turnId: turn._id, role: "assistant" }).toArray()).sort((a: any, b: any) => a.seq - b.seq);
    const text = speechText(rows.map((row: any) => row.text || "").filter(Boolean).join("\n\n"));
    if (!text) throw new DomainError("NOT_FOUND", "That answer has nothing to read aloud.");
    const at = now();
    if (await speechUsed(at) + text.length > settings.speechMonthlyChars) throw new DomainError("RATE_LIMITED", "This month's read-aloud voice allowance is used up.");
    let audio: Uint8Array;
    try {
      audio = await speech.speak({ text, voiceId: settings.speechVoiceId, model: settings.speechModel });
    } catch (error) {
      logError(error, { turnId: turn._id, speech: true });
      throw new DomainError("SERVICE_UNAVAILABLE", error instanceof SpeechError ? error.message : "The voice service couldn't read that.");
    }
    await usage.updateOne({ _id: monthKey(at) }, { $inc: { speechChars: text.length, speechRequests: 1 }, $set: { updatedAt: at } }, { upsert: true });
    const encoded = Buffer.from(audio).toString("base64");
    // Saved only while the chat exists; a deletion meanwhile leaves nothing behind.
    if (await conversationExists(turn.conversationId)) {
      await speechRows.updateOne({ _id }, { $set: { accountId: actor.id, applicationId: actor.applicationId, conversationId: turn.conversationId, turnId: turn._id, audio: encoded, chars: text.length, createdAt: at, expiresAt: turn.expiresAt ?? new Date(at.getTime() + settings.retentionDays * 86_400_000) } }, { upsert: true });
      if (!(await conversationExists(turn.conversationId))) await speechRows.deleteMany({ _id });
    }
    return { audio: encoded, mime: "audio/mpeg" };
  }

  /**
   * A short sample of a voice for admins choosing one in Settings → Assistant. Each voice and model
   * is generated once and kept, so listening again costs nothing. It holds no personal data.
   */
  async function voicePreview(params: Record<string, any>) {
    if (!speech) throw new DomainError("SERVICE_UNAVAILABLE", "No ElevenLabs key is set on the server (ELEVENLABS_API_KEY).");
    if (!isVoiceId(params.voiceId)) throw new DomainError("INVALID_REQUEST", "Enter a 20-character ElevenLabs voice ID.");
    const model = (SPEECH_MODELS as readonly string[]).includes(params.model) ? String(params.model) : SPEECH_MODELS[0];
    const _id = `preview:${params.voiceId}:${model}`;
    const cached = await speechRows.findOne({ _id });
    if (cached?.audio) return { audio: String(cached.audio), mime: "audio/mpeg", cached: true };
    let audio: Uint8Array;
    try {
      audio = await speech.speak({ text: PREVIEW_TEXT, voiceId: params.voiceId, model });
    } catch (error) {
      const message = error instanceof SpeechError ? error.message : "The voice service couldn't make a sample.";
      // ElevenLabs' free plan can't use library voices through the API: say so plainly.
      throw new DomainError("SERVICE_UNAVAILABLE", /paid_plan_required|Free users cannot use library voices/.test(message) ? "This voice needs a paid ElevenLabs plan. Voices marked \"works on the free plan\" can be used now." : message);
    }
    const at = now();
    await usage.updateOne({ _id: monthKey(at) }, { $inc: { speechChars: PREVIEW_TEXT.length, speechPreviews: 1 }, $set: { updatedAt: at } }, { upsert: true });
    const encoded = Buffer.from(audio).toString("base64");
    await speechRows.updateOne({ _id }, { $set: { audio: encoded, preview: true, chars: PREVIEW_TEXT.length, createdAt: at, expiresAt: new Date(at.getTime() + 180 * 86_400_000) } }, { upsert: true });
    return { audio: encoded, mime: "audio/mpeg", cached: false };
  }

  /** The person approves a card. Runs the change exactly once, as them. */
  async function approve(actor: Principal & { applicationId: string }, params: Record<string, any>) {
    const id = str(params.actionId, 80), at = now();
    let action = await store.get(id, owner(actor));
    if (!action || !(await conversationExists(action.conversationId))) throw new DomainError("NOT_FOUND", "That change isn't available any more.");
    if (Number(action.sessionVersion) !== Number(actor.sessionVersion || 0)) throw new DomainError("FORBIDDEN", "This card was prepared before a sign-in change on your account. Ask the assistant again.");
    if (action.status === "executed" || action.status === "failed") return { action: publicAction(action) };
    if (action.status === "rejected") throw new DomainError("CONFLICT", "You declined this change.");
    if (action.status === "expired" || (action.status === "proposed" && new Date(action.decideBy) <= at)) {
      await expireCards(at);
      throw new DomainError("CONFLICT", "This card has expired. Ask the assistant again, so it uses your latest details.");
    }
    const tool = TOOL_BY_NAME.get(action.tool);
    if (!tool || tool.kind !== "action") throw new DomainError("CONFLICT", "The assistant can no longer do this.");
    if (action.status === "proposed") {
      if (action.effect === "confirm") {
        const phrase = tool.confirmPhrase ?? "CONFIRM";
        if (str(params.typedText, 40).toUpperCase() !== phrase) throw new DomainError("INVALID_REQUEST", `Type ${phrase} to confirm.`);
      }
      const { params: finalParams, edited } = applyEdits(tool, action.params, params.edits);
      const preview = edited ? tool.preview(finalParams, action.context) : action.preview;
      const approved = await store.approve(id, owner(actor), { params: finalParams, preview, edited, confirmed: action.effect === "confirm", at, runUntil: new Date(at.getTime() + RUN_LEASE_MS) });
      if (!approved) {
        // Another tab or a double click got there first.
        const current = await store.get(id, owner(actor));
        if (current?.status === "approved" || current?.status === "executed" || current?.status === "failed") return { action: publicAction(current) };
        throw new DomainError("CONFLICT", "This card can't be approved any more. Ask the assistant again.");
      }
      action = approved;
    } else {
      // Approved earlier. Too late to retry: the person checks the portal and asks again.
      if (!withinRetryWindow(action, at)) {
        await store.markFailed(id, "This couldn't be confirmed in time. Check the portal, and ask the assistant again if it isn't done.", at);
        await countActions(at, { failed: 1 });
        return { action: publicAction((await store.get(id, owner(actor)))!) };
      }
      // Still running (another tab, a double click), or another retry got there first: don't start it twice.
      if (!canRunAgain(action, at) || !(await store.claimRun(id, at, new Date(at.getTime() + RUN_LEASE_MS)))) return { action: publicAction(action) };
    }
    if (!(await conversationExists(action.conversationId))) throw new DomainError("NOT_FOUND", "That change isn't available any more.");
    // Approved (now, or earlier and interrupted): run it with the action's own idempotency key.
    let link: { label: string; url: string } | null = null;
    try {
      const { result } = await runner.runApproved({ agent: AGENT, name: action.tool, params: action.params, actor, stage: await stageOf(actor), key: action._id });
      const outcome = tool.outcome(result, action.params, action.context);
      // A private link goes to this response only: never stored, never in the note the model reads.
      link = tool.link?.(result) ?? null;
      await store.markExecuted(id, outcome, now());
      await countActions(now(), { executed: 1, edited: action.edited ? 1 : 0 });
      await note(action, `The person approved "${action.title}". The portal did it: ${outcome}`);
      if (recordAction) void recordAction(actor, action.method, action.params).catch(() => undefined);
    } catch (error) {
      if (!(error instanceof DomainError)) {
        logError(error, { actionId: id });
        await store.noteAttempt(id, "We couldn't confirm this went through.");
        throw new DomainError("SERVICE_UNAVAILABLE", "We couldn't confirm this went through. Try again: it won't be done twice.");
      }
      if (TEMPORARY.has(error.code)) {
        // "Not now" from the portal: keep the card approved so the person can try again.
        await store.noteAttempt(id, error.message);
        throw error;
      }
      await store.markFailed(id, error.message, now());
      await countActions(now(), { failed: 1 });
      await note(action, `The person approved "${action.title}", but the portal refused it: ${error.message}`);
    }
    return { action: publicAction((await store.get(id, owner(actor)))!), ...(link ? { link } : {}) };
  }

  async function reject(actor: Principal & { applicationId: string }, params: Record<string, any>) {
    const id = str(params.actionId, 80);
    const action = await store.reject(id, owner(actor), now());
    if (!action) {
      const current = await store.get(id, owner(actor));
      if (!current) throw new DomainError("NOT_FOUND", "That change isn't available any more.");
      return { action: publicAction(current) };
    }
    await note(action, `The person declined "${action.title}". It was not done.`);
    await countActions(now(), { rejected: 1 });
    return { action: publicAction(action) };
  }

  /**
   * News from elsewhere in the portal for the person's latest chat, e.g. how a project they asked
   * for is going. Shown as an update line, and the model reads it next time as a portal note.
   */
  async function postUpdate(applicationId: string, text: string) {
    const conversation = (await conversations.find({ applicationId }).sort({ updatedAt: -1 }).limit(1).toArray())[0];
    if (!conversation) return;
    const turn = (await turns.find({ conversationId: conversation._id, status: "done" }).sort({ createdAt: -1 }).limit(1).toArray())[0];
    if (!turn) return;
    await saveMessage({ conversationId: conversation._id, accountId: conversation.accountId, applicationId, turnId: turn._id, expiresAt: conversation.expiresAt }, { role: "note", visible: true, text: plain(str(text, 600)) });
  }

  /**
   * Thumbs up or down on one of the person's own answers, with an optional reason and comment for
   * a thumbs-down. One per answer; giving it again replaces it, and an empty rating removes it. The
   * question is kept with it only when the person writes a comment, so staff see what went wrong.
   */
  async function feedback(actor: Principal & { applicationId: string }, params: Record<string, any>) {
    const settings = await readSettings();
    if (!settings.feedback) throw new DomainError("FORBIDDEN", "Feedback is switched off.");
    const turn = await turns.findOne({ _id: str(params.turnId, 80), accountId: actor.id, applicationId: actor.applicationId });
    if (!turn || turn.status !== "done" || !(await conversationExists(turn.conversationId))) throw new DomainError("NOT_FOUND", "That answer can't be rated.");
    if (params.rating === null || params.rating === "") {
      await feedbackRows.deleteMany({ _id: turn._id, accountId: actor.id });
      return { rating: null };
    }
    if (params.rating !== "up" && params.rating !== "down") throw new DomainError("INVALID_REQUEST", "Choose thumbs up or thumbs down.");
    const reason = params.rating === "down" && FEEDBACK_REASONS.includes(params.reason) ? params.reason : null;
    const comment = params.rating === "down" ? str(params.comment, MAX_FEEDBACK_COMMENT) : "";
    let question = "";
    if (comment) question = str((await messages.findOne({ conversationId: turn.conversationId, turnId: turn._id, role: "user" }, { projection: { text: 1 } }))?.text, 300);
    const at = now();
    await feedbackRows.updateOne({ _id: turn._id }, {
      $set: { accountId: actor.id, applicationId: actor.applicationId, conversationId: turn.conversationId, test: Boolean(turn.test), rating: params.rating, reason, comment, question, month: monthKey(at), updatedAt: at, expiresAt: turn.expiresAt ?? new Date(at.getTime() + settings.retentionDays * 86_400_000) },
      $setOnInsert: { createdAt: at },
    }, { upsert: true });
    if (!(await conversationExists(turn.conversationId))) {
      await feedbackRows.deleteMany({ _id: turn._id, accountId: actor.id });
      throw new DomainError("NOT_FOUND", "That answer can't be rated.");
    }
    return { rating: params.rating, reason, comment };
  }

  /**
   * The person's chats for this application, newest first, for the history list: id, title and
   * when it was last used. A staff draft gives a chat a title until it has a first question.
   */
  async function listChats(actor: Principal & { applicationId: string }) {
    const rows = await conversations.find({
      accountId: actor.id, applicationId: actor.applicationId,
      $or: [{ seq: { $gt: 0 } }, { helpTitle: { $exists: true } }],
    }, { projection: { title: 1, helpTitle: 1, updatedAt: 1, createdAt: 1 } }).sort({ updatedAt: -1 }).limit(50).toArray();
    const chats = [];
    for (const row of rows) {
      let title = row.title as string | undefined;
      // Chats from before titles were kept: the first question.
      if (!title) title = await firstQuestionTitle(row._id) || row.helpTitle;
      if (title) chats.push({ id: row._id, title, updatedAt: new Date(row.updatedAt ?? row.createdAt).toISOString() });
    }
    return { chats };
  }

  /** Deletes one chat, like "Delete my chats" does for all of them. */
  async function deleteChat(actor: Principal & { applicationId: string }, params: Record<string, any>) {
    const conversation = await ownConversation(actor, params.conversationId);
    for (const turn of running.values()) if (turn.accountId === actor.id && turn.conversationId === conversation._id) turn.controller.abort();
    const filter = { conversationId: conversation._id, accountId: actor.id };
    // Remove the parent first so writers can detect deletion before leaving more chat data.
    await conversations.deleteMany({ _id: conversation._id, accountId: actor.id });
    const [deletedMessages, cards] = await Promise.all([
      messages.deleteMany(filter),
      store.dropUnexecuted(actor.id, conversation._id),
      store.redactRetained(actor.id, conversation._id),
      feedbackRows.deleteMany(filter),
      speechRows.deleteMany(filter),
    ]);
    return { removed: { messages: deletedMessages.deletedCount, cards } };
  }

  /** Answer quality for a month: thumbs counts, reasons, and the latest thumbs-down with a comment (no other chat text). */
  async function feedbackSummary(month: string) {
    const rows = await feedbackRows.find({ month }).sort({ updatedAt: -1 }).limit(5000).toArray();
    const reasons = Object.fromEntries(FEEDBACK_REASONS.map(reason => [reason, rows.filter((row: any) => row.rating === "down" && row.reason === reason).length]));
    return {
      up: rows.filter((row: any) => row.rating === "up").length,
      down: rows.filter((row: any) => row.rating === "down").length,
      reasons,
      recent: rows.filter((row: any) => row.rating === "down" && row.comment).slice(0, 20).map((row: any) => ({ at: new Date(row.updatedAt).toISOString(), reason: row.reason, comment: row.comment, question: row.question || "", test: Boolean(row.test) })),
    };
  }

  async function stats(params: Record<string, any>) {
    const month = /^\d{4}-\d{2}$/.test(String(params.month || "")) ? String(params.month) : monthKey(now());
    const settings = await readSettings();
    const [spend, rows] = await Promise.all([usage.findOne({ _id: month }), turns.find({ month }).sort({ createdAt: -1 }).limit(5000).toArray()]);
    // Response times from real accounts; while there are none yet, from test accounts (and said so).
    const real = rows.filter((row: any) => !row.test), timingRows = real.length ? real : rows;
    const timed = timingRows.filter((row: any) => typeof row.firstTextMs === "number").map((row: any) => row.firstTextMs).sort((a: number, b: number) => a - b);
    const pct = (p: number) => timed.length ? timed[Math.min(timed.length - 1, Math.floor(p * timed.length))] : null;
    const toolCounts: Record<string, number> = {};
    for (const row of rows) for (const call of row.toolCalls || []) toolCounts[call.tool] = (toolCounts[call.tool] || 0) + 1;
    const counted = (spend?.actions ?? {}) as Record<string, number>;
    const actions = Object.fromEntries(["proposed", "executed", "failed", "rejected", "expired", "edited"].map(name => [name, Number(counted[name] || 0)]));
    return {
      month, configured: Boolean(model), settings,
      spendUsd: dollars(Number(spend?.costMicros || 0)), budgetUsd: settings.monthlyBudgetUsd,
      questions: rows.length, testQuestions: rows.length - real.length, people: new Set(rows.map((row: any) => row.accountId)).size,
      failed: rows.filter((row: any) => row.status === "failed").length, cancelled: rows.filter((row: any) => row.status === "cancelled").length,
      firstWordMs: { median: pct(0.5), p95: pct(0.95), from: real.length ? "real" : rows.length ? "test" : "none" },
      deniedLookups: rows.reduce((sum: number, row: any) => sum + (row.toolCalls || []).filter((call: any) => call.effect === "deny").length, 0),
      toolCounts, actions, regions: [...new Set(rows.map((row: any) => row.region).filter(Boolean))],
      feedback: await feedbackSummary(month),
      speech: { provider: settings.speechProvider, configured: Boolean(speech), chars: Number(spend?.speechChars || 0), requests: Number(spend?.speechRequests || 0), limit: settings.speechMonthlyChars, voices: SPEECH_VOICES, models: SPEECH_MODELS },
      agent: AGENT, policyVersion: POLICY_VERSION, promptHash: INSTRUCTIONS_HASH, policy: POLICY_RULES,
    };
  }

  async function saveSettings(actor: Principal, params: Record<string, any>) {
    const current = await readSettings();
    if (Number(params.revision) !== current.revision) throw new DomainError("CONFLICT", "Someone else changed these settings. Reload and try again.");
    const next = normalizeSettings({ ...current, ...params, revision: current.revision + 1 });
    await settingsRows.updateOne({ _id: "assistant", $or: [{ revision: current.revision }, { revision: { $exists: false } }] }, { $set: { ...next, updatedAt: now(), updatedBy: actor.id } }, { upsert: true });
    await auditEvent(audit, actor, "assistant.settings.saved", "assistant", { mode: next.mode, stages: next.stages, model: next.model, monthlyBudgetUsd: next.monthlyBudgetUsd, dailyLimit: next.dailyLimit, retentionDays: next.retentionDays, personMonthlyUsd: next.personMonthlyUsd, voiceInput: next.voiceInput, feedback: next.feedback, speechProvider: next.speechProvider, speechVoiceId: next.speechVoiceId, speechModel: next.speechModel, speechMonthlyChars: next.speechMonthlyChars, speechAutoPlay: next.speechAutoPlay });
    return next;
  }

  async function execute_(method: string, params: Record<string, any>, actor: Principal | null, push?: PushEvent): Promise<any> {
    if (ADMIN_METHODS.has(method)) {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Internship admin access is required.");
      if (method === "assistantSettings.get") return { settings: await readSettings(), configured: Boolean(model), models: Object.keys(PRICES), speech: { configured: Boolean(speech), voices: SPEECH_VOICES, models: SPEECH_MODELS } };
      if (method === "assistantSettings.save") return saveSettings(actor!, params);
      if (method === "assistant.voicePreview") return voicePreview(params);
      return stats(params);
    }
    const me = person(actor);
    // Cheap check for the portal's button: settings, test account and stage, without reading the person's data.
    if (method === "assistant.status") return { available: (await availability(me, await stageOf(me), await readSettings())).ok };
    if (method === "assistant.open") return open(me, params);
    if (method === "assistant.send") {
      if (!push) throw new DomainError("INVALID_REQUEST", "Open the assistant in the portal to ask a question.");
      return send(me, params, push);
    }
    if (method === "assistant.approve") {
      // The assistant must still be on for this person: switching it off stops pending cards too.
      const available = await availability(me, await stageOf(me), await readSettings());
      // (A spent budget doesn't block it: approving costs no AI credit.)
      if (!available.ok && available.code !== "budget") throw new DomainError("SERVICE_UNAVAILABLE", available.reason!);
      return approve(me, params);
    }
    if (method === "assistant.reject") return reject(me, params);
    if (method === "assistant.cancel") {
      const turn = running.get(str(params.turnId, 80));
      if (turn && turn.accountId === me.id) turn.controller.abort();
      return { stopping: Boolean(turn && turn.accountId === me.id) };
    }
    if (method === "assistant.history") return history((await ownConversation(me, params.conversationId))._id);
    if (method === "assistant.feedback") return feedback(me, params);
    if (method === "assistant.speak") return speak(me, params);
    if (method === "assistant.help") return help(me, params);
    if (method === "assistant.list") return listChats(me);
    if (method === "assistant.delete") return deleteChat(me, params);
    // assistant.forget: the person deletes all their chats. Turn records hold no chat text (only
    // what produced each answer, tokens and timings); they stay until they expire, so the daily
    // limit still counts today's questions. Changes that were made stay as the record of what was done.
    for (const turn of running.values()) if (turn.accountId === me.id) turn.controller.abort();
    const filter = { accountId: me.id };
    const deleted = await conversations.deleteMany(filter);
    const [deletedMessages, cards] = await Promise.all([
      messages.deleteMany(filter), store.dropUnexecuted(me.id), store.redactRetained(me.id), feedbackRows.deleteMany(filter), speechRows.deleteMany(filter),
    ]);
    return { removed: { conversations: deleted.deletedCount, messages: deletedMessages.deletedCount, cards } };
  }

  return {
    initialize,
    supports: (method: string) => METHODS.has(method) || ADMIN_METHODS.has(method),
    /** `push` is the person's socket; only `assistant.send` needs it. */
    execute: execute_,
    /** Posts news for the person's latest chat (see postUpdate). */
    postUpdate,
    /** Upkeep, every minute: cards nobody decided on expire. */
    maintain: async () => { await expireCards(now()); },
    /** Ends the answers this server is writing (shutdown). */
    stopAll: () => { for (const turn of running.values()) turn.controller.abort(); },
  };
}
export type Assistant = ReturnType<typeof createAssistant>;
