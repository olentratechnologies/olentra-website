import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import { digest, id, stringValue as str, token } from "../../shared/ids";
import type { Principal } from "../../shared/principal";
import { auditDecision } from "../audit/decision-audit";
import { DEFAULT_ROLE_ID, softwareEngineerContent } from "./default-content.mjs";
import { LAUNCHPAD_SEED_ID, launchpadRoles } from "./launchpad-roles.mjs";
import { PROGRAM_ID, PROGRAM_NAME } from "./legacy-program-migration";
import { normalizeAssessmentConfig } from "../assessments/assessment-config.mjs";
import {
  MAX_ROLES, RoleContentError, changedRoleFields, emptyRoleContent, normalizeRoleContent, roleMediaRefs, roleSlugProblem, rolePublishProblem, slugifyRole,
} from "./role-content.mjs";
import type { MediaRef } from "../media/media.service";
import { durationLabel, parseDuration } from "./schedule.mjs";
import { INTERN_SCHEDULES } from "./opportunities.mjs";
import { randomUUID } from "node:crypto";
import { CAREERS_METHODS, createCareersPage } from "./careers-page";

/** The media library, as roles need it: image details for pages, and making images public on publish. */
type MediaAccess = {
  refs: (ids: string[], options?: { publicOnly?: boolean }) => Promise<Record<string, MediaRef>>;
  publishRefs: (ids: string[], session: ClientSession) => Promise<void>;
};

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
export type RoleStatus = "draft" | "published" | "archived";
type PublicSettings = () => Promise<Record<string, unknown>>;
/** One published role as the careers pages receive it. */
export type CatalogRole = { id: string; slug: string; name: string; order: number; enabled: boolean; fee: number | null; stipend: number | null; payType: string; revision: number; publishedAt: string | null; content: Record<string, any>; duration: string | null; schedules: string[] };
/** `page` is the careers page's own published text (hero, why, prerequisites, general FAQ, contact). */
export type RoleCatalog = { roles: CatalogRole[]; page: Record<string, any>; media: Record<string, MediaRef>; settings: Record<string, unknown>; generatedAt: string };

export const PROGRAM_METHODS = [
  "program.list", "program.get", "program.revisions", "program.previewToken",
  "program.create", "program.saveDraft", "program.discardDraft", "program.restore", "program.reorder",
  "program.publish", "program.archive", "program.unarchive", "program.delete", "program.setTerms",
] as const;
const PREVIEW_SECONDS = 15 * 60;
const MAX_NOTE = 500;
const MAX_REVISIONS_LISTED = 100;

/**
 * A role's own intake terms; null fields use the shared settings. `duration` is the label shown to
 * applicants; `schedules` empty means both schedules.
 */
export function roleTerms(row: Row | null | undefined) {
  const spec = parseDuration(row?.terms?.durationSpec);
  const schedules = Array.isArray(row?.terms?.schedules) ? row.terms.schedules.filter((id: unknown) => INTERN_SCHEDULES.some(schedule => schedule.id === id)) : [];
  return { durationSpec: spec, duration: spec ? durationLabel(spec) : null, schedules, scheduleRevision: typeof row?.terms?.scheduleRevision === "string" ? row.terms.scheduleRevision : null };
}

/** A program row without a status predates roles: it was always live. */
export const roleStatus = (row: Row | null | undefined): RoleStatus => row?.status === "draft" || row?.status === "archived" ? row.status : "published";
/** Whether visitors can see the role (and apply, when it is also switched on). */
export const isPublicRole = (row: Row | null | undefined) => roleStatus(row) === "published";

function content(value: unknown) {
  try { return normalizeRoleContent(value); }
  catch (error) { if (error instanceof RoleContentError) throw new DomainError("INVALID_REQUEST", error.message); throw error; }
}
const versionOf = (params: Record<string, any>) => {
  const version = Number(params.expectedVersion);
  if (!Number.isSafeInteger(version) || version < 1) throw new DomainError("INVALID_REQUEST", "Reload this role before changing it.");
  return version;
};
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "string" ? value : null;

