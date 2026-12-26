// The Performance page for the made-up intern in mock-candidate.mjs. The real services
// (modules/performance and modules/warnings) run over an in-memory database filled for one
// situation, so the preview shows the real rules, dates and numbers. Nothing is stored or sent.
//   __mock?candidate=active&performance=good|act|first|second|final|suspended|leave|idle|team|off|new|long
//   __mock?candidate=completed shows the final summary.
import { createPerformance } from "../../backend/realtime-server/src/modules/performance/performance.service.ts";
import { createWarnings } from "../../backend/realtime-server/src/modules/warnings/warnings.service.ts";
import { addDays, isWorkingDay, istDate } from "../../backend/realtime-server/src/modules/warnings/policy.ts";
import { isoWeek } from "../../backend/realtime-server/src/modules/checkins/weeks.ts";
import { createMemoryDb } from "../../backend/realtime-server/tests/unit/memory-mongo.ts";

export const PERFORMANCE_SITUATIONS = ["good", "act", "first", "second", "final", "suspended", "leave", "idle", "team", "off", "new", "long"];
const LEVELS = { first: 1, second: 2, final: 3, suspended: 3, team: 3 };
const TITLES = ["Set up the project", "Sketch the help centre", "Build the search page", "Add the ticket form", "Validate the ticket form", "Connect the ticket API", "Write tests for the API", "Add the sign-ups chart", "Make the dashboard responsive", "Fix keyboard focus", "Write the release notes", "Prepare the demo"];
const REASONS = [{ code: "noActivity", label: "No work recorded", detail: "No task started, work handed in, daily update or check-in for 2 working days." }, { code: "overdue", label: "Task overdue", detail: "“Connect the ticket API” was due 3 days earlier." }];

