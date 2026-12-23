"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CalendarClock, GitBranch, History, Layers, Plus, Send, ShieldCheck, Undo2 } from "lucide-react";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Panel } from "./DashboardUI";
import { describeAudit } from "@/lib/intern/audit-labels.mjs";
import ui from "./pages.module.css";
import styles from "./settings.module.css";

const num = (n) => Number(n || 0).toLocaleString("en-IN");
const count = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const when = (iso) => {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
};
const byStatusText = (map) => Object.entries(map || {}).map(([status, n]) => `${num(n)} ${status}`).join(", ");
/** The name after the highest-numbered batch: "Batch 1", "Batch 2" → "Batch 3". */
export function nextBatchName(names) {
  let best = null;
  for (const name of names || []) {
    const match = /^(.*?)(\d+)\s*$/.exec(name || "");
    if (match && (!best || Number(match[2]) > best.n)) best = { prefix: match[1], n: Number(match[2]) };
  }
  return best ? `${best.prefix}${best.n + 1}` : "Batch 2";
}

/**
 * Settings → Batches (admins). A batch is an intake for applications and a cohort for people who join:
 * one setting says where new applications go, another where people go when they join. Admins create
 * batches, move exactly the people they pick (by assignment or batch, role, schedule and status), and can
 * undo any move. Every change is listed here and in Staff & Roles → Activity.
 */
export default function BatchesSettings({ commands, notify }) {
  const query = useInternQuery("program.batchOverview", {});
  const data = query.data;
  return (
    <div className={styles.settingsForm}>
      <Panel className={styles.settingsPanel}>
        <div className={styles.sectionHeading}>
          <span><Layers size={19} /></span>
          <div>
            <h2>Batches</h2>
            <p>New applications are recorded in one batch, and people who join can be placed in another, so each batch holds exactly the cohort you want. Nobody changes batch unless an admin moves them, and every change can be traced and undone below.</p>
          </div>
        </div>
        <QueryStatus query={query} label="batches" compact />
        {data && <>
          <BatchTable data={data} commands={commands} notify={notify} refresh={query.refresh} />
          <div className={styles.divider} />
          <Routing data={data} commands={commands} notify={notify} refresh={query.refresh} />
          <div className={styles.divider} />
          <MovePeople data={data} commands={commands} notify={notify} refresh={query.refresh} />
          <div className={styles.divider} />
          <BatchHistory data={data} commands={commands} notify={notify} refresh={query.refresh} />
        </>}
      </Panel>
    </div>
  );
}

