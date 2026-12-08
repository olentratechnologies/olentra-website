import { Suspense } from "react";
import TeamsPage from "@/components/intern/dashboard/TeamsPage";

export const metadata = { title: "Teams" };

// The page keeps its filters in the address bar (useSearchParams).
export default function Page() {
  return (
    <Suspense fallback={null}>
      <TeamsPage />
    </Suspense>
  );
}
