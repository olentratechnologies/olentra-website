"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowDownToLine, CircleAlert, Copy, ExternalLink, MessageSquare, Send, ShieldCheck, Unlink } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, Modal, Pagination, Panel, RowMenu, SearchBox, StatCards, Tabs, exportCsv, formatDate } from "./DashboardUI";
import { ScheduleBadge } from "./ScheduleSplit";
import SlackLinkDialog from "./SlackLinkDialog";
import SlackAccessDialog from "./SlackAccessDialog";
import { SlackMessageDialog } from "./SlackMessages";
import { SCHEDULE_VIEWS, scheduleLabel, scheduleParams } from "@/lib/intern/schedule-split.mjs";
import {
  SLACK_ACCESS_STATUS_LABELS, SLACK_INVITE_BATCH, SLACK_MESSAGE_MAX_RECIPIENTS, SLACK_STATUSES, SLACK_STATUS_HELP, SLACK_STATUS_LABELS, SLACK_STATUS_TABS, slackAccessSummary, slackAdminUrl,
  slackCanInvite, slackCanMessage, slackCount, slackDateTime, slackErrorText, slackInviteBlock, slackInviteResultText, slackInviteText, slackInviteeRows, slackLinkStatus,
  slackMemberDetail, slackMemberName, slackMessageSentText, slackProfileUrl, slackTargetLabel, slackUnlinkText,
} from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

const PAGE_SIZE = 25;
const NO_ROWS = [];
const VIEWS = [["all", "All"], ...SCHEDULE_VIEWS.map((id) => [id, scheduleLabel(id)])];
const applicantHref = (row) => `/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`;
/** Rows that can be ticked: to email the invite, or to message in Slack. */
const selectable = (row) => slackCanInvite(row) || slackCanMessage(row);

/** Every page of `slack.list` for these filters (the server returns at most 100 a page). */
async function listAll(commands, params) {
  const rows = [];
  for (let page = 1; page <= 100; page++) {
    const result = await commands.listSlack({ ...params, page, pageSize: 100 });
    if (!result?.ok) throw new Error(slackErrorText(result, "Couldn’t load the interns."));
    const items = result.data?.items || [];
    rows.push(...items);
    if (page * 100 >= (result.data?.total || 0) || !items.length) break;
  }
  return rows;
}

/**
 * Every intern who should be in Slack (accepted an offer, still interning), plus interns whose
 * internship ended but who still have a Slack account. Interns who aren't in Slack yet are emailed
 * the workspace invite link from here (`invite` is `slack.overview`'s), accounts that didn't match
 * by email are linked by hand, and each intern's channels and groups are shown and changed here.
 */
