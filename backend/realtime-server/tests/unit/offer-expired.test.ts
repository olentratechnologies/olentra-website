import { expect, test } from "bun:test";
import { runReminders } from "../../src/modules/reminders/reminders";
import { createOutbox } from "../../src/modules/outbox/outbox";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";
import { createInternshipDomain } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();

/** lapsed: closed an hour ago. old: closed a week ago. open: still open. answered: accepted. */
function seed(store: ReturnType<typeof createMemoryDb>, prefix = "") {
  const c = (name: string) => `${prefix}${name}`;
  store.seed(c("applications"), ["lapsed", "old", "open", "answered"].map(id => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status: "Selected", program: "Software Engineer Intern" })));
  store.seed(c("offers"), [
    { _id: "O-lapsed", applicationId: "lapsed", status: "Sent", currentVersion: 1, expiresOn: hours(-1), startOn: "2027-01-10" },
    { _id: "O-old", applicationId: "old", status: "Sent", currentVersion: 1, expiresOn: hours(-24 * 7) },
    { _id: "O-open", applicationId: "open", status: "Sent", currentVersion: 1, expiresOn: hours(48) },
    { _id: "O-answered", applicationId: "answered", status: "Accepted", currentVersion: 1, expiresOn: hours(-1) },
  ]);
}

function run(store: ReturnType<typeof createMemoryDb>) {
  const queued: any[] = [];
  const outbox = { enqueue: async (type: string, payload: any) => { queued.push({ type, payload }); } } as any;
  // The memory store's cursors aren't async-iterable; no tasks are due here anyway.
  const collection = (name: string) => name === "tasks" ? { find: () => [] } as any : store.collection(name) as any;
  return { queued, go: () => runReminders({ collection, outbox, transact: async (_k: any, _a: any, _i: any, fn: any) => fn({}) }) };
}

test("an unanswered offer that just expired gets one email; old, open and answered ones don't", async () => {
  const store = createMemoryDb();
  seed(store);
  const { queued, go } = run(store);
  expect((await go()).expired).toBe(1);
  expect(queued.map(item => [item.payload.applicationId, item.payload.status])).toEqual([["lapsed", "offer-expired"]]);
  expect(store.collection("offers").rows.find(row => row._id === "O-lapsed")!.expiredNoticeFor).toBe(store.collection("offers").rows.find(row => row._id === "O-lapsed")!.expiresOn);
  // The next hourly run doesn't send it again.
  expect((await go()).expired).toBe(0);
  expect(queued).toHaveLength(1);
});

test("an extended offer that expires again gets a new email", async () => {
  const store = createMemoryDb();
  seed(store);
  const { queued, go } = run(store);
  await go();
  const offer = store.collection("offers").rows.find(row => row._id === "O-lapsed")!;
  offer.previousExpiresOn = offer.expiresOn;
  offer.expiresOn = hours(-0.5);
  expect((await go()).expired).toBe(1);
  expect(queued).toHaveLength(2);
});

test("the email is dropped if the offer was extended or answered before it went out", async () => {
  const store = createMemoryDb();
  seed(store, "test_");
  store.seed("test_applications", [{ _id: "late2", name: "Late Two", email: "late2@x.test", status: "Selected", program: "Software Engineer Intern" }]);
  store.seed("test_offers", [{ _id: "O-late2", applicationId: "late2", status: "Sent", currentVersion: 1, expiresOn: hours(-2) }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  const outbox = createOutbox(store.collection("test_outbox") as any);
  await runReminders({ collection: (name: string) => name === "tasks" ? { find: () => [] } as any : store.collection(`test_${name}`) as any, outbox, transact: async (_k: any, _a: any, _i: any, fn: any) => fn({}) });
  expect(store.collection("test_outbox").rows.map(row => row.payload.applicationId).sort()).toEqual(["lapsed", "late2"]);
  // Before the queue runs: one is extended, the other accepts.
  store.collection("test_offers").rows.find(row => row._id === "O-lapsed")!.expiresOn = hours(72);
  store.collection("test_offers").rows.find(row => row._id === "O-late2")!.status = "Accepted";
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.filter(notice => notice.status === "offer-expired")).toEqual([]);
});

test("the expiry email names the passed deadline", () => {
  const rendered = createInternshipMailer("").renderAutomated("offer-expired", { name: "Alex Kumar", programName: "Software Engineer Intern", schedule: { expiresOn: "2026-11-28T18:29:59.000Z" } });
  expect(rendered.subject).toBe("Your Olentra internship offer has expired");
  expect(rendered.text).toContain("Hi Alex,");
  expect(rendered.text).toContain("closed on Saturday, 28 November 2026, 11:59 PM IST");
});

test("the email goes out when nothing changed", async () => {
  const store = createMemoryDb();
  seed(store, "test_");
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  const outbox = createOutbox(store.collection("test_outbox") as any);
  await runReminders({ collection: (name: string) => name === "tasks" ? { find: () => [] } as any : store.collection(`test_${name}`) as any, outbox, transact: async (_k: any, _a: any, _i: any, fn: any) => fn({}) });
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.map(notice => [notice.to, notice.status])).toEqual([["lapsed@x.test", "offer-expired"]]);
});

const admin: any = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
let notifySeq = 0;
const notifyKey = () => `notify-expired-${String(++notifySeq).padStart(6, "0")}`;

test("admins can tell everyone whose offer expired, however long ago, once", async () => {
  const store = createMemoryDb();
  seed(store, "test_");
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  const listed = await domain.execute("offer.expiredNotices", {}, admin, "");
  expect(listed.items.map((item: any) => item.applicationId)).toEqual(["lapsed", "old"]);
  expect(listed.pending).toBe(2);
  const result = await domain.execute("offer.notifyExpired", { applicationIds: ["lapsed", "old", "open"] }, admin, notifyKey());
  expect(result).toMatchObject({ notified: 2, skipped: [{ applicationId: "open" }] });
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.map(notice => [notice.to, notice.status]).sort()).toEqual([["lapsed@x.test", "offer-expired"], ["old@x.test", "offer-expired"]]);
  // Told now: not offered again, and the hourly job won't repeat it.
  expect((await domain.execute("offer.expiredNotices", {}, admin, "")).pending).toBe(0);
  expect((await domain.execute("offer.notifyExpired", { applicationIds: ["old"] }, admin, notifyKey())).notified).toBe(0);
  const outbox = createOutbox(store.collection("test_outbox") as any);
  expect((await runReminders({ collection: (name: string) => name === "tasks" ? { find: () => [] } as any : store.collection(`test_${name}`) as any, outbox, transact: async (_k: any, _a: any, _i: any, fn: any) => fn({}) })).expired).toBe(0);
  expect(store.collection("test_staff_audit").rows.filter(row => row.action === "offer.expiryNotified")).toHaveLength(2);
});

test("only admins can notify expired offers", async () => {
  const store = createMemoryDb();
  seed(store, "test_");
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  const recruiter = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read"] };
  await expect(domain.execute("offer.expiredNotices", {}, recruiter, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("offer.notifyExpired", { applicationIds: ["old"] }, recruiter, notifyKey())).rejects.toMatchObject({ code: "FORBIDDEN" });
});
