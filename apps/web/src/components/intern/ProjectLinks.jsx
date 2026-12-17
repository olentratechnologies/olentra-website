"use client";

import { useCallback, useEffect, useId, useState } from "react";
import Link from "next/link";
import { BookOpen, Building2, CalendarClock, Check, Clock, ExternalLink, Github, Link2, Lock, Mail, Palette, Pause, Pencil, Plus, RefreshCw, Server, ShieldAlert, SquareKanban, Trash2, UserRound, Users } from "lucide-react";
import { useInternship } from "./InternshipProvider";
import { RepositoryAccessPanel } from "./RepositoryAccessPanel";
import { GITHUB_RETURN_KEY, repositoryAccess, safeReturnPath } from "@/lib/intern/repository-access.mjs";
import { DEFAULT_ROLE, REPOSITORY_ROLES, formatAccessDate, roleOf } from "@/lib/intern/repository-roles.mjs";
import { audienceProblem, canEditAudience, inheritsLink, linkAudienceMode, linkAudienceSize, linkIsForIntern, linkIsOnlyFor, linksNotFor, previewRecipients, projectLinkInput, repositoryChoice } from "@/lib/intern/project-membership.mjs";
import { GiveAccessForm, audienceLabel } from "./GiveAccessForm";
import styles from "./project-links.module.css";

export const LINK_KINDS = [
  { value: "repository", label: "Repository", icon: Github },
  { value: "docs", label: "Docs", icon: BookOpen },
  { value: "design", label: "Design", icon: Palette },
  { value: "board", label: "Board", icon: SquareKanban },
  { value: "environment", label: "Environment", icon: Server },
  { value: "other", label: "Other", icon: Link2 },
];
const kindOf = value => LINK_KINDS.find(kind => kind.value === value) || LINK_KINDS[LINK_KINDS.length - 1];
const EMPTY = { kind: "repository", label: "", url: "", note: "", visibleToInterns: true };

