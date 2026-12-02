// Careers page FAQ answers that depend on which roles are listed. Dependency-free, so they can be tested.

const tidy = (value) => String(value || "").replace(/\bcalendar\s+/gi, "").trim();
const sentenceList = (items) => (items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Each listed role's own length, falling back to the shared one. */
const lengths = (tracks, shared) => (Array.isArray(tracks) ? tracks : []).map((track) => ({ name: track.name, duration: tidy(track.duration) || tidy(shared) }));

/** For the page's headline facts: "2 months", or "1 month or 2 months" when roles differ. */
export function durationSummary(tracks, shared) {
  const distinct = [...new Set(lengths(tracks, shared).map((row) => row.duration).filter(Boolean))];
  return distinct.length ? distinct.join(" or ") : tidy(shared);
}

/** "How long is the internship?" One length for all roles, or each role's own. */
export function durationAnswer(tracks, shared) {
  const rows = lengths(tracks, shared).filter((row) => row.duration);
  const distinct = [...new Set(rows.map((row) => row.duration))];
  const rest = "It combines structured learning, regular mentor check-ins and a real project you complete by the end.";
  if (distinct.length < 2) return `Each internship runs for ${distinct[0] || tidy(shared)}. ${rest}`;
  return `It depends on the role: ${sentenceList(rows.map((row) => `${row.name} runs for ${row.duration}`))}. Each one ${rest.replace(/^It c/, "c")}`;
}

/** "How do I apply?" Mentions LinkedIn only when every listed role asks for it. */
export function applyAnswer(tracks) {
  const rows = Array.isArray(tracks) ? tracks : [];
  const intro = rows.length === 1 ? `Apply to the ${rows[0].name} program` : "Choose the internship role that suits you";
  const schedules = new Set(rows.flatMap((track) => (track.schedules?.length ? track.schedules : ["part_time", "full_time"])));
  const schedule = schedules.size === 1 ? "" : " and select a part-time or full-time schedule";
  const linkedin = rows.every((track) => (track.form?.linkedin ?? "required") === "required");
  const extras = rows.length > 1 ? " Some roles also ask for a portfolio or work samples; the form shows what your role needs." : "";
  return `${intro}${schedule}. Complete the application form with your resume${linkedin ? " and LinkedIn profile" : ""}.${extras} An introduction video is optional and helps us get to know you.`;
}
