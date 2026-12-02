"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CircleCheck, Compass, LogIn, LogOut, Moon, Sun, Wifi, WifiOff } from "lucide-react";
import { dayLabel, formatDuration, istDateTime, istDay, istTime, shortDuration, timeAgo } from "@/lib/intern/activity.mjs";
import styles from "./activity.module.css";

/** Re-renders every `intervalMs` so "for 12 min" stays true. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function StatusPill({ row, now }) {
  const state = !row.connected ? "away" : row.status;
  const label = state === "away" ? "Reconnecting" : state === "online" ? "Online" : "Idle";
  return <span className={styles.pill} data-state={state} title={`${label} since ${istTime(row.statusSince)} (${formatDuration(now - Date.parse(row.statusSince))})`}><i aria-hidden="true" />{label}</span>;
}

export function EventIcon({ kind, reason }) {
  const Icon = { signin: LogIn, online: Wifi, offline: reason === "signed-out" ? LogOut : WifiOff, page: Compass, action: CircleCheck, idle: Moon, active: Sun }[kind] || Compass;
  return <span className={styles.eventIcon} data-kind={kind} aria-hidden="true"><Icon size={14} strokeWidth={2.1} /></span>;
}

const lowerFirst = text => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * Activity log entries as sentences. `subject`: "link" (the intern's name, linking to their page),
 * "name" (their name as text) or "you" (the intern reading their own activity).
 */
export function EventList({ items, now, showDay = false, subject = "link" }) {
  let lastDay = "";
  return (
    <ol className={styles.events}>
      {items.map(item => {
        const day = istDay(item.at);
        const header = showDay && day !== lastDay;
        lastDay = day;
        const who = subject === "you" ? "You" : subject === "name" ? <strong>{item.name || "Intern"}</strong> : <Link href={`/intern/dashboard/applications/${encodeURIComponent(item.applicationId)}`}>{item.name || "Intern"}</Link>;
        return (
          <li key={item.id} data-day-start={header || undefined}>
            {header && <h3 className={styles.dayHeader}>{dayLabel(day)}</h3>}
            <div className={styles.event}>
              <EventIcon kind={item.kind} reason={item.reason} />
              <div>
                <p>{who} {lowerFirst(item.label || "")}{item.kind === "offline" && item.durationMs ? ` after ${formatDuration(item.durationMs)}` : ""}</p>
                <small><time dateTime={item.at} title={istDateTime(item.at)}>{istTime(item.at)}</time>{now ? ` · ${timeAgo(item.at, now)}` : ""}</small>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Time in the portal per day, as small bars (the last bar is today). */
export function DayBars({ days }) {
  if (!days?.length) return null;
  const max = Math.max(1, ...days.map(day => day.onlineMs));
  return (
    <div>
      <div className={styles.miniBars} role="img" aria-label={`Time in the portal on each of the last ${days.length} days`}>
        {days.map(day => (
          <span key={day.day} data-empty={!day.onlineMs || undefined} style={{ "--size": `${(day.onlineMs / max) * 100}%` }} title={`${dayLabel(day.day)}: ${day.onlineMs ? formatDuration(day.onlineMs) : "not in the portal"}${day.sessions ? `, ${day.sessions} ${day.sessions === 1 ? "visit" : "visits"}` : ""}`} />
        ))}
      </div>
      <div className={styles.miniAxis} aria-hidden="true"><span>{dayLabel(days[0].day, { weekday: false })}</span><span>Today</span></div>
    </div>
  );
}

/** Totals for the last `count` days of a day list. */
export function recentTotals(days, count = 7) {
  return (days || []).slice(-count).reduce((sum, day) => ({ onlineMs: sum.onlineMs + day.onlineMs, activeMs: sum.activeMs + day.activeMs, sessions: sum.sessions + day.sessions, days: sum.days + (day.onlineMs || day.sessions ? 1 : 0) }), { onlineMs: 0, activeMs: 0, sessions: 0, days: 0 });
}

/** Recent visits: when, how long, and how much of it was active. */
export function SessionList({ sessions }) {
  if (!sessions?.length) return <p className={styles.muted}>No visits recorded yet.</p>;
  return (
    <ul className={styles.sessions}>
      {sessions.map(session => (
        <li key={session.id}>
          <span>{dayLabel(istDay(session.startedAt))} · {istTime(session.startedAt)}–{session.endedAt ? istTime(session.endedAt) : "now"}</span>
          <span>{shortDuration(session.activeMs + session.idleMs)}{session.activeMs ? ` · ${shortDuration(session.activeMs)} active` : ""}</span>
        </li>
      ))}
    </ul>
  );
}
