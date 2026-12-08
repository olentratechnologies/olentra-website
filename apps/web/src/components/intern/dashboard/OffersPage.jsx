"use client";

import { useCallback } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { ScheduleEntry, useScheduleView } from "./ScheduleSplit";
import { useBatchScope } from "./BatchScope";
import { EmptyState } from "./kit";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import OffersWorkspace from "./offers/OffersWorkspace";
import common from "./pages.module.css";

/**
 * What this tab last had open. The dashboard remounts the page when the account or Test mode
 * changes, so this lives outside it; a full page load starts it again. `context`: the schedule,
 * account and Test mode of the last list that loaded. `offer`: the offer open there.
 */
const memory = { context: null, offer: "" };

/** Offers are viewed as Full-time or Part-time (or All), chosen first. Admins only. */
export default function OffersPage() {
  const { account, testMode } = useDashboard();
  const router = useRouter(), pathname = usePathname();
  const [view, chooseView] = useScheduleView();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";

  // One workspace per batch, schedule, account and Test mode: a change starts a fresh one, so no rows,
  // selection, open offer or checklist from the old one can be seen or acted on. The offer that was
  // open before the change is dropped (the schedule switch and the remount both keep ?offer= in the
  // address). Any other link, such as the one a page opens with or "Open it in … offers", is kept
  // and checked against the new scope.
  const { batch } = useBatchScope();
  const context = view && account ? `${view}|${batch}|${internQueryScope(account, testMode)}` : null;
  const changed = Boolean(context && memory.context && memory.context !== context);
  const onSettled = useCallback(() => { memory.context = context; }, [context]);
  const onOfferChange = useCallback((offer) => { memory.offer = offer; }, []);
  const openElsewhere = useCallback((next, offerId) => {
    router.push(`${pathname}?${new URLSearchParams({ schedule: next, offer: offerId })}`);
  }, [router, pathname]);

  if (!isAdmin) {
    return (
      <div className={common.page}>
        <EmptyState icon={Lock} tone="neutral" title="Only admins can view offers">Ask an admin if you need to see offers or offer letters.</EmptyState>
      </div>
    );
  }
  if (!view) {
    return (
      <div className={common.page}>
        <ScheduleEntry
          title="Offers"
          description="Choose which offers to look at: formal, instant and direct enrolments, all versions."
          noun="offers"
          method="offer.list"
          details={(result) => [
            ["waiting", result.counts?.statuses?.Open || 0],
            ["accepted", result.counts?.statuses?.Accepted || 0],
            ["declined", result.counts?.statuses?.Declined || 0],
            ["expired", result.counts?.statuses?.Expired || 0],
          ]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <OffersWorkspace key={context} view={view} chooseView={chooseView} reset={changed ? { drop: memory.offer } : null} onSettled={onSettled} onOfferChange={onOfferChange} onOpenElsewhere={openElsewhere} />;
}
