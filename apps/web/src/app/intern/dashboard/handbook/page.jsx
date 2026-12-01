import { Suspense } from "react";
import HandbookPage from "@/components/intern/dashboard/HandbookPage";

export const metadata = { title: "Handbook" };

// The page reads ?schedule= (full-time / part-time) from the URL.
export default function Page() {
  return (
    <Suspense fallback={null}>
      <HandbookPage />
    </Suspense>
  );
}
