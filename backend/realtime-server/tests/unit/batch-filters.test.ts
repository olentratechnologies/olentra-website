import { expect, test } from "bun:test";
import { createPublicAssignments, SEEDED_ASSIGNMENT_ID } from "../../src/modules/public-assignments/public-assignments";
import { cleanFilters } from "../../src/modules/views/views.service";
import { addCivilDays, endOfDayIst } from "../../src/modules/programs/offer-policy.mjs";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb, matches } from "./memory-mongo";

/**
 * The dashboard's Batch → Full-time / Part-time hierarchy: with `batch`, a page lists, counts and
 * acts on that batch only; with no batch (or "all"), everything is as before.
 */
const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const staff = (id: string, permissions: string[]): Principal => ({ id, role: "company", staffRole: `ROLE-${id}`, permissions, name: id, email: `${id}@example.test`, applicationId: null, sessionVersion: 1 } as any);
const intern = (applicationId: string): Principal => ({ id: `U-${applicationId}`, role: "intern", name: applicationId, email: `${applicationId}@x.test`, applicationId, sessionVersion: 1 } as any);
let seq = 0;
const key = () => `batch-filter-${String(++seq).padStart(6, "0")}`;
const today = civilToday();
const start = addCivilDays(today, 40);
const ids = (result: any) => result.items.map((item: any) => item.applicationId).sort();

// ---- A small aggregation runner, enough for the staff queries and analytics in these tests ----
type Doc = Record<string, any>;
const read = (doc: Doc, path: string) => path.split(".").reduce<any>((value, part) => value?.[part], doc);
function evaluate(doc: Doc, expr: any): any {
  if (typeof expr === "string" && expr.startsWith("$")) return read(doc, expr.slice(1));
  if (expr && typeof expr === "object" && "$substrBytes" in expr) { const [inner, from, length] = expr.$substrBytes; return String(evaluate(doc, inner) ?? "").slice(from, from + length); }
  if (expr && typeof expr === "object" && !Array.isArray(expr)) return Object.fromEntries(Object.entries(expr).map(([name, part]) => [name, evaluate(doc, part)]));
  return expr;
}
function aggregate(rows: Doc[], pipeline: Doc[], rowsOf: (name: string) => Doc[]): Doc[] {
  let list = rows.map(row => structuredClone(row));
  for (const stage of pipeline) {
    const [op, arg] = Object.entries(stage)[0] as [string, any];
    if (op === "$match") list = list.filter(doc => matches(doc, arg));
    else if (op === "$lookup") list = list.map(doc => {
      const local = read(doc, arg.localField), keys = Array.isArray(local) ? local : [local];
      return { ...doc, [arg.as]: aggregate(rowsOf(arg.from).filter(other => keys.some(value => value !== undefined && read(other, arg.foreignField) === value)), arg.pipeline || [], rowsOf) };
    });
    else if (op === "$project") list = list.map(doc => Object.fromEntries(Object.entries(doc).filter(([name]) => (name === "_id" && arg._id !== 0) || arg[name])));
    else if (op === "$unwind") {
      const spec = typeof arg === "string" ? { path: arg } : arg, field = String(spec.path).slice(1);
      list = list.flatMap(doc => {
        const items = doc[field];
        if (Array.isArray(items) && items.length) return items.map(item => ({ ...doc, [field]: item }));
        const { [field]: _dropped, ...rest } = doc;
        return spec.preserveNullAndEmptyArrays ? [rest] : [];
      });
    } else if (op === "$facet") list = [Object.fromEntries(Object.entries(arg).map(([name, stages]) => [name, aggregate(list, stages as Doc[], rowsOf)]))];
    else if (op === "$group") {
      const groups = new Map<string, Doc>();
      for (const doc of list) {
        const id = evaluate(doc, arg._id) ?? null, group = groups.get(JSON.stringify(id)) ?? { _id: id };
        for (const [name, acc] of Object.entries(arg) as [string, any][]) {
          if (name === "_id") continue;
          if ("$sum" in acc) group[name] = (group[name] || 0) + (typeof acc.$sum === "number" ? acc.$sum : Number(evaluate(doc, acc.$sum)) || 0);
          if ("$first" in acc && !(name in group)) group[name] = evaluate(doc, acc.$first);
        }
        groups.set(JSON.stringify(id), group);
      }
      list = [...groups.values()];
    } else if (op === "$sort") list = [...list].sort((a, b) => {
      for (const [path, direction] of Object.entries(arg) as [string, number][]) {
        const left = read(a, path), right = read(b, path);
        if (left !== right) return (left > right ? 1 : -1) * direction;
      }
      return 0;
    });
    else if (op === "$skip") list = list.slice(arg);
    else if (op === "$limit") list = list.slice(0, arg);
    else if (op === "$count") list = [{ [arg]: list.length }];
    else throw new Error(`Unsupported stage ${op}`);
  }
  return list;
}

