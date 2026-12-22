"use client";

// Parts of the applicant page that keep their original look and behaviour: the intro video player,
// task reminders, an intern's progress on a shared project, and their tasks and submissions.
// Moved here unchanged from ApplicantDetailPage.jsx.
import { useEffect, useState } from "react";
import { ExternalLink, Video } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "../../useInternQuery";
import { TaskLinks } from "../../ProjectLinks";
import TaskDescription from "../../TaskDescription";
import { internProgress } from "@/lib/intern/project-membership.mjs";
import { isProjectWork, projectProgress, projectWorkName, workStatus } from "@/lib/intern/project-work.mjs";
import { toEmbed } from "@/lib/intern/video-embed.mjs";
import { safeUrl as safeProfileUrl } from "@/lib/intern/applicant-model.mjs";
import QueryStatus from "../QueryStatus";
import { ApplicantSubmissions } from "../CompanyWorkflow";
import { Button, EmptyState, Pagination, Panel, StatusBadge, Tabs, formatDate } from "../DashboardUI";
import styles from "../applicant.module.css";

/** Inline player for the applicant's intro video; unknown hosts fall back to a link. */
export function IntroVideoPanel({ url, name }) {
  const link = safeProfileUrl(url);
  const embed = toEmbed(url);
  return (
    <Panel className={styles.videoPanel}>
      <div className={styles.videoHeading}>
        <h2 className={styles.panelHeading}>
          <Video size={17} /> Intro video
          {embed && <span className={styles.videoProvider}>{embed.provider}</span>}
        </h2>
        {link && (
          <a href={link} target="_blank" rel="noreferrer" className={styles.videoOpen}>
            Open in new tab <ExternalLink size={12} />
          </a>
        )}
      </div>
      {embed ? (
        <div className={styles.videoFrame}>
          <iframe
            src={embed.embedUrl}
            title={`Intro video from ${name || "the applicant"}`}
            loading="lazy"
            allow="fullscreen; picture-in-picture; encrypted-media"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
          />
        </div>
      ) : link ? (
        <p className={styles.videoNote}>This link can’t be previewed here. Open it in a new tab to watch.</p>
      ) : (
        <p className={styles.videoNote}>No intro video shared.</p>
      )}
    </Panel>
  );
}

export function TaskReminderButton({ taskId }) {
  const { commands, notify } = useInternship();
  const [busy, setBusy] = useState(false);
  async function remind() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await commands.remindTask(taskId);
      notify(result.ok ? "Reminder queued" : result.error || "Could not queue the reminder. Try again.");
    } catch {
      notify("Could not queue the reminder. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return <Button variant="secondary" disabled={busy} onClick={remind}>{busy ? "Queuing…" : "Send reminder"}</Button>;
}

// Tasks whose work has been handed in at least once.
const SUBMITTED_STATUSES = ["Under review", "Changes requested", "Approved"];

/** This intern's own progress on a shared project: their approved tasks out of all of theirs. */
export function InternProjectProgress({ projectId, applicationId, name }) {
  const query = useInternQuery("task.list", { projectId, applicationId, page: 1, pageSize: 100 });
  const first = String(name || "Their").split(/\s+/)[0];
  const progress = internProgress(query.data?.counts?.statuses, query.data?.total);
  const label = projectProgress(query.data?.items, projectId).label;
  return <div className={styles.internProgress}>
    <div className={styles.projectProgressLabel}>
      <span>{first}’s progress</span>
      <strong>{query.data ? label : "…"}</strong>
    </div>
    <div className={styles.projectProgress} role="progressbar" aria-label={`${first}’s progress on this project`} aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100} aria-valuetext={label}>
      <span style={{ width: `${progress.percent}%` }} />
    </div>
  </div>;
}

export function AssignedTasks({ applicationId, applicant, canManage, canReadSubmissions, onEdit }) {
  const [view, setView] = useState("tasks");
  const [focusTaskId, setFocusTaskId] = useState(null);
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const query = useInternQuery("task.list", { applicationId, page, pageSize, sortField: "dueOn", sortDirection: "asc" });
  const listing = query.data;
  useEffect(() => {
    if (listing) setPage(current => Math.min(current, Math.max(1, Math.ceil(listing.total / pageSize))));
  }, [listing]);
  return (
    <Panel>
      <div className={styles.sectionTitleRow}>
        <h2 className={styles.panelHeading}>Tasks & submissions</h2>
        {listing && <span>{listing.total} assigned</span>}
      </div>
      {canReadSubmissions && (
        <Tabs
          items={[
            { id: "tasks", label: "Assigned work", count: listing?.total },
            { id: "submissions", label: "Submissions", count: listing ? listing.items.filter(task => SUBMITTED_STATUSES.includes(task.status)).length : undefined },
          ]}
          value={view}
          onChange={value => { setView(value); setFocusTaskId(null); }}
          label="Intern tasks"
        />
      )}
      {view === "submissions" && canReadSubmissions ? (
        <ApplicantSubmissions applicationId={applicationId} applicant={applicant} focusTaskId={focusTaskId} />
      ) : (<>
      <QueryStatus query={query} label="assigned tasks" />
      {listing?.total === 0 && <EmptyState title="Nothing assigned yet" description="Tasks and projects this intern has to submit will appear here." />}
      {listing?.items.length > 0 && (
        <div className={styles.linkedProjects}>
          {listing.items.map(task => (
            <article className={styles.linkedProject} key={task.id}>
              <div className={styles.linkedProjectHeading}>
                <h3>{isProjectWork(task) ? `${task.project?.name || projectWorkName(task)} (whole project)` : task.title}</h3>
                <StatusBadge status={workStatus(task)} />
              </div>
              {task.description && <TaskDescription text={task.description} />}
              <TaskLinks links={task.links} />
              <div className={styles.projectFooter}>
                {canManage && <>
                  {["Todo", "In progress", "Changes requested"].includes(task.status) && <TaskReminderButton taskId={task.id} />}
                  {/* A whole project follows the project itself, so there is nothing to edit here. */}
                  {!isProjectWork(task) && <>
                    <Button variant="secondary" onClick={() => onEdit({ kind: "task", action: "edit", record: task })}>Edit task</Button>
                    <Button variant="ghost" onClick={() => onEdit({ kind: "task", action: "delete", record: task })}>Delete task</Button>
                  </>}
                </>}
                {canReadSubmissions && SUBMITTED_STATUSES.includes(task.status) && (
                  <Button variant="secondary" onClick={() => { setFocusTaskId(task.id); setView("submissions"); }}>View submission</Button>
                )}
                {task.project?.name && !isProjectWork(task) && <span>{task.project.name}</span>}
                {task.dueOn && <span>Due {formatDate(task.dueOn)}</span>}
                {task.required && <span>Required</span>}
              </div>
            </article>
          ))}
        </div>
      )}
      {listing && <Pagination page={page} pageSize={pageSize} total={listing.total} onChange={setPage} />}
      </>)}
    </Panel>
  );
}
