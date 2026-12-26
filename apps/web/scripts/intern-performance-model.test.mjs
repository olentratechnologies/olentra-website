import test from "node:test";
import assert from "node:assert/strict";
import { actionViews, awayLabel, calendarWeeks, checkLabel, dayLabel, dayReadout, headlineNumbers, historyViews, ladder, paceView, performanceCard, ruleViews, scoreView, standingView, waitLabel, weeklyCharts } from "../src/lib/intern/performance-model.mjs";

/** The Performance page's wording and states (src/lib/intern/performance-model.mjs). Today is Monday 4 January 2027. */
const step = (level, on, rules = ["noActivity"], kind = level ? "warning" : "pause") => ({ kind, level, label: "", on, at: `${on}T04:30:00.000Z`, rules, reasons: [] });
const SLOW = [step(1, "2027-01-06"), step(2, "2027-01-08"), step(3, "2027-01-12"), step(null, "2027-01-14")];
const policy = { inactiveDays: 2, missedMeetings: 2, autoPause: true };
const forecast = (over = {}) => ({ state: "clear", countsFrom: null, nextCheckAt: "2027-01-05T04:30:00.000Z", openTasks: 2, steps: SLOW, endsOn: "2027-01-14", until: "2027-01-14", ...over });
const data = (over = {}) => ({
  available: true, today: "2027-01-04", status: "Active", startOn: "2026-12-14", endOn: "2027-03-12", standing: { level: 0 }, history: [], outlook: { policy, forecast: forecast(), rules: [], actions: [] },
  score: { value: null, minParts: 2, parts: ["delivery", "quality", "attendance", "consistency"].map((id, index) => ({ id, weight: [40, 25, 20, 15][index], score: null, results: 0, needed: 3 })) },
  delivery: { onTime: 0, late: 0, missed: 0, due: 0, percentOnTime: null }, quality: { firstTime: 0, afterChanges: 0, reviewed: 0, percentFirstTime: null },
  attendance: { percent: null, attended: 0, counted: 0 }, consistency: { daysWorked: 0, daysExpected: 0, checkinsSent: 0, checkinsExpected: 0, streak: 0, longestStreak: 0 },
  work: { total: 4, approved: 1 }, weeks: [], days: [], projects: [], feedback: [], ...over,
});
const warned = (level, over = {}) => data({ standing: { level }, history: Array.from({ length: level }, (_, index) => ({ id: `W${index}`, kind: "warning", level: index + 1, status: "active", issuedAt: `2026-12-${28 + index}T04:30:00Z`, reasons: [] })), ...over });

test("dates read the same everywhere and count from today", () => {
  assert.equal(dayLabel("2027-01-11"), "Mon 11 Jan");
  assert.deepEqual([awayLabel("2027-01-04", "2027-01-04"), awayLabel("2027-01-04", "2027-01-05"), awayLabel("2027-01-04", "2027-01-11")], ["today", "tomorrow", "in 7 days"]);
  assert.equal(checkLabel("2027-01-05T04:30:00.000Z", "2027-01-04"), "tomorrow at 10:00 AM India time");
  assert.equal(checkLabel("2027-01-08T04:30:00.000Z", "2027-01-04"), "on Fri 8 Jan at 10:00 AM India time");
});

test("the top of the page leads with the suspension date, in every state", () => {
  const calm = standingView(data());
  assert.deepEqual([calm.tone, calm.title, calm.urgent], ["green", "You’re in good standing", false]);
  assert.deepEqual(calm.date, { label: "Suspended, if nothing changes", value: "Thu 14 Jan", note: "in 10 days" });
  assert.deepEqual(calm.ladder.map((row) => [row.label, row.state, row.on]), [["First warning", "next", "2027-01-06"], ["Second warning", "ahead", "2027-01-08"], ["Final warning", "ahead", "2027-01-12"], ["Suspended", "ahead", "2027-01-14"]]);

  const soon = data(); soon.outlook.forecast = forecast({ steps: [step(1, "2027-01-05"), ...SLOW.slice(1)] });
  assert.deepEqual([standingView(soon).tone, standingView(soon).title, standingView(soon).urgent], ["warning", "Act today to avoid your first warning", true]);

  const second = warned(2); second.outlook.forecast = forecast({ state: "cooldown", countsFrom: "2027-01-07", steps: SLOW.slice(2), endsOn: "2027-01-14" });
  const view = standingView(second);
  assert.deepEqual([view.tone, view.title, view.lead], ["warning", "You have 2 of 3 warnings", "You have time to catch up: nothing new counts before Thu 7 Jan."]);
  assert.deepEqual(view.ladder.map((row) => [row.state, row.on]), [["done", "2026-12-28"], ["done", "2026-12-29"], ["next", "2027-01-12"], ["ahead", "2027-01-14"]]);

  const last = warned(3); last.outlook.forecast = forecast({ steps: [step(null, "2027-01-05")], endsOn: "2027-01-05" });
  assert.equal(standingView(last).tone, "danger"); assert.match(standingView(last).lead, /suspends your internship/); assert.equal(standingView(last).date.note, "tomorrow");
});

