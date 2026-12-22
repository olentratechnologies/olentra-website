import { isProjectWork } from "./project-work.mjs";
/**
 * The staff Overview (/intern/dashboard), worked out from the dashboard snapshot the page already
 * has. Nothing here touches React or the DOM, so every number on the page is tested with plain Node
 * (apps/web/scripts/intern-overview-model.test.mjs).
 *
 * Conventions:
 *  - `now` is a millisecond timestamp, passed in so tests and the page agree on "today".
 *  - Calendar days are India-time civil dates ("YYYY-MM-DD"), because the program runs on IST.
 *  - `can(permission)` mirrors staffAccess.hasStaffPermission for the signed-in staff member.
 *  - Every function copes with missing data and returns empty results rather than throwing.
 */

export const IST = "Asia/Kolkata";
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** Application statuses, in pipeline order; the last three close an application. */
export const PIPELINE_STATUSES = ["Applied", "Under Review", "Shortlisted", "Selected", "Joined"];
export const CLOSED_STATUSES = ["Rejected", "Declined", "Withdrawn"];
export const AWAITING_REVIEW = ["Applied", "Under Review"];
const OPEN_TASK_STATUSES = ["Todo", "In progress", "Changes requested"];
/** "3 tasks", "2 project submissions" (one per intern, for projects submitted whole), or both. */
const assignedWork = (tasks) => {
  const whole = tasks.filter(isProjectWork).length, single = tasks.length - whole;
  return [single ? plural(single, "task") : "", whole ? plural(whole, "project submission") : ""].filter(Boolean).join(" and ");
};

const list = (value) => (Array.isArray(value) ? value : []);
const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------------------------

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: IST, year: "numeric", month: "2-digit", day: "2-digit" });
/** The India-time calendar day of a moment, as "YYYY-MM-DD". */
export function civilDay(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : dayFormat.format(date);
}
/** Whole days from today (IST) to a civil day or moment; negative is in the past. */
export function daysFrom(now, value) {
  const target = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : civilDay(value);
  if (!target) return null;
  return Math.round((Date.parse(`${target}T00:00:00Z`) - Date.parse(`${civilDay(now)}T00:00:00Z`)) / DAY);
}
/** The moment an application arrived: its "Application received" history entry, else its applied day. */
export function receivedAt(application) {
  const entry = list(application?.history).find((item) => item?.title === "Application received" && item.date);
  if (entry && !Number.isNaN(Date.parse(entry.date))) return entry.date;
  const day = application?.appliedOn;
  return typeof day === "string" && day ? (day.length === 10 ? `${day}T00:00:00+05:30` : day) : null;
}
/** "Good morning" / "Good afternoon" / "Good evening", by India time. */
export function greeting(now) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: IST, hour: "2-digit", hourCycle: "h23" }).format(new Date(now)));
  return hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}
/** "Today", "Tomorrow", "Yesterday", else "Wed, 10 Dec", for a civil day relative to now. */
export function dayLabel(now, day, locale = "en-GB") {
  const offset = daysFrom(now, day);
  if (offset === 0) return "Today";
  if (offset === 1) return "Tomorrow";
  if (offset === -1) return "Yesterday";
  return new Date(`${day}T12:00:00+05:30`).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", timeZone: IST });
}

// ---------------------------------------------------------------------------------------------
// Headline numbers
// ---------------------------------------------------------------------------------------------

