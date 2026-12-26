import { dataScope, rowInScope, type DataScope } from "../../shared/test-scope";
import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { id, stringValue } from "../../shared/ids";
import { isAdmin } from "../access/policy";
import { stillInterning } from "../lifecycle/still-interning";
import { batchOf, batchParam } from "../programs/batches";
import { QuidloError, type QuidloClient, type QuidloUser } from "./quidlo-client";

type Row = Document & { _id: string };
type Logger = { warn: (message: string, fields?: Record<string, unknown>) => void };

export type QuidloStatus = "not_invited" | "invited" | "joined" | "should_remove" | "removed" | "error";
export const QUIDLO_STATUSES: QuidloStatus[] = ["not_invited", "invited", "joined", "should_remove", "removed", "error"];
/** At most this many people are invited in one request. */
export const MAX_INVITES_PER_REQUEST = 50;
/** The dashboard re-reads Quidlo when its copy of the user list is older than this. */
export const SNAPSHOT_MAX_AGE_MS = 2 * 60_000;
/** Quidlo roles that run the workspace. They're never flagged or removed from here. */
const PRIVILEGED_ROLES = new Set(["owner", "admin"]);
/** Shown first: what needs the admin, then what's in progress, then what's done. */
const STATUS_ORDER: Record<QuidloStatus, number> = { should_remove: 0, error: 1, not_invited: 2, invited: 3, joined: 4, removed: 5 };
export const QUIDLO_USERS_URL = "https://timesheets.quidlo.com/users";

export type QuidloItem = {
  applicationId: string;
  name: string;
  email: string;
  scheduleId: string;
  /** The intern's own batch once they joined, else the one they applied in. */
  batch: string;
  program: string;
  offerType: "formal" | "instant" | "direct";
  offerStatus: string;
  internStatus: string | null;
  startOn: string | null;
  /** Accepted offer and still interning: should be in Quidlo. */
  eligible: boolean;
  status: QuidloStatus;
  /** Set when the person is in Quidlo but this dashboard never invited them. */
  manual: boolean;
  quidloUserId: number | null;
  invitedAt: string | null;
  invitedByName: string | null;
  lastResentAt: string | null;
  removedAt: string | null;
  lastError: string | null;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : typeof value === "string" && value ? value : null);
const offerType = (offer: Row | undefined): QuidloItem["offerType"] => (offer?.route === "direct" || offer?.direct === true ? "direct" : offer?.route === "instant" ? "instant" : "formal");
const message = (error: unknown) => String((error as Error)?.message || error).slice(0, 300);

/**
 * Quidlo Timesheets membership for interns who accepted an offer, full-time and part-time.
 * Quidlo is the source of truth for who is in the workspace: a copy of its user list is kept
 * in `quidlo_state` and matched to interns by email. `quidlo_invites` records what this
 * dashboard did (who invited, resent or removed whom, and when).
 */
