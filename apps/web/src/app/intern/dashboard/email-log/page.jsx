import { Suspense } from "react";
import EmailLogPage from "@/components/intern/dashboard/email-log/EmailLogPage";

export const metadata = { title: "Email log" };

// The page keeps its filters in the address bar.
export default function Page() { return <Suspense fallback={null}><EmailLogPage /></Suspense>; }
