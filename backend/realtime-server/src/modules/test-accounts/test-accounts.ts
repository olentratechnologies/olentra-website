import type { ClientSession, Collection, Document } from "mongodb";
import { accountApplicationIds } from "../../shared/account-applications";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import type { TestDirectory } from "../../shared/test-scope";
import { isAdmin } from "../access/policy";
import { auditDecision } from "../audit/decision-audit";
import { batchOf, batchParam } from "../programs/batches";

/**
 * Test accounts: applications made from the dashboard's test application form (`test: true`).
 * Admins list them (Full-time / Part-time), see how far each has got, open the intern portal as
 * one (a one-time sign-in link for a new tab, the same stage rule as real applicants: Selected or
 * Joined), and delete one completely. Everything here refuses real applications.
 */
type Row = Document & { _id: string };
type Tx = <T>(key: string, actor: Principal | null, input: unknown, fn: (session: ClientSession) => Promise<T>) => Promise<T>;
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const emailOf = (value: unknown) => text(value).toLowerCase();
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : typeof value === "string" ? value : null);
/** Real applicants get their portal from selection onwards; test accounts follow the same rule. */
export const PORTAL_STATUSES = ["Selected", "Joined"];

/** Where a test account has got to, in the order a real applicant goes. Exported for tests. */
export function testStage({ application, offer, intern, onboarding, interview }: { application: Row; offer?: Row | null; intern?: Row | null; onboarding?: Row | null; interview?: Row | null }) {
  if (intern?.status === "Completed") return "Completed";
  if (intern?.status === "Dropped") return "Dropped";
  if (intern?.status === "Paused") return "Paused";
  if (application.status === "Joined") return "Joined";
  if (["Rejected", "Declined", "Withdrawn"].includes(String(application.status))) return String(application.status);
  if (onboarding?.status === "Submitted") return "Onboarding submitted";
  if (offer?.status === "Accepted") return "Offer accepted";
  if (offer?.status === "Sent") return "Offer sent";
  if (application.status === "Selected") return "Selected";
  if (interview && application.status === "Shortlisted") return "Interview scheduled";
  return String(application.status || "Applied");
}

