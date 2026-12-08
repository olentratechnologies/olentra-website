"use client";

import { useCallback } from "react";
import { useDashboard } from "./DashboardProvider";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import PublicAssignmentsWorkspace from "./public-assignments/PublicAssignmentsWorkspace";

/**
 * What this tab last had open. The dashboard remounts the page when the account or Test mode
 * changes, so this lives outside it; a full page load starts it again.
 */
const memory = { context: null, review: "" };

/**
 * Public assignments: take-home tasks emailed to applicants when they apply. Staff follow and review
 * hand-ins here; admins also set the assignments up and edit their emails. One workspace per account
 * and Test mode, so nothing from the old one can be seen or acted on; the review open before a
 * change is dropped, and any other link is checked against the new list.
 */
export default function PublicAssignmentsPage() {
  const { account, testMode } = useDashboard();
  const context = account ? internQueryScope(account, testMode) : null;
  const changed = Boolean(context && memory.context && memory.context !== context);
  const onSettled = useCallback(() => { memory.context = context; }, [context]);
  const onReviewChange = useCallback((review) => { memory.review = review; }, []);
  return <PublicAssignmentsWorkspace key={context || "none"} reset={changed ? { drop: memory.review } : null} onSettled={onSettled} onReviewChange={onReviewChange} />;
}
