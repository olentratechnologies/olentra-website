import { afterEach, expect, test } from "bun:test";
import net from "node:net";
import { createStaffRoutes } from "../../src/interfaces/http/staff.routes";
import { isoWeek } from "../../src/modules/checkins/weeks";
import { STAFF_API_READS, type ParamSpec, type ReadRule, type RecordKind } from "../../src/modules/staff-access/read-table";
import { STAFF_API_LIMITS, createStaffApi, type StaffApiItem } from "../../src/modules/staff-access/staff-api";
import { createStaffKeys, type StaffKey } from "../../src/modules/staff-access/staff-keys";
import { createInternshipDomain, DomainError } from "./domain";
import { createMemoryDb } from "./memory-mongo";

// The staff API put together the way the server runs it: the real read table, the real engine and
// the real key store, on the whole internship domain. The database is the in-memory stand-in, and
// every outside service is switched off. Every listed read is made with a regular key and with a
// Test-mode key, and three things are checked: no read writes anything, no read fails in a way
// nobody planned for, and a Test-mode key gets nothing of a real person.
//
// A limit to keep in mind: the in-memory database answers every aggregation with nothing. The
// lists built on one (intern.list, task.list, submission.list, project.list, certificate.list) and
// the counts of insights.staff and team.batches therefore come back empty here, so for those this
// file proves only "writes nothing" and "does not crash", never what they return. project.plan.get
// opens its project through an aggregation as well, so here it always answers "not found".

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PROGRAM = "software-engineer", HANDBOOK = "HBK-1", ASSIGNMENT = "PA-1", MIXED_TEAM = "TEAM-mixed";
const ADMIN = { id: "ACC-admin", name: "Asha Admin", email: "asha.admin@example.com" };
/** A staff member with the built-in Viewer role: project summaries, nothing about applicants. */
const VIEWER = { id: "ACC-viewer", name: "Vik Viewer", email: "vik.viewer@example.com" };

/** One person and the records that belong to them. The record names are the read table's own (RecordKind). */
type Side = Record<RecordKind, string> & { application: string; name: string; email: string; phone: string; city: string; tag: string; certificate: string; standupSession: string };
const side = (tag: string, n: number, name: string, phone: string, city: string): Side => ({
  tag, name, phone, city, email: `${name.toLowerCase().replace(" ", ".")}@example.com`, application: `OL-${uuid(n)}`,
  project: `PRJ-${tag}`, team: `TEAM-${tag}`, task: `TASK-${tag}`, handIn: `PAS-${tag}`, certificate: `OLENTRA-${uuid(100 + n)}`,
  series: `ATS-${tag}`, session: `ATSN-ATS-${tag}-2026-12-01`, standupSession: `ATSN-ATS-TEAM-${tag}-2026-12-01`,
});
/** A real intern, and a test account with exactly the same kinds of records. */
const REAL = side("real", 1, "Riya Kapoor", "+91 00000 11111", "Jaipur"), TEST = side("test", 2, "Tessa Trial", "+91 00000 22222", "Mysuru");
/** A real person brought in from an older system: their id does not look like the ids the portal makes. Invented. */
const OLDER = { application: "APP-2019-0042", name: "Omkar Older", email: "omkar.older@example.com", task: "TASK-older" };
/** What only the real person's records hold. None of it may reach a Test-mode key. */
const REAL_PERSON = [REAL.application, REAL.name, REAL.email, REAL.phone, REAL.city, "real-only"];
const REAL_RECORDS = [REAL.project, REAL.team, REAL.task, REAL.handIn, REAL.certificate, REAL.series, REAL.session, REAL.standupSession];

/** Collection calls that change nothing. Every other call counts as a write, building an index included. */
const READS = new Set(["find", "findOne", "countDocuments", "distinct", "aggregate"]);

/**
 * The whole domain on an in-memory database, with both people seeded and one regular and one
 * Test-mode key issued for the admin. Every collection anything opens is seen here, and every call
 * that is not a plain read is written down.
 */
