"use client";

import { useEffect, useRef, useState } from "react";
import { Lock, ShieldAlert, UserPlus } from "lucide-react";
import { DEFAULT_ROLE, REPOSITORY_ROLES, isElevated, roleOf, rolesSupported } from "@/lib/intern/repository-roles.mjs";
import styles from "./give-access.module.css";

/**
 * Gives one or more interns access to a project resource. On a repository each new intern gets the
 * chosen access level; everyone already on it keeps their own. `onSave({ ids, role })` returns an
 * error message, or "" when it worked.
 */
export function GiveAccessForm({ link, candidates, isAdmin, title, onCancel, onSave }) {
  const repository = link.kind === "repository";
  const supported = rolesSupported(link);
  const linkDefault = repository && supported ? link.role || DEFAULT_ROLE : DEFAULT_ROLE;
  const many = candidates.length > 1;
  const [chosen, setChosen] = useState(() => many ? [] : candidates.map(person => person.id));
  const [role, setRole] = useState(linkDefault);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const first = useRef(null);
  // The menu or button that opened this may still hold focus during this render.
  useEffect(() => {
    const frame = requestAnimationFrame(() => first.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  async function submit(event) {
    event.preventDefault();
    if (!chosen.length) { setError("Choose at least one intern."); return; }
    setBusy(true); setError("");
    try { const message = await onSave({ ids: chosen, role: repository ? role : null }); if (message) setError(message); }
    finally { setBusy(false); }
  }
  const toggle = (id, on) => { setChosen(current => on ? [...new Set([...current, id])] : current.filter(item => item !== id)); setError(""); };
  return <form className={styles.form} onSubmit={submit} noValidate aria-label={title}>
    <UserPlus size={18} aria-hidden="true" />
    <div className={styles.body}>
      <strong>{title}</strong>
      {many && <fieldset className={styles.people}>
        <legend>Interns on this project without access</legend>
        {candidates.map((person, index) => <label key={person.id} className={styles.person}>
          <input ref={index === 0 ? first : undefined} type="checkbox" checked={chosen.includes(person.id)} disabled={busy} onChange={event => toggle(person.id, event.target.checked)} />
          <span>{person.name}</span>
          {person.githubAccount?.login ? <small>@{person.githubAccount.login}</small> : repository ? <small data-missing="true">GitHub not connected</small> : null}
        </label>)}
        <button type="button" className={styles.linkButton} disabled={busy} onClick={() => setChosen(chosen.length === candidates.length ? [] : candidates.map(person => person.id))}>{chosen.length === candidates.length ? "Clear" : "Select all"}</button>
      </fieldset>}
      {repository && <label className={styles.role}>
        <span>Access level{many ? " for the interns you add" : ""}</span>
        <select ref={many ? undefined : first} value={role} disabled={busy || !supported} onChange={event => { setRole(event.target.value); setError(""); }}>
          {REPOSITORY_ROLES.map(item => {
            const locked = !supported ? item.key !== DEFAULT_ROLE : isElevated(item.key) && !isAdmin;
            return <option key={item.key} value={item.key} disabled={locked}>{item.name}: {item.summary}{item.key === linkDefault ? " (repository default)" : ""}{isElevated(item.key) && !isAdmin && supported ? " (admins only)" : ""}</option>;
          })}
        </select>
      </label>}
      {repository && !supported && <p className={styles.note}><Lock size={12} aria-hidden="true" /> This repository belongs to a personal GitHub account, so GitHub gives Write access only.</p>}
      {repository && isElevated(role) && <p className={styles.warning}><ShieldAlert size={13} aria-hidden="true" /> {roleOf(role).name} can {role === "admin" ? "manage collaborators and security, and delete or transfer the repository" : "change the repository’s settings"}. Consider an end date once they have access.</p>}
      <p className={styles.note}>{repository ? "Everyone already on this repository keeps their own access. " : ""}Each intern’s access can be changed or removed on its own later.</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div className={styles.actions}>
        <button type="button" className={styles.ghost} disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" ref={!many && !repository ? first : undefined} className={styles.primary} disabled={busy || !chosen.length}>{busy ? "Saving…" : chosen.length > 1 ? `Give ${chosen.length} interns access` : "Give access"}</button>
      </div>
    </div>
  </form>;
}

/** "1 intern", "3 interns", "everyone on the team" or "staff only", for a link's audience. */
export function audienceLabel(size) {
  if (size === "everyone") return "everyone on the team";
  if (!size) return "staff only";
  return `${size} ${size === 1 ? "intern" : "interns"}`;
}
