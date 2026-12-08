"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronDown, ChevronUp, ExternalLink, Github, Globe, PlayCircle, RotateCcw, Save, SkipForward } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { ScheduleBadge } from "../ScheduleSplit";
import { DECISIONS, EXTEND_HOURS, STATUS_HELP, deadlineState, decisionAllowed, handedIn, isWebLink, scorecard } from "@/lib/intern/assignments-model.mjs";
import { Avatar, Button, ConfirmDialog, Drawer, IconButton, Meter, Pill, SkeletonRows, StatusPill, cx, formatExact, kitStyles, useHotkeys } from "../kit";
import styles from "./assignments-workspace.module.css";

const HAND_IN_ICONS = { video: PlayCircle, website: Globe, github: Github };
export const DECISION_TONES = { Qualified: "green", "Not qualified": "danger", "On hold": "warning" };

/**
 * One Day-1 assignment beside the list: what was handed in, the scorecard and the decision, and
 * more time or reopening. Same calls and rules as the review dialog it replaces. J / K step through
 * the rows on the current page; "Save & next" goes to the next hand-in waiting for review.
 * Unsaved scores are never thrown away without asking.
 */
export default function ReviewDrawer({ item, open, loading, rows, nextId, now, onSelect, onClose, onSaved, returnFocus }) {
  const dirty = useRef(false);
  const [leaving, setLeaving] = useState(null); // { go: () => void }
  const index = item ? rows.findIndex((row) => row.id === item.id) : -1;
  const previous = index > 0 ? rows[index - 1] : null, next = index >= 0 && index < rows.length - 1 ? rows[index + 1] : null;
  const guard = (go) => { if (dirty.current) setLeaving({ go }); else go(); };
  useHotkeys({ j: () => next && guard(() => onSelect(next.id)), k: () => previous && guard(() => onSelect(previous.id)) }, { enabled: open, inDialogs: ["j", "k"] });

  return (
    <>
      <Drawer open={open} onOpenChange={(value) => { if (!value) guard(onClose); }} width={720} returnFocus={returnFocus}
        title={item ? item.name || item.email : "Loading assignment…"} description={item ? `${item.email}${item.program ? ` · ${item.program}` : ""}` : " "}
        header={item ? <Avatar name={item.name} size={40} /> : null}
        actions={rows.length > 1 && index >= 0 ? (
          <span className={styles.drawerNav}>
            <IconButton label="Previous assignment (K)" icon={ChevronUp} disabled={!previous} onClick={() => previous && guard(() => onSelect(previous.id))} />
            <IconButton label="Next assignment (J)" icon={ChevronDown} disabled={!next} onClick={() => next && guard(() => onSelect(next.id))} />
          </span>
        ) : null}>
        {!item ? (loading ? <SkeletonRows rows={6} /> : null) : (
          // Keyed so scores, notes and the decision start from this assignment's saved review.
          <ReviewForm key={`${item.id}|${item.review?.reviewedAt || ""}`} item={item} now={now} nextId={nextId} dirty={dirty}
            onSaved={onSaved} onClose={onClose} onNext={(id) => onSelect(id)} />
        )}
      </Drawer>
      <ConfirmDialog open={Boolean(leaving)} onOpenChange={(value) => { if (!value) setLeaving(null); }} danger confirmLabel="Discard scores"
        title="Discard this unsaved review?" onConfirm={() => { const go = leaving?.go; dirty.current = false; setLeaving(null); go?.(); }}>
        The scores, notes and decision you entered haven’t been saved.
      </ConfirmDialog>
    </>
  );
}

