import { Suspense } from "react";
import AnalyticsPage from "@/components/intern/dashboard/AnalyticsPage";

export const metadata = { title: "Analytics" };

// The page keeps its view (?tab=) in the address bar.
export default function Page() {
  return <Suspense fallback={null}><AnalyticsPage /></Suspense>;
}
