"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CalendarCheck2, CheckCircle2, Copy, Download, ExternalLink, FileSpreadsheet, Filter, MoreHorizontal, PanelRightOpen, PauseCircle,
  PlayCircle, Rows3, Rows4, SearchX, Send, ShieldAlert, UserMinus, Users, XCircle,
} from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import { useDashboard } from "../DashboardProvider";
import { hasStaffPermission } from "../staffAccess";
import { AiRecommendationBadge, AiScore, exportCsv } from "../DashboardUI";
import ResumeViewer from "../ResumeViewer";
import { ProfileLinks } from "../public-assignments/CandidateProfile";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { StandingBadge, WarningsOverview } from "../WorkStandards";
import { ScheduleBadge, ScheduleBanner, useScope } from "../ScheduleSplit";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import {
  CSV_HEADERS, PAGE_SIZES, TAB_LABELS, csvRows, filterChips, internTimeline, pageSummary, readListState,
  rowActions, shapeIntern, writeListState,
} from "@/lib/intern/interns-model.mjs";
import {
  Avatar, Button, ConfirmDialog, EmptyState, ErrorState, FilterChip, IconButton, KitProvider, KpiTile, Meter, Menu, Pager,
  SearchField, Segmented, Skeleton, SortHeader, SrOnly, StatusPill, Tip, ariaSort, cx, formatNumber, kitStyles, useHotkeys,
  useStoredState,
} from "../kit";
import { InternDrawer } from "./InternDrawer";
import styles from "./interns.module.css";

const STATUS_TILES = [
  { id: "all", label: "All interns", tone: "blue", icon: Users, hint: "Everyone in this view, in any status." },
  { id: "active", label: "Active", tone: "green", icon: PlayCircle, hint: "Internship running now." },
  { id: "paused", label: "Paused", tone: "warning", icon: PauseCircle, hint: "Paused by an admin or by the warnings policy." },
  { id: "completed", label: "Completed", tone: "purple", icon: CheckCircle2, hint: "Finished their internship." },
  { id: "dropped", label: "Dropped", tone: "danger", icon: XCircle, hint: "Left before finishing." },
];
const MENU_ICONS = { details: PanelRightOpen, profile: ExternalLink, message: Send, checkins: CalendarCheck2, standing: ShieldAlert, complete: CheckCircle2, reactivate: PlayCircle, drop: UserMinus };
const MAX_EXPORT_PAGES = 50;

/**
 * The Interns workspace for one schedule view (full-time, part-time or all): status tiles, the work
 * standards strip, a searchable, sortable, filterable list (state kept in the address bar so views
 * can be shared) and a quick-view drawer with standing, check-ins and messages.
 */
