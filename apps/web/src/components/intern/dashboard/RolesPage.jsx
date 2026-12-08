"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { ArrowDown, ArrowUp, Layers, Plus } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Modal, PageHeader, Panel, Tabs } from "./DashboardUI";
import MediaLibrary from "./MediaLibrary";
import { hasStaffPermission } from "./staffAccess";
import { useUrlParam } from "./kit";
import ReferenceArt from "../ReferenceArt";
import { DEFAULT_ACCENT, roleSlugProblem, slugifyRole } from "@/lib/intern/roles.mjs";
import { roleWindow } from "@/lib/intern/role-window.mjs";
import common from "./pages.module.css";
import styles from "./roles.module.css";

// Loaded when its tab opens (it also reuses the role editor's fields).
const CareersPageEditor = dynamic(() => import("./CareersPageEditor"), { ssr: false });

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const money = (amount) => `₹${Number(amount).toLocaleString("en-IN")}`;
const plural = (count, one, many = `${one}s`) => `${count.toLocaleString("en-IN")} ${count === 1 ? one : many}`;

/** Why a switched-on role still isn't taking applications: the program is off, it hasn't opened yet, or its deadline passed. */
function windowClosedReason(role, settings) {
  if (!settings) return null;
  if (!settings.programEnabled) return { label: "Switched on · program off", title: "This role is switched on, but the internship program is switched off in Settings, so the careers page shows it as closed." };
  // Lists carry the resolved window; a single role's detail carries what is saved.
  const saved = role.window || (role.windowConfig?.mode === "custom" ? role.windowConfig : undefined);
  const window = roleWindow({ status: "published", ...role, window: saved }, settings);
  if (window.phase === "upcoming") return { label: `Opens ${when(window.opensAt)}`, title: "This role is scheduled to open. Change it in Settings → Application windows." };
  if (window.phase === "closed") return { label: "Switched on · deadline passed", title: "This role's application deadline has passed, so the careers page shows it as closed. Extend or reopen it in Settings → Application windows." };
  return null;
}

export function RoleStatusChips({ role }) {
  const { data } = useDashboard();
  const closed = role.enabled ? windowClosedReason(role, data?.settings) : null;
  return (
    <span className={styles.chips}>
      {role.status === "draft" && <span className={styles.chip}>Draft</span>}
      {role.status === "published" && <span className={styles.chip} data-tone="blue">Published{role.publishedRevision ? ` · revision ${role.publishedRevision}` : ""}</span>}
      {role.status === "archived" && <span className={styles.chip}>Archived</span>}
      {role.hasUnpublishedChanges && role.status === "published" && <span className={styles.chip} data-tone="warning">Unpublished changes</span>}
      {role.status !== "archived" && (!role.enabled ? <span className={styles.chip}>Not accepting applications</span>
        : closed ? <span className={styles.chip} data-tone="warning" title={closed.title}>{closed.label}</span>
        : <span className={styles.chip} data-tone="success">Accepting applications</span>)}
    </span>
  );
}

/** Every internship role: its card art, status, terms and numbers, in careers-page order. */
export default function RolesPage() {
  const { account, commands, notify } = useDashboard();
  const can = (permission) => hasStaffPermission(account, permission);
  const list = useInternQuery("program.list");
  const [creating, setCreating] = useState(false);
  const [moving, setMoving] = useState(false);
  const VIEWS = ["roles", "careers", "media"];
  const [viewParam, setView] = useUrlParam("tab", "roles");
  const view = VIEWS.includes(viewParam) ? viewParam : "roles";
  const items = useMemo(() => list.data?.items || [], [list.data]);
  const active = items.filter((role) => role.status !== "archived");
  const archived = items.filter((role) => role.status === "archived");
  const full = list.data && items.length >= (list.data.max || 50);

  async function move(index, delta) {
    const next = [...active];
    const [role] = next.splice(index, 1);
    next.splice(index + delta, 0, role);
    setMoving(true);
    try {
      const result = await commands.programCommand("program.reorder", { ids: [...next, ...archived].map((item) => item.id) });
      if (!result.ok) notify(result.error || "Couldn’t change the order.");
      await list.refresh();
    } finally { setMoving(false); }
  }

  return (
    <div className={common.page}>
      <PageHeader title="Internship roles" description="Every role on the careers page, the page’s own text and its images. Edit a draft, preview it, then publish when it’s ready.">
        {can("programs.edit") && view === "roles" && (
          <Button onClick={() => setCreating(true)} disabled={!list.data || full} title={full ? "You’ve reached the limit of roles. Archive or delete one first." : undefined}>
            <Plus size={16} /> New role
          </Button>
        )}
      </PageHeader>
      <Tabs items={[{ id: "roles", label: "Roles", count: list.data ? items.length : undefined }, { id: "careers", label: "Careers page" }, { id: "media", label: "Media library" }]} value={view} onChange={setView} label="Internship roles sections" />
      {view === "media" ? <MediaLibrary /> : view === "careers" ? <CareersPageEditor /> : <>
      <QueryStatus query={list} label="internship roles" compact />
      {list.data && !items.length && (
        <Panel className={styles.empty}>
          <Layers size={34} />
          <h2>No internship roles yet</h2>
          <p>Create a role, such as Business Development Executive or Sales Executive. Write its card, choose an illustration, preview it and publish it when it’s ready.</p>
          {can("programs.edit") && <Button onClick={() => setCreating(true)}><Plus size={16} /> Create a role</Button>}
        </Panel>
      )}
      {active.length > 0 && (
        <div className={styles.grid}>
          {active.map((role, index) => (
            <RoleTile key={role.id} role={role} canMove={can("programs.edit") && active.length > 1} moving={moving}
              onUp={index > 0 ? () => void move(index, -1) : null} onDown={index < active.length - 1 ? () => void move(index, 1) : null} />
          ))}
        </div>
      )}
      {archived.length > 0 && (
        <>
          <h2 className={styles.sectionTitle}>Archived ({archived.length})</h2>
          <div className={styles.grid}>{archived.map((role) => <RoleTile key={role.id} role={role} />)}</div>
        </>
      )}
      </>}
      {creating && <NewRoleDialog roles={items} onClose={() => setCreating(false)} onCreated={() => void list.refresh()} />}
    </div>
  );
}

