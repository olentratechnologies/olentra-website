// The careers page's own text (everything that isn't a role): hero, the heading above the role
// cards, "Why choose Olentra", prerequisites, the general FAQ and the contact email. Drafted and published like a role.
// Shared by the realtime service (validation) and the website/dashboard, so keep it dependency-free.
import { PREREQUISITE_ICONS } from "./role-content.mjs";

/** Small illustrations available for "Why choose Olentra" items (from the careers sprite sheet). */
export const WHY_ART = ["benefitRocket", "benefitUsers", "chip", "growth", "bulb", "star", "trophy", "rocket", "plane", "diamond"];
/**
 * General FAQ entries staff can reword, remove or add to. Questions whose answers come from live
 * data (duration, stipend, fee, deadline, what interns work on, how to apply, applying twice)
 * stay automatic.
 */
export const AUTOMATIC_FAQ_IDS = ["duration", "stipend", "fee", "work", "apply", "deadline", "multiple"];

export const DEFAULT_CAREERS_CONTENT = Object.freeze({
  hero: {
    eyebrow: "Olentra Launchpad",
    title: "Internship",
    titleAccent: "Program",
    tagline: "Learn. Build. Grow.",
    description: "Join Olentra Technologies and kickstart your career through practical experience, mentorship, and real-world projects.",
    workMode: "100% remote",
    schedule: "Part-time/full-time",
    imageId: "",
    imageAlt: "",
  },
  // Shown above the role cards once the page lists more than one role.
  roles: {
    eyebrow: "Open roles",
    title: "Our internship roles",
    intro: "Choose the path that fits your journey.",
  },
  why: {
    title: "Why choose Olentra?",
    intro: "Build practical skills with projects, mentorship, and collaboration.",
    items: [
      { art: "benefitRocket", line1: "Real-world", line2: "projects" },
      { art: "benefitUsers", line1: "Expert", line2: "mentorship" },
      { art: "chip", line1: "AI-powered", line2: "tools" },
      { art: "growth", line1: "Career", line2: "development" },
    ],
  },
  prerequisites: {
    eyebrow: "Prerequisites",
    title: "What you need to get started",
    intro: "No prior industry experience is required. We value curiosity, solid fundamentals in your chosen role, and consistent follow-through.",
    items: [
      { icon: "laptop", title: "Access to a computer", text: "A laptop or desktop computer you can use for daily work." },
      { icon: "wifi", title: "Reliable internet", text: "A stable connection for remote collaboration, video calls and online tools." },
      { icon: "calendar-check", title: "Program commitment", text: "Consistent availability throughout the program, aligned with your selected schedule." },
      { icon: "messages-square", title: "Clear communication", text: "Good written and spoken English for working with a remote team." },
      { icon: "rocket", title: "Drive to learn", text: "Willingness to learn, take ownership, and meet deadlines." },
    ],
  },
  faq: {
    items: [
      { id: "remote", question: "Is the internship remote?", answer: "Yes. Every Olentra internship is fully remote, so you can join from anywhere with a laptop and a reliable internet connection." },
      { id: "schedule", question: "What scheduling options are available?", answer: "The program offers part-time and full-time options to accommodate academic and professional commitments; some roles offer only one. Select a schedule that allows you to participate consistently throughout the program." },
      { id: "eligibility", question: "Who can apply, and what are the prerequisites?", answer: "Students, recent graduates and early-career learners can apply. Prior industry experience is not required. You need your own laptop, a reliable internet connection, availability for the full program and good communication skills. Each role lists its own prerequisites and helpful skills on its card and page." },
      { id: "certificate", question: "Will I receive a certificate?", answer: "Yes. Interns who complete the program receive a free certificate with a unique number, which anyone, including future employers, can verify on the Olentra website." },
      { id: "process", question: "What happens after I apply?", answer: "You receive an email with a secure link to your candidate portal, where you can follow your application at every stage. Our team checks eligibility and assesses your fundamentals for the role you chose, your experience, problem-solving and interest in the work. There is no interview. Selected candidates receive an offer, followed by onboarding." },
    ],
  },
  contactEmail: "intern.support@olentratechnologies.com",
});
export const defaultCareersContent = () => JSON.parse(JSON.stringify(DEFAULT_CAREERS_CONTENT));

