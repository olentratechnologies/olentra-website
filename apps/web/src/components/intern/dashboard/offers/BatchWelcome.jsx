"use client";

import { useEffect, useMemo, useState } from "react";
import { CalendarClock, ExternalLink, PartyPopper, RotateCcw, Send, TriangleAlert, Video } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { useBatchScope } from "../BatchScope";
import { ALL_BATCHES } from "@/lib/intern/batch-scope.mjs";
import { Button, Modal, SearchBox } from "../DashboardUI";
import { DELIVERY_HELP, DeliveryBadge } from "../DeliveryStatus";
import { deliveryTally, searchItems } from "@/lib/intern/offers-model.mjs";
import { DeliverySummary, usePollWhileSending } from "./OfferFollowUps";
import { Button as KitButton, Pill, Skeleton, cx, formatNumber, kitStyles } from "../kit";
import legacy from "../offers.module.css";
import common from "../pages.module.css";
import styles from "./offers-workspace.module.css";
import own from "./batch-welcome.module.css";

/**
 * A batch's welcome email and first session (Offers → Follow-ups). Sending creates the session as a
 * Zoom meeting on the company account and emails everyone ticked in the batch (top bar) who accepted
 * an offer, each with their own joining link and a calendar invite. It goes once; afterwards the
 * card shows who got it, "Send to new people" reaches those who accepted since, "Change time" moves
 * the meeting and tells everyone, and "Start as host" opens it in Zoom. The whole batch, full-time
 * and part-time together, whatever this page shows.
 */
const WELCOME_HELP = { ...DELIVERY_HELP, skipped: "Not sent because they withdrew or left, or the session was over, before it went out." };
const LENGTHS = [30, 45, 60, 90, 120];
const errorText = (result, fallback) => (typeof result?.error === "string" ? result.error : result?.error?.message) || fallback;
const people = (count) => `${formatNumber(count)} ${count === 1 ? "person" : "people"}`;
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "");
const istTime = (iso) => (iso ? `${new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })} IST` : "");
/** "5 Jan 2027" for a calendar date ("2027-01-05"). */
const civil = (date) => (date ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }) : "");
/** Date and time typed in India time, as the ISO instant the server expects. */
const startsAt = (date, time) => (date && time ? new Date(`${date}T${time}:00+05:30`).toISOString() : "");
/** An ISO instant as the date and time fields show it, in India time. */
const istParts = (iso) => {
  if (!iso) return { date: "", time: "18:00" };
  const shifted = new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString();
  return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) };
};

export default function BatchWelcome() {
  const { batch } = useBatchScope();
  const chosen = batch && batch !== ALL_BATCHES;
  const status = useInternQuery("batchWelcome.status", { batch }, { enabled: Boolean(chosen) });
  const [dialog, setDialog] = useState(null);
  const data = status.data;
  const record = data?.record || null;
  const { counts, inFlight } = deliveryTally(data?.recipients || []);
  usePollWhileSending(Boolean(dialog) || inFlight, inFlight, status.refresh);

  let count = 0, countLabel = "", detail = null, action = null, mode = null;
  if (data && !record) {
    count = data.audience.length; countLabel = `accepted in ${batch}`; mode = "compose";
    action = count ? "Prepare welcome email" : "Nobody to send to yet";
    if (data.open.count) detail = `${data.open.count} ${data.open.count === 1 ? "offer is" : "offers are"} still open until ${day(data.open.latestDeadline)}`;
  } else if (record) {
    count = data.newcomers.length; countLabel = "accepted since";
    detail = `Session ${istTime(record.session.startsAt)} · sent to ${people(record.recipientCount)}`;
    mode = count && !data.sessionStarted ? "newcomers" : "view";
    action = mode === "newcomers" ? `Send to ${people(count)} new` : "View session & who got it";
  }
  const loading = chosen && !data && !status.error;
  const closeTo = (next) => () => { setDialog(next); void status.refresh(); };
  return (
    <>
      <article className={styles.followCard} data-due={(mode === "compose" && count > 0) || mode === "newcomers" || undefined}>
        <div className={styles.followTop}>
          <span className={cx(kitStyles.toned, styles.followIcon)} data-tone="accent" aria-hidden="true"><PartyPopper size={17} /></span>
          <span className={styles.followStage}>After accepting</span>
        </div>
        <h3 className={styles.followTitle}>Welcome &amp; first session</h3>
        <p className={styles.followText}>{chosen ? "Once per batch: create the first session in Zoom and email everyone who accepted their own joining link." : "Pick one batch in the top bar. Each batch’s welcome email goes once to everyone who accepted."}</p>
        {chosen && (
          <div className={styles.followCount}>
            {loading ? <Skeleton width={110} height={18} />
              : status.error && !data ? <span className={styles.followError}>Couldn’t load. <button type="button" className={kitStyles.linkButton} onClick={status.refresh}>Retry</button></span>
                : record && !count ? <span className={styles.followClear}>Sent to everyone</span>
                  : <><b>{formatNumber(count)}</b> <span>{countLabel}</span></>}
          </div>
        )}
        {chosen && data && (detail || counts.failed > 0) && (
          <div className={styles.followMeta}>
            {detail && <span>{detail}</span>}
            {counts.failed > 0 && <Pill tone="danger">{counts.failed} {counts.failed === 1 ? "email" : "emails"} failed</Pill>}
          </div>
        )}
        <KitButton className={styles.followAction} disabled={!chosen || !data || (mode === "compose" && !count)} onClick={() => setDialog(mode)}>
          {chosen ? action || "Loading…" : "Pick a batch first"}
        </KitButton>
      </article>
      {data && !record && dialog === "compose" && <ComposeDialog batch={batch} data={data} onClose={() => setDialog(null)} onSent={closeTo("view")} />}
      {record && dialog === "newcomers" && <NewcomersDialog batch={batch} data={data} onClose={() => setDialog(null)} onSent={closeTo("view")} />}
      {record && dialog === "move" && <MoveDialog batch={batch} data={data} onClose={() => setDialog("view")} onMoved={closeTo("view")} />}
      {record && dialog === "view" && <SentDialog batch={batch} data={data} query={status} onClose={() => setDialog(null)} onNewcomers={() => setDialog("newcomers")} onMove={() => setDialog("move")} />}
    </>
  );
}

