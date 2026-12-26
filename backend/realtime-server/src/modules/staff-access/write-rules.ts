import type { Principal } from "../../shared/principal";
import type { StaffKeyScope } from "./staff-keys";
import { checked, invalid, isPlainObject, put, quoted } from "./param-check";
import type { ParamSpec, RecordKind } from "./read-table";
import { emailValue } from "../../shared/ids";

/**
 * What one entry of the change table says (write-table.ts, writes/*). An entry is an action as staff
 * know it ("reject applications"), not a portal command: its `plan` reads the current records, checks
 * the action makes sense, and writes the card. The card is built from those records and from the exact
 * command that will run, never from the model's words.
 */

/** Everything a lookup's params can be, and what only changes need. */
export type FieldSpec = (
  | ParamSpec
  | { type: "prose"; max: number }                                   // text with line breaks
  | { type: "email" }
  | { type: "url" }                                                  // http or https, at most 2,000 characters
  | { type: "number"; min: number; max: number }                     // may have decimals
  | { type: "list"; of: FieldSpec; max: number; min?: number }       // no two the same
  | { type: "map"; of: FieldSpec; max: number }                      // values by id
  | { type: "object"; fields: Readonly<Record<string, FieldSpec>>; required?: readonly string[] }
) & { about?: string };

/**
 * - `now`: only staff see it, it can be undone, and nobody is told. It runs when the assistant asks.
 * - `approve`: the person presses Approve on a card.
 * - `typed`: the card also asks them to type something (the plan's `phrase`).
 * An action that isn't proven to be `now` is `approve`.
 */
export type ChangeLevel = "now" | "approve" | "typed";

/** What a Test-mode chat may do with an action. */
export type ChangeTestRule =
  /** Every person and record in the plan must be test data. A plan that names none is refused. */
  | "people"
  /** The command itself works on one side only, chosen by `testMode`: the plan must set it. */
  | "scoped"
  /** The person's own things, with nobody else's data in them (saved views). */
  | "own"
  /** Shared settings, or everybody: never from Test mode. */
  | "refuse";

export type CardField = { label: string; value: string };
/** The email tells two people of the same name apart on the card. */
export type Person = { id: string; name: string; email?: string };
export type Plan = {
  /** The exact params `method` runs with. */
  params: Record<string, any>;
  /** Everyone it touches. Test mode and erasing an applicant go by this. */
  people?: Person[];
  /** Other records it touches, for the Test-mode wall. */
  records?: { kind: RecordKind; id: string }[];
  title: string;
  fields: CardField[];
  note?: string;
  /** Typed level only: what the person types. */
  phrase?: string;
  /** Kept for `outcome` and `run`; plain values only. */
  detail?: Record<string, any>;
};
export type PlanContext = {
  actor: Principal;
  scope: StaffKeyScope;
  now: Date;
  collection: (name: string) => any;
  /** A portal read as this person, with Test mode applied. */
  read: (method: string, params?: Record<string, any>) => Promise<any>;
};
/** A file the person picked on the card and their browser uploaded. The assistant sees neither the file nor these values. */
export type CardFile = { id: string; /** A picture for the media library has none. */ accessToken?: string };
/**
 * What only the person gets, in the answer to their own Approve: a private link, or the rows of a
 * download. It is never saved with the card, never logged and never sent to the assistant.
 */
export type HandOver =
  | { link: { url: string; label: string } }
  | { download: { kind: "teams" | "activity_summary" | "activity_events"; name: string; rows: Record<string, unknown>[] } };
export type RunContext = { /** Set when the rule asks for one. */ file?: CardFile;  actor: Principal; key: string; /** A second try, after a first one whose result is unknown. */ again?: boolean; execute: (method: string, params: Record<string, any>, key: string) => Promise<any> };

export type ChangeRule = {
  /** The dashboard page it is done on. */
  page: string;
  title: string;
  /** For the model: what it does, and what it does not. */
  description: string;
  /** Other words staff use for it, for the search. */
  words?: string;
  /** Portal commands it runs. The first is the one a role must be allowed to use. */
  methods: readonly [string, ...string[]];
  level: ChangeLevel;
  test: ChangeTestRule;
  params: Readonly<Record<string, FieldSpec>>;
  required?: readonly string[];
  /**
   * What makes a second run harmless when the first one's result is unknown:
   * `key`: the command remembers its request key and returns the first result, so "Try again" is offered;
   * `never`: it doesn't, so the person is told to check the portal instead.
   */
  repeat: "key" | "never";
  /** The command works out who it is for when it runs (a batch, an audience). The plan must name them all in `people`, so another try never reaches someone who wasn't on the card. */
  group?: true;
  plan(input: Record<string, any>, ctx: PlanContext): Promise<Plan>;
  /** For an action that needs more than one command. The default runs `methods[0]` once. */
  run?(plan: Pick<Plan, "params" | "detail">, ctx: RunContext): Promise<any>;
  /** The card has a file picker, and can't be approved without a file. Only with `repeat: "never"`: the file is not kept for another try. */
  file?: { label: string; accept: string; /** The browser resizes it and puts it in the media library, instead of the file store. */ kind?: "image" };
  /** The word on the button, when Approve says too little. */
  approveLabel?: string;
  handOver?(result: any, plan: Pick<Plan, "params" | "detail">): HandOver;
  /** What happened, in a sentence, for the card and the assistant. No links or secrets. */
  outcome(result: any, plan: Pick<Plan, "params" | "detail">): string;
};

