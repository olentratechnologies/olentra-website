"use client";

import { bulkReviewLabel } from "@/lib/intern/public-assignments-model.mjs";
import { useState } from "react";
import { ExternalLink, FileText, Github, Globe, Link2, PlayCircle, Send } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import AssignmentAiPanel from "./public-assignments/AssignmentAiPanel";
import { Button, Modal } from "./DashboardUI";
import { EXTEND_HOURS, PUBLIC_ASSIGNMENT_DECISIONS } from "@/lib/intern/public-assignment.mjs";
import offerStyles from "./offers.module.css";
import styles from "./assignments.module.css";

export const HAND_IN_ICONS = { video: PlayCircle, website: Globe, github: Github, link: Link2, text: FileText };
export const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");

/** "5h 20m left" / "3h overdue" */
export function timeLeft(iso, now = Date.now()) {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return "";
  const abs = Math.abs(ms), h = Math.floor(abs / 3600_000), m = Math.floor((abs % 3600_000) / 60_000);
  const text = h >= 48 ? `${Math.round(h / 24)}d` : h ? `${h}h ${m}m` : `${m}m`;
  return ms >= 0 ? `${text} left` : `${text} overdue`;
}
/** What an applicant handed in, item by item, for the assignment they were sent. */
export const handedIn = (item) => (item.deliverables || []).map((entry) => ({ ...entry, value: item.submission?.[entry.id] || "" })).filter((entry) => entry.value);
/** The deadline that matters now: the hand-in deadline, or (not started yet) the date to start by. */
export const deadlineOf = (item) => item.dueAt || item.startBy;
export const message = (error, fallback) => (typeof error === "string" ? error : error?.message || fallback);

/**
 * One applicant's public assignment: what they handed in, the scorecard and decision; for admins
 * also more time, a fresh link, and reopening a review.
 */
