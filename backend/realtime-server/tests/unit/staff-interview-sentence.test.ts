import { expect, test } from "bun:test";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { STAFF_API_READS } from "../../src/modules/staff-access/read-table";
import { applyValueRules, removeNeverFields, removePaths } from "../../src/modules/staff-access/redact";
import { DomainError } from "../../src/shared/errors";
import type { Principal } from "../../src/shared/principal";
import { createMemoryDb } from "./memory-mongo";

// No read of the staff API returns interviews. The admin MCP server (backend/admin-mcp-server)
// reads an interview's time off the application's timeline instead, in get_applicant and in
// get_dashboard_overview:
//
//   - the newest entry titled "Interview scheduled", "Interview rescheduled" or
//     "Interview cancelled" decides;
//   - the time is what stands between "Interview scheduled for " and the final "." of that
//     entry's detail, when it is a moment written the way toISOString writes one.
//
// These tests run the real handlers and pin exactly those words. If one of them has to change,
// change INTERVIEW_SET, INTERVIEW_CANCELLED and INTERVIEW_SENTENCE in
// backend/admin-mcp-server/src/tools/applications.rs with it, or interview times silently stop
// being read there.

const DAY = 86_400_000;
const SENTENCE = { before: "Interview scheduled for ", after: "." };
/** What the admin MCP server takes for a time: 2026-01-31T09:30:00.000Z, and nothing else. */
const AS_TO_ISO_STRING_WRITES_IT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const admin: Principal = { id: "ACC-admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@example.com", applicationId: null, sessionVersion: 1 };
const APPLICANT = "OL-00000000-0000-4000-8000-000000000001";
const ROOM = "https://meet.example.com/room";
type Entry = { id: string; title: string; detail?: string; date: string };

/** One applicant, the real interview handlers, and the in-memory stand-in for the database. */
function world(status = "Shortlisted") {
  const store = createMemoryDb();
  const collection = (name: string) => {
    const found: any = store.collection(name);
    // One thing the handlers use that the stand-in lacks: creating the row an update did not find.
    if (!found.upserts) {
      const update = found.findOneAndUpdate.bind(found);
      found.findOneAndUpdate = async (filter: any, change: any, options: any = {}) => {
        if (options.upsert && !(await found.findOne(filter))) await found.updateOne(filter, { $setOnInsert: change.$setOnInsert || {} }, { upsert: true });
        return update(filter, change, options);
      };
      found.upserts = true;
    }
    return found;
  };
  store.seed("applications", [{
    _id: APPLICANT, name: "Asha Applicant", email: "asha.applicant@example.com", programId: "software-engineer", program: "Software Engineer Intern", status, version: 1,
    history: [{ id: "HST-received", title: "Application received", detail: "Applied to Software Engineer Intern.", date: "2026-12-01T05:10:00.000Z" }],
  }]);
  const lifecycle = createLifecycle({
    collection: collection as any,
    transact: (async (_key: string, _actor: unknown, _input: unknown, run: (session: unknown) => Promise<unknown>) => run({})) as any,
    outbox: { enqueue: async () => {}, enqueueMany: async () => {} } as any,
  });
  let request = 0;
  const stored = () => store.collection("applications").rows.find(row => row._id === APPLICANT)!;
  return {
    schedule: (scheduledAt: unknown) => lifecycle.execute("interview.schedule", { applicationId: APPLICANT, scheduledAt, meetingUrl: ROOM }, admin, `schedule-${++request}`),
    cancel: (reason?: string) => lifecycle.execute("interview.cancel", { applicationId: APPLICANT, ...(reason === undefined ? {} : { reason }) }, admin, `cancel-${++request}`),
    history: () => stored().history as Entry[],
    /** The application as application.list and application.get hand it to staff (app/command-dispatcher.ts:139-143). */
    asStaff: () => { const { _id, ...row } = JSON.parse(JSON.stringify(stored())); return { ...row, id: _id } as { id: string; history: Entry[] }; },
    interview: () => store.collection("interviews").rows[0],
  };
}

