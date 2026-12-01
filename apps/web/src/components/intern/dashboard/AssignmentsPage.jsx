"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Markdown from "react-markdown";
import { ArrowDownToLine, ArrowUpRight, BellRing, ClipboardList, ExternalLink, FilePenLine, Github, Globe, PlayCircle, Send, TimerReset } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, Modal, PageHeader, Panel, SearchBox, StatCards, StatusBadge, Tabs, exportCsv } from "./DashboardUI";
import { DELIVERY_HELP, DELIVERY_LABELS, DELIVERY_ORDER, DeliveryBadge } from "./DeliveryStatus";
import { ScheduleBadge, ScheduleBanner, ScheduleEntry, useScheduleView } from "./ScheduleSplit";
import { scheduleLabel, scheduleParams } from "@/lib/intern/schedule-split.mjs";
import common from "./pages.module.css";
import offerStyles from "./offers.module.css";
import styles from "./assignments.module.css";

const STATUSES = ["Not opened", "Opened", "Submitted", "Submitted late", "Missed", "Reviewed"];
const DECISIONS = ["Qualified", "Not qualified", "On hold"];
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");

/** "5h 20m left" / "3h overdue" */
function timeLeft(iso, now) {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return "";
  const abs = Math.abs(ms), h = Math.floor(abs / 3600_000), m = Math.floor((abs % 3600_000) / 60_000);
  const text = h >= 48 ? `${Math.round(h / 24)}d` : h ? `${h}h ${m}m` : `${m}m`;
  return ms >= 0 ? `${text} left` : `${text} overdue`;
}

