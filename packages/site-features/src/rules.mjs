export const FEATURE_IDS = ["services", "products", "internships", "blog", "assistant", "maintenance", "applications", "portal"];
export const ENVIRONMENTS = ["Production", "Staging"];

/**
 * Page sections and their subsections, each with its own on/off switch.
 * A subsection shows only when its section does; `requires` ties a section
 * to a feature switch (e.g. the homepage Products section follows Products).
 * New switches default to visible, so older saved settings keep working,
 * except those listed as off in FEATURE_DEFAULTS.
 */
export const SECTION_CATALOG = [
  { page: "Homepage", id: "home.hero", label: "Hero", children: [
    { id: "home.hero.video", label: "Background animation" },
    { id: "home.hero.highlights", label: "Highlight chips" },
  ] },
  { page: "Homepage", id: "home.mission", label: "Mission & about", children: [
    { id: "home.mission.pillars", label: "Operating pillars" },
    { id: "home.mission.showcase", label: "Visual system showcase" },
  ] },
  { page: "Homepage", id: "home.process", label: "Creative process" },
  { page: "Homepage", id: "home.engagement", label: "How we engage (steps)" },
  { page: "Homepage", id: "home.services", label: "Services", requires: "services" },
  { page: "Homepage", id: "home.stats", label: "Impact stats", children: [
    { id: "home.stats.satisfaction", label: "Client satisfaction" },
    { id: "home.stats.projects", label: "Successful projects" },
    { id: "home.stats.experience", label: "Years of experience" },
  ] },
  { page: "Homepage", id: "home.products", label: "Products", requires: "products" },
  { page: "Homepage", id: "home.projects", label: "Latest projects" },
  { page: "Homepage", id: "home.blogs", label: "Blog & insights", requires: "blog" },
  { page: "Homepage", id: "home.testimonials", label: "Testimonials" },
  { page: "Homepage", id: "home.globe", label: "Global presence" },
  { page: "Homepage", id: "home.contact", label: "Contact form" },
  { page: "About", id: "about.hero", label: "Hero" },
  { page: "About", id: "about.vision", label: "Shared vision" },
  { page: "About", id: "about.thinking", label: "How we think" },
  { page: "About", id: "about.belief", label: "Our belief" },
  { page: "About", id: "about.future", label: "Future direction" },
  { page: "About", id: "about.closing", label: "Closing call to action" },
  { page: "Services page", id: "servicesPage.hero", label: "Page header", requires: "services" },
  { page: "Services page", id: "servicesPage.list", label: "Services list", requires: "services" },
  { page: "Products page", id: "productsPage.hero", label: "Page header", requires: "products" },
  { page: "Products page", id: "productsPage.list", label: "Products list", requires: "products" },
  { page: "Blog page", id: "blogPage.hero", label: "Page header", requires: "blog" },
  { page: "Blog page", id: "blogPage.list", label: "Articles list", requires: "blog" },
  { page: "Careers (internships)", id: "careers.hero", label: "Hero", requires: "internships" },
  { page: "Careers (internships)", id: "careers.tracks", label: "Internship tracks", requires: "internships" },
  { page: "Careers (internships)", id: "careers.roles", label: "Intern roles", requires: "internships" },
  { page: "Careers (internships)", id: "careers.prerequisites", label: "Prerequisites", requires: "internships" },
  { page: "Careers (internships)", id: "careers.insights", label: "Live internship insights", requires: "internships" },
  { page: "Careers (internships)", id: "careers.stories", label: "Success stories", requires: "internships" },
  { page: "Careers (internships)", id: "careers.why", label: "Why choose Olentra", requires: "internships" },
  { page: "Careers (internships)", id: "careers.faq", label: "FAQ", requires: "internships" },
  { page: "Every page", id: "footer", label: "Footer", children: [
    { id: "footer.services", label: "Services column", requires: "services" },
    { id: "footer.links", label: "Quick links column" },
    { id: "footer.contact", label: "Contact column" },
  ] },
];
/**
 * One switch per product. A product shows only while Products is on; when off,
 * its card, navbar entry, product page and related promotions are hidden.
 */
