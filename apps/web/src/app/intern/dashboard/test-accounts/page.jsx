import { Suspense } from "react";
import TestAccountsPage from "@/components/intern/dashboard/TestAccountsPage";

export const metadata = { title: "Test Accounts" };

// The page reads ?schedule= (full-time / part-time) from the URL.
export default function Page() {
  return (
    <Suspense fallback={null}>
      <TestAccountsPage />
    </Suspense>
  );
}
