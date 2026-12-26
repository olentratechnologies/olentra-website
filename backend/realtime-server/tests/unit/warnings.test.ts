import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { DEFAULT_POLICY, evaluateIntern, nextRunAt, normalizePolicy, validatePolicyInput, workingDaysSince, type InternFacts, type WarningPolicy } from "../../src/modules/warnings/policy";
import { createWarnings } from "../../src/modules/warnings/warnings.service";
import type { Principal } from "../../src/shared/principal";
import { DomainError } from "../../src/shared/errors";
import { memoryDb } from "./memory-db";

// 2030-01-07 is a Monday. 10:30 IST = 05:00 UTC.
const at = (date: string, time = "05:00") => new Date(`${date}T${time}:00Z`);
const on: WarningPolicy = { ...DEFAULT_POLICY, mode: "on", enforcedSince: "2030-01-01T00:00:00.000Z" };
const facts = (over: Partial<InternFacts> = {}): InternFacts => ({ applicationId: "OL-1", startOn: "2030-01-01", level: 0, tasks: [], lastActivityAt: null, checkinWeeks: ["2030-W01", "2030-W02", "2030-W03"], warnedWeeks: [], absences: [], ...over });
const task = (over: Record<string, any> = {}) => ({ id: "TASK-1", title: "Build the landing page", projectId: "PRJ-1", status: "Todo", createdOn: "2030-01-07T06:00:00.000Z", dueOn: "2030-01-20", ...over });

test("working days count the IST dates after the start, skipping weekends unless they count", () => {
  expect(workingDaysSince("2030-01-07T06:00:00Z", at("2030-01-08"), false)).toBe(1); // Mon → Tue
  expect(workingDaysSince("2030-01-07T06:00:00Z", at("2030-01-09"), false)).toBe(2); // Mon → Wed
  expect(workingDaysSince("2030-01-11T06:00:00Z", at("2030-01-14"), false)).toBe(1); // Fri → Mon
  expect(workingDaysSince("2030-01-11T06:00:00Z", at("2030-01-14"), true)).toBe(3);
  // 23:00 IST on Monday is still Monday in India.
  expect(workingDaysSince("2030-01-07T17:30:00Z", at("2030-01-09"), false)).toBe(2);
  expect(workingDaysSince(null, at("2030-01-09"), false)).toBe(Infinity);
});

test("the daily check runs at 10:00 IST on the next working day", () => {
  expect(nextRunAt(at("2030-01-07", "03:00"), false)).toBe("2030-01-07T04:30:00.000Z"); // Mon 08:30 IST → today
  expect(nextRunAt(at("2030-01-07", "06:00"), false, "2030-01-07")).toBe("2030-01-08T04:30:00.000Z");
  expect(nextRunAt(at("2030-01-11", "06:00"), false, "2030-01-11")).toBe("2030-01-14T04:30:00.000Z"); // Fri → Mon
});

test("a task not started for two working days is a lapse; one day isn't", () => {
  expect(evaluateIntern(facts({ tasks: [task()] }), on, at("2030-01-08")).state).toBe("clear");
  const due = evaluateIntern(facts({ tasks: [task()] }), on, at("2030-01-09"));
  expect(due.state).toBe("due");
  expect(due.reasons.map(r => r.code)).toEqual(["notStarted", "noActivity"]);
  expect(due.action).toBe("warning");
  expect(due.nextLevel).toBe(1);
});

test("recent work clears the no-work lapse; an overdue task still counts after its grace day", () => {
  const working = facts({ tasks: [task({ status: "In progress" })], lastActivityAt: "2030-01-08T09:00:00Z" });
  expect(evaluateIntern(working, on, at("2030-01-09")).state).toBe("clear");
  const overdue = facts({ tasks: [task({ status: "In progress", dueOn: "2030-01-07" })], lastActivityAt: "2030-01-08T09:00:00Z" });
  expect(evaluateIntern(overdue, on, at("2030-01-08")).state).toBe("clear"); // the grace day
  expect(evaluateIntern(overdue, on, at("2030-01-09")).reasons.map(r => r.code)).toEqual(["overdue"]);
});

