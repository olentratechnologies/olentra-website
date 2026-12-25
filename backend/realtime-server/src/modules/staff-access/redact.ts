import type { ValueRule } from "./read-table";

/**
 * Helpers that take private fields out of a staff API result before it leaves the server.
 * They expect plain JSON values (what JSON.parse gives) and never change what they are handed:
 * each returns a new value that shares the parts it left alone, so a result the domain keeps in
 * a cache can never be damaged by a read.
 */

/**
 * Removed from every staff API result at any depth, whatever the method. Matched by the whole
 * key name, so "ip" never touches "tip" or "description". Anything else that must go for one
 * method is listed in that method's `drop` paths in the read table.
 */
export const NEVER_KEYS: readonly string[] = [
  "ip", "ipAddress", "userAgent", "typedName",
  "resumeAttachmentId", "attachmentId", "fileId", "coverImageId",
  "zoomMeetingId", "joinUrl", "startUrl", "hostEmail", "meetingUrl", "inviteLink",
  "tokenHash", "claimHash", "passwordHash", "sessionVersion", "signedFrom",
  "accountId", "reviewerAccountId", "actorId",
];
const NEVER = new Set(NEVER_KEYS);

/**
 * A file's id never leaves, and without it a caller could not tell whether there is a file at
 * all. So where one of these two keys is taken out, a flag in the same object says it instead:
 * true when the key held an id, false when it held none. An id is text that is not empty, which
 * is how the applications list itself tells who has a resume (app/command-dispatcher.ts:684), and
 * "none" is stored as empty text or null. A value of any other kind was never a file's id: a
 * score, say, under a criterion that happens to carry the name, since ids are made from labels
 * (modules/public-assignments/assignment-config.mjs:45). It goes without leaving a flag. An
 * object that never had the key gets no flag either.
 */
const FILE_FLAGS = new Map([["resumeAttachmentId", "hasResume"], ["attachmentId", "hasAttachment"]]);

type Bag = Record<string, unknown>;
const isObject = (value: unknown): value is Bag => typeof value === "object" && value !== null;

/** The same list when nothing changed, so untouched parts of a result are shared, not copied. */
function mapShared(list: unknown[], change: (item: unknown) => unknown): unknown[] {
  let copy: unknown[] | null = null;
  for (let index = 0; index < list.length; index++) {
    const item = list[index], next = change(item);
    if (next !== item) (copy ??= list.slice())[index] = next;
  }
  return copy ?? list;
}

// Apart from the two file flags, only keys the source object already has are ever set or deleted
// on a copy. Spreading keeps even a key named "__proto__" (JSON.parse can produce one) as an
// ordinary own key, so writing to it changes that key and never the copy's prototype.
function withKey(bag: Bag, key: string, value: unknown): Bag {
  const copy = { ...bag };
  copy[key] = value;
  return copy;
}
function withoutKey(bag: Bag, key: string): Bag {
  const copy = { ...bag };
  delete copy[key];
  return copy;
}

/**
 * A copy of `value` without any of the never-keys, at any depth and inside lists. Where a resume
 * or attachment id is taken out, `hasResume` or `hasAttachment` says whether there was one.
 */
export function removeNeverFields<T>(value: T): T {
  return strip(value) as T;
}
function strip(value: unknown): unknown {
  if (Array.isArray(value)) return mapShared(value, strip);
  if (!isObject(value)) return value;
  let copy: Bag | null = null;
  for (const key of Object.keys(value)) {
    if (NEVER.has(key)) {
      delete (copy ??= { ...value })[key];
      const flag = FILE_FLAGS.get(key), id = value[key];
      // A field of that name the result already has is the handler's own answer, so it is kept as it is.
      if (flag && !Object.hasOwn(value, flag) && (typeof id === "string" || id === null)) copy[flag] = id !== null && id !== "";
      continue;
    }
    const item = value[key], next = strip(item);
    if (next !== item) (copy ??= { ...value })[key] = next;
  }
  return copy ?? value;
}

