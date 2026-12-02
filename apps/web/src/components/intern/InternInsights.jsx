"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownRight, ArrowUpRight, BriefcaseBusiness, ChevronDown, ChevronLeft, ChevronRight, FileText, Minus, Radio, Sparkles, UserCheck, Users } from "lucide-react";
import useInternInsights from "./useInternInsights";
import { ALL_ROLES, RANKING_PREVIEW, funnelRows, monthChange, percent, roleRanking, scopeView, shortRoleName } from "@/lib/intern/insights-view.mjs";
import styles from "./intern-insights.module.css";

const format = new Intl.NumberFormat("en-IN");
const FEED_ITEMS = 6;
const TOP_SKILLS = 6;

function useNow(interval = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return now;
}

function relativeTime(iso, now) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 min ago" : `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

function skillName(value) {
  const name = String(value || "").trim();
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : "";
}

/** Matches the server's public rule: a first name plus a last initial. */
function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((part) => part.charAt(0)).join("").toUpperCase();
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

/** Counts from the previous value to the new one and briefly highlights the change. */
function LiveNumber({ value, className = "" }) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(value);
  const [flash, setFlash] = useState(false);
  const previous = useRef(value);
  useEffect(() => {
    const from = previous.current;
    previous.current = value;
    if (from === value) return undefined;
    if (reduced) { setShown(value); return undefined; }
    setFlash(true);
    const started = performance.now(), duration = 700;
    let frame = requestAnimationFrame(function step(now) {
      const progress = Math.min(1, (now - started) / duration), eased = 1 - (1 - progress) ** 3;
      setShown(Math.round(from + (value - from) * eased));
      if (progress < 1) frame = requestAnimationFrame(step);
    });
    const timer = setTimeout(() => setFlash(false), 1400);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [value, reduced]);
  return <span className={`${className} ${flash ? styles.flash : ""}`}>{format.format(shown)}</span>;
}

function Skeleton() {
  return (
    <div className={styles.skeleton} aria-hidden="true">
      <div className={styles.kpis}>{[0, 1, 2, 3].map((index) => <div key={index} className={styles.skeletonBlock} />)}</div>
      <div className={`${styles.skeletonBlock} ${styles.skeletonTall}`} />
    </div>
  );
}

/** The four headline numbers across every role. */
function KpiTiles({ insights }) {
  const totals = insights.totals || {};
  const tiles = [
    { icon: FileText, label: "Applications", value: totals.applied || 0, note: `${format.format(insights.thisMonth || 0)} this month` },
    { icon: BriefcaseBusiness, label: "Roles in this intake", value: insights.programs.length, note: insights.programs.length === 1 ? "1 internship role" : `${insights.programs.length} internship roles` },
    { icon: Users, label: "Shortlisted", value: totals.shortlisted || 0, note: `${percent(totals.shortlisted, totals.applied)}% of applicants` },
    { icon: UserCheck, label: "Interns onboarded", value: totals.onboarded || 0, note: `${format.format(totals.certified || 0)} certified · ${format.format(totals.projects || 0)} projects` },
  ];
  return (
    <ul className={styles.kpis} role="list">
      {tiles.map(({ icon: Icon, label, value, note }) => (
        <li key={label} className={styles.kpi}>
          <span className={styles.kpiLabel}><Icon size={15} aria-hidden="true" />{label}</span>
          <LiveNumber value={value} className={styles.kpiValue} />
          <span className={styles.kpiNote}>{note}</span>
        </li>
      ))}
    </ul>
  );
}