/**
 * Batch 1: b1-ft and b1-pt (accepted offers), moved (joined, then moved to Batch 2 by an admin),
 * open-b1 (offer not answered), new-b1 (applied), done-b1 (completed, certificate).
 * Batch 2: b2-ft (accepted), open-b2, new-b2, done-b2 (completed, intern record has no batch, so
 * the application's counts), test-b2 (a test account).
 */
function setup() {
  const store = createMemoryDb();
  const app = (id: string, batch: string, schedule: string, status: string, extra: Doc = {}) => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status, schedule, batch, program: "Software Engineer Intern", programId: "software-engineer", version: 1, appliedOn: "2026-11-02T00:00:00.000Z", history: [], skills: ["React"], ...extra });
  store.seed("test_applications", [
    app("b1-ft", "Batch 1", "full_time", "Selected"), app("b1-pt", "Batch 1", "part_time", "Selected"), app("moved", "Batch 1", "full_time", "Joined"),
    app("open-b1", "Batch 1", "full_time", "Selected"), app("new-b1", "Batch 1", "full_time", "Applied"), app("done-b1", "Batch 1", "part_time", "Joined"),
    app("b2-ft", "Batch 2", "full_time", "Selected"), app("open-b2", "Batch 2", "full_time", "Selected"), app("new-b2", "Batch 2", "full_time", "Applied"), app("done-b2", "Batch 2", "full_time", "Joined"),
    app("test-b2", "Batch 2", "full_time", "Applied", { test: true }),
  ]);
  store.seed("test_offers", [
    ...["b1-ft", "b1-pt", "moved", "b2-ft", "done-b1", "done-b2"].map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted", startOn: start, currentVersion: 1 })),
    ...["open-b1", "open-b2"].map(id => ({ _id: `O-${id}`, applicationId: id, status: "Sent", startOn: start, expiresOn: endOfDayIst(addCivilDays(today, 5)), currentVersion: 1 })),
  ]);
  store.seed("test_interns", [
    { _id: "I-moved", applicationId: "moved", status: "Active", batch: "Batch 2" },
    { _id: "I-done-b1", applicationId: "done-b1", status: "Completed", batch: "Batch 1" },
    { _id: "I-done-b2", applicationId: "done-b2", status: "Completed" },
  ]);
  store.seed("test_certificates", ["moved", "done-b1", "done-b2"].map(id => ({ _id: `C-${id}`, internId: `I-${id}`, applicationId: id, recipient: `${id} Person`, certificateNumber: `OLENTRA-${id}`, program: "Software Engineer Intern", programId: "software-engineer", issuedOn: "2026-12-01", status: "Issued" })));
  store.seed("test_programs", [{ _id: "software-engineer", name: "Software Engineer Intern", status: "published", enabled: true, fee: 0, stipend: 0, order: 0, version: 1 }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  // Aggregations run for real here (the shared in-memory driver returns nothing for them).
  for (const name of ["test_applications", "test_interns", "test_certificates", "test_projects"]) {
    const target = store.collection(name) as any;
    target.collectionName = name;
    target.aggregate = (pipeline: Doc[]) => ({ toArray: async () => aggregate(target.rows, pipeline, (from: string) => store.collection(from).rows) });
  }
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async () => {} });
  const row = (collection: string, id: string) => store.collection(`test_${collection}`).rows.find(item => item._id === id)!;
  return { store, domain, row };
}

