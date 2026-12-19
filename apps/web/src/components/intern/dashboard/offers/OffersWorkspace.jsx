"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowDownToLine, ArrowUpDown, Check, Copy, Download, FileSpreadsheet, FileText, Info, Layers, MoreHorizontal, Rows3, Rows4, SearchX, Send, ShieldCheck, UserRound, X,
} from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { ScheduleBadge, ScheduleBanner, useScope } from "../ScheduleSplit";
import { useBatchScope } from "../BatchScope";
import { ALL_BATCHES } from "@/lib/intern/batch-scope.mjs";
import { exportCsv } from "../DashboardUI";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import { downloadOfferLetterPdf } from "@/lib/intern/offer-letter-pdf.js";
import { pageSummary } from "@/lib/intern/applications-model.mjs";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import {
  AGREEMENT_FILTERS, AGREEMENT_HELP, EXPORT_COLUMNS, OFFER_SORTS, OFFER_TYPES, PAGE_SIZES, STATUS_HELP, agreementItems, clearedFilters, deadlineInfo, exportRow, filterChips,
  letterDetails, listParams, lookupParams, money, offerTiles, outsideNotice, parseOfferId, pickListing, readListState, resolveOffer, statusTabs, termsInfo, termsTile,
  typeItems, writeListState,
} from "@/lib/intern/offers-model.mjs";
import {
  Avatar, Button, EmptyState, ErrorState, FilterChip, IconButton, KitProvider, KpiTile, Menu, Pager, Pill, RelativeTime, SearchField, Segmented, Skeleton,
  SrOnly, StatusPill, Tip, cx, formatExact, formatDay, formatNumber, kitStyles, useHotkeys, useNow, useStoredState,
} from "../kit";
import OfferFollowUps from "./OfferFollowUps";
import BatchWelcome from "./BatchWelcome";
import OfferDrawer, { TYPE_TONES } from "./OfferDrawer";
import styles from "./offers-workspace.module.css";

const TILE_HINTS = {
  all: "Every offer generated in this view: formal and instant offers and direct enrolments, including replaced versions.",
  Open: "Sent and waiting for the student to accept or decline before the deadline.",
  Accepted: "Accepted by the student. Onboarding comes next.",
  closed: "Declined by the student, or the deadline passed without an answer.",
  rate: "Accepted offers as a share of every offer that was accepted, declined or expired. Offers still waiting, withdrawn or replaced aren't counted.",
  "confirmation-due": `${AGREEMENT_HELP["confirmation-due"]} The footnote counts revisions waiting with different terms (Terms filter: New terms pending).`,
};
const IST_DAY = { day: "numeric", month: "short", timeZone: "Asia/Kolkata" };
/** Keeps menu labels lined up beside the ticked one. */
const NoIcon = () => <span className={styles.noIcon} aria-hidden="true" />;
const shortDay = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, IST_DAY) : "");
const NO_IDS = new Set();

/**
 * Every offer generated for one schedule view (admins only): headline numbers, the follow-ups that
 * come after sending offers, and a searchable, filterable list kept in the address bar so a view can
 * be shared. A row opens the offer's details, versions and letter in a side panel.
 *
 * One workspace serves one schedule, account and Test mode (OffersPage remounts it when any of them
 * changes). `reset` is set when this one replaced another: it starts on page 1, and the offer that
 * was open before (`reset.drop`) isn't reopened. `onOfferChange` reports the open offer.
 */
