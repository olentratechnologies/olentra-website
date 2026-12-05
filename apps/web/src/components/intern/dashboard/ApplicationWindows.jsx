"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarClock, CalendarPlus, History, Lock, Rocket, TimerReset } from "lucide-react";
import { useSiteFeatures } from "@olentra/site-features/react";
import { Button, Modal, Panel } from "./DashboardUI";
import { deadlineTime, extensionLabel, formatDeadline, fromLocalInputValue, previewExtension, timeRemaining, toLocalInputValue } from "@/lib/intern/application-deadline.mjs";
import { roleWindow } from "@/lib/intern/role-window.mjs";
import ui from "./pages.module.css";
import settingsStyles from "./settings.module.css";
import styles from "./application-windows.module.css";

const DEADLINE_PRESETS = [{ label: "+7 days", days: 7 }, { label: "+14 days", days: 14 }, { label: "+21 days", days: 21 }, { label: "+30 days", days: 30 }, { label: "End of month", endOfMonth: true }];
const QUICK_EXTENSIONS = [{ amount: 12, unit: "hours" }, { amount: 1, unit: "days" }, { amount: 3, unit: "days" }, { amount: 7, unit: "days" }];

/** A datetime-local value at 11:59 PM, some days from `from` (or at the end of its month). */
function presetValue(preset, from = Date.now()) {
  const date = new Date(from);
  if (preset.endOfMonth) date.setMonth(date.getMonth() + 1, 0);
  else date.setDate(date.getDate() + preset.days);
  date.setHours(23, 59, 0, 0);
  return toLocalInputValue(date.toISOString());
}

/** "3d 4h", "5h 12m", "8m". */
function shortLeft(time, now) {
  const left = timeRemaining(time, now);
  if (left.days) return `${left.days}d ${left.hours}h`;
  if (left.hours) return `${left.hours}h ${left.minutes}m`;
  return `${Math.max(1, left.minutes)}m`;
}

const short = (iso) => (iso ? formatDeadline(deadlineTime(iso)) : "—");
/** "26 Dec, 11:59 pm" for the table; the full date is in its tooltip. */
const compact = (iso) => new Date(deadlineTime(iso)).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** The status chip for one track: what an applicant would see right now, and why. */
function statusOf(item, window, settings, now) {
  if (item.status === "draft") return { tone: "muted", label: "Draft", hint: "Publish this role before it can take applications." };
  if (!settings.programEnabled && item.enabled) return { tone: "warn", label: "Paused", hint: "The whole internship program is switched off (Settings → General)." };
  if (window.phase === "off") return { tone: "muted", label: "Closed", hint: "Not taking applications." };
  if (window.phase === "upcoming") return { tone: "info", label: `Opens in ${shortLeft(deadlineTime(window.opensAt), now)}`, hint: `Opens ${short(window.opensAt)}.` };
  if (window.phase === "closed") return { tone: "danger", label: "Deadline passed", hint: `Closed ${short(window.closesAt)}.` };
  const closes = deadlineTime(window.closesAt);
  if (closes === null) return { tone: "ok", label: "Open · no deadline", hint: "Open until someone closes it." };
  return { tone: closes - now < 3 * 86_400_000 ? "warn" : "ok", label: `Open · closes in ${shortLeft(closes, now)}`, hint: `Closes ${short(window.closesAt)}.` };
}

const openProblem = (item) => item.status === "draft" ? "Publish this role first." : item.fee == null ? "Set its fee and stipend first (Roles tab)." : "";
const errorText = (result, fallback) => typeof result?.error === "string" ? result.error : result?.error?.message || fallback;

/**
 * Settings → Application windows. Every track has its own window: an opening time (now or
 * scheduled), a deadline with a countdown on the careers page, extensions, and an open switch.
 * "Launch tracks" opens several at once with one shared window. Each change is audited.
 */
