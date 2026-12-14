import { describe, expect, test } from "bun:test";
import { createInternshipDomain, DomainError, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";
import { digest } from "../../src/shared/ids";
import { runReminders } from "../../src/modules/reminders/reminders";
import { createOutbox } from "../../src/modules/outbox/outbox";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";
import { createPublicAssignments, SEEDED_ASSIGNMENT_ID } from "../../src/modules/public-assignments/public-assignments";
import { applicantPhase, canHandIn, hoursLabel, normalizePublicAssignmentSetup, publicAssignmentStatus, reminderSchedule, reminderStageDue, secondChanceDue } from "../../src/modules/public-assignments/public-assignment-config.mjs";
import { createPublicAssignmentRoutes, PUBLIC_ASSIGNMENT_PATHS } from "../../src/interfaces/http/public-assignments.routes";
import { DEFAULT_ASSIGNMENT_BRIEF } from "../../src/modules/public-assignments/assignment-defaults";
import { LAUNCHPAD_SEED_ID } from "../../src/modules/programs/launchpad-roles.mjs";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const staff = (id: string, permissions: string[]): Principal => ({ id, role: "company", staffRole: `ROLE-${id}`, permissions, name: id, email: `${id}@example.test`, applicationId: null, sessionVersion: 1 } as any);
const reviewer = staff("reviewer", ["applications.read", "applications.review"]);
const reader = staff("reader", ["applications.read"]);
const qualifier = staff("qualifier", ["applications.read", "assignments.qualify"]);
const HOUR = 3600_000;
let seq = 0;
const key = () => `public-assignment-${String(++seq).padStart(6, "0")}`;
const links = { repoUrl: "https://github.com/ana/3d-site", liveUrl: "https://ana-3d.vercel.app" };

function setup({ seed = true, assignment = {} as Record<string, unknown> } = {}) {
  const store = createMemoryDb({ test_applications: ["email"] });
  const role = (id: string, name: string, order: number) => ({ _id: id, name, status: "published", enabled: true, fee: 0, stipend: 0, order, version: 1, publishedRevision: 1 });
  store.seed("test_programs", [role("software-engineer", "Software Engineer Intern", 0), role("business-development", "Business Development Intern", 1)]);
  store.seed("test_settings", [{ _id: "program", programEnabled: true, compensationMode: "both", applicationAlerts: false }, { _id: LAUNCHPAD_SEED_ID }]);
  store.seed("test_files", Array.from({ length: 8 }, (_, n) => ({ _id: `resume-${n}`, kind: "resume", status: "ready", accessTokenHash: digest(`token-${n}`) })));
  store.seed("test_accounts", [admin, reviewer, reader, qualifier].map(p => ({ _id: p.id, role: "company", staffRole: p.staffRole, sessionVersion: 1, email: p.email, name: p.name })));
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", intakeOpen: async () => true, github: null, quidlo: null, slack: null });
  const emails: any[] = [];
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { emails.push(notice); }, sendApplicationConfirmation: async () => {} });
  const collection = (name: string) => store.db.collection(`test_${name}`) as any;
  const module = createPublicAssignments({ collection, transact: async (_k, _a, _i, fn) => fn({} as any), enqueue: async () => {} });
  const ready = (async () => {
    if (!seed) return;
    await module.seed();
    if (Object.keys(assignment).length) {
      const row = store.collection("test_public_assignments").rows.find((item: any) => item._id === SEEDED_ASSIGNMENT_ID)!;
      Object.assign(row, assignment);
    }
  })();
  const apply = async (programId = "software-engineer", n = seq++ % 8, email = `ana${seq}@example.test`) => {
    await ready;
    return domain.execute("application.submit", { name: "Ana Applicant", email, programId, schedule: "part_time", linkedin: "https://www.linkedin.com/in/ana", resumeAttachmentId: `resume-${n}`, resumeAccessToken: `token-${n}` }, null, key());
  };
  const copies = () => store.collection("test_applicant_assignments").rows as any[];
  const deliver = async () => { for (let i = 0; i < 4; i++) await domain.processOutbox(); };
  const tokenFor = (status = "public-assignment-sent") => emails.filter(email => email.status === status).at(-1)?.assignmentToken as string;
  const view = (token: string) => domain.execute("publicAssignment.view", { token }, null, "");
  const submit = (token: string, values: Record<string, unknown> = links) => domain.execute("publicAssignment.submit", { token, ...values }, null, key());
  return { store, domain, emails, apply, copies, deliver, tokenFor, view, submit, ready };
}
const rejects = async (promise: Promise<unknown>, code: string, message?: string | RegExp) => {
  const error = await promise.then(() => null, caught => caught);
  expect(error).toBeInstanceOf(DomainError);
  expect(error.code).toBe(code);
  if (message) expect(error.message).toMatch(message);
};

test("the Software Engineer assignment is seeded once from the current brief, sending automatically", async () => {
  const { store, ready } = setup();
  await ready;
  const rows = store.collection("test_public_assignments").rows as any[];
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ _id: SEEDED_ASSIGNMENT_ID, programIds: ["software-engineer"], autoSend: true, acceptLate: true, allowChanges: true, timer: { mode: "sent", hours: 24 }, reminder: { enabled: true, hoursBefore: 4 } });
  expect(rows[0].brief).toBe(DEFAULT_ASSIGNMENT_BRIEF.trim());
  expect(rows[0].deliverables.map((item: any) => [item.id, item.type, item.required])).toEqual([["repoUrl", "github", true], ["liveUrl", "website", true], ["videoUrl", "video", false]]);
  // Deleting it sticks: the seed doesn't run again.
  rows.splice(0, 1);
  const again = createPublicAssignments({ collection: (name: string) => store.db.collection(`test_${name}`) as any, transact: async (_k, _a, _i, fn) => fn({} as any), enqueue: async () => {} });
  await again.seed();
  expect(store.collection("test_public_assignments").rows).toHaveLength(0);
});

