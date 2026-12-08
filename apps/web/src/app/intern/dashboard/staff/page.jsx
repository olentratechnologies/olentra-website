import { Suspense } from "react";
import StaffRolesPage from "@/components/intern/dashboard/StaffRolesPage";

export const metadata = { title: "Staff & Roles" };

// The page keeps its tab (?tab=) in the address bar.
export default function Page() { return <Suspense fallback={null}><StaffRolesPage /></Suspense>; }
