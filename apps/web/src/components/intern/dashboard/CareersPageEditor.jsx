"use client";

import { useEffect, useRef, useState } from "react";
import { Eye, Lock, Save, Send, Undo2, X } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Modal, Panel, Tabs } from "./DashboardUI";
import { hasStaffPermission } from "./staffAccess";
import { MediaPicker } from "./MediaLibrary";
import { Field, ICON_LABELS, RoleHistory, RowList } from "./RoleEditor";
import ReferenceArt from "../ReferenceArt";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import { PREREQUISITE_ICONS } from "@/lib/intern/roles.mjs";
import { CareersContentError, DEFAULT_CAREERS_CONTENT, WHY_ART, normalizeCareersContent } from "@/lib/intern/careers-content.mjs";
import common from "./pages.module.css";
import styles from "./roles.module.css";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const TABS = [
  { id: "hero", label: "Top of the page" },
  { id: "why", label: "Why choose Olentra" },
  { id: "prerequisites", label: "Prerequisites" },
  { id: "faq", label: "FAQ & contact" },
  { id: "history", label: "History" },
];
const tabFor = (field = "") => (field.startsWith("why") ? "why" : field.startsWith("prerequisites") ? "prerequisites" : field.startsWith("faq") || field === "contactEmail" ? "faq" : "hero");
const WHY_ART_LABELS = { benefitRocket: "Rocket", benefitUsers: "People", chip: "Chip", growth: "Growth", bulb: "Idea", star: "Star", trophy: "Trophy", rocket: "Rocket (round)", plane: "Plane", diamond: "Diamond" };
/** Questions the page answers from live settings (duration, stipend, deadline…), in the order they appear. */
const AUTOMATIC_QUESTIONS = [
  "How long is the internship? (the duration setting)",
  "Is the internship paid? (each role’s stipend)",
  "Is there a fee to apply or take part? (each role’s fee)",
  "What will I work on? (from the role, or a pointer to each role)",
  "How do I apply?",
  "Is there an application deadline? (the deadline setting)",
  "Can I submit more than one application?",
];

/**
 * The careers page's own text: the top of the page, the heading above the role cards, "Why choose
 * Olentra", the general prerequisites, the general FAQ and the contact email. Drafted, previewed and published like a role.
 */
export default function CareersPageEditor() {
  const query = useInternQuery("program.careers.get");
  if (!query.data) return <QueryStatus query={query} label="careers page" />;
  return <CareersWorkspace page={query.data} refresh={query.refresh} />;
}

