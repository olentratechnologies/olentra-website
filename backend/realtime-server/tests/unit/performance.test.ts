import { expect, test } from "bun:test";
import { daysOff, performanceOf, SCORE_WEIGHTS, type PerformanceInput } from "../../src/modules/performance/metrics";
import { createPerformance } from "../../src/modules/performance/performance.service";
import { READ_TOOLS } from "../../src/modules/assistant/tools";
import { createWarnings } from "../../src/modules/warnings/warnings.service";
import type { Principal } from "../../src/shared/principal";
import { memoryDb } from "./memory-db";

/** The Performance page's numbers (modules/performance). Monday 7 January 2030 is day one; "now" is Wednesday the 23rd, 12:00 IST. */
const now = new Date("2030-01-23T06:30:00Z");
const input = (over: Partial<PerformanceInput> = {}): PerformanceInput => ({
  intern: { status: "Active", startOn: "2030-01-07", endOn: "2030-04-05" }, tasks: [], submissions: [], worklogs: [], checkins: [], attendance: [], records: [], projects: [{ _id: "P1", name: "Shop" }], weekends: false, updatesSince: "2030-01-01T00:00:00Z", now, ...over,
});
const task = (id: string, over: Record<string, any> = {}) => ({ _id: id, title: `Task ${id}`, projectId: "P1", status: "Todo", dueOn: "2030-01-15", ...over });
const sent = (taskId: string, day: string, status = "Submitted", over: Record<string, any> = {}) => ({ _id: `${taskId}-${over.version ?? 1}`, taskId, version: 1, submittedOn: `${day}T06:00:00Z`, status, ...(status === "Submitted" || status === "Replaced" ? {} : { reviewedOn: `${day}T18:00:00Z` }), ...over });
const update = (day: string, hours?: number) => ({ _id: day, day, ...(hours ? { hours } : {}) });
const part = (result: ReturnType<typeof performanceOf>, id: string) => result.score.parts.find(row => row.id === id)!;

test("a new intern sees 'not enough yet', never a zero", () => {
  const result = performanceOf(input({ intern: { status: "Active", startOn: "2030-01-23" } }));
  expect(result.score).toMatchObject({ value: null }); expect(result.score.parts.map(row => row.score)).toEqual([null, null, null, null]);
  expect(result.delivery).toMatchObject({ due: 0, percentOnTime: null }); expect(result.quality.percentFirstTime).toBeNull(); expect(result.attendance.percent).toBeNull();
  // Not started yet: no days at all.
  expect(performanceOf(input({ intern: { status: "Active", startOn: "2030-02-01" } }))).toMatchObject({ days: [], weeks: [], from: null });
});

test("on time is judged by the first version handed in; late counts half; work not due yet doesn't count", () => {
  const result = performanceOf(input({
    tasks: [task("A", { status: "Approved" }), task("B", { status: "Approved" }), task("C", { status: "Under review" }), task("D"), task("E", { dueOn: "2030-01-30" }), task("F", { dueOn: "2030-01-23" })],
    submissions: [sent("A", "2030-01-14", "Approved"), sent("B", "2030-01-15", "Changes requested"), sent("B", "2030-01-18", "Approved", { version: 2 }), sent("C", "2030-01-17")],
  }));
  // A and B in time (B's second version came later, but the first was in time), C late, D missed, E and F not due yet.
  expect(result.delivery).toMatchObject({ onTime: 2, late: 1, missed: 1, due: 4, percentOnTime: 50 });
  expect(part(result, "delivery")).toMatchObject({ score: 63, weight: SCORE_WEIGHTS.delivery });
  expect(result.work).toMatchObject({ total: 6, approved: 2, inReview: 1, open: 3, overdue: 1 });
  // An early evening hand-in in India is still that day; 00:30 the next morning isn't.
  expect(performanceOf(input({ tasks: [task("A")], submissions: [{ ...sent("A", "2030-01-15"), submittedOn: "2030-01-15T18:20:00Z" }] })).delivery.onTime).toBe(1);
  expect(performanceOf(input({ tasks: [task("A")], submissions: [{ ...sent("A", "2030-01-15"), submittedOn: "2030-01-15T19:00:00Z" }] })).delivery.late).toBe(1);
});

