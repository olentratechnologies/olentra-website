import { expect, test } from "bun:test";
import {
  attendanceWindow, calculateAttendance, effectiveStatus, localDate, mergeIntervals, summarizeAttendance, weekdayOf, zonedTime,
} from "../../src/modules/attendance/attendance-calculator";
import { buildIdentityIndex, groupKey, nameSuggestions, reportRows, resolveIdentity, sharedLinkSuspected, webhookRows } from "../../src/modules/attendance/attendance-identity";
import { ZoomError } from "../../src/modules/zoom/zoom-client";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const at = (time: string) => Date.parse(`2026-12-07T${time}:00Z`);
const policy = { graceMinutes: 5, minPercent: 80, minMinutes: 0, required: true };
const window = { start: at("04:30"), end: at("05:00") }; // 10:00–10:30 IST

test("reconnects add up and two devices at once are not counted twice", () => {
  // 10:00–10:10 and 10:12–10:30 IST: 28 minutes.
  const reconnect = calculateAttendance([{ start: at("04:30"), end: at("04:40") }, { start: at("04:42"), end: at("05:00") }], window, policy);
  expect(reconnect).toMatchObject({ creditedSeconds: 28 * 60, connectedSeconds: 28 * 60, connections: 2, percent: 93.3, lateSeconds: 0, status: "Present" });
  // Laptop 10:00–10:20 and phone 10:10–10:30: 30 minutes, not 40.
  const devices = calculateAttendance([{ start: at("04:30"), end: at("04:50") }, { start: at("04:40"), end: at("05:00") }], window, policy);
  expect(devices).toMatchObject({ creditedSeconds: 30 * 60, percent: 100, connections: 2, status: "Present" });
  expect(mergeIntervals([{ start: 5, end: 9 }, { start: 1, end: 3 }, { start: 3, end: 4 }, { start: 8, end: 12 }, { start: 7, end: 7 }])).toEqual([{ start: 1, end: 4 }, { start: 5, end: 12 }]);
});

test("late, partial, absent, early joiners and overruns", () => {
  // Joined before the start: only the meeting window counts; not late.
  expect(calculateAttendance([{ start: at("04:20"), end: at("05:00") }], window, policy)).toMatchObject({ connectedSeconds: 40 * 60, creditedSeconds: 30 * 60, lateSeconds: 0, status: "Present" });
  // Exactly at the end of the grace period is still on time; a second later is late.
  expect(calculateAttendance([{ start: at("04:35"), end: at("05:00") }], window, { ...policy, minPercent: 50 }).status).toBe("Present");
  expect(calculateAttendance([{ start: at("04:35") + 1000, end: at("05:00") }], window, { ...policy, minPercent: 50 }).status).toBe("Late");
  // Late by 6 minutes but stayed 80%: Late. Stayed 15 of 30 minutes: Partial. Left early: Partial.
  expect(calculateAttendance([{ start: at("04:36"), end: at("05:00") }], window, policy)).toMatchObject({ lateSeconds: 360, percent: 80, status: "Late" });
  expect(calculateAttendance([{ start: at("04:30"), end: at("04:45") }], window, policy)).toMatchObject({ percent: 50, earlyLeaveSeconds: 900, status: "Partial" });
  // Minimum minutes apply on top of the percentage.
  expect(calculateAttendance([{ start: at("04:30"), end: at("05:00") }], window, { ...policy, minMinutes: 31 }).status).toBe("Partial");
  // Connected only after the window (the meeting overran): attended, but none of it counts.
  expect(calculateAttendance([{ start: at("05:05"), end: at("05:10") }], window, policy)).toMatchObject({ creditedSeconds: 0, connectedSeconds: 300, status: "Partial" });
  expect(calculateAttendance([], window, policy)).toMatchObject({ status: "Absent", connections: 0, firstJoinAt: null });
});

test("the attendance window follows a late host and an early end, never a guess", () => {
  const scheduledStart = at("04:30");
  expect(attendanceWindow({ scheduledStart, durationMinutes: 30 })).toEqual({ start: at("04:30"), end: at("05:00") });
  expect(attendanceWindow({ scheduledStart, durationMinutes: 30, actualStart: at("04:25") })).toEqual({ start: at("04:30"), end: at("05:00") });
  expect(attendanceWindow({ scheduledStart, durationMinutes: 30, actualStart: at("04:40"), actualEnd: at("05:20") })).toEqual({ start: at("04:40"), end: at("05:10") });
  expect(attendanceWindow({ scheduledStart, durationMinutes: 30, actualStart: at("04:30"), actualEnd: at("04:50") })).toEqual({ start: at("04:30"), end: at("04:50") });
  // Held entirely before its scheduled time: its actual times are used.
  expect(attendanceWindow({ scheduledStart, durationMinutes: 30, actualStart: at("03:00"), actualEnd: at("03:20") })).toEqual({ start: at("03:00"), end: at("03:20") });
});

test("India time: dates, weekdays and the instant of a local start time", () => {
  expect(new Date(zonedTime("2026-12-07", "10:00", "Asia/Kolkata")).toISOString()).toBe("2026-12-07T04:30:00.000Z");
  expect(localDate("2026-12-06T18:29:00Z", "Asia/Kolkata")).toBe("2026-12-06");
  expect(localDate("2026-12-06T18:30:00Z", "Asia/Kolkata")).toBe("2026-12-07");
  expect(weekdayOf("2026-12-07")).toBe("mon");
  expect(new Date(zonedTime("2026-07-01", "09:00", "America/New_York")).toISOString()).toBe("2026-07-01T13:00:00.000Z");
});