const monthTotal = (month) => count(month?.applications);
/** Change between the last two months, as a whole percentage; null when there's nothing to compare. */
export function monthOverMonth(months) {
  const series = list(months);
  const current = monthTotal(series.at(-1)), previous = monthTotal(series.at(-2));
  if (series.length < 2 || previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/**
 * The headline tiles. Each: { id, label, value, hint, tone, icon, href, delta, trend, footnote }.
 * Tiles a staff member can't use are left out, rather than shown as zero.
 */
export function overviewKpis({ data = {}, can = () => false, now = Date.now() } = {}) {
  const analytics = data.analytics || null;
  const counts = analytics?.statusCounts || {};
  const total = count(analytics?.totalApplications);
  const months = list(analytics?.months);
  const canApplications = can("applications.read");
  const appsHref = (status) => (canApplications ? `/intern/dashboard/applications${status ? `?status=${encodeURIComponent(status)}` : ""}` : null);
  const awaiting = AWAITING_REVIEW.reduce((sum, status) => sum + count(counts[status]), 0);
  const selected = count(counts.Selected), joined = count(counts.Joined);
  const selectionRate = total ? Math.round(((selected + joined) / total) * 100) : null;
  const thisMonth = monthTotal(months.at(-1));
  const tiles = [];
  if (analytics) {
    const change = monthOverMonth(months);
    tiles.push(
      { id: "applications", label: "Applications", value: total, tone: "blue", icon: "inbox", href: appsHref(),
        hint: "Every application received, in every status.", trend: months.map(monthTotal),
        delta: change === null ? null : { value: change, label: "vs last month" }, footnote: `${thisMonth.toLocaleString("en-US")} this month` },
      { id: "awaiting", label: "To review", value: awaiting, tone: awaiting ? "warning" : "neutral", icon: "hourglass", href: appsHref("Applied"),
        hint: "Applications still Applied or Under Review.", footnote: total ? `${Math.round((awaiting / total) * 100)}% of all applications` : null },
      { id: "shortlisted", label: "Shortlisted", value: count(counts.Shortlisted), tone: "purple", icon: "star", href: appsHref("Shortlisted"),
        hint: "Applications in Shortlisted right now (current status, not a running total)." },
      { id: "selected", label: "Selected", value: selected, tone: "green", icon: "check", href: appsHref("Selected"),
        hint: "Applications in Selected right now. The selection rate counts Selected and Joined.",
        footnote: selectionRate === null ? null : `${selectionRate}% selection rate` },
    );
  }
  if (can("interns.read")) {
    const interns = list(data.interns);
    const active = interns.filter((intern) => intern.status === "Active").length;
    const endingSoon = interns.filter((intern) => intern.status === "Active" && (daysFrom(now, intern.endOn) ?? 99) >= 0 && daysFrom(now, intern.endOn) <= 7).length;
    tiles.push({ id: "interns", label: "Active interns", value: active, tone: "teal", icon: "users", href: "/intern/dashboard/interns",
      hint: "Interns whose internship is running now (not paused, finished or dropped).",
      footnote: endingSoon ? `${endingSoon} finishing this week` : `${plural(interns.length, "intern")} in total` });
  }
  if (can("certificates.read")) {
    const certificates = list(data.certificates).filter((certificate) => certificate.status !== "Revoked");
    const recent = certificates.filter((certificate) => (daysFrom(now, certificate.issuedOn) ?? -99) >= -30).length;
    tiles.push({ id: "certificates", label: "Certificates", value: certificates.length, tone: "orange", icon: "award", href: "/intern/dashboard/certificates",
      hint: "Completion certificates issued and not revoked.", footnote: recent ? `${recent} in the last 30 days` : null });
  }
  return tiles;
}

// ---------------------------------------------------------------------------------------------
// Trend and pipeline
// ---------------------------------------------------------------------------------------------

/** The last `span` months: labels, totals and one series per role (draft roles left out). */
export function monthlySeries(analytics, { span = 12, programs = [] } = {}) {
  const months = list(analytics?.months).slice(-Math.max(1, span));
  const roles = list(programs).filter((program) => program.status !== "draft");
  return {
    months: months.map((month) => ({ key: month.month, label: month.label, total: monthTotal(month) })),
    series: roles.map((program) => ({ id: program.id, name: program.name, color: program.color || program.accent, values: months.map((month) => count(month.programs?.[program.id] ?? month[program.id])) })),
    total: months.reduce((sum, month) => sum + monthTotal(month), 0),
  };
}

/** Current status mix: the open pipeline in order, then the closed statuses, each with its share. */
export function pipeline(analytics, { canApplications = false } = {}) {
  const counts = analytics?.statusCounts || {};
  const total = count(analytics?.totalApplications) || Object.values(counts).reduce((sum, value) => sum + count(value), 0);
  const row = (status) => ({
    status, count: count(counts[status]),
    share: total ? Math.round((count(counts[status]) / total) * 1000) / 10 : 0,
    href: canApplications ? `/intern/dashboard/applications?status=${encodeURIComponent(status)}` : null,
  });
  const stages = PIPELINE_STATUSES.map(row), closed = CLOSED_STATUSES.map(row);
  return { total, stages, closed, open: stages.reduce((sum, stage) => sum + stage.count, 0) };
}

/** Ranked skills, with each one's share of the top skill (for bar lengths). */
export function topSkills(analytics, limit = 8) {
  const skills = list(analytics?.skills).filter((skill) => skill?.name).slice().sort((a, b) => count(b.count) - count(a.count)).slice(0, limit);
  const max = Math.max(1, ...skills.map((skill) => count(skill.count)));
  return skills.map((skill) => ({ name: skill.name, count: count(skill.count), ratio: count(skill.count) / max }));
}

// ---------------------------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------------------------

/** A role's application window as a short status: "Open", "Closes in 2 days", "Opens …", "Closed". */
export function windowStatus(program, now = Date.now()) {
  // Phases come from the service's resolveRoleWindow: "off", "upcoming", "open" or "closed".
  const window = program?.window || {};
  if (program?.enabled === false || window.phase === "off") return { label: "Switched off", tone: "neutral" };
  const closesAt = Date.parse(window.closesAt || ""), opensAt = Date.parse(window.opensAt || "");
  if (window.phase === "upcoming" || (Number.isFinite(opensAt) && opensAt > now)) {
    return { label: Number.isFinite(opensAt) ? `Opens ${relativeDays(opensAt - now)}` : "Opening soon", tone: "info" };
  }
  if (window.phase === "closed" || (Number.isFinite(closesAt) && closesAt <= now)) return { label: "Closed", tone: "neutral" };
  if (Number.isFinite(closesAt)) {
    const left = closesAt - now;
    return left <= 3 * DAY ? { label: `Closes ${relativeDays(left)}`, tone: "warning", closesAt: window.closesAt } : { label: "Open", tone: "success", closesAt: window.closesAt };
  }
  return { label: "Open", tone: "success" };
}
function relativeDays(ms) {
  if (ms < HOUR) return `in ${Math.max(1, Math.round(ms / MINUTE))} min`;
  if (ms < DAY) return `in ${Math.round(ms / HOUR)} h`;
  const days = Math.round(ms / DAY);
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

/** One row per published or archived role with applications: volume, share, trend and window. */
export function rolePerformance({ data = {}, now = Date.now() } = {}) {
  const analytics = data.analytics || null;
  const total = count(analytics?.totalApplications);
  const months = list(analytics?.months);
  return list(data.programs)
    .filter((program) => program.status !== "draft")
    .map((program) => {
      const applications = count(analytics?.byProgram?.[program.id]);
      const trend = months.map((month) => count(month.programs?.[program.id] ?? month[program.id]));
      return {
        id: program.id, name: program.name, color: program.color || program.accent || "var(--ad-blue)", status: program.status,
        applications, share: total ? Math.round((applications / total) * 100) : 0, trend,
        thisMonth: trend.at(-1) || 0, lastMonth: trend.at(-2) || 0,
        window: program.status === "archived" ? { label: "Archived", tone: "neutral" } : windowStatus(program, now),
        href: `/intern/dashboard/roles/${encodeURIComponent(program.id)}`,
      };
    })
    .filter((row) => row.status !== "archived" || row.applications > 0)
    .sort((a, b) => b.applications - a.applications);
}

// ---------------------------------------------------------------------------------------------
// Needs attention
// ---------------------------------------------------------------------------------------------

const SEVERITY = { critical: 0, warning: 1, info: 2 };

/**
 * A ranked to-do list for the signed-in staff member: what is waiting on the team, how much, and
 * where to deal with it. Each: { id, severity, count, title, detail, href, action }.
 */
export function attentionItems({ data = {}, can = () => false, isAdmin = false, now = Date.now() } = {}) {
  const items = [];
  const counts = data.analytics?.statusCounts || {};
  const applications = list(data.applications);
  const nameOf = (applicationId) => applications.find((row) => row.id === applicationId)?.name || null;

  if (can("applications.read")) {
    const awaiting = AWAITING_REVIEW.reduce((sum, status) => sum + count(counts[status]), 0)
      || applications.filter((row) => AWAITING_REVIEW.includes(row.status)).length;
    if (awaiting) {
      const oldest = applications.filter((row) => AWAITING_REVIEW.includes(row.status)).map(receivedAt).filter(Boolean).sort()[0];
      const waitedDays = oldest ? Math.floor((now - Date.parse(oldest)) / DAY) : null;
      items.push({ id: "review", severity: waitedDays !== null && waitedDays >= 7 ? "warning" : "info", count: awaiting,
        title: `${plural(awaiting, "application")} awaiting review`,
        detail: waitedDays ? `Oldest has waited ${plural(waitedDays, "day")}` : "Newest arrived today",
        href: "/intern/dashboard/applications?status=Applied", action: "Review" });
    }
    const aiPending = applications.filter((row) => row.aiReviewStatus === "pending").length;
    if (aiPending) items.push({ id: "ai", severity: "info", count: aiPending, title: `${plural(aiPending, "AI resume review")} in progress`, detail: "Recommendations appear as each review finishes", href: "/intern/dashboard/applications", action: "Open" });
    const today = civilDay(now);
    const interviews = list(data.interviews).filter((row) => row.status === "Scheduled" && Date.parse(row.scheduledAt) >= now - HOUR && civilDay(row.scheduledAt) === today);
    if (interviews.length) {
      const next = interviews.map((row) => row.scheduledAt).sort()[0];
      items.push({ id: "interviews", severity: "warning", count: interviews.length, title: `${plural(interviews.length, "interview")} today`,
        detail: `Next at ${timeIST(next)} IST${nameOf(interviews.find((row) => row.scheduledAt === next)?.applicationId) ? ` with ${nameOf(interviews.find((row) => row.scheduledAt === next).applicationId)}` : ""}`,
        href: "/intern/dashboard/applications?status=Shortlisted", action: "Prepare" });
    }
  }
  if (isAdmin) {
    // Selected candidates nobody has sent an offer to: their portal says "Your offer is being prepared"
    // until someone does. A Selected application with an offer always has it Sent (accepting joins them,
    // declining or withdrawing changes the status), so the rest are still waiting.
    // With more offers than the dashboard loads, the count can't be trusted, so it isn't shown.
    const sentOffers = list(data.offers).filter((offer) => offer.status === "Sent").length;
    const awaitingOffer = data.truncated?.offers ? 0 : Math.max(0, count(counts.Selected) - sentOffers);
    if (awaitingOffer) {
      items.push({ id: "offers-to-send", severity: "warning", count: awaitingOffer, title: `${plural(awaitingOffer, "selected candidate")}, no offer sent yet`,
        detail: "They see “Your offer is being prepared” until you send it", href: "/intern/dashboard/applications?status=Selected", action: "Send offers" });
    }
    const expiring = list(data.offers).filter((offer) => offer.status === "Sent" && Date.parse(offer.expiresOn) > now && Date.parse(offer.expiresOn) - now <= 3 * DAY);
    if (expiring.length) {
      const soonest = expiring.map((offer) => Date.parse(offer.expiresOn)).sort((a, b) => a - b)[0];
      items.push({ id: "offers", severity: soonest - now <= DAY ? "critical" : "warning", count: expiring.length, title: `${plural(expiring.length, "offer")} expiring soon`,
        detail: `First one expires ${relativeDays(soonest - now)}`, href: "/intern/dashboard/offers", action: "Follow up" });
    }
    const onboarding = list(data.onboarding).filter((row) => row.status === "Submitted").length;
    if (onboarding) items.push({ id: "onboarding", severity: "warning", count: onboarding, title: `${plural(onboarding, "onboarding form")} to approve`, detail: "Interns can't start until onboarding is approved", href: "/intern/dashboard/offers", action: "Approve" });
  }
  if (can("submissions.read")) {
    const pending = list(data.submissions).filter((row) => row.status === "Submitted").length;
    if (pending) items.push({ id: "submissions", severity: "info", count: pending, title: `${plural(pending, "submission")} waiting for feedback`, detail: "Interns are waiting on a review", href: "/intern/dashboard/projects", action: "Give feedback" });
  }
  if (can("tasks.read")) {
    const late = list(data.tasks).filter((task) => OPEN_TASK_STATUSES.includes(task.status) && (daysFrom(now, task.dueOn) ?? 0) < 0);
    if (late.length) items.push({ id: "tasks", severity: late.length >= 5 ? "critical" : "warning", count: late.length, title: `${assignedWork(late)} overdue`, detail: "Past their due date and not handed in", href: "/intern/dashboard/projects", action: "Check in" });
  }
  if (can("interns.read")) {
    const ending = list(data.interns).filter((intern) => intern.status === "Active" && (daysFrom(now, intern.endOn) ?? -1) >= 0 && daysFrom(now, intern.endOn) <= 7).length;
    if (ending) items.push({ id: "ending", severity: "info", count: ending, title: `${plural(ending, "intern")} finishing this week`, detail: "Plan certificates and feedback", href: "/intern/dashboard/interns", action: "View" });
  }
  if (can("programs.view") || isAdmin) {
    const closing = list(data.programs).filter((program) => program.status === "published" && windowStatus(program, now).tone === "warning");
    if (closing.length) items.push({ id: "windows", severity: "warning", count: closing.length, title: closing.length === 1 ? `${closing[0].name} closes soon` : `${plural(closing.length, "role")} closing soon`,
      detail: windowStatus(closing[0], now).label, href: "/intern/dashboard/roles", action: "Extend" });
  }
  return items.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity] || b.count - a.count);
}

const timeFormat = new Intl.DateTimeFormat("en-IN", { timeZone: IST, hour: "numeric", minute: "2-digit" });
/** "3:30 pm", India time. */
export function timeIST(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : timeFormat.format(date);
}

// ---------------------------------------------------------------------------------------------
// Agenda
// ---------------------------------------------------------------------------------------------

/**
 * The next `days` days (today included), grouped by IST day: interviews, offer expiries, intern
 * start and end dates, task due dates and role windows closing. Days without events are left out.
 */
export function agenda({ data = {}, can = () => false, isAdmin = false, now = Date.now(), days = 7 } = {}) {
  const today = civilDay(now);
  const within = (day) => { const offset = daysFrom(now, day); return offset !== null && offset >= 0 && offset < days; };
  const applications = list(data.applications);
  const nameOf = (applicationId, fallback = "An applicant") => applications.find((row) => row.id === applicationId)?.name || fallback;
  const events = [];
  if (can("applications.read")) {
    for (const row of list(data.interviews)) {
      if (row.status !== "Scheduled" || Date.parse(row.scheduledAt) < now - HOUR || !within(civilDay(row.scheduledAt))) continue;
      events.push({ id: `interview-${row.id}`, kind: "interview", day: civilDay(row.scheduledAt), at: row.scheduledAt, title: `Interview · ${nameOf(row.applicationId)}`, detail: `${timeIST(row.scheduledAt)} IST`, href: `/intern/dashboard/applications/${encodeURIComponent(row.applicationId)}`, tone: "accent" });
    }
  }
  if (isAdmin) {
    for (const offer of list(data.offers)) {
      if (offer.status !== "Sent" || Date.parse(offer.expiresOn) < now || !within(civilDay(offer.expiresOn))) continue;
      events.push({ id: `offer-${offer.id}`, kind: "offer", day: civilDay(offer.expiresOn), at: offer.expiresOn, title: `Offer expires · ${nameOf(offer.applicationId)}`, detail: `${timeIST(offer.expiresOn)} IST`, href: "/intern/dashboard/offers", tone: "warning" });
    }
  }
  if (can("interns.read")) {
    for (const intern of list(data.interns)) {
      const name = nameOf(intern.applicationId, "An intern");
      if (intern.status === "Active" && within(intern.startOn) && intern.startOn !== undefined && daysFrom(now, intern.startOn) >= 0) events.push({ id: `start-${intern.applicationId}`, kind: "start", day: intern.startOn, at: null, title: `Starts · ${name}`, detail: intern.batch || "Internship begins", href: "/intern/dashboard/interns", tone: "success" });
      if (intern.status === "Active" && within(intern.endOn)) events.push({ id: `end-${intern.applicationId}`, kind: "end", day: intern.endOn, at: null, title: `Finishes · ${name}`, detail: "Last day of the internship", href: "/intern/dashboard/interns", tone: "info" });
    }
  }
  if (can("tasks.read")) {
    const due = new Map();
    for (const task of list(data.tasks)) if (OPEN_TASK_STATUSES.includes(task.status) && within(task.dueOn)) due.set(task.dueOn, [...(due.get(task.dueOn) || []), task]);
    for (const [day, tasks] of due) events.push({ id: `tasks-${day}`, kind: "tasks", day, at: null, title: `${assignedWork(tasks)} due`, detail: "Open work across projects", href: "/intern/dashboard/projects", tone: "neutral" });
  }
  if (can("programs.view") || isAdmin) {
    for (const program of list(data.programs)) {
      const closesAt = program?.window?.closesAt;
      if (program.status !== "published" || !closesAt || Date.parse(closesAt) < now || !within(civilDay(closesAt))) continue;
      events.push({ id: `window-${program.id}`, kind: "window", day: civilDay(closesAt), at: closesAt, title: `Applications close · ${program.name}`, detail: `${timeIST(closesAt)} IST`, href: `/intern/dashboard/roles/${encodeURIComponent(program.id)}`, tone: "danger" });
    }
  }
  const byDay = new Map();
  for (const event of events) { if (!byDay.has(event.day)) byDay.set(event.day, []); byDay.get(event.day).push(event); }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, items]) => ({ day, label: dayLabel(now, day), isToday: day === today, items: items.sort((a, b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity) || a.title.localeCompare(b.title)) }));
}

