"use client";

import { useEffect, useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import Link from "next/link";
import { AlertTriangle, Bot, Building2, CalendarClock, Check, ChevronDown, Clock, Github, History, Info, Link2, Lock, Mail, MoreHorizontal, Pause, Play, PowerOff, RefreshCw, RotateCcw, ShieldAlert, ShieldCheck, Unlink, UserCheck, UserMinus, UserPlus, Users } from "lucide-react";
import { GiveAccessForm } from "./GiveAccessForm";
import { useInternship } from "./InternshipProvider";
import { civilToday } from "@/lib/intern/schedule.mjs";
import { describeAudit } from "@/lib/intern/audit-labels.mjs";
import { inheritsLink, projectLinkInput } from "@/lib/intern/project-membership.mjs";
import { DEFAULT_ROLE, MAX_ACCESS_DAYS, REPOSITORY_ROLES, ROLE_CAPABILITIES, accessStatus, accessSummary, addDays, canHaveCapability, endDatePresets, isElevated, roleOf, rolesSupported, untilLabel } from "@/lib/intern/repository-roles.mjs";
import styles from "./repository-access.module.css";

const TRANSFER_HELP = "https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository";
const STATUS_ICONS = { granted: Check, invited: Mail, pending: Clock, waiting: Clock, failed: AlertTriangle, removed: AlertTriangle, applying: RefreshCw, mismatch: AlertTriangle, paused: Pause, pausing: Pause, ended: CalendarClock, ending: CalendarClock };
/** States worth a sentence under the row, not just a badge. */
const EXPLAINED = new Set(["failed", "removed", "mismatch", "applying", "pausing", "ending", "waiting"]);

const GITHUB_SETTINGS = "/intern/dashboard/settings?tab=github";
/** owner and repo of a github.com link, as typed (for display and GitHub settings links). */
function repositoryOf(url) {
  try {
    const parsed = new URL(url);
    if (!/^(www\.)?github\.com$/i.test(parsed.hostname)) return null;
    const [owner, repo] = parsed.pathname.split("/").filter(Boolean);
    return owner && repo ? { owner, repo: repo.replace(/\.git$/i, "") } : null;
  } catch { return null; }
}
/** The username in a GitHub profile link from the application form, for example https://github.com/svg-Adnan. */
export function usernameFromProfile(value) {
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/?(?:[?#].*)?$/i.exec(String(value || "").trim());
  return match ? match[1] : "";
}
const initialsOf = member => member.initials || String(member.name || "?").split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
const names = list => list.length === 1 ? list[0] : list.length === 2 ? `${list[0]} and ${list[1]}` : `${list.length} interns`;
function timeAgo(value) {
  const ms = Date.now() - Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Who can use one repository, at which GitHub role, and until when. Staff set a default
 * role for the repository and override it per intern; pause, end dates and bulk changes
 * sit beside it. The GitHub sync applies changes within a couple of minutes.
 */
export function RepositoryAccessPanel({ project, link, members, team = [], canEdit: editable, automatic, githubEnabled, installUrl, onLinkChange, onNotify, scope = "project" }) {
  // On an intern's own page the panel shows only them: no repository-wide default and no "Everyone" changes.
  const internOnly = scope === "intern";
  const canEdit = editable && scope !== "team";
  const { commands, account } = useInternship();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  const today = civilToday();
  const supported = rolesSupported(link);
  const defaultRole = supported ? link.role || DEFAULT_ROLE : DEFAULT_ROLE;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(null);
  const [bulkDate, setBulkDate] = useState(false);
  /** The row whose GitHub account is being linked or unlinked. */
  const [accountEdit, setAccountEdit] = useState(null);
  /** GitHub accounts linked or unlinked here, shown until the project reloads: id → login, or null once unlinked. */
  const [linked, setLinked] = useState({});
  const repository = repositoryOf(link.url);
  const canLinkAccounts = isAdmin && canEdit && githubEnabled;
  // A GitHub repository the sync hasn't looked at yet (just added): neither managed nor tracked by hand until checked.
  const checking = Boolean(githubEnabled && !link.github);
  const checkStarted = useRef(false);
  useEffect(() => {
    if (!checking || !canEdit || checkStarted.current) return;
    checkStarted.current = true;
    void commands.githubCheckLink(project.id, link.id).then(result => {
      if (result.ok && result.data?.link?.github) onLinkChange(result.data.link);
    });
  }, [checking, canEdit, commands, project.id, link.id, onLinkChange]);
  /** Interns on the project who can't use this repository yet. */
  const candidates = team.filter(person => !members.some(member => member.id === person.id));
  const [adding, setAdding] = useState(null);
  const showAdd = canEdit && !internOnly && candidates.length > 0 && !adding;

  const rows = members.map(original => {
    const member = Object.hasOwn(linked, original.id) ? { ...original, githubAccount: linked[original.id] ? { login: linked[original.id] } : null } : original;
    const entry = link.access?.[member.id] || {};
    return { member, entry, status: accessStatus({ link, member, entry, today, automatic }) };
  });
  const summary = accessSummary(rows.map(row => row.status));
  const everyone = members.map(member => member.id);
  const internshipEnd = id => project.teamInterns?.find(item => item.applicationId === id)?.endOn;
  const shared = members.length ? endDatePresets(today, members.map(member => internshipEnd(member.id)).filter(Boolean).sort().at(-1)) : [];

  async function run(key, action, success) {
    setBusy(key); setError("");
    try {
      const result = await action();
      if (!result.ok) { setError(result.error || "The change could not be saved."); return false; }
      if (result.data?.link) onLinkChange(result.data.link);
      if (success) onNotify?.(success);
      return true;
    } finally { setBusy(""); }
  }
  const later = automatic ? " GitHub updates within a few minutes." : "";
  const override = (key, ids, change, success) => run(key, () => commands.setRepositoryOverrides(project.id, link.id, ids, change), success);
  const saveDefault = role => run("default", () => commands.saveProjectLink(project.id, projectLinkInput({ ...link, role })), `Interns on ${link.label} now get ${roleOf(role).name} by default.${later}`);

  /** Maintain and Admin can change or delete the repository, so they're confirmed first. */
  function chooseRole(role, where, label, apply) {
    const go = async () => { setConfirm(null); await apply(); };
    if (isElevated(role)) setConfirm({ where, role, label, go });
    else void go();
  }
  const setRoleFor = (member, role) => chooseRole(role, member.id, `to ${member.name}`, () => override(`row:${member.id}`, [member.id], { role }, `${member.name} now has ${roleOf(role).name} access.${later}`));
  const setRoleForEveryone = role => chooseRole(role, "header", `to all ${members.length} interns`, () => override("bulk", everyone, { role }, `Everyone on ${link.label} now has ${roleOf(role).name} access.${later}`));
  const setDefaultRole = role => chooseRole(role, "header", "as this repository’s default", () => saveDefault(role));

  async function resend(member) {
    await run(`row:${member.id}`, () => commands.githubResend(project.id, member.id, link.id), `A new invite will be sent to ${member.name} within a few minutes.`);
  }
  async function adopt(member) {
    await run(`row:${member.id}`, () => commands.githubAdopt(project.id, link.id, member.id), `The dashboard now manages ${member.name}’s access to ${link.label}.`);
  }
  /** Links a GitHub username to an intern who hasn't connected GitHub. Returns an error message, or "". */
  async function linkAccount(member, login) {
    const result = await commands.githubLinkAccount(member.id, login);
    if (!result.ok) return result.error || "The GitHub account could not be linked.";
    setLinked(current => ({ ...current, [member.id]: result.data.login }));
    setAccountEdit(null);
    onNotify?.(`Linked @${result.data.login} to ${member.name}.${automatic ? " GitHub invites go out within a few minutes; they still need to accept them." : ""}`);
    return "";
  }
  async function unlinkAccount(member, login) {
    const ok = await run(`row:${member.id}`, () => commands.githubUnlinkAccount(member.id), `Unlinked @${login} from ${member.name}.${automatic ? " Their access on GitHub is removed within a few minutes." : ""}`);
    if (ok) { setLinked(current => ({ ...current, [member.id]: null })); setAccountEdit(null); }
  }
  /** Gives more interns access, each with the chosen role. Returns an error message, or "". */
  async function addInterns({ ids, role }) {
    const result = await commands.setLinkMembers(project.id, link.id, { add: ids, expectedVersion: adding.audienceVersion || 0, ...(role ? { role } : {}) });
    if (!result.ok) return result.error || "Access could not be given.";
    onLinkChange(result.data.link);
    setAdding(null);
    const who = ids.length === 1 ? (team.find(person => person.id === ids[0])?.name || "1 intern") : `${ids.length} interns`;
    onNotify?.(`Gave ${who} ${roleOf(role || DEFAULT_ROLE).name} access to ${link.label}.${automatic ? " GitHub invites go out within a few minutes." : ""}`);
    return "";
  }
  async function removeIntern(member) {
    const ok = await run(`row:${member.id}`, () => commands.setLinkMembers(project.id, link.id, { remove: [member.id], expectedVersion: accountEdit.expectedVersion }), `Removed ${member.name} from ${link.label}. Everyone else keeps their access.${later}`);
    if (ok) setAccountEdit(null);
  }
  async function setManual(member, granted) {
    const key = `row:${member.id}`;
    const ok = await run(key, () => commands.setRepositoryAccess(project.id, link.id, member.id, granted ? "granted" : "pending"));
    if (ok) onLinkChange({ ...link, access: { ...(link.access || {}), [member.id]: { status: granted ? "granted" : "pending" } } });
  }

  const pausedCount = rows.filter(row => row.status.access.paused).length;
  const datedCount = rows.filter(row => row.status.access.until).length;
  const overrideCount = members.filter(member => link.overrides?.[member.id]).length;

  return <section className={styles.panel} aria-label={`Access to ${link.label}`}>
    <header className={styles.head}>
      <div className={styles.headText}>
        <h4><ShieldCheck size={15} aria-hidden="true" /> Repository access</h4>
        {!internOnly && <p className={styles.summary} aria-live="polite">
          {summary.total ? <>
            <span>{summary.total} {summary.total === 1 ? "intern" : "interns"}</span>
            {summary.active > 0 && <span data-tone="green">{summary.active} with access</span>}
            {summary.waiting > 0 && <span data-tone="amber">{summary.waiting} waiting</span>}
            {summary.off > 0 && <span data-tone="muted">{summary.off} paused or ended</span>}
            {summary.problems > 0 && <span data-tone="red">{summary.problems} need attention</span>}
          </> : <span>No interns yet</span>}
        </p>}
      </div>
      {scope === "project" && (members.length > 0 || showAdd) && <div className={styles.headControls}>
        {showAdd && <button type="button" className={styles.bulkButton} disabled={busy !== ""} onClick={() => setAdding(link)}><UserPlus size={14} aria-hidden="true" /> Add interns</button>}
        {members.length > 0 && <>
        <RoleMenu
          label="Default role"
          value={defaultRole}
          caption="Default"
          disabled={!canEdit || busy !== ""}
          locked={!supported}
          isAdmin={isAdmin}
          onChange={role => role !== defaultRole && setDefaultRole(role)}
        />
        {canEdit && <BulkMenu
          count={members.length}
          supported={supported}
          isAdmin={isAdmin}
          disabled={busy !== ""}
          pausedCount={pausedCount}
          activeCount={members.length - pausedCount}
          datedCount={datedCount}
          overrideCount={overrideCount}
          onRole={setRoleForEveryone}
          onPause={paused => override("bulk", everyone, { paused }, paused ? `Paused access to ${link.label} for everyone.${later}` : `Resumed access to ${link.label} for everyone.${later}`)}
          onDate={() => setBulkDate(true)}
          onClearDates={() => override("bulk", everyone, { until: null }, `Removed end dates on ${link.label}.`)}
          onReset={() => override("bulk", everyone, "reset", `Everyone on ${link.label} is back to the default role, with no pause or end date.${later}`)}
        />}
      </>}
      </div>}
    </header>

    {!supported && <div className={styles.notice} data-tone="info">
      <Building2 size={16} aria-hidden="true" />
      <p><strong>Roles need a GitHub organization.</strong> This repository belongs to {repository ? <>the personal GitHub account <strong>{repository.owner}</strong></> : "a personal GitHub account"}, so GitHub gives every collaborator Write access. Transfer it to your organization to use Read, Triage, Maintain or Admin; interns stay managed after the move. Pause and end dates still work. {repository && canEdit && <><a href={`https://github.com/${repository.owner}/${repository.repo}/settings`} target="_blank" rel="noopener noreferrer">Transfer it on GitHub<span className={styles.srOnly}> (opens in a new tab)</span></a> · </>}<a href={TRANSFER_HELP} target="_blank" rel="noopener noreferrer">How to transfer a repository<span className={styles.srOnly}> (opens in a new tab)</span></a></p>
    </div>}
    {githubEnabled && link.github?.installed === false && (link.github?.accountOff
      ? <div className={styles.notice} data-tone="warning">
        <PowerOff size={16} aria-hidden="true" />
        <p>The GitHub account <strong>{repository?.owner || "that owns this repository"}</strong> is switched off for internships, so the dashboard doesn’t invite, change or remove anyone here. Records below are kept for when it’s back. {isAdmin ? <Link href={GITHUB_SETTINGS}>Switch it on in Settings → GitHub</Link> : "An internship admin can switch it on in Settings → GitHub."}</p>
      </div>
      : <div className={styles.notice} data-tone="warning">
        <AlertTriangle size={16} aria-hidden="true" />
        <p>The Olentra GitHub app isn’t installed on {repository ? <strong>{repository.owner}</strong> : "this repository’s account"}, or the account isn’t switched on, so invites aren’t automatic. Add people on GitHub yourself; the Granted/Pending switches, roles, pauses and end dates below are only a record and send nothing to GitHub.{installUrl && canEdit ? <> <a href={installUrl} target="_blank" rel="noopener noreferrer">Install the app</a></> : null}{isAdmin ? <>{installUrl && canEdit ? ", then check" : " Check"} <Link href={GITHUB_SETTINGS}>Settings → GitHub</Link>.</> : null}</p>
      </div>)}
    {automatic && <p className={styles.hint}><Bot size={13} aria-hidden="true" /> Invites, role changes and removals happen automatically, usually within two minutes. Access is removed when an intern leaves the project or their internship ends.</p>}
    {checking && <p className={styles.hint} role="status"><RefreshCw size={13} aria-hidden="true" /> Checking whether the Olentra GitHub app manages this repository. Invites start automatically if it does.</p>}
    {!automatic && !checking && !githubEnabled && canEdit && rows.length > 0 && link.visibleToInterns !== false && <p className={styles.hint}><Info size={13} aria-hidden="true" /> Invites aren’t automatic for this link. Add people yourself, then mark them Granted to keep track; the switches send nothing anywhere.</p>}

    {adding && canEdit && <GiveAccessForm
      link={adding}
      candidates={candidates}
      isAdmin={isAdmin}
      title={candidates.length === 1 ? `Give ${candidates[0].name} access to ${link.label}` : `Give more interns access to ${link.label}`}
      onCancel={() => setAdding(null)}
      onSave={addInterns}
    />}
    {confirm?.where === "header" && <ElevatedConfirm confirm={confirm} onCancel={() => setConfirm(null)} />}
    {bulkDate && <BulkDateEditor
      today={today}
      presets={shared}
      busy={busy === "bulk"}
      onCancel={() => setBulkDate(false)}
      onSave={async until => { if (await override("bulk", everyone, { until }, `Everyone on ${link.label} has access until ${untilLabel(until, today).replace(/^Until /, "")}.`)) setBulkDate(false); }}
    />}
    {error && <p role="alert" className={styles.error}><AlertTriangle size={13} aria-hidden="true" /> {error}</p>}

    {link.visibleToInterns === false
      ? <p className={styles.empty}>Staff only: interns don’t see this repository and get no access.{canEdit && !internOnly && candidates.length > 0 ? " Use “Add interns” to share it with chosen interns." : ""}</p>
      : !rows.length
        ? <p className={styles.empty}>{link.teamIds?.length ? "No eligible team members currently have this resource." : "Assign interns to the project to manage their access."}</p>
        : <ul className={styles.rows}>
          {rows.map(({ member, entry, status }) => {
            const rowBusy = busy === `row:${member.id}` || busy === "bulk";
            const login = member.githubAccount?.login || entry.login;
            const profileUrl = !automatic && typeof member.github === "string" && /^https:\/\//.test(member.github) ? member.github : null;
            const Icon = STATUS_ICONS[status.kind] || Clock;
            const hasOverride = Boolean(link.overrides?.[member.id]);
            const inherited = inheritsLink(link, member.id, project.resourceTeams);
            const canResend = automatic && ["invited", "failed", "removed"].includes(status.kind);
            const canAdopt = automatic && isAdmin && status.handAdded;
            return <li key={member.id} className={styles.row} data-kind={status.kind} aria-busy={rowBusy || undefined}>
              <div className={styles.person}>
                <span className={styles.avatar} style={member.avatarColor ? { "--avatar": member.avatarColor } : undefined} aria-hidden="true">{initialsOf(member)}</span>
                <span className={styles.personText}>
                  <strong>{member.name}{inherited && <span className={styles.handle}> · via team</span>}</strong>
                  {login ? <span className={styles.handle}>@{login}</span>
                    : profileUrl ? <a className={styles.handle} href={profileUrl} target="_blank" rel="noopener noreferrer">GitHub profile<span className={styles.srOnly}> of {member.name} (opens in a new tab)</span></a>
                      : <span className={styles.handle} data-missing="true">{automatic ? "GitHub not connected" : "No GitHub profile"}</span>}
                </span>
              </div>
              {/* Status, role and end date: their own columns on wide panels, one wrapping line on narrow ones. */}
              <div className={styles.chips}>
              <div className={styles.state}>
                {checking
                  ? <span className={styles.status} data-tone="muted" data-checking="true"><RefreshCw size={12} aria-hidden="true" /> Checking GitHub…</span>
                  : automatic || !canEdit
                  ? <span className={styles.status} data-tone={status.tone}><Icon size={12} aria-hidden="true" /> {status.label}</span>
                  : <label className={styles.switch} data-on={entry.status === "granted"} title="Only a record for you: it doesn’t send a GitHub invite.">
                    <input type="checkbox" role="switch" checked={entry.status === "granted"} disabled={rowBusy} onChange={event => setManual(member, event.target.checked)} />
                    <span aria-hidden="true" />{entry.status === "granted" ? "Granted" : "Pending"}<span className={styles.srOnly}> for {member.name}</span>
                  </label>}
              </div>
                <RoleMenu
                  label={`Role for ${member.name}`}
                  value={status.role}
                  caption={status.access.inherited ? "Default" : null}
                  disabled={!canEdit || rowBusy}
                  locked={!supported}
                  isAdmin={isAdmin}
                  defaultRole={status.access.inherited ? null : defaultRole}
                  onReset={() => override(`row:${member.id}`, [member.id], { role: null }, `${member.name} is back to the default role (${roleOf(defaultRole).name}).${later}`)}
                  onChange={role => role !== status.role && setRoleFor(member, role)}
                />
                <EndDate
                  until={status.access.until}
                  today={today}
                  presets={endDatePresets(today, internshipEnd(member.id))}
                  name={member.name}
                  disabled={!canEdit || rowBusy}
                  onSave={until => override(`row:${member.id}`, [member.id], { until }, until ? `${member.name} has access until ${untilLabel(until, today).replace(/^Until /, "")}.` : `${member.name} has no end date.`)}
                />
              </div>
              {canEdit && <div className={styles.menuCell}>
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button type="button" className={styles.iconButton} disabled={rowBusy} aria-label={`More access actions for ${member.name}`}><MoreHorizontal size={17} aria-hidden="true" /></button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className={styles.menu} align="end" sideOffset={6} collisionPadding={12}>
                      {status.access.paused
                        ? <DropdownMenu.Item className={styles.menuItem} onSelect={() => override(`row:${member.id}`, [member.id], { paused: false }, `Resumed ${member.name}’s access to ${link.label}.${automatic ? " A new invite goes out within a few minutes." : ""}`)}><Play size={14} aria-hidden="true" /> Resume access</DropdownMenu.Item>
                        : <DropdownMenu.Item className={styles.menuItem} onSelect={() => override(`row:${member.id}`, [member.id], { paused: true }, `Paused ${member.name}’s access to ${link.label}.${later}`)}><Pause size={14} aria-hidden="true" /> Pause access</DropdownMenu.Item>}
                      {canResend && <DropdownMenu.Item className={styles.menuItem} onSelect={() => resend(member)}><RefreshCw size={14} aria-hidden="true" /> Resend invite</DropdownMenu.Item>}
                      {canAdopt && <DropdownMenu.Item className={styles.menuItem} onSelect={() => adopt(member)}><UserCheck size={14} aria-hidden="true" /> Manage from the dashboard</DropdownMenu.Item>}
                      {canLinkAccounts && !member.githubAccount?.login && <DropdownMenu.Item className={styles.menuItem} onSelect={() => setAccountEdit({ id: member.id, kind: "link" })}><Link2 size={14} aria-hidden="true" /> Link GitHub account…</DropdownMenu.Item>}
                      {canLinkAccounts && member.githubAccount?.login && <DropdownMenu.Item className={styles.menuItem} onSelect={() => setAccountEdit({ id: member.id, kind: "unlink" })}><Unlink size={14} aria-hidden="true" /> Unlink GitHub account</DropdownMenu.Item>}
                      {hasOverride && <>
                        <DropdownMenu.Separator className={styles.menuSeparator} />
                        <DropdownMenu.Item className={styles.menuItem} onSelect={() => override(`row:${member.id}`, [member.id], "reset", `${member.name} is back to the repository default.${later}`)}><RotateCcw size={14} aria-hidden="true" /> Reset to repository default</DropdownMenu.Item>
                      </>}
                      {!inherited && <>
                        <DropdownMenu.Separator className={styles.menuSeparator} />
                        <DropdownMenu.Item className={styles.menuItem} data-tone="danger" onSelect={() => setAccountEdit({ id: member.id, kind: "remove", expectedVersion: link.audienceVersion || 0 })}><UserMinus size={14} aria-hidden="true" /> Remove from this repository</DropdownMenu.Item>
                      </>}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </div>}
              {(EXPLAINED.has(status.kind) || status.handAdded) && <p className={styles.detail} data-tone={status.tone}>{status.handAdded && status.kind === "granted" ? <><Info size={12} aria-hidden="true" /> {status.detail}{isAdmin ? " Use “Manage from the dashboard” in the row’s menu to take it over." : ""}</> : status.kind === "waiting" && canLinkAccounts ? `${status.detail} If they can’t, link their GitHub username from the row’s menu.` : status.detail}</p>}
              {confirm?.where === member.id && <ElevatedConfirm confirm={confirm} onCancel={() => setConfirm(null)} />}
              {canEdit && !inherited && accountEdit?.id === member.id && accountEdit.kind === "remove" && <div className={styles.confirm} role="alertdialog" aria-label={`Remove ${member.name} from ${link.label}?`}>
                <UserMinus size={18} aria-hidden="true" />
                <div className={styles.confirmBody}>
                  <strong>Remove {member.name} from {link.label}?</strong>
                  <p>{member.name.split(/\s+/)[0]} loses this resource. Any separate GitHub access through another project stays in place. Everyone else keeps their access.</p>
                  <div className={styles.confirmActions}>
                    <button type="button" className={styles.ghostButton} disabled={rowBusy} onClick={() => setAccountEdit(null)}>Cancel</button>
                    <button type="button" className={styles.dangerButton} disabled={rowBusy} onClick={() => removeIntern(member)}>{rowBusy ? "Removing…" : "Remove from repository"}</button>
                  </div>
                </div>
              </div>}
              {accountEdit?.id === member.id && accountEdit.kind === "link" && <LinkGithubForm member={member} onCancel={() => setAccountEdit(null)} onSave={login => linkAccount(member, login)} />}
              {accountEdit?.id === member.id && accountEdit.kind === "unlink" && member.githubAccount?.login && <div className={styles.confirm} role="alertdialog" aria-label={`Unlink @${member.githubAccount.login}?`}>
                <Unlink size={18} aria-hidden="true" />
                <div className={styles.confirmBody}>
                  <strong>Unlink @{member.githubAccount.login} from {member.name}?</strong>
                  <p>The dashboard stops treating this GitHub account as theirs: access it gave on GitHub is removed within a few minutes, until they connect GitHub again or you link another account.</p>
                  <div className={styles.confirmActions}>
                    <button type="button" className={styles.ghostButton} disabled={rowBusy} onClick={() => setAccountEdit(null)}>Cancel</button>
                    <button type="button" className={styles.dangerButton} disabled={rowBusy} onClick={() => unlinkAccount(member, member.githubAccount.login)}>{rowBusy ? "Unlinking…" : "Unlink account"}</button>
                  </div>
                </div>
              </div>}
            </li>;
          })}
        </ul>}

    <div className={styles.foot}>
      <RoleGuide current={defaultRole} />
      {scope !== "team" && <AccessHistory project={project} link={link} members={members} onlyFor={internOnly ? members[0]?.id : null} />}
    </div>
  </section>;
}

/** A role pill that opens the list of roles. Elevated roles are marked, and locked for non-admins. */
function RoleMenu({ label, value, caption, disabled, locked, isAdmin, defaultRole, onReset, onChange }) {
  const role = roleOf(value);
  // Picking Maintain or Admin opens a confirmation, which keeps focus instead of the pill.
  const handOff = useRef(false);
  const pill = <button type="button" className={styles.rolePill} data-tone={role.tone} data-inherited={caption ? "true" : undefined} disabled={disabled || locked} aria-label={`${label}: ${role.name}${caption ? " (repository default)" : ""}${locked ? ". Locked: GitHub gives Write on personal-account repositories." : ""}`}>
    <span className={styles.dot} aria-hidden="true" />
    <span className={styles.roleName}>{role.name}</span>
    {caption && <span className={styles.caption}>{caption}</span>}
    {locked ? <Lock size={12} aria-hidden="true" /> : !disabled && <ChevronDown size={13} aria-hidden="true" />}
  </button>;
  if (disabled || locked) return pill;
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger asChild>{pill}</DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className={`${styles.menu} ${styles.roleMenu}`} align="end" sideOffset={6} collisionPadding={12} onCloseAutoFocus={event => { if (handOff.current) { event.preventDefault(); handOff.current = false; } }}>
        <DropdownMenu.Label className={styles.menuLabel}>{label}</DropdownMenu.Label>
        <DropdownMenu.RadioGroup value={value} onValueChange={next => { handOff.current = isElevated(next) && next !== value; onChange(next); }}>
          {REPOSITORY_ROLES.map(option => {
            const adminOnly = option.elevated && !isAdmin;
            return <DropdownMenu.RadioItem key={option.key} value={option.key} disabled={adminOnly} className={styles.roleOption} data-tone={option.tone} aria-label={`${option.name}: ${option.summary}${adminOnly ? " Admins only." : ""}`}>
              <span className={styles.dot} aria-hidden="true" />
              <span className={styles.roleText}>
                <strong>{option.name}{option.elevated && <ShieldAlert size={12} aria-label="Sensitive role" />}</strong>
                <small>{option.summary}</small>
              </span>
              {adminOnly ? <span className={styles.adminOnly}><Lock size={11} aria-hidden="true" /> Admins only</span>
                : <DropdownMenu.ItemIndicator className={styles.indicator}><Check size={15} aria-hidden="true" /></DropdownMenu.ItemIndicator>}
            </DropdownMenu.RadioItem>;
          })}
        </DropdownMenu.RadioGroup>
        {defaultRole && onReset && <>
          <DropdownMenu.Separator className={styles.menuSeparator} />
          <DropdownMenu.Item className={styles.menuItem} onSelect={onReset}><RotateCcw size={14} aria-hidden="true" /> Use the repository default ({roleOf(defaultRole).name})</DropdownMenu.Item>
        </>}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

/** Changes for every intern on the repository at once. */
function BulkMenu({ count, supported, isAdmin, disabled, pausedCount, activeCount, datedCount, overrideCount, onRole, onPause, onDate, onClearDates, onReset }) {
  // A confirmation (Maintain or Admin) or the end-date form takes focus after the menu closes.
  const handOff = useRef(false);
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger asChild>
      <button type="button" className={styles.bulkButton} disabled={disabled}><Users size={14} aria-hidden="true" /> Everyone <ChevronDown size={13} aria-hidden="true" /></button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className={`${styles.menu} ${styles.roleMenu}`} align="end" sideOffset={6} collisionPadding={12} onCloseAutoFocus={event => { if (handOff.current) { event.preventDefault(); handOff.current = false; } }}>
        <DropdownMenu.Label className={styles.menuLabel}>Apply to all {count} {count === 1 ? "intern" : "interns"}</DropdownMenu.Label>
        {supported && REPOSITORY_ROLES.map(option => {
          const adminOnly = option.elevated && !isAdmin;
          return <DropdownMenu.Item key={option.key} className={styles.roleOption} data-tone={option.tone} disabled={adminOnly} aria-label={`Set everyone to ${option.name}${adminOnly ? ". Admins only." : ""}`} onSelect={() => { handOff.current = option.elevated; onRole(option.key); }}>
            <span className={styles.dot} aria-hidden="true" />
            <span className={styles.roleText}><strong>Set everyone to {option.name}{option.elevated && <ShieldAlert size={12} aria-label="Sensitive role" />}</strong></span>
            {adminOnly && <span className={styles.adminOnly}><Lock size={11} aria-hidden="true" /> Admins only</span>}
          </DropdownMenu.Item>;
        })}
        {supported && <DropdownMenu.Separator className={styles.menuSeparator} />}
        {activeCount > 0 && <DropdownMenu.Item className={styles.menuItem} onSelect={() => onPause(true)}><Pause size={14} aria-hidden="true" /> Pause everyone</DropdownMenu.Item>}
        {pausedCount > 0 && <DropdownMenu.Item className={styles.menuItem} onSelect={() => onPause(false)}><Play size={14} aria-hidden="true" /> Resume everyone</DropdownMenu.Item>}
        <DropdownMenu.Item className={styles.menuItem} onSelect={() => { handOff.current = true; onDate(); }}><CalendarClock size={14} aria-hidden="true" /> Set an end date for everyone…</DropdownMenu.Item>
        {datedCount > 0 && <DropdownMenu.Item className={styles.menuItem} onSelect={onClearDates}><CalendarClock size={14} aria-hidden="true" /> Remove all end dates</DropdownMenu.Item>}
        {overrideCount > 0 && <>
          <DropdownMenu.Separator className={styles.menuSeparator} />
          <DropdownMenu.Item className={styles.menuItem} onSelect={onReset}><RotateCcw size={14} aria-hidden="true" /> Reset everyone to the default</DropdownMenu.Item>
        </>}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

/** Spelled-out confirmation before Maintain or Admin, which can change or delete the repository. */
/** Staff link an intern's GitHub username when the intern can't connect GitHub themselves. */
function LinkGithubForm({ member, onCancel, onSave }) {
  const suggested = usernameFromProfile(member.github);
  const [value, setValue] = useState(suggested);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef(null);
  // The menu that opened this is still closing (and holding focus) during this render.
  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  async function submit(event) {
    event.preventDefault();
    if (!value.trim()) { setError("Enter their GitHub username."); return; }
    setBusy(true); setError("");
    try { const message = await onSave(value.trim()); if (message) setError(message); }
    finally { setBusy(false); }
  }
  return <form className={styles.linkAccount} onSubmit={submit} aria-label={`Link a GitHub account to ${member.name}`} noValidate>
    <Github size={18} aria-hidden="true" />
    <div className={styles.confirmBody}>
      <strong>Link {member.name}’s GitHub account</strong>
      <p>For interns who can’t connect GitHub in their portal. Make sure the account is theirs: invites go to it, and they still accept them on GitHub.{suggested ? " Filled in from the GitHub profile on their application." : ""}</p>
      <label className={styles.linkField}>
        <span>GitHub username or profile link</span>
        <input ref={input} value={value} placeholder="octocat" autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={busy} onChange={event => { setValue(event.target.value); setError(""); }} />
      </label>
      {error && <p role="alert" className={styles.error}><AlertTriangle size={13} aria-hidden="true" /> {error}</p>}
      <div className={styles.confirmActions}>
        <button type="button" className={styles.ghostButton} disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className={styles.primaryButton} disabled={busy}>{busy ? "Linking…" : "Link account"}</button>
      </div>
    </div>
  </form>;
}

function ElevatedConfirm({ confirm, onCancel }) {
  const role = roleOf(confirm.role);
  const [busy, setBusy] = useState(false);
  const button = useRef(null);
  // The menu that opened this is still closing (and holding focus) during this render.
  useEffect(() => {
    const frame = requestAnimationFrame(() => button.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div className={styles.confirm} role="alertdialog" aria-label={`Give ${role.name} access?`}>
    <ShieldAlert size={18} aria-hidden="true" />
    <div className={styles.confirmBody}>
      <strong>Give {role.name} access {confirm.label}?</strong>
      <p>{role.key === "admin"
        ? "Admins can manage collaborators and security settings, and can delete or transfer the repository."
        : "Maintainers can manage the repository’s settings, topics, wiki and Pages, without destructive actions."} Consider an end date so it doesn’t last longer than needed.</p>
      <div className={styles.confirmActions}>
        <button type="button" className={styles.ghostButton} disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" ref={button} className={styles.dangerButton} disabled={busy} onClick={async () => { setBusy(true); await confirm.go(); }}>{busy ? "Saving…" : `Give ${role.name} access`}</button>
      </div>
    </div>
  </div>;
}

function DateFields({ value, onChange, today, presets, idPrefix }) {
  return <>
    <div className={styles.presets} role="group" aria-label="Quick choices">
      {presets.map(preset => <button key={preset.label} type="button" className={styles.preset} aria-pressed={value === preset.value} onClick={() => onChange(preset.value)}>{preset.label}</button>)}
    </div>
    <label className={styles.dateField} htmlFor={`${idPrefix}-date`}>
      <span>Last day of access</span>
      <input id={`${idPrefix}-date`} type="date" min={today} max={addDays(today, MAX_ACCESS_DAYS)} value={value} onChange={event => onChange(event.target.value)} />
    </label>
  </>;
}

/** The end-date chip on a row: shows the date, and edits it in a small popover. */
function EndDate({ until, today, presets, name, disabled, onSave }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(until || "");
  const [busy, setBusy] = useState(false);
  const label = untilLabel(until, today);
  if (disabled) return until ? <span className={styles.dateChip} data-ended={until < today || undefined}><CalendarClock size={12} aria-hidden="true" /> {label}</span> : null;
  async function save(next) {
    setBusy(true);
    try { if (await onSave(next)) setOpen(false); } finally { setBusy(false); }
  }
  return <Popover.Root open={open} onOpenChange={next => { setOpen(next); if (next) setValue(until || ""); }}>
    <Popover.Trigger asChild>
      <button type="button" className={until ? styles.dateChip : styles.dateAdd} data-ended={until && until < today ? "true" : undefined} aria-label={until ? `${label} for ${name}. Change the end date` : `Add an end date for ${name}`}>
        <CalendarClock size={12} aria-hidden="true" /> {until ? label : "End date"}
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className={styles.popover} align="end" sideOffset={6} collisionPadding={12}>
        <form className={styles.dateForm} onSubmit={event => { event.preventDefault(); if (value) void save(value); }}>
          <p className={styles.popoverTitle}>Access for {name} ends</p>
          <p className={styles.popoverHint}>Access is removed after this day (India time).</p>
          <DateFields value={value} onChange={setValue} today={today} presets={presets} idPrefix={`until-${name.replace(/\W+/g, "-")}`} />
          <div className={styles.popoverActions}>
            {until && <button type="button" className={styles.ghostButton} disabled={busy} onClick={() => save(null)}>Remove end date</button>}
            <button type="submit" className={styles.primaryButton} disabled={busy || !value || value < today}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </form>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

function BulkDateEditor({ today, presets, busy, onCancel, onSave }) {
  const [value, setValue] = useState("");
  const title = useRef(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => title.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return <form className={styles.bulkDate} aria-label="End date for everyone" onSubmit={event => { event.preventDefault(); if (value) void onSave(value); }} onKeyDown={event => { if (event.key === "Escape") onCancel(); }}>
    <p className={styles.popoverTitle} tabIndex={-1} ref={title}><CalendarClock size={14} aria-hidden="true" /> End date for everyone</p>
    <DateFields value={value} onChange={setValue} today={today} presets={presets} idPrefix="bulk-until" />
    <div className={styles.popoverActions}>
      <button type="button" className={styles.ghostButton} disabled={busy} onClick={onCancel}>Cancel</button>
      <button type="submit" className={styles.primaryButton} disabled={busy || !value || value < today}>{busy ? "Saving…" : "Apply to everyone"}</button>
    </div>
  </form>;
}

/** What each role can do, as a matrix on wide screens and a list on narrow ones. */
function RoleGuide({ current }) {
  return <details className={styles.disclosure}>
    <summary><Info size={14} aria-hidden="true" /> Compare roles</summary>
    <div className={styles.matrix} role="table" aria-label="What each GitHub role can do">
      <div role="row" className={styles.matrixRow} data-head="true">
        <span role="columnheader" className={styles.matrixLabel}>Can…</span>
        {REPOSITORY_ROLES.map(role => <span key={role.key} role="columnheader" className={styles.matrixRole} data-tone={role.tone} data-current={role.key === current || undefined}>{role.name}</span>)}
      </div>
      {ROLE_CAPABILITIES.map(capability => <div key={capability.label} role="row" className={styles.matrixRow}>
        <span role="rowheader" className={styles.matrixLabel}>{capability.label}</span>
        {REPOSITORY_ROLES.map(role => canHaveCapability(role.key, capability)
          ? <span key={role.key} role="cell" className={styles.yes}><Check size={14} aria-label="Yes" /></span>
          : <span key={role.key} role="cell" className={styles.no} aria-label="No">–</span>)}
      </div>)}
    </div>
    <ul className={styles.roleList}>
      {REPOSITORY_ROLES.map(role => <li key={role.key} data-tone={role.tone}>
        <span className={styles.dot} aria-hidden="true" />
        <span><strong>{role.name}{role.key === current ? " · default" : ""}</strong><small>{role.summary}</small></span>
      </li>)}
    </ul>
  </details>;
}

/** The interns a history row is about: one, several, or those added to or removed from the link. */
const historyPeople = detail => detail?.applicationIds || (detail?.applicationId ? [detail.applicationId] : [...(detail?.added || []), ...(detail?.removed || [])]);
const HISTORY_ICONS = { "project.link.members": UserPlus, "github.invited": Mail, "github.granted": Check, "github.roleChanged": RefreshCw, "github.roleRestored": RotateCcw, "github.revoked": Pause, "github.adopted": UserCheck, "github.repositoryMoved": Building2 };

/** Who changed access to this repository and what the GitHub sync did, newest first. */
function AccessHistory({ project, link, members, onlyFor = null }) {
  const { commands } = useInternship();
  const [state, setState] = useState({ loading: false, error: "", items: null });
  const nameOf = id => members.find(member => member.id === id)?.name;
  // For one intern: rows about them, plus changes to the link itself (which name no intern).
  const visible = items => !onlyFor ? items : items.filter(item => {
    const ids = historyPeople(item.detail);
    return !ids.length || ids.includes(onlyFor);
  });
  async function load() {
    setState(current => ({ ...current, loading: true, error: "" }));
    const result = await commands.repositoryHistory(project.id, link.id);
    setState(result.ok ? { loading: false, error: "", items: result.data.items || [] } : { loading: false, error: result.error || "The history couldn’t be loaded.", items: null });
  }
  return <details className={styles.disclosure} onToggle={event => { if (event.currentTarget.open && !state.items && !state.loading) void load(); }}>
    <summary><History size={14} aria-hidden="true" /> Access history</summary>
    {state.loading && <p className={styles.muted} role="status">Loading history…</p>}
    {state.error && <p className={styles.error} role="alert">{state.error} <button type="button" className={styles.linkButton} onClick={load}>Try again</button></p>}
    {state.items && (visible(state.items).length ? <ol className={styles.timeline}>
      {visible(state.items).map(item => {
        const Icon = HISTORY_ICONS[item.action] || ShieldCheck;
        const people = historyPeople(item.detail).map(nameOf).filter(Boolean);
        return <li key={item.id} data-sync={item.action.startsWith("github.") || undefined}>
          <span className={styles.timelineIcon} aria-hidden="true"><Icon size={12} /></span>
          <div>
            <p>{describeAudit(item)}</p>
            <small>{people.length ? `${names(people)} · ` : ""}{item.actorName || "Staff"} · <time dateTime={item.createdAt}>{timeAgo(item.createdAt)}</time></small>
          </div>
        </li>;
      })}
    </ol> : <p className={styles.muted}>No changes recorded yet.</p>)}
  </details>;
}