async function world(options: { mixedTeam?: boolean; nothingSetUp?: boolean; olderPerson?: boolean } = {}) {
  const store = createMemoryDb({ test_staff_keys: ["tokenHash"], test_accounts: ["email"] });
  const opened = new Set<string>(), writes: string[] = [], wrapped = new Map<string, unknown>();
  let sessions = 0, domainCalls = 0, running = 0, most = 0, readTakes = 0;
  let meanwhile: (() => Promise<unknown>) | null = null;
  const db = {
    collection(name: string) {
      opened.add(name);
      if (!wrapped.has(name)) {
        const target: any = store.collection(name);
        wrapped.set(name, new Proxy(target, {
          get(_target, property) {
            const value = target[property];
            if (typeof value !== "function" || READS.has(String(property))) return value;
            return (...args: unknown[]) => { writes.push(`${name.replace(/^test_/, "")}.${String(property)}`); return value.apply(target, args); };
          },
        }));
      }
      return wrapped.get(name);
    },
  };
  const client = { startSession: () => { sessions++; return store.client.startSession(); } };
  const seed = (name: string, docs: Record<string, any>[]) => { opened.add(`test_${name}`); store.seed(`test_${name}`, docs); };
  const now = Date.now(), at = (days: number) => new Date(now + days * 86_400_000).toISOString();

  seed("staff_roles", [{ _id: "admin", name: "Admin", permissions: [] }, { _id: "viewer", name: "Viewer", permissions: ["overview.read", "projects.summary"] }]);
  seed("accounts", [
    { _id: ADMIN.id, role: "company", staffRole: "admin", name: ADMIN.name, email: ADMIN.email, sessionVersion: 1, disabled: false },
    { _id: VIEWER.id, role: "company", staffRole: "viewer", name: VIEWER.name, email: VIEWER.email, sessionVersion: 1, disabled: false },
  ]);
  // Everything below is left out for a test that wants a database where nothing has been set up yet.
  const seedRecords = () => {
    seed("settings", [
      { _id: "program", defaultBatch: "Batch 1", programEnabled: true, onboardingLeadDays: 3, duration: "2 months", onboardingDocuments: [{ id: "id-proof", label: "ID proof", required: true }] },
      { _id: "warnings", mode: "preview", lastRun: { day: "2026-12-01", at: "2026-12-01T05:00:00.000Z", mode: "preview", checked: 1, due: 0, warned: 0, paused: 0, recommended: 0, failed: 0 } },
      { _id: "standups", hostEmail: "host@example.com" },
    ]);
    const content = { name: "Software Engineer Intern", summary: "Build the portal.", gallery: [], seo: { title: "", description: "", keywords: [], applicantCountries: ["India"] } };
    seed("programs", [{ _id: PROGRAM, name: "Software Engineer Intern", status: "published", enabled: true, fee: 0, stipend: 10000, order: 0, version: 1 }]);
    seed("program_content", [{ _id: PROGRAM, draft: content, published: content }]);
    const deliverables = [{ id: "repo", label: "Repository", type: "link" }], criteria = [{ id: "quality", label: "Quality" }];
    seed("public_assignments", [{ _id: ASSIGNMENT, title: "Build a small site", brief: "Build it.", programIds: [PROGRAM], autoSend: true, archived: false, timer: { mode: "sent", hours: 24 }, deliverables, criteria, checklist: [], version: 1, createdAt: new Date(now), updatedAt: new Date(now), updatedByName: ADMIN.name }]);
    seed("handbooks", [{ _id: HANDBOOK, title: "Intern handbook", summary: "", audience: { batches: [], schedules: [], programIds: [] }, requireAck: true, lockWork: true, status: "Published", version: 1, requiredVersion: 1, publishedAt: at(-30), createdAt: at(-31), updatedAt: at(-30), updatedBy: ADMIN.name, draftBody: "Welcome.", draftDirty: false }]);
    seed("handbook_versions", [{ _id: `HBV-${HANDBOOK}-1`, handbookId: HANDBOOK, version: 1, title: "Intern handbook", body: "Welcome.", changeNote: "", important: true, publishedAt: at(-30), publishedByName: ADMIN.name }]);
    seed("resources", [{ _id: "RES-1", title: "Docs", url: "https://example.com/docs", type: "doc", minutes: 10, programIds: [], order: 1 }]);
    seed("message_templates", [{ _id: "TPL-1", name: "Hello", subject: "Hi", body: "Hi {firstName}", updatedOn: at(-1) }]);
    seed("zoom_webhook_events", [{ _id: "ZWE-1", event: "meeting.started", meetingId: "99999999999", status: "applied", receivedAt: new Date(now) }]);

    const terms = { startOn: "2020-01-06", endOn: "2099-12-31", durationLabel: "2 months", workMode: "remote", schedule: "Full-time", stipend: 10000, stipendPeriod: "month", program: "Software Engineer Intern", sentOn: at(-25), issueDate: "2026-11-01" };
    const meetingPolicy = { graceMinutes: 5, minPercent: 80, minMinutes: 0, required: true };
    const meeting = { hostEmail: "host@example.com", startTime: "10:00", durationMinutes: 30, timezone: "Asia/Kolkata", days: ["mon", "tue", "wed", "thu", "fri"], policy: meetingPolicy, active: true, createdAt: at(-40), updatedAt: at(-40), updatedBy: ADMIN.name };
    for (const [index, person] of [REAL, TEST].entries()) {
      // The same records for both; only the real ones carry the words "real-only".
      const only = `${person.tag}-only`, test = person === TEST, offerId = `OFFER-${person.tag}`, internId = `INT-${person.tag}`, fileId = `FILE-${person.tag}`, standup = `ATS-${person.team}`;
      seed("applications", [{
        _id: person.application, name: person.name, email: person.email, programId: PROGRAM, program: "Software Engineer Intern", schedule: "full_time", batch: "Batch 1", status: "Joined", appliedOn: "2026-10-01", version: 1,
        college: "Example College", phone: person.phone, location: person.city, skills: ["React"], bio: `A ${only} bio.`, linkedin: `https://www.linkedin.com/in/${only}`, github: `https://github.com/${only}`, githubAccount: { id: index + 1, login: only, connectedOn: at(-30) },
        // What the Slack sync keeps on an application, and a timeline entry that carries what a staff member typed.
        slackAccount: { id: `U0SLACK${index}`, email: `slack.${only}@example.com`, name: `Slack ${only}`, linkedOn: at(-20), linkedBy: "email" }, slackAccountPrevious: { teamId: "T0SLACKTEAM", account: { id: `U0SLACKOLD${index}` }, switchedOn: at(-21) },
        resumeAttachmentId: fileId, history: [{ id: "HST-1", title: "Application received", detail: "Applied.", date: at(-60) }, { id: "HST-2", title: "Internship offer accepted in person", detail: `A ${only} agreement.`, date: at(-26) }, { id: "HST-3", title: "Interview scheduled", detail: "Interview scheduled for 2026-11-20T04:30:00.000Z.", date: at(-40) }],
        notes: [{ id: "NOTE-1", text: `A ${only} staff note.`, author: ADMIN.name, date: at(-50) }], projectIds: [person.project],
        assignedTo: ADMIN.id, assignedToName: ADMIN.name, accountId: `ACC-${person.tag}`, aiScore: 8.2, aiRecommendation: "Recommended", aiReviewStatus: "done", aiReviewedOn: at(-59), ...(test ? { test: true, testSubmittedBy: ADMIN.id } : {}),
      }]);
      seed("files", [{ _id: fileId, kind: "resume", status: "ready", applicationId: person.application, name: `${only}-resume.pdf`, type: "application/pdf", size: 12345, createdAt: new Date(now - 60 * 86_400_000) }]);
      seed("ai_reviews", [{ _id: person.application, fileId, status: "done", attempts: 1, queuedAt: new Date(now), completedAt: new Date(now), outcome: { status: "done", recommendation: "Recommended", score: 8.2, reason: "", extraction: { method: "text", pages: 1, characters: 2000, warnings: [] }, model: "model", promptVersion: "v1",
        result: { candidate: { name: person.name, email: person.email, phone: person.phone, location: person.city }, education: [], experience: [], projects: [], skills: ["React"], links: [`https://example.com/${only}`], language: "English", scores: {}, score: 8.2, summary: `A ${only} summary.`, strengths: [], concerns: [`The name on the resume (Zara Other) doesn't match the applicant (${person.name}). Check the right file was uploaded.`, "The resume email (zara.other@example.com) differs from the application email."], confidence: 0.9 } } }]);
      seed("email_log", [{ _id: `MAIL-${person.tag}`, applicationId: person.application, to: person.email, label: "Application received", kind: "Application received", source: "outbox", status: "sent", at: new Date(now) }]);
      seed("reviews", [{ _id: `REV-${person.tag}`, applicationId: person.application, reviewerId: ADMIN.id, reviewerName: ADMIN.name, scores: { skills: 4 }, comment: `A ${only} comment.`, total: 4, updatedOn: at(-30) }]);
      const offer = { ...terms, applicationId: person.application, name: person.name, email: person.email, status: "Accepted", decision: "Accepted", decidedOn: at(-25), createdBy: ADMIN.id, message: `A ${only} welcome.` };
      seed("offers", [{ _id: offerId, ...offer, currentVersion: 1 }]);
      seed("offer_versions", [{ _id: `${person.application}:v1`, version: 1, ...offer }]);
      seed("onboarding", [{ _id: `ONB-${person.tag}`, applicationId: person.application, status: "Approved", phone: person.phone, college: "Example College", location: person.city, skills: [], resumeAttachmentId: fileId, acknowledged: true, approvedOn: at(-20), documents: { "id-proof": { attachmentId: `DOC-${person.tag}`, name: `${only}-id.pdf`, status: "Approved", uploadedOn: at(-21) } } }]);
      seed("interns", [{ _id: internId, applicationId: person.application, batch: "Batch 1", joinedOn: "2026-11-01", startOn: "2020-01-06", endOn: "2099-12-31", status: "Active", projectIds: [person.project], revision: 1, mentorId: ADMIN.id, mentorName: ADMIN.name, standing: { level: 1, lastWarningAt: at(-12) } }]);
      seed("warnings", [{ _id: `WRN-${person.tag}`, applicationId: person.application, internId, kind: "warning", level: 1, source: "manual", note: `A ${only} warning note.`, reasons: [{ code: "manual", label: "Warned by the internship team", detail: `A ${only} reason.` }], issuedAt: at(-12), day: "2026-12-01", issuedBy: { id: ADMIN.id, name: ADMIN.name }, status: "active" }]);
      seed("worklogs", [{ _id: `WLG-${person.application}-2026-12-01`, applicationId: person.application, day: "2026-12-01", summary: `A ${only} daily update.`, link: "", hours: 4, taskId: null, taskTitle: "", createdAt: at(-3), updatedAt: at(-3) }]);
      // This week and the weeks either side, so there is a current check-in even if the week turns while the test runs.
      seed("checkins", [-7, 0, 7].map(days => ({ _id: `CHK-${person.tag}-${days}`, applicationId: person.application, week: isoWeek(new Date(now + days * 86_400_000)), done: `A ${only} week.`, blockers: "", mood: 4, submittedOn: at(days), reply: `A ${only} reply.`, repliedBy: ADMIN.id, repliedByName: ADMIN.name, repliedOn: at(days) })));
      seed("teams", [{ _id: person.team, name: `Team ${only}`, nameKey: `team ${only}`, batch: "Batch 1", program: "Software Engineer Intern", members: [person.application], projectIds: [person.project], leadId: person.application, status: "Active", createdOn: at(-20), createdBy: ADMIN.id, mentorId: ADMIN.id, mentorName: ADMIN.name, revision: 1 }]);
      seed("team_memberships", [{ _id: person.application, teamId: person.team }]);
      seed("projects", [{ _id: person.project, name: `A ${only} project`, description: "Tidy the portal.", team: [person.application], teamIds: [person.team], dueOn: "2099-01-01", createdOn: "2026-11-01", progress: 10, status: "In progress", program: "Software Engineer Intern", programId: PROGRAM, handIn: "tasks",
        links: [{ id: "LNK-1", kind: "repository", label: "Repository", url: `https://github.com/example/${only}`, note: "", visibleToInterns: true, access: { [person.application]: { status: "granted", updatedOn: at(-5), updatedBy: ADMIN.id } }, createdOn: at(-20) }] }]);
      seed("tasks", [{ _id: person.task, projectId: person.project, applicationId: person.application, title: `A ${only} task`, description: "Make it sticky.", dueOn: "2099-01-01", required: true, links: [], status: "Under review", createdOn: at(-10), submissionVersion: 1, submittedOn: at(-2), teamId: person.team, teamTaskId: `TEAMTASK-${person.tag}` }]);
      seed("submissions", [{ _id: `SUB-${person.tag}`, taskId: person.task, applicationId: person.application, version: 1, notes: `A ${only} hand-in.`, url: `https://example.com/${only}/work`, attachmentId: null, submittedOn: at(-2), status: "Submitted", feedback: "", reviewedOn: null }]);
      seed("applicant_assignments", [{ _id: person.handIn, assignmentId: ASSIGNMENT, revision: 1, applicationId: person.application, programId: PROGRAM, program: "Software Engineer Intern", name: person.name, email: person.email, test, title: "Build a small site", brief: "Build it.", deliverables, criteria, checklist: [],
        timer: { mode: "sent", hours: 24 }, sentAt: at(-6), sentBy: ADMIN.id, tokenHashes: ["token-hash"], dueAt: at(-5), submission: { repo: `https://github.com/example/${only}-site`, notes: "Done.", submittedAt: at(-5.5), late: false, version: 1 },
        review: { scores: { quality: 4 }, total: 4, max: 5, notes: `A ${only} review note.`, decision: "Qualified", reviewerId: ADMIN.id, reviewerName: ADMIN.name, reviewedAt: at(-4) }, aiScore: 7, aiReadiness: "Ready", aiReviewStatus: "done", aiReviewedOn: at(-5) }]);
      seed("assignment_ai_reviews", [{ _id: person.handIn, assignmentId: ASSIGNMENT, applicationId: person.application, version: 1, status: "done", attempts: 1, queuedAt: new Date(now), completedAt: new Date(now), outcome: { status: "done", readiness: "Ready", score: 7, reason: "",
        result: { summary: `A ${only} hand-in summary.`, strengths: ["Clear README."], concerns: ["No tests."] }, suggestions: { quality: 4 }, facts: { repo: { ok: true, url: `https://github.com/example/${only}-site` }, site: null, video: false, notChecked: [] }, fingerprints: ["a"], model: "model", promptVersion: "v1" } }]);
      seed("handbook_progress", [{ _id: `HBP-${HANDBOOK}-${person.application}`, handbookId: HANDBOOK, applicationId: person.application, openedAt: at(-29), readVersion: 1, readAt: at(-29) }]);
      seed("handbook_acknowledgements", [{ _id: `HBA-${HANDBOOK}-1-${person.application}`, handbookId: HANDBOOK, version: 1, applicationId: person.application, title: "Intern handbook", name: person.name, accountName: person.name, email: person.email, acknowledgedAt: at(-29) }]);
      seed("certificates", [{ _id: `CERT-${person.tag}`, certificateNumber: person.certificate, internId, applicationId: person.application, recipient: person.name, program: "Software Engineer Intern", programId: PROGRAM, issuedOn: "2026-12-01", status: "Issued" }]);
      // One meeting for the batch and one for the team's standup; a test account's meetings are test meetings.
      const audience = test ? "test" : "real";
      seed("attendance_series", [
        { _id: person.series, title: `A ${only} meeting`, eligibility: { batches: [], schedules: [] }, audience, zoomMeetingId: `9999999999${index}`, ...meeting },
        { _id: standup, teamId: person.team, title: `Team ${only} standup`, managed: true, audience, zoomMeetingId: `8888888888${index}`, ...meeting },
      ]);
      for (const [sessionId, seriesId] of [[person.session, person.series], [person.standupSession, standup]] as const) {
        seed("attendance_sessions", [{ _id: sessionId, seriesId, date: "2026-12-01", title: "Standup", zoomMeetingId: "99999999999", timezone: "Asia/Kolkata", startTime: "10:00", durationMinutes: 30, scheduledStartAt: "2026-12-01T04:30:00.000Z", scheduledEndAt: "2026-12-01T05:00:00.000Z",
          policy: meetingPolicy, scheduled: true, status: "Ended", cancel: null, actualStartAt: "2026-12-01T04:30:00.000Z", actualEndAt: "2026-12-01T05:00:00.000Z", syncStatus: "Completed", syncAttempts: 1, finalizedAt: "2026-12-01T06:00:00.000Z", counts: null, unresolvedCount: 0, syncLog: [] }]);
        seed("attendance_records", [{ _id: `ATRC-${sessionId}-${person.application}`, sessionId, seriesId, date: "2026-12-01", applicationId: person.application, member: { name: person.name, email: person.email, batch: "Batch 1", scheduleId: "full_time" }, expected: true, required: true,
          metrics: { firstJoinAt: "2026-12-01T04:31:00.000Z", lastLeaveAt: "2026-12-01T05:00:00.000Z", connectedSeconds: 1740, creditedSeconds: 1740, percent: 97, lateSeconds: 60, connections: 1 }, calculatedStatus: "Present", effectiveStatus: "Present", override: null, corrections: [], flags: [], matchedBy: ["email"] }]);
      }
      seed("attendance_registrations", [{ _id: `ATR-${person.series}-${person.application}`, seriesId: person.series, applicationId: person.application, status: "Registered", email: person.email, registrantId: `registrant-${person.tag}` }]);
    }
    // The portal keeps test accounts and real interns in separate teams. This one mixes them, as a row edited by hand could.
    if (options.mixedTeam) seed("teams", [{ _id: MIXED_TEAM, name: "Team mixed", nameKey: "team mixed", batch: "Batch 1", program: "Software Engineer Intern", members: [REAL.application, TEST.application], projectIds: [], leadId: TEST.application, status: "Active", createdOn: at(-1), createdBy: ADMIN.id, revision: 1 }]);
    // A real person under an id of another shape, and one task of theirs filed under the test account's team, as a row edited by hand could be.
    if (options.olderPerson) {
      seed("applications", [{ _id: OLDER.application, name: OLDER.name, email: OLDER.email, programId: PROGRAM, program: "Software Engineer Intern", schedule: "full_time", batch: "Batch 1", status: "Joined", appliedOn: "2019-06-01", version: 1 }]);
      seed("tasks", [{ _id: OLDER.task, projectId: TEST.project, applicationId: OLDER.application, title: "An older task", dueOn: "2099-01-01", required: true, links: [], status: "Todo", createdOn: at(-9), submissionVersion: 0, teamId: TEST.team, teamTaskId: "TEAMTASK-older" }]);
    }
  };
  if (!options.nothingSetUp) seedRecords();

  // Every outside service is switched off, whatever the shell's environment holds.
  const domain = createInternshipDomain({ db: db as any, client: client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: null, webhookSecret: null, linkKey: null }, assistantModel: null, assistantSpeech: null });
  // One fixed moment for the key store: the "last used" stamp is made at most once a minute, and here that minute never passes.
  const keys = createStaffKeys(domain, { now: () => new Date(now) });
  const issued = { real: await keys.operator.issue({ email: ADMIN.email, label: "Asha · regular key", scope: "real" }), test: await keys.operator.issue({ email: ADMIN.email, label: "Asha · Test-mode key", scope: "test" }) };
  const execute: typeof domain.execute = async (method, params, actor, key) => {
    domainCalls++;
    most = Math.max(most, ++running);
    // The stand-in database answers at once. A real one takes time, and only then do requests overlap.
    try {
      if (readTakes) await Bun.sleep(readTakes);
      // What somebody else does while this read is under way: it happens once, before the read's own answer.
      if (meanwhile) { const happens = meanwhile; meanwhile = null; await happens(); }
      return await domain.execute(method, params, actor, key);
    } finally { running--; }
  };
  const api = createStaffApi({ account: domain.account, execute, collection: domain.collection });
  return {
    domain, keys, api, issued, writes,
    /** Every row of every collection anything has opened. One that holds nothing is left out: opening a collection creates nothing. */
    snapshot: () => structuredClone([...opened].sort().map(name => [name, store.collection(name).rows] as const).filter(([, rows]) => rows.length)),
    sessions: () => sessions,
    domainCalls: () => domainCalls,
    /** The most reads the domain was running at the same moment, since the last call to this. */
    mostAtOnce: () => { const seen = most; most = 0; return seen; },
    /** Makes every read take this long from now on, as a read from a real database would. */
    slowReads: (ms: number) => { readTakes = ms; },
    /** Has this happen once, while the next read is under way: an edit made by somebody else during a request. */
    duringNextRead: (happens: () => Promise<unknown>) => { meanwhile = happens; },
    /** Lets the key store's "last used" stamp land: it is written without being waited for. */
    settle: () => Bun.sleep(0),
  };
}

