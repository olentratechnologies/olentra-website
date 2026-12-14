import { expect, test } from "bun:test";
import { createInternshipDomain } from "../../src/app/command-dispatcher";
import { createMemoryDb } from "./memory-mongo";

test("staff accounts reflect résumé grants and revocations from another server", async () => {
  const store = createMemoryDb();
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  const initial = ["applications.read", "assignments.qualify"];
  store.seed("test_staff_roles", [{ _id: "qualifier", permissions: initial }]);
  store.seed("test_accounts", [{ _id: "reviewer", role: "company", staffRole: "qualifier", sessionVersion: 1 }]);
  expect((await domain.account("reviewer"))?.permissions).toEqual(initial);
  for (const permissions of [[...initial, "resumes.read"], initial]) {
    await domain.collection("staff_roles").updateOne({ _id: "qualifier" }, { $set: { permissions } });
    await domain.collection("accounts").updateOne({ _id: "reviewer" }, { $inc: { sessionVersion: 1 } });
    expect((await domain.account("reviewer"))?.permissions).toEqual(permissions);
  }
});
