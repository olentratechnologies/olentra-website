"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, ArrowDown, ArrowLeft, ArrowUp, Eye, History, PenLine, Plus, RotateCcw, Save, Send, Trash2, Undo2, X } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Modal, PageHeader, Panel, Tabs } from "./DashboardUI";
import { hasStaffPermission } from "./staffAccess";
import { RoleStatusChips } from "./RolesPage";
import { MediaPicker } from "./MediaLibrary";
import AssignmentBriefEditor from "./AssignmentBriefEditor";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import RoleArt from "../RoleArt";
import RoleCard from "../RoleCard";
import RoleSummaryCard from "../RoleSummaryCard";
import { DEFAULT_ACCENT, DEFAULT_APPLICANT_COUNTRIES, PREREQUISITE_ICONS, ROLE_ART, roleAccentStyle, ROLE_FORM_FIELDS, ROLE_FORM_MODES, ROLE_LIMITS, RoleContentError, normalizeRoleContent, rolePublishProblem } from "@/lib/intern/roles.mjs";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import internStyles from "../intern.module.css";
import common from "./pages.module.css";
import styles from "./roles.module.css";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const ACCENTS = [
  { value: DEFAULT_ACCENT, label: "Olentra blue (standard)" },
  { value: "#7c3aed", label: "Violet" },
  { value: "#0f9d8a", label: "Teal" },
  { value: "#e0662f", label: "Orange" },
  { value: "#d6336c", label: "Rose" },
  { value: "#15803d", label: "Green" },
  { value: "#334155", label: "Slate" },
];
const ART_LABELS = { "laptop-3d": "Laptop (3D)", "handshake-3d": "Handshake (3D)", "megaphone-3d": "Megaphone (3D)", "search-3d": "Search (3D)", book: "Book", trophy: "Trophy", code: "Code", handshake: "Handshake", megaphone: "Megaphone", search: "Search", chart: "Chart", growth: "Growth", palette: "Palette", camera: "Camera", briefcase: "Briefcase", bulb: "Idea", rocket: "Rocket", star: "Star", chip: "Chip", plane: "Plane", diamond: "Diamond" };
const TABS = [
  { id: "card", label: "Card" },
  { id: "lists", label: "Benefits & skills" },
  { id: "page", label: "Role page" },
  { id: "form", label: "Application form" },
  { id: "search", label: "Search & sharing" },
  { id: "assignment", label: "Day-1 assignment", adminOnly: true },
  { id: "history", label: "History" },
];
/** Which tab holds the field a validation message is about. */
const tabFor = (field = "") => (/^(benefits|paidBenefits|workAreas|skills)/.test(field) ? "lists"
  : /^(description|prerequisites|faq|gallery|subtitle)/.test(field) ? "page"
    : /^(form|screening)/.test(field) ? "form" : /^seo/.test(field) ? "search" : "card");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** One role: edit the draft, preview it as visitors see it, publish, and manage its live settings. */
export default function RoleEditor({ roleId }) {
  const query = useInternQuery("program.get", { id: roleId });
  const role = query.data;
  return (
    <div className={common.page}>
      <Link href="/intern/dashboard/roles" className={styles.back}><ArrowLeft size={15} /> All internship roles</Link>
      {!role && <QueryStatus query={query} label="role" />}
      {role && <RoleWorkspace key={role.id} role={role} refresh={query.refresh} />}
    </div>
  );
}