// ---- Params for each read, taken from the read table ----

/** Ids the Test-mode wall does not check: shared content, or a filter that only narrows a list. */
const otherId = (method: string, name: string, person: Side): string | undefined => ({
  "program.get id": PROGRAM, "handbook.get id": HANDBOOK, "handbook.tracking id": HANDBOOK, "certificate.verify number": person.certificate, "attendance.standup.session sessionId": person.standupSession,
} as Record<string, string>)[`${method} ${name}`] ?? ({ programId: PROGRAM, assignmentId: ASSIGNMENT, projectId: person.project } as Record<string, string>)[name];

/** The seeded id an id param stands for: the person or record the read table says the param names. */
function idFor(method: string, name: string, rule: ReadRule, person: Side): string {
  const named = (rule.test.kind === "person" || rule.test.kind === "record") && rule.test.param === name ? rule.test : rule.testParams?.[name];
  const id = named ? (named.kind === "person" ? person.application : person[named.record]) : otherId(method, name, person);
  if (!id) throw new Error(`This test has no seeded record for "${name}" of ${method}. Seed one and add it to otherId.`);
  return id;
}
/** A value the staff API accepts for a param. */
function sample(method: string, name: string, spec: ParamSpec, rule: ReadRule, person: Side): unknown {
  if (spec.type === "id") return idFor(method, name, rule, person);
  if (spec.type === "text") return "a";
  if (spec.type === "enum") return spec.values[0];
  if (spec.type === "enumList") return [spec.values[0]];
  if (spec.type === "int") return Math.max(spec.min, 1);
  if (spec.type === "bool") return true;
  return spec.type === "day" ? "2026-12-01" : "2026-12-01T00:00:00.000Z";
}
/** The smallest valid params (only what the read requires), or every listed param at once. */
const paramsFor = (method: string, rule: ReadRule, person: Side, every: boolean) =>
  Object.fromEntries((every ? Object.keys(rule.params) : rule.required || []).map(name => [name, sample(method, name, rule.params[name]!, rule, person)]));

