// Keep published entries forever. Approval is a reviewed source change, separate from enabling issuance.
export const POLICY_VERSION = "1.0";
export const POLICY_SLUGS = Object.freeze([
  "program", "exit-and-termination", "code-of-conduct", "confidentiality-and-ip", "information-security",
]);
const releases = Object.freeze({
  "1.0": Object.freeze({ effectiveDate: null, issuer: null }),
});
export const POLICY_VERSIONS = Object.freeze(Object.keys(releases));
export function policyEffectiveDate(version = POLICY_VERSION) {
  return releases[version]?.effectiveDate ?? null;
}
export function policyIssuer(version = POLICY_VERSION) {
  return releases[version]?.issuer ?? null;
}

export function policyPath(slug, version) {
  if (!POLICY_SLUGS.includes(slug) || (version != null && !POLICY_VERSIONS.includes(version))) {
    throw new RangeError("Unknown internship policy or version");
  }
  return `/policies/internship/${slug}${version == null ? "" : "/versions/" + version}`;
}
