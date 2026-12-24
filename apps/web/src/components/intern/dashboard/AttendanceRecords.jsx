"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Ban, CheckCheck, Download, PencilLine, RefreshCw, RotateCcw, ShieldCheck, ShieldOff, UserCheck, UserX, Wifi } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, EmptyState, Modal, Panel, StatCards, StatusBadge, exportCsv } from "./DashboardUI";
import { ScheduleBadge, ScheduleSwitch, useScheduleSwitch } from "./ScheduleSplit";
import { useBatchScope } from "./BatchScope";
import { ALL_BATCHES, scopeParams } from "@/lib/intern/batch-scope.mjs";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import common from "./pages.module.css";
import offerStyles from "./offers.module.css";
import styles from "./attendance.module.css";
import tableStyles from "./attendance-table.module.css";


const TZ = "Asia/Kolkata";
const CORRECTABLE = ["Present", "Late", "Partial", "Absent", "Excused"];
const STATUS_FILTERS = ["Present", "Late", "Partial", "Absent", "Excused", "Pending", "Requires review", "Cancelled"];
// The "Pending / review" card's filter: either status.
const PENDING_OR_REVIEW = "pending_or_review";
const statusMatches = (filter, value) => filter === value || (filter === PENDING_OR_REVIEW && (value === "Pending" || value === "Requires review"));
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" }) : "—");
const stamp = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: TZ, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
const day = (date) => (date ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "—");
const duration = (seconds) => {
  if (seconds == null) return "—";
  const minutes = Math.round(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
};
const percent = (value) => (value == null ? "—" : `${value}%`);
const errorText = (result, fallback) => (typeof result.error === "string" ? result.error : fallback);
const todayIn = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toLocaleDateString("en-CA", { timeZone: TZ });
const FLAG_TEXT = {
  "unresolved-participants": "Someone in the meeting couldn't be identified; it might be this intern",
  "shared-link": "Two different names used this intern's personal link at the same time",
  "no-leave-time": "Zoom never reported when they left",
};

/**
 * The automatic-decision switch. Off until the identity check proves interns are matched by their
 * registrant ID: until then, finalized results are visible to admins but stay Pending for interns.
 */
export function AutoDecisions({ series, onChanged }) {
  const { commands, notify } = useDashboard();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const on = series.autoDecisions;
  async function save() {
    setBusy(true);
    try {
      const result = await commands.setAttendanceAutoDecisions({ id: series.id, on: !on, reason });
      if (!result.ok) { notify(errorText(result, "Couldn't change automatic decisions.")); return; }
      notify(!on ? `Automatic decisions are on. ${result.data.sessionsChanged} meeting${result.data.sessionsChanged === 1 ? "" : "s"} updated.` : "Automatic decisions are off. Results show as Pending to interns.");
      setOpen(false); setReason("");
      await onChanged();
    } finally { setBusy(false); }
  }
  return (
    <div className={styles.readiness} data-ready={on}>
      {on ? <ShieldCheck size={18} /> : <ShieldOff size={18} />}
      <div>
        <strong>{on ? "Automatic Present / Late / Absent is on" : "Automatic Present / Late / Absent is off"}</strong>
        <small>{on ? `Interns see their result as soon as Zoom's list is synced.${series.autoDecisionsChangedBy ? ` Turned on by ${series.autoDecisionsChangedBy}, ${stamp(series.autoDecisionsChangedAt)}.` : ""}` : `Attendance is still recorded and calculated. You see the result; interns see Pending. ${!series.teamId || series.autoDecisionsChangedAt ? "Turn it on once the identity check shows every join matched by registrant ID." : series.autoDecisionsHold ? `It hasn't turned on by itself because of ${stamp(series.autoDecisionsHold.at)}: ${series.autoDecisionsHold.reason}` : "It turns on by itself after the first standup where everyone is identified."}`}</small>
      </div>
      <Button variant={on ? "secondary" : "primary"} onClick={() => setOpen(true)}>{on ? "Turn off" : "Turn on"}</Button>
      {open && (
        <Modal open onOpenChange={(value) => { if (!value && !busy) setOpen(false); }} title={on ? "Turn off automatic decisions?" : "Turn on automatic decisions?"} description={on ? "Finalized results go back to Pending for interns. Your corrections stay." : "Every finalized meeting of this series will show its calculated result to interns. Do this only after a test meeting where every intern was matched by registrant ID on the Identity check tab."}>
          <div className={styles.form}>
            <label>Reason<input value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} placeholder={on ? "For example: identity problems with mobile joins" : "For example: test on 3 Dec, 3 accounts, all matched by registrant ID"} /></label>
          </div>
          <div className={offerStyles.reminderActions}>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
            <Button onClick={() => void save()} disabled={busy || reason.trim().length < 3}>{busy ? "Saving…" : on ? "Turn off" : "Turn on"}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Meetings of a series, newest first, and the chosen day in detail. */
export function AttendanceSessions({ series, picked, onPick }) {
  const list = useInternQuery("attendance.sessions", { id: series.id, limit: 60 });
  const items = list.data?.items || [];
  // A day from a link that isn't one of this meeting's days falls back to the newest, with a note.
  const missing = Boolean(picked && list.data && !items.some((item) => item.id === picked));
  const sessionId = list.data ? (missing ? items[0]?.id : picked || items[0]?.id) || "" : "";
  return (
    <>
      <Panel aria-busy={list.loading || list.refreshing}>
        <div className={common.toolbar}>
          <label className={styles.inlineLabel}>Meeting
            <select className={offerStyles.select} value={sessionId} onChange={(event) => onPick(event.target.value === items[0]?.id ? "" : event.target.value)} disabled={!items.length}>
              {items.map((item) => <option key={item.id} value={item.id}>{day(item.date)} · {item.status}{item.finalizedAt ? "" : ` · sync ${item.syncStatus.toLowerCase()}`}</option>)}
            </select>
          </label>
          <Button variant="ghost" onClick={() => void list.refresh()}><RefreshCw size={14} /> Refresh</Button>
        </div>
        <QueryStatus query={list} label="meetings" compact />
        {missing && <p className={styles.muted} role="status">The day in this link isn&apos;t one of this meeting&apos;s days. Showing the latest.</p>}
        {list.data && !items.length && <EmptyState title="No meetings yet" description="Each day's meeting appears here 2 hours before it starts, with the interns expected to attend. Live joins show as soon as the meeting starts." />}
      </Panel>
      {sessionId && <SessionDay key={sessionId} sessionId={sessionId} onChanged={() => list.refresh()} />}
    </>
  );
}

function SessionDay({ sessionId, onChanged }) {
  const { commands, notify } = useDashboard();
  // The top-bar batch, then Full-time / Part-time (kept in the address, shared with the other tabs).
  const { batch } = useBatchScope();
  const [schedule, setSchedule] = useScheduleSwitch();
  const [status, setStatus] = useState("all");
  const [correcting, setCorrecting] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [busy, setBusy] = useState("");
  const listRef = useRef(null);
  const query = useInternQuery("attendance.session", { sessionId, ...scopeParams({ batch, schedule }) });
  const data = query.data;
  const session = data?.session;
  const live = data && !data.final && session?.status === "In progress";
  // While the meeting runs, joins and leaves appear within seconds; refresh every 20 seconds.
  const refresh = query.refresh;
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(() => void refresh(), 20_000);
    return () => clearInterval(timer);
  }, [live, refresh]);
  async function after() { await refresh(); await onChanged(); }
  async function syncNow() {
    setBusy("sync");
    try {
      const result = await commands.syncAttendanceSession(sessionId);
      if (!result.ok) { notify(errorText(result, "Couldn't sync with Zoom.")); return; }
      notify(result.data.ok ? `Synced: ${result.data.message}` : `Not final yet: ${result.data.message}`);
      await after();
    } finally { setBusy(""); }
  }
  if (!data) return <Panel><QueryStatus query={query} label="meeting" /></Panel>;
  const counts = data.autoDecisions ? data.counts : data.calculated;
  const items = data.items.filter((item) => status === "all" || statusMatches(status, item.effectiveStatus) || statusMatches(status, item.calculatedStatus));
  const card = (value) => ({ active: status === value, onSelect: () => setStatus(status === value ? "all" : value) });
  const canSync = session.status !== "Cancelled";
  return (
    <>
      <Panel className={styles.seriesHead}>
        <div>
          <h2>{day(session.date)} <StatusBadge status={session.status} /> {session.status !== "Scheduled" && session.status !== "Cancelled" && <StatusBadge status={data.final ? "Final" : session.syncStatus === "Requires review" ? "Requires review" : "Provisional"} />}</h2>
          <p className={styles.muted}>
            Scheduled {clock(session.scheduledStartAt)}–{clock(session.scheduledEndAt)} IST{session.actualStartAt ? ` · started ${clock(session.actualStartAt)}` : ""}{session.actualEndAt ? ` · ended ${clock(session.actualEndAt)}` : ""}
            {!session.scheduled && (session.unscheduledReason === "time" ? " · started outside the scheduled time (doesn't count)" : " · not a scheduled day (doesn't count)")}
          </p>
          <p className={styles.muted}>
            Policy for this day: late after {session.policy.graceMinutes} min · present at {session.policy.minPercent}%{session.policy.minMinutes ? ` and ${session.policy.minMinutes} min` : ""} · {session.policy.required ? "required" : "optional"}
          </p>
          {session.cancel && <p className={styles.muted}>Cancelled by {session.cancel.by}: {session.cancel.reason}</p>}
          {session.syncMessage && <p className={session.syncStatus === "Requires review" || session.syncStatus === "Failed" ? styles.error : styles.muted}>{session.syncMessage}</p>}
          {!data.final && session.nextSyncAt && <p className={styles.muted}>Next try with Zoom {stamp(session.nextSyncAt)} (attempt {session.syncAttempts + 1}).</p>}
          {session.lastSyncAt && <p className={styles.muted}>Last sync {stamp(session.lastSyncAt)}.</p>}
        </div>
        <div className={styles.headActions}>
          {canSync && <Button variant="secondary" onClick={() => void syncNow()} disabled={Boolean(busy)}><RefreshCw size={15} /> {busy === "sync" ? "Syncing…" : data.final ? "Sync again" : "Sync now"}</Button>}
          {canSync && !data.final && ["Requires review", "Failed"].includes(session.syncStatus) && <Button variant="secondary" onClick={() => setFinalizing(true)}><CheckCheck size={15} /> Finalize with data available</Button>}
          <Button variant="ghost" onClick={() => setCancelling(true)}>{session.status === "Cancelled" ? <><RotateCcw size={15} /> Restore meeting</> : <><Ban size={15} /> Cancel meeting</>}</Button>
        </div>
      </Panel>
      {!data.autoDecisions && (data.final || live) && <p className={styles.notice}><ShieldOff size={16} /> Automatic decisions are off: the counts below are what the result {data.final ? "is" : "is heading for"}. Interns see Pending until you turn them on.</p>}
      <StatCards scrollTo={listRef} items={[
        { id: "expected", label: "Expected", value: data.expected, icon: "users", tone: "blue", active: status === "all", onSelect: () => setStatus("all") },
        { id: "present", label: "Present", value: counts.counts.Present, icon: "check", tone: "green", ...card("Present") },
        { id: "late", label: "Late", value: counts.counts.Late, icon: "clock", tone: "orange", ...card("Late") },
        { id: "partial", label: "Partial", value: counts.counts.Partial, icon: "clock", tone: "purple", ...card("Partial") },
        { id: "absent", label: "Absent", value: counts.counts.Absent, icon: "users", tone: "pink", ...card("Absent") },
        { id: "excused", label: "Excused", value: counts.counts.Excused, icon: "star", tone: "purple", ...card("Excused") },
        { id: "pending", label: "Pending / review", value: counts.counts.Pending + counts.counts["Requires review"], icon: "clock", tone: "blue", ...card(PENDING_OR_REVIEW) },
        { id: "rate", label: live ? `Attendance % · ${data.connectedNow} in the meeting now` : "Attendance %", value: percent(counts.percent), icon: "trophy", tone: "green" },
      ]} />
      {data.unresolved.length > 0 && <Unresolved data={data} sessionId={sessionId} onChanged={after} />}
      <Panel ref={listRef} aria-busy={query.loading || query.refreshing}>
        <div className={common.toolbar}>
          <p className={styles.muted}>{data.percentRule}</p>
          <div className={common.filters}>
            <ScheduleSwitch view={schedule} onChoose={setSchedule} />
            <select aria-label="Status" className={offerStyles.select} value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="all">All statuses</option>
              {STATUS_FILTERS.map((value) => <option key={value} value={value}>{value}</option>)}
              <option value={PENDING_OR_REVIEW}>Pending or requires review</option>
            </select>
            <Button variant="ghost" onClick={() => void refresh()}><RefreshCw size={14} /> Refresh</Button>
          </div>
        </div>
        <QueryStatus query={query} label="attendance" />
        {!items.length ? <EmptyState title="No interns to show" description="Nobody matches these filters." /> : (
          <div className={common.tableWrap}>
            <table className={`${common.table} ${tableStyles.table}`}>
              <thead><tr><th>Intern</th><th>Zoom email</th><th>First join</th><th>Last leave</th><th>Time counted</th><th>%</th><th>Status</th><th><span className={common.srOnly}>Actions</span></th></tr></thead>
              <tbody>
                {items.map((item) => {
                  const shownCalc = item.calculatedStatus || (item.provisionalStatus && item.provisionalStatus !== "Absent" ? item.provisionalStatus : null);
                  return (
                    <tr key={item.recordId}>
                      <td><span className={styles.cellStack}><strong>{item.name} <ScheduleBadge schedule={item.scheduleId} /></strong><small>{item.batch || "No batch"} · {item.applicationId}{!item.expected ? " · not expected" : ""}</small></span></td>
                      <td><span className={styles.cellStack}>{item.zoomEmail || "—"}{item.matchedBy?.length > 0 && <small>matched by {item.matchedBy.join(", ")}</small>}</span></td>
                      <td>{clock(item.metrics?.firstJoinAt)}{item.metrics?.lateSeconds > 0 && <small className={styles.muted}> +{duration(item.metrics.lateSeconds)}</small>}</td>
                      <td>{item.connectedNow ? <span className={styles.liveDot}><Wifi size={13} /> In meeting</span> : clock(item.metrics?.lastLeaveAt)}</td>
                      <td><span className={styles.cellStack}>{duration(item.metrics?.creditedSeconds)}{item.metrics?.connections > 1 && <small>{item.metrics.connections} connections · {duration(item.metrics.connectedSeconds)} online</small>}</span></td>
                      <td>{percent(item.metrics?.percent)}</td>
                      <td className={tableStyles.status}>
                        <span className={styles.cellStack}>
                          <StatusBadge status={item.effectiveStatus} />
                          {shownCalc && shownCalc !== item.effectiveStatus && <small>{item.provisional ? "heading for" : "calculated"}: {shownCalc}</small>}
                          {item.override && <small>Corrected by {item.override.by}: {item.override.reason}</small>}
                          {item.flags.map((flag) => <small key={flag} className={styles.error}>{FLAG_TEXT[flag] || flag}</small>)}
                        </span>
                      </td>
                      <td><Button variant="ghost" title="Correct / Excuse" onClick={() => setCorrecting(item)} disabled={session.status === "Cancelled"}><PencilLine size={14} aria-hidden="true" /> <span className={tableStyles.actionText}>Correct / Excuse</span><span className={common.srOnly}> {item.name}</span></Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {data.guests.length > 0 && <Guests data={data} sessionId={sessionId} onChanged={after} />}
      {session.syncLog.length > 0 && (
        <details className={styles.log}>
          <summary>Sync history ({session.syncLog.length})</summary>
          <ul>{session.syncLog.map((entry) => <li key={entry.at + entry.message}>{stamp(entry.at)} · {entry.ok ? "OK" : "Not final"}{entry.manual ? " (by an admin)" : ""}: {entry.message}</li>)}</ul>
        </details>
      )}
      {correcting && <CorrectDialog item={correcting} onClose={() => setCorrecting(null)} onSaved={async () => { setCorrecting(null); await after(); }} />}
      {cancelling && <ReasonDialog title={session.status === "Cancelled" ? "Restore this meeting?" : "Cancel this meeting?"} description={session.status === "Cancelled" ? "It counts again. If it already took place, sync it afterwards." : "Nobody is marked for a cancelled meeting and it doesn't count towards anyone's attendance."} confirm={session.status === "Cancelled" ? "Restore" : "Cancel meeting"} onClose={() => setCancelling(false)} onConfirm={async (reason) => {
        const result = await commands.cancelAttendanceSession({ sessionId, reason, restore: session.status === "Cancelled" });
        if (!result.ok) { notify(errorText(result, "Couldn't change the meeting.")); return false; }
        notify(session.status === "Cancelled" ? "Meeting restored." : "Meeting cancelled.");
        setCancelling(false); await after(); return true;
      }} />}
      {finalizing && <ReasonDialog title="Finalize with the data available?" description="Zoom's participant list is missing or incomplete. This uses what Zoom returned plus the live join/leave events. Connections without a leave time aren't counted." confirm="Finalize" onClose={() => setFinalizing(false)} onConfirm={async (reason) => {
        const result = await commands.finalizeAttendanceSession(sessionId, reason);
        if (!result.ok) { notify(errorText(result, "Couldn't finalize.")); return false; }
        notify(result.data.message); setFinalizing(false); await after(); return true;
      }} />}
    </>
  );
}

/** Participants nobody could identify: an admin assigns them to an intern or marks them as not an intern. */
function Unresolved({ data, sessionId, onChanged }) {
  const { commands, notify } = useDashboard();
  const [choice, setChoice] = useState({});
  const [busy, setBusy] = useState("");
  const people = useMemo(() => [...data.items].sort((a, b) => a.name.localeCompare(b.name)), [data.items]);
  async function resolve(group, params) {
    setBusy(group.groupKey);
    try {
      const result = await commands.resolveAttendanceIdentity({ sessionId, groupKey: group.groupKey, ...params });
      if (!result.ok) { notify(errorText(result, "Couldn't save.")); return; }
      notify(params.guest ? "Marked as not an intern." : "Assigned. Their time now counts for that intern.");
      await onChanged();
    } finally { setBusy(""); }
  }
  return (
    <Panel className={styles.unresolved}>
      <h2><UserX size={17} /> Not identified ({data.unresolved.length})</h2>
      <p className={styles.muted}>Zoom didn&apos;t send a registrant ID or a registered email for these participants. Names are only suggestions: assign someone only if you know who it was. Absent interns show “Requires review” until these are settled.</p>
      <ul className={styles.groupList}>
        {data.unresolved.map((group) => {
          const selected = choice[group.groupKey] ?? group.suggestions[0]?.applicationId ?? "";
          return (
            <li key={group.groupKey}>
              <div className={styles.cellStack}>
                <strong>{group.names.join(" / ") || "No name"}</strong>
                <small>{group.email ? `${group.email} · ` : ""}{group.connections} connection{group.connections === 1 ? "" : "s"} · {group.minutes} min · first joined {clock(group.firstJoinAt)}</small>
              </div>
              <select aria-label={`Intern for ${group.names[0] || "participant"}`} className={offerStyles.select} value={selected} onChange={(event) => setChoice((current) => ({ ...current, [group.groupKey]: event.target.value }))}>
                <option value="">Choose an intern…</option>
                {group.suggestions.length > 0 && <optgroup label="Similar names">{group.suggestions.map((person) => <option key={`s-${person.applicationId}`} value={person.applicationId}>{person.name}</option>)}</optgroup>}
                <optgroup label="Everyone in this meeting">{people.map((person) => <option key={person.applicationId} value={person.applicationId}>{person.name}</option>)}</optgroup>
              </select>
              <Button onClick={() => void resolve(group, { applicationId: selected, reason: "Assigned on the attendance page" })} disabled={!selected || Boolean(busy)}><UserCheck size={14} /> Assign</Button>
              <Button variant="ghost" onClick={() => void resolve(group, { guest: true, reason: "Not an intern" })} disabled={Boolean(busy)}>Not an intern</Button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function Guests({ data, sessionId, onChanged }) {
  const { commands, notify } = useDashboard();
  return (
    <details className={styles.log}>
      <summary>Not interns: staff, and people marked as guests ({data.guests.length})</summary>
      <ul>
        {data.guests.map((group) => (
          <li key={group.groupKey}>
            {group.names.join(" / ") || "No name"} · {group.minutes} min
            {!group.decided ? " · staff account" : <>{" "}<Button variant="ghost" onClick={async () => {
              const result = await commands.resolveAttendanceIdentity({ sessionId, groupKey: group.groupKey, clear: true, reason: "Undone" });
              if (!result.ok) { notify(errorText(result, "Couldn't undo.")); return; }
              await onChanged();
            }}>Undo</Button></>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function CorrectDialog({ item, onClose, onSaved }) {
  const { commands, notify } = useDashboard();
  const [status, setStatus] = useState(item.override?.status || "Excused");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const result = await commands.correctAttendanceRecord({ recordId: item.recordId, status: status === "clear" ? null : status, reason });
      if (!result.ok) { notify(errorText(result, "Couldn't save the correction.")); return; }
      notify(status === "clear" ? "Correction removed." : `Marked ${status}.`);
      await onSaved();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`Correct attendance for ${item.name}`} description="Your correction replaces the calculated status, is kept even when Zoom is synced again, and is recorded in the audit log with your reason.">
      <div className={styles.form}>
        <label>Status
          <select className={offerStyles.select} value={status} onChange={(event) => setStatus(event.target.value)}>
            {CORRECTABLE.map((value) => <option key={value} value={value}>{value === "Excused" ? "Excused (approved absence)" : value}</option>)}
            {item.override && <option value="clear">Remove my correction (use the calculated status)</option>}
          </select>
        </label>
        <label>Reason<input value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} placeholder="For example: approved leave, Zoom outage, joined by phone" /></label>
        {item.calculatedStatus && <p className={styles.muted}>Calculated from Zoom: {item.calculatedStatus}{item.metrics ? ` (${duration(item.metrics.creditedSeconds)}, ${percent(item.metrics.percent)})` : ""}.</p>}
      </div>
      <div className={offerStyles.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void save()} disabled={busy || reason.trim().length < 3}>{busy ? "Saving…" : "Save correction"}</Button>
      </div>
    </Modal>
  );
}

function ReasonDialog({ title, description, confirm, onClose, onConfirm }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={title} description={description}>
      <div className={styles.form}><label>Reason<input value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} /></label></div>
      <div className={offerStyles.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Back</Button>
        <Button onClick={async () => { setBusy(true); try { await onConfirm(reason.trim()); } finally { setBusy(false); } }} disabled={busy || reason.trim().length < 3}>{busy ? "Working…" : confirm}</Button>
      </div>
    </Modal>
  );
}

/** Daily, weekly, monthly, per-intern and per-batch reports, with a CSV of every record. */
export function AttendanceReports({ series }) {
  const { commands, notify } = useDashboard();
  // Batch from the top bar and Full-time / Part-time from the page, like every intern list.
  const { batch } = useBatchScope();
  const [schedule, setSchedule] = useScheduleSwitch();
  const [filters, setFilters] = useState(() => ({ from: daysAgo(29), to: todayIn(), groupBy: "day" }));
  const [exporting, setExporting] = useState(false);
  // Grouping by batch only makes sense across batches.
  const groupBy = filters.groupBy === "batch" && batch !== ALL_BATCHES ? "day" : filters.groupBy;
  const params = { seriesId: series.id, from: filters.from, to: filters.to, groupBy, ...scopeParams({ batch, schedule }) };
  const query = useInternQuery("attendance.report", params);
  const data = query.data;
  const set = (field) => (event) => setFilters((current) => ({ ...current, [field]: event.target.value }));
  async function download() {
    setExporting(true);
    try {
      const result = await commands.attendanceReport({ ...params, rows: true });
      if (!result.ok) { notify(errorText(result, "Couldn't export.")); return; }
      const minutes = (seconds) => (seconds == null ? "" : Math.round(seconds / 60));
      exportCsv(`attendance-${filters.from}-to-${filters.to}.csv`,
        ["Date", "Meeting", "Scheduled start (IST)", "Intern", "Application ID", "Batch", "Schedule", "Required", "First join (IST)", "Last leave (IST)", "Minutes counted", "Minutes online", "Attendance %", "Minutes late", "Connections", "Status", "Calculated status", "Correction reason"],
        result.data.rows.map((row) => [row.date, row.meeting, clock(row.scheduledStartAt), row.name, row.applicationId, row.batch, scheduleLabel(row.scheduleId) || row.scheduleId, row.required ? "Yes" : "No", clock(row.firstJoinAt), clock(row.lastLeaveAt), minutes(row.creditedSeconds), minutes(row.connectedSeconds), row.percent ?? "", minutes(row.lateSeconds), row.connections ?? "", row.status, row.calculatedStatus || "", row.correctionReason]));
    } finally { setExporting(false); }
  }
  return (
    <Panel aria-busy={query.loading || query.refreshing}>
      <div className={styles.reportFilters}>
        <label>From<input type="date" value={filters.from} max={filters.to} onChange={set("from")} /></label>
        <label>To<input type="date" value={filters.to} min={filters.from} onChange={set("to")} /></label>
        <label>Group by
          <select className={offerStyles.select} value={groupBy} onChange={set("groupBy")}>
            <option value="day">Day</option><option value="week">Week</option><option value="month">Month</option><option value="intern">Intern</option>{batch === ALL_BATCHES && <option value="batch">Batch</option>}
          </select>
        </label>
        <ScheduleSwitch view={schedule} onChoose={setSchedule} />
        <Button variant="secondary" onClick={() => void download()} disabled={exporting || !data?.total?.required}><Download size={14} /> {exporting ? "Exporting…" : "Export CSV"}</Button>
      </div>
      <QueryStatus query={query} label="report" />
      {data && (
        <>
          <p className={styles.muted}>{data.total.required} required records · {data.total.counted} with a final result · overall {percent(data.total.percent)}. {data.percentRule}</p>
          {!data.groups.length ? <EmptyState title="No attendance in this range" description="Change the dates or filters." /> : (
            <div className={common.tableWrap}>
              <table className={common.table}>
                <thead><tr><th>{{ day: "Date", week: "Week", month: "Month", intern: "Intern", batch: "Batch" }[data.groupBy]}</th><th>Present</th><th>Late</th><th>Partial</th><th>Absent</th><th>Excused</th><th>Pending</th><th>Attendance %</th></tr></thead>
                <tbody>
                  {data.groups.map((group) => (
                    <tr key={group.key}>
                      <td>{data.groupBy === "day" ? day(group.key) : data.groupBy === "intern" ? <span className={styles.cellStack}><strong>{group.label} <ScheduleBadge schedule={group.scheduleId} /></strong><small>{group.batch || "No batch"}</small></span> : group.label}</td>
                      <td>{group.counts.Present}</td><td>{group.counts.Late}</td><td>{group.counts.Partial}</td><td>{group.counts.Absent}</td><td>{group.counts.Excused}</td>
                      <td>{group.counts.Pending + group.counts["Requires review"]}</td><td><strong>{percent(group.percent)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
