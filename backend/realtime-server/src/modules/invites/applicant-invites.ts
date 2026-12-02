import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { isAdmin } from "../access/policy";
import { digest, emailValue, id, stringValue, token as newToken } from "../../shared/ids";
import { internshipEnv } from "../../config/env";
import { inviteExpiresAt, isInviteExpiryDays } from "../email-templates/application-invite-email.mjs";
import { normalizeCustomEmailName } from "../templates/custom-email-greeting.mjs";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;

/** Invite tokens are `token()` output: 32 random bytes as base64url. */
export const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Invites stay listed for the dashboard this long after they expire, then the TTL index removes them. */
const KEEP_AFTER_EXPIRY_MS = 90 * 24 * 60 * 60 * 1000;
const LIST_LIMIT = 200;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** The careers-page link for an invite token. Same site origin the emails use. */
export function inviteUrl(token: string, siteOrigin = internshipEnv("INTERNSHIP_SITE_ORIGIN", "INTERN_SITE_ORIGIN") || "http://localhost:3000", programId = "") {
  // An invite for one role opens the form with that role chosen.
  return `${siteOrigin.replace(/\/$/, "")}/careers/intern?invite=${encodeURIComponent(token)}${programId ? `&role=${encodeURIComponent(programId)}` : ""}`;
}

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
export function createApplicantInvites({ collection, transact, siteOrigin }: { collection: (name: string) => Collection<Row>; transact: Tx; siteOrigin?: string }) {
  const invites = collection("applicant_invites");
  const applications = collection("applications");
  const methods = new Set(["invite.check", "invite.list", "invite.revoke", "invite.create", "invite.reissue"]);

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

  /** Whether this person already applied: for the invite's role when it has one, otherwise for any role. */
  const hasApplied = async (email: string, session?: ClientSession, programId?: unknown) => Boolean(await applications.findOne({ email, ...(typeof programId === "string" && programId ? { programId } : {}) }, { session, projection: { _id: 1 } }));

  /** One invite per recipient of a Custom email campaign, created with the campaign. Returns email → invite ID. */
  async function createForCampaign(recipients: { email: string; name?: string }[], { campaignId, expiresAt, createdBy, programId = "", programName = "" }: { campaignId: string; expiresAt: Date; createdBy: string; programId?: string; programName?: string }, session: ClientSession) {
    const createdAt = new Date();
    const rows: Row[] = recipients.map(({ email, name }) => ({
      _id: id("INV"),
      source: "email",
      email,
      name: name || "",
      campaignId,
      ...(programId ? { programId, programName } : {}),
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
    if (await hasApplied(String(row.email), undefined, row.programId)) return null;
    const raw = newToken();
    const updated = await invites.findOneAndUpdate(
      { _id: inviteId, usedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: now } },
      { $set: { tokenHash: digest(raw), sentAt: now } },
      { returnDocument: "after" },
    );
    if (!updated) return null;
    return { token: raw, email: String(updated.email), name: String(updated.name || ""), expiresAt: new Date(time(updated.expiresAt)), programId: String(updated.programId || ""), programName: String(updated.programName || "") };
  }

  /** What the careers page needs to know about a link. The email is only revealed for a usable link. */
  async function check(raw: string, now = Date.now()): Promise<CheckedInvite> {
    const row = await byToken(raw);
    if (!row) return { status: "invalid" };
    const status = inviteStatus(row, now);
    if (status === "revoked" || status === "used") return { status };
    if (status === "expired") return { status, expiresAt: iso(row.expiresAt)! };
    if (await hasApplied(String(row.email), undefined, row.programId)) return { status: "used" };
    return { status: "valid", email: String(row.email), name: String(row.name || ""), expiresAt: iso(row.expiresAt)! };
  }

  /** Checks a token inside the application transaction. Throws unless it can be used by `email` right now. */
  async function claim(raw: string, email: string, session: ClientSession, programId = "") {
    const row = await byToken(raw, session);
    if (!row) throw invalid();
    if (row.revokedAt) throw invalid("This invite link is no longer active.");
    if (row.usedAt) throw used();
    if (!(time(row.expiresAt) > Date.now())) throw expired();
    if (row.email !== email) throw invalid("This invite is for a different email address. Apply with the email the invitation was sent to.");
    // An invite for one role opens that role only.
    if (row.programId && programId && row.programId !== programId) throw invalid(`This invite is for ${row.programName || "another role"}. Choose that role to apply with it.`);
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
    source: row.source === "link" ? "link" : "email",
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

  /** Issues a fresh token for an invite and returns it as a link, for the admin to copy and share. */
  async function withLink(inviteId: string) {
    if (!inviteId) throw new DomainError("INVALID_REQUEST", "Choose an invite.");
    const issued = await issueToken(inviteId);
    if (!issued) {
      const row = await invites.findOne({ _id: inviteId });
      if (!row) throw new DomainError("NOT_FOUND", "This invite no longer exists.");
      const status = inviteStatus(row);
      // issueToken also refuses an active invite once that email has applied another way.
      const reason = status === "revoked" ? "was revoked" : status === "expired" ? "has expired" : "can't be used because this person has already applied";
      throw new DomainError("CONFLICT", `This invite ${reason}, so it can't get a new link.${status === "revoked" || status === "expired" ? " Generate a new invite instead." : ""}`);
    }
    const row = await invites.findOne({ _id: inviteId });
    return { invite: shape(row!), url: inviteUrl(issued.token, siteOrigin) };
  }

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
    if (method === "invite.create") {
      const email = emailValue(params.email);
      const name = normalizeCustomEmailName(params.name);
      const inviteDays = Number(params.inviteDays);
      if (email.length > 254 || !EMAIL_RE.test(email)) throw new DomainError("INVALID_REQUEST", "Enter the invitee's email address.");
      if (!isInviteExpiryDays(inviteDays)) throw new DomainError("INVALID_REQUEST", "Choose how long the invite link stays valid.");
      // Only the invite ID is kept as the idempotent result: the link itself is issued after commit and never stored.
      const { inviteId } = await transact(key, actor, { method, params: { email, name, inviteDays } }, async session => {
        if (await hasApplied(email, session)) throw new DomainError("ALREADY_APPLIED", "This person has already applied.");
        const now = new Date();
        const active = await invites.findOne({ email, usedAt: { $exists: false }, revokedAt: { $exists: false }, expiresAt: { $gt: now } }, { session, sort: { createdAt: -1 } });
        if (active) throw new DomainError("CONFLICT", `${email} already has an active invite. Use New link on it in the list instead.`);
        const expiresAt = inviteExpiresAt(inviteDays, now);
        const row: Row = { _id: id("INV"), source: "link", email, name, campaignId: null, createdBy: actor!.id, createdAt: now, expiresAt, purgeAt: new Date(expiresAt.getTime() + KEEP_AFTER_EXPIRY_MS) };
        await invites.insertOne(row, { session });
        return { inviteId: row._id };
      });
      return withLink(inviteId);
    }
    if (method === "invite.reissue") return withLink(stringValue(params.id));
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