/** The batch name, typed to confirm a send or change that goes to people's inboxes. */
function ConfirmBatch({ batch, value, onChange }) {
  return (
    <label className={cx(common.field, own.confirm)}>
      <span>Type <b>{batch}</b> to confirm</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={batch} autoComplete="off" spellCheck={false} />
    </label>
  );
}
const matches = (batch, value) => value.trim().replace(/\s+/g, " ").toLowerCase() === batch.toLowerCase();

/** One person's line: name, email, role and start date, then whatever the list adds on the right. */
function Person({ item }) {
  return <span><strong>{item.name || item.email}</strong><small>{item.email}{item.program ? ` · ${item.program}` : ""}{item.startOn ? ` · starts ${civil(item.startOn)}` : ""}{item.round === "late" ? " · sent later" : ""}{item.stillInAudience === false ? " · no longer in the batch" : ""}</small></span>;
}

/** Who gets it, with a tick each (everyone starts ticked unless `unticked`). */
function PickList({ items, chosen, onToggle, search, onSearch }) {
  const shown = searchItems(items, search);
  return (
    <>
      {items.length > 6 && <div className={legacy.reminderToolbar}><SearchBox value={search} onChange={onSearch} placeholder="Search name or email…" /></div>}
      <ul className={legacy.reminderList}>
        {shown.map((item) => (
          <li key={item.applicationId} data-disabled={!chosen.has(item.applicationId) || undefined}>
            <label>
              <input type="checkbox" checked={chosen.has(item.applicationId)} onChange={() => onToggle(item.applicationId)} />
              <Person item={item} />
            </label>
          </li>
        ))}
        {!shown.length && <li className={legacy.reminderEmpty}>{search ? `No one matches “${search}”.` : "No one yet."}</li>}
      </ul>
    </>
  );
}
function useTicks(initial) {
  const [chosen, setChosen] = useState(() => new Set(initial));
  const toggle = (id) => setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return [chosen, toggle];
}

function ZoomLine({ zoom }) {
  if (!zoom?.ready) return <p className={own.warning} role="alert"><TriangleAlert size={15} aria-hidden="true" /> {zoom?.problem || "Zoom isn’t ready."} Until then the session can’t be created.</p>;
  return <p className={own.info}><Video size={15} aria-hidden="true" /> <span>Sending creates the meeting in Zoom on <b>{zoom.hostEmail}</b>. Each person gets their own joining link; Zoom sends them nothing itself.</span></p>;
}