/** Answers `performance.mine` and `warnings.mine` for one situation, with anything done in the preview counted. */
export async function mockPerformance(method, { situation = "good", state, account, now = new Date() }) {
  const { db, seed } = createMemoryDb(), applicationId = account.applicationId, today = istDate(now), mine = { applicationId };
  const at = (day, time = "06:30") => new Date(`${day}T${time}:00Z`).toISOString();
  const completed = state.stage === "completed", quiet = ["act", "final", "team"].includes(situation), level = completed ? 0 : LEVELS[situation] || 0;
  const startOn = addDays(today, situation === "new" ? 0 : situation === "long" ? -168 : -39), endOn = completed ? addDays(today, -3) : addDays(startOn, situation === "long" ? 181 : 90);
  const last = completed ? endOn : today;
  const working = [];
  for (let day = startOn; day <= last; day = addDays(day, 1)) if (isWorkingDay(day, false)) working.push(day);
  // The last working day before today: the first warning needs two of these without work.
  const past = working.filter((day) => day < today), back = (count) => past.at(-count) || startOn;
  const warnedOn = level ? Array.from({ length: level }, (_, index) => back((level - index) * 2 + (quiet || situation === "suspended" ? 1 : -1))) : [];
  const idleFrom = situation === "suspended" ? back(8) : quiet ? back(situation === "act" ? 1 : 7) : level ? back(level * 2 + 1) : "9999-12-31";

  const finished = situation === "new" ? 0 : situation === "idle" || completed ? 12 : 8, tasks = [], submissions = [];
  TITLES.slice(0, situation === "new" ? 2 : 12).forEach((title, index) => {
    const id = `PERF-${index + 1}`, projectId = index < 7 ? "PRJ-MOCK-C1" : "PRJ-MOCK-C2", pace = Math.max(2, Math.floor(past.length / 13)), due = working[Math.min(working.length - 1, (index + 1) * pace)] || today;
    if (index >= finished) {
      const open = index - finished, dueOn = addDays(today, situation === "final" || quiet ? open * 6 - 3 : open * 7 + 4);
      tasks.push({ _id: id, ...mine, projectId, title, status: open === 0 && situation !== "new" ? "In progress" : "Todo", createdOn: at(situation === "new" ? today : back(5)), dueOn, startedOn: open === 0 && situation !== "new" ? at(back(5)) : undefined, submissionVersion: 0 });
      return;
    }
    const late = index === 5, redo = index === 3 || index === 6, first = late ? addDays(due, 2) : due, second = addDays(first, 2);
    tasks.push({ _id: id, ...mine, projectId, title, status: "Approved", createdOn: at(addDays(due, -6)), dueOn: due, startedOn: at(addDays(due, -3)), submittedOn: at(redo ? second : first), reviewedOn: at(addDays(redo ? second : first, 1)), submissionVersion: redo ? 2 : 1 });
    submissions.push({ _id: `PSUB-${index}-1`, ...mine, taskId: id, version: 1, submittedOn: at(first), reviewedOn: at(addDays(first, 1), "09:00"), status: redo ? "Changes requested" : "Approved", feedback: redo ? "Good structure. Please show an error summary at the top of the form and keep what was typed when it fails." : index % 2 ? "Clean and well tested. Nice work." : "" });
    if (redo) submissions.push({ _id: `PSUB-${index}-2`, ...mine, taskId: id, version: 2, submittedOn: at(second), reviewedOn: at(addDays(second, 1), "05:00"), status: "Approved", feedback: "Exactly right now, thank you." });
  });
  const leave = situation === "leave" ? { from: back(1), until: addDays(today, 5) } : situation === "long" ? { from: working[60], until: addDays(working[60], 6) } : null;
  const away = (day) => leave && day >= leave.from && day <= leave.until;
  const worklogs = past.filter((day, index) => day < idleFrom && index % 9 !== 4 && !away(day)).map((day, index) => ({ _id: `PWL-${day}`, ...mine, day, hours: 3 + (index % 3), createdAt: at(day, "12:00"), updatedAt: at(day, "12:00") }));
  const weeks = [...new Set(working.map((day) => isoWeek(new Date(`${day}T12:00:00Z`))))].slice(0, -1);
  const thisWeek = isoWeek(now), sentAlready = ["good", "long", "new", "leave"].includes(situation) ? [{ _id: "PCHK-NOW", ...mine, week: thisWeek, mood: 4, submittedOn: at(back(1), "11:00") }] : [];
  const checkins = weeks.filter((_, index) => index !== 2).map((week, index) => ({ _id: `PCHK-${week}`, ...mine, week, mood: [4, 3, 4, 5, 4, 3][index % 6], submittedOn: at(working[Math.min(past.length - 1, index * 5 + 4)] || today, "11:00") }));
  const attendance = past.filter((day, index) => index % 2 === 0 && !away(day)).map((day, index) => ({ _id: `PATT-${day}`, ...mine, date: day, required: true, effectiveStatus: index % 7 === 3 ? "Absent" : index % 6 === 4 ? "Late" : "Present" }));
  const records = warnedOn.map((day, index) => ({ _id: `PWRN-${index + 1}`, ...mine, kind: "warning", level: index + 1, status: "active", source: "automatic", reasons: index % 2 ? REASONS : REASONS.slice(0, 1), issuedAt: at(day, "04:30"), day, ...(index === 0 ? { acknowledgedAt: at(day, "08:00"), response: "I was unwell on Monday. I have started the task again today." } : {}) }));
  if (level > 1) records.push({ _id: "PWRN-0", ...mine, kind: "warning", level: 1, status: "withdrawn", source: "manual", note: "Missed the sprint demo.", reasons: [], issuedAt: at(back(14), "04:30"), withdrawnAt: at(back(13)), withdrawReason: "The demo was moved and you weren’t told.", issuedBy: { id: "STAFF-MOCK", name: "Staff" } });
  if (situation === "suspended") records.push({ _id: "PWRN-P", ...mine, kind: "pause", status: "active", source: "automatic", reasons: REASONS, issuedAt: at(back(1), "04:30") });
  if (leave) records.push({ _id: "PWRN-L", ...mine, kind: "excuse", status: "active", source: "manual", note: "Exams", reasons: [], until: leave.until, issuedAt: at(leave.from, "03:00") });
  const standing = { level, ...(level ? { lastWarningAt: at(warnedOn.at(-1), "04:30") } : {}), ...(situation === "suspended" ? { pausedAt: at(back(1), "04:30"), pausedReason: "No work recorded after a final warning" } : {}), ...(situation === "leave" ? { excusedUntil: leave.until } : {}) };

  seed("interns", [{ _id: "INT-MOCK-C1", ...mine, status: completed ? "Completed" : situation === "suspended" || state.intern?.status === "Paused" ? "Paused" : "Active", startOn, endOn, ...(completed ? { completedOn: endOn } : {}), standing }]);
  seed("settings", [{ _id: "warnings", mode: situation === "off" ? "off" : "on", autoPause: situation !== "team", enforcedSince: at(addDays(startOn, -30)), lastRun: { day: today } }]);
  seed("projects", state.projects.map(({ id, ...row }) => ({ _id: id, ...row, team: [applicationId] })));
  seed("tasks", tasks); seed("submissions", submissions); seed("attendance_records", attendance); seed("warnings", records);
  // What was really done in the preview counts too, so posting an update moves the dates.
  const posted = state.worklogs.filter((log) => log.day === today).map((log) => ({ _id: log.id, ...mine, day: log.day, hours: log.hours, createdAt: log.createdAt, updatedAt: log.updatedAt }));
  seed("worklogs", [...worklogs, ...posted]);
  seed("checkins", [...checkins, ...sentAlready, ...state.checkins.filter((item) => item.week === thisWeek && !sentAlready.length).map((item) => ({ _id: item.id, ...mine, week: item.week, mood: item.mood, submittedOn: item.submittedOn }))]);

  const warnings = createWarnings({ collection: db.collection, transact: async () => { throw new Error("The preview only reads."); }, enqueue: async () => {}, now: () => now });
  if (method === "warnings.mine") return warnings.execute(method, {}, account, "");
  return createPerformance({ collection: db.collection, warnings, now: () => now }).execute(method, {}, account);
}
