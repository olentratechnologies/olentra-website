"use client";

import { useId, useMemo, useState } from "react";
import { CalendarDays, ChevronDown, Maximize2, Search } from "lucide-react";
import { useUrlParam } from "./kit";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import { ScheduleSwitch, useScheduleSwitch, useScope } from "./ScheduleSplit";
import { describeScope } from "@/lib/intern/batch-scope.mjs";
import { isNarrowed } from "@/lib/intern/snapshot-scope.mjs";
import { applicationsHref, hasStaffPermission } from "./staffAccess";
import { EmptyState, Modal, PageHeader, Panel, StatCards, Tabs } from "./DashboardUI";
import ui from "./pages.module.css";
import FeedbackSummary from "./FeedbackSummary";
import styles from "./analytics.module.css";

const number = value => Number(value || 0).toLocaleString("en-US");
const percent = (value, total) => total ? `${((value / total) * 100).toFixed(1)}%` : "0%";

/** A month's applications: all roles, or one role. */
const monthCount = (month, role) => (role === "all" ? month.applications ?? month["software-engineer"] ?? 0 : month.programs?.[role] ?? 0);

function ProgramPerformance({ months, role = "all", roleName = "All roles", large = false }) {
  const id = `program-bars-${useId().replace(/:/g, "")}`;
  const [hovered, setHovered] = useState(null);
  const maximum = Math.max(
    4,
    Math.ceil(Math.max(...months.map((month) => monthCount(month, role)), 0) / 4) * 4,
  );
  const chart = { left: 43, right: 624, top: 20, bottom: 239 };
  const groupWidth = (chart.right - chart.left) / Math.max(months.length, 1);
  const barWidth = Math.min(38, groupWidth * 0.56);
  const y = (value) =>
    chart.bottom - (value / maximum) * (chart.bottom - chart.top);
  const active = hovered === null ? null : months[hovered];

  return (
    <div className={`${styles.barChart} ${large ? styles.largeChart : ""}`}>
      <svg
        viewBox="0 0 648 280"
        preserveAspectRatio="none"
        role="img"
        aria-label={`Monthly applications: ${roleName}`}
        onMouseLeave={() => setHovered(null)}
      >
        <title>{`Monthly applications: ${roleName}`}</title>
        <defs>
          <linearGradient id={`${id}-blue`} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="var(--ad-chart-fill-1, #53c5ff)" />
            <stop offset="1" stopColor="var(--ad-chart-fill-1, #2481ff)" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3, 4].map((step) => {
          const value = (maximum * step) / 4;
          return (
            <g key={step}>
              <line
                x1={chart.left}
                x2={chart.right}
                y1={y(value)}
                y2={y(value)}
                stroke="var(--ad-chart-grid, #cfdbf8)"
                strokeDasharray={step ? "3 3" : undefined}
                strokeWidth=".8"
              />
              <text
                x="29"
                y={y(value) + 4}
                textAnchor="end"
                fontSize="11"
                fill="var(--ad-muted, #536b9e)"
              >
                {value >= 1000 ? `${value / 1000}K` : value}
              </text>
            </g>
          );
        })}
        {months.map((month, index) => {
          const center = chart.left + groupWidth * (index + 0.5);
          return (
            <g
              key={`${month.label}-${index}`}
              tabIndex={0}
              role="button"
              aria-label={`${month.month || month.label}: ${number(monthCount(month, role))} applications`}
              onFocus={() => setHovered(index)}
              onBlur={() => setHovered(null)}
              onMouseEnter={() => setHovered(index)}
              onClick={() => setHovered(index)}
            >
              <rect
                x={center - groupWidth * 0.44}
                y={chart.top}
                width={groupWidth * 0.88}
                height={chart.bottom - chart.top}
                fill={hovered === index ? "#759cff0b" : "transparent"}
                rx="6"
              />
              <rect
                x={center - barWidth / 2}
                y={y(monthCount(month, role))}
                width={barWidth}
                height={chart.bottom - y(monthCount(month, role))}
                rx="4"
                fill={`url(#${id}-blue)`}
              />
              <text
                x={center}
                y="263"
                textAnchor="middle"
                fontSize={months.length > 8 ? "9" : "11"}
                fill="var(--ad-muted, #536b9e)"
              >
                {month.label}
              </text>
            </g>
          );
        })}
      </svg>
      {active && (
        <div
          className={styles.chartTooltip}
          style={{
            left: `${Math.min(76, Math.max(6, ((hovered + 0.5) / months.length) * 100 - 9))}%`,
          }}
        >
          <strong>{active.label}</strong>
          <span>
            <i className={styles.blueDot} />
            {roleName} <b>{number(monthCount(active, role))}</b>
          </span>
        </div>
      )}
    </div>
  );
}

