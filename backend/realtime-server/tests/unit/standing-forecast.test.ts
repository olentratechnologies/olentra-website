import { expect, test } from "bun:test";
import { DEFAULT_POLICY, addDays, istDate, type InternFacts, type WarningPolicy } from "../../src/modules/warnings/policy";
import { HORIZON_CHECKS, checkTimes, forecastStanding, headsUpFor, outlookByRule, previewActions } from "../../src/modules/warnings/forecast";
import { createWarnings } from "../../src/modules/warnings/warnings.service";
import { isoWeek } from "../../src/modules/checkins/weeks";
import { memoryDb } from "./memory-db";

/** The dates an intern sees (modules/warnings/forecast.ts) against what the real daily check then does. */

const at = (date: string, time = "05:00") => new Date(`${date}T${time}:00Z`); // 05:00 UTC is 10:30 IST
const on: WarningPolicy = { ...DEFAULT_POLICY, mode: "on", enforcedSince: "2030-01-01T00:00:00.000Z" };
const facts = (over: Partial<InternFacts> = {}): InternFacts => ({ applicationId: "OL-1", startOn: "2030-01-01", level: 0, tasks: [], lastActivityAt: null, checkinWeeks: ["2030-W01", "2030-W02"], warnedWeeks: [], absences: [], ...over });
const task = (over: Record<string, any> = {}) => ({ id: "T1", title: "Landing page", projectId: "P1", status: "Todo", createdOn: "2030-01-07T06:00:00.000Z", dueOn: "2030-02-20", ...over });
const dates = (result: { steps: { on: string }[] }) => result.steps.map(step => step.on);

test("doing nothing leads through three warnings to a suspension, with the date of each", () => {
  const result = forecastStanding(facts({ tasks: [task()] }), on, at("2030-01-07", "12:00"), { lastRunDay: "2030-01-07" });
  expect(result.steps.map(step => [step.label, step.on])).toEqual([["First warning", "2030-01-09"], ["Second warning", "2030-01-11"], ["Final warning", "2030-01-15"], ["Suspended", "2030-01-17"]]);
  expect(result).toMatchObject({ state: "clear", endsOn: "2030-01-17", nextCheckAt: "2030-01-08T04:30:00.000Z", openTasks: 1 });
  // With "pause automatically" off, nothing promises a suspension.
  expect(forecastStanding(facts({ tasks: [task()] }), { ...on, autoPause: false }, at("2030-01-07")).steps.at(-1)).toMatchObject({ kind: "recommend", level: null, label: "The team decides" });
});

test("it starts from where the intern stands: a recent warning, leave, a later start, the internship's end", () => {
  const now = at("2030-01-10", "12:00"), run = { lastRunDay: "2030-01-10" };
  const warned = forecastStanding(facts({ level: 2, lastWarningAt: at("2030-01-10").toISOString(), tasks: [task()] }), on, now, run);
  expect(warned).toMatchObject({ state: "cooldown", countsFrom: "2030-01-14" });
  expect(dates(warned)).toEqual(["2030-01-14", "2030-01-16"]);
  const leave = forecastStanding(facts({ excusedUntil: "2030-01-18", tasks: [task()] }), on, now, run);
  expect(leave).toMatchObject({ state: "excused", countsFrom: "2030-01-19" });
  expect(dates(leave)[0]).toBe("2030-01-22"); // Monday the 21st is the first working day back.
  expect(forecastStanding(facts({ startOn: "2030-01-21", tasks: [task()] }), on, now, run)).toMatchObject({ state: "not-started", countsFrom: "2030-01-21" });
  const ending = forecastStanding(facts({ tasks: [task()] }), on, now, { ...run, endOn: "2030-01-14" });
  expect(dates(ending)).toEqual(["2030-01-11"]); expect(ending).toMatchObject({ endsOn: null, until: "2030-01-14" });
  // Still active after the last day: the real check goes on, so the forecast does too.
  expect(forecastStanding(facts({ tasks: [task()] }), on, now, { ...run, endOn: "2030-01-05" }).endsOn).not.toBeNull();
});

