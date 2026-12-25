"use client";

import { useEffect, useState } from "react";
import { Check, Save, ShieldCheck, Sparkles, TriangleAlert } from "lucide-react";
import { useInternship } from "../InternshipProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Panel } from "./DashboardUI";
import ui from "./pages.module.css";
import styles from "./settings.module.css";

const MODES = [["off", "Off"], ["test", "Test accounts only (admins)"], ["on", "On"]];
const CHANGES = [["off", "Off (it only looks things up)"], ["test", "Test accounts only"], ["on", "On"]];
const WHO = [["admins", "Admins"], ["staff", "All staff (each sees what their role allows)"]];
const MODELS = [["claude-haiku-5-5", "Claude Haiku 5.5 (fast, low cost)"], ["claude-sonnet-5-6", "Claude Sonnet 5.6 (stronger, about 20× the cost)"], ["claude-opus-5-5", "Claude Opus 5.5 (strongest, about 40× the cost)"]];
const EFFORTS = [["low", "Low (fastest)"], ["medium", "Medium"], ["high", "High (slowest)"]];
const usd = value => `$${value > 0 && value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;

function Choice({ label, value, options, onChange }) {
  return (
    <label className={ui.field}>{label}
      <select value={value} onChange={event => onChange(event.target.value)}>
        {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </label>
  );
}
function Amount({ label, value, onChange, ...limits }) {
  return <label className={ui.field}>{label}<input type="number" required value={value} onChange={event => onChange(event.target.value === "" ? "" : Number(event.target.value))} {...limits} /></label>;
}

/** The assistant in this dashboard (docs/staff-assistant.md): switch, limits and this month's use. Admins only, audited. */
export default function StaffAssistantSettings({ commands, notify }) {
  const { recheckAssistant } = useInternship();
  const query = useInternQuery("staffAssistant.stats", {});
  const stats = query.data;
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (stats?.settings) setForm(stats.settings); }, [stats?.settings]);
  const set = field => value => { setForm(old => ({ ...old, [field]: value })); setError(""); };
  const changed = form && stats?.settings && JSON.stringify(form) !== JSON.stringify(stats.settings);

  async function save(event) {
    event.preventDefault();
    setBusy(true); setError("");
    const result = await commands.saveStaffAssistantSettings(form);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    await query.refresh();
    recheckAssistant();
    notify(result.data.mode === "off" ? "The dashboard assistant is off." : result.data.mode === "test" ? "The dashboard assistant is on for test accounts only." : "The dashboard assistant is on.");
  }

  return (
    <form onSubmit={save} className={styles.settingsForm}>
      <Panel className={styles.settingsPanel}>
        <div className={styles.sectionHeading}>
          <span><Sparkles size={19} /></span>
          <div>
            <h2>Dashboard assistant (staff)</h2>
            <p>An AI assistant in this dashboard. It answers questions about applications, offers, interns, projects, tasks, attendance, warnings and emails, through the admin MCP server. It sees only what the person&apos;s own role can see. It can also prepare changes when you switch them on below.</p>
          </div>
        </div>
        <QueryStatus query={query} label="dashboard assistant settings" compact />
        {stats && !stats.configured.model && <p className={styles.error} role="alert"><TriangleAlert size={15} /> No AI key is set on the server (ANTHROPIC_API_KEY), so the assistant can&apos;t run yet.</p>}
        {stats && !stats.configured.mcp && <p className={styles.error} role="alert"><TriangleAlert size={15} /> The admin MCP server isn&apos;t connected on this server (STAFF_API_PORT), so the assistant can&apos;t run yet.</p>}
        {form && <>
          <div className={ui.formGrid}>
            <Choice label="Assistant" value={form.mode} options={MODES} onChange={set("mode")} />
            <Choice label="Who can use it" value={form.who} options={WHO} onChange={set("who")} />
            <Choice label="Changes" value={form.changes} options={CHANGES} onChange={set("changes")} />
            <Amount label="Changes per person per day" value={form.dailyChanges} min={1} max={1000} step={1} onChange={set("dailyChanges")} />
            <Choice label="Model" value={form.model} options={MODELS} onChange={set("model")} />
            <Choice label="Effort" value={form.effort} options={EFFORTS} onChange={set("effort")} />
            <Amount label="Monthly budget (US$)" value={form.monthlyBudgetUsd} min={1} max={1000} step={1} onChange={set("monthlyBudgetUsd")} />
            <Amount label="Limit per person per month (US$)" value={form.personMonthlyUsd} min={0.1} max={100} step={0.1} onChange={set("personMonthlyUsd")} />
            <Amount label="Questions per person per day" value={form.dailyLimit} min={1} max={500} step={1} onChange={set("dailyLimit")} />
            <Amount label="Keep chats for (days)" value={form.retentionDays} min={1} max={365} step={1} onChange={set("retentionDays")} />
          </div>
          <p className={styles.helper}><ShieldCheck size={15} /> When it is on, the records it looks up to answer a question, including applicants&apos; names and emails, are sent to the AI provider (Anthropic). &ldquo;Test accounts only&rdquo; sends no real person&apos;s records. Erasing an applicant also deletes the staff chats that looked them up.</p>
          <p className={styles.helper}><ShieldCheck size={15} /> With changes on, the assistant can do what the person&apos;s own role allows. Small changes only staff see, such as a bookmark, are made right away. Emails, decisions, deletions and settings wait on a card until the person approves it, and the most serious ones also need a typed confirmation. Passwords, secret keys and this page stay in the dashboard. Every change is listed in Staff &amp; Roles → Activity.</p>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.saveRow}>
            <span>{changed ? "Changes apply after saving." : <><Check size={15} /> Saved</>}</span>
            <Button type="submit" disabled={busy || !changed}><Save size={15} />{busy ? "Saving…" : "Save"}</Button>
          </div>
        </>}
        {stats && <div className={ui.formGrid}>
          <div className={ui.field}>Spend this month ({stats.month})<strong>{usd(stats.spendUsd)} of ${stats.settings.monthlyBudgetUsd}</strong></div>
          <div className={ui.field}>Questions<strong>{stats.questions} ({stats.testQuestions} in Test mode) from {stats.people} {stats.people === 1 ? "person" : "people"}</strong></div>
          <div className={ui.field}>Time to first word<strong>{stats.firstWordMedianMs === null ? "—" : `median ${(stats.firstWordMedianMs / 1000).toFixed(1)} s`}</strong></div>
          <div className={ui.field}>Problems<strong>{stats.failed} failed · {stats.cancelled} stopped · {stats.failedLookups} of {stats.lookups} lookups refused or failed</strong></div>
          {stats.changes && <div className={ui.field}>Changes<strong>{stats.changes.done} done · {stats.changes.declined} declined · {stats.changes.refused} refused · {stats.changes.waiting} waiting</strong></div>}
          <div className={ui.field}>Answer feedback<strong>{stats.feedback.up} 👍 · {stats.feedback.down} 👎</strong></div>
        </div>}
        {stats?.feedback.recent.length > 0 && (
          <div className={styles.feedbackList}>
            <h3>Recent thumbs-down with a comment</h3>
            <ul>{stats.feedback.recent.map((item, index) => (
              <li key={`${item.at}-${index}`}>
                <span>{new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(item.at))} IST</span>
                {item.question && <q>{item.question}</q>}
                <p>{item.comment}</p>
              </li>
            ))}</ul>
          </div>
        )}
      </Panel>
    </form>
  );
}