export function createQuidloInvites({ collection, quidlo, now = Date.now, logger = console }: {
  collection: (name: string) => Collection<Row>;
  quidlo: QuidloClient | null;
  now?: () => number;
  logger?: Logger;
}) {
  const invites = collection("quidlo_invites"), state = collection("quidlo_state"), audit = collection("staff_audit");
  const offers = collection("offers"), applications = collection("applications"), interns = collection("interns");
  const methods = new Set(["quidlo.list", "quidlo.invite", "quidlo.resend", "quidlo.remove", "quidlo.sync"]);
  let syncing: Promise<{ syncedAt: string; users: number }> | null = null;

  async function initialize() {
    await invites.createIndex({ email: 1 });
  }

  function requireQuidlo() {
    if (!quidlo) throw new DomainError("SERVICE_UNAVAILABLE", "Quidlo isn't connected yet. Add QUIDLO_EMAIL and QUIDLO_PASSWORD to the server settings.");
    return quidlo;
  }
  const quidloFailure = (error: unknown) => new DomainError("SERVICE_UNAVAILABLE", error instanceof QuidloError ? error.message : "Quidlo couldn't be reached. Try again in a minute.");

  async function readSnapshot() {
    const row = await state.findOne({ _id: "users" });
    return { users: (Array.isArray(row?.users) ? row!.users : []) as QuidloUser[], syncedAt: row?.syncedAt instanceof Date ? row.syncedAt : null, error: text(row?.error) || null };
  }

  /**
   * Reads Quidlo's user list and brings the records in line with it: invitations
   * that were accepted become joined, and people removed inside Quidlo are marked
   * removed. One request to Quidlo; safe to run on a timer.
   */
  async function reconcile() {
    if (!quidlo) return { skipped: true } as const;
    if (syncing) return syncing;
    syncing = (async () => {
      let users: QuidloUser[];
      try { users = await quidlo.listUsers(); }
      catch (error) {
        await state.updateOne({ _id: "users" }, { $set: { error: message(error), failedAt: new Date(now()) } }, { upsert: true });
        throw error;
      }
      const syncedAt = new Date(now());
      await state.updateOne({ _id: "users" }, { $set: { users, syncedAt }, $unset: { error: "", failedAt: "" } }, { upsert: true });
      const byEmail = new Map(users.map(user => [user.email, user]));
      const open = await invites.find({ removedAt: { $exists: false } }).toArray();
      for (const row of open) {
        const user = byEmail.get(text(row.email));
        if (user) {
          const set: Document = {};
          if (row.quidloUserId !== user.id) set.quidloUserId = user.id;
          if (user.status === "approved" && !row.joinedAt) set.joinedAt = syncedAt;
          if (Object.keys(set).length) await invites.updateOne({ _id: row._id }, { $set: { ...set, updatedAt: syncedAt } });
        } else if (row.invitedAt instanceof Date && row.invitedAt.getTime() < syncedAt.getTime() - 60_000) {
          // Invited a while ago and gone from Quidlo now: someone removed them there.
          await invites.updateOne({ _id: row._id }, { $set: { removedAt: syncedAt, removedBy: "quidlo", removedByName: "Removed in Quidlo", updatedAt: syncedAt } });
        }
      }
      return { syncedAt: syncedAt.toISOString(), users: users.length };
    })();
    try { return await syncing; } finally { syncing = null; }
  }

  /** Re-reads Quidlo when the saved list is stale. A failure leaves the old list in place. */
  async function freshSnapshot() {
    const snapshot = await readSnapshot();
    if (!quidlo || (snapshot.syncedAt && now() - snapshot.syncedAt.getTime() < SNAPSHOT_MAX_AGE_MS)) return snapshot;
    try { await reconcile(); }
    catch (error) { logger.warn("Quidlo sync failed", { error: message(error) }); }
    return readSnapshot();
  }

  /** Every intern who accepted an offer, plus anyone this dashboard has a Quidlo record for. */
  /** scope: the current mode for lists and bulk invites; "any" for one person picked by ID. */
  async function items(onlyIds?: string[], scope: DataScope | "any" = "any"): Promise<{ items: QuidloItem[]; users: Map<string, QuidloUser>; snapshot: Awaited<ReturnType<typeof readSnapshot>> }> {
    const snapshot = await freshSnapshot();
    const idFilter = onlyIds ? { $in: onlyIds } : null;
    const [offerRows, inviteRows] = await Promise.all([
      offers.find({ status: { $in: ["Accepted", "Withdrawn"] }, ...(idFilter ? { applicationId: idFilter } : {}) }).limit(20_000).toArray(),
      invites.find(idFilter ? { _id: idFilter } : {}).limit(20_000).toArray(),
    ]);
    const ids = [...new Set([...offerRows.map(row => text(row.applicationId)), ...inviteRows.map(row => row._id)].filter(Boolean))];
    const [appRows, internRows] = await Promise.all([
      applications.find({ _id: { $in: ids } }, { projection: { name: 1, email: 1, schedule: 1, status: 1, program: 1, test: 1, batch: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1, startOn: 1, batch: 1 } }).toArray(),
    ]);
    const offerBy = new Map(offerRows.map(row => [text(row.applicationId), row]));
    const appBy = new Map(appRows.map(row => [row._id, row]));
    const internBy = new Map(internRows.map(row => [text(row.applicationId), row]));
    const inviteBy = new Map(inviteRows.map(row => [row._id, row]));
    const users = new Map(snapshot.users.map(user => [user.email, user]));
    const list: QuidloItem[] = [];
    for (const applicationId of ids) {
      const app = appBy.get(applicationId), offer = offerBy.get(applicationId), intern = internBy.get(applicationId), row = inviteBy.get(applicationId);
      const email = text(app?.email).toLowerCase();
      if (!app || !email) continue;
      if (!rowInScope(app, scope)) continue;
      const user = users.get(email);
      const active = stillInterning({ offer, application: app, intern });
      const invitedHere = row?.invitedAt instanceof Date && !row.removedAt;
      let status: QuidloStatus;
      if (user) status = !active && !PRIVILEGED_ROLES.has(user.role) ? "should_remove" : user.status === "approved" ? "joined" : "invited";
      else if (!active) { if (!row) continue; status = "removed"; }
      else if (row?.removedAt) status = "removed";
      else if (invitedHere) status = "invited"; // Not in the saved list yet: invited since the last sync.
      else if (row?.lastError) status = "error";
      else status = "not_invited";
      list.push({
        applicationId,
        name: text(app.name),
        email,
        scheduleId: text(app.schedule),
        batch: batchOf(app, intern),
        program: text(app.program),
        offerType: offerType(offer),
        offerStatus: text(offer?.status),
        internStatus: intern ? text(intern.status) : null,
        startOn: text(intern?.startOn) || text(offer?.startOn) || null,
        eligible: active,
        status,
        manual: Boolean(user) && !invitedHere && !row?.joinedAt,
        quidloUserId: user?.id ?? (invitedHere && Number.isInteger(row?.quidloUserId) ? row!.quidloUserId as number : null),
        invitedAt: iso(row?.invitedAt),
        invitedByName: text(row?.invitedByName) || null,
        lastResentAt: iso(row?.lastResentAt),
        removedAt: user ? null : iso(row?.removedAt),
        lastError: status === "error" ? text(row?.lastError) || null : null,
      });
    }
    return { items: list, users, snapshot };
  }

  function page(all: QuidloItem[], params: Record<string, any>) {
    const terms = stringValue(params.search).toLowerCase().slice(0, 120).split(/\s+/).filter(Boolean);
    const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null, batch = batchParam(params.batch);
    const status = QUIDLO_STATUSES.includes(params.status) ? params.status as QuidloStatus : null;
    const matching = all.filter(item => (!schedule || item.scheduleId === schedule) && (!batch || item.batch === batch) && terms.every(term => `${item.name} ${item.email} ${item.program} ${item.applicationId}`.toLowerCase().includes(term)));
    const statuses: Record<string, number> = {};
    for (const item of matching) statuses[item.status] = (statuses[item.status] || 0) + 1;
    const filtered = matching.filter(item => !status || item.status === status);
    filtered.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || String(a.startOn || "").localeCompare(String(b.startOn || "")) || a.name.localeCompare(b.name));
    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
    const pageNumber = Math.max(1, Math.floor(Number(params.page) || 1));
    return { items: filtered.slice((pageNumber - 1) * pageSize, pageNumber * pageSize), total: filtered.length, page: pageNumber, pageSize, counts: { statuses, all: matching.length } };
  }

  async function record(actor: Principal, action: string, item: QuidloItem, detail: Document = {}) {
    await audit.insertOne({ _id: id("AUD"), action, actorId: actor.id, actorName: actor.name, targetId: item.applicationId, detail: { email: item.email, ...detail }, createdAt: new Date(now()) });
  }

  async function one(applicationId: string) {
    if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
    const { items: found, users } = await items([applicationId]);
    if (!found[0]) throw new DomainError("NOT_FOUND", "This intern hasn't accepted an offer, so they aren't managed here.");
    return { item: found[0], user: users.get(found[0].email) };
  }

  async function invite(params: Record<string, any>, actor: Principal) {
    const client = requireQuidlo();
    const ids = [...new Set((Array.isArray(params.applicationIds) ? params.applicationIds : []).map(stringValue).filter(Boolean))] as string[];
    if (!ids.length) throw new DomainError("INVALID_REQUEST", "Choose who to invite to Quidlo.");
    if (ids.length > MAX_INVITES_PER_REQUEST) throw new DomainError("INVALID_REQUEST", `Invite at most ${MAX_INVITES_PER_REQUEST} people at a time.`);
    // A fresh read of Quidlo first, so nobody who is already there gets a second invitation.
    try { await reconcile(); } catch (error) { throw quidloFailure(error); }
    // Never anyone outside the page's batch; they count as skipped.
    const batch = batchParam(params.batch);
    const found = (await items(ids, dataScope(params, actor))).items.filter(item => !batch || item.batch === batch);
    const eligible = found.filter(item => item.eligible && (item.status === "not_invited" || item.status === "error" || item.status === "removed"));
    if (!eligible.length) throw new DomainError("CONFLICT", ids.length === 1 ? "This intern is already in Quidlo or has a pending invitation." : "Everyone you chose is already in Quidlo or has a pending invitation.");
    let results: Awaited<ReturnType<QuidloClient["invite"]>>;
    try { results = await client.invite(eligible.map(item => item.email)); }
    catch (error) {
      for (const item of eligible) await invites.updateOne({ _id: item.applicationId }, { $set: { email: item.email, lastError: message(error), updatedAt: new Date(now()) } }, { upsert: true });
      throw quidloFailure(error);
    }
    const at = new Date(now()), byEmail = new Map(results.map(result => [result.email.toLowerCase(), result]));
    const invited: string[] = [], failed: { applicationId: string; email: string }[] = [], added: QuidloUser[] = [];
    for (const item of eligible) {
      const result = byEmail.get(item.email);
      if (result?.ok) {
        await invites.updateOne({ _id: item.applicationId }, {
          $set: { email: item.email, quidloUserId: result.userId, invitedAt: at, invitedBy: actor.id, invitedByName: actor.name, updatedAt: at },
          $unset: { removedAt: "", removedBy: "", removedByName: "", joinedAt: "", lastError: "", lastResentAt: "" },
        }, { upsert: true });
        await record(actor, "quidlo.invite", item);
        invited.push(item.applicationId);
        if (result.userId !== null) added.push({ id: result.userId, email: item.email, name: item.name, role: "employee", status: "invited" });
      } else {
        await invites.updateOne({ _id: item.applicationId }, { $set: { email: item.email, lastError: "Quidlo didn't accept this address.", updatedAt: at } }, { upsert: true });
        failed.push({ applicationId: item.applicationId, email: item.email });
      }
    }
    // Add them to the saved list now, so resend and remove work before the next sync.
    if (added.length) {
      const snapshot = await readSnapshot(), addedEmails = new Set(added.map(user => user.email));
      await state.updateOne({ _id: "users" }, { $set: { users: [...snapshot.users.filter(user => !addedEmails.has(user.email)), ...added] } });
    }
    return { invited: invited.length, failed, skipped: ids.length - eligible.length };
  }

  async function resend(params: Record<string, any>, actor: Principal) {
    const client = requireQuidlo();
    const { item } = await one(stringValue(params.applicationId));
    if (item.status !== "invited" || !item.quidloUserId) throw new DomainError("CONFLICT", item.status === "joined" ? "This intern has already joined Quidlo." : "There is no pending Quidlo invitation to resend. Sync with Quidlo and try again.");
    try { await client.resend(item.quidloUserId); } catch (error) { throw quidloFailure(error); }
    const at = new Date(now());
    await invites.updateOne({ _id: item.applicationId }, { $set: { email: item.email, quidloUserId: item.quidloUserId, lastResentAt: at, updatedAt: at }, $inc: { resendCount: 1 } }, { upsert: true });
    await record(actor, "quidlo.resend", item);
    return { resent: true, applicationId: item.applicationId };
  }

  async function remove(params: Record<string, any>, actor: Principal) {
    const client = requireQuidlo();
    const { item, user } = await one(stringValue(params.applicationId));
    if (!user || !item.quidloUserId) throw new DomainError("CONFLICT", "This intern isn't in Quidlo.");
    if (PRIVILEGED_ROLES.has(user.role)) throw new DomainError("FORBIDDEN", "Quidlo owners and admins can only be removed inside Quidlo.");
    try { await client.remove(item.quidloUserId); } catch (error) { throw quidloFailure(error); }
    const at = new Date(now());
    await invites.updateOne({ _id: item.applicationId }, { $set: { email: item.email, removedAt: at, removedBy: actor.id, removedByName: actor.name, updatedAt: at } }, { upsert: true });
    // Drop them from the saved list now, so the page doesn't wait for the next sync.
    const snapshot = await readSnapshot();
    await state.updateOne({ _id: "users" }, { $set: { users: snapshot.users.filter(entry => entry.id !== item.quidloUserId) } });
    // Erasing someone must not write their address into the staff log on the way out.
    await record(actor, "quidlo.remove", params.erasing === true ? { ...item, email: "" } : item, { wasStatus: item.status });
    return { removed: true, applicationId: item.applicationId };
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null): Promise<any> {
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can manage Quidlo access.");
    if (method === "quidlo.list") {
      const { items: all, snapshot } = await items(undefined, dataScope(params, actor));
      return { ...page(all, params), enabled: Boolean(quidlo), syncedAt: snapshot.syncedAt?.toISOString() ?? null, syncError: snapshot.error, quidloUrl: QUIDLO_USERS_URL };
    }
    if (method === "quidlo.sync") {
      requireQuidlo();
      try { return await reconcile(); } catch (error) { throw quidloFailure(error); }
    }
    if (method === "quidlo.invite") return invite(params, actor!);
    if (method === "quidlo.resend") return resend(params, actor!);
    if (method === "quidlo.remove") return remove(params, actor!);
    throw new DomainError("INVALID_REQUEST", "Unknown Quidlo action.");
  }

  return { initialize, supports: (method: string) => methods.has(method), execute, reconcile, enabled: Boolean(quidlo) };
}
export type QuidloInvites = ReturnType<typeof createQuidloInvites>;
