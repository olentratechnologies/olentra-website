import { Suspense } from "react";
import { PortalProjectDetail } from "@/components/intern/portal/PortalProjects";
export const metadata = { title: "My Project" };
// The task tab (?tasks=) is read from the address bar.
export default async function Page({ params }) {
  const { projectId } = await params;
  return (
    <Suspense fallback={null}>
      <PortalProjectDetail projectId={projectId} />
    </Suspense>
  );
}
