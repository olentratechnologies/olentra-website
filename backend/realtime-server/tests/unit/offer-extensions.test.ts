import { expect, test } from "bun:test";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { addCivilDays, endOfDayIst, extendedDeadline } from "../../src/modules/programs/offer-policy.mjs";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
let seq = 0;
const key = () => `offer-extension-${String(++seq).padStart(6, "0")}`;
const today = civilToday();
const closes = (offset: number) => endOfDayIst(addCivilDays(today, offset));

test("each deadline moves from its own date; a passed deadline counts from today", () => {
  const now = "2026-11-10T06:00:00.000Z"; // 10 Nov, 11:30 AM IST
  expect(extendedDeadline("2026-11-15T18:29:59.000Z", 3, now)).toBe("2026-11-18T18:29:59.000Z"); // 15 → 18
  expect(extendedDeadline("2026-11-18T18:29:59.000Z", 3, now)).toBe("2026-11-21T18:29:59.000Z"); // 18 → 21
  expect(extendedDeadline("2026-11-05T18:29:59.000Z", 3, now)).toBe("2026-11-13T18:29:59.000Z"); // expired 5th → today (10th) + 3
  // A deadline later today still counts from its own day; 1 AM IST on the 11th is already the 11th.
  expect(extendedDeadline("2026-11-10T18:29:59.000Z", 1, now)).toBe("2026-11-11T18:29:59.000Z");
  expect(extendedDeadline("2026-11-10T06:00:00.000Z", 1, "2026-11-10T19:30:00.000Z")).toBe("2026-11-12T18:29:59.000Z");
});

/**
 * a / b: open, deadlines in 5 and 8 days. late: expired 3 days ago. tight: start date leaves no room.
 * instant: instant offer. accepted / declined-app: answered, so not listed.
 */
