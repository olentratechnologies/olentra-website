// Internship role content: the public text, lists and images for one role (a "program").
// Shared by the realtime service (validation) and the website/dashboard (editing, rendering),
// so keep it dependency-free and free of server-only imports.

export const ROLE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ROLE_SLUG_MIN = 3;
export const ROLE_SLUG_MAX = 60;
export const MAX_ROLES = 50;
/** Words a role URL may not use, because they name pages or are likely to in future. */
export const RESERVED_ROLE_SLUGS = ["admin", "api", "apply", "assignment", "assignments", "careers", "dashboard", "edit", "intern", "login", "new", "portal", "preview", "register", "roles", "verify"];

/**
 * A role's artwork. The `-3d` names are 3D glass pictures made for the internship roles (files in
 * the website's `public/images/intern/roles/`); `book` and `trophy` are the two large 3D
 * illustrations on the careers page art sheet; every other name is drawn as an icon on a glass tile
 * in the role's colour, sharp at any size.
 */
export const ROLE_PICTURES = ["laptop-3d", "handshake-3d", "megaphone-3d", "search-3d"];
export const ROLE_ILLUSTRATIONS = ["book", "trophy"];
export const ROLE_ART = [...ROLE_PICTURES, ...ROLE_ILLUSTRATIONS, "code", "handshake", "megaphone", "search", "chart", "growth", "palette", "camera", "briefcase", "bulb", "rocket", "star", "chip", "plane", "diamond"];
/** Icons a prerequisite can show (lucide icon names). */
export const PREREQUISITE_ICONS = ["laptop", "wifi", "calendar-check", "messages-square", "rocket", "graduation-cap", "briefcase", "phone", "languages", "target", "users", "clock", "handshake", "presentation", "line-chart", "lightbulb", "shield-check", "book-open", "code", "megaphone"];
/** Application form fields a role can require, make optional or hide. Name, email and resume are always required. */
export const ROLE_FORM_FIELDS = [
  { id: "linkedin", label: "LinkedIn profile" },
  { id: "github", label: "GitHub or portfolio link" },
  { id: "videoUrl", label: "Introduction video" },
];
export const ROLE_FORM_MODES = ["required", "optional", "hidden"];
export const DEFAULT_ACCENT = "#2583ff";

export const ROLE_LIMITS = {
  name: 80, subtitle: 80, summary: 280, description: 20000, ctaLabel: 40, coverAlt: 200, label: 60,
  formLabel: 60, listItems: 20, listItem: 160, prerequisites: 12, prerequisiteTitle: 80, prerequisiteText: 240,
  faq: 30, question: 200, answer: 2000, gallery: 24, caption: 200,
  seoTitle: 70, seoDescription: 160, keywords: 15, keyword: 40, countries: 10, country: 56, mediaId: 80, bytes: 200_000, screeningFocus: 1000,
};

export class RoleContentError extends Error {
  constructor(message, field) { super(message); this.name = "RoleContentError"; this.field = field; }
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const INLINE_CONTROL = /[\u0000-\u001f\u007f]/g;
const plain = value => typeof value === "string" ? value.replace(INLINE_CONTROL, " ").replace(/\s+/g, " ").trim() : "";
const block = value => typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(CONTROL, "").trim() : "";
const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};

function limited(value, max, field, label, { required = false, multiline = false } = {}) {
  const text = multiline ? block(value) : plain(value);
  if (required && !text) throw new RoleContentError(`Enter ${label}.`, field);
  if (text.length > max) throw new RoleContentError(`Keep ${label} to ${max.toLocaleString("en-US")} characters.`, field);
  return text;
}
function list(value, field, label, { items = ROLE_LIMITS.listItems, item = ROLE_LIMITS.listItem } = {}) {
  const rows = (Array.isArray(value) ? value : []).map(plain).filter(Boolean);
  if (rows.length > items) throw new RoleContentError(`Keep ${label} to ${items} items.`, field);
  rows.forEach((row, index) => { if (row.length > item) throw new RoleContentError(`Keep each of ${label} to ${item} characters (item ${index + 1}).`, `${field}.${index}`); });
  return rows;
}
const mediaRef = (value, field) => {
  const text = plain(value);
  if (text && (text.length > ROLE_LIMITS.mediaId || !/^[A-Za-z0-9_-]+$/.test(text))) throw new RoleContentError("Choose an image from the media library.", field);
  return text;
};
const slugPart = value => plain(value).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** A URL slug from a role name, e.g. "Sales Executive Intern" → "sales-executive-intern". */
export function slugifyRole(name) {
  return slugPart(name).slice(0, ROLE_SLUG_MAX).replace(/-+$/, "");
}
/** Why a slug can't be used, or null when it can. */
export function roleSlugProblem(slug) {
  if (typeof slug !== "string" || slug.length < ROLE_SLUG_MIN || slug.length > ROLE_SLUG_MAX) return `Use a web address of ${ROLE_SLUG_MIN} to ${ROLE_SLUG_MAX} characters.`;
  if (!ROLE_SLUG_PATTERN.test(slug)) return "Use lowercase letters, numbers and single hyphens in the web address.";
  if (RESERVED_ROLE_SLUGS.includes(slug)) return `“${slug}” is reserved. Choose another web address.`;
  return null;
}

