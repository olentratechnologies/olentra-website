"use client";

import { useEffect, useMemo, useState } from "react";
import { CalendarClock, PartyPopper, RotateCcw, Send, TriangleAlert } from "lucide-react";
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
 * A batch's welcome email and first session (Offers → Follow-ups). It goes once, to everyone in the
 * batch (top bar) who accepted an offer, with the session's time, meeting link and a calendar
 * invite. After that the card shows who got it, and "Send to new people" reaches only those who
 * accepted since. The whole batch, full-time and part-time together, whatever this page shows.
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
    detail = `Sent ${day(record.sentAt)} to ${people(record.recipientCount)}`;
    mode = count && !data.sessionStarted ? "newcomers" : "view";
    action = mode === "newcomers" ? `Send to ${people(count)} new` : "View who got it";
  }
  const loading = chosen && !data && !status.error;
  return (
    <>
      <article className={styles.followCard} data-due={(mode === "compose" && count > 0) || mode === "newcomers" || undefined}>
        <div className={styles.followTop}>
          <span className={cx(kitStyles.toned, styles.followIcon)} data-tone="accent" aria-hidden="true"><PartyPopper size={17} /></span>
          <span className={styles.followStage}>After accepting</span>
        </div>
        <h3 className={styles.followTitle}>Welcome &amp; first session</h3>
        <p className={styles.followText}>{chosen ? "Once per batch: welcome everyone who accepted and invite them to the first session." : "Pick one batch in the top bar. Each batch’s welcome email goes once to everyone who accepted."}</p>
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
      {data && dialog === "compose" && <ComposeDialog batch={batch} data={data} onClose={() => setDialog(null)} onSent={() => { setDialog("view"); void status.refresh(); }} />}
      {data?.record && dialog === "newcomers" && <NewcomersDialog batch={batch} data={data} onClose={() => setDialog(null)} onSent={() => { setDialog("view"); void status.refresh(); }} />}
      {data?.record && dialog === "view" && <SentDialog batch={batch} data={data} query={status} onClose={() => setDialog(null)} onNewcomers={() => setDialog("newcomers")} />}
    </>
  );
}

/** The batch name, typed to confirm a send that can't be taken back. */
function ConfirmBatch({ batch, value, onChange }) {
  return (
    <label className={cx(common.field, own.confirm)}>
      <span>Type <b>{batch}</b> to confirm</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={batch} autoComplete="off" spellCheck={false} />
    </label>
  );
}
const matches = (batch, value) => value.trim().replace(/\s+/g, " ").toLowerCase() === batch.toLowerCase();

function RecipientList({ items, search, onSearch, retry }) {
  const shown = searchItems(items, search);
  return (
    <>
      {items.length > 6 && <div className={legacy.reminderToolbar}><SearchBox value={search} onChange={onSearch} placeholder="Search name or email…" /></div>}
      <ul className={legacy.reminderList}>
        {shown.map((item) => (
          <li key={item.applicationId}>
            <div className={own.row}>
              <span><strong>{item.name || item.email}</strong><small>{item.email}{item.program ? ` · ${item.program}` : ""}{item.startOn ? ` · starts ${civil(item.startOn)}` : ""}{item.round === "late" ? " · sent later" : ""}{item.stillInAudience === false ? " · no longer in the batch" : ""}</small></span>
              {"delivery" in item && <DeliveryBadge delivery={item.delivery} empty="Not sent yet" help={WELCOME_HELP} />}
              {retry && item.delivery?.status === "failed" && item.stillInAudience !== false && <Button variant="ghost" onClick={() => retry(item)}><RotateCcw size={14} /> Send again</Button>}
            </div>
          </li>
        ))}
        {!shown.length && <li className={legacy.reminderEmpty}>{search ? `No one matches “${search}”.` : "No one yet."}</li>}
      </ul>
    </>
  );
}

function SessionSummary({ record }) {
  return (
    <dl className={own.summary}>
      <div><dt>Session</dt><dd>{record.session.title}</dd></div>
      <div><dt>When</dt><dd>{istTime(record.session.startsAt)} · {record.session.minutes} min</dd></div>
      <div><dt>Link</dt><dd className={own.link}>{record.session.meetingUrl}</dd></div>
      {record.note && <div><dt>Note</dt><dd>{record.note}</dd></div>}
    </dl>
  );
}

