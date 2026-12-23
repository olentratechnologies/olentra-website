"use client";

import { useEffect, useState } from "react";
import { CalendarClock, CalendarDays, ChevronDown, ChevronUp, ClipboardCheck, Download, ExternalLink, Github, Send } from "lucide-react";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";
import { useInternship } from "../InternshipProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { SubmissionReview } from "./CompanyWorkflow";
import ProjectBulkReview from "./ProjectBulkReview";
import { Avatar, Button, EmptyState, Pagination, Panel, StatusBadge, Tabs, formatDate } from "./DashboardUI";
import { hasStaffPermission } from "./staffAccess";
import { HAND_IN_FILTERS, canGiveMoreTime, earliestExtension, handInCounts, isLate, isRepository, pickedSubmissions, submissionLinks, workStatus } from "@/lib/intern/project-work.mjs";
import { downloadAttachment } from "@/lib/intern-attachments.mjs";
import review from "./company-workflow.module.css";
import styles from "./project-submissions.module.css";

const PAGE_SIZE = 25;

/** Everyone on a project that is submitted whole: who has submitted, and the review, reminder and extra time for each. */
export default function ProjectSubmissions({ project }) {
  const { account } = useInternship();
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState(null);
  const [ticked, setTicked] = useState(() => new Map()); // task id → the version on screen when it was ticked
  const chosen = HAND_IN_FILTERS.find((item) => item.id === filter);
  const query = useInternQuery("task.list", {
    projectId: project.id, kind: "project", page, pageSize: PAGE_SIZE, ...(chosen.status ? { status: chosen.status } : {}),
    // Work waiting longest is reviewed first; otherwise people are in name order.
    ...(filter === "review" ? { sortField: "submittedOn", sortDirection: "asc" } : { sortField: "name", sortDirection: "asc" }),
  });
  const listing = query.data, counts = handInCounts(listing?.counts?.statuses);
  // Ticking covers everyone waiting for a review, not only this page of the list.
  const canReview = hasStaffPermission(account, "submissions.read") && hasStaffPermission(account, "submissions.feedback");
  const selecting = canReview && counts.review > 0 && ["all", "review"].includes(filter);
  const waiting = useInternQuery("task.list", { projectId: project.id, kind: "project", status: "Under review", page: 1, pageSize: 100, sortField: "submittedOn", sortDirection: "asc" }, { enabled: selecting });
  const { picked, replaced } = pickedSubmissions(waiting.data?.items, ticked);
  useEffect(() => { setPage(1); setOpenId(null); }, [filter, project.id]);
  useEffect(() => { setTicked(new Map()); }, [project.id]);
  useEffect(() => { if (listing) setPage((current) => Math.min(current, Math.max(1, Math.ceil(listing.total / PAGE_SIZE)))); }, [listing]);

  return <Panel>
    <div className={styles.heading}>
      <span aria-hidden="true"><ClipboardCheck size={20} /></span>
      <div>
        <h2>Project submissions</h2>
        <p>Each intern submits the whole project{project.handInRequired === false ? ". It’s optional for completing the internship." : ". It must be approved before they can complete the internship."}</p>
      </div>
      {listing && <strong className={styles.total}>{counts.submitted} of {counts.all} submitted</strong>}
    </div>
    <Tabs label="Filter project submissions" value={filter} onChange={setFilter} items={HAND_IN_FILTERS.map((item) => ({ id: item.id, label: item.label, count: listing ? counts[item.id] : undefined }))} />
    <QueryStatus query={query} label="project submissions" />
    {canReview && <ProjectBulkReview waiting={selecting ? waiting.data : undefined} picked={picked} replaced={replaced} onTicked={setTicked} onReviewed={() => { void query.refresh(); void waiting.refresh(); }} />}
    {listing && (listing.items.length ? <ul className={styles.list}>
      {listing.items.map((task) => <Row key={task.id} task={task} project={project} open={openId === task.id} onToggle={() => setOpenId((current) => (current === task.id ? null : task.id))} refresh={query.refresh}
        tick={!selecting ? null : task.status !== "Under review" ? { hidden: true } : { checked: ticked.get(task.id) === task.submissionVersion, onChange: (on) => setTicked((current) => { const next = new Map(current); if (on) next.set(task.id, task.submissionVersion); else next.delete(task.id); return next; }) }} />)}
    </ul> : <EmptyState
      title={counts.all ? "No one here" : "No interns to submit yet"}
      description={counts.all ? "No intern has this status right now." : "Add active interns on the Team tab. Each one can then submit the project."}
    />)}
    {listing && <Pagination page={page} pageSize={PAGE_SIZE} total={listing.total} onChange={setPage} />}
  </Panel>;
}