function CareersWorkspace({ page, refresh }) {
  const { account, commands, notify } = useDashboard();
  const can = (permission) => hasStaffPermission(account, permission);
  const canEdit = can("programs.edit"), canPublish = can("programs.publish");
  const [base, setBase] = useState({ version: page.version, draft: page.draft });
  const [form, setForm] = useState(page.draft);
  const [tab, setTab] = useState("hero");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [publishing, setPublishing] = useState(false);
  const [mediaMap, setMediaMap] = useState(() => page.media || {});
  const addMedia = (items) => setMediaMap((current) => ({ ...current, ...items }));
  useEffect(() => { if (page.media) setMediaMap((current) => ({ ...current, ...page.media })); }, [page.media]);
  const dirty = !same(form, base.draft);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const changedElsewhere = page.version !== base.version && dirty;
  useEffect(() => {
    if (page.version === base.version || dirtyRef.current) return;
    setBase({ version: page.version, draft: page.draft });
    setForm(page.draft);
  }, [page.version, page.draft, base.version]);
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const setSection = (section) => (field) => (value) => { setForm((current) => ({ ...current, [section]: { ...current[section], [field]: value } })); setProblem(null); };
  // A page saved before the roles heading existed has none: start from the built-in wording.
  const rolesHeading = { ...DEFAULT_CAREERS_CONTENT.roles, ...(form.roles || {}) };
  const setRolesHeading = (field) => (value) => { setForm((current) => ({ ...current, roles: { ...DEFAULT_CAREERS_CONTENT.roles, ...(current.roles || {}), [field]: value } })); setProblem(null); };
  const adopt = (saved) => { setBase({ version: saved.version, draft: saved.draft }); setForm(saved.draft); if (saved.media) addMedia(saved.media); };
  const fail = (result, fallback) => {
    const message = result.error || fallback;
    setProblem({ message, conflict: result.errorCode === "CONFLICT" && /Someone else/.test(message) });
    notify(message);
  };
  function validated() {
    try { return normalizeCareersContent(form); }
    catch (error) {
      if (!(error instanceof CareersContentError)) throw error;
      setProblem({ message: error.message, field: error.field });
      setTab(tabFor(error.field));
      return null;
    }
  }
  async function save({ quiet = false } = {}) {
    const draft = validated();
    if (!draft) return null;
    setBusy(true);
    try {
      const result = await commands.programCommand("program.careers.saveDraft", { expectedVersion: base.version, draft });
      if (!result.ok) { fail(result, "Couldn’t save the draft."); return null; }
      adopt(result.data);
      if (!quiet) notify("Draft saved. Publish it to update the careers page.");
      void refresh();
      return result.data;
    } finally { setBusy(false); }
  }
  async function openPublish() {
    if (!validated()) return;
    if (dirty && !(await save({ quiet: true }))) return;
    setPublishing(true);
  }
  async function openPreview() {
    const tabRef = window.open("about:blank", "_blank");
    if (dirty && !(await save({ quiet: true }))) { tabRef?.close(); return; }
    const result = await commands.programRead("program.careers.previewToken", {});
    if (!result.ok) { tabRef?.close(); notify(result.error || "Couldn’t open the preview."); return; }
    const url = `${result.data.path}?preview=${encodeURIComponent(result.data.token)}`;
    if (tabRef) { tabRef.opener = null; tabRef.location.href = url; } else window.location.assign(url);
  }
  async function discard() {
    if (!window.confirm("Throw away the unpublished changes? The draft goes back to what’s published now.")) return;
    setBusy(true);
    try {
      const result = await commands.programCommand("program.careers.discardDraft", { expectedVersion: base.version });
      if (!result.ok) { fail(result, "Couldn’t discard the changes."); return; }
      adopt(result.data);
      notify("Unpublished changes discarded.");
      void refresh();
    } finally { setBusy(false); }
  }
  async function restore(revision) {
    if (!window.confirm(`Copy revision ${revision} into the draft?${dirty ? " Your unsaved changes here will be replaced." : ""} Nothing changes on the careers page until you publish.`)) return;
    setBusy(true);
    try {
      const result = await commands.programCommand("program.careers.restore", { expectedVersion: base.version, revision });
      if (!result.ok) { fail(result, "Couldn’t restore that revision."); return; }
      adopt(result.data);
      setTab("hero");
      notify(`Revision ${revision} copied into the draft. Check it, then publish.`);
      void refresh();
    } finally { setBusy(false); }
  }

  const unpublished = page.hasUnpublishedChanges || dirty;
  const invalid = problem?.field;
  return (
    <>
      <div className={styles.careersHead}>
        <span className={styles.chips}>
          <span className={styles.chip} data-tone="blue">Published · revision {page.publishedRevision}</span>
          {unpublished && <span className={styles.chip} data-tone="warning">Unpublished changes</span>}
        </span>
        <span className={styles.careersActions}>
          <Button variant="ghost" onClick={() => void openPreview()} disabled={busy} title="Opens the careers page with this draft, in a new tab"><Eye size={16} /> Page preview</Button>
          {canEdit && <Button variant="secondary" onClick={() => void save()} disabled={busy || !dirty}><Save size={16} /> {busy ? "Saving…" : "Save draft"}</Button>}
          {canPublish && <Button onClick={() => void openPublish()} disabled={busy || !unpublished}><Send size={16} /> Publish…</Button>}
        </span>
      </div>
      <p className={styles.muted}>
        The text on /careers/intern that isn’t about one role. Last published {when(page.publishedAt)}{page.publishedBy ? ` by ${page.publishedBy}` : ""}. Roles, their cards and their own pages are edited under Roles.
      </p>
      {changedElsewhere && (
        <p className={styles.notice} data-tone="warning" role="alert">
          Someone else saved the careers page while you were editing. Saving now would be refused.
          <Button variant="secondary" onClick={() => { adopt(page); setProblem(null); }}>Load their version (drops your edits)</Button>
        </p>
      )}
      {problem && !changedElsewhere && (
        <p className={styles.notice} data-tone={problem.conflict ? "warning" : "danger"} role="alert">
          {problem.message}
          {problem.conflict && <Button variant="secondary" onClick={() => void refresh().then(() => setProblem(null))}>Reload</Button>}
          <button type="button" className={styles.linkButton} onClick={() => setProblem(null)} aria-label="Dismiss"><X size={14} /></button>
        </p>
      )}
      <div className={styles.toolbar}>
        <Tabs items={TABS.map((item) => item.id === "history" ? { ...item, count: page.revisions.length } : item)} value={tab} onChange={setTab} label="Careers page sections" />
      </div>
      {tab === "history" ? (
        <RoleHistory role={page} canRestore={canEdit} busy={busy} onRestore={(revision) => void restore(revision)} />
      ) : tab === "hero" ? (
        <>
          <HeroFields hero={form.hero} set={setSection("hero")} disabled={!canEdit} invalid={invalid} media={mediaMap} onMedia={addMedia} />
          <Panel className={styles.form}>
            <h3 className={styles.groupTitle}>Heading above the roles</h3>
            <p className={styles.groupHint}>Shown above the role cards once the page lists more than one role. Leave the title and the introduction empty to hide the heading.</p>
            <div className={styles.twoCol}>
              <Field label="Label above the title" value={rolesHeading.eyebrow} max={60} invalid={invalid === "roles.eyebrow"} disabled={!canEdit} placeholder="Open roles" onChange={(event) => setRolesHeading("eyebrow")(event.target.value)} />
              <Field label="Title" value={rolesHeading.title} max={100} invalid={invalid === "roles.title"} disabled={!canEdit} placeholder="Our internship roles" onChange={(event) => setRolesHeading("title")(event.target.value)} />
            </div>
            <Field label="Introduction" value={rolesHeading.intro} max={300} invalid={invalid === "roles.intro"} disabled={!canEdit} placeholder="Choose the path that fits your journey." onChange={(event) => setRolesHeading("intro")(event.target.value)} />
          </Panel>
        </>
      ) : tab === "why" ? (
        <Panel className={styles.form}>
          <p className={styles.groupHint}>The short highlights near the bottom of the page. Leave the list empty to hide the section.</p>
          <div className={styles.twoCol}>
            <Field label="Section title" value={form.why.title} max={80} invalid={invalid === "why.title"} disabled={!canEdit} onChange={(event) => setSection("why")("title")(event.target.value)} />
            <Field label="Introduction" value={form.why.intro} max={200} invalid={invalid === "why.intro"} disabled={!canEdit} onChange={(event) => setSection("why")("intro")(event.target.value)} />
          </div>
          <RowList label="Highlights" hint="Each shows an illustration and two short lines." items={form.why.items} max={6} disabled={!canEdit} onChange={setSection("why")("items")} addLabel="Add highlight"
            blank={() => ({ art: "star", line1: "", line2: "" })}
            render={(item, update, index) => (
              <div className={styles.threeCol}>
                <label className={styles.field}>Illustration
                  <span className={styles.artSelect}>
                    <ReferenceArt name={item.art} />
                    <select value={item.art} disabled={!canEdit} onChange={(event) => update({ art: event.target.value })}>
                      {WHY_ART.map((name) => <option key={name} value={name}>{WHY_ART_LABELS[name] || name}</option>)}
                    </select>
                  </span>
                </label>
                <Field label="First line" value={item.line1} max={30} invalid={invalid === `why.items.${index}.line1`} disabled={!canEdit} placeholder="Real-world" onChange={(event) => update({ line1: event.target.value })} />
                <Field label="Second line" value={item.line2} max={30} disabled={!canEdit} placeholder="projects" onChange={(event) => update({ line2: event.target.value })} />
              </div>
            )} />
        </Panel>
      ) : tab === "prerequisites" ? (
        <Panel className={styles.form}>
          <p className={styles.groupHint}>General requirements for every role, shown on the overview page. Each role’s own page lists its specific requirements (edit those in the role). Leave the list empty to hide the section.</p>
          <div className={styles.twoCol}>
            <Field label="Label above the title" value={form.prerequisites.eyebrow} max={60} invalid={invalid === "prerequisites.eyebrow"} disabled={!canEdit} onChange={(event) => setSection("prerequisites")("eyebrow")(event.target.value)} />
            <Field label="Section title" value={form.prerequisites.title} max={100} invalid={invalid === "prerequisites.title"} disabled={!canEdit} onChange={(event) => setSection("prerequisites")("title")(event.target.value)} />
          </div>
          <Field label="Introduction" multiline rows={2} value={form.prerequisites.intro} max={300} invalid={invalid === "prerequisites.intro"} disabled={!canEdit} onChange={(event) => setSection("prerequisites")("intro")(event.target.value)} />
          <RowList label="Essential requirements" items={form.prerequisites.items} max={12} disabled={!canEdit} onChange={setSection("prerequisites")("items")} addLabel="Add requirement"
            blank={() => ({ icon: "rocket", title: "", text: "" })}
            render={(item, update, index) => (
              <div className={styles.threeCol}>
                <label className={styles.field}>Icon
                  <select value={item.icon} disabled={!canEdit} onChange={(event) => update({ icon: event.target.value })}>
                    {PREREQUISITE_ICONS.map((icon) => <option key={icon} value={icon}>{ICON_LABELS[icon] || icon}</option>)}
                  </select>
                </label>
                <Field label="Title" value={item.title} max={80} invalid={invalid === `prerequisites.items.${index}.title`} disabled={!canEdit} onChange={(event) => update({ title: event.target.value })} />
                <Field label="Details" value={item.text} max={240} disabled={!canEdit} onChange={(event) => update({ text: event.target.value })} />
              </div>
            )} />
        </Panel>
      ) : (
        <Panel className={styles.form}>
          <Field label="Contact email" type="email" value={form.contactEmail} max={120} invalid={invalid === "contactEmail"} disabled={!canEdit} onChange={(event) => { setForm((current) => ({ ...current, contactEmail: event.target.value })); setProblem(null); }} hint="Shown beside the FAQ (“Still have a question?”) and in the message after applications close." />
          <div className={styles.automaticList}>
            <h3 className={styles.groupTitle}><Lock size={14} className={styles.inlineIcon} /> Answered automatically</h3>
            <p className={styles.groupHint}>These stay up to date from the live settings and roles, so they can’t be edited here.</p>
            <ul>{AUTOMATIC_QUESTIONS.map((question) => <li key={question}>{question}</li>)}</ul>
          </div>
          <RowList label="General questions" hint="Questions that came with the page keep their place among the automatic ones; questions you add appear at the end, in this order. Line breaks in answers are kept." items={form.faq.items} max={30} disabled={!canEdit} onChange={setSection("faq")("items")} addLabel="Add question"
            blank={() => ({ id: "", question: "", answer: "" })}
            render={(item, update, index) => (
              <>
                <Field label="Question" value={item.question} max={200} invalid={invalid === `faq.items.${index}.question`} disabled={!canEdit} onChange={(event) => update({ question: event.target.value })} />
                <Field label="Answer" multiline rows={4} value={item.answer} max={2000} invalid={invalid === `faq.items.${index}.answer`} disabled={!canEdit} onChange={(event) => update({ answer: event.target.value })} />
              </>
            )} />
        </Panel>
      )}
      {canEdit && unpublished && (
        <div className={styles.sideActions}>
          <Button variant="ghost" onClick={() => (dirty && !page.hasUnpublishedChanges ? adopt({ version: base.version, draft: base.draft }) : void discard())} disabled={busy}><Undo2 size={16} /> Discard unpublished changes</Button>
        </div>
      )}
      {publishing && <PublishCareers page={page} version={base.version} onClose={() => setPublishing(false)} onPublished={(saved) => { adopt(saved); void refresh(); }} />}
    </>
  );
}

