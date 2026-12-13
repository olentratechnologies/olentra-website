"use client";

import { useState } from "react";
import { ArrowRight, CalendarClock, History, Layers, Plus, Send, ShieldCheck } from "lucide-react";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Panel } from "./DashboardUI";
import { describeAudit } from "@/lib/intern/audit-labels.mjs";
import ui from "./pages.module.css";
import styles from "./settings.module.css";

const count = (n, one, many = `${one}s`) => `${Number(n || 0).toLocaleString("en-IN")} ${n === 1 ? one : many}`;
const when = (iso) => {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
};
/** "Batch 1" → "Batch 2"; anything else gets " 2" added. */
export function nextBatchName(current) {
  const match = /^(.*?)(\d+)\s*$/.exec(current || "");
  return match ? `${match[1]}${Number(match[2]) + 1}` : current ? `${current} 2` : "Batch 2";
}

/**
 * Settings → Batches (admins). One place to see and change which intake new applications
 * are recorded in, what each batch holds, and to move a public assignment's applicants
 * between batches. Every change is listed at the bottom and in Staff → Activity.
 */
export default function BatchesSettings({ commands, notify, openTab }) {
  const query = useInternQuery("program.batchOverview", {});
  const data = query.data;
  return (
    <div className={styles.settingsForm}>
      <Panel className={styles.settingsPanel}>
        <div className={styles.sectionHeading}>
          <span><Layers size={19} /></span>
          <div>
            <h2>Batches</h2>
            <p>Each application is recorded in the batch that is current when it is submitted. Nobody changes batch unless an admin moves them here, and every change is listed below.</p>
          </div>
        </div>
        <QueryStatus query={query} label="batches" compact />
        {data && <>
          <p className={styles.deadlineStatus} data-tone="ok" role="status">New applications go to <strong>{data.current}</strong>.</p>
          <div className={ui.tableWrap}>
            <table className={ui.table}>
              <thead><tr><th>Batch</th><th>Applicants</th><th>Interns</th><th>Status</th></tr></thead>
              <tbody>
                {data.batches.map((row) => <tr key={row.name}>
                  <td><strong>{row.name}</strong></td>
                  <td>{row.applicants.toLocaleString("en-IN")}</td>
                  <td>{row.interns.toLocaleString("en-IN")}</td>
                  <td>{row.current ? <span className={styles.batchCurrent}>Taking applications</span> : <span className={styles.batchPast}>Earlier batch</span>}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
          <div className={styles.divider} />
          <StartBatch data={data} commands={commands} notify={notify} refresh={query.refresh} openTab={openTab} />
          <div className={styles.divider} />
          <MoveAssignment data={data} commands={commands} notify={notify} refresh={query.refresh} />
          <div className={styles.divider} />
          <BatchHistory history={data.history} />
        </>}
      </Panel>
    </div>
  );
}

function StartBatch({ data, commands, notify, refresh, openTab }) {
  const [name, setName] = useState(() => nextBatchName(data.current));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [started, setStarted] = useState("");
  const current = data.batches.find((row) => row.current) || { applicants: 0, interns: 0 };
  const clean = name.trim().replace(/\s+/g, " ");
  async function start() {
    setBusy(true); setError("");
    const result = await commands.startBatch(clean);
    setBusy(false);
    if (!result?.ok) { setError(result?.error || "Couldn’t start the batch. Try again."); return; }
    setConfirming(false); setStarted(clean);
    notify(`${clean} started. New applications now go to ${clean}.`);
    await refresh();
    setName(nextBatchName(clean));
  }
  return <section className={styles.deadlineBlock} aria-labelledby="start-batch-heading">
    <div className={styles.deadlineHead}><span><Plus size={18} /></span><div>
      <h3 id="start-batch-heading" className={styles.subheading}>Start the next batch</h3>
      <p className={styles.helper}>Do this when the next intake begins. {data.current} keeps everyone already in it.</p>
    </div></div>
    {!confirming ? <div className={styles.batchRow}>
      <label className={ui.field}>Batch name<input value={name} maxLength={60} onChange={(event) => { setName(event.target.value); setError(""); setStarted(""); }} /></label>
      <Button disabled={!clean || clean.toLowerCase() === data.current.toLowerCase()} onClick={() => setConfirming(true)}><Plus size={16} /> Start {clean || "batch"}</Button>
    </div> : <div className={styles.batchConfirm} role="alertdialog" aria-labelledby="start-batch-confirm">
      <p id="start-batch-confirm"><strong>Start {clean}?</strong></p>
      <ul>
        <li>From now on, new applications are recorded in <strong>{clean}</strong>.</li>
        <li><strong>{data.current}</strong> keeps its {count(current.applicants, "applicant")} and {count(current.interns, "intern")}. You can still view it from the batch picker at the top.</li>
        <li>The careers page goes back to “not yet shared” for results, ready for the new intake.</li>
      </ul>
      <div className={styles.deadlinePresets}>
        <Button disabled={busy} onClick={start}>{busy ? "Starting…" : `Yes, start ${clean}`}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => { setConfirming(false); setError(""); }}>Cancel</Button>
      </div>
    </div>}
    {error && <p className={styles.deadlineStatus} data-tone="error" role="alert">{error}</p>}
    {started && <div className={styles.deadlineStatus} data-tone="ok" role="status">
      <strong>{started} has started.</strong> Next, to open applications:
      <ol className={styles.batchSteps}>
        <li>Set the application deadline in <button type="button" className={styles.inlineLink} onClick={() => openTab("general")}>General</button>.</li>
        <li>Open the roles for this intake in <button type="button" className={styles.inlineLink} onClick={() => openTab("windows")}>Application windows</button>.</li>
        <li>Pick <strong>{started}</strong> in the batch picker at the top to review its applications.</li>
      </ol>
    </div>}
  </section>;
}

function MoveAssignment({ data, commands, notify, refresh }) {
  const [assignmentId, setAssignmentId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const names = data.batches.map((row) => row.name);
  const assignment = data.assignments.find((row) => row.id === assignmentId);
  const fromOptions = assignment ? Object.keys(assignment.byBatch) : [];
  const reset = () => { setPreview(null); setError(""); };
  async function check() {
    setBusy(true); setError("");
    const result = await commands.previewBatchMove({ assignmentId, to, ...(from ? { from } : {}) });
    setBusy(false);
    if (!result?.ok) { setError(result?.error || "Couldn’t count them. Try again."); return; }
    if (!result.data.count) { setError(`Nobody to move: everyone undecided is in ${to} already.`); return; }
    setPreview(result.data);
  }
  async function move() {
    setBusy(true); setError("");
    const result = await commands.moveBatch({ assignmentId, to, ...(from ? { from } : {}) });
    setBusy(false);
    if (!result?.ok) { setError(result?.error || "Couldn’t move them. Try again."); return; }
    notify(`${count(result.data.moved, "applicant")} moved to ${result.data.to}.`);
    setPreview(null);
    await refresh();
  }
  return <section className={styles.deadlineBlock} aria-labelledby="move-batch-heading">
    <div className={styles.deadlineHead}><span><Send size={18} /></span><div>
      <h3 id="move-batch-heading" className={styles.subheading}>Public assignments by batch</h3>
      <p className={styles.helper}>Who received each public assignment, per batch. To put an assignment’s applicants in another batch, move them here. Only undecided applicants move (Applied, Under Review, Shortlisted). Anyone already selected, joined, rejected or declined stays in their batch.</p>
    </div></div>
    {!data.assignments.length ? <p className={styles.helper}>No public assignment has been sent yet.</p> : <>
      <div className={ui.tableWrap}>
        <table className={ui.table}>
          <thead><tr><th>Assignment</th><th>Sent to</th><th>By batch</th></tr></thead>
          <tbody>
            {data.assignments.map((row) => <tr key={row.id}>
              <td><strong>{row.title}</strong></td>
              <td>{count(row.total, "applicant")}</td>
              <td>{Object.entries(row.byBatch).map(([batch, n]) => <span key={batch} className={styles.batchChip}>{batch}: {n.toLocaleString("en-IN")}</span>)}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className={styles.batchMoveGrid}>
        <label className={ui.field}>Applicants who received
          <select value={assignmentId} onChange={(event) => { setAssignmentId(event.target.value); setFrom(""); reset(); }}>
            <option value="">Choose an assignment</option>
            {data.assignments.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}
          </select>
        </label>
        <label className={ui.field}>Now in
          <select value={from} disabled={!assignment} onChange={(event) => { setFrom(event.target.value); reset(); }}>
            <option value="">Any batch</option>
            {fromOptions.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className={ui.field}>Move to
          <select value={to} disabled={!assignment} onChange={(event) => { setTo(event.target.value); reset(); }}>
            <option value="">Choose a batch</option>
            {names.map((name) => <option key={name} value={name}>{name}{name === data.current ? " (current)" : ""}</option>)}
          </select>
        </label>
      </div>
      {!preview ? <div className={styles.deadlinePresets}>
        <Button variant="secondary" disabled={busy || !assignment || !to || from === to} onClick={check}><ArrowRight size={16} /> {busy ? "Checking…" : "Review the move"}</Button>
      </div> : <div className={styles.batchConfirm} role="alertdialog" aria-labelledby="move-batch-confirm">
        <p id="move-batch-confirm"><strong>Move {count(preview.count, "undecided applicant")} to {to}?</strong></p>
        <ul>
          <li>Undecided applicants who received “{assignment?.title}”{from ? ` and are in ${from}` : ""} move to <strong>{to}</strong>.</li>
          {Object.keys(preview.staying || {}).length > 0 && <li>Staying where they are: {Object.entries(preview.staying).map(([status, n]) => `${n} ${status}`).join(", ")}.</li>}
          <li>Their applications, scores, assignment hand-ins and emails don’t change. Each one’s timeline notes the move.</li>
          <li>You can move them back the same way.</li>
        </ul>
        <div className={styles.deadlinePresets}>
          <Button disabled={busy} onClick={move}>{busy ? "Moving…" : `Yes, move ${count(preview.count, "applicant")}`}</Button>
          <Button variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>
        </div>
      </div>}
      {error && <p className={styles.deadlineStatus} data-tone="error" role="alert">{error}</p>}
    </>}
  </section>;
}

function BatchHistory({ history }) {
  return <section className={styles.deadlineBlock} aria-labelledby="batch-history-heading">
    <div className={styles.deadlineHead}><span><History size={18} /></span><div>
      <h3 id="batch-history-heading" className={styles.subheading}>Batch history</h3>
      <p className={styles.helper}>Every batch started and every move, newest first.</p>
    </div></div>
    {!history.length ? <p className={styles.helper}><CalendarClock size={15} /> No batch changes yet.</p> : <ul className={styles.batchHistory}>
      {history.map((entry) => <li key={entry.id}>
        <span>{describeAudit(entry)}</span>
        <small>{entry.actorName} · {when(entry.at)}</small>
      </li>)}
    </ul>}
    <p className={styles.helper}><ShieldCheck size={15} /> These are also recorded in Staff &amp; Roles → Activity.</p>
  </section>;
}
