// The candidate portal's home page, worked out without React so it can be unit-tested.
// Everything here reads the snapshot's `my` plus the small per-feature answers the page already
// loads (handbook, daily update, weekly check-in); nothing new is fetched.

import { needsPolicyConfirmation } from "./offer-agreement.mjs";
import { displayDate } from "./schedule.mjs";
import { countWork, isProjectWork, projectWorkName } from "./project-work.mjs";

const DAY = 86_400_000;
const IST = "Asia/Kolkata";
const SUPPORT = "intern.support@olentratechnologies.com";

/** "YYYY-MM-DD" for a moment, in India time (the programme's calendar). */
export const civilDay = (now = Date.now()) => new Date(now).toLocaleDateString("en-CA", { timeZone: IST });
const dayNumber = (civil) => Math.round(Date.parse(`${civil}T00:00:00Z`) / DAY);

/** "Good morning" / "Good afternoon" / "Good evening", by the hour in India. */
export function greeting(now = Date.now()) {
  const hour = Number(new Date(now).toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: IST }));
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

/**
 * Where the internship is on its calendar: null until there are dates. `percent` is how much of
 * the internship has passed (0 before the start, 100 after the end).
 */
export function internshipProgress({ offer, intern } = {}, now = Date.now()) {
  const startOn = intern?.startOn || offer?.startOn, endOn = intern?.endOn || offer?.endOn;
  if (!startOn || !endOn || endOn < startOn) return null;
  const today = dayNumber(civilDay(now)), start = dayNumber(startOn), end = dayNumber(endOn);
  const totalDays = end - start + 1;
  const elapsedDays = Math.min(totalDays, Math.max(0, today - start + 1));
  const phase = today < start ? "upcoming" : today > end || intern?.status === "Completed" ? "ended" : "running";
  return {
    startOn, endOn, totalDays, elapsedDays, phase,
    remainingDays: phase === "upcoming" ? totalDays : Math.max(0, end - today),
    daysUntilStart: phase === "upcoming" ? start - today : 0,
    percent: phase === "ended" ? 100 : Math.round((elapsedDays / totalDays) * 100),
  };
}

const OPEN = new Set(["Todo", "In progress", "Changes requested"]);
/** Task counts, what is overdue, and the next tasks to work on (changes requested first, then by due date). */
export function taskSummary(tasks = [], now = Date.now()) {
  const today = civilDay(now);
  const by = (status) => tasks.filter((task) => task.status === status).length;
  const approved = by("Approved"), total = tasks.length;
  const open = tasks.filter((task) => OPEN.has(task.status));
  const overdue = open.filter((task) => task.dueOn && task.dueOn < today);
  const rank = (task) => (task.status === "Changes requested" ? 0 : task.dueOn && task.dueOn < today ? 1 : task.status === "In progress" ? 2 : 3);
  const upNext = [...open].sort((a, b) => rank(a) - rank(b) || String(a.dueOn || "9999").localeCompare(String(b.dueOn || "9999")) || String(a.title).localeCompare(String(b.title)));
  return {
    total, approved, open: open.length, overdue: overdue.length,
    underReview: by("Under review"), changesRequested: by("Changes requested"), inProgress: by("In progress"), todo: by("Todo"),
    approvedPercent: total ? Math.round((approved / total) * 100) : 0,
    upNext,
  };
}

/** Tasks in working order: changes requested, overdue, in progress, then by due date (done last). */
export function orderTasks(tasks = [], now = Date.now()) {
  const today = civilDay(now);
  const rank = (task) => task.status === "Changes requested" ? 0 : OPEN.has(task.status) && task.dueOn && task.dueOn < today ? 1 : task.status === "In progress" ? 2 : task.status === "Todo" ? 3 : task.status === "Under review" ? 4 : 5;
  return [...tasks].sort((a, b) => rank(a) - rank(b) || String(a.dueOn || "9999").localeCompare(String(b.dueOn || "9999")) || String(a.title).localeCompare(String(b.title)));
}

/** The task tabs on a project: everything, still to do, with the mentor, and approved. */
export const TASK_FILTERS = [
  { value: "all", label: "All", match: () => true },
  { value: "open", label: "To do", match: (task) => OPEN.has(task.status) },
  { value: "review", label: "In review", match: (task) => task.status === "Under review" },
  { value: "done", label: "Approved", match: (task) => task.status === "Approved" },
];
/** The tasks one tab shows, in working order, plus every tab's count. Unknown tabs show everything. */
export function filterTasks(tasks = [], filter = "all", now = Date.now()) {
  const chosen = TASK_FILTERS.find((item) => item.value === filter) || TASK_FILTERS[0];
  return {
    filter: chosen.value,
    items: orderTasks(tasks.filter(chosen.match), now),
    counts: Object.fromEntries(TASK_FILTERS.map((item) => [item.value, tasks.filter(item.match).length])),
  };
}

/** How many days until a civil date ("YYYY-MM-DD"): negative when it has passed. */
export const daysUntil = (civil, now = Date.now()) => (civil ? dayNumber(civil) - dayNumber(civilDay(now)) : null);

