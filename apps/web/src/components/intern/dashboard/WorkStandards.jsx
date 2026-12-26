"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertOctagon, AlertTriangle, CalendarClock, Check, ChevronDown, ClipboardList, PauseCircle, PlayCircle, Save, ShieldAlert, ShieldCheck, Undo2 } from "lucide-react";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Panel } from "./DashboardUI";
import ui from "./pages.module.css";
import settings from "./settings.module.css";
import styles from "./warnings.module.css";

const LEVELS = { 0: "Good standing", 1: "First warning", 2: "Second warning", 3: "Final warning" };
const RULES = [
  ["notStarted", "Task not started", "A task is still To do this many working days after it was assigned."],
  ["noActivity", "No work reported", "Open tasks, but no task started, work submitted, daily update or check-in for this many working days."],
  ["overdue", "Task overdue", "An open task is past its due date (plus the days late chosen above)."],
  ["changesPending", "Requested changes not made", "Changes were requested and nothing was resubmitted for this many working days."],
  ["checkins", "Weekly check-in missed", "No check-in for last week (interns who interned the whole week)."],
  ["meetings", "Stand-up meetings missed", "Marked Absent from this many required Zoom stand-ups since the last warning."],
];
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " IST" : "");
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "");
const civil = (date) => (date ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }) : "");
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const errorText = (result, fallback) => (typeof result?.error === "string" ? result.error : result?.error?.message || fallback);
const actionLabel = (item) => (item.action === "pause" ? "Pause" : item.action === "recommend" ? "Pause recommended" : LEVELS[item.nextLevel] || "Warning");

/** The Standing column on the Interns table. */
export function StandingBadge({ intern }) {
  const standing = intern.standing || {};
  if (intern.status === "Paused") return <span className={styles.badge} data-tone="danger"><PauseCircle size={12} /> Paused</span>;
  if (!["Active"].includes(intern.status)) return <span className={styles.muted}>—</span>;
  const onLeave = standing.excusedUntil && standing.excusedUntil >= todayIst();
  const level = Number(standing.level) || 0;
  return (
    <span className={styles.badgeStack}>
      <span className={styles.badge} data-tone={level >= 3 ? "danger" : level ? "warning" : "good"}>{level ? <AlertTriangle size={12} /> : <ShieldCheck size={12} />} {level ? `${LEVELS[level]}` : "Good"}</span>
      {standing.pauseRecommendedAt && <span className={styles.badge} data-tone="danger">Decide: pause?</span>}
      {onLeave && <span className={styles.badge} data-tone="info"><CalendarClock size={12} /> Leave to {civil(standing.excusedUntil)}</span>}
    </span>
  );
}

