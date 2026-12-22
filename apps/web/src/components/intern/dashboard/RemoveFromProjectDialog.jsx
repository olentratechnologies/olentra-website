"use client";

import { useState } from "react";
import { AlertTriangle, Archive, Github, Trash2, Users, UsersRound } from "lucide-react";
import { useInternship } from "../InternshipProvider";
import { useInternQuery } from "../useInternQuery";
import { Button, Modal } from "./DashboardUI";
import { internProgress, removalSummary, workLabel } from "@/lib/intern/project-membership.mjs";
import styles from "./remove-from-project.module.css";

const firstName = name => String(name || "this intern").split(/\s+/)[0];

/**
 * Takes one intern off one project. Only their own tasks, submissions and access change;
 * the project, its plan and everyone else on it stay as they are.
 */
export default function RemoveFromProjectDialog({ project, member, teamName = "", canReadTasks = true, canDeleteTasks = true, onClose, onRemoved }) {
  const { commands, notify } = useInternship();
  const first = firstName(member.name);
  const countLabel = workLabel(project), whole = project.handIn === "project";
  const counts = useInternQuery("task.list", { projectId: project.id, applicationId: member.id, kind: "work", page: 1, pageSize: 1 }, { enabled: canReadTasks });
  const known = canReadTasks && Boolean(counts.data);
  const progress = internProgress(counts.data?.counts?.statuses, counts.data?.total);
  const [work, setWork] = useState("keepApproved");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const summary = removalSummary(counts.data?.counts?.statuses, counts.data?.total, work);
  const lastMember = (project.team || []).length <= 1;
  const hasRepository = (project.links || []).some(link => link.kind === "repository");
  // Deleting tasks needs task permission too; keeping approved work with nothing unfinished doesn't.
  const blocked = known && summary.deleted > 0 && !canDeleteTasks;

  async function remove() {
    if (busy || blocked) return;
    setBusy(true); setError("");
    try {
      const result = await commands.removeProjectMember(project.id, member.id, work);
      if (!result.ok) { setError(result.error || "They couldn’t be removed. Try again."); return; }
      const { deletedTasks = 0, keptTasks = 0 } = result.data || {};
      const parts = [deletedTasks ? `Deleted ${countLabel(deletedTasks)}.` : "", keptTasks ? `Kept ${countLabel(keptTasks)} of approved work.` : ""].filter(Boolean);
      notify?.(`Removed ${first} from ${project.name}.${parts.length ? ` ${parts.join(" ")}` : ""}`);
      onRemoved?.(result.data);
      onClose();
    } finally { setBusy(false); }
  }

  return <Modal open className={styles.dialog} onOpenChange={open => { if (!open && !busy) onClose(); }}
    title={`Remove ${first} from ${project.name}?`}
    description={`Only ${first}’s own work and access change. The project and everyone else on it stay as they are.`}>
    <div className={styles.body}>
      <section className={styles.counts} aria-label={`${first}’s tasks on this project`}>
        {!canReadTasks ? <p className={styles.muted}>You can’t see tasks, so the counts aren’t shown. Their unfinished tasks are deleted unless you choose otherwise.</p>
          : !known ? <p className={styles.muted} role="status">Counting {first}’s tasks…</p>
            : progress.total ? <>
              <span className={styles.count} data-tone="green"><strong>{progress.approved}</strong> approved</span>
              <span className={styles.count} data-tone="amber"><strong>{progress.open}</strong> unfinished</span>
              <span className={styles.countNote}>{countLabel(progress.total)} on this project</span>
            </> : <p className={styles.muted}>{first} has {whole ? "submitted nothing" : "no tasks"} on this project, so nothing is deleted.</p>}
      </section>

      {(!known || progress.total > 0) && <fieldset className={styles.choices} disabled={busy}>
        <legend>What happens to {first}’s work here</legend>
        <label className={styles.choice} data-checked={work === "keepApproved"}>
          <input type="radio" name="remove-work" value="keepApproved" checked={work === "keepApproved"} onChange={() => setWork("keepApproved")} />
          <span className={styles.choiceIcon} aria-hidden="true"><Archive size={16} /></span>
          <span>
            <strong>Keep their approved work</strong>
            <small>{known
              ? `${progress.open ? `Deletes ${countLabel(progress.open)} that ${progress.open === 1 ? "isn’t" : "aren’t"} approved, with ${progress.open === 1 ? "its" : "their"} submissions.` : "Nothing is deleted."} ${progress.approved ? `Keeps ${countLabel(progress.approved)} approved as their record.` : ""}`
              : "Deletes their unfinished tasks and those submissions. Approved tasks stay as their record."}</small>
          </span>
        </label>
        <label className={styles.choice} data-checked={work === "deleteAll"} data-danger="true">
          <input type="radio" name="remove-work" value="deleteAll" checked={work === "deleteAll"} onChange={() => setWork("deleteAll")} />
          <span className={styles.choiceIcon} aria-hidden="true"><Trash2 size={16} /></span>
          <span>
            <strong>Delete all their work on this project</strong>
            <small>{known ? `Deletes ${progress.total === 1 ? `${countLabel(1)} and its` : `all ${countLabel(progress.total)} and their`} submissions, including approved work.` : "Deletes every task and submission they have on this project."}</small>
          </span>
        </label>
      </fieldset>}

      <ul className={styles.notes}>
        <li><Users size={14} aria-hidden="true" /> Other interns on this project aren’t affected.</li>
        {hasRepository && <li><Github size={14} aria-hidden="true" /> {first}’s access to this project’s repositories ends within a few minutes.</li>}
        {teamName && <li><UsersRound size={14} aria-hidden="true" /> {first} joined through {teamName}. They leave this project only and stay in the team.</li>}
        {lastMember && <li><Archive size={14} aria-hidden="true" /> {first} is the only intern on it. The project stays on the Projects page with no team.</li>}
      </ul>

      {blocked && <p className={styles.warning} role="alert"><AlertTriangle size={14} aria-hidden="true" /> Removing {first} deletes {countLabel(summary.deleted)}, which needs permission to manage tasks. Ask an admin, or keep their approved work if nothing is unfinished.</p>}
      {error && <p className={styles.warning} role="alert"><AlertTriangle size={14} aria-hidden="true" /> {error}</p>}

      <div className={styles.actions}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant="danger" disabled={busy || blocked} onClick={remove}>{busy ? "Removing…" : known && summary.deleted ? `Remove ${first} and delete ${countLabel(summary.deleted)}` : `Remove ${first}`}</Button>
      </div>
    </div>
  </Modal>;
}