test("applying to Software Engineer sends the assignment with a personal link; other roles don't get it", async () => {
  const { apply, copies, deliver, emails, tokenFor, view, store } = setup();
  const before = Date.now();
  const { applicationId } = await apply();
  await apply("business-development");
  expect(copies()).toHaveLength(1);
  const copy = copies()[0];
  expect(copy).toMatchObject({ applicationId, assignmentId: SEEDED_ASSIGNMENT_ID, programId: "software-engineer", sentBy: "auto", tokenHashes: [] });
  expect(Date.parse(copy.dueAt) - before).toBeGreaterThan(23.9 * HOUR);
  expect(Date.parse(copy.dueAt) - before).toBeLessThan(24.1 * HOUR);
  // A copy: editing the assignment later doesn't change what was sent.
  (store.collection("test_public_assignments").rows[0] as any).brief = "Changed later";
  expect(copies()[0].brief).toContain("Bun with Elysia");
  // An applicant's own action: kept out of the staff email progress.
  expect((store.collection("test_outbox").rows as any[]).find(row => row.payload.status === "public-assignment-sent").payload.quiet).toBe("1");
  await deliver();
  const sent = emails.find(email => email.status === "public-assignment-sent");
  expect(sent).toMatchObject({ to: expect.stringContaining("@example.test"), programName: "Software Engineer Intern", assessment: { title: expect.stringContaining("3D Website"), hours: 24, mode: "sent" } });
  const token = tokenFor();
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // Only the hash is stored.
  expect(copies()[0].tokenHashes).toEqual([digest(token)]);
  expect(JSON.stringify(store.collection("test_outbox").rows)).not.toContain(token);
  const page = await view(token);
  expect(page).toMatchObject({ phase: "open", firstName: "Ana", program: "Software Engineer Intern", canHandIn: true, submission: null, timer: { mode: "sent", hours: 24 } });
  expect(page.brief).toContain("Bun with Elysia");
  expect(page.deliverables.map((item: any) => item.id)).toEqual(["repoUrl", "liveUrl", "videoUrl"]);
  expect(page.sampleVideo).toBeNull();
  expect(copies()[0].openedAt).toBeTruthy();
  await rejects(view("x".repeat(43)), "NOT_FOUND");
  await rejects(view("not a token"), "NOT_FOUND");
});

test("every emailed link keeps working, and a resend makes a new one", async () => {
  const { apply, copies, deliver, domain, tokenFor, view } = setup();
  await apply();
  await deliver();
  const first = tokenFor();
  await domain.execute("publicAssignment.resend", { id: copies()[0]._id }, admin, key());
  await deliver();
  const second = tokenFor();
  expect(second).not.toBe(first);
  expect((await view(first)).phase).toBe("open");
  expect((await view(second)).phase).toBe("open");
});

test("handing in checks the links, confirms by email, and allows changes until the deadline", async () => {
  const { apply, copies, deliver, emails, tokenFor, submit, store } = setup();
  const { applicationId } = await apply();
  await deliver();
  const token = tokenFor();
  await rejects(submit(token, { repoUrl: "https://gitlab.com/ana/site", liveUrl: links.liveUrl }), "INVALID_REQUEST", /GitHub link/);
  await rejects(submit(token, { repoUrl: links.repoUrl, liveUrl: "https://github.com/ana/site" }), "INVALID_REQUEST", /deployed site/);
  await rejects(submit(token, { repoUrl: links.repoUrl }), "INVALID_REQUEST");
  await rejects(submit(token, { repoUrl: links.repoUrl, liveUrl: "http://ana.example" }), "INVALID_REQUEST", /https/);
  const result = await submit(token);
  expect(result).toMatchObject({ phase: "open", canHandIn: true, submission: { values: { repoUrl: links.repoUrl, liveUrl: `${links.liveUrl}/`, videoUrl: "" }, late: false, version: 1 } });
  expect(copies()[0].submission).toMatchObject({ repoUrl: links.repoUrl, late: false, version: 1 });
  expect(store.collection("test_notifications").rows.at(-1)).toMatchObject({ recipientRole: "company", applicationId, title: "Assignment handed in" });
  // A quick change: only the latest hand-in is confirmed.
  await submit(token, { ...links, videoUrl: "https://www.loom.com/share/abc" });
  expect(copies()[0].submission.version).toBe(2);
  await deliver();
  const received = emails.filter(email => email.status === "public-assignment-received");
  expect(received).toHaveLength(1);
  expect(received[0].assessment.items.map((item: any) => item.label)).toEqual(["GitHub repository", "Live deployment", "Video walkthrough"]);
});

test("after the deadline: late hand-ins are marked late, on-time ones can't change, or it's closed", async () => {
  const { apply, copies, deliver, emails, submit, view } = setup();
  const late = await apply(), onTime = await apply();
  await deliver();
  // Each applicant's own link, from the email sent to them.
  const linkOf = (applicationId: string) => emails.find(email => email.applicationId === applicationId && email.status === "public-assignment-sent").assignmentToken as string;
  await submit(linkOf(onTime.applicationId));
  for (const row of copies()) row.dueAt = new Date(Date.now() - HOUR).toISOString();
  expect((await view(linkOf(late.applicationId))).phase).toBe("late");
  const handedIn = await submit(linkOf(late.applicationId));
  expect(handedIn.submission.late).toBe(true);
  expect(copies().find(row => row.applicationId === late.applicationId).submission.late).toBe(true);
  // A late hand-in can still be changed; an on-time one stays as it was.
  await submit(linkOf(late.applicationId), { ...links, liveUrl: "https://ana-v2.vercel.app" });
  await rejects(submit(linkOf(onTime.applicationId)), "CONFLICT", /on time/);
  // Late hand-ins switched off: closed after the deadline.
  for (const row of copies()) row.acceptLate = false;
  expect((await view(linkOf(late.applicationId))).phase).toBe("ended");
  await rejects(submit(linkOf(late.applicationId)), "CLOSED", /deadline/);
});

test("a withdrawn or rejected application closes its link", async () => {
  const { apply, deliver, tokenFor, view, submit, store } = setup();
  const { applicationId } = await apply();
  await deliver();
  const token = tokenFor();
  (store.collection("test_applications").rows as any[]).find(row => row._id === applicationId).status = "Rejected";
  const page = await view(token);
  expect(page).toEqual({ phase: "closed", title: expect.any(String), program: "Software Engineer Intern", firstName: "Ana", now: expect.any(String) });
  await rejects(submit(token), "CLOSED");
});

