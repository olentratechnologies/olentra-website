"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bell, CalendarClock, Check, Layers, MailCheck, Save, Settings2, ShieldCheck, X, Zap } from "lucide-react";
import { useUrlParam } from "./kit";
import { useDashboard } from "./DashboardProvider";
import { Button, PageHeader, Panel, Tabs } from "./DashboardUI";
import { isProgramAvailable, normalizeCompensationMode } from "@/lib/intern/program-availability.mjs";
import ui from "./pages.module.css";
import styles from "./settings.module.css";
import TemplatesSettings from "./TemplatesSettings";
import ApplicationWindows from "./ApplicationWindows";
import ResourcesSettings from "./ResourcesSettings";
import ActivitySettings from "./ActivitySettings";
import AssistantSettings from "./AssistantSettings";
import StaffAssistantSettings from "./StaffAssistantSettings";
import { WarningPolicySettings } from "./WorkStandards";
import GithubAccountsPanel from "./GithubAccountsPanel";
import BatchesSettings from "./BatchesSettings";
import { useInternQuery } from "../useInternQuery";
import { deadlineTime, formatDay, formatDeadline, fromLocalInputValue, timeRemaining, toLocalInputValue } from "@/lib/intern/application-deadline.mjs";
import { parseDuration, durationLabel } from "@/lib/intern/schedule.mjs";
import { normalizeLeadDays } from "@/lib/intern/offer-policy.mjs";
import { DEFAULT_INTERNSHIP_DURATION } from "@/lib/intern/opportunities.mjs";

const SETTINGS_TABS = [{ id: "general", label: "General" }, { id: "windows", label: "Application windows" }, { id: "batches", label: "Batches" }, { id: "tracks", label: "Roles" }, { id: "notifications", label: "Notifications" }, { id: "templates", label: "Templates" }, { id: "learning", label: "Learning" }, { id: "activity", label: "Intern activity" }, { id: "warnings", label: "Warnings" }, { id: "github", label: "GitHub" }, { id: "assistant", label: "Assistant" }];

const DEADLINE_PRESETS = [
  { label: "+7 days", days: 7 },
  { label: "+14 days", days: 14 },
  { label: "+30 days", days: 30 },
  { label: "End of month", endOfMonth: true },
];

/** The local datetime-input value for a preset, ending at 11:59 PM on that day. */
function presetValue(preset) {
  const date = new Date();
  if (preset.endOfMonth) date.setMonth(date.getMonth() + 1, 0);
  else date.setDate(date.getDate() + preset.days);
  date.setHours(23, 59, 0, 0);
  return toLocalInputValue(date.toISOString());
}

function deadlineSummary(value, savedIso) {
  const iso = fromLocalInputValue(value);
  if (!iso) return { tone: "idle", text: "No deadline set. The careers page shows no countdown and applications stay open while the program is enabled." };
  const time = deadlineTime(iso), left = timeRemaining(time);
  if (left.total <= 0) return { tone: "error", text: iso === savedIso ? `Applications closed ${formatDeadline(time)}. Set a new date to reopen intake.` : "Choose a date and time in the future." };
  const parts = left.days ? `${left.days} day${left.days === 1 ? "" : "s"}, ${left.hours} hr` : `${left.hours} hr ${left.minutes} min`;
  return { tone: "ok", text: `Closes ${formatDeadline(time)} — ${parts} from now. Applicants see this in their own time zone.` };
}

const compensationOptions = [
  { value: "free", label: "Free / unpaid", description: "The program has no stipend." },
  { value: "paid", label: "Paid", description: "The program pays a stipend." },
  { value: "both", label: "Both", description: "Accept either stipend setup." },
];

function Switch({ label, checked, onChange, description, disabled = false }) {
  return <div className={styles.switchRow}><div><strong>{label}</strong>{description && <p>{description}</p>}</div><button type="button" role="switch" aria-label={label} aria-checked={Boolean(checked)} disabled={disabled} className={styles.switch} style={disabled ? { opacity: 0.5, cursor: "not-allowed" } : undefined} onClick={() => onChange(!checked)}><span/></button></div>;
}