function HeroFields({ hero, set, disabled, invalid, media, onMedia }) {
  const [picking, setPicking] = useState(false);
  const ref = hero.imageId ? media?.[hero.imageId] : null;
  const image = ref ? mediaImage(ref) : null;
  return (
    <Panel className={styles.form}>
      <p className={styles.groupHint}>The first thing visitors see. The duration beside the work mode and schedule fills in automatically. Leave a line empty to hide it.</p>
      <div className={styles.threeCol}>
        <Field label="Label above the title" value={hero.eyebrow} max={60} invalid={invalid === "hero.eyebrow"} disabled={disabled} onChange={(event) => set("eyebrow")(event.target.value)} />
        <Field label="Title" value={hero.title} max={60} invalid={invalid === "hero.title"} disabled={disabled} onChange={(event) => set("title")(event.target.value)} />
        <Field label="Highlighted word" value={hero.titleAccent} max={40} invalid={invalid === "hero.titleAccent"} disabled={disabled} onChange={(event) => set("titleAccent")(event.target.value)} hint="Shown in colour after the title." />
      </div>
      <Field label="Tagline" value={hero.tagline} max={80} invalid={invalid === "hero.tagline"} disabled={disabled} onChange={(event) => set("tagline")(event.target.value)} />
      <Field label="Description" multiline rows={3} value={hero.description} max={400} invalid={invalid === "hero.description"} disabled={disabled} onChange={(event) => set("description")(event.target.value)} hint="“Olentra Technologies” is shown in bold wherever it appears." />
      <div className={styles.twoCol}>
        <Field label="Work mode" value={hero.workMode} max={60} invalid={invalid === "hero.workMode"} disabled={disabled} placeholder="100% remote" onChange={(event) => set("workMode")(event.target.value)} />
        <Field label="Schedule" value={hero.schedule} max={60} invalid={invalid === "hero.schedule"} disabled={disabled} placeholder="Part-time/full-time" onChange={(event) => set("schedule")(event.target.value)} />
      </div>
      <div className={styles.field}>
        Picture <small>(optional, replaces the illustration)</small>
        <div className={styles.coverRow}>
          {/* eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service */}
          {image ? <img className={styles.thumb} src={image.src} srcSet={image.srcSet} sizes="180px" alt="" /> : <span className={styles.heroArtThumb}><ReferenceArt name="hero" /></span>}
          <Button variant="secondary" onClick={() => setPicking(true)} disabled={disabled}>{hero.imageId ? "Change picture" : "Choose a picture"}</Button>
          {hero.imageId && <Button variant="ghost" onClick={() => { set("imageId")(""); set("imageAlt")(""); }} disabled={disabled}>Use the illustration</Button>}
        </div>
        <small>A wide photo works best. Photos of people need their consent recorded in the media library before you publish.</small>
      </div>
      {hero.imageId && (
        <Field label="Picture description" value={hero.imageAlt} max={200} invalid={invalid === "hero.imageAlt"} disabled={disabled} onChange={(event) => set("imageAlt")(event.target.value)} hint="Read out by screen readers. Starts as the image’s library description." />
      )}
      {picking && (
        <MediaPicker title="Choose a picture for the top of the careers page" description="Images stay private until the careers page is published with them." selectedId={hero.imageId} onClose={() => setPicking(false)}
          onPick={(item) => { onMedia({ [item.id]: item }); set("imageId")(item.id); if (!hero.imageAlt || hero.imageId !== item.id) set("imageAlt")(item.alt); setPicking(false); }} />
      )}
    </Panel>
  );
}

function PublishCareers({ page, version, onClose, onPublished }) {
  const { commands, notify } = useDashboard();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function publish(event) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const result = await commands.programCommand("program.careers.publish", { expectedVersion: version, note: note.trim() });
      if (!result.ok) { setError(result.error || "Couldn’t publish."); return; }
      notify(`Revision ${result.data.publishedRevision} of the careers page is live.`);
      onPublished(result.data);
      onClose();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title="Publish careers page changes" description={`The careers page will show these changes as revision ${page.publishedRevision + 1} within about a minute. You can copy an older revision back at any time.`}>
      <form className={styles.form} onSubmit={(event) => void publish(event)}>
        <label className={styles.field}>What changed <small>(optional, kept in the history)</small>
          <input value={note} maxLength={500} placeholder="e.g. New hero photo" onChange={(event) => setNote(event.target.value)} />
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
