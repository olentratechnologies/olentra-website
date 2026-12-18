"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ExternalLink, Github, Link2, ListChecks, Share2, Trash2, UsersRound } from "lucide-react";
import { DEFAULT_ROLE, REPOSITORY_ROLES, roleOf } from "@/lib/intern/repository-roles.mjs";
import { repositoryKey } from "@/lib/intern/project-membership.mjs";
import { draftConflict, MAX_PROJECT_LINKS, requiresAdmin, resourceScope, teamResourceRequest, teamResourceView } from "@/lib/intern/team-resources.mjs";
import { useInternship } from "../InternshipProvider";
import { useInternQuery } from "../useInternQuery";
import { LINK_KINDS, RepositoryPicker, invitationUrl, linkAudience, linkProblem, safeLink } from "../ProjectLinks";
import { RepositoryAccessPanel } from "../RepositoryAccessPanel";
import { Button, EmptyState, Modal, Panel } from "./DashboardUI";
import QueryStatus from "./QueryStatus";
import common from "./pages.module.css";
import teams from "./teams.module.css";
import styles from "./team-resources.module.css";
import { isMentorAccount } from "@/lib/intern/mentoring.mjs";

const quantity = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const kindOf = link => LINK_KINDS.find(item => item.value === link.kind) || LINK_KINDS.at(-1);
const projectHref = id => `/intern/dashboard/projects/${encodeURIComponent(id)}?tab=resources`;

