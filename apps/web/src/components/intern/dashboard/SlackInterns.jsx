"use client";

import { useState } from "react";
import Link from "next/link";
import { CircleAlert, ExternalLink, Unlink } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, Modal, Pagination, Panel, RowMenu, SearchBox, StatCards, Tabs, formatDate } from "./DashboardUI";
import { ScheduleBadge } from "./ScheduleSplit";
import SlackLinkDialog from "./SlackLinkDialog";
import SlackAccessDialog from "./SlackAccessDialog";
import { SCHEDULE_VIEWS, scheduleLabel, scheduleParams } from "@/lib/intern/schedule-split.mjs";
import { SLACK_STATUSES, SLACK_STATUS_HELP, SLACK_STATUS_LABELS, SLACK_STATUS_TABS, slackAccessSummary, slackAdminUrl, slackErrorText, slackMemberDetail, slackMemberName, slackProfileUrl } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

const PAGE_SIZE = 25;
const NO_ROWS = [];
const VIEWS = [["all", "All"], ...SCHEDULE_VIEWS.map((id) => [id, scheduleLabel(id)])];
const CARDS = {
  should_deactivate: { label: "Ended · still in Slack", tone: "orange" },
  not_in_slack: { label: "Not in Slack yet", tone: "blue" },
  in_slack: { label: "In Slack", tone: "green", icon: "check" },
  deactivated: { label: "Deactivated in Slack", tone: "purple" },
};
const applicantHref = (row) => `/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`;

/**
 * Every intern who should be in Slack (accepted an offer, still interning), plus interns whose
 * internship ended but who still have a Slack account. Accounts that didn't match by email are
 * linked here by hand, and each intern's channels and groups are shown and changed here.
 */
