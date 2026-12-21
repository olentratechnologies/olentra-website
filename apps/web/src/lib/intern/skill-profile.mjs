/**
 * Helpers for an intern's skill profile ("View intern profiles"), shown to staff who form teams.
 */

const clean = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * The intern's own skills and the skills the AI read from their résumé, as one list:
 * `source` is "both" (said and shown on the résumé), "profile" (only said) or "resume" (only on the
 * résumé). Case-insensitive; the intern's spelling wins. Confirmed skills come first.
 */
export function mergeSkills(own = [], fromResume = []) {
  const merged = new Map();
  for (const skill of Array.isArray(own) ? own : []) {
    const label = clean(skill), key = label.toLowerCase();
    if (label && !merged.has(key)) merged.set(key, { skill: label, source: "profile" });
  }
  for (const skill of Array.isArray(fromResume) ? fromResume : []) {
    const label = clean(skill), key = label.toLowerCase();
    if (!label) continue;
    const entry = merged.get(key);
    if (entry) entry.source = "both";
    else merged.set(key, { skill: label, source: "resume" });
  }
  const rank = { both: 0, profile: 1, resume: 2 };
  return [...merged.values()].sort((a, b) => rank[a.source] - rank[b.source]);
}

/** "18 / 25 · Qualified", "Qualified", "Not reviewed yet" or "Not handed in". */
export function handInSummary(handIn) {
  if (!handIn) return "No assignment";
  const review = handIn.review;
  if (review?.decision) {
    const score = typeof review.total === "number" && review.max ? `${review.total} / ${review.max}` : "";
    return [score, review.decision].filter(Boolean).join(" · ");
  }
  if (handIn.submittedAt) return "Not reviewed yet";
  return handIn.status === "Missed" ? "Missed the deadline" : "Not handed in";
}

/** A deliverable answer as a safe web link, or null when it's plain text. */
export function deliverableLink(value) {
  const text = clean(value);
  if (!/^https?:\/\//i.test(text)) return null;
  try { return new URL(text).href; } catch { return null; }
}