const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
/** The time the admin MCP server would read off an entry, or null when it would read none. */
const timeIn = (entry: Entry) => {
  const detail = entry.detail ?? "";
  if (!detail.startsWith(SENTENCE.before) || !detail.endsWith(SENTENCE.after)) return null;
  const time = detail.slice(SENTENCE.before.length, detail.length - SENTENCE.after.length);
  return AS_TO_ISO_STRING_WRITES_IT.test(time) && !Number.isNaN(Date.parse(time)) ? time : null;
};
const refused = async (promise: Promise<unknown>, code: string, message: RegExp) => {
  const error = await promise.then(() => null, caught => caught);
  expect(error).toBeInstanceOf(DomainError);
  expect(error.code).toBe(code);
  expect(error.message).toMatch(message);
};
/** What a staff key is sent of an answer: the same removals, in the same order, as step 6 of the staff API. */
function sent(method: string, answer: unknown, include: string[] = []): any {
  const rule = STAFF_API_READS[method]!;
  let data = applyValueRules(removePaths(removeNeverFields(answer), rule.drop), rule.dropByValue);
  if (!include.includes("contact")) data = removePaths(data, rule.contact);
  if (!include.includes("notes")) data = applyValueRules(removePaths(data, rule.notes), rule.notesByValue);
  return data;
}

test("scheduling an interview writes \"Interview scheduled for <time>.\" into the timeline", async () => {
  const { schedule, history, interview } = world();
  const before = Date.now(), at = inDays(3);
  await schedule(at);

  expect(history().map(entry => entry.title)).toEqual(["Application received", "Interview scheduled"]);
  const entry = history().at(-1)!;
  // Word for word: the admin MCP server reads the time out of exactly this sentence.
  expect(entry.detail).toBe("Interview scheduled for " + at + ".");
  expect(entry.detail).toBe(`${SENTENCE.before}${at}${SENTENCE.after}`);
  expect(timeIn(entry)).toBe(at);
  expect(at).toMatch(AS_TO_ISO_STRING_WRITES_IT);
  expect(at).toHaveLength(24);
  // The entry's own date is when it was written, not when the interview is.
  expect(entry.date).toMatch(AS_TO_ISO_STRING_WRITES_IT);
  expect(Date.parse(entry.date)).toBeGreaterThanOrEqual(before);
  expect(Date.parse(entry.date)).toBeLessThan(Date.parse(at));
  expect(entry.id).toMatch(/^HST-/);
  // The time is the interview's own, and the meeting link is kept on the interview only.
  expect(interview()).toMatchObject({ applicationId: APPLICANT, scheduledAt: at, status: "Scheduled", meetingUrl: ROOM });
  expect(JSON.stringify(history())).not.toContain("meet.example.com");
});

test("the time in the sentence is always written the way toISOString writes it", async () => {
  const { schedule, history } = world();
  const moment = new Date(Date.now() + 3 * DAY);
  const otherSpellings = [
    moment.toISOString().replace(/\.\d{3}Z$/, "Z"),            // no milliseconds
    moment.toISOString().replace(/Z$/, "+00:00"),              // an offset instead of Z
    moment.toISOString().slice(0, 16),                         // no seconds and no zone
    moment.toISOString().replace("T", " "),                    // a space for the T
    moment.toUTCString(),
    String(moment.getTime()),
    "",
  ];
  for (const scheduledAt of otherSpellings) {
    expect(scheduledAt).not.toMatch(AS_TO_ISO_STRING_WRITES_IT);
    await refused(schedule(scheduledAt), "INVALID_REQUEST", /interview date and time/);
  }
  await refused(schedule(moment.getTime()), "INVALID_REQUEST", /interview date and time/);
  // A time that has passed is refused as well, so a new entry never names the past.
  await refused(schedule(new Date(Date.now() - DAY).toISOString()), "INVALID_REQUEST", /future interview date and time/);
  expect(history().map(entry => entry.title)).toEqual(["Application received"]);
});

test("rescheduling adds an entry with the same sentence under the title \"Interview rescheduled\"", async () => {
  const { schedule, history, interview } = world();
  const first = inDays(3), second = inDays(4), third = inDays(2);
  await schedule(first);
  await schedule(second);
  await schedule(third);

  // Each change is one more entry at the end: the newest is the last, and it is the one that counts.
  expect(history().slice(1).map(entry => [entry.title, entry.detail])).toEqual([
    ["Interview scheduled", `Interview scheduled for ${first}.`],
    ["Interview rescheduled", `Interview scheduled for ${second}.`],
    ["Interview rescheduled", `Interview scheduled for ${third}.`],
  ]);
  expect(history().slice(1).map(timeIn)).toEqual([first, second, third]);
  expect(timeIn(history().at(-1)!)).toBe(interview()!.scheduledAt);
  const dates = history().map(entry => Date.parse(entry.date));
  expect(dates).toEqual([...dates].sort((a, b) => a - b));
});

