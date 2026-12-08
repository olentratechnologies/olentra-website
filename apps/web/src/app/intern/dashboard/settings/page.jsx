import { Suspense } from "react";
import SettingsPage from "@/components/intern/dashboard/SettingsPage";

export const metadata = { title: "Settings" };

// The page keeps its section (?tab=) in the address bar.
export default function Page() {
  return <Suspense fallback={null}><SettingsPage /></Suspense>;
}
