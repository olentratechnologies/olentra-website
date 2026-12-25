import { afterAll, beforeAll, expect, test } from "bun:test";
import { APPLICATION_LOOKUPS } from "../../src/modules/staff-access/lookups/applications";
import { APPLICATION_CHANGES } from "../../src/modules/staff-access/writes/applications";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** The changes to applications that the staff assistant can prepare, each run for real on the practice portal. */
let w: World;
const people: Record<string, Awaited<ReturnType<World["applicant"]>>> = {};
const id = (name: string) => people[name]!.application;
const row = (name: string) => w.c("applications").findOne({ _id: id(name) } as any) as Promise<any>;

beforeAll(async () => {
  w = await createWorld("applications");
  for (const name of ["Meera Nair", "Dev Rao", "Kabir Shah", "Lina Paul", "Omar Khan"]) people[name] = await w.applicant(name, { resumeAttachmentId: "FILE-1" });
  people.shortlisted = await w.applicant("Sana Mir", { status: "Shortlisted" });
  people.joined = await w.intern("Jaya Iyer");
  people.tester = await w.applicant("Tess Trial", { test: true });
  await w.c("applications").insertOne({ _id: "OL-batch2", name: "Zed Two", email: "zed.two@example.com", status: "Applied", batch: "Batch 2", programId: "software-engineer", program: "Software Engineer Intern", schedule: "full_time", version: 1 } as any);
}, 60_000);
afterAll(() => w?.close(), 60_000);

const samples: Sample[] = [
  { action: "bookmark_applications", input: () => ({ application_ids: [id("Meera Nair"), id("Dev Rao")] }), after: async () => expect((await row("Dev Rao")).bookmarked).toBe(true) },
  { action: "assign_reviewer", input: () => ({ application_ids: [id("Meera Nair")], reviewer: "bina" }), after: async (_w, outcome) => { expect((await row("Meera Nair")).assignedToName).toBe("Bina Admin"); expect(outcome).toContain("Before: nobody"); } },
  { action: "assign_reviewer", input: () => ({ application_ids: [id("Meera Nair")], unassign: true }), after: async (_w, outcome) => { expect((await row("Meera Nair")).assignedToName ?? null).toBeNull(); expect(outcome).toContain("Bina Admin 1"); } },
  { action: "add_application_note", input: () => ({ application_id: id("Meera Nair"), note: "Strong portfolio.\nCall on Monday." }), card: ["Meera Nair (meera.nair@example.com)", "Staff only"], after: async () => expect((await row("Meera Nair")).notes.at(-1)).toMatchObject({ text: "Strong portfolio.\nCall on Monday." }) },
  { action: "change_application_status", input: () => ({ application_ids: [id("Meera Nair"), id("Dev Rao")], status: "Under Review" }), card: ["Applied 2", "None."], after: async () => expect((await row("Dev Rao")).status).toBe("Under Review") },
  { action: "change_application_status", input: () => ({ application_ids: [id("Meera Nair")], status: "Shortlisted" }), emails: 1, card: ["1 \\\"Shortlisted\\\" email"], after: async () => expect((await row("Meera Nair")).status).toBe("Shortlisted") },
  { action: "change_application_status", input: () => ({ application_ids: [id("Kabir Shah")], status: "Selected" }), emails: 1, after: async () => expect((await row("Kabir Shah")).status).toBe("Selected") },
  { action: "change_application_status", input: () => ({ application_ids: [id("tester")], status: "Shortlisted" }), test: true, emails: 1, after: async () => expect((await row("tester")).status).toBe("Shortlisted") },
  { action: "score_application", input: async () => { const { rubric } = await w.domain.execute("review.list", { applicationId: id("Dev Rao") }, w.admin); return { application_id: id("Dev Rao"), scores: Object.fromEntries(rubric.map((item: any) => [item.id, 4])), comment: "Clear thinking." }; }, card: ["4 of 5"], after: async (_w, outcome) => expect(outcome).toContain("4 of 5") },
  { action: "reject_applications", input: () => ({ application_ids: [id("Dev Rao"), id("Lina Paul")] }), emails: 2, card: ["Rejected", "2 rejection emails"], after: async () => expect((await row("Lina Paul")).status).toBe("Rejected") },
  // One row is queued and dropped when its turn comes: the "Rejection emails" switch is off (command-dispatcher.ts, `suppressed`).
  { action: "reject_applications", input: () => ({ application_ids: [id("shortlisted")], send_email: false }), emails: 1, after: async (_w, outcome) => { expect((await row("shortlisted")).status).toBe("Rejected"); expect(outcome).toBe("1 application rejected, 0 emails queued."); } },
  { action: "correct_applicant_email", input: () => ({ application_id: id("Omar Khan"), new_email: "omar.khan2@example.com", resend: ["confirmation"] }), emails: 1, card: ["omar.khan@example.com", "omar.khan2@example.com"], after: async () => expect((await row("Omar Khan")).email).toBe("omar.khan2@example.com") },
  { action: "rerun_ai_review", input: () => ({ application_ids: [id("Omar Khan")] }) },
  { action: "score_all_with_ai", input: () => ({}) },
  { action: "move_people_to_batch", input: () => ({ to_batch: "Batch 2", from_batch: "Batch 1", statuses: ["Joined"] }), card: ["Joined 1"], after: async (_w, outcome) => { expect((await row("joined")).batch).toBe("Batch 2"); w.bag.move = outcome.match(/Move id: (\S+)\./)![1]; } },
  { action: "undo_batch_move", input: () => ({ move_id: w.bag.move }), card: ["Jaya Iyer"], after: async () => expect((await row("joined")).batch).toBe("Batch 1") },
  { action: "save_view", input: () => ({ name: "To call", filters: { status: "Shortlisted", bookmarked: true } }) },
  { action: "save_view", input: () => ({ name: "To call", filters: { status: "Applied" } }), after: (_w, outcome) => expect(outcome).toContain("It replaced: ") },
  { action: "delete_view", input: () => ({ name: "to call" }), after: async () => expect(await w.domain.execute("view.list", {}, w.admin)).toEqual([]) },
];

