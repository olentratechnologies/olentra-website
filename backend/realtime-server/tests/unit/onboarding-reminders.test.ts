import { expect, test } from "bun:test";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
let seq = 0;
const key = () => `onboarding-reminder-${String(++seq).padStart(6, "0")}`;

/**
 * draft / none: accepted, onboarding not submitted (draft, or never started) → reminded.
 * submitted / approved: done their part → not reminded.
 * dropped / withdrawn-app / open-offer: not interning or not accepted → not reminded.
 */
function seed(store: ReturnType<typeof createMemoryDb>, prefix = "") {
  const c = (name: string) => `${prefix}${name}`;
  store.seed(c("applications"), [
    { _id: "draft", name: "Dara Draft", email: "dara@intern.test", schedule: "full_time", status: "Selected", program: "Software Engineer Intern" },
    { _id: "none", name: "Nia None", email: "nia@intern.test", schedule: "part_time", status: "Joined", program: "Software Engineer Intern" },
    { _id: "submitted", name: "Sam Submitted", email: "sam@intern.test", schedule: "full_time", status: "Selected" },
    { _id: "approved", name: "Ava Approved", email: "ava@intern.test", schedule: "full_time", status: "Joined" },
    { _id: "dropped", name: "Dev Dropped", email: "dev@intern.test", schedule: "full_time", status: "Joined" },
    { _id: "withdrawn-app", name: "Wes Withdrawn", email: "wes@intern.test", schedule: "full_time", status: "Withdrawn" },
    { _id: "open-offer", name: "Ola Open", email: "ola@intern.test", schedule: "full_time", status: "Selected" },
  ]);
  store.seed(c("offers"), ["draft", "none", "submitted", "approved", "dropped", "withdrawn-app"].map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted", startOn: "2026-12-07", email: `${id}@x.test` }))
    .concat([{ _id: "O-open", applicationId: "open-offer", status: "Sent", startOn: "2026-12-07", email: "ola@intern.test" }]));
  store.seed(c("onboarding"), [
    { _id: "ON-draft", applicationId: "draft", status: "Draft" },
    { _id: "ON-submitted", applicationId: "submitted", status: "Submitted" },
    { _id: "ON-approved", applicationId: "approved", status: "Approved" },
  ]);
  store.seed(c("interns"), [
    { _id: "INT-none", applicationId: "none", status: "Active" },
    { _id: "INT-approved", applicationId: "approved", status: "Active" },
    { _id: "INT-dropped", applicationId: "dropped", status: "Dropped" },
  ]);
}

function setup() {
  const store = createMemoryDb();
  seed(store);
  const queued: { type: string; payload: any }[] = [];
  const lifecycle = createLifecycle({
    collection: name => store.collection(name) as any,
    transact: async (_key, _actor, _input, fn) => fn({} as any),
    outbox: { enqueue: async (type: string, payload: any) => { queued.push({ type, payload }); }, enqueueMany: async () => {} } as any,
  });
  return { store, queued, lifecycle };
}

test("lists only interns who accepted, haven't submitted onboarding and are still interning", async () => {
  const { lifecycle } = setup();
  const result = await lifecycle.execute("onboarding.pending", {}, admin, "");
  expect(result.count).toBe(2);
  expect(result.items).toEqual([
    { applicationId: "draft", name: "Dara Draft", email: "dara@intern.test", scheduleId: "full_time", startOn: "2026-12-07", onboardingStatus: "Draft", lastReminderAt: null, remindedRecently: false, delivery: null },
    { applicationId: "none", name: "Nia None", email: "nia@intern.test", scheduleId: "part_time", startOn: "2026-12-07", onboardingStatus: "Not started", lastReminderAt: null, remindedRecently: false, delivery: null },
  ]);
  expect((await lifecycle.execute("onboarding.pending", { schedule: "part_time" }, admin, "")).items.map((item: any) => item.applicationId)).toEqual(["none"]);
});

test("remind all queues one email per intern, audits it, and skips anyone reminded in the last day", async () => {
  const { lifecycle, queued, store } = setup();
  expect(await lifecycle.execute("onboarding.remindAll", {}, admin, key())).toEqual({ queued: 2, skipped: 0, applicationIds: ["draft", "none"] });
  expect(queued).toEqual([
    { type: "applicantStatus", payload: { applicationId: "draft", status: "onboarding-reminder" } },
    { type: "applicantStatus", payload: { applicationId: "none", status: "onboarding-reminder" } },
  ]);
  expect(store.collection("staff_audit").rows.map(row => [row.action, row.targetId])).toEqual([["onboarding.reminded", "draft"], ["onboarding.reminded", "none"]]);
  expect(store.collection("offers").rows.find(row => row.applicationId === "draft")!.onboardingReminderAt).toBeTruthy();
  // A second click the same day sends nothing.
  expect(await lifecycle.execute("onboarding.remindAll", {}, admin, key())).toEqual({ queued: 0, skipped: 2, applicationIds: [] });
  expect(queued).toHaveLength(2);
  // A day later they can be reminded again.
  store.collection("offers").rows.forEach(row => { if (row.onboardingReminderAt) row.onboardingReminderAt = new Date(Date.now() - 25 * 3600_000).toISOString(); });
  expect(await lifecycle.execute("onboarding.remindAll", { schedule: "full_time" }, admin, key())).toMatchObject({ queued: 1, applicationIds: ["draft"] });
});

