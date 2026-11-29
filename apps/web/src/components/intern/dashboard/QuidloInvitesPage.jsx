"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDownToLine, Copy, ExternalLink, RefreshCw, Send, UserMinus } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, Modal, PageHeader, Pagination, Panel, RowMenu, SearchBox, StatCards, StatusBadge, Tabs, exportCsv, formatDate } from "./DashboardUI";
import { ScheduleBadge, ScheduleBanner, ScheduleEntry, useScheduleView } from "./ScheduleSplit";
import { scheduleLabel, scheduleParams } from "@/lib/intern/schedule-split.mjs";
import common from "./pages.module.css";
import styles from "./quidlo.module.css";

const STATUS_LABELS = { not_invited: "Not invited", invited: "Invited", joined: "Joined", should_remove: "Should remove", removed: "Removed", error: "Error" };
const STATUS_HELP = {
  not_invited: "Accepted an offer but isn't in Quidlo yet.",
  invited: "Quidlo sent the invitation; waiting for the intern to accept it.",
  joined: "In the Quidlo workspace and able to log hours.",
  should_remove: "No longer interning (dropped, completed or offer withdrawn) but still in Quidlo.",
  removed: "Removed from Quidlo. Hours they already logged stay in Quidlo.",
  error: "The last invitation didn't go through. Try inviting again.",
};
const TABS = ["not_invited", "invited", "joined", "should_remove", "removed", "error"];
const TYPE_LABELS = { formal: "Formal offer", instant: "Instant offer", direct: "Direct enrolment" };
const BATCH = 50;
const NO_ROWS = [];

const canInvite = (row) => row.eligible && ["not_invited", "error", "removed"].includes(row.status);
const canResend = (row) => row.status === "invited" && Boolean(row.quidloUserId);
const canRemove = (row) => Boolean(row.quidloUserId) && ["invited", "joined", "should_remove"].includes(row.status);
const errorText = (result, fallback) => (typeof result?.error === "string" ? result.error : result?.error?.message || fallback);

function syncedText(value) {
  if (!value) return "Not synced with Quidlo yet";
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return "Synced with Quidlo just now";
  if (minutes < 60) return `Synced with Quidlo ${minutes} min ago`;
  return `Synced with Quidlo ${new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`;
}

