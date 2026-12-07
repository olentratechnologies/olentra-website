"use client";

import ProjectPlan from "../ProjectPlan";
import { StaffProjectLinks, TaskLinks } from "../ProjectLinks";
import TaskDescription from "../TaskDescription";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  CircleCheck,
  Clock3,
  ExternalLink,
  FileText,
  Github,
  GraduationCap,
  Link2,
  Linkedin,
  Video,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  Send,
  UserMinus,
  X,
} from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternship } from "@/components/intern/InternshipProvider";
import { applicationDurationLabel, internScheduleLabel } from "@/lib/intern/opportunities.mjs";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";
import { hasStaffPermission } from "./staffAccess";
import { downloadAttachment } from "@/lib/intern-attachments.mjs";
import { useInternQuery } from "../useInternQuery";
import AssignmentEditor, { AssignExistingProject } from "./AssignmentEditor";
import RemoveFromProjectDialog from "./RemoveFromProjectDialog";
import { internProgress, linkIsForIntern, tasksLabel } from "@/lib/intern/project-membership.mjs";
import QueryStatus from "./QueryStatus";
import ResumeViewer from "./ResumeViewer";
import { ApplicantNextAction, ApplicantSubmissions, ApplicantWorkflow } from "./CompanyWorkflow";
import StaffAccountControls from "./StaffAccountControls";
import EraseApplicantPanel from "./EraseApplicantPanel";
import CorrectEmailPanel from "./CorrectEmailPanel";
import InternActivityPanel from "./InternActivityPanel";
import ApplicantScorePanel from "./ApplicantScorePanel";
import { ScheduleBadge } from "./ScheduleSplit";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import AiReviewPanel from "./AiReviewPanel";
import PublicAssignmentPanel from "./PublicAssignmentPanel";
import TemplatePicker from "./TemplatePicker";
import { toEmbed } from "@/lib/intern/video-embed.mjs";
import { useBookmarks } from "./useBookmarks";
import {
  Avatar,
  BookmarkToggle,
  Button,
  EmptyState,
  Modal,
  Pagination,
  Panel,
  StatusBadge,
  Tabs,
  TrackBadge,
  formatDate,
} from "./DashboardUI";
import common from "./pages.module.css";
import styles from "./applicant.module.css";

const STATUSES = [
  "Applied",
  "Under Review",
  "Shortlisted",
  "Selected",
  "Joined",
  "Rejected",
  "Declined",
  "Withdrawn",
];
const PROFILE_TABS = [
  { id: "overview", label: "Overview" },
  { id: "application", label: "Application" },
  { id: "projects", label: "Projects & tasks" },
  { id: "activity", label: "Activity" },
];

function dateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    ...(value.includes("T") ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

function dateTimeLocal(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function safeProfileUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** The applicant's own link is a GitHub profile only when it points at github.com; other roles ask for a portfolio or work samples. */
function isGithubUrl(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, "") === "github.com";
  } catch {
    return false;
  }
}