type Kept = { leaf: boolean; next: Map<string, Kept> };
/**
 * A copy of `value` with nothing but the fields the dotted paths name. "*" stands for every item of a
 * list or every value of a map. A path must end at a text, a number, a switch, or a list of those: an
 * object standing where the path's author expected a value is left out, and so is an empty shell.
 */
export function keepPaths(value: unknown, paths: readonly string[]): unknown {
  const root: Kept = { leaf: false, next: new Map() };
  for (const path of paths) {
    let at = root;
    for (const segment of path.split(".")) { let next = at.next.get(segment); if (!next) at.next.set(segment, next = { leaf: false, next: new Map() }); at = next; }
    at.leaf = true;
  }
  const plain = (item: unknown) => item === null || ["string", "number", "boolean"].includes(typeof item);
  const keep = (item: unknown, rules: Kept[]): unknown => {
    if (rules.some(rule => rule.leaf) && (plain(item) || (Array.isArray(item) && item.every(plain)))) return item;
    const deeper = (name: string) => rules.flatMap(rule => [rule.next.get(name), rule.next.get("*")].filter(found => found !== undefined));
    if (Array.isArray(item)) { const every = rules.flatMap(rule => rule.next.get("*") ?? []); return every.length ? item.map(row => keep(row, every)).filter(row => row !== undefined) : undefined; }
    if (!isObject(item)) return undefined;
    const out: Bag = Object.create(null);
    let some = false;
    for (const name of Object.keys(item)) { const found = deeper(name); if (!found.length) continue; const kept = keep(item[name], found); if (kept !== undefined) { out[name] = kept; some = true; } }
    return some || !Object.keys(item).length ? { ...out } : undefined;
  };
  return keep(value, [root]) ?? null;
}

/**
 * A copy of `value` without the fields the dotted paths name ("items.*.phone",
 * "offer.policyAcceptance.ip"). "*" stands for every item of a list. A path that leads nowhere
 * is skipped. Where a result is shaped differently from what the path's author expected, the
 * path still removes rather than doing nothing: a plain name met at a list is looked up in every
 * item, and "*" met at an object stands for every value in it.
 */
export function removePaths<T>(value: T, paths: readonly string[] | undefined): T {
  let current: unknown = value;
  for (const path of paths || []) current = without(current, path.split("."), 0);
  return current as T;
}
function without(value: unknown, path: string[], index: number): unknown {
  const segment = path[index]!, last = index === path.length - 1, every = segment === "*";
  if (Array.isArray(value)) {
    if (every && last) return value.length ? [] : value;
    return mapShared(value, item => without(item, path, every ? index + 1 : index));
  }
  if (!isObject(value)) return value;
  if (every) {
    const keys = Object.keys(value);
    if (last) return keys.length ? {} : value;
    let copy: Bag | null = null;
    for (const key of keys) {
      const item = value[key], next = without(item, path, index + 1);
      if (next !== item) (copy ??= { ...value })[key] = next;
    }
    return copy ?? value;
  }
  if (!Object.hasOwn(value, segment)) return value;
  if (last) return withoutKey(value, segment);
  const item = value[segment], next = without(item, path, index + 1);
  return next === item ? value : withKey(value, segment, next);
}

/** What each place a dotted path leads to becomes, read the way removePaths reads a path. A list met at the end is gone through item by item. */
function changeAt(value: unknown, path: string[], index: number, change: (found: unknown) => unknown): unknown {
  if (Array.isArray(value)) {
    const next = path[index] === "*" ? index + 1 : index;
    return mapShared(value, item => changeAt(item, path, next, change));
  }
  if (index >= path.length) return change(value);
  if (!isObject(value)) return value;
  const segment = path[index]!;
  if (segment === "*") {
    let copy: Bag | null = null;
    for (const key of Object.keys(value)) {
      const item = value[key], next = changeAt(item, path, index + 1, change);
      if (next !== item) (copy ??= { ...value })[key] = next;
    }
    return copy ?? value;
  }
  if (!Object.hasOwn(value, segment)) return value;
  const item = value[segment], next = changeAt(item, path, index + 1, change);
  return next === item ? value : withKey(value, segment, next);
}

