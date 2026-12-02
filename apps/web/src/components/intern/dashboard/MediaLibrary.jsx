"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { Check, ImagePlus, Pencil, ShieldCheck, Trash2, UserRound } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Modal, Panel } from "./DashboardUI";
import { hasStaffPermission } from "./staffAccess";
import { makeVariants, mediaImage, uploadMedia } from "@/lib/intern/media-upload.mjs";
import common from "./pages.module.css";
import styles from "./roles.module.css";

const FALLBACK_METHODS = ["Signed consent form", "Written consent by email", "Consent in the intern portal", "Verbal consent, recorded by staff"];
const when = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "—");
const kb = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Alt text, caption and, for a photo of a person, how their consent was given. */
function DetailsFields({ value, onChange, methods }) {
  const set = (field) => (event) => onChange({ ...value, [field]: event.target.type === "checkbox" ? event.target.checked : event.target.value });
  const setConsent = (field) => (event) => onChange({ ...value, consent: { ...value.consent, [field]: event.target.value } });
  return (
    <>
      <label className={styles.field}>Description for screen readers <small>(required)</small>
        <input value={value.alt} maxLength={200} placeholder="e.g. Two interns reviewing a sales pitch on a laptop" onChange={set("alt")} required />
      </label>
      <label className={styles.field}>Caption <small>(optional, shown under gallery photos)</small>
        <input value={value.caption} maxLength={200} onChange={set("caption")} />
      </label>
      <label className={styles.checkRow}>
        <input type="checkbox" checked={value.person} onChange={set("person")} />
        This photo shows a real, recognisable person
      </label>
      {value.person && (
        <fieldset className={`${styles.form} ${styles.bare}`}>
          <p className={styles.groupHint}>Record their consent before the photo can go on the careers page. This is kept with the image and in the audit log.</p>
          <div className={styles.twoCol}>
            <label className={styles.field}>Name of the person
              <input value={value.consent.subjectName} maxLength={120} onChange={setConsent("subjectName")} required />
            </label>
            <label className={styles.field}>How they gave consent
              <select value={value.consent.method} onChange={setConsent("method")} required>
                <option value="" disabled>Choose…</option>
                {methods.map((method) => <option key={method} value={method}>{method}</option>)}
              </select>
            </label>
          </div>
          <label className={styles.field}>Notes <small>(optional, e.g. where the signed form is kept)</small>
            <input value={value.consent.notes} maxLength={300} onChange={setConsent("notes")} />
          </label>
        </fieldset>
      )}
    </>
  );
}
const blankDetails = { alt: "", caption: "", person: false, consent: { subjectName: "", method: "", notes: "" } };
const detailsOf = (item) => ({ alt: item.alt, caption: item.caption, person: item.kind === "person", consent: { subjectName: item.consent?.subjectName || "", method: item.consent?.method || "", notes: item.consent?.notes || "" } });
const detailsProblem = (details) => (!details.alt.trim() ? "Describe the image for people using screen readers." : details.person && (!details.consent.subjectName.trim() || !details.consent.method) ? "Record the person’s name and how they gave consent." : "");

