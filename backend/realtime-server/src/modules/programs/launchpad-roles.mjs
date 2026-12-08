// The three non-engineering Olentra Launchpad roles from the internship recruitment plan:
// Business Development, Social Media & Creative Content, and SEO & Organic Growth.
// Seeded once as closed drafts (see `seed()` in programs.service.ts), so staff review, edit and
// publish them from the dashboard; nothing here is public until then. Dependency-free and shared.

/** Shared by all three: one month, part-time, free and unpaid. */
const TERMS = Object.freeze({ durationSpec: Object.freeze({ quantity: 1, unit: "months" }), schedules: Object.freeze(["part_time"]) });
const LABELS = Object.freeze({ workMode: "100% remote", schedule: "Flexible, part-time", certificate: "Free" });
const COMMITMENT = "Plan for 10 to 15 hours a week for one month. The hours are flexible, so you can fit them around classes or other work.";
const POLICIES = `## Good to know
- **Free program:** there is no application, registration, participation or certificate fee.
- **Unpaid internship:** there is no stipend, salary or other payment.
- **Time:** 10 to 15 hours a week for one month, on a flexible part-time schedule.
- **Tools:** the AI tools you need for the work are provided at no cost.
- **Mentorship:** you get professional guidance and regular feedback on your work.
- **Certificate:** a digitally verifiable internship certificate when you complete the program.
- **After the program:** completing it does not guarantee a permanent job.`;
const faq = (work, who, weeks) => [
  { id: "work", question: "What will I work on?", answer: work },
  { id: "who", question: "Who is this role for?", answer: who },
  { id: "weeks", question: "How are the four weeks organised?", answer: weeks },
  { id: "hours", question: "How much time does it take each week?", answer: COMMITMENT },
  { id: "paid", question: "Is this internship paid?", answer: "No. This is an unpaid, learning-focused internship, and it is completely free to join. You get real project experience, mentorship, feedback and a verifiable certificate on completion." },
];
const BASE_PREREQUISITES = [
  { icon: "laptop", title: "A computer and reliable internet", text: "A laptop or desktop you can use for daily work, with a stable connection for calls and online tools." },
  { icon: "calendar-check", title: "10 to 15 hours a week", text: "Steady availability for the full month, on a flexible part-time schedule." },
];
const AI_TOOLS = { icon: "lightbulb", title: "Willingness to learn AI tools", text: "You'll use tools such as ChatGPT, Claude and Gemini in your daily work." };

