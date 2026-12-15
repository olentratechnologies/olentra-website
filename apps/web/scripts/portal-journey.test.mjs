import test from "node:test";
import assert from "node:assert/strict";
import { journeyStepLabel, portalJourney } from "../src/lib/intern/portal-journey.mjs";
const application = { status: "Selected" };
const now = Date.parse("2026-11-17T10:00:00Z");
test("selection without an offer waits for receipt and does not unlock onboarding", () => {
  const state = portalJourney({ application }, now);
  assert.equal(state.pending, false);
  assert.equal(state.accepted, false);
  assert.equal(state.steps[1].done, false);
  assert.equal(state.steps[3].status, "Accept your offer first");
});
test("a sent offer completes receipt and points to the acceptance section", () => {
  const state = portalJourney({ application, offer: { status: "Sent", expiresOn: "2026-11-20" } }, now);
  assert.equal(state.pending, true);
  assert.equal(state.steps[1].done, true);
  assert.equal(state.steps[2].status, "Action required");
  assert.equal(state.steps[2].href, "/intern/portal/application#internship-offer");
});
test("accepted offers unlock onboarding; joined legacy applicants keep completed offer stages", () => {
  for (const my of [{ application, offer: { status: "Accepted" } }, { application: { status: "Joined" } }]) {
    const state = portalJourney(my, now);
    assert.equal(state.accepted, true);
    assert.equal(state.steps[1].done, true);
    assert.equal(state.steps[2].done, true);
    assert.equal(state.steps[3].status, "Ready to complete");
  }
});
test("expired and declined offers never offer an acceptance action", () => {
  for (const offer of [{ status: "Sent", expiresOn: "2026-11-16" }, { status: "Declined" }]) {
    const state = portalJourney({ application, offer }, now);
    assert.equal(state.pending, false);
    assert.equal(state.accepted, false);
    assert.equal(state.steps[2].action, undefined);
    assert.equal(state.steps[1].done, true);
  }
});

test("onboarding before the scheduled start does not claim the internship has started", () => {
  const state = portalJourney({ application:{status:"Joined"}, offer:{status:"Accepted",startOn:"2026-11-24"}, intern:{status:"Active"} }, now);
  assert.match(state.steps[4].status, /Starts Tuesday, 24 November 2026/);
});

test("selected with no offer: the bar says the offer is on its way, not received", () => {
  const state = portalJourney({ application }, now);
  assert.equal(state.waiting, true);
  assert.equal(state.closed, null);
  assert.equal(journeyStepLabel(state.steps[1]), "Offer on its way");
  assert.equal(state.steps[1].now, "Waiting for your offer");
  assert.equal(journeyStepLabel(state.steps[2]), "Accept offer");
  // Once sent, the step reads as done and the next one asks for the decision.
  const sent = portalJourney({ application, offer: { status: "Sent", expiresOn: "2026-11-20" } }, now);
  assert.equal(sent.waiting, false);
  assert.equal(journeyStepLabel(sent.steps[1]), "Offer received");
  assert.equal(journeyStepLabel(sent.steps[2]), "Accept your offer");
  assert.equal(sent.steps[2].now, "Accept your offer");
  const expired = portalJourney({ application, offer: { status: "Sent", expiresOn: "2026-11-16" } }, now);
  assert.equal(journeyStepLabel(expired.steps[2]), "Offer expired");
  assert.equal(expired.steps[2].now, "Your offer has expired");
});

test("a declined offer or a withdrawn application closes the journey where it stopped", () => {
  const declined = portalJourney({ application: { status: "Declined" }, offer: { status: "Declined" } }, now);
  assert.deepEqual(declined.closed, { at: 1, label: "Offer declined" });
  assert.equal(declined.waiting, false);
  const withdrawnWithOffer = portalJourney({ application: { status: "Withdrawn" }, offer: { status: "Withdrawn" } }, now);
  assert.deepEqual(withdrawnWithOffer.closed, { at: 1, label: "Application withdrawn" });
  assert.equal(withdrawnWithOffer.steps[2].status, "Application withdrawn");
  const withdrawnEarly = portalJourney({ application: { status: "Withdrawn" } }, now);
  assert.deepEqual(withdrawnEarly.closed, { at: 0, label: "Application withdrawn" });
  assert.equal(withdrawnEarly.waiting, false);
  // Joined people never read as closed, whatever an old offer row says.
  assert.equal(portalJourney({ application: { status: "Joined" }, offer: { status: "Declined" } }, now).closed, null);
});

test("the line under the bar names what's happening at onboarding and the internship", () => {
  const review = portalJourney({ application, offer: { status: "Accepted" }, onboarding: { status: "Submitted" } }, now);
  assert.equal(review.steps[3].now, "Onboarding under review");
  const later = portalJourney({ application: { status: "Joined" }, offer: { status: "Accepted", startOn: "2026-11-24" }, onboarding: { status: "Approved" }, intern: { status: "Active" } }, now);
  assert.match(later.steps[4].now, /^Starts Tuesday, 24 November 2026/);
});
