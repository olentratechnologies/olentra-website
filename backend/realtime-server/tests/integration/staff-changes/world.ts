import { randomUUID } from "node:crypto";
import { createStaffChanges, type SessionKey } from "../../../src/modules/staff-access/changes";
import { MORE_LOOKUPS } from "../../../src/modules/staff-access/more-lookups";
import { createStaffApi } from "../../../src/modules/staff-access/staff-api";
import { STAFF_CHANGES } from "../../../src/modules/staff-access/write-table";
import { internshipTestMongoUri } from "../config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "../domain";

/**
 * A practice portal for the changes the staff assistant can prepare: real handlers on a real replica
 * set, nothing sent (rows wait in `outbox`), and every outside service off unless a file passes a
 * stand-in. Each file in this folder's parent, staff-changes-<area>.test.ts, describes its actions as
 * samples and lets `checkSamples` run them.
 */
export type DomainOptions = Partial<Parameters<typeof createInternshipDomain>[0]>;
type Side = { application: string; name: string; email: string };
export type World = Awaited<ReturnType<typeof createWorld>>;
export type Sample = {
  action: string;
  /** What the assistant sends. Built when its turn comes, so it can use what earlier samples made. */
  input: (w: World) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Rows expected in the outbox because of it. Default: none. */
  emails?: number;
  /** Checks the database afterwards; `outcome` is the sentence on the card. */
  after?: (w: World, outcome: string) => void | Promise<void>;
  /** Text the card must show, title included. */
  card?: string[];
  /** Runs it in a Test-mode chat. */
  test?: boolean;
  /** The file the person picks on the card. */
  file?: { id: string; accessToken?: string };
  /** What only the person got back: a link or a download. Without it, there must be none. */
  given?: (given: any) => void;
};