/** "Due today", "Due tomorrow", "Due in 5 days", "2 days overdue", or "" with no date. */
export function dueLabel(civil, now = Date.now()) {
  const days = daysUntil(civil, now);
  if (days == null) return "";
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  if (days > 1) return `Due in ${days} days`;
  return `${-days} day${days === -1 ? "" : "s"} overdue`;
}

/**
 * The candidate's next steps, most urgent first. Each: { id, tone, title, detail, href, cta }.
 * Tones: danger (deadline passed or changes requested), warning (due soon), blue (to do), green (done, or
 * waiting on the team), neutral (nothing more to do here). Every stage that is waiting on the team says
 * so, so "You're all caught up" only shows when there really is nothing to report.
 */
export function nextSteps({ my = {}, journey = {}, handbook, worklog, checkin, repository, standards } = {}, now = Date.now()) {
  const steps = [];
  const application = my.application, intern = my.intern, active = application?.status === "Joined" && intern?.status === "Active";
  const add = (step) => steps.push(step);
  if (needsPolicyConfirmation(my.offer)) {
    add({ id: "offer-confirmation", tone: "warning", title: "Confirm your internship terms", detail: "Review your offer and confirm the policies before submitting onboarding.", href: "/intern/portal/application#internship-offer", cta: "Review terms" });
  }
  if (handbook?.pending > 0 && handbook.next) {
    add({ id: "handbook", tone: handbook.locked ? "danger" : "warning", title: handbook.next.status === "Needs re-acknowledging" ? `Review the updated ${handbook.next.title}` : `Read the ${handbook.next.title}`, detail: handbook.locked ? "Your tasks and hand-ins unlock once you acknowledge it." : "Read it, then confirm at the end.", href: "/intern/portal/handbook", cta: "Open handbook" });
  }
  if (journey.pending) {
    const hours = my.offer?.expiresOn ? Math.max(0, Math.round((Date.parse(my.offer.expiresOn) - now) / 3_600_000)) : null;
    add({ id: "offer", tone: hours != null && hours <= 48 ? "warning" : "blue", title: "Review and accept your offer", detail: hours != null ? `Your offer is open for ${hours >= 48 ? `${Math.round(hours / 24)} more days` : `${hours} more hours`}.` : "Accept it to unlock onboarding.", href: journey.offerHref || "/intern/portal/application", cta: "Review offer" });
  }
  if (journey.waiting) add({ id: "offer-waiting", tone: "green", title: "Your offer is being prepared", detail: "We’ll email you when it’s ready to review and accept. There’s nothing you need to do until then.", href: "/intern/portal/application", cta: "View application" });
  if (journey.declined) add({ id: "offer-declined", tone: "neutral", title: "You declined this offer", detail: `If that was a mistake, write to ${SUPPORT}.`, href: "/intern/portal/application", cta: "View application" });
  if (journey.withdrawn) add({ id: "withdrawn", tone: "neutral", title: "You withdrew your application", detail: `If that was a mistake, write to ${SUPPORT}.`, href: "/intern/portal/application", cta: "View application" });
  if (journey.expired) add({ id: "offer-expired", tone: "danger", title: "Your offer deadline has passed", detail: "Write to the internship team if you need more time.", href: "/intern/portal/application", cta: "View offer" });
  if (journey.accepted && !active && intern?.status !== "Completed" && my.onboarding?.status !== "Approved") {
    const submitted = my.onboarding?.status === "Submitted";
    add({ id: "onboarding", tone: submitted ? "green" : "blue", title: submitted ? "Onboarding under review" : "Complete your onboarding", detail: submitted ? "We’ll let you know as soon as your workspace opens." : "Accept the agreement and finish your profile to unlock your projects.", href: "/intern/portal/onboarding", cta: submitted ? "View onboarding" : "Continue onboarding" });
  }
  // Onboarding approved and the internship hasn't begun yet: say when it does.
  const progress = internshipProgress(my, now);
  if (my.onboarding?.status === "Approved" && intern?.status !== "Completed" && progress?.phase === "upcoming") {
    add({ id: "starts", tone: "green", title: `Your internship starts ${displayDate(progress.startOn)}`, detail: "Your projects and tasks will appear here when it begins.", href: "/intern/portal/application", cta: "View details" });
  }
  if (active) {
    const today = civilDay(now), open = (my.tasks || []).filter((task) => OPEN.has(task.status));
    const changes = open.filter((task) => task.status === "Changes requested"), overdue = open.filter((task) => task.dueOn && task.dueOn < today);
    // One whole project on its own is named, and opens right where it is submitted.
    const only = (list) => (list.length === 1 && isProjectWork(list[0]) ? list[0] : null);
    const projectHref = (task) => `/intern/portal/projects/${encodeURIComponent(task.projectId)}`;
    if (changes.length) add({ id: "changes", tone: "danger", title: only(changes) ? `${projectWorkName(changes[0])} needs changes` : `${countWork(changes)} ${changes.length === 1 ? "needs" : "need"} changes`, detail: "Read your mentor’s feedback and submit again.", href: only(changes) ? projectHref(changes[0]) : "/intern/portal/submissions?status=changes", cta: "See feedback" });
    if (overdue.length) add({ id: "overdue", tone: "warning", title: only(overdue) ? `${projectWorkName(overdue[0])} is overdue` : `${countWork(overdue)} ${overdue.length === 1 ? "is" : "are"} overdue`, detail: "Submit what you have, or message the team if you’re blocked.", href: only(overdue) ? projectHref(overdue[0]) : "/intern/portal/projects", cta: only(overdue) ? "Submit project" : "Open projects" });
    for (const task of open) if (isProjectWork(task) && task.status !== "Changes requested" && task.dueOn && [0, 1].includes(daysUntil(task.dueOn, now))) add({ id: `project-due:${task.id}`, tone: "warning", title: `${projectWorkName(task)} is ${dueLabel(task.dueOn, now).toLowerCase()}`, detail: "Submit the whole project when it’s finished.", href: projectHref(task), cta: "Submit project" });
    if (repository?.stage === "connect") add({ id: "github", tone: "blue", title: "Connect GitHub", detail: `${repository.project?.name || "Your project"} uses a GitHub repository; connect once to be invited.`, href: "/intern/portal/profile#github", cta: "Connect" });
    if (repository?.stage === "accept") add({ id: "github-invite", tone: "warning", title: "Accept your GitHub invite", detail: `Open the ${repository.project?.name || "project"} repository.`, href: repository.invite?.acceptUrl, cta: "Accept on GitHub", external: true });
    if (standards?.policy && worklog && !worklog.current) add({ id: "worklog", tone: "blue", title: "Post today’s update", detail: "A line or two on what you worked on today.", href: "#daily-update", cta: "Write update" });
    if (checkin && !checkin.current) add({ id: "checkin", tone: "blue", title: "Send this week’s check-in", detail: "What you finished, and anything blocking you.", href: "#weekly-checkin", cta: "Check in" });
  }
  if (intern?.status === "Completed") {
    if ((my.certificates || []).some((item) => item.status !== "Revoked")) add({ id: "certificate", tone: "green", title: "Your certificate is ready", detail: "Download it, add it to LinkedIn, or share its verification link.", href: "/intern/portal/certificates", cta: "View certificate" });
    else add({ id: "certificate-pending", tone: "green", title: "Your certificate is being prepared", detail: "We’ll email you when it’s ready to download.", href: "/intern/portal/certificates", cta: "Open certificates" });
  }
  return steps;
}