test("cancelling adds an entry titled \"Interview cancelled\", with or without a reason", async () => {
  const { schedule, cancel, history, interview } = world();
  const first = inDays(3), second = inDays(5);
  await schedule(first);
  await cancel();
  expect(history().at(-1)).toMatchObject({ title: "Interview cancelled", detail: "Interview cancelled." });
  // No time can be read off a cancellation, so the newest entry says there is no interview now.
  expect(timeIn(history().at(-1)!)).toBeNull();
  expect(history().at(-1)!.date).toMatch(AS_TO_ISO_STRING_WRITES_IT);
  expect(interview()).toMatchObject({ status: "Cancelled" });
  // There is nothing left to cancel, and nothing more is written.
  await refused(cancel(), "CONFLICT", /no scheduled interview/);

  // Scheduling again after a cancellation is a reschedule: the same interview record is reused.
  await schedule(second);
  expect(history().at(-1)).toMatchObject({ title: "Interview rescheduled", detail: `Interview scheduled for ${second}.` });
  await cancel("  The panel is unavailable.  ");
  expect(history().at(-1)).toMatchObject({ title: "Interview cancelled", detail: "Interview cancelled: The panel is unavailable." });

  expect(history().map(entry => entry.title)).toEqual([
    "Application received", "Interview scheduled", "Interview cancelled", "Interview rescheduled", "Interview cancelled",
  ]);
  // These three titles are the only ones the interview handlers write.
  expect([...new Set(history().slice(1).map(entry => entry.title))].sort()).toEqual(["Interview cancelled", "Interview rescheduled", "Interview scheduled"]);
});

test("only a shortlisted application can be given an interview", async () => {
  // The overview therefore looks for interviews in the timelines of Shortlisted applications.
  for (const status of ["Applied", "Under Review", "Selected", "Joined", "Rejected", "Declined", "Withdrawn"]) {
    const { schedule, history } = world(status);
    await refused(schedule(inDays(3)), "CONFLICT", /Only shortlisted applicants/);
    expect(history()).toHaveLength(1);
  }
});

test("the staff API hands the sentence on word for word, and keeps back why an interview was cancelled", async () => {
  const { schedule, cancel, asStaff } = world();
  const first = inDays(3), second = inDays(4);
  await schedule(first);
  await cancel("TYPED why the interview is off");
  await schedule(second);
  const row = asStaff(), titlesAndDates = row.history.map(entry => [entry.title, entry.date]);
  const expected = [
    ["Application received", "Applied to Software Engineer Intern."],
    ["Interview scheduled", `Interview scheduled for ${first}.`],
    // What a staff member typed is a note: the entry stays, with its title and date, without its detail.
    ["Interview cancelled", undefined],
    ["Interview rescheduled", `Interview scheduled for ${second}.`],
  ];

  const listed = sent("application.list", { items: [row], total: 1, page: 1, pageSize: 20 }).items[0];
  expect(listed.history.map((entry: Entry) => [entry.title, entry.detail])).toEqual(expected);
  expect(listed.history.map((entry: Entry) => [entry.title, entry.date])).toEqual(titlesAndDates);
  // A list never gets the reason, whatever is asked for.
  expect(JSON.stringify(sent("application.list", { items: [row], total: 1, page: 1, pageSize: 20 }, ["contact"]))).not.toContain("TYPED");

  for (const include of [[], ["contact"]]) {
    const alone = sent("application.get", row, include);
    expect(alone.history.map((entry: Entry) => [entry.title, entry.detail])).toEqual(expected);
    expect(alone.history.map((entry: Entry) => [entry.title, entry.date])).toEqual(titlesAndDates);
  }
  // With notes, on a read about this one person, the timeline is as it was written.
  expect(sent("application.get", row, ["notes"]).history).toEqual(row.history);
  expect(row.history[2]).toMatchObject({ title: "Interview cancelled", detail: "Interview cancelled: TYPED why the interview is off" });
});
