"use client";

import { useState } from "react";
import { BellRing, ChevronDown, Send, TimerReset } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, Modal, SearchBox, StatusBadge } from "../DashboardUI";
import { DELIVERY_HELP, DeliveryBadge } from "../DeliveryStatus";
import { ScheduleBadge, useScope } from "../ScheduleSplit";
import { DeliverySummary, FollowUpCard, useChecklist, usePollWhileSending } from "../offers/OfferFollowUps";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import { deliveryTally, searchItems } from "@/lib/intern/offers-model.mjs";
import { timeLeft } from "@/lib/intern/assignments-model.mjs";
import { IconButton, useNow } from "../kit";
import legacy from "../offers.module.css";
import styles from "./assignments-workspace.module.css";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
/** Server limit per request; larger batches go in several requests. */
const SEND_CHUNK = 500;

/**
 * Giving the assignment, reminding and giving more time, as one strip of cards with live counts.
 * The calls, dialogs and rules are the same as before the redesign.
 */
export default function AssignmentFollowUps({ view, eligible, failedSends = 0, open, onToggle, onChanged }) {
  const group = view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `;
  return (
    <section className={styles.followUps} aria-labelledby="assignment-follow-ups-title">
      <div className={styles.sectionHead}>
        <div>
          <h2 id="assignment-follow-ups-title" className={styles.sectionTitle}>Follow-ups</h2>
          <p className={styles.sectionNote}>For {group || "all "}interns. Reminders and more time open a checklist first.</p>
        </div>
        <IconButton label={open ? "Hide follow-ups" : "Show follow-ups"} icon={ChevronDown} aria-expanded={open} aria-controls="assignment-follow-ups" className={styles.collapse} data-open={open || undefined} onClick={onToggle} />
      </div>
      <div id="assignment-follow-ups" className={styles.followGrid} hidden={!open}>
        <AssignAll view={view} eligible={eligible} failedSends={failedSends} onSent={onChanged} />
        <RemindAssignments view={view} onSent={onChanged} />
        <ExtendAssignments view={view} onDone={onChanged} />
      </div>
    </section>
  );
}

/**
 * One click, as before: every intern with an accepted offer who doesn't have the assignment yet gets
 * it, with their own 24-hour deadline, and the "Day-1 assignment" email is queued for each.
 */
function AssignAll({ view, eligible, failedSends, onSent }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState(false);
  const items = eligible.data?.items || [];
  const pending = items.filter((item) => !item.sentAt);
  const group = view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `;
  async function send() {
    // Only fresh data: never a list from before a refresh or another scope.
    if (busy || !eligible.data || !pending.length) return;
    setBusy(true);
    let sent = 0, dueAt = null;
    const skipped = [];
    try {
      const ids = pending.map((item) => item.applicationId);
      for (let start = 0; start < ids.length; start += SEND_CHUNK) {
        const result = await commands.sendAssessments({ ...scoped, applicationIds: ids.slice(start, start + SEND_CHUNK) });
        if (!result.ok) { notify(`${typeof result.error === "string" ? result.error : "Couldn’t send the assignment."}${sent ? ` ${sent} sent before it stopped.` : ""}`); return; }
        sent += result.data.sent || 0;
        dueAt = result.data.dueAt || dueAt;
        skipped.push(...(result.data.skipped || []));
      }
      notify(`Day-1 assignment given to ${sent} ${group}${sent === 1 ? "intern" : "interns"}${dueAt ? `, due ${when(dueAt)}` : ""}. The emails are going out now.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
    } finally {
      setBusy(false);
      await Promise.all([eligible.refresh(), onSent?.()]);
    }
  }
  return (
    <FollowUpCard stage="Accepted offers" icon={Send} tone="blue" title="Give the assignment" loading={!eligible.data && !eligible.error} error={eligible.error && !eligible.data} onRetry={eligible.refresh}
      count={pending.length} total={pending.length} countLabel="don’t have it yet" detail={items.length - pending.length ? `${items.length - pending.length} already have it` : null} failed={failedSends}
      description={`Each gets 24 hours from now and the “Day-1 assignment” email. One click sends to everyone listed.`}
      action={busy ? "Sending…" : `Assign & email ${pending.length}`} idleAction={`All ${group}interns have it`} busy={busy} onOpen={() => void send()} />
  );
}

const REMIND_SHOW = [
  { id: "all", label: "Everyone not handed in" },
  { id: "Not opened", label: "Not opened yet" },
  { id: "Opened", label: "Opened, not handed in" },
];
const REMINDER_HELP = { ...DELIVERY_HELP, skipped: "Not sent because they handed in, or the deadline passed, before it went out." };

/**
 * "Send reminder": everyone who hasn't handed in, all ticked. Filter to those who haven't opened it,
 * or opened but not handed in; untick anyone; one click sends the "Day-1 assignment reminder" email.
 * At most one manual reminder per intern per hour.
 */
function RemindAssignments({ view, onSent }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { commands, notify } = useDashboard();
  const listing = useInternQuery("assessment.remindable", scoped);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState("all");
  const [search, setSearch] = useState("");
  const pickable = (item) => !item.blocked;
  const { chosen, setChosen, toggle, toggleShown, reset } = useChecklist(pickable);
  const items = listing.data?.items || [];
  const { counts: deliveryCounts, inFlight } = deliveryTally(items);
  usePollWhileSending(open, inFlight, listing.refresh);
  const term = search.trim().toLowerCase();
  const shown = searchItems(items, term).filter((item) => show === "all" || item.status === show);
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const pending = items.filter(pickable);
  const picked = pending.filter((item) => chosen.has(item.applicationId));
  const count = (status) => items.filter((item) => status === "all" || item.status === status).length;

  function openDialog() { reset(items); setSearch(""); setShow("all"); setOpen(true); }
  function choose(next) {
    // Switching the filter ticks exactly who's shown, so one click reminds that group.
    setShow(next);
    setChosen(new Set(pending.filter((item) => next === "all" || item.status === next).map((item) => item.applicationId)));
  }
  async function send() {
    if (!listing.data || !picked.length) return;
    setBusy(true);
    try {
      const result = await commands.remindAssessments({ ...scoped, applicationIds: picked.map((item) => item.applicationId) });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t send the reminders."); return; }
      const { reminded = 0, skipped = [] } = result.data || {};
      notify(`Reminder sent to ${reminded} ${reminded === 1 ? "intern" : "interns"}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""} Delivery status appears in the list within a minute.`);
      setChosen(new Set());
      await Promise.all([listing.refresh(), onSent?.()]);
    } finally { setBusy(false); }
  }
  const sending = picked.length;
  const blocked = items.length - pending.length;
  return (
    <>
      <FollowUpCard stage="Not handed in" icon={BellRing} tone="purple" title="Send a reminder" loading={!listing.data && !listing.error} error={listing.error && !listing.data} onRetry={listing.refresh}
        count={pending.length} total={items.length} countLabel="can be reminded" detail={blocked ? `${blocked} can’t be yet (reminded in the last hour, or past the deadline)` : null} failed={deliveryCounts.failed || 0}
        description="Email interns who haven’t handed in, with their deadline and a button to the assignment." action="Choose who to remind" onOpen={openDialog} />
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Remind interns about the Day-1 assignment" description="Everyone who hasn’t handed in yet. Ticked interns get the “Day-1 assignment reminder” email with their deadline and a button to open the assignment. You can edit that email in Settings → Automated emails. Anyone past their deadline needs more time first.">
        <div className={legacy.reminderToolbar}>
          <label className={legacy.extendDays}>
            Show
            <select className={legacy.select} value={show} onChange={(event) => choose(event.target.value)} disabled={busy}>
              {REMIND_SHOW.map((option) => <option key={option.id} value={option.id}>{option.label} ({count(option.id)})</option>)}
            </select>
          </label>
        </div>
        <DeliverySummary label="Latest reminders:" counts={deliveryCounts} query={listing} />
        <div className={legacy.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={legacy.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length || busy} onChange={() => toggleShown(shownPickable, allShownChosen)} /> Select all{term || show !== "all" ? " shown" : ""} ({shownPickable.length})
          </label>
        </div>
        <ul className={legacy.reminderList}>
          {shown.map((item) => {
            const disabled = !pickable(item);
            return (
              <li key={item.applicationId} data-disabled={disabled}>
                <label>
                  <input type="checkbox" checked={!disabled && chosen.has(item.applicationId)} disabled={disabled || busy} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email} <StatusBadge status={item.status} /> {view === "all" && <ScheduleBadge schedule={item.scheduleId} />}</strong>
                    <small>{item.email} · due {when(item.dueAt)}{item.lastReminderAt ? ` · last reminded ${when(item.lastReminderAt)}` : ""}</small>
                    {item.blocked && <small className={legacy.deadlineChange}>{item.blocked}</small>}
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty="Not reminded" help={REMINDER_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={legacy.reminderEmpty}>{term ? `No one matches “${search}”.` : "Everyone here has handed in."}</li>}
        </ul>
        <div className={legacy.reminderActions}>
          <span className={legacy.reminderNote}>{picked.length} of {pending.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !sending || !listing.data}><BellRing size={15} /> {busy ? "Sending…" : `Send ${sending} ${sending === 1 ? "reminder" : "reminders"}`}</Button>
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
 * deadlines included) and handed in (they can update their hand-in until the new deadline). Pick
 * +12h / +24h / +48h, filter to a group or untick anyone, and optionally email the new deadline.
 */
function ExtendAssignments({ view, onDone }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { commands, notify } = useDashboard();
  const listing = useInternQuery("assessment.extendable", scoped);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState("all");
  const [hours, setHours] = useState(24);
  const [emailThem, setEmailThem] = useState(true);
  const [search, setSearch] = useState("");
  const { chosen, setChosen, toggle, toggleShown, reset } = useChecklist(() => true);
  const now = useNow(open ? 5000 : 60_000);
  const items = listing.data?.items || [];
  const filter = EXTEND_SHOW.find((option) => option.id === show) || EXTEND_SHOW[0];
  const term = search.trim().toLowerCase();
  const shown = searchItems(items, term).filter(filter.match);
  const allShownChosen = shown.length > 0 && shown.every((item) => chosen.has(item.applicationId));
  // Only people still on the list: a refresh can drop someone who was ticked.
  const picked = items.filter((item) => chosen.has(item.applicationId));
  const { counts: deliveryCounts, inFlight } = deliveryTally(items);
  usePollWhileSending(open, inFlight, listing.refresh);

  function openDialog() { reset(items); setSearch(""); setShow("all"); setHours(24); setEmailThem(true); setOpen(true); }
  function choose(next) {
    const option = EXTEND_SHOW.find((entry) => entry.id === next) || EXTEND_SHOW[0];
    setShow(next);
    setChosen(new Set(items.filter(option.match).map((item) => item.applicationId)));
  }
  async function send() {
    if (!listing.data || !picked.length) return;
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
  const missed = items.filter((item) => item.status === "Missed").length;
  return (
    <>
      <FollowUpCard stage="Not reviewed yet" icon={TimerReset} tone="warning" title="Give more time" loading={!listing.data && !listing.error} error={listing.error && !listing.data} onRetry={listing.refresh}
        count={items.length} countLabel="can get more time" detail={missed ? `${missed} past the deadline` : null} failed={deliveryCounts.failed || 0}
        description="Move deadlines by 12, 24 or 48 hours; anyone who handed in can update until it’s reviewed." action="Choose who gets time" onOpen={openDialog} />
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Give more time on the Day-1 assignment" description="Everyone whose assignment isn’t reviewed yet: those who haven’t handed in (including anyone past their deadline) and those who have, who can then update their hand-in until the new deadline. Each new deadline is the later of the current deadline and now, plus the hours you choose. Interns see a banner and a notification in their portal.">
        <div className={legacy.reminderToolbar}>
          <label className={legacy.extendDays}>
            Show
            <select className={legacy.select} value={show} onChange={(event) => choose(event.target.value)} disabled={busy}>
              {EXTEND_SHOW.map((option) => <option key={option.id} value={option.id}>{option.label} ({items.filter(option.match).length})</option>)}
            </select>
          </label>
          <div className={styles.hoursChoice} role="radiogroup" aria-label="Extra time">
            {(listing.data?.hours || [12, 24, 48]).map((value) => (
              <button type="button" key={value} role="radio" aria-checked={hours === value} data-on={hours === value} onClick={() => setHours(value)} disabled={busy}>+{value}h</button>
            ))}
          </div>
          <label className={legacy.checkRow}>
            <input type="checkbox" checked={emailThem} onChange={(event) => setEmailThem(event.target.checked)} disabled={busy} /> Email them the new deadline
          </label>
        </div>
        <DeliverySummary label="Latest “extended” emails:" counts={deliveryCounts} query={null} />
        <div className={legacy.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={legacy.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shown.length || busy} onChange={() => toggleShown(shown, allShownChosen)} /> Select all{term || show !== "all" ? " shown" : ""} ({shown.length})
          </label>
        </div>
        <ul className={legacy.reminderList}>
          {shown.map((item) => (
            <li key={item.applicationId}>
              <label>
                <input type="checkbox" checked={chosen.has(item.applicationId)} disabled={busy} onChange={() => toggle(item.applicationId)} />
                <span>
                  <strong>{item.name || item.email} <StatusBadge status={item.status} /> {view === "all" && <ScheduleBadge schedule={item.scheduleId} />}</strong>
                  <small>{item.email} · due {when(item.dueAt)} ({timeLeft(item.dueAt, now)}){item.submittedAt ? ` · handed in ${when(item.submittedAt)}` : ""}{item.extendedAt ? " · extended before" : ""}</small>
                  {chosen.has(item.applicationId) && <small className={legacy.deadlineChange}>New deadline: {when(newDeadline(item.dueAt, hours, now))}</small>}
                </span>
                <DeliveryBadge delivery={item.delivery} empty="Not extended" help={EXTENDED_HELP} />
              </label>
            </li>
          ))}
          {!shown.length && <li className={legacy.reminderEmpty}>{term ? `No one matches “${search}”.` : "No one in this group."}</li>}
        </ul>
        <div className={legacy.reminderActions}>
          <span className={legacy.reminderNote}>{picked.length} of {items.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !picked.length || !listing.data}><TimerReset size={15} /> {busy ? "Saving…" : `Give ${picked.length} ${picked.length === 1 ? "intern" : "interns"} +${hours}h`}</Button>
        </div>
      </Modal>
    </>
  );
}
