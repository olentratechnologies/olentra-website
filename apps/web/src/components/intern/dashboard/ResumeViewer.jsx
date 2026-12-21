"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownToLine, ExternalLink, FileText } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { fetchAttachment, saveBlob } from "@/lib/intern-attachments.mjs";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";
import { Button, Modal, formatDate } from "./DashboardUI";
import PdfPages, { canEmbedPdf } from "./PdfPages";
import styles from "./applicant.module.css";

export function formatFileSize(bytes) {
  const size = Number(bytes) || 0;
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

const messageOf = (error, fallback) => (typeof error === "string" ? error : error?.message) || fallback;

/**
 * Staff resume preview. The file is fetched with the session token in a
 * header and shown from a local blob URL, so no resume link (and no token)
 * ever appears in an address bar, query string or server log.
 */
export default function ResumeViewer({ application, open, onOpenChange }) {
  const { commands, notify } = useInternship();
  const [state, setState] = useState({ phase: "idle" });
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  // Pages clear `application` as the viewer closes; keep the last name so the closing frame still renders.
  const lastApplication = useRef(application);
  if (application) lastApplication.current = application;
  const name = lastApplication.current?.name || "the applicant";

  useEffect(() => {
    if (!open || !application?.id) return undefined;
    const abort = new AbortController();
    let url = "";
    fileRef.current = null;
    setState({ phase: "loading" });
    (async () => {
      const described = await commands.getResume(application.id);
      if (abort.signal.aborted) return;
      if (!described.ok) { setState({ phase: "error", message: messageOf(described.error, "This resume could not be loaded.") }); return; }
      const resume = described.data?.resume;
      if (!resume) { setState({ phase: "missing" }); return; }
      if (resume.status !== "ready") { setState({ phase: resume.status, resume }); return; }
      const isDocx = resume.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || /\.docx$/i.test(resume.name);
      if (!isDocx && !resume.previewable) { setState({ phase: "download-only", resume }); return; }
      try {
        const file = await fetchAttachment(resume.id, { signal: abort.signal });
        if (abort.signal.aborted) return;
        fileRef.current = file;
        if (isDocx) {
          try {
            const [{ default: mammoth }, { default: DOMPurify }, arrayBuffer] = await Promise.all([
              import("mammoth/mammoth.browser"), import("dompurify"), file.blob.arrayBuffer(),
            ]);
            if (abort.signal.aborted) return;
            const { value } = await mammoth.convertToHtml({ arrayBuffer });
            if (abort.signal.aborted) return;
            const body = DOMPurify.sanitize(value, {
              ALLOWED_TAGS: ["p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "s", "u", "sup", "sub", "ul", "ol", "li", "table", "tr", "td", "th", "thead", "tbody", "img"],
              ALLOWED_ATTR: ["src", "alt", "colspan", "rowspan"],
            });
            const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
              <style>body{max-width:60rem;margin:auto;padding:1.5rem;font:16px/1.5 system-ui;color:#222;background:white;overflow-wrap:anywhere}img,table{max-width:100%}td,th{vertical-align:top;padding:.25rem}</style>${body}`;
            setState({ phase: "word-preview", resume, html });
          } catch {
            if (!abort.signal.aborted) setState({ phase: "download-only", resume });
          }
          return;
        }
        url = URL.createObjectURL(new Blob([file.blob], { type: "application/pdf" }));
        // Phones can't show a PDF inside the page, so its pages are drawn in place instead.
        setState({ phase: "preview", resume, url, blob: file.blob, drawn: !canEmbedPdf() });
      } catch (error) {
        if (!abort.signal.aborted) setState({ phase: "error", resume, message: messageOf(error, "This resume could not be loaded.") });
      }
    })();
    return () => { abort.abort(); if (url) URL.revokeObjectURL(url); fileRef.current = null; };
  }, [open, application?.id, commands]);

  async function download() {
    if (!state.resume || busy) return;
    setBusy(true);
    try {
      const file = fileRef.current || await fetchAttachment(state.resume.id);
      saveBlob(file.blob, file.name || state.resume.name);
      notify(`${name}’s resume downloaded.`);
    } catch (error) {
      notify(messageOf(error, "This resume could not be downloaded."));
    } finally {
      setBusy(false);
    }
  }

  // If drawing fails, fall back to the browser's own viewer (and Download).
  const drawFailed = useCallback(() => setState((current) => (current.phase === "preview" ? { ...current, drawn: false } : current)), []);
  const resume = state.resume;
  const details = resume ? [formatFileSize(resume.size), resume.uploadedAt ? `Uploaded ${formatDate(resume.uploadedAt)}` : ""].filter(Boolean).join(" · ") : "";

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={lastApplication.current ? `${name}’s resume` : "Resume"}
      description="Only staff allowed to download resumes can open this file."
      className={styles.resumeModal}
    >
      {resume && (
        <div className={styles.resumeBar}>
          <FileText size={18} aria-hidden="true" />
          <div>
            <strong title={resume.name}>{resume.name}</strong>
            {details && <span>{details}</span>}
          </div>
          {state.phase === "preview" && !state.drawn && (
            <Button variant="ghost" onClick={() => window.open(state.url, "_blank", "noopener")}>
              <ExternalLink size={15} />
              Open in new tab
            </Button>
          )}
          {["preview", "word-preview", "download-only", "error"].includes(state.phase) && (
            <Button variant="secondary" onClick={download} disabled={busy}>
              <ArrowDownToLine size={15} />
              {busy ? "Downloading…" : "Download"}
            </Button>
          )}
        </div>
      )}
      <div className={styles.resumeStage} aria-live="polite">
        {state.phase === "loading" && <LoadingIndicator label="Loading resume" />}
        {state.phase === "preview" && (state.drawn
          ? <PdfPages blob={state.blob} title={`${name}’s resume`} onFailed={drawFailed} />
          : <iframe className={styles.resumeFrame} src={state.url} title={`${name}’s resume`} />)}
        {state.phase === "word-preview" && <iframe sandbox="" className={styles.resumeFrame} srcDoc={state.html} title={`${name}’s resume`} />}
        {state.phase === "download-only" && <p>A preview is unavailable for this file. Download it to open the original.</p>}
        {state.phase === "processing" && <p>This resume is still being checked for safety. Try again in a minute.</p>}
        {state.phase === "rejected" && <p>This resume failed the safety check and can’t be opened. Ask the applicant to upload it again.</p>}
        {state.phase === "missing" && <p>No resume is on file for this application.</p>}
        {state.phase === "error" && <p role="alert">{state.message}</p>}
      </div>
    </Modal>
  );
}
