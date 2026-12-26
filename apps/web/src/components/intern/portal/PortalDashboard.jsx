"use client";

import Link from "next/link";
import {
  ArrowRight, ArrowUpRight, Bell, BriefcaseBusiness, CalendarClock, CalendarDays, CheckCircle2,
  CircleAlert, ClipboardCheck, ClipboardList, Clock3, Info, ListTodo, Medal, Sparkles, Video,
} from "lucide-react";
import { portalRepositoryAccess } from "@/lib/intern/repository-access.mjs";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "@/components/intern/useInternQuery";
import { ALL_BADGES, earnedBadges } from "@/lib/intern/badges.mjs";
import { journeyStepLabel, portalJourney } from "@/lib/intern/portal-journey.mjs";
import { projectProgress, workStatus, workTitle } from "@/lib/intern/project-work.mjs";
import { displayDate } from "@/lib/intern/schedule.mjs";
import { dueLabel, greeting, homeKpis, internshipProgress, nextSteps, taskSummary, daysUntil } from "@/lib/intern/portal-home-model.mjs";
import { PlanetArtwork } from "../dashboard/DashboardVisuals";
import { EmptyState, KitProvider, KpiTile, Meter, Pill, RelativeTime, StatusPill, Stepper, Widget, cx, formatPercent, formatToday, kitStyles } from "../dashboard/kit";
import { Loading, Notice, formatDate } from "./PortalUI";
import LearningResources from "./LearningResources";
import { MyTeamCard } from "./MyTeam";
import WeeklyCheckin from "./WeeklyCheckin";
import { DailyUpdate, useWorkStandards } from "./WorkStandards";
import { SlackPortalCard } from "./SlackConnection";
import { useHandbookStatus } from "./HandbookStatus";
import { TodayMeetingCard } from "./PortalAttendance";
import { PerformanceCard, PerformanceNudge } from "./performance/PerformanceCard";
import badgeStyles from "./badges.module.css";
import styles from "./home.module.css";

const TASK_TONE = { "Changes requested": "danger", "In progress": "blue", Todo: "neutral" };
const STEP_ICON = { danger: CircleAlert, warning: Clock3, blue: ListTodo, green: CheckCircle2, neutral: Info };

