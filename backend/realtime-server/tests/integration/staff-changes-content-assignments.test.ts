import { afterAll, beforeAll, expect, test } from "bun:test";
import { CONTENT_LOOKUPS } from "../../src/modules/staff-access/lookups/content";
import { ASSIGNMENT_CHANGES } from "../../src/modules/staff-access/writes/content-assignments";
import { BATCH_WELCOME_CHANGES } from "../../src/modules/staff-access/writes/content-batches";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** Public assignments and batch welcome emails, each change run for real on the practice portal, with a stand-in for Zoom. */
let w: World;
const people: Record<string, { application: string; name: string; email: string }> = {}, copies: Record<string, string> = {};
const id = (name: string) => people[name]!.application;
let request = 0;
const admin = (method: string, params: Record<string, unknown> = {}) => w.domain.execute(method, params, w.admin, `assign-test-key-${String(++request).padStart(6, "0")}`);
const copy = (name: string) => w.c("applicant_assignments").findOne({ _id: copies[name] } as any) as Promise<any>;
const zoom = { asked: [] as string[], next: 92000000001, async createMeeting() { zoom.asked.push("create"); return { id: zoom.next++ }; }, async updateMeeting() { zoom.asked.push("update"); }, async deleteMeeting() { zoom.asked.push("delete"); } };
const at = (days: number) => new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + days * 86_400_000).toISOString();
const starts = at(3), moved = at(4), trial = at(6);

async function accepted(name: string, over: Record<string, unknown> = {}) {
  people[name] = await w.applicant(name, { status: "Selected", batch: "Batch 2", ...over });
  await w.c("offers").insertOne({ _id: `OFFER-${id(name)}`, applicationId: id(name), status: "Accepted", startOn: "2030-01-20", endOn: "2030-02-19" } as any);
}
/** What the applicant does on their own page. */
const handIn = (name: string) => w.c("applicant_assignments").updateOne({ _id: copies[name] } as any, { $set: { submission: { video: "https://example.com/v", submittedAt: new Date().toISOString(), late: false, version: 1 } } });

beforeAll(async () => {
  w = await createWorld("assignments", { zoom: { client: zoom as any, webhookSecret: null, linkKey: Buffer.alloc(32, 9) } });
  for (const name of ["Meera Nair", "Dev Rao", "Kabir Shah", "Lina Paul"]) people[name] = await w.applicant(name);
  people["Omar Khan"] = await w.applicant("Omar Khan", { schedule: "part_time" });
  people.tester = await w.applicant("Tess Trial", { test: true });
  for (const name of ["Rhea Sen", "Vik Jain", "Uma Bose"]) await accepted(name);
  await accepted("Tom Trial", { test: true });
  await w.c("settings").updateOne({ _id: "standups" } as any, { $set: { hostEmail: "host@example.com" } }, { upsert: true });
}, 60_000);
afterAll(() => w?.close(), 60_000);

