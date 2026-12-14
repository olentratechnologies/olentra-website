/** Most pages drawn for one preview; longer files are downloaded to read the rest. */
export const MAX_PREVIEW_PAGES = 20;

/**
 * Whether this browser shows PDFs inside a page. Phone browsers (Android Chrome reports
 * `pdfViewerEnabled: false`; iOS shows only the first page) get the pages drawn instead.
 */
export function canEmbedPdf(nav = globalThis.navigator, media = globalThis.matchMedia) {
  if (nav?.pdfViewerEnabled === false) return false;
  try { if (media?.("(pointer: coarse)").matches) return false; } catch { /* no media queries */ }
  return true;
}
