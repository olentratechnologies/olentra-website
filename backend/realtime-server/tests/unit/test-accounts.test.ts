import { expect, test } from "bun:test";
import { createTestDirectory, dataScope, rowInScope } from "../../src/shared/test-scope";
import { testStage } from "../../src/modules/test-accounts/test-accounts";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const mentor: Principal = { ...admin, id: "mentor", staffRole: "mentor", permissions: ["applications.read", "interns.read"] };
const intern = (applicationId: string) => ({ id: `U-${applicationId}`, role: "intern", name: applicationId, email: `${applicationId}@x.test`, applicationId, sessionVersion: 1 }) as unknown as Principal;
let seq = 0;
const key = () => `test-accounts-${String(++seq).padStart(8, "0")}`;
const TEST = { testMode: true };

/** Two real interns and two test accounts at different stages. */
function world() {
  const store = createMemoryDb();
  const app = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status, schedule: "full_time", batch: "Batch 1", version: 1, appliedOn: "2026-11-20", programId: "software-engineer", program: "Software", ...extra });
  store.seed("test_applications", [
    app("real1", "Joined"), app("real2", "Selected"),
    app("test1", "Joined", { test: true, testSubmittedBy: "admin" }), app("test2", "Applied", { test: true, testSubmittedBy: "admin", schedule: "part_time" }),
    app("test3", "Selected", { test: true, testSubmittedBy: "admin" }),
  ]);
  store.seed("test_offers", ["real1", "real2", "test1"].map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted", startOn: "2026-11-27", endOn: "2026-12-26" })));
  store.seed("test_interns", ["real1", "test1"].map(id => ({ _id: `I-${id}`, applicationId: id, status: "Active", batch: "Batch 1" })));
  store.seed("test_accounts", [
    { _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" },
    { _id: "mentor", role: "company", staffRole: "mentor", sessionVersion: 1, email: "mentor@example.test", name: "Mentor" },
  ]);
  const zoomCalls: string[] = [];
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const fakeZoom: any = {
    getMeeting: async () => ({ id: 1, type: 8, settings: { approval_type: 0, registration_type: 3 }, occurrences: [{ occurrence_id: "1", start_time: `${day(1)}T04:30:00Z`, duration: 30, status: "available" }] }),
    listRegistrants: async () => [],
    deleteRegistrant: async (_id: string, registrantId: string) => { zoomCalls.push(`delete ${registrantId}`); },
    addRegistrant: async (_id: string, person: any) => { zoomCalls.push(`add ${person.email}`); return { registrant_id: `R-${person.email}`, join_url: `https://zoom.us/w/1?tk=${person.email}` }; },
  };
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: fakeZoom, webhookSecret: "secret", linkKey: Buffer.alloc(32, 7) } });
  const links: string[] = [];
  domain.setHooks({ portalSignInLink: async (email, applicationId) => { links.push(`${email}|${applicationId}`); return `https://site.test/intern/verify?token=one-time-${applicationId}`; } });
  return { store, domain, zoomCalls, links };
}
const ids = (items: { applicationId?: string; id?: string }[]) => items.map(item => item.applicationId || item.id).sort();

test("Test mode is an admin's choice; everyone else, and every background job, sees real data", async () => {
  expect(dataScope({ testMode: true }, admin)).toBe("test");
  expect(dataScope({}, admin)).toBe("real");
  expect(dataScope({ testMode: true }, mentor)).toBe("real");
  expect(dataScope({ testMode: true }, intern("test1"))).toBe("real");
  expect(dataScope({ testMode: true }, null)).toBe("real");
  expect(rowInScope({ test: true }, "test")).toBe(true);
  expect(rowInScope({}, "test")).toBe(false);
  expect(rowInScope({ test: true }, "any")).toBe(true);
  const { store } = world();
  const directory = createTestDirectory(store.collection("test_applications") as any);
  expect([...await directory.ids()].sort()).toEqual(["test1", "test2", "test3"]);
  expect(await directory.keep(["real1", "test1", "test2"], "real")).toEqual(["real1"]);
  expect(await directory.keep(["real1", "test1"], "test")).toEqual(["test1"]);
});

