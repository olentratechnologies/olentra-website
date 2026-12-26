import { afterAll, beforeAll, expect, test } from "bun:test";
import { MESSAGE_CHANGES } from "../../src/modules/staff-access/writes/content-messages";
import { PAGE_CHANGES } from "../../src/modules/staff-access/writes/content-pages";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** Messages, emails, templates, handbooks, learning links, the careers page and images, each change run for real on the practice portal. */
let w: World;
const people: Record<string, { application: string; name: string; email: string; intern?: string }> = {};
const id = (name: string) => people[name]!.application;
const row = (collection: string, _id: string) => w.c(collection).findOne({ _id } as any) as Promise<any>;
let request = 0;
const key = () => `content-test-key-${String(++request).padStart(6, "0")}`;
const admin = (method: string, params: Record<string, unknown> = {}) => w.domain.execute(method, params, w.admin, key());
const WORK = `MED-${crypto.randomUUID()}`, BANNER = `MED-${crypto.randomUUID()}`, ASHA = `MED-${crypto.randomUUID()}`;
const image = (_id: string, alt: string, over: Record<string, unknown> = {}) => ({ _id, type: "image/webp", width: 800, height: 600, sha256: alt, variants: [], alt, caption: "", kind: "image", visibility: "private", createdAt: new Date("2026-12-20T06:00:00Z"), createdBy: "ACC-admin", createdByName: "Asha Admin", ...over });
const newest = async (collection: string, filter: Record<string, unknown>) => (await w.c(collection).find(filter as any).sort({ createdAt: -1 }).limit(1).toArray())[0] as any;
/** A failed email, as the outbox and the email log keep it. */
async function failed(name: string, to: string, applicationId: string) {
  const at = new Date();
  await w.c("outbox").insertOne({ _id: `MAIL-${name}`, type: "applicationConfirmation", payload: { applicationId }, status: "failed", attempts: 8, lastError: "Mailbox full", createdAt: at } as any);
  await w.c("email_log").insertOne({ _id: `MAIL-${name}`, applicationId, to, label: "Application received", kind: "Application received", source: "outbox", status: "failed", error: "Mailbox full", at } as any);
}

beforeAll(async () => {
  w = await createWorld("content");
  for (const name of ["Meera Nair", "Dev Rao"]) people[name] = await w.applicant(name);
  people["Zed Two"] = await w.applicant("Zed Two", { batch: "Batch 2", schedule: "part_time" });
  people.selected = await w.applicant("Sana Mir", { status: "Selected" });
  for (const name of ["Jaya Iyer", "Ravi Sen"]) people[name] = await w.intern(name);
  people.dropped = await w.intern("Drew Gone", { intern: { status: "Dropped" } });
  people.tester = await w.intern("Tess Trial", { application: { test: true } });
  await w.c("notifications").insertMany([1, 2].map(n => ({ _id: `NTF-${n}`, recipientRole: "company", createdOn: `2026-12-20T06:0${n}:00.000Z`, title: `New application ${n}`, body: "Someone applied.", href: "/intern/dashboard", applicationId: id("Meera Nair") })) as any);
  await failed("one", people["Meera Nair"]!.email, id("Meera Nair"));
  await failed("two", people["Dev Rao"]!.email, id("Dev Rao"));
  await failed("test", people.tester!.email, id("tester"));
  w.domain.configureMedia({ store: { put: async () => {}, get: async () => { throw new Error("not read here"); }, remove: async () => {} } as any, secret: "x".repeat(32) });
  await w.c("media").insertMany([image(WORK, "Interns at work"), image(BANNER, "Old banner", { caption: "2025" }), image(ASHA, "Asha smiling", { kind: "person", consent: { subjectName: "Asha", method: "Signed consent form", notes: "", recordedAt: "2026-12-20T06:00:00.000Z", recordedBy: "Asha Admin" } })] as any);
}, 60_000);
afterAll(() => w?.close(), 60_000);

