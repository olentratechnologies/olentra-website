import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import InternLanding from "@/components/intern/InternLanding";
import { buildMetadata } from "@/lib/seo";
import { getRoleCatalog } from "@/lib/intern/role-catalog.server.mjs";
import dockStyles from "@/components/intern/mobile-dock.module.css";

const pageMetadata = buildMetadata({
  title: "Internship Program",
  description:
    "Learn, build, and grow with Olentra Technologies. Explore our Software Engineer Intern program, mentorship, and real-world projects.",
  path: "/careers/intern",
  keywords: [
    "Olentra internships",
    "Software Engineer Intern",
    "technology internship",
  ],
});

const metadata = {
  ...pageMetadata,
  title: { absolute: pageMetadata.title },
};

/** `?invite=<token>` is a personal application link from Custom email. */
async function inviteParam(searchParams) {
  const value = (await searchParams)?.invite;
  const token = Array.isArray(value) ? value[0] : value;
  return typeof token === "string" ? token.slice(0, 200) : "";
}

export async function generateMetadata({ searchParams }) {
  // Personal invite links must never be indexed. The canonical URL stays /careers/intern.
  return await inviteParam(searchParams)
    ? { ...metadata, robots: { index: false, follow: false } }
    : metadata;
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
