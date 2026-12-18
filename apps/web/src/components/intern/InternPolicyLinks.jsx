import Link from "next/link";
import { ArrowRight, FileText } from "lucide-react";
import { policyDocuments, policyPath } from "@/lib/intern/internship-policies.mjs";
import { draftingPolicies, EXIT_POLICY, INTERNSHIP_POLICIES, showPolicyLinks } from "@/lib/intern/policy-routes.mjs";
import styles from "./intern.module.css";

// Same commitments for every role. Individual compensation and duration stay in each offer.
const RESPONSIBILITIES = [
  "Attend scheduled sessions and keep your mentor informed of progress and absences.",
  "Protect confidential information and use only approved accounts and systems.",
  "Keep your work in company-controlled locations and document it as you go.",
  "If you need to leave early, give written notice, hand over your work and return company assets.",
];

// Render only link labels in the careers page. Keep the policy bodies server-side.
export default function InternPolicyLinks() {
  if (!showPolicyLinks) return null;
  return (
    <section className={styles.policies} aria-labelledby="internship-policies-title" data-theme="light">
      <div>
        <h2 id="internship-policies-title">Internship Policies &amp; Terms</h2>
        <p>{draftingPolicies
          ? "These draft policies are under review. Your current agreement remains unchanged."
          : "Review the program requirements, how to protect company information and what to do if you need to leave early. Your offer identifies the terms that apply to you."}</p>
        <h3 className={styles.policyDutiesTitle}>As an intern, you will</h3>
        <ul className={styles.policyDuties}>
          {RESPONSIBILITIES.map((item) => <li key={item}>{item}</li>)}
        </ul>
        <Link href={INTERNSHIP_POLICIES}>View all internship policies <ArrowRight aria-hidden="true" size={16} /></Link>
      </div>
      <ul>
        {policyDocuments().map(({ slug, title }) => {
          const href = policyPath(slug);
          return (
            <li key={slug}>
              <Link href={href} className={href === EXIT_POLICY ? styles.exitPolicy : undefined}>
                <FileText size={17} aria-hidden="true" />
                {title}
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
