// Day-1 assignments for the database-free preview (scripts/dev/mock-intern-backend.mjs): the real
// assessments module on an in-memory store, so every list, count, status, permission and error is the
// real service's. Seeded with synthetic interns (example.com addresses) in every state: not opened,
// opened with hours left, handed in on time and late, missed, reviewed (each decision), updated and
// extended, plus interns still waiting for the assignment. One role uses its own hand-in items and
// scoring criteria. Records marked `test` only show in Test mode. Emails are never sent: queued ones
// turn "sent" a few seconds later, and one is seeded as failed.
import { createAssessments } from "../../backend/realtime-server/src/modules/assessments/assessments.ts";
import { createMemoryDb } from "../../backend/realtime-server/tests/unit/memory-mongo.ts";

const HOUR = 3_600_000;
const iso = (hours) => new Date(Date.now() + hours * HOUR).toISOString();
const SE = { programId: "software-engineer", program: "Software Engineer Intern" };
const BD = { programId: "business-development", program: "Business Development Intern" };
/** The Business Development assignment's own setup (as Settings → Edit brief would save it). */
const BD_SETUP = {
  deliverables: [
    { id: "pitchVideo", label: "Pitch video", type: "video", required: true, hint: "" },
    { id: "slideDeck", label: "Slide deck", type: "link", required: true, hint: "Google Slides or PDF link" },
    { id: "whyThisProduct", label: "Why this product?", type: "text", required: false, hint: "" },
  ],
  criteria: [{ id: "persuasion", label: "Persuasion" }, { id: "research", label: "Market research" }, { id: "clarity", label: "Clarity" }],
};
const SE_HAND_IN = { videoUrl: "https://videos.example.com/walkthrough", liveUrl: "https://portfolio.example.com/", repoUrl: "https://github.com/example/day1-site" };
const BD_HAND_IN = { pitchVideo: "https://videos.example.com/pitch", slideDeck: "https://slides.example.com/deck", whyThisProduct: "It solves a real problem for small shops." };

// [key, name, schedule, role, state, extra]
const PEOPLE = [
  ["aditi", "Aditi Kulkarni", "full_time", SE, "notOpened"],
  ["varun", "Varun Shetty", "part_time", SE, "openedUrgent"],
  ["nisha", "Nisha Verma", "full_time", SE, "submitted"],
  ["omar", "Omar Siddiqui", "part_time", BD, "late"],
  ["lakshmi", "Lakshmi Rao", "full_time", SE, "missed"],
  ["ritu", "Ritu Das", "part_time", SE, "qualified"],
  ["kunal", "Kunal Bose", "full_time", BD, "notQualified"],
  ["meghna", "Meghna Pillai", "part_time", SE, "onHold"],
  ["arjun", "Arjun Malhotra", "full_time", SE, "updated"],
  ["fatima", "Fatima Sheikh", "part_time", SE, "bounced"],
  ["gaurav", "Gaurav Jain", "full_time", SE, "waiting"],
  ["pooja", "Pooja Menon", "part_time", BD, "waiting"],
  ["tanvi", "Tanvi Rao", "part_time", SE, "waiting"],
  // Test mode only.
  ["ira", "Test Ira Joshi", "full_time", SE, "submitted", { test: true }],
  ["dev", "Test Dev Khanna", "part_time", SE, "notOpened", { test: true }],
  ["neel", "Test Neel Shah", "full_time", SE, "waiting", { test: true }],
];

const scores = (criteria, values) => Object.fromEntries(criteria.map((criterion, index) => [criterion.id, values[index % values.length]]));