test("applications: real ones normally, test accounts only in Test mode", async () => {
  const { domain } = world();
  expect(ids((await domain.execute("application.list", {}, admin, "")).items)).toEqual(["real1", "real2"]);
  expect(ids((await domain.execute("application.list", TEST, admin, "")).items)).toEqual(["test1", "test2", "test3"]);
  // A mentor can't switch to test accounts.
  expect(ids((await domain.execute("application.list", TEST, mentor, "")).items)).toEqual(["real1", "real2"]);
  // The dashboard's own data follows the same rule.
  const { data: snapshot } = await domain.execute("intern.snapshot", {}, admin, "");
  expect(snapshot.applications.map((row: any) => row.id).sort()).toEqual(["real1", "real2"]);
  expect(snapshot.interns.map((row: any) => row.applicationId)).toEqual(["real1"]);
  const { data: testSnapshot } = await domain.execute("intern.snapshot", TEST, admin, "");
  expect(testSnapshot.interns.map((row: any) => row.applicationId)).toEqual(["test1"]);
  expect(testSnapshot.offers.map((row: any) => row.applicationId)).toEqual(["test1"]);
});

test("a bulk change never crosses between real applications and test accounts", async () => {
  const { domain } = world();
  const realMode = await domain.execute("application.bulkUpdate", { status: "Rejected", items: [{ id: "test2", expectedVersion: 1 }] }, admin, key());
  expect(realMode).toEqual([{ id: "test2", ok: false, error: "Test accounts are changed in Test mode." }]);
  const testMode = await domain.execute("application.bulkUpdate", { ...TEST, status: "Rejected", items: [{ id: "real2", expectedVersion: 1 }] }, admin, key());
  expect(testMode).toEqual([{ id: "real2", ok: false, error: "Only test accounts can be changed in Test mode." }]);
});

test("Day-1 assignment and onboarding audiences follow the mode", async () => {
  const { domain } = world();
  expect(ids((await domain.execute("assessment.eligible", {}, admin, "")).items)).toEqual(["real1", "real2"]);
  expect(ids((await domain.execute("assessment.eligible", TEST, admin, "")).items)).toEqual(["test1"]);
  // Sending to "everyone shown" in Test mode can't reach a real intern, even if its ID is sent.
  const sent = await domain.execute("assessment.sendMany", { ...TEST, applicationIds: ["test1", "real1"] }, admin, key());
  expect(sent.sent).toBe(1);
  expect(ids((await domain.execute("assessment.list", TEST, admin, "")).items)).toEqual(["test1"]);
  expect((await domain.execute("assessment.list", {}, admin, "")).items).toEqual([]);
  expect(ids((await domain.execute("onboarding.pending", {}, admin, "")).items)).toEqual(["real1", "real2"]);
  expect(ids((await domain.execute("onboarding.pending", TEST, admin, "")).items)).toEqual(["test1"]);
});

test("attendance: a meeting added in Test mode is for test accounts only, and one Zoom meeting can't serve both", async () => {
  const { domain, zoomCalls } = world();
  const meeting = (zoomMeetingId: string) => ({ title: "Stand-up", zoomMeetingId, startTime: "10:00", durationMinutes: 30, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] });
  const real = await domain.execute("attendance.series.save", meeting("811111111"), admin, key());
  const testSeries = await domain.execute("attendance.series.save", { ...meeting("822222222"), ...TEST }, admin, key());
  expect([real.audience, testSeries.audience]).toEqual(["real", "test"]);
  await expect(domain.execute("attendance.series.save", { ...meeting("811111111"), ...TEST }, admin, key())).rejects.toThrow("already used");
  expect((await domain.execute("attendance.setup", {}, admin, "")).series.map((row: any) => row.id)).toEqual([real.id]);
  expect((await domain.execute("attendance.setup", TEST, admin, "")).series.map((row: any) => row.id)).toEqual([testSeries.id]);
  await domain.execute("attendance.registrations.sync", { id: real.id }, admin, key());
  await domain.execute("attendance.registrations.sync", { id: testSeries.id, ...TEST }, admin, key());
  expect(zoomCalls.sort()).toEqual(["add real1@x.test", "add real2@x.test", "add test1@x.test"]);
  // The test intern's portal shows the test meeting only.
  const mine = await domain.execute("attendance.mine", { peek: true }, intern("test1"), "");
  expect(mine.meetings.map((row: any) => row.seriesId)).toEqual([testSeries.id]);
});