/** The home page's four headline numbers for this stage of the internship. */
export function homeKpis({ my = {}, attendancePercent = null } = {}, now = Date.now()) {
  const application = my.application, intern = my.intern;
  const working = application?.status === "Joined" && ["Active", "Completed"].includes(intern?.status);
  const tasks = taskSummary(my.tasks, now), progress = internshipProgress(my, now);
  const reviewed = (my.submissions || []).filter((item) => item.status === "Submitted").length;
  if (!working) {
    return [
      { id: "status", label: "Application", text: application?.status || "Not started", tone: "blue" },
      { id: "applied", label: "Applied", civil: application?.appliedOn || null, tone: "purple" },
      { id: "start", label: progress?.phase === "upcoming" ? "Starts in" : "Start date", value: progress?.phase === "upcoming" ? progress.daysUntilStart : null, suffix: "days", civil: progress ? progress.startOn : null, tone: "green", ...(!my.offer && !progress ? { footnote: "Comes with your offer" } : {}) },
      my.offer?.status === "Sent" && my.offer.expiresOn && Date.parse(my.offer.expiresOn) > now
        ? { id: "offer", label: "Offer open for", value: Math.max(0, Math.ceil((Date.parse(my.offer.expiresOn) - now) / DAY)), suffix: "days", footnote: "Accept it in My application", tone: "warning", href: "/intern/portal/application#internship-offer" }
        : { id: "updates", label: "Unread updates", value: (my.notifications || []).filter((item) => item.unread !== false && !item.read && !item.readOn).length, tone: "warning" },
    ];
  }
  return [
    { id: "tasks", label: (my.tasks || []).some(isProjectWork) ? "Work approved" : "Tasks approved", value: tasks.approved, footnote: `of ${tasks.total}`, percent: tasks.approvedPercent, tone: "green", href: "/intern/portal/projects" },
    { id: "review", label: "Awaiting review", value: reviewed, footnote: tasks.changesRequested ? `${tasks.changesRequested} need changes` : "submissions", tone: "purple", href: "/intern/portal/submissions" },
    { id: "attendance", label: "Attendance", value: attendancePercent, format: "percent", footnote: "of meetings attended", tone: "blue", href: "/intern/portal/attendance" },
    { id: "days", label: progress?.phase === "ended" ? "Internship" : "Days left", value: progress?.phase === "ended" ? null : progress?.remainingDays ?? null, text: progress?.phase === "ended" ? "Complete" : undefined, footnote: progress ? `${progress.percent}% through` : "", tone: "warning" },
  ];
}