export function createAssignmentsMock({ roles = [] } = {}) {
  const memory = createMemoryDb();
  const collection = (name) => memory.collection(name);
  // Queued emails "go out" a few seconds later, like the real mail queue; nothing is sent.
  let outboxSeq = 0;
  const enqueue = async (payload) => {
    const row = { _id: `OUT-MOCK-${++outboxSeq}`, type: "applicantStatus", payload, status: "pending", attempts: 0, createdAt: iso(0) };
    await collection("outbox").insertOne(row);
    setTimeout(() => { Object.assign(collection("outbox").rows.find((item) => item._id === row._id) || {}, { status: "sent", sentAt: iso(0) }); }, 3500);
  };
  const module = createAssessments({ collection, transact: async (_key, _actor, _input, run) => run({}), enqueue });
  const id = (key) => `OL-MOCK-ASG-${key.toUpperCase()}`;

  memory.seed("programs", (roles.length ? roles : [{ id: SE.programId, name: SE.program }, { id: BD.programId, name: BD.program }]).map((role, order) => ({ _id: role.id, name: role.name, status: "published", order })));
  memory.seed("settings", [{ _id: `assessment:${BD.programId}`, title: "Day-1: Pitch a product", brief: "## Your task\nRecord a 3-minute sales pitch and share a short deck.", ...BD_SETUP, checklist: ["Pitch under 3 minutes", "Deck shared with view access"] }]);
  memory.seed("applications", PEOPLE.map(([key, name, schedule, role, , extra = {}]) => ({
    _id: id(key), name, email: `${key}.${name.split(" ").pop().toLowerCase()}@example.com`, schedule, status: "Selected", ...role, version: 1, ...extra,
  })));
  memory.seed("offers", PEOPLE.map(([key]) => ({ _id: `OFR-${id(key)}`, applicationId: id(key), status: "Accepted", startOn: iso(24 * 7).slice(0, 10) })));

  const rows = [], logs = [];
  for (const [key, name, , role, state] of PEOPLE) {
    if (state === "waiting") continue;
    const setup = role === BD ? BD_SETUP : {};
    const criteria = setup.criteria || [{ id: "frontend" }, { id: "backend" }, { id: "email" }, { id: "deployment" }, { id: "code" }, { id: "communication" }];
    const handIn = role === BD ? BD_HAND_IN : SE_HAND_IN;
    const sent = { notOpened: -2, openedUrgent: -21, submitted: -18, late: -30, missed: -29, qualified: -40, notQualified: -44, onHold: -38, updated: -26, bounced: -3 }[state];
    const row = {
      _id: `ASM-MOCK-${key.toUpperCase()}`, applicationId: id(key), programId: role.programId, name, email: `${key}@example.com`,
      title: role === BD ? "Day-1: Pitch a product" : "Build a professional 3D website", brief: "Synthetic brief for the preview.", ...setup,
      sentAt: iso(sent), dueAt: iso(sent + 24),
    };
    if (!["notOpened", "bounced"].includes(state)) row.openedAt = iso(sent + 1);
    const submit = (hoursAfterSend, late = false, version = 1) => ({ ...handIn, notes: "Synthetic hand-in for the preview.", submittedAt: iso(sent + hoursAfterSend), late, version });
    if (state === "submitted") row.submission = submit(14);
    if (state === "late") row.submission = submit(27, true);
    if (state === "updated") { row.submission = submit(20, false, 2); row.extendedAt = iso(sent + 22); row.previousDueAt = row.dueAt; row.dueAt = iso(sent + 48); }
    const review = (decision, values) => ({ scores: scores(criteria, values), total: 0, max: criteria.length * 5, notes: "Synthetic review notes.", decision, reviewerId: "STAFF-MOCK-ADMIN", reviewerName: "Preview Admin", reviewedAt: iso(sent + 30) });
    if (state === "qualified") { row.submission = submit(16); row.review = review("Qualified", [5, 4, 5, 4]); }
    if (state === "notQualified") { row.review = review("Not qualified", [1, 2]); }
    if (state === "onHold") { row.submission = submit(22); row.review = review("On hold", [3, 4, 3]); }
    if (row.review) row.review.total = Object.values(row.review.scores).reduce((sum, value) => sum + value, 0);
    if (state === "openedUrgent") row.lastManualReminderAt = iso(-0.5);
    rows.push(row);
    logs.push({ _id: `LOG-${key}`, applicationId: id(key), label: "Day-1 assignment", status: state === "bounced" ? "failed" : "sent", error: state === "bounced" ? "Mailbox unavailable (550)." : null, at: iso(sent) });
    if (state === "openedUrgent") logs.push({ _id: `LOG-${key}-r`, applicationId: id(key), label: "Day-1 assignment reminder", status: "sent", error: null, at: iso(-0.5) });
  }
  memory.seed("assessments", rows);
  memory.seed("email_log", logs);

  return {
    /** Runs one `assessment.*` request as `actor` (the signed-in preview account), with the real checks. */
    execute: (method, params, actor, key) => module.execute(method, params, actor, key),
  };
}
