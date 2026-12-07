"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDownToLine, BellRing, ClipboardList, ExternalLink, Send, UserPlus } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, Modal, PageHeader, Panel, SearchBox, StatCards, StatusBadge, Tabs, exportCsv } from "./DashboardUI";
import { DeliveryBadge } from "./DeliveryStatus";
import PublicAssignmentReview, { HAND_IN_ICONS, deadlineOf, handedIn, message, timeLeft, when } from "./PublicAssignmentReview";
import PublicAssignmentSetup from "./PublicAssignmentEditor";
import AutomatedEmailSettings from "./AutomatedEmailSettings";
import { PUBLIC_ASSIGNMENT_DECISIONS, PUBLIC_ASSIGNMENT_STATUSES, hoursLabel } from "@/lib/intern/public-assignment.mjs";
import common from "./pages.module.css";
import offerStyles from "./offers.module.css";
import styles from "./assignments.module.css";
import own from "./public-assignments.module.css";

/** Summary-card filters that cover more than one status. */
const STATUS_GROUPS = { waiting: ["Not opened", "Opened", "Started"], review: ["Submitted", "Submitted late"] };
const statusMatches = (filter, value) => filter === "all" || (STATUS_GROUPS[filter] ? STATUS_GROUPS[filter].includes(value) : value === filter);

const EMAIL_IDS = ["public-assignment-sent", "public-assignment-not-opened", "public-assignment-start-nudge", "public-assignment-halfway", "public-assignment-reminder", "public-assignment-last-hour", "public-assignment-second-chance", "public-assignment-extended", "public-assignment-received"];

/**
 * Public assignments: take-home tasks emailed to applicants when they apply. Staff follow and review
 * hand-ins here; admins also set the assignments up and edit their emails.
 */
export default function PublicAssignmentsPage() {
  const { account, commands, notify } = useDashboard();
  const admin = account?.role === "company" && account?.staffRole === "admin";
  const [tab, setTab] = useState("submissions");
  const tabs = [{ id: "submissions", label: "Submissions" }, ...(admin ? [{ id: "setup", label: "Assignments" }, { id: "emails", label: "Emails" }] : [])];
  return (
    <div className={common.page}>
      <PageHeader title="Public assignments" description="Take-home assignments emailed to applicants as soon as they apply. They open a personal link (no account) and hand in on the website." />
      <Tabs items={tabs} value={tab} onChange={setTab} label="Public assignment sections" />
      {tab === "setup" && admin ? <PublicAssignmentSetup />
        : tab === "emails" && admin ? <AutomatedEmailSettings commands={commands} notify={notify} only={EMAIL_IDS} title="Assignment emails" description="What applicants receive: the assignment with their personal link, the reminders (not opened, not started, halfway, hours before, last hour), the automatic second chance, more time, and the confirmation when they hand in. The “Open the assignment” button and the details are added automatically." />
        : <Submissions admin={admin} />}
    </div>
  );
}

