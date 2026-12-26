import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addCivilDays, endOfDayIst, formatDeadline } from "../../src/modules/programs/offer-policy.mjs";
import { civilToday, displayDate } from "../../src/modules/programs/schedule.mjs";
import { OFFER_LOOKUPS } from "../../src/modules/staff-access/lookups/offers";
import { OFFER_CHANGES } from "../../src/modules/staff-access/writes/offers";
import { DEFAULT_MESSAGES } from "../../src/modules/staff-access/writes/offers-send";
import { changed, checkLookups, checkSamples, createWorld, type Sample, type World } from "./staff-changes/world";

/** Interviews, offers, onboarding, certificates, Quidlo and stories, each change run for real on the practice portal. */
let w: World;
const people: Record<string, { application: string; name: string; email: string; intern?: string }> = {};
const id = (name: string) => people[name]!.application, ids = (...list: string[]) => list.map(id);
const one = (collection: string, name: string) => w.c(collection).findOne({ applicationId: id(name) } as any) as Promise<any>;
const app = (name: string) => w.c("applications").findOne({ _id: id(name) } as any) as Promise<any>;
const today = civilToday(), day = (days: number) => addCivilDays(today, days), LINK = "https://meet.example.com/abc-def";
let request = 0;
const key = () => `offers-test-key-${String(++request).padStart(6, "0")}`;

/** A stand-in for Quidlo: remembers what it was asked, and who is in the workspace. */
const quidlo = {
  workspace: "practice", users: [{ id: 1, email: "owner@example.com", name: "Owner", role: "owner", status: "approved" }], asked: [] as string[],
  async listUsers() { return quidlo.users.map(user => ({ ...user })); },
  async invite(emails: string[]) {
    quidlo.asked.push(`invite ${emails.join(" ")}`);
    return emails.map(email => {
      if (email.startsWith("bad")) return { email, userId: null, ok: false };
      const user = { id: quidlo.users.length + 10, email, name: "", role: "employee", status: "invited" };
      quidlo.users.push(user);
      return { email, userId: user.id, ok: true };
    });
  },
  async resend(userId: number) { quidlo.asked.push(`resend ${userId}`); },
  async remove(userId: number) { quidlo.asked.push(`remove ${userId}`); quidlo.users = quidlo.users.filter(user => user.id !== userId); },
};

/** The person themselves, for the steps only they can take. */
const self = (name: string): any => ({ id: `ACC-${id(name)}`, role: "intern", name, email: people[name]!.email, applicationId: id(name), sessionVersion: 1 });
async function offer(name: string, startOn = day(20), more: Record<string, unknown> = {}) {
  const preview = await w.domain.execute("offer.preview", { applicationId: id(name), startOn, expiresInDays: 7, ...more }, w.admin, "");
  await w.domain.execute("offer.send", { applicationId: id(name), startOn, endOn: preview.endOn, configRevision: preview.configRevision, expiresInDays: 7, stipend: 500, message: "Hello", ...more }, w.admin, key());
}
async function accepted(name: string, startOn = day(20)) {
  await offer(name, startOn);
  await w.domain.execute("offer.accept", { applicationId: id(name), version: 1 }, self(name), key());
}
const form = (name: string, status: string, documents: Record<string, unknown> = {}) => w.c("onboarding").updateOne({ applicationId: id(name) } as any, { $set: { status, documents, ...(status === "Submitted" ? { submittedOn: "2026-12-20T06:00:00.000Z" } : {}) }, $setOnInsert: { _id: `ONB-${id(name)}` } } as any, { upsert: true });
const file = (status = "Submitted") => ({ attachmentId: "FILE-1", name: "id.pdf", status, uploadedOn: "2026-12-20T06:00:00.000Z" });

