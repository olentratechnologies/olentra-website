// What an assignment asks for: the things to hand in, how it is scored and the applicant's
// self-check list. Public assignments build on it (see public-assignment-config.mjs); the defaults
// are the original Software Engineer assignment. Shared with the dashboard and the website, so keep
// it dependency-free.

/** How each hand-in item is checked. */
export const DELIVERABLE_TYPES = [
  { id: "video", label: "Video link", hint: "A link anyone can view (YouTube unlisted, Loom, Google Drive)." },
  { id: "website", label: "Live website", hint: "A working https link (not a GitHub page)." },
  { id: "github", label: "GitHub repository", hint: "A link to a repository on github.com." },
  { id: "link", label: "Any link", hint: "A slide deck, document, sheet or anything online." },
  { id: "text", label: "Written answer", hint: "Typed straight into the portal." },
];

export const DEFAULT_DELIVERABLES = Object.freeze([
  { id: "videoUrl", label: "Video link", type: "video", required: true, hint: "Make sure anyone with the link can view it." },
  { id: "liveUrl", label: "Live website link", type: "website", required: true, hint: "" },
  { id: "repoUrl", label: "Public GitHub repository", type: "github", required: true, hint: "" },
]);

export const DEFAULT_CRITERIA = Object.freeze([
  { id: "frontend", label: "3D & frontend quality" },
  { id: "backend", label: "Backend (Bun + Elysia)" },
  { id: "email", label: "Working SMTP contact email" },
  { id: "deployment", label: "Deployment" },
  { id: "code", label: "Code quality & GitHub" },
  { id: "communication", label: "Communication in the video" },
]);

export const DEFAULT_CHECKLIST = Object.freeze([
  "Next.js frontend with a 3D scene",
  "Bun + Elysia backend",
  "Contact form sends a real email over SMTP (app password)",
  "No passwords or secrets in the repository",
  "Deployed and working, including the contact form",
  "Public GitHub repo with a README",
  "Video walkthrough (5–10 min) with view access",
]);

export const ASSESSMENT_LIMITS = { deliverables: 6, criteria: 10, checklist: 12, label: 80, hint: 160, item: 160, text: 3000 };

export class AssessmentConfigError extends Error {}
const plain = (value) => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "");
/** "Pitch video" → "pitchVideo"; an id that is already one ("videoUrl") stays as it is. */
const idFrom = (value, fallback) => {
  const camel = plain(value).replace(/[^A-Za-z0-9]+(.)?/g, (_, next) => (next ? next.toUpperCase() : "")).replace(/^[^A-Za-z]+/, "").slice(0, 40);
  return camel ? camel.charAt(0).toLowerCase() + camel.slice(1) : fallback;
};

/** Cleans and checks an assignment's hand-in items, criteria and checklist. Missing parts fall back to the defaults. */
export function normalizeAssessmentConfig(input = {}) {
  const deliverablesIn = Array.isArray(input.deliverables) ? input.deliverables : DEFAULT_DELIVERABLES;
  const criteriaIn = Array.isArray(input.criteria) ? input.criteria : DEFAULT_CRITERIA;
  const checklistIn = Array.isArray(input.checklist) ? input.checklist : DEFAULT_CHECKLIST;
  const types = DELIVERABLE_TYPES.map((type) => type.id);

  const used = new Set(["notes"]);
  const deliverables = deliverablesIn.map((row, index) => {
    const label = plain(row?.label);
    if (!label) throw new AssessmentConfigError(`Name hand-in item ${index + 1}.`);
    if (label.length > ASSESSMENT_LIMITS.label) throw new AssessmentConfigError(`Keep the name of hand-in item ${index + 1} to ${ASSESSMENT_LIMITS.label} characters.`);
    const type = plain(row?.type);
    if (!types.includes(type)) throw new AssessmentConfigError(`Choose what kind of hand-in item ${index + 1} is.`);
    let id = idFrom(row?.id || label, `item${index + 1}`);
    for (let n = 2; used.has(id); n++) id = `${id.replace(/\d+$/, "")}${n}`;
    used.add(id);
    const hint = plain(row?.hint);
    if (hint.length > ASSESSMENT_LIMITS.hint) throw new AssessmentConfigError(`Keep the hint for hand-in item ${index + 1} to ${ASSESSMENT_LIMITS.hint} characters.`);
    return { id, label, type, required: row?.required !== false, hint };
  });
  if (!deliverables.length) throw new AssessmentConfigError("Ask for at least one thing to hand in.");
  if (deliverables.length > ASSESSMENT_LIMITS.deliverables) throw new AssessmentConfigError(`Ask for at most ${ASSESSMENT_LIMITS.deliverables} things to hand in.`);
  if (!deliverables.some((item) => item.required)) throw new AssessmentConfigError("Make at least one hand-in item required.");

  const criteriaIds = new Set();
  const criteria = criteriaIn.map((row, index) => {
    const label = plain(row?.label);
    if (!label) throw new AssessmentConfigError(`Name scoring criterion ${index + 1}.`);
    if (label.length > ASSESSMENT_LIMITS.label) throw new AssessmentConfigError(`Keep scoring criterion ${index + 1} to ${ASSESSMENT_LIMITS.label} characters.`);
    let id = idFrom(row?.id || label, `criterion${index + 1}`);
    for (let n = 2; criteriaIds.has(id); n++) id = `${id.replace(/\d+$/, "")}${n}`;
    criteriaIds.add(id);
    return { id, label };
  });
  if (!criteria.length || criteria.length > ASSESSMENT_LIMITS.criteria) throw new AssessmentConfigError(`Score the assignment on 1 to ${ASSESSMENT_LIMITS.criteria} criteria.`);

  const checklist = checklistIn.map(plain).filter(Boolean);
  if (checklist.length > ASSESSMENT_LIMITS.checklist) throw new AssessmentConfigError(`Keep the self-check list to ${ASSESSMENT_LIMITS.checklist} items.`);
  if (checklist.some((item) => item.length > ASSESSMENT_LIMITS.item)) throw new AssessmentConfigError(`Keep each self-check item to ${ASSESSMENT_LIMITS.item} characters.`);
  return { deliverables, criteria, checklist };
}

const HAND_IN_PHRASES = { videoUrl: "a video walkthrough", liveUrl: "your live website", repoUrl: "your public GitHub repository" };
/**
 * "a video walkthrough, your live website and your public GitHub repository": the required items in
 * a sentence, for emails. The original items keep their original wording.
 */
export function handInSentence(deliverables = DEFAULT_DELIVERABLES) {
  const items = (deliverables.some((item) => item.required) ? deliverables.filter((item) => item.required) : deliverables)
    .map((item) => HAND_IN_PHRASES[item.id] && item.label === DEFAULT_DELIVERABLES.find((entry) => entry.id === item.id)?.label ? HAND_IN_PHRASES[item.id] : `your ${/^[A-Z][a-z]/.test(item.label) ? item.label.charAt(0).toLowerCase() + item.label.slice(1) : item.label}`);
  if (items.length < 2) return items.join("") || "your work";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