/** The strip above the Interns table: policy state, standing counts, who the next check would warn, and interns with no work. */
export function WarningsOverview({ isAdmin, onOpen, params = {} }) {
  // `params`: the page's batch and schedule, so the strip counts the same interns as the list.
  const query = useInternQuery("warnings.overview", params);
  const [open, setOpen] = useState(false);
  const data = query.data;
  if (!data) return <QueryStatus query={query} label="warnings" compact />;
  const { policy, counts, due, noWork } = data;
  const mode = policy.mode;
  return (
    <Panel className={styles.overview} aria-busy={query.refreshing}>
      <div className={styles.overviewHead}>
        <div className={styles.modeLine}>
          <ShieldAlert size={18} />
          <strong>Work standards</strong>
          <span className={styles.mode} data-mode={mode}>{mode === "on" ? "On" : mode === "preview" ? "Preview (nothing is sent)" : "Off"}</span>
          {policy.nextRunAt && <small>Next check {dateTime(policy.nextRunAt)}</small>}
          {policy.lastRun?.day && <small>Last check {civil(policy.lastRun.day)}: {policy.lastRun.mode === "preview" ? `${policy.lastRun.due ?? 0} would have been warned` : `${policy.lastRun.warned ?? 0} warned, ${policy.lastRun.paused ?? 0} paused`}</small>}
        </div>
        {isAdmin && <Link className={styles.settingsLink} href="/intern/dashboard/settings?tab=warnings">Policy settings</Link>}
      </div>
      {mode === "off" && <p className={styles.hint}>Warnings are off, so nobody is warned or paused. The list below shows who has lapsed right now, so you can see what switching them on would do.</p>}
      <div className={styles.counts}>
        <span data-tone="good"><b>{counts.good}</b> good standing</span>
        <span data-tone="warning"><b>{counts.level1}</b> first warning</span>
        <span data-tone="warning"><b>{counts.level2}</b> second warning</span>
        <span data-tone="danger"><b>{counts.level3}</b> final warning</span>
        <span data-tone="danger"><b>{counts.paused}</b> paused</span>
        {counts.excused > 0 && <span data-tone="info"><b>{counts.excused}</b> on leave</span>}
        {counts.pauseRecommended > 0 && <span data-tone="danger"><b>{counts.pauseRecommended}</b> waiting for a pause decision</span>}
      </div>
      <button type="button" className={styles.dueToggle} aria-expanded={open} onClick={() => setOpen((value) => !value)} disabled={!due.length && !noWork.length}>
        <ChevronDown size={15} />
        {due.length ? `${due.length} ${due.length === 1 ? "intern has" : "interns have"} lapsed${mode === "on" ? " and will be warned at the next check" : ""}` : "Nobody has lapsed right now"}
        {noWork.length > 0 && ` · ${noWork.length} active ${noWork.length === 1 ? "intern has" : "interns have"} no open tasks`}
      </button>
      {open && (
        <div className={styles.dueList}>
          {due.map((item) => (
            <article key={item.applicationId} className={styles.dueItem}>
              <div>
                <strong>{item.name}</strong> <small>{item.email}</small>
                <ul>{item.reasons.map((reason, index) => <li key={index}><b>{reason.label}:</b> {reason.detail}</li>)}</ul>
              </div>
              <span className={styles.badge} data-tone={item.action === "warning" && item.nextLevel < 3 ? "warning" : "danger"}>{LEVELS[item.level] ? `${LEVELS[item.level]} → ` : ""}{actionLabel(item)}</span>
              <Button variant="secondary" onClick={() => onOpen(item)}>Open</Button>
            </article>
          ))}
          {noWork.length > 0 && (
            <div className={styles.noWork}>
              <strong><ClipboardList size={14} /> No open tasks</strong>
              <p>These interns can’t be held to the standard until someone gives them work. Assign tasks from <Link href="/intern/dashboard/projects">Projects</Link>.</p>
              <p>{noWork.map((item) => item.name).join(", ")}</p>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

/** One intern's standing: what the next check would do, actions, the full history and their daily updates. */
export function InternStanding({ applicationId, commands, notify, onChanged }) {
  const query = useInternQuery("warnings.history", { applicationId });
  const [form, setForm] = useState(null); // "warn" | "pause" | "resume" | "leave" | { withdraw: id }
  const [note, setNote] = useState("");
  const [until, setUntil] = useState("");
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const data = query.data;
  useEffect(() => { setNote(""); setError(""); setUntil(data?.standing?.excusedUntil || ""); setClear(false); }, [form, data?.standing?.excusedUntil]);
  if (!data) return <QueryStatus query={query} label="standing" />;
  const { standing, evaluation, rows, worklogs, canManage, policy } = data;
  const paused = standing.status === "Paused", active = standing.status === "Active";
  async function run(method, params, done) {
    setBusy(true);
    setError("");
    const result = await commands.warningCommand(method, params);
    setBusy(false);
    if (!result.ok) { setError(errorText(result, "That didn't work. Try again.")); return; }
    notify?.(done);
    setForm(null);
    await query.refresh();
    onChanged?.();
  }
  function submit(event) {
    event.preventDefault();
    if (form === "warn") void run("warnings.issue", { applicationId, note }, `${data.name} was warned and emailed.`);
    else if (form === "pause") void run("warnings.pause", { applicationId, reason: note }, `${data.name}'s internship is paused.`);
    else if (form === "resume") void run("warnings.resume", { applicationId, note, clear }, `${data.name}'s internship has resumed.`);
    else if (form === "leave") void run("warnings.excuse", { applicationId, until, reason: note }, until ? `Leave recorded until ${civil(until)}.` : "Leave ended.");
    else if (form?.withdraw) void run("warnings.withdraw", { id: form.withdraw, reason: note }, "Warning withdrawn.");
  }
  const evaluationText = !evaluation ? (paused ? "Paused: the daily check skips this intern until they're resumed." : "The daily check only looks at active internships.")
    : evaluation.state === "due" ? `Lapsed now. ${policy.mode === "on" ? "The next check will issue" : "If warnings were on, the next check would issue"}: ${actionLabel(evaluation)}.`
      : evaluation.state === "cooldown" ? `Recovering from their last warning. Lapses count again from ${civil(evaluation.checkableOn)}.`
        : evaluation.state === "excused" ? `On leave. Lapses count again from ${civil(evaluation.checkableOn)}.`
          : evaluation.state === "not-started" ? "Their internship hasn't started yet."
            : "Nothing to warn about right now.";
  return (
    <div className={styles.standing}>
      <div className={styles.summary} data-tone={paused || standing.level >= 3 ? "danger" : standing.level ? "warning" : "good"}>
        {paused ? <PauseCircle size={22} /> : standing.level >= 3 ? <AlertOctagon size={22} /> : standing.level ? <AlertTriangle size={22} /> : <ShieldCheck size={22} />}
        <div>
          <strong>{paused ? "Internship paused" : LEVELS[standing.level] || "Good standing"}{!paused && standing.level ? ` (${standing.level} of 3)` : ""}</strong>
          <p>{paused ? `Since ${dateTime(standing.pausedAt)}${standing.pausedReason ? ` · ${standing.pausedReason}` : ""}` : evaluationText}</p>
          {standing.excusedUntil && <p><CalendarClock size={13} /> On leave until {civil(standing.excusedUntil)}{standing.excusedReason ? ` (${standing.excusedReason})` : ""}</p>}
          {standing.pauseRecommendedAt && !paused && <p><b>Pause recommended</b> on {dateTime(standing.pauseRecommendedAt)}: they lapsed after their final warning.</p>}
        </div>
      </div>
      {evaluation?.state === "due" && <ul className={styles.reasonList}>{evaluation.reasons.map((reason, index) => <li key={index}><b>{reason.label}:</b> {reason.detail}</li>)}</ul>}
      {canManage && (
        <div className={styles.actionsRow}>
          {active && evaluation?.state === "due" && policy.mode === "on" && <Button onClick={() => { if (window.confirm(`Issue this now? ${data.name} is emailed at once, without waiting for the 10:00 IST check.`)) void run("warnings.check", { applicationId, apply: true }, "Done. They were emailed."); }} disabled={busy}><AlertTriangle size={15} /> Issue now</Button>}
          {active && standing.level < 3 && <Button variant="secondary" onClick={() => setForm("warn")}><AlertTriangle size={15} /> Warn</Button>}
          {active && <Button variant="secondary" className={styles.dangerButton} onClick={() => setForm("pause")}><PauseCircle size={15} /> Pause internship</Button>}
          {paused && <Button onClick={() => setForm("resume")}><PlayCircle size={15} /> Resume internship</Button>}
          {(active || paused) && <Button variant="ghost" onClick={() => setForm("leave")}><CalendarClock size={15} /> {standing.excusedUntil ? "Change leave" : "Record leave"}</Button>}
        </div>
      )}
      {form && (
        <form className={styles.actionForm} onSubmit={submit}>
          <strong>{form === "warn" ? `Issue a ${LEVELS[standing.level + 1]?.toLowerCase() || "warning"}` : form === "pause" ? "Pause the internship" : form === "resume" ? "Resume the internship" : form === "leave" ? "Leave" : "Withdraw this warning"}</strong>
          <p>{form === "warn" ? "They are emailed at once and see it across the top of their portal. It counts towards the three warnings." : form === "pause" ? "They can't start tasks, submit work or post updates, and their repository access is suspended until you resume. They are emailed and told to contact support." : form === "resume" ? "They can work again and repository access comes back within a few minutes. They are emailed." : form === "leave" ? "Nothing counts against them up to and including this date (for example sick leave or exams). Leave the date empty to end leave." : "The warning no longer counts towards the three. They are told in their portal."}</p>
          {form === "leave" && <label className={ui.field}>On leave until (IST)<input type="date" value={until} min={todayIst()} onChange={(event) => setUntil(event.target.value)} /></label>}
          <label className={ui.field}>{form === "warn" ? "What happened (the intern reads this)" : form === "pause" ? "Reason (the intern reads this)" : form === "resume" ? "Note" : form === "leave" ? "Reason" : "Why it's withdrawn"}
            <textarea rows={3} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} required={form !== "leave" || Boolean(until)} />
          </label>
          {form === "resume" && <label className={styles.check}><input type="checkbox" checked={clear} onChange={(event) => setClear(event.target.checked)} /> Clear their earlier warnings (otherwise the next lapse pauses them again)</label>}
          {error && <p className={settings.error} role="alert">{error}</p>}
          <div className={ui.formActions}>
            <Button variant="ghost" onClick={() => setForm(null)} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy} className={form === "pause" ? styles.dangerSolid : ""}>{busy ? "Saving…" : form === "warn" ? "Send warning" : form === "pause" ? "Pause internship" : form === "resume" ? "Resume" : form === "leave" ? (until ? "Save leave" : "End leave") : "Withdraw"}</Button>
          </div>
        </form>
      )}
      <section className={styles.section}>
        <h3>History</h3>
        {rows.length ? (
          <ol className={styles.timeline}>
            {rows.map((row) => (
              <li key={row.id} data-kind={row.kind} data-status={row.status}>
                <div className={styles.timelineHead}>
                  <strong>{row.label}</strong>
                  <small>{dateTime(row.issuedAt)} · {row.issuedBy}</small>
                  {row.status === "withdrawn" && <span className={styles.badge} data-tone="info">Withdrawn</span>}
                  {row.status === "cleared" && <span className={styles.badge} data-tone="info">Cleared</span>}
                  {canManage && row.kind === "warning" && row.status === "active" && <button type="button" className={styles.linkButton} onClick={() => setForm({ withdraw: row.id })}><Undo2 size={13} /> Withdraw</button>}
                </div>
                {row.reasons.length > 0 && <ul>{row.reasons.map((reason, index) => <li key={index}><b>{reason.label}:</b> {reason.detail}</li>)}</ul>}
                {row.note && !row.reasons.some((reason) => reason.detail === row.note) && <p>{row.kind === "excuse" ? `${row.until ? `Until ${civil(row.until)}` : "Ended"} · ${row.note}` : row.note}</p>}
                {row.status === "withdrawn" && <p className={styles.muted}>Withdrawn by {row.withdrawnBy || "staff"} on {day(row.withdrawnAt)}: {row.withdrawReason}</p>}
                {["warning", "pause"].includes(row.kind) && <p className={`${styles.muted} ${styles.ackLine}`}>{row.acknowledgedAt ? <><Check size={12} /> Acknowledged {dateTime(row.acknowledgedAt)}</> : "Not acknowledged yet"}</p>}
                {row.response && <blockquote>Intern’s reply: {row.response}</blockquote>}
              </li>
            ))}
          </ol>
        ) : <p className={styles.muted}>No warnings, pauses or leave recorded.</p>}
      </section>
      <section className={styles.section}>
        <h3>Daily updates</h3>
        {worklogs.length ? (
          <ol className={styles.logs}>
            {worklogs.map((log) => <li key={log.id}><b>{civil(log.day)}</b><span>{log.summary}{log.taskTitle ? ` · ${log.taskTitle}` : ""}{log.hours ? ` · ${log.hours} h` : ""}{log.link && <> · <a href={log.link} target="_blank" rel="noreferrer">link</a></>}</span></li>)}
          </ol>
        ) : <p className={styles.muted}>No daily updates yet.</p>}
      </section>
    </div>
  );
}

/** Settings → Warnings: the policy (admins edit; changes are audited). */
export function WarningPolicySettings({ commands, notify }) {
  const query = useInternQuery("warnings.policy.get", {});
  const current = query.data;
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (current) setDraft({ mode: current.mode, inactiveDays: current.inactiveDays, weekends: current.weekends, overdueGraceDays: current.overdueGraceDays, missedMeetings: current.missedMeetings, autoPause: current.autoPause, headsUp: current.headsUp, rules: { ...current.rules }, supportEmail: current.supportEmail }); }, [current]);
  const canEdit = Boolean(current?.canEdit);
  const changed = draft && current && JSON.stringify(draft) !== JSON.stringify({ mode: current.mode, inactiveDays: current.inactiveDays, weekends: current.weekends, overdueGraceDays: current.overdueGraceDays, missedMeetings: current.missedMeetings, autoPause: current.autoPause, headsUp: current.headsUp, rules: current.rules, supportEmail: current.supportEmail });
  const set = (patch) => { setDraft((value) => ({ ...value, ...patch })); setError(""); };
  async function save(event) {
    event.preventDefault();
    if (draft.mode === "on" && current.mode !== "on" && !window.confirm(`Switch warnings on? From the next working day at 10:00 IST, interns whose work stalls for ${draft.inactiveDays} working days are emailed a formal warning, and after a final warning their internship is ${draft.autoPause ? "paused automatically" : "flagged for you to pause"}. Lapses before now don't count.`)) return;
    setBusy(true);
    setError("");
    const result = await commands.warningCommand("warnings.policy.save", draft);
    setBusy(false);
    if (!result.ok) { setError(errorText(result, "Couldn't save the policy.")); return; }
    await query.refresh();
    notify?.(`Warnings are ${result.data.mode === "on" ? "on" : result.data.mode === "preview" ? "in preview" : "off"}.`);
  }
  const switchRow = (label, description, checked, onChange) => (
    <div key={label} className={settings.switchRow}><div><strong>{label}</strong>{description && <p>{description}</p>}</div><button type="button" role="switch" aria-label={label} aria-checked={Boolean(checked)} disabled={!canEdit} className={settings.switch} onClick={() => onChange(!checked)}><span /></button></div>
  );
  return (
    <form onSubmit={save} className={settings.settingsForm}>
      <Panel className={settings.settingsPanel}>
        <div className={settings.sectionHeading}>
          <span><ShieldAlert size={19} /></span>
          <div>
            <h2>Warnings &amp; pauses</h2>
            <p>A daily check at 10:00 IST (working days) finds interns whose work has stalled. Each lapse brings a first warning, a second warning, then a final warning, by email and across the top of their portal. After the final warning, the next lapse pauses the internship. Interns see these rules in their portal.</p>
          </div>
        </div>
        <QueryStatus query={query} label="warning policy" compact />
        {draft && <>
          <fieldset className={styles.modes} disabled={!canEdit}>
            <legend>Warnings are</legend>
            {[["off", "Off", "Nothing is checked or sent."], ["preview", "Preview", "The Interns page shows who would be warned. Nothing is sent."], ["on", "On", "Warnings are emailed and pauses happen."]].map(([value, label, help]) => (
              <label key={value} data-selected={draft.mode === value}><input type="radio" name="warning-mode" value={value} checked={draft.mode === value} onChange={() => set({ mode: value })} /><strong>{label}</strong><small>{help}</small></label>
            ))}
          </fieldset>
          <div className={`${ui.formGrid} ${styles.policyGrid}`}>
            <label className={ui.field}>Working days without work before a lapse
              <select value={draft.inactiveDays} disabled={!canEdit} onChange={(event) => set({ inactiveDays: Number(event.target.value) })}>{[1, 2, 3, 4, 5, 7, 10].map((n) => <option key={n} value={n}>{n} {n === 1 ? "day" : "days"}{n === 2 ? " (recommended)" : ""}</option>)}</select>
              <small>Also how long an intern has to recover after each warning.</small>
            </label>
            <label className={ui.field}>Days late before a task counts as overdue
              <select value={draft.overdueGraceDays} disabled={!canEdit} onChange={(event) => set({ overdueGraceDays: Number(event.target.value) })}>{[0, 1, 2, 3, 5, 7].map((n) => <option key={n} value={n}>{n === 0 ? "The day after it's due" : `${n} ${n === 1 ? "day" : "days"} after`}</option>)}</select>
            </label>
            <label className={ui.field}>Missed stand-ups that count
              <select value={draft.missedMeetings} disabled={!canEdit} onChange={(event) => set({ missedMeetings: Number(event.target.value) })}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? "meeting" : "meetings"}</option>)}</select>
            </label>
            <label className={ui.field}>Support email interns write to
              <input type="email" value={draft.supportEmail} disabled={!canEdit} onChange={(event) => set({ supportEmail: event.target.value })} />
            </label>
          </div>
          <div className={settings.switches}>
            {switchRow("Count weekends", "Off: only Monday to Friday count as working days.", draft.weekends, (value) => set({ weekends: value }))}
            {switchRow("Pause automatically after the final warning", "Off: the next lapse asks staff to decide, and nothing is sent until someone pauses the internship.", draft.autoPause, (value) => set({ autoPause: value }))}
            {switchRow("Email interns the working day before", "At 4 PM, interns whom the next check would warn or pause get one email and a portal notification saying what to do today.", draft.headsUp, (value) => set({ headsUp: value }))}
          </div>
          <h3 className={styles.rulesHeading}>What counts as a lapse</h3>
          <div className={settings.switches}>
            {RULES.map(([id, label, help]) => switchRow(label, help, draft.rules[id], (value) => set({ rules: { ...draft.rules, [id]: value } })))}
          </div>
          <p className={settings.helper}><ShieldCheck size={15} /> Switching on starts a fresh count: lapses before that moment never lead to a warning. Interns on approved leave are skipped (record leave from an intern’s Warnings &amp; standing). Every change is recorded in Staff &amp; Roles → Activity.</p>
          {error && <p className={settings.error} role="alert">{error}</p>}
          {canEdit ? (
            <div className={settings.saveRow}>
              <span>{changed ? "Changes apply after saving." : <><Check size={15} /> Saved</>}</span>
              <Button type="submit" disabled={busy || !changed}><Save size={15} />{busy ? "Saving…" : "Save"}</Button>
            </div>
          ) : <p className={settings.helper}>Only an admin can change the warning policy.</p>}
        </>}
      </Panel>
    </form>
  );
}
