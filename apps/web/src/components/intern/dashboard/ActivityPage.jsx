"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, CircleCheck, Download, Pause, Play, ShieldCheck } from "lucide-react";
import { ScheduleSwitch, useScheduleSwitch, useScope } from "./ScheduleSplit";
import { ALL_BATCHES, describeScope } from "@/lib/intern/batch-scope.mjs";
import { useInternship } from "../InternshipProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, PageHeader, Panel, Tabs, exportCsv } from "./DashboardUI";
import { hasStaffPermission } from "./staffAccess";
import { KitProvider, LockedState, useUrlParam } from "./kit";
import { EventList, StatusPill, useNow } from "./ActivityParts";
import {
  DEFAULT_KINDS, KIND_FILTERS, activityEventCsv, activitySummaryCsv, dayLabel, eventMatchesKinds, formatDuration,
  istDateTime, istDay, istTime, mergeEvents, shiftDay, shortDuration, timeAgo,
} from "@/lib/intern/activity.mjs";
import page from "./pages.module.css";
import styles from "./activity.module.css";

const RANGES = [
  { id: "1", label: "Today", days: 1 },
  { id: "7", label: "7 days", days: 7 },
  { id: "30", label: "30 days", days: 30 },
  { id: "90", label: "90 days", days: 90 },
];

/** Subscribes to live presence while the page is open (again after a reconnect), and follows the pushes. */
function useLiveActivity({ enabled, channel, connected, testMode }) {
  const [live, setLive] = useState({ status: "loading", online: [], counts: null, today: null, recent: [], retentionDays: null, error: "" });
  useEffect(() => {
    if (!enabled || !channel) return undefined;
    if (!connected) {
      setLive(state => ({ ...state, status: state.status === "loading" ? "loading" : "reconnecting" }));
      return undefined;
    }
    let active = true;
    const stop = channel.listen(message => {
      if (!active) return;
      if (message.event === "intern.presence") setLive(state => ({ ...state, online: message.data?.online || [], counts: message.data?.counts || state.counts, today: message.data?.today || state.today }));
      if (message.event === "intern.activity") setLive(state => ({ ...state, recent: mergeEvents(state.recent, message.data?.items, 150) }));
    });
    void channel.subscribe({}).then(result => {
      if (!active) return;
      setLive(state => result.ok
        ? { ...state, status: "live", error: "", online: result.data.online || [], counts: result.data.counts, today: result.data.today, recent: mergeEvents([], result.data.recent, 150), retentionDays: result.data.retentionDays }
        : { ...state, status: "error", error: result.error });
    });
    return () => { active = false; stop(); void channel.unsubscribe(); };
  }, [enabled, channel, connected, testMode]);
  return live;
}

const programName = (programs, programId, fallback = "") => programs.find(program => program.id === programId)?.name || fallback || "Internship";

function LiveBadge({ status }) {
  const label = status === "live" ? "Live" : status === "reconnecting" ? "Reconnecting…" : status === "error" ? "Not live" : "Connecting…";
  return <span className={styles.liveBadge} data-status={status} role="status"><i aria-hidden="true" />{label}</span>;
}

/** Online and Idle filter the "In the portal now" list (clicking the active one shows all again); the rest are counts. */
function KpiCards({ live, status, onStatus }) {
  const { counts, today } = live;
  const items = [
    { id: "online", label: "Online now", value: counts?.online, hint: "Using the portal", tone: "online" },
    { id: "idle", label: "Idle", value: counts?.idle, hint: "No input for 5 min, or tab hidden", tone: "idle" },
    { id: "offline", label: "Offline", value: counts?.offline, hint: counts ? `of ${counts.activeInterns} active ${counts.activeInterns === 1 ? "intern" : "interns"}` : "Active interns not signed in", tone: "offline" },
    { id: "today", label: "In the portal today", value: today?.interns, hint: "Interns, IST day", tone: "blue" },
    { id: "time", label: "Time in portal today", value: today ? shortDuration(today.onlineMs) : undefined, hint: today ? `${shortDuration(today.activeMs)} active` : "All interns together", tone: "purple" },
    { id: "sessions", label: "Sessions today", value: today?.sessions, hint: today ? `${today.pageViews} pages · ${today.actions} actions` : "Continuous visits", tone: "blue" },
  ];
  return (
    <ul className={styles.kpis} aria-label="Live counts">
      {items.map(item => {
        const body = <><span>{item.label}</span><strong>{item.value ?? "—"}</strong><small>{item.hint}</small></>;
        if (item.id !== "online" && item.id !== "idle") return <li key={item.id} data-tone={item.tone}>{body}</li>;
        const active = status === item.id;
        return (
          <li key={item.id} data-tone={item.tone} data-action="true" data-active={active ? "true" : undefined}>
            <button type="button" className={styles.kpiButton} aria-pressed={active} title={active ? "Show everyone in the portal again" : `Show only ${item.id} interns`} onClick={() => onStatus(active ? "all" : item.id)}>{body}</button>
          </li>
        );
      })}
    </ul>
  );
}