test("“Start” mode hides the brief until they start, then the clock runs", async () => {
  const { apply, deliver, tokenFor, view, submit, domain, copies } = setup({ assignment: { timer: { mode: "start", hours: 48, startWithinDays: 3 } } });
  await apply();
  expect(copies()[0].dueAt).toBeNull();
  expect(Date.parse(copies()[0].startBy) - Date.now()).toBeGreaterThan(71 * HOUR);
  await deliver();
  const token = tokenFor();
  const before = await view(token);
  expect(before).toMatchObject({ phase: "not-started", canStart: true, canHandIn: false, brief: "", checklist: [] });
  await rejects(submit(token), "CONFLICT", /Start/);
  const started = await domain.execute("publicAssignment.start", { token }, null, "");
  expect(started.phase).toBe("open");
  expect(started.brief).toContain("Bun with Elysia");
  expect(Date.parse(started.dueAt) - Date.now()).toBeGreaterThan(47.9 * HOUR);
  // Starting again (another tab) changes nothing.
  expect((await domain.execute("publicAssignment.start", { token }, null, "")).dueAt).toBe(started.dueAt);
  expect((await submit(token)).submission.version).toBe(1);
  // Never started in time.
  copies()[0].dueAt = null; delete copies()[0].startedAt; delete copies()[0].submission;
  copies()[0].startBy = new Date(Date.now() - HOUR).toISOString();
  expect((await view(token)).phase).toBe("start-expired");
  await rejects(domain.execute("publicAssignment.start", { token }, null, ""), "CLOSED");
});

test("only staff with the right access see, review and configure assignments", async () => {
  const { apply, domain, copies, ready } = setup();
  await ready;
  await apply();
  const id = copies()[0]._id;
  await rejects(domain.execute("publicAssignment.submissions", {}, null, ""), "FORBIDDEN");
  await rejects(domain.execute("publicAssignment.list", {}, null, ""), "FORBIDDEN");
  // Reviewers see and score hand-ins, but can't change the setup or send.
  expect((await domain.execute("publicAssignment.submissions", {}, reviewer, "")).total).toBe(1);
  expect((await domain.execute("publicAssignment.forApplication", { applicationId: copies()[0].applicationId }, reader, "")).items).toHaveLength(1);
  await rejects(domain.execute("publicAssignment.review", { id, decision: "Not qualified", scores: {} }, reader, key()), "FORBIDDEN");
  await rejects(domain.execute("publicAssignment.save", { id: SEEDED_ASSIGNMENT_ID }, reviewer, key()), "FORBIDDEN");
  await rejects(domain.execute("publicAssignment.send", { assignmentId: SEEDED_ASSIGNMENT_ID, applicationIds: ["x"] }, reviewer, key()), "FORBIDDEN");
  await rejects(domain.execute("publicAssignment.list", {}, reviewer, ""), "FORBIDDEN");
});

test("admins edit the assignment: validated, versioned, one automatic assignment per role", async () => {
  const { domain, ready, store } = setup();
  await ready;
  const { assignment } = await domain.execute("publicAssignment.get", { id: SEEDED_ASSIGNMENT_ID }, admin, "");
  await rejects(domain.execute("publicAssignment.save", { ...assignment, expectedVersion: 1, timer: { mode: "sent", hours: 0 } }, admin, key()), "INVALID_REQUEST", /time limit/);
  await rejects(domain.execute("publicAssignment.save", { ...assignment, expectedVersion: 1, deliverables: [{ label: "Repo", type: "github", required: false }] }, admin, key()), "INVALID_REQUEST", /required/);
  const saved = await domain.execute("publicAssignment.save", { ...assignment, expectedVersion: 1, title: "Build a 3D site", timer: { mode: "sent", hours: 48 } }, admin, key());
  expect(saved).toMatchObject({ title: "Build a 3D site", version: 2, timer: { hours: 48 } });
  await rejects(domain.execute("publicAssignment.save", { ...assignment, expectedVersion: 1 }, admin, key()), "CONFLICT", /Someone else/);
  // A second automatic assignment for the same role is refused.
  await rejects(domain.execute("publicAssignment.save", { ...assignment, id: undefined, title: "Another", autoSend: true }, admin, key()), "CONFLICT", /already goes automatically/);
  const other = await domain.execute("publicAssignment.save", { ...assignment, id: undefined, title: "Sales case", programIds: ["business-development"], autoSend: true }, admin, key());
  expect(other.id).toMatch(/^PA-/);
  const actions = (store.collection("test_staff_audit").rows as any[]).map(row => row.action);
  expect(actions).toEqual(["publicAssignment.saved", "publicAssignment.created"]);
  // Archiving stops automatic sending.
  const archived = await domain.execute("publicAssignment.archive", { id: other.id, archived: true }, admin, key());
  expect(archived).toMatchObject({ archived: true, autoSend: false });
  const listed = await domain.execute("publicAssignment.list", {}, admin, "");
  expect(listed.items.map((item: any) => item.title)).toEqual(["Build a 3D site", "Sales case"]);
  expect(listed.roles.map((role: any) => role.id)).toEqual(["software-engineer", "business-development"]);
});

