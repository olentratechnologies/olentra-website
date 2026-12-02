import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { digest, stringValue as str } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { can } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { roleMediaRefs } from "../programs/role-content.mjs";
import { careersMediaRefs } from "../programs/careers-content.mjs";
import { inspectImage, type InspectedImage } from "./image-inspect";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
/** Where image bytes live: the clean object-storage bucket in production, GridFS elsewhere. */
export type MediaStore = {
  put(key: string, bytes: Uint8Array, type: string): Promise<void>;
  get(key: string): Promise<ReadableStream<Uint8Array>>;
  remove(key: string): Promise<void>;
};
export type MediaKind = "image" | "person";
export type MediaVariant = { width: number; height: number; bytes: number; key: string };
/** What pages need to draw an image: its size and one path per width (signed while it isn't public). */
export type MediaRef = { id: string; type: string; width: number; height: number; alt: string; variants: { width: number; path: string }[] };

export const MAX_MEDIA = 500;
export const MAX_VARIANTS = 4;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MEDIA_ID = /^MED-[0-9a-f-]{36}$/;
const LINK_SECONDS = 60 * 60;
const CONSENT_METHODS = ["Signed consent form", "Written consent by email", "Consent in the intern portal", "Verbal consent, recorded by staff"] as const;
export const MEDIA_METHODS = ["media.list", "media.update", "media.delete"] as const;
export const isMediaId = (value: unknown): value is string => typeof value === "string" && MEDIA_ID.test(value);

const text = (value: unknown, max: number, label: string, required = false) => {
  const result = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (required && !result) throw new DomainError("INVALID_REQUEST", `Enter ${label}.`);
  if (result.length > max) throw new DomainError("INVALID_REQUEST", `Keep ${label} to ${max} characters.`);
  return result;
};
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "string" ? value : null;

/** Validates what staff say about an image: alt text, caption and, for a person, their consent. */
export function mediaDetails(input: Record<string, any>, actor: Principal, existing?: Row | null) {
  const kind: MediaKind = input.kind === "person" ? "person" : "image";
  const details: Document = {
    alt: text(input.alt, 200, "a description of the image for screen readers", true),
    caption: text(input.caption, 200, "the caption"),
    kind,
  };
  if (kind === "person") {
    const consent = input.consent && typeof input.consent === "object" ? input.consent : {};
    const method = text(consent.method, 80, "how consent was given", true);
    if (!(CONSENT_METHODS as readonly string[]).includes(method)) throw new DomainError("INVALID_REQUEST", "Choose how the person gave consent.");
    const subjectName = text(consent.subjectName, 120, "the name of the person in the photo", true);
    const notes = text(consent.notes, 300, "the consent notes");
    const previous = existing?.consent;
    const unchanged = previous && previous.subjectName === subjectName && previous.method === method && (previous.notes || "") === notes;
    details.consent = unchanged ? previous : { subjectName, method, notes, recordedAt: new Date(), recordedBy: actor.id, recordedByName: actor.name };
  } else details.consent = null;
  return details;
}

