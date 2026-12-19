// The Applications page for the database-free preview (scripts/dev/mock-intern-backend.mjs): the
// newest sample applications from mock-overview-data.mjs, kept in memory so bulk status changes,
// assignments, bookmarks and saved views stick until the mock restarts. Filters, facets, sorting
// and paging follow the real `application.list`. Nothing here reaches the real service.

const DAY = 86_400_000;
const COLLEGES = ["IIT Hyderabad", "BITS Pilani", "Osmania University", "JNTU Hyderabad", "VIT Vellore", "NIT Warangal", "Anna University", "IIIT Bangalore"];
const REVIEWERS = [{ id: "STAFF-MOCK-REVIEWER", name: "Neha Kapoor" }, { id: "STAFF-MOCK-ADMIN", name: "Preview Admin" }, { id: "STAFF-MOCK-RECRUITER", name: "Rahul Verma" }];

const RUBRIC = [{ id: "skills", label: "Skills", weight: 2 }, { id: "projects", label: "Projects", weight: 1 }, { id: "communication", label: "Communication", weight: 1 }, { id: "fit", label: "Role fit", weight: 1 }];
const CITIES = ["Hyderabad", "Bengaluru", "Pune", "Chennai", "Warangal", "Vijayawada", "Mumbai", "Kochi"];