test("offer.list: one batch's offers, the intern's own batch winning; no batch or 'all' lists everyone", async () => {
  const { domain } = setup();
  const list = (params: Doc = {}) => domain.execute("offer.list", { pageSize: 100, ...params }, admin, "");
  const everyone = await list();
  expect(everyone.total).toBe(8);
  expect((await list({ batch: "all" })).total).toBe(8);
  expect((await list({ batch: "" })).total).toBe(8);
  const second = await list({ batch: "Batch 2" });
  expect(ids(second)).toEqual(["b2-ft", "done-b2", "moved", "open-b2"]);
  expect(second.items.every((item: any) => item.batch === "Batch 2")).toBe(true);
  expect(second.counts.schedules).toEqual({ full_time: 4 });
  expect(ids(await list({ batch: "Batch 1", schedule: "part_time" }))).toEqual(["b1-pt", "done-b1"]);
  expect(everyone.items.find((item: any) => item.applicationId === "moved").batch).toBe("Batch 2");
});

test("offer.extendMany with a batch never extends another batch's offer", async () => {
  const { domain, row } = setup();
  expect(ids(await domain.execute("offer.extendable", { batch: "Batch 2" }, admin, ""))).toEqual(["open-b2"]);
  expect(ids(await domain.execute("offer.extendable", {}, admin, ""))).toEqual(["open-b1", "open-b2"]);
  const before = row("offers", "O-open-b2").expiresOn;
  const result = await domain.execute("offer.extendMany", { applicationIds: ["open-b1", "open-b2"], days: 3, batch: "Batch 1" }, admin, key());
  expect(result.applicationIds).toEqual(["open-b1"]);
  expect(result.skipped.map((item: any) => item.applicationId)).toEqual(["open-b2"]);
  expect(row("offers", "O-open-b2").expiresOn).toBe(before);
  expect(row("offers", "O-open-b1").expiresOn > before).toBe(true);
});

test("onboarding.remindAll with a batch reminds only that batch", async () => {
  const { domain, row } = setup();
  expect(ids(await domain.execute("onboarding.pending", { batch: "all" }, admin, ""))).toEqual(["b1-ft", "b1-pt", "b2-ft", "moved"]);
  expect(ids(await domain.execute("onboarding.pending", { batch: "Batch 1" }, admin, ""))).toEqual(["b1-ft", "b1-pt"]);
  const result = await domain.execute("onboarding.remindAll", { batch: "Batch 2" }, admin, key());
  expect(result.applicationIds.sort()).toEqual(["b2-ft", "moved"]);
  expect(row("offers", "O-moved").onboardingReminderAt).toBeString();
  expect(row("offers", "O-b1-ft").onboardingReminderAt).toBeUndefined();
  expect(row("offers", "O-b1-pt").onboardingReminderAt).toBeUndefined();
});

test("assessment.eligible and sendMany stay inside the batch", async () => {
  const { domain, store } = setup();
  const eligible = await domain.execute("assessment.eligible", { batch: "Batch 2" }, admin, "");
  expect(ids(eligible)).toEqual(["b2-ft", "moved"]);
  expect(eligible.items.map((item: any) => item.batch)).toEqual(["Batch 2", "Batch 2"]);
  expect(ids(await domain.execute("assessment.eligible", {}, admin, ""))).toEqual(["b1-ft", "b1-pt", "b2-ft", "moved"]);
  const sent = await domain.execute("assessment.sendMany", { applicationIds: ["b1-ft", "b2-ft"], batch: "Batch 1" }, admin, key());
  expect(sent).toMatchObject({ sent: 1, applicationIds: ["b1-ft"], skipped: [{ applicationId: "b2-ft" }] });
  expect(store.collection("test_assessments").rows.map(item => item.applicationId)).toEqual(["b1-ft"]);
  const listed = await domain.execute("assessment.list", { batch: "Batch 1" }, admin, "");
  expect(listed.items.map((item: any) => [item.applicationId, item.batch])).toEqual([["b1-ft", "Batch 1"]]);
  expect((await domain.execute("assessment.list", { batch: "Batch 2" }, admin, "")).total).toBe(0);
});