function PersonCell({ row, programs, linkable }) {
  return (
    <div className={styles.person}>
      <Avatar person={{ name: row.name }} size={34} />
      <div>
        {linkable ? <Link href={`/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`}>{row.name || "Intern"}</Link> : <strong>{row.name || "Intern"}</strong>}
        <small>
          {programName(programs, row.programId, row.program)}
          {row.stage && row.stage !== "Joined" && <em>{row.stage}</em>}
          {row.test && <em>Test</em>}
        </small>
      </div>
    </div>
  );
}

function PresenceTable({ rows, now, programs, linkable }) {
  if (!rows.length) return <EmptyState title="Nobody here right now" description="Interns appear here the moment they open the portal." />;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead><tr><th scope="col">Intern</th><th scope="col">Status</th><th scope="col">Where in the portal</th><th scope="col">This visit</th></tr></thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.accountId}>
              <td data-label="Intern"><PersonCell row={row} programs={programs} linkable={linkable} /></td>
              <td data-label="Status"><StatusPill row={row} now={now} /></td>
              <td data-label="Where">
                {row.acknowledged ? (
                  row.page ? <><strong className={styles.pageName}>{row.page.label}</strong><small>for {formatDuration(now - Date.parse(row.pageSince))}</small></> : <small>Opening the portal…</small>
                ) : <small className={styles.muted}>Hasn’t acknowledged the activity notice yet, so pages aren’t shown</small>}
              </td>
              <td data-label="This visit">
                <strong>{formatDuration(now - Date.parse(row.onlineSince))}</strong>
                <small>since {istTime(row.onlineSince)}{row.tabs > 1 ? ` · ${row.tabs} tabs` : ""}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KindChips({ value, onChange }) {
  return (
    <div className={styles.chips} role="group" aria-label="Show">
      {KIND_FILTERS.map(kind => {
        const on = value.includes(kind.id);
        return <button key={kind.id} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter(id => id !== kind.id) : [...value, kind.id])}>{kind.label}</button>;
      })}
    </div>
  );
}

function LiveTab({ live, now, programs, linkable, status, setStatus, panelRef }) {
  const [programId, setProgramId] = useState("all");
  const [search, setSearch] = useState("");
  const [kinds, setKinds] = useState(DEFAULT_KINDS);
  const [frozen, setFrozen] = useState(null);
  const needle = search.trim().toLowerCase();
  const rows = live.online
    .filter(row => (status === "all" || row.status === status) && (programId === "all" || row.programId === programId) && (!needle || String(row.name).toLowerCase().includes(needle)))
    .sort((a, b) => (a.status === b.status ? String(a.name).localeCompare(String(b.name)) : a.status === "online" ? -1 : 1));
  const feed = (frozen || live.recent).filter(item => eventMatchesKinds(item, kinds));
  const waiting = frozen ? live.recent.filter(item => !frozen.some(seen => seen.id === item.id)).length : 0;
  return (
    <div className={styles.liveGrid}>
      <Panel ref={panelRef} className={styles.livePanel}>
        <div className={styles.panelHead}>
          <h2>In the portal now <span className={styles.count}>{live.online.length}</span></h2>
          <div className={styles.filters}>
            <div className={styles.segmented} role="group" aria-label="Status">
              {[["all", "All"], ["online", "Online"], ["idle", "Idle"]].map(([id, label]) => <button key={id} type="button" aria-pressed={status === id} onClick={() => setStatus(id)}>{label}</button>)}
            </div>
            <select aria-label="Role" value={programId} onChange={event => setProgramId(event.target.value)}>
              <option value="all">All roles</option>
              {programs.map(program => <option key={program.id} value={program.id}>{program.name}</option>)}
            </select>
            <input type="search" aria-label="Find an intern" placeholder="Find an intern" value={search} onChange={event => setSearch(event.target.value)} />
          </div>
        </div>
        {live.status === "error" ? <p role="alert" className={styles.error}>{live.error}</p> : live.status === "loading" ? <p className={styles.muted}>Connecting to live presence…</p> : <PresenceTable rows={rows} now={now} programs={programs} linkable={linkable} />}
      </Panel>
      <Panel className={styles.feedPanel}>
        <div className={styles.panelHead}>
          <h2>Live feed</h2>
          <Button variant="ghost" onClick={() => setFrozen(frozen ? null : live.recent)} aria-pressed={Boolean(frozen)}>
            {frozen ? <><Play size={14} /> Resume{waiting ? ` (${waiting} new)` : ""}</> : <><Pause size={14} /> Pause</>}
          </Button>
        </div>
        <KindChips value={kinds} onChange={setKinds} />
        {feed.length ? <EventList items={feed.slice(0, 60)} now={now} subject={linkable ? "link" : "name"} /> : <p className={styles.muted}>Sign-ins, pages and portal actions appear here as they happen.</p>}
      </Panel>
    </div>
  );
}