test("with no open work only a missed check-in can count, and nothing at all once those are off", () => {
  const now = at("2030-01-10", "12:00");
  expect(forecastStanding(facts(), on, now).steps[0]).toMatchObject({ on: "2030-01-21", rules: ["checkins"] });
  expect(forecastStanding(facts(), { ...on, rules: { ...on.rules, checkins: false } }, now)).toMatchObject({ steps: [], endsOn: null });
});

test("today's check still counts while it hasn't run", () => {
  const first = (now: Date, lastRunDay: string | null) => [...function* () { let n = 0; for (const time of checkTimes(now, on, lastRunDay)) { yield time.toISOString(); if (++n === 2) return; } }()];
  expect(first(at("2030-01-10", "03:00"), null)).toEqual(["2030-01-10T04:30:00.000Z", "2030-01-11T04:30:00.000Z"]);
  expect(first(at("2030-01-10", "06:00"), "2030-01-09")).toEqual(["2030-01-10T06:00:00.000Z", "2030-01-11T04:30:00.000Z"]);
  expect(first(at("2030-01-11", "06:00"), "2030-01-11")[0]).toBe("2030-01-14T04:30:00.000Z"); // Friday → Monday
});

test("the day-before advice is about what still helps", () => {
  const evening = at("2030-01-10", "12:00"), run = { lastRunDay: "2030-01-10" }, told = (over: Partial<InternFacts>, policy = on) => headsUpFor(facts(over), policy, evening, run);
  const working = { tasks: [task({ status: "In progress" })], lastActivityAt: "2030-01-09T06:00:00Z" };
  expect(told(working)).toMatchObject({ on: "2030-01-11", kind: "warning", level: 1, todo: ["Post today's update, start a task or hand in work."] });
  // One day allowed: work done today doesn't last until tomorrow's check, so it isn't promised to.
  const strict = { ...on, inactiveDays: 1 };
  expect(told({ ...working, lastActivityAt: "2030-01-10T06:00:00Z" }, strict)!.todo).toEqual(["Post an update or hand in work on the morning of the check, before 10:00 AM India time."]);
  expect(told({ ...working, lastActivityAt: "2030-01-10T06:00:00Z" })).toBeNull();
  // What can't be undone is said plainly.
  expect(told({ absences: ["2030-01-09", "2030-01-10"], lastWarningAt: "2030-01-08T04:30:00Z", level: 1 })).toMatchObject({ level: 2, todo: [expect.stringContaining("can't be undone")] });
  expect(told({ excusedUntil: "2030-01-10", ...working })).toBeNull();
});

test("each rule has its own date, and says how close it is", () => {
  const now = at("2030-01-10", "12:00");
  const rules = outlookByRule(facts({ lastActivityAt: "2030-01-10T06:00:00Z", absences: ["2030-01-09"], tasks: [task({ status: "In progress", dueOn: "2030-01-15" })] }), on, now, { lastRunDay: "2030-01-10" });
  const by = Object.fromEntries(rules.map(row => [row.code, row]));
  expect(by.noActivity).toMatchObject({ state: "upcoming", on: "2030-01-14" });
  expect(by.overdue).toMatchObject({ state: "upcoming", on: "2030-01-17", tasks: [{ id: "T1" }] }); // One day late is forgiven.
  expect(by.meetings).toMatchObject({ state: "clear", missed: 1, limit: 2 });
  expect(by.checkins).toMatchObject({ state: "upcoming", on: "2030-01-21", sent: true, tooLate: false });
  expect(by.notStarted).toMatchObject({ state: "clear", on: null });
  expect(outlookByRule(facts({ tasks: [task()] }), { ...on, rules: { ...on.rules, meetings: false } }, now).map(row => row.code)).not.toContain("meetings");
  // Last week's check-in can't be sent any more.
  expect(outlookByRule(facts({ checkinWeeks: ["2030-W01"] }), on, at("2030-01-14", "03:00")).find(row => row.code === "checkins")).toMatchObject({ state: "lapsed", sent: false, tooLate: true });
});

