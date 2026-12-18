"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, CheckCircle2, FileText } from "lucide-react";
import { agreementKey, needsPolicyConfirmation, policyConsent } from "@/lib/intern/offer-agreement.mjs";
import { istTimestamp, policyAcknowledgement, policyClauses, policyDocuments, policyMatches, policyPath } from "@/lib/intern/internship-policies.mjs";
import { displayDate } from "@/lib/intern/schedule.mjs";
import styles from "./offer-agreement.module.css";

const profiles = { standard: "Standard internship", extended: "Extended / Team Lead internship" };

export function PolicyProfileField({ value, onChange, disabled, revision = false }) {
  return (
    <label className={styles.profile}>
      Policy profile
      <select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
        {revision && <option value="">Keep the original terms</option>}
        {Object.entries(profiles).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select>
      {value === "extended" && <small>For individually designated offers only. Confirm the actual dates and compensation separately.</small>}
      {revision && value && <small>The applicant must accept the new policy terms with the revised offer.</small>}
    </label>
  );
}

// Unversioned letters and decisions continue through their original flow.
export default function OfferPolicyReview({ offer, ...props }) {
  if (!offer?.policy) return props.children?.({ ready: true }) ?? null;
  return <VersionReview key={agreementKey(offer)} offer={offer} {...props} />;
}

function VersionReview({ offer, sign = false, busy, children }) {
  const { policy, policyAcceptance } = offer;
  const [verified, setVerified] = useState(null);
  const [agreed, setAgreed] = useState(false);
  const [name, setName] = useState("");
  useEffect(() => {
    let live = true;
    policyMatches(policy).then(matches => { if (live) setVerified(matches); })
      .catch(() => { if (live) setVerified(false); });
    return () => { live = false; };
  }, [policy]);
  const consent = verified && sign ? policyConsent(offer, agreed, name) : undefined;
  const validName = Boolean(policyConsent(offer, true, name));
  const ready = Boolean(verified && (!sign || consent));
  return (
    <>
      <section className={styles.review} aria-label="Internship terms and policies">
        <header>
          <strong>{profiles[policy.profile] || "Internship terms"}</strong>
          <span>Policies v{policy.version}</span>
        </header>
        <p>{policy.issuer} · Effective {displayDate(policy.effectiveDate)}</p>
        {verified === null ? <p role="status">Checking the policy version…</p> : !verified ? (
          <p role="alert">This version could not be verified. Refresh the page or contact internship support before continuing.</p>
        ) : (
          <>
            <div className={styles.clauses}>
              {policyClauses(policy).map(({ heading, body }) => (
                <p key={heading}><strong>{heading}</strong> {body}</p>
              ))}
            </div>
            <div className={styles.documents}>
              {policyDocuments(policy.version).map(({ slug, id, title }) => (
                <a key={id} href={policyPath(slug, policy.version)} target="_blank" rel="noopener noreferrer" aria-label={title + " (opens in a new tab)"}>
                  <FileText size={14} aria-hidden="true" /> {title} <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              ))}
            </div>
            {needsPolicyConfirmation(offer) && (
              <p role="status">{offer.route === "direct" || offer.type === "direct"
                ? "Enrolment was recorded in person. Digital confirmation is still needed before onboarding can be completed."
                : "Your confirmation of these exact terms is not on record. Confirm them before onboarding can be completed."}</p>
            )}
            {policyAcceptance && (
              <p className={styles.accepted}>
                <CheckCircle2 size={16} aria-hidden="true" />
                <span>Confirmed by <strong>{policyAcceptance.typedName}</strong> on{" "}
                  <time dateTime={policyAcceptance.acceptedAt}>{istTimestamp(policyAcceptance.acceptedAt)}</time>
                </span>
              </p>
            )}
            {policyAcceptance?.acknowledgement && <p>{policyAcceptance.acknowledgement}</p>}
            {sign && (
              <div className={styles.signature}>
                <label className={styles.consent}>
                  <input type="checkbox" checked={agreed} required disabled={busy} onChange={event => setAgreed(event.target.checked)} />
                  <span>{policyAcknowledgement(policy)}</span>
                </label>
                <label>
                  Type your full name as shown on the offer
                  <strong>{offer.name}</strong>
                  <input type="text" required maxLength={1000} value={name} autoComplete="off" spellCheck={false} disabled={busy}
                    aria-invalid={Boolean(name && !validName)}
                    onChange={event => setName(event.target.value)} />
                </label>
                {name && !validName && <small>Your name must match the name on this offer.</small>}
              </div>
            )}
          </>
        )}
      </section>
      {children?.({ ready, policyConsent: consent })}
    </>
  );
}
