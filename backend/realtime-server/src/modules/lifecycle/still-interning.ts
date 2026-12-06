/** Applications that no longer lead to an internship. */
export const CLOSED_APPLICATION = new Set(["Withdrawn", "Declined", "Rejected"]);

/**
 * Accepted an offer and still interning: the people who belong in the team's tools (Quidlo, Slack).
 * Someone who accepted a formal offer counts before onboarding is approved (there is no intern record
 * yet). A paused internship still counts (it can resume). Completed and Dropped interns don't, and neither does anyone who withdrew after accepting
 * (the application becomes Withdrawn while the offer stays Accepted).
 */
type WithStatus = Record<string, any> | null | undefined;
export function stillInterning({ offer, application, intern }: { offer?: WithStatus; application?: WithStatus; intern?: WithStatus }) {
  const applicationStatus = typeof application?.status === "string" ? application.status : "";
  return offer?.status === "Accepted" && !CLOSED_APPLICATION.has(applicationStatus) && (!intern || intern.status === "Active" || intern.status === "Paused");
}
