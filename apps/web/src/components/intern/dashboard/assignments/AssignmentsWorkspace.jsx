"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpDown, ArrowUpRight, Check, ClipboardCheck, Copy, Download, ExternalLink, FilePenLine, FileSpreadsheet, Github, Globe, Info, MoreHorizontal, PlayCircle, Rows3, Rows4, SearchX, Send, UserRound, X } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { DeliveryBadge } from "../DeliveryStatus";
import { Modal, exportCsv } from "../DashboardUI";
import { ScheduleBadge, ScheduleBanner, useScope } from "../ScheduleSplit";
import { useBatchScope } from "../BatchScope";
import { ALL_BATCHES } from "@/lib/intern/batch-scope.mjs";
import AssignmentBriefEditor from "../AssignmentBriefEditor";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import { assignmentExport } from "@/lib/intern/assignment-export.mjs";
import { pageSummary } from "@/lib/intern/applications-model.mjs";
import { pickListing } from "@/lib/intern/offers-model.mjs";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import {
  DECISIONS, PAGE_SIZES, SORTS, STATUSES, STATUS_HELP, assignmentTiles, clearedFilters, deadlineState, filterChips, filterItems, handedIn, isWebLink, nextToReview,
  outsideNotice, pageOf, readListState, sortItems, tileSelected, writeListState,
} from "@/lib/intern/assignments-model.mjs";
import {
  Avatar, Button, EmptyState, ErrorState, FilterChip, IconButton, KitProvider, KpiTile, Menu, Meter, Pager, Pill, SearchField, Segmented, Skeleton, SrOnly, StatusPill,
  Tip, cx, formatExact, formatNumber, kitStyles, useHotkeys, useNow, useStoredState,
} from "../kit";
import AssignmentFollowUps from "./AssignmentFollowUps";
import ReviewDrawer, { DECISION_TONES } from "./ReviewDrawer";
import styles from "./assignments-workspace.module.css";

const HAND_IN_ICONS = { video: PlayCircle, website: Globe, github: Github };
const TILE_HINTS = {
  all: "Every Day-1 assignment sent in this view, in any state.",
  waiting: "Sent and not handed in yet, with time left: not opened, or opened.",
  review: "Handed in (on time or late) and waiting for a score and decision.",
  missed: "The deadline passed with nothing handed in. Give more time, or record “Not qualified”.",
  qualified: "Reviewed and marked Qualified.",
};
const NO_IDS = new Set();
const NoIcon = () => <span className={styles.noIcon} aria-hidden="true" />;
const shortWhen = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—");

/**
 * Every Day-1 assignment for one schedule view (admins only): headline numbers, the follow-ups
 * (give the assignment, remind, more time), and a list kept in the address bar. A row opens the
 * review beside the list (?review=). One workspace serves one schedule, account and Test mode;
 * `reset` is set when it replaced another, and the review that was open then isn't reopened.
 */
