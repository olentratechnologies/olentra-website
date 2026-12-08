import { Suspense } from "react";
import PublicAssignmentsPage from "@/components/intern/dashboard/PublicAssignmentsPage";

export const metadata = { title: "Public assignments" };

// The page keeps its section, filters and open review in the address bar (useSearchParams).
export default function Page() {
  return (
    <Suspense fallback={null}>
      <PublicAssignmentsPage />
    </Suspense>
  );
}
