import { afterAll, beforeAll, expect, test } from "bun:test";
import { ROLE_CHANGES } from "../../src/modules/staff-access/writes/content-roles";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** Internship roles, application windows and batches, each change run for real on the practice portal. */
let w: World;
let request = 0;
const admin = (method: string, params: Record<string, unknown> = {}) => w.domain.execute(method, params, w.admin, `roles-test-key-${String(++request).padStart(6, "0")}`);
const role = (id = "growth-intern") => admin("program.get", { id }), program = async () => (await w.c("settings").findOne({ _id: "program" } as any)) as any;
const inDays = (days: number) => new Date(Math.ceil(Date.now() / 60_000) * 60_000 + days * 86_400_000).toISOString();
const role_id = "growth-intern", later = inDays(20);

beforeAll(async () => { w = await createWorld("roles"); await w.applicant("Meera Nair"); await admin("program.configure", { programId: "software-engineer", fee: 0, stipend: 1000, payType: "stipend", enabled: false }); await w.c("settings").updateOne({ _id: "program" } as any, { $set: { applicationDeadline: inDays(5) } }, { upsert: true }); }, 60_000);
afterAll(() => w?.close(), 60_000);

const samples: Sample[] = [
  { action: "create_role", input: () => ({ name: "Growth Intern", copy_from_role_id: "software-engineer" }), card: ["/careers/intern/growth-intern", "Copied from Software Engineer"], after: async () => expect((await role()).status).toBe("draft") },
  { action: "edit_role_page", input: () => ({ role_id, subtitle: "Marketing", summary: "Help more people hear about us.", skills: ["Writing", "Data"], set_questions: [{ question: "Is it paid?", answer: "See the terms." }], search: { title: "Growth internship" }, labels: { work_mode: "Remote" } }), card: ["Help more people hear about us.", "• Writing", "Is it paid?", "Growth internship"], after: async () => { const { draft, name } = await role(); expect(draft).toMatchObject({ name, subtitle: "Marketing", skills: ["Writing", "Data"] }); expect(draft.benefits.length).toBeGreaterThan(0); expect(draft.faq.at(-1).question).toBe("Is it paid?"); } },
  { action: "publish_role", input: () => ({ role_id, what_changed: "First version" }), card: ["Never published", "Revision 1", "closed for applications"], after: async () => expect(await role()).toMatchObject({ status: "published", enabled: false }) },
  { action: "edit_role_page", input: () => ({ role_id, subtitle: "Growth" }), card: ["Marketing", "only after it's published"] },
  { action: "discard_role_changes", input: () => ({ role_id }), card: ["Growth", "Marketing"], after: async () => expect((await role()).draft.subtitle).toBe("Marketing") },
  { action: "edit_role_page", input: () => ({ role_id, subtitle: "Outreach" }) },
  { action: "publish_role", input: () => ({ role_id }), card: ["Revision 2", "Outreach"] },
  { action: "restore_role_revision", input: () => ({ role_id, revision: 1 }), card: ["Outreach", "Marketing"], after: async () => expect(await role()).toMatchObject({ hasUnpublishedChanges: true, publishedRevision: 2 }) },
  { action: "set_role_pay", input: () => ({ role_id, fee_inr: 500, stipend_inr: 2000 }), card: ["₹500", "₹2000 a month"], after: async () => expect(await role()).toMatchObject({ fee: 500, stipend: 2000, payType: "stipend", enabled: false }) },
  { action: "set_role_pay", input: () => ({ role_id, pay_type: "commission" }), card: ["Fee ₹500, commission only"], after: async () => expect(await role()).toMatchObject({ fee: 500, stipend: 0, payType: "commission" }) },
  { action: "set_role_terms", input: () => ({ role_id, duration: "6 weeks", schedules: ["part_time"] }), card: ["6 weeks, Part-time"], after: async () => expect((await role()).terms).toMatchObject({ schedules: ["part_time"] }) },
  { action: "set_role_terms", input: () => ({ role_id, use_program_duration: true }), card: ["The program's default length, Part-time"] },
  { action: "set_role_applications", input: () => ({ role_id, take_applications: true, closes_at: later }), card: ["Not taking applications", "Open, closes"], after: async () => { const row = await role(); expect(row.enabled).toBe(true); expect(row.windowConfig).toMatchObject({ mode: "custom", closesAt: later }); } },
  { action: "extend_role_applications", input: () => ({ role_id, amount: 2, unit: "days" }), card: ["by 2 days"], after: async () => expect(Date.parse((await role()).windowConfig.closesAt) - Date.parse(later)).toBe(2 * 86_400_000) },
  { action: "set_role_applications", input: () => ({ role_id, take_applications: false }), card: ["Not taking applications"], after: async () => expect((await role()).enabled).toBe(false) },
  { action: "extend_role_applications", input: () => ({ role_id, amount: 12, unit: "hours" }), card: ["Reopen Growth Intern for 12 hours", "counted from the moment you approve"], after: async () => expect((await role()).enabled).toBe(true) },
  { action: "open_roles", input: () => ({ role_ids: [role_id, "software-engineer"], closes_at: later }), card: ["Growth Intern: ", "1 in the staff dashboard"], after: async () => { expect((await role("software-engineer")).windowConfig.closesAt).toBe(later); expect((await program()).programEnabled).toBe(true); } },
  { action: "extend_program_applications", input: () => ({ amount: 3, unit: "days" }), card: ["3 days", "Growth Intern"], after: async (_w, outcome) => expect(outcome).toMatch(/^Applications are open until .* IST\.$/) },
  { action: "mark_results_shared", input: () => ({ shared: true }), card: ["Results have been shared"], after: async () => expect((await program()).resultsSharedAt).toBeTruthy() },
  { action: "reorder_roles", input: () => ({ role_ids: [role_id] }), card: ["1. Growth Intern"], after: async () => expect((await admin("program.list")).items[0].id).toBe(role_id) },
  { action: "create_batch", input: () => ({ name: "Batch 7" }), after: async () => expect(JSON.stringify(await admin("program.batches"))).toContain("Batch 7") },
  { action: "set_batch_routing", input: () => ({ new_applications_batch: "batch 7", joining_batch: "Batch 7" }), card: ["New applications go to: becomes", "Batch 7"], after: async () => expect(await admin("program.batches")).toMatchObject({ current: "Batch 7", joining: "Batch 7" }) },
  { action: "set_batch_routing", input: () => ({ keep_batch_when_joining: true }), card: ["The batch they applied in"], after: async () => expect((await admin("program.batches")).joining).toBeNull() },
  { action: "archive_role", input: () => ({ role_id }), card: ["taking applications", "off the website"], after: async () => expect(await role()).toMatchObject({ status: "archived", enabled: false }) },
  { action: "restore_role", input: () => ({ role_id }), card: ["On the website again"], after: async () => expect(await role()).toMatchObject({ status: "published", enabled: false }) },
  { action: "create_role", input: () => ({ name: "Mistake", web_address: "mistake" }) },
  { action: "delete_role", input: () => ({ role_id: "mistake" }), card: ["never published"], after: async () => expect(await w.c("programs").findOne({ _id: "mistake" } as any)).toBeNull() },
];

