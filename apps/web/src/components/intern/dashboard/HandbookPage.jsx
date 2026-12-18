"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Archive, ArrowDownToLine, ArrowLeft, BellRing, BookOpen, Copy, Eye, FileUp, Lock, PenLine, Plus, RotateCcw, Send, Trash2, Users } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, Modal, PageHeader, Panel, SearchBox, StatCards, StatusBadge, Tabs, exportCsv } from "./DashboardUI";
import { DELIVERY_HELP, DELIVERY_LABELS, DELIVERY_ORDER, DeliveryBadge } from "./DeliveryStatus";
import { ScheduleBadge, ScheduleBanner, ScheduleEntry, useScheduleView, useScope } from "./ScheduleSplit";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import { ALL_BATCHES, scopeParams } from "@/lib/intern/batch-scope.mjs";
import { useBatchScope } from "./BatchScope";
import HandbookContent, { handbookOutline } from "../HandbookContent";
import common from "./pages.module.css";
import offerStyles from "./offers.module.css";
import styles from "./handbook.module.css";

const MAX_BODY = 100_000;
const TRACK_STATUSES = ["Not opened", "Opened", "Read", "Needs re-acknowledging", "Acknowledged"];
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const errorText = (result, fallback) => (typeof result.error === "string" ? result.error : fallback);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function audienceLabel(audience) {
  const batches = audience?.batches?.length ? audience.batches.join(", ") : "All batches";
  const schedules = audience?.schedules?.length ? audience.schedules.map(scheduleLabel).join(" & ") : "Full-time & Part-time";
  const roles = audience?.programIds?.length ? ` · ${audience.programIds.length === 1 ? "1 role" : `${audience.programIds.length} roles`}` : "";
  return `${batches} · ${schedules}${roles}`;
}
const statusText = (item) => (item.status === "Published" ? `Published v${item.version}` : item.status);
const ruleText = (item) => (!item.requireAck ? "Information only" : item.lockWork ? "Must sign before work" : "Must acknowledge");

const otherSchedule = (schedule) => (schedule === "full_time" ? "part_time" : "full_time");

/**
 * Intern handbooks, worked on as Full-time or Part-time (or All), chosen first like Offers and
 * Assignments. Each schedule can have its own version: write, aim at batches, publish, track.
 */