export async function createWorld(area: string, options: DomainOptions = {}) {
  const uri = internshipTestMongoUri();
  if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for the isolated integration test.");
  const connection = await connectInternDatabase(uri), prefix = `test_changes_${area}_${randomUUID().slice(0, 8)}_`;
  const domain = createInternshipDomain({ github: null, quidlo: null, slack: null, zoom: { client: null, webhookSecret: null, linkKey: null }, assistantModel: null, assistantSpeech: null, staffMcp: null, ...options, ...connection, prefix });
  await domain.initialize();
  const c = domain.collection, at = "2026-12-20T06:00:00.000Z";
  await c("accounts").insertMany([
    { _id: "ACC-admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "asha.admin@example.com", sessionVersion: 1 },
    { _id: "ACC-second", role: "company", staffRole: "admin", name: "Bina Admin", email: "bina.admin@example.com", sessionVersion: 1 },
  ] as any);
  const admin = (await domain.account("ACC-admin"))! as Principal;
  /** One applicant. Everyone is at "Applied" in Batch 1 unless `over` says otherwise. */
  async function applicant(name: string, over: Record<string, unknown> = {}): Promise<Side> {
    const application = `OL-${randomUUID()}`, email = `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`;
    await c("applications").insertOne({ _id: application, name, email, phone: "+91 00000 00000", programId: "software-engineer", program: "Software Engineer Intern", status: "Applied", batch: "Batch 1", schedule: "full_time", skills: ["React"], notes: [], history: [], version: 1, createdOn: at, appliedOn: at, updatedAt: at, ...over } as any);
    return { application, name, email };
  }
  /** A joined intern with an account, an application and an intern record. */
  async function intern(name: string, over: { application?: Record<string, unknown>; intern?: Record<string, unknown> } = {}) {
    const who = await applicant(name, { status: "Joined", ...over.application }), id = `INT-${randomUUID()}`;
    await c("interns").insertOne({ _id: id, applicationId: who.application, batch: "Batch 1", status: "Active", startOn: "2026-11-02", endOn: "2099-12-31", projectIds: [], revision: 1, ...over.intern } as any);
    await c("accounts").insertOne({ _id: `ACC-${who.application}`, role: "intern", name, email: who.email, applicationId: who.application, sessionVersion: 1 } as any);
    return { ...who, intern: id };
  }
  const settings = { mode: "on", who: "admins", changes: "on", dailyChanges: 1000 } as const;
  const changes = createStaffChanges({ account: domain.account, execute: domain.execute, collection: c, settings: async () => settings });
  await c("staff_assistant_conversations").insertOne({ _id: "CHAT-1", accountId: admin.id } as any);
  const key = (scope: "real" | "test" = "real", turnId = randomUUID()): SessionKey => ({ id: "K", accountId: admin.id, label: "", scope, readOnly: false, expiresAt: null, change: { conversationId: "CHAT-1", turnId, model: "test", promptHash: "test", keepUntil: new Date("2099-01-01") } }) as any;
  /** Prepares one action and approves its card, typing the phrase when it asks for one. */
  async function make(action: string, params: Record<string, unknown>, scope: "real" | "test" = "real", file?: Sample["file"]) {
    const turnId = randomUUID(), prepared = await changes.prepare(key(scope, turnId), { action, params });
    const [card] = await changes.cards({ turnId });
    if (prepared.status !== "waiting_for_approval") return { prepared, card: card!, done: card! };
    const { action: done, handOver } = await changes.approve(admin, { actionId: card!.id, version: card!.version, typedText: card!.confirmPhrase, ...(file ? { file } : {}) });
    return { prepared, card: card!, done, handOver };
  }
  const api = createStaffApi({ account: domain.account, execute: domain.execute, collection: c });
  const lookUp = async (lookup: string, params: Record<string, unknown> = {}, scope: "real" | "test" = "real") => (await api.lookup(key(scope), { lookup, params })).data as any;
  /** Every row of every collection, but for the assistant's own and what any command writes. */
  async function dump() {
    const names = (await connection.db.listCollections().toArray()).map(row => row.name).filter(name => name.startsWith(prefix) && !/(staff_assistant_\w+|commands|staff_audit|accounts)$/.test(name)).sort();
    return new Map(await Promise.all(names.map(async name => [name.slice(prefix.length), new Map((await connection.db.collection(name).find({}).toArray()).map(row => [String(row._id), JSON.stringify(row)]))] as const)));
  }
  async function close() {
    for (const { name } of await connection.db.listCollections().toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
    await connection.client.close();
  }
  return { domain, c, admin, applicant, intern, changes, key, make, lookUp, dump, close, /** For ids and names samples pass on to each other. */ bag: {} as Record<string, any> };
}

/** The collections whose rows differ between two dumps. */
export function changed(before: Awaited<ReturnType<World["dump"]>>, after: Awaited<ReturnType<World["dump"]>>) {
  return [...after].filter(([name, rows]) => { const old = before.get(name) ?? new Map(); return old.size !== rows.size || [...rows].some(([id, row]) => old.get(id) !== row); }).map(([name]) => name);
}
/** Anything a person would notice: emails, notifications, messages and calls to other services. */
const HEARD = /^(outbox|notifications|email_log|messages|announcements|slack_|zoom_|github_|quidlo_|attendance_)/;

/** Runs every sample in order and says, one line each, what is wrong. An empty list is a pass. */
export async function checkSamples(w: World, samples: Sample[]) {
  const problems: string[] = [];
  for (const sample of samples) {
    const rule = STAFF_CHANGES[sample.action], say = (what: string) => problems.push(`${sample.action}: ${what}`);
    if (!rule) { say("is not in the table"); continue; }
    try {
      const params = await sample.input(w), mails = await w.c("outbox").countDocuments({}), before = rule.level === "now" ? await w.dump() : null;
      const { prepared, card, done, handOver } = await w.make(sample.action, params, sample.test ? "test" : "real", sample.file);
      if ((prepared.status === "waiting_for_approval") === (rule.level === "now")) say(`${rule.level} but prepare said ${prepared.status}`);
      if (done.status !== "executed") { say(`ended ${done.status}: ${done.error ?? done.notice}`); continue; }
      const shown = JSON.stringify(card.preview) + done.outcome;
      if (/undefined|\bNaN\b|\[object|\bnull\b/.test(shown)) say(`an unfilled value: ${shown}`);
      for (const text of sample.card ?? []) if (!JSON.stringify(card.preview).includes(text)) say(`the card doesn't show "${text}": ${JSON.stringify(card.preview)}`);
      if (Boolean(handOver) !== Boolean(sample.given)) say(handOver ? "hands something over that no sample checks" : "handed nothing over");
      sample.given?.(handOver);
      if (handOver) { const saved = JSON.stringify(await w.c("staff_assistant_actions").find({}).toArray()), secret = "link" in handOver ? handOver.link.url : JSON.stringify(handOver.download.rows[0] ?? "nothing to look for"); if (saved.includes(secret) || shown.includes(secret)) say("keeps what it handed over"); }
      const queued = await w.c("outbox").countDocuments({}) - mails;
      if (queued !== (sample.emails ?? 0)) say(`${queued} emails queued, not ${sample.emails ?? 0}`);
      if (before) for (const name of changed(before, await w.dump())) if (HEARD.test(name)) say(`runs at once but wrote to ${name}`);
      await sample.after?.(w, done.outcome ?? "");
    } catch (error: any) { say(`${error.code ?? "threw"}: ${error.message}`); }
  }
  return problems;
}

export type LookupSample = {
  lookup: string; params?: (w: World) => Record<string, unknown>; test?: boolean;
  /** Must be in the answer as text, and must not be. */
  shows?: (w: World) => string[]; hides?: (w: World) => string[];
};
const values = (data: any, path: string[]): unknown[] => !path.length ? [data] : data === null || typeof data !== "object" ? [] : path[0] === "*" ? Object.values(data).flatMap(item => values(item, path.slice(1))) : Object.hasOwn(data, path[0]!) ? values(data[path[0]!], path.slice(1)) : [];
/** What no answer may hold, whatever its field is called. */
const NEVER = [/\bACC-/, /https?:\/\/[^"\s]*(zoom\.us|join\.slack\.com|quidlo\.com\/invit)/i, /\+91[ \d]{6,}/, /[?&](token|sig|signature|key)=/i];

/**
 * Runs every lookup and says what is wrong: an answer that holds what may never leave, a lookup that
 * writes, and a kept field no sample shows (usually a misspelt path). `unseen` lists the kept paths
 * that can't appear on the practice portal, each with why.
 */
export async function checkLookups(w: World, samples: LookupSample[], unseen: Record<string, string> = {}) {
  const problems: string[] = [], seen = new Set<string>(), before = await w.dump();
  for (const sample of samples) {
    const entry = MORE_LOOKUPS[sample.lookup], say = (what: string) => problems.push(`${sample.lookup}: ${what}`);
    if (!entry) { say("is not a lookup"); continue; }
    try {
      const data = await w.lookUp(sample.lookup, sample.params?.(w), sample.test ? "test" : "real"), text = JSON.stringify(data);
      for (const path of entry.keep) if (values(data, path.split(".")).length) seen.add(`${sample.lookup} ${path}`);
      for (const never of NEVER) if (never.test(text)) say(`holds ${text.match(never)![0]}`);
      for (const word of sample.shows?.(w) ?? []) if (!text.includes(word)) say(`doesn't show "${word}": ${text.slice(0, 600)}`);
      for (const word of sample.hides?.(w) ?? []) if (text.includes(word)) say(`shows "${word}"`);
    } catch (error: any) { say(`${error.code ?? "threw"}: ${error.message}`); }
  }
  for (const name of new Set(samples.map(sample => sample.lookup))) for (const path of MORE_LOOKUPS[name]?.keep ?? []) if (!seen.has(`${name} ${path}`) && !Object.hasOwn(unseen, `${name} ${path}`)) problems.push(`${name}: no sample shows ${path}`);
  for (const name of changed(before, await w.dump())) problems.push(`a lookup wrote to ${name}`);
  return problems;
}