/**
 * Internship roles ("programs"): many roles, each with draft and published content,
 * immutable published revisions and an audit trail. Operational switches (open,
 * fee, stipend) stay on `program.configure` and apply immediately.
 */
export function createPrograms({ collection, transact, publicSettings, onChange, media }: {
  collection: (name: string) => Collection<Row>; transact: Tx; publicSettings: PublicSettings; onChange: () => void; media?: MediaAccess;
}) {
  const mediaFor = async (contents: unknown[], publicOnly = false) => media ? media.refs(contents.flatMap(content => roleMediaRefs(content)), { publicOnly }) : {};
  const programs = collection("programs"), contents = collection("program_content"), revisions = collection("program_revisions"), previews = collection("program_previews");
  const applications = collection("applications"), interns = collection("interns"), audit = collection("staff_audit"), events = collection("events");
  const methods = new Set<string>([...PROGRAM_METHODS, ...CAREERS_METHODS]);
  let catalogCache: { data: RoleCatalog; etag: string } | null = null;

  async function initialize() {
    await Promise.all([
      programs.createIndex({ order: 1, _id: 1 }),
      revisions.createIndex({ programId: 1, revision: -1 }),
      previews.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      careers.initialize(),
    ]);
  }

  /**
   * Gives the original Software Engineer Intern role its content and first revision, once.
   * Idempotent and safe to run on every boot (and from two processes at once); it never
   * touches the role's operational fields (open, fee, stipend).
   */
  async function seed() {
    const now = new Date();
    const program = await programs.findOne({ _id: PROGRAM_ID });
    const seeded = { ...softwareEngineerContent(), name: typeof program?.name === "string" && program.name ? program.name : PROGRAM_NAME };
    await contents.updateOne({ _id: PROGRAM_ID }, { $setOnInsert: { draft: seeded, published: seeded, createdAt: now, updatedAt: now } }, { upsert: true });
    await revisions.updateOne({ _id: `${PROGRAM_ID}:1` }, { $setOnInsert: { programId: PROGRAM_ID, revision: 1, content: seeded, note: "Imported from the original careers page.", publishedAt: now, publishedBy: "system", publishedByName: "System" } }, { upsert: true });
    await programs.updateOne({ _id: PROGRAM_ID, status: { $exists: false } }, { $set: { status: "published", order: 0, version: 1, publishedRevision: 1, publishedAt: now, publishedByName: "System", draftDirty: false, updatedAt: now, updatedByName: "System" } });
    await seedLaunchpadRoles(now);
    await backfillRoleRefs();
    await careers.seed();
  }

  /**
   * Adds the Business Development, Social Media & Creative Content and SEO & Organic Growth roles
   * once, as closed drafts with their own length, schedule and Day-1 assignment. Staff review and
   * publish them from the dashboard. A role that already exists is left alone, and after the first
   * run nothing is re-created (so deleting one of them sticks).
   */
  async function seedLaunchpadRoles(now: Date) {
    const settings = collection("settings");
    if (await settings.findOne({ _id: LAUNCHPAD_SEED_ID }, { projection: { _id: 1 } })) return;
    const [last] = await programs.find({}, { projection: { order: 1 } }).sort({ order: -1 }).limit(1).toArray();
    let order = Number(last?.order ?? -1);
    for (const role of launchpadRoles()) {
      order += 1;
      const draft = normalizeRoleContent(role.content);
      const created = await programs.updateOne({ _id: role.id }, { $setOnInsert: {
        name: draft.name, status: "draft", enabled: false, fee: 0, stipend: 0, order, version: 1, publishedRevision: 0, draftDirty: true,
        terms: { ...role.terms, scheduleRevision: randomUUID() }, createdAt: now, createdBy: "system", createdByName: "System", updatedAt: now, updatedByName: "System",
      } }, { upsert: true });
      // Someone already made a role at this address: keep theirs, content and assignment included.
      if (!created.upsertedCount) continue;
      await contents.updateOne({ _id: role.id }, { $setOnInsert: { draft, published: null, createdAt: now, updatedAt: now } }, { upsert: true });
      const { title, brief } = role.assignment;
      await settings.updateOne({ _id: `assessment:${role.id}` }, { $setOnInsert: { title, brief, ...normalizeAssessmentConfig(role.assignment), updatedAt: now.toISOString() } }, { upsert: true });
    }
    await settings.updateOne({ _id: LAUNCHPAD_SEED_ID }, { $setOnInsert: { seededAt: now } }, { upsert: true });
  }

  /**
   * Fills in what older records lack, once: each role's published accent (for badges and charts),
   * and the role id on projects that only stored the role's name.
   */
  async function backfillRoleRefs() {
    const roles = await programs.find({}, { projection: { name: 1, accent: 1 } }).toArray();
    const projects = collection("projects");
    for (const role of roles) {
      if (!role.accent) {
        const doc = await contents.findOne({ _id: role._id }, { projection: { "published.accent": 1, "draft.accent": 1 } });
        const accent = doc?.published?.accent || doc?.draft?.accent;
        if (typeof accent === "string") await programs.updateOne({ _id: role._id, accent: { $exists: false } }, { $set: { accent } });
      }
      if (role.name) await projects.updateMany({ programId: { $exists: false }, program: role.name }, { $set: { programId: role._id } });
    }
  }

  function invalidate() { catalogCache = null; }

  const summary = (row: Row, card: Record<string, any> | null | undefined, counts: { applications?: number; interns?: number } = {}) => ({
    id: row._id, slug: row._id, name: String(row.name || row._id), status: roleStatus(row), order: Number(row.order ?? 0), version: Number(row.version ?? 1),
    enabled: row.enabled === true, fee: row.fee ?? null, stipend: row.stipend ?? null, payType: row.payType === "commission" ? "commission" : "stipend",
    publishedRevision: Number(row.publishedRevision || 0), publishedAt: iso(row.publishedAt), publishedBy: String(row.publishedByName || ""),
    updatedAt: iso(row.updatedAt), updatedBy: String(row.updatedByName || ""), hasUnpublishedChanges: row.draftDirty === true,
    draftName: String(card?.name || row.name || ""), summary: String(card?.summary || ""), art: String(card?.art || ""), accent: String(card?.accent || ""), coverImageId: String(card?.coverImageId || ""),
    applications: counts.applications ?? 0, interns: counts.interns ?? 0,
    terms: roleTerms(row),
  });

  async function find(programId: string, session?: ClientSession) {
    const row = await programs.findOne({ _id: programId }, { session });
    if (!row) throw new DomainError("NOT_FOUND", "This internship role no longer exists.");
    return row;
  }
  async function contentOf(programId: string, session?: ClientSession) {
    const row = await contents.findOne({ _id: programId }, { session });
    if (row) return row;
    // Only the original role can lack a content document (before its seed ran).
    if (programId === DEFAULT_ROLE_ID) { const seeded = softwareEngineerContent(); return { _id: programId, draft: seeded, published: seeded } as Row; }
    throw new DomainError("NOT_FOUND", "This role's content is missing. Reload and try again.");
  }
  /** Moves the version on (optimistic lock); fails if someone else changed the role meanwhile. */
  async function bump(programId: string, expected: number, set: Document, session: ClientSession) {
    const row = await programs.findOneAndUpdate({ _id: programId, version: expected }, { $set: set, $inc: { version: 1 } }, { session, returnDocument: "after" });
    if (row) return row;
    await find(programId, session);
    throw new DomainError("CONFLICT", "Someone else changed this role. Reload to see their changes, then try again.");
  }
  async function changed(session: ClientSession) {
    await events.insertOne({ _id: id("EVT"), type: "program.changed", public: true, applicationIds: [], createdAt: new Date() }, { session });
  }
  const stamp = (actor: Principal) => ({ updatedAt: new Date(), updatedBy: actor.id, updatedByName: actor.name });
  const after = <T>(result: T) => { invalidate(); onChange(); return result; };
  const careers = createCareersPage({ collection, transact, media, changed, after });

  async function detail(programId: string) {
    const [row, doc, history, [counts]] = await Promise.all([
      find(programId), contentOf(programId),
      revisions.find({ programId }, { projection: { content: 0 } }).sort({ revision: -1 }).limit(MAX_REVISIONS_LISTED).toArray(),
      countsFor([programId]),
    ]);
    return {
      ...summary(row, doc.draft, counts?.[programId]),
      draft: doc.draft, published: doc.published ?? null, media: await mediaFor([doc.draft, doc.published]),
      revisions: history.map(entry => ({ revision: Number(entry.revision), note: String(entry.note || ""), publishedAt: iso(entry.publishedAt), publishedBy: String(entry.publishedByName || "") })),
    };
  }
  async function countsFor(ids?: string[]) {
    const match = ids ? { programId: { $in: ids } } : {};
    const [apps, active] = await Promise.all([
      // Test accounts never count towards a role's numbers.
      applications.aggregate([{ $match: { ...match, test: { $ne: true } } }, { $group: { _id: "$programId", count: { $sum: 1 } } }]).toArray(),
      interns.aggregate([{ $match: { ...match, status: "Active", test: { $ne: true } } }, { $group: { _id: "$programId", count: { $sum: 1 } } }]).toArray(),
    ]);
    const result: Record<string, { applications: number; interns: number }> = {};
    for (const row of apps) if (typeof row._id === "string") (result[row._id] ||= { applications: 0, interns: 0 }).applications = row.count;
    for (const row of active) if (typeof row._id === "string") (result[row._id] ||= { applications: 0, interns: 0 }).interns = row.count;
    return [result];
  }

  /** The published roles and the public intake window, for the careers pages. Cached until a role changes. */
  async function catalog() {
    if (catalogCache) return catalogCache;
    const [rows, settings, page] = await Promise.all([
      programs.find({ status: { $nin: ["draft", "archived"] } }).sort({ order: 1, _id: 1 }).toArray(),
      publicSettings(),
      careers.published(),
    ]);
    const docs = rows.length ? await contents.find({ _id: { $in: rows.map(row => row._id) } }, { projection: { published: 1 } }).toArray() : [];
    const byId = new Map(docs.map(doc => [doc._id, doc.published]));
    const roles = rows.flatMap((row): CatalogRole[] => {
      const published = byId.get(row._id) ?? (row._id === DEFAULT_ROLE_ID ? softwareEngineerContent() : null);
      if (!published) return [];
      const terms = roleTerms(row);
      return [{ id: row._id, slug: row._id, name: String(row.name || published.name), order: Number(row.order ?? 0), enabled: row.enabled === true, fee: row.fee ?? null, stipend: row.stipend ?? null, payType: row.payType === "commission" ? "commission" : "stipend", revision: Number(row.publishedRevision || 1), publishedAt: iso(row.publishedAt), content: published, duration: terms.duration, schedules: terms.schedules }];
    });
    // Only images that are public; a published role's images became public when it was published.
    const [roleMedia, pageMedia] = await Promise.all([mediaFor(roles.map(role => role.content), true), careers.publishedMedia(page)]);
    const data: RoleCatalog = { roles, page, media: { ...roleMedia, ...pageMedia }, settings, generatedAt: new Date().toISOString() };
    catalogCache = { data, etag: `"${digest(JSON.stringify({ roles, page, settings, media: data.media })).slice(0, 32)}"` };
    return catalogCache;
  }

  /** One role's unpublished draft, for a staff member's preview link. */
  async function preview(previewToken: string) {
    const grant = previewToken ? await previews.findOne({ _id: digest(previewToken) }) : null;
    const expiresAt = grant?.expiresAt instanceof Date ? grant.expiresAt.getTime() : Date.parse(String(grant?.expiresAt || ""));
    if (!grant || !(expiresAt > Date.now())) throw new DomainError("NOT_FOUND", "This preview link has expired. Open a new preview from the dashboard.");
    const page = await careers.preview(grant);
    if (page) return { ...page, settings: await publicSettings() };
    const [row, doc, settings] = await Promise.all([find(String(grant.programId)), contentOf(String(grant.programId)), publicSettings()]);
    return { role: { id: row._id, slug: row._id, name: String(doc.draft?.name || row.name), order: Number(row.order ?? 0), enabled: row.enabled === true, fee: row.fee ?? null, stipend: row.stipend ?? null, payType: row.payType === "commission" ? "commission" : "stipend", status: roleStatus(row), revision: Number(row.publishedRevision || 0), content: doc.draft, preview: true, duration: roleTerms(row).duration, schedules: roleTerms(row).schedules }, media: await mediaFor([doc.draft]), settings };
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string): Promise<any> {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Staff access is required.");
    if (careers.supports(method)) return careers.execute(method, params, actor, key);
    const programId = str(params.id);

    if (method === "program.list") {
      const [rows, [counts]] = await Promise.all([programs.find({}).sort({ order: 1, _id: 1 }).toArray(), countsFor()]);
      const cards = rows.length ? await contents.find({ _id: { $in: rows.map(row => row._id) } }, { projection: { "draft.name": 1, "draft.summary": 1, "draft.art": 1, "draft.accent": 1, "draft.coverImageId": 1 } }).toArray() : [];
      const cardById = new Map(cards.map(doc => [doc._id, doc.draft]));
      return { items: rows.map(row => summary(row, cardById.get(row._id) ?? (row._id === DEFAULT_ROLE_ID ? softwareEngineerContent() : null), counts?.[row._id])), max: MAX_ROLES };
    }
    if (method === "program.get") return detail(programId);
    if (method === "program.revisions") {
      await find(programId);
      const rows = await revisions.find({ programId }, { projection: { content: 0 } }).sort({ revision: -1 }).limit(MAX_REVISIONS_LISTED).toArray();
      return { items: rows.map(entry => ({ revision: Number(entry.revision), note: String(entry.note || ""), publishedAt: iso(entry.publishedAt), publishedBy: String(entry.publishedByName || "") })) };
    }
    if (method === "program.previewToken") {
      const row = await find(programId);
      if (roleStatus(row) === "archived") throw new DomainError("CONFLICT", "Restore this role before previewing it.");
      const value = token(), expiresAt = new Date(Date.now() + PREVIEW_SECONDS * 1000);
      await previews.insertOne({ _id: digest(value), programId, createdBy: actor.id, expiresAt });
      return { token: value, slug: row._id, expiresAt: expiresAt.toISOString() };
    }

    if (method === "program.create") {
      const name = str(params.name);
      const slug = str(params.slug) || slugifyRole(name);
      const problem = roleSlugProblem(slug);
      if (problem) throw new DomainError("INVALID_REQUEST", problem);
      const copyFrom = str(params.copyFrom);
      const result = await transact(key, actor, { method, params }, async session => {
        if (await programs.countDocuments({}, { session }) >= MAX_ROLES) throw new DomainError("INVALID_REQUEST", `Keep at most ${MAX_ROLES} internship roles. Archive or delete one first.`);
        if (await programs.findOne({ _id: slug }, { session })) throw new DomainError("CONFLICT", `A role already uses the web address “${slug}”. Choose another.`);
        const source = copyFrom ? (await contentOf(copyFrom, session)).draft : emptyRoleContent(name);
        const draft = content({ ...source, name });
        const [last] = await programs.find({}, { session }).sort({ order: -1 }).limit(1).toArray();
        const now = new Date();
        const row: Row = {
          _id: slug, name: draft.name, status: "draft", enabled: false, fee: null, stipend: null, order: Number(last?.order ?? -1) + 1, version: 1,
          publishedRevision: 0, draftDirty: true, createdAt: now, createdBy: actor.id, createdByName: actor.name, ...stamp(actor),
        };
        await programs.insertOne(row, { session });
        await contents.insertOne({ _id: slug, draft, published: null, createdAt: now, updatedAt: now }, { session });
        await auditDecision(audit, session, actor, "program.created", slug, { name: draft.name, ...(copyFrom ? { copiedFrom: copyFrom } : {}) });
        await changed(session);
        return summary(row, draft);
      });
      return after(result);
    }

    if (method === "program.saveDraft") {
      const expected = versionOf(params);
      const draft = content(params.draft);
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await find(programId, session);
        if (roleStatus(current) === "archived") throw new DomainError("CONFLICT", "Restore this role before editing it.");
        const doc = await contentOf(programId, session);
        const fields = changedRoleFields(doc.draft, draft);
        const dirty = changedRoleFields(doc.published, draft).length > 0;
        const row = await bump(programId, expected, { draftDirty: dirty, ...stamp(actor), ...(roleStatus(current) === "draft" ? { name: draft.name } : {}) }, session);
        await contents.updateOne({ _id: programId }, { $set: { draft, updatedAt: new Date() } }, { session, upsert: true });
        if (fields.length) await auditDecision(audit, session, actor, "program.saved", programId, { fields });
        await changed(session);
        return { ...summary(row, draft), draft };
      });
      return after({ ...result, media: await mediaFor([result.draft]) });
    }

    if (method === "program.discardDraft" || method === "program.restore") {
      const expected = versionOf(params);
      const revision = Number(params.revision);
      if (method === "program.restore" && (!Number.isSafeInteger(revision) || revision < 1)) throw new DomainError("INVALID_REQUEST", "Choose a published revision to restore.");
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await find(programId, session);
        if (roleStatus(current) === "archived") throw new DomainError("CONFLICT", "Restore this role before editing it.");
        const doc = await contentOf(programId, session);
        let draft: any;
        if (method === "program.discardDraft") {
          if (!doc.published) throw new DomainError("CONFLICT", "This role has never been published, so there is nothing to go back to.");
          draft = doc.published;
        } else {
          const saved = await revisions.findOne({ _id: `${programId}:${revision}` }, { session });
          if (!saved) throw new DomainError("NOT_FOUND", `Revision ${revision} doesn't exist.`);
          draft = saved.content;
        }
        const row = await bump(programId, expected, { draftDirty: changedRoleFields(doc.published, draft).length > 0, ...stamp(actor) }, session);
        await contents.updateOne({ _id: programId }, { $set: { draft, updatedAt: new Date() } }, { session, upsert: true });
        await auditDecision(audit, session, actor, method === "program.restore" ? "program.restored" : "program.discarded", programId, method === "program.restore" ? { revision } : {});
        await changed(session);
        return { ...summary(row, draft), draft };
      });
      return after(result);
    }

    if (method === "program.publish") {
      const expected = versionOf(params);
      const note = str(params.note);
      if (note.length > MAX_NOTE) throw new DomainError("INVALID_REQUEST", `Keep “What changed” to ${MAX_NOTE} characters.`);
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await find(programId, session);
        if (roleStatus(current) === "archived") throw new DomainError("CONFLICT", "Restore this role before publishing it.");
        const doc = await contentOf(programId, session);
        // Content saved before a validation rule tightened is checked again on the way out.
        const draft = content(doc.draft);
        const problem = rolePublishProblem(draft);
        if (problem) throw new DomainError("INVALID_REQUEST", problem.message);
        const first = !Number(current.publishedRevision);
        const fields = changedRoleFields(doc.published, draft);
        if (!first && !fields.length) throw new DomainError("CONFLICT", `Nothing has changed since revision ${current.publishedRevision}.`);
        // The role's images go public with it (and photos of people must have consent).
        await media?.publishRefs(roleMediaRefs(draft), session);
        const revision = Number(current.publishedRevision || 0) + 1, now = new Date();
        await revisions.insertOne({ _id: `${programId}:${revision}`, programId, revision, content: draft, note: note || (first ? "First version." : ""), publishedAt: now, publishedBy: actor.id, publishedByName: actor.name }, { session });
        await contents.updateOne({ _id: programId }, { $set: { draft, published: draft, updatedAt: now } }, { session, upsert: true });
        const row = await bump(programId, expected, { status: "published", name: draft.name, accent: draft.accent, publishedRevision: revision, publishedAt: now, publishedBy: actor.id, publishedByName: actor.name, draftDirty: false, ...stamp(actor) }, session);
        await auditDecision(audit, session, actor, "program.published", programId, { revision, name: draft.name, fields, ...(note ? { note } : {}) });
        await changed(session);
        return { ...summary(row, draft), draft, published: draft };
      });
      return after(result);
    }

    if (method === "program.archive" || method === "program.unarchive") {
      const expected = versionOf(params);
      const archiving = method === "program.archive";
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await find(programId, session);
        if (archiving === (roleStatus(current) === "archived")) throw new DomainError("CONFLICT", archiving ? "This role is already archived." : "This role isn't archived.");
        // Archiving closes applications; restoring leaves them closed until someone opens them again.
        const status: RoleStatus = archiving ? "archived" : Number(current.publishedRevision) ? "published" : "draft";
        const row = await bump(programId, expected, { status, enabled: false, ...(archiving ? { archivedAt: new Date(), archivedByName: actor.name } : {}), ...stamp(actor) }, session);
        await auditDecision(audit, session, actor, archiving ? "program.archived" : "program.unarchived", programId, { name: current.name });
        await changed(session);
        return summary(row, null);
      });
      return after(result);
    }

    if (method === "program.delete") {
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await find(programId, session);
        if (Number(current.publishedRevision) || programId === PROGRAM_ID) throw new DomainError("CONFLICT", "A role that has been published can't be deleted, because applications and records may refer to it. Archive it instead.");
        if (await applications.countDocuments({ programId }, { session })) throw new DomainError("CONFLICT", "This role has applications (including test ones), so it can't be deleted. Archive it instead.");
        await programs.deleteOne({ _id: programId }, { session });
        await contents.deleteOne({ _id: programId }, { session });
        await revisions.deleteMany({ programId }, { session });
        await auditDecision(audit, session, actor, "program.deleted", programId, { name: current.name });
        await changed(session);
        return { id: programId, deleted: true };
      });
      return after(result);
    }

    if (method === "program.setTerms") {
      // How long this role's internship runs and which schedules it offers. Applies at once to new applications and offers.
      const rawDuration = params.duration == null || params.duration === "" ? null : params.duration;
      const spec = rawDuration === null ? null : parseDuration(rawDuration);
      if (rawDuration !== null && !spec) throw new DomainError("INVALID_REQUEST", "Choose a whole number of days, weeks or calendar months, or use the shared duration.");
      const schedules = Array.isArray(params.schedules) ? [...new Set(params.schedules.map((value: unknown) => str(value)))] : [];
      if (schedules.some(value => !INTERN_SCHEDULES.some(schedule => schedule.id === value))) throw new DomainError("INVALID_REQUEST", "Choose Part-time, Full-time or both.");
      const result = await transact(key, actor, { method, params }, async session => {
        const current = await find(programId, session);
        if (roleStatus(current) === "archived") throw new DomainError("CONFLICT", "Restore this role before changing it.");
        const terms = { ...(spec ? { durationSpec: spec } : {}), schedules: schedules.length === INTERN_SCHEDULES.length ? [] : schedules, scheduleRevision: randomUUID() };
        await programs.updateOne({ _id: programId }, { $set: { terms, ...stamp(actor) } }, { session });
        await auditDecision(audit, session, actor, "program.termsSet", programId, { duration: spec ? durationLabel(spec) : "shared", schedules: terms.schedules, before: roleTerms(current) });
        await changed(session);
        return summary({ ...current, terms }, null);
      });
      return after(result);
    }

    if (method === "program.reorder") {
      const ids = Array.isArray(params.ids) ? params.ids.map((value: unknown) => str(value)) : [];
      if (!ids.length || new Set(ids).size !== ids.length) throw new DomainError("INVALID_REQUEST", "List every role once, in the new order.");
      const result = await transact(key, actor, { method, params }, async session => {
        const all = (await programs.find({}, { session, projection: { _id: 1 } }).toArray()).map(row => row._id);
        if (all.length !== ids.length || all.some(value => !ids.includes(value))) throw new DomainError("CONFLICT", "The list of roles changed. Reload and try again.");
        // Order is presentation only, so it doesn't move a role's version (and won't interrupt an open editor).
        for (const [index, value] of ids.entries()) await programs.updateOne({ _id: value }, { $set: { order: index } }, { session });
        await auditDecision(audit, session, actor, "program.reordered", "programs", { ids });
        await changed(session);
        return { ids };
      });
      return after(result);
    }
    throw new DomainError("NOT_IMPLEMENTED", "Unsupported role operation.");
  }

  return { initialize, seed, invalidate, catalog, preview, supports: (method: string) => methods.has(method), execute };
}
