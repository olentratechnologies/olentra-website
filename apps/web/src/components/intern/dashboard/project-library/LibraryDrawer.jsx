"use client";

import { useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ExternalLink, Sparkles } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, ConfirmDialog, Drawer, ErrorState, Pill, SkeletonRows } from "../kit";
import { Modal } from "../DashboardUI";
import { linkHost, statusLabel, statusTone } from "@/lib/intern/project-library-model.mjs";
import { hasStaffPermission } from "../staffAccess";
import LibraryEditor from "./LibraryEditor";
import { SkillChips } from "./parts";
import styles from "./project-library.module.css";

const planLink = ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}{linkHost(href) ? ` (${linkHost(href)})` : ""}</a>;

/** One library project: read it, approve (as is or edited) or reject it, edit, retire or restore it. */
export default function LibraryDrawer({ id, canManage, skillNames, onClose }) {
  const { commands, notify, data: snapshot, account } = useDashboard();
  // A project written for one intern's request can be approved and assigned to them in one step.
  const canAssign = canManage && hasStaffPermission(account, "tasks.manage");
  const query = useInternQuery("library.get", { id }, { enabled: Boolean(id) });
  const item = query.data;
  const [editing, setEditing] = useState(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const roleName = (programId) => snapshot?.programs?.find((program) => program.id === programId)?.name || programId;
  const named = (slugs = []) => slugs.map((slug) => ({ slug, name: skillNames.get(slug) || slug }));

  async function approveAndAssign(edits) {
    setBusy(true); setError("");
    const result = await commands.programCommand("projectRequest.approveAndAssign", { id: item.request.id, ...(edits ? { edits } : {}) });
    setBusy(false);
    if (!result.ok) { setError(result.error || "That didn't work. Try again."); return false; }
    if (!result.data.assigned) { setError(`Approved and added to the library, but not assigned: ${result.data.reason}`); await query.refresh(); return true; }
    notify(`Approved and assigning it to ${item.request.internName}. The project and its tasks appear in a moment.`);
    await query.refresh();
    return true;
  }
  const requested = item?.request && ["ready"].includes(item.request.status) && ["pending", "approved"].includes(item.status);

  async function run(method, params, done) {
    setBusy(true); setError("");
    const result = await commands.programCommand(method, params);
    setBusy(false);
    if (!result.ok) { setError(result.error || "That didn't work. Try again."); return false; }
    if (done) notify(done);
    await query.refresh();
    return true;
  }

  const footer = item && canManage && (
    <div className={styles.footer}>
      {requested && canAssign && <Button variant="primary" icon={Sparkles} onClick={() => approveAndAssign()} disabled={busy}>{item.status === "pending" ? "Approve and assign" : "Assign"} to {item.request.internName}</Button>}
      {item.status === "pending" && <>
        <p>{item.request ? `Written for ${item.request.internName}'s request. Approving alone adds it to the library without assigning it.` : "Approving adds it to the library. Nothing reaches interns until you assign it."}</p>
        <Button variant="ghost" onClick={() => setRejecting(true)} disabled={busy}>Reject…</Button>
        <Button onClick={() => setEditing("approve")} disabled={busy}>Edit, then approve</Button>
        <Button variant="primary" onClick={() => run("library.approve", { id }, "Approved and added to the library.")} disabled={busy}>Approve</Button>
      </>}
      {item.status === "approved" && <>
        <Button variant="ghost" onClick={() => setConfirmRetire(true)} disabled={busy}>Retire</Button>
        <Button onClick={() => setEditing("edit")} disabled={busy}>Edit</Button>
      </>}
      {item.status === "retired" && <Button onClick={() => run("library.restore", { id }, "Back in the library.")} disabled={busy}>Restore</Button>}
    </div>
  );

  return (
    <>
      <Drawer open onOpenChange={(open) => { if (!open) onClose(); }} width={640} title={item?.title || "Library project"}
        description={item ? `${item.programIds.map(roleName).join(", ")} · ${item.source.kind === "agent" ? `from ${item.source.keyLabel} · ${item.source.externalRef}` : `written by ${item.source.byName || "staff"}`}${item.revision > 1 ? ` · revision ${item.revision}` : ""}` : "Loading…"}
        header={item ? <Pill tone={statusTone(item.status)}>{statusLabel(item.status)}</Pill> : null} footer={footer}>
        {query.error && !item && <ErrorState message={query.error} onRetry={query.refresh} />}
        {!item && !query.error && <SkeletonRows rows={6} />}
        {item && <>
          {error && <p className={styles.error} role="alert">{error}</p>}
          {item.request && (
            <p className={styles.warnings}><span className={styles.requestBadge}><Sparkles size={12} aria-hidden="true" />Requested for {item.request.internName}</span> · {item.request.category} · {item.request.lengthDays} days. It stays in the library afterwards, so other interns can get it too.</p>
          )}
          {item.status === "rejected" && <section className={styles.section}><h3>Rejected by {item.reviewerName}</h3><p className={styles.lead}>{item.reason}</p></section>}
          <section className={styles.section}>
            <h3>About</h3>
            <p className={styles.lead}>{item.summary}</p>
            <div className={styles.meta}>
              {item.category && <Pill tone="neutral" dot={false}>{item.category}</Pill>}
              <Pill tone="neutral" dot={false}>{item.mode === "team" ? `Team of ${item.teamSize.min}–${item.teamSize.max}` : "One intern"}</Pill>
              <Pill tone="neutral" dot={false}>{item.durationDays} days</Pill>
              <Pill tone="neutral" dot={false}>{item.level}</Pill>
              <Pill tone="neutral" dot={false}>{item.schedules.map((schedule) => (schedule === "part_time" ? "Part-time" : "Full-time")).join(" + ")}</Pill>
              <Pill tone="neutral" dot={false}>Up to {item.maxPerBatch} per batch · used {item.timesAssigned}×</Pill>
              {item.scope === "test" && <Pill tone="warning">Test accounts</Pill>}
            </div>
          </section>
          <section className={styles.section}>
            <h3>Skills</h3>
            <SkillChips skills={named(item.skills.required)} kind="required" />
            {item.skills.nice?.length > 0 && <SkillChips skills={named(item.skills.nice)} />}
          </section>
          <section className={styles.section}>
            <h3>Tasks ({item.tasks.length})</h3>
            <ol className={styles.tasks}>
              {item.tasks.map((task, index) => (
                <li key={index}>
                  <div className={styles.taskHead}><span>{index + 1}. {task.title}</span><span className={styles.host}>Day {task.dayOffset}{task.required ? "" : " · optional"}</span></div>
                  <p className={styles.taskBody}>{task.description}</p>
                </li>
              ))}
            </ol>
          </section>
          {item.links?.length > 0 && (
            <section className={styles.section}>
              <h3>Links</h3>
              <ul className={styles.links}>{item.links.map((link) => <li key={link.url}><a href={link.url} target="_blank" rel="noopener noreferrer nofollow">{link.label} <ExternalLink size={12} aria-hidden="true" /></a> <span className={styles.host}>{linkHost(link.url)}</span></li>)}</ul>
            </section>
          )}
          {item.plan && <section className={styles.section}><h3>Plan</h3><div className={styles.plan}><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{ a: planLink, img: () => null }}>{item.plan}</Markdown></div></section>}
        </>}
      </Drawer>

      {editing && item && <LibraryEditor item={item} approveAfter={editing === "approve"} assignTo={requested && canAssign && editing === "approve" ? item.request : null} onClose={() => setEditing(null)} onSaved={() => query.refresh()} />}
      <ConfirmDialog open={confirmRetire} onOpenChange={setConfirmRetire} title="Retire this project?" confirmLabel="Retire" danger onConfirm={() => { setConfirmRetire(false); void run("library.retire", { id }, "Retired. It won't be suggested again."); }}>
        It stops being suggested. Projects already assigned from it are not affected, and you can restore it later.
      </ConfirmDialog>
      <Modal open={rejecting} onOpenChange={setRejecting} title="Reject this project" description="The agent sees your reason and uses it to plan better next time.">
        <form onSubmit={(event) => { event.preventDefault(); if (reason.trim().length >= 3) void run("library.reject", { id, reason: reason.trim() }, "Rejected. The agent will see your reason.").then((ok) => { if (ok) { setRejecting(false); setReason(""); } }); }} style={{ display: "grid", gap: "var(--ws-space-3)" }}>
          <label className={styles.field}>Reason<textarea rows={3} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="For example: too close to last month's project; make it smaller." /></label>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.footer}><Button variant="ghost" onClick={() => setRejecting(false)}>Cancel</Button><Button variant="danger" type="submit" disabled={busy || reason.trim().length < 3}>Reject</Button></div>
        </form>
      </Modal>
    </>
  );
}
