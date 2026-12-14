import type { ClientSession, Collection } from "mongodb";

// Older jobs also store terminal worker errors as manual outcomes. Never expose
// the provider's error text or retry genuine manual decisions in bulk.
export const failurePrefix = "The AI review failed: ";

export async function failedAssignmentIds(queue: Collection<{ _id: string; outcome?: { reason?: string } }>, ids: string[], session?: ClientSession) {
  if (!ids.length) return new Set<string>();
  const jobs = await queue.find({ _id: { $in: ids }, status: "manual" },
    { session, projection: { "outcome.reason": 1 } }).toArray();
  return new Set(jobs.filter(job => String(job.outcome?.reason || "").startsWith(failurePrefix) || job.outcome?.reason === "The AI review could not be completed.").map(job => String(job._id)));
}
