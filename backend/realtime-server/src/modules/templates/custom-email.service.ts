import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import type { Outbox } from "../outbox/outbox";
import { isAdmin } from "../access/policy";
import { CUSTOM_EMAIL_GREETING, normalizeCustomEmailName } from "./custom-email-greeting.mjs";
import { applicationInviteSubject, inviteExpiresAt, isInviteExpiryDays } from "../email-templates/application-invite-email.mjs";
import type { ApplicantInvites } from "../invites/applicant-invites";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
const MAX_RECIPIENTS = 500;
const MAX_BODY_LENGTH = 100_000;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const text = (value: unknown) => typeof value === "string" ? value : "";

/**
 * Admin-only, individually addressed email campaigns sent through the shared delivery outbox.
 * An "invite" campaign gives each recipient a personal, single-use application link instead of a shared body.
 */
export function createCustomEmails({ collection, transact, outbox, invites }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  outbox: Outbox;
  invites: Pick<ApplicantInvites, "createForCampaign">;
}) {
  const campaigns = collection("custom_email_campaigns");
  const deliveries = collection("outbox");
  const methods = new Set(["customEmail.send", "customEmail.status", "customEmail.latest"]);

  async function initialize() {
    await Promise.all([
      campaigns.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      campaigns.createIndex({ createdBy: 1, createdAt: -1 }),
      deliveries.createIndex({ "payload.campaignId": 1 }),
    ]);
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can send custom emails.");

    if (method === "customEmail.status" || method === "customEmail.latest") {
      let campaignId = text(params.campaignId).trim();
      if (method === "customEmail.latest") {
        const latest = await campaigns.findOne({ createdBy: actor!.id }, {
          projection: { _id: 1 },
          sort: { createdAt: -1 },
        });
        if (!latest) return null;
        campaignId = latest._id;
      }
      if (!campaignId) throw new DomainError("INVALID_REQUEST", "Choose an email campaign to check.");
      const campaign = await campaigns.findOne({ _id: campaignId }, { projection: { createdBy: 1, subject: 1, createdAt: 1, recipients: 1 } });
      if (!campaign) throw new DomainError("NOT_FOUND", "This email campaign is no longer available.");
      if (campaign.createdBy !== actor!.id) throw new DomainError("FORBIDDEN", "You can only view campaigns you created.");
      const recipients = Array.isArray(campaign.recipients) ? campaign.recipients : [];
      const deliveryRows = await deliveries.find({ "payload.campaignId": campaignId }, {
        projection: { status: 1, attempts: 1, lastError: 1, nextAttemptAt: 1 },
      }).toArray();
      const sent = recipients.filter((recipient: any) => recipient.status === "sent").length;
      const failedRecipients = recipients.filter((recipient: any) => recipient.status === "failed").map((recipient: any) => recipient.email);
      // Invites not sent at delivery time because they were revoked, or the person applied meanwhile.
      const skipped = recipients.filter((recipient: any) => recipient.status === "skipped").length;
      const queued = recipients.length - sent - failedRecipients.length - skipped;
      const retryingRows = deliveryRows.filter(row => row.status === "pending" && row.attempts > 0);
      const latestError = [...deliveryRows].filter(row => row.lastError).sort((a, b) => Number(b.attempts) - Number(a.attempts))[0]?.lastError || "";
      const nextRetryAt = retryingRows.map(row => row.nextAttemptAt).sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0] || null;
      return {
        campaignId,
        subject: campaign.subject,
        total: recipients.length,
        sent,
        queued,
        failed: failedRecipients.length,
        failedRecipients,
        skipped,
        retrying: retryingRows.length,
        lastError: latestError,
        nextRetryAt,
        complete: queued === 0,
        createdAt: campaign.createdAt,
      };
    }

    const format = params.format === "html" || params.format === "text" || params.format === "invite" ? params.format as "html" | "text" | "invite" : "";
    const invite = format === "invite";
    // Invite emails are rendered per recipient on the server, so the subject and body are fixed.
    // An invite may be for one published role; it names the role and opens the form with it chosen.
    const programId = invite ? text(params.programId).trim() : "";
    const role = programId ? await collection("programs").findOne({ _id: programId, status: { $nin: ["draft", "archived"] } }, { projection: { name: 1 } }) : null;
    if (programId && !role) throw new DomainError("INVALID_REQUEST", "Choose a published internship role for the invitation.");
    const programName = role ? String(role.name || programId) : "";
    const subject = invite ? applicationInviteSubject(programName) : text(params.subject).trim();
    const body = invite ? "" : text(params.body);
    const inviteDays = Number(params.inviteDays);
    if (invite && !isInviteExpiryDays(inviteDays)) {
      throw new DomainError("INVALID_REQUEST", "Choose how long the invite links stay valid.");
    }
    if (!subject || subject.length > 160 || /[\r\n]/.test(subject)) {
      throw new DomainError("INVALID_REQUEST", "Enter an email subject of up to 160 characters.");
    }
    if (!format || (!invite && (!body.trim() || body.length > MAX_BODY_LENGTH))) {
      throw new DomainError("INVALID_REQUEST", "Choose a template with a message of up to 100,000 characters.");
    }
    if (!Array.isArray(params.recipients) || params.recipients.length < 1 || params.recipients.length > MAX_RECIPIENTS) {
      throw new DomainError("INVALID_REQUEST", `Add between 1 and ${MAX_RECIPIENTS} email addresses.`);
    }
    const recipients = new Map<string, string>();
    const usesRecipientGreeting = invite || (format === "html" && body.includes(CUSTOM_EMAIL_GREETING));
    for (const value of params.recipients as unknown[]) {
      const entry = value && typeof value === "object" ? value as Record<string, unknown> : { email: value };
      const email = text(entry.email).trim().toLowerCase();
      if (email.length > 254 || !EMAIL_RE.test(email)) {
        throw new DomainError("INVALID_REQUEST", "Check the recipient list and remove any invalid email addresses.");
      }
      const name = usesRecipientGreeting ? normalizeCustomEmailName(entry.name) : "";
      if (!recipients.get(email)) recipients.set(email, name);
    }
    const normalizedRecipients = [...recipients].map(([email, name]) => name ? { email, name } : email);

    return transact(key, actor, { method, params: { ...params, recipients: normalizedRecipients } }, async session => {
      const campaignId = `CEM-${randomUUID()}`;
      const createdAt = new Date();
      // A fresh copy each run, because a retried transaction runs this callback again.
      const sendTo = new Map(recipients);
      const skipped: string[] = [];
      if (invite) {
        // People who already applied don't need an invite.
        // For a role's invitation, only people who applied for that role (they may apply for others).
        const applied = await collection("applications").find({ email: { $in: [...sendTo.keys()] }, ...(role ? { programId } : {}) }, { session, projection: { email: 1 } }).toArray();
        for (const { email } of applied) if (sendTo.delete(String(email))) skipped.push(String(email));
        if (!sendTo.size) throw new DomainError("INVALID_REQUEST", "Everyone on this list has already applied, so no invites were sent.");
      }
      // Not `expiresAt`: that field is the campaign's own TTL.
      const inviteExpiry = invite ? inviteExpiresAt(inviteDays, createdAt) : null;
      const row: Row = {
        _id: campaignId,
        createdBy: actor!.id,
        subject,
        ...(invite ? { inviteDays, inviteExpiresAt: inviteExpiry } : { body }),
        format,
        createdAt,
        recipients: [...sendTo.keys()].map(email => ({ email, status: "queued" })),
      };
      await campaigns.insertOne(row, { session });
      const inviteIds = inviteExpiry
        ? await invites.createForCampaign([...sendTo].map(([email, name]) => ({ email, name })), { campaignId, expiresAt: inviteExpiry, createdBy: actor!.id, programId: role ? programId : "", programName }, session)
        : null;
      await outbox.enqueueMany([...sendTo].map(([to, name]) => ({
        type: "customEmail",
        payload: { campaignId, to, name, ...(inviteIds ? { inviteId: inviteIds.get(to)! } : {}) },
      })), session);
      return { campaignId, total: sendTo.size, queued: true, createdAt: createdAt.toISOString(), skipped };
    });
  }

  return { initialize, supports: (method: string) => methods.has(method), execute };
}