export default function ApplicantDetailPage({ applicationId }) {
  const { data, notify, updateApplication, addActivity } = useDashboard();
  const { commands, account, ready } = useInternship();
  const isAdmin = account?.staffRole === "admin";
  const canReview = hasStaffPermission(account, "applications.review");
  // Resumes need the narrower "Download applicant resumes" grant on top of applications.read.
  const canResume = hasStaffPermission(account, "resumes.read");
  const [resumeOpen, setResumeOpen] = useState(false);
  const canTasks = hasStaffPermission(account, "tasks.read");
  const canProjects = hasStaffPermission(account, "projects.read");
  const canActivity = hasStaffPermission(account, "activity.read");
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const application = (data.applications || []).find((item) => item.id === applicationId);
  const listedInterview = (data.interviews || []).find((item) => item.applicationId === applicationId) || null;
  const [savedInterview, setSavedInterview] = useState(listedInterview);
  const interview = savedInterview || listedInterview;
  const [interviewTime, setInterviewTime] = useState(dateTimeLocal(interview?.scheduledAt));
  const [meetingUrl, setMeetingUrl] = useState(interview?.meetingUrl || "");
  const canMessage = hasStaffPermission(account, application?.status === "Joined" ? "messages.interns" : "messages.applicants");
  const [loadingRecord, setLoadingRecord] = useState(true);
  const [recordError, setRecordError] = useState("");
  useEffect(() => { let active = true; setLoadingRecord(true); setRecordError(""); commands.getApplication(applicationId).then(result => { if(active) { setRecordError(result.ok ? "" : result.error); setLoadingRecord(false); } }); return () => { active = false; }; }, [commands, applicationId]);
  const [tab, setTab] = useState("overview");
  const [status, setStatus] = useState(application?.status || "Applied");
  const [note, setNote] = useState("");
  const [contactOpen, setContactOpen] = useState(false);
  const [subject, setSubject] = useState("Your Olentra internship application");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const bookmarks = useBookmarks({ commands, notify, onChanged: () => commands.getApplication(applicationId) });

  useEffect(() => {
    setStatus(application?.status || "Applied");
  }, [application?.status, applicationId]);
  useEffect(() => {
    setSavedInterview(listedInterview);
    setInterviewTime(dateTimeLocal(listedInterview?.scheduledAt));
    setMeetingUrl(listedInterview?.meetingUrl || "");
  }, [applicationId, listedInterview?.id, listedInterview?.scheduledAt, listedInterview?.meetingUrl]);
  useEffect(() => {
    setTab("overview");
    setNote("");
    setContactOpen(false);
    setSubject("Your Olentra internship application");
    setMessage("");
  }, [applicationId]);

  const [linkedProjectPage, setLinkedProjectPage] = useState(1);
  const [editor, setEditor] = useState(null);
  // The project whose repositories and links are open in the Resources dialog.
  const [resourcesProjectId, setResourcesProjectId] = useState(null);
  const [removingProject, setRemovingProject] = useState(null);
  const canManageProjects = canProjects && hasStaffPermission(account, "projects.manage");
  const canManageTasks = canTasks && hasStaffPermission(account, "tasks.manage");
  const activeIntern = data.interns?.some(intern => intern.applicationId === applicationId && intern.status === "Active");
  const projectQuery = useInternQuery("project.list", { applicationId, page: linkedProjectPage, pageSize: 10 }, { enabled: tab === "projects" && canProjects });
  const projectListing = projectQuery.data || { items: [], total: 0 };
  useEffect(() => { setLinkedProjectPage(1); setEditor(null); }, [applicationId]);
  useEffect(() => {
    if (projectQuery.data) setLinkedProjectPage(page => Math.min(page, Math.max(1, Math.ceil(projectQuery.data.total / 10))));
  }, [projectQuery.data]);
  const linkedProjects = projectListing.items;
  const history = useMemo(
    () =>
      [...(application?.history || [])].sort(
        (first, second) => new Date(first.date) - new Date(second.date),
      ),
    [application?.history],
  );
  // Emails sent to this applicant (staff-only log). Refetched when the application
  // changes, and again shortly after, because emails go out a few seconds later.
  const emailQuery = useInternQuery("application.emails", { applicationId, version: application?.version }, { enabled: Boolean(application) });
  const refreshEmails = emailQuery.refresh;
  useEffect(() => {
    if (!application) return undefined;
    const timers = [5000, 20000].map((delay) => setTimeout(() => { void refreshEmails(); }, delay));
    return () => timers.forEach(clearTimeout);
  }, [application?.version, refreshEmails]);
  const emails = useMemo(
    () => (emailQuery.data?.items || []).map((email) => ({
      id: email.id,
      title: email.status === "failed" ? `Email failed: ${email.label}` : `Email sent: ${email.label}`,
      detail: email.status === "failed" ? `To ${email.to}. Not delivered after several attempts${email.error ? ` (${email.error})` : ""}.` : `To ${email.to}`,
      date: email.at,
      failed: email.status === "failed",
      kind: "email",
    })),
    [emailQuery.data],
  );
  // Status changes and emails on one timeline, oldest first. The "current" marker
  // stays on the latest status change, not on an email.
  const flow = useMemo(
    () => [...history.map((event) => ({ ...event, kind: "status" })), ...emails]
      .sort((first, second) => new Date(first.date) - new Date(second.date)),
    [history, emails],
  );
  const currentFlowIndex = flow.map((event) => event.kind).lastIndexOf("status");
  const activities = useMemo(
    () =>
      (data.activity || []).filter((activity) => activity.applicationId === applicationId),
    [data.activity, applicationId],
  );
  const notes = application?.notes || [];

  if (!ready || loadingRecord)
    return (
      <div className={common.page} aria-busy="true">
        <Panel>
          <LoadingIndicator label="Loading application…" />
        </Panel>
      </div>
    );

  if (recordError)
    return <div className={common.page}><Panel><p role="alert">{recordError}</p><Link className={styles.backLink} href="/intern/dashboard/applications">Back to Applications</Link></Panel></div>;

  if (!application)
    return (
      <div className={common.page}>
        <EmptyState
          title="Application not found"
          description="This applicant is no longer available in the internship directory."
        />
        <Link className={styles.backLink} href="/intern/dashboard/applications">
          <ArrowLeft size={15} />
          Back to Applications
        </Link>
      </div>
    );

  async function saveStatus(event) {
    event.preventDefault();
    if (status === application.status) {
      notify("This application status is already up to date.");
      return;
    }
    if (busy) return;
    setBusy("status");
    try {
      if ((await updateApplication(applicationId, { status })) === false) return;
      notify(`${application.name}’s application status updated.`);
    } finally {
      setBusy("");
    }
  }

  async function quickApprove() {
    if (busy || application.status === "Selected" || application.status === "Joined") return;
    setBusy("status");
    try {
      if ((await updateApplication(applicationId, { status: "Selected" })) === false) return;
      setStatus("Selected");
      notify(`${application.name} has been approved! Selection email and portal invite sent.`);
    } finally {
      setBusy("");
    }
  }

  async function quickReject() {
    if (busy || application.status === "Rejected") return;
    setBusy("status");
    try {
      if ((await updateApplication(applicationId, { status: "Rejected" })) === false) return;
      setStatus("Rejected");
      notify(`${application.name}’s application marked as not selected.`);
    } finally {
      setBusy("");
    }
  }

  async function saveInterview(event) {
    event.preventDefault();
    if (!interviewTime || !meetingUrl.trim() || busy) return;
    setBusy("interview");
    try {
      const result = await commands.scheduleInterview(applicationId, {
        scheduledAt: new Date(interviewTime).toISOString(),
        meetingUrl: meetingUrl.trim(),
      });
      if (!result.ok) {
        notify(result.error || "The interview could not be scheduled.");
        return;
      }
      setSavedInterview(result.data);
      notify(`${application.name}’s interview was scheduled.`);
    } finally {
      setBusy("");
    }
  }

  async function cancelInterview() {
    if (busy) return;
    const reason = window.prompt("Cancel this interview? Add a short reason for the applicant (optional).");
    if (reason === null) return;
    setBusy("interview");
    try {
      const result = await commands.cancelInterview(applicationId, reason.trim());
      if (!result.ok) { notify(result.error || "The interview could not be cancelled."); return; }
      setSavedInterview(result.data);
      notify("Interview cancelled. The applicant has been emailed.");
    } finally {
      setBusy("");
    }
  }

  async function saveNote(event) {
    event.preventDefault();
    const text = note.trim();
    if (!text || busy) return;
    setBusy("note");
    try {
      const saved = await updateApplication(applicationId, {
        notes: [
          ...notes,
          {
            id: `note-${Date.now()}`,
            text,
            author: account?.name || data.user?.name || "Admin",
            date: new Date().toISOString(),
          },
        ],
      });
      if (saved === false) return;
      await addActivity({
        title: "Reviewer note added",
        detail: `${data.user?.name || "Admin"} added a note for ${application.name}.`,
        applicationId,
        tone: "purple",
        icon: "application",
      });
      setNote("");
      notify("Reviewer note saved.");
    } finally {
      setBusy("");
    }
  }

  async function downloadResume() {
    if (!application.resumeAttachmentId) {
      notify("No resume is on file for this application.");
      return;
    }
    try {
      await downloadAttachment(application.resumeAttachmentId);
      notify(`${application.name}’s resume downloaded.`);
    } catch (error) {
      notify(error?.message || "This resume could not be downloaded.");
    }
  }

  async function saveContact(event) {
    event.preventDefault();
    if (!subject.trim() || !message.trim() || busy) return;
    setBusy("contact");
    try {
      const result = await commands.sendMessage(applicationId, {
        subject: subject.trim(),
        body: message.trim(),
      });
      if (!result?.ok) {
        notify(result?.error || "The message could not be sent.");
        return;
      }
      setContactOpen(false);
      setMessage("");
      notify("Message sent to this applicant’s portal.");
    } finally {
      setBusy("");
    }
  }

  // The application form's link field: a GitHub profile for some roles, a portfolio or work samples for others.
  const workLink = safeProfileUrl(application.github);
  const workLinkIsGithub = Boolean(workLink) && isGithubUrl(workLink);
  const workLinkLabel = workLinkIsGithub ? "GitHub" : "Portfolio or work link";
  const personalDetails = (
    <Panel className={styles.personalPanel}>
      <h2 className={styles.panelHeading}>Personal Details</h2>
      <ul className={styles.personalDetails}>
        <li>
          <Mail size={15} />
          <a href={`mailto:${application.email}`}>{application.email}</a>
        </li>
        <li>
          <Phone size={15} />
          {application.phone ? (
            <a href={`tel:${application.phone.replace(/[^+\d]/g, "")}`}>
              {application.phone}
            </a>
          ) : (
            <span>Not provided</span>
          )}
        </li>
        <li>
          <GraduationCap size={16} />
          <span>{application.college || "Not provided"}</span>
        </li>
        <li>
          <MapPin size={15} />
          <span>{application.location || "Not provided"}</span>
        </li>
        <li>
          {workLinkIsGithub ? <Github size={15} /> : <Link2 size={15} />}
          {workLink ? (
            <a
              href={workLink}
              target="_blank"
              rel="noreferrer"
            >
              {workLinkLabel}
              <ExternalLink size={11} />
            </a>
          ) : (
            <span>{workLinkLabel} not provided</span>
          )}
        </li>
        <li>
          <Linkedin size={15} />
          {safeProfileUrl(application.linkedin) ? (
            <a
              href={safeProfileUrl(application.linkedin)}
              target="_blank"
              rel="noreferrer"
            >
              LinkedIn
              <ExternalLink size={11} />
            </a>
          ) : (
            <span>LinkedIn not provided</span>
          )}
        </li>
        <li>
          <Video size={15} />
          {safeProfileUrl(application.videoUrl) ? (
            <a
              href={safeProfileUrl(application.videoUrl)}
              target="_blank"
              rel="noreferrer"
            >
              Intro video
              <ExternalLink size={11} />
            </a>
          ) : (
            <span>Intro video not provided</span>
          )}
        </li>
      </ul>
    </Panel>
  );

  const applicationDetails = (
    <Panel className={styles.detailsPanel}>
      <h2 className={styles.panelHeading}>Application Details</h2>
      <dl className={styles.detailsList}>
        <div><dt>Schedule</dt><dd>{internScheduleLabel(application.schedule)}</dd></div>
        <div><dt>Work mode</dt><dd>{application.workMode === "remote" ? "100% remote" : "Not provided"}</dd></div>
        <div><dt>Duration</dt><dd>{applicationDurationLabel(application)}</dd></div>
        <div>
          <dt>Track</dt>
          <dd>
            {application.program}{" "}

          </dd>
        </div>
        <div>
          <dt>Batch</dt>
          <dd>{application.batch || "—"}</dd>
        </div>
        <div>
          <dt>Applied On</dt>
          <dd>{formatDate(application.appliedOn)}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <StatusBadge status={application.status} />
          </dd>
        </div>
      </dl>
      <h3 className={styles.skillsHeading}>Skills</h3>
      <div className={styles.skills}>
        {application.skills?.length ? (
          application.skills.map((skill) => <span key={skill}>{skill}</span>)
        ) : (
          <p className={styles.mutedText}>No skills added yet.</p>
        )}
      </div>
    </Panel>
  );

  const applicationFlow = (
    <Panel className={styles.flowPanel}>
      <h2 className={styles.panelHeading}>Application Flow</h2>
      {flow.length ? (
        <ol className={styles.flowList}>
          {flow.map((event, index) => (
            <li
              key={event.id || `${event.title}-${index}`}
              className={[
                index === currentFlowIndex ? styles.currentFlow : "",
                event.kind === "email" ? styles.emailFlow : "",
                event.failed ? styles.failedFlow : "",
              ].filter(Boolean).join(" ")}
            >
              <span className={styles.flowDot}>
                {event.kind === "email" ? (
                  event.failed ? <X size={10} strokeWidth={3} /> : <Mail size={10} strokeWidth={2.5} />
                ) : index === currentFlowIndex ? (
                  <span />
                ) : (
                  <Check size={11} strokeWidth={3} />
                )}
              </span>
              <div>
                <strong>{event.title}</strong>
                <time dateTime={event.date}>{dateTime(event.date)}</time>
                {event.detail && <p>{event.detail}</p>}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <div className={styles.noHistory}>
          <Clock3 size={20} />
          <p>Application submitted on {formatDate(application.appliedOn)}.</p>
        </div>
      )}
    </Panel>
  );

  return (
    <div className={`${common.page} ${styles.profilePage}`}>
      <div className={styles.profileTopRow}>
        <Link className={styles.backLink} href="/intern/dashboard/applications">
          <ArrowLeft size={15} />
          Back to Applications
        </Link>
        <div className={styles.profileActions}>
          {canResume && <Button variant="secondary" onClick={() => setResumeOpen(true)}>
            <FileText size={15} />
            View Resume
          </Button>}
          {canMessage && <Button onClick={() => setContactOpen(true)}>
            <Mail size={15} />
            Contact
          </Button>}
        </div>
      </div>
      {canResume && <ResumeViewer application={application} open={resumeOpen} onOpenChange={setResumeOpen} />}
      <header className={styles.profileHeader}>
        <Avatar person={application} size={90} />
        <div className={styles.profileIdentity}>
          <h1>
            {application.name}
            <BookmarkToggle
              size={20}
              bookmarked={bookmarks.isBookmarked(application)}
              name={application.name}
              by={application.bookmarkedByName}
              on={application.bookmarkedOn}
              canEdit={canReview}
              busy={bookmarks.isBusy(application)}
              onToggle={(next) => void bookmarks.setBookmarked([application], next)}
            />
          </h1>
          <p>
            {application.program}
            <span>·</span>
            {application.college || "Internship applicant"}
          </p>
          <div className={styles.profileMeta}>
            <TrackBadge programId={application.programId} />
            <ScheduleBadge schedule={application.schedule} />
            <StatusBadge status={application.status} />
            {application.test && <span className={styles.testBadge} title="Submitted by an admin as a test">Test application</span>}
            {application.bookmarked && bookmarks.isBookmarked(application) && (
              <span className={styles.bookmarkMeta}>
                Bookmarked{application.bookmarkedByName ? ` by ${application.bookmarkedByName}` : ""}
                {application.bookmarkedOn ? ` · ${formatDate(application.bookmarkedOn)}` : ""}
              </span>
            )}
          </div>
        </div>
      </header>
      <div className={styles.profileTabs}>
        <Tabs
          items={PROFILE_TABS.filter(item => item.id !== "projects" || canProjects || canTasks)}
          value={tab}
          onChange={setTab}
          label="Applicant information"
        />
      </div>

      {tab === "overview" && (
        <>
          {application.otherApplications?.length > 0 && <div className={styles.duplicateNote} role="note">
            <strong>Also applied for {application.otherApplications.length === 1 ? "another role" : `${application.otherApplications.length} other roles`}:</strong>{" "}
            {application.otherApplications.map((other, index) => <span key={other.id}>{index ? ", " : ""}<Link href={`/intern/dashboard/applications/${other.id}`}>{other.program || other.programId}</Link> ({other.status})</span>)}
            . Each application is reviewed on its own; if selected, they share one portal account.
          </div>}
          {application.possibleDuplicates?.length > 0 && <div className={styles.duplicateNote} role="note">
            <strong>Possible duplicate.</strong> Another application uses the same LinkedIn profile:{" "}
            {application.possibleDuplicates.map((otherId, index) => <span key={otherId}>{index ? ", " : ""}<Link href={`/intern/dashboard/applications/${otherId}`}>{otherId}</Link></span>)}
          </div>}
          <div className={styles.overviewGrid}>
            {personalDetails}
            {applicationDetails}
            {applicationFlow}
          </div>
          <IntroVideoPanel url={application.videoUrl} name={application.name} />
          <AiReviewPanel application={application} commands={commands} notify={notify} canReview={canReview} />
          <PublicAssignmentPanel applicationId={application.id} />
          <ApplicantScorePanel applicationId={application.id} assignedTo={application.assignedTo} canReview={canReview} commands={commands} notify={notify} onAssigned={() => void commands.getApplication(application.id)} />
          {isAdmin && <ApplicantNextAction
            applicationId={applicationId}
            onOpenWorkflow={() => setTab("application")}
          />}
        </>
      )}

      {tab === "overview" && isAdmin && <StaffAccountControls application={application} commands={commands} notify={notify}/>}
      {tab === "overview" && isAdmin && application.accountId && <Panel><h2 className={styles.panelHeading}>Staff-assisted password recovery</h2><p>Verify the applicant’s identity before setting a new password. Existing sessions will be signed out.</p><form className={styles.recoveryForm} onSubmit={async (event) => { event.preventDefault(); setRecoveryBusy(true); const result = await commands.resetPassword(application.accountId, recoveryPassword); setRecoveryBusy(false); if (!result.ok) { notify(result.error); return; } setRecoveryPassword(""); notify("Password reset. Share the new password securely with the applicant."); }}><label className={common.field}>New password<input type="password" minLength={12} maxLength={256} required value={recoveryPassword} onChange={event => setRecoveryPassword(event.target.value)} autoComplete="new-password" /></label><Button type="submit" disabled={recoveryBusy}>{recoveryBusy ? "Saving…" : "Reset password"}</Button></form></Panel>}
      {tab === "overview" && isAdmin && <CorrectEmailPanel key={application.email} application={application} commands={commands} notify={notify}/>}
      {tab === "overview" && isAdmin && <EraseApplicantPanel application={application} commands={commands} notify={notify}/>}

      {tab === "application" && (
        <div className={styles.applicationGrid}>
          <div className={styles.detailColumn}>
            {(isAdmin || canMessage) && <ApplicantWorkflow applicationId={applicationId} />}
            <Panel>
              <h2 className={styles.panelHeading}>
                About {application.name.split(" ")[0]}
              </h2>
              <p className={styles.bio}>
                {application.bio ||
                  application.resumeSummary ||
                  "No profile summary has been provided."}
              </p>
              <div className={styles.applicationSummary}>
                <FileText size={19} />
                <div>
                  <strong>{application.id}</strong>
                  <span>Submitted {formatDate(application.appliedOn)}</span>
                </div>
                {canResume && <div className={styles.resumeActions}>
                  <Button variant="ghost" onClick={() => setResumeOpen(true)}>
                    <FileText size={15} />
                    View resume
                  </Button>
                  <Button variant="ghost" onClick={downloadResume} aria-label={`Download ${application.name}’s resume`}>
                    <ArrowDownToLine size={15} />
                    Download
                  </Button>
                </div>}
              </div>
            </Panel>
            {applicationDetails}
            <Panel>
              <h2 className={styles.panelHeading}>
                Reviewer Notes{" "}
                <span className={styles.noteCount}>{notes.length}</span>
              </h2>
              <div className={styles.noteList}>
                {notes.length ? (
                  [...notes].reverse().map((entry, index) => {
                    const text =
                      typeof entry === "string"
                        ? entry
                        : entry.text || entry.content;
                    return (
                      <article key={entry.id || index} className={styles.note}>
                        <div className={styles.noteHeading}>
                          <span>{entry.author || "Program team"}</span>
                          {entry.date && <time>{dateTime(entry.date)}</time>}
                        </div>
                        <p>{text}</p>
                      </article>
                    );
                  })
                ) : (
                  <p className={styles.mutedText}>
                    Add the first note to share your review with the program
                    team.
                  </p>
                )}
              </div>
              {canReview && <form className={styles.noteForm} onSubmit={saveNote}>
                <label htmlFor="applicant-review-note">
                  Add a reviewer note
                </label>
                <textarea
                  id="applicant-review-note"
                  rows={3}
                  placeholder="Add an observation, interview update, or next step..."
                  value={note}
                  maxLength={2000}
                  onChange={(event) => setNote(event.target.value)}
                  required
                />
                <div>
                  <span>{note.length}/2000</span>
                  <Button
                    type="submit"
                    disabled={!note.trim() || Boolean(busy)}
                  >
                    <MessageSquare size={14} />
                    Save note
                  </Button>
                </div>
              </form>}
            </Panel>
          </div>
          <div className={styles.detailColumn}>
            {canReview && (isAdmin || ["Applied", "Under Review", "Shortlisted"].includes(application.status)) && <Panel>
              <h2 className={styles.panelHeading}>Review & Screen Application</h2>
              <div style={{ margin: "0 0 16px", padding: "12px", background: "rgba(255,255,255,0.03)", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.08)" }}>
                <span style={{ fontSize: "11px", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "#94a3b8", display: "block", marginBottom: "6px" }}>Admissions Funnel Stage</span>
                <div style={{ display: "flex", gap: "6px", alignItems: "center", fontSize: "12px", flexWrap: "wrap" }}>
                  <span style={{ color: application.status === "Applied" ? "#38bdf8" : "#94a3b8", fontWeight: application.status === "Applied" ? 700 : 500 }}>1. Applied</span>
                  <span style={{ color: "#64748b" }}>&rarr;</span>
                  <span style={{ color: ["Under Review", "Shortlisted"].includes(application.status) ? "#38bdf8" : "#94a3b8", fontWeight: ["Under Review", "Shortlisted"].includes(application.status) ? 700 : 500 }}>2. Review</span>
                  <span style={{ color: "#64748b" }}>&rarr;</span>
                  <span style={{ color: application.status === "Selected" ? "#22c55e" : "#94a3b8", fontWeight: application.status === "Selected" ? 700 : 500 }}>3. Accepted & Invited</span>
                  <span style={{ color: "#64748b" }}>&rarr;</span>
                  <span style={{ color: application.status === "Joined" ? "#a855f7" : "#94a3b8", fontWeight: application.status === "Joined" ? 700 : 500 }}>4. Active Intern</span>
                </div>
              </div>
              <p className={styles.reviewDescription}>
                Review candidate background and choose an admissions decision. Approving marks this {scheduleLabel(application.schedule) ? `${scheduleLabel(application.schedule).toLowerCase()} ` : ""}applicant Selected and emails them a “You’re selected” message with a link to sign in to their portal. Send the offer afterwards.
              </p>
              {["Applied", "Under Review", "Shortlisted"].includes(application.status) && (
                <div style={{ display: "flex", gap: "8px", margin: "16px 0", flexWrap: "wrap" }}>
                  <Button
                    type="button"
                    onClick={quickApprove}
                    disabled={Boolean(busy)}
                    style={{ background: "#16a34a", color: "#ffffff", borderColor: "#15803d" }}
                  >
                    <Check size={15} />
                    Approve & Invite Candidate
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={quickReject}
                    disabled={Boolean(busy)}
                    style={{ color: "#ef4444" }}
                  >
                    <X size={15} />
                    Decline
                  </Button>
                </div>
              )}
              <form className={styles.statusForm} onSubmit={saveStatus}>
                <label htmlFor="applicant-status">
                  Application status
                  <select
                    id="applicant-status"
                    value={status}
                    onChange={(event) => setStatus(event.target.value)}
                  >
                    {STATUSES.map((value) => (
                      <option
                        key={value}
                        disabled={
                          (!isAdmin && !["Applied", "Under Review", "Shortlisted"].includes(value) && value !== application.status) || (value === "Joined" &&
                            application.status !== "Joined") ||
                          (application.status === "Joined" &&
                            value !== "Joined")
                        }
                      >
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                {application.status === "Joined" && (
                  <p className={styles.mutedText}>
                    This applicant has joined the program. Manage their active,
                    completed, or dropped status in{" "}
                    <Link href="/intern/dashboard/interns">Interns</Link>.
                  </p>
                )}
                {application.status !== "Joined" && (
                  <p className={styles.mutedText}>
                    Approve the applicant’s submitted onboarding to activate
                    their internship.
                  </p>
                )}
                <Button
                  type="submit"
                  disabled={status === application.status || Boolean(busy)}
                >
                  <Check size={15} />
                  Save status
                </Button>
              </form>
            </Panel>}
            {canReview && application.status === "Shortlisted" && <Panel>
              <h2 className={styles.panelHeading}>Interview scheduling</h2>
              <p className={styles.reviewDescription}>Schedule or update one interview for this shortlisted applicant.</p>
              {interview && interview.status !== "Cancelled" && <p className={styles.interviewCurrent}>Currently scheduled for {dateTime(interview.scheduledAt)} · <a href={interview.meetingUrl} target="_blank" rel="noreferrer">Open meeting link</a> · <button type="button" className={styles.linkButton} onClick={() => void cancelInterview()} disabled={Boolean(busy)}>Cancel interview</button></p>}
              {interview?.status === "Cancelled" && <p className={styles.interviewCurrent}>The interview on {dateTime(interview.scheduledAt)} was cancelled{interview.cancelReason ? `: ${interview.cancelReason}` : "."} Schedule a new time below.</p>}
              <form className={styles.interviewForm} onSubmit={saveInterview}>
                <label>
                  Date and time
                  <input type="datetime-local" value={interviewTime} onChange={(event) => setInterviewTime(event.target.value)} required />
                </label>
                <label>
                  Meeting link
                  <input type="url" value={meetingUrl} onChange={(event) => setMeetingUrl(event.target.value)} placeholder="https://…" maxLength={2000} required />
                </label>
                <Button type="submit" disabled={Boolean(busy) || !interviewTime || !meetingUrl.trim()}>
                  <CalendarDays size={15} />
                  {busy === "interview" ? "Saving…" : interview && interview.status !== "Cancelled" ? "Update interview" : "Schedule interview"}
                </Button>
              </form>
            </Panel>}
            {personalDetails}
            {applicationFlow}
          </div>
        </div>
      )}

      {tab === "projects" && canTasks && <AssignedTasks key={applicationId} applicationId={applicationId} applicant={application} canManage={canManageTasks && activeIntern} canReadSubmissions={hasStaffPermission(account, "submissions.read")} onEdit={setEditor} />}

      {tab === "projects" && canProjects && (
        <Panel>
          <div className={styles.sectionTitleRow}>
            <h2 className={styles.panelHeading}>Projects & Contributions</h2>
            <span>{projectListing.total} assigned</span>
            {canManageProjects && activeIntern && <>
              <Button onClick={() => setEditor({ action: "assign" })}>Assign existing project</Button>
              <Button variant="secondary" onClick={() => setEditor({ kind: "project", action: "create" })}>Create project</Button>
            </>}
          </div>
          {linkedProjects.length ? (
            <div className={styles.linkedProjects}>
              {linkedProjects.map((project) => {
                const theirLinks = (project.links || []).filter(link => linkIsForIntern(link, application.id));
                const teammates = Math.max(0, (project.team?.length || 1) - 1);
                return <article className={styles.linkedProject} key={project.id}>
                  <span className={styles.linkedProjectIcon}>
                    <BriefcaseBusiness size={23} />
                  </span>
                  <div className={styles.linkedProjectHeading}>
                    <h3>{project.name}</h3>
                    <StatusBadge status={project.status} />
                  </div>
                  <p>{project.description}</p>
                  {canTasks && <InternProjectProgress projectId={project.id} applicationId={application.id} name={application.name} />}
                  {/* The shared project, for context only: it's changed from the project page. */}
                  <dl className={styles.sharedProjectFacts} aria-label="Shared project details">
                    <div><dt>Project due</dt><dd>{project.dueOn ? formatDate(project.dueOn) : "Not set"}</dd></div>
                    <div><dt>Overall progress</dt><dd>{project.progress ?? 0}%</dd></div>
                    <div><dt>Teammates</dt><dd>{teammates ? `${teammates} other ${teammates === 1 ? "intern" : "interns"}` : "Only this intern"}</dd></div>
                  </dl>
                  <ProjectPlan project={project} canEdit={false} />
                  <div className={styles.projectFooter}>
                    <Button variant="secondary" onClick={() => setResourcesProjectId(project.id)}>Resources ({theirLinks.length})</Button>
                    {canManageTasks && activeIntern && <Button onClick={() => setEditor({ kind: "task", action: "create", project })}>Assign task</Button>}
                    {canManageProjects && <Button variant="ghost" className={styles.removeFromProject} onClick={() => setRemovingProject(project)}><UserMinus size={14} aria-hidden="true" /> Remove from project</Button>}
                    <Link href={`/intern/dashboard/projects/${encodeURIComponent(project.id)}`}>
                      Open project
                      <ArrowUpRight size={14} />
                    </Link>
                  </div>
                </article>;
              })}
            </div>
          ) : (
            <EmptyState
              title="No projects assigned yet"
              description="Projects will appear here when this applicant joins a project team."
            />
          )}
          <QueryStatus query={projectQuery} label="assigned projects" />
          <Pagination page={linkedProjectPage} pageSize={10} total={projectListing.total} onChange={setLinkedProjectPage}/>
        </Panel>
      )}

      {(() => {
        const project = linkedProjects.find((item) => item.id === resourcesProjectId);
        return (
          <Modal
            open={Boolean(project)}
            className={styles.resourcesModal}
            onOpenChange={(open) => { if (!open) { setResourcesProjectId(null); void projectQuery.refresh(); } }}
            title={project ? `${project.name}: ${application.name.split(/\s+/)[0]}’s resources` : "Resources"}
            description={`The repositories and links ${application.name.split(/\s+/)[0]} can use on this project. Changes here affect only them; shared links are changed from the project page.`}
          >
            {project && <StaffProjectLinks project={project} members={project.members?.length ? project.members : [application]} forMember={application} canEdit={canManageProjects} onNotify={notify} />}
          </Modal>
        );
      })()}
      {removingProject && <RemoveFromProjectDialog
        project={removingProject}
        member={application}
        teamName={removingProject.teamSources?.[application.id] ? "a team" : ""}
        canReadTasks={canTasks}
        canDeleteTasks={canManageTasks}
        onClose={() => setRemovingProject(null)}
        onRemoved={() => { void projectQuery.refresh(); }}
      />}
      {editor?.action === "assign" && <AssignExistingProject application={application} onClose={() => setEditor(null)} />}
      {editor && editor.action !== "assign" && <AssignmentEditor editor={editor} application={application} onClose={() => setEditor(null)} />}

      {tab === "activity" && canActivity && application.accountId && <InternActivityPanel applicationId={applicationId} name={application.name} />}
      {tab === "activity" && (
        <Panel>
          <h2 className={styles.panelHeading}>Applicant Activity</h2>
          {activities.length || flow.length ? (
            <ol className={styles.activityTimeline}>
              {[
                ...activities.map((activity) => ({
                  ...activity,
                  _title: activity.title,
                  _detail: activity.detail,
                  _date:
                    activity.occurredOn ||
                    activity.createdAt ||
                    activity.date ||
                    activity.timestamp,
                  _time: activity.time,
                  _source: "activity",
                })),
                ...flow.map((event) => ({
                  ...event,
                  _title: event.title,
                  _detail: event.detail,
                  _date: event.date,
                  _source: event.kind === "email" ? "email" : "history",
                })),
              ]
                .sort(
                  (first, second) =>
                    new Date(second._date || 0) - new Date(first._date || 0),
                )
                .map((event, index) => (
                  <li key={`${event._source}-${event.id || index}`}>
                    <span className={styles.activityDot}>
                      {event._source === "history" ? (
                        <CircleCheck size={15} />
                      ) : event._source === "email" ? (
                        <Mail size={15} />
                      ) : (
                        <MessageSquare size={15} />
                      )}
                    </span>
                    <div>
                      <h3>{event._title}</h3>
                      {event._detail && <p>{event._detail}</p>}
                      <time>
                        {event._date
                          ? dateTime(event._date)
                          : event._time || "Just now"}
                      </time>
                    </div>
                  </li>
                ))}
            </ol>
          ) : (
            <EmptyState
              title="No activity yet"
              description="Application updates and composed messages will appear here."
            />
          )}
        </Panel>
      )}

      <Modal
        open={contactOpen}
        onOpenChange={setContactOpen}
        title={`Contact ${application.name.split(" ")[0]}`}
        description="Send a message to this applicant’s internship portal."
      >
        <form className={styles.modalForm} onSubmit={saveContact}>
          <label>
            To
            <input value={application.email} readOnly type="email" />
          </label>
          <TemplatePicker application={application} interview={interview} onPick={(nextSubject, nextBody) => { setSubject(nextSubject); setMessage(nextBody); }} />
          <label>
            Subject
            <input
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              maxLength={140}
              required
            />
          </label>
          <label>
            Message
            <textarea
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              rows={5}
              placeholder={`Hi ${application.name.split(" ")[0]},`}
              required
              maxLength={3000}
            />
          </label>
          <div className={styles.modalActions}>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setContactOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!subject.trim() || !message.trim() || Boolean(busy)}
            >
              <Send size={15} />
              {busy === "contact" ? "Sending…" : "Send message"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/** Inline player for the applicant's intro video; unknown hosts fall back to a link. */
function IntroVideoPanel({ url, name }) {
  const link = safeProfileUrl(url);
  const embed = toEmbed(url);
  return (
    <Panel className={styles.videoPanel}>
      <div className={styles.videoHeading}>
        <h2 className={styles.panelHeading}>
          <Video size={17} /> Intro video
          {embed && <span className={styles.videoProvider}>{embed.provider}</span>}
        </h2>
        {link && (
          <a href={link} target="_blank" rel="noreferrer" className={styles.videoOpen}>
            Open in new tab <ExternalLink size={12} />
          </a>
        )}
      </div>
      {embed ? (
        <div className={styles.videoFrame}>
          <iframe
            src={embed.embedUrl}
            title={`Intro video from ${name || "the applicant"}`}
            loading="lazy"
            allow="fullscreen; picture-in-picture; encrypted-media"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
          />
        </div>
      ) : link ? (
        <p className={styles.videoNote}>This link can’t be previewed here. Open it in a new tab to watch.</p>
      ) : (
        <p className={styles.videoNote}>No intro video shared.</p>
      )}
    </Panel>
  );
}

function TaskReminderButton({ taskId }) {
  const { commands, notify } = useInternship();
  const [busy, setBusy] = useState(false);
  async function remind() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await commands.remindTask(taskId);
      notify(result.ok ? "Reminder queued" : result.error || "Could not queue the reminder. Try again.");
    } catch {
      notify("Could not queue the reminder. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return <Button variant="secondary" disabled={busy} onClick={remind}>{busy ? "Queuing…" : "Send reminder"}</Button>;
}

// Tasks whose work has been handed in at least once.
const SUBMITTED_STATUSES = ["Under review", "Changes requested", "Approved"];

/** This intern's own progress on a shared project: their approved tasks out of all of theirs. */
function InternProjectProgress({ projectId, applicationId, name }) {
  const query = useInternQuery("task.list", { projectId, applicationId, page: 1, pageSize: 1 });
  const first = String(name || "Their").split(/\s+/)[0];
  const progress = internProgress(query.data?.counts?.statuses, query.data?.total);
  return <div className={styles.internProgress}>
    <div className={styles.projectProgressLabel}>
      <span>{first}’s progress</span>
      <strong>{!query.data ? "…" : progress.total ? `${progress.approved} of ${tasksLabel(progress.total)} approved` : "No tasks yet"}</strong>
    </div>
    <div className={styles.projectProgress} role="progressbar" aria-label={`${first}’s progress on this project`} aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100} aria-valuetext={progress.total ? `${progress.approved} of ${progress.total} tasks approved` : "No tasks yet"}>
      <span style={{ width: `${progress.percent}%` }} />
    </div>
  </div>;
}

function AssignedTasks({ applicationId, applicant, canManage, canReadSubmissions, onEdit }) {
  const [view, setView] = useState("tasks");
  const [focusTaskId, setFocusTaskId] = useState(null);
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const query = useInternQuery("task.list", { applicationId, page, pageSize, sortField: "dueOn", sortDirection: "asc" });
  const listing = query.data;
  useEffect(() => {
    if (listing) setPage(current => Math.min(current, Math.max(1, Math.ceil(listing.total / pageSize))));
  }, [listing]);
  return (
    <Panel>
      <div className={styles.sectionTitleRow}>
        <h2 className={styles.panelHeading}>Tasks & submissions</h2>
        {listing && <span>{listing.total} assigned</span>}
      </div>
      {canReadSubmissions && (
        <Tabs
          items={[
            { id: "tasks", label: "Assigned tasks", count: listing?.total },
            { id: "submissions", label: "Submissions", count: listing ? listing.items.filter(task => SUBMITTED_STATUSES.includes(task.status)).length : undefined },
          ]}
          value={view}
          onChange={value => { setView(value); setFocusTaskId(null); }}
          label="Intern tasks"
        />
      )}
      {view === "submissions" && canReadSubmissions ? (
        <ApplicantSubmissions applicationId={applicationId} applicant={applicant} focusTaskId={focusTaskId} />
      ) : (<>
      <QueryStatus query={query} label="assigned tasks" />
      {listing?.total === 0 && <EmptyState title="No tasks assigned yet" description="Tasks assigned to this intern will appear here." />}
      {listing?.items.length > 0 && (
        <div className={styles.linkedProjects}>
          {listing.items.map(task => (
            <article className={styles.linkedProject} key={task.id}>
              <div className={styles.linkedProjectHeading}>
                <h3>{task.title}</h3>
                <StatusBadge status={task.status} />
              </div>
              {task.description && <TaskDescription text={task.description} />}
              <TaskLinks links={task.links} />
              <div className={styles.projectFooter}>
                {canManage && <>
                  {["Todo", "In progress", "Changes requested"].includes(task.status) && <TaskReminderButton taskId={task.id} />}
                  <Button variant="secondary" onClick={() => onEdit({ kind: "task", action: "edit", record: task })}>Edit task</Button>
                  <Button variant="ghost" onClick={() => onEdit({ kind: "task", action: "delete", record: task })}>Delete task</Button>
                </>}
                {canReadSubmissions && SUBMITTED_STATUSES.includes(task.status) && (
                  <Button variant="secondary" onClick={() => { setFocusTaskId(task.id); setView("submissions"); }}>View submission</Button>
                )}
                {task.project?.name && <span>{task.project.name}</span>}
                {task.dueOn && <span>Due {formatDate(task.dueOn)}</span>}
                {task.required && <span>Required</span>}
              </div>
            </article>
          ))}
        </div>
      )}
      {listing && <Pagination page={page} pageSize={pageSize} total={listing.total} onChange={setPage} />}
      </>)}
    </Panel>
  );
}