/**
 * A copy of `value` after the value rules of the read table: what a path alone cannot take out,
 * because it depends on what a value says. A "where" rule takes fields out of the objects its
 * path leads to when another of their fields holds one of the listed values. A "startsWith" rule
 * replaces the texts its path leads to that begin that way; with an empty beginning, every text
 * that is not empty. A path that leads nowhere is skipped.
 */
export function applyValueRules<T>(value: T, rules: readonly ValueRule[] | undefined): T {
  let current: unknown = value;
  for (const rule of rules || []) {
    current = changeAt(current, rule.path.split("."), 0, "where" in rule
      ? found => {
          if (!isObject(found) || !Object.hasOwn(found, rule.where) || !rule.is.includes(found[rule.where] as string | boolean)) return found;
          let copy: Bag | null = null;
          for (const name of rule.remove) if (Object.hasOwn(found, name)) delete (copy ??= { ...found })[name];
          return copy ?? found;
        }
      : found => typeof found === "string" && found !== "" && found.startsWith(rule.startsWith) ? rule.becomes : found);
  }
  return current as T;
}

// Application ids are "OL-" plus a random UUID wherever one is made: command-dispatcher.ts
// (application.submit) and scripts/seed-test-accounts.ts both use id("OL").
const APPLICATION_ID = /OL-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Every application id that appears anywhere in a serialised result, each listed once. */
export function applicationIdsIn(text: string): string[] {
  return [...new Set(text.match(APPLICATION_ID) || [])];
}

/**
 * Every id a result names a person by, each listed once: the text under a key named
 * "applicationId" and each text in a list under a key named "applicationIds", at any depth.
 * These are taken by the key, not by what the id looks like, so a person stored under an id of
 * another shape is found as well. Either key may hold one id or a list of them.
 */
export function applicationIdsNamedIn(value: unknown): string[] {
  const found = new Set<string>();
  const take = (held: unknown) => {
    if (typeof held === "string") found.add(held);
    else if (Array.isArray(held)) held.forEach(take);
  };
  const walk = (part: unknown) => {
    if (Array.isArray(part)) { part.forEach(walk); return; }
    if (!isObject(part)) return;
    for (const key of Object.keys(part)) {
      if (key === "applicationId" || key === "applicationIds") take(part[key]);
      walk(part[key]);
    }
  };
  walk(value);
  return [...found];
}

export type RowSlice = { offset: number; limit: number; total: number };

/**
 * One page of the list at `rowsPath` (plain names joined by dots; "" when the result itself is
 * the list): a copy of `value` holding only rows offset to offset + limit, and how many rows
 * there were. Null when the path does not lead to a list, so the caller can leave the result as it is.
 */
export function sliceRows<T>(value: T, rowsPath: string, { offset, limit }: { offset: number; limit: number }): { value: T; slice: RowSlice } | null {
  const names = rowsPath === "" ? [] : rowsPath.split("."), parents: Bag[] = [];
  let rows: unknown = value;
  for (const name of names) {
    if (!isObject(rows) || Array.isArray(rows) || !Object.hasOwn(rows, name)) return null;
    parents.push(rows);
    rows = rows[name];
  }
  if (!Array.isArray(rows)) return null;
  let next: unknown = rows.slice(offset, offset + limit);
  for (let depth = names.length - 1; depth >= 0; depth--) next = withKey(parents[depth]!, names[depth]!, next);
  return { value: next as T, slice: { offset, limit, total: rows.length } };
}
