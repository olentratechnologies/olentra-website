import { Suspense } from "react";
import ProjectsPage from "@/components/intern/dashboard/ProjectsPage";

export const metadata = { title: "Projects" };

// The page keeps its filters in the address bar (useSearchParams).
export default function Page() {
  return (
    <Suspense fallback={null}>
      <ProjectsPage />
    </Suspense>
  );
}
