import { ArrowRight, Check } from "lucide-react";
import { DEFAULT_ACCENT } from "@/lib/intern/roles.mjs";
import ReferenceArt from "./ReferenceArt";
import styles from "./intern.module.css";

const money = (amount) => `₹${amount.toLocaleString("en-IN")}`;

/**
 * A custom accent tints the card header and colours its button, darkened so white text stays
 * readable. The default accent keeps the careers page's standard card colours.
 */
function accentStyle(accent) {
  if (!accent || accent.toLowerCase() === DEFAULT_ACCENT) return undefined;
  return {
    "--track-accent": `color-mix(in srgb, ${accent} 72%, #0b1530)`,
    "--track-header": `linear-gradient(115deg, #f5f9ff, color-mix(in srgb, ${accent} 20%, white))`,
  };
}

/**
 * One internship role as shown on the careers page. Shared with the dashboard's preview, so
 * staff see exactly what visitors will. `program` carries the live fee, stipend and switch.
 */
export default function RoleCard({ content, program, duration, applyHref = "#internship-application", onApply, showApply = false }) {
  const benefits = program?.stipend > 0 ? [...(content.benefits || []), ...(content.paidBenefits || [])] : content.benefits || [];
  const labels = content.labels || {};
  return (
    <article className={styles.trackCard} style={accentStyle(content.accent)}>
      <header className={styles.trackHeader}>
        {content.art && <ReferenceArt name={content.art} className={styles.trackArt} />}
        <div className={styles.trackIntro}>
          <h2>{content.name}</h2>
          {content.summary && <p>{content.summary}</p>}
          {showApply && (
            <a href={applyHref} className={styles.trackButton} onClick={onApply}>
              {content.ctaLabel || "Apply now"} <ArrowRight size={16} aria-hidden="true" />
            </a>
          )}
        </div>
      </header>
      <div className={styles.trackContent}>
        <div className={styles.trackPanel}>
          <h3>Program details</h3>
          <dl className={styles.trackDetails}>
            <div>
              <dt>Duration</dt>
              <dd>{duration}</dd>
            </div>
            {labels.workMode && (
              <div>
                <dt>Work mode</dt>
                <dd>{labels.workMode}</dd>
              </div>
            )}
            {labels.schedule && (
              <div>
                <dt>Schedule</dt>
                <dd>{labels.schedule}</dd>
              </div>
            )}
            <div>
              <dt>Stipend</dt>
              <dd>{program?.stipend == null ? "To be announced" : program.stipend === 0 ? "Unpaid" : <><span>{money(program.stipend)}</span><span className={styles.trackPeriod}>/ month</span></>}</dd>
            </div>
            <div>
              <dt>Program fee</dt>
              <dd>{program?.fee == null ? "To be announced" : program.fee === 0 ? "No fee" : money(program.fee)}</dd>
            </div>
            {labels.certificate && (
              <div>
                <dt>Certificate</dt>
                <dd>{labels.certificate}</dd>
              </div>
            )}
          </dl>
        </div>
        {benefits.length > 0 && (
          <div className={styles.trackPanel}>
            <h3>What you&apos;ll gain</h3>
            <ul className={styles.trackBenefits} role="list">
              {benefits.map((benefit) => (
                <li key={benefit}>
                  <Check size={14} strokeWidth={2.5} aria-hidden="true" />
                  {benefit}
                </li>
              ))}
            </ul>
          </div>
        )}
        {(content.workAreas?.length > 0 || content.skills?.length > 0) && (
          <div className={`${styles.trackPanel} ${styles.trackPanelWide}`}>
            {content.workAreas?.length > 0 && (
              <>
                <h3>What you&apos;ll work on</h3>
                <ul className={styles.trackWorkAreas} role="list">
                  {content.workAreas.map((area) => (
                    <li key={area}><Check size={14} strokeWidth={2.5} aria-hidden="true" />{area}</li>
                  ))}
                </ul>
              </>
            )}
            {content.skills?.length > 0 && (
              <>
                <h4 className={styles.trackSkillsHeading}>Helpful skills <span>Optional</span></h4>
                <ul className={styles.trackSkills} role="list">
                  {content.skills.map((skill) => <li key={skill}>{skill}</li>)}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