test("sending to earlier applicants, reminding, extending and reviewing", async () => {
  const { domain, store, copies, deliver, emails, ready } = setup({ seed: true });
  await ready;
  // Applied before the assignment went automatically.
  (store.collection("test_public_assignments").rows[0] as any).autoSend = false;
  const earlier = (await (async () => { const ids: string[] = []; for (let i = 0; i < 3; i++) ids.push((await setupApply(domain, i)).applicationId); return ids; })());
  (store.collection("test_applications").rows as any[]).find(row => row._id === earlier[2]).status = "Withdrawn";
  expect(copies()).toHaveLength(0);
  const eligible = await domain.execute("publicAssignment.eligible", { assignmentId: SEEDED_ASSIGNMENT_ID }, admin, "");
  expect(eligible.items.map((item: any) => item.applicationId).sort()).toEqual(earlier.slice(0, 2).sort());
  const sent = await domain.execute("publicAssignment.send", { assignmentId: SEEDED_ASSIGNMENT_ID, applicationIds: earlier }, admin, key());
  expect(sent).toMatchObject({ sent: 2, skipped: [{ applicationId: earlier[2] }] });
  expect(copies().every(row => row.sentBy === "admin")).toBe(true);
  // Staff sends show in the email progress (no `quiet`).
  expect((store.collection("test_outbox").rows as any[]).filter(row => row.payload.status === "public-assignment-sent").every(row => !row.payload.quiet)).toBe(true);
  await deliver();
  const [first, second] = copies();
  // Remind: not the ones who handed in.
  first.submission = { repoUrl: links.repoUrl, liveUrl: links.liveUrl, submittedAt: new Date().toISOString(), late: false, version: 1 };
  const reminded = await domain.execute("publicAssignment.remind", { ids: [first._id, second._id] }, admin, key());
  expect(reminded).toMatchObject({ reminded: 1, ids: [second._id], skipped: [{ id: first._id, reason: "Already handed in." }] });
  expect((await domain.execute("publicAssignment.remind", { ids: [second._id] }, admin, key())).skipped[0].reason).toMatch(/last hour/);
  // Extend: from a missed deadline, a late hand-in that now falls inside it is on time.
  second.dueAt = new Date(Date.now() - 2 * HOUR).toISOString();
  second.submission = { repoUrl: links.repoUrl, liveUrl: links.liveUrl, submittedAt: new Date(Date.now() - HOUR).toISOString(), late: true, version: 1 };
  const extended = await domain.execute("publicAssignment.extend", { id: second._id, hours: 24, notify: true }, admin, key());
  expect(Date.parse(extended.dueAt) - Date.now()).toBeGreaterThan(23.9 * HOUR);
  expect(copies().find(row => row._id === second._id).submission.late).toBe(false);
  await rejects(domain.execute("publicAssignment.extend", { id: second._id, hours: 5 }, admin, key()), "INVALID_REQUEST");
  await deliver();
  expect(emails.some(email => email.status === "public-assignment-extended" && email.assignmentToken)).toBe(true);
  // Review on the criteria the copy was sent with.
  await rejects(domain.execute("publicAssignment.review", { id: first._id, decision: "Qualified", scores: {} }, reviewer, key()), "INVALID_REQUEST", /Score/);
  const scores = Object.fromEntries(first.criteria.map((criterion: any) => [criterion.id, 4]));
  const reviewed = await domain.execute("publicAssignment.review", { id: first._id, decision: "Qualified", scores, notes: "Strong" }, reviewer, key());
  expect(reviewed).toMatchObject({ status: "Reviewed", review: { decision: "Qualified", total: first.criteria.length * 4, max: first.criteria.length * 5, reviewerName: "reviewer" } });
  await rejects(domain.execute("publicAssignment.extend", { id: first._id, hours: 12 }, admin, key()), "CONFLICT", /Reopen/);
  await domain.execute("publicAssignment.reopen", { id: first._id }, reviewer, key());
  expect(copies().find(row => row._id === first._id).review).toBeUndefined();
  const list = await domain.execute("publicAssignment.submissions", { assignmentId: SEEDED_ASSIGNMENT_ID }, admin, "");
  expect(list.counts).toMatchObject({ Submitted: 2 });
  const review = (decision: string) => domain.execute("publicAssignment.review", { id: first._id, decision, scores }, qualifier, key());
  for (const decision of ["Not qualified", "On hold"]) await rejects(review(decision), "FORBIDDEN");
  expect(await review("Qualified")).toMatchObject({ review: { decision: "Qualified" } });
  await rejects(review("Qualified"), "FORBIDDEN");
  await rejects(domain.execute("publicAssignment.reopen", { id: first._id }, qualifier, key()), "FORBIDDEN");
  await rejects(domain.execute("application.update", { status: "Shortlisted" }, qualifier, key()), "FORBIDDEN");
});
async function setupApply(domain: any, n: number) {
  return domain.execute("application.submit", { name: `Earlier ${n}`, email: `earlier${n}@example.test`, programId: "software-engineer", schedule: "part_time", linkedin: "https://www.linkedin.com/in/e", resumeAttachmentId: `resume-${n}`, resumeAccessToken: `token-${n}` }, null, key());
}

test("the hourly reminder goes once, the chosen hours before the deadline, if nothing is handed in", async () => {
  const { apply, copies, store } = setup();
  await apply(); await apply();
  const now = new Date();
  copies()[0].dueAt = new Date(now.getTime() + 3 * HOUR).toISOString();
  copies()[1].dueAt = new Date(now.getTime() + 10 * HOUR).toISOString();
  // Task reminders stream their cursor, which the in-memory store doesn't; there are none here anyway.
  const collection = (name: string) => name === "tasks" ? { find: () => [] } : store.db.collection(`test_${name}`) as any;
  const outbox = createOutbox(collection("outbox"));
  const transact = async (_k: string, _a: any, _i: any, fn: any) => fn({});
  expect((await runReminders({ collection, outbox, transact, now } as any)).publicAssignments).toBe(1);
  expect((await runReminders({ collection, outbox, transact, now } as any)).publicAssignments).toBe(0);
  expect((store.collection("test_outbox").rows as any[]).filter(row => row.payload.status === "public-assignment-reminder").map(row => row.payload.assignmentInstanceId)).toEqual([copies()[0]._id]);
});