const HTTP = /^https?:\/\/[^\s<>"]+$/i;
// Line breaks and tabs are fine in a message; other control characters never are.
const PROSE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** One value of a change, checked. Returns a clean copy; the caller's own object is never passed on. */
export function checkField(name: string, spec: FieldSpec, value: unknown): unknown {
  const label = `"${name}"`;
  switch (spec.type) {
    case "prose": {
      const text = typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : null;
      if (text !== null && text.length <= spec.max && !PROSE_CONTROL.test(text)) return text;
      throw invalid(`${label} must be text of at most ${spec.max} characters.`);
    }
    case "email": {
      const email = typeof value === "string" ? emailValue(value) : "";
      if (email.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) return email;
      throw invalid(`${label} must be one email address.`);
    }
    case "url": {
      const url = typeof value === "string" ? value.trim() : "";
      if (url.length <= 2000 && HTTP.test(url)) return url;
      throw invalid(`${label} must be a full web address that starts with http:// or https://.`);
    }
    case "number":
      if (typeof value === "number" && Number.isFinite(value) && value >= spec.min && value <= spec.max) return value;
      throw invalid(`${label} must be a number from ${spec.min} to ${spec.max}.`);
    case "list": {
      const list = Array.isArray(value) ? Array.from(value) : null;
      if (!list || list.length > spec.max || list.length < (spec.min ?? 1)) throw invalid(`${label} must be a list of ${spec.min ?? 1} to ${spec.max} items.`);
      const items = list.map((item, index) => checkField(`${name}[${index}]`, spec.of, item));
      if (new Set(items.map(item => JSON.stringify(item))).size !== items.length) throw invalid(`${label} lists the same item twice.`);
      return items;
    }
    case "map": {
      if (!isPlainObject(value)) throw invalid(`${label} must be an object of values by id.`);
      const keys = Reflect.ownKeys(value);
      if (!keys.length || keys.length > spec.max) throw invalid(`${label} must hold 1 to ${spec.max} values.`);
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(key) || key === "__proto__") throw invalid(`${quoted(key)} is not an id ${label} can hold.`);
        put(out, key, checkField(`${name}.${key}`, spec.of, value[key]));
      }
      return out;
    }
    case "object":
      if (!isPlainObject(value)) throw invalid(`${label} must be an object.`);
      return checkFields(label, spec.fields, spec.required, value);
    default:
      return checked(name, spec, value);
  }
}

/** All values of a change: unknown names are refused, required ones must be there and not empty. */
export function checkFields(owner: string, fields: Readonly<Record<string, FieldSpec>>, required: readonly string[] | undefined, sent: unknown): Record<string, any> {
  if (sent !== undefined && !isPlainObject(sent)) throw invalid(`The values for ${owner} must be a JSON object.`);
  const out: Record<string, any> = {}, bag = sent ?? {};
  for (const name of Reflect.ownKeys(bag)) {
    const spec = typeof name === "string" && Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (typeof name !== "string" || !spec) throw invalid(`${quoted(name)} is not part of ${owner}. ${Object.keys(fields).length ? `It takes: ${Object.keys(fields).join(", ")}.` : "It takes nothing."}`);
    put(out, name, checkField(name, spec, (bag as Record<string, unknown>)[name]));
  }
  for (const name of required || []) if (!Object.hasOwn(out, name) || out[name] === "") throw invalid(`${owner} needs "${name}".`);
  return out;
}

/** The JSON Schema the model is shown for one value. */
export function fieldSchema(spec: FieldSpec): Record<string, unknown> {
  const about = spec.about ? { description: spec.about } : {};
  switch (spec.type) {
    case "id": return { type: "string", ...about };
    case "text": case "prose": return { type: "string", maxLength: spec.max, ...about };
    case "email": return { type: "string", format: "email", ...about };
    case "url": return { type: "string", format: "uri", ...about };
    case "enum": return { type: "string", enum: [...spec.values], ...about };
    case "int": return { type: "integer", minimum: spec.min, maximum: spec.max, ...about };
    case "number": return { type: "number", minimum: spec.min, maximum: spec.max, ...about };
    case "bool": return { type: "boolean", ...about };
    case "day": return { type: "string", format: "date", ...about };
    case "instant": return { type: "string", format: "date-time", description: `${spec.about ? `${spec.about} ` : ""}With its zone, such as 2026-01-31T18:00:00+05:30.` };
    case "enumList": return { type: "array", items: { type: "string", enum: [...spec.values] }, maxItems: spec.max, ...about };
    case "list": return { type: "array", items: fieldSchema(spec.of), maxItems: spec.max, ...about };
    case "map": return { type: "object", additionalProperties: fieldSchema(spec.of), ...about };
    case "object": return { ...fieldsSchema(spec.fields, spec.required), ...about };
  }
}
export const fieldsSchema = (fields: Readonly<Record<string, FieldSpec>>, required?: readonly string[]) => ({
  type: "object", properties: Object.fromEntries(Object.entries(fields).map(([name, spec]) => [name, fieldSchema(spec)])), ...(required?.length ? { required: [...required] } : {}),
});
