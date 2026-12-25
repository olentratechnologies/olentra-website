"use client";

import { useEffect, useRef, useState } from "react";
import { Bell, Check, ChevronDown, CircleAlert, Copy, Pause, Play, RotateCcw, Square, SquarePen, ThumbsDown, ThumbsUp, Volume2 } from "lucide-react";
import { Tip } from "@/components/intern/dashboard/kit/primitives";
import { messageTime, plainText } from "@/lib/intern/assistant-ui.mjs";
import { AssistantMark } from "./AssistantHeader";
import { ActivityDots } from "./AssistantLoader";
import { SuggestionChips } from "./AssistantWelcome";
import AnswerText from "./AnswerText";
import styles from "./message.module.css";

const REASONS = [["wrong", "Wrong information"], ["not_mine", "Not about my data"], ["not_done", "Didn't do what I asked"], ["too_long", "Too long or unclear"], ["other", "Something else"]];
/** Copies text and says so. Falls back to a hidden textarea where the Clipboard API isn't allowed. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
      area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
      document.body.append(area);
      area.select();
      const done = document.execCommand("copy");
      area.remove();
      return done;
    } catch {
      return false;
    }
  }
}

function Time({ at }) {
  const time = at ? messageTime(at) : null;
  if (!time) return null;
  return <Tip content={time.full}><time className={styles.time} dateTime={time.iso} aria-label={time.full}>{time.short}</time></Tip>;
}

/** Why a thumbs-down: a reason and an optional comment, sent only when the person chooses. */
function FeedbackForm({ onSend, onCancel }) {
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const firstRef = useRef(null);
  useEffect(() => { firstRef.current?.focus(); }, []);
  const send = async event => { event.preventDefault(); setSending(true); await onSend({ reason, comment: comment.trim() }); setSending(false); };
  return (
    <form className={styles.feedbackForm} onSubmit={send} aria-label="What went wrong?">
      <fieldset>
        <legend>What went wrong? (optional)</legend>
        <div className={styles.reasons}>
          {REASONS.map(([value, label], index) => (
            <label key={value} className={reason === value ? styles.reasonOn : undefined}>
              <input ref={index === 0 ? firstRef : undefined} type="radio" name="reason" value={value} checked={reason === value} onChange={() => setReason(value)} /> {label}
            </label>
          ))}
        </div>
      </fieldset>
      <label className={styles.cardEdit}>Tell us more (optional, shared with staff along with your question)
        <textarea dir="auto" rows={2} maxLength={500} value={comment} onChange={event => setComment(event.target.value)} />
      </label>
      <div className={styles.cardActions}>
        <button type="submit" className={styles.approve} disabled={sending}>Send feedback</button>
        <button type="button" className={styles.decline} onClick={onCancel}>Skip</button>
      </div>
    </form>
  );
}

/** The small buttons under an answer: Copy, Read aloud, thumbs, and Try again on the latest one. */
function AnswerActions({ row, latest, busy, onRetry, onAnnounce, speech, feedbackOn, onRate }) {
  const [copied, setCopied] = useState(false);
  const [asking, setAsking] = useState(false);
  const reading = speech.supported && speech.speakingId === row.id;
  const rate = async (rating, extra) => {
    const next = row.rating === rating && !extra ? null : rating;
    const ok = await onRate(row, next, extra);
    if (!ok) return;
    if (next === "down" && !extra) setAsking(true);
    else { setAsking(false); onAnnounce(next ? "Thanks for your feedback." : "Feedback removed."); }
  };
  const copy = async () => {
    const ok = await copyText(plainText(row.text));
    onAnnounce(ok ? "Answer copied." : "Couldn't copy. Select the text and copy it instead.");
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2000); }
  };
  return (
    <div className={styles.actions}>
      <Time at={row.at} />
      {row.text && (
        <Tip content={copied ? "Copied" : "Copy"}>
          <button type="button" onClick={copy} aria-label={copied ? "Copied" : "Copy answer"}>{copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}</button>
        </Tip>
      )}
      {row.text && speech.supported && (reading ? (
        <>
          {speech.loading
            ? <span className={styles.voiceLoading} role="status"><ActivityDots /><span className={styles.srOnly}>Getting the voice…</span></span>
            : speech.paused
            ? <Tip content="Resume"><button type="button" onClick={speech.resume} aria-label="Resume reading"><Play size={16} aria-hidden="true" /></button></Tip>
            : <Tip content="Pause"><button type="button" onClick={speech.pause} aria-label="Pause reading"><Pause size={16} aria-hidden="true" /></button></Tip>}
          <Tip content="Stop reading"><button type="button" onClick={speech.stop} aria-label="Stop reading"><Square size={13} aria-hidden="true" /></button></Tip>
          <Tip content="Reading speed"><button type="button" className={styles.rate} onClick={speech.nextRate} aria-label={`Reading speed ${speech.rate} times. Change speed`}>{speech.rate}×</button></Tip>
        </>
      ) : (
        <Tip content="Read aloud"><button type="button" onClick={() => speech.play(row.id, row.text, row.status === "done" ? row.turnId : null)} aria-label="Read answer aloud"><Volume2 size={16} aria-hidden="true" /></button></Tip>
      ))}
      {feedbackOn && row.turnId && row.status === "done" && row.text && (
        <>
          <Tip content="Good answer"><button type="button" onClick={() => rate("up")} aria-label="Good answer" aria-pressed={row.rating === "up"} className={row.rating === "up" ? styles.on : undefined}><ThumbsUp size={16} aria-hidden="true" /></button></Tip>
          <Tip content="Bad answer"><button type="button" onClick={() => rate("down")} aria-label="Bad answer" aria-pressed={row.rating === "down"} className={row.rating === "down" ? styles.on : undefined}><ThumbsDown size={16} aria-hidden="true" /></button></Tip>
        </>
      )}
      {latest && !busy && (
        <Tip content="Ask again">
          <button type="button" onClick={onRetry} aria-label="Try again: ask the same question again"><RotateCcw size={16} aria-hidden="true" /></button>
        </Tip>
      )}
      {asking && <FeedbackForm onSend={extra => rate("down", extra)} onCancel={() => { setAsking(false); onAnnounce("Thanks for your feedback."); }} />}
    </div>
  );
}