export default function TeamResources({ team, canManage, onAssign }) {
  const [choice, setChoice] = useState("");
  const projectId = team.projects.length === 1 ? team.projects[0].id : team.projects.find(item => item.id === choice)?.id || "";
  const query = useInternQuery("project.list", { id: projectId, page: 1, pageSize: 1 }, { enabled: Boolean(projectId) });
  const project = query.data?.items?.find(item => item.id === projectId);
  if (!team.projects.length) return <Panel>
    <EmptyState title="No project assigned" description="Assign a project to share links and repositories with this team." />
    {canManage && <div className={styles.center}><Button onClick={onAssign}>Assign project</Button></div>}
  </Panel>;

  return <Panel className={styles.stack}>
    <div className={styles.row}>
      <label className={`${common.field} ${styles.project}`}>Project
        <select value={projectId} onChange={event => setChoice(event.target.value)}>
          {!projectId && <option value="">Choose a project</option>}
          {team.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      {project && <Link className={teams.cardLink} href={projectHref(projectId)}>All project resources <ArrowUpRight size={15} aria-hidden="true" /></Link>}
    </div>
    <QueryStatus query={query} label="project resources" compact />
    {project && <ProjectResources key={project.id} project={project} team={team} canManage={canManage} />}
    {projectId && !project && query.data && <p role="alert">This project is no longer available.</p>}
    {!projectId && <p className={common.muted}>Select a project to view its resources and repository access.</p>}
  </Panel>;
}

function ProjectResources({ project, team, canManage }) {
  const { account, data, testMode } = useInternship();
  const [sharing, setSharing] = useState(false);
  const [removing, setRemoving] = useState(null);
  const view = teamResourceView(team, project);
  const { shared, available, recipients, disconnected, remaining } = view;
  const active = team.status === "Active";
  const scoped = project.resourceTeams?.find(item => item.id === team.id);
  const editable = canManage && (!isMentorAccount(account) || scoped?.canShare === true);
  const github = !testMode && Boolean(data.githubIntegration?.enabled);
  const full = remaining <= 0 && !available.length;

  return <>
    <div className={styles.row}>
      <div>
        <h2 className={teams.panelHeading}>Shared resources <span className={teams.count}>{shared.length}</span></h2>
        <div className={teams.facts}>
          {active && <>
            <span><UsersRound size={14} aria-hidden="true" /> {quantity(recipients.length, "eligible member")}</span>
            <span><Github size={14} aria-hidden="true" /> {recipients.length - disconnected.length} of {recipients.length} connected</span>
          </>}
          <span>{quantity(remaining, "project link slot")} left</span>
        </div>
      </div>
      {editable && <Button onClick={() => setSharing(true)} disabled={full}><Share2 size={15} aria-hidden="true" /> Share resources</Button>}
    </div>
    {!active && <p className={common.muted}>Team sharing is suspended. Project-wide resources remain available to project members.</p>}
    {canManage && !editable && <p className={common.muted}>You can share only when all team members are assigned to you.</p>}
    {active && recipients.length < team.members.length && <p className={common.muted}>Only active members assigned to this project receive team resources.</p>}
    {full && editable && <p className={teams.warn}>This project has reached its limit of {MAX_PROJECT_LINKS} links. Remove a link on the project to add another.</p>}
    {shared.length ? <ul className={teams.memberRows}>
      {shared.map(link => <Resource key={link.id} link={link} team={team} project={project} recipients={recipients}
        github={github} onRemove={editable ? () => setRemoving(link) : null} />)}
    </ul> : <EmptyState title="No shared resources yet" description={editable ? "Share repositories, docs, designs and other links with current and future team members." : "Resources shared with this team or everyone on the project will appear here."} />}
    {editable && sharing && <ShareResources project={project} team={team} view={view} github={github} onClose={() => setSharing(false)} />}
    {editable && removing && <StopSharing project={project} team={team} link={removing} onClose={() => setRemoving(null)} />}
  </>;
}

function Resource({ link, team, project, recipients, github, onRemove }) {
  const [expanded, setExpanded] = useState(false);
  const byTeam = resourceScope(link, team.id) === "team";
  const href = safeLink(link.url);
  const { label, icon: Icon } = kindOf(link);
  const repository = link.kind === "repository";
  const enabled = Boolean(github && invitationUrl(link.url));
  const members = repository ? linkAudience(link, recipients) : [];
  return <li>
    <span className={teams.projectIcon}><Icon size={18} aria-hidden="true" /></span>
    <div className={teams.personText}>
      <strong>{href ? <a className={styles.resourceLink} href={href} target="_blank" rel="noopener noreferrer">{link.label} <ExternalLink size={12} aria-hidden="true" /></a> : link.label}</strong>
      <small>{label} · {byTeam ? (team.status === "Active" ? "Shared with this team" : "Sharing suspended") : "Everyone on this project"}
        {repository && <> · {roleOf(link.role).name} by default · {enabled ? (link.github?.installed ? "Automatic invites" : link.github ? "Manual invites" : "Awaiting GitHub sync") : "Manual invites"}</>}
      </small>
      {link.note && <small>{link.note}</small>}
    </div>
    {((repository && members.length > 0) || (byTeam && onRemove)) && <div className={teams.rowActions}>
      {repository && members.length > 0 && <Button variant="secondary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Hide access" : "View access"}</Button>}
      {byTeam && onRemove && <Button variant="ghost" onClick={onRemove} aria-label={`Stop sharing ${link.label} with ${team.name}`}>Stop sharing</Button>}
    </div>}
    {repository && expanded && members.length > 0 && <div className={styles.access}>
      <RepositoryAccessPanel project={project} link={link} members={members} scope="team" canEdit={false}
        automatic={Boolean(enabled && link.github?.installed)} githubEnabled={enabled} />
    </div>}
  </li>;
}

function StopSharing({ project, team, link, onClose }) {
  const { commands, notify } = useInternship();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    const result = await commands.teamCommand("project.link.unshareTeam", teamResourceRequest(project.id, team.id, [link]));
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    notify(`Stopped sharing ${link.label} with ${team.name}.`);
    onClose();
  }
  return <Modal open onOpenChange={open => { if (!open && !busy) onClose(); }} title={`Stop sharing “${link.label}”?`}
    description={`Members lose access through ${team.name}. Anyone with a separate assignment keeps it. The resource stays on ${project.name}.`}>
    {link.kind === "repository" && <p className={common.muted}>GitHub sync removes managed access. Review any invitations or permissions you granted by hand.</p>}
    {error && <p role="alert" className={common.error}>{error}</p>}
    <div className={common.formActions}>
      <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
      <Button variant="danger" disabled={busy} onClick={remove}>{busy ? "Removing…" : "Stop sharing"}</Button>
    </div>
  </Modal>;
}

