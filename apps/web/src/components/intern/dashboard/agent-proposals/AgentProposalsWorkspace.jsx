"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Bot, CheckCircle2, Clock3, Loader2, SearchX, XCircle } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { EmptyState, KitProvider, KpiTile, Pager, Pill, SearchField, Segmented, TabSet, Widget } from "../kit";
import { hasStaffPermission } from "../staffAccess";
import { PAGE_SIZE, STATUS_FILTERS, ageLabel, assigneeLabel, listParams, readListState, statusLabel, statusTone, writeListState } from "@/lib/intern/agent-proposals-model.mjs";
import AgentProposalDrawer from "./AgentProposalDrawer";
import AgentKeysPanel from "./AgentKeysPanel";
import base from "../workspace-page.module.css";
import styles from "./agent-proposals.module.css";

const TILES = [
  { status: "pending", label: "Waiting for you", icon: Clock3, tone: "purple", hint: "Planned by an agent, not yet decided." },
  { status: "approving", label: "Being created", icon: Loader2, tone: "blue", hint: "Approved; the project and tasks are being created." },
  { status: "approved", label: "Approved", icon: CheckCircle2, tone: "green", hint: "Created and assigned to interns." },
  { status: "rejected", label: "Rejected", icon: XCircle, tone: "danger", hint: "Sent back to the agent with a reason." },
];

/**
 * Agent proposals: project plans that AI agents (Paperclip or any MCP client) made for interns.
 * Nothing reaches an intern until staff approve here; approving runs the normal project and task
 * commands as you. Admins also manage the program keys agents use (docs/agent-portal-connection.md).
 */
export default function AgentProposalsWorkspace() {
  const { account } = useDashboard();
  const admin = account?.role === "company" && account?.staffRole === "admin";
  const canDecide = hasStaffPermission(account, "projects.manage") && hasStaffPermission(account, "tasks.manage");
  const router = useRouter(), pathname = usePathname(), searchParams = useSearchParams();
  const [state, setState] = useState(() => readListState(searchParams.toString()));
  const [search, setSearch] = useState(state.q);
  const debounced = useInternSearch(search);
  const update = (patch) => setState((current) => ({ ...current, page: 1, ...patch }));
  useEffect(() => { setState((current) => (current.q === debounced ? current : { ...current, q: debounced, page: 1 })); }, [debounced]);
  useEffect(() => {
    const query = writeListState(state);
    if (query !== searchParams.toString()) router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [state, pathname, router, searchParams]);

  const params = useMemo(() => listParams(state), [state]);
  const list = useInternQuery("agentProposal.list", params, { enabled: state.tab === "proposals" });
  const data = list.data;
  const counts = data?.counts || {};
  const items = data?.items || [];

  const proposals = (
    <div className={base.page} style={{ gap: "var(--ws-space-4)" }}>
      <div className={base.tiles}>
        {TILES.map((tile) => (
          <KpiTile key={tile.status} label={tile.label} value={counts[tile.status] ?? 0} hint={tile.hint} icon={tile.icon} tone={tile.tone}
            selected={state.status === tile.status} onSelect={() => update({ status: tile.status })} empty={!data} />
        ))}
      </div>
      <div className={base.toolbar}>
        <Segmented label="Show proposals" value={state.status} onChange={(status) => update({ status })} items={STATUS_FILTERS.map((item) => ({ value: item.value, label: item.label }))} />
        <div className={base.toolbarRight}>
          <label className={base.muted} htmlFor="agent-proposal-program">Role</label>
          <select id="agent-proposal-program" className={styles.select} value={state.program} onChange={(event) => update({ program: event.target.value })}>
            <option value="all">All roles</option>
            {(data?.programs || []).map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
          <SearchField className={base.search} value={search} onChange={setSearch} placeholder="Search titles…" label="Search proposals" />
        </div>
      </div>
      <Widget id="agent-proposals" title={data?.scope === "test" ? "Proposals (test mode)" : "Proposals"} icon={Bot}
        status={list.error && !data ? "error" : !data ? "loading" : items.length ? "ready" : "empty"} error={list.error} onRetry={list.refresh}
        empty={state.q || state.program !== "all"
          ? <EmptyState icon={SearchX} title="No proposals match">Try another role or search.</EmptyState>
          : <EmptyState icon={Bot} title={state.status === "pending" ? "Nothing waiting" : `No ${statusLabel(state.status).toLowerCase()} proposals`}>
              When an AI agent plans a project for interns, it appears here for you to approve, edit or reject.
            </EmptyState>}>
        <div className={base.tableWrap}>
          <table className={base.table} data-stale={list.refreshing || undefined}>
            <thead>
              <tr><th scope="col">Project</th><th scope="col">Role</th><th scope="col">For</th><th scope="col">Tasks</th><th scope="col">Due</th><th scope="col">Submitted</th><th scope="col">Status</th></tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} data-active={state.open === item.id || undefined} data-attention={item.approvalError || item.lastError ? "" : undefined}
                  onClick={() => setState((current) => ({ ...current, open: item.id }))}>
                  <td className={styles.titleCell}>
                    <button type="button" className={base.name} onClick={(event) => { event.stopPropagation(); setState((current) => ({ ...current, open: item.id })); }}>{item.title}</button>
                    <span className={base.secondary}>{[item.category, `${item.keyLabel} · ${item.externalRef}${item.revision > 1 ? ` (revision ${item.revision})` : ""}`].filter(Boolean).join(" · ")}</span>
                  </td>
                  <td>{item.programName}</td>
                  <td className={base.nowrap}>{assigneeLabel(item)}</td>
                  <td className={base.number}>{item.tasks}</td>
                  <td className={`${base.dateText} ${base.nowrap}`}>{item.dueOn}</td>
                  <td className={`${base.muted} ${base.nowrap}`}>{ageLabel(item.createdAt)}</td>
                  <td>
                    <Pill tone={item.approvalError ? "warning" : statusTone(item.status)}>{item.approvalError ? "Needs attention" : statusLabel(item.status)}</Pill>
                    {item.status === "approving" && item.approvingBy && <span className={base.secondary}>by {item.approvingBy}</span>}
                    {item.status !== "pending" && item.status !== "approving" && item.reviewerName && <span className={base.secondary}>by {item.reviewerName}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data && data.total > PAGE_SIZE && <Pager page={state.page} size={PAGE_SIZE} total={data.total} sizes={[PAGE_SIZE]} onPage={(page) => setState((current) => ({ ...current, page }))} onSize={() => {}} />}
      </Widget>
    </div>
  );

  return (
    <KitProvider>
      <div className={base.page}>
        <header className={base.header}>
          <div>
            <h1 className={base.title}>Agent proposals</h1>
            <p className={base.subtitle}>Projects your AI agents planned for interns. Nothing reaches an intern until someone here approves it{canDecide ? "" : "; your role can view proposals but not decide them"}.</p>
          </div>
        </header>
        {admin
          ? <TabSet label="Agent proposals sections" value={state.tab} onChange={(tab) => setState((current) => ({ ...current, tab, open: "" }))}
              items={[{ value: "proposals", label: "Proposals", count: counts.pending || null, content: proposals }, { value: "keys", label: "Agent keys", content: state.tab === "keys" ? <AgentKeysPanel /> : null }]} />
          : proposals}
      </div>
      {state.open && <AgentProposalDrawer id={state.open} canDecide={canDecide} admin={admin} onClose={() => setState((current) => ({ ...current, open: "" }))} />}
    </KitProvider>
  );
}
