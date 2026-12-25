import { invalid } from "../param-check";
import type { CardField, FieldSpec, PlanContext } from "../write-rules";
import { missing, refuse } from "./helpers";

/** Shared by the content-*.ts change tables. */

export const schedule = (about?: string): FieldSpec => ({ type: "enum", values: ["full_time", "part_time"], about });
export const int = (min: number, max: number, about?: string): FieldSpec => ({ type: "int", min, max, about });
export const instant = (about?: string): FieldSpec => ({ type: "instant", about });
/** A list that may be empty, which clears it. */
export const anyOf = (of: FieldSpec, max: number, about?: string): FieldSpec => ({ type: "list", of, max, min: 0, about });
export const scheduleName = (value: unknown) => value === "full_time" ? "Full-time" : value === "part_time" ? "Part-time" : "Full-time and part-time";
export const yes = (value: unknown) => value ? "Yes" : "No";

const TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "Sun, 3 Jan 2027, 18:00 IST" */
export const when = (value: unknown) => { const at = value instanceof Date ? value : new Date(String(value ?? "")); return Number.isNaN(at.getTime()) ? "Not set" : `${TIME.format(at)} IST`; };

export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const shown = (value: unknown): string => Array.isArray(value) ? value.length ? value.map(item => `• ${shown(item)}`).join("\n") : "(none)" : value === true || value === false ? yes(value) : value === null || value === undefined || value === "" ? "(empty)" : String(value);
/** Two lines of the card for one part that changes: what it says now, and what it becomes. */
export const beforeAfter = (label: string, before: unknown, after: unknown): CardField[] => [{ label: `${label}: now`, value: shown(before) }, { label: `${label}: becomes`, value: shown(after) }];

export const textChanges: FieldSpec = {
  type: "list", max: 10, about: "Small edits to the long text. find must appear exactly once in it; without replace_with it is removed.",
  of: { type: "object", fields: { find: { type: "prose", max: 4000 }, replace_with: { type: "prose", max: 20_000 } }, required: ["find"] },
};
/** Applies small edits to a long text, and says on the card what each one replaces. */
export function editText(label: string, text: string, input: { whole?: string; changes?: { find: string; replace_with?: string }[] }): { text: string; fields: CardField[] } {
  if (input.whole !== undefined && input.changes) throw invalid("Send either the whole new text or the small changes, not both.");
  if (input.whole !== undefined) return { text: input.whole, fields: input.whole === text.trim() ? [] : beforeAfter(label, text, input.whole) };
  let next = text;
  const fields: CardField[] = [];
  for (const [index, change] of (input.changes ?? []).entries()) {
    const parts = next.split(change.find), place = input.changes!.length > 1 ? `${label}, change ${index + 1}` : label;
    if (parts.length !== 2) refuse(`"${change.find.slice(0, 80)}" appears ${parts.length === 1 ? "nowhere" : `${parts.length - 1} times`} in the current draft of the ${label.toLowerCase()}. Use a piece of text that appears exactly once.`);
    if (change.find === (change.replace_with ?? "")) continue;
    next = parts.join(change.replace_with ?? "");
    fields.push({ label: `${place}: now`, value: change.find }, { label: `${place}: becomes`, value: change.replace_with || "(removed)" });
  }
  return { text: next, fields };
}

export const setQuestions: FieldSpec = {
  type: "list", max: 10, about: "Adds a question, or replaces the answer of the question with the same words.",
  of: { type: "object", fields: { question: { type: "text", max: 200 }, answer: { type: "prose", max: 2000 } }, required: ["question", "answer"] },
};
export const removeQuestions: FieldSpec = { type: "list", max: 10, of: { type: "text", max: 200 }, about: "Questions to remove, word for word." };
type Question = { id: string; question: string; answer: string };
/** Changes an FAQ question by question, so the rest of it can't be lost. */
export function editFaq(faq: Question[], set: { question: string; answer: string }[] = [], remove: string[] = []): { faq: Question[]; fields: CardField[] } {
  let next = [...faq];
  const fields: CardField[] = [], at = (question: string) => next.findIndex(row => row.question.trim().toLowerCase() === question.trim().toLowerCase());
  for (const question of remove) {
    const index = at(question);
    if (index < 0) missing(`The FAQ has no question "${question}".`);
    fields.push({ label: "Question removed", value: `${next[index]!.question}\n${next[index]!.answer}` });
    next = next.filter((_, other) => other !== index);
  }
  for (const { question, answer } of set) {
    const index = at(question);
    if (index < 0) { next.push({ id: "", question, answer }); fields.push({ label: "Question added", value: `${question}\n${answer}` }); }
    else if (next[index]!.answer !== answer) { fields.push(...beforeAfter(`Answer to "${next[index]!.question}"`, next[index]!.answer, answer)); next = next.map((row, other) => other === index ? { ...row, answer } : row); }
  }
  return { faq: next, fields };
}

