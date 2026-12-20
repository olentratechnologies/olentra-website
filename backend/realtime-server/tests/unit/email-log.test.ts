import { expect, test } from "bun:test";
import { createEmailLog, kindOf } from "../../src/modules/email-log/email-log";
import { createInternshipDomain, DomainError, type Principal } from "./domain";
import { PermanentOutboxError } from "../../src/modules/outbox/outbox";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const reviewer = { id: "reviewer", role: "company", staffRole: "ROLE-reviewer", permissions: ["applications.read", "applications.review"], name: "Reviewer", email: "reviewer@example.test", applicationId: null, sessionVersion: 1 } as Principal;
// The real time: the domain commands below read the clock, and only failed emails from the last
// 7 days can be resent, so a fixed date would make these tests fail a week later.
const NOW = new Date();
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
let seq = 0;
const key = () => `email-log-${String(++seq).padStart(6, "0")}`;
const outboxRow = (id: string, type: string, payload: Record<string, string>, extra: Record<string, unknown> = {}) => ({ _id: id, type, payload, status: "failed", attempts: 6, nextAttemptAt: ago(1), leaseUntil: null, lastError: "Mailbox unavailable", createdAt: ago(1), expiresAt: new Date(NOW.getTime() + 6 * 86_400_000), ...extra });
const rejects = async (promise: Promise<unknown>, code: string) => {
  const error = await promise.then(() => null, caught => caught);
  expect(error).toBeInstanceOf(DomainError);
  expect(error.code).toBe(code);
};

test("types come from labels, so older entries filter like new ones", () => {
  expect(kindOf("Custom email: Welcome to Batch 2")).toBe("Custom email");
  expect(kindOf("Sign-in link (requested by applicant)")).toBe("Sign-in link");
  expect(kindOf("Task reminder: Build the landing page")).toBe("Task reminder");
  expect(kindOf("Shortlisted")).toBe("Shortlisted");
  expect(kindOf("")).toBe("Email");
});

test("every email is logged with its type, including ones not about an applicant", async () => {
  const store = createMemoryDb();
  store.seed("applications", [{ _id: "OL-1", name: "Ana", email: "ana@x.test" }]);
  const log = createEmailLog({ collection: name => store.collection(name) as any });
  await log.recordOutbox(outboxRow("M1", "applicantStatus", { applicationId: "OL-1", status: "shortlisted" }) as any, "sent", undefined, ago(0));
  await log.recordOutbox(outboxRow("M2", "customEmail", { to: "Someone@Else.test", campaignId: "C1" }) as any, "failed", "Mailbox unavailable", ago(0));
  await log.recordOutbox(outboxRow("M3", "notice", { subject: "x" }) as any, "sent");
  await log.recordDirect({ applicationId: "", to: "staff@x.test", label: "Password reset link", kind: "Password reset", status: "sent" });
  const rows = store.collection("email_log").rows as any[];
  expect(rows.find(row => row._id === "M1")).toMatchObject({ applicationId: "OL-1", to: "ana@x.test", label: "Shortlisted", kind: "Shortlisted", source: "outbox", status: "sent" });
  expect(rows.find(row => row._id === "M2")).toMatchObject({ applicationId: "", to: "Someone@Else.test", kind: "Custom email", status: "failed", error: "Mailbox unavailable" });
  // No recipient at all: nothing to log.
  expect(rows.some(row => row._id === "M3")).toBe(false);
  expect(rows.find(row => row.label === "Password reset link")).toMatchObject({ kind: "Password reset", source: "direct" });
});

