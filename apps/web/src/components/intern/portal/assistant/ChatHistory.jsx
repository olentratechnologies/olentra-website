"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Flag, Headset, LoaderCircle, MessageSquare, Search, Trash2 } from "lucide-react";
import { filterChats, messageTime } from "@/lib/intern/assistant-ui.mjs";
import styles from "./assistant.module.css";

/**
 * The person's past chats for this application: search by title, open one, delete one. Also the
 * place to download the open chat or delete every chat.
 */
export default function ChatHistory({ channel, currentId, deletedChats, canChange, onOpen, onDownload, canDownload, onDelete, onHelp, canPrepareHelp }) {
  const [chats, setChats] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const searchRef = useRef(null);

  useEffect(() => {
    let live = true;
    channel.list().then(result => {
      if (!live) return;
      if (result.ok) setChats(result.data.chats || []); else setError(result.error || "Your chats couldn't be loaded.");
    });
    searchRef.current?.focus();
    return () => { live = false; };
  }, [channel]);

  const shown = filterChats(chats?.filter(chat => !deletedChats.includes(chat.id)), query);
  return (
    <div className={styles.history}>
      <div className={styles.historyTools}>
        <label className={styles.search}>
          <Search size={14} aria-hidden="true" />
          <span className={styles.srOnly}>Search your chats</span>
          <input ref={searchRef} type="search" value={query} placeholder="Search your chats" onChange={event => setQuery(event.target.value)} />
        </label>
      </div>
      {error && <p className={styles.sendError} role="alert">{error}</p>}
      {chats === null && !error && <div className={styles.loading} role="status"><LoaderCircle size={16} className={styles.spin} aria-hidden="true" /> Loading your chats…</div>}
      {chats && !shown.length && <p className={styles.meta}>{query ? "No chat matches that." : "No past chats yet."}</p>}
      {shown.length > 0 && (
        <ul className={styles.chatList} aria-label="Your chats">
          {shown.map(chat => (
            <li key={chat.id} className={chat.id === currentId ? styles.chatCurrent : undefined}>
              <button type="button" className={styles.chatOpen} onClick={() => onOpen(chat)} disabled={!canChange} aria-current={chat.id === currentId ? "true" : undefined}>
                <MessageSquare size={14} aria-hidden="true" />
                <span>{chat.title}</span>
                <time dateTime={chat.updatedAt}>{messageTime(chat.updatedAt)?.full.replace(/ \d{4},/, ",") ?? ""}</time>
              </button>
              <button type="button" className={styles.chatDelete} onClick={() => onDelete(chat)} disabled={!canChange} aria-label={`Delete chat: ${chat.title}`}><Trash2 size={14} aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.historyFooter}>
        <button type="button" onClick={() => onHelp("report_problem")} disabled={!canPrepareHelp}><Flag size={14} aria-hidden="true" /> Report a problem</button>
        <button type="button" onClick={() => onHelp("talk_to_person")} disabled={!canPrepareHelp}><Headset size={14} aria-hidden="true" /> Talk to a person</button>
        <button type="button" onClick={onDownload} disabled={!canDownload}><Download size={14} aria-hidden="true" /> Download the open chat</button>
        <button type="button" onClick={() => onDelete(null)} disabled={!canChange}><Trash2 size={14} aria-hidden="true" /> Delete all my chats</button>
      </div>
    </div>
  );
}
