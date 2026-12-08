import { Suspense } from "react";
import PortalSubmissions from "@/components/intern/portal/PortalSubmissions";
export const metadata = { title: "My Submissions" };
// The status tab (?status=) and the open submission (?submission=) are read from the address bar.
export default function Page() {
  return (
    <Suspense fallback={null}>
      <PortalSubmissions />
    </Suspense>
  );
}