export default function AssignmentsWorkspace({ view, chooseView, reset = null, onSettled, onReviewChange, onOpenElsewhere }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const { params: scoped, batch } = useScope(view);
  const { setBatch } = useBatchScope();
  const { account, notify, testMode } = useDashboard();
  const router = useRouter();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  const now = useNow(30_000);
  const scope = `${internQueryScope(account, testMode)}|${view}`;

  // ---- List state, mirrored in the address bar (read through the router; see OffersWorkspace) ----
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => {
    const read = readListState(searchParams.toString());
    return reset ? { ...read, page: 1, review: read.review && read.review !== reset.drop ? read.review : "" } : read;
  });
  const update = useCallback((patch, keepPage = false) => setState((current) => ({ ...current, ...patch, page: keepPage ? (patch.page ?? current.page) : 1 })), []);
  useEffect(() => {
    const next = `${window.location.pathname}${writeListState(state, window.location.search)}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [state]);
  useEffect(() => { onReviewChange?.(state.review); }, [state.review, onReviewChange]);
  const searchRef = useRef(null);
  const shownReview = useRef(state.review);
  if (state.review) shownReview.current = state.review;
  const [notice, setNotice] = useState(null);
  const openReview = (id) => { setNotice(null); update({ review: id }, true); };
  const focusRow = () => {
    const target = shownReview.current && document.querySelector(`button[data-assignment-id="${CSS.escape(shownReview.current)}"]`);
    if (target) target.focus(); else searchRef.current?.focus();
  };

  const [prefs, setPrefs] = useStoredState(account?.id ? `olentra.intern.assignments.v1:${account.id}` : null, { density: "comfortable", followUps: true });
  const density = prefs?.density === "compact" ? "compact" : "comfortable";
  const followUpsOpen = prefs?.followUps !== false;
  const [editingBrief, setEditingBrief] = useState(false);

  // ---- Data: every assignment in this schedule, filtered, sorted and paged here ----
  const query = useInternQuery("assessment.list", scoped, { enabled: isAdmin });
  const eligible = useInternQuery("assessment.eligible", scoped, { enabled: isAdmin });
  const last = useRef(null);
  if (query.data && query.data !== last.current?.data) last.current = { scope, data: query.data };
  const shown = pickListing(query.data, last.current, scope);
  const data = shown.data;
  const term = useInternSearch(state.search);
  // While the search settles, the rows answer the previous text: shown, but not acted on.
  const stale = shown.stale || (Boolean(data) && state.search.trim() !== term.trim());
  const filtered = useMemo(() => sortItems(filterItems(data?.items, state, term), state.sort), [data, state, term]);
  const { rows, page } = pageOf(filtered, state.page, state.size);
  useEffect(() => { if (data && page !== state.page) update({ page }, true); }, [data, page, state.page, update]);
  const settled = useRef(false);
  useEffect(() => { if (query.data && !settled.current) { settled.current = true; onSettled?.(); } }, [query.data, onSettled]);
  const refresh = () => Promise.all([query.refresh(), eligible.refresh()]);

  // ---- Selection: one exact list (filters, sort, page) and never while rows are stale ----
  const listKey = JSON.stringify({ status: state.status, decision: state.decision, term, sort: state.sort, page, size: state.size });
  const [selection, setSelection] = useState({ key: "", ids: NO_IDS });
  const selected = !stale && selection.key === listKey ? selection.ids : NO_IDS;
  const setSelected = (ids) => setSelection({ key: listKey, ids });
  // Any change of list drops the selection for good, so going back never brings old ticks back.
  useEffect(() => { setSelection({ key: listKey, ids: NO_IDS }); }, [listKey]);
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const toggleRow = (id) => { if (stale) return; const next = new Set(selected); if (next.has(id)) next.delete(id); else next.add(id); setSelected(next); };

  // ---- The open review: only from this schedule's list; a link to one outside it isn't opened ----
  const reviewItem = state.review && query.data ? query.data.items.find((item) => item.id === state.review) || null : null;
  const outside = Boolean(state.review) && Boolean(query.data) && !reviewItem;
  const narrowed = view !== "all" || batch !== ALL_BATCHES;
  // Switching batch starts a fresh page, which reads what to open from the address.
  const openInBatch = (name, id) => {
    const query = new URLSearchParams(window.location.search);
    query.set("review", id);
    window.history.replaceState(null, "", `${window.location.pathname}?${query}`);
    setBatch(name);
  };
  const probe = useInternQuery("assessment.list", {}, { enabled: isAdmin && outside && narrowed });
  useEffect(() => {
    if (!outside) return;
    if (narrowed && !probe.data && !probe.error) return;
    const elsewhere = probe.data?.items.find((item) => item.id === state.review) || null;
    setNotice({ id: state.review, ...outsideNotice(view, elsewhere, { testMode, batch }) });
    update({ review: "" }, true);
  }, [outside, narrowed, view, batch, probe.data, probe.error, state.review, testMode, update]);

  // ---- Export and copy (rows from the current list only) ----
  function exportRows(list, label) {
    if (stale || !list.length) return;
    const { headers, rows: lines } = assignmentExport(list);
    exportCsv(`olentra-day1-assignments-${new Date().toISOString().slice(0, 10)}.csv`, headers, lines);
    notify(`${list.length} ${label} exported.`);
  }
  async function copyEmails(list) {
    if (stale) return;
    const emails = [...new Set(list.map((row) => row.email).filter(Boolean))];
    try { await navigator.clipboard.writeText(emails.join(", ")); notify(`${emails.length} ${emails.length === 1 ? "email" : "emails"} copied.`); } catch { notify("Couldn’t copy to the clipboard."); }
  }

  useHotkeys({ "/": () => searchRef.current?.focus() });
  const counts = data?.counts || {};
  const tiles = assignmentTiles(data);
  const chips = filterChips(state);
  const statusTabs = [{ value: "all", label: "All", count: data ? data.total : undefined }, ...STATUSES.map((value) => ({ value, label: value, count: data ? counts[value] || 0 : undefined }))];
  const decisionItems = [{ value: "all", label: "Any decision" }, ...DECISIONS.map((value) => ({ value, label: value, count: data ? data.decisions?.[value] || 0 : undefined }))];
  const sortLabel = SORTS.find((sort) => sort.id === state.sort)?.label || SORTS[0].label;
  const group = view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `;
  const title = view === "all" ? "Day-1 assignments" : `${scheduleLabel(view)} Day-1 assignments`;
  const failedSends = (data?.items || []).filter((item) => !item.openedAt && item.delivery?.status === "failed").length;
  const loadingFirst = !data && !query.error;

  function rowMenu(row) {
    return [
      { label: row.review ? "View review" : row.submission ? "Review" : "Open", icon: ClipboardCheck, onSelect: () => openReview(row.id) },
      { label: "Open applicant", icon: UserRound, onSelect: () => router.push(`/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`) },
      { label: "Copy email", icon: Copy, onSelect: () => void copyEmails([row]) },
    ];
  }

  return (
    <KitProvider>
      <div className={styles.page}>
        <ScheduleBanner view={view} noun="interns" onChoose={chooseView} />
        <header className={styles.header}>
          <div>
            <h1 className={styles.title}>{title}</h1>
            <p className={styles.subtitle}>The 24-hour assignment for {group}interns who accepted their offer: hand-ins, scores and decisions. Select a row to review it.</p>
          </div>
          <div className={styles.headerActions}>
            <Button icon={FilePenLine} onClick={() => setEditingBrief(true)}>Edit brief</Button>
            <Menu label="Export assignments" trigger={<Button icon={Download} disabled={stale || !filtered.length}>Export</Button>} items={[
              { heading: "Download CSV" },
              { label: `Everything matching (${formatNumber(filtered.length)})`, icon: FileSpreadsheet, onSelect: () => exportRows(filtered, filtered.length === 1 ? "assignment" : "assignments") },
              { label: `Selected (${selectedRows.length})`, icon: FileSpreadsheet, disabled: !selectedRows.length, onSelect: () => exportRows(selectedRows, "selected") },
            ]} />
            <Menu label="More" trigger={<IconButton label="More" icon={MoreHorizontal} />} items={[
              { label: "Pick who gets it (Offers)", icon: Send, onSelect: () => router.push(`/intern/dashboard/offers${view === "all" ? "" : `?schedule=${view}`}`) },
              { label: "Public assignments", icon: ExternalLink, onSelect: () => router.push("/intern/dashboard/public-assignments") },
            ]} />
          </div>
        </header>

        <section className={styles.tiles} aria-label="Assignments by state">
          {tiles.map((tile, index) => data ? (
            <KpiTile key={tile.id} label={tile.label} value={tile.value} tone={tile.tone} hint={TILE_HINTS[tile.id]} stagger={index} footnote={tile.footnote}
              selected={tileSelected(tile, state)} onSelect={() => update(tileSelected(tile, state) && tile.id !== "all" ? { status: "all", decision: "all" } : tile.filter)} />
          ) : <Skeleton key={tile.id} height={104} radius={18} />)}
        </section>
        {query.error && !data && <ErrorState message={typeof query.error === "string" ? query.error : "The assignments couldn't load."} onRetry={query.refresh} />}

        <AssignmentFollowUps view={view} eligible={eligible} failedSends={failedSends} open={followUpsOpen} onToggle={() => setPrefs({ ...prefs, followUps: !followUpsOpen })} onChanged={refresh} />

        <section className={cx(kitStyles.widget, styles.listCard)} aria-labelledby="assignments-list-title" aria-busy={query.loading || query.refreshing || undefined}>
          <h2 id="assignments-list-title" className={kitStyles.srOnly}>Assignment list</h2>
          {query.refreshing && <span className={styles.progress} aria-hidden="true" />}
          {notice && (
            <div className={styles.notice} role="status">
              <Info size={16} aria-hidden="true" />
              <p>{notice.message}</p>
              <div className={styles.noticeActions}>
                {notice.open && onOpenElsewhere && <Button onClick={() => onOpenElsewhere(notice.open.view, notice.id)}>{notice.open.label}</Button>}
                {notice.batch && <Button onClick={() => openInBatch(notice.batch.name, notice.id)}>{notice.batch.label}</Button>}
                <IconButton label="Dismiss" icon={X} size="sm" onClick={() => setNotice(null)} />
              </div>
            </div>
          )}
          <div className={styles.scrollTabs}>
            <Segmented label="Assignment status" value={statusTabs.some((tab) => tab.value === state.status) ? state.status : ""} onChange={(status) => update({ status })} items={statusTabs} />
          </div>
          <div className={styles.toolbar}>
            <SearchField ref={searchRef} className={styles.search} value={state.search} onChange={(value) => update({ search: value })} placeholder="Search name, email or role…" label="Search assignments" shortcut="/" />
            <div className={styles.scrollTabs}>
              <Segmented label="Decision" value={state.decision} onChange={(decision) => update({ decision })} items={decisionItems} />
            </div>
            <div className={styles.toolbarRight}>
              <Menu label="Sort assignments" trigger={<Button icon={ArrowUpDown}>{sortLabel}</Button>} items={[
                { heading: "Sort by" },
                ...SORTS.map((sort) => ({ label: sort.label, icon: sort.id === state.sort ? Check : NoIcon, onSelect: () => update({ sort: sort.id }) })),
              ]} />
              <IconButton label={density === "compact" ? "Comfortable rows" : "Compact rows"} icon={density === "compact" ? Rows3 : Rows4} onClick={() => setPrefs({ ...prefs, density: density === "compact" ? "comfortable" : "compact" })} />
            </div>
          </div>
          {chips.length > 0 && (
            <div className={styles.chipRow}>
              {chips.map((chip) => <FilterChip key={chip.key} label={chip.label} onRemove={() => update(chip.patch)}>{chip.label}</FilterChip>)}
              <button type="button" className={kitStyles.linkButton} onClick={() => update(clearedFilters())}>Clear all</button>
            </div>
          )}
          {selectedRows.length > 0 && (
            <div className={styles.bulkBar} role="toolbar" aria-label="Selected assignments">
              <strong>{selectedRows.length} selected</strong>
              <div className={styles.bulkActions}>
                <Button icon={Copy} onClick={() => void copyEmails(selectedRows)}>Copy emails</Button>
                <Button icon={FileSpreadsheet} onClick={() => exportRows(selectedRows, "selected")}>Export selected</Button>
                <Button variant="ghost" icon={X} onClick={() => setSelected(new Set())}>Clear</Button>
              </div>
            </div>
          )}

          {query.error && !data ? null : !loadingFirst && !rows.length ? (
            data?.total ? (
              <EmptyState icon={SearchX} title="No assignments match" action={chips.length ? <Button onClick={() => update(clearedFilters())}>Clear filters</Button> : null}>Try another status, decision or search.</EmptyState>
            ) : (
              <EmptyState icon={ClipboardCheck} title="No assignments sent yet">Use “Give the assignment” above to send it to every {group}intern who accepted their offer.</EmptyState>
            )
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table} data-density={density} data-stale={stale || undefined}>
                <caption className={kitStyles.srOnly}>{title}. {pageSummary({ page, size: state.size, total: filtered.length })}. Sorted by {sortLabel.toLowerCase()}.</caption>
                <thead>
                  <tr>
                    <th className={cx(styles.checkCell, styles.stickyCheck)}>
                      <input type="checkbox" aria-label="Select all assignments on this page" checked={allSelected} disabled={!rows.length || stale}
                        ref={(element) => { if (element) element.indeterminate = selectedRows.length > 0 && !allSelected; }}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)))} />
                    </th>
                    <th scope="col" className={styles.stickyStart}>Intern</th>
                    <th scope="col">Status</th>
                    <th scope="col">Deadline</th>
                    <th scope="col">Hand-in</th>
                    <th scope="col">Score</th>
                    <th scope="col" className={cx(styles.actionsCell, styles.stickyEnd)}><SrOnly>Actions</SrOnly></th>
                  </tr>
                </thead>
                <tbody>
                  {loadingFirst ? Array.from({ length: 6 }, (_, index) => (
                    <tr key={`loading-${index}`} aria-hidden="true">{Array.from({ length: 7 }, (__, cell) => <td key={cell}><Skeleton height={cell === 1 ? 32 : 14} width={cell === 0 ? 16 : `${76 - (cell % 3) * 14}%`} /></td>)}</tr>
                  )) : rows.map((row) => {
                    const deadline = deadlineState(row, now);
                    const toReview = Boolean(row.submission) && !row.review;
                    return (
                      <tr key={row.id} data-selected={selected.has(row.id) || undefined} data-active={state.review === row.id || undefined} data-attention={toReview || undefined}
                        onClick={(event) => { if (!stale && !event.target.closest("a,button,input,label,[role='menu']")) openReview(row.id); }}>
                        <td className={cx(styles.checkCell, styles.stickyCheck)}>
                          <input type="checkbox" aria-label={`Select ${row.name}`} checked={selected.has(row.id)} disabled={stale} onChange={() => toggleRow(row.id)} />
                        </td>
                        <td className={styles.stickyStart}>
                          <div className={styles.person}>
                            <Avatar name={row.name} size={density === "compact" ? 28 : 34} />
                            <div className={styles.personText}>
                              <span className={styles.nameLine}>
                                <button type="button" className={styles.name} data-assignment-id={row.id} disabled={stale} aria-label={`${row.name || "Intern"}: ${toReview ? "review" : "open"} assignment`} onClick={() => openReview(row.id)}>{row.name || "Intern"}</button>
                                {view === "all" && <ScheduleBadge schedule={row.scheduleId} />}
                              </span>
                              <small>{row.email}</small>
                              {row.program && <small className={styles.role}>{row.program}</small>}
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className={styles.statusCell}>
                            <span title={STATUS_HELP[row.status]}><StatusPill status={row.status} /></span>
                            {row.review?.decision && <Pill tone={DECISION_TONES[row.review.decision]} dot={false}>{row.review.decision}</Pill>}
                          </span>
                          {!row.openedAt && row.delivery && row.delivery.status !== "sent" && <span className={styles.delivery}><DeliveryBadge delivery={row.delivery} empty="" /></span>}
                        </td>
                        <td className={styles.nowrap} data-label="Due">
                          <Tip content={formatExact(row.dueAt)}><span className={styles.dateText}>{shortWhen(row.dueAt)}</span></Tip>
                          {deadline && <span className={cx(kitStyles.toned, styles.countdown)} data-tone={deadline.tone}>{deadline.label}</span>}
                          {row.extendedAt && <small className={styles.secondary}>Extended</small>}
                        </td>
                        <td data-label="Hand-in">
                          {row.submission ? (
                            <div className={styles.links}>
                              {handedIn(row).filter((entry) => entry.type !== "text" && isWebLink(entry.value)).map((entry) => {
                                const Icon = HAND_IN_ICONS[entry.type] || ExternalLink;
                                return <a key={entry.id} href={entry.value} target="_blank" rel="noopener noreferrer" title={`${entry.long} (opens in a new tab)`} className={styles.linkChip}><Icon size={13} aria-hidden="true" />{entry.short}</a>;
                              })}
                              <small className={styles.secondary}>{shortWhen(row.submission.submittedAt)}{row.submission.late ? " · late" : ""}{row.submission.version > 1 ? ` · v${row.submission.version}` : ""}</small>
                            </div>
                          ) : <span className={styles.muted}>{row.openedAt ? `Opened ${shortWhen(row.openedAt)}` : "Not opened yet"}</span>}
                        </td>
                        <td className={styles.scoreCell}>
                          {row.review ? (
                            <>
                              <strong>{row.review.total}<small>/{row.review.max}</small></strong>
                              <Meter value={row.review.total} max={row.review.max || 1} tone={DECISION_TONES[row.review.decision] || "blue"} label={`${row.name}: ${row.review.total} of ${row.review.max}`} />
                            </>
                          ) : <span className={styles.muted}>—</span>}
                        </td>
                        <td className={cx(styles.actionsCell, styles.stickyEnd)}>
                          <div className={styles.rowActions}>
                            {toReview
                              ? <Button variant="primary" className={styles.reviewButton} disabled={stale} onClick={() => openReview(row.id)}>Review</Button>
                              : <IconButton label={`Open ${row.name}’s assignment`} icon={ArrowUpRight} size="sm" disabled={stale} onClick={() => openReview(row.id)} />}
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
      </div>

      <ReviewDrawer open={Boolean(state.review) && !outside} item={reviewItem} loading={!query.data} rows={stale ? [] : rows} nextId={reviewItem ? nextToReview(filtered, reviewItem.id)?.id || null : null}
        now={now} onSelect={(id) => update({ review: id }, true)} onClose={() => update({ review: "" }, true)} onSaved={refresh} returnFocus={focusRow} />
      <Modal open={editingBrief} onOpenChange={(value) => { if (!value) setEditingBrief(false); }} title="Day-1 assignment" description="What interns see in their portal, what they hand in and how it’s scored. Assignments already sent keep what they were sent with." className={styles.briefModal}>
        {editingBrief && <BriefPicker onDone={() => setEditingBrief(false)} />}
      </Modal>
    </KitProvider>
  );
}

/** Edit the default assignment or one role's own (unchanged editor). */
function BriefPicker({ onDone }) {
  const { data } = useDashboard();
  const roles = (data.programs || []).filter((program) => program.status !== "draft");
  const [roleId, setRoleId] = useState("");
  const role = roles.find((program) => program.id === roleId);
  return (
    <>
      {roles.length > 1 && (
        <label className={styles.briefRole}>Assignment for
          <select value={roleId} onChange={(event) => setRoleId(event.target.value)}>
            <option value="">The default (every role without its own)</option>
            {roles.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
        </label>
      )}
      <AssignmentBriefEditor key={roleId || "default"} programId={roleId} roleName={role?.name} onDone={onDone} />
    </>
  );
}
