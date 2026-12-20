"use client";

import { useState } from "react";
import { useScope } from "./ScheduleSplit";
import Link from "next/link";
import { ChevronDown, ChevronRight, Eye, FileText, ShieldCheck } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import { Button, Modal, SearchBox, formatDate } from "./DashboardUI";
import OnboardingDocumentsReview from "./OnboardingDocumentsReview";
import ResumeViewer from "./ResumeViewer";

import { downloadAttachment } from "@/lib/intern-attachments.mjs";
import styles from "./offers.module.css";

/** The server takes this many per request; bigger selections go in chunks. */
const CHUNK = 100;

/**
 * "Review onboarding": everyone who submitted onboarding and is waiting for approval. Expand a row to
 * check their details and documents; "Approve selected" approves their waiting documents and their
 * onboarding in one click, so they become active interns and can see projects and tasks.
 * `renderTrigger({ open, count, ready, loading, error, retry })` replaces the default button.
 */
export default function OnboardingApprovals({ view, renderTrigger }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { commands, notify } = useDashboard();
  const queue = useInternQuery("onboarding.reviewQueue", scoped);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(() => new Set());
  const [expanded, setExpanded] = useState(null);
  const [run, setRun] = useState(null); // { done, total }
  // The résumé open full screen, on top of this list. Submitting onboarding puts its résumé on the application.
  const [resumeOf, setResumeOf] = useState(null);
  const busy = Boolean(run);
  const items = queue.data?.items || [];
  const checklist = queue.data?.checklist || [];
  const term = search.trim().toLowerCase();
  const shown = term ? items.filter((item) => `${item.name} ${item.email} ${item.program}`.toLowerCase().includes(term)) : items;
  const shownReady = shown.filter((item) => item.ready);
  const allShownChosen = shownReady.length > 0 && shownReady.every((item) => chosen.has(item.applicationId));
  const picked = items.filter((item) => item.ready && chosen.has(item.applicationId));

  function openDialog() {
    setChosen(new Set(items.filter((item) => item.ready).map((item) => item.applicationId)));
    setSearch("");
    setExpanded(null);
    setOpen(true);
  }
  function toggle(id) {
    setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleShown() {
    setChosen((current) => {
      const next = new Set(current);
      for (const item of shownReady) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
      return next;
    });
  }
  async function approve() {
    const ids = picked.map((item) => item.applicationId);
    let approved = 0;
    const skipped = [];
    setRun({ done: 0, total: ids.length });
    try {
      for (let start = 0; start < ids.length; start += CHUNK) {
        const result = await commands.approveOnboardingMany(ids.slice(start, start + CHUNK));
        if (!result.ok) { notify(`${typeof result.error === "string" ? result.error : "Couldn’t finish approving."}${approved ? ` ${approved} approved before it stopped.` : ""}`); break; }
        approved += result.data.approved || 0;
        skipped.push(...(result.data.skipped || []));
        setRun({ done: Math.min(ids.length, start + CHUNK), total: ids.length });
      }
      if (approved || skipped.length) notify(`Onboarding approved for ${approved} ${approved === 1 ? "intern" : "interns"}. They can now see their projects and tasks, and the approval emails are going out.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      setChosen(new Set());
      await queue.refresh();
    } finally { setRun(null); }
  }

  const count = picked.length;
  const readyCount = items.filter((item) => item.ready).length;
  return (
    <>
      {renderTrigger ? renderTrigger({ open: openDialog, count: items.length, ready: readyCount, loading: !queue.data && !queue.error, error: Boolean(queue.error && !queue.data), retry: queue.refresh }) : (
        <Button variant="secondary" onClick={openDialog} disabled={!queue.data || !items.length} title="Interns who submitted onboarding and are waiting for your approval">
          <ShieldCheck size={15} /> Review onboarding{queue.data ? ` (${items.length})` : ""}
        </Button>
      )}
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Review & approve onboarding" description="Everyone who submitted onboarding and is waiting for approval. Expand a row to check their details and documents. “Approve selected” approves their uploaded documents and their onboarding; they become active interns, can see projects and tasks, and get the “Onboarding approved” email." className={styles.approvalsModal}>
        <div className={styles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, email or role…" />
          <label className={styles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownReady.length || busy} onChange={toggleShown} /> Select all ready{term ? " shown" : ""} ({shownReady.length})
          </label>
        </div>
        <ul className={styles.reminderList}>
          {shown.map((item) => {
            const isOpen = expanded === item.applicationId;
            const uploaded = checklist.filter((doc) => item.documents?.[doc.id]).length;
            return (
              <li key={item.applicationId} data-disabled={!item.ready}>
                <div className={styles.approvalRow}>
                  <input type="checkbox" aria-label={`Approve ${item.name || item.email}`} checked={item.ready && chosen.has(item.applicationId)} disabled={!item.ready || busy} onChange={() => toggle(item.applicationId)} />
                  <button type="button" className={styles.approvalToggle} onClick={() => setExpanded(isOpen ? null : item.applicationId)} aria-expanded={isOpen}>
                    {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    <span>
                      <strong>{item.name || item.email}</strong>
                      <small>{item.email}{item.program ? ` · ${item.program}` : ""}{item.startOn ? ` · starts ${formatDate(item.startOn)}` : ""}{item.submittedOn ? ` · submitted ${formatDate(item.submittedOn)}` : ""}</small>
                      {checklist.length > 0 && <small>Documents: {uploaded} of {checklist.length} uploaded{item.pendingDocs.length ? `, ${item.pendingDocs.length} to approve` : ""}</small>}
                    </span>
                  </button>
                  <span className={styles.delivery} data-status={item.ready ? "sent" : "failed"} title={item.blocked || "Ready to approve"}>{item.ready ? "Ready" : "Not ready"}</span>
                </div>
                {!item.ready && <small className={styles.deadlineChange} style={{ padding: "0 12px 8px 40px", display: "block" }}>{item.blocked}</small>}
                {isOpen && (
                  <div className={styles.approvalDetails}>
                    <dl>
                      <div><dt>Phone</dt><dd>{item.details.phone || "—"}</dd></div>
                      <div><dt>College</dt><dd>{item.details.college || "—"}</dd></div>
                      <div><dt>Location</dt><dd>{item.details.location || "—"}</dd></div>
                      <div><dt>Skills</dt><dd>{item.details.skills.length ? item.details.skills.join(", ") : "—"}</dd></div>
                      <div><dt>Program terms</dt><dd>{item.details.acknowledged ? "Acknowledged" : "Not acknowledged"}</dd></div>
                      <div><dt>Résumé</dt><dd>{item.details.resumeAttachmentId ? <><Button variant="ghost" onClick={() => setResumeOf({ id: item.applicationId, name: item.name || item.email })}><Eye size={14} /> View</Button><Button variant="ghost" onClick={() => void downloadAttachment(item.details.resumeAttachmentId).catch(() => notify("This résumé is unavailable."))}><FileText size={14} /> Download</Button></> : "—"}</dd></div>
                    </dl>
                    <OnboardingDocumentsReview applicationId={item.applicationId} checklist={checklist} documents={item.documents} locked={busy} commands={commands} notify={notify} onReviewed={() => queue.refresh()} />
                    <Link href={`/intern/dashboard/applications/${item.applicationId}`} className={styles.open}>Open applicant</Link>
                  </div>
                )}
              </li>
            );
          })}
          {!shown.length && <li className={styles.reminderEmpty}>{term ? `No one matches “${search}”.` : "No one is waiting for onboarding approval."}</li>}
        </ul>
        {run && (
          <div className={styles.runProgress} role="progressbar" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done} aria-label="Approving">
            <span>Approving… {run.done} of {run.total}</span>
            <div><span style={{ width: `${Math.round((run.done / Math.max(1, run.total)) * 100)}%` }} /></div>
          </div>
        )}
        <div className={styles.reminderActions}>
          <span className={styles.reminderNote}>{count} of {readyCount} ready selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void approve()} disabled={busy || !count || queue.refreshing}><ShieldCheck size={15} /> {busy ? "Approving…" : `Approve selected (${count})`}</Button>
        </div>
      </Modal>
      {resumeOf && <ResumeViewer application={resumeOf} open onOpenChange={(next) => { if (!next) setResumeOf(null); }} />}
    </>
  );
}