export function createApplicationsMock({ applications, offers = [], onboarding = [], interns = [] }) {
  const offerOf = new Map(offers.filter((offer) => offer.status === "Sent").map((offer) => [offer.applicationId, offer]));
  const rows = applications.map((row, index) => ({
    ...row,
    college: COLLEGES[index % COLLEGES.length],
    hasVideo: index % 3 === 0,
    resumeAttachmentId: index % 7 === 6 ? null : `FILE-${row.id}`,
    // Joined applicants are in their intern's batch; the rest split across the two intakes.
    batch: interns.find((intern) => intern.applicationId === row.id)?.batch || (index % 3 === 2 ? "Batch 1" : "Batch 2"),
    assignedToId: index % 5 === 0 ? REVIEWERS[index % 3].id : null,
    assignedToName: index % 5 === 0 ? REVIEWERS[index % 3].name : "",
    bookmarkedByName: row.bookmarked ? "Neha Kapoor" : "",
    bookmarkedOn: row.bookmarked ? new Date(Date.now() - (index % 9) * DAY).toISOString() : null,
    score: index % 4 === 0 ? Math.round((6 + (index % 40) / 10) * 10) / 10 : null,
    // The public assignment: every other applicant handed it in; reviews cycle through the decisions.
    assignment: index % 2 ? null : { handedIn: true, decision: [null, "Qualified", "Qualified", "Not qualified", "On hold"][(index / 2) % 5] },
    offerReminder: offerOf.has(row.id) ? { expiresOn: offerOf.get(row.id).expiresOn, covered: false, lastQueuedAt: null } : null,
    version: 1,
    // What application.get adds on top of the list row.
    phone: `+91 55555 ${String(10000 + index * 37).slice(-5)}`,
    location: `${CITIES[index % CITIES.length]}, India`,
    linkedin: `https://www.linkedin.com/in/${row.name.toLowerCase().replace(/\s+/g, "-")}-example`,
    github: index % 2 ? `https://github.com/${row.name.split(" ")[0].toLowerCase()}-example` : `https://portfolio.example.com/${row.name.split(" ")[0].toLowerCase()}`,
    // Invented links on example.com: the page shows "can't be previewed here" with an Open link.
    videoUrl: index % 3 === 0 ? `https://videos.example.com/intro/${row.id.toLowerCase()}` : "",
    workMode: "remote",
    bio: `${row.name.split(" ")[0]} is a final-year student who enjoys building practical projects. Interested in ${row.program.replace(" Intern", "").toLowerCase()} and keen to learn from real product work.`,
    notes: index % 4 === 0 ? [{ id: `note-${row.id}`, text: "Strong portfolio; ask about the capstone project in the interview.", author: "Neha Kapoor", date: new Date(Date.parse(row.history[0].date) + DAY / 2).toISOString() }] : [],
    history: historyFor(row),
  }));
  const offerFor = (id) => offers.find((offer) => offer.applicationId === id) || null;
  const onboardingFor = (id) => onboarding.find((item) => item.applicationId === id) || null;
  const internFor = (id) => interns.find((item) => item.applicationId === id) || null;
  const reviews = new Map();
  const views = [];
  const text = (value) => String(value ?? "").toLowerCase();
  const received = (row) => row.history?.[0]?.date || `${row.appliedOn}T00:00:00+05:30`;

  /** Every filter of the real query except the status tab and the paging. */
  function matching(params = {}, account = null) {
    let list = rows;
    if (params.schedule === "full_time" || params.schedule === "part_time") list = list.filter((row) => row.schedule === params.schedule);
    if (params.programId && params.programId !== "all") list = list.filter((row) => row.programId === params.programId);
    if (params.batch && params.batch !== "all") list = list.filter((row) => row.batch === params.batch);
    if (params.video === "with") list = list.filter((row) => row.hasVideo);
    if (params.video === "without") list = list.filter((row) => !row.hasVideo);
    if (params.skill && params.skill !== "all") list = list.filter((row) => (row.skills || []).includes(params.skill));
    if (params.dateFrom) list = list.filter((row) => row.appliedOn >= params.dateFrom);
    if (params.dateTo) list = list.filter((row) => row.appliedOn <= params.dateTo);
    if (params.assignee === "me") list = list.filter((row) => row.assignedToId === account?.id);
    else if (params.assignee === "unassigned") list = list.filter((row) => !row.assignedToId);
    if (params.bookmarked === true) list = list.filter((row) => row.bookmarked);
    if (params.aiRecommendation && params.aiRecommendation !== "all") list = list.filter((row) => (params.aiRecommendation === "pending" ? row.aiReviewStatus === "pending" : row.aiRecommendation === params.aiRecommendation));
    if (params.aiReviewStatus === "unreviewed") list = list.filter((row) => !row.aiReviewStatus);
    else if (params.aiReviewStatus) list = list.filter((row) => row.aiReviewStatus === params.aiReviewStatus);
    if (params.aiResume === "with") list = list.filter((row) => row.resumeAttachmentId);
    if (params.aiResume === "without") list = list.filter((row) => !row.resumeAttachmentId);
    if (params.aiScoreMin !== undefined && params.aiScoreMin !== "") list = list.filter((row) => typeof row.aiScore === "number" && row.aiScore >= Number(params.aiScoreMin));
    if (params.aiScoreMax !== undefined && params.aiScoreMax !== "") list = list.filter((row) => typeof row.aiScore === "number" && row.aiScore <= Number(params.aiScoreMax));
    if (params.withoutOffer === true) list = list.filter((row) => !row.offerReminder);
    if (params.assignment === "handed_in") list = list.filter((row) => row.assignment?.handedIn);
    else if (params.assignment === "to_review") list = list.filter((row) => row.assignment?.handedIn && !row.assignment.decision);
    else if (["Qualified", "Not qualified", "On hold"].includes(params.assignment)) list = list.filter((row) => row.assignment?.decision === params.assignment);
    for (const term of [params.search, params.query].map(text).filter(Boolean)) {
      list = list.filter((row) => [row.name, row.email, row.college, row.program, ...(row.skills || [])].some((value) => text(value).includes(term)));
    }
    return list;
  }
  const tally = (list, key) => list.reduce((counts, row) => { const value = key(row); if (value != null && value !== "") counts[value] = (counts[value] || 0) + 1; return counts; }, {});

  function list(params = {}, account = null) {
    const all = matching(params, account);
    const status = params.status && params.status !== "all" ? params.status : null;
    const shown = status ? all.filter((row) => row.status === status) : all;
    const sortKey = { name: (row) => text(row.name), program: (row) => text(row.program), college: (row) => text(row.college), appliedOn: received, status: (row) => row.status, score: (row) => row.score ?? -1, aiScore: (row) => row.aiScore ?? -1 }[params.sortField] || received;
    const direction = params.sortDirection === "asc" ? 1 : -1;
    const sorted = [...shown].sort((a, b) => {
      if (params.videosFirst && a.hasVideo !== b.hasVideo) return a.hasVideo ? -1 : 1;
      const x = sortKey(a), y = sortKey(b);
      return direction * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y)));
    });
    const page = Math.max(1, Number(params.page) || 1), pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 25));
    const skills = Object.entries(tally(all.flatMap((row) => (row.skills || []).map((name) => ({ name }))), (item) => item.name)).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([name, count]) => ({ name, count }));
    return {
      items: sorted.slice((page - 1) * pageSize, page * pageSize).map((row) => structuredClone(row)), total: sorted.length, page, pageSize,
      counts: {
        statuses: tally(all, (row) => row.status), programs: tally(all, (row) => row.programId), schedules: tally(all, (row) => row.schedule),
        ...(params.facets ? { skills, aiRecommendations: tally(all, (row) => row.aiRecommendation), aiPending: all.filter((row) => row.aiReviewStatus === "pending").length, withVideo: all.filter((row) => row.hasVideo).length, bookmarked: all.filter((row) => row.bookmarked).length } : {}),
      },
      batches: [...new Set(rows.map((row) => row.batch).filter(Boolean))].sort(),
    };
  }
  const byId = (id) => rows.find((row) => row.id === id);
  function setStatus(row, status, expectedVersion) {
    if (!row) return { ok: false, error: "This application no longer exists." };
    if (expectedVersion != null && Number(expectedVersion) !== row.version) return { ok: false, error: "Someone else changed this application. Reload and try again." };
    if (row.status === "Joined") return { ok: false, error: "This applicant has joined; manage them in Interns." };
    Object.assign(row, { status, version: row.version + 1 });
    return { ok: true };
  }

  /** The AI review for one application, in the shape application.aiReview returns. */
  function aiReview(row) {
    if (!row) return { status: "none" };
    if (row.aiReviewStatus === "pending") return { status: "pending" };
    if (!row.aiRecommendation) return { status: "none" };
    const base = row.aiScore ?? 6;
    const clamp = (value) => Math.max(1, Math.min(10, Math.round(value)));
    return {
      status: "done", completedAt: new Date(Date.parse(received(row)) + 3 * 60_000).toISOString(),
      outcome: {
        score: row.aiScore, recommendation: row.aiRecommendation, model: "preview model", extraction: { method: "text", warnings: [] },
        reason: base >= 8 ? "Projects closely match the role and show real ownership." : base >= 6 ? "Relevant skills; limited practical experience so far." : "Few signs of the skills this role needs.",
        result: {
          summary: `${row.name.split(" ")[0]} studies at ${row.college} and lists ${(row.skills || []).join(" and ")} with ${base >= 7 ? "two solid" : "one small"} portfolio projects.`,
          strengths: [`Hands-on ${row.skills?.[0] || "project"} work`, "Clear, well-structured résumé"].slice(0, base >= 6 ? 2 : 1),
          concerns: base >= 8 ? [] : ["No internship experience yet", ...(base < 5 ? ["Projects are tutorial-level"] : [])],
          skills: row.skills || [], links: [row.github].filter(Boolean), confidence: 0.86,
          scores: { skillsFit: clamp(base), projects: clamp(base - 0.5), experience: clamp(base - 2), education: clamp(base + 0.5), presentation: clamp(base + 1) },
          candidate: { name: row.name, email: row.email, phone: row.phone, location: row.location },
          education: [{ degree: "B.Tech", field: "Computer Science", institution: row.college, year: "2027" }],
          experience: base >= 7 ? [{ role: "Freelance developer", organization: "Self-employed", duration: "6 months" }] : [],
          projects: [{ name: "Campus events app", technologies: row.skills || [] }],
        },
      },
    };
  }
  function reviewList(applicationId, account) {
    const list = reviews.get(applicationId) || [];
    const totals = list.map((review) => review.total).filter((value) => typeof value === "number");
    return { rubric: RUBRIC, reviews: list, mine: list.find((review) => review.reviewerId === account?.id) || null, average: totals.length ? totals.reduce((sum, value) => sum + value, 0) / totals.length : null };
  }

  return {
    rows,
    requests: {
      "application.get": (params) => { const row = byId(params.id); if (!row) throw Object.assign(new Error("This application no longer exists."), { code: "NOT_FOUND" }); return structuredClone(row); },
      "application.workflow": (params) => ({ offer: offerFor(params.applicationId), onboarding: onboardingFor(params.applicationId), intern: internFor(params.applicationId) }),
      "application.emails": (params) => {
        const row = byId(params.applicationId);
        if (!row) return { items: [] };
        return { items: row.history.filter((event) => event.email).map((event, index) => ({ id: `EML-${row.id}-${index}`, label: event.email, to: row.email, at: new Date(Date.parse(event.date) + 40_000).toISOString(), status: "sent" })) };
      },
      "application.aiReview": (params) => aiReview(byId(params.applicationId)),
      "review.list": (params, account) => reviewList(params.applicationId, account),
      "review.save": (params, account) => {
        const scores = params.scores || {};
        const weight = RUBRIC.reduce((sum, item) => sum + (scores[item.id] != null ? item.weight : 0), 0);
        const total = weight ? RUBRIC.reduce((sum, item) => sum + (Number(scores[item.id]) || 0) * item.weight, 0) / weight : null;
        const list = (reviews.get(params.applicationId) || []).filter((review) => review.reviewerId !== account?.id);
        list.push({ reviewerId: account?.id, reviewerName: account?.name || "Preview Admin", scores, comment: params.comment || "", total, updatedOn: new Date().toISOString() });
        reviews.set(params.applicationId, list);
        return reviewList(params.applicationId, account);
      },
      "interview.schedule": (params) => ({ id: `IVW-${params.applicationId}`, applicationId: params.applicationId, scheduledAt: params.scheduledAt, meetingUrl: params.meetingUrl, status: "Scheduled" }),
      "interview.cancel": (params) => ({ id: `IVW-${params.applicationId}`, applicationId: params.applicationId, scheduledAt: new Date(Date.now() + DAY).toISOString(), meetingUrl: "https://meet.example.com/olentra-interview", status: "Cancelled", cancelReason: params.reason || "" }),
      "application.list": (params, account) => list(params, account),
      "application.bulkUpdate": (params) => (params.items || []).map(({ id, expectedVersion }) => {
        const row = byId(id);
        if (row && params.path && !["Applied", "Under Review", "Shortlisted"].includes(row.status)) return { id, ok: false, error: "Already decided." };
        return { id, ...setStatus(row, params.status, expectedVersion) };
      }),
      "application.update": (params) => {
        const row = byId(params.id);
        const status = params.patch?.status || params.status;
        if (status && status !== row?.status) {
          const outcome = setStatus(row, status, params.expectedVersion);
          if (!outcome.ok) throw Object.assign(new Error(outcome.error), { code: "CONFLICT" });
          row.history.push({ id: `HST-${row.id}-${row.history.length}`, title: `Status changed to ${status}`, date: new Date().toISOString(), detail: "Changed by Preview Admin.", ...(["Shortlisted", "Selected", "Rejected"].includes(status) ? { email: { Shortlisted: "You've been shortlisted", Selected: "You're selected", Rejected: "Application not selected" }[status] } : {}) });
        }
        if (Array.isArray(params.patch?.notes)) Object.assign(row, { notes: params.patch.notes, version: row.version + 1 });
        return structuredClone(row);
      },
      "application.assign": (params) => {
        const reviewer = REVIEWERS.find((item) => item.id === params.assigneeId) || null;
        for (const id of params.applicationIds || []) { const row = byId(id); if (row) Object.assign(row, { assignedToId: reviewer?.id || null, assignedToName: reviewer?.name || "" }); }
        return { assigneeName: reviewer?.name || null };
      },
      "application.bookmark": (params) => {
        for (const id of params.applicationIds || []) { const row = byId(id); if (row) Object.assign(row, { bookmarked: Boolean(params.bookmarked), bookmarkedByName: params.bookmarked ? "Preview Admin" : "", bookmarkedOn: params.bookmarked ? new Date().toISOString() : null }); }
        return { ok: true };
      },
      "application.aiReviewRerun": (params) => {
        let queued = 0, skipped = 0;
        for (const id of params.applicationIds || []) { const row = byId(id); if (row?.resumeAttachmentId) { row.aiReviewStatus = "pending"; queued += 1; } else skipped += 1; }
        return { queued, skipped };
      },
      "application.aiReviewBackfill": () => { const waiting = rows.filter((row) => row.resumeAttachmentId && !row.aiReviewStatus); waiting.forEach((row) => { row.aiReviewStatus = "pending"; }); return { queued: waiting.length }; },
      "application.aiQueue": () => ({ worker: "idle", queued: rows.filter((row) => row.aiReviewStatus === "pending").length, done: rows.filter((row) => row.aiReviewStatus === "done").length, manual: 0, perMinute: 0, etaMinutes: 0 }),
      "application.unprocessed": (params) => {
        const items = matching(params).filter((row) => ["Applied", "Under Review"].includes(row.status)).map((row) => ({ applicationId: row.id, name: row.name, email: row.email, program: row.program, status: row.status, appliedOn: row.appliedOn, group: "unprocessed", blocked: false, delivery: null }));
        return { items, unprocessed: items.length, noEmail: 0 };
      },
      "offer.remind": (params) => { const row = byId(params.applicationId); if (row?.offerReminder) row.offerReminder.lastQueuedAt = new Date().toISOString(); return { queued: Boolean(row?.offerReminder) }; },
      "applicant.erase": (params) => {
        const index = rows.findIndex((row) => row.id === params.applicationId);
        if (index < 0) throw Object.assign(new Error("This application no longer exists."), { code: "NOT_FOUND" });
        if (rows[index].status === "Joined") throw Object.assign(new Error("Active internships are protected."), { code: "CONFLICT" });
        rows.splice(index, 1);
        return { erased: true };
      },
      "staff.reviewers": () => REVIEWERS,
      "view.list": () => views,
      "view.save": (params) => {
        const existing = views.find((view) => view.name === params.name);
        if (existing) { existing.filters = params.filters; return existing; }
        const view = { id: `VIEW-${views.length + 1}`, name: String(params.name), filters: params.filters || {} };
        views.push(view); return view;
      },
      "view.delete": (params) => { const index = views.findIndex((view) => view.id === params.id); if (index >= 0) views.splice(index, 1); return { ok: true }; },
    },
  };
}

