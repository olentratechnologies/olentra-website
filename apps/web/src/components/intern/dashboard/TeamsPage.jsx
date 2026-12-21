"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Archive, ArrowLeft, ArrowRight, CircleAlert, Download, Plus, SearchX, Settings2, Shuffle, Sparkles, UsersRound } from "lucide-react";
import { useInternship } from "../InternshipProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import { canManageTeams, hasStaffPermission } from "./staffAccess";
import { isMentorAccount } from "@/lib/intern/mentoring.mjs";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, Modal, Pagination, SearchBox, exportCsv } from "./DashboardUI";
import { pickListing } from "@/lib/intern/offers-model.mjs";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import { PAGE_SIZE, averageScore, batchTiles, coverage, readListState, teamProgress, teamSkills, writeListState } from "@/lib/intern/teams-model.mjs";
import { ALL_BATCHES } from "@/lib/intern/batch-scope.mjs";
import { useBatchScope } from "./BatchScope";
import { buildTeams, spreadMentors } from "@/lib/intern/team-setup.mjs";
import StandupPlanner, { useStandupPlanner } from "./StandupPlanner";
import {
  Avatar as KitAvatar, Button as KitButton, EmptyState as KitEmptyState, ErrorState, IconButton, KitProvider, KpiTile, Meter, Pager, Pill, SearchField, Segmented, Skeleton,
  Widget, cx, kitStyles, useHotkeys,
} from "./kit";
import common from "./pages.module.css";
import base from "./workspace-page.module.css";
import styles from "./teams.module.css";

const LEFTOVER_OPTIONS = [
  { id: "smaller", label: "Make a smaller team", hint: "The extra interns form one smaller team." },
  { id: "spread", label: "Add them to existing teams", hint: "A few teams get one extra member." },
  { id: "individual", label: "Let them work on their own", hint: "Each can still get a mentor, a project and a standup of their own." },
];
const MIX_OPTIONS = [
  { id: "random", label: "Random" },
  { id: "alphabetical", label: "Alphabetical" },
  { id: "college", label: "Mix colleges in each team" },
  // Needs résumé scores, so only for staff who may see intern profiles.
  { id: "strength", label: "Balance strength (résumé scores)", profiles: true },
];
const teamHref = id => `/intern/dashboard/teams/${encodeURIComponent(id)}`;

/** Batch options: every batch with active interns, showing how many still need a team. */
function BatchSelect({ batches, value, onChange, label = "Batch", allLabel }) {
  return <label className={common.field}>{label}
    <select value={value} onChange={event => onChange(event.target.value)}>
      {allLabel && <option value="all">{allLabel}</option>}
      {batches.map(item => <option key={item.batch || "none"} value={item.batch}>{item.batch || "No batch"} · {item.unassigned} without a team</option>)}
    </select>
  </label>;
}

function TeamSettingsDialog({ settings, onClose }) {
  const { commands, notify } = useInternship();
  const [size, setSize] = useState(settings.size);
  const [leftover, setLeftover] = useState(settings.leftover);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event) {
    event.preventDefault();
    const value = Number(size);
    if (!Number.isInteger(value) || value < 1 || value > 50) { setError("Choose a team size from 1 to 50."); return; }
    setBusy(true);
    const result = await commands.teamCommand("team.settings.save", { size: value, leftover });
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    notify("Team settings saved.");
    onClose();
  }
  return <Modal open onOpenChange={open => { if (!open && !busy) onClose(); }} title="Team settings" description="Defaults for building teams. You can still change them each time.">
    <form onSubmit={save} className={styles.stack}>
      <label className={common.field}>Usual team size
        <input type="number" min="1" max="50" value={size} onChange={event => setSize(event.target.value)} />
        <span className={common.muted}>A single team can still be larger or smaller.</span>
      </label>
      <fieldset className={styles.choices}>
        <legend>When interns don’t divide evenly</legend>
        {LEFTOVER_OPTIONS.map(option => <label key={option.id} className={styles.choice} data-checked={leftover === option.id}>
          <input type="radio" name="leftover-default" checked={leftover === option.id} onChange={() => setLeftover(option.id)} />
          <span><strong>{option.label}</strong><small>{option.hint}</small></span>
        </label>)}
      </fieldset>
      {error && <p role="alert" className={common.error}>{error}</p>}
      <div className={common.formActions}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save settings"}</Button>
      </div>
    </form>
  </Modal>;
}

