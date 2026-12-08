"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Award, Check, Hourglass, Inbox, Star, Users } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import { ScheduleSwitch, useScheduleSwitch, useScope } from "./ScheduleSplit";
import { describeScope } from "@/lib/intern/batch-scope.mjs";
import { isNarrowed, scopeSnapshot } from "@/lib/intern/snapshot-scope.mjs";
import { hasStaffPermission } from "./staffAccess";
import { exportCsv } from "./DashboardUI";
import { dashboardQuickActions } from "@/lib/intern/dashboard-insights.mjs";
import {
  agenda, attentionItems, civilDay, greeting, internsSummary, overviewKpis, pipeline, recentApplications,
  rolePerformance, summaryRows, topSkills,
} from "@/lib/intern/overview-model.mjs";
import { KitProvider, KpiTile, SrOnly, formatExact, useHotkeys, useNow, useStoredState } from "./kit";
import { DEFAULT_LAYOUT, WIDGETS, mergeLayout, packRows, visibleWidgets } from "./overview/layout.mjs";
import { CustomizeDialog, OverviewHeader, ShortcutsDialog } from "./overview/OverviewHeader";
import { TrendWidget } from "./overview/TrendWidget";
import {
  ActivityWidget, AgendaWidget, AttentionWidget, InternsWidget, PipelineWidget, QuickActionsWidget,
  RecentApplicationsWidget, RolesWidget, SkillsWidget,
} from "./overview/widgets";
import styles from "./overview/overview.module.css";

const KPI_ICONS = { inbox: Inbox, hourglass: Hourglass, star: Star, check: Check, users: Users, award: Award };

/**
 * The staff Overview (/intern/dashboard): headline numbers, what needs attention, the week ahead,
 * trends and the newest applications, built from the dashboard snapshot. Every number is worked out
 * in lib/intern/overview-model.mjs; the building blocks come from ./kit. Each staff member can hide,
 * reorder and densify sections (saved per account in this browser).
 */
