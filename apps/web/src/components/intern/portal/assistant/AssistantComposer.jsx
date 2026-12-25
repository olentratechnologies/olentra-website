"use client";

import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { ArrowUp, CircleAlert, Mic, MicOff, Square } from "lucide-react";
import { Tip } from "@/components/intern/dashboard/kit/primitives";
import { isComposingEnter } from "@/lib/intern/assistant-ui.mjs";
import styles from "./composer.module.css";

export const MAX_QUESTION = 2000;

const PLACEHOLDERS = {
  candidate: "Ask about your application…",
  offer_sent: "Ask about your offer…",
  offer_accepted: "Ask about next steps…",
  onboarding: "Ask about onboarding…",
  active: "Ask about your internship…",
  completed: "Ask about certificates…",
  inactive: "Ask about your status…",
  staff: "Ask about applicants, interns or offers…",
};

function fitDraft(field) {
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight}px`;
}

// On browsers without field-sizing, also reflow a draft when the panel changes width.
function useDraftHeight(inputRef, input) {
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (field && !window.CSS?.supports("field-sizing", "content")) fitDraft(field);
  }, [inputRef, input]);

  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!field || window.CSS?.supports("field-sizing", "content") || !window.ResizeObserver) return;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return;
      width = field.clientWidth;
      fitDraft(field);
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [inputRef]);
}

export default function AssistantComposer({
  input, setInput, inputRef, info, busy, blocked, loading, connected, canAsk,
  onAsk, onStop, onMic, dictation, voiceNote, onAcceptVoiceNote,
  onCancelVoiceNote, sendError, onAbout,
}) {
  const id = useId();
  const micRef = useRef(null);
  const consentRef = useRef(null);
  const remaining = info?.available ? info.remainingToday : null;
  const showCount = input.length >= MAX_QUESTION - 200;
  const canSend = canAsk && Boolean(input.trim());
  const showMic = info?.voiceInput && dictation.supported && !busy;
  const showConsent = showMic && voiceNote;
  const description = [showCount && `${id}-count`, remaining === 0 && `${id}-limit`].filter(Boolean).join(" ");

  useDraftHeight(inputRef, input);
  useEffect(() => {
    if (showConsent) consentRef.current?.focus();
  }, [showConsent]);

  function dismissConsent() {
    onCancelVoiceNote();
    micRef.current?.focus();
  }
  function submit() {
    if (!canSend) return;
    if (showConsent) onCancelVoiceNote();
    void onAsk();
  }

  return (
    <div className={styles.dock} onKeyDown={event => {
      if (showConsent && event.key === "Escape") {
        event.stopPropagation();
        dismissConsent();
      }
    }}>
      <div className={styles.notices}>
        {[sendError, dictation.error].map((error, index) => error && (
          <p key={index} className={styles.error} role="alert">
            <CircleAlert size={16} aria-hidden="true" /> <bdi>{error}</bdi>
          </p>
        ))}
        {remaining === 0 && (
          <p className={styles.limit} id={`${id}-limit`} role="status">
            You’ve reached today’s question limit. {info?.suggestionStage === "staff" ? "It resets at midnight, India time." : <>For help, open <strong>More options</strong> and choose <strong>Talk to a person</strong>.</>}
          </p>
        )}
        {showConsent && (
          <div className={styles.consent} role="group" aria-label="About dictation">
            <p id={`${id}-voice`}>Dictation uses your browser’s speech service. In Chrome or Edge, Google or Microsoft processes your audio. You can review the text before you send it.</p>
            <div className={styles.choices}>
              <button type="button" ref={consentRef} aria-describedby={`${id}-voice`} disabled={blocked}
                onClick={() => { onAcceptVoiceNote(); micRef.current?.focus(); }}>Start dictation</button>
              <button type="button" onClick={dismissConsent}>Cancel</button>
            </div>
          </div>
        )}
        {dictation.listening && (
          <p className={styles.listening}><span role="status">Listening…</span> <bdi>{dictation.interim}</bdi></p>
        )}
      </div>
      <form className={styles.composer} onSubmit={event => { event.preventDefault(); submit(); }}>
        <textarea
          ref={inputRef} rows={1} maxLength={MAX_QUESTION} dir="auto" value={input}
          placeholder={PLACEHOLDERS[info?.suggestionStage] || "Ask Olentra…"}
          disabled={loading || !info?.available} aria-label="Your question" aria-describedby={description || undefined}
          onChange={event => setInput(event.target.value)}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.shiftKey || isComposingEnter(event)) return;
            event.preventDefault();
            if (!event.repeat) submit();
          }}
        />
        {showMic && (
          <Tip content={dictation.listening ? "Stop dictation" : "Dictate"}>
            <button type="button" ref={micRef} className={styles.mic} aria-pressed={dictation.listening}
              aria-label={dictation.listening ? "Stop dictation" : "Dictate your question"}
              disabled={!dictation.listening && (!info.available || blocked)} onClick={showConsent ? dismissConsent : onMic}>
              {dictation.listening ? <MicOff size={19} aria-hidden="true" /> : <Mic size={19} aria-hidden="true" />}
            </button>
          </Tip>
        )}
        {busy ? (
          <Tip content="Stop">
            <button type="button" className={styles.send} disabled={!busy.turnId || !connected} onClick={onStop} aria-label="Stop the answer">
              <Square size={15} fill="currentColor" aria-hidden="true" />
            </button>
          </Tip>
        ) : (
          <Tip content="Send (Enter)">
            <button type="submit" className={styles.send} disabled={!canSend} aria-label="Send">
              <ArrowUp size={21} strokeWidth={2.4} aria-hidden="true" />
            </button>
          </Tip>
        )}
      </form>
      <div className={styles.footer}>
        {showCount && <span id={`${id}-count`} className={styles.count}>{input.length} / {MAX_QUESTION}</span>}
        {remaining > 0 && <span>{remaining} {remaining === 1 ? "question" : "questions"} left today</span>}
        <span>AI can make mistakes. <button type="button" onClick={onAbout}>Learn more</button></span>
      </div>
    </div>
  );
}
