// The applicant must confirm the offer they can see. Never carry a signature
// from another application, revision, or set of clauses.
export function agreementKey(offer) {
  return JSON.stringify([
    offer.applicationId, offer.currentVersion ?? offer.version, offer.name,
    offer.policy?.digest, offer.policy?.profile, offer.policy?.version,
    offer.policy?.issuer, offer.policy?.effectiveDate,
  ]);
}

/**
 * The server rule (backend lifecycle/offer-agreement.ts), for accepted offers only: an offer
 * that carries a policy needs a receipt for exactly that policy and that offer version. An
 * in-person agreement or a receipt for an earlier version or edition doesn't count. Offers from
 * before policies (no `policy`) never need one. Admin list rows have `version`, not
 * `currentVersion`, and are checked against their own version.
 */
export function needsPolicyConfirmation(offer) {
  if (offer?.status !== "Accepted" || !offer.policy) return false;
  const receipt = offer.policyAcceptance;
  return receipt?.digest !== offer.policy.digest || receipt?.version !== Number(offer.currentVersion || offer.version || 1);
}

const normalized = value => String(value || "").normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();

export function policyConsent(offer, agreed, typedName) {
  if (!offer?.policy?.digest || agreed !== true || typeof typedName !== "string" || !normalized(typedName) || typedName.trim().length > 1000 ||
      normalized(typedName) !== normalized(offer.name)) return undefined;
  return { agreed: true, typedName: typedName.trim(), digest: offer.policy.digest };
}

// The server resolves the issuer and all clauses. A schedule-only revision
// inherits the existing policy even after a new edition is published.
export function reviewedPolicy(preview, profile = preview?.policy?.profile) {
  if (!preview?.policy) return {};
  return { ...(profile ? { policyProfile: profile } : {}), policyDigest: preview.policy.digest };
}