export const PRODUCT_CATALOG = [
  { id: "product.dailysupply", product: "dailysupply", label: "Daily Supply", path: "/products/dailysupply" },
  { id: "product.olenbot", product: "olenbot", label: "Olenbot", path: "/products/olenbot" },
  { id: "product.studio", product: "studio", label: "Olentra AI Studio", path: "/products/olentra-ai-studio" },
];
export const PRODUCT_SWITCH_IDS = PRODUCT_CATALOG.map(entry => entry.id);
/** The switch id for a product in the website's product list (e.g. "dailysupply" → "product.dailysupply"). */
export const productSwitchId = product => "product." + product;
const SECTION_ENTRIES = SECTION_CATALOG.flatMap(section => [{ ...section, parent: null }, ...(section.children || []).map(child => ({ ...child, page: section.page, parent: section.id }))]);
export const SECTION_IDS = SECTION_ENTRIES.map(entry => entry.id);
export const SWITCH_IDS = [...FEATURE_IDS, ...PRODUCT_SWITCH_IDS, ...SECTION_IDS];
const FEATURE_DEFAULTS = { services: true, products: true, internships: true, blog: true, assistant: false, maintenance: false, applications: true, portal: true, "home.stats.experience": false };

/** A readable name for any switch, for messages and the audit log. */
export function switchLabel(id) {
  const product = PRODUCT_CATALOG.find(item => item.id === id);
  if (product) return "Products · " + product.label;
  const entry = SECTION_ENTRIES.find(item => item.id === id);
  if (!entry) return id;
  const parent = entry.parent && SECTION_ENTRIES.find(item => item.id === entry.parent);
  return `${entry.page} · ${parent ? parent.label + " › " : ""}${entry.label}`;
}

/** Every known switch as a boolean: saved values kept, missing ones defaulted, unknown ones dropped. */
export function normalizeFlags(raw = {}) {
  const flags = {};
  for (const id of SWITCH_IDS) flags[id] = typeof raw?.[id] === "boolean" ? raw[id] : (FEATURE_DEFAULTS[id] ?? true);
  return flags;
}

export function effectiveSiteFeatures(raw) {
  const flags = normalizeFlags(raw);
  if (!flags.internships) flags.applications = false;
  if (flags.maintenance) for (const id of ["services", "products", "internships", "blog", "assistant", "applications"]) flags[id] = false;
  for (const entry of PRODUCT_CATALOG) flags[entry.id] = flags[entry.id] && flags.products;
  // Sections first, then subsections, so each child sees its parent's final state.
  for (const entry of SECTION_ENTRIES) {
    let visible = flags[entry.id] && !flags.maintenance;
    if (entry.requires) visible = visible && flags[entry.requires];
    if (entry.parent) visible = visible && flags[entry.parent];
    flags[entry.id] = visible;
  }
  return flags;
}

export function featureForPath(value = "/") {
  const path = value.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  const inPath = prefix => path === prefix || path.startsWith(prefix + "/");
  if (inPath("/services")) return "services";
  if (inPath("/products")) return "products";
  if (inPath("/blogs")) return "blog";
  if (path === "/intern/register") return "applications";
  if (inPath("/intern/portal")) return "portal";
  if (path === "/careers/intern" || path === "/intern") return "internships";
  // An applicant's assignment page belongs to the internship program, not to the role pages' switch.
  if (path === "/careers/intern/assignment") return "internships";
  // A role's own page follows the "Intern roles" switch, which already depends on internships.
  if (path.startsWith("/careers/intern/")) return "careers.roles";
  return null;
}

/** The product switch that owns a path like /products/dailysupply, if any. */
export function productSwitchForPath(value = "/") {
  const path = value.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  return PRODUCT_CATALOG.find(entry => path === entry.path || path.startsWith(entry.path + "/"))?.id || null;
}

export function siteRouteStatus(path, raw) {
  const clean = path.split(/[?#]/)[0];
  // Dotted policy versions (e.g. /versions/1.0) are documents, not static files.
  const asset = !clean.startsWith("/policies/") && /\.[a-z\d]+$/i.test(clean);
  if (/^\/(dashboard|api|_next|health)(\/|$)/.test(clean) || /^\/intern\/(dashboard|login|reset-password)(\/|$)/.test(clean) || asset) return 200;
  const feature = featureForPath(clean), flags = effectiveSiteFeatures(raw);
  if (feature === "portal") return flags.portal ? 200 : 404;
  if (flags.maintenance) return 503;
  const product = productSwitchForPath(clean);
  if (product && !flags[product]) return 404;
  return feature && !flags[feature] ? 404 : 200;
}

export function isFeatureHrefVisible(href, raw) {
  const flags = effectiveSiteFeatures(raw);
  if (href === "/#services" || href === "#services") return Boolean(flags.services);
  if (href === "/#products" || href === "#products") return Boolean(flags.products);
  if (href === "/#blogs" || href === "#blogs") return Boolean(flags.blog);
  if (!href || !href.startsWith("/")) return true;
  const feature = featureForPath(href), product = productSwitchForPath(href);
  if (product && !flags[product]) return false;
  return !feature || Boolean(flags[feature]);
}
