import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import PublicAssignmentPage from "@/components/intern/PublicAssignmentPage";
import dockStyles from "@/components/intern/mobile-dock.module.css";

/**
 * A public assignment, opened from the personal link in the applicant's email
 * (`?token=…`), or a staff member's preview (`?preview=…`). Personal pages are never
 * indexed, and links in the brief never pass the token on (no referrer).
 */
export const metadata = {
  title: "Your assignment",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

async function param(searchParams, name) {
  const value = (await searchParams)?.[name];
  const token = Array.isArray(value) ? value[0] : value;
  return typeof token === "string" ? token.slice(0, 200) : "";
}

export default async function AssignmentRoute({ searchParams }) {
  const [token, preview] = await Promise.all([param(searchParams, "token"), param(searchParams, "preview")]);
  return (
    <div className={dockStyles.page}>
      <Navbar />
      <PublicAssignmentPage token={token} preview={preview} />
      <Footer />
    </div>
  );
}