const methods = Object.keys(STAFF_API_READS);
/** Reads a Test-mode key must prove something for before the domain is asked. */
const walled = (rule: ReadRule, every: boolean) => rule.test.kind === "person" || rule.test.kind === "record" || (every && rule.testParams !== undefined);

/** What a read is expected to answer: "ok", or the code of the refusal. */
function expected(method: string, rule: ReadRule, scope: "real" | "test", person: Side, every: boolean): string {
  if (scope === "test" && rule.test.kind === "refuse") return "TEST_SCOPE";
  // A Test-mode key asking about the real person: refused before the read, or (a certificate) when the answer turns out to be a real one.
  if (scope === "test" && person === REAL && (walled(rule, every) || rule.test.kind === "verify")) return "TEST_SCOPE";
  // The stand-in runs no aggregation, and this read opens its project through one.
  return method === "project.plan.get" ? "NOT_FOUND" : "ok";
}

type Answer = { outcome: string; text: string };
/** Makes every listed read once and keeps what each answered. Only a refusal worded by the staff API or the portal counts as an answer. */
async function sweep(api: ReturnType<typeof createStaffApi>, key: StaffKey, person: Side, every: boolean) {
  const answers = new Map<string, Answer>();
  for (const [method, rule] of Object.entries(STAFF_API_READS)) {
    try {
      const result = await api.call(key, { method, params: paramsFor(method, rule, person, every) });
      answers.set(method, { outcome: "ok", text: JSON.stringify(result) });
    } catch (error) {
      // Anything else (a TypeError, a database error) is a fault in a handler or in the staff API: let it fail the test, with the method named.
      if (!(error instanceof DomainError)) throw new Error(`${method} (${key.scope} key, ${every ? "every param" : "required params"}) failed unexpectedly: ${String(error)}`, { cause: error });
      answers.set(method, { outcome: error.code, text: error.message });
    }
  }
  return answers;
}
const outcomes = (answers: Map<string, Answer>) => Object.fromEntries([...answers].map(([method, answer]) => [method, answer.outcome]));
const expectedFor = (scope: "real" | "test", person: Side, every: boolean) => Object.fromEntries(Object.entries(STAFF_API_READS).map(([method, rule]) => [method, expected(method, rule, scope, person, every)]));
const holding = (answers: Map<string, Answer>, needles: string[]) => [...answers].filter(([, answer]) => needles.some(needle => answer.text.includes(needle))).map(([method]) => method);

/** Every read, both ways (required params, then every param), with both keys; the Test-mode key also asks about the real person. */
async function readEverything() {
  const w = await world();
  const real = (await w.keys.resolve(w.issued.real.secret))!, test = (await w.keys.resolve(w.issued.test.secret))!;
  await w.settle();
  const before = w.snapshot(), writesBefore = w.writes.length, sessionsBefore = w.sessions();
  const asReal = [await sweep(w.api, real, REAL, false), await sweep(w.api, real, REAL, true)];
  const called = w.domainCalls();
  const asTest = [await sweep(w.api, test, TEST, false), await sweep(w.api, test, TEST, true)];
  const calledForTest = w.domainCalls() - called;
  const asTestAboutReal = [await sweep(w.api, test, REAL, false), await sweep(w.api, test, REAL, true)];
  const calledAboutReal = w.domainCalls() - called - calledForTest;
  return { w, real, test, before, after: w.snapshot(), writes: w.writes.slice(writesBefore), sessions: w.sessions() - sessionsBefore, asReal, asTest, asTestAboutReal, called, calledForTest, calledAboutReal };
}
let everything: ReturnType<typeof readEverything> | null = null;
const read = () => (everything ??= readEverything());

test("the two keys are real staff keys of the seeded admin, and every listed read has a seeded record to ask about", async () => {
  const { real, test, w } = await read();
  expect(real).toMatchObject({ id: w.issued.real.key.id, accountId: ADMIN.id, scope: "real", readOnly: true });
  expect(test).toMatchObject({ id: w.issued.test.key.id, accountId: ADMIN.id, scope: "test", readOnly: true });
  expect(methods).toHaveLength(53);
  // Each read's smallest params are exactly its required ones, each filled with a seeded id.
  for (const [method, rule] of Object.entries(STAFF_API_READS)) {
    for (const person of [REAL, TEST]) expect(Object.keys(paramsFor(method, rule, person, false))).toEqual([...(rule.required || [])]);
    expect(Object.keys(paramsFor(method, rule, TEST, true)).sort()).toEqual(Object.keys(rule.params).sort());
  }
});

test("every listed read, with a regular key and with a Test-mode key, changes nothing in any collection", async () => {
  const { before, after, writes, sessions } = await read();
  // No insert, update, delete or index build was even attempted, and no transaction was opened.
  expect(writes).toEqual([]);
  expect(sessions).toBe(0);
  // And every row of every collection is what it was, the staff keys and the audit log included.
  expect(after.map(([name]) => name)).toEqual(before.map(([name]) => name));
  expect(after).toStrictEqual(before);
  // The comparison covers the collections the reads look at, not an empty database.
  const names = before.map(([name]) => name.replace(/^test_/, ""));
  for (const name of ["accounts", "applications", "interns", "projects", "teams", "tasks", "submissions", "offers", "onboarding", "certificates", "attendance_records", "staff_keys", "staff_audit"]) expect(names).toContain(name);
});

test("every listed read answers, or refuses in words of its own: none fails unexpectedly", async () => {
  const { asReal, asTest, asTestAboutReal, called, calledForTest, calledAboutReal } = await read();
  // readEverything already fails on anything that is not a worded refusal. What is left to check is which refusals there were.
  expect(outcomes(asReal[0]!)).toEqual(expectedFor("real", REAL, false));
  expect(outcomes(asReal[1]!)).toEqual(expectedFor("real", REAL, true));
  expect(outcomes(asTest[0]!)).toEqual(expectedFor("test", TEST, false));
  expect(outcomes(asTest[1]!)).toEqual(expectedFor("test", TEST, true));
  expect(outcomes(asTestAboutReal[0]!)).toEqual(expectedFor("test", REAL, false));
  expect(outcomes(asTestAboutReal[1]!)).toEqual(expectedFor("test", REAL, true));

  // With a regular key, and with a Test-mode key asking about the test account, only one read does not answer (see the note at the top).
  expect(Object.entries(outcomes(asReal[0]!)).filter(([, outcome]) => outcome !== "ok")).toEqual([["project.plan.get", "NOT_FOUND"]]);
  expect(Object.entries(outcomes(asTest[0]!)).filter(([, outcome]) => outcome !== "ok")).toEqual([["email.log", "TEST_SCOPE"], ["email.progress", "TEST_SCOPE"], ["project.plan.get", "NOT_FOUND"]]);

  // The domain was asked once per read with a regular key; a Test-mode key's refused reads never reached it.
  const rules = Object.values(STAFF_API_READS), refused = rules.filter(rule => rule.test.kind === "refuse").length;
  expect(called).toBe(2 * methods.length);
  expect(calledForTest).toBe(2 * (methods.length - refused));
  // About the real person: only reads with nothing to prove are run. certificate.verify is the one judged by its answer, so it is asked too.
  expect(calledAboutReal).toBe([false, true].map(every => rules.filter(rule => rule.test.kind !== "refuse" && !walled(rule, every)).length).reduce((sum, count) => sum + count, 0));
});

