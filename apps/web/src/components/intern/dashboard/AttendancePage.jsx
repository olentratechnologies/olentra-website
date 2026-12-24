"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BarChart3, CalendarCheck, CalendarPlus, CalendarDays, CalendarOff, CheckCircle2, CircleAlert, Fingerprint, Mail, Plus, RefreshCw, Settings2, Stethoscope, UserPlus } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, EmptyState, Modal, PageHeader, Panel, StatCards, StatusBadge } from "./DashboardUI";
import { ScheduleBadge, ScheduleSwitch, useScheduleSwitch } from "./ScheduleSplit";
import { useBatchScope } from "./BatchScope";
import { ALL_BATCHES, scopeParams } from "@/lib/intern/batch-scope.mjs";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import common from "./pages.module.css";
import offerStyles from "./offers.module.css";
import styles from "./attendance.module.css";
import { AttendanceReports, AttendanceSessions, AutoDecisions } from "./AttendanceRecords";
import { joinWords, standupDays } from "@/lib/intern/team-standup.mjs";
import StandupPlanner, { useStandupPlanner } from "./StandupPlanner";
import standupStyles from "./team-standup.module.css";
import { KitProvider, LockedState, Segmented, TabSet, useUrlParam } from "./kit";

const WEBHOOK_URL = "https://ws.olentratechnologies.com/integrations/zoom/webhook";
const SCOPES = [
  "meeting:read:meeting:admin", "meeting:update:meeting:admin", "meeting:write:registrant:admin", "meeting:read:list_registrants:admin", "meeting:delete:registrant:admin",
  "meeting:read:list_past_instances:admin", "meeting:read:list_past_participants:admin", "report:read:list_meeting_participants:admin",
];
const EVENTS = ["meeting.started", "meeting.ended", "meeting.participant_joined", "meeting.participant_jbh_joined", "meeting.participant_left", "meeting.participant_joined_waiting_room", "meeting.participant_left_waiting_room"];
const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit" }) : "—");
const errorText = (result, fallback) => (typeof result.error === "string" ? result.error : fallback);
const shortDay = (date) => (date ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" }) : "");
const syncSummary = (data) => [
  `Registered ${data.registered}`,
  data.updated ? `re-registered ${data.updated}` : "",
  `already registered ${data.alreadyRegistered}`,
  data.needsUpdate ? `${data.needsUpdate} need re-registering (only when you choose them)` : "",
  data.ended ? `${data.ended} finished their internship` : "",
  data.noMeetings ? `${data.noMeetings} have no meeting inside their dates` : "",
  data.failed ? `${data.failed} failed: ${data.errors?.[0]?.message || ""}` : "",
  data.waiting ? `${data.waiting} waiting until tomorrow (Zoom's daily limit)` : "",
].filter(Boolean).join(", ") + ".";
const teamStandupHref = (teamId) => `/intern/dashboard/teams/${encodeURIComponent(teamId)}?tab=standup`;
const audience = (eligibility) => `${eligibility?.batches?.length ? eligibility.batches.join(", ") : "All batches"} · ${eligibility?.schedules?.length ? eligibility.schedules.map(scheduleLabel).join(" & ") : "Full-time & Part-time"}${eligibility?.skipTeamStandups ? " · except teams with their own standup" : ""}`;

/**
 * Zoom attendance for interns: connect Zoom, describe the daily meeting, register interns for their
 * personal join links, then follow each day's attendance (live during the meeting, final after
 * Zoom's participant list is synced), resolve unidentified participants, correct records and run
 * reports. Automatic Present/Late/Absent is switched on per meeting only after the identity check.
 */
export default function AttendancePage() {
  const { account } = useDashboard();
  const { batch } = useBatchScope();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  const query = useInternQuery("attendance.setup", {}, { enabled: isAdmin });
  const [editing, setEditing] = useState(null);
  // The open meeting, its section and the chosen day live in the address bar (?meeting=, ?section=, ?day=).
  const [openId, setOpenIdParam] = useUrlParam("meeting");
  const [section, setSection] = useUrlParam("section", "attendance");
  const [day, setDay] = useUrlParam("day");
  const setOpenId = (id) => { setOpenIdParam(id); setDay(""); };
  if (!isAdmin) return <div className={common.page}><PageHeader title="Attendance" description="Daily Zoom meeting attendance for interns." /><Panel><LockedState what="attendance (admins only)" /></Panel></div>;
  const data = query.data;
  const series = data?.series || [];
  const found = series.find((item) => item.id === openId);
  // Team standups are opened from their own table, so many teams don't crowd the batch meetings.
  const batchSeries = series.filter((item) => !item.teamId);
  const open = found || batchSeries[0] || null;
  const openTeam = open?.teamId ? (data?.teams || []).find((team) => team.id === open.teamId) : null;
  const missing = Boolean(openId && data && !found);
  return (
    <KitProvider>
    <div className={common.page}>
      <PageHeader title="Attendance" description="Daily Zoom meeting attendance for interns: who joined, when, for how long, and who was late or absent. Interns join through their own link from the portal; only their Zoom connection is recorded.">
        <Button onClick={() => setEditing("new")} disabled={!data}><Plus size={16} /> Add meeting</Button>
      </PageHeader>
      <QueryStatus query={query} label="attendance setup" compact />
      {data && <Connection data={data} />}
      {data && !batchSeries.length && !open && (
        <Panel className={styles.empty}>
          <CalendarCheck size={32} />
          <h2>No meeting yet</h2>
          <p>Add your daily Zoom meeting: its meeting ID, start time, length, days and which interns it&apos;s for.</p>
          <Button onClick={() => setEditing("new")}><Plus size={16} /> Add meeting</Button>
        </Panel>
      )}
      {missing && open && <p className={styles.notice} role="status"><CircleAlert size={16} /> The meeting in this link isn&apos;t set up any more. Showing “{open.title}”.</p>}
      {(batchSeries.length > 1 || (open?.teamId && batchSeries.length > 0)) && (
        <div className={styles.seriesPicker}>
          <Segmented label="Meetings" value={open?.id || ""} onChange={setOpenId} items={[...batchSeries, ...(open?.teamId ? [open] : [])].map((item) => ({ value: item.id, label: item.title }))} />
        </div>
      )}
      {open && <SeriesPanel key={open.id} series={open} team={openTeam} connection={data.connection} batches={data.batches || []} section={section} onSection={setSection} day={missing ? "" : day} onDay={setDay} onEdit={() => setEditing(open)} onChanged={() => query.refresh()} />}
      {data && (data.teams.length > 0 || data.standupHost) && <TeamStandups batch={batch} teams={data.teams.filter((team) => batch === ALL_BATCHES || team.batch === batch)} series={series} host={data.standupHost} zoomReady={data.connection.zoom && data.connection.linkKey} onChanged={() => query.refresh()} openId={open?.id} onOpen={(id) => { setOpenId(id); window.scrollTo({ top: 0, behavior: "smooth" }); }} />}
      {editing && <SeriesDialog series={editing === "new" ? null : editing} batches={data?.batches || []} onClose={() => setEditing(null)} onSaved={async (saved) => { setEditing(null); if (saved.id !== open?.id) setOpenId(saved.id); await query.refresh(); }} />}
    </div>
    </KitProvider>
  );
}

/** What a team's standup is, or what it's waiting for. */
function standupCell(team, item) {
  if (team.plan) {
    const when = `${standupDays(team.plan.days)}, ${team.plan.startTime} IST`;
    return [when, team.plan.missing.length ? `Starts once the team has ${joinWords(team.plan.missing)}` : team.plan.error ? "Zoom refused it; trying again" : "Being set up"];
  }
  if (!item) return team.status === "Active" ? ["Not set up", ""] : ["—", ""];
  return [item.active ? `${standupDays(item.days)}, ${item.startTime} IST` : "Paused", item.autoDecisions ? "Automatic results on" : item.autoDecisionsHold ? `Results waiting: ${item.autoDecisionsHold.reason}` : item.autoDecisionsChangedAt ? "Automatic results off" : "Results turn on after the first clean standup"];
}

/**
 * Every team in the top-bar batch and its standup, so gaps are easy to see. The portal runs standups on one company Zoom
 * account, chosen here once; "Set up all" plans them for each of those teams that has none.
 */
function TeamStandups({ batch, teams, series, host, zoomReady, onChanged, openId, onOpen }) {
  const [dialog, setDialog] = useState("");
  const without = teams.filter((team) => team.status === "Active" && !team.seriesId && !team.plan && team.memberCount);
  const byId = new Map(series.map((item) => [item.id, item]));
  const active = teams.filter((team) => team.status === "Active");
  const running = active.filter((team) => byId.get(team.seriesId)?.active).length;
  return (
    <Panel aria-labelledby="team-standups">
      <div className={standupStyles.panelHead}>
        <div>
          <h2 id="team-standups" className={standupStyles.heading}>Team standups</h2>
          <p className={styles.muted}>{teams.length ? `${running} of ${active.length} active ${active.length === 1 ? "team has" : "teams have"} a standup running.` : `No teams${batch === ALL_BATCHES ? "" : ` in ${batch}`} yet.`} {host?.hostEmail ? <>Hosted by {host.hostEmail}. <button type="button" className={standupStyles.textButton} onClick={() => setDialog("host")}>Change</button></> : ""}</p>
        </div>
        {host?.hostEmail && without.length > 0 && <Button disabled={!zoomReady} onClick={() => setDialog("all")}><CalendarPlus size={16} aria-hidden="true" /> Set up all ({without.length})</Button>}
      </div>
      {!host?.hostEmail && <div className={styles.readiness} data-ready={false}><CircleAlert size={18} aria-hidden="true" /><div><strong>Choose the Zoom account that hosts standups</strong><p>The portal creates every team&apos;s standup on this one account, so nobody has to host. Use a licensed account, and keep it for the portal: a meeting you schedule there yourself could block a standup.</p><span className={styles.headActions}><Button onClick={() => setDialog("host")}>Choose account</Button></span></div></div>}
      {dialog === "host" && <StandupHostDialog host={host} onClose={() => setDialog("")} onSaved={async () => { setDialog(""); await onChanged(); }} />}
      {dialog === "all" && <SetUpAllDialog teams={without} onClose={() => setDialog("")} onSaved={async () => { setDialog(""); await onChanged(); }} />}
      {teams.length > 0 && <div className={standupStyles.teamTable}>
        <table className={common.table}>
          <thead><tr><th>Team</th><th>Mentor</th><th>Standup</th><th>Have their link</th><th><span className={common.srOnly}>Actions</span></th></tr></thead>
          <tbody>
            {teams.map((team) => {
              const item = byId.get(team.seriesId);
              const [when, note] = standupCell(team, item);
              return (
                <tr key={team.id} aria-current={item && item.id === openId ? "true" : undefined}>
                  <td><span className={styles.cellStack}>{team.name}<small>{[team.batch, `${team.memberCount} ${team.memberCount === 1 ? "member" : "members"}`, team.status === "Archived" ? "Archived" : ""].filter(Boolean).join(" · ")}</small></span></td>
                  <td>{team.mentorName || "No mentor"}</td>
                  <td><span className={styles.cellStack}>{when}{note && <small>{note}</small>}</span></td>
                  <td>{item ? `${item.registeredCount} of ${item.eligibleCount}` : "—"}</td>
                  <td><span className={styles.headActions}>{item && <Button variant="ghost" onClick={() => onOpen(item.id)} aria-label={`Open attendance for ${team.name}`}>Attendance</Button>}<Link className={standupStyles.link} href={teamStandupHref(team.id)}>{item ? "Manage" : "Open team"}<span className={common.srOnly}> {team.name}</span></Link></span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>}
    </Panel>
  );
}

function StandupHostDialog({ host, onClose, onSaved }) {
  const { commands, notify } = useDashboard();
  const [email, setEmail] = useState(host?.hostEmail || host?.suggested || "");
  const [busy, setBusy] = useState(false);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await commands.teamCommand("attendance.standups.host", { email: email.trim() });
      if (!result.ok) { notify(errorText(result, "Couldn't save the account.")); return; }
      notify("Standups will be hosted by this account.");
      await onSaved();
    } finally { setBusy(false); }
  }
  return <Modal open onOpenChange={(value) => { if (!value && !busy) onClose(); }} title="Zoom account for standups" description="A licensed user in your company's Zoom account. Nobody needs to sign in or start the meetings.">
    <form className={standupStyles.fields} onSubmit={save}>
      <label className={common.field}>Zoom email<input type="email" required autoFocus maxLength={200} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      {host?.hostEmail && <p className={styles.muted}>Standups already running stay on {host.hostEmail} until their days or time change.</p>}
      <div className={common.formActions}><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !email.trim()}>{busy ? "Saving…" : "Save"}</Button></div>
    </form>
  </Modal>;
}

/** Plans a standup for every active team that has none. */
function SetUpAllDialog({ teams, onClose, onSaved }) {
  const { commands, notify } = useDashboard();
  const planner = useStandupPlanner(teams.map((team) => ({ key: team.id, name: team.name, memberCount: team.memberCount })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true); setError("");
    try {
      const result = await commands.teamCommand("attendance.standups.save", { items: planner.items.map(({ key, ...slot }) => ({ teamId: key, ...slot })) });
      if (!result.ok) { setError(errorText(result, "Couldn't set up the standups.")); return; }
      notify(`${result.data.planned} ${result.data.planned === 1 ? "standup" : "standups"} planned. They're created over the next few minutes.`);
      await onSaved();
    } finally { setBusy(false); }
  }
  return <Modal open onOpenChange={(value) => { if (!value && !busy) onClose(); }} title="Set up all standups" description="Each team gets its own time on the company's Zoom account. A team without a mentor or project starts once it has both.">
    <div className={standupStyles.fields}>
      <StandupPlanner planner={planner} />
      {error && <p role="alert" className={standupStyles.error}>{error}</p>}
      <div className={common.formActions}><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || !planner.ready} onClick={() => void save()}>{busy ? "Saving…" : `Set up ${planner.items.length} ${planner.items.length === 1 ? "standup" : "standups"}`}</Button></div>
    </div>
  </Modal>;
}

function Check({ ok, label, detail }) {
  return (
    <li className={styles.check} data-ok={ok}>
      {ok ? <CheckCircle2 size={18} /> : <CircleAlert size={18} />}
      <span><strong>{label}</strong><small>{detail}</small></span>
    </li>
  );
}

function Connection({ data }) {
  const { connection, events } = data;
  const ready = connection.zoom && connection.webhook && connection.linkKey;
  const [guide, setGuide] = useState(!ready);
  return (
    <Panel className={styles.connection}>
      <div className={styles.connectionHead}>
        <h2><Settings2 size={18} /> Zoom connection</h2>
        <Button variant="ghost" onClick={() => setGuide((value) => !value)}>{guide ? "Hide setup guide" : "Show setup guide"}</Button>
      </div>
      <ul className={styles.checks}>
        <Check ok={connection.zoom} label="Zoom API" detail={connection.zoom ? "Connected with the Server-to-Server OAuth app." : "Off: set ZOOM_ENABLED=on, ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET on the server."} />
        <Check ok={connection.webhook} label="Live events (webhook)" detail={connection.webhook ? `Signed events are accepted. ${events.total} received${events.lastAt ? `, last ${when(events.lastAt)} (${events.lastEvent})` : ""}.` : "Off: set ZOOM_WEBHOOK_SECRET_TOKEN from the app's Feature page."} />
        <Check ok={connection.linkKey} label="Join link encryption" detail={connection.linkKey ? "Personal join links are stored encrypted." : "Off: set ATTENDANCE_LINK_KEY (32 random bytes, base64) so join links can be stored encrypted."} />
      </ul>
      {guide && (
        <ol className={styles.guide}>
          <li><strong>Create the app.</strong> In the Zoom App Marketplace (signed in as the account owner or an admin): Develop → Build App → <em>Server-to-Server OAuth</em>. Name it “Olentra Attendance”.</li>
          <li><strong>Add these scopes</strong> (and nothing broader):<div className={styles.codeList}>{SCOPES.map((scope) => <code key={scope}>{scope}</code>)}</div></li>
          <li><strong>Turn on Event Subscriptions</strong> (Feature tab). Endpoint URL: <code>{WEBHOOK_URL}</code>. Events:<div className={styles.codeList}>{EVENTS.map((event) => <code key={event}>{event}</code>)}</div>Click <em>Validate</em> only after the secret below is on the server.</li>
          <li><strong>Put the credentials on the server</strong> (never in chat or Git): <code>ZOOM_ENABLED=on</code>, <code>ZOOM_ACCOUNT_ID</code>, <code>ZOOM_CLIENT_ID</code>, <code>ZOOM_CLIENT_SECRET</code>, <code>ZOOM_WEBHOOK_SECRET_TOKEN</code>, and <code>ATTENDANCE_LINK_KEY</code> (generate with <code>openssl rand -base64 32</code>). Then restart the realtime service and activate the app.</li>
          <li><strong>The meeting:</strong> a recurring meeting with a <em>fixed time</em> (daily or weekly), hosted by a licensed (Pro) user. “Check Zoom meeting” below tells you what to change, and can turn registration on for you.</li>
        </ol>
      )}
    </Panel>
  );
}

const SECTIONS = ["attendance", "reports", "registrations", "identity"];

function SeriesPanel({ series, team, connection, batches, section, onSection, day, onDay, onEdit, onChanged }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState("");
  const tab = SECTIONS.includes(section) ? section : "attendance";
  const check = series.zoomCheck;
  async function run(name, action, success) {
    setBusy(name);
    try {
      const result = await action();
      if (!result.ok) { notify(errorText(result, "That didn't work.")); return null; }
      if (success) notify(typeof success === "function" ? success(result.data) : success);
      await onChanged();
      return result.data;
    } finally { setBusy(""); }
  }
  const checkMeeting = () => run("check", () => commands.checkAttendanceSeries(series.id), (data) => (data.ready ? "The Zoom meeting is ready for personal registration links." : `Zoom meeting needs changes: ${data.issues[0]}`));
  async function enableRegistration() {
    if (!window.confirm("Change this Zoom meeting to “register once and choose dates” with automatic approval? Each intern is then registered only for the meetings between their internship start and end dates.\n\nImportant: Zoom deletes every existing registration of this meeting when this changes. Every intern's current link stops working, and each gets a new Zoom email with their link when they're registered again (within the hour, or with “Register interns now”).")) return;
    await run("enable", () => commands.enableAttendanceRegistration(series.id), (data) => (data.registrationsRemoved ? `Changed. Zoom removed ${data.registrationsRemoved} registrations; they're registered again with their own dates within the hour.` : "Registration is on. Register the interns next."));
    await commands.checkAttendanceSeries(series.id);
    await onChanged();
  }
  const register = () => run("sync", () => commands.syncAttendanceRegistrations({ id: series.id }), syncSummary);
  return (
    <>
      <Panel className={styles.seriesHead}>
        <div>
          <h2>{series.title} {series.audience === "test" && <StatusBadge status="Test meeting" />} {!series.active && <StatusBadge status="Meetings off" />}</h2>
          <p className={styles.muted}>
            Zoom meeting {series.zoomMeetingId} · {series.startTime} IST for {series.durationMinutes} min · {series.days.map((day) => DAYS.find(([id]) => id === day)?.[1]).join(", ")} · {series.teamId ? `Only ${team?.name || "this team"}${team?.mentorName ? `, mentored by ${team.mentorName}` : ""}` : audience(series.eligibility)}
          </p>
          <p className={styles.muted}>Policy: late after {series.policy.graceMinutes} min · present at {series.policy.minPercent}%{series.policy.minMinutes ? ` and ${series.policy.minMinutes} min` : ""} · {series.policy.required ? "required" : "optional"}</p>
        </div>
        <div className={styles.headActions}>
          {series.teamId ? <Link className={standupStyles.link} href={teamStandupHref(series.teamId)}>Manage on the team page</Link> : <Button variant="secondary" onClick={onEdit}><Settings2 size={15} /> Edit</Button>}
          <Button variant="secondary" onClick={() => void checkMeeting()} disabled={!connection.zoom || Boolean(busy)}><Stethoscope size={15} /> {busy === "check" ? "Checking…" : "Check Zoom meeting"}</Button>
          <Button onClick={() => void register()} disabled={!connection.zoom || !connection.linkKey || Boolean(busy)} title={!connection.linkKey ? "Set ATTENDANCE_LINK_KEY first" : undefined}><UserPlus size={15} /> {busy === "sync" ? "Registering…" : "Register interns now"}</Button>
        </div>
      </Panel>
      <MeetingSwitch series={series} onChanged={onChanged} />
      {check && (
        <div className={styles.readiness} data-ready={check.ready}>
          {check.ready ? <CheckCircle2 size={18} /> : <CircleAlert size={18} />}
          <div>
            <strong>{check.ready ? `Zoom meeting “${check.topic}” is ready` : `Zoom meeting “${check.topic}” needs changes`}</strong>
            {!check.ready && <ul>{check.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
            <small>Checked {when(check.at)}{check.nextOccurrence ? ` · next occurrence ${when(check.nextOccurrence)}` : ""}{check.authentication ? " · sign-in required to join" : ""}</small>
          </div>
          {check.fixable && <Button onClick={() => void enableRegistration()} disabled={Boolean(busy)}>Turn on registration</Button>}
        </div>
      )}
      {series.lastRegistrationSync && <p className={styles.muted}>Last registration run {when(series.lastRegistrationSync.at)} by {series.lastRegistrationSync.by}: {series.lastRegistrationSync.registered} new{series.lastRegistrationSync.updated ? `, ${series.lastRegistrationSync.updated} re-registered` : ""}, {series.lastRegistrationSync.failed} failed{series.lastRegistrationSync.needsUpdate ? `, ${series.lastRegistrationSync.needsUpdate} need re-registering` : ""}. New interns are registered automatically every hour, each for their own internship dates.</p>}
      <AutoDecisions series={series} onChanged={onChanged} />
      <TabSet label="Meeting sections" value={tab} onChange={onSection} className={styles.sections} items={[
        { value: "attendance", label: <><CalendarDays size={14} /> Attendance</>, content: tab === "attendance" && <AttendanceSessions series={series} picked={day} onPick={onDay} /> },
        { value: "reports", label: <><BarChart3 size={14} /> Reports</>, content: tab === "reports" && <AttendanceReports series={series} /> },
        { value: "registrations", label: <><UserPlus size={14} /> Registrations</>, content: tab === "registrations" && <Registrations series={series} /> },
        { value: "identity", label: <><Fingerprint size={14} /> Identity check</>, content: tab === "identity" && <IdentityCheck series={series} /> },
      ]} />
    </>
  );
}

/** The meetings switch: off means nothing is scheduled until an admin turns it on again. */
function MeetingSwitch({ series, onChanged }) {
  const { commands, notify } = useDashboard();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const on = series.active;
  const since = series.activeChangedBy ? ` Turned ${on ? "on" : "off"} by ${series.activeChangedBy}, ${when(series.activeChangedAt)}.` : "";
  async function save() {
    setBusy(true);
    try {
      const result = await commands.switchAttendanceMeetings({ id: series.id, on: !on, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      if (!result.ok) { notify(errorText(result, "Couldn't change the meetings.")); return; }
      const { cancelled, restored } = result.data;
      notify(on
        ? `Meetings are off.${cancelled ? " Today's meeting is cancelled." : ""} Nothing is scheduled until you turn them on.`
        : `Meetings are on.${restored ? " Today's meeting is back." : ""} Interns see the meeting in their portal again.`);
      setOpen(false); setReason("");
      await onChanged();
    } finally { setBusy(false); }
  }
  return (
    <div className={styles.meetingSwitch} data-on={on}>
      {on ? <CalendarCheck size={20} /> : <CalendarOff size={20} />}
      <div>
        <strong>{on ? "Meetings are on" : "Meetings are off"}</strong>
        <small>
          {on
            ? `Interns see the meeting and their join link in the portal, attendance is taken on each meeting day, and new interns are registered.${since}`
            : `Nothing is scheduled: interns don't see the meeting, no attendance is taken, nobody is marked absent, and new interns aren't registered. The Zoom meeting itself isn't changed.${since}`}
        </small>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label="Meetings" className={styles.switchButton} data-on={on} onClick={() => setOpen(true)} disabled={busy}>
        <span>{on ? "On" : "Off"}</span><i aria-hidden="true" />
      </button>
      {open && (
        <Modal
          open
          onOpenChange={(value) => { if (!value && !busy) setOpen(false); }}
          title={on ? "Turn meetings off?" : "Turn meetings on?"}
          description={on
            ? "Until you turn them on again: interns stop seeing the meeting and its join link, no attendance is taken, nobody is marked absent, and new interns aren't registered. Today's meeting is cancelled if nobody has joined yet. The Zoom meeting and its emails aren't changed."
            : "From now on interns see the meeting in their portal and attendance is taken. The days meetings were off are never counted. New interns are registered within the hour."}
        >
          <div className={styles.form}>
            <label>Note (optional, for the activity log)<input value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} placeholder={on ? "For example: no stand-ups this week" : "For example: stand-ups start again"} /></label>
          </div>
          <div className={offerStyles.reminderActions}>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant={on ? "danger" : "primary"} onClick={() => void save()} disabled={busy}>{busy ? "Saving…" : on ? "Turn meetings off" : "Turn meetings on"}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Registrations({ series }) {
  const { commands, notify } = useDashboard();
  // The top-bar batch, then Full-time / Part-time (kept in the address, shared with the other tabs).
  const { batch } = useBatchScope();
  const [schedule, setSchedule] = useScheduleSwitch();
  const [changing, setChanging] = useState(null);
  const [redoing, setRedoing] = useState(null);
  const query = useInternQuery("attendance.registrations", { id: series.id, ...scopeParams({ batch, schedule }) });
  const data = query.data;
  const stale = (data?.items || []).filter((item) => item.status === "Needs re-registration");
  return (
    <Panel aria-busy={query.loading || query.refreshing}>
      <div className={common.toolbar}>
        <p className={styles.muted}>{data ? `${data.total} interns expected · ${Object.entries(data.counts).map(([status, count]) => `${count} ${status.toLowerCase()}`).join(" · ")}` : ""}</p>
        <div className={common.filters}>
          <ScheduleSwitch view={schedule} onChoose={setSchedule} />
          {stale.length > 0 && <Button variant="secondary" onClick={() => setRedoing(stale)}><RefreshCw size={14} /> Re-register {stale.length} with their dates</Button>}
          <Button variant="ghost" onClick={() => void query.refresh()}><RefreshCw size={14} /> Refresh</Button>
        </div>
      </div>
      <QueryStatus query={query} label="registrations" />
      {data && !data.items.length ? <EmptyState title="No interns match this meeting" description="Check the meeting's batches and schedule." /> : (
        <div className={common.tableWrap}>
          <table className={common.table}>
            <thead><tr><th>Intern</th><th>Batch</th><th>Internship dates</th><th>Zoom email</th><th>Registration</th><th><span className={common.srOnly}>Actions</span></th></tr></thead>
            <tbody>
              {(data?.items || []).map((item) => (
                <tr key={item.applicationId}>
                  <td><span className={styles.cellStack}><strong>{item.name} <ScheduleBadge schedule={item.scheduleId} /></strong><small>{item.email}</small></span></td>
                  <td>{item.batch || "—"}</td>
                  <td><span className={styles.cellStack}>{item.startOn ? `${shortDay(item.startOn)} – ${shortDay(item.endOn)}` : "No dates on record"}{item.meetings != null && <small>{item.meetings ? `${item.meetings} meeting${item.meetings === 1 ? "" : "s"}: ${shortDay(item.firstMeeting)} – ${shortDay(item.lastMeeting)}` : "No upcoming meetings"}</small>}</span></td>
                  <td><span className={styles.cellStack}>{item.zoomEmail}{item.emailOverride && <small>Different from the application email</small>}</span></td>
                  <td><span className={styles.cellStack}><StatusBadge status={item.status} />{item.registeredFor === "all" && <small>Registered for every date (before dates were used)</small>}{item.registeredFor && item.registeredFor !== "all" && <small>For {item.registeredFor.count} meetings, {shortDay(item.registeredFor.from)} – {shortDay(item.registeredFor.to)}</small>}{item.registeredAt && <small>{when(item.registeredAt)}{item.registrantId ? ` · ID ${item.registrantId}` : ""}</small>}{item.lastError && <small className={styles.error}>{item.lastError}</small>}</span></td>
                  <td>
                    <span className={styles.rowActions}>
                      {item.status === "Needs re-registration" && <Button variant="ghost" onClick={() => setRedoing([item])}><RefreshCw size={14} /> Re-register</Button>}
                      <Button variant="ghost" onClick={() => setChanging(item)}><Mail size={14} /> Zoom email</Button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {changing && <ZoomEmailDialog series={series} intern={changing} onClose={() => setChanging(null)} onSaved={() => { setChanging(null); void query.refresh(); }} />}
      {redoing && <ReRegisterDialog series={series} interns={redoing} onClose={() => setRedoing(null)} onDone={async (result) => { setRedoing(null); notify(syncSummary(result)); await query.refresh(); }} commands={commands} notify={notify} />}
    </Panel>
  );
}

/** Re-registering replaces an intern's Zoom registration: Zoom emails them a new link for their dates and the old link stops working. */
function ReRegisterDialog({ series, interns, onClose, onDone, commands, notify }) {
  const [busy, setBusy] = useState(false);
  async function confirm() {
    setBusy(true);
    try {
      const result = await commands.syncAttendanceRegistrations({ id: series.id, applicationIds: interns.map((item) => item.applicationId), update: true });
      if (!result.ok) { notify(errorText(result, "Couldn't re-register.")); return; }
      await onDone(result.data);
    } finally { setBusy(false); }
  }
  const one = interns.length === 1;
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={one ? `Re-register ${interns[0].name}?` : `Re-register ${interns.length} interns?`} description={`${one ? "Their" : "Each intern's"} current Zoom registration is removed and a new one is made for the meetings inside ${one ? "their" : "their own"} internship dates. Zoom emails ${one ? "them" : "each of them"} the new link and the old link stops working.`}>
      {!one && <ul className={styles.redoList}>{interns.slice(0, 50).map((item) => <li key={item.applicationId}>{item.name}{item.startOn ? ` · ${shortDay(item.startOn)} – ${shortDay(item.endOn)}` : ""}</li>)}</ul>}
      {one && <p className={styles.muted}>{interns[0].startOn ? `Internship dates: ${shortDay(interns[0].startOn)} – ${shortDay(interns[0].endOn)}${interns[0].meetings != null ? ` (${interns[0].meetings} meetings)` : ""}.` : "No internship dates on record: every upcoming meeting."}</p>}
      <div className={offerStyles.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void confirm()} disabled={busy}>{busy ? "Re-registering…" : one ? "Re-register and email new link" : `Re-register ${interns.length} and email new links`}</Button>
      </div>
    </Modal>
  );
}

function ZoomEmailDialog({ series, intern, onClose, onSaved }) {
  const { commands, notify } = useDashboard();
  const [email, setEmail] = useState(intern.emailOverride || "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const result = await commands.setAttendanceZoomEmail({ id: series.id, applicationId: intern.applicationId, email, reason });
      if (!result.ok) { notify(errorText(result, "Couldn't change the Zoom email.")); return; }
      notify("Saved. Use “Re-register” on their row to send the link to the new email.");
      onSaved();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`Zoom email for ${intern.name}`} description={`Interns register with their application email (${intern.email}). If they join Zoom with a different personal account, set that email here. The change is recorded with your reason.`}>
      <div className={styles.form}>
        <label>Zoom email <small>(leave empty to use the application email)</small><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder={intern.email} /></label>
        <label>Reason<input value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} placeholder="For example: signs in to Zoom with a personal Gmail account" /></label>
      </div>
      <div className={offerStyles.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void save()} disabled={busy || !reason.trim()}>{busy ? "Saving…" : "Save"}</Button>
      </div>
    </Modal>
  );
}

// Mirrors JOIN_EVENTS in the backend's zoom-webhook.ts: the identity cards count these events only.
const IDENTITY_JOIN_EVENTS = ["meeting.participant_joined", "meeting.participant_jbh_joined"];

function IdentityCheck({ series }) {
  const query = useInternQuery("attendance.identity", { id: series.id });
  const data = query.data;
  const summary = data?.summary;
  // The cards count joins only, so a match filter shows the joins behind that card's number.
  const [match, setMatch] = useState("all");
  const listRef = useRef(null);
  const rows = (data?.items || []).filter((item) => match === "all" || (IDENTITY_JOIN_EVENTS.includes(item.event) && (
    match === "none" ? !item.match : item.match?.by === (match === "registrant" ? "registrant ID" : "registered email"))));
  const card = (value) => ({ active: match === value, onSelect: () => setMatch(match === value ? "all" : value) });
  return (
    <>
      <p className={styles.notice}>
        <Fingerprint size={16} /> Run a test meeting with at least three interns joining through their <strong>personal links</strong> from different devices (desktop and phone), each leaving and rejoining once. Every join should match an intern <strong>by registrant ID</strong>. Unmatched joins are kept, never dropped.
      </p>
      <StatCards scrollTo={listRef} items={[
        { id: "joins", label: "Joins received", value: summary ? summary.joins : "—", icon: "users", tone: "blue", active: match === "all", onSelect: () => setMatch("all") },
        { id: "registrant", label: "Matched by registrant ID", value: summary ? summary.byRegistrant : "—", icon: "check", tone: "green", ...card("registrant") },
        { id: "email", label: "Matched by email only", value: summary ? summary.byEmail : "—", icon: "star", tone: "purple", ...card("email") },
        { id: "unmatched", label: "Not matched", value: summary ? summary.unmatched : "—", icon: "clock", tone: "orange", ...card("none") },
      ]} />
      <Panel ref={listRef} aria-busy={query.loading || query.refreshing}>
        <div className={common.toolbar}>
          <p className={styles.muted}>{summary ? `${summary.withRegistrantId} of ${summary.joins} joins carried a registrant ID; ${summary.withEmail} carried an email.` : ""}</p>
          <div className={common.filters}>
            <select aria-label="Match" className={offerStyles.select} value={match} onChange={(event) => setMatch(event.target.value)}>
              <option value="all">All events</option>
              <option value="registrant">Joins matched by registrant ID</option>
              <option value="email">Joins matched by email only</option>
              <option value="none">Joins not matched</option>
            </select>
            <Button variant="ghost" onClick={() => void query.refresh()}><RefreshCw size={14} /> Refresh</Button>
          </div>
        </div>
        <QueryStatus query={query} label="participant events" />
        {data && !data.items.length ? <EmptyState title="No participant events yet" description="Once the webhook is set up, joins and leaves for this meeting appear here within seconds." /> : data && !rows.length ? <EmptyState title="No joins to show" description="No join matches this filter." /> : (
          <div className={common.tableWrap}>
            <table className={common.table}>
              <thead><tr><th>Received</th><th>Event</th><th>Zoom name · email</th><th>What Zoom sent</th><th>Matched to</th></tr></thead>
              <tbody>
                {rows.map((item) => (
                  <tr key={item.id}>
                    <td><span className={styles.cellStack}>{when(item.receivedAt)}<small>meeting {item.meetingUuid}</small></span></td>
                    <td>{item.event.replace("meeting.participant_", "").replaceAll("_", " ")}{item.leaveReason && <small className={styles.muted}>{item.leaveReason}</small>}</td>
                    <td><span className={styles.cellStack}><strong>{item.userName || "—"}</strong><small>{item.email || "no email"}</small></span></td>
                    <td><span className={styles.flags}>{Object.entries(item.has).map(([field, present]) => <span key={field} data-on={present}>{field}</span>)}</span></td>
                    <td>{item.match ? <span className={styles.cellStack}><strong>{item.match.name}</strong><small>by {item.match.by}</small></span> : <StatusBadge status="Not matched" />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

function SeriesDialog({ series, batches, onClose, onSaved }) {
  const { commands, notify } = useDashboard();
  // A new meeting starts aimed at the top-bar batch (Batch → schedule).
  const { batch: topBatch } = useBatchScope();
  const initial = useMemo(() => ({
    title: series?.title || "Daily stand-up", description: series?.description || "", zoomMeetingId: series?.zoomMeetingId || "", startTime: series?.startTime || "10:00",
    durationMinutes: series?.durationMinutes ?? 30, days: series?.days || ["mon", "tue", "wed", "thu", "fri"], batches: series ? series.eligibility?.batches || [] : topBatch && topBatch !== ALL_BATCHES ? [topBatch] : [],
    schedule: series?.eligibility?.schedules?.length === 1 ? series.eligibility.schedules[0] : "all", skipTeamStandups: series?.eligibility?.skipTeamStandups ?? true,
    graceMinutes: series?.policy?.graceMinutes ?? 5, minPercent: series?.policy?.minPercent ?? 80, minMinutes: series?.policy?.minMinutes ?? 0, required: series?.policy?.required ?? true, active: series?.active ?? true,
  }), [series, topBatch]);
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const set = (field) => (value) => setForm((current) => ({ ...current, [field]: value }));
  const toggle = (field, value) => setForm((current) => ({ ...current, [field]: current[field].includes(value) ? current[field].filter((item) => item !== value) : [...current[field], value] }));
  async function save() {
    setBusy(true);
    try {
      const result = await commands.saveAttendanceSeries({
        ...(series ? { id: series.id } : {}), title: form.title, description: form.description, zoomMeetingId: form.zoomMeetingId, startTime: form.startTime,
        durationMinutes: Number(form.durationMinutes), days: form.days, eligibility: { batches: form.batches, schedules: form.schedule === "all" ? [] : [form.schedule], skipTeamStandups: form.skipTeamStandups },
        policy: { graceMinutes: Number(form.graceMinutes), minPercent: Number(form.minPercent), minMinutes: Number(form.minMinutes), required: form.required }, active: form.active,
      });
      if (!result.ok) { notify(errorText(result, "Couldn't save the meeting.")); return; }
      notify(series ? "Meeting saved." : "Meeting added. Check it in Zoom next.");
      await onSaved(result.data);
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={series ? "Edit meeting" : "Add the daily meeting"} description="The recurring Zoom meeting interns attend, who it's for, and how attendance is judged. Times are India time (IST)." className={styles.dialog}>
      <div className={styles.form}>
        <div className={styles.row}>
          <label>Title<input value={form.title} maxLength={120} onChange={(event) => set("title")(event.target.value)} /></label>
          <label>Zoom meeting ID<input value={form.zoomMeetingId} inputMode="numeric" placeholder="812 3456 7890" onChange={(event) => set("zoomMeetingId")(event.target.value)} /></label>
        </div>
        <div className={styles.row}>
          <label>Starts at (IST)<input type="time" value={form.startTime} onChange={(event) => set("startTime")(event.target.value)} /></label>
          <label>Length (minutes)<input type="number" min={5} max={480} value={form.durationMinutes} onChange={(event) => set("durationMinutes")(event.target.value)} /></label>
        </div>
        <fieldset><legend>Days</legend><div className={styles.chips}>{DAYS.map(([id, label]) => <button key={id} type="button" aria-pressed={form.days.includes(id)} onClick={() => toggle("days", id)}>{label}</button>)}</div></fieldset>
        <fieldset><legend>Batches</legend><div className={styles.chips}>
          <button type="button" aria-pressed={!form.batches.length} onClick={() => set("batches")([])}>All batches</button>
          {batches.map((batch) => <button key={batch} type="button" aria-pressed={form.batches.includes(batch)} onClick={() => toggle("batches", batch)}>{batch}</button>)}
        </div></fieldset>
        <fieldset><legend>Schedule</legend><div className={styles.chips} role="radiogroup">
          {[["all", "Full-time & Part-time"], ["full_time", "Full-time only"], ["part_time", "Part-time only"]].map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={form.schedule === value} aria-pressed={form.schedule === value} onClick={() => set("schedule")(value)}>{label}</button>)}
        </div></fieldset>
        <label className={styles.checkRow}><input type="checkbox" checked={form.skipTeamStandups} onChange={(event) => set("skipTeamStandups")(event.target.checked)} /> Leave out interns whose team has its own standup</label>
        <fieldset><legend>Attendance policy</legend>
          <div className={styles.row3}>
            <label>Late after (min)<input type="number" min={0} max={120} value={form.graceMinutes} onChange={(event) => set("graceMinutes")(event.target.value)} /></label>
            <label>Present at least (%)<input type="number" min={0} max={100} value={form.minPercent} onChange={(event) => set("minPercent")(event.target.value)} /></label>
            <label>And at least (min)<input type="number" min={0} value={form.minMinutes} onChange={(event) => set("minMinutes")(event.target.value)} /></label>
          </div>
          <label className={styles.checkRow}><input type="checkbox" checked={form.required} onChange={(event) => set("required")(event.target.checked)} /> Attendance is required</label>
        </fieldset>
      </div>
      <div className={offerStyles.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void save()} disabled={busy || !form.title.trim() || !form.zoomMeetingId.trim() || !form.days.length}>{busy ? "Saving…" : "Save meeting"}</Button>
      </div>
    </Modal>
  );
}
