import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import InternPolicyLinks from "@/components/intern/InternPolicyLinks";
import InternLanding from "@/components/intern/InternLanding";
import { buildMetadata } from "@/lib/seo";
import { getCareersPreview, getRoleCatalog } from "@/lib/intern/role-catalog.server.mjs";
import { listNames } from "@/lib/intern/job-posting.mjs";
import dockStyles from "@/components/intern/mobile-dock.module.css";


/** Search details for the careers page, naming the published roles (one role reads as it always has). */
function careersMetadata(roles = []) {
  const names = roles.map((role) => role.name).filter(Boolean);
  const description = names.length > 1
    ? `Learn, build, and grow with Olentra Technologies. Explore our internship roles: ${listNames(names)}, with mentorship and real-world projects.`
    : `Learn, build, and grow with Olentra Technologies. Explore our ${names[0] || "Software Engineer Intern"} program, mentorship, and real-world projects.`;
  const pageMetadata = buildMetadata({
    title: "Internship Program",
    description,
    path: "/careers/intern",
    keywords: ["Olentra internships", ...(names.length ? names : ["Software Engineer Intern"]), "technology internship"],
  });
  return { ...pageMetadata, title: { absolute: pageMetadata.title } };
}

/** `?invite=<token>` is a personal application link from Custom email; `?preview=<token>` a staff preview of the page's draft text. */
async function param(searchParams, name) {
  const value = (await searchParams)?.[name];
  const token = Array.isArray(value) ? value[0] : value;
  return typeof token === "string" ? token.slice(0, 200) : "";
}

/** The catalog, with the page's draft text in place of the published one for a valid preview link. */
async function loadCatalog(previewToken) {
  const [catalog, preview] = await Promise.all([getRoleCatalog(), previewToken ? getCareersPreview(previewToken) : null]);
  if (!preview || !catalog) return { catalog, preview: false };
  return { catalog: { ...catalog, page: preview.page, media: { ...catalog.media, ...preview.media } }, preview: true };
}

export async function generateMetadata({ searchParams }) {
  const [invite, previewToken, catalog] = await Promise.all([param(searchParams, "invite"), param(searchParams, "preview"), getRoleCatalog()]);
  const metadata = careersMetadata(catalog?.roles);
  // Personal invite links and previews must never be indexed. The canonical URL stays /careers/intern.
  return invite || previewToken ? { ...metadata, robots: { index: false, follow: false } } : metadata;
}

export default async function InternPage({ searchParams }) {
  const [inviteToken, previewToken] = await Promise.all([param(searchParams, "invite"), param(searchParams, "preview")]);
  const { catalog, preview } = await loadCatalog(previewToken);
  return (
    <div className={dockStyles.page}>
      <Navbar />
      <InternLanding inviteToken={inviteToken} initialCatalog={catalog} preview={preview} policyLinks={<InternPolicyLinks />} />
      <Footer />
    </div>
  );
}
