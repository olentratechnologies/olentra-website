"use client";

import { useEffect, useRef, useState } from "react";
import { CircleAlert, Download, Flag, Headset, MessagesSquare, MessageSquare, RotateCcw, Search, Trash2 } from "lucide-react";
import { groupChats } from "@/lib/intern/assistant-history.mjs";
import { filterChats, messageTime } from "@/lib/intern/assistant-ui.mjs";
import { AssistantSkeleton } from "./AssistantLoader";
import styles from "./history.module.css";

function ChatRow({ chat, current, canChange, onOpen, onDelete, showDate }) {
  const time = messageTime(chat.updatedAt);
  return (
    <li className={styles.row} data-current={current || undefined}>
      <button type="button" className={styles.open} onClick={() => onOpen(chat)} disabled={!canChange} aria-current={current || undefined}>
        <MessageSquare size={17} aria-hidden="true" />
        <span className={styles.details}>
          <bdi className={styles.title} title={chat.title}>{chat.title}</bdi>
          <span className={styles.metadata}>
            {current && <span>Current chat</span>}
            {time && <time dir="ltr" dateTime={time.iso} title={time.full} aria-label={time.full}>{showDate ? time.full : `${time.short} IST`}</time>}
          </span>
        </span>
      </button>
      <button type="button" className={styles.remove} onClick={() => onDelete(chat)} disabled={!canChange} aria-label={`Delete chat: ${chat.title}`}>
        <Trash2 size={16} aria-hidden="true" />
      </button>
    </li>
  );
}

/** History belongs to the active application. Deletion still requires the panel's confirmation. */
export default function ChatHistory({ channel, currentId, deletedChats, canChange, onOpen, onDownload, canDownload, onDelete, onHelp, canPrepareHelp }) {
  const [chats, setChats] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const historyRef = useRef(null);
  const searchRef = useRef(null);

  useEffect(() => {
    let live = true;
    const load = async () => {
      const failure = "Your chats couldn’t be loaded.";
      try {
        const result = await channel.list();
        if (!live) return;
        if (result.ok) setChats(result.data.chats || []);
        else setError(result.error || failure);
      } catch {
        if (live) setError(failure);
      }
    };
    void load();
    // Keep history visible above the on-screen keyboard until the person chooses Search.
    const touch = window.matchMedia("(pointer: coarse), (max-width: 680px)").matches;
    (touch ? historyRef : searchRef).current?.focus({ preventScroll: true });
    return () => { live = false; };
  }, [channel, attempt]);

  const retry = () => { setError(""); setAttempt(value => value + 1); };
  const shown = filterChats(chats?.filter(chat => !deletedChats.includes(chat.id)), query);
  const searching = Boolean(query.trim());
  return (
    <section ref={historyRef} className={styles.history} tabIndex={-1} aria-label="Chat history">
      <label className={styles.search}>
        <Search size={17} aria-hidden="true" />
        <input ref={searchRef} type="search" dir="auto" autoComplete="off" value={query} placeholder="Search your chats" aria-label="Search your chats" onChange={event => setQuery(event.target.value)} />
      </label>

      <div className={styles.results}>
        {error ? (
          <div className={styles.empty}>
            <CircleAlert size={24} aria-hidden="true" />
            <p role="alert">{error}</p>
            <button type="button" onClick={retry}><RotateCcw size={15} aria-hidden="true" /> Try again</button>
          </div>
        ) : chats === null ? (
          <AssistantSkeleton history />
        ) : !shown.length ? (
          <div className={styles.empty} role="status">
            <MessagesSquare size={25} aria-hidden="true" />
            <strong>{searching ? "No matching chats" : "No chats yet"}</strong>
            <p>{searching ? "Try another word from the chat title." : "Your conversations will appear here."}</p>
          </div>
        ) : (
          groupChats(shown).map(([label, rows]) => (
            <div key={label} className={styles.group}>
              <h3>{label}</h3>
              <ul aria-label={label}>
                {rows.map(chat => (
                  <ChatRow key={chat.id} chat={chat} current={chat.id === currentId} showDate={label === "Earlier"}
                    canChange={canChange} onOpen={onOpen} onDelete={onDelete} />
                ))}
              </ul>
            </div>
          ))
        )}
      </div>

      <div className={styles.tools}>
        {onHelp && <>
          <button type="button" onClick={() => onHelp("talk_to_person")} disabled={!canPrepareHelp}><Headset size={16} aria-hidden="true" /> Talk to a person</button>
          <button type="button" onClick={() => onHelp("report_problem")} disabled={!canPrepareHelp}><Flag size={16} aria-hidden="true" /> Report a problem</button>
        </>}
        <button type="button" onClick={onDownload} disabled={!canDownload}><Download size={16} aria-hidden="true" /> Download the open chat</button>
        <button type="button" className={styles.destructive} onClick={() => onDelete(null)} disabled={!canChange}><Trash2 size={16} aria-hidden="true" /> Delete all my chats</button>
      </div>
    </section>
  );
}
