import { expect, test } from "bun:test";
import { createInternshipAuth } from "./auth";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@x.test", applicationId: null, sessionVersion: 1 };
let seq = 0;
const key = () => `staff-invite-key-${String(++seq).padStart(6, "0")}`;

async function world() {
  const store = createMemoryDb();
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@x.test", name: "Asha Admin" }]);
  store.seed("test_staff_roles", [{ _id: "admin", name: "Admin", permissions: [] }, { _id: "mentor", name: "Mentor", permissions: ["interns.read"], version: 1 }]);
  store.seed("test_settings", [{ _id: "staff_admin_guard", revision: 0 }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: null as any });
  const auth = createInternshipAuth(domain as any, "staff-invite-test-secret-over-thirty-two-bytes");
  const sent: any[] = [];
  domain.setHooks({
    sendNotice: async (notice: any) => { sent.push(notice); },
    staffInvitePath: async (email: string, userId: string, version: number, seconds: number) => `/intern/reset-password?invite=1&token=${await auth.generatePasswordResetToken(email, userId, version, seconds)}`,
  } as any);
  const rows = (name: string) => store.collection(`test_${name}`).rows as any[];
  return {
    domain, auth, sent, rows,
    run: (method: string, params: any, actor: Principal = admin) => domain.execute(method, params, actor, key()),
    tokenOf: (notice: any) => new URL(notice.ctaPath, "https://x.test").searchParams.get("token")!,
    accept: async (token: string, password: string) => { const { userId, version } = await auth.verifyPasswordResetToken(token); return domain.selfResetPassword(userId, password, version); },
  };
}

test("an invited mentor sets their own password, once, and can't sign in before", async () => {
  const w = await world();
  const person = await w.run("staff.invite", { name: " Priya Nair ", email: " Priya@X.test ", staffRole: "mentor" });
  expect(person).toMatchObject({ name: "Priya Nair", email: "priya@x.test", staffRole: "mentor", invite: { sentAt: expect.any(Date) } });
  expect(w.rows("test_credentials")).toHaveLength(0);
  expect(await w.domain.login("priya@x.test", "anything at all")).toBeNull();
  // Ready to be chosen as a mentor before they accept.
  expect(await w.run("staff.mentors", {})).toEqual([{ id: person.id, name: "Priya Nair" }]);

  await w.domain.processOutbox();
  expect(w.sent).toHaveLength(1);
  expect(w.sent[0]).toMatchObject({ to: "priya@x.test", ctaLabel: "Set my password", intro: expect.stringContaining("Asha Admin added you") });
  // The link itself is never kept.
  const token = w.tokenOf(w.sent[0]);
  expect(JSON.stringify([w.rows("outbox"), w.rows("accounts"), w.rows("email_log"), w.rows("staff_audit")])).not.toContain(token);

  await expect(w.accept(token, "too short")).rejects.toThrow("at least 12");
  await w.accept(token, "A long enough password");
  expect(await w.domain.login("priya@x.test", "A long enough password")).toMatchObject({ staffRole: "mentor" });
  await expect(w.accept(token, "Another long password")).rejects.toThrow("already been used");
  expect((await w.run("staff.list", {})).items.find((item: any) => item.id === person.id).invite).toBeNull();
  await expect(w.run("staff.resendInvite", { id: person.id })).rejects.toThrow("already set a password");
});

test("a new invite replaces the old one, and only admins can send them", async () => {
  const w = await world();
  const person = await w.run("staff.invite", { name: "Arjun", email: "arjun@x.test" });
  expect(person.staffRole).toBe("mentor");
  await w.domain.processOutbox();
  await w.run("staff.resendInvite", { id: person.id });
  await w.domain.processOutbox();
  expect(w.sent).toHaveLength(2);
  await expect(w.accept(w.tokenOf(w.sent[0]), "A long enough password")).rejects.toThrow("already been used or has expired");
  await w.accept(w.tokenOf(w.sent[1]), "A long enough password");

  await expect(w.run("staff.invite", { name: "Arjun again", email: "arjun@x.test" })).rejects.toThrow("already an account");
  await expect(w.run("staff.invite", { name: "X", email: "nope" })).rejects.toThrow("valid name and email");
  await expect(w.run("staff.invite", { name: "X", email: "x@x.test", staffRole: "boss" })).rejects.toThrow("existing staff role");
  const mentor = { ...admin, id: person.id, staffRole: "mentor", permissions: ["interns.read"] } as unknown as Principal;
  for (const method of ["staff.invite", "staff.resendInvite"]) await expect(w.run(method, { name: "X", email: "x@x.test", id: person.id }, mentor)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("an invite that was disabled or sent again before it left isn't emailed", async () => {
  const w = await world();
  const person = await w.run("staff.invite", { name: "Sana", email: "sana@x.test" });
  w.rows("accounts").find(row => row._id === person.id).disabled = true;
  await w.domain.processOutbox();
  expect(w.sent).toHaveLength(0);
  expect(w.rows("outbox")[0].status).toBe("superseded");
  await expect(w.run("staff.resendInvite", { id: person.id })).rejects.toThrow("Reactivate");
});
