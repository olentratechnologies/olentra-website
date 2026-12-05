import { expect, test } from "bun:test";
import { createInternshipDomain, type Principal } from "./domain";
import { digest } from "../../src/shared/ids";
import { createMemoryDb } from "./memory-mongo";
import { LAUNCHPAD_SEED_ID } from "../../src/modules/programs/launchpad-roles.mjs";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const staff = (id: string, permissions: string[]): Principal => ({ id, role: "company", staffRole: `ROLE-${id}`, permissions, name: id, email: `${id}@example.test`, applicationId: null, sessionVersion: 1 } as any);
const HOUR = 3600_000;
const at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
let seq = 0;
const key = () => `window-key-${String(++seq).padStart(6, "0")}`;

/** Four published tracks, all switched off, and a program-wide deadline that has passed (as on prod). */
function setup({ programEnabled = true } = {}) {
  const store = createMemoryDb({ test_applications: ["email"] });
  const role = (id: string, order: number) => ({ _id: id, name: id, status: "published", fee: 0, stipend: 0, enabled: false, order, version: 1, publishedRevision: 1 });
  store.seed("test_programs", [role("software-engineer", 0), role("business-development", 1), role("social-media", 2), role("seo", 3), { ...role("draft-role", 4), status: "draft", publishedRevision: 0 }]);
  store.seed("test_settings", [{ _id: "program", programEnabled, compensationMode: "both", applicationDeadline: at(-24 * 9), applicationAlerts: false }, { _id: LAUNCHPAD_SEED_ID }]);
  store.seed("test_files", [1, 2, 3].map(n => ({ _id: `resume-${n}`, kind: "resume", status: "ready", accessTokenHash: digest(`token-${n}`) })));
  const publisher = staff("publisher", ["programs.view", "programs.edit", "programs.publish"]), editor = staff("editor", ["programs.view", "programs.edit"]);
  store.seed("test_accounts", [admin, publisher, editor].map(p => ({ _id: p.id, role: "company", staffRole: p.staffRole, sessionVersion: 1, email: p.email, name: p.name })));
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", intakeOpen: async () => true, github: null, quidlo: null, slack: null });
  const run = (method: string, params: Record<string, unknown> = {}, actor: Principal = admin) => domain.execute(method, params, actor, key());
  const apply = (programId: string, n: number) => domain.execute("application.submit", { name: "Ada Applicant", email: `ada${n}@example.test`, programId, schedule: "part_time", linkedin: "https://www.linkedin.com/in/ada", resumeAttachmentId: `resume-${n}`, resumeAccessToken: `token-${n}` }, null, key());
  const role$ = (id: string): any => store.collection("test_programs").rows.find((row: any) => row._id === id)!;
  const audit = () => store.collection("test_staff_audit").rows;
  return { store, domain, run, apply, role$, audit, publisher, editor };
}
const windows = async (domain: any) => Object.fromEntries((await domain.execute("intern.public", {}, null, "")).programs.map((p: any) => [p.id, p.window.phase]));

test("launching all four tracks opens each with its own deadline, despite the old program deadline", async () => {
  const { domain, run, audit, store } = setup();
  expect(await windows(domain)).toEqual({ "software-engineer": "off", "business-development": "off", "social-media": "off", seo: "off" });
  const ids = ["software-engineer", "business-development", "social-media", "seo"];
  await run("program.launch", { ids, opensAt: null, closesAt: at(21 * 24) });
  expect(await windows(domain)).toEqual({ "software-engineer": "open", "business-development": "open", "social-media": "open", seo: "open" });
  expect(audit().filter((row: any) => row.action === "program.launched").map((row: any) => row.targetId).sort()).toEqual([...ids].sort());
  expect(store.collection("test_notifications").rows.at(-1)).toMatchObject({ recipientRole: "company", title: "Tracks open for applications" });
  // The public window lists each track.
  const pub = await domain.execute("intern.public", {}, null, "");
  expect(pub.programs.find((p: any) => p.id === "seo").window).toMatchObject({ mode: "custom", phase: "open", closesAt: expect.any(String) });
});

test("one track can open alone, on a schedule, while the others stay closed", async () => {
  const { domain, run, apply, role$ } = setup();
  await run("program.launch", { ids: ["seo"], opensAt: at(2), closesAt: at(48) });
  expect((await windows(domain)).seo).toBe("upcoming");
  await expect(apply("seo", 1)).rejects.toMatchObject({ code: "CLOSED", message: expect.stringContaining("open on") });
  await expect(apply("software-engineer", 2)).rejects.toMatchObject({ code: "CLOSED" });
  // Time passes: the track opens by itself.
  role$("seo").window.opensAt = at(-1);
  domain.invalidatePublicData();
  expect((await windows(domain)).seo).toBe("open");
  expect((await apply("seo", 1)).received).toBe(true);
});