function Submissions({ admin }) {
  const [assignmentId, setAssignmentId] = useState("");
  const [status, setStatus] = useState("all");
  const [decision, setDecision] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [reviewing, setReviewing] = useState(null);
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const term = useInternSearch(search).trim().toLowerCase();
  const setups = useInternQuery("publicAssignment.list", {}, { enabled: admin });
  const query = useInternQuery("publicAssignment.submissions", assignmentId ? { assignmentId } : {});
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const data = query.data;
  const assignments = setups.data?.items || [];
  const items = useMemo(() => (data?.items || []).filter((item) =>
    statusMatches(status, item.status) &&
    (decision === "all" || item.review?.decision === decision) &&
    (!term || `${item.name} ${item.email} ${item.program} ${item.title}`.toLowerCase().includes(term)),
  ), [data, status, decision, term]);
  const counts = data?.counts || {};
  const tabs = [{ id: "all", label: "All", count: data?.total || 0 }, ...PUBLIC_ASSIGNMENT_STATUSES.map((value) => ({ id: value, label: value, count: counts[value] || 0 }))];
  const current = reviewing ? (data?.items || []).find((item) => item.id === reviewing) : null;
  const remindable = items.filter((item) => selected.has(item.id));
  const toggle = (id) => setSelected((set) => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const allChosen = items.length > 0 && items.every((item) => selected.has(item.id));
  const listRef = useRef(null);
  const changeStatus = (value) => { setStatus(value); setSelected(new Set()); };
  // One card at a time: a status card clears the decision filter, and Qualified clears the status filter.
  const card = (id) => ({ active: status === id && decision === "all", onSelect: () => { changeStatus(status === id && decision === "all" ? "all" : id); setDecision("all"); } });

  function exportRows() {
    const labels = [...new Map(items.flatMap((item) => (item.deliverables || []).map((entry) => [entry.id, entry.label]))).entries()];
    const headers = ["Name", "Email", "Role", "Assignment", "Status", "Sent", "Deadline", "Handed in", "Late", ...labels.map(([, label]) => label), "Notes", "Score", "Decision", "Reviewer"];
    const rows = items.map((item) => [item.name, item.email, item.program, item.title, item.status, item.sentAt, deadlineOf(item) || "", item.submission?.submittedAt || "", item.submission?.late ? "Yes" : "", ...labels.map(([id]) => item.submission?.[id] || ""), item.submission?.notes || "", item.review ? `${item.review.total}/${item.review.max}` : "", item.review?.decision || "", item.review?.reviewerName || ""]);
    exportCsv("olentra-public-assignments.csv", headers, rows);
  }

  return (
    <>
      <QueryStatus query={query} label="assignments" compact />
      <StatCards scrollTo={listRef} items={[
        { id: "sent", label: "Assignments sent", value: data ? data.total : "—", icon: "users", tone: "blue", active: status === "all" && decision === "all", onSelect: () => { changeStatus("all"); setDecision("all"); } },
        { id: "waiting", label: "Waiting for hand-in", value: data ? (counts["Not opened"] || 0) + (counts.Opened || 0) + (counts.Started || 0) : "—", icon: "clock", tone: "purple", ...card("waiting") },
        { id: "review", label: "To review", value: data ? (counts.Submitted || 0) + (counts["Submitted late"] || 0) : "—", icon: "check", tone: "green", ...card("review") },
        { id: "qualified", label: "Qualified", value: data ? data.decisions?.Qualified || 0 : "—", icon: "trophy", tone: "orange", active: decision === "Qualified" && status === "all", onSelect: () => { const on = decision === "Qualified" && status === "all"; changeStatus("all"); setDecision(on ? "all" : "Qualified"); } },
      ]} />
      <Panel ref={listRef} aria-busy={query.loading || query.refreshing}>
        <Tabs items={tabs} value={status} onChange={changeStatus} label="Assignment status" />
        <div className={common.toolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, email, role or assignment…" />
          <div className={common.filters}>
            {admin && assignments.length > 1 && (
              <select aria-label="Assignment" className={offerStyles.select} value={assignmentId} onChange={(event) => { setAssignmentId(event.target.value); setSelected(new Set()); }}>
                <option value="">All assignments</option>
                {assignments.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
              </select>
            )}
            <select aria-label="Decision" className={offerStyles.select} value={decision} onChange={(event) => setDecision(event.target.value)}>
              <option value="all">All decisions</option>
              {PUBLIC_ASSIGNMENT_DECISIONS.map((value) => <option key={value} value={value}>{value} ({data?.decisions?.[value] || 0})</option>)}
            </select>
            {admin && <Button variant="secondary" onClick={() => setSending(true)} disabled={!assignments.some((entry) => !entry.archived)}><UserPlus size={15} /> Send to earlier applicants</Button>}
            {admin && <RemindSelected items={remindable} onDone={async () => { setSelected(new Set()); await query.refresh(); }} />}
            <Button variant="secondary" onClick={exportRows} disabled={!items.length}><ArrowDownToLine size={15} /> Export CSV</Button>
          </div>
        </div>
        <QueryStatus query={query} label="assignments" />
        {data && !items.length ? (
          <EmptyState title={data.total ? "No assignments match" : "No assignments sent yet"} description={data.total ? "Try another status, decision or search." : "Applicants get the assignment automatically when they apply to a role it covers. You can also send it to people who applied earlier."} />
        ) : (
          <div className={common.tableWrap}>
            <table className={common.table}>
              <thead>
                <tr>
                  {admin && <th className={own.checkCell}><input type="checkbox" aria-label="Choose all shown" checked={allChosen} onChange={() => setSelected(allChosen ? new Set() : new Set(items.map((item) => item.id)))} /></th>}
                  <th>Applicant</th>
                  <th>Status</th>
                  <th>Deadline</th>
                  <th>Hand-in</th>
                  <th>Score</th>
                  <th><span className={common.srOnly}>Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const deadline = deadlineOf(item);
                  return (
                    <tr key={item.id}>
                      {admin && <td className={own.checkCell}><input type="checkbox" aria-label={`Choose ${item.name}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} /></td>}
                      <td>
                        <Link className={common.personCell} href={`/intern/dashboard/applications/${item.applicationId}`}>
                          <Avatar person={{ name: item.name }} size={32} />
                          <span><strong>{item.name || "Applicant"}{item.test ? <em className={own.testTag}>Test</em> : null}</strong><small>{item.email} · {item.program}</small></span>
                        </Link>
                      </td>
                      <td>
                        <StatusBadge status={item.status} />
                        {item.review?.decision && <small className={styles.decision} data-decision={item.review.decision}>{item.review.decision}</small>}
                        {!item.openedAt && item.delivery && <DeliveryBadge delivery={item.delivery} empty="" />}
                        {["Withdrawn", "Declined", "Rejected"].includes(item.applicationStatus) && <small className={styles.muted}>Application {item.applicationStatus.toLowerCase()}</small>}
                      </td>
                      <td>
                        {when(deadline)}
                        {!item.dueAt && item.startBy && <small className={styles.muted}>Start by (not started)</small>}
                        {!item.submission && item.status !== "Reviewed" && <small className={styles.timeLeft} data-overdue={Date.parse(deadline) < now}>{timeLeft(deadline, now)}</small>}
                        {item.extendedAt && <small className={styles.muted}>{item.secondChanceAt ? "Second chance given" : "Extended"}</small>}
                      </td>
                      <td>
                        {item.submission ? (
                          <div className={styles.links}>
                            {handedIn(item).filter((entry) => entry.type !== "text").map((entry) => {
                              const Icon = HAND_IN_ICONS[entry.type] || ExternalLink;
                              return <a key={entry.id} href={entry.value} target="_blank" rel="noopener noreferrer" title={entry.label}><Icon size={15} /> {entry.label}</a>;
                            })}
                            <small className={styles.muted}>{when(item.submission.submittedAt)}{item.submission.late ? " · late" : ""}{item.submission.version > 1 ? ` · v${item.submission.version}` : ""}</small>
                          </div>
                        ) : <span className={styles.muted}>{item.startedAt ? `Started ${when(item.startedAt)}` : item.openedAt ? `Opened ${when(item.openedAt)}` : "Not opened yet"}</span>}
                      </td>
                      <td>{item.review ? <strong>{item.review.total}/{item.review.max}</strong> : <span className={styles.muted}>—</span>}</td>
                      <td>
                        <Button variant={item.submission && !item.review ? "primary" : "secondary"} onClick={() => setReviewing(item.id)}>
                          <ClipboardList size={14} /> {item.review ? "View review" : item.submission && data?.canReview ? "Review" : "Open"}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {current && <PublicAssignmentReview item={current} canReview={Boolean(data?.canReview)} canManage={admin} onClose={() => setReviewing(null)} onSaved={() => query.refresh()} />}
      {sending && <SendToEarlier assignments={assignments.filter((entry) => !entry.archived)} onClose={() => setSending(false)} onSent={() => query.refresh()} />}
    </>
  );
}

/** Reminds the chosen applicants who haven't handed in (the service skips anyone it shouldn't remind, and says why). */
function RemindSelected({ items, onDone }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState(false);
  const waiting = items.filter((item) => !item.submission && !item.review);
  async function remind() {
    setBusy(true);
    try {
      const result = await commands.publicAssignmentCommand("publicAssignment.remind", { ids: waiting.map((item) => item.id) });
      if (!result.ok) { notify(message(result.error, "Couldn’t send the reminders.")); return; }
      const { reminded, skipped = [] } = result.data;
      notify(`${reminded} ${reminded === 1 ? "reminder" : "reminders"} on the way.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      await onDone();
    } finally { setBusy(false); }
  }
  return <Button variant="secondary" onClick={() => void remind()} disabled={busy || !waiting.length} title={waiting.length ? "Email a reminder with their link to the chosen applicants who haven’t handed in" : "Tick applicants who haven’t handed in yet"}><BellRing size={15} /> {busy ? "Reminding…" : `Remind${waiting.length ? ` (${waiting.length})` : ""}`}</Button>;
}

/** Applicants to an assignment's roles who applied before it went automatically (or while it was off): pick who gets it. */
function SendToEarlier({ assignments, onClose, onSent }) {
  const { commands, notify } = useDashboard();
  const [assignmentId, setAssignmentId] = useState(assignments[0]?.id || "");
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const eligible = useInternQuery("publicAssignment.eligible", { assignmentId }, { enabled: Boolean(assignmentId) });
  const rows = eligible.data?.items || [];
  const allPicked = rows.length > 0 && rows.every((row) => picked.has(row.applicationId));
  const chosen = assignments.find((entry) => entry.id === assignmentId);
  // When each applicant's clock starts depends on the chosen assignment's timer.
  const timing = chosen?.timer?.mode === "start"
    ? `Each has ${chosen.timer.startWithinDays || 3} ${Number(chosen.timer.startWithinDays) === 1 ? "day" : "days"} to press Start, then ${hoursLabel(chosen.timer.hours || 24)} to hand in.`
    : `Each gets their own deadline: ${hoursLabel(chosen?.timer?.hours || 24)} from the moment it’s sent.`;
  async function send() {
    setBusy(true);
    try {
      const ids = rows.filter((row) => picked.has(row.applicationId)).map((row) => row.applicationId);
      let sent = 0;
      const skipped = [];
      for (let start = 0; start < ids.length; start += 500) {
        const result = await commands.publicAssignmentCommand("publicAssignment.send", { assignmentId, applicationIds: ids.slice(start, start + 500) });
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
        <label className={common.field}>Assignment
          <select value={assignmentId} onChange={(event) => { setAssignmentId(event.target.value); setPicked(new Set()); }}>{assignments.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select>
        </label>
      )}
      <QueryStatus query={eligible} label="applicants" />
      {eligible.data && !rows.length && <p className={styles.nothing}>Everyone who applied to {chosen?.title ? `“${chosen.title}”’s roles` : "these roles"} already has it, or their application is closed.</p>}
      {rows.length > 0 && (
        <>
          <label className={own.pickAll}><input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((row) => row.applicationId)))} /> Choose all {rows.length}</label>
          <ul className={own.pickList}>
            {rows.map((row) => (
              <li key={row.applicationId}>
                <label>
                  <input type="checkbox" checked={picked.has(row.applicationId)} onChange={() => setPicked((set) => { const next = new Set(set); if (next.has(row.applicationId)) next.delete(row.applicationId); else next.add(row.applicationId); return next; })} />
                  <span><strong>{row.name}{row.test ? <em className={own.testTag}>Test</em> : null}</strong><small>{row.email} · {row.program} · {row.status} · applied {row.appliedOn}</small></span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className={offerStyles.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void send()} disabled={busy || !picked.size}><Send size={15} /> {busy ? "Sending…" : `Send to ${picked.size || ""} ${picked.size === 1 ? "applicant" : "applicants"}`.replace("  ", " ")}</Button>
      </div>
    </Modal>
  );
}
