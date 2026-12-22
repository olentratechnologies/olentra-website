// Made-up staff dashboard data for the database-free preview (scripts/dev/mock-intern-backend.mjs).
// It fills the staff snapshot the way the real service does — analytics, the newest applications,
// interns, offers, onboarding, interviews, projects, tasks, submissions, certificates and activity —
// so the Overview page (/intern/dashboard) can be checked with realistic numbers. Every person is
// invented (example.com addresses) and every date is relative to "now", so nothing goes stale.
// The structure is seeded: the same records come back on every run.

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const IST_OFFSET = 5.5 * HOUR;

function makeRng(seed) {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  const next = () => { state = Math.imul(state ^ (state >>> 15), 2246822507); state = Math.imul(state ^ (state >>> 13), 3266489909); state ^= state >>> 16; return (state >>> 0) / 4294967296; };
  next.int = (min, max) => min + Math.floor(next() * (max - min + 1));
  next.pick = (list) => list[Math.floor(next() * list.length)];
  return next;
}

const FIRST = ["Aarav", "Diya", "Rohan", "Meera", "Kabir", "Sara", "Ishaan", "Ananya", "Vihaan", "Saanvi", "Arjun", "Myra", "Reyansh", "Aadhya", "Krishna", "Kiara", "Advik", "Navya", "Dhruv", "Pari", "Kavya", "Yash", "Tara", "Nikhil", "Lakshmi", "Harsha", "Pooja", "Siddharth", "Riya", "Varun", "Sneha", "Aditya", "Nithya", "Rahul", "Keerthana", "Manav", "Ira", "Gautam", "Shreya", "Pranav"];
const LAST = ["Sharma", "Reddy", "Iyer", "Nair", "Rao", "Menon", "Gupta", "Patel", "Kulkarni", "Das", "Varma", "Pillai", "Bose", "Shetty", "Chowdary", "Kapoor", "Joshi", "Naidu", "Krishnan", "Bhat"];
const COLORS = ["#2563eb", "#7c3aed", "#0891b2", "#db2777", "#059669", "#d97706", "#4f46e5", "#0f766e"];
const SKILLS = {
  engineering: ["React", "Node.js", "TypeScript", "Python", "MongoDB", "Next.js", "Git", "SQL", "Docker", "Java"],
  business: ["Sales", "Excel", "Market research", "CRM", "Negotiation", "Lead generation"],
  creative: ["Canva", "Figma", "Video editing", "Copywriting", "Instagram", "Photoshop"],
  seo: ["SEO", "Google Analytics", "Keyword research", "WordPress", "Content strategy", "Ahrefs"],
};
const STATUS_MIX = [["Applied", 30], ["Under Review", 14], ["Shortlisted", 12], ["Selected", 7], ["Joined", 18], ["Rejected", 13], ["Declined", 2], ["Withdrawn", 4]];
const AI = ["Strongly recommended", "Recommended", "Recommended", "Maybe", "Maybe", "Not recommended", "Needs manual review"];

/** "YYYY-MM-DD" in India time, `days` from now. */
const civil = (now, days = 0) => new Date(now + days * DAY + IST_OFFSET).toISOString().slice(0, 10);
/** An ISO time at hh:mm India time on the day `days` from now. */
const istAt = (now, days, hour, minute = 0) => new Date(`${civil(now, days)}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+05:30`).toISOString();

/**
 * The staff snapshot fields for the Overview. `roles` are the mock's published roles
 * ({ id, name }); the first one gets most applications, as Software Engineer does today.
 */
