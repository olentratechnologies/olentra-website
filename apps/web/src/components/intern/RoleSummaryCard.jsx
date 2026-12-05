import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { roleAccentStyle } from "@/lib/intern/roles.mjs";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import { deadlineTime, formatDeadline } from "@/lib/intern/application-deadline.mjs";
import RoleArt from "./RoleArt";
import styles from "./role-summary.module.css";

const money = (amount) => `₹${amount.toLocaleString("en-IN")}`;

/**
 * One internship role as a compact "showcase" card, for when the careers page lists several: the
 * role's artwork on a stage tinted with its colour, then its name, summary and four key terms,
 * with everything else on the role's own page.
 * `status` is "open" (Apply shows), "upcoming" (says when it opens, from `opensAt`), "closed" (says so)
 * or "unknown" while the page is still loading.
 */
export default function RoleSummaryCard({ id, content, program, duration, status = "unknown", opensAt = null, applyHref = "#internship-application", onApply, detailsHref, media, mediaBase }) {
  const coverRef = content.coverImageId ? media?.[content.coverImageId] : null;
  const cover = coverRef ? mediaImage(coverRef, mediaBase) : null;
  const labels = content.labels || {};
  const titleId = id ? `role-${id}-title` : undefined;
  const facts = [
    ["Duration", duration],
    ["Schedule", labels.schedule],
    ["Stipend", program?.payType === "commission" ? "Commission-based" : program?.stipend == null ? "To be announced" : program.stipend === 0 ? "Unpaid" : `${money(program.stipend)} / month`],
    ["Program fee", program?.fee == null ? "To be announced" : program.fee === 0 ? "No fee" : money(program.fee)],
  ].filter(([, value]) => value);

  return (
    <article className={styles.card} style={roleAccentStyle(content.accent)} id={id ? `role-${id}` : undefined} aria-labelledby={titleId}>
      <div className={`${styles.stage} ${cover ? styles.stageCover : ""}`}>
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service
          <img className={styles.cover} src={cover.src} srcSet={cover.srcSet} sizes="(max-width: 719px) 92vw, 560px" width={cover.width} height={cover.height} alt={content.coverAlt || coverRef.alt || ""} loading="lazy" decoding="async" />
        ) : <RoleArt name={content.art} className={styles.art} />}
        {content.subtitle && <p className={styles.tag}>{content.subtitle}</p>}
      </div>

      <div className={styles.body}>
        <h3 id={titleId}>{content.name}</h3>
        {content.summary && <p className={styles.summary}>{content.summary}</p>}

        {facts.length > 0 && (
          <dl className={styles.facts}>
            {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
        )}

        {(status !== "unknown" || detailsHref) && (
          <footer className={styles.actions}>
            {status === "open" && (
              <a href={applyHref} className={styles.apply} onClick={onApply} aria-label={`Apply for ${content.name}`}>
                {content.ctaLabel || "Apply now"} <ArrowRight size={17} aria-hidden="true" />
              </a>
            )}
            {status === "closed" && <span className={styles.closed}>Applications closed</span>}
            {status === "upcoming" && <span className={styles.closed}>{opensAt ? `Opens ${formatDeadline(deadlineTime(opensAt))}` : "Opening soon"}</span>}
            {detailsHref && (
              <Link href={detailsHref} className={styles.details} aria-label={`${content.name}: role details`}>
                Details <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            )}
          </footer>
        )}
      </div>
    </article>
  );
}
