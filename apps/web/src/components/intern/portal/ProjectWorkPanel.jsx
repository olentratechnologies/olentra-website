"use client";

import Link from "next/link";
import { ArrowRight, BadgeCheck, CalendarDays, ExternalLink, FileText, PackageCheck, Upload } from "lucide-react";
import { daysUntil, dueLabel } from "@/lib/intern/portal-home-model.mjs";
import { latestSubmission, projectWorkAction, submissionLinks, workStatus } from "@/lib/intern/project-work.mjs";
import { Button, Notice, Panel, Status, formatDate } from "./PortalUI";
import styles from "./portal.module.css";
import own from "./project-work.module.css";

const INTRO = {
  "Not submitted": "Finish the project, then submit it here. Share your repository, live site, documents or a file. There are no separate steps to start first.",
  "Under review": "Your project is with your mentor. If you sent the wrong link or file, you can still change it.",
  "Changes requested": "Your mentor asked for changes. Read the feedback, update your work, then submit it again.",
  Approved: "Your project is approved. Great work!",
};

/** Handing in a whole project: where it stands, the latest feedback, and the one thing to do next. */
export default function ProjectWorkPanel({ task, submissions, application, intern, handbookLocked, onSubmit }) {
  const status = workStatus(task), latest = latestSubmission(submissions, task.id);
  const action = projectWorkAction({ task, application, intern, handbookLocked });
  const open = ["Not submitted", "Changes requested"].includes(status);
  const late = open && daysUntil(task.dueOn) < 0;
  const links = submissionLinks(latest);
  return (
    <Panel className={own.panel} aria-label="Submit your project">
      <div className={own.top}>
        <span className={styles.summaryIcon} data-tone={status === "Approved" ? "green" : status === "Changes requested" ? "orange" : "blue"}>
          {status === "Approved" ? <BadgeCheck size={22} aria-hidden="true" /> : <PackageCheck size={22} aria-hidden="true" />}
        </span>
        <div>
          <h2>{status === "Approved" ? "Project approved" : "Submit your project"}</h2>
          <Status value={status} />
        </div>
      </div>
      <p className={own.intro}>{INTRO[status]}</p>
      {task.dueOn && <p className={own.fact} data-late={late || undefined}>
        <CalendarDays size={14} aria-hidden="true" />
        {open ? `${dueLabel(task.dueOn)} · ${formatDate(task.dueOn)}` : `Due ${formatDate(task.dueOn)}`}
        {task.required && <span className={styles.requiredBadge}>Required</span>}
      </p>}
      {latest?.feedback && status !== "Under review" && (
        <Notice tone={status === "Approved" ? "green" : "orange"}>
          <div className={own.feedback}><strong>Mentor feedback · Version {latest.version}</strong><p>{latest.feedback}</p></div>
        </Notice>
      )}
      {latest && <div className={own.latest}>
        <p>Version {latest.version}, submitted {formatDate(latest.submittedOn)}{latest.late ? " (late)" : ""}</p>
        {links.length > 0 && <ul>{links.map((link) => <li key={link.url}><a href={link.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} aria-hidden="true" /> {link.label}</a></li>)}</ul>}
        {latest.attachmentId && <p className={own.file}><FileText size={13} aria-hidden="true" /> File attached</p>}
        <Link href={`/intern/portal/submissions?submission=${encodeURIComponent(latest.id)}`} className={styles.textLink}>View submission <ArrowRight size={13} aria-hidden="true" /></Link>
      </div>}
      {action.reason && <div className={own.blocked} role="status">
        <p>{action.reason}</p>
        {action.href && <Link className={styles.button} href={action.href}>{action.cta} <ArrowRight size={14} aria-hidden="true" /></Link>}
      </div>}
      {action.can && <Button className={own.submit} variant={action.can === "change" ? "secondary" : undefined} onClick={() => onSubmit(task)}>
        <Upload size={15} aria-hidden="true" /> {action.label}
      </Button>}
    </Panel>
  );
}
