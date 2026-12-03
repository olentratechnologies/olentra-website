#!/usr/bin/env bun
// A stand-in for the internship service, for previewing the careers pages without a database.
// It answers only what an anonymous visitor's browser asks for: the role catalog, the public
// snapshot and "you are not signed in". Role content comes from the repo itself, nothing is
// stored, and nothing reaches the real service. Start the website against it with the
// `olentra-web-preview` entry in .claude/launch.json (this is `olentra-mock-backend`).
//
//   bun scripts/dev/mock-intern-backend.mjs               four roles, applications open
//   MOCK_ROLES=1 bun scripts/dev/mock-intern-backend.mjs  only Software Engineer Intern
//   MOCK_OPEN=0 bun scripts/dev/mock-intern-backend.mjs   the deadline has passed
// While it runs, http://127.0.0.1:3103/__mock?roles=1&open=0 switches the same two things
// (the website keeps the role catalog for up to a minute, so a role-count change takes that long).
// __mock?insightsRoles=14 makes the "Internship insights" panel list that many roles (made-up
// extra ones after the real four), to check how it copes with many roles. The numbers are samples.
//
// The admin Slack page (/intern/dashboard/slack) can be previewed too, with made-up interns and
// Slack members kept in memory (links, unlinks and ignores last until the mock restarts):
//   __mock?admin=1    signs every browser in as a preview admin (MOCK_ADMIN=1 does it at start); admin=0 signs out
//   __mock?slack=0    Slack not connected yet (MOCK_SLACK=0 at start); slack=1 connects it again
// Reload the dashboard after switching admin on. Other dashboard pages answer "not available".
import { DEFAULT_ROLE_ID, softwareEngineerContent } from "../../backend/realtime-server/src/modules/programs/default-content.mjs";
import { launchpadRoles } from "../../backend/realtime-server/src/modules/programs/launchpad-roles.mjs";
import { normalizeRoleContent } from "../../backend/realtime-server/src/modules/programs/role-content.mjs";
import { defaultCareersContent } from "../../backend/realtime-server/src/modules/programs/careers-content.mjs";
import { INTERNSHIP_OPPORTUNITIES } from "../../backend/realtime-server/src/modules/programs/opportunities.mjs";
import { durationLabel } from "../../backend/realtime-server/src/modules/programs/schedule.mjs";

const port = Number(process.env.MOCK_PORT || 3103);
const clampRoles = (value) => Math.min(4, Math.max(0, Math.trunc(Number(value)) || 0));
let roleCount = clampRoles(process.env.MOCK_ROLES ?? 4);
let open = process.env.MOCK_OPEN !== "0";
const DAY = 86_400_000;
const SHARED_DURATION = "1 calendar month";

const startedAt = new Date().toISOString();
const allRoles = [
  { id: DEFAULT_ROLE_ID, content: softwareEngineerContent(), terms: { durationSpec: null, schedules: [] } },
  ...launchpadRoles(),
].map((role, order) => ({
  id: role.id, slug: role.id, order, enabled: true, fee: 0, stipend: 0, revision: 1, publishedAt: startedAt,
  content: normalizeRoleContent(role.content),
  durationSpec: role.terms.durationSpec,
  duration: role.terms.durationSpec ? durationLabel(role.terms.durationSpec) : null,
  schedules: [...role.terms.schedules],
}));
const roles = () => allRoles.slice(0, roleCount);
let insightsRoles = null;

