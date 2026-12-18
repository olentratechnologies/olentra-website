import { expect, test } from "bun:test";
import { acceptanceReceipt } from "../../src/modules/lifecycle/offer-agreement";
import { policyDigest } from "../../src/modules/programs/internship-policies.mjs";
import type { Principal } from "../../src/shared/principal";

const intern = { id: "ACC-1", role: "intern", name: "A Kumar", email: "a@example.test", applicationId: "OL-1", sessionVersion: 1 } as Principal;

async function target() {
  const policy = { profile: "standard", version: "1.0", issuer: "Test Issuer", effectiveDate: "2026-01-01" };
  return { name: "A Kumar", policy: { ...policy, digest: await policyDigest(policy) } } as any;
}

test("a receipt keeps the connection's IP address and browser, trimmed, and nothing else from it", async () => {
  const offer = await target();
  const consent = { agreed: true, typedName: " a  kumar ", digest: offer.policy.digest };
  const receipt = await acceptanceReceipt(offer, consent, intern, "OFFER-1", 1, "2026-12-18T08:35:00.000Z",
    { ip: "203.0.113.7", userAgent: "x".repeat(900), extra: "ignored" });
  expect(receipt).toMatchObject({ applicationId: "OL-1", actorId: "ACC-1", version: 1, typedName: "a  kumar", ip: "203.0.113.7" });
  expect((receipt as any).userAgent).toHaveLength(500);
  expect(receipt).not.toHaveProperty("extra");
  const bare = await acceptanceReceipt(offer, consent, intern, "OFFER-1", 1, "2026-12-18T08:35:00.000Z", "not an object");
  expect(bare).not.toHaveProperty("ip");
  expect(bare).not.toHaveProperty("userAgent");
});