/** A link into Applications that keeps this page's Full-time / Part-time (the batch follows by itself). */
const withSchedule = (href, schedule) => (!href || schedule === "all" ? href : `${href}${href.includes("?") ? "&" : "?"}schedule=${schedule}`);

export default function AnalyticsPage() {
  const { data: everyone, account } = useDashboard();
  // Batch (top bar) → Full-time / Part-time: a narrowed view's numbers come from the server.
  const [schedule, setSchedule] = useScheduleSwitch();
  const { batch, params: scoped } = useScope(schedule);
  const narrowed = isNarrowed({ batch, schedule });
  const insights = useInternQuery("insights.staff", scoped, { enabled: narrowed });
  const data = narrowed ? { ...everyone, analytics: insights.data ?? null } : everyone;
  const canApplications = hasStaffPermission(account, "applications.read");
  // The open view lives in the address bar (?tab=statuses|skills|feedback).
  const [tabParam, setTab] = useUrlParam("tab", "overview");
  const tab = ["overview", "statuses", "skills", "feedback"].includes(tabParam) ? tabParam : "overview";
  const [range, setRange] = useState("6m");
  const [expanded, setExpanded] = useState(false);
  const [skillQuery, setSkillQuery] = useState("");
  const [role, setRole] = useState("all");
  // Roles with applicants to chart: everything but drafts (archived roles keep their history).
  const roles = (data.programs || []).filter((program) => program.status !== "draft");
  // With a single role, "all roles" is that role, so it is named as before.
  const roleName = role === "all" ? (roles.length === 1 ? roles[0].name : "All roles") : roles.find((program) => program.id === role)?.name || "Role";
  const stats = data.analytics || {}, counts = stats.statusCounts || {};
  const total = stats.totalApplications || 0;
  const months = (stats.months || []).slice(-({ "3m": 3, "6m": 6, "1y": 12 }[range]));
  const statuses = ["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Rejected", "Declined", "Withdrawn"];
  const skills = useMemo(() => (stats.skills || []).filter(skill => skill.name.toLowerCase().includes(skillQuery.trim().toLowerCase())), [stats.skills, skillQuery]);
  const highestSkill = Math.max(1, ...(stats.skills || []).map(skill => skill.count));
  const items = [
    { id: "applications", label: "Total applications", value: total, tone: "blue", icon: "users" },
    { id: "shortlisted", label: "Currently shortlisted", value: counts.Shortlisted || 0, tone: "purple", icon: "users" },
    { id: "selected", label: "Currently selected", value: counts.Selected || 0, tone: "green", icon: "check" },
    { id: "joined", label: "Joined", value: counts.Joined || 0, tone: "orange", icon: "users" },
  ];
  const chartHeader = <div className={styles.chartHeader}><h2>{role === "all" && roles.length !== 1 ? "Applications, all roles" : `${roleName} applications`}</h2>{roles.length > 1 && <label className={styles.rangeSelect}><select value={role} onChange={event => setRole(event.target.value)} aria-label="Role shown in the chart"><option value="all">All roles</option>{roles.map(program => <option key={program.id} value={program.id}>{program.name}</option>)}</select><ChevronDown size={14}/></label>}<div className={styles.chartHeaderRight}><button type="button" className={styles.iconButton} onClick={() => setExpanded(true)} aria-label="Expand applications chart"><Maximize2 size={16}/></button></div></div>;
  const statusPanel = <Panel className={styles.funnelPanel}><h2 className={styles.sectionTitle}>Current application status</h2><p className={styles.description}>Each application is counted in its current status.</p><div className={styles.skillsGrid}>{statuses.map((status, index) => <div className={styles.skillRow} key={status}><div><span className={styles.skillRank}>{String(index + 1).padStart(2, "0")}</span><strong>{status}</strong><span>{number(counts[status])}</span></div><div className={styles.skillBar}><span style={{ width: percent(counts[status] || 0, total), background: index % 2 ? "var(--ad-chart-gradient-2, linear-gradient(90deg,#ad8bff,#8764f4))" : "var(--ad-chart-gradient-1, linear-gradient(90deg,#69c6ff,#3e8aff))" }}/></div></div>)}</div></Panel>;
  return <div className={ui.page}>
    <PageHeader title="Analytics" description="Insights from real internship records"><label className={styles.rangeSelect}><CalendarDays size={16}/><select value={range} onChange={event => setRange(event.target.value)} aria-label="Monthly chart date range"><option value="3m">Last 3 Months</option><option value="6m">Last 6 Months</option><option value="1y">Last 12 Months</option></select><ChevronDown size={14}/></label></PageHeader>
    <Tabs label="Analytics views" value={tab} onChange={setTab} items={[{ id: "overview", label: "Overview" }, { id: "statuses", label: "Application Status" }, { id: "skills", label: "Skills Analysis" }, { id: "feedback", label: "Feedback" }]}/>
    <ScheduleSwitch view={schedule} onChoose={setSchedule} />
    {insights.error && <p role="alert" className={ui.muted}>The numbers for {describeScope({ batch, schedule })} couldn’t load. <button type="button" className={styles.linkButton} onClick={() => void insights.refresh()}>Try again</button></p>}
    <StatCards items={canApplications ? items.map(item => ({ ...item, href: withSchedule(applicationsHref(item.id), schedule) || undefined })) : items}/>
    {tab === "overview" && <div className={styles.analyticsGrid}><Panel className={styles.performancePanel}>{chartHeader}<ProgramPerformance months={months} role={role} roleName={roleName}/><div className={styles.chartFootnote}><span>Applications by calendar month</span><span>Totals above cover all time</span></div></Panel>{statusPanel}</div>}
    {tab === "statuses" && <div className={styles.analyticsGrid}>{statusPanel}<Panel className={styles.detailedFunnelPanel}><h2 className={styles.sectionTitle}>About these counts</h2><p className={styles.description}>These totals show current application statuses, including rejected and declined applications. They do not represent historical conversion rates.</p></Panel></div>}
    {tab === "feedback" && <FeedbackSummary/>}
    {tab === "skills" && <Panel className={styles.skillsPanel}><div className={styles.chartHeader}><div><h2>Skills across your talent pool</h2><p className={styles.description}>Skills recorded on all applications.</p></div><label className={styles.skillSearch}><Search size={16}/><input value={skillQuery} onChange={event => setSkillQuery(event.target.value)} placeholder="Find a skill..." aria-label="Search skills"/></label></div>{skills.length ? <div className={styles.skillsGrid}>{skills.map((skill, index) => <article className={styles.skillRow} key={skill.name}><div><span className={styles.skillRank}>{String(index + 1).padStart(2, "0")}</span><strong>{skill.name}</strong><span>{number(skill.count)} applicants</span></div><div className={styles.skillBar}><span style={{ width: `${skill.count / highestSkill * 100}%`, background: index % 2 ? "var(--ad-chart-gradient-2, linear-gradient(90deg,#ad8bff,#8764f4))" : "var(--ad-chart-gradient-1, linear-gradient(90deg,#69c6ff,#3e8aff))" }}/></div></article>)}</div> : <EmptyState title={skillQuery ? "No matching skills" : "No skills recorded yet"} description={skillQuery ? "Try another search." : "Skills appear here when applicants add them."}/>}</Panel>}
    <Modal open={expanded} onOpenChange={setExpanded} title="Program Performance" description={`Monthly applications: ${roleName}.`}><div className={styles.expandedChart}><ProgramPerformance months={months} role={role} roleName={roleName} large/></div></Modal>
  </div>;
}
