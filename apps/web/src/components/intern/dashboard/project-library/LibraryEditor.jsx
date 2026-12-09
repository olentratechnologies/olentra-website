"use client";

import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, IconButton } from "../kit";
import { Modal } from "../DashboardUI";
import { formProblems, formToItem, libraryForm } from "@/lib/intern/project-library-model.mjs";
import styles from "./project-library.module.css";

function SkillPicker({ label, value, onChange, skills }) {
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const shown = skills.filter((skill) => value.includes(skill.slug) || !term || skill.name.toLowerCase().includes(term) || skill.aliases.some((alias) => alias.toLowerCase().includes(term))).slice(0, 60);
  return (
    <div className={`${styles.field} ${styles.skillPicker}`}>
      <span>{label} ({value.length})</span>
      <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find a skill…" aria-label={`Find ${label.toLowerCase()}`} />
      <div className={styles.skillOptions}>
        {shown.map((skill) => {
          const on = value.includes(skill.slug);
          return <button key={skill.slug} type="button" className={styles.skillOption} aria-pressed={on} onClick={() => onChange(on ? value.filter((slug) => slug !== skill.slug) : [...value, skill.slug])}>{skill.name}</button>;
        })}
      </div>
    </div>
  );
}

/**
 * Write or edit a library project. Used to add staff-written projects, to edit approved ones (a new
 * revision; assignments already made keep their copy) and to edit an agent's project before approving.
 */
