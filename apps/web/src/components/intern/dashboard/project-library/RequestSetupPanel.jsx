"use client";

import { useState } from "react";
import { Bot, Plus, Shapes, Timer } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, EmptyState, Pill, Widget } from "../kit";
import { Modal } from "../DashboardUI";
import { ageLabel } from "@/lib/intern/project-library-model.mjs";
import base from "../workspace-page.module.css";
import styles from "./project-library.module.css";

/**
 * Admin-only set-up for on-demand project requests: each Paperclip program (one company of agents),
 * the webhook trigger the portal fires to wake it, the research categories (one per lead agent) staff
 * choose from for each role, and automatic requests for interns left without work (off by default).
 */
export default function RequestSetupPanel() {
  const { commands, notify } = useDashboard();
  const setup = useInternQuery("requestSetup.get", {});
  const [editingConnection, setEditingConnection] = useState(null);
  const [editingCategory, setEditingCategory] = useState(null);
  const data = setup.data;

  async function save(method, params, done) {
    const result = await commands.programCommand(method, params);
    if (!result.ok) return result.error || "That didn't save. Try again.";
    notify(done);
    await setup.refresh();
    return null;
  }

  return (
    <div className={base.page} style={{ gap: "var(--ws-space-4)" }}>
      {data && !data.secretsAvailable && <p className={styles.warnings}>Project requests are off on this server: set PROJECT_REQUEST_SECRET_KEY (32 bytes, base64 or hex) in the realtime service's environment, then restart it. Nothing else changes until then.</p>}
      <Widget id="request-programs" title="Paperclip programs and categories" icon={Shapes}
        info="When staff request a project for an intern, they pick one of these categories for the intern's role. The portal wakes that program's Program Director through its trigger; the category's lead researches and the Planner writes the project."
        actions={<Button icon={Plus} onClick={() => setEditingConnection({})}>Add program</Button>}
        status={setup.error && !data ? "error" : !data ? "loading" : data.connections.length ? "ready" : "empty"} error={setup.error} onRetry={setup.refresh}
        empty={<EmptyState icon={Shapes} title="No Paperclip programs yet">Add one per Paperclip company that writes intern projects.</EmptyState>}>
        <div className={styles.setupGrid}>
          {data?.connections.map((connection) => (
            <section key={connection.id} className={styles.section}>
              <div className={styles.requestHead}>
                <strong>{connection.label}</strong>
                <span className={styles.keyMeta}>
                  <Pill tone={connection.ready.real ? "neutral" : "green"} title={connection.ready.real || "Ready for real interns"}>{connection.ready.real ? "Real: not ready" : "Real: ready"}</Pill>
                  <Pill tone={connection.ready.test ? "neutral" : "warning"} title={connection.ready.test || "Ready for test accounts"}>{connection.ready.test ? "Test: not ready" : "Test: ready"}</Pill>
                  <Button variant="ghost" onClick={() => setEditingConnection(connection)}>Edit</Button>
                </span>
              </div>
              <span className={styles.host}>
                Roles: {connection.programIds.map((programId) => data.roles.find((role) => role.id === programId)?.name || programId).join(", ") || "none"} ·
                {" "}{connection.directorName} → lead → {connection.plannerName} ·
                {" "}trigger {connection.trigger ? `${connection.trigger.hint} saved ${ageLabel(connection.trigger.setAt)}` : "not saved"} ·
                {" "}keys {connection.keys.length ? connection.keys.map((key) => `${key.label} (${key.scope})`).join(", ") : "none linked"}
                {connection.lastRequestAt ? ` · last request ${ageLabel(connection.lastRequestAt)}` : ""}
              </span>
              {(connection.ready.real && connection.ready.test) && <span className={styles.host}>Not ready: {connection.ready.test}</span>}
              <ul className={styles.categoryList}>
                {connection.categories.map((category) => (
                  <li key={category.id} data-off={category.enabled ? undefined : ""}>
                    <span><strong>{category.label}</strong> <span className={styles.host}>· {category.leadName}{category.enabled ? "" : " · off"}</span><br /><span className={styles.host}>{category.description}</span></span>
                    <Button variant="ghost" onClick={() => setEditingCategory({ ...category, connectionId: connection.id })}>Edit</Button>
                  </li>
                ))}
              </ul>
              <div><Button icon={Plus} variant="ghost" onClick={() => setEditingCategory({ connectionId: connection.id, enabled: true })}>Add category</Button></div>
            </section>
          ))}
        </div>
      </Widget>
      {data && <AutomaticRequests data={data} save={save} />}
      {editingConnection && data && <ConnectionEditor connection={editingConnection} roles={data.roles} onClose={() => setEditingConnection(null)}
        onSave={(connection) => save("requestSetup.saveConnection", { connection }, "Program saved.")} />}
      {editingCategory && <CategoryEditor category={editingCategory} onClose={() => setEditingCategory(null)}
        onSave={(category) => save("requestSetup.saveCategory", { category }, "Category saved.")} />}
    </div>
  );
}

function ConnectionEditor({ connection, roles, onClose, onSave }) {
  const [form, setForm] = useState({
    id: connection.id || "", label: connection.label || "", programIds: connection.programIds || [], directorName: connection.directorName || "Program Director",
    plannerName: connection.plannerName || "Project Planner", enabled: connection.enabled !== false, url: "", secret: "", removeTrigger: false,
  });
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError("");
    const trigger = form.removeTrigger ? null : form.url.trim() || form.secret.trim() ? { url: form.url.trim(), secret: form.secret } : undefined;
    const problem = await onSave({ ...(form.id ? { id: form.id } : {}), label: form.label, programIds: form.programIds, directorName: form.directorName, plannerName: form.plannerName, enabled: form.enabled, ...(trigger !== undefined ? { trigger } : {}) });
    setBusy(false);
    if (problem) setError(problem); else onClose();
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={form.id ? `Edit ${connection.label}` : "Add a Paperclip program"}
      description="One Paperclip company of agents. Its routine “On-demand project for an intern” needs a webhook trigger with signing mode HMAC SHA-256.">
      <form className={styles.keyForm} onSubmit={submit}>
        <label className={styles.field}>Name<input required maxLength={80} value={form.label} onChange={(event) => set({ label: event.target.value })} placeholder="Software Engineer Interns" /></label>
        <fieldset className={styles.roles}>
          <legend>Internship roles it writes projects for</legend>
          {roles.filter((role) => role.status !== "archived").map((role) => (
            <label key={role.id}><input type="checkbox" className={styles.check} checked={form.programIds.includes(role.id)}
              onChange={(event) => set({ programIds: event.target.checked ? [...form.programIds, role.id] : form.programIds.filter((id) => id !== role.id) })} />{role.name}</label>
          ))}
        </fieldset>
        <div className={styles.editorRow}>
          <label className={styles.field}>Director agent<input maxLength={80} value={form.directorName} onChange={(event) => set({ directorName: event.target.value })} /></label>
          <label className={styles.field}>Planner agent<input maxLength={80} value={form.plannerName} onChange={(event) => set({ plannerName: event.target.value })} /></label>
        </div>
        <label className={styles.roles}><input type="checkbox" className={styles.check} checked={form.enabled} onChange={(event) => set({ enabled: event.target.checked })} />Takes requests</label>
        <fieldset className={styles.roles} style={{ display: "grid" }}>
          <legend>Webhook trigger {connection.trigger ? `(saved: ${connection.trigger.hint})` : "(not saved)"}</legend>
          <label className={styles.field}>Webhook URL from Paperclip<input value={form.url} onChange={(event) => set({ url: event.target.value })} placeholder="…/api/routine-triggers/public/…/fire" autoComplete="off" /></label>
          <label className={styles.field}>Signing secret from Paperclip<input type="password" value={form.secret} onChange={(event) => set({ secret: event.target.value })} autoComplete="off" placeholder={connection.trigger ? "Leave empty to keep the saved secret" : ""} /></label>
          {connection.trigger && <label><input type="checkbox" className={styles.check} checked={form.removeTrigger} onChange={(event) => set({ removeTrigger: event.target.checked })} />Remove the saved trigger</label>}
          <span className={styles.host}>The secret is stored encrypted and never shown again. The portal calls Paperclip on this server's local address.</span>
        </fieldset>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.footer}><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={busy || form.label.trim().length < 3 || !form.programIds.length || (Boolean(form.url.trim()) !== Boolean(form.secret.trim()) && !form.removeTrigger)}>Save</Button></div>
      </form>
    </Modal>
  );
}

