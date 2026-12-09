/**
 * Research categories for on-demand project requests (docs/agent-portal-connection.md). A
 * connection is one Paperclip company (one internship program's agents); each category is one of
 * its lead agents. Staff pick a category for an intern's role when they request a project.
 *
 * This list is only the first-run seed. Admins edit connections and categories in the dashboard
 * (Project library → Categories), so a new role or category needs no code change.
 */
export type SeedConnection = {
  id: string; label: string; roleMatch: RegExp; directorName: string; plannerName: string;
  categories: { label: string; leadName: string; description: string }[];
};

export const CATEGORY_SEED: SeedConnection[] = [
  {
    id: "software-engineer", label: "Software Engineer Interns", roleMatch: /software\s*engineer/i, directorName: "Program Director", plannerName: "Project Architect",
    categories: [
      { label: "AI Product Studio", leadName: "AI Product Studio Lead", description: "Build and keep improving an AI product Olentra can launch or sell." },
      { label: "AI Updates Lab", leadName: "AI Updates Lab Lead", description: "Test AI releases from the past week or month and report what Olentra can use." },
      { label: "Client Solution Prototypes", leadName: "Client Prototypes Lead", description: "Ready-to-show demos of Olentra's AI services for sales." },
      { label: "AI Agents & Integrations", leadName: "Agents & Integrations Lead", description: "Agents, MCP servers and connectors for popular tools." },
      { label: "Voice & Multimodal AI", leadName: "Voice & Multimodal Lead", description: "Applications built on voice, vision and video models." },
      { label: "AI Trust, Safety & Evaluation", leadName: "Trust & Safety Lead", description: "Tools that test, monitor and secure AI apps and agents." },
      { label: "Vertical AI Solutions", leadName: "Vertical AI Lead", description: "AI applied to one industry's real workflow." },
      { label: "Agentic Commerce", leadName: "Agentic Commerce Lead", description: "Agents that search, compare and buy for users, with sandbox payments only." },
      { label: "Edge & Physical AI", leadName: "Edge & Physical AI Lead", description: "AI on devices and in robotics simulation." },
    ],
  },
  {
    id: "business-development", label: "Business Development Executive Interns", roleMatch: /business\s*development/i, directorName: "Program Director", plannerName: "Project Planner",
    categories: [
      { label: "Market Research", leadName: "Market Research Lead", description: "Size and understand markets for Olentra's services and products." },
      { label: "Lead Generation", leadName: "Lead Generation Lead", description: "Define ideal customers and build researched, qualified target-company lists." },
      { label: "Partnerships & Alliances", leadName: "Partnerships & Alliances Lead", description: "Find and assess partners, partner programmes and channels." },
      { label: "Competitive Intelligence", leadName: "Competitive Intelligence Lead", description: "Track competitors' offers, prices, positioning and moves." },
      { label: "Sales Enablement", leadName: "Sales Enablement Lead", description: "Decks, proposals, playbooks, objection handling and simple calculators that help Olentra sell." },
    ],
  },
  {
    id: "marketing", label: "Marketing Interns", roleMatch: /seo|organic\s*growth/i, directorName: "Program Director", plannerName: "Project Planner",
    categories: [
      { label: "Content Marketing", leadName: "Content Marketing Lead", description: "Articles, guides, newsletters, case-study formats and content calendars for Olentra's buyers." },
      { label: "SEO & AI Search", leadName: "SEO & AI Search Lead", description: "How Olentra is found in search engines and AI answers: keywords, content gaps and recommendations." },
      { label: "Campaigns & Launches", leadName: "Campaigns & Launches Lead", description: "Campaign briefs, calendars, copy and creative briefs for launches, services and events." },
      { label: "Growth Experiments", leadName: "Growth Experiments Lead", description: "Small, measurable experiments to grow traffic, sign-ups and leads." },
      { label: "Brand & PR", leadName: "Brand & PR Lead", description: "Positioning, voice, press release drafts, media and award shortlists, thought leadership." },
    ],
  },
  {
    id: "social-media", label: "Social Media Interns", roleMatch: /social\s*media|creative\s*content/i, directorName: "Program Director", plannerName: "Project Planner",
    categories: [
      { label: "Short-form Video", leadName: "Short-form Video Lead", description: "Short vertical videos for Instagram Reels, YouTube Shorts and LinkedIn." },
      { label: "LinkedIn Growth", leadName: "LinkedIn Growth Lead", description: "Olentra's LinkedIn page and the team's thought leadership for B2B audiences." },
      { label: "Trend Response", leadName: "Trend Response Lead", description: "Fast, brand-safe content on trends, news and moments while they matter." },
      { label: "Community Building", leadName: "Community Building Lead", description: "An engaged community around Olentra's topics, with recurring formats." },
      { label: "Social Analytics", leadName: "Social Analytics Lead", description: "Measuring what works on Olentra's channels and turning it into recommendations." },
    ],
  },
  {
    id: "design-creative", label: "Design & Creative Interns", roleMatch: /social\s*media|creative\s*content/i, directorName: "Program Director", plannerName: "Project Planner",
    categories: [
      { label: "Brand Identity", leadName: "Brand Identity Lead", description: "Strengthen and extend Olentra's visual identity." },
      { label: "UI/UX Concepts", leadName: "UI/UX Concepts Lead", description: "Research-backed design concepts and clickable prototypes for Olentra's products and demos." },
      { label: "Motion & Video", leadName: "Motion & Video Lead", description: "Motion design and polished video for Olentra's services and products." },
      { label: "AI Creative Tools", leadName: "AI Creative Tools Lead", description: "Test new AI image, video and design tools and turn the best into on-brand workflows." },
      { label: "Marketing Creatives", leadName: "Marketing Creatives Lead", description: "The visual material Olentra's marketing and sales teams use every week." },
    ],
  },
];

/** A URL-safe id from a label: "AI Trust, Safety & Evaluation" → "ai-trust-safety-evaluation". */
export const slugOf = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