function ShareResources({ team, project, view, github, onClose }) {
  const { account, commands, notify, testMode } = useInternship();
  const [drafts, setDrafts] = useState([]);
  const [selected, setSelected] = useState([]);
  const [picker, setPicker] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const admin = account.staffRole === "admin";
  const { available, recipients, disconnected, remaining } = view;
  const slots = remaining - drafts.length;
  const count = drafts.length + selected.length;
  const hasRepos = [...drafts, ...selected].some(link => link.kind === "repository");
  const stale = selected.some(item => !available.some(link => link.id === item.id && (link.audienceVersion ?? 0) === (item.audienceVersion ?? 0)));
  const problems = drafts.map(link => linkProblem(link) || draftConflict(link, drafts, project.links || [], team.id));
  const blocked = !count || problems.some(Boolean) || slots < 0 || stale || Boolean(picker) || busy;
  const remove = link => {
    if (link.id) setSelected(selected.filter(item => item.id !== link.id));
    else setDrafts(drafts.filter(item => item !== link));
    setError("");
  };
  function add(kind, repo) {
    const key = ++sequence.current;
    setDrafts([...drafts, { key, kind, label: repo?.name || "", url: repo?.url || "", note: repo?.description?.slice(0, 500) || "", ownerType: repo?.ownerType, role: DEFAULT_ROLE }]);
    setPicker("");
    setError("");
  }
  function chooseRepository(repo) {
    const match = repo && available.find(item => item.kind === "repository" && repositoryKey(item.url) === repositoryKey(repo.url));
    if (match) {
      setSelected([...selected, match]);
      setPicker("");
      setError("");
    } else add("repository", repo);
  }
  async function share() {
    if (blocked) return;
    setBusy(true);
    setError("");
    const result = await commands.teamCommand("project.link.shareTeam", teamResourceRequest(project.id, team.id, selected, drafts));
    setBusy(false);
    if (!result.ok) { setError(result.error || "Could not share these resources."); return; }
    const { created, shared, alreadyShared } = result.data;
    notify(created + shared ? `Shared ${quantity(created + shared, "resource")} with ${team.name}.` : `${quantity(alreadyShared, "resource")} already shared with ${team.name}.`);
    onClose();
  }
  return <Modal open className={`${teams.wideDialog} ${styles.dialog}`} title={`Share resources with ${team.name}`}
    description={`${project.name} · Active team members on this project get access, including those who join later.`}
    onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <div className={styles.stack}>
      <fieldset disabled={busy} className={styles.stack}>
        {selected.map(link => <div key={link.id} className={styles.selection}>
          <div className={teams.personText}>
            <strong>{link.label}</strong>
            <small>Existing {kindOf(link).label.toLowerCase()}{link.kind === "repository" && ` · ${roleOf(link.role).name} by default`} · {link.url}</small>
          </div>
          <RemoveButton label={link.label} onRemove={() => remove(link)} />
        </div>)}
        {drafts.map((link, index) => <ResourceDraft key={link.key} link={link} index={index} admin={admin}
          error={problems[index]} onRemove={() => remove(link)}
          onChange={next => { setError(""); setDrafts(drafts.map(item => item === link ? next : item)); }} />)}
        {picker === "repository" ? <RepositoryPicker
          existing={[...(project.links || []).filter(link => !available.includes(link) || (requiresAdmin(link) && !admin)), ...selected, ...drafts].filter(link => link.kind === "repository")}
          onChoose={chooseRepository} onCancel={() => setPicker("")} />
          : picker === "existing" ? <div className={styles.stack}>
            <div className={styles.row}>
              <strong>Choose project resources</strong>
              <Button variant="secondary" onClick={() => setPicker("")}>Done</Button>
            </div>
            <p className={common.muted}>Current recipients keep their access and permissions. Reusing a resource takes no extra project slot.</p>
            <ul className={teams.pickList}>
              {available.map(link => {
                const locked = !admin && requiresAdmin(link);
                return <li key={link.id}><label>
                  <input type="checkbox" disabled={locked} checked={selected.some(item => item.id === link.id)}
                    onChange={event => { setError(""); if (event.target.checked) setSelected([...selected, link]); else remove(link); }} />
                  <span><strong>{link.label}{link.kind === "repository" && ` · ${roleOf(link.role).name}`}</strong>
                    <small>{link.url}</small>
                    {locked && <small className={teams.warn}>Only an administrator can extend this access level.</small>}
                  </span>
                </label></li>;
              })}
            </ul>
          </div> : <>
            <div className={styles.tools}>
              <Button variant="secondary" disabled={slots <= 0} onClick={() => add("docs")}><Link2 size={15} aria-hidden="true" /> Add link</Button>
              <Button variant="secondary" disabled={slots <= 0} onClick={() => github ? setPicker("repository") : add("repository")}><Github size={15} aria-hidden="true" /> Add repository</Button>
              <Button variant="secondary" disabled={!available.length} onClick={() => setPicker("existing")}><ListChecks size={15} aria-hidden="true" /> Use existing ({available.length})</Button>
            </div>
            <p className={common.muted}>{quantity(Math.max(0, slots), "project link slot")} left. Never share passwords, tokens or keys in these fields.</p>
          </>}
      </fieldset>
      {!picker && <div className={styles.footer}>
        <div className={styles.summary} aria-live="polite">
          <strong>{quantity(count, "resource")} · {quantity(recipients.length, "eligible member")}</strong>
          {!recipients.length && <p>Sharing will take effect when eligible members join the project.</p>}
          {hasRepos && (testMode ? <p>Test mode won’t send GitHub invitations.</p> : github ? <>
            <p>GitHub invitations go out automatically for managed repositories. Other repositories need manual invites.</p>
            {disconnected.length > 0 && <p className={teams.warn}>{quantity(disconnected.length, "member")} still {disconnected.length === 1 ? "needs" : "need"} to connect GitHub.</p>}
          </> : <p>GitHub integration is off. Invite members manually and record access on the project.</p>)}
          {[...drafts, ...selected].some(requiresAdmin) && <p className={teams.warn}>Maintain and Admin allow changes to repository settings. Review the selected roles before sharing.</p>}
          {stale && <p role="alert" className={common.error}>A selected resource changed. Remove it from this selection and choose it again.</p>}
          {slots < 0 && <p role="alert" className={common.error}>There are too many links. Remove {quantity(-slots, "new link")} to continue.</p>}
          {error && <p role="alert" className={common.error}>{error}</p>}
        </div>
        <div className={styles.tools}>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={blocked} onClick={share}><Share2 size={15} aria-hidden="true" /> {busy ? "Sharing…" : recipients.length ? `Share with ${quantity(recipients.length, "member")}` : "Share with team"}</Button>
        </div>
      </div>}
    </div>
  </Modal>;
}

