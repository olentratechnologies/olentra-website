"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertOctagon, AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, ClipboardList, Mail, PauseCircle, ShieldCheck } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "@/components/intern/useInternQuery";
import { Button, Panel } from "./PortalUI";
import portal from "./portal.module.css";
import styles from "./work-standards.module.css";

const OPEN = ["Todo", "In progress", "Changes requested"];
const when = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "");
const civil = (date) => (date ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }) : "");
const days = (n, weekends) => `${n} working ${n === 1 ? "day" : "days"}${weekends ? " (weekends count)" : ""}`;

/** The intern's standing (warnings, pause) and the work-standards policy, refreshed when either changes. */
export function useWorkStandards() {
  const { account, my } = useInternship();
  const enabled = account?.role === "intern" && Boolean(my.intern);
  const query = useInternQuery("warnings.mine", {}, { enabled });
  const data = query.data;
  const warnings = data?.warnings || [];
  const active = warnings.filter((item) => item.kind === "warning" && item.status === "active");
  const pending = warnings.filter((item) => ["warning", "pause"].includes(item.kind) && item.status === "active" && !item.acknowledgedAt);
  return { query, policy: data?.policy || null, standing: data?.standing || null, warnings, active, pending, paused: (data?.standing?.status || my.intern?.status) === "Paused" };
}

/** What counts as a lapse, in the intern's words. */
export function PolicyRules({ policy }) {
  if (!policy) return null;
  const rules = policy.rules || {};
  const n = days(policy.inactiveDays, policy.weekends);
  return (
    <ul className={styles.rules}>
      {rules.notStarted && <li>Start each new task within {n} of it being assigned.</li>}
      {rules.noActivity && <li>Move your work forward at least every {n}: start a task, submit work, or post a daily update.</li>}
      {rules.overdue && <li>Submit tasks by their due date{policy.overdueGraceDays ? ` (at most ${policy.overdueGraceDays} ${policy.overdueGraceDays === 1 ? "day" : "days"} late)` : ""}.</li>}
      {rules.changesPending && <li>When changes are requested, resubmit within {n}.</li>}
      {rules.checkins && <li>Send your weekly check-in every week.</li>}
      {rules.meetings && <li>Attend the daily stand-up (missing {policy.missedMeetings} required {policy.missedMeetings === 1 ? "meeting" : "meetings"} counts).</li>}
    </ul>
  );
}

/**
 * Across the top of every portal page: a suspended internship, or a warning the intern hasn't
 * acknowledged yet (with an optional reply to the team). Acknowledged warnings stay on the dashboard.
 * The Performance page opens with the suspension itself, so the banner leaves that out there.
 */
export function StandingBanner({ standards, onPerformance = false }) {
  const { commands, notify } = useInternship();
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { policy, standing, pending, paused, query } = standards;
  const support = policy?.supportEmail || "intern.support@olentratechnologies.com";
  if (paused && onPerformance) return null;
  if (paused) {
    const pause = standards.warnings.find((item) => item.kind === "pause" && item.status === "active");
    return (
      <div className={styles.banner} data-tone="danger" role="alert">
        <PauseCircle size={22} aria-hidden="true" />
        <div>
          <strong>Your internship is suspended</strong>
          <p>{standing?.pausedReason ? `Reason: ${standing.pausedReason}. ` : ""}While it’s suspended you can’t start tasks, submit work or post updates, and your repository access is off. Please contact support to discuss coming back.</p>
          {pause && !pause.acknowledgedAt && <div className={styles.ackRow}><AckForm item={pause} /></div>}
        </div>
        <a className={styles.bannerAction} href={`mailto:${support}?subject=${encodeURIComponent("My suspended internship")}`}><Mail size={15} /> Contact support</a>
      </div>
    );
  }
  const item = pending.find((entry) => entry.kind === "warning");
  if (!item) return null;
  const final = item.level >= 3;
  async function acknowledge(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result = await commands.acknowledgeWarning(item.id, response.trim());
    setBusy(false);
    if (!result.ok) { setError(typeof result.error === "string" ? result.error : "Couldn't save that. Try again."); return; }
    notify?.(response.trim() ? "Thanks. Your reply was sent to the internship team." : "Thanks for acknowledging the warning.");
    setResponse("");
    void query.refresh();
  }
  return (
    <div className={styles.banner} data-tone={final ? "danger" : "warning"} role="alert">
      {final ? <AlertOctagon size={22} aria-hidden="true" /> : <AlertTriangle size={22} aria-hidden="true" />}
      <div>
        <strong>{item.label} ({item.level} of 3) · {when(item.issuedAt)}</strong>
        <ul className={styles.reasons}>
          {item.reasons.map((reason, index) => <li key={index}><b>{reason.label}:</b> {reason.detail}</li>)}
        </ul>
        <p>{final ? "This is your final warning. One more lapse and your internship will be suspended." : `Get back on track today. ${item.level === 1 ? "A second lapse leads to a second warning." : "A further lapse leads to a final warning."}`} Need help? Write to <a href={`mailto:${support}`}>{support}</a>.</p>
        {!onPerformance && <p><Link className={styles.datesLink} href="/intern/portal/performance">See what comes next, and when <ArrowRight size={14} aria-hidden="true" /></Link></p>}
        <form className={styles.ack} onSubmit={acknowledge}>
          <label>
            <span>Anything the team should know? (optional)</span>
            <textarea rows={2} maxLength={1000} value={response} onChange={(event) => setResponse(event.target.value)} placeholder="For example: I was unwell on Monday and have started the task today." />
          </label>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <Button type="submit" busy={busy} disabled={busy}>I understand</Button>
        </form>
      </div>
    </div>
  );
}