test("no date is promised when there isn't one", () => {
  const idle = data(); idle.outlook.forecast = forecast({ openTasks: 0, steps: [], endsOn: null, until: "2027-02-26" });
  assert.equal(standingView(idle).date.value, "No date"); assert.match(standingView(idle).lead, /no open work/);
  const ending = data({ endOn: "2027-01-08" }); ending.outlook.forecast = forecast({ steps: SLOW.slice(0, 2), endsOn: null, until: "2027-01-08" });
  assert.equal(standingView(ending).date.note, "Your internship ends first");
  const far = data(); far.outlook.forecast = forecast({ steps: SLOW.slice(0, 1), endsOn: null, until: "2027-02-26" });
  assert.equal(standingView(far).date.note, "Not before Fri 26 Feb");
  const leave = data(); leave.outlook.forecast = forecast({ state: "excused", countsFrom: "2027-01-19" });
  assert.match(standingView(leave).lead, /approved leave.*Tue 19 Jan/);
  // "Pause automatically" is off: nobody is told they'd be suspended.
  const team = data(); team.outlook.policy = { ...policy, autoPause: false }; team.outlook.forecast = forecast({ steps: [...SLOW.slice(0, 3), step(null, "2027-01-14", [], "recommend")] });
  const said = standingView(team);
  assert.equal(said.ladder[3].label, "The team decides"); assert.ok(!/uspen/.test(JSON.stringify(said)));
});

test("suspended, completed, and warnings switched off", () => {
  const suspended = standingView(warned(3, { status: "Paused", outlook: null, standing: { level: 3, pausedAt: "2027-01-04T04:30:00Z", pausedReason: "Work stopped after a final warning." } }));
  assert.deepEqual([suspended.title, suspended.tone, suspended.date.value], ["Your internship is suspended", "danger", "Mon 4 Jan"]);
  assert.match(suspended.lead, /^Reason: Work stopped after a final warning\. While/); assert.deepEqual(suspended.ladder.map((row) => row.state), ["done", "done", "done", "done"]);
  assert.equal(standingView(data({ status: "Completed", outlook: null })).ladder, null);
  const off = data({ outlook: null });
  assert.equal(standingView(off), null); assert.deepEqual([actionViews(off), ruleViews(off)], [[], []]);
  assert.equal(performanceCard(off).title, "Your numbers"); assert.equal(performanceCard({ available: false }), null);
});

test("the portal home says a step is coming only when the very next check would act", () => {
  assert.equal(performanceCard(data()).nudge, null);
  const soon = (first) => performanceCard(data({ outlook: { policy, forecast: forecast({ state: "due", steps: [first], endsOn: null }), rules: [], actions: [] } })).nudge;
  assert.deepEqual(soon(step(1, "2027-01-05")), { title: "A first warning comes on Tue 5 Jan if nothing changes", detail: "Next check tomorrow at 10:00 AM India time. You still have time to act before then." });
  assert.equal(soon(step(null, "2027-01-05")).title, "Your internship is suspended on Tue 5 Jan if nothing changes");
  assert.equal(soon(step(null, "2027-01-05", [], "recommend")).title, "The team decides about your internship on Tue 5 Jan if nothing changes");
});

