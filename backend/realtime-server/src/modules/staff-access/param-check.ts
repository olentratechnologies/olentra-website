import { DomainError } from "../../shared/errors";
import type { ParamSpec } from "./read-table";

/** How the staff API checks what a caller sends. Lookups (staff-api.ts) and changes (changes.ts) share it. */

type Bag = Record<string, unknown>;
export const ID = /^[A-Za-z0-9_-]{1,120}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// The zone is required: without one the same text means a different moment on a server in another time zone.
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
// A search or a name holds no tab, line break or other control character, and the database refuses a pattern that holds a NUL.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
export const invalid = (message: string) => new DomainError("INVALID_REQUEST", message);
/** A caller's own text inside an error message: quoted and cut short, so an odd or huge name can't flood a reply. */
export const quoted = (name: string | symbol) => JSON.stringify(String(name).slice(0, 60));
export const isPlainObject = (value: unknown): value is Bag => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
/** A caller's field, only when it is the object's own: nothing is ever read through a prototype. */
export const own = (bag: Bag, name: string): unknown => Object.hasOwn(bag, name) ? bag[name] : undefined;
/** Sets an own field even for a name like "__proto__", which a plain assignment would turn into the prototype. */
export const put = (bag: Bag, name: string, value: unknown) => { Object.defineProperty(bag, name, { value, writable: true, enumerable: true, configurable: true }); };

// Checked by hand because Date accepts "2026-02-30" and quietly moves it into March.
export function isDay(value: string) {
  if (!DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function isInstant(value: string) {
  const match = INSTANT.exec(value);
  return !!match && isDay(match[1]!) && Number.isFinite(Date.parse(value));
}

/** One param value, checked against the read table. Returns what the domain gets: text trimmed, lists copied. */
export function checked(name: string, spec: ParamSpec, value: unknown): unknown {
  const label = `"${name}"`;
  switch (spec.type) {
    case "id":
      if (typeof value === "string" && ID.test(value)) return value;
      throw invalid(`${label} must be an id: 1 to 120 letters, digits, "-" or "_".`);
    case "text": {
      const text = typeof value === "string" ? value.trim() : null;
      if (text !== null && text.length <= spec.max && !CONTROL_CHARACTER.test(text)) return text;
      throw invalid(`${label} must be text of at most ${spec.max} characters, on one line and without control characters.`);
    }
    case "enum":
      if (typeof value === "string" && spec.values.includes(value)) return value;
      throw invalid(`${label} must be one of: ${spec.values.join(", ")}.`);
    case "int":
      if (typeof value === "number" && Number.isInteger(value) && value >= spec.min && value <= spec.max) return value;
      throw invalid(`${label} must be a whole number from ${spec.min} to ${spec.max}.`);
    case "bool":
      if (typeof value === "boolean") return value;
      throw invalid(`${label} must be true or false.`);
    case "day":
      if (typeof value === "string" && isDay(value)) return value;
      throw invalid(`${label} must be a date written as YYYY-MM-DD.`);
    case "instant":
      if (typeof value === "string" && isInstant(value)) return value;
      throw invalid(`${label} must be a date and time with its zone, such as 2026-01-31T09:30:00Z.`);
    case "enumList": {
      // Array.from, so a hole in the list becomes a value that fails the check instead of being skipped.
      const list = Array.isArray(value) ? Array.from(value) : null;
      if (list && list.length <= spec.max && list.every(item => typeof item === "string" && spec.values.includes(item))) return list;
      throw invalid(`${label} must be a list of at most ${spec.max} of: ${spec.values.join(", ")}.`);
    }
    default:
      // A kind of param this version does not know is refused, never passed through unchecked.
      throw invalid(`${label} cannot be checked by this version of the staff API, so it was refused.`);
  }
}
