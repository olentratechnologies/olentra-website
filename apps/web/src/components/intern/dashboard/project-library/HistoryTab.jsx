"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, CircleDashed, History, Loader2, MinusCircle } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { useBatchScope } from "../BatchScope";
import { Button, EmptyState, Pager, Pill, Segmented, Widget } from "../kit";
import { ageLabel, assignmentSteps, statusLabel, statusTone } from "@/lib/intern/project-library-model.mjs";
import base from "../workspace-page.module.css";
import styles from "./project-library.module.css";

const PAGE = 20;
const ICONS = { done: Check, failed: AlertTriangle, waiting: CircleDashed, skipped: MinusCircle };

/** Assignments made from the library: progress while they're created, and recovery if one stops. */
export default function HistoryTab({ admin }) {
  const { commands, notify } = useDashboard();
  const { batch = "all" } = useBatchScope() || {};
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const query = useInternQuery("assignment.list", { status, batch, page, pageSize: PAGE });
  const data = query.data, items = data?.items || [];
  const running = items.some((item) => item.status === "approving" && !item.approval?.error);
  useEffect(() => { if (!running) return undefined; const timer = setInterval(() => { void query.refresh(); }, 2500); return () => clearInterval(timer); }, [running, query.refresh]);

  async function act(method, id, done) {
    const result = await commands.programCommand(method, { id });
    notify(result.ok ? done : result.error || "That didn't work.");
    await query.refresh();
  }

  return (
    <div className={base.page} style={{ gap: "var(--ws-space-4)" }}>
      <div className={base.toolbar}>
        <Segmented label="Status" value={status} onChange={(next) => { setStatus(next); setPage(1); }} items={[{ value: "all", label: "All" }, { value: "approving", label: "Being created", count: data?.counts?.approving }, { value: "assigned", label: "Assigned", count: data?.counts?.assigned }, { value: "cancelled", label: "Cancelled" }]} />
      </div>
      <Widget id="library-history" title="Assignments" icon={History} status={query.error && !data ? "error" : !data ? "loading" : items.length ? "ready" : "empty"} error={query.error} onRetry={query.refresh}
        empty={<EmptyState icon={History} title="No assignments yet">Projects you assign from the library appear here with their progress.</EmptyState>}>
        <ul className={styles.keyList}>
          {items.map((item) => {
            const failed = item.status === "approving" && item.approval?.error;
            return (
              <li key={item.id} style={{ alignItems: "flex-start" }}>
                <div className={styles.keyMain}>
                  <strong>{item.title}</strong>
                  <span className={base.secondary}>{item.target.kind === "team" ? `Team ${item.target.teamName}: ` : ""}{item.target.people.map((person) => person.name).join(", ")} · {item.batch} · {item.start} → {item.dueOn}{item.shortened ? " (shortened)" : ""} · {ageLabel(item.createdAt)}{item.approval?.by ? (item.automatic ? ` automatically, as ${item.approval.by}` : ` by ${item.approval.by}`) : ""}</span>
                  {item.status === "approving" && (
                    <ul className={styles.steps} aria-live="polite" style={{ marginTop: 6 }}>
                      {assignmentSteps(item).map((step) => {
                        const spin = step.state === "waiting" && !failed;
                        const Icon = spin ? Loader2 : ICONS[step.state];
                        return <li key={step.id} data-state={step.state}><Icon size={14} aria-hidden="true" className={spin ? styles.spin : undefined} />{step.label}{step.state === "skipped" ? " (skipped)" : ""}</li>;
                      })}
                    </ul>
                  )}
                  {failed && <p className={styles.error} style={{ margin: "6px 0 0" }}>{item.approval.error.message}</p>}
                  {item.cancelledReason && <span className={base.secondary}>{item.cancelledReason}</span>}
                </div>
                <div className={styles.keyMeta}>
                  {item.automatic && <Pill tone="purple" title="Assigned by the automation sweep">Automatic</Pill>}
                  <Pill tone={failed ? "warning" : statusTone(item.status)}>{failed ? "Needs attention" : statusLabel(item.status)}</Pill>
                  {item.status === "assigned" && item.approval?.projectId && <a className={base.footerLink} href={`/intern/dashboard/projects/${encodeURIComponent(item.approval.projectId)}`}>Open project</a>}
                  {failed && item.approval.mine && <Button onClick={() => act("assignment.retry", item.id, "Retrying.")}>Retry</Button>}
                  {failed && admin && !item.approval.mine && <Button onClick={() => act("assignment.takeOver", item.id, "You took over this assignment.")}>Take over</Button>}
                  {failed && admin && item.approval.projectId && <Button onClick={() => act("assignment.finishWithout", item.id, "Finished without the remaining tasks.")}>Finish without remaining tasks</Button>}
                  {failed && admin && !item.approval.projectId && <Button variant="ghost" onClick={() => act("assignment.cancel", item.id, "Cancelled; the intern can get this project again.")}>Cancel</Button>}
                </div>
              </li>
            );
          })}
        </ul>
        {data && data.total > PAGE && <Pager page={page} size={PAGE} total={data.total} sizes={[PAGE]} onPage={setPage} onSize={() => {}} />}
      </Widget>
    </div>
  );
}
