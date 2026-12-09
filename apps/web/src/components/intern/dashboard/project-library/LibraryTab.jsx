"use client";

import { useMemo, useState } from "react";
import { BookOpen, Inbox, Plus, SearchX } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { Button, EmptyState, Pager, Pill, SearchField, Segmented, Widget } from "../kit";
import { ageLabel, statusLabel, statusTone } from "@/lib/intern/project-library-model.mjs";
import LibraryDrawer from "./LibraryDrawer";
import LibraryEditor from "./LibraryEditor";
import { SkillChips } from "./parts";
import base from "../workspace-page.module.css";
import styles from "./project-library.module.css";

const PAGE = 20;

/** "review": projects waiting for a decision. "library": approved (or retired) projects to manage. */
export default function LibraryTab({ mode, state, update, canManage }) {
  const { data: snapshot } = useDashboard();
  const [search, setSearch] = useState(state.q);
  const term = useInternSearch(search);
  const status = mode === "review" ? "pending" : state.status;
  const query = useInternQuery("library.list", { status, programId: state.program, search: term, page: state.page, pageSize: PAGE });
  const skillsQuery = useInternQuery("skill.list", {});
  const skillNames = useMemo(() => new Map((skillsQuery.data?.items || []).map((skill) => [skill.slug, skill.name])), [skillsQuery.data]);
  const [adding, setAdding] = useState(false);
  const data = query.data, items = data?.items || [];
  const roleName = (programId) => snapshot?.programs?.find((program) => program.id === programId)?.name || programId;

  return (
    <div className={base.page} style={{ gap: "var(--ws-space-4)" }}>
      <div className={base.toolbar}>
        {mode === "library" && <Segmented label="Status" value={state.status} onChange={(next) => update({ status: next })} items={[{ value: "approved", label: "Approved", count: data?.counts?.approved }, { value: "retired", label: "Retired", count: data?.counts?.retired }, { value: "rejected", label: "Rejected" }]} />}
        <SearchField className={base.search} value={search} onChange={setSearch} placeholder="Search titles…" label="Search the library" />
        <div className={base.toolbarRight}>
          <select className={styles.select} aria-label="Role" value={state.program} onChange={(event) => update({ program: event.target.value })}>
            <option value="all">All roles</option>
            {(snapshot?.programs || []).filter((program) => program.status !== "archived").map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
          {mode === "library" && canManage && <Button icon={Plus} onClick={() => setAdding(true)}>Add project</Button>}
        </div>
      </div>
      <Widget id={`library-${mode}`} title={mode === "review" ? "Waiting for review" : "Library"} icon={mode === "review" ? Inbox : BookOpen}
        status={query.error && !data ? "error" : !data ? "loading" : items.length ? "ready" : "empty"} error={query.error} onRetry={query.refresh}
        empty={term || state.program !== "all"
          ? <EmptyState icon={SearchX} title="Nothing matches">Try another role or search.</EmptyState>
          : mode === "review"
            ? <EmptyState icon={Inbox} title="Nothing to review">When an AI agent writes a project for the library, it waits here for you.</EmptyState>
            : <EmptyState icon={BookOpen} title={status === "approved" ? "The library is empty" : `No ${statusLabel(status).toLowerCase()} projects`} action={canManage && status === "approved" ? <Button icon={Plus} onClick={() => setAdding(true)}>Add project</Button> : null}>Approve projects your agents send, or write your own.</EmptyState>}>
        <div className={base.tableWrap}>
          <table className={base.table} data-stale={query.refreshing || undefined}>
            <thead><tr><th scope="col">Project</th><th scope="col">Roles</th><th scope="col">Skills</th><th scope="col">Size</th><th scope="col">{mode === "review" ? "Sent" : "Used"}</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} data-active={state.open === item.id || undefined} onClick={() => update({ open: item.id }, true)}>
                  <td className={styles.titleCell}>
                    <button type="button" className={base.name} onClick={(event) => { event.stopPropagation(); update({ open: item.id }, true); }}>{item.title}</button>
                    <span className={styles.itemMeta}><span>{item.durationDays} days · {item.tasks} tasks · {item.level}</span><span>{item.source.kind === "agent" ? `${item.source.keyLabel} · ${item.source.externalRef}` : `by ${item.source.byName || "staff"}`}</span>{item.request && <span className={styles.requestBadge}>Requested for {item.request.internName} · {item.request.category}</span>}</span>
                  </td>
                  <td>{item.programIds.map(roleName).join(", ")}</td>
                  <td><SkillChips skills={item.skills.required.map((slug) => ({ slug, name: skillNames.get(slug) || slug }))} kind="required" /></td>
                  <td className={base.nowrap}>{item.mode === "team" ? `Team ${item.teamSize.min}–${item.teamSize.max}` : "Solo"}</td>
                  <td className={`${base.muted} ${base.nowrap}`}>{mode === "review" ? ageLabel(item.createdAt) : `${item.timesAssigned}×`}</td>
                  <td><Pill tone={statusTone(item.status)}>{statusLabel(item.status)}</Pill></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data && data.total > PAGE && <Pager page={state.page} size={PAGE} total={data.total} sizes={[PAGE]} onPage={(page) => update({ page }, true)} onSize={() => {}} />}
      </Widget>
      {state.open && <LibraryDrawer id={state.open} canManage={canManage} skillNames={skillNames} onClose={() => update({ open: "" }, true)} />}
      {adding && <LibraryEditor onClose={() => setAdding(false)} onSaved={() => query.refresh()} />}
    </div>
  );
}