test("application.unprocessed and rejectMany: one batch only", async () => {
  const { domain, row } = setup();
  const second = await domain.execute("application.unprocessed", { batch: "Batch 2" }, admin, "");
  expect(ids(second)).toEqual(["new-b2"]);
  expect(second.items[0].batch).toBe("Batch 2");
  expect(ids(await domain.execute("application.unprocessed", {}, admin, ""))).toEqual(["new-b1", "new-b2"]);
  const result = await domain.execute("application.rejectMany", { applicationIds: ["new-b1", "new-b2"], batch: "Batch 1", sendEmail: false }, admin, key());
  expect(result.rejected).toBe(1);
  expect(result.skipped.map((item: any) => item.applicationId)).toEqual(["new-b2"]);
  expect(row("applications", "new-b1").status).toBe("Rejected");
  expect(row("applications", "new-b2").status).toBe("Applied");
});

test("slack.list and quidlo.list: one batch's interns, with their batch", async () => {
  const { domain } = setup();
  const slack = (params: Doc = {}) => domain.execute("slack.list", { pageSize: 100, ...params }, admin, "");
  expect(ids(await slack())).toEqual(["b1-ft", "b1-pt", "b2-ft", "moved"]);
  expect(ids(await slack({ batch: "all" }))).toEqual(["b1-ft", "b1-pt", "b2-ft", "moved"]);
  const second = await slack({ batch: "Batch 2" });
  expect(ids(second)).toEqual(["b2-ft", "moved"]);
  expect(second.counts.all).toBe(2);
  expect(ids(await slack({ batch: "Batch 1", schedule: "part_time" }))).toEqual(["b1-pt"]);
  const quidlo = await domain.execute("quidlo.list", { pageSize: 100, batch: "Batch 2" }, admin, "");
  expect(quidlo.items.map((item: any) => [item.applicationId, item.batch]).sort()).toEqual([["b2-ft", "Batch 2"], ["moved", "Batch 2"]]);
});

test("certificate.list: batch on the intern (else the application), schedule, and Full-time / Part-time counts", async () => {
  const { domain } = setup();
  const list = async (params: Doc = {}) => domain.execute("certificate.list", { pageSize: 100, ...params }, admin, "");
  const numbers = (result: any) => result.items.map((item: any) => item.id).sort();
  const everyone = await list();
  expect(numbers(everyone)).toEqual(["C-done-b1", "C-done-b2", "C-moved"]);
  expect(everyone.counts.schedules).toEqual({ full_time: 2, part_time: 1 });
  expect(numbers(await list({ batch: "all" }))).toEqual(["C-done-b1", "C-done-b2", "C-moved"]);
  expect(numbers(await list({ batch: "Batch 2" }))).toEqual(["C-done-b2", "C-moved"]);
  expect(numbers(await list({ batch: "Batch 1" }))).toEqual(["C-done-b1"]);
  // The schedule narrows the list; the schedule counts still show both, within the batch.
  const partTime = await list({ schedule: "part_time" });
  expect(numbers(partTime)).toEqual(["C-done-b1"]);
  expect(partTime.total).toBe(1);
  expect(partTime.counts.schedules).toEqual({ full_time: 2, part_time: 1 });
  const none = await list({ batch: "Batch 2", schedule: "part_time" });
  expect(none.total).toBe(0);
  expect(none.counts.schedules).toEqual({ full_time: 2 });
});

