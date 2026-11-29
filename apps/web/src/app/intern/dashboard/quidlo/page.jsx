import { Suspense } from "react";
import QuidloInvitesPage from "@/components/intern/dashboard/QuidloInvitesPage";

export const metadata = { title: "Quidlo" };

// The page reads ?schedule= (full-time / part-time) from the URL.
export default function Page() {
  return (
    <Suspense fallback={null}>
      <QuidloInvitesPage />
    </Suspense>
  );
}
