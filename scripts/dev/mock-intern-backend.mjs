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
// The admin Slack page (/intern/dashboard/slack) can be previewed too, with made-up interns, Slack
// members, channels, user groups and access rules kept in memory (every change lasts until the mock
// restarts; Sync now plays the part of the real sync, adding people and applying removals):
//   __mock?admin=1    signs every browser in as a preview admin (MOCK_ADMIN=1 does it at start); admin=0 signs out
//   __mock?slack=0    Slack not connected yet (MOCK_SLACK=0 at start); slack=1 connects it again
//   __mock?groups=0   the Slack plan has no user groups; groups=1 brings them back
//   __mock?slackswitch=1  the server's Slack token is for another workspace ("Switch workspace"); slackswitch=0 undoes it
//   __mock?paused=34  removals wait for an admin ("Apply removals"); paused=0 lets them through
//   __mock?link=expired  the workspace invite link has expired; link=expiring (3 days left),
//                     link=valid (18 days left) or link=missing (no link saved) set it again
//   __mock?email=0    the server can't send email, so invite emails are refused; email=1 sends again
// With "Email the link automatically" on, the mock emails interns who are waiting every 30 seconds
// (the real service does it every couple of minutes), and Sync now does it straight away.
// Messages (the Messages tab) go from "sending" to done a few seconds after they're sent, one person at
// a time; Lakshmi Priya's always fails, so a failed recipient can be seen. Kavya Menon finished and is
// kept in Slack on purpose; "Keep in Slack on purpose" and "Undo" change that for anyone who finished.
// Reload the dashboard after switching admin on. Other dashboard pages answer "not available".
//
// The dashboard Overview (/intern/dashboard) gets made-up applications, interns, offers, interviews,
// projects, tasks, certificates and activity (scripts/dev/mock-overview-data.mjs):
//   __mock?overview=empty  a brand-new program with no data yet (MOCK_OVERVIEW=empty at start); overview=full brings it back
//   __mock?staff=viewer    sign in as a staff role with the real service's default permissions instead of
//                          the admin (MOCK_STAFF at start): admin, manager, recruiter, mentor or viewer.
//                          The snapshot is trimmed for that role the way the real service trims it.
//
// The Offers page (/intern/dashboard/offers) gets offers for those applications (scripts/dev/mock-offers.mjs);
// in Test mode (the dashboard's switch) it gets two synthetic test-account offers instead:
//   __mock?offers=controlled  a small fixed set with known IDs (OL-CTRL-FT-01…03, OL-CTRL-PT-01…03), for
//                             checking links, schedules and labels; offers=sample goes back
//   __mock?offerDeadline=40   Dev Mehta's waiting offer (OL-CTRL-PT-01) now ends 40 seconds from now
//   __mock?latency=1500       the Offers page's answers arrive 1.5 seconds late (latency=0 stops it)
// Its Follow-ups include "Welcome & first session" (scripts/dev/mock-batch-welcome.mjs): the real module, on
// the same people. Pick a batch in the top bar; nothing is emailed, and the third email of a send fails once.
//
// Each track has its own application window, kept in memory, worked out with the real service's rules:
//   __mock?windows=mixed   Software Engineer open (3 weeks), Business Development opening in 90 seconds,
//                          Social Media past its deadline, SEO switched off
//   __mock?windows=inherit every track follows the program deadline (open=0/1), as before per-track windows
//   __mock?windows=closed  every track switched off, as on production before the launch
// Settings → Application windows (signed in as the preview admin) edits them: launch, edit, extend, close.
//
// Public assignments run on the real module with an in-memory store: the seeded Software Engineer
// assignment, sample applicants in every state (handed in, late, reviewed, opened, not opened, missed)
// and two earlier applicants to send it to. The dashboard section and the applicant page both work:
//   __mock?assignment=meera  returns a working personal link for that sample applicant (aarav, diya,
//                            rohan, meera, kabir, sara), as the email would carry it
import { DEFAULT_ROLE_ID, softwareEngineerContent } from "../../backend/realtime-server/src/modules/programs/default-content.mjs";
import { launchpadRoles } from "../../backend/realtime-server/src/modules/programs/launchpad-roles.mjs";
import { normalizeRoleContent } from "../../backend/realtime-server/src/modules/programs/role-content.mjs";
import { defaultCareersContent } from "../../backend/realtime-server/src/modules/programs/careers-content.mjs";
import { parseWindowPatch, resolveRoleWindow, storedWindow } from "../../backend/realtime-server/src/modules/programs/window.ts";
import { planDeadlineExtension } from "../../backend/realtime-server/src/modules/programs/deadline.ts";
import { createPublicAssignments, SEEDED_ASSIGNMENT_ID } from "../../backend/realtime-server/src/modules/public-assignments/public-assignments.ts";
import { createMemoryDb } from "../../backend/realtime-server/tests/unit/memory-mongo.ts";
import { createEmailLog } from "../../backend/realtime-server/src/modules/email-log/email-log.ts";
import { createWarnings } from "../../backend/realtime-server/src/modules/warnings/warnings.service.ts";
import { AUTOMATED_EMAILS } from "../../backend/realtime-server/src/modules/email-templates/automated-templates.ts";
import { createInternshipMailer } from "../../backend/realtime-server/src/infrastructure/email/mailer.ts";
import { createTemplates } from "../../backend/realtime-server/src/modules/templates/templates.service.ts";
import realEstateAssignment from "./assignment-3d-real-estate.json" with { type: "json" };
import { INTERNSHIP_OPPORTUNITIES } from "../../backend/realtime-server/src/modules/programs/opportunities.mjs";
import { durationLabel } from "../../backend/realtime-server/src/modules/programs/schedule.mjs";
import { overviewData, trimForStaff } from "./mock-overview-data.mjs";
import { createApplicationsMock } from "./mock-applications.mjs";
import { createOffersMock } from "./mock-offers.mjs";
import { createBatchWelcomeMock } from "./mock-batch-welcome.mjs";
import { createProjectsMock } from "./mock-projects.mjs";
import { createTeamsMock } from "./mock-teams.mjs";
import { createProjectLibraryMock } from "./mock-project-library.mjs";
import { createCertificatesMock } from "./mock-certificates.mjs";
import { createHandbooksMock } from "./mock-handbooks.mjs";
import { createAttendanceMock } from "./mock-attendance.mjs";
import { CANDIDATE_STAGES, createCandidateMock } from "./mock-candidate.mjs";
import { PERFORMANCE_SITUATIONS } from "./mock-performance.mjs";
import { VIEW_AS_READS } from "../../apps/web/src/lib/intern/view-as.mjs";
import { createActivityMock, createInvitesMock, createQuidloMock, createStaffMock, createTemplatesMock, createTestAccountsMock } from "./mock-workspace-tools.mjs";

const port = Number(process.env.MOCK_PORT || 3103);
const clampRoles = (value) => Math.min(4, Math.max(0, Math.trunc(Number(value)) || 0));
let roleCount = clampRoles(process.env.MOCK_ROLES ?? 4);
let open = process.env.MOCK_OPEN !== "0";
/** When an admin marked this intake's results as shared (Settings → General → Results); null until then. */
let resultsSharedAt = null;
let defaultBatch = "Batch 2";
let joiningBatch = null;
const createdBatches = [];
const batchHistory = [];
const batchMoves = new Map();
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
// __mock?candidate=applied|offer|onboarding|review|active|completed signs every browser in as a made-up
// candidate at that stage, for previewing the intern portal (/intern/portal). candidate=0 signs out.
// Then projectReview=changes|approved reviews the project they submitted; handbookLock=1 and internPaused=1 hold submissions back (0 undoes).
// performance=good|act|first|second|final|suspended|leave|idle|team|off|new|long picks what the Performance page shows.
let candidateStage = CANDIDATE_STAGES.includes(process.env.MOCK_CANDIDATE) ? process.env.MOCK_CANDIDATE : "";
const candidate = createCandidateMock({ roles: () => roles().map((role) => ({ id: role.id, name: role.content.name })) });
// View as candidate (admins, view only): a separate made-up candidate whose stage follows the applicant's status.
const viewCandidate = createCandidateMock({ roles: () => roles().map((role) => ({ id: role.id, name: role.content.name })) });
const VIEW_STAGES = { Selected: "offer", Joined: "active" };

// ---- Per-track application windows ----
/** Each role's switch, saved window and version, as the real `programs` rows hold them. */
const trackState = Object.fromEntries(allRoles.map((role) => [role.id, { enabled: true, version: 1, window: undefined }]));
function setWindows(preset) {
  const iso = (ms) => new Date(Date.now() + ms).toISOString();
  for (const [index, role] of allRoles.entries()) {
    const state = trackState[role.id];
    state.version += 1;
    if (preset === "inherit") Object.assign(state, { enabled: true, window: undefined });
    else if (preset === "closed") Object.assign(state, { enabled: false, window: undefined });
    else if (preset === "mixed") Object.assign(state, [
      { enabled: true, window: { mode: "custom", opensAt: null, closesAt: iso(21 * DAY), extension: null } },
      { enabled: true, window: { mode: "custom", opensAt: iso(90_000), closesAt: iso(14 * DAY), extension: null } },
      { enabled: true, window: { mode: "custom", opensAt: null, closesAt: iso(-DAY), extension: null } },
      { enabled: false, window: undefined },
    ][index]);
  }
}
const trackRow = (role) => ({ _id: role.id, name: role.content.name, status: "published", fee: role.fee, ...trackState[role.id] });
const trackWindow = (role) => resolveRoleWindow(trackRow(role), settings());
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
  programEnabled: true, compensationMode: "free", programName: "Olentra Internship Program", defaultBatch,
  applicationDeadline: new Date(Date.now() + (open ? 14 * DAY : -DAY)).toISOString(), duration: SHARED_DURATION, deadlineExtension: null,
  resultsSharedAt,
});
const catalog = () => ({
  roles: roles().map(({ durationSpec, ...role }) => ({ ...role, name: role.content.name, enabled: trackState[role.id].enabled, window: trackWindow(role) })),
  page: defaultCareersContent(), media: {}, settings: settings(), generatedAt: new Date().toISOString(),
});
const snapshot = (account = null) => ({
  account,
  data: {
    organization: { name: "Olentra", legalName: "Olentra Technologies Pvt. Ltd.", website: "/" },
    opportunities: { ...INTERNSHIP_OPPORTUNITIES, duration: SHARED_DURATION },
    programs: roles().map((role) => ({ id: role.id, name: role.content.name, fee: role.fee, stipend: role.stipend, enabled: trackState[role.id].enabled, window: trackWindow(role), status: "published", order: role.order, accent: role.content.accent, duration: role.duration, durationSpec: role.durationSpec, schedules: role.schedules })),
    settings: settings(),
    // Staff get the Overview's data; a brand-new program (overview=empty) has none yet.
    // The applications come from the Applications page's store, so changes made there show here too.
    ...(account ? trimForStaff(overviewMode === "full" ? { ...overviewData({ roles: roles().map((role) => ({ id: role.id, name: role.content.name })) }), applications: applicationsMock.rows.map((row) => structuredClone(row)) } : { analytics: emptyAnalytics() }, account) : {}),
  },
});
let overviewMode = process.env.MOCK_OVERVIEW === "empty" ? "empty" : "full";
/** Analytics for a program with no applications yet: twelve empty months. */
function emptyAnalytics() {
  const now = new Date();
  const months = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + index, 1));
    return { label: date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), month: date.toISOString().slice(0, 7), applications: 0, programs: {} };
  });
  return { statusCounts: {}, byProgram: {}, totalApplications: 0, months, previousMonths: [], skills: [], views: null };
}

// ---- The preview admin and the Slack page ----

