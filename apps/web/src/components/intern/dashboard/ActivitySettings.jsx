"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Activity, Check, Save, ShieldCheck } from "lucide-react";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Panel } from "./DashboardUI";
import ui from "./pages.module.css";
import styles from "./settings.module.css";

const CHOICES = [30, 60, 90, 180, 365];

/** How long intern portal activity is kept (admins only; every change is audited). */
export default function ActivitySettings({ commands, notify }) {
  const query = useInternQuery("activity.settings.get", {});
  const current = query.data?.retentionDays;
  const [days, setDays] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (current) setDays(current); }, [current]);
  const options = [...new Set([...CHOICES, ...(current ? [current] : [])])].sort((a, b) => a - b);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result = await commands.saveActivitySettings(days);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    await query.refresh();
    notify(`Intern activity is now kept for ${result.data.retentionDays} days.`);
  }
  return (
    <form onSubmit={save} className={styles.settingsForm}>
      <Panel className={styles.settingsPanel}>
        <div className={styles.sectionHeading}>
          <span><Activity size={19} /></span>
          <div>
            <h2>Intern activity</h2>
            <p>How long sign-ins, portal sessions, pages and portal actions are kept for the <Link href="/intern/dashboard/activity">Live activity</Link> page. Interns are told this period in the portal.</p>
          </div>
        </div>
        <QueryStatus query={query} label="activity settings" compact />
        {query.data && <div className={ui.formGrid}>
          <label className={ui.field}>Keep intern activity for
            <select value={days ?? current} onChange={event => { setDays(Number(event.target.value)); setError(""); }}>
              {options.map(value => <option key={value} value={value}>{value} days{value === query.data.default ? " (default)" : ""}</option>)}
            </select>
          </label>
        </div>}
        <p className={styles.helper}><ShieldCheck size={15} /> Older activity is deleted every hour. Shortening the period deletes the older records for good. Erasing an applicant also erases their activity. Each change is recorded in Staff &amp; Roles → Activity.</p>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.saveRow}>
          <span>{days && days === current ? <><Check size={15} /> Saved</> : "Changes apply after saving."}</span>
          <Button type="submit" disabled={busy || !days || days === current}><Save size={15} />{busy ? "Saving…" : "Save"}</Button>
        </div>
      </Panel>
    </form>
  );
}