/** Choose a file; it is resized here, previewed, described, then uploaded. */
export function MediaUpload({ methods = FALLBACK_METHODS, onUploaded, compact = false }) {
  const inputId = useId();
  const [prepared, setPrepared] = useState(null);
  const [details, setDetails] = useState(blankDetails);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const previewUrl = useMemo(() => (prepared ? URL.createObjectURL(prepared.variants.at(-1).blob) : ""), [prepared]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  async function choose(file) {
    setError(""); setPrepared(null);
    if (!file) return;
    setBusy(true);
    try {
      const result = await makeVariants(file);
      setPrepared({ ...result, name: file.name });
      setDetails(blankDetails);
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }
  async function upload(event) {
    event.preventDefault();
    const problem = detailsProblem(details);
    if (problem) { setError(problem); return; }
    setBusy(true); setError("");
    try {
      const item = await uploadMedia({ variants: prepared.variants, alt: details.alt.trim(), caption: details.caption.trim(), kind: details.person ? "person" : "image", consent: details.consent });
      setPrepared(null); setDetails(blankDetails);
      await onUploaded?.(item);
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  if (!prepared) {
    return (
      <label htmlFor={inputId} className={styles.dropzone} data-dragging={dragging || undefined} data-compact={compact || undefined}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
        onDrop={(event) => { event.preventDefault(); setDragging(false); void choose(event.dataTransfer.files?.[0]); }}>
        <ImagePlus size={26} aria-hidden="true" />
        <strong>{busy ? "Preparing the image…" : "Drop an image here, or choose a file"}</strong>
        <small>JPEG, PNG or WebP. It’s resized and stripped of location and camera details before upload.</small>
        <input id={inputId} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void choose(file); }} />
        {error && <span className={styles.error} role="alert">{error}</span>}
      </label>
    );
  }
  return (
    <form className={`${styles.form} ${styles.uploadForm}`} onSubmit={(event) => void upload(event)}>
      <div className={styles.uploadPreview}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of the prepared file */}
        <img src={previewUrl} alt="" />
        <small>{prepared.name} · {prepared.width}×{prepared.height} · {prepared.variants.length} size{prepared.variants.length === 1 ? "" : "s"}, {kb(prepared.variants.reduce((total, variant) => total + variant.blob.size, 0))}</small>
      </div>
      <div className={styles.form}>
        <DetailsFields value={details} onChange={(next) => { setDetails(next); setError(""); }} methods={methods} />
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={common.actions}>
          <Button variant="secondary" onClick={() => { setPrepared(null); setError(""); }} disabled={busy}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? "Uploading…" : "Upload"}</Button>
        </div>
      </div>
    </form>
  );
}

function MediaThumb({ item, className = "" }) {
  const image = mediaImage(item);
  if (!image) return <span className={`${styles.thumb} ${className}`} />;
  // eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service
  return <img className={`${styles.thumb} ${className}`} src={image.src} srcSet={image.srcSet} sizes="240px" alt={item.alt} loading="lazy" decoding="async" />;
}

