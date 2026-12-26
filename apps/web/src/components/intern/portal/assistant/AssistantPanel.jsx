"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowDown, CircleAlert, ShieldCheck, WifiOff, X } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { KitProvider, Kbd, Tip } from "@/components/intern/dashboard/kit/primitives";
import { Button, Modal } from "@/components/intern/portal/PortalUI";
import { answerProgress, chatTranscript, lastQuestion, plainText, showWelcome, streamRow } from "@/lib/intern/assistant-ui.mjs";
import { dayLabel } from "@/lib/intern/assistant-history.mjs";
import { downloadTable } from "@/lib/intern/assistant-downloads.mjs";
import { saveAttachment } from "@/lib/intern-attachments.mjs";
import { makeVariants, uploadMedia } from "@/lib/intern/media-upload.mjs";
import ActionCard from "./ActionCard";
import AssistantHeader, { AssistantMark } from "./AssistantHeader";
import AssistantComposer, { MAX_QUESTION } from "./AssistantComposer";
import AssistantMessage, { AssistantStatus } from "./AssistantMessage";
import AssistantWelcome from "./AssistantWelcome";
import { ActivityDots, AssistantSkeleton } from "./AssistantLoader";
import ChatHistory from "./ChatHistory";
import { useAssistantScroll, useAssistantViewport } from "./useAssistantLayout";
import { useDictation, useReadAloud } from "./useSpeech";
import styles from "./assistant.module.css";

/**
 * The Olentra Assistant in the candidate and intern portal (docs/portal-assistant.md) and, with its
 * own server side and wording, in the staff dashboard (docs/staff-assistant.md).
 * Answers stream in over the portal's socket as assistant.* events. In the portal it reads the
 * person's own data, and changes something only when they approve the card it shows. In the
 * dashboard it looks things up and, when an admin has switched changes on, prepares cards the same
 * way; there are no messages to staff.
 */
const NOTICE_KEYS = { portal: "olentra.assistant.notice.v1", staff: "olentra.staffAssistant.notice.v1" };
const AUTO_SPEAK_KEY = "olentra.assistant.autoSpeak.v1";
const VOICE_NOTE_KEY = "olentra.assistant.voiceNote.v1";
const WIDE_KEY = "olentra.assistant.wide.v1";
/** No word from a running answer for this long (the server gives up after 2 minutes): reload the chat instead of waiting forever. */
const STALL_MS = 150_000;
/** How often staff are told of changes another AI tool prepared. */
const TOOL_CHECK_MS = 30_000;
const now = () => new Date().toISOString();
/** The rows of an approved download, saved the way the dashboard's own Export buttons do. */
async function saveDownload(download, programs) {
  const { exportCsv } = await import("@/components/intern/dashboard/DashboardUI");
  const { name, headers, rows } = downloadTable(download, programs);
  exportCsv(name, headers, rows);
}

export default function AssistantPanel() {
  const { assistantChannel, assistantAvailable, assistantScope, assistantDraft, consumeAssistantDraft, connected, data, session, sessionReady, authUnavailable, viewAs, my } = useInternship();
  if (!sessionReady || authUnavailable || viewAs || !assistantAvailable) return null;
  const staff = session?.role === "company";
  if (!staff && (session?.role !== "intern" || !my?.application?.id)) return null;
  // A different account or application, or switching Test mode, gets independent chat state and in-flight requests.
  return (
    <ScopedAssistantPanel key={staff ? `staff:${assistantScope}` : `${session.accountId}:${my.application.id}`} staff={staff}
      assistantChannel={assistantChannel} draft={assistantDraft}
      consumeDraft={consumeAssistantDraft} connected={connected} accountId={session.accountId} programs={data?.programs}
    />
  );
}

