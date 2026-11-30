"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, Mail, X } from "lucide-react";
import { useInternQuery } from "../useInternQuery";
import styles from "./email-progress.module.css";

/** How long a finished run stays on screen; runs with failures stay until dismissed. */
const DONE_MS = 8000;

function secondsUntil(iso) {
  const left = Math.round((Date.parse(iso || "") - Date.now()) / 1000);
  if (!Number.isFinite(left) || left <= 0) return "any moment";
  return left < 60 ? `${left}s` : `${Math.ceil(left / 60)} min`;
}

/**
 * The live "Sending emails" bar at the top of the dashboard. It covers every email staff actions
 * queue (offers, reminders, custom emails, invites, status updates…), fills up as they go out, and
 * says so when they're done or if any failed. It checks every couple of seconds while emails are
 * going out, and straight away after any change made in the dashboard.
 */
export default function EmailProgressBar() {
  const [since, setSince] = useState(null);
  const [doneAt, setDoneAt] = useState(null);
  const [, tick] = useState(0);
  const query = useInternQuery("email.progress", since ? { since } : {});
  const progress = query.data;
  const { refresh } = query;
  const active = Boolean(progress?.active);

  // Follow the run that just started, so the bar keeps counting the same batch.
  useEffect(() => {
    if (active && progress.since && progress.since !== since) { setSince(progress.since); setDoneAt(null); }
  }, [active, progress?.since, since]);
  // When it finishes, keep the summary up briefly (or until dismissed, if anything failed).
  useEffect(() => {
    if (since && progress && !active && progress.since === since && !doneAt) setDoneAt(Date.now());
  }, [since, progress, active, doneAt]);
  useEffect(() => {
    if (!doneAt || progress?.failed) return undefined;
    const timer = setTimeout(() => { setSince(null); setDoneAt(null); }, DONE_MS);
    return () => clearTimeout(timer);
  }, [doneAt, progress?.failed]);
  // Every 2 s while sending (and the retry countdown ticks), otherwise every 15 s.
  useEffect(() => {
    const timer = setInterval(() => { void refresh(); tick((n) => n + 1); }, active ? 2000 : 15000);
    return () => clearInterval(timer);
  }, [active, refresh]);

  if (!progress || (!active && !since) || !progress.total) return null;
  const done = progress.sent + progress.failed + progress.skipped;
  const pct = Math.round((done / progress.total) * 100);
  const groups = progress.groups.map((group) => `${group.label}${progress.groups.length > 1 || group.total > 1 ? ` (${group.total})` : ""}`).join(" · ");
  const tone = active ? "active" : progress.failed ? "failed" : "done";
  const noun = (n) => (n === 1 ? "email" : "emails");
  let title;
  if (active) title = `Sending ${noun(progress.total)}… ${done} of ${progress.total} done`;
  else if (progress.failed) title = `${progress.sent} sent, ${progress.failed} failed`;
  else title = progress.total === progress.sent ? `All ${progress.total} ${noun(progress.total)} sent` : `Done: ${progress.sent} sent${progress.skipped ? `, ${progress.skipped} not needed` : ""}`;
  const extra = [
    progress.retrying ? `${progress.retrying} retrying, next try in ${secondsUntil(progress.nextRetryAt)}` : "",
    progress.failed && active ? `${progress.failed} failed` : "",
    progress.skipped && active ? `${progress.skipped} not needed` : "",
  ].filter(Boolean).join(" · ");

  return (
    <div className={styles.bar} data-tone={tone} role="status" aria-live="polite">
      <div className={styles.row}>
        <span className={styles.icon} aria-hidden="true">
          {tone === "active" ? <Mail size={16} /> : tone === "failed" ? <CircleAlert size={16} /> : <CheckCircle2 size={16} />}
        </span>
        <span className={styles.text}>
          <strong>{title}</strong>
          <small>{groups}{extra ? ` — ${extra}` : ""}</small>
          {!active && progress.errors?.[0] && <small className={styles.error}>{progress.errors[0]}</small>}
        </span>
        <span className={styles.pct}>{pct}%</span>
        {!active && (
          <button type="button" className={styles.close} aria-label="Dismiss" onClick={() => { setSince(null); setDoneAt(null); }}>
            <X size={15} />
          </button>
        )}
      </div>
      <div className={styles.track} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Emails sent">
        <span className={styles.fill} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
