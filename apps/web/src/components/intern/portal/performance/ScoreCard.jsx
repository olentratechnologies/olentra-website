"use client";

import { useEffect, useState } from "react";
import { Gauge } from "lucide-react";
import { scoreView } from "@/lib/intern/performance-model.mjs";
import { InfoTip, Meter, Widget, useCountUp } from "../../dashboard/kit";
import styles from "./performance.module.css";

const SIZE = 164, STROKE = 13, RADIUS = (SIZE - STROKE) / 2, AROUND = 2 * Math.PI * RADIUS;

/** The overall score as a ring, and the four parts it is made of. */
export default function ScoreCard({ data }) {
  const score = scoreView(data), shown = useCountUp(score.value ?? 0);
  // Drawn empty first, so the ring fills as the page opens (at once when motion is reduced).
  const [drawn, setDrawn] = useState(0);
  useEffect(() => { const frame = requestAnimationFrame(() => setDrawn(score.value ?? 0)); return () => cancelAnimationFrame(frame); }, [score.value]);
  return (
    <Widget id="score" title="Performance score" icon={Gauge} tone="blue" stagger={2}
      info="A summary of the four parts below. A part with too few results is left out and the others count for more.">
      <div className={styles.score}>
        <div className={styles.ring} role="img" aria-label={score.value === null ? "No score yet" : `Score ${score.value} out of 100: ${score.word}`}>
          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true" focusable="false">
            <circle className={styles.ringTrack} cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} strokeWidth={STROKE} />
            {score.value !== null && <circle className={styles.ringFill} cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} strokeWidth={STROKE} strokeDasharray={AROUND} strokeDashoffset={AROUND * (1 - drawn / 100)} />}
          </svg>
          <div aria-hidden="true"><strong>{score.value === null ? "—" : shown}</strong><span>{score.word}</span></div>
        </div>
        <ul className={styles.parts}>
          {score.parts.map((part) => (
            <li key={part.id} data-empty={part.value === null || undefined}>
              <div className={styles.partHead}><span>{part.label} <InfoTip label={part.label}>{part.how}</InfoTip></span><b>{part.value === null ? "—" : part.value}</b></div>
              <Meter value={part.value ?? 0} label={`${part.label}: ${part.value === null ? "not enough yet" : `${part.value} out of 100`}`} />
              <small><span>{part.basis}</span>{part.share > 0 && <span>{part.share}% of the score</span>}</small>
            </li>
          ))}
        </ul>
      </div>
      <p className={styles.quiet}>{score.note ? `${score.note} ` : ""}This score is only for you to follow. It never leads to a warning or a suspension.</p>
    </Widget>
  );
}
