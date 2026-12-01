import { Suspense } from "react";
import TestApplicationPage from "@/components/intern/dashboard/TestApplicationPage";

export const metadata = { title: "Test application" };

// The form reads ?schedule= (from the Test Accounts tab) to preselect Full-time or Part-time.
export default function Page() {
  return (
    <Suspense fallback={null}>
      <TestApplicationPage />
    </Suspense>
  );
}
