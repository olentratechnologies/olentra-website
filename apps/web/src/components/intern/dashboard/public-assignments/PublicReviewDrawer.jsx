"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { AssignmentBrief, CandidateProfile } from "./CandidateProfile";
import AiReviewPanel from "../AiReviewPanel";
import ResumeViewer from "../ResumeViewer";
import own from "./public-assignments-workspace.module.css";
import { ArrowUpRight, ChevronDown, ChevronUp, ExternalLink, FileText, Github, Globe, Link2, PlayCircle, RotateCcw, Save, Send, SkipForward } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import AssignmentAiPanel from "./AssignmentAiPanel";
import { EXTEND_HOURS } from "@/lib/intern/public-assignment.mjs";
import { CLOSED, DECISIONS, STATUS_HELP, deadlineOf, deadlineState, decisionAllowed, handedIn, isWebLink, rowActions, scorecard, bulkReviewLabel } from "@/lib/intern/public-assignments-model.mjs";
import { Avatar, Button, ConfirmDialog, Drawer, IconButton, Meter, Pill, SkeletonRows, StatusPill, cx, formatExact, kitStyles, useHotkeys } from "../kit";
import styles from "../workspace-page.module.css";

/** Pill colours for review decisions (also used by the submissions list). */
export const DECISION_TONES = { Qualified: "green", "Not qualified": "danger", "On hold": "warning" };

const HAND_IN_ICONS = { video: PlayCircle, website: Globe, github: Github, link: Link2, text: FileText };
const message = (error, fallback) => (typeof error === "string" ? error : error?.message || fallback);

/**
 * One applicant's public assignment beside the list: the hand-in, the scorecard and decision, and
 * (admins) more time or a fresh link. Same calls and rules as the review dialog on the applicant
 * page. What shows depends on the staff member's rights (`canReview`, `canManage`, from the service).
 */
export default function PublicReviewDrawer({ canResume, qualifyOnly, item, open, loading, rows, nextId, now, canReview, canManage, onSelect, onClose, onSaved, returnFocus }) {
  const dirty = useRef(false);
  const [saving, setSaving] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [leaving, setLeaving] = useState(null);
  const index = item ? rows.findIndex((row) => row.id === item.id) : -1;
  const previous = index > 0 ? rows[index - 1] : null, next = index >= 0 && index < rows.length - 1 ? rows[index + 1] : null;
  const guard = (go) => { if (saving) return; if (dirty.current) setLeaving({ go }); else go(); };
  useHotkeys({ j: () => next && guard(() => onSelect(next.id)), k: () => previous && guard(() => onSelect(previous.id)) }, { enabled: open && !resumeOpen && !leaving, inDialogs: ["j", "k"] });

  return (
    <>
      <Drawer open={open} onOpenChange={(value) => { if (!value) guard(onClose); }} width={1120} returnFocus={returnFocus}
        title={item ? item.name || item.email : "Loading submission…"} description={item ? `${item.title} · ${item.program}` : " "}
        header={item ? <Avatar name={item.name} size={40} /> : null}
        actions={rows.length > 1 && index >= 0 ? (
          <span className={styles.drawerNav}>
            <IconButton label="Previous submission (K)" icon={ChevronUp} disabled={saving || !previous} onClick={() => previous && guard(() => onSelect(previous.id))} />
            <IconButton label="Next submission (J)" icon={ChevronDown} disabled={saving || !next} onClick={() => next && guard(() => onSelect(next.id))} />
          </span>
        ) : null}>
        {!item ? (loading ? <SkeletonRows rows={6} /> : null) : (
          <ReviewForm busy={saving} setSaving={setSaving} onResume={canResume ? () => setResumeOpen(true) : null} key={`${item.id}|${item.review?.reviewedAt || ""}|${deadlineOf(item) || ""}`} item={item} now={now} nextId={nextId} dirty={dirty}
            qualifyOnly={qualifyOnly} canReview={canReview && (!qualifyOnly || (!!item.submission && !item.review))} canManage={canManage} onSaved={onSaved} onClose={onClose} onNext={onSelect} />
        )}
        {canResume && item && resumeOpen && <ResumeViewer open application={{ id: item.applicationId, name: item.name }} onOpenChange={setResumeOpen} />}
      </Drawer>
      <ConfirmDialog open={Boolean(leaving)} onOpenChange={(value) => { if (!value) setLeaving(null); }} danger confirmLabel="Discard scores"
        title="Discard this unsaved review?" onConfirm={() => { const go = leaving?.go; dirty.current = false; setLeaving(null); go?.(); }}>
        The scores, notes and decision you entered haven’t been saved.
      </ConfirmDialog>
    </>
  );
}

