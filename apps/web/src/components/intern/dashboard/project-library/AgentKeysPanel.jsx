"use client";

import { useState } from "react";
import { Copy, KeyRound, Plus } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, ConfirmDialog, EmptyState, Pill, Widget } from "../kit";
import { ageLabel } from "@/lib/intern/project-library-model.mjs";
import base from "../workspace-page.module.css";
import styles from "./project-library.module.css";

/**
 * Admin-only: the keys AI agents use to reach the portal, one per internship program and tool.
 * A key is shown once, when it is made; paste it into the AI tool's MCP connection straight away.
 */
export default function AgentKeysPanel() {
  const { commands, notify, data: snapshot } = useDashboard();
  const keys = useInternQuery("agentKey.list", {});
  // Paperclip programs (Categories tab): a key linked to one receives that program's project requests.
  const setup = useInternQuery("requestSetup.get", {});
  const programsList = setup.data?.connections || [];
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ label: "", programIds: [], scope: "test", connectionId: "" });
  const [secret, setSecret] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revoking, setRevoking] = useState(null);
  const roles = (snapshot?.programs || []).filter((program) => program.status !== "archived");

  async function create(event) {
    event.preventDefault();
    setBusy(true); setError("");
    const result = await commands.programCommand("agentKey.create", { label: form.label.trim(), programIds: form.programIds, scope: form.scope, ...(form.connectionId ? { connectionId: form.connectionId } : {}) });
    setBusy(false);
    if (!result.ok) { setError(result.error || "The key couldn't be made."); return; }
    setSecret(result.data.secret ? { value: result.data.secret, label: result.data.key.label } : null);
    if (!result.data.secret) setError("This key was already made, so it can't be shown again. Revoke it and make a new one if you didn't save it.");
    setCreating(false); setForm({ label: "", programIds: [], scope: "test", connectionId: "" });
    await keys.refresh();
  }
  async function link(key, connectionId) {
    const result = await commands.programCommand("agentKey.setConnection", { id: key.id, connectionId: connectionId || null });
    if (!result.ok) { notify(result.error || "The key couldn't be linked."); return; }
    notify(connectionId ? `"${key.label}" now receives that program's project requests.` : `"${key.label}" no longer receives project requests.`);
    await Promise.all([keys.refresh(), setup.refresh()]);
  }
  async function revoke(key) {
    const result = await commands.programCommand("agentKey.revoke", { id: key.id });
    if (!result.ok) { notify(result.error || "The key couldn't be revoked."); return; }
    notify(`Revoked "${key.label}". Agents using it stop working at once.`);
    await keys.refresh();
  }
  async function copy() {
    try { await navigator.clipboard.writeText(secret.value); notify("Key copied."); } catch { notify("Select the key and copy it."); }
  }

  const items = keys.data?.items || [];
  return (
    <div className={base.page} style={{ gap: "var(--ws-space-4)" }}>
      {secret && (
        <div className={styles.secret} role="status">
          <p><strong>Key for "{secret.label}".</strong> Copy it now and paste it into the AI tool's MCP connection (header <code>Authorization: Bearer …</code>). It won't be shown again.</p>
          <code>{secret.value}</code>
          <div className={styles.footer}><Button icon={Copy} onClick={copy}>Copy key</Button><Button variant="ghost" onClick={() => setSecret(null)}>I've saved it</Button></div>
        </div>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <Widget id="agent-keys" title="Agent keys" icon={KeyRound}
        info="Each key lets an AI agent read who can take work in its roles and propose projects. It can't create projects, assign tasks or email anyone: staff approve every proposal."
        actions={!creating && <Button icon={Plus} onClick={() => { setCreating(true); setSecret(null); setError(""); }}>New key</Button>}
        status={keys.error && !keys.data ? "error" : !keys.data ? "loading" : items.length || creating ? "ready" : "empty"} error={keys.error} onRetry={keys.refresh}
        empty={<EmptyState icon={KeyRound} title="No agent keys yet">Make one per program and AI tool, for example "Software Engineer program · Paperclip". Start with a test key.</EmptyState>}>
        {creating && (
          <form className={styles.keyForm} onSubmit={create}>
            <label className={styles.field}>Name
              <input value={form.label} maxLength={80} required placeholder="Software Engineer program · Paperclip" onChange={(event) => setForm({ ...form, label: event.target.value })} />
            </label>
            <fieldset className={styles.roles}>
              <legend>Internship roles it can propose for</legend>
              {roles.map((role) => (
                <label key={role.id}><input type="checkbox" className={styles.check} checked={form.programIds.includes(role.id)}
                  onChange={(event) => setForm({ ...form, programIds: event.target.checked ? [...form.programIds, role.id] : form.programIds.filter((id) => id !== role.id) })} />{role.name}{role.status === "draft" ? " (draft)" : ""}</label>
              ))}
            </fieldset>
            <fieldset className={styles.roles}>
              <legend>Who it works with</legend>
              <label><input type="radio" name="scope" className={styles.check} checked={form.scope === "test"} onChange={() => setForm({ ...form, scope: "test" })} />Test accounts only (try it out first)</label>
              <label><input type="radio" name="scope" className={styles.check} checked={form.scope === "real"} onChange={() => setForm({ ...form, scope: "real" })} />Real interns</label>
            </fieldset>
            <label className={styles.field}>Paperclip program (for project requests)
              <select className={styles.select} value={form.connectionId} onChange={(event) => setForm({ ...form, connectionId: event.target.value })}>
                <option value="">None</option>
                {programsList.map((program) => <option key={program.id} value={program.id}>{program.label}</option>)}
              </select>
            </label>
            <div className={styles.footer} style={{ justifyContent: "flex-start" }}>
              <Button variant="primary" type="submit" disabled={busy || form.label.trim().length < 3 || !form.programIds.length}>Make key</Button>
              <Button variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
            </div>
          </form>
        )}
        {items.length > 0 && (
          <ul className={styles.keyList}>
            {items.map((key) => (
              <li key={key.id} data-revoked={key.status === "active" ? undefined : ""}>
                <div className={styles.keyMain}>
                  <strong>{key.label}</strong>
                  <span className={base.secondary}>{key.programs.map((program) => program.name).join(", ")} · …{key.tokenHint} · made {ageLabel(key.createdAt)}{key.createdByName ? ` by ${key.createdByName}` : ""} · last used {key.lastUsedAt ? ageLabel(key.lastUsedAt) : "never"}</span>
                </div>
                <div className={styles.keyMeta}>
                  {key.scope === "test" ? <Pill tone="warning">Test accounts</Pill> : <Pill tone="blue">Real interns</Pill>}
                  <Pill tone={key.status === "active" ? "green" : "neutral"}>{key.status === "active" ? "Active" : "Revoked"}</Pill>
                  {key.status === "active" && programsList.length > 0 && (
                    <select className={styles.select} aria-label={`Paperclip program for ${key.label}`} value={key.connectionId || ""} onChange={(event) => void link(key, event.target.value)}>
                      <option value="">No project requests</option>
                      {programsList.map((program) => <option key={program.id} value={program.id}>Requests: {program.label}</option>)}
                    </select>
                  )}
                  {key.status === "active" && <Button variant="ghost" onClick={() => setRevoking(key)} aria-label={`Revoke ${key.label}`}>Revoke</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Widget>
      <ConfirmDialog open={Boolean(revoking)} onOpenChange={(open) => { if (!open) setRevoking(null); }} title={`Revoke "${revoking?.label}"?`} confirmLabel="Revoke" danger
        onConfirm={() => { const key = revoking; setRevoking(null); void revoke(key); }}>
        Agents using this key stop working straight away. Proposals they already sent stay in the queue.
      </ConfirmDialog>
    </div>
  );
}
