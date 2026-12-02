"use client";

import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { ArrowDown, ArrowUp, Eye, PenLine, Plus, X } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button } from "./DashboardUI";
import { ASSESSMENT_LIMITS, AssessmentConfigError, DELIVERABLE_TYPES, normalizeAssessmentConfig } from "@/lib/intern/assessment-config.mjs";
import common from "./pages.module.css";
import styles from "./roles.module.css";

const move = (list, index, delta) => { const next = [...list]; const [item] = next.splice(index, 1); next.splice(index + delta, 0, item); return next; };

function RowTools({ index, length, onMove, onRemove, disabled }) {
  return (
    <span className={styles.rowTools}>
      <button type="button" onClick={() => onMove(index, -1)} disabled={disabled || index === 0} aria-label={`Move ${index + 1} up`}><ArrowUp size={15} /></button>
      <button type="button" onClick={() => onMove(index, 1)} disabled={disabled || index === length - 1} aria-label={`Move ${index + 1} down`}><ArrowDown size={15} /></button>
      <button type="button" onClick={onRemove} disabled={disabled} aria-label={`Remove ${index + 1}`}><X size={15} /></button>
    </span>
  );
}

/**
 * The Day-1 assignment interns get: the default (shared by roles without their own) or one
 * role's. Title and brief, what they hand in, how it's scored and their self-check list.
 * Assignments already sent keep what they were sent with.
 */