beforeAll(async () => {
  w = await createWorld("offers", { quidlo: quidlo as any });
  await w.c("programs").updateOne({ _id: "software-engineer" } as any, { $set: { stipend: 1000 } });
  await w.domain.execute("settings.update", { patch: { durationSpec: { quantity: 2, unit: "months" }, onboardingDocuments: [{ id: "id-proof", label: "ID proof", required: true }] } }, w.admin, key());
  const add = async (name: string, over: Record<string, unknown> = {}) => { people[name] = await w.applicant(name, over); };
  await add("Meera Nair", { status: "Shortlisted" });
  for (const name of ["Dev Rao", "Kabir Shah", "Lina Paul", "Omar Khan", "Rhea Sen", "Vik Jain", "Nila Das", "Paul Roy", "Sana Mir", "Uma Bose", "Yash Goel"]) await add(name, { status: "Selected" });
  await add("Ira Dutt", { status: "Under Review", schedule: "part_time" });
  await add("Asha Lal", { status: "Applied" });
  await add("Tess Trial", { status: "Selected", test: true });
  await add("Theo Trial", { status: "Shortlisted", test: true });
  people["Jaya Iyer"] = await w.intern("Jaya Iyer", { intern: { status: "Completed", endOn: "2026-12-20" } });
  people["Kiran Bal"] = await w.intern("Kiran Bal");
  for (const name of ["Vik Jain", "Nila Das", "Paul Roy", "Sana Mir"]) await accepted(name);
  await form("Vik Jain", "Submitted", { "id-proof": file() });
  await form("Nila Das", "Submitted", { "id-proof": file() });
}, 60_000);
afterAll(() => w?.close(), 60_000);

