import { createStaffKeys } from "../../src/modules/staff-access/staff-keys";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { SENSITIVE_LOOKUPS } from "../../src/modules/staff-access/lookups/sensitive";
import { SENSITIVE_CHANGES } from "../../src/modules/staff-access/writes/sensitive";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** Staff, roles, settings, test accounts and erasing, each run for real on the practice portal. */
let w: World;
const people: Record<string, Awaited<ReturnType<World["applicant"]>>> = {};
const id = (name: string) => people[name]!.application;
const account = (email: string) => w.c("accounts").findOne({ email } as any) as Promise<any>;
const program = () => w.c("settings").findOne({ _id: "program" } as any) as Promise<any>;
const role = async (name: string) => (await w.domain.execute("role.list", {}, w.admin)).roles.find((one: any) => one.name === name);

beforeAll(async () => {
  w = await createWorld("sensitive");
  people.gone = await w.applicant("Gita Gone", { status: "Rejected", statusChangedOn: "2026-01-05T00:00:00.000Z" });
  people.stays = await w.applicant("Sam Stays");
  people.active = await w.intern("Ivy Intern");
  people.tester = await w.applicant("Tess Trial", { test: true });
  await w.c("messages").insertOne({ _id: "MSG-1", applicationId: id("gone"), text: "Hello", createdAt: new Date() } as any);
  await w.c("project_request_connections").insertOne({ _id: "PRC-1", label: "Engineers", programIds: ["software-engineer"] } as any);
  await w.c("agent_keys").insertOne({ _id: "AGK-1", label: "Engineer agent", programIds: ["software-engineer"], scope: "test", tokenHash: "x", tokenHint: "9876", createdBy: "ACC-admin", createdAt: new Date() } as any);
}, 60_000);
afterAll(() => w?.close(), 60_000);

