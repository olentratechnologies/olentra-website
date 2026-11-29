import { expect, test } from "bun:test";
import { createInternshipDomain, type Principal } from "./domain";
import { createQuidloInvites, SNAPSHOT_MAX_AGE_MS } from "../../src/modules/quidlo/quidlo-invites";
import { QuidloError, type QuidloClient, type QuidloUser } from "../../src/modules/quidlo/quidlo-client";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const silent = { warn: () => {} };

/** A stand-in Quidlo workspace that remembers what it was asked to do. */
function fakeQuidlo(initial: QuidloUser[] = []) {
  let users = initial.map(user => ({ ...user }));
  let nextId = 1000, down = false;
  const calls = { invite: [] as string[][], resend: [] as number[], remove: [] as number[], list: 0 };
  const client = {
    workspace: "olentra-technologies",
    async listUsers() { calls.list++; if (down) throw new QuidloError("Listing Quidlo users failed (503).", 503); return users.map(user => ({ ...user })); },
    async invite(emails: string[]) {
      calls.invite.push(emails);
      return emails.map(email => {
        if (email.startsWith("bounce")) return { email, userId: null, ok: false };
        const user = { id: nextId++, email, name: "", role: "employee", status: "invited" };
        users.push(user);
        return { email, userId: user.id, ok: true };
      });
    },
    async resend(userId: number) { calls.resend.push(userId); },
    async remove(userId: number) { calls.remove.push(userId); users = users.filter(user => user.id !== userId); },
  } as QuidloClient;
  return {
    client, calls,
    accept: (email: string) => { users.find(user => user.email === email)!.status = "approved"; },
    drop: (email: string) => { users = users.filter(user => user.email !== email); },
    setDown: (value: boolean) => { down = value; },
  };
}

/**
 * ft-formal: full-time, formal offer accepted, onboarding not approved yet (no intern record).
 * pt-instant: part-time, instant offer accepted, active intern.
 * declined / withdrawn: never accepted or withdrawn before acceptance; not managed here.
 * dropped: accepted, then dropped, still in Quidlo.
 * manual: accepted, already added to Quidlo by hand.
 * staff: accepted, dropped, but a Quidlo admin.
 */
function setup({ quidloUsers = [] as QuidloUser[] } = {}) {
  const store = createMemoryDb();
  const apps = [
    { _id: "ft-formal", name: "Farah Formal", email: "farah@intern.test", schedule: "full_time", status: "Selected", program: "Software Engineer Intern" },
    { _id: "pt-instant", name: "Ishan Instant", email: "ishan@intern.test", schedule: "part_time", status: "Joined", program: "Software Engineer Intern" },
    { _id: "declined", name: "Dev Declined", email: "dev@intern.test", schedule: "full_time", status: "Declined" },
    { _id: "withdrawn", name: "Wren Withdrawn", email: "wren@intern.test", schedule: "full_time", status: "Selected" },
    { _id: "dropped", name: "Dina Dropped", email: "dina@intern.test", schedule: "part_time", status: "Joined" },
    { _id: "manual", name: "Manu Manual", email: "manu@intern.test", schedule: "full_time", status: "Joined" },
    { _id: "staff", name: "Sam Staff", email: "sam@intern.test", schedule: "full_time", status: "Joined" },
  ];
  store.seed("applications", apps);
  store.seed("offers", [
    { _id: "o1", applicationId: "ft-formal", status: "Accepted", startOn: "2026-12-07" },
    { _id: "o2", applicationId: "pt-instant", status: "Accepted", route: "instant", startOn: "2026-12-01" },
    { _id: "o3", applicationId: "declined", status: "Declined" },
    { _id: "o4", applicationId: "withdrawn", status: "Withdrawn" },
    { _id: "o5", applicationId: "dropped", status: "Accepted", route: "direct" },
    { _id: "o6", applicationId: "manual", status: "Accepted" },
    { _id: "o7", applicationId: "staff", status: "Accepted" },
  ]);
  store.seed("interns", [
    { _id: "INT-2", applicationId: "pt-instant", status: "Active", startOn: "2026-12-01" },
    { _id: "INT-5", applicationId: "dropped", status: "Dropped" },
    { _id: "INT-6", applicationId: "manual", status: "Active" },
    { _id: "INT-7", applicationId: "staff", status: "Dropped" },
  ]);
  const quidlo = fakeQuidlo([
    { id: 1, email: "admin@olentra.test", name: "Olentra", role: "owner", status: "approved" },
    { id: 5, email: "dina@intern.test", name: "Dina", role: "employee", status: "approved" },
    { id: 6, email: "manu@intern.test", name: "Manu", role: "employee", status: "approved" },
    { id: 7, email: "sam@intern.test", name: "Sam", role: "admin", status: "approved" },
    ...quidloUsers,
  ]);
  let clock = Date.parse("2026-11-29T10:00:00Z");
  const invites = createQuidloInvites({ collection: name => store.collection(name) as any, quidlo: quidlo.client, now: () => clock, logger: silent });
  const list = async (params: Record<string, unknown> = {}) => invites.execute("quidlo.list", { pageSize: 100, ...params }, admin);
  const statusOf = async (applicationId: string) => (await list()).items.find((item: any) => item.applicationId === applicationId)?.status;
  return { store, quidlo, invites, list, statusOf, tick: (ms: number) => { clock += ms; } };
}