test("a Test-mode key gets nothing of the real person from any read, and a regular key nothing of the test account from a list", async () => {
  const { asReal, asTest, asTestAboutReal } = await read();
  // Not the real person's id, name, email, phone or city, and no text only their records hold: in any answer or any refusal.
  for (const answers of [...asTest, ...asTestAboutReal]) expect(holding(answers, REAL_PERSON)).toEqual([]);
  // Asking about the test account, a Test-mode key sends only test ids, so no id of a real record may come back either.
  for (const answers of asTest) expect(holding(answers, REAL_RECORDS)).toEqual([]);

  // The check means something: the same reads do hand the real person to a regular key, and the test account to a Test-mode key.
  const aboutPeople = ["application.list", "application.get", "application.workflow", "offer.list", "offer.versions", "handbook.tracking", "publicAssignment.submissions", "publicAssignment.forApplication", "certificate.verify", "worklog.list", "checkin.list", "warnings.overview", "warnings.history", "team.list", "team.get", "team.tasks", "attendance.session", "attendance.standup.session"];
  expect(holding(asReal[0]!, [REAL.application, REAL.name])).toEqual(expect.arrayContaining(aboutPeople));
  expect(holding(asTest[0]!, [TEST.application, TEST.name])).toEqual(expect.arrayContaining(aboutPeople));
  // In the other direction the lists keep the two apart as well: a regular key's lists hold no test account.
  const lists = Object.entries(STAFF_API_READS).filter(([, rule]) => rule.test.kind === "force").map(([method]) => method);
  expect(holding(asReal[0]!, [TEST.application, TEST.name, TEST.email]).filter(method => lists.includes(method))).toEqual([]);
});

test("without include, phone, location and staff notes stay behind even for a regular key", async () => {
  const { asReal, w, real } = await read();
  // The fixtures hold each of these, and the handlers return them (application.get, the lists, the workflow).
  const notes = [`A ${REAL.tag}-only staff note.`, `A ${REAL.tag}-only comment.`, `A ${REAL.tag}-only review note.`, `A ${REAL.tag}-only reply.`, `A ${REAL.tag}-only warning note.`, `A ${REAL.tag}-only reason.`, `A ${REAL.tag}-only agreement.`];
  for (const answers of asReal) expect(holding(answers, [REAL.phone, REAL.city, ...notes])).toEqual([]);
  // Never-fields: account, file and document ids, token hashes, the Zoom host and meeting ids, the person's Slack account, and whoever a resume named.
  for (const answers of asReal) expect(holding(answers, ["ACC-", "FILE-", "DOC-", "token-hash", "host@example.com", "99999999990", "88888888880", "99999999999", "registrant-", "U0SLACK", "T0SLACK", "slack.real-only@", "Zara Other", "zara.other@"])).toEqual([]);
  // The timeline itself stays, and with it the sentence interview times are read from.
  expect(holding(asReal[0]!, ["Interview scheduled for 2026-11-20T04:30:00.000Z.", "Internship offer accepted in person"])).toEqual(["application.list", "application.get"]);
  // Asked for, on a read about one person, they come back.
  const asked = JSON.stringify((await w.api.call(real, { method: "application.get", params: { id: REAL.application }, include: ["contact", "notes"] })).data);
  expect(asked).toContain(REAL.phone);
  expect(asked).toContain(REAL.city);
  expect(asked).toContain(`A ${REAL.tag}-only staff note.`);
  expect(asked).toContain(`A ${REAL.tag}-only agreement.`);
  expect(asked).not.toContain("U0SLACK");
});

test("a key is told whether a resume and an uploaded document are on record, and never the id of the file", async () => {
  const w = await world();
  const real = (await w.keys.resolve(w.issued.real.secret))!, test = (await w.keys.resolve(w.issued.test.secret))!;
  const about = async (key: StaffKey, person: Side) => {
    const opened = (await w.api.call(key, { method: "application.get", params: { id: person.application } })).data as any;
    const listed = ((await w.api.call(key, { method: "application.list" })).data as any).items.map((row: any) => [row.id, row.hasResume]);
    const workflow = (await w.api.call(key, { method: "application.workflow", params: { applicationId: person.application } })).data as any;
    // The file ids are in the stored rows (FILE-… for the resume, DOC-… for the document), and in nothing that is sent.
    const text = JSON.stringify([opened, listed, workflow]);
    for (const never of ["FILE-", "DOC-", "resumeAttachmentId", "attachmentId"]) expect(text).not.toContain(never);
    return { opened: opened.hasResume, listed, form: workflow.onboarding.hasResume, document: workflow.onboarding.documents["id-proof"] };
  };
  const onRecord = (person: Side) => ({ opened: true, listed: [[person.application, true]], form: true, document: { name: `${person.tag}-only-id.pdf`, status: "Approved", uploadedOn: expect.any(String), hasAttachment: true } });
  expect(await about(real, REAL)).toEqual(onRecord(REAL));
  expect(await about(test, TEST)).toEqual(onRecord(TEST));
  // A test applicant as the seed script makes one has no resume, stored as null: the flag says so. The onboarding form keeps its own.
  await w.domain.collection("applications").updateOne({ _id: TEST.application }, { $set: { resumeAttachmentId: null } });
  expect(await about(test, TEST)).toEqual({ ...onRecord(TEST), opened: false, listed: [[TEST.application, false]] });
});

test("on a database where nothing has been set up yet, no read creates a default or a missing row", async () => {
  // No settings, no internship roles, no people: only the staff accounts and their keys.
  const w = await world({ nothingSetUp: true });
  const real = (await w.keys.resolve(w.issued.real.secret))!, test = (await w.keys.resolve(w.issued.test.secret))!;
  await w.settle();
  const before = w.snapshot(), writesBefore = w.writes.length, sessionsBefore = w.sessions();
  const seen = new Set<string>();
  for (const key of [real, test]) for (const every of [false, true]) for (const answer of (await sweep(w.api, key, REAL, every)).values()) seen.add(answer.outcome);
  expect(w.writes.slice(writesBefore)).toEqual([]);
  expect(w.sessions()).toBe(sessionsBefore);
  expect(w.snapshot()).toStrictEqual(before);
  expect(before.map(([name]) => name)).toEqual(["test_accounts", "test_staff_audit", "test_staff_keys", "test_staff_roles"]);
  // With nothing to find, a read answers with nothing in it, or says in words that the record is not there.
  expect([...seen].sort()).toEqual(["NOT_FOUND", "TEST_SCOPE", "ok"]);
});

test("a team that mixes a test account with a real person never reaches a Test-mode key", async () => {
  const w = await world({ mixedTeam: true });
  const real = (await w.keys.resolve(w.issued.real.secret))!, test = (await w.keys.resolve(w.issued.test.secret))!;
  const refusal = async (request: { method: string; params?: Record<string, unknown> }) => {
    const error = await w.api.call(test, request).then(() => null, caught => caught);
    expect(error).toBeInstanceOf(DomainError);
    return `${error.code}: ${error.message}`;
  };
  // The portal's own Test-mode list counts a team as a test team as soon as one member is a test account,
  // so the list holds this one, with the real person in it. The read runs, and its whole result is dropped.
  let asked = w.domainCalls();
  expect(await refusal({ method: "team.list" })).toMatch(/^TEST_SCOPE: This result holds data from outside Test mode/);
  expect(w.domainCalls()).toBe(asked + 1);
  // Opened by id it is refused before any read: for the staff API every member has to be a test account.
  asked = w.domainCalls();
  for (const request of [{ method: "team.get", params: { id: MIXED_TEAM } }, { method: "team.tasks", params: { id: MIXED_TEAM } }, { method: "attendance.standup.get", params: { teamId: MIXED_TEAM } }, { method: "assignment.suggest", params: { teamId: MIXED_TEAM } }]) {
    expect(await refusal(request)).toMatch(/^TEST_SCOPE: A Test-mode key opens test accounts and their records only/);
  }
  expect(w.domainCalls()).toBe(asked);
  // The test account's own team is still there for the key, and a regular key reads the mixed team as the dashboard does.
  expect(JSON.stringify(await w.api.call(test, { method: "team.get", params: { id: TEST.team } }))).toContain(TEST.name);
  const opened = JSON.stringify(await w.api.call(real, { method: "team.get", params: { id: MIXED_TEAM } }));
  expect(opened).toContain(REAL.name);
  expect(opened).toContain(TEST.name);
});