const messages: Sample[] = [
  { action: "send_portal_message", input: () => ({ application_id: id("Jaya Iyer"), subject: "Welcome", message: "Hello Jaya.\nSee you Monday." }), card: ["Jaya Iyer (jaya.iyer@example.com)", "See you Monday.", "No email"], after: async () => expect(await w.c("notifications").countDocuments({ applicationId: id("Jaya Iyer") })).toBe(1) },
  { action: "send_portal_message", input: () => ({ application_id: id("Meera Nair"), subject: "Hi", message: "Early note" }), card: ["the portal opens at Selected"] },
  { action: "send_portal_message", input: () => ({ application_id: id("tester"), subject: "Hi", message: "Test note" }), test: true },
  // The one who dropped out is still at Joined, and the portal announces to everyone at Joined.
  { action: "send_announcement", input: () => ({ subject: "Holiday", message: "We're closed on Friday." }), card: ["All interns, 3 now", "We're closed on Friday."], after: (_w, outcome) => expect(outcome).toBe("The announcement was posted to 3 interns.") },
  { action: "send_announcement", input: () => ({ role_id: "software-engineer", subject: "Repo rules", message: "Read them." }), card: ["Software Engineer Intern interns"] },
  { action: "send_announcement", input: () => ({ subject: "Trial", message: "Only test people." }), test: true, card: ["All test interns, 1 now"] },
  { action: "mark_notifications_read", input: () => ({ notification_ids: ["NTF-1"] }), after: async (_w, outcome) => { expect(outcome).toContain("New application 1"); expect(await w.c("notification_reads").countDocuments({})).toBe(1); } },
  { action: "email_people", input: () => ({ application_ids: [id("Meera Nair")], email_addresses: ["friend@example.com"], subject: "A question", message: "Dear all,\nare you free?" }), emails: 2, card: ["Meera Nair (meera.nair@example.com)", "friend@example.com", "are you free?", "2 emails"] },
  { action: "email_people", input: () => ({ application_ids: [id("tester")], subject: "Trial", message: "Test only" }), test: true, emails: 1 },
  { action: "email_group", input: () => ({ batch: "batch 1", statuses: ["Joined"], subject: "Monday", message: "We start at ten." }), emails: 2, card: ["Batch 1: Joined 2", "Jaya Iyer", "Ravi Sen"], after: (_w, outcome) => expect(outcome).toStartWith("2 emails queued") },
  { action: "email_application_invites", input: () => ({ people: [{ email: "new.one@example.com", name: "Nia One" }, { email: people["Dev Rao"]!.email }], valid_days: 7 }), emails: 1, card: ["Nia One (new.one@example.com)", "7 days", "Already applied, so skipped: dev.rao@example.com"], after: (_w, outcome) => expect(outcome).toBe("1 invitation queued. 1 skipped, because they already applied.") },
  { action: "create_application_invite", input: () => ({ email: "new.two@example.com", name: "Theo Two", valid_days: 14 }), card: ["Theo Two (new.two@example.com)", "None."], given: ({ link }) => { expect(link.url).toMatch(/^http/); w.bag.inviteUrl = link.url; }, after: async (_w, outcome) => { expect(outcome).not.toContain("http"); w.bag.invite = (await w.c("applicant_invites").findOne({ email: "new.two@example.com" }) as any)._id; } },
  { action: "renew_invite_link", input: () => ({ invite_id: w.bag.invite }), card: ["Theo Two (new.two@example.com)", "stops working"], given: ({ link }) => { expect(link.url).toMatch(/^http/); expect(link.url).not.toBe(w.bag.inviteUrl); } },
  { action: "revoke_application_invite", input: () => ({ invite_id: w.bag.invite }), card: ["Works until"], after: async () => expect((await row("applicant_invites", w.bag.invite)).revokedAt).toBeTruthy() },
  { action: "retry_failed_emails", input: () => ({ to: [people["Meera Nair"]!.email] }), card: ["Application received, to meera.nair@example.com (failed: Mailbox full)"], after: async () => { expect((await row("outbox", "MAIL-one")).status).toBe("pending"); expect((await row("outbox", "MAIL-two")).status).toBe("failed"); } },
  { action: "retry_failed_emails", input: () => ({ all_failed: true }), card: ["dev.rao@example.com"], after: async () => expect((await row("outbox", "MAIL-test")).status).toBe("failed") },
  { action: "save_message_template", input: () => ({ name: "First call", subject: "A call", message: "Hi {firstName}, can we talk?" }), after: async () => { w.bag.template = (await admin("template.list")).find((item: any) => item.name === "First call").id; } },
  { action: "save_message_template", input: () => ({ template_id: w.bag.template, subject: "A short call" }), card: ["Subject: now", "A short call"], after: async () => expect((await admin("template.list")).find((item: any) => item.id === w.bag.template)).toMatchObject({ name: "First call", subject: "A short call", body: "Hi {firstName}, can we talk?" }) },
  { action: "delete_message_template", input: () => ({ template_id: w.bag.template }), card: ["can we talk?"], after: async () => expect((await admin("template.list")).some((item: any) => item.id === w.bag.template)).toBe(false) },
  { action: "edit_automated_email", input: () => ({ email_id: "public-assignment-sent", subject: "Your task: {assignmentTitle}", text_changes: [{ find: "Good luck!", replace_with: "All the best!" }] }), card: ["Good luck!", "All the best!", "Subject: becomes"], after: async () => expect((await admin("automatedEmail.list")).find((item: any) => item.id === "public-assignment-sent")).toMatchObject({ customized: true, subject: "Your task: {assignmentTitle}" }) },
  { action: "reset_automated_email", input: () => ({ email_id: "public-assignment-sent" }), card: ["Your task: {assignmentTitle}"], after: async () => expect((await admin("automatedEmail.list")).find((item: any) => item.id === "public-assignment-sent").customized).toBe(false) },
];