export function overviewData({ roles, now = Date.now() }) {
  if (!roles.length) return { analytics: null };
  const rng = makeRng("olentra-overview");
  const skillSet = (index) => [SKILLS.engineering, SKILLS.business, SKILLS.creative, SKILLS.seo][index] || SKILLS.engineering;
  const roleWeight = (index) => [0.68, 0.11, 0.12, 0.09][index] ?? 0.05;
  const pickRole = () => { let roll = rng(), index = 0; for (; index < roles.length - 1; index += 1) { roll -= roleWeight(index); if (roll < 0) break; } return index; };

  // ---- Monthly analytics: twelve months, growing since the program opened ----
  const months = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(now); date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() - 11 + index);
    const shape = [0, 0, 2, 4, 3, 6, 9, 14, 19, 28, 61, 84][index];
    const programs = {}; let applications = 0;
    roles.forEach((role, roleIndex) => { const count = Math.round(shape * roleWeight(roleIndex) * (0.85 + rng() * 0.3)); programs[role.id] = count; applications += count; });
    return { label: date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), month: date.toISOString().slice(0, 7), applications, programs };
  });
  const totalApplications = months.reduce((sum, month) => sum + month.applications, 0);
  const byProgram = Object.fromEntries(roles.map((role) => [role.id, months.reduce((sum, month) => sum + (month.programs[role.id] || 0), 0)]));
  const mixTotal = STATUS_MIX.reduce((sum, [, weight]) => sum + weight, 0);
  const statusCounts = {}; let assigned = 0;
  STATUS_MIX.forEach(([status, weight], index) => { const count = index === STATUS_MIX.length - 1 ? totalApplications - assigned : Math.round((totalApplications * weight) / mixTotal); statusCounts[status] = count; assigned += count; });
  const skills = [["React", 64], ["Python", 51], ["JavaScript", 47], ["Node.js", 38], ["Canva", 29], ["SQL", 26], ["Figma", 21], ["SEO", 18], ["Excel", 15], ["Video editing", 11], ["MongoDB", 10], ["Copywriting", 7]].map(([name, count]) => ({ name, count }));

  // ---- The newest 100 applications, spread over the last six weeks ----
  const weightedStatus = () => { let roll = rng() * mixTotal; for (const [status, weight] of STATUS_MIX) { roll -= weight; if (roll < 0) return status; } return "Applied"; };
  const applications = Array.from({ length: 100 }, (_, index) => {
    // Every first + last name pair is different across the 100 rows.
    const first = FIRST[index % FIRST.length], last = LAST[(index * 7 + Math.floor(index / FIRST.length) * 3) % LAST.length];
    const roleIndex = pickRole(), role = roles[roleIndex];
    // Newest first: the first few arrived today, the rest go back about six weeks.
    const ageMinutes = index < 4 ? [38, 125, 260, 410][index] : Math.round((index ** 1.35) * 55 + rng() * 300);
    const receivedAt = new Date(now - ageMinutes * MINUTE).toISOString();
    let status = weightedStatus();
    if (ageMinutes < 26 * 60) status = index % 3 === 2 ? "Under Review" : "Applied";
    const reviewed = !["Applied"].includes(status) || rng() < 0.4;
    const id = `OL-MOCK-OV-${String(index + 1).padStart(3, "0")}`;
    const skillsFor = skillSet(roleIndex);
    return {
      id, name: `${first} ${last}`, email: `${first}.${last}${index}@example.com`.toLowerCase(), program: role.name, programId: role.id, status,
      appliedOn: civil(now - ageMinutes * MINUTE, 0), initials: `${first[0]}${last[0]}`, avatarColor: COLORS[index % COLORS.length],
      skills: [skillsFor[index % skillsFor.length], skillsFor[(index + 3) % skillsFor.length]], schedule: rng() < 0.7 ? "part_time" : "full_time", source: "careers",
      history: [{ id: `HST-${id}`, title: "Application received", date: receivedAt, detail: `Applied to ${role.name}.` }],
      ...(reviewed && rng() < 0.85 ? { aiRecommendation: rng.pick(AI), aiReviewStatus: "done", aiScore: rng.int(38, 96) / 10 } : { aiReviewStatus: status === "Applied" ? "pending" : undefined }),
      bookmarked: rng() < 0.12, version: 1,
    };
  });

  // ---- Interns: everyone who joined, at different points of their month ----
  const joined = applications.filter((row) => row.status === "Joined");
  const interns = joined.map((row, index) => {
    const startDays = [-27, -24, -20, -16, -12, -9, -6, -3, -1, 2, 4][index % 11] - Math.floor(index / 11) * 31;
    const status = startDays < -31 ? "Completed" : index === 5 ? "Paused" : index === 8 ? "Dropped" : "Active";
    return { id: `INT-${row.id}`, applicationId: row.id, batch: startDays < -31 ? "Batch 1" : "Batch 2", joinedOn: civil(now, startDays - 3), startOn: civil(now, startDays), endOn: civil(now, startDays + 30), status, projectIds: [], durationLabel: "1 calendar month" };
  });

  // ---- Offers and onboarding (admins only on the real service) ----
  const selected = applications.filter((row) => row.status === "Selected");
  const offers = [
    ...selected.map((row, index) => ({ id: `OFR-${row.id}`, applicationId: row.id, status: "Sent", sentOn: new Date(now - (4 - index) * DAY).toISOString(), expiresOn: new Date(now + [0.6, 2.2, 5, 9, 12, 14, 16][index % 7] * DAY).toISOString(), startOn: civil(now, 7 + index), stipend: 0 })),
    ...joined.map((row, index) => ({ id: `OFR-${row.id}`, applicationId: row.id, status: "Accepted", sentOn: new Date(now - (20 + index) * DAY).toISOString(), decidedOn: new Date(now - (18 + index) * DAY).toISOString(), expiresOn: new Date(now - (13 + index) * DAY).toISOString(), stipend: 0 })),
  ];
  const onboarding = joined.map((row, index) => ({ id: `ONB-${row.id}`, applicationId: row.id, status: index < 3 ? "Submitted" : index === 3 ? "Draft" : "Approved", submittedOn: new Date(now - (index + 1) * 7 * HOUR).toISOString(), ...(index > 3 ? { approvedOn: new Date(now - index * DAY).toISOString() } : {}) }));

  // ---- Interviews: two coming up in the next few hours, the rest this week ----
  const shortlisted = applications.filter((row) => row.status === "Shortlisted");
  const halfHour = 30 * MINUTE, soon = (minutes) => new Date(Math.ceil((now + minutes * MINUTE) / halfHour) * halfHour).toISOString();
  const interviewTimes = [soon(70), soon(250), istAt(now, 1, 11), istAt(now, 2, 14, 30), istAt(now, 4, 10), istAt(now, -1, 16)];
  const interviews = shortlisted.slice(0, interviewTimes.length).map((row, index) => {
    const scheduledAt = interviewTimes[index];
    return { id: `IVW-${row.id}`, applicationId: row.id, scheduledAt, status: Date.parse(scheduledAt) < now ? "Completed" : "Scheduled", meetingUrl: "https://meet.example.com/olentra-interview" };
  });

  // ---- Projects, tasks and submissions ----
  const active = interns.filter((intern) => intern.status === "Active");
  const projectNames = [["Customer portal revamp", "In progress", 64, 9], ["Careers site SEO audit", "In review", 88, 2], ["Sales CRM automation", "In progress", 41, 16], ["Brand video series", "Planning", 12, 24], ["Internal analytics dashboard", "Completed", 100, -3]];
  const projects = projectNames.map(([name, status, progress, due], index) => {
    const team = active.filter((_, internIndex) => internIndex % projectNames.length === index).map((intern) => intern.applicationId);
    team.forEach((applicationId) => { const intern = interns.find((row) => row.applicationId === applicationId); if (intern) intern.projectIds.push(`PRJ-MOCK-${index + 1}`); });
    return { id: `PRJ-MOCK-${index + 1}`, name, status, progress, dueOn: civil(now, due), team, program: roles[index % roles.length].name, programId: roles[index % roles.length].id };
  });
  const taskTitles = ["Set up the repository", "Contact form API", "Landing page hero", "Keyword research sheet", "Instagram reel draft", "Lead list for Q1", "Accessibility fixes", "Write unit tests", "Competitor teardown", "Weekly report"];
  const tasks = active.flatMap((intern, internIndex) => [0, 1].map((slot) => {
    const index = internIndex * 2 + slot;
    const due = [-3, -1, 0, 1, 2, 4, 6, -2, 3, 5][index % 10];
    const status = due < 0 ? (index % 3 === 0 ? "Approved" : "Todo") : ["Todo", "In progress", "Under review", "Changes requested"][index % 4];
    return { id: `TSK-MOCK-${index + 1}`, projectId: intern.projectIds[0] || projects[0].id, applicationId: intern.applicationId, title: taskTitles[index % taskTitles.length], dueOn: civil(now, due), status, required: slot === 0 };
  }));
  const submissions = tasks.filter((task) => ["Under review", "Approved", "Changes requested"].includes(task.status)).map((task, index) => ({
    id: `SUB-${task.id}`, taskId: task.id, applicationId: task.applicationId, status: task.status === "Under review" ? "Submitted" : task.status, submittedOn: new Date(now - (index + 2) * 5 * HOUR).toISOString(), dueOn: task.dueOn,
  }));

  // ---- Certificates for the first batch ----
  const certificates = interns.filter((intern) => intern.status === "Completed").map((intern, index) => {
    const row = applications.find((application) => application.id === intern.applicationId);
    return { id: `CRT-${intern.applicationId}`, applicationId: intern.applicationId, certificateNumber: `OLT-2026-${String(101 + index)}`, recipient: row?.name || "Intern", program: row?.program || roles[0].name, issuedOn: civil(now, -2 - index), status: "Issued" };
  });

  // ---- Activity: what happened over the last three days ----
  const person = (index) => applications[index];
  const activity = [
    [12, "New application", `${person(0).name} applied to ${person(0).program}.`, "application", "blue", person(0).id],
    [55, "Interview scheduled", `${shortlisted[0]?.name || "An applicant"} — ${new Date(interviewTimes[0]).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST.`, "calendar", "purple", shortlisted[0]?.id],
    [95, "Offer sent", `${selected[0]?.name || "An applicant"} was offered ${selected[0]?.program || roles[0].name}.`, "send", "green", selected[0]?.id],
    [140, "New application", `${person(1).name} applied to ${person(1).program}.`, "application", "blue", person(1).id],
    [210, "Onboarding submitted", `${joined[0]?.name || "An intern"} sent their onboarding documents.`, "clipboard", "orange", joined[0]?.id],
    [300, "Assignment handed in", `${person(6).name} handed in “Build a Professional 3D Website”.`, "briefcase", "purple", person(6).id],
    [26 * 60, "Application shortlisted", `${shortlisted[1]?.name || "An applicant"} moved to Shortlisted.`, "star", "purple", shortlisted[1]?.id],
    [27 * 60, "Certificate issued", `${certificates[0]?.recipient || "An intern"} received ${certificates[0]?.certificateNumber || "a certificate"}.`, "certificate", "green", certificates[0]?.applicationId],
    [29 * 60, "Program settings updated", "Software Engineer Intern window extended by 7 days.", "settings", "blue", null],
    [31 * 60, "Offer accepted", `${joined[1]?.name || "An intern"} accepted their offer.`, "check", "green", joined[1]?.id],
    [50 * 60, "Applications rejected", "6 applications closed after review.", "users", "orange", null],
    [52 * 60, "Project created", "“Brand video series” with 3 interns.", "briefcase", "blue", null],
    [70 * 60, "New application", `${person(9).name} applied to ${person(9).program}.`, "application", "blue", person(9).id],
  ].map(([minutes, title, detail, icon, tone, applicationId], index) => ({ id: `ACT-MOCK-${index + 1}`, title, detail, icon, tone, applicationId: applicationId || null, occurredOn: new Date(now - minutes * MINUTE).toISOString() }));

  return {
    analytics: { statusCounts, byProgram, totalApplications, months, previousMonths: [], skills, views: null },
    applications, truncated: { applications: totalApplications > applications.length },
    interns, offers, onboarding, interviews, projects, tasks, submissions, certificates, activity,
    // What interns handed in lately, for Projects → Recent contributions.
    contributions: submissions.slice(0, 8).map((submission) => {
      const task = tasks.find((row) => row.id === submission.taskId);
      return { id: `CON-${submission.id}`, projectId: task?.projectId, applicationId: submission.applicationId, description: `Handed in “${task?.title || "a task"}”.`, occurredOn: submission.submittedOn, time: new Date(submission.submittedOn).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) };
    }),
  };
}

/** What a staff role may see, as the real dispatcher trims a non-admin's snapshot. */
export function trimForStaff(data, account) {
  if (!account || account.staffRole === "admin") return data;
  const can = (permission) => account.permissions.includes(permission);
  const next = { ...data, offers: [], onboarding: [], activity: [] };
  if (!can("interns.read")) next.interns = [];
  if (!can("applications.read")) next.applications = (data.applications || []).filter((row) => row.status === "Joined").map(({ aiRecommendation, aiReviewStatus, aiScore, bookmarked, ...row }) => row);
  if (!can("projects.read")) next.projects = can("projects.summary") ? (data.projects || []).map(({ id, name, status, progress, dueOn, program }) => ({ id, name, status, progress, dueOn, program })) : [];
  if (!can("tasks.read")) next.tasks = [];
  if (!can("submissions.read")) next.submissions = [];
  if (!can("certificates.read")) next.certificates = [];
  if (!can("overview.read")) next.analytics = null;
  return next;
}
