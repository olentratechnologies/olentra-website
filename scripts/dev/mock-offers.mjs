// The Offers page for the database-free preview (scripts/dev/mock-intern-backend.mjs). Offers and
// offer versions are made, in the real database's shape, from synthetic applications, and the real
// offer-list module turns them into rows and does the filtering, counting, sorting and paging.
// Also covered: the follow-up checklists (onboarding approvals and reminders, extending offers,
// expired-offer emails, Day-1 assignment) and their email delivery states. Everything lives in
// memory; no email is sent and nothing reaches the real service.
//
// Three sets of records:
//   sample      offers for the sample applications in mock-applications.mjs (the default)
//   controlled  a small fixed set with known IDs, for checking links and labels (__mock?offers=controlled)
//   test        what an admin sees in Test mode (any request with testMode: true), in both modes
// In the controlled set, OL-CTRL-PT-01 (Dev Mehta, part-time) is the offer whose deadline can be
// made to pass while a page is open: __mock?offerDeadline=40 moves it to 40 seconds from now.
// __mock?latency=1500 delays every answer below by 1.5 seconds (latency=0 stops it), to see a
// page while its next results are still loading.
import { offerRows, pageOfferRows } from "../../backend/realtime-server/src/modules/lifecycle/offer-list.ts";
import { internScheduleLabel } from "../../backend/realtime-server/src/modules/programs/opportunities.mjs";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const civil = (ms) => new Date(ms + 5.5 * HOUR).toISOString().slice(0, 10);
const addDays = (day, days) => civil(Date.parse(`${day}T00:00:00+05:30`) + days * DAY);
const STIPENDS = [[0, "month"], [0, "month"], [5000, "month"], [0, "month"], [10000, "month"], [8000, "month"]];
const iso = (ms) => new Date(ms).toISOString();

/** An empty set of records: `apps()` gives the applications its offers belong to. */
function dataset(apps, now) {
  const ds = { apps, offers: [], versions: [], onboarding: new Map(), assignments: new Map(), notified: new Set(), deliveries: new Map(), now };
  ds.byId = (id) => ds.apps().find((row) => row.id === id);
  ds.at = (days) => iso(now + days * DAY);
  // The fields every offer document copies from its application.
  ds.base = (app, index, { startIn = 7, months = 1, instant = index % 5 === 1 } = {}) => {
    const startOn = civil(now + startIn * DAY);
    const [stipend, stipendPeriod] = STIPENDS[index % STIPENDS.length];
    return {
      applicationId: app.id, name: app.name, email: app.email, college: app.college, program: app.program,
      startOn, endOn: addDays(startOn, months * 30), durationLabel: `${months} calendar ${months === 1 ? "month" : "months"}`,
      workMode: "remote", schedule: internScheduleLabel(app.schedule), stipend, stipendPeriod,
      ...(instant ? { route: "instant" } : {}),
    };
  };
  ds.add = (offer, history = []) => {
    ds.offers.push(offer);
    history.forEach((version) => ds.versions.push(version));
    const current = { ...offer, version: offer.currentVersion, ...(offer.status !== "Sent" ? { decision: offer.status } : {}) };
    ds.versions.push(current);
    return current;
  };
  ds.accepted = () => ds.offers.filter((offer) => offer.status === "Accepted" && ds.byId(offer.applicationId));
  return ds;
}