/** Pick every role together or one role. Scrolls sideways when the roles don't fit. */
function RoleFilter({ programs, value, onChange }) {
  const scroller = useRef(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const element = scroller.current;
    if (!element) return undefined;
    const update = () => setEdges({ start: element.scrollLeft > 4, end: element.scrollLeft + element.clientWidth < element.scrollWidth - 4 });
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => { element.removeEventListener("scroll", update); observer.disconnect(); };
  }, [programs.length]);
  // Keep the chosen role's chip in view, also when it was picked from the "by role" list.
  useEffect(() => {
    const element = scroller.current;
    const chip = element?.querySelector(`[data-role="${CSS.escape(value)}"]`);
    if (!element || !chip) return;
    const left = chip.offsetLeft - element.offsetLeft, right = left + chip.offsetWidth;
    if (left < element.scrollLeft + 8) element.scrollTo({ left: Math.max(0, left - 48), behavior: "smooth" });
    else if (right > element.scrollLeft + element.clientWidth - 8) element.scrollTo({ left: right - element.clientWidth + 48, behavior: "smooth" });
  }, [value]);
  const options = [{ id: ALL_ROLES, name: "All roles" }, ...programs];
  const move = (direction) => scroller.current?.scrollBy({ left: direction * Math.max(160, scroller.current.clientWidth * 0.6), behavior: "smooth" });
  function onKeyDown(event) {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(event.key in keys)) return;
    event.preventDefault();
    const index = options.findIndex((option) => option.id === value);
    const next = options[(index + keys[event.key] + options.length) % options.length];
    onChange(next.id);
    scroller.current?.querySelector(`[data-role="${CSS.escape(next.id)}"]`)?.focus();
  }
  return (
    <div className={styles.filter} data-start={edges.start || undefined} data-end={edges.end || undefined}>
      {edges.start && <button type="button" className={styles.filterArrow} data-side="start" onClick={() => move(-1)} aria-label="Show earlier roles"><ChevronLeft size={16} aria-hidden="true" /></button>}
      <div className={styles.filterTrack} ref={scroller} role="radiogroup" aria-label="Show numbers for" onKeyDown={onKeyDown}>
        {options.map((option) => {
          const selected = option.id === value;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              data-role={option.id}
              className={styles.chip}
              style={option.accent ? { "--chip-accent": option.accent } : undefined}
              onClick={() => onChange(option.id)}
              title={option.name}
            >
              {option.accent && <span className={styles.dot} aria-hidden="true" />}
              {option.id === ALL_ROLES ? option.name : shortRoleName(option.name)}
            </button>
          );
        })}
      </div>
      {edges.end && <button type="button" className={styles.filterArrow} data-side="end" onClick={() => move(1)} aria-label="Show more roles"><ChevronRight size={16} aria-hidden="true" /></button>}
    </div>
  );
}

function Funnel({ view }) {
  const rows = funnelRows(view);
  return (
    <div className={styles.funnelBlock}>
      <h4 className={styles.blockTitle}>Selection funnel</h4>
      <ol className={styles.funnel}>
        {rows.map((row) => (
          <li key={row.id} className={styles.funnelRow}>
            <span className={styles.funnelLabel}>{row.label}</span>
            <span className={styles.funnelBar} aria-hidden="true"><span style={{ width: `${row.id === "applied" ? (view.applied ? 100 : 0) : row.share}%` }} /></span>
            <LiveNumber value={row.value} className={styles.funnelValue} />
            <span className={styles.funnelShare}>{row.id === "applied" ? "" : `${row.share}%`}</span>
          </li>
        ))}
      </ol>
      {!view.stages && (
        <p className={styles.stageNote}>Stage numbers appear once this role has 10 applications, so no one applicant can be singled out.</p>
      )}
    </div>
  );
}