test("reminding one intern explains why nothing was sent", async () => {
  const { lifecycle, queued } = setup();
  expect(await lifecycle.execute("onboarding.remind", { applicationId: "none" }, admin, key())).toMatchObject({ queued: 1 });
  expect(await lifecycle.execute("onboarding.remind", { applicationId: "none" }, admin, key())).toMatchObject({ queued: 0, reason: expect.stringContaining("last 24 hours") });
  expect(await lifecycle.execute("onboarding.remind", { applicationId: "submitted" }, admin, key())).toMatchObject({ queued: 0, reason: expect.stringContaining("no onboarding left") });
  expect(queued).toHaveLength(1);
});

test("only admins can see or send onboarding reminders", async () => {
  const { lifecycle } = setup();
  const recruiter: Principal = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read", "interns.read"] };
  await expect(lifecycle.execute("onboarding.pending", {}, recruiter, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(lifecycle.execute("onboarding.remindAll", {}, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  const store = createMemoryDb();
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  await expect(domain.execute("onboarding.remindAll", {}, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("the email is dropped at send time once the intern has submitted", async () => {
  const store = createMemoryDb();
  seed(store, "test_");
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  await domain.execute("onboarding.remindAll", {}, admin, key());
  store.collection("test_onboarding").rows.find(row => row.applicationId === "draft")!.status = "Submitted";
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.map(notice => [notice.to, notice.status])).toEqual([["none@x.test", "onboarding-reminder"]]);
});

test("remind all can be limited to chosen interns, ignoring anyone not pending", async () => {
  const { lifecycle, queued } = setup();
  expect(await lifecycle.execute("onboarding.remindAll", { applicationIds: ["none", "submitted", "none"] }, admin, key())).toEqual({ queued: 1, skipped: 0, applicationIds: ["none"] });
  expect(queued.map(item => item.payload.applicationId)).toEqual(["none"]);
  await expect(lifecycle.execute("onboarding.remindAll", { applicationIds: [] }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("each pending intern shows how their latest reminder went, and failed ones can be sent again", async () => {
  const { lifecycle, store } = setup();
  const day = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600_000);
  const offer = (id: string) => store.collection("offers").rows.find(row => row.applicationId === id)!;
  offer("draft").onboardingReminderAt = day(1).toISOString();
  offer("none").onboardingReminderAt = day(2).toISOString();
  store.seed("outbox", [
    { _id: "MAIL-old", type: "applicantStatus", payload: { applicationId: "draft", status: "onboarding-reminder" }, status: "sent", attempts: 1, createdAt: day(30), sentAt: day(30) },
    { _id: "MAIL-new", type: "applicantStatus", payload: { applicationId: "draft", status: "onboarding-reminder" }, status: "pending", attempts: 2, lastError: "SMTP timeout", createdAt: day(1) },
    { _id: "MAIL-none", type: "applicantStatus", payload: { applicationId: "none", status: "onboarding-reminder" }, status: "failed", attempts: 6, lastError: "Mailbox unavailable", createdAt: day(2) },
    { _id: "MAIL-other", type: "applicantStatus", payload: { applicationId: "none", status: "offer-manual-reminder" }, status: "sent", createdAt: day(0.5) },
  ]);
  store.seed("email_log", [{ _id: "MAIL-older", applicationId: "none", label: "Onboarding reminder", status: "sent", at: day(200) }]);
  const items = Object.fromEntries((await lifecycle.execute("onboarding.pending", {}, admin, "")).items.map((item: any) => [item.applicationId, item]));
  expect(items.draft).toMatchObject({ remindedRecently: true, delivery: { status: "retrying", error: "SMTP timeout" } });
  expect(items.none).toMatchObject({ remindedRecently: false, delivery: { status: "failed", error: "Mailbox unavailable" } });
  // Only the failed one goes out again today.
  expect(await lifecycle.execute("onboarding.remindAll", {}, admin, key())).toMatchObject({ queued: 1, skipped: 1, applicationIds: ["none"] });
});

test("a reminder that is only in the email log still shows as sent", async () => {
  const { lifecycle, store } = setup();
  store.seed("email_log", [{ _id: "MAIL-1", applicationId: "draft", label: "Onboarding reminder", status: "sent", at: new Date("2026-11-01T10:00:00Z") }]);
  const draft = (await lifecycle.execute("onboarding.pending", {}, admin, "")).items.find((item: any) => item.applicationId === "draft");
  expect(draft.delivery).toEqual({ status: "sent", queuedAt: "2026-11-01T10:00:00.000Z", at: "2026-11-01T10:00:00.000Z", error: null });
});