const BUSINESS_DEVELOPMENT = {
  id: "business-development",
  content: {
    name: "Business Development Intern",
    subtitle: "Business Development & Growth",
    summary: "Help Olentra grow through market research, lead generation and client outreach, and learn how a technology company finds and wins customers.",
    description: `You'll support company growth through market research, B2B lead generation, client acquisition and new business opportunities, working on supervised company initiatives with a mentor.

## Who can apply
- MBA, BBA, B.Com, B.Tech and other relevant backgrounds
- Students, recent graduates and freshers with strong communication skills
- Aspiring business development professionals, and anyone interested in entrepreneurship
- Professional experience is optional

## The four weeks
- **Week 1:** company onboarding, business fundamentals and AI tools
- **Week 2:** market research, lead generation and prospect identification
- **Week 3:** supervised outreach, client research and proposal development
- **Week 4:** business growth project, reporting and final assessment

## How your work is reviewed
Research quality, lead research accuracy, communication, professionalism, completing assignments, initiative and problem-solving, and how much you learn along the way. There are no compulsory sales or revenue targets.

${POLICIES}`,
    ctaLabel: "Apply now",
    accent: "#16a34a",
    art: "handshake-3d",
    labels: LABELS,
    benefits: [
      "Real-world business development experience",
      "Access to required AI tools",
      "Professional mentorship and performance feedback",
      "Startup ecosystem and practical industry exposure",
      "Stronger business communication skills",
      "Digitally verifiable internship certificate",
    ],
    paidBenefits: [],
    workAreas: [
      "Market research and industry analysis",
      "Competitor research",
      "B2B lead generation",
      "Identifying potential clients and business opportunities",
      "LinkedIn prospect research",
      "Professional email drafting",
      "Supporting client acquisition campaigns and client communication",
      "Preparing business proposals and presentations",
      "CRM and lead management",
      "Business growth and sales strategies",
      "AI-powered business research",
      "Business reporting and documentation",
      "Researching potential partnerships and emerging markets",
    ],
    skills: [
      "LinkedIn prospecting",
      "CRM platforms",
      "B2B sales fundamentals",
      "Email marketing and outreach",
      "Negotiation and business presentation skills",
      "Understanding of IT services",
      "Google Workspace and Google Sheets",
      "AI automation and research tools",
    ],
    prerequisites: [
      { icon: "messages-square", title: "Strong communication", text: "Good written and spoken English, and a professional tone with clients and teammates." },
      { icon: "line-chart", title: "Research and analysis", text: "You can dig into a market or a company and turn what you find into clear notes." },
      { icon: "briefcase", title: "Business fundamentals", text: "A basic understanding of how businesses sell, and a real interest in business development." },
      { icon: "rocket", title: "Proactive and self-motivated", text: "You take the first step, follow up and finish what you start." },
      AI_TOOLS,
      ...BASE_PREREQUISITES,
    ],
    faq: faq(
      "You'll research markets, competitors and potential clients, build lead lists, draft professional emails and proposals, and support supervised outreach and client acquisition campaigns. The month ends with a business growth project and report.",
      "Students, recent graduates and freshers from MBA, BBA, B.Com, B.Tech or other relevant backgrounds who communicate well and want to learn how technology companies win customers. Professional experience is optional.",
      "Week 1: onboarding, business fundamentals and AI tools. Week 2: market research, lead generation and finding prospects. Week 3: supervised outreach, client research and proposals. Week 4: a business growth project, reporting and a final assessment.",
    ),
    seo: {
      title: "Business Development Intern | Olentra Launchpad",
      description: "A free, remote, one-month Business Development internship at Olentra: market research, B2B lead generation, outreach and mentorship.",
      keywords: ["Business Development Intern", "Olentra Launchpad", "remote internship India", "B2B lead generation internship", "MBA internship"],
      applicantCountries: ["India"],
    },
    form: { linkedin: "required", github: "hidden", videoUrl: "optional" },
    screening: {
      focus: "Prioritise communication, initiative and research skills, and genuine interest in business development. Professional experience is not required. Look for clear written English, any research, sales, outreach, college event or entrepreneurship activity, and an understanding of business fundamentals. MBA, BBA, B.Com, B.Tech and other relevant backgrounds are all welcome; do not rank by degree alone.",
    },
  },
};