test("approved first time looks at the first decision, and ignores versions the intern replaced", () => {
  const result = performanceOf(input({
    tasks: [task("A", { status: "Approved" }), task("B", { status: "Approved" }), task("C", { status: "Changes requested" }), task("D", { status: "Under review" })],
    submissions: [sent("A", "2030-01-09", "Replaced"), sent("A", "2030-01-10", "Approved", { version: 2 }), sent("B", "2030-01-10", "Changes requested", { feedback: "Add tests" }), sent("B", "2030-01-12", "Approved", { version: 2, feedback: "Great" }), sent("C", "2030-01-14", "Changes requested", { feedback: "Wrong page" }), sent("D", "2030-01-15")],
  }));
  expect(result.quality).toEqual({ firstTime: 1, afterChanges: 2, reviewed: 3, percentFirstTime: 33.3 });
  expect(result.reviews).toEqual({ decided: 4, averageHours: 12, changeRounds: 2, handins: 6 });
  expect(result.feedback.map(row => [row.title, row.decision, row.feedback])).toEqual([["Task C", "Changes requested", "Wrong page"], ["Task B", "Approved", "Great"], ["Task B", "Changes requested", "Add tests"]]);
});

test("the streak skips weekends, leave and a day that isn't over; a missed working day ends it", () => {
  const days = ["2030-01-08", "2030-01-09", "2030-01-11", "2030-01-14", "2030-01-15", "2030-01-18", "2030-01-21", "2030-01-22"];
  const leave = { kind: "excuse", issuedAt: "2030-01-16T04:00:00Z", until: "2030-01-17", status: "active" };
  const result = performanceOf(input({ worklogs: days.map(day => update(day, 2)), records: [leave] }));
  expect(result.consistency).toMatchObject({ streak: 6, longestStreak: 6, daysWorked: 8, daysExpected: 10 }); // Missed Mon 7 and Thu 10; the 16th and 17th were leave.
  expect(performanceOf(input({ worklogs: days.slice(0, -1).map(day => update(day)), records: [leave] })).consistency.streak).toBe(0); // Yesterday is over.
  expect(result.days.find(row => row.day === "2030-01-16")).toMatchObject({ off: "leave", active: false, working: true });
  expect(result.weeks.map(row => [row.week, row.updates, row.hours])).toEqual([["2030-W02", 3, 6], ["2030-W03", 3, 6], ["2030-W04", 2, 4]]);
});

test("nothing is expected while on leave or suspended, or before daily updates were asked for", () => {
  const records = [
    { kind: "pause", issuedAt: "2030-01-10T05:00:00Z" }, { kind: "resume", issuedAt: "2030-01-15T05:00:00Z" },
    { kind: "excuse", issuedAt: "2030-01-17T05:00:00Z", until: "2030-01-25" }, { kind: "excuse", issuedAt: "2030-01-21T05:00:00Z", until: null },
  ];
  const off = daysOff({ intern: { status: "Active" }, records, now });
  expect([...off].sort()).toEqual([...["10", "11", "12", "13", "14"].map(day => [`2030-01-${day}`, "suspended"]), ...["17", "18", "19", "20"].map(day => [`2030-01-${day}`, "leave"])] as any);
  expect(performanceOf(input({ records })).consistency.daysExpected).toBe(7); // The 7th, 8th, 9th, 15th, 16th, 21st and 22nd.
});

test("a task that came due while they were suspended isn't missed until they are back", () => {
  const paused = { status: "Paused", startOn: "2030-01-07", standing: { pausedAt: "2030-01-14T05:00:00Z" } }, records = [{ kind: "pause", issuedAt: "2030-01-14T05:00:00Z" }];
  expect(performanceOf(input({ intern: paused, records, tasks: [task("A")] })).delivery).toMatchObject({ missed: 0, due: 0 });
  expect(performanceOf(input({ records: [...records, { kind: "resume", issuedAt: "2030-01-21T05:00:00Z" }], tasks: [task("A")] })).delivery.missed).toBe(1);
});