test("handbook.list: with a batch, only handbooks for everyone or that batch, counted over its interns", async () => {
  const { domain, store } = setup();
  const handbook = (id: string, batches: string[], createdAt: string) => ({ _id: id, title: id, summary: "", audience: { batches, schedules: [], programIds: [] }, requireAck: true, lockWork: false, status: "Published", version: 1, requiredVersion: 1, createdAt, updatedAt: createdAt, draftBody: "x" });
  store.seed("test_handbooks", [handbook("HB-all", [], "2026-12-01"), handbook("HB-b1", ["Batch 1"], "2026-12-02"), handbook("HB-b2", ["Batch 2"], "2026-12-03")]);
  const list = (params: Doc = {}) => domain.execute("handbook.list", params, admin, "");
  const everyone = await list();
  expect(everyone.items.map((item: any) => [item.id, item.audienceCount])).toEqual([["HB-all", 4], ["HB-b1", 2], ["HB-b2", 2]]);
  expect(everyone.batches.map((item: any) => item.name)).toEqual(["Batch 1", "Batch 2"]);
  expect((await list({ batch: "all" })).items).toHaveLength(3);
  expect((await list({ batch: "Batch 2" })).items.map((item: any) => [item.id, item.audienceCount])).toEqual([["HB-all", 2], ["HB-b2", 2]]);
  const tracking = await domain.execute("handbook.tracking", { id: "HB-all", batch: "Batch 1" }, admin, "");
  expect(ids(tracking)).toEqual(["b1-ft", "b1-pt", "done-b1"]);
});

test("public assignments: applicants of one batch and schedule, with both on each row", async () => {
  const { store } = setup();
  const module = createPublicAssignments({ collection: name => store.db.collection(`test_${name}`) as any, transact: async (_key, _actor, _input, fn) => fn({} as any), enqueue: async () => {} });
  await module.seed();
  const run = (method: string, params: Doc = {}) => module.execute(method, { assignmentId: SEEDED_ASSIGNMENT_ID, ...params }, admin, key());
  const eligible = await run("publicAssignment.eligible", { batch: "Batch 2" });
  expect(ids(eligible)).toEqual(["b2-ft", "done-b2", "new-b2", "open-b2"]);
  expect(eligible.items.every((item: any) => item.batch === "Batch 2" && item.schedule === "full_time")).toBe(true);
  expect(ids(await run("publicAssignment.eligible", { batch: "Batch 1", schedule: "part_time" }))).toEqual(["b1-pt", "done-b1"]);
  // A send with a batch leaves the other batch alone.
  const sent = await run("publicAssignment.send", { applicationIds: ["new-b1", "new-b2"], batch: "Batch 2" });
  expect(sent.applicationIds).toEqual(["new-b2"]);
  expect(sent.skipped.map((item: any) => item.applicationId)).toEqual(["new-b1"]);
  await run("publicAssignment.send", { applicationIds: ["new-b1"] });
  const all = await run("publicAssignment.submissions", { assignmentId: "" });
  expect(ids(all)).toEqual(["new-b1", "new-b2"]);
  const first = await run("publicAssignment.submissions", { assignmentId: "", batch: "Batch 1" });
  expect(first.items.map((item: any) => [item.applicationId, item.batch, item.schedule])).toEqual([["new-b1", "Batch 1", "full_time"]]);
  expect((await run("publicAssignment.submissions", { assignmentId: "", schedule: "part_time" })).total).toBe(0);
  const counts = async (params: Doc) => (await run("publicAssignment.list", params)).items.find((item: any) => item.id === SEEDED_ASSIGNMENT_ID).counts.sent;
  expect(await counts({})).toBe(2);
  expect(await counts({ batch: "Batch 1" })).toBe(1);
  // Reminding with a batch skips the other batch's copy.
  const copy = (id: string) => store.collection("test_applicant_assignments").rows.find(item => item.applicationId === id)!._id;
  const reminded = await run("publicAssignment.remind", { ids: [copy("new-b1"), copy("new-b2")], batch: "Batch 2" });
  expect(reminded.skipped.find((item: any) => item.id === copy("new-b1")).reason).toBe("Not in this batch or schedule.");
});

