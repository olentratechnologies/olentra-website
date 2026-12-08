import { Suspense } from "react";
import RolesPage from "@/components/intern/dashboard/RolesPage";

export const metadata = { title: "Internship roles" };

// The open section (?tab=) is read from the address bar.
export default function Page() {
  return (
    <Suspense fallback={null}>
      <RolesPage />
    </Suspense>
  );
}
