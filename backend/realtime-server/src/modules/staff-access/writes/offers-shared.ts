import { DomainError } from "../../../shared/errors";
import type { CardField, Person, RunContext } from "../write-rules";
import { plural } from "./helpers";

/** Shared by the offer, onboarding and Quidlo tables beside it. */

/** Everyone by name: a card that asks for a typed confirmation leaves nobody out of the list. */
export const everyone = (people: readonly Person[], show = 100): CardField => {
  const shared = (person: Person) => people.length === 1 || people.some(other => other !== person && other.name.toLowerCase() === person.name.toLowerCase());
  const list = people.slice(0, show).map(person => person.email && shared(person) ? `${person.name} (${person.email})` : person.name).join(", ");
  return { label: people.length === 1 ? "Person" : `People (${people.length})`, value: people.length > show ? `${list} and ${people.length - show} more` : list };
};

export type Skipped = { id: string; error: string };
const SHOWN = 5;
/** " 2 not done. Name: why. …" */
export const problems = (failed: readonly Skipped[], people: Record<string, string> = {}) => failed.length
  ? ` ${failed.length} not done. ${failed.slice(0, SHOWN).map(row => `${people[row.id] ?? "One person"}: ${row.error}`).join(" ")}${failed.length > SHOWN ? " …" : ""}` : "";
export const skippedRows = (rows: { applicationId: string; reason: string }[] = []): Skipped[] => rows.map(row => ({ id: row.applicationId, error: row.reason }));
export const nameById = (rows: readonly { id: string; name: string }[]) => Object.fromEntries(rows.map(row => [row.id, row.name]));

/**
 * One command per person, each with its own key, as the dashboard's offer wizard does. A refusal for one
 * never stops the rest. When it is tried again, whoever was done keeps the first result.
 */
export async function oneByOne(method: string, items: readonly { applicationId: string }[], ctx: RunContext): Promise<{ done: number; failed: Skipped[] }> {
  let done = 0;
  const failed: Skipped[] = [];
  for (const [index, item] of items.entries()) {
    try { await ctx.execute(method, item, `${ctx.key}-${index}`); done++; }
    catch (error) {
      if (!(error instanceof DomainError) || error.code === "SERVICE_UNAVAILABLE" || error.code === "RATE_LIMITED") throw error;
      failed.push({ id: item.applicationId, error: error.message });
    }
  }
  if (!done) throw new DomainError("CONFLICT", `Nobody was done. ${failed[0]?.error ?? ""}`.trim());
  return { done, failed };
}
export const emailsRightAway = (count: number, name: string) => `${plural(count, `"${name}" email`)}, right away`;
