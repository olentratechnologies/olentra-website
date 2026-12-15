"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowDownToLine, ArrowLeft, ArrowUpRight, BriefcaseBusiness, CalendarDays, Check, ChevronLeft, ChevronRight, CircleCheck, Copy, ExternalLink,
  Eye, FileText, Github, GraduationCap, KeyRound, Link2, Linkedin, Mail, MapPin, MessageSquare, MoreHorizontal, Phone, Send, ShieldAlert,
  UserMinus, Video, X,
} from "lucide-react";
import ProjectPlan from "../../ProjectPlan";
import { StaffProjectLinks } from "../../ProjectLinks";
import { useDashboard } from "../DashboardProvider";
import { useInternship } from "@/components/intern/InternshipProvider";
import { applicationDurationLabel, internScheduleLabel } from "@/lib/intern/opportunities.mjs";
import { hasStaffPermission } from "../staffAccess";
import { downloadAttachment } from "@/lib/intern-attachments.mjs";
import { viewAsHref } from "@/lib/intern/view-as.mjs";
import { useInternQuery } from "../../useInternQuery";
import AssignmentEditor, { AssignExistingProject } from "../AssignmentEditor";
import AssignFromLibrary from "../project-library/AssignFromLibrary";
import { ProjectRequestCard } from "../project-library/RequestProject";
import RemoveFromProjectDialog from "../RemoveFromProjectDialog";
import { linkIsForIntern } from "@/lib/intern/project-membership.mjs";
import QueryStatus from "../QueryStatus";
import ResumeViewer from "../ResumeViewer";
import { ApplicantNextAction, ApplicantWorkflow } from "../CompanyWorkflow";
import StaffAccountControls from "../StaffAccountControls";
import EraseApplicantPanel from "../EraseApplicantPanel";
import CorrectEmailPanel from "../CorrectEmailPanel";
import InternActivityPanel from "../InternActivityPanel";
import ApplicantScorePanel from "../ApplicantScorePanel";
import { ScopeChips } from "../ScheduleSplit";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import AiReviewPanel from "../AiReviewPanel";
import PublicAssignmentPanel from "../PublicAssignmentPanel";
import TemplatePicker from "../TemplatePicker";
import { useBookmarks } from "../useBookmarks";
import { BookmarkToggle, Modal, Pagination, StatusBadge, formatDate } from "../DashboardUI";
import { receivedAt } from "@/lib/intern/overview-model.mjs";
import {
  APPLICATION_STATUSES, BROWSE_KEY, STAGES, applicantTabs, canQuickDecide, isGithub, neighbours, readTab, safeUrl, stageOf, statusDisabled, timeline,
} from "@/lib/intern/applicant-model.mjs";
import {
  Avatar, Button, ConfirmDialog, EmptyState, ErrorState, IconButton, KitProvider, Menu, Pill, RelativeTime, Skeleton, Stepper, TabSet, Tip,
  cx, formatExact, kitStyles, useHotkeys,
} from "../kit";
import { AssignedTasks, IntroVideoPanel } from "./ApplicantParts";
import styles from "./applicant-page.module.css";

