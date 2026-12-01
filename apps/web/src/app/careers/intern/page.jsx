import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import InternLanding from "@/components/intern/InternLanding";
import { buildMetadata } from "@/lib/seo";
import { getRoleCatalog } from "@/lib/intern/role-catalog.server.mjs";
import dockStyles from "@/components/intern/mobile-dock.module.css";

const listNames = (names) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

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

/** `?invite=<token>` is a personal application link from Custom email. */
async function inviteParam(searchParams) {
  const value = (await searchParams)?.invite;
  const token = Array.isArray(value) ? value[0] : value;
  return typeof token === "string" ? token.slice(0, 200) : "";
}

export async function generateMetadata({ searchParams }) {
  const [invite, catalog] = await Promise.all([inviteParam(searchParams), getRoleCatalog()]);
  const metadata = careersMetadata(catalog?.roles);
  // Personal invite links must never be indexed. The canonical URL stays /careers/intern.
  return invite ? { ...metadata, robots: { index: false, follow: false } } : metadata;
}

export default async function InternPage({ searchParams }) {
  const [inviteToken, catalog] = await Promise.all([inviteParam(searchParams), getRoleCatalog()]);
  return (
    <div className={dockStyles.page}>
      <Navbar />
      <InternLanding inviteToken={inviteToken} initialCatalog={catalog} />
      <Footer />
    </div>
  );
}