function ComposeDialog({ batch, data, onClose, onSent }) {
  const { commands, notify } = useDashboard();
  const [form, setForm] = useState({ title: `${batch} introduction session`, date: "", time: "18:00", minutes: 60, meetingUrl: "", note: "" });
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: field === "minutes" ? Number(event.target.value) : event.target.value }));
  const session = useMemo(() => ({ title: form.title, startsAt: startsAt(form.date, form.time), minutes: form.minutes, meetingUrl: form.meetingUrl.trim() }), [form]);
  const complete = Boolean(form.title.trim() && session.startsAt && session.meetingUrl);
  const total = data.audience.length;

  // The preview follows the form, a moment after typing stops.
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
      notify(`Test email on its way to ${result.data.to}. Check its Join button and calendar invite.`);
    } finally { setBusy(""); }
  }
  async function send() {
    setBusy("send"); setError("");
    try {
      const result = await commands.sendBatchWelcome({ batch, session, note: form.note, confirm });
      if (!result.ok) { setError(errorText(result, "Couldn’t send the welcome email.")); return; }
      notify(`${batch} welcome email queued for ${people(result.data.queued)}. Watch it go out in the Sending emails bar.`);
      onSent();
    } finally { setBusy(""); }
  }
  return (
    <Modal open onOpenChange={(next) => { if (!next && !busy) onClose(); }} className={own.modal} title={`Welcome ${batch} and invite them to the first session`}
      description={`This goes once, to the ${people(total)} in ${batch} who accepted an offer. Afterwards it can only go to people who accept later.`}>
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
        <label className={common.field}>Meeting link<input type="url" inputMode="url" value={form.meetingUrl} placeholder="https://zoom.us/j/…" onChange={set("meetingUrl")} /></label>
        <label className={cx(common.field, own.wide)}>Note from the team (optional)<textarea rows={2} maxLength={1000} value={form.note} onChange={set("note")} placeholder="For example: please install Zoom and keep your student ID handy." /></label>
      </div>

      <details className={own.recipients}>
        <summary>Who gets it: {people(total)}</summary>
        <RecipientList items={data.audience} search={search} onSearch={setSearch} />
      </details>

      <section className={own.previewBox} aria-label="Email preview">
        <div className={own.previewHead}>
          <span>Preview{preview?.previewFor ? ` for ${preview.previewFor.name || preview.previewFor.email}` : ""}</span>
          {preview && <small>Subject: {preview.subject}</small>}
        </div>
        {preview ? <iframe className={own.preview} title="Welcome email preview" sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} />
          : <p className={own.previewEmpty}>{previewError || "Fill in the date, start time and meeting link to see the email."}</p>}
        <p className={own.previewFoot}><CalendarClock size={14} aria-hidden="true" /> Each email has a calendar invite attached. Edit the wording in Settings → Templates → “Batch welcome &amp; first session”.</p>
      </section>

      <ConfirmBatch batch={batch} value={confirm} onChange={setConfirm} />
      {error && <p className={own.error} role="alert">{error}</p>}
      <div className={legacy.reminderActions}>
        <Button variant="ghost" onClick={() => void test()} disabled={Boolean(busy) || !complete}>{busy === "test" ? "Sending test…" : "Send a test to me"}</Button>
        <Button variant="ghost" onClick={onClose} disabled={Boolean(busy)}>Cancel</Button>
        <Button onClick={() => void send()} disabled={Boolean(busy) || !complete || !preview || !matches(batch, confirm)}><Send size={15} /> {busy === "send" ? "Sending…" : `Send to ${people(total)}`}</Button>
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
  const total = data.newcomers.length;
  async function send() {
    setBusy(true); setError("");
    try {
      const result = await commands.sendBatchWelcomeNewcomers({ batch, confirm });
      if (!result.ok) { setError(errorText(result, "Couldn’t send it.")); return; }
      notify(`${batch} welcome email queued for ${people(result.data.queued)} who accepted since.`);
      onSent();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(next) => { if (!next && !busy) onClose(); }} className={own.modal} title={`Send ${batch}’s welcome to new people`}
      description={`The same email and session as before, to the ${people(total)} who accepted since it was sent. Nobody gets it twice.`}>
      <SessionSummary record={data.record} />
      <RecipientList items={data.newcomers} search={search} onSearch={setSearch} />
      <ConfirmBatch batch={batch} value={confirm} onChange={setConfirm} />
      {error && <p className={own.error} role="alert">{error}</p>}
      <div className={legacy.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void send()} disabled={busy || !total || !matches(batch, confirm)}><Send size={15} /> {busy ? "Sending…" : `Send to ${people(total)}`}</Button>
      </div>
    </Modal>
  );
}

function SentDialog({ batch, data, query, onClose, onNewcomers }) {
  const { commands, notify } = useDashboard();
  const [search, setSearch] = useState("");
  const { record } = data;
  const { counts } = deliveryTally(data.recipients);
  async function retry(item) {
    const result = await commands.retryBatchWelcome({ batch, applicationId: item.applicationId });
    if (!result.ok) { notify(errorText(result, "Couldn’t send it again.")); return; }
    notify(`Sending ${item.name || item.email}’s welcome email again.`);
    await query.refresh();
  }
  const later = record.followUps.reduce((sum, row) => sum + Number(row.count || 0), 0);
  return (
    <Modal open onOpenChange={(next) => { if (!next) onClose(); }} className={own.modal} title={`${batch} welcome email`}
      description={`Sent ${day(record.sentAt)} by ${record.sentByName} to ${people(record.recipientCount - later)}${later ? `, and later to ${people(later)} more` : ""}.`}>
      <SessionSummary record={record} />
      <DeliverySummary label="Delivery:" counts={counts} query={query} />
      <RecipientList items={data.recipients} search={search} onSearch={setSearch} retry={data.sessionStarted ? null : retry} />
      <div className={legacy.reminderActions}>
        {data.newcomers.length > 0 && !data.sessionStarted && <Button variant="ghost" onClick={onNewcomers}><Send size={15} /> Send to {people(data.newcomers.length)} new</Button>}
        <Button onClick={onClose}>Done</Button>
      </div>
    </Modal>
  );
}
