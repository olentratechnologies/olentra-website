import { policyDigest, policyEffectiveDate, policyIssuer, POLICY_VERSION } from "./internship-policies.mjs";
import { civilToday } from "./schedule.mjs";

// Deployment gates affect new offers only. Historical decisions use their stored reference.
export async function policyForIssue(profile = "standard") {
  const version = process.env.INTERNSHIP_POLICY_VERSION;
  if (!version) return null;
  if (version !== POLICY_VERSION || !["standard", "extended"].includes(profile)) throw new Error("Unknown internship policy version or profile");
  const testing = process.env.NODE_ENV === "test";
  const issuer = policyIssuer(version) || (testing ? process.env.INTERNSHIP_POLICY_ISSUER : null);
  const effectiveDate = policyEffectiveDate(version) || (testing ? "2026-01-01" : null);
  if (!issuer || !effectiveDate || effectiveDate > civilToday()) throw new Error("Internship policies are not approved for issuance");
  const policy = { profile, version, issuer, effectiveDate };
  return { ...policy, digest: await policyDigest(policy) };
}