export default function PublicAssignmentReview({ item, canReview, canManage, onClose, onSaved }) {
  const { commands, notify } = useDashboard();
  const ai = useInternQuery("publicAssignment.aiReview", { id: item.id }, { enabled: Boolean(item.submission) });
  const suggestions = ai.data?.status === "done" ? ai.data.outcome?.suggestions || {} : {};
  const criteria = item.criteria || [];
  const [scores, setScores] = useState(() => ({ ...(item.review?.scores || {}) }));
  const [notes, setNotes] = useState(item.review?.notes || "");
  const [decision, setDecision] = useState(item.review?.decision || "");
  const [busy, setBusy] = useState(false);
  const [emailExtension, setEmailExtension] = useState(true);
  const reviewed = Boolean(item.review);
  const total = criteria.reduce((sum, criterion) => sum + (Number(scores[criterion.id]) || 0), 0);
  const complete = criteria.every((criterion) => scores[criterion.id]) && decision;
  const closed = ["Withdrawn", "Declined", "Rejected"].includes(item.applicationStatus);

  async function run(method, params, success) {
    setBusy(true);
    try {
      const result = await commands.publicAssignmentCommand(method, params);
      if (!result.ok) { notify(message(result.error, "Couldn’t save that.")); return; }
      notify(success);
      await onSaved?.();
      onClose();
    } finally { setBusy(false); }
  }
  const save = () => run("publicAssignment.review", { id: item.id, scores, notes, decision }, `${item.name || "Applicant"} marked ${decision}.`);
  const extend = (hours) => run("publicAssignment.extend", { id: item.id, hours, notify: emailExtension }, `${item.dueAt ? "Deadline" : "Time to start"} extended by ${hours} hours.${emailExtension ? " We’re emailing them." : ""}`);
  const resend = () => run("publicAssignment.resend", { id: item.id }, "A fresh link is on its way. Their earlier links still work.");
  const reopen = () => run("publicAssignment.reopen", { id: item.id }, "Review reopened.");
  const deadline = deadlineOf(item);

  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`${item.title}: ${item.name || item.email}`} description={`${item.status} · sent ${when(item.sentAt)} · ${item.dueAt ? "due" : "start by"} ${when(deadline)}${item.submission ? "" : ` (${timeLeft(deadline)})`}${item.applicationStatus ? ` · application ${item.applicationStatus}` : ""}`} className={styles.reviewModal}>
      {item.submission ? (
        <div className={styles.deliverables}>
          {handedIn(item).map((entry) => {
            const Icon = HAND_IN_ICONS[entry.type] || ExternalLink;
            return entry.type === "text"
              ? <p key={entry.id} className={styles.internNotes}><strong>{entry.label}:</strong> {entry.value}</p>
              : <a key={entry.id} href={entry.value} target="_blank" rel="noopener noreferrer"><Icon size={18} /><span><strong>{entry.label}</strong><small>{entry.value}</small></span><ExternalLink size={14} /></a>;
          })}
          {item.submission.notes && <p className={styles.internNotes}><strong>Applicant’s notes:</strong> {item.submission.notes}</p>}
          <small className={styles.muted}>Handed in {when(item.submission.submittedAt)}{item.submission.late ? " · after the deadline" : ""}{item.submission.version > 1 ? ` · updated ${item.submission.version - 1} time${item.submission.version > 2 ? "s" : ""}` : ""}</small>
        </div>
      ) : (
        <p className={styles.nothing}>Nothing handed in yet{item.startedAt ? ` (started ${when(item.startedAt)})` : item.openedAt ? ` (opened ${when(item.openedAt)})` : " (not opened yet)"}.{canManage ? " You can give more time or resend the link." : ""}{canReview ? " You can record “Not qualified”." : ""}</p>
      )}
      <AssignmentAiPanel item={item} review={ai.data} refresh={ai.refresh} canRescore={canReview} commands={commands} notify={notify} />
      {canReview && (
        <fieldset className={styles.scorecard} disabled={busy || reviewed}>
          <legend>Scorecard <span>{total}/{criteria.length * 5}</span></legend>
          {criteria.map((criterion) => (
            <div key={criterion.id} className={styles.criterion}>
              <span>{criterion.label}{suggestions[criterion.id] ? <small className={styles.aiSuggests}> AI suggests {suggestions[criterion.id]}/5</small> : null}</span>
              <div role="radiogroup" aria-label={criterion.label}>
                {[1, 2, 3, 4, 5].map((value) => (
                  <button type="button" key={value} role="radio" aria-checked={Number(scores[criterion.id]) === value} data-on={Number(scores[criterion.id]) >= value} onClick={() => setScores((current) => ({ ...current, [criterion.id]: value }))}>{value}</button>
                ))}
              </div>
            </div>
          ))}
          <label className={styles.notesField}>Review notes (only staff see these)
            <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} maxLength={5000} placeholder="Strengths, gaps, what to ask in an interview…" />
          </label>
          <div className={styles.decisions} role="radiogroup" aria-label="Decision">
            {PUBLIC_ASSIGNMENT_DECISIONS.map((value) => (
              <button type="button" key={value} role="radio" aria-checked={decision === value} data-decision={value} data-on={decision === value} onClick={() => setDecision(value)}>{value}</button>
            ))}
          </div>
        </fieldset>
      )}
      {reviewed && <p className={styles.muted}>Reviewed by {item.review.reviewerName || "staff"} on {when(item.review.reviewedAt)}: {item.review.bulk ? bulkReviewLabel(item.review) : `${item.review.decision} (${item.review.total}/${item.review.max})`}.{canReview ? " Reopen to change it." : ""}</p>}
      <div className={offerStyles.reminderActions}>
        {canManage && !reviewed && !closed && (
          <span className={styles.extend}>
            More time: {EXTEND_HOURS.map((hours) => <Button key={hours} variant="ghost" disabled={busy} onClick={() => void extend(hours)}>+{hours}h</Button>)}
            <label className={styles.extendEmail}><input type="checkbox" checked={emailExtension} onChange={(event) => setEmailExtension(event.target.checked)} disabled={busy} /> Email them</label>
          </span>
        )}
        {canManage && !reviewed && !closed && !item.submission && Date.parse(deadline) > Date.now() && <Button variant="ghost" disabled={busy} onClick={() => void resend()}><Send size={14} /> Resend link</Button>}
        <Button variant="ghost" onClick={onClose} disabled={busy}>Close</Button>
        {canReview && (reviewed
          ? <Button variant="secondary" onClick={() => void reopen()} disabled={busy}>Reopen review</Button>
          : <Button onClick={() => void save()} disabled={busy || !complete}>{busy ? "Saving…" : decision ? `Save: ${decision}` : "Choose a decision"}</Button>)}
      </div>
    </Modal>
  );
}
