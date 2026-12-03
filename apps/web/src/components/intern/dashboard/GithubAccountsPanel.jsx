"use client";

import { useState } from "react";
import { AlertTriangle, Building2, ExternalLink, Github, Plus, RefreshCw, ShieldCheck, UserRound } from "lucide-react";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Panel } from "./DashboardUI";
import styles from "./settings.module.css";
import own from "./github-accounts.module.css";

/** What an account allows, in one sentence. */
function describe(row) {
  if (!row.installed) return "The Olentra GitHub app isn’t installed on this account yet, so its repositories can’t be picked or managed. Install it, then come back here.";
  if (row.suspended) return "The app is suspended on this account. Unsuspend it in the account’s GitHub settings to manage its repositories again.";
  if (row.type === "Organization") return "Interns can get Read, Triage, Write, Maintain or Admin access on its repositories.";
  return "GitHub gives collaborators on a personal account’s repositories Write access only. Move a repository to an organization to give Read or Admin.";
}

/** Why an account is on when no admin has chosen yet. */
function origin(row) {
  if (row.byDefault === "owner") return "Owns the Olentra GitHub app, so it’s on unless you switch it off.";
  if (row.byDefault === "env") return "On by default from the server’s GITHUB_COMPANY_ACCOUNTS setting.";
  return "";
}

/**
 * Settings → GitHub: which GitHub accounts (a personal account, one or more organizations) interns can
 * be given repositories from. Admins switch accounts on and off; project managers can look.
 */
export default function GithubAccountsPanel({ commands, notify }) {
  const query = useInternQuery("github.accounts", {});
  const [fresh, setFresh] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const data = fresh || query.data;
  const accounts = data?.accounts || [];
  const canChange = data?.canChange === true;
  const installUrl = data?.installUrl;

  async function toggle(row) {
    setBusy(row.key); setError("");
    try {
      const result = await commands.githubSetAccount(row.key, !row.enabled);
      if (!result.ok) { setError(result.error || "The change could not be saved."); return; }
      if (result.data.accounts) setFresh({ ...data, accounts: result.data.accounts });
      else await query.refresh();
      notify(row.enabled
        ? `${row.login} is switched off. Its repositories are left as they are on GitHub.`
        : `${row.login} is switched on. Its repositories appear in “Add repository” and access is managed within a few minutes.`);
    } finally { setBusy(""); }
  }
  async function reload() {
    setBusy("refresh"); setError("");
    try {
      const result = await commands.githubAccounts(true);
      if (!result.ok) { setError(result.error || "GitHub accounts couldn’t be loaded."); return; }
      setFresh(result.data);
    } finally { setBusy(""); }
  }

  return <Panel className={styles.settingsPanel}>
    <div className={styles.sectionHeading}>
      <span><Github size={19} /></span>
      <div>
        <h2>GitHub accounts</h2>
        <p>Choose which GitHub accounts interns can be given repositories from: your personal account, your organization, or both. Repositories from every account that’s on appear in “Add repository” on a project.</p>
      </div>
    </div>
    <QueryStatus query={query} label="GitHub accounts" compact />
    {data && <>
      <ul className={own.accounts}>
        {accounts.map(row => {
          const organization = row.type === "Organization";
          const from = origin(row);
          return <li key={row.key} className={own.account} data-enabled={row.enabled ? "true" : "false"}>
            <span className={own.icon} data-type={organization ? "organization" : row.type ? "user" : "unknown"} aria-hidden="true">{organization ? <Building2 size={20} /> : <UserRound size={20} />}</span>
            <div className={own.body}>
              <div className={own.titleRow}>
                <a href={`https://github.com/${row.login}`} target="_blank" rel="noopener noreferrer" className={own.name}>{row.login}<span className={own.srOnly}> on GitHub (opens in a new tab)</span></a>
                {row.type && <span className={own.badge} data-tone={organization ? "blue" : "muted"}>{organization ? "Organization · all roles" : "Personal account · Write only"}</span>}
                {!row.installed && <span className={own.badge} data-tone="amber">App not installed</span>}
                {row.suspended && <span className={own.badge} data-tone="red">Suspended</span>}
                {row.installed && <span className={own.badge} data-tone="muted">{row.repositorySelection === "selected" ? "Selected repositories" : "All repositories"}</span>}
              </div>
              <p className={own.meta}>{describe(row)}</p>
              {from && <p className={own.origin}>{from}</p>}
              <div className={own.links}>
                {row.installed && row.settingsUrl && <a href={row.settingsUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={12} aria-hidden="true" /> Choose repositories on GitHub</a>}
                {!row.installed && installUrl && <a href={installUrl} target="_blank" rel="noopener noreferrer"><Plus size={12} aria-hidden="true" /> Install the app on {row.login}</a>}
              </div>
            </div>
            <div className={own.toggle}>
              <span className={own.toggleLabel} aria-hidden="true">{row.enabled ? "In use" : "Off"}</span>
              <button type="button" role="switch" aria-checked={row.enabled} aria-label={`Use ${row.login} for internships`} className={styles.switch} disabled={!canChange || busy !== ""} onClick={() => toggle(row)}><span /></button>
            </div>
          </li>;
        })}
        {!accounts.length && <li className={own.emptyRow}><AlertTriangle size={15} aria-hidden="true" /> The Olentra GitHub app isn’t installed on any account yet.</li>}
      </ul>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={own.footer}>
        <div>
          <strong>Add another account</strong>
          <p>Install the Olentra GitHub app on a personal account or an organization you own, then switch it on here. Choose “All repositories” or pick the ones interns work on.</p>
        </div>
        <div className={own.footerActions}>
          <Button variant="ghost" disabled={busy !== ""} onClick={reload}><RefreshCw size={14} aria-hidden="true" />{busy === "refresh" ? "Checking…" : "Check again"}</Button>
          {installUrl && canChange && <a className={own.installLink} href={installUrl} target="_blank" rel="noopener noreferrer"><Plus size={14} aria-hidden="true" /> Install on an account</a>}
        </div>
      </div>
      <p className={styles.helper}><ShieldCheck size={15} /> Switching an account off pauses invites, role changes and removals on its repositories; nothing is removed from GitHub. {canChange ? "Each change is recorded in Staff & Roles → Activity." : "Only an internship admin can switch accounts on or off."}</p>
    </>}
  </Panel>;
}
