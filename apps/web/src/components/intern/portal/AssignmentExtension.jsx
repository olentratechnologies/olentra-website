"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, TimerReset, X } from "lucide-react";
import styles from "./assignment.module.css";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " IST" : "");
const storageKey = (assessment) => `olentra_assignment_extension_seen_${assessment.id}_${assessment.extendedAt}`;
function seen(assessment) {
  try { return localStorage.getItem(storageKey(assessment)) === "1"; } catch { return false; }
}

/**
 * "Your Day-1 assignment deadline was extended", across the top of the portal while the new
 * deadline is ahead and the assignment isn't reviewed. Dismissing hides it until the next extension.
 * Render it with `key={assessment?.extendedAt}` so a new extension shows again.
 */
export function AssignmentExtensionBanner({ assessment, onOpen }) {
  const [dismissed, setDismissed] = useState(() => Boolean(assessment?.extendedAt) && seen(assessment));
  if (!assessment?.extendedAt || assessment.reviewed || dismissed || !(Date.parse(assessment.dueAt) > Date.now())) return null;
  const href = "/intern/portal/assignment";
  function dismiss() {
    try { localStorage.setItem(storageKey(assessment), "1"); } catch { /* storage blocked: hide for this visit */ }
    setDismissed(true);
  }
  return (
    <div className={styles.extension} role="status">
      <TimerReset size={20} />
      <p>
        <strong>Good news: your Day-1 assignment deadline was extended.</strong>{" "}
        New deadline: <b>{when(assessment.dueAt)}</b>{assessment.previousDueAt ? ` (was ${when(assessment.previousDueAt)})` : ""}.{" "}
        {assessment.submitted ? "You’ve already handed in, and you can update your links until then." : "Hand in your three links before then."}
      </p>
      <Link href={href} onNavigate={onOpen ? (event) => { event.preventDefault(); onOpen(href); } : undefined}>
        {assessment.submitted ? "Update my hand-in" : "Open my assignment"} <ArrowRight size={14} />
      </Link>
      <button type="button" className={styles.extensionClose} aria-label="Dismiss" onClick={dismiss}><X size={16} /></button>
    </div>
  );
}
