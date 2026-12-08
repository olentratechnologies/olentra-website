"use client";

import Link from "next/link";
import { Delta, InfoTip, Sparkline, cx } from "./primitives";
import { formatNumber } from "./format";
import { useCountUp } from "./hooks";
import styles from "./kit.module.css";

/**
 * One headline number: label, value (counting up), change, footnote and a trend line. With
 * `onSelect` the tile is a toggle button (for example, a status filter) and `selected` marks it
 * pressed; otherwise, with `href`, the whole tile links to the list behind the number. `format` shows
 * the number another way (for example "62%"); `empty` shows a dash when there is no figure yet.
 */
export function KpiTile({ label, value, hint, icon: Icon, tone = "blue", delta, trend, footnote, href, onSelect, selected = false, density, stagger = 0, format, empty = false }) {
  const shown = useCountUp(value);
  const display = (number) => (empty ? "—" : format ? format(number) : formatNumber(number, { compact: true }));
  const body = (
    <>
      <span className={styles.kpiLabel}>
        {Icon && <span className={styles.kpiIcon} aria-hidden="true"><Icon size={14} /></span>}
        <span>{label}</span>
      </span>
      <p className={styles.kpiValue} aria-hidden="true">{display(shown)}</p>
      <span className={styles.kpiMeta}>
        {delta && <Delta value={delta.value} label={delta.label} />}
        {delta?.label && <span aria-hidden="true">{delta.label}</span>}
        {footnote && <span>{footnote}</span>}
      </span>
      {trend?.length > 1 && <span className={styles.kpiSpark}><Sparkline values={trend} /></span>}
    </>
  );
  const accessible = `${label}: ${empty ? "none yet" : format ? format(value) : formatNumber(value)}${footnote ? `, ${footnote}` : ""}`;
  const className = cx(styles.toned, styles.kpi);
  const shared = { className, "data-tone": tone, "data-density": density, style: { "--ws-stagger": stagger } };
  return (
    <div className={styles.kpiWrap}>
      {onSelect ? (
        <button type="button" {...shared} onClick={onSelect} aria-pressed={selected} aria-label={`${accessible}. ${selected ? "Showing only these; press to show all." : "Show only these."}`}>{body}</button>
      ) : href ? (
        <Link href={href} {...shared} aria-label={`${accessible}. Open the list.`}>{body}</Link>
      ) : (
        <article {...shared} aria-label={accessible}>{body}</article>
      )}
      {/* Outside the link: a button inside a link isn't valid, and the tip needs its own focus stop. */}
      {hint && <span className={styles.kpiHint}><InfoTip label={label}>{hint}</InfoTip></span>}
    </div>
  );
}