test("effective status: corrections win, nothing is final before a sync, and the decision switch gates results", () => {
  expect(effectiveStatus({ override: { status: "Excused" }, cancelled: false, finalized: false, autoDecisions: false, calculated: null })).toBe("Excused");
  expect(effectiveStatus({ cancelled: true, finalized: true, autoDecisions: true, calculated: "Absent" })).toBe("Cancelled");
  expect(effectiveStatus({ cancelled: false, finalized: false, autoDecisions: true, calculated: "Absent" })).toBe("Pending");
  expect(effectiveStatus({ cancelled: false, finalized: true, autoDecisions: false, calculated: "Late" })).toBe("Pending");
  expect(effectiveStatus({ cancelled: false, finalized: true, autoDecisions: false, calculated: "Requires review" })).toBe("Requires review");
  expect(effectiveStatus({ cancelled: false, finalized: true, autoDecisions: true, calculated: "Late" })).toBe("Late");
  const summary = summarizeAttendance([{ status: "Present" }, { status: "Late" }, { status: "Partial" }, { status: "Absent" }, { status: "Excused" }, { status: "Pending" }, { status: "Cancelled" }, { status: "Absent", required: false }]);
  expect(summary).toMatchObject({ required: 7, counted: 4, attended: 2, percent: 50 });
  expect(summarizeAttendance([{ status: "Excused" }]).percent).toBeNull();
});

const joined = (uuid: string, participant: Record<string, unknown>, ts: number) => ({ event: "meeting.participant_joined", eventTs: ts, payload: { object: { id: "1", uuid, participant } } });
const left = (uuid: string, participant: Record<string, unknown>, ts: number) => ({ event: "meeting.participant_left", eventTs: ts, payload: { object: { id: "1", uuid, participant } } });

test("live events become connections whatever order they arrive in; missing leaves stay open", () => {
  const ana = { participant_uuid: "p-ana", user_name: "Ana", registrant_id: "R-ana" };
  const rows = webhookRows([
    left("U1", { ...ana, leave_time: "2026-12-07T04:40:00Z" }, 3),
    joined("U1", { ...ana, join_time: "2026-12-07T04:30:00Z" }, 1),
    joined("U1", { ...ana, join_time: "2026-12-07T04:30:00Z" }, 2), // the same join twice
    joined("U1", { ...ana, join_time: "2026-12-07T04:42:00Z" }, 4),
    left("U1", { participant_uuid: "p-ghost", leave_time: "2026-12-07T04:35:00Z" }, 5), // leave without a join
  ]);
  expect(rows.map(row => [row.joinedAt, row.leftAt, row.registrantId])).toEqual([[at("04:30"), at("04:40"), "R-ana"], [at("04:42"), null, "R-ana"]]);
  const report = reportRows("U1", [
    { user_id: "1", name: "Ana", registrant_id: "R-ana", join_time: "2026-12-07T04:30:00Z", leave_time: "2026-12-07T04:40:00Z" },
    { user_id: "1", name: "Ana", registrant_id: "R-ana", join_time: "2026-12-07T04:30:00Z", leave_time: "2026-12-07T04:40:00Z" },
    { user_id: "2", name: "Lobby", join_time: "2026-12-07T04:31:00Z", leave_time: "2026-12-07T04:32:00Z", status: "in_waiting_room" },
  ]);
  expect(report).toHaveLength(2);
  expect(report[1].waitingRoom).toBe(true);
});

test("identity: registrant ID, then a known Zoom account, then registered email, then an admin; names only suggest", () => {
  const index = buildIdentityIndex([
    { applicationId: "ana", registrantId: "R-ana", email: "ana@x.test", knownParticipantIds: ["Z-ana"] },
    { applicationId: "ben", registrantId: "R-ben", email: "ben@x.test" },
  ]);
  const base = { id: "1", source: "report" as const, instanceUuid: "U", connectionKey: "c", name: "", email: "", registrantId: "", participantUserId: "", joinedAt: 0, leftAt: 1, waitingRoom: false };
  const none = new Map();
  expect(resolveIdentity({ ...base, registrantId: "R-ben", email: "ana@x.test" }, index, none)).toMatchObject({ applicationId: "ben", by: "registrant ID" });
  expect(resolveIdentity({ ...base, participantUserId: "Z-ana" }, index, none)).toMatchObject({ applicationId: "ana", by: "Zoom account" });
  expect(resolveIdentity({ ...base, email: "ben@x.test" }, index, none)).toMatchObject({ applicationId: "ben", by: "registered email" });
  // A display name alone never identifies anyone, even an exact match.
  expect(resolveIdentity({ ...base, name: "Ana" }, index, none)).toMatchObject({ applicationId: null, by: null, groupKey: "name:ana" });
  expect(resolveIdentity({ ...base, name: "Ana" }, index, new Map([["name:ana", { applicationId: "ana", guest: false }]]))).toMatchObject({ applicationId: "ana", by: "admin" });
  expect(resolveIdentity({ ...base, name: "Visitor" }, index, new Map([["name:visitor", { applicationId: null, guest: true }]]))).toMatchObject({ applicationId: null, guest: true });
  expect(groupKey({ participantUserId: "", email: "", name: "  Ana   Rao ", connectionKey: "k" })).toBe("name:ana rao");
  expect(nameSuggestions("ana r.", [{ applicationId: "a", name: "Ana Rao" }, { applicationId: "b", name: "Ben" }])).toEqual([{ applicationId: "a", name: "Ana Rao" }]);
  const shared = [{ ...base, registrantId: "R-ana", name: "Ana", joinedAt: 0, leftAt: 10 }, { ...base, registrantId: "R-ana", name: "Someone Else", joinedAt: 5, leftAt: 20 }];
  expect(sharedLinkSuspected(shared)).toBe(true);
  expect(sharedLinkSuspected([shared[0], { ...shared[1], joinedAt: 10 }])).toBe(false);
});