function ComposeDialog({ batch, data, onClose, onSent }) {
  const { commands, notify } = useDashboard();
  const [form, setForm] = useState({ title: `${batch} introduction session`, date: "", time: "18:00", minutes: 60, note: "" });
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [chosen, toggle] = useTicks(data.audience.map((person) => person.applicationId));
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: field === "minutes" ? Number(event.target.value) : event.target.value }));
  const session = useMemo(() => ({ title: form.title, startsAt: startsAt(form.date, form.time), minutes: form.minutes }), [form]);
  const complete = Boolean(form.title.trim() && session.startsAt);
  const leaveOut = data.audience.filter((person) => !chosen.has(person.applicationId)).map((person) => person.applicationId);
  const total = data.audience.length - leaveOut.length;

  // The preview (and the Zoom clash check) follow the form, a moment after typing stops.
  useEffect(() => {
    if (!complete) { setPreview(null); setPreviewError(""); return undefined; }
    let live = true;
    const timer = setTimeout(async () => {
      const result = await commands.previewBatchWelcome({ batch, session, note: form.note });
      if (!live) return;
      if (result.ok) { setPreview(result.data); setPreviewError(""); } else { setPreview(null); setPreviewError(errorText(result, "Couldn’t show the preview.")); }
    }, 600);
    return () => { live = false; clearTimeout(timer); };
  }, [commands, batch, session, form.note, complete]);

  async function test() {
    setBusy("test"); setError("");
    try {
      const result = await commands.testBatchWelcome({ batch, session, note: form.note });
      if (!result.ok) { setError(errorText(result, "Couldn’t send the test.")); return; }
      notify(`Test email on its way to ${result.data.to}. It shows a sample link; each student gets their own.`);
    } finally { setBusy(""); }
  }
  async function send() {
    setBusy("send"); setError("");
    try {
      const result = await commands.sendBatchWelcome({ batch, session, note: form.note, confirm, leaveOut });
      if (!result.ok) { setError(errorText(result, "Couldn’t send the welcome email.")); return; }
      notify(`Zoom meeting created and ${batch} welcome email queued for ${people(result.data.queued)}. Watch it go out in the Sending emails bar.`);
      onSent();
    } finally { setBusy(""); }
  }
  const blocked = !data.zoom?.ready || Boolean(preview?.clash);
  return (
    <Modal open onOpenChange={(next) => { if (!next && !busy) onClose(); }} className={own.modal} title={`Welcome ${batch} and invite them to the first session`}
      description={`This goes once, to the people you tick in ${batch} who accepted an offer. Afterwards it can only go to people not sent it yet.`}>
      <ZoomLine zoom={data.zoom} />
      {data.open.count > 0 && (
        <p className={own.warning} role="note"><TriangleAlert size={15} aria-hidden="true" /> {data.open.count} {data.open.count === 1 ? "offer is" : "offers are"} still open until {day(data.open.latestDeadline)}. Anyone who accepts later can be sent it with “Send to new people”.</p>
      )}
      <div className={own.grid}>
        <label className={cx(common.field, own.wide)}>Session title<input value={form.title} maxLength={120} onChange={set("title")} /></label>
        <label className={common.field}>Date<input type="date" value={form.date} onChange={set("date")} /></label>
        <label className={common.field}>Start time (India time, IST)<input type="time" value={form.time} onChange={set("time")} /></label>
        <label className={common.field}>Length
          <select value={form.minutes} onChange={set("minutes")}>{LENGTHS.map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}</select>
        </label>
        <label className={cx(common.field, own.wide)}>Note from the team (optional)<textarea rows={2} maxLength={1000} value={form.note} onChange={set("note")} placeholder="For example: please install Zoom and keep your student ID handy." /></label>
      </div>
      {preview?.clash && <p className={own.warning} role="alert"><TriangleAlert size={15} aria-hidden="true" /> {preview.clash}</p>}

      <details className={own.recipients} open={leaveOut.length > 0 || undefined}>
        <summary>Who gets it: {people(total)}{leaveOut.length ? ` (${leaveOut.length} left out)` : ""}. Untick anyone who shouldn’t.</summary>
        <PickList items={data.audience} chosen={chosen} onToggle={toggle} search={search} onSearch={setSearch} />
      </details>

      <section className={own.previewBox} aria-label="Email preview">
        <div className={own.previewHead}>
          <span>Preview{preview?.previewFor ? ` for ${preview.previewFor.name || preview.previewFor.email}` : ""}</span>
          {preview && <small>Subject: {preview.subject}</small>}
        </div>
        {preview ? <iframe className={own.preview} title="Welcome email preview" sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} />
          : <p className={own.previewEmpty}>{previewError || "Fill in the date and start time to see the email."}</p>}
        <p className={own.previewFoot}><CalendarClock size={14} aria-hidden="true" /> The preview shows a sample link. Each email has the person’s own Zoom link and a calendar invite. Edit the wording in Settings → Templates → “Batch welcome &amp; first session”.</p>
      </section>

      <ConfirmBatch batch={batch} value={confirm} onChange={setConfirm} />
      {error && <p className={own.error} role="alert">{error}</p>}
      <div className={legacy.reminderActions}>
        <Button variant="ghost" onClick={() => void test()} disabled={Boolean(busy) || !complete}>{busy === "test" ? "Sending test…" : "Send a test to me"}</Button>
        <Button variant="ghost" onClick={onClose} disabled={Boolean(busy)}>Cancel</Button>
        <Button onClick={() => void send()} disabled={Boolean(busy) || !complete || !preview || blocked || !total || !matches(batch, confirm)}><Send size={15} /> {busy === "send" ? "Creating the meeting…" : `Create meeting & send to ${people(total)}`}</Button>
      </div>
    </Modal>
  );
}