test("after a warning the intern has two working days to recover; leave and a future start count nothing", () => {
  const warned = facts({ level: 1, lastWarningAt: "2030-01-09T05:00:00Z", tasks: [task()] });
  const cooling = evaluateIntern(warned, on, at("2030-01-10"));
  expect(cooling.state).toBe("cooldown");
  expect(cooling.checkableOn).toBe("2030-01-11");
  const next = evaluateIntern(warned, on, at("2030-01-11"));
  expect(next.state).toBe("due");
  expect(next.nextLevel).toBe(2);
  expect(evaluateIntern(facts({ tasks: [task()], excusedUntil: "2030-01-10" }), on, at("2030-01-09")).state).toBe("excused");
  // Back from leave on Friday: Mon is the second working day after it.
  expect(evaluateIntern(facts({ tasks: [task()], excusedUntil: "2030-01-10" }), on, at("2030-01-11")).state).toBe("cooldown");
  expect(evaluateIntern(facts({ startOn: "2030-02-01", tasks: [task()] }), on, at("2030-01-09")).state).toBe("not-started");
});

test("lapses before the policy was switched on never count", () => {
  const old = facts({ tasks: [task({ createdOn: "2029-12-01T06:00:00Z" })] });
  expect(evaluateIntern(old, { ...on, enforcedSince: "2030-01-08T06:00:00Z" }, at("2030-01-09")).state).toBe("cooldown");
  expect(evaluateIntern(old, { ...on, enforcedSince: "2030-01-08T06:00:00Z" }, at("2030-01-10")).state).toBe("due");
});

test("a missed weekly check-in, changes left unaddressed and missed meetings are lapses", () => {
  // Monday 2030-01-14: the week of 7 Jan (2030-W02) has no check-in.
  const missed = evaluateIntern(facts({ checkinWeeks: ["2030-W01"] }), on, at("2030-01-14"));
  expect(missed.reasons.map(r => r.code)).toEqual(["checkins"]);
  expect(missed.reasons[0]!.week).toBe("2030-W02");
  expect(evaluateIntern(facts({ checkinWeeks: ["2030-W01"], warnedWeeks: ["2030-W02"] }), on, at("2030-01-14")).state).toBe("clear");
  const changes = facts({ tasks: [task({ status: "Changes requested", changesRequestedOn: "2030-01-07T08:00:00Z" })], lastActivityAt: "2030-01-09T03:00:00Z" });
  expect(evaluateIntern(changes, on, at("2030-01-09")).reasons.map(r => r.code)).toEqual(["changesPending"]);
  const meetings = evaluateIntern(facts({ absences: ["2030-01-07", "2030-01-08"] }), on, at("2030-01-09"));
  expect(meetings.reasons.map(r => r.code)).toEqual(["meetings"]);
  expect(evaluateIntern(facts({ absences: ["2030-01-07", "2030-01-08"] }), { ...on, rules: { ...on.rules, meetings: false } }, at("2030-01-09")).state).toBe("clear");
});

test("after the final warning the next lapse pauses, or asks staff when automatic pausing is off", () => {
  expect(evaluateIntern(facts({ level: 3, tasks: [task()] }), on, at("2030-01-09")).action).toBe("pause");
  expect(evaluateIntern(facts({ level: 3, tasks: [task()] }), { ...on, autoPause: false }, at("2030-01-09")).action).toBe("recommend");
});

test("the policy is validated and filled in with defaults", () => {
  expect(normalizePolicy(null)).toMatchObject({ mode: "off", inactiveDays: 2, autoPause: true });
  expect(normalizePolicy({ mode: "on" }).headsUp).toBe(true); // Saved before the switch existed.
  expect(validatePolicyInput({ headsUp: false }, DEFAULT_POLICY).headsUp).toBe(false);
  expect(() => validatePolicyInput({ headsUp: "yes" }, DEFAULT_POLICY)).toThrow();
  expect(normalizePolicy({ mode: "bogus", inactiveDays: 99 })).toMatchObject({ mode: "off", inactiveDays: 2 });
  expect(() => validatePolicyInput({ inactiveDays: 0 }, DEFAULT_POLICY)).toThrow("1 to 10");
  expect(() => validatePolicyInput({ mode: "on", rules: { notStarted: false, noActivity: false, overdue: false, changesPending: false, checkins: false, meetings: false } }, DEFAULT_POLICY)).toThrow("at least one rule");
  expect(validatePolicyInput({ mode: "preview", inactiveDays: 3 }, DEFAULT_POLICY)).toMatchObject({ mode: "preview", inactiveDays: 3 });
});

