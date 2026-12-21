"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarDays, ExternalLink, FolderKanban, Github, GraduationCap, Link2, Linkedin, Mail, Send, Sparkles, UserRound } from "lucide-react";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";
import { useInternHistory } from "@/components/intern/useInternHistory";
import { internTimeline } from "@/lib/intern/interns-model.mjs";
import { isGithub, safeUrl } from "@/lib/intern/applicant-model.mjs";
import InternCheckins from "../InternCheckins";
import TemplatePicker from "../TemplatePicker";
import { InternStanding, StandingBadge } from "../WorkStandards";
import { ScopeChips } from "../ScheduleSplit";
import { ProjectRequestCard } from "../project-library/RequestProject";
import { SkillProfileTab } from "./SkillProfileTab";
import { Avatar, Button, Drawer, EmptyState, Meter, Pill, StatusPill, TabSet, formatDay, kitStyles } from "../kit";
import styles from "./interns.module.css";

/**
 * Everything about one intern without leaving the list: overview, warnings & standing,
 * check-ins and messages. `intern` may be just { applicationId, name } when opened from a link.
 */
export function InternDrawer({ intern, tab, onTabChange, onClose, access, mentors, onAssignMentor, onStatus, programColor, data, commands, notify, onChanged, onResume }) {
  const open = Boolean(intern);
  const { isAdmin, canApplications, canMessage, canStanding } = access;
  const full = Boolean(intern?.id);
  const tabs = [
    full && { value: "overview", label: "Overview", content: <OverviewTab intern={intern} isAdmin={isAdmin} mentors={mentors} onAssignMentor={onAssignMentor} programColor={programColor} access={access} /> },
    // Skills, résumé review and hand-in, for staff who form teams ("View intern profiles").
    access.canProfiles && { value: "skills", label: "Skills", content: open && <SkillProfileTab applicationId={intern.applicationId} name={intern.name} onResume={onResume ? () => onResume(intern) : undefined} /> },
    canStanding && { value: "standing", label: "Standing", content: open && <InternStanding applicationId={intern.applicationId} commands={commands} notify={notify} onChanged={onChanged} /> },
    { value: "checkins", label: "Check-ins", content: open && <InternCheckins applicationId={intern.applicationId} commands={commands} notify={notify} /> },
    canMessage && { value: "messages", label: "Messages", content: open && <MessagesTab intern={intern} data={data} commands={commands} notify={notify} /> },
  ].filter(Boolean);
  const current = tabs.some((item) => item.value === tab) ? tab : tabs[0]?.value;
  const actions = intern && full ? [
    isAdmin && !["Completed", "Paused"].includes(intern.status) && <Button key="complete" onClick={() => onStatus(intern, "Completed")}>Mark completed</Button>,
    isAdmin && intern.status === "Dropped" && <Button key="reactivate" onClick={() => onStatus(intern, "Active")}>Reactivate</Button>,
    isAdmin && !["Dropped", "Completed"].includes(intern.status) && <Button key="drop" variant="ghost" onClick={() => onStatus(intern, "Dropped")}>Mark dropped</Button>,
    canApplications && <Link key="profile" href={`/intern/dashboard/applications/${encodeURIComponent(intern.applicationId)}`} className={kitStyles.button} data-variant="primary"><ExternalLink size={16} aria-hidden="true" />Full profile</Link>,
  ].filter(Boolean) : null;

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      width={600}
      header={intern && <Avatar name={intern.name} initials={intern.initials} color={intern.avatarColor} size={48} />}
      title={intern?.name || "Intern"}
      description={intern ? [intern.email, intern.program].filter(Boolean).join(" · ") || "Warnings, check-ins and messages" : ""}
      footer={actions?.length ? actions : null}
    >
      {intern && full && (
        <div className={styles.drawerBadges}>
          <StatusPill status={intern.status} />
          <ScopeChips batch={intern.batch} schedule={intern.schedule} />
          <StandingBadge intern={intern} />
        </div>
      )}
      {current && <TabSet label="Intern details" value={current} onChange={onTabChange} items={tabs} />}
    </Drawer>
  );
}

