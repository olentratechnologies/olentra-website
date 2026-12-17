// Live activity, Custom email templates, Test accounts, Quidlo and Staff & Roles for the database-free preview
// (scripts/dev/mock-intern-backend.mjs). Each runs the real backend module on an in-memory store,
// seeded with synthetic people (example.com). Quidlo is a stand-in workspace; nothing is emailed,
// invited or sent anywhere. Requests run as the signed-in preview account; the modules check roles.
import crypto from "node:crypto";
import { createInternActivity, NOTICE_VERSION } from "../../backend/realtime-server/src/modules/activity/activity.service.ts";
import { createTemplates } from "../../backend/realtime-server/src/modules/templates/templates.service.ts";
import { createTestAccounts } from "../../backend/realtime-server/src/modules/test-accounts/test-accounts.ts";
import { createQuidloInvites } from "../../backend/realtime-server/src/modules/quidlo/quidlo-invites.ts";
import { createApplicantInvites } from "../../backend/realtime-server/src/modules/invites/applicant-invites.ts";
import { createStaffManagement } from "../../backend/realtime-server/src/modules/staff/staff.service.ts";
import { createTestDirectory } from "../../backend/realtime-server/src/shared/test-scope.ts";
import { createMemoryDb } from "../../backend/realtime-server/tests/unit/memory-mongo.ts";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const transact = async (_key, _actor, _input, run) => run(undefined);
const key = () => `mock-tools-${crypto.randomUUID().replaceAll("-", "")}`;
const PEOPLE = [
  ["anika", "Anika Rao", "full_time", "Software Engineer Intern", "software-engineer"],
  ["bharat", "Bharat Iyer", "full_time", "Software Engineer Intern", "software-engineer"],
  ["chaya", "Chaya Menon", "part_time", "Business Development Intern", "business-development"],
  ["deepak", "Deepak Nair", "part_time", "Software Engineer Intern", "software-engineer"],
  ["esha", "Esha Kapoor", "full_time", "Social Media & Creative Content Intern", "social-media-creative-content"],
  ["farid", "Farid Khan", "full_time", "Software Engineer Intern", "software-engineer"],
];
const appId = (k) => `OL-MOCK-TL-${k.toUpperCase()}`;
const internOf = (k) => { const row = PEOPLE.find((p) => p[0] === k); return { id: `U-${appId(k)}`, role: "intern", name: row[1], email: `${k}@example.com`, applicationId: appId(k), sessionVersion: 1 }; };