const SOCIAL_MEDIA = {
  id: "social-media-creative-content",
  content: {
    name: "Social Media & Creative Content Intern",
    subtitle: "Marketing & Creative Media",
    summary: "Create videos, graphics and social media content that grow Olentra's digital presence, and build a portfolio of real campaign work.",
    description: `You'll strengthen the company's digital presence through creative content, video production, branding and social media marketing, working on supervised company campaigns with a mentor.

## Who can apply
- Candidates from any educational background
- Students, recent graduates and freshers who can show creative skills
- Aspiring video editors, designers, content creators and digital marketers
- Professional experience is optional, but please share existing creative work, personal projects or a portfolio

## The four weeks
- **Week 1:** brand guidelines, creative fundamentals and AI tools
- **Week 2:** graphic design, video editing and content creation
- **Week 3:** supervised social media campaigns and content publishing
- **Week 4:** creative portfolio, content analytics and final assessment

## How your work is reviewed
Content quality, creativity and originality, video editing and design skills, brand consistency, completing assignments, initiative and creative thinking, and how much you learn along the way. Quality matters more than volume; there are no excessive content targets.

${POLICIES}`,
    ctaLabel: "Apply now",
    accent: "#db2777",
    art: "megaphone-3d",
    labels: LABELS,
    benefits: [
      "Real-world creative and marketing experience",
      "Access to required AI and creative tools",
      "Professional mentorship and performance feedback",
      "Startup ecosystem exposure",
      "A professional portfolio of your work",
      "The chance to work on company campaigns",
      "Digitally verifiable internship certificate",
    ],
    paidBenefits: [],
    workAreas: [
      "Video editing and post-production",
      "Instagram Reels and YouTube Shorts",
      "Promotional and product videos",
      "Graphic design: posters, banners and thumbnails",
      "Social media content creation",
      "Content writing and copywriting",
      "Social media account management",
      "Content planning and scheduling",
      "Brand identity, storytelling and brand consistency",
      "Social media trend and competitor content research",
      "Audience engagement strategies",
      "Content performance analysis",
      "AI-powered image and video generation",
      "Creative marketing campaigns and new creative formats",
    ],
    skills: [
      "Canva or Figma",
      "DaVinci Resolve or Adobe Premiere Pro",
      "Adobe After Effects or Photoshop",
      "Motion graphics",
      "AI image and video generation",
      "Social media analytics",
      "Meta Business Suite and YouTube Studio",
      "Digital marketing fundamentals",
    ],
    prerequisites: [
      { icon: "lightbulb", title: "Creative thinking", text: "Strong ideas, visual storytelling and a real interest in content creation." },
      { icon: "presentation", title: "Basic video editing or graphic design", text: "You can already edit a short video or design a clean graphic in any tool." },
      { icon: "megaphone", title: "Know your platforms", text: "An understanding of Instagram, YouTube and LinkedIn, and what works on each." },
      { icon: "book-open", title: "Basic content writing", text: "You can write a clear caption or short script in good English." },
      { icon: "target", title: "Attention to detail", text: "Clean edits, correct spelling and consistent branding." },
      AI_TOOLS,
      ...BASE_PREREQUISITES,
    ],
    faq: faq(
      "You'll edit videos, make Reels and Shorts, design posters, banners and thumbnails, write captions and copy, plan and schedule content, and help run supervised social media campaigns. The month ends with a creative portfolio and a look at how your content performed.",
      "Students, recent graduates and freshers from any background who can show creative skills: aspiring video editors, designers, content creators and digital marketers. Professional experience is optional, but we ask for a link to your existing work.",
      "Week 1: brand guidelines, creative fundamentals and AI tools. Week 2: graphic design, video editing and content creation. Week 3: supervised social media campaigns and publishing. Week 4: your creative portfolio, content analytics and a final assessment.",
    ),
    seo: {
      title: "Social Media & Creative Content Intern | Olentra Launchpad",
      description: "A free, remote, one-month internship in social media, video editing and graphic design at Olentra. Build a real portfolio with mentorship.",
      keywords: ["Social Media Intern", "Creative Content Intern", "video editing internship", "graphic design internship", "Olentra Launchpad", "remote internship India"],
      applicantCountries: ["India"],
    },
    form: { linkedin: "optional", github: "required", githubLabel: "Portfolio or work samples", videoUrl: "optional" },
    screening: {
      focus: "Prioritise demonstrable creative skill and existing work samples over qualifications. Any educational background is welcome and professional experience is not required. Look for a portfolio, personal projects, video edits, designs or social media pages the candidate has made, plus an understanding of social media platforms, visual storytelling, basic content writing and attention to detail. A resume with no evidence of creative work is a weak match.",
    },
  },
};

