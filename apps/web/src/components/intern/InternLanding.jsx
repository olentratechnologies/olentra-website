"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useLenis } from "lenis/react";
import {
  AlertCircle,
  ArrowRight,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  CheckCircle2,
  FileText,
  Globe2,
  Clock3,
  Upload,
  Lock,
  X,
} from "lucide-react";
import ApplicationLaunch from "./ApplicationLaunch";
import ReferenceArt from "./ReferenceArt";
import RoleCard from "./RoleCard";
import RoleSummaryCard from "./RoleSummaryCard";
import summaryStyles from "./role-summary.module.css";
import useRoleCatalog from "./useRoleCatalog";
import { roleAccentStyle, rolesForPrograms } from "@/lib/intern/roles.mjs";
import { careersPage, emphasize } from "@/lib/intern/careers-content.mjs";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import LaunchAnimation from "./LaunchAnimation";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";
import { useInternship } from "./InternshipProvider";
import { authorizeResumeUpload, saveAttachment } from "@/lib/intern-attachments.mjs";
import ResumeSecurityCheck, { resumeSecuritySiteKey } from "./ResumeSecurityCheck";
import { isProgramAvailable, isProgramOpenToInvite, matchesCompensationMode, resolveProgramSelection } from "@/lib/intern/program-availability.mjs";
import InviteLinkStatus, { formatInviteDate, useApplicationInvite } from "./InviteLinkStatus";
import styles from "./intern.module.css";
import ExtendedWindowBanner from "./ExtendedWindowBanner";
import InternInsights from "./InternInsights";
import SuccessStories from "./SuccessStories";
import { draftingPolicies, INTERNSHIP_POLICIES, showPolicyLinks } from "@/lib/intern/policy-routes.mjs";
import InternFaq from "./InternFaq";
import { durationSummary } from "@/lib/intern/faq-answers.mjs";
import InternPrerequisites from "./InternPrerequisites";
import ApplicationCountdown from "./ApplicationCountdown";
import useWindowClock from "./useWindowClock";
import { nextRoleWindowChange, roleWindow, soonestOpenDeadline } from "@/lib/intern/role-window.mjs";
import { REVIEW_DAYS, deadlineTime, formatDay, resultsBy } from "@/lib/intern/application-deadline.mjs";
import { Feature, useSiteFeatures } from "@olentra/site-features/react";
import { DRAFT_FIELDS, clearApplyDraft, readApplyDraft, writeApplyDraft } from "@/lib/intern/apply-draft.mjs";
import { INTERNSHIP_OPPORTUNITIES } from "@/lib/intern/opportunities.mjs";
import { suggestEmailFix } from "@/lib/intern/email-typos.mjs";

const MAX_RESUME_BYTES = 5 * 1024 * 1024;

/** Up to this many open roles are offered as cards in the application form; a longer list uses a menu. */
const ROLE_PICKER_CARDS = 6;
const DEFAULT_FORM_MODES = { linkedin: "required", github: "optional", videoUrl: "optional" };
const COMPANY_NAME = "Olentra Technologies";

function BackgroundWaves() {
  return (
    <svg
      className={styles.backgroundWaves}
      viewBox="0 0 1199 1312"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="intern-wave" x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#fff" stopOpacity=".48" />
          <stop offset="1" stopColor="#fff" stopOpacity=".02" />
        </linearGradient>
        <linearGradient id="intern-blue-wave" x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#84bcff" stopOpacity=".1" />
          <stop offset="1" stopColor="#38baff" stopOpacity=".48" />
        </linearGradient>
      </defs>
      <path
        d="M0 157C80 72 176 85 238 126S348 200 341 278 388 363 509 390C260 385 120 432 0 302Z"
        fill="url(#intern-wave)"
        stroke="#fff"
        strokeOpacity=".28"
      />
      <path d="M994 0C954 63 915 77 853 97L904 0Z" fill="url(#intern-wave)" />
      <path
        d="M1199 314C1138 395 1080 329 1033 365S1031 440 1199 432Z"
        fill="url(#intern-blue-wave)"
      />
      <path
        d="M0 413C170 352 330 429 550 401S1005 461 1199 364L1199 415C987 491 811 439 581 447S230 394 0 449Z"
        fill="url(#intern-wave)"
      />
      <path
        d="M0 415C231 356 411 417 650 396S1051 452 1199 365"
        fill="none"
        stroke="#fff"
        strokeOpacity=".63"
      />
      <path
        d="M1199 898C1117 850 1083 798 1071 755 1063 866 1087 915 1199 961Z"
        fill="url(#intern-wave)"
      />
      <path
        d="M1199 926C1116 924 1096 992 1047 1030S1040 1126 1199 1100"
        fill="none"
        stroke="#fff"
        strokeOpacity=".7"
        strokeWidth="2"
      />
      <path
        d="M1199 1088C1102 1139 1028 1122 1008 1199L1199 1154Z"
        fill="url(#intern-blue-wave)"
      />
      <path
        d="M1199 1099C1103 1122 1040 1162 1012 1214"
        fill="none"
        stroke="#fff"
        strokeOpacity=".62"
      />
    </svg>
  );
}

const INVITE_ERRORS = { INVITE_USED: "used", INVITE_EXPIRED: "expired", INVITE_INVALID: "invalid" };