function OverviewTab({ intern, isAdmin, mentors, onAssignMentor, programColor, access }) {
  const timeline = internTimeline(intern);
  const facts = [
    { icon: GraduationCap, label: "Role", value: <span className={styles.roleChip}><i className={styles.roleDot} style={{ "--swatch": programColor(intern.programId) }} aria-hidden="true" /><span>{intern.program || "—"}</span></span> },
    { icon: CalendarDays, label: "Started", value: intern.startOn || intern.joinedOn ? formatDay(intern.startOn || intern.joinedOn) : "—" },
    { icon: CalendarDays, label: "Ends", value: intern.endOn ? formatDay(intern.endOn) : "—" },
    { icon: Mail, label: "Email", value: intern.email ? <a href={`mailto:${intern.email}`}>{intern.email}</a> : "—" },
  ];
  return (
    <div className={styles.overviewTab}>
      <section className={styles.timelineCard} aria-label="Internship timeline">
        <div className={styles.timelineTop}>
          <strong>{timeline.label}</strong>
          {timeline.total ? <span>{timeline.percent}%</span> : null}
        </div>
        <Meter value={timeline.percent} tone={timeline.tone} label={`Internship progress: ${timeline.label}`} />
        <div className={styles.timelineEnds}><span>{intern.startOn ? formatDay(intern.startOn) : ""}</span><span>{intern.endOn ? formatDay(intern.endOn) : ""}</span></div>
      </section>
      <dl className={styles.facts}>
        {facts.map((fact) => (
          <div key={fact.label}>
            <dt><fact.icon size={14} aria-hidden="true" />{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
        <div>
          <dt><UserRound size={14} aria-hidden="true" />Mentor</dt>
          <dd>
            {isAdmin && mentors.length ? (
              <select className={styles.select} aria-label={`Mentor for ${intern.name}`} value={intern.mentorId || ""} onChange={(event) => onAssignMentor(intern, event.target.value)}>
                <option value="">No mentor</option>
                {mentors.map((mentor) => <option key={mentor.id} value={mentor.id}>{mentor.name}</option>)}
              </select>
            ) : intern.mentorName || <span className={styles.muted}>None yet</span>}
          </dd>
        </div>
      </dl>
      {access?.canProfiles && <InternProfile intern={intern} />}
      <h3 className={styles.subheading}><FolderKanban size={14} aria-hidden="true" /> Projects</h3>
      {intern.projects?.length ? (
        <ul className={styles.projectList}>
          {intern.projects.map((project) => (
            <li key={project.id}>
              <Link href={`/intern/dashboard/projects/${encodeURIComponent(project.id)}`}>{project.name}</Link>
              {project.status && <StatusPill status={project.status} />}
            </li>
          ))}
        </ul>
      ) : <p className={styles.muted}>Not on a project yet.</p>}
      {intern.status === "Active" && !(intern.projects || []).some((project) => project.status !== "Completed") && access?.canRequestProject && (
        <ProjectRequestCard applicationId={intern.applicationId} internName={intern.name} canRequest canAssign={access.canAssignLibrary} />
      )}
    </div>
  );
}

/** Skills, a short bio and work links, for staff who form teams ("View intern profiles"). */
function InternProfile({ intern }) {
  const work = safeUrl(intern.github), linkedin = safeUrl(intern.linkedin);
  const bio = intern.bio || intern.resumeSummary;
  return (
    <section className={styles.profile} aria-label={`${intern.name}’s profile`}>
      <h3 className={styles.subheading}><Sparkles size={14} aria-hidden="true" /> Skills</h3>
      {intern.skills?.length ? <div className={styles.skills}>{intern.skills.map((skill) => <span key={skill}>{skill}</span>)}</div> : <p className={styles.muted}>No skills added.</p>}
      {bio && <p className={styles.bio}>{bio}</p>}
      {(work || linkedin) && (
        <ul className={styles.links}>
          {work && <li>{isGithub(work) ? <Github size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}<a href={work} target="_blank" rel="noreferrer">{isGithub(work) ? "GitHub" : "Portfolio"} <ExternalLink size={11} aria-hidden="true" /></a></li>}
          {linkedin && <li><Linkedin size={14} aria-hidden="true" /><a href={linkedin} target="_blank" rel="noreferrer">LinkedIn <ExternalLink size={11} aria-hidden="true" /></a></li>}
        </ul>
      )}
    </section>
  );
}

function MessagesTab({ intern, data, commands, notify }) {
  const messages = useInternHistory("messages", { applicationId: intern.applicationId, enabled: true, revision: data.messages });
  const [subject, setSubject] = useState(""), [body, setBody] = useState(""), [sending, setSending] = useState(false), [error, setError] = useState("");
  async function send(event) {
    event.preventDefault();
    setSending(true); setError("");
    const result = await commands.sendMessage(intern.applicationId, { subject: subject.trim(), body: body.trim() });
    setSending(false);
    if (!result.ok) { setError(typeof result.error === "string" ? result.error : "Couldn't send the message."); return; }
    setSubject(""); setBody(""); notify("Message sent.");
  }
  return (
    <div className={styles.messages}>
      {messages.error && <p role="alert" className={styles.error}>{messages.error}</p>}
      {messages.loading && <LoadingIndicator label="Loading messages…" compact={messages.items.length > 0} />}
      {!messages.loading && !messages.items.length && !messages.error && <EmptyState icon={Send} title="No messages yet">Messages you send appear in the intern's workspace.</EmptyState>}
      {messages.items.length > 0 && (
        <ol className={styles.thread}>
          {messages.items.map((item) => <li key={item.id}><strong>{item.subject}</strong><p>{item.body}</p></li>)}
        </ol>
      )}
      {messages.hasMore && <Button variant="ghost" onClick={messages.loadMore} disabled={messages.loading}>Load older messages</Button>}
      <form className={styles.composer} onSubmit={send}>
        <TemplatePicker application={data.applications.find((item) => item.id === intern.applicationId) || intern} onPick={(nextSubject, nextBody) => { setSubject(nextSubject); setBody(nextBody); }} />
        <label className={styles.field}><span>Subject</span><input required maxLength={140} value={subject} onChange={(event) => setSubject(event.target.value)} /></label>
        <label className={styles.field}><span>Message</span><textarea required maxLength={3000} rows={4} value={body} onChange={(event) => setBody(event.target.value)} /></label>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.composerActions}><Button type="submit" variant="primary" icon={Send} disabled={sending}>{sending ? "Sending…" : "Send message"}</Button></div>
      </form>
    </div>
  );
}