function CategoryEditor({ category, onClose, onSave }) {
  const [form, setForm] = useState({ label: category.label || "", leadName: category.leadName || "", description: category.description || "", enabled: category.enabled !== false, order: category.order ?? 50 });
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError("");
    const problem = await onSave({ ...(category.id ? { id: category.id } : { connectionId: category.connectionId }), ...form, order: Number(form.order) });
    setBusy(false);
    if (problem) setError(problem); else onClose();
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={category.id ? `Edit ${category.label}` : "Add a category"} description="One research category, handled by one lead agent in Paperclip.">
      <form className={styles.keyForm} onSubmit={submit}>
        <label className={styles.field}>Category<input required maxLength={60} value={form.label} onChange={(event) => set({ label: event.target.value })} placeholder="AI Updates Lab" /></label>
        <label className={styles.field}>Lead agent (exact name in Paperclip)<input required maxLength={80} value={form.leadName} onChange={(event) => set({ leadName: event.target.value })} placeholder="AI Updates Lab Lead" /></label>
        <label className={styles.field}>What it researches<textarea rows={2} maxLength={300} value={form.description} onChange={(event) => set({ description: event.target.value })} /></label>
        <div className={styles.editorRow}>
          <label className={styles.field}>Order in the list<input type="number" min={0} max={100} value={form.order} onChange={(event) => set({ order: event.target.value })} /></label>
          <label className={styles.roles}><input type="checkbox" className={styles.check} checked={form.enabled} onChange={(event) => set({ enabled: event.target.checked })} />Staff can choose it</label>
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.footer}><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

