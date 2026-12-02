import Link from "next/link";
import { ArrowRight, ArrowUpRight, BadgeCheck, CalendarDays, Check, Clock3, Wallet } from "lucide-react";
import { roleAccentStyle } from "@/lib/intern/roles.mjs";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import RoleArt from "./RoleArt";
import styles from "./role-summary.module.css";

const money = (amount) => `₹${amount.toLocaleString("en-IN")}`;
/** How many "what you'll work on" lines a card shows; the rest are on the role's own page. */
export const SUMMARY_HIGHLIGHTS = 4;

/**
 * One internship role as a compact card, for when the careers page lists several: name, summary,
 * the main terms and a few highlights, with the full detail on the role's own page.
 * `status` is "open" (Apply shows), "closed" (says so) or "unknown" while the page is still loading.
 */
export default function RoleSummaryCard({ id, content, program, duration, status = "unknown", applyHref = "#internship-application", onApply, detailsHref, media, mediaBase }) {
  const coverRef = content.coverImageId ? media?.[content.coverImageId] : null;
  const cover = coverRef ? mediaImage(coverRef, mediaBase) : null;
  const labels = content.labels || {};
  const workAreas = content.workAreas || [];
  const highlights = workAreas.slice(0, SUMMARY_HIGHLIGHTS);
  const more = workAreas.length - highlights.length;
  const stipend = program?.stipend == null ? "Stipend to be announced" : program.stipend === 0 ? "Unpaid" : `${money(program.stipend)} / month`;
  const fee = program?.fee == null ? null : program.fee === 0 ? "No fee" : `${money(program.fee)} fee`;
  const titleId = id ? `role-${id}-title` : undefined;

  return (
    <article className={styles.card} style={roleAccentStyle(content.accent)} id={id ? `role-${id}` : undefined} aria-labelledby={titleId}>
      <header className={styles.head}>
        <div className={styles.titles}>
          {content.subtitle && <p className={styles.tag}>{content.subtitle}</p>}
          <h3 id={titleId}>{content.name}</h3>
        </div>
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service
          <img className={styles.cover} src={cover.src} srcSet={cover.srcSet} sizes="120px" width={cover.width} height={cover.height} alt={content.coverAlt || coverRef.alt || ""} loading="lazy" decoding="async" />
        ) : <RoleArt name={content.art} className={styles.art} />}
      </header>

      {content.summary && <p className={styles.summary}>{content.summary}</p>}

      <ul className={styles.facts} role="list" aria-label="Program details">
        {duration && <li><CalendarDays size={14} aria-hidden="true" />{duration}</li>}
        {labels.schedule && <li><Clock3 size={14} aria-hidden="true" />{labels.schedule}</li>}
        <li><Wallet size={14} aria-hidden="true" />{stipend}</li>
        {fee && <li><BadgeCheck size={14} aria-hidden="true" />{fee}</li>}
      </ul>

      {highlights.length > 0 && (
        <div className={styles.work}>
          <h4>What you&apos;ll work on</h4>
          <ul role="list">
            {highlights.map((area) => <li key={area}><Check size={13} strokeWidth={2.6} aria-hidden="true" />{area}</li>)}
          </ul>
          {more > 0 && <p className={styles.more}>and {more} more {more === 1 ? "area" : "areas"}{detailsHref ? " in the role details" : ""}</p>}
        </div>
      )}

      {(status !== "unknown" || detailsHref) && (
        <footer className={styles.actions}>
          {status === "open" && (
            <a href={applyHref} className={styles.apply} onClick={onApply} aria-label={`Apply for ${content.name}`}>
              {content.ctaLabel || "Apply now"} <ArrowRight size={16} aria-hidden="true" />
            </a>
          )}
          {status === "closed" && <span className={styles.closed}>Not accepting applications right now</span>}
          {detailsHref && (
            <Link href={detailsHref} className={styles.details} aria-label={`${content.name}: role details`}>
              Role details <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
          )}
        </footer>
      )}
    </article>
  );
}
