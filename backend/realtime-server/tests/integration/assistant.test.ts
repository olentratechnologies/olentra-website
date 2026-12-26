/**
 * The portal assistant against the real portal code and a real MongoDB (docs/portal-assistant.md).
 * The model is a scripted stand-in, so every action runs deterministically and at no cost: each
 * test proposes a change, approves it as the person, and checks the exact effect in the database.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "./domain";
import type { ModelAdapter, ModelRequest, ModelResult } from "../../src/modules/assistant/model-adapter";
import { normalizeSettings } from "../../src/modules/assistant/assistant.service";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for isolated internship integration tests.");
// These tests write people, offers and messages: never anywhere but a database on this machine.
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri)) throw new Error("The assistant integration tests only run against a local MongoDB.");
const prefix = `test_intern_assistant_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;

// ---- The stand-in model: plays back what each test scripts, and records what it was sent. ----
type Step = (request: ModelRequest) => ModelResult;
const script: Step[] = [];
const sent: ModelRequest[] = [];
const usage = { inputTokens: 500, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };
const reply = (over: Partial<ModelResult>): ModelResult => ({ text: "", toolCalls: [], stop: "end", usage, model: "claude-haiku-5-5", provider: "stand-in", region: "test", ...over });
const model: ModelAdapter = {
  provider: "stand-in",
  async respond(request) {
    sent.push({ ...request, signal: undefined, onText: undefined });
    const step = script.shift();
    if (!step) throw new Error("The stand-in model has no scripted answer left.");
    const result = step(request);
    if (result.text) request.onText?.(result.text);
    return result;
  },
};
const proposeOnce = (name: string, input: Record<string, unknown>) => {
  script.push(() => reply({ toolCalls: [{ id: `call-${randomUUID()}`, name, input }], stop: "tool_use" }), () => reply({ text: "Please check the card below." }));
};

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const admin = { id: "assistant-admin", role: "company", staffRole: "admin", name: "Admin", email: "assistant-admin@example.test", applicationId: null, sessionVersion: 1 } as any;
const people: Record<string, Principal & { applicationId: string }> = {};

async function person(key: string, status: string, extra: Record<string, unknown> = {}) {
  const applicationId = `OL-${key}-${randomUUID().slice(0, 8)}`, email = `${key}-${randomUUID().slice(0, 6)}@example.test`;
  await domain.collection("applications").insertOne({
    _id: applicationId, name: `${key[0]!.toUpperCase()}${key.slice(1)} Person`, email, phone: "+91 98765 43210", college: "Secret College of Testing",
    programId: "software-engineer", program: "Software Engineer Intern", status, appliedOn: "2026-11-20", batch: "Batch 1", schedule: "full_time", skills: ["React"], history: [], version: 1, ...extra,
  } as any);
  const account = { id: `ACC-${key}-${randomUUID().slice(0, 8)}`, email, name: `${key[0]!.toUpperCase()}${key.slice(1)} Person`, role: "intern", applicationId, sessionVersion: 1 } as Principal & { applicationId: string };
  await domain.collection("accounts").insertOne({ _id: account.id, email, name: account.name, role: "intern", applicationId, sessionVersion: 1 } as any);
  people[key] = account;
  return account;
}

beforeAll(async () => {
  process.env.PROJECT_REQUEST_SECRET_KEY = randomBytes(32).toString("hex");
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix, assistantModel: model, github: null });
  // Programs first: project-request categories are seeded from them when the domain starts.
  await domain.collection("programs").insertOne({ _id: "software-engineer", name: "Software Engineer Intern", status: "published", terms: { durationSpec: { quantity: 1, unit: "months" } } } as any);
  await domain.initialize();
  await domain.collection("accounts").insertOne({ _id: admin.id, role: "company", staffRole: "admin", name: admin.name, email: admin.email, sessionVersion: 1 } as any);
  await domain.collection("settings").insertOne({ _id: "assistant", ...normalizeSettings({ mode: "on" }) } as any);

  // Candidates.
  await person("applicant", "Applied");
  const offerTerms = (applicationId: string, id: string, extra: Record<string, unknown> = {}) => ({
    _id: id, applicationId, status: "Sent", currentVersion: 1, latestVersion: 1, version: 1, revision: 1, startOn: plusDays(10), endOn: plusDays(40), durationLabel: "1 month",
    stipend: 5000, stipendPeriod: "month", workMode: "remote", schedule: "Full-time", expiresOn: new Date(Date.now() + 5 * 86_400_000).toISOString(), sentOn: new Date().toISOString(), ...extra,
  });
  for (const key of ["accepter", "decliner"]) {
    const who = await person(key, "Selected");
    await domain.collection("offers").insertOne(offerTerms(who.applicationId, `OFFER-${key}`) as any);
  }
  const changer = await person("changer", "Selected");
  await domain.collection("offers").insertOne(offerTerms(changer.applicationId, "OFFER-changer", {
    status: "Accepted", pendingRevision: { applicationId: changer.applicationId, version: 2, startOn: plusDays(15), endOn: plusDays(45), durationLabel: "1 month", stipend: 5000, stipendPeriod: "month", expiresOn: new Date(Date.now() + 5 * 86_400_000).toISOString(), reason: "Start moved" },
  }) as any);

  // An active intern with work, a warning, a learning resource and unread notifications.
  const intern = await person("intern", "Joined");
  await domain.collection("interns").insertOne({ _id: `INT-${intern.applicationId}`, applicationId: intern.applicationId, status: "Active", startOn: plusDays(-7), endOn: plusDays(23), batch: "Batch 1" } as any);
  await domain.collection("projects").insertOne({ _id: "PRJ-assist", name: "Scorecard", programId: "software-engineer", team: [intern.applicationId, "OL-someone-else"], status: "In progress", createdOn: today() } as any);
  for (const [id, title, due] of [["TASK-a", "Pick three releases", 3], ["TASK-b", "Write the scorecard", 8]] as const) {
    await domain.collection("tasks").insertOne({ _id: id, projectId: "PRJ-assist", applicationId: intern.applicationId, title, description: "Do it well.", dueOn: plusDays(due), status: "Todo", createdOn: today(), submissionVersion: 0, links: [] } as any);
  }
  await domain.collection("warnings").insertOne({ _id: "WRN-assist", applicationId: intern.applicationId, kind: "warning", level: 1, reasons: [{ code: "no-update", label: "No daily update", detail: "Monday" }], note: "Post an update every working day.", source: "automatic", status: "active", issuedAt: new Date(Date.now() - 2 * 86_400_000) } as any);
  await domain.collection("resources").insertOne({ _id: "RES-assist", title: "Writing a good daily update", url: "https://example.test/guide", type: "article", minutes: 5, programIds: [], order: 1 } as any);
  for (const id of ["NTF-a", "NTF-b"]) await domain.collection("notifications").insertOne({ _id: id, recipientRole: "intern", applicationId: intern.applicationId, title: `Update ${id}`, body: "Hello", createdOn: new Date().toISOString() } as any);

  // An intern who completed the internship and has a certificate.
  const finished = await person("finished", "Joined");
  await domain.collection("interns").insertOne({ _id: `INT-${finished.applicationId}`, applicationId: finished.applicationId, status: "Completed", startOn: plusDays(-40), endOn: plusDays(-10), batch: "Batch 1" } as any);
  await domain.collection("certificates").insertOne({ _id: `CERT-${finished.applicationId}`, applicationId: finished.applicationId, internId: `INT-${finished.applicationId}`, certificateNumber: "OLENTRA-TEST-1" } as any);
}, 60_000);

afterAll(async () => {
  if (!connection) return;
  const names = await connection.db.listCollections({}, { nameOnly: true }).toArray();
  for (const { name } of names) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 30_000);

// ---- Helpers: ask as a person, wait for the streamed answer, approve a card. ----
async function ask(actor: Principal, text: string) {
  const events: { event: string; data: any }[] = [];
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const opened = await domain.assistant.execute("assistant.open", {}, actor);
  expect(opened.available).toBe(true);
  const started = await domain.assistant.execute("assistant.send", { conversationId: opened.conversationId, text }, actor, (event: string, data: any) => { events.push({ event, data }); if (event === "assistant.done") finish(); });
  await finished;
  return { events, turnId: started.turnId as string, conversationId: opened.conversationId as string, card: events.find(e => e.event === "assistant.approval")?.data.action };
}
async function propose(actor: Principal, name: string, input: Record<string, unknown>) {
  proposeOnce(name, input);
  const { card, events } = await ask(actor, `Please do ${name}`);
  if (!card) throw new Error(`No card for ${name}: ${JSON.stringify(events.slice(-2))}`);
  return card;
}
const approve = (actor: Principal, actionId: string, extra: Record<string, unknown> = {}) => domain.assistant.execute("assistant.approve", { actionId, ...extra }, actor);
const action = (id: string) => domain.collection("assistant_actions").findOne({ _id: id }) as Promise<any>;
async function approvedOnce(actor: Principal, actionId: string, extra: Record<string, unknown> = {}) {
  const first = await approve(actor, actionId, extra);
  expect(first.action.status).toBe("executed");
  // A second click (or another tab) returns the same result and changes nothing.
  const again = await approve(actor, actionId, extra);
  expect(again.action).toMatchObject({ status: "executed", outcome: first.action.outcome });
  return first.action;
}

// ---- The person's context, from the real snapshot ----

test("the model's context comes from the real snapshot and leaves out contact details and other people", async () => {
  const intern = people.intern!;
  script.push(() => reply({ text: "Hello." }));
  await ask(intern, "Hello");
  const context = sent.at(-1)!.context;
  expect(context).toContain("Pick three releases");
  expect(context).toContain("Scorecard");
  for (const secret of [intern.email, "+91 98765 43210", "Secret College of Testing", "OL-someone-else", "Intern Person"]) expect(context).not.toContain(secret);
  expect(context).toContain("first name is Intern");
});

// ---- Every change, through the real portal command ----

test("daily update: proposed, edited and approved, saved once", async () => {
  const intern = people.intern!;
  const card = await propose(intern, "submit_daily_update", { summary: "Shortlisted three AI releases with sources.", hours: 4, taskId: "TASK-a" });
  expect(card.preview.fields).toContainEqual({ label: "Task", value: "Pick three releases" });
  expect(await domain.collection("worklogs").countDocuments({ applicationId: intern.applicationId })).toBe(0);
  const done = await approvedOnce(intern, card.id, { edits: { hours: 5 } });
  expect(done.outcome).toBe("Today's daily update is saved.");
  const logs = await domain.collection("worklogs").find({ applicationId: intern.applicationId }).toArray() as any[];
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ summary: "Shortlisted three AI releases with sources.", hours: 5, taskId: "TASK-a", taskTitle: "Pick three releases" });
  expect(await action(card.id)).toMatchObject({ status: "executed", edited: true });
});

test("weekly check-in: saved for this week", async () => {
  const intern = people.intern!;
  const card = await propose(intern, "submit_weekly_checkin", { done: "Finished the release shortlist.", blockers: "None", mood: 4 });
  await approvedOnce(intern, card.id);
  expect(await domain.collection("checkins").findOne({ applicationId: intern.applicationId })).toMatchObject({ done: "Finished the release shortlist.", blockers: "None", mood: 4 });
});

test("start a task, then hand in work for it", async () => {
  const intern = people.intern!;
  const start = await propose(intern, "start_task", { taskId: "TASK-b" });
  expect(start.title).toBe('Start "Write the scorecard"');
  await approvedOnce(intern, start.id);
  expect(await domain.collection("tasks").findOne({ _id: "TASK-b" })).toMatchObject({ status: "In progress" });
  const hand = await propose(intern, "submit_task_work", { taskId: "TASK-b", url: "https://github.com/example/scorecard", notes: "Scorecard v1 is in the README." });
  await approvedOnce(intern, hand.id);
  expect(await domain.collection("tasks").findOne({ _id: "TASK-b" })).toMatchObject({ status: "Under review", submissionVersion: 1 });
  expect(await domain.collection("submissions").findOne({ taskId: "TASK-b" })).toMatchObject({ url: "https://github.com/example/scorecard", notes: "Scorecard v1 is in the README.", status: "Submitted", version: 1 });
  // A task already handed in can't be started or handed in again from the assistant.
  proposeOnce("submit_task_work", { taskId: "TASK-b", notes: "Again" });
  const again = await ask(intern, "Submit it again");
  expect(again.card).toBeUndefined();
});

test("acknowledge a warning, with a reply to staff", async () => {
  const intern = people.intern!;
  const card = await propose(intern, "acknowledge_warning", { warningId: "WRN-assist", response: "I was unwell on Monday." });
  const warning = card.preview.fields.find((field: any) => field.label === "Warning");
  expect(warning.value).toContain("No daily update: Monday");
  expect(warning.value).toContain("Post an update every working day.");
  await approvedOnce(intern, card.id);
  const row = await domain.collection("warnings").findOne({ _id: "WRN-assist" }) as any;
  expect(row.acknowledgedAt).toBeTruthy();
  expect(row.response).toBe("I was unwell on Monday.");
  expect(await domain.collection("notifications").countDocuments({ recipientRole: "company", applicationId: intern.applicationId, body: "I was unwell on Monday." })).toBe(1);
});

test("update the profile: bio, GitHub and skills only", async () => {
  const intern = people.intern!;
  const card = await propose(intern, "update_my_profile", { bio: "Builder of scorecards.", github: "https://github.com/intern-person", addSkills: ["Docker"], removeSkills: ["react"] });
  expect(card.preview.fields).toContainEqual({ label: "Skills", value: "React → Docker" });
  await approvedOnce(intern, card.id);
  expect(await domain.collection("applications").findOne({ _id: intern.applicationId })).toMatchObject({ bio: "Builder of scorecards.", github: "https://github.com/intern-person", skills: ["Docker"], phone: "+91 98765 43210", college: "Secret College of Testing" });
});

test("mark notifications read: unread count goes to zero", async () => {
  const intern = people.intern!;
  const card = await propose(intern, "mark_notifications_read", {});
  expect(card.title).toMatch(/^Mark \d+ notifications? as read$/);
  await approvedOnce(intern, card.id);
  const list = await domain.execute("notification.list", { page: 1, pageSize: 100 }, intern) as any;
  expect(list.items.filter((row: any) => row.unread)).toHaveLength(0);
});

test("message the team: a real portal message, and staff are notified", async () => {
  const intern = people.intern!;
  const card = await propose(intern, "ask_staff", { subject: "Extension request", body: "Could I have one more day on the scorecard?" });
  await approvedOnce(intern, card.id, { edits: { subject: "One more day on the scorecard" } });
  expect(await domain.collection("messages").findOne({ applicationId: intern.applicationId })).toMatchObject({ subject: "One more day on the scorecard", body: "Could I have one more day on the scorecard?", senderRole: "intern" });
});

test("mark a learning resource done", async () => {
  const intern = people.intern!;
  const card = await propose(intern, "mark_resource_done", { resourceId: "RES-assist" });
  await approvedOnce(intern, card.id);
  expect(await domain.collection("resource_progress").findOne({ applicationId: intern.applicationId, resourceId: "RES-assist" })).toBeTruthy();
});

test("feedback, story and story withdrawal for a completed intern", async () => {
  const finished = people.finished!;
  const feedback = await propose(finished, "submit_feedback", { programRating: 5, mentorRating: 4, recommend: true, comment: "Great program." });
  await approvedOnce(finished, feedback.id);
  expect(await domain.collection("feedback").findOne({ applicationId: finished.applicationId })).toMatchObject({ programRating: 5, mentorRating: 4, recommend: true, comment: "Great program." });
  // The story card says approving is consent to show it publicly; the portal requires that consent.
  const story = await propose(finished, "submit_story", { quote: "I shipped a real product with a real team in four weeks." });
  expect(story.preview.note).toContain("show your story publicly");
  await expect(approve(finished, story.id)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await approvedOnce(finished, story.id, { typedText: "PUBLISH" });
  expect(await domain.collection("stories").findOne({ applicationId: finished.applicationId })).toMatchObject({ quote: "I shipped a real product with a real team in four weeks.", consent: true });
  const withdraw = await propose(finished, "withdraw_story", {});
  expect(withdraw.confirmPhrase).toBe("WITHDRAW");
  await approvedOnce(finished, withdraw.id, { typedText: "withdraw" });
  expect(await domain.collection("stories").countDocuments({ applicationId: finished.applicationId })).toBe(0);
  // An active intern can't give feedback yet: no card.
  proposeOnce("submit_feedback", { programRating: 5, mentorRating: 5, recommend: true });
  expect((await ask(people.intern!, "Feedback")).card).toBeUndefined();
});

test("accept an offer: real terms on the card, typed ACCEPT, offer accepted", async () => {
  const accepter = people.accepter!;
  const card = await propose(accepter, "accept_offer", {});
  expect(card).toMatchObject({ effect: "confirm", confirmPhrase: "ACCEPT" });
  expect(card.preview.fields).toContainEqual({ label: "Stipend", value: "₹5,000 a month" });
  await expect(approve(accepter, card.id)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await approvedOnce(accepter, card.id, { typedText: "ACCEPT" });
  expect(await domain.collection("offers").findOne({ applicationId: accepter.applicationId })).toMatchObject({ status: "Accepted" });
  const stored = await action(card.id);
  expect(JSON.stringify(stored)).not.toContain(accepter.email);
});

test("decline an offer: typed DECLINE closes the offer and the application", async () => {
  const decliner = people.decliner!;
  const card = await propose(decliner, "decline_offer", { reason: "I took another role." });
  await approvedOnce(decliner, card.id, { typedText: "DECLINE" });
  expect(await domain.collection("offers").findOne({ applicationId: decliner.applicationId })).toMatchObject({ status: "Declined" });
  expect(await domain.collection("applications").findOne({ _id: decliner.applicationId })).toMatchObject({ status: "Declined" });
});

test("accept a proposed change to an accepted offer", async () => {
  const changer = people.changer!;
  const card = await propose(changer, "accept_offer_change", {});
  await approvedOnce(changer, card.id, { typedText: "ACCEPT" });
  const offer = await domain.collection("offers").findOne({ applicationId: changer.applicationId }) as any;
  expect(offer.startOn).toBe(plusDays(15));
  expect(offer.pendingRevision ?? null).toBeNull();
});

test("withdraw an application: typed WITHDRAW, and the applicant can then be erased with every assistant record", async () => {
  const applicant = people.applicant!;
  const card = await propose(applicant, "withdraw_application", { reason: "Changed my plans." });
  await approvedOnce(applicant, card.id, { typedText: "WITHDRAW" });
  expect(await domain.collection("applications").findOne({ _id: applicant.applicationId })).toMatchObject({ status: "Withdrawn", withdrawalReason: "Changed my plans." });
  const before = await domain.collection("assistant_messages").countDocuments({ applicationId: applicant.applicationId });
  expect(before).toBeGreaterThan(0);
  await domain.execute("applicant.erase", { applicationId: applicant.applicationId, confirmEmail: applicant.email }, admin, `erase-${randomUUID()}`);
  for (const name of ["assistant_conversations", "assistant_messages", "assistant_turns", "assistant_actions"]) expect(await domain.collection(name).countDocuments({ applicationId: applicant.applicationId })).toBe(0);
});

// ---- Rules that must hold against the real code ----

test("a locking handbook blocks a daily update with the portal's own message", async () => {
  const intern = people.intern!;
  await domain.collection("handbooks").insertOne({ _id: "HB-lock", title: "Security rules", status: "Published", version: 1, requiredVersion: 1, requireAck: true, lockWork: true, audience: {}, createdAt: new Date() } as any);
  try {
    const card = await propose(intern, "submit_daily_update", { summary: "Worked on the scorecard design today." });
    const result = await approve(intern, card.id);
    expect(result.action).toMatchObject({ status: "failed" });
    expect(result.action.error).toContain("Security rules");
  } finally {
    await domain.collection("handbooks").deleteOne({ _id: "HB-lock" });
  }
});

test("only the person, in the same sign-in, can approve; staff can't use the assistant", async () => {
  const intern = people.intern!;
  const card = await propose(intern, "ask_staff", { subject: "Question", body: "Is there a stand-up today?" });
  await expect(approve(people.accepter!, card.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(approve({ ...intern, sessionVersion: 2 }, card.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("assistant.approve", { actionId: card.id }, admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("assistant.open", {}, admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect((await domain.assistant.execute("assistant.reject", { actionId: card.id }, intern)).action.status).toBe("rejected");
  // A candidate is never offered intern work, and a change outside the policy is refused.
  proposeOnce("start_task", { taskId: "TASK-a" });
  expect((await ask(people.accepter!, "Start my task")).card).toBeUndefined();
  proposeOnce("acknowledge_handbook", {});
  expect((await ask(intern, "Sign my handbook")).card).toBeUndefined();
});

test("GitHub and Zoom that aren't set up give a clear answer instead of a card", async () => {
  const intern = people.intern!;
  proposeOnce("resend_repository_invite", { projectId: "PRJ-assist" });
  const github = await ask(intern, "Send my GitHub invite again");
  expect(github.card).toBeUndefined();
  proposeOnce("get_meeting_link", {});
  const zoom = await ask(intern, "My meeting link");
  expect(zoom.card).toBeUndefined();
  const results = (await domain.collection("assistant_messages").find({ applicationId: intern.applicationId, role: "tool" }).toArray() as any[]).slice(-2).flatMap(row => row.results);
  expect(results.every((row: any) => row.isError)).toBe(true);
});

test("asking for a project: refused while off, then a real request with an anonymised brief once an admin allows it", async () => {
  const intern = people.intern!;
  await domain.collection("projects").updateOne({ _id: "PRJ-assist" }, { $set: { status: "Completed", team: [] } });
  try {
    proposeOnce("request_project_suggestion", {});
    expect((await ask(intern, "Can I get a project?")).card).toBeUndefined();
    await domain.execute("requestSetup.saveConnection", { connection: { id: "software-engineer", label: "Software Engineer Interns", programIds: ["software-engineer"], directorName: "Program Director", plannerName: "Project Architect", trigger: { url: "https://intelligence.example.test/api/routine-triggers/public/pub_assistantIT01/fire", secret: `whsec_${"s".repeat(40)}` } } }, admin, `conn-${randomUUID()}`);
    await domain.collection("agent_keys").insertOne({ _id: "AGK-assistant-it", label: "SE", programIds: ["software-engineer"], scope: "real", connectionId: "software-engineer", tokenHash: "x" } as any);
    await domain.execute("requestSetup.saveSettings", { settings: { internRequests: { enabled: true, dailyCap: 3 } } }, admin, `set-${randomUUID()}`);
    const card = await propose(intern, "request_project_suggestion", { area: "AI Updates Lab", lengthDays: 14 });
    expect(card.preview.fields).toEqual([{ label: "Research area", value: "AI Updates Lab" }, { label: "Length", value: "14 days" }]);
    await approvedOnce(intern, card.id);
    const row = await domain.collection("project_requests").findOne({ applicationId: intern.applicationId }) as any;
    expect(row).toMatchObject({ origin: "intern", categoryLabel: "AI Updates Lab", lengthDays: 14 });
    expect(JSON.stringify(row.brief)).not.toContain(intern.email);
    expect(JSON.stringify(row.brief)).not.toContain("Intern Person");
  } finally {
    await domain.collection("project_requests").deleteMany({ applicationId: intern.applicationId });
    await domain.collection("projects").updateOne({ _id: "PRJ-assist" }, { $set: { status: "In progress", team: [intern.applicationId, "OL-someone-else"] } });
  }
});

test("the admin figures and audit reflect what happened, from the real database", async () => {
  const saved = await domain.assistant.execute("assistantSettings.save", { revision: 0, mode: "test" }, admin);
  expect(saved.mode).toBe("test");
  expect(await domain.collection("staff_audit").findOne({ action: "assistant.settings.saved" })).toBeTruthy();
  const stats = await domain.assistant.execute("assistant.stats", {}, admin);
  expect(stats.actions.executed).toBeGreaterThanOrEqual(15);
  expect(stats.actions.failed).toBeGreaterThanOrEqual(1);
  expect(stats.actions.rejected).toBeGreaterThanOrEqual(1);
  expect(stats.questions).toBeGreaterThan(20);
  const indexes = await domain.collection("assistant_messages").listIndexes().toArray();
  expect(indexes.some((index: any) => index.key.expiresAt === 1 && index.expireAfterSeconds === 0)).toBe(true);
  await domain.assistant.execute("assistantSettings.save", { revision: saved.revision, mode: "on" }, admin);
});

test("lookups return what the portal really holds (real field names)", async () => {
  const intern = people.intern!;
  const look = async (name: string, input: Record<string, unknown> = {}) => {
    script.push(() => reply({ toolCalls: [{ id: `look-${randomUUID()}`, name, input }], stop: "tool_use" }), () => reply({ text: "Here it is." }));
    const { turnId } = await ask(intern, `Look up ${name}`);
    const row = await domain.collection("assistant_messages").findOne({ turnId, role: "tool" }) as any;
    if (row.results[0].isError) throw new Error(`${name} failed: ${row.results[0].content}`);
    return String(row.results[0].content);
  };
  expect(await look("get_my_warnings")).toContain("No daily update");
  expect(await look("get_my_performance")).toContain('"score"');
  const checkins = await look("get_my_checkins");
  expect(checkins).toContain("Finished the release shortlist.");
  expect(checkins).toContain('"thisWeekDone":true');
  expect(await look("get_my_daily_updates")).toContain("Pick three releases");
  expect(await look("get_my_messages")).toContain("One more day on the scorecard");
  const application = await look("get_my_application");
  expect(application).toContain("Joined");
  expect(application).not.toContain(intern.email);
  expect(application).not.toContain("Secret College of Testing");
  expect(await look("get_project_plan", { projectId: "PRJ-assist" })).toContain("plan");
  expect(await look("list_my_handbooks")).toContain("handbooks");
  expect(await look("get_my_access")).toContain("repositories");
});

test("deleting one chat drops its text, proposed cards and feedback while retaining other chats", async () => {
  const actor = await person("chat-history", "Applied");
  proposeOnce("ask_staff", { subject: "Question about the portal", body: "Could you help with my application?" });
  const first = await ask(actor, "Could you prepare a message about my application?");
  expect(first.card.status).toBe("proposed");
  await domain.assistant.execute("assistant.feedback", { turnId: first.turnId, rating: "down", comment: "The draft needs more detail." }, actor);
  const other = await domain.assistant.execute("assistant.open", { fresh: true }, actor);

  const { chats } = await domain.assistant.execute("assistant.list", {}, actor);
  expect(chats).toMatchObject([{ id: first.conversationId, title: "Could you prepare a message about my application?" }]);
  await expect(domain.assistant.execute("assistant.open", { conversationId: first.conversationId }, people.applicant!)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(domain.assistant.execute("assistant.delete", { conversationId: first.conversationId }, people.applicant!)).rejects.toMatchObject({ code: "NOT_FOUND" });

  await domain.assistant.execute("assistant.delete", { conversationId: first.conversationId }, actor);

  await expect(domain.assistant.execute("assistant.open", { conversationId: first.conversationId }, actor)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(domain.assistant.execute("assistant.feedback", { turnId: first.turnId, rating: "down", comment: "From a stale tab" }, actor)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await domain.collection("assistant_messages").countDocuments({ conversationId: first.conversationId })).toBe(0);
  expect(await domain.collection("assistant_feedback").countDocuments({ conversationId: first.conversationId })).toBe(0);
  expect(await action(first.card.id)).toBeNull();
  expect(await domain.assistant.execute("assistant.open", { conversationId: other.conversationId }, actor)).toMatchObject({ conversationId: other.conversationId });
});