export default function HandbookPage() {
  const { account } = useDashboard();
  const [view, chooseView] = useScheduleView();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  if (!isAdmin) return <div className={common.page}><PageHeader title="Handbook" description="Only admins can manage the intern handbook." /></div>;
  if (!view) {
    return (
      <div className={common.page}>
        <ScheduleEntry
          title="Intern handbook"
          description="Choose whose handbook to work on. Full-time and Part-time interns can each have their own version, published, emailed and tracked on its own."
          noun="handbooks"
          method="handbook.list"
          totalOf={(data) => data?.total}
          details={(data) => [["published", data.published], ["signatures", data.acknowledged]]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <HandbookWorkspace key={view} view={view} chooseView={chooseView} />;
}

/** Sets or clears one address-bar parameter, keeping the rest (?schedule=…), the way Next syncs it. */
function setParam(name, value) {
  const params = new URLSearchParams(window.location.search);
  if (value) params.set(name, value); else params.delete(name);
  const text = params.toString(), next = `${window.location.pathname}${text ? `?${text}` : ""}`;
  if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
}

function HandbookWorkspace({ view, chooseView }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  // The open handbook (or "new") lives in the address bar, so refresh and shared links keep it.
  const searchParams = useSearchParams();
  const [openId, setOpenIdState] = useState(() => (searchParams.get("handbook") || "").slice(0, 120) || null);
  const setOpenId = (next) => { setOpenIdState(next); setParam("handbook", next); if (!next) setParam("tab", null); };
  const list = useInternQuery("handbook.list", { ...scoped, includeTemplate: openId === "new" });
  if (openId) {
    return <HandbookDetail key={openId} id={openId === "new" ? null : openId} view={view} list={list} onBack={() => { setOpenId(null); void list.refresh(); }} onCreated={(id) => { setOpenId(id); void list.refresh(); }} onOpen={(id) => { setOpenId(id); void list.refresh(); }} />;
  }
  const items = list.data?.items || [];
  const full = list.data && list.data.count >= list.data.limit;
  const group = view === "all" ? "" : `${scheduleLabel(view)} `;
  return (
    <div className={common.page}>
      <ScheduleBanner view={view} noun="handbooks" onChoose={chooseView} />
      <PageHeader title={`${group}Intern handbook`} description={`What every ${view === "all" ? "" : `${scheduleLabel(view).toLowerCase()} `}intern reads and acknowledges before they start. Aim each handbook at batches, publish versions, and see who has signed.`}>
        <Button onClick={() => setOpenId("new")} disabled={!list.data || full} title={full ? "You’ve reached the handbook limit. Archive or delete one first." : undefined}><Plus size={16} /> New handbook</Button>
      </PageHeader>
      <QueryStatus query={list} label="handbooks" compact />
      {list.data && !items.length ? (
        <Panel className={styles.empty}>
          <BookOpen size={34} />
          <h2>No {group.toLowerCase()}handbook yet</h2>
          <p>Create the {group}Intern Handbook: paste it in Markdown, choose who it’s for, preview it and publish. Interns see it highlighted across their portal and acknowledge it with their name before they start. To start from an existing handbook, open it and use “Make a separate version”.</p>
          <Button onClick={() => setOpenId("new")}><Plus size={16} /> Create the handbook</Button>
        </Panel>
      ) : (
        <div className={styles.cards}>
          {items.map((item) => <HandbookCard key={item.id} item={item} onOpen={() => setOpenId(item.id)} />)}
        </div>
      )}
    </div>
  );
}

function HandbookCard({ item, onOpen }) {
  const percent = item.audienceCount ? Math.round((item.acknowledgedCount / item.audienceCount) * 100) : 0;
  return (
    <button type="button" className={styles.card} onClick={onOpen} data-status={item.status}>
      <span className={styles.cardTop}>
        <BookOpen size={18} />
        <StatusBadge status={statusText(item)} />
        {item.hasDraftChanges && item.version > 0 && <span className={styles.chip} data-tone="warning">Unpublished changes</span>}
      </span>
      <strong className={styles.cardTitle}>{item.title}</strong>
      {item.summary && <span className={styles.cardSummary}>{item.summary}</span>}
      <span className={styles.chips}>
        <span className={styles.chip}><Users size={12} /> {audienceLabel(item.audience)}</span>
        <span className={styles.chip}>{item.lockWork && <Lock size={12} />} {ruleText(item)}</span>
      </span>
      {item.status === "Published" && item.requireAck ? (
        <span className={styles.coverage}>
          <span className={styles.bar} aria-hidden="true"><span style={{ width: `${percent}%` }} /></span>
          <small><strong>{item.acknowledgedCount}</strong> of {plural(item.audienceCount, "intern")} acknowledged</small>
        </span>
      ) : (
        <small className={styles.muted}>{item.status === "Published" ? `${plural(item.audienceCount, "intern")} can read it` : item.publishedAt ? `Last published ${when(item.publishedAt)}` : "Not published yet"}</small>
      )}
    </button>
  );
}

function HandbookDetail({ id, view, list, onBack, onCreated, onOpen }) {
  const { batch: topBatch } = useBatchScope();
  const { commands, notify } = useDashboard();
  const query = useInternQuery("handbook.get", { id }, { enabled: Boolean(id) });
  const searchParams = useSearchParams();
  const [tab, setTabState] = useState(() => (id && ["tracking", "versions"].includes(searchParams.get("tab")) ? searchParams.get("tab") : "editor"));
  const setTab = (next) => { setTabState(next); setParam("tab", next === "editor" ? null : next); };
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const handbook = query.data?.handbook;
  const summary = list.data?.items?.find((item) => item.id === id);
  const versions = query.data?.versions || [];
  const related = query.data?.related || [];
  const schedules = handbook?.audience?.schedules || [];
  // Which schedule a separate version would be for: the other one, or (when shared) the one not being viewed.
  const target = schedules.length === 1 ? otherSchedule(schedules[0]) : view === "part_time" ? "full_time" : "part_time";
  const keep = otherSchedule(target);
  const existingVersion = related.find((entry) => entry.schedules?.length === 1 && entry.schedules[0] === target);

  async function refreshAll() { await Promise.all([query.refresh(), list.refresh()]); }
  async function makeVersion() {
    if (existingVersion) { onOpen(existingVersion.id); return; }
    const message = schedules.length
      ? `Make a ${scheduleLabel(target)} version? A copy with the same text, batches and rules is created as a ${scheduleLabel(target)} draft for you to adjust. Nothing is published or emailed.`
      : handbook.status === "Published"
        ? `Make a separate ${scheduleLabel(target)} version? A copy is created as a ${scheduleLabel(target)} draft. ${scheduleLabel(target)} interns keep this handbook until you publish their version; then this one becomes ${scheduleLabel(keep)} only. Nothing is emailed now.`
        : `Split into ${scheduleLabel(keep)} and ${scheduleLabel(target)} versions? This handbook becomes the ${scheduleLabel(keep)} version, and a copy with the same text, batches and rules is created as the ${scheduleLabel(target)} draft. Nothing is published or emailed.`;
    if (!window.confirm(message)) return;
    setBusy(true);
    try {
      const result = await commands.duplicateHandbook(id, target);
      if (!result.ok) { notify(errorText(result, "Couldn’t make the separate version.")); return; }
      notify(result.data.existed ? `Opening the ${scheduleLabel(target)} version.` : `${scheduleLabel(target)} version created as a draft. Adjust its text, then publish it.${result.data.originalNarrowed ? ` This handbook is now ${scheduleLabel(keep)} only.` : ""}`);
      onOpen(result.data.id);
    } finally { setBusy(false); }
  }
  async function lifecycle(action) {
    const prompts = {
      archive: "Archive this handbook? Interns stop seeing it and it no longer locks their work. Every acknowledgement is kept, and you can restore it later.",
      restore: "Restore this handbook? Interns it’s aimed at will see it again, and anyone who hasn’t acknowledged it is asked to.",
      delete: "Delete this draft? It has never been published, so no intern has seen it. This can’t be undone.",
    };
    if (!window.confirm(prompts[action])) return;
    setBusy(true);
    try {
      const run = { archive: commands.archiveHandbook, restore: commands.restoreHandbook, delete: commands.deleteHandbook }[action];
      const result = await run(id);
      if (!result.ok) { notify(errorText(result, "Couldn’t update the handbook.")); return; }
      notify({ archive: "Handbook archived.", restore: "Handbook restored.", delete: "Draft deleted." }[action]);
      if (action === "delete") onBack();
      else await refreshAll();
    } finally { setBusy(false); }
  }

  const tabs = [
    { id: "editor", label: "Content & settings" },
    { id: "tracking", label: "Who has read it", count: summary?.status === "Published" && summary.requireAck ? summary.acknowledgedCount : undefined },
    { id: "versions", label: "Version history", count: versions.length },
  ];
  const description = !id ? "Paste or write the handbook, choose who it’s for, then save a draft. Nothing is visible to interns until you publish."
    : handbook ? `${statusText(handbook)} · ${audienceLabel(handbook.audience)} · ${ruleText(handbook)}${handbook.publishedAt ? ` · last published ${when(handbook.publishedAt)}` : ""}` : "";
  return (
    <div className={common.page}>
      <button type="button" className={styles.back} onClick={onBack}><ArrowLeft size={15} /> All handbooks</button>
      <PageHeader title={id ? handbook?.title || "Handbook" : "New handbook"} description={description}>
        {handbook && handbook.status !== "Archived" && (
          <Button variant="secondary" onClick={() => void makeVersion()} disabled={busy} title={existingVersion ? `Open the ${scheduleLabel(target)} version of this handbook` : `Copy this handbook into a separate ${scheduleLabel(target)} version you can change on its own`}>
            <Copy size={16} /> {existingVersion ? `Open ${scheduleLabel(target)} version` : `Make a separate ${scheduleLabel(target)} version`}
          </Button>
        )}
        {handbook && (handbook.status === "Archived"
          ? <Button variant="secondary" onClick={() => void lifecycle("restore")} disabled={busy}><RotateCcw size={16} /> Restore</Button>
          : <Button variant="secondary" onClick={() => void lifecycle("archive")} disabled={busy}><Archive size={16} /> Archive</Button>)}
        {handbook && !handbook.version && <Button variant="ghost" onClick={() => void lifecycle("delete")} disabled={busy}><Trash2 size={16} /> Delete draft</Button>}
      </PageHeader>
      {id && <Tabs items={tabs} value={tab} onChange={setTab} label="Handbook sections" />}
      {id && <QueryStatus query={query} label="handbook" />}
      {handbook?.status === "Archived" && <p className={styles.notice} data-tone="warning">Archived: interns can’t see this handbook and it doesn’t lock their work. Restore it to use it again.</p>}
      {(!id || handbook) && tab === "editor" && (
        <HandbookEditor
          key={handbook?.id || "new"}
          handbook={handbook}
          template={list.data?.projectHandoverTemplate}
          defaultSchedule={view === "full_time" || view === "part_time" ? view : "all"}
          defaultBatch={topBatch === ALL_BATCHES ? "" : topBatch}
          batches={list.data?.batches || []}
          audienceCount={summary?.audienceCount}
          onSaved={async (saved) => { if (!id) onCreated(saved.id); else await refreshAll(); }}
          onPublish={() => setPublishing(true)}
        />
      )}
      {publishing && handbook && <PublishDialog handbook={handbook} audienceCount={summary?.audienceCount} onClose={() => setPublishing(false)} onPublished={refreshAll} />}
      {handbook && tab === "tracking" && <HandbookTracking handbook={handbook} view={view} />}
      {handbook && tab === "versions" && <HandbookVersions id={handbook.id} versions={versions} />}
    </div>
  );
}

/** Title, audience, rules and the Markdown text, with a preview that matches the portal exactly. */
/** What the server stores, so "unsaved changes" ignores spacing and batch order. */
const normalized = (form) => JSON.stringify({ ...form, title: form.title.trim(), summary: form.summary.trim(), batches: [...form.batches].sort(), programIds: [...form.programIds].sort() });

function HandbookEditor({ handbook, template, defaultSchedule = "all", defaultBatch = "", batches, audienceCount, onSaved, onPublish }) {
  const { commands, notify, data } = useDashboard();
  // Roles a handbook can be aimed at (drafts have no interns yet).
  const roles = (data?.programs || []).filter((program) => program.status !== "draft");
  const initial = useMemo(() => ({
    title: handbook?.title || "Olentra Intern Handbook",
    summary: handbook?.summary || "",
    body: handbook?.body || "",
    // A new handbook starts aimed at the batch picked in the top bar (Batch → schedule → role).
    batches: handbook ? handbook.audience?.batches || [] : defaultBatch ? [defaultBatch] : [],
    programIds: handbook?.audience?.programIds || [],
    schedule: handbook ? (handbook.audience?.schedules?.length === 1 ? handbook.audience.schedules[0] : "all") : defaultSchedule,
    requireAck: handbook ? handbook.requireAck : true,
    lockWork: handbook ? handbook.lockWork : true,
  }), [handbook, defaultSchedule, defaultBatch]);
  const [form, setForm] = useState(initial);
  const [mode, setMode] = useState(handbook?.body ? "preview" : "write");
  const [busy, setBusy] = useState(false);
  const dirty = normalized(form) !== normalized(initial);
  const set = (field) => (value) => setForm((current) => ({ ...current, [field]: value, ...(field === "requireAck" && !value ? { lockWork: false } : {}) }));
  const outline = useMemo(() => handbookOutline(form.body, form.title), [form.body, form.title]);
  const archived = handbook?.status === "Archived";
  const unknownBatches = form.batches.filter((name) => !batches.some((batch) => batch.name === name));

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function toggleRole(id) {
    setForm((current) => ({ ...current, programIds: current.programIds.includes(id) ? current.programIds.filter((value) => value !== id) : [...current.programIds, id] }));
  }
  function toggleBatch(name) {
    setForm((current) => ({ ...current, batches: current.batches.includes(name) ? current.batches.filter((value) => value !== name) : [...current.batches, name] }));
  }
  async function importFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const text = await file.text();
    if (text.length > MAX_BODY) { notify("That file is longer than 100,000 characters."); return; }
    if (form.body.trim() && !window.confirm(`Replace the current text with “${file.name}”?`)) return;
    setForm((current) => ({ ...current, body: text.replace(/\r\n?/g, "\n") }));
    setMode("preview");
    notify(`Imported ${file.name}. Check the preview, then save.`);
  }
  async function save({ quiet = false } = {}) {
    setBusy(true);
    try {
      const result = await commands.saveHandbook({
        ...(handbook ? { id: handbook.id } : {}),
        title: form.title, summary: form.summary, body: form.body,
        audience: { batches: form.batches, schedules: form.schedule === "all" ? [] : [form.schedule], programIds: form.programIds },
        requireAck: form.requireAck, lockWork: form.lockWork,
      });
      if (!result.ok) { notify(errorText(result, "Couldn’t save the handbook.")); return null; }
      if (!quiet) notify(handbook?.version ? "Saved. Audience and rules apply now; publish to update the text interns read." : "Draft saved. Interns can’t see it until you publish.");
      await onSaved(result.data);
      return result.data;
    } finally { setBusy(false); }
  }
  async function openPublish() {
    // Publishing always publishes what's saved, so save first.
    if (dirty && !(await save({ quiet: true }))) return;
    onPublish();
  }
  const canSave = Boolean(form.title.trim()) && !busy && !archived;
  const canPublish = Boolean(handbook) && Boolean(form.body.trim()) && !busy && !archived;

  return (
    <div className={styles.editorLayout}>
      <Panel className={styles.editorMain}>
        {!handbook && template && !dirty && (
          <Button variant="secondary" disabled={busy} onClick={() => {
            setForm(current => ({ ...current, title: template.title, summary: template.summary, body: template.body, lockWork: false }));
            setMode("preview");
          }}>
            <BookOpen size={16} /> Use project handover template
          </Button>
        )}
        <div className={styles.fieldRow}>
          <label className={styles.field}>Title
            <input value={form.title} maxLength={160} onChange={(event) => set("title")(event.target.value)} disabled={archived} />
          </label>
          <label className={styles.field}>One-line summary <small>(optional, shown above the handbook)</small>
            <input value={form.summary} maxLength={300} placeholder="Everything you need to know before you start at Olentra." onChange={(event) => set("summary")(event.target.value)} disabled={archived} />
          </label>
        </div>
        <div className={styles.writeBar}>
          <div className={styles.modeTabs} role="tablist" aria-label="Editor mode">
            <button type="button" role="tab" aria-selected={mode === "write"} onClick={() => setMode("write")}><PenLine size={14} /> Write</button>
            <button type="button" role="tab" aria-selected={mode === "preview"} onClick={() => setMode("preview")}><Eye size={14} /> Preview as intern</button>
          </div>
          <label className={styles.import} title="Import a Markdown (.md) or text file, for example one exported from Google Docs, Notion or Claude Docs">
            <FileUp size={14} /> Import .md
            <input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" onChange={(event) => void importFile(event)} disabled={archived} />
          </label>
          <small className={styles.counter} data-over={form.body.length > MAX_BODY}>{form.body.length.toLocaleString()} / 100,000</small>
        </div>
        {mode === "write" ? (
          <>
            <textarea className={styles.bodyInput} value={form.body} rows={26} maxLength={MAX_BODY} spellCheck onChange={(event) => set("body")(event.target.value)} disabled={archived}
              placeholder={"Paste your handbook here. Markdown works:\n\n# Olentra Intern Handbook\n\n## 1. About the program\nWhat the internship is and how it runs…\n\n## 2. Code of conduct\n- Be respectful…\n\n| Day | What happens |\n| --- | --- |\n| Day 1 | Assignment |"} />
            <small className={styles.hint}>Markdown: <code>##</code> headings become the contents list, <code>**bold**</code>, <code>- lists</code>, <code>| tables |</code>, <code>&gt; callouts</code> and links. To bring in a Claude Doc or Google Doc, export it as Markdown and paste or import it.</small>
          </>
        ) : (
          <div className={styles.preview}>
            {form.body.trim() ? (
              <>
                <h1 className={styles.previewTitle}>{form.title || "Untitled handbook"}</h1>
                {form.summary && <p className={styles.previewSummary}>{form.summary}</p>}
                {outline.length > 1 && (
                  <nav className={styles.previewToc} aria-label="Contents">
                    <strong>Contents</strong>
                    <ol>{outline.map((entry) => <li key={`${entry.id}-${entry.text}`}>{entry.text}</li>)}</ol>
                  </nav>
                )}
                <HandbookContent body={form.body} title={form.title} />
                {form.requireAck && <p className={styles.previewAck}>At the end, interns tick “I have read and understood…” and type their full name to acknowledge it.</p>}
              </>
            ) : <p className={styles.muted}>Nothing to preview yet. Write or paste the handbook first.</p>}
          </div>
        )}
      </Panel>
      <div className={styles.editorSide}>
        <Panel>
          <h2 className={styles.sideTitle}>Who it’s for</h2>
          <p className={styles.hint}>Interns from offer acceptance onward: onboarding, active, instant and direct interns. Completed interns can still read it.</p>
          <fieldset className={styles.group} disabled={archived}>
            <legend>Batches</legend>
            <div className={styles.toggleChips}>
              <button type="button" aria-pressed={!form.batches.length} onClick={() => set("batches")([])}>All batches</button>
              {batches.map((batch) => (
                <button type="button" key={batch.name} aria-pressed={form.batches.includes(batch.name)} onClick={() => toggleBatch(batch.name)}>{batch.name} <small>{batch.members}</small></button>
              ))}
              {unknownBatches.map((name) => <button type="button" key={name} aria-pressed onClick={() => toggleBatch(name)}>{name} <small>0</small></button>)}
            </div>
          </fieldset>
          <fieldset className={styles.group} disabled={archived}>
            <legend>Schedule</legend>
            <div className={styles.toggleChips} role="radiogroup">
              {[["all", "Full-time & Part-time"], ["full_time", "Full-time only"], ["part_time", "Part-time only"]].map(([value, label]) => (
                <button type="button" key={value} role="radio" aria-checked={form.schedule === value} aria-pressed={form.schedule === value} onClick={() => set("schedule")(value)}>{label}</button>
              ))}
            </div>
          </fieldset>
          {(roles.length > 1 || form.programIds.length > 0) && (
            <fieldset className={styles.group} disabled={archived}>
              <legend>Internship roles</legend>
              <div className={styles.toggleChips}>
                <button type="button" aria-pressed={!form.programIds.length} onClick={() => set("programIds")([])}>All roles</button>
                {roles.map((role) => (
                  <button type="button" key={role.id} aria-pressed={form.programIds.includes(role.id)} onClick={() => toggleRole(role.id)}>{role.name}</button>
                ))}
              </div>
            </fieldset>
          )}
          {handbook && audienceCount != null && <p className={styles.audienceNote}><Users size={14} /> {plural(audienceCount, "intern")} {handbook.status === "Published" ? "in this audience now" : "match the saved audience"}</p>}
        </Panel>
        <Panel>
          <h2 className={styles.sideTitle}>Rules</h2>
          <label className={styles.switchRow}>
            <input type="checkbox" checked={form.requireAck} onChange={(event) => set("requireAck")(event.target.checked)} disabled={archived} />
            <span><strong>Interns must acknowledge it</strong><small>They read to the end, tick “I have read and understood” and type their full name. Each signature is recorded with its version and time.</small></span>
          </label>
          <label className={styles.switchRow} data-disabled={!form.requireAck}>
            <input type="checkbox" checked={form.lockWork} onChange={(event) => set("lockWork")(event.target.checked)} disabled={archived || !form.requireAck} />
            <span><strong>Lock work until acknowledged</strong><small>Onboarding submission and project tasks wait until they sign. Reading is never blocked.</small></span>
          </label>
        </Panel>
        <Panel className={styles.actionsPanel}>
          {handbook?.version > 0 && <p className={styles.hint}>Title, summary, audience and rules apply as soon as you save. Changes to the text reach interns when you publish a new version.</p>}
          {handbook?.hasDraftChanges && handbook.version > 0 && !dirty && <p className={styles.notice} data-tone="warning">Saved text changes aren’t published yet.</p>}
          <Button variant="secondary" onClick={() => void save()} disabled={!canSave || !dirty}>{busy ? "Saving…" : dirty ? (handbook ? "Save changes" : "Save draft") : "Saved"}</Button>
          <Button onClick={() => void openPublish()} disabled={!canPublish} title={!handbook ? "Save the draft first" : undefined}>
            <Send size={15} /> {handbook?.version ? "Publish a new version…" : "Publish…"}
          </Button>
        </Panel>
      </div>
    </div>
  );
}

function PublishDialog({ handbook, audienceCount, onClose, onPublished }) {
  const { commands, notify } = useDashboard();
  const first = !handbook.version;
  // With no new text, the only reason to publish is to ask everyone to acknowledge it again.
  const unchanged = !first && !handbook.hasDraftChanges;
  const [important, setImportant] = useState(first || unchanged);
  const [changeNote, setChangeNote] = useState(first ? "First version." : "");
  const [busy, setBusy] = useState(false);
  const next = handbook.version + 1;
  const asks = handbook.requireAck && important;
  async function publish() {
    setBusy(true);
    try {
      const result = await commands.publishHandbook({ id: handbook.id, important, changeNote });
      if (!result.ok) { notify(errorText(result, "Couldn’t publish the handbook.")); return; }
      const { version, invited = 0, narrowedOriginal } = result.data || {};
      const mine = handbook.audience?.schedules?.length === 1 ? handbook.audience.schedules[0] : null;
      notify(`Version ${version} is live.${invited ? ` Emailing ${plural(invited, "intern")} now; watch the bar at the top.` : asks ? "" : " No emails sent."}${narrowedOriginal && mine ? ` The shared handbook is now ${scheduleLabel(otherSchedule(mine))} only.` : ""}`);
      await onPublished();
      onClose();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={first ? "Publish the handbook" : `Publish version ${next}`} description={first ? "Version 1 goes live now." : "The text you saved becomes the version interns read."} className={styles.publishModal}>
      {!first && (
        <div className={styles.choice} role="radiogroup" aria-label="Kind of change">
          <button type="button" role="radio" aria-checked={!important} data-on={!important} onClick={() => setImportant(false)} disabled={unchanged}>
            <strong>Minor fix</strong>
            <small>{unchanged ? `The text hasn’t changed since version ${handbook.version}, so there’s nothing to fix.` : "Typos, wording, formatting. Existing acknowledgements stay valid and no one is emailed."}</small>
          </button>
          <button type="button" role="radio" aria-checked={important} data-on={important} onClick={() => setImportant(true)}>
            <strong>Important change</strong>
            <small>{handbook.requireAck ? `Everyone must read and acknowledge it again and is emailed.${handbook.lockWork ? " Their work locks until they do." : ""}` : "Recorded as an important version. This handbook is information only, so nobody is emailed."}</small>
          </button>
        </div>
      )}
      <label className={styles.field}>What changed {important && !first ? <small>(interns see this when asked to acknowledge again)</small> : <small>(optional)</small>}
        <textarea rows={3} maxLength={1000} value={changeNote} onChange={(event) => setChangeNote(event.target.value)} placeholder="For example: added the leave policy and updated working hours." />
      </label>
      <ul className={styles.publishSummary}>
        <li><Users size={14} /> For {audienceLabel(handbook.audience)}{audienceCount != null ? ` (${plural(audienceCount, "intern")} now)` : ""}</li>
        {asks ? <li><BellRing size={14} /> Each of them gets the “Intern handbook” email and an in-app notification. Interns who join later are emailed automatically within the hour.</li> : <li><BellRing size={14} /> No emails for this version.</li>}
        {asks && handbook.lockWork && <li><Lock size={14} /> Their onboarding submission and tasks wait until they sign.</li>}
      </ul>
      <div className={offerStyles.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void publish()} disabled={busy}><Send size={15} /> {busy ? "Publishing…" : `Publish version ${next}`}</Button>
      </div>
    </Modal>
  );
}

const SCHEDULE_FILTERS = [["all", "Full-time & Part-time"], ["full_time", "Full-time"], ["part_time", "Part-time"]];

/** Everyone the handbook is aimed at, where they stand, and reminders. */
function HandbookTracking({ handbook, view = "all" }) {
  const { batch } = useBatchScope();
  const [schedule, setSchedule] = useState(view === "full_time" || view === "part_time" ? view : "all");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const term = useInternSearch(search).trim().toLowerCase();
  // Only the top-bar batch's interns, like every intern list.
  const query = useInternQuery("handbook.tracking", { id: handbook.id, ...scopeParams({ batch, schedule }) });
  const data = query.data;
  const all = useMemo(() => data?.items || [], [data]);
  // "to_sign" is the "Still to sign" card: interns who must acknowledge and haven't yet.
  const items = useMemo(() => all.filter((item) => (status === "all" || (status === "to_sign" ? !item.readOnly && item.status !== "Acknowledged" : item.status === status)) && (!term || `${item.name} ${item.email} ${item.batch}`.toLowerCase().includes(term))), [all, status, term]);
  const counts = data?.counts || {};
  const required = all.filter((item) => !item.readOnly);
  const signed = required.filter((item) => item.status === "Acknowledged").length;
  const inFlight = all.some((item) => ["queued", "retrying"].includes(item.delivery?.status) || ["queued", "retrying"].includes(item.reminderDelivery?.status));
  const { refresh } = query;
  useEffect(() => {
    if (!inFlight) return undefined;
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [inFlight, refresh]);
  const listRef = useRef(null);
  const card = (id) => ({ active: status === id, onSelect: () => setStatus(status === id ? "all" : id) });
  const tabs = [{ id: "all", label: "All", count: data?.total || 0 }, ...TRACK_STATUSES.map((value) => ({ id: value, label: value, count: counts[value] || 0 }))];

  function exportRows() {
    exportCsv(`olentra-handbook-${handbook.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`,
      ["Intern", "Email", "Batch", "Schedule", "Stage", "Status", "Emailed", "First opened", "Read to the end", "Acknowledged version", "Acknowledged at", "Signed as", "Last reminded"],
      items.map((item) => [item.name, item.email, item.batch, scheduleLabel(item.scheduleId) || item.scheduleId, item.stage, item.status, item.invitedAt || "", item.openedAt || "", item.readAt || "", item.acknowledgement?.version ?? "", item.acknowledgement?.at || "", item.acknowledgement?.name || "", item.remindedAt || ""]));
  }

  return (
    <>
      {handbook.status !== "Published" && <p className={styles.notice} data-tone="warning">{handbook.status === "Draft" ? "Not published yet: this is who will get it once you publish." : "Archived: interns can’t see it right now."}</p>}
      <StatCards scrollTo={listRef} items={[
        { id: "audience", label: "Interns it’s aimed at", value: data ? required.length : "—", icon: "users", tone: "blue", ...card("all") },
        { id: "signed", label: handbook.requireAck ? "Acknowledged" : "Read to the end", value: data ? (handbook.requireAck ? signed : counts.Read || 0) : "—", icon: "check", tone: "green", ...card(handbook.requireAck ? "Acknowledged" : "Read") },
        { id: "waiting", label: "Still to sign", value: data ? (handbook.requireAck ? required.length - signed : 0) : "—", icon: "clock", tone: "orange", ...(handbook.requireAck ? card("to_sign") : {}) },
        { id: "unopened", label: "Not opened yet", value: data ? counts["Not opened"] || 0 : "—", icon: "users", tone: "purple", ...card("Not opened") },
      ]} />
      <Panel ref={listRef} aria-busy={query.loading || query.refreshing}>
        <Tabs items={tabs} value={status} onChange={setStatus} label="Reading status" />
        <div className={common.toolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, email or batch…" />
          <div className={common.filters}>
            <select aria-label="Schedule" className={offerStyles.select} value={schedule} onChange={(event) => setSchedule(event.target.value)}>
              {SCHEDULE_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <RemindHandbook handbook={handbook} items={all} onSent={() => query.refresh()} />
            <Button variant="secondary" onClick={exportRows} disabled={!items.length}><ArrowDownToLine size={16} /> Export CSV</Button>
          </div>
        </div>
        <QueryStatus query={query} label="interns" />
        {data && !items.length ? (
          <EmptyState title={data.total ? "No one matches" : "No interns in this audience yet"} description={data.total ? "Try another status or search." : "Interns appear here once they accept an offer and match the handbook’s batches and schedule."} />
        ) : (
          <div className={common.tableWrap}>
            <table className={common.table}>
              <thead>
                <tr>
                  <th>Intern</th>
                  <th>Batch · stage</th>
                  <th>Status</th>
                  <th>Opened</th>
                  <th>Acknowledged</th>
                  <th>Email</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.applicationId}>
                    <td>
                      <Link className={common.personCell} href={`/intern/dashboard/applications/${item.applicationId}`}>
                        <Avatar person={{ name: item.name }} size={32} />
                        <span><strong>{item.name || "Intern"} <ScheduleBadge schedule={item.scheduleId} /></strong><small>{item.email}</small></span>
                      </Link>
                    </td>
                    <td><span className={styles.cellStack}><strong>{item.batch || "No batch"}</strong><small>{item.stage}</small></span></td>
                    <td><StatusBadge status={item.status} />{item.readOnly && <small className={styles.muted}>Not required (completed)</small>}</td>
                    <td><span className={styles.cellStack}>{item.openedAt ? <>{when(item.openedAt)}{item.readAt && <small>Read to the end {when(item.readAt)}</small>}</> : <span className={styles.muted}>Not yet</span>}</span></td>
                    <td>
                      {item.acknowledgement ? (
                        <span className={styles.cellStack}>
                          <strong>v{item.acknowledgement.version} · {when(item.acknowledgement.at)}</strong>
                          <small>Signed as “{item.acknowledgement.name}”</small>
                        </span>
                      ) : <span className={styles.muted}>—</span>}
                    </td>
                    <td>
                      <span className={styles.cellStack}>
                        <DeliveryBadge delivery={item.delivery} empty={handbook.requireAck ? "Not emailed" : "No email"} help={INVITE_HELP} />
                        {item.remindedAt && <small>Reminded {when(item.remindedAt)}</small>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

const INVITE_HELP = { ...DELIVERY_HELP, skipped: "Not sent because they had already acknowledged it, or it no longer applied, before it went out." };
const REMIND_SHOW = [
  { id: "all", label: "Everyone who hasn’t acknowledged", match: () => true },
  { id: "unopened", label: "Not opened yet", match: (item) => item.status === "Not opened" },
  { id: "opened", label: "Opened, not signed", match: (item) => item.status === "Opened" || item.status === "Read" },
  { id: "again", label: "Need to acknowledge again", match: (item) => item.status === "Needs re-acknowledging" },
];

/** "Send reminder": everyone who hasn't acknowledged, all ticked; filter a group or untick anyone. */
function RemindHandbook({ handbook, items, onSent }) {
  const { commands, notify } = useDashboard();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState("all");
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState(() => new Set());
  const candidates = items.filter((item) => !item.readOnly && item.status !== "Acknowledged");
  const pickable = (item) => !item.blocked;
  const pending = candidates.filter(pickable);
  const filter = REMIND_SHOW.find((option) => option.id === show) || REMIND_SHOW[0];
  const term = search.trim().toLowerCase();
  const shown = candidates.filter((item) => filter.match(item) && (!term || `${item.name} ${item.email} ${item.batch}`.toLowerCase().includes(term)));
  const shownPickable = shown.filter(pickable);
  const allShownChosen = shownPickable.length > 0 && shownPickable.every((item) => chosen.has(item.applicationId));
  const picked = pending.filter((item) => chosen.has(item.applicationId));
  const deliveryCounts = candidates.reduce((totals, item) => { if (item.reminderDelivery) totals[item.reminderDelivery.status] = (totals[item.reminderDelivery.status] || 0) + 1; return totals; }, {});
  const usable = handbook.status === "Published" && handbook.requireAck;

  function openDialog() {
    setChosen(new Set(pending.map((item) => item.applicationId)));
    setSearch(""); setShow("all"); setOpen(true);
  }
  function choose(next) {
    const option = REMIND_SHOW.find((entry) => entry.id === next) || REMIND_SHOW[0];
    setShow(next);
    setChosen(new Set(pending.filter(option.match).map((item) => item.applicationId)));
  }
  function toggle(id) {
    setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleShown() {
    setChosen((current) => {
      const next = new Set(current);
      for (const item of shownPickable) { if (allShownChosen) next.delete(item.applicationId); else next.add(item.applicationId); }
      return next;
    });
  }
  async function send() {
    setBusy(true);
    try {
      const result = await commands.remindHandbook({ id: handbook.id, applicationIds: picked.map((item) => item.applicationId) });
      if (!result.ok) { notify(errorText(result, "Couldn’t send the reminders.")); return; }
      const { reminded = 0, skipped = [] } = result.data || {};
      notify(`Reminder sent to ${plural(reminded, "intern")}.${skipped.length ? ` ${skipped.length} skipped: ${skipped[0].reason}` : ""}`);
      setChosen(new Set());
      await onSent?.();
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button variant="secondary" onClick={openDialog} disabled={!usable || !candidates.length} title={usable ? "Remind interns who haven’t acknowledged this handbook" : "Only published handbooks that need an acknowledgement can be reminded about"}>
        <BellRing size={16} /> Send reminder{usable ? ` (${pending.length})` : ""}
      </Button>
      <Modal open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }} title={`Remind interns about “${handbook.title}”`} description="Everyone who hasn’t acknowledged it yet. Ticked interns get the “Handbook reminder” email and an in-app notification with a button to the handbook. You can edit that email in Settings → Automated emails. At most one reminder an hour per intern.">
        <div className={offerStyles.reminderToolbar}>
          <label className={offerStyles.extendDays}>
            Show
            <select className={offerStyles.select} value={show} onChange={(event) => choose(event.target.value)} disabled={busy}>
              {REMIND_SHOW.map((option) => <option key={option.id} value={option.id}>{option.label} ({candidates.filter(option.match).length})</option>)}
            </select>
          </label>
        </div>
        <div className={offerStyles.deliverySummary} role="status">
          <span>Latest reminders:</span>
          {DELIVERY_ORDER.filter((value) => deliveryCounts[value]).map((value) => <span key={value} className={offerStyles.delivery} data-status={value}>{deliveryCounts[value]} {DELIVERY_LABELS[value].toLowerCase()}</span>)}
          {!Object.keys(deliveryCounts).length && <span>none sent yet</span>}
        </div>
        <div className={offerStyles.reminderToolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search name, email or batch…" />
          <label className={offerStyles.checkRow}>
            <input type="checkbox" checked={allShownChosen} disabled={!shownPickable.length || busy} onChange={toggleShown} /> Select all{term || show !== "all" ? " shown" : ""} ({shownPickable.length})
          </label>
        </div>
        <ul className={offerStyles.reminderList}>
          {shown.map((item) => {
            const disabled = !pickable(item);
            return (
              <li key={item.applicationId} data-disabled={disabled}>
                <label>
                  <input type="checkbox" checked={!disabled && chosen.has(item.applicationId)} disabled={disabled || busy} onChange={() => toggle(item.applicationId)} />
                  <span>
                    <strong>{item.name || item.email} <StatusBadge status={item.status} /> <ScheduleBadge schedule={item.scheduleId} /></strong>
                    <small>{item.email} · {item.batch || "No batch"}{item.remindedAt ? ` · last reminded ${when(item.remindedAt)}` : ""}</small>
                    {item.blocked && <small className={offerStyles.deadlineChange}>{item.blocked}</small>}
                  </span>
                  <DeliveryBadge delivery={item.reminderDelivery} empty="Not reminded" help={INVITE_HELP} />
                </label>
              </li>
            );
          })}
          {!shown.length && <li className={offerStyles.reminderEmpty}>{term ? `No one matches “${search}”.` : "Everyone here has acknowledged it."}</li>}
        </ul>
        <div className={offerStyles.reminderActions}>
          <span className={offerStyles.reminderNote}>{picked.length} of {pending.length} selected</span>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button onClick={() => void send()} disabled={busy || !picked.length}><BellRing size={15} /> {busy ? "Sending…" : `Send ${plural(picked.length, "reminder")}`}</Button>
        </div>
      </Modal>
    </>
  );
}

/** Every published version, who acknowledged it, and its text. */
function HandbookVersions({ id, versions }) {
  const [viewing, setViewing] = useState(null);
  if (!versions.length) return <Panel><EmptyState title="Nothing published yet" description="Each time you publish, the version, what changed and who acknowledged it appear here." /></Panel>;
  return (
    <Panel>
      <div className={common.tableWrap}>
        <table className={common.table}>
          <thead><tr><th>Version</th><th>What changed</th><th>Published</th><th>Acknowledged</th><th><span className={common.srOnly}>Actions</span></th></tr></thead>
          <tbody>
            {versions.map((entry) => (
              <tr key={entry.version}>
                <td><strong>v{entry.version}</strong> {entry.important ? <span className={styles.chip} data-tone="warning">Re-acknowledge</span> : <span className={styles.chip}>Minor</span>}</td>
                <td className={styles.noteCell}>{entry.changeNote || <span className={styles.muted}>—</span>}</td>
                <td><span className={styles.cellStack}>{when(entry.publishedAt)}<small>{entry.publishedBy}</small></span></td>
                <td>{entry.acknowledgements}</td>
                <td><Button variant="secondary" onClick={() => setViewing(entry.version)}><Eye size={14} /> View</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {viewing && <VersionDialog id={id} version={viewing} onClose={() => setViewing(null)} />}
    </Panel>
  );
}

function VersionDialog({ id, version, onClose }) {
  const query = useInternQuery("handbook.get", { id, version });
  const shown = query.data?.shownVersion;
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={`Version ${version}${shown?.title ? `: ${shown.title}` : ""}`} description={shown ? `Published ${when(shown.publishedAt)}${shown.changeNote ? ` · ${shown.changeNote}` : ""}` : "Loading…"} className={styles.publishModal}>
      <QueryStatus query={query} label="version" />
      {shown && <div className={styles.versionBody}><HandbookContent body={shown.body} title={shown.title} /></div>}
    </Modal>
  );
}