export function createTestAccounts({ collection, transact, tests, portalLink, removeAttendance, removeQuidlo, erase, onChanged }: {
  collection: (name: string) => Collection<Row>;
  transact: Tx;
  tests: TestDirectory;
  /** A one-time portal sign-in link (from the auth service); null when the server can't make one. */
  portalLink: (email: string, applicationId: string) => Promise<string | null>;
  /** Removes the account's Zoom registrations; returns notes for anything Zoom refused. */
  removeAttendance: (applicationId: string) => Promise<string[]>;
  /** Removes the account from Quidlo if it was invited; returns a note if that failed. */
  removeQuidlo: (applicationId: string, actor: Principal) => Promise<string | null>;
  /** The applicant erase, in its test-account form. */
  erase: (applicationId: string, beforeCommit: (session: ClientSession) => Promise<void>) => Promise<Record<string, number>>;
  onChanged: () => void;
}) {
  const applications = collection("applications"), offers = collection("offers"), interns = collection("interns"), onboarding = collection("onboarding");
  const interviews = collection("interviews"), assessments = collection("assessments"), acks = collection("handbook_acknowledgements");
  const registrations = collection("attendance_registrations"), certificates = collection("certificates"), accounts = collection("accounts"), audit = collection("staff_audit");
  const methods = new Set(["testAccount.list", "testAccount.portalLink", "testAccount.delete"]);

  async function testApplication(applicationId: string) {
    const application = await applications.findOne({ _id: applicationId });
    if (!application) throw new DomainError("NOT_FOUND", "Test account not found.");
    if (application.test !== true) throw new DomainError("FORBIDDEN", "This is a real application. Only test accounts can be opened or deleted here.");
    return application;
  }

  async function list(p: Record<string, any>) {
    const schedule = p.schedule === "full_time" || p.schedule === "part_time" ? p.schedule : null;
    const batch = batchParam(p.batch);
    let all = await applications.find({ test: true }, { projection: { name: 1, email: 1, schedule: 1, status: 1, appliedOn: 1, program: 1, testSubmittedBy: 1, batch: 1 } }).sort({ appliedOn: -1, _id: -1 }).limit(1000).toArray();
    if (batch) {
      // One batch: the schedule counts and the list cover only its accounts (an intern's own batch wins).
      const joined = new Map((await interns.find({ applicationId: { $in: all.map(row => row._id) } }, { projection: { applicationId: 1, batch: 1 } }).toArray()).map(row => [String(row.applicationId), row]));
      all = all.filter(row => batchOf(row, joined.get(row._id)) === batch);
    }
    const counts = { full_time: all.filter(row => row.schedule === "full_time").length, part_time: all.filter(row => row.schedule === "part_time").length, all: all.length };
    const rows = schedule ? all.filter(row => row.schedule === schedule) : all;
    const ids = rows.map(row => row._id);
    const latestBy = (items: Row[], field = "applicationId") => {
      const map = new Map<string, Row>();
      for (const item of items) map.set(String(item[field]), item);
      return map;
    };
    const [offerRows, internRows, forms, interviewRows, assessmentRows, ackRows, regRows, certRows, accountRows, staff] = await Promise.all([
      offers.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1, startOn: 1, endOn: 1 } }).toArray(),
      interns.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1, batch: 1 } }).toArray(),
      onboarding.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1 } }).toArray(),
      interviews.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, scheduledAt: 1, status: 1 } }).toArray(),
      assessments.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, sentAt: 1, "submission.submittedAt": 1, "review.decision": 1 } }).toArray(),
      acks.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1 } }).toArray(),
      registrations.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, status: 1, coveredFrom: 1, coveredTo: 1 } }).toArray(),
      certificates.find({ applicationId: { $in: ids } }, { projection: { applicationId: 1, certificateNumber: 1 } }).toArray(),
      accounts.find({ $or: [{ applicationId: { $in: ids } }, { applicationIds: { $in: ids } }], role: "intern" }, { projection: { applicationId: 1, applicationIds: 1 } }).toArray(),
      accounts.find({ _id: { $in: [...new Set(rows.map(row => text(row.testSubmittedBy)).filter(Boolean))] } }, { projection: { name: 1 } }).toArray(),
    ]);
    const offerBy = latestBy(offerRows), internBy = latestBy(internRows), formBy = latestBy(forms), interviewBy = latestBy(interviewRows), assessmentBy = latestBy(assessmentRows);
    const regBy = latestBy(regRows), certBy = latestBy(certRows), staffBy = new Map(staff.map(row => [row._id, String(row.name || "")]));
    const acked = new Set(ackRows.map(row => String(row.applicationId))), withAccount = new Set(accountRows.flatMap(row => accountApplicationIds(row)));
    const items = rows.map(application => {
      const id = application._id, offer = offerBy.get(id), intern = internBy.get(id), assessment = assessmentBy.get(id), reg = regBy.get(id);
      return {
        applicationId: id, name: String(application.name || ""), email: String(application.email || ""), scheduleId: String(application.schedule || ""), program: String(application.program || ""),
        appliedOn: iso(application.appliedOn), createdBy: staffBy.get(text(application.testSubmittedBy)) || null, batch: text(intern?.batch) || text(application.batch),
        status: String(application.status || ""), stage: testStage({ application, offer, intern, onboarding: formBy.get(id), interview: interviewBy.get(id) }),
        internship: offer?.status === "Accepted" ? { startOn: offer.startOn || null, endOn: offer.endOn || null } : null,
        checks: {
          account: withAccount.has(id),
          handbook: acked.has(id),
          assignment: !assessment ? null : assessment.review?.decision ? `Reviewed: ${assessment.review.decision}` : assessment.submission?.submittedAt ? "Handed in" : "Sent",
          attendance: reg ? String(reg.status || "") : null,
          certificate: Boolean(certBy.get(id)),
        },
        canOpenPortal: PORTAL_STATUSES.includes(String(application.status)),
      };
    });
    return { total: items.length, counts, items };
  }

  async function execute(method: string, p: Record<string, any>, actor: Principal | null, key: string) {
    if (!actor || !isAdmin(actor)) throw new DomainError("FORBIDDEN", "Admin access is required for test accounts.");
    if (method === "testAccount.list") return list(p);
    const application = await testApplication(text(p.applicationId));
    if (method === "testAccount.portalLink") {
      if (!PORTAL_STATUSES.includes(String(application.status))) throw new DomainError("CONFLICT", "The portal opens once the application is Selected, the same as for real applicants. Move it to Selected first.");
      const url = await portalLink(emailOf(application.email), application._id);
      if (!url) throw new DomainError("SERVICE_UNAVAILABLE", "Portal sign-in links aren't available on this server.");
      await transact(key, actor, { method, params: { applicationId: application._id } }, async session => auditDecision(audit, session, actor, "testAccount.portalOpened", application._id, { name: application.name }));
      // Never kept: the link works once, for 15 minutes.
      return { url, expiresInMinutes: 15 };
    }
    if (method === "testAccount.delete") {
      if (emailOf(p.confirmEmail) !== emailOf(application.email)) throw new DomainError("INVALID_REQUEST", "Type the test account's email address to confirm.");
      // Outside services first, so nothing is left behind pointing at a deleted account.
      const notes = [...await removeAttendance(application._id)];
      const quidloNote = await removeQuidlo(application._id, actor);
      if (quidloNote) notes.push(quidloNote);
      const removed = await erase(application._id, session => auditDecision(audit, session, actor, "testAccount.deleted", application._id, { name: application.name, email: application.email }));
      tests.invalidate();
      onChanged();
      return { deleted: true, removed, notes };
    }
    throw new DomainError("NOT_IMPLEMENTED", "This action is not available.");
  }

  return { supports: (method: string) => methods.has(method), execute };
}