test("an action's preview is the forecast after doing it, and says what it doesn't solve", () => {
  const now = at("2030-01-08", "12:00"), options = { lastRunDay: "2030-01-08" };
  const start = facts({ tasks: [task({ dueOn: "2030-01-07" }), task({ id: "T2", title: "Next", dueOn: "2030-01-30" })] });
  const actions = Object.fromEntries(previewActions(start, on, now, options).map(row => [row.id, row]));
  expect(Object.keys(actions)).toEqual(["update", "start", "submit", "all"]);
  // An update doesn't hand in a task that is overdue.
  expect(actions.update).toMatchObject({ helps: false, remaining: ["notStarted", "overdue"] });
  expect(actions.submit).toMatchObject({ helps: true, task: { id: "T1" } });
  expect(actions.submit!.steps[0]!.on).toBe("2030-01-10");
  expect(previewActions(start, on, now, { ...options, updatedToday: true }).map(row => row.id)).not.toContain("update");
  expect(previewActions(facts({ checkinWeeks: ["2030-W01"] }), on, now, options).map(row => row.id)).toEqual(["checkin"]);
});

// ---- Against the real thing ----

/** A small repeatable random source, so a failure can be run again. */
const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

test("for 400 different interns, the real daily check does exactly what the forecast said, on the same days", async () => {
  const seen = { pause: 0, recommend: 0, none: 0, rules: new Set<string>() };
  for (let seed = 1; seed <= 400; seed++) {
    const next = random(seed), int = (max: number) => Math.floor(next() * max), chance = (p: number) => next() < p, pick = <T>(list: T[]) => list[int(list.length)]!;
    const day = addDays("2030-03-04", int(14)), now = at(day, pick(["02:00", "04:45", "05:00", "11:00", "19:00"])), ago = (days: number) => at(addDays(day, -days), "07:00").toISOString();
    const db = memoryDb(), insert = (name: string, row: any) => db.collection(name).insertOne(row);
    let clock = now, id = 0;
    const service = createWarnings({ collection: db.collection as any, transact: (async (_key: string, _actor: any, _input: any, run: any) => run({})) as any, now: () => clock, enqueue: async () => {} });
    const level = int(4), warnedAt = level ? ago(int(6)) : null, policy = {
      mode: "on", inactiveDays: 1 + int(4), weekends: chance(.2), overdueGraceDays: int(4), missedMeetings: 1 + int(3), autoPause: chance(.8), enforcedSince: ago(20 + int(60)),
      rules: Object.fromEntries(["notStarted", "noActivity", "overdue", "changesPending", "checkins", "meetings"].map(code => [code, chance(.75)])),
    };
    await insert("settings", { _id: "warnings", ...policy, ...(chance(.6) ? { lastRun: { day } } : {}) });
    await insert("applications", { _id: "OL-1", name: "Asha" });
    for (let n = 1; n <= level; n++) await insert("warnings", { _id: `W${n}`, applicationId: "OL-1", kind: "warning", status: "active", level: n, reasons: chance(.3) ? [{ code: "checkins", week: isoWeek(at(addDays(day, -7))) }] : [], issuedAt: ago(10) });
    const intern: any = { _id: "INT-1", applicationId: "OL-1", status: "Active", startOn: addDays(day, 5 - int(60)), standing: { level, ...(warnedAt ? { lastWarningAt: warnedAt } : {}), ...(chance(.2) ? { excusedUntil: addDays(day, int(12)) } : {}), ...(chance(.1) ? { resumedAt: ago(int(4)) } : {}) } };
    await insert("interns", intern);
    for (let n = 0, count = int(5); n < count; n++) {
      const status = pick(["Todo", "Todo", "In progress", "Changes requested", "Under review", "Approved"]), taskId = `T${n}`, created = ago(int(20));
      await insert("tasks", { _id: taskId, applicationId: "OL-1", projectId: pick(["P1", "P1", "P2"]), title: `Task ${n}`, status, createdOn: created, ...(chance(.85) ? { dueOn: addDays(day, int(30) - 8) } : {}), ...(chance(.1) ? { kind: "project" } : {}), ...(status !== "Todo" ? { startedOn: ago(int(8)) } : {}) });
      if (["Under review", "Approved", "Changes requested"].includes(status)) await insert("submissions", { _id: `S${id++}`, applicationId: "OL-1", taskId, version: 1, submittedOn: ago(1 + int(6)), status: status === "Under review" ? "Submitted" : status, ...(status === "Changes requested" ? { reviewedOn: ago(int(5)) } : {}) });
    }
    if (chance(.5)) await insert("worklogs", { _id: "WL", applicationId: "OL-1", day: addDays(day, -2), createdAt: ago(int(4)) });
    for (let back = 0; back < 4; back++) if (chance(.6)) { const when = at(addDays(day, -7 * back)); await insert("checkins", { _id: `C${back}`, applicationId: "OL-1", week: isoWeek(when), submittedOn: back ? ago(7 * back) : ago(0) }); }
    for (let back = 0; back < 8; back++) if (chance(.2)) await insert("attendance_records", { _id: `A${back}`, applicationId: "OL-1", date: addDays(day, -back), effectiveStatus: "Absent", required: chance(.9) });

    const forecast = (await service.outlookFor(intern))!.forecast;
    // Then every check of the coming weeks, for real: the job looks every so often, day after day.
    const before = level;
    for (let ahead = 0; istDate(at(addDays(day, ahead))) <= forecast.until; ahead++) {
      const today = addDays(day, ahead);
      if (ahead === 0) { clock = now; await service.run(now); }
      for (const time of ["04:35", "06:00"]) { const tick = at(today, time); if (tick < now) continue; clock = tick; await service.run(tick); }
      if ([...db.rows("warnings").values()].some((row: any) => row.kind !== "warning")) break;
    }
    const real = [...db.rows("warnings").values()].filter((row: any) => !/^W\d$/.test(row._id)).map((row: any) => `${row.kind === "pause-recommended" ? "recommend" : row.kind} ${row.level ?? ""} ${row.day} ${row.reasons.map((reason: any) => reason.code)}`);
    expect({ seed, steps: forecast.steps.map(step => `${step.kind} ${step.level ?? ""} ${step.on} ${step.rules}`) }).toEqual({ seed, steps: real });
    expect(forecast.steps.length).toBeLessThanOrEqual(4 - before);
    seen[forecast.steps.at(-1)?.kind === "pause" ? "pause" : forecast.steps.at(-1)?.kind === "recommend" ? "recommend" : "none"]++;
    for (const step of forecast.steps) for (const code of step.rules) seen.rules.add(code);
  }
  // The random interns really cover the ground.
  expect(seen.pause).toBeGreaterThan(100); expect(seen.recommend).toBeGreaterThan(20); expect(seen.none).toBeGreaterThan(20);
  expect([...seen.rules].sort()).toEqual(["changesPending", "checkins", "meetings", "noActivity", "notStarted", "overdue"]);
  expect(HORIZON_CHECKS).toBe(40);
}, 60_000);

test("nothing is worked out while warnings are Off or in Preview, or for someone who isn't active", async () => {
  const db = memoryDb(), service = createWarnings({ collection: db.collection as any, transact: (async () => {}) as any, enqueue: async () => {}, now: () => at("2030-01-10") });
  const row: any = { _id: "INT-1", applicationId: "OL-1", status: "Active", startOn: "2030-01-01" };
  for (const mode of ["off", "preview"]) { db.rows("settings").clear(); await db.collection("settings").insertOne({ _id: "warnings", mode }); expect(await service.outlookFor(row)).toBeNull(); }
  db.rows("settings").clear(); await db.collection("settings").insertOne({ _id: "warnings", mode: "on" });
  expect(await service.outlookFor({ ...row, status: "Paused" })).toBeNull();
  expect(await service.outlookFor(row)).not.toBeNull();
});
