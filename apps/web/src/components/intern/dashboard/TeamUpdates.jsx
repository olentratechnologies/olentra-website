"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button, Modal, Panel, StatusBadge, formatDate } from "./DashboardUI";
import common from "./pages.module.css";
import styles from "./teams.module.css";

const MILESTONE_STATUSES = ["Planned", "In progress", "Completed"];

export default function TeamUpdates({ team, editable, run, busy }) {
  const [editor, setEditor] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const announcements = team.announcements || [];
  const milestones = team.milestones || [];
  const closeEditor = () => setEditor(null);

  async function removeUpdate() {
    const { kind, item } = deleting;
    const removed = kind === "announcement"
      ? await run("team.announcement.delete", { announcementId: item.id }, "Announcement deleted.")
      : await run("team.milestone.delete", { milestoneId: item.id }, "Milestone deleted.");
    if (removed) setDeleting(null);
  }

  return <div className={styles.stack}>
    <Panel aria-labelledby="team-announcements-heading">
      <div className={styles.panelRow}>
        <h2 id="team-announcements-heading" className={styles.panelHeading}>Announcements</h2>
        {editable && <Button variant="secondary" disabled={busy} onClick={() => setEditor({ kind: "announcement" })}><Plus size={14} aria-hidden="true" /> New announcement</Button>}
      </div>
      {announcements.length ? <ul className={styles.memberRows}>
        {announcements.map(item => <li className={styles.updateRow} key={item.id}>
          <div className={styles.personText}>
            <strong>{item.title}{item.pinned && <span className={styles.leadBadge}>Pinned</span>}</strong>
            <small><time dateTime={item.createdOn}>{formatDate(item.createdOn)}</time></small>
            <p className={styles.announcementBody}>{item.body}</p>
          </div>
          {editable && <div className={styles.rowActions}>
            <Button variant="ghost" aria-label={`Edit announcement: ${item.title}`} disabled={busy} onClick={() => setEditor({ kind: "announcement", item })}>Edit</Button>
            <Button variant="ghost" aria-label={`Delete announcement: ${item.title}`} disabled={busy} onClick={() => setDeleting({ kind: "announcement", item })}>Delete</Button>
          </div>}
        </li>)}
      </ul> : <p className={common.muted}>No announcements yet.</p>}
    </Panel>

    <Panel aria-labelledby="team-milestones-heading">
      <div className={styles.panelRow}>
        <h2 id="team-milestones-heading" className={styles.panelHeading}>Milestones</h2>
        {editable && <Button variant="secondary" disabled={busy} onClick={() => setEditor({ kind: "milestone" })}><Plus size={14} aria-hidden="true" /> New milestone</Button>}
      </div>
      {milestones.length ? <ul className={styles.memberRows}>
        {milestones.map(item => {
          const project = team.projects.find(project => project.id === item.projectId);
          return <li className={styles.updateRow} key={item.id}>
            <div className={styles.personText}>
              <strong>{item.title}<StatusBadge status={item.status} /></strong>
              <small>{project?.name || (item.projectId ? "Unlinked project" : "Whole team")} · {item.ownerName ? `Owner: ${item.ownerName}` : "No owner"}</small>
              <small>Due <time dateTime={item.dueOn}>{formatDate(item.dueOn)}</time></small>
            </div>
            {editable && <div className={styles.rowActions}>
              <Button variant="ghost" aria-label={`Edit milestone: ${item.title}`} disabled={busy} onClick={() => setEditor({ kind: "milestone", item })}>Edit</Button>
              <Button variant="ghost" aria-label={`Delete milestone: ${item.title}`} disabled={busy} onClick={() => setDeleting({ kind: "milestone", item })}>Delete</Button>
            </div>}
          </li>;
        })}
      </ul> : <p className={common.muted}>No milestones yet.</p>}
    </Panel>

    {editable && editor?.kind === "announcement" && <AnnouncementEditor item={editor.item} busy={busy} run={run} onClose={closeEditor} />}
    {editable && editor?.kind === "milestone" && <MilestoneEditor item={editor.item} team={team} busy={busy} run={run} onClose={closeEditor} />}
    {editable && deleting && <Modal
      open
      title={`Delete ${deleting.kind}`}
      description={`“${deleting.item.title}” will be removed from the team page.`}
      onOpenChange={open => { if (!open && !busy) setDeleting(null); }}
    >
      <div className={common.formActions}>
        <Button variant="ghost" disabled={busy} onClick={() => setDeleting(null)}>Cancel</Button>
        <Button variant="danger" disabled={busy} onClick={removeUpdate}>{busy ? "Deleting…" : `Delete ${deleting.kind}`}</Button>
      </div>
    </Modal>}
  </div>;
}