const samples: Sample[] = [
  // ---- Interviews ----
  { action: "schedule_interview", emails: 1, input: () => ({ application_id: id("Meera Nair"), starts_at: `${day(3)}T16:00:00+05:30`, meeting_url: LINK }), card: ["Meera Nair (meera.nair@example.com)", LINK, "4:00 PM IST"],
    after: async (_w, outcome) => { expect(await one("interviews", "Meera Nair")).toMatchObject({ status: "Scheduled", meetingUrl: LINK, scheduledAt: `${day(3)}T10:30:00.000Z` }); expect(outcome).not.toContain("http"); } },
  { action: "schedule_interview", emails: 1, input: () => ({ application_id: id("Meera Nair"), starts_at: `${day(4)}T16:00:00+05:30` }), card: ["Change Meera Nair's interview", "The same link as now"], after: async () => expect(await one("interviews", "Meera Nair")).toMatchObject({ meetingUrl: LINK, sequence: 2 }) },
  { action: "cancel_interview", emails: 1, input: () => ({ application_id: id("Meera Nair"), reason: "The interviewer is ill." }), card: ["The interviewer is ill."], after: async () => expect((await one("interviews", "Meera Nair")).status).toBe("Cancelled") },

  // ---- Offers ----
  { action: "send_offer", emails: 1, input: () => ({ application_id: id("Dev Rao"), kind: "formal", start_on: day(20), stipend: 700, open_for_days: 5, message: "Glad to have you, Dev." }),
    card: ["2 calendar months", displayDate(day(20)), "INR 700 / month", formatDeadline(endOfDayIst(day(5))), "Glad to have you, Dev.", "Full-time", "Software Engineer Intern"],
    after: async () => { const row = await one("offers", "Dev Rao"); expect(row).toMatchObject({ status: "Sent", stipend: 700, startOn: day(20), message: "Glad to have you, Dev.", expiresOn: endOfDayIst(day(5)) }); expect(row.route).toBeUndefined(); } },
  // Nothing said: the wizard's own choices, all on the card.
  { action: "send_offer", emails: 1, input: () => ({ application_id: id("Kabir Shah"), kind: "formal" }), card: ["start date, stipend, days to answer, welcome message", DEFAULT_MESSAGES.formal, "INR 1,000 / month", displayDate(day(4)), formatDeadline(endOfDayIst(day(1)))],
    after: async () => expect(await one("offers", "Kabir Shah")).toMatchObject({ startOn: day(4), stipend: 1000, expiresOn: endOfDayIst(day(1)), message: DEFAULT_MESSAGES.formal }) },
  { action: "send_offer", emails: 1, input: () => ({ application_id: id("Asha Lal"), kind: "instant", start_on: day(2), duration: { quantity: 6, unit: "weeks" }, duration_reason: "Exams in spring" }), card: ["6 weeks", "Exams in spring", "Now: Applied. Becomes: Selected", formatDeadline(endOfDayIst(day(2)))],
    after: async () => { expect((await app("Asha Lal")).status).toBe("Selected"); expect(await one("offers", "Asha Lal")).toMatchObject({ route: "instant", durationLabel: "6 weeks" }); } },
  { action: "send_offers_to_many", emails: 2, input: () => ({ application_ids: ids("Lina Paul", "Omar Khan"), kind: "formal", start_on: day(20), stipend: 0 }), card: ["Lina Paul, Omar Khan", "No stipend", formatDeadline(endOfDayIst(day(7)))],
    after: async (_w, outcome) => { expect((await one("offers", "Omar Khan")).status).toBe("Sent"); expect(outcome).toContain("2 people sent an offer."); } },
  { action: "enrol_directly", emails: 1, input: () => ({ application_ids: ids("Ira Dutt"), agreement_note: "Agreed on a call on 20 December" }), card: ["Agreed on a call on 20 December", "Now: Under Review. Becomes: Joined", "Part-time", DEFAULT_MESSAGES.direct, "can't be undone", displayDate(today)],
    after: async () => { expect((await app("Ira Dutt")).status).toBe("Joined"); expect(await one("interns", "Ira Dutt")).toMatchObject({ status: "Active", route: "direct", startOn: today }); } },
  { action: "enrol_directly", emails: 1, test: true, input: () => ({ application_ids: ids("Tess Trial"), agreement_note: "Agreed in person" }), after: async () => expect((await app("Tess Trial")).status).toBe("Joined") },
  { action: "remind_about_offer", emails: 1, input: () => ({ application_id: id("Dev Rao") }), card: [formatDeadline(endOfDayIst(day(5)))], after: async () => expect((await one("offers", "Dev Rao")).lastManualReminderAt).toBeTruthy() },
  { action: "set_offer_deadline", emails: 1, input: () => ({ application_id: id("Dev Rao"), respond_by: day(9) }), card: [formatDeadline(endOfDayIst(day(5))), formatDeadline(endOfDayIst(day(9)))], after: async () => expect((await one("offers", "Dev Rao")).expiresOn).toBe(endOfDayIst(day(9))) },
  { action: "tell_offer_expired", emails: 1, input: async () => { await w.c("offers").updateOne({ applicationId: id("Lina Paul") } as any, { $set: { expiresOn: "2026-12-01T18:29:59.000Z" } }); return { application_ids: ids("Lina Paul", "Omar Khan") }; }, card: ["Tell Lina Paul", "Left out: Omar Khan"], after: async () => expect((await one("offers", "Lina Paul")).expiredNoticeAt).toBeTruthy() },
  { action: "extend_offers", emails: 2, input: () => ({ application_ids: ids("Lina Paul", "Omar Khan", "Uma Bose") }), card: ["(expired)", formatDeadline(endOfDayIst(day(3))), formatDeadline(endOfDayIst(day(10))), "3 (the portal's default)", "Left out: Uma Bose"],
    after: async () => { expect((await one("offers", "Lina Paul")).expiresOn).toBe(endOfDayIst(day(3))); expect((await one("offers", "Omar Khan")).expiresOn).toBe(endOfDayIst(day(10))); } },
  { action: "revise_offer", emails: 1, input: () => ({ application_id: id("Paul Roy"), start_on: day(30), reason: "Exams end later." }), card: [displayDate(day(20)), displayDate(day(30)), "Exams end later.", "stays in effect", "INR 500 / month (stays the same)", "default of 7 days"],
    after: async () => expect(await one("offers", "Paul Roy")).toMatchObject({ status: "Accepted", startOn: day(20), pendingRevision: { startOn: day(30), stipend: 500 } }) },
  { action: "withdraw_offer_revision", emails: 1, input: () => ({ application_id: id("Paul Roy") }), card: [displayDate(day(30)), displayDate(day(20))], after: async () => expect((await one("offers", "Paul Roy")).pendingRevision).toBeUndefined() },
  { action: "revise_offer", emails: 1, input: () => ({ application_id: id("Dev Rao"), reason: "Shorter project.", duration: { quantity: 1, unit: "months" } }), card: ["1 calendar month", "replaces the offer"], after: async () => expect(await one("offers", "Dev Rao")).toMatchObject({ status: "Sent", currentVersion: 2, durationLabel: "1 calendar month" }) },

  // ---- Onboarding ----
  { action: "review_onboarding_document", input: () => ({ application_id: id("Vik Jain"), document: "id proof", decision: "Changes requested", note: "The photo is blurred." }), card: ["ID proof", "The photo is blurred."], after: async () => expect((await one("onboarding", "Vik Jain")).documents["id-proof"]).toMatchObject({ status: "Changes requested", note: "The photo is blurred." }) },
  { action: "review_onboarding_document", input: () => ({ application_id: id("Vik Jain"), document: "ID proof", decision: "Approved" }), after: async () => expect((await one("onboarding", "Vik Jain")).documents["id-proof"].status).toBe("Approved") },
  { action: "approve_onboarding", emails: 1, input: () => ({ application_id: id("Vik Jain") }), card: ["ID proof: Approved", "An active intern in Batch 1", "Submitted on"], after: async () => { expect((await app("Vik Jain")).status).toBe("Joined"); expect((await one("interns", "Vik Jain")).status).toBe("Active"); } },
  // Someone who joined directly, form never submitted: allowed, and the card says so.
  { action: "approve_onboarding", emails: 1, test: true, input: async () => { await form("Tess Trial", "Draft", { "id-proof": file("Approved") }); return { application_id: id("Tess Trial") }; }, card: ["still a draft: they haven't submitted it", "already an intern"], after: async () => expect((await one("onboarding", "Tess Trial")).status).toBe("Approved") },
  { action: "approve_onboarding_for_many", emails: 2, input: async () => { await form("Ira Dutt", "Draft", { "id-proof": file() }); return { application_ids: ids("Nila Das", "Ira Dutt", "Sana Mir") }; }, card: ["The onboarding form of Ira Dutt is still a draft", "2 documents nobody has approved yet: ID proof 2", "Left out: Sana Mir"],
    after: async (_w, outcome) => { expect((await app("Nila Das")).status).toBe("Joined"); expect((await one("onboarding", "Ira Dutt")).status).toBe("Approved"); expect(outcome).toBe("Onboarding approved for 2 people."); } },
  { action: "remind_about_onboarding", emails: 1, input: () => ({ application_id: id("Sana Mir") }), card: ["Not started"], after: async () => expect((await one("offers", "Sana Mir")).onboardingReminderAt).toBeTruthy() },
  { action: "remind_everyone_about_onboarding", emails: 1, input: () => ({ batch: "Batch 1" }), card: ["Paul Roy", "Batch 1", "1 more is left out"], after: async (_w, outcome) => { expect((await one("offers", "Paul Roy")).onboardingReminderAt).toBeTruthy(); expect(outcome).toBe("1 reminder on the way."); } },

  // ---- Certificates and stories ----
  { action: "issue_certificates", emails: 1, input: () => ({ application_ids: ids("Jaya Iyer") }), card: ["Jaya Iyer, Software Engineer Intern", displayDate(today)], after: async () => expect(await one("certificates", "Jaya Iyer")).toMatchObject({ recipient: "Jaya Iyer", status: "Issued", issuedOn: today }) },
  { action: "review_success_story", input: async () => { w.bag.story = (await w.domain.execute("story.submit", { quote: "I learned to ship real work with a kind team.", consent: true }, self("Jaya Iyer"), key())).id; return { story_id: w.bag.story, decision: "Approved" }; }, card: ["I learned to ship real work with a kind team.", "Jaya I.", "careers page is public"], after: async () => expect((await one("stories", "Jaya Iyer")).status).toBe("Approved") },
  { action: "set_story_photo", input: async () => { await w.c("media").insertMany([{ _id: "MED-00000000-0000-4000-8000-000000000001", kind: "person", alt: "Jaya at her desk", caption: "", consent: { subjectName: "Jaya Iyer", method: "email" } }, { _id: "MED-00000000-0000-4000-8000-000000000002", kind: "person", alt: "Somebody", consent: { subjectName: "" } }] as any); return { story_id: w.bag.story, photo: "jaya iyer" }; }, card: ["Jaya at her desk", "becomes public right away"], after: async () => expect((await one("stories", "Jaya Iyer")).photoId).toBe("MED-00000000-0000-4000-8000-000000000001") },
  { action: "set_story_photo", input: () => ({ story_id: w.bag.story, remove: true }), card: ["Take off the photo"], after: async () => expect((await one("stories", "Jaya Iyer")).photoId ?? null).toBeNull() },
  { action: "review_success_story", input: () => ({ story_id: w.bag.story, decision: "Rejected" }), card: ["On the careers page"], after: async () => expect((await one("stories", "Jaya Iyer")).status).toBe("Rejected") },

  // ---- Quidlo ----
  { action: "invite_to_quidlo", input: () => ({ application_ids: ids("Vik Jain", "Uma Bose") }), card: ["1 invitation, sent by Quidlo", "Left out: Uma Bose"], after: async (_w, outcome) => { expect(quidlo.asked).toEqual(["invite vik.jain@example.com"]); expect(outcome).toBe("Quidlo invited 1 person."); } },
  { action: "resend_quidlo_invitation", input: () => ({ application_id: id("Vik Jain") }), after: () => expect(quidlo.asked.at(-1)).toMatch(/^resend \d+$/) },
  { action: "invite_to_quidlo", input: async () => { await w.c("applications").updateOne({ _id: id("Paul Roy") } as any, { $set: { email: "bad.address@example.com" } }); return { everyone_not_invited: true, batch: "Batch 1" }; }, card: ["Everyone not invited yet, Batch 1", "Nila Das"],
    after: (_w, outcome) => { expect(quidlo.asked.at(-1)).toContain("nila.das@example.com"); expect(quidlo.asked.at(-1)).not.toMatch(/vik|trial/); expect(outcome).toContain("Paul Roy: Quidlo didn't accept this address."); } },
  { action: "sync_quidlo", input: () => { quidlo.users.find(user => user.email === "vik.jain@example.com")!.status = "approved"; return {}; }, after: (_w, outcome) => { expect(outcome).toMatch(/people in the Quidlo workspace\. Interns: 1 joined, \d invited, 1 with a failed invitation/); } },
  { action: "remove_from_quidlo", input: () => ({ application_id: id("Vik Jain") }), card: ["In the workspace", "still interning"], after: () => { expect(quidlo.asked.at(-1)).toMatch(/^remove \d+$/); expect(quidlo.users.some(user => user.email === "vik.jain@example.com")).toBe(false); } },
];