function AckForm({ item }) {
  const { commands } = useInternship();
  const [busy, setBusy] = useState(false);
  return <Button variant="ghost" busy={busy} disabled={busy} onClick={async () => { setBusy(true); await commands.acknowledgeWarning(item.id); setBusy(false); }}>I’ve read this</Button>;
}

/** Today's work update (one per day, editable until midnight IST) and the intern's standing. */
export function DailyUpdate({ standards }) {
  const { commands, notify, my } = useInternship();
  const query = useInternQuery("worklog.mine", {});
  const data = query.data;
  const tasks = (my.tasks || []).filter((task) => OPEN.includes(task.status));
  const [form, setForm] = useState({ summary: "", taskId: "", link: "", hours: "" });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = data?.current;
  useEffect(() => {
    if (current) setForm({ summary: current.summary, taskId: current.taskId || "", link: current.link || "", hours: current.hours ?? "" });
  }, [current?.updatedAt]);
  if (!data) return null;
  const { policy, standing, active } = standards;
  const showForm = !current || editing;
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result = await commands.submitWorklog({ summary: form.summary.trim(), ...(form.taskId ? { taskId: form.taskId } : {}), ...(form.link.trim() ? { link: form.link.trim() } : {}), ...(form.hours !== "" ? { hours: Number(form.hours) } : {}) });
    setBusy(false);
    if (!result.ok) { setError(typeof result.error === "string" ? result.error : "Couldn't save your update."); return; }
    notify?.(current ? "Today's update saved." : "Update posted. Nice work!");
    setEditing(false);
    void query.refresh();
  }
  const level = standing?.level || 0;
  return (
    <Panel className={portal.sectionGap}>
      <div className={portal.panelHeader}>
        <h2><ClipboardList size={18} aria-hidden="true" /> Today’s work update</h2>
        {policy && <span className={styles.standing} data-level={level}>{level ? <><AlertTriangle size={13} aria-hidden="true" /> {active[0]?.label || "Warning"} ({level} of 3)</> : <><CheckCircle2 size={13} aria-hidden="true" /> Good standing</>}</span>}
      </div>
      {standing?.excusedUntil && <p className={styles.leave}><CalendarClock size={14} aria-hidden="true" /> You’re on approved leave until {civil(standing.excusedUntil)}. Nothing counts against you until then.</p>}
      {showForm ? (
        <form className={portal.form} onSubmit={submit}>
          <label className={portal.field}>What did you work on today?
            <textarea required rows={3} minLength={15} maxLength={2000} value={form.summary} onChange={(event) => setForm({ ...form, summary: event.target.value })} placeholder="What you did, what’s next, and anything blocking you." />
          </label>
          <div className={styles.row}>
            {tasks.length > 0 && <label className={portal.field}>Task (optional)
              <select value={form.taskId} onChange={(event) => setForm({ ...form, taskId: event.target.value })}>
                <option value="">Not about one task</option>
                {tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
              </select>
            </label>}
            <label className={portal.field}>Link to your work (optional)
              <input type="url" inputMode="url" maxLength={2000} value={form.link} onChange={(event) => setForm({ ...form, link: event.target.value })} placeholder="https://" />
            </label>
            <label className={`${portal.field} ${styles.hours}`}>Hours (optional)
              <input type="number" min="0.5" max="16" step="0.5" value={form.hours} onChange={(event) => setForm({ ...form, hours: event.target.value })} />
            </label>
          </div>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={portal.formActions}>
            {current && <Button variant="ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>}
            <Button type="submit" busy={busy} disabled={busy || form.summary.trim().length < 15}>{current ? "Save update" : "Post update"}</Button>
          </div>
        </form>
      ) : (
        <div className={portal.checkinSummary}>
          <p><strong>Today:</strong> {current.summary}</p>
          {(current.taskTitle || current.link) && <p className={styles.meta}>{current.taskTitle && <span>Task: {current.taskTitle}</span>}{current.link && <a href={current.link} target="_blank" rel="noreferrer">Open link</a>}{current.hours ? <span>{current.hours} h</span> : null}</p>}
          <Button variant="ghost" onClick={() => setEditing(true)}>Edit today’s update</Button>
        </div>
      )}
      {data.recent.filter((item) => item.day !== data.today).length > 0 && (
        <details className={styles.history}>
          <summary>Earlier updates</summary>
          <ol>{data.recent.filter((item) => item.day !== data.today).slice(0, 7).map((item) => <li key={item.id}><b>{civil(item.day)}</b> {item.summary}</li>)}</ol>
        </details>
      )}
      {policy && (
        <details className={styles.policy}>
          <summary><ShieldCheck size={14} aria-hidden="true" /> How work standards work</summary>
          <PolicyRules policy={policy} />
          <p>If your work stalls, you get a first warning, then a second, then a final warning by email and here in your portal. {policy.autoPause ? "After the final warning, the next lapse suspends your internship." : "After the final warning, the internship team decides whether to suspend your internship."} On leave or unwell? Tell your mentor or write to <a href={`mailto:${policy.supportEmail}`}>{policy.supportEmail}</a> before it counts.</p>
        </details>
      )}
    </Panel>
  );
}