test("every change does what its card says, and queues the emails the card promises", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(ROLE_CHANGES).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
}, 60_000);

const code = (scope: "real" | "test", action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(scope), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
test("Test mode changes no role, window or batch", async () => {
  const before = await w.dump(), through: string[] = [], given: Record<string, Record<string, unknown>> = Object.fromEntries(samples.map(sample => [sample.action, sample.input(w) as Record<string, unknown>]));
  for (const action of Object.keys(ROLE_CHANGES)) { const answer = await code("test", action, given[action]!); if (!answer.startsWith("TEST_SCOPE")) through.push(`${action}: ${answer}`); }
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
});

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = (action: string, params: Record<string, unknown>) => code("real", action, params);
  expect(await refused("create_role", { name: "Growth Intern" })).toMatch(/already uses the web address/);
  expect(await refused("edit_role_page", { role_id, subtitle: "Marketing" })).toMatch(/what the draft says already/);
  expect(await refused("edit_role_page", { role_id, cover_image_id: "MED-none" })).toMatch(/no such image/);
  expect(await refused("edit_role_page", { role_id: "no-such-role", subtitle: "x" })).toMatch(/^NOT_FOUND/);
  expect(await refused("restore_role_revision", { role_id, revision: 9 })).toMatch(/no revision 9/);
  expect(await refused("delete_role", { role_id })).toMatch(/Archive it instead/);
  expect(await refused("delete_role", { role_id: "software-engineer" })).toMatch(/Archive it instead/);
  expect(await refused("set_role_pay", { role_id, pay_type: "commission", stipend_inr: 100 })).toMatch(/no fixed stipend/);
  expect(await refused("set_role_applications", { role_id, take_applications: true, closes_at: "2020-01-01T00:00:00Z" })).toMatch(/INVALID_REQUEST|CONFLICT/);
  expect(await refused("open_roles", { role_ids: ["social-media"], closes_at: later })).toMatch(/NOT_FOUND|Publish/);
  expect(await refused("extend_program_applications", { amount: 90, unit: "days" })).toMatch(/INVALID_REQUEST/);
  expect(await refused("create_batch", { name: "batch 7" })).toMatch(/already a batch called "Batch 7"/);
  expect(await refused("set_batch_routing", {})).toMatch(/where people go already/);
  expect(await refused("mark_results_shared", { shared: true })).toMatch(/already/);
});

test("switching the program on names the other roles that open with it", async () => {
  await w.c("settings").updateOne({ _id: "program" } as any, { $set: { programEnabled: false } });
  await w.c("programs").updateOne({ _id: role_id } as any, { $set: { status: "published", enabled: true, window: { mode: "custom", opensAt: null, closesAt: later } } });
  const card = async (action: string, params: Record<string, unknown>) => { const turnId = crypto.randomUUID(); await w.changes.prepare(w.key("real", turnId), { action, params }); return ((await w.changes.cards({ turnId }))[0]!.preview as any); };
  const named = (preview: any) => preview.fields.find((field: any) => field.label === "Also takes applications then")?.value ?? "";
  const extended = await card("extend_program_applications", { amount: 3, unit: "days" });
  expect(named(extended)).toContain("Growth Intern, until");
  expect(extended.note).not.toContain("Growth Intern");
  expect(named(await card("open_roles", { role_ids: ["software-engineer"], closes_at: later }))).toContain("Growth Intern");
  expect(named(await card("open_roles", { role_ids: ["software-engineer", role_id], closes_at: later }))).not.toContain("Growth Intern");
});

test("the role history lookup shows its fields and changes nothing", async () => {
  expect(await checkLookups(w, [{ lookup: "role_history", params: () => ({ id: role_id }), shows: () => ["First version", "Asha Admin"] }, { lookup: "role_history", params: () => ({ id: role_id }), test: true }])).toEqual([]);
});