function ReviewForm({ busy, setSaving, onResume, qualifyOnly, item, now, nextId, dirty, canReview, canManage, onSaved, onClose, onNext }) {
  const { commands, notify } = useDashboard();
  const top = useRef(null);
  const handIn = useRef(null);
  const reports = useRef(null);
  const scoring = useRef(null);
  useLayoutEffect(() => {
    if (top.current) top.current.parentElement.scrollTop = 0;
  }, [item.id]);

  const profile = useInternQuery("application.get", { id: item.applicationId });
  const criteria = item.criteria || [];
  const [scores, setScores] = useState(() => ({ ...(item.review?.scores || {}) }));
  const [notes, setNotes] = useState(item.review?.notes || "");
  const [decision, setDecision] = useState(item.review?.decision || "");

  const [emailExtension, setEmailExtension] = useState(true);
  const reviewed = Boolean(item.review);
  const card = scorecard(criteria, scores, decision);
  const deadline = deadlineState(item, now);
  const can = rowActions(item, { canReview, canManage }, now);
  const closed = CLOSED.includes(item.applicationStatus);
  const [edited, setEdited] = useState(false);
  const change = (apply) => { setEdited(true); dirty.current = true; apply(); };
  const ai = useInternQuery("publicAssignment.aiReview", { id: item.id }, { enabled: Boolean(item.submission) });
  const suggestions = ai.data?.status === "done" ? ai.data.outcome?.suggestions || {} : {};

  async function run(method, params, success, after) {
    setSaving(true);
    try {
      const result = await commands.publicAssignmentCommand(method, params);
      if (!result.ok) { notify(message(result.error, "Couldn’t save that.")); return; }
      dirty.current = false;
      notify(success);
      await onSaved?.();
      after();
    } finally { setSaving(false); }
  }
  const save = (thenNext) => run("publicAssignment.review", { id: item.id, scores, notes, decision }, `${item.name || "Applicant"} marked ${decision}.`, () => (thenNext && nextId ? onNext(nextId) : onClose()));
  const extend = (hours) => run("publicAssignment.extend", { id: item.id, hours, notify: emailExtension }, `${item.dueAt ? "Deadline" : "Time to start"} extended by ${hours} hours.${emailExtension ? " We’re emailing them." : ""}`, onClose);
  const resend = () => run("publicAssignment.resend", { id: item.id }, "A fresh link is on its way. Their earlier links still work.", onClose);
  const reopen = () => run("publicAssignment.reopen", { id: item.id }, "Review reopened.", () => {});

  return (
    <div ref={top} tabIndex={-1} className={cx(styles.reviewStack, own.evaluation)}>
      <nav className={own.jumps} aria-label="Review sections">
        {[[top, "Profile"], [handIn, "Hand-in"], [reports, "AI analysis"], ...(canReview || reviewed ? [[scoring, "Scorecard"]] : [])].map(([ref, label]) => (
          <button type="button" key={label} onClick={() => {
            ref.current?.scrollIntoView({ block: "start" });
            ref.current?.focus({ preventScroll: true });
          }}>{label}</button>
        ))}
      </nav>
      <CandidateProfile item={item} query={profile} onResume={onResume} />
      <div className={styles.summary}>
        <div className={styles.summaryPills}>
          <span title={STATUS_HELP[item.status]}><StatusPill status={item.status} /></span>
          {item.review?.decision && <Pill tone={DECISION_TONES[item.review.decision]} dot={false}>{item.review.decision}</Pill>}
          {item.test && <Pill tone="warning" dot={false}>Test</Pill>}
          {item.extendedAt && <Pill tone="neutral" dot={false}>{item.secondChanceAt ? "Second chance given" : "Extended"}</Pill>}
          {closed && <Pill tone="neutral" dot={false}>Application {item.applicationStatus.toLowerCase()}</Pill>}
        </div>
        <p className={styles.summaryText}>Sent {formatExact(item.sentAt)}{item.sentBy === "auto" ? " (when they applied)" : ""} · {item.dueAt ? "due" : "start by"} {formatExact(deadlineOf(item))}</p>
        {deadline && <p className={cx(kitStyles.toned, styles.deadlineBanner)} data-tone={deadline.tone}><strong>{deadline.label}</strong>{item.startedAt ? ` · started ${formatExact(item.startedAt)}` : item.openedAt ? ` · opened ${formatExact(item.openedAt)}` : " · not opened yet"}</p>}
      </div>

      <AssignmentBrief item={item} />
      <section ref={handIn} tabIndex={-1} aria-labelledby="public-hand-in-title">
        <h3 id="public-hand-in-title" className={styles.subhead}>Hand-in</h3>
        {item.submission ? (
          <div className={styles.handIn}>
            {handedIn(item).map((entry) => {
              const Icon = HAND_IN_ICONS[entry.type] || ExternalLink;
              return entry.type === "text" || !isWebLink(entry.value)
                ? <p key={entry.id} className={styles.handInText}><strong>{entry.label}</strong>{entry.value}</p>
                : (
                  <a key={entry.id} className={styles.handInLink} href={entry.value} target="_blank" rel="noopener noreferrer">
                    <Icon size={18} aria-hidden="true" /><span><strong>{entry.label}</strong><small>{entry.value}</small></span><ExternalLink size={14} aria-hidden="true" />
                  </a>
                );
            })}
            {item.submission.notes && <p className={styles.handInText}><strong>Applicant’s notes</strong>{item.submission.notes}</p>}
            <small className={styles.muted}>Handed in {formatExact(item.submission.submittedAt)}{item.submission.late ? " · after the deadline" : ""}{item.submission.version > 1 ? ` · updated ${item.submission.version - 1} time${item.submission.version > 2 ? "s" : ""}` : ""}</small>
          </div>
        ) : (
          <p className={styles.nothing}>Nothing handed in yet.{can.extend ? " You can give more time" : ""}{can.resend ? " or resend the link" : ""}{can.extend ? "." : ""}{canReview ? " You can record “Not qualified”." : ""}</p>
        )}
      </section>

      <div ref={reports} tabIndex={-1} className={own.reports}>
        <AiReviewPanel application={{ id: item.applicationId, resumeAttachmentId: item.hasResume, aiReviewStatus: item.resumeAiReviewStatus }}
          commands={commands} notify={notify} canReview={false} />
        {!item.submission ? <p className={styles.nothing}>Assignment analysis becomes available after submission.</p>
          : ai.error ? <Button onClick={() => void ai.refresh()}>Retry loading assignment analysis</Button>
          : <AssignmentAiPanel item={item} review={ai.data} refresh={ai.refresh} canRescore={canReview && !qualifyOnly} commands={commands} notify={notify} />}
      </div>

      {canReview || reviewed ? (
        <fieldset ref={scoring} tabIndex={-1} className={styles.scorecard} disabled={busy || reviewed}>
          <legend><span>Scorecard</span><span className={styles.total}>{card.total}<small>/{card.max}</small></span></legend>
          <Meter value={card.total} max={card.max || 1} tone={card.total / (card.max || 1) >= 0.7 ? "green" : card.total / (card.max || 1) >= 0.5 ? "blue" : "warning"} label={`Score ${card.total} of ${card.max}`} />
          {criteria.map((criterion) => (
            <div key={criterion.id} className={styles.criterion}>
              <span id={`pcrit-${criterion.id}`}>{criterion.label}{suggestions[criterion.id] ? <small className={styles.aiSuggests} title="The AI's suggestion. You choose the score."> AI suggests {suggestions[criterion.id]}/5</small> : null}</span>
              <div role="radiogroup" aria-labelledby={`pcrit-${criterion.id}`} className={styles.scale}>
                {[1, 2, 3, 4, 5].map((value) => (
                  <button type="button" key={value} role="radio" aria-checked={Number(scores[criterion.id]) === value} aria-label={`${value} of 5`}
                    data-on={Number(scores[criterion.id]) >= value || undefined} onClick={() => change(() => setScores((current) => ({ ...current, [criterion.id]: value })))}>{value}</button>
                ))}
              </div>
            </div>
          ))}
          <label className={styles.notesField}>Review notes <small>Only staff see these</small>
            <textarea value={notes} onChange={(event) => change(() => setNotes(event.target.value))} rows={3} maxLength={5000} placeholder="Strengths, gaps, what to ask in an interview…" />
          </label>
          <div className={styles.decisions} role="radiogroup" aria-label="Decision">
            {(reviewed ? [item.review.decision] : qualifyOnly ? ["Qualified"] : DECISIONS).map((value) => {
              const allowed = decisionAllowed(item, value);
              return (
                <button type="button" key={value} role="radio" aria-checked={decision === value} data-decision={value} data-on={decision === value || undefined}
                  disabled={!allowed} title={allowed ? undefined : "Only “Not qualified” can be recorded without a hand-in"} onClick={() => change(() => setDecision(value))}>{value}</button>
              );
            })}
          </div>
          {!reviewed && !card.complete && <p className={styles.hint}>To save: {[card.missing.length ? `score ${card.missing.length === criteria.length ? "every criterion" : card.missing.join(", ")}` : null, decision ? null : "choose a decision"].filter(Boolean).join(" and ")}.</p>}
        </fieldset>
      ) : (
        <p className={styles.nothing}>{qualifyOnly ? "Scoring opens after the applicant submits their work." : "Your staff role can see hand-ins but not score them."}</p>
      )}
      {reviewed && <p className={styles.muted}>Reviewed by {item.review.reviewerName || "staff"} on {formatExact(item.review.reviewedAt)}: {item.review.bulk ? bulkReviewLabel(item.review) : `${item.review.decision} (${item.review.total}/${item.review.max})`}.{canReview ? " Reopen to change it." : ""}</p>}

      <div className={cx(styles.reviewActions, own.stickyActions)}>
        {(can.extend || can.resend) && (
          <div className={styles.extend}>
            {can.extend && <><span>More time</span>{EXTEND_HOURS.map((hours) => <Button key={hours} variant="ghost" disabled={busy || edited} onClick={() => void extend(hours)}>+{hours}h</Button>)}</>}
            {can.resend && <Button variant="ghost" icon={Send} disabled={busy || edited} onClick={() => void resend()}>Resend link</Button>}
            {can.extend && <label className={styles.extendEmail}><input type="checkbox" checked={emailExtension} onChange={(event) => setEmailExtension(event.target.checked)} disabled={busy} /> Email them about more time</label>}
          </div>
        )}
        <div className={styles.reviewButtons}>
          {onResume && item.hasResume && <Button icon={FileText} onClick={onResume}>Résumé</Button>}
          <a target="_blank" rel="noopener noreferrer" className={cx(kitStyles.button, styles.footerLink)} href={`/intern/dashboard/applications/${encodeURIComponent(item.applicationId)}`}>Applicant <ArrowUpRight size={15} aria-hidden="true" /></a>
          {can.reopen && <Button icon={RotateCcw} onClick={() => void reopen()} disabled={busy}>Reopen review</Button>}
          {can.review && (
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