test("every change does what its card says, and queues the emails the card promises", async () => {
  expect(await checkSamples(w, samples)).toEqual([]);
  expect(Object.keys(OFFER_CHANGES).filter(name => !samples.some(sample => sample.action === name))).toEqual([]);
}, 90_000);

test("the typed cards ask for the wizard's own words", async () => {
  const phrase = async (action: string, params: Record<string, unknown>) => { const turnId = crypto.randomUUID(); await w.changes.prepare(w.key("real", turnId), { action, params }); return (await w.changes.cards({ turnId }))[0]!; };
  const offers = await phrase("send_offers_to_many", { application_ids: ids("Rhea Sen", "Uma Bose"), kind: "instant" }), enrol = await phrase("enrol_directly", { application_ids: ids("Rhea Sen", "Uma Bose"), agreement_note: "Agreed at the campus drive" });
  expect([offers.confirmPhrase, enrol.confirmPhrase]).toEqual(["OFFER 2", "ENROL 2"]);
  await expect(w.changes.approve(w.admin, { actionId: offers.id, version: offers.version, typedText: "yes" })).rejects.toThrow("Type OFFER 2");
  expect(await w.c("offers").countDocuments({ applicationId: { $in: ids("Rhea Sen", "Uma Bose") } } as any)).toBe(0);
});

