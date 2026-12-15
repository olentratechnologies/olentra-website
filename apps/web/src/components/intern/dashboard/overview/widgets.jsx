"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlarmClock, ArrowRight, Award, BarChart3, Briefcase, CalendarCheck2, CalendarClock, CalendarDays, Check, CheckCircle2,
  ClipboardCheck, Download, FileCheck2, Flag, FolderKanban, History, Inbox, Keyboard, LayoutGrid, ListTodo, Megaphone,
  PartyPopper, PlayCircle, Send, Settings, ShieldCheck, Sparkles, Star, Timer, Users, Video, Workflow, Zap,
} from "lucide-react";
import {
  ACTIVITY_FILTERS, APPLICATION_TABS, applicationTabCounts, groupActivity, recentApplications,
} from "@/lib/intern/overview-model.mjs";
import {
  Avatar, EmptyState, Kbd, Meter, Pill, RelativeTime, Segmented, Sparkline, StatusPill, Widget, cx, formatDay,
  formatNumber, kitStyles, statusTone,
} from "../kit";
import styles from "./overview.module.css";

const SEVERITY_TONE = { critical: "danger", warning: "warning", info: "blue" };
const SEVERITY_LABEL = { critical: "Urgent", warning: "Soon", info: "FYI" };
const ATTENTION_ICONS = { review: Inbox, ai: Sparkles, interviews: CalendarClock, offers: Send, "offers-to-send": Send, onboarding: ClipboardCheck, submissions: FileCheck2, tasks: AlarmClock, ending: Flag, windows: Timer };
const AGENDA_ICONS = { interview: Video, offer: Send, start: PlayCircle, end: Flag, tasks: ListTodo, window: Timer };
const ACTIVITY_ICONS = { application: ClipboardCheck, clipboard: ClipboardCheck, star: Star, calendar: CalendarDays, send: Send, check: Check, certificate: ShieldCheck, settings: Settings, users: Users, briefcase: Briefcase };
const ACTIVITY_TONES = { blue: "blue", green: "green", purple: "purple", orange: "warning", red: "danger" };
const toned = (className) => cx(kitStyles.toned, className);

// ---------------------------------------------------------------------------------------------
export function AttentionWidget({ items, density, stagger }) {
  const urgent = items.filter((item) => item.severity === "critical").length;
  return (
    <Widget id="attention" title="Needs your attention" icon={Zap} tone={urgent ? "danger" : "warning"} density={density} stagger={stagger}
      info="Work waiting on the team, worked out from live data and ranked: urgent first, then by size. Only what your role can act on is listed."
      actions={items.length > 0 && <Pill tone={urgent ? "danger" : "warning"}>{urgent ? `${urgent} urgent` : `${items.length} open`}</Pill>}
      status={items.length ? "ready" : "empty"}
      empty={<EmptyState icon={PartyPopper} tone="green" title="All clear">Nothing is waiting on you right now. New work shows up here as soon as it arrives.</EmptyState>}>
      <ol className={styles.attentionList}>
        {items.map((item) => {
          const Icon = ATTENTION_ICONS[item.id] || Inbox;
          const tone = SEVERITY_TONE[item.severity];
          return (
            <li key={item.id}>
              <Link href={item.href} className={toned(styles.attentionItem)} data-tone={tone} aria-label={`${SEVERITY_LABEL[item.severity]}: ${item.title}. ${item.detail}. ${item.action}.`}>
                <span className={styles.attentionCount}>{formatNumber(item.count, { compact: true })}</span>
                <span className={styles.attentionText}>
                  <strong>{item.title}</strong>
                  <span><span className={styles.severity}><Icon size={12} aria-hidden="true" />{SEVERITY_LABEL[item.severity]}</span>· {item.detail}</span>
                </span>
                <span className={styles.attentionAction}><span>{item.action}</span><ArrowRight size={15} aria-hidden="true" /></span>
              </Link>
            </li>
          );
        })}
      </ol>
    </Widget>
  );
}

