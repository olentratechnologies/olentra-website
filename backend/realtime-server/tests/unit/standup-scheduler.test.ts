import { expect, test } from "bun:test";
import { attendanceWindow, calculateAttendance } from "../../src/modules/attendance/attendance-calculator";
import { clashes, freeTime, planTimes, slotProblem, standupDates, zoomMeeting } from "../../src/modules/attendance/standup-scheduler";

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"];
const slot = (startTime: string, days = WEEKDAYS, durationMinutes = 15) => ({ days, startTime, durationMinutes });

test("two standups on one Zoom account keep a gap, unless they're on different days", () => {
  expect(clashes(slot("10:00"), slot("10:00"))).toBe(true);
  expect(clashes(slot("10:00"), slot("10:15"))).toBe(true);
  expect(clashes(slot("10:00"), slot("10:29"))).toBe(true);
  expect(clashes(slot("10:00"), slot("10:30"))).toBe(false);
  expect(clashes(slot("10:30"), slot("10:00"))).toBe(false);
  expect(clashes(slot("10:00", ["mon", "wed"]), slot("10:00", ["tue", "thu"]))).toBe(false);
  // A long batch meeting blocks everything it covers.
  expect(clashes(slot("10:00", WEEKDAYS, 60), slot("11:10"))).toBe(true);
});

test("26 fifteen-minute standups fit in a day, then it's full, and other days are still free", () => {
  const times = planTimes({ count: 27, days: WEEKDAYS, durationMinutes: 15, from: "08:00", taken: [] });
  expect(times.slice(0, 3)).toEqual(["08:00", "08:30", "09:00"]);
  expect(times[25]).toBe("20:30");
  expect(times[26]).toBeNull();
  const taken = times.slice(0, 26).map(time => slot(time!));
  expect(freeTime({ days: ["sat"], durationMinutes: 15, from: "10:00", taken })).toBe("10:00");
  for (const [i, a] of taken.entries()) for (const b of taken.slice(i + 1)) expect(clashes(a, b)).toBe(false);
});

test("a time that's taken moves on to the next free one, and wraps to the morning", () => {
  expect(freeTime({ days: WEEKDAYS, durationMinutes: 15, from: "10:00", taken: [slot("10:00", WEEKDAYS, 30)] })).toBe("10:45");
  expect(freeTime({ days: WEEKDAYS, durationMinutes: 15, from: "20:45", taken: [slot("20:45")] })).toBe("08:00");
  expect(planTimes({ count: 3, days: WEEKDAYS, durationMinutes: 15, from: "10:00", taken: [slot("10:30")] })).toEqual(["10:00", "11:00", "11:30"]);
});

test("days, time and length are checked the same way for everyone", () => {
  expect(slotProblem(slot("10:00"), 4)).toBe("");
  expect(slotProblem(slot("10:00", ["mon", "fri"]), 4)).toContain("at least 3");
  expect(slotProblem(slot("10:00", ["mon", "fri"]), 1)).toBe("");
  expect(slotProblem(slot("10:00", WEEKDAYS, 45), 4)).toContain("5 to 30");
  expect(slotProblem(slot("07:30"), 4)).toContain("between");
  expect(slotProblem(slot("20:50"), 4)).toContain("between");
  expect(slotProblem(slot("25:00"), 4)).toContain("start time");
});

test("the meeting runs to the team's last day, or as far as Zoom allows", () => {
  const at = new Date("2026-12-17T06:00:00Z"); // Thu 11:30 IST
  const base = { at, timezone: "Asia/Kolkata", startOn: "2026-12-17" };
  // Today's 10:00 has passed, so it starts tomorrow.
  expect(standupDates({ ...base, slot: slot("10:00"), endOn: "2026-12-25" })).toEqual({ first: "2026-12-18", last: "2026-12-25", count: 6 });
  expect(standupDates({ ...base, slot: slot("15:00"), endOn: "2026-12-20" })).toEqual({ first: "2026-12-17", last: "2026-12-18", count: 2 });
  expect(standupDates({ ...base, slot: slot("10:00"), endOn: null })).toMatchObject({ first: "2026-12-18", count: 50 });
  expect(standupDates({ ...base, slot: slot("10:00"), endOn: "2026-12-17" })).toBeNull();
  const body = zoomMeeting({ title: "Orbit standup", slot: slot("10:00", ["mon", "wed", "sun"]), first: "2026-12-20", last: "2027-01-15", timezone: "Asia/Kolkata" });
  expect(body).toMatchObject({ type: 8, start_time: "2026-12-20T10:00:00", duration: 15, timezone: "Asia/Kolkata", recurrence: { type: 2, weekly_days: "1,2,4", end_date_time: "2027-01-15T18:29:00Z" } });
  expect(body.settings).toMatchObject({ join_before_host: true, jbh_time: 5, waiting_room: false, approval_type: 0, registration_type: 3 });
});

test("with nobody hosting, dropping in early or for a minute isn't attending", () => {
  const t = (time: string) => Date.parse(`2026-12-17T${time}:00Z`), start = t("05:00");
  const policy = { graceMinutes: 5, minPercent: 80, minMinutes: 5, required: true };
  const result = (join: string, leave: string, meeting = [join, leave]) => {
    const window = attendanceWindow({ scheduledStart: start, durationMinutes: 15, actualStart: t(meeting[0]!), actualEnd: t(meeting[1]!), openRoomGrace: 5 });
    return calculateAttendance([{ start: t(join), end: t(leave) }], window, policy).status;
  };
  expect(result("04:55", "04:59")).toBe("Partial"); // left before it began
  expect(result("05:00", "05:01")).toBe("Partial"); // one minute alone
  expect(result("05:00", "05:15")).toBe("Present");
  expect(result("05:00", "05:08")).toBe("Present"); // the whole team finished early
  expect(result("05:03", "05:15")).toBe("Present"); // everyone gathered three minutes late
  expect(result("05:12", "05:17")).toBe("Partial"); // arriving at the end to an empty room
  expect(result("05:07", "05:15", ["05:00", "05:15"])).toBe("Partial");
});