const offerTone = { Sent: "blue", Accepted: "green", Declined: "danger", Expired: "neutral", Withdrawn: "neutral" };
const latest = (rows, applicationId) => (rows || []).filter((row) => row.applicationId === applicationId).at(-1) || null;
function dateTimeLocal(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/**
 * One applicant: who they are, where they stand, and every decision about them. The header carries
 * the stage tracker, key facts and the main decisions; tabs (kept in the address bar) hold the
 * review, decision workflow, notes, projects, activity and account tools. The specialist panels
 * (AI review, scoring, offers, onboarding, account tools) keep their own behaviour.
 */
export default function ApplicantWorkspace({ applicationId }) {
  const { data, notify, updateApplication, addActivity } = useDashboard();
  const { commands, account, ready } = useInternship();
  const router = useRouter();
  const isAdmin = account?.staffRole === "admin";
  const canReview = hasStaffPermission(account, "applications.review");
  const canResume = hasStaffPermission(account, "resumes.read");
  const canTasks = hasStaffPermission(account, "tasks.read");
  const canProjects = hasStaffPermission(account, "projects.read");
  const canActivity = hasStaffPermission(account, "activity.read");
  const application = (data.applications || []).find((item) => item.id === applicationId);
  const canMessage = hasStaffPermission(account, application?.status === "Joined" ? "messages.interns" : "messages.applicants");
  const [resumeOpen, setResumeOpen] = useState(false);

  // ---- The full record (the list only carries a summary) ----
  const [loadingRecord, setLoadingRecord] = useState(true);
  const [recordError, setRecordError] = useState("");
  const loadRecord = useCallback(() => {
    let active = true;
    setLoadingRecord(true); setRecordError("");
    commands.getApplication(applicationId).then((result) => { if (active) { setRecordError(result.ok ? "" : result.error); setLoadingRecord(false); } });
    return () => { active = false; };
  }, [commands, applicationId]);
  useEffect(() => loadRecord(), [loadRecord]);

  // ---- Tabs, kept in the address bar ----
  const notes = application?.notes || [];
  const tabs = applicantTabs({ canReview, isAdmin, canMessage, canProjects, canTasks, notes: notes.length });
  const [tab, setTabState] = useState(() => (typeof window === "undefined" ? "overview" : readTab(window.location.search, tabs)));
  const setTab = useCallback((next) => {
    setTabState(next);
    const query = new URLSearchParams(window.location.search);
    if (next === "overview") query.delete("tab"); else query.set("tab", next);
    const text = query.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${text ? `?${text}` : ""}`);
  }, []);
  useEffect(() => { if (!tabs.some((item) => item.id === tab)) setTabState(tabs[0].id); }, [tabs, tab]);

  // ---- Previous / next in the list the reviewer came from ----
  const [around, setAround] = useState(null);
  useEffect(() => { try { setAround(neighbours(JSON.parse(sessionStorage.getItem(BROWSE_KEY) || "null"), applicationId)); } catch { setAround(null); } }, [applicationId]);
  const go = useCallback((id) => { if (id) router.push(`/intern/dashboard/applications/${encodeURIComponent(id)}${tab !== "overview" ? `?tab=${tab}` : ""}`); }, [router, tab]);
  useHotkeys({ k: () => go(around?.prev), j: () => go(around?.next), u: () => router.push(around?.href || "/intern/dashboard/applications") });

  // ---- Interview ----
  const listedInterview = (data.interviews || []).find((item) => item.applicationId === applicationId) || null;
  const [savedInterview, setSavedInterview] = useState(listedInterview);
  const interview = savedInterview || listedInterview;
  const [interviewTime, setInterviewTime] = useState(dateTimeLocal(interview?.scheduledAt));
  const [meetingUrl, setMeetingUrl] = useState(interview?.meetingUrl || "");
  const [cancelling, setCancelling] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  useEffect(() => {
    setSavedInterview(listedInterview);
    setInterviewTime(dateTimeLocal(listedInterview?.scheduledAt));
    setMeetingUrl(listedInterview?.meetingUrl || "");
  }, [applicationId, listedInterview?.id, listedInterview?.scheduledAt, listedInterview?.meetingUrl]);

  const [status, setStatus] = useState(application?.status || "Applied");
  const [note, setNote] = useState("");
  const [contactOpen, setContactOpen] = useState(false);
  const [subject, setSubject] = useState("Your Olentra internship application");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmDecline, setConfirmDecline] = useState(false);
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const bookmarks = useBookmarks({ commands, notify, onChanged: () => commands.getApplication(applicationId) });
  useEffect(() => { setStatus(application?.status || "Applied"); }, [application?.status, applicationId]);
  useEffect(() => { setNote(""); setContactOpen(false); setSubject("Your Olentra internship application"); setMessage(""); }, [applicationId]);

  // ---- Projects ----
  const [linkedProjectPage, setLinkedProjectPage] = useState(1);
  const [editor, setEditor] = useState(null);
  const [resourcesProjectId, setResourcesProjectId] = useState(null);
  const [removingProject, setRemovingProject] = useState(null);
  const canManageProjects = canProjects && hasStaffPermission(account, "projects.manage");
  const canManageTasks = canTasks && hasStaffPermission(account, "tasks.manage");
  const activeIntern = data.interns?.some((intern) => intern.applicationId === applicationId && intern.status === "Active");
  const projectQuery = useInternQuery("project.list", { applicationId, page: linkedProjectPage, pageSize: 10 }, { enabled: tab === "projects" && canProjects });
  const projectListing = projectQuery.data || { items: [], total: 0 };
  useEffect(() => { setLinkedProjectPage(1); setEditor(null); }, [applicationId]);
  useEffect(() => { if (projectQuery.data) setLinkedProjectPage((page) => Math.min(page, Math.max(1, Math.ceil(projectQuery.data.total / 10)))); }, [projectQuery.data]);
  const linkedProjects = projectListing.items;

  // ---- Timeline: status changes and the emails they sent (emails go out a few seconds later) ----
  const emailQuery = useInternQuery("application.emails", { applicationId, version: application?.version }, { enabled: Boolean(application) });
  const refreshEmails = emailQuery.refresh;
  useEffect(() => {
    if (!application) return undefined;
    const timers = [5000, 20000].map((delay) => setTimeout(() => { void refreshEmails(); }, delay));
    return () => timers.forEach(clearTimeout);
  }, [application?.version, refreshEmails]);
  const flow = useMemo(() => timeline(application?.history, emailQuery.data?.items), [application?.history, emailQuery.data]);
  const activities = useMemo(() => (data.activity || []).filter((activity) => activity.applicationId === applicationId), [data.activity, applicationId]);

  if (!ready || loadingRecord) return <LoadingLayout />;
  if (recordError) {
    return (
      <KitProvider><div className={styles.page}>
        <BackLink href={around?.href} />
        <div className={kitStyles.widget}><ErrorState message={recordError} onRetry={loadRecord} /></div>
      </div></KitProvider>
    );
  }
  if (!application) {
    return (
      <KitProvider><div className={styles.page}>
        <BackLink href={around?.href} />
        <div className={kitStyles.widget}><EmptyState icon={X} tone="neutral" title="Application not found">This applicant is no longer available. They may have been deleted.</EmptyState></div>
      </div></KitProvider>
    );
  }

  // ---- Decisions (unchanged rules) ----
  async function saveStatus(event) {
    event.preventDefault();
    if (status === application.status) { notify("This application status is already up to date."); return; }
    if (busy) return;
    setBusy("status");
    try {
      if ((await updateApplication(applicationId, { status })) === false) return;
      notify(`${application.name}’s application status updated.`);
    } finally { setBusy(""); }
  }
  async function quickApprove() {
    if (busy || application.status === "Selected" || application.status === "Joined") return;
    setBusy("status");
    try {
      if ((await updateApplication(applicationId, { status: "Selected" })) === false) return;
      setStatus("Selected");
      notify(`${application.name} has been approved! Selection email and portal invite sent.`);
    } finally { setBusy(""); }
  }
  async function quickReject() {
    if (busy || application.status === "Rejected") return;
    setBusy("status");
    try {
      if ((await updateApplication(applicationId, { status: "Rejected" })) === false) return;
      setStatus("Rejected");
      notify(`${application.name}’s application marked as not selected.`);
    } finally { setBusy(""); }
  }
  async function saveInterview(event) {
    event.preventDefault();
    if (!interviewTime || !meetingUrl.trim() || busy) return;
    setBusy("interview");
    try {
      const result = await commands.scheduleInterview(applicationId, { scheduledAt: new Date(interviewTime).toISOString(), meetingUrl: meetingUrl.trim() });
      if (!result.ok) { notify(result.error || "The interview could not be scheduled."); return; }
      setSavedInterview(result.data);
      notify(`${application.name}’s interview was scheduled.`);
    } finally { setBusy(""); }
  }
  async function cancelInterview() {
    if (busy) return;
    setBusy("interview");
    try {
      const result = await commands.cancelInterview(applicationId, cancelReason.trim());
      if (!result.ok) { notify(result.error || "The interview could not be cancelled."); return; }
      setSavedInterview(result.data);
      setCancelling(false); setCancelReason("");
      notify("Interview cancelled. The applicant has been emailed.");
    } finally { setBusy(""); }
  }
  async function saveNote(event) {
    event.preventDefault();
    const text = note.trim();
    if (!text || busy) return;
    setBusy("note");
    try {
      const saved = await updateApplication(applicationId, { notes: [...notes, { id: `note-${Date.now()}`, text, author: account?.name || data.user?.name || "Admin", date: new Date().toISOString() }] });
      if (saved === false) return;
      await addActivity({ title: "Reviewer note added", detail: `${data.user?.name || "Admin"} added a note for ${application.name}.`, applicationId, tone: "purple", icon: "application" });
      setNote("");
      notify("Reviewer note saved.");
    } finally { setBusy(""); }
  }
  async function downloadResume() {
    if (!application.resumeAttachmentId) { notify("No resume is on file for this application."); return; }
    try { await downloadAttachment(application.resumeAttachmentId); notify(`${application.name}’s resume downloaded.`); }
    catch (error) { notify(error?.message || "This resume could not be downloaded."); }
  }
  async function saveContact(event) {
    event.preventDefault();
    if (!subject.trim() || !message.trim() || busy) return;
    setBusy("contact");
    try {
      const result = await commands.sendMessage(applicationId, { subject: subject.trim(), body: message.trim() });
      if (!result?.ok) { notify(result?.error || "The message could not be sent."); return; }
      setContactOpen(false); setMessage("");
      notify("Message sent to this applicant’s portal.");
    } finally { setBusy(""); }
  }
  async function copy(text, what) {
    try { await navigator.clipboard.writeText(text); notify(`${what} copied.`); } catch { notify("Your browser blocked copying."); }
  }

  // ---- Derived facts ----
  const first = application.name.split(/\s+/)[0];
  const stage = stageOf(application.status, application.history);
  const offer = latest(data.offers, applicationId);
  const workLink = safeUrl(application.github);
  const workIsGithub = Boolean(workLink) && isGithub(workLink);
  const scheduledInterview = interview && interview.status !== "Cancelled" ? interview : null;
  // Approve and decline are final decisions: the server allows them for admins only.
  const decide = canReview && canQuickDecide(application.status, isAdmin);
  const canChangeStatus = canReview && (isAdmin || ["Applied", "Under Review", "Shortlisted"].includes(application.status));
  const color = (data.programs || []).find((program) => program.id === application.programId)?.color || "var(--ad-blue)";

  const contactCard = (
    <section className={kitStyles.widget} aria-labelledby="contact-title">
      <h2 id="contact-title" className={styles.cardTitle}>Contact & links</h2>
      <ul className={styles.contactList}>
        <li><Mail size={15} aria-hidden="true" /><a href={`mailto:${application.email}`}>{application.email}</a><IconButton label="Copy email" icon={Copy} size="sm" onClick={() => void copy(application.email, "Email")} /></li>
        <li><Phone size={15} aria-hidden="true" />{application.phone ? <a href={`tel:${application.phone.replace(/[^+\d]/g, "")}`}>{application.phone}</a> : <span className={styles.muted}>Not provided</span>}</li>
        <li><GraduationCap size={15} aria-hidden="true" /><span>{application.college || <span className={styles.muted}>Not provided</span>}</span></li>
        <li><MapPin size={15} aria-hidden="true" /><span>{application.location || <span className={styles.muted}>Not provided</span>}</span></li>
        <li>{workIsGithub ? <Github size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}{workLink ? <a href={workLink} target="_blank" rel="noreferrer">{workIsGithub ? "GitHub" : "Portfolio or work link"} <ExternalLink size={11} aria-hidden="true" /></a> : <span className={styles.muted}>{workIsGithub ? "GitHub" : "Portfolio or work link"} not provided</span>}</li>
        <li><Linkedin size={15} aria-hidden="true" />{safeUrl(application.linkedin) ? <a href={safeUrl(application.linkedin)} target="_blank" rel="noreferrer">LinkedIn <ExternalLink size={11} aria-hidden="true" /></a> : <span className={styles.muted}>LinkedIn not provided</span>}</li>
        <li><Video size={15} aria-hidden="true" />{safeUrl(application.videoUrl) ? <a href={safeUrl(application.videoUrl)} target="_blank" rel="noreferrer">Intro video <ExternalLink size={11} aria-hidden="true" /></a> : <span className={styles.muted}>Intro video not provided</span>}</li>
      </ul>
    </section>
  );
  const detailsCard = (
    <section className={kitStyles.widget} aria-labelledby="details-title">
      <h2 id="details-title" className={styles.cardTitle}>Application</h2>
      <dl className={styles.facts}>
        <div><dt>Role</dt><dd><span className={styles.roleChip}><i style={{ "--swatch": color }} aria-hidden="true" />{application.program}</span></dd></div>
        <div><dt>Schedule</dt><dd>{internScheduleLabel(application.schedule)}</dd></div>
        <div><dt>Work mode</dt><dd>{application.workMode === "remote" ? "100% remote" : "Not provided"}</dd></div>
        <div><dt>Duration</dt><dd>{applicationDurationLabel(application)}</dd></div>
        <div><dt>Batch</dt><dd>{application.batch || "—"}</dd></div>
        <div><dt>Applied</dt><dd>{formatDate(application.appliedOn)}</dd></div>
        <div><dt>Reference</dt><dd className={styles.mono}>{application.id}</dd></div>
      </dl>
      <h3 className={styles.subheading}>Skills</h3>
      <div className={styles.skills}>{application.skills?.length ? application.skills.map((skill) => <span key={skill}>{skill}</span>) : <span className={styles.muted}>No skills added.</span>}</div>
    </section>
  );
  const timelineCard = (
    <section className={kitStyles.widget} aria-labelledby="flow-title">
      <h2 id="flow-title" className={styles.cardTitle}>Timeline</h2>
      {flow.events.length ? (
        <ol className={styles.flow}>
          {flow.events.map((event, index) => (
            <li key={event.id || `${event.title}-${index}`} data-kind={event.kind} data-current={index === flow.current || undefined} data-failed={event.failed || undefined}>
              <span className={styles.flowDot} aria-hidden="true">{event.kind === "email" ? (event.failed ? <X size={10} strokeWidth={3} /> : <Mail size={10} strokeWidth={2.5} />) : index === flow.current ? <span /> : <Check size={11} strokeWidth={3} />}</span>
              <div>
                <strong>{event.title}</strong>
                {event.date && <RelativeTime value={event.date} className={styles.flowTime} />}
                {event.detail && <p>{event.detail}</p>}
              </div>
            </li>
          ))}
        </ol>
      ) : <p className={styles.muted}>Application submitted on {formatDate(application.appliedOn)}.</p>}
    </section>
  );

  const moreItems = [
    canChangeStatus && { label: "Change status…", icon: Check, onSelect: () => setTab("decision") },
    canReview && application.status === "Shortlisted" && { label: scheduledInterview ? "Update interview…" : "Schedule interview…", icon: CalendarDays, onSelect: () => setTab("decision") },
    canResume && application.resumeAttachmentId && { label: "Download résumé", icon: ArrowDownToLine, onSelect: () => void downloadResume() },
    { label: "Copy email address", icon: Copy, onSelect: () => void copy(application.email, "Email") },
    { label: "Copy link to this applicant", icon: Link2, onSelect: () => void copy(`${window.location.origin}/intern/dashboard/applications/${encodeURIComponent(application.id)}`, "Link") },
    isAdmin && "separator",
    // Admins can see the candidate's portal exactly as they do, view only, once they can open it themselves.
    isAdmin && (["Selected", "Joined"].includes(application.status)
      ? { label: "View their portal (view only)", icon: Eye, onSelect: () => window.open(viewAsHref(application.id), "_blank", "noopener") }
      : { label: "View their portal (opens once Selected)", icon: Eye, disabled: true, onSelect: () => {} }),
    isAdmin && { label: "Account & data tools", icon: ShieldAlert, onSelect: () => setTab("admin") },
  ].filter(Boolean);

  return (
    <KitProvider>
      <div className={styles.page}>
        <nav className={styles.topBar} aria-label="Applicant navigation">
          <BackLink href={around?.href} />
          {around && (
            <div className={styles.pager}>
              <span>{around.position} of {around.total}</span>
              <IconButton label="Previous applicant (K)" icon={ChevronLeft} disabled={!around.prev} onClick={() => go(around.prev)} />
              <IconButton label="Next applicant (J)" icon={ChevronRight} disabled={!around.next} onClick={() => go(around.next)} />
            </div>
          )}
        </nav>

        <header className={cx(kitStyles.widget, styles.hero)}>
          <div className={styles.identity}>
            <Avatar name={application.name} initials={application.initials} color={application.avatarColor} size={64} />
            <div className={styles.identityText}>
              <h1>{application.name}
                <BookmarkToggle size={20} bookmarked={bookmarks.isBookmarked(application)} name={application.name} by={application.bookmarkedByName} on={application.bookmarkedOn} canEdit={canReview} busy={bookmarks.isBusy(application)} onToggle={(next) => void bookmarks.setBookmarked([application], next)} />
              </h1>
              <p>{application.college || "Internship applicant"}</p>
              <div className={styles.badges}>
                <StatusBadge status={application.status} />
                {/* Where they sit in the hierarchy: Batch → Full-time / Part-time → role. */}
                <ScopeChips batch={application.batch} schedule={application.schedule} role={application.program} />
                {application.test && <Pill tone="warning" dot={false} title="Submitted by an admin as a test">Test application</Pill>}
                {application.bookmarked && bookmarks.isBookmarked(application) && <Pill tone="neutral" dot={false}>Bookmarked{application.bookmarkedByName ? ` by ${application.bookmarkedByName}` : ""}</Pill>}
              </div>
            </div>
            <div className={styles.heroActions}>
              {canResume && <Button icon={FileText} onClick={() => setResumeOpen(true)} disabled={!application.resumeAttachmentId} title={application.resumeAttachmentId ? undefined : "No résumé on file"}>Résumé</Button>}
              {canMessage && <Button icon={Mail} onClick={() => setContactOpen(true)}>Contact</Button>}
              {decide && <Button variant="danger" icon={X} disabled={Boolean(busy)} onClick={() => setConfirmDecline(true)}>Decline</Button>}
              {decide && <Button variant="primary" icon={Check} disabled={Boolean(busy)} onClick={() => void quickApprove()} title={`Marks ${first} Selected and emails a “You’re selected” message with a portal link`}>Approve & invite</Button>}
              <Menu label="More actions" trigger={<IconButton label="More actions" icon={MoreHorizontal} />} items={moreItems} />
            </div>
          </div>
          <Stepper label="Application stage" steps={STAGES} current={stage.index} reached={stage.reached} closedLabel={stage.closedLabel} />
          <dl className={styles.keyFacts}>
            <div><dt>Applied</dt><dd><RelativeTime value={receivedAt(application)} /></dd></div>
            <div><dt>AI score</dt><dd>{typeof application.aiScore === "number" ? <Tip content={application.aiRecommendation || "AI review"}><b tabIndex={0}>{application.aiScore.toFixed(1)}<small> / 10</small></b></Tip> : application.aiReviewStatus === "pending" ? "Reviewing…" : "—"}</dd></div>
            <div><dt>Reviewer</dt><dd>{application.assignedToName || <span className={styles.muted}>Unassigned</span>}</dd></div>
            <div><dt>Interview</dt><dd>{scheduledInterview ? <Tip content={formatExact(scheduledInterview.scheduledAt)}><span tabIndex={0}>{new Date(scheduledInterview.scheduledAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span></Tip> : <span className={styles.muted}>None</span>}</dd></div>
            <div><dt>Offer</dt><dd>{offer ? <Pill tone={offerTone[offer.status] || "neutral"}>{offer.status === "Sent" ? "Sent, awaiting reply" : offer.status}</Pill> : <span className={styles.muted}>None</span>}</dd></div>
          </dl>
        </header>

        {application.otherApplications?.length > 0 && (
          <div className={styles.callout} role="note">
            <strong>Also applied for {application.otherApplications.length === 1 ? "another role" : `${application.otherApplications.length} other roles`}:</strong>{" "}
            {application.otherApplications.map((other, index) => <span key={other.id}>{index ? ", " : ""}<Link href={`/intern/dashboard/applications/${other.id}`}>{other.program || other.programId}</Link> ({other.status})</span>)}.
            {" "}Each application is reviewed on its own; if selected, they share one portal account.
          </div>
        )}
        {application.possibleDuplicates?.length > 0 && (
          <div className={styles.callout} data-tone="warning" role="note">
            <strong>Possible duplicate.</strong> Another application uses the same LinkedIn profile:{" "}
            {application.possibleDuplicates.map((otherId, index) => <span key={otherId}>{index ? ", " : ""}<Link href={`/intern/dashboard/applications/${otherId}`}>{otherId}</Link></span>)}
          </div>
        )}

        <TabSet label="Applicant information" value={tab} onChange={setTab} className={styles.tabs} items={tabs.map((item) => ({
          value: item.id, label: item.label, count: item.count,
          content: (
            <div className={styles.tabBody}>
              {item.id === "overview" && (
                <div className={styles.split}>
                  <div className={styles.main}>
                    {safeUrl(application.videoUrl) && <IntroVideoPanel url={application.videoUrl} name={application.name} />}
                    <AiReviewPanel application={application} commands={commands} notify={notify} canReview={canReview} />
                    <ApplicantScorePanel applicationId={application.id} assignedTo={application.assignedTo} canReview={canReview} commands={commands} notify={notify} onAssigned={() => void commands.getApplication(application.id)} />
                    <PublicAssignmentPanel applicationId={application.id} />
                  </div>
                  <aside className={styles.aside}>{contactCard}{detailsCard}{timelineCard}</aside>
                </div>
              )}

              {item.id === "decision" && (
                <div className={styles.split}>
                  <div className={styles.main}>
                    {isAdmin && <ApplicantNextAction applicationId={applicationId} onOpenWorkflow={() => document.getElementById("applicant-workflow")?.scrollIntoView({ behavior: "smooth" })} />}
                    {canChangeStatus && (
                      <section className={kitStyles.widget} aria-labelledby="decision-title">
                        <h2 id="decision-title" className={styles.cardTitle}>Decision</h2>
                        <p className={styles.lead}>Approving marks this {scheduleLabel(application.schedule) ? `${scheduleLabel(application.schedule).toLowerCase()} ` : ""}applicant Selected and emails them a “You’re selected” message with a link to sign in to their portal. Send the offer afterwards.</p>
                        {decide && (
                          <div className={styles.decisionButtons}>
                            <Button variant="primary" icon={Check} disabled={Boolean(busy)} onClick={() => void quickApprove()}>Approve & invite {first}</Button>
                            <Button variant="danger" icon={X} disabled={Boolean(busy)} onClick={() => setConfirmDecline(true)}>Decline</Button>
                          </div>
                        )}
                        <form className={styles.inlineForm} onSubmit={saveStatus}>
                          <label className={styles.field}>
                            <span>Or set the status</span>
                            <select value={status} onChange={(event) => setStatus(event.target.value)}>
                              {APPLICATION_STATUSES.map((value) => <option key={value} disabled={statusDisabled(value, application.status, isAdmin)}>{value}</option>)}
                            </select>
                          </label>
                          <Button type="submit" icon={Check} disabled={status === application.status || Boolean(busy)}>{busy === "status" ? "Saving…" : "Save status"}</Button>
                        </form>
                        <p className={styles.muted}>
                          {application.status === "Joined" ? <>This applicant has joined the program. Manage their active, completed, or dropped status in <Link href="/intern/dashboard/interns">Interns</Link>.</> : "Approve the applicant’s submitted onboarding to activate their internship."}
                        </p>
                      </section>
                    )}
                    {canReview && application.status === "Shortlisted" && (
                      <section className={kitStyles.widget} aria-labelledby="interview-title">
                        <h2 id="interview-title" className={styles.cardTitle}>Interview</h2>
                        {scheduledInterview && (
                          <div className={styles.interviewNow}>
                            <CalendarDays size={18} aria-hidden="true" />
                            <div><strong>{formatExact(scheduledInterview.scheduledAt)}</strong><a href={scheduledInterview.meetingUrl} target="_blank" rel="noreferrer">Open meeting link <ExternalLink size={11} aria-hidden="true" /></a></div>
                            <Button variant="ghost" disabled={Boolean(busy)} onClick={() => setCancelling(true)}>Cancel interview</Button>
                          </div>
                        )}
                        {interview?.status === "Cancelled" && <p className={styles.muted}>The interview on {formatExact(interview.scheduledAt)} was cancelled{interview.cancelReason ? `: ${interview.cancelReason}` : "."} Schedule a new time below.</p>}
                        <form className={styles.interviewForm} onSubmit={saveInterview}>
                          <label className={styles.field}><span>Date and time</span><input type="datetime-local" value={interviewTime} onChange={(event) => setInterviewTime(event.target.value)} required /></label>
                          <label className={styles.field}><span>Meeting link</span><input type="url" value={meetingUrl} onChange={(event) => setMeetingUrl(event.target.value)} placeholder="https://…" maxLength={2000} required /></label>
                          <Button type="submit" variant="primary" icon={CalendarDays} disabled={Boolean(busy) || !interviewTime || !meetingUrl.trim()}>{busy === "interview" ? "Saving…" : scheduledInterview ? "Update interview" : "Schedule interview"}</Button>
                        </form>
                      </section>
                    )}
                    {(isAdmin || canMessage) && <div id="applicant-workflow"><ApplicantWorkflow applicationId={applicationId} /></div>}
                    {!canChangeStatus && !(isAdmin || canMessage) && <div className={kitStyles.widget}><EmptyState icon={ShieldAlert} tone="neutral" title="No decisions for your role">Decisions on this application are made by reviewers and admins.</EmptyState></div>}
                  </div>
                  <aside className={styles.aside}>{timelineCard}</aside>
                </div>
              )}

              {item.id === "notes" && (
                <div className={styles.split}>
                  <div className={styles.main}>
                    <section className={kitStyles.widget} aria-labelledby="notes-title">
                      <h2 id="notes-title" className={styles.cardTitle}>Reviewer notes <span className={styles.count}>{notes.length}</span></h2>
                      {canReview && (
                        <form className={styles.noteForm} onSubmit={saveNote}>
                          <label className={styles.field} htmlFor="applicant-review-note"><span>Add a note for the team</span></label>
                          <textarea id="applicant-review-note" rows={3} placeholder="An observation, interview update, or next step…" value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} required />
                          <div><span className={styles.muted}>{note.length}/2000</span><Button type="submit" variant="primary" icon={MessageSquare} disabled={!note.trim() || Boolean(busy)}>Save note</Button></div>
                        </form>
                      )}
                      {notes.length ? (
                        <ol className={styles.noteList}>
                          {[...notes].reverse().map((entry, index) => (
                            <li key={entry.id || index}>
                              <Avatar name={entry.author || "Program team"} size={30} />
                              <div>
                                <div className={styles.noteMeta}><strong>{entry.author || "Program team"}</strong>{entry.date && <RelativeTime value={entry.date} />}</div>
                                <p>{typeof entry === "string" ? entry : entry.text || entry.content}</p>
                              </div>
                            </li>
                          ))}
                        </ol>
                      ) : <EmptyState icon={MessageSquare} tone="purple" title="No notes yet">{canReview ? "Add the first note to share your review with the program team." : "Reviewers' notes will appear here."}</EmptyState>}
                    </section>
                  </div>
                  <aside className={styles.aside}>
                    <section className={kitStyles.widget} aria-labelledby="about-title">
                      <h2 id="about-title" className={styles.cardTitle}>About {first}</h2>
                      <p className={styles.bio}>{application.bio || application.resumeSummary || "No profile summary has been provided."}</p>
                      {canResume && (
                        <div className={styles.resumeRow}>
                          <FileText size={18} aria-hidden="true" />
                          <span>{application.resumeAttachmentId ? "Résumé on file" : "No résumé on file"}</span>
                          <Button variant="ghost" icon={FileText} disabled={!application.resumeAttachmentId} onClick={() => setResumeOpen(true)}>View</Button>
                          <Button variant="ghost" icon={ArrowDownToLine} disabled={!application.resumeAttachmentId} onClick={() => void downloadResume()} aria-label={`Download ${application.name}’s résumé`}>Download</Button>
                        </div>
                      )}
                    </section>
                  </aside>
                </div>
              )}

              {item.id === "projects" && (
                <div className={styles.stack}>
                  {canTasks && <AssignedTasks key={applicationId} applicationId={applicationId} applicant={application} canManage={canManageTasks && activeIntern} canReadSubmissions={hasStaffPermission(account, "submissions.read")} onEdit={setEditor} />}
                  {canProjects && (
                    <section className={kitStyles.widget} aria-labelledby="projects-title">
                      <div className={styles.cardHead}>
                        <h2 id="projects-title" className={styles.cardTitle}>Projects <span className={styles.count}>{projectListing.total}</span></h2>
                        {canManageProjects && activeIntern && <div className={styles.cardActions}>
                          {canManageTasks && hasStaffPermission(account, "interns.read") && <Button onClick={() => setEditor({ action: "library" })}>Assign from library</Button>}
                          <Button onClick={() => setEditor({ action: "assign" })}>Assign existing project</Button>
                          <Button variant="primary" onClick={() => setEditor({ kind: "project", action: "create" })}>Create project</Button>
                        </div>}
                      </div>
                      {canManageProjects && activeIntern && !linkedProjects.some((project) => project.status !== "Completed") && hasStaffPermission(account, "interns.read") && (
                        <ProjectRequestCard applicationId={applicationId} internName={application.name} canRequest canAssign={canManageTasks} />
                      )}
                      {linkedProjects.length ? (
                        <div className={styles.projects}>
                          {linkedProjects.map((project) => {
                            const theirLinks = (project.links || []).filter((link) => linkIsForIntern(link, application.id));
                            const teammates = Math.max(0, (project.team?.length || 1) - 1);
                            return (
                              <article className={styles.project} key={project.id}>
                                <div className={styles.projectHead}><BriefcaseBusiness size={20} aria-hidden="true" /><h3>{project.name}</h3><StatusBadge status={project.status} /></div>
                                {project.description && <p>{project.description}</p>}
                                <dl className={styles.projectFacts} aria-label="Shared project details">
                                  <div><dt>Project due</dt><dd>{project.dueOn ? formatDate(project.dueOn) : "Not set"}</dd></div>
                                  <div><dt>Overall progress</dt><dd>{project.progress ?? 0}%</dd></div>
                                  <div><dt>Teammates</dt><dd>{teammates ? `${teammates} other ${teammates === 1 ? "intern" : "interns"}` : "Only this intern"}</dd></div>
                                </dl>
                                <ProjectPlan project={project} canEdit={false} />
                                <div className={styles.projectFooter}>
                                  <Button onClick={() => setResourcesProjectId(project.id)}>Resources ({theirLinks.length})</Button>
                                  {canManageTasks && activeIntern && <Button onClick={() => setEditor({ kind: "task", action: "create", project })}>Assign task</Button>}
                                  {canManageProjects && <Button variant="ghost" icon={UserMinus} onClick={() => setRemovingProject(project)}>Remove from project</Button>}
                                  <Link className={kitStyles.linkButton} href={`/intern/dashboard/projects/${encodeURIComponent(project.id)}`}>Open project <ArrowUpRight size={14} aria-hidden="true" /></Link>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      ) : <EmptyState icon={BriefcaseBusiness} title="No projects yet">Projects appear here when {first} joins a project team.</EmptyState>}
                      <QueryStatus query={projectQuery} label="assigned projects" />
                      <Pagination page={linkedProjectPage} pageSize={10} total={projectListing.total} onChange={setLinkedProjectPage} />
                    </section>
                  )}
                </div>
              )}

              {item.id === "activity" && (
                <div className={styles.stack}>
                  {canActivity && application.accountId && <InternActivityPanel applicationId={applicationId} name={application.name} />}
                  <section className={kitStyles.widget} aria-labelledby="activity-title">
                    <h2 id="activity-title" className={styles.cardTitle}>Everything that happened</h2>
                    <ActivityList activities={activities} flow={flow.events} />
                  </section>
                </div>
              )}

              {item.id === "admin" && isAdmin && (
                <div className={styles.stack}>
                  <StaffAccountControls application={application} commands={commands} notify={notify} />
                  {application.accountId && (
                    <section className={kitStyles.widget} aria-labelledby="recovery-title">
                      <h2 id="recovery-title" className={styles.cardTitle}><KeyRound size={16} aria-hidden="true" /> Staff-assisted password recovery</h2>
                      <p className={styles.lead}>Verify the applicant’s identity before setting a new password. Existing sessions will be signed out.</p>
                      <form className={styles.inlineForm} onSubmit={async (event) => {
                        event.preventDefault(); setRecoveryBusy(true);
                        const result = await commands.resetPassword(application.accountId, recoveryPassword);
                        setRecoveryBusy(false);
                        if (!result.ok) { notify(result.error); return; }
                        setRecoveryPassword(""); notify("Password reset. Share the new password securely with the applicant.");
                      }}>
                        <label className={styles.field}><span>New password (12+ characters)</span><input type="password" minLength={12} maxLength={256} required value={recoveryPassword} onChange={(event) => setRecoveryPassword(event.target.value)} autoComplete="new-password" /></label>
                        <Button type="submit" disabled={recoveryBusy}>{recoveryBusy ? "Saving…" : "Reset password"}</Button>
                      </form>
                    </section>
                  )}
                  <CorrectEmailPanel application={application} commands={commands} notify={notify} />
                  <div className={styles.danger}><EraseApplicantPanel application={application} commands={commands} notify={notify} /></div>
                </div>
              )}
            </div>
          ),
        }))} />
      </div>

      {/* ---- Dialogs ---- */}
      {canResume && <ResumeViewer application={application} open={resumeOpen} onOpenChange={setResumeOpen} />}
      <ConfirmDialog open={confirmDecline} onOpenChange={setConfirmDecline} danger confirmLabel="Decline application" title={`Decline ${first}’s application?`}
        onConfirm={() => { setConfirmDecline(false); void quickReject(); }}>
        {application.name} is moved to Rejected and told in their portal that their application was not selected. You can change the decision later.
      </ConfirmDialog>
      <Dialog.Root open={cancelling} onOpenChange={(next) => { if (!busy) setCancelling(next); }}>
        <Dialog.Portal>
          <Dialog.Overlay className={kitStyles.overlay} />
          <Dialog.Content className={kitStyles.dialog} style={{ width: "min(460px, calc(100vw - 32px))" }}>
            <form onSubmit={(event) => { event.preventDefault(); void cancelInterview(); }}>
              <div className={kitStyles.dialogHeader}><div><Dialog.Title>Cancel this interview?</Dialog.Title><Dialog.Description>{first} is emailed that the interview is cancelled. You can schedule a new time afterwards.</Dialog.Description></div></div>
              <div className={kitStyles.dialogBody}><label className={styles.field}><span>Reason for the applicant (optional)</span><textarea rows={3} maxLength={500} value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} placeholder="e.g. The interviewer is unavailable; we'll send a new time." /></label></div>
              <div className={kitStyles.dialogFooter}>
                <Dialog.Close asChild><Button variant="ghost">Keep interview</Button></Dialog.Close>
                <Button type="submit" variant="danger" disabled={busy === "interview"}>{busy === "interview" ? "Cancelling…" : "Cancel interview"}</Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Modal open={contactOpen} onOpenChange={setContactOpen} title={`Message ${first}`} description="Sends a message to this applicant’s internship portal.">
        <form className={styles.modalForm} onSubmit={saveContact}>
          <label className={styles.field}><span>To</span><input value={application.email} readOnly type="email" /></label>
          <TemplatePicker application={application} interview={interview} onPick={(nextSubject, nextBody) => { setSubject(nextSubject); setMessage(nextBody); }} />
          <label className={styles.field}><span>Subject</span><input value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={140} required /></label>
          <label className={styles.field}><span>Message</span><textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={5} placeholder={`Hi ${first},`} required maxLength={3000} /></label>
          <div className={styles.modalActions}>
            <Button type="button" variant="ghost" onClick={() => setContactOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" icon={Send} disabled={!subject.trim() || !message.trim() || Boolean(busy)}>{busy === "contact" ? "Sending…" : "Send message"}</Button>
          </div>
        </form>
      </Modal>
      {(() => {
        const project = linkedProjects.find((item) => item.id === resourcesProjectId);
        return (
          <Modal open={Boolean(project)} onOpenChange={(next) => { if (!next) { setResourcesProjectId(null); void projectQuery.refresh(); } }}
            title={project ? `${project.name}: ${first}’s resources` : "Resources"}
            description={`The repositories and links ${first} can use on this project. Changes here affect only them; shared links are changed from the project page.`}>
            {project && <StaffProjectLinks project={project} members={project.members?.length ? project.members : [application]} forMember={application} canEdit={canManageProjects} onNotify={notify} />}
          </Modal>
        );
      })()}
      {removingProject && <RemoveFromProjectDialog project={removingProject} member={application} teamName={removingProject.teamSources?.[application.id] ? "a team" : ""} canReadTasks={canTasks} canDeleteTasks={canManageTasks} onClose={() => setRemovingProject(null)} onRemoved={() => { void projectQuery.refresh(); }} />}
      {editor?.action === "assign" && <AssignExistingProject application={application} onClose={() => setEditor(null)} />}
      {editor?.action === "library" && <AssignFromLibrary application={application} onClose={() => setEditor(null)} />}
      {editor && editor.action !== "assign" && editor.action !== "library" && <AssignmentEditor editor={editor} application={application} onClose={() => setEditor(null)} />}
    </KitProvider>
  );
}

function BackLink({ href }) {
  return <Link className={styles.back} href={href || "/intern/dashboard/applications"}><ArrowLeft size={15} aria-hidden="true" /> Applications</Link>;
}

function LoadingLayout() {
  return (
    <div className={styles.page} aria-busy="true" role="status" aria-label="Loading application">
      <Skeleton width={140} height={18} />
      <div className={cx(kitStyles.widget, styles.hero)}>
        <div className={styles.identity}><Skeleton width={64} height={64} radius={32} /><div className={styles.identityText}><Skeleton width="40%" height={28} /><Skeleton width="60%" height={14} style={{ marginTop: 10 }} /></div></div>
        <Skeleton height={34} />
      </div>
      <div className={styles.split}><div className={styles.main}><Skeleton height={220} radius={22} /><Skeleton height={160} radius={22} /></div><div className={styles.aside}><Skeleton height={240} radius={22} /></div></div>
    </div>
  );
}

/** Everything that happened, newest first: activity log entries, status changes and emails. */
function ActivityList({ activities, flow }) {
  const rows = [
    ...activities.map((activity) => ({ key: `a-${activity.id}`, title: activity.title, detail: activity.detail, date: activity.occurredOn || activity.createdAt || activity.date || activity.timestamp, icon: MessageSquare, tone: "purple" })),
    ...flow.map((event, index) => ({ key: `f-${event.id || index}`, title: event.title, detail: event.detail, date: event.date, icon: event.kind === "email" ? Mail : CircleCheck, tone: event.failed ? "danger" : event.kind === "email" ? "blue" : "green" })),
  ].sort((a, b) => (Date.parse(b.date || 0) || 0) - (Date.parse(a.date || 0) || 0));
  if (!rows.length) return <EmptyState icon={CircleCheck} title="No activity yet">Application updates and messages will appear here.</EmptyState>;
  return (
    <ol className={styles.activity}>
      {rows.map((row) => (
        <li key={row.key}>
          <span className={cx(kitStyles.toned, styles.activityIcon)} data-tone={row.tone} aria-hidden="true"><row.icon size={14} /></span>
          <div>
            <div className={styles.noteMeta}><strong>{row.title}</strong>{row.date ? <RelativeTime value={row.date} /> : <span className={styles.muted}>Just now</span>}</div>
            {row.detail && <p>{row.detail}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}