function RoleWorkspace({ role, refresh }) {
  const { account, commands, notify, data } = useDashboard();
  const router = useRouter();
  const can = (permission) => hasStaffPermission(account, permission);
  const archived = role.status === "archived";
  const canEdit = can("programs.edit") && !archived;
  const canPublish = can("programs.publish");
  const isAdmin = account?.staffRole === "admin";

  // `base` is the draft as last saved by anyone; `form` is this person's edits on top of it.
  const [base, setBase] = useState({ version: role.version, draft: role.draft });
  const [form, setForm] = useState(role.draft);
  const [tab, setTab] = useState("card");
  const [mode, setMode] = useState("edit");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [publishing, setPublishing] = useState(false);
  // Image details (with preview links) for the images this draft uses, including ones just picked.
  const [mediaMap, setMediaMap] = useState(() => role.media || {});
  const addMedia = (items) => setMediaMap((current) => ({ ...current, ...items }));
  useEffect(() => { if (role.media) setMediaMap((current) => ({ ...current, ...role.media })); }, [role.media]);
  const dirty = !same(form, base.draft);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  // Someone else saved meanwhile: adopt it if nothing is being edited here, otherwise say so.
  const changedElsewhere = role.version !== base.version && dirty;
  useEffect(() => {
    if (role.version === base.version || dirtyRef.current) return;
    setBase({ version: role.version, draft: role.draft });
    setForm(role.draft);
  }, [role.version, role.draft, base.version]);
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const set = (field) => (value) => { setForm((current) => ({ ...current, [field]: value })); setProblem(null); };
  const setLabel = (field) => (value) => { setForm((current) => ({ ...current, labels: { ...current.labels, [field]: value } })); setProblem(null); };
  const adopt = (saved) => { setBase({ version: saved.version, draft: saved.draft }); setForm(saved.draft); if (saved.media) addMedia(saved.media); };
  const fail = (result, fallback) => {
    const message = result.error || fallback;
    setProblem({ message, conflict: result.errorCode === "CONFLICT" && /Someone else/.test(message) });
    notify(message);
  };

  function validated() {
    try { return normalizeRoleContent(form); }
    catch (error) {
      if (!(error instanceof RoleContentError)) throw error;
      setProblem({ message: error.message, field: error.field });
      setTab(tabFor(error.field)); setMode("edit");
      return null;
    }
  }
  async function save({ quiet = false } = {}) {
    const draft = validated();
    if (!draft) return null;
    setBusy(true);
    try {
      const result = await commands.programCommand("program.saveDraft", { id: role.id, expectedVersion: base.version, draft });
      if (!result.ok) { fail(result, "Couldn’t save the draft."); return null; }
      adopt(result.data);
      if (!quiet) notify(role.status === "published" ? "Draft saved. Publish it to update the careers page." : "Draft saved. Nobody can see it until you publish it.");
      void refresh();
      return result.data;
    } finally { setBusy(false); }
  }
  async function openPublish() {
    const draft = validated();
    if (!draft) return;
    const blocker = rolePublishProblem(draft);
    if (blocker) { setProblem({ message: blocker.message, field: blocker.field }); setTab(tabFor(blocker.field)); setMode("edit"); return; }
    if (dirty && !(await save({ quiet: true }))) return;
    setPublishing(true);
  }
  /** Opens the role's page with the saved draft (saving first), through a 15-minute preview link. */
  async function openPagePreview() {
    // Open the tab now, while the click still counts as the user's, and point it at the preview once ready.
    const tab = window.open("about:blank", "_blank");
    if (dirty && !(await save({ quiet: true }))) { tab?.close(); return; }
    const result = await commands.programRead("program.previewToken", { id: role.id });
    if (!result.ok) { tab?.close(); notify(result.error || "Couldn’t open the preview."); return; }
    const url = `/careers/intern/${encodeURIComponent(result.data.slug)}?preview=${encodeURIComponent(result.data.token)}`;
    if (tab) { tab.opener = null; tab.location.href = url; } else window.location.assign(url);
  }
  async function lifecycle(action) {
    const prompts = {
      discard: "Throw away the unpublished changes? The draft goes back to what’s published now.",
      archive: "Archive this role? It disappears from the careers page and stops accepting applications. Its applications, interns and history are kept, and you can restore it later.",
      unarchive: "Restore this role? It comes back as it was, but stays closed to applications until you switch them on.",
      delete: "Delete this draft role? It has never been published and has no applications. This can’t be undone.",
    };
    if (!window.confirm(prompts[action])) return;
    setBusy(true);
    try {
      const method = { discard: "program.discardDraft", archive: "program.archive", unarchive: "program.unarchive", delete: "program.delete" }[action];
      const result = await commands.programCommand(method, action === "delete" ? { id: role.id } : { id: role.id, expectedVersion: base.version });
      if (!result.ok) { fail(result, "Couldn’t update the role."); return; }
      notify({ discard: "Unpublished changes discarded.", archive: "Role archived.", unarchive: "Role restored. Switch on applications when you’re ready.", delete: "Draft role deleted." }[action]);
      if (action === "delete") { router.push("/intern/dashboard/roles"); return; }
      if (result.data.draft) adopt(result.data);
      else setBase((current) => ({ ...current, version: result.data.version }));
      void refresh();
    } finally { setBusy(false); }
  }
  async function restore(revision) {
    if (!window.confirm(`Copy revision ${revision} into the draft?${dirty ? " Your unsaved changes here will be replaced." : ""} Nothing changes on the careers page until you publish.`)) return;
    setBusy(true);
    try {
      const result = await commands.programCommand("program.restore", { id: role.id, expectedVersion: base.version, revision });
      if (!result.ok) { fail(result, "Couldn’t restore that revision."); return; }
      adopt(result.data);
      setTab("card");
      notify(`Revision ${revision} copied into the draft. Check it, then publish.`);
      void refresh();
    } finally { setBusy(false); }
  }

  const program = { fee: role.fee, stipend: role.stipend, payType: role.payType, enabled: role.enabled };
  // The role's own length when it has one, otherwise the shared length from Settings.
  const ownLength = role.terms?.durationSpec;
  const duration = (ownLength ? `${ownLength.quantity} ${ownLength.quantity === 1 ? String(ownLength.unit).replace(/s$/, "") : ownLength.unit}` : data.settings.duration || "2 months").replace(/\bcalendar\s+/gi, "").trim();
  const description = role.status === "draft" ? "Draft: only staff can see this role. Publish it to add it to the careers page."
    : archived ? "Archived: not on the careers page and not accepting applications."
      : `On the careers page since ${when(role.publishedAt)}${role.publishedBy ? ` (published by ${role.publishedBy})` : ""}.`;

  return (
    <>
      <PageHeader title={form.name || role.name} description={description}>
        {!archived && <Button variant="ghost" onClick={() => void openPagePreview()} disabled={busy} title="Opens the role’s own page with this draft, in a new tab"><Eye size={16} /> Page preview</Button>}
        {canEdit && <Button variant="secondary" onClick={() => void save()} disabled={busy || !dirty}><Save size={16} /> {busy ? "Saving…" : "Save draft"}</Button>}
        {canPublish && !archived && <Button onClick={() => void openPublish()} disabled={busy || (!dirty && role.status === "published" && !role.hasUnpublishedChanges)}><Send size={16} /> Publish…</Button>}
      </PageHeader>
      {changedElsewhere && (
        <p className={styles.notice} data-tone="warning" role="alert">
          Someone else saved this role while you were editing. Saving now would be refused.
          <Button variant="secondary" onClick={() => { adopt(role); setProblem(null); }}>Load their version (drops your edits)</Button>
        </p>
      )}
      {problem && !changedElsewhere && (
        <p className={styles.notice} data-tone={problem.conflict ? "warning" : "danger"} role="alert">
          {problem.message}
          {problem.conflict && <Button variant="secondary" onClick={() => void refresh().then(() => setProblem(null))}>Reload</Button>}
          <button type="button" className={styles.linkButton} onClick={() => setProblem(null)} aria-label="Dismiss"><X size={14} /></button>
        </p>
      )}
      <div className={styles.layout}>
        <div className={styles.main}>
          <div className={styles.toolbar}>
            <Tabs items={TABS.filter((item) => !item.adminOnly || isAdmin).map((item) => item.id === "history" ? { ...item, count: role.revisions.length } : item)} value={tab} onChange={(value) => { setTab(value); if (value === "history" || value === "assignment") setMode("edit"); }} label="Role sections" />
            {tab !== "history" && tab !== "assignment" && (
              <div className={styles.modeTabs} role="tablist" aria-label="Editor mode">
                <button type="button" role="tab" aria-selected={mode === "edit"} onClick={() => setMode("edit")}><PenLine size={14} /> Edit</button>
                <button type="button" role="tab" aria-selected={mode === "preview"} onClick={() => setMode("preview")}><Eye size={14} /> Preview</button>
              </div>
            )}
          </div>
          {tab === "history" ? (
            <RoleHistory role={role} canRestore={canEdit} busy={busy} onRestore={(revision) => void restore(revision)} />
          ) : tab === "assignment" ? (
            <Panel>
              <p className={styles.groupHint}>The task interns in this role get after accepting their offer. It saves straight away (it isn’t part of the role’s draft) and applies to assignments sent from now on.</p>
              <AssignmentBriefEditor programId={role.id} roleName={role.name} />
            </Panel>
          ) : mode === "preview" ? (
            <Panel>
              <p className={styles.muted}>How this role looks on the careers page{role.status === "published" ? " once you publish these changes" : " after you publish it"}. Stipend and fee are the live values.</p>
              <h3 className={styles.groupTitle}>Among other roles</h3>
              <p className={styles.groupHint}>The compact card shown when the careers page lists more than one role.</p>
              <div className={`${internStyles.previewScope} ${styles.previewFrame}`}>
                {/* A picture of the card: its buttons lead nowhere from here. */}
                <div className={styles.previewSummary} inert>
                  <RoleSummaryCard content={form} program={program} duration={duration} media={mediaMap} status="open" detailsHref="#" />
                </div>
              </div>
              <h3 className={styles.groupTitle}>In full</h3>
              <p className={styles.groupHint}>The full card: on the careers page when this is the only role, and on the role’s own page.</p>
              <div className={`${internStyles.previewScope} ${styles.previewFrame}`}>
                <RoleCard content={form} program={program} duration={duration} media={mediaMap} showApply onApply={(event) => event.preventDefault()} />
              </div>
            </Panel>
          ) : tab === "card" ? (
            <CardFields form={form} set={set} setLabel={setLabel} disabled={!canEdit} invalid={problem?.field} media={mediaMap} onMedia={addMedia} />
          ) : tab === "page" ? (
            <PageFields form={form} set={set} disabled={!canEdit} invalid={problem?.field} media={mediaMap} onMedia={addMedia} />
          ) : tab === "form" ? (
            <FormFields form={form} set={set} disabled={!canEdit} />
          ) : tab === "search" ? (
            <SearchFields form={form} set={set} disabled={!canEdit} invalid={problem?.field} media={mediaMap} onMedia={addMedia} roleId={role.id} />
          ) : (
            <ListFields form={form} set={set} disabled={!canEdit} invalid={problem?.field} />
          )}
        </div>
        <aside className={styles.side}>
          <Panel>
            <h2 className={styles.sideTitle}>Status</h2>
            <RoleStatusChips role={{ ...role, hasUnpublishedChanges: role.hasUnpublishedChanges || dirty }} />
            <dl className={`${styles.facts} ${styles.spaced}`}>
              <div><dt>Web address</dt><dd>/careers/intern/{role.id}</dd></div>
              <div><dt>Published revision</dt><dd>{role.publishedRevision || "Not yet"}</dd></div>
              <div><dt>Last saved</dt><dd>{when(role.updatedAt)}</dd></div>
              <div><dt>Applications</dt><dd>{role.applications.toLocaleString("en-IN")}</dd></div>
              <div><dt>Active interns</dt><dd>{role.interns.toLocaleString("en-IN")}</dd></div>
            </dl>
            {dirty && <p className={`${styles.muted} ${styles.spaced}`}>You have unsaved changes.</p>}
            <div className={styles.sideActions}>
              {canEdit && role.status === "published" && (role.hasUnpublishedChanges || dirty) && <Button variant="ghost" onClick={() => dirty && !role.hasUnpublishedChanges ? adopt({ version: base.version, draft: base.draft }) : void lifecycle("discard")} disabled={busy}><Undo2 size={16} /> Discard unpublished changes</Button>}
              {canPublish && (archived
                ? <Button variant="secondary" onClick={() => void lifecycle("unarchive")} disabled={busy}><RotateCcw size={16} /> Restore role</Button>
                : <Button variant="ghost" onClick={() => void lifecycle("archive")} disabled={busy}><Archive size={16} /> Archive role</Button>)}
              {isAdmin && !role.publishedRevision && <Button variant="ghost" onClick={() => void lifecycle("delete")} disabled={busy || role.applications > 0}><Trash2 size={16} /> Delete draft role</Button>}
            </div>
          </Panel>
          <LiveSettings role={role} canChange={canPublish && !archived} onSaved={refresh} />
          <RoleTerms role={role} canChange={canPublish && !archived} sharedDuration={data.settings.duration} onSaved={refresh} />
        </aside>
      </div>
      {publishing && <PublishDialog role={role} version={base.version} onClose={() => setPublishing(false)} onPublished={(saved) => { adopt(saved); void refresh(); }} />}
    </>
  );
}

