import { Suspense } from "react";
import AssignmentsPage from "@/components/intern/dashboard/AssignmentsPage";

export const metadata = { title: "Assignments" };

// The page reads ?schedule= (full-time / part-time) from the URL.
export default function Page() {
  return (
    <Suspense fallback={null}>
      <AssignmentsPage />
    </Suspense>
  );
}
