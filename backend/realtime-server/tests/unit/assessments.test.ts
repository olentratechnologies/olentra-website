import { expect, test } from "bun:test";
import { runReminders } from "../../src/modules/reminders/reminders";
import { createOutbox } from "../../src/modules/outbox/outbox";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";
import { validateDeliverables } from "../../src/modules/assessments/assessments";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const intern = (applicationId: string): Principal => ({ id: `U-${applicationId}`, role: "intern", name: applicationId, email: `${applicationId}@x.test`, applicationId, sessionVersion: 1 } as any);
let seq = 0;
const key = () => `assessment-${String(++seq).padStart(6, "0")}`;
const links = { videoUrl: "https://www.loom.com/share/abc", liveUrl: "https://my-3d-site.vercel.app", repoUrl: "https://github.com/ana/3d-site" };

/**
 * formal: accepted a formal offer (still Selected). joined: instant join, active intern.
 * dropped: intern dropped. gone: withdrew. open: offer not answered.
 */
function setup() {
  const store = createMemoryDb();
  const app = (id: string, status: string) => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status, schedule: "full_time", program: "Software Engineer Intern", version: 1 });
  store.seed("test_applications", [app("formal", "Selected"), app("joined", "Joined"), app("dropped", "Joined"), app("gone", "Withdrawn"), app("open", "Selected")]);
  store.seed("test_offers", ["formal", "joined", "dropped", "gone"].map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted", startOn: "2026-12-14" })).concat([{ _id: "O-open", applicationId: "open", status: "Sent", startOn: "2026-12-14" } as any]));
  store.seed("test_interns", [{ _id: "I-joined", applicationId: "joined", status: "Active" }, { _id: "I-dropped", applicationId: "dropped", status: "Dropped" }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  const row = (id: string) => store.collection("test_assessments").rows.find(item => item.applicationId === id)!;
  return { store, domain, sent, row };
}

test("eligible: accepted offers that are still on track, formal and joined", async () => {
  const { domain } = setup();
  const result = await domain.execute("assessment.eligible", {}, admin, "");
  expect(result.items.map((item: any) => item.applicationId)).toEqual(["formal", "joined"]);
  expect(result.pending).toBe(2);
});

test("sending gives each intern a 24-hour deadline and the email, once", async () => {
  const { domain, sent, row } = setup();
  const before = Date.now();
  const result = await domain.execute("assessment.sendMany", { applicationIds: ["formal", "joined", "open"] }, admin, key());
  expect(result).toMatchObject({ sent: 2, skipped: [{ applicationId: "open" }] });
  const due = Date.parse(row("formal").dueAt) - before;
  expect(due).toBeGreaterThan(23.9 * 3600_000);
  expect(due).toBeLessThan(24.1 * 3600_000);
  expect(row("formal").brief).toContain("Bun with Elysia");
  expect(row("formal").brief).toContain("Electric vehicle brand launch");
  expect((await domain.execute("assessment.sendMany", { applicationIds: ["formal"] }, admin, key())).sent).toBe(0);
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.map(notice => [notice.to, notice.status]).sort()).toEqual([["formal@x.test", "assessment-assigned"], ["joined@x.test", "assessment-assigned"]]);
  expect(sent[0].assessment.dueAt).toBeTruthy();
  expect((await domain.execute("assessment.eligible", {}, admin, "")).pending).toBe(0);
});

test("interns see only their own assignment, opening it is recorded, and they hand in three links", async () => {
  const { domain, row, sent } = setup();
  await domain.execute("assessment.sendMany", { applicationIds: ["formal"] }, admin, key());
  expect((await domain.execute("assessment.mine", {}, intern("joined"), "")).assessment).toBeNull();
  const mine = await domain.execute("assessment.mine", {}, intern("formal"), "");
  expect(mine.assessment).toMatchObject({ title: "Day-1 Assignment: Build a Professional 3D Website", status: "Opened" });
  expect(row("formal").openedAt).toBeTruthy();
  await expect(domain.execute("assessment.submit", { ...links, repoUrl: "https://gitlab.com/ana/site" }, intern("formal"), key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const submitted = await domain.execute("assessment.submit", links, intern("formal"), key());
  expect(submitted.assessment).toMatchObject({ status: "Submitted", submission: { late: false, version: 1 } });
  // They can update it until it's reviewed.
  expect((await domain.execute("assessment.submit", { ...links, notes: "Fixed the form" }, intern("formal"), key())).assessment.submission.version).toBe(2);
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  const received = sent.filter(notice => notice.status === "assessment-received");
  expect(received).toHaveLength(2);
  expect(received[0].assessment).toMatchObject({ repoUrl: "https://github.com/ana/3d-site" });
  // The assigned email is dropped because they handed in before it went out.
  expect(sent.filter(notice => notice.status === "assessment-assigned")).toEqual([]);
  // Someone without an assignment can't hand one in.
  await expect(domain.execute("assessment.submit", links, intern("joined"), key())).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("late hand-ins are accepted and marked late; extending gives real time", async () => {
  const { domain, row } = setup();
  await domain.execute("assessment.sendMany", { applicationIds: ["formal", "joined"] }, admin, key());
  row("formal").dueAt = new Date(Date.now() - 3600_000).toISOString();
  const list = await domain.execute("assessment.list", {}, admin, "");
  expect(list.items.find((item: any) => item.applicationId === "formal").status).toBe("Missed");
  expect((await domain.execute("assessment.submit", links, intern("formal"), key())).assessment.status).toBe("Submitted late");
  row("joined").dueAt = new Date(Date.now() - 3600_000).toISOString();
  const extended = await domain.execute("assessment.extend", { id: row("joined")._id, hours: 24 }, admin, key());
  expect(Date.parse(extended.dueAt) - Date.now()).toBeGreaterThan(23.9 * 3600_000);
  await expect(domain.execute("assessment.extend", { id: row("joined")._id, hours: 5 }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("admins score six criteria and decide; a reviewed hand-in is locked until reopened", async () => {
  const { domain, row, store } = setup();
  await domain.execute("assessment.sendMany", { applicationIds: ["formal", "joined"] }, admin, key());
  await domain.execute("assessment.submit", links, intern("formal"), key());
  const scores = { frontend: 5, backend: 4, email: 4, deployment: 5, code: 3, communication: 4 };
  await expect(domain.execute("assessment.review", { id: row("formal")._id, scores: { ...scores, code: 6 }, decision: "Qualified" }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const reviewed = await domain.execute("assessment.review", { id: row("formal")._id, scores, decision: "Qualified", notes: "Strong 3D work" }, admin, key());
  expect(reviewed).toMatchObject({ status: "Reviewed", review: { total: 25, max: 30, decision: "Qualified" } });
  await expect(domain.execute("assessment.submit", links, intern("formal"), key())).rejects.toMatchObject({ code: "CONFLICT" });
  // Nothing handed in: only "Not qualified".
  await expect(domain.execute("assessment.review", { id: row("joined")._id, scores, decision: "Qualified" }, admin, key())).rejects.toMatchObject({ code: "CONFLICT" });
  await domain.execute("assessment.reopen", { id: row("formal")._id }, admin, key());
  expect(row("formal").review).toBeUndefined();
  const list = await domain.execute("assessment.list", {}, admin, "");
  expect(list.counts).toMatchObject({ Submitted: 1 });
  expect(store.collection("test_staff_audit").rows.map(item => item.action)).toEqual(expect.arrayContaining(["assessment.sent", "assessment.reviewed", "assessment.reopened"]));
});

test("a reminder goes out once, a few hours before the deadline, only if nothing is handed in", async () => {
  const { domain, row, store, sent } = setup();
  await domain.execute("assessment.sendMany", { applicationIds: ["formal", "joined"] }, admin, key());
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  row("formal").dueAt = row("joined").dueAt = new Date(Date.now() + 3 * 3600_000).toISOString();
  await domain.execute("assessment.submit", links, intern("joined"), key());
  const outbox = createOutbox(store.collection("test_outbox") as any);
  const remind = () => runReminders({ collection: (name: string) => name === "tasks" ? { find: () => [] } as any : store.collection(`test_${name}`) as any, outbox, transact: async (_k: any, _a: any, _i: any, fn: any) => fn({}) });
  expect((await remind()).assessments).toBe(1);
  expect((await remind()).assessments).toBe(0);
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.filter(notice => notice.status === "assessment-reminder").map(notice => notice.to)).toEqual(["formal@x.test"]);
});

test("only admins manage assignments", async () => {
  const { domain } = setup();
  const recruiter: Principal = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read"] };
  for (const method of ["assessment.eligible", "assessment.list", "assessment.brief.get"]) await expect(domain.execute(method, {}, recruiter, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("assessment.sendMany", { applicationIds: ["formal"] }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("assessment.list", {}, intern("formal"), "")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("the brief can be edited and reset; new sends use the saved version", async () => {
  const { domain, row } = setup();
  await domain.execute("assessment.brief.save", { title: "Custom task", brief: "## Build\\nSomething great" }, admin, key());
  expect(await domain.execute("assessment.brief.get", {}, admin, "")).toMatchObject({ title: "Custom task", customized: true });
  await domain.execute("assessment.sendMany", { applicationIds: ["formal"] }, admin, key());
  expect(row("formal").title).toBe("Custom task");
  await domain.execute("assessment.brief.save", { reset: true }, admin, key());
  expect(await domain.execute("assessment.brief.get", {}, admin, "")).toMatchObject({ title: "Day-1 Assignment: Build a Professional 3D Website", customized: false });
});

test("link checks", () => {
  expect(validateDeliverables({ ...links, repoUrl: "https://github.com/ana/3d-site.git" }).repoUrl).toBe("https://github.com/ana/3d-site.git");
  expect(() => validateDeliverables({ ...links, videoUrl: "" })).toThrow(/video link/);
  expect(() => validateDeliverables({ ...links, liveUrl: "http://site.example" })).toThrow(/https/);
  expect(() => validateDeliverables({ ...links, repoUrl: "https://github.com/ana" })).toThrow(/repository/);
  expect(() => validateDeliverables({ ...links, liveUrl: "https://github.com/ana/3d-site" })).toThrow(/deployed site/);
});

test("the assignment emails carry the deadline, one button, and the handed-in links", () => {
  const mailer = createInternshipMailer("");
  const assigned = mailer.renderAutomated("assessment-assigned", { name: "Alex Kumar", portalUrl: "https://olentra.test/intern/portal/assignment", assessment: { title: "Day-1 Assignment: Build a Professional 3D Website", dueAt: "2026-12-01T12:30:00.000Z" } });
  expect(assigned.subject).toBe("Your Olentra Day-1 assignment is ready");
  expect(assigned.text).toContain("Open my assignment: https://olentra.test/intern/portal/assignment");
  expect(assigned.text.match(/olentra\.test/g)).toHaveLength(1);
  expect(assigned.text).toContain("Due: Tuesday, 01 December 2026, 6:00 PM IST");
  const received = mailer.renderAutomated("assessment-received", { name: "Alex Kumar", portalUrl: "https://olentra.test/x", assessment: { title: "T", dueAt: "", ...links } });
  expect(received.text).toContain("GitHub repository: https://github.com/ana/3d-site");
  expect(received.text).not.toContain("olentra.test/x");
});

test("admins can remind everyone who hasn't handed in, filtered by opened or not, once an hour", async () => {
  const { domain, row, sent, store } = setup();
  await domain.execute("assessment.sendMany", { applicationIds: ["formal", "joined"] }, admin, key());
  await domain.execute("assessment.mine", {}, intern("joined"), "");
  const list = await domain.execute("assessment.remindable", {}, admin, "");
  expect(Object.fromEntries(list.items.map((item: any) => [item.applicationId, item.status]))).toEqual({ formal: "Not opened", joined: "Opened" });
  expect(list.pending).toBe(2);
  const result = await domain.execute("assessment.remind", { applicationIds: ["formal", "joined"] }, admin, key());
  expect(result).toMatchObject({ reminded: 2, skipped: [] });
  // Within the hour: blocked with a reason.
  expect((await domain.execute("assessment.remind", { applicationIds: ["formal"] }, admin, key()))).toMatchObject({ reminded: 0, skipped: [{ applicationId: "formal", reason: "Reminded in the last hour." }] });
  // Handed in, or past the deadline: can't be reminded.
  await domain.execute("assessment.submit", links, intern("joined"), key());
  row("formal").lastManualReminderAt = new Date(Date.now() - 2 * 3600_000).toISOString();
  row("formal").dueAt = new Date(Date.now() - 60_000).toISOString();
  const after = await domain.execute("assessment.remindable", {}, admin, "");
  expect(after.items.map((item: any) => [item.applicationId, item.blocked])).toEqual([["formal", "The deadline has passed. Give more time first."]]);
  row("formal").dueAt = new Date(Date.now() + 5 * 3600_000).toISOString();
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.filter(notice => notice.status === "assessment-reminder").map(notice => notice.to)).toEqual(["formal@x.test"]);
  expect(store.collection("test_staff_audit").rows.filter(item => item.action === "assessment.reminded")).toHaveLength(2);
  const recruiter: Principal = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read"] };
  await expect(domain.execute("assessment.remind", { applicationIds: ["formal"] }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("give more time to many at once: from the later of the deadline and now, emailed, reminder re-armed", async () => {
  const { domain, row, sent, store } = setup();
  await domain.execute("assessment.sendMany", { applicationIds: ["formal", "joined"] }, admin, key());
  const formalDue = Date.parse(row("formal").dueAt);
  row("formal").reminderSentAt = new Date().toISOString();
  row("joined").dueAt = new Date(Date.now() - 3600_000).toISOString();
  const listing = await domain.execute("assessment.extendable", {}, admin, "");
  expect(listing.items.map((item: any) => [item.applicationId, item.status])).toEqual([["formal", "Not opened"], ["joined", "Missed"]]);
  expect(listing.hours).toEqual([12, 24, 48]);

  const result = await domain.execute("assessment.extendMany", { applicationIds: ["formal", "joined", "open"], hours: 24 }, admin, key());
  expect(result).toMatchObject({ extended: 2, skipped: [{ applicationId: "open" }], notified: true });
  expect(Date.parse(row("formal").dueAt) - formalDue).toBe(24 * 3600_000);
  expect(Date.parse(row("joined").dueAt) - Date.now()).toBeGreaterThan(23.9 * 3600_000);
  expect(row("formal").reminderSentAt).toBeUndefined();
  expect(row("joined").previousDueAt).toBeTruthy();
  expect((await domain.execute("assessment.list", {}, admin, "")).items.find((item: any) => item.applicationId === "joined").status).toBe("Not opened");
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  const notices = sent.filter(notice => notice.status === "assessment-extended");
  expect(notices.map(notice => notice.to).sort()).toEqual(["formal@x.test", "joined@x.test"]);
  expect(notices[0].assessment.previousDueAt).toBeTruthy();
  expect(store.collection("test_staff_audit").rows.filter(item => item.action === "assessment.extended" && item.detail.bulk)).toHaveLength(2);

  // Handed in since: still extended (they can update until it's reviewed). Without "Email them": no email.
  await domain.execute("assessment.submit", links, intern("joined"), key());
  expect(await domain.execute("assessment.extendMany", { applicationIds: ["formal", "joined"], hours: 12, notify: false }, admin, key())).toMatchObject({ extended: 2, handedIn: 1, skipped: [], notified: false });
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.filter(notice => notice.status === "assessment-extended")).toHaveLength(2);
  expect(store.collection("test_notifications").rows.filter(item => item.recipientRole === "intern" && item.href === "/intern/portal/assignment")).toHaveLength(4);
  // Reviewed: skipped.
  const scores = { frontend: 4, backend: 4, email: 4, deployment: 4, code: 4, communication: 4 };
  await domain.execute("assessment.review", { id: row("joined")._id, decision: "Qualified", scores }, admin, key());
  expect(await domain.execute("assessment.extendMany", { applicationIds: ["joined"], hours: 24 }, admin, key())).toMatchObject({ extended: 0, skipped: [{ applicationId: "joined", reason: "Already reviewed, or no assignment." }] });
  await expect(domain.execute("assessment.extendMany", { applicationIds: ["formal"], hours: 5 }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("assessment.extendMany", { applicationIds: [], hours: 24 }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const recruiter: Principal = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read"] };
  await expect(domain.execute("assessment.extendMany", { applicationIds: ["formal"], hours: 24 }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("only the latest extension email goes out; a single extension emails only when asked", async () => {
  const { domain, row, sent } = setup();
  await domain.execute("assessment.sendMany", { applicationIds: ["formal"] }, admin, key());
  await domain.execute("assessment.extend", { id: row("formal")._id, hours: 12 }, admin, key());
  await domain.execute("assessment.extend", { id: row("formal")._id, hours: 24, notify: true }, admin, key());
  await domain.execute("assessment.extendMany", { applicationIds: ["formal"], hours: 12 }, admin, key());
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  const notices = sent.filter(notice => notice.status === "assessment-extended");
  expect(notices).toHaveLength(1);
  expect(notices[0].assessment.dueAt).toBe(row("formal").dueAt);
  const mail = createInternshipMailer("").renderAutomated("assessment-extended", { name: "Alex Kumar", portalUrl: "https://olentra.test/intern/portal/assignment", assessment: { title: "Day-1 Assignment", dueAt: "2026-12-02T12:30:00.000Z", previousDueAt: "2026-12-01T12:30:00.000Z" } });
  expect(mail.subject).toBe("More time for your Day-1 assignment");
  expect(mail.text).toContain("Previous deadline: Tuesday, 01 December 2026, 6:00 PM IST");
  expect(mail.text).toContain("New deadline: Wednesday, 02 December 2026, 6:00 PM IST");
  expect(mail.text).toContain("Open my assignment: https://olentra.test/intern/portal/assignment");
});

test("a late hand-in inside the extended deadline is no longer late; the intern can update and sees the extension", async () => {
  const { domain, row, sent } = setup();
  await domain.execute("assessment.sendMany", { applicationIds: ["formal"] }, admin, key());
  row("formal").dueAt = new Date(Date.now() - 3600_000).toISOString();
  expect((await domain.execute("assessment.submit", links, intern("formal"), key())).assessment.status).toBe("Submitted late");
  expect((await domain.execute("assessment.extendable", {}, admin, "")).items.map((item: any) => [item.applicationId, item.status, Boolean(item.submittedAt)])).toEqual([["formal", "Submitted late", true]]);
  await domain.execute("assessment.extendMany", { applicationIds: ["formal"], hours: 24 }, admin, key());
  expect(row("formal").submission.late).toBe(false);
  const peek = (await domain.execute("assessment.mine", { peek: true }, intern("formal"), "")).assessment;
  expect(peek).toMatchObject({ submitted: true, status: "Submitted" });
  expect(peek.extendedAt).toBeTruthy();
  expect(peek.previousDueAt).toBeTruthy();
  // Updating before the new deadline is on time.
  const updated = await domain.execute("assessment.submit", { ...links, notes: "Improved the 3D scene" }, intern("formal"), key());
  expect(updated.assessment.submission).toMatchObject({ late: false, version: 2 });
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  const extended = sent.find(notice => notice.status === "assessment-extended");
  expect(extended.assessment.submitted).toBe(true);
  const mail = createInternshipMailer("").renderAutomated("assessment-extended", { name: "Alex", portalUrl: "https://olentra.test/intern/portal/assignment", assessment: extended.assessment });
  expect(mail.text).toContain("You’ve already handed in. You can update your hand-in in the portal until the new deadline.");
});
