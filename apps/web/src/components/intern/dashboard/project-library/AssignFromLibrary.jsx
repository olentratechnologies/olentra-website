"use client";

import { useState } from "react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, SkeletonRows } from "../kit";
import { Modal } from "../DashboardUI";
import { Reasons, ScorePill } from "./parts";
import styles from "./project-library.module.css";

/** From an intern's page: their best library projects, with reasons, and one click to assign. */
export default function AssignFromLibrary({ application, onClose }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("assignment.suggest", { applicationId: application.id, filter: "all", pageSize: 1 });
  const row = query.data?.items?.[0];
  const options = row ? [row.suggestion, ...(row.alternatives || [])].filter(Boolean) : [];
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choice = options.find((option) => option.libraryId === picked) || options[0];

  async function assign() {
    if (!choice) return;
    setBusy(true); setError("");
    const result = await commands.programCommand("assignment.approve", { items: [{ libraryId: choice.libraryId, applicationIds: [application.id] }] });
    setBusy(false);
    const skipped = result.ok ? result.data.results.find((item) => item.status === "skipped") : null;
    if (!result.ok || skipped) { setError(result.error || skipped?.reason || "It couldn't be assigned."); return; }
    notify(`Assigning "${choice.title}". The project and its tasks appear in a moment.`);
    onClose();
  }

  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title="Assign from the library" description={`The library projects that suit ${application.name || "this intern"} best, by skills, workload and time left.`}>
      <div className={styles.editor}>
        {!query.data && !query.error && <SkeletonRows rows={3} />}
        {query.error && <p className={styles.error} role="alert">{query.error}</p>}
        {query.data && !options.length && <p className={styles.noMatch}>{row?.noMatch || "This intern isn't an active intern in a role with library projects."}</p>}
        {options.length > 0 && (
          <div role="radiogroup" aria-label="Library projects" style={{ display: "grid", gap: "var(--ws-space-2)" }}>
            {options.map((option) => (
              <label key={option.libraryId} className={styles.taskEditor} style={{ cursor: "pointer" }}>
                <span className={styles.suggestionHead}>
                  <input type="radio" name="library-choice" className={styles.check} checked={choice?.libraryId === option.libraryId} onChange={() => setPicked(option.libraryId)} />
                  <ScorePill score={option.score} /> {option.title}
                </span>
                <Reasons reasons={option.reasons} limit={6} />
                <span className={styles.host}>{option.dates.start} → {option.dates.dueOn}{option.dates.shortened ? " · shortened to fit" : ""} · {option.dates.taskDue.length} tasks</span>
              </label>
            ))}
          </div>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.footer}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={assign} disabled={busy || !choice}>Assign</Button>
        </div>
      </div>
    </Modal>
  );
}