// ---------------------------------------------------------------------------------------------
// Recent applications and activity
// ---------------------------------------------------------------------------------------------

export const APPLICATION_TABS = [
  { id: "all", label: "All" },
  { id: "awaiting", label: "Awaiting review" },
  { id: "shortlisted", label: "Shortlisted" },
  { id: "today", label: "Today" },
];
/** The newest applications for a tab, newest first, each with its exact arrival time. */
export function recentApplications(applications, { tab = "all", now = Date.now(), limit = 6 } = {}) {
  const today = civilDay(now);
  const keep = {
    all: () => true,
    awaiting: (row) => AWAITING_REVIEW.includes(row.status),
    shortlisted: (row) => row.status === "Shortlisted",
    today: (row) => civilDay(receivedAt(row) || 0) === today,
  }[tab] || (() => true);
  return list(applications)
    .map((row) => ({ ...row, receivedAt: receivedAt(row) }))
    .filter(keep)
    .sort((a, b) => (Date.parse(b.receivedAt || 0) || 0) - (Date.parse(a.receivedAt || 0) || 0))
    .slice(0, limit);
}
/** How many applications each tab would show (for the tab counters). */
export function applicationTabCounts(applications, now = Date.now()) {
  return Object.fromEntries(APPLICATION_TABS.map((tab) => [tab.id, recentApplications(applications, { tab: tab.id, now, limit: Infinity }).length]));
}