/** Quidlo Timesheets access for interns who accepted an offer. Admin only; chosen as Full-time or Part-time first. */
export default function QuidloInvitesPage() {
  const { account } = useDashboard();
  const [view, chooseView] = useScheduleView();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  if (!isAdmin) return <div className={common.page}><PageHeader title="Quidlo" description="Only admins can manage Quidlo access." /></div>;
  if (!view) {
    return (
      <div className={common.page}>
        <ScheduleEntry
          title="Quidlo"
          description="Invite interns who accepted an offer to Quidlo Timesheets, where they log their hours."
          noun="interns"
          method="quidlo.list"
          details={(result) => [
            ["not invited", result.counts?.statuses?.not_invited || 0],
            ["invited", result.counts?.statuses?.invited || 0],
            ["joined", result.counts?.statuses?.joined || 0],
            ["to remove", result.counts?.statuses?.should_remove || 0],
          ]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <QuidloWorkspace key={view} view={view} chooseView={chooseView} />;
}

function QuidloWorkspace({ view, chooseView }) {
  const { commands, notify } = useDashboard();
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const debounced = useInternSearch(search);
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [selected, setSelected] = useState(() => new Set());
  const [confirm, setConfirm] = useState(null); // { kind: "invite", rows } | { kind: "inviteAll" } | { kind: "remove", row }
  const [busy, setBusy] = useState("");

  const params = { ...scheduleParams(view), search: debounced, ...(status === "all" ? {} : { status }) };
  const query = useInternQuery("quidlo.list", { ...params, page, pageSize });
  const totals = useInternQuery("quidlo.list", { ...scheduleParams(view), pageSize: 1 });
  const listing = query.data;
  const rows = listing?.items || NO_ROWS;
  const counts = listing?.counts || { statuses: {}, all: 0 };
  const overall = totals.data?.counts?.statuses || {};
  const enabled = totals.data ? totals.data.enabled !== false : true;
  useEffect(() => { setPage(1); }, [debounced, status]);
  useEffect(() => { setSelected(new Set()); }, [debounced, status, page]);

  const invitable = useMemo(() => rows.filter(canInvite), [rows]);
  const allChecked = invitable.length > 0 && invitable.every((row) => selected.has(row.applicationId));

  function toggle(id) {
    setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleAll() {
    setSelected(allChecked ? new Set() : new Set(invitable.map((row) => row.applicationId)));
  }
  async function refreshAll() { await Promise.all([query.refresh(), totals.refresh()]); }

  async function sync() {
    setBusy("sync");
    const result = await commands.syncQuidlo();
    setBusy("");
    if (!result.ok) { notify(errorText(result, "Couldn’t sync with Quidlo.")); return; }
    notify(`Synced with Quidlo: ${result.data?.users ?? 0} people in the workspace.`);
    await refreshAll();
  }

  /** Invites in batches of 50 and reports the total. */
  async function invite(ids) {
    let invited = 0, failed = 0, skipped = 0;
    for (let start = 0; start < ids.length; start += BATCH) {
      const result = await commands.inviteToQuidlo(ids.slice(start, start + BATCH));
      if (!result.ok) {
        notify(invited ? `Invited ${invited}, then stopped: ${errorText(result, "Quidlo refused the request.")}` : errorText(result, "Couldn’t invite to Quidlo."));
        return;
      }
      invited += result.data?.invited || 0;
      failed += result.data?.failed?.length || 0;
      skipped += result.data?.skipped || 0;
    }
    notify([`Quidlo invited ${invited} ${invited === 1 ? "intern" : "interns"}.`, failed ? `${failed} couldn’t be invited.` : "", skipped ? `${skipped} already had access or an invitation.` : ""].filter(Boolean).join(" "));
  }

  /** Every not-invited intern in this view, across all pages. */
  async function allNotInvited() {
    const ids = [];
    for (let next = 1; next <= 100; next++) {
      const result = await commands.listQuidlo({ ...scheduleParams(view), status: "not_invited", page: next, pageSize: 100 });
      if (!result.ok) throw new Error(errorText(result, "Couldn’t load the interns to invite."));
      ids.push(...result.data.items.filter(canInvite).map((row) => row.applicationId));
      if (next * 100 >= result.data.total || !result.data.items.length) break;
    }
    return ids;
  }

  async function runConfirmed() {
    if (!confirm || busy) return;
    setBusy("confirm");
    try {
      if (confirm.kind === "invite") await invite(confirm.rows.map((row) => row.applicationId));
      else if (confirm.kind === "inviteAll") await invite(await allNotInvited());
      else if (confirm.kind === "remove") {
        const result = await commands.removeFromQuidlo(confirm.row.applicationId);
        notify(result.ok ? `${confirm.row.name || confirm.row.email} was removed from Quidlo.` : errorText(result, "Couldn’t remove them from Quidlo."));
      }
    } catch (error) {
      notify(error?.message || "Something went wrong.");
    } finally {
      setBusy("");
      setConfirm(null);
      setSelected(new Set());
      await refreshAll();
    }
  }

  async function resend(row) {
    setBusy(row.applicationId);
    const result = await commands.resendQuidloInvite(row.applicationId);
    setBusy("");
    notify(result.ok ? `Quidlo sent the invitation to ${row.email} again.` : errorText(result, "Couldn’t resend the invitation."));
    if (result.ok) await refreshAll();
  }

  const tabItems = [{ id: "all", label: "All", count: counts.all }, ...TABS.map((id) => ({ id, label: STATUS_LABELS[id], count: counts.statuses?.[id] || 0 }))];
  const selectedRows = rows.filter((row) => selected.has(row.applicationId));
  const notInvitedTotal = overall.not_invited || 0;
  const noun = view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `;

  return (
    <div className={common.page}>
      <ScheduleBanner view={view} noun="interns" onChoose={chooseView} />
      <PageHeader title={view === "all" ? "Quidlo" : `${scheduleLabel(view)} Quidlo access`} description="Invite interns who accepted an offer to Quidlo Timesheets, and take access away when they leave.">
        <SlackExport view={view} />
        <Button variant="secondary" onClick={() => void sync()} disabled={!enabled || busy === "sync"}><RefreshCw size={15} /> {busy === "sync" ? "Syncing…" : "Sync now"}</Button>
        <a className={styles.external} href={totals.data?.quidloUrl || "https://timesheets.quidlo.com/users"} target="_blank" rel="noreferrer">Open Quidlo <ExternalLink size={13} /></a>
      </PageHeader>
      {!enabled && (
        <div className={styles.notice} role="status">
          <strong>Quidlo isn’t connected.</strong> Set <code>QUIDLO_EMAIL</code> and <code>QUIDLO_PASSWORD</code> on the server to a dedicated Quidlo account with the Administrator role. Until then you can see who should be invited, but not invite them.
        </div>
      )}
      {enabled && totals.data && (
        <p className={styles.syncLine} data-error={Boolean(totals.data.syncError)}>
          {syncedText(totals.data.syncedAt)}{totals.data.syncError ? ` · Last sync failed: ${totals.data.syncError}` : ""}
        </p>
      )}
      <QueryStatus query={totals} label="Quidlo totals" compact />
      <StatCards items={[
        { id: "not-invited", label: "Not invited yet", value: totals.data ? overall.not_invited || 0 : "—", icon: "users", tone: "blue" },
        { id: "invited", label: "Invitation pending", value: totals.data ? overall.invited || 0 : "—", icon: "clock", tone: "purple" },
        { id: "joined", label: "In Quidlo", value: totals.data ? overall.joined || 0 : "—", icon: "check", tone: "green" },
        { id: "remove", label: "Should be removed", value: totals.data ? overall.should_remove || 0 : "—", icon: "trophy", tone: "orange" },
      ]} />
      <Panel aria-busy={query.loading || query.refreshing}>
        <Tabs items={tabItems} value={status} onChange={setStatus} label="Quidlo status" />
        <div className={common.toolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, email, program or application ID…" />
          <div className={styles.bulk}>
            {selectedRows.length > 0 && (
              <Button onClick={() => setConfirm({ kind: "invite", rows: selectedRows })} disabled={!enabled || Boolean(busy)}><Send size={15} /> Invite {selectedRows.length} selected</Button>
            )}
            <Button variant={selectedRows.length ? "secondary" : "primary"} onClick={() => setConfirm({ kind: "inviteAll" })} disabled={!enabled || !notInvitedTotal || Boolean(busy)}>
              <Send size={15} /> Invite all not invited{notInvitedTotal ? ` (${notInvitedTotal})` : ""}
            </Button>
          </div>
        </div>
        <QueryStatus query={query} label="interns" />
        {listing && !rows.length ? (
          <EmptyState title="Nobody here" description={counts.all ? "Try another status or search." : `Interns appear here once they accept an offer. No ${noun}intern has accepted one yet.`} />
        ) : (
          <div className={common.tableWrap}>
            <table className={common.table}>
              <thead>
                <tr>
                  <th className={styles.checkCell}>
                    <input type="checkbox" aria-label="Select everyone who can be invited on this page" checked={allChecked} disabled={!invitable.length || !enabled} onChange={toggleAll} />
                  </th>
                  <th>Intern</th>
                  <th>Offer</th>
                  <th>Quidlo</th>
                  <th>Invited</th>
                  <th><span className={common.srOnly}>Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.applicationId}>
                    <td className={styles.checkCell}>
                      {canInvite(row) && <input type="checkbox" aria-label={`Select ${row.name || row.email}`} checked={selected.has(row.applicationId)} disabled={!enabled} onChange={() => toggle(row.applicationId)} />}
                    </td>
                    <td>
                      <Link className={common.personCell} href={`/intern/dashboard/applications/${row.applicationId}`}>
                        <Avatar person={{ name: row.name }} size={32} />
                        <span><strong>{row.name || "Intern"} {view === "all" && <ScheduleBadge schedule={row.scheduleId} />}</strong><small>{row.email}</small></span>
                      </Link>
                    </td>
                    <td>
                      <span className={styles.type} data-type={row.offerType}>{TYPE_LABELS[row.offerType]}</span>
                      <small className={styles.meta}>{row.startOn ? `Starts ${formatDate(row.startOn)}` : "No start date"}{row.internStatus && row.internStatus !== "Active" ? ` · ${row.internStatus}` : ""}{row.offerStatus === "Withdrawn" ? " · offer withdrawn" : ""}</small>
                    </td>
                    <td title={STATUS_HELP[row.status]}>
                      <StatusBadge status={STATUS_LABELS[row.status]} />
                      {row.manual && <small className={styles.meta}>Added in Quidlo directly</small>}
                      {row.lastError && <small className={styles.error}>{row.lastError}</small>}
                    </td>
                    <td>
                      {row.invitedAt ? <>{formatDate(row.invitedAt)}<small className={styles.meta}>{row.invitedByName ? `by ${row.invitedByName}` : ""}{row.lastResentAt ? ` · resent ${formatDate(row.lastResentAt)}` : ""}</small></> : "—"}
                    </td>
                    <td>
                      <RowMenu items={[
                        ...(canInvite(row) ? [{ label: "Invite to Quidlo", onClick: () => setConfirm({ kind: "invite", rows: [row] }), disabled: !enabled || Boolean(busy) }] : []),
                        ...(canResend(row) ? [{ label: busy === row.applicationId ? "Resending…" : "Resend invitation", onClick: () => void resend(row), disabled: !enabled || Boolean(busy) }] : []),
                        ...(canRemove(row) ? [{ label: "Remove from Quidlo", onClick: () => setConfirm({ kind: "remove", row }), disabled: !enabled || Boolean(busy), danger: true }] : []),
                        { label: "Open applicant", href: `/intern/dashboard/applications/${row.applicationId}` },
                      ]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {listing && <Pagination page={page} pageSize={pageSize} total={listing.total} onChange={setPage} />}
      </Panel>
      <ConfirmDialog confirm={confirm} busy={busy === "confirm"} notInvitedTotal={notInvitedTotal} noun={noun} onCancel={() => { if (busy !== "confirm") setConfirm(null); }} onConfirm={() => void runConfirmed()} />
    </div>
  );
}

function ConfirmDialog({ confirm, busy, notInvitedTotal, noun, onCancel, onConfirm }) {
  let title = "", description = "", action = "", danger = false, names = [];
  if (confirm?.kind === "invite") {
    const count = confirm.rows.length;
    title = count === 1 ? `Invite ${confirm.rows[0].name || confirm.rows[0].email} to Quidlo?` : `Invite ${count} interns to Quidlo?`;
    description = "Quidlo emails each person an invitation to the Olentra Technologies workspace.";
    action = count === 1 ? "Send invitation" : `Invite ${count}`;
    names = confirm.rows.map((row) => `${row.name || "Intern"} · ${row.email}`);
  } else if (confirm?.kind === "inviteAll") {
    title = `Invite all ${notInvitedTotal} not-invited ${noun}interns?`;
    description = "Quidlo emails each person an invitation to the Olentra Technologies workspace.";
    action = `Invite ${notInvitedTotal}`;
  } else if (confirm?.kind === "remove") {
    title = `Remove ${confirm.row.name || confirm.row.email} from Quidlo?`;
    description = "They lose access to the Quidlo workspace right away. Hours they already logged stay in Quidlo. You can invite them again later.";
    action = "Remove from Quidlo";
    danger = true;
  }
  return (
    <Modal open={Boolean(confirm)} onOpenChange={(open) => { if (!open) onCancel(); }} title={title} description={description}>
      {names.length > 0 && (
        <ul className={styles.names}>
          {names.slice(0, 8).map((name) => <li key={name}>{name}</li>)}
          {names.length > 8 && <li>and {names.length - 8} more</li>}
        </ul>
      )}
      {!danger && <p className={styles.seatNote}>Each person who joins may take a seat on the Quidlo subscription.</p>}
      <div className={styles.dialogActions}>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} disabled={busy}>
          {danger ? <UserMinus size={15} /> : <Send size={15} />} {busy ? "Working…" : action}
        </Button>
      </div>
    </Modal>
  );
}

/**
 * Slack's free plan invites people by pasting email addresses, so the main action copies them.
 * Only interns who accepted an offer and are still interning, one line per person.
 */
function SlackExport({ view }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState("");
  const [fallback, setFallback] = useState(""); // emails to copy by hand when the clipboard is blocked

  async function activeInterns() {
    const rows = [];
    for (let page = 1; page <= 100; page++) {
      const result = await commands.listQuidlo({ ...scheduleParams(view), page, pageSize: 100 });
      if (!result?.ok) throw new Error(errorText(result, "Couldn’t load the interns."));
      rows.push(...result.data.items.filter((row) => row.eligible));
      if (page * 100 >= result.data.total || !result.data.items.length) break;
    }
    const seen = new Set();
    return rows.filter((row) => row.email && !seen.has(row.email) && seen.add(row.email)).sort((a, b) => a.name.localeCompare(b.name));
  }

  async function run(kind) {
    if (busy) return;
    setBusy(kind);
    try {
      const rows = await activeInterns();
      if (!rows.length) { notify("No interns with an accepted offer to export."); return; }
      const label = `${rows.length} ${rows.length === 1 ? "intern" : "interns"}`;
      if (kind === "csv") {
        exportCsv(`olentra-interns-for-slack${view === "all" ? "" : `-${view.replace("_", "-")}`}.csv`, ["Name", "Email", "Schedule", "Start date"], rows.map((row) => [row.name, row.email, scheduleLabel(row.scheduleId), row.startOn || ""]));
        notify(`Downloaded ${label}.`);
        return;
      }
      const text = rows.map((row) => row.email).join(", ");
      try {
        await navigator.clipboard.writeText(text);
        notify(`Copied ${rows.length} ${rows.length === 1 ? "email" : "emails"}. In Slack, open Invite people and paste them.`);
      } catch {
        setFallback(text);
      }
    } catch (error) {
      notify(error?.message || "Couldn’t export the interns.");
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <Button variant="secondary" onClick={() => void run("copy")} disabled={Boolean(busy)} title="Emails of interns who accepted an offer and are still interning, ready to paste into Slack’s Invite people box">
        <Copy size={15} /> {busy === "copy" ? "Copying…" : "Copy emails for Slack"}
      </Button>
      <Button variant="ghost" onClick={() => void run("csv")} disabled={Boolean(busy)} title="Name, email, schedule and start date; opens in Excel">
        <ArrowDownToLine size={15} /> {busy === "csv" ? "Exporting…" : "Download list"}
      </Button>
      <Modal open={Boolean(fallback)} onOpenChange={(open) => { if (!open) setFallback(""); }} title="Copy these emails for Slack" description="Your browser blocked automatic copying. Select all, copy, then paste into Slack’s Invite people box.">
        <textarea className={styles.emailList} readOnly value={fallback} rows={8} onFocus={(event) => event.target.select()} aria-label="Intern emails" />
      </Modal>
    </>
  );
}
