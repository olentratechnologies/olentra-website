"use client";

import { useEffect, useState } from "react";
import { useScope } from "../ScheduleSplit";
import { BellRing, CalendarPlus, ChevronDown, CircleCheck, ClipboardList, MailX, ShieldCheck } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, Modal, SearchBox, StatusBadge } from "../DashboardUI";
import { DELIVERY_HELP, DELIVERY_LABELS, DELIVERY_ORDER, DeliveryBadge } from "../DeliveryStatus";
import OnboardingApprovals from "../OnboardingApprovals";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import { deliveryTally, searchItems } from "@/lib/intern/offers-model.mjs";
import { Button as KitButton, IconButton, Pill, Skeleton, cx, formatNumber, kitStyles } from "../kit";
import legacy from "../offers.module.css";
import styles from "./offers-workspace.module.css";

/**
 * The follow-ups after sending offers, as one strip of cards with live counts: give more time,
 * tell expired candidates, approve onboarding, remind about onboarding and send the Day-1
 * assignment. Each card opens the same checklist dialog as before; nothing is sent until it's confirmed.
 */
export default function OfferFollowUps({ view, open, onToggle, onOffersChanged }) {
  const scope = view === "all" ? "all" : scheduleLabel(view).toLowerCase();
  return (
    <section className={styles.followUps} aria-labelledby="offer-follow-ups-title">
      <div className={styles.sectionHead}>
        <div>
          <h2 id="offer-follow-ups-title" className={styles.sectionTitle}>Follow-ups</h2>
          <p className={styles.sectionNote}>For {scope === "all" ? "all" : scope} offers. Each opens a checklist, and nothing is sent until you confirm.</p>
        </div>
        <IconButton label={open ? "Hide follow-ups" : "Show follow-ups"} icon={ChevronDown} aria-expanded={open} aria-controls="offer-follow-ups" className={styles.collapse} data-open={open || undefined} onClick={onToggle} />
      </div>
      {/* Kept mounted while hidden so the counts stay current and dialogs keep their state. */}
      <div id="offer-follow-ups" className={styles.followGrid} hidden={!open}>
        <ExtendOffers view={view} onDone={onOffersChanged} />
        <NotifyExpired view={view} />
        <OnboardingApprovals view={view} renderTrigger={({ open: openDialog, count, ready, loading, error, retry }) => (
          <FollowUpCard stage="After accepting" icon={ShieldCheck} tone="green" title="Approve onboarding" loading={loading} error={error} onRetry={retry}
            count={count} countLabel="waiting for approval" detail={count ? `${ready} of ${count} ready to approve` : null}
            description="Check submitted details and documents, then make them active interns." action="Review" onOpen={openDialog} />
        )} />
        <OnboardingReminders view={view} />
        <SendAssignment view={view} />
      </div>
    </section>
  );
}

/** One follow-up: what it does, how many it applies to now, failed emails, and the button that opens it. Also used by Assignments. */
export function FollowUpCard({ stage, icon: Icon, tone, title, description, count, total = count, countLabel, detail, failed = 0, loading, error, onRetry, action, onOpen, idleAction = "View list", busy = false }) {
  const due = !loading && !error && count > 0;
  return (
    <article className={styles.followCard} data-due={due || undefined}>
      <div className={styles.followTop}>
        <span className={cx(kitStyles.toned, styles.followIcon)} data-tone={tone} aria-hidden="true"><Icon size={17} /></span>
        <span className={styles.followStage}>{stage}</span>
      </div>
      <h3 className={styles.followTitle}>{title}</h3>
      <p className={styles.followText}>{description}</p>
      <div className={styles.followCount}>
        {loading ? <Skeleton width={110} height={18} />
          : error ? <span className={styles.followError}>Couldn’t load. <button type="button" className={kitStyles.linkButton} onClick={onRetry}>Retry</button></span>
            : count ? <><b>{formatNumber(count)}</b> <span>{countLabel}</span></>
              : <span className={styles.followClear}><CircleCheck size={15} aria-hidden="true" />All clear</span>}
      </div>
      {(detail || failed > 0) && (
        <div className={styles.followMeta}>
          {detail && <span>{detail}</span>}
          {failed > 0 && <Pill tone="danger">{failed} {failed === 1 ? "email" : "emails"} failed</Pill>}
        </div>
      )}
      {/* With nobody left to act on, the list still opens to show who was done and how the emails went. */}
      <KitButton className={styles.followAction} onClick={onOpen} disabled={busy || loading || Boolean(error) || !total}
        aria-label={`${due ? action : idleAction}: ${title}${count ? ` (${count})` : ""}`}>{due ? action : idleAction}</KitButton>
    </article>
  );
}