const samples: Sample[] = [
  { action: "invite_staff", input: () => ({ name: "Noor New", email: "Noor.New@example.com", role: "mentor" }), emails: 1, card: ["Noor New (noor.new@example.com)", "Give feedback and request changes", "The link works for 3 days"], after: async (_w, outcome) => { expect(await account("noor.new@example.com")).toMatchObject({ staffRole: "mentor", disabled: false }); expect(outcome).not.toMatch(/http|token/i); } },
  { action: "resend_staff_invite", input: () => ({ email: "noor.new@example.com" }), emails: 1 },
  { action: "change_staff_access", input: () => ({ email: "noor.new@example.com", role: "Viewer" }), emails: 1, card: ["Mentor → Viewer", "1 new invite"], after: async () => expect((await account("noor.new@example.com")).staffRole).toBe("viewer") },
  { action: "change_staff_access", input: () => ({ email: "bina.admin@example.com", disabled: true }), card: ["Active → Disabled", "None"], after: async () => expect(await account("bina.admin@example.com")).toMatchObject({ staffRole: "admin", disabled: true }) },
  { action: "change_staff_access", input: () => ({ email: "bina.admin@example.com", disabled: false }), after: async () => expect((await account("bina.admin@example.com")).disabled).toBe(false) },
  { action: "create_staff_role", input: () => ({ name: "Coordinator", permissions: ["overview.read", "interns.read"] }), card: ["View basic intern information"], after: async () => expect(await role("Coordinator")).toMatchObject({ permissions: ["overview.read", "interns.read"], mentoring: false }) },
  { action: "change_staff_role", input: () => ({ role: "coordinator", new_name: "Coordinators", add_permissions: ["applications.read"], remove_permissions: ["overview.read"] }), card: ["Coordinator → Coordinators", "Nobody", "View application records"], after: async () => expect((await role("Coordinators")).permissions).toEqual(["interns.read", "applications.read"]) },
  { action: "change_program_settings", input: () => ({ taking_applications: true, deadline: "2027-02-01T18:00:00+05:30", duration_quantity: 3, duration_unit: "months", onboarding_lead_days: 5, program_name: "Practice Program" }), card: ["Off → On", "1 Feb 2027 at 18:00 India time", "3 calendar months"], after: async () => expect(await program()).toMatchObject({ programEnabled: true, applicationDeadline: "2027-02-01T12:30:00.000Z", durationSpec: { quantity: 3, unit: "months" }, onboardingLeadDays: 5, programName: "Practice Program" }) },
  { action: "change_program_settings", input: () => ({ remove_deadline: true, internship_type: "free" }), card: ["India time → None"], after: async () => expect(await program()).toMatchObject({ applicationDeadline: null, compensationMode: "free", programEnabled: true }) },
  { action: "change_notification_settings", input: () => ({ rejection_emails: true, application_alerts: true }), after: async (_w, outcome) => { expect((await program()).rejectionEmails).toBe(true); expect(outcome).toBe("Saved: Rejection emails to applicants."); } },
  { action: "set_scoring_criteria", input: async () => { const { rubric } = await w.domain.execute("review.list", { applicationId: id("stays") }, w.admin); w.bag.first = rubric[0]; return { criteria: [{ label: rubric[0].label, weight: 5 }, { label: "Curiosity", weight: 2 }] }; }, card: ["Curiosity ×2"], after: async () => expect((await program()).rubric).toEqual([{ ...w.bag.first, weight: 5 }, { id: "curiosity", label: "Curiosity", weight: 2 }]) },
  { action: "set_onboarding_documents", input: () => ({ documents: [{ label: "ID proof", required: true }, { label: "Photo", required: false }] }), card: ["None → ID proof, Photo (optional)"], after: async () => expect((await program()).onboardingDocuments).toHaveLength(2) },
  { action: "set_onboarding_documents", input: () => ({ documents: [] }), after: async () => expect((await program()).onboardingDocuments).toEqual([]) },
  { action: "set_applicant_data_deletion", input: () => ({ days: 90 }), card: ["Never → After 90 days", "1 applicant is already past 90 days"], after: async () => expect((await program()).retentionDays).toBe(90) },
  { action: "set_applicant_data_deletion", input: () => ({ turn_off: true }), after: async () => expect((await program()).retentionDays).toBeNull() },
  { action: "set_activity_history_days", input: () => ({ days: 30 }), card: ["30 days"] },
  { action: "change_portal_assistant_settings", input: () => ({ available_to: "test", candidates: false, questions_per_day: 7 }), card: ["Test accounts only", "On → Off"], after: async () => expect((await w.domain.execute("assistantSettings.get", {}, w.admin)).settings).toMatchObject({ mode: "test", stages: { candidate: false, intern: true }, dailyLimit: 7 }) },
  { action: "link_agent_key", input: () => ({ key_id: "AGK-1", connection_id: "PRC-1" }), card: ["None → Engineers"], after: async () => expect(((await w.c("agent_keys").findOne({ _id: "AGK-1" } as any)) as any).connectionId).toBe("PRC-1") },
  { action: "link_agent_key", input: () => ({ key_id: "AGK-1" }), card: ["Engineers → None"] },
  { action: "submit_test_application", test: true, emails: 2, file: { id: "FILE-resume", accessToken: "resume-token" }, card: ["Pat Practice (pat@example.test)", "part-time", "really sent to pat@example.test"],
    input: async () => { await w.c("files").insertOne({ _id: "FILE-resume", kind: "resume", status: "ready", accessTokenHash: createHash("sha256").update("resume-token").digest("hex") } as any); return { name: "Pat Practice", email: "pat@example.test", role_id: "software-engineer", schedule: "part_time", linkedin: "https://www.linkedin.com/in/pat-practice" }; },
    after: async (_w, outcome) => { const made = await w.c("applications").findOne({ email: "pat@example.test" } as any) as any; expect(made.test).toBe(true); expect(outcome).toContain(made._id); expect(JSON.stringify(await w.c("staff_assistant_actions").find({}).toArray())).not.toContain("resume-token"); } },
  { action: "delete_test_account", input: () => ({ application_id: id("tester") }), test: true, card: ["Tess Trial (tess.trial@example.com)"], after: async () => expect(await w.c("applications").findOne({ _id: id("tester") } as any)).toBeNull() },
];

test("every change does what its card says, and queues the emails the card promises", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(SENSITIVE_CHANGES).filter(name => name !== "erase_applicant" && !samples.some(sample => sample.action === name))).toEqual([]);
}, 60_000);