/** A believable history for a sample application, ending at its current status (with the emails it triggered). */
function historyFor(row) {
  const start = Date.parse(row.history?.[0]?.date || `${row.appliedOn}T09:00:00+05:30`);
  const at = (hours) => new Date(start + hours * 3_600_000).toISOString();
  const steps = [{ id: `HST-${row.id}-0`, title: "Application received", date: at(0), detail: `Applied to ${row.program}.`, email: "Application received" }];
  const path = { Applied: [], "Under Review": ["Under Review"], Shortlisted: ["Under Review", "Shortlisted"], Selected: ["Under Review", "Shortlisted", "Selected"], Joined: ["Under Review", "Shortlisted", "Selected", "Joined"], Rejected: ["Under Review", "Rejected"], Declined: ["Under Review", "Shortlisted", "Selected", "Declined"], Withdrawn: ["Withdrawn"] }[row.status] || [];
  const emails = { Shortlisted: "You've been shortlisted", Selected: "You're selected", Rejected: "Application not selected" };
  path.forEach((status, index) => steps.push({ id: `HST-${row.id}-${index + 1}`, title: status === "Joined" ? "Onboarding approved, joined" : `Moved to ${status}`, date: at(20 + index * 30), detail: status === "Joined" ? "The internship started." : "By Neha Kapoor.", ...(emails[status] ? { email: emails[status] } : {}) }));
  return steps;
}
