import { expect, test } from "bun:test";
import { createInternshipDomain, type Principal } from "./domain";
import { createApplicantInvites } from "../../src/modules/invites/applicant-invites";
import { digest } from "../../src/shared/ids";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const DAY = 24 * 60 * 60 * 1000;
let keySeq = 0;
const key = () => `invite-test-key-${String(++keySeq).padStart(6, "0")}`;
const application = (overrides: Record<string, unknown> = {}) => ({
  name: "Ira Invitee",
  email: "invitee@example.test",
  programId: "software-engineer",
  schedule: "part_time",
  linkedin: "https://www.linkedin.com/in/ira-invitee",
  resumeAttachmentId: "resume",
  resumeAccessToken: "resume-token",
  ...overrides,
});

/** Applications closed every way at once: site switch, program switch, track switch and a past deadline. */
function closedProgram() {
  const store = createMemoryDb({ test_applications: ["email"] });
  store.seed("test_programs", [{ _id: "software-engineer", name: "Software Engineer Intern", enabled: false, fee: 0, stipend: 0 }]);
  store.seed("test_settings", [{ _id: "program", programEnabled: false, compensationMode: "both", applicationDeadline: new Date(Date.now() - DAY).toISOString(), applicationAlerts: false }]);
  store.seed("test_files", [
    { _id: "resume", kind: "resume", status: "ready", accessTokenHash: digest("resume-token") },
    { _id: "resume-2", kind: "resume", status: "ready", accessTokenHash: digest("resume-token-2") },
  ]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", intakeOpen: async () => false, github: null });
  const delivered: { to: string; name: string; token: string; expiresAt: string }[] = [];
  domain.setHooks({ sendApplicationInvite: async notice => { delivered.push(notice); }, sendCustomEmail: async () => {} });
  const invites = () => store.collection("test_applicant_invites").rows;
  const sendInvites = (recipients: unknown[], inviteDays = 7) => domain.execute("customEmail.send", { recipients, format: "invite", inviteDays }, admin, key());
  return { store, domain, delivered, invites, sendInvites };
}

async function invitedOnce(recipient: Record<string, string> = { email: "invitee@example.test", name: "Ira Invitee" }) {
  const program = closedProgram();
  await program.sendInvites([recipient]);
  await program.domain.processOutbox();
  const token = program.delivered.at(-1)!.token;
  return { ...program, token };
}

test("an invite applies while applications are closed, and the link stops working once used", async () => {
  const { domain, store, delivered, invites, token } = await invitedOnce();
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toMatchObject({ to: "invitee@example.test", name: "Ira Invitee" });
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // Only a hash of the token is stored.
  expect(invites()[0].tokenHash).toBe(digest(token));
  expect(JSON.stringify(store.collection("test_outbox").rows)).not.toContain(token);

  expect(await domain.execute("invite.check", { token })).toMatchObject({ status: "valid", email: "invitee@example.test", name: "Ira Invitee" });
  await expect(domain.execute("application.submit", application(), null, key())).rejects.toMatchObject({ code: "CLOSED" });

  const saved = await domain.execute("application.submit", application({ inviteToken: token }), null, key());
  expect(saved.received).toBe(true);
  const row = store.collection("test_applications").rows[0];
  expect(row).toMatchObject({ email: "invitee@example.test", source: "Invite", inviteId: invites()[0]._id });
  expect(invites()[0]).toMatchObject({ applicationId: row._id });
  expect(invites()[0].usedAt).toBeInstanceOf(Date);

  expect(await domain.execute("invite.check", { token })).toEqual({ status: "used" });
  await expect(domain.execute("application.submit", application({ inviteToken: token, resumeAttachmentId: "resume-2", resumeAccessToken: "resume-token-2" }), null, key())).rejects.toMatchObject({ code: "INVITE_USED" });
});

test("an invite works only for the invited email, before it expires, and until it is revoked", async () => {
  const { domain, store, invites, token } = await invitedOnce();
  await expect(domain.execute("application.submit", application({ email: "someone-else@example.test", inviteToken: token }), null, key())).rejects.toMatchObject({ code: "INVITE_INVALID", message: expect.stringContaining("different email") });

  invites()[0].expiresAt = new Date(Date.now() - 1000);
  const expired = await domain.execute("invite.check", { token });
  expect(expired).toMatchObject({ status: "expired", expiresAt: expect.any(String) });
  expect(expired).not.toHaveProperty("email");
  await expect(domain.execute("application.submit", application({ inviteToken: token }), null, key())).rejects.toMatchObject({ code: "INVITE_EXPIRED" });

  invites()[0].expiresAt = new Date(Date.now() + DAY);
  const revoked = await domain.execute("invite.revoke", { id: invites()[0]._id }, admin, key());
  expect(revoked).toMatchObject({ status: "revoked" });
  expect(await domain.execute("invite.check", { token })).toEqual({ status: "revoked" });
  await expect(domain.execute("application.submit", application({ inviteToken: token }), null, key())).rejects.toMatchObject({ code: "INVITE_INVALID", message: expect.stringContaining("no longer active") });
  expect(store.collection("test_applications").rows).toHaveLength(0);

  expect(await domain.execute("invite.check", { token: "not-a-real-token" })).toEqual({ status: "invalid" });
  expect(await domain.execute("invite.check", { token: "A".repeat(43) })).toEqual({ status: "invalid" });
});

test("a link counts as used when that email has already applied another way", async () => {
  const { domain, store, token } = await invitedOnce();
  store.seed("test_applications", [{ _id: "OL-earlier", email: "invitee@example.test", status: "Applied" }]);
  expect(await domain.execute("invite.check", { token })).toEqual({ status: "used" });
  await expect(domain.execute("application.submit", application({ inviteToken: token }), null, key())).rejects.toMatchObject({ code: "ALREADY_APPLIED" });
});

test("invite campaigns skip people who already applied and keep the link expiry apart from the campaign TTL", async () => {
  const { store, sendInvites, invites } = closedProgram();
  store.seed("test_applications", [{ _id: "OL-existing", email: "applied@example.test", status: "Applied" }]);
  const before = Date.now();
  const result = await sendInvites([{ email: "APPLIED@example.test", name: "Already" }, { email: "new@example.test", name: "New Person" }], 14);
  expect(result).toMatchObject({ total: 1, skipped: ["applied@example.test"] });

  const campaign = store.collection("test_custom_email_campaigns").rows[0];
  expect(campaign).toMatchObject({ format: "invite", inviteDays: 14, recipients: [{ email: "new@example.test", status: "queued" }] });
  expect(campaign).not.toHaveProperty("expiresAt");
  expect(campaign).not.toHaveProperty("body");
  const expiry = campaign.inviteExpiresAt.getTime();
  expect(expiry - before).toBeGreaterThanOrEqual(14 * DAY - 1000);
  expect(expiry - before).toBeLessThanOrEqual(14 * DAY + 5000);

  expect(invites()).toHaveLength(1);
  expect(invites()[0]).toMatchObject({ email: "new@example.test", name: "New Person", campaignId: campaign._id });
  expect(invites()[0].expiresAt.getTime()).toBe(expiry);
  expect(invites()[0]).not.toHaveProperty("tokenHash");
  expect(store.collection("test_outbox").rows[0].payload).toMatchObject({ campaignId: campaign._id, to: "new@example.test", name: "New Person", inviteId: invites()[0]._id });

  await expect(sendInvites(["applied@example.test"])).rejects.toMatchObject({ code: "INVALID_REQUEST", message: expect.stringContaining("already applied") });
  await expect(sendInvites(["someone@example.test"], 5)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("a revoked invite is not delivered and its recipient is reported as skipped", async () => {
  const { domain, delivered, invites, sendInvites } = closedProgram();
  const { campaignId } = await sendInvites(["late@example.test", "keep@example.test"]);
  const late = invites().find(row => row.email === "late@example.test")!;
  await domain.execute("invite.revoke", { id: late._id }, admin, key());
  await domain.processOutbox();
  expect(delivered.map(item => item.to)).toEqual(["keep@example.test"]);
  expect(await domain.execute("customEmail.status", { campaignId }, admin)).toMatchObject({ total: 2, sent: 1, skipped: 1, queued: 0, failed: 0, complete: true });

  const listed = await domain.execute("invite.list", {}, admin);
  expect(Object.fromEntries(listed.map((row: any) => [row.email, row.status]))).toEqual({ "late@example.test": "revoked", "keep@example.test": "sent" });
  expect(await domain.execute("invite.list", { search: "KEEP" }, admin)).toHaveLength(1);
  await expect(domain.execute("invite.list", {}, null)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("invite.revoke", { id: late._id }, null, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("each delivery attempt replaces the link, so only the newest email works", async () => {
  const store = createMemoryDb();
  const collection = (name: string) => store.collection(`test_${name}`) as any;
  const invites = createApplicantInvites({ collection, transact: (async () => { throw new Error("not used"); }) as any });
  const session = {} as any;
  const ids = await invites.createForCampaign([{ email: "retry@example.test", name: "Retry" }], { campaignId: "CEM-1", expiresAt: new Date(Date.now() + DAY), createdBy: "admin" }, session);
  const inviteId = ids.get("retry@example.test")!;
  const first = await invites.issueToken(inviteId);
  const second = await invites.issueToken(inviteId);
  expect(first?.token).not.toBe(second?.token);
  expect(await invites.check(first!.token)).toEqual({ status: "invalid" });
  expect(await invites.check(second!.token)).toMatchObject({ status: "valid", email: "retry@example.test" });

  await invites.consume(inviteId, "OL-1", session);
  expect(await invites.issueToken(inviteId)).toBeNull();
  await expect(invites.consume(inviteId, "OL-2", session)).rejects.toMatchObject({ code: "INVITE_USED" });
});

test("an admin can generate a link to share, and the link itself is never stored", async () => {
  const { domain, store, invites } = closedProgram();
  const created = await domain.execute("invite.create", { email: " Share@Example.test ", name: "Sam Share", inviteDays: 3 }, admin, key());
  expect(created.url).toMatch(/^https?:\/\/[^/]+\/careers\/intern\?invite=[A-Za-z0-9_-]{43}$/);
  expect(created.invite).toMatchObject({ email: "share@example.test", name: "Sam Share", source: "link", status: "sent", campaignId: null });
  const token = new URL(created.url).searchParams.get("invite")!;
  expect(JSON.stringify(store.collection("test_commands").rows)).not.toContain(token);
  expect(invites()[0].tokenHash).toBe(digest(token));
  expect(await domain.execute("invite.check", { token })).toMatchObject({ status: "valid", email: "share@example.test" });

  // A second invite for the same person is refused; a new link on the existing one replaces the old link.
  await expect(domain.execute("invite.create", { email: "share@example.test", inviteDays: 7 }, admin, key())).rejects.toMatchObject({ code: "CONFLICT" });
  const expiresAt = invites()[0].expiresAt.getTime();
  const renewed = await domain.execute("invite.reissue", { id: created.invite.id }, admin, key());
  const fresh = new URL(renewed.url).searchParams.get("invite")!;
  expect(fresh).not.toBe(token);
  expect(await domain.execute("invite.check", { token })).toEqual({ status: "invalid" });
  expect(await domain.execute("invite.check", { token: fresh })).toMatchObject({ status: "valid" });
  expect(invites()[0].expiresAt.getTime()).toBe(expiresAt);

  // The shared link applies like an emailed one, then can't be renewed.
  await domain.execute("application.submit", application({ email: "share@example.test", inviteToken: fresh }), null, key());
  await expect(domain.execute("invite.reissue", { id: created.invite.id }, admin, key())).rejects.toMatchObject({ code: "CONFLICT" });
});

test("generated links refuse people who applied, bad input, revoked invites and non-admins", async () => {
  const { domain, store } = closedProgram();
  store.seed("test_applications", [{ _id: "OL-done", email: "done@example.test", status: "Applied" }]);
  await expect(domain.execute("invite.create", { email: "done@example.test", inviteDays: 7 }, admin, key())).rejects.toMatchObject({ code: "ALREADY_APPLIED" });
  await expect(domain.execute("invite.create", { email: "not-an-email", inviteDays: 7 }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("invite.create", { email: "ok@example.test", inviteDays: 9 }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(domain.execute("invite.create", { email: "ok@example.test", inviteDays: 7 }, null, key())).rejects.toMatchObject({ code: "FORBIDDEN" });

  const { invite } = await domain.execute("invite.create", { email: "ok@example.test", inviteDays: 7 }, admin, key());
  await domain.execute("invite.revoke", { id: invite.id }, admin, key());
  await expect(domain.execute("invite.reissue", { id: invite.id }, admin, key())).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("revoked") });
  await expect(domain.execute("invite.reissue", { id: invite.id }, null, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  // Once revoked, a fresh invite for the same person is allowed.
  expect((await domain.execute("invite.create", { email: "ok@example.test", inviteDays: 7 }, admin, key())).invite.status).toBe("sent");
});

test("an invite for one role names it, opens only that role, and isn't spent by an application to another role", async () => {
  const store = createMemoryDb({ test_applications: ["email"] });
  store.seed("test_programs", [
    { _id: "software-engineer", name: "Software Engineer Intern", status: "published", enabled: false, fee: 0, stipend: 0 },
    { _id: "sales-intern", name: "Sales Intern", status: "published", enabled: false, fee: 0, stipend: 0 },
  ]);
  store.seed("test_settings", [{ _id: "program", programEnabled: false, compensationMode: "both", applicationAlerts: false }]);
  store.seed("test_files", [{ _id: "resume", kind: "resume", status: "ready", accessTokenHash: digest("resume-token") }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", intakeOpen: async () => false, github: null });
  const delivered: any[] = [];
  domain.setHooks({ sendApplicationInvite: async notice => { delivered.push(notice); }, sendCustomEmail: async () => {} });
  await domain.execute("customEmail.send", { recipients: [{ email: "invitee@example.test", name: "Ira" }], format: "invite", inviteDays: 7, programId: "sales-intern" }, admin, key());
  await domain.processOutbox();
  expect(delivered[0]).toMatchObject({ to: "invitee@example.test", programId: "sales-intern", programName: "Sales Intern" });
  const token = delivered[0].token;
  // The invite is for Sales: using it for another role is refused.
  await expect(domain.execute("application.submit", { ...application(), inviteToken: token }, null, key())).rejects.toThrow("Sales Intern");
  expect(await domain.execute("invite.check", { token }, null, "")).toMatchObject({ status: "valid" });
  const received = await domain.execute("application.submit", { ...application({ programId: "sales-intern" }), inviteToken: token }, null, key());
  expect(received.received).toBe(true);
  // An unknown or unpublished role can't be invited for.
  await expect(domain.execute("customEmail.send", { recipients: ["x@example.test"], format: "invite", inviteDays: 7, programId: "ghost" }, admin, key())).rejects.toThrow("published");
});