test("a real person stored under an id of another shape does not reach a Test-mode key through a test team's tasks", async () => {
  const w = await world({ olderPerson: true });
  const real = (await w.keys.resolve(w.issued.real.secret))!, test = (await w.keys.resolve(w.issued.test.secret))!;
  const tasks = { method: "team.tasks", params: { id: TEST.team } };
  // The handler lists every task filed under the team, each with the name of the person it belongs to.
  const forReal = JSON.stringify(await w.api.call(real, tasks));
  expect(forReal).toContain(OLDER.application);
  expect(forReal).toContain(OLDER.name);
  // For a Test-mode key the team passes the check before the read: every member is a test account. The
  // person's id does not look like an application id, so only the key it stands under gives it away
  // in the proof after the read. The read runs, and its whole result is dropped.
  const asked = w.domainCalls();
  const refused = await w.api.call(test, tasks).then(() => null, caught => caught);
  expect(refused).toBeInstanceOf(DomainError);
  expect(`${refused.code}: ${refused.message}`).toMatch(/^TEST_SCOPE: This result holds data from outside Test mode/);
  expect(refused.message).not.toContain(OLDER.name);
  expect(w.domainCalls()).toBe(asked + 1);
  // In a batch only that read is lost, and nothing of the person is in the answer.
  const batch = await w.api.batch(test, [tasks, { method: "team.get", params: { id: TEST.team } }]);
  expect(batch.map(item => item.ok ? "ok" : `${item.status} ${item.error.code}`)).toEqual(["403 TEST_SCOPE", "ok"]);
  for (const marker of [OLDER.application, OLDER.name, OLDER.email]) expect(JSON.stringify(batch)).not.toContain(marker);
  // It was that one task: once it is gone, the same read answers the key with the test account's own tasks.
  await w.domain.collection("tasks").deleteOne({ _id: OLDER.task });
  const answered = JSON.stringify(await w.api.call(test, tasks));
  expect(answered).toContain(TEST.task);
  expect(answered).toContain(TEST.name);
});

test("a key carries its staff member's own role, and a change to the account applies on the next request", async () => {
  const w = await world();
  const accounts = w.domain.collection("accounts"), roles = w.domain.collection("staff_roles");
  const viewer = (await w.keys.resolve((await w.keys.operator.issue({ email: VIEWER.email, label: "Vik · regular key", scope: "real" })).secret))!;
  const admin = (await w.keys.resolve(w.issued.real.secret))!, adminTest = (await w.keys.resolve(w.issued.test.secret))!;
  const refusal = async (promise: Promise<unknown>) => {
    const error = await promise.then(() => null, caught => caught);
    expect(error).toBeInstanceOf(DomainError);
    return `${error.code}: ${error.message}`;
  };
  // The portal's own policy answers, exactly as it does for this person in the dashboard.
  const view = await w.api.whoami(viewer);
  expect(view.staff).toEqual({ name: VIEWER.name, role: "viewer", roleName: "Viewer", admin: false, mentoring: false, permissions: ["overview.read", "projects.summary"] });
  expect(view.methods).toEqual(["program.batches", "insights.staff", "intern.public", "email.progress", "resource.list", "certificate.verify", "project.list"]);
  expect(await refusal(w.api.call(viewer, { method: "application.list" }))).toBe("FORBIDDEN: Your internship staff role does not allow this action.");
  expect(await refusal(w.api.call(viewer, { method: "application.get", params: { id: REAL.application } }))).toBe("FORBIDDEN: Your internship staff role does not allow this action.");
  expect(await refusal(w.api.call(viewer, { method: "email.log" }))).toBe("FORBIDDEN: Internship admin access is required.");
  // What the role may read, it reads. (For a viewer the portal cuts each project down to a summary in
  // the database query itself, which the in-memory stand-in does not do, so the fields are not checked here.)
  expect(JSON.stringify(await w.api.call(viewer, { method: "project.list" }))).toContain(`A ${REAL.tag}-only project`);
  // Test mode is honoured for admins only, so the operator cannot make a Test-mode key for this account.
  expect(await refusal(w.keys.operator.issue({ email: VIEWER.email, label: "Vik · Test-mode key", scope: "test" }))).toMatch(/^FORBIDDEN: Only an admin account can have a test key/);

  // The role is edited, as Staff & Roles does it: the very next request runs with the new permissions.
  await roles.updateOne({ _id: "viewer" }, { $set: { permissions: ["overview.read", "projects.summary", "applications.read"] } });
  await accounts.updateOne({ _id: VIEWER.id }, { $inc: { sessionVersion: 1 } });
  expect((await w.api.whoami(viewer)).methods).toContain("application.list");
  expect(JSON.stringify(await w.api.call(viewer, { method: "application.list" }))).toContain(REAL.name);
  // The account is disabled: the key answers nothing any more, whatever is asked.
  await accounts.updateOne({ _id: VIEWER.id }, { $set: { disabled: true } });
  for (const attempt of [w.api.whoami(viewer), w.api.call(viewer, { method: "program.batches" }), w.api.batch(viewer, [{ method: "program.batches" }])]) expect(await refusal(attempt)).toMatch(/^UNAUTHENTICATED: This key's staff account is disabled or has no role/);
  // Its role is deleted: the same.
  await accounts.updateOne({ _id: VIEWER.id }, { $set: { disabled: false, staffRole: "ROLE-gone" } });
  expect(await refusal(w.api.call(viewer, { method: "program.batches" }))).toMatch(/^UNAUTHENTICATED: /);

  // The admin stops being an admin: the Test-mode key is refused at once, and the regular key reads as the new role.
  expect((await w.api.whoami(adminTest)).staff.admin).toBe(true);
  await accounts.updateOne({ _id: ADMIN.id }, { $set: { staffRole: "viewer" }, $inc: { sessionVersion: 1 } });
  for (const attempt of [w.api.whoami(adminTest), w.api.call(adminTest, { method: "application.list" }), w.api.call(adminTest, { method: "application.get", params: { id: TEST.application } })]) expect(await refusal(attempt)).toMatch(/^FORBIDDEN: A Test-mode key works only while its account is an internship admin/);
  expect((await w.api.whoami(admin)).staff).toMatchObject({ role: "viewer", admin: false });
  expect(await refusal(w.api.call(admin, { method: "email.log" }))).toBe("FORBIDDEN: Internship admin access is required.");
});

// ---- The same, over HTTP ----

const servers: { stop: () => unknown }[] = [];
afterEach(async () => { while (servers.length) await servers.pop()!.stop(); });

/** The staff API on a loopback port of its own (43000-44999, away from every port the stack uses), as the server and scripts/staff-api-local.ts serve it. */
function listen(handle: (request: Request) => Promise<Response>, port: (assigned: number) => void) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const candidate = 43000 + Math.floor(Math.random() * 2000);
    try {
      const server = Bun.serve({ port: candidate, hostname: "127.0.0.1", idleTimeout: 60, maxRequestBodySize: STAFF_API_LIMITS.maxBodyBytes + 16 * 1024, fetch: request => handle(request) });
      servers.push({ stop: () => server.stop(true) });
      port(candidate);
      return `http://127.0.0.1:${candidate}/staff/v1`;
    } catch { /* taken: try another */ }
  }
  throw new Error("No free port for the test between 43000 and 44999.");
}

/** One request written by hand, for what `fetch` will not send: another Host, or none. Returns the status code. */
function rawStatus(port: number, lines: string[]) {
  return new Promise<number>((resolve, reject) => {
    let answer = "";
    const socket = net.connect(port, "127.0.0.1", () => { socket.write(`${lines.join("\r\n")}\r\nConnection: close\r\n\r\n`); });
    socket.setEncoding("utf8");
    socket.on("data", chunk => { answer += chunk; });
    socket.on("close", () => resolve(Number(/^HTTP\/1\.[01] (\d{3})/.exec(answer)?.[1])));
    socket.on("error", reject);
  });
}