/** The candidate's home: where they are, what to do next, and their work at a glance. */
export default function PortalDashboard() {
  const { ready, account, my, data } = useInternship();
  const standards = useWorkStandards();
  const handbook = useHandbookStatus();
  const joined = my.application?.status === "Joined";
  const active = joined && my.intern?.status === "Active";
  const completed = my.intern?.status === "Completed";
  const suspended = joined && my.intern?.status === "Paused";
  const canViewWork = active || (joined && completed);
  const worklog = useInternQuery("worklog.mine", {}, { enabled: active && Boolean(standards.policy) });
  const checkins = useInternQuery("checkin.list", { applicationId: my.application?.id }, { enabled: active && Boolean(my.application?.id) });
  const attendance = useInternQuery("attendance.mine", {}, { enabled: canViewWork });
  const performance = useInternQuery("performance.mine", {}, { enabled: ["Active", "Paused", "Completed"].includes(my.intern?.status) });
  if (!ready) return <Loading />;

  const now = Date.now();
  const firstName = account?.name?.split(/\s+/)[0] || "there";
  const journey = portalJourney(my, now);
  const progress = internshipProgress(my, now);
  const tasks = taskSummary(my.tasks, now);
  const repository = portalRepositoryAccess(my.projects, my.application?.githubAccount, Boolean(data?.githubIntegration?.enabled));
  const steps = nextSteps({ my, journey, handbook, worklog: worklog.data, checkin: checkins.data, repository, standards }, now);
  const kpis = homeKpis({ my, attendancePercent: attendance.data?.summary?.percent ?? null }, now);
  const stepIndex = journey.steps.findIndex((step) => !step.done);
  const current = stepIndex === -1 ? journey.steps.length - 1 : stepIndex;
  const primary = steps[0] || (canViewWork ? { href: "/intern/portal/projects", cta: "Open my projects" } : { href: "/intern/portal/application", cta: "View my application" });
  const interview = my.interview?.status === "Scheduled" && Date.parse(my.interview.scheduledAt) > now ? my.interview : null;
  const unread = (my.notifications || []).filter((item) => item.unread !== false && !item.read && !item.readOn);

  return (
    <KitProvider>
      <div className={styles.home}>
        <section className={styles.hero} aria-labelledby="home-title">
          <div className={styles.heroText}>
            <p className={styles.eyebrow}><CalendarDays size={14} aria-hidden="true" /> {formatToday(now)}</p>
            <h1 id="home-title">{greeting(now)}, {firstName}</h1>
            <p className={styles.heroLead}>
              {my.application?.program || "Olentra Internship Program"}
              {my.intern?.mentorName ? <> · Mentor <strong>{my.intern.mentorName}</strong></> : null}
            </p>
            <div className={styles.heroMeta}>
              {suspended ? <Pill tone="danger">Suspended</Pill> : my.application && <StatusPill status={completed ? "Completed" : active ? "Active" : my.application.status} />}
              {progress && progress.phase === "running" && <Pill tone="blue" dot={false}>Day {progress.elapsedDays} of {progress.totalDays}</Pill>}
              {progress && progress.phase === "upcoming" && <Pill tone="purple" dot={false}>Starts {displayDate(progress.startOn)}</Pill>}
            </div>
            {primary.href && (
              primary.external
                ? <a className={styles.heroCta} href={primary.href} target="_blank" rel="noopener noreferrer">{primary.cta} <ArrowUpRight size={16} aria-hidden="true" /></a>
                : <Link className={styles.heroCta} href={primary.href}>{primary.cta} <ArrowRight size={16} aria-hidden="true" /></Link>
            )}
          </div>
          <div className={styles.heroJourney}>
            <h2 className={styles.srOnly}>Your journey</h2>
            {/* A declined or withdrawn journey stops where it ended; otherwise the bar names the step they're on. */}
            <Stepper label="Your internship journey" current={journey.closed ? -1 : completed ? journey.steps.length : current} reached={journey.closed ? journey.closed.at : undefined} closedLabel={journey.closed?.label} steps={journey.steps.map((step, index) => ({ id: String(index), label: journeyStepLabel(step) }))} />
            <p className={styles.stepNow} aria-hidden="true">{completed ? "Internship complete" : journey.closed ? journey.closed.label : `Step ${current + 1} of ${journey.steps.length} · ${journey.steps[current]?.done ? journey.steps[current].label : journey.steps[current]?.now || journeyStepLabel(journey.steps[current] || {})}`}</p>
            {progress && (
              <div className={styles.progress}>
                <div className={styles.progressHead}>
                  <span>{progress.phase === "upcoming" ? `Starts in ${progress.daysUntilStart} day${progress.daysUntilStart === 1 ? "" : "s"}` : progress.phase === "ended" ? "Internship complete" : `${progress.remainingDays} day${progress.remainingDays === 1 ? "" : "s"} left`}</span>
                  <span>{displayDate(progress.startOn)} – {displayDate(progress.endOn)}</span>
                </div>
                <Meter value={progress.percent} tone={progress.phase === "ended" ? "green" : "blue"} label={`Internship ${progress.percent}% through`} />
              </div>
            )}
          </div>
          <PlanetArtwork className={styles.heroArt} />
        </section>

        {my.offer?.pendingRevision && (
          <Notice><div><strong>Internship offer revision {Date.parse(my.offer.pendingRevision.expiresOn) <= now ? "deadline passed" : "awaiting your decision"}</strong><p>Your accepted offer remains in effect. Review the proposed changes in My application.</p></div><Link href="/intern/portal/application#schedule-revision">Review revised offer <ArrowRight size={14} /></Link></Notice>
        )}

        <PerformanceNudge data={performance.data} />
        <TodayMeetingCard />

        <div className={styles.kpis}>
          {kpis.map((kpi, index) => (
            <Kpi key={kpi.id} kpi={kpi} stagger={index} />
          ))}
        </div>

        <div className={styles.grid}>
          <div className={styles.mainCol}>
            <Widget id="next-steps" title="Next steps" icon={Sparkles} tone="purple" stagger={1}
              actions={steps.length > 0 && <span className={styles.count}>{steps.length}</span>}
              status={steps.length ? "ready" : "empty"}
              empty={suspended ? <EmptyState icon={CircleAlert} tone="danger" title="Your internship is suspended">Contact support to discuss coming back. Performance shows what led to it.</EmptyState> : <EmptyState icon={CheckCircle2} tone="green" title="You’re all caught up">{canViewWork ? "New tasks and feedback will show up here." : "We’ll let you know as soon as there’s something to do."}</EmptyState>}>
              <ol className={styles.steps}>
                {steps.map((step) => {
                  const Icon = STEP_ICON[step.tone] || ListTodo;
                  const inner = (
                    <>
                      <span className={cx(kitStyles.toned, styles.stepIcon)} data-tone={step.tone}><Icon size={16} aria-hidden="true" /></span>
                      <span className={styles.stepText}><strong>{step.title}</strong><small>{step.detail}</small></span>
                      <span className={styles.stepCta}>{step.cta}{step.external ? <ArrowUpRight size={14} aria-hidden="true" /> : <ArrowRight size={14} aria-hidden="true" />}</span>
                    </>
                  );
                  return (
                    <li key={step.id} data-tone={step.tone}>
                      {step.external ? <a className={styles.stepLink} href={step.href} target="_blank" rel="noopener noreferrer">{inner}</a> : <Link className={styles.stepLink} href={step.href}>{inner}</Link>}
                    </li>
                  );
                })}
              </ol>
            </Widget>

            {active && (
              <Widget id="up-next" title="Up next" icon={ClipboardList} stagger={2}
                actions={<Link className={kitStyles.linkButton} href="/intern/portal/projects">All projects</Link>}
                status={tasks.upNext.length ? "ready" : "empty"}
                empty={<EmptyState icon={CheckCircle2} tone="green" title="Nothing to do right now">{tasks.underReview ? `${tasks.underReview} submission${tasks.underReview === 1 ? " is" : "s are"} with your mentor.` : "Your mentor will add the next ones."}</EmptyState>}>
                <ul className={styles.tasks}>
                  {tasks.upNext.slice(0, 5).map((task) => {
                    const project = (my.projects || []).find((item) => item.id === task.projectId);
                    const days = daysUntil(task.dueOn, now);
                    return (
                      <li key={task.id}>
                        <Link href={`/intern/portal/projects/${encodeURIComponent(task.projectId)}`} className={styles.taskRow}>
                          <span className={styles.taskMain}>
                            <strong>{workTitle(task)}</strong>
                            <small>{project?.name || "Project"}{task.required === false ? " · Optional" : ""}</small>
                          </span>
                          <Pill tone={TASK_TONE[task.status] || "neutral"}>{workStatus(task) === "Todo" ? "To do" : workStatus(task)}</Pill>
                          <span className={styles.due} data-late={days != null && days < 0 ? "true" : undefined}>{dueLabel(task.dueOn, now) || "No due date"}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </Widget>
            )}

            {canViewWork && (my.projects || []).length > 0 && (
              <Widget id="my-projects" title="My projects" icon={BriefcaseBusiness} tone="purple" stagger={3}
                actions={<Link className={kitStyles.linkButton} href="/intern/portal/projects">View all</Link>}>
                <div className={styles.projects}>
                  {my.projects.slice(0, 4).map((project) => {
                    const work = projectProgress(my.tasks, project.id), { percent } = work;
                    return (
                      <Link key={project.id} href={`/intern/portal/projects/${encodeURIComponent(project.id)}`} className={styles.project}>
                        <span className={styles.projectTop}><strong>{project.name}</strong><StatusPill status={project.status} /></span>
                        <small>{work.tasks.length ? `${work.tasks.length} task${work.tasks.length === 1 ? "" : "s"}` : work.whole ? "Submitted as a whole" : "No tasks yet"} · {project.dueOn ? `due ${formatDate(project.dueOn)}` : "no due date"}</small>
                        <Meter value={percent} tone={percent === 100 ? "green" : "purple"} label={`${project.name}: ${work.label}`} />
                        <small className={styles.projectFoot}>{work.label}</small>
                      </Link>
                    );
                  })}
                </div>
              </Widget>
            )}

            {active && standards.policy && <div id="daily-update" className={styles.anchor}><DailyUpdate standards={standards} /></div>}
            {active && my.application?.id && <div id="weekly-checkin" className={styles.anchor}><WeeklyCheckin applicationId={my.application.id} /></div>}
            <LearningResources resources={my.resources} />
            {(canViewWork || (my.certificates || []).length > 0) && <Badges my={my} />}
          </div>

          <aside className={styles.sideCol} aria-label="At a glance">
            <PerformanceCard data={performance.data} />
            {interview && (
              <Widget id="interview" title="Your interview" icon={Video} tone="blue">
                <p className={styles.bigDate}>{new Date(interview.scheduledAt).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST</p>
                <p className={styles.muted}>In <RelativeTime value={interview.scheduledAt} />. Join from a quiet place with a working camera and microphone.</p>
                {interview.meetingUrl && <a className={styles.sideCta} href={interview.meetingUrl} target="_blank" rel="noopener noreferrer">Open meeting link <ArrowUpRight size={14} aria-hidden="true" /></a>}
              </Widget>
            )}
            {!canViewWork && (
              <Widget id="program" title="Your internship" icon={CalendarClock} tone="green">
                <dl className={styles.facts}>
                  <div><dt>Role</dt><dd>{my.application?.program || "—"}</dd></div>
                  <div><dt>Schedule</dt><dd>{my.offer?.schedule || (my.application?.schedule === "full_time" ? "Full-time" : my.application?.schedule === "part_time" ? "Part-time" : "—")}</dd></div>
                  <div><dt>Work mode</dt><dd>{my.application?.workMode === "remote" ? "Remote" : my.application?.workMode || "—"}</dd></div>
                  {my.offer?.startOn && <div><dt>Dates</dt><dd>{displayDate(my.offer.startOn)}{my.offer.endOn ? ` – ${displayDate(my.offer.endOn)}` : ""}</dd></div>}
                  {my.application?.appliedOn && <div><dt>Applied</dt><dd>{formatDate(my.application.appliedOn)}</dd></div>}
                </dl>
                <Link className={styles.sideCta} href="/intern/portal/application">My application <ArrowRight size={14} aria-hidden="true" /></Link>
              </Widget>
            )}
            {canViewWork && <MyTeamCard team={data?.myTeam} />}
            <SlackPortalCard />
            <Widget id="updates" title="Latest updates" icon={Bell} tone="warning"
              actions={unread.length > 0 && <Pill tone="warning" dot={false}>{unread.length} new</Pill>}
              status={(my.notifications || []).length ? "ready" : "empty"}
              empty={<EmptyState icon={Bell} tone="neutral" title="No updates yet">Updates about your application and internship will appear here.</EmptyState>}>
              <ul className={styles.updates}>
                {(my.notifications || []).slice(0, 4).map((item) => (
                  <li key={item.id} data-unread={unread.includes(item) || undefined}>
                    {item.href ? <Link href={item.href}><strong>{item.title}</strong></Link> : <strong>{item.title}</strong>}
                    <small>{item.body}</small>
                    <RelativeTime value={item.createdOn} className={styles.when} />
                  </li>
                ))}
              </ul>
            </Widget>
          </aside>
        </div>
      </div>
    </KitProvider>
  );
}

const shortDate = (civil) => new Date(`${civil}T12:00:00+05:30`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/** One headline number, shaped by the model (count, percent, date or a word). */
function Kpi({ kpi, stagger }) {
  const icons = { tasks: ClipboardCheck, review: Clock3, attendance: CalendarDays, days: CalendarClock, status: ClipboardCheck, applied: CalendarDays, start: CalendarClock, offer: Clock3, updates: Bell };
  if (kpi.text || kpi.civil !== undefined && kpi.value == null) {
    return (
      <article className={cx(kitStyles.toned, styles.textKpi)} data-tone={kpi.tone} aria-label={`${kpi.label}: ${kpi.text || (kpi.civil ? displayDate(kpi.civil) : "not set")}`}>
        <span className={styles.textKpiLabel}>{kpi.label}</span>
        <strong>{kpi.text || (kpi.civil ? shortDate(kpi.civil) : "—")}</strong>
        {kpi.footnote && <small>{kpi.footnote}</small>}
      </article>
    );
  }
  return (
    <KpiTile label={kpi.label} value={kpi.value ?? 0} empty={kpi.value == null} icon={icons[kpi.id]} tone={kpi.tone} href={kpi.href} stagger={stagger}
      format={kpi.format === "percent" ? (value) => formatPercent(value) : kpi.suffix ? (value) => `${Math.round(value)} ${kpi.suffix}` : undefined}
      footnote={kpi.footnote} />
  );
}

/** Badges earned so far, and how to earn the rest. */
function Badges({ my }) {
  const earned = new Map(earnedBadges(my).map((badge) => [badge.id, badge]));
  return (
    <Widget id="badges" title="Your badges" icon={Medal} tone="warning" actions={<span className={styles.count}>{earned.size} / {ALL_BADGES.length}</span>}>
      <ul className={badgeStyles.badges}>
        {ALL_BADGES.map((badge) => {
          const won = earned.get(badge.id);
          return (
            <li key={badge.id} className={badgeStyles.badge} data-badge-id={badge.id} data-earned={Boolean(won)} aria-label={`${badge.title}: ${won ? "earned" : `locked. ${badge.hint}`}`}>
              <span className={badgeStyles.medal} aria-hidden="true">{badge.icon}</span>
              <strong>{badge.title}</strong>
              <small>{won ? (won.earnedAt ? `Earned ${formatDate(won.earnedAt)}` : badge.description) : badge.hint}</small>
            </li>
          );
        })}
      </ul>
    </Widget>
  );
}
