"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button, Panel } from "./DashboardUI";
import common from "./pages.module.css";
import styles from "./applicant.module.css";

/**
 * Admin-only: permanently erases an applicant. The admin types the
 * applicant's email to confirm, because this can't be undone.
 */
export default function EraseApplicantPanel({ application, commands, notify, onDeleted, onBusyChange }) {
  const router = useRouter();
  const [confirmEmail, setConfirmEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!application) return null;
  const matches = confirmEmail.trim().toLowerCase() === String(application.email || "").toLowerCase();
  async function erase(event) {
    event.preventDefault();
    if (!matches || busy) return;
    setBusy(true);
    onBusyChange?.(true);
    setError("");
    try {
      const result = await commands.eraseApplicant(application.id, confirmEmail.trim());
      if (!result.ok) { setError(typeof result.error === "string" ? result.error : result.error?.message || "Could not erase this applicant."); return; }
      const left = result.data?.notes || [];
      notify(["The applicant's data was permanently erased.", ...left].join(" "));
      if (onDeleted) onDeleted(application.id);
      else router.replace("/intern/dashboard/applications");
    } catch {
      setError("Could not erase this applicant. Please try again.");
    } finally { setBusy(false); onBusyChange?.(false); }
  }
  return <Panel>
    <h2 className={styles.panelHeading} data-tone="danger"><Trash2 size={16} aria-hidden="true" /> Delete application</h2>
    <p className={styles.panelLead}>Permanently deletes this application and everything recorded about the applicant: account, files, messages, attendance, reviews and internship records. They are also taken off Zoom meetings and out of Quidlo. Only the staff log stays. It can’t be undone, and active interns must be completed or dropped first.</p>
    <form className={styles.recoveryForm} onSubmit={erase}>
      <label className={common.field}>Type {application.email} to confirm<input type="email" required value={confirmEmail} onChange={event => setConfirmEmail(event.target.value)} autoComplete="off" spellCheck={false}/></label>
      {error && <p className={styles.panelError} role="alert">{error}</p>}
      <Button type="submit" variant="danger" disabled={!matches || busy}>{busy ? "Deleting…" : "Delete permanently"}</Button>
    </form>
  </Panel>;
}