// ---- The service, against an in-memory database --------------------------------------------
const admin: Principal = { id: "ADMIN", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const internActor: Principal = { id: "ACC-1", role: "intern", name: "Asha Rao", email: "asha@example.test", applicationId: "OL-1", sessionVersion: 1 };
function setup() {
  const db = memoryDb();
  let clock = at("2030-01-07");
  const queued: any[] = [], notices: any[] = [];
  // Checks request IDs the way the real `transact` does (command-dispatcher.ts), so a key the
  // real service would refuse fails here too instead of being hidden by the stand-in.
  const keys: string[] = [];
  const transact = async (key: string, _actor: any, _input: any, run: any) => {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new DomainError("INVALID_REQUEST", "A valid idempotency key is required.");
    keys.push(key);
    return run({});
  };
  const service = createWarnings({ collection: db.collection, transact: transact as any, now: () => clock, enqueue: async payload => { queued.push(payload); }, notice: async payload => { notices.push(payload); } });
  db.collection("applications").insertOne({ _id: "OL-1", name: "Asha Rao", email: "asha@example.test", program: "Software Engineer Intern" });
  db.collection("interns").insertOne({ _id: "INT-1", applicationId: "OL-1", status: "Active", startOn: "2030-01-01", mentorId: "MENTOR-1" });
  db.collection("accounts").insertOne({ _id: "ADMIN", role: "company", staffRole: "admin", email: "admin@example.test" });
  db.collection("accounts").insertOne({ _id: "MENTOR-1", role: "company", staffRole: "mentor", email: "mentor@example.test" });
  db.collection("tasks").insertOne({ _id: "TASK-1", applicationId: "OL-1", projectId: "PRJ-1", title: "Build the landing page", status: "Todo", createdOn: "2030-01-07T06:00:00.000Z", dueOn: "2030-02-01" });
  for (const week of ["2030-W01", "2030-W02", "2030-W03", "2030-W04"]) db.collection("checkins").insertOne({ _id: `CHK-${week}`, applicationId: "OL-1", week, submittedOn: "2030-01-01T05:00:00Z" });
  return { db, service, queued, notices, keys, set: (value: Date) => { clock = value; }, intern: () => db.rows("interns").get("INT-1") };
}

test("the daily check does nothing while off, and only from 10:00 IST on a working day", async () => {
  const { db, service, set } = setup();
  expect(await service.run(at("2030-01-09"))).toEqual({ skipped: "off" });
  await service.execute("warnings.policy.save", { mode: "on" }, admin, "test-request-id-k1");
  expect(db.rows("settings").get("warnings").enforcedSince).toBe(at("2030-01-07").toISOString());
  set(at("2030-01-09", "04:00"));
  expect(await service.run(at("2030-01-09", "04:00"))).toEqual({ skipped: "not-due" }); // 09:30 IST
  expect(await service.run(at("2030-01-12"))).toEqual({ skipped: "not-due" }); // Saturday
});

test("the automatic run issues its warning with a request ID the real transact accepts (one per intern per day)", async () => {
  // Regression: the run used "warning-run:<id>:<day>", which transact refuses (colons), so every
  // automatic warning silently counted as failed in production.
  const { service, set, keys } = setup();
  await service.execute("warnings.policy.save", { mode: "on" }, admin, "test-request-id-k1");
  set(at("2030-01-09"));
  expect(await service.run(at("2030-01-09"))).toMatchObject({ due: 1, warned: 1, failed: 0 });
  const expected = createHash("sha256").update("warning-run:OL-1:2030-01-09").digest("hex");
  expect(keys).toContain(expected);
});

test("warnings climb to a final warning, then the internship pauses; staff can resume", async () => {
  const { db, service, queued, notices, set, intern } = setup();
  await service.execute("warnings.policy.save", { mode: "on" }, admin, "test-request-id-k1");
  set(at("2030-01-09"));
  expect(await service.run(at("2030-01-09"))).toMatchObject({ due: 1, warned: 1 });
  expect(await service.run(at("2030-01-09", "08:00"))).toEqual({ skipped: "done" }); // once a day
  expect(intern().standing.level).toBe(1);
  expect(queued.at(-1)).toMatchObject({ applicationId: "OL-1", status: "warning-first" });
  expect(notices.map(n => n.to).sort()).toEqual(["admin@example.test", "mentor@example.test"]);
  expect([...db.rows("notifications").values()].some(n => n.recipientRole === "intern" && n.title.startsWith("First warning"))).toBe(true);

  // The intern sees it and can answer.
  const mine: any = await service.execute("warnings.mine", {}, internActor, "test-request-id-m1");
  expect(mine.standing.level).toBe(1);
  expect(mine.warnings[0]).toMatchObject({ kind: "warning", label: "First warning", issuedBy: "Automatic check" });
  await service.execute("warnings.acknowledge", { id: mine.warnings[0].id, response: "I was ill, starting today." }, internActor, "test-request-id-a1");
  expect(db.rows("warnings").get(mine.warnings[0].id).response).toBe("I was ill, starting today.");

  for (const [day, status] of [["2030-01-11", "warning-second"], ["2030-01-15", "warning-final"]] as const) {
    set(at(day));
    await service.run(at(day));
    expect(queued.at(-1).status).toBe(status);
  }
  expect(intern().standing.level).toBe(3);
  set(at("2030-01-16"));
  expect(await service.run(at("2030-01-16"))).toMatchObject({ due: 0, warned: 0 }); // still recovering
  set(at("2030-01-17"));
  expect(await service.run(at("2030-01-17"))).toMatchObject({ paused: 1 });
  expect(intern().status).toBe("Paused");
  expect(queued.at(-1).status).toBe("internship-paused");
  expect(await service.deliveryCheck("OL-1", "internship-paused", queued.at(-1).warningId)).toMatchObject({ label: "Internship suspended" });
  await expect(service.execute("worklog.submit", { summary: "Worked on the landing page layout" }, internActor, "test-request-id-w0")).rejects.toThrow("suspended");

  await service.execute("warnings.resume", { applicationId: "OL-1", note: "Spoke with Asha; back on track." }, admin, "test-request-id-r1");
  expect(intern()).toMatchObject({ status: "Active", standing: { level: 3 } });
  expect(queued.at(-1).status).toBe("internship-resumed");
});

test("a daily update counts as work, a withdrawn warning lowers the level and its email is dropped", async () => {
  const { service, queued, set, intern } = setup();
  await service.execute("warnings.policy.save", { mode: "on", rules: { notStarted: false } }, admin, "test-request-id-k1");
  set(at("2030-01-08"));
  await service.execute("worklog.submit", { summary: "Read the project brief and set up the repo", taskId: "TASK-1", hours: 3 }, internActor, "test-request-id-w1");
  set(at("2030-01-09"));
  expect(await service.run(at("2030-01-09"))).toMatchObject({ due: 0 });
  const issued: any = await service.execute("warnings.issue", { applicationId: "OL-1", note: "You missed the sprint demo without telling anyone." }, admin, "test-request-id-i1");
  expect(issued).toMatchObject({ action: "warning", level: 1 });
  expect(queued.at(-1).status).toBe("warning-first");
  await service.execute("warnings.withdraw", { id: issued.id, reason: "The demo was moved." }, admin, "test-request-id-x1");
  expect(intern().standing.level).toBe(0);
  expect(await service.deliveryCheck("OL-1", "warning-first", issued.id)).toBeNull();
});

test("preview mode records who is due and sends nothing; mentors can't change the policy", async () => {
  const { service, queued, set } = setup();
  await service.execute("warnings.policy.save", { mode: "preview" }, admin, "test-request-id-k1");
  set(at("2030-01-09"));
  expect(await service.run(at("2030-01-09"))).toMatchObject({ mode: "preview", due: 1, warned: 0 });
  expect(queued).toHaveLength(0);
  const overview: any = await service.execute("warnings.overview", {}, admin, "test-request-id-o1");
  expect(overview.counts).toMatchObject({ active: 1, due: 1 });
  expect(overview.due[0]).toMatchObject({ name: "Asha Rao", action: "warning", nextLevel: 1 });
  const mentor: Principal = { ...admin, id: "MENTOR-1", staffRole: "mentor", permissions: ["interns.read"] };
  await expect(service.execute("warnings.policy.save", { mode: "on" }, mentor, "test-request-id-k2")).rejects.toThrow("Only an admin");
  await expect(service.execute("warnings.pause", { applicationId: "OL-1", reason: "Not responding at all." }, mentor, "test-request-id-p1")).rejects.toThrow("can't issue warnings");
});

test("a project's tasks are taken in order: a later task waits while an earlier one is open", () => {
  const first = task({ id: "T1", title: "Research", status: "In progress", dueOn: "2030-01-12" });
  const second = task({ id: "T2", title: "Build", dueOn: "2030-01-20" });
  const busy = facts({ tasks: [first, second], lastActivityAt: "2030-01-09T04:00:00.000Z" });
  expect(evaluateIntern(busy, on, at("2030-01-09")).reasons).toEqual([]);
  // Another project's untouched task still counts.
  const other = task({ id: "T3", title: "Other", projectId: "PRJ-2" });
  const mixed = evaluateIntern(facts({ tasks: [first, second, other], lastActivityAt: "2030-01-09T04:00:00.000Z" }), on, at("2030-01-09"));
  expect(mixed.reasons[0]!.tasks!.map(item => item.id)).toEqual(["T3"]);
  // Once the earlier task is handed in, the next one counts from that moment.
  const handed = facts({ tasks: [{ ...first, status: "Submitted" }, { ...second, availableFrom: "2030-01-15T06:00:00.000Z" }], lastActivityAt: "2030-01-15T06:00:00.000Z" });
  expect(evaluateIntern(handed, on, at("2030-01-16")).reasons).toEqual([]);
  expect(evaluateIntern(handed, on, at("2030-01-17")).reasons.map(r => r.code)).toContain("notStarted");
});

test("the daily check counts a project's next task from when the previous one was handed in", async () => {
  const { db, service, set } = setup();
  await service.execute("warnings.policy.save", { mode: "on" }, admin, "test-request-id-k1");
  db.collection("tasks").insertOne({ _id: "TASK-0", applicationId: "OL-1", projectId: "PRJ-1", title: "Research", status: "Submitted", createdOn: "2030-01-07T06:00:00.000Z", dueOn: "2030-01-12" });
  db.collection("submissions").insertOne({ _id: "SUB-0", applicationId: "OL-1", taskId: "TASK-0", submittedOn: "2030-01-14T06:00:00.000Z", status: "Submitted" });
  // TASK-1 was created on 7 Jan, but only became the next task when TASK-0 was handed in on Monday 14 Jan.
  set(at("2030-01-15"));
  expect(await service.run(at("2030-01-15"))).toMatchObject({ due: 0, warned: 0 });
  set(at("2030-01-16"));
  expect(await service.run(at("2030-01-16"))).toMatchObject({ due: 1 });
});

// ---- The day before --------------------------------------------------------------------------
const FOUR_PM = "10:30"; // UTC, 16:00 IST
async function eve(policy: Record<string, unknown> = {}) {
  const it = setup();
  await it.service.execute("warnings.policy.save", { mode: "on", ...policy }, admin, "test-request-id-k1");
  // TASK-1 was given on Monday 7 Jan and not started: Tuesday's check finds nothing, Wednesday's gives the first warning.
  await it.service.run(at("2030-01-08"));
  it.set(at("2030-01-08", FOUR_PM));
  return { ...it, remind: () => it.service.remind(at("2030-01-08", FOUR_PM)) };
}

test("the working day before a warning, the intern is told once, with what to do", async () => {
  const { db, service, queued, keys, set, remind } = await eve();
  expect(await service.remind(at("2030-01-08", "10:00"))).toEqual({ skipped: "not-due" }); // 15:30 IST
  expect(await service.remind(at("2030-01-08", "15:45"))).toEqual({ skipped: "not-due" }); // 21:15 IST
  expect(await remind()).toEqual({ checked: 1, told: 1, failed: 0 });
  expect(queued).toEqual([{ applicationId: "OL-1", status: "warning-upcoming", stepOn: "2030-01-09", step: "1" }]);
  expect(keys).toContain(createHash("sha256").update("warning-upcoming:OL-1:2030-01-09:1").digest("hex"));
  expect([...db.rows("notifications").values()].filter(row => row.recipientRole === "intern")).toEqual([expect.objectContaining({ title: "Act today to avoid a first warning", href: "/intern/portal/performance", body: expect.stringContaining("Start “Build the landing page” in your portal.") })]);
  expect(await remind()).toEqual({ skipped: "done" });
  expect(queued).toHaveLength(1);
  // The email is worked out again just before it goes, and says what the page says.
  const upcoming = { on: "2030-01-09", step: "1" };
  expect(await service.deliveryCheck("OL-1", "warning-upcoming", "", upcoming)).toMatchObject({ level: 1, nextStep: "a first warning", on: "2030-01-09", todo: ["Start “Build the landing page” in your portal.", "Post today's update, start a task or hand in work."] });
  // Late on the day itself, it would be wrong.
  set(at("2030-01-08", "19:00")); // 00:30 IST on the 9th
  expect(await service.deliveryCheck("OL-1", "warning-upcoming", "", upcoming)).toBeNull();
  // And the check does what it said.
  set(at("2030-01-09"));
  expect(await service.run(at("2030-01-09"))).toMatchObject({ warned: 1 });
});

test("acting in time drops the email", async () => {
  const { db, service, remind } = await eve();
  await remind();
  db.rows("tasks").get("TASK-1").status = "In progress"; db.rows("tasks").get("TASK-1").startedOn = at("2030-01-08", "10:40").toISOString();
  await service.execute("worklog.submit", { summary: "Started on the landing page", taskId: "TASK-1", hours: 2 }, internActor, "test-request-id-w1");
  expect(await service.deliveryCheck("OL-1", "warning-upcoming", "", { on: "2030-01-09", step: "1" })).toBeNull();
});

test("a suspension is named as one, and Friday's heads-up is about Monday", async () => {
  const { db, service, queued, set } = await eve();
  db.rows("interns").get("INT-1").standing = { level: 3, lastWarningAt: at("2030-01-10").toISOString() };
  await service.run(at("2030-01-11")); set(at("2030-01-11", FOUR_PM));
  expect(await service.remind(at("2030-01-11", FOUR_PM))).toMatchObject({ told: 1 });
  expect(queued.at(-1)).toEqual({ applicationId: "OL-1", status: "warning-upcoming", stepOn: "2030-01-14", step: "pause" });
  expect(await service.deliveryCheck("OL-1", "warning-upcoming", "", { on: "2030-01-14", step: "pause" })).toMatchObject({ nextStep: "suspension" });
  expect([...db.rows("notifications").values()].at(-1).title).toBe("Act today to avoid suspension");
});

test("nobody is told on leave, on a weekend, in Preview, with the switch off, or when nothing is due tomorrow", async () => {
  const leave = await eve(); leave.db.rows("interns").get("INT-1").standing = { level: 0, excusedUntil: "2030-01-08" };
  expect(await leave.remind()).toMatchObject({ told: 0 });
  // The task was only given today, so tomorrow is too early for a warning.
  const early = await eve(); early.db.rows("tasks").get("TASK-1").createdOn = at("2030-01-08").toISOString();
  expect(await early.remind()).toMatchObject({ checked: 1, told: 0 });
  const weekend = await eve(); expect(await weekend.service.remind(at("2030-01-12", FOUR_PM))).toEqual({ skipped: "not-due" });
  for (const policy of [{ mode: "preview" }, { headsUp: false }]) {
    const off = await eve(policy); expect(await off.remind()).toEqual({ skipped: "off" }); expect(off.queued).toHaveLength(0);
    expect(await off.service.deliveryCheck("OL-1", "warning-upcoming", "", { on: "2030-01-09", step: "1" })).toBeNull();
  }
});

test("someone who couldn't be told is tried again, under the same request ID", async () => {
  const { db, service, keys } = await eve();
  const later = at("2030-01-08", "10:45");
  const failing = createWarnings({ collection: db.collection, transact: (async (key: string) => { keys.push(key); throw new DomainError("CONFLICT", "Busy."); }) as any, now: () => later, enqueue: async () => {}, notice: async () => {} });
  expect(await failing.remind(at("2030-01-08", FOUR_PM))).toMatchObject({ told: 0, failed: 1 });
  expect(await service.remind(later)).toMatchObject({ told: 1, failed: 0 });
  expect(keys.at(-1)).toBe(keys.at(-2)!);
});