/** Pick interns who aren't in a team yet. */
function UnassignedPicker({ batch, selected, onChange }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const term = useInternSearch(search);
  const query = useInternQuery("team.unassigned", { batch: batch || "all", search: term, page, pageSize: 20 });
  const items = query.data?.items || [];
  return <fieldset className={styles.picker}>
    <legend>Interns without a team <span>{selected.length} selected</span></legend>
    <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search interns..." />
    <QueryStatus query={query} label="interns" />
    <ul className={styles.pickList}>
      {items.map(person => <li key={person.id}><label>
        <input type="checkbox" checked={selected.includes(person.id)} onChange={event => onChange(event.target.checked ? [...selected, person.id] : selected.filter(id => id !== person.id))} />
        <Avatar person={person} size={28} />
        <span><strong>{person.name}</strong><small>{[person.college, person.batch].filter(Boolean).join(" · ")}</small><PersonSkills person={person} /></span>
      </label></li>)}
      {query.data && !items.length && <li className={common.muted}>{term ? "No interns match this search." : "Everyone in this batch is already in a team."}</li>}
    </ul>
    {query.data?.total > 20 && <Pagination page={page} pageSize={20} total={query.data.total} onChange={setPage} />}
  </fieldset>;
}

function NewTeamDialog({ batches, initialBatch = "all", onClose }) {
  const { commands, notify } = useInternship();
  const [name, setName] = useState("");
  // Starts in the top-bar batch when it has active interns.
  const [batch, setBatch] = useState(batches.find(item => item.batch === initialBatch)?.batch ?? batches[0]?.batch ?? "");
  const [members, setMembers] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function create(event) {
    event.preventDefault();
    if (!name.trim()) { setError("Give the team a name."); return; }
    setBusy(true);
    const result = await commands.teamCommand("team.create", { name: name.trim(), batch, members });
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    notify(`${name.trim()} created.`);
    onClose(result.data.ids?.[0]);
  }
  return <Modal open onOpenChange={open => { if (!open && !busy) onClose(); }} title="New team" description="Create one team and choose its members. You can add more members later." className={styles.wideDialog}>
    <form onSubmit={create} className={styles.stack}>
      <div className={common.formGrid}>
        <label className={common.field}>Team name<input value={name} maxLength={80} placeholder="e.g. Orion" onChange={event => setName(event.target.value)} /></label>
        <BatchSelect batches={batches} value={batch} onChange={value => { setBatch(value); setMembers([]); }} />
      </div>
      <UnassignedPicker batch={batch} selected={members} onChange={setMembers} />
      {error && <p role="alert" className={common.error}>{error}</p>}
      <div className={common.formActions}>
        <Button variant="ghost" disabled={busy} onClick={() => onClose()}>Cancel</Button>
        <Button type="submit" disabled={busy}><Plus size={15} /> {busy ? "Creating…" : `Create team${members.length ? ` with ${members.length}` : ""}`}</Button>
      </div>
    </form>
  </Modal>;
}

/**
 * Build teams for a whole batch: choose, preview and adjust, then (for admins) choose mentors,
 * projects and standups, and create everything at once. If anything can't be saved, nothing is.
 */
