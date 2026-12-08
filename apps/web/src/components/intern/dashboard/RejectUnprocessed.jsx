"use client";

import { useEffect, useState } from "react";
import { useScope } from "./ScheduleSplit";
import { UserX } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import { Button, Modal, SearchBox, StatusBadge } from "./DashboardUI";
import { DELIVERY_HELP, DELIVERY_LABELS, DELIVERY_ORDER, DeliveryBadge } from "./DeliveryStatus";
import styles from "./offers.module.css";

/** The server takes this many per request; bigger selections go in chunks. */
const CHUNK = 100;
const REJECTION_HELP = { ...DELIVERY_HELP, skipped: "Not sent: rejection emails were off in Settings, or the decision changed before it went out." };
const SHOW = [
  { id: "all", label: "Everyone" },
  { id: "unprocessed", label: "Not processed yet" },
  { id: "no-email", label: "Rejected, never emailed" },
];
const appliedLabel = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");

/**
 * "Reject unprocessed": everyone still at Applied or Under Review, plus anyone rejected earlier who
 * never got the rejection email. Rejects the ticked ones and sends the "Application not selected"
 * email, even if Settings → Rejection emails is off. Admin only.
 */
/**
 * `renderTrigger({ open, count, disabled })`, when given, draws the button that opens the dialog
 * (the redesigned Applications page uses its own button); otherwise the original button is shown.
 */