/** Signs a private image's link for an hour, so staff previews work without making it public. */
export function signMediaPath(key: Buffer, id: string, width: number, now = Date.now()) {
  // Links stay the same within an hour, so browsers can cache them.
  const expires = (Math.floor(now / 1000 / LINK_SECONDS) + 2) * LINK_SECONDS;
  const signature = createHmac("sha256", key).update(`${id}:${width}:${expires}`).digest("base64url");
  return `/intern/media/${id}/${width}?exp=${expires}&sig=${signature}`;
}
export function verifyMediaSignature(key: Buffer, id: string, width: number, expires: string | null, signature: string | null, now = Date.now()) {
  const exp = Number(expires);
  if (!Number.isSafeInteger(exp) || exp * 1000 <= now || !signature) return false;
  const expected = Buffer.from(createHmac("sha256", key).update(`${id}:${width}:${exp}`).digest("base64url"));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * The careers media library: images (and consented photos of people) that roles, the careers page
 * and success stories use. Bytes are stored per width; the record says who uploaded it, its alt
 * text, and whether it is public yet. An image becomes public only when something using it is
 * published (a role or the careers page) or approved (a story).
 */
export function createMedia({ collection, transact }: { collection: (name: string) => Collection<Row>; transact: Tx }) {
  const media = collection("media"), contents = collection("program_content"), programs = collection("programs"), audit = collection("staff_audit"), events = collection("events");
  const pages = collection("site_content"), stories = collection("stories");
  const methods = new Set<string>(MEDIA_METHODS);
  let store: MediaStore | null = null, signingKey: Buffer | null = null;

  /** Connects the byte store and the link-signing key (done by the HTTP service at startup). */
  function configure(options: { store: MediaStore; secret: string | Buffer }) {
    store = options.store;
    signingKey = createHmac("sha256", options.secret).update("olentra-media-links-v1").digest();
    void purgePending().catch(() => undefined);
  }
  /** Removes the stored bytes of photos deleted along with an erased applicant (marked inside the erase transaction). */
  async function purgePending() {
    if (!store) return 0;
    const rows = await media.find({ purgePending: true }, { projection: { variants: 1 } }).limit(100).toArray();
    for (const row of rows) {
      await Promise.all(((row.variants || []) as MediaVariant[]).map(variant => store!.remove(variant.key).catch(() => undefined)));
      await media.updateOne({ _id: row._id }, { $unset: { purgePending: "" } });
    }
    return rows.length;
  }
  const ready = () => {
    if (!store || !signingKey) throw new DomainError("SERVICE_UNAVAILABLE", "Image storage isn't available right now.");
    return { store, key: signingKey };
  };
  async function initialize() { await media.createIndex({ deletedAt: 1, createdAt: -1 }); }

  /** Paths for each width: plain once public, signed for an hour otherwise. */
  function ref(row: Row): MediaRef {
    const variants: MediaVariant[] = Array.isArray(row.variants) ? row.variants : [];
    const sign = row.visibility !== "public";
    return {
      id: row._id, type: String(row.type), width: Number(row.width), height: Number(row.height), alt: String(row.alt || ""),
      variants: variants.map(variant => ({ width: variant.width, path: sign && signingKey ? signMediaPath(signingKey, row._id, variant.width) : `/intern/media/${row._id}/${variant.width}` })),
    };
  }
  /** Image details for the given ids (missing and deleted ones are left out). */
  async function refs(ids: string[], { publicOnly = false } = {}) {
    const wanted = [...new Set(ids.filter(isMediaId))];
    if (!wanted.length) return {};
    const rows = await media.find({ _id: { $in: wanted }, deletedAt: { $exists: false }, ...(publicOnly ? { visibility: "public" } : {}) }).toArray();
    return Object.fromEntries(rows.map(row => [row._id, ref(row)]));
  }
  /** Where each image is used: roles and the careers page (draft or published), and story photos. */
  async function usage() {
    const [docs, roleNames, page, storyRows] = await Promise.all([
      contents.find({}, { projection: { draft: 1, published: 1 } }).toArray(),
      programs.find({}, { projection: { name: 1 } }).toArray(),
      pages.findOne({ _id: "careers" }, { projection: { draft: 1, published: 1 } }),
      stories.find({ photoId: { $type: "string" } }, { projection: { photoId: 1, displayName: 1, status: 1 } }).toArray(),
    ]);
    const names = new Map(roleNames.map(row => [row._id, String(row.name || row._id)]));
    const used = new Map<string, { programId: string; name: string; published: boolean }[]>();
    const add = (id: string, entry: { programId: string; name: string; published: boolean }) => used.set(id, [...(used.get(id) || []), entry]);
    for (const doc of docs) {
      const published = new Set(roleMediaRefs(doc.published));
      for (const id of new Set([...roleMediaRefs(doc.draft), ...published])) add(id, { programId: doc._id, name: names.get(doc._id) || doc._id, published: published.has(id) });
    }
    if (page) {
      const published = new Set(careersMediaRefs(page.published));
      for (const id of new Set([...careersMediaRefs(page.draft), ...published])) add(id, { programId: "", name: "Careers page", published: published.has(id) });
    }
    for (const story of storyRows) add(String(story.photoId), { programId: "", name: `Story from ${String(story.displayName || "an intern")}`, published: story.status === "Approved" });
    return used;
  }
  const summary = (row: Row, used: { programId: string; name: string; published: boolean }[] = []) => ({
    ...ref(row), caption: String(row.caption || ""), kind: row.kind === "person" ? "person" : "image", visibility: row.visibility === "public" ? "public" : "private",
    consent: row.consent ? { subjectName: row.consent.subjectName, method: row.consent.method, notes: row.consent.notes || "", recordedAt: iso(row.consent.recordedAt), recordedBy: row.consent.recordedByName || "" } : null,
    bytes: (row.variants || []).reduce((total: number, variant: MediaVariant) => total + variant.bytes, 0),
    createdAt: iso(row.createdAt), createdBy: String(row.createdByName || ""), usedBy: used,
  });

  /**
   * Stores a new image from one upload: up to four widths of the same picture, already resized by
   * the dashboard. Each is checked and stripped of metadata before anything is saved.
   */
  async function ingest(actor: Principal | null, input: { files: Uint8Array[]; fields: Record<string, any> }) {
    if (actor?.role !== "company" || !can(actor, "media.manage")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow uploading images.");
    const { store: bytesStore } = ready();
    if (!input.files.length || input.files.length > MAX_VARIANTS) throw new DomainError("INVALID_REQUEST", "Upload the image again from the dashboard.");
    const images: InspectedImage[] = input.files.map(file => inspectImage(file)).sort((a, b) => a.width - b.width);
    const largest = images.at(-1)!;
    // Every width must be the same picture: one type, one shape.
    for (const image of images) {
      if (image.type !== largest.type || Math.abs(image.width / image.height - largest.width / largest.height) > 0.02) throw new DomainError("INVALID_REQUEST", "The image sizes don't match. Upload it again from the dashboard.");
    }
    if (new Set(images.map(image => image.width)).size !== images.length) throw new DomainError("INVALID_REQUEST", "Upload the image again from the dashboard.");
    const details = mediaDetails(input.fields, actor);
    if (await media.countDocuments({ deletedAt: { $exists: false } }) >= MAX_MEDIA) throw new DomainError("INVALID_REQUEST", `The library holds at most ${MAX_MEDIA} images. Delete unused ones first.`);
    const id = `MED-${randomUUID()}`, extension = largest.type === "image/webp" ? "webp" : "jpg";
    const variants: MediaVariant[] = [];
    try {
      for (const image of images) {
        const key = `media/${id}/${image.width}.${extension}`;
        await bytesStore.put(key, image.bytes, image.type);
        variants.push({ width: image.width, height: image.height, bytes: image.bytes.length, key });
      }
      return await transact(`media-upload-${id}`, actor, { method: "media.upload", id }, async session => {
        const now = new Date();
        const row: Row = { _id: id, type: largest.type, width: largest.width, height: largest.height, sha256: digest(Buffer.from(largest.bytes).toString("base64")), variants, ...details, visibility: "private", createdAt: now, createdBy: actor.id, createdByName: actor.name, updatedAt: now };
        await media.insertOne(row, { session });
        await auditDecision(audit, session, actor, "media.uploaded", id, { alt: details.alt, kind: details.kind, widths: variants.map(variant => variant.width) });
        await events.insertOne({ _id: `EVT-${randomUUID()}`, type: "media.changed", public: false, applicationIds: [], createdAt: now }, { session });
        return summary(row);
      });
    } catch (error) {
      await Promise.all(variants.map(variant => bytesStore.remove(variant.key).catch(() => undefined)));
      throw error;
    }
  }

  /** One width of an image, for the public HTTP route. Private images need a valid signed link. */
  async function read(id: string, width: number, link: { exp: string | null; sig: string | null }) {
    const { store: bytesStore, key } = ready();
    const row = isMediaId(id) ? await media.findOne({ _id: id, deletedAt: { $exists: false } }) : null;
    const variant = (row?.variants as MediaVariant[] | undefined)?.find(item => item.width === width);
    if (!row || !variant) throw new DomainError("NOT_FOUND", "Image not found.");
    const isPublic = row.visibility === "public";
    if (!isPublic && !verifyMediaSignature(key, id, width, link.exp, link.sig)) throw new DomainError("NOT_FOUND", "Image not found.");
    return { stream: await bytesStore.get(variant.key), type: String(row.type), bytes: variant.bytes, isPublic, etag: `"${id}-${width}"` };
  }

  /** Makes the images a role, the careers page or a story uses public, and checks every photo of a person has consent. Runs in the publish transaction. */
  async function publishRefs(ids: string[], session: ClientSession) {
    const wanted = [...new Set(ids.filter(isMediaId))];
    if (!wanted.length) return;
    const rows = await media.find({ _id: { $in: wanted }, deletedAt: { $exists: false } }, { session }).toArray();
    if (rows.length !== wanted.length) throw new DomainError("INVALID_REQUEST", "An image used here was deleted. Choose another image, then publish.");
    const missingConsent = rows.find(row => row.kind === "person" && !row.consent?.subjectName);
    if (missingConsent) throw new DomainError("INVALID_REQUEST", "A photo of a person used here has no consent recorded. Record their consent in the media library first.");
    await media.updateMany({ _id: { $in: wanted }, visibility: { $ne: "public" } }, { $set: { visibility: "public", publishedAt: new Date() } }, { session });
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string): Promise<any> {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Staff access is required.");
    if (method === "media.list") {
      const [rows, used] = await Promise.all([media.find({ deletedAt: { $exists: false } }).sort({ createdAt: -1 }).limit(MAX_MEDIA).toArray(), usage()]);
      return { items: rows.map(row => summary(row, used.get(row._id))), max: MAX_MEDIA, storage: Boolean(store), consentMethods: CONSENT_METHODS };
    }
    const id = str(params.id);
    if (!isMediaId(id)) throw new DomainError("NOT_FOUND", "Image not found.");
    if (method === "media.update") {
      return transact(key, actor, { method, params }, async session => {
        const row = await media.findOne({ _id: id, deletedAt: { $exists: false } }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Image not found.");
        const details = mediaDetails(params, actor, row);
        // A public photo of a person can't lose its consent record while it's on the site.
        if (row.visibility === "public" && row.kind === "person" && details.kind !== "person") throw new DomainError("CONFLICT", "This photo is on the careers page. Remove it from the roles that use it before changing what it shows.");
        await media.updateOne({ _id: id }, { $set: { ...details, updatedAt: new Date(), updatedBy: actor.id, updatedByName: actor.name } }, { session });
        await auditDecision(audit, session, actor, "media.updated", id, { alt: details.alt, kind: details.kind });
        await events.insertOne({ _id: `EVT-${randomUUID()}`, type: "media.changed", public: row.visibility === "public", applicationIds: [], createdAt: new Date() }, { session });
        return summary({ ...row, ...details });
      });
    }
    if (method === "media.delete") {
      const used = (await usage()).get(id);
      if (used?.length) throw new DomainError("CONFLICT", `This image is used by ${used.map(entry => entry.name).join(", ")}. Remove it from ${used.length === 1 ? "there" : "each of them"} (and publish) first.`);
      const removed = await transact(key, actor, { method, params }, async session => {
        const row = await media.findOne({ _id: id, deletedAt: { $exists: false } }, { session });
        if (!row) throw new DomainError("NOT_FOUND", "Image not found.");
        await media.updateOne({ _id: id }, { $set: { deletedAt: new Date(), deletedBy: actor.id, visibility: "private" } }, { session });
        await auditDecision(audit, session, actor, "media.deleted", id, { alt: row.alt, kind: row.kind });
        await events.insertOne({ _id: `EVT-${randomUUID()}`, type: "media.changed", public: row.visibility === "public", applicationIds: [], createdAt: new Date() }, { session });
        return row;
      });
      // The record stays (marked deleted) for the audit trail; the bytes go once it is committed.
      if (store) await Promise.all(((removed.variants || []) as MediaVariant[]).map(variant => store!.remove(variant.key).catch(() => undefined)));
      return { id, deleted: true };
    }
    throw new DomainError("NOT_IMPLEMENTED", "Unsupported media operation.");
  }

  return { initialize, configure, ingest, read, refs, publishRefs, purgePending, supports: (method: string) => methods.has(method), execute };
}
