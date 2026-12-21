"use client";

import ui from "./pages.module.css";
import { ScheduleEntry, useScheduleView } from "./ScheduleSplit";
import InternsWorkspace from "./interns/InternsWorkspace";
import { useDashboard } from "./DashboardProvider";
import { isMentorAccount } from "@/lib/intern/mentoring.mjs";

/** Interns are viewed as Full-time or Part-time (or All), chosen first. */
export default function InternsPage() {
  const [view, chooseView] = useScheduleView();
  const { account } = useDashboard();
  // Mentors only see their own interns, so their numbers are smaller than an admin's.
  const note = isMentorAccount(account) ? "You see only the interns you mentor. When an admin makes you a team’s mentor, its interns appear here." : null;
  if (!view) {
    return (
      <div className={ui.page}>
        <ScheduleEntry
          title="Interns"
          description="Choose which interns to manage. Messages, projects and certificates then apply only to that group."
          note={note}
          noun="interns"
          method="intern.list"
          params={{ status: "all" }}
          details={(result) => [
            ["active", result.counts?.statuses?.Active || 0],
            ["completed", result.counts?.statuses?.Completed || 0],
          ]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <InternsWorkspace key={view} view={view} chooseView={chooseView} />;
}
