import { Suspense } from "react";
import SlackPage from "@/components/intern/dashboard/SlackPage";

export const metadata = { title: "Slack" };

// The page reads ?tab= (interns, rules, channels, unmatched, setup) and ?schedule= (full-time / part-time) from the URL.
export default function Page() {
  return (
    <Suspense fallback={null}>
      <SlackPage />
    </Suspense>
  );
}