test("Test Accounts: stages, a portal link only for test accounts from Selected, and a full delete", async () => {
  const { store, domain, links } = world();
  const listing = await domain.execute("testAccount.list", {}, admin, "");
  expect(listing.counts).toEqual({ full_time: 2, part_time: 1, all: 3 });
  expect(Object.fromEntries(listing.items.map((item: any) => [item.applicationId, [item.stage, item.canOpenPortal, item.createdBy]]))).toEqual({
    test1: ["Joined", true, "Admin"], test2: ["Applied", false, "Admin"], test3: ["Selected", true, "Admin"],
  });
  expect((await domain.execute("testAccount.list", { schedule: "part_time" }, admin, "")).items.map((item: any) => item.applicationId)).toEqual(["test2"]);

  await expect(domain.execute("testAccount.portalLink", { applicationId: "real1" }, admin, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("testAccount.portalLink", { applicationId: "test2" }, admin, key())).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await domain.execute("testAccount.portalLink", { applicationId: "test3" }, admin, key())).toEqual({ url: "https://site.test/intern/verify?token=one-time-test3", expiresInMinutes: 15 });
  expect(links).toEqual(["test3@x.test|test3"]);
  await expect(domain.execute("testAccount.list", {}, mentor, "")).rejects.toMatchObject({ code: "FORBIDDEN" });

  // Delete: real applications refused; the email must be typed; an active test intern can go.
  await expect(domain.execute("testAccount.delete", { applicationId: "real1", confirmEmail: "real1@x.test" }, admin, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("testAccount.delete", { applicationId: "test1", confirmEmail: "wrong@x.test" }, admin, key())).rejects.toThrow("email");
  store.seed("test_assessments", [{ _id: "AS-test1", applicationId: "test1", sentAt: "2026-11-28" }]);
  store.seed("test_team_memberships", [{ _id: "test1", teamId: "TEAM-1" }]);
  const result = await domain.execute("testAccount.delete", { applicationId: "test1", confirmEmail: "TEST1@x.test" }, admin, key());
  expect(result.deleted).toBe(true);
  expect(store.collection("test_applications").rows.map(row => row._id).sort()).toEqual(["real1", "real2", "test2", "test3"]);
  for (const name of ["test_interns", "test_offers", "test_assessments", "test_team_memberships"]) expect(store.collection(name).rows.some(row => row.applicationId === "test1" || row._id === "test1")).toBe(false);
  expect(store.collection("test_staff_audit").rows.map(row => row.action)).toEqual(expect.arrayContaining(["testAccount.portalOpened", "testAccount.deleted"]));
  expect((await domain.execute("testAccount.list", {}, admin, "")).counts.all).toBe(2);
});

test("a test account's certificate never verifies as real", async () => {
  const { store, domain } = world();
  const number = "OLENTRA-11111111-2222-3333-4444-555555555555";
  store.seed("test_certificates", [{ _id: "CERT-1", certificateNumber: number, applicationId: "test1", internId: "I-test1", recipient: "test1 Person", program: "Software", issuedOn: "2026-12-26", status: "Issued", test: true }]);
  expect(await domain.execute("certificate.verify", { number }, null, "")).toMatchObject({ valid: false, test: true, recipient: "test1 Person" });
});

test("stages follow the real applicant journey", () => {
  const application = (status: string) => ({ _id: "x", status });
  expect(testStage({ application: application("Applied") })).toBe("Applied");
  expect(testStage({ application: application("Shortlisted"), interview: { _id: "i" } })).toBe("Interview scheduled");
  expect(testStage({ application: application("Selected"), offer: { _id: "o", status: "Sent" } })).toBe("Offer sent");
  expect(testStage({ application: application("Selected"), offer: { _id: "o", status: "Accepted" }, onboarding: { _id: "f", status: "Submitted" } })).toBe("Onboarding submitted");
  expect(testStage({ application: application("Joined"), intern: { _id: "n", status: "Completed" } })).toBe("Completed");
});