const book = () => row("handbooks", w.bag.book);
const careers = () => admin("program.careers.get");
const pages: Sample[] = [
  { action: "create_handbook", input: () => ({ title: "Working here", summary: "The basics", text: "# Hours\n\nWe start at ten.", batches: ["batch 1"] }), card: ["Batch 1", "We start at ten.", "work is locked"], after: async (_w, outcome) => { w.bag.book = outcome.match(/\((HBK-[^)]+)\)/)![1]; expect((await book()).audience.batches).toEqual(["Batch 1"]); } },
  // Jaya, Ravi and the test intern: the portal's own publish includes test accounts, and so does the card.
  { action: "publish_handbook", input: () => ({ handbook_id: w.bag.book }), emails: 3, card: ["Never published", "3 handbook emails", "1 of them to test accounts", "We start at ten."], after: async (_w, outcome) => expect(outcome).toContain("version 1 is published. 3 interns emailed.") },
  { action: "edit_handbook", input: () => ({ handbook_id: w.bag.book, text_changes: [{ find: "at ten", replace_with: "at nine" }], add_at_end: "## Leave\n\nAsk your mentor." }), card: ["at ten", "at nine", "Ask your mentor.", "keep seeing the published text"], after: async () => { const { handbook } = await admin("handbook.get", { id: w.bag.book }); expect(handbook.body).toBe("# Hours\n\nWe start at nine.\n\n## Leave\n\nAsk your mentor."); expect(handbook.hasDraftChanges).toBe(true); } },
  { action: "publish_handbook", input: () => ({ handbook_id: w.bag.book, what_changed: "New hours" }), card: ["a minor change", "New hours", "None"], after: async (_w, outcome) => expect(outcome).toContain("Nobody was emailed.") },
  { action: "remind_people_about_handbook", input: () => ({ handbook_id: w.bag.book, application_ids: [id("Jaya Iyer")] }), emails: 1, card: ["Jaya Iyer (jaya.iyer@example.com)", "Working here"] },
  { action: "remind_everyone_about_handbook", input: () => ({ handbook_id: w.bag.book }), emails: 1, card: ["Ravi Sen", "Left out: 1 person"], after: (_w, outcome) => expect(outcome).toBe("1 reminder queued.") },
  { action: "remind_people_about_handbook", input: () => ({ handbook_id: w.bag.book, application_ids: [id("tester")] }), test: true, emails: 1 },
  { action: "change_handbook_audience", input: async () => { people.late = await w.intern("Lena Late", { application: { batch: "Batch 2" }, intern: { batch: "Batch 2" } }); return { handbook_id: w.bag.book, batches: [], lock_work: false }; }, emails: 1, card: ["Every batch", "work isn't locked", "1 handbook email and 1 portal notification"], after: async () => expect((await book()).lockWork).toBe(false) },
  { action: "archive_handbook", input: () => ({ handbook_id: w.bag.book }), after: async () => expect((await book()).status).toBe("Archived") },
  { action: "restore_handbook", input: () => ({ handbook_id: w.bag.book }), card: ["Published, version 2"], after: async () => expect((await book()).status).toBe("Published") },
  { action: "copy_handbook_for_schedule", input: () => ({ handbook_id: w.bag.book, schedule: "part_time" }), card: ["then only for Full-time"], after: (_w, outcome) => { w.bag.copy = outcome.match(/\((HBK-[^)]+)\)/)![1]; } },
  { action: "delete_handbook", input: () => ({ handbook_id: w.bag.copy }), after: async () => expect(await row("handbooks", w.bag.copy)).toBeNull() },
  { action: "save_learning_link", input: () => ({ title: "Git basics", url: "https://example.com/git", kind: "course", minutes: 30 }), card: ["https://example.com/git", "Every role"], after: async () => { w.bag.link = (await w.c("resources").findOne({ title: "Git basics" }) as any)._id; } },
  { action: "save_learning_link", input: () => ({ resource_id: w.bag.link, minutes: 45, role_ids: ["software-engineer"] }), card: ["Minutes: now", "45"], after: async () => expect(await row("resources", w.bag.link)).toMatchObject({ title: "Git basics", type: "course", minutes: 45, programIds: ["software-engineer"] }) },
  { action: "delete_learning_link", input: () => ({ resource_id: w.bag.link }), card: ["Nobody has finished it"], after: async () => expect(await row("resources", w.bag.link)).toBeNull() },
  { action: "edit_careers_page", input: () => ({ top: { tagline: "Learn by building" }, set_questions: [{ question: "Is it remote?", answer: "Yes, fully." }], why: { items: [{ line_1: "Real work", line_2: "from day one" }] } }), card: ["Learn by building", "Is it remote?", "Real work", "only after it's published"], after: async () => { const page = await careers(); expect(page.draft.hero.tagline).toBe("Learn by building"); expect(page.published.hero.tagline).not.toBe("Learn by building"); expect(page.draft.faq.items.at(-1)).toMatchObject({ question: "Is it remote?" }); } },
  { action: "publish_careers_page", input: () => ({ what_changed: "New tagline" }), card: ["Learn by building", "New tagline"], after: async (_w, outcome) => { expect(outcome).toBe("The careers page is live as revision 2."); expect((await careers()).published.hero.tagline).toBe("Learn by building"); } },
  { action: "edit_careers_page", input: () => ({ remove_questions: ["is it remote?"], roles_heading: { title: "Pick a role" } }), card: ["Question removed", "Pick a role"] },
  { action: "discard_careers_changes", input: () => ({}), card: ["Pick a role"], after: async () => expect((await careers()).hasUnpublishedChanges).toBe(false) },
  { action: "restore_careers_page", input: () => ({ revision: 1 }), card: ["Learn by building"], after: async () => expect((await careers()).draft.hero.tagline).not.toBe("Learn by building") },
  { action: "add_image", file: { id: "MED-00000000-0000-4000-8000-00000000abcd" }, card: ["Team at the offsite", "Ravi Das. Consent: Signed consent form", "Staff only"],
    // What the browser's upload leaves in the library before the card runs.
    input: async () => { await w.c("media").insertOne({ _id: "MED-00000000-0000-4000-8000-00000000abcd", alt: "Just added from the assistant", caption: "", kind: "image", consent: null, visibility: "private", variants: [], createdAt: new Date() } as any); return { description: "Team at the offsite", caption: "Goa", shows_a_person: true, person_name: "Ravi Das", consent_given_by: "Signed consent form" }; },
    after: async (_w, outcome) => { expect(outcome).toContain("MED-00000000-0000-4000-8000-00000000abcd"); expect(await row("media", "MED-00000000-0000-4000-8000-00000000abcd")).toMatchObject({ alt: "Team at the offsite", caption: "Goa", kind: "person", visibility: "private", consent: { subjectName: "Ravi Das", method: "Signed consent form" } }); } },
  { action: "edit_image_details", input: () => ({ image_id: WORK, description: "Two interns at a desk", shows_a_person: true, person_name: "Jaya Iyer", consent_given_by: "Written consent by email" }), card: ["Interns at work", "Two interns at a desk", "Written consent by email"], after: async () => expect(await row("media", WORK)).toMatchObject({ kind: "person", alt: "Two interns at a desk" }) },
  { action: "delete_image", input: () => ({ image_id: BANNER }), card: ["Old banner", "Nothing"], after: async () => expect(await w.c("media").countDocuments({ _id: BANNER, deletedAt: { $exists: false } } as any)).toBe(0) },
];
const samples = [...messages, ...pages], TABLE = { ...MESSAGE_CHANGES, ...PAGE_CHANGES };

