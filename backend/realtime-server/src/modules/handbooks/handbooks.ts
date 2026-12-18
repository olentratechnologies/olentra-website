import { projectHandoverTemplate } from "./project-handover";
import { dataScope, rowInScope, type DataScope } from "../../shared/test-scope";
import { createHash, randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { batchParam, compareBatches } from "../programs/batches";

/**
 * Intern handbooks: admins write a handbook (Markdown), aim it at batches and schedules, and publish
 * numbered versions. Interns from offer acceptance onward read it in the portal and acknowledge it
 * with their typed name; until they do, a "locking" handbook holds back their work (see
 * HANDBOOK_GATED_METHODS). A minor fix keeps earlier acknowledgements valid; an important change
 * (and the first publish) raises `requiredVersion`, so everyone acknowledges again.
 *
 * Collections: handbooks (one row per handbook, with the editor's draft), handbook_versions
 * (immutable published text), handbook_progress (per intern: invited, opened, read to the end,
 * reminded) and handbook_acknowledgements (immutable: one row per intern per acknowledged version).
 */
export const MAX_HANDBOOKS = 20;
export const MAX_HANDBOOK_BODY = 100_000;
export const MAX_HANDBOOK_REMINDERS = 500;
/** A manual reminder reaches the same intern at most once an hour. */
export const HANDBOOK_REMINDER_GAP_MS = 3600_000;
export const HANDBOOK_SCHEDULES = ["full_time", "part_time"] as const;
/** Intern actions that wait until every locking handbook is acknowledged. */
export const HANDBOOK_GATED_METHODS = new Set(["onboarding.submit", "task.start", "submission.create", "worklog.submit"]);
const CLOSED_APPLICATION = ["Withdrawn", "Declined", "Rejected"];
/** Invitation emails are queued in small transactions, so a big audience never makes one huge write. */
const INVITE_CHUNK = 50;

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
type Delivery = { status: "queued" | "retrying" | "sent" | "failed" | "skipped"; at: string; error: string | null };
export type HandbookStage = "Offer accepted" | "Onboarding submitted" | "Active intern" | "Completed";
export type HandbookMember = { applicationId: string; name: string; email: string; batch: string; scheduleId: string; program: string; programId: string; stage: HandbookStage; readOnly: boolean };
export type HandbookStatus = "Not opened" | "Opened" | "Read" | "Acknowledged" | "Needs re-acknowledging";
/** Who a handbook is for. An empty list means everyone on that dimension. */
type Audience = { batches: string[]; schedules: string[]; programIds: string[] };

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "string" ? value : "";
const progressId = (handbookId: string, applicationId: string) => `HBP-${handbookId}-${applicationId}`;
const versionId = (handbookId: string, version: number) => `HBV-${handbookId}-${version}`;
const ackId = (handbookId: string, version: number, applicationId: string) => `HBA-${handbookId}-${version}-${applicationId}`;
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Validates what an admin saves. Exported for tests. */
export function validateHandbook(input: Record<string, any>) {
  const title = text(input.title);
  if (!title || title.length > 160) throw new DomainError("INVALID_REQUEST", "Give the handbook a title of up to 160 characters.");
  const summary = text(input.summary);
  if (summary.length > 300) throw new DomainError("INVALID_REQUEST", "Keep the summary to 300 characters.");
  const body = typeof input.body === "string" ? input.body.replace(/\r\n?/g, "\n") : "";
  if (body.length > MAX_HANDBOOK_BODY) throw new DomainError("INVALID_REQUEST", "The handbook can be at most 100,000 characters.");
  const raw = input.audience && typeof input.audience === "object" ? input.audience : {};
  const batches = Array.isArray(raw.batches) ? [...new Set(raw.batches.map(text).filter(Boolean))] as string[] : [];
  if (batches.length > 50 || batches.some(batch => batch.length > 120)) throw new DomainError("INVALID_REQUEST", "Choose up to 50 batches.");
  let schedules = Array.isArray(raw.schedules) ? [...new Set(raw.schedules.filter((value: unknown) => (HANDBOOK_SCHEDULES as readonly unknown[]).includes(value)))] as string[] : [];
  // Both schedules is the same as everyone.
  if (schedules.length === HANDBOOK_SCHEDULES.length) schedules = [];
  // Internship roles, by id (e.g. a Sales handbook). None chosen means every role.
  const programIds = Array.isArray(raw.programIds) ? [...new Set(raw.programIds.map(text).filter((id: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && id.length <= 60))] as string[] : [];
  if (programIds.length > 50) throw new DomainError("INVALID_REQUEST", "Choose up to 50 roles.");
  const requireAck = input.requireAck !== false;
  return { title, summary, body, audience: { batches: batches.sort(), schedules, programIds: programIds.sort() } as Audience, requireAck, lockWork: requireAck && input.lockWork !== false };
}

/** Whether a handbook is aimed at this intern (no batches / schedules / roles chosen means everyone). */
export function inAudience(handbook: Document, member: Pick<HandbookMember, "batch" | "scheduleId"> & { programId?: string }) {
  const batches: string[] = handbook.audience?.batches || [], schedules: string[] = handbook.audience?.schedules || [], roles: string[] = handbook.audience?.programIds || [];
  return (!batches.length || batches.includes(member.batch)) && (!schedules.length || schedules.includes(member.scheduleId)) && (!roles.length || roles.includes(member.programId || ""));
}

/** Whether a handbook reaches interns on this schedule (no schedule chosen, or aimed at both, means yes). */
export function reachesSchedule(handbook: Document, schedule: string | null) {
  const schedules: string[] = handbook.audience?.schedules || [];
  return !schedule || !schedules.length || schedules.includes(schedule);
}
/** Whether a handbook reaches interns in this batch (no batch chosen, or aimed at every batch, means yes). */
export function reachesBatch(handbook: Document, batch: string | null) {
  const batches: string[] = handbook.audience?.batches || [];
  return !batch || !batches.length || batches.includes(batch);
}
const otherSchedule = (schedule: string) => (schedule === "full_time" ? "part_time" : "full_time");
const scheduleName = (schedule: string) => (schedule === "full_time" ? "Full-time" : "Part-time");

/** Where an intern stands on one handbook, given the highest version they acknowledged (0 = never). */
export function handbookStatus(handbook: Document, progress: Document | null | undefined, ackVersion: number): HandbookStatus {
  if (handbook.requireAck && ackVersion > 0) return ackVersion >= Number(handbook.requiredVersion || 0) ? "Acknowledged" : "Needs re-acknowledging";
  if (progress?.readVersion && Number(progress.readVersion) >= Number(handbook.version || 0)) return "Read";
  return progress?.openedAt ? "Opened" : "Not opened";
}

export function createHandbooks({ collection, transact, enqueue }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  enqueue: (payload: Record<string, string>, session: ClientSession) => Promise<unknown>;
}) {
  const handbooks = collection("handbooks"), versions = collection("handbook_versions"), progress = collection("handbook_progress"), acks = collection("handbook_acknowledgements");
  const applications = collection("applications"), offers = collection("offers"), interns = collection("interns"), onboarding = collection("onboarding");
  const notifications = collection("notifications"), settings = collection("settings"), audit = collection("staff_audit");

  /**
   * Everyone a handbook can be aimed at: an accepted offer or a joined application, still open, not
   * dropped. The batch is the intern's own (admins can move interns) and falls back to the application's.
   */
  /** scope "any" (sweeps, one intern's own view) includes everyone; admin lists pass the current mode. */
  async function members(ids?: string[], session?: ClientSession, scope: DataScope | "any" = "any"): Promise<HandbookMember[]> {
    const opts = session ? { session } : {};
    const [accepted, joined] = await Promise.all([
      offers.find({ status: "Accepted", ...(ids ? { applicationId: { $in: ids } } : {}) }, { ...opts, projection: { applicationId: 1 } }).limit(50_000).toArray(),
      applications.find({ status: "Joined", ...(ids ? { _id: { $in: ids } } : {}) }, { ...opts, projection: { _id: 1 } }).limit(50_000).toArray(),
    ]);
    const all = [...new Set([...accepted.map(row => String(row.applicationId)), ...joined.map(row => String(row._id))])];
    if (!all.length) return [];
    const [apps, internRows, forms] = await Promise.all([
      applications.find({ _id: { $in: all } }, { ...opts, projection: { name: 1, email: 1, schedule: 1, status: 1, batch: 1, program: 1, programId: 1, test: 1 } }).toArray(),
      interns.find({ applicationId: { $in: all } }, { ...opts, projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
      onboarding.find({ applicationId: { $in: all } }, { ...opts, projection: { applicationId: 1, status: 1 } }).toArray(),
    ]);
    const internBy = new Map(internRows.map(row => [String(row.applicationId), row])), formBy = new Map(forms.map(row => [String(row.applicationId), row]));
    return apps.flatMap(app => {
      const applicationId = String(app._id), intern = internBy.get(applicationId), form = formBy.get(applicationId);
      if (!app.email || CLOSED_APPLICATION.includes(String(app.status)) || intern?.status === "Dropped") return [];
      if (!rowInScope(app, scope)) return [];
      const stage: HandbookStage = intern?.status === "Completed" ? "Completed" : ["Active", "Paused"].includes(String(intern?.status)) ? "Active intern" : form?.status === "Submitted" ? "Onboarding submitted" : "Offer accepted";
      return [{ applicationId, name: String(app.name || ""), email: String(app.email), batch: text(intern?.batch) || text(app.batch), scheduleId: String(app.schedule || ""), program: String(app.program || ""), programId: String(app.programId || ""), stage, readOnly: stage === "Completed" }];
    }).sort(byName);
  }

  /** The highest acknowledged version per `${handbookId}:${applicationId}`, with its details. */
  async function bestAcks(filter: Document, session?: ClientSession) {
    const rows = await acks.find(filter, session ? { session } : {}).limit(200_000).toArray();
    const best = new Map<string, Row>();
    for (const row of rows) {
      const id = `${row.handbookId}:${row.applicationId}`, current = best.get(id);
      if (!current || Number(row.version) > Number(current.version)) best.set(id, row);
    }
    return best;
  }

  /** The published handbooks aimed at one intern, with their progress and acknowledgement. */
  async function standing(applicationId: string, session?: ClientSession) {
    const opts = session ? { session } : {};
    const [member] = await members([applicationId], session);
    if (!member) return { member: null, items: [] };
    const books = (await handbooks.find({ status: "Published" }, opts).sort({ createdAt: 1 }).toArray()).filter(row => inAudience(row, member));
    if (!books.length) return { member, items: [] };
    const ids = books.map(row => row._id);
    const [progressRows, best] = await Promise.all([
      progress.find({ _id: { $in: ids.map(id => progressId(id, applicationId)) } }, opts).toArray(),
      bestAcks({ handbookId: { $in: ids }, applicationId }, session),
    ]);
    const progressBy = new Map(progressRows.map(row => [String(row.handbookId), row]));
    const items = books.map(handbook => {
      const ack = best.get(`${handbook._id}:${applicationId}`) || null, ackVersion = Number(ack?.version || 0);
      const acknowledged = Boolean(handbook.requireAck) && ackVersion >= Number(handbook.requiredVersion || 0) && ackVersion > 0;
      const needsAck = Boolean(handbook.requireAck) && !acknowledged && !member.readOnly;
      return { handbook, progress: progressBy.get(handbook._id) || null, ack, ackVersion, acknowledged, needsAck, locks: needsAck && Boolean(handbook.lockWork) };
    });
    return { member, items };
  }
  type Item = Awaited<ReturnType<typeof standing>>["items"][number];

  /** Throws until every locking handbook aimed at this intern is acknowledged. */
  async function assertClear(applicationId: string) {
    const { items } = await standing(applicationId);
    const blocking = items.find(item => item.locks);
    if (blocking) throw new DomainError("HANDBOOK_REQUIRED", `Please read and acknowledge “${blocking.handbook.title}” in your portal first (Handbook). It only takes a few minutes.`);
  }

  /** For handbook emails: what to say, or null when the email no longer applies. */
  async function deliveryCheck(applicationId: string, handbookId: string) {
    if (!handbookId) return null;
    const { items } = await standing(applicationId);
    const item = items.find(entry => entry.handbook._id === handbookId);
    if (!item?.needsAck) return null;
    const handbook = item.handbook, updated = Number(handbook.requiredVersion) > 1;
    const noted = updated ? await versions.findOne({ _id: versionId(handbook._id, Number(handbook.requiredVersion)) }, { projection: { changeNote: 1 } }) : null;
    return { title: String(handbook.title), version: String(handbook.version), updated, changeNote: text(noted?.changeNote) };
  }

  function internSummary(item: Item) {
    const { handbook, progress: row, ack } = item;
    return {
      id: handbook._id, title: handbook.title, summary: handbook.summary || "", version: Number(handbook.version), requiredVersion: Number(handbook.requiredVersion || 0), publishedAt: iso(handbook.publishedAt),
      requireAck: Boolean(handbook.requireAck), lockWork: Boolean(handbook.lockWork), acknowledged: item.acknowledged, needsAck: item.needsAck, locks: item.locks,
      status: handbookStatus(handbook, row, item.ackVersion), readVersion: Number(row?.readVersion || 0),
      acknowledgement: ack ? { version: Number(ack.version), at: iso(ack.acknowledgedAt), name: String(ack.name || "") } : null,
    };
  }

  function adminSummary(row: Row, stats?: { audience: number; acknowledged: number }) {
    return {
      id: row._id, title: row.title, summary: row.summary || "", audience: { batches: [], schedules: [], programIds: [], ...(row.audience || {}) }, requireAck: Boolean(row.requireAck), lockWork: Boolean(row.lockWork),
      status: row.status, version: Number(row.version || 0), requiredVersion: Number(row.requiredVersion || 0), publishedAt: iso(row.publishedAt) || null,
      createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt), updatedBy: row.updatedBy || "", hasDraftChanges: Boolean(row.draftDirty), splitFrom: row.splitFrom || null,
      ...(stats ? { audienceCount: stats.audience, acknowledgedCount: stats.acknowledged } : {}),
    };
  }

  /** Batches admins can aim at, with how many interns are in each right now. */
  async function knownBatches(everyone: HandbookMember[]) {
    const [config, apps, internRows] = await Promise.all([
      settings.findOne({ _id: "program" }, { projection: { defaultBatch: 1 } }),
      applications.find({ batch: { $type: "string" } }, { projection: { batch: 1 } }).limit(100_000).toArray(),
      interns.find({ batch: { $type: "string" } }, { projection: { batch: 1 } }).limit(100_000).toArray(),
    ]);
    const counts = new Map<string, number>();
    for (const name of [text(config?.defaultBatch), ...apps.map(row => text(row.batch)), ...internRows.map(row => text(row.batch))]) if (name) counts.set(name, 0);
    for (const member of everyone) if (member.batch) counts.set(member.batch, (counts.get(member.batch) || 0) + 1);
    return [...counts].map(([name, count]) => ({ name, members: count })).sort((a, b) => compareBatches(a.name, b.name));
  }

  /** The latest handbook email per intern, from the outbox (which knows the handbook). */
  async function deliveries(handbookId: string, ids: string[], status: string) {
    const rows = await collection("outbox").find({ type: "applicantStatus", "payload.status": status, "payload.handbookId": handbookId, "payload.applicationId": { $in: ids } }, { projection: { payload: 1, status: 1, attempts: 1, lastError: 1, createdAt: 1, sentAt: 1 } }).toArray();
    const latest = new Map<string, Delivery & { queuedAt: string }>();
    for (const row of rows) {
      const state = row.status === "sent" ? "sent" : row.status === "failed" ? "failed" : row.status === "superseded" ? "skipped" : row.attempts > 0 ? "retrying" : "queued";
      const next = { status: state, queuedAt: iso(row.createdAt), at: iso(row.sentAt) || iso(row.createdAt), error: state === "failed" || state === "retrying" ? String(row.lastError || "") || null : null } as Delivery & { queuedAt: string };
      const id = String(row.payload?.applicationId), current = latest.get(id);
      if (!current || next.queuedAt > current.queuedAt) latest.set(id, next);
    }
    return latest;
  }

  /** One row per intern in a handbook's audience, for tracking and reminders. */
  async function tracking(handbook: Row, ids: string[] | null, now: number, session?: ClientSession, scope: DataScope = "real") {
    const opts = session ? { session } : {};
    const audience = (await members(ids || undefined, session, scope)).filter(member => inAudience(handbook, member));
    const applicationIds = audience.map(member => member.applicationId);
    const [progressRows, best] = await Promise.all([
      progress.find({ _id: { $in: applicationIds.map(id => progressId(handbook._id, id)) } }, opts).toArray(),
      bestAcks({ handbookId: handbook._id, ...(ids ? { applicationId: { $in: ids } } : {}) }, session),
    ]);
    const progressBy = new Map(progressRows.map(row => [String(row.applicationId), row]));
    return audience.map(member => {
      const row = progressBy.get(member.applicationId), ack = best.get(`${handbook._id}:${member.applicationId}`), ackVersion = Number(ack?.version || 0);
      const status = handbookStatus(handbook, row, ackVersion);
      const remindedAt = iso(row?.remindedAt) || null;
      const blocked = handbook.status !== "Published" ? "The handbook isn't published."
        : !handbook.requireAck ? "This handbook doesn't need an acknowledgement."
        : member.readOnly ? "Internship completed."
        : status === "Acknowledged" ? "Already acknowledged."
        : Date.parse(remindedAt || "") > now - HANDBOOK_REMINDER_GAP_MS ? "Reminded in the last hour." : null;
      return {
        ...member, status, blocked,
        openedAt: iso(row?.openedAt) || null, lastOpenedAt: iso(row?.lastOpenedAt) || null, readAt: iso(row?.readAt) || null, readVersion: Number(row?.readVersion || 0),
        invitedAt: iso(row?.invitedAt) || null, remindedAt,
        acknowledgement: ack ? { version: ackVersion, at: iso(ack.acknowledgedAt), name: String(ack.name || "") } : null,
      };
    });
  }

  /**
   * Emails everyone in a handbook's audience who hasn't been invited to its required version yet:
   * after a publish, and hourly for interns who join the audience later (a new acceptance, a batch move).
   */
  async function sweepInvites({ handbookId, now = new Date() }: { handbookId?: string; now?: Date } = {}) {
    const books = (await handbooks.find({ status: "Published", requireAck: true, ...(handbookId ? { _id: handbookId } : {}) }).toArray()).filter(row => Number(row.requiredVersion) > 0);
    if (!books.length) return 0;
    const everyone = (await members()).filter(member => !member.readOnly);
    const nowIso = now.toISOString();
    let invited = 0;
    for (const handbook of books) {
      const required = Number(handbook.requiredVersion);
      const audience = everyone.filter(member => inAudience(handbook, member));
      if (!audience.length) continue;
      const [progressRows, best] = await Promise.all([
        progress.find({ handbookId: handbook._id }, { projection: { applicationId: 1, invitedVersion: 1 } }).limit(100_000).toArray(),
        bestAcks({ handbookId: handbook._id }),
      ]);
      const invitedBy = new Map(progressRows.map(row => [String(row.applicationId), Number(row.invitedVersion || 0)]));
      const due = audience.filter(member => (invitedBy.get(member.applicationId) || 0) < required && Number(best.get(`${handbook._id}:${member.applicationId}`)?.version || 0) < required);
      for (let start = 0; start < due.length; start += INVITE_CHUNK) {
        const chunk = due.slice(start, start + INVITE_CHUNK);
        const ids = chunk.map(member => member.applicationId);
        const key = createHash("sha256").update(`handbook-invite:${handbook._id}:${required}:${ids.join(",")}`).digest("hex");
        invited += await transact(key, null, { handbookId: handbook._id, version: required, ids }, async session => {
          let count = 0;
          for (const member of chunk) {
            const id = progressId(handbook._id, member.applicationId);
            const current = await progress.findOne({ _id: id }, { session, projection: { invitedVersion: 1 } });
            if (Number(current?.invitedVersion || 0) >= required) continue;
            await progress.updateOne({ _id: id }, { $set: { invitedVersion: required, invitedAt: nowIso }, $setOnInsert: { handbookId: handbook._id, applicationId: member.applicationId } }, { session, upsert: true });
            await enqueue({ applicationId: member.applicationId, status: "handbook-published", handbookId: handbook._id, handbookVersion: String(required) }, session);
            await notifications.insertOne({ _id: `NTF-${randomUUID()}`, recipientRole: "intern", applicationId: member.applicationId, title: required > 1 ? `Updated: ${handbook.title}` : `Please read: ${handbook.title}`, body: "Read it and confirm at the end, before you start your work.", href: "/intern/portal/handbook", createdOn: nowIso }, { session });
            count++;
          }
          return count;
        });
      }
    }
    return invited;
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    const now = new Date(), nowIso = now.toISOString();

    // ---- Interns ----
    if (method === "handbook.mine" || method === "handbook.read" || method === "handbook.acknowledge") {
      if (actor?.role !== "intern" || !actor.applicationId) throw new DomainError("FORBIDDEN", "Sign in with your intern account.");
      const applicationId = actor.applicationId;
      if (method === "handbook.mine") {
        const { member, items } = await standing(applicationId);
        const pending = items.filter(item => item.needsAck).length, locked = items.some(item => item.locks);
        // "peek" is the portal's nav, banner and locks checking; it carries no handbook text.
        if (p.peek === true) return { pending, locked, handbooks: items.map(internSummary) };
        const ids = items.map(item => item.handbook._id);
        const versionRows = ids.length ? await versions.find({ handbookId: { $in: ids } }, { projection: { body: 0 } }).toArray() : [];
        const bodies = ids.length ? await versions.find({ _id: { $in: items.map(item => versionId(item.handbook._id, Number(item.handbook.version))) } }).toArray() : [];
        const bodyBy = new Map(bodies.map(row => [String(row.handbookId), String(row.body || "")]));
        return {
          pending, locked, readOnly: Boolean(member?.readOnly),
          handbooks: items.map(item => ({
            ...internSummary(item),
            body: bodyBy.get(item.handbook._id) || "",
            // When asked to acknowledge again: what changed since the version they acknowledged.
            changes: item.ackVersion > 0 && item.needsAck
              ? versionRows.filter(row => row.handbookId === item.handbook._id && Number(row.version) > item.ackVersion).sort((a, b) => Number(b.version) - Number(a.version)).slice(0, 10)
                .map(row => ({ version: Number(row.version), important: Boolean(row.important), note: String(row.changeNote || ""), publishedAt: iso(row.publishedAt) }))
              : [],
          })),
        };
      }
      const id = text(p.id), version = Number(p.version);
      if (method === "handbook.read") {
        const { items } = await standing(applicationId);
        const item = items.find(entry => entry.handbook._id === id);
        if (!item) throw new DomainError("NOT_FOUND", "This handbook isn't available to you.");
        if (version !== Number(item.handbook.version)) throw new DomainError("CONFLICT", "The handbook was just updated. Refresh the page to read the latest version.");
        const row = progressId(id, applicationId);
        await progress.updateOne({ _id: row }, { $set: { lastOpenedAt: nowIso, ...(p.end === true ? { readVersion: version, readAt: nowIso } : {}) }, $setOnInsert: { handbookId: id, applicationId } }, { upsert: true });
        await progress.updateOne({ _id: row, openedAt: { $exists: false } }, { $set: { openedAt: nowIso } });
        return { id, version, read: p.end === true || Number(item.progress?.readVersion || 0) >= version };
      }
      if (p.agree !== true) throw new DomainError("INVALID_REQUEST", "Tick the box to confirm you’ve read and understood the handbook.");
      const name = text(p.name);
      if (name.length < 2 || name.length > 120) throw new DomainError("INVALID_REQUEST", "Type your full name to sign.");
      return transact(key, actor, { method, params: p }, async session => {
        const { member, items } = await standing(applicationId, session);
        const item = items.find(entry => entry.handbook._id === id);
        if (!member || !item) throw new DomainError("NOT_FOUND", "This handbook isn't available to you.");
        if (member.readOnly) throw new DomainError("CONFLICT", "Your internship is complete, so there’s nothing to acknowledge.");
        if (!item.handbook.requireAck) throw new DomainError("CONFLICT", "This handbook doesn’t need an acknowledgement.");
        if (version !== Number(item.handbook.version)) throw new DomainError("CONFLICT", "The handbook was just updated. Please review the changes, then acknowledge again.");
        if (Number(item.progress?.readVersion || 0) < version) throw new DomainError("INVALID_REQUEST", "Scroll to the end of the handbook before you acknowledge it.");
        const _id = ackId(id, version, applicationId);
        const existing = await acks.findOne({ _id }, { session });
        const at = iso(existing?.acknowledgedAt) || nowIso;
        if (!existing) await acks.insertOne({ _id, handbookId: id, version, applicationId, title: item.handbook.title, name, accountName: actor.name, email: member.email, acknowledgedAt: nowIso }, { session });
        return { id, acknowledged: true, version, acknowledgedAt: at, name: existing ? String(existing.name) : name };
      });
    }

    // ---- Admins ----
    if (!actor || !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required for handbooks.");
    const find = async (session?: ClientSession) => {
      const row = await handbooks.findOne({ _id: text(p.id) }, session ? { session } : {});
      if (!row) throw new DomainError("NOT_FOUND", "Handbook not found.");
      return row;
    };

    if (method === "handbook.list") {
      // With a schedule or batch: only handbooks that reach it, counted over its interns.
      const schedule = p.schedule === "full_time" || p.schedule === "part_time" ? p.schedule : null, batch = batchParam(p.batch);
      const [all, everyone] = await Promise.all([handbooks.find({}).sort({ createdAt: 1 }).toArray(), members(undefined, undefined, dataScope(p, actor))]);
      const rows = all.filter(row => reachesSchedule(row, schedule) && reachesBatch(row, batch));
      const people = everyone.filter(member => (!schedule || member.scheduleId === schedule) && (!batch || member.batch === batch));
      const best = rows.length ? await bestAcks({ handbookId: { $in: rows.map(row => row._id) } }) : new Map<string, Row>();
      const items = rows.map(row => {
        const audience = people.filter(member => !member.readOnly && inAudience(row, member));
        const acknowledged = row.requireAck ? audience.filter(member => { const version = Number(best.get(`${row._id}:${member.applicationId}`)?.version || 0); return version > 0 && version >= Number(row.requiredVersion || 0); }).length : 0;
        return adminSummary(row, { audience: audience.length, acknowledged });
      });
      const live = items.filter(item => item.status === "Published");
      return {
        ...(p.includeTemplate === true ? { projectHandoverTemplate } : {}),
        items, total: items.length, published: live.length, acknowledged: live.reduce((sum, item) => sum + (item.acknowledgedCount || 0), 0),
        batches: await knownBatches(everyone), schedules: HANDBOOK_SCHEDULES, limit: MAX_HANDBOOKS, count: all.length,
      };
    }
    if (method === "handbook.get") {
      const row = await find();
      const [versionRows, ackRows] = await Promise.all([
        versions.find({ handbookId: row._id }, { projection: { body: 0 } }).sort({ version: -1 }).toArray(),
        acks.find({ handbookId: row._id }, { projection: { version: 1 } }).limit(200_000).toArray(),
      ]);
      const ackCount = new Map<number, number>();
      for (const ack of ackRows) ackCount.set(Number(ack.version), (ackCount.get(Number(ack.version)) || 0) + 1);
      const wanted = Number(p.version);
      const shown = Number.isInteger(wanted) && wanted > 0 ? await versions.findOne({ _id: versionId(row._id, wanted) }) : null;
      // The other schedule's version(s): copies of this handbook, or the handbook this one was copied from.
      const family = await handbooks.find({ $or: [{ splitFrom: row._id }, ...(row.splitFrom ? [{ _id: row.splitFrom }, { splitFrom: row.splitFrom }] : [])] }, { projection: { title: 1, audience: 1, status: 1, version: 1 } }).toArray();
      return {
        handbook: { ...adminSummary(row), body: String(row.draftBody || "") },
        related: family.filter(entry => entry._id !== row._id).map(entry => ({ id: entry._id, title: String(entry.title || ""), schedules: entry.audience?.schedules || [], status: entry.status, version: Number(entry.version || 0) })),
        versions: versionRows.map(entry => ({ version: Number(entry.version), title: String(entry.title || ""), changeNote: String(entry.changeNote || ""), important: Boolean(entry.important), publishedAt: iso(entry.publishedAt), publishedBy: String(entry.publishedByName || ""), acknowledgements: ackCount.get(Number(entry.version)) || 0 })),
        ...(shown ? { shownVersion: { version: Number(shown.version), title: String(shown.title || ""), body: String(shown.body || ""), changeNote: String(shown.changeNote || ""), publishedAt: iso(shown.publishedAt) } } : {}),
      };
    }
    if (method === "handbook.save") {
      const values = validateHandbook(p);
      const saved = await transact(key, actor, { method, params: p }, async session => {
        const { body, ...meta } = values;
        if (text(p.id)) {
          const current = await find(session);
          const published = current.version ? await versions.findOne({ _id: versionId(current._id, Number(current.version)) }, { session, projection: { body: 1 } }) : null;
          const next = { ...meta, draftBody: body, draftDirty: published ? body !== String(published.body || "") : true, updatedAt: nowIso, updatedBy: actor.name };
          await handbooks.updateOne({ _id: current._id }, { $set: next }, { session });
          await auditDecision(audit, session, actor, "handbook.saved", current._id, { title: meta.title });
          return adminSummary({ ...current, ...next });
        }
        if (await handbooks.countDocuments({}, { session }) >= MAX_HANDBOOKS) throw new DomainError("INVALID_REQUEST", `Keep at most ${MAX_HANDBOOKS} handbooks. Delete or reuse an old one.`);
        const row: Row = { _id: `HBK-${randomUUID()}`, ...meta, draftBody: body, draftDirty: true, status: "Draft", version: 0, requiredVersion: 0, createdAt: nowIso, createdBy: actor.name, updatedAt: nowIso, updatedBy: actor.name };
        await handbooks.insertOne(row, { session });
        await auditDecision(audit, session, actor, "handbook.created", row._id, { title: meta.title });
        return adminSummary(row);
      });
      // A wider audience or a switched-on acknowledgement takes effect now: invite whoever is new to it.
      if (saved.status === "Published") await sweepInvites({ handbookId: saved.id, now });
      return saved;
    }
    if (method === "handbook.publish") {
      const changeNote = text(p.changeNote);
      if (changeNote.length > 1000) throw new DomainError("INVALID_REQUEST", "Keep “What changed” to 1,000 characters.");
      const published = await transact(key, actor, { method, params: p }, async session => {
        const row = await find(session);
        if (row.status === "Archived") throw new DomainError("CONFLICT", "Restore this handbook before publishing it.");
        const body = String(row.draftBody || "");
        if (!body.trim()) throw new DomainError("INVALID_REQUEST", "Write the handbook before publishing it.");
        const first = !Number(row.version);
        const important = first || p.important === true;
        if (!first && !row.draftDirty && !important) throw new DomainError("CONFLICT", `Nothing has changed since version ${row.version}.`);
        const version = Number(row.version || 0) + 1;
        const requiredVersion = important ? version : Number(row.requiredVersion || version);
        // A schedule's own version going live for the first time takes that schedule off the shared original.
        let narrowedOriginal: string | null = null;
        const mine: string[] = row.audience?.schedules || [];
        if (first && row.splitFrom && mine.length === 1) {
          const original = await handbooks.findOne({ _id: row.splitFrom }, { session });
          if (original && !(original.audience?.schedules || []).length) {
            await handbooks.updateOne({ _id: original._id }, { $set: { "audience.schedules": [otherSchedule(mine[0])], updatedAt: nowIso, updatedBy: actor.name } }, { session });
            narrowedOriginal = String(original._id);
          }
        }
        await versions.insertOne({ _id: versionId(row._id, version), handbookId: row._id, version, title: row.title, body, changeNote: changeNote || (first ? "First version." : ""), important, publishedAt: nowIso, publishedBy: actor.id, publishedByName: actor.name }, { session });
        const next = { status: "Published", version, requiredVersion, publishedAt: nowIso, draftDirty: false, updatedAt: nowIso, updatedBy: actor.name };
        await handbooks.updateOne({ _id: row._id }, { $set: next }, { session });
        await auditDecision(audit, session, actor, "handbook.published", row._id, { title: row.title, version, important, ...(narrowedOriginal ? { narrowedOriginal } : {}) });
        return { ...adminSummary({ ...row, ...next }), important, narrowedOriginal };
      });
      const invited = published.important ? await sweepInvites({ handbookId: published.id, now }) : 0;
      return { ...published, invited };
    }
    if (method === "handbook.duplicate") {
      // A separate version for one schedule: a draft copy with the same text, batches and rules.
      const schedule = String(p.schedule || "");
      if (!(HANDBOOK_SCHEDULES as readonly string[]).includes(schedule)) throw new DomainError("INVALID_REQUEST", "Choose Full-time or Part-time.");
      return transact(key, actor, { method, params: p }, async session => {
        const row = await find(session);
        const schedules: string[] = row.audience?.schedules || [];
        if (schedules.length === 1 && schedules[0] === schedule) throw new DomainError("CONFLICT", `This handbook is already the ${scheduleName(schedule)} version.`);
        const existing = await handbooks.findOne({ splitFrom: row._id, "audience.schedules": schedule }, { session });
        if (existing) return { ...adminSummary(existing), existed: true, originalNarrowed: false };
        if (await handbooks.countDocuments({}, { session }) >= MAX_HANDBOOKS) throw new DomainError("INVALID_REQUEST", `Keep at most ${MAX_HANDBOOKS} handbooks. Delete or reuse an old one.`);
        const copy: Row = {
          _id: `HBK-${randomUUID()}`, title: row.title, summary: row.summary || "", audience: { batches: row.audience?.batches || [], schedules: [schedule], programIds: row.audience?.programIds || [] },
          requireAck: Boolean(row.requireAck), lockWork: Boolean(row.lockWork), draftBody: String(row.draftBody || ""), draftDirty: true,
          status: "Draft", version: 0, requiredVersion: 0, splitFrom: row._id, createdAt: nowIso, createdBy: actor.name, updatedAt: nowIso, updatedBy: actor.name,
        };
        await handbooks.insertOne(copy, { session });
        // A shared draft becomes the other schedule's version now. A published one keeps both
        // schedules until this copy is published, so nobody is left without a handbook meanwhile.
        const originalNarrowed = !schedules.length && row.status !== "Published";
        if (originalNarrowed) await handbooks.updateOne({ _id: row._id }, { $set: { "audience.schedules": [otherSchedule(schedule)], updatedAt: nowIso, updatedBy: actor.name } }, { session });
        await auditDecision(audit, session, actor, "handbook.duplicated", copy._id, { title: row.title, from: row._id, schedule, originalNarrowed });
        return { ...adminSummary(copy), existed: false, originalNarrowed };
      });
    }
    if (method === "handbook.archive" || method === "handbook.restore" || method === "handbook.delete") {
      const result = await transact(key, actor, { method, params: p }, async session => {
        const row = await find(session);
        if (method === "handbook.delete") {
          if (Number(row.version)) throw new DomainError("CONFLICT", "A published handbook can’t be deleted, because interns’ acknowledgements refer to it. Archive it instead.");
          await handbooks.deleteOne({ _id: row._id }, { session });
          await auditDecision(audit, session, actor, "handbook.deleted", row._id, { title: row.title });
          return { id: row._id, deleted: true };
        }
        const archiving = method === "handbook.archive";
        if (archiving === (row.status === "Archived")) throw new DomainError("CONFLICT", archiving ? "This handbook is already archived." : "This handbook isn’t archived.");
        const status = archiving ? "Archived" : Number(row.version) ? "Published" : "Draft";
        await handbooks.updateOne({ _id: row._id }, { $set: { status, updatedAt: nowIso, updatedBy: actor.name } }, { session });
        await auditDecision(audit, session, actor, archiving ? "handbook.archived" : "handbook.restored", row._id, { title: row.title });
        return adminSummary({ ...row, status, updatedAt: nowIso, updatedBy: actor.name });
      });
      if (method === "handbook.restore" && (result as any).status === "Published") await sweepInvites({ handbookId: (result as any).id, now });
      return result;
    }
    if (method === "handbook.tracking") {
      const row = await find();
      const schedule = p.schedule === "full_time" || p.schedule === "part_time" ? p.schedule : null, batch = batchParam(p.batch);
      const all = await tracking(row, null, now.getTime(), undefined, dataScope(p, actor));
      const items = all.filter(item => (!schedule || item.scheduleId === schedule) && (!batch || item.batch === batch));
      const ids = items.map(item => item.applicationId);
      const [invites, reminders] = await Promise.all([deliveries(row._id, ids, "handbook-published"), deliveries(row._id, ids, "handbook-reminder")]);
      const counts: Record<string, number> = {};
      for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1;
      return {
        handbook: adminSummary(row), total: items.length, counts, remindable: items.filter(item => !item.blocked).length,
        items: items.map(item => ({ ...item, delivery: invites.get(item.applicationId) ?? null, reminderDelivery: reminders.get(item.applicationId) ?? null })),
      };
    }
    if (method === "handbook.remind") {
      const chosen = Array.isArray(p.applicationIds) ? [...new Set(p.applicationIds.filter((id: unknown) => typeof id === "string" && id).map(String))] as string[] : [];
      if (!chosen.length || chosen.length > MAX_HANDBOOK_REMINDERS) throw new DomainError("INVALID_REQUEST", `Choose who to remind (up to ${MAX_HANDBOOK_REMINDERS} at a time).`);
      return transact(key, actor, { method, params: p }, async session => {
        const row = await find(session);
        // Chosen by ID in any schedule (as before), but never outside the page's batch.
        const batch = batchParam(p.batch);
        const items = (await tracking(row, chosen, now.getTime(), session, dataScope(p, actor))).filter(item => !batch || item.batch === batch);
        const found = new Set(items.map(item => item.applicationId));
        const skipped: { applicationId: string; reason: string }[] = chosen.filter(id => !found.has(id)).map(applicationId => ({ applicationId, reason: "Not in this handbook’s audience." }));
        const reminded: string[] = [];
        for (const item of items) {
          if (item.blocked) { skipped.push({ applicationId: item.applicationId, reason: item.blocked }); continue; }
          await progress.updateOne({ _id: progressId(row._id, item.applicationId) }, { $set: { remindedAt: nowIso }, $setOnInsert: { handbookId: row._id, applicationId: item.applicationId } }, { session, upsert: true });
          await enqueue({ applicationId: item.applicationId, status: "handbook-reminder", handbookId: row._id, handbookVersion: String(row.version) }, session);
          await notifications.insertOne({ _id: `NTF-${randomUUID()}`, recipientRole: "intern", applicationId: item.applicationId, title: `Reminder: ${row.title}`, body: "Please read it and confirm at the end.", href: "/intern/portal/handbook", createdOn: nowIso }, { session });
          await auditDecision(audit, session, actor, "handbook.reminded", item.applicationId, { title: row.title, status: item.status });
          reminded.push(item.applicationId);
        }
        return { reminded: reminded.length, applicationIds: reminded, skipped };
      });
    }
    throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
  }

  return {
    initialize: () => Promise.all([
      handbooks.createIndex({ status: 1 }),
      versions.createIndex({ handbookId: 1, version: -1 }),
      progress.createIndex({ handbookId: 1 }),
      acks.createIndex({ handbookId: 1, applicationId: 1, version: -1 }),
      acks.createIndex({ applicationId: 1 }),
    ]),
    supports: (method: string) => method.startsWith("handbook."),
    execute,
    assertClear,
    deliveryCheck,
    sweepInvites,
  };
}
