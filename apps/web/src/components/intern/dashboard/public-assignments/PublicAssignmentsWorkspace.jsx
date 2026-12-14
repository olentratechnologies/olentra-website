"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import ResumeViewer from "../ResumeViewer";
import { hasStaffPermission } from "../staffAccess";
import { ProfileLinks } from "./CandidateProfile";
import AssignmentFilters from "./AssignmentFilters";
import { RotateCcw, Sparkles, ArrowUpDown, ArrowUpRight, BadgeCheck, BellRing, Check, ClipboardCheck, ListChecks, Star, UserCheck, Copy, Download, ExternalLink, FileSpreadsheet, FileText, Github, Globe, Info, Link2, MoreHorizontal, PlayCircle, Rows3, Rows4, SearchX, Send, UserPlus, UserRound, X } from "lucide-react";
import { ScheduleBadge, ScheduleBanner, ScheduleEntry, useScope } from "../ScheduleSplit";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { DeliveryBadge } from "../DeliveryStatus";
import { AiRecommendationBadge, AiScore, Modal, exportCsv } from "../DashboardUI";
import QueryStatus from "../QueryStatus";
import PublicAssignmentSetup from "../PublicAssignmentEditor";
import AutomatedEmailSettings from "../AutomatedEmailSettings";
import { hoursLabel } from "@/lib/intern/public-assignment.mjs";
import { pageSummary } from "@/lib/intern/applications-model.mjs";
import { pickListing } from "@/lib/intern/offers-model.mjs";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import { SELECTABLE_FROM, bulkActionsFor, canBulkUpdate, runBulkRequests } from "@/lib/intern/bulk.mjs";
import { describeApplicants } from "@/lib/intern/schedule-split.mjs";
import BulkOfferForm from "../BulkOfferForm";
import selectByScoreStyles from "../SelectByScoreDialog.module.css";
import {
  ADVANCED, DEFAULT_STATE, applicationsOf, bulkQualifyPlan, bulkReviewLabel, initialSchedule, aiState, CLOSED, DECISIONS, PAGE_SIZES, SORTS, STATUSES, STATUS_HELP, clearedFilters, deadlineOf, deadlineState, exportTable, filterChips, filterItems, handedIn, isWebLink,
  listParams, missingNotice, nextToReview, pageOf, readListState, rowActions, sectionOf, sortItems, tileSelected, tiles as tileList, writeListState,
} from "@/lib/intern/public-assignments-model.mjs";
import {
  Avatar, Button, ConfirmDialog, EmptyState, ErrorState, FilterChip, IconButton, KitProvider, KpiTile, LockedState, Menu, Meter, Pager, Pill, SearchField, Segmented, Skeleton, SrOnly, StatusPill,
  TabSet, Tip, cx, formatExact, formatNumber, kitStyles, useHotkeys, useNow, useStoredState,
} from "../kit";
import PublicReviewDrawer, { DECISION_TONES } from "./PublicReviewDrawer";
import base from "../workspace-page.module.css";
import own from "../public-assignments.module.css";
import legacy from "../offers.module.css";
import styles from "./public-assignments-workspace.module.css";

const HAND_IN_ICONS = { video: PlayCircle, website: Globe, github: Github, link: Link2, text: FileText };
const EMAIL_IDS = ["public-assignment-sent", "public-assignment-not-opened", "public-assignment-start-nudge", "public-assignment-halfway", "public-assignment-reminder", "public-assignment-last-hour", "public-assignment-second-chance", "public-assignment-extended", "public-assignment-received"];
const TILE_HINTS = {
  all: "Every public assignment sent, automatically when someone applied or by hand.",
  waiting: "Sent and not handed in, with time left: not opened, opened, or started.",
  review: "Handed in (on time or late) and waiting for a score and decision.",
  missed: "The deadline, or the date to start by, passed with nothing handed in.",
  qualified: "Reviewed and marked Qualified.",
};
const NO_IDS = new Set();
/** Quick résumé-score thresholds for the "Résumé ≥" picker (the full range is in Filters). */
const RESUME_PICKS = ["9", "8.5", "8", "7"];
const STATUS_COPY = {
  Shortlisted: ["Shortlist", "Each applicant gets the “You’ve been shortlisted” email.", "Shortlist and email", "shortlisted"],
  Selected: ["Select", "Each applicant moves through Under review and Shortlisted to Selected and gets one “You’re selected” email. Applicants with a final decision are skipped. Send offers afterwards.", "Select and email", "selected"],
};
const NoIcon = () => <span className={base.noIcon} aria-hidden="true" />;
const shortWhen = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—");
const message = (error, fallback) => (typeof error === "string" ? error : error?.message || fallback);

/**
 * Public assignments: take-home tasks emailed to applicants when they apply. Staff who can see
 * applications follow and review hand-ins; admins also set the assignments up and edit their emails.
 * The page's state lives in the address bar; one workspace serves one account and Test mode
 * (`reset` is set when it replaced another, and the review open then isn't reopened).
 */