const remember = async () => { for (const row of await w.c("applicant_assignments").find({ assignmentId: w.bag.task }).toArray() as any[]) copies[Object.keys(people).find(name => id(name) === row.applicationId)!] = row._id; };
const assignments: Sample[] = [
  { action: "create_assignment", input: () => ({ title: "Build a form", brief: "Build a small form.\nKeep it simple.", role_ids: ["software-engineer"], time_limit_hours: 48, hand_in: [{ label: "Demo", kind: "link" }], scored_on: ["Code", "Design"] }), card: ["Keep it simple.", "Demo", "• Code", "Nobody is emailed by this change."], after: (_w, outcome) => { w.bag.task = outcome.match(/\((PA-[^)]+)\)/)![1]; } },
  { action: "edit_assignment", input: () => ({ assignment_id: w.bag.task, brief_changes: [{ find: "small form", replace_with: "signup form" }], accept_late: false, checklist: ["It works on a phone"] }), card: ["signup form", "Not accepted", "It works on a phone"], after: async () => { const { assignment } = await admin("publicAssignment.get", { id: w.bag.task }); expect(assignment).toMatchObject({ title: "Build a form", brief: "Build a signup form.\nKeep it simple.", acceptLate: false }); expect(assignment.criteria.map((item: any) => item.label)).toEqual(["Code", "Design"]); w.bag.criteria = assignment.criteria.map((item: any) => item.id); } },
  { action: "archive_assignment", input: () => ({ assignment_id: w.bag.task }) },
  { action: "restore_assignment", input: () => ({ assignment_id: w.bag.task }), after: async () => expect((await admin("publicAssignment.get", { id: w.bag.task })).assignment.archived).toBe(false) },
  { action: "send_assignment_to_people", input: () => ({ assignment_id: w.bag.task, application_ids: [id("Meera Nair"), id("Dev Rao")] }), emails: 2, card: ["Dev Rao, Meera Nair", "Build a form", "2 emails"], after: remember },
  { action: "send_assignment_to_people", input: () => ({ assignment_id: w.bag.task, application_ids: [id("tester")] }), test: true, emails: 1 },
  { action: "send_assignment_to_group", input: () => ({ assignment_id: w.bag.task, batch: "Batch 1", schedule: "full_time" }), emails: 2, card: ["Batch 1, Full-time", "Kabir Shah", "Lina Paul"], after: async () => { await remember(); expect(copies["Omar Khan"]).toBeUndefined(); } },
  { action: "remind_people_about_assignment", input: () => ({ assignment_copy_ids: [copies["Meera Nair"]] }), emails: 1, card: ["Meera Nair", "1 reminder"] },
  { action: "remind_everyone_about_assignment", input: () => ({ assignment_id: w.bag.task }), emails: 3, card: ["Dev Rao", "reminded in the last hour 1"] },
  { action: "extend_assignment", input: () => ({ assignment_copy_id: copies["Dev Rao"], hours: 24, send_email: true }), emails: 1, card: ["1 email with the new deadline"], after: async () => expect((await copy("Dev Rao")).extendedAt).toBeTruthy() },
  { action: "extend_assignment", input: () => ({ assignment_copy_id: copies["Dev Rao"], hours: 12, send_email: false }), card: ["None now."] },
  { action: "resend_assignment", input: () => ({ assignment_copy_id: copies["Dev Rao"] }), emails: 1, card: ["It doesn't change", "Dev Rao"] },
  { action: "review_assignment", input: async () => { for (const name of ["Meera Nair", "Dev Rao", "Kabir Shah"]) await handIn(name); return { assignment_copy_id: copies["Meera Nair"], scores: { [w.bag.criteria[0]]: 5, [w.bag.criteria[1]]: 4 }, decision: "Qualified", notes: "Neat work." }; }, card: ["Code: 5 of 5", "Neat work.", "The applicant isn't told"], after: async (_w, outcome) => { expect((await copy("Meera Nair")).review.decision).toBe("Qualified"); expect(outcome).toContain("9 of 10"); } },
  { action: "review_assignment", input: () => ({ assignment_copy_id: copies["Meera Nair"], scores: { [w.bag.criteria[0]]: 2, [w.bag.criteria[1]]: 2 }, decision: "On hold" }), card: ["Review now", "Neat work.", "The earlier review is replaced."] },
  { action: "reopen_assignment_review", input: () => ({ assignment_copy_id: copies["Meera Nair"] }), card: ["On hold, by Asha Admin"], after: async () => expect((await copy("Meera Nair")).review ?? null).toBeNull() },
  { action: "qualify_assignments", input: () => ({ assignment_copy_ids: [copies["Dev Rao"], copies["Lina Paul"]] }), card: ["Dev Rao", "Left out, because they are reviewed or not handed in: Lina Paul"], after: async () => expect((await copy("Dev Rao")).review.decision).toBe("Qualified") },
  { action: "rescore_assignments_with_ai", input: () => ({ assignment_copy_ids: [copies["Kabir Shah"]] }), card: ["Kabir Shah: none"], after: async () => expect((await copy("Kabir Shah")).aiReviewStatus).toBe("pending") },
  { action: "score_all_assignments_with_ai", input: () => ({}), card: ["2 never scored"], after: (_w, outcome) => expect(outcome).toContain("2 hand-ins") },
];
const batch = "Batch 2", first = () => ({ batch, title: "Batch 2 introduction", starts_at: starts, minutes: 60, note: "Bring a notebook." });
const welcome: Sample[] = [
  { action: "send_batch_welcome_test", input: first, emails: 1, card: ["asha.admin@example.com", "Bring a notebook."] },
  { action: "send_batch_welcome", input: () => ({ ...first(), leave_out: [id("Uma Bose")] }), emails: 2, card: ["Rhea Sen", "Vik Jain", "Left out: Uma Bose", "Bring a notebook.", "(their own Zoom link)", "1 meeting is created"], after: () => expect(zoom.asked).toEqual(["create"]) },
  { action: "send_batch_welcome", input: () => ({ ...first(), starts_at: trial }), test: true, emails: 1, card: ["Tom Trial"] },
  { action: "send_batch_welcome_to_new_people", input: async () => { await accepted("Yash Goel"); await accepted("Nila Das"); return { batch, application_ids: [id("Yash Goel")] }; }, emails: 1, card: ["Yash Goel", "left out from now on: Nila Das"] },
  { action: "retry_batch_welcome", input: async () => { await w.c("outbox").updateOne({ "payload.status": "batch-welcome", "payload.applicationId": id("Rhea Sen"), "payload.testTo": { $exists: false } } as any, { $set: { status: "failed", lastError: "Mailbox full" } }); return { batch, application_id: id("Rhea Sen") }; }, emails: 1, card: ["Mailbox full", "Rhea Sen"] },
  { action: "move_batch_session", input: async () => { await w.c("outbox").updateMany({ "payload.status": "batch-welcome", "payload.applicationId": id("Vik Jain") } as any, { $set: { status: "sent", sentAt: new Date() } }); return { batch, starts_at: moved }; }, emails: 1, card: ["Vik Jain", "1 email about the new time", "3 in the portal"], after: (_w, outcome) => { expect(zoom.asked).toContain("update"); expect(outcome).toContain("Up to 1 person emailed"); } },
];
const samples = [...assignments, ...welcome], TABLE = { ...ASSIGNMENT_CHANGES, ...BATCH_WELCOME_CHANGES };