describe("reminder ladder", () => {
  const T0 = Date.parse("2030-01-01T00:00:00.000Z");
  const at = (h: number) => new Date(T0 + h * HOUR).toISOString();
  const sentRow = (extra: Record<string, unknown> = {}) => ({ sentAt: at(0), dueAt: at(24), timer: { mode: "sent", hours: 24 }, reminder: { enabled: true, hoursBefore: 4 }, acceptLate: true, ...extra });
  const due = (row: any, h: number) => reminderStageDue(row, T0 + h * HOUR);

  test("a 24-hour assignment: not opened, halfway, hours before, last hour", () => {
    expect(reminderSchedule(sentRow()).map(s => [s.stage, (s.at - T0) / HOUR])).toEqual([["notOpened", 6], ["halfway", 12], ["final", 20], ["lastHour", 23]]);
    expect(due(sentRow(), 5)).toBeNull();
    expect(due(sentRow(), 6)).toMatchObject({ stage: "notOpened", status: "public-assignment-not-opened", skipped: [] });
    expect(due(sentRow({ openedAt: at(1) }), 6)).toBeNull();
    expect(due(sentRow({ openedAt: at(1) }), 12)).toMatchObject({ stage: "halfway", status: "public-assignment-halfway" });
    expect(due(sentRow({ openedAt: at(1), remindersSent: { halfway: at(24) }, lastAutoReminderAt: at(12) }), 20)).toMatchObject({ stage: "final", status: "public-assignment-reminder" });
    expect(due(sentRow({ openedAt: at(1), remindersSent: { halfway: at(24) }, reminderSentAt: at(20), lastAutoReminderAt: at(20) }), 23)).toMatchObject({ stage: "lastHour", status: "public-assignment-last-hour" });
  });

  test("overdue reminders send only the latest, earlier ones before a sent one are passed over, and 2 hours apart", () => {
    expect(due(sentRow(), 13)).toMatchObject({ stage: "halfway", skipped: ["notOpened"] });
    // On a short time limit the hours-before reminder comes first, so there's no halfway one after it.
    const short = sentRow({ dueAt: at(6), timer: { mode: "sent", hours: 6 }, openedAt: at(0) });
    expect(reminderSchedule(short).map(s => s.stage)).toEqual(["final"]);
    expect(reminderSchedule(sentRow({ dueAt: at(8), timer: { mode: "sent", hours: 8 }, openedAt: at(0) })).map(s => s.stage)).toEqual(["final", "lastHour"]);
    // A reminder before one already sent is passed over.
    expect(due(sentRow({ reminderSentAt: at(20), lastAutoReminderAt: at(20) }), 22.5)).toBeNull();
    // Within 2 hours of the last one (manual reminders count), nothing goes.
    expect(due(sentRow({ openedAt: at(1), lastManualReminderAt: at(11) }), 12)).toBeNull();
    expect(due(sentRow({ openedAt: at(1), lastManualReminderAt: at(11) }), 13)).toMatchObject({ stage: "halfway" });
  });

  test("nothing once handed in, reviewed or past the deadline; only the hours-before one with extra reminders off", () => {
    expect(due(sentRow({ submission: { submittedAt: at(3) } }), 12)).toBeNull();
    expect(due(sentRow({ review: { decision: "Qualified" } }), 12)).toBeNull();
    expect(due(sentRow(), 25)).toBeNull();
    expect(reminderSchedule(sentRow({ reminder: { enabled: true, hoursBefore: 4, ladder: false } })).map(s => s.stage)).toEqual(["final"]);
    expect(reminderSchedule(sentRow({ reminder: { enabled: false, hoursBefore: 4, ladder: false } }))).toEqual([]);
  });

  test("an extension brings back the last-hour reminder, not the halfway one", () => {
    const row = sentRow({ openedAt: at(1), dueAt: at(48), remindersSent: { halfway: at(24), lastHour: at(24) }, lastAutoReminderAt: at(23) });
    expect(due(row, 30)).toBeNull();
    expect(due(row, 44)).toMatchObject({ stage: "final" });
    expect(due({ ...row, reminderSentAt: at(44), lastAutoReminderAt: at(44) }, 47)).toMatchObject({ stage: "lastHour" });
  });

  test("Start mode: reminded halfway through the days to start and a day before, until they start", () => {
    const row = { sentAt: at(0), dueAt: null, startBy: at(72), timer: { mode: "start", hours: 24, startWithinDays: 3 }, reminder: { enabled: true, hoursBefore: 4 } };
    expect(reminderSchedule(row).map(s => [s.stage, (s.at - T0) / HOUR])).toEqual([["startNudge", 36], ["startLastDay", 48]]);
    expect(due(row, 36)).toMatchObject({ stage: "startNudge", status: "public-assignment-start-nudge" });
    expect(due({ ...row, remindersSent: { startNudge: at(72) }, lastAutoReminderAt: at(36) }, 48)).toMatchObject({ stage: "startLastDay", status: "public-assignment-start-nudge" });
    // Once started, the running-timer reminders take over (it was opened when started).
    expect(reminderSchedule({ ...row, openedAt: at(40), startedAt: at(40), dueAt: at(64) }).map(s => s.stage)).toEqual(["halfway", "final", "lastHour"]);
    expect(reminderSchedule({ ...row, startBy: at(24), timer: { mode: "start", hours: 24, startWithinDays: 1 } }).map(s => s.stage)).toEqual(["startNudge"]);
  });
});

test("the hourly run sends each reminder once, keeps the deadline it belongs to, and drops it once they open the link", async () => {
  const { apply, copies, store } = setup();
  await apply();
  const now = new Date();
  // Sent 7 hours ago with a 24-hour limit, never opened: the "not opened" reminder is due.
  copies()[0].sentAt = new Date(now.getTime() - 7 * HOUR).toISOString();
  copies()[0].dueAt = new Date(now.getTime() + 17 * HOUR).toISOString();
  const collection = (name: string) => name === "tasks" ? { find: () => [] } : store.db.collection(`test_${name}`) as any;
  const outbox = createOutbox(collection("outbox"));
  const transact = async (_k: string, _a: any, _i: any, fn: any) => fn({});
  expect((await runReminders({ collection, outbox, transact, now } as any)).publicAssignments).toBe(1);
  expect((await runReminders({ collection, outbox, transact, now: new Date(now.getTime() + 3 * HOUR) } as any)).publicAssignments).toBe(0);
  const queued = (store.collection("test_outbox").rows as any[]).filter(row => String(row.payload.status).startsWith("public-assignment-") && row.payload.status !== "public-assignment-sent");
  expect(queued.map(row => [row.payload.status, row.payload.stage])).toEqual([["public-assignment-not-opened", "notOpened"]]);
  expect(copies()[0].remindersSent).toEqual({ notOpened: copies()[0].dueAt });
  // Halfway, 5 hours later.
  expect((await runReminders({ collection, outbox, transact, now: new Date(now.getTime() + 5 * HOUR) } as any)).publicAssignments).toBe(1);
  expect(copies()[0].remindersSent.halfway).toBe(copies()[0].dueAt);
});

