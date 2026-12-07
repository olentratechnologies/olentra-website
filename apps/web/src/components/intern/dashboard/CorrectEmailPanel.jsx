"use client";

import { useState } from "react";
import { MailCheck } from "lucide-react";
import { Button, Panel } from "./DashboardUI";
import common from "./pages.module.css";
import styles from "./applicant.module.css";
import { suggestEmailFix } from "@/lib/intern/email-typos.mjs";

const STATUS_EMAIL = { Shortlisted: "“You’re shortlisted” email", Selected: "“You’re selected” email" };

/**
 * Admin-only: corrects a mistyped applicant email (gmail.con, a missing letter)
 * on all their applications and their account, then re-sends what bounced.
 * Not offered once someone has joined: Slack, GitHub and Zoom use the address.
 */
export default function CorrectEmailPanel({ application, commands, notify }) {
  const suggestion = suggestEmailFix(application?.email);
  const [email, setEmail] = useState("");
  const [confirmation, setConfirmation] = useState(true);
  const [assignment, setAssignment] = useState(true);
  const [statusEmail, setStatusEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState([]);
  if (!application || application.status === "Joined") return null;
  const current = String(application.email || "").toLowerCase();
  const next = email.trim().toLowerCase();
  const nextTypo = next ? suggestEmailFix(next) : "";
  const statusLabel = STATUS_EMAIL[application.status];
  // Saving the current address again repairs offer copies an earlier correction missed (the server says if there are none).
  const repair = next === current;

  async function correct(event) {
    event.preventDefault();
    if (!next || busy) return;
    setBusy(true);
    setError("");
    setNotes([]);
    try {
      const result = await commands.correctEmail(application.id, next, application.version, { confirmation, assignment, status: Boolean(statusLabel) && statusEmail });
      if (!result.ok) { setError(typeof result.error === "string" ? result.error : result.error?.message || "Could not correct the email address."); return; }
      const { corrected, resent = [], assignment: assignmentProblem, offerNote } = result.data || {};
      notify(`${repair ? "Offer records now use" : "Email corrected to"} ${next}${corrected > 1 ? ` on ${corrected} applications` : ""}.${resent.length ? ` ${resent.length} email${resent.length === 1 ? "" : "s"} queued.` : ""}`);
      setEmail("");
      setNotes([assignment && assignmentProblem ? `Assignment not re-sent: ${assignmentProblem}` : "", offerNote || ""].filter(Boolean));
    } catch {
      setError("Could not correct the email address. Please try again.");
    } finally { setBusy(false); }
  }

  return <Panel>
    <h2 className={styles.panelHeading}><MailCheck size={16} aria-hidden="true" /> Correct email address</h2>
    <p className={styles.panelLead}>Use this when emails to <strong>{current}</strong> bounce because of a typo. It updates all of this person’s applications and their account, and signs them out.</p>
    {suggestion && <p className={styles.panelNote}>This looks mistyped. Did they mean <button type="button" className={styles.suggestButton} onClick={() => setEmail(suggestion)}>{suggestion}</button>?</p>}
    <form className={styles.recoveryForm} onSubmit={correct}>
      <label className={common.field}>Correct email address<input type="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} placeholder="name@gmail.com" autoComplete="off" spellCheck={false}/></label>
      {nextTypo && <p className={styles.panelNote} role="status">This also looks mistyped. Did you mean {nextTypo}?</p>}
      <fieldset className={styles.resendChoices}>
        <legend>Send again to the new address</legend>
        <label><input type="checkbox" checked={confirmation} onChange={event => setConfirmation(event.target.checked)}/> “Application received” email</label>
        <label><input type="checkbox" checked={assignment} onChange={event => setAssignment(event.target.checked)}/> Assignment link, if they have one that’s still open</label>
        {statusLabel && <label><input type="checkbox" checked={statusEmail} onChange={event => setStatusEmail(event.target.checked)}/> {statusLabel}</label>}
      </fieldset>
      {error && <p className={styles.panelError} role="alert">{error}</p>}
      {notes.map(note => <p key={note} className={styles.panelNote} role="status">{note}</p>)}
      <Button type="submit" disabled={!next || busy}>{busy ? "Saving…" : "Correct email"}</Button>
    </form>
  </Panel>;
}