/** Live activity: the real module, with a few days of portal visits replayed through its own presence calls. */
export function createActivityMock() {
  const store = createMemoryDb();
  const collection = (name) => store.collection(name);
  store.seed("applications", PEOPLE.map(([k, name, schedule, program, programId]) => ({ _id: appId(k), name, email: `${k}@example.com`, schedule, program, programId, status: "Joined" })));
  store.seed("interns", PEOPLE.map(([k]) => ({ _id: `INT-${appId(k)}`, applicationId: appId(k), status: "Active" })));
  store.seed("projects", [{ _id: "PRJ-MOCK-1", name: "Intern portal revamp", team: [appId("anika"), appId("bharat"), appId("deepak")] }]);
  store.seed("tasks", [{ _id: "TSK-MOCK-1", title: "Build the sign-in page", applicationId: appId("anika"), projectId: "PRJ-MOCK-1" }]);
  // Everyone but Farid has acknowledged the activity notice; nothing is recorded for Farid.
  store.seed("activity_notices", PEOPLE.filter(([k]) => k !== "farid").map(([k]) => ({ _id: internOf(k).id, version: NOTICE_VERSION, acknowledgedAt: new Date(Date.now() - 10 * DAY) })));
  const start = Date.now() - 4 * DAY;
  let clock = start;
  const module = createInternActivity({ collection, tests: createTestDirectory(collection("applications")), now: () => clock });
  const live = module.live;
  const ready = (async () => {
    const visit = async (k, dayOffset, hourIst, minutes, pages, actions = []) => {
      const base = new Date(new Date(start + dayOffset * DAY).toISOString().slice(0, 10) + "T00:00:00Z").getTime() - 330 * MIN + hourIst * HOUR;
      if (base > Date.now()) return;
      clock = base;
      const socket = `mock-${k}-${dayOffset}-${hourIst}`;
      await live.connect(socket, internOf(k));
      for (const [index, path] of pages.entries()) {
        clock = base + Math.round((index * minutes * MIN) / pages.length);
        live.report(socket, internOf(k), { state: "active", path });
      }
      for (const [method, params] of actions) await live.recordAction(internOf(k), method, params);
      clock = base + minutes * MIN;
      await live.flush();
      live.disconnect(socket, "closed");
      // Past the reconnect grace period, so the visit ends (as the server's 15-second tick would).
      clock += 3 * MIN;
      await live.tick();
      await live.flush();
    };
    for (const day of [0, 1, 2, 3, 4]) {
      await visit("anika", day, 10, 95, ["/intern/portal", "/intern/portal/projects/PRJ-MOCK-1", "/intern/portal/tasks"], [["task.start", { taskId: "TSK-MOCK-1" }]]);
      if (day !== 2) await visit("bharat", day, 11, 60, ["/intern/portal", "/intern/portal/projects/PRJ-MOCK-1"]);
      if (day % 2 === 0) await visit("chaya", day, 15, 40, ["/intern/portal", "/intern/portal/handbook"]);
      if (day >= 3) await visit("deepak", day, 14, 30, ["/intern/portal", "/intern/portal/attendance"]);
      await visit("esha", day, 9, 120, ["/intern/portal", "/intern/portal/tasks", "/intern/portal/messages"]);
    }
    // Esha is in the portal right now.
    clock = Date.now() - 12 * MIN;
    await live.connect("mock-now-esha", internOf("esha"));
    live.report("mock-now-esha", internOf("esha"), { state: "active", path: "/intern/portal/tasks" });
    clock = Date.now();
    await live.flush();
    await live.settled();
  })().catch((error) => { console.error("[mock] activity seed failed:", error); });
  return {
    ready,
    execute: async (method, params, actor) => {
      await ready;
      clock = Date.now();
      // The preview has no live pushes: subscribing returns the current snapshot once.
      if (method === "activity.subscribe") return module.execute("activity.live", params, actor);
      if (method === "activity.unsubscribe") return null;
      return module.execute(method, params, actor);
    },
  };
}

/** Saved message templates for Custom email: the real templates module. */
export function createTemplatesMock() {
  const store = createMemoryDb();
  store.seed("message_templates", [
    { _id: "TPL-MOCK-1", name: "Interview reminder", subject: "Your interview with Olentra tomorrow", body: "Hi {{firstName}},\n\nA reminder that your interview is tomorrow. Reply to this email if you need to reschedule.\n\nOlentra Internships", updatedOn: "2026-12-04T09:30:00.000Z" },
    { _id: "TPL-MOCK-2", name: "Documents needed", subject: "One more document for your onboarding", body: "Hi {{firstName}},\n\nPlease upload your college ID in the portal so we can finish your onboarding.\n\nOlentra Internships", updatedOn: "2026-12-06T12:00:00.000Z" },
  ]);
  const module = createTemplates({ collection: (name) => store.collection(name), transact });
  return { supports: (method) => method.startsWith("template."), execute: (method, params, actor) => module.execute(method, params, actor, key()) };
}

