import { DomainError } from "../../shared/errors";

/**
 * Careers images arrive already resized and re-encoded by the dashboard (WebP, or JPEG where the
 * browser can't write WebP). The server still trusts nothing: it accepts only well-formed WebP or
 * JPEG, reads the real dimensions from the file, refuses animation, and rebuilds the file without
 * metadata, so no camera, GPS or editing details are ever stored or served.
 */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 8000;
export type InspectedImage = { type: "image/webp" | "image/jpeg"; width: number; height: number; bytes: Uint8Array };

const invalid = (message = "This isn't a valid WebP or JPEG image. Upload it again from the dashboard.") => new DomainError("UNSUPPORTED_MEDIA_TYPE", message);
const ascii = (bytes: Uint8Array, at: number, length = 4) => String.fromCharCode(...bytes.subarray(at, at + length));
const u16le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u24le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const u32le = (b: Uint8Array, at: number) => (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
const u16be = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;

function concat(parts: Uint8Array[]) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
function checkSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw invalid();
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) throw invalid(`Images can be at most ${MAX_IMAGE_SIDE} pixels on each side.`);
}

/** WebP: keep the image chunks (VP8/VP8L, ALPH, VP8X, ICCP); drop EXIF, XMP and anything unknown. */
function inspectWebp(input: Uint8Array): InspectedImage {
  if (input.length < 20 || ascii(input, 0) !== "RIFF" || ascii(input, 8) !== "WEBP") throw invalid();
  const declared = u32le(input, 4) + 8;
  if (declared > input.length || declared < 20) throw invalid();
  const keep: Uint8Array[] = [];
  let width = 0, height = 0, image = false, vp8x: Uint8Array | null = null;
  for (let at = 12; at < declared;) {
    if (at + 8 > declared) throw invalid();
    const fourcc = ascii(input, at), size = u32le(input, at + 4), end = at + 8 + size, padded = end + (size & 1);
    if (end > declared) throw invalid();
    const payload = input.subarray(at + 8, end);
    if (fourcc === "VP8X") {
      if (size < 10 || vp8x || keep.length) throw invalid();
      if (payload[0]! & 0x02) throw invalid("Animated images aren't supported. Use a still image.");
      vp8x = Uint8Array.from(input.subarray(at, padded));
      // Clear the EXIF (0x08) and XMP (0x04) flags: those chunks are removed below.
      vp8x[8] = vp8x[8]! & ~0x0c;
      width = u24le(payload, 4) + 1; height = u24le(payload, 7) + 1;
      keep.push(vp8x);
    } else if (fourcc === "VP8 ") {
      if (size < 10 || payload[3] !== 0x9d || payload[4] !== 0x01 || payload[5] !== 0x2a) throw invalid();
      const w = u16le(payload, 6) & 0x3fff, h = u16le(payload, 8) & 0x3fff;
      if (!vp8x) { width = w; height = h; } else if (w !== width || h !== height) throw invalid();
      image = true; keep.push(input.subarray(at, padded));
    } else if (fourcc === "VP8L") {
      if (size < 5 || payload[0] !== 0x2f) throw invalid();
      const b1 = payload[1]!, b2 = payload[2]!, b3 = payload[3]!, b4 = payload[4]!;
      const w = 1 + (((b2 & 0x3f) << 8) | b1), h = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
      if (!vp8x) { width = w; height = h; } else if (w !== width || h !== height) throw invalid();
      image = true; keep.push(input.subarray(at, padded));
    } else if (fourcc === "ALPH" || fourcc === "ICCP") {
      if (!vp8x) throw invalid();
      keep.push(input.subarray(at, padded));
    } else if (fourcc === "ANIM" || fourcc === "ANMF") {
      throw invalid("Animated images aren't supported. Use a still image.");
    }
    // EXIF, XMP and unknown chunks are dropped.
    at = padded;
  }
  if (!image) throw invalid();
  checkSize(width, height);
  const body = concat(keep);
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0);
  const riffSize = body.length + 4;
  header.set([riffSize & 0xff, (riffSize >> 8) & 0xff, (riffSize >> 16) & 0xff, (riffSize >>> 24) & 0xff], 4);
  header.set([0x57, 0x45, 0x42, 0x50], 8);
  return { type: "image/webp", width, height, bytes: concat([header, body]) };
}

/** JPEG: keep the decoding segments (JFIF, tables, frame, scan); drop APP1–APP15 (EXIF, XMP, ICC…) and comments. */
function inspectJpeg(input: Uint8Array): InspectedImage {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) throw invalid();
  const keep: Uint8Array[] = [input.subarray(0, 2)];
  let width = 0, height = 0, at = 2;
  while (at < input.length) {
    if (input[at] !== 0xff) throw invalid();
    const marker = input[at + 1]!;
    if (marker === 0xff) { at++; continue; } // fill byte
    if (marker === 0xd9) throw invalid(); // end of image before any scan
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { keep.push(input.subarray(at, at + 2)); at += 2; continue; }
    if (at + 4 > input.length) throw invalid();
    const length = u16be(input, at + 2), end = at + 2 + length;
    if (length < 2 || end > input.length) throw invalid();
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      if (length < 8) throw invalid();
      height = u16be(input, at + 5); width = u16be(input, at + 7);
    }
    const isApp = marker >= 0xe1 && marker <= 0xef, isComment = marker === 0xfe;
    if (!isApp && !isComment) keep.push(input.subarray(at, end));
    if (marker === 0xda) {
      // Start of scan: the rest is compressed image data up to the end-of-image marker.
      if (!width || !height) throw invalid();
      const rest = input.subarray(end);
      let last = rest.length - 1;
      while (last > 0 && !(rest[last - 1] === 0xff && rest[last] === 0xd9)) last--;
      if (last <= 0) throw invalid();
      keep.push(rest.subarray(0, last + 1));
      checkSize(width, height);
      return { type: "image/jpeg", width, height, bytes: concat(keep) };
    }
    at = end;
  }
  throw invalid();
}

/** Checks one image and returns a metadata-free copy with its real dimensions. */
export function inspectImage(bytes: Uint8Array): InspectedImage {
  if (!bytes?.length) throw invalid("The image is empty.");
  if (bytes.length > MAX_IMAGE_BYTES) throw invalid(`Each image can be at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
  if (ascii(bytes, 0) === "RIFF") return inspectWebp(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return inspectJpeg(bytes);
  throw invalid("Upload a JPEG, PNG or WebP image.");
}