/** Offers for the sample applications: every status, revisions, a direct enrolment, a bounced email. */
function sampleDataset(rows, now) {
  const ds = dataset(() => rows, now);
  const { at, base, add } = ds;
  // Selected: offers waiting for an answer, a few already past their deadline, and one revised.
  rows.filter((row) => row.status === "Selected").forEach((app, index) => {
    const expired = index % 3 === 2;
    const sentDaysAgo = expired ? 9 + index : 1 + (index % 5);
    const deadline = expired ? -(1 + index) : [0.6, 1.4, 3, 5, 9, 12, 14][index % 7];
    const offer = { ...base(app, index, { startIn: 6 + index }), status: "Sent", sentOn: at(-sentDaysAgo), issueDate: at(-sentDaysAgo), expiresOn: at(deadline), currentVersion: index === 1 ? 2 : 1 };
    const history = index === 1 ? [{ ...offer, version: 1, sentOn: at(-sentDaysAgo - 4), issueDate: at(-sentDaysAgo - 4), startOn: civil(now + 3 * DAY), endOn: civil(now + 33 * DAY) }] : [];
    add(offer, history);
  });
  // Joined: accepted offers, one a direct enrolment and two accepted on their second version.
  rows.filter((row) => row.status === "Joined").forEach((app, index) => {
    const sent = -(18 + index * 2), decided = sent + 1.5;
    const offer = { ...base(app, index, { startIn: sent + 6, months: index % 4 === 0 ? 2 : 1 }), status: "Accepted", sentOn: at(sent), issueDate: at(sent), expiresOn: at(sent + 5), decidedOn: at(decided), currentVersion: index === 2 || index === 7 ? 2 : 1, ...(index === 0 ? { route: "direct", direct: true } : {}) };
    const history = offer.currentVersion === 2 ? [{ ...offer, version: 1, decision: "Superseded", sentOn: at(sent - 3), issueDate: at(sent - 3), decidedOn: at(sent) }] : [];
    add(offer, history);
  });
  // Declined, and a couple of offers withdrawn before the applicant withdrew.
  rows.filter((row) => row.status === "Declined").forEach((app, index) => {
    add({ ...base(app, index, { startIn: 5 }), status: "Declined", sentOn: at(-12 - index), issueDate: at(-12 - index), expiresOn: at(-7 - index), decidedOn: at(-10 - index), currentVersion: 1 });
  });
  rows.filter((row) => row.status === "Withdrawn").slice(0, 2).forEach((app, index) => {
    add({ ...base(app, index + 2, { startIn: 4 }), status: "Withdrawn", sentOn: at(-15 - index), issueDate: at(-15 - index), expiresOn: at(-10 - index), decidedOn: at(-13 - index), currentVersion: 1 });
  });
  ds.accepted().forEach((offer, index) => {
    ds.onboarding.set(offer.applicationId, index < 4 ? { status: "Submitted", submittedOn: at(-(index + 1) / 3) } : index < 9 ? { status: index % 2 ? "Draft" : "Not started", ...(index === 5 ? { remindedAt: at(-0.2) } : {}) } : { status: "Approved" });
  });
  // One reminder that bounced, so the "failed" state shows.
  const bounced = ds.accepted()[6];
  if (bounced) ds.deliveries.set(`onboarding:${bounced.applicationId}`, { status: "failed", at: at(-1), error: "Mailbox unavailable (550)." });
  ds.accepted().slice(9, 13).forEach((offer, index) => {
    const sentAt = at(-(index + 1) / 2);
    ds.assignments.set(offer.applicationId, { sentAt, dueAt: iso(Date.parse(sentAt) + DAY) });
    ds.deliveries.set(`assessment:${offer.applicationId}`, { status: "sent", at: sentAt });
  });
  return ds;
}

