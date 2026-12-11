"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, Bell, Check, CircleAlert, Copy, History, LoaderCircle, Maximize2, Mic, MicOff, Minimize2, Pause, Play, Plus, RotateCcw, Send, Sparkles, SquarePen, Square, ThumbsDown, ThumbsUp, Volume2, VolumeX, X } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { KitProvider, Kbd, Tip } from "@/components/intern/dashboard/kit/primitives";
import { Button, Modal } from "@/components/intern/portal/PortalUI";
import { chatTranscript, isComposingEnter, isNearBottom, lastQuestion, messageTime, plainText } from "@/lib/intern/assistant-ui.mjs";
import ActionCard from "./ActionCard";
import AnswerText from "./AnswerText";
import ChatHistory from "./ChatHistory";
import { useDictation, useReadAloud } from "./useSpeech";
import styles from "./assistant.module.css";

/**
 * The Olentra Assistant in the candidate and intern portal (docs/portal-assistant.md).
 * Answers stream in over the portal's socket as assistant.* events. It reads the person's own
 * portal data, and changes something only when they approve the card it shows.
 */
const NOTICE_KEY = "olentra.assistant.notice.v1";
const AUTO_SPEAK_KEY = "olentra.assistant.autoSpeak.v1";
const VOICE_NOTE_KEY = "olentra.assistant.voiceNote.v1";
const WIDE_KEY = "olentra.assistant.wide.v1";
/** No word from a running answer for this long (the server gives up after 2 minutes): reload the chat instead of waiting forever. */
const STALL_MS = 150_000;
const REASONS = [["wrong", "Wrong information"], ["not_mine", "Not about my data"], ["not_done", "Didn't do what I asked"], ["too_long", "Too long or unclear"], ["other", "Something else"]];
const MAX_QUESTION = 2000;
const now = () => new Date().toISOString();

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
      <label className={styles.cardEdit}>Tell us more (optional; staff can read this, with your question)
        <textarea rows={2} maxLength={500} value={comment} onChange={event => setComment(event.target.value)} />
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
          <button type="button" onClick={copy} aria-label={copied ? "Copied" : "Copy answer"}>{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}</button>
        </Tip>
      )}
      {row.text && speech.supported && (reading ? (
        <>
          {speech.loading
            ? <span className={styles.voiceLoading} role="status"><LoaderCircle size={14} className={styles.spin} aria-hidden="true" /><span className={styles.srOnly}>Getting the voice…</span></span>
            : speech.paused
            ? <Tip content="Resume"><button type="button" onClick={speech.resume} aria-label="Resume reading"><Play size={14} aria-hidden="true" /></button></Tip>
            : <Tip content="Pause"><button type="button" onClick={speech.pause} aria-label="Pause reading"><Pause size={14} aria-hidden="true" /></button></Tip>}
          <Tip content="Stop reading"><button type="button" onClick={speech.stop} aria-label="Stop reading"><Square size={13} aria-hidden="true" /></button></Tip>
          <Tip content="Reading speed"><button type="button" className={styles.rate} onClick={speech.nextRate} aria-label={`Reading speed ${speech.rate} times. Change speed`}>{speech.rate}×</button></Tip>
        </>
      ) : (
        <Tip content="Read aloud"><button type="button" onClick={() => speech.play(row.id, row.text, row.status === "done" ? row.turnId : null)} aria-label="Read answer aloud"><Volume2 size={14} aria-hidden="true" /></button></Tip>
      ))}
      {feedbackOn && row.turnId && row.status === "done" && row.text && (
        <>
          <Tip content="Good answer"><button type="button" onClick={() => rate("up")} aria-label="Good answer" aria-pressed={row.rating === "up"} className={row.rating === "up" ? styles.on : undefined}><ThumbsUp size={14} aria-hidden="true" /></button></Tip>
          <Tip content="Bad answer"><button type="button" onClick={() => rate("down")} aria-label="Bad answer" aria-pressed={row.rating === "down"} className={row.rating === "down" ? styles.on : undefined}><ThumbsDown size={14} aria-hidden="true" /></button></Tip>
        </>
      )}
      {latest && !busy && (
        <Tip content="Ask again">
          <button type="button" onClick={onRetry} aria-label="Try again: ask the same question again"><RotateCcw size={14} aria-hidden="true" /></button>
        </Tip>
      )}
      {asking && <FeedbackForm onSend={extra => rate("down", extra)} onCancel={() => { setAsking(false); onAnnounce("Thanks for your feedback."); }} />}
    </div>
  );
}

