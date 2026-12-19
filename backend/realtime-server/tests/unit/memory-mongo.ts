// A small in-memory stand-in for the MongoDB driver, enough for domain tests that need
// several collections to behave consistently (filters, updates, sorting) without a database.
type Doc = Record<string, any>;

const isOperatorObject = (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date) && Object.keys(value as Doc).some(key => key.startsWith("$"));
const comparable = (value: unknown) => value instanceof Date ? value.getTime() : value;
const equal = (a: unknown, b: unknown) => comparable(a) === comparable(b) || (Array.isArray(a) && a.some(item => comparable(item) === comparable(b)));
const read = (doc: Doc, path: string) => path.split(".").reduce<any>((value, key) => value?.[key], doc);
const clone = <T>(value: T): T => structuredClone(value);

export function matches(doc: Doc, filter: Doc = {}): boolean {
  for (const [key, condition] of Object.entries(filter)) {
    if (key === "$or") { if (!(condition as Doc[]).some(part => matches(doc, part))) return false; continue; }
    if (key === "$and") { if (!(condition as Doc[]).every(part => matches(doc, part))) return false; continue; }
    const value = read(doc, key);
    if (!isOperatorObject(condition)) { if (!(condition === null ? value == null : equal(value, condition))) return false; continue; }
    for (const [op, arg] of Object.entries(condition as Doc)) {
      const left = comparable(value) as any, right = comparable(arg) as any;
      if (op === "$eq" && !equal(value, arg)) return false;
      if (op === "$ne" && equal(value, arg)) return false;
      if (op === "$exists" && (value !== undefined) !== Boolean(arg)) return false;
      if (op === "$gt" && !(value != null && left > right)) return false;
      if (op === "$gte" && !(value != null && left >= right)) return false;
      if (op === "$lt" && !(value != null && left < right)) return false;
      if (op === "$lte" && !(value != null && left <= right)) return false;
      if (op === "$in" && !(arg as unknown[]).some(item => equal(value, item))) return false;
      if (op === "$nin" && (arg as unknown[]).some(item => equal(value, item))) return false;
      if (op === "$type" && arg === "string" && typeof value !== "string") return false;
      if (op === "$regex" && !new RegExp(String(arg), (condition as Doc).$options || "").test(String(value ?? ""))) return false;
    }
  }
  return true;
}

function setPath(doc: Doc, path: string, value: unknown, arrayFilters: Doc[] = []) {
  const parts = path.split(".");
  const filtered = parts.findIndex(part => /^\$\[\w+\]$/.test(part));
  if (filtered >= 0) {
    const name = parts[filtered].slice(2, -1);
    const filter = arrayFilters.find(item => Object.keys(item).some(key => key.startsWith(`${name}.`))) || {};
    const elementFilter = Object.fromEntries(Object.entries(filter).map(([key, val]) => [key.slice(name.length + 1), val]));
    const list = read(doc, parts.slice(0, filtered).join("."));
    for (const element of Array.isArray(list) ? list : []) if (matches(element, elementFilter)) setPath(element, parts.slice(filtered + 1).join("."), value);
    return;
  }
  let target = doc;
  for (const part of parts.slice(0, -1)) target = target[part] ??= {};
  target[parts.at(-1)!] = value;
}
function unsetPath(doc: Doc, path: string) {
  const parts = path.split(".");
  const parent = parts.slice(0, -1).reduce<any>((value, key) => value?.[key], doc);
  if (parent) delete parent[parts.at(-1)!];
}
function applyUpdate(doc: Doc, update: Doc, { inserting = false, arrayFilters = [] as Doc[] } = {}) {
  for (const [path, value] of Object.entries(update.$set || {})) setPath(doc, path, clone(value), arrayFilters);
  if (inserting) for (const [path, value] of Object.entries(update.$setOnInsert || {})) setPath(doc, path, clone(value));
  for (const path of Object.keys(update.$unset || {})) unsetPath(doc, path);
  for (const [path, value] of Object.entries(update.$inc || {})) setPath(doc, path, (Number(read(doc, path)) || 0) + Number(value));
  for (const [path, value] of Object.entries(update.$max || {})) { const current = read(doc, path); if (current == null || (comparable(value) as any) > (comparable(current) as any)) setPath(doc, path, clone(value)); }
  for (const [path, value] of Object.entries(update.$min || {})) { const current = read(doc, path); if (current == null || (comparable(value) as any) < (comparable(current) as any)) setPath(doc, path, clone(value)); }
  for (const [path, value] of Object.entries(update.$pull || {})) {
    const list = read(doc, path);
    if (Array.isArray(list)) setPath(doc, path, list.filter(item => !equal(item, value)));
  }
  for (const [path, value] of Object.entries(update.$push || {})) {
    const added: unknown[] = Array.isArray((value as Doc)?.$each) ? (value as Doc).$each : [value];
    if (!Array.isArray(read(doc, path))) setPath(doc, path, []);
    read(doc, path).push(...added.map(clone));
  }
  for (const [path, value] of Object.entries(update.$addToSet || {})) {
    const added: unknown[] = Array.isArray((value as Doc)?.$each) ? (value as Doc).$each : [value];
    if (!Array.isArray(read(doc, path))) setPath(doc, path, []);
    const list: unknown[] = read(doc, path);
    for (const entry of added) if (!list.some(item => equal(item, entry))) list.push(clone(entry));
  }
}
function sortRows(rows: Doc[], spec?: Doc) {
  if (!spec) return rows;
  return [...rows].sort((a, b) => {
    for (const [key, direction] of Object.entries(spec)) {
      const left = comparable(read(a, key)) as any, right = comparable(read(b, key)) as any;
      if (left === right) continue;
      return (left > right ? 1 : -1) * (direction === -1 ? -1 : 1);
    }
    return 0;
  });
}
const duplicateKey = (keyPattern: Doc) => Object.assign(new Error("E11000 duplicate key error"), { code: 11000, keyPattern });

