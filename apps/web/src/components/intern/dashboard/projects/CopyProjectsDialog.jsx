"use client";

import { useState } from "react";
import { AlertTriangle, Copy } from "lucide-react";
import { useInternship } from "../../InternshipProvider";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { Button, Modal } from "../DashboardUI";
import { SearchField, Skeleton } from "../kit";
import { COPY_LIMIT, copySources, namesIn, projectCount, projectNameKey, sourceParams } from "@/lib/intern/project-copy.mjs";
import common from "../pages.module.css";
import styles from "./copy-projects.module.css";

const PAGE = 100;
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10); // India's day, like every due date

/**
 * Copies projects from another batch into the one on screen. Only the project comes along (name,
 * description, plan, role and settings); its interns, teams, links, tasks and submissions stay behind,
 * so nobody is emailed until interns are added.
 */
export default function CopyProjectsDialog({ batch, batches, onClose, onCopied }) {
  const { commands, notify } = useInternship();
  const sources = copySources(batches, batch);
  const [source, setSource] = useState(sources[0].value);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState(() => new Map()); // id → name, kept while searching
  const [dueOn, setDueOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null); // shown when something was skipped
  const term = useInternSearch(search);
  const list = useInternQuery("project.list", { ...sourceParams(source), search: term, status: "all", page: 1, pageSize: PAGE, sortField: "name", sortDirection: "asc" });
  const here = useInternQuery("project.list", { batch, status: "all", page: 1, pageSize: PAGE });
  const ready = Boolean(list.data && here.data), failed = (list.error && !list.data) || (here.error && !here.data);
  const taken = namesIn(here.data?.items);
  const items = list.data?.items || [];
  const open = items.filter((project) => !taken.has(projectNameKey(project.name)));
  const allPicked = open.length > 0 && open.every((project) => picked.has(project.id));
  const count = picked.size, from = sources.find((item) => item.value === source)?.label;

  function toggle(projects, on) {
    setPicked((current) => {
      const next = new Map(current);
      for (const project of projects) if (on) next.set(project.id, project.name); else next.delete(project.id);
      return next;
    });
    setError("");
  }
  async function copy(event) {
    event.preventDefault();
    if (busy) return;
    if (!count) { setError("Choose at least one project."); return; }
    if (count > COPY_LIMIT) { setError(`Copy up to ${COPY_LIMIT} projects at a time.`); return; }
    if (!dueOn) { setError("Choose a due date for the copies."); return; }
    setBusy(true); setError("");
    const sent = await commands.copyProjects([...picked.keys()], batch, dueOn);
    setBusy(false);
    if (!sent.ok) { setError(typeof sent.error === "string" && sent.error ? sent.error : "The projects couldn’t be copied. Please try again."); return; }
    const { copied, skipped } = sent.data;
    if (copied.length) onCopied();
    if (skipped.length) { setResult({ copied, skipped: skipped.map((item) => ({ ...item, name: item.name || picked.get(item.projectId) || "A project" })) }); return; }
    notify(`${projectCount(copied.length)} copied to ${batch}. Add interns when you’re ready.`);
    onClose();
  }

  if (result) return <Modal open className={styles.dialog} onOpenChange={(value) => { if (!value) onClose(); }} title="Copy finished" description={result.copied.length ? `${projectCount(result.copied.length)} copied to ${batch}.` : "Nothing was copied."}>
    <section className={styles.skipped}>
      <h3>{result.skipped.length} skipped</h3>
      <ul>{result.skipped.map((item) => <li key={item.projectId}><strong>{item.name}</strong> {item.reason}</li>)}</ul>
    </section>
    <div className={styles.actions}><Button onClick={onClose}>Done</Button></div>
  </Modal>;

  return <Modal open className={styles.dialog} onOpenChange={(value) => { if (!value && !busy) onClose(); }} title={`Copy projects to ${batch}`}
    onEscapeKeyDown={(event) => { if (event.target?.type === "search" && event.target.value) event.preventDefault(); /* clears the search instead of closing */ }}
    description="Only the project is copied: its name, description, plan, role and settings. Interns, teams, links, tasks and submissions are not.">
    <form onSubmit={copy} className={styles.form}>
      <div className={styles.controls}>
        <label className={common.field}>Copy from
          <select value={source} disabled={busy} onChange={(event) => { setSource(event.target.value); setPicked(new Map()); setSearch(""); setError(""); }}>
            {sources.map((item) => <option key={item.value || "none"} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className={common.field}>Due date for the copies
          <input type="date" value={dueOn} min={today()} disabled={busy} onChange={(event) => { setDueOn(event.target.value); setError(""); }} />
        </label>
      </div>
      {/* Enter in the search box must not start the copy. */}
      <div onKeyDown={(event) => { if (event.key === "Enter" && event.target.type === "search") event.preventDefault(); }}>
        <SearchField value={search} onChange={setSearch} placeholder="Search projects…" label={`Search projects in ${from}`} />
      </div>
      {open.length > 0 && <label className={styles.all}>
        <input type="checkbox" checked={allPicked} disabled={busy} ref={(box) => { if (box) box.indeterminate = !allPicked && open.some((project) => picked.has(project.id)); }} onChange={() => toggle(open, !allPicked)} />
        Select all ({open.length})
        <span role="status">{count ? `${count} selected` : ""}</span>
      </label>}
      {failed ? <p className={styles.empty} role="alert">The projects couldn’t load. <button type="button" onClick={() => { list.refresh(); here.refresh(); }}>Try again</button></p>
        : !ready ? <div className={styles.list} aria-hidden="true">{Array.from({ length: 3 }, (_, index) => <Skeleton key={index} height={62} radius={12} />)}</div>
          : !items.length ? <p className={styles.empty}>{term ? "No projects match this search." : source ? `${from} has no projects.` : "Every project belongs to a batch."}</p>
            : <ul className={styles.list} aria-label={`Projects in ${from}`}>
              {items.map((project) => {
                const already = taken.has(projectNameKey(project.name));
                return <li key={project.id}><label data-disabled={already || undefined}>
                  <input type="checkbox" checked={picked.has(project.id)} disabled={already || busy} onChange={(event) => toggle([project], event.target.checked)} />
                  <span>
                    <strong>{project.name}</strong>
                    {project.description && <small className={styles.about}>{project.description}</small>}
                    <small>{[project.program, project.hasPlan ? "Has a plan" : "No plan", already ? `Already in ${batch}` : ""].filter(Boolean).join(" · ")}</small>
                  </span>
                </label></li>;
              })}
            </ul>}
      {list.data?.total > PAGE && <p className={styles.note}>Showing the first {PAGE} of {list.data.total}. Search to find the others.</p>}
      {error && <p className={styles.error} role="alert"><AlertTriangle size={14} aria-hidden="true" /> {error}</p>}
      <div className={styles.actions}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || !count}><Copy size={15} aria-hidden="true" /> {busy ? "Copying…" : count ? `Copy ${projectCount(count)}` : "Copy projects"}</Button>
      </div>
    </form>
  </Modal>;
}
