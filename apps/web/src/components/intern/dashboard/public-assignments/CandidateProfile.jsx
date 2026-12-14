import { useState } from "react";
import { FileText, Github, Linkedin, Link2, PlayCircle } from "lucide-react";
import { isGithub, safeUrl } from "@/lib/intern/applicant-model.mjs";
import { applicationDurationLabel, internScheduleLabel } from "@/lib/intern/opportunities.mjs";
import { useInternQuery } from "../../useInternQuery";
import { IntroVideoPanel } from "../applicant/ApplicantParts";
import { Button, Tip, formatExact } from "../kit";
import { formatDate } from "../DashboardUI";
import styles from "./public-assignments-workspace.module.css";

export function ProfileLinks({ item, onResume, disabled = false, expanded = false }) {
  const links = [
    [item.github, isGithub(item.github) ? "GitHub" : "Portfolio", isGithub(item.github) ? Github : Link2],
    [item.linkedin, "LinkedIn", Linkedin],
    [item.videoUrl, "Intro video", PlayCircle],
  ].filter(([url]) => safeUrl(url));
  return (
    <div className={`${styles.profileLinks}${expanded ? "" : ` ${styles.profileLinksCompact}`}`}>
      {onResume && (
        <button type="button" disabled={disabled || !item.hasResume} onClick={() => onResume(item)}
          title={item.hasResume ? "View résumé" : "No résumé on file"} aria-label={item.hasResume ? "View résumé for " + item.name : "No résumé on file"}>
          <FileText size={14} /> {expanded ? (item.hasResume ? "Résumé" : "No résumé") : (item.hasResume ? "CV" : "—")}
        </button>
      )}
      {links.map(([url, label, Icon]) => (
        <Tip key={label} content={label}>
          <a href={disabled ? undefined : safeUrl(url)} target="_blank" rel="noopener noreferrer" aria-label={label + " for " + item.name}>
            <Icon size={15} />{expanded && label}
          </a>
        </Tip>
      ))}
      {!onResume && !links.length && <span>—</span>}
    </div>
  );
}

export function CandidateProfile({ item, query, onResume }) {
  const [videoOpen, setVideoOpen] = useState(false);
  const application = query.data;
  const notes = application?.notes || [];
  return (
    <section className={styles.profile}>
      <div className={styles.profileHeading}>
        <h3>Candidate profile</h3>
        <ProfileLinks item={item} onResume={onResume} expanded />
      </div>
      <p>{[item.email, item.program, item.college, item.batch, internScheduleLabel(item.schedule), application && applicationDurationLabel(application),
        application?.appliedOn && "Applied " + formatDate(application.appliedOn)].filter(Boolean).join(" · ")}</p>
      <div className={styles.skills}>{item.skills?.length ? item.skills.map((skill, index) => <span key={index}>{skill}</span>) : "No skills listed"}</div>
      {query.loading && <p role="status">Loading candidate details…</p>}
      {query.error && <p role="alert">Couldn’t load profile details. <Button onClick={() => void query.refresh()}>Retry</Button></p>}
      {application && <p>{application.bio || application.resumeSummary || "No profile summary provided."}</p>}
      {application && <details>
        <summary>Application notes ({notes.length})</summary>
        {notes.length ? [...notes].reverse().map((note, i) => (
          <p key={note.id || i}><strong>{note.author || "Program team"}{note.date && " · " + formatExact(note.date)}</strong><br />
            {typeof note === "string" ? note : note.text || note.content}</p>
        )) : <p>No reviewer notes yet.</p>}
      </details>}
      {safeUrl(item.videoUrl) && <details onToggle={event => setVideoOpen(event.currentTarget.open)}>
        <summary>Watch intro video</summary>
        {videoOpen && <IntroVideoPanel url={item.videoUrl} name={item.name} />}
      </details>}
    </section>
  );
}

export function AssignmentBrief({ item }) {
  const query = useInternQuery("publicAssignment.forApplication", { applicationId: item.applicationId });
  const copy = query.data?.items?.find(row => row.id === item.id);
  return (
    <details className={styles.profile}>
      <summary>Assignment instructions &amp; criteria</summary>
      {query.loading ? <p>Loading instructions…</p> : query.error ? <Button onClick={() => void query.refresh()}>Retry instructions</Button> : <p>{copy?.brief || "No instructions available."}</p>}
      {copy?.checklist?.length > 0 && <ul>{copy.checklist.map((line, i) => <li key={i}>{line}</li>)}</ul>}
      <strong>Scoring criteria</strong>
      <ul>{item.criteria?.map(c => <li key={c.id}>{c.label}</li>)}</ul>
    </details>
  );
}