export default function AssistantPanel() {
  const { assistantChannel, assistantAvailable, assistantDraft, consumeAssistantDraft, connected, session, my } = useInternship();
  if (session?.role !== "intern" || !my?.application?.id) return null;
  // A different account or application gets independent chat state and in-flight requests.
  return (
    <ScopedAssistantPanel key={`${session.accountId}:${my.application.id}`}
      assistantChannel={assistantChannel} available={assistantAvailable} draft={assistantDraft}
      consumeDraft={consumeAssistantDraft} connected={connected} accountId={session.accountId}
    />
  );
}

function ScopedAssistantPanel({ assistantChannel, available, draft, consumeDraft, connected, accountId }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([]);
  const [actions, setActions] = useState([]);
  // Private links (e.g. a personal meeting link) live only in this tab, never in the saved chat.
  const [links, setLinks] = useState({});
  const [input, setInput] = useState("");
  const [sendError, setSendError] = useState("");
  const [busy, setBusy] = useState(null); // { turnId|null }
  const [notice, setNotice] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deletedChats, setDeletedChats] = useState([]);
  const [preparingHelp, setPreparingHelp] = useState(false);
  const [helpCardId, setHelpCardId] = useState(null);
  const [showJump, setShowJump] = useState(false);
  const [voiceNote, setVoiceNote] = useState(false);
  const [view, setView] = useState("chat");
  const [wide, setWide] = useState(false);
  // An answer finished while the panel was closed.
  const [unread, setUnread] = useState(false);
  // An answer started earlier (another tab, or before a reload) is still being written.
  const [waiting, setWaiting] = useState(false);
  const fetchSpeech = useCallback(turnId => assistantChannel.speak(turnId), [assistantChannel]);
  const speech = useReadAloud({ cloud: info?.speech === "cloud", fetchAudio: fetchSpeech });
  // Speak each new answer aloud (an admin setting); each person can turn it off here, remembered in this browser.
  const [autoSpeakOff, setAutoSpeakOff] = useState(false);
  useEffect(() => { try { setAutoSpeakOff(window.localStorage.getItem(AUTO_SPEAK_KEY) === "off"); } catch { /* private mode */ } }, []);
  const autoSpeak = Boolean(info?.speechAutoPlay) && speech.supported && !autoSpeakOff;
  const toggleAutoSpeak = () => setAutoSpeakOff(old => {
    const next = !old;
    try { window.localStorage.setItem(AUTO_SPEAK_KEY, next ? "off" : "on"); } catch { /* private mode */ }
    if (next) speech.stop();
    setAnnounce(next ? "Answers won't be read aloud automatically." : "New answers will be read aloud.");
    return next;
  });
  const spokenRef = useRef(new Set());
  const dictation = useDictation({ onText: text => setInput(old => (old ? `${old.trimEnd()} ${text}` : text).slice(0, MAX_QUESTION)) });
  const listRef = useRef(null), inputRef = useRef(null), launcherRef = useRef(null);
  const triggerRef = useRef(null), preparingHelpRef = useRef(false), helpCardRef = useRef(null);
  const busyRef = useRef(null), infoRef = useRef(null), loadRef = useRef(null), deletingRef = useRef(false), mountedRef = useRef(true);
  const followRef = useRef(true), streamRef = useRef(""), cardRef = useRef(false), wasOpen = useRef(false), wasConnected = useRef(false), openRef = useRef(false), lastEventRef = useRef(0);
  infoRef.current = info; openRef.current = open;

  const setTurn = useCallback(turn => { busyRef.current = turn; setBusy(turn); }, []);

  const wideKey = `${WIDE_KEY}.${accountId}`;
  useEffect(() => { try { setWide(window.localStorage.getItem(wideKey) === "1"); } catch { /* private mode */ } }, [wideKey]);
  const toggleWide = () => setWide(old => { try { window.localStorage.setItem(wideKey, old ? "0" : "1"); } catch { /* private mode */ } return !old; });

  const load = useCallback(async (fresh = false, conversationId = null, { background = false, recover = false } = {}) => {
    if (!mountedRef.current || (background && loadRef.current)) return false;
    const request = { background };
    loadRef.current = request;
    if (!background) setLoading(true);
    const turn = busyRef.current;
    const result = await assistantChannel.open(fresh, conversationId);
    if (loadRef.current !== request) return false;
    loadRef.current = null;
    setLoading(false);
    // A live event may have already completed the turn while this history request was in flight.
    if (turn && turn.stamp !== busyRef.current?.stamp) return false;
    if (!result.ok) {
      if (conversationId) {
        if (!background || result.errorCode === "NOT_FOUND") setSendError(result.error || "That chat couldn't be opened.");
        if (result.errorCode === "NOT_FOUND" && conversationId === infoRef.current?.conversationId) {
          setTurn(null); setWaiting(false); setInfo(null); setMessages([]); setActions([]); setLinks({});
        }
      } else if (!infoRef.current) setInfo({ available: false, reason: result.error || "The assistant is unavailable right now." });
      else setSendError(result.error || "The assistant is unavailable right now.");
      return false;
    }
    const data = result.data;
    const matchingTurn = busyRef.current && (!busyRef.current.turnId || busyRef.current.turnId === data.runningTurnId);
    if (busyRef.current && (!recover || (data.running && matchingTurn))) {
      // Keep the local answer and cards visible until the recovered turn is saved.
      if (recover && data.runningTurnId && !busyRef.current.turnId) setTurn({ ...busyRef.current, turnId: data.runningTurnId });
      return true;
    }
    if (busyRef.current) {
      setTurn(null);
      const latestQuestion = data.messages?.findLast(row => row.role === "user");
      const matchingQuestion = latestQuestion?.text === turn?.question && latestQuestion?.turnId !== turn?.previousTurnId;
      const recoveredTurnId = turn?.turnId || (matchingQuestion ? latestQuestion.turnId : null);
      const answer = data.messages?.find(row => row.role === "assistant" && row.turnId === recoveredTurnId);
      const card = data.actions?.some(row => row.turnId === recoveredTurnId);
      if (answer || card) {
        if (!openRef.current) setUnread(true);
        else setAnnounce(`Assistant: ${plainText(answer?.text).slice(0, 1500)}${card ? " A change is ready for your approval below." : ""}`);
      } else if (turn?.question) {
        setInput(current => current || turn.question);
        setSendError("The answer was interrupted. You can ask again.");
      }
    }
    setWaiting(Boolean(data.running));
    setInfo(data);
    setActions(data.actions || []);
    if (data.conversationId !== infoRef.current?.conversationId) setLinks({});
    setMessages((data.messages || [])
      .filter(row => row.role !== "assistant" || row.turnId !== data.runningTurnId)
      .map((row, i) => ({ ...row, id: `${row.turnId}-${row.role}-${i}`, rating: row.rating ?? null, status: row.status ?? "done", steps: [] })));
    followRef.current = true;
    return true;
  }, [assistantChannel, setTurn]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; loadRef.current = null; };
  }, []);

  // A new answer that just finished (never one loaded from history) starts reading aloud, while the panel is open.
  useEffect(() => {
    if (!autoSpeak || !open) return;
    const latest = [...messages].reverse().find(row => row.role === "assistant");
    if (!latest?.fresh || latest.status !== "done" || !latest.text || spokenRef.current.has(latest.id)) return;
    spokenRef.current.add(latest.id);
    void speech.play(latest.id, latest.text, latest.turnId);
  }, [messages, autoSpeak, open, speech.play]);

  const focusInput = () => setTimeout(() => inputRef.current?.focus(), 30);

  useEffect(() => {
    if (!available || !draft) return;
    if (!openRef.current) triggerRef.current = draft.trigger;
    dictation.stop();
    setInput(String(draft.prompt ?? "").slice(0, MAX_QUESTION));
    setSendError(""); setView("chat"); setOpen(true);
    consumeDraft(draft);
    focusInput();
  }, [available, draft, consumeDraft, dictation.stop]);

  useEffect(() => {
    if (!helpCardId || !helpCardRef.current) return;
    helpCardRef.current.focus();
    setHelpCardId(null);
  }, [helpCardId, open, view]);

  useEffect(() => {
    const reopened = open && !wasOpen.current;
    const reconnected = connected && !wasConnected.current;
    if (reopened) {
      try { setNotice(window.localStorage.getItem(NOTICE_KEY) !== "seen"); } catch { setNotice(true); }
      setUnread(false);
      if (!helpCardId) focusInput();
    } else if (!open && wasOpen.current) {
      // Focus goes back to the button that opened the panel; reading and dictation stop.
      speech.stop(); dictation.stop();
      const trigger = triggerRef.current;
      triggerRef.current = null;
      setTimeout(() => (trigger?.isConnected ? trigger : launcherRef.current)?.focus(), 0);
    }
    wasOpen.current = open;
    wasConnected.current = connected;
    if (!connected || deletingRef.current || preparingHelpRef.current) return;
    const conversationId = infoRef.current?.conversationId;
    if (reconnected && busyRef.current) {
      setWaiting(true);
      void load(false, conversationId, { background: true, recover: true });
    } else if ((reopened || reconnected) && open && !busyRef.current) {
      void load(false, conversationId, { background: Boolean(conversationId) }).then(loaded => { if (loaded && !conversationId && openRef.current) focusInput(); });
    }
  }, [open, connected, load, helpCardId, speech.stop, dictation.stop]);

  // Alt+A opens the assistant (or moves to the question box when it's open).
  useEffect(() => {
    if (!available) return undefined;
    const onKey = event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.code !== "KeyA") return;
      event.preventDefault();
      setOpen(true);
      focusInput();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [available]);

  // Streamed answer events for the current turn. Kept while the panel is closed, so a closed panel doesn't lose the answer.
  useEffect(() => {
    return assistantChannel.listen(message => {
      const data = message.data || {};
      const current = busyRef.current;
      if (!current || (current.turnId && current.turnId !== data.turnId)) return;
      if (!current.turnId && data.turnId) setTurn({ ...current, turnId: data.turnId });
      lastEventRef.current = Date.now();
      if (message.event === "assistant.approval" && data.action) {
        setActions(rows => rows.some(row => row.id === data.action.id) ? rows : [...rows, data.action]);
        setMessages(rows => rows.map(row => row.role === "assistant" && row.status === "streaming" ? { ...row, turnId: data.turnId } : row));
        cardRef.current = true;
        return;
      }
      if (message.event === "assistant.text") streamRef.current += data.delta || "";
      setMessages(rows => rows.map(row => {
        if (message.event === "assistant.done" && row.id === `u-${current.stamp}`) return { ...row, turnId: data.turnId };
        if (row.role !== "assistant" || row.status !== "streaming") return row;
        if (message.event === "assistant.text") return { ...row, turnId: data.turnId, text: row.text + (data.delta || "") };
        if (message.event === "assistant.tool_start") return { ...row, turnId: data.turnId, steps: [...row.steps, { id: data.callId, title: data.title, ok: null }] };
        if (message.event === "assistant.tool_end") return { ...row, steps: row.steps.map(step => step.id === data.callId ? { ...step, ok: data.ok } : step) };
        if (message.event === "assistant.done") return { ...row, turnId: data.turnId, at: now(), text: data.status === "done" ? data.text || row.text : row.text, status: data.status, error: data.error || null, followUps: data.followUps, fresh: data.status === "done" };
        return row;
      }));
      if (message.event === "assistant.done") {
        setTurn(null); setWaiting(false);
        // The finished answer is read out once, never piece by piece while it streams.
        const said = plainText(data.status === "done" ? data.text || streamRef.current : streamRef.current);
        const card = cardRef.current ? " A change is ready for your approval below." : "";
        setAnnounce(data.status === "done" ? `Assistant: ${said.slice(0, 1500)}${card}` : data.status === "cancelled" ? `Stopped.${card}` : `The answer failed. ${data.error || ""}`);
        streamRef.current = ""; cardRef.current = false;
        setInfo(old => old ? { ...old, remainingToday: Math.max(0, (old.remainingToday ?? 1) - 1) } : old);
        if (!openRef.current && data.status === "done") setUnread(true);
      }
    });
  }, [assistantChannel, setTurn]);

  // A running answer that stopped sending words (a lost connection): reload the chat to show what was saved.
  useEffect(() => {
    if (!busy || waiting || !connected || !info?.conversationId) return undefined;
    const timer = setInterval(() => {
      if (Date.now() - lastEventRef.current < STALL_MS) return;
      setWaiting(true);
      void load(false, info.conversationId, { background: true, recover: true });
    }, 10_000);
    return () => clearInterval(timer);
  }, [busy, waiting, connected, load, info?.conversationId]);

  // An answer from earlier is still being written: check every few seconds until it's saved.
  useEffect(() => {
    if (!waiting || !connected || (!open && !busy) || !info?.conversationId) return undefined;
    const timer = setInterval(() => { void load(false, info.conversationId, { background: true, recover: true }); }, 4000);
    return () => clearInterval(timer);
  }, [waiting, connected, open, busy, info?.conversationId, load]);

  // Follow a streaming answer only while the reader is at the bottom; otherwise offer "Jump to latest".
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (followRef.current) { list.scrollTo({ top: list.scrollHeight }); setShowJump(false); } else setShowJump(true);
  }, [messages, actions]);
  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    followRef.current = isNearBottom(list);
    if (followRef.current) setShowJump(false);
  };
  const jump = () => { followRef.current = true; listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); setShowJump(false); };

  const ask = async text => {
    const question = String(text ?? input).trim();
    // Not while a chat is loading: a question sent now would go to the chat being replaced.
    if (!question || busyRef.current || waiting || loadRef.current?.background === false || deletingRef.current || preparingHelpRef.current || !connected || !info?.conversationId) return;
    loadRef.current = null;
    setInput(""); setSendError(""); speech.stop(); dictation.stop();
    const stamp = Date.now();
    lastEventRef.current = stamp;
    followRef.current = true; streamRef.current = ""; cardRef.current = false;
    setMessages(rows => [...rows, { id: `u-${stamp}`, role: "user", text: question, at: now(), status: "done", steps: [] }, { id: `a-${stamp}`, role: "assistant", text: "", status: "streaming", steps: [] }]);
    setTurn({ stamp, turnId: null, question, previousTurnId: messages.findLast(row => row.role === "user")?.turnId });
    const result = await assistantChannel.send(info.conversationId, question);
    if (!mountedRef.current || busyRef.current?.stamp !== stamp) return;
    if (result.ok) {
      if (!busyRef.current.turnId) setTurn({ ...busyRef.current, turnId: result.data.turnId });
      return;
    }
    if (result.errorCode === "SERVICE_UNAVAILABLE" && /connection interrupted|request timed out/i.test(result.error || "")) {
      // The server may have taken the question before the acknowledgement was lost.
      setWaiting(true);
      return;
    }
    // Not sent: the question goes back in the box so nothing has to be retyped.
    setTurn(null); setWaiting(false);
    setMessages(rows => rows.filter(row => row.id !== `u-${stamp}` && row.id !== `a-${stamp}`));
    setInput(current => current || question);
    setSendError(result.error || "The question couldn't be sent. Please try again.");
    focusInput();
  };

  const settle = (result, action) => {
    if (result.ok) {
      setActions(rows => rows.map(row => row.id === action.id ? result.data.action : row));
      if (result.data.link) setLinks(old => ({ ...old, [action.id]: result.data.link }));
      setAnnounce(result.data.action.status === "executed" ? "Done." : "");
      return "";
    }
    return result.error || "That didn't work. Please try again.";
  };
  const rateAnswer = async (row, rating, extra = {}) => {
    const result = await assistantChannel.feedback(row.turnId, { rating, ...extra });
    if (!result.ok) { setAnnounce(result.error || "Feedback couldn't be saved."); return false; }
    setMessages(rows => rows.map(item => item.id === row.id ? { ...item, rating } : item));
    return true;
  };
  const mic = () => {
    if (dictation.listening) { dictation.stop(); return; }
    let seen = false;
    try { seen = window.localStorage.getItem(VOICE_NOTE_KEY) === "seen"; } catch { /* private mode */ }
    if (!seen) { setVoiceNote(true); return; }
    dictation.start();
  };
  const acceptVoiceNote = () => { setVoiceNote(false); try { window.localStorage.setItem(VOICE_NOTE_KEY, "seen"); } catch { /* private mode */ } dictation.start(); };
  const approveAction = async (action, options) => settle(await assistantChannel.approve(action.id, options), action);
  const rejectAction = async action => settle(await assistantChannel.reject(action.id), action);

  const stop = async () => {
    if (!busy?.turnId) return;
    const result = await assistantChannel.cancel(busy.turnId);
    if (!result.ok) setSendError(result.error || "The answer couldn't be stopped.");
  };
  const retry = () => { const question = lastQuestion(messages); if (question) void ask(question); };
  const edit = () => { setInput(lastQuestion(messages)); focusInput(); };
  const blocked = Boolean(busy) || waiting || loading || deleting || preparingHelp || !connected;
  const cannotChangeChat = () => blocked || busyRef.current || loadRef.current?.background === false || deletingRef.current || preparingHelpRef.current;
  const prepareHelp = async kind => {
    const conversationId = info?.conversationId;
    if (!conversationId || cannotChangeChat()) return;
    preparingHelpRef.current = true;
    loadRef.current = null;
    setPreparingHelp(true); setSendError(""); setView("chat");
    const result = await assistantChannel.help(conversationId, kind, window.location.pathname);
    if (!mountedRef.current) return;
    preparingHelpRef.current = false;
    setPreparingHelp(false);
    if (!result.ok) {
      setSendError(result.error || "The message draft couldn't be prepared.");
      if (openRef.current) focusInput();
      return;
    }
    const action = result.data.action;
    followRef.current = true;
    setHelpCardId(action.id);
    setActions(rows => rows.some(row => row.id === action.id) ? rows : [...rows, action]);
    setAnnounce("A message to the Olentra team is ready for you to review.");
  };
  const fresh = async () => {
    if (cannotChangeChat()) return;
    setView("chat"); setSendError("");
    if (await load(true)) focusInput();
  };
  const openChat = async chat => {
    if (cannotChangeChat()) return;
    setView("chat");
    if (chat.id === info?.conversationId) { focusInput(); return; }
    setSendError("");
    if (await load(false, chat.id)) focusInput();
  };
  const download = () => {
    const text = chatTranscript(messages);
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: `olentra-assistant-chat-${new Date().toISOString().slice(0, 10)}.txt` });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setAnnounce("Chat downloaded.");
  };
  const confirmRemoval = chat => {
    if (cannotChangeChat()) return;
    setDeleteError(""); setConfirmDelete({ chat });
  };
  const removeChats = async () => {
    if (!confirmDelete || cannotChangeChat()) return;
    const { chat } = confirmDelete;
    deletingRef.current = true;
    setDeleting(true); setDeleteError("");
    // A background refresh may still hold the chat we're about to remove.
    loadRef.current = null;
    const result = await (chat ? assistantChannel.remove(chat.id) : assistantChannel.forget());
    if (!mountedRef.current) return;
    if (!result.ok) {
      deletingRef.current = false;
      setDeleting(false); setDeleteError(result.error || "The chat couldn't be deleted.");
      return;
    }
    setConfirmDelete(null);
    if (chat) setDeletedChats(rows => [...rows, chat.id]);
    setAnnounce(chat ? "Chat deleted." : "Your chats are deleted.");
    if (!chat || chat.id === infoRef.current?.conversationId) {
      setView("chat"); setInfo(null); setMessages([]); setActions([]); setLinks({}); setInput(""); setSendError("");
      if (await load(true)) focusInput();
    }
    deletingRef.current = false;
    setDeleting(false);
  };
  const dismissNotice = () => { setNotice(false); try { window.localStorage.setItem(NOTICE_KEY, "seen"); } catch { /* private mode */ } };
  const onPanelKey = event => {
    if (event.key !== "Escape" || confirmDelete) return;
    event.stopPropagation();
    if (view === "history") setView("chat"); else setOpen(false);
  };

  if (!available) return null;
  const empty = !messages.length;
  const lastAnswer = [...messages].reverse().find(row => row.role === "assistant");
  const lastUser = [...messages].reverse().find(row => row.role === "user");
  return (
    <KitProvider>
      {!open && (
        <Tip content={<>Ask Olentra <Kbd>Alt</Kbd> <Kbd>A</Kbd></>}>
          <button ref={launcherRef} type="button" className={styles.launcher} onClick={() => setOpen(true)} aria-keyshortcuts="Alt+A" aria-label={unread ? "Ask Olentra (answer ready)" : undefined} data-olentra-assistant="launcher">
            <Sparkles size={18} aria-hidden="true" /> <span>Ask Olentra</span>
            {unread ? <span className={styles.unreadDot} aria-hidden="true" /> : busy ? <LoaderCircle size={14} className={styles.spin} aria-hidden="true" /> : null}
          </button>
        </Tip>
      )}
      {open && (
        <section className={`${styles.panel} ${wide ? styles.panelWide : ""}`} role="dialog" aria-modal="false" aria-labelledby="olentra-assistant-title" onKeyDown={onPanelKey} data-olentra-assistant="panel" data-wide={wide ? "true" : undefined}>
          <header className={styles.header}>
            <div className={styles.title}>
              <Sparkles size={18} aria-hidden="true" />
              <strong id="olentra-assistant-title">Olentra Assistant</strong>
              <Tip content="Answers are written by AI and can be wrong. The portal is the source of truth."><span className={styles.aiBadge} tabIndex={0}>AI</span></Tip>
            </div>
            <div className={styles.headerActions}>
              {view === "history"
                ? <Tip content="Back to the chat"><button type="button" onClick={() => { setView("chat"); focusInput(); }} aria-label="Back to the chat"><ArrowLeft size={17} aria-hidden="true" /></button></Tip>
                : <Tip content="Your chats"><button type="button" onClick={() => setView("history")} disabled={loading} aria-label="Your chats"><History size={16} aria-hidden="true" /></button></Tip>}
              {info?.speechAutoPlay && speech.supported && (
                <Tip content={autoSpeakOff ? "Read answers aloud automatically" : "Stop reading answers aloud automatically"}>
                  <button type="button" onClick={toggleAutoSpeak} aria-pressed={!autoSpeakOff} aria-label="Read new answers aloud automatically">{autoSpeakOff ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}</button>
                </Tip>
              )}
              <Tip content="New chat"><button type="button" onClick={fresh} disabled={blocked} aria-label="New chat"><Plus size={17} aria-hidden="true" /></button></Tip>
              <Tip content={wide ? "Make narrower" : "Make wider"}><button type="button" className={styles.wideToggle} onClick={toggleWide} aria-label={wide ? "Make the panel narrower" : "Make the panel wider"} aria-pressed={wide}>{wide ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}</button></Tip>
              <Tip content="Close (Esc)"><button type="button" onClick={() => setOpen(false)} aria-label="Close assistant"><X size={18} aria-hidden="true" /></button></Tip>
            </div>
          </header>

          {view === "history" ? (
            <ChatHistory
              channel={assistantChannel} currentId={info?.conversationId} deletedChats={deletedChats}
              canChange={!blocked} onOpen={openChat} onDownload={download}
              canDownload={!busy && !waiting && !loading && messages.some(row => row.text)}
              onDelete={confirmRemoval} onHelp={prepareHelp} canPrepareHelp={Boolean(info?.conversationId) && !blocked}
            />
          ) : (
          <>
          <div className={styles.bodyWrap}>
            <div className={styles.body} ref={listRef} onScroll={onScroll} role="log" aria-live="off" aria-label="Conversation with the Olentra Assistant" aria-busy={Boolean(busy) || waiting}>
              {notice && (
                <div className={styles.notice}>
                  <p><strong>You&apos;re chatting with an AI assistant.</strong> It reads only your own portal data. It can prepare changes for you, but nothing changes until you approve the card it shows. It can make mistakes, so check important details. Chats are kept for {info?.retentionDays ?? 30} days.</p>
                  <button type="button" onClick={dismissNotice}>Got it</button>
                </div>
              )}
              {waiting && <div className={styles.loading} role="status"><LoaderCircle size={16} className={styles.spin} aria-hidden="true" /> An answer is still being written. It appears here when it&apos;s ready.</div>}
              {loading && <div className={styles.loading} role="status"><LoaderCircle size={18} className={styles.spin} aria-hidden="true" /> Getting your portal ready…</div>}
              {preparingHelp && <div className={styles.loading} role="status"><LoaderCircle size={16} className={styles.spin} aria-hidden="true" /> Preparing your message…</div>}
              {!loading && info && !info.available && <div className={styles.unavailable} role="status"><CircleAlert size={18} aria-hidden="true" /> {info.reason}</div>}
              {!loading && info?.available && empty && (
                <div className={styles.welcome}>
                  <p>Hi {info.firstName}! I&apos;m the Olentra Assistant, an AI. What can I help you with?</p>
                  <div className={styles.suggestions}>
                    {(info.suggestions || []).map(text => <button type="button" key={text} onClick={() => ask(text)} disabled={blocked}>{text}</button>)}
                  </div>
                </div>
              )}
              {messages.map(row => row.role === "update" ? (
                <p key={row.id} className={styles.update}><Bell size={14} aria-hidden="true" /> <span className={styles.srOnly}>Portal update: </span>{row.text}</p>
              ) : row.role === "user" ? (
                <div key={row.id} className={styles.userRow}>
                  <div className={styles.user}><span className={styles.srOnly}>You said: </span>{row.text}</div>
                  <div className={`${styles.actions} ${styles.actionsEnd}`}>
                    {row === lastUser && !busy && (
                      <Tip content="Edit and ask again"><button type="button" onClick={edit} aria-label="Edit your last question"><SquarePen size={14} aria-hidden="true" /></button></Tip>
                    )}
                    <Time at={row.at} />
                  </div>
                </div>
              ) : (
                <div key={row.id} className={styles.assistant}>
                  <span className={styles.srOnly}>Assistant said: </span>
                  {row.steps?.length > 0 && (
                    <ul className={styles.steps} aria-label="What the assistant checked">
                      {row.steps.map(step => <li key={step.id}>{step.ok === null ? <LoaderCircle size={13} className={styles.spin} aria-hidden="true" /> : step.ok ? <Check size={13} aria-hidden="true" /> : <CircleAlert size={13} aria-hidden="true" />} {step.title}</li>)}
                    </ul>
                  )}
                  {row.text ? <div className={styles.text}><AnswerText text={row.text} /></div> : row.status === "streaming" && !row.steps?.length ? <div className={styles.typing} role="status"><span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" /><span className={styles.srOnly}>The assistant is answering…</span></div> : null}
                  {row.status === "cancelled" && <p className={styles.meta}>Stopped.</p>}
                  {row.error && <p className={styles.error}>{row.error}</p>}
                  {row.turnId && actions.filter(action => action.turnId === row.turnId).map(action => <ActionCard key={`${action.id}-${action.status}`} action={action} link={links[action.id]} onApprove={approveAction} onReject={rejectAction} />)}
                  {row.status !== "streaming" && <AnswerActions row={row} latest={row === lastAnswer} busy={blocked} onRetry={retry} onAnnounce={setAnnounce} speech={speech} feedbackOn={info?.feedback !== false} onRate={rateAnswer} />}
                  {row === lastAnswer && row.status === "done" && row.followUps?.length > 0 && (
                    <div className={styles.suggestions} role="group" aria-label="Suggested follow-up questions">
                      {row.followUps.map(text => <button type="button" key={text} disabled={blocked} onClick={() => ask(text)}>{text}</button>)}
                    </div>
                  )}
                </div>
              ))}
              {/* Cards from a turn with no text of its own. */}
              {actions.filter(action => !messages.some(row => row.role === "assistant" && row.turnId === action.turnId)).map(action => (
                <div key={`${action.id}-${action.status}`} className={styles.assistant} ref={action.id === helpCardId ? helpCardRef : undefined} tabIndex={action.id === helpCardId ? -1 : undefined}>
                  <ActionCard action={action} link={links[action.id]} onApprove={approveAction} onReject={rejectAction} />
                </div>
              ))}
            </div>
            {showJump && <button type="button" className={styles.jump} onClick={jump}><ArrowDown size={14} aria-hidden="true" /> Jump to latest</button>}
          </div>

          {sendError && <p className={styles.sendError} role="alert">{sendError}</p>}
          {dictation.error && <p className={styles.sendError} role="alert">{dictation.error}</p>}
          {voiceNote && (
            <div className={styles.voiceNote} role="group" aria-label="About dictation">
              <p>Dictation uses your browser&apos;s speech service (in Chrome and Edge, Google or Microsoft process the audio). Your words go into the box, and nothing is sent until you press Send.</p>
              <div className={styles.cardActions}>
                <button type="button" className={styles.approve} onClick={acceptVoiceNote}>Start dictation</button>
                <button type="button" className={styles.decline} onClick={() => setVoiceNote(false)}>Cancel</button>
              </div>
            </div>
          )}
          {dictation.listening && <p className={styles.listening} role="status"><Mic size={13} aria-hidden="true" /> Listening… {dictation.interim}</p>}
          <form className={styles.composer} onSubmit={event => { event.preventDefault(); void ask(); }}>
            <textarea
              ref={inputRef} rows={1} maxLength={MAX_QUESTION} value={input} placeholder={info?.available ? "Ask about your internship…" : ""}
              disabled={!info?.available} aria-label="Your question" aria-describedby={input.length > MAX_QUESTION - 200 ? "olentra-assistant-count" : undefined}
              onChange={event => setInput(event.target.value)}
              onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !isComposingEnter(event)) { event.preventDefault(); void ask(); } }}
            />
            {info?.voiceInput && dictation.supported && !busy && (
              <Tip content={dictation.listening ? "Stop dictation" : "Dictate"}>
                <button type="button" className={dictation.listening ? styles.micOn : styles.micButton} onClick={mic} disabled={!info?.available} aria-label={dictation.listening ? "Stop dictation" : "Dictate your question"} aria-pressed={dictation.listening}>
                  {dictation.listening ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
                </button>
              </Tip>
            )}
            {busy ? (
              <Tip content="Stop"><button type="button" onClick={stop} disabled={!busy.turnId || !connected} aria-label="Stop the answer"><Square size={16} aria-hidden="true" /></button></Tip>
            ) : (
              <Tip content="Send (Enter)"><button type="submit" disabled={!input.trim() || !info?.available || blocked} aria-label="Send"><Send size={16} aria-hidden="true" /></button></Tip>
            )}
          </form>
          </>
          )}
          <p className={styles.footer}>
            {input.length > MAX_QUESTION - 200 && <span id="olentra-assistant-count" className={styles.count}>{input.length} / {MAX_QUESTION} · </span>}
            {info?.available && typeof info.remainingToday === "number" ? `${info.remainingToday} questions left today · ` : ""}AI answers can be wrong; the portal is the source of truth.
          </p>
          <div className={styles.srOnly} aria-live="polite" aria-atomic="true">{announce}</div>
        </section>
      )}
      <Modal open={Boolean(confirmDelete)} onOpenChange={next => { if (!next && !deletingRef.current) setConfirmDelete(null); }} title={confirmDelete?.chat ? "Delete this chat?" : "Delete all your chats?"} description={`${confirmDelete?.chat ? `This removes “${confirmDelete.chat.title}”.` : "This removes all your chats with the assistant."} Changes you already approved stay done. This can't be undone.`}>
        {deleteError && <p className={styles.sendError} role="alert">{deleteError}</p>}
        <div className={styles.modalActions}>
          <Button variant="secondary" disabled={deleting} onClick={() => setConfirmDelete(null)}>Cancel</Button>
          <Button variant="danger" disabled={blocked} busy={deleting} onClick={removeChats}>{confirmDelete?.chat ? "Delete chat" : "Delete my chats"}</Button>
        </div>
      </Modal>
    </KitProvider>
  );
}