/** Every careers image: upload, describe, record consent, see where it's used, delete. */
export default function MediaLibrary() {
  const { account, commands, notify } = useDashboard();
  const canManage = hasStaffPermission(account, "media.manage");
  const list = useInternQuery("media.list");
  const [editing, setEditing] = useState(null);
  const items = list.data?.items || [];
  const methods = list.data?.consentMethods || FALLBACK_METHODS;

  async function remove(item) {
    if (!window.confirm(`Delete “${item.alt}”? It is removed from storage. This can’t be undone.`)) return;
    const result = await commands.programCommand("media.delete", { id: item.id });
    notify(result.ok ? "Image deleted." : result.error || "Couldn’t delete the image.");
    await list.refresh();
  }
  return (
    <div className={styles.main}>
      {canManage && (
        <Panel>
          <h2 className={styles.sideTitle}>Upload an image</h2>
          <MediaUpload methods={methods} onUploaded={async () => { notify("Image uploaded. It stays private until a role that uses it is published."); await list.refresh(); }} />
        </Panel>
      )}
      <QueryStatus query={list} label="images" compact />
      {list.data && !items.length && <Panel className={styles.empty}><ImagePlus size={30} /><h2>No images yet</h2><p>Upload role cover images and photos of interns here, then choose them in a role’s editor.</p></Panel>}
      {items.length > 0 && (
        <div className={styles.mediaGrid}>
          {items.map((item) => (
            <article key={item.id} className={styles.mediaCard}>
              <MediaThumb item={item} />
              <div className={styles.mediaBody}>
                <strong>{item.alt}</strong>
                {item.caption && <small>{item.caption}</small>}
                <span className={styles.chips}>
                  <span className={styles.chip} data-tone={item.visibility === "public" ? "success" : undefined}>{item.visibility === "public" ? "On the careers page" : "Private"}</span>
                  {item.kind === "person" && <span className={styles.chip} data-tone="blue" title={item.consent ? `${item.consent.method}, recorded ${when(item.consent.recordedAt)} by ${item.consent.recordedBy}` : undefined}><ShieldCheck size={12} /> Consent: {item.consent?.subjectName || "missing"}</span>}
                </span>
                <small className={styles.muted}>{item.usedBy.length ? `Used by ${item.usedBy.map((use) => use.name).join(", ")}` : "Not used yet"} · {item.width}×{item.height} · {kb(item.bytes)} · {when(item.createdAt)}</small>
                {canManage && (
                  <span className={styles.mediaActions}>
                    <Button variant="ghost" onClick={() => setEditing(item)}><Pencil size={14} /> Edit</Button>
                    <Button variant="ghost" onClick={() => void remove(item)} disabled={item.usedBy.length > 0} title={item.usedBy.length ? "Remove it from everything that uses it first" : undefined}><Trash2 size={14} /> Delete</Button>
                  </span>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      {editing && <EditMedia item={editing} methods={methods} onClose={() => setEditing(null)} onSaved={() => void list.refresh()} />}
    </div>
  );
}

function EditMedia({ item, methods, onClose, onSaved }) {
  const { commands, notify } = useDashboard();
  const [details, setDetails] = useState(() => detailsOf(item));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event) {
    event.preventDefault();
    const problem = detailsProblem(details);
    if (problem) { setError(problem); return; }
    setBusy(true); setError("");
    try {
      const result = await commands.programCommand("media.update", { id: item.id, alt: details.alt, caption: details.caption, kind: details.person ? "person" : "image", consent: details.consent });
      if (!result.ok) { setError(result.error || "Couldn’t save."); return; }
      notify("Image details saved.");
      onSaved(); onClose();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title="Image details" description="Changes to an image on the careers page show there straight away.">
      <form className={styles.form} onSubmit={(event) => void save(event)}>
        <MediaThumb item={item} className={styles.thumbWide} />
        <DetailsFields value={details} onChange={(next) => { setDetails(next); setError(""); }} methods={methods} />
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={common.actions}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Choose an image from the library (or upload one) for a role. */
/**
 * Picks an image from the library (or uploads one). `people: false` leaves out photos of people;
 * `onlyPeople` shows only photos of people whose consent is recorded (for story photos).
 */
export function MediaPicker({ title = "Choose an image", description = "Images stay private until a role that uses them is published.", selectedId, onPick, onClose, people = true, onlyPeople = false }) {
  const { account } = useDashboard();
  const list = useInternQuery("media.list");
  const items = (list.data?.items || []).filter((item) => (onlyPeople ? item.kind === "person" && item.consent : people || item.kind !== "person"));
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={title} description={description} className={styles.pickerModal}>
      {hasStaffPermission(account, "media.manage") && (
        <MediaUpload compact methods={list.data?.consentMethods || FALLBACK_METHODS} onUploaded={async (item) => { await list.refresh(); onPick(item); }} />
      )}
      <QueryStatus query={list} label="images" compact />
      {list.data && !items.length && <p className={styles.muted}>{onlyPeople ? "No photos of people with consent recorded yet. Upload one above and mark it as a photo of a person." : "The library is empty. Upload an image above."}</p>}
      <div className={styles.pickerGrid}>
        {items.map((item) => (
          <button key={item.id} type="button" className={styles.pickerItem} aria-pressed={item.id === selectedId} onClick={() => onPick(item)}>
            <MediaThumb item={item} />
            <span>{item.kind === "person" ? <UserRound size={12} /> : null} {item.alt}</span>
            {item.id === selectedId && <Check size={16} className={styles.pickerCheck} />}
          </button>
        ))}
      </div>
    </Modal>
  );
}
