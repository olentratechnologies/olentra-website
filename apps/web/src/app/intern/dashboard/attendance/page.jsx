import { Suspense } from "react";
import AttendancePage from "@/components/intern/dashboard/AttendancePage";

export const metadata = { title: "Attendance" };

export default function Page() {
  // The page keeps its meeting, section and day in the address bar (useSearchParams).
  return <Suspense fallback={null}><AttendancePage /></Suspense>;
}