const SEO = {
  id: "seo-organic-growth",
  content: {
    name: "SEO & Organic Growth Intern",
    subtitle: "SEO & Organic Growth",
    summary: "Improve search visibility, organic traffic and AI search presence on a live company website, with hands-on audits, keyword research and technical SEO.",
    description: `You'll help improve search engine visibility, organic traffic, website performance and AI search visibility, working on a live company website with a mentor.

## Who can apply
- Candidates from any educational background
- Students, recent graduates and freshers who can show SEO knowledge
- Aspiring SEO professionals, and anyone interested in organic growth
- Professional experience is optional, **but SEO knowledge is required**: personal websites, blogs, courses or independent SEO projects all count

## The four weeks
- **Week 1:** website audit, SEO analysis and competitor research
- **Week 2:** keyword research, on-page SEO and content strategy
- **Week 3:** technical SEO, indexing and supervised optimization
- **Week 4:** organic growth strategy, SEO reporting and final assessment

## How your work is reviewed
SEO audit quality, keyword research quality, technical SEO understanding, the quality of your optimization recommendations, completing assignments, analytical and problem-solving skills, and how much you learn along the way. Nobody is asked to guarantee rankings or traffic.

${POLICIES}`,
    ctaLabel: "Apply now",
    accent: "#d97706",
    art: "search-3d",
    labels: LABELS,
    benefits: [
      "Real-world SEO and organic growth experience",
      "Access to required AI and SEO tools",
      "Professional mentorship and performance feedback",
      "Startup ecosystem exposure",
      "An SEO case study for your portfolio",
      "The chance to work on a live company website",
      "Digitally verifiable internship certificate",
    ],
    paidBenefits: [],
    workAreas: [
      "Comprehensive website SEO audits",
      "Keyword research and analysis",
      "On-page, off-page and technical SEO",
      "Competitor SEO analysis",
      "Organic traffic growth strategies",
      "Google Search Console and Google Analytics analysis",
      "Website indexing and crawlability",
      "Meta titles and descriptions",
      "Internal linking optimization",
      "Structured data and schema markup",
      "Core Web Vitals and website performance",
      "Ethical backlink-building strategies",
      "Local SEO, where applicable",
      "Generative Engine Optimization (GEO) and Answer Engine Optimization (AEO)",
      "SEO reporting",
    ],
    skills: [
      "Google Search Console and Google Analytics 4",
      "Ahrefs or Semrush",
      "Screaming Frog SEO Spider and Lighthouse",
      "Google PageSpeed Insights, Keyword Planner and Trends",
      "HTML, CSS and JavaScript fundamentals",
      "Next.js and JavaScript SEO",
      "Structured data and schema markup",
      "AI search optimization and GEO",
    ],
    prerequisites: [
      { icon: "graduation-cap", title: "Strong SEO fundamentals", text: "You understand how search engines crawl, index and rank pages. This is required." },
      { icon: "target", title: "Keyword research", text: "You can find and choose keywords, and explain why." },
      { icon: "code", title: "On-page, off-page and technical SEO", text: "Working knowledge of all three, from titles and links to crawlability." },
      { icon: "line-chart", title: "Analytical thinking", text: "You can read data, spot a problem and suggest a fix." },
      { icon: "shield-check", title: "Ethical SEO", text: "You know which practices are safe and which put a site at risk." },
      ...BASE_PREREQUISITES,
    ],
    faq: faq(
      "You'll audit a live company website, research keywords and competitors, improve on-page and technical SEO, work with Google Search Console and Analytics, and look at AI search visibility. The month ends with an organic growth strategy and an SEO report.",
      "Students, recent graduates and freshers from any background who already know SEO fundamentals, for example from a personal website, a blog, a course or your own SEO projects. Professional experience is optional; SEO knowledge is required.",
      "Week 1: website audit, SEO analysis and competitor research. Week 2: keyword research, on-page SEO and content strategy. Week 3: technical SEO, indexing and supervised optimization. Week 4: an organic growth strategy, SEO reporting and a final assessment.",
    ),
    seo: {
      title: "SEO & Organic Growth Intern | Olentra Launchpad",
      description: "A free, remote, one-month SEO internship at Olentra: audits, keyword research, technical SEO and AI search on a live website.",
      keywords: ["SEO Intern", "SEO internship", "Organic Growth Intern", "technical SEO internship", "Olentra Launchpad", "remote internship India"],
      applicantCountries: ["India"],
    },
    form: { linkedin: "required", github: "optional", githubLabel: "Website, blog or SEO work sample", videoUrl: "optional" },
    screening: {
      focus: "Prioritise strong SEO knowledge and genuine interest in organic growth over academic qualifications. Any educational background is welcome and professional experience is not required, but SEO fundamentals are mandatory. Look for evidence of practical SEO: personal websites, blogs, courses, certifications or independent projects; keyword research; on-page, off-page and technical SEO; Search Console or Analytics; awareness of ethical practices. A resume with no sign of SEO knowledge is a weak match.",
    },
  },
};

/** Marks the one-time import as done, so a role deleted later is not re-created on the next boot. */
export const LAUNCHPAD_SEED_ID = "seed:launchpad-roles-v1";

const ROLES = [BUSINESS_DEVELOPMENT, SOCIAL_MEDIA, SEO];

/** Deep, mutable copies: `{ id, content, terms }` for each role, in card order. */
export const launchpadRoles = () => JSON.parse(JSON.stringify(ROLES.map(role => ({ ...role, terms: TERMS }))));