export function Field({ label, hint, value, max, invalid, multiline = false, ...props }) {
  const Input = multiline ? "textarea" : "input";
  return (
    <label className={styles.field} data-invalid={invalid || undefined}>
      <span className={styles.fieldTop}>{label}{max && <span className={styles.counter} data-over={value.length > max}>{value.length}/{max}</span>}</span>
      <Input value={value} {...props} />
      {hint && <small>{hint}</small>}
    </label>
  );
}

function CardFields({ form, set, setLabel, disabled, invalid, media, onMedia }) {
  const [picking, setPicking] = useState(false);
  const cover = form.coverImageId ? media?.[form.coverImageId] : null;
  const coverImage = cover ? mediaImage(cover) : null;
  return (
    <Panel className={styles.form}>
      <Field label="Role name" value={form.name} max={ROLE_LIMITS.name} invalid={invalid === "name"} disabled={disabled} onChange={(event) => set("name")(event.target.value)} hint="The card’s heading and the name on applications, offers and certificates. Applications already received keep the name they applied under." />
      <Field label="Summary" multiline rows={3} value={form.summary} max={ROLE_LIMITS.summary} invalid={invalid === "summary"} disabled={disabled} onChange={(event) => set("summary")(event.target.value)} hint="One or two sentences under the name." />
      <div className={styles.twoCol}>
        <Field label="Button label" value={form.ctaLabel} max={ROLE_LIMITS.ctaLabel} invalid={invalid === "ctaLabel"} disabled={disabled} onChange={(event) => set("ctaLabel")(event.target.value)} hint="Shown while the role accepts applications." />
      </div>
      <h3 className={styles.groupTitle}>Program details</h3>
      <p className={styles.groupHint}>Duration, stipend and fee fill in automatically. Leave a line empty to hide it.</p>
      <div className={styles.threeCol}>
        <Field label="Work mode" value={form.labels?.workMode || ""} max={ROLE_LIMITS.label} invalid={invalid === "labels.workMode"} disabled={disabled} placeholder="100% remote" onChange={(event) => setLabel("workMode")(event.target.value)} />
        <Field label="Schedule" value={form.labels?.schedule || ""} max={ROLE_LIMITS.label} invalid={invalid === "labels.schedule"} disabled={disabled} placeholder="Part-time/full-time" onChange={(event) => setLabel("schedule")(event.target.value)} />
        <Field label="Certificate" value={form.labels?.certificate || ""} max={ROLE_LIMITS.label} invalid={invalid === "labels.certificate"} disabled={disabled} placeholder="Free" onChange={(event) => setLabel("certificate")(event.target.value)} />
      </div>
      <h3 className={styles.groupTitle}>Look</h3>
      <div className={styles.field}>
        Illustration
        <div className={styles.artChoices} role="group" aria-label="Illustration" style={roleAccentStyle(form.accent)}>
          {ROLE_ART.map((name) => (
            <button key={name} type="button" aria-pressed={form.art === name} disabled={disabled} onClick={() => set("art")(name)}>
              <RoleArt name={name} className={styles.artEmblem} />
              {ART_LABELS[name] || name}
            </button>
          ))}
        </div>
        <small>Shown when the role has no cover image. The 3D ones are pictures; the others are icons on a glass tile in the role’s colour.</small>
      </div>
      <div className={styles.field}>
        Cover image <small>(optional, replaces the illustration)</small>
        <div className={styles.coverRow}>
          {/* eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service */}
          {coverImage && <img className={styles.thumb} src={coverImage.src} srcSet={coverImage.srcSet} sizes="180px" alt="" />}
          {form.coverImageId && !coverImage && <span className={styles.muted}>Image selected</span>}
          <Button variant="secondary" onClick={() => setPicking(true)} disabled={disabled}>{form.coverImageId ? "Change image" : "Choose an image"}</Button>
          {form.coverImageId && <Button variant="ghost" onClick={() => { set("coverImageId")(""); set("coverAlt")(""); }} disabled={disabled}>Remove</Button>}
        </div>
      </div>
      {form.coverImageId && (
        <Field label="Cover image description" value={form.coverAlt} max={ROLE_LIMITS.coverAlt} invalid={invalid === "coverAlt"} disabled={disabled} onChange={(event) => set("coverAlt")(event.target.value)} hint="Read out by screen readers. Starts as the image’s library description." />
      )}
      {picking && (
        <MediaPicker title="Choose a cover image" selectedId={form.coverImageId} onClose={() => setPicking(false)}
          onPick={(item) => { onMedia({ [item.id]: item }); set("coverImageId")(item.id); if (!form.coverAlt || form.coverImageId !== item.id) set("coverAlt")(item.alt); setPicking(false); }} />
      )}
      <div className={styles.field}>
        Accent colour
        <div className={styles.swatches} role="group" aria-label="Accent colour">
          {ACCENTS.map((accent) => (
            <button key={accent.value} type="button" title={accent.label} aria-label={accent.label} aria-pressed={form.accent === accent.value} disabled={disabled} style={{ background: accent.value }} onClick={() => set("accent")(accent.value)} />
          ))}
          <label>Custom <input type="color" value={form.accent || DEFAULT_ACCENT} disabled={disabled} onChange={(event) => set("accent")(event.target.value)} /></label>
        </div>
        <small>Tints the card and colours its button. Olentra blue keeps the standard look.</small>
      </div>
    </Panel>
  );
}