function AnnouncementEditor({ item, busy, run, onClose }) {
  const [title, setTitle] = useState(item?.title || "");
  const [body, setBody] = useState(item?.body || "");
  const [pinned, setPinned] = useState(Boolean(item?.pinned));
  async function submit(event) {
    event.preventDefault();
    if (busy || !title.trim() || !body.trim()) return;
    const announcement = { ...(item && { id: item.id }), title: title.trim(), body: body.trim(), pinned };
    if (await run("team.announcement.save", { announcement }, item ? "Announcement updated." : "Announcement published.")) onClose();
  }

  return <Modal
    open
    title={item ? "Edit announcement" : "New announcement"}
    description="Announcements appear on the team’s page in the intern portal."
    onOpenChange={open => { if (!open && !busy) onClose(); }}
  >
    <form className={styles.stack} onSubmit={submit}>
      <label className={common.field}>Title<input required maxLength={120} autoFocus value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label className={common.field}>Message<textarea required maxLength={2000} rows={5} value={body} onChange={event => setBody(event.target.value)} /></label>
      <label className={styles.updateCheck}><input type="checkbox" checked={pinned} onChange={event => setPinned(event.target.checked)} /> Pin to the top of announcements</label>
      <div className={common.formActions}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || !title.trim() || !body.trim()}>{busy ? "Saving…" : item ? "Save changes" : "Publish announcement"}</Button>
      </div>
    </form>
  </Modal>;
}

function MilestoneEditor({ item, team, busy, run, onClose }) {
  const [title, setTitle] = useState(item?.title || "");
  const [dueOn, setDueOn] = useState(item?.dueOn || "");
  const [status, setStatus] = useState(item?.status || MILESTONE_STATUSES[0]);
  const [projectId, setProjectId] = useState(item?.projectId || "");
  const [ownerId, setOwnerId] = useState(item?.ownerId || "");
  const unlinkedProject = projectId && !team.projects.some(project => project.id === projectId);
  const unavailableOwner = ownerId && !team.members.some(member => member.id === ownerId);
  const canSave = !busy && title.trim() && dueOn && !unlinkedProject && !unavailableOwner;

  async function submit(event) {
    event.preventDefault();
    if (!canSave) return;
    const milestone = { ...(item && { id: item.id }), title: title.trim(), dueOn, status, projectId: projectId || null, ownerId: ownerId || null };
    if (await run("team.milestone.save", { milestone }, item ? "Milestone updated." : "Milestone added.")) onClose();
  }

  return <Modal
    open
    title={item ? "Edit milestone" : "New milestone"}
    description="Milestones show team members what’s due and who’s responsible."
    onOpenChange={open => { if (!open && !busy) onClose(); }}
  >
    <form className={styles.stack} onSubmit={submit}>
      <label className={common.field}>Title<input required maxLength={120} autoFocus value={title} onChange={event => setTitle(event.target.value)} /></label>
      <div className={common.formGrid}>
        <label className={common.field}>Due date<input type="date" required value={dueOn} onChange={event => setDueOn(event.target.value)} /></label>
        <label className={common.field}>Status<select value={status} onChange={event => setStatus(event.target.value)}>
          {MILESTONE_STATUSES.map(option => <option key={option}>{option}</option>)}
        </select></label>
        <label className={common.field}>Project<select value={projectId} onChange={event => setProjectId(event.target.value)}>
          <option value="">Whole team</option>
          {unlinkedProject && <option value={projectId} disabled>Unlinked project. Choose a new scope.</option>}
          {team.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select></label>
        <label className={common.field}>Owner<select value={ownerId} onChange={event => setOwnerId(event.target.value)}>
          <option value="">No owner</option>
          {unavailableOwner && <option value={ownerId} disabled>Former member. Choose a new owner.</option>}
          {team.members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></label>
      </div>
      <div className={common.formActions}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!canSave}>{busy ? "Saving…" : "Save milestone"}</Button>
      </div>
    </form>
  </Modal>;
}
