"use client";

import { Fragment, useRef, useState } from "react";
import { Check, CircleAlert, CircleX, Clock, Copy, ExternalLink, RotateCcw, ShieldCheck, TriangleAlert } from "lucide-react";
import { dayLabel } from "@/lib/intern/assistant-history.mjs";
import { approvalFields, messageTime } from "@/lib/intern/assistant-ui.mjs";
import { ActivityDots } from "./AssistantLoader";
import styles from "./action-card.module.css";

const STATUS = {
  approved: "Working on it…",
  executed: "Done",
  failed: "This change couldn’t be completed.",
  rejected: "Declined",
  expired: "Expired. Ask again for a fresh card.",
};

function ActionResult({ action, link, working, disabled, onRetry }) {
  const { status, canRetry } = action;
  const pending = status === "approved" && !canRetry;
  const complete = status === "executed";
  const privateLink = complete && (action.tool === "get_meeting_link" || action.tool === "get_slack_invite_link");
  const showLink = complete && /^https:\/\//i.test(link?.url);
  const Icon = complete ? Check : status === "expired" ? Clock : status === "rejected" ? CircleX : CircleAlert;
  let label = STATUS[status];
  if (complete && action.outcome) label = action.outcome;
  if (privateLink && !showLink) label = "This private link isn’t saved in chat history. Ask again for a new link.";
  if (status === "failed" && action.error) label = action.error;
  if (canRetry) label = "We couldn’t confirm this went through.";
  return (
    <>
      <div className={styles.result} role="status" data-status={status}>
        {pending ? <ActivityDots /> : <Icon size={17} aria-hidden="true" />}
        <span dir="auto">{label}</span>
      </div>
      {canRetry && (
        <button type="button" className={styles.secondary} onClick={onRetry} disabled={disabled || Boolean(working)}>
          {working ? <ActivityDots /> : <RotateCcw size={15} aria-hidden="true" />} Try again
        </button>
      )}
      {showLink && link.copy && <CopyLink url={link.url} />}
      {showLink && !link.copy && (
        <a className={styles.link} href={link.url} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={16} aria-hidden="true" /> {link.label}
        </a>
      )}
    </>
  );
}

/** A link to share: shown once, never saved in the chat. */
function CopyLink({ url }) {
  const [copied, setCopied] = useState(false);
  const field = useRef(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); }
    catch { field.current?.select(); }
  };
  return (
    <div className={styles.edit}>
      <input ref={field} type="text" dir="ltr" readOnly value={url} aria-label="Private link" onFocus={event => event.target.select()} />
      <button type="button" className={styles.secondary} onClick={copy}>
        {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />} {copied ? "Copied" : "Copy link"}
      </button>
    </div>
  );
}

function EditableField({ field, value, onChange, disabled }) {
  const number = field.type === "number";
  const props = { value, onChange, disabled, dir: "auto", required: !field.optional, autoComplete: "off" };
  return (
    <label className={styles.edit}>
      <span>{field.label}{field.optional && !field.label.includes("(optional)") && <span className={styles.optional}> (optional)</span>}</span>
      {field.type === "textarea"
        ? <textarea {...props} rows={3} minLength={field.min} maxLength={field.max} />
        : <input {...props} type={number ? "number" : field.type === "url" ? "url" : "text"}
            min={number ? field.min : undefined} max={number ? field.max : undefined}
            minLength={number ? undefined : field.min} maxLength={number ? undefined : field.max}
            step={number ? (field.integer ? 1 : "any") : undefined} />}
    </label>
  );
}

