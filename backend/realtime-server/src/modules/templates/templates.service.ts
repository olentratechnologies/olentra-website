import { AUTOMATED_EMAILS, emailDefinition, validateEmailTemplate, type AutomatedEmailId } from "../email-templates/automated-templates";
import { createInternshipMailer } from "../../infrastructure/email/mailer";
import { randomUUID } from "node:crypto";
import type { ClientSession, Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { can, isAdmin } from "../access/policy";

type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const MAX_TEMPLATES = 50;

/**
 * Reusable messages for applicants and interns. Admins manage them; anyone
 * who can message applicants or interns can use them. Placeholders such as
 * {firstName} are filled in by the composer, never on the server.
 */
export function createTemplates({ collection, transact }: { collection: (name: string) => Collection<Row>; transact: Tx }) {
  const templates = collection("message_templates");
  const automated = collection("automated_email_templates");
  const methods = new Set(["template.list", "template.save", "template.delete", "automatedEmail.list", "automatedEmail.save", "automatedEmail.preview", "automatedEmail.view", "automatedEmail.reset"]);
  const shape = (row: Row) => ({ id: row._id, name: row.name, subject: row.subject, body: row.body, updatedOn: row.updatedOn });

  async function readAutomated(id: AutomatedEmailId) {
    const definition = emailDefinition(id);
    const saved = await automated.findOne({ _id: id });
    return saved ? validateEmailTemplate(id, saved) : { subject: definition.subject, body: definition.body };
  }
  async function initialize() { await templates.createIndex({ name: 1 }); }
  /** Made-up details for showing an automated email: a sample person, offer, interview, assignment or session. */
  function sampleOptions(id: string): Record<string, any> {
    const definition = { id };
    return {
          name: "Alex Kumar", programName: "Software Engineer Intern", applicationId: "OL-SAMPLE-123",
          scheduledAt: "2030-01-15T10:00:00.000Z", meetingUrl: "https://example.test/interview", portalUrl: ["selected", "direct-enrolled", "instant-offer"].includes(definition.id) ? "https://example.test/intern/verify?token=sample-only" : "https://example.test/intern/portal",
          magicLinkUrl: "https://example.test/intern/verify?token=sample-only", certificateVerifyUrl: "https://example.test/certificates/verify/SAMPLE",
          linkedinShareUrl: definition.id === "offer-accepted" ? "https://www.linkedin.com/feed/?shareActive=true" : "https://www.linkedin.com/sharing/share-offsite/?url=sample", schedule: {durationLabel:"1 calendar month",startOn:"2030-01-24",endOn:"2030-02-23",expiresOn:"2030-01-20T18:29:59.000Z",workMode:"Remote",schedule:"Part-time"}, interviewId: "INTV-SAMPLE", sequence: 1, cancelReason: definition.id === "interview-cancelled" ? "The interviewer is unavailable." : "",
          // A new project email shows a sample project with its tasks.
          ...(definition.id === "project-assigned" ? {
            portalUrl: "https://example.test/intern/portal/projects/PRJ-SAMPLE",
            project: { id: "PRJ-SAMPLE", name: "AI resume screener", startOn: "2030-01-24", dueOn: "2030-02-14", tasks: [{ title: "Research resume parsers", dueOn: "2030-01-29" }, { title: "Build the scoring API", dueOn: "2030-02-07" }, { title: "Demo and write-up", dueOn: "2030-02-14" }] },
          } : {}),
          // The day-before email shows a sample coming warning.
          ...(definition.id === "warning-upcoming" ? { portalUrl: "https://example.test/intern/portal/performance", warning: { level: 1, label: "", nextStep: "a first warning", on: "2030-01-24", reasons: ["No work reported: No task started, work submitted, daily update or check-in since 21 Jan, while 2 tasks wait for you."], todo: ["Post today's update, start a task or hand in work."], note: "", cleared: false, supportEmail: "intern.support@olentratechnologies.com", inactiveDays: 2 } } : {}),
          // A batch's welcome shows a sample first session.
          ...(definition.id.startsWith("batch-welcome") ? { welcome: { batch: "Batch 2", title: "Batch 2 Orientation Session", startsAt: "2030-01-18T12:30:00.000Z", minutes: 60, meetingUrl: "https://example.test/j/personal-link", note: "", uid: "sample", sequence: definition.id === "batch-welcome-moved" ? 1 : 0, ...(definition.id === "batch-welcome-moved" ? { previousStartsAt: "2030-01-17T12:30:00.000Z" } : {}) } } : {}),
          // A public assignment's emails show a sample assignment and link.
          ...(definition.id.startsWith("public-assignment-") ? {
            portalUrl: "https://example.test/careers/intern/assignment?token=sample-only",
            assessment: { title: "Build a Professional 3D Website", dueAt: ["public-assignment-not-opened", "public-assignment-halfway", "public-assignment-last-hour", "public-assignment-start-nudge", "public-assignment-second-chance"].includes(definition.id) ? new Date(Date.now() + (definition.id === "public-assignment-last-hour" ? 1 : definition.id === "public-assignment-start-nudge" ? 36 : definition.id === "public-assignment-second-chance" ? 24 : 12) * 3_600_000 + 60_000).toISOString() : "2030-01-16T18:29:00.000Z", previousDueAt: "2030-01-15T18:29:00.000Z", handIn: "your GitHub repository and your live deployment", hours: 24, mode: definition.id === "public-assignment-start-nudge" ? "start" : "sent", allowChanges: true, ...(definition.id === "public-assignment-received" ? { submitted: true, items: [{ label: "GitHub repository", value: "https://github.com/alex/3d-site" }, { label: "Live deployment", value: "https://alex-3d.vercel.app" }] } : {}) },
          } : {}),
};
  }

  async function execute(method: string, params: Record<string, any>, actor: Principal | null, key: string) {
    if (actor?.role !== "company") throw new DomainError("FORBIDDEN", "Staff access is required.");
    if (method.startsWith("automatedEmail.")) {
      if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can manage automated emails.");
      if (method === "automatedEmail.list") {
        const saved = new Map((await automated.find({}).toArray()).map(row => [row._id, row]));
        return AUTOMATED_EMAILS.map(definition => ({ ...definition, ...(saved.has(definition.id) ? validateEmailTemplate(definition.id, saved.get(definition.id)!) : {}), customized: saved.has(definition.id) }));
      }
      const definition = emailDefinition(text(params.id));
      if (method === "automatedEmail.preview") {
        // The template being edited, with sample details: never sends, never makes a real link.
        return createInternshipMailer("").renderAutomated(definition.id, sampleOptions(definition.id), validateEmailTemplate(definition.id, params));
      }
      if (method === "automatedEmail.view") {
        // What this kind of email looks like now (the saved template), with sample details. The Email log uses it.
        return { ...createInternshipMailer("").renderAutomated(definition.id, sampleOptions(definition.id), await readAutomated(definition.id)), name: definition.name };
      }
      const template = method === "automatedEmail.save" ? validateEmailTemplate(definition.id, params) : null;
      return transact(key, actor, { method, params }, async session => {
        if (template) await automated.updateOne({ _id: definition.id }, { $set: { ...template, updatedOn: new Date().toISOString(), updatedBy: actor.id } }, { session, upsert: true });
        else await automated.deleteOne({ _id: definition.id }, { session });
        return { ...definition, ...(template || {}), customized: !!template };
      });
    }
    if (method === "template.list") {
      if (!isAdmin(actor) && !can(actor, "messages.applicants") && !can(actor, "messages.interns")) throw new DomainError("FORBIDDEN", "Your role cannot send messages.");
      return (await templates.find({}).sort({ name: 1 }).limit(MAX_TEMPLATES).toArray()).map(shape);
    }
    if (!isAdmin(actor)) throw new DomainError("FORBIDDEN", "Only an admin can manage message templates.");
    if (method === "template.delete") {
      return transact(key, actor, { method, params }, async session => {
        const removed = await templates.deleteOne({ _id: text(params.id) }, { session });
        if (!removed.deletedCount) throw new DomainError("NOT_FOUND", "Template not found.");
        return { deleted: true };
      });
    }
    const name = text(params.name).slice(0, 60), subject = text(params.subject).slice(0, 160), body = text(params.body);
    if (!name || !subject || !body || body.length > 5000) throw new DomainError("INVALID_REQUEST", "Give the template a name, a subject and a message of up to 5,000 characters.");
    return transact(key, actor, { method, params }, async session => {
      const now = new Date().toISOString(), id = text(params.id);
      if (id) {
        const updated = await templates.findOneAndUpdate({ _id: id }, { $set: { name, subject, body, updatedOn: now } }, { session, returnDocument: "after" });
        if (!updated) throw new DomainError("NOT_FOUND", "Template not found.");
        return shape(updated);
      }
      if (await templates.countDocuments({}, { session }) >= MAX_TEMPLATES) throw new DomainError("INVALID_REQUEST", `Keep at most ${MAX_TEMPLATES} templates.`);
      const row: Row = { _id: `TPL-${randomUUID()}`, name, subject, body, createdOn: now, updatedOn: now };
      await templates.insertOne(row, { session });
      return shape(row);
    });
  }
  return { initialize, readAutomated, supports: (method: string) => methods.has(method), execute };
}
