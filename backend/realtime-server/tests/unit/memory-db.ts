/**
 * Minimal in-memory MongoDB for unit tests of the team and project services: enough
 * filters ($in, $nin, $ne, $exists, $regex, $gt/$gte/$lt/$lte, $or, $and) and updates ($set, $unset, $inc,
 * $addToSet, $pull) to run them for real against several interns' data at once.
 */
const get = (doc: any, path: string): any[] => {
  const [head, ...rest] = path.split(".");
  const value = doc?.[head!];
  if (!rest.length) return Array.isArray(value) ? [value, ...value] : [value];
  if (/^\d+$/.test(rest[0]!) && Array.isArray(value)) return [value[Number(rest[0])]];
  return (Array.isArray(value) ? value : [value]).flatMap(item => get(item, rest.join(".")));
};
const test1 = (values: any[], condition: any): boolean => {
  if (condition && typeof condition === "object" && !Array.isArray(condition)) {
    if ("$in" in condition) return values.some(v => condition.$in.includes(v));
    if ("$nin" in condition) return values.every(v => !condition.$nin.includes(v));
    if ("$ne" in condition) return values.every(v => v !== condition.$ne);
    if ("$exists" in condition) return values.some(v => v !== undefined) === condition.$exists;
    if ("$regex" in condition) { const re = new RegExp(condition.$regex, condition.$options); return values.some(v => typeof v === "string" && re.test(v)); }
    const ranges = ["$gt", "$gte", "$lt", "$lte"].filter(op => op in condition);
    if (ranges.length) return values.some(v => v !== undefined && v !== null && ranges.every(op => op === "$gt" ? v > condition.$gt : op === "$gte" ? v >= condition.$gte : op === "$lt" ? v < condition.$lt : v <= condition.$lte));
  }
  return values.some(v => v === condition);
};
const matches = (doc: any, filter: any = {}): boolean => Object.entries(filter).every(([key, condition]: [string, any]) =>
  key === "$or" ? condition.some((part: any) => matches(doc, part)) : key === "$and" ? condition.every((part: any) => matches(doc, part)) : test1(get(doc, key), condition));
const setPath = (doc: any, path: string, value: any) => {
  const parts = path.split("."); let target = doc;
  for (const part of parts.slice(0, -1)) target = target[part] ??= {};
  if (value === undefined) delete target[parts.at(-1)!]; else target[parts.at(-1)!] = value;
};
export function memoryDb() {
  const tables = new Map<string, Map<string, any>>();
  const table = (name: string) => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name)!; };
  const cursor = (rows: any[]) => {
    let list = rows;
    const api: any = {
      sort: (spec: any) => { const [[key, dir]] = Object.entries(spec) as any; list = [...list].sort((a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? "")) * dir); return api; },
      skip: (n: number) => { list = list.slice(n); return api; },
      limit: (n: number) => { list = list.slice(0, n); return api; },
      project: () => api,
      toArray: async () => structuredClone(list),
      async *[Symbol.asyncIterator]() { yield* structuredClone(list); },
    };
    return api;
  };
  const apply = (doc: any, update: any) => {
    for (const [key, value] of Object.entries(update.$set || {})) setPath(doc, key, structuredClone(value));
    for (const key of Object.keys(update.$unset || {})) setPath(doc, key, undefined);
    for (const [key, value] of Object.entries(update.$inc || {})) setPath(doc, key, (get(doc, key)[0] || 0) + (value as number));
    for (const [key, value] of Object.entries(update.$addToSet || {}) as [string, any][]) {
      const list = doc[key] ??= []; for (const item of value?.$each ?? [value]) if (!list.includes(item)) list.push(item);
    }
    for (const [key, value] of Object.entries(update.$pull || {}) as [string, any][]) doc[key] = (doc[key] || []).filter((item: any) => value?.$in ? !value.$in.includes(item) : item !== value);
    for (const [key, value] of Object.entries(update.$push || {}) as [string, any][]) {
      const list = doc[key] ??= []; list.push(...structuredClone(value?.$each ?? [value]));
      if (typeof value?.$slice === "number" && value.$slice < 0) doc[key] = list.slice(value.$slice);
    }
  };
  const collection = (name: string): any => {
    const rows = table(name), find = (filter: any) => [...rows.values()].filter(doc => matches(doc, filter));
    return {
      createIndex: async () => {},
      find: (filter: any) => cursor(find(filter)),
      findOne: async (filter: any) => structuredClone(find(filter)[0] ?? null),
      countDocuments: async (filter: any) => find(filter).length,
      insertOne: async (doc: any) => { if (rows.has(doc._id)) throw Object.assign(new Error("duplicate"), { code: 11000 }); rows.set(doc._id, structuredClone(doc)); },
      insertMany: async (docs: any[]) => { for (const doc of docs) if (rows.has(doc._id)) throw Object.assign(new Error("duplicate"), { code: 11000 }); for (const doc of docs) rows.set(doc._id, structuredClone(doc)); },
      updateOne: async (filter: any, update: any, options: any = {}) => { let doc = find(filter)[0]; if (!doc && options.upsert) { doc = { _id: filter._id, ...structuredClone(update.$setOnInsert || {}) }; rows.set(doc._id, doc); } if (doc) apply(doc, update); return { matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 }; },
      findOneAndUpdate: async (filter: any, update: any, options: any = {}) => {
        let doc = find(filter)[0];
        if (!doc && options.upsert) { doc = { _id: filter._id, ...structuredClone(update.$setOnInsert || {}) }; rows.set(doc._id, doc); }
        if (!doc) return null;
        const before = structuredClone(doc); apply(doc, update);
        return structuredClone(options.returnDocument === "after" ? doc : before);
      },
      updateMany: async (filter: any, update: any) => { const docs = find(filter); docs.forEach(doc => apply(doc, update)); return { modifiedCount: docs.length }; },
      findOneAndDelete: async (filter: any) => { const doc = find(filter)[0]; if (doc) rows.delete(doc._id); return structuredClone(doc ?? null); },
      deleteMany: async (filter: any) => { const docs = find(filter); for (const doc of docs) rows.delete(doc._id); return { deletedCount: docs.length }; },
      aggregate: (pipeline: any[]) => {
        let list = [...rows.values()];
        for (const stage of pipeline) {
          if (stage.$match) list = list.filter(doc => matches(doc, stage.$match));
          if (stage.$group) {
            const groups = new Map<any, any>(), field = String(stage.$group._id).slice(1);
            for (const doc of list) {
              const key = doc[field] ?? null, group = groups.get(key) ?? { _id: key };
              for (const [out, spec] of Object.entries(stage.$group) as [string, any][]) {
                if (out === "_id") continue;
                if (spec.$sum) group[out] = (group[out] || 0) + spec.$sum;
                if (spec.$push) (group[out] ??= []).push(doc[String(spec.$push).slice(1)]);
              }
              groups.set(key, group);
            }
            list = [...groups.values()];
          }
        }
        return { toArray: async () => structuredClone(list) };
      },
    };
  };
  return { collection, rows: (name: string) => table(name) };
}
