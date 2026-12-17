import { withRolePay } from "@/lib/intern/faq-answers.mjs";
import { notFound } from "next/navigation";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import JsonLd from "@/components/JsonLd";
import RolePage from "@/components/intern/RolePage";
import { breadcrumbSchema, buildMetadata } from "@/lib/seo";
import { absoluteUrl, siteConfig } from "@/lib/site";
import { companyInfo } from "@/data/company";
import { getRoleCatalog, getRolePreview } from "@/lib/intern/role-catalog.server.mjs";
import { DEFAULT_ROLE_ID, SOFTWARE_ENGINEER_CONTENT } from "@/lib/intern/roles.mjs";
import { jobPostingSchema, roleAcceptsApplications, roleFaqSchema } from "@/lib/intern/job-posting.mjs";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import { isProgramAvailable, matchesCompensationMode } from "@/lib/intern/program-availability.mjs";
import { roleWindow } from "@/lib/intern/role-window.mjs";
import dockStyles from "@/components/intern/mobile-dock.module.css";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The role to show: a staff preview of its draft, or its published version from the catalog. */
async function loadRole(params, searchParams) {
  const { roleSlug } = await params;
  const query = await searchParams;
  const token = typeof query?.preview === "string" ? query.preview : "";
  if (!SLUG.test(roleSlug || "")) return null;
  if (token) {
    const preview = await getRolePreview(token);
    return preview?.role?.id === roleSlug ? { role: preview.role, media: preview.media || {}, settings: preview.settings || {}, preview: true } : null;
  }
  const catalog = await getRoleCatalog();
  const role = catalog?.roles.find((entry) => entry.id === roleSlug);
  if (role) {
    // The other roles shown on the careers page, for "Explore other roles".
    const others = catalog.roles.filter((entry) => entry.id !== role.id && matchesCompensationMode(entry, catalog.settings?.compensationMode)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    return { role, media: catalog.media || {}, settings: catalog.settings || {}, preview: false, others };
  }
  // While the internship service can't be reached, the original role still has a page (without live terms).
  if (!catalog && roleSlug === DEFAULT_ROLE_ID) return { role: { id: DEFAULT_ROLE_ID, content: SOFTWARE_ENGINEER_CONTENT, fee: null, stipend: null, enabled: false }, media: {}, settings: {}, preview: false };
  return null;
}
const durationOf = (settings) => String(settings?.duration || "").replace(/\bcalendar\s+/gi, "").trim();

export async function generateMetadata({ params, searchParams }) {
  const loaded = await loadRole(params, searchParams);
  if (!loaded) return { title: "Internship role not found", robots: { index: false, follow: false } };
  const { role, media, preview } = loaded;
  const content = role.content;
  const share = mediaImage(media[content.seo?.ogImageId] || media[content.coverImageId]);
  const metadata = buildMetadata({
    title: content.seo?.title || content.name,
    description: content.seo?.description || content.summary,
    path: `/careers/intern/${role.id}`,
    keywords: content.seo?.keywords?.length ? content.seo.keywords : [content.name, "Olentra internships"],
    ...(share ? { image: { url: share.src, width: share.width, height: share.height, alt: content.coverAlt || content.name } } : {}),
  });
  // buildMetadata already adds the company name; don't let the site template add it again.
  const titled = { ...metadata, title: { absolute: metadata.title } };
  return preview ? { ...titled, robots: { index: false, follow: false } } : titled;
}

export default async function RoleRoute({ params, searchParams }) {
  const loaded = await loadRole(params, searchParams);
  if (!loaded) notFound();
  const { media, settings, preview, others = [] } = loaded;
  const role = withRolePay(loaded.role);
  const open = roleAcceptsApplications(role, settings);
  const trackWindow = roleWindow({ status: "published", ...role }, settings);
  const opensAt = !open && isProgramAvailable(role, settings) && trackWindow.phase === "upcoming" ? trackWindow.opensAt : null;
  const posting = preview ? null : jobPostingSchema(role, settings, { origin: siteConfig.url, organization: { name: companyInfo.name, logo: absoluteUrl(companyInfo.logo) } });
  const faq = roleFaqSchema(role.content);
  return (
    <div className={dockStyles.page}>
      <Navbar />
      {!preview && <JsonLd data={breadcrumbSchema([{ name: "Internships", path: "/careers/intern" }, { name: role.content.name, path: `/careers/intern/${role.id}` }])} />}
      {posting && <JsonLd data={posting} />}
      {faq && !preview && <JsonLd data={faq} />}
      <RolePage role={role} media={media} duration={durationOf({ duration: role.duration || settings?.duration })} open={open} opensAt={opensAt} preview={preview} otherRoles={others.map(({ id, content }) => ({ id, content: { name: content.name, subtitle: content.subtitle, art: content.art, accent: content.accent } }))} />
      <Footer />
    </div>
  );
}