function ListFields({ form, set, disabled, invalid }) {
  return (
    <Panel className={styles.form}>
      <TextList label="What you’ll gain" hint="Shown for every intern in this role." items={form.benefits} onChange={set("benefits")} disabled={disabled} invalid={invalid} field="benefits" placeholder="e.g. Receive mentorship and project feedback" />
      <TextList label="Extra benefits when the role pays a stipend" hint="Added to the list above only while the stipend is more than ₹0." items={form.paidBenefits} onChange={set("paidBenefits")} disabled={disabled} invalid={invalid} field="paidBenefits" placeholder="e.g. Earn a monthly stipend" />
      <TextList label="What you’ll work on" items={form.workAreas} onChange={set("workAreas")} disabled={disabled} invalid={invalid} field="workAreas" placeholder="e.g. Prospecting and qualifying new leads" />
      <TextList label="Helpful skills" hint="Shown as optional skills." items={form.skills} onChange={set("skills")} disabled={disabled} invalid={invalid} field="skills" placeholder="e.g. Confident spoken English" />
    </Panel>
  );
}

/** A short list of one-line items: add, edit, reorder and remove. */
function TextList({ label, hint, items = [], onChange, disabled, invalid, field, placeholder }) {
  const max = ROLE_LIMITS.listItems;
  const update = (index, value) => onChange(items.map((item, at) => (at === index ? value : item)));
  const move = (index, delta) => { const next = [...items]; const [item] = next.splice(index, 1); next.splice(index + delta, 0, item); onChange(next); };
  return (
    <fieldset className={`${styles.list} ${styles.bare}`}>
      <legend className={styles.groupTitle}>{label}</legend>
      {hint && <p className={`${styles.groupHint} ${styles.flush}`}>{hint}</p>}
      {items.map((item, index) => (
        <div key={index} className={styles.listRow}>
          <label className={styles.field} data-invalid={invalid === `${field}.${index}` || undefined}>
            <span className={styles.srOnly}>{label}, item {index + 1}</span>
            <input value={item} maxLength={ROLE_LIMITS.listItem} placeholder={placeholder} disabled={disabled} onChange={(event) => update(index, event.target.value)} />
          </label>
          <span className={styles.rowTools}>
            <button type="button" onClick={() => move(index, -1)} disabled={disabled || index === 0} aria-label={`Move item ${index + 1} up`}><ArrowUp size={15} /></button>
            <button type="button" onClick={() => move(index, 1)} disabled={disabled || index === items.length - 1} aria-label={`Move item ${index + 1} down`}><ArrowDown size={15} /></button>
            <button type="button" onClick={() => onChange(items.filter((_, at) => at !== index))} disabled={disabled} aria-label={`Remove item ${index + 1}`}><X size={15} /></button>
          </span>
        </div>
      ))}
      <div className={styles.listFoot}>
        <Button variant="secondary" onClick={() => onChange([...items, ""])} disabled={disabled || items.length >= max}><Plus size={15} /> Add</Button>
        <span className={styles.counter}>{items.length}/{max}</span>
      </div>
    </fieldset>
  );
}

