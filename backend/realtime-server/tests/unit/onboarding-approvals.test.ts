import { expect, test } from "bun:test";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
let seq = 0;
const key = () => `onboarding-approve-${String(++seq).padStart(6, "0")}`;
const future = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
const past = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
const doc = (status: string) => ({ attachmentId: "F-1", name: "id.pdf", status, uploadedOn: "2026-11-28T00:00:00.000Z" });

/**
 * ready: submitted, ID uploaded (waiting) → approvable. done-docs: submitted, ID already approved.
 * missing: submitted, no ID. late: start date passed. draft: not submitted. gone: withdrew.
 */
function setup() {
  const store = createMemoryDb();
  const ids = ["ready", "done-docs", "missing", "late", "draft", "gone", "part"];
  store.seed("test_applications", ids.map(id => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status: id === "gone" ? "Withdrawn" : "Selected", schedule: id === "part" ? "part_time" : "full_time", program: "Software Engineer Intern", version: 1, history: [] })));
  store.seed("test_offers", ids.map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted", startOn: id === "late" ? past : future, endOn: "2027-03-01", currentVersion: 1 })));
  const form = (id: string, status: string, documents: Record<string, unknown>) => ({ _id: `ONB-${id}`, applicationId: id, status, phone: "99999", college: "IIT", location: "Hyderabad", skills: ["React"], resumeAttachmentId: "R-1", acknowledged: true, submittedOn: "2026-11-29T10:00:00.000Z", documents });
  store.seed("test_onboarding", [
    form("ready", "Submitted", { "id-proof": doc("Submitted") }),
    form("done-docs", "Submitted", { "id-proof": doc("Approved") }),
    form("missing", "Submitted", {}),
    form("late", "Submitted", { "id-proof": doc("Approved") }),
    form("draft", "Draft", { "id-proof": doc("Submitted") }),
    form("gone", "Submitted", { "id-proof": doc("Approved") }),
    form("part", "Submitted", { "id-proof": doc("Approved") }),
  ]);
  store.seed("test_settings", [{ _id: "program", onboardingDocuments: [{ id: "id-proof", label: "ID proof", required: true }] }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  return { store, domain, sent };
}

test("the queue lists submitted onboarding waiting for approval and says who can be approved", async () => {
  const { domain } = setup();
  const result = await domain.execute("onboarding.reviewQueue", {}, admin, "");
  const by = Object.fromEntries(result.items.map((item: any) => [item.applicationId, item]));
  expect(Object.keys(by).sort()).toEqual(["done-docs", "late", "missing", "part", "ready"]);
  expect(by.ready).toMatchObject({ ready: true, pendingDocs: ["id-proof"], details: { college: "IIT", acknowledged: true } });
  expect(by["done-docs"]).toMatchObject({ ready: true, pendingDocs: [] });
  expect(by.missing).toMatchObject({ ready: false, blocked: "Missing: ID proof." });
  expect(by.late.blocked).toContain("start date has passed");
  expect(result.checklist).toEqual([{ id: "id-proof", label: "ID proof", required: true }]);
  expect((await domain.execute("onboarding.reviewQueue", { schedule: "part_time" }, admin, "")).items.map((item: any) => item.applicationId)).toEqual(["part"]);
});

test("approve selected approves waiting documents and onboarding, makes them interns and emails them", async () => {
  const { domain, store, sent } = setup();
  const result = await domain.execute("onboarding.approveMany", { applicationIds: ["ready", "done-docs", "missing", "late", "draft"] }, admin, key());
  expect(result.approved).toBe(2);
  expect(result.applicationIds).toEqual(["ready", "done-docs"]);
  expect(Object.fromEntries(result.skipped.map((item: any) => [item.applicationId, item.reason]))).toMatchObject({ missing: "Missing: ID proof.", draft: "Onboarding isn't waiting for approval." });
  const form = (id: string) => store.collection("test_onboarding").rows.find(row => row.applicationId === id)!;
  expect(form("ready").status).toBe("Approved");
  expect(form("ready").documents["id-proof"].status).toBe("Approved");
  expect(form("missing").status).toBe("Submitted");
  expect(store.collection("test_interns").rows.map(row => row.applicationId).sort()).toEqual(["done-docs", "ready"]);
  expect(store.collection("test_applications").rows.find(row => row._id === "ready")!.status).toBe("Joined");
  expect(store.collection("test_staff_audit").rows.filter(row => row.action === "onboarding.approved").map(row => row.targetId).sort()).toEqual(["done-docs", "ready"]);
  for (let i = 0; i < 3; i++) await domain.processOutbox();
  expect(sent.filter(notice => notice.status === "onboarding").map(notice => notice.to).sort()).toEqual(["done-docs@x.test", "ready@x.test"]);
  // They've left the queue.
  expect((await domain.execute("onboarding.reviewQueue", {}, admin, "")).items.map((item: any) => item.applicationId).sort()).toEqual(["late", "missing", "part"]);
});

test("only admins can review or approve in bulk", async () => {
  const { domain } = setup();
  const recruiter: Principal = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read", "interns.read"] };
  await expect(domain.execute("onboarding.reviewQueue", {}, recruiter, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("onboarding.approveMany", { applicationIds: ["ready"] }, recruiter, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("onboarding.approveMany", { applicationIds: [] }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});
