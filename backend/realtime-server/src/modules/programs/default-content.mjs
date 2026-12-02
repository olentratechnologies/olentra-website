// The Software Engineer Intern role's content as it appeared on the careers page before roles
// became editable. Seeded once into the database, and used by the website as a fallback while
// the role catalog can't be reached, so the page never goes blank. Dependency-free and shared.
import { INTERN_HELPFUL_SKILLS, INTERN_WORK_AREAS } from "./opportunities.mjs";

export const DEFAULT_ROLE_ID = "software-engineer";

export const SOFTWARE_ENGINEER_CONTENT = Object.freeze({
  name: "Software Engineer Intern",
  subtitle: "Internship program",
  summary: "Build production-minded software and AI-powered products through hands-on engineering, mentorship, and real-world projects.",
  description: "",
  ctaLabel: "Apply now",
  accent: "#2583ff",
  art: "laptop-3d",
  coverImageId: "",
  coverAlt: "",
  labels: { workMode: "100% remote", schedule: "Part-time/full-time", certificate: "Free" },
  benefits: [
    "Gain practical project experience",
    "Receive mentorship and project feedback",
    "Learn from experienced professionals",
    "Build practical software engineering skills",
    "Access to AI tools, including Claude, Codex, and Gemini",
  ],
  paidBenefits: [
    "Earn a monthly stipend",
    "Contribute to live company projects",
    "Collaborate with the development team",
    "Access premium AI and development tools",
  ],
  workAreas: [...INTERN_WORK_AREAS],
  skills: [...INTERN_HELPFUL_SKILLS],
  prerequisites: [
    { icon: "laptop", title: "Access to a computer", text: "A laptop or desktop computer you can use for development and daily work." },
    { icon: "wifi", title: "Reliable internet", text: "A stable connection for remote collaboration, video calls and online tools." },
    { icon: "calendar-check", title: "Program commitment", text: "Consistent availability throughout the program, aligned with your selected schedule." },
    { icon: "messages-square", title: "Clear communication", text: "Good written and spoken English for working with a remote team." },
    { icon: "rocket", title: "Drive to learn", text: "Willingness to learn, take ownership, and meet deadlines." },
  ],
  faq: [
    {
      id: "work",
      question: "What will I work on?",
      answer: "You will build software products across frontend and backend development, integrate AI APIs and language models, and explore agents, chatbots and workflow automation. Projects use tools such as Claude, Codex and Gemini, with mentor guidance and practical work for your portfolio.",
    },
  ],
  gallery: [],
  seo: {
    title: "Software Engineer Intern",
    description: "Learn, build, and grow with Olentra Technologies. Explore our Software Engineer Intern program, mentorship, and real-world projects.",
    keywords: ["Olentra internships", "Software Engineer Intern", "technology internship"],
    ogImageId: "",
    applicantCountries: ["India"],
  },
  form: { linkedin: "required", github: "optional", videoUrl: "optional" },
  screening: { focus: "" },
});

/** A deep, mutable copy of the default content. */
export const softwareEngineerContent = () => JSON.parse(JSON.stringify(SOFTWARE_ENGINEER_CONTENT));