function BatchTable({ data, commands, notify, refresh }) {
  const names = data.batches.map((row) => row.name);
  const [name, setName] = useState(() => nextBatchName(names));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const clean = name.trim().replace(/\s+/g, " ");
  const exists = names.some((item) => item.toLowerCase() === clean.toLowerCase());
  async function create() {
    setBusy(true); setError("");
    const result = await commands.createBatch(clean);
    setBusy(false);
    if (!result?.ok) { setError(result?.error || "Couldn’t create the batch. Try again."); return; }
    notify(`${clean} created. Choose it below for new applications, new joiners or a move.${result.data?.slackChannels ? " Its three Slack channels are being made." : ""}`);
    await refresh();
    setName(nextBatchName([...names, clean]));
  }
  return <section className={styles.deadlineBlock} aria-label="Batches and their members">
    <div className={ui.tableWrap}>
      <table className={ui.table}>
        <thead><tr><th>Batch</th><th>Applicants</th><th>Interns</th><th>Receives</th><th>Welcome email</th></tr></thead>
        <tbody>
          {data.batches.map((row) => <tr key={row.name}>
            <td><strong>{row.name}</strong></td>
            <td>{num(row.applicants)}</td>
            <td>{num(row.interns)}</td>
            <td>
              {row.current && <span className={styles.batchCurrent}>New applications</span>}
              {row.joining && <span className={styles.batchJoining}>New joiners</span>}
              {!row.current && !row.joining && <span className={styles.batchNone}>Not receiving anyone</span>}
            </td>
            {/* Sent once per batch from Offers → Follow-ups. */}
            <td>{data.welcomes?.[row.name] ? `Sent ${new Date(data.welcomes[row.name]).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}` : <span className={styles.batchNone}>Not sent</span>}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
    {!data.joining && <p className={styles.helper}>People who join stay in the batch they applied in. Change this under “Where people go”.</p>}
    <div className={styles.batchRow}>
      <label className={ui.field}>New batch name<input value={name} maxLength={60} onChange={(event) => { setName(event.target.value); setError(""); }} /></label>
      <Button variant="secondary" disabled={busy || !clean || exists} onClick={create}><Plus size={16} /> {busy ? "Creating…" : `Create ${clean || "batch"}`}</Button>
    </div>
    <p className={styles.helper}>Creating a batch moves nobody and changes no routing. It only makes the batch available below.</p>
    {exists && clean && <p className={styles.helper}>There is already a batch called “{clean}”.</p>}
    {error && <p className={styles.deadlineStatus} data-tone="error" role="alert">{error}</p>}
  </section>;
}

function Routing({ data, commands, notify, refresh }) {
  const names = data.batches.map((row) => row.name);
  const [intake, setIntake] = useState(data.intake);
  const [joining, setJoining] = useState(data.joining || "");
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setIntake(data.intake); setJoining(data.joining || ""); }, [data.intake, data.joining]);
  const intakeChanged = intake !== data.intake, joiningChanged = (joining || null) !== (data.joining || null);
  async function save(kind) {
    setBusy(true); setError("");
    const result = await commands.setBatchRouting(kind === "intake" ? { intake } : { joining: joining || null });
    setBusy(false);
    if (!result?.ok) { setError(result?.error || "Couldn’t save. Try again."); return; }
    setConfirm(null);
    notify(kind === "intake" ? `New applications now go to ${intake}.` : joining ? `People who join now go to ${joining}.` : "People who join now stay in the batch they applied in.");
    await refresh();
  }
  return <section className={styles.deadlineBlock} aria-labelledby="routing-heading">
    <div className={styles.deadlineHead}><span><GitBranch size={18} /></span><div>
      <h3 id="routing-heading" className={styles.subheading}>Where people go</h3>
      <p className={styles.helper}>These apply from the moment you save them. Nobody already recorded moves.</p>
    </div></div>
    <div className={styles.batchMoveGrid}>
      <div className={styles.routingCard}>
        <label className={ui.field}>New applications go to
          <select value={intake} onChange={(event) => { setIntake(event.target.value); setConfirm(null); setError(""); }}>
            {names.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        {confirm === "intake" ? <div className={styles.batchConfirm} role="alertdialog">
          <p><strong>From now on, new applications are recorded in {intake}.</strong> Applications already received stay in their batch.</p>
          <div className={styles.deadlinePresets}><Button disabled={busy} onClick={() => save("intake")}>{busy ? "Saving…" : "Yes, save"}</Button><Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>Cancel</Button></div>
        </div> : <Button variant="secondary" disabled={!intakeChanged} onClick={() => setConfirm("intake")}>Save</Button>}
      </div>
      <div className={styles.routingCard}>
        <label className={ui.field}>People who join go to
          <select value={joining} onChange={(event) => { setJoining(event.target.value); setConfirm(null); setError(""); }}>
            <option value="">The batch they applied in</option>
            {names.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        {confirm === "joining" ? <div className={styles.batchConfirm} role="alertdialog">
          <p><strong>{joining ? `From now on, everyone who joins is placed in ${joining}` : "From now on, people who join stay in the batch they applied in"}.</strong> It applies when an offer is accepted in person or onboarding is approved. People who have already joined stay where they are. To move them, use “Move people” below.</p>
          <div className={styles.deadlinePresets}><Button disabled={busy} onClick={() => save("joining")}>{busy ? "Saving…" : "Yes, save"}</Button><Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>Cancel</Button></div>
        </div> : <Button variant="secondary" disabled={!joiningChanged} onClick={() => setConfirm("joining")}>Save</Button>}
      </div>
    </div>
    {error && <p className={styles.deadlineStatus} data-tone="error" role="alert">{error}</p>}
  </section>;
}

function MovePeople({ data, commands, notify, refresh }) {
  const names = data.batches.map((row) => row.name);
  const [sourceType, setSourceType] = useState(data.assignments.length ? "assignment" : "batch");
  const [assignmentId, setAssignmentId] = useState(data.assignments[0]?.id || "");
  const [fromBatch, setFromBatch] = useState(data.intake);
  const [programId, setProgramId] = useState("");
  const [schedule, setSchedule] = useState("");
  const [statuses, setStatuses] = useState(() => new Set());
  const [to, setTo] = useState("");
  const [preview, setPreview] = useState(null);
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const source = useMemo(() => sourceType === "assignment" ? { type: "assignment", assignmentId } : { type: "batch", batch: fromBatch }, [sourceType, assignmentId, fromBatch]);
  const ready = sourceType === "assignment" ? Boolean(assignmentId) : Boolean(fromBatch);
  const params = useMemo(() => ({ source, statuses: [...statuses], ...(to ? { to } : {}), ...(programId ? { programIds: [programId] } : {}), ...(schedule ? { schedule } : {}) }), [source, statuses, to, programId, schedule]);
  const key = JSON.stringify(params);
  useEffect(() => {
    if (!ready) { setPreview(null); return undefined; }
    let live = true;
    setChecking(true);
    const timer = setTimeout(async () => {
      const result = await commands.previewBatchMove(JSON.parse(key));
      if (!live) return;
      setChecking(false);
      if (!result?.ok) { setError(result?.error || "Couldn’t count them. Try again."); setPreview(null); return; }
      setError(""); setPreview(result.data);
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [key, ready, commands, version]);
  const order = data.statuses || [];
  const groupStatuses = preview ? Object.keys(preview.byStatus).sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99)) : [];
  const toggle = (status) => { setStatuses((old) => { const next = new Set(old); if (next.has(status)) next.delete(status); else next.add(status); return next; }); setConfirming(false); };
  const change = (setter) => (event) => { setter(event.target.value); setConfirming(false); };
  const staying = preview ? Object.fromEntries(groupStatuses.map((status) => [status, preview.byStatus[status] - (preview.chosenByStatus?.[status] || 0)]).filter(([, n]) => n > 0)) : {};
  const sourceLabel = sourceType === "assignment" ? `who received “${data.assignments.find((row) => row.id === assignmentId)?.title || "the assignment"}”` : `in ${fromBatch}`;
  async function move() {
    setBusy(true); setError("");
    const result = await commands.moveBatch({ ...params, to });
    setBusy(false);
    if (!result?.ok) { setError(result?.error || "Couldn’t move them. Try again."); return; }
    notify(`${byStatusText(result.data.byStatus)} moved to ${result.data.to}. You can undo this in Batch history.`);
    setConfirming(false); setStatuses(new Set());
    await refresh(); setVersion((value) => value + 1);
  }
  return <section className={styles.deadlineBlock} aria-labelledby="move-heading">
    <div className={styles.deadlineHead}><span><Send size={18} /></span><div>
      <h3 id="move-heading" className={styles.subheading}>Move people</h3>
      <p className={styles.helper}>Choose who, narrow it down, tick the statuses to move and pick a batch. You see exactly who moves and who stays before anything changes. Interns move with their application.</p>
    </div></div>
    {data.assignments.length > 0 && <div className={`${ui.tableWrap} ${styles.batchTableScroll}`}>
      <table className={ui.table}>
        <thead><tr><th>Public assignment</th><th>Sent to</th><th>By batch</th></tr></thead>
        <tbody>
          {data.assignments.map((row) => <tr key={row.id}>
            <td><strong>{row.title}</strong></td>
            <td>{count(row.total, "person", "people")}</td>
            <td className={styles.batchChips}>{Object.entries(row.byBatch).map(([batch, n]) => <span key={batch} className={styles.batchChip}>{batch}: {num(n)}</span>)}</td>
          </tr>)}
        </tbody>
      </table>
    </div>}
    <div className={styles.batchMoveGrid}>
      <label className={ui.field}>Who
        <select value={sourceType} onChange={change(setSourceType)}>
          {data.assignments.length > 0 && <option value="assignment">Received a public assignment</option>}
          <option value="batch">Everyone in a batch</option>
        </select>
      </label>
      {sourceType === "assignment" ? <label className={ui.field}>Assignment
        <select value={assignmentId} onChange={change(setAssignmentId)}>
          {data.assignments.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}
        </select>
      </label> : <label className={ui.field}>Batch
        <select value={fromBatch} onChange={change(setFromBatch)}>
          {names.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>}
      <label className={ui.field}>Role
        <select value={programId} onChange={change(setProgramId)}>
          <option value="">All roles</option>
          {(data.roles || []).map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </select>
      </label>
      <label className={ui.field}>Schedule
        <select value={schedule} onChange={change(setSchedule)}>
          <option value="">Full-time and part-time</option>
          <option value="full_time">Full-time</option>
          <option value="part_time">Part-time</option>
        </select>
      </label>
    </div>
    <fieldset className={styles.statusPicker} aria-describedby="status-picker-help">
      <legend>Statuses to move</legend>
      {!preview ? <p className={styles.helper}>{checking ? "Counting…" : "Choose who to start from."}</p> : !groupStatuses.length ? <p className={styles.helper}>Nobody matches these filters.</p> : <>
        <div className={styles.statusChecks}>
          {groupStatuses.map((status) => <label key={status} className={styles.statusCheck} data-checked={statuses.has(status) || undefined}>
            <input type="checkbox" checked={statuses.has(status)} onChange={() => toggle(status)} />
            <span>{status}</span><b>{num(preview.byStatus[status])}</b>
          </label>)}
        </div>
        <p id="status-picker-help" className={styles.helper}><span>
          <button type="button" className={styles.inlineLink} onClick={() => { setStatuses(new Set(groupStatuses)); setConfirming(false); }}>Select all</button>{" · "}
          <button type="button" className={styles.inlineLink} onClick={() => { setStatuses(new Set()); setConfirming(false); }}>Select none</button>
          {" · "}{count(preview.total, "person", "people")} {sourceLabel}{programId || schedule ? " with these filters" : ""}.
        </span></p>
      </>}
    </fieldset>
    <div className={styles.batchRow}>
      <label className={ui.field}>Move to
        <select value={to} onChange={change(setTo)}>
          <option value="">Choose a batch</option>
          {names.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
    </div>
    {preview && <p className={styles.deadlineStatus} data-tone={preview.count ? "ok" : undefined} role="status">
      {!statuses.size ? "Tick at least one status." : !to ? `${count(preview.count, "person", "people")} ticked. Choose a batch to move them to.` : preview.count ? <><strong>{num(preview.count)} of {num(preview.total)} will move to {to}</strong> ({byStatusText(preview.chosenByStatus)}).</> : `Nobody to move: everyone with those statuses is already in ${to}.`}
    </p>}
    {!confirming ? <div className={styles.deadlinePresets}>
      <Button variant="secondary" disabled={checking || !preview?.count || !to || !statuses.size} onClick={() => setConfirming(true)}><ArrowRight size={16} /> Review the move</Button>
    </div> : <div className={styles.batchConfirm} role="alertdialog" aria-labelledby="move-confirm">
      <p id="move-confirm"><strong>Move {count(preview.count, "person", "people")} to {to}?</strong></p>
      <ul>
        <li><strong>Moving:</strong> {byStatusText(preview.chosenByStatus)}, {sourceLabel}{programId ? `, ${(data.roles || []).find((role) => role.id === programId)?.name}` : ""}{schedule ? `, ${schedule === "full_time" ? "full-time" : "part-time"}` : ""}.{preview.interns ? ` Includes ${count(preview.interns, "intern")}.` : ""}</li>
        <li><strong>Staying where they are:</strong> {Object.keys(staying).length ? byStatusText(staying) : "nobody else in this group"}.</li>
        <li>Applications, scores, assignment hand-ins and emails don’t change. Each person’s timeline notes the move, and you can undo it from Batch history.</li>
      </ul>
      <div className={styles.deadlinePresets}>
        <Button disabled={busy} onClick={move}>{busy ? "Moving…" : `Yes, move ${num(preview.count)}`}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
      </div>
    </div>}
    {error && <p className={styles.deadlineStatus} data-tone="error" role="alert">{error}</p>}
  </section>;
}

function BatchHistory({ data, commands, notify, refresh }) {
  const [undoing, setUndoing] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function undo(moveId) {
    setBusy(true); setError("");
    const result = await commands.undoBatchMove(moveId);
    setBusy(false);
    if (!result?.ok) { setError(result?.error || "Couldn’t undo. Try again."); return; }
    setUndoing("");
    notify(`Undone: ${count(result.data.restored, "person", "people")} put back${result.data.skipped ? `, ${num(result.data.skipped)} left as they were moved again since` : ""}.`);
    await refresh();
  }
  return <section className={styles.deadlineBlock} aria-labelledby="batch-history-heading">
    <div className={styles.deadlineHead}><span><History size={18} /></span><div>
      <h3 id="batch-history-heading" className={styles.subheading}>Batch history</h3>
      <p className={styles.helper}>Every batch created, routing change, move and undo, newest first.</p>
    </div></div>
    {!data.history.length ? <p className={styles.helper}><CalendarClock size={15} /> No batch changes yet.</p> : <ul className={styles.batchHistory}>
      {data.history.map((entry) => <li key={entry.id}>
        <div className={styles.batchHistoryRow}>
          <span>{describeAudit(entry)}</span>
          {entry.undoable && undoing !== entry.detail.moveId && <Button variant="ghost" onClick={() => { setUndoing(entry.detail.moveId); setError(""); }}><Undo2 size={14} /> Undo</Button>}
        </div>
        <small>{entry.actorName} · {when(entry.at)}</small>
        {undoing === entry.detail?.moveId && <div className={styles.batchConfirm} role="alertdialog">
          <p><strong>Undo this move?</strong> Everyone it moved goes back to the batch they were in before. Anyone moved again since is left as they are.</p>
          <div className={styles.deadlinePresets}><Button disabled={busy} onClick={() => undo(entry.detail.moveId)}>{busy ? "Undoing…" : "Yes, undo"}</Button><Button variant="ghost" disabled={busy} onClick={() => setUndoing("")}>Cancel</Button></div>
        </div>}
      </li>)}
    </ul>}
    {error && <p className={styles.deadlineStatus} data-tone="error" role="alert">{error}</p>}
    <p className={styles.helper}><ShieldCheck size={15} /> These are also recorded in Staff &amp; Roles → Activity.</p>
  </section>;
}