/** Test accounts: the real module on synthetic test applications. Portal links and deletes stay in memory. */
export function createTestAccountsMock() {
  const store = createMemoryDb();
  const app = (id, name, status, schedule, extra = {}) => ({ _id: id, name, email: `${id.toLowerCase()}@example.com`, status, schedule, batch: "Batch 2", version: 1, appliedOn: "2026-12-01", program: "Software Engineer Intern", programId: "software-engineer", test: true, testSubmittedBy: "STAFF-MOCK-ADMIN", ...extra });
  store.seed("applications", [
    app("TEST-FT-JOINED", "Test Zoya (full-time)", "Joined", "full_time", { appliedOn: "2026-11-24" }),
    app("TEST-FT-SELECTED", "Test Om (full-time)", "Selected", "full_time", { appliedOn: "2026-12-03" }),
    app("TEST-FT-APPLIED", "Test Ira (full-time)", "Applied", "full_time", { appliedOn: "2026-12-06" }),
    app("TEST-PT-JOINED", "Test Kabir (part-time)", "Joined", "part_time", { appliedOn: "2026-11-28" }),
    app("TEST-PT-REVIEW", "Test Meera (part-time)", "Under Review", "part_time", { appliedOn: "2026-12-05" }),
  ]);
  store.seed("offers", ["TEST-FT-JOINED", "TEST-FT-SELECTED", "TEST-PT-JOINED"].map((id) => ({ _id: `OFF-${id}`, applicationId: id, status: id.endsWith("SELECTED") ? "Sent" : "Accepted", startOn: "2026-12-01", endOn: "2027-02-26" })));
  store.seed("interns", ["TEST-FT-JOINED", "TEST-PT-JOINED"].map((id) => ({ _id: `INT-${id}`, applicationId: id, status: "Active", batch: "Batch 2" })));
  store.seed("accounts", [{ _id: "STAFF-MOCK-ADMIN", role: "company", staffRole: "admin", name: "Preview Admin", email: "admin@example.com", sessionVersion: 1 }, { _id: "U-TEST-FT-JOINED", role: "intern", applicationId: "TEST-FT-JOINED", email: "test-ft-joined@example.com", sessionVersion: 1 }]);
  const collection = (name) => store.collection(name);
  const module = createTestAccounts({
    collection, transact, tests: createTestDirectory(collection("applications")),
    // The preview never makes a real sign-in link.
    portalLink: async () => null,
    removeAttendance: async () => [],
    removeQuidlo: async () => null,
    erase: async (applicationId, beforeCommit) => {
      await beforeCommit(undefined);
      const removed = {};
      for (const name of ["applications", "offers", "interns"]) {
        const rows = store.collection(name).rows;
        const before = rows.length;
        store.collection(name).rows = rows.filter((row) => row._id !== applicationId && row.applicationId !== applicationId);
        removed[name] = before - store.collection(name).rows.length;
      }
      return removed;
    },
    onChanged: () => {},
  });
  return { execute: (method, params, actor) => module.execute(method, params, actor, key()) };
}

/** Quidlo: the real invites module with a stand-in workspace (no requests leave the preview). */
export function createQuidloMock() {
  const store = createMemoryDb();
  let users = [
    { id: 1, email: "owner@example.com", name: "Olentra", role: "owner", status: "approved" },
    { id: 11, email: "anika@example.com", name: "Anika Rao", role: "employee", status: "approved" },
    { id: 12, email: "bharat@example.com", name: "Bharat Iyer", role: "employee", status: "invited" },
    { id: 15, email: "esha@example.com", name: "Esha Kapoor", role: "employee", status: "approved" },
  ];
  let nextId = 100;
  const client = {
    workspace: "olentra-preview",
    async listUsers() { return users.map((user) => ({ ...user })); },
    async invite(emails) { return emails.map((email) => { const user = { id: nextId++, email, name: "", role: "employee", status: "invited" }; users.push(user); return { email, userId: user.id, ok: true }; }); },
    async resend() {},
    async remove(userId) { users = users.filter((user) => user.id !== userId); },
  };
  store.seed("applications", PEOPLE.map(([k, name, schedule, program]) => ({ _id: appId(k), name, email: `${k}@example.com`, schedule, program, status: k === "farid" ? "Selected" : "Joined" })));
  store.seed("offers", PEOPLE.map(([k], index) => ({ _id: `OFF-${appId(k)}`, applicationId: appId(k), status: "Accepted", startOn: index < 4 ? "2026-12-01" : "2026-12-14" })));
  store.seed("interns", PEOPLE.filter(([k]) => k !== "farid").map(([k]) => ({ _id: `INT-${appId(k)}`, applicationId: appId(k), status: k === "deepak" ? "Dropped" : "Active", startOn: "2026-12-01" })));
  const module = createQuidloInvites({ collection: (name) => store.collection(name), quidlo: client, logger: { warn: () => {} } });
  return { execute: (method, params, actor) => module.execute(method, params, actor, key()) };
}