let signedIn = process.env.MOCK_ADMIN === "1";
let slackOn = process.env.MOCK_SLACK !== "0";
const ADMIN_TOKEN = "mock-preview-admin";
const ADMIN = Object.freeze({ id: "STAFF-MOCK-ADMIN", role: "company", name: "Preview Admin", email: "admin@example.com", applicationId: null, sessionVersion: 1, staffRole: "admin", permissions: [] });
/** The real service's default staff roles (staff.service.ts), for __mock?staff=… */
const STAFF_PERMISSIONS = {
  manager: ["overview.read", "projects.summary", "interns.read", "projects.read", "projects.manage", "teams.read", "teams.manage", "tasks.read", "tasks.manage", "messages.interns", "notifications.read"],
  recruiter: ["overview.read", "applications.read", "applications.review", "resumes.read", "messages.applicants", "notifications.read"],
  mentor: ["overview.read", "projects.summary", "interns.read", "projects.read", "teams.read", "tasks.read", "submissions.read", "submissions.feedback", "messages.interns", "notifications.read"],
  viewer: ["overview.read", "projects.summary"],
};
let staffMode = Object.hasOwn(STAFF_PERMISSIONS, process.env.MOCK_STAFF || "") ? process.env.MOCK_STAFF : "admin";
/** Who the preview signs in as: the admin, or a staff member with one of the default roles. */
const previewAccount = () => candidateStage ? candidate.account() : staffMode === "admin" ? ADMIN : Object.freeze({ ...ADMIN, id: `STAFF-MOCK-${staffMode.toUpperCase()}`, name: `Preview ${staffMode[0].toUpperCase()}${staffMode.slice(1)}`, email: `${staffMode}@example.com`, staffRole: staffMode, permissions: STAFF_PERMISSIONS[staffMode] });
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
const SLACK_ORDER = { should_deactivate: 0, not_in_slack: 1, invited: 2, deactivated: 3, kept: 4, in_slack: 5 };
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
  { id: "U07KAVY016", name: "Kavya Menon", realName: "Kavya Menon", email: "kavya.menon@example.com" },
];
const DAY_MINUTES = 24 * 60;
/** Interns who accepted an offer. `eligible` means still interning; `slackId` links them to a Slack member. `role` indexes allRoles. */
const slackInterns = [
  { applicationId: "APP-MOCK-0101", name: "Asha Rao", email: "asha.rao@example.com", role: 0, scheduleId: "full_time", batch: "Batch 2", startOn: dayFromNow(-16), internStatus: "Active", eligible: true, slackId: "U07ASHA001", linkedBy: "email", linkedOn: ago(15 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0102", name: "Keerthana Subramanian", email: "keerthana.s@example.com", role: 1, scheduleId: "part_time", batch: "Batch 2", startOn: dayFromNow(-16), internStatus: "Active", eligible: true, slackId: "U07KEER002", linkedBy: "email", linkedOn: ago(14 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0103", name: "Anjan Gowda", email: "anjan.gowda@example.com", role: 0, scheduleId: "full_time", batch: "Batch 2", startOn: dayFromNow(-16), internStatus: "Active", eligible: true, slackId: "U07ANJN003", linkedBy: "staff", linkedOn: ago(9 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0104", name: "Ishika Kapoor", email: "ishika.kapoor@example.com", role: 2, scheduleId: "part_time", batch: "Batch 2", startOn: dayFromNow(-2), internStatus: "Active", eligible: true, slackId: "U07ISHK004", linkedBy: "email", linkedOn: ago(2 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0105", name: "Lakshmi Priya", email: "lakshmi.priya@example.com", role: 0, scheduleId: "full_time", batch: "Batch 2", startOn: dayFromNow(-2), internStatus: "Active", eligible: true, slackId: "U07LAKS009", linkedBy: "email", linkedOn: ago(26 * 60) },
  { applicationId: "APP-MOCK-0106", name: "Ashwin Ganesh", email: "ashwin.ganesh@example.com", role: 0, scheduleId: "full_time", batch: "Batch 2", startOn: dayFromNow(-2), internStatus: "Active", eligible: true, slackId: null },
  { applicationId: "APP-MOCK-0107", name: "Divya Nair", email: "divya.nair@example.com", role: 3, scheduleId: "part_time", batch: "Batch 2", startOn: dayFromNow(5), internStatus: null, eligible: true, slackId: null },
  { applicationId: "APP-MOCK-0108", name: "Farhan Ali", email: "farhan.ali@example.com", role: 0, scheduleId: "full_time", batch: "Batch 2", startOn: dayFromNow(5), internStatus: null, eligible: true, slackId: null },
  { applicationId: "APP-MOCK-0109", name: "Meera Iyer", email: "meera.iyer@example.com", role: 1, scheduleId: "part_time", batch: "Batch 1", startOn: dayFromNow(-47), internStatus: "Completed", eligible: false, slackId: "U07MEER005", linkedBy: "email", linkedOn: ago(46 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0110", name: "Rajesh Murugan", email: "rajesh.murugan@example.com", role: 0, scheduleId: "full_time", batch: "Batch 1", startOn: dayFromNow(-47), internStatus: "Dropped", eligible: false, slackId: "U07RAJE006", linkedBy: "email", linkedOn: ago(45 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0111", name: "Hariharan M", email: "hariharan.m@example.com", role: 0, scheduleId: "full_time", batch: "Batch 1", startOn: dayFromNow(-78), internStatus: "Completed", eligible: false, slackId: "U07HARI007", linkedBy: "email", linkedOn: ago(77 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0112", name: "Veerakumar S", email: "veerakumar.s@example.com", role: 2, scheduleId: "part_time", batch: "Batch 2", startOn: dayFromNow(-16), internStatus: "Active", eligible: true, slackId: "U07VEER008", linkedBy: "email", linkedOn: ago(15 * DAY_MINUTES) },
  { applicationId: "APP-MOCK-0113", name: "Nandini Rao", email: "nandini.rao@example.com", role: 1, scheduleId: "part_time", batch: "Batch 2", startOn: dayFromNow(9), internStatus: null, eligible: true, slackId: null },
  { applicationId: "APP-MOCK-0114", name: "Pranav Shetty", email: "pranav.shetty@example.com", role: 0, scheduleId: "full_time", batch: "Batch 2", startOn: dayFromNow(-2), internStatus: "Active", eligible: true, slackId: null },
  // Finished, and hired: kept in Slack on purpose.
  { applicationId: "APP-MOCK-0115", name: "Kavya Menon", email: "kavya.menon@example.com", role: 1, scheduleId: "full_time", batch: "Batch 1", startOn: dayFromNow(-78), internStatus: "Completed", eligible: false, slackId: "U07KAVY016", linkedBy: "email", linkedOn: ago(77 * DAY_MINUTES), keep: true },
];

const roleName = (index) => allRoles[index]?.content.name || "Software Engineer Intern";
const searchTerms = (value) => String(value || "").toLowerCase().slice(0, 120).split(/\s+/).filter(Boolean);
const nameWords = (value) => String(value || "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
/** A member while Slack is connected; with Slack off nobody has been seen in Slack. */
const slackMember = (id) => (slackOn && id ? slackMembers.find((member) => member.id === id) || null : null);
const slackIso = () => (slackOn ? new Date(slackSyncedAt).toISOString() : null);

function slackItem(intern) {
  const member = slackMember(intern.slackId);
  const invite = slackInvites.get(intern.applicationId);
  let status;
  if (!member) { if (!intern.eligible) return null; status = invite ? "invited" : "not_in_slack"; }
  else if (member.deleted) status = "deactivated";
  else status = intern.eligible ? "in_slack" : intern.keep ? "kept" : "should_deactivate";
  return {
    applicationId: intern.applicationId, name: intern.name, email: intern.email, program: roleName(intern.role), scheduleId: intern.scheduleId,
    batch: intern.batch, startOn: intern.startOn, internStatus: intern.internStatus, eligible: intern.eligible, status,
    slack: member ? { id: member.id, name: member.name, email: member.email, linkedBy: intern.linkedBy, linkedOn: intern.linkedOn, deactivated: Boolean(member.deleted) } : null,
    access: slackAccessSummary(intern),
    invite: invite ? { sentAt: new Date(invite.sentAt).toISOString(), count: invite.count, auto: invite.auto } : null,
  };
}

function slackList(params) {
  const terms = searchTerms(params.search);
  const schedule = params.schedule === "full_time" || params.schedule === "part_time" ? params.schedule : null;
  // "waiting": not in Slack yet, whether or not they've been sent the invite (the summary card).
  const status = Object.hasOwn(SLACK_ORDER, params.status) || params.status === "waiting" ? params.status : null;
  const inStatus = (item) => !status || item.status === status || (status === "waiting" && (item.status === "not_in_slack" || item.status === "invited"));
  const matching = slackInterns.map(slackItem).filter(Boolean)
    .filter((item) => (!schedule || item.scheduleId === schedule) && (!params.batch || params.batch === "all" || item.batch === params.batch) && terms.every((term) => `${item.name} ${item.email} ${item.program} ${item.applicationId} ${item.slack?.name || ""} ${item.slack?.email || ""}`.toLowerCase().includes(term)));
  const statuses = {};
  for (const item of matching) statuses[item.status] = (statuses[item.status] || 0) + 1;
  const filtered = matching.filter(inStatus)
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
      counts: { members: 0, linked: 0, unmatched: 0 }, problems: slackInviteProblems(), invite: slackOverviewInvite(), eventsPath,
    };
  }
  return {
    enabled: true,
    workspace: { id: "T07OLENTRA", name: slackWorkspaceName, domain: "olentra", url: SLACK_URL, checkedAt: ago(12) },
    bot: { userId: "U07PORTAL0", name: "Olentra Portal" },
    scopes: { missing: ["usergroups:write"] },
    userGroups: slackGroupsAvailable ? "available" : "unavailable",
    events: { lastReceivedAt: ago(6), pending: 0, failed: 0 },
    sync: { syncedAt: slackIso(), error: null, failedAt: null },
    counts: {
      members: slackMembers.filter((member) => !member.deleted).length,
      linked: slackInterns.filter((intern) => intern.slackId).length,
      unmatched: slackUnmatched({ show: "unknown" }).counts.unknown,
    },
    problems: [
      ...(slackSwitchPending ? [{ code: "workspace_changed", message: "The bot token now belongs to the Slack workspace \"Olentra Interns\" (T07INTERNS), but the portal's Slack data is from another workspace. Nothing is synced until an admin presses Switch workspace on the Setup tab." }] : []),
      ...[...slackBatchRows].filter(([, row]) => row.status === "needs_attention").map(([batch, row]) => ({ code: "batch_channels", message: `${batch}'s Slack channels aren't ready: ${row.error}` })),
      { code: "missing_scopes", message: "The Slack app is missing a permission: usergroups:write. Add it under OAuth & Permissions, reinstall the app, then press Sync now." },
      ...(slackGroupsAvailable ? [] : [{ code: "user_groups_unavailable", message: "User groups need a paid Slack plan, so they're off. Channels still work." }]),
      ...slackAccessProblems(),
      ...slackDeactivateProblems(),
      ...slackInviteProblems(),
    ],
    invite: slackOverviewInvite(),
    eventsPath,
    workspaceSwitch: slackSwitchPending ? { from: { id: "T07OLENTRA", name: slackWorkspaceName }, to: { id: "T07INTERNS", name: "Olentra Interns" }, linked: slackInterns.filter((intern) => intern.slackId).length } : null,
    scope: { fromBatch: slackBatchSettings.fromBatch || null, leftOut: slackBatchSettings.fromBatch ? 1 : 0 },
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

function slackSync(params) {
  requireSlackOn();
  slackSyncedAt = Date.now();
  const access = slackApply(params.confirmRemovals === true);
  const delivered = slackSettleMessages();
  return { syncedAt: slackIso(), members: slackMembers.filter((member) => !member.deleted).length, linked: 0, access, invited: slackAutoInvite(), messages: { ...delivered, welcomed: 0, farewells: 0 } };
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

/** Unlinking takes back what the portal added to the account at the next sync (unless the same person's other application is linked to it). */
function slackUnlink(params) {
  const intern = findIntern(params.applicationId);
  if (!intern.slackId) throw new MockError("CONFLICT", "This intern has no linked Slack account.");
  const slackId = intern.slackId;
  const stillLinked = slackInterns.some((row) => row !== intern && row.slackId === slackId);
  const removals = stillLinked ? 0 : [...slackGrants.entries()].filter(([key, grant]) => key.endsWith(`#${slackId}`) && grant.status === "added").length;
  Object.assign(intern, { slackId: null, linkedBy: null, linkedOn: null, keep: false });
  return { unlinked: true, applicationId: intern.applicationId, removals };
}

/** Finished interns still active in Slack and not kept on purpose. */
function slackDeactivateProblems() {
  const count = slackInterns.filter((intern) => { const member = slackMember(intern.slackId); return !intern.eligible && member && !member.deleted && !intern.keep; }).length;
  if (!slackOn || !count) return [];
  return [{ code: "deactivate_needed", message: `${count} ${count === 1 ? "intern has" : "interns have"} finished but ${count === 1 ? "is" : "are"} still active in Slack. Deactivate them in Slack admin (the Pro plan doesn't let the portal do it), or mark them "Kept on purpose".` }];
}

function slackKeep(params) {
  const intern = slackInterns.find((row) => row.applicationId === params.applicationId);
  if (!intern || !intern.slackId) throw new MockError("CONFLICT", "This intern has no linked Slack account.");
  intern.keep = params.keep !== false;
  return { applicationId: intern.applicationId, kept: intern.keep };
}

function slackIgnore(params) {
  const slackUserId = String(params.slackUserId || "");
  if (!/^[UW][A-Z0-9]{2,}$/.test(slackUserId)) throw new MockError("INVALID_REQUEST", "Choose a Slack member.");
  const ignored = params.ignored !== false;
  if (ignored) slackIgnored.add(slackUserId);
  else slackIgnored.delete(slackUserId);
  return { slackUserId, ignored };
}

// ---- Slack invites: the workspace invite link and invite emails (slack-access.ts, phase 3) ----

const INVITE_LINK = /^https:\/\/join\.slack\.com\/t\/[A-Za-z0-9-]+\/shared_invite\/[A-Za-z0-9_~.-]+\/?$/;
const MOCK_INVITE_LINK = "https://join.slack.com/t/olentra/shared_invite/zt-2mockpreview-Q1w2E3r4T5y6U7i8O9p0";
const LINK_WARNING_DAYS = 5;
const MAX_INVITES = 50;
const INVITE_REPEAT_MS = 10 * MINUTE;
/** The service counts invite-link days in India time. */
const indiaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
let slackEmailOn = true;
/** The saved invite settings (the link is made up and opens nothing). */
const slackSettings = { inviteLink: MOCK_INVITE_LINK, expiresOn: addDays(indiaToday(), 18), autoInvite: false, updatedOn: ago(12 * DAY_MINUTES), updatedByName: "Preview Admin" };
/** Invite emails queued, by application ID: Farhan was emailed twice by hand, Divya once automatically. */
const slackInvites = new Map([
  ["APP-MOCK-0108", { sentAt: Date.now() - 3 * DAY, count: 2, auto: false }],
  ["APP-MOCK-0107", { sentAt: Date.now() - 26 * 60 * MINUTE, count: 1, auto: true }],
]);

/** __mock?link=valid|expiring|expired|missing */
function setSlackLink(state) {
  if (state === "missing") Object.assign(slackSettings, { inviteLink: "", expiresOn: "", autoInvite: false });
  else if (["valid", "expiring", "expired"].includes(state)) Object.assign(slackSettings, { inviteLink: MOCK_INVITE_LINK, expiresOn: addDays(indiaToday(), state === "expired" ? -2 : state === "expiring" ? 3 : 18) });
}
/** The link works through its expiry date. */
function slackLinkState() {
  if (!slackSettings.inviteLink || !slackSettings.expiresOn) return "missing";
  const left = daysBetween(indiaToday(), slackSettings.expiresOn);
  return left < 0 ? "expired" : left < LINK_WARNING_DAYS ? "expiring" : "valid";
}
const slackLinkUsable = () => ["valid", "expiring"].includes(slackLinkState());
function slackInviteView() {
  return {
    inviteLink: slackSettings.inviteLink || null, expiresOn: slackSettings.expiresOn || null, autoInvite: slackSettings.autoInvite, status: slackLinkState(),
    daysLeft: slackSettings.expiresOn ? daysBetween(indiaToday(), slackSettings.expiresOn) : null, updatedOn: slackSettings.updatedOn, updatedByName: slackSettings.updatedByName,
  };
}
/** Should be in Slack, aren't, and were never emailed the invite. */
const slackNotInvited = () => slackInterns.filter((intern) => intern.eligible && intern.email && !slackMember(intern.slackId) && !slackInvites.has(intern.applicationId));
const slackOverviewInvite = () => ({ ...slackInviteView(), notInvited: slackNotInvited().length, emailEnabled: slackEmailOn });

function slackInviteProblems() {
  const state = slackLinkState();
  if (state === "expired") return [{ code: "invite_link_expired", message: `The Slack invite link stopped working after ${slackSettings.expiresOn}. Create a new one in Slack (Invite people → Copy invite link) and paste it under Invite link; invite emails wait until then.` }];
  if (state === "expiring") return [{ code: "invite_link_expiring", message: `The Slack invite link stops working after ${slackSettings.expiresOn}. Create a new one in Slack and paste it under Invite link.` }];
  return [];
}

/** Checks and saves like the service, with the same messages. The audit never holds the link. */
function slackSaveSettings(params) {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const inviteLink = text(params.inviteLink), expiresOn = text(params.expiresOn), autoInvite = params.autoInvite === true;
  if (inviteLink && !INVITE_LINK.test(inviteLink)) throw new MockError("INVALID_REQUEST", "Paste the invite link from Slack. It starts with https://join.slack.com/t/ and contains /shared_invite/.");
  if (inviteLink) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || Number.isNaN(Date.parse(`${expiresOn}T00:00:00Z`))) throw new MockError("INVALID_REQUEST", "Enter the date the invite link stops working. Slack shows it when you create the link (30 days unless you changed it).");
    const left = daysBetween(indiaToday(), expiresOn);
    if (left < 0) throw new MockError("INVALID_REQUEST", "That date has already passed. Create a new invite link in Slack and paste it here.");
    if (left > 400) throw new MockError("INVALID_REQUEST", "Choose a date within the next year.");
  }
  if (autoInvite && !inviteLink) throw new MockError("INVALID_REQUEST", "Add an invite link before turning on automatic invites.");
  Object.assign(slackSettings, { inviteLink, expiresOn: inviteLink ? expiresOn : "", autoInvite, updatedOn: new Date().toISOString(), updatedByName: ADMIN.name });
  return slackInviteView();
}

function slackQueueInvite(intern, auto) {
  const last = slackInvites.get(intern.applicationId);
  slackInvites.set(intern.applicationId, { sentAt: Date.now(), count: (last?.count || 0) + 1, auto });
}

/** Emails the invite link to chosen interns who should be in Slack and aren't yet (nothing is really sent). */
function slackSendInvites(params) {
  if (!slackEmailOn) throw new MockError("SERVICE_UNAVAILABLE", "This server can't send email.");
  const state = slackLinkState();
  if (!slackLinkUsable()) throw new MockError("CONFLICT", state === "missing" ? "Add the workspace invite link under Invite link on the Setup tab first." : "The invite link has expired. Create a new one in Slack and paste it on the Setup tab.");
  const ids = [...new Set((Array.isArray(params.applicationIds) ? params.applicationIds : []).map((value) => (typeof value === "string" ? value.trim() : "")).filter(Boolean))];
  if (!ids.length) throw new MockError("INVALID_REQUEST", "Choose who to invite to Slack.");
  if (ids.length > MAX_INVITES) throw new MockError("INVALID_REQUEST", `Invite at most ${MAX_INVITES} people at a time.`);
  const skipped = [];
  let queued = 0;
  for (const applicationId of ids) {
    const intern = slackInterns.find((row) => row.applicationId === applicationId), last = slackInvites.get(applicationId);
    const reason = !intern ? "not_found"
      : !intern.eligible ? "not_interning"
      : slackMember(intern.slackId) ? "in_slack"
      : !intern.email ? "no_email"
      : last && Date.now() - last.sentAt < INVITE_REPEAT_MS ? "just_sent"
      : null;
    if (reason) { skipped.push({ applicationId, reason }); continue; }
    slackQueueInvite(intern, false);
    queued++;
  }
  return { queued, skipped };
}

/** With automatic invites on, emails everyone waiting once (real accounts only; at most 50 a run). */
function slackAutoInvite() {
  if (!slackEmailOn || !slackSettings.autoInvite || !slackLinkUsable()) return 0;
  const due = slackNotInvited();
  for (const intern of due.slice(0, MAX_INVITES)) slackQueueInvite(intern, true);
  return Math.min(due.length, MAX_INVITES);
}

// ---- Messages from the Slack app (slack-messages.ts, phase 4) ----

const MESSAGE_MAX = 3000;
const MESSAGE_MAX_RECIPIENTS = 200;
const MESSAGE_PLACEHOLDERS = ["firstName", "fullName", "channels"];
const DEFAULT_WELCOME = "Welcome to Olentra on Slack, {firstName}! You've been added to {channels}. Say hello there, and ask your mentor if you get stuck.";
const DEFAULT_FAREWELL = "Thank you for interning with Olentra, {firstName}. Your internship has ended, so you'll be taken out of the intern channels soon. We wish you all the best!";
/** Lakshmi's messages always fail, so the failed state can be seen. */
const FAILING_USER = "U07LAKS009";
const slackMessageSettings = {
  welcome: { enabled: true, text: DEFAULT_WELCOME, since: ago(5 * DAY_MINUTES) },
  farewell: { enabled: false, text: DEFAULT_FAREWELL, since: null },
};
const recipient = (applicationId, status, extra = {}) => {
  const intern = slackInterns.find((row) => row.applicationId === applicationId);
  return { applicationId, name: intern?.name || "", slackUserId: intern?.slackId || null, status, reason: null, error: null, ...extra };
};
/** Sent messages, newest last. */
const slackMessageRows = [
  {
    id: "SLM-MOCK-01", kind: "dm", text: "Hi {firstName}, the Friday demo moves to 4 pm this week. Bring one thing you shipped!", channelId: null, channelName: null, status: "done", error: null,
    createdOn: Date.now() - 2 * DAY, createdByName: "Preview Admin", doneOn: Date.now() - 2 * DAY + 9000,
    recipients: [
      recipient("APP-MOCK-0101", "sent"), recipient("APP-MOCK-0102", "sent"), recipient("APP-MOCK-0103", "sent"),
      recipient("APP-MOCK-0105", "failed", { error: "Slack didn't accept the message after 3 tries (ratelimited). Try sending it again later." }),
      recipient("APP-MOCK-0112", "skipped", { reason: "not_in_slack" }),
    ],
  },
  { id: "SLM-MOCK-02", kind: "channel", text: "Reminder: timesheets for November are due on Monday.", channelId: "C07INTERNS", channelName: "interns", status: "done", error: null, createdOn: Date.now() - DAY, createdByName: "Preview Admin", doneOn: Date.now() - DAY + 2000, recipients: [] },
];
let slackMessageSeq = 2;

/** Checks a text like the service, with the same messages. */
function slackMessageText(value, label) {
  const content = typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
  if (!content) throw new MockError("INVALID_REQUEST", `Write the ${label}.`);
  if (content.length > MESSAGE_MAX) throw new MockError("INVALID_REQUEST", `Keep the ${label} under ${MESSAGE_MAX} characters.`);
  const unknown = [...content.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).filter((name) => !MESSAGE_PLACEHOLDERS.includes(name));
  if (unknown.length) throw new MockError("INVALID_REQUEST", `{${unknown[0]}} isn't available. Use {firstName}, {fullName} or {channels}.`);
  return content;
}

const iso = (value) => (value ? new Date(value).toISOString() : null);
function slackMessageView(row, full) {
  const counts = { sent: 0, failed: 0, pending: 0, skipped: 0 };
  for (const entry of row.recipients) counts[entry.status]++;
  return {
    id: row.id, kind: row.kind, text: row.text, channel: row.kind === "channel" ? `#${row.channelName}` : null, status: row.status, error: row.error,
    createdOn: iso(row.createdOn), createdByName: row.createdByName, doneOn: iso(row.doneOn),
    counts: row.kind === "channel" ? { sent: row.status === "done" && !row.error ? 1 : 0, failed: row.error ? 1 : 0, pending: row.status === "sending" ? 1 : 0, skipped: 0 } : counts,
    ...(full ? { recipients: row.recipients.map(({ applicationId, name, status, reason, error }) => ({ applicationId, name, status, reason, error })) } : {}),
  };
}

/** Plays the part of the sync's delivery: a post 2.5 s after it was sent, people one by one from 1.5 s. */
function slackSettleMessages() {
  const result = { sent: 0, failed: 0 };
  for (const row of slackMessageRows) {
    if (row.status !== "sending") continue;
    const elapsed = Date.now() - row.createdOn;
    if (row.kind === "channel") {
      if (elapsed > 2500) { Object.assign(row, { status: "done", doneOn: Date.now() }); result.sent++; }
      continue;
    }
    let index = 0;
    for (const entry of row.recipients) {
      if (entry.status !== "pending") continue;
      if (elapsed < 1500 + index++ * 700) break;
      if (entry.slackUserId === FAILING_USER) { Object.assign(entry, { status: "failed", error: "Slack didn't accept the message after 3 tries (ratelimited). Try sending it again later." }); result.failed++; }
      else { entry.status = "sent"; result.sent++; }
    }
    if (!row.recipients.some((entry) => entry.status === "pending")) Object.assign(row, { status: "done", doneOn: Date.now() });
  }
  return result;
}

const slackMessageSettingsView = () => ({
  welcome: { ...slackMessageSettings.welcome }, farewell: { ...slackMessageSettings.farewell }, placeholders: [...MESSAGE_PLACEHOLDERS],
});
function slackMessagesOverview() {
  slackSettleMessages();
  return { ...slackMessageSettingsView(), recent: [...slackMessageRows].reverse().slice(0, 20).map((row) => slackMessageView(row, false)) };
}

/** Switching one on starts from now: only people linked (or finishing) afterwards get it. */
function slackSaveMessageSettings(params) {
  const next = {};
  for (const [key, label] of [["welcome", "welcome message"], ["farewell", "farewell message"]]) {
    const input = params[key] && typeof params[key] === "object" ? params[key] : {};
    const current = slackMessageSettings[key], enabled = input.enabled === true;
    next[key] = { enabled, text: input.text === undefined ? current.text : slackMessageText(input.text, label), since: enabled ? (current.enabled && current.since ? current.since : new Date().toISOString()) : null };
  }
  Object.assign(slackMessageSettings, next);
  return slackMessageSettingsView();
}

function slackSendMessage(params) {
  const text = slackMessageText(params.text, "message");
  const id = `SLM-MOCK-${String(++slackMessageSeq).padStart(2, "0")}`;
  const channelId = typeof params.channelId === "string" ? params.channelId.trim() : "";
  if (channelId) {
    if (/\{(firstName|fullName|channels)\}/.test(text)) throw new MockError("INVALID_REQUEST", "{firstName}, {fullName} and {channels} only work in messages to people, not in a channel post.");
    const channel = slackChannels.find((entry) => entry.id === channelId);
    if (!channel || channel.isArchived) throw new MockError("INVALID_REQUEST", "Choose a channel from the list.");
    if (channel.isPrivate && !channel.botIsMember) throw new MockError("CONFLICT", `Invite @Olentra Portal to #${channel.name} in Slack first.`);
    const row = { id, kind: "channel", text, channelId, channelName: channel.name, status: "sending", error: null, createdOn: Date.now(), createdByName: ADMIN.name, doneOn: null, recipients: [] };
    slackMessageRows.push(row);
    return slackMessageView(row, true);
  }
  const ids = [...new Set((Array.isArray(params.applicationIds) ? params.applicationIds : []).map((value) => (typeof value === "string" ? value.trim() : "")).filter(Boolean))];
  if (!ids.length) throw new MockError("INVALID_REQUEST", "Choose who to message, or a channel.");
  if (ids.length > MESSAGE_MAX_RECIPIENTS) throw new MockError("INVALID_REQUEST", `Message at most ${MESSAGE_MAX_RECIPIENTS} people at a time.`);
  const seen = new Set();
  const recipients = ids.map((applicationId) => {
    const intern = slackInterns.find((row) => row.applicationId === applicationId);
    if (!intern) return { applicationId, name: "", slackUserId: null, status: "skipped", reason: "not_found", error: null };
    const member = slackMember(intern.slackId);
    if (!member || member.deleted) return { applicationId, name: intern.name, slackUserId: null, status: "skipped", reason: "not_in_slack", error: null };
    if (seen.has(member.id)) return { applicationId, name: intern.name, slackUserId: member.id, status: "skipped", reason: "duplicate", error: null };
    seen.add(member.id);
    return { applicationId, name: intern.name, slackUserId: member.id, status: "pending", reason: null, error: null };
  });
  if (!seen.size) throw new MockError("CONFLICT", "None of them are in Slack yet.");
  const row = { id, kind: "dm", text, channelId: null, channelName: null, status: "sending", error: null, createdOn: Date.now(), createdByName: ADMIN.name, doneOn: null, recipients };
  slackMessageRows.push(row);
  return slackMessageView(row, true);
}

function slackMessageStatus(params) {
  slackSettleMessages();
  const row = slackMessageRows.find((entry) => entry.id === params.id);
  if (!row) throw new MockError("NOT_FOUND", "This message couldn't be found (messages are kept 90 days).");
  return slackMessageView(row, true);
}

// ---- Slack channels, user groups and access rules ----
// The same rules as the service (slack-channels.ts): what each intern should have comes from the
// enabled rules that match them plus per-intern additions and exclusions; `slackGrants` says where
// each person stands. Grant statuses: pending, added, preexisting, left, error (removed ones are dropped).

const SLACK_SCHEDULES = [{ id: "full_time", label: "Full-time" }, { id: "part_time", label: "Part-time" }];
const SLACK_RULE_LIMIT = 50;
const CHANNEL_ID = /^[CG][A-Z0-9]{2,}$/;
const GROUP_ID = /^S[A-Z0-9]{2,}$/;
let slackGroupsAvailable = true;
/** Setup → Batch channels: the switch, "Slack starts with batch", and each batch's three channels. */
let slackSwitchPending = false;
let slackWorkspaceName = "Olentra Technologies";
const slackBatchSettings = { autoCreate: true, fromBatch: "Batch 2" };
const slackBatchKinds = [["fulltime", "announcements-fulltime", true], ["parttime", "announcements-parttime", true], ["help", "help", false]];
const slackBatchSlug = (batch) => batch.toLowerCase().replace(/[^a-z0-9]+/g, "");
const slackBatchChannels = (batch) => slackBatchKinds.map(([kind, suffix, isPrivate]) => ({ kind, name: `#${slackBatchSlug(batch)}-${suffix}`, isPrivate, exists: true }));
const slackBatchRows = new Map([
  ["Batch 2", { status: "ready", error: null }],
  ["Batch 3", { status: "needs_attention", error: "There's already a channel called #batch3-announcements-fulltime that the app can't see. In Slack, run /invite @Olentra Portal in it, then press Try again." }],
]);
function slackBatches() {
  const names = [...new Set([...staffRequests["program.batches"]().batches.map((row) => row.name), ...slackBatchRows.keys()])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const outside = (batch) => Boolean(slackBatchSettings.fromBatch) && batch.localeCompare(slackBatchSettings.fromBatch, undefined, { numeric: true, sensitivity: "base" }) < 0;
  return {
    enabled: slackOn, autoCreate: slackBatchSettings.autoCreate, fromBatch: slackBatchSettings.fromBatch || null,
    batches: names.map((batch) => {
      const row = slackBatchRows.get(batch);
      return { batch, status: row?.status || "none", error: row?.error || null, channels: row && row.status !== "needs_attention" ? slackBatchChannels(batch) : [], requestedBy: row ? "Mock Admin" : null, requestedOn: null, readyOn: null, outside: outside(batch) };
    }),
    pattern: slackBatchKinds.map(([kind, suffix, isPrivate]) => ({ kind, name: `batchN-${suffix}`, isPrivate })),
  };
}
function slackCreateBatchChannels(params) {
  if (!slackOn) throw new MockError("SERVICE_UNAVAILABLE", SLACK_OFF);
  const batch = String(params.batch || "");
  if (!slackBatches().batches.some((row) => row.batch === batch)) throw new MockError("INVALID_REQUEST", "Choose an existing batch.");
  slackBatchRows.set(batch, { status: "pending", error: null });
  // The real sync finishes within a couple of minutes; the preview takes a few seconds.
  setTimeout(() => slackBatchRows.set(batch, { status: "ready", error: null }), 4000).unref?.();
  return slackBatches();
}
function slackSaveBatchSettings(params) {
  if (params.autoCreate !== undefined) slackBatchSettings.autoCreate = params.autoCreate === true;
  if (params.fromBatch !== undefined) slackBatchSettings.fromBatch = String(params.fromBatch || "");
  return slackBatches();
}
function slackSwitchWorkspace(params) {
  if (!slackSwitchPending) throw new MockError("CONFLICT", "The portal is already connected to this workspace.");
  if (String(params.confirm || "").trim().toLowerCase() !== "olentra interns") throw new MockError("INVALID_REQUEST", "Type the new workspace's name, Olentra Interns, to confirm.");
  slackSwitchPending = false;
  slackWorkspaceName = "Olentra Interns";
  slackBatchRows.clear();
  for (const rule of slackRules) rule.enabled = false;
  return { switched: true, workspace: { id: "T07INTERNS", name: "Olentra Interns" }, unlinked: slackInterns.filter((intern) => intern.slackId).length, rulesSwitchedOff: slackRules.length };
}
let slackTargetsSyncedAt = Date.now() - 4 * MINUTE;
/** A wave of removals waiting for an admin (0: none), and what a confirmed wave left for the next sync. */
let slackRemovalsPaused = 34;
let slackRemovalsLeft = 0;
let slackSeq = 0;

/** Channels as the service keeps them; #eng-standups is private and the app isn't in it yet. */
const slackChannels = [
  { id: "C07GENERAL", name: "general", isPrivate: false, isArchived: false, isGeneral: true, botIsMember: true, memberCount: 48 },
  { id: "C07INTERNS", name: "interns", isPrivate: false, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 31 },
  { id: "C07HELPDSK", name: "help-desk", isPrivate: false, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 22 },
  { id: "C07ENGINRS", name: "engineering", isPrivate: false, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 14 },
  { id: "C07DESIGNS", name: "design", isPrivate: false, isArchived: false, isGeneral: false, botIsMember: false, memberCount: 6 },
  { id: "C07ALUMNI0", name: "alumni", isPrivate: false, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 9 },
  { id: "G07MENTORS", name: "mentors", isPrivate: true, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 5 },
  { id: "G07STANDUP", name: "eng-standups", isPrivate: true, isArchived: false, isGeneral: false, botIsMember: false, memberCount: 7 },
  { id: "C07BATCH25", name: "batch-1-2025", isPrivate: false, isArchived: true, isGeneral: false, botIsMember: true, memberCount: 12 },
];
const slackUserGroups = [
  { id: "S07INTERNS", handle: "interns", name: "All interns", description: "Everyone interning at Olentra right now", userIds: ["U07ASHA001", "U07KEER002", "U07ANJN003", "U07LAKS009", "U07STAF013"], disabled: false },
  { id: "S07ENGINRS", handle: "engineers", name: "Engineering interns", description: "", userIds: ["U07ASHA001", "U07LAKS009", "U07STAF014"], disabled: false },
];
/** Rules; `test` ones belong to Test mode. Role ids come from allRoles. */
const slackRules = [
  { id: "SLR-MOCK-01", name: "Every intern", audience: { programIds: [], schedules: [], batches: [] }, channelIds: ["C07INTERNS", "C07HELPDSK"], userGroupIds: ["S07INTERNS"], keepAfterEnd: false, enabled: true, test: false, updatedOn: ago(3 * DAY_MINUTES), updatedByName: "Preview Admin" },
  { id: "SLR-MOCK-02", name: "Full-time software engineers", audience: { programIds: [allRoles[0].id], schedules: ["full_time"], batches: [] }, channelIds: ["C07ENGINRS", "G07STANDUP"], userGroupIds: ["S07ENGINRS"], keepAfterEnd: false, enabled: true, test: false, updatedOn: ago(26 * 60), updatedByName: "Preview Admin" },
];
/** Per-intern additions ("add") and exclusions ("remove"), keyed "<applicationId>#<kind>:<targetId>". */
const slackOverrides = new Map([
  ["APP-MOCK-0101#channel:C07DESIGNS", { applicationId: "APP-MOCK-0101", kind: "channel", targetId: "C07DESIGNS", mode: "add" }],
  ["APP-MOCK-0105#channel:G07MENTORS", { applicationId: "APP-MOCK-0105", kind: "channel", targetId: "G07MENTORS", mode: "add" }],
  ["APP-MOCK-0102#channel:C07HELPDSK", { applicationId: "APP-MOCK-0102", kind: "channel", targetId: "C07HELPDSK", mode: "remove" }],
  ["APP-MOCK-0103#usergroup:S07ENGINRS", { applicationId: "APP-MOCK-0103", kind: "usergroup", targetId: "S07ENGINRS", mode: "remove" }],
]);
const STANDUP_PROBLEM = "Invite @Olentra Portal to #eng-standups in Slack so it can add people there.";
/** Where each person stands, keyed "<kind>:<targetId>#<slackUserId>": a mix of every status. */
const slackGrants = new Map(Object.entries({
  // Asha: in most, left #help-desk, @engineers still to add, #eng-standups blocked; #design by hand.
  "channel:C07INTERNS#U07ASHA001": { status: "added" }, "channel:C07HELPDSK#U07ASHA001": { status: "left" }, "usergroup:S07INTERNS#U07ASHA001": { status: "added" },
  "channel:C07ENGINRS#U07ASHA001": { status: "added" }, "channel:G07STANDUP#U07ASHA001": { status: "error", lastError: STANDUP_PROBLEM }, "usergroup:S07ENGINRS#U07ASHA001": { status: "pending" },
  "channel:C07DESIGNS#U07ASHA001": { status: "added" },
  // Keerthana: an admin took her out of #help-desk, which the portal had added.
  "channel:C07INTERNS#U07KEER002": { status: "added" }, "channel:C07HELPDSK#U07KEER002": { status: "added" }, "usergroup:S07INTERNS#U07KEER002": { status: "added" },
  // Anjan: was in #interns already; taken out of @engineers before he was added.
  "channel:C07INTERNS#U07ANJN003": { status: "preexisting" }, "channel:C07HELPDSK#U07ANJN003": { status: "added" }, "usergroup:S07INTERNS#U07ANJN003": { status: "added" },
  "channel:C07ENGINRS#U07ANJN003": { status: "added" }, "channel:G07STANDUP#U07ANJN003": { status: "error", lastError: STANDUP_PROBLEM },
  // Ishika joined Slack two days ago: everything is still to add.
  "channel:C07INTERNS#U07ISHK004": { status: "pending" }, "channel:C07HELPDSK#U07ISHK004": { status: "pending" }, "usergroup:S07INTERNS#U07ISHK004": { status: "pending" },
  // Lakshmi: in everything but the blocked channel; #mentors by hand.
  "channel:C07INTERNS#U07LAKS009": { status: "added" }, "channel:C07HELPDSK#U07LAKS009": { status: "added" }, "usergroup:S07INTERNS#U07LAKS009": { status: "added" },
  "channel:C07ENGINRS#U07LAKS009": { status: "added" }, "usergroup:S07ENGINRS#U07LAKS009": { status: "added" }, "channel:G07STANDUP#U07LAKS009": { status: "error", lastError: STANDUP_PROBLEM },
  "channel:G07MENTORS#U07LAKS009": { status: "added" },
  // Meera and Rajesh have finished: what the portal added is on its way out.
  "channel:C07INTERNS#U07MEER005": { status: "added" }, "channel:C07ALUMNI0#U07MEER005": { status: "preexisting" },
  "channel:C07INTERNS#U07RAJE006": { status: "added" }, "channel:C07HELPDSK#U07RAJE006": { status: "left" },
}));

const programIdOf = (intern) => allRoles[intern.role]?.id || allRoles[0].id;
const uniqueStrings = (value, max) => [...new Set((Array.isArray(value) ? value : []).map((entry) => (typeof entry === "string" ? entry.trim() : "")).filter(Boolean))].slice(0, max);
const targetsOf = (rule, kind) => (kind === "channel" ? rule.channelIds : rule.userGroupIds);

function slackTargetName(kind, targetId) {
  if (kind === "channel") { const channel = slackChannels.find((entry) => entry.id === targetId); return channel ? `#${channel.name}` : targetId; }
  const group = slackUserGroups.find((entry) => entry.id === targetId);
  return group ? `@${group.handle}` : targetId;
}

/** Why the app can't add people to a channel or group (null when it can), worded like the service. */
function slackTargetProblem(kind, targetId) {
  if (kind === "channel") {
    const channel = slackChannels.find((entry) => entry.id === targetId);
    if (!channel) return "The app can't see this channel any more: it was deleted, or it's private and @Olentra Portal was removed from it. Invite the app to it in Slack.";
    if (channel.isArchived) return `#${channel.name} is archived.`;
    if (channel.isPrivate && !channel.botIsMember) return `Invite @Olentra Portal to #${channel.name} in Slack so it can add people there.`;
    return null;
  }
  if (!slackGroupsAvailable) return "User groups need a paid Slack plan.";
  const group = slackUserGroups.find((entry) => entry.id === targetId);
  if (!group) return "This user group no longer exists in Slack.";
  if (group.disabled) return `@${group.handle} is turned off in Slack.`;
  return null;
}

const audienceMatches = (rule, intern) => (!rule.audience.programIds.length || rule.audience.programIds.includes(programIdOf(intern)))
  && (!rule.audience.schedules.length || rule.audience.schedules.includes(intern.scheduleId))
  && (!rule.audience.batches.length || rule.audience.batches.includes(intern.batch));
/** The preview's interns are all real, so Test mode rules never apply to them. */
const slackRulesFor = (intern) => slackRules.filter((rule) => rule.enabled && !rule.test && audienceMatches(rule, intern) && (intern.eligible || rule.keepAfterEnd));

/** What one intern should have, and why; a deactivated or unlinked account gets nothing. */
function slackWanted(intern) {
  const wanted = new Map(), excluded = new Set();
  const member = slackMember(intern.slackId);
  if (!member || member.deleted) return { wanted, excluded };
  const add = (kind, targetId, reason) => {
    const key = `${kind}:${targetId}`;
    const entry = wanted.get(key) || { kind, targetId, reasons: [] };
    entry.reasons.push(reason);
    wanted.set(key, entry);
  };
  for (const rule of slackRulesFor(intern)) {
    for (const targetId of rule.channelIds) add("channel", targetId, `rule:${rule.id}`);
    for (const targetId of rule.userGroupIds) add("usergroup", targetId, `rule:${rule.id}`);
  }
  for (const override of slackOverrides.values()) {
    if (override.applicationId !== intern.applicationId) continue;
    if (override.mode === "add" && intern.eligible) add(override.kind, override.targetId, "manual");
    if (override.mode === "remove") { wanted.delete(`${override.kind}:${override.targetId}`); excluded.add(`${override.kind}:${override.targetId}`); }
  }
  return { wanted, excluded };
}

/** `slack.list`'s per-intern summary: how many they should be in, are in, wait for, and failed. */
function slackAccessSummary(intern) {
  const member = slackMember(intern.slackId);
  if (!member) return null;
  const summary = { wanted: 0, done: 0, waiting: 0, problems: 0 };
  for (const want of slackWanted(intern).wanted.values()) {
    summary.wanted++;
    const status = slackGrants.get(`${want.kind}:${want.targetId}#${member.id}`)?.status;
    if (status === "added" || status === "preexisting") summary.done++;
    else if (status === "error") summary.problems++;
    else if (status !== "left") summary.waiting++;
  }
  return summary;
}

function slackAccessProblems() {
  const problems = [];
  if (slackRemovalsPaused) problems.push({ code: "removals_paused", message: `Removals are paused: ${slackRemovalsPaused} people would be taken out of channels or groups at once. Check the access rules, then press "Apply removals".` });
  const broken = slackRules.filter((rule) => rule.enabled && [...rule.channelIds.map((id) => slackTargetProblem("channel", id)), ...rule.userGroupIds.map((id) => slackTargetProblem("usergroup", id))].some(Boolean));
  if (broken.length) problems.push({ code: "rule_targets", message: `${broken.length === 1 ? `The rule "${broken[0].name}" has` : `${broken.length} rules have`} a channel or group the app can't use. Open Access rules to see why.` });
  const errors = [...slackGrants.values()].filter((grant) => grant.status === "error").length;
  if (errors) problems.push({ code: "access_errors", message: `${errors} ${errors === 1 ? "addition" : "additions"} to channels or groups failed. The Interns tab shows who and why.` });
  return problems;
}

/** What Sync now does to channels and groups: adds what's waiting, retries failures, removes what nobody wants. */
function slackApply(confirmRemovals) {
  const result = { added: 0, removed: 0, errors: 0, waiting: 0, removalsWaiting: 0, paused: 0 };
  const desired = new Map();
  for (const intern of slackInterns) {
    const member = slackMember(intern.slackId);
    if (!member || member.deleted) continue;
    for (const want of slackWanted(intern).wanted.values()) desired.set(`${want.kind}:${want.targetId}#${member.id}`, want);
  }
  const due = [...slackGrants.entries()].filter(([key, grant]) => grant.status === "added" && !desired.has(key)).map(([key]) => key);
  if (slackRemovalsPaused && !confirmRemovals) result.paused = slackRemovalsPaused;
  else {
    for (const key of due) slackGrants.delete(key);
    if (slackRemovalsPaused) {
      // One approval covers the whole wave: 20 now, the rest 20 a run at the next syncs.
      result.removed = Math.min(20, slackRemovalsPaused);
      slackRemovalsLeft = slackRemovalsPaused - result.removed;
      slackRemovalsPaused = 0;
    } else {
      const batch = Math.min(20, slackRemovalsLeft);
      result.removed = due.length + batch;
      slackRemovalsLeft -= batch;
    }
    result.removalsWaiting = slackRemovalsLeft;
  }
  for (const [key, want] of desired) {
    const grant = slackGrants.get(key);
    if (grant && grant.status !== "pending" && grant.status !== "error") continue; // added, already there, or left by themselves
    const problem = slackTargetProblem(want.kind, want.targetId);
    if (problem) { slackGrants.set(key, { status: "error", lastError: problem }); result.errors++; continue; }
    slackGrants.set(key, { status: "added" });
    result.added++;
  }
  return result;
}

function slackTargets(params) {
  if (params.refresh === true && slackOn) slackTargetsSyncedAt = Date.now();
  const usedBy = (kind, id) => slackRules.filter((rule) => targetsOf(rule, kind).includes(id)).map((rule) => rule.name);
  return {
    channels: slackChannels.filter((channel) => !channel.isArchived).sort((a, b) => a.name.localeCompare(b.name)).map((channel) => ({ ...channel, usedBy: usedBy("channel", channel.id) })),
    userGroups: slackGroupsAvailable ? slackUserGroups.filter((group) => !group.disabled).sort((a, b) => a.handle.localeCompare(b.handle))
      .map((group) => ({ id: group.id, handle: group.handle, name: group.name, description: group.description, members: group.userIds.length, usedBy: usedBy("usergroup", group.id) })) : [],
    userGroupsAvailable: slackGroupsAvailable,
    syncedAt: new Date(slackTargetsSyncedAt).toISOString(),
    error: null,
  };
}

function slackRuleView(rule) {
  const matching = rule.test ? [] : slackInterns.filter((intern) => intern.eligible && audienceMatches(rule, intern));
  return {
    id: rule.id, name: rule.name, audience: rule.audience, keepAfterEnd: rule.keepAfterEnd, enabled: rule.enabled,
    channels: rule.channelIds.map((id) => ({ id, name: slackTargetName("channel", id), problem: slackTargetProblem("channel", id) })),
    userGroups: rule.userGroupIds.map((id) => ({ id, name: slackTargetName("usergroup", id), problem: slackTargetProblem("usergroup", id) })),
    matches: matching.length, inSlack: matching.filter((intern) => { const member = slackMember(intern.slackId); return member && !member.deleted; }).length,
    updatedOn: rule.updatedOn, updatedByName: rule.updatedByName,
  };
}

function slackRulesList(params) {
  const test = params.testMode === true;
  return {
    rules: slackRules.filter((rule) => rule.test === test).map(slackRuleView),
    options: {
      programs: allRoles.map((role) => ({ id: role.id, name: role.content.name })),
      schedules: SLACK_SCHEDULES,
      batches: [...new Set(slackInterns.map((intern) => intern.batch).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    },
    userGroupsAvailable: slackGroupsAvailable,
    limit: SLACK_RULE_LIMIT,
  };
}

/** Checks a rule like the service does, with the same messages. */
function slackRuleFields(params) {
  const name = typeof params.name === "string" ? params.name.trim().slice(0, 80) : "";
  if (!name) throw new MockError("INVALID_REQUEST", "Give the rule a name.");
  const audience = params.audience && typeof params.audience === "object" ? params.audience : {};
  const programIds = uniqueStrings(audience.programIds, 50), batches = uniqueStrings(audience.batches, 50).map((batch) => batch.slice(0, 60)), schedules = uniqueStrings(audience.schedules, 2);
  if (schedules.some((schedule) => !SLACK_SCHEDULES.some((entry) => entry.id === schedule))) throw new MockError("INVALID_REQUEST", "Choose full-time, part-time or both.");
  if (programIds.some((programId) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(programId))) throw new MockError("INVALID_REQUEST", "Choose roles from the list.");
  const channelIds = uniqueStrings(params.channelIds, 21), userGroupIds = uniqueStrings(params.userGroupIds, 21);
  if (channelIds.length > 20 || userGroupIds.length > 20) throw new MockError("INVALID_REQUEST", "A rule can have at most 20 channels and 20 user groups.");
  if (!channelIds.length && !userGroupIds.length) throw new MockError("INVALID_REQUEST", "Choose at least one channel or user group.");
  for (const channelId of channelIds) {
    const channel = slackChannels.find((entry) => entry.id === channelId);
    if (!CHANNEL_ID.test(channelId) || !channel) throw new MockError("INVALID_REQUEST", "Choose channels from the list. If one is missing, press Refresh, or invite @Olentra Portal to it if it's private.");
    if (channel.isGeneral) throw new MockError("INVALID_REQUEST", `Everyone is already in #${channel.name}, so it can't be part of a rule.`);
  }
  if (userGroupIds.length && !slackGroupsAvailable) throw new MockError("INVALID_REQUEST", "User groups need a paid Slack plan.");
  for (const groupId of userGroupIds) {
    if (!GROUP_ID.test(groupId) || !slackUserGroups.some((entry) => entry.id === groupId)) throw new MockError("INVALID_REQUEST", "Choose user groups from the list. If one is missing, press Refresh.");
  }
  return { name, audience: { programIds, schedules, batches }, channelIds, userGroupIds, keepAfterEnd: params.keepAfterEnd === true, enabled: params.enabled !== false };
}

function slackSaveRule(params) {
  const fields = slackRuleFields(params);
  const test = params.testMode === true;
  const stamp = { updatedOn: new Date().toISOString(), updatedByName: ADMIN.name };
  if (params.id) {
    const rule = slackRules.find((entry) => entry.id === params.id);
    if (!rule || rule.test !== test) throw new MockError("NOT_FOUND", "This rule no longer exists.");
    Object.assign(rule, fields, stamp);
    return slackRuleView(rule);
  }
  if (slackRules.length >= SLACK_RULE_LIMIT) throw new MockError("CONFLICT", `There can be at most ${SLACK_RULE_LIMIT} access rules.`);
  const rule = { id: `SLR-MOCK-${String(++slackSeq + 2).padStart(2, "0")}`, ...fields, test, ...stamp };
  slackRules.push(rule);
  return slackRuleView(rule);
}

function slackDeleteRule(params) {
  const index = slackRules.findIndex((rule) => rule.id === params.id && rule.test === (params.testMode === true));
  if (index < 0) throw new MockError("NOT_FOUND", "This rule no longer exists.");
  slackRules.splice(index, 1);
  return { deleted: true, id: params.id };
}

function slackCreateChannel(params) {
  requireSlackOn();
  const name = String(typeof params.name === "string" ? params.name : "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "").replace(/-{2,}/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  if (!name) throw new MockError("INVALID_REQUEST", "Give the channel a name (letters, numbers and hyphens).");
  if (slackChannels.some((channel) => channel.name === name)) throw new MockError("CONFLICT", `There's already a channel called #${name}. Pick it from the list instead.`);
  const channel = { id: `C07NEW${String(++slackSeq).padStart(4, "0")}`, name, isPrivate: params.isPrivate === true, isArchived: false, isGeneral: false, botIsMember: true, memberCount: 1 };
  slackChannels.push(channel);
  return { ...channel };
}

function slackCreateUserGroup(params) {
  requireSlackOn();
  if (!slackGroupsAvailable) throw new MockError("SERVICE_UNAVAILABLE", "User groups need a paid Slack plan.");
  const name = typeof params.name === "string" ? params.name.trim().slice(0, 80) : "";
  const handle = String(typeof params.handle === "string" ? params.handle : "").trim().replace(/^@/, "").toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9._-]/g, "").slice(0, 21);
  if (!name || !handle) throw new MockError("INVALID_REQUEST", "Give the user group a name and an @handle (letters, numbers, hyphens).");
  if (slackUserGroups.some((group) => group.handle === handle || group.name.toLowerCase() === name.toLowerCase())) throw new MockError("CONFLICT", `A user group with that name or @${handle} already exists. Pick it from the list instead.`);
  const group = { id: `S07NEW${String(++slackSeq).padStart(4, "0")}`, handle, name, description: typeof params.description === "string" ? params.description.trim().slice(0, 140) : "", userIds: [], disabled: false };
  slackUserGroups.push(group);
  return { id: group.id, handle: group.handle, name: group.name, description: group.description, members: 0, usedBy: [] };
}

function managedIntern(applicationId) {
  if (!applicationId) throw new MockError("INVALID_REQUEST", "Choose an intern.");
  const intern = slackInterns.find((row) => row.applicationId === applicationId);
  if (!intern) throw new MockError("NOT_FOUND", "This intern hasn't accepted an offer, so they aren't managed here.");
  return intern;
}

/** One intern's channels and groups, with the service's statuses. */
function slackAccess(params) {
  const intern = managedIntern(params.applicationId);
  const member = slackMember(intern.slackId);
  const { wanted, excluded } = slackWanted(intern);
  const grantBy = new Map();
  if (member) for (const [key, grant] of slackGrants) if (key.endsWith(`#${member.id}`)) grantBy.set(key.slice(0, key.lastIndexOf("#")), grant);
  const ruleWants = new Set();
  for (const rule of slackRulesFor(intern)) for (const kind of ["channel", "usergroup"]) for (const id of targetsOf(rule, kind)) ruleWants.add(`${kind}:${id}`);
  const items = [...new Set([...wanted.keys(), ...excluded, ...grantBy.keys()])].map((key) => {
    const [kind, targetId] = key.split(":");
    const want = wanted.get(key), grant = grantBy.get(key);
    const status = excluded.has(key) ? (grant?.status === "added" ? "removing" : "excluded")
      : !want ? (grant?.status === "added" ? "removing" : grant?.status === "preexisting" ? "in" : "not_added")
      : grant?.status === "added" || grant?.status === "preexisting" ? "in" : grant?.status === "left" ? "left" : grant?.status === "error" ? "error" : "adding";
    return {
      kind, id: targetId, name: slackTargetName(kind, targetId), status, lastError: status === "error" ? grant?.lastError || null : null,
      reasons: (want?.reasons || []).map((reason) => (reason === "manual" ? { type: "manual" } : { type: "rule", id: reason.slice(5), name: slackRules.find((rule) => rule.id === reason.slice(5))?.name || "A rule" })),
      byRule: ruleWants.has(key), problem: slackTargetProblem(kind, targetId),
    };
  }).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  return { applicationId: intern.applicationId, name: intern.name, eligible: intern.eligible, inSlack: Boolean(member && !member.deleted), items };
}

function slackSetAccess(params) {
  const intern = managedIntern(params.applicationId);
  const kind = params.kind === "usergroup" ? "usergroup" : "channel";
  const targetId = typeof params.targetId === "string" ? params.targetId.trim() : "", on = params.on === true;
  if (!(kind === "channel" ? CHANNEL_ID : GROUP_ID).test(targetId)) throw new MockError("INVALID_REQUEST", "Choose a channel or user group.");
  if (on) {
    if (!intern.eligible) throw new MockError("CONFLICT", "This internship has ended, so the portal won't add them anywhere new. Use a rule with \"keep after the internship\" for alumni channels.");
    const problem = slackTargetProblem(kind, targetId);
    if (problem) throw new MockError("CONFLICT", problem);
    if (kind === "channel" && slackChannels.find((entry) => entry.id === targetId)?.isGeneral) throw new MockError("INVALID_REQUEST", "Everyone is already in the general channel.");
  }
  const ruleWants = slackRulesFor(intern).some((rule) => targetsOf(rule, kind).includes(targetId));
  const key = `${intern.applicationId}#${kind}:${targetId}`;
  if (on && ruleWants) slackOverrides.delete(key);
  else if (on) slackOverrides.set(key, { applicationId: intern.applicationId, kind, targetId, mode: "add" });
  else if (ruleWants) slackOverrides.set(key, { applicationId: intern.applicationId, kind, targetId, mode: "remove" });
  else slackOverrides.delete(key);
  // Adding again after they left (or after a failure) starts over.
  if (on && intern.slackId) {
    const grantKey = `${kind}:${targetId}#${intern.slackId}`;
    if (["left", "error"].includes(slackGrants.get(grantKey)?.status)) slackGrants.delete(grantKey);
  }
  return slackAccess({ applicationId: intern.applicationId });
}

/** A null token signs the socket out; the preview admin's token signs it in while admin previews are on. */
function authenticate(params, socket) {
  const token = typeof params.token === "string" && params.token ? params.token : null;
  socket.data.account = null;
  if (!token) return null;
  if ((!signedIn && !candidateStage) || token !== ADMIN_TOKEN) throw new MockError("UNAUTHENTICATED", "Sign in to continue.");
  socket.data.account = previewAccount();
  return socket.data.account;
}

/** Answers to the WebSocket requests the careers page sends; anything else is "not available here". */
const requests = {
  "auth.authenticate": authenticate,
  "preview.read": (params, socket) => {
    if (!adminOf(socket) || adminOf(socket).staffRole !== "admin") throw new MockError("FORBIDDEN", "Only an admin can view a candidate's portal.");
    const method = String(params.method || "");
    if (!VIEW_AS_READS.has(method)) throw new MockError("FORBIDDEN", "Not available in view-only mode.");
    const row = applicationsMock.rows.find((item) => item.id === params.applicationId);
    if (!row) throw new MockError("NOT_FOUND", "Application not found.");
    if (!VIEW_STAGES[row.status]) throw new MockError("CONFLICT", `${row.name} can't open the portal yet. It opens once they're Selected.`);
    // Selected with no offer sent yet: the made-up candidate before their offer, marked Selected.
    const noOffer = row.status === "Selected" && !row.offerReminder;
    const stage = noOffer ? "applied" : VIEW_STAGES[row.status];
    if (method === "intern.snapshot") {
      const view = viewCandidate.snapshot(stage, snapshot(null).data);
      const person = { name: row.name, email: row.email, ...(noOffer ? { status: "Selected" } : {}) };
      const my = { ...view.my, application: { ...view.my.application, ...person }, ...(noOffer ? { offer: null, interview: null } : {}) };
      return { ...view, account: { ...view.account, name: row.name, email: row.email }, my, data: { ...view.data, user: { ...view.data.user, name: row.name, email: row.email }, ...(noOffer ? { offers: [], interviews: [] } : {}) } };
    }
    if (!viewCandidate.supports(method)) throw new MockError("SERVICE_UNAVAILABLE", "Not available in the preview service.");
    return viewCandidate.execute(stage, method, params.params || {});
  },
  "intern.snapshot": (_params, socket) => (candidateStage && socket.data.account?.role === "intern" ? candidate.snapshot(candidateStage, snapshot(null).data) : snapshot(adminOf(socket))),
  "story.public": () => [],
  "insights.subscribe": insights,
  "activity.subscribe": activityLive,
  "activity.unsubscribe": () => ({ ok: true }),
  "insights.unsubscribe": () => ({ ok: true }),
};
/** The dashboard frame and the Slack page, for the preview admin only. */
const roleById = (id) => { const role = roles().find((entry) => entry.id === id); if (!role) throw new MockError("NOT_FOUND", "This internship role no longer exists."); return role; };
const checkVersion = (role, params) => { if (Number(params.expectedVersion) !== trackState[role.id].version) throw new MockError("CONFLICT", "Someone else changed this role. Reload to see their changes, then try again."); };
const changedTracks = () => server.publish("intern", JSON.stringify({ type: "event", event: "intern.changed" }));
// ---- AI scores of public-assignment hand-ins (sample results) ----
const assignmentAiState = new Map();
function sampleAssignmentOutcome(row) {
  const seed = [...String(row._id)].reduce((total, ch) => total + ch.charCodeAt(0), 0);
  const pick = (offset) => 4 + ((seed + offset * 7) % 6);
  const dimensions = { requirements: pick(1), codeQuality: pick(2), engineering: pick(3), deployment: pick(4), communication: pick(5) };
  const score = Math.round((dimensions.requirements * 0.3 + dimensions.codeQuality * 0.25 + dimensions.engineering * 0.2 + dimensions.deployment * 0.15 + dimensions.communication * 0.1) * 10) / 10;
  const readiness = score >= 8 ? "Enterprise-ready" : score >= 6.5 ? "Ready with mentoring" : score >= 5 ? "Needs more practice" : "Not ready";
  const criteria = Object.fromEntries((row.criteria || []).map((criterion, index) => [criterion.id, { score: pick(index + 6), reason: `Sample reason for ${criterion.label}.` }]));
  return {
    status: "done", readiness, score, reason: "",
    result: { dimensions: Object.fromEntries(Object.entries(dimensions).map(([id, value]) => [id, { score: value, reason: `Sample reason (${id}).` }])), criteria, score, summary: "Sample AI assessment for the local preview: the scene and contact form are built; tests and environment documentation are missing. Could join a client project with mentoring.", strengths: ["Clear component structure in src/components", "Contact route uses Elysia with validation"], concerns: ["No tests", "README lacks setup steps"], confidence: 0.82 },
    suggestions: Object.fromEntries(Object.entries(criteria).map(([id, value]) => [id, Math.min(5, Math.max(1, Math.round(value.score / 2)))])),
    facts: { repo: { ok: true, url: String(row.submission?.repoUrl || ""), files: 42, sourceFiles: 18, filesRead: 9, readme: true, envCommitted: seed % 5 === 0, tests: false, bunElysia: true, three: true, email: seed % 2 === 0, typescript: true, languages: ["TypeScript (React)", "CSS"] }, site: { ok: true, url: String(row.submission?.liveUrl || ""), status: 200, ms: 420, title: "Skyline Estates", three: true, webgl: true }, video: Boolean(row.submission?.videoUrl), notChecked: ["How the 3D scene looks and feels in a browser", "Whether every button, form and route works when clicked"] },
    model: "openai/gpt-oss-120b (sample)", promptVersion: "sample",
  };
}
async function mockAssignmentAi(method, params) {
  const copies = assignments.memory.collection("applicant_assignments");
  const queue = async (row) => {
    assignmentAiState.set(row._id, { status: "pending", step: "Downloading the repository", queuedAt: new Date().toISOString() });
    await copies.updateOne({ _id: row._id }, { $set: { aiReviewStatus: "pending" } });
    setTimeout(async () => {
      const outcome = sampleAssignmentOutcome(row);
      assignmentAiState.set(row._id, { status: "done", outcome, completedAt: new Date().toISOString() });
      await copies.updateOne({ _id: row._id }, { $set: { aiReviewStatus: "done", aiScore: outcome.score, aiReadiness: outcome.readiness, aiReviewedOn: new Date().toISOString() } });
      changedTracks();
    }, 3000);
  };
  if (method === "publicAssignment.aiReview") {
    const state = assignmentAiState.get(params.id);
    return state ? { status: state.status, step: state.step || "", attempts: 0, error: "", queuedAt: state.queuedAt || null, completedAt: state.completedAt || null, outcome: state.outcome || null } : { status: "none" };
  }
  if (method === "publicAssignment.aiQueue") return { worker: "idle", queued: [...assignmentAiState.values()].filter((state) => state.status === "pending").length, done: 0, manual: 0, processing: [] };
  const rows = (await copies.find({}).toArray()).filter((row) => row.submission?.submittedAt);
  const chosen = method === "publicAssignment.aiBackfill" ? rows.filter((row) => !row.aiReviewStatus) : rows.filter((row) => (params.ids || []).includes(row._id));
  for (const row of chosen) await queue(row);
  changedTracks();
  return method === "publicAssignment.aiBackfill" ? { queued: chosen.length } : { queued: chosen.length, skipped: (params.ids || []).length - chosen.length };
}

// ---- Public assignments (the real module, in memory) ----
const assignments = (() => {
  const memory = createMemoryDb();
  const collection = (name) => memory.collection(name);
  const module = createPublicAssignments({ collection, transact: async (_key, _actor, _input, run) => run({}), enqueue: async () => {} });
  const ready = (async () => {
    memory.seed("programs", allRoles.map((role, order) => ({ _id: role.id, name: role.content.name, status: "published", enabled: true, fee: 0, stipend: 0, order })));
    const day = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
    const people = [["aarav", "Aarav Sharma"], ["diya", "Diya Patel"], ["rohan", "Rohan Iyer"], ["meera", "Meera Nair"], ["kabir", "Kabir Singh"], ["sara", "Sara Khan"], ["ishaan", "Ishaan Gupta"], ["anaya", "Anaya Reddy"]];
    memory.seed("applications", people.map(([id, name], index) => ({ _id: `OL-MOCK-${id.toUpperCase()}`, name, email: `${id}@example.com`, program: "Software Engineer Intern", programId: "software-engineer", status: index === 1 ? "Under Review" : "Applied", appliedOn: day(-index), version: 1, aiScore: [9.4, 9.1, 8.6, 8.2, 7.5, 6.8, 9.6, 5.9][index], aiReviewStatus: "done" })));
    memory.seed("applications", [{ _id: "OL-MOCK-NEHA", name: "Neha Joshi", email: "neha@example.com", program: "Business Development Intern", programId: "business-development", status: "Applied", appliedOn: day(0) }]);
    await module.seed();
    // The sample video the live assignment uses, so the page's "Sample only" section can be previewed.
    // The 3D real-estate assignment (scripts/dev/assignment-3d-real-estate.json), with its sample video.
    Object.assign(collection("public_assignments").rows[0], realEstateAssignment);
    await module.execute("publicAssignment.send", { assignmentId: SEEDED_ASSIGNMENT_ID, applicationIds: people.slice(0, 6).map(([id]) => `OL-MOCK-${id.toUpperCase()}`) }, ADMIN, "mock-send-0000000001");
    const copy = (id) => collection("applicant_assignments").rows.find((row) => row.applicationId === `OL-MOCK-${id.toUpperCase()}`);
    const iso = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();
    const handIn = (late = false) => ({ repoUrl: "https://github.com/example/3d-portfolio", liveUrl: "https://example-3d.vercel.app/", videoUrl: "https://www.loom.com/share/example", notes: "The contact form uses a Gmail app password stored in Railway variables.", submittedAt: iso(late ? -1 : -3), late, version: 1, firstSubmittedAt: iso(-3) });
    Object.assign(copy("aarav"), { sentAt: iso(-20), dueAt: iso(4), openedAt: iso(-19), submission: handIn() });
    Object.assign(copy("diya"), { sentAt: iso(-30), dueAt: iso(-6), openedAt: iso(-29), submission: handIn(), review: { scores: { frontend: 5, backend: 4, email: 5, deployment: 4, code: 4, communication: 5 }, total: 27, max: 30, notes: "Polished scene, clean Elysia API.", decision: "Qualified", reviewerId: ADMIN.id, reviewerName: ADMIN.name, reviewedAt: iso(-2) } });
    Object.assign(copy("rohan"), { sentAt: iso(-10), dueAt: iso(14), openedAt: iso(-9) });
    Object.assign(copy("meera"), { sentAt: iso(-1), dueAt: iso(23) });
    Object.assign(copy("kabir"), { sentAt: iso(-40), dueAt: iso(-16) });
    Object.assign(copy("sara"), { sentAt: iso(-28), dueAt: iso(-4), openedAt: iso(-27), submission: handIn(true) });
    // A second assignment with a "start within 3 days" timer (Business Development), one applicant who
    // hasn't started and one who has, and two Test mode applicants (shown only in Test mode).
    const base = collection("public_assignments").rows[0];
    collection("public_assignments").rows.push({
      ...structuredClone(base), _id: "PAD-MOCK-BD", title: "Pitch a product", brief: "## Your task\nRecord a 3-minute pitch and share a short deck.", programIds: ["business-development"], autoSend: false,
      timer: { mode: "start", startWithinDays: 3, hours: 48 }, sampleVideo: null,
      deliverables: [{ id: "pitchVideo", label: "Pitch video", type: "video", required: true, hint: "" }, { id: "slideDeck", label: "Slide deck", type: "link", required: true, hint: "" }],
      criteria: [{ id: "persuasion", label: "Persuasion" }, { id: "research", label: "Market research" }, { id: "clarity", label: "Clarity" }],
    });
    memory.seed("applications", [
      { _id: "OL-MOCK-PRIYA", name: "Priya Menon", email: "priya@example.com", program: "Business Development Intern", programId: "business-development", status: "Applied", appliedOn: day(-1) },
      { _id: "OL-MOCK-TEST-ZOYA", name: "Test Zoya Ali", email: "zoya.test@example.com", program: "Software Engineer Intern", programId: "software-engineer", status: "Applied", appliedOn: day(0), test: true },
      { _id: "OL-MOCK-TEST-OM", name: "Test Om Rao", email: "om.test@example.com", program: "Business Development Intern", programId: "business-development", status: "Applied", appliedOn: day(0), test: true },
    ]);
    await module.execute("publicAssignment.send", { assignmentId: "PAD-MOCK-BD", applicationIds: ["OL-MOCK-NEHA", "OL-MOCK-PRIYA"] }, ADMIN, "mock-send-0000000002");
    await module.execute("publicAssignment.send", { assignmentId: SEEDED_ASSIGNMENT_ID, applicationIds: ["OL-MOCK-TEST-ZOYA"], testMode: true }, ADMIN, "mock-send-0000000003");
    await module.execute("publicAssignment.send", { assignmentId: "PAD-MOCK-BD", applicationIds: ["OL-MOCK-TEST-OM"], testMode: true }, ADMIN, "mock-send-0000000004");
    Object.assign(copy("priya"), { sentAt: iso(-26), openedAt: iso(-25), startedAt: iso(-3), dueAt: iso(45), startBy: null });
    Object.assign(copy("test-zoya"), { openedAt: iso(-0.5), submission: handIn() });
  })();
  /** A working personal link for a sample applicant, as their email would carry it. */
  async function link(name) {
    await ready;
    const row = collection("applicant_assignments").rows.find((item) => item.applicationId === `OL-MOCK-${String(name).toUpperCase()}`);
    const app = collection("applications").rows.find((item) => item._id === row?.applicationId);
    if (!row || !app) return null;
    const check = await module.deliveryCheck({ status: row.submission ? "public-assignment-received" : "public-assignment-sent", assignmentInstanceId: row._id, version: String(row.submission?.version || "") }, app);
    // A received-email check makes no link; mint one the way a resend would.
    const minted = check?.token ? check : await module.deliveryCheck({ status: "public-assignment-sent", assignmentInstanceId: row._id }, app);
    return minted?.token ? `http://localhost:3000/careers/intern/assignment?token=${minted.token}` : null;
  }
  // Bulk status changes from Public assignments: the sample applicants live here, not in the Applications mock.
  const setStatuses = async ({ items = [], status, path }) => {
    await ready;
    const rows = memory.collection("applications").rows;
    return items.map(({ id, expectedVersion }) => {
      const row = rows.find((item) => item._id === id);
      if (!row) return { id, ok: false, error: "Application not found." };
      if (Number(row.version || 1) !== Number(expectedVersion)) return { id, ok: false, error: "Changed by someone else." };
      if (path && !["Applied", "Under Review", "Shortlisted"].includes(row.status)) return { id, ok: false, error: "Already decided." };
      Object.assign(row, { status, version: Number(row.version || 1) + 1 });
      return { id, ok: true, version: row.version };
    });
  };
  return { module, ready, link, memory, setStatuses };
})();
const mailer = createInternshipMailer("");

/** Live activity's first answer: a few interns in the portal, across batches, schedules and states. Nothing is pushed after it. */
async function activityLive() {
  const { items } = await workStandards.list({ status: "Active", pageSize: 6 });
  const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const people = items.map((row, index) => ({
    accountId: `U-${row.applicationId}`, applicationId: row.applicationId, name: row.application.name, programId: row.application.programId, program: row.application.program,
    batch: index % 3 === 2 ? "Batch 1" : row.batch, schedule: row.application.schedule, stage: "Joined", internStatus: "Active", test: false, acknowledged: true,
    status: index % 2 ? "idle" : "online", connected: true, tabs: 1 + (index % 2), onlineSince: at(40 + index), statusSince: at(3 + index), page: { path: "/intern/portal/projects", label: "My Projects" }, pageSince: at(8 + index), lastSeenAt: at(0),
  }));
  const entry = (person, index, kind, label, minutes) => ({ id: `AEV-MOCK-${kind}-${index}`, kind, label, at: at(minutes), applicationId: person.applicationId, accountId: person.accountId, name: person.name, programId: person.programId, batch: person.batch, schedule: person.schedule });
  const recent = people.flatMap((person, index) => [entry(person, index, "page", "Opened My Projects", 8 + index), entry(person, index, "online", "Came online", 40 + index), ...(person.status === "idle" ? [entry(person, index, "idle", "Went idle", 3 + index)] : [])]);
  const online = people.filter((person) => person.status === "online").length;
  return {
    at: at(0), online: people, counts: { present: people.length, online, idle: people.length - online, activeInterns: 14, offline: 14 - people.length },
    today: { interns: 9, onlineMs: 9 * 3_600_000, activeMs: 2 * 3_600_000, idleMs: 7 * 3_600_000, sessions: 12, pageViews: 64, actions: 5 },
    recent: recent.sort((a, b) => b.at.localeCompare(a.at)), retentionDays: 90,
  };
}

/**
 * Interns and work standards (Interns page, Warnings & standing, Settings → Warnings): the real
 * warnings module on an in-memory store, with four sample interns at different standings.
 */
const workStandards = (() => {
  const memory = createMemoryDb();
  const collection = (name) => memory.collection(name);
  const module = createWarnings({ collection, transact: async (_key, _actor, _input, run) => run({}), enqueue: async () => {}, notice: async () => {} });
  const iso = (days, hours = 0) => new Date(Date.now() + days * DAY + hours * 3600_000).toISOString();
  const civil = (days) => iso(days).slice(0, 10);
  const people = [
    ["asha", "Asha Rao", "Active", { level: 0 }],
    ["ravi", "Ravi Menon", "Active", { level: 1, lastWarningAt: iso(-3) }],
    ["meera", "Meera Pillai", "Active", { level: 3, lastWarningAt: iso(-4), pauseRecommendedAt: null }],
    ["kiran", "Kiran Das", "Paused", { level: 3, lastWarningAt: iso(-9), pausedAt: iso(-1), pausedReason: "No work for 2 working days after the final warning" }],
    ["tara", "Tara Bose", "Active", { level: 0, excusedUntil: civil(3), excusedReason: "University exams" }],
  ];
  const id = (key) => `OL-MOCK-INT-${key.toUpperCase()}`;
  memory.seed("settings", [{ _id: "warnings", mode: "preview", inactiveDays: 2, weekends: false, overdueGraceDays: 1, missedMeetings: 2, autoPause: true, rules: { notStarted: true, noActivity: true, overdue: true, changesPending: true, checkins: true, meetings: true }, supportEmail: "intern.support@olentratechnologies.com", enforcedSince: null, lastRun: { day: civil(-1), at: iso(-1), mode: "preview", checked: 5, due: 2, warned: 0, paused: 0, recommended: 0, failed: 0 } }]);
  memory.seed("applications", people.map(([key, name], index) => ({ _id: id(key), name, email: `${key}@example.com`, program: index % 2 ? "Business Development Intern" : "Software Engineer Intern", programId: index % 2 ? "business-development" : "software-engineer", schedule: index % 2 ? "part_time" : "full_time", status: "Joined" })));
  memory.seed("interns", people.map(([key, , status, standing], index) => ({ _id: `INT-MOCK-${key.toUpperCase()}`, applicationId: id(key), status, batch: index % 3 === 0 ? "Batch 1" : "Batch 2", startOn: civil(-20), joinedOn: civil(-20), mentorName: index === 1 ? "Priya (mentor)" : "", standing })));
  memory.seed("tasks", [
    { _id: "TASK-MOCK-1", applicationId: id("asha"), projectId: "PRJ-MOCK", title: "Landing page hero", status: "In progress", createdOn: iso(-6), dueOn: civil(4), startedOn: iso(-5), lastWorkedOn: iso(-1) },
    { _id: "TASK-MOCK-2", applicationId: id("ravi"), projectId: "PRJ-MOCK", title: "Pricing table", status: "Todo", createdOn: iso(-7), dueOn: civil(-2) },
    { _id: "TASK-MOCK-3", applicationId: id("meera"), projectId: "PRJ-MOCK", title: "Contact form API", status: "Changes requested", createdOn: iso(-10), dueOn: civil(1), reviewedOn: iso(-5) },
    { _id: "TASK-MOCK-4", applicationId: id("kiran"), projectId: "PRJ-MOCK", title: "SEO audit", status: "Todo", createdOn: iso(-14), dueOn: civil(-6) },
  ]);
  memory.seed("checkins", people.flatMap(([key]) => [0, 1, 2].map((weeks) => ({ _id: `CHK-${key}-${weeks}`, applicationId: id(key), week: isoWeekOf(new Date(Date.now() - weeks * 7 * DAY)), submittedOn: iso(-weeks * 7) }))));
  memory.seed("worklogs", [
    { _id: `WLG-${id("asha")}-${civil(-1)}`, applicationId: id("asha"), day: civil(-1), summary: "Finished the hero animation and fixed the mobile layout. Next: wire the CTA.", taskId: "TASK-MOCK-1", taskTitle: "Landing page hero", hours: 5, link: "https://github.com/example/landing/pull/12", createdAt: iso(-1), updatedAt: iso(-1) },
    { _id: `WLG-${id("asha")}-${civil(-2)}`, applicationId: id("asha"), day: civil(-2), summary: "Set up the hero section and the 3D canvas.", taskId: "TASK-MOCK-1", taskTitle: "Landing page hero", hours: 4, link: "", createdAt: iso(-2), updatedAt: iso(-2) },
  ]);
  const reason = (code, label, detail) => ({ code, label, detail });
  memory.seed("warnings", [
    { _id: "WRN-MOCK-R1", applicationId: id("ravi"), kind: "warning", level: 1, source: "automatic", status: "active", issuedAt: iso(-3), day: civil(-3), issuedBy: null, reasons: [reason("notStarted", "Task not started", "“Pricing table” was assigned more than 2 working days ago and hasn't been started.")], acknowledgedAt: iso(-3, 2), response: "Sorry, I was travelling. Starting today." },
    ...[1, 2, 3].map((level) => ({ _id: `WRN-MOCK-M${level}`, applicationId: id("meera"), kind: "warning", level, source: level === 2 ? "manual" : "automatic", status: "active", issuedAt: iso(-12 + level * 2.5), day: civil(-12 + level * 2.5), issuedBy: level === 2 ? { id: ADMIN.id, name: "Preview Admin" } : null, note: level === 2 ? "You missed the sprint demo without telling anyone." : undefined, reasons: level === 2 ? [reason("manual", "Warning from the internship team", "You missed the sprint demo without telling anyone.")] : [reason("changesPending", "Requested changes not made", "Changes were requested on “Contact form API” more than 2 working days ago and it hasn't been resubmitted.")], acknowledgedAt: level < 3 ? iso(-11 + level * 2.5) : null })),
    ...[1, 2, 3].map((level) => ({ _id: `WRN-MOCK-K${level}`, applicationId: id("kiran"), kind: "warning", level, source: "automatic", status: "active", issuedAt: iso(-16 + level * 2.5), day: civil(-16 + level * 2.5), issuedBy: null, reasons: [reason("noActivity", "No work reported", "No task started, work submitted, daily update or check-in, while 1 task waits for you.")], acknowledgedAt: null })),
    { _id: "WRN-MOCK-KP", applicationId: id("kiran"), kind: "pause", source: "automatic", status: "active", issuedAt: iso(-1), day: civil(-1), issuedBy: null, reasons: [reason("overdue", "Task overdue", "“SEO audit” is past its due date and hasn't been submitted.")], acknowledgedAt: null },
    { _id: "WRN-MOCK-TL", applicationId: id("tara"), kind: "excuse", source: "manual", status: "active", until: civil(3), note: "University exams", issuedAt: iso(-1), day: civil(-1), issuedBy: { id: ADMIN.id, name: "Preview Admin" }, reasons: [] },
  ]);
  // The Overview's sample interns join the five above, so the Interns page has a realistic list
  // (and the same people the Overview shows). Their standing is good unless set below.
  const sample = overviewData({ roles: allRoles.map((role) => ({ id: role.id, name: role.content.name })) });
  const joined = new Set(sample.interns.map((row) => row.applicationId));
  const MENTORS = [{ id: "STAFF-MOCK-MENTOR", name: "Priya Nair" }, { id: "STAFF-MOCK-MENTOR2", name: "Arjun Mehta" }, { id: "STAFF-MOCK-MENTOR3", name: "Sana Qureshi" }];
  memory.seed("applications", sample.applications.filter((row) => joined.has(row.id)).map(({ id: _id, history, ...row }) => ({ _id, ...row, status: "Joined" })));
  memory.seed("interns", sample.interns.map(({ id: _id, ...row }, index) => ({ _id, ...row, mentorId: index % 4 === 3 ? null : MENTORS[index % 3].id, mentorName: index % 4 === 3 ? "" : MENTORS[index % 3].name, standing: index === 2 ? { level: 1, lastWarningAt: iso(-2) } : { level: 0 } })));
  const projectsOf = (applicationId) => sample.projects.filter((project) => project.team.includes(applicationId)).map(({ id, name, status, program }) => ({ id, name, status, program }));

  /** `intern.list` for the Interns page: filters, searches, sorts, pages and counts like the real query. */
  async function list(params = {}) {
    const apps = new Map(collection("applications").rows.map((row) => [row._id, row]));
    const text = (value) => String(value ?? "").toLowerCase();
    let all = collection("interns").rows.map((row) => {
      const application = { ...apps.get(row.applicationId), id: row.applicationId };
      const projects = projectsOf(row.applicationId);
      return { ...structuredClone(row), id: row._id, application, projects: projects.length ? projects : row._id.startsWith("INT-MOCK-") ? [{ id: "PRJ-MOCK", name: "Olentra website refresh", status: "In progress" }] : [] };
    });
    // Filters before the status tab (the counts reflect them, as the real query's do).
    if (params.schedule === "full_time" || params.schedule === "part_time") all = all.filter((row) => row.application.schedule === params.schedule);
    if (params.programId && params.programId !== "all") all = all.filter((row) => row.application.programId === params.programId);
    if (params.batch && params.batch !== "all") all = all.filter((row) => row.batch === params.batch);
    for (const term of [params.search, params.query].map(text).filter(Boolean)) {
      all = all.filter((row) => [row.application.name, row.application.email, row.application.program, row.batch, row.status, ...row.projects.map((project) => project.name)].some((value) => text(value).includes(term)));
    }
    const tally = (key) => all.reduce((counts, row) => { const value = key(row); if (value != null) counts[value] = (counts[value] || 0) + 1; return counts; }, {});
    const wanted = text(params.status || "all");
    const sortKey = { name: (row) => row.application.name, email: (row) => row.application.email, program: (row) => row.application.program, batch: (row) => row.batch, project: (row) => row.projects[0]?.name || "", status: (row) => row.status, joinedOn: (row) => row.joinedOn }[params.sortField] || ((row) => row.application.name);
    const direction = params.sortDirection === "desc" ? -1 : 1;
    const rows = all.filter((row) => wanted === "all" || text(row.status) === wanted).sort((a, b) => direction * text(sortKey(a)).localeCompare(text(sortKey(b))));
    const page = Math.max(1, Number(params.page) || 1), pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
    return {
      items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize,
      counts: { statuses: tally((row) => row.status), programs: tally((row) => row.application.programId), schedules: tally((row) => row.application.schedule) },
      batches: [...new Set(collection("interns").rows.map((row) => row.batch).filter(Boolean))].sort(),
    };
  }
  /** Admins link a mentor to an intern. */
  function assignMentor(params = {}) {
    const intern = collection("interns").rows.find((row) => row._id === params.internId || row._id === params.id);
    if (!intern) throw new MockError("NOT_FOUND", "This intern no longer exists.");
    const mentor = MENTORS.find((row) => row.id === params.mentorId) || null;
    Object.assign(intern, { mentorId: mentor?.id || null, mentorName: mentor?.name || "" });
    return { id: intern._id, mentorId: intern.mentorId };
  }
  /** Status changes from the Interns page (complete, drop, reactivate). */
  function update(params = {}) {
    const intern = collection("interns").rows.find((row) => row._id === params.id);
    if (!intern) throw new MockError("NOT_FOUND", "This intern no longer exists.");
    if (["Active", "Paused", "Completed", "Dropped"].includes(params.patch?.status)) intern.status = params.patch.status;
    return { id: intern._id, status: intern.status };
  }
  const MOODS = ["great", "good", "okay", "stuck"];
  /** Weekly check-ins for one intern (made up from their id, so they stay the same). */
  function checkins(params = {}) {
    const applicationId = String(params.applicationId || "");
    const recent = [0, 1, 2].map((weeks) => ({
      id: `CHK-${applicationId}-${weeks}`, week: isoWeekOf(new Date(Date.now() - weeks * 7 * DAY)), mood: MOODS[(applicationId.length + weeks) % MOODS.length],
      done: ["Shipped the onboarding screens and fixed two layout bugs.", "Finished the keyword research sheet and drafted three posts.", "Paired with my mentor on the API and wrote tests."][weeks],
      blockers: weeks === 0 ? "Waiting on access to the staging database." : "", reply: weeks === 2 ? "Great progress, keep it up!" : "", repliedBy: weeks === 2 ? "Priya Nair" : "",
    }));
    return { recent, streak: 3, canReply: true };
  }
  return { module, list, assignMentor, update, checkins, mentors: () => MENTORS };
})();
function isoWeekOf(date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
  return `${day.getUTCFullYear()}-W${String(Math.ceil(((day - yearStart) / DAY + 1) / 7)).padStart(2, "0")}`;
}

/** The Applications page: the sample applications in memory (scripts/dev/mock-applications.mjs). */
const applicationsSample = overviewData({ roles: allRoles.map((role) => ({ id: role.id, name: role.content.name })) });
const applicationsMock = createApplicationsMock({ applications: applicationsSample.applications, offers: applicationsSample.offers, onboarding: applicationsSample.onboarding, interns: applicationsSample.interns });

/** The Offers page: offers made from those applications (scripts/dev/mock-offers.mjs). */
const offersMock = createOffersMock({ rows: applicationsMock.rows });
// Offers → Follow-ups → Welcome & first session: the real module on the Offers mock's people.
const batchWelcomeMock = createBatchWelcomeMock({ records: (params) => offersMock.records(params) });
/** Projects, tasks and submissions (scripts/dev/mock-projects.mjs), for the same sample interns. */
const projectsMock = createProjectsMock({ sample: applicationsSample });
/** Teams of those interns (scripts/dev/mock-teams.mjs). */
const teamsMock = createTeamsMock({ sample: applicationsSample, projects: projectsMock.projects, mentors: () => workStandards.mentors(), planStandups: (items, actor) => attendanceMock.planStandups(items, actor) });
/** Certificates of the interns who completed (scripts/dev/mock-certificates.mjs). */
/** The intern handbook (scripts/dev/mock-handbooks.mjs): the real module, in memory. */
const handbooksMock = createHandbooksMock();
/** Zoom attendance (scripts/dev/mock-attendance.mjs): the real module with a fake Zoom, in memory. */
const attendanceMock = createAttendanceMock({ standupTeams: teamsMock.standupTeams });
/** Live activity, templates, test accounts and Quidlo (scripts/dev/mock-workspace-tools.mjs): real modules, in memory. */
const toolMocks = { "activity.": createActivityMock(), "template.": createTemplatesMock(), "testAccount.": createTestAccountsMock(), "quidlo.": createQuidloMock(), "invite.": createInvitesMock() };
/** The project library, its assignments, skills and agent keys (scripts/dev/mock-project-library.mjs): the real modules, in memory. */
const libraryMock = createProjectLibraryMock();
for (const prefix of ["library.", "assignment.", "skill.", "agentKey.", "automation."]) toolMocks[prefix] = libraryMock;
const staffMock = createStaffMock();
for (const method of ["staff.list", "staff.update", "staff.invite", "staff.resendInvite", "role.list", "role.create", "role.update", "audit.list"]) toolMocks[method] = staffMock;
const toolMockFor = (method) => Object.entries(toolMocks).find(([prefix]) => method.startsWith(prefix))?.[1] || null;
const certificatesMock = createCertificatesMock({ sample: applicationsSample, roles: allRoles.map((role) => ({ id: role.id, name: role.content.name })) });

let testSubmissions = 0;
// ---- Email log (the real module, in memory): a mix of sent and failed sample emails ----
const automatedEmailViews = createTemplates({ collection: (name) => createMemoryDb().collection(name), transact: async (_key, _actor, _input, run) => run(undefined) });
const emailLogMock = (() => {
  const memory = createMemoryDb();
  const log = createEmailLog({ collection: (name) => memory.collection(name) });
  const hoursAgo = (hours) => new Date(Date.now() - hours * 3600_000);
  const people = [["OL-MOCK-OV-001", "Aarav Sharma", "aarav@example.com"], ["OL-MOCK-OV-002", "Diya Patel", "diya@example.com"], ["OL-MOCK-OV-003", "Rohan Iyer", "rohan@example.com"]];
  memory.seed("applications", people.map(([id, name, email]) => ({ _id: id, name, email })));
  const samples = [
    ["Shortlisted", "Shortlisted", 0, "sent"], ["Selected", "Selected", 1, "sent"], ["Internship offer", "Offer", 2, "failed", "Mailbox unavailable (550)"],
    ["Public assignment", "Public assignment", 0, "sent"], ["Public assignment reminder", "Public assignment reminder", 1, "failed", "Connection timed out"],
    ["Custom email: Welcome to Batch 2", "Custom email", 2, "sent"], ["Sign-in link (requested by applicant)", "Sign-in link", 0, "sent"],
    ["Application received", "Application received", 1, "sent"], ["Onboarding reminder", "Onboarding reminder", 2, "sent"],
    ["Batch welcome & first session", "Batch welcome & first session", 1, "sent"],
  ];
  const rows = samples.map(([label, kind, who, status, error], index) => ({
    _id: `MAIL-MOCK-${index}`, applicationId: people[who][0], to: people[who][2], label, kind, status, ...(error ? { error } : {}),
    source: kind === "Sign-in link" ? "direct" : "outbox", at: hoursAgo(index * 5 + 1),
  }));
  rows.push({ _id: "MAIL-MOCK-STAFF", applicationId: "", to: "staff@example.com", label: "Password reset link (workspace)", kind: "Password reset", status: "sent", source: "direct", at: hoursAgo(3) });
  memory.seed("email_log", rows);
  // The failed ones are still in the sending queue, so they can be sent again.
  memory.seed("outbox", rows.filter((row) => row.status === "failed").map((row) => ({ _id: row._id, type: "applicantStatus", payload: { applicationId: row.applicationId, status: "offer" }, status: "failed", attempts: 6, nextAttemptAt: row.at, lastError: row.error, createdAt: row.at })));
  return {
    search: (params) => log.search(params),
    async retry(params) {
      const result = await log.retry(Array.isArray(params.ids) ? params.ids : []);
      // The preview "sends" a retried email straight away.
      for (const { id, applicationId, to, label } of result.retried) {
        await memory.collection("email_log").insertOne({ _id: id, applicationId, to, label, kind: label.split(/:\s| \(/)[0], status: "sent", source: "outbox", at: new Date() });
      }
      return { retried: result.retried.map((entry) => entry.id), skipped: result.skipped };
    },
  };
})();

const staffRequests = {
  // Settings → Batches: the sample treats every other application as having received one public assignment.
  "program.batchOverview": () => {
    const summary = staffRequests["program.batches"]();
    const byBatch = {};
    const recipients = applicationsMock.rows.filter((_, index) => index % 2 === 0);
    for (const row of recipients) byBatch[row.batch || summary.current] = (byBatch[row.batch || summary.current] || 0) + 1;
    const order = ["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Completed", "Rejected", "Declined", "Withdrawn"];
    const present = [...new Set(applicationsMock.rows.map((row) => row.status))];
    return { ...summary, intake: summary.current, assignments: [{ id: "PA-mock", title: "Assignment: Build an Interactive 3D Real-Estate Website", total: recipients.length, byBatch }],
      statuses: [...order.filter((status) => present.includes(status)), ...present.filter((status) => !order.includes(status))],
      roles: roles().map((role) => ({ id: role.id, name: role.content.name })),
      history: batchHistory.map((entry) => ({ ...entry, undoable: entry.action === "application.batchMoved" && !batchMoves.get(entry.detail.moveId)?.undoneAt })),
      welcomes: batchWelcomeMock.sentDates() };
  },
  "program.createBatch": (params) => {
    const name = String(params.name || "").trim();
    if (!name) throw new MockError("INVALID_REQUEST", "Enter a batch name.");
    if (staffRequests["program.batches"]().batches.some((row) => row.name.toLowerCase() === name.toLowerCase())) throw new MockError("INVALID_REQUEST", `There is already a batch called “${name}”.`);
    createdBatches.push(name);
    batchHistory.unshift({ id: `AUD-${batchHistory.length}`, action: "program.batchCreated", actorName: "Mock Admin", at: new Date().toISOString(), detail: { name } });
    const slackChannels = slackOn && slackBatchSettings.autoCreate;
    if (slackChannels) slackCreateBatchChannels({ batch: name });
    return { name, slackChannels };
  },
  "program.setBatchRouting": (params) => {
    const detail = {};
    if (params.intake !== undefined && params.intake !== defaultBatch) { detail.intake = { from: defaultBatch, to: params.intake }; defaultBatch = params.intake; }
    if (params.joining !== undefined && (params.joining || null) !== joiningBatch) { detail.joining = { from: joiningBatch, to: params.joining || null }; joiningBatch = params.joining || null; }
    if (!Object.keys(detail).length) throw new MockError("INVALID_REQUEST", "Nothing changed.");
    batchHistory.unshift({ id: `AUD-${batchHistory.length}`, action: "program.batchRouting", actorName: "Mock Admin", at: new Date().toISOString(), detail });
    changedTracks();
    return { intake: defaultBatch, joining: joiningBatch };
  },
  "application.moveBatch": (params) => {
    const source = params.source || {};
    const base = source.type === "assignment" ? applicationsMock.rows.filter((_, index) => index % 2 === 0) : applicationsMock.rows.filter((row) => row.batch === source.batch);
    const group = base.filter((row) => (!params.programIds?.length || params.programIds.includes(row.programId)) && (!params.schedule || row.schedule === params.schedule));
    const tally = (rows) => rows.reduce((map, row) => ({ ...map, [row.status]: (map[row.status] || 0) + 1 }), {});
    const chosen = group.filter((row) => (params.statuses || []).includes(row.status) && row.batch !== params.to);
    if (params.dryRun) return { total: group.length, byStatus: tally(group), count: chosen.length, chosenByStatus: tally(chosen), interns: chosen.filter((row) => row.status === "Joined").length, to: params.to || null };
    if (!chosen.length) throw new MockError("INVALID_REQUEST", "Nobody to move.");
    const moveId = `BMV-${batchMoves.size + 1}`;
    batchMoves.set(moveId, { to: params.to, items: chosen.map((row) => ({ row, from: row.batch })) });
    for (const row of chosen) row.batch = params.to;
    batchHistory.unshift({ id: `AUD-${batchHistory.length}`, action: "application.batchMoved", actorName: "Mock Admin", at: new Date().toISOString(), detail: { moveId, to: params.to, applications: chosen.length, byStatus: tally(chosen), ...(source.type === "assignment" ? { assignment: "Assignment: Build an Interactive 3D Real-Estate Website" } : { from: source.batch }) } });
    return { moveId, moved: chosen.length, interns: 0, byStatus: tally(chosen), to: params.to };
  },
  "program.undoBatchMove": (params) => {
    const move = batchMoves.get(params.moveId);
    if (!move) throw new MockError("NOT_FOUND", "That move was not found.");
    if (move.undoneAt) throw new MockError("CONFLICT", "That move has already been undone.");
    let restored = 0, skipped = 0;
    for (const item of move.items) { if (item.row.batch !== move.to) { skipped++; continue; } item.row.batch = item.from; restored++; }
    move.undoneAt = new Date().toISOString();
    batchHistory.unshift({ id: `AUD-${batchHistory.length}`, action: "application.batchMoveUndone", actorName: "Mock Admin", at: move.undoneAt, detail: { moveId: params.moveId, to: move.to, restored, skipped } });
    return { restored, skipped };
  },
  "program.setResultsShared": (params) => { resultsSharedAt = params.shared ? resultsSharedAt || new Date().toISOString() : null; changedTracks(); return { resultsSharedAt }; },
  // Test application: checked like the real command's basics, then answered with a new synthetic ID (no email is sent).
  "application.submitTest": (params) => {
    if (!params.resumeAttachmentId) throw new MockError("INVALID_REQUEST", "Attach a resume.");
    roleById(String(params.programId));
    testSubmissions += 1;
    return { applicationId: `OL-TEST-MOCK-${String(testSubmissions).padStart(3, "0")}` };
  },
  ...applicationsMock.requests,
  ...offersMock.requests,
  ...batchWelcomeMock.requests,
  ...projectsMock.requests,
  ...teamsMock.requests,
  ...certificatesMock.requests,
  // The emails behind Public assignments → Emails (the real templates; saving isn't kept).
  // Email log → View: the real module shows the current template with sample details.
  "automatedEmail.view": (params, actor) => automatedEmailViews.execute("automatedEmail.view", params, actor, "mock-view"),
  "automatedEmail.list": () => AUTOMATED_EMAILS.map((definition) => ({ ...definition, customized: false })),
  "automatedEmail.preview": (params) => mailer.renderAutomated(String(params.id), { name: "Alex Kumar", programName: "Software Engineer Intern", portalUrl: "http://localhost:3000/careers/intern/assignment?token=sample-only", assessment: { title: "Build a Professional 3D Website", dueAt: new Date(Date.now() + DAY).toISOString(), previousDueAt: new Date().toISOString(), handIn: "your GitHub repository and your live deployment", hours: 24, mode: "sent", allowChanges: true, submitted: true, items: [{ label: "GitHub repository", value: "https://github.com/alex/3d-site" }] } }, { subject: String(params.subject || ""), body: String(params.body || "") }),
  // Settings → Application windows, with the real validation and extension rules.
  "program.list": () => ({ max: 12, items: roles().map((role) => ({ id: role.id, slug: role.id, name: role.content.name, status: "published", publishedRevision: role.revision, updatedAt: role.publishedAt, updatedBy: "Preview admin", order: role.order, version: trackState[role.id].version, enabled: trackState[role.id].enabled, fee: role.fee, stipend: role.stipend, applications: [180, 12, 9, 4][role.order] ?? 0, interns: 0, windowConfig: { ...storedWindow(trackRow(role)), extensions: [] }, window: trackWindow(role) })) }),
  // One role, shaped like the real `program.get` (list fields + draft, published, media, revisions).
  // The role editor and the test-application form read it; saving drafts isn't kept in the preview.
  "program.get": (params) => {
    const role = roleById(String(params.id)), state = trackState[role.id];
    return {
      id: role.id, slug: role.id, name: role.content.name, draftName: role.content.name, status: "published", order: role.order,
      version: state.version, enabled: state.enabled, fee: role.fee, stipend: role.stipend, payType: "stipend",
      duration: role.duration, durationSpec: role.durationSpec, schedules: role.schedules,
      publishedRevision: role.revision, publishedAt: role.publishedAt, publishedBy: "Preview admin", hasUnpublishedChanges: false, updatedAt: role.publishedAt, updatedBy: "Preview admin",
      applications: [180, 12, 9, 4][role.order] ?? 0, interns: 0, windowConfig: { ...storedWindow(trackRow(role)), extensions: [] }, window: trackWindow(role),
      draft: role.content, published: role.content, media: [],
      revisions: [{ revision: role.revision, note: "First version", publishedAt: role.publishedAt, publishedBy: "Preview admin" }],
    };
  },
  "program.setWindow": (params) => {
    const role = roleById(String(params.id)); checkVersion(role, params);
    const state = trackState[role.id];
    Object.assign(state, { enabled: params.enabled === true, window: parseWindowPatch(params, storedWindow(trackRow(role))), version: state.version + 1 });
    changedTracks(); return { id: role.id };
  },
  "program.extendWindow": (params) => {
    const role = roleById(String(params.id)); checkVersion(role, params);
    const state = trackState[role.id], before = storedWindow(trackRow(role));
    const plan = planDeadlineExtension(before.mode === "custom" ? before.closesAt : settings().applicationDeadline, params.amount, params.unit, Date.now(), state.enabled);
    Object.assign(state, { enabled: true, version: state.version + 1, window: { mode: "custom", opensAt: plan.reopened ? null : before.opensAt, closesAt: plan.deadline, extension: { ...plan, extendedOn: new Date().toISOString(), extendedBy: "Preview admin" } } });
    changedTracks(); return { id: role.id };
  },
  "program.launch": (params) => {
    const ids = Array.isArray(params.ids) ? params.ids : [];
    if (!ids.length) throw new MockError("INVALID_REQUEST", "Choose at least one track to open.");
    if (!params.closesAt) throw new MockError("INVALID_REQUEST", "Choose an application deadline for this launch.");
    const window = parseWindowPatch({ mode: "custom", opensAt: params.opensAt, closesAt: params.closesAt }, storedWindow(null));
    for (const id of ids) { const role = roleById(String(id)); Object.assign(trackState[role.id], { enabled: true, window, version: trackState[role.id].version + 1 }); }
    changedTracks(); return { ids, opensAt: window.opensAt, closesAt: window.closesAt };
  },
  // Batch → Full-time / Part-time: the top-bar picker's list, and the Overview/Analytics totals for one slice.
  "program.batches": () => {
    const current = settings().defaultBatch, rows = new Map([[current, { name: current, current: true, joining: current === joiningBatch, applicants: 0, interns: 0 }]]);
    const entry = (name) => { if (!rows.has(name)) rows.set(name, { name, current: name === current, joining: name === joiningBatch, applicants: 0, interns: 0 }); return rows.get(name); };
    if (joiningBatch) entry(joiningBatch);
    for (const name of createdBatches) entry(name);
    for (const row of applicationsMock.rows) if (row.batch) entry(row.batch).applicants++;
    for (const intern of applicationsSample.interns || []) if (intern.batch) entry(intern.batch).interns++;
    return { current, joining: joiningBatch, batches: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) };
  },
  "insights.staff": (params = {}) => {
    const base = applicationsSample.analytics, all = applicationsMock.rows;
    const rows = all.filter((row) => (!params.batch || params.batch === "all" || row.batch === params.batch) && (!["full_time", "part_time"].includes(params.schedule) || row.schedule === params.schedule));
    // The sample's history is scaled to this slice's share of the sample applications.
    const share = all.length ? rows.length / all.length : 0, scale = (value) => Math.round((value || 0) * share);
    const statusCounts = {}, byProgram = {};
    for (const row of rows) { statusCounts[row.status] = (statusCounts[row.status] || 0) + 1; byProgram[row.programId] = (byProgram[row.programId] || 0) + 1; }
    const totalApplications = scale(base.totalApplications);
    const months = base.months.map((month) => ({ ...month, applications: scale(month.applications), programs: Object.fromEntries(Object.entries(month.programs).map(([id, value]) => [id, scale(value)])) }));
    const factor = rows.length ? totalApplications / rows.length : 0;
    return { ...base, totalApplications, months, statusCounts: Object.fromEntries(Object.entries(statusCounts).map(([status, count]) => [status, Math.round(count * factor)])), byProgram: Object.fromEntries(Object.entries(byProgram).map(([id, count]) => [id, Math.round(count * factor)])), skills: (base.skills || []).map((skill) => ({ ...skill, count: scale(skill.count) })).filter((skill) => skill.count > 0) };
  },
  "notification.list": () => ({ items: [], total: 0, page: 1, pageSize: 20 }),
  "intern.list": (params) => (params.eligible === true ? certificatesMock.eligible(params, (next) => workStandards.list(next)) : workStandards.list(params)),
  "intern.assignMentor": (params) => { const result = workStandards.assignMentor(params); changedTracks(); return result; },
  "intern.update": (params) => { const result = workStandards.update(params); changedTracks(); return result; },
  "checkin.list": (params) => workStandards.checkins(params),
  "checkin.reply": () => ({ ok: true }),
  "message.list": () => ({ items: [], total: 0, page: 1, pageSize: 20 }),
  "message.send": () => ({ ok: true }),
  "staff.mentors": () => workStandards.mentors(),
  "email.progress": () => ({ active: false, since: null, total: 0, sent: 0, failed: 0, skipped: 0, groups: [] }),
  "email.log": (params) => emailLogMock.search(params),
  "email.retry": (params) => emailLogMock.retry(params),
  "slack.overview": slackOverview,
  "slack.list": slackList,
  "slack.unmatched": slackUnmatched,
  "slack.sync": slackSync,
  "slack.link": slackLink,
  "slack.unlink": slackUnlink,
  "slack.ignore": slackIgnore,
  "slack.targets": slackTargets,
  "slack.rules.list": slackRulesList,
  "slack.rules.save": slackSaveRule,
  "slack.rules.delete": slackDeleteRule,
  "slack.channel.create": slackCreateChannel,
  "slack.usergroup.create": slackCreateUserGroup,
  "slack.access": slackAccess,
  "slack.access.set": slackSetAccess,
  "slack.settings.save": slackSaveSettings,
  "slack.batches": slackBatches,
  "slack.batches.create": slackCreateBatchChannels,
  "slack.batches.settings": slackSaveBatchSettings,
  "slack.workspace.switch": slackSwitchWorkspace,
  "slack.invite.send": slackSendInvites,
  "slack.keep": slackKeep,
  "slack.messages": slackMessagesOverview,
  "slack.messages.saveSettings": slackSaveMessageSettings,
  "slack.message.send": slackSendMessage,
  "slack.message.status": slackMessageStatus,
};

/** A small two-page PDF built at start, so the résumé viewer can be previewed (including on phones). */
const SAMPLE_RESUME_PDF = (() => {
  const pages = [
    ["Aarav Sharma", "Software Engineer Intern applicant", "Skills: React, Node.js, MongoDB, TypeScript", "Projects: 3D real-estate site, chat app, portfolio", "Education: B.Tech Computer Science, 2027"],
    ["Experience", "Frontend intern, Example Labs (3 months)", "Built dashboards with React and charts", "Open source: 12 merged pull requests", "Page 2 of 2"],
  ];
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  pages.forEach((lines, i) => {
    const text = lines.map((line, n) => `BT /F1 ${n === 0 ? 22 : 13} Tf 60 ${740 - n * 34} Td (${line}) Tj ET`).join("\n");
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  });
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => { const at = body.length; body += `${i + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
})();

async function reply(socket, method, params) {
  try {
    // Résumés: every sample applicant with one gets the same two-page sample PDF.
    if (method === "application.resume") {
      if (!adminOf(socket)) throw new MockError("FORBIDDEN", "Sign in as the preview admin first.");
      const id = `FILE-${String(params.applicationId || params.id || "sample")}`;
      return { ok: true, data: { resume: { id, name: "Sample_Resume.pdf", type: "application/pdf", size: SAMPLE_RESUME_PDF.length, status: "ready", previewable: true, uploadedAt: new Date().toISOString() } } };
    }
    if (Object.hasOwn(requests, method)) return { ok: true, data: await requests[method](params, socket) };
    // The preview candidate's portal: an in-memory made-up intern (see mock-candidate.mjs).
    if (candidateStage && socket.data.account?.role === "intern") {
      if (!candidate.supports(method)) throw new MockError("SERVICE_UNAVAILABLE", "Not available in the preview service.");
      const data = await candidate.execute(candidateStage, method, params);
      if (candidate.isWrite(method)) changedTracks();
      return { ok: true, data };
    }
    if (Object.hasOwn(staffRequests, method) || method.startsWith("publicAssignment.") || method.startsWith("warnings.") || method.startsWith("worklog.") || method.startsWith("handbook.") || method.startsWith("attendance.") || toolMockFor(method)) {
      if (!adminOf(socket)) throw new MockError("FORBIDDEN", `Sign in as the preview admin first: open http://127.0.0.1:${port}/__mock?admin=1, then reload.`);
      // Public assignments: the real module, on the in-memory store.
      // AI scores of hand-ins: a sample result a few seconds after queuing (the real worker reads GitHub and the site).
      if (/^publicAssignment\.ai(Review|Rerun|Backfill|Queue)$/.test(method)) {
        await assignments.ready;
        return { ok: true, data: await mockAssignmentAi(method, params) };
      }
      if (method === "application.bulkUpdate" && (params.items || []).some((item) => String(item?.id || "").startsWith("OL-MOCK-"))) {
        const data = await assignments.setStatuses(params);
        changedTracks();
        return { ok: true, data };
      }
      if (method.startsWith("publicAssignment.")) {
        await assignments.ready;
        // As the signed-in preview account, so each staff role gets the real permission checks.
        const data = await assignments.module.execute(method, params, adminOf(socket), `mock-${crypto.randomUUID().replaceAll("-", "")}`);
        // Only real changes tell pages to reload (a read that did would make them reload forever).
        if (!/\.(list|get|submissions|eligible|forApplication|previewToken)$/.test(method)) changedTracks();
        return { ok: true, data };
      }
      // Live activity, templates, test accounts and Quidlo: real modules, as the signed-in preview account.
      if (toolMockFor(method)) {
        const data = await toolMockFor(method).execute(method, params, adminOf(socket));
        if (/\.(save|delete|invite|resend|remove|sync|update|create)$/.test(method)) changedTracks();
        return { ok: true, data };
      }
      // Zoom attendance: the real module with a fake Zoom, as the signed-in preview account.
      if (method.startsWith("attendance.")) {
        const data = await attendanceMock.execute(method, params, adminOf(socket));
        if (!/^attendance\.(setup|sessions|session|report|registrations|identity|mine|standup\.(get|preview|session))$/.test(method)) changedTracks();
        return { ok: true, data };
      }
      // The handbook: the real module, as the signed-in preview account.
      if (method.startsWith("handbook.")) {
        const data = await handbooksMock.execute(method, params, adminOf(socket));
        if (!/\.(list|get|tracking)$/.test(method)) changedTracks();
        return { ok: true, data };
      }
      // Work standards: the real warnings module on the sample interns.
      if (method.startsWith("warnings.") || method.startsWith("worklog.")) {
        const data = await workStandards.module.execute(method, params, ADMIN, `mock-${crypto.randomUUID().replaceAll("-", "")}`);
        if (!/\.(get|overview|history|list|mine)$/.test(method) && !(method === "warnings.check" && params.apply !== true)) changedTracks();
        return { ok: true, data };
      }
      const data = await staffRequests[method](params, adminOf(socket));
      // Writes tell open pages to reload, as the real service does.
      if (/^team\.(announcement|milestone)\.(save|delete)$/.test(method)) changedTracks();
      if (/\.(bulkUpdate|update|assign|bookmark|aiReviewRerun|aiReviewBackfill|erase|save|delete)$/.test(method) && method.startsWith("application") || ["applicant.erase", "view.save", "view.delete", "project.create", "project.copyMany", "project.update", "project.removeMember", "task.create", "task.update", "submission.review", "project.delete", "project.assign", "project.plan.save", "team.create", "team.createMany", "team.update", "team.addMembers", "team.removeMember", "team.moveMember", "team.archive", "team.restore", "team.setMentor", "team.assignProject", "team.unassignProject", "team.settings.save", "task.createMany", "certificate.generate", "offer.extendMany", "offer.notifyExpired", "onboarding.approveMany", "onboarding.remindAll"].includes(method)) changedTracks();
      return { ok: true, data };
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
const mockState = () => ({
  ok: true, mock: true, candidate: candidateStage || null, roles: roles().map((role) => role.id), open, admin: signedIn, staff: staffMode, overview: overviewMode, offers: offersMock.mode, offerLatency: offersMock.latency, slack: slackOn, userGroups: slackGroupsAvailable, removalsPaused: slackRemovalsPaused,
  inviteLink: slackLinkState(), autoInvite: slackSettings.autoInvite, email: slackEmailOn,
  windows: Object.fromEntries(roles().map((role) => [role.id, trackWindow(role).phase])),
});

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch(request, server) {
    const { pathname } = new URL(request.url);
    // `/ws/intern` is the internship socket; `/ws` is visitor presence, which only needs to connect.
    if (pathname === "/ws/intern" || pathname === "/ws" || (pathname === "/" && request.headers.get("upgrade"))) return server.upgrade(request, { data: { intern: pathname === "/ws/intern" } }) ? undefined : new Response("Expected a WebSocket.", { status: 426 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
    // Uploads (the test-application resume): accepted and thrown away; nothing is stored or scanned.
    if (request.method === "GET" && pathname.startsWith("/intern/files/FILE-")) {
      const headers = new Headers({ "Content-Type": "application/pdf", "Content-Disposition": "inline; filename=\"Sample_Resume.pdf\"" });
      const origin = request.headers.get("origin");
      if (origin) { headers.set("Access-Control-Allow-Origin", origin); headers.set("Vary", "Origin"); }
      return new Response(SAMPLE_RESUME_PDF, { headers });
    }
    if (request.method === "GET" && pathname === "/intern/files/config") return json(request, { ok: true, data: { directUploads: false } });
    if (request.method === "POST" && pathname === "/intern/files") {
      return request.arrayBuffer().then((body) => body.byteLength > 5 * 1024 * 1024
        ? json(request, { ok: false, error: { code: "INVALID_REQUEST", message: "The file is larger than 5 MB." } }, 400)
        : json(request, { ok: true, data: { id: `ATT-MOCK-${crypto.randomUUID().slice(0, 8)}`, accessToken: crypto.randomUUID(), name: request.headers.get("x-file-name") || "resume.pdf" } }));
    }
    if (request.method === "GET" && pathname === "/intern/public/catalog") return json(request, { ok: true, data: catalog() });
    // A public assignment's page: open, start and hand in with the personal link (the real module).
    const assignmentRoute = request.method === "POST" ? { "/intern/assignments/view": "publicAssignment.view", "/intern/assignments/start": "publicAssignment.start", "/intern/assignments/submit": "publicAssignment.submit" }[pathname] : null;
    if (assignmentRoute) {
      return (async () => {
        try {
          await assignments.ready;
          const body = await request.json().catch(() => ({}));
          const data = await assignments.module.execute(assignmentRoute, body && typeof body === "object" ? body : {}, null, request.headers.get("idempotency-key") || `mock-${crypto.randomUUID().replaceAll("-", "")}`);
          if (assignmentRoute === "publicAssignment.submit") changedTracks();
          return json(request, { ok: true, data });
        } catch (error) {
          return json(request, { ok: false, error: { code: error.code || "INTERNAL", message: error.message || "The preview service failed." } }, error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_REQUEST" ? 400 : 409);
        }
      })();
    }
    // The intake window for the site-wide "applications extended" bar.
    if (request.method === "GET" && pathname === "/intern/public/window") return json(request, { ok: true, data: { ...(({ programEnabled, applicationDeadline, deadlineExtension }) => ({ programEnabled, applicationDeadline, deadlineExtension }))(settings()), roles: roles().map((role) => { const w = trackWindow(role); return { id: role.id, name: role.content.name, phase: w.phase, opensAt: w.opensAt, closesAt: w.closesAt, extension: w.extension }; }) } });
    if (request.method === "POST" && pathname === "/intern/auth/refresh") {
      return signedIn || candidateStage
        ? json(request, { ok: true, data: { account: previewAccount(), token: ADMIN_TOKEN, expiresAt: new Date(Date.now() + 15 * MINUTE).toISOString() } })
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
      if (query.has("candidate")) { const value = query.get("candidate"); candidateStage = CANDIDATE_STAGES.includes(value) ? value : ""; candidate.reset(); }
      // The signed-in candidate's whole project: reviewed, or held back by the handbook or a pause.
      if (candidateStage && query.has("projectReview")) candidate.review(candidateStage, query.get("projectReview"));
      if (candidateStage && query.has("handbookLock")) candidate.lockHandbook(candidateStage, query.get("handbookLock") === "1");
      if (candidateStage && query.has("internPaused")) candidate.pause(candidateStage, query.get("internPaused") === "1");
      if (candidateStage && PERFORMANCE_SITUATIONS.includes(query.get("performance"))) candidate.perform(candidateStage, query.get("performance"));
      if (query.has("slack")) slackOn = query.get("slack") !== "0";
      if (query.has("groups")) slackGroupsAvailable = query.get("groups") !== "0";
      if (query.has("slackswitch")) slackSwitchPending = query.get("slackswitch") !== "0";
      if (query.has("paused")) slackRemovalsPaused = Math.max(0, Math.trunc(Number(query.get("paused"))) || 0);
      if (query.has("link")) setSlackLink(query.get("link"));
      if (query.has("email")) slackEmailOn = query.get("email") !== "0";
      if (query.has("windows")) setWindows(query.get("windows"));
      if (query.has("overview")) overviewMode = query.get("overview") === "empty" ? "empty" : "full";
      if (query.has("staff")) staffMode = Object.hasOwn(STAFF_PERMISSIONS, query.get("staff")) ? query.get("staff") : "admin";
      if (query.has("offers")) offersMock.setMode(query.get("offers"));
      if (query.has("offerDeadline")) offersMock.setDeadline(query.get("offerDeadline"));
      if (query.has("latency")) offersMock.setLatency(query.get("latency"));
      if (query.has("assignment")) return assignments.link(query.get("assignment")).then((link) => json(request, link ? { ok: true, link } : { ok: false, error: "No such sample applicant." }));
      // Tell connected pages to fetch the snapshot again, as the real service does after a change.
      server.publish("intern", JSON.stringify({ type: "event", event: "intern.changed" }));
      return json(request, mockState());
    }
    if (request.method === "GET" && pathname === "/") return json(request, mockState());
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
      void reply(socket, message.method, params).then((result) => socket.send(JSON.stringify({ type: "response", id: message.id, ...result })));
    },
  },
});

/** Stands in for the service's slack-sync job: automatic invites, then "something changed" so pages reload. */
setInterval(() => {
  if (slackAutoInvite()) server.publish("intern", JSON.stringify({ type: "event", event: "intern.changed" }));
}, 30_000);

console.log(`Mock internship service on http://127.0.0.1:${port} — ${roleCount} role${roleCount === 1 ? "" : "s"}, applications ${open ? "open" : "closed"}, preview admin ${signedIn ? "signed in" : "off"}, Slack ${slackOn ? "connected" : "not connected"}.`);