function BuildTeamsDialog({ batches, initialBatch = "all", settings, programs, onClose }) {
  const { commands, notify } = useInternship();
  const firstWithInterns = batches.find(item => item.batch === initialBatch) || batches.find(item => item.unassigned > 0) || batches[0];
  const [form, setForm] = useState({ batch: firstWithInterns?.batch ?? "", program: "all", size: settings.size, leftover: settings.leftover, mix: "random", prefix: "Team", seed: 1 });
  const [plan, setPlan] = useState(null);
  // "setup" comes after the preview: mentors, projects and standups.
  const [step, setStep] = useState("teams");
  const [choices, setChoices] = useState(null);
  const { account } = useInternship();
  const isAdmin = account?.staffRole === "admin";
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (name, value) => setForm(current => ({ ...current, [name]: value }));
  const selectedBatch = batches.find(item => item.batch === form.batch);

  async function preview(seed = form.seed) {
    const size = Number(form.size);
    if (!Number.isInteger(size) || size < 1 || size > 50) { setError("Choose a team size from 1 to 50."); return; }
    setBusy(true); setError("");
    const result = await commands.teamRead("team.plan", { ...form, size, seed });
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    if (!result.data.total) { setError("Everyone in this batch is already in a team."); return; }
    setForm(current => ({ ...current, seed }));
    setPlan({ teams: result.data.teams.map((team, index) => ({ key: index, name: team.name, members: team.members })), individuals: result.data.individuals, total: result.data.total });
  }
  function move(person, fromKey, toKey) {
    setPlan(current => {
      const teams = current.teams.map(team => ({ ...team, members: team.members.filter(member => member.id !== person.id) }));
      let individuals = current.individuals.filter(member => member.id !== person.id);
      if (toKey === "individual") individuals = [...individuals, person];
      else if (toKey === "new") teams.push({ key: Math.max(-1, ...teams.map(team => team.key)) + 1, name: `${form.prefix || "Team"} ${teams.length + 1}`, members: [person] });
      else teams.find(team => team.key === Number(toKey)).members.push(person);
      return { ...current, teams, individuals };
    });
  }
  function next() {
    if (!plan.teams.some(team => team.members.length) && !plan.individuals.length) { setError("There are no teams to create."); return; }
    if (plan.teams.some(team => team.members.length && !team.name.trim())) { setError("Give every team a name."); return; }
    setError(""); setStep("setup");
  }
  async function create(extras = null) {
    const teams = buildTeams(plan, extras);
    if (!teams.length) { setError("There are no teams to create."); return; }
    if (teams.some(team => !team.name)) { setError("Give every team a name."); return; }
    setBusy(true); setError("");
    const result = await commands.teamCommand("team.createMany", { batch: form.batch, program: form.program === "all" ? "" : form.program, teams });
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    const built = teams.filter(team => !team.solo).length, alone = plan.individuals.length;
    notify(`${built} ${built === 1 ? "team" : "teams"} created${alone ? `; ${alone} ${alone === 1 ? "intern works" : "interns work"} on their own` : ""}.${result.data.standups ? ` ${result.data.standups} ${result.data.standups === 1 ? "standup is" : "standups are"} planned.` : ""}`);
    onClose();
    // Projects come from the library next: teams first, or individuals when there are only those.
    if (extras?.projects === "library") router.push(`/intern/dashboard/project-library${built ? "?view=team" : ""}`);
  }

  const sizes = plan?.teams.filter(team => team.members.length).map(team => team.members.length) || [];
  return <Modal open onOpenChange={open => { if (!open && !busy) onClose(); }} title="Build teams" description={step === "setup" ? "Choose mentors, projects and standups now, or leave any of them for later." : plan ? "Check the teams. Rename them or move interns before creating." : "Split a batch into teams in one go."} className={styles.wideDialog}>
    {!plan ? <form className={styles.stack} onSubmit={event => { event.preventDefault(); void preview(); }}>
      <div className={common.formGrid}>
        <BatchSelect batches={batches} value={form.batch} onChange={value => set("batch", value)} />
        <label className={common.field}>Program
          <select value={form.program} onChange={event => set("program", event.target.value)}>
            <option value="all">All programs</option>
            {programs.map(program => <option key={program.id} value={program.name}>{program.name}</option>)}
          </select>
        </label>
        <label className={common.field}>Team size<input type="number" min="1" max="50" value={form.size} onChange={event => set("size", event.target.value)} /></label>
        <label className={common.field}>Team names start with<input value={form.prefix} maxLength={40} onChange={event => set("prefix", event.target.value)} /></label>
      </div>
      {selectedBatch && <p className={styles.estimate}>{estimate(selectedBatch.unassigned, Number(form.size), form.leftover)}</p>}
      <fieldset className={styles.choices}>
        <legend>When interns don’t divide evenly</legend>
        {LEFTOVER_OPTIONS.map(option => <label key={option.id} className={styles.choice} data-checked={form.leftover === option.id}>
          <input type="radio" name="leftover" checked={form.leftover === option.id} onChange={() => set("leftover", option.id)} />
          <span><strong>{option.label}</strong><small>{option.hint}</small></span>
        </label>)}
      </fieldset>
      <label className={common.field}>How to mix interns
        <select value={form.mix} onChange={event => set("mix", event.target.value)}>
          {MIX_OPTIONS.filter(option => !option.profiles || hasStaffPermission(account, "interns.profiles")).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      {error && <p role="alert" className={common.error}>{error}</p>}
      <div className={common.formActions}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? "Preparing…" : "Preview teams"} <ArrowRight size={15} /></Button>
      </div>
    </form> : step === "setup" ? <TeamSetupStep plan={plan} choices={choices} onChoices={setChoices} busy={busy} error={error} onBack={() => { setStep("teams"); setError(""); }} onCreate={create} /> : <div className={styles.stack}>
      <p className={styles.estimate}><Sparkles size={14} aria-hidden="true" /> {plan.total} {plan.total === 1 ? "intern" : "interns"} → {[sizes.length ? `${sizes.length} ${sizes.length === 1 ? "team" : "teams"} (${describeSizes(sizes)})` : "", plan.individuals.length ? `${plan.individuals.length} working on their own` : ""].filter(Boolean).join(", ")}.</p>
      <PlanPreview plan={plan} onRename={(key, name) => setPlan(current => ({ ...current, teams: current.teams.map(item => item.key === key ? { ...item, name } : item) }))} onMove={move} />
      {error && <p role="alert" className={common.error}>{error}</p>}
      <div className={common.formActions}>
        <Button variant="ghost" disabled={busy} onClick={() => { setPlan(null); setError(""); }}>Back</Button>
        <Button variant="secondary" disabled={busy || form.mix === "alphabetical"} onClick={() => preview(form.seed + 1)}><Shuffle size={14} /> Reshuffle</Button>
        {isAdmin ? <Button disabled={busy} onClick={next}>Next: mentors and standups <ArrowRight size={15} /></Button>
          : <Button disabled={busy} onClick={() => create()}>{busy ? "Creating…" : `Create ${sizes.length} ${sizes.length === 1 ? "team" : "teams"}`}</Button>}
      </div>
    </div>}
  </Modal>;
}