/** Staff & Roles: the real staff module (accounts, roles, audit) on synthetic staff. No passwords are set. */
export function createStaffMock() {
  const store = createMemoryDb();
  const staff = (id, name, staffRole, extra = {}) => ({ _id: id, role: "company", name, email: `${id.toLowerCase()}@example.com`, staffRole, sessionVersion: 1, createdAt: new Date("2026-10-01T09:00:00Z"), ...extra });
  store.seed("accounts", [
    staff("STAFF-MOCK-ADMIN", "Preview Admin", "admin", { email: "admin@example.com" }),
    staff("STAFF-MOCK-MANAGER", "Priya Manager", "manager"),
    staff("STAFF-MOCK-RECRUITER", "Rahul Recruiter", "recruiter"),
    staff("STAFF-MOCK-MENTOR", "Meera Mentor", "mentor"),
    staff("STAFF-MOCK-VIEWER", "Vikram Viewer", "viewer", { disabled: true }),
  ]);
  const at = (days) => new Date(Date.now() - days * DAY);
  store.seed("staff_audit", [
    { _id: "AUD-MOCK-1", action: "staff.create", actorId: "STAFF-MOCK-ADMIN", actorName: "Preview Admin", targetId: "STAFF-MOCK-MENTOR", detail: { name: "Meera Mentor", staffRole: "mentor" }, createdAt: at(6) },
    { _id: "AUD-MOCK-2", action: "staff.update", actorId: "STAFF-MOCK-ADMIN", actorName: "Preview Admin", targetId: "STAFF-MOCK-VIEWER", detail: { disabled: true }, createdAt: at(3) },
    { _id: "AUD-MOCK-3", action: "application.status", actorId: "STAFF-MOCK-RECRUITER", actorName: "Rahul Recruiter", targetId: "OL-MOCK-0001", detail: { from: "Applied", to: "Shortlisted" }, createdAt: at(1) },
    { _id: "AUD-MOCK-4", action: "activity.settingsChanged", actorId: "STAFF-MOCK-ADMIN", actorName: "Preview Admin", targetId: "activity", detail: { from: 90, to: 60 }, createdAt: at(0.2) },
  ]);
  const module = createStaffManagement({ collection: (name) => store.collection(name), transact: async (_key, _actor, _input, run) => run(undefined), client: store.client, enqueueInvite: async () => undefined });
  const ready = module.initialize();
  return { execute: async (method, params, actor) => { await ready; return module.execute(method, params, actor, key()); } };
}

/** Custom email → Invitations: the real invites module on synthetic invitees. Links point at the local site. */
export function createInvitesMock() {
  const store = createMemoryDb();
  const day = 86_400_000, now = Date.now(), at = (offset) => new Date(now + offset);
  const row = (k, name, extra) => ({ _id: `INV-MOCK-${k}`, source: "email", email: `${k}@example.com`, name, campaignId: "CMP-MOCK-1", createdBy: "STAFF-MOCK", createdAt: at(-3 * day), sentAt: at(-3 * day + 60_000), expiresAt: at(4 * day), ...extra });
  store.seed("applicant_invites", [
    row("kavya", "Kavya Menon", {}),
    row("rahul", "Rahul Verma", { usedAt: at(-1 * day), applicationId: "OL-MOCK-OV-003" }),
    row("pooja", "Pooja Shah", { source: "link", campaignId: null, sentAt: undefined, createdAt: at(-2 * day), expiresAt: at(5 * day) }),
    row("arjun", "Arjun Nair", { createdAt: at(-12 * day), sentAt: at(-12 * day), expiresAt: at(-5 * day) }),
    row("neha", "Neha Gupta", { revokedAt: at(-2 * day), revokedBy: "STAFF-MOCK" }),
  ]);
  const module = createApplicantInvites({ collection: (name) => store.collection(name), transact, siteOrigin: "http://localhost:3031" });
  return { execute: (method, params, actor) => module.execute(method, params, actor, key()) };
}

