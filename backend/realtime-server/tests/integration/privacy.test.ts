import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "./domain";
import { decisionDeadline } from "../../src/modules/programs/offer-policy.mjs";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for isolated internship integration tests.");
const prefix = `test_intern_privacy_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
const admin = { id: "privacy-admin", role: "company", staffRole: "admin", name: "Admin", email: "privacy-admin@example.test", applicationId: null, sessionVersion: 1 } as any;
const recruiter = { id: "privacy-recruiter", role: "company", staffRole: "recruiter", name: "Recruiter", email: "privacy-recruiter@example.test", applicationId: null, sessionVersion: 1, permissions: ["applications.read", "applications.review"] } as any;
const key = () => `privacy-${randomUUID()}`;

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

async function applicant(status = "Applied", extra: Record<string, unknown> = {}) {
  const applicationId = `OL-${randomUUID()}`, email = `privacy-${randomUUID()}@example.test`;
  await domain.collection("applications").insertOne({ _id: applicationId, name: "Privacy Person", email, programId: "software-engineer", program: "Software Engineer Intern", status, appliedOn: "2026-01-01", history: [], notes: [], version: 1, ...extra });
  const account: Principal = { id: `ACC-${randomUUID()}`, email, name: "Privacy Person", role: "intern", applicationId, sessionVersion: 1 };
  await domain.collection("accounts").insertOne({ _id: account.id, email, name: account.name, role: "intern", applicationId });
  return { applicationId, email, account };
}

test("an applicant can withdraw before joining, once, and staff are told", async () => {
  const { applicationId, account } = await applicant("Shortlisted");
  const result = await domain.execute("application.withdraw", { applicationId, reason: "Took another offer" }, account, key()) as any;
  expect(result.status).toBe("Withdrawn");
  const row = await domain.collection("applications").findOne({ _id: applicationId });
  expect(row).toMatchObject({ status: "Withdrawn", withdrawalReason: "Took another offer" });
  expect(typeof row?.statusChangedOn).toBe("string");
  expect(await domain.collection("notifications").countDocuments({ applicationId, recipientRole: "company", title: "Application withdrawn" })).toBe(1);
  await expect(domain.execute("application.withdraw", { applicationId }, account, key())).rejects.toMatchObject({ code: "CONFLICT" });
});

test("only the applicant can withdraw their own application", async () => {
  const mine = await applicant(), other = await applicant();
  await expect(domain.execute("application.withdraw", { applicationId: other.applicationId }, mine.account, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("application.withdraw", { applicationId: mine.applicationId }, admin, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("erasing an applicant removes their data everywhere and audits it without personal details", async () => {
  const { applicationId, email, account } = await applicant("Rejected");
  // assessments: hand-ins to the removed Day-1 assignment, still in the database.
  for (const name of ["reviews", "checkins", "feedback", "resource_progress", "assessments"]) {
    await domain.collection(name).insertOne({ _id: `LINK-${randomUUID()}`, applicationId });
    await domain.collection(name).insertOne({ _id: `KEEP-${randomUUID()}`, applicationId: "unrelated-applicant" });
  }
  await domain.collection("messages").insertOne({ _id: `MSG-${randomUUID()}`, applicationId, body: "hello" });
  await domain.collection("projects").insertOne({ _id: `PRJ-${randomUUID()}`, name: "Kept", team: [applicationId, "someone-else"] });
  await expect(domain.execute("applicant.erase", { applicationId, confirmEmail: "wrong@example.test" }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("applicant.erase", { applicationId, confirmEmail: email }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  const result = await domain.execute("applicant.erase", { applicationId, confirmEmail: email.toUpperCase() }, admin, key()) as any;
  expect(result.erased).toBe(true);
  for (const name of ["applications", "accounts", "messages", "notifications", "outbox", "sessions", "reviews", "checkins", "feedback", "resource_progress", "assessments"]) {
    expect(await domain.collection(name).countDocuments({ $or: [{ _id: applicationId }, { applicationId }, { email }, { "payload.to": email }, { userId: account.id }] })).toBe(0);
  }
  for (const name of ["reviews", "checkins", "feedback", "resource_progress", "assessments"]) {
    expect(await domain.collection(name).countDocuments({ applicationId: "unrelated-applicant" })).toBe(1);
  }
  expect((await domain.collection("projects").findOne({ name: "Kept" }))?.team).toEqual(["someone-else"]);
  const audit = await domain.collection("staff_audit").findOne({ action: "applicant.erased", targetId: applicationId });
  expect(audit).toBeTruthy();
  expect(JSON.stringify(audit)).not.toContain(email);
});

test("erasing leaves only the staff log: attendance, AI reviews, handbooks, teams, invites and meetings go, and nobody else's do", async () => {
  const { applicationId, email } = await applicant("Rejected"), other = await applicant("Joined"), c = (name: string) => domain.collection(name) as any;
  const rows = (name: string, ...items: Record<string, unknown>[]) => c(name).insertMany(items);
  for (const name of ["handbook_progress", "handbook_acknowledgements", "attendance_records", "batch_welcome_recipients"]) await rows(name, { _id: `mine-${name}`, applicationId }, { _id: `keep-${name}`, applicationId: other.applicationId });
  for (const name of ["quidlo_invites", "team_memberships", "project_request_idle"]) await rows(name, { _id: applicationId }, { _id: other.applicationId });
  await rows("ai_reviews", { _id: applicationId }, { _id: other.applicationId });
  await rows("attendance_registrations", { _id: "reg-mine", seriesId: "S1", applicationId, registrantId: "R1", knownParticipantIds: ["Z1"] }, { _id: "reg-keep", seriesId: "S1", applicationId: other.applicationId, registrantId: "R2" });
  // Someone an admin said was this person, known in that meeting only by a name.
  await rows("attendance_resolutions", { _id: "res-mine", sessionId: "D1", groupKey: "name:privacy phone", applicationId }, { _id: "res-keep", sessionId: "D1", groupKey: "name:someone", applicationId: other.applicationId });
  const seen = (id: string, extra: Record<string, unknown>) => ({ _id: id, sessionId: "D1", registrantId: "", participantUserId: "", email: "", name: "", connectionKey: id, ...extra });
  await rows("attendance_intervals", seen("i1", { registrantId: "R1" }), seen("i2", { participantUserId: "Z1" }), seen("i3", { email }), seen("i4", { name: "Privacy  Phone" }), seen("keep-1", { registrantId: "R2" }), seen("keep-2", { name: "Privacy Phone", sessionId: "D2" }), seen("keep-3", { name: "Someone" }));
  const event = (id: string, participant: Record<string, unknown>) => ({ _id: id, receivedAt: new Date(), payload: { object: { participant } } });
  await rows("zoom_webhook_events", event("e1", { registrant_id: "R1" }), event("e2", { id: "Z1" }), event("e3", { email }), event("keep-e", { registrant_id: "R2", id: "" }));
  await rows("assignment_ai_reviews", { _id: "ar-mine", applicationId }, { _id: "ar-keep", applicationId: other.applicationId, outcome: { copyOf: { applicationId, name: "Privacy Person", percent: 80 }, result: { concerns: ["80% of the source files are identical to Privacy Person's hand-in.", "No tests"] } } });
  await rows("teams", { _id: "T1", name: "One", members: [applicationId, other.applicationId], leadId: applicationId, milestones: [{ id: "M1", ownerId: applicationId }, { id: "M2", ownerId: other.applicationId }] });
  await rows("batch_moves", { _id: "BM1", items: [{ applicationId }, { applicationId: other.applicationId }] });
  await rows("custom_email_campaigns", { _id: "CE1", recipients: [{ email }, { email: other.email }] });
  await rows("applicant_invites", { _id: "INV-mine", email }, { _id: "INV-keep", email: other.email });

  await domain.execute("applicant.erase", { applicationId, confirmEmail: email }, admin, key());
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) {
    if (!name.startsWith(prefix) || name.endsWith("staff_audit")) continue;
    const text = JSON.stringify(await connection.db.collection(name).find({}).toArray());
    expect([name, text.includes(applicationId) || text.includes(email)]).toEqual([name, false]);
  }
  const ids = async (name: string) => (await c(name).find({}).toArray()).map((row: any) => row._id).sort();
  expect(await ids("attendance_intervals")).toEqual(["keep-1", "keep-2", "keep-3"]);
  expect(await ids("zoom_webhook_events")).toEqual(["keep-e"]);
  expect(await ids("attendance_resolutions")).toEqual(["res-keep"]);
  for (const name of ["handbook_progress", "handbook_acknowledgements", "attendance_records", "batch_welcome_recipients"]) expect(await ids(name)).toEqual([`keep-${name}`]);
  for (const name of ["quidlo_invites", "team_memberships", "project_request_idle", "ai_reviews"]) expect(await ids(name)).toEqual([other.applicationId]);
  expect(await c("teams").findOne({ _id: "T1" })).toMatchObject({ members: [other.applicationId], leadId: null, milestones: [{ id: "M1", ownerId: null }, { id: "M2", ownerId: other.applicationId }] });
  const review = await c("assignment_ai_reviews").findOne({ _id: "ar-keep" });
  expect(review.outcome.copyOf).toEqual({ applicationId: "", name: "another applicant", percent: 80 });
  expect(review.outcome.result.concerns).toEqual(["80% of the source files are identical to another applicant's hand-in.", "No tests"]);
  expect((await c("batch_moves").findOne({ _id: "BM1" })).items).toEqual([{ applicationId: other.applicationId }]);
  expect((await c("custom_email_campaigns").findOne({ _id: "CE1" })).recipients).toEqual([{ email: other.email }]);
}, 30_000);

test("erasing one of someone's applications leaves what is found only by their address", async () => {
  const first = await applicant("Rejected"), second = `OL-${randomUUID()}`, c = (name: string) => domain.collection(name) as any;
  await c("applications").insertOne({ _id: second, name: "Privacy Person", email: first.email, programId: "sales", program: "Sales", status: "Applied", appliedOn: "2026-01-01", history: [], notes: [], version: 1 });
  await c("applicant_invites").insertOne({ _id: "INV-both", email: first.email });
  await c("attendance_intervals").insertOne({ _id: "both", sessionId: "D9", email: first.email, registrantId: "", participantUserId: "" });
  await domain.execute("applicant.erase", { applicationId: first.applicationId, confirmEmail: first.email }, admin, key());
  expect(await c("applicant_invites").countDocuments({ _id: "INV-both" })).toBe(1);
  expect(await c("attendance_intervals").countDocuments({ _id: "both" })).toBe(1);
  expect(await c("applications").countDocuments({ _id: second })).toBe(1);
});

test("an active intern can't be erased", async () => {
  const { applicationId, email } = await applicant("Joined");
  await domain.collection("interns").insertOne({ _id: `INT-${randomUUID()}`, applicationId, status: "Active" });
  await expect(domain.execute("applicant.erase", { applicationId, confirmEmail: email }, admin, key())).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await domain.collection("applications").countDocuments({ _id: applicationId })).toBe(1);
});

test("retention does nothing while off, then erases only final decisions older than the period", async () => {
  const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
  const expired = await applicant("Rejected", { statusChangedOn: old });
  const recent = await applicant("Rejected", { statusChangedOn: new Date().toISOString() });
  const open = await applicant("Shortlisted", { statusChangedOn: old });
  expect(await domain.runRetention()).toBe(0);
  await expect(domain.execute("settings.update", { patch: { retentionDays: 5 } }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await domain.execute("settings.update", { patch: { retentionDays: 365 } }, admin, key());
  expect(await domain.runRetention()).toBeGreaterThanOrEqual(1);
  expect(await domain.collection("applications").countDocuments({ _id: expired.applicationId })).toBe(0);
  expect(await domain.collection("applications").countDocuments({ _id: recent.applicationId })).toBe(1);
  expect(await domain.collection("applications").countDocuments({ _id: open.applicationId })).toBe(1);
  expect(await domain.collection("staff_audit").countDocuments({ action: "applicant.erased", targetId: expired.applicationId, "detail.reason": "retention" })).toBe(1);
  await domain.execute("settings.update", { patch: { retentionDays: null } }, admin, key());
});

test("an expired offer can't be accepted until an admin extends it", async () => {
  await domain.collection("programs").updateOne({ _id: "software-engineer" }, { $set: { stipend: 1000, fee: 0 } });
  const { applicationId, account } = await applicant("Selected");
  await domain.execute("settings.update", {patch:{durationSpec:{quantity:1,unit:"months"}}},admin,key());
  const preview=await domain.execute("offer.preview",{applicationId,startOn:"2030-11-24"},admin,"") as any;
  const offer = await domain.execute("offer.send", { ...preview, stipend: 500, expiresInDays: 3 }, admin, key()) as any;
  expect(offer.expiresOn).toBe(decisionDeadline(offer.sentOn, 3)); // 11:59 PM IST, three calendar days after sending
  await domain.collection("offers").updateOne({ applicationId }, { $set: { expiresOn: new Date(Date.now() - 60_000).toISOString() } });
  await expect(domain.execute("offer.accept", { applicationId, version:1 }, account, key())).rejects.toMatchObject({ code: "OFFER_EXPIRED" });
  await expect(domain.execute("offer.extend", { applicationId, days: 5 }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  const extended = await domain.execute("offer.extend", { applicationId, days: 5 }, admin, key()) as any;
  expect(Date.parse(extended.expiresOn)).toBeGreaterThan(Date.now() + 4 * 86_400_000);
  expect((await domain.execute("offer.accept", { applicationId, version:1 }, account, key()) as any).status).toBe("Accepted");
});

test("interns see resources for the program and can tick them off", async () => {
  const all = await domain.execute("resource.save", { title: "Git basics", url: "https://git-scm.com/book", type: "doc" }, admin, key()) as any;
  const reactOnly = await domain.execute("resource.save", { title: "React", url: "https://react.dev/learn", type: "course", minutes: 90, programIds: ["software-engineer"] }, admin, key()) as any;
  const systemsOnly = await domain.execute("resource.save", { title: "Systems", url: "https://example.test/sys", programIds: ["software-engineer"] }, admin, key()) as any;
  await expect(domain.execute("resource.save", { title: "x", url: "https://a.test" }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  const { account } = await applicant("Joined");
  await domain.execute("resource.complete", { resourceId: reactOnly.id }, account, key());
  const snapshot = await domain.execute("intern.snapshot", {}, account, key()) as any;
  const ids = snapshot.my.resources.map((item: any) => item.id);
  expect(ids).toEqual(expect.arrayContaining([all.id, reactOnly.id, systemsOnly.id]));
  expect(snapshot.my.resources.find((item: any) => item.id === reactOnly.id).done).toBe(true);
  await domain.execute("resource.complete", { resourceId: reactOnly.id, done: false }, account, key());
  expect((await domain.execute("intern.snapshot", {}, account, key()) as any).my.resources.find((item: any) => item.id === reactOnly.id).done).toBe(false);
});

test("active interns check in once a week and mentors can reply", async () => {
  const { applicationId, account } = await applicant("Joined");
  await expect(domain.execute("checkin.submit", { done: "Read docs", mood: 4 }, account, key())).rejects.toMatchObject({ code: "CONFLICT" });
  await domain.collection("interns").insertOne({ _id: `INT-${randomUUID()}`, applicationId, status: "Active" });
  await domain.execute("checkin.submit", { done: "Built the form", mood: 4 }, account, key());
  const edited = await domain.execute("checkin.submit", { done: "Built and tested the form", blockers: "Need API access", mood: 3 }, account, key()) as any;
  expect(await domain.collection("checkins").countDocuments({ applicationId })).toBe(1);
  await expect(domain.execute("checkin.submit", { done: "x", mood: 9 }, account, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("checkin.reply", { id: edited.id, reply: "Nice" }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await domain.execute("checkin.reply", { id: edited.id, reply: "Great progress — I'll get you API access." }, admin, key());
  const mine = await domain.execute("checkin.list", { applicationId }, account) as any;
  expect(mine.current).toMatchObject({ done: "Built and tested the form", mood: 3, reply: "Great progress — I'll get you API access.", repliedBy: "Admin" });
  expect(mine.streak).toBe(1);
  expect(await domain.collection("notifications").countDocuments({ applicationId, title: "Reply to your weekly check-in" })).toBe(1);
  const other = await applicant("Joined");
  await expect(domain.execute("checkin.list", { applicationId }, other.account)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("onboarding can't be approved until every required document is approved", async () => {
  await domain.execute("settings.update", { patch: { onboardingDocuments: [{ label: "ID proof" }, { label: "Bank form", required: false }] } }, admin, key());
  const { applicationId, account } = await applicant("Selected");
  await domain.collection("offers").insertOne({ _id: `OFFER-${randomUUID()}`, applicationId, status: "Accepted", startOn: "2030-12-02", endOn: "2031-03-01", stipend: 0 });
  await domain.collection("onboarding").insertOne({ _id: `ONB-${randomUUID()}`, applicationId, status: "Submitted", acknowledged: true });
  const fileId = `FILE-${randomUUID()}`, strangerFile = `FILE-${randomUUID()}`;
  await domain.collection("files").insertMany([{ _id: fileId, kind: "work", name: "id.pdf", status: "ready", ownerApplicationId: applicationId }, { _id: strangerFile, kind: "work", name: "x.pdf", status: "ready", ownerApplicationId: "someone-else" }]);
  const snapshot = await domain.execute("intern.snapshot", {}, account, key()) as any;
  expect(snapshot.my.documentChecklist.map((item: any) => item.id)).toEqual(["id-proof", "bank-form"]);
  await expect(domain.execute("onboarding.document", { applicationId, docId: "id-proof", attachmentId: strangerFile }, account, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await domain.execute("onboarding.document", { applicationId, docId: "id-proof", attachmentId: fileId }, account, key());
  await expect(domain.execute("onboarding.approve", { applicationId }, admin, key())).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("ID proof") });
  await expect(domain.execute("onboarding.reviewDocument", { applicationId, docId: "id-proof", decision: "Changes requested" }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await domain.execute("onboarding.reviewDocument", { applicationId, docId: "id-proof", decision: "Changes requested", note: "Photo is blurry" }, admin, key());
  await domain.execute("onboarding.document", { applicationId, docId: "id-proof", attachmentId: fileId }, account, key());
  await domain.execute("onboarding.reviewDocument", { applicationId, docId: "id-proof", decision: "Approved" }, admin, key());
  const intern = await domain.execute("onboarding.approve", { applicationId }, admin, key()) as any;
  expect(intern.status).toBe("Active");
  await domain.execute("settings.update", { patch: { onboardingDocuments: [] } }, admin, key());
});

test("completed interns give feedback once; only admins see comments", async () => {
  const { applicationId, account } = await applicant("Joined");
  await domain.collection("interns").insertOne({ _id: `INT-${randomUUID()}`, applicationId, status: "Active" });
  await expect(domain.execute("feedback.submit", { programRating: 5, mentorRating: 4, recommend: true }, account, key())).rejects.toMatchObject({ code: "CONFLICT" });
  await domain.collection("interns").updateOne({ applicationId }, { $set: { status: "Completed" } });
  expect(await domain.execute("feedback.mine", {}, account)).toMatchObject({ eligible: true, submitted: false });
  await domain.execute("feedback.submit", { programRating: 5, mentorRating: 4, recommend: true, comment: "Loved the mentoring" }, account, key());
  await expect(domain.execute("feedback.submit", { programRating: 1, mentorRating: 1 }, account, key())).rejects.toMatchObject({ code: "CONFLICT" });
  const forAdmin = await domain.execute("feedback.summary", {}, admin) as any;
  expect(forAdmin.count).toBeGreaterThanOrEqual(1);
  expect(forAdmin.comments.some((entry: any) => entry.comment === "Loved the mentoring")).toBe(true);
  const analyst = { ...recruiter, permissions: ["overview.read"] };
  const forStaff = await domain.execute("feedback.summary", {}, analyst) as any;
  expect(forStaff.count).toBe(forAdmin.count);
  expect(forStaff.comments).toEqual([]);
  await expect(domain.execute("feedback.summary", {}, recruiter)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("a mentor sees and reviews only the interns assigned to them", async () => {
  const mentorId = `mentor-${randomUUID()}`;
  await domain.collection("accounts").insertOne({ _id: mentorId, role: "company", staffRole: "mentor", name: "Mira Mentor", email: `${mentorId}@example.test`, sessionVersion: 1 });
  const mentor = { id: mentorId, role: "company", staffRole: "mentor", name: "Mira Mentor", email: `${mentorId}@example.test`, applicationId: null, sessionVersion: 1, permissions: ["overview.read", "interns.read", "tasks.read", "submissions.read", "submissions.feedback", "messages.interns"] } as any;
  const mine = await applicant("Joined"), theirs = await applicant("Joined");
  const myIntern = `INT-${randomUUID()}`, theirIntern = `INT-${randomUUID()}`;
  await domain.collection("interns").insertMany([{ _id: myIntern, applicationId: mine.applicationId, status: "Active", revision: 1 }, { _id: theirIntern, applicationId: theirs.applicationId, status: "Active", revision: 1 }]);
  await expect(domain.execute("intern.assignMentor", { internId: myIntern, mentorId: recruiter.id }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await domain.execute("intern.assignMentor", { internId: myIntern, mentorId }, admin, key());
  const listed = await domain.execute("intern.list", { pageSize: 100 }, mentor) as any;
  expect(listed.items.map((row: any) => row.applicationId)).toEqual([mine.applicationId]);
  const snapshot = await domain.execute("intern.snapshot", {}, mentor, key()) as any;
  expect(snapshot.data.interns.map((row: any) => row.applicationId)).toEqual([mine.applicationId]);
  await domain.collection("submissions").insertOne({ _id: `SUB-${randomUUID()}`, applicationId: theirs.applicationId, taskId: "t", version: 1, status: "Submitted" });
  const other = await domain.collection("submissions").findOne({ applicationId: theirs.applicationId });
  await expect(domain.execute("submission.review", { id: other!._id, decision: "Changes requested", feedback: "x" }, mentor, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("message.list", { applicationId: theirs.applicationId }, mentor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect((await domain.execute("intern.list", { pageSize: 100 }, admin) as any).items.length).toBeGreaterThanOrEqual(2);
  expect((await domain.execute("intern.snapshot", {}, mine.account, key()) as any).my.intern.mentorName).toBe("Mira Mentor");
});

test("reminders send once: interviews always, reviews and the digest only when switched on", async () => {
  const now = new Date("2026-11-16T04:00:00.000Z"); // Monday 09:30 India time
  const sent = () => domain.collection("outbox").find({ type: "notice" }).toArray();
  const interviewReminders = () => domain.collection("outbox").find({ type: "interviewReminder" }).toArray();
  const before = (await sent()).length;
  const interviewee = await applicant("Shortlisted");
  await domain.collection("interviews").insertOne({ _id: `INTV-${randomUUID()}`, applicationId: interviewee.applicationId, scheduledAt: new Date(now.getTime() + 20 * 3_600_000).toISOString(), meetingUrl: "https://meet.example.test/r", status: "Scheduled" });
  const waiting = await applicant("Applied", { appliedOn: "2026-11-01", assignedTo: recruiter.id });
  await domain.collection("accounts").updateOne({ _id: recruiter.id }, { $set: { email: "privacy-recruiter@example.test" } });
  await domain.execute("settings.update", { patch: { weeklyDigest: false, reviewReminder: false } }, admin, key());
  const off = await domain.runReminders(now);
  expect(off).toMatchObject({ interviews: 1, reviews: 0, digests: 0 });
  await domain.execute("settings.update", { patch: { weeklyDigest: true, reviewReminder: true } }, admin, key());
  const on = await domain.runReminders(now);
  expect(on.interviews).toBe(0); // already reminded
  expect(on.reviews).toBeGreaterThanOrEqual(1);
  expect(on.digests).toBeGreaterThanOrEqual(1);
  const rows = (await sent()).slice(before);
  expect((await interviewReminders()).some(row => row.payload.applicationId === interviewee.applicationId)).toBe(true);
  expect(rows.some(row => row.payload.to === "privacy-recruiter@example.test" && row.payload.items.includes("Privacy Person") && row.payload.ctaPath.includes("assignee=me"))).toBe(true);
  expect(rows.some(row => row.payload.to === admin.email && row.payload.subject === "Your weekly internship summary")).toBe(true);
  expect(await domain.runReminders(now)).toMatchObject({ interviews: 0, reviews: 0, digests: 0 });
  expect((await domain.collection("applications").findOne({ _id: waiting.applicationId }))?.reviewReminderSentOn).toBeTruthy();
  await domain.execute("settings.update", { patch: { weeklyDigest: false, reviewReminder: false } }, admin, key());
});
