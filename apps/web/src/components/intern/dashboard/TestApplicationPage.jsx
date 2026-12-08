"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, BrainCircuit, CircleCheck, EyeOff, FlaskConical, Info, Mail, Send, Workflow } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import { Button } from "./DashboardUI";
import { KitProvider, LockedState, cx, kitStyles } from "./kit";
import { INTERN_SCHEDULES } from "@/lib/intern/opportunities.mjs";
import { saveAttachment } from "@/lib/intern-attachments.mjs";
import own from "./TestApplicationPage.module.css";

const errorText = (error, fallback) => (typeof error === "string" ? error : error?.message || fallback);
const isHttpUrl = (value) => { try { return ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; } };
const isLinkedIn = (value) => { try { return isHttpUrl(value) && /(^|\.)linkedin\.com$/i.test(new URL(value).hostname); } catch { return false; } };

/** A role that doesn't say otherwise asks for LinkedIn and makes the other two links optional. */
const DEFAULT_FORM_MODES = { linkedin: "required", github: "optional", videoUrl: "optional" };
const FORM_MODES = ["required", "optional", "hidden"];
/**
 * Which profile links the chosen role's application form requires, makes optional or hides, and what
 * it calls the link field. Read the way the server checks a submission: the published form, else the draft's.
 */
function roleFormModes(role) {
  const form = role?.published?.form || role?.draft?.form;
  const mode = (field) => (FORM_MODES.includes(form?.[field]) ? form[field] : DEFAULT_FORM_MODES[field]);
  return { linkedin: mode("linkedin"), github: mode("github"), videoUrl: mode("videoUrl"), githubLabel: typeof form?.githubLabel === "string" ? form.githubLabel.trim() : "" };
}

/**
 * Admin-only test application. It goes through exactly the same submission as
 * the public form (confirmation email, AI resume review, timeline, notifications),
 * works while public applications are closed, and is marked "Test".
 */
