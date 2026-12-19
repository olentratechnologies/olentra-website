import { expect, test } from "bun:test";
import { confirmsBatch, welcomeAudience, welcomeBatch, welcomeIdFor, welcomeSession } from "../../src/modules/lifecycle/batch-welcome";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";
import { emailDefinition } from "../../src/modules/email-templates/automated-templates";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const mentor: Principal = { id: "mentor", role: "company", staffRole: "mentor", permissions: [], name: "Mentor", email: "mentor@example.test", applicationId: null, sessionVersion: 1 } as any;
const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const session = (overrides: Record<string, unknown> = {}) => ({ title: "Batch 2 introduction session", startsAt: inDays(5), minutes: 60, meetingUrl: "https://zoom.example.test/j/123", ...overrides });
let keys = 0;
const key = () => `batch-welcome-key-${String(++keys).padStart(6, "0")}`;

test("a welcome is for one batch; the session must be in the future, 15–240 minutes, with an https link", () => {
  expect(() => welcomeBatch("all")).toThrow(/one batch/);
  expect(() => welcomeBatch("")).toThrow();
  expect(welcomeBatch(" Batch 2 ")).toBe("Batch 2");
  expect(welcomeSession(session())).toMatchObject({ title: "Batch 2 introduction session", minutes: 60, meetingUrl: "https://zoom.example.test/j/123" });
  expect(() => welcomeSession(session({ startsAt: inDays(-1) }))).toThrow(/future/);
  expect(() => welcomeSession(session({ startsAt: inDays(400) }))).toThrow(/180 days/);
  expect(() => welcomeSession(session({ startsAt: "soon" }))).toThrow(/date/);
  expect(() => welcomeSession(session({ minutes: 5 }))).toThrow(/15 to 240/);
  expect(() => welcomeSession(session({ meetingUrl: "http://zoom.example.test/j/1" }))).toThrow(/https/);
  expect(() => welcomeSession(session({ meetingUrl: "javascript:alert(1)" }))).toThrow(/https/);
  expect(() => welcomeSession(session({ title: "  " }))).toThrow(/title/);
  expect(confirmsBatch("Batch 2", " batch  2 ")).toBe(true);
  expect(confirmsBatch("Batch 2", "Batch 3")).toBe(false);
  expect(welcomeIdFor("test", "Batch 2")).not.toBe(welcomeIdFor("real", "Batch 2"));
});

test("everyone in the batch who accepted and is still interning gets it, whichever way they joined", () => {
  const offers = [
    { applicationId: "formal", status: "Accepted", startOn: "2027-01-05" },
    { applicationId: "moved", status: "Accepted" },
    { applicationId: "paused", status: "Accepted" },
    { applicationId: "withdrew", status: "Accepted" },
    { applicationId: "dropped", status: "Accepted" },
    { applicationId: "other-batch", status: "Accepted" },
    { applicationId: "test", status: "Accepted" },
    { applicationId: "staff", status: "Accepted" },
    { applicationId: "open", status: "Sent" },
  ];
  const applications = [
    { _id: "formal", name: "Bea", email: "Bea@Example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern" },
    // Applied in Batch 1, joined and was placed in Batch 2: the intern's own batch wins.
    { _id: "moved", name: "Arun", email: "arun@example.test", status: "Joined", batch: "Batch 1" },
    { _id: "paused", name: "Chen", email: "chen@example.test", status: "Joined", batch: "Batch 2" },
    { _id: "withdrew", name: "Dev", email: "dev@example.test", status: "Withdrawn", batch: "Batch 2" },
    { _id: "dropped", name: "Esi", email: "esi@example.test", status: "Joined", batch: "Batch 2" },
    { _id: "other-batch", name: "Fay", email: "fay@example.test", status: "Selected", batch: "Batch 3" },
    { _id: "test", name: "Test", email: "test@example.test", status: "Selected", batch: "Batch 2", test: true },
    { _id: "staff", name: "Staff", email: "admin@example.test", status: "Selected", batch: "Batch 2" },
    { _id: "open", name: "Gil", email: "gil@example.test", status: "Selected", batch: "Batch 2" },
  ];
  const interns = [
    { applicationId: "moved", status: "Active", batch: "Batch 2" },
    { applicationId: "paused", status: "Paused", batch: "Batch 2" },
    { applicationId: "dropped", status: "Dropped", batch: "Batch 2" },
  ];
  const real = welcomeAudience({ offers, applications, interns, staffEmails: new Set(["admin@example.test"]) }, "Batch 2", "real");
  expect(real.map(person => person.applicationId)).toEqual(["moved", "formal", "paused"]);
  expect(real.find(person => person.applicationId === "formal")).toMatchObject({ email: "bea@example.test", startOn: "2027-01-05", joined: false, program: "Software Engineer Intern" });
  expect(welcomeAudience({ offers, applications, interns }, "Batch 2", "test").map(person => person.applicationId)).toEqual(["test"]);
});

