"use client";

import { useState } from "react";
import { Plus, Tags } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, Pill, SearchField, Widget } from "../kit";
import { Modal } from "../DashboardUI";
import base from "../workspace-page.module.css";
import styles from "./project-library.module.css";

/** Admin-only: the standard skill list that projects and interns are matched on. */
export default function SkillsPanel() {
  const { commands, notify, data: snapshot } = useDashboard();
  const query = useInternQuery("skill.list", {});
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState("");
  const roles = (snapshot?.programs || []).filter((program) => program.status !== "archived");
  const roleName = (programId) => roles.find((role) => role.id === programId)?.name || programId;
  const term = search.trim().toLowerCase();
  const items = (query.data?.items || []).filter((skill) => !term || skill.name.toLowerCase().includes(term) || skill.aliases.some((alias) => alias.toLowerCase().includes(term)));

  async function save(event) {
    event.preventDefault();
    setError("");
    const result = await commands.programCommand("skill.save", { slug: editing.slug || undefined, name: editing.name, aliases: editing.aliases.split(",").map((alias) => alias.trim()).filter(Boolean), programIds: editing.programIds, active: editing.active !== false });
    if (!result.ok) { setError(result.error || "The skill couldn't be saved."); return; }
    notify("Skill saved.");
    setEditing(null);
    await query.refresh();
  }
  async function toggle(skill) {
    const result = await commands.programCommand("skill.archive", { slug: skill.slug, active: !skill.active });
    notify(result.ok ? (skill.active ? `Retired ${skill.name}.` : `Restored ${skill.name}.`) : result.error || "That didn't work.");
    await query.refresh();
  }

  return (
    <div className={base.page} style={{ gap: "var(--ws-space-4)" }}>
      <div className={base.toolbar}>
        <SearchField className={base.search} value={search} onChange={setSearch} placeholder="Find a skill…" label="Find a skill" />
        <div className={base.toolbarRight}><Button icon={Plus} onClick={() => setEditing({ slug: "", name: "", aliases: "", programIds: [], active: true })}>Add skill</Button></div>
      </div>
      <Widget id="library-skills" title={`Skill list (${(query.data?.items || []).filter((skill) => skill.active).length} active)`} icon={Tags}
        info="Projects name the skills they need from this list. Interns' own wording (and their resume) is matched onto it through each skill's other names."
        status={query.error && !query.data ? "error" : !query.data ? "loading" : "ready"} error={query.error} onRetry={query.refresh}>
        <ul className={styles.keyList}>
          {items.map((skill) => (
            <li key={skill.slug} data-revoked={skill.active ? undefined : ""}>
              <div className={styles.keyMain}>
                <strong>{skill.name}</strong>
                <span className={base.secondary}>{skill.programIds.length ? skill.programIds.map(roleName).join(", ") : "Every role"}{skill.aliases.length ? ` · also: ${skill.aliases.join(", ")}` : ""}</span>
              </div>
              <div className={styles.keyMeta}>
                {!skill.active && <Pill tone="neutral">Retired</Pill>}
                <Button variant="ghost" onClick={() => setEditing({ ...skill, aliases: skill.aliases.join(", ") })}>Edit</Button>
                <Button variant="ghost" onClick={() => toggle(skill)}>{skill.active ? "Retire" : "Restore"}</Button>
              </div>
            </li>
          ))}
        </ul>
      </Widget>
      {editing && (
        <Modal open onOpenChange={(open) => { if (!open) setEditing(null); }} title={editing.slug ? `Edit ${editing.name}` : "Add a skill"} description="Other names catch how interns write it, for example ReactJS for React.">
          <form className={styles.editor} onSubmit={save}>
            <label className={styles.field}>Name<input value={editing.name} maxLength={40} onChange={(event) => setEditing({ ...editing, name: event.target.value })} /></label>
            <label className={styles.field}>Other names (comma-separated)<input value={editing.aliases} onChange={(event) => setEditing({ ...editing, aliases: event.target.value })} /></label>
            <div className={`${styles.field} ${styles.checks}`} role="group" aria-label="Roles">
              <span style={{ width: "100%" }}>Roles (none = every role)</span>
              {roles.map((role) => <label key={role.id}><input type="checkbox" className={styles.check} checked={editing.programIds.includes(role.id)} onChange={(event) => setEditing({ ...editing, programIds: event.target.checked ? [...editing.programIds, role.id] : editing.programIds.filter((id) => id !== role.id) })} />{role.name}</label>)}
            </div>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <div className={styles.footer}><Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" type="submit" disabled={!editing.name.trim()}>Save</Button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}