function seed(store: ReturnType<typeof createMemoryDb>, prefix = "") {
  const c = (name: string) => `${prefix}${name}`;
  const start = addCivilDays(today, 40);
  store.seed(c("applications"), [
    { _id: "a", name: "Ana A", email: "ana@x.test", schedule: "full_time", status: "Selected", program: "Software Engineer Intern" },
    { _id: "b", name: "Ben B", email: "ben@x.test", schedule: "part_time", status: "Selected", program: "Software Engineer Intern" },
    { _id: "late", name: "Lia Late", email: "lia@x.test", schedule: "full_time", status: "Selected", program: "Software Engineer Intern" },
    { _id: "tight", name: "Tom Tight", email: "tom@x.test", schedule: "full_time", status: "Selected" },
    { _id: "instant", name: "Ivy Instant", email: "ivy@x.test", schedule: "full_time", status: "Selected" },
    { _id: "accepted", name: "Ace Accepted", email: "ace@x.test", schedule: "full_time", status: "Selected" },
    { _id: "declined-app", name: "Dee Declined", email: "dee@x.test", schedule: "full_time", status: "Declined" },
  ]);
  store.seed(c("offers"), [
    { _id: "O-a", applicationId: "a", status: "Sent", startOn: start, expiresOn: closes(5), reminderSentFor: closes(5), currentVersion: 1 },
    { _id: "O-b", applicationId: "b", status: "Sent", startOn: start, expiresOn: closes(8), currentVersion: 1 },
    { _id: "O-late", applicationId: "late", status: "Sent", startOn: start, expiresOn: closes(-3), currentVersion: 1 },
    { _id: "O-tight", applicationId: "tight", status: "Sent", startOn: addCivilDays(today, 6), expiresOn: closes(3), currentVersion: 1 },
    { _id: "O-instant", applicationId: "instant", status: "Sent", route: "instant", startOn: start, expiresOn: closes(2), currentVersion: 1 },
    { _id: "O-accepted", applicationId: "accepted", status: "Accepted", startOn: start, expiresOn: closes(2) },
    { _id: "O-declined", applicationId: "declined-app", status: "Sent", startOn: start, expiresOn: closes(2) },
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

test("lists everyone who hasn't answered, with the new deadline or why it can't move", async () => {
  const { lifecycle } = setup();
  const result = await lifecycle.execute("offer.extendable", { days: 3 }, admin, "");
  const by = Object.fromEntries(result.items.map((item: any) => [item.applicationId, item]));
  expect(Object.keys(by).sort()).toEqual(["a", "b", "instant", "late", "tight"]);
  expect(by.a).toMatchObject({ state: "Open", expiresOn: closes(5), newExpiresOn: closes(8), blocked: null, delivery: null });
  expect(by.b).toMatchObject({ state: "Open", newExpiresOn: closes(11), blocked: null });
  expect(by.late).toMatchObject({ state: "Expired", newExpiresOn: closes(3), blocked: null });
  expect(by.tight.blocked).toContain("start date");
  expect(by.instant.blocked).toContain("Instant offers");
  expect((await lifecycle.execute("offer.extendable", { days: 3, schedule: "part_time" }, admin, "")).items.map((item: any) => item.applicationId)).toEqual(["b"]);
  await expect(lifecycle.execute("offer.extendable", { days: 31 }, admin, "")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("extending moves each chosen deadline, emails once, audits, re-arms the 24h reminder, and blocks a quick repeat", async () => {
  const { lifecycle, queued, store } = setup();
  const result = await lifecycle.execute("offer.extendMany", { days: 3, applicationIds: ["a", "late", "tight", "accepted"] }, admin, key());
  expect(result.extended).toBe(2);
  expect(result.applicationIds).toEqual(["a", "late"]);
  expect(result.skipped.map((item: any) => item.applicationId).sort()).toEqual(["accepted", "tight"]);
  const offer = (id: string) => store.collection("offers").rows.find(row => row.applicationId === id)!;
  expect(offer("a")).toMatchObject({ expiresOn: closes(8), previousExpiresOn: closes(5) });
  expect(offer("a").reminderSentFor).toBeUndefined();
  expect(offer("late").expiresOn).toBe(closes(3));
  expect(offer("b").expiresOn).toBe(closes(8)); // not chosen, unchanged
  expect(queued.map(item => [item.type, item.payload.applicationId, item.payload.status])).toEqual([["applicantStatus", "a", "offer-extended"], ["applicantStatus", "late", "offer-extended"]]);
  expect(JSON.parse(queued[0].payload.offerSnapshot)).toMatchObject({ expiresOn: closes(8), previousExpiresOn: closes(5) });
  expect(store.collection("staff_audit").rows.map(row => [row.action, row.targetId])).toEqual([["offer.extended", "a"], ["offer.extended", "late"]]);
  // A double click a moment later changes nothing.
  const again = await lifecycle.execute("offer.extendMany", { days: 3, applicationIds: ["a"] }, admin, key());
  expect(again).toMatchObject({ extended: 0, skipped: [{ applicationId: "a", reason: expect.stringContaining("10 minutes") }] });
  expect(offer("a").expiresOn).toBe(closes(8));
  await expect(lifecycle.execute("offer.extendMany", { days: 3, applicationIds: [] }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("extended offers show how their email went", async () => {
  const { lifecycle, store } = setup();
  store.seed("outbox", [{ _id: "MAIL-1", type: "applicantStatus", payload: { applicationId: "b", status: "offer-extended" }, status: "failed", attempts: 6, lastError: "Mailbox unavailable", createdAt: new Date() }]);
  store.seed("email_log", [{ _id: "MAIL-0", applicationId: "a", label: "Extended offer", status: "sent", at: new Date("2026-11-01T10:00:00Z") }]);
  const by = Object.fromEntries((await lifecycle.execute("offer.extendable", {}, admin, "")).items.map((item: any) => [item.applicationId, item]));
  expect(by.a.delivery).toMatchObject({ status: "sent" });
  expect(by.b.delivery).toMatchObject({ status: "failed", error: "Mailbox unavailable" });
});

test("only admins can see or extend offers in bulk", async () => {
  const { lifecycle } = setup();
  const recruiter: Principal = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read"] };
  await expect(lifecycle.execute("offer.extendable", {}, recruiter, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(lifecycle.execute("offer.extendMany", { applicationIds: ["a"] }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("the email goes out with the new deadline, and is dropped if the candidate answered first", async () => {
  const store = createMemoryDb();
  seed(store, "test_");
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  await domain.execute("offer.extendMany", { days: 3, applicationIds: ["a", "b"] }, admin, key());
  store.collection("test_offers").rows.find(row => row.applicationId === "b")!.status = "Accepted";
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.map(notice => [notice.to, notice.status])).toEqual([["ana@x.test", "offer-extended"]]);
  expect(sent[0].schedule).toMatchObject({ expiresOn: closes(8), previousExpiresOn: closes(5) });
});

test("the extended offer email has exactly one button, to the offer", () => {
  const mailer = createInternshipMailer("");
  const rendered = mailer.renderAutomated("offer-extended", { name: "Alex Kumar", programName: "Software Engineer Intern", portalUrl: "https://olentra.test/intern/portal/application", schedule: { startOn: "2030-01-24", endOn: "2030-02-23", durationLabel: "1 month", expiresOn: "2030-01-18T18:29:59.000Z", previousExpiresOn: "2030-01-15T18:29:59.000Z" } });
  expect(rendered.text).toContain("Review & accept my offer: https://olentra.test/intern/portal/application");
  expect(rendered.text.match(/https:\/\/olentra\.test/g)).toHaveLength(1);
  expect(rendered.text).toContain("Previous deadline: Tuesday, 15 January 2030");
  expect(rendered.text).toContain("Friday, 18 January 2030, 11:59 PM IST");
  expect(rendered.subject).toBe("Good news: more time to decide on your Olentra offer");
});