function ReviewForm({ item, now, nextId, dirty, onSaved, onClose, onNext }) {
  const { commands, notify } = useDashboard();
  const criteria = item.criteria || [];
  const [scores, setScores] = useState(() => ({ ...(item.review?.scores || {}) }));
  const [notes, setNotes] = useState(item.review?.notes || "");
  const [decision, setDecision] = useState(item.review?.decision || "");
  const [busy, setBusy] = useState(false);
  const [emailExtension, setEmailExtension] = useState(true);
  const reviewed = Boolean(item.review);
  const card = scorecard(criteria, scores, decision);
  const deadline = deadlineState(item, now);
  const items = handedIn(item);
  const change = (apply) => { dirty.current = true; apply(); };

  async function run(action, success, after) {
    setBusy(true);
    try {
      const result = await action();
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t save that."); return; }
      dirty.current = false;
      notify(success);
      await onSaved();
      after();
    } finally { setBusy(false); }
  }
  const save = (thenNext) => run(() => commands.reviewAssessment({ id: item.id, scores, notes, decision }), `${item.name || "Intern"} marked ${decision}.`, () => (thenNext && nextId ? onNext(nextId) : onClose()));
  const extend = (hours) => run(() => commands.extendAssessment(item.id, hours, emailExtension), `Deadline extended by ${hours} hours.${item.submission ? " They can update their hand-in until then." : ""}${emailExtension ? " We’re emailing them the new deadline." : ""}`, onClose);
  const reopen = () => run(() => commands.reopenAssessment(item.id), "Review reopened.", () => {});

  return (
    <div className={styles.reviewStack}>
      <div className={styles.summary}>
        <div className={styles.summaryPills}>
          <span title={STATUS_HELP[item.status]}><StatusPill status={item.status} /></span>
          {item.review?.decision && <Pill tone={DECISION_TONES[item.review.decision]} dot={false}>{item.review.decision}</Pill>}
          <ScheduleBadge schedule={item.scheduleId} />
          {item.extendedAt && <Pill tone="neutral" dot={false}>Extended</Pill>}
        </div>
        <p className={styles.summaryText}>Sent {formatExact(item.sentAt)} · due {formatExact(item.dueAt)}</p>
        {deadline && <p className={cx(kitStyles.toned, styles.deadlineBanner)} data-tone={deadline.tone}><strong>{deadline.label}</strong>{item.openedAt ? ` · opened ${formatExact(item.openedAt)}` : " · not opened yet"}</p>}
      </div>

      <section aria-labelledby="hand-in-title">
        <h3 id="hand-in-title" className={styles.subhead}>Hand-in</h3>
        {item.submission ? (
          <div className={styles.handIn}>
            {items.map((entry) => {
              const Icon = HAND_IN_ICONS[entry.type] || ExternalLink;
              return entry.type === "text" || !isWebLink(entry.value)
                ? <p key={entry.id} className={styles.handInText}><strong>{entry.long}</strong>{entry.value}</p>
                : (
                  <a key={entry.id} className={styles.handInLink} href={entry.value} target="_blank" rel="noopener noreferrer">
                    <Icon size={18} aria-hidden="true" /><span><strong>{entry.long}</strong><small>{entry.value}</small></span><ExternalLink size={14} aria-hidden="true" />
                  </a>
                );
            })}
            {item.submission.notes && <p className={styles.handInText}><strong>Intern’s notes</strong>{item.submission.notes}</p>}
            <small className={styles.muted}>Handed in {formatExact(item.submission.submittedAt)}{item.submission.late ? " · after the deadline" : ""}{item.submission.version > 1 ? ` · updated ${item.submission.version - 1} time${item.submission.version > 2 ? "s" : ""}` : ""}</small>
          </div>
        ) : (
          <p className={styles.nothing}>Nothing handed in yet. You can give more time, or record “Not qualified”.</p>
        )}
      </section>

      <fieldset className={styles.scorecard} disabled={busy || reviewed}>
        <legend>
          <span>Scorecard</span>
          <span className={styles.total}>{card.total}<small>/{card.max}</small></span>
        </legend>
        <Meter value={card.total} max={card.max || 1} tone={card.total / (card.max || 1) >= 0.7 ? "green" : card.total / (card.max || 1) >= 0.5 ? "blue" : "warning"} label={`Score ${card.total} of ${card.max}`} />
        {criteria.map((criterion) => (
          <div key={criterion.id} className={styles.criterion}>
            <span id={`crit-${criterion.id}`}>{criterion.label}</span>
            <div role="radiogroup" aria-labelledby={`crit-${criterion.id}`} className={styles.scale}>
              {[1, 2, 3, 4, 5].map((value) => (
                <button type="button" key={value} role="radio" aria-checked={Number(scores[criterion.id]) === value} aria-label={`${value} of 5`}
                  data-on={Number(scores[criterion.id]) >= value || undefined} onClick={() => change(() => setScores((current) => ({ ...current, [criterion.id]: value })))}>{value}</button>
              ))}
            </div>
          </div>
        ))}
        <label className={styles.notesField}>Review notes <small>Only staff see these</small>
          <textarea value={notes} onChange={(event) => change(() => setNotes(event.target.value))} rows={3} maxLength={5000} placeholder="Strengths, gaps, anything for team allocation…" />
        </label>
        <div className={styles.decisions} role="radiogroup" aria-label="Decision">
          {DECISIONS.map((value) => {
            const allowed = decisionAllowed(item, value);
            return (
              <button type="button" key={value} role="radio" aria-checked={decision === value} data-decision={value} data-on={decision === value || undefined}
                disabled={!allowed} title={allowed ? undefined : "Only “Not qualified” can be recorded without a hand-in"} onClick={() => change(() => setDecision(value))}>{value}</button>
            );
          })}
        </div>
        {!reviewed && !card.complete && <p className={styles.hint}>To save: {[card.missing.length ? `score ${card.missing.length === criteria.length ? "every criterion" : card.missing.join(", ")}` : null, decision ? null : "choose a decision"].filter(Boolean).join(" and ")}.</p>}
      </fieldset>
      {reviewed && <p className={styles.muted}>Reviewed by {item.review.reviewerName || "an admin"} on {formatExact(item.review.reviewedAt)}. Reopen to change it.</p>}

      <div className={styles.reviewActions}>
        {!reviewed && (
          <div className={styles.extend}>
            <span>More time</span>
            {EXTEND_HOURS.map((hours) => <Button key={hours} variant="ghost" disabled={busy} onClick={() => void extend(hours)}>+{hours}h</Button>)}
            <label className={styles.extendEmail}><input type="checkbox" checked={emailExtension} onChange={(event) => setEmailExtension(event.target.checked)} disabled={busy} /> Email them</label>
          </div>
        )}
        <div className={styles.reviewButtons}>
          <Link className={cx(kitStyles.button, styles.footerLink)} href={`/intern/dashboard/applications/${encodeURIComponent(item.applicationId)}`}>Applicant <ArrowUpRight size={15} aria-hidden="true" /></Link>
          {reviewed ? (
            <Button icon={RotateCcw} onClick={() => void reopen()} disabled={busy}>Reopen review</Button>
          ) : (
            <>
              {nextId && <Button icon={SkipForward} onClick={() => void save(true)} disabled={busy || !card.complete}>Save &amp; next</Button>}
              <Button variant="primary" icon={Save} onClick={() => void save(false)} disabled={busy || !card.complete}>{busy ? "Saving…" : decision ? `Save: ${decision}` : "Save review"}</Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