/** A synthetic application for the fixed sets (example.com addresses only). */
const app = (id, name, schedule, program = "Software Engineer Intern", college = "Example Institute of Technology") => ({
  id, name, schedule, program, college, email: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`,
  phone: "+91 55555 00000", location: "Hyderabad, India", skills: ["React", "SQL"], resumeAttachmentId: null,
});

/**
 * The fixed set, built afresh each time it's switched on. IDs and outcomes never change:
 *   OL-CTRL-FT-01  Asha Rao      full-time  v1 replaced, v2 waiting (3 days left)
 *   OL-CTRL-FT-02  Bilal Khan    full-time  accepted, onboarding submitted and ready to approve
 *   OL-CTRL-FT-03  Chitra Nair   full-time  waiting, deadline extended (its version keeps the old date)
 *   OL-CTRL-PT-01  Dev Mehta     part-time  waiting, deadline in 2 hours (or what offerDeadline sets)
 *   OL-CTRL-PT-02  Esha Iyer     part-time  expired unanswered 2 days ago
 *   OL-CTRL-PT-03  Farhan Ali    part-time  declined
 */
function controlledDataset(now) {
  const apps = [
    app("OL-CTRL-FT-01", "Asha Rao", "full_time"), app("OL-CTRL-FT-02", "Bilal Khan", "full_time"), app("OL-CTRL-FT-03", "Chitra Nair", "full_time"),
    app("OL-CTRL-PT-01", "Dev Mehta", "part_time"), app("OL-CTRL-PT-02", "Esha Iyer", "part_time"), app("OL-CTRL-PT-03", "Farhan Ali", "part_time"),
  ];
  const ds = dataset(() => apps, now);
  const { at, base, add } = ds;
  const asha = { ...base(apps[0], 0, { startIn: 10 }), status: "Sent", sentOn: at(-1), issueDate: at(-1), expiresOn: at(3), currentVersion: 2 };
  add(asha, [{ ...asha, version: 1, sentOn: at(-4), issueDate: at(-4), startOn: civil(now + 6 * DAY), endOn: civil(now + 36 * DAY), decision: "Superseded", decidedOn: at(-1) }]);
  add({ ...base(apps[1], 2, { startIn: -2 }), status: "Accepted", sentOn: at(-9), issueDate: at(-9), expiresOn: at(-4), decidedOn: at(-7), currentVersion: 1 });
  // Extended the way the real service does it: only the offer's deadline moves.
  const chitra = add({ ...base(apps[2], 3, { startIn: 12 }), status: "Sent", sentOn: at(-6), issueDate: at(-6), expiresOn: at(2), extendedOn: at(-0.5), previousExpiresOn: at(-1), currentVersion: 1 });
  chitra.expiresOn = at(-1);
  ds.deadlineOffer = { ...base(apps[3], 4, { startIn: 8, instant: true }), status: "Sent", sentOn: at(-2), issueDate: at(-2), expiresOn: iso(now + 2 * HOUR), currentVersion: 1 };
  ds.deadlineVersion = add(ds.deadlineOffer);
  add({ ...base(apps[4], 0, { startIn: 3 }), status: "Sent", sentOn: at(-8), issueDate: at(-8), expiresOn: at(-2), currentVersion: 1 });
  add({ ...base(apps[5], 1, { startIn: 3 }), status: "Declined", sentOn: at(-10), issueDate: at(-10), expiresOn: at(-5), decidedOn: at(-8), currentVersion: 1 });
  ds.onboarding.set("OL-CTRL-FT-02", { status: "Submitted", submittedOn: at(-0.3) });
  return ds;
}

/** Test mode's records: synthetic test accounts only, never shown outside Test mode. */
function testDataset(now) {
  const apps = [app("OL-TEST-FT-01", "Test Gita Shah", "full_time"), app("OL-TEST-PT-01", "Test Hari Rao", "part_time", "Digital Marketing Intern")];
  const ds = dataset(() => apps, now);
  const { at, base, add } = ds;
  add({ ...base(apps[0], 0, { startIn: 9 }), status: "Sent", sentOn: at(-1), issueDate: at(-1), expiresOn: at(5), currentVersion: 1 });
  add({ ...base(apps[1], 1, { startIn: -1 }), status: "Accepted", sentOn: at(-6), issueDate: at(-6), expiresOn: at(-1), decidedOn: at(-4), currentVersion: 1 });
  ds.onboarding.set("OL-TEST-PT-01", { status: "Not started" });
  return ds;
}

/** The requests, answered from one set of records. */
function handlers(ds) {
  const delivery = (kind, id) => ds.deliveries.get(`${kind}:${id}`) || null;
  // Queued emails "go out" a few seconds later, like the real mail queue (nothing is really sent).
  const send = (kind, ids) => {
    for (const id of ids) {
      ds.deliveries.set(`${kind}:${id}`, { status: "queued", at: iso(Date.now()) });
      setTimeout(() => ds.deliveries.set(`${kind}:${id}`, { status: "sent", at: iso(Date.now()) }), 3500);
    }
  };
  const isExpired = (offer) => offer.status === "Sent" && Date.parse(offer.expiresOn) <= Date.now();
  const person = (offer) => { const row = ds.byId(offer.applicationId) || {}; return { applicationId: offer.applicationId, name: row.name || offer.name, email: row.email || offer.email, program: row.program || offer.program, scheduleId: row.schedule || "" }; };
  const inView = (params) => (offer) => {
    const row = ds.byId(offer.applicationId);
    return row && (params.schedule !== "full_time" && params.schedule !== "part_time" ? true : row.schedule === params.schedule);
  };
  const chosen = (params) => new Set(Array.isArray(params.applicationIds) ? params.applicationIds.map(String) : []);
  const extendedDeadline = (offer, days) => iso(Math.max(Date.parse(offer.expiresOn), Date.now()) + days * DAY);
  const dayCount = (params) => Math.max(1, Math.min(30, Math.trunc(Number(params.days) || 3)));
  const reviewQueue = (params) => ds.accepted().filter(inView(params)).filter((offer) => ds.onboarding.get(offer.applicationId)?.status === "Submitted").map((offer, index) => {
    const row = ds.byId(offer.applicationId);
    const ready = index !== 2;
    return {
      ...person(offer), startOn: offer.startOn, submittedOn: ds.onboarding.get(offer.applicationId).submittedOn, ready,
      blocked: ready ? null : "The program terms haven't been acknowledged yet.", pendingDocs: [], documents: {},
      details: { phone: row.phone, college: row.college, location: row.location, skills: row.skills || [], acknowledged: ready, resumeAttachmentId: row.resumeAttachmentId },
    };
  });
  return {
    "offer.list": (params) => {
      const apps = new Map(ds.apps().map((row) => [row.id, row]));
      const live = ds.offers.filter((offer) => apps.has(offer.applicationId));
      return pageOfferRows(offerRows(live, ds.versions.filter((version) => apps.has(version.applicationId)), apps, Date.now()), params);
    },
    "offer.extendable": (params) => {
      const days = dayCount(params);
      const items = ds.offers.filter(inView(params)).filter((offer) => offer.status === "Sent").map((offer) => ({
        ...person(offer), state: isExpired(offer) ? "Expired" : "Open", expiresOn: offer.expiresOn, newExpiresOn: extendedDeadline(offer, days),
        blocked: null, delivery: delivery("extended", offer.applicationId),
      }));
      return { count: items.length, items };
    },
    "offer.extendMany": (params) => {
      const days = dayCount(params), ids = chosen(params);
      // Like the real service: only the offer's own deadline moves, not its version's.
      const picked = ds.offers.filter((offer) => offer.status === "Sent" && ids.has(offer.applicationId) && inView(params)(offer));
      for (const offer of picked) { offer.expiresOn = extendedDeadline(offer, days); ds.notified.delete(offer.applicationId); }
      send("extended", picked.map((offer) => offer.applicationId));
      return { extended: picked.length, skipped: [] };
    },
    "offer.expiredNotices": (params) => {
      const items = ds.offers.filter(inView(params)).filter(isExpired).map((offer) => ({
        ...person(offer), expiresOn: offer.expiresOn, notified: ds.notified.has(offer.applicationId), blocked: null, delivery: delivery("expired", offer.applicationId),
      }));
      return { count: items.length, pending: items.filter((item) => !item.notified).length, items };
    },
    "offer.notifyExpired": (params) => {
      const ids = [...chosen(params)].filter((id) => ds.offers.some((offer) => offer.applicationId === id && isExpired(offer) && inView(params)(offer)) && !ds.notified.has(id));
      ids.forEach((id) => ds.notified.add(id));
      send("expired", ids);
      return { notified: ids.length, skipped: [] };
    },
    "onboarding.reviewQueue": (params) => {
      const items = reviewQueue(params);
      return { count: items.length, ready: items.filter((item) => item.ready).length, checklist: [], items };
    },
    "onboarding.approveMany": (params) => {
      const ready = new Set(reviewQueue({}).filter((item) => item.ready).map((item) => item.applicationId));
      const approved = [], skipped = [];
      for (const id of chosen(params)) {
        if (ready.has(id)) { ds.onboarding.set(id, { status: "Approved" }); approved.push(id); } else skipped.push({ applicationId: id, reason: "Not ready to approve." });
      }
      return { approved: approved.length, applicationIds: approved, skipped };
    },
    "onboarding.pending": (params) => {
      const items = ds.accepted().filter(inView(params)).filter((offer) => ["Draft", "Not started"].includes(ds.onboarding.get(offer.applicationId)?.status)).map((offer) => {
        const state = ds.onboarding.get(offer.applicationId);
        return { ...person(offer), onboardingStatus: state.status, remindedRecently: Boolean(state.remindedAt && Date.parse(state.remindedAt) > Date.now() - DAY), delivery: delivery("onboarding", offer.applicationId) };
      });
      return { count: items.length, items };
    },
    "onboarding.remindAll": (params) => {
      let queued = 0, skipped = 0;
      for (const id of chosen(params)) {
        const state = ds.onboarding.get(id);
        if (!state || !["Draft", "Not started"].includes(state.status)) continue;
        if (state.remindedAt && Date.parse(state.remindedAt) > Date.now() - DAY) { skipped++; continue; }
        state.remindedAt = iso(Date.now()); queued++;
        send("onboarding", [id]);
      }
      return { queued, skipped };
    },
    "assessment.eligible": (params) => {
      const items = ds.accepted().filter(inView(params)).map((offer) => ({ ...person(offer), ...(ds.assignments.get(offer.applicationId) || { sentAt: null, dueAt: null }), delivery: delivery("assessment", offer.applicationId) }));
      return { count: items.length, pending: items.filter((item) => !item.sentAt).length, items };
    },
    "assessment.sendMany": (params) => {
      const ids = [...chosen(params)].filter((id) => ds.accepted().some((offer) => offer.applicationId === id) && !ds.assignments.has(id));
      const sentAt = iso(Date.now()), dueAt = iso(Date.now() + DAY);
      ids.forEach((id) => ds.assignments.set(id, { sentAt, dueAt }));
      send("assessment", ids);
      return { sent: ids.length, skipped: [], dueAt };
    },
  };
}

// assessment.eligible / sendMany are answered by the real assessments module (mock-assignments.mjs).
const METHODS = ["offer.list", "offer.extendable", "offer.extendMany", "offer.expiredNotices", "offer.notifyExpired", "onboarding.reviewQueue", "onboarding.approveMany", "onboarding.pending", "onboarding.remindAll"];

/** `rows`: the live sample applications (mock-applications.mjs), so erased applicants drop out. */
export function createOffersMock({ rows, now = Date.now() }) {
  const sample = sampleDataset(rows, now);
  let controlled = null, test = testDataset(Date.now()), mode = "sample", latency = 0;
  const pick = (params) => (params?.testMode === true ? test : mode === "controlled" ? controlled : sample);
  return {
    get mode() { return mode; },
    get latency() { return latency; },
    setLatency(ms) { latency = Math.max(0, Math.min(10_000, Math.trunc(Number(ms)) || 0)); },
    /** "controlled" (re)builds the fixed set and the Test mode records; anything else goes back to the sample. */
    setMode(next) {
      mode = next === "controlled" ? "controlled" : "sample";
      if (mode === "controlled") { controlled = controlledDataset(Date.now()); test = testDataset(Date.now()); }
    },
    /** Dev Mehta's offer (OL-CTRL-PT-01) now ends `seconds` from now; switches to the controlled set. */
    setDeadline(seconds) {
      if (mode !== "controlled") this.setMode("controlled");
      const expiresOn = iso(Date.now() + Math.max(1, Number(seconds) || 40) * 1000);
      controlled.deadlineOffer.expiresOn = expiresOn;
      controlled.deadlineVersion.expiresOn = expiresOn;
      return expiresOn;
    },
    requests: Object.fromEntries(METHODS.map((method) => [method, async (params = {}) => {
      if (latency) await new Promise((resolve) => setTimeout(resolve, latency));
      return handlers(pick(params))[method](params);
    }])),
  };
}