export const ACTIVITY_FILTERS = [
  { id: "all", label: "All" },
  { id: "applications", label: "Applications", icons: ["application", "clipboard", "star", "users"] },
  { id: "offers", label: "Offers", icons: ["send", "check", "calendar"] },
  { id: "program", label: "Program", icons: ["settings", "briefcase", "certificate"] },
];
/** Activity grouped into India-time days, newest first, optionally filtered by kind. */
export function groupActivity(activity, { now = Date.now(), filter = "all", limit = 12 } = {}) {
  const icons = ACTIVITY_FILTERS.find((entry) => entry.id === filter)?.icons;
  const rows = list(activity)
    .filter((row) => row?.occurredOn && !Number.isNaN(Date.parse(row.occurredOn)))
    .filter((row) => !icons || icons.includes(row.icon))
    .sort((a, b) => Date.parse(b.occurredOn) - Date.parse(a.occurredOn))
    .slice(0, limit);
  const groups = [];
  for (const row of rows) {
    const day = civilDay(row.occurredOn);
    if (groups.at(-1)?.day !== day) groups.push({ day, label: dayLabel(now, day), items: [] });
    groups.at(-1).items.push(row);
  }
  return groups;
}

// ---------------------------------------------------------------------------------------------
// Interns and projects
// ---------------------------------------------------------------------------------------------

