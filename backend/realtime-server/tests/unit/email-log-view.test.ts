import { expect, test } from "bun:test";
import { templateIdOf } from "../../src/modules/email-log/email-log";
import { createTemplates } from "../../src/modules/templates/templates.service";
import type { Principal } from "../../src/shared/principal";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const mentor = { ...admin, id: "mentor", staffRole: "mentor", permissions: [] } as any;

test("a logged email knows the automated template it was made from; others have none", () => {
  expect(templateIdOf("Batch welcome & first session")).toBe("batch-welcome");
  expect(templateIdOf("Batch session moved")).toBe("batch-welcome-moved");
  expect(templateIdOf("Application not selected")).toBe("rejected");
  expect(templateIdOf("Sign-in link")).toBe("signin");
  expect(templateIdOf("Instant offer (with portal activation)")).toBe("instant-offer");
  expect(templateIdOf("Custom email: Welcome to Batch 2")).toBeNull();
  expect(templateIdOf("Standup calendar invite")).toBeNull();
  expect(templateIdOf("New task assigned: Build the API")).toBeNull();
});

test("viewing an email shows its current (saved) template with sample details, for admins only", async () => {
  const store = createMemoryDb();
  const templates = createTemplates({ collection: (name) => store.collection(name) as any, transact: async (_k, _a, _i, run) => run(undefined as any) });
  const shown: any = await templates.execute("automatedEmail.view", { id: "batch-welcome" }, admin, "");
  expect(shown).toMatchObject({ name: "Batch welcome & first session", subject: "Invitation: Batch 2 Orientation Session | Olentra Technologies" });
  expect(shown.html).toContain("Dear Alex,");
  expect(shown.html).toContain("Join the session");
  // An edited template is what's shown.
  await templates.execute("automatedEmail.save", { id: "batch-welcome", subject: "Welcome, {firstName}", body: "Dear {firstName},\n\nSee you soon." }, admin, "save-key-000001");
  expect(((await templates.execute("automatedEmail.view", { id: "batch-welcome" }, admin, "")) as any).subject).toBe("Welcome, Alex");
  await expect(templates.execute("automatedEmail.view", { id: "batch-welcome" }, mentor, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(templates.execute("automatedEmail.view", { id: "nope" }, admin, "")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});
