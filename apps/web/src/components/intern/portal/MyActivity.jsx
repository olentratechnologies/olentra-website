"use client";

import { useInternQuery } from "@/components/intern/useInternQuery";
import { DayBars, EventList, SessionList, recentTotals, useNow } from "../dashboard/ActivityParts";
import { formatDuration, istDateTime } from "@/lib/intern/activity.mjs";
import { ActivityNoticeText } from "./ActivityNotice";
import { ErrorMessage, Panel } from "./PortalUI";
import activityStyles from "../dashboard/activity.module.css";
import noticeStyles from "./activity-notice.module.css";

/** The intern's own portal activity: exactly what staff can see about them, and the notice again. */
export default function MyActivity() {
  const query = useInternQuery("activity.mine", {});
  const now = useNow(60_000);
  const data = query.data;
  const week = recentTotals(data?.days, 7);
  return (
    <Panel className={activityStyles.timeline}>
      <div className={activityStyles.timelineHead}>
        <div>
          <h2>Activity &amp; privacy</h2>
          <p>{data?.acknowledged && data.acknowledgedAt ? `You acknowledged how your portal activity is recorded on ${istDateTime(data.acknowledgedAt)}. This is what Olentra can see.` : "How your activity in this portal is recorded, and what Olentra can see."}</p>
        </div>
      </div>
      <details className={noticeStyles.details}>
        <summary>What is recorded, who sees it and for how long</summary>
        <ActivityNoticeText retentionDays={data?.retentionDays ?? 90} />
      </details>
      {query.error && <ErrorMessage>{query.error}</ErrorMessage>}
      {data && <div className={activityStyles.timelineGrid}>
        <section>
          <h3>Your last 14 days</h3>
          <DayBars days={data.days} />
          <p className={activityStyles.stats}>
            <span>Last 7 days: <strong>{formatDuration(week.onlineMs)}</strong> in the portal</span>
            <span><strong>{week.sessions}</strong> {week.sessions === 1 ? "visit" : "visits"}</span>
          </p>
          <h3 className={activityStyles.spaced}>Recent visits</h3>
          <SessionList sessions={data.sessions} />
        </section>
        <section>
          <h3>Recently</h3>
          {data.events.length ? <EventList items={data.events} now={now} subject="you" /> : <p className={activityStyles.muted}>Nothing recorded yet.</p>}
        </section>
      </div>}
    </Panel>
  );
}
