"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, Download, Eye, MailSearch, RotateCcw, SearchX, X } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { Modal, exportCsv } from "../DashboardUI";
import { pageSummary } from "@/lib/intern/applications-model.mjs";
import { fetchAllPages } from "@/lib/intern/application-export.mjs";
import {
  PAGE_SIZES, STATUSES, STATUS_LABELS, STATUS_TONES, badRange, clearedFilters, exportTable, filterChips, queryParams, readState, writeState,
} from "@/lib/intern/email-log-model.mjs";
import {
  Button, EmptyState, ErrorState, FilterChip, KitProvider, KpiTile, Menu, Pager, Pill, SearchField, Segmented, Skeleton, SrOnly, Tip, cx, formatExact, formatNumber, kitStyles,
} from "../kit";
import base from "../workspace-page.module.css";
import styles from "./email-log.module.css";

const message = (error, fallback) => (typeof error === "string" ? error : error?.message || fallback);
const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—");
const NoIcon = () => <span className={base.noIcon} aria-hidden="true" />;
const NO_IDS = new Set();

/**
 * Admins' Email log: every email the internship system has sent or failed to send, whatever it
 * was for, newest first. Filter by status, type, text and dates; resend failed emails from the
 * last week; export what's shown. Each applicant's own history stays on their applicant page.
 */