export default function TestApplicationPage() {
  const { data, account, commands } = useDashboard();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  // Nobody can apply to an archived role, so the menu leaves those out. A draft role can be tried before it is published.
  const programs = (data?.programs || []).filter((program) => program.status !== "archived");
  const [programId, setProgramId] = useState(() => programs[0]?.id || "");
  // Opened from a Test Accounts tab: that tab's Full-time or Part-time is preselected.
  const requested = useSearchParams().get("schedule");
  const [schedule, setSchedule] = useState(() => INTERN_SCHEDULES.some((item) => item.id === requested) ? requested : INTERN_SCHEDULES[0].id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null);
  const uploaded = useRef(null); // { file, attachment }: reused if only the submit step needs retrying
  const formRef = useRef(null);
  // The chosen role's application form isn't in the workspace data, so it is read with the role itself.
  const chosenId = programs.some((program) => program.id === programId) ? programId : programs[0]?.id || "";
  const roleQuery = useInternQuery("program.get", { id: chosenId }, { enabled: isAdmin && Boolean(chosenId) });
  const formModes = roleFormModes(roleQuery.data);
  const formLoading = isAdmin && Boolean(chosenId) && roleQuery.loading;
  const linkName = formModes.githubLabel || "GitHub or portfolio";
  // A role can offer only one schedule (no list means both), so the choices follow the chosen role.
  const roleSchedules = programs.find((program) => program.id === chosenId)?.schedules;
  const offered = INTERN_SCHEDULES.filter((option) => !roleSchedules?.length || roleSchedules.includes(option.id));
  const scheduleOptions = offered.length ? offered : INTERN_SCHEDULES;
  // The admin's own pick is kept for roles that offer it; otherwise the role's schedule is used.
  const chosenSchedule = scheduleOptions.some((option) => option.id === schedule) ? schedule : scheduleOptions[0].id;

  if (!isAdmin) {
    return (
      <div className={own.page}>
        <Header />
        <section className={kitStyles.widget}><LockedState what="test applications" /></section>
      </div>
    );
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const input = {
      name: String(form.get("fullName") || "").trim(),
      email: String(form.get("email") || "").trim().toLowerCase(),
      programId: chosenId,
      schedule: chosenSchedule,
      // A link the role's form hides isn't shown, so it is read as empty.
      linkedin: String(form.get("linkedin") || "").trim(),
      github: String(form.get("github") || "").trim(),
      videoUrl: String(form.get("videoUrl") || "").trim(),
    };
    const file = form.get("resume");
    if (input.name.length < 2) return setError("Enter the applicant’s full name.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return setError("Enter a valid email address.");
    if (!input.programId) return setError("Choose an internship track.");
    if (formLoading) return setError("This role’s application form is still loading. Try again in a moment.");
    // The same rules as the public form: each link is required, optional or hidden for the chosen role.
    if ((input.linkedin || formModes.linkedin === "required") && !isLinkedIn(input.linkedin)) return setError("Enter a LinkedIn profile URL (linkedin.com).");
    if (!input.github && formModes.github === "required") return setError(formModes.githubLabel ? `Add a link for: ${formModes.githubLabel}.` : "Enter a GitHub or portfolio link.");
    if (input.github && !isHttpUrl(input.github)) return setError(formModes.githubLabel ? `Enter a valid http or https link for: ${formModes.githubLabel}.` : "Enter a valid http or https GitHub or portfolio link.");
    if (!input.videoUrl && formModes.videoUrl === "required") return setError("Add the intro video link.");
    if (input.videoUrl && !isHttpUrl(input.videoUrl)) return setError("Enter a valid http or https video link.");
    if (!(file instanceof File) || !file.size) return setError("Attach a resume (PDF, DOC or DOCX, up to 5 MB).");
    setBusy(true);
    setError("");
    try {
      let attachment = uploaded.current?.file === file ? uploaded.current.attachment : null;
      if (!attachment) {
        attachment = await saveAttachment(file, "resume", { testApplication: true });
        uploaded.current = { file, attachment };
      }
      const result = await commands.submitTestApplication({ ...input, resumeAttachmentId: attachment.id, resumeAccessToken: attachment.accessToken });
      if (!result.ok) { setError(errorText(result.error, "Couldn’t submit the test application.")); return; }
      setSaved({ ...input, applicationId: result.data?.applicationId });
      uploaded.current = null;
      formRef.current?.reset();
    } catch (failure) {
      setError(errorText(failure, "Couldn’t upload the resume. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KitProvider>
      <div className={own.page}>
        <Header />

        {saved && (
          <section className={cx(kitStyles.toned, own.success)} data-tone="green" role="status">
            <CircleCheck size={20} aria-hidden="true" />
            <div>
              <strong>Test application submitted for {saved.name}</strong>
              <p>The confirmation email is on its way to {saved.email}, and the AI resume review has been queued.</p>
              <div className={own.successLinks}>
                {saved.applicationId && <Link href={`/intern/dashboard/applications/${saved.applicationId}`}>Open the application ({saved.applicationId})</Link>}
                <Link href="/intern/dashboard/test-accounts">See all test accounts</Link>
              </div>
            </div>
          </section>
        )}

        <div className={own.layout}>
          <form ref={formRef} className={cx(kitStyles.widget, own.form)} onSubmit={submit} noValidate aria-busy={busy || undefined}>
            <fieldset className={own.section} disabled={busy}>
              <legend>Applicant</legend>
              <div className={own.grid}>
                <label className={own.field}><span>Full name</span><input name="fullName" autoComplete="off" required maxLength={120} /></label>
                <label className={own.field}><span>Email</span><input name="email" type="email" autoComplete="off" required /></label>
              </div>
              <p className={own.hint}><Mail size={14} aria-hidden="true" /> Emails go to this address, so use one you can read (for example yourname+test1@gmail.com). Each email can apply once; delete the test account from Test Accounts to reuse it.</p>
            </fieldset>

            <fieldset className={own.section} disabled={busy}>
              <legend>Role</legend>
              <div className={own.grid}>
                <label className={own.field}>
                  <span>Track</span>
                  <select value={chosenId} onChange={(event) => { setProgramId(event.target.value); setError(""); }}>
                    {programs.map((program) => <option key={program.id} value={program.id}>{program.name}{program.enabled === false ? " (closed to the public)" : ""}</option>)}
                  </select>
                </label>
                <fieldset className={own.choices}>
                  <legend>Schedule{scheduleOptions.length === 1 ? ` (this role is ${scheduleOptions[0].label.toLowerCase()} only)` : ""}</legend>
                  <div className={own.choiceRow}>
                    {scheduleOptions.map((option) => (
                      <label key={option.id} className={own.choice}><input type="radio" name="schedule" value={option.id} checked={chosenSchedule === option.id} onChange={() => setSchedule(option.id)} /><span>{option.label}</span></label>
                    ))}
                  </div>
                </fieldset>
              </div>
            </fieldset>

            <fieldset className={own.section} disabled={busy}>
              <legend>Profile links</legend>
              <div className={own.grid}>
                    {/* The three profile links follow the chosen role's own application form, as on the careers page. */}
                    {formModes.linkedin !== "hidden" && <label className={own.field}><span>LinkedIn profile{formModes.linkedin === "required" ? "" : <em> (optional)</em>}</span><input name="linkedin" type="url" placeholder="https://www.linkedin.com/in/…" required={formModes.linkedin === "required"} /></label>}
                    {formModes.github !== "hidden" && <label className={own.field}><span>{linkName}{formModes.github === "required" ? "" : <em> (optional)</em>}</span><input name="github" type="url" placeholder={formModes.githubLabel ? "https://" : "https://github.com/…"} required={formModes.github === "required"} /></label>}
                    {formModes.videoUrl !== "hidden" && <label className={own.field}><span>Intro video link{formModes.videoUrl === "required" ? "" : <em> (optional)</em>}</span><input name="videoUrl" type="url" placeholder="https://…" required={formModes.videoUrl === "required"} /></label>}
              </div>
              {formLoading && <p className={own.hint} role="status">Loading this role’s application form…</p>}
              {!formLoading && roleQuery.error && !roleQuery.data && <p className={own.hint} role="status"><Info size={14} aria-hidden="true" /> Couldn’t load this role’s application form, so the standard fields are shown. The role’s own rules are still checked when you submit.</p>}
            </fieldset>

            <fieldset className={own.section} disabled={busy}>
              <legend>Resume</legend>
              <label className={own.field}><span>Resume file <em>(PDF, DOC or DOCX, up to 5 MB)</em></span><input name="resume" type="file" accept=".pdf,.doc,.docx" required /></label>
            </fieldset>

            {error && <p className={own.error} role="alert">{error}</p>}
            <div className={own.actions}>
              <Button type="submit" disabled={busy || formLoading}><Send size={15} />{busy ? "Submitting…" : "Submit test application"}</Button>
            </div>
          </form>

          <aside className={cx(kitStyles.widget, own.aside)} aria-labelledby="test-flow-title">
            <h2 id="test-flow-title"><FlaskConical size={16} aria-hidden="true" /> What happens next</h2>
            <ul className={own.steps}>
              <li><Mail size={15} aria-hidden="true" /><span><strong>Real emails.</strong> The applicant gets the same confirmation email as a public applicant.</span></li>
              <li><BrainCircuit size={15} aria-hidden="true" /><span><strong>AI resume review.</strong> The resume is queued for review like any other.</span></li>
              <li><Workflow size={15} aria-hidden="true" /><span><strong>Same timeline.</strong> Notifications and the application timeline follow the real flow, even while applications are closed.</span></li>
              <li><EyeOff size={15} aria-hidden="true" /><span><strong>Kept apart.</strong> It becomes a test account: hidden from real lists and counts, and worked on in Test mode.</span></li>
            </ul>
          </aside>
        </div>
      </div>
    </KitProvider>
  );
}

function Header() {
  return (
    <header className={own.header}>
      <Link href="/intern/dashboard/test-accounts" className={own.back}><ArrowLeft size={15} aria-hidden="true" /> Test Accounts</Link>
      <h1>Test application</h1>
      <p>Apply as a test candidate to try the application flow end to end.</p>
    </header>
  );
}
