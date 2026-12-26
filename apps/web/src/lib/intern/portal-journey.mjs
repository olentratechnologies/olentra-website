import { civilToday, displayDate } from "./schedule.mjs";
import { offerTimeLeft } from "./offer-deadline.mjs";

/**
 * The next student action follows the actual offer, not just selection.
 * Each step has `label` (what it says once done) and, where the wording differs, `current`
 * (what it says while it's the step the candidate is on or hasn't reached). `status` is the one
 * line about where they stand on it, and `now` the phrase under the bar while it's the current step.
 * `closed` marks a journey that stopped (offer declined or application withdrawn): `at` is the last
 * step they reached.
 */
export function portalJourney({ application, offer, onboarding, intern }, now = Date.now()) {
  const accepted = offer?.status === "Accepted" || application?.status === "Joined" || onboarding?.status === "Approved";
  const expired = offer?.status === "Sent" && Boolean(offerTimeLeft(offer.expiresOn, now)?.expired);
  const pending = offer?.status === "Sent" && !expired && !accepted;
  const received = Boolean(offer) || accepted;
  const declined = !accepted && (offer?.status === "Declined" || application?.status === "Declined");
  const withdrawn = !accepted && !declined && (application?.status === "Withdrawn" || offer?.status === "Withdrawn");
  const closed = declined ? { at: 1, label: "Offer declined" } : withdrawn ? { at: received ? 1 : 0, label: "Application withdrawn" } : null;
  // Selected, and the offer hasn't been sent yet: the next move is the team's.
  const waiting = !closed && !received && application?.status === "Selected";
  const startsLater = offer?.startOn && offer.startOn > civilToday(new Date(now));
  const offerHref = "/intern/portal/application#internship-offer";
  return {
    accepted, pending, expired, waiting, declined, withdrawn, closed, offerHref,
    steps: [
      { label: "Application", done: Boolean(application) },
      { label: "Offer received", current: "Offer on its way", now: "Waiting for your offer", done: received, status: waiting ? "Waiting for your offer" : "Awaiting offer" },
      {
        label: "Offer accepted",
        current: pending ? "Accept your offer" : expired ? "Offer expired" : declined ? "Offer declined" : "Accept offer",
        now: pending ? "Accept your offer" : expired ? "Your offer has expired" : "Accept your offer",
        done: accepted,
        status: pending ? "Action required" : expired ? "Offer expired" : declined ? "Offer declined" : withdrawn ? "Application withdrawn" : waiting ? "Once your offer arrives" : "Coming up next",
        ...(pending ? { action: "Accept your offer", href: offerHref } : {}),
      },
      { label: "Onboarding", now: onboarding?.status === "Submitted" ? "Onboarding under review" : "Complete your onboarding", done: onboarding?.status === "Approved", status: accepted ? onboarding?.status === "Submitted" ? "Under review" : "Ready to complete" : "Accept your offer first" },
      { label: "Internship", now: intern?.status === "Active" ? startsLater ? `Starts ${displayDate(offer.startOn)}` : "Internship in progress" : intern?.status === "Paused" ? "Internship suspended" : "Internship", done: intern?.status === "Completed", status: intern?.status === "Active" ? startsLater ? `Starts ${displayDate(offer.startOn)}` : "In progress" : intern?.status === "Paused" ? "Suspended" : intern?.status === "Dropped" ? "Ended" : "Coming up next" },
    ],
  };
}

/** What a step says in the progress bar: its done wording once done, otherwise where the candidate stands on it. */
export const journeyStepLabel = (step) => (step.done ? step.label : step.current || step.label);
