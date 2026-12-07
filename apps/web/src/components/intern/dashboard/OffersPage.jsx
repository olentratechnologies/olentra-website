"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDownToLine, ArrowUpRight, BellRing, CalendarPlus, ClipboardList, ExternalLink, FileText, MailX } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, FilterMenu, Modal, PageHeader, Pagination, Panel, SearchBox, StatCards, StatusBadge, Tabs, exportCsv, formatDate } from "./DashboardUI";
import { ScheduleBadge, ScheduleBanner, ScheduleEntry, useScheduleView } from "./ScheduleSplit";
import { scheduleLabel, scheduleParams } from "@/lib/intern/schedule-split.mjs";
import { buildOfferLetterPdfBytes, downloadOfferLetterPdf } from "@/lib/intern/offer-letter-pdf.js";
import common from "./pages.module.css";
import styles from "./offers.module.css";
import { DELIVERY_HELP, DELIVERY_LABELS, DELIVERY_ORDER, DeliveryBadge } from "./DeliveryStatus";
import OnboardingApprovals from "./OnboardingApprovals";

const STATUSES = ["Open", "Accepted", "Declined", "Expired", "Withdrawn", "Superseded"];
/** The "Declined or expired" card's filter. */
const CLOSED = ["Declined", "Expired"];
const TYPE_LABELS = { formal: "Formal offer", instant: "Instant offer", direct: "Direct enrolment" };
const SORTS = [
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
  { id: "name", label: "Name A–Z" },
  { id: "start", label: "Start date" },
];
const STATUS_HELP = {
  Open: "Waiting for the student to accept or decline.",
  Expired: "The response deadline passed without a decision.",
  Superseded: "Replaced by a newer version of this applicant’s offer.",
};
const money = (amount, period) => (amount ? `₹${Number(amount).toLocaleString("en-IN")}/${period === "month" ? "mo" : period}` : "Unpaid");

/** Offer-letter details for one generated offer, in the shape the PDF builder expects. */
function letterDetails(row) {
  return {
    name: row.name, email: row.email, college: row.college, program: row.program,
    startOn: row.startOn, endOn: row.endOn, stipend: row.stipend, stipendPeriod: row.stipendPeriod,
    applicationId: row.applicationId, durationLabel: row.durationLabel, offerVersion: row.version,
    issueDate: row.issueDate || row.sentOn,
  };
}