export function createMemoryCollection(uniqueFields: string[] = []) {
  const rows: Doc[] = [];
  const conflict = (doc: Doc, except?: Doc) => {
    if (rows.some(row => row !== except && row._id === doc._id)) return duplicateKey({ _id: 1 });
    for (const field of uniqueFields) {
      const value = read(doc, field);
      if (value != null && rows.some(row => row !== except && equal(read(row, field), value))) return duplicateKey({ [field]: 1 });
    }
    return null;
  };
  const insert = (doc: Doc) => {
    const row = clone(doc);
    const error = conflict(row);
    if (error) throw error;
    rows.push(row);
  };
  const cursor = (found: Doc[], options: Doc = {}) => {
    let sorted = sortRows(found, options.sort), limit = options.limit ?? Infinity, offset = 0;
    return {
      sort(spec: Doc) { sorted = sortRows(sorted, spec); return this; },
      skip(count: number) { offset = count; return this; },
      limit(count: number) { limit = count; return this; },
      project() { return this; },
      async toArray() { return sorted.slice(offset, offset + limit).map(clone); },
    };
  };
  return {
    rows,
    async findOne(filter: Doc = {}, options: Doc = {}) { const row = sortRows(rows.filter(item => matches(item, filter)), options.sort)[0]; return row ? clone(row) : null; },
    find(filter: Doc = {}, options: Doc = {}) { return cursor(rows.filter(row => matches(row, filter)), options); },
    async countDocuments(filter: Doc = {}) { return rows.filter(row => matches(row, filter)).length; },
    async insertOne(doc: Doc) { insert(doc); return { insertedId: doc._id }; },
    async insertMany(docs: Doc[]) { for (const doc of docs) insert(doc); return { insertedCount: docs.length }; },
    async updateOne(filter: Doc, update: Doc, options: Doc = {}) {
      const row = rows.find(item => matches(item, filter));
      if (!row) {
        if (!options.upsert) return { matchedCount: 0, modifiedCount: 0 };
        const created: Doc = Object.fromEntries(Object.entries(filter).filter(([, value]) => !isOperatorObject(value)));
        applyUpdate(created, update, { inserting: true });
        insert(created);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      }
      const next = clone(row);
      applyUpdate(next, update, { arrayFilters: options.arrayFilters });
      const error = conflict(next, row);
      if (error) throw error;
      Object.keys(row).forEach(key => delete row[key]);
      Object.assign(row, next);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(filter: Doc, update: Doc) {
      const found = rows.filter(item => matches(item, filter));
      for (const row of found) applyUpdate(row, update);
      return { matchedCount: found.length, modifiedCount: found.length };
    },
    async findOneAndUpdate(filter: Doc, update: Doc, options: Doc = {}) {
      const row = sortRows(rows.filter(item => matches(item, filter)), options.sort)[0];
      if (!row) return null;
      const before = clone(row);
      applyUpdate(row, update, { arrayFilters: options.arrayFilters });
      return clone(options.returnDocument === "after" ? row : before);
    },
    async deleteOne(filter: Doc) { const index = rows.findIndex(item => matches(item, filter)); if (index >= 0) rows.splice(index, 1); return { deletedCount: index >= 0 ? 1 : 0 }; },
    async deleteMany(filter: Doc) { let count = 0; for (let index = rows.length - 1; index >= 0; index--) if (matches(rows[index], filter)) { rows.splice(index, 1); count++; } return { deletedCount: count }; },
    // Aggregations (analytics) aren't modelled here: they return nothing.
    aggregate() { return { async toArray() { return []; } }; },
    async distinct(field: string, filter: Doc = {}) { return [...new Set(rows.filter(row => matches(row, filter)).map(row => read(row, field)))]; },
    async createIndex() { return "index"; },
    async dropIndex() { return undefined; },
  };
}

/** `db` and `client` to pass to createInternshipDomain. Collections are created on first use. */
export function createMemoryDb(uniqueFields: Record<string, string[]> = {}) {
  const collections = new Map<string, ReturnType<typeof createMemoryCollection>>();
  const collection = (name: string) => {
    if (!collections.has(name)) collections.set(name, createMemoryCollection(uniqueFields[name] || []));
    return collections.get(name)!;
  };
  const db = { collection };
  const client = { startSession: () => ({ withTransaction: async (run: () => Promise<unknown>) => { await run(); }, endSession: async () => {} }) };
  return { db, client, collection, seed: (name: string, docs: Doc[]) => { for (const doc of docs) collection(name).rows.push(clone(doc)); } };
}
