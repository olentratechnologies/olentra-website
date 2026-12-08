"use client";

import common from "./pages.module.css";
import { ScheduleEntry, useScheduleView } from "./ScheduleSplit";
import ApplicationsWorkspace from "./applications/ApplicationsWorkspace";

/**
 * Applications are worked on as Full-time or Part-time (or, deliberately, All):
 * pick one first, so every list, selection and offer is clearly scoped.
 */
export default function ApplicationsPage() {
  const [view, chooseView] = useScheduleView();
  if (!view) {
    return (
      <div className={common.page}>
        <ScheduleEntry
          title="Applications"
          description="Choose which applications to work on. Shortlisting, selecting and offers then apply only to that group."
          noun="applications"
          method="application.list"
          params={{ facets: true }}
          details={(result) => [
            ["new", result.counts?.statuses?.Applied || 0],
            ["shortlisted", result.counts?.statuses?.Shortlisted || 0],
            ["selected", result.counts?.statuses?.Selected || 0],
            ["joined", result.counts?.statuses?.Joined || 0],
          ]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <ApplicationsWorkspace key={view} view={view} chooseView={chooseView} />;
}