test("insights.staff: the Overview numbers for one batch and schedule, cached until analytics change", async () => {
  const { domain, row } = setup();
  const insights = (params: Doc = {}, actor: Principal = admin) => domain.execute("insights.staff", params, actor, "");
  const everyone = await insights();
  expect(everyone.totalApplications).toBe(10);
  expect((await insights({ batch: "all" })).totalApplications).toBe(10);
  const second = await insights({ batch: "Batch 2" });
  // moved applied in Batch 1 but was moved to Batch 2; the test account only counts in Test mode.
  expect(second).toMatchObject({ totalApplications: 5, statusCounts: { Selected: 2, Applied: 1, Joined: 2 }, byProgram: { "software-engineer": 5 }, skills: [{ name: "React", count: 5 }] });
  expect(second.months.find((month: any) => month.month === "2026-11").applications).toBe(5);
  expect((await insights({ batch: "Batch 1" })).totalApplications).toBe(5);
  expect((await insights({ schedule: "part_time" })).statusCounts).toEqual({ Selected: 1, Joined: 1 });
  expect((await insights({ batch: "Batch 2", schedule: "part_time" })).totalApplications).toBe(0);
  expect((await insights({ batch: "Batch 2", testMode: true })).totalApplications).toBe(1);
  // Same shape as the snapshot's analytics.
  expect(Object.keys(second).sort()).toEqual(["byProgram", "months", "previousMonths", "skills", "statusCounts", "totalApplications", "views"]);
  // Cached per batch until the analytics are invalidated.
  row("applications", "new-b2").batch = "Batch 1";
  expect((await insights({ batch: "Batch 2" })).totalApplications).toBe(5);
  domain.invalidateAnalytics();
  expect((await insights({ batch: "Batch 2" })).totalApplications).toBe(4);
  // Same permission as the analytics: overview.read.
  expect((await insights({ batch: "Batch 1" }, staff("viewer", ["overview.read"]))).totalApplications).toBe(6);
  await expect(insights({}, staff("reader", ["applications.read"]))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(insights({}, intern("b1-ft"))).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("activity: the feed narrows to one batch, but one intern opened by id still shows", async () => {
  const { domain, store } = setup();
  const event = (n: number, applicationId: string) => ({ _id: `AEV-0000000${n}-0000-7000-8000-000000000000`, kind: "page", label: "Dashboard", applicationId, accountId: `U-${applicationId}`, name: `${applicationId} Person`, programId: "software-engineer", test: false, occurredAt: new Date(Date.now() - n * 60_000) });
  store.seed("test_activity_events", [event(1, "moved"), event(2, "b1-ft"), event(3, "b2-ft")]);
  const feed = async (params: Doc) => [...new Set((await domain.execute("activity.feed", params, admin, "")).items.map((item: any) => item.applicationId))].sort();
  expect(await feed({})).toEqual(["b1-ft", "b2-ft", "moved"]);
  expect(await feed({ batch: "Batch 2" })).toEqual(["b2-ft", "moved"]);
  expect(await feed({ batch: "Batch 1", schedule: "full_time" })).toEqual(["b1-ft"]);
  expect(await feed({ batch: "Batch 2", applicationId: "b1-ft" })).toEqual(["b1-ft"]);
});

test("saved views remember Full-time / Part-time, and nothing else for schedule", () => {
  expect(cleanFilters({ schedule: "part_time", batch: "Batch 2" })).toEqual({ schedule: "part_time", batch: "Batch 2" });
  expect(cleanFilters({ schedule: "all" })).toEqual({ schedule: "all" });
  expect(cleanFilters({ schedule: "weekends" })).toEqual({});
  expect(cleanFilters({ schedule: { $ne: 1 } })).toEqual({});
});