export default function RejectUnprocessed({ view, onDone, renderTrigger }) {
  const { commands, notify } = useDashboard();
  // Only the page's batch and schedule: the dialog never reaches applicants the page isn't showing.
  const { params } = useScope(view);
  const listing = useInternQuery("application.unprocessed", params);
  const [open, setOpen] = useState(false);
  const [show, setShow] = useState("all");
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(() => new Set());
  const [sendEmail, setSendEmail] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [run, setRun] = useState(null); // { done, total }
  const busy = Boolean(run);
  const items = listing.data?.items || [];
  const counts = { unprocessed: listing.data?.unprocessed || 0, "no-email": listing.data?.noEmail || 0 };
  const deliveryCounts = items.reduce((totals, item) => { if (item.delivery) totals[item.delivery.status] = (totals[item.delivery.status] || 0) + 1; return totals; }, {});
  const inFlight = Boolean(deliveryCounts.queued || deliveryCounts.retrying);
  const { refresh } = listing;
  useEffect(() => {
    if (!open || !inFlight) return undefined;
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [open, inFlight, refresh]);
  useEffect(() => { setConfirming(false); }, [chosen, sendEmail]);

  const pickable = (item) => !item.blocked && (sendEmail || item.group === "unprocessed");
  const term = search.trim().toLowerCase();
  const shown = items.filter((item) => (show === "all" || item.group === show) && (!term || `${item.name} ${item.email} ${item.program}`.toLowerCase().includes(term)));
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const picked = items.filter((item) => pickable(item) && chosen.has(item.applicationId));
  const toReject = picked.filter((item) => item.group === "unprocessed").length;
  const toEmailOnly = picked.length - toReject;

  function openDialog() {
    setChosen(new Set());
    setSearch("");
    setShow("all");
    setSendEmail(true);
    setOpen(true);
  }
  function toggle(id) {
    setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleShown() {
    setChosen((current) => {
      const next = new Set(current);
      for (const item of shownPickable) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
      return next;
    });
  }
  async function submit() {
    if (!confirming) { setConfirming(true); return; }
    const ids = picked.map((item) => item.applicationId);
    let rejected = 0, emailed = 0;
    const skipped = [];
    setRun({ done: 0, total: ids.length });
    try {
      for (let start = 0; start < ids.length; start += CHUNK) {
        const result = await commands.rejectApplications({ applicationIds: ids.slice(start, start + CHUNK), sendEmail });
        if (!result.ok) { notify(`${typeof result.error === "string" ? result.error : "Couldn’t finish."} ${rejected} rejected before it stopped.`); break; }
        rejected += result.data.rejected || 0;
        emailed += result.data.emailed || 0;
        skipped.push(...(result.data.skipped || []));
        setRun({ done: Math.min(ids.length, start + CHUNK), total: ids.length });
      }
      notify(`${rejected} ${rejected === 1 ? "application" : "applications"} rejected${emailed ? `, ${emailed} rejection ${emailed === 1 ? "email" : "emails"} on the way` : ""}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      setChosen(new Set());
      setConfirming(false);
      await listing.refresh();
      onDone?.();
    } finally { setRun(null); }
  }

  const actionLabel = [toReject ? `Reject ${toReject}` : "", sendEmail && picked.length ? `email ${picked.length}` : ""].filter(Boolean).join(" and ") || "Choose applicants";
  return (
    <>
      {renderTrigger ? renderTrigger({ open: openDialog, count: listing.data ? items.length : null, disabled: !listing.data || !items.length }) : (
        <Button variant="secondary" onClick={openDialog} disabled={!listing.data || !items.length} title="Reject applications nobody has processed, and send the rejection email">
          <UserX size={16} /> Reject unprocessed{listing.data ? ` (${items.length})` : ""}
        </Button>
      )}
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Reject unprocessed applications" description="Everyone still at Applied or Under Review, plus anyone rejected earlier who never got the rejection email. Ticked applicants are moved to Rejected and get the “Application not selected” email, even if rejection emails are off in Settings. You can edit that email in Settings → Automated emails.">
        <div className={styles.reminderToolbar}>
          <label className={styles.extendDays}>
            Show
            <select className={styles.select} value={show} onChange={(event) => setShow(event.target.value)} disabled={busy}>
              {SHOW.map((option) => <option key={option.id} value={option.id}>{option.label} ({option.id === "all" ? items.length : counts[option.id]})</option>)}
            </select>
          </label>
          <label className={styles.checkRow}>
            <input type="checkbox" checked={sendEmail} disabled={busy} onChange={(event) => setSendEmail(event.target.checked)} /> Email each one the rejection email
          </label>
        </div>
        <div className={styles.deliverySummary} role="status">
          <span>Rejection emails:</span>
          {DELIVERY_ORDER.filter((value) => deliveryCounts[value]).map((value) => <span key={value} className={styles.delivery} data-status={value}>{deliveryCounts[value]} {DELIVERY_LABELS[value].toLowerCase()}</span>)}
          {!Object.keys(deliveryCounts).length && <span>none sent to these applicants yet</span>}
          <Button variant="ghost" onClick={() => void listing.refresh()} disabled={listing.refreshing || busy}>{listing.refreshing ? "Refreshing…" : "Refresh"}</Button>
        </div>
        <div className={styles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, email or role…" />
          <label className={styles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length || busy} onChange={toggleShown} /> Select all{term || show !== "all" ? " shown" : ""} ({shownPickable.length})
          </label>
        </div>
        <ul className={styles.reminderList}>
          {shown.map((item) => {
            const disabled = !pickable(item) || busy;
            const reason = item.blocked || (!sendEmail && item.group === "no-email" ? "Already rejected; turn on the email to tell them." : "");
            return (
              <li key={item.applicationId} data-disabled={!pickable(item)}>
                <label>
                  <input type="checkbox" checked={pickable(item) && chosen.has(item.applicationId)} disabled={disabled} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email} <StatusBadge status={item.status} /></strong>
                    <small>{item.email}{item.program ? ` · ${item.program}` : ""}{item.appliedOn ? ` · applied ${appliedLabel(item.appliedOn)}` : ""}</small>
                    {reason && <small className={styles.deadlineChange}>{reason}</small>}
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty={item.group === "no-email" ? "Never emailed" : "Not rejected yet"} help={REJECTION_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={styles.reminderEmpty}>{term ? `No one matches “${search}”.` : "Nothing here: every application has been processed."}</li>}
        </ul>
        {run && (
          <div className={styles.runProgress} role="progressbar" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done} aria-label="Rejecting">
            <span>Rejecting… {run.done} of {run.total}</span>
            <div><span style={{ width: `${Math.round((run.done / Math.max(1, run.total)) * 100)}%` }} /></div>
          </div>
        )}
        <div className={styles.reminderActions}>
          <span className={styles.reminderNote}>
            {confirming && picked.length
              ? `Sure? ${toReject ? `${toReject} will be rejected` : ""}${toReject && toEmailOnly ? " and " : ""}${toEmailOnly ? `${toEmailOnly} already rejected will be emailed` : ""}${toReject && !sendEmail ? " without an email" : ""}.`
              : `${picked.length} selected`}
          </span>
          <Button variant="ghost" onClick={() => (confirming ? setConfirming(false) : setOpen(false))} disabled={busy}>{confirming ? "Back" : "Cancel"}</Button>
          <Button variant={confirming ? "danger" : "primary"} onClick={() => void submit()} disabled={busy || !picked.length || listing.refreshing}>
            <UserX size={15} /> {busy ? "Working…" : confirming ? `Yes, ${actionLabel.charAt(0).toLowerCase()}${actionLabel.slice(1)}` : actionLabel}
          </Button>
        </div>
      </Modal>
    </>
  );
}