test("each action says what it really changes, and admits when it isn't enough", () => {
  const value = data(), later = [step(1, "2027-01-07"), step(2, "2027-01-11"), step(3, "2027-01-13"), step(null, "2027-01-15")], task = { id: "T1", title: "Landing page", projectId: "P 1" };
  value.outlook.actions = [
    { id: "update", task: null, steps: later, endsOn: "2027-01-15", helps: true, remaining: ["noActivity"] },
    { id: "start", task, steps: SLOW, endsOn: "2027-01-14", helps: false, remaining: ["overdue", "checkins"] },
    { id: "all", task: null, steps: [], endsOn: null, helps: true, remaining: [] },
  ];
  const [update, start, all] = actionViews(value);
  assert.equal(update.result, "Moves a first warning from Wed 6 Jan to Thu 7 Jan, and suspension from Thu 14 Jan to Fri 15 Jan. Record work again before then to stay clear.");
  assert.equal(start.result, "Not enough on its own: a first warning still comes on Wed 6 Jan because of overdue work and last week’s check-in."); assert.equal(start.href, "/intern/portal/projects/P%201");
  assert.equal(all.result, "Nothing would be heading towards a warning any more.");
  value.outlook.actions = [{ ...value.outlook.actions[0], steps: SLOW, endsOn: "2027-01-14", helps: false }, { ...value.outlook.actions[1], id: "all", task: null, remaining: ["checkins", "noActivity"] }];
  assert.deepEqual(actionViews(value).map((row) => row.result), ["Covers you for now, but a first warning still comes on Wed 6 Jan if nothing follows. Record work again before then to stay clear.", "Even then, a first warning still comes on Wed 6 Jan because of last week’s check-in."]);
  value.outlook.actions = [{ id: "update", task: null, steps: later, endsOn: "2027-01-15", helps: true, remaining: ["noActivity"] }];
  // On a final warning the next step is the suspension itself, so it's said once.
  const last = structuredClone(value), pause = (on) => ({ kind: "pause", level: null, label: "Suspended", on, at: `${on}T04:30:00Z`, rules: ["noActivity"], reasons: [] });
  last.outlook.forecast.steps = [pause("2027-01-04")]; last.outlook.forecast.endsOn = "2027-01-04";
  last.outlook.actions = [{ id: "all", task: null, steps: [pause("2027-01-05")], endsOn: "2027-01-05", helps: true, remaining: ["checkins"] }];
  assert.equal(actionViews(last)[0].result, "Moves suspension from Mon 4 Jan to Tue 5 Jan.");
  // Choosing one redraws the ladder with its dates.
  assert.equal(standingView(value, update).date.value, "Fri 15 Jan"); assert.equal(standingView(value, update).ladder[0].on, "2027-01-07");
  value.outlook.policy = { ...policy, autoPause: false };
  assert.equal(actionViews(value)[0].result, "Moves a first warning from Wed 6 Jan to Thu 7 Jan. Record work again before then to stay clear.");
});

test("rules say what to do, by when, and count stand-ups without guessing", () => {
  const value = data(), task = { id: "T1", title: "Landing page", projectId: "P1", dueOn: "2026-12-30" };
  value.outlook.rules = [
    { code: "notStarted", state: "clear", on: null, tasks: [] }, { code: "noActivity", state: "upcoming", on: "2027-01-05", tasks: [] }, { code: "overdue", state: "lapsed", on: "2027-01-05", tasks: [task, { ...task, id: "T2" }] },
    { code: "checkins", state: "upcoming", on: "2027-01-18", tasks: [], sent: true, tooLate: false }, { code: "meetings", state: "clear", on: null, tasks: [], missed: 1, limit: 2 },
  ];
  assert.deepEqual(ruleViews(value).map((row) => [row.code, row.pill, row.tone]), [["notStarted", "Fine", "green"], ["noActivity", "Act before Tue 5 Jan", "warning"], ["overdue", "Act now", "warning"], ["checkins", "Fine this week", "green"], ["meetings", "1 of 2 missed", "warning"]]);
  const by = Object.fromEntries(ruleViews(value).map((row) => [row.code, row]));
  assert.equal(by.overdue.detail, "“Landing page” and 1 more: due since Wed 30 Dec."); assert.equal(by.meetings.detail, "1 of 2 missed. 1 more missed stand-up would count.");
});