test("the standard welcome messages are the dashboard's", () => {
  const wizard = readFileSync(join(import.meta.dir, "../../../../apps/web/src/components/intern/dashboard/BulkOfferForm.jsx"), "utf8");
  for (const text of Object.values(DEFAULT_MESSAGES)) expect(wizard).toContain(text);
});

test("one refusal doesn't stop the others, and the outcome names it", async () => {
  const turnId = crypto.randomUUID(), rule = OFFER_CHANGES.send_offers_to_many!;
  await w.changes.prepare(w.key("real", turnId), { action: "send_offers_to_many", params: { application_ids: ids("Rhea Sen", "Yash Goel"), kind: "formal", start_on: day(20) } });
  const row = await w.c("staff_assistant_actions").findOne({ turnId } as any) as any, plan = { params: row.params, detail: row.context };
  await offer("Yash Goel");
  const run = () => rule.run!(plan, { actor: w.admin, key: "offers-many-key-000001", execute: (method, params, requestKey) => w.domain.execute(method, params, w.admin, requestKey) });
  const mails = await w.c("outbox").countDocuments({}), result = await run();
  expect(rule.outcome(result, plan)).toMatch(/^1 person sent an offer\. 1 not done\. Yash Goel: An offer already exists/);
  // Tried again with the same key: nobody gets a second offer or email.
  expect(await run()).toEqual(result);
  expect(await w.c("outbox").countDocuments({})).toBe(mails + 1);
});