/** Day-1 assignments are worked on as Full-time or Part-time (or All), chosen first, like Offers and Applications. */
export default function AssignmentsPage() {
  const { account } = useDashboard();
  const [view, chooseView] = useScheduleView();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  if (!isAdmin) return <div className={common.page}><PageHeader title="Assignments" description="Only admins can view Day-1 assignments." /></div>;
  if (!view) {
    return (
      <div className={common.page}>
        <ScheduleEntry
          title="Day-1 assignments"
          description="Choose which interns to work with: send the 24-hour assignment, follow hand-ins and review them."
          noun="interns"
          method="assessment.eligible"
          totalOf={(data) => data?.count}
          details={(data) => [
            ["accepted their offer", data.count],
            ["still need the assignment", data.pending],
            ["have it", (data.count || 0) - (data.pending || 0)],
          ]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <AssignmentsWorkspace key={view} view={view} chooseView={chooseView} />;
}

/** Every Day-1 assignment sent in one schedule view: who opened it, who handed in (on time or late), scores and decisions. */
function AssignmentsWorkspace({ view, chooseView }) {
  const { account } = useDashboard();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  const [status, setStatus] = useState("all");
  const [decision, setDecision] = useState("all");
  const [search, setSearch] = useState("");
  const term = useInternSearch(search).trim().toLowerCase();
  const [reviewing, setReviewing] = useState(null);
  const [editingBrief, setEditingBrief] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const query = useInternQuery("assessment.list", scheduleParams(view), { enabled: isAdmin });
  const eligible = useInternQuery("assessment.eligible", scheduleParams(view), { enabled: isAdmin });
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const data = query.data;
  const items = useMemo(() => (data?.items || []).filter((item) =>
    (status === "all" || item.status === status) &&
    (decision === "all" || item.review?.decision === decision) &&
    (!term || `${item.name} ${item.email} ${item.program}`.toLowerCase().includes(term)),
  ), [data, status, decision, term]);

  const counts = data?.counts || {};
  const submittedCount = (counts.Submitted || 0) + (counts["Submitted late"] || 0);
  const tabs = [{ id: "all", label: "All", count: data?.total || 0 }, ...STATUSES.map((value) => ({ id: value, label: value, count: counts[value] || 0 }))];
  const selected = reviewing ? (data?.items || []).find((item) => item.id === reviewing) : null;

  function exportRows() {
    const criteria = data?.criteria || [];
    exportCsv("olentra-day1-assignments.csv",
      ["Intern", "Email", "Program", "Status", "Sent", "Due", "Opened", "Submitted", "Late", "Video", "Live website", "GitHub", "Notes", ...criteria.map((c) => c.label), "Total", "Decision", "Review notes", "Reviewed by"],
      items.map((item) => [item.name, item.email, item.program, item.status, item.sentAt, item.dueAt, item.openedAt || "", item.submission?.submittedAt || "", item.submission?.late ? "Yes" : "", item.submission?.videoUrl || "", item.submission?.liveUrl || "", item.submission?.repoUrl || "", item.submission?.notes || "", ...criteria.map((c) => item.review?.scores?.[c.id] ?? ""), item.review?.total ?? "", item.review?.decision || "", item.review?.notes || "", item.review?.reviewerName || ""]));
  }

  return (
    <div className={common.page}>
      <ScheduleBanner view={view} noun="interns" onChoose={chooseView} />
      <PageHeader title={view === "all" ? "Day-1 assignments" : `${scheduleLabel(view)} Day-1 assignments`} description={`The 24-hour assignment for ${view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `}interns who accepted their offer: hand-ins, scores and decisions.`}>
        <AssignAll view={view} eligible={eligible} onSent={() => query.refresh()} />
        <RemindAssignments view={view} onSent={() => query.refresh()} />
        <ExtendAssignments view={view} onDone={() => query.refresh()} />
        <Button variant="secondary" onClick={() => setEditingBrief(true)}><FilePenLine size={16} /> Edit brief</Button>
        <Button variant="secondary" onClick={exportRows} disabled={!items.length}><ArrowDownToLine size={16} /> Export CSV</Button>
        <Link href={`/intern/dashboard/offers${view === "all" ? "" : `?schedule=${view}`}`} className={styles.headerLink} title="Offers → Accepted → Send Day-1 assignment lets you pick who gets it">Pick who gets it <ArrowUpRight size={13} /></Link>
      </PageHeader>
      <QueryStatus query={query} label="assignments" compact />
      <StatCards items={[
        { id: "sent", label: "Assignments sent", value: data ? data.total : "—", icon: "users", tone: "blue" },
        { id: "waiting", label: "Waiting for hand-in", value: data ? (counts["Not opened"] || 0) + (counts.Opened || 0) : "—", icon: "clock", tone: "purple" },
        { id: "submitted", label: "To review", value: data ? submittedCount : "—", icon: "check", tone: "green" },
        { id: "qualified", label: "Qualified", value: data ? data.decisions?.Qualified || 0 : "—", icon: "trophy", tone: "orange" },
      ]} />
      <Panel aria-busy={query.loading || query.refreshing}>
        <Tabs items={tabs} value={status} onChange={setStatus} label="Assignment status" />
        <div className={common.toolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, email or role…" />
          <div className={common.filters}>
            <select aria-label="Decision" className={offerStyles.select} value={decision} onChange={(event) => setDecision(event.target.value)}>
              <option value="all">All decisions</option>
              {DECISIONS.map((value) => <option key={value} value={value}>{value} ({data?.decisions?.[value] || 0})</option>)}
            </select>
          </div>
        </div>
        <QueryStatus query={query} label="assignments" />
        {data && !items.length ? (
          <EmptyState title={data.total ? "No assignments match" : "No assignments sent yet"} description={data.total ? "Try another status, decision or search." : "Click “Assign & email all” to give every intern who accepted their offer the assignment and email them."} />
        ) : (
          <div className={common.tableWrap}>
            <table className={common.table}>
              <thead>
                <tr>
                  <th>Intern</th>
                  <th>Status</th>
                  <th>Deadline</th>
                  <th>Hand-in</th>
                  <th>Score</th>
                  <th><span className={common.srOnly}>Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <Link className={common.personCell} href={`/intern/dashboard/applications/${item.applicationId}`}>
                        <Avatar person={{ name: item.name }} size={32} />
                        <span><strong>{item.name || "Intern"} {view === "all" && <ScheduleBadge schedule={item.scheduleId} />}</strong><small>{item.email}</small></span>
                      </Link>
                    </td>
                    <td>
                      <StatusBadge status={item.status} />
                      {item.review?.decision && <small className={styles.decision} data-decision={item.review.decision}>{item.review.decision}</small>}
                      {!item.openedAt && item.delivery && <DeliveryBadge delivery={item.delivery} empty="" />}
                    </td>
                    <td>
                      {when(item.dueAt)}
                      {!item.submission && item.status !== "Reviewed" && <small className={styles.timeLeft} data-overdue={Date.parse(item.dueAt) < now}>{timeLeft(item.dueAt, now)}</small>}
                      {item.extendedAt && <small className={styles.muted}>Extended</small>}
                    </td>
                    <td>
                      {item.submission ? (
                        <div className={styles.links}>
                          <a href={item.submission.videoUrl} target="_blank" rel="noopener noreferrer" title="Video"><PlayCircle size={15} /> Video</a>
                          <a href={item.submission.liveUrl} target="_blank" rel="noopener noreferrer" title="Live website"><Globe size={15} /> Site</a>
                          <a href={item.submission.repoUrl} target="_blank" rel="noopener noreferrer" title="GitHub repository"><Github size={15} /> Repo</a>
                          <small className={styles.muted}>{when(item.submission.submittedAt)}{item.submission.late ? " · late" : ""}{item.submission.version > 1 ? ` · v${item.submission.version}` : ""}</small>
                        </div>
                      ) : <span className={styles.muted}>{item.openedAt ? `Opened ${when(item.openedAt)}` : "Not opened yet"}</span>}
                    </td>
                    <td>{item.review ? <strong>{item.review.total}/{item.review.max}</strong> : <span className={styles.muted}>—</span>}</td>
                    <td>
                      <Button variant={item.submission && !item.review ? "primary" : "secondary"} onClick={() => setReviewing(item.id)}>
                        <ClipboardList size={14} /> {item.review ? "View review" : item.submission ? "Review" : "Open"}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {selected && <ReviewDialog item={selected} criteria={data?.criteria || []} onClose={() => setReviewing(null)} onSaved={() => query.refresh()} now={now} />}
      {editingBrief && <BriefDialog onClose={() => setEditingBrief(false)} />}
    </div>
  );
}

/** Server limit per request; larger batches go in several requests. */
const SEND_CHUNK = 500;

/**
 * One click: every intern with an accepted offer who doesn't have the assignment yet gets it,
 * with their own 24-hour deadline, and the "Day-1 assignment" email is queued for each.
 */
function AssignAll({ view, eligible, onSent }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState(false);
  const pending = (eligible.data?.items || []).filter((item) => !item.sentAt);
  const group = view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `;
  async function send() {
    if (busy || !pending.length) return;
    setBusy(true);
    let sent = 0, dueAt = null;
    const skipped = [];
    try {
      const ids = pending.map((item) => item.applicationId);
      for (let start = 0; start < ids.length; start += SEND_CHUNK) {
        const result = await commands.sendAssessments({ ...scheduleParams(view), applicationIds: ids.slice(start, start + SEND_CHUNK) });
        if (!result.ok) { notify(`${typeof result.error === "string" ? result.error : "Couldn’t send the assignment."}${sent ? ` ${sent} sent before it stopped.` : ""}`); return; }
        sent += result.data.sent || 0;
        dueAt = result.data.dueAt || dueAt;
        skipped.push(...(result.data.skipped || []));
      }
      notify(`Day-1 assignment given to ${sent} ${group}${sent === 1 ? "intern" : "interns"}${dueAt ? `, due ${when(dueAt)}` : ""}. The emails are going out now.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
    } finally {
      setBusy(false);
      await Promise.all([eligible.refresh(), onSent()]);
    }
  }
  if (!eligible.data) return <Button disabled><Send size={16} /> Assign & email all</Button>;
  return (
    <Button onClick={() => void send()} disabled={busy || !pending.length} title={pending.length ? `Give the Day-1 assignment to all ${pending.length} ${group}interns who accepted their offer and don’t have it yet, and email each one. Each gets 24 hours from now.` : `Every ${group}intern who accepted an offer already has the assignment.`}>
      <Send size={16} /> {busy ? "Sending…" : pending.length ? `Assign & email all ${group}(${pending.length})` : `All ${group}interns have it`}
    </Button>
  );
}

/** Score six criteria 1–5 and decide; or extend / reopen. */
function ReviewDialog({ item, criteria, onClose, onSaved, now }) {
  const { commands, notify } = useDashboard();
  const [scores, setScores] = useState(() => ({ ...(item.review?.scores || {}) }));
  const [notes, setNotes] = useState(item.review?.notes || "");
  const [decision, setDecision] = useState(item.review?.decision || "");
  const [busy, setBusy] = useState(false);
  const [emailExtension, setEmailExtension] = useState(true);
  const reviewed = Boolean(item.review);
  const total = criteria.reduce((sum, c) => sum + (Number(scores[c.id]) || 0), 0);
  const complete = criteria.every((c) => scores[c.id]) && decision;

  async function run(action, success) {
    setBusy(true);
    try {
      const result = await action();
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t save that."); return; }
      notify(success);
      await onSaved();
      onClose();
    } finally { setBusy(false); }
  }
  const save = () => run(() => commands.reviewAssessment({ id: item.id, scores, notes, decision }), `${item.name || "Intern"} marked ${decision}.`);
  const extend = (hours) => run(() => commands.extendAssessment(item.id, hours, emailExtension), `Deadline extended by ${hours} hours.${item.submission ? " They can update their hand-in until then." : ""}${emailExtension ? " We’re emailing them the new deadline." : ""}`);
  const reopen = () => run(() => commands.reopenAssessment(item.id), "Review reopened.");

  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`Day-1 assignment: ${item.name || item.email}`} description={`${item.status} · sent ${when(item.sentAt)} · due ${when(item.dueAt)}${item.submission ? "" : ` (${timeLeft(item.dueAt, now)})`}`} className={styles.reviewModal}>
      {item.submission ? (
        <div className={styles.deliverables}>
          <a href={item.submission.videoUrl} target="_blank" rel="noopener noreferrer"><PlayCircle size={18} /><span><strong>Video walkthrough</strong><small>{item.submission.videoUrl}</small></span><ExternalLink size={14} /></a>
          <a href={item.submission.liveUrl} target="_blank" rel="noopener noreferrer"><Globe size={18} /><span><strong>Live website</strong><small>{item.submission.liveUrl}</small></span><ExternalLink size={14} /></a>
          <a href={item.submission.repoUrl} target="_blank" rel="noopener noreferrer"><Github size={18} /><span><strong>GitHub repository</strong><small>{item.submission.repoUrl}</small></span><ExternalLink size={14} /></a>
          {item.submission.notes && <p className={styles.internNotes}><strong>Intern’s notes:</strong> {item.submission.notes}</p>}
          <small className={styles.muted}>Handed in {when(item.submission.submittedAt)}{item.submission.late ? " · after the deadline" : ""}{item.submission.version > 1 ? ` · updated ${item.submission.version - 1} time${item.submission.version > 2 ? "s" : ""}` : ""}</small>
        </div>
      ) : (
        <p className={styles.nothing}>Nothing handed in yet{item.openedAt ? ` (opened ${when(item.openedAt)})` : " (not opened yet)"}. You can give more time, or record “Not qualified”.</p>
      )}
      <fieldset className={styles.scorecard} disabled={busy || reviewed}>
        <legend>Scorecard <span>{total}/{criteria.length * 5}</span></legend>
        {criteria.map((criterion) => (
          <div key={criterion.id} className={styles.criterion}>
            <span>{criterion.label}</span>
            <div role="radiogroup" aria-label={criterion.label}>
              {[1, 2, 3, 4, 5].map((value) => (
                <button type="button" key={value} role="radio" aria-checked={Number(scores[criterion.id]) === value} data-on={Number(scores[criterion.id]) >= value} onClick={() => setScores((current) => ({ ...current, [criterion.id]: value }))}>{value}</button>
              ))}
            </div>
          </div>
        ))}
        <label className={styles.notesField}>Review notes (only staff see these)
          <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} maxLength={5000} placeholder="Strengths, gaps, anything for team allocation…" />
        </label>
        <div className={styles.decisions} role="radiogroup" aria-label="Decision">
          {DECISIONS.map((value) => (
            <button type="button" key={value} role="radio" aria-checked={decision === value} data-decision={value} data-on={decision === value} onClick={() => setDecision(value)}>{value}</button>
          ))}
        </div>
      </fieldset>
      {reviewed && <p className={styles.muted}>Reviewed by {item.review.reviewerName || "an admin"} on {when(item.review.reviewedAt)}. Reopen to change it.</p>}
      <div className={offerStyles.reminderActions}>
        {!reviewed && (
          <span className={styles.extend}>
            More time: {[12, 24, 48].map((hours) => <Button key={hours} variant="ghost" disabled={busy} onClick={() => void extend(hours)}>+{hours}h</Button>)}
            <label className={styles.extendEmail}><input type="checkbox" checked={emailExtension} onChange={(event) => setEmailExtension(event.target.checked)} disabled={busy} /> Email them</label>
          </span>
        )}
        <Button variant="ghost" onClick={onClose} disabled={busy}>Close</Button>
        {reviewed
          ? <Button variant="secondary" onClick={() => void reopen()} disabled={busy}>Reopen review</Button>
          : <Button onClick={() => void save()} disabled={busy || !complete}>{busy ? "Saving…" : decision ? `Save: ${decision}` : "Choose a decision"}</Button>}
      </div>
    </Modal>
  );
}

/** Edit the brief new assignments are sent with. Already-sent assignments keep the text they were sent. */
function BriefDialog({ onClose }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("assessment.brief.get", {});
  const [title, setTitle] = useState(null);
  const [brief, setBrief] = useState(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const loaded = query.data;
  const currentTitle = title ?? loaded?.title ?? "";
  const currentBrief = brief ?? loaded?.brief ?? "";
  async function save(reset = false) {
    setBusy(true);
    try {
      const result = await commands.saveAssessmentBrief(reset ? { reset: true } : { title: currentTitle, brief: currentBrief });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t save the brief."); return; }
      notify(reset ? "Brief reset to the default." : "Brief saved. New assignments will use it.");
      await query.refresh();
      setTitle(null); setBrief(null);
      if (!reset) onClose();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Day-1 assignment brief" description="What interns see in their portal. Uses Markdown (## headings, **bold**, - lists). Assignments already sent keep the brief they were sent with." className={styles.reviewModal}>
      <QueryStatus query={query} label="brief" />
      {loaded && (
        <div className={styles.briefEditor}>
          <label>Title<input value={currentTitle} maxLength={160} onChange={(event) => setTitle(event.target.value)} /></label>
          <div className={styles.briefTabs}>
            <Button variant={preview ? "ghost" : "secondary"} onClick={() => setPreview(false)}>Edit</Button>
            <Button variant={preview ? "secondary" : "ghost"} onClick={() => setPreview(true)}>Preview</Button>
          </div>
          {preview
            ? <div className={styles.briefPreview}><h2>{currentTitle}</h2><Markdown>{currentBrief}</Markdown></div>
            : <textarea value={currentBrief} rows={18} maxLength={20000} onChange={(event) => setBrief(event.target.value)} />}
          <div className={offerStyles.reminderActions}>
            {loaded.customized && <Button variant="ghost" onClick={() => void save(true)} disabled={busy}>Reset to default</Button>}
            <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button onClick={() => void save()} disabled={busy || !currentTitle.trim() || !currentBrief.trim()}>{busy ? "Saving…" : "Save brief"}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

const REMIND_SHOW = [
  { id: "all", label: "Everyone not handed in" },
  { id: "Not opened", label: "Not opened yet" },
  { id: "Opened", label: "Opened, not handed in" },
];
const REMINDER_HELP = { ...DELIVERY_HELP, skipped: "Not sent because they handed in, or the deadline passed, before it went out." };

/**
 * "Send reminder": everyone who hasn't handed in their Day-1 assignment, all ticked. Filter to
 * those who haven't opened it, or opened but not handed in; untick anyone; one click sends the
 * "Day-1 assignment reminder" email. At most one manual reminder per intern per hour.
 */
function RemindAssignments({ view, onSent }) {
  const { commands, notify } = useDashboard();
  const listing = useInternQuery("assessment.remindable", scheduleParams(view));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState("all");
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
  const shown = items.filter((item) => (show === "all" || item.status === show) && (!term || `${item.name} ${item.email}`.toLowerCase().includes(term)));
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const pending = items.filter(pickable);
  const picked = pending.filter((item) => chosen.has(item.applicationId));
  const count = (status) => items.filter((item) => status === "all" || item.status === status).length;

  function openDialog() {
    setChosen(new Set(pending.map((item) => item.applicationId)));
    setSearch("");
    setShow("all");
    setOpen(true);
  }
  function choose(next) {
    // Switching the filter ticks exactly who's shown, so one click reminds that group.
    setShow(next);
    setChosen(new Set(pending.filter((item) => next === "all" || item.status === next).map((item) => item.applicationId)));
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
      const result = await commands.remindAssessments({ ...scheduleParams(view), applicationIds: picked.map((item) => item.applicationId) });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t send the reminders."); return; }
      const { reminded = 0, skipped = [] } = result.data || {};
      notify(`Reminder sent to ${reminded} ${reminded === 1 ? "intern" : "interns"}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""} Delivery status appears in the list within a minute.`);
      setChosen(new Set());
      await Promise.all([listing.refresh(), onSent?.()]);
    } finally { setBusy(false); }
  }
  const sending = picked.length;
  return (
    <>
      <Button variant="secondary" onClick={openDialog} disabled={!listing.data || !items.length} title="Remind interns who haven’t handed in their Day-1 assignment">
        <BellRing size={16} /> Send reminder{listing.data ? ` (${pending.length})` : ""}
      </Button>
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Remind interns about the Day-1 assignment" description="Everyone who hasn’t handed in yet. Ticked interns get the “Day-1 assignment reminder” email with their deadline and a button to open the assignment. You can edit that email in Settings → Automated emails. Anyone past their deadline needs more time first.">
        <div className={offerStyles.reminderToolbar}>
          <label className={offerStyles.extendDays}>
            Show
            <select className={offerStyles.select} value={show} onChange={(event) => choose(event.target.value)} disabled={busy}>
              {REMIND_SHOW.map((option) => <option key={option.id} value={option.id}>{option.label} ({count(option.id)})</option>)}
            </select>
          </label>
        </div>
        <div className={offerStyles.deliverySummary} role="status">
          <span>Latest reminders:</span>
          {DELIVERY_ORDER.filter((value) => deliveryCounts[value]).map((value) => <span key={value} className={offerStyles.delivery} data-status={value}>{deliveryCounts[value]} {DELIVERY_LABELS[value].toLowerCase()}</span>)}
          {!Object.keys(deliveryCounts).length && <span>none sent yet</span>}
          <Button variant="ghost" onClick={() => void listing.refresh()} disabled={listing.refreshing}>{listing.refreshing ? "Refreshing…" : "Refresh"}</Button>
        </div>
        <div className={offerStyles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={offerStyles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length || busy} onChange={toggleShown} /> Select all{term || show !== "all" ? " shown" : ""} ({shownPickable.length})
          </label>
        </div>
        <ul className={offerStyles.reminderList}>
          {shown.map((item) => {
            const disabled = !pickable(item);
            return (
              <li key={item.applicationId} data-disabled={disabled}>
                <label>
                  <input type="checkbox" checked={!disabled && chosen.has(item.applicationId)} disabled={disabled || busy} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email} <StatusBadge status={item.status} /> {view === "all" && <ScheduleBadge schedule={item.scheduleId} />}</strong>
                    <small>{item.email} · due {when(item.dueAt)}{item.lastReminderAt ? ` · last reminded ${when(item.lastReminderAt)}` : ""}</small>
                    {item.blocked && <small className={offerStyles.deadlineChange}>{item.blocked}</small>}
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty="Not reminded" help={REMINDER_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={offerStyles.reminderEmpty}>{term ? `No one matches “${search}”.` : "Everyone here has handed in."}</li>}
        </ul>
        <div className={offerStyles.reminderActions}>
          <span className={offerStyles.reminderNote}>{picked.length} of {pending.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !sending}><BellRing size={15} /> {busy ? "Sending…" : `Send ${sending} ${sending === 1 ? "reminder" : "reminders"}`}</Button>
        </div>
      </Modal>
    </>
  );
}

const EXTEND_SHOW = [
  { id: "all", label: "Everyone not reviewed yet", match: () => true },
  { id: "pending", label: "Not handed in", match: (item) => !item.submittedAt },
  { id: "missed", label: "Deadline passed, not handed in", match: (item) => item.status === "Missed" },
  { id: "handedIn", label: "Handed in (can update until reviewed)", match: (item) => Boolean(item.submittedAt) },
];
const EXTENDED_HELP = { ...DELIVERY_HELP, skipped: "Not sent because the deadline changed again, or the application closed, before it went out." };

/** The deadline each intern would get: the later of their current deadline and now, plus the extra hours. */
function newDeadline(dueAt, hours, now) {
  const current = Date.parse(dueAt);
  return new Date(Math.max(Number.isFinite(current) ? current : now, now) + hours * 3600_000).toISOString();
}

/**
 * "Give more time": everyone whose assignment isn't reviewed yet, all ticked: not handed in (missed
 * deadlines included) and handed in (they can update their links until the new deadline). Pick
 * +12h / +24h / +48h, filter to a group or untick anyone, and optionally email the new deadline.
 */
function ExtendAssignments({ view, onDone }) {
  const { commands, notify } = useDashboard();
  const listing = useInternQuery("assessment.extendable", scheduleParams(view));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState("all");
  const [hours, setHours] = useState(24);
  const [emailThem, setEmailThem] = useState(true);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const items = listing.data?.items || [];
  const filter = EXTEND_SHOW.find((option) => option.id === show) || EXTEND_SHOW[0];
  const term = search.trim().toLowerCase();
  const shown = items.filter((item) => filter.match(item) && (!term || `${item.name} ${item.email}`.toLowerCase().includes(term)));
  const allShownChosen = shown.length > 0 && shown.every((item) => chosen.has(item.applicationId));
  const picked = items.filter((item) => chosen.has(item.applicationId));
  const deliveryCounts = items.reduce((totals, item) => { if (item.delivery) totals[item.delivery.status] = (totals[item.delivery.status] || 0) + 1; return totals; }, {});
  const inFlight = Boolean(deliveryCounts.queued || deliveryCounts.retrying);
  const { refresh } = listing;
  useEffect(() => {
    if (!open) return undefined;
    const timer = setInterval(() => { setNow(Date.now()); if (inFlight) void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [open, inFlight, refresh]);

  function openDialog() {
    setChosen(new Set(items.map((item) => item.applicationId)));
    setSearch(""); setShow("all"); setHours(24); setEmailThem(true); setNow(Date.now()); setOpen(true);
  }
  function choose(next) {
    const option = EXTEND_SHOW.find((entry) => entry.id === next) || EXTEND_SHOW[0];
    setShow(next);
    setChosen(new Set(items.filter(option.match).map((item) => item.applicationId)));
  }
  function toggle(id) {
    setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleShown() {
    setChosen((current) => {
      const next = new Set(current);
      for (const item of shown) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
      return next;
    });
  }
  async function send() {
    setBusy(true);
    try {
      const result = await commands.extendAssessments({ applicationIds: picked.map((item) => item.applicationId), hours, notify: emailThem });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t give more time."); return; }
      const { extended = 0, handedIn = 0, skipped = [] } = result.data || {};
      notify(`Gave ${extended} ${extended === 1 ? "intern" : "interns"} ${hours} more hours${handedIn ? ` (${handedIn} already handed in and can now update)` : ""}.${emailThem && extended ? " The emails with their new deadline are going out now." : ""}${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      setChosen(new Set());
      await Promise.all([listing.refresh(), onDone?.()]);
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button variant="secondary" onClick={openDialog} disabled={!listing.data || !items.length} title="Extend the Day-1 assignment deadline for interns whose assignment isn’t reviewed yet">
        <TimerReset size={16} /> Give more time{listing.data ? ` (${items.length})` : ""}
      </Button>
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Give more time on the Day-1 assignment" description="Everyone whose assignment isn’t reviewed yet: those who haven’t handed in (including anyone past their deadline) and those who have, who can then update their links until the new deadline. Each new deadline is the later of the current deadline and now, plus the hours you choose. Interns see a banner and a notification in their portal.">
        <div className={offerStyles.reminderToolbar}>
          <label className={offerStyles.extendDays}>
            Show
            <select className={offerStyles.select} value={show} onChange={(event) => choose(event.target.value)} disabled={busy}>
              {EXTEND_SHOW.map((option) => <option key={option.id} value={option.id}>{option.label} ({items.filter(option.match).length})</option>)}
            </select>
          </label>
          <div className={styles.hoursChoice} role="radiogroup" aria-label="Extra time">
            {(listing.data?.hours || [12, 24, 48]).map((value) => (
              <button type="button" key={value} role="radio" aria-checked={hours === value} data-on={hours === value} onClick={() => setHours(value)} disabled={busy}>+{value}h</button>
            ))}
          </div>
          <label className={offerStyles.checkRow}>
            <input type="checkbox" checked={emailThem} onChange={(event) => setEmailThem(event.target.checked)} disabled={busy} /> Email them the new deadline
          </label>
        </div>
        <div className={offerStyles.deliverySummary} role="status">
          <span>Latest “extended” emails:</span>
          {DELIVERY_ORDER.filter((value) => deliveryCounts[value]).map((value) => <span key={value} className={offerStyles.delivery} data-status={value}>{deliveryCounts[value]} {DELIVERY_LABELS[value].toLowerCase()}</span>)}
          {!Object.keys(deliveryCounts).length && <span>none sent yet</span>}
        </div>
        <div className={offerStyles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={offerStyles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shown.length || busy} onChange={toggleShown} /> Select all{term || show !== "all" ? " shown" : ""} ({shown.length})
          </label>
        </div>
        <ul className={offerStyles.reminderList}>
          {shown.map((item) => (
            <li key={item.applicationId}>
              <label>
                <input type="checkbox" checked={chosen.has(item.applicationId)} disabled={busy} onChange={() => toggle(item.applicationId)} />
                <span>
                  <strong>{item.name || item.email} <StatusBadge status={item.status} /> {view === "all" && <ScheduleBadge schedule={item.scheduleId} />}</strong>
                  <small>{item.email} · due {when(item.dueAt)} ({timeLeft(item.dueAt, now)}){item.submittedAt ? ` · handed in ${when(item.submittedAt)}` : ""}{item.extendedAt ? " · extended before" : ""}</small>
                  {chosen.has(item.applicationId) && <small className={offerStyles.deadlineChange}>New deadline: {when(newDeadline(item.dueAt, hours, now))}</small>}
                </span>
                <DeliveryBadge delivery={item.delivery} empty="Not extended" help={EXTENDED_HELP} />
              </label>
            </li>
          ))}
          {!shown.length && <li className={offerStyles.reminderEmpty}>{term ? `No one matches “${search}”.` : "No one in this group."}</li>}
        </ul>
        <div className={offerStyles.reminderActions}>
          <span className={offerStyles.reminderNote}>{picked.length} of {items.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !picked.length}><TimerReset size={15} /> {busy ? "Saving…" : `Give ${picked.length} ${picked.length === 1 ? "intern" : "interns"} +${hours}h`}</Button>
        </div>
      </Modal>
    </>
  );
}