export default function ApplicationWindows({ settings, programs: livePrograms, commands, notify }) {
  const { features } = useSiteFeatures();
  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [editing, setEditing] = useState(null);
  const [extending, setExtending] = useState(null);
  const [closing, setClosing] = useState(null);
  const [launching, setLaunching] = useState(false);

  const load = useCallback(async () => {
    const result = await commands.programRead("program.list", {});
    if (!result.ok) { setLoadError(errorText(result, "Couldn’t load the internship tracks.")); return; }
    setLoadError("");
    setItems(result.data.items.filter((item) => item.status !== "archived"));
  }, [commands]);
  // Reload when anything about the roles changes (another staff member, or a track opening on schedule).
  const liveKey = JSON.stringify((livePrograms || []).map((program) => [program.id, program.enabled, program.status, program.window?.phase, program.window?.opensAt, program.window?.closesAt]));
  useEffect(() => { void load(); }, [load, liveKey, settings.programEnabled, settings.applicationDeadline]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);

  const rows = useMemo(() => (items || []).map((item) => {
    const window = roleWindow(item, settings, now);
    return { item, window, status: statusOf(item, window, settings, now) };
  }), [items, settings, now]);
  const openCount = rows.filter((row) => row.window.phase === "open").length;
  const siteSwitchOff = features?.applications === false || features?.internships === false;

  async function run(method, params, done) {
    const result = await commands.programCommand(method, params);
    if (!result.ok) return errorText(result, "That didn’t save. Reload and try again.");
    notify(done);
    await load();
    return "";
  }

  return (
    <Panel className={`${settingsStyles.settingsPanel} ${settingsStyles.settingsForm}`}>
      <div className={styles.head}>
        <div className={settingsStyles.sectionHeading}>
          <span><CalendarClock size={19} /></span>
          <div>
            <h2>Application windows</h2>
            <p>Open each internship track on its own schedule. A track can open now or at a set time, close at its own deadline (shown as a countdown on the careers page), and be extended or closed early. Tracks without their own window follow the program deadline in General.</p>
          </div>
        </div>
        <Button onClick={() => setLaunching(true)} disabled={!rows.some(({ item }) => !openProblem(item))}><Rocket size={15} /> Launch tracks</Button>
      </div>

      {!settings.programEnabled && <p className={settingsStyles.deadlineStatus} data-tone="error" role="status">The internship program is switched off, so no track takes applications. Launching tracks switches it on (admins only), or turn it on in General.</p>}
      {siteSwitchOff && <p className={settingsStyles.deadlineStatus} data-tone="error" role="status">The website’s Applications switch is off in the company workspace. Turn it on too, or the careers page stays closed.</p>}
      {items && settings.programEnabled && <p className={settingsStyles.deadlineStatus} data-tone={openCount ? "ok" : "idle"} role="status">{openCount ? `${openCount} of ${rows.length} ${rows.length === 1 ? "track is" : "tracks are"} taking applications now.` : "No track is taking applications right now."}</p>}
      {loadError && <p className={settingsStyles.error} role="alert">{loadError} <button type="button" className={styles.linkButton} onClick={() => void load()}>Try again</button></p>}
      {!items && !loadError && <p className={settingsStyles.helper}>Loading tracks…</p>}

      {items && <div className={ui.tableWrap}>
        <table className={`${ui.table} ${styles.table}`}>
          <thead><tr><th>Track</th><th>Status</th><th>Opens</th><th>Deadline</th><th>Applications</th><th><span className={styles.srOnly}>Actions</span></th></tr></thead>
          <tbody>
            {rows.map(({ item, window, status }) => {
              const problem = openProblem(item);
              const live = window.phase === "open" || window.phase === "upcoming";
              return <tr key={item.id}>
                <td>
                  <strong className={styles.trackName}>{item.name}</strong>
                  <small className={styles.mode}>{item.windowConfig?.mode === "custom" ? "Own window" : "Follows program deadline"}{window.extension ? ` · extended ${extensionLabel(window.extension)}` : ""}</small>
                </td>
                <td><span className={styles.chip} data-tone={status.tone} title={status.hint}>{status.label}</span></td>
                <td className={styles.time} title={window.opensAt ? short(window.opensAt) : undefined}>{window.phase === "off" || !window.opensAt ? (window.phase === "upcoming" || window.phase === "off" ? "—" : "Open") : compact(window.opensAt)}</td>
                <td className={styles.time} title={window.closesAt ? short(window.closesAt) : undefined}>{window.closesAt ? compact(window.closesAt) : "None"}</td>
                <td>{item.applications ?? 0}</td>
                <td>
                  <div className={styles.actions}>
                    <Button variant="secondary" onClick={() => setEditing(item)} disabled={Boolean(problem) && !live} title={problem || undefined}><CalendarPlus size={14} /> {live ? "Edit" : "Open…"}</Button>
                    {item.status !== "draft" && item.fee != null && (window.closesAt || !live) && <Button variant="ghost" onClick={() => setExtending({ item, window })}><TimerReset size={14} /> Extend</Button>}
                    {item.enabled && <Button variant="ghost" onClick={() => setClosing(item)}><Lock size={14} /> Close</Button>}
                  </div>
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>}
      <p className={settingsStyles.helper}><History size={15} /> Every change is recorded in Staff → Activity, including tracks that open or close on schedule. Staff also get a notification when that happens. Times are in your local time; applicants see their own.</p>
      {rows.some(({ item }) => item.status === "draft") && <p className={settingsStyles.helper}>Draft roles can’t open until they’re published in <Link href="/intern/dashboard/roles">Internship roles</Link>.</p>}

      {editing && <WindowEditor item={editing} settings={settings} onClose={() => setEditing(null)} save={(params, done) => run("program.setWindow", { id: editing.id, expectedVersion: editing.version, ...params }, done)} />}
      {extending && <ExtendWindow {...extending} settings={settings} onClose={() => setExtending(null)} save={(params, done) => run("program.extendWindow", { id: extending.item.id, expectedVersion: extending.item.version, ...params }, done)} />}
      {closing && <CloseTrack item={closing} onClose={() => setClosing(null)} save={(done) => run("program.setWindow", { id: closing.id, expectedVersion: closing.version, enabled: false, mode: closing.windowConfig?.mode || "inherit", opensAt: closing.windowConfig?.opensAt ?? null, closesAt: closing.windowConfig?.closesAt ?? null }, done)} />}
      {launching && <LaunchTracks rows={rows} settings={settings} onClose={() => setLaunching(false)} save={(params, done) => run("program.launch", params, done)} />}
    </Panel>
  );
}

/** Picks "now" or a date and time. */
function OpensField({ value, onChange, name }) {
  return <fieldset className={styles.fieldset}>
    <legend>Opens</legend>
    <label className={styles.choice}><input type="radio" name={name} checked={value === null} onChange={() => onChange(null)} /> Now</label>
    <label className={styles.choice}><input type="radio" name={name} checked={value !== null} onChange={() => onChange(presetValue({ days: 1 }).replace(/T23:59$/, "T10:00"))} /> At a set time</label>
    {value !== null && <label className={ui.field}>Opening time (your local time)<input type="datetime-local" value={value} onChange={(event) => onChange(event.target.value)} required /></label>}
  </fieldset>;
}

function DeadlineField({ value, onChange, from }) {
  return <div className={styles.deadline}>
    <label className={ui.field}>Deadline (your local time)<input type="datetime-local" value={value} onChange={(event) => onChange(event.target.value)} required /></label>
    <div className={settingsStyles.deadlinePresets} role="group" aria-label="Quick deadlines">
      {DEADLINE_PRESETS.map((preset) => <button type="button" key={preset.label} className={settingsStyles.presetChip} onClick={() => onChange(presetValue(preset, from))}>{preset.label}</button>)}
    </div>
  </div>;
}

/** Checks a window the way the server will, so mistakes show before saving. */
function checkWindow(opensValue, closesValue, { requireDeadline = true, savedCloses = null } = {}) {
  const opensAt = opensValue === null ? null : fromLocalInputValue(opensValue);
  const closesAt = fromLocalInputValue(closesValue);
  if (opensValue !== null && !opensAt) return { error: "Enter a valid opening time." };
  if (requireDeadline && !closesAt) return { error: "Choose a deadline." };
  if (closesAt && Date.parse(closesAt) <= Date.now() && closesAt !== savedCloses) return { error: "Choose a deadline in the future." };
  if (opensAt && closesAt && Date.parse(opensAt) >= Date.parse(closesAt)) return { error: "The deadline must be after the opening time." };
  return { opensAt: opensAt && Date.parse(opensAt) > Date.now() ? opensAt : null, closesAt, error: "" };
}
const windowSentence = ({ opensAt, closesAt }) => `${opensAt ? `Opens ${formatDeadline(deadlineTime(opensAt))}` : "Opens as soon as you save"}${closesAt ? ` and closes ${formatDeadline(deadlineTime(closesAt))}` : ", with no deadline"}.`;

function WindowEditor({ item, settings, onClose, save }) {
  const saved = item.windowConfig || { mode: "inherit" };
  const [mode, setMode] = useState(saved.mode === "custom" ? "custom" : item.enabled ? "inherit" : "custom");
  const [opens, setOpens] = useState(saved.opensAt && deadlineTime(saved.opensAt) > Date.now() ? toLocalInputValue(saved.opensAt) : null);
  const [closes, setCloses] = useState(saved.mode === "custom" && saved.closesAt && deadlineTime(saved.closesAt) > Date.now() ? toLocalInputValue(saved.closesAt) : presetValue({ days: 21 }));
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const check = mode === "custom" ? checkWindow(opens, closes, { savedCloses: saved.closesAt ?? null }) : { error: "" };
  const programDeadline = settings.applicationDeadline;
  const programClosed = programDeadline && deadlineTime(programDeadline) <= Date.now();
  async function submit(event) {
    event.preventDefault();
    if (check.error || busy) return;
    setBusy(true); setError("");
    const params = mode === "custom" ? { enabled, mode, opensAt: check.opensAt, closesAt: check.closesAt } : { enabled, mode: "inherit" };
    const failure = await save(params, enabled ? `${item.name}: window saved.` : `${item.name} closed.`);
    setBusy(false);
    if (failure) setError(failure); else onClose();
  }
  return <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`Application window: ${item.name}`} description="When this track takes applications. Applicants see the deadline as a countdown.">
    <form className={styles.form} onSubmit={submit}>
      <fieldset className={styles.fieldset}>
        <legend>Window</legend>
        <label className={styles.choice}><input type="radio" name="mode" checked={mode === "custom"} onChange={() => setMode("custom")} /> Its own opening time and deadline</label>
        <label className={styles.choice}><input type="radio" name="mode" checked={mode === "inherit"} onChange={() => setMode("inherit")} /> Follow the program deadline {programDeadline ? `(${programClosed ? "passed " : ""}${short(programDeadline)})` : "(none set)"}</label>
      </fieldset>
      {mode === "custom" && <>
        <OpensField value={opens} onChange={setOpens} name="opens" />
        <DeadlineField value={closes} onChange={setCloses} from={opens ? Date.parse(opens) : Date.now()} />
      </>}
      <label className={styles.choice}><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Accept applications for this track</label>
      <p className={settingsStyles.deadlineStatus} data-tone={check.error ? "error" : enabled ? "ok" : "idle"} role="status">
        {check.error || (!enabled ? "The track stays closed; its dates are kept for later." : mode === "custom" ? windowSentence(check) : programClosed ? "The program deadline has passed, so this track will show as closed." : windowSentence({ opensAt: null, closesAt: programDeadline }))}
      </p>
      {error && <p className={settingsStyles.error} role="alert">{error}</p>}
      <div className={styles.modalActions}>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || Boolean(check.error)}>{busy ? "Saving…" : "Save window"}</Button>
      </div>
    </form>
  </Modal>;
}

function ExtendWindow({ item, window, settings, onClose, save }) {
  const [amount, setAmount] = useState(3);
  const [unit, setUnit] = useState("days");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const switchedOn = item.enabled === true && window.phase !== "off";
  const preview = previewExtension(window.closesAt, amount, unit, Date.now(), switchedOn);
  async function submit(event) {
    event.preventDefault();
    if (preview.error || busy) return;
    setBusy(true); setError("");
    const failure = await save({ amount: Number(amount), unit }, `${item.name} ${preview.reopened ? "reopened" : "extended"} until ${formatDeadline(preview.deadline)}.`);
    setBusy(false);
    if (failure) setError(failure); else onClose();
  }
  return <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`Extend ${item.name}`} description={preview.reopened ? "This track is closed, so it reopens from now for the time you choose." : "The extra time is added to this track’s deadline. Other tracks don’t change."}>
    <form className={styles.form} onSubmit={submit}>
      <div className={settingsStyles.deadlineControls}>
        <label className={ui.field}>Extend by<input type="number" min="1" max={unit === "hours" ? 720 : 60} step="1" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <label className={ui.field}>Unit<select value={unit} onChange={(event) => setUnit(event.target.value)}><option value="hours">Hours</option><option value="days">Days</option></select></label>
      </div>
      <div className={settingsStyles.deadlinePresets} role="group" aria-label="Quick extensions">
        {QUICK_EXTENSIONS.map((option) => <button type="button" key={`${option.amount}${option.unit}`} className={settingsStyles.presetChip} onClick={() => { setAmount(option.amount); setUnit(option.unit); }}>+{extensionLabel(option)}</button>)}
      </div>
      <p className={settingsStyles.deadlineStatus} data-tone={preview.error ? "error" : "ok"} role="status">
        {preview.error ? preview.error.replace("Set a deadline above instead.", "Edit the window to set one.") : `New deadline: ${formatDeadline(preview.deadline)}${preview.reopened ? " · reopens now" : ""}. The careers page shows an “extended” banner for this track.`}
      </p>
      {!settings.programEnabled && <p className={settingsStyles.deadlineStatus} data-tone="error">The whole program is switched off, so the track stays closed until it’s switched on in General.</p>}
      {error && <p className={settingsStyles.error} role="alert">{error}</p>}
      <div className={styles.modalActions}>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || Boolean(preview.error)}>{busy ? "Saving…" : preview.reopened ? "Reopen track" : "Extend deadline"}</Button>
      </div>
    </form>
  </Modal>;
}