test("policies in use are on the card word for word, and a revision keeps the ones agreed", async () => {
  const names = ["INTERNSHIP_POLICY_VERSION", "INTERNSHIP_POLICY_ISSUER"], before = names.map(name => process.env[name]);
  Object.assign(process.env, { INTERNSHIP_POLICY_VERSION: "1.0", INTERNSHIP_POLICY_ISSUER: "Test Issuer" });
  try {
    const { card, done } = await w.make("send_offer", { application_id: id("Uma Bose"), kind: "formal", start_on: day(20), policy_profile: "extended" });
    expect(done.status).toBe("executed");
    expect(JSON.stringify(card.preview)).toContain("Extended / Team Lead internship, policies v1.0. Test Issuer");
    expect((card.preview as any).fields.find((field: any) => field.label === "What the terms say").value.length).toBeGreaterThan(100);
    expect((await one("offers", "Uma Bose")).policy.profile).toBe("extended");
    const revised = await w.make("revise_offer", { application_id: id("Uma Bose"), start_on: day(25), reason: "Later start." });
    expect(revised.done.status).toBe("executed");
    expect((await one("offers", "Uma Bose"))).toMatchObject({ startOn: day(25), policy: { profile: "extended" } });
  } finally { names.forEach((name, index) => { if (before[index] === undefined) delete process.env[name]; else process.env[name] = before[index]; }); }
});

test("Test mode reaches no real person, and a real chat no test account", async () => {
  const before = await w.dump(), asked = quidlo.asked.length, through: string[] = [], real = id("Dev Rao"), two = ids("Dev Rao", "Omar Khan");
  const attempts: [string, Record<string, unknown>][] = [
    ["schedule_interview", { application_id: id("Meera Nair"), starts_at: `${day(5)}T10:00:00Z`, meeting_url: LINK }], ["cancel_interview", { application_id: id("Meera Nair") }],
    ["send_offer", { application_id: id("Meera Nair"), kind: "instant" }], ["send_offers_to_many", { application_ids: [id("Theo Trial"), id("Meera Nair")], kind: "instant" }], ["enrol_directly", { application_ids: [real], agreement_note: "Agreed in person" }],
    ["remind_about_offer", { application_id: real }], ["set_offer_deadline", { application_id: real, respond_by: day(12) }], ["extend_offers", { application_ids: two }], ["tell_offer_expired", { application_ids: two }], ["revise_offer", { application_id: real, reason: "x" }], ["withdraw_offer_revision", { application_id: real }],
    ["approve_onboarding", { application_id: id("Sana Mir") }], ["approve_onboarding_for_many", { application_ids: ids("Sana Mir", "Paul Roy") }], ["review_onboarding_document", { application_id: id("Sana Mir"), document: "ID proof", decision: "Approved" }],
    ["remind_about_onboarding", { application_id: id("Sana Mir") }], ["remind_everyone_about_onboarding", { application_ids: ids("Sana Mir") }], ["remind_everyone_about_onboarding", {}],
    ["issue_certificates", { application_ids: ids("Jaya Iyer") }], ["review_success_story", { story_id: w.bag.story, decision: "Approved" }], ["set_story_photo", { story_id: w.bag.story, remove: true }],
    ["invite_to_quidlo", { application_ids: ids("Vik Jain") }], ["resend_quidlo_invitation", { application_id: id("Vik Jain") }], ["remove_from_quidlo", { application_id: id("Vik Jain") }], ["sync_quidlo", {}],
  ];
  expect(Object.keys(OFFER_CHANGES).filter(name => !attempts.some(([action]) => action === name))).toEqual([]);
  // The one action that takes nobody's id must find nobody real; every other refusal is the wall itself.
  for (const [action, params] of attempts) await w.changes.prepare(w.key("test"), { action, params }).then(() => through.push(action), error => { if (error.code !== "TEST_SCOPE" && Object.keys(params).length) through.push(`${action} ${error.code}: ${error.message}`); });
  // With everyone_not_invited a Test-mode chat sees test accounts only.
  const turnId = crypto.randomUUID();
  await w.changes.prepare(w.key("test", turnId), { action: "invite_to_quidlo", params: { everyone_not_invited: true } });
  expect((await w.c("staff_assistant_actions").findOne({ turnId } as any) as any).params).toEqual({ applicationIds: ids("Tess Trial"), testMode: true });
  for (const [action, params] of [["send_offer", { application_id: id("Theo Trial"), kind: "instant" }], ["remove_from_quidlo", { application_id: id("Tess Trial") }], ["send_offers_to_many", { application_ids: ids("Rhea Sen", "Theo Trial"), kind: "instant" }]] as const)
    await w.changes.prepare(w.key("real"), { action, params }).then(() => through.push(`${action} on a test account`), error => expect(error.code).toBe("TEST_SCOPE"));
  expect(through).toEqual([]);
  expect(changed(before, await w.dump())).toEqual([]);
  expect(quidlo.asked.length).toBe(asked);
});