export class CareersContentError extends Error {
  constructor(message, field) { super(message); this.name = "CareersContentError"; this.field = field; }
}
const plain = (value) => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "");
const block = (value) => (typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim() : "");
const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
function text(value, max, field, label, { required = false, multiline = false } = {}) {
  const result = multiline ? block(value) : plain(value);
  if (required && !result) throw new CareersContentError(`Enter ${label}.`, field);
  if (result.length > max) throw new CareersContentError(`Keep ${label} to ${max.toLocaleString("en-US")} characters.`, field);
  return result;
}
const slug = (value) => plain(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** Cleans and checks the careers page content; missing sections fall back to today's text. */
export function normalizeCareersContent(input) {
  const source = object(input), defaults = DEFAULT_CAREERS_CONTENT;
  const hero = object(source.hero ?? defaults.hero), roles = object(source.roles ?? defaults.roles), why = object(source.why ?? defaults.why), pre = object(source.prerequisites ?? defaults.prerequisites), faq = object(source.faq ?? defaults.faq);
  const imageId = plain(hero.imageId);
  if (imageId && !/^[A-Za-z0-9_-]{1,80}$/.test(imageId)) throw new CareersContentError("Choose an image from the media library.", "hero.imageId");

  const whyItems = (Array.isArray(why.items) ? why.items : []).map(object).filter((row) => plain(row.line1) || plain(row.line2));
  if (whyItems.length > 6) throw new CareersContentError("Keep “Why choose Olentra” to 6 items.", "why.items");
  const preItems = (Array.isArray(pre.items) ? pre.items : []).map(object).filter((row) => plain(row.title) || plain(row.text));
  if (preItems.length > 12) throw new CareersContentError("Keep prerequisites to 12 items.", "prerequisites.items");
  const faqItems = (Array.isArray(faq.items) ? faq.items : []).map(object).filter((row) => plain(row.question) || block(row.answer));
  if (faqItems.length > 30) throw new CareersContentError("Keep the FAQ to 30 questions.", "faq.items");
  const faqIds = new Set(AUTOMATIC_FAQ_IDS);

  const content = {
    hero: {
      eyebrow: text(hero.eyebrow, 60, "hero.eyebrow", "the label above the title"),
      title: text(hero.title, 60, "hero.title", "the title", { required: true }),
      titleAccent: text(hero.titleAccent, 40, "hero.titleAccent", "the highlighted word"),
      tagline: text(hero.tagline, 80, "hero.tagline", "the tagline"),
      description: text(hero.description, 400, "hero.description", "the description"),
      workMode: text(hero.workMode, 60, "hero.workMode", "the work mode"),
      schedule: text(hero.schedule, 60, "hero.schedule", "the schedule"),
      imageId,
      imageAlt: text(hero.imageAlt, 200, "hero.imageAlt", "the image description"),
    },
    roles: {
      eyebrow: text(roles.eyebrow, 60, "roles.eyebrow", "the label above the roles title"),
      title: text(roles.title, 100, "roles.title", "the roles title"),
      intro: text(roles.intro, 300, "roles.intro", "the roles introduction"),
    },
    why: {
      title: text(why.title, 80, "why.title", "the section title"),
      intro: text(why.intro, 200, "why.intro", "the section introduction"),
      items: whyItems.map((row, index) => {
        const art = plain(row.art) || "star";
        if (!WHY_ART.includes(art)) throw new CareersContentError("Choose one of the available illustrations.", `why.items.${index}.art`);
        return { art, line1: text(row.line1, 30, `why.items.${index}.line1`, `line 1 of item ${index + 1}`, { required: true }), line2: text(row.line2, 30, `why.items.${index}.line2`, `line 2 of item ${index + 1}`) };
      }),
    },
    prerequisites: {
      eyebrow: text(pre.eyebrow, 60, "prerequisites.eyebrow", "the label above the title"),
      title: text(pre.title, 100, "prerequisites.title", "the section title"),
      intro: text(pre.intro, 300, "prerequisites.intro", "the section introduction"),
      items: preItems.map((row, index) => {
        const icon = plain(row.icon) || "rocket";
        if (!PREREQUISITE_ICONS.includes(icon)) throw new CareersContentError("Choose one of the available icons.", `prerequisites.items.${index}.icon`);
        return { icon, title: text(row.title, 80, `prerequisites.items.${index}.title`, `the title of prerequisite ${index + 1}`, { required: true }), text: text(row.text, 240, `prerequisites.items.${index}.text`, `the text of prerequisite ${index + 1}`) };
      }),
    },
    faq: {
      items: faqItems.map((row, index) => {
        const question = text(row.question, 200, `faq.items.${index}.question`, `question ${index + 1}`, { required: true });
        const answer = text(row.answer, 2000, `faq.items.${index}.answer`, `the answer to question ${index + 1}`, { required: true, multiline: true });
        let id = slug(row.id) || slug(question) || `question-${index + 1}`;
        // Questions answered automatically can't be taken over by a typed answer.
        for (let n = 2; faqIds.has(id); n++) id = `${id.replace(/-\d+$/, "")}-${n}`;
        faqIds.add(id);
        return { id, question, answer };
      }),
    },
    contactEmail: (() => {
      const email = plain(source.contactEmail ?? defaults.contactEmail).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) throw new CareersContentError("Enter a valid contact email.", "contactEmail");
      return email;
    })(),
  };
  return content;
}

/** Media library images the careers page uses. */
export const careersMediaRefs = (content) => [content?.hero?.imageId].filter((id) => typeof id === "string" && id);
