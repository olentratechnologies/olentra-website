import { expect, test } from "bun:test";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
let seq = 0;
const key = () => `bulk-reject-${String(++seq).padStart(6, "0")}`;

/**
 * new / review: unprocessed → listed. quiet: rejected, never emailed → listed as "no-email".
 * told: rejected and emailed → not listed. picked: selected → not listed.
 */
function setup({ rejectionEmails = false } = {}) {
  const store = createMemoryDb();
  const app = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status, schedule: "full_time", program: "Software Engineer Intern", version: 1, appliedOn: `2026-11-0${seq % 9 + 1}T00:00:00.000Z`, history: [], ...extra });
  store.seed("test_applications", [app("new", "Applied"), app("review", "Under Review", { schedule: "part_time" }), app("quiet", "Rejected"), app("told", "Rejected"), app("picked", "Selected")]);
  store.seed("test_email_log", [{ _id: "LOG-1", applicationId: "told", label: "Application not selected", status: "sent", at: new Date() }]);
  store.seed("test_settings", [{ _id: "program", rejectionEmails }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  return { store, domain, sent };
}

test("lists unprocessed applications and rejected ones that were never emailed", async () => {
  const { domain } = setup();
  const result = await domain.execute("application.unprocessed", {}, admin, "");
  expect(result).toMatchObject({ count: 3, unprocessed: 2, noEmail: 1 });
  expect(Object.fromEntries(result.items.map((item: any) => [item.applicationId, item.group]))).toEqual({ new: "unprocessed", review: "unprocessed", quiet: "no-email" });
  expect((await domain.execute("application.unprocessed", { schedule: "part_time" }, admin, "")).items.map((item: any) => item.applicationId)).toEqual(["review"]);
});

test("rejecting sends the email even with the Settings switch off, and catches up on earlier rejections", async () => {
  const { domain, store, sent } = setup({ rejectionEmails: false });
  const result = await domain.execute("application.rejectMany", { applicationIds: ["new", "quiet", "told", "picked"] }, admin, key());
  expect(result.rejected).toBe(1);
  expect(result.emailed).toBe(2);
  expect(result.skipped.map((item: any) => item.applicationId).sort()).toEqual(["picked", "told"]);
  expect(store.collection("test_applications").rows.find(row => row._id === "new")!.status).toBe("Rejected");
  expect(store.collection("test_applications").rows.find(row => row._id === "picked")!.status).toBe("Selected");
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.map(notice => [notice.to, notice.status]).sort()).toEqual([["new@x.test", "rejected"], ["quiet@x.test", "rejected"]]);
  expect(store.collection("test_staff_audit").rows.map(row => row.action).sort()).toEqual(["application.rejectionEmailSent", "application.status"]);
});

test("without the email, a rejection still respects the Settings switch", async () => {
  const { domain, sent } = setup({ rejectionEmails: false });
  const result = await domain.execute("application.rejectMany", { applicationIds: ["new", "quiet"], sendEmail: false }, admin, key());
  expect(result).toMatchObject({ rejected: 1, emailed: 0 });
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent).toEqual([]);
});

test("the email is dropped if the decision changed before it went out", async () => {
  const { domain, store, sent } = setup();
  await domain.execute("application.rejectMany", { applicationIds: ["new"] }, admin, key());
  store.collection("test_applications").rows.find(row => row._id === "new")!.status = "Shortlisted";
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent).toEqual([]);
});

test("only admins can reject in bulk", async () => {
  const { domain } = setup();
  const recruiter: Principal = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read", "applications.review"] };
  await expect(domain.execute("application.unprocessed", {}, recruiter, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("application.rejectMany", { applicationIds: ["new"] }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("application.rejectMany", { applicationIds: [] }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("the rejection email is the editable template, with no buttons", () => {
  const rendered = createInternshipMailer("").renderAutomated("rejected", { name: "Alex Kumar", programName: "Software Engineer Intern", portalUrl: "https://olentra.test/intern/portal" });
  expect(rendered.subject).toBe("Update on your Olentra internship application (Software Engineer Intern)");
  expect(rendered.text).toContain("Hi Alex Kumar,");
  expect(rendered.text).toContain("unable to offer you an internship position");
  expect(rendered.text).not.toContain("olentra.test/intern/portal");
});