test("lists everyone who accepted an offer, with their Quidlo status", async () => {
  const { list } = setup();
  const result = await list();
  const byId = Object.fromEntries(result.items.map((item: any) => [item.applicationId, item]));
  expect(Object.keys(byId).sort()).toEqual(["dropped", "ft-formal", "manual", "pt-instant", "staff"]);
  expect(byId["ft-formal"]).toMatchObject({ status: "not_invited", offerType: "formal", eligible: true, startOn: "2026-12-07", internStatus: null });
  expect(byId["pt-instant"]).toMatchObject({ status: "not_invited", offerType: "instant", eligible: true });
  expect(byId.dropped).toMatchObject({ status: "should_remove", eligible: false, quidloUserId: 5 });
  expect(byId.manual).toMatchObject({ status: "joined", manual: true, quidloUserId: 6 });
  // Quidlo owners and admins are never flagged for removal from here.
  expect(byId.staff).toMatchObject({ status: "joined" });
  expect(result).toMatchObject({ enabled: true, total: 5, counts: { all: 5, statuses: { not_invited: 2, should_remove: 1, joined: 2 } } });
  expect(result.syncedAt).toBe("2026-11-29T10:00:00.000Z");
  // "Needs action" first.
  expect(result.items[0].applicationId).toBe("dropped");
});

test("filters by schedule, status and search", async () => {
  const { list } = setup();
  expect((await list({ schedule: "part_time" })).items.map((item: any) => item.applicationId).sort()).toEqual(["dropped", "pt-instant"]);
  expect((await list({ status: "not_invited" })).items.map((item: any) => item.applicationId).sort()).toEqual(["ft-formal", "pt-instant"]);
  const searched = await list({ search: "farah" });
  expect(searched.items.map((item: any) => item.applicationId)).toEqual(["ft-formal"]);
  expect(searched.counts.all).toBe(1);
});

