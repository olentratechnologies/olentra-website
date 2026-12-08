"use client";

import { useEffect, useState } from "react";
import { Bot, Check, Play, Save, SlidersHorizontal } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, ConfirmDialog, Pill, Widget } from "../kit";
import { AUTOMATION_MODES, ageLabel, automationChanged, automationDraft, automationInput, automationProblems, modeLabel, sweepText } from "@/lib/intern/project-library-model.mjs";
import base from "../workspace-page.module.css";
import settings from "../settings.module.css";
import styles from "./project-library.module.css";

const when = (iso) => (iso ? `${new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST` : "");

/**
 * Automatic assignment: every 15 minutes the portal finds interns who need work (new joiners from
 * their start day, interns whose project is finished, anyone idle) and assigns the best approved
 * library project when the match is strong enough. Everyone with the page can see it; admins edit.
 */
export default function AutomationTab({ admin }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("automation.get", {});
  const staff = useInternQuery("automation.staffOptions", {}, { enabled: admin });
  const view = query.data;
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { if (view) setDraft(automationDraft(view)); }, [view]);
  const canEdit = Boolean(view?.canEdit);
  const changed = automationChanged(draft, view);
  const problems = draft ? automationProblems(draft) : [];
  const set = (patch) => { setDraft((current) => ({ ...current, ...patch })); setError(""); };
  const setRole = (id, value) => setDraft((current) => {
    const roles = { ...current.roles };
    if (value) roles[id] = value; else delete roles[id];
    return { ...current, roles };
  });
  const sweep = view?.lastSweep;
  const paused = view?.enabled && sweep?.paused;

  async function save() {
    setBusy("save");
    const result = await commands.programCommand("automation.save", { settings: automationInput(draft) });
    setBusy("");
    if (!result.ok) { setError(result.error || "Couldn't save the automation settings."); return; }
    await query.refresh();
    notify(result.data.enabled ? `Automatic assignment is on, as ${result.data.runAs?.name}.` : "Automation settings saved. Automatic assignment is off.");
  }
  function submit(event) {
    event.preventDefault();
    if (problems.length) return;
    if (draft.enabled && !view.enabled) setConfirming(true); else void save();
  }
  async function runNow() {
    setBusy("run");
    const result = await commands.programCommand("automation.runNow", {});
    setBusy("");
    if (!result.ok) { notify(result.error || "The sweep didn't run. Try again."); return; }
    const outcome = result.data;
    notify(outcome.status === "off" ? "Automatic assignment is off, so nothing was assigned."
      : outcome.status === "busy" ? "A sweep is already running. Try again in a moment."
      : outcome.status === "paused" ? `Paused: ${outcome.paused}`
      : `Sweep done. ${sweepText(outcome)}${outcome.assigned ? " Follow progress in History." : ""}`);
    await query.refresh();
  }

  const runAsName = (id) => (staff.data?.items || []).find((option) => option.id === id)?.name || view?.runAs?.name || "the chosen staff member";
  const ruleFields = (setting, onChange, idPrefix, allowDefault) => (
    <div className={styles.ruleFields}>
      <select id={`${idPrefix}-mode`} className={styles.select} aria-label="Rule" disabled={!canEdit} value={setting ? setting.mode : ""}
        onChange={(event) => onChange(event.target.value ? { mode: event.target.value, threshold: setting?.threshold ?? draft.defaults.threshold } : null)}>
        {allowDefault && <option value="">Default ({modeLabel(draft.defaults)})</option>}
        {AUTOMATION_MODES.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
      </select>
      {setting?.mode === "auto" && (
        <label className={styles.threshold}>
          <input type="range" min={0} max={100} step={5} value={setting.threshold} disabled={!canEdit} aria-label="Minimum match score"
            onChange={(event) => onChange({ ...setting, threshold: Number(event.target.value) })} />
          <output>{setting.threshold}+</output>
        </label>
      )}
    </div>
  );

  return (
    <div className={base.page} style={{ gap: "var(--ws-space-4)" }}>
      <Widget id="automation-status" title="Automatic assignment" icon={Bot} status={query.error && !view ? "error" : !view ? "loading" : "ready"} error={query.error} onRetry={query.refresh}
        info="Every 15 minutes, interns without work (new joiners from their start day, interns whose tasks are all approved, anyone idle) get the best approved library project if it scores high enough. Weaker matches wait for you in Assign."
        actions={admin && view ? <Button onClick={runNow} disabled={Boolean(busy)}><Play size={15} aria-hidden="true" />{busy === "run" ? "Running…" : "Run now"}</Button> : null}>
        {view && (
          <div className={styles.autoStatus}>
            <p className={styles.autoState}>
              <Pill tone={!view.enabled ? "neutral" : paused ? "warning" : "green"}>{!view.enabled ? "Off" : paused ? "Paused" : "On"}</Pill>
              <span>{view.enabled ? `Assigns under ${view.runAs?.name || "?"}'s name. Nothing is assigned outside the rules below.` : "Nothing is assigned automatically. Staff assign from the Assign tab."}</span>
            </p>
            {paused && <p className={styles.error} role="alert">{sweep.paused} An admin can choose someone else below.</p>}
            <dl className={styles.autoFacts}>
              <div><dt>Last sweep</dt><dd>{sweep ? `${ageLabel(sweep.at)} · ${sweepText(sweep)}` : "None yet."}</dd></div>
              <div><dt>Daily summary</dt><dd>{view.summary ? `Next ${when(view.nextSummaryAt)}, to admins and managers` : "Off"}</dd></div>
            </dl>
          </div>
        )}
      </Widget>

      {view && draft && (
        <form onSubmit={submit}>
          <Widget id="automation-settings" title="Rules" icon={SlidersHorizontal}>
            <div className={styles.autoForm}>
              <div className={settings.switches}>
                <div className={settings.switchRow}>
                  <div><strong>Assign projects automatically</strong><p>Off: the sweep assigns nothing, and the daily summary lists who needs a decision.</p></div>
                  <button type="button" role="switch" aria-label="Assign projects automatically" aria-checked={draft.enabled} disabled={!canEdit} className={settings.switch} onClick={() => set({ enabled: !draft.enabled })}><span /></button>
                </div>
              </div>

              <label className={styles.field} htmlFor="automation-run-as">Assign under the name of
                {canEdit ? (
                  <select id="automation-run-as" value={draft.runAs} onChange={(event) => set({ runAs: event.target.value })}>
                    <option value="">Choose a staff member…</option>
                    {(staff.data?.items || []).map((option) => <option key={option.id} value={option.id}>{option.name} · {option.role}</option>)}
                    {draft.runAs && !(staff.data?.items || []).some((option) => option.id === draft.runAs) && <option value={draft.runAs}>{view.runAs?.name || "Removed account"} (can no longer assign)</option>}
                  </select>
                ) : <span className={base.secondary}>{view.runAs?.name || "No one chosen"}</span>}
                <small className={base.secondary}>Projects and tasks are created as this person, as if they had approved them. Admins, or staff who can manage projects and tasks.</small>
              </label>

              <div className={styles.field}>
                <span>Default rule for every role</span>
                {ruleFields(draft.defaults, (value) => value && set({ defaults: value }), "automation-default", false)}
                <small className={base.secondary}>{AUTOMATION_MODES.find((mode) => mode.value === draft.defaults.mode)?.help} Scores: required skills 50, nice-to-have 15, workload 15, time 10, variety 10.</small>
              </div>

              <div className={base.tableWrap}>
                <table className={base.table}>
                  <thead><tr><th scope="col">Role</th><th scope="col">Rule</th><th scope="col">In effect</th></tr></thead>
                  <tbody>
                    {view.roles.map((role) => {
                      const override = draft.roles[role.id] || null;
                      return (
                        <tr key={role.id} style={{ cursor: "default" }}>
                          <td><strong>{role.name}</strong>{role.status && role.status !== "published" && <span className={base.secondary}>{role.status}</span>}</td>
                          <td>{ruleFields(override, (value) => setRole(role.id, value), `automation-${role.id}`, true)}</td>
                          <td className={base.nowrap}><Pill tone={(override || draft.defaults).mode === "off" ? "neutral" : (override || draft.defaults).mode === "suggest" ? "blue" : "green"}>{modeLabel(override || draft.defaults)}</Pill></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className={styles.editorRow}>
                <label className={styles.field} htmlFor="automation-max">Most projects per sweep
                  <input id="automation-max" type="number" min={1} max={100} value={draft.maxPerSweep} disabled={!canEdit} onChange={(event) => set({ maxPerSweep: event.target.value })} />
                  <small className={base.secondary}>The rest wait 15 minutes for the next sweep.</small>
                </label>
              </div>

              <div className={settings.switches}>
                <div className={settings.switchRow}>
                  <div><strong>Daily summary email</strong><p>Working days after 10:00 IST, to admins and staff who manage projects and tasks: what was assigned, who needs a decision, and what the library lacks. Sent even while automatic assignment is off.</p></div>
                  <button type="button" role="switch" aria-label="Daily summary email" aria-checked={draft.summary} disabled={!canEdit} className={settings.switch} onClick={() => set({ summary: !draft.summary })}><span /></button>
                </div>
              </div>

              <p className={base.secondary}>Interns get one email about each new project (not one per task), and a reminder about two days before each task is due. Test accounts, interns who haven't started, are on leave, have a final warning or are waiting for a pause decision are never assigned automatically. Team projects stay manual.</p>
              {problems.length > 0 && changed && <ul className={styles.problems}>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
              {error && <p className={styles.error} role="alert">{error}</p>}
              {canEdit ? (
                <div className={settings.saveRow}>
                  <span>{changed ? "Changes apply after saving." : <><Check size={15} aria-hidden="true" /> Saved</>}</span>
                  <Button type="submit" variant="primary" disabled={Boolean(busy) || !changed || problems.length > 0}><Save size={15} aria-hidden="true" />{busy === "save" ? "Saving…" : "Save"}</Button>
                </div>
              ) : <p className={base.secondary}>Only an admin can change these rules.</p>}
            </div>
          </Widget>
        </form>
      )}

      <ConfirmDialog open={confirming} onOpenChange={setConfirming} title="Turn on automatic assignment?" confirmLabel="Turn on"
        onConfirm={() => { setConfirming(false); void save(); }}>
        Within 15 minutes, interns who need work get the best matching approved library project, under {runAsName(draft?.runAs)}'s name, following the rules for each role. Each gets one email about their new project. Everything appears in History, and you can turn this off at any time.
      </ConfirmDialog>
    </div>
  );
}
