import { Suspense } from "react";
import ActivityPage from "@/components/intern/dashboard/ActivityPage";

export const metadata = { title: "Live activity" };

// The page keeps its view (?view=) in the address bar.
export default function Page() { return <Suspense fallback={null}><ActivityPage /></Suspense>; }
