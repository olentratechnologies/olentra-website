import { expect, test } from "bun:test";
import { PORTAL_PREVIEW_READS } from "../../src/app/command-dispatcher";
import { createInternshipDomain, DomainError, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const reviewer = { id: "reviewer", role: "company", staffRole: "ROLE-reviewer", permissions: ["applications.read", "applications.review", "interns.read"], name: "Reviewer", email: "reviewer@example.test", applicationId: null, sessionVersion: 1 } as Principal;
const rejects = async (promise: Promise<unknown>, code: string, message?: RegExp) => {
  const error = await promise.then(() => null, caught => caught);
  expect(error).toBeInstanceOf(DomainError);
  expect(error.code).toBe(code);
  if (message) expect(error.message).toMatch(message);
};

/** Abhishek is Selected with no offer yet; Riya has joined; Sam is only shortlisted; Noor is Selected but never activated the portal. */
function world() {
  const store = createMemoryDb();
  const used = new Set<string>();
  const collection = store.db.collection;
  store.db.collection = ((name: string) => { used.add(name); return collection(name); }) as typeof collection;
  const app = (id: string, name: string, status: string) => ({ _id: id, name, email: `${id}@x.test`, status, schedule: "full_time", batch: "Batch 1", version: 1, appliedOn: "2026-11-20", programId: "software-engineer", program: "Software Engineer Intern", history: [] });
  store.seed("test_applications", [app("OL-abhi", "Abhishek Singh", "Selected"), app("OL-riya", "Riya", "Joined"), app("OL-sam", "Sam", "Shortlisted"), app("OL-noor", "Noor", "Selected")]);
  store.seed("test_offers", [{ _id: "O-riya", applicationId: "OL-riya", status: "Accepted", startOn: "2026-12-01", endOn: "2027-01-30" }]);
  store.seed("test_interns", [{ _id: "I-riya", applicationId: "OL-riya", status: "Active", batch: "Batch 1" }]);
  store.seed("test_accounts", [
    { _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" },
    { _id: "ACC-abhi", role: "intern", name: "Abhishek Singh", email: "OL-abhi@x.test", applicationId: "OL-abhi", applicationIds: ["OL-abhi"], sessionVersion: 3 },
    { _id: "ACC-riya", role: "intern", name: "Riya", email: "OL-riya@x.test", applicationId: "OL-old", applicationIds: ["OL-old", "OL-riya"], sessionVersion: 1 },
    { _id: "ACC-sam", role: "intern", name: "Sam", email: "OL-sam@x.test", applicationId: "OL-sam", applicationIds: ["OL-sam"], sessionVersion: 1 },
  ]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  return { store, domain, used };
}
const view = (domain: ReturnType<typeof world>["domain"], applicationId: string, method: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, actor: Principal = admin) =>
  domain.execute("preview.read", { applicationId, method, params, ...extra }, actor, "");

test("only admins can view a candidate's portal", async () => {
  const { domain } = world();
  await rejects(view(domain, "OL-abhi", "intern.snapshot", {}, {}, reviewer), "FORBIDDEN");
  const candidate = { id: "ACC-sam", role: "intern", name: "Sam", email: "OL-sam@x.test", applicationId: "OL-sam", applicationIds: ["OL-sam"], sessionVersion: 1 } as Principal;
  await rejects(view(domain, "OL-abhi", "intern.snapshot", {}, {}, candidate), "FORBIDDEN");
  await rejects(view(domain, "OL-abhi", "intern.snapshot", {}, {}, null as unknown as Principal), "FORBIDDEN");
});

test("only reads are allowed, never anything that changes data", async () => {
  const { domain } = world();
  for (const method of ["offer.accept", "offer.decline", "handbook.read", "handbook.acknowledge", "attendance.join", "activity.notice.acknowledge", "profile.update", "worklog.submit", "application.update", "preview.read"]) {
    expect(PORTAL_PREVIEW_READS.has(method)).toBe(false);
    await rejects(view(domain, "OL-abhi", method), "FORBIDDEN", /view-only/);
  }
});

test("candidates who can't open the portal themselves can't be viewed either", async () => {
  const { domain } = world();
  await rejects(view(domain, "OL-sam", "intern.snapshot"), "CONFLICT", /can't open the portal yet/);
  await rejects(view(domain, "OL-noor", "intern.snapshot"), "CONFLICT", /hasn't activated their portal/);
  await rejects(view(domain, "OL-missing", "intern.snapshot"), "NOT_FOUND");
});

test("the snapshot is the candidate's own: Selected with no offer yet", async () => {
  const { domain } = world();
  const result = await view(domain, "OL-abhi", "intern.snapshot");
  expect(result.account).toMatchObject({ id: "ACC-abhi", role: "intern", applicationId: "OL-abhi", sessionVersion: 3 });
  expect(result.my.application).toMatchObject({ id: "OL-abhi", status: "Selected" });
  expect(result.my.offer).toBeNull();
  // Staff-only data never leaks into the candidate's view.
  expect(result.data.applications.map((row: any) => row.id)).toEqual(["OL-abhi"]);
});

test("a candidate with several applications is viewed on the one the admin opened", async () => {
  const { domain } = world();
  const result = await view(domain, "OL-riya", "intern.snapshot");
  expect(result.account).toMatchObject({ id: "ACC-riya", applicationId: "OL-riya" });
  expect(result.my.application).toMatchObject({ id: "OL-riya", status: "Joined" });
  expect(result.my.offer).toMatchObject({ applicationId: "OL-riya", status: "Accepted" });
});

test("opening the portal is audited once; later reloads aren't", async () => {
  const { domain, store } = world();
  await view(domain, "OL-abhi", "intern.snapshot", {}, { opened: true });
  await view(domain, "OL-abhi", "intern.snapshot");
  await view(domain, "OL-abhi", "story.mine");
  const rows = store.collection("test_staff_audit").rows.filter((row: any) => row.action === "applicant.portalViewed");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ actorId: "admin", targetId: "OL-abhi", detail: { name: "Abhishek Singh" } });
});

test("reading every page of the portal changes nothing", async () => {
  const { domain, store, used } = world();
  // Let the domain finish its own start-up writes (indexes, defaults) first.
  await view(domain, "OL-riya", "intern.snapshot");
  const dump = () => JSON.stringify([...used].filter(name => name !== "test_staff_audit").sort().map(name => [name, store.collection(name).rows]));
  const before = dump();
  for (const method of PORTAL_PREVIEW_READS) {
    const params = method === "offer.versions" || method === "checkin.list" || method === "message.list" ? { applicationId: "OL-riya" } : method === "handbook.mine" ? { peek: true } : {};
    await view(domain, "OL-riya", method, params).catch(error => {
      // A read may say there's nothing to show; it must never fail because of who is asking.
      expect(error.code).not.toBe("FORBIDDEN");
    });
  }
  await view(domain, "OL-riya", "handbook.mine");
  await view(domain, "OL-riya", "attendance.mine", { peek: true });
  expect(dump()).toBe(before);
});