function NewcomersDialog({ batch, data, onClose, onSent }) {
  const { commands, notify } = useDashboard();
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  // New people start ticked; those left out at the first send are listed too, unticked.
  const items = [...data.newcomers, ...data.leftOut];
  const [chosen, toggle] = useTicks(data.newcomers.map((person) => person.applicationId));
  const total = items.filter((person) => chosen.has(person.applicationId)).length;
  async function send() {
    setBusy(true); setError("");
    try {
      const result = await commands.sendBatchWelcomeNewcomers({ batch, confirm, applicationIds: items.filter((person) => chosen.has(person.applicationId)).map((person) => person.applicationId) });
      if (!result.ok) { setError(errorText(result, "Couldn’t send it.")); return; }
      notify(`${batch} welcome email queued for ${people(result.data.queued)}, each with their own link to the same meeting.`);
      onSent();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(next) => { if (!next && !busy) onClose(); }} className={own.modal} title={`Send ${batch}’s welcome to new people`}
      description="The same email and Zoom meeting as before, each with their own link. Nobody gets it twice. Anyone you leave unticked stops being offered until you tick them.">
      <SessionSummary record={data.record} />
      <PickList items={items} chosen={chosen} onToggle={toggle} search={search} onSearch={setSearch} />
      <ConfirmBatch batch={batch} value={confirm} onChange={setConfirm} />
      {error && <p className={own.error} role="alert">{error}</p>}
      <div className={legacy.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void send()} disabled={busy || !total || !data.zoom?.ready || !matches(batch, confirm)}><Send size={15} /> {busy ? "Sending…" : `Send to ${people(total)}`}</Button>
      </div>
    </Modal>
  );
}

function MoveDialog({ batch, data, onClose, onMoved }) {
  const { commands, notify } = useDashboard();
  const { record } = data;
  const [form, setForm] = useState(() => ({ ...istParts(record.session.startsAt), minutes: record.session.minutes }));
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: field === "minutes" ? Number(event.target.value) : event.target.value }));
  const next = startsAt(form.date, form.time);
  const same = next === record.session.startsAt && form.minutes === record.session.minutes;
  const lengths = LENGTHS.includes(record.session.minutes) ? LENGTHS : [...LENGTHS, record.session.minutes].sort((a, b) => a - b);
  async function move() {
    setBusy(true); setError("");
    try {
      const result = await commands.moveBatchWelcome({ batch, startsAt: next, minutes: form.minutes, confirm });
      if (!result.ok) { setError(errorText(result, "Couldn’t move the session.")); return; }
      notify(`Session moved in Zoom. ${result.data.told ? `${people(result.data.told)} will get the new time and a calendar update.` : "Nobody had the email yet; theirs will show the new time."}`);
      onMoved();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} className={own.modal} title={`Change the time of ${batch}’s session`}
      description="Moves the Zoom meeting. Everyone who already got the welcome email gets the new time and a calendar update; their joining link stays the same.">
      <SessionSummary record={record} />
      <div className={own.grid}>
        <label className={common.field}>New date<input type="date" value={form.date} onChange={set("date")} /></label>
        <label className={common.field}>New start time (India time, IST)<input type="time" value={form.time} onChange={set("time")} /></label>
        <label className={common.field}>Length
          <select value={form.minutes} onChange={set("minutes")}>{lengths.map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}</select>
        </label>
      </div>
      {next && !same && <p className={own.info}><CalendarClock size={15} aria-hidden="true" /> <span>From {istTime(record.session.startsAt)} to <b>{istTime(next)}</b>, {form.minutes} minutes.</span></p>}
      <ConfirmBatch batch={batch} value={confirm} onChange={setConfirm} />
      {error && <p className={own.error} role="alert">{error}</p>}
      <div className={legacy.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Back</Button>
        <Button onClick={() => void move()} disabled={busy || !next || same || !matches(batch, confirm)}><CalendarClock size={15} /> {busy ? "Moving…" : "Move session & tell everyone"}</Button>
      </div>
    </Modal>
  );
}

