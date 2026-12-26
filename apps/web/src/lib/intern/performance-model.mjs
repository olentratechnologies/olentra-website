// The portal's Performance page, worked out without React so it can be unit-tested: every state,
// date and sentence. The numbers and dates themselves come from the server (`performance.mine`,
// docs/intern-performance.md); nothing here decides anything about an internship.
import { internshipProgress } from "./portal-home-model.mjs";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const at = (civil) => new Date(`${civil}T12:00:00Z`);

/** "Mon 11 Jan" for "2027-01-11", the same in every browser. */
export function dayLabel(civil, { weekday = true, year = false } = {}) {
  if (!civil) return "";
  const date = at(civil);
  return `${weekday ? `${WEEKDAYS[date.getUTCDay()]} ` : ""}${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${year ? ` ${date.getUTCFullYear()}` : ""}`;
}
/** The India date of a moment. */
export const dayOf = (iso) => (iso ? new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10) : null);
/** Calendar days from one date to another. */
export const daysBetween = (from, to) => Math.round((at(to) - at(from)) / 86_400_000);
/** "today", "tomorrow", "in 6 days". */
export function awayLabel(today, civil) {
  const days = daysBetween(today, civil);
  return days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}
/** "today at 10:00 AM" / "on Tue 5 Jan at 10:00 AM", India time. */
export function checkLabel(iso, today) {
  const day = dayOf(iso), time = new Date(Date.parse(iso) + 330 * 60_000), hour = time.getUTCHours();
  const clock = `${hour % 12 || 12}:${String(time.getUTCMinutes()).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
  const distance = daysBetween(today, day);
  return `${distance <= 0 ? "today" : distance === 1 ? "tomorrow" : `on ${dayLabel(day)}`} at ${clock} India time`;
}

export const LADDER = ["First warning", "Second warning", "Final warning", "Suspended"];

/**
 * Four steps and where the intern is on them. Each: { id, label, state, on }, where state is
 * done (it happened), next (the first one ahead), ahead, or none (no date for it).
 */
export function ladder(data, steps = data.outlook?.forecast.steps ?? []) {
  const suspended = data.status === "Paused", level = Math.min(3, data.standing?.level || 0);
  const given = (data.history || []).filter((row) => row.kind === "warning" && row.status === "active").sort((a, b) => String(a.issuedAt).localeCompare(String(b.issuedAt)));
  const decides = data.outlook ? data.outlook.policy.autoPause === false : false;
  let first = true;
  const ahead = (step) => {
    if (!step) return { state: "none", on: null };
    const state = first ? "next" : "ahead";
    first = false;
    return { state, on: step.on };
  };
  return LADDER.map((label, index) => {
    if (index < 3) {
      if (index < level) return { id: index + 1, label, state: "done", on: dayOf(given[index]?.issuedAt) };
      return { id: index + 1, label, ...(suspended ? { state: "none", on: null } : ahead(steps.find((step) => step.level === index + 1))) };
    }
    if (suspended) return { id: 4, label, state: "done", on: dayOf(data.standing?.pausedAt) };
    return { id: 4, label: decides ? "The team decides" : label, ...ahead(steps.find((step) => step.level === null)) };
  });
}

const LEVEL_TITLES = ["You’re in good standing", "You have 1 of 3 warnings", "You have 2 of 3 warnings", "You’re on your final warning"];
const NEXT_NAMES = { 1: "first warning", 2: "second warning", 3: "final warning" };

/** What a coming step is called in a sentence: "a second warning", "suspended". */
export function stepName(step) {
  if (step.level === 1) return "a first warning";
  return step.level ? `a ${NEXT_NAMES[step.level]}` : step.kind === "pause" ? "suspension" : "a decision by the team";
}

/**
 * The top of the page. Null when there is nothing to say about standing (warnings aren't on).
 * { tone, title, lead, date: { label, value, note } | null, next: string | null, ladder, urgent }
 */
export function standingView(data, chosen = null) {
  const { today, status, standing = {}, outlook } = data;
  if (status === "Completed") return { tone: "blue", state: "completed", title: "Your internship is complete", lead: "This is your final summary. Nothing here changes any more.", date: null, next: null, ladder: null, urgent: false };
  if (status === "Paused") {
    const since = dayOf(standing.pausedAt);
    return {
      tone: "danger", state: "suspended", title: "Your internship is suspended",
      lead: `${standing.pausedReason ? `Reason: ${standing.pausedReason.replace(/[.\s]+$/, "")}. ` : ""}While it’s suspended you can’t start tasks, hand in work or post updates. Write to support to discuss coming back.`,
      date: since ? { label: "Suspended since", value: dayLabel(since), note: "" } : null, next: null, ladder: ladder(data), urgent: true,
    };
  }
  if (!outlook) return null;
  const { forecast, policy } = outlook, level = Math.min(3, standing.level || 0);
  const steps = chosen?.steps ?? forecast.steps, first = forecast.steps[0], endsOn = chosen ? chosen.endsOn : forecast.endsOn;
  const nextCheck = dayOf(forecast.nextCheckAt), imminent = Boolean(first && first.on === nextCheck);
  const tone = level === 3 ? "danger" : level > 0 || imminent ? "warning" : "green";
  const until = forecast.countsFrom;
  let lead;
  if (forecast.state === "excused") lead = `You’re on approved leave. Nothing counts before ${dayLabel(until)}.`;
  else if (forecast.state === "not-started") lead = `Your internship starts on ${dayLabel(until)}. Nothing counts before then.`;
  else if (forecast.state === "cooldown" && until) lead = level ? `You have time to catch up: nothing new counts before ${dayLabel(until)}.` : `Nothing counts before ${dayLabel(until)}.`;
  else if (!first) lead = forecast.openTasks ? "Nothing is heading towards a warning." : "You have no open work right now, so there’s nothing to fall behind on.";
  else if (!forecast.openTasks) lead = "You have no open work right now, so only a missed weekly check-in or stand-up can count.";
  else if (imminent) lead = `Without a change, the next check ${first.level ? `gives you ${stepName(first)}` : first.kind === "pause" ? "suspends your internship" : "asks the team to decide about your internship"}.`;
  else lead = level ? "Keep your work moving and no new warning comes." : "Keep your work moving and none of these dates will happen.";
  const decides = policy.autoPause === false;
  const title = !level && imminent ? "Act today to avoid your first warning" : LEVEL_TITLES[level];
  const date = endsOn
    ? { label: decides ? "The team decides, if nothing changes" : "Suspended, if nothing changes", value: dayLabel(endsOn), note: awayLabel(today, endsOn) }
    : { label: decides ? "The team decides, if nothing changes" : "Suspended, if nothing changes", value: "No date", note: steps.length ? `Your internship ends first` : "Nothing is heading there" };
  // The horizon can end before the internship does.
  if (!endsOn && steps.length && !(data.endOn && forecast.until === data.endOn)) date.note = `Not before ${dayLabel(forecast.until)}`;
  return { tone, state: forecast.state, title, lead, date, next: `Next check ${checkLabel(forecast.nextCheckAt, today)}`, ladder: ladder(data, steps), urgent: imminent };
}

const projectHref = (task) => `/intern/portal/projects/${encodeURIComponent(task.projectId)}`;
const RULE_NAMES = { notStarted: "your next task not being started", overdue: "overdue work", changesPending: "changes still to make", checkins: "last week’s check-in", meetings: "missed stand-ups" };
const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** What the intern can do today, and what each would change. Empty when no date is coming. */
export function actionViews(data) {
  const { outlook, today } = data, first = outlook?.forecast.steps[0];
  if (!first) return [];
  return outlook.actions.map((action) => {
    const title = action.task ? `“${action.task.title}”` : "";
    const view = {
      update: { label: "Post today’s update", href: "/intern/portal#daily-update", cta: "Write update" },
      start: { label: `Start ${title}`, href: action.task && projectHref(action.task), cta: "Open project" },
      submit: { label: `Hand in ${title}`, href: action.task && projectHref(action.task), cta: "Open project" },
      checkin: { label: "Send this week’s check-in", href: "/intern/portal#weekly-checkin", cta: "Check in" },
      all: { label: "Do all of these", href: null, cta: null },
    }[action.id];
    const next = action.steps[0], was = stepName(first), other = [...new Set(action.remaining)].filter((code) => code !== "noActivity");
    // With nothing else outstanding, the next date only comes from going quiet again.
    const suspension = first.kind === "warning" && outlook.policy.autoPause !== false && outlook.forecast.endsOn && action.endsOn && action.endsOn !== outlook.forecast.endsOn;
    const again = next && !other.length ? " Record work again before then to stay clear." : "";
    let result;
    if (action.helps && !next) result = "Nothing would be heading towards a warning any more.";
    else if (action.helps) result = `Moves ${was} from ${dayLabel(first.on)} to ${dayLabel(next.on)}${suspension ? `, and suspension from ${dayLabel(outlook.forecast.endsOn)} to ${dayLabel(action.endsOn)}` : ""}.${again}`;
    else if (again) result = `Covers you for now, but ${was} still comes on ${dayLabel(next.on)} if nothing follows.${again}`;
    else result = `${action.id === "all" ? "Even then," : "Not enough on its own:"} ${was} still comes on ${dayLabel(next.on)} because of ${listed(other.map((code) => RULE_NAMES[code] || code))}.`;
    return { id: action.id, ...view, helps: action.helps, result, steps: action.steps, endsOn: action.endsOn, away: action.endsOn ? awayLabel(today, action.endsOn) : "" };
  });
}

/** One row per rule that can lead to a warning: { code, title, detail, state, tone, pill, href, cta }. */
export function ruleViews(data) {
  const { outlook, today } = data;
  if (!outlook) return [];
  const { policy, forecast } = outlook, next = dayOf(forecast.nextCheckAt);
  const name = (task) => `“${task.title}”`;
  return outlook.rules.map((rule) => {
    const task = rule.tasks[0], more = rule.tasks.length > 1 ? ` and ${plural(rule.tasks.length - 1, "more")}` : "";
    const lapsed = rule.state === "lapsed", soon = rule.state === "upcoming" && rule.on === next;
    const row = { code: rule.code, state: lapsed ? "lapsed" : soon ? "soon" : rule.state, tone: lapsed || soon ? "warning" : "green", pill: lapsed ? "Act now" : soon ? `Act before ${dayLabel(rule.on)}` : rule.state === "upcoming" ? `Fine until ${dayLabel(rule.on)}` : "Fine", href: task ? projectHref(task) : null, cta: task ? "Open project" : null };
    if (rule.code === "notStarted") return { ...row, title: "Start new tasks", detail: task ? `${name(task)}${more} ${rule.tasks.length > 1 ? "aren’t" : "isn’t"} started yet.` : "Every task that’s your turn is started." };
    if (rule.code === "noActivity") return { ...row, title: "Keep your work moving", detail: rule.state === "clear" ? "You have no open work." : `Post an update, start a task or hand in work at least every ${plural(policy.inactiveDays, "working day")}.`, href: rule.state === "clear" ? null : "/intern/portal#daily-update", cta: rule.state === "clear" ? null : "Write update" };
    if (rule.code === "overdue") return { ...row, title: "Hand in on time", detail: task ? `${name(task)}${more}${task.dueOn ? `: due ${task.dueOn < today ? "since " : ""}${dayLabel(task.dueOn)}` : ""}.` : "Nothing is overdue." };
    if (rule.code === "changesPending") return { ...row, title: "Make requested changes", detail: task ? `Your mentor asked for changes to ${name(task)}${more}.` : "No changes are waiting for you." };
    if (rule.code === "checkins") {
      const detail = rule.tooLate ? "Last week’s check-in wasn’t sent, and it can’t be sent any more." : rule.sent ? "This week’s check-in is sent." : "Send this week’s check-in by Sunday.";
      return { ...row, title: "Send a weekly check-in", detail, href: rule.sent ? null : "/intern/portal#weekly-checkin", cta: rule.sent ? null : "Check in", ...(rule.sent && rule.state === "upcoming" ? { pill: "Fine this week", tone: "green" } : {}) };
    }
    // Missed stand-ups are only counted: nobody can know who will miss the next one.
    const since = data.standing?.level ? " since your last warning" : "", missed = rule.missed || 0, left = Math.max(0, (rule.limit || 0) - missed);
    return { ...row, title: "Join your stand-ups", detail: lapsed ? `${plural(missed, "stand-up")} missed${since}; ${rule.limit} count as a lapse.` : missed ? `${missed} of ${rule.limit} missed${since}. ${plural(left, "more missed stand-up", "more missed stand-ups")} would count.` : `None missed${since}. ${plural(rule.limit, "missed stand-up")} would count.`, tone: lapsed ? "warning" : missed && left === 1 ? "warning" : "green", pill: lapsed ? "Act now" : `${missed} of ${rule.limit} missed`, href: "/intern/portal/attendance", cta: "Attendance" };
  });
}

const PARTS = {
  delivery: { label: "Work handed in on time", how: "Work that was due, or already handed in. On time counts fully, late counts half, missing counts nothing." },
  quality: { label: "Approved first time", how: "Reviewed work your mentor approved without asking for changes. Versions you replaced yourself don’t count." },
  attendance: { label: "Stand-ups attended", how: "The same percentage as on your Attendance page." },
  consistency: { label: "Steady work", how: "Working days with something recorded, and weekly check-ins sent. Leave and suspension are left out." },
};
/** The word for a score. */
export const scoreWord = (value) => (value >= 85 ? "Excellent" : value >= 70 ? "Good" : value >= 50 ? "Fair" : "Needs work");

/** The score, its parts with the weight each really has today, and what each is based on. */
export function scoreView(data) {
  const { score, delivery, quality, attendance, consistency } = data;
  const known = score.parts.filter((part) => part.score !== null), total = known.reduce((sum, part) => sum + part.weight, 0);
  const basis = {
    delivery: `${delivery.onTime} on time, ${delivery.late} late, ${delivery.missed} missing`,
    quality: `${quality.firstTime} of ${plural(quality.reviewed, "review")}`,
    attendance: `${attendance.attended} of ${plural(attendance.counted, "stand-up")}`,
    consistency: [consistency.daysExpected ? `${consistency.daysWorked} of ${plural(consistency.daysExpected, "working day")}` : "", consistency.checkinsExpected ? `${consistency.checkinsSent} of ${plural(consistency.checkinsExpected, "check-in")}` : ""].filter(Boolean).join(", "),
  };
  return {
    value: score.value, word: score.value === null ? "Not enough yet" : scoreWord(score.value),
    note: score.value === null ? "Your score appears after your first few hand-ins, reviews and stand-ups." : "",
    parts: score.parts.map((part) => ({
      id: part.id, ...PARTS[part.id], value: part.score, share: part.score === null || !total ? 0 : Math.round((part.weight / total) * 100),
      basis: part.score !== null ? basis[part.id] : part.results ? `Not enough yet: ${part.results} of ${part.needed} needed` : "Nothing to count yet",
    })),
  };
}

/** The four headline numbers. A null value is shown as a dash, never as zero. */
export function headlineNumbers(data) {
  const { delivery, quality, attendance, consistency } = data, round = (value) => (value === null ? null : Math.round(value));
  return [
    { id: "delivery", label: "Handed in on time", value: round(delivery.percentOnTime), percent: true, footnote: delivery.due ? `${delivery.onTime} of ${delivery.due} due` : "Nothing due yet", tone: "blue", href: "/intern/portal/projects" },
    { id: "quality", label: "Approved first time", value: round(quality.percentFirstTime), percent: true, footnote: quality.reviewed ? `${quality.firstTime} of ${plural(quality.reviewed, "review")}` : "No reviews yet", tone: "purple", href: "/intern/portal/submissions" },
    { id: "attendance", label: "Attendance", value: round(attendance.percent), percent: true, footnote: attendance.counted ? `${attendance.attended} of ${plural(attendance.counted, "stand-up")}` : "No results yet", tone: "teal", href: attendance.counted ? "/intern/portal/attendance" : null },
    { id: "streak", label: "Work streak", value: consistency.streak, unit: consistency.streak === 1 ? "day" : "days", footnote: consistency.longestStreak ? `Best: ${plural(consistency.longestStreak, "working day")}` : "Record work to start one", tone: "green", href: null },
  ];
}

/** What happened on one day, in words. */
export function dayReadout(day) {
  const done = [day.updates && "update posted", day.handins && plural(day.handins, "hand-in"), day.starts && `${plural(day.starts, "task")} started`, day.checkins && "check-in sent", day.hours ? `${day.hours} h reported` : ""].filter(Boolean);
  if (done.length) { const text = done.join(", "); return text[0].toUpperCase() + text.slice(1); }
  return day.off === "leave" ? "On leave" : day.off === "suspended" ? "Suspended" : day.working ? "Nothing recorded" : "Not a working day";
}
/** 0 to 3: how much was recorded that day. */
export const dayLevel = (day) => Math.min(3, (day.updates ? 1 : 0) + day.handins + day.starts + day.checkins);

/** The days laid out as weeks (Monday first), with a label where a month begins. */
export function calendarWeeks(days) {
  const weeks = [];
  for (const [index, day] of days.entries()) {
    const weekday = (at(day.day).getUTCDay() + 6) % 7;
    if (!weeks.length || weekday === 0) weeks.push({ key: day.day, month: "", cells: Array(7).fill(null) });
    const week = weeks.at(-1);
    week.cells[weekday] = { ...day, index, level: dayLevel(day) };
    if (index === 0 || day.day.endsWith("-01")) week.month = MONTHS[at(day.day).getUTCMonth()];
  }
  return weeks;
}

/** The weekly charts. Each: { id, label, values, total, top, format, empty }. A null value is a week with nothing to show. */
export function weeklyCharts(data) {
  const { weeks } = data, sum = (values) => values.reduce((total, value) => total + (value || 0), 0);
  const hours = weeks.map((week) => week.hours), moods = weeks.map((week) => week.mood), known = moods.filter((mood) => mood !== null);
  const approved = weeks.map((week) => week.approved);
  return [
    { id: "approved", label: "Work approved", values: approved, total: `${sum(approved)}`, note: "in all", format: (value) => plural(value, "approved", "approved"), empty: sum(approved) ? "" : "Approved work shows here week by week.", top: Math.max(2, ...approved) },
    { id: "hours", label: "Hours reported", values: hours, total: `${Math.round(sum(hours) * 10) / 10}`, note: "hours in all", format: (value) => `${value} h`, empty: hours.some((value) => value) ? "" : "Add hours to your daily update to see them here.", top: Math.ceil(Math.max(4, ...hours.map((value) => value || 0)) / 5) * 5 },
    { id: "attendance", label: "Stand-ups attended", values: weeks.map((week) => week.attendancePercent), total: data.attendance.percent === null ? "—" : `${Math.round(data.attendance.percent)}%`, note: "of all stand-ups", format: (value, week) => `${Math.round(value)}% (${week.attended} of ${week.meetings})`, empty: data.attendance.counted ? "" : "Results show here after your first stand-up.", top: 100 },
    { id: "mood", label: "How your weeks felt", values: moods, total: known.length ? `${Math.round((sum(known) / known.length) * 10) / 10}` : "—", note: "of 5 on average", format: (value) => `${value} of 5`, empty: known.length ? "" : "Send a weekly check-in to see this.", top: 5 },
  ];
}
export const weekLabel = (week) => `Week of ${dayLabel(week.monday, { weekday: false })}`;

/** Time passed against work approved. Null before the start, or with no work or dates. */
export function paceView(data, now = Date.now()) {
  const progress = internshipProgress({ intern: { startOn: data.startOn, endOn: data.endOn, status: data.status } }, now), { total, approved } = data.work;
  const work = total ? Math.round((approved / total) * 100) : null;
  if (!progress || progress.phase === "upcoming") return { time: null, work, note: "" };
  const gap = work === null ? 0 : work - progress.percent;
  return {
    time: progress.percent, work, remainingDays: progress.remainingDays, endOn: data.endOn,
    note: work === null ? "Work you’re given shows here." : progress.phase === "ended" ? `${approved} of ${total} approved.` : gap >= 5 ? "You’re ahead of the calendar on the work you have so far." : gap > -15 ? "You’re keeping pace with the calendar." : "More time has passed than work approved. Hand in what you can.",
  };
}

/** "5 hours", "1.5 days". */
export function waitLabel(hours) {
  if (hours === null || hours === undefined) return "";
  if (hours < 1) return "Under 1 hour";
  if (hours < 23.5) return plural(Math.round(hours), "hour");
  return plural(Math.round((hours / 24) * 2) / 2, "day");
}

/** The standing timeline, newest first: what happened, why, and the intern's own reply. */
export function historyViews(data) {
  return (data.history || []).map((row) => {
    const withdrawn = row.status === "withdrawn", cleared = row.status === "cleared";
    return {
      id: row.id, on: dayOf(row.issuedAt), title: row.kind === "warning" ? LADDER[(row.level || 1) - 1] : row.kind === "pause" ? "Internship suspended" : row.kind === "resume" ? "Internship resumed" : row.label,
      tone: withdrawn || cleared ? "neutral" : row.kind === "resume" ? "green" : row.kind === "pause" || row.level === 3 ? "danger" : "warning",
      tag: withdrawn ? "Withdrawn" : cleared ? "Cleared" : "", by: row.issuedBy || "", note: row.note || "",
      reasons: (row.reasons || []).map((reason) => ({ label: reason.label, detail: reason.detail })), reply: row.response || "",
      withdrawReason: withdrawn ? row.withdrawReason || "" : "",
    };
  });
}

/** The small Performance card on the portal home. Null when there is nothing worth a card. */
export function performanceCard(data) {
  if (!data?.available) return null;
  const standing = standingView(data), score = scoreView(data), first = data.outlook?.forecast.steps[0];
  // Said across the portal home only when the very next check would act.
  const nudge = standing?.urgent && first ? { title: `${first.kind === "warning" ? `A ${stepName(first).replace(/^a /, "")} comes` : first.kind === "pause" ? "Your internship is suspended" : "The team decides about your internship"} on ${dayLabel(first.on)} if nothing changes`, detail: `${standing.next}. You still have time to act before then.` } : null;
  return { tone: standing?.tone || "blue", title: standing && standing.state !== "completed" ? standing.title : score.value === null ? "Your numbers" : `Your score: ${score.value} of 100`, date: standing?.date && data.status !== "Paused" ? standing.date : null, score: score.value, word: score.word, nudge };
}
