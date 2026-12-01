// Careers images: resized and re-encoded in the browser, then uploaded. Re-encoding through a
// canvas drops every bit of metadata (camera, GPS, editing history), so originals never leave
// the admin's computer. The service checks the result again before storing it.
import { internEndpoint, internToken, refreshInternSession } from "../intern-client.mjs";

export const MEDIA_WIDTHS = [480, 960, 1600];
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;

/** The widths to make for an image `naturalWidth` pixels wide: never enlarged, at least one. */
export function targetWidths(naturalWidth, widths = MEDIA_WIDTHS) {
  const fitting = widths.filter((width) => width <= naturalWidth);
  return fitting.length ? fitting : [Math.max(1, Math.round(naturalWidth))];
}

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { /* fall back below */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = "async";
    image.src = url;
    await image.decode();
    return image;
  } finally { URL.revokeObjectURL(url); }
}
const encode = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

/** Makes up to three WebP (or JPEG) versions of one picture. Throws a readable message on failure. */
export async function makeVariants(file) {
  if (!file || !/^image\//.test(file.type || "") ) throw new Error("Choose a JPEG, PNG or WebP image.");
  if (file.size > MAX_SOURCE_BYTES) throw new Error("Choose an image smaller than 25 MB.");
  let source;
  try { source = await decode(file); } catch { throw new Error("This image can't be read here. Save it as a JPEG or PNG and try again."); }
  const naturalWidth = source.width || source.naturalWidth, naturalHeight = source.height || source.naturalHeight;
  if (!naturalWidth || !naturalHeight) throw new Error("This image appears to be empty.");
  if (naturalWidth < 320) throw new Error("This image is too small. Use one at least 320 pixels wide.");
  const variants = [];
  let type = "image/webp";
  for (const width of targetWidths(naturalWidth)) {
    const height = Math.max(1, Math.round((naturalHeight * width) / naturalWidth));
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, width, height);
    let blob = await encode(canvas, type, 0.86);
    // Browsers that can't write WebP return PNG; use JPEG for every width instead.
    if (!blob || blob.type !== type) {
      type = "image/jpeg";
      if (variants.length) return makeVariantsAsJpeg(source, naturalWidth, naturalHeight);
      blob = await encode(canvas, type, 0.88);
    }
    if (!blob) throw new Error("This image couldn't be prepared. Try another file.");
    variants.push({ width, height, blob });
  }
  source.close?.();
  return { variants, type, width: naturalWidth, height: naturalHeight };
}
async function makeVariantsAsJpeg(source, naturalWidth, naturalHeight) {
  const variants = [];
  for (const width of targetWidths(naturalWidth)) {
    const height = Math.max(1, Math.round((naturalHeight * width) / naturalWidth));
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    canvas.getContext("2d").drawImage(source, 0, 0, width, height);
    variants.push({ width, height, blob: await encode(canvas, "image/jpeg", 0.88) });
  }
  source.close?.();
  return { variants, type: "image/jpeg", width: naturalWidth, height: naturalHeight };
}

/** Uploads prepared versions with their details; returns the new library item. */
export async function uploadMedia({ variants, alt, caption = "", kind = "image", consent = {} }) {
  const form = new FormData();
  const extension = variants[0]?.blob?.type === "image/jpeg" ? "jpg" : "webp";
  for (const variant of variants) form.append("variant", variant.blob, `${variant.width}.${extension}`);
  form.append("alt", alt);
  form.append("caption", caption);
  form.append("kind", kind);
  if (kind === "person") {
    form.append("consentSubject", consent.subjectName || "");
    form.append("consentMethod", consent.method || "");
    form.append("consentNotes", consent.notes || "");
  }
  const send = () => fetch(`${internEndpoint()}/intern/media`, { method: "POST", credentials: "omit", headers: { Authorization: `Bearer ${internToken() || ""}` }, body: form });
  let response = await send();
  // An expired access token is refreshed once.
  if (response.status === 401) { try { await refreshInternSession(); } catch { /* reported below */ } response = await send(); }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) throw new Error(body?.error?.message || "The image couldn't be uploaded. Please try again.");
  return body.data;
}

/** `src`, `srcSet` and size for an image reference from the catalog or the dashboard. */
export function mediaImage(ref, base = internEndpoint()) {
  if (!ref?.variants?.length) return null;
  const root = String(base).replace(/\/$/, "");
  const sorted = [...ref.variants].sort((a, b) => a.width - b.width);
  return {
    src: `${root}${sorted.at(-1).path}`,
    srcSet: sorted.map((variant) => `${root}${variant.path} ${variant.width}w`).join(", "),
    width: ref.width,
    height: ref.height,
  };
}
