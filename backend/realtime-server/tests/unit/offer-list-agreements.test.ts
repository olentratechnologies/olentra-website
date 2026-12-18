import { expect, test } from "bun:test";
import { offerRows, pageOfferRows } from "../../src/modules/lifecycle/offer-list";

const now = Date.parse("2026-12-18T10:00:00.000Z");
const future = "2026-12-24T18:29:59.000Z", past = "2026-12-10T18:29:59.000Z";
const policy = { profile: "extended", version: "1.0", issuer: "Example", effectiveDate: "2026-01-01", digest: "d-extended-1.0" };
const standard = { ...policy, profile: "standard", digest: "d-standard-1.0" };
const receipt = (version: number, digest = policy.digest) => ({ acceptedAt: "2026-12-02T10:00:00.000Z", typedName: "X", method: "portal", policyVersion: "1.0", policyIds: [], digest, version });
const apps = new Map(["A", "B", "C", "D", "E", "F", "G", "H"].map((id) => [id, { name: `Person ${id}` }]));

function fixture() {
  const offers = [
    // Direct enrolment agreed in person: confirmation due.
    { applicationId: "A", status: "Accepted", route: "direct", currentVersion: 1, policy },
    // Accepted in the portal for this policy and version: nothing due.
    { applicationId: "B", status: "Accepted", currentVersion: 1, policy, policyAcceptance: receipt(1) },
    // Receipt for an earlier version (a revision was accepted without a new receipt): due.
    { applicationId: "C", status: "Accepted", currentVersion: 2, policy, policyAcceptance: receipt(1) },
    // Legacy offer without a policy: never due.
    { applicationId: "D", status: "Accepted", currentVersion: 1 },
    // Open revision with a different policy than the one accepted.
    { applicationId: "E", status: "Accepted", currentVersion: 1, policy: standard, policyAcceptance: receipt(1, standard.digest), pendingRevision: { version: 2, policy, expiresOn: future } },
    // Open revision keeping the same policy: no new terms.
    { applicationId: "F", status: "Accepted", currentVersion: 1, policy, policyAcceptance: receipt(1), pendingRevision: { version: 2, policy, expiresOn: future } },
    // Not accepted yet: the candidate confirms when they accept.
    { applicationId: "G", status: "Sent", currentVersion: 1, policy, expiresOn: future },
    // A revision with new terms whose deadline passed isn't open.
    { applicationId: "H", status: "Accepted", currentVersion: 1, policy: standard, policyAcceptance: receipt(1, standard.digest), pendingRevision: { version: 2, policy, expiresOn: past } },
  ];
  const versions = [
    { applicationId: "A", version: 1, route: "direct", decision: "Accepted", policy, sentOn: "2026-12-01" },
    { applicationId: "B", version: 1, decision: "Accepted", policy, policyAcceptance: receipt(1), sentOn: "2026-12-02" },
    { applicationId: "C", version: 1, decision: "Accepted", policy, policyAcceptance: receipt(1), sentOn: "2026-12-03" },
    { applicationId: "C", version: 2, decision: "Accepted", policy, sentOn: "2026-12-04" },
    { applicationId: "E", version: 1, decision: "Accepted", policy: standard, policyAcceptance: receipt(1, standard.digest), sentOn: "2026-12-05" },
    { applicationId: "E", version: 2, policy, expiresOn: future, sentOn: "2026-12-06" },
    { applicationId: "F", version: 1, decision: "Accepted", policy, policyAcceptance: receipt(1), sentOn: "2026-12-07" },
    { applicationId: "F", version: 2, policy, expiresOn: future, sentOn: "2026-12-08" },
    { applicationId: "G", version: 1, policy, expiresOn: future, sentOn: "2026-12-09" },
    { applicationId: "H", version: 1, decision: "Accepted", policy: standard, policyAcceptance: receipt(1, standard.digest), sentOn: "2026-12-10" },
    { applicationId: "H", version: 2, policy, expiresOn: past, sentOn: "2026-12-11" },
  ];
  // D has no recorded versions: it comes from its offers document alone.
  return offerRows(offers, versions, apps, now);
}

test("only the row that needs renewed consent is flagged", () => {
  const flagged = Object.fromEntries(fixture().filter((row) => row.agreement).map((row) => [row.id, row.agreement]));
  expect(flagged).toEqual({ "A:v1": "confirmation-due", "C:v2": "confirmation-due", "E:v2": "revision-pending" });
});

test("confirmation is judged on the offer, so an older version's receipt never covers the one in effect", () => {
  const rows = fixture();
  expect(rows.find((row) => row.id === "C:v1")).toMatchObject({ status: "Accepted", current: false });
  expect(rows.find((row) => row.id === "C:v1")!.agreement).toBeUndefined();
  // A legacy offer document without versions or a policy.
  expect(rows.find((row) => row.id === "D:v1")).toMatchObject({ status: "Accepted", current: true });
  expect(rows.find((row) => row.id === "D:v1")!.agreement).toBeUndefined();
});

test("legacy offer documents without versions can still be due", () => {
  const rows = offerRows([{ applicationId: "A", status: "Accepted", currentVersion: 1, policy }], [], apps, now);
  expect(rows).toEqual([expect.objectContaining({ id: "A:v1", agreement: "confirmation-due" })]);
});

test("the agreement filter narrows the list and its counts sit with the other totals", () => {
  const rows = fixture();
  const all = pageOfferRows(rows, {});
  expect(all.counts.agreements).toEqual({ "confirmation-due": 2, "revision-pending": 1 });
  const due = pageOfferRows(rows, { agreement: "confirmation-due" });
  expect(due.items.map((row) => row.id).sort()).toEqual(["A:v1", "C:v2"]);
  expect(due.total).toBe(2);
  // Its own counts ignore the agreement filter; the status and type counts respect it.
  expect(due.counts.agreements).toEqual({ "confirmation-due": 2, "revision-pending": 1 });
  expect(due.counts.statuses).toEqual({ Accepted: 2 });
  expect(due.counts.types).toEqual({ direct: 1, formal: 1 });
  expect(pageOfferRows(rows, { agreement: "revision-pending" }).items.map((row) => row.id)).toEqual(["E:v2"]);
  // Other filters narrow the agreement counts.
  expect(pageOfferRows(rows, { type: "direct" }).counts.agreements).toEqual({ "confirmation-due": 1 });
  expect(pageOfferRows(rows, { status: "Open" }).counts.agreements).toEqual({ "revision-pending": 1 });
  expect(pageOfferRows(rows, { agreement: "confirmation-due", search: "person c" }).items.map((row) => row.id)).toEqual(["C:v2"]);
  // Unknown values are ignored, like the other filters.
  expect(pageOfferRows(rows, { agreement: "nope" }).total).toBe(rows.length);
});