function TrackSettings({ program, configure, notify }) {
  // A draft role's fee and stipend can be set ahead of time; it can't take applications until it is published.
  const draft = program.status === "draft";
  const [fee, setFee] = useState(program.fee ?? "");
  const [stipend, setStipend] = useState(program.stipend ?? "");
  const [enabled, setEnabled] = useState(Boolean(program.enabled));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setFee(program.fee ?? ""); setStipend(program.stipend ?? ""); setEnabled(Boolean(program.enabled)); }, [program.fee, program.stipend, program.enabled]);
  async function save(event) {
    event.preventDefault();
    if (fee === "" || stipend === "" || !Number.isSafeInteger(Number(fee)) || Number(fee) < 0 || !Number.isSafeInteger(Number(stipend)) || Number(stipend) < 0) { setError("Enter a non-negative whole amount for both fee and stipend."); return; }
    setBusy(true); setError("");
    try {
      const result = await configure({ programId: program.id, fee: Number(fee), stipend: Number(stipend), enabled: draft ? false : enabled });
      if (!result.ok) { setError(result.error); return; }
      notify(`${program.name} settings saved.`);
    } finally { setBusy(false); }
  }
  const Icon = Zap;
  return <form className={styles.trackCard} data-track={program.id} onSubmit={save}>
    <div className={styles.trackIcon}><Icon size={26}/></div><h3>{program.name}</h3>{draft && <span><span className={ui.badge}>Draft</span></span>}<p>Set the applicant fee and monthly stipend for this internship program.</p>
    <label className={ui.field}>Program fee charged to applicant (₹)<input type="number" min="0" step="1" value={fee} onChange={event => setFee(event.target.value)} required/></label>
    <label className={ui.field}>Monthly stipend paid to intern (₹)<input type="number" min="0" step="1" value={stipend} onChange={event => setStipend(event.target.value)} required/></label>
    <Switch label={`Accept applications for ${program.name}`} description={draft ? "Publish this role first" : undefined} checked={draft ? false : enabled} onChange={setEnabled} disabled={draft}/>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={ui.actions}>
      <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save program"}</Button>
      {draft && <Link href={`/intern/dashboard/roles/${program.id}`} className={`${ui.button} ${ui.secondary}`}>Review and publish</Link>}
    </div>
  </form>;
}

const DEFAULT_RUBRIC = [
  { id: "video", label: "Intro video", weight: 1 },
  { id: "skills", label: "Skills & experience", weight: 1 },
  { id: "communication", label: "Communication", weight: 1 },
];

const RETENTION_OPTIONS = [
  { days: null, label: "Never (keep until erased by hand)" },
  { days: 180, label: "6 months" },
  { days: 365, label: "1 year" },
  { days: 730, label: "2 years" },
];