/** Made-up extra roles, only for the insights panel's many-roles check. */
const EXTRA_ROLES = [
  ["Data Analyst Intern", "#0891b2"], ["Product Design Intern", "#7c3aed"], ["Cloud & DevOps Intern", "#0f766e"], ["Cybersecurity Intern", "#b91c1c"],
  ["Human Resources Intern", "#c2410c"], ["Finance & Accounting Intern", "#4d7c0f"], ["Content Writing Intern", "#be185d"], ["Quality Assurance Intern", "#1d4ed8"],
  ["Machine Learning Intern", "#6d28d9"], ["Customer Success Intern", "#0e7490"], ["Legal & Compliance Intern", "#334155"], ["Mobile Developer Intern", "#15803d"],
];
const seeded = (text, salt) => { let hash = 2166136261; for (const char of `${text}:${salt}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619); return (hash >>> 0) / 4294967295; };

/** Sample public insights in the service's shape. Software Engineer gets most applications, as it does today. */
function insights() {
  const count = Math.max(0, Math.min(allRoles.length + EXTRA_ROLES.length, insightsRoles ?? roleCount));
  const listed = [
    ...allRoles.map((role) => ({ id: role.id, name: role.content.name, accent: role.content.accent })),
    ...EXTRA_ROLES.map(([name, accent]) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, ""), name, accent })),
  ].slice(0, count);
  const now = new Date();
  const months = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + index, 1));
    return { label: date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), month: date.toISOString().slice(0, 7), applications: 0 };
  });
  const roleStats = {}, byProgram = {};
  const totals = { applied: 0, reviewed: 0, shortlisted: 0, selected: 0, onboarded: 0, certified: 0, projects: 9 };
  listed.forEach((role, index) => {
    const applied = index === 0 ? 180 : Math.round(3 + seeded(role.id, "applied") * (index < 4 ? 14 : 40));
    // Applications arrive over the last three months, most of them last month.
    const recentMonths = [Math.round(applied * 0.15), Math.round(applied * 0.7)];
    recentMonths.push(applied - recentMonths[0] - recentMonths[1]);
    months[9][role.id] = recentMonths[0]; months[10][role.id] = recentMonths[1]; months[11][role.id] = recentMonths[2];
    for (const month of months) { month[role.id] ??= 0; month.applications += month[role.id]; }
    const reviewed = Math.round(applied * 0.3), shortlisted = Math.round(applied * 0.28), selected = Math.round(applied * 0.27), onboarded = Math.round(applied * 0.14);
    roleStats[role.id] = { applied, thisMonth: recentMonths[2], lastMonth: recentMonths[1], stages: applied >= 10 ? { reviewed, shortlisted, selected, onboarded, certified: 0 } : null };
    byProgram[role.id] = applied;
    Object.assign(totals, { applied: totals.applied + applied, reviewed: totals.reviewed + reviewed, shortlisted: totals.shortlisted + shortlisted, selected: totals.selected + selected, onboarded: totals.onboarded + onboarded });
  });
  const people = ["Mekala P.", "Keerthana", "Anjan G.", "Veerakumar S.", "Rajesh M.", "Hariharan M.", "Ishika K.", "Ashwin G."];
  const recent = listed.length ? people.map((name, index) => ({ name, programId: listed[(index * 3) % listed.length].id, at: new Date(Date.now() - (index + 1) * 5.3 * 3_600_000).toISOString() })) : [];
  return {
    programs: listed, roleStats, totals, byProgram, months,
    thisMonth: months[11].applications, lastMonth: months[10].applications,
    topSkills: [["React", 24], ["Python", 19], ["Canva", 12], ["SEO", 9], ["Excel", 8], ["Figma", 6]].map(([name, count]) => ({ name, count })),
    recent, viewers: 3, updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  };
}

/** What the page shows a visitor: the program is on, everything is unpaid, and the deadline is two weeks away (or just passed). */
const settings = () => ({
  programEnabled: true, compensationMode: "free", programName: "Olentra Internship Program",
  applicationDeadline: new Date(Date.now() + (open ? 14 * DAY : -DAY)).toISOString(), duration: SHARED_DURATION, deadlineExtension: null,
});
const catalog = () => ({
  roles: roles().map(({ durationSpec, ...role }) => ({ ...role, name: role.content.name })),
  page: defaultCareersContent(), media: {}, settings: settings(), generatedAt: new Date().toISOString(),
});
const snapshot = (account = null) => ({
  account,
  data: {
    organization: { name: "Olentra", legalName: "Olentra Technologies Pvt. Ltd.", website: "/" },
    opportunities: { ...INTERNSHIP_OPPORTUNITIES, duration: SHARED_DURATION },
    programs: roles().map((role) => ({ id: role.id, name: role.content.name, fee: role.fee, stipend: role.stipend, enabled: role.enabled, status: "published", order: role.order, accent: role.content.accent, duration: role.duration, durationSpec: role.durationSpec, schedules: role.schedules })),
    settings: settings(),
  },
});

// ---- The preview admin and the Slack page ----

let signedIn = process.env.MOCK_ADMIN === "1";
let slackOn = process.env.MOCK_SLACK !== "0";
const ADMIN_TOKEN = "mock-preview-admin";
const ADMIN = Object.freeze({ id: "STAFF-MOCK-ADMIN", role: "company", name: "Preview Admin", email: "admin@example.com", applicationId: null, sessionVersion: 1, staffRole: "admin", permissions: [] });
/** The admin this socket signed in as, while admin previews are switched on. */
const adminOf = (socket) => (signedIn && socket.data.account ? socket.data.account : null);

class MockError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const MINUTE = 60_000;
const ago = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString();
const dayFromNow = (days) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const SLACK_URL = "https://olentra.slack.com/";
const SLACK_OFF = "Slack isn't connected yet. Set SLACK_ENABLED, SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET on the server (see docs/slack-integration.md).";
/** Needs action first, as the service sorts them. */
const SLACK_ORDER = { should_deactivate: 0, not_in_slack: 1, deactivated: 2, in_slack: 3 };
let slackSyncedAt = Date.now() - 3 * MINUTE;
const slackIgnored = new Set(["U07TEST015"]);

/** Slack members as the service keeps them. `deleted` is a deactivated account; `staff` stands for a staff email or a Slack admin. */
const slackMembers = [
  { id: "U07ASHA001", name: "Asha Rao", realName: "Asha Rao", email: "asha.rao@example.com" },
  { id: "U07KEER002", name: "Keerthana", realName: "Keerthana Subramanian", email: "keerthana.s@example.com" },
  { id: "U07ANJN003", name: "anjan", realName: "Anjan Gowda", email: "anjan.builds@example.net" },
  { id: "U07ISHK004", name: "Ishika Kapoor", realName: "Ishika Kapoor", email: "ishika.kapoor@example.com" },
  { id: "U07MEER005", name: "Meera Iyer", realName: "Meera Iyer", email: "meera.iyer@example.com" },
  { id: "U07RAJE006", name: "Rajesh M", realName: "Rajesh Murugan", email: "rajesh.murugan@example.com" },
  { id: "U07HARI007", name: "Hariharan", realName: "Hariharan M", email: "hariharan.m@example.com", deleted: true },
  { id: "U07VEER008", name: "Veerakumar", realName: "Veerakumar S", email: "veerakumar.s@example.com", deleted: true },
  { id: "U07LAKS009", name: "Lakshmi Priya", realName: "Lakshmi Priya", email: "lakshmi.priya@example.com" },
  { id: "U07ASHW010", name: "Ashwin G", realName: "Ashwin Ganesh", email: "ashwin.codes@example.org" },
  { id: "U07DIVY011", name: "divya.n", realName: "Divya N", email: "divya.n@example.org" },
  { id: "U07GUES012", name: "Sanjay (client)", realName: "Sanjay Mehta", email: "sanjay@client.example", guest: true },
  { id: "U07STAF013", name: "Priya (HR)", realName: "Priya Raman", email: "priya.raman@olentra.example", staff: true },
  { id: "U07STAF014", name: "Karthik", realName: "Karthik Venkat", email: "karthik.v@olentra.example", staff: true },
  { id: "U07TEST015", name: "test-account", realName: "Slack Test", email: "slack-test@example.com" },
];
const DAY_MINUTES = 24 * 60;
/** Interns who accepted an offer. `eligible` means still interning; `slackId` links them to a Slack member. `role` indexes allRoles. */
const slackInterns = [
  { applicationId: "APP-MOCK-0101", name: "Asha Rao", email: "asha.rao@example.com", role: 0, scheduleId: "full_time", batch: "Nov 2026", startOn: dayFromNow(-16), internStatus: "Active", eligible: true, slackId: "U07ASHA001", linkedBy: "email", linkedOn: ago(15 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0102", name: "Keerthana Subramanian", email: "keerthana.s@example.com", role: 1, scheduleId: "part_time", batch: "Nov 2026", startOn: dayFromNow(-16), internStatus: "Active", eligible: true, slackId: "U07KEER002", linkedBy: "email", linkedOn: ago(14 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0103", name: "Anjan Gowda", email: "anjan.gowda@example.com", role: 0, scheduleId: "full_time", batch: "Nov 2026", startOn: dayFromNow(-16), internStatus: "Active", eligible: true, slackId: "U07ANJN003", linkedBy: "staff", linkedOn: ago(9 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0104", name: "Ishika Kapoor", email: "ishika.kapoor@example.com", role: 2, scheduleId: "part_time", batch: "Dec 2026", startOn: dayFromNow(-2), internStatus: "Active", eligible: true, slackId: "U07ISHK004", linkedBy: "email", linkedOn: ago(2 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0105", name: "Lakshmi Priya", email: "lakshmi.priya@example.com", role: 0, scheduleId: "full_time", batch: "Dec 2026", startOn: dayFromNow(-2), internStatus: "Active", eligible: true, slackId: "U07LAKS009", linkedBy: "email", linkedOn: ago(26 * 60) },
  { applicationId: "APP-MOCK-0106", name: "Ashwin Ganesh", email: "ashwin.ganesh@example.com", role: 0, scheduleId: "full_time", batch: "Dec 2026", startOn: dayFromNow(-2), internStatus: "Active", eligible: true, slackId: null },
  { applicationId: "APP-MOCK-0107", name: "Divya Nair", email: "divya.nair@example.com", role: 3, scheduleId: "part_time", batch: "Dec 2026", startOn: dayFromNow(5), internStatus: null, eligible: true, slackId: null },
  { applicationId: "APP-MOCK-0108", name: "Farhan Ali", email: "farhan.ali@example.com", role: 0, scheduleId: "full_time", batch: "Dec 2026", startOn: dayFromNow(5), internStatus: null, eligible: true, slackId: null },
  { applicationId: "APP-MOCK-0109", name: "Meera Iyer", email: "meera.iyer@example.com", role: 1, scheduleId: "part_time", batch: "Oct 2026", startOn: dayFromNow(-47), internStatus: "Completed", eligible: false, slackId: "U07MEER005", linkedBy: "email", linkedOn: ago(46 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0110", name: "Rajesh Murugan", email: "rajesh.murugan@example.com", role: 0, scheduleId: "full_time", batch: "Oct 2026", startOn: dayFromNow(-47), internStatus: "Dropped", eligible: false, slackId: "U07RAJE006", linkedBy: "email", linkedOn: ago(45 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0111", name: "Hariharan M", email: "hariharan.m@example.com", role: 0, scheduleId: "full_time", batch: "Sep 2026", startOn: dayFromNow(-78), internStatus: "Completed", eligible: false, slackId: "U07HARI007", linkedBy: "email", linkedOn: ago(77 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0112", name: "Veerakumar S", email: "veerakumar.s@example.com", role: 2, scheduleId: "part_time", batch: "Nov 2026", startOn: dayFromNow(-16), internStatus: "Active", eligible: true, slackId: "U07VEER008", linkedBy: "email", linkedOn: ago(15 * DAY_MINUTES) },
];

const roleName = (index) => allRoles[index]?.content.name || "Software Engineer Intern";
const searchTerms = (value) => String(value || "").toLowerCase().slice(0, 120).split(/\s+/).filter(Boolean);
const nameWords = (value) => String(value || "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
/** A member while Slack is connected; with Slack off nobody has been seen in Slack. */
const slackMember = (id) => (slackOn && id ? slackMembers.find((member) => member.id === id) || null : null);
const slackIso = () => (slackOn ? new Date(slackSyncedAt).toISOString() : null);

function slackItem(intern) {
  const member = slackMember(intern.slackId);
  let status;
  if (!member) { if (!intern.eligible) return null; status = "not_in_slack"; }
  else if (member.deleted) status = "deactivated";
  else status = intern.eligible ? "in_slack" : "should_deactivate";
  return {
    applicationId: intern.applicationId, name: intern.name, email: intern.email, program: roleName(intern.role), scheduleId: intern.scheduleId,
    batch: intern.batch, startOn: intern.startOn, internStatus: intern.internStatus, eligible: intern.eligible, status,
    slack: member ? { id: member.id, name: member.name, email: member.email, linkedBy: intern.linkedBy, linkedOn: intern.linkedOn, deactivated: Boolean(member.deleted) } : null,
  };
}

function slackList(params) {
  const terms = searchTerms(params.search);
  const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null;
  const status = Object.hasOwn(SLACK_ORDER, params.status) ? params.status : null;
  const matching = slackInterns.map(slackItem).filter(Boolean)
    .filter((item) => (!schedule || item.scheduleId === schedule) && terms.every((term) => `${item.name} ${item.email} ${item.program} ${item.applicationId} ${item.slack?.name || ""} ${item.slack?.email || ""}`.toLowerCase().includes(term)));
  const statuses = {};
  for (const item of matching) statuses[item.status] = (statuses[item.status] || 0) + 1;
  const filtered = matching.filter((item) => !status || item.status === status)
    .sort((a, b) => SLACK_ORDER[a.status] - SLACK_ORDER[b.status] || String(a.startOn || "").localeCompare(String(b.startOn || "")) || a.name.localeCompare(b.name));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  return {
    items: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize, counts: { statuses, all: matching.length },
    enabled: slackOn, syncedAt: slackIso(), syncError: null, workspaceUrl: slackOn ? SLACK_URL : null,
  };
}

/** Interns without a Slack account who share a word of the member's name, closest first. */
function suggest(member) {
  const mine = new Set([...nameWords(member.realName), ...nameWords(member.name)]);
  return slackInterns
    .filter((intern) => !slackMember(intern.slackId))
    .map((intern) => ({ intern, shared: nameWords(intern.name).filter((word) => mine.has(word)).length }))
    .filter((entry) => entry.shared > 0)
    .sort((a, b) => b.shared - a.shared || a.intern.name.localeCompare(b.intern.name))
    .slice(0, 3)
    .map(({ intern }) => ({ applicationId: intern.applicationId, name: intern.name, email: intern.email, program: roleName(intern.role) }));
}

function slackUnmatched(params) {
  const show = ["unknown", "staff", "ignored"].includes(params.show) ? params.show : "unknown";
  const terms = searchTerms(params.search);
  const linked = new Set(slackInterns.map((intern) => intern.slackId).filter(Boolean));
  const rows = (slackOn ? slackMembers : [])
    .filter((member) => !member.deleted && !linked.has(member.id))
    .map((member) => ({ member, kind: slackIgnored.has(member.id) ? "ignored" : member.staff ? "staff" : "unknown" }));
  const counts = { unknown: 0, staff: 0, ignored: 0 };
  for (const row of rows) counts[row.kind]++;
  const matching = rows
    .filter((row) => row.kind === show && terms.every((term) => `${row.member.name} ${row.member.realName} ${row.member.email || ""}`.toLowerCase().includes(term)))
    .sort((a, b) => a.member.name.localeCompare(b.member.name));
  return {
    items: matching.map(({ member, kind }) => ({ id: member.id, name: member.name, realName: member.realName, email: member.email, guest: Boolean(member.guest), kind, suggestions: kind === "unknown" ? suggest(member) : [] })),
    total: matching.length, counts, enabled: slackOn, syncedAt: slackIso(),
  };
}

function slackOverview() {
  const eventsPath = "/integrations/slack/events";
  if (!slackOn) {
    return {
      enabled: false, workspace: null, bot: null, scopes: { missing: [] }, userGroups: "unknown",
      events: { lastReceivedAt: null, pending: 0, failed: 0 }, sync: { syncedAt: null, error: null, failedAt: null },
      counts: { members: 0, linked: 0, unmatched: 0 }, problems: [], eventsPath,
    };
  }
  return {
    enabled: true,
    workspace: { id: "T07OLENTRA", name: "Olentra Technologies", domain: "olentra", url: SLACK_URL, checkedAt: ago(12) },
    bot: { userId: "U07PORTAL0", name: "Olentra Portal" },
    scopes: { missing: ["usergroups:write"] },
    userGroups: "available",
    events: { lastReceivedAt: ago(6), pending: 0, failed: 0 },
    sync: { syncedAt: slackIso(), error: null, failedAt: null },
    counts: {
      members: slackMembers.filter((member) => !member.deleted).length,
      linked: slackInterns.filter((intern) => intern.slackId).length,
      unmatched: slackUnmatched({ show: "unknown" }).counts.unknown,
    },
    problems: [{ code: "missing_scopes", message: "The Slack app is missing a permission: usergroups:write. Add it under OAuth & Permissions, reinstall the app, then press Sync now." }],
    eventsPath,
  };
}

function requireSlackOn() {
  if (!slackOn) throw new MockError("SERVICE_UNAVAILABLE", SLACK_OFF);
}
const findIntern = (applicationId) => {
  const intern = slackInterns.find((row) => row.applicationId === applicationId);
  if (!intern) throw new MockError("NOT_FOUND", "This intern couldn't be found.");
  return intern;
};

function slackSync() {
  requireSlackOn();
  slackSyncedAt = Date.now();
  return { syncedAt: slackIso(), members: slackMembers.filter((member) => !member.deleted).length, linked: 0 };
}

function slackLink(params) {
  requireSlackOn();
  const intern = findIntern(params.applicationId);
  const member = slackMember(params.slackUserId);
  if (!member) throw new MockError("NOT_FOUND", "That Slack member isn't in the latest list from Slack. Press Sync now and try again.");
  const other = slackInterns.find((row) => row !== intern && row.slackId === member.id);
  if (other) throw new MockError("CONFLICT", `This Slack account is already linked to ${other.name}. Unlink it there first.`);
  Object.assign(intern, { slackId: member.id, linkedBy: "staff", linkedOn: new Date().toISOString() });
  return { linked: true, applicationId: intern.applicationId, slackUserId: member.id };
}

function slackUnlink(params) {
  const intern = findIntern(params.applicationId);
  if (!intern.slackId) throw new MockError("CONFLICT", "This intern has no linked Slack account.");
  Object.assign(intern, { slackId: null, linkedBy: null, linkedOn: null });
  return { unlinked: true, applicationId: intern.applicationId };
}

function slackIgnore(params) {
  const slackUserId = String(params.slackUserId || "");
  if (!/^[UW][A-Z0-9]{2,}$/.test(slackUserId)) throw new MockError("INVALID_REQUEST", "Choose a Slack member.");
  const ignored = params.ignored !== false;
  if (ignored) slackIgnored.add(slackUserId);
  else slackIgnored.delete(slackUserId);
  return { slackUserId, ignored };
}

/** A null token signs the socket out; the preview admin's token signs it in while admin previews are on. */
function authenticate(params, socket) {
  const token = typeof params.token === "string" && params.token ? params.token : null;
  socket.data.account = null;
  if (!token) return null;
  if (!signedIn || token !== ADMIN_TOKEN) throw new MockError("UNAUTHENTICATED", "Sign in to continue.");
  socket.data.account = ADMIN;
  return ADMIN;
}

/** Answers to the WebSocket requests the careers page sends; anything else is "not available here". */
const requests = {
  "auth.authenticate": authenticate,
  "intern.snapshot": (_params, socket) => snapshot(adminOf(socket)),
  "story.public": () => [],
  "insights.subscribe": insights,
  "insights.unsubscribe": () => ({ ok: true }),
};
/** The dashboard frame and the Slack page, for the preview admin only. */
const staffRequests = {
  "notification.list": () => ({ items: [], total: 0, page: 1, pageSize: 20 }),
  "email.progress": () => ({ active: false, since: null, total: 0, sent: 0, failed: 0, skipped: 0, groups: [] }),
  "slack.overview": slackOverview,
  "slack.list": slackList,
  "slack.unmatched": slackUnmatched,
  "slack.sync": slackSync,
  "slack.link": slackLink,
  "slack.unlink": slackUnlink,
  "slack.ignore": slackIgnore,
};

function reply(socket, method, params) {
  try {
    if (Object.hasOwn(requests, method)) return { ok: true, data: requests[method](params, socket) };
    if (Object.hasOwn(staffRequests, method)) {
      if (!adminOf(socket)) throw new MockError("FORBIDDEN", `Sign in as the preview admin first: open http://127.0.0.1:${port}/__mock?admin=1, then reload.`);
      return { ok: true, data: staffRequests[method](params) };
    }
    return { ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "Not available in the preview service." } };
  } catch (error) {
    return { ok: false, error: { code: error.code || "INTERNAL", message: error.message || "The preview service failed." } };
  }
}