/** Published revisions (of a role, or of the careers page), newest first, each copyable into the draft. */
export function RoleHistory({ role, canRestore, busy, onRestore }) {
  if (!role.revisions.length) {
    return <Panel><p className={styles.muted}>Nothing published yet. Each time you publish, the version that went live is kept here, and you can copy any of them back into the draft.</p></Panel>;
  }
  return (
    <Panel>
      <ol className={styles.history}>
        {role.revisions.map((entry) => (
          <li key={entry.revision}>
            <div>
              <strong><History size={14} className={styles.inlineIcon} /> Revision {entry.revision}{entry.revision === role.publishedRevision ? " · live" : ""}</strong>
              <p>{when(entry.publishedAt)}{entry.publishedBy ? ` · ${entry.publishedBy}` : ""}{entry.note ? ` · “${entry.note}”` : ""}</p>
            </div>
            {canRestore && <Button variant="secondary" onClick={() => onRestore(entry.revision)} disabled={busy}><RotateCcw size={15} /> Copy into draft</Button>}
          </li>
        ))}
      </ol>
    </Panel>
  );
}

const payModeOf = (r) => (r.payType === "commission" ? "commission" : r.stipend === 0 ? "unpaid" : "stipend");

/** Fee, stipend and the applications switch: these apply immediately, not through the draft. */
function LiveSettings({ role, canChange, onSaved }) {
  const { commands, notify } = useDashboard();
  const [fee, setFee] = useState(role.fee ?? "");
  const [payMode, setPayMode] = useState(payModeOf(role));
  const [stipend, setStipend] = useState(role.stipend ?? "");
  const [enabled, setEnabled] = useState(Boolean(role.enabled));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setFee(role.fee ?? ""); setStipend(role.stipend ?? ""); setPayMode(role.payType === "commission" ? "commission" : role.stipend === 0 ? "unpaid" : "stipend"); setEnabled(Boolean(role.enabled)); }, [role.fee, role.stipend, role.payType, role.enabled]);
  const changed = String(fee) !== String(role.fee ?? "") || payMode !== payModeOf(role) || (payMode === "stipend" && String(stipend) !== String(role.stipend ?? "")) || enabled !== Boolean(role.enabled);
  const draft = role.status === "draft";
  async function save(event) {
    event.preventDefault();
    if (payMode === "stipend" && !(Number(stipend) >= 1)) { setError("Enter a monthly stipend of at least ₹1, or choose Unpaid."); return; }
    if (fee === "" || !Number.isSafeInteger(Number(fee)) || Number(fee) < 0 || !Number.isSafeInteger(Number(stipend)) || Number(stipend) < 0) { setError("Enter a whole amount of ₹0 or more for both."); return; }
    if (enabled && !role.enabled && !window.confirm(`Start accepting applications for ${role.name}? It shows an Apply button on the careers page straight away (while internship applications are open).`)) return;
    setBusy(true); setError("");
    try {
      const result = await commands.configureProgram({ programId: role.id, fee: Number(fee), stipend: payMode === "stipend" ? Number(stipend) : 0, payType: payMode === "commission" ? "commission" : "stipend", enabled });
      if (!result.ok) { setError(result.error || "Couldn’t save."); return; }
      notify(`${role.name}: applications ${enabled ? "open" : "closed"}, pay and fee saved.`);
      await onSaved();
    } finally { setBusy(false); }
  }
  return (
    <Panel>
      <form className={styles.form} onSubmit={(event) => void save(event)}>
        <div>
          <h2 className={styles.sideTitle}>Applications and pay</h2>
          <p className={styles.muted}>These change the careers page as soon as you save; they don’t wait for publishing.</p>
        </div>
        <label className={styles.field}>Pay
          <select value={payMode} disabled={!canChange} onChange={(event) => setPayMode(event.target.value)}>
            <option value="unpaid">Unpaid</option>
            <option value="stipend">Monthly stipend</option>
            <option value="commission">Commission-based</option>
          </select>
        </label>
        <label className={styles.field} style={payMode === "stipend" ? undefined : { display: "none" }}>Monthly stipend (₹)
          <input type="number" min="0" step="1" inputMode="numeric" value={stipend} disabled={!canChange} onChange={(event) => setStipend(event.target.value)} />
        </label>
        <label className={styles.field}>Program fee charged to the applicant (₹)
          <input type="number" min="0" step="1" inputMode="numeric" value={fee} disabled={!canChange} onChange={(event) => setFee(event.target.value)} />
        </label>
        <label className={styles.checkRow}>
          <input type="checkbox" checked={enabled} disabled={!canChange || (draft && !enabled)} onChange={(event) => setEnabled(event.target.checked)} />
          Accept applications for this role
        </label>
        {draft && <small className={styles.muted}>Publish the role before opening it to applicants.</small>}
        {!draft && <small className={styles.muted}>Its opening time, deadline and extensions are in <Link href="/intern/dashboard/settings?tab=windows">Settings → Application windows</Link>.</small>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        {canChange && <Button type="submit" disabled={busy || !changed}>{busy ? "Saving…" : "Save"}</Button>}
      </form>
    </Panel>
  );
}