/** "Latest …: 2 failed · 5 sent", with a refresh, at the top of each checklist. */
export function DeliverySummary({ label, counts, query }) {
  return (
    <div className={legacy.deliverySummary} role="status">
      <span>{label}</span>
      {DELIVERY_ORDER.filter((status) => counts[status]).map((status) => <span key={status} className={legacy.delivery} data-status={status}>{counts[status]} {DELIVERY_LABELS[status].toLowerCase()}</span>)}
      {!Object.keys(counts).length && <span>none sent yet</span>}
      {query && <Button variant="ghost" onClick={() => void query.refresh()} disabled={query.refreshing}>{query.refreshing ? "Refreshing…" : "Refresh"}</Button>}
    </div>
  );
}

/** While a checklist is open and emails are still going out, check again every few seconds. */
export function usePollWhileSending(open, inFlight, refresh) {
  useEffect(() => {
    if (!open || !inFlight) return undefined;
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [open, inFlight, refresh]);
}

/** Ticked ids for a checklist: everyone pickable starts ticked; "Select all" works on the rows shown. */
export function useChecklist(pickable) {
  const [chosen, setChosen] = useState(() => new Set());
  const toggle = (id) => setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleShown = (shownPickable, allShownChosen) => setChosen((current) => {
    const next = new Set(current);
    for (const item of shownPickable) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
    return next;
  });
  const reset = (items) => setChosen(new Set(items.filter(pickable).map((item) => item.applicationId)));
  return { chosen, setChosen, toggle, toggleShown, reset };
}

/**
 * "Remind incomplete onboarding": a checklist of everyone who accepted but hasn't submitted onboarding.
 * Everyone due starts ticked; anyone reminded in the last 24 hours can't be picked again yet.
 */
function OnboardingReminders({ view }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { commands, notify } = useDashboard();
  const pending = useInternQuery("onboarding.pending", scoped);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const remindedToday = (item) => item.remindedRecently === true;
  const { chosen, setChosen, toggle, toggleShown, reset } = useChecklist((item) => !remindedToday(item));
  const items = pending.data?.items || [];
  const { counts: deliveryCounts, inFlight } = deliveryTally(items);
  usePollWhileSending(open, inFlight, pending.refresh);
  const due = items.filter((item) => !remindedToday(item));
  const term = search.trim().toLowerCase();
  const shown = searchItems(items, term);
  const shownDue = shown.filter((item) => !remindedToday(item));
  const allShownChosen = shownDue.length > 0 && shownDue.every((item) => chosen.has(item.applicationId));

  function openDialog() { reset(items); setSearch(""); setOpen(true); }
  // Only people still on the list right now: a refresh can drop someone who was ticked.
  const picked = due.filter((item) => chosen.has(item.applicationId));
  async function send() {
    if (!pending.data || !picked.length) return;
    setBusy(true);
    try {
      const result = await commands.remindOnboardingAll({ ...scoped, applicationIds: picked.map((item) => item.applicationId) });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t send the reminders."); return; }
      const { queued = 0, skipped = 0 } = result.data || {};
      notify(`Onboarding reminder queued for ${queued} ${queued === 1 ? "intern" : "interns"}.${skipped ? ` ${skipped} already reminded in the last 24 hours.` : ""} Delivery status appears in the list within a minute.`);
      setChosen(new Set());
      await pending.refresh();
    } finally { setBusy(false); }
  }
  const count = picked.length;
  return (
    <>
      <FollowUpCard stage="After accepting" icon={BellRing} tone="blue" title="Remind about onboarding" loading={!pending.data && !pending.error} error={pending.error && !pending.data} onRetry={pending.refresh}
        count={due.length} total={items.length} countLabel="haven’t submitted" detail={due.length < items.length ? `${items.length - due.length} reminded in the last 24 h` : null} failed={deliveryCounts.failed || 0}
        description="Email interns who accepted but haven’t submitted onboarding." action="Choose who to remind" onOpen={openDialog} />
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Remind interns to finish onboarding" description="Tick who should get the “Onboarding reminder” email. You can edit that email in Settings → Automated emails.">
        <DeliverySummary label="Latest reminders:" counts={deliveryCounts} query={pending} />
        <div className={legacy.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={legacy.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownDue.length} onChange={() => toggleShown(shownDue, allShownChosen)} /> Select all{term ? " shown" : ""}
          </label>
        </div>
        <ul className={legacy.reminderList}>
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
          {!shown.length && <li className={legacy.reminderEmpty}>No one matches “{search}”.</li>}
        </ul>
        <div className={legacy.reminderActions}>
          <span className={legacy.reminderNote}>{count} of {due.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !count || !pending.data}><BellRing size={15} /> {busy ? "Sending…" : `Send ${count} ${count === 1 ? "reminder" : "reminders"}`}</Button>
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
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { commands, notify } = useDashboard();
  const [days, setDays] = useState(3);
  const listing = useInternQuery("offer.extendable", { ...scoped, days });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const pickable = (item) => !item.blocked;
  const { chosen, setChosen, toggle, toggleShown, reset } = useChecklist(pickable);
  // Changing the days reloads the list, so keep the last one on screen meanwhile.
  const [last, setLast] = useState(null);
  useEffect(() => { if (listing.data) setLast(listing.data); }, [listing.data]);
  const data = listing.data || last;
  const items = data?.items || [];
  const { counts: deliveryCounts, inFlight } = deliveryTally(items);
  usePollWhileSending(open, inFlight, listing.refresh);
  const term = search.trim().toLowerCase();
  const shown = searchItems(items, term);
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const pickableCount = items.filter(pickable).length;
  const chosenNow = items.filter((item) => pickable(item) && chosen.has(item.applicationId));
  const expired = items.filter((item) => item.state === "Expired").length;

  function openDialog() { reset(items); setSearch(""); setOpen(true); }
  async function send() {
    if (!listing.data || !chosenNow.length) return;
    setBusy(true);
    try {
      const result = await commands.extendOffers({ ...scoped, days, applicationIds: chosenNow.map((item) => item.applicationId) });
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
      <FollowUpCard stage="Unanswered" icon={CalendarPlus} tone="purple" title="Extend offers" loading={!data && !listing.error} error={listing.error && !data} onRetry={listing.refresh}
        count={pickableCount} total={items.length} countLabel="haven’t answered" detail={expired ? `${expired} already expired` : null} failed={deliveryCounts.failed || 0}
        description="Give candidates more time and email them the new deadline." action="Choose who to extend" onOpen={openDialog} />
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Send extended offer" description="Each ticked candidate’s deadline moves later by the days you choose, counted from their own deadline (or from today if it has passed), and they get the “Extended offer” email with one button to their offer. You can edit that email in Settings → Automated emails.">
        <div className={legacy.reminderToolbar}>
          <label className={legacy.extendDays}>
            Extend by
            <select className={legacy.select} value={days} onChange={(event) => setDays(Number(event.target.value))} disabled={busy}>
              {EXTEND_DAYS.map((value) => <option key={value} value={value}>{value} {value === 1 ? "day" : "days"}</option>)}
            </select>
          </label>
          {(listing.refreshing || (!listing.data && last)) && <span className={legacy.reminderNote}>Updating dates…</span>}
        </div>
        <DeliverySummary label="Latest extended offers:" counts={deliveryCounts} query={listing} />
        <div className={legacy.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={legacy.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length} onChange={() => toggleShown(shownPickable, allShownChosen)} /> Select all{term ? " shown" : ""}
          </label>
        </div>
        <ul className={legacy.reminderList}>
          {shown.map((item) => {
            const blocked = Boolean(item.blocked);
            return (
              <li key={item.applicationId} data-disabled={blocked}>
                <label>
                  <input type="checkbox" checked={!blocked && chosen.has(item.applicationId)} disabled={blocked} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email} <StatusBadge status={item.state} /></strong>
                    <small>{item.email}</small>
                    <small className={legacy.deadlineChange}>{blocked ? item.blocked : <>{deadlineLabel(item.expiresOn)} → <b>{deadlineLabel(item.newExpiresOn)}</b>{item.state === "Expired" ? " (from today)" : ""}</>}</small>
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty="Never extended" help={EXTENDED_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={legacy.reminderEmpty}>{term ? `No one matches “${search}”.` : "Everyone has answered their offer."}</li>}
        </ul>
        <div className={legacy.reminderActions}>
          <span className={legacy.reminderNote}>{count} of {pickableCount} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !count || listing.refreshing || !listing.data}><CalendarPlus size={15} /> {busy ? "Sending…" : `Extend ${count} ${count === 1 ? "offer" : "offers"} by ${days} ${days === 1 ? "day" : "days"}`}</Button>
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
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { commands, notify } = useDashboard();
  const listing = useInternQuery("offer.expiredNotices", scoped);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const pickable = (item) => !item.notified && !item.blocked;
  const { chosen, setChosen, toggle, toggleShown, reset } = useChecklist(pickable);
  const items = listing.data?.items || [];
  const { counts: deliveryCounts, inFlight } = deliveryTally(items);
  usePollWhileSending(open, inFlight, listing.refresh);
  const term = search.trim().toLowerCase();
  const shown = searchItems(items, term);
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const pending = items.filter(pickable);
  const picked = pending.filter((item) => chosen.has(item.applicationId));

  function openDialog() { reset(items); setSearch(""); setOpen(true); }
  async function send() {
    if (!listing.data || !picked.length) return;
    setBusy(true);
    try {
      const result = await commands.notifyExpiredOffers({ ...scoped, applicationIds: picked.map((item) => item.applicationId) });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t send the emails."); return; }
      const { notified = 0, skipped = [] } = result.data || {};
      notify(`“Offer expired” email queued for ${notified} ${notified === 1 ? "candidate" : "candidates"}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      setChosen(new Set());
      await listing.refresh();
    } finally { setBusy(false); }
  }
  const count = picked.length;
  const told = items.length - pending.length;
  return (
    <>
      <FollowUpCard stage="Unanswered" icon={MailX} tone="warning" title="Tell expired candidates" loading={!listing.data && !listing.error} error={listing.error && !listing.data} onRetry={listing.refresh}
        count={pending.length} total={items.length} countLabel="not told yet" detail={told ? `${told} already told` : null} failed={deliveryCounts.failed || 0}
        description="Let candidates whose offer expired unanswered know it has closed." action="Choose who to tell" onOpen={openDialog} />
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Notify expired offers" description="Everyone whose offer expired without an answer. Ticked candidates get the “Offer expired” email; anyone already told is shown but can’t be picked. You can edit that email in Settings → Automated emails. To give someone more time instead, use Extend offers.">
        <DeliverySummary label="“Offer expired” emails:" counts={deliveryCounts} query={listing} />
        <div className={legacy.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={legacy.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length} onChange={() => toggleShown(shownPickable, allShownChosen)} /> Select all{term ? " shown" : ""}
          </label>
        </div>
        <ul className={legacy.reminderList}>
          {shown.map((item) => {
            const disabled = !pickable(item);
            return (
              <li key={item.applicationId} data-disabled={disabled}>
                <label>
                  <input type="checkbox" checked={!disabled && chosen.has(item.applicationId)} disabled={disabled} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email}</strong>
                    <small>{item.email} · expired {deadlineLabel(item.expiresOn)}</small>
                    {(item.notified || item.blocked) && <small className={legacy.deadlineChange}>{item.blocked || "Already told"}</small>}
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty={item.notified ? "Told" : "Not told yet"} help={EXPIRED_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={legacy.reminderEmpty}>{term ? `No one matches “${search}”.` : "No expired offers."}</li>}
        </ul>
        <div className={legacy.reminderActions}>
          <span className={legacy.reminderNote}>{count} of {pending.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !count || !listing.data}><MailX size={15} /> {busy ? "Sending…" : `Email ${count} ${count === 1 ? "candidate" : "candidates"}`}</Button>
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
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { commands, notify } = useDashboard();
  const listing = useInternQuery("assessment.eligible", scoped);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const pickable = (item) => !item.sentAt;
  const { chosen, setChosen, toggle, toggleShown, reset } = useChecklist(pickable);
  const items = listing.data?.items || [];
  const { counts: deliveryCounts, inFlight } = deliveryTally(items);
  usePollWhileSending(open, inFlight, listing.refresh);
  const term = search.trim().toLowerCase();
  const shown = searchItems(items, term);
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const pending = items.filter(pickable);
  const picked = pending.filter((item) => chosen.has(item.applicationId));

  function openDialog() { reset(items); setSearch(""); setOpen(true); }
  async function send() {
    if (!listing.data || !picked.length) return;
    setBusy(true);
    try {
      const result = await commands.sendAssessments({ ...scoped, applicationIds: picked.map((item) => item.applicationId) });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : "Couldn’t send the assignment."); return; }
      const { sent = 0, skipped = [], dueAt } = result.data || {};
      notify(`Day-1 assignment sent to ${sent} ${sent === 1 ? "intern" : "interns"}${dueAt ? `, due ${dueLabel(dueAt)}` : ""}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""} Track it on the Assignments page.`);
      setChosen(new Set());
      await listing.refresh();
    } finally { setBusy(false); }
  }
  const count = picked.length;
  const sent = items.length - pending.length;
  return (
    <>
      <FollowUpCard stage="After accepting" icon={ClipboardList} tone="teal" title="Send Day-1 assignment" loading={!listing.data && !listing.error} error={listing.error && !listing.data} onRetry={listing.refresh}
        count={pending.length} total={items.length} countLabel="don’t have it yet" detail={sent ? `${sent} already sent` : null} failed={deliveryCounts.failed || 0}
        description="The 24-hour assignment for interns who accepted their offer." action="Choose who gets it" onOpen={openDialog} />
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title="Send Day-1 assignment" description="Ticked interns get their role’s Day-1 assignment in their portal and by email, with 24 hours from now to hand in what it asks for. Anyone who already has it is shown but can’t be picked. Edit the brief on the Assignments page.">
        <DeliverySummary label="Assignment emails:" counts={deliveryCounts} query={listing} />
        <div className={legacy.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" />
          <label className={legacy.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length} onChange={() => toggleShown(shownPickable, allShownChosen)} /> Select all{term ? " shown" : ""}
          </label>
        </div>
        <ul className={legacy.reminderList}>
          {shown.map((item) => {
            const disabled = !pickable(item);
            return (
              <li key={item.applicationId} data-disabled={disabled}>
                <label>
                  <input type="checkbox" checked={!disabled && chosen.has(item.applicationId)} disabled={disabled} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email}</strong>
                    <small>{item.email}{item.program ? ` · ${item.program}` : ""}</small>
                    {item.sentAt && <small className={legacy.deadlineChange}>Sent {dueLabel(item.sentAt)} · due {dueLabel(item.dueAt)}</small>}
                  </span>
                  <DeliveryBadge delivery={item.delivery} empty={item.sentAt ? "Sent" : "Not sent yet"} help={ASSIGNED_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={legacy.reminderEmpty}>{term ? `No one matches “${search}”.` : "No accepted offers yet."}</li>}
        </ul>
        <div className={legacy.reminderActions}>
          <span className={legacy.reminderNote}>{count} of {pending.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !count || !listing.data}><ClipboardList size={15} /> {busy ? "Sending…" : `Send to ${count} ${count === 1 ? "intern" : "interns"}`}</Button>
        </div>
      </Modal>
    </>
  );
}