export const INTERN_STATUSES = ["Active", "Paused", "Completed", "Dropped"];
/** Intern status split, who finishes soon and how projects are going. */
export function internsSummary({ data = {}, now = Date.now(), can = () => false } = {}) {
  const interns = can("interns.read") ? list(data.interns) : [];
  const applications = list(data.applications);
  const counts = Object.fromEntries(INTERN_STATUSES.map((status) => [status, interns.filter((intern) => intern.status === status).length]));
  const endingSoon = interns
    .filter((intern) => intern.status === "Active" && (daysFrom(now, intern.endOn) ?? -1) >= 0)
    .map((intern) => ({ applicationId: intern.applicationId, name: applications.find((row) => row.id === intern.applicationId)?.name || "Intern", endOn: intern.endOn, daysLeft: daysFrom(now, intern.endOn) }))
    .sort((a, b) => a.daysLeft - b.daysLeft)
    .slice(0, 4);
  const projects = (can("projects.read") || can("projects.summary") ? list(data.projects) : [])
    .filter((project) => project.status !== "Completed")
    .map((project) => ({ id: project.id, name: project.name, status: project.status, progress: Math.max(0, Math.min(100, count(project.progress))), dueOn: project.dueOn || null, daysLeft: project.dueOn ? daysFrom(now, project.dueOn) : null, team: list(project.team).length }))
    .sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999))
    .slice(0, 4);
  return { total: interns.length, counts, endingSoon, projects, completedProjects: list(data.projects).filter((project) => project.status === "Completed").length };
}

// ---------------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------------

/** Rows for the "Summary" CSV: one line per headline number, pipeline stage and role. */
export function summaryRows({ kpis = [], flow = null, roles = [] } = {}) {
  const rows = [["Section", "Metric", "Value"]];
  for (const tile of kpis) rows.push(["Headline", tile.label, String(tile.value)]);
  for (const stage of [...(flow?.stages || []), ...(flow?.closed || [])]) rows.push(["Pipeline", stage.status, `${stage.count} (${stage.share}%)`]);
  for (const role of roles) rows.push(["Roles", role.name, `${role.applications} applications (${role.share}%), ${role.window?.label || ""}`.trim()]);
  return rows;
}
