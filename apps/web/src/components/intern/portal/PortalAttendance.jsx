"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CalendarCheck, ChevronLeft, ChevronRight, Info, Video } from "lucide-react";
import { nextMeeting, opensLater, zoomUrl } from "@/lib/intern/team-standup.mjs";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "@/components/intern/useInternQuery";
import { Button, EmptyState, ErrorMessage, Heading, Loading, Panel } from "./PortalUI";
import portal from "./portal.module.css";
import css from "./attendance.module.css";

const TZ = "Asia/Kolkata";
const STATUSES = ["Present", "Late", "Partial", "Absent", "Excused", "Pending", "Requires review", "Cancelled"];
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" }) : "—");
const dayLabel = (date, today) => (today ? "Today" : new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" }));
const shortDay = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
const longDay = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "long" });
const minutes = (seconds) => (seconds == null ? "—" : `${Math.round(seconds / 60)} min`);
const monthEnd = (month) => { const [year, number] = month.split("-").map(Number); return `${month}-${String(new Date(Date.UTC(year, number, 0)).getUTCDate()).padStart(2, "0")}`; };
const STATE = { Upcoming: "Upcoming", Starting: "Starting now", "In progress": "In progress", Cancelled: "Cancelled", Ended: "Ended" };

function Badge({ status }) {
  return <span className={css.badge} data-status={String(status || "Pending").toLowerCase().replaceAll(" ", "-")}>{status || "Pending"}</span>;
}

/** Opens the intern's own join link. The tab opens first so pop-up blockers allow it. Clicking isn't attendance. */
function useJoin() {
  const { commands } = useInternship();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function join(meeting) {
    setBusy(meeting.seriesId); setError("");
    const tab = window.open("", "_blank");
    try {
      const result = await commands.joinAttendanceMeeting(meeting.seriesId);
      const url = result.ok ? zoomUrl(result.data?.joinUrl) : null;
      if (!url) { tab?.close(); setError(result.ok ? "Your meeting link couldn't be opened. Please contact your coordinator." : result.error || "Couldn't get your meeting link."); return; }
      if (tab) { tab.opener = null; tab.location.href = url; } else window.location.assign(url);
    } finally { setBusy(""); }
  }
  return { join, busy, error };
}