function DailyChart({ days }) {
  const maxInterns = Math.max(1, ...days.map(day => day.interns));
  const maxTime = Math.max(1, ...days.map(day => day.onlineMs));
  const busiest = days.reduce((best, day) => (day.interns > (best?.interns ?? -1) ? day : best), null);
  const marks = days.length <= 7 ? days : [days[0], days[Math.floor(days.length / 2)], days.at(-1)].filter(Boolean);
  return (
    <figure className={styles.chart}>
      <figcaption>
        <span><i data-series="interns" aria-hidden="true" />Interns in the portal</span>
        <span><i data-series="time" aria-hidden="true" />Time in portal</span>
      </figcaption>
      <div className={styles.chartBars} role="img" aria-label={`Interns in the portal each day, ${days[0]?.day} to ${days.at(-1)?.day}. Busiest day ${busiest ? `${dayLabel(busiest.day)} with ${busiest.interns}` : "none"}.`}>
        {days.map(day => (
          <div key={day.day} className={styles.chartDay} title={`${dayLabel(day.day)}: ${day.interns} ${day.interns === 1 ? "intern" : "interns"}, ${formatDuration(day.onlineMs)} in the portal, ${day.sessions} sessions`}>
            <span data-series="interns" style={{ "--size": `${(day.interns / maxInterns) * 100}%` }} />
            <span data-series="time" style={{ "--size": `${(day.onlineMs / maxTime) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className={styles.chartAxis} aria-hidden="true" data-spread={marks.length === days.length || undefined}>
        {marks.map(day => <span key={day.day}>{dayLabel(day.day, { weekday: days.length <= 7 })}</span>)}
      </div>
    </figure>
  );
}

const SUMMARY_COLUMNS = [
  { key: "name", label: "Intern" },
  { key: "daysActive", label: "Days" },
  { key: "onlineMs", label: "Time in portal" },
  { key: "activeMs", label: "Active" },
  { key: "sessions", label: "Sessions" },
  { key: "averageSessionMs", label: "Avg visit" },
  { key: "pageViews", label: "Pages" },
  { key: "actions", label: "Actions" },
  { key: "lastSeenAt", label: "Last seen" },
];

function HistoryTab({ programs, commands, notify, now, linkable, scoped = {} }) {
  const today = istDay(now);
  const [range, setRange] = useState("7");
  const [custom, setCustom] = useState({ from: shiftDay(today, -13), to: today });
  const [programId, setProgramId] = useState("all");
  const [sort, setSort] = useState({ key: "onlineMs", direction: -1 });
  const [busy, setBusy] = useState(false);
  const preset = RANGES.find(item => item.id === range);
  const from = preset ? shiftDay(today, -(preset.days - 1)) : custom.from;
  const to = preset ? today : custom.to;
  const params = useMemo(() => ({ from, to, ...scoped, ...(programId !== "all" ? { programId } : {}) }), [from, to, programId, scoped]);
  const query = useInternQuery("activity.history", params);
  const history = query.data;
  const interns = useMemo(() => {
    const list = [...(history?.interns || [])];
    return list.sort((a, b) => {
      const left = a[sort.key] ?? "", right = b[sort.key] ?? "";
      return (typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right))) * sort.direction;
    });
  }, [history, sort]);
  async function exportSummary() {
    setBusy(true);
    const result = await commands.activityExport({ kind: "summary", ...params });
    setBusy(false);
    if (!result.ok) { notify(result.error); return; }
    const { headers, rows } = activitySummaryCsv(result.data.rows, programs);
    exportCsv(`intern-activity-summary-${result.data.from}-to-${result.data.to}.csv`, headers, rows);
    notify(`Exported ${rows.length} ${rows.length === 1 ? "intern" : "interns"}. The export is recorded in the audit log.`);
  }
  return (
    <div className={styles.stack}>
      <Panel>
        <div className={styles.panelHead}>
          <div className={styles.filters}>
            <div className={styles.segmented} role="group" aria-label="Period">
              {RANGES.map(item => <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => setRange(item.id)}>{item.label}</button>)}
              <button type="button" aria-pressed={range === "custom"} onClick={() => setRange("custom")}>Custom</button>
            </div>
            {range === "custom" && <div className={styles.dates}>
              <label>From <input type="date" value={custom.from} max={custom.to} onChange={event => event.target.value && setCustom(value => ({ ...value, from: event.target.value }))} /></label>
              <label>To <input type="date" value={custom.to} min={custom.from} max={today} onChange={event => event.target.value && setCustom(value => ({ ...value, to: event.target.value }))} /></label>
            </div>}
            <select aria-label="Role" value={programId} onChange={event => setProgramId(event.target.value)}>
              <option value="all">All roles</option>
              {programs.map(program => <option key={program.id} value={program.id}>{program.name}</option>)}
            </select>
          </div>
          <Button variant="secondary" onClick={exportSummary} disabled={busy || !history}><Download size={15} /> Export summary</Button>
        </div>
        <QueryStatus query={query} label="activity history" />
        {history && <>
          <dl className={styles.totals}>
            <div><dt>Interns in the portal</dt><dd>{history.totals.interns}</dd></div>
            <div><dt>Time in portal</dt><dd>{formatDuration(history.totals.onlineMs)}</dd></div>
            <div><dt>Active</dt><dd>{formatDuration(history.totals.activeMs)}</dd></div>
            <div><dt>Sessions</dt><dd>{history.totals.sessions}</dd></div>
            <div><dt>Avg visit</dt><dd>{history.totals.sessions ? formatDuration(history.totals.onlineMs / history.totals.sessions) : "—"}</dd></div>
          </dl>
          <DailyChart days={history.days} />
        </>}
      </Panel>
      {history && <div className={styles.historyGrid}>
        <Panel>
          <h2 className={styles.panelTitle}>Each intern, {dayLabel(history.from, { weekday: false })} to {dayLabel(history.to, { weekday: false })}</h2>
          {interns.length ? <div className={styles.tableWrap}><table className={`${styles.table} ${styles.summary}`}>
            <thead><tr>{SUMMARY_COLUMNS.map(column => (
              <th key={column.key} scope="col" aria-sort={sort.key === column.key ? (sort.direction === 1 ? "ascending" : "descending") : undefined}>
                <button type="button" onClick={() => setSort(current => ({ key: column.key, direction: current.key === column.key ? -current.direction : column.key === "name" ? 1 : -1 }))}>
                  {column.label}{sort.key === column.key && (sort.direction === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                </button>
              </th>
            ))}</tr></thead>
            <tbody>{interns.map(person => (
              <tr key={person.applicationId}>
                <td data-label="Intern"><PersonCell row={person} programs={programs} linkable={linkable} /></td>
                <td data-label="Days">{person.daysActive}</td>
                <td data-label="Time in portal"><strong>{shortDuration(person.onlineMs)}</strong></td>
                <td data-label="Active">{shortDuration(person.activeMs)}</td>
                <td data-label="Sessions">{person.sessions}</td>
                <td data-label="Avg visit">{shortDuration(person.averageSessionMs)}</td>
                <td data-label="Pages">{person.pageViews}</td>
                <td data-label="Actions">{person.actions}</td>
                <td data-label="Last seen">{person.lastSeenAt ? <span title={istDateTime(person.lastSeenAt)}>{timeAgo(person.lastSeenAt, now)}</span> : "—"}</td>
              </tr>
            ))}</tbody>
          </table></div> : <EmptyState title="No portal visits in this period" description="Choose a longer period or another role." />}
        </Panel>
        <Panel className={styles.notSeen}>
          <h2 className={styles.panelTitle}>Not seen for {history.notSeenDays}+ days</h2>
          <p className={styles.muted}>Active interns with no portal visit since {dayLabel(shiftDay(today, -history.notSeenDays), { weekday: false })}.</p>
          {history.notSeen.length ? <ul>{history.notSeen.map(person => (
            <li key={person.applicationId}>
              {linkable ? <Link href={`/intern/dashboard/applications/${encodeURIComponent(person.applicationId)}`}>{person.name || person.applicationId}</Link> : <strong>{person.name || person.applicationId}</strong>}
              <small>{person.lastDay ? `Last seen ${dayLabel(person.lastDay, { weekday: false })} · ${person.daysAway} days ago` : `No visits in the last ${history.retentionDays} days`}</small>
            </li>
          ))}</ul> : <p className={styles.allSeen}><CircleCheck size={16} /> Every active intern visited recently.</p>}
        </Panel>
      </div>}
    </div>
  );
}

function LogTab({ programs, commands, notify, now, linkable, scoped = {} }) {
  const today = istDay(now);
  const [kinds, setKinds] = useState(DEFAULT_KINDS);
  const [programId, setProgramId] = useState("all");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState(() => shiftDay(today, -6));
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const name = useInternSearch(search.trim());
  const [log, setLog] = useState({ items: [], next: null, loading: true, error: "" });
  const filters = useMemo(() => ({ kinds, from, to, ...scoped, ...(programId !== "all" ? { programId } : {}), ...(name ? { search: name } : {}) }), [kinds, from, to, programId, name, scoped]);
  useEffect(() => {
    let active = true;
    setLog(state => ({ ...state, loading: true, error: "" }));
    void commands.activityFeed({ ...filters, limit: 50 }).then(result => {
      if (active) setLog(result.ok ? { items: result.data.items, next: result.data.next, loading: false, error: "" } : { items: [], next: null, loading: false, error: result.error });
    });
    return () => { active = false; };
  }, [commands, filters]);
  async function loadMore() {
    setLog(state => ({ ...state, loading: true }));
    const result = await commands.activityFeed({ ...filters, limit: 50, before: log.next });
    setLog(state => result.ok ? { items: [...state.items, ...result.data.items], next: result.data.next, loading: false, error: "" } : { ...state, loading: false, error: result.error });
  }
  async function exportLog() {
    setBusy(true);
    const result = await commands.activityExport({ kind: "events", ...filters });
    setBusy(false);
    if (!result.ok) { notify(result.error); return; }
    const { headers, rows } = activityEventCsv(result.data.rows, programs);
    exportCsv(`intern-activity-log-${result.data.from}-to-${result.data.to}.csv`, headers, rows);
    notify(result.data.truncated ? `Exported the newest ${rows.length.toLocaleString("en-IN")} entries; choose a shorter period for the rest.` : `Exported ${rows.length.toLocaleString("en-IN")} entries. The export is recorded in the audit log.`);
  }
  return (
    <Panel>
      <div className={styles.panelHead}>
        <div className={styles.filters}>
          <div className={styles.dates}>
            <label>From <input type="date" value={from} max={to} onChange={event => event.target.value && setFrom(event.target.value)} /></label>
            <label>To <input type="date" value={to} min={from} max={today} onChange={event => event.target.value && setTo(event.target.value)} /></label>
          </div>
          <select aria-label="Role" value={programId} onChange={event => setProgramId(event.target.value)}>
            <option value="all">All roles</option>
            {programs.map(program => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
          <input type="search" aria-label="Find an intern" placeholder="Find an intern" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        <Button variant="secondary" onClick={exportLog} disabled={busy}><Download size={15} /> Export log</Button>
      </div>
      <KindChips value={kinds} onChange={setKinds} />
      {log.error && <p role="alert" className={styles.error}>{log.error}</p>}
      {log.items.length ? <EventList items={log.items} showDay subject={linkable ? "link" : "name"} /> : !log.loading && !log.error && <EmptyState title="Nothing recorded" description="No activity matches these filters." />}
      {(log.loading || log.next) && <div className={styles.more}>
        {log.loading ? <span className={styles.muted}>Loading…</span> : <Button variant="ghost" onClick={loadMore}>Load older entries</Button>}
      </div>}
    </Panel>
  );
}

export default function ActivityPage() {
  const { account, data, activityChannel, connected, commands, notify, testMode } = useInternship();
  const allowed = hasStaffPermission(account, "activity.read");
  const isAdmin = account?.staffRole === "admin";
  // Names link to the applicant page only for staff who can open it.
  const linkable = hasStaffPermission(account, "applications.read");
  // The view lives in the address bar (?view=history|log), so a refresh or shared link keeps it.
  const [view, setTab] = useUrlParam("view", "live");
  const tab = ["live", "history", "log"].includes(view) ? view : "live";
  // The "In the portal now" status filter, here so the Online and Idle counts can set it.
  const [liveStatus, setLiveStatus] = useState("all");
  const livePanelRef = useRef(null);
  const now = useNow(15_000);
  const allLive = useLiveActivity({ enabled: allowed, channel: activityChannel, connected, testMode });
  // The top-bar batch, then Full-time / Part-time, for every tab (live rows that say which they're in).
  const [schedule, setSchedule] = useScheduleSwitch();
  const { batch, params: scoped } = useScope(schedule);
  const live = useMemo(() => {
    const keep = (row) => (batch === ALL_BATCHES || !row.batch || row.batch === batch) && (schedule === "all" || !row.schedule || row.schedule === schedule);
    return { ...allLive, online: allLive.online.filter(keep), recent: allLive.recent.filter(keep) };
  }, [allLive, batch, schedule]);
  const programs = useMemo(() => (data.programs || []).filter(program => program.status !== "draft"), [data.programs]);
  const showLiveStatus = (value) => {
    setLiveStatus(value);
    setTab("live");
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // After the Live tab renders, so the panel is there to scroll to.
    requestAnimationFrame(() => livePanelRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" }));
  };
  if (!allowed) return <KitProvider><div className={page.page}><PageHeader title="Live activity" /><Panel><LockedState what="intern activity (Staff & Roles → activity.read)" /></Panel></div></KitProvider>;
  return (
    <div className={`${page.page} ${styles.activity}`}>
      <PageHeader title="Live activity" description="Who is in the intern portal right now, what they are doing, and how they used it over time.">
        <LiveBadge status={live.status} />
      </PageHeader>
      <p className={styles.privacy}>
        <ShieldCheck size={16} aria-hidden="true" />
        <span>Interns are told about this and acknowledge it in the portal. Only portal pages and portal actions are recorded: no keystrokes, screenshots or message text, and nothing outside the portal. Opening or exporting this page is recorded in the audit log.</span>
      </p>
      {/* The live counts come from the server for everyone; the lists below follow the batch and schedule. */}
      <KpiCards live={allLive} status={tab === "live" ? liveStatus : "all"} onStatus={showLiveStatus} />
      {(batch !== ALL_BATCHES || schedule !== "all") && <p className={styles.footnote}>These counts cover every intern. The lists below show {describeScope({ batch, schedule })} only.</p>}
      <Tabs label="Activity views" value={tab} onChange={setTab} items={[{ id: "live", label: "Live" }, { id: "history", label: "History" }, { id: "log", label: "Activity log" }]} />
      <ScheduleSwitch view={schedule} onChoose={setSchedule} />
      {tab === "live" && <LiveTab live={live} now={now} programs={programs} linkable={linkable} status={liveStatus} setStatus={setLiveStatus} panelRef={livePanelRef} />}
      {tab === "history" && <HistoryTab programs={programs} commands={commands} notify={notify} now={now} linkable={linkable} scoped={scoped} />}
      {tab === "log" && <LogTab programs={programs} commands={commands} notify={notify} now={now} linkable={linkable} scoped={scoped} />}
      <p className={styles.footnote}>
        Times are India Standard Time. Activity is kept for {live.retentionDays ?? 90} days, then deleted automatically
        {isAdmin ? <>; change this in <Link href="/intern/dashboard/settings">Settings</Link>.</> : "."}
        {testMode ? " Test mode: showing test accounts only." : ""}
      </p>
    </div>
  );
}