test("every change does what its card says, and queues the emails the card promises", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(APPLICATION_CHANGES).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
}, 60_000);

test("Test mode reaches no real person, and a real chat no test account", async () => {
  const real = id("Meera Nair"), before = await w.dump(), through: string[] = [];
  const attempts: [string, Record<string, unknown>][] = [
    ["bookmark_applications", { application_ids: [real] }], ["assign_reviewer", { application_ids: [real], reviewer: "me" }], ["add_application_note", { application_id: real, note: "x" }], ["change_application_status", { application_ids: [id("tester"), real], status: "Applied" }],
    ["score_application", { application_id: real, scores: { any: 1 } }], ["reject_applications", { application_ids: [real] }], ["correct_applicant_email", { application_id: real, new_email: "x@example.com" }], ["rerun_ai_review", { application_ids: [real] }],
    ["undo_batch_move", { move_id: w.bag.move }], ["score_all_with_ai", {}], ["move_people_to_batch", { to_batch: "Batch 2", from_batch: "Batch 1", statuses: ["Joined"] }],
  ];
  for (const [action, params] of attempts) await w.changes.prepare(w.key("test"), { action, params }).then(() => through.push(action), error => { if (!["TEST_SCOPE", "CONFLICT", "NOT_FOUND", "INVALID_REQUEST"].includes(error.code)) through.push(`${action} ${error.code}: ${error.message}`); });
  for (const action of ["bookmark_applications", "rerun_ai_review"]) await w.changes.prepare(w.key("real"), { action, params: { application_ids: [id("tester")] } }).then(() => through.push(`${action} on a test account`), error => expect(error.code).toBe("TEST_SCOPE"));
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
});

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = async (action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
  expect(await refused("change_application_status", { application_ids: [id("joined")], status: "Applied" })).toMatch(/already joined/);
  expect(await refused("change_application_status", { application_ids: [id("Meera Nair")], status: "Shortlisted" })).toMatch(/already at Shortlisted/);
  expect(await refused("change_application_status", { application_ids: ["OL-nobody"], status: "Applied" })).toMatch(/^NOT_FOUND/);
  expect(await refused("reject_applications", { application_ids: [id("joined")] })).toMatch(/can't be rejected: Joined 1/);
  expect(await refused("reject_applications", { application_ids: [id("Meera Nair")] })).toMatch(/Rejection emails is off/);
  expect(await refused("assign_reviewer", { application_ids: [id("Meera Nair")], reviewer: "admin" })).toMatch(/More than one reviewer/);
  expect(await refused("assign_reviewer", { application_ids: [id("Meera Nair")], reviewer: "Zoe" })).toMatch(/No reviewer/);
  expect(await refused("undo_batch_move", { move_id: w.bag.move })).toMatch(/already been undone/);
  expect(await refused("bookmark_applications", { application_ids: [id("Lina Paul")], bookmarked: false })).toMatch(/None of them is bookmarked/);
  expect(await refused("correct_applicant_email", { application_id: id("Lina Paul"), new_email: people.tester!.email })).toMatch(/belongs to a test account/);
  expect(await refused("correct_applicant_email", { application_id: id("Lina Paul"), new_email: "lina.new@example.com", resend: ["status"] })).toMatch(/no status email/);
  // A test account is never pointed at a real person's address, which would send them its emails.
  expect(await w.changes.prepare(w.key("test"), { action: "correct_applicant_email", params: { application_id: id("tester"), new_email: people["Lina Paul"]!.email, resend: ["confirmation"] } }).then(() => "accepted", error => error.message)).toMatch(/belongs to a real applicant/);
  expect(await refused("move_people_to_batch", { to_batch: "Batch 2", from_batch: "Batch 1", statuses: ["Withdrawn"] })).toMatch(/Nobody to move/);
});