/** Per role: request projects automatically for real interns left without work (off by default). */
function AutomaticRequests({ data, save }) {
  const [draft, setDraft] = useState(null);
  const current = draft ?? { manualDailyCap: data.settings.manualDailyCap, roles: data.settings.roles, internRequests: data.settings.internRequests ?? { enabled: false, dailyCap: 5 } };
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const roleSetting = (programId) => current.roles[programId] ?? { mode: "off", categoryId: null, lengthDays: 14, dailyCap: 3 };
  const setRole = (programId, patch) => setDraft({ ...current, roles: { ...current.roles, [programId]: { ...roleSetting(programId), ...patch } } });
  const categoriesFor = (programId) => data.connections.filter((connection) => connection.programIds.includes(programId))
    .flatMap((connection) => [{ id: `director:${connection.id}`, label: `${connection.label}: Director chooses` }, ...connection.categories.filter((category) => category.enabled).map((category) => ({ id: category.id, label: `${connection.label}: ${category.label}` }))]);
  const roles = data.roles.filter((role) => role.status !== "archived" && categoriesFor(role.id).length);
  async function submit() {
    setBusy(true); setError("");
    const problem = await save("requestSetup.saveSettings", { settings: { manualDailyCap: Number(current.manualDailyCap), internRequests: { enabled: Boolean(current.internRequests.enabled), dailyCap: Number(current.internRequests.dailyCap) }, roles: Object.fromEntries(Object.entries(current.roles).map(([programId, value]) => [programId, { ...value, lengthDays: Number(value.lengthDays), dailyCap: Number(value.dailyCap) }])) } }, "Request settings saved.");
    setBusy(false);
    if (problem) setError(problem); else setDraft(null);
  }
  return (
    <Widget id="request-automatic" title="Automatic requests" icon={Timer}
      info="Off by default. When a role is on, the portal requests a project for a real intern who has no project, no approved library match at the automation threshold, and no work for the Warnings “days without work” setting. Staff still review every project."
      status="ready">
      <div className={styles.keyForm} style={{ maxWidth: "none" }}>
        <label className={styles.field} style={{ maxWidth: 260 }}>Staff requests per role per day<input type="number" min={1} max={200} value={current.manualDailyCap} onChange={(event) => setDraft({ ...current, manualDailyCap: event.target.value })} /></label>
        {/* Interns asking for a project themselves, through the portal assistant (docs/portal-assistant.md). */}
        <label className={styles.field} style={{ maxWidth: 520 }}>
          <span><input type="checkbox" checked={Boolean(current.internRequests.enabled)} onChange={(event) => setDraft({ ...current, internRequests: { ...current.internRequests, enabled: event.target.checked } })} /> Interns with no project can ask the portal assistant for one</span>
          <small>Same anonymised brief and review as a staff request; the intern gets updates in the portal. Off by default.</small>
        </label>
        <label className={styles.field} style={{ maxWidth: 260 }}>Intern requests per role per day<input type="number" min={1} max={50} value={current.internRequests.dailyCap} disabled={!current.internRequests.enabled} onChange={(event) => setDraft({ ...current, internRequests: { ...current.internRequests, dailyCap: event.target.value } })} /></label>
        {roles.length ? (
          <ul className={styles.categoryList}>
            {roles.map((role) => {
              const value = roleSetting(role.id);
              return (
                <li key={role.id}>
                  <strong><Bot size={14} aria-hidden="true" /> {role.name}</strong>
                  <span className={styles.keyMeta}>
                    <select className={styles.select} aria-label={`Automatic requests for ${role.name}`} value={value.mode} onChange={(event) => setRole(role.id, { mode: event.target.value })}>
                      <option value="off">Off</option><option value="auto">Request automatically</option>
                    </select>
                    <select className={styles.select} aria-label={`Category for ${role.name}`} value={value.categoryId || ""} onChange={(event) => setRole(role.id, { categoryId: event.target.value || null })}>
                      <option value="">Director chooses</option>
                      {categoriesFor(role.id).map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
                    </select>
                    <label className={styles.host}>Days <input className={styles.select} style={{ width: 70 }} type="number" min={7} max={120} value={value.lengthDays} onChange={(event) => setRole(role.id, { lengthDays: event.target.value })} /></label>
                    <label className={styles.host}>Per day <input className={styles.select} style={{ width: 64 }} type="number" min={1} max={50} value={value.dailyCap} onChange={(event) => setRole(role.id, { dailyCap: event.target.value })} /></label>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : <p className={styles.noMatch}>No role has a Paperclip program yet.</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.footer} style={{ justifyContent: "flex-start" }}>
          <Button variant="primary" onClick={submit} disabled={busy || !draft}>Save</Button>
          {draft && <Button variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button>}
        </div>
      </div>
    </Widget>
  );
}