describe("second chance", () => {
  const T0 = Date.parse("2030-01-01T00:00:00.000Z");
  const at = (h: number) => new Date(T0 + h * HOUR).toISOString();
  const row = (extra: Record<string, unknown> = {}) => ({ sentAt: at(0), dueAt: at(24), timer: { mode: "sent", hours: 24 }, acceptLate: true, ...extra });

  test("once, after a missed deadline, for the chosen hours from now", () => {
    expect(secondChanceDue(row(), "Applied", T0 + 23 * HOUR)).toBeNull();
    expect(secondChanceDue(row(), "Applied", T0 + 25 * HOUR)).toEqual({ field: "dueAt", before: at(24), next: at(49), hours: 24 });
    expect(secondChanceDue(row({ acceptLate: false, secondChance: { enabled: true, hours: 12 } }), "Applied", T0 + 25 * HOUR)).toMatchObject({ next: at(37) });
    expect(secondChanceDue(row({ secondChanceAt: at(25) }), "Applied", T0 + 26 * HOUR)).toBeNull();
  });

  test("not when handed in, reviewed, closed, switched off, or missed long ago", () => {
    expect(secondChanceDue(row({ submission: { submittedAt: at(25), late: true } }), "Applied", T0 + 26 * HOUR)).toBeNull();
    expect(secondChanceDue(row({ review: { decision: "Not qualified" } }), "Applied", T0 + 26 * HOUR)).toBeNull();
    expect(secondChanceDue(row(), "Rejected", T0 + 26 * HOUR)).toBeNull();
    expect(secondChanceDue(row({ secondChance: { enabled: false, hours: 24 } }), "Applied", T0 + 26 * HOUR)).toBeNull();
    expect(secondChanceDue(row(), "Applied", T0 + 73 * HOUR)).toBeNull();
  });

  test("Start mode: more time to start; reminders then count from the second chance", () => {
    const start = { sentAt: at(0), dueAt: null, startBy: at(72), timer: { mode: "start", hours: 24, startWithinDays: 3 } };
    expect(secondChanceDue(start, "Applied", T0 + 73 * HOUR)).toEqual({ field: "startBy", before: at(72), next: at(97), hours: 24 });
    expect(reminderSchedule({ ...start, startBy: at(97), secondChanceAt: at(73), remindersSent: { startNudge: at(72) } }).map(s => [s.stage, (s.at - T0) / HOUR])).toEqual([["startNudge", 85]]);
    expect(reminderSchedule(row({ dueAt: at(49), secondChanceAt: at(25), openedAt: at(1) })).map(s => [s.stage, (s.at - T0) / HOUR])).toEqual([["halfway", 37], ["final", 45], ["lastHour", 48]]);
  });
});

test("the hourly run gives a missed assignment its second chance once, and emails them", async () => {
  const { apply, copies, store } = setup();
  await apply();
  const now = new Date();
  copies()[0].sentAt = new Date(now.getTime() - 25 * HOUR).toISOString();
  copies()[0].dueAt = new Date(now.getTime() - HOUR).toISOString();
  copies()[0].reminderSentAt = new Date(now.getTime() - 5 * HOUR).toISOString();
  const missed = copies()[0].dueAt;
  const collection = (name: string) => name === "tasks" ? { find: () => [] } : store.db.collection(`test_${name}`) as any;
  const outbox = createOutbox(collection("outbox"));
  const transact = async (_k: string, _a: any, _i: any, fn: any) => fn({});
  expect((await runReminders({ collection, outbox, transact, now } as any)).secondChances).toBe(1);
  expect(copies()[0]).toMatchObject({ previousDueAt: missed, dueAt: new Date(now.getTime() + 24 * HOUR).toISOString(), secondChanceAt: now.toISOString() });
  expect(copies()[0].reminderSentAt).toBeUndefined();
  expect((await runReminders({ collection, outbox, transact, now: new Date(now.getTime() + 30 * HOUR) } as any)).secondChances).toBe(0);
  const emails = (store.collection("test_outbox").rows as any[]).filter(row => row.payload.status === "public-assignment-second-chance");
  expect(emails.map(row => row.payload.dueAt)).toEqual([copies()[0].dueAt]);
});

test("test applications get test copies, kept apart from real ones", async () => {
  const { domain, copies, ready } = setup();
  await ready;
  await domain.execute("application.submitTest", { name: "Tess Test", email: "tess@example.test", programId: "software-engineer", schedule: "part_time", linkedin: "https://www.linkedin.com/in/t", resumeAttachmentId: "resume-7", resumeAccessToken: "token-7" }, admin, key());
  expect(copies()[0].test).toBe(true);
  expect((await domain.execute("publicAssignment.submissions", {}, admin, "")).total).toBe(0);
  expect((await domain.execute("publicAssignment.submissions", { testMode: true }, admin, "")).total).toBe(1);
});

test("erasing an applicant removes their assignment", async () => {
  const { apply, copies, domain } = setup();
  const { applicationId } = await apply("software-engineer", 3, "erase-me@example.test");
  expect(copies()).toHaveLength(1);
  await domain.execute("applicant.erase", { applicationId, confirmEmail: "erase-me@example.test" }, admin, key());
  expect(copies()).toHaveLength(0);
});

test("a sample video set on the assignment is copied to applicants and shown once started", async () => {
  const { apply, copies, deliver, tokenFor, view } = setup({ assignment: { sampleVideo: { url: "/videos/intern/sample.mp4", caption: "Sample only" } } });
  await apply();
  expect(copies()[0].sampleVideo).toEqual({ url: "/videos/intern/sample.mp4", caption: "Sample only" });
  await deliver();
  expect((await view(tokenFor())).sampleVideo).toEqual({ url: "/videos/intern/sample.mp4", caption: "Sample only" });
});

test("a staff preview shows the page as applicants see it, without handing in", async () => {
  const { domain, ready } = setup();
  await ready;
  const { token } = await domain.execute("publicAssignment.previewToken", { id: SEEDED_ASSIGNMENT_ID }, admin, "");
  const page = await domain.execute("publicAssignment.view", { preview: token }, null, "");
  expect(page).toMatchObject({ phase: "preview", canHandIn: false, program: "Software Engineer Intern" });
  expect(page.brief).toContain("Bun with Elysia");
  await rejects(domain.execute("publicAssignment.view", { preview: "y".repeat(43) }, null, ""), "NOT_FOUND", /expired/);
});