test("each typed action asks for the right words, and the wrong ones change nothing", async () => {
  for (const [action, params, phrase, scope] of [
    ["invite_staff", { name: "X Y", email: "x.y@example.com", role: "Admin" }, "x.y@example.com", "real"], ["change_staff_access", { email: "bina.admin@example.com", role: "Viewer" }, "bina.admin@example.com", "real"],
    ["create_staff_role", { name: "Helper", permissions: ["overview.read"] }, "Helper", "real"], ["change_staff_role", { role: "Viewer", new_name: "Watcher" }, "Viewer", "real"], ["set_applicant_data_deletion", { days: 60 }, "delete after 60 days", "real"], ["erase_applicant", { application_id: id("stays") }, "sam.stays@example.com", "real"],
  ] as const) {
    const before = await w.dump(), turnId = crypto.randomUUID();
    await w.changes.prepare(w.key(scope, turnId), { action, params });
    const [card] = await w.changes.cards({ turnId });
    expect(card!.confirmPhrase).toBe(phrase);
    for (const typedText of [undefined, "", "yes", `${phrase}x`]) expect(await w.changes.approve(w.admin, { actionId: card!.id, version: card!.version, typedText }).then(() => "ran", error => error.code)).toBe("INVALID_REQUEST");
    expect(changed(before, await w.dump())).toEqual([]);
    await w.changes.reject(w.admin, { actionId: card!.id });
  }
}, 60_000);

test("another AI tool's key prepares a change, the person approves it, and revoking the key drops what still waits", async () => {
  const keys = createStaffKeys({ collection: w.c as any, client: w.domain.client, account: w.domain.account }), { key: made, secret } = await keys.operator.issue({ email: w.admin.email, label: "Claude Code", scope: "real", prepareChanges: true });
  const key = (await keys.resolve(secret))!;
  expect(await w.changes.prepare(key, { action: "change_program_settings", params: { taking_applications: false } })).toMatchObject({ status: "waiting_for_approval" });
  await w.changes.prepare(key, { action: "set_applicant_data_deletion", params: { days: 45 } });
  const cards = await w.changes.cards({ conversationId: `SASC-tool-${made.id}` });
  expect(cards.map(card => [card.from, card.status])).toEqual([["Claude Code", "proposed"], ["Claude Code", "proposed"]]);
  expect((await w.changes.approve(w.admin, { actionId: cards[0]!.id, version: cards[0]!.version })).action.status).toBe("executed");
  await keys.operator.revoke({ id: made.id });
  expect((await w.changes.cards({ conversationId: `SASC-tool-${made.id}` })).map(card => card.status)).toEqual(["executed"]);
  await w.make("change_program_settings", { taking_applications: true });
}, 60_000);

test("erasing removes the person, the card and nobody else", async () => {
  const { done } = await w.make("erase_applicant", { application_id: id("gone") });
  expect(done).toMatchObject({ status: "executed", outcome: expect.stringContaining("except the staff log") });
  const left = JSON.stringify([...(await w.dump())].map(([name, rows]) => [name, [...rows]]));
  for (const trace of [id("gone"), "gita.gone@example.com", "Gita Gone"]) expect(left).not.toContain(trace);
  expect(await w.c("staff_assistant_actions").countDocuments({ people: id("gone") } as any)).toBe(0);
  expect(left).toContain(id("stays"));
  const audit = await w.c("staff_audit").find({ targetId: id("gone") } as any).toArray() as any[];
  expect(audit.map(row => row.action).sort()).toEqual(["applicant.erased", "staffAssistant.change"]);
  expect(JSON.stringify(audit)).not.toMatch(/Gita|gita/);
}, 60_000);