test("a request that makes no sense is refused before there is a card", async () => {
  const refused = async (action: string, params: Record<string, unknown>) => w.changes.prepare(w.key(), { action, params }).then(() => "accepted", error => `${error.code}: ${error.message}`);
  const meera = id("Meera Nair"), dev = id("Dev Rao"), sana = id("Sana Mir");
  expect(await refused("schedule_interview", { application_id: meera, starts_at: `${day(5)}T10:00:00Z` })).toMatch(/Ask the person for the meeting link/);
  expect(await refused("schedule_interview", { application_id: meera, starts_at: "2026-01-01T10:00:00Z", meeting_url: LINK })).toMatch(/in the future/);
  expect(await refused("schedule_interview", { application_id: dev, starts_at: `${day(5)}T10:00:00Z`, meeting_url: LINK })).toMatch(/at Selected/);
  expect(await refused("cancel_interview", { application_id: meera })).toMatch(/no scheduled interview/);
  expect(await refused("send_offer", { application_id: meera, kind: "formal" })).toMatch(/Selected first/);
  expect(await refused("send_offer", { application_id: dev, kind: "formal" })).toMatch(/wasn't answered/);
  expect(await refused("send_offer", { application_id: sana, kind: "instant" })).toMatch(/already accepted/);
  expect(await refused("send_offer", { application_id: meera, kind: "instant", stipend: 5000 })).toMatch(/at most ₹1,000/);
  expect(await refused("send_offer", { application_id: meera, kind: "instant", open_for_days: 3 })).toMatch(/end of the start day/);
  expect(await refused("send_offer", { application_id: meera, kind: "instant", start_on: day(-1) })).toMatch(/today or later/);
  expect(await refused("send_offer", { application_id: meera, kind: "instant", policy_profile: "extended" })).toMatch(/aren't in use/);
  expect(await refused("send_offer", { application_id: meera, kind: "instant", duration: { quantity: 1, unit: "months" } })).toMatch(/duration_reason/);
  expect(await refused("send_offer", { application_id: meera })).toMatch(/needs "kind"/);
  expect(await refused("enrol_directly", { application_ids: [id("Jaya Iyer")], agreement_note: "Agreed" })).toMatch(/no longer in the hiring process/);
  expect(await refused("enrol_directly", { application_ids: [meera] })).toMatch(/needs "agreement_note"/);
  expect(await refused("remind_about_offer", { application_id: sana })).toMatch(/no offer waiting/);
  expect(await refused("set_offer_deadline", { application_id: id("Asha Lal"), respond_by: day(9) })).toMatch(/instant offer/);
  expect(await refused("set_offer_deadline", { application_id: dev, respond_by: day(1) })).toMatch(/already/);
  expect(await refused("set_offer_deadline", { application_id: dev, respond_by: day(19) })).toMatch(/revise the offer/);
  expect(await refused("extend_offers", { application_ids: [id("Asha Lal")] })).toMatch(/Instant offers/);
  expect(await refused("tell_offer_expired", { application_ids: [dev] })).toMatch(/isn't expired/);
  expect(await refused("withdraw_offer_revision", { application_id: sana })).toMatch(/no offer revision/);
  expect(await refused("revise_offer", { application_id: meera, reason: "x" })).toMatch(/no offer/);
  expect(await refused("approve_onboarding", { application_id: sana })).toMatch(/hasn't submitted/);
  expect(await refused("approve_onboarding", { application_id: id("Vik Jain") })).toMatch(/already approved/);
  expect(await refused("review_onboarding_document", { application_id: sana, document: "Passport", decision: "Approved" })).toMatch(/ID proof/);
  expect(await refused("remind_about_onboarding", { application_id: sana })).toMatch(/last 24 hours/);
  expect(await refused("remind_everyone_about_onboarding", {})).toMatch(/last 24 hours/);
  expect(await refused("issue_certificates", { application_ids: ids("Kiran Bal") })).toMatch(/Kiran Bal \(Active\)/);
  expect(await refused("issue_certificates", { application_ids: ids("Jaya Iyer") })).toMatch(/already has a certificate/);
  expect(await refused("invite_to_quidlo", {})).toMatch(/either/);
  expect(await refused("resend_quidlo_invitation", { application_id: id("Vik Jain") })).toMatch(/no pending/);
});

test("a test account's story is never published on the public careers page", async () => {
  await w.c("stories").insertOne({ _id: "STORY-test", applicationId: id("Theo Trial"), name: "Theo T.", quote: "It was a fine practice run.", status: "Pending", submittedOn: today } as any);
  await expect(w.make("review_success_story", { story_id: "STORY-test", decision: "Approved" }, "test")).rejects.toThrow("careers page is public");
});

test("a document uploaded again after the card was made is shown before it is approved", async () => {
  const applicationId = id("Sana Mir"), turnId = crypto.randomUUID(), upload = (uploadedOn: string) => w.c("onboarding").updateOne({ applicationId } as any, { $set: { status: "Draft", "documents.id-proof": { attachmentId: "FILE-1", name: "id.pdf", status: "Submitted", uploadedOn } } }, { upsert: true });
  await upload("2026-12-20T06:00:00.000Z");
  await w.changes.prepare(w.key("real", turnId), { action: "review_onboarding_document", params: { application_id: applicationId, document: "ID proof", decision: "Approved" } });
  const [card] = await w.changes.cards({ turnId });
  await upload("2026-12-20T06:05:00.000Z");
  const { action } = await w.changes.approve(w.admin, { actionId: card!.id, version: card!.version });
  expect(action.status).toBe("proposed");
  expect(action.version).not.toBe(card!.version);
  expect((await w.c("onboarding").findOne({ applicationId } as any) as any).documents["id-proof"].status).toBe("Submitted");
});

test("the last day's reminder needs a second yes", async () => {
  const soon = endOfDayIst(today);
  await w.c("offers").updateOne({ applicationId: id("Kabir Shah") } as any, { $set: { expiresOn: soon, reminderSentFor: soon, reminderSentVersion: 1 } });
  await expect(w.make("remind_about_offer", { application_id: id("Kabir Shah") })).rejects.toThrow("already got the reminder");
  const { card, done } = await w.make("remind_about_offer", { application_id: id("Kabir Shah"), again: true });
  expect(JSON.stringify(card.preview)).toContain("This is a second one");
  expect(done.outcome).toBe("The reminder is on its way.");
});

test("the further lookups show what they keep, nothing private, and change nothing", async () => {
  expect(await checkLookups(w, [
    { lookup: "offer_preview", params: () => ({ applicationId: id("Meera Nair"), startOn: day(20) }), shows: () => [day(20), "2 calendar months"] },
    { lookup: "offer_preview", params: () => ({ applicationId: id("Theo Trial"), startOn: day(1), route: "instant" }), test: true },
    { lookup: "success_stories", shows: world => [world.bag.story, "Jaya I."] },
  ], { "offer_preview policy.profile": "policies are switched off here", "offer_preview policy.version": "same" })).toEqual([]);
  await expect(w.lookUp("offer_preview", { applicationId: id("Meera Nair"), startOn: day(20) }, "test")).rejects.toMatchObject({ code: "TEST_SCOPE" });
  expect(Object.keys(OFFER_LOOKUPS)).toEqual(["offer_preview", "success_stories"]);
});