test("the email carries the session, a Join button and a calendar invite; a test is marked as one", () => {
  const welcome = { batch: "Batch 2", title: "Batch 2 introduction session", startsAt: "2030-01-18T12:30:00.000Z", minutes: 90, meetingUrl: "https://zoom.example.test/j/123", note: "Keep your student ID handy.", uid: "real:Batch 2" };
  const options = { name: "Bea Rao", programName: "Software Engineer Intern", portalUrl: "https://example.test/intern/portal", schedule: { startOn: "2030-01-20", endOn: "2030-02-19", durationLabel: "1 calendar month", reason: "Internal note" }, welcome };
  const mailer = createInternshipMailer("");
  const rendered = mailer.renderAutomated("batch-welcome", options, emailDefinition("batch-welcome"));
  expect(rendered.subject).toBe("Welcome to Batch 2: your first Olentra session");
  expect(rendered.text).toContain("Hi Bea,");
  expect(rendered.text).toMatch(/our first session together, Batch 2 introduction session, on 18 Jan 2030\D+6:00 [ap]m IST \(12:30 UTC\)/i);
  expect(rendered.text).toContain("Length: 90 minutes");
  expect(rendered.text).toContain("Join the session: https://zoom.example.test/j/123");
  expect(rendered.text).toContain("Open my portal: https://example.test/intern/portal");
  expect(rendered.text).toContain("Note from the team: Keep your student ID handy.");
  expect(rendered.text).toContain("Your internship starts:");
  // Offer-only details don't leak into the welcome.
  expect(rendered.text).not.toContain("Internal note");
  expect(rendered.attachments).toHaveLength(1);
  const ics = String(rendered.attachments[0]!.content);
  expect(ics).toContain("UID:batch-welcome-real-Batch-2@olentratechnologies.com");
  expect(ics).toContain("DTSTART:20300118T123000Z");
  expect(ics).toContain("DTEND:20300118T140000Z");
  expect(mailer.renderAutomated("batch-welcome", { ...options, welcome: { ...welcome, test: { to: "admin@example.test", name: "Asha" } } }, emailDefinition("batch-welcome")).subject).toBe("[Test] Welcome to Batch 2: your first Olentra session");
});

function seeded() {
  const store = createMemoryDb();
  store.seed("test_settings", [{ _id: "program", defaultBatch: "Batch 3" }]);
  store.seed("test_accounts", [
    { _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Asha Admin" },
    { _id: "mentor", role: "company", staffRole: "mentor", permissions: [], sessionVersion: 1, email: "mentor@example.test", name: "Mentor" },
  ]);
  store.seed("test_applications", [
    { _id: "a1", name: "Bea Rao", email: "bea@example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern", schedule: "full_time" },
    { _id: "a2", name: "Arun Das", email: "arun@example.test", status: "Joined", batch: "Batch 1", program: "Software Engineer Intern", schedule: "part_time" },
    { _id: "a3", name: "Dev Withdrawn", email: "dev@example.test", status: "Withdrawn", batch: "Batch 2" },
    { _id: "a5", name: "Gil Late", email: "gil@example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern" },
    { _id: "t1", name: "Test Person", email: "t1@example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern", test: true },
  ]);
  store.seed("test_interns", [{ _id: "I-a2", applicationId: "a2", status: "Active", batch: "Batch 2" }]);
  store.seed("test_offers", [
    { _id: "O-a1", applicationId: "a1", status: "Accepted", startOn: "2027-01-05", endOn: "2027-02-04", program: "Software Engineer Intern" },
    { _id: "O-a2", applicationId: "a2", status: "Accepted", route: "instant", startOn: "2026-12-20", endOn: "2027-01-19" },
    { _id: "O-a3", applicationId: "a3", status: "Accepted" },
    { _id: "O-a5", applicationId: "a5", status: "Sent", expiresOn: inDays(2) },
    { _id: "O-t1", applicationId: "t1", status: "Accepted" },
  ]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  const sent: any[] = [];
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  return { store, domain, sent };
}

test("an admin sends a batch's welcome once; people who accept later can be sent it, nobody twice", async () => {
  const { store, domain, sent } = seeded();
  const status: any = await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "");
  expect(status.record).toBeNull();
  expect(status.audience.map((person: any) => person.applicationId)).toEqual(["a2", "a1"]);
  expect(status.open).toMatchObject({ count: 1 });

  const preview: any = await domain.execute("batchWelcome.preview", { batch: "Batch 2", session: session(), note: "" }, admin, "");
  expect(preview.previewFor).toMatchObject({ name: "Arun Das" });
  expect(preview.html).toContain("Join the session");
  expect(preview.subject).toBe("Welcome to Batch 2: your first Olentra session");

  await expect(domain.execute("batchWelcome.send", { batch: "Batch 2", session: session(), confirm: "Batch 3" }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("batchWelcome.send", { batch: "Batch 2", session: session(), confirm: "Batch 2" }, mentor, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("batchWelcome.send", { batch: "all", session: session(), confirm: "all" }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  const sendKey = key(), params = { batch: "Batch 2", session: session(), note: "Keep your ID handy.", confirm: "batch 2" };
  expect(await domain.execute("batchWelcome.send", params, admin, sendKey)).toMatchObject({ welcomeId: "real:Batch 2", queued: 2 });
  // Replaying the same request returns the first answer and queues nothing more.
  expect(await domain.execute("batchWelcome.send", params, admin, sendKey)).toMatchObject({ queued: 2 });
  await expect(domain.execute("batchWelcome.send", params, admin, key())).rejects.toMatchObject({ code: "CONFLICT" });
  const outbox = () => store.collection("test_outbox").rows.filter(row => row.payload?.status === "batch-welcome");
  expect(outbox().map(row => row.payload.applicationId).sort()).toEqual(["a1", "a2"]);
  expect(store.collection("test_notifications").rows.filter(row => row.title === "Your first Batch 2 session")).toHaveLength(2);
  expect(store.collection("test_staff_audit").rows.filter(row => row.action === "program.batchWelcomeSent")).toHaveLength(1);

  await domain.processOutbox();
  expect(sent.map(notice => notice.to).sort()).toEqual(["arun@example.test", "bea@example.test"]);
  expect(sent[0].welcome).toMatchObject({ batch: "Batch 2", minutes: 60, meetingUrl: "https://zoom.example.test/j/123", note: "Keep your ID handy.", uid: "real:Batch 2" });

  const after: any = await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "");
  expect(after.record).toMatchObject({ batch: "Batch 2", recipientCount: 2, sentByName: "Asha Admin" });
  expect(after.counts).toMatchObject({ total: 2, sent: 2 });
  expect(after.newcomers).toEqual([]);
  await expect(domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, key())).rejects.toThrow(/has it already/);

  // Gil accepts late: only Gil is new.
  await store.db.collection("test_offers").updateOne({ _id: "O-a5" } as any, { $set: { status: "Accepted" } });
  expect(((await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "")) as any).newcomers.map((person: any) => person.applicationId)).toEqual(["a5"]);
  expect(await domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, key())).toMatchObject({ queued: 1 });
  await expect(domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, key())).rejects.toThrow(/has it already/);
  expect(outbox()).toHaveLength(3);
  const record = store.collection("test_batch_welcomes").rows[0];
  expect(record).toMatchObject({ recipientCount: 3 });
  expect(record.followUps).toHaveLength(1);

  // The batch shows as sent in Settings → Batches.
  expect(((await domain.execute("program.batchOverview", {}, admin, "")) as any).welcomes).toEqual({ "Batch 2": record.sentAt });
});

