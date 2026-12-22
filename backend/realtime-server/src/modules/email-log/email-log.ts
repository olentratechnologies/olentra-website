import type { ClientSession, Collection, Document } from "mongodb";
import type { OutboxRow } from "../outbox/outbox";
import { AUTOMATED_EMAILS } from "../email-templates/automated-templates";
import { emailLabel } from "../outbox/email-progress";

/**
 * A staff-only record of every email the internship system sends: on each applicant's
 * timeline, and all together on the admins' Email log page. One entry per outbox row
 * (same id), written once the email has finally been sent or has failed for good, plus
 * emails sent directly (sign-in and password-reset links). Emails the system decided not
 * to send (an outdated reminder, rejection emails switched off) are not logged.
 * Emails that aren't about an applicant (staff password resets, custom emails to other
 * addresses) have an empty `applicationId`.
 */
export type EmailLogEntry = {
  _id: string;
  applicationId: string;
  to: string;
  label: string;
  /** The short type the log filters by ("Shortlisted", "Custom email", "Sign-in link"…). */
  kind?: string;
  /** "direct" for emails sent without the outbox; those can't be retried from the log. */
  source?: "outbox" | "direct";
  status: "sent" | "failed";
  error?: string;
  at: Date;
};

/** The short type of a logged email from its label: "Custom email: Welcome" → "Custom email". */
export function kindOf(label: string) {
  return String(label || "Email").split(/:\s| \(/)[0]!.trim().slice(0, 80) || "Email";
}

/** The short type of an outbox email, for new log entries. */
function kindOfRow(row: Pick<OutboxRow, "type" | "payload">) {
  if (row.type === "applicationConfirmation") return "Application received";
  if (row.type === "magicLink") return "Sign-in link";
  return emailLabel(row);
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Failed outbox emails stay retryable for this long (the outbox removes them after a week). */
const RETRY_WINDOW_MS = 7 * 86_400_000;
export const EMAIL_LOG_MAX_PAGE = 100;

export type EmailLogQuery = { status?: string; kind?: string; q?: string; from?: string; to?: string; page?: number; pageSize?: number };

const STATUS_LABELS: Record<string, string> = {
  ...Object.fromEntries(AUTOMATED_EMAILS.map(email => [email.id, email.name])),
  rejected: "Application not selected",
};
/** Logged labels that aren't an automated email's own name. */
const TEMPLATE_ALIASES: Record<string, string> = { "Sign-in link": "signin" };
const TEMPLATE_BY_NAME = new Map<string, string>([...AUTOMATED_EMAILS.map(email => [email.name, email.id] as [string, string]), ...Object.entries(TEMPLATE_ALIASES)]);
/**
 * The automated email a logged email was made from, from its label, so the log can show what it
 * looks like without keeping a copy. Null for custom emails, calendar invites, notices and tasks.
 */
export function templateIdOf(label: string) {
  return TEMPLATE_BY_NAME.get(label) ?? TEMPLATE_BY_NAME.get(kindOf(label)) ?? null;
}

export function createEmailLog({ collection }: { collection: (name: string) => Collection<any> }) {
  const log = collection("email_log") as Collection<EmailLogEntry>;
  const applications = collection("applications");
  const outbox = collection("outbox") as Collection<OutboxRow>;
  const campaigns = collection("custom_email_campaigns");

  /**
   * Which of these failed outbox emails can really be sent again. A custom email needs its
   * campaign's text, which is removed once the campaign has finished sending; an invite is
   * rebuilt from the invite itself, and every other email from its own record.
   */
  async function resendable(rows: Pick<OutboxRow, "_id" | "type" | "payload">[], session?: ClientSession) {
    const plain = rows.filter(row => row.type === "customEmail" && !row.payload?.inviteId);
    const campaignIds = [...new Set(plain.map(row => String(row.payload?.campaignId || "")).filter(Boolean))];
    const withText = new Set(campaignIds.length
      ? (await campaigns.find({ _id: { $in: campaignIds as any[] } }, { projection: { body: 1 }, ...(session ? { session } : {}) }).toArray()).filter(row => typeof row.body === "string" && row.body.trim()).map(row => String(row._id))
      : []);
    return new Set(rows.filter(row => row.type !== "customEmail" || row.payload?.inviteId || withText.has(String(row.payload?.campaignId || ""))).map(row => row._id));
  }

  /** Works out who an outbox email was for and what to call it; null only when it has no recipient at all. */
  async function describe(row: OutboxRow): Promise<{ applicationId: string; to: string; label: string; kind: string } | null> {
    const p = row.payload || {};
    let applicationId = String(p.applicationId || "");
    let application: Document | null = null;
    if (!applicationId && row.type === "customEmail" && p.to) {
      application = await applications.findOne({ email: String(p.to).trim().toLowerCase() }, { projection: { email: 1 } });
      applicationId = application ? String(application._id) : "";
    }
    if (applicationId) application ||= await applications.findOne({ _id: applicationId as any }, { projection: { email: 1 } });
    // An email that isn't about an applicant (or whose applicant was erased) is still logged, by address.
    if (!application) applicationId = "";
    // A test of a batch's welcome email went to the admin, not to the applicant it was based on.
    if (p.testTo) applicationId = "";
    // Where the email really went (noted while sending), else where it was addressed.
    const to = String(p.sentTo || p.to || application?.email || "");
    if (!to) return null;
    let label: string;
    switch (row.type) {
      case "applicationConfirmation": label = "Application received"; break;
      case "magicLink": label = "Sign-in link"; break;
      case "applicantStatus": label = STATUS_LABELS[p.status || ""] || `Status update (${p.status})`; break;
      case "interview": label = p.status === "Cancelled" ? "Interview cancelled" : "Interview scheduled or updated"; break;
      case "interviewReminder": label = "Interview reminder"; break;
      case "taskAssigned":
      case "taskReminder": {
        if (p.mode === "deadlines") {
          let count = 0;
          try { count = JSON.parse(p.items || "[]").length; } catch { /* an unreadable list keeps the plain label */ }
          label = `Task deadline reminder${count > 1 ? `: ${count} tasks` : ""}`;
          break;
        }
        const task = await collection("tasks").findOne({ _id: p.taskId }, { projection: { title: 1 } });
        label = `${row.type === "taskReminder" ? "Task reminder" : "New task assigned"}${task?.title ? `: ${task.title}` : ""}`;
        break;
      }
      case "workReviewed": {
        const submission = await collection("submissions").findOne({ _id: p.submissionId }, { projection: { taskId: 1 } });
        const task = submission && await collection("tasks").findOne({ _id: submission.taskId }, { projection: { title: 1 } });
        label = `Work reviewed${task?.title ? `: ${task.title}` : ""}`;
        break;
      }
      case "customEmail": {
        const campaign = await collection("custom_email_campaigns").findOne({ _id: p.campaignId }, { projection: { subject: 1 } });
        label = `${p.inviteId ? "Application invite" : "Custom email"}${campaign?.subject ? `: ${campaign.subject}` : ""}`;
        break;
      }
      case "standupInvite": label = "Standup calendar invite"; break;
      case "staffInvite": label = "Staff invite"; break;
      case "notice": label = String(p.subject || "Notice"); break;
      default: label = String(row.type);
    }
    return { applicationId, to, label: label.replace(/[\r\n]+/g, " ").slice(0, 200), kind: kindOfRow(row) };
  }

  return {
    async initialize() {
      await Promise.all([
        log.createIndex({ applicationId: 1, at: -1 }),
        log.createIndex({ at: -1 }),
        log.createIndex({ status: 1, at: -1 }),
        log.createIndex({ kind: 1, at: -1 }),
      ]);
    },

    /** Gives entries logged before types were recorded their type, from the label. Safe to repeat. */
    async backfillKinds() {
      let updated = 0;
      for (const label of await log.distinct("label", { kind: { $exists: false } })) {
        updated += (await log.updateMany({ label, kind: { $exists: false } }, { $set: { kind: kindOf(String(label)) } })).modifiedCount;
      }
      return updated;
    },

    /** Records one outbox email's final outcome; superseded (deliberately unsent) emails are skipped. */
    async recordOutbox(row: OutboxRow, outcome: "sent" | "superseded" | "failed", error?: string, at = new Date()) {
      if (outcome === "superseded") return;
      const described = await describe(row);
      if (!described) return;
      await log.updateOne(
        { _id: row._id },
        { $setOnInsert: { ...described, source: "outbox", status: outcome, ...(error ? { error: error.slice(0, 300) } : {}), at } },
        { upsert: true },
      );
    },

    /** Records an email sent directly rather than through the outbox (e.g. a requested sign-in link). */
    async recordDirect(entry: Omit<EmailLogEntry, "_id" | "at" | "source"> & { at?: Date }) {
      await log.insertOne({ _id: `MAIL-${crypto.randomUUID()}`, ...entry, kind: entry.kind || kindOf(entry.label), source: "direct", at: entry.at || new Date() });
    },

    /** Copies emails the outbox still remembers (it keeps them a week) into the log. Safe to repeat. */
    async backfill(outboxRows: Collection<OutboxRow>) {
      let copied = 0;
      for await (const row of outboxRows.find({ status: { $in: ["sent", "failed"] } })) {
        const before = await log.countDocuments({ _id: row._id }, { limit: 1 });
        if (before) continue;
        await this.recordOutbox(row, row.status as "sent" | "failed", row.lastError, row.sentAt || row.createdAt);
        copied++;
      }
      return copied;
    },

    /**
     * The admins' Email log: newest first, filtered by status, type, text (address or
     * subject) and dates, a page at a time, with each applicant's name and whether a
     * failed email can still be retried.
     */
    async search(query: EmailLogQuery = {}, now = new Date()) {
      const pageSize = Math.min(Math.max(Math.trunc(Number(query.pageSize)) || 50, 1), EMAIL_LOG_MAX_PAGE);
      const page = Math.max(Math.trunc(Number(query.page)) || 1, 1);
      const base: Document = {};
      const kind = typeof query.kind === "string" ? query.kind.trim() : "";
      if (kind) base.kind = kind;
      const text = typeof query.q === "string" ? query.q.trim().slice(0, 120) : "";
      if (text) { const pattern = { $regex: escapeRegex(text), $options: "i" }; base.$or = [{ to: pattern }, { label: pattern }]; }
      const from = query.from ? new Date(query.from) : null, to = query.to ? new Date(query.to) : null;
      if ((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))) {
        base.at = { ...(from && !Number.isNaN(from.getTime()) ? { $gte: from } : {}), ...(to && !Number.isNaN(to.getTime()) ? { $lt: to } : {}) };
      }
      const status = query.status === "sent" || query.status === "failed" ? query.status : "";
      const filter = status ? { ...base, status } : base;
      const [rows, total, sent, failed, kinds] = await Promise.all([
        log.find(filter).sort({ at: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
        log.countDocuments(filter),
        log.countDocuments({ ...base, status: "sent" }),
        log.countDocuments({ ...base, status: "failed" }),
        log.distinct("kind"),
      ]);
      const appIds = [...new Set(rows.map(row => row.applicationId).filter(Boolean))];
      const names = new Map((appIds.length ? await applications.find({ _id: { $in: appIds as any[] } }, { projection: { name: 1 } }).toArray() : []).map(row => [String(row._id), String(row.name || "")]));
      const failedIds = rows.filter(row => row.status === "failed" && row.source !== "direct" && now.getTime() - row.at.getTime() < RETRY_WINDOW_MS).map(row => row._id);
      const retryable = failedIds.length ? await resendable(await outbox.find({ _id: { $in: failedIds }, status: "failed" }, { projection: { _id: 1, type: 1, payload: 1 } }).toArray()) : new Set<string>();
      return {
        items: rows.map(row => ({
          id: row._id, at: row.at.toISOString(), kind: row.kind || kindOf(row.label), label: row.label, to: row.to, status: row.status,
          ...(row.error ? { error: row.error } : {}),
          applicationId: row.applicationId || null, applicantName: row.applicationId ? names.get(row.applicationId) || null : null,
          retryable: retryable.has(row._id),
          templateId: templateIdOf(row.label),
        })),
        total, page, pageSize, counts: { sent, failed, all: sent + failed },
        kinds: (kinds.filter(Boolean) as string[]).sort((a, b) => a.localeCompare(b)),
      };
    },

    /**
     * Sends failed emails again: each one's outbox row goes back in the queue and its log
     * entry is removed, so the new outcome is logged fresh. Only emails that went through
     * the outbox and failed in the last week can be retried.
     */
    async retry(ids: string[], session?: ClientSession) {
      const opts = session ? { session } : {};
      const retried: { id: string; applicationId: string; to: string; label: string }[] = [], skipped: { id: string; reason: string }[] = [];
      for (const id of ids) {
        const entry = await log.findOne({ _id: id }, opts);
        if (!entry) { skipped.push({ id, reason: "This email is no longer in the log." }); continue; }
        if (entry.status !== "failed") { skipped.push({ id, reason: "This email was sent." }); continue; }
        if (entry.source === "direct") { skipped.push({ id, reason: "Sign-in and password links can't be resent from here. Ask them to request a new one." }); continue; }
        const row = await outbox.findOne({ _id: id, status: "failed" }, opts);
        if (!row) { skipped.push({ id, reason: "Failed more than 7 days ago. Redo the action that sent it." }); continue; }
        if (!(await resendable([row], session)).has(id)) { skipped.push({ id, reason: "This custom email’s text is no longer kept. Send it again from Custom email." }); continue; }
        const reset = await outbox.updateOne(
          { _id: id, status: "failed" },
          { $set: { status: "pending", attempts: 0, nextAttemptAt: new Date(), leaseUntil: null }, $unset: { lastError: "", expiresAt: "", sentAt: "" } },
          opts,
        );
        if (!reset.modifiedCount) { skipped.push({ id, reason: "Failed more than 7 days ago. Redo the action that sent it." }); continue; }
        await log.deleteOne({ _id: id }, opts);
        retried.push({ id, applicationId: entry.applicationId, to: entry.to, label: entry.label });
      }
      return { retried, skipped };
    },

    async list(applicationId: string, limit = 200) {
      const rows = await log.find({ applicationId }).sort({ at: -1 }).limit(limit).toArray();
      return rows.map(row => ({ id: row._id, label: row.label, to: row.to, status: row.status, ...(row.error ? { error: row.error } : {}), at: row.at.toISOString() }));
    },
  };
}
