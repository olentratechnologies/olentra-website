import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { digest, stringValue as str, token } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { auditDecision } from "../audit/decision-audit";
import type { MediaRef } from "../media/media.service";
import { CareersContentError, careersMediaRefs, defaultCareersContent, normalizeCareersContent } from "./careers-content.mjs";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
type MediaAccess = {
  refs: (ids: string[], options?: { publicOnly?: boolean }) => Promise<Record<string, MediaRef>>;
  publishRefs: (ids: string[], session: ClientSession) => Promise<void>;
};

export const CAREERS_PAGE_ID = "careers";
export const CAREERS_METHODS = [
  "program.careers.get", "program.careers.previewToken",
  "program.careers.saveDraft", "program.careers.discardDraft", "program.careers.restore", "program.careers.publish",
] as const;
const SECTIONS = ["hero", "roles", "why", "prerequisites", "faq", "contactEmail"] as const;
const PREVIEW_SECONDS = 15 * 60;
const MAX_NOTE = 500;
const MAX_REVISIONS_LISTED = 100;

/** Which sections differ, for the audit trail and "nothing changed" checks. */
export function changedCareersSections(before: unknown, after: unknown) {
  const a = (before || {}) as Record<string, unknown>, b = (after || {}) as Record<string, unknown>;
  return SECTIONS.filter(key => JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null));
}
function content(value: unknown) {
  try { return normalizeCareersContent(value); }
  catch (error) { if (error instanceof CareersContentError) throw new DomainError("INVALID_REQUEST", error.message); throw error; }
}
const versionOf = (params: Record<string, any>) => {
  const version = Number(params.expectedVersion);
  if (!Number.isSafeInteger(version) || version < 1) throw new DomainError("INVALID_REQUEST", "Reload the careers page editor before changing it.");
  return version;
};
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "string" ? value : null;

/**
 * The careers page's own text (hero, roles heading, "Why choose Olentra", prerequisites, general
 * FAQ, contact email), drafted and published like a role: one document, immutable published revisions, an
 * audit trail and 15-minute preview links.
 */
