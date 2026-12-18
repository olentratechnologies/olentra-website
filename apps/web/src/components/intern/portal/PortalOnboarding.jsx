"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Check,
  ClipboardCheck,
  Download,
  FileUp,
  LockKeyhole,
  Save,
  Upload,
} from "lucide-react";
import { needsPolicyConfirmation } from "@/lib/intern/offer-agreement.mjs";
import { useInternship } from "@/components/intern/InternshipProvider";
import {
  Button,
  EmptyState,
  ErrorMessage,
  Heading,
  Loading,
  Notice,
  Panel,
  Status,
  useAction,
} from "./PortalUI";
import styles from "./portal.module.css";
import { burstFrom } from "@/lib/confetti.mjs";
import progress from "./onboarding-progress.module.css";
import OnboardingDocuments from "./OnboardingDocuments";
import { HandbookLockNotice, useHandbookStatus } from "./HandbookStatus";

const READY_FLAG = "olentra_onboarding_ready_v1:";

function encouragement(done, total, status) {
  if (status === "Approved") return "Approved — welcome to the team!";
  if (status === "Submitted") return "All done — the team is reviewing your details.";
  if (done === total - 1) return "Almost there — just submit!";
  if (done >= total / 2) return "Great progress. Keep going!";
  if (done > 1) return "Nice start — a few more steps.";
  return "Let’s get you ready for day one.";
}