function RoleTile({ role, canMove = false, moving = false, onUp, onDown }) {
  const terms = [
    role.payType === "commission" ? "Commission-based" : role.stipend == null ? "Stipend not set" : role.stipend === 0 ? "Unpaid" : `${money(role.stipend)}/month`,
    role.fee == null ? "Fee not set" : role.fee === 0 ? "No fee" : `Fee ${money(role.fee)}`,
  ];
  return (
    <article className={styles.tile} data-status={role.status} style={{ "--role-accent": role.accent || DEFAULT_ACCENT }}>
      <div className={styles.tileHead}>
        {role.art ? <ReferenceArt name={role.art} className={styles.tileArt} /> : <span className={styles.tileArtEmpty}><Layers size={26} /></span>}
        <div className={styles.tileTitle}>
          <Link href={`/intern/dashboard/roles/${encodeURIComponent(role.id)}`}>{role.draftName || role.name}</Link>
          <small>/careers/intern/{role.id}</small>
        </div>
        {canMove && (
          <span className={styles.order}>
            <button type="button" onClick={onUp || undefined} disabled={!onUp || moving} aria-label={`Move ${role.name} earlier`}><ArrowUp size={14} /></button>
            <button type="button" onClick={onDown || undefined} disabled={!onDown || moving} aria-label={`Move ${role.name} later`}><ArrowDown size={14} /></button>
          </span>
        )}
      </div>
      <div className={styles.tileBody}>
        <RoleStatusChips role={role} />
        {role.summary && <p className={styles.tileSummary}>{role.summary}</p>}
        <p className={styles.stats}>
          <span>{terms.join(" · ")}</span>
          <span><strong>{plural(role.applications, "application")}</strong></span>
          <span><strong>{plural(role.interns, "active intern")}</strong></span>
        </p>
        {role.updatedAt && <span className={styles.muted}>Updated {when(role.updatedAt)}{role.updatedBy ? ` by ${role.updatedBy}` : ""}</span>}
      </div>
    </article>
  );
}

function NewRoleDialog({ roles, onClose, onCreated }) {
  const { commands, notify } = useDashboard();
  const router = useRouter();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [editingSlug, setEditingSlug] = useState(false);
  const [copyFrom, setCopyFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const address = editingSlug ? slug : slugifyRole(name);
  const taken = roles.some((role) => role.id === address);
  const problem = !name.trim() ? "" : taken ? "Another role already uses this web address." : roleSlugProblem(address);

  async function create(event) {
    event.preventDefault();
    if (!name.trim() || problem) { setError(problem || "Enter the role’s name."); return; }
    setBusy(true); setError("");
    try {
      const result = await commands.programCommand("program.create", { name: name.trim(), slug: address, ...(copyFrom ? { copyFrom } : {}) });
      if (!result.ok) { setError(result.error || "Couldn’t create the role."); return; }
      notify(`${result.data.draftName} created as a draft. Nobody can see it until you publish it.`);
      onCreated();
      router.push(`/intern/dashboard/roles/${encodeURIComponent(result.data.id)}`);
    } finally { setBusy(false); }
  }

  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title="New internship role" description="The role starts as a draft. Nobody outside the team can see it until you publish it.">
      <form className={styles.form} onSubmit={(event) => void create(event)}>
        <label className={styles.field}>Role name
          <input value={name} maxLength={80} autoFocus placeholder="e.g. Business Development Executive Intern" onChange={(event) => { setName(event.target.value); setError(""); }} required />
        </label>
        <div className={styles.field}>
          <span className={styles.fieldTop}>Web address {!editingSlug && <button type="button" className={styles.linkButton} onClick={() => { setSlug(address); setEditingSlug(true); }}>Change</button>}</span>
          {editingSlug ? (
            <input value={slug} maxLength={60} onChange={(event) => { setSlug(event.target.value.toLowerCase()); setError(""); }} aria-describedby="role-slug-help" />
          ) : null}
          <span className={styles.slugPreview} id="role-slug-help">olentratechnologies.com/careers/intern/<code>{address || "role-name"}</code> · can’t be changed after the role is published.</span>
        </div>
        <label className={styles.field}>Start from
          <select value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)}>
            <option value="">A blank role</option>
            {roles.map((role) => <option key={role.id} value={role.id}>A copy of {role.draftName || role.name}</option>)}
          </select>
          <small>A copy takes the other role’s text and lists, so you only change what’s different. Fee, stipend and applications start empty.</small>
        </label>
        {(error || problem) && <p className={styles.error} role="alert">{error || problem}</p>}
        <div className={common.actions}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !name.trim() || Boolean(problem)}>{busy ? "Creating…" : "Create draft"}</Button>
        </div>
      </form>
    </Modal>
  );
}