test("search filters by status, type, text and dates, a page at a time, newest first", async () => {
  const store = createMemoryDb();
  store.seed("applications", [{ _id: "OL-1", name: "Ana Applicant" }]);
  store.seed("email_log", [
    { _id: "A", applicationId: "OL-1", to: "ana@x.test", label: "Shortlisted", kind: "Shortlisted", status: "sent", at: ago(1) },
    { _id: "B", applicationId: "", to: "bob@x.test", label: "Custom email: Hello (team)", kind: "Custom email", status: "failed", error: "Bounced", at: ago(2), source: "outbox" },
    { _id: "C", applicationId: "OL-1", to: "ana@x.test", label: "Offer", status: "sent", at: ago(10) },
  ]);
  // A custom email whose campaign still has its text can be sent again.
  store.seed("custom_email_campaigns", [{ _id: "C1", subject: "Hello (team)", body: "Hi team", format: "text" }]);
  store.seed("outbox", [outboxRow("B", "customEmail", { to: "bob@x.test", campaignId: "C1" })]);
  const log = createEmailLog({ collection: name => store.collection(name) as any });
  await log.backfillKinds();
  expect((store.collection("email_log").rows as any[]).find(row => row._id === "C").kind).toBe("Offer");

  const all = await log.search({}, NOW);
  expect(all.items.map(item => item.id)).toEqual(["A", "B", "C"]);
  expect(all.counts).toEqual({ sent: 2, failed: 1, all: 3 });
  expect(all.kinds).toEqual(["Custom email", "Offer", "Shortlisted"]);
  expect(all.items[0]).toMatchObject({ applicantName: "Ana Applicant", retryable: false });
  expect(all.items[1]).toMatchObject({ applicationId: null, applicantName: null, retryable: true, error: "Bounced" });

  expect((await log.search({ status: "failed" }, NOW)).items.map(item => item.id)).toEqual(["B"]);
  expect((await log.search({ kind: "Offer" }, NOW)).items.map(item => item.id)).toEqual(["C"]);
  expect((await log.search({ q: "BOB@" }, NOW)).items.map(item => item.id)).toEqual(["B"]);
  // Search text is matched literally, never as a pattern.
  expect((await log.search({ q: "(team)" }, NOW)).items.map(item => item.id)).toEqual(["B"]);
  expect((await log.search({ q: ".*" }, NOW)).total).toBe(0);
  expect((await log.search({ from: ago(3).toISOString(), to: ago(1.5).toISOString() }, NOW)).items.map(item => item.id)).toEqual(["B"]);
  const second = await log.search({ page: 2, pageSize: 2 }, NOW);
  expect(second).toMatchObject({ total: 3, page: 2, pageSize: 2 });
  expect(second.items.map(item => item.id)).toEqual(["C"]);
  // Counts follow the other filters, whatever status is chosen.
  expect((await log.search({ status: "sent", q: "ana" }, NOW)).counts).toEqual({ sent: 2, failed: 0, all: 2 });
});

