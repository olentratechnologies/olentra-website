import type { ClientSession, Collection, Document } from "mongodb";
import { id } from "../../shared/ids";
import type { Principal } from "../../shared/principal";

/**
 * Application decisions share the staff audit log. Rows are written inside
 * the decision's own transaction, so a decision and its audit row always
 * commit (or roll back) together. Actions are prefixed by area, which is
 * what the audit viewer filters on.
 */
export const AUDIT_AREAS = {
  staff: /^(staff|role|admin)\./,
  applications: /^(application|offer|onboarding|certificate|applicant)\./,
  attendance: /^attendance\./,
  testAccounts: /^testAccount\./,
  programs: /^(program|media)\./,
  /** Public assignments: setup, sending, reminders, extensions and reviews. */
  publicAssignments: /^publicAssignment\./,
  projects: /^(project|github)\./,
  /** Staff opening, exporting or configuring the intern activity dashboard. */
  activity: /^activity\./,
  /** Outside tools interns are added to: Quidlo and Slack. */
  integrations: /^(quidlo|slack)\./,
  /** Work standards: warnings, leave, pauses, resumes and the policy. */
  warnings: /^warnings\./,
  /** AI agents and the project library: keys, library projects, assignments and the skill list. */
  agent: /^(agentKey|agentProposal|library|assignment|skill|automation)\./,
  /** The settings of the portal assistant and the staff assistant. */
  assistant: /^(assistant|staffAssistant)\./,
} as const;
export type AuditArea = keyof typeof AUDIT_AREAS;

export async function auditDecision(audit: Collection<any>, session: ClientSession, actor: Principal | null, action: string, targetId: string, detail: Document = {}) {
  if (actor?.role !== "company") return;
  await audit.insertOne({ _id: id("AUD"), action, actorId: actor.id, actorName: actor.name, targetId, detail, createdAt: new Date() }, { session });
}

/** An audit row with no transaction around it, e.g. a staff member viewing or exporting personal data. */
export async function auditEvent(audit: Collection<any>, actor: Principal | null, action: string, targetId: string, detail: Document = {}, at = new Date()) {
  if (actor?.role !== "company") return;
  await audit.insertOne({ _id: id("AUD"), action, actorId: actor.id, actorName: actor.name, targetId, detail, createdAt: at });
}