function LookupSummary({ steps }) {
  const checked = steps.filter(step => step.ok !== null);
  if (!checked.length) return null;
  const issue = checked.some(step => !step.ok);
  return (
    <details className={styles.lookups}>
      <summary>
        {issue ? <CircleAlert size={15} /> : <Check size={15} />}
        {checked.length === 1 ? checked[0].title : checked.length + " portal checks"}
        <ChevronDown size={14} />
      </summary>
      <ul aria-label="What the assistant checked">
        {checked.map(step => (
          <li key={step.id}>
            {step.ok ? <Check size={14} /> : <CircleAlert size={14} />}
            {step.title}{!step.ok && " — unavailable"}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function AssistantStatus({ children }) {
  return <div className={styles.progress} aria-hidden="true"><ActivityDots />{children}</div>;
}

export default function AssistantMessage({
  staff, row, latest, busy, onEdit, onRetry, onRate, onAnnounce, onAsk, speech, feedbackOn,
  progress, children,
}) {
  if (row.role === "update") {
    return (
      <p className={styles.update}>
        <Bell size={15} aria-hidden="true" />
        <span className={styles.srOnly}>Portal update</span>
        <span dir="auto">{row.text}</span>
      </p>
    );
  }
  if (row.role === "user") {
    return (
      <div className={styles.userRow}>
        <span className={styles.srOnly}>You said </span>
        <div className={styles.user} dir="auto">{row.text}</div>
        <div className={styles.actions}>
          {latest && !busy && (
            <Tip content="Edit and ask again">
              <button type="button" onClick={onEdit} aria-label="Edit your last question"><SquarePen size={15} aria-hidden="true" /></button>
            </Tip>
          )}
          <Time at={row.at} />
        </div>
      </div>
    );
  }

  const streaming = row.status === "streaming";
  return (
    <div className={styles.assistant}>
      <div className={styles.author}><AssistantMark size={22} /> Olentra</div>
      {row.steps?.length > 0 && <LookupSummary steps={row.steps} />}
      {row.text && <div className={styles.text} dir="auto"><AnswerText text={row.text} staff={staff} /></div>}
      {streaming && progress && <AssistantStatus>{progress}</AssistantStatus>}
      {row.status === "cancelled" && <p className={styles.meta}>Answer stopped.</p>}
      {row.error && <p className={styles.error}>{row.error}</p>}
      {children}
      {!streaming && (
        <AnswerActions
          row={row} latest={latest} busy={busy} onRetry={onRetry} onAnnounce={onAnnounce}
          speech={speech} feedbackOn={feedbackOn} onRate={onRate}
        />
      )}
      {latest && row.status === "done" && row.followUps?.length > 0 && (
        <SuggestionChips questions={row.followUps} onAsk={onAsk} disabled={busy} label="Suggested follow-up questions" />
      )}
    </div>
  );
}