test("the score shows each part's real share, and never a zero for something not measured yet", () => {
  const none = scoreView(data());
  assert.deepEqual([none.value, none.word, none.parts.map((part) => part.share)], [null, "Not enough yet", [0, 0, 0, 0]]);
  assert.deepEqual(headlineNumbers(data()).map((row) => row.value), [null, null, null, 0]);
  const value = data({ delivery: { onTime: 5, late: 1, missed: 0, due: 6, percentOnTime: 83.3 }, quality: { firstTime: 3, afterChanges: 1, reviewed: 4, percentFirstTime: 75 } });
  value.score = { value: 85, minParts: 2, parts: value.score.parts.map((part) => ({ ...part, ...({ delivery: { score: 92, results: 6 }, quality: { score: 75, results: 4 }, attendance: { results: 1 } }[part.id] || {}) })) };
  const view = scoreView(value);
  assert.equal(view.word, "Excellent"); assert.deepEqual(view.parts.map((part) => part.share), [62, 38, 0, 0]);
  assert.deepEqual(view.parts.map((part) => part.basis), ["5 on time, 1 late, 0 missing", "3 of 4 reviews", "Not enough yet: 1 of 3 needed", "Nothing to count yet"]);
});

test("the calendar starts weeks on Monday, and every day can be read out", () => {
  const day = (civil, over = {}) => ({ day: civil, working: true, off: null, updates: 0, handins: 0, checkins: 0, starts: 0, hours: null, active: false, ...over });
  const weeks = calendarWeeks([day("2026-12-31", { updates: 1, handins: 2, hours: 3 }), day("2027-01-01"), day("2027-01-02", { working: false }), day("2027-01-03", { working: false }), day("2027-01-04", { off: "leave" })]);
  assert.deepEqual(weeks.map((week) => [week.month, week.cells.map((cell) => cell?.level ?? null)]), [["Jan", [null, null, null, 3, 0, 0, 0]], ["", [0, null, null, null, null, null, null]]]);
  assert.deepEqual([weeks[0].cells[3], weeks[0].cells[4], weeks[0].cells[5], weeks[1].cells[0]].map(dayReadout), ["Update posted, 2 hand-ins, 3 h reported", "Nothing recorded", "Not a working day", "On leave"]);
});

test("weekly charts leave a gap where there was nothing to measure", () => {
  const week = (over) => ({ week: "", monday: "2027-01-04", approved: 0, hours: null, attended: 0, meetings: 0, attendancePercent: null, mood: null, ...over });
  const charts = weeklyCharts(data({ weeks: [week({ approved: 2, hours: 6, mood: 4 }), week({ mood: 3 })] }));
  assert.deepEqual(charts.map((chart) => [chart.id, chart.values, chart.total, Boolean(chart.empty)]), [["approved", [2, 0], "2", false], ["hours", [6, null], "6", false], ["attendance", [null, null], "—", true], ["mood", [4, 3], "3.5", false]]);
});

test("pace, review times and history", () => {
  const now = Date.parse("2027-01-04T06:00:00Z");
  assert.deepEqual([paceView(data(), now).time, paceView(data(), now).work, paceView(data(), now).note], [25, 25, "You’re keeping pace with the calendar."]);
  assert.match(paceView(data({ work: { total: 10, approved: 0 } }), now).note, /More time has passed/); assert.equal(paceView(data({ startOn: "2027-02-01" }), now).time, null);
  assert.deepEqual([waitLabel(null), waitLabel(0.4), waitLabel(5), waitLabel(26), waitLabel(37), waitLabel(48)], ["", "Under 1 hour", "5 hours", "1 day", "1.5 days", "2 days"]);
  const rows = historyViews({ history: [{ id: "P", kind: "pause", status: "active", issuedAt: "2027-01-04T04:30:00Z" }, { id: "W", kind: "warning", level: 1, status: "withdrawn", issuedAt: "2026-12-31T04:30:00Z", withdrawReason: "Our mistake", response: "I was ill", reasons: [{ label: "A", detail: "B", code: "x" }] }] });
  assert.deepEqual(rows.map((row) => [row.title, row.tone, row.tag, row.withdrawReason, row.reply]), [["Internship suspended", "danger", "", "", ""], ["First warning", "neutral", "Withdrawn", "Our mistake", "I was ill"]]);
  assert.deepEqual(ladder(warned(1)).map((row) => row.state), ["done", "next", "ahead", "ahead"]);
});