test("the score leaves out parts with too little to go on, and shares their weight out", () => {
  const tasks = ["A", "B", "C", "D"].map(id => task(id, { status: "Approved" })), submissions = ["A", "B", "C", "D"].map((id, index) => sent(id, index === 3 ? "2030-01-16" : "2030-01-10", "Approved"));
  const meetings = (statuses: string[]) => statuses.map((effectiveStatus, index) => ({ _id: `${index}`, date: `2030-01-${String(8 + index).padStart(2, "0")}`, effectiveStatus }));
  const without = performanceOf(input({ tasks, submissions, attendance: meetings(["Present", "Absent"]), updatesSince: null, intern: { status: "Active", startOn: "2030-01-21" } }));
  expect(without.score.parts.map(row => row.score)).toEqual([88, 100, null, null]);
  expect(without.score.value).toBe(92); // (87.5 × 40 + 100 × 25) ÷ 65
  const all = performanceOf(input({ tasks, submissions, attendance: [...meetings(["Present", "Late", "Partial", "Absent", "Excused", "Pending"]), { _id: "x", date: "2030-01-09", effectiveStatus: "Absent", required: false }], worklogs: ["2030-01-08", "2030-01-09"].map(day => update(day)), checkins: [{ week: "2030-W02", mood: 4, submittedOn: "2030-01-11T06:00:00Z" }] }));
  expect(all.attendance).toMatchObject({ percent: 50, counted: 4, attended: 2, excused: 1 });
  // Work was recorded on 8, 9, 10, 11 and 16 January: 5 of 12 working days; 1 of 2 finished weeks' check-ins.
  expect(all.consistency).toMatchObject({ daysWorked: 5, daysExpected: 12, checkinsSent: 1, checkinsExpected: 2 });
  expect(part(all, "consistency").score).toBe(46);
  expect(all.score.value).toBe(Math.round((87.5 * 40 + 100 * 25 + 50 * 20 + ((5 / 12 + 1 / 2) / 2) * 100 * 15) / 100));
  expect(Object.values(SCORE_WEIGHTS).reduce((sum, value) => sum + value, 0)).toBe(100);
  // While warnings aren't On nobody is asked for daily updates, so only check-ins count.
  expect(performanceOf(input({ updatesSince: null })).consistency).toMatchObject({ daysExpected: 0, checkinsExpected: 2, updatesAsked: false });
});

test("a completed internship stops counting on its last day", () => {
  const result = performanceOf(input({ intern: { status: "Completed", startOn: "2030-01-07", endOn: "2030-01-18", completedOn: "2030-01-18" }, worklogs: [update("2030-01-17"), update("2030-01-18")], now: new Date("2030-03-01T06:00:00Z") }));
  expect(result).toMatchObject({ to: "2030-01-18", status: "Completed" }); expect(result.days).toHaveLength(12); expect(result.consistency).toMatchObject({ streak: 2, daysExpected: 10 });
});

// ---- The read behind the page ----
const intern = (applicationId: string): Principal => ({ id: `ACC-${applicationId}`, role: "intern", name: "Asha", email: "asha@example.test", applicationId, sessionVersion: 1 });
async function world(mode = "on") {
  const db = memoryDb(), insert = (name: string, row: any) => db.collection(name).insertOne(row);
  const warnings = createWarnings({ collection: db.collection as any, transact: (async () => {}) as any, enqueue: async () => {}, now: () => now });
  const service = createPerformance({ collection: db.collection as any, warnings, now: () => now });
  await insert("settings", { _id: "warnings", mode, enforcedSince: "2030-01-01T00:00:00Z", lastRun: { day: "2030-01-23" } });
  for (const id of ["OL-1", "OL-2"]) {
    await insert("interns", { _id: `INT-${id}`, applicationId: id, status: "Active", startOn: "2030-01-07", endOn: "2030-04-05", standing: { level: 1, lastWarningAt: "2030-01-22T05:00:00Z", pauseRecommendedAt: "2030-01-22T05:00:00Z", excusedReason: "Family matter" } });
    await insert("tasks", { ...task(`${id}-A`), applicationId: id, title: `Secret of ${id}`, dueOn: "2030-02-20", createdOn: "2030-01-20T06:00:00Z" });
    await insert("worklogs", { _id: `WL-${id}`, applicationId: id, day: "2030-01-23", createdAt: "2030-01-23T05:00:00Z", hours: 3 });
    await insert("warnings", { _id: `W-${id}`, applicationId: id, kind: "warning", level: 1, status: "active", reasons: [{ code: "noActivity", label: "No work recorded", detail: "None" }], issuedAt: "2030-01-22T05:00:00Z", issuedBy: { id: "ADMIN", name: "Priya Staff" }, note: "Please catch up" });
    await insert("warnings", { _id: `R-${id}`, applicationId: id, kind: "pause-recommended", status: "active", reasons: [], issuedAt: "2030-01-22T06:00:00Z" });
    await insert("warnings", { _id: `X-${id}`, applicationId: id, kind: "excuse", until: "2030-01-10", note: "Family matter", status: "active", reasons: [], issuedAt: "2030-01-09T06:00:00Z" });
  }
  return { db, service, mine: (id = "OL-1") => service.execute("performance.mine", { applicationId: "OL-2" }, intern(id)) as Promise<any> };
}

