"use client";

import { useEffect, useMemo, useState } from "react";
import { Lightbulb, UserRound, UsersRound, XCircle } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { useBatchScope } from "../BatchScope";
import { Button, ConfirmDialog, EmptyState, IconButton, Pager, Pill, Segmented, Widget } from "../kit";
import { FILTERS, PAGE_SIZE, approveItems, assignSummary, chosenFor, modeLabel, suggestParams, willAutoAssign } from "@/lib/intern/project-library-model.mjs";
import { Reasons, ScorePill, SkillChips } from "./parts";
import base from "../workspace-page.module.css";
import styles from "./project-library.module.css";

/**
 * Suggestions for interns (or teams) without work: the best library project for each, with the
 * reasons, alternatives and dates. Staff tick the rows they agree with and assign them together.
 */
/** "every role: Auto at 75+", or each role's rule when they differ. */
function autoRules(automation) {
  const roles = automation.roles.filter((role) => role.status !== "archived");
  const labels = [...new Set(roles.map((role) => modeLabel(role.effective)))];
  return labels.length === 1 ? `every role: ${labels[0]}` : roles.map((role) => `${role.name}: ${modeLabel(role.effective)}`).join(" · ");
}

export default function AssignTab({ state, update, canAssign, onOpenLibrary }) {
  const { commands, notify, data: snapshot } = useDashboard();
  const { batch = "all" } = useBatchScope() || {};
  const params = useMemo(() => suggestParams(state, batch), [state, batch]);
  const query = useInternQuery("assignment.suggest", params);
  const automation = useInternQuery("automation.get", {}).data;
  const data = query.data;
  const rows = data?.items || [];
  const [selected, setSelected] = useState(() => new Set());
  const [picks, setPicks] = useState({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setSelected(new Set()); setPicks({}); }, [params.view, params.filter, params.programId, params.batch, params.page]);
  const pickable = rows.filter((row) => row.suggestion);
  const chosenRows = rows.filter((row) => selected.has(row.key) && chosenFor(row, picks));
  const summary = assignSummary(chosenRows, picks);
  const toggle = (key) => setSelected((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const allSelected = pickable.length > 0 && pickable.every((row) => selected.has(row.key));

  async function assign() {
    setBusy(true);
    const result = await commands.programCommand("assignment.approve", { items: approveItems(chosenRows, picks) });
    setBusy(false);
    if (!result.ok) { notify(result.error || "Nothing was assigned. Try again."); return; }
    const skipped = (result.data.results || []).filter((item) => item.status === "skipped");
    notify(`Assigning ${result.data.started} ${result.data.started === 1 ? "project" : "projects"}. Follow progress in History.${skipped.length ? ` ${skipped.length} skipped: ${[...new Set(skipped.map((item) => item.reason))].join(" ")}` : ""}`);
    setSelected(new Set());
    await query.refresh();
  }
  async function dismiss(row) {
    const choice = chosenFor(row, picks);
    if (!choice) return;
    const result = await commands.programCommand("assignment.dismiss", { libraryId: choice.libraryId, ...(row.kind === "team" ? { teamId: row.teamId } : { applicationId: row.key }) });
    if (!result.ok) { notify(result.error || "That didn't work."); return; }
    notify(`Won't suggest "${choice.title}" for ${row.name} again.`);
    await query.refresh();
  }

  const empty = !data ? null : data.library && (state.view === "team" ? !data.library.team : !data.library.solo)
    ? <EmptyState icon={Lightbulb} title={`No approved ${state.view === "team" ? "team" : "solo"} projects yet`} action={<Button onClick={onOpenLibrary}>Open the library</Button>}>Approve projects your agents sent, or add your own, then come back to assign them.</EmptyState>
    : <EmptyState icon={UserRound} title="Everyone has work">{state.filter === "without" ? "No intern in this batch is without a project. Switch to Light workload or Everyone to see more." : "Nobody matches these filters."}</EmptyState>;

  return (
    <div className={base.page} style={{ gap: "var(--ws-space-4)" }}>
      <div className={base.toolbar}>
        <Segmented label="Assign to" value={state.view} onChange={(view) => update({ view })} items={[{ value: "solo", label: "Interns" }, { value: "team", label: "Teams" }]} />
        <Segmented label="Show" value={state.filter} onChange={(filter) => update({ filter })} items={FILTERS} />
        <div className={base.toolbarRight}>
          <label className={base.muted} htmlFor="library-assign-role">Role</label>
          <select id="library-assign-role" className={styles.select} value={state.program} onChange={(event) => update({ program: event.target.value })}>
            <option value="all">All roles</option>
            {(snapshot?.programs || []).filter((program) => program.status !== "archived").map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
        </div>
      </div>

      {automation?.enabled && state.view === "solo" && (
        <p className={styles.autoHint}>Automatic assignment is on: {autoRules(automation)}. Rows marked “Assigned automatically soon” are picked up within 15 minutes.</p>
      )}

      {data?.gaps?.count > 0 && (
        <div className={styles.gaps} role="status">
          <p><strong>{data.gaps.count} {data.gaps.count === 1 ? (state.view === "team" ? "team has" : "intern has") : (state.view === "team" ? "teams have" : "interns have")} no suitable project.</strong> {data.gaps.reasons.map((item) => `${item.reason} (${item.count})`).join(" · ")}</p>
          {data.gaps.skills.length > 0 && <p>Their skills: {data.gaps.skills.map((item) => `${item.name} (${item.count})`).join(", ")}. Add library projects for these, or let your agents fill the gap.</p>}
        </div>
      )}

      {canAssign && selected.size > 0 && (
        <div className={base.bulkBar} role="region" aria-label="Selected">
          <strong>{selected.size} selected</strong>
          <span className={base.muted}>{summary.text}</span>
          <Button variant="primary" onClick={() => setConfirming(true)} disabled={busy || !chosenRows.length}>Assign {chosenRows.length}</Button>
          <Button variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      )}

      <Widget id="library-assign" title={state.view === "team" ? "Teams" : "Interns"} icon={state.view === "team" ? UsersRound : UserRound}
        info="Suggestions are ranked by skills (from the application, and the resume for staff who can see resumes), workload, time left and variety. Nothing is assigned until you approve it."
        status={query.error && !data ? "error" : !data ? "loading" : rows.length ? "ready" : "empty"} error={query.error} onRetry={query.refresh} empty={empty}>
        <div className={base.tableWrap}>
          <table className={base.table} data-stale={query.refreshing || undefined}>
            <thead>
              <tr>
                {canAssign && <th scope="col" className={base.checkCell}><input type="checkbox" aria-label="Select every row with a suggestion" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(pickable.map((row) => row.key)))} /></th>}
                <th scope="col">{state.view === "team" ? "Team" : "Intern"}</th><th scope="col">Suggested project</th><th scope="col">Dates</th><th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const choice = chosenFor(row, picks);
                const options = [row.suggestion, ...(row.alternatives || [])].filter(Boolean);
                return (
                  <tr key={row.key} data-selected={selected.has(row.key) || undefined} style={{ cursor: "default" }}>
                    {canAssign && <td className={base.checkCell}><input type="checkbox" aria-label={`Select ${row.name}`} disabled={!choice} checked={selected.has(row.key)} onChange={() => toggle(row.key)} /></td>}
                    <td>
                      <strong>{row.name}</strong>
                      <span className={base.secondary}>{row.kind === "team" ? `${row.members.length} members · ${row.batch}` : `${row.batch} · ${row.schedule === "part_time" ? "Part-time" : "Full-time"} · ${row.openTasks} open ${row.openTasks === 1 ? "task" : "tasks"}`}</span>
                      {row.kind === "team"
                        ? <span className={base.secondary}>{row.members.map((member) => member.name).join(", ")}</span>
                        : <SkillChips skills={row.skills} resume={row.resumeSkills || []} />}
                    </td>
                    <td>
                      {choice ? (
                        <div className={styles.suggestion}>
                          <span className={styles.suggestionHead}><ScorePill score={choice.score} /> {choice.title}</span>
                          <Reasons reasons={choice.reasons} />
                          {willAutoAssign(row, choice, automation) && <span className={styles.autoNote}>Assigned automatically soon</span>}
                          {automation?.enabled && row.kind !== "team" && row.startOn && row.startOn > new Date().toISOString().slice(0, 10) && <span className={base.secondary}>Starts {row.startOn}: automation waits until then</span>}
                          {options.length > 1 && (
                            <select className={styles.altSelect} aria-label={`Project for ${row.name}`} value={choice.libraryId} onChange={(event) => setPicks((current) => ({ ...current, [row.key]: event.target.value }))}>
                              {options.map((option) => <option key={option.libraryId} value={option.libraryId}>{option.score} · {option.title}</option>)}
                            </select>
                          )}
                        </div>
                      ) : <span className={styles.noMatch}>{row.noMatch}</span>}
                    </td>
                    <td className={base.nowrap}>
                      {choice && <><span className={base.dateText}>{choice.dates.start} → {choice.dates.dueOn}</span>{choice.dates.shortened && <span className={base.secondary}><Pill tone="warning">Shortened</Pill></span>}{choice.dates.endUnknown && <span className={base.secondary}>End date unknown</span>}</>}
                    </td>
                    <td>{choice && canAssign && <IconButton label={`Don't suggest this project for ${row.name}`} icon={XCircle} size="sm" onClick={() => dismiss(row)} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {data && data.total > PAGE_SIZE && <Pager page={state.page} size={PAGE_SIZE} total={data.total} sizes={[PAGE_SIZE]} onPage={(page) => update({ page }, true)} onSize={() => {}} />}
      </Widget>

      <ConfirmDialog open={confirming} onOpenChange={setConfirming} title={`Assign ${chosenRows.length} ${chosenRows.length === 1 ? "project" : "projects"}?`} confirmLabel="Assign"
        onConfirm={() => { setConfirming(false); void assign(); }}>
        {summary.text} Each runs as you. Each task gets a reminder about two days before it's due, if it hasn't been started.
      </ConfirmDialog>
    </div>
  );
}