export default function AssignmentBriefEditor({ programId = "", roleName = "", onDone }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("assessment.brief.get", programId ? { programId } : {});
  const loaded = query.data;
  const [form, setForm] = useState(null);
  const [mode, setMode] = useState("write");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A role using the default edits a copy only once staff choose to give it its own assignment.
  const inherited = Boolean(loaded?.inherited);
  const editing = form && (!inherited || form.own);
  useEffect(() => {
    if (!loaded) return;
    setForm({ title: loaded.title, brief: loaded.brief, deliverables: loaded.deliverables, criteria: loaded.criteria, checklist: loaded.checklist, own: !loaded.inherited });
  }, [loaded]);
  const set = (field) => (value) => { setForm((current) => ({ ...current, [field]: value })); setError(""); };

  async function save() {
    let config;
    try { config = normalizeAssessmentConfig(form); }
    catch (problem) { if (problem instanceof AssessmentConfigError) { setError(problem.message); return; } throw problem; }
    if (!form.title.trim() || !form.brief.trim()) { setError("Give the assignment a title and a brief."); return; }
    setBusy(true);
    try {
      const result = await commands.saveAssessmentBrief({ ...(programId ? { programId } : {}), title: form.title, brief: form.brief, ...config });
      if (!result.ok) { setError(typeof result.error === "string" ? result.error : "Couldn’t save the assignment."); return; }
      notify(programId ? `${roleName || "This role"} now has its own Day-1 assignment. New assignments will use it.` : "Assignment saved. New assignments will use it.");
      await query.refresh();
      onDone?.();
    } finally { setBusy(false); }
  }
  async function reset() {
    const message = programId ? `Use the default Day-1 assignment for ${roleName || "this role"} instead of its own? Its own setup is removed. Assignments already sent don’t change.` : "Reset the default assignment to the original 3D website brief? Assignments already sent don’t change.";
    if (!window.confirm(message)) return;
    setBusy(true);
    try {
      const result = await commands.saveAssessmentBrief({ ...(programId ? { programId } : {}), reset: true });
      if (!result.ok) { setError(typeof result.error === "string" ? result.error : "Couldn’t reset the assignment."); return; }
      notify(programId ? "This role now uses the default assignment." : "The default assignment was reset.");
      await query.refresh();
    } finally { setBusy(false); }
  }

  if (!loaded || !form) return <QueryStatus query={query} label="assignment" />;
  if (!editing) {
    return (
      <div className={styles.form}>
        <p className={styles.notice}>{roleName || "This role"} uses the default Day-1 assignment, “{loaded.title}”, with {loaded.deliverables.length} things to hand in.</p>
        <p className={styles.groupHint}>Give this role its own when interns in it should do something different, for example a sales pitch instead of a website.</p>
        <div className={common.actions}>
          <Button onClick={() => set("own")(true)}><Plus size={15} /> Give this role its own assignment</Button>
        </div>
      </div>
    );
  }
  const deliverables = form.deliverables || [], criteria = form.criteria || [], checklist = form.checklist || [];
  return (
    <div className={styles.form}>
      {inherited && <p className={styles.notice}>Starting from a copy of the default assignment. Change what’s different for {roleName || "this role"}, then save.</p>}
      <label className={styles.field}>Title
        <input value={form.title} maxLength={160} onChange={(event) => set("title")(event.target.value)} />
      </label>
      <div className={styles.field}>
        Brief
        <div className={styles.modeTabs} role="tablist" aria-label="Brief mode">
          <button type="button" role="tab" aria-selected={mode === "write"} onClick={() => setMode("write")}><PenLine size={14} /> Write</button>
          <button type="button" role="tab" aria-selected={mode === "preview"} onClick={() => setMode("preview")}><Eye size={14} /> Preview</button>
        </div>
        {mode === "write"
          ? <textarea rows={14} maxLength={20000} value={form.brief} onChange={(event) => set("brief")(event.target.value)} />
          : <div className={styles.markdownPreview}><h3>{form.title}</h3><Markdown>{form.brief}</Markdown></div>}
        <small>Markdown: ## headings, **bold**, - lists. Interns have {loaded.hours || 24} hours from when it’s sent.</small>
      </div>

      <fieldset className={`${styles.list} ${styles.bare}`}>
        <legend className={styles.groupTitle}>What interns hand in</legend>
        <p className={`${styles.groupHint} ${styles.flush}`}>Each item is a field in the portal, checked when they hand in. Emails list the required items.</p>
        {deliverables.map((item, index) => (
          <div key={index} className={`${styles.listRow} ${styles.rowCard}`}>
            <div className={styles.threeCol}>
              <label className={styles.field}>Name<input value={item.label} maxLength={ASSESSMENT_LIMITS.label} onChange={(event) => set("deliverables")(deliverables.map((row, at) => at === index ? { ...row, label: event.target.value } : row))} /></label>
              <label className={styles.field}>Kind
                <select value={item.type} onChange={(event) => set("deliverables")(deliverables.map((row, at) => at === index ? { ...row, type: event.target.value } : row))}>
                  {DELIVERABLE_TYPES.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
                </select>
              </label>
              <label className={styles.field}>Hint for interns<input value={item.hint || ""} maxLength={ASSESSMENT_LIMITS.hint} onChange={(event) => set("deliverables")(deliverables.map((row, at) => at === index ? { ...row, hint: event.target.value } : row))} /></label>
              <label className={styles.checkRow}><input type="checkbox" checked={item.required !== false} onChange={(event) => set("deliverables")(deliverables.map((row, at) => at === index ? { ...row, required: event.target.checked } : row))} /> Required</label>
            </div>
            <RowTools index={index} length={deliverables.length} disabled={busy} onMove={(at, delta) => set("deliverables")(move(deliverables, at, delta))} onRemove={() => set("deliverables")(deliverables.filter((_, at) => at !== index))} />
          </div>
        ))}
        <div className={styles.listFoot}>
          <Button variant="secondary" onClick={() => set("deliverables")([...deliverables, { label: "", type: "link", required: true, hint: "" }])} disabled={busy || deliverables.length >= ASSESSMENT_LIMITS.deliverables}><Plus size={15} /> Add item</Button>
          <span className={styles.counter}>{deliverables.length}/{ASSESSMENT_LIMITS.deliverables}</span>
        </div>
      </fieldset>

      <fieldset className={`${styles.list} ${styles.bare}`}>
        <legend className={styles.groupTitle}>Scoring criteria</legend>
        <p className={`${styles.groupHint} ${styles.flush}`}>Reviewers score each from 1 to 5.</p>
        {criteria.map((item, index) => (
          <div key={index} className={styles.listRow}>
            <label className={styles.field}><span className={styles.srOnly}>Criterion {index + 1}</span><input value={item.label} maxLength={ASSESSMENT_LIMITS.label} onChange={(event) => set("criteria")(criteria.map((row, at) => at === index ? { ...row, label: event.target.value } : row))} /></label>
            <RowTools index={index} length={criteria.length} disabled={busy} onMove={(at, delta) => set("criteria")(move(criteria, at, delta))} onRemove={() => set("criteria")(criteria.filter((_, at) => at !== index))} />
          </div>
        ))}
        <div className={styles.listFoot}>
          <Button variant="secondary" onClick={() => set("criteria")([...criteria, { label: "" }])} disabled={busy || criteria.length >= ASSESSMENT_LIMITS.criteria}><Plus size={15} /> Add criterion</Button>
          <span className={styles.counter}>{criteria.length}/{ASSESSMENT_LIMITS.criteria}</span>
        </div>
      </fieldset>

      <fieldset className={`${styles.list} ${styles.bare}`}>
        <legend className={styles.groupTitle}>Interns’ self-check list</legend>
        <p className={`${styles.groupHint} ${styles.flush}`}>Shown beside the hand-in form, just for them.</p>
        {checklist.map((item, index) => (
          <div key={index} className={styles.listRow}>
            <label className={styles.field}><span className={styles.srOnly}>Check {index + 1}</span><input value={item} maxLength={ASSESSMENT_LIMITS.item} onChange={(event) => set("checklist")(checklist.map((row, at) => at === index ? event.target.value : row))} /></label>
            <RowTools index={index} length={checklist.length} disabled={busy} onMove={(at, delta) => set("checklist")(move(checklist, at, delta))} onRemove={() => set("checklist")(checklist.filter((_, at) => at !== index))} />
          </div>
        ))}
        <div className={styles.listFoot}>
          <Button variant="secondary" onClick={() => set("checklist")([...checklist, ""])} disabled={busy || checklist.length >= ASSESSMENT_LIMITS.checklist}><Plus size={15} /> Add check</Button>
          <span className={styles.counter}>{checklist.length}/{ASSESSMENT_LIMITS.checklist}</span>
        </div>
      </fieldset>

      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={common.actions}>
        {programId && !inherited && <Button variant="ghost" onClick={() => void reset()} disabled={busy}>Use the default instead</Button>}
        {!programId && loaded.customized && <Button variant="ghost" onClick={() => void reset()} disabled={busy}>Reset to the original</Button>}
        {programId && inherited && <Button variant="ghost" onClick={() => set("own")(false)} disabled={busy}>Cancel</Button>}
        <Button onClick={() => void save()} disabled={busy}>{busy ? "Saving…" : "Save assignment"}</Button>
      </div>
    </div>
  );
}