test("an intern gets their own numbers and dates, and nothing that is only for staff", async () => {
  const { service, mine } = await world(), result = await mine(), said = JSON.stringify(result);
  expect(result).toMatchObject({ available: true, today: "2030-01-23", standing: { level: 1, status: "Active" } });
  expect(result.outlook.forecast).toMatchObject({ state: "cooldown", countsFrom: "2030-01-24" });
  expect(result.outlook.forecast.steps.map((step: any) => step.label)).toEqual(["Second warning", "Final warning", "Suspended"]);
  expect(result.outlook.actions.map((row: any) => row.id)).not.toContain("update"); // Posted already.
  expect(result.history.map((row: any) => [row.kind, row.issuedBy])).toEqual([["warning", "Olentra internship team"]]);
  for (const secret of ["OL-2", "Priya", "Family matter", "ecommended"]) expect(said).not.toContain(secret);
  for (const actor of [null, { ...intern("OL-1"), role: "company", staffRole: "admin" } as any, intern(null as any)]) await expect(service.execute("performance.mine", {}, actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("with warnings in Preview or Off the numbers show without any dates; without an internship there is nothing", async () => {
  for (const mode of ["preview", "off"]) { const { mine } = await world(mode), result = await mine(); expect(result).toMatchObject({ available: true, outlook: null }); expect(JSON.stringify(result)).not.toContain("preview"); }
  const { db, mine } = await world();
  expect(await mine("OL-9")).toEqual({ available: false });
  db.rows("interns").get("INT-OL-1").status = "Paused";
  expect(await mine()).toMatchObject({ available: true, status: "Paused", outlook: null });
});

test("the portal assistant gives the same dates as the page, in words it can repeat", async () => {
  const tool = READ_TOOLS.find(row => row.name === "get_my_performance")!, { db, mine } = await world(), page = await mine();
  const shape = (result: any) => tool.shape(result, {});
  const said: any = shape(page);
  expect(tool.toParams({}, intern("OL-1"))).toEqual({});
  expect(said.ifNothingChanges).toMatchObject({ nextCheckOn: "2030-01-24", nothingCountsBefore: "2030-01-24", suspendedOn: page.outlook.forecast.endsOn, teamDecidesOn: null });
  expect(said.ifNothingChanges.steps.map((row: any) => [row.step, row.on])).toEqual(page.outlook.forecast.steps.map((row: any) => [row.label, row.on]));
  expect(said.ifTheyActToday.map((row: any) => row.action)).toContain("start the task");
  expect(said.score.value).toBe(page.score.value);
  // The team decides about a suspension: no date is promised.
  db.rows("settings").get("warnings").autoPause = false;
  expect(shape(await mine())).toMatchObject({ ifNothingChanges: { suspendedOn: null, teamDecidesOn: expect.any(String) } });
  // Warnings off, suspended, or no internship: no dates, and nothing breaks.
  db.rows("interns").get("INT-OL-1").status = "Paused";
  expect(shape(await mine())).toMatchObject({ status: "Suspended", ifNothingChanges: null, rules: null, ifTheyActToday: null });
  expect(shape({ available: false })).toMatchObject({ status: null, ifNothingChanges: null, score: null });
});
