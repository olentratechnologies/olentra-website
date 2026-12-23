"use client";

import { useState } from "react";
import { AlertTriangle, Check, MessageSquareText } from "lucide-react";
import { useInternship } from "../InternshipProvider";
import { Button, Modal, formatDate } from "./DashboardUI";
import { runBulkReview } from "@/lib/intern/project-work.mjs";
import styles from "./project-submissions.module.css";

const interns = (count) => `${count} intern${count === 1 ? "" : "s"}`;
const projects = (count) => `${count} project${count === 1 ? "" : "s"}`;
const emailed = (count) => `${count === 1 ? "They’re" : "Each intern is"} being emailed about it.`;
const nameOf = (task) => task?.application?.name || "An intern";

/**
 * Reviews several whole-project submissions with one decision and one message. `waiting` is everyone
 * waiting for a review (nothing hides the bar), `picked` the ticked ones, and `replaced` those ticked
 * before the intern sent a newer version, which have to be ticked again.
 */
export default function ProjectBulkReview({ waiting, picked, replaced, onTicked, onReviewed }) {
  const { account } = useInternship();
  const [review, setReview] = useState(null); // { decision, tasks }, fixed when the dialog opens
  const all = waiting?.items || [], count = picked.length, everyone = count > 0 && count === all.length;
  const versions = (tasks) => new Map(tasks.map((task) => [task.id, task.submissionVersion]));

  // The dialog stays open when nothing is left waiting, so whoever was skipped can still be read.
  return <>
    {all.length > 0 && <div className={styles.bulk} role="group" aria-label="Review several submissions">
      <label>
        <input type="checkbox" className={styles.tick} checked={everyone} ref={(box) => { if (box) box.indeterminate = count > 0 && !everyone; }} onChange={() => onTicked(everyone ? new Map() : versions(all))} />
        {waiting.total > all.length ? `Select the first ${all.length} of ${waiting.total} waiting` : `Select all waiting (${all.length})`}
      </label>
      <span className={styles.bulkCount} role="status">{count ? `${count} selected` : ""}</span>
      <div className={styles.bulkActions}>
        <Button variant="secondary" disabled={!count} onClick={() => setReview({ decision: "Changes requested", tasks: picked })}><MessageSquareText size={14} aria-hidden="true" /> Request changes</Button>
        {account?.staffRole === "admin" && <Button disabled={!count} onClick={() => setReview({ decision: "Approved", tasks: picked })}><Check size={14} aria-hidden="true" /> Approve selected</Button>}
      </div>
      {replaced.length > 0 && <p className={styles.bulkNote} role="status"><AlertTriangle size={14} aria-hidden="true" /> {replaced.length === 1 ? `${nameOf(replaced[0])} sent a newer version, so it’s` : `${interns(replaced.length)} sent newer versions, so they’re`} no longer selected. Look first, then select again.</p>}
    </div>}
    {review && <ReviewDialog {...review} onClose={() => setReview(null)} onReviewed={(done) => { onTicked((current) => new Map([...current].filter(([id]) => !done.has(id)))); onReviewed(); }} />}
  </>;
}

function ReviewDialog({ decision, tasks, onClose, onReviewed }) {
  const { commands, notify } = useInternship();
  const approving = decision === "Approved";
  const [left, setLeft] = useState(tasks);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null); // { reviewed, skipped }, shown when someone was skipped
  const [done, setDone] = useState(0);
  const busy = progress !== null, count = left.length;
  const outcome = (total) => (approving ? `${projects(total)} approved.` : `Changes requested from ${interns(total)}.`);

  async function send(event) {
    event.preventDefault();
    if (busy || (!approving && !message.trim())) return;
    setProgress(0); setError("");
    const sent = await runBulkReview(left, (items) => commands.reviewSubmissions(items, { decision, feedback: message.trim() }), setProgress);
    const total = done + sent.reviewed.length, handled = new Set([...sent.reviewed, ...sent.skipped.map((item) => item.taskId)]);
    const skipped = [...(result?.skipped || []), ...sent.skipped.map((item) => ({ ...item, name: nameOf(left.find((task) => task.id === item.taskId)) }))];
    setProgress(null);
    setDone(total);
    onReviewed(handled);
    if (sent.error) { setLeft(left.filter((task) => !handled.has(task.id))); setResult(skipped.length ? { skipped } : null); setError(`${total ? `${outcome(total)} Then it stopped: ` : ""}${sent.error}`); return; }
    if (skipped.length) { setLeft([]); setResult({ skipped }); return; }
    notify(`${outcome(total)} ${emailed(total)}`);
    onClose();
  }

  const finished = !left.length;
  return <Modal open className={styles.dialog} onOpenChange={(open) => { if (!open && !busy) onClose(); }}
    title={finished ? "Review finished" : approving ? `Approve ${projects(count)}?` : `Ask ${interns(count)} for changes?`}
    description={finished ? (done ? `${outcome(done)} ${emailed(done)}` : "Nothing was changed.")
      : approving ? `${count === 1 ? "The intern is" : "Each intern is"} emailed about it. An approval can’t be undone.`
        : `${count === 1 ? "The intern is" : "Each intern is"} emailed your feedback and can submit again.`}>
    {result && <section className={styles.skipped}>
      <h3>{result.skipped.length} skipped</h3>
      <ul>{result.skipped.map((item) => <li key={item.taskId}><strong>{item.name}</strong> {item.reason}</li>)}</ul>
    </section>}
    {finished ? <div className={styles.dialogActions}><Button onClick={onClose}>Done</Button></div> : <form className={styles.dialogForm} onSubmit={send}>
      <ul className={styles.people} aria-label="Selected submissions" tabIndex={0}>
        {left.map((task) => <li key={task.id}><strong>{nameOf(task)}</strong><span>{task.submittedOn ? `Submitted ${formatDate(task.submittedOn)}` : ""}{task.submissionVersion > 1 ? ` · version ${task.submissionVersion}` : ""}{task.submittedLate ? " · late" : ""}</span></li>)}
      </ul>
      <label>{approving ? "Note (optional)" : "What needs to change"}
        <textarea rows={4} maxLength={3000} required={!approving} disabled={busy} value={message} onChange={(event) => setMessage(event.target.value)} aria-describedby="bulk-review-help" />
      </label>
      <p id="bulk-review-help">{count === 1 ? "It’s included in their email." : `The same message goes to all ${count}. To write to one person, use Review on their row.`}</p>
      {error && <p className={styles.dialogError} role="alert"><AlertTriangle size={14} aria-hidden="true" /> {error}</p>}
      <div className={styles.dialogActions}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || (!approving && !message.trim())}>{busy ? `Sending… ${progress} of ${count}` : approving ? `Approve ${count}` : `Send to ${interns(count)}`}</Button>
      </div>
    </form>}
  </Modal>;
}
