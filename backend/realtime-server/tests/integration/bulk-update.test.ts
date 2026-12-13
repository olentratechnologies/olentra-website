import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain } from "./domain";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for isolated internship integration tests.");
const prefix = `test_intern_bulk_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
const admin = { id: "bulk-admin", role: "company", staffRole: "admin", name: "Admin", email: "bulk-admin@example.test", applicationId: null, sessionVersion: 1 } as any;
const recruiter = { id: "bulk-recruiter", role: "company", staffRole: "recruiter", name: "Recruiter", email: "bulk-recruiter@example.test", applicationId: null, sessionVersion: 1, permissions: ["applications.read", "applications.review"] } as any;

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

const seed = async (count: number, tag: string) => {
  const rows = Array.from({ length: count }, (_, index) => ({ _id: `OL-${tag}-${index}`, name: `Bulk ${index}`, email: `${tag}-${index}@example.test`, programId: "software-engineer", program: "Software Engineer Intern", status: "Applied", appliedOn: "2026-11-01", history: [], notes: [], version: 1 }));
  await domain.collection("applications").insertMany(rows);
  return rows.map(row => ({ id: row._id, expectedVersion: 1 }));
};

test("one bulk request updates many rows and reports each one", async () => {
  const items = await seed(50, "many");
  items[7]!.expectedVersion = 99; // stale: someone else changed it
  const results = await domain.execute("application.bulkUpdate", { items, status: "Shortlisted" }, admin, `bulk-${randomUUID()}`) as any[];
  expect(results).toHaveLength(50);
  expect(results.filter(row => row.ok)).toHaveLength(49);
  expect(results[7]).toMatchObject({ id: items[7]!.id, ok: false });
  expect(await domain.collection("applications").countDocuments({ _id: { $regex: /^OL-many-/ }, status: "Shortlisted" })).toBe(49);
});

test("retrying the same bulk request does not apply it twice", async () => {
  const items = await seed(3, "retry");
  const key = `bulk-${randomUUID()}`;
  const first = await domain.execute("application.bulkUpdate", { items, status: "Under Review" }, admin, key) as any[];
  const again = await domain.execute("application.bulkUpdate", { items, status: "Under Review" }, admin, key) as any[];
  expect(again).toEqual(first);
  expect((await domain.collection("applications").findOne({ _id: items[0]!.id }))?.version).toBe(2);
});

test("a recruiter can't make final decisions in bulk", async () => {
  const items = await seed(2, "final");
  await expect(domain.execute("application.bulkUpdate", { items, status: "Rejected" }, recruiter, `bulk-${randomUUID()}`)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await domain.collection("applications").countDocuments({ _id: { $regex: /^OL-final-/ }, status: "Rejected" })).toBe(0);
  const allowed = await domain.execute("application.bulkUpdate", { items, status: "Shortlisted" }, recruiter, `bulk-${randomUUID()}`) as any[];
  expect(allowed.every(row => row.ok)).toBe(true);
});

test("application.list computes filter counts only when asked", async () => {
  await seed(2, "facet");
  const plain = await domain.execute("application.list", { search: "facet-", pageSize: 5 }, admin) as any;
  expect(plain.total).toBe(2);
  expect(plain.counts).toBeUndefined();
  const withCounts = await domain.execute("application.list", { search: "facet-", pageSize: 1, facets: true }, admin) as any;
  expect(withCounts.counts.statuses.Applied).toBe(2);
});

test("status decisions are audited and the audit log filters by area", async () => {
  const [item] = await seed(1, "audit");
  await domain.execute("application.update", { id: item!.id, status: "Shortlisted", expectedVersion: 1 }, admin, `audit-${randomUUID()}`);
  const decisions = await domain.execute("audit.list", { area: "applications", pageSize: 100 }, admin) as any;
  const row = decisions.items.find((entry: any) => entry.targetId === item!.id);
  expect(row).toMatchObject({ action: "application.status", actorId: admin.id, detail: { from: "Applied", to: "Shortlisted" } });
  const staffOnly = await domain.execute("audit.list", { area: "staff", pageSize: 100 }, admin) as any;
  expect(staffOnly.items.some((entry: any) => entry.action.startsWith("application."))).toBe(false);
  await expect(domain.execute("audit.list", {}, recruiter)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("each reviewer keeps one score sheet and the list sorts by the average", async () => {
  const [high, low] = await seed(2, "score");
  await domain.execute("review.save", { applicationId: high!.id, scores: { video: 5, skills: 5, communication: 4 } }, admin, `score-${randomUUID()}`);
  await domain.execute("review.save", { applicationId: high!.id, scores: { video: 3, skills: 3, communication: 3 } }, recruiter, `score-${randomUUID()}`);
  await domain.execute("review.save", { applicationId: high!.id, scores: { video: 5, skills: 5, communication: 5 } }, admin, `score-${randomUUID()}`); // edit, not a new sheet
  await domain.execute("review.save", { applicationId: low!.id, scores: { video: 1 } }, admin, `score-${randomUUID()}`);
  const sheet = await domain.execute("review.list", { applicationId: high!.id }, recruiter) as any;
  expect(sheet.reviews).toHaveLength(2);
  expect(sheet.average).toBe(4);
  expect(sheet.mine.total).toBe(3);
  await expect(domain.execute("review.save", { applicationId: high!.id, scores: { video: 9 } }, admin, `score-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const sorted = await domain.execute("application.list", { search: "score-", sortField: "score", sortDirection: "desc" }, admin) as any;
  expect(sorted.items.map((row: any) => row.id)).toEqual([high!.id, low!.id]);
  expect(sorted.items[0].score).toBe(4);
});

