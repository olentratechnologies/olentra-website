import { Suspense } from "react";
import ProjectLibraryWorkspace from "@/components/intern/dashboard/project-library/ProjectLibraryWorkspace";

export const metadata = { title: "Project library" };

// The page keeps its tab, filters and open project in the address bar (useSearchParams).
export default function Page() {
  return (
    <Suspense fallback={null}>
      <ProjectLibraryWorkspace />
    </Suspense>
  );
}
