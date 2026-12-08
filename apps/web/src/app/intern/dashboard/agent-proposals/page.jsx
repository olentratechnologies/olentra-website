import { Suspense } from "react";
import AgentProposalsWorkspace from "@/components/intern/dashboard/agent-proposals/AgentProposalsWorkspace";

export const metadata = { title: "Agent proposals" };

// The page keeps its filters and the open proposal in the address bar (useSearchParams).
export default function Page() {
  return (
    <Suspense fallback={null}>
      <AgentProposalsWorkspace />
    </Suspense>
  );
}
