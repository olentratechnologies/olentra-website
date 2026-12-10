"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Bell, Check, CircleAlert, Clock, ExternalLink, LoaderCircle, Plus, Send, ShieldCheck, Sparkles, Square, Trash2, X } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import styles from "./assistant.module.css";

/**
 * The Olentra Assistant in the candidate and intern portal (docs/portal-assistant.md).
 * Answers stream in over the portal's socket as assistant.* events. It reads the person's own
 * portal data, and changes something only when they approve the card it shows.
 */
const NOTICE_KEY = "olentra.assistant.notice.v1";

/** A small, safe subset of Markdown: paragraphs, "- " lists and **bold**. Never renders HTML. */
function Rich({ text }) {
  const blocks = String(text || "").split(/\n{2,}/);
  const inline = line => line.split(/(\*\*[^*]+\*\*)/g).map((part, i) => part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>);
  return blocks.map((block, index) => {
    const lines = block.split("\n").filter(line => line.trim());
    if (lines.length && lines.every(line => /^\s*([-•*]|\d+[.)])\s+/.test(line))) {
      return <ul key={index}>{lines.map((line, i) => <li key={i}>{inline(line.replace(/^\s*([-•*]|\d+[.)])\s+/, ""))}</li>)}</ul>;
    }
    return <p key={index}>{lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}{inline(line)}</Fragment>)}</p>;
  });
}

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
function ActionCard({ action, link, onApprove, onReject }) {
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

export default function AssistantPanel() {
  const { assistantChannel, session, my } = useInternship();
  // A person with applications to several roles has one chat per application.
  const applicationId = my?.application?.id ?? null;
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([]);
  const [actions, setActions] = useState([]);
  // Private links (e.g. a personal meeting link) live only in this tab, never in the saved chat.
  const [links, setLinks] = useState({});
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(null); // { turnId|null }
  const [notice, setNotice] = useState(false);
  const [announce, setAnnounce] = useState("");
  const listRef = useRef(null), inputRef = useRef(null), busyRef = useRef(null);
  busyRef.current = busy;

  // Show the button only when the assistant is on for this person.
  useEffect(() => {
    let live = true;
    if (session?.role !== "intern") { setAvailable(false); return undefined; }
    assistantChannel.status().then(result => { if (live) setAvailable(Boolean(result.ok && result.data?.available)); });
    return () => { live = false; };
  }, [assistantChannel, session?.role, session?.accountId, applicationId]);

  // Switching application starts from that application's own chat.
  useEffect(() => {
    setInfo(null); setMessages([]); setActions([]); setLinks({}); setBusy(null);
  }, [applicationId]);

  const load = useCallback(async (fresh = false) => {
    setLoading(true);
    const result = await assistantChannel.open(fresh);
    setLoading(false);
    if (!result.ok) { setInfo({ available: false, reason: result.error || "The assistant is unavailable right now." }); return; }
    setInfo(result.data);
    setActions(result.data.actions || []);
    setMessages((result.data.messages || []).map((row, i) => ({ id: `${row.turnId}-${row.role}-${i}`, role: row.role, text: row.text, turnId: row.turnId, status: "done", steps: [] })));
  }, [assistantChannel]);

  useEffect(() => {
    if (!open) return undefined;
    try { setNotice(window.localStorage.getItem(NOTICE_KEY) !== "seen"); } catch { setNotice(true); }
    if (!info) void load();
    setTimeout(() => inputRef.current?.focus(), 50);
    const onKey = event => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, info, load]);

  // Streamed answer events for the current turn.
  useEffect(() => {
    if (!open) return undefined;
    return assistantChannel.listen(message => {
      const data = message.data || {};
      const current = busyRef.current;
      if (!current || (current.turnId && current.turnId !== data.turnId)) return;
      if (message.event === "assistant.approval" && data.action) {
        setActions(rows => rows.some(row => row.id === data.action.id) ? rows : [...rows, data.action]);
        setMessages(rows => rows.map(row => row.role === "assistant" && row.status === "streaming" ? { ...row, turnId: data.turnId } : row));
        setAnnounce("A change is ready for your approval.");
        return;
      }
      setMessages(rows => rows.map(row => {
        if (row.role !== "assistant" || row.status !== "streaming") return row;
        if (message.event === "assistant.text") return { ...row, turnId: data.turnId, text: row.text + (data.delta || "") };
        if (message.event === "assistant.tool_start") return { ...row, turnId: data.turnId, steps: [...row.steps, { id: data.callId, title: data.title, ok: null }] };
        if (message.event === "assistant.tool_end") return { ...row, steps: row.steps.map(step => step.id === data.callId ? { ...step, ok: data.ok } : step) };
        if (message.event === "assistant.done") return { ...row, turnId: data.turnId, text: data.status === "done" ? data.text || row.text : row.text, status: data.status, error: data.error || null };
        return row;
      }));
      if (message.event === "assistant.done") {
        setBusy(null);
        setAnnounce(data.status === "done" ? "Answer ready." : data.status === "cancelled" ? "Stopped." : "The answer failed.");
        setInfo(old => old ? { ...old, remainingToday: Math.max(0, (old.remainingToday ?? 1) - 1) } : old);
      }
    });
  }, [open, assistantChannel]);

  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [messages]);

  const ask = async text => {
    const question = String(text ?? input).trim();
    // Not while a chat is loading: a question sent now would go to the chat being replaced.
    if (!question || busy || loading || !info?.conversationId) return;
    setInput("");
    const stamp = Date.now();
    setMessages(rows => [...rows, { id: `u-${stamp}`, role: "user", text: question, status: "done", steps: [] }, { id: `a-${stamp}`, role: "assistant", text: "", status: "streaming", steps: [] }]);
    setBusy({ turnId: null });
    const result = await assistantChannel.send(info.conversationId, question);
    if (result.ok) { setBusy(old => old ? { turnId: result.data.turnId } : old); return; }
    setBusy(null);
    setMessages(rows => rows.map(row => row.id === `a-${stamp}` ? { ...row, status: "failed", error: result.error || "The assistant couldn't answer. Please try again." } : row));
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
  const approveAction = async (action, options) => settle(await assistantChannel.approve(action.id, options), action);
  const rejectAction = async action => settle(await assistantChannel.reject(action.id), action);

  const stop = async () => { if (busy?.turnId) await assistantChannel.cancel(busy.turnId); };
  const fresh = async () => { if (busy || loading) return; setInfo(old => old ? { ...old, conversationId: null } : old); setMessages([]); setActions([]); await load(true); inputRef.current?.focus(); };
  const forget = async () => {
    if (busy || loading || !window.confirm("Delete all your chats with the assistant? This can't be undone.")) return;
    await assistantChannel.forget();
    setInfo(old => old ? { ...old, conversationId: null } : old); setMessages([]); setActions([]); await load(true);
  };
  const dismissNotice = () => { setNotice(false); try { window.localStorage.setItem(NOTICE_KEY, "seen"); } catch { /* private mode */ } };

  if (!available) return null;
  const empty = !messages.length;
  return (
    <>
      {!open && (
        <button type="button" className={styles.launcher} onClick={() => setOpen(true)} aria-label="Open Olentra Assistant">
          <Sparkles size={18} aria-hidden="true" /> <span>Ask Olentra</span>
        </button>
      )}
      {open && (
        <section className={styles.panel} role="dialog" aria-modal="false" aria-label="Olentra Assistant">
          <header className={styles.header}>
            <div className={styles.title}><Sparkles size={18} aria-hidden="true" /> <strong>Olentra Assistant</strong></div>
            <div className={styles.headerActions}>
              <button type="button" onClick={fresh} disabled={Boolean(busy) || loading} title="New chat" aria-label="New chat"><Plus size={17} /></button>
              <button type="button" onClick={forget} disabled={Boolean(busy) || loading} title="Delete my chats" aria-label="Delete my chats"><Trash2 size={16} /></button>
              <button type="button" onClick={() => setOpen(false)} title="Close" aria-label="Close assistant"><X size={18} /></button>
            </div>
          </header>

          <div className={styles.body} ref={listRef}>
            {notice && (
              <div className={styles.notice}>
                <p><strong>An AI assistant.</strong> It reads only your own portal data. It can prepare changes for you, but nothing changes until you approve the card it shows. It can make mistakes, so check important details. Chats are kept for {info?.retentionDays ?? 30} days.</p>
                <button type="button" onClick={dismissNotice}>Got it</button>
              </div>
            )}
            {loading && <div className={styles.loading}><LoaderCircle size={18} className={styles.spin} aria-hidden="true" /> Getting your portal ready…</div>}
            {!loading && info && !info.available && <div className={styles.unavailable}><CircleAlert size={18} aria-hidden="true" /> {info.reason}</div>}
            {!loading && info?.available && empty && (
              <div className={styles.welcome}>
                <p>Hi {info.firstName}! Ask me about your {info.stage === "intern" ? "tasks, deadlines, projects, handbooks and standing" : "application, interview and next steps"}.</p>
                <div className={styles.suggestions}>
                  {(info.suggestions || []).map(text => <button type="button" key={text} onClick={() => ask(text)}>{text}</button>)}
                </div>
              </div>
            )}
            {messages.map(row => row.role === "update" ? (
              <p key={row.id} className={styles.update}><Bell size={14} aria-hidden="true" /> {row.text}</p>
            ) : (
              <div key={row.id} className={row.role === "user" ? styles.user : styles.assistant}>
                {row.steps?.length > 0 && (
                  <ul className={styles.steps} aria-label="What the assistant checked">
                    {row.steps.map(step => <li key={step.id}>{step.ok === null ? <LoaderCircle size={13} className={styles.spin} aria-hidden="true" /> : step.ok ? <Check size={13} aria-hidden="true" /> : <CircleAlert size={13} aria-hidden="true" />} {step.title}</li>)}
                  </ul>
                )}
                {row.text ? <div className={styles.text}><Rich text={row.text} /></div> : row.status === "streaming" && !row.steps?.length ? <div className={styles.typing} aria-label="Thinking"><span /><span /><span /></div> : null}
                {row.status === "cancelled" && <p className={styles.meta}>Stopped.</p>}
                {row.error && <p className={styles.error}>{row.error}</p>}
                {row.role === "assistant" && row.turnId && actions.filter(action => action.turnId === row.turnId).map(action => <ActionCard key={`${action.id}-${action.status}`} action={action} link={links[action.id]} onApprove={approveAction} onReject={rejectAction} />)}
              </div>
            ))}
            {/* Cards from a turn with no text of its own. */}
            {actions.filter(action => !messages.some(row => row.role === "assistant" && row.turnId === action.turnId)).map(action => (
              <div key={`${action.id}-${action.status}`} className={styles.assistant}><ActionCard action={action} link={links[action.id]} onApprove={approveAction} onReject={rejectAction} /></div>
            ))}
          </div>

          <form className={styles.composer} onSubmit={event => { event.preventDefault(); void ask(); }}>
            <textarea
              ref={inputRef} rows={1} maxLength={2000} value={input} placeholder={info?.available ? "Ask about your internship…" : ""}
              disabled={!info?.available} aria-label="Your question"
              onChange={event => setInput(event.target.value)}
              onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void ask(); } }}
            />
            {busy ? (
              <button type="button" onClick={stop} disabled={!busy.turnId} aria-label="Stop the answer" title="Stop"><Square size={16} /></button>
            ) : (
              <button type="submit" disabled={!input.trim() || !info?.available || loading} aria-label="Send" title="Send"><Send size={16} /></button>
            )}
          </form>
          <p className={styles.footer}>{info?.available && typeof info.remainingToday === "number" ? `${info.remainingToday} questions left today · ` : ""}AI answers can be wrong; the portal is the source of truth.</p>
          <div className={styles.srOnly} aria-live="polite">{announce}</div>
        </section>
      )}
    </>
  );
}