test("invites only people who aren't in Quidlo yet, in one request", async () => {
  const { invites, quidlo, store, statusOf } = setup();
  const result = await invites.execute("quidlo.invite", { applicationIds: ["ft-formal", "pt-instant", "manual", "declined"] }, admin);
  expect(result).toEqual({ invited: 2, failed: [], skipped: 2 });
  expect(quidlo.calls.invite).toEqual([["farah@intern.test", "ishan@intern.test"]]);
  expect(await statusOf("ft-formal")).toBe("invited");
  const row = store.collection("quidlo_invites").rows.find(item => item._id === "ft-formal")!;
  expect(row).toMatchObject({ email: "farah@intern.test", invitedBy: "admin", invitedByName: "Asha Admin", quidloUserId: 1000 });
  expect(store.collection("staff_audit").rows.map(item => [item.action, item.targetId])).toEqual([["quidlo.invite", "ft-formal"], ["quidlo.invite", "pt-instant"]]);
  // A second click doesn't send a second invitation.
  await expect(invites.execute("quidlo.invite", { applicationIds: ["ft-formal"] }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(quidlo.calls.invite).toHaveLength(1);
});

test("an address Quidlo refuses is shown as an error and can be retried", async () => {
  const { invites, store, statusOf } = setup();
  store.collection("applications").rows.find(item => item._id === "ft-formal")!.email = "bounce@intern.test";
  const result = await invites.execute("quidlo.invite", { applicationIds: ["ft-formal"] }, admin);
  expect(result).toEqual({ invited: 0, failed: [{ applicationId: "ft-formal", email: "bounce@intern.test" }], skipped: 0 });
  expect(await statusOf("ft-formal")).toBe("error");
});

test("sync moves accepted invitations to joined and notices removals made in Quidlo", async () => {
  const { invites, quidlo, statusOf, tick } = setup();
  await invites.execute("quidlo.invite", { applicationIds: ["ft-formal", "pt-instant"] }, admin);
  quidlo.accept("farah@intern.test");
  quidlo.drop("ishan@intern.test");
  tick(5 * 60_000);
  await invites.reconcile();
  expect(await statusOf("ft-formal")).toBe("joined");
  expect(await statusOf("pt-instant")).toBe("removed");
  // Still interning, so they can be invited again.
  expect(await invites.execute("quidlo.invite", { applicationIds: ["pt-instant"] }, admin)).toMatchObject({ invited: 1 });
});

test("the list re-reads Quidlo only when its copy is stale", async () => {
  const { quidlo, list, tick } = setup();
  await list();
  await list();
  expect(quidlo.calls.list).toBe(1);
  tick(SNAPSHOT_MAX_AGE_MS + 1);
  await list();
  expect(quidlo.calls.list).toBe(2);
});

test("resend works only on a pending invitation", async () => {
  const { invites, quidlo, store } = setup();
  await invites.execute("quidlo.invite", { applicationIds: ["ft-formal"] }, admin);
  await invites.execute("quidlo.resend", { applicationId: "ft-formal" }, admin);
  expect(quidlo.calls.resend).toEqual([1000]);
  expect(store.collection("quidlo_invites").rows.find(item => item._id === "ft-formal")).toMatchObject({ resendCount: 1 });
  await expect(invites.execute("quidlo.resend", { applicationId: "manual" }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(invites.execute("quidlo.resend", { applicationId: "pt-instant" }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
});

test("remove takes someone out of Quidlo, but never a Quidlo owner or admin", async () => {
  const { invites, quidlo, statusOf, store } = setup();
  expect(await invites.execute("quidlo.remove", { applicationId: "dropped" }, admin)).toEqual({ removed: true, applicationId: "dropped" });
  expect(quidlo.calls.remove).toEqual([5]);
  expect(await statusOf("dropped")).toBe("removed");
  expect(store.collection("staff_audit").rows.at(-1)).toMatchObject({ action: "quidlo.remove", targetId: "dropped", detail: { email: "dina@intern.test", wasStatus: "should_remove" } });
  await expect(invites.execute("quidlo.remove", { applicationId: "staff" }, admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(invites.execute("quidlo.remove", { applicationId: "ft-formal" }, admin)).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(invites.execute("quidlo.remove", { applicationId: "declined" }, admin)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("when Quidlo is down the list still loads from the last sync and says why", async () => {
  const { quidlo, list, tick } = setup();
  await list();
  quidlo.setDown(true);
  tick(SNAPSHOT_MAX_AGE_MS + 1);
  const result = await list();
  expect(result.items).toHaveLength(5);
  expect(result.syncError).toContain("503");
  expect(result.syncedAt).toBe("2026-11-29T10:00:00.000Z");
});

test("without an API key the list works but nothing can be sent", async () => {
  const store = createMemoryDb();
  store.seed("applications", [{ _id: "a", name: "A", email: "a@intern.test", schedule: "full_time", status: "Selected" }]);
  store.seed("offers", [{ _id: "o", applicationId: "a", status: "Accepted" }]);
  const invites = createQuidloInvites({ collection: name => store.collection(name) as any, quidlo: null, logger: silent });
  const result = await invites.execute("quidlo.list", {}, admin);
  expect(result).toMatchObject({ enabled: false, syncedAt: null, total: 1 });
  expect(result.items[0].status).toBe("not_invited");
  await expect(invites.execute("quidlo.invite", { applicationIds: ["a"] }, admin)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(await invites.reconcile()).toEqual({ skipped: true });
});

test("only admins can manage Quidlo access", async () => {
  const store = createMemoryDb();
  const quidlo = fakeQuidlo();
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: quidlo.client });
  const recruiter: Principal = { ...admin, id: "recruiter", staffRole: "recruiter", permissions: ["applications.read", "interns.read"] };
  await expect(domain.execute("quidlo.list", {}, recruiter, "quidlo-test-key-000001")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("quidlo.invite", { applicationIds: ["x"] }, recruiter, "quidlo-test-key-000002")).rejects.toMatchObject({ code: "FORBIDDEN" });
  const intern: Principal = { id: "intern", role: "intern", name: "I", email: "i@intern.test", applicationId: "x", sessionVersion: 1 };
  await expect(domain.execute("quidlo.list", {}, intern)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect((await domain.execute("quidlo.list", {}, admin)).enabled).toBe(true);
});
