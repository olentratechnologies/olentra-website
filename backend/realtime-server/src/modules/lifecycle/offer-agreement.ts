import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { policyAcknowledgement, policyDocuments, policyMatches } from "../programs/internship-policies.mjs";
import { policyForIssue } from "../programs/internship-policy-release";

export type OfferPolicy = NonNullable<Awaited<ReturnType<typeof policyForIssue>>>;

/** Pin policies at issue time. A schedule change alone never amends an agreement,
 * even after a new policy release or if issuance is subsequently disabled. */
export async function reviewedPolicy(
  input: Record<string, unknown>,
  preview: boolean,
  prior: { policy?: OfferPolicy } | null,
) {
  const inherit = prior && input.policyProfile === undefined;
  let policy: OfferPolicy | null;
  if (inherit) {
    policy = prior.policy ?? null;
    if (policy && !await policyMatches(policy)) {
      throw new DomainError("CONFLICT", "The previous policy version could not be verified. Contact support.");
    }
  } else {
    const profile = input.policyProfile ?? "standard";
    if (profile !== "standard" && profile !== "extended") {
      throw new DomainError("INVALID_REQUEST", "Choose a valid internship policy profile.");
    }
    try {
      policy = await policyForIssue(profile);
    } catch {
      throw new DomainError("CONFLICT", "The selected policy release is not available for new offers.");
    }
  }
  if (!policy) {
    // Don't silently strip a reviewed agreement if a release is disabled mid-wizard.
    if (input.policyProfile !== undefined || input.policyDigest !== undefined || prior?.policy) {
      throw new DomainError("CONFLICT", "Policy issuance changed. Refresh and review the offer again.");
    }
    return {};
  }
  if (!preview && (input.policyDigest !== policy.digest || (!inherit && input.policyProfile !== policy.profile))) {
    throw new DomainError("CONFLICT", "Review the current internship policies before issuing this offer.");
  }
  return { policy };
}

const normalizedName = (value: string) => value.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();

/** Caller has already checked ownership, offer state, version and deadline. No
 * identity, policy contents or timestamps are accepted from the browser. */
export async function acceptanceReceipt(
  target: { name: string; policy: OfferPolicy },
  consent: { agreed?: unknown; typedName?: unknown; digest?: unknown } | undefined,
  actor: Principal,
  offerId: string,
  version: number,
  acceptedAt: string,
  signedFrom?: unknown,
) {
  const { policy } = target;
  if (consent?.agreed !== true) {
    throw new DomainError("INVALID_REQUEST", "Read and agree to the internship policies in your portal before accepting.");
  }
  if (consent.digest !== policy.digest || !await policyMatches(policy)) {
    throw new DomainError("CONFLICT", "The policy version could not be verified. Refresh and review the offer.");
  }
  const typedName = typeof consent.typedName === "string" ? consent.typedName.trim() : "";
  if (!typedName || typedName.length > 1000 || !target.name || normalizedName(typedName) !== normalizedName(target.name)) {
    throw new DomainError("INVALID_REQUEST", "Type the full name shown on this offer.");
  }
  return {
    applicationId: actor.applicationId, offerId, version, actorId: actor.id,
    method: "portal", acceptedAt, typedName, policyVersion: policy.version,
    policyIds: policyDocuments(policy.version).map((document: { id: string }) => document.id),
    digest: policy.digest, acknowledgement: policyAcknowledgement(policy),
    ...clientEvidence(signedFrom),
  };
}

/** Where the consent came from, as the server saw the connection (see SIGNING_METHODS in
 * create-service.ts, which sets it and drops any value a browser sends). */
function clientEvidence(signedFrom: unknown) {
  const from = signedFrom && typeof signedFrom === "object" ? signedFrom as Record<string, unknown> : {};
  const ip = typeof from.ip === "string" ? from.ip.slice(0, 100) : "";
  const userAgent = typeof from.userAgent === "string" ? from.userAgent.slice(0, 500) : "";
  return { ...(ip ? { ip } : {}), ...(userAgent ? { userAgent } : {}) };
}

export type PolicyAcceptance = Awaited<ReturnType<typeof acceptanceReceipt>>;

/** Staff recording an in-person agreement or a candidate saving an onboarding
 * draft is separate from confirming the terms for this specific offer. Offers
 * without `currentVersion` are version 1, as everywhere else in the offer flow. */
export function needsPolicyConfirmation(offer: Record<string, any> | undefined | null) {
  return Boolean(offer?.policy && (
    offer.policyAcceptance?.digest !== offer.policy.digest ||
    offer.policyAcceptance?.version !== Number(offer.currentVersion || 1)
  ));
}