test("every change does what its card says, and queues the emails the card promises", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(TABLE).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
}, 120_000);

const code = (scope: "real" | "test", action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(scope), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
test("Test mode reaches no real person and no shared page, and a real chat no test account", async () => {
  const before = await w.dump(), real = id("Jaya Iyer"), through: string[] = [], handbook_id = w.bag.book;
  const attempts: [string, Record<string, unknown>][] = [
    ["send_portal_message", { application_id: real, subject: "x", message: "x" }], ["email_people", { application_ids: [real], subject: "x", message: "x" }], ["email_people", { application_ids: [id("tester")], email_addresses: ["jaya.iyer@example.com"], subject: "x", message: "x" }],
    ["remind_people_about_handbook", { handbook_id, application_ids: [real] }], ["mark_notifications_read", { notification_ids: ["NTF-2"] }], ["renew_invite_link", { invite_id: w.bag.invite }], ["email_application_invites", { people: [{ email: "a@example.com" }], valid_days: 7 }], ["create_application_invite", { email: "a@example.com", valid_days: 7 }], ["revoke_application_invite", { invite_id: w.bag.invite }], ["retry_failed_emails", { all_failed: true }],
    ["save_message_template", { name: "x", subject: "x", message: "x" }], ["delete_message_template", { template_id: w.bag.template }], ["edit_automated_email", { email_id: "public-assignment-sent", subject: "x" }], ["reset_automated_email", { email_id: "public-assignment-sent" }],
    ["create_handbook", { title: "x", text: "x" }], ["edit_handbook", { handbook_id, title: "x" }], ["change_handbook_audience", { handbook_id, lock_work: true }], ["publish_handbook", { handbook_id, important: true }], ["archive_handbook", { handbook_id }], ["restore_handbook", { handbook_id }], ["copy_handbook_for_schedule", { handbook_id, schedule: "part_time" }], ["delete_handbook", { handbook_id }],
    ["save_learning_link", { title: "x", url: "https://example.com" }], ["delete_learning_link", { resource_id: w.bag.link }], ["edit_careers_page", { top: { title: "x" } }], ["publish_careers_page", {}], ["discard_careers_changes", {}], ["restore_careers_page", { revision: 2 }], ["add_image", { description: "x", shows_a_person: false }], ["edit_image_details", { image_id: ASHA, caption: "x" }], ["delete_image", { image_id: ASHA }],
  ];
  for (const [action, params] of attempts) { const answer = await code("test", action, params); if (!answer.startsWith("TEST_SCOPE")) through.push(`${action}: ${answer}`); }
  // A group is chosen by the chat's own side, so a real batch comes out as its test people, or nobody.
  for (const [action, params] of [["email_group", { batch: "Batch 1", statuses: ["Joined"], subject: "x", message: "x" }], ["remind_everyone_about_handbook", { handbook_id }], ["send_announcement", { subject: "x", message: "x" }]] as const) {
    const turnId = crypto.randomUUID(), answer = await w.changes.prepare(w.key("test", turnId), { action, params }).then(() => "card", error => String(error.message)), text = JSON.stringify(await w.changes.cards({ turnId }));
    if (/jaya|ravi/i.test(answer + text)) through.push(`${action} names a real person`);
  }
  const tester = id("tester");
  for (const [action, params] of [["send_portal_message", { application_id: tester, subject: "x", message: "x" }], ["email_people", { application_ids: [tester], subject: "x", message: "x" }], ["email_people", { email_addresses: [people.tester!.email], subject: "x", message: "x" }], ["remind_people_about_handbook", { handbook_id, application_ids: [tester] }]] as const) { const answer = await code("real", action, params); if (!answer.startsWith("TEST_SCOPE")) through.push(`${action} on a test account: ${answer}`); }
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
});

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = (action: string, params: Record<string, unknown>) => code("real", action, params);
  expect(await refused("email_people", { subject: "x", message: "x" })).toMatch(/Say who to email/);
  expect(await refused("email_people", { email_addresses: ["a@example.com"], subject: "Hi {firstName}", message: "x" })).toMatch(/\{firstName\} would arrive as it is/);
  expect(await refused("email_group", { statuses: ["Joined"], subject: "x", message: "x" })).toMatch(/Name a batch/);
  expect(await refused("email_group", { batch: "Batch 9", statuses: ["Joined"], subject: "x", message: "x" })).toMatch(/There is no batch "Batch 9"/);
  expect(await refused("email_application_invites", { people: [{ email: people["Dev Rao"]!.email }], valid_days: 7 })).toMatch(/already applied/);
  expect(await refused("create_application_invite", { email: "a@example.com", valid_days: 5 })).toMatch(/3, 7, 14 or 30/);
  expect(await refused("revoke_application_invite", { invite_id: w.bag.invite })).toMatch(/revoked already/);
  expect(await refused("renew_invite_link", { invite_id: w.bag.invite })).toMatch(/was revoked/);
  expect(await refused("retry_failed_emails", { to: ["nobody@example.com"] })).toMatch(/No failed email/);
  expect(await refused("edit_automated_email", { email_id: "public-assignment-sent", message: "Hello {salary}" })).toMatch(/INVALID_REQUEST/);
  expect(await refused("edit_automated_email", { email_id: "public-assignment-sent", text_changes: [{ find: "no such words" }] })).toMatch(/appears nowhere/);
  expect(await refused("delete_handbook", { handbook_id: w.bag.book })).toMatch(/Archive it instead/);
  expect(await refused("publish_handbook", { handbook_id: w.bag.book })).toMatch(/Nothing has changed since version 2/);
  expect(await refused("remind_people_about_handbook", { handbook_id: w.bag.book, application_ids: [id("Meera Nair")] })).toMatch(/isn't in the audience/);
  expect(await refused("save_learning_link", { title: "Only a title" })).toMatch(/title and a url/);
  expect(await refused("add_image", { description: "Ravi", shows_a_person: true })).toMatch(/how they agreed/);
  expect(await refused("add_image", { description: "A desk", shows_a_person: false, person_name: "Ravi" })).toMatch(/only recorded for a photo of a person/);
  expect(await refused("edit_image_details", { image_id: WORK, person_name: "" })).toMatch(/INVALID_REQUEST|CONFLICT/);
  expect(await refused("mark_notifications_read", { notification_ids: ["NTF-1"] })).toMatch(/read already/);
});

