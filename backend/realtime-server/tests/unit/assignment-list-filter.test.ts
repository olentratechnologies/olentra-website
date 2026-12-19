import { expect, test } from "bun:test";
import { publicAssignmentListFilter } from "../../src/modules/applications/assignment-filter";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

/** The Applications page's "Public assignment" filter: hand-ins, reviews still to do, and decisions. */
const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };

function world() {
  const store = createMemoryDb();
  const app = (id: string, status = "Applied") => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status, schedule: "full_time", batch: "Batch 2", version: 1, appliedOn: "2026-12-08", programId: "software-engineer", program: "Software" });
  store.seed("test_applications", [app("qualified"), app("qualified-selected", "Selected"), app("rejected"), app("hold"), app("waiting"), app("missed"), app("none")]);
  const handedIn = { submittedAt: "2026-12-10T10:00:00.000Z" };
  const row = (applicationId: string, extra: Record<string, unknown>) => ({ _id: `PAS-${applicationId}`, applicationId, assignmentId: "PA-1", ...extra });
  store.seed("test_applicant_assignments", [
    row("qualified", { submission: handedIn, review: { decision: "Qualified" } }),
    row("qualified-selected", { submission: handedIn, review: { decision: "Qualified", bulk: true } }),
    row("rejected", { submission: handedIn, review: { decision: "Not qualified" } }),
    row("hold", { submission: handedIn, review: { decision: "On hold" } }),
    row("waiting", { submission: handedIn }),
    row("missed", {}),
  ]);
  store.seed("test_offers", [{ _id: "O-1", applicationId: "qualified-selected", status: "Sent", expiresOn: "2099-01-01" }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  return { domain };
}
const ids = (result: any) => result.items.map((item: any) => item.id).sort();

test("the filter value maps to a match on hand-ins and reviews; anything else is no filter", () => {
  expect(publicAssignmentListFilter("Qualified")).toEqual({ "review.decision": "Qualified" });
  expect(publicAssignmentListFilter("to_review")).toEqual({ "submission.submittedAt": { $exists: true }, review: { $exists: false } });
  expect(publicAssignmentListFilter("handed_in")).toEqual({ "submission.submittedAt": { $exists: true } });
  for (const value of [undefined, "", "all", "qualified", { $ne: null }, 1]) expect(publicAssignmentListFilter(value)).toBeNull();
});

test("application.list narrows to applicants by their public assignment", async () => {
  const { domain } = world();
  const list = (params: Record<string, unknown>) => domain.execute("application.list", { pageSize: 100, ...params }, admin, "");
  expect(ids(await list({ assignment: "Qualified" }))).toEqual(["qualified", "qualified-selected"]);
  expect(ids(await list({ assignment: "Not qualified" }))).toEqual(["rejected"]);
  expect(ids(await list({ assignment: "On hold" }))).toEqual(["hold"]);
  expect(ids(await list({ assignment: "to_review" }))).toEqual(["waiting"]);
  expect(ids(await list({ assignment: "handed_in" }))).toEqual(["hold", "qualified", "qualified-selected", "rejected", "waiting"]);
  expect(ids(await list({ assignment: "all" }))).toHaveLength(7);
  // Combines with the other filters: qualified and still to select…
  expect(ids(await list({ assignment: "Qualified", status: "Applied" }))).toEqual(["qualified"]);
  // …and with "still needs an offer", which also narrows by id.
  expect(ids(await list({ assignment: "Qualified", status: "Selected", withoutOffer: true }))).toEqual([]);
  expect((await list({ assignment: "Qualified" }) as any).total).toBe(2);
});