test("identity: a staff member who connects twice is one group; guests stay separate", () => {
  const index = buildIdentityIndex([{ applicationId: "ana", registrantId: "R-ana" }], ["mentor@x.test"], ["R-mentor"]);
  const base = { id: "1", source: "report" as const, instanceUuid: "U", connectionKey: "c", name: "", email: "", registrantId: "", participantUserId: "", joinedAt: 0, leftAt: 1, waitingRoom: false };
  const none = new Map();
  // Signed in to Zoom once, then again from a browser: different Zoom IDs, same staff account.
  const a = resolveIdentity({ ...base, name: "Mentor", email: "mentor@x.test", registrantId: "R-mentor", participantUserId: "Z-1" }, index, none);
  const b = resolveIdentity({ ...base, name: "Mentor", email: "mentor@x.test", registrantId: "R-mentor", connectionKey: "c2" }, index, none);
  expect(a).toMatchObject({ by: "staff", guest: true });
  expect(a.groupKey).toBe(b.groupKey);
  // Only the mentor's join link (no email): grouped by the link.
  const c = resolveIdentity({ ...base, name: "Mentor", registrantId: "R-mentor", participantUserId: "Z-2" }, index, none);
  const d = resolveIdentity({ ...base, name: "Mentor phone", registrantId: "R-mentor", connectionKey: "c3" }, index, none);
  expect(c.groupKey).toBe(d.groupKey);
  // Two different guests marked by an admin keep their own rows.
  const decided = new Map([["name:visitor one", { applicationId: null, guest: true }], ["name:visitor two", { applicationId: null, guest: true }]]);
  expect(resolveIdentity({ ...base, name: "Visitor One" }, index, decided).groupKey).not.toBe(resolveIdentity({ ...base, name: "Visitor Two" }, index, decided).groupKey);
});

// ---- The whole flow, with an in-memory database and a fake Zoom ----

const KEY = Buffer.alloc(32, 7);
const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const internOf = (id: string) => ({ id: `U-${id}`, role: "intern", name: id, email: `${id}@x.test`, applicationId: id, sessionVersion: 1 }) as unknown as Principal;
let seq = 0;
const key = () => `records-key-${String(++seq).padStart(8, "0")}`;
const MEETING = "81234567890";

