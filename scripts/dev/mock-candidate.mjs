// A synthetic candidate for previewing the intern portal (/intern/portal/*) with no real data.
// One made-up person, "Ananya Iyer", at a chosen stage of the internship:
//   applied     application under review, interview booked
//   offer       selected, an offer waiting for her decision
//   onboarding  offer accepted, onboarding started (draft)
//   review      onboarding submitted, waiting for approval
//   active      an active intern: projects, tasks, attendance, handbook, check-ins
//   completed   internship complete, certificate issued
// Shapes follow the real service (command-dispatcher intern.snapshot `my`, and each *.mine method).
// Writes change this in-memory copy only; nothing is sent anywhere.

import { mockPerformance } from "./mock-performance.mjs";

export const CANDIDATE_STAGES = ["applied", "offer", "onboarding", "review", "active", "completed"];

const DAY = 86_400_000;
const IST = "Asia/Kolkata";
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const civil = (offsetDays = 0) => new Date(Date.now() + offsetDays * DAY).toLocaleDateString("en-CA", { timeZone: IST });
const isoWeek = () => {
  const date = new Date(Date.now());
  const day = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((date - firstThursday) / DAY - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
};

const APP_ID = "OL-MOCK-CAND-01";
const ACCOUNT = Object.freeze({ id: "ACC-MOCK-CAND-01", role: "intern", name: "Ananya Iyer", email: "ananya.iyer@example.com", applicationId: APP_ID, applicationIds: [APP_ID], sessionVersion: 1 });

const HANDBOOK_BODY = `# How the internship works

Welcome to Olentra. This handbook explains how we work together.

## Your week
- A **stand-up** every weekday at 10:00 IST (camera optional).
- A short **daily update** before you log off.
- A **weekly check-in** every Friday.

## Tasks and reviews
Start a task when you begin it, and submit your work with a link. Your mentor reviews it within two working days.

## Getting help
Message the team from the portal, or write to intern.support@example.com.`;

function freshState(stage, role) {
  const program = role?.name || "Software Engineer Intern", programId = role?.id || "software-engineer";
  const offered = ["offer", "onboarding", "review", "active", "completed"].includes(stage);
  const accepted = ["onboarding", "review", "active", "completed"].includes(stage);
  const joined = ["active", "completed"].includes(stage);
  const completed = stage === "completed";
  const startOffset = completed ? -64 : joined ? -18 : 9;
  const status = completed || joined ? "Joined" : accepted ? "Selected" : offered ? "Selected" : "Under Review";
  const history = [
    { id: "HST-1", title: "Application received", detail: `Applied to ${program}.`, date: iso(-40 * DAY) },
    { id: "HST-2", title: "Moved to Under Review", detail: "Your application is being reviewed.", date: iso(-36 * DAY) },
    ...(offered ? [{ id: "HST-3", title: "Shortlisted", detail: "Interview scheduled.", date: iso(-31 * DAY) }, { id: "HST-4", title: "Selected", detail: "Congratulations! Your offer is on its way.", date: iso(-28 * DAY) }] : []),
    ...(accepted ? [{ id: "HST-5", title: "Offer accepted", detail: "You accepted your internship offer.", date: iso(-26 * DAY) }] : []),
    ...(joined ? [{ id: "HST-6", title: "Joined", detail: "Your onboarding was approved.", date: iso(startOffset * DAY) }] : []),
  ];
  const application = {
    id: APP_ID, name: ACCOUNT.name, email: ACCOUNT.email, programId, program, schedule: "part_time", workMode: "remote", duration: "2 months",
    appliedOn: civil(-40), status, initials: "AI", avatarColor: "#d9e5fb", college: "Anna University, Chennai", phone: "+91 90000 00000", location: "Chennai, India",
    skills: ["React", "TypeScript", "Node.js", "SQL"], linkedin: "https://www.linkedin.com/in/example-ananya", videoUrl: "", hasVideo: false, github: "https://github.com/example-ananya",
    bio: "Final-year computer science student who enjoys building clean, accessible web apps.", resumeAttachmentId: "ATT-MOCK-RESUME", projectIds: joined ? ["PRJ-MOCK-C1", "PRJ-MOCK-C2", "PRJ-MOCK-C3"] : [], source: "Website", version: 4, history,
    ...(joined ? { githubAccount: { id: 4242, login: "example-ananya", connectedOn: iso(-15 * DAY) } } : {}),
  };
  const offerSnapshot = {
    applicationId: APP_ID, startOn: civil(startOffset), endOn: civil(startOffset + 61), duration: { quantity: 2, unit: "months" }, durationLabel: "2 calendar months", configRevision: 1,
    workMode: "remote", schedule: "Part-time", expiresOn: stage === "offer" ? iso(3 * DAY) : iso(-24 * DAY), name: ACCOUNT.name, email: ACCOUNT.email, college: application.college, program,
    stipend: 0, stipendPeriod: "month", message: "We loved your portfolio and can’t wait to build with you.", issueDate: civil(-28),
  };
  const offer = offered ? { id: "OFFER-MOCK-C1", ...offerSnapshot, version: 1, reason: "", sentOn: iso(-28 * DAY), createdBy: "STAFF-MOCK", status: accepted ? "Accepted" : "Sent", currentVersion: 1, latestVersion: 1, revision: 1, ...(accepted ? { decidedOn: iso(-26 * DAY) } : {}) } : null;
  const onboarding = accepted
    ? { id: "ONB-MOCK-C1", applicationId: APP_ID, phone: application.phone, college: application.college, location: application.location, skills: application.skills, resumeAttachmentId: application.resumeAttachmentId,
      acknowledged: stage !== "onboarding", status: stage === "onboarding" ? "Draft" : stage === "review" ? "Submitted" : "Approved",
      ...(stage !== "onboarding" ? { submittedOn: iso(-22 * DAY) } : {}), ...(joined ? { approvedOn: iso((startOffset - 1) * DAY) } : {}),
      documents: { "college-id": { attachmentId: "ATT-MOCK-ID", name: "college-id.pdf", status: joined ? "Approved" : "Submitted", uploadedOn: iso(-23 * DAY) } } }
    : { applicationId: APP_ID, status: "Not started", acknowledged: false };
  const intern = joined ? { id: "INT-MOCK-C1", applicationId: APP_ID, batch: "Dec 2026", joinedOn: civil(startOffset), startOn: civil(startOffset), endOn: civil(startOffset + 61), offerVersion: 1, duration: offerSnapshot.duration, durationLabel: offerSnapshot.durationLabel, status: completed ? "Completed" : "Active", projectIds: ["PRJ-MOCK-C1", "PRJ-MOCK-C2", "PRJ-MOCK-C3"], revision: 1, mentorId: "STAFF-MOCK-M", mentorName: "Rahul Menon", ...(completed ? { completedOn: civil(-2) } : {}) } : null;
  const link = (id, kind, label, url, extra = {}) => ({ id, kind, label, url, note: "", visibleToInterns: true, createdOn: iso(-15 * DAY), ...extra });
  const projects = joined ? [
    { id: "PRJ-MOCK-C1", name: "Customer support portal", description: "A self-service help centre where customers can search answers and raise tickets.", team: [APP_ID], dueOn: civil(completed ? -5 : 24), createdOn: iso(-17 * DAY), art: "planet", progress: completed ? 100 : 46, status: completed ? "Completed" : "In progress", program, programId, hasPlan: true, memberCount: 4,
      links: [link("LNK-1", "repository", "GitHub repository", "https://github.com/example-org/support-portal", { myAccess: "granted", myRole: "push", automatic: true }), link("LNK-2", "design", "Figma designs", "https://www.figma.com/file/example"), link("LNK-3", "board", "Task board", "https://example.com/board")] },
    { id: "PRJ-MOCK-C2", name: "Analytics dashboard", description: "Charts for weekly sign-ups, retention and revenue for the internal team.", team: [APP_ID], dueOn: civil(completed ? -3 : 38), createdOn: iso(-10 * DAY), art: "planet", progress: completed ? 100 : 15, status: completed ? "Completed" : "Planning", program, programId, hasPlan: false, memberCount: 3,
      links: [link("LNK-4", "docs", "Project brief", "https://example.com/brief")] },
    // Submitted whole: it has no tasks, only the project itself.
    { id: "PRJ-MOCK-C3", name: "Supermarket website", description: "An online supermarket with a product list, a cart and a checkout page.", team: [APP_ID], dueOn: civil(completed ? -2 : 1), createdOn: iso(-3 * DAY), art: "planet", progress: completed ? 100 : 0, status: completed ? "Completed" : "In progress", program, programId, links: [], hasPlan: true, handIn: "project" },
  ] : [];
  const task = (id, projectId, title, statusValue, dueIn, extra = {}) => ({ id, projectId, applicationId: APP_ID, title, description: `${title}. Follow the acceptance criteria in the project plan and open a pull request.`, dueOn: civil(dueIn), required: true, links: [], status: completed ? "Approved" : statusValue, createdOn: iso(-14 * DAY), submissionVersion: 0, reminderAfterDays: 2, ...extra });
  const tasks = joined ? [
    task("TASK-MOCK-1", "PRJ-MOCK-C1", "Set up the project and run it locally", "Approved", -12, { startedOn: iso(-14 * DAY), reviewedOn: iso(-11 * DAY), submissionVersion: 1 }),
    task("TASK-MOCK-2", "PRJ-MOCK-C1", "Build the help-article search page", "Under review", -1, { startedOn: iso(-8 * DAY), submissionVersion: 1 }),
    task("TASK-MOCK-3", "PRJ-MOCK-C1", "Add the raise-a-ticket form with validation", "Changes requested", 2, { startedOn: iso(-6 * DAY), submissionVersion: 1 }),
    task("TASK-MOCK-4", "PRJ-MOCK-C1", "Write tests for the ticket API", "In progress", 5, { startedOn: iso(-2 * DAY) }),
    task("TASK-MOCK-5", "PRJ-MOCK-C2", "Sketch the dashboard layout", "Todo", 9),
    task("TASK-MOCK-6", "PRJ-MOCK-C2", "Connect the sign-ups chart to sample data", "Todo", 16, { required: false }),
    task("TASK-MOCK-7", "PRJ-MOCK-C3", "Submit project: Supermarket website", "Todo", completed ? -2 : 1, { kind: "project", description: "" }),
  ] : [];
  const submissions = joined ? [
    { id: "SUB-MOCK-1", taskId: "TASK-MOCK-1", applicationId: APP_ID, version: 1, notes: "Project runs locally; added a short README section.", url: "https://github.com/example-org/support-portal/pull/3", attachmentId: null, submittedOn: iso(-12 * DAY), status: "Approved", feedback: "Clean setup, thanks for documenting it.", reviewedOn: iso(-11 * DAY) },
    { id: "SUB-MOCK-2", taskId: "TASK-MOCK-2", applicationId: APP_ID, version: 1, notes: "Search with debounced input and keyboard navigation.", url: "https://github.com/example-org/support-portal/pull/7", attachmentId: null, submittedOn: iso(-1 * DAY), status: completed ? "Approved" : "Submitted", feedback: "", reviewedOn: null },
    { id: "SUB-MOCK-3", taskId: "TASK-MOCK-3", applicationId: APP_ID, version: 1, notes: "Form with inline errors.", url: "https://github.com/example-org/support-portal/pull/9", attachmentId: null, submittedOn: iso(-3 * DAY), status: completed ? "Approved" : "Changes requested", feedback: "Nice start. Please show the error summary at the top for screen readers and keep the typed values after a failed submit.", reviewedOn: iso(-2 * DAY) },
  ] : [];
  const certificates = completed ? [{ id: "CERT-MOCK-C1", certificateNumber: "OLENTRA-2026-MOCK-0142", internId: "INT-MOCK-C1", applicationId: APP_ID, recipient: ACCOUNT.name, program, programId, issuedOn: civil(-2), status: "Issued" }] : [];
  const notifications = [
    ...(joined ? [{ id: "NTF-C4", recipientRole: "intern", applicationId: APP_ID, title: "Changes requested on your task", body: "Rahul left feedback on “Add the raise-a-ticket form with validation”.", href: "/intern/portal/projects/PRJ-MOCK-C1", createdOn: iso(-2 * DAY), unread: true }] : []),
    ...(offered ? [{ id: "NTF-C3", recipientRole: "intern", applicationId: APP_ID, title: "Your offer has arrived", body: "Review and accept it in My application.", href: "/intern/portal/application", createdOn: iso(-28 * DAY), unread: stage === "offer" }] : []),
    { id: "NTF-C2", recipientRole: "intern", applicationId: APP_ID, title: "Interview scheduled", body: "Your interview is booked. The meeting link is in My application.", href: "/intern/portal/application", createdOn: iso(-31 * DAY), unread: stage === "applied" },
    { id: "NTF-C1", recipientRole: "intern", applicationId: APP_ID, title: "Application received", body: `Thanks for applying to ${program}.`, href: "/intern/portal/application", createdOn: iso(-40 * DAY), unread: false },
  ];
  const messages = [
    { id: "MSG-C1", applicationId: APP_ID, senderAccountId: "STAFF-MOCK", senderRole: "company", subject: "Welcome to Olentra", body: "Hi Ananya, welcome aboard! Reply here any time you need help.", createdOn: iso(-25 * DAY) },
    { id: "MSG-C2", applicationId: APP_ID, senderAccountId: ACCOUNT.id, senderRole: "intern", subject: "Re: Welcome to Olentra", body: "Thank you! Excited to start.", createdOn: iso(-25 * DAY + 3_600_000) },
  ];
  const resources = joined ? [
    { id: "RES-1", title: "Git and pull requests in 20 minutes", url: "https://example.com/git", type: "video", minutes: 20, programIds: [programId], done: true },
    { id: "RES-2", title: "Writing accessible forms", url: "https://example.com/forms", type: "article", minutes: 12, programIds: [programId], done: false },
    { id: "RES-3", title: "Testing React components", url: "https://example.com/testing", type: "course", minutes: 45, programIds: [programId], done: false },
  ] : [];
  const interview = { id: "INTV-MOCK-C1", applicationId: APP_ID, scheduledAt: stage === "applied" ? iso(2 * DAY + 3 * 3_600_000) : iso(-30 * DAY), meetingUrl: "https://meet.example.com/olentra-interview", status: "Scheduled", sequence: 1, createdOn: iso(-31 * DAY), updatedOn: iso(-31 * DAY) };
  const handbook = joined ? { id: "HBK-MOCK-1", title: "Intern Handbook", summary: "How the internship works, what we expect, and how to get help.", version: 2, requiredVersion: 2, publishedAt: iso(-20 * DAY), requireAck: true, lockWork: true,
    acknowledged: true, needsAck: false, locks: false, status: "Acknowledged", readVersion: 2, acknowledgement: { version: 2, at: iso(-16 * DAY), name: ACCOUNT.name }, body: HANDBOOK_BODY,
    changes: [{ version: 2, important: true, note: "Added the daily update.", publishedAt: iso(-20 * DAY) }, { version: 1, important: false, note: "First version.", publishedAt: iso(-40 * DAY) }] } : null;
  const meeting = joined && !completed ? { seriesId: "ATS-MOCK-1", title: "Daily stand-up", description: "", startTime: "10:00", durationMinutes: 30, days: ["mon", "tue", "wed", "thu", "fri"], timezone: IST,
    internship: { startOn: civil(startOffset), endOn: civil(startOffset + 61) }, next: { date: civil(0), startAt: iso(2 * 3_600_000), endAt: iso(2.5 * 3_600_000), status: "Upcoming", today: true, sessionId: null }, registration: "Registered", canJoin: false } : null;
  const ATT = ["Present", "Present", "Late", "Present", "Absent", "Present", "Present", "Partial", "Present", "Excused", "Present", "Present"];
  const attendanceHistory = joined ? ATT.map((value, index) => ({ id: `ATR-${index}`, date: civil(-(index + 1)), title: "Daily stand-up", scheduledStartAt: iso(-(index + 1) * DAY), durationMinutes: 30, firstJoinAt: value === "Absent" ? null : iso(-(index + 1) * DAY), lastLeaveAt: value === "Absent" ? null : iso(-(index + 1) * DAY + 1_700_000), creditedSeconds: value === "Absent" ? 0 : value === "Partial" ? 900 : 1700, percent: value === "Absent" ? 0 : value === "Partial" ? 50 : 94, status: value, required: true, note: value === "Excused" ? "Excused" : "" })) : [];
  return {
    stage, application, offer, onboarding, intern, projects, tasks, submissions, certificates, notifications, messages, resources, interview, handbook, meeting, attendanceHistory,
    checkins: joined ? [{ id: "CHK-1", applicationId: APP_ID, week: "2026-W48", done: "Finished the search page and opened the PR.", blockers: "None", mood: 4, submittedOn: iso(-5 * DAY), reply: "Great progress, keep it up!", repliedBy: "Rahul Menon", repliedOn: iso(-4 * DAY) }] : [],
    worklogs: joined && !completed ? [{ id: `WLG-${APP_ID}-${civil(-1)}`, day: civil(-1), summary: "Wired up the ticket form validation.", link: "", hours: 4, taskId: "TASK-MOCK-3", taskTitle: "Add the raise-a-ticket form with validation", createdAt: iso(-DAY), updatedAt: iso(-DAY) }] : [],
    story: null, feedbackSubmitted: false, activityAcknowledged: true,
  };
}

export function createCandidateMock({ roles = () => [] } = {}) {
  let state = null, situation = "";
  const role = () => roles()[0];
  const ensure = (stage) => { if (!state || state.stage !== stage) state = freshState(stage, role()); return state; };
  const s = () => state;
  const touch = () => { if (state?.application) state.application.version += 1; };
  const counts = (items) => Object.fromEntries(["Present", "Late", "Partial", "Absent", "Excused", "Pending", "Requires review", "Cancelled"].map((key) => [key, items.filter((item) => item.status === key).length]));
  const handbookSummary = (h) => { const { body, changes, ...rest } = h; return rest; };
  const err = (code, message) => Object.assign(new Error(message), { code });

  const methods = {
    "attendance.mine": (params) => {
      const meetings = s().meeting ? [s().meeting] : [];
      const items = s().attendanceHistory;
      if (params?.peek) return { meetings, hasAttendance: Boolean(meetings.length || items.length) };
      const filtered = items.filter((item) => !params?.status || item.status === params.status);
      const page = Math.max(1, Number(params?.page) || 1);
      const c = counts(items), counted = items.filter((item) => !["Excused", "Cancelled", "Pending"].includes(item.status)).length, attended = c.Present + c.Late + c.Partial;
      return { meetings, summary: { required: items.length, counts: c, counted, attended, percent: counted ? Math.round((attended / counted) * 100) : null },
        history: { total: filtered.length, page, pageSize: 20, items: filtered.slice((page - 1) * 20, page * 20) },
        percentRule: "Present, late and partial meetings count as attended. Excused and cancelled meetings don’t count.", notice: "" };
    },
    "attendance.join": () => ({ joinUrl: "https://meet.example.com/olentra-standup" }),
    "handbook.mine": (params) => {
      const h = s().handbook;
      const list = h ? [h] : [];
      const pending = list.filter((item) => item.needsAck).length, locked = list.some((item) => item.locks);
      return params?.peek ? { pending, locked, handbooks: list.map(handbookSummary) } : { pending, locked, readOnly: false, handbooks: list };
    },
    "handbook.read": (params) => ({ id: params.id, version: params.version, read: true }),
    "handbook.acknowledge": (params) => { const h = s().handbook; Object.assign(h, { acknowledged: true, needsAck: false, locks: false, status: "Acknowledged", acknowledgement: { version: h.version, at: iso(), name: params.name || ACCOUNT.name } }); return { id: h.id, acknowledged: true, version: h.version, acknowledgedAt: h.acknowledgement.at, name: h.acknowledgement.name }; },
    "checkin.list": () => ({ week: isoWeek(), current: s().checkins.find((item) => item.week === isoWeek()) || null, recent: s().checkins.slice(0, 12), streak: s().checkins.length, canReply: false }),
    "checkin.submit": (params) => { const item = { id: `CHK-${Date.now()}`, applicationId: APP_ID, week: isoWeek(), done: String(params.done || ""), blockers: String(params.blockers || ""), mood: Number(params.mood) || 3, submittedOn: iso(), reply: "", repliedBy: "", repliedOn: null }; s().checkins = [item, ...s().checkins.filter((entry) => entry.week !== item.week)]; return item; },
    "warnings.mine": () => (s().intern ? { policy: { mode: "on", inactiveDays: 3, weekends: false, overdueGraceDays: 2, missedMeetings: 3, rules: { notStarted: true, noActivity: true, overdue: true, changesPending: true, checkins: true, meetings: true }, supportEmail: "intern.support@example.com", autoPause: false },
      standing: { status: s().intern.status, level: 0, lastWarningAt: null, pausedAt: null, pausedReason: "", resumedAt: null, excusedUntil: null, excusedReason: "", pauseRecommendedAt: null }, warnings: [] } : { policy: null, standing: { status: null, level: 0 }, warnings: [] }),
    "performance.mine": () => (s().intern ? mockPerformance("performance.mine", { situation: situation || "good", state: s(), account: ACCOUNT }) : { available: false }),
    "warnings.acknowledge": (params) => ({ id: params.id, acknowledgedAt: iso(), response: params.response || "" }),
    "worklog.mine": () => ({ today: civil(0), current: s().worklogs.find((log) => log.day === civil(0)) || null, recent: s().worklogs.slice(0, 14) }),
    "worklog.submit": (params) => { const task = s().tasks.find((item) => item.id === params.taskId); const log = { id: `WLG-${APP_ID}-${civil(0)}`, day: civil(0), summary: String(params.summary || ""), link: String(params.link || ""), hours: params.hours == null ? null : Number(params.hours), taskId: task?.id || null, taskTitle: task?.title || "", createdAt: iso(), updatedAt: iso() }; s().worklogs = [log, ...s().worklogs.filter((entry) => entry.day !== log.day)]; return log; },
    "activity.notice.get": () => ({ acknowledged: s().activityAcknowledged, acknowledgedAt: s().activityAcknowledged ? iso(-20 * DAY) : null, version: 1, retentionDays: 90 }),
    "activity.notice.acknowledge": () => { s().activityAcknowledged = true; return methods["activity.notice.get"](); },
    "activity.mine": () => ({ ...methods["activity.notice.get"](),
      days: Array.from({ length: 14 }, (_, index) => ({ day: civil(-index), onlineMs: (index % 6 === 5 ? 0 : 3 + (index % 3)) * 3_600_000, activeMs: (index % 6 === 5 ? 0 : 2 + (index % 2)) * 3_600_000, idleMs: 1_800_000, sessions: index % 6 === 5 ? 0 : 2, pageViews: index % 6 === 5 ? 0 : 14, actions: index % 6 === 5 ? 0 : 5 })),
      sessions: [{ id: "SES-1", applicationId: APP_ID, startedAt: iso(-3_600_000), endedAt: null, lastSeenAt: iso(), activeMs: 2_400_000, idleMs: 600_000, pageViews: 9, actions: 3, endReason: null }],
      events: [{ id: "AEV-1", kind: "signin", label: "Signed in", at: iso(-3_600_000), applicationId: APP_ID, accountId: ACCOUNT.id, name: ACCOUNT.name, programId: role()?.id }, { id: "AEV-2", kind: "page", label: "Opened My projects", at: iso(-3_000_000), applicationId: APP_ID, accountId: ACCOUNT.id, name: ACCOUNT.name, programId: role()?.id, page: { path: "/intern/portal/projects", label: "My projects" } }] }),
    "feedback.mine": () => ({ eligible: s().intern?.status === "Completed", submitted: s().feedbackSubmitted, submittedOn: s().feedbackSubmitted ? iso() : null }),
    "feedback.submit": () => { s().feedbackSubmitted = true; return { submitted: true }; },
    "story.mine": () => s().story,
    "story.submit": (params) => { s().story = { id: "STY-MOCK-1", displayName: "Ananya I.", program: s().application.program, quote: String(params.quote || ""), status: "Pending", submittedOn: iso(), reviewedOn: null }; return s().story; },
    "story.withdraw": () => { s().story = null; return null; },
    "offer.versions": () => (s().offer ? [{ ...s().offer, id: `${APP_ID}:v1`, version: 1, ...(s().offer.status === "Accepted" ? { decision: "Accepted", decidedOn: s().offer.decidedOn } : {}) }] : []),
    "offer.accept": () => { const o = s().offer; if (!o) throw err("NOT_FOUND", "There is no offer to accept."); Object.assign(o, { status: "Accepted", decidedOn: iso() }); s().onboarding = { id: "ONB-MOCK-C1", applicationId: APP_ID, phone: "", college: s().application.college, location: "", skills: [], resumeAttachmentId: s().application.resumeAttachmentId, acknowledged: false, status: "Draft" }; touch(); return { ...o }; },
    "offer.decline": (params) => { const o = s().offer; Object.assign(o, { status: "Declined", decidedOn: iso(), decisionReason: params.reason || "" }); s().application.status = "Declined"; touch(); return { ...o }; },
    "application.withdraw": (params) => { Object.assign(s().application, { status: "Withdrawn", withdrawnOn: iso(), withdrawalReason: params.reason || "" }); touch(); return { id: APP_ID, applicationId: APP_ID, status: "Withdrawn" }; },
    "onboarding.save": (params) => { Object.assign(s().onboarding, params.details || {}, { status: s().onboarding.status === "Not started" ? "Draft" : s().onboarding.status, id: s().onboarding.id || "ONB-MOCK-C1" }); return { ...s().onboarding }; },
    "onboarding.submit": () => { Object.assign(s().onboarding, { status: "Submitted", submittedOn: iso() }); return { ...s().onboarding }; },
    "onboarding.document": (params) => { const o = s().onboarding; o.documents = { ...(o.documents || {}), [params.docId]: { attachmentId: params.attachmentId, name: "document.pdf", status: "Submitted", uploadedOn: iso() } }; return { ...o }; },
    "profile.update": (params) => { const { name, ...rest } = params; Object.assign(s().application, rest); touch(); return { applicationId: APP_ID }; },
    "account.changePassword": () => { throw err("INVALID_REQUEST", "Passwords can’t be changed in the preview."); },
    "task.start": (params) => { const t = s().tasks.find((item) => item.id === params.taskId); if (t) Object.assign(t, { status: "In progress", startedOn: iso() }); return { id: params.taskId, applicationId: APP_ID }; },
    "submission.create": (params) => {
      const t = s().tasks.find((item) => item.id === params.taskId);
      if (!t) throw err("NOT_FOUND", "This task no longer exists.");
      const replacing = t.status === "Under review" && params.replace === true;
      if (!replacing && ["Under review", "Approved"].includes(t.status)) throw err("CONFLICT", `This ${t.kind === "project" ? "project" : "task"} is already submitted or approved.`);
      if (replacing) for (const old of s().submissions) if (old.taskId === t.id && old.status === "Submitted") old.status = "Replaced";
      const late = civil(0) > t.dueOn;
      Object.assign(t, { submissionVersion: t.submissionVersion + 1, status: "Under review", submittedOn: iso(), submittedLate: late });
      const sub = { id: `SUB-${Date.now()}`, taskId: t.id, applicationId: APP_ID, version: t.submissionVersion, notes: String(params.notes || ""), url: String(params.url || ""), ...(params.links?.length ? { links: params.links } : {}), ...(late ? { late } : {}), attachmentId: params.attachmentId || null, submittedOn: iso(), status: "Submitted", feedback: "", reviewedOn: null };
      s().submissions.unshift(sub);
      return sub;
    },
    "resource.complete": (params) => { const r = s().resources.find((item) => item.id === params.resourceId); if (r) r.done = Boolean(params.done); return { resourceId: params.resourceId, done: Boolean(params.done) }; },
    "message.send": (params) => { const m = { id: `MSG-${Date.now()}`, applicationId: APP_ID, senderAccountId: ACCOUNT.id, senderRole: "intern", subject: String(params.subject || ""), body: String(params.body || ""), createdOn: iso() }; s().messages.push(m); return m; },
    "message.list": (params) => { const items = [...s().messages].reverse(); return { items, total: items.length, page: Number(params?.page) || 1, pageSize: 20 }; },
    "notification.list": (params) => ({ items: s().notifications, total: s().notifications.length, page: Number(params?.page) || 1, pageSize: 20 }),
    "notification.markRead": (params) => { for (const n of s().notifications) if ((params.ids || []).includes(n.id)) n.unread = false; return true; },
    "project.plan.get": () => ({ markdown: "## Goal\nShip a searchable help centre.\n\n## Milestones\n1. Search page\n2. Ticket form\n3. Tests and polish", revision: 2 }),
    "github.connectUrl": () => ({ url: "https://github.com/login/oauth/authorize?client_id=preview" }),
    "github.disconnect": () => { delete s().application.githubAccount; touch(); return { disconnected: true, affectedApplications: [APP_ID] }; },
  };
  const WRITES = /\.(submit|accept|decline|withdraw|save|document|update|start|create|complete|send|markRead|acknowledge|disconnect)$/;

  return {
    stages: CANDIDATE_STAGES,
    account: () => ACCOUNT,
    reset: (stage) => { state = null; if (stage) ensure(stage); },
    /** Preview only: a mentor's review of the whole project, the handbook lock, and a paused internship. */
    review: (stage, decision) => {
      const st = ensure(stage), task = st.tasks.find((item) => item.kind === "project"), sub = st.submissions.find((item) => item.taskId === task?.id && item.status === "Submitted");
      if (!sub) return false;
      const status = decision === "approved" ? "Approved" : "Changes requested";
      Object.assign(sub, { status, reviewedOn: iso(), feedback: decision === "approved" ? "Clean work, well done." : "The cart loses its items on refresh. Please save them, then submit again." });
      Object.assign(task, { status, reviewedOn: iso() });
      return true;
    },
    lockHandbook: (stage, on) => { const h = ensure(stage).handbook; if (h) Object.assign(h, on ? { acknowledged: false, needsAck: true, locks: true, status: "Needs acknowledging" } : { acknowledged: true, needsAck: false, locks: false, status: "Acknowledged" }); },
    /** Preview only: which situation the Performance page and the warnings show (see mock-performance.mjs). */
    perform: (stage, value) => { situation = value; const it = ensure(stage).intern; if (it && stage === "active") it.status = value === "suspended" ? "Paused" : "Active"; },
    pause: (stage, on) => { const it = ensure(stage).intern; if (it) it.status = on ? "Paused" : "Active"; },
    supports: (method) => Object.hasOwn(methods, method),
    isWrite: (method) => WRITES.test(method),
    execute: (stage, method, params) => { ensure(stage); return method === "warnings.mine" && situation && s().intern ? mockPerformance(method, { situation, state: s(), account: ACCOUNT }) : methods[method](params || {}); },
    snapshot: (stage, base) => {
      const st = ensure(stage);
      const app = structuredClone(st.application);
      const my = { applications: [], application: app, intern: st.intern, offer: st.offer, interview: st.interview, onboarding: st.onboarding,
        projects: st.projects, tasks: st.tasks, submissions: st.submissions, certificates: st.certificates, messages: st.messages.slice(-20), notifications: st.notifications, resources: st.resources,
        hasPassword: true, documentChecklist: [{ id: "college-id", label: "College ID card", required: true }, { id: "address-proof", label: "Address proof", required: false }] };
      const joined = Boolean(st.intern);
      const taskGroups = st.tasks.slice(0, 4).map((task, index) => ({
        id: `GROUP-MOCK-${index + 1}`, title: task.title, projectId: task.projectId, dueOn: task.dueOn,
        total: 4, approved: stage === "completed" ? 4 : (index < 2 ? 2 : 1) + Number(task.status === "Approved"),
        underReview: stage === "completed" ? 0 : Number(task.status === "Under review"),
        myTaskId: task.id, myStatus: task.status,
      }));
      const progress = taskGroups.reduce((totals, task) => ({
        total: totals.total + task.total,
        approved: totals.approved + task.approved,
        underReview: totals.underReview + task.underReview,
      }), { total: 0, approved: 0, underReview: 0 });
      return { account: ACCOUNT, my: structuredClone(my), data: { ...base, user: ACCOUNT, accounts: [ACCOUNT], applications: [app], interns: st.intern ? [st.intern] : [], offers: st.offer ? [st.offer] : [], onboarding: [st.onboarding], projects: st.projects, tasks: st.tasks, submissions: st.submissions, certificates: st.certificates, interviews: [st.interview], messages: st.messages, notifications: st.notifications,
        resources: [], activity: [], metrics: [], analytics: null, truncated: {}, githubIntegration: { enabled: true },
        myTeam: joined ? { id: "TEAM-MOCK-C", name: "Team Nova", batch: "Dec 2026", leadId: APP_ID, mentorName: "Rahul Menon", members: [
          { id: APP_ID, name: ACCOUNT.name, initials: "AI", avatarColor: "#d9e5fb", githubLogin: "example-ananya", isYou: true, isLead: true },
          { id: "OL-MOCK-CAND-02", name: "Kabir Shah", initials: "KS", avatarColor: "#e4f5ea", githubLogin: "example-kabir", isYou: false, isLead: false },
          { id: "OL-MOCK-CAND-03", name: "Meera Pillai", initials: "MP", avatarColor: "#fdebd3", githubLogin: null, isYou: false, isLead: false },
          { id: "OL-MOCK-CAND-04", name: "Dev Arora", initials: "DA", avatarColor: "#ece4fb", githubLogin: "example-dev", isYou: false, isLead: false }],
          projects: st.projects.map(({ id, name, status, dueOn }) => ({ id, name, status, dueOn })),
          progress, taskGroups,
          announcements: [{ id: "ANN-MOCK-1", title: "Prepare for the project demo", body: "Bring one example of a customer flow to walk through together.", pinned: true, createdOn: iso(-DAY) }],
          milestones: [{ id: "MS-MOCK-1", title: "Prototype ready for review", projectId: "PRJ-MOCK-C1", ownerId: "OL-MOCK-CAND-02", ownerName: "Kabir Shah", dueOn: civil(stage === "completed" ? -8 : 7), status: stage === "completed" ? "Completed" : "In progress" }] } : null,
        slackIntegration: joined ? { enabled: true, status: "in_slack", workspaceUrl: "https://example.slack.com", name: "Olentra Interns", channels: [{ name: "#interns-dec-2026", url: "https://example.slack.com/archives/C1" }, { name: "#team-nova", url: "https://example.slack.com/archives/C2" }] } : { enabled: true, status: "none" } } };
    },
  };
}
