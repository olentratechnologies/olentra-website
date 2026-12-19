import type { Document } from "mongodb";
import { PUBLIC_ASSIGNMENT_DECISIONS } from "../public-assignments/public-assignment-config.mjs";

/** `assignment` values for `application.list`, besides the review decisions themselves. */
export const ASSIGNMENT_LIST_STATES = ["handed_in", "to_review"] as const;

/**
 * `assignment` list param, as a match on `applicant_assignments`:
 * "handed_in" (anything handed in), "to_review" (handed in, not reviewed yet), or a review decision
 * ("Qualified", "Not qualified", "On hold"). Anything else means no filter (null).
 */
export function publicAssignmentListFilter(assignment: unknown): Document | null {
  if (assignment === "handed_in") return { "submission.submittedAt": { $exists: true } };
  if (assignment === "to_review") return { "submission.submittedAt": { $exists: true }, review: { $exists: false } };
  if (typeof assignment === "string" && PUBLIC_ASSIGNMENT_DECISIONS.includes(assignment)) return { "review.decision": assignment };
  return null;
}