/** Role names by id. Every id must exist, and drafts and archived roles count only when asked for. */
export async function rolesFor(ctx: PlanContext, ids: readonly string[], allowed: readonly string[] = ["published", "draft"]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await ctx.collection("programs").find({ _id: { $in: [...ids] } }, { projection: { name: 1, status: 1 } }).toArray() as { _id: string; name?: string; status?: string }[];
  return ids.map(id => {
    const row = rows.find(item => item._id === id);
    if (!row) return missing(`There is no role ${id}. Use a role_id from get_roles_and_setup.`);
    const status = row.status === "draft" || row.status === "archived" ? row.status : "published";
    if (!allowed.includes(status)) refuse(status === "draft" ? `${row.name} isn't published yet.` : `${row.name} is archived.`);
    return String(row.name || id);
  });
}

/** The saved text of an automated email, as the card shows it. Names, dates and links are filled in for each person when it goes. */
export async function emailText(ctx: PlanContext, id: string, known: Record<string, string> = {}): Promise<CardField[]> {
  const row = (await ctx.read("automatedEmail.list")).find((email: { id: string }) => email.id === id);
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (whole, name) => known[name] ?? whole);
  return [{ label: "Email subject", value: fill(row.subject) }, { label: "Email text", value: `${fill(row.body)}\n\n(What is in { } is filled in for each person.)` }];
}

/** Every batch staff can choose. A name in other capitals still finds it. */
export async function batchFor(ctx: PlanContext, name: string): Promise<string> {
  const names: string[] = (await ctx.read("program.batches")).batches.map((row: { name: string }) => row.name);
  return names.find(batch => batch.toLowerCase() === name.toLowerCase()) ?? missing(`There is no batch "${name}". The batches are: ${names.join(", ")}.`);
}
/** "Batch 2, Full-time" */
export const audienceName = (input: { batch?: string; schedule?: string }, everyone: string) => [input.batch, input.schedule && scheduleName(input.schedule)].filter(Boolean).join(", ") || everyone;
/** What a send skipped, in one sentence. */
export const skippedNote = (rows: { reason: string }[] = []) => rows.length ? ` ${rows.length} skipped: ${[...new Set(rows.map(row => row.reason.replace(/\.$/, "")))].join("; ")}.` : "";

/** Only the values that were sent. */
export const defined = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

/** Every text that differs between two versions of a page, for its card. */
export function differences(before: any, after: any, names: Record<string, string> = {}, place = ""): CardField[] {
  if (same(before, after)) return [];
  const isList = Array.isArray(before) || Array.isArray(after), isBag = !isList && after && typeof after === "object";
  if (isBag) return Object.keys({ ...before, ...after }).flatMap(key => /(^id|image|gallery)/i.test(key) && key !== "imageAlt" ? same(before?.[key], after[key]) ? [] : [{ label: place ? `${place}, picture` : "Pictures", value: "Changed" }] : differences(before?.[key], after[key], names, [place, names[key] ?? key.replace(/([A-Z])/g, " $1").toLowerCase()].filter(Boolean).join(", ")));
  const line = (value: any) => value && typeof value === "object" ? Object.entries(value).filter(([key]) => !["id", "icon", "art", "mediaId"].includes(key)).map(([, text]) => text).filter(Boolean).join(": ") : value;
  const label = place.charAt(0).toUpperCase() + place.slice(1);
  return isList ? beforeAfter(label, (before ?? []).map(line), (after ?? []).map(line)) : beforeAfter(label, before, after);
}
