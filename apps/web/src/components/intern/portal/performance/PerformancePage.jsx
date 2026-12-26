"use client";

import Link from "next/link";
import { ArrowRight, Award, CalendarCheck, CheckCircle2, ClipboardCheck, Flame, MessageSquareText, Route, ShieldCheck } from "lucide-react";
import { useInternQuery } from "@/components/intern/useInternQuery";
import { useInternship } from "@/components/intern/InternshipProvider";
import { dayLabel, dayOf, headlineNumbers, historyViews, paceView, ruleViews, waitLabel } from "@/lib/intern/performance-model.mjs";
import { EmptyState, ErrorState, KitProvider, KpiTile, Meter, Pill, Widget, cx, formatPercent, kitStyles } from "../../dashboard/kit";
import { Heading, Loading } from "../PortalUI";
import StandingHero from "./StandingHero";
import ScoreCard from "./ScoreCard";
import WorkCalendar from "./WorkCalendar";
import WeeklyCharts from "./WeeklyCharts";
import styles from "./performance.module.css";

const KPI_ICONS = { delivery: ClipboardCheck, quality: Award, attendance: CalendarCheck, streak: Flame };

/** An intern's own performance: when the next warnings and a suspension would come, what moves them, and their numbers. */
export default function PerformancePage() {
  const { ready, account } = useInternship();
  const query = useInternQuery("performance.mine", {}, { enabled: ready && account?.role === "intern" });
  const data = query.data;
  if (!ready || query.loading) return <Loading />;
  if (!data) return <KitProvider><ErrorState message={query.error || "Your performance couldn’t be loaded."} onRetry={query.refresh} /></KitProvider>;
  return (
    <KitProvider>
      <div className={styles.page}>
        <Heading title="Performance" description="Where you stand, what comes next, and your numbers so far. Only you and the internship team can see this." />
        {data.available ? <Dashboard data={data} /> : (
          <EmptyState icon={ShieldCheck} title="This page opens when your internship starts" action={<Link className={kitStyles.linkButton} href="/intern/portal">Back to dashboard</Link>}>
            Your standing, your score and your numbers will show here.
          </EmptyState>
        )}
      </div>
    </KitProvider>
  );
}

function Dashboard({ data }) {
  const rules = ruleViews(data), history = historyViews(data);
  return (
    <>
      <StandingHero data={data} />
      <div className={styles.pair} data-single={rules.length ? undefined : "true"}>
        {rules.length > 0 && <Rules rules={rules} />}
        <ScoreCard data={data} />
      </div>
      <div className={styles.kpis}>
        {headlineNumbers(data).map((item, index) => (
          <KpiTile key={item.id} label={item.label} value={item.value ?? 0} empty={item.value === null} icon={KPI_ICONS[item.id]} tone={item.tone} href={item.href || undefined} stagger={index}
            format={item.percent ? (value) => formatPercent(value) : (value) => `${Math.round(value)} ${item.unit}`} footnote={item.footnote} />
        ))}
      </div>
      <div className={styles.pair}>
        <WorkCalendar data={data} />
        <Progress data={data} />
      </div>
      <WeeklyCharts data={data} />
      <div className={styles.pair} data-single={data.outlook || history.length ? undefined : "true"}>
        <Feedback data={data} />
        {(data.outlook || history.length > 0) && <History rows={history} />}
      </div>
    </>
  );
}

/** Every rule that can lead to a warning, and where the intern is with each. */
function Rules({ rules }) {
  return (
    <Widget id="rules" title="What can lead to a warning" icon={ShieldCheck} tone="green" stagger={1}
      info="The check runs at 10:00 AM India time on working days. Everything it finds on one day goes into one warning.">
      <ul className={styles.rules}>
        {rules.map((rule) => (
          <li key={rule.code} data-state={rule.state}>
            <div className={styles.ruleText}><strong>{rule.title}</strong><p>{rule.detail}</p></div>
            <Pill tone={rule.tone}>{rule.pill}</Pill>
            {rule.href ? <Link className={styles.ruleLink} href={rule.href} aria-label={`${rule.cta}: ${rule.title}`}>{rule.cta} <ArrowRight size={13} aria-hidden="true" /></Link> : <span className={styles.ruleLink} aria-hidden="true" />}
          </li>
        ))}
      </ul>
    </Widget>
  );
}

