import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isAdmin } from "../access/policy";
import { digest, emailValue, id, stringValue, token as newToken } from "../../shared/ids";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

/** Invite tokens are `token()` output: 32 random bytes as base64url. */
export const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Invites stay listed for the dashboard this long after they expire, then the TTL index removes them. */
const KEEP_AFTER_EXPIRY_MS = 90 * 24 * 60 * 60 * 1000;
const LIST_LIMIT = 200;

export type InviteStatus = "queued" | "sent" | "used" | "expired" | "revoked";
export type CheckedInvite =
  | { status: "valid"; email: string; name: string; expiresAt: string }
  | { status: "expired"; expiresAt: string }
  | { status: "used" | "revoked" | "invalid" };

const time = (value: unknown) => value instanceof Date ? value.getTime() : new Date(String(value || "")).getTime();
const iso = (value: unknown) => {
  const at = time(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};

export function inviteStatus(row: Row, now = Date.now()): InviteStatus {
  if (row.revokedAt) return "revoked";
  if (row.usedAt) return "used";
  if (!(time(row.expiresAt) > now)) return "expired";
  return row.sentAt ? "sent" : "queued";
}

const invalid = (message = "This invite link isn't valid. Open the full link from your invitation email.") => new DomainError("INVITE_INVALID", message);
const used = () => new DomainError("INVITE_USED", "This invite link has already been used to apply.");
const expired = () => new DomainError("INVITE_EXPIRED", "This invite link has expired.");

/**
 * Personal, single-use application links sent from Custom email.
 * Only a sha256 of each token is stored; the token itself exists only in the delivered email.
 */
export function createApplicantInvites({ collection, transact }: { collection: (name: string) => Collection<Row>; transact: Tx }) {
  const invites = collection("applicant_invites");
  const applications = collection("applications");
  const methods = new Set(["invite.check", "invite.list", "invite.revoke"]);

  async function initialize() {
    await Promise.all([
      invites.createIndex({ tokenHash: 1 }, { unique: true, partialFilterExpression: { tokenHash: { $type: "string" } } }),
      invites.createIndex({ email: 1, createdAt: -1 }),
      invites.createIndex({ createdAt: -1 }),
      invites.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
  }

  /** `$type` matches the partial index filter, so this lookup uses the index. */
  async function byToken(raw: string, session?: ClientSession) {
    if (!INVITE_TOKEN_RE.test(raw)) return null;
    return invites.findOne({ tokenHash: { $eq: digest(raw), $type: "string" } }, { session });
  }

  const hasApplied = async (email: string, session?: ClientSession) => Boolean(await applications.findOne({ email }, { session, projection: { _id: 1 } }));

  /** One invite per recipient of a Custom email campaign, created with the campaign. Returns email → invite ID. */
  async function createForCampaign(recipients: { email: string; name?: string }[], { campaignId, expiresAt, createdBy }: { campaignId: string; expiresAt: Date; createdBy: string }, session: ClientSession) {
    const createdAt = new Date();
    const rows: Row[] = recipients.map(({ email, name }) => ({
      _id: id("INV"),
      email,
      name: name || "",
      campaignId,
      createdBy,
      createdAt,
      expiresAt,
      purgeAt: new Date(expiresAt.getTime() + KEEP_AFTER_EXPIRY_MS),
    }));
    if (rows.length) await invites.insertMany(rows, { session });
    return new Map(rows.map(row => [String(row.email), row._id]));
  }

  /**
   * Called by the email outbox for each delivery attempt. A new token replaces the stored hash,
   * so only the link in the most recently delivered email works. Returns null when the invite
   * should not be sent: revoked, used, expired, or the person has already applied.
   */
  async function issueToken(inviteId: string, now = new Date()) {
    const row = await invites.findOne({ _id: inviteId });
    const status = row ? inviteStatus(row, now.getTime()) : null;
    if (!row || (status !== "queued" && status !== "sent")) return null;
    if (await hasApplied(String(row.email))) return null;
    const raw = newToken();
    const updated = await invites.findOneAndUpdate(
      { _id: inviteId, usedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: now } },
      { $set: { tokenHash: digest(raw), sentAt: now } },
      { returnDocument: "after" },
    );
    if (!updated) return null;
    return { token: raw, email: String(updated.email), name: String(updated.name || ""), expiresAt: new Date(time(updated.expiresAt)) };
  }

  /** What the careers page needs to know about a link. The email is only revealed for a usable link. */
  async function check(raw: string, now = Date.now()): Promise<CheckedInvite> {
    const row = await byToken(raw);
    if (!row) return { status: "invalid" };
    const status = inviteStatus(row, now);
    if (status === "revoked" || status === "used") return { status };
    if (status === "expired") return { status, expiresAt: iso(row.expiresAt)! };
    if (await hasApplied(String(row.email))) return { status: "used" };
    return { status: "valid", email: String(row.email), name: String(row.name || ""), expiresAt: iso(row.expiresAt)! };
  }

  /** Checks a token inside the application transaction. Throws unless it can be used by `email` right now. */
  async function claim(raw: string, email: string, session: ClientSession) {
    const row = await byToken(raw, session);
    if (!row) throw invalid();
    if (row.revokedAt) throw invalid("This invite link is no longer active.");
    if (row.usedAt) throw used();
    if (!(time(row.expiresAt) > Date.now())) throw expired();
    if (row.email !== email) throw invalid("This invite is for a different email address. Apply with the email the invitation was sent to.");
    return row;
  }

  /** Marks the invite used by `applicationId`, in the same transaction that saves the application. */
  async function consume(inviteId: string, applicationId: string, session: ClientSession) {
    const now = new Date();
    const result = await invites.updateOne(
      { _id: inviteId, usedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: now } },
      { $set: { usedAt: now, applicationId } },
      { session },
    );
    if (!result.modifiedCount) throw used();
  }

  const shape = (row: Row, now = Date.now()) => ({
    id: row._id,
    email: String(row.email),
    name: String(row.name || ""),
    campaignId: row.campaignId || null,
    createdAt: iso(row.createdAt),
    sentAt: iso(row.sentAt),
    expiresAt: iso(row.expiresAt),
    usedAt: iso(row.usedAt),
    applicationId: row.applicationId || null,
    revokedAt: iso(row.revokedAt),
    status: inviteStatus(row, now),
  });

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    if (method === "invite.check") return check(stringValue(params.token));
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can manage application invites.");
    if (method === "invite.list") {
      const search = emailValue(params.search).slice(0, 120);
      const filter: Document = search ? { email: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") } } : {};
      const rows = await invites.find(filter).sort({ createdAt: -1 }).limit(LIST_LIMIT).toArray();
      const now = Date.now();
      return rows.map(row => shape(row, now));
    }
    // invite.revoke
    const inviteId = stringValue(params.id);
    if (!inviteId) throw new DomainError("INVALID_REQUEST", "Choose an invite to revoke.");
    return transact(key, actor, { method, params: { id: inviteId } }, async session => {
      const now = new Date();
      const revoked = await invites.findOneAndUpdate(
        { _id: inviteId, usedAt: { $exists: false }, revokedAt: { $exists: false } },
        { $set: { revokedAt: now, revokedBy: actor!.id } },
        { session, returnDocument: "after" },
      );
      if (revoked) return shape(revoked);
      const row = await invites.findOne({ _id: inviteId }, { session });
      if (!row) throw new DomainError("NOT_FOUND", "This invite no longer exists.");
      if (row.usedAt) throw new DomainError("CONFLICT", "This invite was already used to apply, so it can't be revoked.");
      return shape(row);
    });
  }

  return { initialize, supports: (method: string) => methods.has(method), execute, createForCampaign, issueToken, check, claim, consume };
}
export type ApplicantInvites = ReturnType<typeof createApplicantInvites>;