function world() {
  const store = createMemoryDb();
  const app = (id: string, status: string) => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status, schedule: "full_time", batch: "Batch 1", version: 1 });
  store.seed("test_applications", [app("ana", "Joined"), app("ben", "Joined"), app("cy", "Joined")]);
  store.seed("test_interns", ["ana", "ben", "cy"].map(id => ({ _id: `I-${id}`, applicationId: id, status: "Active", batch: "Batch 1" })));
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  let clock = new Date("2026-12-07T03:00:00Z");
  // Weekday meetings at 10:00 IST from Mon 7 to Fri 18 Dec 2026.
  const weekdays = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];
  const zoom = {
    pastInstances: [] as { uuid: string; start_time: string }[],
    participants: new Map<string, any[] | (() => never)>(),
    occurrences: weekdays.map(date => ({ occurrence_id: String(Date.parse(`${date}T04:30:00Z`)), start_time: `${date}T04:30:00Z`, duration: 30, status: "available" })),
    registrants: new Map<string, { id: string; email: string; occurrences: string[] }>(),
    calls: [] as string[],
    mode: 3,
  };
  const fake: any = {
    getMeeting: async () => ({ id: Number(MEETING), type: 8, topic: "Stand-up", settings: { approval_type: 0, registration_type: zoom.mode }, occurrences: zoom.occurrences }),
    updateMeeting: async (_id: string, patch: any) => { zoom.calls.push(`update ${JSON.stringify(patch)}`); if (patch?.settings?.registration_type) zoom.mode = patch.settings.registration_type; },
    listRegistrants: async () => [...zoom.registrants.values()],
    deleteRegistrant: async (_id: string, registrantId: string, occurrenceIds: string[] = []) => {
      zoom.calls.push(`delete ${registrantId} ${occurrenceIds.map(item => new Date(Number(item)).toISOString().slice(5, 10)).join(",")}`);
      for (const [email, row] of zoom.registrants) if (row.id === registrantId) zoom.registrants.delete(email);
    },
    addRegistrant: async (_id: string, person: any, occurrenceIds: string[] = []) => {
      const id = `R-${person.email.split("@")[0]}`;
      zoom.calls.push(`add ${person.email} ${occurrenceIds.map(item => new Date(Number(item)).toISOString().slice(5, 10)).join(",")}`);
      zoom.registrants.set(person.email, { id, email: person.email, occurrences: occurrenceIds });
      return { registrant_id: id, join_url: `https://zoom.us/w/1?tk=${person.email}` };
    },
    listPastInstances: async () => { zoom.calls.push("instances"); return zoom.pastInstances; },
    listPastParticipants: async (uuid: string) => {
      zoom.calls.push(`participants ${uuid}`);
      const value = zoom.participants.get(uuid);
      if (typeof value === "function") return value();
      if (!value) throw new ZoomError("Listing Zoom meeting participants failed (404: Meeting not found).", 404, 3001);
      return value;
    },
    reportParticipants: async () => { throw new ZoomError("no", 403); },
  };
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: fake, webhookSecret: "secret", linkKey: KEY, now: () => clock } });
  let ts = 1;
  const send = (event: string, object: Record<string, unknown>) => domain.ingestZoomEvent({ event, eventTs: ts++, payload: { object: { id: MEETING, ...object } } });
  return {
    store, domain, zoom, send,
    setMode: (mode: number) => { zoom.mode = mode; },
    setClock: (iso: string) => { clock = new Date(iso); },
    tick: (iso: string) => { clock = new Date(iso); return domain.runAttendanceTick(clock); },
    async createSeries(extra: Record<string, unknown> = {}) {
      const series = await domain.execute("attendance.series.save", { title: "Daily stand-up", zoomMeetingId: MEETING, startTime: "10:00", durationMinutes: 30, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], ...extra }, admin, key());
      // Created on the test day, so the planner looks back no further.
      store.collection("test_attendance_series").rows.find(row => row._id === series.id)!.createdAt = "2026-12-07T00:00:00.000Z";
      await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key());
      return series;
    },
    records: () => store.collection("test_attendance_records").rows,
    session: () => store.collection("test_attendance_sessions").rows[0],
  };
}
const person = (name: string, extra: Record<string, unknown>) => ({ participant: { user_name: name, ...extra } });
const reportRow = (name: string, join: string, leave: string, extra: Record<string, unknown> = {}) => ({ name, join_time: `2026-12-07T${join}:00Z`, leave_time: `2026-12-07T${leave}:00Z`, ...extra });