function CloseTrack({ item, onClose, save }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function confirm() {
    setBusy(true); setError("");
    const failure = await save(`${item.name} closed to new applications.`);
    setBusy(false);
    if (failure) setError(failure); else onClose();
  }
  return <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`Close ${item.name} now?`} description="New applications for this track stop at once. Applications already received, and other tracks, aren’t affected. Its dates are kept, so you can reopen it later.">
    {error && <p className={settingsStyles.error} role="alert">{error}</p>}
    <div className={styles.modalActions}>
      <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
      <Button disabled={busy} onClick={() => void confirm()}>{busy ? "Closing…" : "Close track"}</Button>
    </div>
  </Modal>;
}

function LaunchTracks({ rows, settings, onClose, save }) {
  const choices = rows.map(({ item, window }) => ({ item, window, problem: openProblem(item) }));
  const [picked, setPicked] = useState(() => new Set(choices.filter((choice) => !choice.problem && choice.window.phase !== "open").map((choice) => choice.item.id)));
  const [opens, setOpens] = useState(null);
  const [closes, setCloses] = useState(() => presetValue({ days: 21 }));
  const [step, setStep] = useState("choose");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const check = checkWindow(opens, closes);
  const selected = choices.filter((choice) => picked.has(choice.item.id));
  const names = selected.map((choice) => choice.item.name);
  function toggle(id) { setPicked((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
  async function launch() {
    setBusy(true); setError("");
    const failure = await save({ ids: [...picked], opensAt: check.opensAt, closesAt: check.closesAt }, check.opensAt ? `${names.length} ${names.length === 1 ? "track" : "tracks"} scheduled to open.` : `${names.length} ${names.length === 1 ? "track is" : "tracks are"} now open for applications.`);
    setBusy(false);
    if (failure) { setError(failure); setStep("choose"); } else onClose();
  }
  return <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} className={styles.wideModal} title={step === "confirm" ? "Confirm launch" : "Launch tracks"} description={step === "confirm" ? "Check what applicants will see, then launch." : "Open one or more tracks with the same window. You can change any track on its own afterwards."}>
    {step === "choose" ? <form className={styles.form} onSubmit={(event) => { event.preventDefault(); if (!check.error && picked.size) setStep("confirm"); }}>
      <fieldset className={styles.fieldset}>
        <legend>Tracks</legend>
        {choices.map(({ item, window, problem }) => <label key={item.id} className={styles.choice} title={problem || undefined}>
          <input type="checkbox" checked={picked.has(item.id)} disabled={Boolean(problem)} onChange={() => toggle(item.id)} />
          <span>{item.name}{problem ? <small className={styles.mode}> · {problem}</small> : window.phase === "open" ? <small className={styles.mode}> · open now (this replaces its window)</small> : null}</span>
        </label>)}
      </fieldset>
      <OpensField value={opens} onChange={setOpens} name="launch-opens" />
      <DeadlineField value={closes} onChange={setCloses} from={opens ? Date.parse(opens) : Date.now()} />
      <p className={settingsStyles.deadlineStatus} data-tone={check.error || !picked.size ? "error" : "ok"} role="status">{!picked.size ? "Choose at least one track." : check.error || windowSentence(check)}</p>
      {error && <p className={settingsStyles.error} role="alert">{error}</p>}
      <div className={styles.modalActions}>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={Boolean(check.error) || !picked.size}>Review launch</Button>
      </div>
    </form> : <div className={styles.form}>
      <ul className={styles.summary}>
        <li><strong>Tracks</strong><span>{names.join(", ")}</span></li>
        <li><strong>Opens</strong><span>{check.opensAt ? formatDeadline(deadlineTime(check.opensAt)) : "Immediately"}</span></li>
        <li><strong>Closes</strong><span>{formatDeadline(deadlineTime(check.closesAt))}</span></li>
      </ul>
      <p className={settingsStyles.helper}>{check.opensAt ? "Until then the careers page shows each track as opening soon, with its date." : "The careers page shows Apply buttons for these tracks right away."} Each shows a countdown to its deadline, and applications close on their own when it passes.{!settings.programEnabled ? " The internship program will be switched on." : ""} Staff get a notification, and the launch is recorded in Staff → Activity.</p>
      {error && <p className={settingsStyles.error} role="alert">{error}</p>}
      <div className={styles.modalActions}>
        <Button variant="secondary" disabled={busy} onClick={() => setStep("choose")}>Back</Button>
        <Button disabled={busy} onClick={() => void launch()}><Rocket size={15} /> {busy ? "Launching…" : check.opensAt ? `Schedule ${names.length} ${names.length === 1 ? "track" : "tracks"}` : `Open ${names.length} ${names.length === 1 ? "track" : "tracks"} now`}</Button>
      </div>
    </div>}
  </Modal>;
}
