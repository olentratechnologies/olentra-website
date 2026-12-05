"use client";

import { useState } from "react";
import { ClipboardList, ExternalLink, Send } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import { Button, Panel, StatusBadge } from "./DashboardUI";
import PublicAssignmentReview, { HAND_IN_ICONS, deadlineOf, handedIn, message, timeLeft, when } from "./PublicAssignmentReview";
import applicantStyles from "./applicant.module.css";
import styles from "./assignments.module.css";
import own from "./public-assignments.module.css";

/**
 * An applicant's public assignment on their application page: where it stands, what they handed
 * in and the review, with the same actions as the Public assignments page. Admins can send it here
 * if the applicant's role has one they don't have yet.
 */
export default function PublicAssignmentPanel({ applicationId }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("publicAssignment.forApplication", { applicationId }, { enabled: Boolean(applicationId) });
  const [reviewing, setReviewing] = useState(null);
  const [busy, setBusy] = useState(false);
  const data = query.data;
  if (!data || (!data.items.length && !data.available.length)) return null;
  const current = reviewing ? data.items.find((item) => item.id === reviewing) : null;

  async function send(assignment) {
    setBusy(true);
    try {
      const result = await commands.publicAssignmentCommand("publicAssignment.send", { assignmentId: assignment.assignmentId, applicationIds: [applicationId] });
      if (!result.ok) { notify(message(result.error, "Couldn’t send the assignment.")); return; }
      notify(result.data.sent ? `“${assignment.title}” sent. The email is on its way.` : result.data.skipped?.[0]?.reason || "Not sent.");
      await query.refresh();
    } finally { setBusy(false); }
  }

  return (
    <Panel>
      <h2 className={applicantStyles.panelHeading}>Public assignment</h2>
      {data.items.map((item) => {
        const deadline = deadlineOf(item);
        return (
          <div key={item.id} className={own.panelItem}>
            <div className={own.panelRow}>
              <h3>{item.title}</h3>
              <StatusBadge status={item.status} />
              {item.review?.decision && <small className={styles.decision} data-decision={item.review.decision}>{item.review.decision} · {item.review.total}/{item.review.max}</small>}
            </div>
            <small className={styles.muted}>
              Sent {when(item.sentAt)}{item.sentBy === "auto" ? " (when they applied)" : ""} · {item.dueAt ? "due" : "start by"} {when(deadline)}
              {!item.submission && item.status !== "Reviewed" ? ` · ${timeLeft(deadline)}` : ""}{item.extendedAt ? " · extended" : ""}
            </small>
            {item.submission ? (
              <div className={styles.links}>
                {handedIn(item).filter((entry) => entry.type !== "text").map((entry) => {
                  const Icon = HAND_IN_ICONS[entry.type] || ExternalLink;
                  return <a key={entry.id} href={entry.value} target="_blank" rel="noopener noreferrer" title={entry.value}><Icon size={15} /> {entry.label}</a>;
                })}
                <small className={styles.muted}>Handed in {when(item.submission.submittedAt)}{item.submission.late ? " · late" : ""}</small>
              </div>
            ) : <small className={styles.muted}>{item.startedAt ? `Started ${when(item.startedAt)}` : item.openedAt ? `Opened ${when(item.openedAt)}` : "Not opened yet"}</small>}
            <div className={own.panelActions}>
              <Button variant={item.submission && !item.review && data.canReview ? "primary" : "secondary"} onClick={() => setReviewing(item.id)}><ClipboardList size={14} /> {item.review ? "View review" : item.submission && data.canReview ? "Review" : "Open"}</Button>
            </div>
          </div>
        );
      })}
      {data.available.map((assignment) => (
        <div key={assignment.assignmentId} className={own.panelItem}>
          <div className={own.panelRow}><h3>{assignment.title}</h3><small className={styles.muted}>Not sent to this applicant</small></div>
          <div className={own.panelActions}><Button variant="secondary" disabled={busy} onClick={() => void send(assignment)}><Send size={14} /> {busy ? "Sending…" : "Send it now"}</Button></div>
        </div>
      ))}
      {current && <PublicAssignmentReview item={current} canReview={data.canReview} canManage={data.canManage} onClose={() => setReviewing(null)} onSaved={() => query.refresh()} />}
    </Panel>
  );
}