function MeetingCard({ meeting, compact = false }) {
  const { join, busy, error } = useJoin();
  const next = meeting.next;
  // A standup's room opens 5 minutes before; the button follows the clock without a reload.
  const [now, setNow] = useState(() => Date.now());
  const opens = opensLater(next, now);
  useEffect(() => {
    if (!opens) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [opens]);
  const registrationNote = meeting.registration === "Failed" ? "We couldn’t register you with Zoom yet. Your coordinator can see this and will fix it." : meeting.registration === "Pending" ? "Your personal link is being prepared; Join will finish it." : null;
  return (
    <section className={css.meeting} data-compact={compact} aria-label={meeting.title}>
      <span className={css.meetingIcon}><Video size={22} /></span>
      <div className={css.meetingBody}>
        <small>{next ? `${dayLabel(next.date, next.today)} · ${clock(next.startAt)}–${clock(next.endAt)} IST` : `${meeting.startTime} IST`}</small>
        <strong>{meeting.title} {next && <Badge status={STATE[next.status] || next.status} />}</strong>
        <p>
          {next?.status === "Cancelled" ? "This meeting is cancelled." : next?.status === "In progress" ? "The meeting has started. Join with your own link so your attendance is recorded." : next?.status === "Starting" ? (next.openRoom ? "It’s time. Join with your own link so your attendance is recorded." : "It’s time: the host will let everyone in shortly.") : `${meeting.durationMinutes} minutes. Join with your own link from here so Zoom knows it’s you.${next?.openRoom ? " The room opens 5 minutes before." : ""}`}
          {meeting.lastDate ? ` These meetings run until ${longDay(meeting.lastDate)}.` : meeting.internship?.endOn ? ` These meetings run until ${longDay(meeting.internship.endOn)}, the end of your internship.` : ""}
          {registrationNote ? ` ${registrationNote}` : ""}
        </p>
        <ErrorMessage>{error}</ErrorMessage>
      </div>
      <div className={css.meetingActions}>
        <Button onClick={() => void join(meeting)} disabled={!meeting.canJoin || Boolean(busy || opens)} busy={busy === meeting.seriesId}>{opens ? `Opens ${next.today ? "" : `${dayLabel(next.date, false)}, `}${opens}` : "Join meeting"}</Button>
        {compact && <Link href="/intern/portal/attendance" className={css.link}>My attendance <ArrowRight size={14} /></Link>}
      </div>
    </section>
  );
}

/** The dashboard's "today's meeting" card, shown to interns expected at a meeting. */
export function TodayMeetingCard() {
  const { account } = useInternship();
  const peek = useInternQuery("attendance.mine", { peek: true }, { enabled: account?.role === "intern" });
  const meeting = nextMeeting(peek.data?.meetings);
  return meeting ? <MeetingCard meeting={meeting} compact /> : null;
}

export default function PortalAttendance() {
  const [filters, setFilters] = useState({ month: "", status: "all", page: 1 });
  const params = {
    page: filters.page,
    ...(filters.status === "all" ? {} : { status: filters.status }),
    ...(filters.month ? { from: `${filters.month}-01`, to: monthEnd(filters.month) } : {}),
  };
  const query = useInternQuery("attendance.mine", params);
  const data = query.data;
  const set = (field) => (event) => setFilters((current) => ({ ...current, [field]: event.target.value, page: 1 }));
  if (query.loading) return <Loading />;
  const summary = data?.summary;
  const history = data?.history;
  const pages = history ? Math.max(1, Math.ceil(history.total / history.pageSize)) : 1;
  return (
    <>
      <Heading title="Attendance" description="Your meetings and your attendance record." />
      <ErrorMessage>{query.error}</ErrorMessage>
      {data && (
        <>
          <p className={css.notice}><Info size={16} /> {data.notice}</p>
          {data.meetings.length ? data.meetings.map((meeting) => <MeetingCard key={meeting.seriesId} meeting={meeting} />) : (
            <Panel><EmptyState icon={CalendarCheck} title="No meeting for you right now" description="When your batch or team has a meeting, it appears here with your personal Join button." /></Panel>
          )}
          <div className={css.tiles}>
            <article data-tone="main"><strong>{summary.percent == null ? "—" : `${summary.percent}%`}</strong><span>Attendance</span></article>
            {["Present", "Late", "Partial", "Absent", "Excused", "Pending"].map((status) => (
              <article key={status}><strong>{status === "Pending" ? summary.counts.Pending + summary.counts["Requires review"] : summary.counts[status]}</strong><span>{status}</span></article>
            ))}
          </div>
          <p className={css.rule}>{data.percentRule}</p>
          <Panel>
            <div className={css.filters}>
              <h2>History</h2>
              <label>Month<input type="month" value={filters.month} onChange={set("month")} /></label>
              <label>Status
                <select value={filters.status} onChange={set("status")}>
                  <option value="all">All</option>
                  {STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
              </label>
            </div>
            {!history.items.length ? <EmptyState icon={CalendarCheck} title="Nothing here yet" description={filters.month || filters.status !== "all" ? "No meetings match these filters." : "Your attendance appears here after each meeting."} /> : (
              <>
                <div className={portal.tableWrap}>
                  <table className={portal.table}>
                    <thead><tr><th>Date</th><th>Meeting</th><th>Starts</th><th>Joined</th><th>Left</th><th>Time</th><th>%</th><th>Status</th></tr></thead>
                    <tbody>
                      {history.items.map((item) => (
                        <tr key={item.id}>
                          <td>{shortDay(item.date)}</td>
                          <td>{item.title}{!item.required && <small className={css.muted}> (optional)</small>}</td>
                          <td>{clock(item.scheduledStartAt)}</td>
                          <td>{clock(item.firstJoinAt)}</td>
                          <td>{clock(item.lastLeaveAt)}</td>
                          <td>{minutes(item.creditedSeconds)}</td>
                          <td>{item.percent == null ? "—" : `${item.percent}%`}</td>
                          <td><Badge status={item.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {pages > 1 && (
                  <div className={css.pager}>
                    <Button variant="ghost" onClick={() => setFilters((current) => ({ ...current, page: current.page - 1 }))} disabled={history.page <= 1}><ChevronLeft size={15} /> Newer</Button>
                    <span>Page {history.page} of {pages}</span>
                    <Button variant="ghost" onClick={() => setFilters((current) => ({ ...current, page: current.page + 1 }))} disabled={history.page >= pages}>Older <ChevronRight size={15} /></Button>
                  </div>
                )}
              </>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