function domainSetup() {
  const store = createMemoryDb();
  store.seed("test_applications", [{ _id: "OL-1", name: "Ana", email: "ana@x.test", status: "Shortlisted", program: "Software Engineer Intern", programId: "software-engineer", schedule: "full_time", version: 2 }]);
  store.seed("test_accounts", [admin, reviewer].map(p => ({ _id: p.id, role: "company", staffRole: p.staffRole, sessionVersion: 1, email: p.email, name: p.name })));
  store.seed("test_outbox", [
    outboxRow("FAILED", "applicantStatus", { applicationId: "OL-1", status: "shortlisted" }),
    outboxRow("SENT", "applicantStatus", { applicationId: "OL-1", status: "shortlisted" }, { status: "sent", lastError: undefined }),
  ]);
  store.seed("test_email_log", [
    { _id: "FAILED", applicationId: "OL-1", to: "ana@x.test", label: "Shortlisted", kind: "Shortlisted", status: "failed", error: "Mailbox unavailable", at: ago(1), source: "outbox" },
    { _id: "SENT", applicationId: "OL-1", to: "ana@x.test", label: "Shortlisted", kind: "Shortlisted", status: "sent", at: ago(1), source: "outbox" },
    { _id: "OLD", applicationId: "OL-1", to: "ana@x.test", label: "Offer", kind: "Offer", status: "failed", at: ago(20), source: "outbox" },
    { _id: "LINK", applicationId: "OL-1", to: "ana@x.test", label: "Sign-in link", kind: "Sign-in link", status: "failed", at: ago(1), source: "direct" },
  ]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  return { store, domain, sent };
}

test("only admins can open the email log or resend emails", async () => {
  const { domain } = domainSetup();
  await rejects(domain.execute("email.log", {}, reviewer, ""), "FORBIDDEN");
  await rejects(domain.execute("email.retry", { ids: ["FAILED"] }, reviewer, key()), "FORBIDDEN");
  await rejects(domain.execute("email.retry", { ids: [] }, admin, key()), "INVALID_REQUEST");
  const page = await domain.execute("email.log", { status: "failed" }, admin, "");
  expect(Object.fromEntries(page.items.map((item: any) => [item.id, item.retryable]))).toEqual({ FAILED: true, LINK: false, OLD: false });
});

test("a retried email goes back in the queue, and its new outcome is logged", async () => {
  const { domain, store, sent } = domainSetup();
  const result = await domain.execute("email.retry", { ids: ["FAILED", "SENT", "OLD", "LINK"] }, admin, key());
  expect(result.retried).toEqual(["FAILED"]);
  expect(Object.fromEntries(result.skipped.map((item: any) => [item.id, item.reason]))).toMatchObject({
    SENT: "This email was sent.", OLD: expect.stringMatching(/7 days/), LINK: expect.stringMatching(/can't be resent/),
  });
  const row = (store.collection("test_outbox").rows as any[]).find(item => item._id === "FAILED");
  expect(row).toMatchObject({ status: "pending", attempts: 0 });
  expect(row.lastError).toBeUndefined();
  expect((store.collection("test_email_log").rows as any[]).some(item => item._id === "FAILED")).toBe(false);
  expect((store.collection("test_staff_audit").rows as any[]).filter(item => item.action === "email.retried")).toHaveLength(1);

  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.some(notice => notice.status === "shortlisted")).toBe(true);
  expect((store.collection("test_email_log").rows as any[]).find(item => item._id === "FAILED")).toMatchObject({ status: "sent", kind: "Shortlisted" });
});

function campaignSetup() {
  const store = createMemoryDb({ test_applications: ["email"] });
  store.seed("test_programs", [{ _id: "software-engineer", name: "Software Engineer Intern", enabled: true, fee: 0, stipend: 0 }]);
  store.seed("test_settings", [{ _id: "program", programEnabled: true, compensationMode: "both", applicationAlerts: false }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", intakeOpen: async () => true, github: null, quidlo: null, slack: null });
  const invites: any[] = [], customs: any[] = [];
  let failing = true;
  domain.setHooks({
    sendApplicationInvite: async (notice: any) => { if (failing) throw new PermanentOutboxError("Mailbox unavailable"); invites.push(notice); },
    sendCustomEmail: async (notice: any) => { if (failing) throw new PermanentOutboxError("Mailbox unavailable"); customs.push(notice); },
  });
  const log = () => store.collection("test_email_log").rows as any[];
  return { store, domain, invites, customs, log, succeed: () => { failing = false; } };
}

test("invite emails are logged as invites and can be resent as invites after their campaign has finished", async () => {
  const { domain, invites, customs, log, succeed, store } = campaignSetup();
  await domain.execute("customEmail.send", { recipients: [{ email: "invitee@example.test", name: "Ira Invitee" }], format: "invite", inviteDays: 7 }, admin, key());
  await domain.processOutbox();
  const failed = log()[0];
  expect(failed).toMatchObject({ applicationId: "", to: "invitee@example.test", kind: "Application invite", status: "failed" });
  expect(failed.label).toMatch(/^Application invite/);
  // The campaign is finished, so its format and text are gone.
  expect((store.collection("test_custom_email_campaigns").rows as any[])[0].format).toBeUndefined();
  expect((await domain.execute("email.log", { status: "failed" }, admin, "")).items[0]).toMatchObject({ kind: "Application invite", retryable: true });

  expect((await domain.execute("email.retry", { ids: [failed._id] }, admin, key())).retried).toEqual([failed._id]);
  succeed();
  await domain.processOutbox();
  expect(invites).toHaveLength(1);
  expect(invites[0]).toMatchObject({ to: "invitee@example.test" });
  expect(customs).toHaveLength(0);
  expect(log().find(row => row._id === failed._id)).toMatchObject({ kind: "Application invite", status: "sent" });
});

test("a finished custom email can't be resent blank: it isn't offered, is skipped, and never goes out empty", async () => {
  const { domain, customs, log, succeed, store } = campaignSetup();
  await domain.execute("customEmail.send", { recipients: [{ email: "someone@example.test", name: "Some One" }], subject: "Hello", body: "Hi there", format: "text" }, admin, key());
  await domain.processOutbox();
  const failed = log()[0];
  expect(failed).toMatchObject({ kind: "Custom email", label: "Custom email: Hello", status: "failed" });
  expect((await domain.execute("email.log", {}, admin, "")).items[0].retryable).toBe(false);
  const result = await domain.execute("email.retry", { ids: [failed._id] }, admin, key());
  expect(result.retried).toEqual([]);
  expect(result.skipped[0].reason).toMatch(/text is no longer kept/);

  // Even if the row were queued again some other way, delivery refuses rather than sending a blank email.
  const row = (store.collection("test_outbox").rows as any[]).find(item => item._id === failed._id);
  Object.assign(row, { status: "pending", attempts: 0, nextAttemptAt: new Date(0), leaseUntil: null });
  succeed();
  await domain.processOutbox();
  expect(customs).toHaveLength(0);
  expect(row).toMatchObject({ status: "failed", lastError: expect.stringMatching(/no longer kept/) });
});
