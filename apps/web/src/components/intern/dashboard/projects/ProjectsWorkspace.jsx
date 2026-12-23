"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpDown, Check, Copy, FileUp, FolderKanban, Plus, SearchX, Sparkles } from "lucide-react";
import ProjectPlan from "../../ProjectPlan";
import { useDashboard } from "../DashboardProvider";
import { isMentorAccount } from "@/lib/intern/mentoring.mjs";
import { hasStaffPermission } from "../staffAccess";
import { useInternQuery, useInternSearch } from "../../useInternQuery";
import { Button as LegacyButton, Modal, StatusBadge, TrackBadge } from "../DashboardUI";
import { PlanetArtwork } from "../DashboardVisuals";
import { pickListing } from "@/lib/intern/offers-model.mjs";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import { PLAN_MAX, readProjectFile } from "@/lib/intern/project-import.mjs";
import { ALL_BATCHES, batchParams } from "@/lib/intern/batch-scope.mjs";
import { useBatchScope } from "../BatchScope";
import { PAGE_SIZES, SORTS, clearedFilters, dueState, filterChips, listParams, readListState, statusTabs, writeListState } from "@/lib/intern/projects-model.mjs";
import {
  Avatar, Button, EmptyState, ErrorState, FilterChip, KitProvider, KpiTile, Menu, Meter, Pager, RelativeTime, SearchField, Segmented, Skeleton,
  Widget, cx, formatDay, kitStyles, useHotkeys, useNow,
} from "../kit";
import { BatchOptions, HandInFields, GeometricArtwork, OtherBatchNote, TeamPicker } from "./ProjectParts";
import CopyProjectsDialog from "./CopyProjectsDialog";
import base from "../workspace-page.module.css";
import common from "../pages.module.css";
import art from "../portfolio.module.css";
import styles from "./projects.module.css";

const STATUS_TONES = { Planning: "purple", "In progress": "blue", "In review": "warning", Completed: "green" };
const NoIcon = () => <span className={base.noIcon} aria-hidden="true" />;
const EMPTY_FORM = (programId) => ({ name: "", description: "", programId, dueOn: "", art: "planet", team: [], handIn: "project", handInRequired: true });

/**
 * Projects: every intern project as a card with its role, team, progress and due date, filtered by
 * status and role and kept in the address bar. The create form, project plans, team picker and the
 * project page are unchanged. While the next page or filter loads, the cards on screen stay but
 * can't be opened or edited; another account's or Test mode's never show.
 */
