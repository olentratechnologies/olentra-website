import { ArrowRight, Check } from "lucide-react";
import { DEFAULT_ACCENT } from "@/lib/intern/roles.mjs";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import RoleArt from "./RoleArt";
import styles from "./intern.module.css";

const money = (amount) => `₹${amount.toLocaleString("en-IN")}`;

/**
 * A custom accent tints the card header, the ticks and the emblem, and colours the button,
 * darkened so white text stays readable. The default accent keeps the careers page's standard
 * card colours.
 */
function accentStyle(accent) {
  if (!accent || accent.toLowerCase() === DEFAULT_ACCENT) return undefined;
  return {
    "--role-accent": accent,
    "--track-accent": `color-mix(in srgb, ${accent} 72%, #0b1530)`,
    "--track-wash": `color-mix(in srgb, ${accent} 12%, white)`,
    "--track-header": `linear-gradient(115deg, #f5f9ff, color-mix(in srgb, ${accent} 20%, white))`,
  };
}

/**
 * One internship role as shown on the careers page. Shared with the dashboard's preview, so
 * staff see exactly what visitors will. `program` carries the live fee, stipend and switch.
 */
export default function RoleCard({ content, program, duration, media, mediaBase, applyHref = "#internship-application", onApply, showApply = false, detailsHref, showHeader = true }) {
  // An uploaded cover image replaces the illustration once it is available.
  const coverRef = content.coverImageId ? media?.[content.coverImageId] : null;
  const cover = coverRef ? mediaImage(coverRef, mediaBase) : null;
  const benefits = program?.stipend > 0 ? [...(content.benefits || []), ...(content.paidBenefits || [])] : content.benefits || [];
  const labels = content.labels || {};
  return (
    <article className={styles.trackCard} style={accentStyle(content.accent)}>
      {showHeader && <header className={styles.trackHeader}>
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service
          <img className={styles.trackCover} src={cover.src} srcSet={cover.srcSet} sizes="(max-width: 640px) 90vw, 45vw" width={cover.width} height={cover.height} alt={content.coverAlt || coverRef.alt || ""} loading="lazy" decoding="async" />
        ) : content.art && <RoleArt name={content.art} className={styles.trackArt} />}
        <div className={styles.trackIntro}>
          <h2>{content.name}</h2>
          {content.summary && <p>{content.summary}</p>}
          {(showApply || detailsHref) && (
            <div className={styles.trackActions}>
              {showApply && (
                <a href={applyHref} className={styles.trackButton} onClick={onApply}>
                  {content.ctaLabel || "Apply now"} <ArrowRight size={16} aria-hidden="true" />
                </a>
              )}
              {detailsHref && <a href={detailsHref} className={styles.trackDetailsLink}>Role details</a>}
            </div>
          )}
        </div>
      </header>}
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
              <dd>{program?.payType === "commission" ? "Commission-based" : program?.stipend == null ? "To be announced" : program.stipend === 0 ? "Unpaid" : <><span>{money(program.stipend)}</span><span className={styles.trackPeriod}>/ month</span></>}</dd>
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
