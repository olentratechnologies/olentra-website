"use client";

import { useEffect, useMemo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Archive, ArrowDown, ArrowLeft, ArrowUp, Eye, FilePlus2, Pencil, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, EmptyState, Panel } from "./DashboardUI";
import { message, when } from "./PublicAssignmentReview";
import { DELIVERABLE_TYPES } from "@/lib/intern/assignment-config.mjs";
import { PUBLIC_ASSIGNMENT_LIMITS, PublicAssignmentConfigError, TIMER_MODES, hoursLabel, normalizePublicAssignmentSetup } from "@/lib/intern/public-assignment.mjs";
import common from "./pages.module.css";
import own from "./public-assignments.module.css";

const markdownComponents = {
  a: ({ href, children }) => <a href={href} rel="noopener noreferrer nofollow" target="_blank">{children}</a>,
  img: () => null,
};

/** The assignments: each one's roles, whether it goes automatically, and what's been sent; edit, preview or archive. */
export default function PublicAssignmentSetup() {
  const { commands, notify } = useDashboard();
  const list = useInternQuery("publicAssignment.list", {});
  const [editing, setEditing] = useState(null);
  const roles = list.data?.roles || [];
  const roleName = (id) => roles.find((role) => role.id === id)?.name || id;
  if (editing) return <Editor id={editing === "new" ? "" : editing} onClose={() => { setEditing(null); void list.refresh(); }} />;
  const items = list.data?.items || [];

  async function preview(item) {
    const result = await commands.publicAssignmentCommand("publicAssignment.previewToken", { id: item.id });
    if (!result.ok) { notify(message(result.error, "Couldn’t open a preview.")); return; }
    window.open(`/careers/intern/assignment?preview=${encodeURIComponent(result.data.token)}`, "_blank", "noopener");
  }
  async function archive(item) {
    const result = await commands.publicAssignmentCommand("publicAssignment.archive", { id: item.id, archived: !item.archived });
    if (!result.ok) { notify(message(result.error, "Couldn’t change that.")); return; }
    notify(item.archived ? `“${item.title}” restored. Turn on automatic sending in its settings if you want it again.` : `“${item.title}” archived. It no longer goes out automatically; links already sent keep working.`);
    await list.refresh();
  }

  return (
    <Panel>
      <div className={own.setupHead}>
        <div>
          <h2>Assignments</h2>
          <p className={common.muted}>Each assignment can go to one or more roles. A role gets at most one automatically. Changes apply to assignments sent from then on; anyone who already has it keeps the version they were sent.</p>
        </div>
        <Button onClick={() => setEditing("new")} disabled={items.length >= (list.data?.max || PUBLIC_ASSIGNMENT_LIMITS.assignments)}><FilePlus2 size={15} /> New assignment</Button>
      </div>
      <QueryStatus query={list} label="assignments" />
      {list.data && !items.length && <EmptyState title="No public assignments yet" description="Create one, choose its roles and switch on automatic sending." />}
      <ul className={own.cards}>
        {items.map((item) => (
          <li key={item.id} className={own.card} data-archived={item.archived}>
            <div className={own.cardMain}>
              <h3>{item.title}</h3>
              <p className={own.badges}>
                {item.archived ? <span data-tone="muted">Archived</span> : item.autoSend ? <span data-tone="on">Sends automatically</span> : <span data-tone="off">Not sent automatically</span>}
                <span>{item.programIds.length ? item.programIds.map(roleName).join(", ") : "No roles chosen"}</span>
                <span>{hoursLabel(item.timer?.hours)} {item.timer?.mode === "start" ? "from Start" : "from sending"}</span>
              </p>
              <small className={common.muted}>{item.counts?.sent || 0} sent · {item.counts?.submitted || 0} handed in · edited {when(item.updatedAt)}{item.updatedBy ? ` by ${item.updatedBy}` : ""}</small>
            </div>
            <div className={own.cardActions}>
              <Button variant="secondary" onClick={() => setEditing(item.id)}><Pencil size={14} /> Edit</Button>
              <Button variant="ghost" onClick={() => void preview(item)}><Eye size={14} /> Preview</Button>
              <Button variant="ghost" onClick={() => void archive(item)}>{item.archived ? <><RotateCcw size={14} /> Restore</> : <><Archive size={14} /> Archive</>}</Button>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

const blankSetup = (defaults) => ({
  title: "", brief: "", programIds: [], autoSend: false,
  timer: { ...defaults.timer }, acceptLate: defaults.acceptLate, allowChanges: defaults.allowChanges, reminder: { ...defaults.reminder }, secondChance: { ...defaults.secondChance },
  deliverables: defaults.deliverables.map((item) => ({ ...item })), criteria: defaults.criteria.map((item) => ({ ...item })), checklist: [...defaults.checklist],
  sampleVideo: { url: "", caption: "" },
});
const setupOf = (assignment) => ({
  title: assignment.title, brief: assignment.brief, programIds: [...assignment.programIds], autoSend: assignment.autoSend,
  timer: { ...assignment.timer }, acceptLate: assignment.acceptLate, allowChanges: assignment.allowChanges, reminder: { ...assignment.reminder }, secondChance: { enabled: true, hours: 24, ...assignment.secondChance },
  deliverables: assignment.deliverables.map((item) => ({ ...item })), criteria: assignment.criteria.map((item) => ({ ...item })), checklist: [...assignment.checklist],
  sampleVideo: { url: assignment.sampleVideo?.url || "", caption: assignment.sampleVideo?.caption || "" },
});

/** Move, remove and add rows of a list. */
function RowTools({ index, count, onMove, onRemove, min = 0 }) {
  return (
    <span className={own.rowTools}>
      <button type="button" aria-label="Move up" disabled={index === 0} onClick={() => onMove(index, -1)}><ArrowUp size={14} /></button>
      <button type="button" aria-label="Move down" disabled={index === count - 1} onClick={() => onMove(index, 1)}><ArrowDown size={14} /></button>
      <button type="button" aria-label="Remove" disabled={count <= min} onClick={() => onRemove(index)}><Trash2 size={14} /></button>
    </span>
  );
}
const moved = (list, index, step) => { const next = [...list]; const [row] = next.splice(index, 1); next.splice(index + step, 0, row); return next; };

/** One assignment's full setup: text, roles, timing and rules, what to hand in, the self-check and how it's scored. */
function Editor({ id: initialId, onClose }) {
  const { commands, notify } = useDashboard();
  const [id, setId] = useState(initialId);
  const query = useInternQuery("publicAssignment.get", id ? { id } : {});
  const [form, setForm] = useState(null);
  const [baseline, setBaseline] = useState("");
  const [version, setVersion] = useState(0);
  const [mode, setMode] = useState("write");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const roles = query.data?.roles || [];
  useEffect(() => {
    if (form || !query.data) return;
    const initial = query.data.assignment ? setupOf(query.data.assignment) : blankSetup(query.data.defaults);
    setForm(initial); setBaseline(JSON.stringify(initial)); setVersion(query.data.assignment?.version || 0);
  }, [query.data, form]);
  const dirty = useMemo(() => form && JSON.stringify(form) !== baseline, [form, baseline]);
  if (!form) return <Panel><QueryStatus query={query} label="assignment" /></Panel>;

  const set = (patch) => { setError(""); setForm((current) => ({ ...current, ...patch })); };
  const setNested = (key, patch) => set({ [key]: { ...form[key], ...patch } });
  const setRow = (key, index, patch) => set({ [key]: form[key].map((row, i) => (i === index ? (typeof row === "string" ? patch : { ...row, ...patch }) : row)) });
  const move = (key) => (index, step) => set({ [key]: moved(form[key], index, step) });
  const remove = (key) => (index) => set({ [key]: form[key].filter((_, i) => i !== index) });
  const toggleRole = (roleId) => set({ programIds: form.programIds.includes(roleId) ? form.programIds.filter((value) => value !== roleId) : [...form.programIds, roleId] });

  async function save() {
    try { normalizePublicAssignmentSetup(form); }
    catch (problem) { if (problem instanceof PublicAssignmentConfigError) { setError(problem.message); return; } throw problem; }
    setBusy("save"); setError("");
    try {
      const result = await commands.publicAssignmentCommand("publicAssignment.save", { ...form, ...(id ? { id, expectedVersion: version } : {}) });
      if (!result.ok) { setError(message(result.error, "Couldn’t save the assignment.")); return; }
      const saved = setupOf(result.data);
      setForm(saved); setBaseline(JSON.stringify(saved)); setVersion(result.data.version); setId(result.data.id);
      notify(id ? "Assignment saved. Assignments sent from now on use it." : "Assignment created.");
    } finally { setBusy(""); }
  }
  async function preview() {
    if (!id || dirty) { setError("Save your changes first, then preview them."); return; }
    setBusy("preview");
    try {
      const result = await commands.publicAssignmentCommand("publicAssignment.previewToken", { id });
      if (!result.ok) { setError(message(result.error, "Couldn’t open a preview.")); return; }
      window.open(`/careers/intern/assignment?preview=${encodeURIComponent(result.data.token)}`, "_blank", "noopener");
    } finally { setBusy(""); }
  }
  const back = () => { if (dirty && !window.confirm("Leave without saving your changes?")) return; onClose(); };
  const chosenRoles = roles.filter((role) => form.programIds.includes(role.id));

  return (
    <div className={own.editor}>
      <div className={own.editorBar}>
        <Button variant="ghost" onClick={back}><ArrowLeft size={15} /> All assignments</Button>
        <span className={common.muted}>{dirty ? "Unsaved changes" : id ? "All changes saved" : "New assignment"}</span>
        <Button variant="secondary" onClick={() => void preview()} disabled={Boolean(busy) || !id}><Eye size={15} /> Preview as applicant</Button>
        <Button onClick={() => void save()} disabled={Boolean(busy) || (!dirty && Boolean(id))}><Save size={15} /> {busy === "save" ? "Saving…" : id ? "Save" : "Create assignment"}</Button>
      </div>
      {error && <p className={common.error} role="alert">{error}</p>}

      <Panel className={own.section}>
        <h2>Who gets it</h2>
        <label className={common.field}>Title
          <input value={form.title} maxLength={PUBLIC_ASSIGNMENT_LIMITS.title} onChange={(event) => set({ title: event.target.value })} placeholder="Build a professional 3D website" />
        </label>
        <fieldset className={own.fieldset}>
          <legend>Roles</legend>
          <div className={own.chips}>
            {roles.map((role) => (
              <label key={role.id} className={own.chip} data-on={form.programIds.includes(role.id)}>
                <input type="checkbox" checked={form.programIds.includes(role.id)} onChange={() => toggleRole(role.id)} /> {role.name}{role.status === "draft" ? " (draft)" : ""}
              </label>
            ))}
          </div>
        </fieldset>
        <label className={own.switchRow}>
          <input type="checkbox" checked={form.autoSend} onChange={(event) => set({ autoSend: event.target.checked })} />
          <span><strong>Send automatically when someone applies</strong><small>{form.autoSend ? (chosenRoles.length ? `New applicants to ${chosenRoles.map((role) => role.name).join(", ")} get it straight after applying, with their application confirmation.` : "Choose at least one role.") : "Off: it only goes out when you send it from Submissions → Send to earlier applicants."}</small></span>
        </label>
      </Panel>

      <Panel className={own.section}>
        <div className={own.sectionHead}>
          <h2>Brief</h2>
          <div className={own.modeTabs} role="tablist" aria-label="Brief editor">
            <button type="button" role="tab" aria-selected={mode === "write"} onClick={() => setMode("write")}>Write</button>
            <button type="button" role="tab" aria-selected={mode === "preview"} onClick={() => setMode("preview")}>Preview</button>
          </div>
        </div>
        <p className={common.muted}>What applicants read on the assignment page. Markdown works: ## headings, **bold**, lists and links.</p>
        {mode === "write"
          ? <textarea className={own.briefInput} value={form.brief} maxLength={PUBLIC_ASSIGNMENT_LIMITS.brief} rows={22} onChange={(event) => set({ brief: event.target.value })} />
          : <div className={own.markdownPreview}><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents} skipHtml>{form.brief || "_Nothing written yet._"}</Markdown></div>}
        <small className={common.muted}>{form.brief.length.toLocaleString("en-IN")} / {PUBLIC_ASSIGNMENT_LIMITS.brief.toLocaleString("en-IN")} characters</small>
      </Panel>

      <Panel className={own.section}>
        <h2>Sample video (optional)</h2>
        <p className={common.muted}>Shown above the brief as “Sample only”, to show applicants what the result could look like. Use a video on the website (for example /videos/intern/3d-real-estate-sample.mp4) or a YouTube, Loom, Vimeo or Google Drive link. Leave empty for none.</p>
        <div className={own.grid}>
          <label className={common.field}>Video link or path
            <input value={form.sampleVideo.url} maxLength={500} onChange={(event) => setNested("sampleVideo", { url: event.target.value })} placeholder="/videos/intern/sample.mp4 or https://…" />
          </label>
          <label className={common.field}>Caption
            <input value={form.sampleVideo.caption} maxLength={200} onChange={(event) => setNested("sampleVideo", { caption: event.target.value })} placeholder="A sample for inspiration. Build your own version." />
          </label>
        </div>
      </Panel>

      <Panel className={own.section}>
        <h2>Time limit and rules</h2>
        <div className={own.grid}>
          <label className={common.field}>Time limit (hours)
            <input type="number" min={PUBLIC_ASSIGNMENT_LIMITS.minHours} max={PUBLIC_ASSIGNMENT_LIMITS.maxHours} value={form.timer.hours} onChange={(event) => setNested("timer", { hours: Number(event.target.value) })} />
            <small className={common.muted}>{hoursLabel(form.timer.hours)}</small>
          </label>
          <fieldset className={own.fieldset}>
            <legend>The clock starts</legend>
            {TIMER_MODES.map((option) => (
              <label key={option.id} className={own.radio}>
                <input type="radio" name="timer-mode" checked={form.timer.mode === option.id} onChange={() => setNested("timer", { mode: option.id })} />
                <span><strong>{option.label}</strong><small>{option.hint}</small></span>
              </label>
            ))}
          </fieldset>
          {form.timer.mode === "start" && (
            <label className={common.field}>They must start within (days)
              <input type="number" min={PUBLIC_ASSIGNMENT_LIMITS.minStartDays} max={PUBLIC_ASSIGNMENT_LIMITS.maxStartDays} value={form.timer.startWithinDays} onChange={(event) => setNested("timer", { startWithinDays: Number(event.target.value) })} />
            </label>
          )}
        </div>
        <label className={own.switchRow}>
          <input type="checkbox" checked={form.acceptLate} onChange={(event) => set({ acceptLate: event.target.checked })} />
          <span><strong>Accept late hand-ins</strong><small>{form.acceptLate ? "After the deadline they can still hand in; it’s marked late." : "The form closes at the deadline."}</small></span>
        </label>
        <label className={own.switchRow}>
          <input type="checkbox" checked={form.allowChanges} onChange={(event) => set({ allowChanges: event.target.checked })} />
          <span><strong>Allow changes until the deadline</strong><small>{form.allowChanges ? "They can update their links after handing in, until the deadline (or until it’s reviewed)." : "The first hand-in is final."}</small></span>
        </label>
        <label className={own.switchRow}>
          <input type="checkbox" checked={form.reminder.enabled} onChange={(event) => setNested("reminder", { enabled: event.target.checked })} />
          <span><strong>Reminder email</strong><small>Once, if nothing is handed in.</small></span>
        </label>
        {form.reminder.enabled && (
          <label className={`${common.field} ${own.narrow}`}>Hours before the deadline
            <input type="number" min={PUBLIC_ASSIGNMENT_LIMITS.minReminderHours} max={PUBLIC_ASSIGNMENT_LIMITS.maxReminderHours} value={form.reminder.hoursBefore} onChange={(event) => setNested("reminder", { hoursBefore: Number(event.target.value) })} />
          </label>
        )}
        <label className={own.switchRow}>
          <input type="checkbox" checked={form.reminder.ladder !== false} onChange={(event) => setNested("reminder", { ladder: event.target.checked })} />
          <span><strong>Extra reminders</strong><small>{form.reminder.ladder !== false ? "Also emails them if they haven’t opened it yet, at the halfway mark, and in the last hour (and, in “Start” mode, if they haven’t started). Stops once they hand in; at most one every 2 hours." : "Only the reminder above."}</small></span>
        </label>
        <label className={own.switchRow}>
          <input type="checkbox" checked={form.secondChance.enabled} onChange={(event) => setNested("secondChance", { enabled: event.target.checked })} />
          <span><strong>Second chance</strong><small>{form.secondChance.enabled ? "If the deadline (or the time to start) passes with nothing handed in, it’s extended once automatically and they’re emailed that it’s a second chance." : "No automatic extension. You can still give more time by hand."}</small></span>
        </label>
        {form.secondChance.enabled && (
          <label className={`${common.field} ${own.narrow}`}>Extra hours
            <input type="number" min={PUBLIC_ASSIGNMENT_LIMITS.minSecondChanceHours} max={PUBLIC_ASSIGNMENT_LIMITS.maxSecondChanceHours} value={form.secondChance.hours} onChange={(event) => setNested("secondChance", { hours: Number(event.target.value) })} />
          </label>
        )}
      </Panel>

      <Panel className={own.section}>
        <h2>What applicants hand in</h2>
        <p className={common.muted}>Each field is checked when they hand in: a GitHub repository must be a github.com repo link, a live website must be https and not on GitHub. At least one must be required.</p>
        <ul className={own.rows}>
          {form.deliverables.map((item, index) => (
            <li key={index} className={own.deliverableRow}>
              <input aria-label={`Field ${index + 1} name`} value={item.label} maxLength={80} onChange={(event) => setRow("deliverables", index, { label: event.target.value })} placeholder="GitHub repository" />
              <select aria-label={`Field ${index + 1} kind`} value={item.type} onChange={(event) => setRow("deliverables", index, { type: event.target.value })}>
                {DELIVERABLE_TYPES.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
              </select>
              <input aria-label={`Field ${index + 1} hint`} value={item.hint || ""} maxLength={160} onChange={(event) => setRow("deliverables", index, { hint: event.target.value })} placeholder="Hint shown under the field (optional)" />
              <label className={own.inlineCheck}><input type="checkbox" checked={item.required !== false} onChange={(event) => setRow("deliverables", index, { required: event.target.checked })} /> Required</label>
              <RowTools index={index} count={form.deliverables.length} min={1} onMove={move("deliverables")} onRemove={remove("deliverables")} />
            </li>
          ))}
        </ul>
        {form.deliverables.length < 6 && <Button variant="secondary" onClick={() => set({ deliverables: [...form.deliverables, { id: "", label: "", type: "link", required: false, hint: "" }] })}><Plus size={14} /> Add a field</Button>}
      </Panel>

      <Panel className={own.section}>
        <h2>Before you hand in</h2>
        <p className={common.muted}>A self-check list shown beside the form. Ticking is just for the applicant; it isn’t saved.</p>
        <ul className={own.rows}>
          {form.checklist.map((item, index) => (
            <li key={index} className={own.simpleRow}>
              <input aria-label={`Checklist item ${index + 1}`} value={item} maxLength={160} onChange={(event) => setRow("checklist", index, event.target.value)} />
              <RowTools index={index} count={form.checklist.length} onMove={move("checklist")} onRemove={remove("checklist")} />
            </li>
          ))}
        </ul>
        {form.checklist.length < 12 && <Button variant="secondary" onClick={() => set({ checklist: [...form.checklist, ""] })}><Plus size={14} /> Add an item</Button>}
      </Panel>

      <Panel className={own.section}>
        <h2>How it’s scored</h2>
        <p className={common.muted}>Reviewers score each criterion from 1 to 5. Only staff see the scores.</p>
        <ul className={own.rows}>
          {form.criteria.map((item, index) => (
            <li key={index} className={own.simpleRow}>
              <input aria-label={`Criterion ${index + 1}`} value={item.label} maxLength={80} onChange={(event) => setRow("criteria", index, { label: event.target.value })} />
              <RowTools index={index} count={form.criteria.length} min={1} onMove={move("criteria")} onRemove={remove("criteria")} />
            </li>
          ))}
        </ul>
        {form.criteria.length < 10 && <Button variant="secondary" onClick={() => set({ criteria: [...form.criteria, { id: "", label: "" }] })}><Plus size={14} /> Add a criterion</Button>}
      </Panel>
      <div className={own.editorBar}>
        <span />
        <Button onClick={() => void save()} disabled={Boolean(busy) || (!dirty && Boolean(id))}><Save size={15} /> {busy === "save" ? "Saving…" : id ? "Save" : "Create assignment"}</Button>
      </div>
    </div>
  );
}
