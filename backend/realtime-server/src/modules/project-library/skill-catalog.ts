import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isAdmin, requirePermission } from "../access/policy";
import { auditEvent } from "../audit/decision-audit";

/**
 * The standard skill list used to describe library projects and to match interns to them
 * (docs/agent-portal-connection.md). Interns type skills freely; `mapSkills` maps what they typed
 * (and what their resume review found) onto this list, so "ReactJS", "react.js" and "React" match.
 */
type Row = Document & { _id: string };
export type Skill = { slug: string; name: string; aliases: string[]; programIds: string[]; active: boolean };

const SE = "software-engineer", BD = "business-development", SEO = "seo-organic-growth", SOCIAL = "social-media-creative-content";
const seed = (name: string, programIds: string[], aliases: string[] = []): Skill => ({ slug: skillSlug(name), name, aliases, programIds, active: true });

/** The starting list. Admins can add, rename and retire skills; these only fill gaps on start-up. */
export const SKILL_SEED: Skill[] = [
  seed("JavaScript", [SE], ["js", "es6", "ecmascript"]), seed("TypeScript", [SE], ["ts"]), seed("HTML & CSS", [SE], ["html", "css", "html5", "css3", "tailwind", "tailwindcss", "bootstrap"]),
  seed("React", [SE], ["reactjs", "react js", "react.js"]), seed("Next.js", [SE], ["nextjs", "next"]), seed("Node.js", [SE], ["node", "nodejs", "express", "express.js", "expressjs"]),
  seed("Python", [SE], ["py", "python3"]), seed("FastAPI", [SE]), seed("Django", [SE], ["django rest framework", "drf"]), seed("Java", [SE], ["spring", "spring boot"]),
  seed("Go", [SE], ["golang"]), seed("C/C++", [SE], ["c", "c++", "cpp"]), seed("SQL", [SE, BD], ["mysql", "sqlite"]), seed("PostgreSQL", [SE], ["postgres", "psql"]),
  seed("MongoDB", [SE], ["mongo", "mongoose"]), seed("REST APIs", [SE], ["rest", "rest api", "api development", "apis", "api"]), seed("Docker", [SE], ["containers", "docker compose"]),
  seed("AWS", [SE], ["amazon web services", "ec2", "s3", "lambda"]), seed("Cloud (GCP/Azure)", [SE], ["gcp", "azure", "google cloud", "firebase hosting"]),
  seed("Git", [SE], ["github", "gitlab", "version control"]), seed("DevOps & CI/CD", [SE], ["ci/cd", "ci", "cicd", "github actions", "jenkins", "devops"]),
  seed("Testing", [SE], ["unit testing", "jest", "pytest", "qa", "test automation"]),
  seed("LLMs & prompting", [SE], ["llm", "llms", "prompt engineering", "openai", "chatgpt", "generative ai", "genai", "langchain", "rag", "ai agents"]),
  seed("Machine learning", [SE], ["ml", "scikit-learn", "sklearn", "tensorflow", "pytorch", "deep learning", "ai/ml", "computer vision", "nlp"]),
  seed("Data analysis", [SE, BD], ["data analytics", "pandas", "numpy", "power bi", "tableau", "data visualization"]),
  seed("Flutter", [SE], ["dart"]), seed("React Native", [SE], ["expo"]), seed("Android (Kotlin)", [SE], ["android", "kotlin"]),
  seed("UI/UX", [SE, SOCIAL], ["ui", "ux", "ui design", "ux design", "user research", "wireframing", "prototyping"]), seed("Figma", [SE, SOCIAL], ["figjam"]),
  seed("Market research", [BD], ["market analysis", "industry research"]), seed("Lead generation", [BD], ["lead gen", "prospecting", "apollo", "sales navigator"]),
  seed("Cold outreach", [BD], ["cold emailing", "cold calling", "email outreach"]), seed("CRM", [BD], ["hubspot", "salesforce", "zoho crm"]),
  seed("Sales decks", [BD], ["pitch decks", "presentations", "powerpoint", "google slides"]), seed("Excel/Sheets", [BD, SEO], ["excel", "google sheets", "spreadsheets", "ms excel"]),
  seed("Partnerships", [BD], ["partnership development", "alliances"]), seed("Competitive analysis", [BD], ["competitor analysis", "competitive research"]),
  seed("Negotiation", [BD]), seed("Business writing", [BD], ["proposal writing", "report writing"]), seed("Communication", [BD, SOCIAL], ["communication skills", "public speaking"]),
  seed("SEO", [SEO], ["search engine optimization", "search engine optimisation"]), seed("Keyword research", [SEO], ["keywords", "semrush", "ahrefs"]),
  seed("On-page SEO", [SEO], ["on page seo", "meta tags"]), seed("Technical SEO", [SEO], ["site audit", "core web vitals", "schema markup"]),
  seed("Content writing", [SEO, SOCIAL], ["blog writing", "article writing", "content creation"]), seed("Google Analytics", [SEO], ["ga4", "analytics"]),
  seed("Search Console", [SEO], ["google search console", "gsc"]), seed("Link building", [SEO], ["backlinks", "off-page seo", "off page seo"]),
  seed("AI search/AEO", [SEO], ["aeo", "geo", "answer engine optimization", "generative engine optimization"]), seed("WordPress", [SEO], ["wp"]),
  seed("Social media marketing", [SOCIAL], ["smm", "social media", "social media management"]), seed("Instagram", [SOCIAL], ["ig"]),
  seed("LinkedIn", [SOCIAL, BD], ["linkedin marketing"]), seed("YouTube", [SOCIAL], ["youtube shorts"]), seed("Short-form video", [SOCIAL], ["reels", "shorts", "short videos"]),
  seed("Video editing", [SOCIAL], ["premiere pro", "capcut", "final cut", "davinci resolve"]), seed("Canva", [SOCIAL]), seed("Copywriting", [SOCIAL, SEO, BD], ["captions", "copy writing"]),
  seed("Photography", [SOCIAL], ["photo editing", "lightroom"]), seed("Motion graphics", [SOCIAL], ["after effects", "animation", "motion design"]),
  seed("Brand design", [SOCIAL], ["branding", "graphic design", "logo design", "illustrator", "photoshop"]), seed("Community management", [SOCIAL], ["community building", "moderation"]),
  seed("Social analytics", [SOCIAL], ["social media analytics", "meta business suite"]),
];