/** Only the portal can apply a change. Preserve its preview, editable fields and confirmation phrase. */
export default function ActionCard({ action, link, onApprove, onReject, disabled = false }) {
  const editable = action.editable || [];
  const [values, setValues] = useState(() => Object.fromEntries(editable.map(field => [field.name, field.value ?? ""])));
  const [typed, setTyped] = useState("");
  const [file, setFile] = useState(null);
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const proposed = action.status === "proposed";
  const serious = proposed && Boolean(action.confirmPhrase);
  const ready = (!serious || typed.trim().toLowerCase() === action.confirmPhrase.toLowerCase()) && (!action.file || Boolean(file));
  const blocked = disabled || Boolean(working);
  const title = action.preview?.title || action.title;
  const expiry = proposed && action.decideBy ? messageTime(action.decideBy) : null;
  // A card from another AI tool lasts a day, so the time alone could be read as today's.
  const expiryDay = expiry ? dayLabel(expiry.iso) : "";
  const Icon = serious ? TriangleAlert : ShieldCheck;
  const fields = approvalFields(action);

  const run = async (operation, request) => {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setWorking(operation);
    setError("");
    try {
      const problem = await request();
      if (problem) setError(problem);
    } catch {
      setError("We couldn’t confirm the result. Check the portal and try again.");
    } finally {
      inFlight.current = false;
      setWorking("");
    }
  };
  const approve = () => {
    if (!ready) return;
    const edits = Object.fromEntries(editable
      .filter(field => String(values[field.name] ?? "") !== String(field.value ?? ""))
      .map(field => [field.name, values[field.name]]));
    void run("approve", () => onApprove(action, { typedText: serious ? typed : undefined, edits, ...(action.file ? { file } : {}) }));
  };

  return (
    <div className={styles.card} data-serious={serious || undefined} role="group"
      aria-label={proposed ? `Change to approve: ${title}` : title} aria-busy={Boolean(working)}>
      <div className={styles.heading}>
        <Icon size={18} aria-hidden="true" />
        <strong dir="auto">{title}</strong>
      </div>

      {action.from && <p className={styles.note}>Prepared by another AI tool, with the key <strong dir="auto">{action.from}</strong>.</p>}
      {proposed && action.tool === "update_my_profile" && editable.length > 0 && (
        <p className={styles.note}>This comparison shows the original proposal. Your edits below will be used when you approve.</p>
      )}
      {proposed && action.notice && <p className={styles.notice} role="status">{action.notice}</p>}
      {fields.length > 0 && (
        <dl className={styles.fields}>
          {fields.map(field => (
            <Fragment key={field.label}>
              <dt>{field.label}</dt>
              <dd dir="auto">{field.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {proposed && editable.map(field => (
        <EditableField key={field.name} field={field} value={values[field.name] ?? ""} disabled={Boolean(working)}
          onChange={event => setValues({ ...values, [field.name]: event.target.value })} />
      ))}
      {action.preview?.note && <p className={styles.note} dir="auto">{action.preview.note}</p>}
      {serious && (
        <label className={styles.edit}>
          <span>Type <strong className={styles.phrase}>{action.confirmPhrase}</strong> to confirm</span>
          <input type="text" dir="ltr" autoComplete="off" autoCorrect="off" spellCheck={false} required
            value={typed} onChange={event => setTyped(event.target.value)} disabled={Boolean(working)} />
        </label>
      )}
      {proposed && action.file && (
        <label className={styles.edit}>
          <span>{action.file.label}</span>
          <input type="file" accept={action.file.accept} required disabled={Boolean(working)}
            onChange={event => setFile(event.target.files?.[0] || null)} />
        </label>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}

      {proposed ? (
        <>
          {expiry && (
            <p className={styles.expiry}>
              <Clock size={14} aria-hidden="true" />
              <span>Card expires at <time dir="ltr" dateTime={expiry.iso} title={expiry.full} aria-label={expiry.full}>{expiryDay === "Today" ? "" : `${expiryDay}, `}{expiry.short} IST</time></span>
            </p>
          )}
          <div className={styles.actions}>
            <button type="button" className={styles.approve} onClick={approve} disabled={blocked || !ready}>
              {working === "approve" ? <ActivityDots /> : <Check size={16} aria-hidden="true" />}
              {action.approveLabel || "Approve"}
            </button>
            <button type="button" className={styles.secondary} onClick={() => run("reject", () => onReject(action))} disabled={blocked}>
              {working === "reject" && <ActivityDots />}
              {serious ? "Cancel" : "Decline"}
            </button>
          </div>
        </>
      ) : (
        <ActionResult action={action} link={link} working={working} disabled={disabled}
          onRetry={() => run("retry", () => onApprove(action, {}))} />
      )}
    </div>
  );
}