/** Offers are viewed as Full-time or Part-time (or All), chosen first. */
export default function OffersPage() {
  const { account } = useDashboard();
  const [view, chooseView] = useScheduleView();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  if (!isAdmin) return <div className={common.page}><PageHeader title="Offers" description="Only admins can view offers." /></div>;
  if (!view) {
    return (
      <div className={common.page}>
        <ScheduleEntry
          title="Offers"
          description="Choose which offers to look at: formal, instant and direct enrolments, all versions."
          noun="offers"
          method="offer.list"
          details={(result) => [
            ["waiting", result.counts?.statuses?.Open || 0],
            ["accepted", result.counts?.statuses?.Accepted || 0],
            ["declined", result.counts?.statuses?.Declined || 0],
            ["expired", result.counts?.statuses?.Expired || 0],
          ]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <OffersWorkspace key={view} view={view} chooseView={chooseView} />;
}

/** Every offer the program has generated: formal, instant and direct enrolments, all versions. Admin only. */
function OffersWorkspace({ view, chooseView }) {
  const { account } = useDashboard();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  const [status, setStatus] = useState("all");
  const listRef = useRef(null);
  const [type, setType] = useState("all");
  const [sort, setSort] = useState("newest");
  const [currentOnly, setCurrentOnly] = useState(false);
  const [search, setSearch] = useState("");
  const debounced = useInternSearch(search);
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [letter, setLetter] = useState(null); // { row, url }

  const params = { ...scheduleParams(view), search: debounced, ...(status === "all" ? {} : { status: status === "closed" ? CLOSED : status }), ...(type === "all" ? {} : { type }), sort, currentOnly };
  const query = useInternQuery("offer.list", { ...params, page, pageSize }, { enabled: isAdmin });
  const totals = useInternQuery("offer.list", { ...scheduleParams(view), pageSize: 1 }, { enabled: isAdmin });
  const listing = query.data;
  const counts = listing?.counts || { statuses: {}, types: {}, all: 0 };
  const overall = totals.data?.counts?.statuses || {};
  useEffect(() => { setPage(1); }, [debounced, status, type, sort, currentOnly]);
  useEffect(() => () => { if (letter?.url) URL.revokeObjectURL(letter.url); }, [letter]);

  if (!isAdmin) {
    return <div className={common.page}><PageHeader title="Offers" description="Only admins can view offers." /></div>;
  }

  function openLetter(row) {
    const url = URL.createObjectURL(new Blob([buildOfferLetterPdfBytes(letterDetails(row))], { type: "application/pdf" }));
    setLetter({ row, url });
  }

  const tabItems = [{ id: "all", label: "All", count: counts.all }, ...STATUSES.map((value) => ({ id: value, label: value, count: counts.statuses?.[value] || 0 }))];
  const rows = listing?.items || [];
  const totalAll = totals.data?.counts?.all;
  // A card filters the list below; clicking the active one again shows every offer.
  const card = (id) => ({ active: status === id, onSelect: () => setStatus(status === id || id === "all" ? "all" : id) });

  return (
    <div className={common.page}>
      <ScheduleBanner view={view} noun="offers" onChoose={chooseView} />
      <PageHeader title={view === "all" ? "Offers" : `${scheduleLabel(view)} offers`} description="Every offer generated: formal offers, instant offers and direct enrolments, including revised versions.">
        <OfferExport params={params} disabled={!listing?.total} />
      </PageHeader>
      <QueryStatus query={totals} label="offer totals" compact />
      <StatCards scrollTo={listRef} items={[
        { id: "total", label: "Offers generated", value: totalAll ?? "—", icon: "users", tone: "blue", ...card("all") },
        { id: "open", label: "Waiting for a decision", value: totals.data ? overall.Open || 0 : "—", icon: "clock", tone: "purple", ...card("Open") },
        { id: "accepted", label: "Accepted", value: totals.data ? overall.Accepted || 0 : "—", icon: "check", tone: "green", ...card("Accepted") },
        { id: "closed", label: "Declined or expired", value: totals.data ? (overall.Declined || 0) + (overall.Expired || 0) : "—", icon: "trophy", tone: "orange", ...card("closed") },
      ]} />
      <Panel ref={listRef} aria-busy={query.loading || query.refreshing}>
        <Tabs items={tabItems} value={status} onChange={setStatus} label="Offer status" />
        <div className={common.toolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, email, college or application ID…" />
          <div className={common.filters}>
            {status === "Accepted" && <OnboardingApprovals view={view} />}
            {status === "Accepted" && <OnboardingReminders view={view} />}
            {status === "Accepted" && <SendAssignment view={view} />}
            {status === "Expired" && <NotifyExpired view={view} />}
            {["all", "Open", "Expired"].includes(status) && <ExtendOffers view={view} onDone={() => { void query.refresh(); void totals.refresh(); }} />}
            <select aria-label="Offer type" className={styles.select} value={type} onChange={(event) => setType(event.target.value)}>
              <option value="all">All types{counts.types ? ` (${Object.values(counts.types).reduce((a, b) => a + b, 0)})` : ""}</option>
              {Object.entries(TYPE_LABELS).map(([id, label]) => <option key={id} value={id}>{label} ({counts.types?.[id] || 0})</option>)}
            </select>
            <select aria-label="Sort offers" className={styles.select} value={sort} onChange={(event) => setSort(event.target.value)}>
              {SORTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
            <FilterMenu>
              <label className={styles.checkRow}><input type="checkbox" checked={currentOnly} onChange={(event) => setCurrentOnly(event.target.checked)} /> Only each applicant’s current offer</label>
              <Button variant="ghost" onClick={() => { setStatus("all"); setType("all"); setSort("newest"); setCurrentOnly(false); setSearch(""); }}>Clear filters</Button>
            </FilterMenu>
          </div>
        </div>
        <QueryStatus query={query} label="offers" />
        {listing && !rows.length ? (
          <EmptyState title="No offers found" description={counts.all || totalAll ? "Try another status, type or search." : "Offers you send from an applicant’s page, Select by AI score or the bulk bar appear here."} />
        ) : (
          <div className={common.tableWrap}>
            <table className={common.table}>
              <thead>
                <tr>
                  <th>Applicant</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Internship</th>
                  <th>Stipend</th>
                  <th>Sent</th>
                  <th>Respond by / decided</th>
                  <th><span className={common.srOnly}>Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} data-current={row.current}>
                    <td>
                      <Link className={common.personCell} href={`/intern/dashboard/applications/${row.applicationId}`}>
                        <Avatar person={{ name: row.name }} size={32} />
                        <span><strong>{row.name || "Applicant"} {view === "all" && <ScheduleBadge schedule={row.scheduleId} />}</strong><small>{row.email}</small></span>
                      </Link>
                    </td>
                    <td>
                      <span className={styles.type} data-type={row.type}>{TYPE_LABELS[row.type]}</span>
                      <small className={styles.version}>v{row.version}{row.current ? " · current" : ""}</small>
                    </td>
                    <td title={STATUS_HELP[row.status] || ""}><StatusBadge status={row.status} /></td>
                    <td>
                      {row.startOn ? <>{formatDate(row.startOn)} → {row.endOn ? formatDate(row.endOn) : "—"}</> : "—"}
                      {row.durationLabel && <small className={styles.version}>{row.durationLabel}{row.schedule ? ` · ${row.schedule}` : ""}</small>}
                    </td>
                    <td>{money(row.stipend, row.stipendPeriod)}</td>
                    <td>{row.sentOn ? formatDate(row.sentOn) : "—"}</td>
                    <td>{["Open", "Expired"].includes(row.status) ? (row.expiresOn ? formatDate(row.expiresOn) : "—") : row.decidedOn ? formatDate(row.decidedOn) : "—"}</td>
                    <td>
                      <div className={styles.actions}>
                        <Button variant="secondary" onClick={() => openLetter(row)}><FileText size={14} /> View letter</Button>
                        <Link className={styles.open} href={`/intern/dashboard/applications/${row.applicationId}`}>Applicant <ArrowUpRight size={13} /></Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {listing && <Pagination page={page} pageSize={pageSize} total={listing.total} onChange={setPage} />}
      </Panel>
      <Modal
        open={Boolean(letter)}
        onOpenChange={(open) => { if (!open) setLetter(null); }}
        title={letter ? `Offer letter: ${letter.row.name}` : "Offer letter"}
        description={letter ? `${TYPE_LABELS[letter.row.type]} · version ${letter.row.version} · ${letter.row.status}. ${letter.row.status === "Accepted" ? "This is the letter the student received." : "The student receives this letter when they accept."}` : ""}
        className={styles.letterModal}
      >
        {letter && (
          <>
            <div className={styles.letterToolbar}>
              <Button variant="ghost" onClick={() => window.open(letter.url, "_blank", "noopener")}><ExternalLink size={15} /> Open in new tab</Button>
              <Button variant="secondary" onClick={() => downloadOfferLetterPdf(letterDetails(letter.row))}><ArrowDownToLine size={15} /> Download PDF</Button>
            </div>
            <iframe className={styles.letterFrame} src={letter.url} title={`Offer letter for ${letter.row.name}`} />
          </>
        )}
      </Modal>
    </div>
  );
}

const EXPORT_COLUMNS = ["Applicant", "Email", "Application ID", "Schedule", "Type", "Version", "Current", "Status", "Start", "End", "Duration", "Stipend", "Sent", "Respond by", "Decided"];
function exportRow(row) {
  return [row.name, row.email, row.applicationId, scheduleLabel(row.scheduleId), TYPE_LABELS[row.type], row.version, row.current ? "Yes" : "No", row.status, row.startOn || "", row.endOn || "", row.durationLabel || "", row.stipend || 0, row.sentOn || "", row.expiresOn || "", row.decidedOn || ""];
}

/** Exports every offer matching the current filters (all pages). */
function OfferExport({ params, disabled }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState(false);
  async function run() {
    if (busy) return;
    setBusy(true);
    try {
      const rows = [];
      for (let page = 1; page <= 500; page++) {
        const result = await commands.listOffers({ ...params, page, pageSize: 100 });
        if (!result?.ok) { notify(typeof result?.error === "string" ? result.error : "Couldn’t export the offers."); return; }
        rows.push(...result.data.items);
        if (rows.length >= result.data.total || !result.data.items.length) break;
      }
      exportCsv("olentra-offers.csv", EXPORT_COLUMNS, rows.map(exportRow));
      notify(`${rows.length} ${rows.length === 1 ? "offer" : "offers"} exported.`);
    } finally {
      setBusy(false);
    }
  }
  return <Button variant="secondary" onClick={() => void run()} disabled={disabled || busy}><ArrowDownToLine size={16} /> {busy ? "Exporting…" : "Export CSV"}</Button>;
}

/**
 * "Remind incomplete onboarding": a checklist of everyone who accepted but hasn't submitted onboarding.
 * Everyone due starts ticked; anyone reminded in the last 24 hours can't be picked again yet.
 */
function OnboardingReminders({ view }) {
  const { commands, notify } = useDashboard();
  const pending = useInternQuery("onboarding.pending", scheduleParams(view));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(() => new Set());
  const items = pending.data?.items || [];
  const remindedToday = (item) => item.remindedRecently === true;
  const deliveryCounts = items.reduce((totals, item) => { if (item.delivery) totals[item.delivery.status] = (totals[item.delivery.status] || 0) + 1; return totals; }, {});
  const inFlight = Boolean(deliveryCounts.queued || deliveryCounts.retrying);
  const { refresh } = pending;
  // While the dialog is open and emails are still going out, check again every few seconds.
  useEffect(() => {
    if (!open || !inFlight) return undefined;
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [open, inFlight, refresh]);
  const due = items.filter((item) => !remindedToday(item));
  const term = search.trim().toLowerCase();
  const shown = term ? items.filter((item) => `${item.name} ${item.email}`.toLowerCase().includes(term)) : items;
  const shownDue = shown.filter((item) => !remindedToday(item));
  const allShownChosen = shownDue.length > 0 && shownDue.every((item) => chosen.has(item.applicationId));

  function openDialog() {
    setChosen(new Set(due.map((item) => item.applicationId)));
    setSearch("");
    setOpen(true);
  }
  function toggle(id) {
    setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleShown() {
    setChosen((current) => {
      const next = new Set(current);
      for (const item of shownDue) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
      return next;
    });
  }
  async function send() {
    setBusy(true);
    try {
      const result = await commands.remindOnboardingAll({ ...scheduleParams(view), applicationIds: [...chosen] });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t send the reminders."); return; }
      const { queued = 0, skipped = 0 } = result.data || {};
      notify(`Onboarding reminder queued for ${queued} ${queued === 1 ? "intern" : "interns"}.${skipped ? ` ${skipped} already reminded in the last 24 hours.` : ""} Delivery status appears in the list within a minute.`);
      setChosen(new Set());
      await pending.refresh();
    } finally { setBusy(false); }
  }
  const count = chosen.size;
  return (
    <>
      <Button variant="secondary" onClick={openDialog} disabled={!pending.data || !items.length} title="Interns who accepted an offer but haven’t submitted onboarding">
        <BellRing size={15} /> Remind incomplete onboarding{pending.data ? ` (${items.length}${deliveryCounts.failed ? ` · ${deliveryCounts.failed} failed` : ""})` : ""}
      </Button>
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Remind interns to finish onboarding" description="Tick who should get the “Onboarding reminder” email. You can edit that email in Settings → Automated emails.">
        <div className={styles.deliverySummary} role="status">
          <span>Latest reminders:</span>
          {DELIVERY_ORDER.filter((status) => deliveryCounts[status]).map((status) => <span key={status} className={styles.delivery} data-status={status}>{deliveryCounts[status]} {DELIVERY_LABELS[status].toLowerCase()}</span>)}
          {!Object.keys(deliveryCounts).length && <span>none sent yet</span>}
          <Button variant="ghost" onClick={() => void pending.refresh()} disabled={pending.refreshing}>{pending.refreshing ? "Refreshing…" : "Refresh"}</Button>
        </div>
        <div className={styles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={styles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownDue.length} onChange={toggleShown} /> Select all{term ? " shown" : ""}
          </label>
        </div>
        <ul className={styles.reminderList}>
          {shown.map((item) => {
            const today = remindedToday(item);
            return (
              <li key={item.applicationId} data-disabled={today}>
                <label>
                  <input type="checkbox" checked={!today && chosen.has(item.applicationId)} disabled={today} onChange={() => toggle(item.applicationId)} />
                  <span><strong>{item.name || item.email}</strong><small>{item.email} · {item.onboardingStatus}{today ? " · reminded in the last 24 hours" : ""}</small></span>
                  <DeliveryBadge delivery={item.delivery} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={styles.reminderEmpty}>No one matches “{search}”.</li>}
        </ul>
        <div className={styles.reminderActions}>
          <span className={styles.reminderNote}>{count} of {due.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !count}><BellRing size={15} /> {busy ? "Sending…" : `Send ${count} ${count === 1 ? "reminder" : "reminders"}`}</Button>
        </div>
      </Modal>
    </>
  );
}

const EXTEND_DAYS = [1, 2, 3, 5, 7, 10, 14, 21, 30];
const EXTENDED_HELP = { ...DELIVERY_HELP, skipped: "Not sent because the candidate answered, or the offer changed, before it went out." };
/** "18 Nov": an offer deadline's day in India time. */
const deadlineLabel = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" }) : "—");

/**
 * "Send extended offer": everyone who hasn't answered (Open or Expired) as a checklist.
 * Each deadline moves by the chosen days from its own date; expired ones count from today.
 */
function ExtendOffers({ view, onDone }) {
  const { commands, notify } = useDashboard();
  const [days, setDays] = useState(3);
  const listing = useInternQuery("offer.extendable", { ...scheduleParams(view), days });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(() => new Set());
  const items = listing.data?.items || [];
  const pickable = (item) => !item.blocked;
  const deliveryCounts = items.reduce((totals, item) => { if (item.delivery) totals[item.delivery.status] = (totals[item.delivery.status] || 0) + 1; return totals; }, {});
  const inFlight = Boolean(deliveryCounts.queued || deliveryCounts.retrying);
  const { refresh } = listing;
  useEffect(() => {
    if (!open || !inFlight) return undefined;
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [open, inFlight, refresh]);
  const term = search.trim().toLowerCase();
  const shown = term ? items.filter((item) => `${item.name} ${item.email}`.toLowerCase().includes(term)) : items;
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const pickableCount = items.filter(pickable).length;
  const chosenNow = items.filter((item) => pickable(item) && chosen.has(item.applicationId));

  function openDialog() {
    // Everyone who can be extended starts ticked, like the onboarding reminder.
    setChosen(new Set(items.filter(pickable).map((item) => item.applicationId)));
    setSearch("");
    setOpen(true);
  }
  function toggle(id) {
    setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleShown() {
    setChosen((current) => {
      const next = new Set(current);
      for (const item of shownPickable) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
      return next;
    });
  }
  async function send() {
    setBusy(true);
    try {
      const result = await commands.extendOffers({ ...scheduleParams(view), days, applicationIds: chosenNow.map((item) => item.applicationId) });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t extend the offers."); return; }
      const { extended = 0, skipped = [] } = result.data || {};
      notify(`Extended ${extended} ${extended === 1 ? "offer" : "offers"} by ${days} ${days === 1 ? "day" : "days"} and emailed ${extended === 1 ? "the candidate" : "each candidate"}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""} Delivery status appears in the list within a minute.`);
      setChosen(new Set());
      await listing.refresh();
      onDone?.();
    } finally { setBusy(false); }
  }
  const count = chosenNow.length;
  return (
    <>
      <Button variant="secondary" onClick={openDialog} disabled={!listing.data || !items.length} title="Give candidates who haven’t answered more time, and email them">
        <CalendarPlus size={15} /> Send extended offer{listing.data ? ` (${items.length}${deliveryCounts.failed ? ` · ${deliveryCounts.failed} failed` : ""})` : ""}
      </Button>
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Send extended offer" description="Each ticked candidate’s deadline moves later by the days you choose, counted from their own deadline (or from today if it has passed), and they get the “Extended offer” email with one button to their offer. You can edit that email in Settings → Automated emails.">
        <div className={styles.reminderToolbar}>
          <label className={styles.extendDays}>
            Extend by
            <select className={styles.select} value={days} onChange={(event) => setDays(Number(event.target.value))} disabled={busy}>
              {EXTEND_DAYS.map((value) => <option key={value} value={value}>{value} {value === 1 ? "day" : "days"}</option>)}
            </select>
          </label>
          {listing.refreshing && <span className={styles.reminderNote}>Updating dates…</span>}
        </div>
        <div className={styles.deliverySummary} role="status">
          <span>Latest extended offers:</span>
          {DELIVERY_ORDER.filter((value) => deliveryCounts[value]).map((value) => <span key={value} className={styles.delivery} data-status={value}>{deliveryCounts[value]} {DELIVERY_LABELS[value].toLowerCase()}</span>)}
          {!Object.keys(deliveryCounts).length && <span>none sent yet</span>}
          <Button variant="ghost" onClick={() => void listing.refresh()} disabled={listing.refreshing}>{listing.refreshing ? "Refreshing…" : "Refresh"}</Button>
        </div>
        <div className={styles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={styles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length} onChange={toggleShown} /> Select all{term ? " shown" : ""}
          </label>
        </div>
        <ul className={styles.reminderList}>
          {shown.map((item) => {
            const blocked = Boolean(item.blocked);
            return (
              <li key={item.applicationId} data-disabled={blocked}>
                <label>
                  <input type="checkbox" checked={!blocked && chosen.has(item.applicationId)} disabled={blocked} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email} <StatusBadge status={item.state} /></strong>
                    <small>{item.email}</small>
                    <small className={styles.deadlineChange}>{blocked ? item.blocked : <>{deadlineLabel(item.expiresOn)} → <b>{deadlineLabel(item.newExpiresOn)}</b>{item.state === "Expired" ? " (from today)" : ""}</>}</small>
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty="Never extended" help={EXTENDED_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={styles.reminderEmpty}>{term ? `No one matches “${search}”.` : "Everyone has answered their offer."}</li>}
        </ul>
        <div className={styles.reminderActions}>
          <span className={styles.reminderNote}>{count} of {pickableCount} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !count || listing.refreshing}><CalendarPlus size={15} /> {busy ? "Sending…" : `Extend ${count} ${count === 1 ? "offer" : "offers"} by ${days} ${days === 1 ? "day" : "days"}`}</Button>
        </div>
      </Modal>
    </>
  );
}

const EXPIRED_HELP = { ...DELIVERY_HELP, skipped: "Not sent because the offer was answered or extended before it went out. You can send it again." };

/**
 * "Notify expired offers": everyone whose offer expired unanswered, however long ago. Sends the
 * "Offer expired" email to the ticked ones; anyone already told is shown but can't be picked.
 */
function NotifyExpired({ view }) {
  const { commands, notify } = useDashboard();
  const listing = useInternQuery("offer.expiredNotices", scheduleParams(view));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(() => new Set());
  const items = listing.data?.items || [];
  const pickable = (item) => !item.notified && !item.blocked;
  const deliveryCounts = items.reduce((totals, item) => { if (item.delivery) totals[item.delivery.status] = (totals[item.delivery.status] || 0) + 1; return totals; }, {});
  const inFlight = Boolean(deliveryCounts.queued || deliveryCounts.retrying);
  const { refresh } = listing;
  useEffect(() => {
    if (!open || !inFlight) return undefined;
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [open, inFlight, refresh]);
  const term = search.trim().toLowerCase();
  const shown = term ? items.filter((item) => `${item.name} ${item.email}`.toLowerCase().includes(term)) : items;
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const pending = items.filter(pickable);
  const picked = pending.filter((item) => chosen.has(item.applicationId));

  function openDialog() {
    // Everyone not told yet starts ticked: one click tells them all.
    setChosen(new Set(pending.map((item) => item.applicationId)));
    setSearch("");
    setOpen(true);
  }
  function toggle(id) {
    setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleShown() {
    setChosen((current) => {
      const next = new Set(current);
      for (const item of shownPickable) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
      return next;
    });
  }
  async function send() {
    setBusy(true);
    try {
      const result = await commands.notifyExpiredOffers({ ...scheduleParams(view), applicationIds: picked.map((item) => item.applicationId) });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t send the emails."); return; }
      const { notified = 0, skipped = [] } = result.data || {};
      notify(`“Offer expired” email queued for ${notified} ${notified === 1 ? "candidate" : "candidates"}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      setChosen(new Set());
      await listing.refresh();
    } finally { setBusy(false); }
  }
  const count = picked.length;
  return (
    <>
      <Button variant="secondary" onClick={openDialog} disabled={!listing.data || !items.length} title="Tell candidates whose offer expired that it has closed">
        <MailX size={15} /> Notify expired offers{listing.data ? ` (${pending.length}${deliveryCounts.failed ? ` · ${deliveryCounts.failed} failed` : ""})` : ""}
      </Button>
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Notify expired offers" description="Everyone whose offer expired without an answer. Ticked candidates get the “Offer expired” email; anyone already told is shown but can’t be picked. You can edit that email in Settings → Automated emails. To give someone more time instead, use Send extended offer.">
        <div className={styles.deliverySummary} role="status">
          <span>“Offer expired” emails:</span>
          {DELIVERY_ORDER.filter((value) => deliveryCounts[value]).map((value) => <span key={value} className={styles.delivery} data-status={value}>{deliveryCounts[value]} {DELIVERY_LABELS[value].toLowerCase()}</span>)}
          {!Object.keys(deliveryCounts).length && <span>none sent yet</span>}
          <Button variant="ghost" onClick={() => void listing.refresh()} disabled={listing.refreshing}>{listing.refreshing ? "Refreshing…" : "Refresh"}</Button>
        </div>
        <div className={styles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={styles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length} onChange={toggleShown} /> Select all{term ? " shown" : ""}
          </label>
        </div>
        <ul className={styles.reminderList}>
          {shown.map((item) => {
            const disabled = !pickable(item);
            return (
              <li key={item.applicationId} data-disabled={disabled}>
                <label>
                  <input type="checkbox" checked={!disabled && chosen.has(item.applicationId)} disabled={disabled} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email}</strong>
                    <small>{item.email} · expired {deadlineLabel(item.expiresOn)}</small>
                    {(item.notified || item.blocked) && <small className={styles.deadlineChange}>{item.blocked || "Already told"}</small>}
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty={item.notified ? "Told" : "Not told yet"} help={EXPIRED_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={styles.reminderEmpty}>{term ? `No one matches “${search}”.` : "No expired offers."}</li>}
        </ul>
        <div className={styles.reminderActions}>
          <span className={styles.reminderNote}>{count} of {pending.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !count}><MailX size={15} /> {busy ? "Sending…" : `Email ${count} ${count === 1 ? "candidate" : "candidates"}`}</Button>
        </div>
      </Modal>
    </>
  );
}

const ASSIGNED_HELP = { ...DELIVERY_HELP, skipped: "Not sent because they handed in, or their offer changed, before it went out." };
const dueLabel = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");

/**
 * "Send Day-1 assignment": everyone with an accepted offer who doesn't have the assignment yet,
 * all ticked. Each gets their own 24-hour deadline and the "Day-1 assignment" email.
 */
function SendAssignment({ view }) {
  const { commands, notify } = useDashboard();
  const listing = useInternQuery("assessment.eligible", scheduleParams(view));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(() => new Set());
  const items = listing.data?.items || [];
  const pickable = (item) => !item.sentAt;
  const deliveryCounts = items.reduce((totals, item) => { if (item.delivery) totals[item.delivery.status] = (totals[item.delivery.status] || 0) + 1; return totals; }, {});
  const inFlight = Boolean(deliveryCounts.queued || deliveryCounts.retrying);
  const { refresh } = listing;
  useEffect(() => {
    if (!open || !inFlight) return undefined;
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [open, inFlight, refresh]);
  const term = search.trim().toLowerCase();
  const shown = term ? items.filter((item) => `${item.name} ${item.email}`.toLowerCase().includes(term)) : items;
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const pending = items.filter(pickable);
  const picked = pending.filter((item) => chosen.has(item.applicationId));

  function openDialog() {
    setChosen(new Set(pending.map((item) => item.applicationId)));
    setSearch("");
    setOpen(true);
  }
  function toggle(id) {
    setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleShown() {
    setChosen((current) => {
      const next = new Set(current);
      for (const item of shownPickable) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
      return next;
    });
  }
  async function send() {
    setBusy(true);
    try {
      const result = await commands.sendAssessments({ ...scheduleParams(view), applicationIds: picked.map((item) => item.applicationId) });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t send the assignment."); return; }
      const { sent = 0, skipped = [], dueAt } = result.data || {};
      notify(`Day-1 assignment sent to ${sent} ${sent === 1 ? "intern" : "interns"}${dueAt ? `, due ${dueLabel(dueAt)}` : ""}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""} Track it on the Assignments page.`);
      setChosen(new Set());
      await listing.refresh();
    } finally { setBusy(false); }
  }
  const count = picked.length;
  return (
    <>
      <Button variant="secondary" onClick={openDialog} disabled={!listing.data || !items.length} title="Send the 24-hour Day-1 assignment to interns who accepted their offer">
        <ClipboardList size={15} /> Send Day-1 assignment{listing.data ? ` (${pending.length})` : ""}
      </Button>
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Send Day-1 assignment" description="Ticked interns get their role’s Day-1 assignment in their portal and by email, with 24 hours from now to hand in what it asks for. Anyone who already has it is shown but can’t be picked. Edit the brief on the Assignments page.">
        <div className={styles.deliverySummary} role="status">
          <span>Assignment emails:</span>
          {DELIVERY_ORDER.filter((value) => deliveryCounts[value]).map((value) => <span key={value} className={styles.delivery} data-status={value}>{deliveryCounts[value]} {DELIVERY_LABELS[value].toLowerCase()}</span>)}
          {!Object.keys(deliveryCounts).length && <span>none sent yet</span>}
          <Button variant="ghost" onClick={() => void listing.refresh()} disabled={listing.refreshing}>{listing.refreshing ? "Refreshing…" : "Refresh"}</Button>
        </div>
        <div className={styles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={styles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length} onChange={toggleShown} /> Select all{term ? " shown" : ""}
          </label>
        </div>
        <ul className={styles.reminderList}>
          {shown.map((item) => {
            const disabled = !pickable(item);
            return (
              <li key={item.applicationId} data-disabled={disabled}>
                <label>
                  <input type="checkbox" checked={!disabled && chosen.has(item.applicationId)} disabled={disabled} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email}</strong>
                    <small>{item.email}{item.program ? ` · ${item.program}` : ""}</small>
                    {item.sentAt && <small className={styles.deadlineChange}>Sent {dueLabel(item.sentAt)} · due {dueLabel(item.dueAt)}</small>}
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty={item.sentAt ? "Sent" : "Not sent yet"} help={ASSIGNED_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={styles.reminderEmpty}>{term ? `No one matches “${search}”.` : "No accepted offers yet."}</li>}
        </ul>
        <div className={styles.reminderActions}>
          <span className={styles.reminderNote}>{count} of {pending.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !count}><ClipboardList size={15} /> {busy ? "Sending…" : `Send to ${count} ${count === 1 ? "intern" : "interns"}`}</Button>
        </div>
      </Modal>
    </>
  );
}