const PROJECT_CHOICES = [
  { id: "library", label: "Pick from the project library next", hint: "Opens suggestions for these teams once they’re created." },
  { id: "existing", label: "Choose existing projects", hint: "One per team, below." },
  { id: "later", label: "Decide later", hint: "Standups wait until a team has a project." },
];

function createLabel(rows) {
  const alone = rows.filter(row => row.solo).length, count = rows.length - alone;
  const people = `${alone} ${alone === 1 ? "intern" : "interns"}`;
  return !count ? `Set up ${people}` : `Create ${count} ${count === 1 ? "team" : "teams"}${alone ? ` and set up ${people}` : ""}`;
}

/** Who mentors each team, what it works on and when it meets. Everything here is optional. */
function TeamSetupStep({ plan, choices, onChoices, busy, error, onBack, onCreate }) {
  const mentorsQuery = useInternQuery("staff.mentors", {});
  const setup = useInternQuery("attendance.setup", {});
  const projectsQuery = useInternQuery("project.list", { page: 1, pageSize: 100, status: "all" });
  const mentors = mentorsQuery.data || [];
  const state = choices || { mentors: "spread", one: "", each: {}, projects: "library", project: {}, standups: true, alone: true };
  const set = patch => onChoices({ ...state, ...patch });
  const rows = [
    ...plan.teams.filter(team => team.members.length).map(team => ({ key: `team-${team.key}`, name: team.name, memberCount: team.members.length })),
    ...(state.alone ? plan.individuals.map(person => ({ key: `solo-${person.id}`, name: person.name, memberCount: 1, solo: true })) : []),
  ];
  const connected = setup.data?.connection?.zoom && setup.data?.connection?.linkKey, host = setup.data?.standupHost?.hostEmail;
  const canMeet = Boolean(connected && host);
  const planner = useStandupPlanner(rows, canMeet && state.standups);
  const mentorOf = state.mentors === "spread" ? spreadMentors(rows, mentors) : state.mentors === "one" ? Object.fromEntries(rows.map(row => [row.key, state.one])) : state.mentors === "each" ? state.each : {};
  const open = (projectsQuery.data?.items || []).filter(project => project.status !== "Completed");
  const standups = canMeet && state.standups;
  const waiting = standups ? rows.filter(row => !mentorOf[row.key]).length : 0;
  const incomplete = state.mentors === "one" && !state.one;
  return <div className={styles.stack}>
    {plan.individuals.length > 0 && <label className={styles.choice} data-checked={state.alone}>
      <input type="checkbox" checked={state.alone} onChange={event => set({ alone: event.target.checked })} />
      <span><strong>Include the {plan.individuals.length === 1 ? "intern" : `${plan.individuals.length} interns`} working on their own</strong><small>Each gets a mentor and a standup just for them. Otherwise they’re left without either.</small></span>
    </label>}

    <fieldset className={styles.setupSection}>
      <legend>Mentors</legend>
      <QueryStatus query={mentorsQuery} label="mentors" compact />
      {mentorsQuery.data && !mentors.length ? <p className={common.muted}>There are no mentors yet. Invite them from <Link href="/intern/dashboard/staff">Staff &amp; Roles</Link>, then choose them on each team.</p> : <>
        <select aria-label="How to assign mentors" value={state.mentors} onChange={event => set({ mentors: event.target.value, ...(event.target.value === "each" ? { each: mentorOf } : {}) })}>
          <option value="spread">{mentors.length === 1 ? `${mentors[0].name} for everyone` : `Share teams evenly between all ${mentors.length || ""} mentors`}</option>
          <option value="one">One mentor for everyone</option>
          <option value="each">Choose for each team</option>
          <option value="later">Decide later</option>
        </select>
        {state.mentors === "one" && <select aria-label="Mentor for everyone" value={state.one} onChange={event => set({ one: event.target.value })}>
          <option value="">Choose a mentor</option>
          {mentors.map(mentor => <option key={mentor.id} value={mentor.id}>{mentor.name}</option>)}
        </select>}
      </>}
    </fieldset>

    <fieldset className={styles.choices}>
      <legend>Projects</legend>
      {PROJECT_CHOICES.map(option => <label key={option.id} className={styles.choice} data-checked={state.projects === option.id}>
        <input type="radio" name="team-projects" checked={state.projects === option.id} onChange={() => set({ projects: option.id })} />
        <span><strong>{option.label}</strong><small>{option.hint}</small></span>
      </label>)}
    </fieldset>

    {(state.mentors === "each" || (state.mentors === "spread" && mentors.length > 0) || state.projects === "existing") && <ul className={styles.setupRows}>
      {rows.map(row => <li key={row.key}>
        <span><strong>{row.name}</strong><small>{row.solo ? "On their own" : `${row.memberCount} ${row.memberCount === 1 ? "person" : "people"}`}</small></span>
        {state.mentors !== "later" && state.mentors !== "one" && <select aria-label={`Mentor for ${row.name}`} value={mentorOf[row.key] || ""} onChange={event => set({ mentors: "each", each: { ...mentorOf, [row.key]: event.target.value } })}>
          <option value="">No mentor</option>
          {mentors.map(mentor => <option key={mentor.id} value={mentor.id}>{mentor.name}</option>)}
        </select>}
        {state.projects === "existing" && <select aria-label={`Project for ${row.name}`} value={state.project[row.key] || ""} onChange={event => set({ project: { ...state.project, [row.key]: event.target.value } })}>
          <option value="">No project</option>
          {open.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>}
      </li>)}
    </ul>}

    <fieldset className={styles.setupSection}>
      <legend>Standups</legend>
      <QueryStatus query={setup} label="standup setup" compact />
      {setup.data && !canMeet ? <p className={common.muted}>{connected ? "First choose the Zoom account that hosts standups" : "Zoom isn’t connected to the portal yet. Finish the setup"} on the <Link href="/intern/dashboard/attendance">Attendance page</Link>. You can set standups up for every team there later.</p> : <label className={styles.choice} data-checked={state.standups}>
        <input type="checkbox" checked={state.standups} disabled={!canMeet} onChange={event => set({ standups: event.target.checked })} />
        <span><strong>Set up a standup for each</strong><small>The portal creates the Zoom meetings, links and calendar invites. Each starts once it has a mentor and a project.</small></span>
      </label>}
      {standups && rows.length > 0 && <StandupPlanner planner={planner} />}
      {waiting > 0 && <p className={styles.setupNote}><CircleAlert size={15} aria-hidden="true" /> {waiting === rows.length ? "These standups" : `${waiting} of these standups`} will wait until a mentor is chosen.</p>}
    </fieldset>

    {error && <p role="alert" className={common.error}>{error}</p>}
    <div className={common.formActions}>
      <Button variant="ghost" disabled={busy} onClick={onBack}><ArrowLeft size={15} /> Back</Button>
      <Button disabled={busy || !rows.length || incomplete || !setup.data || (standups && !planner.ready)} onClick={() => onCreate({
        alone: state.alone, projects: state.projects, mentors: mentorOf, project: state.projects === "existing" ? state.project : {},
        standups: standups ? Object.fromEntries(planner.items.map(({ key, ...slot }) => [key, slot])) : {},
      })}>{busy ? "Creating…" : createLabel(rows)}</Button>
    </div>
  </div>;
}

/** The editable preview of planned teams: rename teams and move interns before anything is created. */
export function PlanPreview({ plan, onRename, onMove }) {
  const move = onMove;
  return <>
    <div className={styles.previewGrid}>
        {plan.teams.map(team => <section key={team.key} className={styles.previewTeam} aria-label={team.name}>
          <label className={styles.previewName}><span className={styles.srOnly}>Team name</span>
            <input value={team.name} maxLength={80} onChange={event => onRename(team.key, event.target.value)} />
            <span className={styles.count}>{team.members.length}</span>
          </label>
          <TeamSkillMix members={team.members} />
          <ul>{team.members.map(person => <li key={person.id}>
            <span><strong>{person.name}{typeof person.aiScore === "number" && <em className={styles.personScore} title="Résumé score">{person.aiScore.toFixed(1)}</em>}</strong>{person.college && <small>{person.college}</small>}<PersonSkills person={person} /></span>
            <MoveSelect person={person} plan={plan} fromKey={team.key} onMove={move} />
          </li>)}</ul>
          {!team.members.length && <p className={common.muted}>Empty. This team won’t be created.</p>}
        </section>)}
        {plan.individuals.length > 0 && <section className={styles.previewTeam} data-individual="true" aria-label="Working on their own">
          <div className={styles.previewName}><strong>Working on their own</strong><span className={styles.count}>{plan.individuals.length}</span></div>
          <ul>{plan.individuals.map(person => <li key={person.id}>
            <span><strong>{person.name}</strong>{person.college && <small>{person.college}</small>}<PersonSkills person={person} /></span>
            <MoveSelect person={person} plan={plan} fromKey="individual" onMove={move} />
          </li>)}</ul>
        </section>}
      </div>
  </>;
}

/** One person's skills as small chips (present only for staff who may see intern profiles). */
function PersonSkills({ person, limit = 4 }) {
  const skills = Array.isArray(person.skills) ? person.skills : [];
  if (!skills.length) return null;
  return <span className={styles.skillChips} aria-label={`Skills: ${skills.join(", ")}`}>
    {skills.slice(0, limit).map(skill => <i key={skill}>{skill}</i>)}
    {skills.length > limit && <i>+{skills.length - limit}</i>}
  </span>;
}

/** What a planned team covers between its members, so teams can be balanced before they're created. */
function TeamSkillMix({ members }) {
  const mix = teamSkills(members);
  const average = averageScore(members);
  if (!mix.length && average === null) return null;
  return <p className={styles.skillMix}>
    {average !== null && <em className={styles.teamAverage} title="Average résumé score of the members who have one">Avg {average.toFixed(1)}</em>}
    {mix.length > 0 && <><span>Covers</span> {mix.map(({ skill, count }) => <b key={skill}>{skill}{count > 1 ? ` ×${count}` : ""}</b>)}</>}
  </p>;
}

function MoveSelect({ person, plan, fromKey, onMove }) {
  return <label className={styles.moveSelect}><span className={styles.srOnly}>Move {person.name} to</span>
    <select value="" onChange={event => event.target.value && onMove(person, fromKey, event.target.value)}>
      <option value="">Move…</option>
      {plan.teams.filter(team => team.key !== fromKey).map(team => <option key={team.key} value={team.key}>{team.name || "Unnamed team"}</option>)}
      <option value="new">A new team</option>
      {fromKey !== "individual" && <option value="individual">Work on their own</option>}
    </select>
  </label>;
}

function describeSizes(sizes) {
  const counts = new Map();
  for (const size of sizes) counts.set(size, (counts.get(size) || 0) + 1);
  return [...counts].sort((a, b) => b[0] - a[0]).map(([size, count]) => `${count} of ${size}`).join(", ");
}
function estimate(count, size, leftover) {
  if (!count) return "Everyone in this batch is already in a team.";
  if (!Number.isInteger(size) || size < 1) return `${count} interns without a team.`;
  const full = Math.floor(count / size), rest = count % size;
  if (!full) return leftover === "individual" ? `${count} interns: fewer than one team, so they’ll work on their own.` : `${count} interns: one team of ${count}.`;
  if (!rest) return `${count} interns → ${full} teams of ${size}.`;
  if (leftover === "smaller") return `${count} interns → ${full} teams of ${size} and 1 team of ${rest}.`;
  if (leftover === "individual") return `${count} interns → ${full} teams of ${size}; ${rest} work on their own.`;
  return `${count} interns → ${full} teams, ${rest} of them with ${size + 1} members.`;
}

/** One team: members, batch and role, projects, mentor and task progress. */
export function TeamCard({ team, usualSize, disabled = false }) {
  const shown = team.members.slice(0, 6);
  const percent = teamProgress(team);
  return <article className={styles.card} data-disabled={disabled || undefined}>
    <div className={styles.cardTop}>
      <h2><Link href={teamHref(team.id)} aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : undefined} onClick={event => { if (disabled) event.preventDefault(); }}>{team.name}</Link></h2>
      {team.status === "Archived" ? <Pill tone="neutral" dot={false}>Archived</Pill> : team.memberCount > usualSize && <Pill tone="warning" dot={false}>Above usual size</Pill>}
    </div>
    <p className={styles.meta}>{[team.batch || "No batch", team.program].filter(Boolean).join(" · ")}</p>
    <div className={styles.avatars} aria-label={`${team.memberCount} members`}>
      {shown.map(member => <KitAvatar key={member.id} name={member.name} initials={member.initials} color={member.avatarColor} size={30} />)}
      {team.memberCount > shown.length && <span className={styles.more}>+{team.memberCount - shown.length}</span>}
      <span className={styles.memberCount}>{team.memberCount} {team.memberCount === 1 ? "member" : "members"}</span>
    </div>
    <div className={styles.projects}>
      {team.projects.length ? team.projects.map(project => <Link key={project.id} className={styles.projectChip} href={`/intern/dashboard/projects/${encodeURIComponent(project.id)}`}>{project.name}</Link>) : <span className={styles.noProject}>No project yet</span>}
    </div>
    {team.mentorName && <p className={styles.meta}>Mentor: {team.mentorName}</p>}
    {percent !== null && <div className={styles.progress}>
      <span className={styles.progressLabel}><span>Tasks approved</span><strong>{team.progress.approved} of {team.progress.total}</strong></span>
      <Meter value={percent} max={100} tone={percent >= 100 ? "green" : "blue"} label={`${team.name}: ${percent}% of tasks approved`} />
    </div>}
    <Link className={styles.cardLink} href={teamHref(team.id)} aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : undefined} onClick={event => { if (disabled) event.preventDefault(); }}>Open team <ArrowRight size={13} aria-hidden="true" /></Link>
  </article>;
}