test("the assignment emails carry the link button, the timing and the hand-in", () => {
  const mailer = createInternshipMailer("");
  const base = { to: "ana@example.test", name: "Ana Applicant", programName: "Software Engineer Intern", portalUrl: "https://site.test/careers/intern/assignment?token=abc", assessment: { title: "Build a 3D site", dueAt: "2030-01-16T18:29:00.000Z", handIn: "your GitHub repository and your live deployment", hours: 24, mode: "sent", allowChanges: true } };
  const sent = mailer.renderAutomated("public-assignment-sent", base);
  expect(sent.subject).toBe("Your Olentra assignment: Build a 3D site");
  expect(sent.html).toContain("https://site.test/careers/intern/assignment?token=abc");
  expect(sent.html).toContain("Open the assignment");
  expect(sent.text).toContain("You have 24 hours, until");
  expect(sent.text).toContain("hand in your GitHub repository and your live deployment");
  const startMode = mailer.renderAutomated("public-assignment-sent", { ...base, assessment: { ...base.assessment, mode: "start", hours: 48 } });
  expect(startMode.text).toContain("Once you press Start, you have 48 hours");
  const received = mailer.renderAutomated("public-assignment-received", { ...base, assessment: { ...base.assessment, submitted: true, items: [{ label: "GitHub repository", value: links.repoUrl }] } });
  expect(received.text).toContain(`GitHub repository: ${links.repoUrl}`);
  expect(received.html).not.toContain("Open the assignment");
});

test("setup rules, statuses and phases", () => {
  expect(() => normalizePublicAssignmentSetup({ title: "", brief: "x" })).toThrow("title");
  expect(() => normalizePublicAssignmentSetup({ title: "T", brief: "B", autoSend: true, programIds: [] })).toThrow("at least one role");
  expect(() => normalizePublicAssignmentSetup({ title: "T", brief: "B", timer: { mode: "sent", hours: 4 }, reminder: { enabled: true, hoursBefore: 4 } })).toThrow("reminder");
  expect(normalizePublicAssignmentSetup({ title: " T ", brief: "B", programIds: ["software-engineer", "software-engineer", "Bad Id"] })).toMatchObject({ title: "T", programIds: ["software-engineer"], timer: { mode: "sent", hours: 24 }, acceptLate: true });
  const now = Date.now();
  expect(publicAssignmentStatus({ dueAt: new Date(now + HOUR).toISOString() }, now)).toBe("Not opened");
  expect(publicAssignmentStatus({ dueAt: new Date(now - HOUR).toISOString() }, now)).toBe("Missed");
  expect(publicAssignmentStatus({ dueAt: null, startBy: new Date(now - HOUR).toISOString() }, now)).toBe("Missed");
  expect(publicAssignmentStatus({ submission: { submittedAt: "x", late: true } }, now)).toBe("Submitted late");
  expect(applicantPhase({ dueAt: new Date(now + HOUR).toISOString() }, "Applied", now)).toBe("open");
  expect(applicantPhase({ dueAt: new Date(now + HOUR).toISOString() }, "Withdrawn", now)).toBe("closed");
  expect(canHandIn({ allowChanges: false, submission: { submittedAt: "x" } }, "open")).toBe(false);
  // An optional sample video: a file on the website, or an https link.
  expect(normalizePublicAssignmentSetup({ title: "T", brief: "B" }).sampleVideo).toBeNull();
  expect(normalizePublicAssignmentSetup({ title: "T", brief: "B", sampleVideo: { url: "/videos/intern/sample.mp4", caption: " A  sample " } }).sampleVideo).toEqual({ url: "/videos/intern/sample.mp4", caption: "A sample" });
  expect(normalizePublicAssignmentSetup({ title: "T", brief: "B", sampleVideo: { url: "https://youtu.be/abcdefg" } }).sampleVideo).toEqual({ url: "https://youtu.be/abcdefg", caption: "" });
  expect(() => normalizePublicAssignmentSetup({ title: "T", brief: "B", sampleVideo: { url: "/videos/../secret.mp4" } })).toThrow("/videos/");
  expect(() => normalizePublicAssignmentSetup({ title: "T", brief: "B", sampleVideo: { url: "http://x.test/v.mp4" } })).toThrow("https");
  expect(() => normalizePublicAssignmentSetup({ title: "T", brief: "B", sampleVideo: { url: "javascript:alert(1)" } })).toThrow();
  expect(hoursLabel(24)).toBe("24 hours");
  expect(hoursLabel(72)).toBe("3 days");
  expect(hoursLabel(60)).toBe("2 days and 12 hours");
});