test("over HTTP, with keys from the key store: the reads answer, a write is refused, the only write is each key's last-used stamp, and a revoked key stops at once", async () => {
  const w = await world();
  let routes!: ReturnType<typeof createStaffRoutes>;
  let port = 0;
  const base = listen(request => routes.handle(request), assigned => { port = assigned; routes = createStaffRoutes({ resolveKey: w.keys.resolve, api: w.api, port }); });
  const send = async (secret: string | null, path: string, body?: unknown) => {
    const response = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    return { status: response.status, body: await response.json() as any };
  };
  const real = w.issued.real.secret, test = w.issued.test.secret;
  const before = w.snapshot(), writesBefore = w.writes.length;

  // No key, a made-up key and an agent key are all turned away.
  for (const secret of [null, `osk_${"a".repeat(43)}`, `olk_${"a".repeat(43)}`]) expect(await send(secret, "/whoami")).toMatchObject({ status: 401, body: { ok: false, error: { code: "UNAUTHENTICATED" } } });

  // A valid key does not help a request that names another host (a web page reaching this port through
  // a name that points at this machine), names a web page as its source, or names no host at all.
  const head = [`GET /staff/v1/whoami HTTP/1.1`, `Authorization: Bearer ${real}`];
  expect(await rawStatus(port, [...head, `Host: 127.0.0.1:${port}`])).toBe(200);
  expect(await rawStatus(port, [...head, `Host: localhost:${port}`])).toBe(200);
  expect(await rawStatus(port, [...head, `Host: rebind.example.com:${port}`])).toBe(403);
  expect(await rawStatus(port, [...head, `Host: 127.0.0.1:${port + 1}`])).toBe(403);
  expect(await rawStatus(port, [...head, `Host: 127.0.0.1:${port}`, "Origin: https://example.com"])).toBe(403);
  // With no Host at all the request is refused as well (by Bun itself, before the staff API sees it).
  expect([400, 403]).toContain(await rawStatus(port, head));

  const who = await send(real, "/whoami");
  expect(who).toMatchObject({ status: 200, body: { ok: true, data: { key: { id: w.issued.real.key.id, scope: "real", readOnly: true }, staff: { name: ADMIN.name, role: "admin", admin: true } } } });
  expect(who.body.data.methods).toEqual(methods);
  // A Test-mode key is told which reads it would be refused.
  expect((await send(test, "/whoami")).body.data.methods).toEqual(methods.filter(method => STAFF_API_READS[method]!.test.kind !== "refuse"));
  // Nothing about the key's secret or the account's id is given out.
  expect(JSON.stringify(who.body)).not.toContain(ADMIN.id);
  expect(JSON.stringify(who.body)).not.toContain(real.slice(-8));

  // One list read: each key gets its own people and none of the other's.
  const list = async (secret: string) => JSON.stringify((await send(secret, "/call", { method: "application.list", params: { pageSize: 50 } })).body);
  const forReal = await list(real), forTest = await list(test);
  expect(forReal).toContain(REAL.application);
  expect(forReal).not.toContain(TEST.application);
  expect(forTest).toContain(TEST.application);
  for (const marker of REAL_PERSON) expect(forTest).not.toContain(marker);
  // A Test-mode key cannot open the real person by id; a regular key can.
  expect(await send(test, "/call", { method: "application.get", params: { id: REAL.application } })).toMatchObject({ status: 403, body: { ok: false, error: { code: "TEST_SCOPE" } } });
  expect(await send(real, "/call", { method: "application.get", params: { id: REAL.application } })).toMatchObject({ status: 200, body: { ok: true, data: { id: REAL.application, name: REAL.name } } });
  // One page of a list that has no pages of its own.
  expect(await send(real, "/call", { method: "handbook.tracking", params: { id: HANDBOOK }, slice: { offset: 0, limit: 1 } })).toMatchObject({ status: 200, body: { ok: true, slice: { offset: 0, limit: 1, total: 1 } } });

  // Writes are not on the list, whatever the key: refused without the domain being asked.
  const asked = w.domainCalls();
  for (const secret of [real, test]) {
    expect(await send(secret, "/call", { method: "application.update", params: { id: TEST.application, status: "Rejected" } })).toMatchObject({ status: 403, body: { ok: false, error: { code: "FORBIDDEN", message: "This is not available through the read-only staff API." } } });
    expect(await send(secret, "/call", { method: "application.list", params: { testMode: false } })).toMatchObject({ status: 400, body: { error: { code: "INVALID_REQUEST" } } });
  }
  expect(w.domainCalls()).toBe(asked);

  // Every listed read in batches of 16, as the admin MCP server sends them.
  const batches = async (secret: string, scope: "real" | "test", person: Side) => {
    const answered: Record<string, string> = {}, bodies: string[] = [];
    for (let start = 0; start < methods.length; start += STAFF_API_LIMITS.maxBatch) {
      const names = methods.slice(start, start + STAFF_API_LIMITS.maxBatch);
      const { status, body } = await send(secret, "/batch", { calls: names.map(method => ({ method, params: paramsFor(method, STAFF_API_READS[method]!, person, false) })) });
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      (body.data.results as StaffApiItem[]).forEach((item, index) => { answered[names[index]!] = item.ok ? "ok" : `${item.status} ${item.error.code}`; });
      bodies.push(JSON.stringify(body));
    }
    const status = { ok: "ok", NOT_FOUND: "404 NOT_FOUND", TEST_SCOPE: "403 TEST_SCOPE" } as Record<string, string>;
    expect(answered).toEqual(Object.fromEntries(Object.entries(expectedFor(scope, person, false)).map(([method, outcome]) => [method, status[outcome]!])));
    return bodies.join("\n");
  };
  expect(await batches(real, "real", REAL)).toContain(REAL.application);
  const aboutTest = await batches(test, "test", TEST), aboutReal = await batches(test, "test", REAL);
  for (const marker of REAL_PERSON) expect(aboutTest + aboutReal).not.toContain(marker);
  expect(aboutTest).toContain(TEST.application);

  // All of that wrote one thing: when each key was last used. Nothing else was even attempted.
  await w.settle();
  expect(w.writes.slice(writesBefore)).toEqual(["staff_keys.updateOne", "staff_keys.updateOne"]);
  const withoutStamp = (rows: ReturnType<typeof w.snapshot>) => rows.map(([name, list]) => [name, name === "test_staff_keys" ? list.map(({ lastUsedAt: _lastUsedAt, ...row }) => row) : list]);
  expect(withoutStamp(w.snapshot())).toStrictEqual(withoutStamp(before));
  expect((await w.keys.operator.list()).map(key => key.lastUsedAt instanceof Date)).toEqual([true, true]);

  // Revoked by the operator: the very next request with that key is refused, and the other key still works.
  await w.keys.operator.revoke({ id: w.issued.real.key.id });
  expect(await send(real, "/whoami")).toMatchObject({ status: 401, body: { ok: false, error: { code: "UNAUTHENTICATED" } } });
  expect(await send(real, "/call", { method: "application.list" })).toMatchObject({ status: 401 });
  expect((await send(test, "/whoami")).status).toBe(200);
});

/** The staff API over HTTP for one world, with the key store given (or the world's own). */
function serve(w: Awaited<ReturnType<typeof world>>, resolveKey = w.keys.resolve, api = w.api) {
  let routes!: ReturnType<typeof createStaffRoutes>;
  const base = listen(request => routes.handle(request), port => { routes = createStaffRoutes({ resolveKey, api, port }); });
  return async (secret: string | null, path: string, body?: unknown) => {
    const response = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, challenge: response.headers.get("www-authenticate"), body: await response.json() as any };
  };
}

test("a search made of pattern characters answers at its longest, and one too long or with a control character is refused as a bad request, never as a database failure", async () => {
  const w = await world();
  const send = serve(w), real = w.issued.real.secret;
  const read = (method: string, params: Record<string, unknown>) => send(real, "/call", { method, params });
  for (const [method, name] of [["application.list", "search"], ["application.list", "query"], ["team.list", "search"], ["team.unassigned", "search"]] as const) {
    // These handlers cut the escaped text at 120, so 60 is the longest that can never end in half an escape.
    for (const value of [`${"a".repeat(59)}.`, ".".repeat(60), `${"a".repeat(59)}\\`, "(".repeat(60)]) expect(`${method} ${name}: ${(await read(method, { [name]: value })).status}`).toBe(`${method} ${name}: 200`);
    for (const value of [`${"a".repeat(119)}.`, `${"a".repeat(60)}.`, "a\u0000b", "tara\nbose"]) {
      expect(await read(method, { [name]: value })).toMatchObject({ status: 400, body: { ok: false, error: { code: "INVALID_REQUEST", message: `"${name}" must be text of at most 60 characters, on one line and without control characters.` } } });
    }
  }
  // The other searches are cut before they are escaped, and take their 120 characters.
  for (const method of ["offer.list", "intern.list", "task.list", "submission.list", "project.list", "certificate.list"]) expect(`${method}: ${(await read(method, { search: `${"a".repeat(119)}.` })).status}`).toBe(`${method}: 200`);
  expect((await read("email.log", { q: `${"a".repeat(119)}.` })).status).toBe(200);
  // A search that finds the person still finds them.
  expect(JSON.stringify((await read("application.list", { search: REAL.name })).body)).toContain(REAL.application);
});

