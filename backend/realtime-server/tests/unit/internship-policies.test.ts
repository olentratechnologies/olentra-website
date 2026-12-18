import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  policyClauses, policyDigest, policyMatches, policyDocuments, policyUrl, compensationLabel, documentDigest, policyRegistry,
} from "../../src/modules/programs/internship-policies.mjs";
import { buildOfferLetterPdfBytes } from "../../src/modules/offer-letter/offer-letter-layout.mjs";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";

const policy = { version: "1.0", issuer: "Test Issuer", effectiveDate: "2026-01-01", profile: "extended" };
const letter = { name: "A Kumar", applicationId: "OL-123", program: "Sales Intern", email: "a@example.test" };

// Lock published content, including the acceptance statement, independent of issuer approval.
// After release, keep these vectors intact and add vectors for the next edition.
test("the policy edition, profile and issuer are bound to the exact consent text", async () => {
  const digest = await policyDigest(policy);
  expect(digest).toBe("74715f4cbbd9677e9db0c1dc4765c9097722855db9b781d963a43a0d92bbf622");
  expect(await policyDigest({ ...policy, profile: "standard" })).toBe("3b0b296a78b1076c42720bc160f008f765502751bb9f802b46175917d898e7f4");
  expect(await policyMatches({ ...policy, digest })).toBe(true);
  for (const changes of [{ profile: "standard" }, { version: "unknown" }, { issuer: "Other" }, { effectiveDate: "2026-01-02" }]) {
    expect(await policyMatches({ ...policy, digest, ...changes })).toBe(false);
  }
  expect(Object.isFrozen(policyDocuments()[0]!.sections)).toBe(true);
  expect(policyClauses({ ...policy, version: "unknown" })).toEqual([]);
});

// Each document's approved text has its own fingerprint, shown on the page and in the registry.
test("every document has a locked content digest, an applicability statement and a permanent URL", async () => {
  expect(Object.fromEntries(await Promise.all(policyDocuments("1.0").map(async (doc: any) => [doc.slug, await documentDigest(doc.slug, "1.0")])))).toEqual({
    "program": "bea5bf928470fe85dcf551b5c31756efc611db1ed3db450a0756630d3e9aa18e",
    "exit-and-termination": "d9e2039f4a2bfb27fa2a40c4a726bf4c709809b9a2b6bc1a10bdf224517e8e5b",
    "code-of-conduct": "ee970f6cfb7744d0b86ae746a01d172f2ad7bfae6a4940078de08039ab3c7770",
    "confidentiality-and-ip": "0b52edf613964bccb9cea0b1559a96548b9c90363dcb6ac01642be46aeb5b092",
    "information-security": "8c31858a652e56ccfabc0f41266cfe195d9fedbeb306e5513900cf4af7192f28",
  });
  const registry = await policyRegistry("1.0");
  expect(registry.map((entry: any) => entry.id)).toEqual(["POL-INT-001", "POL-INT-002", "POL-INT-003", "POL-INT-004", "POL-INT-005"]);
  for (const entry of registry) {
    expect(entry).toMatchObject({ version: "1.0", url: policyUrl(entry.slug, "1.0"), digest: await documentDigest(entry.slug, "1.0") });
    expect(entry.status).toBe(entry.effectiveDate ? "published" : "pending-approval");
  }
  for (const doc of policyDocuments("1.0")) expect(doc.applies.length).toBeGreaterThan(40);
  await expect(documentDigest("unknown", "1.0")).rejects.toThrow(RangeError);
});