export default function SettingsPage() {
  const { data, commands, notify, updateSettings } = useDashboard();
  // The open section lives in the address bar (?tab=), so a refresh or shared link keeps it.
  const [tabParam, setTab] = useUrlParam("tab", "general");
  const tab = SETTINGS_TABS.some((item) => item.id === tabParam) ? tabParam : "general";
  // Other pages link straight to a section, for example ?tab=github from "Add repository".
  const [leadDays, setLeadDays] = useState(normalizeLeadDays(data.settings.onboardingLeadDays));
  const [name, setName] = useState(data.settings.programName || "Olentra Internship Program");
  const [duration, setDuration] = useState(data.settings.duration || DEFAULT_INTERNSHIP_DURATION);
  const [programEnabled, setProgramEnabled] = useState(Boolean(data.settings.programEnabled));
  const [compensationMode, setCompensationMode] = useState(normalizeCompensationMode(data.settings.compensationMode));
  const [applicationAlerts, setApplicationAlerts] = useState(data.settings.applicationAlerts !== false);
  const [rejectionEmails, setRejectionEmails] = useState(data.settings.rejectionEmails === true);
  const [weeklyDigest, setWeeklyDigest] = useState(data.settings.weeklyDigest === true);
  const [reviewReminder, setReviewReminder] = useState(data.settings.reviewReminder === true);
  const [retentionDays, setRetentionDays] = useState(data.settings.retentionDays ?? null);
  const [rubric, setRubric] = useState(() => data.settings.rubric || DEFAULT_RUBRIC);
  const [checklist, setChecklist] = useState(() => data.settings.onboardingDocuments || []);
  const [deadline, setDeadline] = useState(() => toLocalInputValue(data.settings.applicationDeadline));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => { setLeadDays(normalizeLeadDays(data.settings.onboardingLeadDays)); setName(data.settings.programName || "Olentra Internship Program"); setDuration(data.settings.duration || DEFAULT_INTERNSHIP_DURATION); setProgramEnabled(Boolean(data.settings.programEnabled)); setCompensationMode(normalizeCompensationMode(data.settings.compensationMode)); setApplicationAlerts(data.settings.applicationAlerts !== false); setRejectionEmails(data.settings.rejectionEmails === true); setWeeklyDigest(data.settings.weeklyDigest === true); setReviewReminder(data.settings.reviewReminder === true); setRetentionDays(data.settings.retentionDays ?? null); setRubric(data.settings.rubric || DEFAULT_RUBRIC); setChecklist(data.settings.onboardingDocuments || []); setDeadline(toLocalInputValue(data.settings.applicationDeadline)); }, [data.settings.applicationDeadline, data.settings.duration, data.settings.weeklyDigest, data.settings.reviewReminder, data.settings.onboardingDocuments, data.settings.rubric, data.settings.retentionDays, data.settings.defaultBatch, data.settings.onboardingLeadDays, data.settings.programName, data.settings.programEnabled, data.settings.compensationMode, data.settings.applicationAlerts, data.settings.rejectionEmails]);
  const availableProgram = data.programs.filter(program => isProgramAvailable(program, { programEnabled: true, compensationMode }));
  async function save(event) {
    event.preventDefault();
    if (tab === "general" && !name.trim()) { setError("Enter a program name."); return; }
    if (tab === "general" && !parseDuration(duration)) { setError("Choose a positive duration in months, weeks or days."); return; }
    if (tab === "general" && !(Number.isInteger(Number(leadDays)) && Number(leadDays) >= 0 && Number(leadDays) <= 30)) { setError("Set an onboarding lead time of 0 to 30 days."); return; }
    const deadlineIso = fromLocalInputValue(deadline);
    const deadlineChanged = deadlineIso !== (deadlineTime(data.settings.applicationDeadline) === null ? null : new Date(deadlineTime(data.settings.applicationDeadline)).toISOString());
    if (tab === "general" && deadline && !deadlineIso) { setError("Enter a valid application deadline."); return; }
    if (tab === "general" && deadlineChanged && deadlineIso && Date.parse(deadlineIso) <= Date.now()) { setError("Choose an application deadline in the future."); return; }
    setBusy(true); setError("");
    try {
      const result = await updateSettings(tab === "notifications" ? { applicationAlerts, rejectionEmails, weeklyDigest, reviewReminder } : { programName: name.trim(), onboardingLeadDays: Number(leadDays), durationSpec: parseDuration(duration), programEnabled, compensationMode, retentionDays, rubric: rubric.filter(criterion => criterion.label.trim()), onboardingDocuments: checklist.filter(item => item.label.trim()), ...(deadlineChanged ? { applicationDeadline: deadlineIso } : {}) });
      if (result !== false) { setSaved(true); notify("Program settings saved."); }
    } finally { setBusy(false); }
  }
  function edit(setter, value) { setter(value); setSaved(false); setError(""); }
  return <div className={ui.page}>
    <PageHeader title="Settings" description="Configure your internship program"/>
    <Tabs label="Settings sections" value={tab} onChange={value => { setTab(value); setSaved(false); setError(""); }} items={SETTINGS_TABS}/>
    {tab === "windows" ? <ApplicationWindows settings={data.settings} programs={data.programs} commands={commands} notify={notify}/> : tab === "batches" ? <BatchesSettings commands={commands} notify={notify}/> : tab === "github" ? <GithubAccountsPanel commands={commands} notify={notify}/> : tab === "activity" ? <ActivitySettings commands={commands} notify={notify}/> : tab === "assistant" ? <><StaffAssistantSettings commands={commands} notify={notify}/><AssistantSettings commands={commands} notify={notify}/></> : tab === "warnings" ? <WarningPolicySettings commands={commands} notify={notify}/> : tab === "learning" ? <ResourcesSettings programs={data.programs.filter(program => program.status !== "draft")} commands={commands} notify={notify}/> : tab === "templates" ? <TemplatesSettings commands={commands} notify={notify}/> : tab === "tracks" ? <Panel className={`${styles.settingsPanel} ${styles.settingsForm}`}><div className={styles.sectionHeading}><span><Layers size={19}/></span><div><h2>Internship roles</h2><p>Fee, stipend and applications for each role. Draft roles are listed too, so their fee and stipend are ready before you publish them. To change a role’s text, add a new role or archive one, open <Link href="/intern/dashboard/roles">Internship roles</Link>.</p></div></div><div className={styles.trackCards}>{data.programs.filter(program => program.status !== "archived").map(program => <TrackSettings key={program.id} program={program} configure={commands.configureProgram} notify={notify}/>)}</div><p className={styles.helper}><ShieldCheck size={15}/> Existing application and intern records remain available if applications are paused. The program must also be enabled in General.</p></Panel> : <form onSubmit={save} className={styles.settingsForm}><Panel className={styles.settingsPanel}>
      {tab === "general" ? <><div className={styles.sectionHeading}><span><Settings2 size={19}/></span><div><h2>Program General Settings</h2><p>Manage the internship program and application intake.</p></div></div><div className={styles.switches}><Switch label="Enable Internship Program" description="The master switch: when off, no track takes applications, whatever its window says." checked={programEnabled} onChange={value => edit(setProgramEnabled, value)}/></div>
      <fieldset className={styles.compensationFieldset} aria-describedby="compensation-help compensation-availability">
        <legend>Internship type</legend>
        <p id="compensation-help">Choose whether the program accepts applications based on its stipend. Free means no stipend; applicant fees are configured separately.</p>
        <div className={styles.compensationOptions}>
          {compensationOptions.map(option => <label key={option.value} className={styles.compensationOption}>
            <input type="radio" name="compensationMode" value={option.value} checked={compensationMode === option.value} onChange={() => edit(setCompensationMode, option.value)}/>
            <span><strong>{option.label}</strong><small>{option.description}</small></span>
          </label>)}
        </div>
        <p id="compensation-availability" className={styles.availability} role="status">{availableProgram.length ? `${availableProgram.length} enabled ${availableProgram.length === 1 ? "role matches" : "roles match"} this selection.${programEnabled ? "" : " Enable the program to open applications."}` : "No enabled role matches this selection. Update the stipend in the Roles tab."}</p>
      </fieldset>
      <div className={styles.divider}/>
      <section className={styles.deadlineBlock} aria-labelledby="deadline-heading">
        <div className={styles.deadlineHead}><span><CalendarClock size={18}/></span><div><h3 id="deadline-heading" className={styles.subheading}>Program deadline</h3><p className={styles.helper}>The default for tracks that follow the program. Tracks with their own window (Application windows tab) ignore it. Shown as a countdown on the careers page; applications close automatically at this time.</p></div></div>
        <div className={styles.deadlineControls}>
          <label className={ui.field}>Closes on (your local time)<input type="datetime-local" value={deadline} onChange={event => edit(setDeadline, event.target.value)}/></label>
          <div className={styles.deadlinePresets} role="group" aria-label="Quick deadline presets">
            {DEADLINE_PRESETS.map(preset => <button type="button" key={preset.label} className={styles.presetChip} onClick={() => edit(setDeadline, presetValue(preset))}>{preset.label}</button>)}
            {deadline && <button type="button" className={`${styles.presetChip} ${styles.presetClear}`} onClick={() => edit(setDeadline, "")}><X size={13}/> Remove deadline</button>}
          </div>
        </div>
        {(() => { const summary = deadlineSummary(deadline, data.settings.applicationDeadline); return <p className={styles.deadlineStatus} data-tone={summary.tone} role="status">{summary.text}</p>; })()}
      </section>
      <div className={styles.divider}/>
      <ResultsShared sharedAt={data.settings.resultsSharedAt} setShared={commands.setResultsShared} notify={notify}/>
      <div className={styles.divider}/>
      <p className={styles.helper}><CalendarClock size={15}/> To open, schedule, extend or close individual tracks, use the <button type="button" className={styles.inlineLink} onClick={() => setTab("windows")}>Application windows</button> tab.</p>
      <div className={styles.divider}/><h3 className={styles.subheading}>Internship duration</h3>
      <p className={styles.helper}>New offers use this duration. Each student's start date is chosen when preparing their offer. Issued offers keep their confirmed dates.</p>
      {!parseDuration(duration) && <p role="alert">The previous duration “{duration}” needs review. Choose a precise quantity and unit before sending new offers.</p>}
      <div className={ui.formGrid}>
        <label className={ui.field}>Quantity<input type="number" min="1" step="1" required value={parseDuration(duration)?.quantity || ""} onChange={event=>edit(setDuration, `${event.target.value} ${parseDuration(duration)?.unit||duration.match(/weeks|days|months/)?.[0]||"months"}`)} /></label>
        <label className={ui.field}>Unit<select value={parseDuration(duration)?.unit||duration.match(/weeks|days|months/)?.[0]||"months"} onChange={event=>edit(setDuration,`${parseDuration(duration)?.quantity||1} ${event.target.value}`)}><option value="months">Calendar months</option><option value="weeks">Weeks</option><option value="days">Days</option></select></label>
      </div>
      <p className={styles.helper}>Dates are inclusive. One calendar month from 24 November completes on 23 December. At month end, the next anniversary is clamped to the last day of that month, then one day is subtracted. {parseDuration(duration)?`Configured: ${durationLabel(duration)}.`:""}</p>
      <div className={ui.formGrid}><label className={ui.field}>Onboarding lead time (days)<input type="number" min="0" max="30" step="1" required value={leadDays} onChange={event => edit(setLeadDays, event.target.value)}/><small className={styles.helper}>Offers must close at least this many days before the internship starts, leaving time for documents and onboarding approval.</small></label></div>
      <div className={styles.divider}/><h3 className={styles.subheading}>Workspace details</h3><div className={ui.formGrid}><label className={ui.field}>Program name<input value={name} maxLength={100} onChange={event => edit(setName, event.target.value)}/></label><div className={ui.field}>Current batch<p className={styles.helper}><Layers size={15}/><span><BatchRoutingLine fallback={data.settings.defaultBatch || "Batch 1"}/> To create batches or change this, use the <button type="button" className={styles.inlineLink} onClick={() => setTab("batches")}>Batches</button> tab.</span></p></div></div>
      <div className={styles.divider}/><h3 className={styles.subheading}>Scoring criteria</h3>
      <p className={styles.helper}>Reviewers score each applicant 0–5 on these. A higher weight counts for more in the average.</p>
      <ul className={styles.rubricList}>
        {rubric.map((criterion, index) => <li key={criterion.id || index}>
          <input aria-label={`Criterion ${index + 1} name`} value={criterion.label} maxLength={40} onChange={event => edit(setRubric, rubric.map((item, i) => i === index ? { ...item, label: event.target.value } : item))}/>
          <select aria-label={`Criterion ${index + 1} weight`} value={criterion.weight} onChange={event => edit(setRubric, rubric.map((item, i) => i === index ? { ...item, weight: Number(event.target.value) } : item))}>
            {[1, 2, 3, 4, 5].map(weight => <option key={weight} value={weight}>×{weight}</option>)}
          </select>
          <Button variant="ghost" disabled={rubric.length <= 1} onClick={() => edit(setRubric, rubric.filter((_, i) => i !== index))}>Remove</Button>
        </li>)}
      </ul>
      {rubric.length < 8 && <Button variant="secondary" onClick={() => edit(setRubric, [...rubric, { id: "", label: "", weight: 1 }])}>Add criterion</Button>}
      <div className={styles.divider}/><h3 className={styles.subheading}>Onboarding documents</h3>
      <p className={styles.helper}>Documents new interns upload during onboarding. You approve each one, and onboarding can’t be approved until every required document is.</p>
      {checklist.length > 0 && <ul className={styles.rubricList}>
        {checklist.map((item, index) => <li key={item.id || index}>
          <input aria-label={`Document ${index + 1} name`} value={item.label} maxLength={60} placeholder="ID proof" onChange={event => edit(setChecklist, checklist.map((entry, i) => i === index ? { ...entry, label: event.target.value } : entry))}/>
          <label className={styles.inlineCheck}><input type="checkbox" checked={item.required !== false} onChange={event => edit(setChecklist, checklist.map((entry, i) => i === index ? { ...entry, required: event.target.checked } : entry))}/> Required</label>
          <Button variant="ghost" onClick={() => edit(setChecklist, checklist.filter((_, i) => i !== index))}>Remove</Button>
        </li>)}
      </ul>}
      {checklist.length < 10 && <Button variant="secondary" onClick={() => edit(setChecklist, [...checklist, { id: "", label: "", required: true }])}>Add document</Button>}
      <div className={styles.divider}/><h3 className={styles.subheading}>Applicant data</h3>
      <div className={ui.formGrid}><label className={ui.field}>Delete rejected, declined and withdrawn applicants after
        <select value={retentionDays ?? ""} onChange={event => edit(setRetentionDays, event.target.value ? Number(event.target.value) : null)}>
          {RETENTION_OPTIONS.map(option => <option key={option.label} value={option.days ?? ""}>{option.label}</option>)}
        </select>
      </label></div>
      <p className={styles.helper}><ShieldCheck size={15}/> Off by default. When set, their application, account, files and messages are permanently deleted that long after the final decision, and each deletion is recorded in Staff → Activity.</p></> : <><div className={styles.sectionHeading}><span><Bell size={19}/></span><div><h2>Notification Preferences</h2><p>Choose which applicant and staff updates are sent.</p></div></div><div className={styles.switches}><Switch label="New application alerts" description="Notify the internship team when a new application arrives." checked={applicationAlerts} onChange={value => edit(setApplicationAlerts, value)}/><Switch label="Rejection emails" description="Send a status email when an application is rejected. This is off until you opt in." checked={rejectionEmails} onChange={value => edit(setRejectionEmails, value)}/><Switch label="Weekly summary email" description="Every Monday morning, admins get new applications, reviews waiting and overdue tasks." checked={weeklyDigest} onChange={value => edit(setWeeklyDigest, value)}/><Switch label="Review reminders" description="Email reviewers about applications waiting more than 3 days (admins get unassigned ones). Each application is reminded once." checked={reviewReminder} onChange={value => edit(setReviewReminder, value)}/></div><p className={styles.helper}>Applicant emails are sent after shortlisted, offer, onboarding, and certificate updates, and as a reminder the day before an interview. Internship messages and workflow notifications remain available in the app.</p></>}
      {error && <p className={styles.error} role="alert">{error}</p>}<div className={styles.saveRow}><span>{saved ? <><Check size={15}/> All changes saved</> : "Changes apply after saving."}</span><Button type="submit" disabled={busy}><Save size={15}/>{busy ? "Saving…" : "Save Changes"}</Button></div>
    </Panel></form>}
    <div className={styles.resetPanel}><div><h3>Password recovery</h3><p>After verifying an intern’s identity, staff can reset their password from their application record.</p></div></div>
  </div>;
}