export default function PublicAssignmentsWorkspace({ reset = null, onSettled, onReviewChange }) {
  const { account, commands, notify } = useDashboard();
  const admin = account?.role === "company" && account?.staffRole === "admin";
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => {
    const read = readListState(searchParams.toString());
    read.schedule = initialSchedule(read);
    return reset ? { ...read, page: 1, review: read.review && read.review !== reset.drop ? read.review : "" } : read;
  });
  const update = useCallback((patch, keepPage = false) => setState((current) => ({ ...current, ...patch, page: keepPage ? (patch.page ?? current.page) : 1 })), []);
  useEffect(() => {
    const next = `${window.location.pathname}${writeListState(state, window.location.search)}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [state]);
  useEffect(() => { onReviewChange?.(state.review); }, [state.review, onReviewChange]);
  const section = sectionOf(state, admin);
  // A link to an admin-only section opens Submissions for everyone else, and the address says so.
  useEffect(() => { if (account && state.section !== section) update({ section }, true); }, [account, state.section, section, update]);
  const chooseSchedule = (schedule) => update(schedule ? { schedule, review: "" } : DEFAULT_STATE);
  const submissions = state.schedule ? (
    <Submissions key={state.schedule} state={state} update={update} admin={admin} onSettled={onSettled} chooseSchedule={chooseSchedule} />
  ) : (
    <ScheduleEntry
      description="Choose a schedule to review hand-ins. Totals include every assignment sent in this batch."
      noun="assignments"
      method="publicAssignment.submissions"
      details={({ counts, decisions }) => [
        ["awaiting review", (counts?.Submitted || 0) + (counts?.["Submitted late"] || 0)],
        ["reviewed", counts?.Reviewed],
        ["qualified", decisions?.Qualified],
      ]}
      onChoose={chooseSchedule}
    />
  );
  const sections = [
    { value: "submissions", label: "Submissions", content: submissions },
    ...(admin ? [
      { value: "setup", label: "Assignments", content: <section aria-label="Assignment setup"><PublicAssignmentSetup /></section> },
      { value: "emails", label: "Emails", content: (
        // Both editors draw their own panels, so they sit directly in the section.
        <section aria-label="Assignment emails">
          <AutomatedEmailSettings commands={commands} notify={notify} only={EMAIL_IDS} title="Assignment emails" description="What applicants receive: the assignment with their personal link, the reminders (not opened, not started, halfway, hours before, last hour), the automatic second chance, more time, and the confirmation when they hand in. The “Open the assignment” button and the details are added automatically." />
        </section>
      ) },
    ] : []),
  ];

  return (
    <KitProvider>
      <div className={base.page}>
        <header className={base.header}>
          <div>
            <h1 className={base.title}>Public assignments</h1>
            <p className={base.subtitle}>Take-home assignments emailed to applicants as soon as they apply. They open a personal link (no account) and hand in on the website.</p>
          </div>
        </header>
        {sections.length > 1
          ? <TabSet value={section} onChange={(value) => update({ section: value }, true)} label="Public assignment sections" items={sections} className={styles.sections} />
          : sections[0].content}
      </div>
    </KitProvider>
  );
}

function Submissions({ state, update, admin, onSettled, chooseSchedule }) {
  const { account, commands, notify, testMode, data: dashboardData } = useDashboard();
  const router = useRouter();
  const now = useNow(30_000);
  // The top-bar batch, then Full-time / Part-time: only those applicants' hand-ins.
  const { schedule } = state;
  const { params: scoped } = useScope(schedule);
  const scope = `${internQueryScope(account, testMode)}|${JSON.stringify(scoped)}`;
  const searchRef = useRef(null);
  const [notice, setNotice] = useState(null);
  const [resume, setResume] = useState(null);
  const canResume = hasStaffPermission(account, "resumes.read");
  const [sending, setSending] = useState(false);
  const shownReview = useRef(state.review);
  if (state.review) shownReview.current = state.review;
  const openReview = (id) => { setNotice(null); update({ review: id }, true); };
  const focusRow = () => {
    const target = shownReview.current && document.querySelector(`button[data-submission-id="${CSS.escape(shownReview.current)}"]`);
    if (target) target.focus(); else searchRef.current?.focus();
  };
  const [prefs, setPrefs] = useStoredState(account?.id ? `olentra.intern.public-assignments.v1:${account.id}` : null, { density: "comfortable" });
  const density = prefs?.density === "compact" ? "compact" : "comfortable";

  // ---- Data ----
  const setups = useInternQuery("publicAssignment.list", {}, { enabled: admin });
  const assignments = setups.data?.items || [];
  const params = { ...listParams(state, admin), ...scoped };
  const queryKey = JSON.stringify(params);
  const query = useInternQuery("publicAssignment.submissions", params);
  // While another assignment's rows load, the last ones (same account and Test mode) stay on screen,
  // marked stale: dimmed, with every action off.
  const last = useRef(null);
  if (query.data && query.data !== last.current?.data) last.current = { scope, data: query.data };
  const shown = pickListing(query.data, last.current, scope);
  const data = shown.data;
  const term = useInternSearch(state.search);
  const stale = shown.stale || (Boolean(data) && state.search.trim() !== term.trim());
  const qualifyOnly = Boolean(query.data?.canQualify && !query.data?.canReview);
  const canReview = qualifyOnly || Boolean(query.data?.canReview), canManage = Boolean(query.data?.canManage);
  const filtered = useMemo(() => sortItems(filterItems(data?.items, state, term), state.sort), [data, state, term]);
  const canRescore = Boolean(query.data?.canReview);
  const unscored = filtered.filter(row => aiState(row) === "unscored");
  const failed = filtered.filter(row => aiState(row) === "failed");
  const [queuing, setQueuing] = useState(null);
  const assignmentPending = data?.items?.some(row => row.aiReviewStatus === "pending");
  const waiting = assignmentPending || data?.items?.some(row => row.resumeAiReviewStatus === "pending");
  const refresh = query.refresh;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => { void refresh(); }, 15000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  async function queueScores(targets, failedOnly) {
    if (!canRescore || stale || queuing || !targets.length) return;
    const ids = targets.map(row => row.id);
    setQueuing(new Set(ids));
    let queued = 0;
    try {
      // The service accepts up to 100 IDs per transaction.
      for (let i = 0; i < ids.length; i += 100) {
        const result = await commands.publicAssignmentCommand("publicAssignment.aiRerun", { ids: ids.slice(i, i + 100), failedOnly });
        if (!result.ok) throw new Error(message(result.error, "Couldn’t queue AI scoring."));
        queued += result.data.queued;
      }
      notify(`Queued ${queued} of ${ids.length} submissions for AI scoring.`);
    } catch (error) {
      notify(`${queued} of ${ids.length} queued. ${message(error, "Couldn’t queue AI scoring.")}`);
    } finally {
      setQueuing(null);
      await refresh();
    }
  }

  const { rows, page } = pageOf(filtered, state.page, state.size);
  useEffect(() => { if (data && page !== state.page) update({ page }, true); }, [data, page, state.page, update]);
  const settled = useRef(false);
  useEffect(() => { if (query.data && !settled.current) { settled.current = true; onSettled?.(); } }, [query.data, onSettled]);

  // ---- Selection: one exact list and never while rows are stale ----
  // Ticks follow the filtered list across pages, so "Select all matching" can cover every page.
  const matching = `${filtered.length}:${filtered[0]?.id || ""}:${filtered.at(-1)?.id || ""}`;
  const listKey = JSON.stringify({ queryKey, matching, filters: Object.keys(ADVANCED).map(key => state[key]), status: state.status, decision: state.decision, term, sort: state.sort });
  const [selection, setSelection] = useState({ key: "", ids: NO_IDS });
  const selected = !stale && selection.key === listKey ? selection.ids : NO_IDS;
  const setSelected = (ids) => setSelection({ key: listKey, ids });
  // Any change of list drops the selection for good, so going back never brings old ticks back.
  useEffect(() => { setSelection({ key: listKey, ids: NO_IDS }); }, [listKey]);
  const selectedRows = filtered.filter((row) => selected.has(row.id));
  const pageSelected = rows.filter((row) => selected.has(row.id)).length;
  const allSelected = rows.length > 0 && pageSelected === rows.length;
  const togglePage = () => {
    if (stale) return;
    const next = new Set(selected);
    for (const row of rows) { if (allSelected) next.delete(row.id); else next.add(row.id); }
    setSelected(next);
  };
  const toggleRow = (id) => { if (stale) return; const next = new Set(selected); if (next.has(id)) next.delete(id); else next.add(id); setSelected(next); };
  const remindable = selectedRows.filter((row) => rowActions(row, { canManage }, now).remind);

  // ---- The open review: only from the current list; a link to one that isn't there isn't opened ----
  const reviewItem = state.review && query.data ? query.data.items.find((item) => item.id === state.review) || null : null;
  const outside = Boolean(state.review) && Boolean(query.data) && !reviewItem;
  useEffect(() => {
    if (!outside) return;
    setNotice(missingNotice({ assignmentTitle: assignments.find((entry) => entry.id === state.assignment)?.title, testMode }));
    update({ review: "" }, true);
  }, [outside, assignments, state.assignment, testMode, update]);

  // ---- Actions on the current list only ----
  function exportRows(list, label) {
    if (stale || !list.length) return;
    const { headers, rows: lines } = exportTable(list);
    exportCsv(`olentra-public-assignments-${new Date().toISOString().slice(0, 10)}.csv`, headers, lines);
    notify(`${list.length} ${label} exported.`);
  }
  async function copyEmails(list) {
    if (stale) return;
    const emails = [...new Set(list.map((row) => row.email).filter(Boolean))];
    try { await navigator.clipboard.writeText(emails.join(", ")); notify(`${emails.length} ${emails.length === 1 ? "email" : "emails"} copied.`); } catch { notify("Couldn’t copy to the clipboard."); }
  }
  const [reminding, setReminding] = useState(false);
  async function remindSelected() {
    if (stale || !remindable.length || reminding) return;
    setReminding(true);
    try {
      const result = await commands.publicAssignmentCommand("publicAssignment.remind", { ids: remindable.map((row) => row.id) });
      if (!result.ok) { notify(message(result.error, "Couldn’t send the reminders.")); return; }
      const { reminded, skipped = [] } = result.data;
      notify(`${reminded} ${reminded === 1 ? "reminder" : "reminders"} on the way.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      setSelected(new Set());
      await query.refresh();
    } finally { setReminding(false); }
  }

  // ---- Bulk decisions on the selected hand-ins ----
  const canDecide = Boolean(query.data?.canReview);
  const qualifyPlan = bulkQualifyPlan(selectedRows);
  const selectedApps = applicationsOf(selectedRows);
  const statusActions = canDecide ? bulkActionsFor({ isAdmin: admin }).filter((action) => STATUS_COPY[action.status]) : [];
  const movable = (action) => selectedApps.filter((app) => typeof app.version === "number" && canBulkUpdate(app, { isAdmin: admin }) && app.status !== action.status && (!action.path || SELECTABLE_FROM.includes(app.status)));
  const offerable = admin ? selectedApps.filter((app) => app.status === "Selected") : [];
  const [confirm, setConfirm] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [offerRows, setOfferRows] = useState(null);
  async function qualifySelected() {
    const ready = qualifyPlan.ready;
    if (stale || bulkBusy || !ready.length) return;
    setBulkBusy(true);
    const minResume = state.minResume === "" ? undefined : Number(state.minResume);
    let qualified = 0;
    const skipped = [];
    try {
      // Up to 100 per request keeps each one well inside the request timeout.
      for (let start = 0; start < ready.length; start += 100) {
        const result = await commands.publicAssignmentCommand("publicAssignment.qualifyMany", { ids: ready.slice(start, start + 100).map((row) => row.id), ...(Number.isFinite(minResume) ? { minResume } : {}) });
        if (!result.ok) throw new Error(message(result.error, "Couldn’t qualify these hand-ins."));
        qualified += result.data.qualified.length;
        skipped.push(...result.data.skipped);
      }
      const left = qualifyPlan.notHandedIn + qualifyPlan.reviewed + skipped.length;
      notify(`${qualified} ${qualified === 1 ? "hand-in" : "hand-ins"} qualified.${left ? ` ${left} skipped${skipped[0] ? `: ${skipped[0].reason}` : " (not handed in or already reviewed)"}` : ""}`);
      setSelected(new Set());
    } catch (error) {
      notify(`${qualified} qualified. ${message(error, "Couldn’t qualify these hand-ins.")}`);
    } finally {
      setBulkBusy(false); setConfirm(null);
      await query.refresh();
    }
  }
  async function moveSelected(action) {
    const targets = movable(action);
    if (stale || bulkBusy || !targets.length) return;
    setBulkBusy(true);
    try {
      // The same command as the Applications page: each application is changed with the normal rules and emails.
      const { succeeded, failed } = await runBulkRequests(targets, (chunk) => commands.bulkSetApplicationStatus(chunk.map((app) => ({ id: app.id, expectedVersion: app.version })), action.status, { path: action.path }));
      const unchanged = selectedApps.length - targets.length;
      const parts = [`${succeeded.length} ${succeeded.length === 1 ? "applicant" : "applicants"} ${STATUS_COPY[action.status][3]}`];
      if (unchanged) parts.push(`${unchanged} skipped — already ${action.status.toLowerCase()} or decided`);
      if (failed.length) parts.push(`${failed.length} not changed — changed by someone else or not allowed`);
      notify(parts.join(" · ") + ".");
      setSelected(new Set());
    } finally {
      setBulkBusy(false); setConfirm(null);
      await query.refresh();
    }
  }

  useHotkeys({ "/": () => searchRef.current?.focus() });
  const counts = data?.counts || {};
  const tiles = tileList(data);
  const chips = filterChips(state, assignments);
  const statusTabs = [{ value: "all", label: "All", count: data ? data.total : undefined }, ...STATUSES.map((value) => ({ value, label: value, count: data ? counts[value] || 0 : undefined }))];
  const decisionItems = [{ value: "all", label: "Any decision" }, ...DECISIONS.map((value) => ({ value, label: value, count: data ? data.decisions?.[value] || 0 : undefined }))];
  const assignmentItems = [{ value: "all", label: "All assignments" }, ...assignments.map((entry) => ({ value: entry.id, label: `${entry.title}${entry.archived ? " (archived)" : ""}` }))];
  const sortLabel = SORTS.find((sort) => sort.id === state.sort)?.label || SORTS[0].label;
  const loadingFirst = !data && !query.error;
  const canSendEarlier = admin && assignments.some((entry) => !entry.archived);

  function rowMenu(row) {
    return [
      { label: row.review ? "View review" : row.submission && canReview ? "Review" : "Open", icon: ClipboardCheck, onSelect: () => openReview(row.id) },
      { label: "Open applicant", icon: UserRound, onSelect: () => router.push(`/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`) },
      { label: "Copy email", icon: Copy, onSelect: () => void copyEmails([row]) },
    ];
  }

  return (
    <div className={styles.submissions}>
      <ScheduleBanner view={schedule} noun="assignments" scopeText="This submission list" onChoose={chooseSchedule} />
      <div className={styles.sectionActions}>
        {admin && <Button variant="primary" icon={UserPlus} disabled={!canSendEarlier} onClick={() => setSending(true)}>Send to earlier applicants</Button>}
        {canRescore && failed.length > 0 && (
          <Button icon={RotateCcw} disabled={stale || Boolean(queuing)} title="Retry failed AI scores across all pages matching the current filters" onClick={() => void queueScores(failed, true)}>
            Retry all failed ({failed.length})
          </Button>
        )}
        {admin && (
          <Button icon={Sparkles} disabled={stale || Boolean(queuing) || !unscored.length}
            title="Score unscored submissions matching this schedule and filters" onClick={() => void queueScores(unscored, false)}>
            {unscored.length ? `Score ${unscored.length} with AI` : assignmentPending ? "AI scoring in progress" : "No new hand-ins to score"}
          </Button>
        )}
        <Menu label="Export submissions" trigger={<Button icon={Download} disabled={stale || !filtered.length}>Export</Button>} items={[
          { heading: "Download CSV" },
          { label: `Everything matching (${formatNumber(filtered.length)})`, icon: FileSpreadsheet, onSelect: () => exportRows(filtered, filtered.length === 1 ? "submission" : "submissions") },
          { label: `Selected (${selectedRows.length})`, icon: FileSpreadsheet, disabled: !selectedRows.length, onSelect: () => exportRows(selectedRows, "selected") },
        ]} />
      </div>

      <section className={base.tiles} aria-label="Public assignments by state">
        {tiles.map((tile, index) => data ? (
          <KpiTile key={tile.id} label={tile.label} value={tile.value} tone={tile.tone} hint={TILE_HINTS[tile.id]} stagger={index} footnote={tile.footnote}
            selected={tileSelected(tile, state)} onSelect={() => update(tileSelected(tile, state) && tile.id !== "all" ? { status: "all", decision: "all" } : tile.filter)} />
        ) : <Skeleton key={tile.id} height={104} radius={18} />)}
      </section>
      {query.error && !data && (/can.t see applications|staff access/i.test(message(query.error, ""))
        ? <LockedState what="applicants’ hand-ins" />
        : <ErrorState message={message(query.error, "The submissions couldn't load.")} onRetry={query.refresh} />)}

      <section className={cx(kitStyles.widget, base.listCard)} aria-labelledby="public-list-title" aria-busy={query.loading || query.refreshing || undefined}>
        <h2 id="public-list-title" className={kitStyles.srOnly}>Submissions</h2>
        {(query.refreshing || shown.stale) && <span className={base.progress} aria-hidden="true" />}
        {notice && (
          <div className={base.notice} role="status">
            <Info size={16} aria-hidden="true" />
            <p>{notice.message}</p>
            <div className={base.noticeActions}><IconButton label="Dismiss" icon={X} size="sm" onClick={() => setNotice(null)} /></div>
          </div>
        )}
        {admin && assignments.length > 1 && (
          <div className={base.scrollTabs}>
            <Segmented label="Assignment" value={state.assignment || "all"} onChange={(assignment) => update({ assignment: assignment === "all" ? "" : assignment, review: "" })} items={assignmentItems} />
          </div>
        )}
        <div className={base.scrollTabs}>
          <Segmented label="Status" value={statusTabs.some((tab) => tab.value === state.status) ? state.status : ""} onChange={(status) => update({ status })} items={statusTabs} />
        </div>
        <div className={base.toolbar}>
          <SearchField ref={searchRef} className={base.search} value={state.search} onChange={(value) => update({ search: value })} placeholder="Search name, email, role or assignment…" label="Search submissions" shortcut="/" />
          <div className={base.scrollTabs}>
            <Segmented label="Decision" value={state.decision} onChange={(decision) => update({ decision })} items={decisionItems} />
          </div>
          <div className={base.toolbarRight}>
            <Menu label="Minimum résumé AI score" trigger={<Button icon={Star}>{state.minResume ? `Résumé ≥ ${state.minResume}` : "Résumé score"}</Button>} items={[
              { heading: "Résumé AI score at least" },
              { label: "Any score", icon: !state.minResume ? Check : NoIcon, onSelect: () => update({ minResume: "" }) },
              ...RESUME_PICKS.map((pick) => ({ label: `${pick} or more`, icon: state.minResume === pick ? Check : NoIcon, onSelect: () => update({ minResume: pick }) })),
            ]} />
            <AssignmentFilters state={state} update={update} />
            <Menu label="Sort submissions" trigger={<Button icon={ArrowUpDown}>{sortLabel}</Button>} items={[
              { heading: "Sort by" },
              ...SORTS.map((sort) => ({ label: sort.label, icon: sort.id === state.sort ? Check : NoIcon, onSelect: () => update({ sort: sort.id }) })),
            ]} />
            <IconButton label={density === "compact" ? "Comfortable rows" : "Compact rows"} icon={density === "compact" ? Rows3 : Rows4} onClick={() => setPrefs({ ...prefs, density: density === "compact" ? "comfortable" : "compact" })} />
          </div>
        </div>
        {chips.length > 0 && (
          <div className={base.chipRow}>
            {chips.map((chip) => <FilterChip key={chip.key} label={chip.label} onRemove={() => update(chip.patch)}>{chip.label}</FilterChip>)}
            <button type="button" className={kitStyles.linkButton} onClick={() => update(clearedFilters())}>Clear all</button>
          </div>
        )}
        {selectedRows.length > 0 && (
          <div className={base.bulkBar} role="toolbar" aria-label="Selected submissions">
            <strong>{selectedRows.length} selected</strong>
            {allSelected && selectedRows.length < filtered.length && (
              <button type="button" className={kitStyles.linkButton} disabled={stale} onClick={() => setSelected(new Set(filtered.map((row) => row.id)))}>
                <ListChecks size={14} aria-hidden="true" /> Select all {formatNumber(filtered.length)} matching
              </button>
            )}
            {selectedRows.length === filtered.length && filtered.length > rows.length && <small className={base.secondary}>All {formatNumber(filtered.length)} matching are selected.</small>}
            <div className={base.bulkActions}>
              {canReview && (
                <Button variant="primary" icon={BadgeCheck} disabled={bulkBusy || !qualifyPlan.ready.length} onClick={() => setConfirm({ kind: "qualify" })}
                  title={qualifyPlan.ready.length ? "Mark the selected hand-ins Qualified without opening each one" : "Choose hand-ins that haven’t been reviewed yet"}>
                  Qualify ({qualifyPlan.ready.length})
                </Button>
              )}
              {statusActions.map((action) => (
                <Button key={action.status} icon={UserCheck} disabled={bulkBusy || !movable(action).length} onClick={() => setConfirm({ kind: "status", action })}
                  title={`${STATUS_COPY[action.status][0]} the applications behind the selected hand-ins`}>
                  {STATUS_COPY[action.status][0]} ({movable(action).length})
                </Button>
              ))}
              {admin && (
                <Button icon={Send} disabled={bulkBusy || !offerable.length} onClick={() => setOfferRows(offerable)}
                  title={offerable.length ? "Send offers to the selected applicants who are Selected" : "Select applicants first, then send offers"}>
                  Send offers ({offerable.length})
                </Button>
              )}
              {canManage && (
                <Button icon={BellRing} disabled={reminding || !remindable.length} onClick={() => void remindSelected()}
                  title={remindable.length ? "Email a reminder with their link to the chosen applicants who haven’t handed in" : "Choose applicants who haven’t handed in yet"}>
                  {reminding ? "Reminding…" : `Remind${remindable.length ? ` (${remindable.length})` : ""}`}
                </Button>
              )}
              <Button icon={Copy} onClick={() => void copyEmails(selectedRows)}>Copy emails</Button>
              <Button icon={FileSpreadsheet} onClick={() => exportRows(selectedRows, "selected")}>Export selected</Button>
              <Button variant="ghost" icon={X} onClick={() => setSelected(new Set())}>Clear</Button>
            </div>
          </div>
        )}

        {query.error && !data ? null : !loadingFirst && !rows.length ? (
          data?.total ? (
            <EmptyState icon={SearchX} title="No submissions match" action={chips.length ? <Button onClick={() => update(clearedFilters())}>Clear filters</Button> : null}>Try another assignment, status, decision or search.</EmptyState>
          ) : (
            <EmptyState icon={ClipboardCheck} title="No assignments sent yet">Applicants get the assignment automatically when they apply to a role it covers.{admin ? " You can also send it to people who applied earlier." : ""}</EmptyState>
          )
        ) : (
          <div className={base.tableWrap}>
            <label className={base.cardSelectAll}>
              <input type="checkbox" checked={allSelected} disabled={!rows.length || stale}
                ref={(element) => { if (element) element.indeterminate = pageSelected > 0 && !allSelected; }}
                onChange={togglePage} />
              {allSelected ? "Deselect this page" : `Select all on this page (${rows.length})`}
            </label>
            <table className={base.table} data-density={density} data-stale={stale || undefined}>
              <caption className={kitStyles.srOnly}>Public assignment submissions. {pageSummary({ page, size: state.size, total: filtered.length })}. Sorted by {sortLabel.toLowerCase()}.</caption>
              <thead>
                <tr>
                  <th className={cx(base.checkCell, base.stickyCheck)}>
                    <input type="checkbox" aria-label="Select all submissions on this page" checked={allSelected} disabled={!rows.length || stale}
                      ref={(element) => { if (element) element.indeterminate = pageSelected > 0 && !allSelected; }}
                      onChange={togglePage} />
                  </th>
                  <th scope="col" className={base.stickyStart}>Applicant</th>
                  <th scope="col">Profile</th>
                  <th scope="col">Status</th>
                  <th scope="col">Hand-in</th>
                  <th scope="col">Manual</th>
                  <th scope="col">Résumé AI</th>
                  <th scope="col">Assignment AI</th>
                  <th scope="col">Decision</th>
                  <th scope="col" className={cx(base.actionsCell, base.stickyEnd)}><SrOnly>Actions</SrOnly></th>
                </tr>
              </thead>
              <tbody>
                {loadingFirst ? Array.from({ length: 6 }, (_, index) => (
                  <tr key={`loading-${index}`} aria-hidden="true">{Array.from({ length: 10 }, (__, cell) => <td key={cell}><Skeleton height={cell === 1 ? 32 : 14} width={cell === 0 ? 16 : `${76 - (cell % 3) * 14}%`} /></td>)}</tr>
                )) : rows.map((row) => {
                  const deadline = deadlineState(row, now);
                  const toReview = canReview && Boolean(row.submission) && !row.review;
                  const closed = CLOSED.includes(row.applicationStatus);
                  return (
                    <tr key={row.id} data-selected={selected.has(row.id) || undefined} data-active={state.review === row.id || undefined} data-attention={toReview || undefined}
                      onClick={(event) => { if (!stale && !event.target.closest("a,button,input,label,[role='menu']")) openReview(row.id); }}>
                      <td className={cx(base.checkCell, base.stickyCheck)}>
                        <input type="checkbox" aria-label={`Select ${row.name}`} checked={selected.has(row.id)} disabled={stale} onChange={() => toggleRow(row.id)} />
                      </td>
                      <td className={base.stickyStart}>
                        <div className={base.person}>
                          <Avatar name={row.name} size={density === "compact" ? 28 : 34} />
                          <div className={base.personText}>
                            <span className={base.nameLine}>
                              <button type="button" className={base.name} data-submission-id={row.id} disabled={stale} aria-label={`${row.name || "Applicant"}: ${toReview ? "review" : "open"} ${row.title}`} onClick={() => openReview(row.id)}>{row.name || "Applicant"}</button>
                              <ScheduleBadge schedule={row.schedule} />
                              {row.test && <Pill tone="warning" dot={false}>Test</Pill>}
                            </span>
                            <small>{row.email}</small>
                            {row.college && <small title={row.college}>{row.college}</small>}
                            <small className={base.role}>{row.program}{!state.assignment && assignments.length !== 1 ? ` · ${row.title}` : ""}</small>
                          </div>
                        </div>
                      </td>
                      <td><ProfileLinks item={row} onResume={canResume ? setResume : null} disabled={stale} /></td>
                      <td>
                        <span className={base.statusCell}>
                          <span title={STATUS_HELP[row.status]}><StatusPill status={row.status} /></span>
                        </span>
                        {!row.openedAt && row.delivery && row.delivery.status !== "sent" && <span className={base.delivery}><DeliveryBadge delivery={row.delivery} empty="" /></span>}
                        {closed && <small className={base.secondary}>Application {row.applicationStatus.toLowerCase()}</small>}
                        <div className={base.secondary}>{row.dueAt ? "Due " : "Start by "}
                        {deadlineOf(row) ? <Tip content={formatExact(deadlineOf(row))}><span className={base.dateText}>{shortWhen(deadlineOf(row))}</span></Tip> : <span className={base.muted}>—</span>}
                        </div>
                        {deadline && <span className={cx(kitStyles.toned, base.countdown)} data-tone={deadline.tone}>{deadline.label}</span>}
                        {row.extendedAt && <small className={base.secondary}>{row.secondChanceAt ? "Second chance given" : "Extended"}</small>}
                      </td>
                      <td data-label="Hand-in">
                        {row.submission ? (
                          <div className={base.links}>
                            {handedIn(row).filter((entry) => entry.type !== "text" && isWebLink(entry.value)).map((entry) => {
                              const Icon = HAND_IN_ICONS[entry.type] || ExternalLink;
                              return <a key={entry.id} href={entry.value} target="_blank" rel="noopener noreferrer" title={`${entry.label} (opens in a new tab)`} className={base.linkChip}><Icon size={13} aria-hidden="true" />{entry.label}</a>;
                            })}
                            <small className={base.secondary}>{shortWhen(row.submission.submittedAt)}{row.submission.late ? " · late" : ""}{row.submission.version > 1 ? ` · v${row.submission.version}` : ""}</small>
                          </div>
                        ) : <span className={base.muted}>{row.startedAt ? `Started ${shortWhen(row.startedAt)}` : row.openedAt ? `Opened ${shortWhen(row.openedAt)}` : "Not opened yet"}</span>}
                      </td>
                      <td className={base.scoreCell} data-label="Manual score">
                        {row.review?.bulk ? <small className={base.secondary}>{bulkReviewLabel(row.review)}</small> : row.review ? (
                          <>
                            <strong>{row.review.total}<small>/{row.review.max}</small></strong>
                            <Meter value={row.review.total} max={row.review.max || 1} tone={DECISION_TONES[row.review.decision] || "blue"} label={`${row.name}: ${row.review.total} of ${row.review.max}`} />
                          </>
                        ) : <span className={base.muted}>—</span>}
                      </td>
                      <td className={base.nowrap} data-label="Résumé AI score">
                        <AiScore application={{ aiScore: row.resumeAiScore, aiReviewStatus: row.resumeAiReviewStatus }} />
                      </td>
                      <td className={base.nowrap} data-label="Assignment AI score">
                        {!row.submission ? <span className={base.muted}>—</span> : row.aiReviewStatus === "pending" ? <span className={base.muted}>Scoring…</span> : (
                          <span className={styles.aiCell}>
                            {aiState(row) === "failed" ? <span className={base.muted}>Failed</span> : <AiScore application={row} />}
                            {canRescore && typeof row.aiScore !== "number" && ["failed", "unscored", "manual"].includes(aiState(row)) && (
                              <button type="button" className={kitStyles.linkButton} disabled={stale || Boolean(queuing)}
                                onClick={() => void queueScores([row], aiState(row) === "failed")}>
                                {queuing?.has(row.id) ? "Queuing…" : aiState(row) === "unscored" ? "Get score" : "Retry"}
                              </button>
                            )}
                            {aiState(row) !== "failed" && row.aiReadiness && <AiRecommendationBadge application={{ aiRecommendation: row.aiReadiness }} />}
                          </span>
                        )}
                      </td>
                      <td data-label="Decision">{row.review?.decision
                        ? <Pill tone={DECISION_TONES[row.review.decision]} dot={false}>{row.review.decision}</Pill>
                        : <span className={base.muted}>{row.submission ? "Pending" : "—"}</span>}</td>
                      <td className={cx(base.actionsCell, base.stickyEnd)}>
                        <div className={base.rowActions}>
                          {toReview
                            ? <Button variant="primary" className={base.reviewButton} disabled={stale} onClick={() => openReview(row.id)}>Review</Button>
                            : <IconButton label={`Open ${row.name}’s submission`} icon={ArrowUpRight} size="sm" disabled={stale} onClick={() => openReview(row.id)} />}
                          <Menu label={`Actions for ${row.name}`} trigger={<IconButton label={`Actions for ${row.name}`} icon={MoreHorizontal} size="sm" tip={false} disabled={stale} />} items={rowMenu(row)} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && filtered.length > 0 && (
          <Pager page={page} size={state.size} total={filtered.length} sizes={PAGE_SIZES} summary={pageSummary({ page, size: state.size, total: filtered.length })}
            onPage={(next) => update({ page: next }, true)} onSize={(size) => update({ size })} />
        )}
      </section>

      <ConfirmDialog open={confirm?.kind === "qualify"} onOpenChange={(next) => { if (!next && !bulkBusy) setConfirm(null); }}
        confirmLabel={bulkBusy ? "Qualifying…" : `Qualify ${qualifyPlan.ready.length}`} onConfirm={() => void qualifySelected()}
        title={`Qualify ${qualifyPlan.ready.length} ${qualifyPlan.ready.length === 1 ? "hand-in" : "hand-ins"}?`}>
        {`They’re marked Qualified without a scorecard${state.minResume ? `, noted as résumé AI score ≥ ${state.minResume}` : ""}. No email is sent.`}
        {qualifyPlan.notHandedIn + qualifyPlan.reviewed > 0 ? ` Skipped: ${[qualifyPlan.notHandedIn && `${qualifyPlan.notHandedIn} not handed in`, qualifyPlan.reviewed && `${qualifyPlan.reviewed} already reviewed`].filter(Boolean).join(", ")}.` : ""}
      </ConfirmDialog>
      <ConfirmDialog open={confirm?.kind === "status"} onOpenChange={(next) => { if (!next && !bulkBusy) setConfirm(null); }}
        confirmLabel={bulkBusy ? "Saving…" : STATUS_COPY[confirm?.action?.status]?.[2] || "Confirm"} onConfirm={() => { if (confirm?.action) void moveSelected(confirm.action); }}
        title={confirm?.action ? `${STATUS_COPY[confirm.action.status][0]} ${describeApplicants(movable(confirm.action))}?` : ""}>
        {STATUS_COPY[confirm?.action?.status]?.[1] || ""}
      </ConfirmDialog>
      {admin && (
        <Modal open={Boolean(offerRows)} className={selectByScoreStyles.wide} onOpenChange={(next) => { if (!next) setOfferRows(null); }}
          title={offerRows ? `Send offers to ${describeApplicants(offerRows)}` : "Send offers"}
          description="Choose the offer type (formal, instant or direct enrolment) and the terms, preview the letter, then send. Nothing is sent until the last step.">
          {offerRows && (
            <BulkOfferForm rows={offerRows} commands={commands} data={dashboardData} notify={notify} schedule={schedule} onClose={() => setOfferRows(null)}
              onDone={() => { setSelected(new Set()); void query.refresh(); }} />
          )}
        </Modal>
      )}
      {canResume && resume && <ResumeViewer application={{ id: resume.applicationId, name: resume.name }} open onOpenChange={open => { if (!open) setResume(null); }} />}
      <PublicReviewDrawer canResume={canResume} qualifyOnly={qualifyOnly} open={Boolean(state.review) && !outside} item={reviewItem} loading={!query.data} rows={stale ? [] : filtered} canReview={canReview} canManage={canManage}
        nextId={reviewItem && canReview ? nextToReview(filtered, reviewItem.id)?.id || null : null} now={now}
        onSelect={(id) => {
          const index = filtered.findIndex(row => row.id === id);
          update({ review: id, page: index < 0 ? page : Math.floor(index / state.size) + 1 }, true);
        }} onClose={() => update({ review: "" }, true)} onSaved={() => query.refresh()} returnFocus={focusRow} />
      {sending && <SendToEarlier assignments={assignments.filter((entry) => !entry.archived)} scoped={scoped} onClose={() => setSending(false)} onSent={() => query.refresh()} />}
    </div>
  );
}

/** Applicants to an assignment's roles who applied before it went automatically (or while it was off): pick who gets it. */
function SendToEarlier({ assignments, scoped = {}, onClose, onSent }) {
  const { commands, notify } = useDashboard();
  const [assignmentId, setAssignmentId] = useState(assignments[0]?.id || "");
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  // Only applicants in the page's batch and schedule.
  const eligible = useInternQuery("publicAssignment.eligible", { assignmentId, ...scoped }, { enabled: Boolean(assignmentId) });
  const rows = eligible.data?.items || [];
  const allPicked = rows.length > 0 && rows.every((row) => picked.has(row.applicationId));
  // Only people on the list as it stands now (a refresh or another assignment can drop someone).
  const chosenIds = rows.filter((row) => picked.has(row.applicationId)).map((row) => row.applicationId);
  const chosen = assignments.find((entry) => entry.id === assignmentId);
  const timing = chosen?.timer?.mode === "start"
    ? `Each has ${chosen.timer.startWithinDays || 3} ${Number(chosen.timer.startWithinDays) === 1 ? "day" : "days"} to press Start, then ${hoursLabel(chosen.timer.hours || 24)} to hand in.`
    : `Each gets their own deadline: ${hoursLabel(chosen?.timer?.hours || 24)} from the moment it’s sent.`;
  async function send() {
    if (!eligible.data || !chosenIds.length) return;
    setBusy(true);
    try {
      let sent = 0;
      const skipped = [];
      for (let start = 0; start < chosenIds.length; start += 500) {
        const result = await commands.publicAssignmentCommand("publicAssignment.send", { assignmentId, applicationIds: chosenIds.slice(start, start + 500) });
        if (!result.ok) { notify(`${message(result.error, "Couldn’t send the assignment.")}${sent ? ` ${sent} sent before it stopped.` : ""}`); return; }
        sent += result.data.sent || 0;
        skipped.push(...(result.data.skipped || []));
      }
      notify(`“${chosen?.title}” sent to ${sent} ${sent === 1 ? "applicant" : "applicants"}. The emails are going out now.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      await onSent();
      onClose();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Send to earlier applicants" description={`Applicants to the assignment’s roles who don’t have it yet and whose application is still open. ${timing}`} className={own.wideModal}>
      {assignments.length > 1 && (
        <label className={styles.field}>Assignment
          <select value={assignmentId} onChange={(event) => { setAssignmentId(event.target.value); setPicked(new Set()); }} disabled={busy}>{assignments.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select>
        </label>
      )}
      <QueryStatus query={eligible} label="applicants" />
      {eligible.data && !rows.length && <p className={base.nothing}>Everyone who applied to {chosen?.title ? `“${chosen.title}”’s roles` : "these roles"} already has it, or their application is closed.</p>}
      {rows.length > 0 && (
        <>
          <label className={own.pickAll}><input type="checkbox" checked={allPicked} disabled={busy} onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((row) => row.applicationId)))} /> Choose all {rows.length}</label>
          <ul className={own.pickList}>
            {rows.map((row) => (
              <li key={row.applicationId}>
                <label>
                  <input type="checkbox" checked={picked.has(row.applicationId)} disabled={busy} onChange={() => setPicked((set) => { const next = new Set(set); if (next.has(row.applicationId)) next.delete(row.applicationId); else next.add(row.applicationId); return next; })} />
                  <span><strong>{row.name}{row.test ? <em className={own.testTag}>Test</em> : null}</strong><small>{row.email} · {row.program} · {row.status} · applied {row.appliedOn}</small></span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className={legacy.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" icon={Send} onClick={() => void send()} disabled={busy || !chosenIds.length || !eligible.data}>{busy ? "Sending…" : `Send to ${chosenIds.length || ""} ${chosenIds.length === 1 ? "applicant" : "applicants"}`.replace("  ", " ")}</Button>
      </div>
    </Modal>
  );
}
