import test from "node:test";
import assert from "node:assert/strict";
import { agreementKey, needsPolicyConfirmation, policyConsent, reviewedPolicy } from "../src/lib/intern/offer-agreement.mjs";
import { nextSteps } from "../src/lib/intern/portal-home-model.mjs";
import { offerTerms } from "../src/lib/intern/offer-wizard.mjs";
import { exportRow, letterDetails } from "../src/lib/intern/offers-model.mjs";

const policy = { profile: "extended", version: "1.0", digest: "reviewed-digest", issuer: "Example", effectiveDate: "2026-01-01" };
const offer = { applicationId: "A1", name: "Renée Patel", policy, version: 2, currentVersion: 2, status: "Sent" };

test("a signature needs explicit agreement and the name printed on the offer", () => {
  assert.equal(policyConsent(offer, false, offer.name), undefined);
  assert.equal(policyConsent(offer, true, "Someone else"), undefined);
  assert.equal(policyConsent(offer, true, " "), undefined);
  assert.equal(policyConsent({ ...offer, policy: null }, true, offer.name), undefined);
  const valid = policyConsent(offer, true, "  Rene\u0301e   PATEL ");
  assert.deepEqual(valid, { agreed: true, typedName: "Rene\u0301e   PATEL", digest: policy.digest });
});

test("signature form resets on switches, revisions or policy changes", () => {
  for (const patch of [
    { applicationId: "A2" }, { currentVersion: 3 }, { name: "Other" },
    { policy: { ...policy, digest: "new" } }, { policy: { ...policy, profile: "standard" } },
  ]) assert.notEqual(agreementKey(offer), agreementKey({ ...offer, ...patch }));
  assert.equal(agreementKey(offer), agreementKey(structuredClone(offer)));
});

test("an in-person agreement is separate from digital confirmation, including on the home page", () => {
  const direct = { ...offer, route: "direct", status: "Accepted" };
  const my = { offer: direct, application: { status: "Joined" }, intern: { status: "Active" } };
  assert.equal(needsPolicyConfirmation(direct), true);
  assert.equal(needsPolicyConfirmation({ ...direct, route: undefined, type: "direct" }), true);
  assert.equal(nextSteps({ my })[0].href, "/intern/portal/application#internship-offer");
  for (const accepted of [{ ...direct, policy: undefined }, { ...direct, policyAcceptance: { acceptedAt: "2026-01-02T00:00:00Z", version: 2, digest: policy.digest } }]) {
    assert.equal(needsPolicyConfirmation(accepted), false);
    assert.equal(nextSteps({ my: { ...my, offer: accepted } }).some(step => step.id === "offer-confirmation"), false);
  }
});

test("confirmation follows the server rule: this policy, this version, accepted offers only", () => {
  const receipt = { acceptedAt: "2026-01-02T00:00:00Z", version: 2, digest: policy.digest, method: "portal" };
  const accepted = { ...offer, status: "Accepted", policyAcceptance: receipt };
  assert.equal(needsPolicyConfirmation(accepted), false);
  // Any route: formal and instant offers are held to the same rule as direct enrolments.
  for (const route of ["formal", "instant", "direct"]) assert.equal(needsPolicyConfirmation({ ...accepted, route, policyAcceptance: undefined }), true, route);
  // A receipt for another edition, or for an earlier version of the offer, doesn't carry over.
  assert.equal(needsPolicyConfirmation({ ...accepted, policy: { ...policy, digest: "new-edition" } }), true);
  assert.equal(needsPolicyConfirmation({ ...accepted, currentVersion: 3 }), true);
  assert.equal(needsPolicyConfirmation({ ...accepted, policyAcceptance: { ...receipt, version: 1 } }), true);
  assert.equal(needsPolicyConfirmation({ ...accepted, policyAcceptance: { ...receipt, digest: undefined } }), true);
  // Admin rows carry their own `version` instead of `currentVersion`.
  const row = { ...accepted, currentVersion: undefined, version: 2 };
  assert.equal(needsPolicyConfirmation(row), false);
  assert.equal(needsPolicyConfirmation({ ...row, version: 3 }), true);
  // Not accepted yet, or no policy at all (legacy): nothing to confirm.
  for (const status of ["Sent", "Open", "Declined", "Expired", "Withdrawn", "Superseded", undefined]) {
    assert.equal(needsPolicyConfirmation({ ...accepted, status, policyAcceptance: undefined }), false, String(status));
  }
  assert.equal(needsPolicyConfirmation({ ...accepted, policy: undefined, policyAcceptance: undefined }), false);
  for (const empty of [null, undefined, {}]) assert.equal(needsPolicyConfirmation(empty), false);
});

test("revisions preserve old editions unless staff explicitly choose a new profile", () => {
  assert.deepEqual(reviewedPolicy({}), {});
  assert.deepEqual(reviewedPolicy(offer, ""), { policyDigest: policy.digest });
  assert.deepEqual(reviewedPolicy(offer, "extended"), { policyDigest: policy.digest, policyProfile: "extended" });
});

test("bulk formal, instant and direct offers send the reviewed digest and profile only", () => {
  const preview = { applicationId: "A1", policy: { ...policy, profile: "standard" }, configRevision: "r3" };
  for (const kind of ["formal", "instant", "direct"]) {
    const payload = offerTerms(kind, preview, { stipend: 0, message: "Hi", expiresInDays: 3, agreementNote: "In person" });
    assert.equal(payload.policyProfile, "standard");
    assert.equal(payload.policyDigest, policy.digest);
    assert.equal(payload.configRevision, "r3");
    assert.equal("policy" in payload, false);
    assert.equal("applicationId" in payload, false);
  }
});

test("administrative letters use the selected edition and preserve commission pay", () => {
  const row = { ...offer, payType: "commission", stipend: 0, policyAcceptance: { typedName: offer.name } };
  const details = letterDetails(row);
  assert.deepEqual(details.policy, policy);
  assert.deepEqual(details.policyAcceptance, row.policyAcceptance);
  assert.equal(details.payType, "commission");
  assert.equal(exportRow(row)[11], "Commission");
});