export function createCareersPage({ collection, transact, media, changed, after }: {
  collection: (name: string) => Collection<Row>; transact: Tx; media?: MediaAccess;
  changed: (session: ClientSession) => Promise<unknown>; after: <T>(result: T) => T;
}) {
  const pages = collection("site_content"), revisions = collection("site_content_revisions"), previews = collection("program_previews"), audit = collection("staff_audit");
  const mediaFor = async (contents: unknown[], publicOnly = false) => media ? media.refs(contents.flatMap(value => careersMediaRefs(value)), { publicOnly }) : {};

  async function initialize() { await revisions.createIndex({ pageId: 1, revision: -1 }); }

  /** Imports today's careers page text as revision 1, once (idempotent, safe from two processes). */
  async function seed() {
    const now = new Date(), seeded = defaultCareersContent();
    await pages.updateOne({ _id: CAREERS_PAGE_ID }, { $setOnInsert: { draft: seeded, published: seeded, version: 1, publishedRevision: 1, publishedAt: now, publishedByName: "System", draftDirty: false, createdAt: now, updatedAt: now, updatedByName: "System" } }, { upsert: true });
    await revisions.updateOne({ _id: `${CAREERS_PAGE_ID}:1` }, { $setOnInsert: { pageId: CAREERS_PAGE_ID, revision: 1, content: seeded, note: "Imported from the original careers page.", publishedAt: now, publishedBy: "system", publishedByName: "System" } }, { upsert: true });
  }

  async function load(session?: ClientSession) {
    const row = await pages.findOne({ _id: CAREERS_PAGE_ID }, { session });
    if (!row) throw new DomainError("NOT_FOUND", "The careers page content isn't set up yet. Try again in a minute.");
    return row;
  }
  /** What visitors see; today's text until the first boot imports it. */
  async function published() {
    const row = await pages.findOne({ _id: CAREERS_PAGE_ID }, { projection: { published: 1 } });
    return (row?.published as Record<string, any> | undefined) ?? defaultCareersContent();
  }
  /** Media details for the published page (public images only). */
  const publishedMedia = (page: unknown) => mediaFor([page], true);

  async function bump(expected: number, set: Document, session: ClientSession) {
    const row = await pages.findOneAndUpdate({ _id: CAREERS_PAGE_ID, version: expected }, { $set: set, $inc: { version: 1 } }, { session, returnDocument: "after" });
    if (row) return row;
    await load(session);
    throw new DomainError("CONFLICT", "Someone else changed the careers page. Reload to see their changes, then try again.");
  }
  const stamp = (actor: Principal) => ({ updatedAt: new Date(), updatedBy: actor.id, updatedByName: actor.name });
  const summary = (row: Row) => ({
    version: Number(row.version ?? 1), publishedRevision: Number(row.publishedRevision || 0), publishedAt: iso(row.publishedAt), publishedBy: String(row.publishedByName || ""),
    updatedAt: iso(row.updatedAt), updatedBy: String(row.updatedByName || ""), hasUnpublishedChanges: row.draftDirty === true,
  });
  async function detail() {
    const [row, history] = await Promise.all([
      load(),
      revisions.find({ pageId: CAREERS_PAGE_ID }, { projection: { content: 0 } }).sort({ revision: -1 }).limit(MAX_REVISIONS_LISTED).toArray(),
    ]);
    return {
      ...summary(row), draft: row.draft, published: row.published ?? null, media: await mediaFor([row.draft, row.published]),
      revisions: history.map(entry => ({ revision: Number(entry.revision), note: String(entry.note || ""), publishedAt: iso(entry.publishedAt), publishedBy: String(entry.publishedByName || "") })),
    };
  }

  /** The draft for a staff preview link, or null when the grant isn't for this page. */
  async function preview(grant: Document) {
    if (grant.kind !== "careers") return null;
    const row = await load();
    return { page: row.draft, media: await mediaFor([row.draft]) };
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal, key: string): Promise<any> {
    if (method === "program.careers.get") return detail();

    if (method === "program.careers.previewToken") {
      const value = token(), expiresAt = new Date(Date.now() + PREVIEW_SECONDS * 1000);
      await previews.insertOne({ _id: digest(value), kind: "careers", createdBy: actor.id, expiresAt });
      return { token: value, path: "/careers/intern", expiresAt: expiresAt.toISOString() };
    }

    if (method === "program.careers.saveDraft") {
      const expected = versionOf(params);
      const draft = content(params.draft);
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await load(session);
        const fields = changedCareersSections(current.draft, draft);
        const row = await bump(expected, { draft, draftDirty: changedCareersSections(current.published, draft).length > 0, ...stamp(actor) }, session);
        if (fields.length) await auditDecision(audit, session, actor, "program.careersSaved", CAREERS_PAGE_ID, { fields });
        return { ...summary(row), draft };
      });
      return after({ ...result, media: await mediaFor([result.draft]) });
    }

    if (method === "program.careers.discardDraft" || method === "program.careers.restore") {
      const expected = versionOf(params);
      const restoring = method === "program.careers.restore";
      const revision = Number(params.revision);
      if (restoring && (!Number.isSafeInteger(revision) || revision < 1)) throw new DomainError("INVALID_REQUEST", "Choose a published revision to restore.");
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await load(session);
        let draft: any = current.published;
        if (restoring) {
          const saved = await revisions.findOne({ _id: `${CAREERS_PAGE_ID}:${revision}` }, { session });
          if (!saved) throw new DomainError("NOT_FOUND", "That revision no longer exists.");
          draft = saved.content;
        }
        const row = await bump(expected, { draft, draftDirty: changedCareersSections(current.published, draft).length > 0, ...stamp(actor) }, session);
        await auditDecision(audit, session, actor, restoring ? "program.careersRestored" : "program.careersDiscarded", CAREERS_PAGE_ID, restoring ? { revision } : {});
        return { ...summary(row), draft };
      });
      return after({ ...result, media: await mediaFor([result.draft]) });
    }

    if (method === "program.careers.publish") {
      const expected = versionOf(params);
      const note = str(params.note);
      if (note.length > MAX_NOTE) throw new DomainError("INVALID_REQUEST", `Keep “What changed” to ${MAX_NOTE} characters.`);
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await load(session);
        // Content saved before a validation rule tightened is checked again on the way out.
        const draft = content(current.draft);
        const fields = changedCareersSections(current.published, draft);
        if (!fields.length) throw new DomainError("CONFLICT", `Nothing has changed since revision ${current.publishedRevision}.`);
        await media?.publishRefs(careersMediaRefs(draft), session);
        const revision = Number(current.publishedRevision || 0) + 1, now = new Date();
        await revisions.insertOne({ _id: `${CAREERS_PAGE_ID}:${revision}`, pageId: CAREERS_PAGE_ID, revision, content: draft, note, publishedAt: now, publishedBy: actor.id, publishedByName: actor.name }, { session });
        const row = await bump(expected, { draft, published: draft, publishedRevision: revision, publishedAt: now, publishedBy: actor.id, publishedByName: actor.name, draftDirty: false, ...stamp(actor) }, session);
        await auditDecision(audit, session, actor, "program.careersPublished", CAREERS_PAGE_ID, { revision, fields, ...(note ? { note } : {}) });
        await changed(session);
        return { ...summary(row), draft, published: draft };
      });
      return after({ ...result, media: await mediaFor([result.draft]) });
    }
    throw new DomainError("NOT_IMPLEMENTED", "Unsupported careers page operation.");
  }

  return { initialize, seed, published, publishedMedia, preview, supports: (method: string) => (CAREERS_METHODS as readonly string[]).includes(method), execute };
}