test("the public routes: JSON only, an idempotency key to hand in, and rate limits per address", async () => {
  const calls: any[] = [], limits: any[] = [];
  const routes = createPublicAssignmentRoutes({
    execute: async (method, params, actor, key) => { calls.push({ method, params, actor, key }); return { phase: "open" }; },
    limiter: { consume: async (...args: any[]) => { limits.push(args); } },
    sendJson: (body, _origin, status = 200) => Response.json(body, { status }),
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => new Request(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
  const token = "t".repeat(43);
  expect((await routes.view(post(PUBLIC_ASSIGNMENT_PATHS.view, { token }), null, "203.0.113.9")).status).toBe(200);
  await routes.view(post(PUBLIC_ASSIGNMENT_PATHS.view, { preview: token }), null, "203.0.113.9");
  await routes.start(post(PUBLIC_ASSIGNMENT_PATHS.start, { token }), null, "203.0.113.9");
  const missingKey = await routes.submit(post(PUBLIC_ASSIGNMENT_PATHS.submit, { token }), null, "203.0.113.9").catch(error => error);
  expect(missingKey.code).toBe("INVALID_REQUEST");
  await routes.submit(post(PUBLIC_ASSIGNMENT_PATHS.submit, { token, repoUrl: links.repoUrl }, { "idempotency-key": "submit-key-0000000001" }), null, "203.0.113.9");
  expect(calls.map(call => [call.method, call.actor, call.key ?? null])).toEqual([["publicAssignment.view", null, null], ["publicAssignment.view", null, null], ["publicAssignment.start", null, null], ["publicAssignment.submit", null, "submit-key-0000000001"]]);
  expect(calls[1].params).toEqual({ preview: token });
  expect(limits).toEqual([["assignmentView", "203.0.113.9"], ["assignmentView", "203.0.113.9"], ["assignmentView", "203.0.113.9"], ["assignmentSubmit", "203.0.113.9", token]]);
  const textBody = new Request(`http://localhost${PUBLIC_ASSIGNMENT_PATHS.view}`, { method: "POST", body: "{}", headers: { "content-type": "text/plain" } });
  expect((await routes.view(textBody, null, null).catch(error => error)).code).toBe("INVALID_REQUEST");
});

test("failed-only retries skip manual decisions and jobs that have already been queued", async () => {
  const { apply, domain, copies, ready, store } = setup();
  await ready;
  await apply();
  await apply();
  const ids = copies().map(row => row._id);
  const reasons = ["The AI review failed: provider unavailable", "Insufficient evidence"];
  store.seed("test_assignment_ai_reviews", ids.map((_id, i) => ({ _id, status: "manual", outcome: { reason: reasons[i] } })));
  for (const _id of ids) await domain.collection("applicant_assignments").updateOne({ _id }, { $set: {
    submission: { submittedAt: new Date().toISOString(), version: 1 }, aiReviewStatus: "manual",
  } });
  const list = await domain.execute("publicAssignment.submissions", {}, reviewer, "");
  expect(list.items.map((row: any) => row.aiReviewStatus).sort()).toEqual(["failed", "manual"]);
  const retry = (actor: typeof reviewer) => domain.execute("publicAssignment.aiRerun", { ids, failedOnly: true }, actor, key());
  await rejects(retry(qualifier), "FORBIDDEN");
  expect(await retry(reviewer)).toEqual({ queued: 1, skipped: 1 });
  expect(await retry(reviewer)).toEqual({ queued: 0, skipped: 2 });
});

test("submission rows keep résumé scores separate and match by application ID", async () => {
  const { apply, domain, copies, ready } = setup();
  await ready;
  await apply();
  await apply();
  const [first, second] = copies();
  await domain.collection("applications").updateOne({ _id: first.applicationId }, { $set: { aiScore: 7.1, aiReviewStatus: "done" } });
  await domain.collection("applicant_assignments").updateOne({ _id: first._id }, { $set: { aiScore: 8.4, aiReviewStatus: "done" } });
  await domain.collection("applications").updateOne({ _id: second.applicationId }, { $set: { aiReviewStatus: "pending" } });
  const list = await domain.execute("publicAssignment.submissions", {}, reader, "");
  expect(list.items.find((row: any) => row.id === first._id)).toMatchObject({ resumeAiScore: 7.1, aiScore: 8.4 });
  expect(list.items.find((row: any) => row.id === second._id)).toMatchObject({ resumeAiScore: null, resumeAiReviewStatus: "pending" });
});

test("staff get lightweight profile fields and only fetch the original brief on demand", async () => {
  const { apply, domain, copies, ready } = setup();
  await ready;
  await apply();
  const copy = copies()[0];
  const profile = { college: "City College", skills: ["TypeScript"], github: "https://github.com/example", linkedin: "https://linkedin.com/in/example", videoUrl: "https://example.org/video" };
  await domain.collection("applications").updateOne({ _id: copy.applicationId }, { $set: {
    ...profile, notes: [{ text: "Internal note" }], aiRecommendation: "Recommended",
  } });
  for (const actor of [admin, qualifier]) {
    const list = await domain.execute("publicAssignment.submissions", {}, actor, "");
    expect(list.items[0]).toMatchObject({ ...profile, hasResume: true, resumeRecommendation: "Recommended" });
    for (const field of ["brief", "notes", "resumeAttachmentId"]) expect(list.items[0][field]).toBeUndefined();
    const detail = await domain.execute("publicAssignment.forApplication", { applicationId: copy.applicationId }, actor, "");
    expect(detail.items[0]).toMatchObject({ id: copy._id, brief: copy.brief, checklist: copy.checklist });
  }
  await rejects(domain.execute("application.resume", { id: copy.applicationId }, reader, ""), "FORBIDDEN");
});

test("bulk qualify marks only unreviewed hand-ins, skips the rest with reasons, and is audited", async () => {
  const { apply, domain, copies, ready, store } = setup();
  await ready;
  for (let i = 0; i < 4; i++) await apply();
  const [handedIn, reviewed, notHandedIn, testCopy] = copies();
  const handIn = { repoUrl: links.repoUrl, liveUrl: links.liveUrl, submittedAt: new Date().toISOString(), late: false, version: 1 };
  for (const row of [handedIn, reviewed, testCopy]) row.submission = { ...handIn };
  reviewed.review = { decision: "On hold", scores: {}, total: 0, max: 0, reviewerId: "admin", reviewedAt: new Date().toISOString() };
  (store.collection("test_applications").rows as any[]).find(row => row._id === testCopy.applicationId).test = true;

  const result = await domain.execute("publicAssignment.qualifyMany", { ids: [handedIn._id, reviewed._id, notHandedIn._id, testCopy._id, "missing"], minResume: 9 }, qualifier, key());
  expect(result.qualified).toEqual([handedIn._id]);
  expect(Object.fromEntries(result.skipped.map((item: any) => [item.id, item.reason]))).toEqual({
    [reviewed._id]: "Already reviewed.",
    [notHandedIn._id]: "Nothing handed in yet.",
    [testCopy._id]: "Test accounts are changed in Test mode.",
    missing: "This submission no longer exists.",
  });
  expect(copies().find(row => row._id === handedIn._id).review).toMatchObject({ decision: "Qualified", bulk: true, minResume: 9, reviewerName: "qualifier", notes: "Qualified in bulk (résumé AI score ≥ 9)." });
  // The manual review is untouched.
  expect(copies().find(row => row._id === reviewed._id).review.decision).toBe("On hold");
  const audit = (store.collection("test_staff_audit").rows as any[]).filter(row => row.action === "publicAssignment.reviewed");
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({ targetId: handedIn.applicationId, detail: { decision: "Qualified", bulk: true, minResume: 9 } });
  // Submission rows carry the application's version for bulk status changes.
  const list = await domain.execute("publicAssignment.submissions", {}, admin, "");
  expect(typeof list.items.find((row: any) => row.id === handedIn._id).applicationVersion).toBe("number");
});

test("bulk qualify needs a role that may qualify, and a sensible request", async () => {
  const { domain, ready } = setup();
  await ready;
  await rejects(domain.execute("publicAssignment.qualifyMany", { ids: ["x"] }, reader, key()), "FORBIDDEN");
  await rejects(domain.execute("publicAssignment.qualifyMany", { ids: [] }, admin, key()), "INVALID_REQUEST");
  await rejects(domain.execute("publicAssignment.qualifyMany", { ids: ["x"], minResume: 11 }, admin, key()), "INVALID_REQUEST");
  expect(await domain.execute("publicAssignment.qualifyMany", { ids: ["x"] }, reviewer, key())).toMatchObject({ qualified: [], skipped: [{ id: "x" }] });
});