export default function InternLanding({ inviteToken = "", initialCatalog = null, preview = false, policyLinks }) {
  const { commands, ready, sessionReady, connected, data } = useInternship();
  const { features, ready: featuresReady } = useSiteFeatures();
  // A personal invite link shows only the program and the form: no countdown, closed or extended-window notices.
  const { invite, retry: retryInvite, markUnusable } = useApplicationInvite(inviteToken);
  const inviteMode = Boolean(inviteToken);
  const inviteValid = invite?.status === "valid";
  const opportunities = data.opportunities || INTERNSHIP_OPPORTUNITIES;
  // Published roles, with their text from the role catalog and live fee, stipend and switch from the snapshot.
  // The server renders the cards from the catalog; the live snapshot then takes over fee, stipend and the switch.
  const catalog = useRoleCatalog(initialCatalog);
  // The page's own text (hero, why, prerequisites, FAQ, contact), edited under Roles → Careers page.
  const page = careersPage(catalog);
  const heroImageRef = page.hero.imageId ? catalog?.media?.[page.hero.imageId] : null;
  const heroImage = heroImageRef ? mediaImage(heroImageRef) : null;
  const internshipDuration = (data.settings.duration || catalog?.settings?.duration || data.opportunities?.duration || "").replace(/\bcalendar\s+/gi, "").trim();
  const cardPrograms = useMemo(() => data.programs.length ? data.programs : (catalog?.roles || []).map(({ id, name, fee, stipend, payType, enabled, order, duration, schedules }) => ({ id, name, fee, stipend, payType, enabled, order, duration, schedules, status: "published" })), [data.programs, catalog]);
  const roles = useMemo(() => rolesForPrograms(cardPrograms, catalog?.roles), [cardPrograms, catalog]);
  const visibleRoles = roles.filter((role) => matchesCompensationMode(role.program, data.programs.length ? data.settings.compensationMode : catalog?.settings?.compensationMode));
  // Several roles show as compact cards that open each role's own page; one role keeps its full card.
  const compactRoles = visibleRoles.length > 1 && Boolean(features["careers.roles"]);
  const publishedDuration = durationSummary(visibleRoles.map(role => role.program), internshipDuration);
  const roleDuration = (role) => (role.program.duration || internshipDuration).replace(/\bcalendar\s+/gi, "");
  // Each track has its own window (opening time and deadline, or the program's). The clock re-renders
  // the page when one opens or closes by itself.
  const windowNow = useWindowClock(inviteMode ? null : nextRoleWindowChange(data.programs, data.settings));
  const trackWindows = useMemo(() => Object.fromEntries(data.programs.map((program) => [program.id, roleWindow(program, data.settings, windowNow)])), [data.programs, data.settings, windowNow]);
  const availablePrograms = useMemo(() => data.programs.filter((program) => inviteMode ? isProgramOpenToInvite(program, data.settings) : isProgramAvailable(program, data.settings) && trackWindows[program.id]?.phase === "open"), [data.programs, data.settings, inviteMode, trackWindows]);
  const availableTrackIds = useMemo(() => availablePrograms.map((program) => program.id), [availablePrograms]);
  const soleAvailableProgram = availablePrograms.length === 1 ? availablePrograms[0] : null;
  const availableTrackIdsRef = useRef(availableTrackIds);
  availableTrackIdsRef.current = availableTrackIds;
  const windowList = Object.values(trackWindows);
  // Every track that was taking applications has reached its deadline (and none is open).
  const deadlineClosed = !inviteMode && !availablePrograms.length && windowList.some((w) => w.phase === "closed");
  const lastDeadline = deadlineClosed ? Math.max(...windowList.filter((w) => w.phase === "closed").map((w) => deadlineTime(w.closesAt) ?? 0)) : null;
  // The next track to open, when none is open yet: "Applications for X open on …".
  const upcomingTrack = !inviteMode && !availablePrograms.length ? data.programs.map((program) => ({ program, window: trackWindows[program.id] })).filter(({ window }) => window?.phase === "upcoming").sort((a, b) => deadlineTime(a.window.opensAt) - deadlineTime(b.window.opensAt))[0] || null : null;
  const openDeadline = soonestOpenDeadline(availablePrograms, data.settings, windowNow);
  // An invite ignores the Applications switch and the deadline; the server checks the same.
  const canApply = inviteMode
    ? Boolean(inviteValid && featuresReady && features.internships && connected && data.opportunities && availablePrograms.length)
    : Boolean(featuresReady && features.internships && features.applications && connected && data.opportunities && availablePrograms.length);
  // Applications were closed on purpose (deadline passed, applications switched off or no track open),
  // as opposed to the service being unavailable or the form still loading.
  const reviewing = !inviteMode && Boolean(connected && data.opportunities && (deadlineClosed || !features.applications || !availablePrograms.length) && !upcomingTrack);
  // An admin extended the window and it's still open: show the "extended window" banner.
  const extendedTrack = canApply && !inviteMode ? availablePrograms.map((program) => trackWindows[program.id]).find((w) => w?.extension && w.extension.deadline === w.closesAt) || null : null;
  const extendedWindow = Boolean(extendedTrack);
  // Until the live snapshot arrives the page can't say whether a role is open, so cards say nothing yet.
  const applyKnown = Boolean(connected && data.opportunities);
  const canApplyRef = useRef(canApply);
  canApplyRef.current = canApply;
  const [trackChoice, setTrackChoice] = useState("");
  const [scheduleChoice, setScheduleChoice] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  const selectedTrack = resolveProgramSelection(trackChoice, availableTrackIds);
  // The chosen role decides which profile links are required, optional or hidden.
  const selectedRole = roles.find((role) => role.id === selectedTrack);
  const availableRoles = roles.filter((role) => availableTrackIds.includes(role.id));
  const formModes = selectedRole?.content.form || DEFAULT_FORM_MODES;
  // A role can offer only one schedule; the choices follow the chosen role.
  const roleSchedules = selectedRole?.program.schedules?.length ? selectedRole.program.schedules : null;
  const scheduleOptions = (opportunities.schedules || []).filter((schedule) => !roleSchedules || roleSchedules.includes(schedule.id));
  const [previewComplete, setPreviewComplete] = useState(false);
  const [launchPhase, setLaunchPhase] = useState("idle");
  const [showValidation, setShowValidation] = useState(false);
  const [validationAttempt, setValidationAttempt] = useState(0);
  const [resumeName, setResumeName] = useState("");
  const [resumeError, setResumeError] = useState("");
  const [resumeDragging, setResumeDragging] = useState(false);
  const [linkedInError, setLinkedInError] = useState("");
  const [githubError, setGithubError] = useState("");
  const [videoError, setVideoError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [alreadyAppliedEmail, setAlreadyAppliedEmail] = useState("");
  const [savedApplication, setSavedApplication] = useState(null);
  const submissionLock = useRef(false);
  const uploadedResume = useRef(null);
  const resumeGrant = useRef(null);
  const nameInput = useRef(null);
  const emailInput = useRef(null);
  // "Did you mean gmail.com?" for a mistyped provider; the address the applicant chose to keep anyway.
  const [emailSuggestion, setEmailSuggestion] = useState("");
  const emailKept = useRef("");
  // Unfinished applications are kept in this browser only (never sent until
  // submitted), restored on the next visit and cleared after applying.
  const formRef = useRef(null);
  useEffect(() => {
    if (!canApply) { setDraftReady(false); return; }
    const draft = readApplyDraft();
    const form = formRef.current;
    if (!form) return;
    for (const field of draft ? DRAFT_FIELDS : []) {
      const input = form.elements.namedItem(field);
      if (input && "value" in input && !input.value && typeof draft[field] === "string") input.value = draft[field];
    }
    // A link from a role's own page (?role=…) picks that role, if it is open.
    const linked = new URLSearchParams(window.location.search).get("role");
    if (linked && availableTrackIdsRef.current.includes(linked)) setTrackChoice(linked);
    else if (typeof draft?.track === "string") setTrackChoice(draft.track);
    setScheduleChoice(draft?.schedule || "");
    setDraftReady(true);
  }, [canApply]);
  // Save controlled choices after rendering, including restored answers.
  useEffect(() => { if (draftReady) saveDraft(); }, [draftReady, trackChoice, scheduleChoice]);
  // A schedule the chosen role doesn't offer is cleared (or set, when it offers just one).
  useEffect(() => {
    if (!roleSchedules) return;
    if (roleSchedules.length === 1 && scheduleChoice !== roleSchedules[0]) setScheduleChoice(roleSchedules[0]);
    else if (scheduleChoice && !roleSchedules.includes(scheduleChoice)) setScheduleChoice("");
  }, [roleSchedules, scheduleChoice]);
  function saveDraft() {
    const form = formRef.current;
    if (!form) return;
    if (!draftReady) return;
    const draft = {};
    for (const field of [...DRAFT_FIELDS, "track", "schedule"]) draft[field] = String(form.elements.namedItem(field)?.value || "");
    writeApplyDraft(draft);
  }
  const resumeInput = useRef(null);
  const linkedInInput = useRef(null);
  const githubInput = useRef(null);
  const videoInput = useRef(null);
  const submitButtonRef = useRef(null);
  const previousLaunchPhase = useRef("idle");
  const lenis = useLenis();

  useEffect(() => {
    if (!canApply) {
      setLaunchPhase("idle");
      setPreviewComplete(false);
    }
  }, [canApply]);

  useEffect(() => {
    const nextTrack = resolveProgramSelection(trackChoice, availableTrackIds);
    if (nextTrack === trackChoice) return;
    setTrackChoice(nextTrack);
    if (trackChoice && !availableTrackIds.includes(trackChoice)) {
      setLaunchPhase("idle");
      setPreviewComplete(false);
      setSubmitError(nextTrack ? "Available internships changed. Please review your selected track." : "That track is no longer accepting applications. Choose an available track.");
    } else setSubmitError("");
  }, [trackChoice, availableTrackIds]);

  useEffect(() => {
    if (launchPhase !== "launching") return;
    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const timer = window.setTimeout(
      () => {
        setPreviewComplete(true);
        setLaunchPhase("complete");
      },
      reducedMotion ? 250 : 2000,
    );
    return () => window.clearTimeout(timer);
  }, [launchPhase]);

  useEffect(() => {
    if (launchPhase === "idle" && previousLaunchPhase.current !== "idle") {
      submitButtonRef.current?.focus({ preventScroll: true });
    }
    previousLaunchPhase.current = launchPhase;
  }, [launchPhase]);

  function scrollToSection(event, sectionId) {
    event.preventDefault();
    event.stopPropagation();
    const section = document.getElementById(sectionId);
    if (!section) return;
    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const top = Math.max(
      0,
      section.getBoundingClientRect().top + window.scrollY - 112,
    );
    if (lenis) {
      lenis.scrollTo(top, { immediate: reducedMotion, duration: 0.7 });
    } else {
      window.scrollTo({ top, behavior: reducedMotion ? "instant" : "smooth" });
    }
    window.history.replaceState(window.history.state, "", `#${sectionId}`);
  }

  function applyForTrack(event, track) {
    if (submissionLock.current || launchPhase === "launching" || !canApplyRef.current || !availableTrackIdsRef.current.includes(track)) { event.preventDefault(); return; }
    setTrackChoice(track);
    setPreviewComplete(false);
    scrollToSection(event, "internship-application");
    // Focusing without a second scroll keeps the anchor below the shared navbar.
    nameInput.current?.focus({ preventScroll: true });
  }

  function resetApplicationForm() {
    const form = formRef.current;
    form?.reset();
    for (const field of Array.from(form?.elements || [])) field.setCustomValidity?.("");
    setTrackChoice("");
    setScheduleChoice("");
    uploadedResume.current = null;
    setResumeName("");
    setResumeError("");
    setResumeDragging(false);
    setLinkedInError("");
    setGithubError("");
    setVideoError("");
    setEmailSuggestion("");
    emailKept.current = "";
    setSubmitError("");
    setAlreadyAppliedEmail("");
    setShowValidation(false);
    setValidationAttempt(0);
    clearApplyDraft();
  }

  async function submitPreview(event) {
    event.preventDefault();
    if (!canApplyRef.current) {
      setSubmitError("New internship applications are currently closed.");
      return;
    }
    if (!availableTrackIdsRef.current.includes(selectedTrack)) {
      setSubmitError("Choose an internship track that is accepting applications.");
      return;
    }
    if (
      launchPhase !== "idle" ||
      submissionLock.current ||
      !ready ||
      !sessionReady
    )
      return;
    const name = nameInput.current;
    if (name && !name.value.trim()) {
      name.setCustomValidity("Please enter your full name.");
      name.reportValidity();
      return;
    }
    const emailField = emailInput.current;
    const emailFix = emailField && !emailField.readOnly ? suggestEmailFix(emailField.value) : "";
    if (emailFix && emailKept.current !== emailField.value.trim().toLowerCase()) {
      // Ask once: a second submit with the same address goes ahead.
      emailKept.current = emailField.value.trim().toLowerCase();
      setEmailSuggestion(emailFix);
      emailField.focus();
      return;
    }
    if (linkedInInput.current && !validateLinkedIn(linkedInInput.current)) {
      linkedInInput.current.reportValidity();
      return;
    }
    if (githubInput.current && !validateGitHub(githubInput.current)) {
      githubInput.current.reportValidity();
      return;
    }
    if (videoInput.current && !validateVideo(videoInput.current)) {
      videoInput.current.reportValidity();
      return;
    }
    const formData = new FormData(event.currentTarget);
    const input = {
      name: String(formData.get("fullName") || "").trim(),
      email: String(formData.get("email") || "")
        .trim()
        .toLowerCase(),
      programId: selectedTrack,
      schedule: scheduleChoice,
      linkedin: String(formData.get("linkedin") || "").trim(),
      github: String(formData.get("github") || "").trim(),
      videoUrl: String(formData.get("videoUrl") || "").trim(),
    };
    const file = resumeInput.current?.files?.[0];
    if (!file) {
      setResumeError("Please upload your resume.");
      return;
    }
    submissionLock.current = true;
    setSubmitting(true);
    setSubmitError("");
    setAlreadyAppliedEmail("");
    setPreviewComplete(false);
    setShowValidation(false);
    try {
      let attachment = uploadedResume.current;
      if (!attachment) {
        if (!canApplyRef.current || !availableTrackIdsRef.current.includes(input.programId)) {
          setSubmitError("That track is no longer accepting applications. Choose an available track.");
          return;
        }
        if (resumeSecuritySiteKey && (!resumeGrant.current || resumeGrant.current.expiresAt <= Date.now())) {
          const challenge = String(formData.get("cf-turnstile-response") || "");
          if (!challenge) throw new Error("Complete the security check before uploading your resume.");
          const widget = event.target.querySelector("[data-resume-security-check]");
          try {
            resumeGrant.current = await authorizeResumeUpload(challenge);
          } finally {
            widget?.dispatchEvent(new Event("resume-challenge-reset"));
          }
        }
        try {
          attachment = await saveAttachment(file, "resume", { publicUpload: true, resumeGrant: resumeGrant.current?.token });
        } catch (error) {
          if (error.status === 403 || error.status === 429) resumeGrant.current = null;
          throw error;
        }
      }
      uploadedResume.current = attachment;
      if (!canApplyRef.current || !availableTrackIdsRef.current.includes(input.programId)) {
        setSubmitError("That track is no longer accepting applications. Choose an available track.");
        return;
      }
      const result = await commands.submitApplication({
        ...input,
        resumeAttachmentId: attachment.id,
        resumeAccessToken: attachment.accessToken,
        ...(inviteMode ? { inviteToken } : {}),
      });
      if (!result.ok && inviteMode && INVITE_ERRORS[result.errorCode]) {
        // The link stopped working (used, expired or revoked): show why instead of the form.
        markUnusable(INVITE_ERRORS[result.errorCode]);
        return;
      }
      if (!result.ok) {
        const msg = typeof result.error === "string" ? result.error : result.error?.message || "Unable to save your application. Please try again.";
        setSubmitError(msg);
        if (msg.toLowerCase().includes("already exists") || result.errorCode === "ALREADY_APPLIED") {
          setAlreadyAppliedEmail(input.email);
        }
        return;
      }
      // Only a newly accepted application reaches the success screen.
      setSavedApplication({ ...input, applicationId: result.data?.applicationId, message: result.data?.message });
      resumeGrant.current = null;
      resetApplicationForm();
      if (!canApplyRef.current || !availableTrackIdsRef.current.includes(input.programId)) return;
      setLaunchPhase("launching");
    } catch (error) {
      const msg = error?.message || "Unable to save your application. Please try again.";
      setSubmitError(msg);
      if (msg.toLowerCase().includes("already exists")) {
        setAlreadyAppliedEmail(input.email);
      }
    } finally {
      submissionLock.current = false;
      setSubmitting(false);
    }
  }

  function selectResume(event) {
    updateResume(event.currentTarget);
  }

  function updateResume(input, rejectedMessage = "") {
    uploadedResume.current = null;
    const file = input.files?.[0];
    let message = rejectedMessage;
    if (!message && !file) {
      message = "Please upload your resume.";
    } else if (!message && file && !/\.(pdf|docx?)$/i.test(file.name)) {
      message = "Choose a PDF, DOC, or DOCX file.";
    } else if (!message && file && file.size > MAX_RESUME_BYTES) {
      message = "Your resume must be 5 MB or smaller.";
    } else if (!message && file && file.size === 0) {
      message = "Your resume file is empty. Choose another file.";
    }
    input.setCustomValidity(message);
    setResumeError(message);
    setResumeName(message ? "" : file?.name || "");
    if (message) input.value = "";
    setPreviewComplete(false);
  }

  function dropResume(event) {
    event.preventDefault();
    event.stopPropagation();
    setResumeDragging(false);
    const input = resumeInput.current;
    const files = event.dataTransfer.files;
    if (!input || !files.length) return;
    if (files.length > 1) {
      input.value = "";
      updateResume(input, "Please upload one resume at a time.");
      return;
    }
    const transfer = new DataTransfer();
    transfer.items.add(files[0]);
    input.files = transfer.files;
    updateResume(input);
  }

  function removeResume() {
    uploadedResume.current = null;
    if (resumeInput.current) {
      resumeInput.current.value = "";
      resumeInput.current.setCustomValidity("");
      resumeInput.current.focus({ preventScroll: true });
    }
    setResumeName("");
    setResumeError("");
    setPreviewComplete(false);
  }

  function validateLinkedIn(input) {
    const value = input.value.trim();
    let message = "";
    if (!value) {
      if (formModes.linkedin === "required") message = "Please enter your LinkedIn profile URL.";
    } else {
      try {
        const url = new URL(value);
        const isLinkedIn =
          url.hostname === "linkedin.com" ||
          url.hostname.endsWith(".linkedin.com");
        if (
          !isLinkedIn ||
          !["http:", "https:"].includes(url.protocol) ||
          !/^\/in\/[^/]+/.test(url.pathname)
        ) {
          message =
            "Enter a LinkedIn profile URL, such as https://www.linkedin.com/in/your-name.";
        }
      } catch {
        message =
          "Enter the full profile URL, starting with https://www.linkedin.com/in/.";
      }
    }
    input.setCustomValidity(message);
    setLinkedInError(message);
    return !message;
  }

  function validateGitHub(input) {
    const value = input.value.trim();
    let message = "";
    if (!value && formModes.github === "required") message = formModes.githubLabel ? `Please add a link for: ${formModes.githubLabel}.` : "Please enter your GitHub profile or portfolio link.";
    if (value) {
      try {
        const url = new URL(value);
        if (!["http:", "https:"].includes(url.protocol)) throw new Error();
      } catch {
        message =
          formModes.githubLabel ? "Enter a valid link, starting with https://." : "Enter a valid profile URL, starting with https:// (e.g. https://github.com/your-name).";
      }
    }
    input.setCustomValidity(message);
    setGithubError(message);
    return !message;
  }

  function validateVideo(input) {
    const value = input.value.trim();
    let message = "";
    if (!value && formModes.videoUrl === "required") message = "Please add the link to your introduction video.";
    if (value) {
      try {
        const url = new URL(value);
        if (!["http:", "https:"].includes(url.protocol)) throw new Error();
      } catch {
        message =
          "Enter the full video link, starting with https:// (YouTube, Google Drive, Loom, etc.).";
      }
    }
    input.setCustomValidity(message);
    setVideoError(message);
    return !message;
  }

  if (inviteMode && !inviteValid) {
    return (
      <div className={styles.page}>
        <BackgroundWaves />
        <main className={styles.main}>
          <InviteLinkStatus invite={invite} onRetry={retryInvite} />
        </main>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <BackgroundWaves />
      <main className={styles.main}>
        {preview && <p className={styles.previewBanner} role="status">Preview of unpublished careers page changes. Only people with this link can see it, and it expires 15 minutes after it was opened from the dashboard.</p>}
        {extendedWindow && <ExtendedWindowBanner extension={extendedTrack.extension} deadline={extendedTrack.closesAt} />}
        <Feature name="careers.hero"><section
          className={`${styles.hero} ${extendedWindow ? styles.heroAfterNotice : ""}`}
          data-theme="light"
          aria-labelledby="intern-title"
        >
          <div className={`${styles.container} ${styles.heroInner}`}>
            <div className={styles.heroCopy}>
              {page.hero.eyebrow && <div className={styles.eyebrow}>
                <ReferenceArt name="rocket" />
                <span>{page.hero.eyebrow}</span>
              </div>}
              <h1 id="intern-title">
                {page.hero.title}{page.hero.titleAccent && <> <span>{page.hero.titleAccent}</span></>}
              </h1>
              {page.hero.tagline && <p className={styles.heroTagline}>{page.hero.tagline}</p>}
              {page.hero.description && <p className={styles.heroDescription}>
                {emphasize(page.hero.description, COMPANY_NAME).map((part, index) => (part.strong ? <strong key={index}>{part.text}</strong> : part.text))}
              </p>}
              <div className={styles.heroActions}>
                <a
                  className={styles.primaryButton}
                  href="#internship-tracks"
                  onClick={(event) =>
                    scrollToSection(event, "internship-tracks")
                  }
                >
                  Explore opportunities{" "}
                  <ArrowRight size={15} aria-hidden="true" />
                </a>
                <a
                  className={styles.secondaryButton}
                  href="#internship-insights"
                  onClick={(event) =>
                    scrollToSection(event, "internship-insights")
                  }
                >
                  <ReferenceArt name="bars" /> View insights
                </a>
              </div>
              <ul className={styles.programFacts} aria-label="Internship details">
                {visibleRoles.length > 1 && <li><BriefcaseBusiness size={15} aria-hidden="true" /><span>{visibleRoles.length} roles</span></li>}
                {page.hero.workMode && <li><Globe2 size={15} aria-hidden="true" /><span>{page.hero.workMode}</span></li>}
                {publishedDuration && <li><CalendarDays size={15} aria-hidden="true" /><span>{publishedDuration}</span></li>}
                {page.hero.schedule && <li><Clock3 size={15} aria-hidden="true" /><span>{page.hero.schedule}</span></li>}
              </ul>
            </div>
            {heroImage
              // eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service
              ? <img className={styles.heroPhoto} src={heroImage.src} srcSet={heroImage.srcSet} sizes="(max-width: 1023px) 90vw, 560px" width={heroImage.width} height={heroImage.height} alt={page.hero.imageAlt || heroImageRef.alt || ""} fetchPriority="high" decoding="async" />
              : <ReferenceArt name="hero" className={styles.heroArt} />}
          </div>
        </section></Feature>

        <Feature name="careers.tracks"><section
          className={`${styles.container} ${styles.tracks} ${compactRoles ? styles.tracksListed : ""}`}
          id="internship-tracks"
          data-theme="light"
          aria-label="Internship opportunities"
        >
          {visibleRoles.length ? compactRoles ? <>
            {(page.roles?.title || page.roles?.intro) && <div className={summaryStyles.heading}>
              {page.roles.eyebrow && <span className={summaryStyles.eyebrow}>{page.roles.eyebrow}</span>}
              {page.roles.title && <h2>{page.roles.title}</h2>}
              {page.roles.intro && <p>{page.roles.intro}</p>}
            </div>}
            <div className={summaryStyles.grid} data-cols={visibleRoles.length === 3 || visibleRoles.length > 4 ? 3 : 2}>
              {visibleRoles.map((role) => (
                <RoleSummaryCard
                  key={role.id}
                  id={role.id}
                  content={role.content}
                  program={role.program}
                  media={catalog?.media}
                  duration={roleDuration(role)}
                  status={canApply && availableTrackIds.includes(role.id) ? "open" : applyKnown ? (trackWindows[role.id]?.phase === "upcoming" ? "upcoming" : "closed") : "unknown"}
                  opensAt={trackWindows[role.id]?.phase === "upcoming" ? trackWindows[role.id].opensAt : null}
                  detailsHref={`/careers/intern/${role.id}`}
                  onApply={(event) => applyForTrack(event, role.id)}
                />
              ))}
            </div>
          </> : <div className={styles.trackGrid}>
            {visibleRoles.map((role) => (
              <RoleCard
                key={role.id}
                content={role.content}
                program={role.program}
                media={catalog?.media}
                duration={roleDuration(role)}
                showApply={canApply && availableTrackIds.includes(role.id)}
                detailsHref={features["careers.roles"] ? `/careers/intern/${role.id}` : undefined}
                onApply={(event) => applyForTrack(event, role.id)}
              />
            ))}
          </div> : ready ? <p className={styles.tracksEmpty} role="status">Internship opportunities will be announced soon.</p> : <LoadingIndicator label="Loading internship opportunities…" />}
        </section></Feature>

        <Feature name="careers.prerequisites"><div className={styles.container}>
          <InternPrerequisites content={page.prerequisites} />
        </div></Feature>

        <Feature name="careers.insights"><section
          className={`${styles.container} ${styles.insights}`}
          id="internship-insights"
          data-theme="light"
          aria-labelledby="insights-title"
        >
          <InternInsights />
        </section></Feature>

        <Feature name="careers.stories"><div className={styles.container}>
          <SuccessStories
            heading={
              <div className={styles.sectionHeading}>
                <span className={styles.sectionEyebrow}>Intern stories</span>
                <div>
                  <h2 id="stories-title">Stories from our interns</h2>
                  <p>Experiences shared by interns who completed the program</p>
                </div>
              </div>
            }
          />
        </div></Feature>

        <section
          className={`${styles.container} ${styles.bottomGrid}`}
          data-theme="light"
          aria-label="Internship benefits and application"
        >
          {page.why.items?.length > 0 && <Feature name="careers.why"><div className={styles.whyChoose}>
            <div className={styles.sectionHeading}>
              <span className={styles.sectionEyebrow}>Why Olentra</span>
              <div>
                <h2>{page.why.title || "Why choose Olentra?"}</h2>
                {page.why.intro && <p>{page.why.intro}</p>}
              </div>
            </div>
            <div className={styles.benefitsGrid}>
              {page.why.items.map((benefit, index) => (
                <div className={styles.benefit} key={`${index}-${benefit.line1}`}>
                  <ReferenceArt name={benefit.art} />
                  <p>
                    {benefit.line1}
                    {benefit.line2 && <><br />{benefit.line2}</>}
                  </p>
                </div>
              ))}
            </div>
          </div></Feature>}

          <Feature name="careers.faq">
            <InternFaq
              duration={internshipDuration}
              deadline={openDeadline !== null ? new Date(openDeadline).toISOString() : data.settings.applicationDeadline}
              hideDeadline={inviteMode}
              items={page.faq.items}
              contactEmail={page.contactEmail}
              tracks={visibleRoles.map((role) => ({ id: role.id, name: role.content.name, payType: role.program.payType, stipend: role.program.stipend, fee: role.program.fee, faq: role.content.faq, duration: role.program.duration, schedules: role.program.schedules, form: role.content.form }))}
            />
          </Feature>

          {policyLinks}

          {canApply ? <div className={styles.application} id="internship-application">
            <div className={styles.applicationContent}>
              <div className={styles.applicationHeading}>
                <ReferenceArt name="plane" />
                <div>
                  <h2>Apply for an internship</h2>
                  {inviteValid && <p className={styles.inviteNotice}>
                    Personal invitation for <strong>{invite.email}</strong> · single use{formatInviteDate(invite.expiresAt) ? ` · expires ${formatInviteDate(invite.expiresAt)}` : ""}
                  </p>}
                </div>
              </div>
              <form
                className={`${styles.form} ${showValidation ? styles.validationAttempted : ""}`}
                ref={formRef}
                onSubmit={submitPreview}
                onInput={saveDraft}
                onChange={() => {
                  setPreviewComplete(false);
                  setShowValidation(false);
                  setSubmitError("");
                }}
                onInvalidCapture={() => {
                  setPreviewComplete(false);
                  setShowValidation(true);
                  setValidationAttempt((attempt) => attempt + 1);
                }}
                aria-busy={submitting || launchPhase === "launching"}
              >
                <fieldset
                  className={styles.formBody}
                  disabled={submitting || launchPhase === "launching"}
                >
                  <div className={styles.formFields}>
                    <label htmlFor="intern-full-name">
                      Full name <span>*</span>
                      <input
                        ref={nameInput}
                        id="intern-full-name"
                        name="fullName"
                        placeholder="Enter your name"
                        autoComplete="name"
                        required
                        maxLength={120}
                        defaultValue={inviteValid && invite.name ? invite.name : undefined}
                        onInput={(event) =>
                          event.currentTarget.setCustomValidity("")
                        }
                      />
                    </label>
                    <label htmlFor="intern-email">
                      Email address <span>*</span>
                      <input
                        ref={emailInput}
                        id="intern-email"
                        name="email"
                        type="email"
                        placeholder="Enter your email"
                        autoComplete="email"
                        required
                        maxLength={254}
                        defaultValue={inviteValid ? invite.email : undefined}
                        readOnly={inviteValid}
                        aria-describedby={inviteValid ? "intern-email-invite" : emailSuggestion ? "intern-email-suggestion" : undefined}
                        onInput={() => { if (emailSuggestion) setEmailSuggestion(""); }}
                        onBlur={(event) => { if (!inviteValid) setEmailSuggestion(suggestEmailFix(event.currentTarget.value)); }}
                      />
                      {inviteValid && <span id="intern-email-invite" className={styles.inviteEmailHint}>Your invitation is linked to this email address.</span>}
                      {!inviteValid && emailSuggestion && (
                        <span id="intern-email-suggestion" className={styles.emailSuggestion} role="status">
                          Did you mean <strong>{emailSuggestion}</strong>?{" "}
                          <button
                            type="button"
                            onClick={() => {
                              const field = emailInput.current;
                              if (!field) return;
                              field.value = emailSuggestion;
                              setEmailSuggestion("");
                              // Keeps the saved draft in step with the corrected address.
                              field.dispatchEvent(new Event("input", { bubbles: true }));
                            }}
                          >
                            Use it
                          </button>
                        </span>
                      )}
                    </label>
                    {!soleAvailableProgram ? availableRoles.length <= ROLE_PICKER_CARDS ? (
                      <fieldset className={`${styles.scheduleField} ${styles.roleField}`}>
                        <legend>Internship role <span>*</span></legend>
                        <div className={styles.roleOptions}>
                          {availableRoles.map((role) => (
                            <label className={`${styles.scheduleOption} ${styles.roleOption}`} key={role.id} style={roleAccentStyle(role.content.accent)}>
                              <input type="radio" name="track" value={role.id} checked={selectedTrack === role.id} onChange={() => setTrackChoice(role.id)} required />
                              <span className={styles.roleOptionText}>
                                <strong>{role.content.name}</strong>
                                <small>{[roleDuration(role), role.content.labels?.schedule].filter(Boolean).join(" · ")}</small>
                              </span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    ) : (
                      <label htmlFor="intern-track">
                        Internship program <span>*</span>
                        <select
                          id="intern-track"
                          name="track"
                          value={selectedTrack}
                          onChange={(event) =>
                            setTrackChoice(event.target.value)
                          }
                          required
                        >
                          <option value="" disabled>
                            Choose a program
                          </option>
                          {roles
                            .filter((role) => availableTrackIds.includes(role.id))
                            .map((role) => (
                              <option key={role.id} value={role.id}>
                                {role.content.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    ) : (
                      <input type="hidden" name="track" value={selectedTrack} />
                    )}
                    {formModes.linkedin !== "hidden" && <div className={`${styles.profileField} ${formModes.github === "hidden" ? styles.profileFieldWide : ""}`}>
                      <label htmlFor="intern-linkedin">
                        LinkedIn profile {formModes.linkedin === "required" ? <span className={styles.requiredMark}>*</span> : "(optional)"}
                      </label>
                      <input
                        ref={linkedInInput}
                        id="intern-linkedin"
                        name="linkedin"
                        type="url"
                        placeholder="https://www.linkedin.com/in/your-name"
                        autoComplete="url"
                        required={formModes.linkedin === "required"}
                        maxLength={500}
                        spellCheck={false}
                        aria-describedby={
                          linkedInError ? "intern-linkedin-error" : undefined
                        }
                        aria-invalid={Boolean(linkedInError)}
                        onBlur={(event) =>
                          validateLinkedIn(event.currentTarget)
                        }
                        onInput={(event) => {
                          event.currentTarget.setCustomValidity("");
                          setLinkedInError("");
                        }}
                      />
                      {linkedInError && (
                        <p
                          className={styles.fieldError}
                          id="intern-linkedin-error"
                          role="alert"
                        >
                          {linkedInError}
                        </p>
                      )}
                    </div>}
                    {formModes.github !== "hidden" && <div className={`${styles.profileField} ${formModes.linkedin === "hidden" ? styles.profileFieldWide : ""}`}>
                      <label htmlFor="intern-github">
                        {formModes.githubLabel || "GitHub profile or portfolio"} {formModes.github === "required" ? <span className={styles.requiredMark}>*</span> : "(optional)"}
                      </label>
                      <input
                        ref={githubInput}
                        id="intern-github"
                        name="github"
                        type="url"
                        placeholder={formModes.githubLabel ? "https://" : "https://github.com/your-username"}
                        autoComplete="url"
                        required={formModes.github === "required"}
                        maxLength={500}
                        spellCheck={false}
                        aria-describedby={
                          githubError ? "intern-github-error" : undefined
                        }
                        aria-invalid={Boolean(githubError)}
                        onBlur={(event) =>
                          validateGitHub(event.currentTarget)
                        }
                        onInput={(event) => {
                          event.currentTarget.setCustomValidity("");
                          setGithubError("");
                        }}
                      />
                      {githubError && (
                        <p
                          className={styles.fieldError}
                          id="intern-github-error"
                          role="alert"
                        >
                          {githubError}
                        </p>
                      )}
                    </div>}
                    <fieldset className={styles.scheduleField}>
                      <legend>Schedule <span>*</span></legend>
                      <div className={styles.scheduleOptions}>
                        {scheduleOptions.map((schedule) => (
                          <label className={styles.scheduleOption} key={schedule.id}>
                            <input type="radio" name="schedule" value={schedule.id} checked={scheduleChoice === schedule.id} onChange={(event) => setScheduleChoice(event.target.value)} required />
                            <span>{schedule.label}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    {formModes.videoUrl !== "hidden" && <div className={`${styles.profileField} ${styles.profileFieldWide}`}>
                      <label htmlFor="intern-video">
                        Introduction video link {formModes.videoUrl === "required" ? <span className={styles.requiredMark}>*</span> : <span className={styles.preferredTag}>Optional · preferred</span>}
                      </label>
                      <input
                        ref={videoInput}
                        id="intern-video"
                        name="videoUrl"
                        type="url"
                        placeholder="YouTube, Google Drive, or Loom URL"
                        required={formModes.videoUrl === "required"}
                        maxLength={500}
                        spellCheck={false}
                        aria-describedby={`intern-video-hint${videoError ? " intern-video-error" : ""}`}
                        aria-invalid={Boolean(videoError)}
                        onBlur={(event) => validateVideo(event.currentTarget)}
                        onInput={(event) => {
                          event.currentTarget.setCustomValidity("");
                          setVideoError("");
                        }}
                      />
                      <p className={styles.fieldHint} id="intern-video-hint">
                        Share a 1–2 minute introduction to help us get to know you. Applications with a video are usually reviewed for shortlisting first. Ensure the link is accessible without signing in.
                      </p>
                      {videoError && (
                        <p
                          className={styles.fieldError}
                          id="intern-video-error"
                          role="alert"
                        >
                          {videoError}
                        </p>
                      )}
                    </div>}
                  </div>
                  <div className={styles.resumeField}>
                    <label htmlFor="intern-resume">
                      Upload resume <span>*</span>
                    </label>
                    <div
                      className={`${styles.resumeDropzone} ${resumeDragging ? styles.resumeDragging : ""} ${resumeError ? styles.invalidControl : ""}`}
                      onDragOver={(event) => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "copy";
                        setResumeDragging(true);
                      }}
                      onDragLeave={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget))
                          setResumeDragging(false);
                      }}
                      onDrop={dropResume}
                    >
                      <div className={styles.resumePicker}>
                        <input
                          ref={resumeInput}
                          className={styles.resumeInput}
                          id="intern-resume"
                          name="resume"
                          type="file"
                          required
                          accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                          aria-describedby={`intern-resume-hint intern-resume-name${resumeError ? " intern-resume-error" : ""}`}
                          aria-invalid={Boolean(resumeError)}
                          onChange={selectResume}
                          onInvalid={() => {
                            setResumeError(
                              (message) =>
                                message || "Please upload your resume.",
                            );
                            setPreviewComplete(false);
                          }}
                        />
                        <span className={styles.resumeDisplay}>
                          <span
                            className={styles.resumeIcon}
                            aria-hidden="true"
                          >
                            {resumeName ? (
                              <FileText size={19} />
                            ) : (
                              <Upload size={19} />
                            )}
                          </span>
                          <strong
                            id="intern-resume-name"
                            title={resumeName || undefined}
                          >
                            {resumeName || "Click to upload or drag and drop"}
                          </strong>
                          <span
                            className={styles.fieldHint}
                            id="intern-resume-hint"
                          >
                            {resumeName ? "Click to replace · " : ""}PDF, DOC or
                            DOCX · Max 5 MB
                          </span>
                        </span>
                      </div>
                      {(resumeName || resumeError) && (
                        <button
                          type="button"
                          className={styles.removeResume}
                          aria-label="Remove resume selection"
                          onClick={removeResume}
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    {resumeError && (
                      <p
                        className={styles.fieldError}
                        id="intern-resume-error"
                        role="alert"
                      >
                        {resumeError}
                      </p>
                    )}
                  </div>
                </fieldset>
                {showPolicyLinks && (
                  <p className={styles.policyNote}>
                    Review the <Link href={INTERNSHIP_POLICIES} target="_blank" rel="noopener noreferrer">{draftingPolicies ? "draft internship policies" : "internship policies"} (opens in a new tab)</Link>. Applying does not commit you to an offer.
                  </p>
                )}
                <ResumeSecurityCheck />
                <button
                  ref={submitButtonRef}
                  className={`${styles.primaryButton} ${styles.submitButton}`}
                  type="submit"
                  disabled={
                    !ready ||
                    !sessionReady ||
                    submitting ||
                    launchPhase === "launching"
                  }
                >
                  {submitting || launchPhase === "launching" ? (
                    <>
                      <span
                        className={styles.submitSpinner}
                        aria-hidden="true"
                      />
                      {submitting
                        ? "Saving your application…"
                        : "Preparing your application…"}
                    </>
                  ) : (
                    <>
                      Submit application{" "}
                      <ArrowRight size={14} aria-hidden="true" />
                    </>
                  )}
                </button>
                {showValidation && (
                  <p
                    className={styles.submitValidation}
                    key={validationAttempt}
                    role="alert"
                  >
                    <AlertCircle size={16} aria-hidden="true" />
                    Check the highlighted fields before submitting your
                    application.
                  </p>
                )}
                {submitError && (
                  <div
                    className={styles.applicationError}
                    role="alert"
                    style={
                      alreadyAppliedEmail
                        ? {
                            background: "rgba(30, 41, 59, 0.9)",
                            borderColor: "rgba(96, 165, 250, 0.3)",
                            color: "#e2e8f0",
                          }
                        : undefined
                    }
                  >
                    {alreadyAppliedEmail ? (
                      <CheckCircle2 size={18} style={{ color: "#60a5fa", flexShrink: 0 }} />
                    ) : (
                      <AlertCircle size={16} style={{ flexShrink: 0 }} />
                    )}
                    <div>
                      {alreadyAppliedEmail ? (
                        <>
                          <strong style={{ color: "#ffffff" }}>Application already on file</strong>
                          <p style={{ margin: "4px 0 10px", fontSize: "13px", color: "#cbd5e1" }}>
                            {submitError}
                          </p>
                          <Link href="/intern/login?role=intern" style={{ fontSize: "12px", color: "#60a5fa" }}>
                            Already selected? Sign in <ArrowRight size={11} />
                          </Link>
                        </>
                      ) : (
                        <>
                          {submitError}
                          <Link href="/intern/login?role=intern">
                            Already applied? Sign in to your account{" "}
                            <ArrowRight size={12} />
                          </Link>
                        </>
                      )}
                    </div>
                  </div>
                )}
                <div
                  className={styles.formStatus}
                  role="status"
                  aria-live="polite"
                >
                  {previewComplete && savedApplication && (
                    <span className={styles.previewReady}>
                      <Check size={17} aria-hidden="true" />
                      <span>
                        Thanks for applying.
                        <span style={{ display: "block", fontSize: "12px", color: "#94a3b8", margin: "4px 0 8px" }}>
                          Check {savedApplication.email} for your confirmation email and reference ID. Our team will review your application within 3–5 business days.
                        </span>
                      </span>
                    </span>
                  )}
                </div>
              </form>
            </div>
            <aside
              className={styles.applicationAside}
              aria-label="Launch your career with Olentra"
            >
              <LaunchAnimation />
            </aside>
          </div> : !ready ? featuresReady && <div id="internship-application"><LoadingIndicator label="Checking applications…" /></div> /* the first snapshot isn't in yet, so "unavailable" or "being updated" would be a guess */
          : inviteMode ? featuresReady && <div className={styles.applicationClosed} id="internship-application" role="status">
            <h2>The application form isn't available right now</h2>
            <p>{!connected ? "The internship service is unavailable. Please try again shortly. Your invite link still works." : "The application form is being updated. Please try again shortly. Your invite link still works."}</p>
          </div> : featuresReady && reviewing ? <ApplicationsUnderReview deadline={deadlineClosed ? lastDeadline : null} resultsSharedAt={data.settings.resultsSharedAt} portal={features.portal} contactEmail={page.contactEmail} /> : featuresReady && <div className={styles.applicationClosed} id="internship-application" role="status">
            <h2>Applications are currently closed</h2>
            <p>{upcomingTrack && connected ? `Applications for ${upcomingTrack.program.name} open on ${formatDay(deadlineTime(upcomingTrack.window.opensAt))}.` : deadlineClosed && connected ? "The application deadline for this internship cycle has passed. Follow Olentra for the next intake." : !connected ? "The internship service is unavailable. Please try again shortly." : !data.opportunities ? "The application form is being updated. Please try again shortly." : "Please check back for the next internship intake."}</p>
            {features.portal && <Link href="/intern/login?role=intern" className={styles.secondaryButton}>Existing intern? Sign in <ArrowRight size={15} /></Link>}
          </div>}
        </section>
      </main>
      {/* The extended-window banner has its own countdown, so the floating one would only cover it. */}
      {!inviteMode && data.settings.programEnabled && features.applications && !extendedWindow && (
        <ApplicationCountdown deadline={openDeadline !== null ? new Date(openDeadline).toISOString() : null} resultsSharedAt={data.settings.resultsSharedAt} />
      )}
      {canApply && launchPhase !== "idle" && (
        <ApplicationLaunch
          phase={launchPhase}
          applicationId={savedApplication?.applicationId}
          accountHref="/"
          onDismiss={() => setLaunchPhase("idle")}
        />
      )}
    </div>
  );
}

/**
 * Shown once applications close: they're being reviewed and results follow.
 * It says results have been shared only once an admin marks them as shared (Settings → General →
 * Results), with the date they did; the review window passing on its own changes nothing.
 * With a deadline, the closing date and the expected results date are shown; once that date
 * passes without results being marked, it says they're coming soon.
 * Closed by a switch there's no closing date, so no dates are shown.
 * Dates use the viewer's own time zone. The page only renders this in the browser (after the site
 * settings load), so the clock is read on the first render.
 */
export function ApplicationsUnderReview({ deadline, resultsSharedAt = null, portal, contactEmail = "intern.support@olentratechnologies.com" }) {
  const [now, setNow] = useState(() => (typeof window === "undefined" ? null : Date.now()));
  useEffect(() => {
    setNow(Date.now());
    if (deadline === null) return undefined;
    const until = resultsBy(deadline) - Date.now();
    if (until <= 0 || until > 2 ** 31 - 1) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), until + 50);
    return () => clearTimeout(timer);
  }, [deadline]);
  const dated = deadline !== null && now !== null;
  const closedOn = dated ? formatDay(deadline) : "", resultsDay = dated ? formatDay(resultsBy(deadline)) : "";
  const sharedTime = deadlineTime(resultsSharedAt);
  const shared = sharedTime !== null;
  const sharedOn = shared ? formatDay(sharedTime) : "";
  // The expected date has passed but an admin hasn't marked results as shared yet.
  const overdue = !shared && dated && now >= resultsBy(deadline);
  return <div className={`${styles.applicationClosed} ${styles.underReview}`} id="internship-application" role="status">
    <span className={styles.closedBadge}><Lock size={13} aria-hidden="true" /> Applications closed</span>
    <h2>{shared ? "Results have been shared" : "We’re reviewing applications"}</h2>
    <p>{shared
      ? `Thank you to everyone who applied for this internship cycle. Results were shared by email on ${sharedOn}. If you applied and haven’t heard from us, check your spam folder or write to ${contactEmail}.`
      : overdue
      ? "Thank you to everyone who applied for this internship cycle. Our team is finishing the review, and results will be shared by email soon."
      : `Thank you to everyone who applied for this internship cycle. Our team is now reviewing every application, and results will be shared by email within ${REVIEW_DAYS} days.`}</p>
    <ol className={styles.reviewSteps} aria-label="What happens next">
      <li data-state="done">
        <span className={styles.reviewMarker} aria-hidden="true"><Check size={14} /></span>
        <span><strong>Applications closed</strong><small>{deadline === null ? "Complete" : closedOn}</small></span>
      </li>
      <li data-state={shared ? "done" : "current"} aria-current={shared ? undefined : "step"}>
        <span className={styles.reviewMarker} aria-hidden="true">{shared && <Check size={14} />}</span>
        <span><strong>Under review</strong><small>{shared ? "Complete" : "In progress"}</small></span>
      </li>
      <li data-state={shared ? "done" : "next"} aria-current={shared ? "step" : undefined}>
        <span className={styles.reviewMarker} aria-hidden="true">{shared && <Check size={14} />}</span>
        <span><strong>Results shared</strong><small>{shared ? `By email on ${sharedOn}` : overdue ? "Coming soon" : resultsDay ? `By ${resultsDay}` : `Within ${REVIEW_DAYS} days`}</small></span>
      </li>
    </ol>
    {!shared && <p className={styles.reviewNote}>Applied already? Watch the inbox of the email you applied with. There’s nothing more you need to do.</p>}
    {portal && <Link href="/intern/login?role=intern" className={styles.secondaryButton}>Existing intern? Sign in <ArrowRight size={15} /></Link>}
  </div>;
}