function SessionSummary({ record }) {
  return (
    <dl className={own.summary}>
      <div><dt>Session</dt><dd>{record.session.title}</dd></div>
      <div><dt>When</dt><dd>{istTime(record.session.startsAt)} · {record.session.minutes} min</dd></div>
      {record.zoomMeetingId && <div><dt>Zoom</dt><dd>Meeting {record.zoomMeetingId.replace(/(\d{3})(\d{4})(\d+)/, "$1 $2 $3")} on {record.hostEmail}</dd></div>}
      {record.moves?.length > 0 && <div><dt>Moved</dt><dd>{record.moves.length} {record.moves.length === 1 ? "time" : "times"}, last on {day(record.moves.at(-1).at)} by {record.moves.at(-1).byName || "an admin"}</dd></div>}
      {record.note && <div><dt>Note</dt><dd>{record.note}</dd></div>}
    </dl>
  );
}

function SentDialog({ batch, data, query, onClose, onNewcomers, onMove }) {
  const { commands, notify } = useDashboard();
  const [search, setSearch] = useState("");
  const [opening, setOpening] = useState(false);
  const { record } = data;
  const { counts } = deliveryTally(data.recipients);
  const shown = searchItems(data.recipients, search);
  async function retry(item) {
    const result = await commands.retryBatchWelcome({ batch, applicationId: item.applicationId });
    if (!result.ok) { notify(errorText(result, "Couldn’t send it again.")); return; }
    notify(`Sending ${item.name || item.email}’s welcome email again.`);
    await query.refresh();
  }
  async function startAsHost() {
    // Opened before the request, so the browser doesn't block it as a pop-up.
    const tab = window.open("", "_blank");
    setOpening(true);
    try {
      const result = await commands.batchWelcomeHostLink({ batch });
      if (!result.ok) { tab?.close(); notify(errorText(result, "Couldn’t get the host link from Zoom.")); return; }
      if (tab) { tab.opener = null; tab.location.href = result.data.startUrl; } else window.location.href = result.data.startUrl;
    } finally { setOpening(false); }
  }
  const later = record.followUps.reduce((sum, row) => sum + Number(row.count || 0), 0);
  return (
    <Modal open onOpenChange={(next) => { if (!next) onClose(); }} className={own.modal} title={`${batch} welcome email`}
      description={`Sent ${day(record.sentAt)} by ${record.sentByName} to ${people(record.recipientCount - later)}${later ? `, and later to ${people(later)} more` : ""}.`}>
      <SessionSummary record={record} />
      {!data.sessionStarted && (
        <div className={own.actions}>
          <Button onClick={() => void startAsHost()} disabled={opening}><ExternalLink size={15} /> {opening ? "Opening Zoom…" : "Start as host"}</Button>
          <Button variant="ghost" onClick={onMove}><CalendarClock size={15} /> Change time</Button>
          {data.newcomers.length + data.leftOut.length > 0 && <Button variant="ghost" onClick={onNewcomers}><Send size={15} /> Send to new people{data.newcomers.length ? ` (${data.newcomers.length})` : ""}</Button>}
        </div>
      )}
      <DeliverySummary label="Delivery:" counts={counts} query={query} />
      {data.recipients.length > 6 && <div className={legacy.reminderToolbar}><SearchBox value={search} onChange={setSearch} placeholder="Search name or email…" /></div>}
      <ul className={legacy.reminderList}>
        {shown.map((item) => (
          <li key={item.applicationId}>
            <div className={own.row}>
              <Person item={item} />
              <DeliveryBadge delivery={item.delivery} empty="Not sent yet" help={WELCOME_HELP} />
              {!data.sessionStarted && item.delivery?.status === "failed" && item.stillInAudience !== false && <Button variant="ghost" onClick={() => void retry(item)}><RotateCcw size={14} /> Send again</Button>}
            </div>
          </li>
        ))}
        {!shown.length && <li className={legacy.reminderEmpty}>{search ? `No one matches “${search}”.` : "No one yet."}</li>}
      </ul>
      {data.leftOut.length > 0 && <p className={own.note}>Left out: {data.leftOut.map((person) => person.name || person.email).join(", ")}. Use “Send to new people” to include them.</p>}
      <div className={legacy.reminderActions}>
        <Button onClick={onClose}>Done</Button>
      </div>
    </Modal>
  );
}