export default function InternsWorkspace({ view, chooseView }) {
  const { data, query: topSearch = "", notify, updateIntern, commands, account } = useDashboard();
  const router = useRouter();
  const isAdmin = account?.staffRole === "admin";
  const access = useMemo(() => ({
    isAdmin,
    canApplications: hasStaffPermission(account, "applications.read"),
    canMessage: hasStaffPermission(account, "messages.interns"),
    canStanding: isAdmin || hasStaffPermission(account, "interns.read"),
    // Skills, bio and work links in the list and drawer, for staff who form teams.
    canProfiles: hasStaffPermission(account, "interns.profiles"),
    // Joined interns' résumés: "View intern résumés", or full résumé access.
    canResumes: hasStaffPermission(account, "interns.resumes") || (hasStaffPermission(account, "applications.read") && hasStaffPermission(account, "resumes.read")),
    // On-demand project requests (project-library/RequestProject.jsx).
    canRequestProject: hasStaffPermission(account, "projects.manage") && hasStaffPermission(account, "interns.read"),
    canAssignLibrary: hasStaffPermission(account, "projects.manage") && hasStaffPermission(account, "tasks.manage"),
  }), [account, isAdmin]);

  // ---- List state, mirrored in the address bar ----
  // Read through the router: after a navigation, window.location only changes once this render commits.
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => readListState(searchParams.toString()));
  const update = useCallback((patch, keepPage = false) => setState((current) => ({ ...current, ...patch, page: keepPage ? (patch.page ?? current.page) : 1 })), []);
  useEffect(() => {
    const next = `${window.location.pathname}${writeListState(state, window.location.search)}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [state]);
  const [prefs, setPrefs] = useStoredState(account?.id ? `olentra.intern.interns.v1:${account.id}` : null, { density: "comfortable" });

  const search = useInternSearch(state.search);
  const globalSearch = useInternSearch(topSearch);
  const scope = useScope(view);
  const params = { ...scope.params, search, query: globalSearch, programId: state.track };
  const listQuery = useInternQuery("intern.list", { ...params, status: state.status, page: state.page, pageSize: state.size, sortField: state.sort, sortDirection: state.dir });
  const summaryQuery = useInternQuery("intern.list", { ...params, status: "all", page: 1, pageSize: 1 });
  const mentorsQuery = useInternQuery("staff.mentors", {}, { enabled: isAdmin });
  const mentors = mentorsQuery.data || [];
  // While a new page, sort or filter loads, keep showing the last result (with a progress bar)
  // instead of flashing back to loading placeholders.
  const lastListing = useRef(null), lastSummary = useRef(null);
  if (listQuery.data) lastListing.current = listQuery.data;
  if (summaryQuery.data) lastSummary.current = summaryQuery.data;
  const listing = listQuery.data || lastListing.current || { items: [], total: 0 };
  const interns = useMemo(() => listing.items.map(shapeIntern), [listing.items]);
  // The résumé open in the viewer ({ id: application id, name }).
  const [resumeOf, setResumeOf] = useState(null);
  const topSkills = access.canProfiles ? listing.counts?.skills || [] : [];
  const summary = summaryQuery.data || lastSummary.current;
  const switching = !listQuery.data && Boolean(lastListing.current);
  const statusCounts = summary?.counts?.statuses || {};
  const counts = { all: summary?.total ?? null, active: statusCounts.Active || 0, paused: statusCounts.Paused || 0, completed: statusCounts.Completed || 0, dropped: statusCounts.Dropped || 0 };
  const programs = (data.programs || []).filter((program) => program.status !== "draft");
  const programColor = useCallback((id) => programs.find((program) => program.id === id)?.color || "var(--ad-blue)", [programs]);
  const chips = filterChips(state, programs);
  const filtersInUse = Number(state.track !== "all");

  // Keep the page inside the result once the total is known.
  useEffect(() => {
    if (!listQuery.data || state.page <= 1) return;
    const last = Math.max(1, Math.ceil(listQuery.data.total / state.size));
    if (state.page > last) update({ page: last }, true);
  }, [listQuery.data, state.page, state.size, update]);

  // ---- Selection (this page) ----
  const [selected, setSelected] = useState(() => new Set());
  useEffect(() => { setSelected(new Set()); }, [state.status, state.search, state.track, state.page, state.size, state.sort, state.dir, view, scope.batch]);
  const allOnPage = interns.length > 0 && interns.every((intern) => selected.has(intern.id));
  const toggleAll = () => setSelected(allOnPage ? new Set() : new Set(interns.map((intern) => intern.id)));
  const toggleOne = (id) => setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const selectedRows = interns.filter((intern) => selected.has(intern.id));

  // ---- Drawer: ?intern=<applicationId>&panel=…, and the older ?standing=<applicationId> links ----
  const [drawer, setDrawer] = useState(() => {
    if (typeof window === "undefined") return null;
    const query = new URLSearchParams(window.location.search);
    const standing = query.get("standing"), intern = query.get("intern");
    if (standing && access.canStanding) return { applicationId: standing, tab: "standing" };
    if (intern) return { applicationId: intern, tab: query.get("panel") || "overview" };
    return null;
  });
  const drawerIntern = drawer ? interns.find((row) => row.applicationId === drawer.applicationId) || { applicationId: drawer.applicationId, name: drawer.name || "" } : null;
  const openDrawer = (intern, tab = "overview") => setDrawer({ applicationId: intern.applicationId, name: intern.name, tab });
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    query.delete("standing");
    if (drawer) { query.set("intern", drawer.applicationId); if (drawer.tab && drawer.tab !== "overview") query.set("panel", drawer.tab); else query.delete("panel"); }
    else { query.delete("intern"); query.delete("panel"); }
    const text = query.toString();
    const next = `${window.location.pathname}${text ? `?${text}` : ""}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [drawer]);

  // ---- Actions ----
  const refreshAll = useCallback(() => { void listQuery.refresh(); void summaryQuery.refresh(); }, [listQuery, summaryQuery]);
  async function assignMentor(intern, mentorId) {
    const result = await commands.assignMentor(intern.id, mentorId || null);
    if (!result.ok) { notify?.(typeof result.error === "string" ? result.error : "Couldn't change the mentor."); return; }
    notify?.(mentorId ? `${intern.name} now has a mentor.` : `Mentor removed for ${intern.name}.`);
    void listQuery.refresh();
  }
  const [confirm, setConfirm] = useState(null);
  async function applyStatus(intern, status) {
    if ((await updateIntern(intern.id, { status })) === false) return;
    notify?.(`${intern.name} marked as ${status.toLowerCase()}.`);
    refreshAll();
  }
  const changeStatus = (intern, status) => (status === "Dropped" ? setConfirm({ intern, status }) : void applyStatus(intern, status));
  function runAction(intern, action) {
    if (action.id === "details") openDrawer(intern);
    else if (action.id === "profile") router.push(`/intern/dashboard/applications/${encodeURIComponent(intern.applicationId)}`);
    else if (action.id === "message") openDrawer(intern, "messages");
    else if (action.id === "checkins") openDrawer(intern, "checkins");
    else if (action.id === "standing") openDrawer(intern, "standing");
    else if (action.status) changeStatus(intern, action.status);
  }

  const [exporting, setExporting] = useState(false);
  async function exportRows(kind) {
    const stamp = new Date().toISOString().slice(0, 10);
    const name = `olentra-interns${view === "all" ? "" : `-${view.replace("_", "-")}`}-${stamp}.csv`;
    if (kind === "selected") { exportCsv(name, CSV_HEADERS, csvRows(selectedRows)); notify?.(`Exported ${selectedRows.length} selected interns.`); return; }
    if (kind === "page") { exportCsv(name, CSV_HEADERS, csvRows(interns)); notify?.(`Exported ${interns.length} interns on this page.`); return; }
    // Everyone matching the filters, a page of 100 at a time.
    setExporting(true);
    try {
      const rows = [];
      for (let page = 1; page <= MAX_EXPORT_PAGES; page += 1) {
        const result = await commands.listInterns({ ...params, status: state.status, page, pageSize: 100, sortField: state.sort, sortDirection: state.dir });
        if (!result.ok) { notify?.(typeof result.error === "string" ? result.error : "Couldn't export the interns."); return; }
        rows.push(...(result.data.items || []).map(shapeIntern));
        if (rows.length >= result.data.total || !(result.data.items || []).length) break;
      }
      exportCsv(name, CSV_HEADERS, csvRows(rows));
      notify?.(`Exported ${formatNumber(rows.length)} interns.`);
    } finally { setExporting(false); }
  }
  async function copyEmails() {
    const emails = selectedRows.map((intern) => intern.email).filter(Boolean).join(", ");
    try { await navigator.clipboard.writeText(emails); notify?.(`Copied ${selectedRows.length} email addresses.`); }
    catch { notify?.("Your browser blocked copying. Select the addresses from the export instead."); }
  }

  const searchRef = useRef(null);
  useHotkeys({ "/": () => searchRef.current?.focus() });
  const changeSort = (field) => update({ sort: field, dir: state.sort === field && state.dir === "asc" ? "desc" : "asc" });
  const density = prefs?.density === "compact" ? "compact" : "comfortable";
  const loadingFirst = listQuery.loading && !lastListing.current;
  const noInternsAtAll = summary && summary.total === 0 && !chips.length && !globalSearch;
  const title = view === "all" ? "Interns" : `${scheduleLabel(view)} interns`;

  return (
    <KitProvider>
      <div className={styles.page}>
        <ScheduleBanner view={view} noun="interns" onChoose={chooseView} />
        <header className={styles.header}>
          <div>
            <h1 className={styles.title}>{title}</h1>
            <p className={styles.subtitle}>Track every intern's progress, standing and mentor. Select a row for the details.</p>
          </div>
          <div className={styles.headerActions}>
            <Menu label="Export interns" trigger={<Button icon={Download} disabled={exporting}>{exporting ? "Exporting…" : "Export"}</Button>} items={[
              { heading: "Download CSV" },
              { label: `Everyone matching (${formatNumber(listing.total)})`, icon: FileSpreadsheet, onSelect: () => void exportRows("all"), disabled: !listing.total },
              { label: `This page (${interns.length})`, icon: FileSpreadsheet, onSelect: () => void exportRows("page"), disabled: !interns.length },
            ]} />
          </div>
        </header>

        <section className={styles.tiles} aria-label="Interns by status">
          {STATUS_TILES.map((tile, index) => (
            summary ? (
              <KpiTile key={tile.id} label={tile.label} value={counts[tile.id] ?? 0} tone={tile.tone} icon={tile.icon} hint={tile.hint} stagger={index}
                footnote={tile.id !== "all" && counts.all ? `${Math.round(((counts[tile.id] || 0) / counts.all) * 100)}% of interns` : tile.id === "all" && chips.length ? "matching your filters" : null}
                selected={state.status === tile.id} onSelect={() => update({ status: state.status === tile.id && tile.id !== "all" ? "all" : tile.id })} />
            ) : <Skeleton key={tile.id} height={104} radius={18} />
          ))}
        </section>
        {summaryQuery.error && !summary && <ErrorState message="The intern totals couldn't load." onRetry={summaryQuery.refresh} />}

        {access.canStanding && <div className={styles.standards}><WarningsOverview isAdmin={isAdmin} params={scope.params} onOpen={(item) => setDrawer({ applicationId: item.applicationId, name: item.name, tab: "standing" })} /></div>}

        <section className={cx(kitStyles.widget, styles.listCard)} aria-labelledby="interns-list-title" aria-busy={listQuery.loading || listQuery.refreshing || undefined}>
          <h2 id="interns-list-title" className={kitStyles.srOnly}>Intern list</h2>
          {(listQuery.refreshing || switching) && <span className={styles.progress} aria-hidden="true" />}
          <div className={styles.toolbar}>
            <div className={styles.toolbarScroll}>
              <Segmented label="Status" value={state.status} onChange={(status) => update({ status })}
                items={STATUS_TILES.map((tile) => ({ value: tile.id, label: TAB_LABELS[tile.id], count: counts[tile.id] ?? undefined }))} />
            </div>
            <div className={styles.toolbarRight}>
              <SearchField ref={searchRef} className={styles.search} value={state.search} onChange={(value) => update({ search: value })} placeholder={access.canProfiles ? "Search name, email, project, skill…" : "Search name, email, project…"} label="Search interns" shortcut="/" />
              <Popover.Root>
                <Popover.Trigger asChild>
                  <Button icon={Filter} aria-label={`Filters${filtersInUse ? `, ${filtersInUse} in use` : ""}`}>Filters{filtersInUse > 0 && <span className={styles.filterCount}>{filtersInUse}</span>}</Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content className={cx(kitStyles.menu, styles.filterPanel)} align="end" sideOffset={6} collisionPadding={12}>
                    <label className={styles.field}>
                      <span>Role</span>
                      <select value={state.track} onChange={(event) => update({ track: event.target.value })}>
                        <option value="all">All roles</option>
                        {programs.map((program) => <option key={program.id} value={program.id}>{program.name}{summary?.counts?.programs?.[program.id] != null ? ` (${summary.counts.programs[program.id]})` : ""}</option>)}
                      </select>
                    </label>
                    <div className={styles.filterActions}>
                      <Button variant="ghost" onClick={() => update({ track: "all" })} disabled={!filtersInUse}>Clear filters</Button>
                      <Popover.Close asChild><Button variant="primary">Done</Button></Popover.Close>
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <IconButton label={density === "compact" ? "Comfortable rows" : "Compact rows"} icon={density === "compact" ? Rows3 : Rows4} onClick={() => setPrefs({ ...prefs, density: density === "compact" ? "comfortable" : "compact" })} />
            </div>
          </div>

          {(chips.length > 0 || selected.size > 0) && (
            <div className={styles.chipRow}>
              {selected.size > 0 ? (
                <div className={styles.bulkBar} role="region" aria-label="Selected interns">
                  <strong>{selected.size} selected</strong>
                  <Button icon={Download} onClick={() => void exportRows("selected")}>Export</Button>
                  <Button icon={Copy} onClick={() => void copyEmails()}>Copy emails</Button>
                  <Button variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
                </div>
              ) : (
                <>
                  {chips.map((chip) => <FilterChip key={chip.key} label={chip.label} onRemove={() => update(chip.key === "search" ? { search: "" } : { [chip.key]: "all" })}>{chip.label}</FilterChip>)}
                  <button type="button" className={kitStyles.linkButton} onClick={() => update({ search: "", track: "all" })}>Clear all</button>
                </>
              )}
            </div>
          )}

          {topSkills.length > 0 && (
            <div className={styles.topSkills} role="group" aria-label="Most common skills in this view">
              <span>Top skills here</span>
              {topSkills.map(({ skill, count }) => (
                <button key={skill} type="button" aria-pressed={state.search.toLowerCase() === skill.toLowerCase()} onClick={() => update({ search: state.search.toLowerCase() === skill.toLowerCase() ? "" : skill })}>
                  {skill} <b>{count}</b>
                </button>
              ))}
            </div>
          )}

          {listQuery.error && lastListing.current && (
            <p role="alert" className={styles.inlineError}>This view couldn't load, so you're seeing the previous results. <button type="button" className={kitStyles.linkButton} onClick={() => void listQuery.refresh()}>Try again</button></p>
          )}
          {listQuery.error && !listQuery.data && !lastListing.current ? (
            <ErrorState message="The intern list couldn't load." onRetry={listQuery.refresh} />
          ) : noInternsAtAll ? (
            <EmptyState icon={Users} title="No interns yet">Interns appear here once selected applicants accept their offer and join.</EmptyState>
          ) : !loadingFirst && interns.length === 0 ? (
            <EmptyState icon={SearchX} title="No interns match" action={<Button onClick={() => update({ status: "all", search: "", track: "all" })}>Clear filters</Button>}>
              Try another search, role or status, or another batch in the top bar.
            </EmptyState>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table} data-density={density}>
                <caption className={kitStyles.srOnly}>{title}, {TAB_LABELS[state.status].toLowerCase()}. {pageSummary({ page: state.page, size: state.size, total: listing.total })}.</caption>
                <thead>
                  <tr>
                    <th className={styles.checkCell}><input type="checkbox" aria-label="Select all interns on this page" checked={allOnPage} onChange={toggleAll} disabled={!interns.length} /></th>
                    <th aria-sort={ariaSort(state.sort, state.dir, "name")}><SortHeader label="Intern" field="name" sort={state.sort} dir={state.dir} onSort={changeSort} /></th>
                    <th aria-sort={ariaSort(state.sort, state.dir, "program")}><SortHeader label="Role & batch" field="program" sort={state.sort} dir={state.dir} onSort={changeSort} /></th>
                    {access.canProfiles && <th>Profile</th>}
                    {access.canProfiles && <th aria-sort={ariaSort(state.sort, state.dir, "aiScore")}><SortHeader label="Résumé score" field="aiScore" sort={state.sort} dir={state.dir} onSort={changeSort} /></th>}
                    <th aria-sort={ariaSort(state.sort, state.dir, "joinedOn")} className={styles.colTimeline}><SortHeader label="Timeline" field="joinedOn" sort={state.sort} dir={state.dir} onSort={changeSort} /></th>
                    <th aria-sort={ariaSort(state.sort, state.dir, "project")} className={styles.colProject}><SortHeader label="Project" field="project" sort={state.sort} dir={state.dir} onSort={changeSort} /></th>
                    <th aria-sort={ariaSort(state.sort, state.dir, "status")}><SortHeader label="Status" field="status" sort={state.sort} dir={state.dir} onSort={changeSort} /></th>
                    <th>Standing</th>
                    <th className={styles.colMentor}>Mentor</th>
                    <th className={styles.actionsCell}><SrOnly>Actions</SrOnly></th>
                  </tr>
                </thead>
                <tbody>
                  {loadingFirst ? Array.from({ length: Math.min(state.size, 8) }, (_, index) => (
                    <tr key={`loading-${index}`} aria-hidden="true">{Array.from({ length: access.canProfiles ? 11 : 9 }, (__, cell) => <td key={cell}><Skeleton height={cell === 1 ? 34 : 14} width={cell === 0 ? 16 : `${70 - (cell % 3) * 12}%`} /></td>)}</tr>
                  )) : interns.map((intern) => {
                    const timeline = internTimeline(intern);
                    const actions = rowActions(intern, access);
                    return (
                      <tr key={intern.id} data-selected={selected.has(intern.id) || undefined} onClick={(event) => { if (!event.target.closest("a,button,select,input,label,[role='menu']")) openDrawer(intern); }}>
                        <td className={styles.checkCell}><input type="checkbox" aria-label={`Select ${intern.name}`} checked={selected.has(intern.id)} onChange={() => toggleOne(intern.id)} /></td>
                        <td>
                          <div className={styles.person}>
                            <Avatar name={intern.name} initials={intern.initials} color={intern.avatarColor} size={density === "compact" ? 28 : 34} />
                            <div>
                              <button type="button" className={styles.nameButton} onClick={() => openDrawer(intern)}>{intern.name}</button>
                              {view === "all" && <ScheduleBadge schedule={intern.schedule} />}
                              <small>{intern.email}</small>
                              {access.canProfiles && intern.skills?.length > 0 && (
                                <span className={styles.rowSkills} aria-label={`Skills: ${intern.skills.join(", ")}`}>
                                  {intern.skills.slice(0, 3).map((skill) => <span key={skill}>{skill}</span>)}
                                  {intern.skills.length > 3 && <span>+{intern.skills.length - 3}</span>}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td data-label="Role">
                          <span className={styles.roleChip}><i className={styles.roleDot} style={{ "--swatch": programColor(intern.programId) }} aria-hidden="true" /><span>{intern.program || "—"}</span></span>
                          <small className={styles.secondary}>{intern.batch || "No batch"}</small>
                        </td>
                        {access.canProfiles && (
                          <td data-label="Profile">
                            <ProfileLinks item={{ ...intern, id: intern.applicationId }} onResume={access.canResumes ? () => setResumeOf({ id: intern.applicationId, name: intern.name }) : undefined} />
                          </td>
                        )}
                        {access.canProfiles && (
                          <td data-label="Résumé score" className={styles.scoreCell}>
                            <AiScore application={intern} />
                            {intern.aiRecommendation && <AiRecommendationBadge application={intern} />}
                          </td>
                        )}
                        <td className={styles.colTimeline} data-label="Timeline">
                          <div className={styles.timeline}>
                            <span>{timeline.label}</span>
                            {timeline.total ? <Meter value={timeline.percent} tone={timeline.tone} label={`${intern.name}: ${timeline.label}`} /> : null}
                          </div>
                        </td>
                        <td className={styles.colProject} data-label="Project">
                          {intern.projects.length ? (
                            <Tip content={intern.projects.map((project) => project.name).join(", ")}>
                              <span className={styles.projectCell} tabIndex={0}>{intern.projects[0].name}{intern.projects.length > 1 && <b>+{intern.projects.length - 1}</b>}</span>
                            </Tip>
                          ) : <span className={styles.muted}>Not assigned</span>}
                        </td>
                        <td><StatusPill status={intern.status} /></td>
                        <td>
                          {access.canStanding
                            ? <button type="button" className={styles.standingButton} onClick={() => openDrawer(intern, "standing")} aria-label={`Warnings and standing for ${intern.name}`}><StandingBadge intern={intern} /></button>
                            : <StandingBadge intern={intern} />}
                        </td>
                        <td className={styles.colMentor}>
                          {isAdmin && mentors.length ? (
                            <select className={styles.select} aria-label={`Mentor for ${intern.name}`} value={intern.mentorId || ""} onChange={(event) => void assignMentor(intern, event.target.value)}>
                              <option value="">No mentor</option>
                              {mentors.map((mentor) => <option key={mentor.id} value={mentor.id}>{mentor.name}</option>)}
                            </select>
                          ) : intern.mentorName || <span className={styles.muted}>None</span>}
                        </td>
                        <td className={styles.actionsCell}>
                          <Menu label={`Actions for ${intern.name}`} trigger={<IconButton label={`Actions for ${intern.name}`} icon={MoreHorizontal} size="sm" tip={false} />}
                            items={actions.flatMap((action, index) => [
                              ...(action.status && !actions[index - 1]?.status ? ["separator"] : []),
                              { label: action.label, icon: MENU_ICONS[action.id], onSelect: () => runAction(intern, action) },
                            ])} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {lastListing.current && listing.total > 0 && (
            <Pager page={state.page} size={state.size} total={listing.total} sizes={PAGE_SIZES} summary={pageSummary({ page: state.page, size: state.size, total: listing.total })}
              onPage={(page) => update({ page }, true)} onSize={(size) => update({ size })} />
          )}
        </section>
      </div>

      <InternDrawer
        intern={drawerIntern} tab={drawer?.tab} onTabChange={(tab) => setDrawer((current) => (current ? { ...current, tab } : current))} onClose={() => setDrawer(null)}
        access={access} mentors={mentors} onAssignMentor={(intern, mentorId) => void assignMentor(intern, mentorId)} onStatus={changeStatus}
        programColor={programColor} data={data} commands={commands} notify={notify} onChanged={refreshAll}
        onResume={access.canResumes ? (intern) => setResumeOf({ id: intern.applicationId, name: intern.name }) : undefined}
      />
      {access.canResumes && <ResumeViewer application={resumeOf} open={Boolean(resumeOf)} onOpenChange={(next) => !next && setResumeOf(null)} />}
      <ConfirmDialog open={Boolean(confirm)} onOpenChange={(open) => { if (!open) setConfirm(null); }} danger confirmLabel="Mark as dropped"
        title={`Mark ${confirm?.intern.name || "this intern"} as dropped?`}
        onConfirm={() => { const pending = confirm; setConfirm(null); if (pending) void applyStatus(pending.intern, pending.status); }}>
        Their status changes to Dropped. You can reactivate them later from this list.
      </ConfirmDialog>
    </KitProvider>
  );
}