/**
 * Whether the careers page says this intake's results have been shared. It says so only
 * once an admin marks it here, with the date they did; until then it keeps showing
 * "We're reviewing applications". Setting a new deadline or reopening applications clears it.
 */
function ResultsShared({ sharedAt, setShared, notify }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const shared = typeof sharedAt === "string" && deadlineTime(sharedAt) !== null;
  const change = async (next) => {
    setBusy(true); setError("");
    try {
      const result = await setShared(next);
      if (!result?.ok) { setError(result?.error || "Couldn’t update the results status. Try again."); return; }
      setConfirming(false);
      notify(next ? "Results marked as shared. The careers page now shows it." : "Results unmarked. The careers page shows “We’re reviewing applications”.");
    } catch (failure) {
      setError(failure?.message || "Couldn’t update the results status. Try again.");
    } finally { setBusy(false); }
  };
  return <section className={styles.deadlineBlock} aria-labelledby="results-heading">
    <div className={styles.deadlineHead}><span><MailCheck size={18}/></span><div><h3 id="results-heading" className={styles.subheading}>Results</h3><p className={styles.helper}>Once applications close, the careers page shows “We’re reviewing applications”. It says results have been shared only after you mark it here, and shows the date you did.</p></div></div>
    <p className={styles.deadlineStatus} data-tone={shared ? "ok" : undefined} role="status">{shared ? `Marked as shared on ${formatDay(deadlineTime(sharedAt))}. The careers page shows “Results have been shared”.` : "Not marked as shared. The careers page shows “We’re reviewing applications” after the deadline."}</p>
    <div className={styles.deadlinePresets}>
      {!shared
        ? <Button disabled={busy} onClick={() => change(true)}><MailCheck size={16}/> {busy ? "Saving…" : "Mark results as shared"}</Button>
        : confirming
          ? <><span className={styles.helper}>Unmark? The careers page goes back to “We’re reviewing applications”.</span>
              <Button variant="secondary" disabled={busy} onClick={() => change(false)}>{busy ? "Saving…" : "Yes, unmark"}</Button>
              <Button variant="ghost" disabled={busy} onClick={() => { setConfirming(false); setError(""); }}>Cancel</Button></>
          : <Button variant="secondary" onClick={() => setConfirming(true)}>Unmark results as shared</Button>}
    </div>
    {error && <p className={styles.deadlineStatus} data-tone="error" role="alert">{error}</p>}
  </section>;
}

/** "New applications go to Batch 1. People who join go to Batch 2." (shares the top bar's batch list). */
function BatchRoutingLine({ fallback }) {
  const list = useInternQuery("program.batches", {});
  const intake = list.data?.current || fallback, joining = list.data?.joining;
  return <>New applications go to <strong>{intake}</strong>. {joining ? <>People who join go to <strong>{joining}</strong>.</> : "People who join stay in the batch they applied in."}</>;
}