export default function SlackInterns({ view, onView, enabled, invite, deactivate, onOpenSetup }) {
  const { commands, notify } = useDashboard();
  const [status, setStatus] = useState("all");
  const listRef = useRef(null);
  const [search, setSearch] = useState("");
  const term = useInternSearch(search).trim();
  const [page, setPage] = useState(1);
  const [linking, setLinking] = useState(null); // the intern to link a Slack account to
  const [unlinking, setUnlinking] = useState(null); // the intern whose Slack account to unlink
  const [accessFor, setAccessFor] = useState(null); // the intern whose channels and groups are open
  // Interns picked for an invite email, by application ID; kept across pages until a filter changes.
  const [selected, setSelected] = useState(() => new Map());
  const [inviting, setInviting] = useState(null); // the rows the invite dialog is about to email
  const [messaging, setMessaging] = useState(null); // the rows the message dialog starts with
  const [keeping, setKeeping] = useState(null); // the finished intern to keep in Slack on purpose
  const [selecting, setSelecting] = useState(false);

  const query = useInternQuery("slack.list", { ...scheduleParams(view), ...(term ? { search: term } : {}), ...(status === "all" ? {} : { status }), page, pageSize: PAGE_SIZE });
  const totals = useInternQuery("slack.list", { ...scheduleParams(view), pageSize: 1 });
  const listing = query.data;
  const rows = listing?.items || NO_ROWS;
  const counts = listing?.counts;
  const overall = totals.data?.counts?.statuses || {};
  const workspaceUrl = listing?.workspaceUrl || totals.data?.workspaceUrl || null;
  const adminUrl = slackAdminUrl(workspaceUrl);
  const noun = view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `;

  // A filter change starts the selection again, so it never holds people the list no longer shows.
  const clearSelection = () => setSelected(new Map());
  const changeStatus = (next) => { setStatus(next); setPage(1); clearSelection(); };
  const changeSearch = (next) => { setSearch(next); setPage(1); clearSelection(); };
  const changeView = (next) => { onView(next); setPage(1); clearSelection(); };

  // Invite emails need a working invite link and a server that can send email.
  const block = slackInviteBlock(invite);
  const canSend = Boolean(invite) && !block;
  const waitingOverall = (overall.not_in_slack || 0) + (overall.invited || 0);
  const waitingHere = (counts?.statuses?.not_in_slack || 0) + (counts?.statuses?.invited || 0);
  const notInvitedHere = counts?.statuses?.not_in_slack || 0;
  const pageRows = rows.filter(selectable);
  const pageAll = pageRows.length > 0 && pageRows.every((row) => selected.has(row.applicationId));
  const pageSome = pageRows.some((row) => selected.has(row.applicationId));
  const chosen = [...selected.values()];
  const toInvite = chosen.filter(slackCanInvite), toMessage = chosen.filter(slackCanMessage);
  const selectedNotInvited = chosen.filter((row) => row.status === "not_in_slack").length;

  function toggle(row) {
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(row.applicationId)) next.delete(row.applicationId);
      else next.set(row.applicationId, row);
      return next;
    });
  }
  function togglePage() {
    setSelected((current) => {
      const next = new Map(current);
      for (const row of pageRows) {
        if (pageAll) next.delete(row.applicationId);
        else next.set(row.applicationId, row);
      }
      return next;
    });
  }

  /** Adds everyone in this view and search who hasn't been sent the invite, across all pages. */
  async function selectAllNotInvited() {
    if (selecting) return;
    setSelecting(true);
    try {
      const all = await listAll(commands, { ...scheduleParams(view), ...(term ? { search: term } : {}), status: "not_in_slack" });
      setSelected((current) => {
        const next = new Map(current);
        for (const row of all) if (slackCanInvite(row)) next.set(row.applicationId, row);
        return next;
      });
    } catch (error) {
      notify(error?.message || "Couldn’t load the interns.");
    } finally {
      setSelecting(false);
    }
  }

  /** Emails the invite in turns of 50 and sums up what happened; resolves once the toast is shown. */
  async function sendInvites(list) {
    const ids = list.map((row) => row.applicationId);
    let queued = 0;
    const skipped = [];
    for (let start = 0; start < ids.length; start += SLACK_INVITE_BATCH) {
      const result = await commands.sendSlackInvites(ids.slice(start, start + SLACK_INVITE_BATCH));
      if (!result.ok) {
        const message = slackErrorText(result, "Couldn’t email the Slack invites.");
        notify(queued || skipped.length ? `${slackInviteResultText({ queued, skipped })} Then it stopped: ${message}` : message);
        return;
      }
      queued += Number(result.data?.queued) || 0;
      skipped.push(...(Array.isArray(result.data?.skipped) ? result.data.skipped : []));
    }
    notify(slackInviteResultText({ queued, skipped }));
    setSelected((current) => {
      const next = new Map(current);
      for (const id of ids) next.delete(id);
      return next;
    });
  }

  /** Marks a finished intern as kept in Slack on purpose, or undoes it. Resolves to true once saved. */
  async function keep(row, on) {
    const result = await commands.keepInSlack(row.applicationId, on);
    if (!result.ok) { notify(slackErrorText(result, on ? "Couldn’t mark them as kept." : "Couldn’t undo it.")); return false; }
    const name = row.name || row.email;
    notify(on ? `${name} is kept in Slack on purpose and no longer listed for deactivation.` : `${name} is listed for deactivation in Slack again.`);
    return true;
  }

  /** Resolves to an error message, or "" once linked. */
  async function link(row, member) {
    const result = await commands.linkSlackAccount(row.applicationId, member.id);
    if (!result.ok) return slackErrorText(result, "Couldn’t link the Slack account.");
    setLinking(null);
    notify(`Linked ${row.name || row.email} to the Slack account ${member.label}.`);
    return "";
  }

  // A card filters the list below (the "Not in Slack yet" card covers two tabs); clicking it again shows everyone.
  const card = (id) => ({ active: status === id, onSelect: () => changeStatus(status === id ? "all" : id) });

  const tabItems = [
    { id: "all", label: "All", count: counts?.all },
    ...SLACK_STATUSES.map((id) => ({ id, label: SLACK_STATUS_TABS[id], count: counts ? counts.statuses?.[id] || 0 : undefined })),
  ];

  return (
    <>
      <StatCards scrollTo={listRef} items={[
        { id: "should_deactivate", label: "Ended · still in Slack", value: totals.data ? overall.should_deactivate || 0 : "—", icon: "users", tone: "orange", ...card("should_deactivate") },
        // Not in Slack yet, whether or not they've been emailed the invite.
        { id: "not_in_slack", label: overall.invited ? `Not in Slack yet · ${overall.invited} invited` : "Not in Slack yet", value: totals.data ? waitingOverall : "—", icon: "users", tone: "blue", ...card("waiting") },
        { id: "in_slack", label: "In Slack", value: totals.data ? overall.in_slack || 0 : "—", icon: "check", tone: "green", ...card("in_slack") },
        { id: "deactivated", label: "Deactivated in Slack", value: totals.data ? overall.deactivated || 0 : "—", icon: "users", tone: "purple", ...card("deactivated") },
      ]} />
      <QueryStatus query={totals} label="Slack totals" compact />
      {deactivate && (
        <div className={styles.callout} role="status">
          <CircleAlert size={17} aria-hidden="true" />
          <span>{deactivate.message}</span>
          {status !== "should_deactivate" && <button type="button" className={styles.textButton} onClick={() => changeStatus("should_deactivate")}>Show them</button>}
          {adminUrl && <a className={quidlo.external} href={adminUrl} target="_blank" rel="noreferrer">Open Slack admin <ExternalLink size={13} /></a>}
        </div>
      )}
      <Panel ref={listRef} aria-busy={query.loading || query.refreshing}>
        <Tabs items={tabItems} value={status} onChange={changeStatus} label="Slack status" />
        <div className={common.toolbar}>
          <SearchBox value={search} onChange={changeSearch} placeholder="Search name, email, role or application ID…" />
          <div className={styles.segmented} role="group" aria-label="Schedule">
            {VIEWS.map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => changeView(id)}>{label}</button>)}
          </div>
        </div>
        <div className={styles.bulkBar}>
          {(waitingHere > 0 || toInvite.length > 0) && (
            <Button onClick={() => setInviting(toInvite)} disabled={!toInvite.length || !canSend} title={block || (toInvite.length ? "" : "Tick interns who aren’t in Slack yet first")}>
              <Send size={15} /> Email Slack invite{toInvite.length ? ` (${toInvite.length})` : ""}
            </Button>
          )}
          {toMessage.length > 0 && (
            <Button variant="secondary" onClick={() => setMessaging(toMessage)} disabled={!enabled} title={toMessage.length > SLACK_MESSAGE_MAX_RECIPIENTS ? `The first ${SLACK_MESSAGE_MAX_RECIPIENTS} are added: a message goes to at most ${SLACK_MESSAGE_MAX_RECIPIENTS} people.` : "Message the ticked interns who are in Slack"}>
              <MessageSquare size={15} /> Message ({toMessage.length})
            </Button>
          )}
          {selected.size > 0 && <span className={styles.selectedCount}>{slackCount(selected.size, "intern")} selected</span>}
          {selected.size > 0 && <button type="button" className={styles.textButton} onClick={clearSelection}>Clear</button>}
          {notInvitedHere > selectedNotInvited && (
            <button type="button" className={styles.textButton} onClick={() => void selectAllNotInvited()} disabled={selecting}>
              {selecting ? "Selecting…" : `Select all ${notInvitedHere} not invited yet`}
            </button>
          )}
          <div className={styles.exportActions}>
            <SlackEmailExport view={view} />
          </div>
        </div>
        {block && waitingOverall > 0 && (
          <p className={styles.blockedHint} role="status">
            <CircleAlert size={15} aria-hidden="true" />
            <span><strong>Invite emails are off.</strong> {block}</span>
            {invite?.emailEnabled !== false && onOpenSetup && <button type="button" className={styles.textButton} onClick={onOpenSetup}>Open Setup</button>}
          </p>
        )}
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
                  <th className={quidlo.checkCell}>
                    <input
                      type="checkbox"
                      aria-label="Select everyone on this page"
                      checked={pageAll}
                      ref={(element) => { if (element) element.indeterminate = pageSome && !pageAll; }}
                      disabled={!pageRows.length}
                      onChange={togglePage}
                    />
                  </th>
                  <th>Intern</th>
                  <th>Start date</th>
                  <th>Slack</th>
                  <th>Slack account</th>
                  <th>Channels &amp; groups</th>
                  <th><span className={common.srOnly}>Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <InternRow
                    key={row.applicationId}
                    row={row}
                    showSchedule={view === "all"}
                    workspaceUrl={workspaceUrl}
                    enabled={enabled}
                    canSend={canSend}
                    selected={selected.has(row.applicationId)}
                    onToggle={toggle}
                    onInvite={(row) => setInviting([row])}
                    onMessage={(row) => setMessaging([row])}
                    onKeep={setKeeping}
                    onUnkeep={(row) => void keep(row, false)}
                    onLink={setLinking}
                    onUnlink={setUnlinking}
                    onAccess={setAccessFor}
                  />
                ))}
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
      {inviting && <InviteDialog rows={inviting} invite={invite} canSend={canSend} onSend={sendInvites} onClose={() => setInviting(null)} />}
      {messaging && (
        <SlackMessageDialog
          initialRecipients={messaging}
          enabled={enabled}
          onClose={() => setMessaging(null)}
          onSent={(message) => {
            setSelected((current) => { const next = new Map(current); for (const row of messaging) next.delete(row.applicationId); return next; });
            setMessaging(null);
            notify(`${slackMessageSentText(message)} The Messages tab shows who got it.`);
          }}
        />
      )}
      {keeping && <KeepDialog row={keeping} onKeep={() => keep(keeping, true)} onClose={() => setKeeping(null)} />}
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

/** "Last emailed 2 Dec, 10:42 am; 2 times in all, the last one automatically." */
function inviteTitle(invite) {
  const count = Math.max(1, Number(invite?.count) || 1);
  return [
    invite?.sentAt ? `Last emailed ${slackDateTime(invite.sentAt)}` : "Emailed",
    count > 1 ? `${count} times in all` : "",
    invite?.auto ? "the last one automatically" : "",
  ].filter(Boolean).join("; ") + ".";
}

function InternRow({ row, showSchedule, workspaceUrl, enabled, canSend, selected, onToggle, onInvite, onMessage, onKeep, onUnkeep, onLink, onUnlink, onAccess }) {
  const profile = row.slack ? slackProfileUrl(workspaceUrl, row.slack.id) : null;
  const when = [row.batch, row.internStatus && row.internStatus !== "Active" ? row.internStatus : ""].filter(Boolean).join(" · ");
  const invitable = slackCanInvite(row), messageable = slackCanMessage(row);
  return (
    <tr>
      <td className={quidlo.checkCell}>
        {selectable(row) && <input type="checkbox" aria-label={`Select ${row.name || row.email}`} checked={selected} onChange={() => onToggle(row)} />}
      </td>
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
        {row.status === "invited" && row.invite && <small className={styles.inviteMeta} title={inviteTitle(row.invite)}>{slackInviteText(row.invite)}</small>}
        {row.status === "should_deactivate" && (
          <small className={quidlo.meta}>
            Deactivate them in Slack admin, or{" "}
            <button type="button" className={`${styles.textButton} ${styles.inlineButton}`} onClick={() => onKeep(row)}>keep them on purpose</button>
          </small>
        )}
        {row.status === "kept" && (
          <small className={quidlo.meta}>
            Not listed for deactivation ·{" "}
            <button type="button" className={`${styles.textButton} ${styles.inlineButton}`} onClick={() => onUnkeep(row)}>Undo</button>
          </small>
        )}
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
          ...(invitable ? [{ label: row.status === "invited" ? "Resend invite…" : "Email invite…", onClick: () => onInvite(row), disabled: !canSend }] : []),
          ...(messageable ? [{ label: "Send message…", onClick: () => onMessage(row), disabled: !enabled }] : []),
          ...(row.status === "should_deactivate" ? [{ label: "Keep in Slack on purpose…", onClick: () => onKeep(row) }] : []),
          ...(row.status === "kept" ? [{ label: "Undo “kept on purpose”", onClick: () => onUnkeep(row) }] : []),
          ...(invitable ? [{ label: "Link Slack account…", onClick: () => onLink(row), disabled: !enabled }] : []),
          { label: "Channels & groups…", onClick: () => onAccess(row), disabled: !enabled },
          ...(row.slack ? [{ label: "Unlink Slack account…", onClick: () => onUnlink(row), danger: true }] : []),
          ...(profile ? [{ label: "Open in Slack", onClick: () => window.open(profile, "_blank", "noopener,noreferrer") }] : []),
          { label: "Open applicant", href: applicantHref(row) },
        ]} />
      </td>
    </tr>
  );
}

/**
 * Unlinking says the Slack account isn't this intern's, so the next sync takes that account out of
 * the channels and groups the portal added (unless another of the same person's applications still
 * wants them). The account itself stays in the workspace. The list shown comes from `slack.access`.
 */
function UnlinkDialog({ row, onClose }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState(false);
  const access = useInternQuery("slack.access", { applicationId: row.applicationId });
  const name = row.name || row.email || "this intern";
  const account = row.slack?.name || "Slack member";
  const toUnmatched = !row.slack?.deactivated && row.status !== "deactivated";
  // What the portal manages for them and they're in now: those it takes back (people who were in before it added them stay).
  const managed = (access.data?.items || NO_ROWS).filter((item) => (item.status === "in" && item.reasons?.length) || item.status === "removing");

  async function unlink() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await commands.unlinkSlackAccount(row.applicationId);
      if (!result.ok) { notify(slackErrorText(result, "Couldn’t unlink the Slack account.")); return; }
      notify(slackUnlinkText(result.data, { name, account }));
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
      description="Unlink when this Slack account isn’t theirs. The account stays in the workspace, but the portal stops treating it as this intern’s."
    >
      <p className={styles.pickNote}>
        <strong>{account}</strong>{row.slack?.email ? ` · ${row.slack.email}` : ""}
        <br />
        {row.eligible ? `${name} will show as not in Slack until a Slack account is linked again.` : `${name}’s internship has ended, so they’ll leave this list.`}
        {toUnmatched ? " The Slack account will be listed under Unmatched, where you can link it to the right intern." : ""}
      </p>
      <QueryStatus query={access} label="their channels and groups" compact />
      {access.data && (managed.length ? (
        <>
          <p className={styles.pickNote}>At the next sync the portal takes the account out of the channels and groups it added there:</p>
          <div className={styles.removalList}>
            {managed.map((item) => <span key={`${item.kind}:${item.id}`} className={styles.chip} data-kind={item.kind} title={SLACK_ACCESS_STATUS_LABELS[item.status]}>{slackTargetLabel(item.kind, item.name)}</span>)}
          </div>
          <p className={styles.fieldNote}>If it was in one of them before the portal added it, it stays there. If another of {name}’s applications is linked to the same account, it keeps what that one gives it.</p>
        </>
      ) : <p className={styles.pickNote}>The portal hasn’t added this account to any channel or group, so nothing is taken back.</p>)}
      <div className={`${quidlo.dialogActions} ${styles.accessDone}`}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="danger" onClick={() => void unlink()} disabled={busy}><Unlink size={15} /> {busy ? "Unlinking…" : "Unlink"}</Button>
      </div>
    </Modal>
  );
}

/** Keeps a finished intern in Slack on purpose (hired, say), so they aren't listed for deactivation. */
function KeepDialog({ row, onKeep, onClose }) {
  const [busy, setBusy] = useState(false);
  const name = row.name || row.email || "this intern";

  async function keep() {
    if (busy) return;
    setBusy(true);
    try {
      if (await onKeep()) onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={`Keep ${name} in Slack on purpose?`}
      description="For someone who finished their internship but should stay in the workspace, for example because they were hired."
    >
      <ul className={styles.confirmList}>
        <li>They’re no longer listed for deactivation, and the “still in Slack” notice stops counting them.</li>
        <li>Their Slack account stays as it is. Channels and groups the portal added for the internship still go, unless an access rule keeps them after the internship.</li>
        <li>You can undo this any time from their row.</li>
      </ul>
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void keep()} disabled={busy}><ShieldCheck size={15} /> {busy ? "Saving…" : "Keep in Slack"}</Button>
      </div>
    </Modal>
  );
}

/**
 * Confirms an invite email to the chosen interns, then sends it (in turns of 50). Interns who were
 * emailed before get it again; the server skips anyone already in Slack or emailed minutes ago.
 */
function InviteDialog({ rows, invite, canSend, onSend, onClose }) {
  const [busy, setBusy] = useState(false);
  const count = rows.length;
  const again = rows.filter((row) => row.status === "invited").length;
  const link = slackLinkStatus(invite);
  const one = count === 1 ? rows[0] : null;
  const names = rows.map((row) => `${row.name || "Intern"} · ${row.email}`);

  async function send() {
    if (busy) return;
    setBusy(true);
    try {
      await onSend(rows);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={one ? `${one.status === "invited" ? "Resend" : "Email"} the Slack invite to ${one.name || one.email}?` : `Email the Slack invite to ${count} interns?`}
      description={`${one ? "They get" : "Each gets"} an email with a Join Olentra on Slack button. When they sign up with the address it was sent to, the portal matches them and adds them to their channels.`}
    >
      {!one && (
        <ul className={quidlo.names}>
          {names.slice(0, 8).map((name) => <li key={name}>{name}</li>)}
          {names.length > 8 && <li>and {names.length - 8} more</li>}
        </ul>
      )}
      {one && <p className={styles.pickNote}><strong>{one.email}</strong>{one.invite ? ` · ${slackInviteText(one.invite)}` : ""}</p>}
      <ul className={styles.confirmList}>
        {link.day && <li>The link in the email works until {link.day}.</li>}
        {again > 0 && <li>{one ? "They were emailed the invite before and get it again." : `${again === count ? "All of them were" : `${again} of them ${again === 1 ? "was" : "were"}`} emailed the invite before and get it again.`}</li>}
        {count > SLACK_INVITE_BATCH && <li>The emails are queued in turns of {SLACK_INVITE_BATCH}, so this takes a few seconds.</li>}
        <li>Anyone already in Slack, or emailed in the last 10 minutes, is skipped.</li>
      </ul>
      {link.tone === "warn" && (
        <p className={styles.planNote}>
          <CircleAlert size={15} aria-hidden="true" />
          <span>{link.text}</span>
        </p>
      )}
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void send()} disabled={busy || !canSend}>
          <Send size={15} /> {busy ? "Sending…" : one ? (one.status === "invited" ? "Resend invite" : "Email invite") : `Email ${count} interns`}
        </Button>
      </div>
    </Modal>
  );
}

/**
 * Emails of interns who should be in Slack and aren't (not invited yet, or invited and not joined),
 * one per person, to paste into Slack's Invite people box; or the same list as a CSV.
 */
function SlackEmailExport({ view }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState("");
  const [fallback, setFallback] = useState(""); // emails to copy by hand when the clipboard is blocked

  async function invitees() {
    const all = [];
    for (const status of ["not_in_slack", "invited"]) all.push(...await listAll(commands, { ...scheduleParams(view), status }));
    return slackInviteeRows(all);
  }

  async function run(kind) {
    if (busy) return;
    setBusy(kind);
    try {
      const rows = await invitees();
      if (!rows.length) { notify("Everyone who should be in Slack is already in it."); return; }
      if (kind === "csv") {
        exportCsv(
          `olentra-interns-for-slack${view === "all" ? "" : `-${view.replace("_", "-")}`}.csv`,
          ["Name", "Email", "Schedule", "Start date", "Slack", "Invite last emailed"],
          rows.map((row) => [row.name, row.email, scheduleLabel(row.scheduleId), row.startOn || "", SLACK_STATUS_LABELS[row.status] || row.status, row.invite?.sentAt ? String(row.invite.sentAt).slice(0, 10) : ""]),
        );
        notify(`Downloaded ${slackCount(rows.length, "intern")}.`);
        return;
      }
      const text = rows.map((row) => row.email).join(", ");
      try {
        await navigator.clipboard.writeText(text);
        notify(`Copied ${slackCount(rows.length, "email")}. In Slack, open Invite people and paste them.`);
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
      <Button variant="secondary" onClick={() => void run("copy")} disabled={Boolean(busy)} title="Emails of interns who should be in Slack and aren’t yet, ready to paste into Slack’s Invite people box">
        <Copy size={15} /> {busy === "copy" ? "Copying…" : "Copy emails for Slack"}
      </Button>
      <Button variant="ghost" onClick={() => void run("csv")} disabled={Boolean(busy)} title="Name, email, schedule, start date and invite status of everyone not in Slack yet; opens in Excel">
        <ArrowDownToLine size={15} /> {busy === "csv" ? "Exporting…" : "Download list"}
      </Button>
      <Modal open={Boolean(fallback)} onOpenChange={(open) => { if (!open) setFallback(""); }} title="Copy these emails for Slack" description="Your browser blocked automatic copying. Select all, copy, then paste into Slack’s Invite people box.">
        <textarea className={quidlo.emailList} readOnly value={fallback} rows={8} onFocus={(event) => event.target.select()} aria-label="Intern emails" />
      </Modal>
    </>
  );
}