test("a batch move names who moves, and a group that changed needs a new approval", async () => {
  const one = await w.applicant("Nila Sen", { batch: "Batch 3" }), turnId = crypto.randomUUID();
  await w.c("applications").insertOne({ _id: "OL-batch4", name: "Yan Four", email: "yan.four@example.com", status: "Applied", batch: "Batch 4", programId: "software-engineer", program: "Software Engineer Intern", schedule: "full_time", version: 1 } as any);
  await w.changes.prepare(w.key("real", turnId), { action: "move_people_to_batch", params: { to_batch: "Batch 4", from_batch: "Batch 3", statuses: ["Applied"] } });
  const [card] = await w.changes.cards({ turnId });
  expect(JSON.stringify(card!.preview)).toContain("Nila Sen");
  // The same number of people, but someone else.
  await w.c("applications").updateOne({ _id: one.application } as any, { $set: { status: "Withdrawn" } });
  const other = await w.applicant("Omi Das", { batch: "Batch 3" });
  const again = await w.changes.approve(w.admin, { actionId: card!.id, version: card!.version });
  expect(again.action.status).toBe("proposed"); expect(JSON.stringify(again.action.preview)).toContain("Omi Das");
  expect((await w.c("applications").findOne({ _id: other.application } as any) as any).batch).toBe("Batch 3");
  expect((await w.changes.approve(w.admin, { actionId: card!.id, version: again.action.version })).action.status).toBe("executed");
  expect((await w.c("applications").findOne({ _id: other.application } as any) as any).batch).toBe("Batch 4");
});

test("the further lookups show what they keep, nothing private, and change nothing", async () => {
  await w.domain.execute("view.save", { name: "Mine", filters: { status: "Applied" } }, w.admin, "save-view-for-lookup");
  expect(await checkLookups(w, [
    { lookup: "batches", shows: world => [world.bag.move, "Batch 2"] }, { lookup: "batches", test: true, hides: world => [world.bag.move, "Moved", "history"] },
    { lookup: "reviewers", shows: () => ["Bina Admin"] }, { lookup: "saved_views", shows: () => ["Mine"] },
  ], { "batches assignments.*.id": "no public assignment here", "batches assignments.*.title": "same", "batches assignments.*.total": "same", "batches assignments.*.byBatch.*": "same", "batches history.*.detail.name": "no batch was created here", "batches welcomes.*": "no welcome was sent here" })).toEqual([]);
  expect(Object.keys(APPLICATION_LOOKUPS)).toEqual(["batches", "reviewers", "saved_views"]);
});