test("Test mode changes no staff, settings or real person", async () => {
  const before = await w.dump(), through: string[] = [];
  const attempts: [string, Record<string, unknown>][] = [
    ["invite_staff", { name: "X", email: "x@example.com", role: "Mentor" }], ["resend_staff_invite", { email: "noor.new@example.com" }], ["change_staff_access", { email: "bina.admin@example.com", disabled: true }], ["create_staff_role", { name: "Y", permissions: ["overview.read"] }], ["change_staff_role", { role: "Viewer", new_name: "Z" }],
    ["change_program_settings", { taking_applications: false }], ["change_notification_settings", { weekly_digest: true }], ["set_scoring_criteria", { criteria: [{ label: "A", weight: 1 }] }], ["set_onboarding_documents", { documents: [] }], ["set_applicant_data_deletion", { days: 30 }], ["set_activity_history_days", { days: 7 }],
    ["change_portal_assistant_settings", { available_to: "off" }], ["link_agent_key", { key_id: "AGK-1", connection_id: "PRC-1" }], ["delete_test_account", { application_id: id("stays") }], ["erase_applicant", { application_id: id("stays") }],
  ];
  // Test applications are made in Test mode only.
  expect([...attempts.map(([action]) => action), "submit_test_application"].sort()).toEqual(Object.keys(SENSITIVE_CHANGES).sort());
  for (const [action, params] of attempts) await w.changes.prepare(w.key("test"), { action, params }).then(() => through.push(action), error => { if (error.code !== "TEST_SCOPE") through.push(`${action} ${error.code}: ${error.message}`); });
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
});

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = async (action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
  expect(await refused("change_staff_access", { email: w.admin.email, disabled: true })).toMatch(/your own account/);
  expect(await refused("change_staff_access", { email: "bina.admin@example.com", role: "Admin" })).toMatch(/Nothing to change/);
  expect(await refused("change_staff_access", { email: "nobody@example.com", role: "Admin" })).toMatch(/^NOT_FOUND/);
  expect(await refused("invite_staff", { name: "B", email: "bina.admin@example.com", role: "Viewer" })).toMatch(/already an account/);
  expect(await refused("invite_staff", { name: "B", email: "b@example.com", role: "Boss" })).toMatch(/no staff role "Boss"/);
  expect(await refused("resend_staff_invite", { email: "bina.admin@example.com" })).toMatch(/already set a password/);
  expect(await refused("change_staff_role", { role: "Admin", new_name: "Boss" })).toMatch(/Admin role can't be changed/);
  expect(await refused("create_staff_role", { name: "Q", permissions: ["staff.manage"] })).toMatch(/can't be given to a role/);
  expect(await refused("change_program_settings", {})).toMatch(/Say what to change/);
  expect(await refused("change_program_settings", { deadline: "2020-01-01T00:00:00Z" })).toMatch(/in the future/);
  expect(await refused("set_applicant_data_deletion", {})).toMatch(/number of days/);
  expect(await refused("erase_applicant", { application_id: id("active") })).toMatch(/still running/);
  expect(await refused("submit_test_application", { name: "Pat", email: "p@example.test", role_id: "software-engineer", schedule: "part_time" })).toMatch(/Turn on Test mode/);
  expect(await refused("delete_test_account", { application_id: id("stays") })).toMatch(/real application|Test/);
});

test("the further lookups show what they keep, nothing private, and change nothing", async () => {
  const spare = await w.applicant("Tara Trial", { test: true });
  // Rows only the AI reviewer writes, and a checklist an earlier sample emptied.
  const at = new Date();
  await w.c("ai_reviews").insertMany([
    { _id: id("stays"), status: "queued", step: "Reading", startedAt: at, leaseUntil: new Date(Date.now() + 60_000), nextAttemptAt: at },
    { _id: id("active"), status: "queued", leaseUntil: null, attempts: 1, nextAttemptAt: at },
    { _id: "OL-done", status: "manual", startedAt: at, completedAt: at, outcome: { score: 71, recommendation: "Maybe", reason: "The AI review failed: vendor account 12" } },
  ] as any);
  await w.c("settings").updateOne({ _id: "program" } as any, { $set: { onboardingDocuments: [{ id: "id", label: "ID proof", required: true }] } });
  await w.domain.execute("settings.update", { patch: { programName: "Practice Program" } }, w.admin, "settings-cache-refresh");
  expect(await checkLookups(w, [
    { lookup: "staff", shows: () => ["Noor New", "viewer"] }, { lookup: "staff_roles", shows: () => ["Coordinators"] }, { lookup: "activity_log", params: () => ({ area: "staff" }), shows: () => ["staff.invited", "a staff or intern account"] }, { lookup: "program_settings", shows: () => ["Curiosity"], hides: () => ["Sam Stays"] },
    { lookup: "program_settings", test: true }, { lookup: "activity_settings" }, { lookup: "portal_assistant" }, { lookup: "agent_keys", shows: () => ["Engineer agent"], hides: () => ["9876"] },
    { lookup: "test_accounts", shows: () => [spare.application], hides: () => ["Sam Stays"] }, { lookup: "test_accounts", test: true, shows: () => [spare.application] }, { lookup: "ai_review_queue", hides: () => ["vendor account"] },
  ], UNSEEN)).toEqual([]);
  expect(Object.keys(SENSITIVE_LOOKUPS)).toHaveLength(9);
});
const other = "only in entries of other areas", offer = "needs an accepted offer";
const UNSEEN: Record<string, string> = Object.fromEntries([...["title", "status", "count", "batch", "from", "to", "label", "change", "result"].map(name => [`activity_log items.*.detail.${name}`, other]), ...["startOn", "endOn"].map(name => [`test_accounts items.*.internship.${name}`, offer])]);