test("six batches at once from one key are still six reads at a time", async () => {
  const w = await world();
  const send = serve(w), real = w.issued.real.secret, test = w.issued.test.secret;
  const calls = Array.from({ length: STAFF_API_LIMITS.maxBatch }, (_, index) => ({ method: index % 2 ? "offer.list" : "application.list", params: { page: 1 } }));
  w.slowReads(3);
  w.mostAtOnce();
  // As many requests as the routes let one key have in flight, each a full batch.
  const answers = await Promise.all(Array.from({ length: STAFF_API_LIMITS.maxInFlight }, () => send(real, "/batch", { calls })));
  expect(answers.map(answer => answer.status)).toEqual(Array.from({ length: 6 }, () => 200));
  expect(answers.every(answer => answer.body.data.results.length === 16 && answer.body.data.results.every((item: StaffApiItem) => item.ok))).toBe(true);
  // 96 reads were made, never more than six of them together.
  expect(w.mostAtOnce()).toBe(STAFF_API_LIMITS.maxInFlight);
  // A second key of the same person has six places of its own, as whoami tells each of them.
  await Promise.all([send(real, "/batch", { calls }), send(test, "/batch", { calls })]);
  expect(w.mostAtOnce()).toBe(2 * STAFF_API_LIMITS.maxInFlight);
  expect((await send(real, "/whoami")).body.data.limits).toMatchObject({ maxInFlight: 6, maxBatch: 16, readsPerMinute: 300 });
});

test("a key revoked while its request runs gets nothing of what was read", async () => {
  const w = await world();
  // The operator revokes the key from another process while the read is under way.
  let revokeDuringRead = false;
  const api = { ...w.api, call: async (key: StaffKey, request: unknown) => { const result = await w.api.call(key, request); if (revokeDuringRead) await w.keys.operator.revoke({ id: key.id }); return result; } };
  const send = serve(w, w.keys.resolve, api), real = w.issued.real.secret;
  const list = { method: "application.list", params: { pageSize: 50 } };
  expect(JSON.stringify((await send(real, "/call", list)).body)).toContain(REAL.application);
  revokeDuringRead = true;
  const dropped = await send(real, "/call", list);
  expect(dropped).toEqual({ status: 401, challenge: "Bearer realm=\"olentra-staff\"", body: { ok: false, error: { code: "UNAUTHENTICATED", message: "This staff key was revoked or expired while the request ran, so nothing was returned. Send a key that is still valid." } } });
  // And it stays refused, while the person's other key works on.
  expect((await send(real, "/whoami")).status).toBe(401);
  expect((await send(w.issued.test.secret, "/whoami")).status).toBe(200);
});

/**
 * The same routes with no listener at all: each request is handed to them directly. The port is
 * only the name the routes expect in a request's address, and nothing is opened on it.
 */
function handOver(w: Awaited<ReturnType<typeof world>>) {
  const port = 43210, routes = createStaffRoutes({ resolveKey: w.keys.resolve, api: w.api, port });
  return async (secret: string, path: string, body?: unknown) => {
    const response = await routes.handle(new Request(`http://127.0.0.1:${port}/staff/v1${path}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${secret}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { status: response.status, challenge: response.headers.get("www-authenticate"), body: await response.json() as any };
  };
}

test("a staff member whose access changes while their request runs is told to ask again, and the same key answers when asked again", async () => {
  const w = await world();
  const send = handOver(w), real = w.issued.real.secret, test = w.issued.test.secret;
  const accounts = w.domain.collection("accounts");
  const list = { method: "application.list", params: { pageSize: 50 } }, projects = { method: "project.list" };
  const askAgain = { status: 409, challenge: null, body: { ok: false, error: { code: "CONFLICT", message: "This staff account's access changed while the request ran, so nothing was returned. Ask again." } } };
  // What Staff & Roles does to every account of a role when the role's permissions are edited.
  const roleEdited = () => accounts.updateOne({ _id: ADMIN.id }, { $inc: { sessionVersion: 1 } });

  // The edit lands while the read is under way: nothing of the read is returned. It is not a failed sign-in,
  // so there is no challenge, and the same request sent again is answered.
  w.duringNextRead(roleEdited);
  expect(await send(real, "/call", list)).toEqual(askAgain);
  const again = await send(real, "/call", list);
  expect(again.status).toBe(200);
  expect(JSON.stringify(again.body)).toContain(REAL.application);
  // A batch is dropped whole, and answered whole when it is sent again.
  w.duringNextRead(roleEdited);
  expect(await send(real, "/batch", { calls: [list, { method: "program.batches" }] })).toEqual(askAgain);
  expect(((await send(real, "/batch", { calls: [list, { method: "program.batches" }] })).body.data.results as StaffApiItem[]).map(item => item.ok)).toEqual([true, true]);
  // The same for a Test-mode key, as long as its account is still an admin.
  w.duringNextRead(roleEdited);
  expect(await send(test, "/call", list)).toEqual(askAgain);
  expect(JSON.stringify((await send(test, "/call", list)).body)).toContain(TEST.application);

  // The admin is given the Viewer role meanwhile. For the Test-mode key asking again would not help, and it is told why.
  w.duringNextRead(() => accounts.updateOne({ _id: ADMIN.id }, { $set: { staffRole: "viewer" }, $inc: { sessionVersion: 1 } }));
  expect(await send(test, "/call", list)).toEqual({ status: 403, challenge: null, body: { ok: false, error: { code: "FORBIDDEN", message: "A Test-mode key works only while its account is an internship admin. Use a regular key, or ask an admin to restore the role." } } });
  // The regular key now reads as a viewer.
  expect(await send(real, "/call", list)).toMatchObject({ status: 403, body: { ok: false, error: { code: "FORBIDDEN" } } });
  expect((await send(real, "/call", projects)).status).toBe(200);
  // The account is disabled meanwhile: that is a failed sign-in, with its challenge, and it stays one.
  w.duringNextRead(() => accounts.updateOne({ _id: ADMIN.id }, { $set: { disabled: true } }));
  expect(await send(real, "/call", projects)).toEqual({ status: 401, challenge: "Bearer realm=\"olentra-staff\"", body: { ok: false, error: { code: "UNAUTHENTICATED", message: "This key's staff account was disabled or lost its role while the request ran, so nothing was returned. Ask an internship admin to restore the account." } } });
  expect(await send(real, "/call", projects)).toMatchObject({ status: 401, challenge: "Bearer realm=\"olentra-staff\"", body: { ok: false, error: { code: "UNAUTHENTICATED" } } });
});

test("made-up keys cannot send the database a read each: after 120 in a minute new values wait, and a key in use never does", async () => {
  const w = await world();
  let clock = Date.now(), lookups = 0;
  // A key store of this test's own on the same database, with a clock that can be moved and its lookups counted.
  const keysRead = w.domain.collection("staff_keys"), counted = new Proxy(keysRead, { get: (target: any, name) => name === "findOne" ? (...args: unknown[]) => { lookups++; return target.findOne(...args); } : target[name] });
  const keys = createStaffKeys({ ...w.domain, collection: (name: string) => name === "staff_keys" ? counted : w.domain.collection(name) }, { now: () => new Date(clock) });
  const send = serve(w, keys.resolve), real = w.issued.real.secret, test = w.issued.test.secret;
  const madeUp = (n: number) => `osk_${String(n).padStart(43, "0")}`;
  expect((await send(real, "/whoami")).status).toBe(200);
  clock += 60_000;
  lookups = 0;
  const statuses: Record<number, number> = {};
  for (let n = 0; n < 300; n++) { const { status } = await send(madeUp(n), "/whoami"); statuses[status] = (statuses[status] || 0) + 1; }
  // 120 were looked up and found unknown; the other 180 were told to wait, without a read.
  expect(statuses).toEqual({ 401: 120, 429: 180 });
  expect(lookups).toBe(120);
  const waiting = await send(madeUp(999), "/whoami");
  expect(waiting).toEqual({ status: 429, challenge: null, body: { ok: false, error: { code: "RATE_LIMITED", message: "Too many unknown staff keys were tried in the last minute, so new sign-ins are paused. Wait a minute, then send your key again." } } });
  // The key that was in use before the flood is not slowed: each request reads it twice, arriving and before the answer leaves.
  for (let round = 0; round < 3; round++) expect((await send(real, "/call", { method: "program.batches" })).status).toBe(200);
  expect(lookups).toBe(126);
  // A valid key not used since the server started waits with the unknown ones, for at most the rest of the minute.
  expect((await send(test, "/whoami")).status).toBe(429);
  clock += 60_000;
  expect((await send(test, "/whoami")).status).toBe(200);
  expect((await send(real, "/whoami")).status).toBe(200);
});