test("someone who withdraws before their email goes out doesn't get it", async () => {
  const { store, domain, sent } = seeded();
  await domain.execute("batchWelcome.send", { batch: "Batch 2", session: session(), confirm: "Batch 2" }, admin, key());
  await store.db.collection("test_applications").updateOne({ _id: "a1" } as any, { $set: { status: "Withdrawn" } });
  await domain.processOutbox();
  expect(sent.map(notice => notice.to)).toEqual(["arun@example.test"]);
  const status: any = await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "");
  expect(status.recipients.find((row: any) => row.applicationId === "a1")).toMatchObject({ stillInAudience: false, delivery: { status: "skipped" } });
});

test("Test mode sends to test accounts only and never locks the real batch", async () => {
  const { store, domain } = seeded();
  expect(await domain.execute("batchWelcome.send", { batch: "Batch 2", session: session(), confirm: "Batch 2", testMode: true }, admin, key())).toMatchObject({ welcomeId: "test:Batch 2", queued: 1 });
  expect(store.collection("test_outbox").rows.map(row => row.payload.applicationId)).toEqual(["t1"]);
  const real: any = await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "");
  expect(real.record).toBeNull();
  expect(await domain.execute("batchWelcome.send", { batch: "Batch 2", session: session(), confirm: "Batch 2" }, admin, key())).toMatchObject({ welcomeId: "real:Batch 2", queued: 2 });
});

test("a test email goes to the admin, isn't anyone's delivery, and can't be repeated straight away", async () => {
  const { store, domain, sent } = seeded();
  expect(await domain.execute("batchWelcome.test", { batch: "Batch 2", session: session(), note: "" }, admin, key())).toEqual({ to: "admin@example.test" });
  await expect(domain.execute("batchWelcome.test", { batch: "Batch 2", session: session(), note: "" }, admin, key())).rejects.toThrow(/30 seconds/);
  await domain.processOutbox();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ to: "admin@example.test", name: "Asha Admin", welcome: { test: { to: "admin@example.test" }, batch: "Batch 2" } });
  // Not a send: the batch can still be sent, and the test isn't on anyone's email timeline.
  const status: any = await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "");
  expect(status.record).toBeNull();
  expect(store.collection("test_email_log").rows.every(row => row.applicationId === "")).toBe(true);
});