test("the further lookups show what they keep, nothing private, and change nothing", async () => {
  w.bag.campaign = (await newest("custom_email_campaigns", { createdBy: "ACC-admin" }))?._id;
  const none = "nothing was delivered or failed here: no mail server runs";
  expect(await checkLookups(w, [
    { lookup: "portal_messages", params: () => ({ applicationId: id("Jaya Iyer") }), shows: () => ["See you Monday."] }, { lookup: "portal_messages", params: () => ({ applicationId: id("tester") }), test: true, shows: () => ["Test note"] },
    { lookup: "notifications", shows: () => ["New application 2"] }, { lookup: "latest_custom_email", shows: () => ["campaignId"] },
    { lookup: "custom_email_status", params: () => ({ campaignId: w.bag.campaign }) }, { lookup: "automated_emails", shows: () => ["public-assignment-sent"] }, { lookup: "automated_emails", test: true },
    { lookup: "careers_page", shows: () => ["New tagline"] }, { lookup: "image_library", shows: () => ["Two interns at a desk", "Signed consent form"], hides: () => ["Old banner"] }, { lookup: "application_invites", shows: () => ["new.one@example.com", "revoked"] }, { lookup: "application_invites", params: () => ({ search: "theo" }), hides: () => ["new.one@example.com"] },
  ], {
    ...Object.fromEntries(["latest_custom_email", "custom_email_status"].flatMap(name => ["lastError", "nextRetryAt"].map(field => [`${name} ${field}`, none]))),
    "image_library items.*.usedBy.*.name": "no page uses an image here", "image_library items.*.usedBy.*.published": "same",
  })).toEqual([]);
  // The invite's link never leaves, whoever asks.
  expect(JSON.stringify(await w.lookUp("application_invites"))).not.toContain("http");
});