export default function ProjectsWorkspace() {
  const router = useRouter();
  const { data, query, notify, createProject, account, testMode } = useDashboard();
  const canManage = hasStaffPermission(account, "projects.manage");
  // Projects in the top-bar batch (their own batch, or their interns' when they have none). Projects can
  // mix full-time and part-time interns, so there's no schedule level here.
  const { batch, current: currentBatch, batches } = useBatchScope();
  const scope = `${internQueryScope(account, testMode)}|${batch}`;
  const now = useNow(60_000);
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => readListState(searchParams.toString()));
  const update = useCallback((patch, keepPage = false) => setState((current) => ({ ...current, ...patch, page: keepPage ? (patch.page ?? current.page) : 1 })), []);
  useEffect(() => {
    const next = `${window.location.pathname}${writeListState(state, window.location.search)}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [state]);
  const searchRef = useRef(null);
  useHotkeys({ "/": () => searchRef.current?.focus(), n: () => canManage && setCreateOpen(true) });

  // ---- Data ----
  const roles = data.programs || [];
  const search = useInternSearch(state.search);
  const globalQuery = useInternSearch(query);
  const params = { ...listParams(state, search, globalQuery), ...(state.noBatch ? { noBatch: true } : batchParams(batch)) };
  const listQuery = useInternQuery("project.list", params);
  const summaryQuery = useInternQuery("project.list", { ...params, status: "all", page: 1, pageSize: 1 });
  // Projects without a batch don't show under one unless their interns do, so say they exist.
  const noBatchQuery = useInternQuery("project.list", { noBatch: true, status: "all", page: 1, pageSize: 1 }, { enabled: batch !== ALL_BATCHES && !state.noBatch });
  const noBatchCount = batch !== ALL_BATCHES && !state.noBatch ? noBatchQuery.data?.total || 0 : 0;
  const last = useRef(null), lastSummary = useRef(null);
  if (listQuery.data && listQuery.data !== last.current?.data) last.current = { scope, data: listQuery.data };
  if (summaryQuery.data) lastSummary.current = { scope, data: summaryQuery.data };
  const shown = pickListing(listQuery.data, last.current, scope);
  const listing = shown.data;
  const summary = pickListing(summaryQuery.data, lastSummary.current, scope).data;
  const stale = shown.stale || (Boolean(listing) && state.search.trim() !== search.trim());
  const projects = listing?.items || [];
  useEffect(() => {
    if (!listQuery.data || state.page <= 1) return;
    const lastPage = Math.max(1, Math.ceil(listQuery.data.total / state.size));
    if (state.page > lastPage) update({ page: lastPage }, true);
  }, [listQuery.data, state.page, state.size, update]);

  // People on the cards: the snapshot, plus whoever the list or the team picker brought in.
  const [peopleCache, setPeopleCache] = useState({});
  const rememberPeople = useCallback((records) => setPeopleCache((previous) => { const next = { ...previous }; for (const record of records) if (record?.id) next[record.id] = record; return next; }), []);
  const people = useMemo(() => {
    const map = new Map(data.applications.map((person) => [person.id, person]));
    Object.values(peopleCache).forEach((person) => map.set(person.id, person));
    for (const project of projects) for (const member of project.members || []) map.set(member.id, member);
    return map;
  }, [data.applications, peopleCache, projects]);
  const activeIds = useMemo(() => {
    const ids = new Set(data.interns.filter((intern) => intern.status === "Active").map((intern) => intern.applicationId));
    Object.values(peopleCache).forEach((person) => { if (person.internshipStatus === "Active") ids.add(person.id); });
    for (const project of projects) for (const intern of project.teamInterns || []) if (intern.status === "Active") ids.add(intern.applicationId);
    return ids;
  }, [data.interns, peopleCache, projects]);

  // ---- Create (unchanged form and rules) ----
  const projectRoles = roles.filter((program) => program.status === "published");
  const defaultRoleId = projectRoles[0]?.id || "software-engineer";
  const [createOpen, setCreateOpen] = useState(false);
  // Copies go into the batch on screen, so there has to be one. A copy has no interns yet, so a mentor couldn't open it.
  const [copyOpen, setCopyOpen] = useState(false);
  const canCopy = canManage && !isMentorAccount(account) && batch !== ALL_BATCHES;
  const [form, setForm] = useState(() => EMPTY_FORM(defaultRoleId));
  // The batch on screen, or the current one while every batch is shown.
  const formBatch = form.batch ?? (batch === ALL_BATCHES ? currentBatch : batch);
  const [formError, setFormError] = useState("");
  const [imported, setImported] = useState("");
  const [saving, setSaving] = useState(false);
  /** Fills the form from a Markdown file. Nothing is saved until "Create project". */
  async function importProject(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setFormError("");
    // Four bytes is the most one character can take.
    if (file.size > PLAN_MAX * 4) return setFormError("That file is too long. A project plan can have up to 100,000 characters.");
    let found;
    try { found = readProjectFile(await file.text(), file.name); } catch { return setFormError("That file couldn’t be read. Try another one."); }
    if (found.plan.length > PLAN_MAX) return setFormError("That file is too long. A project plan can have up to 100,000 characters.");
    if (!found.plan) return setFormError("That file has no text for a project plan.");
    const labels = { name: "project name", description: "description", plan: "plan", dueOn: "due date" };
    const filled = Object.keys(labels).filter((key) => found[key]);
    const replaced = filled.filter((key) => (form[key] || "").trim() && form[key].trim() !== found[key]);
    if (replaced.length && !window.confirm(`Replace the ${new Intl.ListFormat("en").format(replaced.map((key) => labels[key]))} you’ve entered with “${file.name}”?`)) return;
    setForm((current) => ({ ...current, ...Object.fromEntries(filled.map((key) => [key, found[key]])) }));
    const missing = Object.keys(labels).filter((key) => !found[key]);
    setImported(`Filled from ${file.name}. ${missing.length ? `Not in the file: ${missing.map((key) => labels[key]).join(", ")}. ` : ""}Check it, choose the team, then create the project.`);
  }
  async function saveNewProject(event) {
    event.preventDefault();
    if (saving) return;
    if (form.name.trim().length < 3) return setFormError("Enter a project name with at least 3 characters.");
    if (form.description.trim().length < 12) return setFormError("Describe the project in at least 12 characters.");
    if (!projectRoles.some((program) => program.id === form.programId)) return setFormError("Choose a valid internship program.");
    if (form.team.some((id) => !activeIds.has(id))) return setFormError("Team members must be active interns. Review your selection.");
    if (!form.dueOn) return setFormError("Choose a project due date.");
    setSaving(true);
    try {
      const project = await createProject({ ...form, batch: formBatch, name: form.name.trim(), description: form.description.trim(), team: [...new Set(form.team)], progress: 0, status: "In progress" });
      if (!project) return;
      setCreateOpen(false);
      setForm(EMPTY_FORM(defaultRoleId));
      setFormError("");
      setImported("");
      // Never leave the new project out of sight without saying where it went.
      if (state.noBatch) update({ noBatch: "" });
      notify(`${project.name} created${formBatch && batch !== ALL_BATCHES && formBatch !== batch ? ` in ${formBatch}` : ""}.${form.team.length ? " Its interns are being emailed about it now." : ""}`);
    } finally { setSaving(false); }
  }

  // ---- Recent contributions (from the snapshot) ----
  const [contributionSearch, setContributionSearch] = useState("");
  const [allContributions, setAllContributions] = useState(false);
  const projectName = (id) => projects.find((item) => item.id === id)?.name || (data.projects || []).find((item) => item.id === id)?.name || "";
  const contributions = (data.contributions || []).filter((contribution) => {
    const haystack = `${people.get(contribution.applicationId)?.name} ${projectName(contribution.projectId)} ${contribution.description}`.toLowerCase();
    return (!query || haystack.includes(query.toLowerCase())) && (!contributionSearch || haystack.includes(contributionSearch.toLowerCase()));
  });

  const tabs = statusTabs(summary?.counts);
  const roleItems = [{ value: "all", label: "All roles" }, ...roles.map((role) => ({ value: role.id, label: role.name.replace(/\s+Intern$/i, ""), count: summary?.counts?.programs?.[role.id] }))];
  const chips = filterChips(state, roles);
  const sortLabel = SORTS.find((sort) => sort.id === state.sort)?.label || SORTS[0].label;
  const loadingFirst = !listing && !listQuery.error;
  const open = (project) => { if (!stale) router.push(`/intern/dashboard/projects/${encodeURIComponent(project.id)}`); };

  return (
    <KitProvider>
      <div className={base.page}>
        <header className={base.header}>
          <div>
            <h1 className={base.title}>Projects</h1>
            <p className={base.subtitle}>Build together. Learn by doing. Make an impact. Each project has a role, a team of interns, a plan and a due date.</p>
          </div>
          {canManage && <div className={base.headerActions}>{canCopy && <Button icon={Copy} onClick={() => setCopyOpen(true)}>Copy from a batch</Button>}<Button variant="primary" icon={Plus} onClick={() => { setCreateOpen(true); setFormError(""); }}>New project</Button></div>}
        </header>

        <section className={styles.tiles} aria-label="Projects by status">
          {summary ? tabs.slice(0, 5).map((tab, index) => (
            <KpiTile key={tab.value} label={tab.value === "all" ? "All projects" : tab.label} value={tab.count || 0} tone={tab.value === "all" ? "blue" : STATUS_TONES[tab.value] || "teal"} stagger={index}
              selected={state.status === tab.value} onSelect={() => update({ status: state.status === tab.value && tab.value !== "all" ? "all" : tab.value })} />
          )) : Array.from({ length: 4 }, (_, index) => <Skeleton key={index} height={104} radius={18} />)}
        </section>

        <section className={cx(kitStyles.widget, base.listCard)} aria-labelledby="projects-list-title" aria-busy={listQuery.loading || listQuery.refreshing || undefined}>
          <h2 id="projects-list-title" className={kitStyles.srOnly}>Project list</h2>
          {(listQuery.refreshing || shown.stale) && <span className={base.progress} aria-hidden="true" />}
          <div className={base.scrollTabs}><Segmented label="Status" value={tabs.some((tab) => tab.value === state.status) ? state.status : ""} onChange={(status) => update({ status })} items={tabs} /></div>
          <div className={base.toolbar}>
            <SearchField ref={searchRef} className={base.search} value={state.search} onChange={(value) => update({ search: value })} placeholder="Search projects…" label="Search projects" shortcut="/" />
            {roles.length > 1 && <div className={base.scrollTabs}><Segmented label="Role" value={state.role} onChange={(role) => update({ role })} items={roleItems} /></div>}
            <div className={base.toolbarRight}>
              <Menu label="Sort projects" trigger={<Button icon={ArrowUpDown}>{sortLabel}</Button>} items={[
                { heading: "Sort by" },
                ...SORTS.map((sort) => ({ label: sort.label, icon: sort.id === state.sort ? Check : NoIcon, onSelect: () => update({ sort: sort.id }) })),
              ]} />
            </div>
          </div>
          {chips.length > 0 && (
            <div className={base.chipRow}>
              {chips.map((chip) => <FilterChip key={chip.key} label={chip.label} onRemove={() => update(chip.patch)}>{chip.label}</FilterChip>)}
              <button type="button" className={kitStyles.linkButton} onClick={() => update(clearedFilters())}>Clear all</button>
            </div>
          )}

          {noBatchCount > 0 && (
            <p className={styles.noBatch}>
              {noBatchCount === 1 ? "1 project has" : `${noBatchCount} projects have`} no batch yet.{" "}
              <button type="button" className={kitStyles.linkButton} onClick={() => update({ ...clearedFilters(), noBatch: "1" })}>Show {noBatchCount === 1 ? "it" : "them"}</button>
            </p>
          )}

          {listQuery.error && !listing ? <ErrorState message={typeof listQuery.error === "string" ? listQuery.error : "The projects couldn't load."} onRetry={listQuery.refresh} />
            : loadingFirst ? <div className={styles.grid}>{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} height={360} radius={22} />)}</div>
              : !projects.length ? (
                chips.length
                  ? <EmptyState icon={SearchX} title="No projects match" action={<Button onClick={() => update(clearedFilters())}>Clear filters</Button>}>Try another status, role or search.</EmptyState>
                  : <EmptyState icon={FolderKanban} title="No projects yet" action={canManage ? <Button variant="primary" icon={Plus} onClick={() => setCreateOpen(true)}>New project</Button> : null}>{isMentorAccount(account) ? "Projects of the interns you mentor appear here once an admin makes you a team’s mentor." : "Projects give interns a shared goal, a plan and tasks."}</EmptyState>
              ) : (
                <div className={styles.grid} data-stale={stale || undefined}>
                  {projects.map((project) => {
                    const due = dueState(project, now);
                    // Staff who only see project summaries get no team or description from the service.
                    const team = Array.isArray(project.team) ? project.team : [];
                    return (
                      <article key={project.id} className={styles.card}>
                        <button type="button" className={cx(art.projectCover, styles.cover)} data-art={project.art} onClick={() => open(project)} disabled={stale} aria-label={`Open ${project.name}`}>
                          <span className={art.coverEyebrow}><FolderKanban size={13} aria-hidden="true" /> {(project.program ? `${project.program.replace(/\s+Intern$/i, "")} project` : "Project").toUpperCase()}</span>
                          {project.art === "planet" ? <PlanetArtwork className={art.planetArt} /> : <GeometricArtwork kind={project.art} />}
                          <span className={art.coverStatus}><StatusBadge status={project.status} /></span>
                        </button>
                        <div className={styles.body}>
                          <h3 className={styles.name}><Link href={`/intern/dashboard/projects/${encodeURIComponent(project.id)}`} aria-disabled={stale || undefined} tabIndex={stale ? -1 : undefined} onClick={(event) => { if (stale) event.preventDefault(); }}>{project.name}</Link></h3>
                          {project.description && <p className={styles.description}>{project.description}</p>}
                          <div className={styles.meta}>
                            <TrackBadge programId={project.programId} label={project.program} />
                            {(batch === ALL_BATCHES || state.noBatch) && project.batch && <span>{project.batch}</span>}
                            {Array.isArray(project.team) && <span>{team.length} {team.length === 1 ? "member" : "members"}</span>}
                          </div>
                          <div className={styles.progressRow}>
                            <span>Progress</span><strong>{project.progress}%</strong>
                          </div>
                          <Meter value={project.progress || 0} max={100} tone={project.progress >= 100 ? "green" : "blue"} label={`${project.name}: ${project.progress || 0}% done`} />
                          <div className={styles.footer}>
                            <span className={styles.avatars} aria-label={`${team.length} team members`}>
                              {team.slice(0, 4).map((id) => { const person = people.get(id); return <Avatar key={id} name={person?.name || "Intern"} initials={person?.initials} color={person?.avatarColor} size={28} />; })}
                              {team.length > 4 && <span className={styles.more}>+{team.length - 4}</span>}
                              {!team.length && Array.isArray(project.team) && <span className={styles.muted}>Team forming</span>}
                            </span>
                            <span className={styles.due}>
                              {project.dueOn && <span>Due {formatDay(project.dueOn)}</span>}
                              {due && <span className={cx(kitStyles.toned, styles.dueTag)} data-tone={due.tone}>{due.label}</span>}
                            </span>
                          </div>
                          <div className={styles.plan}><ProjectPlan project={project} canEdit={canManage && !stale} /></div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
          {listing && listing.total > 0 && (
            <Pager page={state.page} size={state.size} total={listing.total} sizes={PAGE_SIZES} summary={`Showing ${(state.page - 1) * state.size + 1}–${Math.min(listing.total, state.page * state.size)} of ${listing.total}`}
              onPage={(page) => update({ page }, true)} onSize={(size) => update({ size })} />
          )}
        </section>

        <Widget id="contributions" title="Recent contributions" icon={Sparkles} info="What interns handed in lately, across projects."
          actions={contributions.length > 4 ? <button type="button" className={kitStyles.linkButton} onClick={() => setAllContributions((value) => !value)}>{allContributions ? "Show fewer" : `Show all ${contributions.length}`}</button> : null}
          status={contributions.length || contributionSearch ? "ready" : "empty"} empty={<EmptyState icon={Sparkles} title="No contributions yet">Hand-ins on project tasks appear here.</EmptyState>}>
          <SearchField className={styles.contributionSearch} value={contributionSearch} onChange={setContributionSearch} placeholder="Search name, project or note…" label="Search contributions" />
          {contributions.length ? (
            <ul className={styles.contributions}>
              {contributions.slice(0, allContributions ? contributions.length : 4).map((contribution) => {
                const person = people.get(contribution.applicationId);
                const name = projectName(contribution.projectId);
                return (
                  <li key={contribution.id}>
                    <Avatar name={person?.name || "Intern"} initials={person?.initials} color={person?.avatarColor} size={34} />
                    <span className={styles.contributionText}>
                      <strong>{person?.name || "Intern"}</strong>
                      <span>{contribution.description}</span>
                      {name && <Link href={`/intern/dashboard/projects/${encodeURIComponent(contribution.projectId)}`}>{name}</Link>}
                    </span>
                    {contribution.occurredOn ? <RelativeTime value={contribution.occurredOn} className={styles.when} /> : <span className={styles.when}>{contribution.time}</span>}
                  </li>
                );
              })}
            </ul>
          ) : <EmptyState icon={SearchX} title="No contributions match">Try a different name, project or keyword.</EmptyState>}
        </Widget>
      </div>

      <Modal open={createOpen} onOpenChange={setCreateOpen} title="Create a new project" description="Give your team a shared goal and a place to build." className={art.projectModal}>
        <form onSubmit={saveNewProject}>
          <div className={art.projectImport}>
            <label className={art.projectImportButton}>
              <FileUp size={16} aria-hidden="true" /> Import .md
              <input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" onChange={(event) => void importProject(event)} disabled={saving} />
            </label>
            <p role="status">{imported || "Fill the form from a Markdown file: its heading becomes the name, its first paragraph the description, and the rest the plan. Add a line like “Due: 2027-01-15” for the date."}</p>
          </div>
          <div className={art.projectColumns}>
            <div className={art.projectColumn}>
              <label className={common.field}>Project name
                <input value={form.name} maxLength={100} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="e.g. Student Learning Platform" required minLength={3} />
              </label>
              <label className={common.field}>Description
                <textarea rows={4} value={form.description} maxLength={600} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="What will your team build?" required minLength={12} />
              </label>
              <label className={`${common.field} ${art.projectPlanField}`}>Project plan (Markdown, optional)
                <textarea rows={12} maxLength={100000} value={form.plan || ""} onChange={(event) => setForm({ ...form, plan: event.target.value })} />
              </label>
              <label className={art.projectCheck}>
                <input type="checkbox" checked={form.planVisibleToInterns !== false} onChange={(event) => setForm({ ...form, planVisibleToInterns: event.target.checked })} />
                Plan visible to interns
              </label>
            </div>
            <div className={art.projectColumn}>
              <div className={common.formGrid}>
                <label className={common.field}>Internship program
                  <select value={form.programId} onChange={(event) => setForm({ ...form, programId: event.target.value })}>
                    {projectRoles.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
                  </select>
                </label>
                <label className={common.field}>Due date
                  <input type="date" value={form.dueOn} onChange={(event) => setForm({ ...form, dueOn: event.target.value })} required />
                </label>
                <label className={common.field}>Batch
                  <select value={formBatch} onChange={(event) => setForm({ ...form, batch: event.target.value })}>
                    <BatchOptions batches={batches} value={formBatch} />
                  </select>
                </label>
                <label className={common.field}>Cover artwork
                  <select value={form.art} onChange={(event) => setForm({ ...form, art: event.target.value })}>
                    <option value="planet">Orbital planet</option>
                    <option value="cube">Prismatic cube</option>
                    <option value="sphere">Connected sphere</option>
                  </select>
                </label>
                <HandInFields handIn={form.handIn} required={form.handInRequired} field={`${common.field} ${common.fullWidth}`} check={`${art.projectCheck} ${common.fullWidth}`} onChange={(patch) => setForm({ ...form, ...patch })} />
              </div>
              <OtherBatchNote batch={formBatch} ids={form.team} people={people} interns={data.interns} />
              <TeamPicker batch={formBatch} onPeople={rememberPeople} selected={form.team} onChange={(team) => setForm({ ...form, team })} />
            </div>
          </div>
          <div className={art.projectFooter}>
            {formError && <p role="alert" className={common.error}>{formError}</p>}
            <LegacyButton variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</LegacyButton>
            <LegacyButton type="submit" disabled={saving}><Plus size={15} /> {saving ? "Creating…" : "Create project"}</LegacyButton>
          </div>
        </form>
      </Modal>
      {copyOpen && canCopy && <CopyProjectsDialog batch={batch} batches={batches} onClose={() => setCopyOpen(false)} onCopied={() => { update(clearedFilters()); listQuery.refresh(); summaryQuery.refresh(); }} />}
      {/* Screen readers hear when a filter is applied. */}
      <p className={kitStyles.srOnly} aria-live="polite">{listing ? `${listing.total} ${listing.total === 1 ? "project" : "projects"}` : ""}</p>
    </KitProvider>
  );
}
