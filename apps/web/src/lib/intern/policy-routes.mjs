// This module also runs in the public footer and Next proxy. Keep document
// bodies and private offer details out of the site-wide client bundle.
import {
  POLICY_SLUGS,
  POLICY_VERSION,
  POLICY_VERSIONS,
  policyEffectiveDate,
  policyIssuer,
  policyPath,
} from "./policy-manifest.mjs";

export const POLICY_CENTER = "/policies";
export const INTERNSHIP_POLICIES = "/policies/internship";
export const EXIT_POLICY = policyPath("exit-and-termination");
const preview = process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_INTERNSHIP_POLICY_PREVIEW === "1";

// A release may be visible for review before it has an approved effective date.
// Old, approved version URLs remain valid even while a new edition is in review.
export function policyVisibility(version = POLICY_VERSION, allowDraft = preview) {
  if (!POLICY_VERSIONS.includes(version)) return "hidden";
  if (policyEffectiveDate(version) && policyIssuer(version)) return "published";
  return allowDraft ? "draft" : "hidden";
}

export const showPolicyLinks = policyVisibility() !== "hidden";
export const draftingPolicies = policyVisibility() === "draft";

export function publicPolicyPaths() {
  return [POLICY_CENTER, INTERNSHIP_POLICIES, ...POLICY_SLUGS.map((slug) => policyPath(slug))];
}

// Filter unknown URLs before streaming a Next layout. A notFound() response
// emitted after streaming has started can return HTTP 200.
export function visiblePolicyPaths(allowDraft = preview) {
  const paths = policyVisibility(POLICY_VERSION, allowDraft) === "hidden" ? [] : publicPolicyPaths();
  for (const version of POLICY_VERSIONS) {
    if (policyVisibility(version, allowDraft) === "hidden") continue;
    for (const slug of POLICY_SLUGS) paths.push(policyPath(slug, version));
  }
  return new Set(paths);
}