function PublishDialog({ role, version, onClose, onPublished }) {
  const { commands, notify } = useDashboard();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const first = !role.publishedRevision;
  const summary = useMemo(() => first
    ? `${role.draftName || role.name} will appear on the careers page${role.enabled ? " and accept applications" : ". It won’t accept applications until you switch them on"}.`
    : `The careers page will show these changes as revision ${role.publishedRevision + 1}. You can copy an older revision back at any time.`, [first, role]);
  async function publish(event) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const result = await commands.programCommand("program.publish", { id: role.id, expectedVersion: version, note: note.trim() });
      if (!result.ok) { setError(result.error || "Couldn’t publish."); return; }
      notify(first ? `${result.data.name} is now on the careers page.` : `Revision ${result.data.publishedRevision} is live.`);
      onPublished(result.data);
      onClose();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={first ? "Publish this role" : "Publish changes"} description={summary}>
      <form className={styles.form} onSubmit={(event) => void publish(event)}>
        <label className={styles.field}>What changed <small>(optional, kept in the history)</small>
          <input value={note} maxLength={500} placeholder={first ? "First version" : "e.g. Updated the stipend benefits"} onChange={(event) => setNote(event.target.value)} />
        </label>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={common.actions}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}><Send size={15} /> {busy ? "Publishing…" : "Publish"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export const ICON_LABELS = { laptop: "Laptop", wifi: "Internet", "calendar-check": "Calendar", "messages-square": "Conversation", rocket: "Rocket", "graduation-cap": "Graduation", briefcase: "Briefcase", phone: "Phone", languages: "Languages", target: "Target", users: "People", clock: "Clock", handshake: "Handshake", presentation: "Presentation", "line-chart": "Chart", lightbulb: "Idea", "shield-check": "Shield", "book-open": "Book", code: "Code", megaphone: "Megaphone" };

/** Rows of several fields (prerequisites, FAQ, gallery): add, reorder, remove. */
export function RowList({ label, hint, items = [], max, onChange, disabled, addLabel = "Add", blank, render }) {
  const move = (index, delta) => { const next = [...items]; const [item] = next.splice(index, 1); next.splice(index + delta, 0, item); onChange(next); };
  const update = (index, patch) => onChange(items.map((item, at) => (at === index ? { ...item, ...patch } : item)));
  return (
    <fieldset className={`${styles.list} ${styles.bare}`}>
      <legend className={styles.groupTitle}>{label}</legend>
      {hint && <p className={`${styles.groupHint} ${styles.flush}`}>{hint}</p>}
      {items.map((item, index) => (
        <div key={index} className={`${styles.listRow} ${styles.rowCard}`}>
          <div className={styles.form}>{render(item, (patch) => update(index, patch), index)}</div>
          <span className={styles.rowTools}>
            <button type="button" onClick={() => move(index, -1)} disabled={disabled || index === 0} aria-label={`Move ${index + 1} up`}><ArrowUp size={15} /></button>
            <button type="button" onClick={() => move(index, 1)} disabled={disabled || index === items.length - 1} aria-label={`Move ${index + 1} down`}><ArrowDown size={15} /></button>
            <button type="button" onClick={() => onChange(items.filter((_, at) => at !== index))} disabled={disabled} aria-label={`Remove ${index + 1}`}><X size={15} /></button>
          </span>
        </div>
      ))}
      {blank && (
        <div className={styles.listFoot}>
          <Button variant="secondary" onClick={() => onChange([...items, blank()])} disabled={disabled || items.length >= max}><Plus size={15} /> {addLabel}</Button>
          <span className={styles.counter}>{items.length}/{max}</span>
        </div>
      )}
    </fieldset>
  );
}

/** What only the role's own page shows: the full description, requirements, photos and questions. */
function PageFields({ form, set, disabled, invalid, media, onMedia }) {
  const [mode, setMode] = useState("write");
  const [picking, setPicking] = useState(false);
  return (
    <Panel className={styles.form}>
      <p className={styles.groupHint}>These appear on the role’s own page (careers/intern/…), below the card.</p>
      <Field label="Label above the name" value={form.subtitle} max={ROLE_LIMITS.subtitle} invalid={invalid === "subtitle"} disabled={disabled} placeholder="Internship program" onChange={(event) => set("subtitle")(event.target.value)} />
      <div className={styles.field}>
        <span className={styles.fieldTop}>About the role <span className={styles.counter} data-over={form.description.length > ROLE_LIMITS.description}>{form.description.length.toLocaleString()}/{ROLE_LIMITS.description.toLocaleString()}</span></span>
        <div className={styles.modeTabs} role="tablist" aria-label="Description mode">
          <button type="button" role="tab" aria-selected={mode === "write"} onClick={() => setMode("write")}><PenLine size={14} /> Write</button>
          <button type="button" role="tab" aria-selected={mode === "preview"} onClick={() => setMode("preview")}><Eye size={14} /> Preview</button>
        </div>
        {mode === "write"
          ? <textarea rows={12} value={form.description} maxLength={ROLE_LIMITS.description} disabled={disabled} onChange={(event) => set("description")(event.target.value)} placeholder={"What the intern does day to day, who they work with, and what they'll have achieved by the end.\n\n## A typical week\n- …"} />
          : <div className={styles.markdownPreview}>{form.description.trim() ? <Markdown remarkPlugins={[remarkGfm]} skipHtml>{form.description}</Markdown> : <p className={styles.muted}>Nothing written yet.</p>}</div>}
        <small>Markdown works: <code>## headings</code>, <code>**bold**</code>, <code>- lists</code> and links.</small>
      </div>
      <RowList label="What you need to get started" hint="Requirements such as a laptop, availability or languages." items={form.prerequisites} max={ROLE_LIMITS.prerequisites} disabled={disabled} onChange={set("prerequisites")} addLabel="Add requirement"
        blank={() => ({ icon: "rocket", title: "", text: "" })}
        render={(item, update, index) => (
          <div className={styles.threeCol}>
            <label className={styles.field}>Icon
              <select value={item.icon} disabled={disabled} onChange={(event) => update({ icon: event.target.value })}>
                {PREREQUISITE_ICONS.map((icon) => <option key={icon} value={icon}>{ICON_LABELS[icon] || icon}</option>)}
              </select>
            </label>
            <Field label="Title" value={item.title} max={ROLE_LIMITS.prerequisiteTitle} invalid={invalid === `prerequisites.${index}.title`} disabled={disabled} onChange={(event) => update({ title: event.target.value })} />
            <Field label="Details" value={item.text} max={ROLE_LIMITS.prerequisiteText} disabled={disabled} onChange={(event) => update({ text: event.target.value })} />
          </div>
        )} />
      <RowList label="Questions about this role" hint="Answers can use Markdown. They also help this role show up in search." items={form.faq} max={ROLE_LIMITS.faq} disabled={disabled} onChange={set("faq")} addLabel="Add question"
        blank={() => ({ id: "", question: "", answer: "" })}
        render={(item, update, index) => (
          <>
            <Field label="Question" value={item.question} max={ROLE_LIMITS.question} invalid={invalid === `faq.${index}.question`} disabled={disabled} onChange={(event) => update({ question: event.target.value })} />
            <Field label="Answer" multiline rows={3} value={item.answer} max={ROLE_LIMITS.answer} invalid={invalid === `faq.${index}.answer`} disabled={disabled} onChange={(event) => update({ answer: event.target.value })} />
          </>
        )} />
      <RowList label="Photo gallery" hint="Photos of interns at work and the team. Photos of people need their consent recorded in the media library." items={form.gallery} max={ROLE_LIMITS.gallery} disabled={disabled} onChange={set("gallery")}
        render={(item, update, index) => {
          const image = mediaImage(media?.[item.mediaId]);
          return (
            <div className={styles.galleryRow}>
              {/* eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service */}
              {image ? <img className={styles.thumb} src={image.src} srcSet={image.srcSet} sizes="160px" alt="" /> : <span className={styles.thumb} />}
              <div className={styles.form}>
                <Field label="Description for screen readers" value={item.alt} max={ROLE_LIMITS.coverAlt} invalid={invalid === `gallery.${index}.alt`} disabled={disabled} onChange={(event) => update({ alt: event.target.value })} />
                <Field label="Caption (optional)" value={item.caption} max={ROLE_LIMITS.caption} disabled={disabled} onChange={(event) => update({ caption: event.target.value })} />
              </div>
            </div>
          );
        }} />
      <div className={styles.listFoot}>
        <Button variant="secondary" onClick={() => setPicking(true)} disabled={disabled || form.gallery.length >= ROLE_LIMITS.gallery}><Plus size={15} /> Add a photo</Button>
        <span className={styles.counter}>{form.gallery.length}/{ROLE_LIMITS.gallery}</span>
      </div>
      {picking && (
        <MediaPicker title="Add a photo to the gallery" onClose={() => setPicking(false)}
          onPick={(item) => { onMedia({ [item.id]: item }); if (!form.gallery.some((row) => row.mediaId === item.id)) set("gallery")([...form.gallery, { mediaId: item.id, alt: item.alt, caption: item.caption || "" }]); setPicking(false); }} />
      )}
    </Panel>
  );
}

/** Which profile links applicants to this role must, may or don't give. */
function FormFields({ form, set, disabled }) {
  const modes = form.form || {};
  const labels = { required: "Required", optional: "Optional", hidden: "Not asked" };
  const focus = form.screening?.focus || "";
  return (
    <Panel className={styles.form}>
      <p className={styles.groupHint}>Name, email, schedule and a resume are always required. Choose what else this role asks for; the website and the server both apply it.</p>
      {ROLE_FORM_FIELDS.map((field) => (
        <div key={field.id} className={styles.formModeRow}>
          <strong>{field.label}</strong>
          <div className={styles.modeTabs} role="radiogroup" aria-label={field.label}>
            {ROLE_FORM_MODES.map((mode) => (
              <button key={mode} type="button" role="radio" aria-checked={modes[field.id] === mode} aria-selected={modes[field.id] === mode} disabled={disabled}
                onClick={() => set("form")({ ...modes, [field.id]: mode })}>{labels[mode]}</button>
            ))}
          </div>
        </div>
      ))}
      {modes.github !== "hidden" && <Field label="Name of the link field (optional)" hint="Leave empty for “GitHub profile or portfolio”. Rename it for roles that want something else, such as “Portfolio or work samples”." value={modes.githubLabel || ""} max={ROLE_LIMITS.formLabel} disabled={disabled} placeholder="GitHub profile or portfolio" onChange={(event) => set("form")({ ...modes, githubLabel: event.target.value })} />}
      <h3 className={styles.groupTitle}>AI resume screening</h3>
      <p className={styles.groupHint}>Resumes are scored against this role’s work areas and skills (Benefits & skills tab). Add what your team looks for; it’s used once you publish. The original Software Engineer role keeps its established scoring unless you add notes here.</p>
      <Field label="What we look for" multiline rows={4} value={focus} max={1000} disabled={disabled} placeholder="e.g. Any selling experience counts, even at college events. Confident spoken English matters more than a business degree." onChange={(event) => set("screening")({ ...(form.screening || {}), focus: event.target.value })} />
    </Panel>
  );
}

/** The role page's title and description in search results and link previews, and its share image. */
function SearchFields({ form, set, disabled, invalid, media, onMedia, roleId }) {
  const seo = form.seo || {};
  const [picking, setPicking] = useState(false);
  const update = (patch) => set("seo")({ ...seo, ...patch });
  const title = seo.title || form.name, text = seo.description || form.summary;
  const share = mediaImage(media?.[seo.ogImageId]);
  return (
    <Panel className={styles.form}>
      <div className={styles.snippet} aria-label="Search result preview">
        <small>olentratechnologies.com › careers › intern › {roleId}</small>
        <strong>{title} | Olentra Technologies</strong>
        <span>{text || "Add a summary or a search description."}</span>
      </div>
      <Field label="Search title" value={seo.title} max={ROLE_LIMITS.seoTitle} invalid={invalid === "seo.title"} disabled={disabled} placeholder={form.name} onChange={(event) => update({ title: event.target.value })} hint="Leave empty to use the role name." />
      <Field label="Search description" multiline rows={2} value={seo.description} max={ROLE_LIMITS.seoDescription} invalid={invalid === "seo.description"} disabled={disabled} placeholder={form.summary} onChange={(event) => update({ description: event.target.value })} hint="Leave empty to use the summary. About 150 characters works best." />
      <Field label="Keywords" value={(seo.keywords || []).join(", ")} disabled={disabled} placeholder="sales internship, business development" onChange={(event) => update({ keywords: event.target.value.split(",").map((word) => word.trimStart()).slice(0, ROLE_LIMITS.keywords) })} hint="Separated by commas." />
      <Field label="Where applicants can be" value={(seo.applicantCountries ?? DEFAULT_APPLICANT_COUNTRIES).join(", ")} invalid={invalid?.startsWith("seo.applicantCountries")} disabled={disabled} placeholder="India" onChange={(event) => update({ applicantCountries: event.target.value.split(",").map((name) => name.trimStart()).slice(0, ROLE_LIMITS.countries) })} hint="Countries, separated by commas. For a remote role, the role page says “Open to applicants in …” and Google Jobs lists it for these countries. Google needs at least one, so India is used if this is empty." />
      <div className={styles.field}>
        Share image <small>(shown when the page is shared; the cover image is used if empty)</small>
        <div className={styles.coverRow}>
          {/* eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service */}
          {share && <img className={styles.thumb} src={share.src} srcSet={share.srcSet} sizes="180px" alt="" />}
          <Button variant="secondary" onClick={() => setPicking(true)} disabled={disabled}>{seo.ogImageId ? "Change image" : "Choose an image"}</Button>
          {seo.ogImageId && <Button variant="ghost" onClick={() => update({ ogImageId: "" })} disabled={disabled}>Remove</Button>}
        </div>
      </div>
      {picking && <MediaPicker title="Choose a share image" selectedId={seo.ogImageId} people={false} onClose={() => setPicking(false)} onPick={(item) => { onMedia({ [item.id]: item }); update({ ogImageId: item.id }); setPicking(false); }} />}
    </Panel>
  );
}

/** How long this role's internship runs and which schedules it offers; the shared settings otherwise. */
function RoleTerms({ role, canChange, sharedDuration, onSaved }) {
  const { commands, notify } = useDashboard();
  const terms = role.terms || {};
  const initial = () => ({ own: Boolean(terms.durationSpec), quantity: terms.durationSpec?.quantity || 2, unit: terms.durationSpec?.unit || "months", schedules: terms.schedules?.length ? terms.schedules : ["part_time", "full_time"] });
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Follow saves made here or elsewhere.
  useEffect(() => { setForm(initial()); }, [role.terms]);
  const toggle = (id) => setForm((current) => ({ ...current, schedules: current.schedules.includes(id) ? current.schedules.filter((value) => value !== id) : [...current.schedules, id] }));
  async function save(event) {
    event.preventDefault();
    if (!form.schedules.length) { setError("Offer at least one schedule."); return; }
    if (form.own && (!Number.isSafeInteger(Number(form.quantity)) || Number(form.quantity) < 1)) { setError("Enter a whole number of 1 or more."); return; }
    setBusy(true); setError("");
    try {
      const result = await commands.programCommand("program.setTerms", { id: role.id, duration: form.own ? `${Number(form.quantity)} ${form.unit}` : "", schedules: form.schedules });
      if (!result.ok) { setError(result.error || "Couldn’t save."); return; }
      notify(`${role.name}: length and schedules saved. New applications and offers use them.`);
      await onSaved();
    } finally { setBusy(false); }
  }
  return (
    <Panel>
      <form className={styles.form} onSubmit={(event) => void save(event)}>
        <div>
          <h2 className={styles.sideTitle}>Internship length and schedule</h2>
          <p className={styles.muted}>Apply to new applications and offers straight away. Offers already sent keep their dates.</p>
        </div>
        <label className={styles.checkRow}>
          <input type="checkbox" checked={!form.own} disabled={!canChange} onChange={(event) => setForm((current) => ({ ...current, own: !event.target.checked }))} />
          Use the shared length ({String(sharedDuration || "set in Settings").replace(/\bcalendar\s+/gi, "")})
        </label>
        {form.own && (
          <div className={styles.twoCol}>
            <label className={styles.field}>Length<input type="number" min="1" step="1" value={form.quantity} disabled={!canChange} onChange={(event) => setForm((current) => ({ ...current, quantity: event.target.value }))} /></label>
            <label className={styles.field}>Unit
              <select value={form.unit} disabled={!canChange} onChange={(event) => setForm((current) => ({ ...current, unit: event.target.value }))}>
                <option value="months">Calendar months</option><option value="weeks">Weeks</option><option value="days">Days</option>
              </select>
            </label>
          </div>
        )}
        <fieldset className={`${styles.bare} ${styles.form}`}>
          <legend className={styles.groupTitle}>Schedules offered</legend>
          {[["part_time", "Part-time"], ["full_time", "Full-time"]].map(([id, label]) => (
            <label key={id} className={styles.checkRow}><input type="checkbox" checked={form.schedules.includes(id)} disabled={!canChange} onChange={() => toggle(id)} /> {label}</label>
          ))}
        </fieldset>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {canChange && <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save length and schedule"}</Button>}
      </form>
    </Panel>
  );
}