/** A stable ID from a skill name: "Node.js" → "node-js", "UI/UX" → "ui-ux". */
export function skillSlug(name: string) {
  return name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\+/g, "plus").replace(/#/g, "sharp").replace(/&/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}
/** What two spellings of a skill have in common: lower case, letters and digits (and + #) only. */
export function skillKey(text: string) {
  return text.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, "and").replace(/[^a-z0-9+#]+/g, "");
}

export type SkillIndex = { bySlug: Map<string, Skill>; byKey: Map<string, string> };
export function buildIndex(skills: Skill[]): SkillIndex {
  const bySlug = new Map<string, Skill>(), byKey = new Map<string, string>();
  for (const skill of skills.filter(item => item.active)) {
    bySlug.set(skill.slug, skill);
    for (const text of [skill.name, skill.slug, ...skill.aliases]) {
      const key = skillKey(text);
      if (key && !byKey.has(key)) byKey.set(key, skill.slug);
    }
  }
  return { bySlug, byKey };
}

/** Maps typed skills onto the list; anything it can't place is returned as `unmatched`. */
export function mapSkills(texts: unknown, index: SkillIndex): { slugs: string[]; unmatched: string[] } {
  const slugs = new Set<string>(), unmatched: string[] = [];
  for (const raw of Array.isArray(texts) ? texts : []) {
    if (typeof raw !== "string") continue;
    // A field can hold several skills: "React, Node.js / MongoDB".
    for (const part of raw.split(/[,;/|]| and /i)) {
      const text = part.trim();
      if (!text || text.length > 60) continue;
      const key = skillKey(text);
      const slug = index.byKey.get(key) ?? (key.length > 4 && key.endsWith("js") ? index.byKey.get(key.slice(0, -2)) : undefined);
      if (slug) slugs.add(slug); else if (unmatched.length < 20) unmatched.push(text);
    }
  }
  return { slugs: [...slugs], unmatched };
}

/** Up to three skills whose names are close to `text`, for "did you mean" messages. */
export function nearestSkills(text: string, skills: Skill[]) {
  const key = skillKey(text);
  if (!key) return [];
  const score = (skill: Skill) => Math.max(...[skill.name, ...skill.aliases].map(name => {
    const other = skillKey(name);
    return other === key ? 3 : other.startsWith(key) || key.startsWith(other) ? 2 : other.includes(key) || key.includes(other) ? 1 : 0;
  }));
  return skills.filter(skill => skill.active).map(skill => ({ skill, value: score(skill) })).filter(item => item.value > 0)
    .sort((a, b) => b.value - a.value || a.skill.name.localeCompare(b.skill.name)).slice(0, 3).map(item => item.skill.slug);
}

export const skillAppliesTo = (skill: Skill, programIds: string[]) => !skill.programIds.length || skill.programIds.some(id => programIds.includes(id));

export function createSkillCatalog({ collection, now = () => new Date(), cacheMs = 60_000 }: { collection: (name: string) => Collection<Row>; now?: () => Date; cacheMs?: number }) {
  const skills = collection("skill_catalog"), audit = collection("staff_audit");
  let cached: { at: number; all: Skill[]; index: SkillIndex } | null = null;

  async function initialize() {
    await skills.createIndex({ active: 1, name: 1 });
    await Promise.all(SKILL_SEED.map(skill => skills.updateOne({ _id: skill.slug }, { $setOnInsert: { name: skill.name, aliases: skill.aliases, programIds: skill.programIds, active: true, createdAt: now() } }, { upsert: true })));
    cached = null;
  }
  const shape = (row: Row): Skill => ({ slug: row._id, name: String(row.name || row._id), aliases: (row.aliases || []).map(String), programIds: (row.programIds || []).map(String), active: row.active !== false });

  /** Every skill (active and retired), cached for a minute. */
  async function load() {
    if (cached && cached.at > now().getTime() - cacheMs) return cached;
    const all = (await skills.find({}).toArray()).map(shape).sort((a, b) => a.name.localeCompare(b.name));
    cached = { at: now().getTime(), all, index: buildIndex(all) };
    return cached;
  }
  const forPrograms = async (programIds: string[]) => (await load()).all.filter(skill => skill.active && skillAppliesTo(skill, programIds));

  async function execute(method: string, p: Record<string, any>, actor: Principal | null) {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Company access is required.");
    if (method === "skill.list") {
      requirePermission(actor, "projects.read");
      return { items: (await load()).all };
    }
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an internship admin can change the skill list.");
    if (method === "skill.save") {
      const name = String(p.name || "").trim().replace(/\s+/g, " ");
      if (name.length < 1 || name.length > 40) throw new DomainError("INVALID_REQUEST", "Give the skill a name of up to 40 characters.");
      const slug = typeof p.slug === "string" && p.slug ? p.slug : skillSlug(name);
      if (!/^[a-z0-9-]{1,60}$/.test(slug)) throw new DomainError("INVALID_REQUEST", "That skill can't be saved.");
      const aliases = [...new Set((Array.isArray(p.aliases) ? p.aliases : []).map((alias: unknown) => String(alias || "").trim()).filter((alias: string) => alias && alias.length <= 40))].slice(0, 20);
      const programIds = [...new Set((Array.isArray(p.programIds) ? p.programIds : []).map(String).filter((id: string) => /^[\w-]{1,80}$/.test(id)))].slice(0, 20);
      // An alias that already belongs to another skill would make matching ambiguous.
      const index = (await load()).index;
      const clash = [name, ...aliases].map(text => index.byKey.get(skillKey(text))).find(other => other && other !== slug);
      if (clash) throw new DomainError("CONFLICT", `"${index.bySlug.get(clash)?.name || clash}" already uses one of those names. Edit that skill instead.`);
      const existing = await skills.findOne({ _id: slug });
      await skills.updateOne({ _id: slug }, { $set: { name, aliases, programIds, active: p.active === false ? false : true, updatedAt: now() }, ...(existing ? {} : { $setOnInsert: { createdAt: now() } }) }, { upsert: true });
      await auditEvent(audit, actor, "skill.saved", slug, { name, aliases: aliases.length, programIds });
      cached = null;
      return shape((await skills.findOne({ _id: slug }))!);
    }
    if (method === "skill.archive") {
      const slug = String(p.slug || "");
      const done = await skills.updateOne({ _id: slug }, { $set: { active: p.active === true, updatedAt: now() } });
      if (!done.matchedCount) throw new DomainError("NOT_FOUND", "That skill no longer exists.");
      await auditEvent(audit, actor, p.active === true ? "skill.restored" : "skill.archived", slug);
      cached = null;
      return { slug, active: p.active === true };
    }
    throw new DomainError("NOT_IMPLEMENTED", "This skill action is not available.");
  }

  return { initialize, load, forPrograms, execute, supports: (method: string) => ["skill.list", "skill.save", "skill.archive"].includes(method) };
}
export type SkillCatalog = ReturnType<typeof createSkillCatalog>;