function ScopedAssistantPanel({ staff, assistantChannel, draft, consumeDraft, connected, accountId, programs }) {
  const [open, setOpen] = useState(false);
  const noticeKey = staff ? NOTICE_KEYS.staff : NOTICE_KEYS.portal;
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([]);
  const [actions, setActions] = useState([]);
  // Private links (e.g. a personal meeting link) live only in this tab, never in the saved chat.
  const [links, setLinks] = useState({});
  const [input, setInput] = useState("");
  const draftText = useRef("");
  draftText.current = input;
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
  const [about, setAbout] = useState(false);
  const [replacement, setReplacement] = useState(null);
  const draftsRef = useRef(new Map());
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
  const toggleAutoSpeak = () => {
    const next = !autoSpeakOff;
    setAutoSpeakOff(next);
    try { window.localStorage.setItem(AUTO_SPEAK_KEY, next ? "off" : "on"); } catch { /* private mode */ }
    if (next) speech.stop();
    setAnnounce(next ? "Answers won't be read aloud automatically." : "New answers will be read aloud.");
  };
  const spokenRef = useRef(new Set());
  /** Files already uploaded for a card, so trying again doesn't upload twice. */
  const uploads = useRef(new Map());
  const dictation = useDictation({ onText: text => setInput(old => (old ? `${old.trimEnd()} ${text}` : text).slice(0, MAX_QUESTION)) });
  const [panel, setPanel] = useState(null);
  const inputRef = useRef(null), launcherRef = useRef(null);
  const triggerRef = useRef(null), preparingHelpRef = useRef(false), helpCardRef = useRef(null);
  const busyRef = useRef(null), infoRef = useRef(null), loadRef = useRef(null), deletingRef = useRef(false), mountedRef = useRef(true);
  const streamRef = useRef(""), cardRef = useRef(false), wasOpen = useRef(false), wasConnected = useRef(false), openRef = useRef(false), lastEventRef = useRef(0);
  infoRef.current = info; openRef.current = open;

  const mobile = useAssistantViewport(panel);
  const welcome = showWelcome({ info, messages, actions, loading, waiting, busy, preparingHelp });
  const { listRef, contentRef, followRef, onScroll, jump, showJump } = useAssistantScroll({
    active: open && Boolean(panel) && view === "chat" && !loading, welcome, conversationId: info?.conversationId, messages, actions, mobile,
  });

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
    const previousId = infoRef.current?.conversationId;
    if (previousId !== data.conversationId) {
      setLinks({});
      if (previousId) {
        const draft = draftText.current;
        if (draft) draftsRef.current.set(previousId, draft);
        else draftsRef.current.delete(previousId);
        setInput(draftsRef.current.get(data.conversationId) || "");
      }
    }
    setMessages((data.messages || [])
      .filter(row => row.role !== "assistant" || row.turnId !== data.runningTurnId)
      .map((row, i) => ({ ...row, id: `${row.turnId}-${row.role}-${i}`, rating: row.rating ?? null, status: row.status ?? "done", steps: [] })));
    return true;
  }, [assistantChannel, setTurn]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; loadRef.current = null; };
  }, []);

  // A new answer that just finished (never one loaded from history) starts reading aloud, while the panel is open.
  useEffect(() => {
    if (!autoSpeak || !open || view !== "chat") return;
    const latest = messages.findLast(row => row.role === "assistant");
    if (!latest?.fresh || latest.status !== "done" || !latest.text || spokenRef.current.has(latest.id)) return;
    spokenRef.current.add(latest.id);
    void speech.play(latest.id, latest.text, latest.turnId);
  }, [messages, autoSpeak, open, view, speech.play]);

  const focusInput = useCallback((explicit = false) => {
    requestAnimationFrame(() => {
      if (!openRef.current) return;
      const keyboard = explicit || !window.matchMedia("(max-width: 680px)").matches;
      if (keyboard && !inputRef.current?.disabled) inputRef.current?.focus({ preventScroll: true });
      else panel?.focus({ preventScroll: true });
    });
  }, [panel]);
  const putDraft = useCallback(prompt => {
    dictation.stop();
    setVoiceNote(false);
    setInput(String(prompt ?? "").slice(0, MAX_QUESTION));
    setSendError("");
    focusInput(true);
  }, [dictation.stop, focusInput]);
  const requestDraft = useCallback(prompt => {
    if (input.trim() && input !== prompt) setReplacement(prompt);
    else putDraft(prompt);
  }, [input, putDraft]);

  useEffect(() => {
    if (!draft) return;
    if (!openRef.current) triggerRef.current = draft.trigger;
    setView("chat"); setOpen(true);
    requestDraft(draft.prompt);
    consumeDraft(draft);
  }, [draft, consumeDraft, requestDraft]);

  useEffect(() => {
    if (!helpCardId || !helpCardRef.current) return;
    helpCardRef.current.focus();
    setHelpCardId(null);
  }, [helpCardId, open, view]);

  useEffect(() => {
    const reopened = open && !wasOpen.current;
    const reconnected = connected && !wasConnected.current;
    if (reopened) {
      try { setNotice(window.localStorage.getItem(noticeKey) !== "seen"); } catch { setNotice(true); }
      setUnread(false);
      if (!helpCardId) focusInput();
    } else if (!open && wasOpen.current) {
      // Focus goes back to the button that opened the panel; reading and dictation stop.
      speech.stop(); dictation.stop(); setVoiceNote(false); setView("chat");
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
  }, [open, connected, load, helpCardId, noticeKey, speech.stop, dictation.stop, focusInput]);

  // Changes another AI tool prepared for this person wait in chats of their own. Staff only.
  const [fromTools, setFromTools] = useState([]);
  useEffect(() => {
    if (!staff || !connected) return undefined;
    let live = true;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      const result = await assistantChannel.status();
      if (live && result.ok) setFromTools(result.data?.fromTools || []);
    };
    void check();
    const timer = setInterval(check, TOOL_CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, [staff, connected, open, actions, assistantChannel]);
  const waitingHere = fromTools.find(tool => tool.conversationId === info?.conversationId)?.count ?? 0;
  const shownHere = actions.filter(action => action.from && action.status === "proposed").length;
  // A new card for the chat on the screen.
  useEffect(() => {
    if (open && waitingHere > shownHere && !busyRef.current && !loadRef.current) void load(false, infoRef.current?.conversationId, { background: true });
  }, [open, waitingHere, shownHere, load]);
  const waitingElsewhere = fromTools.filter(tool => tool.conversationId !== info?.conversationId);

  // Alt+A opens the assistant (or moves to the question box when it's open).
  useEffect(() => {
    if (about || confirmDelete || replacement) return undefined;
    const onKey = event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.code !== "KeyA") return;
      event.preventDefault();
      setOpen(true); setView("chat");
      focusInput(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [about, confirmDelete, replacement, focusInput]);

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
        cardRef.current = true;
      }
      if (message.event === "assistant.text") streamRef.current += data.delta || "";
      const at = message.event === "assistant.done" ? now() : undefined;
      setMessages(rows => rows.map(row => {
        if (message.event === "assistant.done" && row.id === `u-${current.stamp}`) return { ...row, turnId: data.turnId };
        return streamRow(row, message.event, data, at);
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

  const blocked = Boolean(busy) || waiting || loading || deleting || preparingHelp || !connected;
  const canAsk = Boolean(info?.available && info.conversationId && info.remainingToday !== 0 && !blocked);
  const canHelp = Boolean(info?.conversationId && !blocked);
  const cannotChangeChat = () => blocked || busyRef.current || loadRef.current?.background === false || deletingRef.current || preparingHelpRef.current;

  const ask = async text => {
    const question = String(text ?? input).trim();
    // Not while a chat is loading: a question sent now would go to the chat being replaced.
    if (!question || !canAsk || cannotChangeChat()) return;
    loadRef.current = null;
    // Quick questions and retries must not erase a different draft.
    if (text == null || question === input.trim()) setInput("");
    setSendError(""); setVoiceNote(false); speech.stop(); dictation.stop();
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

  const settle = async (result, action) => {
    if (result.ok) {
      setActions(rows => rows.map(row => row.id === action.id ? result.data.action : row));
      if (result.data.link) setLinks(old => ({ ...old, [action.id]: { ...result.data.link, copy: staff } }));
      if (result.data.download?.rows?.length) {
        try { await saveDownload(result.data.download, programs || []); }
        catch { setSendError("The file couldn’t be saved. Ask again for a new card."); }
      }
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
  const approveAction = async (action, { file, ...options }) => {
    let uploaded = null;
    if (file) {
      // Straight from this browser to the portal's file store: only its reference goes with the approval.
      if (uploads.current.get(action.id)?.file !== file) {
        // A picture goes to the media library: resized here, and private until the card's change runs.
        const save = async () => action.file.kind === "image" ? uploadMedia({ variants: (await makeVariants(file)).variants, alt: "Just added from the assistant" }) : saveAttachment(file, "resume", { testApplication: true });
        try { uploads.current.set(action.id, { file, saved: await save() }); }
        catch (error) { return error?.message || "The file couldn’t be uploaded. Please try again."; }
      }
      const { id, accessToken } = uploads.current.get(action.id).saved;
      uploaded = { id, ...(accessToken ? { accessToken } : {}) };
    }
    return settle(await assistantChannel.approve(action.id, { ...options, ...(uploaded ? { file: uploaded } : {}), version: action.version }), action);
  };
  const rejectAction = async action => settle(await assistantChannel.reject(action.id), action);

  const stop = async () => {
    if (!busy?.turnId) return;
    const result = await assistantChannel.cancel(busy.turnId);
    if (!result.ok) setSendError(result.error || "The answer couldn't be stopped.");
  };
  const retry = () => { const question = lastQuestion(messages); if (question) void ask(question); };
  const edit = () => requestDraft(lastQuestion(messages));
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
    setView("chat"); setSendError(""); speech.stop(); dictation.stop();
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
    if (chat) {
      setDeletedChats(rows => [...rows, chat.id]);
      draftsRef.current.delete(chat.id);
    } else draftsRef.current.clear();
    setAnnounce(chat ? "Chat deleted." : "Your chats are deleted.");
    if (!chat || chat.id === infoRef.current?.conversationId) {
      speech.stop(); dictation.stop();
      setView("chat"); setInfo(null); setMessages([]); setActions([]); setLinks({}); setInput(""); setSendError("");
      if (await load(true)) focusInput();
    }
    deletingRef.current = false;
    setDeleting(false);
  };
  const dismissNotice = () => { setNotice(false); try { window.localStorage.setItem(noticeKey, "seen"); } catch { /* private mode */ } };

  const lastAnswer = messages.findLast(row => row.role === "assistant");
  const lastUser = messages.findLast(row => row.role === "user");
  const progress = answerProgress(lastAnswer, { connected, waiting, preparingHelp });
  const isHistory = view === "history";
  const goBack = () => { setView("chat"); focusInput(); };
  const showHistory = () => { speech.stop(); dictation.stop(); setVoiceNote(false); setView("history"); };
  const aboutAssistant = () => setAbout(true);
  const onEscape = event => {
    if (confirmDelete || about || replacement) { event.preventDefault(); return; }
    if (voiceNote) { event.preventDefault(); setVoiceNote(false); focusInput(); }
    else if (isHistory) { event.preventDefault(); goBack(); }
    else if (!mobile && !panel?.contains(document.activeElement)) event.preventDefault();
  };
  const renderCard = action => (
    <ActionCard key={action.id + action.status + (action.notice ? action.decideBy : "")} action={action} link={links[action.id]} disabled={!connected}
      onApprove={approveAction} onReject={rejectAction} />
  );
  const cardsByTurn = new Map();
  for (const action of actions) {
    if (!cardsByTurn.has(action.turnId)) cardsByTurn.set(action.turnId, []);
    cardsByTurn.get(action.turnId).push(action);
  }
  const attached = new Set(messages.filter(row => row.role === "assistant").map(row => row.turnId));
  const standalone = actions.filter(action => !attached.has(action.turnId));
  const privacyNotice = notice && info?.available && (
    <aside className={styles.notice}>
      <ShieldCheck size={17} aria-hidden="true" />
      <p>{staff
        ? <>This AI looks up what your role can see. {info.changes ? "Emails, decisions and other risky changes wait for your approval." : "It can’t change anything."} What it reads, including applicants’ details, is processed by the AI provider. Chats are kept for {info.retentionDays ?? 30} days.</>
        : <>This AI uses your portal data. Changes need your approval. Chats are kept for {info.retentionDays ?? 30} days.</>}</p>
      <button type="button" onClick={dismissNotice} aria-label="Dismiss AI notice"><X size={16} /></button>
    </aside>
  );

  return (
    <KitProvider>
      <Dialog.Root open={open} onOpenChange={setOpen} modal={mobile}>
        {!open && (
          <Tip content={<>Ask Olentra <Kbd>Alt</Kbd> <Kbd>A</Kbd></>}>
            <Dialog.Trigger asChild>
              <button ref={launcherRef} type="button" className={styles.launcher} aria-keyshortcuts="Alt+A"
                aria-label={fromTools.length ? "Ask Olentra (changes wait for your approval)" : unread ? "Ask Olentra (answer ready)" : busy || waiting ? "Ask Olentra (answering)" : "Ask Olentra"}
                data-olentra-assistant="launcher">
                <span className={styles.logo}><AssistantMark size={22} /></span>
                Ask Olentra
                {unread || fromTools.length > 0 ? <span className={styles.unreadDot} aria-hidden="true" /> : (busy || waiting) && <ActivityDots />}
              </button>
            </Dialog.Trigger>
          </Tip>
        )}
        <Dialog.Portal>
          {mobile && <Dialog.Overlay className={styles.overlay} />}
          <Dialog.Content ref={setPanel} className={styles.panel} aria-describedby={undefined} aria-modal={mobile}
            data-olentra-assistant="panel" data-wide={wide || undefined} data-lenis-prevent=""
            onInteractOutside={event => event.preventDefault()} onEscapeKeyDown={onEscape}
            onOpenAutoFocus={event => { event.preventDefault(); event.target.focus({ preventScroll: true }); }}
            onCloseAutoFocus={event => event.preventDefault()}>
            <AssistantHeader
              history={isHistory} onHistory={showHistory} onBack={goBack} onNew={fresh} onClose={() => setOpen(false)}
              wide={wide} onToggleWide={toggleWide} mobile={mobile} loading={loading} blocked={blocked}
              canSpeak={info?.speechAutoPlay && speech.supported} autoSpeak={autoSpeak} onToggleSpeech={toggleAutoSpeak}
              onAbout={aboutAssistant} onHelp={staff ? null : prepareHelp} canHelp={canHelp}
            />
            {!connected && <p className={styles.offline} role="status"><WifiOff size={16} />Reconnecting to the portal…</p>}
            {isHistory ? (
              <ChatHistory
                channel={assistantChannel} currentId={info?.conversationId} deletedChats={deletedChats}
                canChange={!blocked} onOpen={openChat} onDownload={download}
                canDownload={!busy && !waiting && !loading && messages.some(row => row.text)}
                onDelete={confirmRemoval} onHelp={staff ? null : prepareHelp} canPrepareHelp={canHelp}
              />
            ) : (
              <>
                {waitingElsewhere.map(tool => (
                  <div key={tool.conversationId} className={styles.fromTool} role="status">
                    <p>{tool.count === 1 ? "1 change" : `${tool.count} changes`} from <strong dir="auto">{tool.from}</strong> {tool.count === 1 ? "waits" : "wait"} for your approval.</p>
                    <button type="button" disabled={blocked} onClick={() => openChat({ id: tool.conversationId })}>Review</button>
                  </div>
                ))}
                <div className={styles.bodyWrap}>
                  <div className={styles.body} ref={listRef} onScroll={onScroll}
                    role={welcome || loading ? "region" : "log"} aria-live="off"
                    aria-label={welcome ? "Get started with Olentra" : "Conversation with the Olentra Assistant"}
                    aria-busy={Boolean(busy) || waiting || loading}>
                    <div className={styles.content} ref={contentRef}>
                      {loading ? <AssistantSkeleton /> : (
                        <>
                          {info && !info.available && (
                            <div className={styles.unavailable} role="alert">
                              <CircleAlert size={24} />
                              <p>{info.reason}</p>
                              <button type="button" disabled={!connected} onClick={() => load()}>Try again</button>
                            </div>
                          )}
                          {welcome ? (
                            <AssistantWelcome info={info} onDraft={requestDraft} onAsk={ask} blocked={blocked} canAsk={canAsk}>
                              {privacyNotice}
                            </AssistantWelcome>
                          ) : privacyNotice}
                          {messages.map((row, index) => {
                            const day = dayLabel(row.at);
                            const divider = day && day !== dayLabel(messages[index - 1]?.at);
                            return (
                              <Fragment key={row.id}>
                                {divider && <div className={styles.date}>{day}</div>}
                                <AssistantMessage
                                  staff={staff} row={row} latest={row === lastUser || row === lastAnswer} busy={!canAsk}
                                  onEdit={edit} onRetry={retry} onAsk={ask} onRate={rateAnswer} onAnnounce={setAnnounce}
                                  speech={speech} feedbackOn={info?.feedback !== false} progress={connected && progress}>
                                  {row.role === "assistant" && cardsByTurn.get(row.turnId)?.map(renderCard)}
                                </AssistantMessage>
                              </Fragment>
                            );
                          })}
                          {standalone.map(action => (
                            <div key={action.id} ref={action.id === helpCardId ? helpCardRef : undefined} tabIndex={-1}>
                              {renderCard(action)}
                            </div>
                          ))}
                          {connected && progress && lastAnswer?.status !== "streaming" && <AssistantStatus>{progress}</AssistantStatus>}
                        </>
                      )}
                    </div>
                  </div>
                  {showJump && !welcome && !loading && (
                    <button type="button" className={styles.jump} onClick={jump}><ArrowDown size={15} />Jump to latest</button>
                  )}
                </div>
                <AssistantComposer
                  input={input} setInput={setInput} inputRef={inputRef} info={info} busy={busy} blocked={blocked} loading={loading}
                  connected={connected} canAsk={canAsk} onAsk={ask} onStop={stop} onMic={mic} dictation={dictation}
                  voiceNote={voiceNote} onAcceptVoiceNote={acceptVoiceNote} onCancelVoiceNote={() => setVoiceNote(false)}
                  sendError={sendError} onAbout={aboutAssistant}
                />
              </>
            )}
            <div className={styles.srOnly} aria-live="polite" aria-atomic="true">
              {connected && !isHistory && (progress || (!busy && announce))}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Modal open={about} onOpenChange={setAbout} title="About Olentra Assistant"
        description={staff ? "Olentra Assistant uses AI to answer questions about the internship dashboard, and to prepare changes for you when they are switched on." : "Olentra Assistant uses AI to answer questions about your application and internship."}>
        <div className={styles.about}>
          {staff ? <>
            <p>It looks things up with your own role, so it sees only what you can see. In Test mode it sees test accounts only. AI can make mistakes: check important details on the page itself before you act on them.</p>
            <p>{info?.changes ? "A small change that only staff see is made right away. Everything else, such as an email or a decision, waits on a card until you approve it. It never handles passwords or secret keys. Changes are recorded under your name in Staff & Roles → Activity." : "It can’t change anything, send emails or make decisions."} What it reads to answer you, including applicants’ names and emails, is processed by the AI provider.</p>
          </> : <>
            <p>It reads your own portal information. Review important details in the portal, especially deadlines and offer terms. AI can make mistakes.</p>
            <p>Only you can approve a proposed change. Review each card before you approve it. To contact staff, choose “Talk to a person” in More options.</p>
          </>}
          <p>Chats are kept for {info?.retentionDays ?? 30} days. You can download or delete them in Your chats. All portal times use India Standard Time (IST).</p>
        </div>
      </Modal>
      <Modal open={replacement !== null} onOpenChange={next => { if (!next) setReplacement(null); }}
        title="Replace your draft?" description="You have an unsent question. Replacing it will put the selected question in the input for you to edit.">
        <div className={styles.modalActions}>
          <Button variant="secondary" onClick={() => setReplacement(null)}>Keep my draft</Button>
          <Button onClick={() => { putDraft(replacement); setReplacement(null); }}>Replace draft</Button>
        </div>
      </Modal>
      <Modal open={Boolean(confirmDelete)} onOpenChange={next => { if (!next && !deletingRef.current) setConfirmDelete(null); }} title={confirmDelete?.chat ? "Delete this chat?" : "Delete all your chats?"} description={`${confirmDelete?.chat ? `This removes “${confirmDelete.chat.title}”.` : "This removes all your chats with the assistant."}${staff ? "" : " Changes you already approved stay done."} This can't be undone.`}>
        {deleteError && <p className={styles.sendError} role="alert">{deleteError}</p>}
        <div className={styles.modalActions}>
          <Button variant="secondary" disabled={deleting} onClick={() => setConfirmDelete(null)}>Cancel</Button>
          <Button variant="danger" disabled={blocked} busy={deleting} onClick={removeChats}>{confirmDelete?.chat ? "Delete chat" : "Delete my chats"}</Button>
        </div>
      </Modal>
    </KitProvider>
  );
}