function RemoveButton({ label, onRemove }) {
  return <Button variant="ghost" className={styles.remove} aria-label={`Remove ${label} from selection`} onClick={onRemove}><Trash2 size={16} aria-hidden="true" /></Button>;
}

function ResourceDraft({ link, index, admin, onChange, onRemove, error }) {
  const repository = link.kind === "repository";
  const personal = link.ownerType === "User";
  return <div className={styles.draft} role="group" aria-label={`New resource ${index + 1}`}>
    <div className={styles.fields}>
      <label className={common.field}>Type
        <select value={link.kind} onChange={event => onChange({ ...link, kind: event.target.value, role: DEFAULT_ROLE })}>
          {LINK_KINDS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </label>
      <label className={common.field}>Name
        <input autoFocus required maxLength={120} value={link.label} placeholder={repository ? "Backend repository" : "Project guide"}
          onChange={event => onChange({ ...link, label: event.target.value })} />
      </label>
      <RemoveButton label={link.label || `resource ${index + 1}`} onRemove={onRemove} />
    </div>
    <div className={styles.urlFields}>
      <label className={common.field}>URL
        <input type="url" required maxLength={2000} placeholder={repository ? "https://github.com/owner/repository" : "https://"} value={link.url}
          onChange={event => onChange({ ...link, url: event.target.value, ownerType: undefined })} />
      </label>
      {repository && <label className={common.field}>Access level
        <select value={link.role} disabled={personal} onChange={event => onChange({ ...link, role: event.target.value })}>
          {REPOSITORY_ROLES.map(role => <option key={role.key} value={role.key} disabled={role.elevated && !admin}>{role.name}{role.elevated && !admin ? " (admins only)" : ""}</option>)}
        </select>
      </label>}
    </div>
    {repository && personal && <p className={common.muted}>Personal GitHub repositories give collaborators Write access only.</p>}
    <label className={common.field}>Note (optional)
      <input maxLength={500} value={link.note} onChange={event => onChange({ ...link, note: event.target.value })} />
    </label>
    {error && (link.url || link.label) && <p className={common.error}>{error}</p>}
  </div>;
}