export default function InternDashboard() {
  const { data: everyone, account, notify, setNotificationDialog, connected, reload, staffEvents, testMode } = useDashboard();
  const router = useRouter();
  const now = useNow(60_000);
  const isAdmin = account?.staffRole === "admin";
  const can = useCallback((permission) => hasStaffPermission(account, permission), [account]);
  // Batch (top bar) → Full-time / Part-time, like every intern page. The totals for a narrowed view
  // come from the server; the lists are the snapshot's rows in that batch and schedule.
  const [schedule, setSchedule] = useScheduleSwitch();
  const { batch, params: scoped } = useScope(schedule);
  const narrowed = isNarrowed({ batch, schedule });
  const insights = useInternQuery("insights.staff", scoped, { enabled: narrowed && can("overview.read") });
  const data = useMemo(() => (narrowed ? { ...scopeSnapshot(everyone, { batch, schedule }), analytics: insights.data ?? null } : everyone), [narrowed, everyone, batch, schedule, insights.data]);
  const context = { data, can, isAdmin };

  // When the data on screen last changed (the snapshot object is replaced on every update).
  const [updatedAt, setUpdatedAt] = useState(null);
  useEffect(() => { setUpdatedAt(Date.now()); }, [data]);

  // ---- Layout: order, hidden sections and density, saved per staff account ----
  const [savedLayout, setSavedLayout] = useStoredState(account?.id ? `olentra.intern.overview.v1:${account.id}` : null, DEFAULT_LAYOUT);
  const layout = useMemo(() => mergeLayout(savedLayout), [savedLayout]);
  const available = WIDGETS.filter((widget) => widget.available(context)).map((widget) => widget.id);
  const rows = packRows(visibleWidgets(layout, context));
  const density = layout.density;

  // ---- Everything the page shows, worked out once per update ----
  const kpis = useMemo(() => overviewKpis({ data, can, now }), [data, can, now]);
  const attention = useMemo(() => attentionItems({ data, can, isAdmin, now }), [data, can, isAdmin, now]);
  const days = useMemo(() => agenda({ data, can, isAdmin, now }), [data, can, isAdmin, now]);
  const flow = useMemo(() => pipeline(data.analytics, { canApplications: can("applications.read") }), [data.analytics, can]);
  const roles = useMemo(() => rolePerformance({ data, now }), [data, now]);
  const skills = useMemo(() => topSkills(data.analytics, 8), [data.analytics]);
  const summary = useMemo(() => internsSummary({ data, now, can }), [data, now, can]);

  // ---- Live: highlight applications as they arrive and say so to screen readers ----
  const [newIds, setNewIds] = useState(() => new Set());
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    if (!connected || !staffEvents || !can("applications.read")) return undefined;
    const timers = [];
    const stop = staffEvents.listen((event) => {
      if (event.event !== "intern.application_created" || !event.applicationId) return;
      setNewIds((ids) => new Set(ids).add(event.applicationId));
      setAnnouncement(`New application from ${event.name || "an applicant"}.`);
      timers.push(setTimeout(() => setNewIds((ids) => { const next = new Set(ids); next.delete(event.applicationId); return next; }), 90_000));
    });
    return () => { stop(); timers.forEach(clearTimeout); };
  }, [connected, staffEvents, can]);

  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const refresh = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true; setRefreshing(true);
    try { await reload(); setAnnouncement(`Overview refreshed at ${formatExact(Date.now())}.`); }
    finally { refreshingRef.current = false; setRefreshing(false); }
  }, [reload]);

  // ---- Export and print ----
  const exportData = useCallback((kind) => {
    const stamp = civilDay(Date.now());
    if (kind === "applications" && can("applications.read")) {
      const rowsToExport = recentApplications(data.applications, { limit: Infinity, now: Date.now() });
      exportCsv(`olentra-applications-${stamp}.csv`, ["Name", "Email", "Role", "Received (IST)", "Status", "AI recommendation"],
        rowsToExport.map((row) => [row.name, row.email, row.program, row.receivedAt ? formatExact(row.receivedAt) : row.appliedOn, row.status, row.aiRecommendation || ""]));
      notify(`Exported ${rowsToExport.length} recent applications.`);
      return;
    }
    const table = summaryRows({ kpis, flow: data.analytics ? flow : null, roles: data.analytics ? roles : [] });
    exportCsv(`olentra-overview-${stamp}.csv`, table[0], table.slice(1));
    notify("Your overview summary has been exported.");
  }, [can, data.applications, data.analytics, kpis, flow, roles, notify]);
  const print = useCallback(() => {
    const root = document.documentElement;
    const done = () => { root.removeAttribute("data-printing"); window.removeEventListener("afterprint", done); };
    root.setAttribute("data-printing", "overview");
    window.addEventListener("afterprint", done);
    window.print();
  }, []);

  // ---- Dialogs and keyboard ----
  const [customizing, setCustomizing] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const go = useCallback((path, permission) => { if (!permission || can(permission)) router.push(path); }, [can, router]);
  useHotkeys({
    "g a": () => go("/intern/dashboard/applications", "applications.read"),
    "g i": () => go("/intern/dashboard/interns", "interns.read"),
    "g p": () => go("/intern/dashboard/projects", can("projects.summary") ? "projects.summary" : "projects.read"),
    "g n": () => go("/intern/dashboard/analytics", "overview.read"),
    r: refresh,
    e: () => exportData("summary"),
    c: () => setCustomizing(true),
    "?": () => setShortcutsOpen((open) => !open),
  }, { inDialogs: ["?"] });

  const quickActions = [
    ...dashboardQuickActions({ isAdmin, can }),
    ...(can("projects.read") || can("projects.summary") ? [{ id: "projects", label: "Projects" }] : []),
    { id: "customize", label: "Customize overview" },
    { id: "shortcuts", label: "Keyboard shortcuts" },
  ];
  const quickAction = (id) => {
    if (id === "export") exportData("summary");
    else if (id === "notifications") setNotificationDialog(true);
    else if (id === "customize") setCustomizing(true);
    else if (id === "shortcuts") setShortcutsOpen(true);
    else router.push(`/intern/dashboard/${id}`);
  };

  const widgets = {
    attention: (props) => <AttentionWidget items={attention} {...props} />,
    agenda: (props) => <AgendaWidget days={days} {...props} />,
    trend: (props) => <TrendWidget analytics={data.analytics} programs={data.programs} {...props} />,
    pipeline: (props) => <PipelineWidget flow={flow} {...props} />,
    recent: (props) => <RecentApplicationsWidget applications={data.applications} programs={data.programs} truncated={Boolean(data.truncated?.applications)} newIds={newIds} now={now} {...props} />,
    activity: (props) => <ActivityWidget activity={data.activity || []} now={now} {...props} />,
    roles: (props) => <RolesWidget rows={roles} canManage={can("programs.view")} {...props} />,
    skills: (props) => <SkillsWidget skills={skills} {...props} />,
    interns: (props) => <InternsWidget summary={summary} canInterns={can("interns.read")} canProjects={can("projects.read") || can("projects.summary")} {...props} />,
    quick: (props) => <QuickActionsWidget actions={quickActions} onAction={quickAction} {...props} />,
  };

  return (
    <KitProvider>
      <div className={styles.page} data-density={density} data-print-root>
        <OverviewHeader
          greeting={greeting(now)} name={data.user.firstName} programName={data.settings.programName} now={now}
          connected={connected} updatedAt={updatedAt} refreshing={refreshing} onRefresh={refresh}
          onExport={exportData} onPrint={print} onCustomize={() => setCustomizing(true)} onShortcuts={() => setShortcutsOpen(true)}
          canExportApplications={can("applications.read")} testMode={testMode}
        />
        <ScheduleSwitch view={schedule} onChoose={setSchedule} />
        {insights.error && <p role="alert" className={styles.scopeError}>The numbers for {describeScope({ batch, schedule })} couldn’t load. <button type="button" onClick={() => void insights.refresh()}>Try again</button></p>}
        {kpis.length > 0 && (
          <section className={styles.kpis} aria-label="Headline numbers" style={{ "--kpi-count": kpis.length }}>
            {kpis.map((tile, index) => <KpiTile key={tile.id} {...tile} icon={KPI_ICONS[tile.icon]} density={density} stagger={index} />)}
          </section>
        )}
        <div className={styles.rows}>
          {rows.map((row, rowIndex) => (
            <div key={row.ids.join("+")} className={styles.row} data-pattern={row.pattern}>
              {row.ids.map((id, index) => <Fragment key={id}>{widgets[id]({ density, stagger: Math.min(10, kpis.length + rowIndex * 2 + index) })}</Fragment>)}
            </div>
          ))}
        </div>
        <SrOnly aria-live="polite">{announcement}</SrOnly>
      </div>
      <CustomizeDialog open={customizing} onOpenChange={setCustomizing} layout={layout} onChange={setSavedLayout} onReset={() => setSavedLayout(DEFAULT_LAYOUT)} available={available} />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </KitProvider>
  );
}
