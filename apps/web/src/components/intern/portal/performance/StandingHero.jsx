"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertOctagon, AlertTriangle, ArrowRight, Check, CheckCircle2, Clock3, Mail, PartyPopper, PauseCircle, UsersRound } from "lucide-react";
import { actionViews, awayLabel, dayLabel, standingView } from "@/lib/intern/performance-model.mjs";
import { SrOnly, cx, kitStyles } from "../../dashboard/kit";
import styles from "./performance.module.css";

const TONE_ICON = { green: CheckCircle2, warning: AlertTriangle, danger: AlertOctagon, blue: PartyPopper };

/**
 * Where the intern stands: the date they'd be suspended if nothing changes, every step before it, and
 * what each thing they can do today would change. Choosing an action redraws the dates, nothing else.
 */
export default function StandingHero({ data }) {
  const [chosenId, setChosen] = useState(null);
  const actions = actionViews(data);
  const chosen = actions.find((action) => action.id === chosenId) || null;
  const before = standingView(data), view = chosen ? standingView(data, chosen) : before;
  if (!view) return null;
  const Icon = view.state === "suspended" ? PauseCircle : TONE_ICON[view.tone] || CheckCircle2;
  const moved = chosen && before.date?.value !== view.date?.value;
  return (
    <section className={cx(kitStyles.toned, styles.hero)} data-tone={view.tone} aria-labelledby="standing-title">
      <div className={styles.heroTop}>
        <div className={styles.heroText}>
          <span className={styles.heroIcon}><Icon size={22} aria-hidden="true" /></span>
          <h2 id="standing-title">{view.title}</h2>
          <p>{view.lead}</p>
          {view.next && <p className={styles.nextCheck}><Clock3 size={15} aria-hidden="true" /> {view.next}</p>}
          {view.state === "suspended" && <a className={styles.heroCta} href={`mailto:${data.supportEmail}?subject=${encodeURIComponent("My suspended internship")}`}><Mail size={16} aria-hidden="true" /> Contact support</a>}
        </div>
        {view.date && (
          <div className={styles.dateBox} data-moved={moved || undefined}>
            <span>{view.date.label}</span>
            <strong key={view.date.value}>{view.date.value}</strong>
            {(moved || view.date.note) && <small>{moved ? <>instead of <s>{before.date.value}</s></> : view.date.note}</small>}
          </div>
        )}
      </div>

      {view.ladder && (
        <ol className={styles.ladder} aria-label="The steps, in order">
          {view.ladder.map((step) => (
            <li key={step.id} data-state={step.state} data-last={step.id === 4 || undefined}>
              <span className={styles.node} aria-hidden="true">{step.state === "done" ? (step.id === 4 ? <PauseCircle size={16} /> : <Check size={16} />) : step.id === 4 ? (step.label === "Suspended" ? <PauseCircle size={16} /> : <UsersRound size={15} />) : step.id}</span>
              <span className={styles.nodeText}>
                <strong>{step.label}</strong>
                <span>{step.on ? dayLabel(step.on) : step.state === "done" ? "Given" : "No date"}</span>
                <small>{step.state === "done" ? (step.id === 4 ? "In force" : "Given") : step.on ? awayLabel(data.today, step.on) : "Nothing leads here"}</small>
              </span>
            </li>
          ))}
        </ol>
      )}

      {actions.length > 0 && (
        <div className={styles.moves}>
          <h3>What moves these dates</h3>
          <div className={styles.chips} role="group" aria-label="See what would change if you">
            {actions.map((action) => (
              <button key={action.id} type="button" className={styles.chip} aria-pressed={chosenId === action.id} onClick={() => setChosen(chosenId === action.id ? null : action.id)}>
                {chosenId === action.id && <Check size={14} aria-hidden="true" />}<span>{action.label}</span>
              </button>
            ))}
          </div>
          <div className={styles.outcome} data-helps={chosen ? chosen.helps : undefined} aria-live="polite">
            {!chosen ? <p className={styles.hint}>Choose something to see what it would change. Nothing is sent.</p> : <><p>{chosen.result}</p>{chosen.href && <Link className={styles.outcomeLink} href={chosen.href}>{chosen.cta} <ArrowRight size={14} aria-hidden="true" /></Link>}</>}
          </div>
        </div>
      )}
      {view.ladder && data.outlook && (
        <p className={styles.small}>
          These dates assume nothing changes from today.{data.outlook.policy.headsUp ? " We also email you the working day before." : ""} A missed stand-up can bring them forward, and the team can also warn or suspend someone directly. Unwell or away? Tell your mentor or write to <a href={`mailto:${data.supportEmail}`}>{data.supportEmail}</a>.
          <SrOnly> Your score never decides any of these dates.</SrOnly>
        </p>
      )}
    </section>
  );
}
