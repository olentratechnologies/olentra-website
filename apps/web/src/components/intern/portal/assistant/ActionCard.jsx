"use client";

import { Fragment, useState } from "react";
import { Check, CircleAlert, Clock, ExternalLink, LoaderCircle, ShieldCheck } from "lucide-react";
import styles from "./assistant.module.css";

const STATUS = {
  approved: "Working on it…",
  executed: "Done",
  failed: "Couldn't be done",
  rejected: "Declined",
  expired: "Expired. Ask again for a fresh card.",
};
const timeOf = iso => { try { return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)); } catch { return ""; } };

/**
 * A change the assistant prepared. It shows exactly what the portal will do; nothing happens until
 * the person approves (serious ones also need a typed word). Editable fields can be changed first.
 */
export default function ActionCard({ action, link, onApprove, onReject }) {
  const [values, setValues] = useState(() => Object.fromEntries((action.editable || []).map(field => [field.name, field.value ?? ""])));
  const [typed, setTyped] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const proposed = action.status === "proposed";
  const serious = Boolean(action.confirmPhrase);
  const ready = !serious || typed.trim().toUpperCase() === action.confirmPhrase;
  const run = async fn => { setWorking(true); setError(""); const problem = await fn(); setWorking(false); if (problem) setError(problem); };
  const approve = () => run(() => {
    const edits = Object.fromEntries((action.editable || []).filter(field => String(values[field.name] ?? "") !== String(field.value ?? "")).map(field => [field.name, values[field.name]]));
    return onApprove(action, { typedText: serious ? typed : undefined, edits });
  });
  return (
    <div className={`${styles.card} ${serious ? styles.cardSerious : ""}`} role="group" aria-label={`Change to approve: ${action.preview?.title || action.title}`}>
      <div className={styles.cardHead}><ShieldCheck size={15} aria-hidden="true" /> <strong>{action.preview?.title || action.title}</strong></div>
      {action.preview?.fields?.length > 0 && (
        <dl className={styles.cardFields}>
          {action.preview.fields.filter(field => !(proposed && (action.editable || []).some(edit => edit.label === field.label))).map(field => <Fragment key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></Fragment>)}
        </dl>
      )}
      {proposed && (action.editable || []).map(field => (
        <label key={field.name} className={styles.cardEdit}>{field.label}
          {field.type === "textarea"
            ? <textarea rows={3} maxLength={field.max} value={values[field.name] ?? ""} onChange={event => setValues(old => ({ ...old, [field.name]: event.target.value }))} />
            : <input type={field.type === "number" ? "number" : field.type === "url" ? "url" : "text"} min={field.min} max={field.type === "number" ? field.max : undefined} maxLength={field.type === "number" ? undefined : field.max} step={field.type === "number" ? (field.integer ? 1 : "any") : undefined} value={values[field.name] ?? ""} onChange={event => setValues(old => ({ ...old, [field.name]: event.target.value }))} />}
        </label>
      ))}
      {action.preview?.note && <p className={styles.cardNote}>{action.preview.note}</p>}
      {proposed && serious && (
        <label className={styles.cardEdit}>Type <strong>{action.confirmPhrase}</strong> to confirm
          <input value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" />
        </label>
      )}
      {proposed ? (
        <div className={styles.cardActions}>
          <button type="button" className={styles.approve} onClick={approve} disabled={working || !ready}>{working ? <LoaderCircle size={14} className={styles.spin} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} {action.approveLabel || "Approve"}</button>
          <button type="button" className={styles.decline} onClick={() => run(() => onReject(action))} disabled={working}>Decline</button>
          <span className={styles.cardMeta}><Clock size={12} aria-hidden="true" /> until {timeOf(action.decideBy)}</span>
        </div>
      ) : (
        <p className={`${styles.cardStatus} ${styles[`status_${action.status}`] || ""}`}>
          {action.status === "executed" ? <Check size={14} aria-hidden="true" /> : action.status === "approved" ? <LoaderCircle size={14} className={styles.spin} aria-hidden="true" /> : <CircleAlert size={14} aria-hidden="true" />}
          {" "}{action.status === "executed" ? action.outcome || STATUS.executed : action.status === "failed" ? action.error || STATUS.failed : action.canRetry ? "We couldn't confirm this went through." : STATUS[action.status]}
          {action.canRetry && <button type="button" className={styles.retry} onClick={() => run(() => onApprove(action, {}))} disabled={working}>Try again</button>}
        </p>
      )}
      {link && <a className={styles.cardLink} href={link.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden="true" /> {link.label}</a>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  );
}
