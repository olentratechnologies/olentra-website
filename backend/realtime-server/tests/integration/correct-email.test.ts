import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain } from "./domain";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for isolated internship integration tests.");
const prefix = `test_intern_correct_email_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
const admin = { id: "correct-admin", role: "company", staffRole: "admin", name: "Admin", email: "correct-admin@example.test", applicationId: null, sessionVersion: 1 } as any;
const recruiter = { id: "correct-recruiter", role: "company", staffRole: "recruiter", name: "Recruiter", email: "correct-recruiter@example.test", applicationId: null, sessionVersion: 1, permissions: ["applications.read", "applications.review"] } as any;
const key = () => `correct-${randomUUID()}`;

beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix });
  await domain.initialize();
  await domain.collection("accounts").insertMany([
    { _id: admin.id, role: "company", staffRole: "admin", name: admin.name, email: admin.email, sessionVersion: 1 },
    { _id: recruiter.id, role: "company", staffRole: "recruiter", name: recruiter.name, email: recruiter.email, sessionVersion: 1 },
  ]);
}, 20000);
afterAll(async () => {
  if (!connection) return;
  const names = await connection.db.listCollections({}, { nameOnly: true }).toArray();
  for (const { name } of names) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 20000);

async function applicant(status = "Applied", { programId = "software-engineer", email = `person-${randomUUID()}@gmail.con`, account = false } = {}) {
  const applicationId = `OL-${randomUUID()}`;
  await domain.collection("applications").insertOne({ _id: applicationId, name: "Typo Person", email, programId, program: "Software Engineer Intern", status, appliedOn: "2026-12-07", history: [], notes: [], version: 1 });
  const accountId = `ACC-${randomUUID()}`;
  if (account) {
    await domain.collection("accounts").insertOne({ _id: accountId, email, name: "Typo Person", role: "intern", applicationId });
    await domain.collection("sessions").insertOne({ _id: `SES-${randomUUID()}`, userId: accountId });
  }
  return { applicationId, email, accountId };
}
const fixed = (email: string) => email.replace("@gmail.con", "@gmail.com");

test("an admin corrects a mistyped address everywhere and re-sends what bounced", async () => {
  const { applicationId, email, accountId } = await applicant("Selected", { account: true });
  const other = await applicant("Applied", { programId: "seo", email });
  await domain.collection("outbox").insertOne({ _id: `MAIL-${randomUUID()}`, type: "notice", payload: { to: email }, status: "pending", attempts: 0, nextAttemptAt: new Date(), createdAt: new Date() } as any);
  await domain.collection("offers").insertOne({ _id: `OFR-${randomUUID()}`, applicationId, status: "Accepted", email, pendingRevision: { version: 2, email } } as any);
  await domain.collection("offer_versions").insertOne({ _id: `${applicationId}:1`, applicationId, version: 1, email } as any);
  const result = await domain.execute("application.correctEmail", { applicationId, email: fixed(email).toUpperCase(), expectedVersion: 1, resend: { confirmation: true, status: true } }, admin, key()) as any;
  expect(result).toMatchObject({ corrected: 2, resent: ["confirmation", "status"], assignment: null, offerNote: null });
  expect(result.application.email).toBe(fixed(email));
  for (const id of [applicationId, other.applicationId]) {
    const row = await domain.collection("applications").findOne({ _id: id });
    expect(row).toMatchObject({ email: fixed(email), version: 2 });
    expect(row?.history.at(-1).title).toBe("Email address corrected");
  }
  expect((await domain.collection("accounts").findOne({ _id: accountId }))?.email).toBe(fixed(email));
  expect(await domain.collection("sessions").countDocuments({ userId: accountId })).toBe(0);
  // Offer and "selected" emails go to the offer's own copy of the address.
  expect(await domain.collection("offers").findOne({ applicationId })).toMatchObject({ email: fixed(email), pendingRevision: { email: fixed(email) } });
  expect((await domain.collection("offer_versions").findOne({ applicationId }))?.email).toBe(fixed(email));
  expect(await domain.collection("outbox").countDocuments({ "payload.to": email })).toBe(0);
  expect(await domain.collection("outbox").countDocuments({ type: "applicationConfirmation", "payload.to": fixed(email), "payload.applicationId": applicationId })).toBe(1);
  expect(await domain.collection("outbox").countDocuments({ type: "applicantStatus", "payload.applicationId": applicationId, "payload.status": "selected" })).toBe(1);
  const audit = await domain.collection("staff_audit").findOne({ action: "application.emailCorrected", targetId: applicationId });
  expect(JSON.stringify(audit)).not.toContain("gmail");
});

test("typos, clashes, joined interns, stale versions and non-admins are refused", async () => {
  const { applicationId, email } = await applicant();
  const run = (params: Record<string, unknown>, actor = admin) => domain.execute("application.correctEmail", { applicationId, expectedVersion: 1, email: fixed(email), ...params }, actor, key());
  await expect(run({}, recruiter)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run({ email: "someone@yahoo.con" })).rejects.toMatchObject({ code: "INVALID_REQUEST", message: expect.stringContaining("someone@yahoo.com") });
  await expect(run({ email })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run({ expectedVersion: 5 })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(run({ email: admin.email })).rejects.toMatchObject({ code: "CONFLICT" });
  const taken = await applicant("Applied", { email: `taken-${randomUUID()}@gmail.com` });
  await expect(run({ email: taken.email })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("already applied") });
  const joined = await applicant("Joined");
  await expect(domain.execute("application.correctEmail", { applicationId: joined.applicationId, expectedVersion: 1, email: fixed(joined.email) }, admin, key())).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("joined") });
  expect((await domain.collection("applications").findOne({ _id: applicationId }))?.email).toBe(email);
});

test("an expired offer is pointed to Offers, and a missing assignment is reported", async () => {
  const { applicationId, email } = await applicant("Selected");
  await domain.collection("offers").insertOne({ _id: `OFR-${randomUUID()}`, applicationId, status: "Sent", expiresOn: "2026-11-30T00:00:00.000Z" } as any);
  const result = await domain.execute("application.correctEmail", { applicationId, email: fixed(email), expectedVersion: 1, resend: { assignment: true } }, admin, key()) as any;
  expect(result.offerNote).toContain("Extend it from Offers");
  expect(result.assignment).toBe("They have no assignment to send.");
});

test("saving the current address again repairs offer copies a correction missed", async () => {
  const good = `fixed-${randomUUID()}@gmail.com`;
  const { applicationId } = await applicant("Selected", { email: good });
  const run = () => domain.execute("application.correctEmail", { applicationId, email: good, expectedVersion: 1 }, admin, key());
  await domain.collection("offers").insertOne({ _id: `OFR-${randomUUID()}`, applicationId, status: "Sent", email: good.replace(".com", ".con") } as any);
  const result = await run() as any;
  expect(result.corrected).toBe(1);
  expect((await domain.collection("offers").findOne({ applicationId }))?.email).toBe(good);
  expect((await domain.collection("applications").findOne({ _id: applicationId }))?.history).toHaveLength(0);
  // Nothing left to repair: it's an ordinary "same address" mistake again.
  await expect(domain.execute("application.correctEmail", { applicationId, email: good, expectedVersion: 2 }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("the email log records where an email really went, not the application's current address", async () => {
  const sent: string[] = [];
  domain.setHooks({ async sendApplicantStatus(notice: { to: string }) { sent.push(notice.to); }, async sendApplicationConfirmation(to: string) { sent.push(to); } } as any);
  const good = `logged-${randomUUID()}@gmail.com`, stale = good.replace(".com", ".con");
  const { applicationId } = await applicant("Selected", { email: good });
  // An offer that still holds an old address: the "selected" email goes to that copy.
  await domain.collection("offers").insertOne({ _id: `OFR-${randomUUID()}`, applicationId, status: "Sent", email: stale } as any);
  await domain.collection("outbox").insertOne({ _id: `MAIL-${randomUUID()}`, type: "applicantStatus", payload: { applicationId, status: "selected" }, status: "pending", attempts: 0, nextAttemptAt: new Date(0), leaseUntil: null, createdAt: new Date() } as any);
  await domain.collection("outbox").insertOne({ _id: `MAIL-${randomUUID()}`, type: "applicationConfirmation", payload: { applicationId, to: good, name: "Typo Person", programName: "Software Engineer Intern" }, status: "pending", attempts: 0, nextAttemptAt: new Date(0), leaseUntil: null, createdAt: new Date() } as any);
  for (let i = 0; i < 5 && sent.length < 2; i++) await domain.processOutbox(50);
  expect(sent).toContain(stale);
  const log = await domain.collection("email_log").find({ applicationId }).toArray();
  expect(log.find(row => row.label === "Selected")?.to).toBe(stale);
  expect(log.find(row => row.label === "Application received")?.to).toBe(good);
});
