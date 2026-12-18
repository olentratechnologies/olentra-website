import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain } from "./domain";
import { addCivilDays } from "../../src/modules/programs/offer-policy.mjs";
import { civilToday } from "../../src/modules/programs/schedule.mjs";
import { ACTION_TOOLS } from "../../src/modules/assistant/actions";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Use an isolated MongoDB replica set for internship tests.");
const prefix = `test_agreement_${randomUUID().replaceAll("-", "")}_`;
const oldEnv = {
  NODE_ENV: process.env.NODE_ENV,
  INTERNSHIP_POLICY_VERSION: process.env.INTERNSHIP_POLICY_VERSION,
  INTERNSHIP_POLICY_ISSUER: process.env.INTERNSHIP_POLICY_ISSUER,
};
const admin = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const startOn = addCivilDays(civilToday(), 30);
let domain: any, connection: any;
beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix });
  await domain.initialize();
  await domain.collection("accounts").insertOne({ _id: admin.id, ...admin });
  await domain.execute("settings.update", { patch: { durationSpec: { quantity: 1, unit: "months" }, onboardingDocuments: [] } }, admin, randomUUID());
}, 30_000);
beforeEach(() => {
  process.env.NODE_ENV = "test";
  process.env.INTERNSHIP_POLICY_VERSION = "1.0";
  process.env.INTERNSHIP_POLICY_ISSUER = "Test Issuer";
});
afterAll(async () => {
  for (const [name, value] of Object.entries(oldEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (!connection) return;
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) {
    if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  }
  await connection.client.close();
}, 30_000);

async function setup(applicationId: string) {
  const name = "Anu Rao", email = `${applicationId.toLowerCase()}@example.test`;
  await domain.collection("applications").insertOne({ _id: applicationId, name, email, status: "Selected", programId: "software-engineer", program: "Software Engineer Intern", schedule: "part_time", resumeAttachmentId: "", version: 1, history: [] });
  const intern = { id: `user-${applicationId}`, applicationId, name, email, role: "intern" as const, sessionVersion: 1 };
  const run = (method: string, params: object = {}, actor: any = admin, key: string = randomUUID()) =>
    domain.execute(method, { applicationId, ...params }, actor, key);
  const preview = async (extra: object = {}) => {
    const input = { startOn, ...extra };
    const result = await run("offer.preview", input);
    return { ...input, ...result, ...(result.policy ? { policyDigest: result.policy.digest } : {}) };
  };
  const decide = (offer: any) => ({
    version: offer.version, policyConsent: { agreed: true, typedName: " anu  RAO ", digest: offer.policy.digest },
  });
  return { intern, run, preview, decide };
}

test("policy preview and personal consent are verified on the server, replaying a decision preserves one receipt", async () => {
  const applicationId = "OL-AGREEMENT";
  const { intern, run, preview, decide } = await setup(applicationId);
  expect((await run("intern.snapshot")).data.settings.offerPoliciesEnabled).toBe(true);
  const terms = await preview({ policyProfile: "extended" });
  await expect(run("offer.send", { ...terms, policyDigest: "old" })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(run("offer.send", { ...terms, policyProfile: "standard" })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(preview({ policyProfile: "invalid" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const offer = await run("offer.send", { ...terms, policy: { issuer: "untrusted" }, policyAcceptance: { typedName: "Admin" } });
  expect(offer.policy).toMatchObject({ profile: "extended", issuer: "Test Issuer", version: "1.0" });
  expect(offer.policyAcceptance).toBeUndefined();
  const input = decide(offer);
  await expect(run("offer.accept", input, admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("offer.accept", input, { ...intern, applicationId: "OTHER" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("offer.accept", { version: 1 }, intern)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  for (const bad of [{ agreed: false }, { typedName: "Someone else" }, { typedName: ["Anu Rao"] }, { digest: "unverified" }]) {
    await expect(run("offer.accept", { version: 1, policyConsent: { ...input.policyConsent, ...bad } }, intern)).rejects.toThrow();
  }
  const assistant = ACTION_TOOLS.find(tool => tool.name === "accept_offer")!;
  await expect(assistant.prepare({}, intern, () => run("intern.snapshot", {}, intern))).rejects.toThrow(/My Application/);
  delete process.env.INTERNSHIP_POLICY_VERSION;
  const key = randomUUID();
  const accepted = await run("offer.accept", input, intern, key);
  const receipt = accepted.policyAcceptance;
  expect(receipt).toMatchObject({ applicationId, offerId: offer.id, actorId: intern.id, version: 1, method: "portal", acceptedAt: accepted.decidedOn, digest: terms.policyDigest, policyVersion: "1.0" });
  expect(receipt.acknowledgement).toBeTruthy();
  expect(receipt.policyIds).toHaveLength(5);
  expect((await run("offer.accept", input, intern, key)).policyAcceptance).toEqual(receipt);
  await expect(run("offer.accept", input, intern)).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await run("offer.versions", {}, intern))[0].policyAcceptance).toEqual(receipt);
  expect((await run("offer.list")).items.find((item: any) => item.applicationId === applicationId)).toMatchObject({ policy: terms.policy, policyAcceptance: receipt });
  const dispatch = await domain.collection("outbox").findOne({ "payload.applicationId": applicationId, "payload.status": "offer-accepted" });
  expect(JSON.parse(dispatch.payload.offerSnapshot)).toMatchObject({ policy: terms.policy, policyAcceptance: receipt });
  expect(await domain.collection("staff_audit").findOne({ action: "offer.sent", targetId: applicationId })).toMatchObject({ detail: { policyProfile: "extended", policyDigest: terms.policyDigest } });
}, 20_000);

test("revision consent is version-specific, rejected amendments leave the original agreement in effect", async () => {
  const { intern, run, preview, decide } = await setup("OL-REVISION");
  const offer = await run("offer.send", await preview({ policyProfile: "standard" }));
  const accepted = await run("offer.accept", decide(offer), intern);
  const edit = { revising: true, startOn: addCivilDays(startOn, 7), reason: "Change start date" };
  const schedule = await run("offer.revise", await preview(edit));
  expect(schedule.pendingRevision.policy).toEqual(offer.policy);
  await expect(run("offer.revision.accept", { version: 2 }, intern)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const declined = await run("offer.revision.decline", { version: 2 }, intern);
  expect(declined.policyAcceptance).toEqual(accepted.policyAcceptance);
  const amendment = await run("offer.revise", await preview({ ...edit, policyProfile: "extended" }));
  const change = amendment.pendingRevision;
  const assistant = ACTION_TOOLS.find(tool => tool.name === "accept_offer_change")!;
  await expect(assistant.prepare({}, intern, () => run("intern.snapshot", {}, intern))).rejects.toThrow(/My Application/);
  await expect(run("offer.revision.accept", { ...decide(offer), version: change.version }, intern)).rejects.toMatchObject({ code: "CONFLICT" });
  const updated = await run("offer.revision.accept", decide(change), intern);
  expect(updated.policyAcceptance).toMatchObject({ version: 3, digest: change.policy.digest });
  const versions = await run("offer.versions", {}, intern);
  expect(versions[2].policyAcceptance).toEqual(accepted.policyAcceptance);
  expect(versions[1].policyAcceptance).toBeUndefined();
  expect(versions[0].policyAcceptance).toEqual(updated.policyAcceptance);
  const dispatch = await domain.collection("outbox").findOne({ "payload.applicationId": intern.applicationId, "payload.status": "offer-revision-accepted" });
  expect(JSON.parse(dispatch.payload.offerSnapshot)).toMatchObject({ policy: change.policy, policyAcceptance: updated.policyAcceptance });
}, 20_000);

test("in-person acceptance stays distinct from a personal signature and blocks premature approval", async () => {
  const { intern, run, preview, decide } = await setup("OL-DIRECT-POLICY");
  const direct = await run("offer.enrollDirect", { ...await preview({ direct: true, policyProfile: "standard" }), agreementNote: "In person at campus", policyAcceptance: { acceptedAt: "impossible" } });
  expect(direct.acceptedBy).toBe(admin.id);
  expect(direct.policyAcceptance).toBeUndefined();
  await expect(run("offer.confirmPolicy", decide(direct), admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const draft = await run("onboarding.save", { details: { acknowledged: true } }, intern);
  expect(draft).toMatchObject({ status: "Draft", acknowledged: true });
  const queue = await run("onboarding.reviewQueue");
  expect(queue.items.find((item: any) => item.applicationId === intern.applicationId)).toMatchObject({ ready: false });
  await expect(run("onboarding.submit", {}, intern)).rejects.toThrow(/policies/);
  await expect(run("onboarding.approve")).rejects.toThrow(/policies/);
  const attempts = await Promise.allSettled([run("offer.confirmPolicy", decide(direct), intern), run("offer.confirmPolicy", decide(direct), intern)]);
  expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(1);
  // One copy of the signed letter, for the one confirmation that succeeded.
  expect(await domain.collection("outbox").countDocuments({ type: "applicantStatus", "payload.applicationId": intern.applicationId, "payload.status": "offer-terms-confirmed" })).toBe(1);
  const snapshot = await run("intern.snapshot", {}, intern);
  expect(snapshot.my.offer).toMatchObject({ acceptedBy: admin.id, decidedOn: direct.decidedOn, policyAcceptance: { actorId: intern.id } });
  expect((await run("onboarding.approve")).status).toBe("Approved");
}, 20_000);

test("activation cannot silently change legacy offers or substitute a different compensation type", async () => {
  const { intern, run, preview } = await setup("OL-LEGACY-POLICY");
  const terms = await preview({ policyProfile: "standard" });
  delete process.env.INTERNSHIP_POLICY_VERSION;
  await expect(run("offer.send", terms)).rejects.toMatchObject({ code: "CONFLICT" });
  const legacy = await preview();
  expect(legacy.policy).toBeUndefined();
  await run("offer.send", legacy);
  process.env.INTERNSHIP_POLICY_VERSION = "1.0";
  await run("offer.accept", { version: 1 }, intern);
  expect((await preview({ revising: true })).policy).toBeUndefined();
  const commission = await setup("OL-COMMISSION");
  const standard = await commission.preview({ policyProfile: "standard" });
  // Even bad legacy configuration must not allow a commission offer with a fixed stipend.
  await domain.collection("programs").updateOne({ _id: "software-engineer" }, { $set: { payType: "commission", stipend: 5000 } });
  await expect(commission.run("offer.send", standard)).rejects.toMatchObject({ code: "CONFLICT" });
  const current = await commission.preview({ policyProfile: "standard", route: "instant" });
  await expect(commission.run("offer.send", { ...current, stipend: 100 })).rejects.toThrow(/no fixed stipend/);
  const direct = await commission.preview({ policyProfile: "standard", direct: true });
  await expect(commission.run("offer.enrollDirect", { ...direct, agreementNote: "At campus", stipend: 100 })).rejects.toThrow(/no fixed stipend/);
  const sent = await commission.run("offer.send", current);
  expect(sent.payType).toBe("commission");
  await expect(commission.run("offer.accept", { version: 1 }, commission.intern)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const joined = await commission.run("offer.accept", commission.decide(sent), commission.intern);
  expect(joined.intern.route).toBe("instant");
  expect(joined.policyAcceptance.digest).toEqual(current.policy.digest);
}, 20_000);