test("every change does what its card says, and queues the emails the card promises", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(TABLE).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
}, 60_000);

const code = (scope: "real" | "test", action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(scope), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
test("a hand-in replaced after the card was made is shown before anything is recorded", async () => {
  const turnId = crypto.randomUUID(), one = copies["Kabir Shah"]!, scores = { [w.bag.criteria[0]]: 4, [w.bag.criteria[1]]: 4 };
  await w.changes.prepare(w.key("real", turnId), { action: "review_assignment", params: { assignment_copy_id: one, scores, decision: "Qualified" } });
  const [card] = await w.changes.cards({ turnId });
  expect(JSON.stringify(card!.preview)).toContain("version 1");
  await w.c("applicant_assignments").updateOne({ _id: one } as any, { $set: { "submission.version": 2 } });
  const { action } = await w.changes.approve(w.admin, { actionId: card!.id, version: card!.version });
  expect(action.status).toBe("proposed");
  expect(JSON.stringify(action.preview)).toContain("version 2");
  expect((await copy("Kabir Shah")).review ?? null).toBeNull();
  await w.changes.reject(w.admin, { actionId: card!.id });
});

test("Test mode reaches no real person, and a real chat no test account", async () => {
  await accepted("Paul Roy");
  const before = await w.dump(), through: string[] = [], assignment_id = w.bag.task, real = copies["Kabir Shah"]!, scores = { [w.bag.criteria[0]]: 3, [w.bag.criteria[1]]: 3 };
  const onOne = (one: string): [string, Record<string, unknown>][] => [
    ["remind_people_about_assignment", { assignment_copy_ids: [one] }], ["extend_assignment", { assignment_copy_id: one, hours: 12, send_email: true }], ["resend_assignment", { assignment_copy_id: one }], ["review_assignment", { assignment_copy_id: one, scores, decision: "Not qualified" }],
    ["reopen_assignment_review", { assignment_copy_id: one }], ["qualify_assignments", { assignment_copy_ids: [one] }], ["rescore_assignments_with_ai", { assignment_copy_ids: [one] }],
  ];
  const attempts: [string, Record<string, unknown>][] = [
    ...onOne(real), ["send_assignment_to_people", { assignment_id, application_ids: [id("Omar Khan")] }], ["create_assignment", { title: "x", brief: "x" }], ["edit_assignment", { assignment_id, title: "x" }], ["archive_assignment", { assignment_id }], ["restore_assignment", { assignment_id }], ["retry_batch_welcome", { batch, application_id: id("Rhea Sen") }],
  ];
  for (const [action, params] of attempts) { const answer = await code("test", action, params); if (!answer.startsWith("TEST_SCOPE")) through.push(`${action}: ${answer}`); }
  for (const [action, params] of [...onOne(copies.tester!), ["send_assignment_to_people", { assignment_id, application_ids: [id("tester")] }], ["retry_batch_welcome", { batch, application_id: id("Tom Trial") }]] as [string, Record<string, unknown>][]) { const answer = await code("real", action, params); if (!answer.startsWith("TEST_SCOPE")) through.push(`${action} on a test account: ${answer}`); }
  // Groups are chosen by the chat's own side: a card for a real batch may name test people only.
  const NAMES = /Meera|Dev Rao|Kabir|Lina|Omar|Rhea|Vik|Uma|Yash|Nila|Paul Roy/;
  for (const [action, params] of [["send_assignment_to_group", { assignment_id }], ["remind_everyone_about_assignment", { assignment_id }], ["score_all_assignments_with_ai", {}], ["send_batch_welcome", { ...first(), starts_at: at(8) }], ["send_batch_welcome_test", { ...first(), starts_at: at(8) }], ["send_batch_welcome_to_new_people", { batch }], ["send_batch_welcome_to_new_people", { batch, application_ids: [id("Paul Roy")] }], ["move_batch_session", { batch, starts_at: at(8) }]] as [string, Record<string, unknown>][]) {
    const turnId = crypto.randomUUID(), answer = await w.changes.prepare(w.key("test", turnId), { action, params }).then(() => "card", error => String(error.message)), text = JSON.stringify(await w.changes.cards({ turnId }));
    if (NAMES.test(answer + text)) through.push(`${action} names a real person: ${answer}`);
    if ((params as any).application_ids && answer === "card") through.push(`${action} took a real id`);
  }
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
});

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = (action: string, params: Record<string, unknown>) => code("real", action, params), assignment_id = w.bag.task;
  expect(await refused("create_assignment", { title: "Again", brief: "x", role_ids: ["software-engineer"], send_automatically: true })).toMatch(/already goes automatically/);
  expect(await refused("edit_assignment", { assignment_id, title: "Build a form" })).toMatch(/set up like that already/);
  expect(await refused("send_assignment_to_people", { assignment_id, application_ids: [id("Meera Nair")] })).toMatch(/they have it already/);
  expect(await refused("remind_people_about_assignment", { assignment_copy_ids: [copies["Kabir Shah"]] })).toMatch(/already handed in 1/);
  expect(await refused("extend_assignment", { assignment_copy_id: copies["Lina Paul"], hours: 13, send_email: false })).toMatch(/12, 24 or 48/);
  expect(await refused("extend_assignment", { assignment_copy_id: copies["Dev Rao"], hours: 12, send_email: false })).toMatch(/has been reviewed/);
  expect(await refused("extend_assignment", { assignment_copy_id: assignment_id, hours: 12, send_email: false })).toMatch(/^NOT_FOUND/);
  expect(await refused("review_assignment", { assignment_copy_id: copies["Kabir Shah"], scores: { [w.bag.criteria[0]]: 5 }, decision: "Qualified" })).toMatch(/\(Code\).*\(Design\)/);
  expect(await refused("review_assignment", { assignment_copy_id: copies["Lina Paul"], scores: { [w.bag.criteria[0]]: 5, [w.bag.criteria[1]]: 5 }, decision: "Qualified" })).toMatch(/Nothing was handed in/);
  expect(await refused("score_all_assignments_with_ai", {})).toMatch(/already/);
  expect(await refused("send_batch_welcome", first())).toMatch(/already sent/);
  expect(await refused("send_batch_welcome", { ...first(), batch: "Batch 1" })).toMatch(/no one there has accepted/);
  expect(await refused("retry_batch_welcome", { batch, application_id: id("Vik Jain") })).toMatch(/Only an email that failed/);
  expect(await refused("move_batch_session", { batch, starts_at: moved })).toMatch(/time it already has/);
});

