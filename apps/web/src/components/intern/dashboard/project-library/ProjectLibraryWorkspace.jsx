"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { KitProvider, TabSet } from "../kit";
import { hasStaffPermission } from "../staffAccess";
import { readState, writeState } from "@/lib/intern/project-library-model.mjs";
import AssignTab from "./AssignTab";
import LibraryTab from "./LibraryTab";
import HistoryTab from "./HistoryTab";
import AutomationTab from "./AutomationTab";
import AgentKeysPanel from "./AgentKeysPanel";
import SkillsPanel from "./SkillsPanel";
import RequestSetupPanel from "./RequestSetupPanel";
import base from "../workspace-page.module.css";

/**
 * Project library: reusable projects written by AI agents (any MCP client) or staff, approved once,
 * then matched to interns by skills and assigned in bulk. Nothing reaches an intern until someone here
 * assigns it (docs/agent-portal-connection.md).
 */
export default function ProjectLibraryWorkspace() {
  const { account } = useDashboard();
  const admin = account?.role === "company" && account?.staffRole === "admin";
  const canManage = hasStaffPermission(account, "projects.manage");
  const canAssign = canManage && hasStaffPermission(account, "tasks.manage");
  const canSuggest = hasStaffPermission(account, "interns.read");
  const router = useRouter(), pathname = usePathname(), searchParams = useSearchParams();
  const [state, setState] = useState(() => readState(searchParams.toString()));
  const update = (patch, keepPage = false) => setState((current) => ({ ...current, ...(keepPage ? {} : { page: 1 }), ...patch }));
  useEffect(() => {
    const query = writeState(state);
    if (query !== searchParams.toString()) router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [state, pathname, router, searchParams]);
  const pending = useInternQuery("library.list", { status: "pending", page: 1, pageSize: 1 }, { enabled: canManage });

  const tabs = [
    // Assigning, approving and automation need projects.manage; others browse the library and history.
    ...(canManage && canSuggest ? [{ value: "assign", label: "Assign", content: state.tab === "assign" ? <AssignTab state={state} update={update} canAssign={canAssign} onOpenLibrary={() => update({ tab: "library", open: "" })} /> : null }] : []),
    ...(canManage ? [{ value: "review", label: "Review", count: pending.data?.counts?.pending || null, content: state.tab === "review" ? <LibraryTab mode="review" state={state} update={update} canManage={canManage} /> : null }] : []),
    { value: "library", label: "Library", content: state.tab === "library" ? <LibraryTab mode="library" state={state} update={update} canManage={canManage} /> : null },
    { value: "history", label: "History", content: state.tab === "history" ? <HistoryTab admin={admin} /> : null },
    ...(canManage ? [{ value: "automation", label: "Automation", content: state.tab === "automation" ? <AutomationTab admin={admin} /> : null }] : []),
    ...(admin ? [
      { value: "skills", label: "Skills", content: state.tab === "skills" ? <SkillsPanel /> : null },
      { value: "categories", label: "Categories", content: state.tab === "categories" ? <RequestSetupPanel /> : null },
      { value: "keys", label: "Agent keys", content: state.tab === "keys" ? <AgentKeysPanel /> : null },
    ] : []),
  ];
  const active = tabs.some((tab) => tab.value === state.tab) ? state.tab : tabs[0].value;

  return (
    <KitProvider>
      <div className={base.page}>
        <header className={base.header}>
          <div>
            <h1 className={base.title}>Project library</h1>
            <p className={base.subtitle}>{canManage ? "Reusable projects from your AI agents and your team. Approve a project once, then assign it to the interns it suits best, yourself or automatically when the match is strong (Automation)." : "Reusable projects your team can draw on. Admins approve them and assign them to interns; History shows what was assigned."}</p>
          </div>
        </header>
        <TabSet label="Project library sections" value={active} onChange={(tab) => setState((current) => ({ ...current, tab, page: 1, open: "" }))} items={tabs} />
      </div>
    </KitProvider>
  );
}