export default function OffersWorkspace({ view, chooseView, reset = null, onSettled, onOfferChange, onOpenElsewhere }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const { params: scoped, batch } = useScope(view);
  const { setBatch } = useBatchScope();
  const { account, commands, notify, testMode } = useDashboard();
  const router = useRouter();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  const now = useNow(60_000);
  // Everything shown or acted on belongs to this scope.
  const scope = `${internQueryScope(account, testMode)}|${view}|${batch}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // ---- List state, mirrored in the address bar ----
  // Read through the router: after a navigation, window.location only changes once this render commits.
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => {
    const read = readListState(searchParams.toString());
    return reset ? { ...read, page: 1, offer: read.offer && read.offer !== reset.drop ? read.offer : "" } : read;
  });
  useEffect(() => { onOfferChange?.(state.offer); }, [state.offer, onOfferChange]);
  const update = useCallback((patch, keepPage = false) => setState((current) => ({ ...current, ...patch, page: keepPage ? (patch.page ?? current.page) : 1 })), []);
  useEffect(() => {
    const next = `${window.location.pathname}${writeListState(state, window.location.search)}`;
    // `null`, as Next documents, so the router (useSearchParams, the schedule switch) sees the new address.
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [state]);
  const searchRef = useRef(null);
  const [panel, setPanel] = useState("details");
  // The last offer shown, so focus can go back to its row when the panel closes.
  const shownOffer = useRef(state.offer);
  if (state.offer) shownOffer.current = state.offer;
  const openOffer = (id, nextPanel = "details") => { setNotice(null); setPanel(nextPanel); update({ offer: id }, true); };
  const focusRow = () => {
    const id = shownOffer.current;
    const target = id && document.querySelector(`button[data-offer-id="${CSS.escape(id)}"]`);
    if (target) target.focus(); else searchRef.current?.focus();
  };

  // ---- Preferences kept in this browser, per staff account ----
  const [prefs, setPrefs] = useStoredState(account?.id ? `olentra.intern.offers.v1:${account.id}` : null, { density: "comfortable", followUps: true });
  const density = prefs?.density === "compact" ? "compact" : "comfortable";
  const followUpsOpen = prefs?.followUps !== false;

  // ---- Queries ----
  const search = useInternSearch(state.search);
  const params = listParams(state, view, search, batch);
  const listArgs = { ...params, page: state.page, pageSize: state.size };
  const listKey = JSON.stringify(listArgs);
  const listQuery = useInternQuery("offer.list", listArgs, { enabled: isAdmin });
  const totals = useInternQuery("offer.list", { ...scoped, pageSize: 1 }, { enabled: isAdmin });
  // While a new page, sort or filter loads, the last result from this same scope stays on screen,
  // marked stale: dimmed, with its row, bulk and letter actions off. Another scope's never shows.
  const lastList = useRef(null), lastTotals = useRef(null), loadedAt = useRef(0);
  if (listQuery.data && listQuery.data !== lastList.current?.data) { lastList.current = { scope, data: listQuery.data }; loadedAt.current = Date.now(); }
  if (totals.data) lastTotals.current = { scope, data: totals.data };
  const shown = pickListing(listQuery.data, lastList.current, scope);
  const listing = shown.data;
  // Typing in the search box: the rows still answer the previous search until it settles.
  const stale = shown.stale || (Boolean(listing) && state.search.trim() !== search.trim());
  const totalData = pickListing(totals.data, lastTotals.current, scope).data;
  const rows = listing?.items || [];
  const switching = shown.stale;
  const loadingFirst = !listing && !listQuery.error;
  const refreshAll = () => { void listQuery.refresh(); void totals.refresh(); };
  const settled = useRef(false);
  useEffect(() => { if (listQuery.data && !settled.current) { settled.current = true; onSettled?.(); } }, [listQuery.data, onSettled]);
  useEffect(() => {
    if (!listQuery.data || state.page <= 1) return;
    const last = Math.max(1, Math.ceil(listQuery.data.total / state.size));
    if (state.page > last) update({ page: last }, true);
  }, [listQuery.data, state.page, state.size, update]);

  // ---- Selection: belongs to one exact query (filters, page, size) and is empty while rows are stale ----
  const [selection, setSelection] = useState({ key: "", ids: NO_IDS });
  const selected = !stale && selection.key === listKey ? selection.ids : NO_IDS;
  const setSelected = (ids) => setSelection({ key: listKey, ids });
  // Any change of list drops the selection for good, so going back never brings old ticks back.
  useEffect(() => { setSelection({ key: listKey, ids: NO_IDS }); }, [listKey]);
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const toggleRow = (id) => { if (stale) return; const next = new Set(selected); if (next.has(id)) next.delete(id); else next.add(id); setSelected(next); };

  // ---- The open offer: looked up inside this schedule; a link to one outside it isn't opened ----
  const target = parseOfferId(state.offer);
  const lookup = useInternQuery("offer.list", lookupParams(target?.applicationId || "", view, batch), { enabled: isAdmin && Boolean(target) });
  const resolved = resolveOffer(lookup.data?.items, state.offer);
  const hasTarget = Boolean(target);
  const outside = Boolean(state.offer) && (!target || (Boolean(lookup.data) && !resolved.row));
  // Where it is instead (any batch or schedule, same Test mode), to say so and offer to open it there.
  const narrowed = view !== "all" || batch !== ALL_BATCHES;
  // Switching batch starts a fresh page, which reads what to open from the address.
  const openInBatch = (name, id) => {
    const query = new URLSearchParams(window.location.search);
    query.set("offer", id);
    window.history.replaceState(null, "", `${window.location.pathname}?${query}`);
    setBatch(name);
  };
  const probe = useInternQuery("offer.list", lookupParams(target?.applicationId || "", "all"), { enabled: isAdmin && outside && Boolean(target) && narrowed });
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    if (!outside) return;
    if (hasTarget && narrowed && !probe.data && !probe.error) return;
    const elsewhere = resolveOffer(probe.data?.items, state.offer).row;
    setNotice({ id: state.offer, ...outsideNotice(view, elsewhere, { testMode, batch }) });
    update({ offer: "" }, true);
  }, [outside, hasTarget, narrowed, view, batch, probe.data, probe.error, state.offer, testMode, update]);
  // A row from the list can stand in while the lookup runs, if the list on screen is current.
  const standIn = !stale && !lookup.data ? rows.find((row) => row.id === state.offer) || null : null;
  const drawerRow = resolved.row || standIn;

  // ---- Export and copy ----
  const [exporting, setExporting] = useState(false);
  async function exportOffers(kind) {
    if (exporting) return;
    const stamp = new Date().toISOString().slice(0, 10);
    if (stale) return;
    if (kind === "selected") { exportCsv(`olentra-offers-${stamp}.csv`, EXPORT_COLUMNS, selectedRows.map(exportRow)); notify(`${selectedRows.length} selected ${selectedRows.length === 1 ? "offer" : "offers"} exported.`); return; }
    setExporting(true);
    // A file mixing two schedules, accounts or Test mode states is never written.
    const runScope = scope;
    const changed = () => !alive.current || scopeRef.current !== runScope;
    try {
      const all = [];
      for (let page = 1; page <= 500; page++) {
        const result = await commands.listOffers({ ...params, page, pageSize: 100 });
        if (changed()) { notify("Export stopped: the view changed while it ran. Export again."); return; }
        if (!result?.ok) { notify(typeof result?.error === "string" ? result.error : "Couldn’t export the offers."); return; }
        all.push(...result.data.items);
        if (all.length >= result.data.total || !result.data.items.length) break;
      }
      exportCsv(`olentra-offers-${stamp}.csv`, EXPORT_COLUMNS, all.map(exportRow));
      notify(`${all.length} ${all.length === 1 ? "offer" : "offers"} exported.`);
    } finally { if (alive.current) setExporting(false); }
  }
  async function copyEmails(list) {
    if (stale) return;
    const emails = [...new Set(list.map((row) => row.email).filter(Boolean))];
    try { await navigator.clipboard.writeText(emails.join(", ")); notify(`${emails.length} ${emails.length === 1 ? "email" : "emails"} copied.`); } catch { notify("Couldn’t copy to the clipboard."); }
  }

  useHotkeys({ "/": () => searchRef.current?.focus() });
  const counts = listing?.counts;
  const tabs = statusTabs(counts);
  const types = typeItems(counts);
  const agreements = agreementItems(counts);
  const chips = filterChips(state);
  const totalStatuses = totalData?.counts?.statuses || {};
  // The outcome tiles filter on status; "Needs confirmation" (last) filters on terms.
  const tiles = [...offerTiles(totalStatuses, totalData?.counts?.all || 0), termsTile(totalData?.counts?.agreements)];
  const sortLabel = OFFER_SORTS.find((sort) => sort.id === state.sort)?.label || "Newest first";
  const title = view === "all" ? "Offers" : `${scheduleLabel(view)} offers`;
  const noOffersAtAll = totalData && !totalData.counts?.all;
  const resetFilters = () => update(clearedFilters());

  function rowMenu(row) {
    return [
      { label: "Offer details", icon: FileText, onSelect: () => openOffer(row.id) },
      { label: "View letter", icon: FileText, onSelect: () => openOffer(row.id, "letter") },
      { label: "Download letter (PDF)", icon: ArrowDownToLine, disabled: stale, onSelect: () => { if (!stale) downloadOfferLetterPdf(letterDetails(row)); } },
      "separator",
      { label: "Open applicant", icon: UserRound, onSelect: () => router.push(`/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`) },
      { label: "Copy email", icon: Copy, onSelect: () => void copyEmails([row]) },
    ];
  }

  return (
    <KitProvider>
      <div className={styles.page}>
        <ScheduleBanner view={view} noun="offers" onChoose={chooseView} />
        <header className={styles.header}>
          <div>
            <h1 className={styles.title}>{title}</h1>
            <p className={styles.subtitle}>Every offer generated: formal offers, instant offers and direct enrolments, including revised versions. Select a row to see its details and letter.</p>
          </div>
          <div className={styles.headerActions}>
            <Link className={kitStyles.button} href={`/intern/dashboard/applications?${new URLSearchParams({ ...scoped, status: "Selected" })}`}>
              <Send size={16} aria-hidden="true" />Selected applicants
            </Link>
            <Menu label="Export offers" trigger={<Button icon={Download} disabled={exporting || stale || !listing?.total}>{exporting ? "Exporting…" : "Export"}</Button>} items={[
              { heading: "Download CSV" },
              { label: `Everything matching (${formatNumber(listing?.total || 0)})`, icon: FileSpreadsheet, onSelect: () => void exportOffers("all") },
              { label: `Selected (${selectedRows.length})`, icon: FileSpreadsheet, onSelect: () => void exportOffers("selected"), disabled: !selectedRows.length },
            ]} />
          </div>
        </header>

        <section className={styles.tiles} aria-label="Offers by outcome">
          {tiles.map((tile, index) => totalData ? (
            <KpiTile key={tile.id} label={tile.label} value={tile.value} tone={tile.tone} hint={TILE_HINTS[tile.id]} stagger={index} footnote={tile.footnote}
              format={tile.percent ? (value) => `${value}%` : undefined} empty={tile.empty}
              {...(tile.filter ? { selected: state.status === tile.filter, onSelect: () => update({ status: state.status === tile.filter && tile.filter !== "all" ? "all" : tile.filter }) } : {})}
              {...(tile.agreement ? { selected: state.agreement === tile.agreement, onSelect: () => update({ agreement: state.agreement === tile.agreement ? "all" : tile.agreement }) } : {})} />
          ) : <Skeleton key={tile.id} height={104} radius={18} />)}
        </section>
        {totals.error && !totalData && <ErrorState message="The offer totals couldn't load." onRetry={totals.refresh} />}

        <OfferFollowUps view={view} open={followUpsOpen} onToggle={() => setPrefs({ ...prefs, followUps: !followUpsOpen })} onOffersChanged={refreshAll}>
          <BatchWelcome />
        </OfferFollowUps>

        <section className={cx(kitStyles.widget, styles.listCard)} aria-labelledby="offers-list-title" aria-busy={listQuery.loading || listQuery.refreshing || undefined}>
          <h2 id="offers-list-title" className={kitStyles.srOnly}>Offer list</h2>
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
          {(listQuery.refreshing || switching) && <span className={styles.progress} aria-hidden="true" />}
          <div className={styles.scrollTabs}>
            <Segmented label="Offer status" value={tabs.some((tab) => tab.value === state.status) ? state.status : ""} onChange={(status) => update({ status })} items={tabs} />
          </div>

          <div className={styles.toolbar}>
            <SearchField ref={searchRef} className={styles.search} value={state.search} onChange={(value) => update({ search: value })} placeholder="Search name, email, college, ID…" label="Search offers" shortcut="/" />
            <div className={styles.scrollTabs}>
              <Segmented label="Offer type" value={state.type} onChange={(type) => update({ type })} items={types} />
            </div>
            <div className={styles.toolbarRight}>
              <Menu label="Filter by terms" trigger={<Button icon={ShieldCheck}>{AGREEMENT_FILTERS[state.agreement] || "All terms"}</Button>} items={[
                { heading: "Terms" },
                ...agreements.map((item) => ({
                  label: item.count === undefined ? item.label : `${item.label} (${formatNumber(item.count)})`,
                  icon: item.value === state.agreement ? Check : NoIcon, onSelect: () => update({ agreement: item.value }),
                })),
              ]} />
              <button type="button" className={styles.toggle} aria-pressed={state.current} onClick={() => update({ current: !state.current })} title="Hide older versions that were replaced by a newer offer">
                <Layers size={14} aria-hidden="true" />Current versions only
              </button>
              <Menu label="Sort offers" trigger={<Button icon={ArrowUpDown}>{sortLabel}</Button>} items={[
                { heading: "Sort by" },
                ...OFFER_SORTS.map((sort) => ({ label: sort.label, icon: sort.id === state.sort ? Check : NoIcon, onSelect: () => update({ sort: sort.id }) })),
              ]} />
              <IconButton label={density === "compact" ? "Comfortable rows" : "Compact rows"} icon={density === "compact" ? Rows3 : Rows4} onClick={() => setPrefs({ ...prefs, density: density === "compact" ? "comfortable" : "compact" })} />
            </div>
          </div>

          {chips.length > 0 && (
            <div className={styles.chipRow}>
              {chips.map((chip) => <FilterChip key={chip.key} label={chip.label} onRemove={() => update(chip.patch)}>{chip.label}</FilterChip>)}
              <button type="button" className={kitStyles.linkButton} onClick={resetFilters}>Clear all</button>
            </div>
          )}

          {selectedRows.length > 0 && (
            <div className={styles.bulkBar} role="toolbar" aria-label="Selected offers">
              <strong>{selectedRows.length} {selectedRows.length === 1 ? "offer" : "offers"} selected</strong>
              <div className={styles.bulkActions}>
                <Button icon={Copy} onClick={() => void copyEmails(selectedRows)}>Copy emails</Button>
                <Button icon={FileSpreadsheet} onClick={() => void exportOffers("selected")}>Export selected</Button>
                <Button variant="ghost" icon={X} onClick={() => setSelected(new Set())}>Clear</Button>
              </div>
            </div>
          )}
          {listQuery.error && lastList.current && <p role="alert" className={styles.inlineError}>This view couldn&apos;t load, so you&apos;re seeing the previous results. <button type="button" className={kitStyles.linkButton} onClick={() => void listQuery.refresh()}>Try again</button></p>}

          {listQuery.error && !lastList.current ? (
            <ErrorState message="The offers couldn't load." onRetry={listQuery.refresh} />
          ) : !loadingFirst && rows.length === 0 ? (
            noOffersAtAll && !chips.length ? (
              <EmptyState icon={Send} title="No offers yet" action={<Link className={kitStyles.button} href="/intern/dashboard/applications?status=Selected">Go to selected applicants</Link>}>
                Offers you send from an applicant’s page, Select by AI score or the bulk bar appear here.
              </EmptyState>
            ) : (
              <EmptyState icon={SearchX} title="No offers match" action={chips.length ? <Button onClick={resetFilters}>Clear filters</Button> : null}>
                Try another status, type, terms or search.
              </EmptyState>
            )
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table} data-density={density} data-stale={stale || undefined}>
                <caption className={kitStyles.srOnly}>{title}. {pageSummary({ page: state.page, size: state.size, total: listing?.total || 0 })}. Sorted by {sortLabel.toLowerCase()}.</caption>
                <thead>
                  <tr>
                    <th className={cx(styles.checkCell, styles.stickyCheck)}>
                      <input type="checkbox" aria-label="Select all offers on this page" checked={allSelected} disabled={!rows.length || stale}
                        ref={(element) => { if (element) element.indeterminate = selectedRows.length > 0 && !allSelected; }}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)))} />
                    </th>
                    <th scope="col" className={styles.stickyStart}>Applicant</th>
                    <th scope="col">Offer</th>
                    <th scope="col">Status</th>
                    <th scope="col">Terms</th>
                    <th scope="col">Respond by / decided</th>
                    <th scope="col">Internship</th>
                    <th scope="col">Compensation</th>
                    <th scope="col">Sent</th>
                    <th scope="col" className={cx(styles.actionsCell, styles.stickyEnd)}><SrOnly>Actions</SrOnly></th>
                  </tr>
                </thead>
                <tbody>
                  {loadingFirst ? Array.from({ length: 8 }, (_, index) => (
                    <tr key={`loading-${index}`} aria-hidden="true">{Array.from({ length: 10 }, (__, cell) => <td key={cell}><Skeleton height={cell === 1 ? 32 : 14} width={cell === 0 ? 16 : `${76 - (cell % 3) * 14}%`} /></td>)}</tr>
                  )) : rows.map((row) => {
                    const info = deadlineInfo(row, now, loadedAt.current);
                    const terms = termsInfo(row);
                    const open = ["Open", "Expired"].includes(row.status);
                    return (
                      <tr key={row.id} data-selected={selected.has(row.id) || undefined} data-active={state.offer === row.id || undefined} data-replaced={!row.current || undefined}
                        onClick={(event) => { if (!stale && !event.target.closest("a,button,input,label,[role='menu']")) openOffer(row.id); }}>
                        <td className={cx(styles.checkCell, styles.stickyCheck)}>
                          <input type="checkbox" aria-label={`Select ${row.name}’s offer, version ${row.version}`} checked={selected.has(row.id)} disabled={stale} onChange={() => toggleRow(row.id)} />
                        </td>
                        <td className={styles.stickyStart}>
                          <div className={styles.person}>
                            <Avatar name={row.name} size={density === "compact" ? 28 : 34} />
                            <div className={styles.personText}>
                              <span className={styles.nameLine}>
                                <button type="button" className={styles.name} data-offer-id={row.id} aria-label={`${row.name || "Applicant"}, ${OFFER_TYPES[row.type]?.toLowerCase()} version ${row.version}: open details`} disabled={stale} onClick={() => openOffer(row.id)}>{row.name || "Applicant"}</button>
                                {view === "all" && <ScheduleBadge schedule={row.scheduleId} />}
                              </span>
                              <small>{row.email}</small>
                            </div>
                          </div>
                        </td>
                        <td>
                          <Pill tone={TYPE_TONES[row.type]} dot={false}>{OFFER_TYPES[row.type]?.replace(" offer", "")}</Pill>
                          <small className={styles.secondary}>v{row.version}{row.current ? " · current" : " · replaced"}</small>
                        </td>
                        <td><span title={STATUS_HELP[row.status]}><StatusPill status={row.status} /></span></td>
                        <td className={styles.nowrap} data-label="Terms">
                          {terms.state === "legacy" ? <span className={styles.muted} title="Sent before versioned internship terms">Legacy</span> : <span className={styles.dateText}>{terms.label}</span>}
                          {terms.state === "due" || terms.state === "new-terms" ? <span className={cx(kitStyles.toned, styles.countdown)} data-tone={terms.tone} title={AGREEMENT_HELP[row.agreement]}>{terms.stateLabel}</span>
                            : terms.state === "confirmed" ? <small className={styles.secondary} title={terms.at ? `Confirmed in the portal ${formatExact(terms.at)}` : undefined}>Confirmed{terms.at ? ` ${shortDay(terms.at)}` : ""}</small>
                              : null}
                        </td>
                        <td className={styles.nowrap}>
                          {info.at ? <Tip content={formatExact(info.at)}><span className={styles.dateText}>{shortDay(info.at)}</span></Tip> : <span className={styles.muted}>—</span>}
                          {row.status === "Open" && info.at ? <span className={cx(kitStyles.toned, styles.countdown)} data-tone={info.tone}>{info.label}</span>
                            : open ? <small className={styles.secondary} title={info.stale ? "The new deadline is on the applicant’s page." : undefined}>{info.label}</small> : null}
                        </td>
                        <td className={styles.nowrap} data-label="Internship">
                          {row.startOn ? <span className={styles.dateText}>{formatDay(row.startOn)} → {row.endOn ? formatDay(row.endOn) : "—"}</span> : <span className={styles.muted}>—</span>}
                          {row.durationLabel && <small className={styles.secondary}>{row.durationLabel}{row.schedule ? ` · ${row.schedule}` : ""}</small>}
                        </td>
                        <td className={cx(styles.nowrap, styles.number)}>{row.payType === "commission" ? "Commission" : row.stipend ? money(row.stipend, row.stipendPeriod) : <span className={styles.muted}>Unpaid</span>}</td>
                        <td className={styles.nowrap} data-label="Sent">{row.sentOn ? <RelativeTime value={row.sentOn} /> : <span className={styles.muted}>—</span>}</td>
                        <td className={cx(styles.actionsCell, styles.stickyEnd)}>
                          <div className={styles.rowActions}>
                            <IconButton label={`View ${row.name}’s letter, version ${row.version}`} icon={FileText} size="sm" disabled={stale} onClick={() => openOffer(row.id, "letter")} />
                            <Menu label={`Actions for ${row.name}’s offer, version ${row.version}`} trigger={<IconButton label={`Actions for ${row.name}’s offer, version ${row.version}`} icon={MoreHorizontal} size="sm" tip={false} disabled={stale} />} items={rowMenu(row)} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {listing && listing.total > 0 && (
            <Pager page={state.page} size={state.size} total={listing.total} sizes={PAGE_SIZES} summary={pageSummary({ page: state.page, size: state.size, total: listing.total })}
              onPage={(page) => update({ page }, true)} onSize={(size) => update({ size })} />
          )}
        </section>
      </div>

      <OfferDrawer offerId={outside ? "" : state.offer} row={drawerRow} versions={resolved.versions} confirmed={Boolean(resolved.row)} loading={!lookup.data} error={lookup.error && !lookup.data ? lookup.error : ""} onRetry={lookup.refresh}
        rows={stale ? [] : rows} loadedAt={loadedAt.current} panel={panel} onPanel={setPanel} onSelect={(id) => update({ offer: id }, true)} onClose={() => update({ offer: "" }, true)} returnFocus={focusRow} />
    </KitProvider>
  );
}
