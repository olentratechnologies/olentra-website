"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, Check, CircleDashed, ExternalLink, Loader2, MinusCircle, X } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, ConfirmDialog, Drawer, ErrorState, Pill, SkeletonRows } from "../kit";
import { Modal } from "../DashboardUI";
import { TeamPicker } from "../projects/ProjectParts";
import { approvalSteps, approvalSummary, editForm, editProblems, editsFor, linkHost, rejectProblem, statusLabel, statusTone } from "@/lib/intern/agent-proposals-model.mjs";
import styles from "./agent-proposals.module.css";

const todayIst = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const STEP_ICONS = { done: Check, failed: AlertTriangle, waiting: CircleDashed, skipped: MinusCircle };
const planLink = ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}{linkHost(href) ? ` (${linkHost(href)})` : ""}</a>;

/** One proposal: read it, approve it (optionally with light edits) or reject it with a reason. */
export default function AgentProposalDrawer({ id, canDecide, admin, onClose }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("agentProposal.get", { id }, { enabled: Boolean(id) });
  const detail = query.data;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [names, setNames] = useState({});

  useEffect(() => { if (detail) { setForm(editForm(detail)); setEditing(false); setError(""); } }, [detail?.id, detail?.status]);
  // While the project and tasks are being created, look again every two seconds.
  const running = detail?.status === "approving" && !detail?.approval?.error;
  useEffect(() => { if (!running) return undefined; const timer = setInterval(() => { void query.refresh(); }, 2000); return () => clearInterval(timer); }, [running, query.refresh]);

  const today = todayIst();
  const problems = useMemo(() => (detail && form ? editProblems(detail, form, today) : []), [detail, form, today]);
  const summary = detail && form ? approvalSummary(detail, form) : null;
  const rememberPeople = useCallback((people) => setNames((current) => ({ ...current, ...Object.fromEntries(people.map((person) => [person.id, person.name])) })), []);

  async function run(method, params, done) {
    setBusy(true); setError("");
    const result = await commands.programCommand(method, params);
    setBusy(false);
    if (!result.ok) { setError(result.error || "That didn't work. Try again."); return false; }
    if (done) notify(done);
    await query.refresh();
    return true;
  }
  const approve = () => run("agentProposal.approve", { id, ...(editsFor(detail, form) ? { edits: editsFor(detail, form) } : {}) }, "Approved. Creating the project and tasks now.");
  async function reject() {
    if (await run("agentProposal.reject", { id, reason: reason.trim() }, "Rejected. The agent will see your reason.")) { setRejecting(false); setReason(""); }
  }

  const pending = detail?.status === "pending";
  const approval = detail?.approval;
  const steps = detail ? approvalSteps(detail) : [];
  // Once approved (or being approved), show what was actually created: the reviewer's edits, dropped tasks marked.
  const final = approval?.final || null;
  const finalTask = (index) => final?.tasks?.find((task) => task.index === index) || null;
  const footer = detail && (
    <div className={styles.footer}>
      {pending && canDecide && !editing && <>
        <p>Approving creates the project and tasks as you, and emails each intern their tasks.</p>
        <Button variant="ghost" onClick={() => { setRejecting(true); setError(""); }} disabled={busy}>Reject…</Button>
        <Button onClick={() => setEditing(true)} disabled={busy}>Edit, then approve</Button>
        <Button variant="primary" onClick={() => setConfirming(true)} disabled={busy || problems.length > 0}>Approve</Button>
      </>}
      {pending && canDecide && editing && <>
        <Button variant="ghost" onClick={() => { setEditing(false); setForm(editForm(detail)); }} disabled={busy}>Cancel edits</Button>
        <Button variant="primary" onClick={() => setConfirming(true)} disabled={busy || problems.length > 0}>Approve with edits</Button>
      </>}
      {detail.status === "approving" && approval?.error && <>
        {approval.mine && <Button onClick={() => run("agentProposal.retry", { id }, "Retrying.")} disabled={busy}>Retry</Button>}
        {admin && !approval.mine && <Button onClick={() => run("agentProposal.takeOver", { id }, "You took over this approval.")} disabled={busy}>Take over</Button>}
        {admin && approval.projectId && <Button onClick={() => run("agentProposal.finishWithout", { id }, "Finished without the remaining tasks.")} disabled={busy}>Finish without remaining tasks</Button>}
        {admin && !approval.projectId && <Button variant="ghost" onClick={() => run("agentProposal.release", { id }, "Returned to the queue.")} disabled={busy}>Return to queue</Button>}
      </>}
    </div>
  );

  return (
    <>
      <Drawer open onOpenChange={(open) => { if (!open) onClose(); }} width={640}
        title={detail?.title || "Proposal"}
        description={detail ? `${detail.programName} · from ${detail.keyLabel} · ${detail.externalRef}${detail.revision > 1 ? ` (revision ${detail.revision})` : ""}` : "Loading…"}
        header={detail ? <Pill tone={approval?.error ? "warning" : statusTone(detail.status)}>{approval?.error ? "Needs attention" : statusLabel(detail.status)}</Pill> : null}
        footer={footer}>
        {query.error && !detail && <ErrorState message={query.error} onRetry={query.refresh} />}
        {!detail && !query.error && <SkeletonRows rows={6} />}
        {detail && <>
          {error && <p className={styles.error} role="alert">{error}</p>}
          {detail.lastError && pending && <p className={styles.error} role="alert">{detail.lastError}</p>}
          {pending && detail.warnings?.length > 0 && (
            <div className={styles.warnings} role="alert">
              <strong>This can't be approved as it stands</strong>
              {detail.warnings.map((warning) => <p key={warning}>{warning}</p>)}
            </div>
          )}

          {detail.status === "approving" && (
            <section className={styles.section} aria-live="polite">
              <h3>{approval?.error ? "Approval stopped" : "Creating"}</h3>
              {approval?.error && <p className={styles.error}>{approval.error.message}{approval.mine ? "" : ` (approval started by ${approval.claimedByName})`}</p>}
              <ul className={styles.steps}>
                {steps.map((step) => {
                  const Icon = step.state === "waiting" && running ? Loader2 : STEP_ICONS[step.state];
                  return <li key={step.id} data-state={step.state}><Icon size={15} aria-hidden="true" className={step.state === "waiting" && running ? styles.spin : undefined} />{step.label}{step.state === "skipped" ? " (skipped)" : ""}</li>;
                })}
              </ul>
            </section>
          )}

          {detail.status === "rejected" && <section className={styles.section}><h3>Rejected by {detail.reviewerName}</h3><p className={styles.lead}>{detail.reason}</p></section>}
          {detail.status === "approved" && (
            <section className={styles.section}>
              <h3>Approved by {detail.reviewerName}</h3>
              {final && final.name !== detail.title && <p className={styles.lead}>Created as “{final.name}”, due {final.dueOn}.</p>}
              {detail.projectId && <p className={styles.lead}><a href={`/intern/dashboard/projects/${encodeURIComponent(detail.projectId)}`}>Open the project</a></p>}
            </section>
          )}

          {editing && form ? (
            <section className={styles.section} aria-label="Edit before approving">
              <h3>Edit before approving</h3>
              <label className={styles.field}>Project name<input value={form.name} maxLength={200} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
              <label className={styles.field}>Project due date<input type="date" value={form.dueOn} min={today} onChange={(event) => setForm({ ...form, dueOn: event.target.value })} /></label>
              {!detail.teamId && (
                <div className={styles.field}>
                  <span>Interns ({form.people.length})</span>
                  <ul className={styles.people}>
                    {form.people.map((personId) => (
                      <li key={personId}>{names[personId] || detail.people.find((person) => person.id === personId)?.name || personId}
                        <button type="button" aria-label={`Remove ${names[personId] || personId}`} onClick={() => setForm({ ...form, people: form.people.filter((other) => other !== personId) })} style={{ border: 0, background: "none", cursor: "pointer", padding: 0, display: "inline-flex" }}><X size={14} aria-hidden="true" /></button>
                      </li>
                    ))}
                  </ul>
                  <TeamPicker label={`Add interns (must be active in ${detail.programName})`} selected={form.people} onChange={(people) => setForm({ ...form, people })} onPeople={rememberPeople} />
                </div>
              )}
              <div className={styles.field}>
                <span>Tasks</span>
                {form.tasks.map((task, position) => (
                  <div key={task.index} className={styles.fieldRow}>
                    <input type="checkbox" className={styles.check} checked={task.include} aria-label={`Keep task ${task.index + 1}`}
                      onChange={(event) => setForm({ ...form, tasks: form.tasks.map((other, i) => (i === position ? { ...other, include: event.target.checked } : other)) })} />
                    <input type="text" value={task.title} maxLength={200} disabled={!task.include} aria-label={`Task ${task.index + 1} title`}
                      onChange={(event) => setForm({ ...form, tasks: form.tasks.map((other, i) => (i === position ? { ...other, title: event.target.value } : other)) })} />
                    <input type="date" value={task.dueOn} min={today} max={form.dueOn} disabled={!task.include} aria-label={`Task ${task.index + 1} due date`}
                      onChange={(event) => setForm({ ...form, tasks: form.tasks.map((other, i) => (i === position ? { ...other, dueOn: event.target.value } : other)) })} />
                  </div>
                ))}
              </div>
              {problems.length > 0 && <ul className={styles.problems} role="alert">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
              {summary && !problems.length && <p className={styles.summary}>{summary.text}</p>}
            </section>
          ) : <>
            <section className={styles.section}>
              <h3>About</h3>
              <p className={styles.lead}>{detail.description}</p>
              <div className={styles.meta}>
                {detail.category && <Pill tone="neutral" dot={false}>{detail.category}</Pill>}
                <Pill tone="neutral" dot={false}>Due {detail.dueOn}</Pill>
                {detail.scope === "test" && <Pill tone="warning">Test accounts</Pill>}
              </div>
            </section>
            <section className={styles.section}>
              <h3>{detail.team ? `Team ${detail.team.name}` : "Interns"} ({detail.people.length})</h3>
              <ul className={styles.people}>
                {detail.people.map((person) => <li key={person.id} data-inactive={person.active ? undefined : ""} title={person.active ? undefined : "No longer an active intern"}>{person.name}{person.batch ? <span className={styles.host}> · {person.batch}</span> : null}</li>)}
              </ul>
            </section>
            <section className={styles.section}>
              <h3>Tasks ({detail.tasks.length})</h3>
              <ol className={styles.tasks}>
                {detail.tasks.map((task, index) => {
                  const kept = !final || Boolean(finalTask(index)), shown = finalTask(index) || task;
                  return (
                    <li key={index} data-excluded={kept ? undefined : ""}>
                      <div className={styles.taskHead}><span>{index + 1}. {shown.title}</span><span className={styles.host}>{kept ? `Due ${shown.dueOn}${task.required ? "" : " · optional"}` : "Dropped before approval"}</span></div>
                      <p className={styles.taskBody}>{task.description}</p>
                    </li>
                  );
                })}
              </ol>
            </section>
          </>}

          {detail.links?.length > 0 && (
            <section className={styles.section}>
              <h3>Links</h3>
              <ul className={styles.links}>
                {detail.links.map((link) => <li key={link.url}><a href={link.url} target="_blank" rel="noopener noreferrer nofollow">{link.label} <ExternalLink size={12} aria-hidden="true" /></a> <span className={styles.host}>{link.host || linkHost(link.url)}{link.note ? ` · ${link.note}` : ""}</span></li>)}
              </ul>
            </section>
          )}
          {detail.plan && (
            <section className={styles.section}>
              <h3>Plan</h3>
              <div className={styles.plan}><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{ a: planLink, img: () => null }}>{detail.plan}</Markdown></div>
            </section>
          )}
        </>}
      </Drawer>

      <ConfirmDialog open={confirming} onOpenChange={setConfirming} title={editing ? "Approve with your edits?" : "Approve this proposal?"} confirmLabel="Approve"
        onConfirm={() => { setConfirming(false); void approve(); }}>
        {summary?.text} {detail?.scope === "test" ? "Only test accounts are involved." : "Interns are notified straight away."}
      </ConfirmDialog>

      <Modal open={rejecting} onOpenChange={setRejecting} title="Reject this proposal" description="The agent sees your reason and uses it to plan better next time.">
        <form onSubmit={(event) => { event.preventDefault(); if (!rejectProblem(reason)) void reject(); }} style={{ display: "grid", gap: "var(--ws-space-3)" }}>
          <label className={styles.field}>Reason
            <textarea rows={3} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="For example: too close to last month's project; make it smaller." />
          </label>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.footer}>
            <Button variant="ghost" onClick={() => setRejecting(false)}>Cancel</Button>
            <Button variant="danger" type="submit" disabled={busy || Boolean(rejectProblem(reason))}>Reject</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
