"use client";

import OfferPolicyReview from "../OfferPolicyReview";
import { needsPolicyConfirmation } from "@/lib/intern/offer-agreement.mjs";
import { compensationLabel } from "@/lib/intern/internship-policies.mjs";
import OfferScheduleRevision from "../OfferScheduleRevision";
import { displayDate } from "@/lib/intern/schedule.mjs";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Celebration from "@/components/intern/Celebration";
import {
  ArrowRight,
  CalendarDays,
  Check,
  ClipboardCheck,
  Download,
  Gift,
  Mail,
  MapPin,
  School,
  Sparkles,
} from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { applicationDurationLabel, internScheduleLabel } from "@/lib/intern/opportunities.mjs";
import {
  AskAssistantButton,
  Button,
  EmptyState,
  ErrorMessage,
  Heading,
  Loading,
  Modal,
  Notice,
  Panel,
  Skills,
  Status,
  formatDate,
  useAction,
} from "./PortalUI";
import styles from "./portal.module.css";
import { useSiteFeatures } from "@olentra/site-features/react";
import { offerTimeLeft } from "@/lib/intern/offer-deadline.mjs";
import { formatDeadline } from "@/lib/intern/offer-policy.mjs";

export default function PortalApplication() {
  const { features, ready: featuresReady } = useSiteFeatures();
  const { ready, my, commands, notify, assistantAvailable } = useInternship();
  const [declining, setDeclining] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  const router = useRouter();
  const action = useAction();
  if (!ready) return <Loading />;
  const application = my.application;
  const offer = my.offer;
  const timeLeft = offer?.status === "Sent" ? offerTimeLeft(offer.expiresOn) : null;
  const interview = my.interview;
  if (!application)
    return (
      <>
        <Heading
          title="My Application"
          description="Your Olentra journey starts with one small step."
        />
        <Panel>
          <EmptyState
            icon={ClipboardCheck}
            title="No application linked"
            description="Your account doesn’t have an internship application yet."
          >
            {featuresReady && features.internships && <Link href="/careers/intern" className={styles.button}>
              Explore the internship program <ArrowRight size={15} />
            </Link>}
          </EmptyState>
        </Panel>
      </>
    );

  const confirmDirect = needsPolicyConfirmation(offer);
  async function accept(consent) {
    await action.run(
      () => commands.acceptOffer(application.id, offer.currentVersion || 1, consent),
      () => setCelebrating(true),
    );
  }
  async function decline(event) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get("reason");
    await action.run(
      () => commands.declineOffer(application.id, String(reason || "").trim(), offer.currentVersion || 1),
      () => {
        setDeclining(false);
        notify("Your decision has been saved.");
      },
    );
  }
  // Applicants can step back at any point before they join.
  const canWithdraw = ["Applied", "Under Review", "Shortlisted", "Selected"].includes(application.status);
  async function withdraw(event) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get("reason");
    await action.run(
      () => commands.withdrawApplication(application.id, String(reason || "").trim()),
      () => {
        setWithdrawing(false);
        notify("Your application has been withdrawn.");
      },
    );
  }
  async function downloadResume() {
    await action.run(async () => {
      const attachments = await import("@/lib/intern-attachments.mjs");
      if (application.resumeAttachmentId)
        await attachments.downloadAttachment(application.resumeAttachmentId);
      else await attachments.downloadSampleResume(application);
      return { ok: true };
    });
  }

  return (
    <>
      <Celebration
        open={celebrating}
        title={`Welcome aboard${application.name ? `, ${application.name.split(/\s+/)[0]}` : ""}!`}
        message={`You’ve accepted your offer for ${application.program || "the Olentra internship"}. You’re officially part of the team — ${offer?.route === "instant" ? "your internship workspace is open. Upload your onboarding documents next." : "your onboarding checklist is ready."}`}
        actionLabel="Start onboarding"
        onAction={() => {
          setCelebrating(false);
          router.push("/intern/portal/onboarding");
        }}
        onClose={() => {
          setCelebrating(false);
          notify(offer?.route === "instant" ? "Offer accepted. Your internship workspace is ready." : "Offer accepted. Your onboarding is ready to complete.");
        }}
      />
      <Heading
        title="My Application"
        description="Every step of your application, in one place."
      >
        <Button
          variant="secondary"
          onClick={downloadResume}
          busy={action.busy}
          disabled={action.busy}
        >
          <Download size={15} />
          My resume
        </Button>
        {canWithdraw && (
          <Button variant="ghost" onClick={() => setWithdrawing(true)} disabled={action.busy}>
            Withdraw application
          </Button>
        )}
      </Heading>
      <ErrorMessage>{action.error}</ErrorMessage>
      <Panel className={styles.applicantHero}>
        <span className={styles.largeAvatar}>
          {application.initials ||
            application.name
              ?.split(" ")
              .slice(0, 2)
              .map((word) => word[0])
              .join("")}
        </span>
        <div>
          <div className={styles.applicantTitle}>
            <h2>{application.name}</h2>
            <Status value={application.status} />
          </div>
          <p>
            {application.program} <span>·</span> {application.college}
          </p>
          <small>
            Application {application.id} · Applied{" "}
            {formatDate(application.appliedOn)}
          </small>
        </div>
      </Panel>
      <Panel>
        <h2>Internship details</h2>
        <div className={styles.offerDetails}>
          <div><span>Schedule</span><strong>{internScheduleLabel(application.schedule)}</strong></div>
          <div><span>Work mode</span><strong>{application.workMode === "remote" ? "100% remote" : "Not provided"}</strong></div>
          <div><span>Duration</span><strong>{offer?.durationLabel || applicationDurationLabel(application)}</strong></div>
        </div>
      </Panel>
      {offer && <OfferScheduleRevision key={application.id} application={application} offer={offer} />}
      {offer && (
        <section id="internship-offer" style={{ scrollMarginTop: 90 }}><Panel className={styles.offerPanel}>
          <div className={styles.panelHeader}>
            <div className={styles.titleWithIcon}>
              <span className={styles.summaryIcon} data-tone="purple">
                <Gift size={24} />
              </span>
              <div>
                <span className={styles.eyebrow}>YOUR NEXT CHAPTER</span>
                <h2>
                  {offer.status === "Sent"
                    ? "You’re invited to build with us."
                    : offer.status === "Accepted"
                      ? "Welcome to your next chapter."
                      : "Your offer decision"}
                </h2>
              </div>
            </div>
            <Status value={offer.status} />
          </div>
          <p className={styles.offerMessage}>
            {offer.message ||
              "We’re excited about what you can bring to Olentra. Review your internship offer below."}
          </p>
          <div className={styles.offerDetails}>
            <div>
              <span>Program</span>
              <strong>{offer.program || application.program}</strong>
            </div>
            <div>
              <span>Start date</span>
              <strong>{displayDate(offer.startOn)}</strong>
            </div>
            <div>
              <span>End date</span>
              <strong>{displayDate(offer.endOn)}</strong>
            </div>
            <div>
              <span>Compensation</span>
              <strong>{compensationLabel(offer)}</strong>
            </div>
          </div>
          {offer.status === "Sent" ? (
            <OfferPolicyReview offer={offer} sign={!timeLeft?.expired} busy={action.busy}>
              {({ ready, policyConsent }) => (
                <div className={styles.offerActions}>
                  <Button
                    busy={action.busy}
                    disabled={action.busy || Boolean(timeLeft?.expired) || !ready}
                    onClick={() => accept(policyConsent)}
                  >
                    <Check size={15} />
                    Accept offer
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={action.busy}
                    onClick={() => {
                      action.setError("");
                      setDeclining(true);
                    }}
                  >
                    Decline offer
                  </Button>
                  <small>Accepting opens your onboarding checklist.</small>
                  {timeLeft && <small className={timeLeft.urgent || timeLeft.expired ? styles.offerUrgent : ""} role="status">{timeLeft.label}{offer.expiresOn ? ` · respond by ${formatDeadline(offer.expiresOn)}` : ""}</small>}
                </div>
              )}
            </OfferPolicyReview>
          ) : offer.status === "Accepted" ? (
            <section className={styles.acceptedOffer} aria-labelledby="accepted-offer-title">
              <OfferPolicyReview offer={offer} sign={confirmDirect} busy={action.busy}>
                {({ ready, policyConsent }) => confirmDirect && (
                  <Button
                    disabled={!ready || action.busy}
                    busy={action.busy}
                    onClick={() => action.run(
                      () => commands.confirmPolicy(application.id, offer.currentVersion || 1, policyConsent),
                      () => notify("Your digital confirmation has been recorded."),
                    )}
                  >
                    <Check size={15} /> Confirm internship terms
                  </Button>
                )}
              </OfferPolicyReview>
              <div className={styles.acceptedOfferHeading}>
                <Check size={19} aria-hidden="true" />
                <h3 id="accepted-offer-title">{offer.route === "direct" ? "Enrolment recorded" : "Offer accepted"}</h3>
                {offer.decidedOn && <span>{formatDate(offer.decidedOn)}</span>}
              </div>
              <p>Your official offer letter is available in Certificates &amp; Documents. {my.onboarding?.status === "Approved" ? "Your onboarding has been approved." : "Complete your onboarding checklist to continue."}</p>
              <nav className={styles.acceptedOfferActions} aria-label="After accepting your offer">
                <Link href="/intern/portal/onboarding" className={styles.acceptedOfferPrimary}>
                  {my.onboarding?.status === "Approved" ? "View onboarding" : "Continue onboarding"} <ArrowRight size={14} aria-hidden="true" />
                </Link>
                <Link href="/intern/portal/certificates#offer-letter">View offer letter in Documents <ArrowRight size={14} aria-hidden="true" /></Link>
              </nav>
            </section>
          ) : (
            <Notice>
              Your decision has been shared with the Olentra team. You can
              contact the team through Messages if you need help.
            </Notice>
          )}
          {assistantAvailable && (
            <div className={styles.offerActions}>
              <AskAssistantButton
                subject="internship offer"
                prompt="Can you explain my internship offer and what I should do next?"
              />
            </div>
          )}
        </Panel></section>
      )}
      {!offer && application.status === "Selected" && (
        <Notice>
          <Sparkles size={22} />
          <div>
            <strong>You’ve been selected!</strong>
            <p>
              Your offer is being prepared. We’ll let you know when it’s ready
              to review.
            </p>
          </div>
        </Notice>
      )}
      <div className={styles.applicationGrid}>
        <Panel>
          <h2>Personal details</h2>
          <dl className={styles.personalDetails}>
            <div>
              <Mail size={16} />
              <dd>{application.email}</dd>
            </div>
            <div>
              <School size={16} />
              <dd>{application.college || "Not provided"}</dd>
            </div>
            <div>
              <MapPin size={16} />
              <dd>{application.location || "Not provided"}</dd>
            </div>
            <div>
              <CalendarDays size={16} />
              <dd>Applied {formatDate(application.appliedOn)}</dd>
            </div>
          </dl>
          <Link href="/intern/portal/profile" className={styles.textLink}>
            Edit my profile <ArrowRight size={14} />
          </Link>
          <h3 className={styles.subheading}>My skills</h3>
          <Skills values={application.skills || []} />
        </Panel>
        {interview?.status === "Cancelled" && <Panel>
          <h2>Interview cancelled</h2>
          <p>Your interview on {new Date(interview.scheduledAt).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" })} was cancelled{interview.cancelReason ? `: ${interview.cancelReason}` : "."} The team will be in touch if it’s rescheduled.</p>
        </Panel>}
        {interview && interview.status !== "Cancelled" && (() => {
          // Two hours after the start, the interview counts as done: no "join" link for a past meeting.
          const past = Date.parse(interview.scheduledAt) + 2 * 3_600_000 < Date.now();
          const when = `${new Date(interview.scheduledAt).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Kolkata" })} IST`;
          return (
            <Panel>
              <div className={styles.panelHeader}><h2>{past ? "Interview" : "Interview scheduled"}</h2><Status value={past ? "Completed" : "Scheduled"} /></div>
              <p>{past ? `Your interview took place on ${when}.` : `Your interview is on ${when}. Join from a quiet place with a working camera and microphone.`}</p>
              {!past && interview.meetingUrl && (
                <a href={interview.meetingUrl} className={styles.textLink} target="_blank" rel="noreferrer">
                  Join the interview <ArrowRight size={14} />
                </a>
              )}
            </Panel>
          );
        })()}
        <Panel>
          <h2>Application timeline</h2>
          <ol className={styles.timeline}>
            {(application.history || []).length ? (
              application.history.map((entry, index) => (
                <li key={entry.id || `${entry.date}-${index}`}>
                  <span className={styles.timelineMarker}>
                    <Check size={13} />
                  </span>
                  <div>
                    <strong>{entry.title === "Offer sent" ? "Offer received" : entry.title}</strong>
                    <time>{formatDate(entry.date || entry.createdOn)}</time>
                    {entry.detail && <p>{entry.detail}</p>}
                  </div>
                </li>
              ))
            ) : (
              <li>
                <span className={styles.timelineMarker}>
                  <Check size={13} />
                </span>
                <div>
                  <strong>Application received</strong>
                  <time>{formatDate(application.appliedOn)}</time>
                  <p>Your application is ready for the Olentra team.</p>
                </div>
              </li>
            )}
          </ol>
        </Panel>
      </div>
      <Modal
        open={declining}
        onOpenChange={setDeclining}
        title="Decline your offer"
        description="Let the Olentra team know your decision. You can include a short reason."
      >
        <form className={styles.form} onSubmit={decline}>
          <ErrorMessage>{action.error}</ErrorMessage>
          <label className={styles.field}>
            Reason
            <textarea
              name="reason"
              rows={4}
              required
              maxLength={1000}
              placeholder="Tell us a little about your decision…"
            />
          </label>
          <div className={styles.formActions}>
            <Button
              variant="ghost"
              onClick={() => setDeclining(false)}
              disabled={action.busy}
            >
              Keep reviewing
            </Button>
            <Button
              type="submit"
              variant="danger"
              busy={action.busy}
              disabled={action.busy}
            >
              Decline offer
            </Button>
          </div>
        </form>
      </Modal>
      <Modal
        open={withdrawing}
        onOpenChange={setWithdrawing}
        title="Withdraw your application"
        description="This tells the Olentra team you no longer want to be considered. It can't be undone; to be considered again, you'd need to contact the team."
      >
        <form className={styles.form} onSubmit={withdraw}>
          <ErrorMessage>{action.error}</ErrorMessage>
          <label className={styles.field}>
            Reason (optional)
            <textarea name="reason" rows={3} maxLength={1000} placeholder="Anything you'd like the team to know…" />
          </label>
          <div className={styles.formActions}>
            <Button variant="ghost" onClick={() => setWithdrawing(false)} disabled={action.busy}>
              Keep my application
            </Button>
            <Button type="submit" variant="danger" busy={action.busy} disabled={action.busy}>
              Withdraw application
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