function Row({ task, project, open, onToggle, refresh, tick }) {
  const { account, commands, notify } = useInternship();
  const canManage = hasStaffPermission(account, "tasks.manage"), canRead = hasStaffPermission(account, "submissions.read");
  const [busy, setBusy] = useState(false);
  const [extending, setExtending] = useState(false);
  const [dueOn, setDueOn] = useState("");
  const person = task.application || { name: "Intern" }, first = String(person.name || "This intern").split(/\s+/)[0];
  const status = workStatus(task), late = isLate(task), waiting = ["Not submitted", "Changes requested"].includes(status);
  const earliest = earliestExtension(task, project);

  async function act(command, done) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await command();
      if (!result?.ok) { notify(result?.error || "That didn’t work. Please try again."); return; }
      notify(done);
      setExtending(false);
      void refresh();
    } catch { notify("That didn’t work. Please try again."); } finally { setBusy(false); }
  }

  return <li className={styles.row}>
    <div className={styles.main}>
      {tick && (tick.hidden ? <span className={styles.tick} aria-hidden="true" /> : <input type="checkbox" className={styles.tick} aria-label={`Select ${person.name}’s submission`} checked={tick.checked} onChange={(event) => tick.onChange(event.target.checked)} />)}
      <Avatar person={person} size={36} />
      <div className={styles.who}>
        <strong>{person.name}</strong>
        <span className={styles.meta}>
          <span><CalendarDays size={13} aria-hidden="true" /> Due {formatDate(task.dueOn)}{task.extendedDueOn && task.dueOn > project.dueOn ? " (more time given)" : ""}</span>
          {task.submittedOn && <span>Submitted {formatDate(task.submittedOn)}{task.submissionVersion > 1 ? ` · version ${task.submissionVersion}` : ""}</span>}
        </span>
        {canRead && task.submission && <QuickLinks submission={task.submission} name={person.name} notify={notify} />}
      </div>
      <div className={styles.state}>
        {late && <span className={styles.late}>{waiting && !task.submittedOn ? "Overdue" : "Late"}</span>}
        <StatusBadge status={status} />
      </div>
      <div className={styles.actions}>
        {canManage && waiting && <Button variant="ghost" disabled={busy} onClick={() => act(() => commands.remindTask(task.id), `Reminder queued for ${first}.`)}><Send size={14} aria-hidden="true" /> Remind<span className={styles.srOnly}> {person.name}</span></Button>}
        {canManage && canGiveMoreTime(task) && <Button variant="ghost" aria-expanded={extending} disabled={busy} onClick={() => { setDueOn(task.dueOn >= earliest ? task.dueOn : earliest); setExtending((current) => !current); }}><CalendarClock size={14} aria-hidden="true" /> Give more time<span className={styles.srOnly}> to {person.name}</span></Button>}
        {canRead && task.submissionVersion > 0 && <Button variant="secondary" aria-expanded={open} onClick={onToggle}>
          {task.status === "Under review" ? "Review" : "View"}<span className={styles.srOnly}> {person.name}’s submission</span> {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        </Button>}
      </div>
    </div>
    {extending && <form className={styles.extend} onSubmit={(event) => { event.preventDefault(); void act(() => commands.updateTask(task.id, { dueOn }), `${first} now has until ${formatDate(dueOn)}.`); }}>
      <label>New due date for {first}
        <input type="date" required min={earliest} value={dueOn} onChange={(event) => setDueOn(event.target.value)} />
      </label>
      <p>Only {first}’s date changes. Everyone else keeps the project’s date.</p>
      <div>
        <Button variant="ghost" disabled={busy} onClick={() => setExtending(false)}>Cancel</Button>
        <Button type="submit" disabled={busy || !dueOn || dueOn === task.dueOn}>{busy ? "Saving…" : "Save date"}</Button>
      </div>
    </form>}
    {open && canRead && <Submission task={task} person={person} refresh={refresh} />}
  </li>;
}

/** What an intern handed in, one click away: every link and the file, without opening their review. */
function QuickLinks({ submission, name, notify }) {
  const links = submissionLinks(submission);
  const [busy, setBusy] = useState(false);
  if (!links.length && !submission.attachmentId) return null;
  async function download() {
    if (busy) return;
    setBusy(true);
    try { await downloadAttachment(submission.attachmentId); } catch { notify("This file couldn’t be downloaded. Please try again."); } finally { setBusy(false); }
  }
  return <ul className={styles.links} aria-label={`${name}’s work`}>
    {links.map((link, index) => <li key={`${index}-${link.url}`}>
      <a href={link.url} target="_blank" rel="noopener noreferrer" title={link.url}>
        {isRepository(link.url) ? <Github size={13} aria-hidden="true" /> : <ExternalLink size={13} aria-hidden="true" />}<span>{link.label}</span><span className={styles.srOnly}> (opens in a new tab)</span>
      </a>
    </li>)}
    {submission.attachmentId && <li><button type="button" disabled={busy} onClick={download}><Download size={13} aria-hidden="true" /><span>{busy ? "Downloading…" : "Download file"}</span></button></li>}
  </ul>;
}

function Submission({ task, person, refresh }) {
  const { commands, notify } = useInternship();
  const [busy, setBusy] = useState(false);
  const query = useInternQuery("submission.list", { taskId: task.id, page: 1, pageSize: 100, sortField: "version", sortDirection: "desc" });
  async function send(id, decision) {
    if (busy) return false;
    setBusy(true);
    try {
      const result = await commands.reviewSubmission(id, decision);
      notify(result?.ok ? `${decision.decision === "Approved" ? "Project approved." : "Feedback sent."} ${String(person.name || "The intern").split(/\s+/)[0]} is being emailed about it.` : result?.error || "The review couldn’t be saved. Please try again.");
      // Also after a refusal: it usually means someone sent a newer version or reviewed it first.
      void query.refresh(); void refresh();
      return Boolean(result?.ok);
    } catch { notify("The review couldn’t be saved. Please try again."); return false; } finally { setBusy(false); }
  }
  if (!query.data) return query.error ? <QueryStatus query={query} label="submission" /> : <LoadingIndicator label="Loading the submission…" compact />;
  // `workflow` gives the review card and its form the same look as for tasks.
  return <div className={`${review.workflow} ${styles.review}`}><SubmissionReview task={task} submissions={query.data.items} applicant={person} busy={busy} onReview={send} notify={notify} /></div>;
}