test("a meeting from start to final, reviewed, switched on, corrected and resynced", async () => {
  const w = world();
  const series = await w.createSeries();

  // 08:30 IST: the day's session exists with its expected attendees.
  await w.tick("2026-12-07T03:00:00Z");
  expect(w.session()).toMatchObject({ _id: `ATSN-${series.id}-2026-12-07`, status: "Scheduled", scheduledStartAt: "2026-12-07T04:30:00.000Z" });
  expect(w.records().map(row => row.applicationId).sort()).toEqual(["ana", "ben", "cy"]);

  // The meeting: Ana on time, Ben 6 minutes late, a stranger, and someone who never left the waiting room.
  const uuid = "UUID-1==";
  await w.send("meeting.started", { uuid, start_time: "2026-12-07T04:29:00Z" });
  await w.send("meeting.participant_joined", { uuid, ...person("Ana", { participant_uuid: "p1", registrant_id: "R-ana", join_time: "2026-12-07T04:28:00Z" }) });
  await w.send("meeting.participant_joined", { uuid, ...person("Ben", { participant_uuid: "p2", registrant_id: "R-ben", join_time: "2026-12-07T04:36:00Z" }) });
  await w.send("meeting.participant_joined", { uuid, ...person("Mystery Person", { participant_uuid: "p3", join_time: "2026-12-07T04:31:00Z" }) });
  await w.tick("2026-12-07T04:45:00Z");
  expect(w.session().status).toBe("In progress");
  const live = await w.domain.execute("attendance.session", { sessionId: w.session()._id }, admin, "");
  expect(live).toMatchObject({ final: false, connectedNow: 2 });
  expect(live.items.find((item: any) => item.applicationId === "ana")).toMatchObject({ effectiveStatus: "Pending", provisional: true, connectedNow: true });
  expect(live.unresolved.map((group: any) => group.names[0])).toEqual(["Mystery Person"]);

  await w.send("meeting.participant_left", { uuid, ...person("Ana", { participant_uuid: "p1", registrant_id: "R-ana", leave_time: "2026-12-07T05:00:00Z" }) });
  await w.send("meeting.ended", { uuid, start_time: "2026-12-07T04:29:00Z", end_time: "2026-12-07T05:00:00Z" });
  await w.tick("2026-12-07T05:00:30Z");
  expect(w.session()).toMatchObject({ status: "Ended", syncStatus: "Pending", nextSyncAt: "2026-12-07T05:02:00.000Z" });

  // Zoom's list isn't ready at +2 minutes: nobody is marked, and it tries again at +5.
  await w.tick("2026-12-07T05:02:10Z");
  expect(w.session()).toMatchObject({ syncStatus: "Pending", syncAttempts: 1, nextSyncAt: "2026-12-07T05:05:00.000Z" });
  expect(w.records().every(row => row.effectiveStatus === "Pending" && !row.calculatedStatus)).toBe(true);

  w.zoom.participants.set(uuid, [
    reportRow("Ana", "04:28", "05:00", { registrant_id: "R-ana", user_id: "1" }),
    reportRow("Ben", "04:36", "05:00", { registrant_id: "R-ben", user_id: "2" }),
    reportRow("Mystery Person", "04:31", "04:50", { user_id: "3" }),
    reportRow("Lobby", "04:30", "04:40", { user_id: "4", status: "in_waiting_room" }),
  ]);
  await w.tick("2026-12-07T05:05:10Z");
  expect(w.session()).toMatchObject({ syncStatus: "Completed", unresolvedCount: 1 });
  const byId = () => Object.fromEntries(w.records().map(row => [row.applicationId, row]));
  // Cy never joined, but an unidentified person did: review, not absent. Results stay Pending until automatic decisions are on.
  expect(byId().ana).toMatchObject({ calculatedStatus: "Present", effectiveStatus: "Pending", matchedBy: ["registrant ID"] });
  expect(byId().ben).toMatchObject({ calculatedStatus: "Late", effectiveStatus: "Pending" });
  expect(byId().ben.metrics).toMatchObject({ lateSeconds: 360, percent: 80, creditedSeconds: 1440 });
  expect(byId().cy).toMatchObject({ calculatedStatus: "Requires review", effectiveStatus: "Requires review" });

  // The admin says the stranger isn't an intern: Cy becomes absent.
  const sessionId = w.session()._id;
  const detail = await w.domain.execute("attendance.session", { sessionId }, admin, "");
  await w.domain.execute("attendance.resolve", { sessionId, groupKey: detail.unresolved[0].groupKey, guest: true, reason: "External speaker" }, admin, key());
  expect(byId().cy.calculatedStatus).toBe("Absent");

  // Switching automatic decisions on (after the identity check) applies the results.
  await expect(w.domain.execute("attendance.series.autoDecisions", { id: series.id, on: true }, admin, key())).rejects.toThrow("reason");
  await w.domain.execute("attendance.series.autoDecisions", { id: series.id, on: true, reason: "Identity check passed with 3 accounts" }, admin, key());
  expect([byId().ana.effectiveStatus, byId().ben.effectiveStatus, byId().cy.effectiveStatus]).toEqual(["Present", "Late", "Absent"]);

  // A correction needs a reason, is audited, and survives a later sync.
  await expect(w.domain.execute("attendance.record.correct", { recordId: byId().cy._id, status: "Excused" }, admin, key())).rejects.toThrow("reason");
  await w.domain.execute("attendance.record.correct", { recordId: byId().cy._id, status: "Excused", reason: "Medical leave approved" }, admin, key());
  await w.domain.execute("attendance.session.sync", { sessionId }, admin, key());
  expect(byId().cy).toMatchObject({ effectiveStatus: "Excused", calculatedStatus: "Absent", override: { status: "Excused", reason: "Medical leave approved" } });
  expect(w.session().counts).toMatchObject({ percent: 100, counts: { Present: 1, Late: 1, Excused: 1 } });
  const actions = w.store.collection("test_staff_audit").rows.map(row => row.action);
  expect(actions).toEqual(expect.arrayContaining(["attendance.identityResolved", "attendance.autoDecisionsOn", "attendance.recordCorrected", "attendance.syncRequested"]));

  // Interns see only their own records and link.
  const mine = await w.domain.execute("attendance.mine", {}, internOf("ben"), "");
  expect(mine.summary).toMatchObject({ percent: 100, counts: { Late: 1 } });
  expect(mine.history.items).toHaveLength(1);
  expect(mine.history.items[0]).toMatchObject({ date: "2026-12-07", status: "Late", title: "Daily stand-up", percent: 80 });
  expect(JSON.stringify(mine)).not.toContain("ana");
  expect(await w.domain.execute("attendance.join", { seriesId: series.id }, internOf("ben"), "")).toEqual({ joinUrl: "https://zoom.us/w/1?tk=ben@x.test" });
  await expect(w.domain.execute("attendance.session", { sessionId }, internOf("ben"), "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(w.domain.execute("attendance.mine", {}, admin, "")).rejects.toMatchObject({ code: "FORBIDDEN" });

  // Reports and CSV rows.
  const report = await w.domain.execute("attendance.report", { from: "2026-12-01", to: "2026-12-31", groupBy: "intern", rows: true }, admin, "");
  expect(report.groups.map((group: any) => [group.label, group.percent])).toEqual([["ana Person", 100], ["ben Person", 100], ["cy Person", null]]);
  expect(report.rows.find((row: any) => row.applicationId === "cy")).toMatchObject({ status: "Excused", correctionReason: "Medical leave approved" });
});

test("a Zoom failure never marks anyone absent; after the retries an admin decides", async () => {
  const w = world();
  await w.createSeries();
  await w.tick("2026-12-07T03:00:00Z");
  const uuid = "UUID-F==";
  await w.send("meeting.started", { uuid, start_time: "2026-12-07T04:30:00Z" });
  await w.send("meeting.ended", { uuid, start_time: "2026-12-07T04:30:00Z", end_time: "2026-12-07T05:00:00Z" });
  w.zoom.participants.set(uuid, () => { throw new ZoomError("Listing Zoom meeting participants failed (500).", 500); });
  await w.tick("2026-12-07T05:00:10Z");
  for (let i = 0; i < 12 && w.session().syncStatus !== "Requires review"; i++) await w.tick(new Date(Date.parse(w.session().nextSyncAt) + 1000).toISOString());
  expect(w.session()).toMatchObject({ syncStatus: "Requires review", syncAttempts: 8 });
  expect(String(w.session().syncMessage)).toContain("retry");
  expect(w.records().every(row => row.effectiveStatus === "Pending")).toBe(true);
});

test("a meeting whose events never arrived is found in Zoom's past meetings and synced", async () => {
  const w = world();
  await w.createSeries();
  await w.tick("2026-12-07T03:00:00Z");
  w.zoom.pastInstances = [{ uuid: "UUID-R==", start_time: "2026-12-07T04:30:00Z" }];
  w.zoom.participants.set("UUID-R==", [reportRow("Ana", "04:30", "05:00", { registrant_id: "R-ana", user_id: "1" })]);
  await w.tick("2026-12-07T05:31:00Z");
  expect(w.session()).toMatchObject({ status: "Ended", syncStatus: "Completed" });
  expect(w.records().find(row => row.applicationId === "ana")).toMatchObject({ calculatedStatus: "Present" });
  // Nobody else connected and nobody is unidentified: absent is calculated (still gated until switched on).
  expect(w.records().find(row => row.applicationId === "cy")).toMatchObject({ calculatedStatus: "Absent", effectiveStatus: "Pending" });
});

test("a host restarting the meeting gives one result for the day", async () => {
  const w = world();
  await w.createSeries();
  await w.tick("2026-12-07T03:00:00Z");
  await w.send("meeting.started", { uuid: "A==", start_time: "2026-12-07T04:30:00Z" });
  await w.send("meeting.ended", { uuid: "A==", start_time: "2026-12-07T04:30:00Z", end_time: "2026-12-07T04:40:00Z" });
  await w.send("meeting.started", { uuid: "B==", start_time: "2026-12-07T04:41:00Z" });
  await w.send("meeting.ended", { uuid: "B==", start_time: "2026-12-07T04:41:00Z", end_time: "2026-12-07T05:00:00Z" });
  w.zoom.participants.set("A==", [reportRow("Ana", "04:30", "04:40", { registrant_id: "R-ana", user_id: "1" })]);
  w.zoom.participants.set("B==", [reportRow("Ana", "04:41", "05:00", { registrant_id: "R-ana", user_id: "9" })]);
  await w.tick("2026-12-07T05:03:00Z");
  expect(w.store.collection("test_attendance_sessions").rows).toHaveLength(1);
  expect(w.session()).toMatchObject({ syncStatus: "Completed", actualStartAt: "2026-12-07T04:30:00Z" });
  expect(w.records().find(row => row.applicationId === "ana")).toMatchObject({ calculatedStatus: "Present", metrics: { connections: 2, creditedSeconds: 29 * 60 } });
});

test("a cancelled occurrence in Zoom cancels the day, and cancelled days don't count", async () => {
  const w = world();
  const series = await w.createSeries();
  w.zoom.occurrences = [{ occurrence_id: "1", start_time: "2026-12-07T04:30:00Z", duration: 30, status: "deleted" }];
  await w.tick("2026-12-07T03:00:00Z");
  expect(w.session()).toMatchObject({ status: "Cancelled", cancel: { source: "zoom" } });
  expect(w.records().every(row => row.effectiveStatus === "Cancelled")).toBe(true);
  const mine = await w.domain.execute("attendance.mine", {}, internOf("ana"), "");
  expect(mine.summary.percent).toBeNull();
  expect(mine.meetings[0]).toMatchObject({ seriesId: series.id, registration: "Registered" });
  const restored = await w.domain.execute("attendance.session.cancel", { sessionId: w.session()._id, restore: true, reason: "It did happen" }, admin, key());
  expect(restored.session.status).toBe("Scheduled");
});

test("a meeting set up after today's start time begins tomorrow, never with a session for a meeting already over", async () => {
  const w = world();
  const series = await w.createSeries();
  // Set up at 12:30 IST, after today's 10:00 meeting.
  w.store.collection("test_attendance_series").rows.find(row => row._id === series.id)!.createdAt = "2026-12-07T07:00:00.000Z";
  await w.tick("2026-12-07T07:01:00Z");
  await w.tick("2026-12-07T10:00:00Z");
  expect(w.store.collection("test_attendance_sessions").rows).toHaveLength(0);
  await w.tick("2026-12-08T03:00:00Z");
  expect(w.store.collection("test_attendance_sessions").rows.map(row => row.date)).toEqual(["2026-12-08"]);
});

test("each intern is registered and expected only inside their internship dates; old registrations are redone only on request", async () => {
  const w = world();
  // Ana 8–9 Dec; Ben's internship ended on 6 Dec; Cy has no dates on record (every meeting).
  w.store.seed("test_offers", [
    { _id: "O-ana", applicationId: "ana", status: "Accepted", startOn: "2026-12-08", endOn: "2026-12-09" },
    { _id: "O-ben", applicationId: "ben", status: "Accepted", startOn: "2026-11-07", endOn: "2026-12-06" },
  ]);
  const series = await w.createSeries();
  expect(w.zoom.calls.filter(call => call.startsWith("add")).sort()).toEqual([
    "add ana@x.test 12-08,12-09",
    "add cy@x.test 12-07,12-08,12-09,12-10,12-11,12-14,12-15,12-16,12-17,12-18",
  ]);
  const listing = await w.domain.execute("attendance.registrations", { id: series.id }, admin, "");
  expect(Object.fromEntries(listing.items.map((item: any) => [item.applicationId, [item.status, item.meetings, item.firstMeeting]]))).toEqual({
    ana: ["Registered", 2, "2026-12-08"], ben: ["Ended", 0, null], cy: ["Registered", 10, "2026-12-07"],
  });

  // 7 Dec: only Cy is expected (Ana starts tomorrow, Ben has finished).
  await w.tick("2026-12-07T03:00:00Z");
  expect(w.records().map(row => row.applicationId)).toEqual(["cy"]);

  // Ana's card shows her first meeting; Ben has no card and no link.
  const ana = await w.domain.execute("attendance.mine", { peek: true }, internOf("ana"), "");
  expect(ana.meetings[0]).toMatchObject({ next: { date: "2026-12-08", today: false }, internship: { startOn: "2026-12-08", endOn: "2026-12-09" } });
  expect((await w.domain.execute("attendance.mine", { peek: true }, internOf("ben"), "")).meetings).toEqual([]);
  await expect(w.domain.execute("attendance.join", { seriesId: series.id }, internOf("ben"), "")).rejects.toThrow("ended");

  // A registration made before dates were used (or whose dates changed) waits for an admin.
  const regs = w.store.collection("test_attendance_registrations").rows;
  delete regs.find(row => row.applicationId === "ana")!.windowKey;
  const calls = w.zoom.calls.length;
  expect(await w.domain.execute("attendance.registrations.sync", { id: series.id }, admin, key())).toMatchObject({ needsUpdate: 1, registered: 0, updated: 0 });
  expect(w.zoom.calls.length).toBe(calls);
  expect(await w.domain.execute("attendance.registrations.sync", { id: series.id, applicationIds: ["ana"], update: true }, admin, key())).toMatchObject({ updated: 1 });
  // Removed date by date (the dates it was registered for), then registered again.
  expect(w.zoom.calls.slice(calls)).toEqual(["delete R-ana 12-08,12-09", "add ana@x.test 12-08,12-09"]);

  // An accepted change of dates shows up as needing re-registration.
  w.store.collection("test_offers").rows.find(row => row._id === "O-ana")!.endOn = "2026-12-10";
  expect((await w.domain.execute("attendance.registrations", { id: series.id }, admin, "")).items.find((item: any) => item.applicationId === "ana")).toMatchObject({ status: "Needs re-registration", meetings: 3 });
});

test("switching the meeting to per-intern dates records that Zoom removed every registration", async () => {
  const w = world();
  const series = await w.createSeries();
  expect(w.store.collection("test_attendance_registrations").rows.every(row => row.status === "Registered")).toBe(true);
  // The meeting is back on "register once, attend all" (for example changed by hand in Zoom).
  w.setMode(1);
  expect(await w.domain.execute("attendance.series.enableRegistration", { id: series.id }, admin, key())).toEqual({ enabled: true, registrationsRemoved: 3 });
  expect(w.store.collection("test_attendance_registrations").rows.map(row => [row.status, row.joinUrl])).toEqual([["Not registered", null], ["Not registered", null], ["Not registered", null]]);
  // The next run registers everyone again, each for their own dates.
  expect(await w.domain.execute("attendance.registrations.sync", { id: series.id }, admin, key())).toMatchObject({ registered: 3 });
});

test("a join before the host counts as a join", () => {
  const ana = { participant_uuid: "p-ana", user_name: "Ana", registrant_id: "R-ana" };
  const rows = webhookRows([
    { event: "meeting.participant_jbh_joined", eventTs: 1, payload: { object: { id: "1", uuid: "U1", participant: { ...ana, join_time: "2026-12-07T04:25:00Z" } } } },
    { event: "meeting.participant_left", eventTs: 2, payload: { object: { id: "1", uuid: "U1", participant: { ...ana, leave_time: "2026-12-07T05:00:00Z" } } } },
  ]);
  expect(rows.map(row => [row.joinedAt, row.leftAt, row.registrantId])).toEqual([[at("04:25"), at("05:00"), "R-ana"]]);
});

test("a meeting started hours away from its time doesn't count; one near its time does", async () => {
  const w = world();
  await w.createSeries();
  // Someone tries their link at 12:53 on a meeting day with no session yet: kept, but not counted.
  await w.send("meeting.started", { uuid: "LATE==", start_time: "2026-12-07T07:23:35Z" });
  await w.send("meeting.participant_jbh_joined", { uuid: "LATE==", ...person("Ana", { participant_uuid: "p1", registrant_id: "R-ana", join_time: "2026-12-07T07:23:35Z" }) });
  await w.tick("2026-12-07T07:24:00Z");
  expect(w.session()).toMatchObject({ date: "2026-12-07", scheduled: false, unscheduledReason: "time", policy: { required: false } });
  expect(w.records().every(row => row.required === false)).toBe(true);
  const live = await w.domain.execute("attendance.session", { sessionId: w.session()._id }, admin, "");
  expect(live.items.find((item: any) => item.applicationId === "ana")).toMatchObject({ connectedNow: true });
  // The next day's meeting at 10:00 counts.
  await w.send("meeting.started", { uuid: "ONTIME==", start_time: "2026-12-08T04:31:00Z" });
  await w.tick("2026-12-08T04:32:00Z");
  const next = w.store.collection("test_attendance_sessions").rows.find(row => row.date === "2026-12-08")!;
  expect(next).toMatchObject({ scheduled: true, policy: { required: true } });
});

test("a paused meeting disappears from the portal and records nothing", async () => {
  const w = world();
  const series = await w.createSeries();
  await w.tick("2026-12-07T03:00:00Z");
  // Cancel the day: only cancelled history, so once paused the Attendance menu goes too.
  await w.domain.execute("attendance.session.cancel", { sessionId: w.session()._id, reason: "No meeting today" }, admin, key());
  const row = w.store.collection("test_attendance_series").rows.find(item => item._id === series.id)!;
  row.active = false;
  const peek = await w.domain.execute("attendance.mine", { peek: true }, internOf("ana"), "");
  expect(peek).toEqual({ meetings: [], hasAttendance: false });
  // Someone joins the paused meeting in Zoom: nothing is created.
  await w.send("meeting.started", { uuid: "PAUSED==", start_time: "2026-12-08T04:30:00Z" });
  await w.send("meeting.participant_joined", { uuid: "PAUSED==", ...person("Ana", { participant_uuid: "p1", registrant_id: "R-ana", join_time: "2026-12-08T04:30:00Z" }) });
  await w.tick("2026-12-08T04:35:00Z");
  expect(w.store.collection("test_attendance_sessions").rows.map(item => item.date)).toEqual(["2026-12-07"]);
  expect(w.store.collection("test_zoom_webhook_events").rows.every(item => item.status === "ignored")).toBe(true);
});

test("the meetings switch: off cancels today's meeting and pauses everything; on never counts the days it was off", async () => {
  const w = world();
  const series = await w.createSeries();
  const dates = () => w.store.collection("test_attendance_sessions").rows.map(item => `${item.date} ${item.status}`).sort();
  const peek = () => w.domain.execute("attendance.mine", { peek: true }, internOf("ana"), "");
  const flip = (on: boolean, at: string) => { w.setClock(at); return w.domain.execute("attendance.series.switch", { id: series.id, on }, admin, key()); };

  // 08:30 IST: today's meeting is planned. 09:00: meetings are turned off before anyone joins.
  await w.tick("2026-12-07T03:00:00Z");
  expect((await peek()).meetings).toHaveLength(1);
  expect(await flip(false, "2026-12-07T03:30:00Z")).toEqual({ on: false, cancelled: 1, restored: 0 });
  expect(w.session()).toMatchObject({ status: "Cancelled", cancel: { paused: true, reason: "Meetings were turned off." } });
  expect(await peek()).toEqual({ meetings: [], hasAttendance: false });

  // Two days off: nothing is planned.
  await w.tick("2026-12-08T04:00:00Z");
  await w.tick("2026-12-09T04:00:00Z");
  expect(dates()).toEqual(["2026-12-07 Cancelled"]);

  // On again at 09:00 on the 10th: only that day's meeting. The 8th and 9th are never looked back at.
  expect(await flip(true, "2026-12-10T03:30:00Z")).toEqual({ on: true, cancelled: 0, restored: 0 });
  await w.tick("2026-12-10T03:31:00Z");
  expect(dates()).toEqual(["2026-12-07 Cancelled", "2026-12-10 Scheduled"]);
  expect((await peek()).meetings).toHaveLength(1);

  // Off and on again before it starts: the same meeting comes back; the 7th stays cancelled.
  expect(await flip(false, "2026-12-10T04:00:00Z")).toEqual({ on: false, cancelled: 1, restored: 0 });
  expect(await flip(true, "2026-12-10T04:10:00Z")).toEqual({ on: true, cancelled: 0, restored: 1 });
  expect(dates()).toEqual(["2026-12-07 Cancelled", "2026-12-10 Scheduled"]);

  // The Edit form's Active box works the same way, and every change is audited.
  const form = { title: "Daily stand-up", zoomMeetingId: MEETING, startTime: "10:00", durationMinutes: 30, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };
  w.setClock("2026-12-10T04:15:00Z");
  expect(await w.domain.execute("attendance.series.save", { id: series.id, ...form, active: false }, admin, key())).toMatchObject({ active: false, activeChangedBy: "Admin" });
  expect(dates()).toEqual(["2026-12-07 Cancelled", "2026-12-10 Cancelled"]);
  expect(await w.domain.execute("attendance.series.save", { id: series.id, ...form, active: false, title: "Stand-up" }, admin, key())).toMatchObject({ active: false, title: "Stand-up" });
  expect(w.store.collection("test_staff_audit").rows.map(row => row.action).filter(action => action.startsWith("attendance.meetings"))).toEqual(["attendance.meetingsOff", "attendance.meetingsOn", "attendance.meetingsOff", "attendance.meetingsOn", "attendance.meetingsOff"]);
});
