import { expect, test } from "bun:test";
import { createHandbooks, handbookStatus, inAudience, validateHandbook } from "../../src/modules/handbooks/handbooks";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const intern = (applicationId: string): Principal => ({ id: `U-${applicationId}`, role: "intern", name: `${applicationId} Person`, email: `${applicationId}@x.test`, applicationId, sessionVersion: 1 } as any);
let seq = 0;
const key = () => `handbook-key-${String(++seq).padStart(6, "0")}`;
const BODY = "# Welcome\n\nHow the program works.\n\n## Conduct\n\nBe kind.";

/**
 * formal: accepted a formal offer (Batch 1, full-time). joined: active intern the admin moved to Batch 2 (part-time).
 * done: completed intern. dropped: dropped intern. gone: withdrew after accepting. open: offer not answered.
 */
function setup() {
  const store = createMemoryDb();
  const app = (id: string, status: string, schedule = "full_time") => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status, schedule, batch: "Batch 1", program: "Software Engineer Intern", version: 1 });
  store.seed("test_applications", [app("formal", "Selected"), app("joined", "Joined", "part_time"), app("done", "Joined"), app("dropped", "Joined"), app("gone", "Withdrawn"), app("open", "Selected")]);
  store.seed("test_offers", ["formal", "joined", "done", "dropped", "gone"].map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted", startOn: "2026-12-14", endOn: "2027-01-13" })).concat([{ _id: "O-open", applicationId: "open", status: "Sent", startOn: "2026-12-14" } as any]));
  store.seed("test_interns", [{ _id: "I-joined", applicationId: "joined", status: "Active", batch: "Batch 2" }, { _id: "I-done", applicationId: "done", status: "Completed", batch: "Batch 1" }, { _id: "I-dropped", applicationId: "dropped", status: "Dropped", batch: "Batch 1" }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  const flush = async () => { for (let i = 0; i < 4; i++) await domain.processOutbox(); };
  const create = (input: Record<string, unknown> = {}) => domain.execute("handbook.save", { title: "Olentra Intern Handbook", body: BODY, ...input }, admin, key());
  const publish = (id: string, input: Record<string, unknown> = {}) => domain.execute("handbook.publish", { id, ...input }, admin, key());
  const read = (who: string, id: string, version: number) => domain.execute("handbook.read", { id, version, end: true }, intern(who), "");
  const sign = (who: string, id: string, version: number, extra: Record<string, unknown> = {}) => domain.execute("handbook.acknowledge", { id, version, agree: true, name: `${who} Person`, ...extra }, intern(who), key());
  return { store, domain, sent, flush, create, publish, read, sign };
}

test("validation: audience is cleaned up and both schedules means everyone", () => {
  expect(validateHandbook({ title: " Handbook ", body: "x", audience: { batches: ["Batch 2", "Batch 1", "Batch 1", ""], schedules: ["full_time", "part_time"] } })).toMatchObject({ title: "Handbook", audience: { batches: ["Batch 1", "Batch 2"], schedules: [] }, requireAck: true, lockWork: true });
  expect(validateHandbook({ title: "Info", body: "x", requireAck: false, lockWork: true })).toMatchObject({ requireAck: false, lockWork: false });
  expect(() => validateHandbook({ title: "", body: "x" })).toThrow("title");
  expect(inAudience({ audience: { batches: ["Batch 2"], schedules: [] } }, { batch: "Batch 1", scheduleId: "full_time" })).toBe(false);
  expect(handbookStatus({ requireAck: true, version: 3, requiredVersion: 3 }, null, 2)).toBe("Needs re-acknowledging");
  expect(handbookStatus({ requireAck: true, version: 3, requiredVersion: 2 }, null, 2)).toBe("Acknowledged");
  expect(handbookStatus({ requireAck: true, version: 1, requiredVersion: 1 }, { openedAt: "x", readVersion: 1 }, 0)).toBe("Read");
});

test("drafts stay hidden; publishing reaches accepted, onboarding and active interns, once each", async () => {
  const { domain, sent, flush, create, publish } = setup();
  const draft = await create();
  expect(draft).toMatchObject({ status: "Draft", version: 0 });
  expect(await domain.execute("handbook.mine", { peek: true }, intern("formal"), "")).toEqual({ pending: 0, locked: false, handbooks: [] });

  const published = await publish(draft.id);
  expect(published).toMatchObject({ status: "Published", version: 1, requiredVersion: 1, important: true, invited: 2 });
  await flush();
  expect(sent.filter(notice => notice.status === "handbook-published").map(notice => notice.to).sort()).toEqual(["formal@x.test", "joined@x.test"]);
  expect(sent[0].handbook).toMatchObject({ title: "Olentra Intern Handbook", version: "1" });

  expect(await domain.execute("handbook.mine", { peek: true }, intern("formal"), "")).toMatchObject({ pending: 1, locked: true, handbooks: [{ title: "Olentra Intern Handbook", needsAck: true, locks: true }] });
  // A completed intern can read it but is never asked to acknowledge; others never see it.
  expect(await domain.execute("handbook.mine", { peek: true }, intern("done"), "")).toMatchObject({ pending: 0, locked: false, handbooks: [{ needsAck: false }] });
  for (const who of ["dropped", "gone", "open"]) expect((await domain.execute("handbook.mine", { peek: true }, intern(who), "")).handbooks).toEqual([]);

  const list = await domain.execute("handbook.list", {}, admin, "");
  expect(list.items[0]).toMatchObject({ audienceCount: 2, acknowledgedCount: 0 });
  expect(list.batches).toEqual([{ name: "Batch 1", members: 2 }, { name: "Batch 2", members: 1 }]);
  // Publishing the same version again (a replayed request) sends nothing new.
  expect(await domain.execute("handbook.save", { id: draft.id, title: "Olentra Intern Handbook", body: BODY, audience: { batches: ["Batch 1", "Batch 2"] } }, admin, key())).toMatchObject({ status: "Published" });
  await flush();
  expect(sent.filter(notice => notice.status === "handbook-published")).toHaveLength(2);
});

test("batch and schedule targeting use the intern's current batch", async () => {
  const { domain, create, publish } = setup();
  const batch2 = await create({ title: "Batch 2 guide", audience: { batches: ["Batch 2"] } });
  await publish(batch2.id);
  const fullTime = await create({ title: "Full-time addendum", audience: { schedules: ["full_time"] } });
  await publish(fullTime.id);
  const titles = async (who: string) => (await domain.execute("handbook.mine", { peek: true }, intern(who), "")).handbooks.map((item: any) => item.title);
  expect(await titles("joined")).toEqual(["Batch 2 guide"]);
  expect(await titles("formal")).toEqual(["Full-time addendum"]);
  const tracking = await domain.execute("handbook.tracking", { id: fullTime.id }, admin, "");
  expect(tracking.items.map((item: any) => [item.applicationId, item.stage])).toEqual([["done", "Completed"], ["formal", "Offer accepted"]]);
});

test("acknowledging needs the box, a typed name, reading to the end and the current version", async () => {
  const { domain, create, publish, read, sign } = setup();
  const { id } = await create();
  await publish(id);
  await expect(sign("formal", id, 1, { agree: false })).rejects.toThrow("Tick the box");
  await expect(sign("formal", id, 1, { name: " " })).rejects.toThrow("full name");
  await expect(sign("formal", id, 1)).rejects.toThrow("Scroll to the end");
  await domain.execute("handbook.read", { id, version: 1 }, intern("formal"), "");
  expect((await domain.execute("handbook.tracking", { id }, admin, "")).items.find((item: any) => item.applicationId === "formal").status).toBe("Opened");
  await read("formal", id, 1);
  await expect(sign("formal", id, 2)).rejects.toThrow("just updated");
  expect(await sign("formal", id, 1)).toMatchObject({ acknowledged: true, version: 1, name: "formal Person" });
  const mine = await domain.execute("handbook.mine", {}, intern("formal"), "");
  expect(mine).toMatchObject({ pending: 0, locked: false, handbooks: [{ acknowledged: true, status: "Acknowledged", acknowledgement: { version: 1, name: "formal Person" }, body: BODY }] });
  const row = (await domain.execute("handbook.tracking", { id }, admin, "")).items.find((item: any) => item.applicationId === "formal");
  expect(row).toMatchObject({ status: "Acknowledged", blocked: "Already acknowledged.", acknowledgement: { version: 1 } });
  expect((await domain.execute("handbook.list", {}, admin, "")).items[0]).toMatchObject({ acknowledgedCount: 1 });
});

test("a minor fix keeps acknowledgements; an important change asks again and emails", async () => {
  const { domain, sent, flush, create, publish, read, sign } = setup();
  const { id } = await create();
  await publish(id);
  await read("formal", id, 1);
  await sign("formal", id, 1);
  await flush();
  const before = sent.length;

  await expect(publish(id)).rejects.toThrow("Nothing has changed");
  await domain.execute("handbook.save", { id, title: "Olentra Intern Handbook", body: `${BODY}\n\nTypo fixed.` }, admin, key());
  expect(await publish(id, { changeNote: "Typo" })).toMatchObject({ version: 2, requiredVersion: 1, invited: 0 });
  expect(await domain.execute("handbook.mine", { peek: true }, intern("formal"), "")).toMatchObject({ locked: false, handbooks: [{ acknowledged: true, version: 2 }] });

  await domain.execute("handbook.save", { id, title: "Olentra Intern Handbook", body: `${BODY}\n\n## Leave policy\n\nNew.` }, admin, key());
  expect(await publish(id, { important: true, changeNote: "Added the leave policy" })).toMatchObject({ version: 3, requiredVersion: 3, invited: 2 });
  await flush();
  const update = sent.slice(before).filter(notice => notice.status === "handbook-published");
  expect(update.map(notice => notice.to).sort()).toEqual(["formal@x.test", "joined@x.test"]);
  expect(update.find(notice => notice.to === "formal@x.test").handbook).toMatchObject({ updated: true, changeNote: "Added the leave policy" });
  const mine = await domain.execute("handbook.mine", {}, intern("formal"), "");
  expect(mine.handbooks[0]).toMatchObject({ needsAck: true, locks: true, status: "Needs re-acknowledging" });
  expect(mine.handbooks[0].changes.map((change: any) => [change.version, change.note])).toEqual([[3, "Added the leave policy"], [2, "Typo"]]);
  const history = await domain.execute("handbook.get", { id, version: 1 }, admin, "");
  expect(history.versions.map((entry: any) => [entry.version, entry.important, entry.acknowledgements])).toEqual([[3, true, 0], [2, false, 0], [1, true, 1]]);
  expect(history.shownVersion.body).toBe(BODY);
});

test("locked work waits for the handbook; unlocked, archived and acknowledged handbooks don't block", async () => {
  const { domain, create, publish, read, sign } = setup();
  // Starting a task that doesn't exist: blocked first while the handbook locks work, "not found" once it doesn't.
  const start = (who: string) => domain.execute("task.start", { taskId: "TASK-missing" }, intern(who), key());
  const { id } = await create();
  await publish(id);
  for (const method of ["onboarding.submit", "task.start", "submission.create", "worklog.submit"]) await expect(domain.execute(method, {}, intern("formal"), key())).rejects.toMatchObject({ code: "HANDBOOK_REQUIRED" });
  await expect(start("formal")).rejects.toMatchObject({ code: "HANDBOOK_REQUIRED" });
  // Reading is never blocked.
  expect(await domain.execute("handbook.mine", { peek: true }, intern("formal"), "")).toMatchObject({ locked: true });
  await read("formal", id, 1);
  await sign("formal", id, 1);
  await expect(start("formal")).rejects.toThrow("Task not found");

  // Information-only handbooks never lock.
  const info = await create({ title: "Slack etiquette", requireAck: false });
  await publish(info.id);
  await expect(start("joined")).rejects.toMatchObject({ code: "HANDBOOK_REQUIRED" });
  await domain.execute("handbook.archive", { id }, admin, key());
  await expect(start("joined")).rejects.toThrow("Task not found");
  expect((await domain.execute("handbook.mine", { peek: true }, intern("joined"), "")).handbooks.map((item: any) => item.title)).toEqual(["Slack etiquette"]);
  await expect(publish(id)).rejects.toThrow("Restore");
  await domain.execute("handbook.restore", { id }, admin, key());
  await expect(start("joined")).rejects.toMatchObject({ code: "HANDBOOK_REQUIRED" });
});

test("reminders: chosen interns, once an hour, dropped if they acknowledge before it goes out", async () => {
  const { domain, sent, flush, create, publish, read, sign } = setup();
  const { id } = await create();
  await publish(id);
  await flush();
  const tracking = await domain.execute("handbook.tracking", { id }, admin, "");
  expect(tracking.remindable).toBe(2);
  expect(tracking.items.find((item: any) => item.applicationId === "formal").delivery).toMatchObject({ status: "sent" });
  expect(await domain.execute("handbook.remind", { id, applicationIds: ["formal", "joined", "open"] }, admin, key())).toMatchObject({ reminded: 2, skipped: [{ applicationId: "open" }] });
  expect(await domain.execute("handbook.remind", { id, applicationIds: ["formal"] }, admin, key())).toMatchObject({ reminded: 0, skipped: [{ reason: "Reminded in the last hour." }] });
  await read("joined", id, 1);
  await sign("joined", id, 1);
  await flush();
  expect(sent.filter(notice => notice.status === "handbook-reminder").map(notice => notice.to)).toEqual(["formal@x.test"]);
  await expect(domain.execute("handbook.remind", { id, applicationIds: [] }, admin, key())).rejects.toThrow("Choose who to remind");
});

test("the hourly sweep invites interns who join the audience later, once per required version", async () => {
  const store = createMemoryDb();
  const collection = (name: string) => store.collection(`test_${name}`) as any;
  const queued: any[] = [];
  const service = createHandbooks({ collection, transact: (async (_key: string, _actor: any, _input: any, run: any) => run({})) as any, enqueue: async payload => { queued.push(payload); } });
  store.seed("test_applications", [{ _id: "a", name: "A", email: "a@x.test", status: "Selected", schedule: "full_time", batch: "Batch 1" }]);
  store.seed("test_offers", [{ _id: "O-a", applicationId: "a", status: "Accepted" }]);
  store.seed("test_handbooks", [{ _id: "HBK-1", title: "Handbook", status: "Published", requireAck: true, lockWork: true, version: 1, requiredVersion: 1, audience: { batches: [], schedules: [] } }]);
  expect(await service.sweepInvites()).toBe(1);
  expect(await service.sweepInvites()).toBe(0);
  store.seed("test_applications", [{ _id: "b", name: "B", email: "b@x.test", status: "Selected", schedule: "part_time", batch: "Batch 1" }]);
  store.seed("test_offers", [{ _id: "O-b", applicationId: "b", status: "Accepted" }]);
  expect(await service.sweepInvites()).toBe(1);
  expect(queued.map(payload => [payload.applicationId, payload.status, payload.handbookId])).toEqual([["a", "handbook-published", "HBK-1"], ["b", "handbook-published", "HBK-1"]]);
  expect(store.collection("test_notifications").rows.map(row => row.href)).toEqual(["/intern/portal/handbook", "/intern/portal/handbook"]);
});

test("only admins manage handbooks; only never-published drafts can be deleted", async () => {
  const { domain, create, publish } = setup();
  await expect(domain.execute("handbook.list", {}, intern("formal"), "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("handbook.mine", {}, admin, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  const draft = await create({ title: "Scratch" });
  expect(await domain.execute("handbook.delete", { id: draft.id }, admin, key())).toEqual({ id: draft.id, deleted: true });
  const live = await create();
  await publish(live.id);
  await expect(domain.execute("handbook.delete", { id: live.id }, admin, key())).rejects.toThrow("Archive it instead");
});

test("the list per schedule shows only handbooks that reach it, counted over that schedule's interns", async () => {
  const { domain, create, publish } = setup();
  const shared = await create({ title: "Shared" });
  await publish(shared.id);
  await create({ title: "Full-time only", audience: { schedules: ["full_time"] } });
  const part = await domain.execute("handbook.list", { schedule: "part_time" }, admin, "");
  expect(part.items.map((item: any) => [item.title, item.audienceCount])).toEqual([["Shared", 1]]);
  expect(part).toMatchObject({ total: 1, published: 1 });
  const full = await domain.execute("handbook.list", { schedule: "full_time" }, admin, "");
  expect(full.items.map((item: any) => [item.title, item.audienceCount])).toEqual([["Shared", 1], ["Full-time only", 1]]);
  expect((await domain.execute("handbook.list", {}, admin, "")).items.map((item: any) => item.audienceCount)).toEqual([2, 1]);
});

test("a shared draft splits into a Full-time and a Part-time version", async () => {
  const { domain, store, create } = setup();
  const original = await create();
  const copy = await domain.execute("handbook.duplicate", { id: original.id, schedule: "part_time" }, admin, key());
  expect(copy).toMatchObject({ status: "Draft", audience: { schedules: ["part_time"] }, splitFrom: original.id, existed: false, originalNarrowed: true });
  const rows = store.collection("test_handbooks").rows;
  expect(rows.find(row => row._id === original.id)!.audience.schedules).toEqual(["full_time"]);
  expect(rows.find(row => row._id === copy.id)!.draftBody).toBe(BODY);
  // Asking again opens the existing copy; the original is already the Full-time version.
  expect(await domain.execute("handbook.duplicate", { id: original.id, schedule: "part_time" }, admin, key())).toMatchObject({ id: copy.id, existed: true });
  await expect(domain.execute("handbook.duplicate", { id: original.id, schedule: "full_time" }, admin, key())).rejects.toThrow("already the Full-time version");
  await expect(domain.execute("handbook.duplicate", { id: original.id, schedule: "weekends" }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect((await domain.execute("handbook.get", { id: original.id }, admin, "")).related).toEqual([{ id: copy.id, title: "Olentra Intern Handbook", schedules: ["part_time"], status: "Draft", version: 0 }]);
  expect((await domain.execute("handbook.get", { id: copy.id }, admin, "")).related.map((entry: any) => entry.id)).toEqual([original.id]);
  await expect(domain.execute("handbook.duplicate", { id: original.id, schedule: "part_time" }, intern("formal"), key())).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("a published shared handbook keeps part-time interns until their own version goes live", async () => {
  const { domain, sent, flush, create, publish, read, sign } = setup();
  const original = await create();
  await publish(original.id);
  await flush();
  await read("joined", original.id, 1);
  await sign("joined", original.id, 1);
  const copy = await domain.execute("handbook.duplicate", { id: original.id, schedule: "part_time" }, admin, key());
  expect(copy.originalNarrowed).toBe(false);
  const titles = async (who: string) => (await domain.execute("handbook.mine", { peek: true }, intern(who), "")).handbooks.map((item: any) => [item.id, item.acknowledged]);
  expect(await titles("joined")).toEqual([[original.id, true]]);

  await domain.execute("handbook.save", { id: copy.id, title: "Olentra Intern Handbook", body: `${BODY}\n\nPart-time hours: 4 a day.`, audience: { schedules: ["part_time"] } }, admin, key());
  const live = await publish(copy.id);
  expect(live).toMatchObject({ narrowedOriginal: original.id, invited: 1 });
  expect(await titles("joined")).toEqual([[copy.id, false]]);
  expect(await titles("formal")).toEqual([[original.id, false]]);
  await flush();
  expect(sent.filter(notice => notice.status === "handbook-published" && notice.to === "joined@x.test")).toHaveLength(2);
  // The earlier signature on the shared version stays on record.
  const tracking = await domain.execute("handbook.tracking", { id: original.id }, admin, "");
  expect(tracking.items.map((item: any) => item.applicationId)).toEqual(["done", "formal"]);
});

test("a handbook can be aimed at internship roles; none chosen means every role", () => {
  const sales = validateHandbook({ title: "Sales handbook", body: "x", audience: { programIds: ["sales-intern", "Bad Id", "sales-intern"] } });
  expect(sales.audience).toEqual({ batches: [], schedules: [], programIds: ["sales-intern"] });
  expect(inAudience(sales, { batch: "Batch 1", scheduleId: "full_time", programId: "sales-intern" })).toBe(true);
  expect(inAudience(sales, { batch: "Batch 1", scheduleId: "full_time", programId: "software-engineer" })).toBe(false);
  expect(inAudience(validateHandbook({ title: "All", body: "x" }), { batch: "Batch 1", scheduleId: "full_time", programId: "software-engineer" })).toBe(true);
});

test("the handover template is opt-in, admin-only and does not publish a handbook", async () => {
  const { domain } = setup();
  const params = { includeTemplate: true };
  const draft = await domain.execute("handbook.list", params, admin, "");
  expect(draft.projectHandoverTemplate.body).toContain("Access closure");
  expect(draft.items).toEqual([]);
  expect(await domain.execute("handbook.list", {}, admin, "")).not.toHaveProperty("projectHandoverTemplate");
  await expect(domain.execute("handbook.list", params, intern("formal"), "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await domain.execute("handbook.mine", params, intern("formal"), "")).not.toHaveProperty("projectHandoverTemplate");
});