test("a track's deadline closes only that track, and an invite still gets through elsewhere", async () => {
  const { domain, run, apply, role$ } = setup();
  await run("program.launch", { ids: ["seo", "business-development"], closesAt: at(5) });
  role$("seo").window.closesAt = at(-1);
  domain.invalidatePublicData();
  await expect(apply("seo", 1)).rejects.toMatchObject({ code: "CLOSED", message: expect.stringContaining("deadline for seo has passed") });
  expect((await apply("business-development", 2)).received).toBe(true);
});

test("set, extend and revert one track's window, with the version checked and every change audited", async () => {
  const { run, role$, audit } = setup();
  const deadline = at(10);
  await run("program.setWindow", { id: "seo", expectedVersion: 1, enabled: true, mode: "custom", opensAt: null, closesAt: deadline });
  expect(role$("seo")).toMatchObject({ enabled: true, version: 2, window: { mode: "custom", closesAt: deadline } });
  await expect(run("program.setWindow", { id: "seo", expectedVersion: 1, enabled: true, mode: "custom", closesAt: at(12) })).rejects.toMatchObject({ code: "CONFLICT" });

  const saved = Date.parse(role$("seo").window.closesAt);
  await run("program.extendWindow", { id: "seo", expectedVersion: 2, amount: 2, unit: "days" });
  expect(Date.parse(role$("seo").window.closesAt)).toBe(saved + 48 * HOUR);
  expect(role$("seo").window.extension).toMatchObject({ amount: 2, unit: "days", reopened: false, extendedBy: "Admin" });

  // A closed track reopens counted from now.
  role$("seo").window.closesAt = at(-1); role$("seo").window.extension = null;
  await run("program.extendWindow", { id: "seo", expectedVersion: 3, amount: 12, unit: "hours" });
  expect(role$("seo").window).toMatchObject({ extension: { reopened: true } });
  expect(Math.abs(Date.parse(role$("seo").window.closesAt) - (Date.now() + 12 * HOUR))).toBeLessThan(5000);

  await run("program.setWindow", { id: "seo", expectedVersion: 4, enabled: false, mode: "inherit" });
  expect(role$("seo")).toMatchObject({ enabled: false, window: { mode: "inherit", closesAt: null } });
  expect(audit().map((row: any) => row.action)).toEqual(["program.windowSet", "program.windowExtended", "program.windowExtended", "program.windowSet"]);
});

test("refuses drafts, bad times and staff without publish rights; only an admin can switch the program on by launching", async () => {
  const { run, publisher, editor } = setup({ programEnabled: false });
  await expect(run("program.launch", { ids: ["draft-role"], closesAt: at(5) })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Publish") });
  await expect(run("program.launch", { ids: ["seo"] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("program.launch", { ids: ["seo"], closesAt: at(-1) })).rejects.toMatchObject({ message: expect.stringContaining("future") });
  await expect(run("program.launch", { ids: [], closesAt: at(5) })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(run("program.launch", { ids: ["seo"], closesAt: at(5) }, editor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(run("program.launch", { ids: ["seo"], closesAt: at(5) }, publisher)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("admin") });
  await run("program.launch", { ids: ["seo"], closesAt: at(5) });
});

test("the schedule check tells staff once when a track opens and when it closes", async () => {
  const { domain, run, role$, store, audit } = setup();
  await run("program.launch", { ids: ["seo"], opensAt: at(1), closesAt: at(3) });
  const notices = () => store.collection("test_notifications").rows.map((row: any) => row.title);
  await domain.runTrackWindows(Date.now());
  const before = notices().length;
  await domain.runTrackWindows(Date.now() + 2 * HOUR);
  await domain.runTrackWindows(Date.now() + 2 * HOUR);
  expect(notices().slice(before)).toEqual(["seo is now open for applications"]);
  await domain.runTrackWindows(Date.now() + 4 * HOUR);
  expect(notices().slice(before)).toEqual(["seo is now open for applications", "Applications closed for seo"]);
  expect(audit().filter((row: any) => row.actorId === "system").map((row: any) => row.action)).toEqual(["program.windowOpened", "program.windowClosed"]);
  expect(role$("seo").windowPhase).toBe("closed");
});
