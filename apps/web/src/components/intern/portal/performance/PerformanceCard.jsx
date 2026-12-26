"use client";

import Link from "next/link";
import { ArrowRight, Gauge } from "lucide-react";
import { performanceCard } from "@/lib/intern/performance-model.mjs";
import { Meter, Widget, cx, kitStyles } from "../../dashboard/kit";
import { Notice } from "../PortalUI";
import styles from "./performance.module.css";

/** The portal home's short version: where the intern stands, the date that matters, and their score. */
export function PerformanceCard({ data }) {
  const card = performanceCard(data);
  if (!card) return null;
  return (
    <Widget id="performance" title="Performance" icon={Gauge} tone={card.tone}>
      <div className={cx(kitStyles.toned, styles.card)} data-tone={card.tone}>
        <strong className={styles.cardTitle}>{card.title}</strong>
        {card.date && <p className={styles.cardDate}><span>{card.date.label}</span><b>{card.date.value}</b>{card.date.note && <small>{card.date.note}</small>}</p>}
        {card.score !== null && <div className={styles.cardScore}><span>Score</span><b>{card.score} · {card.word}</b><Meter value={card.score} label={`Performance score ${card.score} of 100`} /></div>}
        <Link className={styles.outcomeLink} href="/intern/portal/performance">See the details <ArrowRight size={14} aria-hidden="true" /></Link>
      </div>
    </Widget>
  );
}

/** Across the portal home when the very next check would give a warning or a suspension. */
export function PerformanceNudge({ data }) {
  const card = performanceCard(data);
  if (!card?.nudge) return null;
  return <Notice tone="warning"><div><strong>{card.nudge.title}</strong><p>{card.nudge.detail}</p></div><Link href="/intern/portal/performance">See what to do <ArrowRight size={14} aria-hidden="true" /></Link></Notice>;
}