test("the exit policy states every approved provision and keeps the five ways an internship ends distinct", () => {
  const exit = policyDocuments("1.0").find((doc: any) => doc.slug === "exit-and-termination")!;
  const text = JSON.stringify(exit);
  const rows = Object.fromEntries((exit.sections[0] as any).rows);
  expect(Object.keys(rows)).toEqual([
    "Voluntary resignation", "Termination by Olentra", "Initial evaluation", "Performance concerns", "Serious misconduct", "Waiving notice",
    "Knowledge transfer", "Company assets", "Confidentiality", "Intellectual property", "Final settlement", "Completion certificate",
    "Leaving early", "Permanent employment",
  ]);
  expect(rows["Voluntary resignation"]).toContain("15 calendar days");
  expect(rows["Termination by Olentra"]).toContain("7 calendar days");
  expect(rows["Initial evaluation"]).toContain("30 days");
  expect(rows["Waiving notice"]).toContain("authorized Olentra manager");
  expect(rows["Leaving early"]).toContain("actual tenure");
  expect(rows["Permanent employment"]).toBe("No automatic entitlement.");
  for (const kind of ["Completion:", "Withdrawal before joining:", "Resignation:", "Termination:", "Disciplinary action:"]) expect(text).toContain(kind);
  for (const excluded of ["No automatic forfeiture", "no automatic forfeiture or exit penalty", "Handover does not delay earned pay"]) expect(text).toContain(excluded);
  // Extended-only terms are scoped, never presented as applying to every intern.
  expect(exit.applies).toContain("only to offers designated Extended / Team Lead");
});

test("historical letters keep their original bytes on both sides of the legacy wording change", () => {
  const hash = (issueDate: string) => createHash("sha256").update(buildOfferLetterPdfBytes({ ...letter, issueDate })).digest("hex");
  expect(hash("2026-11-17")).toBe("214cc96f148b37046784ec861d5db5d93bcd1c6a3bc9c9558dcc66de963a3c47");
  expect(hash("2026-12-03")).toBe("04a848ad5b9bf8927fc666fb6cec7f6d4964bd926b17bc89c7c77ccb475ed363");
});

test("new letters distinguish compensation and include five permanent document links, the current exit policy and the correct notice", () => {
  for (const profile of ["standard", "extended"]) {
    const details = { ...letter, policy: { ...policy, profile }, payType: "commission", issueDate: "2026-12-01" };
    const pdf = Buffer.from(buildOfferLetterPdfBytes(details)).toString();
    expect(pdf).toContain("/Count 2 ");
    expect(pdf).toContain("Commission-based");
    expect(pdf).not.toContain("No stipend");
    expect(pdf).not.toContain("Pvt. Ltd.");
    expect(pdf).not.toContain("CIN:");
    expect(pdf.match(/\/Subtype \/Link/g)).toHaveLength(6);
    expect(pdf).toContain("/URI (" + policyUrl("exit-and-termination") + ")");
    for (const doc of policyDocuments(policy.version)) expect(pdf).toContain("/URI (" + policyUrl(doc.slug, policy.version) + ")");
    const words = [...pdf.matchAll(/\((.+?)\) Tj/g)].map(m => m[1]).join(" ");
    expect(words.includes("15 calendar days")).toBe(profile === "extended");
    expect(words.includes("7 calendar days")).toBe(profile === "extended");
    expect(words).toContain("I have read, understood and agree");
  }
  expect(compensationLabel({ stipend: 10000 })).toBe("INR 10,000 / month");
  expect(compensationLabel({ stipend: 0 })).toBe("No stipend");
});

test("versioned offers include the issuer and permanent exit link in email and plain text", async () => {
  const original = globalThis.fetch;
  let payload: any;
  globalThis.fetch = (async (_input, init) => {
    payload = JSON.parse(String(init?.body));
    return Response.json({ success: true, id: "mail" });
  }) as typeof fetch;
  try {
    await createInternshipMailer("test-only", "http://email-server.test").sendApplicantStatus({
      to: letter.email, name: letter.name, programName: letter.program, status: "offer",
      portalUrl: "https://example.test/intern/portal", schedule: { policy, payType: "commission" },
    });
    for (const content of [payload.html, payload.text]) {
      expect(content).toContain(policy.issuer);
      expect(content).toContain("Commission-based");
      expect(content).toContain(policyUrl("exit-and-termination", policy.version));
    }
  } finally {
    globalThis.fetch = original;
  }
});