test("the further lookups show what they keep, nothing private, and change nothing", async () => {
  const none = "not set up on the practice portal";
  expect(await checkLookups(w, [
    { lookup: "assignment_setup", params: () => ({ id: w.bag.task }), shows: () => ["signup form", "It works on a phone"] }, { lookup: "assignment_setup", params: () => ({ id: w.bag.task }), test: true },
    { lookup: "assignment_eligible", params: () => ({ assignmentId: w.bag.task }), shows: () => ["Omar Khan"], hides: () => ["Trial"] }, { lookup: "assignment_eligible", params: () => ({ assignmentId: w.bag.task }), test: true, hides: () => ["Omar Khan"] },
    { lookup: "assignment_ai_queue", shows: () => ["queued"] }, { lookup: "batch_welcome", params: () => ({ batch }), shows: () => ["Rhea Sen", "Paul Roy", "Uma Bose"], hides: () => ["host@example.com", "9200000000", "Tom Trial"] }, { lookup: "batch_welcome", params: () => ({ batch }), test: true, shows: () => ["Tom Trial"], hides: () => ["Rhea Sen"] },
  ], {
    "assignment_setup assignment.sampleVideo.url": none, "assignment_setup assignment.sampleVideo.caption": none, "assignment_ai_queue processing.*.applicationId": "no AI service runs here", "assignment_ai_queue processing.*.step": "same",
  })).toEqual([]);
  // The others are in staff-changes-content.test.ts and staff-changes-content-roles.test.ts.
  expect(Object.keys(CONTENT_LOOKUPS)).toEqual(["portal_messages", "notifications", "latest_custom_email", "custom_email_status", "automated_emails", "assignment_setup", "assignment_eligible", "assignment_ai_queue", "role_history", "careers_page", "batch_welcome", "image_library", "application_invites"]);
});