// ---------------------------------------------------------------------------------------------
const AGENDA_PREVIEW = 7;
export function AgendaWidget({ days, density, stagger }) {
  const [expanded, setExpanded] = useState(false);
  const total = days.reduce((sum, day) => sum + day.items.length, 0);
  // Show the first few events across days; the rest behind "Show all".
  let budget = expanded ? Infinity : AGENDA_PREVIEW;
  const shown = days.map((day) => { const items = day.items.slice(0, Math.max(0, budget)); budget -= items.length; return { ...day, items }; }).filter((day) => day.items.length);
  return (
    <Widget id="agenda" title="Today & upcoming" icon={CalendarCheck2} tone="purple" density={density} stagger={stagger}
      info="The next seven days in India time: interviews, offer expiries, intern starts and finishes, task due dates and role deadlines."
      actions={total > 0 && <span className={styles.muted}>{total} in 7 days</span>}
      status={total ? "ready" : "empty"}
      empty={<EmptyState icon={CalendarDays} tone="purple" title="A quiet week">No interviews, deadlines or start dates in the next seven days.</EmptyState>}
      footer={total > AGENDA_PREVIEW && <button type="button" className={kitStyles.linkButton} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : `Show all ${total}`}</button>}>
      <div className={styles.agenda}>
        {shown.map((day) => (
          <section key={day.day} className={styles.agendaDay} data-today={day.isToday} aria-label={day.label}>
            <h3>{day.label}{!day.isToday && day.label !== "Tomorrow" ? "" : <span className={styles.muted}>· {formatDay(day.day)}</span>}</h3>
            <ol>
              {day.items.map((item) => {
                const Icon = AGENDA_ICONS[item.kind] || CalendarDays;
                return (
                  <li key={item.id}>
                    <Link href={item.href} className={toned(styles.agendaItem)} data-tone={item.tone}>
                      <span className={styles.agendaTime}>{item.at ? item.detail.replace(" IST", "") : "All day"}</span>
                      <span className={styles.agendaBar} aria-hidden="true" />
                      <span className={styles.agendaText}>
                        <strong><Icon size={13} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />{item.title}</strong>
                        <span>{item.at ? "India time" : item.detail}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </Widget>
  );
}

// ---------------------------------------------------------------------------------------------
const STAGE_COLORS = { Applied: "var(--ad-chart-series-1)", "Under Review": "var(--ad-chart-series-2)", Shortlisted: "var(--ad-chart-series-3)", Selected: "var(--ad-success)", Joined: "color-mix(in srgb, var(--ad-success) 55%, var(--ad-text))", Rejected: "var(--ad-danger)", Declined: "var(--ad-chart-series-4)", Withdrawn: "var(--ad-border-strong)" };
export function PipelineWidget({ flow, density, stagger }) {
  const all = [...flow.stages, ...flow.closed];
  const row = (stage) => {
    const content = (
      <>
        <i className={styles.swatch} style={{ "--swatch": STAGE_COLORS[stage.status] }} aria-hidden="true" />
        <span>{stage.status}</span>
        <b>{formatNumber(stage.count)}</b>
        <small>{stage.share}%</small>
      </>
    );
    return (
      <li key={stage.status}>
        {stage.href
          ? <Link href={stage.href} className={styles.stage} aria-label={`${stage.status}: ${stage.count} (${stage.share}%). Open these applications.`}>{content}</Link>
          : <div className={styles.stage}>{content}</div>}
      </li>
    );
  };
  return (
    <Widget id="pipeline" title="Pipeline" icon={Workflow} tone="teal" density={density} stagger={stagger}
      info="How many applications are in each status right now. This is a snapshot of current statuses, not a history of how people moved through."
      actions={<span className={styles.muted}>{formatNumber(flow.total)} total</span>}
      status={flow.total ? "ready" : "empty"}
      empty={<EmptyState icon={Workflow} tone="teal" title="No applications yet">Statuses appear here as applications arrive.</EmptyState>}>
      <div className={styles.stackBar} role="img" aria-label={all.filter((stage) => stage.count).map((stage) => `${stage.status} ${stage.share}%`).join(", ")}>
        {all.filter((stage) => stage.count).map((stage) => <span key={stage.status} style={{ flexGrow: stage.count, "--swatch": STAGE_COLORS[stage.status] }} />)}
      </div>
      <ul className={styles.stageList} aria-label="Open applications">{flow.stages.map(row)}</ul>
      <p className={styles.stageDivider}>Closed</p>
      <ul className={styles.stageList} aria-label="Closed applications">{flow.closed.map(row)}</ul>
      <p className={styles.pipelineNote}>{formatNumber(flow.open)} open · current status, not a history</p>
    </Widget>
  );
}

// ---------------------------------------------------------------------------------------------
/** The AI resume review, in a word or two (the full recommendation is in the tooltip and for screen readers). */
const AI_SHORT = { "Strongly recommended": ["Strong", "green"], Recommended: ["Good", "blue"], Maybe: ["Maybe", "warning"], "Not recommended": ["Weak", "danger"], "Needs manual review": ["Manual", "neutral"] };
function AiBadge({ application }) {
  if (application.aiReviewStatus === "pending") return <span className={styles.muted}>Reviewing…</span>;
  const [label, tone] = AI_SHORT[application.aiRecommendation] || [];
  if (!label) return <span className={styles.muted} aria-label="No AI review">—</span>;
  const full = `AI review: ${application.aiRecommendation}${application.aiScore != null ? ` (${application.aiScore}/100)` : ""}`;
  return <span title={full} aria-label={full}><Pill tone={tone} dot={false}>{label}{application.aiScore != null ? ` · ${application.aiScore}` : ""}</Pill></span>;
}

export function RecentApplicationsWidget({ applications, programs, truncated, newIds, now, density, stagger }) {
  const router = useRouter();
  const [tab, setTab] = useState("all");
  const counts = useMemo(() => applicationTabCounts(applications, now), [applications, now]);
  const rows = useMemo(() => recentApplications(applications, { tab, now, limit: density === "compact" ? 8 : 6 }), [applications, tab, now, density]);
  const colorOf = (programId) => programs.find((program) => program.id === programId)?.color || "var(--ad-blue)";
  const open = (id) => router.push(`/intern/dashboard/applications/${encodeURIComponent(id)}`);
  const emptyCopy = { all: ["No applications yet", "New applications show up here the moment they arrive."], awaiting: ["Nothing to review", "Every application has been looked at."], shortlisted: ["No one shortlisted", "Shortlisted applicants appear here."], today: ["None today yet", "Applications that arrive today appear here."] }[tab];
  return (
    <Widget id="recent" title="Recent applications" icon={Inbox} tone="blue" density={density} stagger={stagger}
      info={`The newest applications${truncated ? " (the overview holds the latest 100; the Applications page has them all)" : ""}. New ones are highlighted as they arrive.`}
      actions={<Link href="/intern/dashboard/applications" className={kitStyles.linkButton}>View all <ArrowRight size={14} aria-hidden="true" /></Link>}>
      <div style={{ marginBottom: "var(--ws-space-3)", overflowX: "auto" }}>
        <Segmented label="Filter recent applications" value={tab} onChange={setTab} items={APPLICATION_TABS.map((item) => ({ value: item.id, label: item.label, count: counts[item.id] }))} />
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={Inbox} title={emptyCopy[0]}>{emptyCopy[1]}</EmptyState>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.appTable}>
            <caption className={kitStyles.srOnly}>Recent applications, {APPLICATION_TABS.find((item) => item.id === tab).label.toLowerCase()}</caption>
            <thead><tr><th scope="col">Applicant</th><th scope="col">Role</th><th scope="col">Received</th><th scope="col">Status</th><th scope="col">AI review</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} data-new={newIds.has(row.id) || undefined} onClick={(event) => { if (!event.target.closest("a,button,time")) open(row.id); }}>
                  <td>
                    <div className={styles.person}>
                      <Avatar name={row.name} initials={row.initials} color={row.avatarColor} size={34} />
                      <div style={{ minWidth: 0 }}>
                        <Link href={`/intern/dashboard/applications/${encodeURIComponent(row.id)}`}>{row.name}</Link>
                        {newIds.has(row.id) && <span className={styles.newBadge}>New</span>}
                        <small>{row.email}</small>
                      </div>
                    </div>
                  </td>
                  <td data-label="Role"><span className={styles.roleChip}><i className={styles.roleDot} style={{ "--swatch": colorOf(row.programId) }} aria-hidden="true" /><span>{row.program}</span></span></td>
                  <td data-label="Received"><RelativeTime value={row.receivedAt} className={styles.muted} /></td>
                  <td><StatusPill status={row.status} /></td>
                  <td><AiBadge application={row} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {truncated && <p className={styles.truncatedNote}>Showing the newest applications. <Link href="/intern/dashboard/applications" className={kitStyles.linkButton}>Search all applications</Link></p>}
    </Widget>
  );
}

// ---------------------------------------------------------------------------------------------
export function ActivityWidget({ activity, now, density, stagger }) {
  const [filter, setFilter] = useState("all");
  const [expanded, setExpanded] = useState(false);
  const groups = useMemo(() => groupActivity(activity, { now, filter, limit: expanded ? 30 : 8 }), [activity, now, filter, expanded]);
  const shown = groups.reduce((sum, group) => sum + group.items.length, 0);
  return (
    <Widget id="activity" title="Activity" icon={History} tone="purple" density={density} stagger={stagger}
      info="Decisions and changes across the program: applications, offers, certificates and settings. Times are shown relative to now; hover one for the exact India time."
      status={activity.length ? "ready" : "empty"}
      empty={<EmptyState icon={History} tone="purple" title="No activity yet">New applications, offers and decisions will be listed here.</EmptyState>}
      footer={activity.length > 8 && <button type="button" className={kitStyles.linkButton} onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>{expanded ? "Show less" : "Show more"}</button>}>
      <div style={{ overflowX: "auto" }}>
        <Segmented label="Filter activity" value={filter} onChange={setFilter} items={ACTIVITY_FILTERS.map((item) => ({ value: item.id, label: item.label }))} />
      </div>
      {shown === 0 ? (
        <EmptyState icon={History} tone="purple" title="Nothing of this kind">Try another filter.</EmptyState>
      ) : (
        <div className={styles.activityGroups}>
          {groups.map((group) => (
            <section key={group.day} aria-label={group.label}>
              <h3>{group.label}</h3>
              <ol className={styles.timeline}>
                {group.items.map((row) => {
                  const Icon = ACTIVITY_ICONS[row.icon] || ClipboardCheck;
                  return (
                    <li key={row.id} className={styles.timelineItem}>
                      <span className={toned(styles.timelineIcon)} data-tone={ACTIVITY_TONES[row.tone] || "blue"} aria-hidden="true"><Icon size={14} /></span>
                      <div className={styles.timelineText}>
                        <div><strong>{row.applicationId ? <Link href={`/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`} style={{ color: "inherit" }}>{row.title}</Link> : row.title}</strong><RelativeTime value={row.occurredOn} /></div>
                        {row.detail && <p>{row.detail}</p>}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------------------------------------
export function RolesWidget({ rows, canManage, density, stagger }) {
  return (
    <Widget id="roles" title="Role performance" icon={BarChart3} tone="blue" density={density} stagger={stagger}
      info="Applications per internship role (all time), each role's share, its last 12 months and whether it is taking applications now."
      status={rows.length ? "ready" : "empty"}
      empty={<EmptyState icon={BarChart3} title="No roles published">Publish an internship role to start taking applications.</EmptyState>}
      footer={canManage && <><span>{rows.length} {rows.length === 1 ? "role" : "roles"}</span><Link href="/intern/dashboard/roles" className={kitStyles.linkButton}>Manage roles <ArrowRight size={14} aria-hidden="true" /></Link></>}>
      <div className={styles.tableWrap}>
        <table className={styles.roleTable}>
          <caption className={kitStyles.srOnly}>Applications by role</caption>
          <thead><tr><th scope="col">Role</th><th scope="col">Window</th><th scope="col">Applications</th><th scope="col">Share</th><th scope="col">12 months</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} style={{ "--swatch": row.color }}>
                <td><span className={styles.roleName}><i aria-hidden="true" />{canManage ? <Link href={row.href}>{row.name}</Link> : <span>{row.name}</span>}</span></td>
                <td><Pill tone={row.window.tone}>{row.window.label}</Pill></td>
                <td><span className={styles.num}>{formatNumber(row.applications)}</span>{row.thisMonth > 0 && <span className={styles.muted}> · {formatNumber(row.thisMonth)} this month</span>}</td>
                <td><span className={styles.shareCell}><div><Meter value={row.share} label={`${row.name}: ${row.share}% of applications`} tone="blue" /></div><small>{row.share}%</small></span></td>
                <td className={styles.sparkCell}><Sparkline values={row.trend} height={30} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Widget>
  );
}

// ---------------------------------------------------------------------------------------------
export function SkillsWidget({ skills, density, stagger }) {
  return (
    <Widget id="skills" title="Top skills" icon={Sparkles} tone="purple" density={density} stagger={stagger}
      info="The skills applicants list most often, across all applications."
      status={skills.length ? "ready" : "empty"}
      empty={<EmptyState icon={Sparkles} tone="purple" title="No skills yet">Skills from applications appear here.</EmptyState>}
      footer={<><span>Across all applications</span><Link href="/intern/dashboard/analytics" className={kitStyles.linkButton}>Analytics <ArrowRight size={14} aria-hidden="true" /></Link></>}>
      <ol className={styles.skills}>
        {skills.map((skill, index) => (
          <li key={skill.name} className={styles.skill}>
            <span className={styles.skillRank}>{index + 1}</span>
            <span className={styles.skillBar}><span>{skill.name}</span><i style={{ width: `${Math.max(4, skill.ratio * 100)}%`, animationDelay: `${index * 40}ms` }} aria-hidden="true" /></span>
            <b>{formatNumber(skill.count)}</b>
          </li>
        ))}
      </ol>
    </Widget>
  );
}

// ---------------------------------------------------------------------------------------------
const INTERN_TONES = { Active: "green", Paused: "warning", Completed: "blue", Dropped: "danger" };
export function InternsWidget({ summary, canInterns, canProjects, density, stagger }) {
  const empty = !summary.total && !summary.projects.length;
  return (
    <Widget id="interns" title="Interns & projects" icon={Users} tone="teal" density={density} stagger={stagger}
      info="Interns by status, who finishes next, and the projects still running (soonest due first)."
      status={empty ? "empty" : "ready"}
      empty={<EmptyState icon={Users} tone="teal" title="No interns yet">Interns appear here once selected applicants join.</EmptyState>}
      footer={<>{canInterns && <Link href="/intern/dashboard/interns" className={kitStyles.linkButton}>All interns <ArrowRight size={14} aria-hidden="true" /></Link>}{canProjects && <Link href="/intern/dashboard/projects" className={kitStyles.linkButton}>All projects <ArrowRight size={14} aria-hidden="true" /></Link>}</>}>
      <div className={styles.internsGrid}>
        {canInterns && (
          <div>
            <h3 className={styles.subheading}>Interns</h3>
            <div className={styles.statusSplit}>
              {Object.entries(summary.counts).map(([status, total]) => (
                <div key={status} className={toned(styles.statusCell)} data-tone={INTERN_TONES[status]}>
                  <b>{formatNumber(total)}</b>
                  <span><i aria-hidden="true" />{status}</span>
                </div>
              ))}
            </div>
            <h3 className={styles.subheading}>Finishing next</h3>
            {summary.endingSoon.length ? (
              <ul className={styles.miniList}>
                {summary.endingSoon.map((intern) => (
                  <li key={intern.applicationId} className={styles.miniItem}>
                    <Avatar name={intern.name} size={28} />
                    <strong>{intern.name}</strong>
                    <Pill tone={intern.daysLeft <= 3 ? "warning" : "neutral"} dot={false}>{intern.daysLeft === 0 ? "Today" : `${intern.daysLeft}d left`}</Pill>
                  </li>
                ))}
              </ul>
            ) : <p className={styles.muted}>No active interns.</p>}
          </div>
        )}
        {canProjects && (
          <div>
            <h3 className={styles.subheading}>Projects in progress{summary.completedProjects ? <span className={styles.muted} style={{ textTransform: "none", letterSpacing: 0, fontWeight: 500 }}> · {summary.completedProjects} completed</span> : null}</h3>
            {summary.projects.length ? summary.projects.map((project) => (
              <div key={project.id} className={styles.project}>
                <div className={styles.projectTop}>
                  <Link href={`/intern/dashboard/projects/${encodeURIComponent(project.id)}`}>{project.name}</Link>
                  <StatusPill status={project.status} />
                </div>
                <Meter value={project.progress} tone={project.daysLeft !== null && project.daysLeft < 0 ? "danger" : statusTone(project.status) === "neutral" ? "blue" : statusTone(project.status)} label={`${project.name}: ${project.progress}% done`} />
                <div className={styles.projectMeta}>
                  <span>{project.progress}% · {project.team} {project.team === 1 ? "intern" : "interns"}</span>
                  <span>{project.dueOn ? (project.daysLeft < 0 ? `${-project.daysLeft}d overdue` : project.daysLeft === 0 ? "Due today" : `Due ${formatDay(project.dueOn)}`) : "No due date"}</span>
                </div>
              </div>
            )) : <p className={styles.muted}>No projects in progress.</p>}
          </div>
        )}
      </div>
    </Widget>
  );
}

// ---------------------------------------------------------------------------------------------
const ACTION_META = {
  export: { icon: Download, tone: "blue", hint: "Summary as CSV", keys: ["E"] },
  applications: { icon: ClipboardCheck, tone: "purple", hint: "Open Applications", keys: ["G", "A"] },
  interns: { icon: Users, tone: "teal", hint: "Open Interns", keys: ["G", "I"] },
  certificates: { icon: Award, tone: "warning", hint: "Issue and review" },
  notifications: { icon: Megaphone, tone: "green", hint: "Notify interns" },
  projects: { icon: FolderKanban, tone: "blue", hint: "Open Projects", keys: ["G", "P"] },
  customize: { icon: LayoutGrid, tone: "neutral", hint: "Arrange this page", keys: ["C"] },
  shortcuts: { icon: Keyboard, tone: "neutral", hint: "All shortcuts", keys: ["?"] },
};
export function QuickActionsWidget({ actions, onAction, density, stagger }) {
  return (
    <Widget id="quick" title="Quick actions" icon={Zap} tone="blue" density={density} stagger={stagger} info="Shortcuts to common tasks. The keys shown work anywhere on this page.">
      <div className={styles.actions}>
        {actions.map((action) => {
          const meta = ACTION_META[action.id] || { icon: CheckCircle2, tone: "blue" };
          const Icon = meta.icon;
          return (
            <button key={action.id} type="button" className={toned(styles.action)} data-tone={meta.tone} onClick={() => onAction(action.id)} aria-keyshortcuts={meta.keys?.length === 1 ? meta.keys[0] : undefined}>
              <span className={styles.actionIcon} aria-hidden="true"><Icon size={18} /></span>
              <strong>{action.label}</strong>
              <span>{meta.keys ? meta.keys.map((key) => <Kbd key={key}>{key}</Kbd>) : <span className={styles.muted}>{meta.hint}</span>}</span>
            </button>
          );
        })}
      </div>
    </Widget>
  );
}