export function safeLink(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

/** Mirrors the server rules so most mistakes are caught before saving. */
export function linkProblem(link) {
  if (!link.label.trim()) return "Give the link a name.";
  if (link.label.trim().length > 120) return "Keep the link name to 120 characters.";
  const href = safeLink(link.url.trim());
  if (!href) return "Enter a valid http or https link.";
  const url = new URL(href);
  if (url.username || url.password) return "Remove the username or password from the link. Don't paste passwords or tokens.";
  if ((link.note || "").length > 500) return "Keep link notes to 500 characters.";
  if (link.visibleToInterns !== false && !link.teamIds?.length && Array.isArray(link.members) && !link.members.length) return "Choose at least one recipient, or make the link available to everyone on this project.";
  return "";
}

/** The project members a link is for, including recipients inherited through a team. */
export function linkAudience(link, members) {
  return members.filter(member => linkIsForIntern(link, member.id));
}

function AudienceBadges({ link, teams }) {
  if (link.teamIds !== undefined && (!Array.isArray(link.teamIds) || !link.teamIds.length)) {
    return <span className={styles.badge} data-tone="amber">Unavailable team</span>;
  }
  const mode = linkAudienceMode(link);
  if (mode === "staff") return <span className={styles.badge} data-tone="muted"><Lock size={11} aria-hidden="true" /> Staff only</span>;
  if (mode === "all") return <span className={styles.badge}>Everyone on this project</span>;
  return <>
    {link.teamIds?.map(id => {
      const team = teams.find(item => item.id === id);
      return <span key={id} className={styles.badge} data-tone={team?.status === "Active" ? "blue" : "muted"}>
        <Users size={11} aria-hidden="true" /> {team?.name || "Unavailable team"}{team?.status === "Archived" && " · archived"}
      </span>;
    })}
    <span className={styles.badge}>{audienceLabel(linkAudienceSize(link))}{mode === "mixed" && ` · ${link.members.length} directly selected`}</span>
  </>;
}

function LinkRow({ link, children, access, locked, resourceTeams }) {
  const kind = kindOf(link.kind), Icon = kind.icon, href = safeLink(link.url);
  const [showLock, setShowLock] = useState(false);
  return <li className={styles.row} data-locked={locked ? "true" : undefined}>
    <span className={styles.icon} data-kind={kind.value} aria-hidden="true">{locked ? <Lock size={15} /> : <Icon size={16} />}</span>
    <div className={styles.body}>
      <div className={styles.titleLine}>
        {locked
          ? <button type="button" className={styles.lockedLink} aria-expanded={showLock} onClick={() => setShowLock(value => !value)}>{link.label}</button>
          : href ? <a href={href} target="_blank" rel="noopener noreferrer">{link.label}<ExternalLink size={12} aria-hidden="true" /><span className={styles.srOnly}> (opens in a new tab)</span></a> : <strong>{link.label}</strong>}
        <span className={styles.kind}>{kind.label}</span>
        {resourceTeams && <AudienceBadges link={link} teams={resourceTeams} />}
        {access}
      </div>
      {link.note && <p className={styles.note}>{link.note}</p>}
      {locked && showLock && <div className={styles.lockMessage} role="status"><Lock size={13} aria-hidden="true" /><div>{locked}</div></div>}
      {children}
    </div>
  </li>;
}

function AccessBadge({ status }) {
  if (status === "granted") return <span className={styles.badge} data-tone="green"><Check size={11} aria-hidden="true" /> Access granted</span>;
  if (status === "invited") return <span className={styles.badge} data-tone="blue"><Mail size={11} aria-hidden="true" /> Invite sent</span>;
  if (status === "paused") return <span className={styles.badge} data-tone="muted"><Pause size={11} aria-hidden="true" /> Access paused</span>;
  if (status === "ended") return <span className={styles.badge} data-tone="muted"><CalendarClock size={11} aria-hidden="true" /> Access ended</span>;
  return <span className={styles.badge} data-tone="amber"><Clock size={11} aria-hidden="true" /> Access pending</span>;
}

/** The intern's own access level and last day, beside the access badge. */
function MyAccessDetails({ link }) {
  if (link.myAccess === "paused" || link.myAccess === "ended") return null;
  const role = roleOf(link.myRole || DEFAULT_ROLE);
  return <>
    <span className={styles.badge} data-tone="role" title={role.summary}><span className={styles.roleDot} data-role={role.key} aria-hidden="true" />{role.label}</span>
    {link.myUntil && <span className={styles.badge} data-tone="muted"><CalendarClock size={11} aria-hidden="true" /> Until {formatAccessDate(link.myUntil)}</span>}
  </>;
}

/** `https://github.com/owner/repo/...` → the page where the intern accepts a repository invite. */
export function invitationUrl(url) {
  const href = safeLink(url);
  if (!href) return null;
  const parsed = new URL(href);
  const [owner, repo] = parsed.pathname.split("/").filter(Boolean);
  return /^(www\.)?github\.com$/i.test(parsed.hostname) && owner && repo ? `https://github.com/${owner}/${repo.replace(/\.git$/i, "")}/invitations` : null;
}

/** Starts GitHub sign-in so the site can learn the intern's verified GitHub username. */
export function ConnectGithubButton({ className = styles.primary, children = "Connect GitHub" }) {
  const { commands } = useInternship();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function connect() {
    setBusy(true); setError("");
    const result = await commands.githubConnectUrl();
    if (!result.ok) { setError(result.error || "GitHub sign-in is unavailable right now."); setBusy(false); return; }
    // Come back to this page after GitHub sign-in.
    try { const here = safeReturnPath(window.location.pathname + window.location.hash); if (here) window.sessionStorage.setItem(GITHUB_RETURN_KEY, here); } catch { /* storage blocked */ }
    window.location.assign(result.data.url);
  }
  return <>
    <button type="button" className={className} disabled={busy} onClick={connect}><Github size={14} aria-hidden="true" /> {busy ? "Opening GitHub…" : children}</button>
    {error && <span role="alert" className={styles.error}>{error}</span>}
  </>;
}

/**
 * The intern's path to a shared repository: connect GitHub, accept the invite, open it.
 * Only the current step stands out; finished steps collapse to a tick.
 */
export function RepositoryAccessSteps({ access }) {
  const titleId = useId();
  if (access.stage === "none") return null;
  const names = access.repositories.map(link => link.label).join(", ");
  if (access.stage === "granted") return <p className={styles.accessDone}><Check size={14} aria-hidden="true" /> You have access to {names} on GitHub{access.login ? ` as @${access.login}` : ""}.</p>;
  const order = ["connect", "accept", "granted"];
  // Until GitHub is connected that is always the next step; after it, the invite.
  const current = access.connected ? "accept" : "connect";
  const state = id => order.indexOf(id) < order.indexOf(current) ? "done" : id === current ? "current" : "todo";
  const steps = [
    {
      id: "connect",
      title: access.connected ? `GitHub connected as @${access.login}` : "Connect your GitHub account",
      detail: access.connected ? null : <>
        {access.automatic ? "We use it to invite you to the project repository. It takes a few seconds." : "Your mentor uses it to invite you to the repository."}
        <span className={styles.stepActions}><ConnectGithubButton /><Link href="/intern/portal/profile#github">Profile settings</Link></span>
      </>,
    },
    {
      id: "accept",
      title: "Accept the invite from GitHub",
      detail: state("accept") !== "current" ? null : access.stage === "accept"
        ? <>Your invite to {access.invite.label} is ready. Accept it while signed in as @{access.login || "your GitHub account"}.<span className={styles.stepActions}><a className={styles.primary} href={access.invite.acceptUrl} target="_blank" rel="noopener noreferrer"><Mail size={14} aria-hidden="true" /> Accept invite on GitHub</a></span></>
        : access.automatic
          ? <>Your invite is on its way to @{access.login}. It usually arrives within a few minutes, by email and on GitHub. This page updates by itself.</>
          : <>Your mentor will invite your GitHub account. Watch your GitHub email for the invitation.</>,
    },
    { id: "granted", title: "Open the repository", detail: null },
  ];
  return <section className={styles.steps} aria-labelledby={titleId}>
    <div className={styles.stepsHeader}>
      <span className={styles.icon} aria-hidden="true"><Github size={16} /></span>
      <div><h3 id={titleId}>Get repository access</h3><p>{names}</p></div>
    </div>
    <ol>
      {steps.map((step, index) => <li key={step.id} data-state={state(step.id)} aria-current={state(step.id) === "current" ? "step" : undefined}>
        <span className={styles.stepMarker} aria-hidden="true">{state(step.id) === "done" ? <Check size={13} /> : index + 1}</span>
        <div className={styles.stepBody}>
          <strong>{step.title}<span className={styles.srOnly}>{state(step.id) === "done" ? " (done)" : state(step.id) === "current" ? " (next step)" : ""}</span></strong>
          {step.detail && <p>{step.detail}</p>}
        </div>
      </li>)}
    </ol>
  </section>;
}

/** What a locked repository link says when clicked. */
function lockedMessage(access, link) {
  if (link?.myAccess === "paused") return "Your access to this repository is paused. Ask your mentor if you need it back.";
  if (link?.myAccess === "ended") return `Your access to this repository ended${link.myUntil ? ` after ${formatAccessDate(link.myUntil)}` : ""}. Ask your mentor if you still need it.`;
  if (access.stage === "connect") return <>Connect your GitHub account first. <ConnectGithubButton className={styles.inlineAction}>Connect GitHub</ConnectGithubButton></>;
  if (access.stage === "accept") return <>Accept your invite first. <a href={access.invite.acceptUrl} target="_blank" rel="noopener noreferrer">Accept invite on GitHub</a></>;
  return access.automatic ? "Your invite is on its way. You can open the repository once you’ve accepted it." : "Your mentor will invite you. You can open the repository once you’ve accepted the invite.";
}

/** Read-only list for interns. Repository links stay locked until the intern has access. */
export function InternProjectLinks({ links = [], githubAccount, githubEnabled = false, projectName }) {
  const resourceId = useId();
  if (!links.length) return null;
  const access = repositoryAccess({ links, githubAccount, githubEnabled });
  const titleId = projectName ? resourceId : "project-resources";
  const Heading = projectName ? "h3" : "h2";
  return <section className={styles.section} aria-labelledby={titleId}>
    <div className={styles.header}><Heading id={titleId}>{projectName || "Resources"}</Heading><span>{links.length} {links.length === 1 ? "link" : "links"}</span></div>
    <RepositoryAccessSteps access={access} />
    <ul className={styles.list}>
      {links.map(link => {
        const repository = link.kind === "repository";
        const locked = repository && link.myAccess !== "granted" ? lockedMessage(access, link) : null;
        return <LinkRow key={link.id} link={link} locked={locked} access={repository ? <><AccessBadge status={link.myAccess} /><MyAccessDetails link={link} /></> : null} />;
      })}
    </ul>
  </section>;
}

/** Compact link chips for a task card. */
export function TaskLinks({ links = [] }) {
  const visible = links.filter(link => safeLink(link.url));
  if (!visible.length) return null;
  return <ul className={styles.chips} aria-label="Task links">
    {visible.map(link => { const Icon = kindOf(link.kind).icon; return <li key={link.id || link.url}>
      <a href={safeLink(link.url)} target="_blank" rel="noopener noreferrer"><Icon size={13} aria-hidden="true" />{link.label}<span className={styles.srOnly}> (opens in a new tab)</span></a>
    </li>; })}
  </ul>;
}

/** Keep direct selections separate so leaving a team never removes an independent grant. */
function AudienceField({ value, onChange, disabled, idPrefix, team, resourceTeams, mode, setMode, initialTeamIds }) {
  const chosen = value.members || [], teamIds = value.teamIds || [];
  const showTeams = mode === "teams" || mode === "mixed";
  const showPeople = mode === "selected" || mode === "mixed";
  const repository = value.kind === "repository";
  const eligible = resourceTeams.filter(item => item.canShare !== false && (item.status === "Active" || initialTeamIds.includes(item.id)));
  const selectedTeams = eligible.filter(item => teamIds.includes(item.id));
  const recipients = previewRecipients(projectLinkInput(value, mode), eligible);
  const inherited = previewRecipients({ teamIds }, eligible);
  const options = [
    ["all", "Everyone on this project", "All current and future project members."],
    ["teams", "Selected teams", "Access follows team membership."],
    ["selected", "Selected interns", "Choose people individually."],
    ["mixed", "Selected teams and interns", "Include teams and extra people."],
    ["staff", "Staff only", "Hide this link from interns."],
  ];
  function toggle(field, current, id, checked) {
    onChange({ ...value, [field]: checked ? [...current, id] : current.filter(item => item !== id) });
  }
  return <fieldset className={`${styles.audience} ${styles.wide}`} disabled={disabled}>
    <legend>Who can use this link</legend>
    <div className={styles.audienceOptions}>
      {options.map(([id, label, hint]) => <label key={id} className={styles.audienceOption} data-checked={mode === id}>
        <input type="radio" name={`${idPrefix}-audience`} value={id} checked={mode === id} onChange={() => setMode(id)} />
        <span><strong>{label}</strong><small>{hint}</small></span>
      </label>)}
    </div>
    {showTeams && (eligible.length ? <div className={styles.picker} role="group" aria-label="Teams on this project">
      <div className={styles.pickerHeader}>Teams · {selectedTeams.length} selected</div>
      <ul>
        {eligible.map(item => <li key={item.id}>
          <label>
            <input type="checkbox" checked={teamIds.includes(item.id)} onChange={event => toggle("teamIds", teamIds, item.id, event.target.checked)} />
            <span className={styles.pickerName}>{item.name}</span>
            <span className={styles.optional}>{item.status === "Archived" ? "Archived · sharing suspended" : `${item.members.length} eligible ${item.members.length === 1 ? "member" : "members"}`}</span>
          </label>
        </li>)}
      </ul>
    </div> : <p className={styles.optional}>No eligible teams. Assign this project to an active team in Teams first.</p>)}
    {showPeople && (team.length ? <div className={styles.picker} role="group" aria-label="Individual selections">
      <div className={styles.pickerHeader}>
        <span>Interns · {chosen.length} of {team.length} selected</span>
        <button type="button" className={styles.ghost} onClick={() => onChange({ ...value, members: chosen.length === team.length ? [] : team.map(member => member.id) })}>{chosen.length === team.length ? "Clear all" : "Select all"}</button>
      </div>
      <ul>
        {team.map(member => <li key={member.id}>
          <label>
            <input type="checkbox" checked={chosen.includes(member.id)} onChange={event => toggle("members", chosen, member.id, event.target.checked)} />
            <span className={styles.pickerName}>{member.name}</span>
            {showTeams && inherited.has(member.id) && <span className={styles.optional}>Included through a team</span>}
            {repository && <span className={styles.optional}>{member.githubAccount?.login ? `@${member.githubAccount.login}` : "GitHub not connected"}</span>}
          </label>
        </li>)}
      </ul>
    </div> : <p className={styles.optional}>Add interns to the project first.</p>)}
    {(showTeams || showPeople) && <p className={styles.audiencePreview} aria-live="polite">
      <strong>{recipients.size} current {recipients.size === 1 ? "recipient" : "recipients"}</strong>
      {showTeams && " · New team members automatically inherit access."}
      {mode === "mixed" && " Individually selected interns keep access if they leave the team and stay on the project."}
    </p>}
  </fieldset>;
}

/** The GitHub role interns get on a repository unless staff choose another for one of them. */
function DefaultRoleField({ value, onChange, disabled, idPrefix, ownerType, isAdmin, initialRole }) {
  const personal = ownerType === "User";
  const current = personal ? DEFAULT_ROLE : value.role || DEFAULT_ROLE;
  return <fieldset className={`${styles.audience} ${styles.wide}`} disabled={disabled}>
    <legend>Access level for interns</legend>
    {personal && <p className={styles.roleNote}><Building2 size={13} aria-hidden="true" /> This repository belongs to a personal GitHub account, so GitHub gives everyone Write. Move it to an organization to choose another level.</p>}
    <div className={styles.roleOptions}>
      {REPOSITORY_ROLES.map(role => {
        // Maintain and Admin can change or delete the repository; only admins give them (an existing choice stays).
        const locked = personal ? role.key !== DEFAULT_ROLE : role.elevated && !isAdmin && initialRole !== role.key;
        return <label key={role.key} className={styles.roleOption} data-checked={current === role.key} data-role={role.key} data-locked={locked || undefined}>
          <input type="radio" name={`${idPrefix}-role`} value={role.key} checked={current === role.key} disabled={locked} onChange={() => onChange({ ...value, role: role.key })} />
          <span>
            <strong><span className={styles.roleDot} data-role={role.key} aria-hidden="true" />{role.name}{role.elevated && <ShieldAlert size={12} aria-label="Sensitive role" />}</strong>
            <small>{role.summary}</small>
            {locked && !personal && <em><Lock size={10} aria-hidden="true" /> Admins only</em>}
          </span>
        </label>;
      })}
    </div>
    <p className={styles.optional}>You can give individual interns a different level, pause their access or set an end date from the repository’s access panel.</p>
  </fieldset>;
}

function LinkFields({ value, onChange, disabled, idPrefix, team, ownerType, isAdmin, initialRole, onlyFor, audience }) {
  const set = (name, next) => onChange({ ...value, [name]: next });
  return <div className={styles.fields}>
    <label className={styles.field}>Type
      <select value={value.kind} disabled={disabled} onChange={event => set("kind", event.target.value)}>
        {LINK_KINDS.map(kind => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
      </select>
    </label>
    <label className={styles.field}>Name
      <input value={value.label} maxLength={120} disabled={disabled} placeholder="Backend repository" onChange={event => set("label", event.target.value)} />
    </label>
    <label className={`${styles.field} ${styles.wide}`}>URL
      <input type="url" inputMode="url" value={value.url} maxLength={2000} disabled={disabled} placeholder="https://github.com/your-org/project" onChange={event => set("url", event.target.value)} />
    </label>
    <label className={`${styles.field} ${styles.wide}`}><span>Note <span className={styles.optional}>(optional)</span></span>
      <input value={value.note || ""} maxLength={500} disabled={disabled} placeholder="Use the dev branch. Ask your mentor for environment access." onChange={event => set("note", event.target.value)} />
    </label>
    {team && value.kind === "repository" && <DefaultRoleField value={value} onChange={onChange} disabled={disabled} idPrefix={idPrefix} ownerType={ownerType} isAdmin={isAdmin} initialRole={initialRole} />}
    {onlyFor ? <p className={`${styles.onlyFor} ${styles.wide}`}><Lock size={13} aria-hidden="true" /> Only {onlyFor} can use this link. Other interns on the project don’t see it.</p> : team ? <AudienceField value={value} onChange={onChange} disabled={disabled} idPrefix={idPrefix} team={team} {...audience} /> : <label className={`${styles.toggle} ${styles.wide}`} htmlFor={`${idPrefix}-visible`}>
      <input id={`${idPrefix}-visible`} type="checkbox" checked={value.visibleToInterns !== false} disabled={disabled} onChange={event => set("visibleToInterns", event.target.checked)} />
      <span><strong>Visible to interns</strong> Turn off for staff-only links, such as admin consoles.</span>
    </label>}
    <p className={`${styles.warning} ${styles.wide}`}>Never paste passwords, tokens or keys. Share credentials through your password manager.</p>
  </div>;
}

function LinkForm({ initial, onCancel, onSave, busy, idPrefix, team, resourceTeams, ownerType, isAdmin, onlyFor }) {
  const [mode, setMode] = useState(() => linkAudienceMode(initial));
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    event.stopPropagation();
    const input = projectLinkInput(draft, mode);
    const problem = audienceProblem(input, mode) || linkProblem(input);
    if (problem) { setError(problem); return; }
    setError("");
    const message = await onSave(input);
    if (message) setError(message);
  }
  return <form className={styles.form} onSubmit={submit} onChange={() => setError("")} noValidate>
    <LinkFields value={draft} onChange={setDraft} disabled={busy} idPrefix={idPrefix} team={team} ownerType={ownerType || draft.ownerType} isAdmin={isAdmin} initialRole={initial.role} onlyFor={onlyFor} audience={{ resourceTeams, mode, setMode, initialTeamIds: initial.teamIds || [] }} />
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <div className={styles.actions}>
      <button type="button" className={styles.ghost} disabled={busy} onClick={onCancel}>Cancel</button>
      <button type="submit" className={styles.primary} disabled={busy}>{busy ? "Saving…" : initial.id ? "Save link" : "Add link"}</button>
    </div>
  </form>;
}

const timeAgo = value => {
  const days = Math.floor((Date.now() - Date.parse(value)) / 86_400_000);
  if (!Number.isFinite(days)) return "";
  return days < 1 ? "updated today" : days < 30 ? `updated ${days}d ago` : `updated ${new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
};

/** Searchable list of the company's GitHub repositories, from every account in use. Choosing one pre-fills the link form. */
/**
 * `focus` is the intern whose page this is: a repository other interns already use can then be
 * chosen, which gives this intern their own access to it. On the project page any repository
 * already on the project counts as added; more interns join it from its access panel.
 */
export function RepositoryPicker({ existing, onChoose, onCancel, fetchRepositories, focus = null, focusName = "", resourceTeams = [] }) {
  const { commands, account } = useInternship();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  const fetcher = fetchRepositories || commands.githubRepositories;
  const [state, setState] = useState({ loading: true, error: "", items: [], accounts: [] });
  const [search, setSearch] = useState("");
  const [owner, setOwner] = useState("all");
  const load = useCallback(async refresh => {
    setState(current => ({ ...current, loading: true, error: "" }));
    const result = await fetcher(refresh);
    setState(result.ok ? { loading: false, error: "", items: result.data.repositories || [], accounts: result.data.accounts || [] } : { loading: false, error: result.error || "GitHub repositories couldn't be loaded.", items: [], accounts: [] });
  }, [fetcher]);
  useEffect(() => { void load(false); }, [load]);
  const term = search.trim().toLowerCase();
  const ownerOf = repo => String(repo.owner || repo.fullName?.split("/")[0] || "").toLowerCase();
  const live = state.items.filter(repo => !repo.archived);
  // One chip per account in use; accounts with repositories but no listing (older servers) still get one.
  const accounts = [...state.accounts];
  for (const repo of live) if (!accounts.some(item => item.key === ownerOf(repo))) accounts.push({ key: ownerOf(repo), login: repo.owner, type: repo.ownerType });
  const several = accounts.length > 1;
  const shownOwner = several && accounts.some(item => item.key === owner) ? owner : "all";
  const items = live.filter(repo => (shownOwner === "all" || ownerOf(repo) === shownOwner) && (!term || `${repo.fullName || repo.name} ${repo.description}`.toLowerCase().includes(term)));
  return <div className={styles.repoPicker}>
    <div className={styles.repoPickerHeader}>
      <strong>Choose a repository</strong>
      <button type="button" className={styles.ghost} disabled={state.loading} onClick={() => load(true)}><RefreshCw size={12} aria-hidden="true" /> Refresh</button>
    </div>
    {several && <div className={styles.repoAccounts} role="group" aria-label="GitHub account">
      <button type="button" aria-pressed={shownOwner === "all"} aria-label={`All accounts, ${live.length} ${live.length === 1 ? "repository" : "repositories"}`} onClick={() => setOwner("all")}>All accounts <span aria-hidden="true">{live.length}</span></button>
      {accounts.map(item => {
        const Icon = item.type === "Organization" ? Building2 : UserRound;
        const count = live.filter(repo => ownerOf(repo) === item.key).length;
        return <button key={item.key} type="button" aria-pressed={shownOwner === item.key} aria-label={`${item.login}, ${item.type === "Organization" ? "organization, every access level" : "personal account, Write only"}, ${count} ${count === 1 ? "repository" : "repositories"}`} title={item.type === "Organization" ? "Organization: every access level" : "Personal account: GitHub gives collaborators Write only"} onClick={() => setOwner(item.key)}>
          <Icon size={12} aria-hidden="true" /> {item.login} <span aria-hidden="true">{count}</span>
        </button>;
      })}
    </div>}
    <label className={styles.field}><span className={styles.srOnly}>Search repositories</span>
      <input type="search" value={search} autoFocus placeholder="Search your GitHub repositories…" onChange={event => setSearch(event.target.value)} />
    </label>
    {state.error && <p role="alert" className={styles.error}>{state.error}</p>}
    {state.loading ? <p role="status" className={styles.optional}>Loading repositories from GitHub…</p>
      : !state.error && (items.length ? <ul className={styles.repoList}>
        {items.map(repo => {
          const choice = repositoryChoice(repo.url, existing, focus);
          const added = choice.state === "added", shared = choice.state === "shared";
          const restricted = choice.state === "staff" || (shared && !canEditAudience(choice.link, resourceTeams));
          return <li key={repo.fullName}>
            <button type="button" disabled={added || restricted} title={added && !focus ? "Already on this project. Edit the resource to change its audience." : undefined} onClick={() => onChoose(repo, shared ? choice.link : null)}>
              <span className={styles.repoTitle}><Github size={14} aria-hidden="true" /> <strong>{several && <span className={styles.repoOwner}>{repo.owner}/</span>}{repo.name}</strong><span className={styles.badge} data-tone="muted">{repo.private ? "Private" : "Public"}</span>{repo.ownerType && <span className={styles.badge} data-tone={repo.ownerType === "Organization" ? "blue" : "muted"} title={repo.ownerType === "Organization" ? "All access levels available" : "GitHub gives collaborators Write only"}>{repo.ownerType === "Organization" ? "Organization · all roles" : "Personal account · Write only"}</span>}{added && <span className={styles.badge} data-tone="green"><Check size={11} aria-hidden="true" /> {focus ? `${focusName || "This intern"} has it` : "Already on this project"}</span>}{restricted && <span className={styles.badge}><Lock size={11} aria-hidden="true" /> Restricted</span>}{shared && !restricted && <span className={styles.badge} data-tone="blue"><Users size={11} aria-hidden="true" /> Shared with {audienceLabel(linkAudienceSize(choice.link))}</span>}</span>
              {repo.description && <span className={styles.repoDescription}>{repo.description}</span>}
              {shared && !restricted && <span className={styles.repoDescription}>Choose it to give {focusName || "this intern"} their own access. Nobody else’s access changes.</span>}
              {repo.updatedAt && <span className={styles.optional}>{timeAgo(repo.updatedAt)}</span>}
            </button>
          </li>;
        })}
      </ul> : <p className={styles.optional}>{term ? "No repositories match this search." : "No repositories found in the GitHub accounts in use."}</p>)}
    {!state.loading && <p className={`${styles.optional} ${styles.pickerHint}`}>Missing a repository? {isAdmin
      ? <>Switch on its account or choose which repositories the app can see in <Link href="/intern/dashboard/settings?tab=github">Settings → GitHub</Link>.</>
      : "Ask an internship admin to switch on its GitHub account in Settings → GitHub."}</p>}
    <div className={styles.actions}>
      <button type="button" className={styles.ghost} onClick={onCancel}>Cancel</button>
      <button type="button" className={styles.secondary} onClick={() => onChoose(null)}>Paste a link instead</button>
    </div>
  </div>;
}

/**
 * Staff view of a project's links. Managers add, edit and delete links and record who has
 * repository access; other staff with project access read them.
 */
export function StaffProjectLinks({ project, members = [], canEdit = false, onNotify, githubIntegration, forMember = null }) {
  const { commands, data, account } = useInternship();
  const github = githubIntegration || data?.githubIntegration || {};
  const resourceTeams = project.resourceTeams || [];
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  // On an intern's own page: only their links, links added there are only for them, and shared links are read-only.
  const focus = forMember?.id || null;
  const first = focus ? String(forMember.name || "this intern").split(/\s+/)[0] : "";
  const blank = kind => focus ? { ...EMPTY, kind, members: [focus] } : { ...EMPTY, kind };
  const [links, setLinks] = useState(project.links || []);
  const [editing, setEditing] = useState(null);
  const [draftLink, setDraftLink] = useState(EMPTY);
  const [confirmDelete, setConfirmDelete] = useState(null);
  /** On an intern's page: the link being shared with them, and the shared link they're being removed from. */
  const [granting, setGranting] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setLinks(project.links || []); }, [project.links]);
  const replaceLink = saved => setLinks(current => current.map(item => item.id === saved.id ? saved : item));

  /** Gives this intern their own access to a link others already use. Returns an error message, or "". */
  async function grant(link, { ids, role }) {
    const result = await commands.setLinkMembers(project.id, link.id, { add: ids, expectedVersion: link.audienceVersion || 0, ...(role ? { role } : {}) });
    if (!result.ok) return result.error || "Access could not be given.";
    replaceLink(result.data.link);
    setGranting(null);
    const repository = link.kind === "repository";
    onNotify?.(`${first || "The intern"} can now use ${link.label}${repository ? ` with ${roleOf(role || link.role || DEFAULT_ROLE).name} access` : ""}.${repository && github.enabled && link.github?.installed ? " The GitHub invite goes out within a few minutes." : ""}`);
    return "";
  }
  /** Removes only this intern from a shared link; everyone else keeps it. */
  async function leave(link) {
    setBusy(`leave:${link.id}`); setError("");
    try {
      const result = await commands.setLinkMembers(project.id, link.id, { remove: [focus], expectedVersion: link.audienceVersion || 0 });
      if (!result.ok) { setError(result.error || "The intern could not be removed from this link."); return; }
      replaceLink(result.data.link);
      setRemoving(null);
      onNotify?.(`${first} no longer has ${link.label}. Everyone else keeps it.`);
    } finally { setBusy(""); }
  }

  async function save(link) {
    setBusy("save");
    try {
      const result = await commands.saveProjectLink(project.id, link, focus || undefined);
      if (!result.ok) return result.error || "The link could not be saved.";
      const saved = result.data.link;
      setLinks(current => current.some(item => item.id === saved.id) ? current.map(item => item.id === saved.id ? saved : item) : [...current, saved]);
      setEditing(null);
      onNotify?.(link.id ? "Link updated." : "Link added.");
      return "";
    } finally { setBusy(""); }
  }
  async function remove(link) {
    setBusy(link.id); setError("");
    try {
      const result = await commands.deleteProjectLink(project.id, link.id, focus || undefined, link.audienceVersion || 0);
      if (!result.ok) { setError(result.error || "The link could not be deleted."); return; }
      setLinks(current => current.filter(item => item.id !== link.id));
      setConfirmDelete(null);
      onNotify?.("Link deleted.");
    } finally { setBusy(""); }
  }
  const shown = focus ? links.filter(link => linkIsForIntern(link, focus)) : links;
  const canManage = link => canEdit && canEditAudience(link, resourceTeams);
  const editable = link => canManage(link) && (!focus || linkIsOnlyFor(link, focus));
  // Resources other interns on the project use that this intern doesn't have yet (staff-only ones stay hidden).
  const others = focus && canEdit ? linksNotFor(links, focus).filter(link => link.visibleToInterns !== false && canManage(link)) : [];
  const grantingLink = granting && others.some(link => link.id === granting.id) ? granting : null;
  if (!canEdit && !shown.length) return null;
  return <section className={styles.section} aria-labelledby={`resources-${project.id}`}>
    <div className={styles.header}>
      <h3 id={`resources-${project.id}`}>{focus ? `Resources for ${first}` : "Resources"}</h3>
      {canEdit && editing === null && links.length < 20 && <div className={styles.headerButtons}>
        {github.enabled && <button type="button" className={styles.primary} onClick={() => { setEditing("pick"); setGranting(null); setConfirmDelete(null); }}><Github size={14} aria-hidden="true" /> {focus ? `Add repository for ${first}` : "Add repository"}</button>}
        <button type="button" className={styles.secondary} onClick={() => { setDraftLink(blank(github.enabled ? "docs" : "repository")); setEditing("new"); setConfirmDelete(null); }}><Plus size={14} aria-hidden="true" /> {focus ? `Add link for ${first}` : "Add link"}</button>
      </div>}
    </div>
    {!shown.length && editing === null && <p className={styles.empty}>{focus ? `${first} has no links on this project yet. Links you add here are only for ${first}.` : "Share the repository, docs, designs and environments interns need for this project."}</p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {editing === "pick" && <RepositoryPicker existing={links} resourceTeams={resourceTeams} focus={focus} focusName={first} onCancel={() => setEditing(null)} onChoose={(repo, sharedLink) => {
      // Already used by other interns: give this intern their own access to the same repository.
      if (sharedLink) { setEditing(null); setGranting(sharedLink); return; }
      setDraftLink(repo ? { ...blank("repository"), label: repo.name, url: repo.url, note: repo.description || "", ownerType: repo.ownerType } : blank("repository"));
      setEditing("new");
    }} />}
    {grantingLink && focus && <GiveAccessForm
      key={grantingLink.id}
      link={grantingLink}
      candidates={[forMember]}
      isAdmin={isAdmin}
      title={`Give ${first} access to ${grantingLink.label}`}
      onCancel={() => setGranting(null)}
      onSave={value => grant(grantingLink, value)}
    />}
    {editing === "new" && <LinkForm key={draftLink.url || "blank"} idPrefix={`${project.id}-new`} initial={draftLink} team={members} resourceTeams={resourceTeams} onlyFor={focus ? first : ""} isAdmin={isAdmin} busy={busy === "save"} onCancel={() => setEditing(null)} onSave={save} />}
    {shown.length > 0 && <ul className={styles.list}>
      {shown.map(link => editing === link.id && editable(link)
        ? <li key={link.id} className={styles.row}><LinkForm idPrefix={link.id} initial={{ ...EMPTY, ...link }} team={members} resourceTeams={resourceTeams} onlyFor={focus ? first : ""} ownerType={link.github?.ownerType} isAdmin={isAdmin} busy={busy === "save"} onCancel={() => setEditing(null)} onSave={value => save({ ...value, id: link.id })} /></li>
        : <LinkRow key={link.id} link={link} resourceTeams={resourceTeams}>
          {link.kind === "repository" && <RepositoryAccessPanel
            project={project}
            link={link}
            team={members}
            members={focus ? linkAudience(link, members).filter(member => member.id === focus) : linkAudience(link, members)}
            scope={focus ? "intern" : "project"}
            canEdit={canManage(link)}
            automatic={Boolean(github.enabled && link.github?.installed)}
            githubEnabled={Boolean(github.enabled && invitationUrl(link.url))}
            installUrl={github.installUrl}
            onLinkChange={next => setLinks(current => current.map(item => item.id === next.id ? next : item))}
            onNotify={onNotify}
          />}
          {focus && canManage(link) && !editable(link) && (removing?.id === link.id && !inheritsLink(link, focus, resourceTeams)
            ? <div className={styles.confirm} role="alert">
              <span>Remove {first} from “{link.label}”? Everyone else keeps it.</span>
              <button type="button" className={styles.ghost} disabled={busy === `leave:${link.id}`} onClick={() => setRemoving(null)}>Keep</button>
              <button type="button" className={styles.danger} disabled={busy === `leave:${link.id}`} onClick={() => leave(removing)}>{busy === `leave:${link.id}` ? "Removing…" : `Remove ${first}`}</button>
            </div>
            : <p className={styles.sharedNote}>
              <Users size={13} aria-hidden="true" />
              {inheritsLink(link, focus, resourceTeams)
                ? `${first} has access through a team. Manage team sharing on the project page.`
                : <>Edit the resource on the project page. {link.kind !== "repository" && <button type="button" className={styles.inlineButton} onClick={() => setRemoving(link)}>Remove {first}</button>}</>}
            </p>)}
          {editable(link) && (confirmDelete?.id === link.id
            ? <div className={styles.confirm} role="alert">
              <span>Delete “{link.label}”? {focus ? `${first} will lose this link.` : "Interns will lose this link."}</span>
              <button type="button" className={styles.ghost} disabled={busy === link.id} onClick={() => setConfirmDelete(null)}>Keep</button>
              <button type="button" className={styles.danger} disabled={busy === link.id} onClick={() => remove(confirmDelete)}>{busy === link.id ? "Deleting…" : "Delete link"}</button>
            </div>
            : <div className={styles.rowActions}>
              <button type="button" className={styles.ghost} onClick={() => { setEditing(link.id); setConfirmDelete(null); }}><Pencil size={13} aria-hidden="true" /> Edit<span className={styles.srOnly}> {link.label}</span></button>
              <button type="button" className={styles.ghost} onClick={() => setConfirmDelete(link)}><Trash2 size={13} aria-hidden="true" /> Delete<span className={styles.srOnly}> {link.label}</span></button>
            </div>)}
        </LinkRow>)}
    </ul>}
    {others.length > 0 && <div className={styles.moreResources}>
      <h4>More resources on this project</h4>
      <p className={styles.optional}>Give {first} individual access to a resource. Existing recipients keep their access.</p>
      <ul className={styles.moreList}>
        {others.map(link => {
          const kind = kindOf(link.kind), Icon = kind.icon;
          return <li key={link.id}>
            <span className={styles.moreIcon} aria-hidden="true"><Icon size={14} /></span>
            <span className={styles.moreText}><strong>{link.label}</strong><small>{kind.label} · shared with {audienceLabel(linkAudienceSize(link))}</small></span>
            <button type="button" className={styles.secondary} disabled={granting?.id === link.id} onClick={() => { setGranting(link); setEditing(null); setConfirmDelete(null); }}><Plus size={13} aria-hidden="true" /> Give {first} access<span className={styles.srOnly}> to {link.label}</span></button>
          </li>;
        })}
      </ul>
    </div>}
  </section>;
}

/** Editable list of task links for the task form. Saved with the task. */
export function TaskLinksField({ value = [], onChange, disabled, idPrefix = "task-link" }) {
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  function add() {
    const problem = linkProblem(draft);
    if (problem) { setError(problem); return; }
    onChange([...value, { ...draft, label: draft.label.trim(), url: draft.url.trim(), note: (draft.note || "").trim() }]);
    setDraft(null); setError("");
  }
  return <fieldset className={styles.taskField} disabled={disabled}>
    <legend>Task links <span className={styles.optional}>(optional, up to 10)</span></legend>
    {value.length > 0 && <ul className={styles.compact}>
      {value.map((link, index) => <li key={link.id || `${link.url}-${index}`}>
        <span>{kindOf(link.kind).label}: {link.label}{link.visibleToInterns === false && " (staff only)"}</span>
        <button type="button" className={styles.ghost} onClick={() => onChange(value.filter((_, i) => i !== index))}>Remove<span className={styles.srOnly}> {link.label}</span></button>
      </li>)}
    </ul>}
    {draft ? <div className={styles.form} onKeyDown={event => {
      // Enter adds the link instead of submitting the surrounding task form.
      if (event.key === "Enter" && event.target.tagName === "INPUT" && event.target.type !== "checkbox") { event.preventDefault(); add(); }
    }}>
      <LinkFields value={draft} onChange={setDraft} idPrefix={idPrefix} />
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div className={styles.actions}>
        <button type="button" className={styles.ghost} onClick={() => { setDraft(null); setError(""); }}>Cancel</button>
        <button type="button" className={styles.primary} onClick={add}>Add to task</button>
      </div>
    </div> : value.length < 10 && <button type="button" className={styles.secondary} onClick={() => setDraft({ ...EMPTY, kind: "docs" })}><Plus size={14} aria-hidden="true" /> Add link</button>}
  </fieldset>;
}