function OnboardingForm({ application, onboarding, offer }) {
  const needsConfirmation = needsPolicyConfirmation(offer);
  const { commands, notify } = useInternship();
  const [values, setValues] = useState({
    phone: onboarding?.phone || application.phone || "",
    college: onboarding?.college || application.college || "",
    location: onboarding?.location || application.location || "",
    skills: (onboarding?.skills || application.skills || []).join(", "),
    acknowledged: Boolean(onboarding?.acknowledged),
    resumeAttachmentId:
      onboarding?.resumeAttachmentId || application.resumeAttachmentId || "",
  });
  const [attachmentName, setAttachmentName] = useState(
    values.resumeAttachmentId ? "Your uploaded resume" : "",
  );
  const [uploading, setUploading] = useState(false);
  const action = useAction();
  // Drafts and uploads always work; submitting waits for a locking handbook to be acknowledged.
  const handbook = useHandbookStatus();
  // Instant and direct offers join the intern before onboarding is done,
  // so only the onboarding's own status decides whether it's still editable.
  const locked = ["Submitted", "Approved"].includes(onboarding?.status);
  const reviewedResume =
    onboarding?.status === "Approved" && !values.resumeAttachmentId;
  const submitted = ["Submitted", "Approved"].includes(onboarding?.status);
  const steps = [
    ...(offer?.policy ? [{ label: "Confirm your offer terms", done: Boolean(offer.policyAcceptance) }] : []),
    { label: offer?.policy ? "Check your onboarding details" : "Accept your digital internship agreement", done: values.acknowledged },
    { label: "Confirm your personal details", done: Boolean(values.phone && values.college && values.location) },
    { label: "Confirm your technical skills", done: Boolean(values.skills.trim()) },
    { label: "Verify your uploaded resume", done: Boolean(values.resumeAttachmentId) || reviewedResume },
    { label: "Complete onboarding & unlock workspace", done: submitted },
  ];
  const doneCount = steps.filter((step) => step.done).length;
  const readyToSubmit = !submitted && steps.slice(0, -1).every((step) => step.done);
  const barRef = useRef(null);
  const [celebrateReady, setCelebrateReady] = useState(false);
  // Celebrate the moment everything but "Submit" is complete — once per application.
  useEffect(() => {
    if (!readyToSubmit) return;
    const key = READY_FLAG + application.id;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, "1"); } catch { /* storage blocked: still celebrate */ }
    setCelebrateReady(true);
    burstFrom(barRef.current, { small: true });
  }, [readyToSubmit, application.id]);
  const payload = () => ({
    ...values,
    skills: [
      ...new Set(
        values.skills
          .split(",")
          .map((skill) => skill.trim())
          .filter(Boolean),
      ),
    ],
  });
  function update(key, value) {
    setValues((previous) => ({ ...previous, [key]: value }));
  }
  async function attach(file) {
    if (!file) return;
    setUploading(true);
    action.setError("");
    try {
      const { saveAttachment } = await import("@/lib/intern-attachments.mjs");
      const attachment = await saveAttachment(file, "resume");
      update("resumeAttachmentId", attachment.id);
      setAttachmentName(attachment.name);
      notify("Resume attached. Save your draft to keep this update.");
    } catch (error) {
      action.setError(
        error?.message || "Your resume couldn’t be attached. Try another file.",
      );
    } finally {
      setUploading(false);
    }
  }
  async function sampleResume() {
    setUploading(true);
    action.setError("");
    try {
      const { makeSampleResume } = await import("@/lib/intern-attachments.mjs");
      await attach(await makeSampleResume());
    } catch (error) {
      action.setError(
        error?.message || "The sample resume couldn’t be created.",
      );
    } finally {
      setUploading(false);
    }
  }
  async function download() {
    await action.run(async () => {
      const { downloadAttachment } = await import(
        "@/lib/intern-attachments.mjs"
      );
      await downloadAttachment(values.resumeAttachmentId);
      return { ok: true };
    });
  }
  async function save() {
    await action.run(
      () => commands.saveOnboarding(application.id, payload()),
      () => notify("Your onboarding draft has been saved."),
    );
  }
  async function submit(event) {
    event.preventDefault();
    if (needsConfirmation) return;
    const trigger = event.nativeEvent?.submitter || event.currentTarget;
    await action.run(
      async () => {
        const saved = await commands.saveOnboarding(application.id, payload());
        if (!saved?.ok) return saved;
        return commands.submitOnboarding(application.id);
      },
      () => {
        burstFrom(trigger, { count: 90 });
        notify("Onboarding submitted. The Olentra team will review your details.");
      },
    );
  }
  return (
    <form className={styles.form} onSubmit={submit}>
      <ErrorMessage>{action.error}</ErrorMessage>
      {onboarding?.status === "Submitted" && (
        <Notice>
          <div>
            <strong>Your details are with the team.</strong>
            <p>
              We’ll notify you once onboarding is approved and your project
              workspace is ready.
            </p>
          </div>
        </Notice>
      )}
      {onboarding?.status === "Approved" && (
        <Notice tone="green">
          <span>
            <Check size={18} /> Your onboarding is complete.
          </span>
          <Link href="/intern/portal/projects">
            View my projects <ArrowRight size={14} />
          </Link>
        </Notice>
      )}
      <div className={styles.onboardingGrid}>
        <Panel>
          <div className={styles.panelHeader}>
            <h2>Let’s get to know you</h2>
            <Status value={onboarding?.status || "Not started"} />
          </div>
          <p className={styles.panelDescription}>
            A few details to get your internship off to a smooth start.
          </p>
          <fieldset
            disabled={locked || action.busy || uploading}
            className={styles.fieldset}
          >
            <div className={styles.formGrid}>
              <label className={styles.field}>
                Phone number
                <input
                  required
                  type="tel"
                  autoComplete="tel"
                  value={values.phone}
                  onChange={(event) => update("phone", event.target.value)}
                  placeholder="Your contact number"
                />
              </label>
              <label className={styles.field}>
                College / institution
                <input
                  required
                  value={values.college}
                  onChange={(event) => update("college", event.target.value)}
                  placeholder="College or university"
                />
              </label>
              <label className={`${styles.field} ${styles.fullWidth}`}>
                Location
                <input
                  required
                  autoComplete="address-level2"
                  value={values.location}
                  onChange={(event) => update("location", event.target.value)}
                  placeholder="City, state"
                />
              </label>
              <label className={`${styles.field} ${styles.fullWidth}`}>
                Skills
                <input
                  required
                  value={values.skills}
                  onChange={(event) => update("skills", event.target.value)}
                  placeholder="React, Python, UI/UX Design"
                />
                <small>Separate each skill with a comma.</small>
              </label>
            </div>
          </fieldset>
          <div className={styles.uploadSection}>
            <h3>Resume</h3>
            <p>
              Share a recent resume so your mentors can understand your
              experience.
            </p>
            <div className={styles.uploadBox}>
              <span>
                <FileUp size={26} />
              </span>
              <strong>
                {attachmentName ||
                  (reviewedResume
                    ? "Resume reviewed during onboarding"
                    : "Upload your resume")}
              </strong>
              <small>
                {reviewedResume
                  ? "Recorded with your completed onboarding."
                  : "PDF or Word document · up to 5 MB"}
              </small>
              <div className={styles.actions}>
                {!locked && (
                  <>
                    <label className={styles.fileButton}>
                      <Upload size={14} />
                      {uploading ? "Attaching…" : "Choose file"}
                      <input
                        type="file"
                        accept=".pdf,.doc,.docx"
                        disabled={uploading || action.busy}
                        onChange={(event) => attach(event.target.files?.[0])}
                      />
                    </label>

                  </>
                )}
                {values.resumeAttachmentId && (
                  <Button
                    variant="ghost"
                    onClick={download}
                    disabled={action.busy}
                  >
                    <Download size={14} />
                    Download
                  </Button>
                )}
              </div>
            </div>
          </div>
          <div className={styles.agreement}>
            {offer?.policy ? (
              <>
                <h4 className={styles.agreementTitle}>Internship terms · v{offer.policy.version}</h4>
                <p>{needsConfirmation
                  ? "Confirm the internship terms in My application before submitting onboarding. You can still save a draft."
                  : "Your offer and policy acknowledgement are recorded separately from your onboarding details."}</p>
                <Link href="/intern/portal/application#internship-offer" className={styles.textLink}>
                  {needsConfirmation ? "Review and confirm your terms" : "View offer and policies"} <ArrowRight size={14} />
                </Link>
              </>
            ) : (
              <>
                <h4 className={styles.agreementTitle} id="agreement-title">
                  Olentra Internship Terms &amp; Digital Agreement
                </h4>
                <div className={styles.agreementTerms} tabIndex={0} role="region" aria-labelledby="agreement-title">
                  <p><strong>1. Remote Professional Conduct:</strong> As a verified Olentra intern, you agree to engage professionally, attend scheduled mentor syncs, and collaborate with integrity.</p>
                  <p><strong>2. Confidentiality:</strong> All internal work (including any source code, designs, content and research), data, and discussions shared during your internship remain strictly confidential and property of Olentra Technologies Pvt. Ltd.</p>
                  <p><strong>3. Original Work &amp; IP:</strong> You certify that all deliverables and work submitted, including any source code, designs, content and research, are your original work, created for Olentra Technologies.</p>
                  <p><strong>4. Program Milestones:</strong> Completion certificates are awarded upon satisfactory completion of assigned milestones, peer/mentor reviews, and program criteria.</p>
                </div>
              </>
            )}
            <label className={`${styles.checkboxLabel} ${styles.agreementCheck}`}>
              <input
                type="checkbox"
                required
                checked={values.acknowledged}
                disabled={locked || action.busy}
                onChange={(event) => update("acknowledged", event.target.checked)}
              />
              <span>
                {offer?.policy
                  ? "I confirm that my onboarding information is accurate."
                  : "I have read and accept the Olentra Digital Internship Agreement and agree to abide by all program guidelines."}
              </span>
            </label>
          </div>
          {!locked && <HandbookLockNotice status={handbook} action="submit your onboarding" />}
          {!locked && (
            <div className={styles.formActions}>
              <Button
                variant="secondary"
                onClick={save}
                busy={action.busy}
                disabled={action.busy || uploading}
              >
                <Save size={14} />
                Save draft
              </Button>
              <Button
                type="submit"
                busy={action.busy}
                disabled={action.busy || uploading || handbook.locked || needsConfirmation}
                title={needsConfirmation ? "Confirm your internship terms first" : handbook.locked ? "Read and acknowledge the handbook first" : undefined}
                className={readyToSubmit && celebrateReady ? progress.submitPulse : ""}
              >
                Submit onboarding <ArrowRight size={14} />
              </Button>
            </div>
          )}
        </Panel>
        <Panel className={styles.checklistPanel}>
          <span className={styles.summaryIcon} data-tone="purple">
            <ClipboardCheck size={25} />
          </span>
          <h2>Your day-one checklist</h2>
          <p>A strong start begins with the basics.</p>
          <div className={progress.progress}>
            <div className={progress.progressHead}>
              <strong>{doneCount} of {steps.length} done</strong>
              <span>{Math.round((doneCount / steps.length) * 100)}%</span>
            </div>
            <div
              ref={barRef}
              className={progress.track}
              role="progressbar"
              aria-label="Onboarding progress"
              aria-valuemin={0}
              aria-valuemax={steps.length}
              aria-valuenow={doneCount}
            >
              <span className={`${progress.fill} ${doneCount === steps.length ? progress.fillDone : ""}`} style={{ width: `${(doneCount / steps.length) * 100}%` }} />
            </div>
            <p className={progress.message} aria-live="polite">{encouragement(doneCount, steps.length, onboarding?.status)}</p>
          </div>
          <ul>
            {steps.map((item) => (
              <li key={item.label} data-done={item.done}>
                <span>{item.done ? <Check size={13} /> : ""}</span>
                {item.label}
              </li>
            ))}
          </ul>
          <small>
            Your projects unlock after the team approves your onboarding.
          </small>
        </Panel>
      </div>
    </form>
  );
}

export default function PortalOnboarding() {
  const { ready, my } = useInternship();
  if (!ready) return <Loading />;
  return (
    <>
      <Heading
        title="Onboarding"
        description="A few simple steps before you start building."
      />
      {my.application &&
      (my.offer?.status === "Accepted" ||
        my.application.status === "Joined") ? (
        <>
          <OnboardingForm
            key={my.application.id}
            application={my.application}
            onboarding={my.onboarding}
            offer={my.offer}
          />
          <OnboardingDocuments
            applicationId={my.application.id}
            checklist={my.documentChecklist}
            documents={my.onboarding?.documents}
            locked={my.onboarding?.status === "Approved"}
          />
        </>
      ) : (
        <Panel>
          <EmptyState
            icon={LockKeyhole}
            title="Your onboarding opens after you accept your offer"
            description="Check your application for the latest update from the Olentra team."
          >
            <Link href="/intern/portal/application" className={styles.button}>
              View my application <ArrowRight size={15} />
            </Link>
          </EmptyState>
        </Panel>
      )}
    </>
  );
}
