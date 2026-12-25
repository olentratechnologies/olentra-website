import { DomainError } from "../../../shared/errors";
import type { Principal } from "../../../shared/principal";
import { isMentoring } from "../../access/mentor-scope";
import type { CardField, FieldSpec, Person, PlanContext } from "../write-rules";

/** Shared by the change tables in this folder. */

export const id = (about?: string): FieldSpec => ({ type: "id", about });
export const bool = (about?: string): FieldSpec => ({ type: "bool", about });
export const text = (max: number, about?: string): FieldSpec => ({ type: "text", max, about });
export const prose = (max: number, about?: string): FieldSpec => ({ type: "prose", max, about });
export const oneOf = (values: readonly string[], about?: string): FieldSpec => ({ type: "enum", values, about });
export const listOf = (of: FieldSpec, max: number, about?: string): FieldSpec => ({ type: "list", of, max, about });
export const applicationIds = listOf({ type: "id" }, 100, "application_id of each person (they start with OL-).");
export const applicationId = id("The person's application_id (it starts with OL-).");

export const refuse = (message: string): never => { throw new DomainError("CONFLICT", message); };
export const missing = (message: string): never => { throw new DomainError("NOT_FOUND", message); };
export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export const names = (people: readonly Person[], show = 10) => people.length <= show ? people.map(person => person.name).join(", ") : `${people.slice(0, show).map(person => person.name).join(", ")} and ${people.length - show} more`;
/** The card's line for who is affected. With several people the count is in the label. Where two share a name, or it is one person, the email is beside it. */
export const who = (people: readonly Person[]): CardField => ({
  label: people.length === 1 ? "Person" : `People (${people.length})`,
  value: names(people.map(person => ({ ...person, name: person.email && (people.length === 1 || people.filter(other => other.name.toLowerCase() === person.name.toLowerCase()).length > 1) ? `${person.name} (${person.email})` : person.name }))),
});
/** Everyone by name: for a card where nobody may be left out of the list, such as one that asks for a typed confirmation. */
export const everyone = (people: readonly Person[], show = 100): CardField => {
  const shared = (person: Person) => people.length === 1 || people.some(other => other !== person && other.name.toLowerCase() === person.name.toLowerCase());
  const list = people.slice(0, show).map(person => person.email && shared(person) ? `${person.name} (${person.email})` : person.name).join(", ");
  return { label: people.length === 1 ? "Person" : `People (${people.length})`, value: people.length > show ? `${list} and ${people.length - show} more` : list };
};
export const testMode = (ctx: Pick<PlanContext, "scope">) => ctx.scope === "test" ? { testMode: true } : {};
export const str = (value: unknown) => typeof value === "string" ? value.trim() : "";

export type ApplicationRow = { id: string; name: string; email: string; status: string; version: number; program: string; batch: string; test: boolean; row: Record<string, any> };

/**
 * The applications a change names, in the order given. Every one must exist and belong to the chat's
 * side (real or Test mode). A mentor's view is narrower than their permissions, so for a mentor each
 * one is opened through the portal, which decides.
 */
export async function applicationsFor(ctx: PlanContext, ids: readonly string[]): Promise<ApplicationRow[]> {
  const rows: Record<string, any>[] = isMentoring(ctx.actor as Principal)
    ? await Promise.all(ids.map(one => ctx.read("application.get", { id: one }).then(row => ({ ...row, _id: row.id }))))
    : await ctx.collection("applications").find({ _id: { $in: [...ids] } }).toArray();
  const found = new Map(rows.map(row => [String(row._id), row]));
  return ids.map(one => {
    const row = found.get(one);
    if (!row) return missing(`There is no application ${one}. Search for the person and use the application_id from the result.`);
    if ((row.test === true) !== (ctx.scope === "test")) throw new DomainError("TEST_SCOPE", ctx.scope === "test" ? "Only test accounts can be changed in Test mode." : "Test accounts are changed in Test mode.");
    return { id: one, name: str(row.name) || "Unnamed applicant", email: str(row.email), status: str(row.status), version: Number(row.version), program: str(row.program), batch: str(row.batch), test: row.test === true, row };
  });
}
export const peopleOf = (rows: readonly ApplicationRow[]): Person[] => rows.map(({ id, name, email }) => ({ id, name, ...(email ? { email } : {}) }));
/** "Applied 3, Shortlisted 1" */
export const tally = (values: readonly string[]) => { const count = new Map<string, number>(); for (const value of values) count.set(value, (count.get(value) || 0) + 1); return [...count].map(([value, n]) => `${value} ${n}`).join(", "); };
