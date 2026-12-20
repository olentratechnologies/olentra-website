"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as Popover from "@radix-ui/react-popover";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowDown, ArrowUp, Bookmark, BookmarkMinus, BookmarkPlus, Check, Columns3, Download, ExternalLink, Eye, FileSpreadsheet, FileText,
  Filter, FlaskConical, GripVertical, Inbox, LayoutGrid, MailCheck, MoreHorizontal, Pencil, Rows3, Rows4, SearchX, Send, Sparkles, Star, Table2,
  Trash2, UserCheck, UserX, Video, X,
} from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternship } from "@/components/intern/InternshipProvider";
import { SELECTABLE_FROM, bulkActionsFor, canBulkUpdate, eligibleForOffer, runBulk, runBulkRequests } from "@/lib/intern/bulk.mjs";
import BulkOfferForm from "../BulkOfferForm";
import RejectUnprocessed from "../RejectUnprocessed";
import SelectByScoreDialog from "../SelectByScoreDialog";
import selectByScoreStyles from "../SelectByScoreDialog.module.css";
import { ScheduleBanner, useScope } from "../ScheduleSplit";
import { useBatchScope } from "../BatchScope";
import { describeApplicants, scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import { withBatchParam } from "@/lib/intern/batch-scope.mjs";
import { burstFrom } from "@/lib/confetti.mjs";
import { APPLICATION_EXPORT_COLUMNS, applicationExportRow, fetchAllPages } from "@/lib/intern/application-export.mjs";
import { internScheduleLabel } from "@/lib/intern/opportunities.mjs";
import { receivedAt } from "@/lib/intern/overview-model.mjs";
import { BROWSE_KEY } from "@/lib/intern/applicant-model.mjs";
import {
  AI_RECOMMENDATIONS, AI_REVIEW_STATUSES, APP_STATUSES, ASSIGNMENT_FILTERS, PAGE_SIZES, aiBadge, clearedFilters, filterChips, filterCount, invalidDateRange,
  listParams, pageSummary, readListState, scopeFromView, stateFromView, statusTiles, viewFilters, writeListState,
} from "@/lib/intern/applications-model.mjs";
import { hasStaffPermission } from "../staffAccess";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import ResumeViewer from "../ResumeViewer";
import { useBookmarks } from "../useBookmarks";
import AiLivePanel from "../AiLivePanel";
import { BookmarkToggle, Modal, exportCsv } from "../DashboardUI";
import ApplicationsBoard from "../ApplicationsBoard";
import EraseApplicantPanel from "../EraseApplicantPanel";
import {
  Avatar, Button, ConfirmDialog, EmptyState, ErrorState, FilterChip, IconButton, KitProvider, KpiTile, Menu, Pager, Pill, RelativeTime,
  SearchField, Segmented, Skeleton, SortHeader, SrOnly, StatusPill, ariaSort, cx, formatNumber, kitStyles, useHotkeys, useStoredState,
} from "../kit";
import styles from "./applications.module.css";

const COLUMN_SORT_KEYS = {
  Applicant: "name", Track: "program", College: "college", "Applied On": "appliedOn", Status: "status", Score: "score", "AI Score": "aiScore",
  "AI Recommendation": null, Reviewer: null, Actions: null,
};
const COLUMN_LABELS = { Track: "Role", "Applied On": "Received", "AI Recommendation": "AI review" };
const DEFAULT_COLUMNS = Object.keys(COLUMN_SORT_KEYS);
const COLUMNS_KEY = "olentra_application_columns_v1";
const VIDEOS_FIRST_KEY = "olentra_applications_videos_first_v1";
const LAYOUT_KEY = "olentra_applications_layout_v1";
const TILE_HINTS = {
  all: "Every application in this view, in any status.", Applied: "Just arrived, nobody has looked yet.", "Under Review": "Someone is reviewing them.",
  Shortlisted: "Shortlisted and emailed.", Selected: "Selected and emailed; send offers next.", Rejected: "Not selected.",
};
const CONFIRM_COPY = {
  "Under Review": ["Move", "They move to Under review. No email is sent.", "Move to under review"],
  Shortlisted: ["Shortlist", "Each applicant gets the “You’ve been shortlisted” email.", "Shortlist and email"],
  Selected: ["Select", "Each applicant moves through Under review and Shortlisted to Selected, and gets one “You’re selected” email with a link to sign in to their portal. Applicants who already have a final decision are skipped. Send offers afterwards.", "Select and email"],
  Rejected: ["Reject", "Each applicant is notified in their portal that their application was not selected. You can change a decision later from the applicant’s page.", "Reject applicants"],
};

function moveColumn(order, source, target) {
  const index = order.indexOf(target);
  if (!order.includes(source) || index < 0 || source === target) return order;
  const next = order.filter((column) => column !== source);
  next.splice(index, 0, source);
  return next;
}
const scoreTone = (score) => (score >= 8 ? "green" : score >= 6 ? "blue" : score >= 4 ? "warning" : "danger");

/**
 * The Applications workspace for one schedule view: status tiles, role tabs, search and grouped
 * filters (all kept in the address bar so views can be shared), saved views, a customisable table or
 * a board, and bulk decisions. The decision, offer, deletion and AI-review flows are unchanged.
 */
export default function ApplicationsWorkspace({ view, chooseView }) {
  const { data, query, setQuery, notify, updateApplication, account, testMode } = useDashboard();
  const router = useRouter();
  const canReview = hasStaffPermission(account, "applications.review");
  const canResume = hasStaffPermission(account, "resumes.read");
  const isAdmin = account?.staffRole === "admin";
  const { commands, connected, staffEvents } = useInternship();
  const [resumeApplication, setResumeApplication] = useState(null);

  // ---- List state, mirrored in the address bar ----
  // Read through the router: after a navigation, window.location only changes once this render commits.
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => readListState(searchParams.toString()));
  const update = useCallback((patch, keepPage = false) => setState((current) => ({ ...current, ...patch, page: keepPage ? (patch.page ?? current.page) : 1 })), []);
  useEffect(() => {
    const next = `${window.location.pathname}${writeListState(state, window.location.search)}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [state]);
  const badDates = invalidDateRange(state);

  // ---- Preferences kept in this browser ----
  const [videosFirst, setVideosFirst] = useState(false);
  const [layout, setLayout] = useState("table");
  useEffect(() => {
    try { setVideosFirst(localStorage.getItem(VIDEOS_FIRST_KEY) === "1"); if (localStorage.getItem(LAYOUT_KEY) === "board") setLayout("board"); } catch { /* storage blocked */ }
  }, []);
  function toggleVideosFirst() {
    setVideosFirst((value) => { try { localStorage.setItem(VIDEOS_FIRST_KEY, value ? "0" : "1"); } catch { /* storage blocked */ } return !value; });
    update({});
  }
  function chooseLayout(next) { setLayout(next); try { localStorage.setItem(LAYOUT_KEY, next); } catch { /* storage blocked */ } }
  const [prefs, setPrefs] = useStoredState(account?.id ? `olentra.intern.applications.v1:${account.id}` : null, { density: "comfortable" });
  const density = prefs?.density === "compact" ? "compact" : "comfortable";

  const [columnsOpen, setColumnsOpen] = useState(false);
  const [columnOrder, setColumnOrder] = useState(DEFAULT_COLUMNS);
  const [hiddenColumns, setHiddenColumns] = useState([]);
  const [columnsLoaded, setColumnsLoaded] = useState(false);
  const draggedColumn = useRef(null);
  const visibleColumns = columnOrder.filter((column) => !hiddenColumns.includes(column));
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLUMNS_KEY));
      if (Array.isArray(saved?.order) && Array.isArray(saved.hidden)) {
        const order = [...new Set([...saved.order.filter((id) => DEFAULT_COLUMNS.includes(id)), ...DEFAULT_COLUMNS])];
        setColumnOrder(order);
        const hidden = order.filter((id) => saved.hidden.includes(id));
        setHiddenColumns(hidden.length === order.length ? [] : hidden);
      }
    } catch { /* Browser storage may be unavailable. */ }
    setColumnsLoaded(true);
  }, []);
  useEffect(() => {
    if (columnsLoaded) { try { localStorage.setItem(COLUMNS_KEY, JSON.stringify({ order: columnOrder, hidden: hiddenColumns })); } catch { /* Preferences still apply for this session. */ } }
  }, [columnOrder, hiddenColumns, columnsLoaded]);

  // ---- Queries ----
  const debouncedSearch = useInternSearch(state.search);
  const debouncedQuery = useInternSearch(query);
  // The page's place in the hierarchy: the top-bar batch, then Full-time / Part-time.
  const scope = useScope(view);
  const { setBatch, current: currentBatch } = useBatchScope();
  const queryParams = { ...listParams(state, view, debouncedSearch, scope.batch), query: debouncedQuery };
  const listQuery = useInternQuery("application.list", { ...queryParams, page: state.page, pageSize: state.size, sortField: state.sort, sortDirection: state.dir, videosFirst }, { enabled: !badDates });
  // Role-tab counts leave the role out, so every tab keeps its own count; everything else still applies.
  const { programId: _excludeProgram, ...tabSummaryParams } = queryParams;
  const tabSummaryQuery = useInternQuery("application.list", { ...tabSummaryParams, skill: "all", page: 1, pageSize: 1, facets: true }, { enabled: !badDates });
  const summaryQuery = useInternQuery("application.list", { ...queryParams, skill: "all", page: 1, pageSize: 1, facets: true }, { enabled: !badDates });
  const reviewersQuery = useInternQuery("staff.reviewers", {}, { enabled: canReview });
  const reviewers = reviewersQuery.data || [];
  const viewsQuery = useInternQuery("view.list", {});
  const savedViews = viewsQuery.data || [];
  const waitingQuery = useInternQuery("application.list", { ...scope.params, status: "Selected", withoutOffer: true, page: 1, pageSize: 1 }, { enabled: isAdmin });
  const waitingCount = waitingQuery.data?.total || 0;
  const refreshListsRef = useRef(null);
  refreshListsRef.current = () => { void listQuery.refresh(); void tabSummaryQuery.refresh(); void summaryQuery.refresh(); };
  const bookmarks = useBookmarks({ commands, notify, onChanged: () => Promise.all([listQuery.refresh(), tabSummaryQuery.refresh(), summaryQuery.refresh()]) });

  // Keep showing the last result while a new page, sort or filter loads.
  const lastList = useRef(null), lastSummary = useRef(null), lastTabs = useRef(null);
  if (listQuery.data) lastList.current = listQuery.data;
  if (summaryQuery.data) lastSummary.current = summaryQuery.data;
  if (tabSummaryQuery.data) lastTabs.current = tabSummaryQuery.data;
  const result = listQuery.data || lastList.current || { items: [], total: 0 };
  const summary = summaryQuery.data || lastSummary.current;
  const tabSummary = tabSummaryQuery.data || lastTabs.current;
  const applications = result.items;
  const switching = !listQuery.data && Boolean(lastList.current);
  // Remember this page of results so an applicant's page can offer previous / next.
  useEffect(() => {
    if (!listQuery.data) return;
    try { sessionStorage.setItem(BROWSE_KEY, JSON.stringify({ ids: listQuery.data.items.map((row) => row.id), href: `${window.location.pathname}${window.location.search}` })); } catch { /* storage blocked */ }
  }, [listQuery.data]);
  const loadingFirst = listQuery.loading && !lastList.current && !badDates;
  useEffect(() => {
    if (!listQuery.data || state.page <= 1) return;
    const last = Math.max(1, Math.ceil(listQuery.data.total / state.size));
    if (state.page > last) update({ page: last }, true);
  }, [listQuery.data, state.page, state.size, update]);

  // ---- Live arrivals ----
  const [freshIds, setFreshIds] = useState(() => new Set());
  useEffect(() => {
    if (!connected || !staffEvents) return undefined;
    const timers = [];
    const stop = staffEvents.listen(({ applicationId }) => {
      if (!applicationId) return;
      setFreshIds((current) => new Set(current).add(applicationId));
      refreshListsRef.current?.();
      timers.push(setTimeout(() => setFreshIds((current) => { const next = new Set(current); next.delete(applicationId); return next; }), 6500));
    });
    return () => { stop(); timers.forEach(clearTimeout); };
  }, [connected, staffEvents]);

  // ---- Saved views (on the server, per staff member) ----
  const [activeView, setActiveView] = useState("");
  const [savingView, setSavingView] = useState(null); // { name }
  const [deletingView, setDeletingView] = useState(null);
  function applyView(id) {
    const saved = savedViews.find((item) => item.id === id);
    if (!saved) return;
    const restored = stateFromView(saved.filters || {});
    const target = scopeFromView(saved.filters || {});
    const batchChanges = target.batch && target.batch !== scope.batch, scheduleChanges = target.schedule && target.schedule !== view;
    if (!batchChanges && !scheduleChanges) { setActiveView(id); update(restored); return; }
    // A view saved in another batch or schedule: put its filters in the address, then switch.
    // (Switching batch reloads the page content, which reads its filters back from the address.)
    const query = new URLSearchParams(writeListState({ ...state, ...restored, page: 1 }, window.location.search));
    if (scheduleChanges) query.set("schedule", target.schedule);
    const text = query.toString();
    window.history.replaceState(null, "", withBatchParam(`${window.location.pathname}${text ? `?${text}` : ""}`, batchChanges ? target.batch : scope.batch, currentBatch));
    if (batchChanges) setBatch(target.batch); else { setActiveView(id); update(restored); }
  }
  async function saveView(name) {
    const result = await commands.saveView(name, viewFilters(state, { batch: scope.batch, schedule: view }));
    if (!result.ok) { notify(typeof result.error === "string" ? result.error : result.error?.message || "Could not save the view."); return; }
    notify(`Saved “${name}”.`);
    setActiveView(result.data.id);
    setSavingView(null);
    void viewsQuery.refresh();
  }
  async function deleteView(saved) {
    const result = await commands.deleteView(saved.id);
    if (!result.ok) { notify("Could not delete the view."); return; }
    if (activeView === saved.id) setActiveView("");
    void viewsQuery.refresh();
  }
  function resetFilters() { setActiveView(""); setQuery(""); update(clearedFilters()); }

  // ---- Selection and bulk actions ----
  const [selected, setSelected] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const stateKey = JSON.stringify({ ...state, query, videosFirst, batch: scope.batch });
  useEffect(() => { setSelected(new Set()); }, [stateKey]);
  const selectable = canReview ? applications.filter((application) => isAdmin || canBulkUpdate(application, { isAdmin })) : [];
  const eligibleOffer = (row) => row.offerReminder && !row.offerReminder.covered && Date.parse(row.offerReminder.expiresOn) > Date.now();
  const selectedRows = selectable.filter((application) => selected.has(application.id));
  const allSelected = selectable.length > 0 && selectedRows.length === selectable.length;
  const toggleRow = (id) => setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(selectable.map((application) => application.id)));

  const [confirmBulk, setConfirmBulk] = useState(null);
  async function remindOffers(rows, bulk = false) {
    if (bulkBusy) return;
    setBulkBusy(true);
    try {
      const eligible = rows.filter(eligibleOffer);
      let queued = 0, skipped = rows.length - eligible.length;
      const { failed } = await runBulk(eligible, async (row) => {
        const result = await commands.remindOffer(row.id);
        if (result.ok) { if (result.data.queued) queued++; else skipped++; }
        return result;
      });
      if (bulk) setSelected(new Set(failed.map(({ item }) => item.id)));
      notify(`Offer reminders: ${queued} queued, ${skipped} skipped, ${failed.length} failed.${failed[0] ? " " + failed[0].error : ""}`);
      await listQuery.refresh();
    } finally { setBulkBusy(false); }
  }
  async function applyBulk(action, trigger) {
    if (bulkBusy || !selectedRows.length) return;
    const rows = selectedRows.filter((application) => canBulkUpdate(application, { isAdmin }) && application.status !== action.status && (!action.path || SELECTABLE_FROM.includes(application.status)));
    const unchanged = selectedRows.length - rows.length;
    setBulkBusy(true);
    try {
      // One request per 25 rows; the server applies each row with the normal single-update rules.
      const { succeeded, failed } = await runBulkRequests(rows, (chunk) => commands.bulkSetApplicationStatus(chunk.map((application) => ({ id: application.id, expectedVersion: application.version })), action.status, { path: action.path }));
      const verb = { "Under Review": "moved to under review", Shortlisted: "shortlisted", Selected: "selected", Rejected: "rejected" }[action.status];
      const parts = [`${succeeded.length} ${succeeded.length === 1 ? "applicant" : "applicants"} ${verb}`];
      if (unchanged) parts.push(action.path ? `${unchanged} skipped — already decided` : `${unchanged} already ${action.status.toLowerCase()}`);
      if (failed.length) parts.push(`${failed.length} skipped — changed by someone else or not allowed`);
      notify(parts.join(" · ") + ".");
      if (succeeded.length && action.status !== "Rejected" && trigger) burstFrom(trigger, { count: 60 });
      setSelected(new Set(failed.map(({ item }) => item.id)));
      refreshListsRef.current?.();
    } finally { setBulkBusy(false); setConfirmBulk(null); }
  }
  async function assignSelected(assigneeId) {
    if (bulkBusy || !selectedRows.length) return;
    setBulkBusy(true);
    try {
      const result = await commands.assignApplications(selectedRows.map((application) => application.id), assigneeId);
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : result.error?.message || "Could not assign these applications."); return; }
      const name = result.data?.assigneeName;
      notify(name ? `${selectedRows.length} ${selectedRows.length === 1 ? "application" : "applications"} assigned to ${name}.` : `${selectedRows.length} unassigned.`);
      setSelected(new Set());
      void listQuery.refresh();
    } finally { setBulkBusy(false); }
  }
  async function bookmarkSelected(bookmarked) {
    if (bulkBusy || !selectedRows.length) return;
    setBulkBusy(true);
    try {
      const count = selectedRows.length;
      if (!(await bookmarks.setBookmarked(selectedRows, bookmarked))) return;
      const noun = `${count} ${count === 1 ? "applicant" : "applicants"}`;
      notify(bookmarked ? `${noun} bookmarked.` : `Bookmark removed from ${noun}.`);
      setSelected(new Set());
    } finally { setBulkBusy(false); }
  }
  async function rerunAiSelected() {
    if (bulkBusy || !selectedRows.length) return;
    setBulkBusy(true);
    try {
      const result = await commands.rerunAiReview(selectedRows.map((application) => application.id));
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : result.error?.message || "Couldn't queue the AI review."); return; }
      const { queued = 0, skipped = 0 } = result.data || {};
      notify(`${queued} ${queued === 1 ? "resume" : "resumes"} queued for AI review${skipped ? ` · ${skipped} without a resume skipped` : ""}.`);
      setSelected(new Set());
      refreshListsRef.current?.();
    } finally { setBulkBusy(false); }
  }

  // ---- Deleting (admins) ----
  const [bulkDeletion, setBulkDeletion] = useState(null);
  const [deletePhrase, setDeletePhrase] = useState("");
  const [loadingDeletion, setLoadingDeletion] = useState(false);
  const [deleteProgress, setDeleteProgress] = useState(0);
  const [deleteFailures, setDeleteFailures] = useState([]);
  const [deletingApplication, setDeletingApplication] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [boardVersion, setBoardVersion] = useState(0);
  async function prepareDeletion(all = false) {
    if (!isAdmin || bulkBusy || loadingDeletion) return;
    setLoadingDeletion(true); setDeletePhrase(""); setDeleteFailures([]); setDeleteProgress(0);
    try {
      // Freeze the full unfiltered list before asking for confirmation.
      const rows = all ? (await fetchAllPages((page) => commands.listApplications({ page, pageSize: 100, sortField: "appliedOn", sortDirection: "asc" }), { max: Infinity })).items : selectedRows;
      const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
      if (!unique.length) { notify("No applications to delete."); return; }
      setBulkDeletion({ all, rows: unique });
    } catch (error) { notify(error?.message || "Could not load applications for deletion."); }
    finally { setLoadingDeletion(false); }
  }
  async function deleteApplications(event) {
    event.preventDefault();
    if (!isAdmin || bulkBusy || !bulkDeletion || deletePhrase !== `DELETE ${bulkDeletion.rows.length}`) return;
    setBulkBusy(true); setDeleteProgress(0);
    try {
      const { succeeded, failed } = await runBulk(bulkDeletion.rows, async (application) => {
        try { return await commands.eraseApplicant(application.id, application.email); }
        finally { setDeleteProgress((value) => value + 1); }
      }, 2);
      setSelected(new Set(failed.map(({ item }) => item.id)));
      setDeleteFailures(failed);
      notify(`${succeeded.length} applications permanently deleted. ${failed.length ? `${failed.length} could not be deleted; review the details.` : ""}`);
      setBoardVersion((value) => value + 1);
      refreshListsRef.current?.();
      if (!failed.length) setBulkDeletion(null);
      else { setBulkDeletion({ all: false, rows: failed.map(({ item }) => item) }); setDeletePhrase(""); }
    } finally { setBulkBusy(false); }
  }

  // ---- Status, AI review, offers ----
  const [editingApplication, setEditingApplication] = useState(null);
  const [nextStatus, setNextStatus] = useState("");
  const [saving, setSaving] = useState(false);
  async function saveStatus(event) {
    event.preventDefault();
    if (!editingApplication || !nextStatus || saving) return;
    setSaving(true);
    try {
      if (nextStatus !== editingApplication.status) {
        if ((await updateApplication(editingApplication.id, { status: nextStatus }, editingApplication.version)) === false) return;
        notify(`${editingApplication.name} is now ${nextStatus.toLowerCase()}.`);
      }
      setEditingApplication(null);
    } finally { setSaving(false); }
  }
  const [aiQueuing, setAiQueuing] = useState(() => new Set());
  async function queueAiReview(application) {
    if (aiQueuing.has(application.id)) return;
    setAiQueuing((current) => new Set(current).add(application.id));
    try {
      const result = await commands.rerunAiReview([application.id]);
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : result.error?.message || "Couldn't queue the AI review."); return; }
      notify(result.data?.queued ? `${application.name}'s resume is queued for AI review.` : `${application.name} has no resume to review.`);
      refreshListsRef.current?.();
    } finally { setAiQueuing((current) => { const next = new Set(current); next.delete(application.id); return next; }); }
  }
  const [scoringAll, setScoringAll] = useState(false);
  const [confirmScoreAll, setConfirmScoreAll] = useState(false);
  async function scoreAllUnscored() {
    if (scoringAll) return;
    setScoringAll(true);
    try {
      const result = await commands.scoreAllApplications();
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : result.error?.message || "Couldn't queue the AI reviews."); return; }
      const queued = result.data?.queued || 0;
      notify(queued ? `${queued.toLocaleString()} ${queued === 1 ? "application" : "applications"} queued for AI review.` : "Every application with a resume already has an AI review.");
      refreshListsRef.current?.();
    } finally { setScoringAll(false); setConfirmScoreAll(false); }
  }
  const [selectByScoreOpen, setSelectByScoreOpen] = useState(false);
  const [offerRows, setOfferRows] = useState(null);
  const [loadingWaiting, setLoadingWaiting] = useState(false);
  async function openWaitingOffers() {
    if (loadingWaiting) return;
    setLoadingWaiting(true);
    try {
      const { items } = await fetchAllPages((page) => commands.listApplications({ ...scope.params, status: "Selected", withoutOffer: true, page, pageSize: 100, sortField: "aiScore", sortDirection: "desc" }));
      if (!items.length) { notify("Everyone selected here already has an offer."); return; }
      setOfferRows(items);
    } catch (error) { notify(error?.message || "Couldn’t load the applicants waiting for an offer."); }
    finally { setLoadingWaiting(false); }
  }

  // ---- Export ----
  const [exporting, setExporting] = useState(false);
  async function exportApplications(kind) {
    if (exporting) return;
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === "selected") { exportCsv(`olentra-applications-${stamp}.csv`, APPLICATION_EXPORT_COLUMNS, selectedRows.map(applicationExportRow)); notify(`${selectedRows.length} selected applications exported.`); return; }
    setExporting(true);
    try {
      const { items, total, capped } = await fetchAllPages((number) => commands.listApplications({ ...queryParams, page: number, pageSize: 100, sortField: state.sort, sortDirection: state.dir, videosFirst }));
      exportCsv(`olentra-applications-${stamp}.csv`, APPLICATION_EXPORT_COLUMNS, items.map(applicationExportRow));
      notify(capped ? `Exported the first ${items.length.toLocaleString()} of ${total.toLocaleString()} matching applications. Narrow the filters to export the rest.` : `${items.length.toLocaleString()} matching ${items.length === 1 ? "application" : "applications"} exported.`);
    } catch (error) { notify(error?.message || "Couldn't export the applications. Please try again."); }
    finally { setExporting(false); }
  }

  const searchRef = useRef(null);
  useHotkeys({ "/": () => searchRef.current?.focus() });
  const programs = (data.programs || []).filter((program) => program.status !== "draft" || testMode);
  const programColor = (id) => programs.find((program) => program.id === id)?.color || "var(--ad-blue)";
  const trackTabs = [{ value: "all", label: "All roles", count: tabSummary?.total }, ...programs.map((program) => ({ value: program.id, label: program.name, count: tabSummary ? tabSummary.counts?.programs?.[program.id] || 0 : undefined }))];
  const chips = filterChips(state, { programs });
  const filtersInUse = filterCount(state);
  const tiles = statusTiles(summary);
  const open = (application) => router.push(`/intern/dashboard/applications/${encodeURIComponent(application.id)}`);
  const changeSort = (field) => update({ sort: field, dir: state.sort === field && state.dir === "asc" ? "desc" : "asc" });
  const title = view === "all" ? "Applications" : `${scheduleLabel(view)} applications`;

  function rowMenu(application) {
    return [
      { label: "Open application", icon: ExternalLink, onSelect: () => open(application) },
      canResume && application.resumeAttachmentId && { label: "View résumé", icon: FileText, onSelect: () => setResumeApplication(application) },
      canReview && (isAdmin || ["Applied", "Under Review", "Shortlisted"].includes(application.status)) && { label: "Update status", icon: Pencil, onSelect: () => { setEditingApplication(application); setNextStatus(application.status); } },
      canReview && application.resumeAttachmentId && application.aiReviewStatus !== "pending" && { label: application.aiRecommendation ? "Re-scan résumé with AI" : "Get AI score", icon: Sparkles, onSelect: () => void queueAiReview(application) },
      isAdmin && application.offerReminder && { label: `Send offer reminder${application.offerReminder.lastQueuedAt ? " (sent before)" : ""}`, icon: MailCheck, disabled: bulkBusy || !eligibleOffer(application), onSelect: () => void remindOffers([application]) },
      isAdmin && "separator",
      isAdmin && { label: "Delete application", icon: Trash2, onSelect: () => setDeletingApplication(application) },
    ].filter(Boolean);
  }

  function cell(column, application) {
    switch (column) {
      case "Applicant": {
        return (
          <td key={column} className={cx(styles.stickyStart, !canReview && styles.flush)}>
            <div className={styles.person}>
              <Avatar name={application.name} initials={application.initials} color={application.avatarColor} size={density === "compact" ? 28 : 34} />
              <div className={styles.personText}>
                <span className={styles.nameLine}>
                  <Link href={`/intern/dashboard/applications/${encodeURIComponent(application.id)}`} className={styles.name}>{application.name}</Link>
                  {application.test && <Pill tone="warning" dot={false} title="Submitted by an admin as a test">Test</Pill>}
                  {application.hasVideo && <span className={styles.videoMark} title="Intro video shared"><Video size={12} aria-hidden="true" /><SrOnly>Intro video shared</SrOnly></span>}
                  {freshIds.has(application.id) && <span className={styles.newBadge}>New</span>}
                </span>
                <small>{application.email}</small>
              </div>
              <BookmarkToggle bookmarked={bookmarks.isBookmarked(application)} name={application.name} by={application.bookmarkedByName} on={application.bookmarkedOn} canEdit={canReview} busy={bookmarks.isBusy(application)} onToggle={(next) => void bookmarks.setBookmarked([application], next)} />
            </div>
          </td>
        );
      }
      case "Track":
        return (
          <td key={column}>
            <span className={styles.roleChip}><i style={{ "--swatch": programColor(application.programId) }} aria-hidden="true" /><span>{application.program || "—"}</span></span>
            <small className={styles.secondary}>{internScheduleLabel(application.schedule)}</small>
          </td>
        );
      case "College": return <td key={column} className={styles.college}>{application.college || <span className={styles.muted}>Not provided</span>}</td>;
      case "Applied On": return <td key={column} className={styles.nowrap}><RelativeTime value={receivedAt(application)} /></td>;
      case "Status": return <td key={column}><StatusPill status={application.status} /></td>;
      case "Score": return <td key={column} className={styles.number}>{typeof application.score === "number" ? application.score.toFixed(1) : <span className={styles.muted} aria-label="Not scored">—</span>}</td>;
      case "AI Score":
        return (
          <td key={column} className={styles.number}>
            {canReview && application.resumeAttachmentId && application.aiReviewStatus !== "pending" && typeof application.aiScore !== "number"
              ? <button type="button" className={kitStyles.linkButton} disabled={aiQueuing.has(application.id)} onClick={() => void queueAiReview(application)}>{aiQueuing.has(application.id) ? "Queuing…" : application.aiReviewStatus === "manual" ? "Retry" : "Get score"}</button>
              : typeof application.aiScore === "number" ? <b className={cx(kitStyles.toned, styles.score)} data-tone={scoreTone(application.aiScore)}>{application.aiScore.toFixed(1)}</b>
                : application.aiReviewStatus === "pending" ? <span className={styles.muted}>Reviewing…</span> : <span className={styles.muted} aria-label="No AI score">—</span>}
          </td>
        );
      case "AI Recommendation": {
        const badge = aiBadge(application);
        return <td key={column}>{badge ? <span title={badge.title}><Pill tone={badge.tone} dot={false}>{badge.label}</Pill><SrOnly>{badge.title}</SrOnly></span> : <span className={styles.muted} aria-label="No AI review">—</span>}</td>;
      }
      case "Reviewer": return <td key={column} className={styles.nowrap}>{application.assignedToName || <span className={styles.muted} aria-label="Unassigned">—</span>}</td>;
      case "Actions":
        return (
          <td key={column} className={cx(styles.actionsCell, styles.stickyEnd)}>
            <Menu label={`Actions for ${application.name}`} trigger={<IconButton label={`Actions for ${application.name}`} icon={MoreHorizontal} size="sm" tip={false} />} items={rowMenu(application)} />
          </td>
        );
      default: return null;
    }
  }

  return (
    <KitProvider>
      <div className={styles.page}>
        <ScheduleBanner view={view} noun="applications" onChoose={chooseView} />
        <header className={styles.header}>
          <div>
            <h1 className={styles.title}>{title}</h1>
            <p className={styles.subtitle}>{view === "all" ? "Full-time and part-time applications together." : `Review and decide on ${scheduleLabel(view).toLowerCase()} applications only.`} Select a row to open the applicant.</p>
          </div>
          <div className={styles.headerActions}>
            {isAdmin && waitingCount > 0 && (
              <Button variant="primary" icon={Send} onClick={() => void openWaitingOffers()} disabled={loadingWaiting} title={`Selected ${view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `}applicants who don’t have an offer yet`}>
                {loadingWaiting ? "Loading…" : `Send waiting offers (${waitingCount})`}
              </Button>
            )}
            {isAdmin && <RejectUnprocessed view={view} onDone={() => refreshListsRef.current?.()} renderTrigger={({ open: openReject, count, disabled }) => (
              <Button icon={UserX} onClick={openReject} disabled={disabled} title="Reject applications nobody has processed, and send the rejection email">Reject unprocessed{count != null ? ` (${count})` : ""}</Button>
            )} />}
            <Menu label="Export applications" trigger={<Button icon={Download} disabled={exporting || badDates || !result.total}>{exporting ? "Exporting…" : "Export"}</Button>} items={[
              { heading: "Download CSV" },
              { label: `Everything matching (${formatNumber(result.total)})`, icon: FileSpreadsheet, onSelect: () => void exportApplications("all") },
              { label: `Selected (${selectedRows.length})`, icon: FileSpreadsheet, onSelect: () => void exportApplications("selected"), disabled: !selectedRows.length },
            ]} />
            {isAdmin && (
              <Menu label="More admin tools" trigger={<IconButton label="More admin tools" icon={MoreHorizontal} />} items={[
                { heading: "AI review" },
                { label: scoringAll ? "Queuing…" : "Score all unscored", icon: Sparkles, onSelect: () => setConfirmScoreAll(true), disabled: scoringAll },
                { label: "Select by AI score…", icon: Check, onSelect: () => setSelectByScoreOpen(true) },
                "separator",
                { label: "View all offers", icon: Send, onSelect: () => router.push("/intern/dashboard/offers") },
                { label: "Test application", icon: FlaskConical, onSelect: () => router.push("/intern/dashboard/applications/test-application") },
                // "Delete all" removes every application, so it's only offered in the All view.
                ...(view === "all" ? ["separator", { label: loadingDeletion ? "Loading applications…" : "Delete all applications…", icon: Trash2, onSelect: () => void prepareDeletion(true), disabled: bulkBusy || loadingDeletion }] : []),
              ]} />
            )}
          </div>
        </header>

        <section className={styles.tiles} aria-label="Applications by status">
          {tiles.map((tile, index) => summary ? (
            <KpiTile key={tile.id} label={tile.label} value={tile.value} tone={tile.tone} hint={TILE_HINTS[tile.id]} stagger={index}
              footnote={tile.share != null ? `${tile.share}% of this view` : chips.length ? "matching your filters" : null}
              selected={state.status === tile.id} onSelect={() => update({ status: state.status === tile.id && tile.id !== "all" ? "all" : tile.id })} />
          ) : <Skeleton key={tile.id} height={96} radius={18} />)}
        </section>
        {summaryQuery.error && !summary && <ErrorState message="The application totals couldn't load." onRetry={summaryQuery.refresh} />}

        <section className={cx(kitStyles.widget, styles.listCard)} aria-labelledby="applications-list-title" aria-busy={listQuery.loading || listQuery.refreshing || undefined}>
          <h2 id="applications-list-title" className={kitStyles.srOnly}>Application list</h2>
          {(listQuery.refreshing || switching) && <span className={styles.progress} aria-hidden="true" />}
          <div className={styles.roleTabs}>
            <Segmented label="Role" value={state.track} onChange={(track) => update({ track })} items={trackTabs} />
          </div>

          <div className={styles.toolbar}>
            <SearchField ref={searchRef} className={styles.search} value={state.search} onChange={(search) => update({ search })} placeholder="Search name, email, college, skill…" label="Search applications" shortcut="/" />
            <div className={styles.toggles} role="group" aria-label="Quick filters">
              <button type="button" className={styles.toggle} aria-pressed={state.bookmarked} onClick={() => update({ bookmarked: !state.bookmarked })}>
                <Star size={14} aria-hidden="true" fill={state.bookmarked ? "currentColor" : "none"} />Bookmarked{summary?.counts?.bookmarked != null ? <b>{summary.counts.bookmarked}</b> : null}
              </button>
              {canReview && <button type="button" className={styles.toggle} aria-pressed={state.assignee === "me"} onClick={() => update({ assignee: state.assignee === "me" ? "all" : "me" })}><UserCheck size={14} aria-hidden="true" />Assigned to me</button>}
              <button type="button" className={styles.toggle} aria-pressed={videosFirst} onClick={toggleVideosFirst} title="Show applicants who shared an intro video at the top"><Video size={14} aria-hidden="true" />Videos first</button>
            </div>
            <div className={styles.toolbarRight}>
              <AiLivePanel pendingCount={summary?.counts?.aiPending || 0} />
              <FiltersPopover state={state} update={update} summary={summary} count={filtersInUse} badDates={badDates} onReset={resetFilters} />
              <Menu label="Saved views" trigger={<Button icon={Bookmark}>{savedViews.find((item) => item.id === activeView)?.name || "Views"}</Button>} items={[
                { heading: savedViews.length ? "Your saved views" : "No saved views yet" },
                ...savedViews.map((item) => ({ label: `${item.id === activeView ? "✓ " : ""}${item.name}`, icon: Eye, onSelect: () => applyView(item.id) })),
                "separator",
                { label: "Save current view…", icon: BookmarkPlus, onSelect: () => setSavingView({ name: savedViews.find((item) => item.id === activeView)?.name || "" }) },
                ...(activeView ? [{ label: "Delete this view…", icon: BookmarkMinus, onSelect: () => setDeletingView(savedViews.find((item) => item.id === activeView)) }] : []),
              ]} />
              <Segmented label="Layout" value={layout} onChange={chooseLayout} items={[{ value: "table", label: <Table2 size={14} aria-hidden="true" />, ariaLabel: "Table" }, { value: "board", label: <LayoutGrid size={14} aria-hidden="true" />, ariaLabel: "Board" }]} />
              {layout === "table" && <IconButton label="Customize columns" icon={Columns3} onClick={() => setColumnsOpen(true)} />}
              {layout === "table" && <IconButton label={density === "compact" ? "Comfortable rows" : "Compact rows"} icon={density === "compact" ? Rows3 : Rows4} onClick={() => setPrefs({ ...prefs, density: density === "compact" ? "comfortable" : "compact" })} />}
            </div>
          </div>

          {chips.length > 0 && (
            <div className={styles.chipRow}>
              {chips.map((chip) => <FilterChip key={chip.key} label={chip.label} onRemove={() => { setActiveView(""); update(chip.patch); }}>{chip.label}</FilterChip>)}
              <button type="button" className={kitStyles.linkButton} onClick={resetFilters}>Clear all</button>
            </div>
          )}

          {selectedRows.length > 0 && (
            <div className={styles.bulkBar} role="toolbar" aria-label="Bulk actions">
              <strong>{describeApplicants(selectedRows)} selected</strong>
              <div className={styles.bulkActions}>
                {bulkActionsFor({ isAdmin }).map((action) => (
                  <Button key={action.status} variant={action.danger ? "danger" : undefined} disabled={bulkBusy} onClick={(event) => (action.confirm ? setConfirmBulk({ action, trigger: event.currentTarget }) : void applyBulk(action, event.currentTarget))}>{action.label}</Button>
                ))}
                {isAdmin && <Button variant="primary" icon={Send} disabled={bulkBusy || !selectedRows.some(eligibleForOffer)} title="Send an offer to the chosen applicants who don’t have one yet. Anyone not yet Selected gets an instant offer or direct enrolment, with no separate selection email." onClick={() => setOfferRows(selectedRows.filter(eligibleForOffer))}>Send offer ({selectedRows.filter(eligibleForOffer).length})</Button>}
                {reviewers.length > 0 && (
                  <select className={styles.select} aria-label="Assign selected applications" value="" disabled={bulkBusy} onChange={(event) => { if (event.target.value) void assignSelected(event.target.value === "none" ? null : event.target.value); }}>
                    <option value="">Assign to…</option>
                    {reviewers.map((reviewer) => <option key={reviewer.id} value={reviewer.id}>{reviewer.name}</option>)}
                    <option value="none">Unassign</option>
                  </select>
                )}
                <Menu label="More bulk actions" trigger={<Button icon={MoreHorizontal} disabled={bulkBusy}>More</Button>} items={[
                  { label: "Bookmark", icon: BookmarkPlus, onSelect: () => void bookmarkSelected(true) },
                  { label: "Remove bookmark", icon: BookmarkMinus, onSelect: () => void bookmarkSelected(false) },
                  { label: "Get AI score", icon: Sparkles, onSelect: () => void rerunAiSelected() },
                  { label: "Export selected (CSV)", icon: FileSpreadsheet, onSelect: () => void exportApplications("selected") },
                  isAdmin && { label: `Remind about offers (${selectedRows.filter(eligibleOffer).length} eligible)`, icon: MailCheck, disabled: !selectedRows.some(eligibleOffer), onSelect: () => void remindOffers(selectedRows, true) },
                  isAdmin && "separator",
                  isAdmin && { label: "Delete selected…", icon: Trash2, onSelect: () => void prepareDeletion(false), disabled: loadingDeletion },
                ].filter(Boolean)} />
                <Button variant="ghost" icon={X} disabled={bulkBusy} onClick={() => setSelected(new Set())}>Clear</Button>
              </div>
              {bulkBusy && <span className={styles.working} role="status">Updating…</span>}
            </div>
          )}
          {listQuery.error && lastList.current && <p role="alert" className={styles.inlineError}>This view couldn't load, so you're seeing the previous results. <button type="button" className={kitStyles.linkButton} onClick={() => void listQuery.refresh()}>Try again</button></p>}

          {layout === "board" ? (
            <ApplicationsBoard key={boardVersion} onDelete={setDeletingApplication} programColor={programColor} queryParams={queryParams} isAdmin={isAdmin} commands={commands} notify={notify} bookmarks={bookmarks} canBookmark={canReview} onChanged={() => refreshListsRef.current?.()} />
          ) : badDates ? (
            <EmptyState icon={SearchX} tone="warning" title="Check the dates" action={<Button onClick={() => update({ dateFrom: "", dateTo: "" })}>Clear the dates</Button>}>The “applied until” date must be on or after the “applied from” date.</EmptyState>
          ) : listQuery.error && !lastList.current ? (
            <ErrorState message="The applications couldn't load." onRetry={listQuery.refresh} />
          ) : !loadingFirst && applications.length === 0 ? (
            <EmptyState icon={state.bookmarked ? Star : chips.length ? SearchX : Inbox} title={state.bookmarked ? "No bookmarked applications" : chips.length ? "No applications match" : "No applications yet"}
              action={chips.length ? <Button onClick={resetFilters}>Clear filters</Button> : null}>
              {state.bookmarked ? "Star a candidate to find them here, or widen the other filters." : chips.length ? "Try another search, role or filter." : "New applications appear here the moment they arrive."}
            </EmptyState>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table} data-density={density}>
                <caption className={kitStyles.srOnly}>{title}. {pageSummary({ page: state.page, size: state.size, total: result.total })}.</caption>
                <thead>
                  <tr>
                    {canReview && (
                      <th className={cx(styles.checkCell, styles.stickyCheck)}>
                        <input type="checkbox" aria-label="Select all applicants on this page" checked={allSelected}
                          ref={(element) => { if (element) element.indeterminate = selectedRows.length > 0 && !allSelected; }}
                          disabled={!selectable.length || bulkBusy} onChange={toggleAll} />
                      </th>
                    )}
                    {visibleColumns.map((column) => {
                      const sortKey = COLUMN_SORT_KEYS[column];
                      const label = COLUMN_LABELS[column] || column;
                      return (
                        <th key={column} scope="col" draggable className={column === "Actions" ? cx(styles.actionsCell, styles.stickyEnd) : column === "Applicant" ? cx(styles.stickyStart, !canReview && styles.flush) : undefined}
                          aria-sort={sortKey ? ariaSort(state.sort, state.dir, sortKey) : undefined}
                          onDragStart={(event) => { draggedColumn.current = column; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", column); }}
                          onDragOver={(event) => { if (draggedColumn.current) event.preventDefault(); }}
                          onDrop={(event) => { event.preventDefault(); const source = draggedColumn.current; setColumnOrder((order) => moveColumn(order, source, column)); draggedColumn.current = null; }}
                          onDragEnd={() => { draggedColumn.current = null; }}>
                          {column === "Actions" ? <SrOnly>Actions</SrOnly> : (
                            <span className={styles.columnHead}>
                              <GripVertical size={12} aria-hidden="true" className={styles.grip} />
                              {sortKey ? <SortHeader label={label} field={sortKey} sort={state.sort} dir={state.dir} onSort={changeSort} /> : label}
                            </span>
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {loadingFirst ? Array.from({ length: 8 }, (_, index) => (
                    <tr key={`loading-${index}`} aria-hidden="true">{Array.from({ length: visibleColumns.length + (canReview ? 1 : 0) }, (__, cellIndex) => <td key={cellIndex}><Skeleton height={cellIndex === 1 ? 32 : 14} width={cellIndex === 0 ? 16 : `${72 - (cellIndex % 3) * 14}%`} /></td>)}</tr>
                  )) : applications.map((application) => (
                    <tr key={application.id} data-selected={selected.has(application.id) || undefined} data-fresh={freshIds.has(application.id) || undefined}
                      onClick={(event) => { if (!event.target.closest("a,button,select,input,label,[role='menu'],time")) open(application); }}>
                      {canReview && (
                        <td className={cx(styles.checkCell, styles.stickyCheck)}>
                          <input type="checkbox" aria-label={`Select ${application.name}`} checked={selected.has(application.id)}
                            disabled={bulkBusy || (!isAdmin && !canBulkUpdate(application, { isAdmin }))}
                            title={canBulkUpdate(application, { isAdmin }) ? undefined : "Only an admin can change a final decision"}
                            onChange={() => toggleRow(application.id)} />
                        </td>
                      )}
                      {visibleColumns.map((column) => cell(column, application))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {layout === "table" && lastList.current && result.total > 0 && !badDates && (
            <Pager page={state.page} size={state.size} total={result.total} sizes={PAGE_SIZES} summary={pageSummary({ page: state.page, size: state.size, total: result.total })}
              onPage={(page) => update({ page }, true)} onSize={(size) => update({ size })} />
          )}
        </section>
      </div>

      {/* ---- Dialogs ---- */}
      <Modal open={columnsOpen} onOpenChange={setColumnsOpen} title="Customize columns" description="Choose which columns appear. Drag a table heading or use the arrows here to change the order.">
        <ol className={styles.columnList}>
          {columnOrder.map((column, index) => (
            <li key={column}>
              <label>
                <input type="checkbox" checked={!hiddenColumns.includes(column)} disabled={visibleColumns.length === 1 && visibleColumns[0] === column}
                  onChange={(event) => { const show = event.target.checked; setHiddenColumns((hidden) => (show ? hidden.filter((id) => id !== column) : [...hidden, column])); }} />
                {COLUMN_LABELS[column] || column}
              </label>
              <IconButton label={`Move ${COLUMN_LABELS[column] || column} earlier`} icon={ArrowUp} size="sm" disabled={!columnOrder[index - 1]} onClick={() => setColumnOrder(moveColumn(columnOrder, column, columnOrder[index - 1]))} />
              <IconButton label={`Move ${COLUMN_LABELS[column] || column} later`} icon={ArrowDown} size="sm" disabled={!columnOrder[index + 1]} onClick={() => setColumnOrder(moveColumn(columnOrder, column, columnOrder[index + 1]))} />
            </li>
          ))}
        </ol>
        <Button variant="ghost" onClick={() => { setColumnOrder(DEFAULT_COLUMNS); setHiddenColumns([]); }}>Restore default columns</Button>
      </Modal>
      <SaveViewDialog open={Boolean(savingView)} initialName={savingView?.name || ""} onOpenChange={(next) => { if (!next) setSavingView(null); }} onSave={(name) => void saveView(name)} />
      <ConfirmDialog open={Boolean(deletingView)} onOpenChange={(next) => { if (!next) setDeletingView(null); }} danger confirmLabel="Delete view"
        title={`Delete the saved view “${deletingView?.name || ""}”?`} onConfirm={() => { const pending = deletingView; setDeletingView(null); if (pending) void deleteView(pending); }}>
        Only the saved filters are deleted; no applications change.
      </ConfirmDialog>
      <ConfirmDialog open={confirmScoreAll} onOpenChange={(next) => { if (!scoringAll) setConfirmScoreAll(next); }} confirmLabel={scoringAll ? "Queuing…" : "Queue AI reviews"}
        title="Score all unscored applications?" onConfirm={() => void scoreAllUnscored()}>
        Every application with a résumé and no AI review yet is queued. Résumés are reviewed one at a time, so a large backlog can take a while; you can keep working meanwhile.
      </ConfirmDialog>
      <ConfirmDialog open={Boolean(confirmBulk)} onOpenChange={(next) => { if (!next && !bulkBusy) setConfirmBulk(null); }} danger={confirmBulk?.action.status === "Rejected"}
        confirmLabel={bulkBusy ? "Saving…" : CONFIRM_COPY[confirmBulk?.action.status]?.[2] || "Confirm"}
        title={confirmBulk ? `${CONFIRM_COPY[confirmBulk.action.status]?.[0] || "Update"} ${describeApplicants(selectedRows)}${confirmBulk.action.status === "Under Review" ? " to under review" : ""}?` : ""}
        onConfirm={() => { if (confirmBulk) void applyBulk(confirmBulk.action, confirmBulk.trigger); }}>
        {CONFIRM_COPY[confirmBulk?.action.status]?.[1] || ""}
      </ConfirmDialog>
      <Modal open={Boolean(bulkDeletion)} onOpenChange={(next) => { if (!next && !bulkBusy) setBulkDeletion(null); }}
        title={bulkDeletion?.all ? "Delete all applications?" : "Delete selected applications?"}
        description={`${bulkDeletion?.rows.length || 0} applications and linked accounts, files, messages and internship records will be permanently deleted. ${bulkDeletion?.all ? "Includes all pages, regardless of current filters. Only applications listed below are included." : "Only the listed applications are included."} Active internships are protected and will be skipped. This cannot be undone.`}>
        <form className={styles.modalForm} onSubmit={deleteApplications}>
          <details><summary>Review {bulkDeletion?.rows.length || 0} applications</summary><ul className={styles.scrollList}>{bulkDeletion?.rows.map((row) => <li key={row.id}>{row.name} — {row.email}</li>)}</ul></details>
          {deleteFailures.length > 0 && <div role="alert"><p>These applications were not deleted:</p><ul className={styles.scrollList}>{deleteFailures.map(({ item, error }) => <li key={item.id}>{item.name}: {error}</li>)}</ul></div>}
          <label className={styles.field}><span>Type DELETE {bulkDeletion?.rows.length || 0} to confirm</span><input autoComplete="off" spellCheck={false} value={deletePhrase} disabled={bulkBusy} onChange={(event) => setDeletePhrase(event.target.value)} /></label>
          {bulkBusy && <p role="status">Processed {deleteProgress} of {bulkDeletion?.rows.length || 0}. Keep this page open until deletion finishes.</p>}
          <div className={styles.modalActions}>
            <Button variant="ghost" type="button" disabled={bulkBusy} onClick={() => setBulkDeletion(null)}>Cancel</Button>
            <Button variant="danger" type="submit" disabled={bulkBusy || deletePhrase !== `DELETE ${bulkDeletion?.rows.length}`}>{bulkBusy ? "Deleting…" : "Delete permanently"}</Button>
          </div>
        </form>
      </Modal>
      <Modal open={Boolean(deletingApplication)} onOpenChange={(next) => { if (!next && !deleteBusy) setDeletingApplication(null); }} title="Permanently delete application?"
        description={deletingApplication ? `Delete ${deletingApplication.name}’s application and linked records. This cannot be undone.` : ""}>
        {deletingApplication && <EraseApplicantPanel key={deletingApplication.id} application={deletingApplication} commands={commands} notify={notify} onBusyChange={setDeleteBusy} onDeleted={(id) => {
          setDeletingApplication(null);
          setSelected((current) => { const next = new Set(current); next.delete(id); return next; });
          setBoardVersion((value) => value + 1);
          refreshListsRef.current?.();
        }} />}
        <Button variant="ghost" disabled={deleteBusy} onClick={() => setDeletingApplication(null)}>Cancel</Button>
      </Modal>
      <Modal open={Boolean(editingApplication)} onOpenChange={(next) => !next && setEditingApplication(null)} title="Update application status"
        description={editingApplication ? `Manage ${editingApplication.name}’s progress through the application process.` : ""}>
        <form className={styles.modalForm} onSubmit={saveStatus}>
          <label className={styles.field}>
            <span>Status</span>
            <select value={nextStatus} onChange={(event) => setNextStatus(event.target.value)}>
              {APP_STATUSES.map((value) => (
                <option key={value} disabled={(!isAdmin && !["Applied", "Under Review", "Shortlisted"].includes(value) && value !== editingApplication?.status) || (value === "Joined" && editingApplication?.status !== "Joined") || (editingApplication?.status === "Joined" && value !== "Joined")}>{value}</option>
              ))}
            </select>
          </label>
          <p className={styles.muted}>
            {editingApplication?.status === "Joined"
              ? <>This applicant has joined the program. Manage their active, completed, or dropped status in <Link href="/intern/dashboard/interns">Interns</Link>.</>
              : "Enrollment is completed by approving onboarding from the applicant’s detail page."}
          </p>
          <div className={styles.modalActions}>
            <Button variant="ghost" type="button" onClick={() => setEditingApplication(null)}>Cancel</Button>
            <Button variant="primary" type="submit" icon={Check} disabled={saving}>{saving ? "Saving…" : "Save status"}</Button>
          </div>
        </form>
      </Modal>
      {isAdmin && (
        <SelectByScoreDialog open={selectByScoreOpen} onOpenChange={setSelectByScoreOpen} commands={commands} data={data} programId={state.track} schedule={view}
          trackLabel={state.track !== "all" ? trackTabs.find((tab) => tab.value === state.track)?.label || "" : ""} notify={notify}
          onDone={() => { setSelected(new Set()); setBoardVersion((value) => value + 1); refreshListsRef.current?.(); }} />
      )}
      {isAdmin && (
        <Modal open={Boolean(offerRows)} className={selectByScoreStyles.wide} onOpenChange={(next) => { if (!next) setOfferRows(null); }}
          title={offerRows ? `Send offers to ${describeApplicants(offerRows)}` : "Send offers"}
          description="Choose who, the offer type (formal, instant or direct enrolment) and the terms, preview the letter, then send. You can go back at every step; nothing is sent until the last one.">
          {offerRows && (
            <BulkOfferForm rows={offerRows} commands={commands} data={data} notify={notify} schedule={view} onClose={() => setOfferRows(null)}
              onDone={(sent) => {
                const sentIds = new Set(sent.map((row) => row.id));
                setSelected((current) => new Set([...current].filter((id) => !sentIds.has(id))));
                setBoardVersion((value) => value + 1);
                refreshListsRef.current?.();
                void waitingQuery.refresh();
              }} />
          )}
        </Modal>
      )}
      {canResume && <ResumeViewer application={resumeApplication} open={Boolean(resumeApplication)} onOpenChange={(next) => !next && setResumeApplication(null)} />}
    </KitProvider>
  );
}

/** The grouped filters panel: pipeline, AI review and applicant details. */
function FiltersPopover({ state, update, summary, count, badDates, onReset }) {
  const skills = summary?.counts?.skills || [];
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button icon={Filter} aria-label={`Filters${count ? `, ${count} in use` : ""}`}>Filters{count > 0 && <span className={styles.filterCount}>{count}</span>}</Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={cx(kitStyles.menu, styles.filterPanel)} side="bottom" align="end" sideOffset={6} collisionPadding={12}>
          <section>
            <h3>Pipeline</h3>
            <div className={styles.filterGrid}>
              <label className={styles.field}><span>Status</span>
                <select value={state.status} onChange={(event) => update({ status: event.target.value })}>
                  <option value="all">All statuses</option>
                  {APP_STATUSES.map((value) => <option key={value} value={value}>{value}{summary?.counts?.statuses?.[value] != null ? ` (${summary.counts.statuses[value]})` : ""}</option>)}
                </select>
              </label>
              <label className={styles.field}><span>Assigned</span>
                <select value={state.assignee} onChange={(event) => update({ assignee: event.target.value })}>
                  <option value="all">Anyone</option><option value="me">Assigned to me</option><option value="unassigned">Unassigned</option>
                </select>
              </label>
              <label className={styles.field}><span>Intro video</span>
                <select value={state.video} onChange={(event) => update({ video: event.target.value })}>
                  <option value="all">Any</option>
                  <option value="with">Has intro video{summary?.counts?.withVideo != null ? ` (${summary.counts.withVideo})` : ""}</option>
                  <option value="without">No intro video</option>
                </select>
              </label>
            </div>
            <fieldset className={styles.skills}>
              <legend>Skills</legend>
              <div>
                {skills.length ? skills.map(({ name, count: total }) => (
                  <button key={name} type="button" aria-pressed={state.skill === name} onClick={() => update({ skill: state.skill === name ? "all" : name })}>{name}{total ? <b>{total}</b> : null}</button>
                )) : <span className={styles.muted}>No skills listed</span>}
              </div>
            </fieldset>
          </section>
          <section>
            <h3>AI review</h3>
            <div className={styles.filterGrid}>
              <label className={styles.field}><span>Recommendation</span>
                <select value={state.aiRecommendation} onChange={(event) => update({ aiRecommendation: event.target.value })}>
                  <option value="all">Any</option>
                  {AI_RECOMMENDATIONS.map((value) => <option key={value} value={value}>{value}{summary?.counts?.aiRecommendations ? ` (${summary.counts.aiRecommendations[value] || 0})` : ""}</option>)}
                </select>
              </label>
              <label className={styles.field}><span>Review status</span>
                <select value={state.aiReviewStatus} onChange={(event) => update({ aiReviewStatus: event.target.value })}>
                  <option value="">Any</option>
                  {Object.entries(AI_REVIEW_STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className={styles.field}><span>Résumé</span>
                <select value={state.aiResume} onChange={(event) => update({ aiResume: event.target.value })}>
                  <option value="">Any</option><option value="with">Attached</option><option value="without">Missing</option>
                </select>
              </label>
              <div className={styles.pair}>
                <label className={styles.field}><span>Min score</span><input type="number" min={0} max={10} step={0.1} value={state.aiScoreMin} onChange={(event) => update({ aiScoreMin: event.target.value })} /></label>
                <label className={styles.field}><span>Max score</span><input type="number" min={0} max={10} step={0.1} value={state.aiScoreMax} onChange={(event) => update({ aiScoreMax: event.target.value })} /></label>
              </div>
              <label className={styles.field}><span>Reviewed from (UTC)</span><input type="date" value={state.aiReviewedFrom} onChange={(event) => update({ aiReviewedFrom: event.target.value })} /></label>
              <label className={styles.field}><span>Reviewed through (UTC)</span><input type="date" value={state.aiReviewedTo} onChange={(event) => update({ aiReviewedTo: event.target.value })} /></label>
            </div>
          </section>
          <section>
            <h3>Public assignment</h3>
            <div className={styles.filterGrid}>
              <label className={styles.field}><span>Hand-in &amp; review</span>
                <select value={state.assignment} onChange={(event) => update({ assignment: event.target.value })}>
                  <option value="all">Any</option>
                  {Object.entries(ASSIGNMENT_FILTERS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </div>
          </section>
          <section>
            <h3>Applied</h3>
            <div className={styles.filterGrid}>
              <label className={styles.field}><span>From</span><input type="date" value={state.dateFrom} max={state.dateTo || undefined} onChange={(event) => update({ dateFrom: event.target.value })} /></label>
              <label className={styles.field}><span>Until</span><input type="date" value={state.dateTo} min={state.dateFrom || undefined} onChange={(event) => update({ dateTo: event.target.value })} /></label>
            </div>
            {badDates && <p className={styles.fieldError} role="alert">The end date must be on or after the start date.</p>}
          </section>
          <div className={styles.filterActions}>
            <Button variant="ghost" onClick={onReset} disabled={!count}>Reset filters</Button>
            <Popover.Close asChild><Button variant="primary">Done</Button></Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Names a saved view (an in-page dialog: some embedded browsers silently cancel window.prompt). */
function SaveViewDialog({ open, initialName, onOpenChange, onSave }) {
  const [name, setName] = useState(initialName);
  useEffect(() => { if (open) setName(initialName); }, [open, initialName]);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={kitStyles.overlay} />
        <Dialog.Content className={kitStyles.dialog} style={{ width: "min(440px, calc(100vw - 32px))" }}>
          <form onSubmit={(event) => { event.preventDefault(); if (name.trim()) onSave(name.trim()); }}>
            <div className={kitStyles.dialogHeader}><div><Dialog.Title>Save this view</Dialog.Title><Dialog.Description>Saves the role, filters and sorting under a name only you see. Saving with an existing name updates it.</Dialog.Description></div></div>
            <div className={kitStyles.dialogBody}><label className={styles.field}><span>Name</span><input autoFocus required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Strong React candidates" /></label></div>
            <div className={kitStyles.dialogFooter}>
              <Dialog.Close asChild><Button variant="ghost">Cancel</Button></Dialog.Close>
              <Button type="submit" variant="primary" disabled={!name.trim()}>Save view</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
