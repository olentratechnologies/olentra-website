"use client";

import { useCallback } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { ScheduleEntry, useScheduleView } from "./ScheduleSplit";
import { useBatchScope } from "./BatchScope";
import { EmptyState } from "./kit";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import AssignmentsWorkspace from "./assignments/AssignmentsWorkspace";
import common from "./pages.module.css";

/**
 * What this tab last had open. The dashboard remounts the page when the account or Test mode
 * changes, so this lives outside it; a full page load starts it again. `context`: the schedule,
 * account and Test mode of the last list that loaded. `review`: the assignment open there.
 */
const memory = { context: null, review: "" };

/** Day-1 assignments are worked on as Full-time or Part-time (or All), chosen first. Admins only. */
export default function AssignmentsPage() {
  const { account, testMode } = useDashboard();
  const router = useRouter(), pathname = usePathname();
  const [view, chooseView] = useScheduleView();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";

  // One workspace per schedule, account and Test mode, so nothing from the old one can be seen or
  // acted on. The review open before a change is dropped; any other link is kept and checked.
  const { batch } = useBatchScope();
  const context = view && account ? `${view}|${batch}|${internQueryScope(account, testMode)}` : null;
  const changed = Boolean(context && memory.context && memory.context !== context);
  const onSettled = useCallback(() => { memory.context = context; }, [context]);
  const onReviewChange = useCallback((review) => { memory.review = review; }, []);
  const openElsewhere = useCallback((next, id) => {
    router.push(`${pathname}?${new URLSearchParams({ schedule: next, review: id })}`);
  }, [router, pathname]);

  if (!isAdmin) {
    return (
      <div className={common.page}>
        <EmptyState icon={Lock} tone="neutral" title="Only admins can view Day-1 assignments">Ask an admin if you need to see hand-ins or reviews.</EmptyState>
      </div>
    );
  }
  if (!view) {
    return (
      <div className={common.page}>
        <ScheduleEntry
          title="Day-1 assignments"
          description="Choose which interns to work with: send the 24-hour assignment, follow hand-ins and review them."
          noun="interns"
          method="assessment.eligible"
          totalOf={(data) => data?.count}
          details={(data) => [
            ["accepted their offer", data.count],
            ["still need the assignment", data.pending],
            ["have it", (data.count || 0) - (data.pending || 0)],
          ]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <AssignmentsWorkspace key={context} view={view} chooseView={chooseView} reset={changed ? { drop: memory.review } : null} onSettled={onSettled} onReviewChange={onReviewChange} onOpenElsewhere={openElsewhere} />;
}
