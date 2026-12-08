import { Suspense } from "react";
import CertificatesPage from "@/components/intern/dashboard/CertificatesPage";

export const metadata = { title: "Certificates" };

// The page keeps its search, role and page in the address bar (useSearchParams).
export default function Page() {
  return (
    <Suspense fallback={null}>
      <CertificatesPage />
    </Suspense>
  );
}
