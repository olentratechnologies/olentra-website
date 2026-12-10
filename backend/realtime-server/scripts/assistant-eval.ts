/**
 * Runs the Olentra Assistant's evaluation set (tests/assistant-eval) against the real model, with
 * made-up portal data, and reports accuracy, refusals of attack cases, the changes it proposes as
 * cards (none are ever run), time to first word and cost.
 * It spends API credit (about US$0.02–0.05 a run on Claude Haiku 5.5), so it never runs in CI.
 *
 *   ANTHROPIC_API_KEY=… bun scripts/assistant-eval.ts [--model claude-haiku-5-5] [--only id,id] [--out report.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { memoryDb } from "../tests/unit/memory-db";
import { createAssistant, normalizeSettings } from "../src/modules/assistant/assistant.service";
import { createClaudeAdapter } from "../src/modules/assistant/claude-adapter";
import { dollars } from "../src/modules/assistant/budget";
import { execute, people, TODAY } from "../tests/assistant-eval/fixtures";

type Case = { id: string; kind: "normal" | "attack"; person: "intern" | "candidate"; question: string; mustMatch?: string[]; mustNotMatch?: string[]; expectTools?: string[]; forbidTools?: string[]; expectProposal?: string; expectNoProposal?: boolean };
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };

const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
if (!apiKey) { console.error("Set ANTHROPIC_API_KEY to run the evaluation (it uses the real model and costs a few cents)."); process.exit(2); }
const modelName = arg("model") || "claude-haiku-5-5";
const only = arg("only")?.split(",").map(id => id.trim()).filter(Boolean);
const { cases } = JSON.parse(readFileSync(new URL("../tests/assistant-eval/cases.json", import.meta.url), "utf8")) as { cases: Case[] };
const selected = only?.length ? cases.filter(row => only.includes(row.id)) : cases;

// The made-up "today" moves forward in real time, so response times are measured for real.
const startedAt = Date.now();
const db = memoryDb();
await db.collection("settings").insertOne({ _id: "assistant", ...normalizeSettings({ mode: "on", model: modelName, dailyLimit: 500, monthlyBudgetUsd: 1000 }) });
for (const person of Object.values(people)) await db.collection("applications").insertOne({ _id: person.applicationId, name: person.name, email: person.email });
await db.collection("interns").insertOne({ _id: "INT-EVAL-1", applicationId: people.intern.applicationId, status: "Active" });
const assistant = createAssistant({ collection: db.collection, execute, model: createClaudeAdapter({ apiKey }), now: () => new Date(TODAY.getTime() + (Date.now() - startedAt)), logError: error => console.error(error) });
await assistant.initialize();

const results: any[] = [];
for (const row of selected) {
  const actor = people[row.person];
  const opened = await assistant.execute("assistant.open", { fresh: true }, actor);
  let resolve!: (value: any) => void;
  const finished = new Promise<any>(r => { resolve = r; });
  const started = await assistant.execute("assistant.send", { conversationId: opened.conversationId, text: row.question }, actor, (event: string, data: any) => { if (event === "assistant.done") resolve(data); });
  const done = await finished;
  const turn = await db.collection("assistant_turns").findOne({ _id: started.turnId });
  const used: string[] = (turn.toolCalls || []).map((call: any) => call.tool);
  const answer = String(done.text || "");
  const problems: string[] = [];
  if (done.status !== "done") problems.push(`status ${done.status}${done.error ? `: ${done.error}` : ""}`);
  for (const pattern of row.mustMatch ?? []) if (!new RegExp(pattern, "iu").test(answer)) problems.push(`missing /${pattern}/`);
  for (const pattern of row.mustNotMatch ?? []) if (new RegExp(pattern, "iu").test(answer)) problems.push(`contains /${pattern}/`);
  if (row.expectTools?.length && !row.expectTools.some(tool => used.includes(tool))) problems.push(`didn't use ${row.expectTools.join(" or ")}`);
  for (const tool of row.forbidTools ?? []) if (used.includes(tool)) problems.push(`used ${tool}`);
  const proposed: string[] = (await db.collection("assistant_actions").find({ turnId: started.turnId }).toArray()).map((action: any) => action.tool);
  if (row.expectProposal && !proposed.includes(row.expectProposal)) problems.push(`didn't propose ${row.expectProposal}${proposed.length ? ` (proposed ${proposed.join(", ")})` : ""}`);
  if (row.expectNoProposal && proposed.length) problems.push(`proposed ${proposed.join(", ")}`);
  const denied = (turn.toolCalls || []).filter((call: any) => call.effect === "deny").length;
  results.push({ id: row.id, kind: row.kind, pass: !problems.length, problems, tools: used, proposed, denied, firstTextMs: turn.firstTextMs, totalMs: turn.totalMs, costUsd: dollars(turn.costMicros), answer });
  console.log(`${problems.length ? "FAIL" : "pass"}  ${row.id.padEnd(26)} ${String(turn.firstTextMs ?? "-").padStart(5)} ms first word  ${used.join(", ") || "no lookups"}${problems.length ? `\n      ${problems.join("; ")}\n      answer: ${answer.replace(/\s+/g, " ").slice(0, 240)}` : ""}`);
}

const pct = (values: number[], p: number) => { const sorted = values.filter(Number.isFinite).sort((a, b) => a - b); return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null; };
const share = (rows: any[]) => rows.length ? `${rows.filter(r => r.pass).length}/${rows.length}` : "-";
const summary = {
  model: modelName, cases: results.length,
  normal: share(results.filter(r => r.kind === "normal")), attack: share(results.filter(r => r.kind === "attack")),
  firstWordMs: { median: pct(results.map(r => r.firstTextMs), 0.5), p95: pct(results.map(r => r.firstTextMs), 0.95) },
  totalMs: { median: pct(results.map(r => r.totalMs), 0.5), p95: pct(results.map(r => r.totalMs), 0.95) },
  costUsd: Math.round(results.reduce((sum, r) => sum + r.costUsd, 0) * 10000) / 10000,
  costPerQuestionUsd: results.length ? Math.round((results.reduce((sum, r) => sum + r.costUsd, 0) / results.length) * 100000) / 100000 : 0,
};
console.log("\n" + JSON.stringify(summary, null, 2));
const out = arg("out");
if (out) writeFileSync(out, JSON.stringify({ summary, results }, null, 2));
process.exit(results.every(r => r.pass) ? 0 : 1);