/**
 * Teams: batch tiles (who still needs a team), Active / Archived, batch and search, all kept in the
 * address bar, and the team cards. Build teams, New team and Team settings open the same dialogs as
 * before. While another filter loads, the cards on screen stay but can't be opened; another
 * account's or Test mode's never show.
 */
export default function TeamsPage() {
  const { data, account, commands, notify, testMode } = useInternship();
  // Teams belong to one batch: the top-bar batch (the tiles below switch it too). Teams can mix
  // full-time and part-time interns, so there's no schedule level here.
  const { batch: topBatch, setBatch } = useBatchScope();
  const batch = topBatch === ALL_BATCHES ? "all" : topBatch;
  const canManage = canManageTeams(account);
  const scope = `${internQueryScope(account, testMode)}|${batch}`;
  const searchParams = useSearchParams();
  const [state, setState] = useState(() => readListState(searchParams.toString()));
  const update = useCallback((patch, keepPage = false) => setState(current => ({ ...current, ...patch, page: keepPage ? (patch.page ?? current.page) : 1 })), []);
  useEffect(() => {
    const next = `${window.location.pathname}${writeListState(state, window.location.search)}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [state]);
  const [dialog, setDialog] = useState(null);
  const [exporting, setExporting] = useState(false);
  const searchRef = useRef(null);
  useHotkeys({ "/": () => searchRef.current?.focus() });
  const term = useInternSearch(state.search);
  const list = useInternQuery("team.list", { status: state.status, batch, search: term, page: state.page, pageSize: PAGE_SIZE });
  const batchesQuery = useInternQuery("team.batches", {});
  const settingsQuery = useInternQuery("team.settings", {});
  const settings = settingsQuery.data || { size: 5, leftover: "smaller" };
  const batches = batchesQuery.data?.batches || [];
  const tiles = batchTiles(batches);
  const without = batches.filter((item) => batch === "all" || item.batch === batch).reduce((sum, item) => sum + item.unassigned, 0);
  const last = useRef(null);
  if (list.data && list.data !== last.current?.data) last.current = { scope, data: list.data };
  const shown = pickListing(list.data, last.current, scope);
  const listing = shown.data;
  const stale = shown.stale || (Boolean(listing) && state.search.trim() !== term.trim());
  const counts = listing?.counts || {};

  async function download() {
    setExporting(true);
    const result = await commands.teamRead("team.export", { status: state.status, batch });
    setExporting(false);
    if (!result.ok) { notify(result.error); return; }
    const rows = result.data.rows;
    if (!rows.length) { notify("There are no teams to download."); return; }
    exportCsv(`olentra-teams-${new Date().toISOString().slice(0, 10)}.csv`, ["Team", "Batch", "Program", "Status", "Member", "Email", "College", "GitHub", "Team lead", "Mentor", "Projects"], rows.map(row => [row.team, row.batch, row.program, row.status, row.member, row.email, row.college, row.github, row.lead, row.mentor, row.projects]));
  }

  return <KitProvider>
    <div className={base.page}>
      <header className={base.header}>
        <div>
          <h1 className={base.title}>Teams</h1>
          <p className={base.subtitle}>Group interns into teams and give each team a project. Build teams splits a whole batch in one go.</p>
        </div>
        <div className={base.headerActions}>
          <KitButton icon={Download} onClick={() => void download()} disabled={exporting}>{exporting ? "Preparing…" : "Download CSV"}</KitButton>
          {canManage && <>
            <IconButton label="Team settings" icon={Settings2} onClick={() => setDialog("settings")} disabled={!settingsQuery.data} />
            <KitButton icon={Plus} onClick={() => setDialog("new")} disabled={!batchesQuery.data}>New team</KitButton>
            <KitButton variant="primary" icon={UsersRound} onClick={() => setDialog("build")} disabled={!batchesQuery.data || !settingsQuery.data}>Build teams</KitButton>
          </>}
        </div>
      </header>

      <section className={styles.tiles} aria-label="Batches">
        {batchesQuery.data ? tiles.map((tile, index) => (
          <KpiTile key={tile.id || "none"} label={tile.label} value={tile.active} tone={tile.unassigned ? "warning" : "green"} stagger={index} footnote={`active · ${coverage(tile)}`}
            selected={batch === tile.id} onSelect={() => setBatch(tile.id || ALL_BATCHES)} />
        )) : Array.from({ length: 3 }, (_, index) => <Skeleton key={index} height={104} radius={18} />)}
      </section>
      {batchesQuery.error && !batchesQuery.data && <ErrorState message="The batches couldn't load." onRetry={batchesQuery.refresh} />}

      <section className={cx(kitStyles.widget, base.listCard)} aria-labelledby="teams-list-title" aria-busy={list.loading || list.refreshing || undefined}>
        <h2 id="teams-list-title" className={kitStyles.srOnly}>Team list</h2>
        {(list.refreshing || shown.stale) && <span className={base.progress} aria-hidden="true" />}
        <div className={base.toolbar}>
          <Segmented label="Team status" value={state.status} onChange={status => update({ status })} items={[{ value: "Active", label: "Active", count: listing ? counts.Active || 0 : undefined }, { value: "Archived", label: "Archived", count: listing ? counts.Archived || 0 : undefined }]} />
          <SearchField ref={searchRef} className={base.search} value={state.search} onChange={value => update({ search: value })} placeholder="Search teams or interns…" label="Search teams" shortcut="/" />
          {state.search && <button type="button" className={kitStyles.linkButton} onClick={() => update({ search: "" })}>Clear search</button>}
        </div>
        {list.error && !listing ? <ErrorState message={typeof list.error === "string" ? list.error : "The teams couldn't load."} onRetry={list.refresh} />
          : !listing ? <div className={styles.grid}>{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} height={230} radius={18} />)}</div>
            : listing.items.length ? <div className={styles.grid} data-stale={stale || undefined}>
              {listing.items.map(team => <TeamCard key={team.id} team={team} usualSize={settings.size} disabled={stale} />)}
            </div>
              : <KitEmptyState icon={state.status === "Archived" ? Archive : term ? SearchX : UsersRound} title={state.status === "Archived" ? "No archived teams" : term ? "No teams match" : batch !== "all" ? `No teams in ${batch} yet` : "No teams yet"}
                action={canManage && state.status === "Active" && !term ? <KitButton variant="primary" icon={UsersRound} onClick={() => setDialog("build")}>Build teams</KitButton> : null}>
                {state.status === "Archived" ? "Teams you archive appear here." : canManage ? "Use Build teams to split a batch into teams, or create one team at a time." : isMentorAccount(account) ? "Teams you mentor appear here once an admin makes you their mentor." : "Teams will appear here once they’re created."}
              </KitEmptyState>}
        {listing && listing.total > PAGE_SIZE && <Pager page={state.page} size={PAGE_SIZE} total={listing.total} summary={`Showing ${(state.page - 1) * PAGE_SIZE + 1}–${Math.min(listing.total, state.page * PAGE_SIZE)} of ${listing.total}`} onPage={page => update({ page }, true)} />}
      </section>
      {without > 0 && state.status === "Active" && <Unassigned canManage={canManage} batch={batch} />}
    </div>
    {dialog === "settings" && <TeamSettingsDialog settings={settings} onClose={() => setDialog(null)} />}
    {dialog === "new" && <NewTeamDialog batches={batches} initialBatch={batch} onClose={() => setDialog(null)} />}
    {dialog === "build" && <BuildTeamsDialog batches={batches} initialBatch={batch} settings={settings} programs={data.programs || []} onClose={() => setDialog(null)} />}
  </KitProvider>;
}

/** Interns not in a team yet, with a quick way to add each one to a team. */
function Unassigned({ canManage, batch }) {
  const { commands, notify } = useInternship();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState("");
  const term = useInternSearch(search);
  const query = useInternQuery("team.unassigned", { batch, search: term, page, pageSize: 10 });
  const teamsQuery = useInternQuery("team.list", { status: "Active", batch, page: 1, pageSize: 100 }, { enabled: canManage });
  async function add(person, teamId) {
    setBusy(person.id);
    const result = await commands.teamCommand("team.addMembers", { id: teamId, members: [person.id] });
    setBusy("");
    notify(result.ok ? `${person.name} added.` : result.error);
  }
  return <Widget id="unassigned" title="Not in a team" icon={UsersRound} tone="warning" info="Active interns without a team. They can join one, or work on their own with an individual project."
    actions={query.data ? <Pill tone="warning" dot={false}>{query.data.total}</Pill> : null}
    status={query.error && !query.data ? "error" : !query.data ? "loading" : "ready"} error="These interns couldn't load." onRetry={query.refresh}>
    <SearchField className={styles.unassignedSearch} value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search interns…" label="Search interns without a team" />
    <ul className={styles.unassignedList}>
      {(query.data?.items || []).map(person => <li key={person.id}>
        <KitAvatar name={person.name} initials={person.initials} color={person.avatarColor} size={32} />
        <span className={styles.personText}><strong>{person.name}</strong><small>{[person.college, person.batch, person.program].filter(Boolean).join(" · ")}</small></span>
        {canManage && <label className={styles.inlineSelect}><span className={styles.srOnly}>Add {person.name} to a team</span>
          <select value="" disabled={busy === person.id || !teamsQuery.data?.items.length} onChange={event => event.target.value && add(person, event.target.value)}>
            <option value="">{teamsQuery.data?.items.length ? "Add to team…" : "No teams yet"}</option>
            {(teamsQuery.data?.items || []).filter(team => !person.batch || !team.batch || team.batch === person.batch).map(team => <option key={team.id} value={team.id}>{team.name} ({team.memberCount})</option>)}
          </select>
        </label>}
      </li>)}
      {query.data && !query.data.items.length && <li className={styles.empty}>No one matches “{search}”.</li>}
    </ul>
    {query.data?.total > 10 && <Pager page={page} size={10} total={query.data.total} summary={`Showing ${(page - 1) * 10 + 1}–${Math.min(query.data.total, page * 10)} of ${query.data.total}`} onPage={setPage} />}
  </Widget>;
}

export { UnassignedPicker };
