"use client";

import { useEffect, useState } from "react";
import { useInternship } from "../InternshipProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Panel } from "./DashboardUI";
import { DayBars, EventList, SessionList, StatusPill, recentTotals, useNow } from "./ActivityParts";
import { formatDuration, timeAgo } from "@/lib/intern/activity.mjs";
import styles from "./activity.module.css";

/** One intern's portal activity on their applicant page. Opening it writes a (de-duplicated) audit row. */
export default function InternActivityPanel({ applicationId, name }) {
  const { commands } = useInternship();
  const query = useInternQuery("activity.timeline", { applicationId });
  const [older, setOlder] = useState({ items: [], next: undefined, loading: false, error: "" });
  const now = useNow(30_000);
  useEffect(() => { setOlder({ items: [], next: undefined, loading: false, error: "" }); }, [applicationId]);
  const data = query.data;
  const next = older.next === undefined ? data?.next : older.next;
  const first = String(name || "").split(" ")[0] || "This intern";
  async function loadMore() {
    setOlder(state => ({ ...state, loading: true, error: "" }));
    const result = await commands.activityTimeline({ applicationId, before: next });
    setOlder(state => result.ok ? { items: [...state.items, ...result.data.events], next: result.data.next, loading: false, error: "" } : { ...state, loading: false, error: result.error });
  }
  const week = recentTotals(data?.days, 7);
  const live = data?.live;
  const lastSeen = data?.sessions?.[0]?.lastSeenAt;
  return (
    <Panel className={styles.timeline}>
      <div className={styles.timelineHead}>
        <div>
          <h2>Portal activity</h2>
          <p>When {first} was in the intern portal, the pages they opened and the actions they took. Opening this is recorded in the audit log.</p>
        </div>
      </div>
      <QueryStatus query={query} label="portal activity" />
      {data && <>
        <p className={styles.nowLine}>
          {live ? <>
            <StatusPill row={live} now={now} />
            <span>{live.acknowledged ? (live.page ? `On ${live.page.label} for ${formatDuration(now - Date.parse(live.pageSince))}` : "Opening the portal") : "Hasn’t acknowledged the activity notice yet"} · in the portal for {formatDuration(now - Date.parse(live.onlineSince))}</span>
          </> : <span>Not in the portal now{lastSeen ? ` · last seen ${timeAgo(lastSeen, now)}` : ""}.</span>}
        </p>
        <div className={styles.timelineGrid}>
          <section>
            <h3>Last 14 days</h3>
            <DayBars days={data.days} />
            <p className={styles.stats}>
              <span>Last 7 days: <strong>{formatDuration(week.onlineMs)}</strong> in the portal</span>
              <span><strong>{week.days}</strong> {week.days === 1 ? "day" : "days"}</span>
              <span><strong>{week.sessions}</strong> {week.sessions === 1 ? "visit" : "visits"}</span>
            </p>
            <h3 className={styles.spaced}>Recent visits</h3>
            <SessionList sessions={data.sessions.slice(0, 6)} />
          </section>
          <section>
            <h3>Activity</h3>
            {data.events.length || older.items.length ? <EventList items={[...data.events, ...older.items]} now={now} showDay subject="name" /> : <p className={styles.muted}>Nothing recorded in the last {data.retentionDays} days.</p>}
            {older.error && <p role="alert" className={styles.error}>{older.error}</p>}
            {next && <div className={styles.more}><Button variant="ghost" onClick={loadMore} disabled={older.loading}>{older.loading ? "Loading…" : "Load older activity"}</Button></div>}
          </section>
        </div>
      </>}
    </Panel>
  );
}