export default function LibraryEditor({ item, approveAfter = false, assignTo = null, onClose, onSaved }) {
  const { commands, notify, data: snapshot } = useDashboard();
  const skillsQuery = useInternQuery("skill.list", {});
  const [form, setForm] = useState(() => libraryForm(item));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const roles = (snapshot?.programs || []).filter((program) => program.status !== "archived");
  const skills = useMemo(() => (skillsQuery.data?.items || []).filter((skill) => skill.active && (!skill.programIds.length || !form.programIds.length || skill.programIds.some((id) => form.programIds.includes(id)))), [skillsQuery.data, form.programIds]);
  const problems = formProblems(form);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  const setTask = (index, patch) => set({ tasks: form.tasks.map((task, i) => (i === index ? { ...task, ...patch } : task)) });

  async function save(event) {
    event.preventDefault();
    if (problems.length) return;
    setBusy(true); setError("");
    const saved = await commands.programCommand("library.save", { ...(item?.id ? { id: item.id } : {}), item: formToItem(form) });
    if (!saved.ok) { setBusy(false); setError(saved.error || "The project couldn't be saved."); return; }
    // A project written for one intern's request: approve it and assign it to them in one step.
    if (approveAfter && assignTo) {
      const done = await commands.programCommand("projectRequest.approveAndAssign", { id: assignTo.id });
      if (!done.ok) { setBusy(false); setError(done.error || "Saved, but it couldn't be approved."); return; }
      setBusy(false);
      notify(done.data.assigned ? `Saved, approved and assigning it to ${assignTo.internName}.` : `Saved and approved, but not assigned: ${done.data.reason}`);
      onSaved?.(saved.data);
      onClose();
      return;
    }
    if (approveAfter) {
      const approved = await commands.programCommand("library.approve", { id: saved.data.id });
      if (!approved.ok) { setBusy(false); setError(approved.error || "Saved, but it couldn't be approved."); return; }
    }
    setBusy(false);
    notify(approveAfter ? "Saved and approved." : item?.id ? "Saved." : "Added to the library.");
    onSaved?.(saved.data);
    onClose();
  }

  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={item?.id ? (approveAfter ? (assignTo ? `Edit, then approve and assign to ${assignTo.internName}` : "Edit, then approve") : "Edit library project") : "Add a library project"}
      description="Tasks are due a number of days after the project starts, so the project fits any intern who gets it later.">
      <form className={styles.editor} onSubmit={save}>
        <label className={styles.field}>Title<input value={form.title} maxLength={200} onChange={(event) => set({ title: event.target.value })} /></label>
        <label className={styles.field}>Summary<textarea rows={3} maxLength={5000} value={form.summary} onChange={(event) => set({ summary: event.target.value })} placeholder="What interns build, why it matters to Olentra, and what they deliver." /></label>
        <div className={`${styles.field} ${styles.checks}`} role="group" aria-label="Internship roles">
          <span style={{ width: "100%" }}>Internship roles</span>
          {roles.map((role) => (
            <label key={role.id}><input type="checkbox" className={styles.check} checked={form.programIds.includes(role.id)} onChange={(event) => set({ programIds: event.target.checked ? [...form.programIds, role.id] : form.programIds.filter((id) => id !== role.id) })} />{role.name}</label>
          ))}
        </div>
        <SkillPicker label="Required skills" value={form.required} onChange={(required) => set({ required })} skills={skills} />
        <SkillPicker label="Nice to have" value={form.nice} onChange={(nice) => set({ nice })} skills={skills.filter((skill) => !form.required.includes(skill.slug))} />
        <div className={styles.editorRow}>
          <label className={styles.field}>Level<select value={form.level} onChange={(event) => set({ level: event.target.value })}><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Advanced</option></select></label>
          <label className={styles.field}>Who<select value={form.mode} onChange={(event) => set({ mode: event.target.value })}><option value="solo">One intern</option><option value="team">A team</option></select></label>
          {form.mode === "team" && <label className={styles.field}>Team size<span style={{ display: "flex", gap: 6 }}><input type="number" min={2} max={8} value={form.teamMin} onChange={(event) => set({ teamMin: event.target.value })} aria-label="Smallest team" /><input type="number" min={2} max={8} value={form.teamMax} onChange={(event) => set({ teamMax: event.target.value })} aria-label="Largest team" /></span></label>}
          <label className={styles.field}>Duration (days)<input type="number" min={7} max={120} value={form.durationDays} onChange={(event) => set({ durationDays: event.target.value })} /></label>
          <label className={styles.field}>Per batch, at most<input type="number" min={1} max={50} value={form.maxPerBatch} onChange={(event) => set({ maxPerBatch: event.target.value })} /></label>
        </div>
        <div className={`${styles.field} ${styles.checks}`} role="group" aria-label="Schedules">
          <span style={{ width: "100%" }}>Suits</span>
          {[["full_time", "Full-time"], ["part_time", "Part-time"]].map(([value, label]) => (
            <label key={value}><input type="checkbox" className={styles.check} checked={form.schedules.includes(value)} onChange={(event) => set({ schedules: event.target.checked ? [...form.schedules, value] : form.schedules.filter((item) => item !== value) })} />{label}</label>
          ))}
        </div>
        <div className={styles.field}>
          <span>Tasks</span>
          {form.tasks.map((task, index) => (
            <div key={index} className={styles.taskEditor}>
              <div className={styles.taskEditorHead}>
                <input value={task.title} maxLength={200} placeholder={`Task ${index + 1}`} aria-label={`Task ${index + 1} title`} onChange={(event) => setTask(index, { title: event.target.value })} />
                <label className={styles.checks} style={{ fontSize: "var(--ws-text-xs)" }}>Day<input type="number" min={1} max={form.durationDays} value={task.dayOffset} aria-label={`Task ${index + 1} due day`} onChange={(event) => setTask(index, { dayOffset: event.target.value })} style={{ width: 64 }} /></label>
                <label className={styles.checks} style={{ fontSize: "var(--ws-text-xs)" }}><input type="checkbox" className={styles.check} checked={task.required} onChange={(event) => setTask(index, { required: event.target.checked })} />Required</label>
                <IconButton label={`Remove task ${index + 1}`} icon={Trash2} size="sm" disabled={form.tasks.length === 1} onClick={() => set({ tasks: form.tasks.filter((_, i) => i !== index) })} />
              </div>
              <textarea rows={2} maxLength={5000} value={task.description} placeholder="What to do, what to hand in, how it's reviewed." aria-label={`Task ${index + 1} description`} onChange={(event) => setTask(index, { description: event.target.value })} />
            </div>
          ))}
          <Button icon={Plus} onClick={() => set({ tasks: [...form.tasks, { title: "", description: "", dayOffset: Math.min(Number(form.durationDays) || 7, (form.tasks.at(-1)?.dayOffset || 0) + 7), required: true }] })} disabled={form.tasks.length >= 20}>Add task</Button>
        </div>
        <label className={styles.field}>Plan (Markdown, optional)<textarea rows={5} value={form.plan} onChange={(event) => set({ plan: event.target.value })} /></label>
        <label className={styles.field}>Category (optional)<input value={form.category} maxLength={60} onChange={(event) => set({ category: event.target.value })} /></label>
        {problems.length > 0 && <ul className={styles.problems}>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.footer}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy || problems.length > 0}>{approveAfter ? "Save and approve" : item?.id ? "Save" : "Add to library"}</Button>
        </div>
      </form>
    </Modal>
  );
}