test("applications can be assigned to a reviewer and filtered by assignee", async () => {
  const items = await seed(3, "assign");
  const reviewers = await domain.execute("staff.reviewers", {}, recruiter) as any[];
  expect(reviewers.map(r => r.id)).toEqual(expect.arrayContaining([admin.id, recruiter.id]));
  const result = await domain.execute("application.assign", { applicationIds: items.slice(0, 2).map(i => i.id), assigneeId: recruiter.id }, admin, `assign-${randomUUID()}`) as any;
  expect(result).toMatchObject({ updated: 2, assigneeName: "Recruiter" });
  const mine = await domain.execute("application.list", { search: "assign-", assignee: "me" }, recruiter) as any;
  expect(mine.items.map((row: any) => row.id).sort()).toEqual(items.slice(0, 2).map(i => i.id).sort());
  const open = await domain.execute("application.list", { search: "assign-", assignee: "unassigned" }, recruiter) as any;
  expect(open.items.map((row: any) => row.id)).toEqual([items[2]!.id]);
  await expect(domain.execute("application.assign", { applicationIds: [items[2]!.id], assigneeId: "not-staff" }, admin, `assign-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await domain.execute("application.assign", { applicationIds: [items[0]!.id], assigneeId: null }, admin, `assign-${randomUUID()}`);
  expect((await domain.collection("applications").findOne({ _id: items[0]!.id }))?.assignedTo).toBeUndefined();
  const event = await domain.collection("events").findOne({ type: "application.assigned", assigneeId: recruiter.id });
  expect(event?.assignedBy).toBe(admin.id);
});

test("reviewers bookmark applications for the whole team and filter by them", async () => {
  const items = await seed(4, "bookmark");
  const starred = items.slice(0, 3).map(i => i.id);
  const key = `bookmark-${randomUUID()}`;
  expect(await domain.execute("application.bookmark", { applicationIds: starred, bookmarked: true }, recruiter, key)).toMatchObject({ updated: 3, bookmarked: true });
  // A retry with the same key is not applied twice.
  expect(await domain.execute("application.bookmark", { applicationIds: starred, bookmarked: true }, recruiter, key)).toMatchObject({ updated: 3 });
  // Another reviewer sees the same bookmarks, and the first bookmarker is kept.
  const list = await domain.execute("application.list", { search: "bookmark-", bookmarked: true, facets: true }, admin) as any;
  expect(list.items.map((row: any) => row.id).sort()).toEqual([...starred].sort());
  expect(list.counts.bookmarked).toBe(3);
  expect(list.items[0]).toMatchObject({ bookmarked: true, bookmarkedBy: recruiter.id, bookmarkedByName: "Recruiter" });
  // The applicant never sees the team's bookmark.
  const applicant = { id: "bookmark-applicant", role: "intern", name: "Bulk 0", email: "bookmark-0@example.test", applicationId: starred[0], sessionVersion: 1 } as any;
  const own = await domain.execute("application.get", { id: starred[0] }, applicant) as any;
  for (const field of ["bookmarked", "bookmarkedBy", "bookmarkedByName", "bookmarkedOn"]) expect(own[field]).toBeUndefined();
  expect(await domain.execute("application.bookmark", { applicationIds: [starred[0]], bookmarked: true }, admin, `bookmark-${randomUUID()}`)).toMatchObject({ updated: 0 });
  expect((await domain.collection("applications").findOne({ _id: starred[0] }))?.bookmarkedBy).toBe(recruiter.id);
  // Bookmarks never bump the version, so an open status edit still saves.
  expect((await domain.collection("applications").findOne({ _id: starred[1] }))?.version).toBe(1);
  await domain.execute("application.update", { id: starred[1], status: "Under Review", expectedVersion: 1 }, recruiter, `bookmark-${randomUUID()}`);
  // "true" from a saved view filters the same way.
  expect(((await domain.execute("application.list", { search: "bookmark-", bookmarked: "true" }, admin)) as any).total).toBe(3);
  // Clearing removes every bookmark field.
  await domain.execute("application.bookmark", { applicationIds: [starred[2]], bookmarked: false }, admin, `bookmark-${randomUUID()}`);
  const cleared = await domain.collection("applications").findOne({ _id: starred[2] });
  for (const field of ["bookmarked", "bookmarkedBy", "bookmarkedByName", "bookmarkedOn"]) expect(cleared?.[field]).toBeUndefined();
  expect(((await domain.execute("application.list", { search: "bookmark-", bookmarked: true }, admin)) as any).total).toBe(2);
  expect(await domain.collection("events").findOne({ type: "application.bookmarked", bookmarked: false, bookmarkedBy: admin.id })).not.toBeNull();
});

test("bookmarks need review permission and a bounded, valid request", async () => {
  const items = await seed(1, "bookmark-rules");
  const viewer = { ...recruiter, id: "bookmark-viewer", permissions: ["applications.read"] };
  await expect(domain.execute("application.bookmark", { applicationIds: [items[0]!.id], bookmarked: true }, viewer, `bookmark-${randomUUID()}`)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("application.bookmark", { applicationIds: Array.from({ length: 101 }, (_, i) => `OL-x-${i}`), bookmarked: true }, admin, `bookmark-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("application.bookmark", { applicationIds: [items[0]!.id], bookmarked: "yes" }, admin, `bookmark-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("application.bookmark", { applicationIds: [items[0]!.id, items[0]!.id], bookmarked: true }, admin, `bookmark-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("admins manage message templates; staff who can message can read them", async () => {
  const saved = await domain.execute("template.save", { name: "Interview invite", subject: "Interview for {track}", body: "Hi {firstName}, …" }, admin, `tpl-${randomUUID()}`) as any;
  expect(saved.id).toMatch(/^TPL-/);
  await domain.execute("template.save", { id: saved.id, name: "Interview invite", subject: "Your interview", body: "Hi {firstName}!" }, admin, `tpl-${randomUUID()}`);
  const messenger = { ...recruiter, permissions: ["applications.read", "messages.applicants"] };
  const list = await domain.execute("template.list", {}, messenger) as any[];
  expect(list.find(item => item.id === saved.id)).toMatchObject({ subject: "Your interview", body: "Hi {firstName}!" });
  await expect(domain.execute("template.list", {}, { ...recruiter, permissions: ["applications.read"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("template.save", { name: "x", subject: "y", body: "z" }, messenger, `tpl-${randomUUID()}`)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await domain.execute("template.delete", { id: saved.id }, admin, `tpl-${randomUUID()}`);
  expect((await domain.execute("template.list", {}, admin) as any[]).some(item => item.id === saved.id)).toBe(false);
});

test("saved views belong to one staff member and saving a name again replaces it", async () => {
  const first = await domain.execute("view.save", { name: "Video shortlist", filters: { status: "Shortlisted", video: "with", evil: "x" } }, admin, `view-${randomUUID()}`) as any;
  expect(first.filters).toEqual({ status: "Shortlisted", video: "with" });
  await domain.execute("view.save", { name: "Video shortlist", filters: { status: "Applied" } }, admin, `view-${randomUUID()}`);
  const mine = await domain.execute("view.list", {}, admin) as any[];
  expect(mine.filter(view => view.name === "Video shortlist")).toEqual([{ id: first.id, name: "Video shortlist", filters: { status: "Applied" } }]);
  expect(await domain.execute("view.list", {}, recruiter)).toEqual([]);
  await expect(domain.execute("view.delete", { id: first.id }, recruiter, `view-${randomUUID()}`)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await domain.execute("view.delete", { id: first.id }, admin, `view-${randomUUID()}`);
  expect(await domain.execute("view.list", {}, admin)).toEqual([]);
});

test("an interview can be cancelled with a reason and scheduled again", async () => {
  const [item] = await seed(1, "interview");
  await domain.collection("applications").updateOne({ _id: item!.id }, { $set: { status: "Shortlisted" } });
  const when = new Date(Date.now() + 3 * 86_400_000); when.setUTCMilliseconds(0);
  const scheduled = await domain.execute("interview.schedule", { applicationId: item!.id, scheduledAt: when.toISOString(), meetingUrl: "https://meet.example.test/a" }, admin, `intv-${randomUUID()}`) as any;
  expect(scheduled).toMatchObject({ status: "Scheduled", sequence: 1 });
  const cancelled = await domain.execute("interview.cancel", { applicationId: item!.id, reason: "Interviewer unavailable" }, recruiter, `intv-${randomUUID()}`) as any;
  expect(cancelled).toMatchObject({ status: "Cancelled", sequence: 2, cancelReason: "Interviewer unavailable" });
  await expect(domain.execute("interview.cancel", { applicationId: item!.id }, admin, `intv-${randomUUID()}`)).rejects.toMatchObject({ code: "CONFLICT" });
  const again = await domain.execute("interview.schedule", { applicationId: item!.id, scheduledAt: when.toISOString(), meetingUrl: "https://meet.example.test/b" }, admin, `intv-${randomUUID()}`) as any;
  expect(again).toMatchObject({ status: "Scheduled", sequence: 3, id: scheduled.id });
  expect(again.cancelReason).toBeUndefined();
  const history = (await domain.collection("applications").findOne({ _id: item!.id }))?.history.map((entry: any) => entry.title);
  expect(history).toEqual(expect.arrayContaining(["Interview scheduled", "Interview cancelled", "Interview rescheduled"]));
});

test("a status path records every step but emails only the final status", async () => {
  const items = await seed(3, "path");
  const path = ["Under Review", "Shortlisted", "Selected"];
  await domain.collection("applications").updateOne({ _id: items[1]!.id }, { $set: { status: "Shortlisted" } });
  await domain.collection("applications").updateOne({ _id: items[2]!.id }, { $set: { status: "Joined" } });
  const key = `path-${randomUUID()}`;
  const results = await domain.execute("application.bulkUpdate", { items, status: "Selected", path }, admin, key) as any[];
  expect(results.map(row => row.ok)).toEqual([true, true, false]);

  const fresh = await domain.collection("applications").findOne({ _id: items[0]!.id });
  expect(fresh).toMatchObject({ status: "Selected", version: 2 });
  expect(fresh?.history.map((entry: any) => entry.title)).toEqual(path);
  const shortlisted = await domain.collection("applications").findOne({ _id: items[1]!.id });
  expect(shortlisted?.history.map((entry: any) => entry.title)).toEqual(["Selected"]);
  expect((await domain.collection("applications").findOne({ _id: items[2]!.id }))?.status).toBe("Joined");

  const audits = await domain.collection("staff_audit").find({ targetId: items[0]!.id }).toArray();
  expect(audits.map((row: any) => [row.detail.from, row.detail.to])).toEqual([["Applied", "Under Review"], ["Under Review", "Shortlisted"], ["Shortlisted", "Selected"]]);
  for (const item of items.slice(0, 2)) {
    const mail = await domain.collection("outbox").find({ "payload.applicationId": item.id }).toArray();
    expect(mail.map((row: any) => row.payload.status)).toEqual(["selected"]);
  }

  // Retrying the same request changes nothing and sends nothing more.
  expect(await domain.execute("application.bulkUpdate", { items, status: "Selected", path }, admin, key)).toEqual(results);
  expect(await domain.collection("outbox").countDocuments({ "payload.applicationId": items[0]!.id })).toBe(1);
  // Running it again later on an already-selected row is a harmless no-op.
  const later = await domain.execute("application.update", { id: items[0]!.id, path, expectedVersion: 2 }, admin, `path-${randomUUID()}`) as any;
  expect(later.status).toBe("Selected");
  expect((await domain.collection("applications").findOne({ _id: items[0]!.id }))?.version).toBe(2);
});

test("a status path is validated and final steps stay admin-only", async () => {
  const items = await seed(1, "path-rules");
  await expect(domain.execute("application.bulkUpdate", { items, status: "Selected", path: ["Under Review", "Selected"] }, recruiter, `path-${randomUUID()}`)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("application.bulkUpdate", { items, status: "Shortlisted", path: ["Under Review", "Selected"] }, admin, `path-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("application.update", { id: items[0]!.id, path: ["Joined"], expectedVersion: 1 }, admin, `path-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("application.update", { id: items[0]!.id, path: ["Shortlisted", "Shortlisted"], expectedVersion: 1 }, admin, `path-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect((await domain.collection("applications").findOne({ _id: items[0]!.id }))?.status).toBe("Applied");
});

test("admins extend the application window by hours or days and visitors see it", async () => {
  const hour = 60 * 60 * 1000;
  await domain.collection("settings").updateOne({ _id: "program" }, { $set: { applicationDeadline: new Date(Date.now() - hour).toISOString() }, $unset: { deadlineExtension: "", deadlineExtensions: "" } });
  // Closed: reopens counted from now.
  const reopened = await domain.execute("program.extendDeadline", { amount: 2, unit: "hours" }, admin, `extend-${randomUUID()}`) as any;
  expect(reopened.deadlineExtension).toMatchObject({ amount: 2, unit: "hours", reopened: true });
  expect(Math.abs(Date.parse(reopened.applicationDeadline) - (Date.now() + 2 * hour))).toBeLessThan(60_000);
  // Still open: added to the current deadline.
  const extended = await domain.execute("program.extendDeadline", { amount: 1, unit: "days" }, admin, `extend-${randomUUID()}`) as any;
  expect(Date.parse(extended.applicationDeadline) - Date.parse(reopened.applicationDeadline)).toBe(24 * hour);
  expect(extended.deadlineExtension).toMatchObject({ amount: 1, unit: "days", reopened: false, previousDeadline: reopened.applicationDeadline });
  // Visitors see the extension, without who made it.
  const visible = await domain.execute("intern.public", {}, null, "") as any;
  expect(visible.settings.applicationDeadline).toBe(extended.applicationDeadline);
  expect(visible.settings.deadlineExtension).toMatchObject({ amount: 1, unit: "days", deadline: extended.applicationDeadline });
  expect(visible.settings.deadlineExtension.extendedBy).toBeUndefined();
  // Recorded for staff.
  expect(await domain.collection("staff_audit").countDocuments({ action: "program.deadlineExtended" })).toBeGreaterThanOrEqual(2);
  expect(await domain.collection("notifications").findOne({ recipientRole: "company", title: "Applications extended by 1 day" })).not.toBeNull();
  // Only admins, and only sensible amounts.
  await expect(domain.execute("program.extendDeadline", { amount: 1, unit: "days" }, recruiter, `extend-${randomUUID()}`)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("program.extendDeadline", { amount: 0, unit: "days" }, admin, `extend-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("program.extendDeadline", { amount: 3, unit: "weeks" }, admin, `extend-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  // Program switched off with no deadline (closed by the switch): reopens from now and switches it on.
  await domain.collection("settings").updateOne({ _id: "program" }, { $set: { programEnabled: false, applicationDeadline: null } });
  const switchedOn = await domain.execute("program.extendDeadline", { amount: 3, unit: "days" }, admin, `extend-${randomUUID()}`) as any;
  expect(switchedOn.deadlineExtension).toMatchObject({ reopened: true, previousDeadline: null });
  expect(Math.abs(Date.parse(switchedOn.applicationDeadline) - (Date.now() + 72 * hour))).toBeLessThan(60_000);
  expect((await domain.collection("settings").findOne({ _id: "program" }))?.programEnabled).toBe(true);
  // Open with no end date: nothing to extend.
  await domain.collection("settings").updateOne({ _id: "program" }, { $set: { applicationDeadline: null } });
  await expect(domain.execute("program.extendDeadline", { amount: 1, unit: "days" }, admin, `extend-${randomUUID()}`)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  // A deadline set by hand is a new window, so the "extended" banner goes away.
  await domain.execute("settings.update", { patch: { applicationDeadline: new Date(Date.now() + 5 * 24 * hour).toISOString() } }, admin, `extend-${randomUUID()}`);
  expect(((await domain.execute("intern.public", {}, null, "")) as any).settings.deadlineExtension).toBeNull();
});

test("admins list every generated offer; other staff can't", async () => {
  const [item] = await seed(1, "offer-list");
  const future = new Date(Date.now() + 5 * 86_400_000).toISOString();
  await domain.collection("offers").insertOne({ _id: `OFR-${randomUUID()}`, applicationId: item!.id, status: "Sent", currentVersion: 2, expiresOn: future } as any);
  await domain.collection("offer_versions").insertMany([
    { _id: `${item!.id}:v1`, applicationId: item!.id, version: 1, status: "Sent", sentOn: "2026-11-01T00:00:00.000Z", stipend: 0 },
    { _id: `${item!.id}:v2`, applicationId: item!.id, version: 2, status: "Sent", route: "instant", sentOn: "2026-11-02T00:00:00.000Z", expiresOn: future, stipend: 5000 },
  ] as any[]);
  const listed = await domain.execute("offer.list", { search: "offer-list-0" }, admin, "") as any;
  expect(listed.items.map((row: any) => [row.version, row.type, row.status])).toEqual([[2, "instant", "Open"], [1, "formal", "Superseded"]]);
  expect(listed.items[0]).toMatchObject({ name: "Bulk 0", current: true, stipend: 5000 });
  await expect(domain.execute("offer.list", {}, recruiter, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("applications filter and count by full-time or part-time", async () => {
  const items = await seed(3, "schedule-split");
  await domain.collection("applications").updateOne({ _id: items[0]!.id }, { $set: { schedule: "full_time" } });
  await domain.collection("applications").updateMany({ _id: { $in: [items[1]!.id, items[2]!.id] } }, { $set: { schedule: "part_time" } });
  const all = await domain.execute("application.list", { search: "schedule-split-", pageSize: 1, facets: true }, admin) as any;
  expect(all.counts.schedules).toEqual({ full_time: 1, part_time: 2 });
  const partTime = await domain.execute("application.list", { search: "schedule-split-", schedule: "part_time" }, admin) as any;
  expect(partTime.items.map((row: any) => row.id).sort()).toEqual([items[1]!.id, items[2]!.id].sort());
  expect(partTime.items.every((row: any) => row.schedule === "part_time")).toBe(true);
  // Anything else is ignored rather than hiding everything.
  expect(((await domain.execute("application.list", { search: "schedule-split-", schedule: "weekends" }, admin)) as any).total).toBe(3);
});

test("withoutOffer lists selected applicants who still need an offer", async () => {
  const items = await seed(4, "needs-offer");
  await domain.collection("applications").updateMany({ _id: { $in: items.map(item => item.id) } }, { $set: { status: "Selected" } });
  await domain.collection("offers").insertMany([
    { _id: `OFR-${randomUUID()}`, applicationId: items[0]!.id, status: "Sent", expiresOn: new Date(Date.now() - 86_400_000).toISOString() },
    { _id: `OFR-${randomUUID()}`, applicationId: items[1]!.id, status: "Accepted" },
    { _id: `OFR-${randomUUID()}`, applicationId: items[2]!.id, status: "Declined" },
  ] as any[]);
  const waiting = await domain.execute("application.list", { search: "needs-offer-", status: "Selected", withoutOffer: true, pageSize: 100, facets: true }, admin) as any;
  expect(waiting.items.map((row: any) => row.id).sort()).toEqual([items[2]!.id, items[3]!.id].sort());
  expect(waiting.total).toBe(2);
  expect(waiting.counts.statuses.Selected).toBe(2);
});

test("admins create batches, route new applications and joiners, move exactly who they pick, and undo it", async () => {
  await domain.collection("settings").updateOne({ _id: "program" }, { $set: { defaultBatch: "Batch 1" }, $unset: { joiningBatch: "", batches: "" } }, { upsert: true });
  const people = [
    ["OL-batch-0", "Joined", "software-engineer", "full_time"],
    ["OL-batch-1", "Joined", "business-development", "part_time"],
    ["OL-batch-2", "Shortlisted", "software-engineer", "full_time"],
    ["OL-batch-3", "Applied", "software-engineer", "part_time"],
    ["OL-batch-4", "Rejected", "software-engineer", "full_time"],
    ["OL-batch-5", "Joined", "software-engineer", "full_time"],
  ] as const;
  await domain.collection("applications").insertMany(people.map(([_id, status, programId, schedule]) => ({ _id, name: _id, email: `${_id.toLowerCase()}@example.test`, programId, program: programId, schedule, status, appliedOn: "2026-12-01", batch: "Batch 1", version: 1, history: [] })) as any);
  await domain.collection("public_assignments").insertOne({ _id: "PA-batch-test", title: "Batch test assignment" } as any);
  // OL-batch-5 joined but never received the assignment.
  await domain.collection("applicant_assignments").insertMany(people.slice(0, 5).map(([id]) => ({ _id: `PAS-${id}`, applicationId: id, assignmentId: "PA-batch-test" })) as any);
  await domain.collection("interns").insertMany([{ _id: "INT-batch-0", applicationId: "OL-batch-0", batch: "Batch 1" }, { _id: "INT-batch-1", applicationId: "OL-batch-1", batch: "Batch 1" }, { _id: "INT-batch-5", applicationId: "OL-batch-5", batch: "Batch 1" }] as any);
  const run = (method: string, params: any, actor = admin) => domain.execute(method, params, actor, `batch-${randomUUID()}`) as Promise<any>;
  const batchOfApp = async (id: string) => (await domain.collection("applications").findOne({ _id: id }))?.batch;
  const batchOfIntern = async (id: string) => (await domain.collection("interns").findOne({ _id: id }))?.batch;

  // Only admins; names are checked; a batch must exist before anyone is routed or moved into it.
  await expect(run("program.createBatch", { name: "Batch 2" }, recruiter)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("program.createBatch", { name: "batch 1" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("program.createBatch", { name: "All" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("program.setBatchRouting", { joining: "Batch 2" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(await run("program.createBatch", { name: "Batch 2" })).toEqual({ name: "Batch 2" });
  // Created and empty, it is listed and nothing else changed.
  const empty = await run("program.batchOverview", {});
  expect(empty).toMatchObject({ current: "Batch 1", intake: "Batch 1", joining: null });
  expect(empty.batches.find((row: any) => row.name === "Batch 2")).toMatchObject({ applicants: 0, interns: 0, current: false, joining: false });

  // People who join go to Batch 2; new applications still go to Batch 1.
  expect(await run("program.setBatchRouting", { joining: "Batch 2" })).toEqual({ intake: "Batch 1", joining: "Batch 2" });
  expect((await domain.collection("settings").findOne({ _id: "program" }))).toMatchObject({ defaultBatch: "Batch 1", joiningBatch: "Batch 2" });
  await expect(run("program.setBatchRouting", { joining: "Batch 2" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  // A preview counts the whole group by status, narrowed by role and schedule, and changes nothing.
  const source = { type: "assignment", assignmentId: "PA-batch-test" };
  const all = await run("application.moveBatch", { source, to: "Batch 2", statuses: ["Joined"], dryRun: true });
  expect(all).toMatchObject({ total: 5, byStatus: { Joined: 2, Shortlisted: 1, Applied: 1, Rejected: 1 }, count: 2, chosenByStatus: { Joined: 2 }, interns: 2 });
  const narrowed = await run("application.moveBatch", { source, to: "Batch 2", statuses: ["Joined"], programIds: ["software-engineer"], schedule: "full_time", dryRun: true });
  expect(narrowed).toMatchObject({ total: 3, byStatus: { Joined: 1, Shortlisted: 1, Rejected: 1 }, count: 1 });
  expect(await batchOfApp("OL-batch-0")).toBe("Batch 1");
  await expect(run("application.moveBatch", { source, to: "Batch 2", statuses: [] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  // Only the Joined recipients move, application and intern record alike.
  const moved = await run("application.moveBatch", { source, to: "Batch 2", statuses: ["Joined"] });
  expect(moved).toMatchObject({ moved: 2, interns: 2, byStatus: { Joined: 2 }, to: "Batch 2" });
  for (const id of ["OL-batch-0", "OL-batch-1"]) expect(await batchOfApp(id)).toBe("Batch 2");
  for (const id of ["INT-batch-0", "INT-batch-1"]) expect(await batchOfIntern(id)).toBe("Batch 2");
  for (const id of ["OL-batch-2", "OL-batch-3", "OL-batch-4", "OL-batch-5"]) expect(await batchOfApp(id)).toBe("Batch 1");
  const zero = await domain.collection("applications").findOne({ _id: "OL-batch-0" });
  expect(zero?.version).toBe(2);
  expect(zero?.history.at(-1)).toMatchObject({ title: "Moved to Batch 2" });
  await expect(run("application.moveBatch", { source, to: "Batch 2", statuses: ["Joined"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  // From a batch: everyone Joined still in Batch 1 (OL-batch-5, not an assignment recipient) moves too.
  const fromBatch = await run("application.moveBatch", { source: { type: "batch", batch: "Batch 1" }, to: "Batch 2", statuses: ["Joined"] });
  expect(fromBatch).toMatchObject({ moved: 1, interns: 1 });
  expect(await batchOfIntern("INT-batch-5")).toBe("Batch 2");

  // Undo puts exactly those people back; anyone moved again since is left alone; a move is undone once.
  await run("application.moveBatch", { source: { type: "batch", batch: "Batch 2" }, to: "Batch 1", statuses: ["Joined"], programIds: ["business-development"] });
  expect(await batchOfApp("OL-batch-1")).toBe("Batch 1");
  await domain.execute("program.createBatch", { name: "Batch 3" }, admin, `batch-${randomUUID()}`);
  await run("application.moveBatch", { source: { type: "batch", batch: "Batch 1" }, to: "Batch 3", statuses: ["Joined"], programIds: ["business-development"] });
  const undone = await run("program.undoBatchMove", { moveId: moved.moveId });
  expect(undone).toEqual({ restored: 1, skipped: 1 });
  expect(await batchOfApp("OL-batch-0")).toBe("Batch 1");
  expect(await batchOfIntern("INT-batch-0")).toBe("Batch 1");
  expect(await batchOfApp("OL-batch-1")).toBe("Batch 3");
  await expect(run("program.undoBatchMove", { moveId: moved.moveId })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(run("program.undoBatchMove", { moveId: moved.moveId }, recruiter)).rejects.toMatchObject({ code: "FORBIDDEN" });

  // The overview shows routing, counts, statuses, roles and the full history, with undo offered only where it still applies.
  const overview = await run("program.batchOverview", {});
  expect(overview).toMatchObject({ intake: "Batch 1", joining: "Batch 2" });
  expect(overview.statuses).toEqual(expect.arrayContaining(["Applied", "Shortlisted", "Joined", "Rejected"]));
  expect(overview.statuses.indexOf("Applied")).toBeLessThan(overview.statuses.indexOf("Joined"));
  expect(overview.statuses.indexOf("Joined")).toBeLessThan(overview.statuses.indexOf("Rejected"));
  expect(overview.roles.length).toBeGreaterThan(0);
  expect(overview.assignments.find((row: any) => row.id === "PA-batch-test")).toMatchObject({ total: 5 });
  const actions = overview.history.map((row: any) => row.action);
  expect(actions).not.toContain("program.batchStarted");
  expect(actions).toEqual(expect.arrayContaining(["program.batchCreated", "program.batchRouting", "application.batchMoved", "application.batchMoveUndone"]));
  const movedEntry = overview.history.find((row: any) => row.detail?.moveId === moved.moveId);
  expect(movedEntry.undoable).toBe(false);
  expect(overview.history.filter((row: any) => row.action === "application.batchMoved" && row.undoable).length).toBeGreaterThanOrEqual(1);
  await expect(run("program.batchOverview", {}, recruiter)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await domain.collection("settings").updateOne({ _id: "program" }, { $unset: { joiningBatch: "" } });
});