function Progress({ data }) {
  const pace = paceView(data), { work, projects } = data;
  return (
    <Widget id="progress" title="Progress" icon={Route} tone="purple" stagger={5}
      info="Work approved counts the tasks and projects you’ve been given so far. More can be added as you go."
      status={pace.time === null && !work.total ? "empty" : "ready"} empty={<EmptyState icon={Route} title="Nothing to show yet">Your progress shows here once your internship starts.</EmptyState>}>
      <div className={styles.pace}>
        {pace.time !== null && <PaceRow label="Time passed" value={pace.time} tone="neutral" note={data.status === "Completed" ? "Finished" : pace.remainingDays ? `${pace.remainingDays} days left` : "Last day"} />}
        {pace.work !== null && <PaceRow label="Work approved" value={pace.work} tone="blue" note={`${work.approved} of ${work.total}`} />}
        {pace.note && <p className={styles.quiet}>{pace.note}</p>}
      </div>
      {projects.length > 0 && (
        <ul className={styles.projects}>
          {projects.map((project) => (
            <li key={project.id}>
              <Link href={`/intern/portal/projects/${encodeURIComponent(project.id)}`}><strong>{project.name}</strong><ArrowRight size={14} aria-hidden="true" /></Link>
              <Meter value={project.total ? Math.round((project.approved / project.total) * 100) : 0} tone={project.approved === project.total ? "green" : "blue"} label={`${project.name}: ${project.approved} of ${project.total} approved`} />
              <small>{project.approved} of {project.total} approved{project.inReview ? ` · ${project.inReview} in review` : ""}{project.changes ? ` · ${project.changes} to change` : ""}{project.overdue ? ` · ${project.overdue} overdue` : ""}{project.dueOn && !project.completed ? ` · due ${dayLabel(project.dueOn, { weekday: false })}` : ""}</small>
            </li>
          ))}
        </ul>
      )}
    </Widget>
  );
}

const PaceRow = ({ label, value, tone, note }) => (
  <div className={styles.paceRow}>
    <span><strong>{label}</strong><small>{note}</small></span>
    <b>{value}%</b>
    <Meter value={value} tone={tone} label={`${label}: ${value}%`} />
  </div>
);

function Feedback({ data }) {
  const { reviews, feedback } = data;
  return (
    <Widget id="feedback" title="Mentor feedback" icon={MessageSquareText} tone="blue" stagger={6}
      actions={reviews.handins > 0 && <Link className={kitStyles.linkButton} href="/intern/portal/submissions">See all</Link>}
      status={reviews.handins ? "ready" : "empty"} empty={<EmptyState icon={MessageSquareText} title="No feedback yet">Hand in work and your mentor’s comments show here.</EmptyState>}>
      <dl className={styles.facts}>
        <div><dt>Handed in</dt><dd>{reviews.handins}</dd></div>
        <div><dt>Reviewed</dt><dd>{reviews.decided}</dd></div>
        <div><dt>Rounds of changes</dt><dd>{reviews.changeRounds}</dd></div>
        <div><dt>Usual wait</dt><dd>{waitLabel(reviews.averageHours) || "—"}</dd></div>
      </dl>
      {feedback.length > 0 ? (
        <ul className={styles.feedback}>
          {feedback.map((item) => (
            <li key={item.id}>
              <div>
                {item.projectId ? <Link href={`/intern/portal/projects/${encodeURIComponent(item.projectId)}`}><strong>{item.title}</strong></Link> : <strong>{item.title}</strong>}
                <Pill tone={item.decision === "Approved" ? "green" : "warning"}>{item.decision}</Pill>
              </div>
              <p>{item.feedback}</p>
              <small>{dayLabel(dayOf(item.reviewedOn))}{item.version > 1 ? ` · version ${item.version}` : ""}</small>
            </li>
          ))}
        </ul>
      ) : <p className={styles.quiet}>No written comments yet.</p>}
    </Widget>
  );
}

function History({ rows }) {
  return (
    <Widget id="history" title="Warning history" icon={ShieldCheck} tone="warning" stagger={7} status={rows.length ? "ready" : "empty"}
      empty={<EmptyState icon={CheckCircle2} tone="green" title="No warnings so far">Any warning you get is kept here with its reasons and your reply.</EmptyState>}>
      <ol className={styles.history}>
        {rows.map((row) => (
          <li key={row.id} className={cx(kitStyles.toned, styles.event)} data-tone={row.tone}>
            <div className={styles.eventHead}><strong>{row.title}</strong>{row.tag && <Pill tone="neutral" dot={false}>{row.tag}</Pill>}<time dateTime={row.on}>{dayLabel(row.on, { year: true })}</time></div>
            {row.reasons.length > 0 && <ul>{row.reasons.map((reason, index) => <li key={index}><b>{reason.label}.</b> {reason.detail}</li>)}</ul>}
            {row.note && <p>{row.note}</p>}
            {row.withdrawReason && <p><b>Why it was withdrawn:</b> {row.withdrawReason}</p>}
            {row.reply && <blockquote><b>Your reply:</b> {row.reply}</blockquote>}
            {row.by && <small>{row.by}</small>}
          </li>
        ))}
      </ol>
    </Widget>
  );
}