export default function EmailLogPage() {
  const { commands, notify } = useDashboard();
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => readState(searchParams.toString()));
  const update = (patch, keepPage = false) => setState((current) => ({ ...current, ...patch, page: keepPage ? (patch.page ?? current.page) : 1 }));
  useEffect(() => {
    const next = `${window.location.pathname}${writeState(state)}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [state]);

  const term = useInternSearch(state.q, 250);
  const invalidRange = badRange(state);
  const params = useMemo(() => queryParams(state, term), [state, term]);
  const query = useInternQuery("email.log", params, { enabled: !invalidRange });
  const data = query.data;
  const items = data?.items || [];
  const counts = data?.counts || { sent: 0, failed: 0, all: 0 };
  const chips = filterChips(state);
  const searchRef = useRef(null);

  // ---- Selection: failed emails that can be resent, on this page only ----
  const listKey = JSON.stringify(params);
  const [selection, setSelection] = useState({ key: "", ids: NO_IDS });
  const selected = selection.key === listKey ? selection.ids : NO_IDS;
  const setSelected = (ids) => setSelection({ key: listKey, ids });
  const retryable = items.filter((item) => item.retryable);
  const chosen = retryable.filter((item) => selected.has(item.id));
  const allChosen = retryable.length > 0 && chosen.length === retryable.length;
  const toggle = (id) => { const next = new Set(selected); if (next.has(id)) next.delete(id); else next.add(id); setSelected(next); };

  const [busy, setBusy] = useState(false);
  async function retry(list) {
    if (busy || !list.length) return;
    setBusy(true);
    try {
      const result = await commands.retryEmails(list.map((item) => item.id));
      if (!result.ok) { notify(message(result.error, "Couldn’t resend these emails.")); return; }
      const { retried = [], skipped = [] } = result.data;
      notify(`${retried.length} ${retried.length === 1 ? "email" : "emails"} queued to send again.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      setSelected(new Set());
    } finally {
      setBusy(false);
      await query.refresh();
    }
  }

  // ---- View: what this kind of email looks like (its current template, with sample details) ----
  const [viewing, setViewing] = useState(null);
  async function view(item) {
    setViewing({ item, loading: true });
    const result = await commands.viewAutomatedEmail(item.templateId);
    setViewing((current) => current?.item.id === item.id ? { item, loading: false, ...(result.ok ? { email: result.data } : { error: message(result.error, "Couldn’t show this email.") }) } : current);
  }

  const [exporting, setExporting] = useState(false);
  async function exportAll() {
    if (exporting || !data?.total) return;
    setExporting(true);
    try {
      const { items: rows, total, capped } = await fetchAllPages((page) => commands.emailLog({ ...params, page, pageSize: 100 }), { max: 20000 });
      const { headers, rows: lines } = exportTable(rows);
      exportCsv(`olentra-email-log-${new Date().toISOString().slice(0, 10)}.csv`, headers, lines);
      notify(capped ? `Exported the first ${formatNumber(rows.length)} of ${formatNumber(total)} emails. Narrow the filters to export the rest.` : `${formatNumber(rows.length)} ${rows.length === 1 ? "email" : "emails"} exported.`);
    } catch (error) {
      notify(message(error, "Couldn’t export the email log."));
    } finally { setExporting(false); }
  }

  const kindItems = [{ heading: "Type of email" }, { label: "All types", icon: !state.kind ? Check : NoIcon, onSelect: () => update({ kind: "" }) },
    ...(data?.kinds || []).map((kind) => ({ label: kind, icon: state.kind === kind ? Check : NoIcon, onSelect: () => update({ kind }) }))];
  const tiles = [
    { id: "all", label: "Emails", value: counts.all, tone: "blue", hint: "Every email matching the filters, sent or failed." },
    { id: "sent", label: "Sent", value: counts.sent, tone: "green", hint: "Accepted by the mail service for delivery." },
    { id: "failed", label: "Failed", value: counts.failed, tone: "danger", hint: "Couldn’t be delivered after every retry. Ones from the last 7 days can be sent again." },
  ];
  const loadingFirst = !data && !query.error && !invalidRange;

  return (
    <KitProvider>
      <div className={base.page}>
        <header className={base.header}>
          <div>
            <h1 className={base.title}>Email log</h1>
            <p className={base.subtitle}>Every email the internship system sends — status updates, offers, assignments, reminders, custom emails and sign-in links — and whether it went out. Each applicant’s own emails are also on their applicant page.</p>
          </div>
          <div className={base.headerActions}>
            <Button icon={Download} disabled={!data?.total || exporting} onClick={() => void exportAll()}>{exporting ? "Exporting…" : "Export CSV"}</Button>
          </div>
        </header>

        <section className={base.tiles} aria-label="Emails by status">
          {tiles.map((tile, index) => data ? (
            <KpiTile key={tile.id} label={tile.label} value={tile.value} tone={tile.tone} hint={tile.hint} stagger={index}
              selected={state.status === tile.id} onSelect={() => update({ status: state.status === tile.id && tile.id !== "all" ? "all" : tile.id })} />
          ) : <Skeleton key={tile.id} height={104} radius={18} />)}
        </section>

        <section className={cx(kitStyles.widget, base.listCard)} aria-labelledby="email-log-title" aria-busy={query.loading || query.refreshing || undefined}>
          <h2 id="email-log-title" className={kitStyles.srOnly}>Emails</h2>
          {query.refreshing && <span className={base.progress} aria-hidden="true" />}
          <div className={base.toolbar}>
            <SearchField ref={searchRef} className={base.search} value={state.q} onChange={(value) => update({ q: value })} placeholder="Search recipient or subject…" label="Search emails" />
            <div className={base.scrollTabs}>
              <Segmented label="Status" value={state.status} onChange={(status) => update({ status })}
                items={STATUSES.map((value) => ({ value, label: STATUS_LABELS[value], count: data ? counts[value] : undefined }))} />
            </div>
            <div className={base.toolbarRight}>
              <Menu label="Type of email" trigger={<Button icon={MailSearch}>{state.kind || "All types"}</Button>} items={kindItems} />
              <label className={styles.date}><span>From</span><input type="date" value={state.from} max={state.to || undefined} onChange={(event) => update({ from: event.target.value })} /></label>
              <label className={styles.date}><span>To</span><input type="date" value={state.to} min={state.from || undefined} onChange={(event) => update({ to: event.target.value })} /></label>
            </div>
          </div>
          {chips.length > 0 && (
            <div className={base.chipRow}>
              {chips.map((chip) => <FilterChip key={chip.key} label={chip.label} onRemove={() => update(chip.patch)}>{chip.label}</FilterChip>)}
              <button type="button" className={kitStyles.linkButton} onClick={() => update(clearedFilters())}>Clear all</button>
            </div>
          )}
          {invalidRange && <p role="alert" className={styles.alert}>The “From” date must be on or before the “To” date.</p>}
          {chosen.length > 0 && (
            <div className={base.bulkBar} role="toolbar" aria-label="Selected emails">
              <strong>{chosen.length} selected</strong>
              <div className={base.bulkActions}>
                <Button variant="primary" icon={RotateCcw} disabled={busy} onClick={() => void retry(chosen)}>{busy ? "Resending…" : `Send again (${chosen.length})`}</Button>
                <Button variant="ghost" icon={X} onClick={() => setSelected(new Set())}>Clear</Button>
              </div>
            </div>
          )}

          {query.error && !data ? (
            <ErrorState message={message(query.error, "The email log couldn’t load.")} onRetry={query.refresh} />
          ) : !loadingFirst && !items.length ? (
            counts.all || chips.length
              ? <EmptyState icon={SearchX} title="No emails match" action={chips.length ? <Button onClick={() => update(clearedFilters())}>Clear filters</Button> : null}>Try another status, type, date or search.</EmptyState>
              : <EmptyState icon={MailSearch} title="No emails yet">Emails appear here once they’ve been sent or have failed.</EmptyState>
          ) : (
            <div className={base.tableWrap}>
              {retryable.length > 0 && (
                <label className={base.cardSelectAll}>
                  <input type="checkbox" checked={allChosen} onChange={() => setSelected(allChosen ? new Set() : new Set(retryable.map((item) => item.id)))} />
                  {allChosen ? "Deselect" : `Select failed emails to resend (${retryable.length})`}
                </label>
              )}
              <table className={base.table}>
                <caption className={kitStyles.srOnly}>Emails, newest first. {pageSummary({ page: state.page, size: state.size, total: data?.total || 0 }, "emails")}.</caption>
                <thead>
                  <tr>
                    <th className={cx(base.checkCell, base.stickyCheck)}>
                      <input type="checkbox" aria-label="Select every failed email on this page that can be resent" checked={allChosen} disabled={!retryable.length}
                        ref={(element) => { if (element) element.indeterminate = chosen.length > 0 && !allChosen; }}
                        onChange={() => setSelected(allChosen ? new Set() : new Set(retryable.map((item) => item.id)))} />
                    </th>
                    <th scope="col" className={base.stickyStart}>Email</th>
                    <th scope="col">Recipient</th>
                    <th scope="col">Sent at</th>
                    <th scope="col">Status</th>
                    <th scope="col" className={cx(base.actionsCell, base.stickyEnd)}><SrOnly>Actions</SrOnly></th>
                  </tr>
                </thead>
                <tbody>
                  {loadingFirst ? Array.from({ length: 6 }, (_, index) => (
                    <tr key={`loading-${index}`} aria-hidden="true">{Array.from({ length: 6 }, (__, cell) => <td key={cell}><Skeleton height={14} width={cell === 0 ? 16 : `${70 - (cell % 3) * 12}%`} /></td>)}</tr>
                  )) : items.map((item) => (
                    <tr key={item.id} data-selected={selected.has(item.id) || undefined}>
                      <td className={cx(base.checkCell, base.stickyCheck)}>
                        {item.retryable && <input type="checkbox" aria-label={`Select ${item.label} to ${item.to}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} />}
                      </td>
                      <td className={base.stickyStart}>
                        <div className={styles.email}>
                          <span className={styles.kind}>{item.kind}</span>
                          <strong title={item.label}>{item.label}</strong>
                        </div>
                      </td>
                      <td data-label="To">
                        <div className={styles.recipient}>
                          <span>{item.to}</span>
                          {item.applicationId
                            ? <Link href={`/intern/dashboard/applications/${encodeURIComponent(item.applicationId)}`}>{item.applicantName || "Open applicant"}</Link>
                            : <small>Not an applicant</small>}
                        </div>
                      </td>
                      <td data-label="Sent at" className={base.nowrap}><Tip content={formatExact(item.at)}><span>{when(item.at)}</span></Tip></td>
                      <td data-label="Status">
                        <Pill tone={STATUS_TONES[item.status] || "neutral"}>{STATUS_LABELS[item.status] || item.status}</Pill>
                        {item.error && <small className={styles.error}>{item.error}</small>}
                      </td>
                      <td className={cx(base.actionsCell, base.stickyEnd)}>
                        <div className={styles.actions}>
                          {item.templateId && <Button variant="ghost" icon={Eye} onClick={() => void view(item)} aria-label={`View ${item.label}`}>View</Button>}
                          {item.retryable && <Button icon={RotateCcw} disabled={busy} onClick={() => void retry([item])}>Send again</Button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data && data.total > 0 && (
            <Pager page={state.page} size={state.size} total={data.total} sizes={PAGE_SIZES} summary={pageSummary({ page: state.page, size: state.size, total: data.total }, "emails")}
              onPage={(page) => update({ page }, true)} onSize={(size) => update({ size })} />
          )}
        </section>
      </div>
      {viewing && (
        <Modal open onOpenChange={(open) => { if (!open) setViewing(null); }} className={styles.viewModal} title={viewing.item.label}
          description="The email’s current template, shown with sample details. The real email had the recipient’s own name, dates and links, and the wording may have been edited since it was sent.">
          <p className={styles.viewMeta}>Sent to <b>{viewing.item.to}</b> · {when(viewing.item.at)} · {STATUS_LABELS[viewing.item.status] || viewing.item.status}</p>
          {viewing.loading ? <Skeleton height={420} radius={10} />
            : viewing.error ? <p role="alert" className={styles.alert}>{viewing.error}</p>
              : <>
                <p className={styles.viewMeta}>Subject (sample): <b>{viewing.email.subject}</b></p>
                <iframe className={styles.viewFrame} title={`${viewing.item.label}: sample`} sandbox="" referrerPolicy="no-referrer" srcDoc={viewing.email.html} />
              </>}
        </Modal>
      )}
    </KitProvider>
  );
}
