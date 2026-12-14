"use client";

import { useEffect, useRef, useState } from "react";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";
import { MAX_PREVIEW_PAGES } from "@/lib/intern/pdf-preview.mjs";
import styles from "./applicant.module.css";

export { canEmbedPdf } from "@/lib/intern/pdf-preview.mjs";

/**
 * Draws a PDF's pages as images in place with PDF.js, sized to the panel. The file
 * stays in memory: nothing is uploaded and no link to it is made.
 */
export default function PdfPages({ blob, title, onFailed }) {
  const holder = useRef(null);
  const [state, setState] = useState({ phase: "loading", pages: 0, total: 0 });
  const [width, setWidth] = useState(0);

  // Redraw when the panel's width changes (rotating the phone), not on every pixel.
  useEffect(() => {
    const element = holder.current;
    if (!element) return undefined;
    const measure = () => setWidth((current) => {
      const next = Math.floor(element.clientWidth);
      return Math.abs(next - current) > 24 ? next : current;
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = holder.current;
    if (!blob || !element || !width) return undefined;
    let cancelled = false, documentRef = null, task = null;
    setState({ phase: "loading", pages: 0, total: 0 });
    (async () => {
      try {
        // The legacy build runs on older phone browsers too.
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
        const data = new Uint8Array(await blob.arrayBuffer());
        if (cancelled) return;
        task = pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false });
        documentRef = await task.promise;
        if (cancelled) return;
        const total = documentRef.numPages, count = Math.min(total, MAX_PREVIEW_PAGES);
        const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
        const canvases = [];
        for (let number = 1; number <= count; number++) {
          const page = await documentRef.getPage(number);
          if (cancelled) return;
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: (width / base.width) * ratio });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.className = styles.pdfPage;
          canvas.setAttribute("role", "img");
          canvas.setAttribute("aria-label", `${title}, page ${number} of ${total}`);
          await page.render({ canvas, viewport }).promise;
          if (cancelled) return;
          canvases.push(canvas);
          // Show each page as soon as it's drawn, so the first one appears quickly.
          element.replaceChildren(...canvases);
          setState({ phase: "drawing", pages: number, total });
        }
        setState({ phase: "done", pages: count, total });
      } catch (error) {
        if (!cancelled) { setState({ phase: "failed", pages: 0, total: 0 }); onFailed?.(error); }
      }
    })();
    // Closing the viewer frees the file through its loading task (which also stops a page mid-draw).
    // Cleanup must never throw: an error here would take the whole page down.
    return () => {
      cancelled = true;
      try { Promise.resolve(task?.destroy?.()).catch(() => {}); } catch { /* already released */ }
    };
  }, [blob, width, title, onFailed]);

  return (
    <div className={styles.pdfPages}>
      {state.phase === "loading" && <LoadingIndicator label="Loading resume" />}
      <div ref={holder} className={styles.pdfPageList} />
      {state.phase === "done" && state.total > state.pages && (
        <p className={styles.pdfMore}>Showing the first {state.pages} of {state.total} pages. Download the file to read the rest.</p>
      )}
    </div>
  );
}