/**
 * Where applicants to a remote role may live. Google Jobs needs at least one country for a remote
 * listing, and the role page shows the same list, so an empty list falls back to the default.
 */
export const DEFAULT_APPLICANT_COUNTRIES = ["India"];
function applicantCountries(value) {
  const rows = [...new Set(list(value ?? DEFAULT_APPLICANT_COUNTRIES, "seo.applicantCountries", "the countries", { items: ROLE_LIMITS.countries, item: ROLE_LIMITS.country }))];
  if (rows.some(row => !/^[\p{L}][\p{L} .,'()&-]*$/u.test(row))) throw new RoleContentError("Write each country by its name, such as India.", "seo.applicantCountries");
  return rows.length ? rows : [...DEFAULT_APPLICANT_COUNTRIES];
}

/** A new role's starting content. */
export function emptyRoleContent(name = "") {
  return {
    name: plain(name), subtitle: "Internship program", summary: "", description: "", ctaLabel: "Apply now", accent: DEFAULT_ACCENT, art: "book",
    coverImageId: "", coverAlt: "", labels: { workMode: "100% remote", schedule: "Part-time/full-time", certificate: "Free" },
    benefits: [], paidBenefits: [], workAreas: [], skills: [], prerequisites: [], faq: [], gallery: [],
    seo: { title: "", description: "", keywords: [], ogImageId: "", applicantCountries: [...DEFAULT_APPLICANT_COUNTRIES] },
    form: { linkedin: "required", github: "optional", videoUrl: "optional" },
    screening: { focus: "" },
  };
}

/**
 * Cleans and checks role content. Unknown keys are dropped, text is trimmed and
 * empty list rows removed. Throws RoleContentError (with `field`) on the first problem.
 */
export function normalizeRoleContent(input) {
  const source = object(input);
  const labels = object(source.labels), seo = object(source.seo), form = object(source.form), screening = object(source.screening);
  const accent = plain(source.accent) || DEFAULT_ACCENT;
  if (!/^#[0-9a-fA-F]{6}$/.test(accent)) throw new RoleContentError("Choose an accent colour such as #2583ff.", "accent");
  const art = plain(source.art);
  if (art && !ROLE_ART.includes(art)) throw new RoleContentError("Choose one of the available illustrations.", "art");

  const prerequisites = (Array.isArray(source.prerequisites) ? source.prerequisites : []).map(object)
    .filter(row => plain(row.title) || plain(row.text));
  if (prerequisites.length > ROLE_LIMITS.prerequisites) throw new RoleContentError(`Keep prerequisites to ${ROLE_LIMITS.prerequisites} items.`, "prerequisites");

  const faqRows = (Array.isArray(source.faq) ? source.faq : []).map(object).filter(row => plain(row.question) || block(row.answer));
  if (faqRows.length > ROLE_LIMITS.faq) throw new RoleContentError(`Keep the FAQ to ${ROLE_LIMITS.faq} questions.`, "faq");
  const faqIds = new Set();
  const faq = faqRows.map((row, index) => {
    const question = limited(row.question, ROLE_LIMITS.question, `faq.${index}.question`, `question ${index + 1}`, { required: true });
    const answer = limited(row.answer, ROLE_LIMITS.answer, `faq.${index}.answer`, `the answer to question ${index + 1}`, { required: true, multiline: true });
    let id = slugPart(row.id).slice(0, 60) || slugPart(question).slice(0, 60) || `question-${index + 1}`;
    for (let n = 2; faqIds.has(id); n++) id = `${id.replace(/-\d+$/, "")}-${n}`;
    faqIds.add(id);
    return { id, question, answer };
  });

  const galleryRows = (Array.isArray(source.gallery) ? source.gallery : []).map(object).filter(row => plain(row.mediaId));
  if (galleryRows.length > ROLE_LIMITS.gallery) throw new RoleContentError(`Keep the gallery to ${ROLE_LIMITS.gallery} images.`, "gallery");

  /** @type {Record<string, string>} */
  const formModes = {};
  for (const { id, label } of ROLE_FORM_FIELDS) {
    const mode = plain(form[id]) || "optional";
    if (!ROLE_FORM_MODES.includes(mode)) throw new RoleContentError(`Choose whether ${label} is required, optional or hidden.`, `form.${id}`);
    formModes[id] = mode;
  }
  // A role can rename the "GitHub or portfolio" link field, e.g. "Portfolio or work samples".
  const githubLabel = limited(form.githubLabel, ROLE_LIMITS.formLabel, "form.githubLabel", "the link field's name");
  if (githubLabel) formModes.githubLabel = githubLabel;

  const content = {
    name: limited(source.name, ROLE_LIMITS.name, "name", "the role name", { required: true }),
    subtitle: limited(source.subtitle, ROLE_LIMITS.subtitle, "subtitle", "the subtitle"),
    summary: limited(source.summary, ROLE_LIMITS.summary, "summary", "the summary"),
    description: limited(source.description, ROLE_LIMITS.description, "description", "the description", { multiline: true }),
    ctaLabel: limited(source.ctaLabel, ROLE_LIMITS.ctaLabel, "ctaLabel", "the button label") || "Apply now",
    accent: accent.toLowerCase(),
    art,
    coverImageId: mediaRef(source.coverImageId, "coverImageId"),
    coverAlt: limited(source.coverAlt, ROLE_LIMITS.coverAlt, "coverAlt", "the cover image description"),
    labels: {
      workMode: limited(labels.workMode, ROLE_LIMITS.label, "labels.workMode", "the work mode"),
      schedule: limited(labels.schedule, ROLE_LIMITS.label, "labels.schedule", "the schedule"),
      certificate: limited(labels.certificate, ROLE_LIMITS.label, "labels.certificate", "the certificate label"),
    },
    benefits: list(source.benefits, "benefits", "the benefits"),
    paidBenefits: list(source.paidBenefits, "paidBenefits", "the paid benefits"),
    workAreas: list(source.workAreas, "workAreas", "what interns work on"),
    skills: list(source.skills, "skills", "the helpful skills"),
    prerequisites: prerequisites.map((row, index) => {
      const icon = plain(row.icon) || "rocket";
      if (!PREREQUISITE_ICONS.includes(icon)) throw new RoleContentError("Choose one of the available icons.", `prerequisites.${index}.icon`);
      return {
        icon,
        title: limited(row.title, ROLE_LIMITS.prerequisiteTitle, `prerequisites.${index}.title`, `the title of prerequisite ${index + 1}`, { required: true }),
        text: limited(row.text, ROLE_LIMITS.prerequisiteText, `prerequisites.${index}.text`, `the text of prerequisite ${index + 1}`),
      };
    }),
    faq,
    gallery: galleryRows.map((row, index) => ({
      mediaId: mediaRef(row.mediaId, `gallery.${index}.mediaId`),
      alt: limited(row.alt, ROLE_LIMITS.coverAlt, `gallery.${index}.alt`, `a description of gallery image ${index + 1}`, { required: true }),
      caption: limited(row.caption, ROLE_LIMITS.caption, `gallery.${index}.caption`, `the caption of gallery image ${index + 1}`),
    })),
    seo: {
      title: limited(seo.title, ROLE_LIMITS.seoTitle, "seo.title", "the search title"),
      description: limited(seo.description, ROLE_LIMITS.seoDescription, "seo.description", "the search description"),
      keywords: list(seo.keywords, "seo.keywords", "the keywords", { items: ROLE_LIMITS.keywords, item: ROLE_LIMITS.keyword }),
      ogImageId: mediaRef(seo.ogImageId, "seo.ogImageId"),
      applicantCountries: applicantCountries(seo.applicantCountries),
    },
    form: formModes,
    // Notes for the AI resume screening: what the team looks for in this role.
    screening: { focus: limited(screening.focus, ROLE_LIMITS.screeningFocus, "screening.focus", "the screening notes", { multiline: true }) },
  };
  if (JSON.stringify(content).length > ROLE_LIMITS.bytes) throw new RoleContentError("This role has too much content. Shorten the description or lists.", "description");
  return content;
}

/** Extra checks before content goes public: everything a visitor needs is filled in. */
export function rolePublishProblem(content) {
  if (!content?.summary) return { field: "summary", message: "Write a short summary before publishing." };
  if (content.coverImageId && !content.coverAlt) return { field: "coverAlt", message: "Describe the cover image for people using screen readers." };
  if (!content.art && !content.coverImageId) return { field: "art", message: "Choose an illustration or a cover image." };
  return null;
}

/** Top-level fields that differ between two versions of content (for the audit log and "unpublished changes"). */
export function changedRoleFields(before, after) {
  const keys = new Set([...Object.keys(object(before)), ...Object.keys(object(after))]);
  return [...keys].filter(key => JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after?.[key] ?? null)).sort();
}

/** Every media library image a role's content uses (cover, search image and gallery). */
export function roleMediaRefs(content) {
  if (!content || typeof content !== "object") return [];
  const ids = [content.coverImageId, content.seo?.ogImageId, ...(Array.isArray(content.gallery) ? content.gallery.map(row => row?.mediaId) : [])];
  return [...new Set(ids.filter(id => typeof id === "string" && id))];
}
