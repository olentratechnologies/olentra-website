"use client";

import { useEffect, useState } from "react";
import { CalendarClock, CalendarOff, CalendarPlus, CircleAlert, RefreshCw, Video } from "lucide-react";
import { useInternship } from "../InternshipProvider";
import { useInternQuery } from "../useInternQuery";
import { joinWords, opensLater, portalReady, standupCounts, standupDays, standupReady, zoomUrl } from "@/lib/intern/team-standup.mjs";
import QueryStatus from "./QueryStatus";
import StandupFields from "./StandupFields";
import { Button, EmptyState, Modal, Panel, StatusBadge } from "./DashboardUI";
import common from "./pages.module.css";
import teams from "./teams.module.css";
import attendance from "./attendance.module.css";
import styles from "./team-standup.module.css";

const TZ = "Asia/Kolkata";
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" }) : "—");
const day = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const errorText = (result) => (typeof result.error === "string" ? result.error : "That didn't work. Please try again.");

/**
 * A team's own standup: its mentor (or an admin) picks the days and time, and the portal makes the
 * Zoom meeting, gives everyone a link and records who came. Nobody hosts it. A mentor with a Zoom
 * licence can connect their own meeting instead; then the days and time come from Zoom.
 */
export default function TeamStandup({ team }) {
  const { account, commands, notify } = useInternship();
  const isAdmin = account?.staffRole === "admin";
  const query = useInternQuery("attendance.standup.get", { teamId: team.id });
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState("");
  const data = query.data;
  const standup = data?.standup;
  // Zoom gives out links in the background after a change: follow along for a minute.
  const waiting = standup?.active && !standup.registrationError ? standup.expected - standup.registered - standup.failed.length : 0;
  const { refresh } = query;
  useEffect(() => {
    if (waiting <= 0) return undefined;
    let tries = 0;
    const timer = setInterval(() => { if (++tries >= 12) clearInterval(timer); void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);
  const own = Boolean(standup) && !standup.managed;
  const plan = data?.plan;
  const [now, setNow] = useState(() => Date.now());
  const opens = standup?.join ? opensLater(standup.next, now) : "";
  useEffect(() => {
    if (!opens) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [opens]);
  const blocked = data ? (own ? standupReady(data) : portalReady(data)) : "";
  const ownBlocked = data ? standupReady(data) : "";

  async function run(name, method, params, success) {
    setBusy(name);
    try {
      const result = await commands.teamCommand(method, { teamId: team.id, ...params });
      if (!result.ok) { notify(errorText(result)); return false; }
      notify(success);
      await query.refresh();
      return true;
    } finally { setBusy(""); }
  }

  // The tab opens first, so pop-up blockers allow it.
  async function join() {
    const tab = window.open("", "_blank");
    setBusy("join");
    try {
      const result = await commands.teamCommand("attendance.standup.join", { teamId: team.id });
      const url = result.ok ? zoomUrl(result.data?.joinUrl) : null;
      if (!url) { tab?.close(); notify(result.ok ? "Your meeting link couldn’t be opened. Please tell an admin." : errorText(result)); return; }
      if (tab) { tab.opener = null; tab.location.href = url; } else window.location.assign(url);
    } finally { setBusy(""); }
  }

  if (!data) return <Panel><QueryStatus query={query} label="team standup" /></Panel>;
  return <div className={teams.stack}>
    <QueryStatus query={query} label="team standup" compact />
    {plan && <PlannedStandup plan={plan} running={Boolean(standup)} busy={busy} onChange={() => setDialog("schedule")} onCancel={() => void run("cancel", "attendance.standup.cancelPlan", {}, standup ? "Change cancelled. The standup stays as it was." : "Planned standup cancelled.")} />}
    {!standup ? !plan && (
      <Panel className={attendance.empty}>
        <Video size={32} aria-hidden="true" />
        <h2>No standup yet</h2>
        <p>Pick the days and a time for {team.name}. The portal creates the Zoom meeting, gives everyone their own link and records who comes. Nobody needs to host it.</p>
        {blocked && <p className={attendance.notice}><CircleAlert size={16} aria-hidden="true" /> {blocked}</p>}
        <Button disabled={Boolean(blocked)} onClick={() => setDialog("schedule")}><CalendarPlus size={16} aria-hidden="true" /> Set up standup</Button>
        <p className={styles.alternative}>Have a Zoom licence? <button type="button" className={styles.textButton} disabled={Boolean(ownBlocked)} title={ownBlocked || undefined} onClick={() => setDialog("connect")}>Use your own Zoom meeting</button></p>
      </Panel>
    ) : <>
      <Panel className={attendance.seriesHead}>
        <div>
          <h2>{standup.title} {!standup.active && <StatusBadge status="Paused" />}</h2>
          <p className={attendance.muted}>{standupDays(standup.days)} · {standup.startTime} IST · {standup.durationMinutes} min</p>
          <p className={attendance.muted}>
            {own ? `Zoom meeting ${standup.zoomMeetingId}${standup.hostEmail ? `, hosted by ${standup.hostEmail}` : ""}` : "Run by the portal"} · {standup.registered} of {standup.expected} members have their link{waiting > 0 ? " (preparing the rest)" : ""}
            {standup.lastDate ? ` · ${own ? "last date in Zoom" : "runs until"} ${day(standup.lastDate)}` : ""}
          </p>
        </div>
        <div className={attendance.headActions}>
          {standup.join && standup.active && <Button disabled={Boolean(busy || blocked || opens || !standup.next)} onClick={() => void join()}><Video size={15} aria-hidden="true" /> {busy === "join" ? "Opening…" : opens ? `Join opens ${standup.next.today ? "" : `${day(standup.next.date)}, `}${opens}` : "Join"}</Button>}
          {own ? <>
            <Button variant="secondary" disabled={Boolean(busy || blocked)} onClick={() => void run("refresh", "attendance.standup.save", { zoomMeetingId: standup.zoomMeetingId, title: standup.title }, "Days and time are up to date with Zoom.")}><RefreshCw size={15} aria-hidden="true" /> {busy === "refresh" ? "Updating…" : "Update from Zoom"}</Button>
            <Button variant="secondary" disabled={Boolean(busy || blocked)} onClick={() => setDialog("connect")}>Change meeting</Button>
          </> : <Button variant="secondary" disabled={Boolean(busy || blocked)} onClick={() => setDialog("schedule")}><CalendarClock size={15} aria-hidden="true" /> Change days or time</Button>}
          <Button variant="secondary" disabled={Boolean(busy || (!standup.active && ownBlocked))} onClick={() => setDialog("switch")}>{standup.active ? <><CalendarOff size={15} aria-hidden="true" /> Pause</> : <><CalendarClock size={15} aria-hidden="true" /> Resume</>}</Button>
        </div>
      </Panel>
      {blocked && <p className={attendance.notice}><CircleAlert size={16} aria-hidden="true" /> {blocked}</p>}
      {standup.active && standup.next && <p className={attendance.notice}><CalendarClock size={16} aria-hidden="true" /> <span><strong>{standup.next.today ? "Today" : day(standup.next.date)}, {clock(standup.next.startAt)} IST{standup.next.status === "In progress" ? " (in progress)" : standup.next.status === "Cancelled" ? " (cancelled)" : ""}.</strong> {own
        ? <>The host starts it from Zoom. To change the days or time, edit the meeting in Zoom; the portal picks it up within the hour, or choose Update from Zoom. {!portalReady(data) && <button type="button" className={styles.textButton} onClick={() => setDialog("schedule")}>Let the portal run it instead</button>}</>
        : "Anyone on the team can join from 5 minutes before; nobody hosts it. The room closes 10 minutes after the end."}</span></p>}
      {standup.join?.error && <div className={attendance.readiness} data-ready={false} role="status"><CircleAlert size={18} aria-hidden="true" /><div><strong>Zoom couldn’t give you a link</strong><p>{standup.join.error}</p><small>Choose Join to try again.</small></div></div>}
      {standup.closeError && <div className={attendance.readiness} data-ready={false} role="status"><CircleAlert size={18} aria-hidden="true" /><div><strong>The portal couldn’t close a standup that ran over</strong><p>{standup.closeError}</p><small>Until it can, a room left open may stop the next team from starting.</small></div></div>}
      {standup.registrationError && <div className={attendance.readiness} data-ready={false} role="status"><CircleAlert size={18} aria-hidden="true" /><div><strong>Zoom couldn’t give members their links</strong><p>{standup.registrationError}</p><small>The portal tries again every hour.{own ? " You can also choose Update from Zoom to try now." : ""}</small></div></div>}
      {standup.failed.length > 0 && <div className={attendance.readiness} data-ready={false} role="status">
        <CircleAlert size={18} aria-hidden="true" />
        <div><strong>Zoom couldn’t give {standup.failed.length === 1 ? "one member" : `${standup.failed.length} members`} a link</strong><ul>{standup.failed.map((item) => <li key={item.applicationId}>{item.name}: {item.message}</li>)}</ul><small>The portal tries again every hour. If it keeps failing, an admin can correct their Zoom email on the Attendance page.</small></div>
      </div>}
      <Panel aria-labelledby="standup-history">
        <h2 id="standup-history" className={teams.panelHeading}>Attendance</h2>
        {!standup.autoDecisions && <p className={common.muted}>{standup.autoDecisionsHold
          ? `Interns still see “Pending”, because of ${day(standup.autoDecisionsHold.date)}: ${standup.autoDecisionsHold.reason} ${isAdmin ? "Match them on the Attendance page, or turn on automatic results there." : "An admin can sort this out on the Attendance page."}`
          : standup.autoDecisionsChangedAt ? `An admin turned automatic results off, so interns see “Pending”${isAdmin ? ". You can turn them on again on the Attendance page" : ""}.`
            : "Results are for you only for now. They turn on for interns by themselves after the first standup where everyone is identified."}</p>}
        {data.sessions.length ? <ul className={teams.memberRows}>
          {data.sessions.map((item) => <li key={item.id} className={styles.session}>
            <div className={teams.personText}><strong>{day(item.date)} <StatusBadge status={item.status} /></strong><small>{standupCounts(item)}</small></div>
            <Button variant="ghost" aria-expanded={open === item.id} onClick={() => setOpen(open === item.id ? "" : item.id)}>{open === item.id ? "Hide" : "View"}<span className={teams.srOnly}> attendance for {day(item.date)}</span></Button>
            {open === item.id && <StandupDay teamId={team.id} sessionId={item.id} />}
          </li>)}
        </ul> : <EmptyState title="No standups held yet" description="Each day appears here two hours before it starts." />}
      </Panel>
    </>}
    {dialog === "schedule" && <ScheduleDialog team={team} data={data} run={run} onOwn={ownBlocked || own ? null : () => setDialog("connect")} onClose={() => setDialog(null)} />}
    {dialog === "connect" && <ConnectDialog team={team} standup={standup} email={isAdmin ? "" : account?.email} limits={isAdmin ? null : data.limits} memberCount={data.team.memberCount} run={run} onClose={() => setDialog(null)} />}
    {dialog === "switch" && <SwitchDialog on={standup.active} busy={busy === "switch"} onClose={() => setDialog(null)} onConfirm={async (reason) => { if (await run("switch", "attendance.standup.switch", { on: !standup.active, reason }, standup.active ? "Standups are paused." : "Standups are back on.")) setDialog(null); }} />}
  </div>;
}

/** Days and a time that aren't in Zoom yet: what the standup is waiting for, or why Zoom refused. */
function PlannedStandup({ plan, running, busy, onChange, onCancel }) {
  return <Panel className={attendance.seriesHead}>
    <div>
      <h2>{running ? "Change waiting" : "Standup planned"} <StatusBadge status={plan.error ? "Needs attention" : "Waiting"} /></h2>
      <p className={attendance.muted}>{standupDays(plan.days)} · {plan.startTime} IST · {plan.durationMinutes} min</p>
      <p className={attendance.muted}>{plan.missing.length
        ? `It starts by itself once the team has ${joinWords(plan.missing)}.`
        : plan.error ? `${plan.error} The portal keeps trying.` : "Creating it in Zoom. This takes a minute or two."}</p>
    </div>
    <div className={attendance.headActions}>
      <Button variant="secondary" disabled={Boolean(busy)} onClick={onChange}><CalendarClock size={15} aria-hidden="true" /> Change</Button>
      <Button variant="ghost" disabled={Boolean(busy)} onClick={onCancel}>{busy === "cancel" ? "Cancelling…" : "Cancel"}</Button>
    </div>
  </Panel>;
}

/** Days, time and length for a standup the portal runs, checking as you go that the time is free. */
function ScheduleDialog({ team, data, run, onOwn, onClose }) {
  const { commands } = useInternship();
  const standup = data.standup;
  const [slot, setSlot] = useState({ days: data.offer.days, startTime: data.offer.startTime, durationMinutes: data.offer.durationMinutes });
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const slotKey = JSON.stringify(slot);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      const result = await commands.teamRead("attendance.standup.free", { teamId: team.id, ...JSON.parse(slotKey) });
      if (current) setCheck({ key: slotKey, ...(result.ok ? result.data : { free: false, next: null, problem: errorText(result) }) });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [commands, slotKey, team.id]);
  const checked = check?.key === slotKey ? check : null;
  async function submit(event) {
    event.preventDefault();
    if (busy || !checked?.free) return;
    setBusy(true);
    try {
      if (await run("schedule", "attendance.standup.schedule", slot, standup ? "Saved. The team is being told about the new time." : `Saved. ${team.name}’s standup is being set up.`)) onClose();
    } finally { setBusy(false); }
  }
  return <Modal open onOpenChange={(value) => { if (!value && !busy) onClose(); }} title={standup ? "Change the standup" : "Set up the team standup"} description={`Pick when ${team.name} meets. The portal takes care of Zoom.`}>
    <form className={teams.stack} onSubmit={submit}>
      <StandupFields value={slot} onChange={setSlot} limits={data.limits} />
      <p className={styles.check} role="status" data-ok={checked ? checked.free : undefined}>
        {!checked ? "Checking that this time is free…" : checked.free ? `This time is free.${checked.startsOn ? ` Today’s standup stays as it was, so the new time starts on ${day(checked.startsOn)}.` : ""}` : checked.problem || <>Another meeting uses this time. {checked.next ? <button type="button" className={styles.textButton} onClick={() => setSlot({ ...slot, startTime: checked.next })}>Use {checked.next}, the next free time</button> : "There’s no free time left on these days."}</>}
      </p>
      <p className={common.muted}>{standup?.managed ? "Everyone gets a new link and an updated calendar invite. Older links may stop working." : standup ? "The portal makes a new Zoom meeting, and everyone gets a new link. Your own Zoom meeting stays in Zoom until you delete it." : "Members and the mentor get a calendar invite. Keep it short: 15 minutes is ideal."}</p>
      {onOwn && <p className={styles.alternative}>Have a Zoom licence? <button type="button" className={styles.textButton} disabled={busy} onClick={onOwn}>Use your own Zoom meeting</button></p>}
      <div className={common.formActions}><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !checked?.free}>{busy ? "Saving…" : standup ? "Save changes" : "Start standups"}</Button></div>
    </form>
  </Modal>;
}

function StandupDay({ teamId, sessionId }) {
  const query = useInternQuery("attendance.standup.session", { teamId, sessionId });
  const data = query.data;
  if (!data) return <div className={styles.day}><QueryStatus query={query} label="attendance" compact /></div>;
  return <div className={styles.day}>
    {data.unidentified > 0 && <p className={common.muted}>{data.unidentified === 1 ? "One person" : `${data.unidentified} people`} in the meeting couldn’t be identified. An admin can match them; until then, missing members aren’t marked absent.</p>}
    {data.items.length ? <table className={common.table}>
      <thead><tr><th>Member</th><th>Result</th><th>Joined</th><th>Time</th></tr></thead>
      <tbody>{data.items.map((item) => {
        // Until the meeting is over, someone still in it has no result yet.
        const result = !data.final && item.connectedNow ? "In the meeting" : item.status === "Pending" && item.calculatedStatus ? item.calculatedStatus : item.status;
        return <tr key={item.applicationId}>
          <td>{item.name}{!item.expected && <small> (not expected)</small>}</td>
          <td><StatusBadge status={result} />{item.excusedOrCorrected && <small> set by an admin</small>}</td>
          <td>{clock(item.firstJoinAt)}</td>
          <td>{item.creditedSeconds == null ? "—" : `${Math.round(item.creditedSeconds / 60)} min`}</td>
        </tr>;
      })}</tbody>
    </table> : <p className={common.muted}>Nobody was expected on this day.</p>}
  </div>;
}

/** Two steps: find the Zoom meeting, then confirm the days and time read from it. */
function ConnectDialog({ team, standup, email, limits, memberCount, run, onClose }) {
  const { commands } = useInternship();
  const [meetingId, setMeetingId] = useState("");
  const [title, setTitle] = useState(standup?.title || `${team.name} standup`);
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (found) {
        if (await run("save", "attendance.standup.save", { zoomMeetingId: meetingId, title: title.trim() }, `${team.name}’s standup is ready. Zoom is sending each member their link.`)) onClose();
        return;
      }
      const result = await commands.teamCommand("attendance.standup.preview", { teamId: team.id, zoomMeetingId: meetingId });
      if (result.ok) setFound(result.data); else setError(errorText(result));
    } finally { setBusy(false); }
  }
  return <Modal open onOpenChange={(value) => { if (!value && !busy) onClose(); }} title={standup ? "Change the Zoom meeting" : "Use your own Zoom meeting"} description={found ? "Check this is the right meeting." : "First create the meeting in Zoom, then enter its ID here."}>
    <form className={teams.stack} onSubmit={submit}>
      {!found ? <>
        <ol className={styles.steps}>
          <li>In Zoom, schedule a new meeting just for this team{email ? <>, signed in as <strong>{email}</strong></> : ""}.</li>
          <li>Tick <strong>Recurring meeting</strong>, choose Daily or Weekly with a set time, and set an end date.</li>
          {limits && <li>Use {limits.maxMinutes} minutes or less (15 is ideal), at least {memberCount === 1 ? limits.minDaysSolo : limits.minDays} days a week, between {limits.earliest} and {limits.latest} IST.</li>}
        </ol>
        <label className={common.field}>Zoom meeting ID<input required autoFocus inputMode="numeric" placeholder="812 3456 7890" maxLength={20} value={meetingId} onChange={(event) => setMeetingId(event.target.value)} /></label>
      </> : <>
        <dl className={teams.keyFacts}>
          <div><dt>Zoom meeting</dt><dd>{found.topic || "Untitled"}</dd></div>
          <div><dt>Days</dt><dd>{standupDays(found.days)}</dd></div>
          <div><dt>Time</dt><dd>{found.startTime} IST, {found.durationMinutes} min</dd></div>
          <div><dt>Members</dt><dd>{found.expected}</dd></div>
        </dl>
        <label className={common.field}>Title interns see<input required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <p className={common.muted}>Zoom will email each member their own link. They’ll also get a notice in the portal and a calendar invite.{!found.registrationOn && " This also turns on registration for the Zoom meeting, which removes anyone already registered in it."}{found.replaces && ` Links to the previous Zoom meeting will no longer show in the portal.${standup?.managed ? "" : " Delete that meeting in Zoom so nobody joins it."}`}</p>
      </>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div className={common.formActions}>
        <Button variant="ghost" disabled={busy} onClick={found ? () => setFound(null) : onClose}>{found ? "Back" : "Cancel"}</Button>
        <Button type="submit" disabled={busy || !meetingId.trim() || (found && !title.trim())}>{busy ? (found ? "Saving…" : "Checking…") : found ? (standup ? "Use this meeting" : "Start standups") : "Find meeting"}</Button>
      </div>
    </form>
  </Modal>;
}

function SwitchDialog({ on, busy, onClose, onConfirm }) {
  const [reason, setReason] = useState("");
  return <Modal open onOpenChange={(value) => { if (!value && !busy) onClose(); }} title={on ? "Pause standups?" : "Resume standups?"} description={on ? "Members stop seeing the standup and nobody is marked absent. A standup today is cancelled if nobody has joined yet. The meeting stays in Zoom." : "Members see the standup again and attendance is taken. Paused days never count."}>
    <form className={teams.stack} onSubmit={(event) => { event.preventDefault(); void onConfirm(reason.trim()); }}>
      <label className={common.field}>Note for the activity log (optional)<input value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} placeholder={on ? "For example: exam week" : ""} /></label>
      <div className={common.formActions}><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" variant={on ? "danger" : "primary"} disabled={busy}>{busy ? "Saving…" : on ? "Pause standups" : "Resume standups"}</Button></div>
    </form>
  </Modal>;
}