function cors(request) {
  return {
    "Access-Control-Allow-Origin": request.headers.get("origin") || "*",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers") || "Content-Type",
    Vary: "Origin",
  };
}
const json = (request, body, status = 200) => Response.json(body, { status, headers: cors(request) });

Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch(request, server) {
    const { pathname } = new URL(request.url);
    // `/ws/intern` is the internship socket; `/ws` is visitor presence, which only needs to connect.
    if (pathname === "/ws/intern" || pathname === "/ws" || (pathname === "/" && request.headers.get("upgrade"))) return server.upgrade(request, { data: { intern: pathname === "/ws/intern" } }) ? undefined : new Response("Expected a WebSocket.", { status: 426 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
    if (request.method === "GET" && pathname === "/intern/public/catalog") return json(request, { ok: true, data: catalog() });
    // The intake window for the site-wide "applications extended" bar.
    if (request.method === "GET" && pathname === "/intern/public/window") return json(request, { ok: true, data: (({ programEnabled, applicationDeadline, deadlineExtension }) => ({ programEnabled, applicationDeadline, deadlineExtension }))(settings()) });
    if (request.method === "POST" && pathname === "/intern/auth/refresh") {
      return signedIn
        ? json(request, { ok: true, data: { account: ADMIN, token: ADMIN_TOKEN, expiresAt: new Date(Date.now() + 15 * MINUTE).toISOString() } })
        : json(request, { ok: false, error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } }, 401);
    }
    // Signing out ends nothing here: __mock?admin=0 does.
    if (request.method === "POST" && pathname === "/intern/auth/logout") return json(request, { ok: true });
    if (request.method === "POST" && pathname === "/intern/auth/login") return json(request, { ok: false, error: { code: "INVALID_REQUEST", message: `The preview service has no accounts. To preview the admin Slack page, open http://127.0.0.1:${port}/__mock?admin=1 and reload.` } }, 400);
    if (request.method === "GET" && pathname === "/__mock") {
      const query = new URL(request.url).searchParams;
      if (query.has("roles")) roleCount = clampRoles(query.get("roles"));
      if (query.has("open")) open = query.get("open") !== "0";
      if (query.has("insightsRoles")) insightsRoles = Math.max(0, Math.trunc(Number(query.get("insightsRoles"))) || 0);
      if (query.has("admin")) signedIn = query.get("admin") === "1";
      if (query.has("slack")) slackOn = query.get("slack") !== "0";
      // Tell connected pages to fetch the snapshot again, as the real service does after a change.
      server.publish("intern", JSON.stringify({ type: "event", event: "intern.changed" }));
      return json(request, { ok: true, mock: true, roles: roles().map((role) => role.id), open, admin: signedIn, slack: slackOn });
    }
    if (request.method === "GET" && pathname === "/") return json(request, { ok: true, mock: true, roles: roles().map((role) => role.id), open, admin: signedIn, slack: slackOn });
    return json(request, { ok: false, error: { code: "NOT_FOUND", message: "The preview service only serves the careers pages and the admin Slack page." } }, 404);
  },
  websocket: {
    open(socket) { if (socket.data.intern) socket.subscribe("intern"); },
    message(socket, raw) {
      if (!socket.data.intern) return;
      let message;
      try { message = JSON.parse(String(raw)); } catch { return; }
      if (message?.type !== "request" || typeof message.id !== "string") return;
      const params = message.params && typeof message.params === "object" ? message.params : {};
      socket.send(JSON.stringify({ type: "response", id: message.id, ...reply(socket, message.method, params) }));
    },
  },
});

console.log(`Mock internship service on http://127.0.0.1:${port} — ${roleCount} role${roleCount === 1 ? "" : "s"}, applications ${open ? "open" : "closed"}, preview admin ${signedIn ? "signed in" : "off"}, Slack ${slackOn ? "connected" : "not connected"}.`);