function TrendChart({ view }) {
  const peak = Math.max(1, ...view.months.map((month) => month.count));
  const change = monthChange(view.thisMonth, view.lastMonth);
  const ChangeIcon = change.direction === "up" ? ArrowUpRight : change.direction === "down" ? ArrowDownRight : Minus;
  const busy = view.months.filter((month) => month.count > 0);
  const summary = busy.length
    ? `Applications per month for ${view.name}, last 12 months: ${busy.map((month) => `${month.label} ${month.count}`).join(", ")}.`
    : `No applications for ${view.name} in the last 12 months.`;
  return (
    <div className={styles.trendBlock}>
      <div className={styles.trendHead}>
        <h4 className={styles.blockTitle}>Applications, last 12 months</h4>
        <span className={styles.trendNow}>
          <b>{format.format(view.thisMonth)}</b> this month
          <span className={styles.change} data-direction={change.direction}><ChangeIcon size={12} aria-hidden="true" />{change.label}</span>
        </span>
      </div>
      <div className={styles.chart} role="img" aria-label={summary}>
        {view.months.map((month, index) => (
          <span key={month.month || index} className={styles.chartColumn} data-current={index === view.months.length - 1 || undefined}>
            <span className={styles.chartBar} style={{ height: `${month.count ? Math.max(4, Math.round((month.count / peak) * 100)) : 2}%` }} />
            <span className={styles.chartLabel}>{month.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function TopSkills({ insights }) {
  const skills = (insights.topSkills || []).slice(0, TOP_SKILLS);
  if (!skills.length) return null;
  return (
    <div className={styles.skills}>
      <h4 className={styles.blockTitle}>Top skills among applicants</h4>
      <ul role="list">
        {skills.map((skill) => <li key={skill.name}>{skillName(skill.name)} <span>{format.format(skill.count)}</span></li>)}
      </ul>
    </div>
  );
}

function RoleRanking({ insights, value, onSelect }) {
  const rows = useMemo(() => roleRanking(insights), [insights]);
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? rows : rows.slice(0, RANKING_PREVIEW);
  return (
    <article className={styles.card}>
      <header className={styles.cardHead}>
        <h3>Applications by role</h3>
        <p>Share of all applications. Select a role to see its pipeline.</p>
      </header>
      <ol className={styles.ranking}>
        {shown.map((row) => (
          <li key={row.id}>
            <button type="button" className={styles.rankRow} style={{ "--row-accent": row.accent }} aria-pressed={value === row.id} onClick={() => onSelect(value === row.id ? ALL_ROLES : row.id)}>
              <span className={styles.rankName}><span className={styles.dot} aria-hidden="true" />{row.name}</span>
              <span className={styles.rankBar} aria-hidden="true"><span style={{ width: `${row.share}%` }} /></span>
              <span className={styles.rankValue}>{format.format(row.applied)}</span>
              <span className={styles.rankShare}>{row.share}%</span>
            </button>
          </li>
        ))}
      </ol>
      {rows.length > RANKING_PREVIEW && (
        <button type="button" className={styles.showAll} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer roles" : `Show all ${rows.length} roles`}
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      )}
      <TopSkills insights={insights} />
    </article>
  );
}

function ActivityFeed({ insights, now }) {
  const programs = insights.programs;
  const recent = (insights.recent || []).slice(0, FEED_ITEMS);
  return (
    <article className={styles.card}>
      <header className={styles.cardHead}>
        <h3>Live activity</h3>
        <p>Recent applications this intake. First name and last initial only.</p>
      </header>
      {recent.length ? (
        <ol className={styles.feed} aria-live="polite">
          {recent.map((item, index) => {
            const role = programs.find((program) => program.id === item.programId);
            return (
              <li key={`${item.at}:${item.programId}:${index}`} className={styles.feedItem} style={role?.accent ? { "--row-accent": role.accent } : undefined}>
                <span className={styles.feedAvatar} aria-hidden="true">{initials(item.name) || "·"}</span>
                <span className={styles.feedText}>
                  <b>{item.name || "Someone"}</b>
                  <span className={styles.feedRole}><span className={styles.dot} aria-hidden="true" />{role ? shortRoleName(role.name) : "Olentra internship"}</span>
                </span>
                <time className={styles.feedTime} dateTime={item.at}>{relativeTime(item.at, now)}</time>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className={styles.firstNote}><Sparkles size={15} aria-hidden="true" /> Be among the first to apply this intake.</p>
      )}
    </article>
  );
}

const PROCESS = [
  { title: "Application review", detail: "Our team checks your application for completeness and eligibility." },
  { title: "Rigorous screening", detail: "We assess your skills, experience, problem-solving, and potential to contribute to the program." },
  { title: "Offer", detail: "Selected candidates receive an offer." },
  { title: "Onboarding", detail: "Get ready to join your program." },
];

function ProcessSteps() {
  return (
    <section className={styles.process} aria-labelledby="application-timeline-title">
      <header className={styles.cardHead}>
        <h3 id="application-timeline-title">From application to onboarding</h3>
        <p>Follow your progress in your candidate portal.</p>
      </header>
      <ol className={styles.processSteps}>
        {PROCESS.map((step, index) => (
          <li key={step.title}>
            <span className={styles.processNumber} aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
            <h4>{step.title}</h4>
            <p>{step.detail}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function InternInsights() {
  const { insights, live, error } = useInternInsights();
  const now = useNow();
  const [scope, setScope] = useState(ALL_ROLES);
  const programs = insights?.programs || [];
  // A role that closes while the page is open drops back to every role.
  const activeScope = scope === ALL_ROLES || programs.some((program) => program.id === scope) ? scope : ALL_ROLES;
  const view = insights ? scopeView(insights, activeScope) : null;
  const updatedLabel = insights?.updatedAt ? `Updated ${relativeTime(insights.updatedAt, now) || "just now"}` : "Live program data";
  const totals = insights?.totals;

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <div className={styles.intro}>
          <span className={styles.eyebrow}>The program in numbers</span>
          <h2 id="insights-title">Internship insights<span>.</span></h2>
          <p>A closer look at the people, progress, and possibilities at Olentra.</p>
        </div>
        <div className={styles.status} aria-live="polite">
          <span className={`${styles.livePill} ${live ? styles.isLive : ""}`}>
            <Radio size={12} aria-hidden="true" />
            {live ? "Live" : error ? "Unavailable" : "Connecting…"}
          </span>
          {live && insights.viewers > 0 && (
            <span className={styles.viewers}>
              <Users size={12} aria-hidden="true" />
              <b>{format.format(insights.viewers)}</b> viewing now
            </span>
          )}
        </div>
      </div>

      {!insights ? (
        error ? <p className={styles.emptyNote}>Live insights are temporarily unavailable. Please check back shortly.</p> : <Skeleton />
      ) : !programs.length ? (
        <p className={styles.firstNote}><Sparkles size={15} aria-hidden="true" /> Insights will appear here once a role opens.</p>
      ) : (
        <div className={styles.body}>
          <p className={styles.srOnly} aria-live="polite">{`${totals.applied} applications, ${totals.shortlisted} shortlisted, ${totals.onboarded} onboarded, ${totals.certified} certified.`}</p>
          <KpiTiles insights={insights} />

          <section className={styles.pipeline} style={{ "--role-accent": view.accent }} aria-labelledby="insights-pipeline-title">
            <div className={styles.pipelineHead}>
              <h3 id="insights-pipeline-title">Selection pipeline</h3>
              <span className={styles.updated}>{updatedLabel}</span>
            </div>
            {programs.length > 1 && <RoleFilter programs={programs} value={activeScope} onChange={setScope} />}
            <div className={styles.pipelineBody}>
              <Funnel view={view} />
              <TrendChart view={view} />
            </div>
          </section>

          <div className={styles.split}>
            {programs.length > 1 ? <RoleRanking insights={insights} value={activeScope} onSelect={setScope} /> : <article className={styles.card}><TopSkills insights={insights} /></article>}
            <ActivityFeed insights={insights} now={now} />
          </div>

          <ProcessSteps />
        </div>
      )}
    </div>
  );
}