export default function SlackInterns({ view, onView, enabled }) {
  const { commands, notify } = useDashboard();
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const term = useInternSearch(search).trim();
  const [page, setPage] = useState(1);
  const [linking, setLinking] = useState(null); // the intern to link a Slack account to
  const [unlinking, setUnlinking] = useState(null); // the intern whose Slack account to unlink
  const [accessFor, setAccessFor] = useState(null); // the intern whose channels and groups are open

  const query = useInternQuery("slack.list", { ...scheduleParams(view), ...(term ? { search: term } : {}), ...(status === "all" ? {} : { status }), page, pageSize: PAGE_SIZE });
  const totals = useInternQuery("slack.list", { ...scheduleParams(view), pageSize: 1 });
  const listing = query.data;
  const rows = listing?.items || NO_ROWS;
  const counts = listing?.counts;
  const overall = totals.data?.counts?.statuses || {};
  const workspaceUrl = listing?.workspaceUrl || totals.data?.workspaceUrl || null;
  const adminUrl = slackAdminUrl(workspaceUrl);
  const toDeactivate = overall.should_deactivate || 0;
  const noun = view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `;

  const changeStatus = (next) => { setStatus(next); setPage(1); };
  const changeSearch = (next) => { setSearch(next); setPage(1); };
  const changeView = (next) => { onView(next); setPage(1); };

  /** Resolves to an error message, or "" once linked. */
  async function link(row, member) {
    const result = await commands.linkSlackAccount(row.applicationId, member.id);
    if (!result.ok) return slackErrorText(result, "Couldn’t link the Slack account.");
    setLinking(null);
    notify(`Linked ${row.name || row.email} to the Slack account ${member.label}.`);
    return "";
  }

  const tabItems = [
    { id: "all", label: "All", count: counts?.all },
    ...SLACK_STATUSES.map((id) => ({ id, label: SLACK_STATUS_TABS[id], count: counts ? counts.statuses?.[id] || 0 : undefined })),
  ];

  return (
    <>
      <StatCards items={SLACK_STATUSES.map((id) => ({ id, label: CARDS[id].label, value: totals.data ? overall[id] || 0 : "—", icon: CARDS[id].icon || "users", tone: CARDS[id].tone }))} />
      <QueryStatus query={totals} label="Slack totals" compact />
      {toDeactivate > 0 && (
        <div className={styles.callout} role="status">
          <CircleAlert size={17} aria-hidden="true" />
          <span>
            <strong>{toDeactivate === 1 ? "1 intern has" : `${toDeactivate} interns have`} finished their internship but {toDeactivate === 1 ? "is" : "are"} still in Slack.</strong>{" "}
            Deactivate {toDeactivate === 1 ? "their account" : "their accounts"} in Slack admin: on the Pro plan Slack doesn’t let the portal do it.
          </span>
          {status !== "should_deactivate" && <button type="button" className={styles.textButton} onClick={() => changeStatus("should_deactivate")}>Show {toDeactivate === 1 ? "them" : `all ${toDeactivate}`}</button>}
          {adminUrl && <a className={quidlo.external} href={adminUrl} target="_blank" rel="noreferrer">Open Slack admin <ExternalLink size={13} /></a>}
        </div>
      )}
      <Panel aria-busy={query.loading || query.refreshing}>
        <Tabs items={tabItems} value={status} onChange={changeStatus} label="Slack status" />
        <div className={common.toolbar}>
          <SearchBox value={search} onChange={changeSearch} placeholder="Search name, email, role or application ID…" />
          <div className={styles.segmented} role="group" aria-label="Schedule">
            {VIEWS.map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => changeView(id)}>{label}</button>)}
          </div>
        </div>
        <QueryStatus query={query} label="interns" />
        {listing && !rows.length ? (
          <EmptyState
            title="Nobody here"
            description={counts?.all ? "Try another status or search." : term ? "No intern matches that search." : `Interns appear here once they accept an offer. No ${noun}intern has accepted one yet.`}
          />
        ) : rows.length > 0 && (
          <div className={common.tableWrap}>
            <table className={common.table}>
              <thead>
                <tr>
                  <th>Intern</th>
                  <th>Start date</th>
                  <th>Slack</th>
                  <th>Slack account</th>
                  <th>Channels &amp; groups</th>
                  <th><span className={common.srOnly}>Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => <InternRow key={row.applicationId} row={row} showSchedule={view === "all"} workspaceUrl={workspaceUrl} enabled={enabled} onLink={setLinking} onUnlink={setUnlinking} onAccess={setAccessFor} />)}
              </tbody>
            </table>
          </div>
        )}
        {listing && <Pagination page={page} pageSize={PAGE_SIZE} total={listing.total} onChange={setPage} />}
      </Panel>
      {linking && (
        <SlackLinkDialog
          title={`Link a Slack account to ${linking.name || linking.email}`}
          description={`Pick the Slack member who is ${linking.name || "this intern"}. Use this when they joined Slack with a different email from the one on their application (${linking.email}).`}
          placeholder="Search Slack name or email…"
          noun="Slack members"
          empty="No Slack member is waiting to be linked. If they’ve only just joined, sync and try again."
          method="slack.unmatched"
          params={(search) => ({ show: "unknown", ...(search ? { search } : {}) })}
          options={(data) => (data.items || []).map((member) => ({
            id: member.id,
            label: slackMemberName(member),
            detail: slackMemberDetail(member),
            badges: member.guest ? <span className={common.badge}>Guest</span> : null,
          }))}
          enabled={enabled}
          onLink={(member) => link(linking, member)}
          onClose={() => setLinking(null)}
        />
      )}
      {unlinking && <UnlinkDialog row={unlinking} onClose={() => setUnlinking(null)} />}
      {accessFor && <SlackAccessDialog row={accessFor} enabled={enabled} onClose={() => setAccessFor(null)} />}
    </>
  );
}

/** "2 of 3 · 1 waiting": how many of their channels and groups they're in; opens the details. */
function AccessCell({ access, onOpen }) {
  const summary = slackAccessSummary(access);
  if (!summary) return <span className={styles.none} title={access ? "No access rule includes them, and nothing was added by hand." : "Shows once they’re in Slack."}>—</span>;
  // Each "·" stays with the part after it, so a wrapped summary doesn't end a line on a dot.
  const parts = summary.parts.map((part, index) => (
    <span key={part.text} className={styles.summaryPart}>
      {index > 0 && <span className={styles.summaryDot} aria-hidden="true">· </span>}
      <span data-tone={part.tone}>{part.text}</span>
    </span>
  ));
  if (!onOpen) return <span className={styles.accessSummary} title={summary.title}>{parts}</span>;
  return <button type="button" className={styles.accessSummary} title={`${summary.title} Click to see which.`} onClick={onOpen}>{parts}</button>;
}

function InternRow({ row, showSchedule, workspaceUrl, enabled, onLink, onUnlink, onAccess }) {
  const profile = row.slack ? slackProfileUrl(workspaceUrl, row.slack.id) : null;
  const when = [row.batch, row.internStatus && row.internStatus !== "Active" ? row.internStatus : ""].filter(Boolean).join(" · ");
  return (
    <tr>
      <td>
        <Link className={common.personCell} href={applicantHref(row)}>
          <Avatar person={{ name: row.name }} size={32} />
          <span>
            <strong>{row.name || "Intern"} {showSchedule && <ScheduleBadge schedule={row.scheduleId} />}</strong>
            <small>{row.email}{row.program ? ` · ${row.program}` : ""}</small>
          </span>
        </Link>
      </td>
      <td>
        {row.startOn ? formatDate(row.startOn) : "No start date"}
        {when && <small className={quidlo.meta}>{when}</small>}
      </td>
      <td title={SLACK_STATUS_HELP[row.status]}>
        <span className={`${common.statusBadge} ${styles.status}`} data-status={row.status}>{SLACK_STATUS_LABELS[row.status] || row.status}</span>
        {row.status === "should_deactivate" && <small className={quidlo.meta}>Deactivate them in Slack admin</small>}
        {row.status === "deactivated" && row.eligible && <small className={styles.warn}>Still interning. Reactivate their account in Slack admin if they still need Slack.</small>}
      </td>
      <td>
        {row.slack ? (
          <div className={styles.account}>
            <strong>{row.slack.name || "Slack member"}</strong>
            {row.slack.email && <small>{row.slack.email}</small>}
            <small>{row.slack.linkedBy === "email" ? "Matched by email" : "Linked by staff"}{row.slack.linkedOn ? ` · ${formatDate(row.slack.linkedOn)}` : ""}</small>
            {profile && <a className={quidlo.external} href={profile} target="_blank" rel="noreferrer">Open in Slack <ExternalLink size={12} /></a>}
          </div>
        ) : <span className={styles.none}>Not linked</span>}
      </td>
      <td>
        <AccessCell access={row.access} onOpen={enabled ? () => onAccess(row) : null} />
      </td>
      <td>
        <RowMenu items={[
          ...(row.status === "not_in_slack" ? [{ label: "Link Slack account…", onClick: () => onLink(row), disabled: !enabled }] : []),
          { label: "Channels & groups…", onClick: () => onAccess(row), disabled: !enabled },
          ...(row.slack ? [{ label: "Unlink Slack account…", onClick: () => onUnlink(row), danger: true }] : []),
          ...(profile ? [{ label: "Open in Slack", onClick: () => window.open(profile, "_blank", "noopener,noreferrer") }] : []),
          { label: "Open applicant", href: applicantHref(row) },
        ]} />
      </td>
    </tr>
  );
}

/** Unlinking only removes the portal's link: the Slack account itself stays as it is. */
function UnlinkDialog({ row, onClose }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState(false);
  const name = row.name || row.email || "this intern";
  const account = row.slack?.name || "Slack member";
  const toUnmatched = !row.slack?.deactivated && row.status !== "deactivated";

  async function unlink() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await commands.unlinkSlackAccount(row.applicationId);
      if (!result.ok) { notify(slackErrorText(result, "Couldn’t unlink the Slack account.")); return; }
      notify(`Unlinked ${name} from the Slack account ${account}.`);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={`Unlink ${name}’s Slack account?`}
      description="Nothing changes in Slack itself: the account stays in the workspace and in its channels. Only the portal’s link between them is removed."
    >
      <p className={styles.pickNote}>
        <strong>{account}</strong>{row.slack?.email ? ` · ${row.slack.email}` : ""}
        <br />
        {row.eligible ? `${name} will show as “Not in Slack yet” until a Slack account is linked again.` : `${name}’s internship has ended, so they’ll leave this list.`}
        {toUnmatched ? " The Slack account will be listed under Unmatched, where you can link it to the right intern." : ""}
      </p>
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="danger" onClick={() => void unlink()} disabled={busy}><Unlink size={15} /> {busy ? "Unlinking…" : "Unlink"}</Button>
      </div>
    </Modal>
  );
}
