import { expect, test } from "bun:test";
import { confirmsBatch, sessionMeeting, sessionSlot, welcomeAudience, welcomeBatch, welcomeIdFor, welcomeSession } from "../../src/modules/lifecycle/batch-welcome";
import { createInternshipMailer } from "../../src/infrastructure/email/mailer";
import { emailDefinition } from "../../src/modules/email-templates/automated-templates";
import { createSecretBox } from "../../src/shared/secret-box";
import { ZoomError } from "../../src/modules/zoom/zoom-client";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const mentor: Principal = { id: "mentor", role: "company", staffRole: "mentor", permissions: [], name: "Mentor", email: "mentor@example.test", applicationId: null, sessionVersion: 1 } as any;
const DAY = 86_400_000;
const LINK_KEY = Buffer.alloc(32, 7);
/** A future day at a fixed India time, so standup clashes are predictable. */
const atIst = (days: number, time: string) => new Date(`${new Date(Date.now() + days * DAY + 5.5 * 3_600_000).toISOString().slice(0, 10)}T${time}:00+05:30`).toISOString();
const session = (overrides: Record<string, unknown> = {}) => ({ title: "Batch 2 introduction session", startsAt: atIst(5, "18:00"), minutes: 60, ...overrides });
let keys = 0;
const key = () => `batch-welcome-key-${String(++keys).padStart(6, "0")}`;

test("a welcome is for one batch; the session must be in the future and 15–240 minutes", () => {
  expect(() => welcomeBatch("all")).toThrow(/one batch/);
  expect(() => welcomeBatch("")).toThrow();
  expect(welcomeBatch(" Batch 2 ")).toBe("Batch 2");
  expect(welcomeSession(session())).toMatchObject({ title: "Batch 2 introduction session", minutes: 60 });
  expect(() => welcomeSession(session({ startsAt: new Date(Date.now() - DAY).toISOString() }))).toThrow(/future/);
  expect(() => welcomeSession(session({ startsAt: new Date(Date.now() + 400 * DAY).toISOString() }))).toThrow(/180 days/);
  expect(() => welcomeSession(session({ startsAt: "soon" }))).toThrow(/date/);
  expect(() => welcomeSession(session({ minutes: 5 }))).toThrow(/15 to 240/);
  expect(() => welcomeSession(session({ title: "  " }))).toThrow(/title/);
  expect(confirmsBatch("Batch 2", " batch  2 ")).toBe(true);
  expect(confirmsBatch("Batch 2", "Batch 3")).toBe(false);
  expect(welcomeIdFor("test", "Batch 2")).not.toBe(welcomeIdFor("real", "Batch 2"));
});

test("the Zoom meeting is one hosted date with a personal link each, and Zoom sends no emails of its own", () => {
  const meeting = sessionMeeting({ title: "Batch 2 introduction session", startsAt: "2030-01-18T12:30:00.000Z", minutes: 90 });
  expect(meeting).toMatchObject({ topic: "Batch 2 introduction session", type: 2, start_time: "2030-01-18T12:30:00Z", duration: 90, timezone: "Asia/Kolkata" });
  expect(meeting.settings).toMatchObject({ join_before_host: false, approval_type: 0, registration_type: 1, registrants_email_notification: false, registrants_confirmation_email: false });
  expect(sessionSlot({ startsAt: "2030-01-18T12:30:00.000Z", minutes: 90 })).toEqual({ date: "2030-01-18", days: ["fri"], startTime: "18:00", durationMinutes: 90 });
});

test("everyone in the batch who accepted and is still interning gets it, whichever way they joined", () => {
  const offers = ["formal", "moved", "paused", "withdrew", "dropped", "other-batch", "test", "staff"].map(applicationId => ({ applicationId, status: "Accepted", ...(applicationId === "formal" ? { startOn: "2027-01-05" } : {}) }));
  offers.push({ applicationId: "open", status: "Sent" } as any);
  const applications = [
    { _id: "formal", name: "Bea", email: "Bea@Example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern" },
    // Applied in Batch 1, joined and was placed in Batch 2: the intern's own batch wins.
    { _id: "moved", name: "Arun", email: "arun@example.test", status: "Joined", batch: "Batch 1" },
    { _id: "paused", name: "Chen", email: "chen@example.test", status: "Joined", batch: "Batch 2" },
    { _id: "withdrew", name: "Dev", email: "dev@example.test", status: "Withdrawn", batch: "Batch 2" },
    { _id: "dropped", name: "Esi", email: "esi@example.test", status: "Joined", batch: "Batch 2" },
    { _id: "other-batch", name: "Fay", email: "fay@example.test", status: "Selected", batch: "Batch 3" },
    { _id: "test", name: "Test", email: "test@example.test", status: "Selected", batch: "Batch 2", test: true },
    { _id: "staff", name: "Staff", email: "admin@example.test", status: "Selected", batch: "Batch 2" },
    { _id: "open", name: "Gil", email: "gil@example.test", status: "Selected", batch: "Batch 2" },
  ];
  const interns = [{ applicationId: "moved", status: "Active", batch: "Batch 2" }, { applicationId: "paused", status: "Paused", batch: "Batch 2" }, { applicationId: "dropped", status: "Dropped", batch: "Batch 2" }];
  const real = welcomeAudience({ offers, applications, interns, staffEmails: new Set(["admin@example.test"]) }, "Batch 2", "real");
  expect(real.map(person => person.applicationId)).toEqual(["moved", "formal", "paused"]);
  expect(real.find(person => person.applicationId === "formal")).toMatchObject({ email: "bea@example.test", startOn: "2027-01-05", joined: false });
  expect(welcomeAudience({ offers, applications, interns }, "Batch 2", "test").map(person => person.applicationId)).toEqual(["test"]);
});

test("the email carries the session, the person's own link and a calendar invite; a move updates the same event", () => {
  const welcome = { batch: "Batch 2", title: "Batch 2 introduction session", startsAt: "2030-01-18T12:30:00.000Z", minutes: 90, meetingUrl: "https://zoom.example.test/w/1?tk=bea", note: "Keep your student ID handy.", uid: "real:Batch 2", sequence: 0 };
  const options = { name: "Bea Rao", programName: "Software Engineer Intern", portalUrl: "https://example.test/intern/portal", schedule: { startOn: "2030-01-20", endOn: "2030-02-19", durationLabel: "1 calendar month", reason: "Internal note" }, welcome };
  const mailer = createInternshipMailer("");
  const rendered = mailer.renderAutomated("batch-welcome", options, emailDefinition("batch-welcome"));
  expect(rendered.subject).toBe("Invitation: Batch 2 introduction session | Olentra Technologies");
  expect(rendered.text).toContain("Dear Bea,");
  expect(rendered.text).toContain("Welcome to Batch 2 of the Olentra Technologies Internship Program.");
  expect(rendered.text).toMatch(/Date and time: Friday, 18 Jan 2030\D+6:00 [ap]m IST \(12:30 UTC\)/i);
  expect(rendered.text).toContain("Duration: 90 minutes");
  expect(rendered.text).toContain("Join the session: https://zoom.example.test/w/1?tk=bea");
  expect(rendered.text).toContain("This joining link is unique to you.");
  expect(rendered.text).toContain("Additional information: Keep your student ID handy.");
  // Kept short: the session's time once, one button, no offer details.
  expect(rendered.text.match(/18 Jan 2030/g)).toHaveLength(1);
  expect(rendered.text.match(/zoom\.example\.test/g)).toHaveLength(1);
  expect(rendered.text).not.toContain("Open my portal");
  expect(rendered.text).not.toContain("Internal note");
  const ics = String(rendered.attachments[0]!.content);
  expect(ics).toContain("UID:batch-welcome-real-Batch-2@olentratechnologies.com");
  expect(ics).toContain("SEQUENCE:0");
  expect(ics).toContain("DTSTART:20300118T123000Z");
  expect(ics).toContain("LOCATION:https://zoom.example.test/w/1?tk=bea");

  const moved = mailer.renderAutomated("batch-welcome-moved", { ...options, welcome: { ...welcome, startsAt: "2030-01-19T12:30:00.000Z", sequence: 1, previousStartsAt: "2030-01-18T12:30:00.000Z" } }, emailDefinition("batch-welcome-moved"));
  expect(moved.subject).toBe("Rescheduled: Batch 2 introduction session | Olentra Technologies");
  expect(moved.text).toContain("Your joining link remains unchanged");
  expect(moved.text).toContain("Previous time: Friday, 18 Jan 2030");
  expect(moved.text).toContain("New time: Saturday, 19 Jan 2030");
  expect(moved.text.match(/19 Jan 2030/g)).toHaveLength(1);
  expect(String(moved.attachments[0]!.content)).toContain("UID:batch-welcome-real-Batch-2@olentratechnologies.com");
  expect(String(moved.attachments[0]!.content)).toContain("SEQUENCE:1");
  expect(mailer.renderAutomated("batch-welcome", { ...options, welcome: { ...welcome, test: { to: "admin@example.test", name: "Asha" } } }, emailDefinition("batch-welcome")).subject).toBe("[Test] Invitation: Batch 2 introduction session | Olentra Technologies");
});

/** A company Zoom account in memory: meetings, and one registration (and link) per email. */
function fakeZoom() {
  const meetings = new Map<string, any>(), calls: string[] = [];
  let next = 91000000001, failRegistration = false;
  const client: any = {
    createMeeting: async (host: string, body: any) => { const id = String(next++); meetings.set(id, { id: Number(id), host_email: host, ...structuredClone(body), registrants: new Map() }); calls.push(`create ${id}`); return { id: Number(id) }; },
    updateMeeting: async (id: string, patch: any) => { const meeting = meetings.get(id); if (!meeting) throw new ZoomError("Gone", 404, 3001); Object.assign(meeting, patch); calls.push(`update ${id}`); },
    deleteMeeting: async (id: string) => { meetings.delete(id); calls.push(`delete ${id}`); },
    getMeeting: async (id: string) => { const meeting = meetings.get(id); if (!meeting) throw new ZoomError("Gone", 404, 3001); return { ...meeting, start_url: `https://zoom.example.test/s/${id}?zak=host` }; },
    addRegistrant: async (id: string, person: any) => {
      if (failRegistration) throw new ZoomError("Registering for the Zoom meeting failed (429).", 429);
      const meeting = meetings.get(id);
      if (!meeting.registrants.has(person.email)) meeting.registrants.set(person.email, { registrant_id: `R-${person.email}`, join_url: `https://zoom.example.test/w/${id}?tk=${person.first_name}` });
      calls.push(`register ${person.email}`);
      return meeting.registrants.get(person.email);
    },
  };
  return { client, meetings, calls, failNext: (on: boolean) => { failRegistration = on; } };
}

function seeded({ standup = false } = {}) {
  const store = createMemoryDb();
  store.seed("test_settings", [{ _id: "program", defaultBatch: "Batch 3" }, { _id: "standups", hostEmail: "host@example.test" }]);
  store.seed("test_accounts", [
    { _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Asha Admin" },
    { _id: "mentor", role: "company", staffRole: "mentor", permissions: [], sessionVersion: 1, email: "mentor@example.test", name: "Mentor" },
  ]);
  store.seed("test_applications", [
    { _id: "a1", name: "Bea Rao", email: "bea@example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern", schedule: "full_time" },
    { _id: "a2", name: "Arun Das", email: "arun@example.test", status: "Joined", batch: "Batch 1", program: "Software Engineer Intern", schedule: "part_time" },
    { _id: "a3", name: "Dev Withdrawn", email: "dev@example.test", status: "Withdrawn", batch: "Batch 2" },
    { _id: "a4", name: "Test User", email: "throwaway@example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern" },
    { _id: "a5", name: "Gil Late", email: "gil@example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern" },
    { _id: "t1", name: "Test Person", email: "t1@example.test", status: "Selected", batch: "Batch 2", program: "Software Engineer Intern", test: true },
  ]);
  store.seed("test_interns", [{ _id: "I-a2", applicationId: "a2", status: "Active", batch: "Batch 2" }]);
  store.seed("test_offers", [
    { _id: "O-a1", applicationId: "a1", status: "Accepted", startOn: "2027-01-05", endOn: "2027-02-04", program: "Software Engineer Intern" },
    { _id: "O-a2", applicationId: "a2", status: "Accepted", route: "instant", startOn: "2026-12-20", endOn: "2027-01-19" },
    { _id: "O-a3", applicationId: "a3", status: "Accepted" },
    { _id: "O-a4", applicationId: "a4", status: "Accepted" },
    { _id: "O-a5", applicationId: "a5", status: "Sent", expiresOn: new Date(Date.now() + 2 * DAY).toISOString() },
    { _id: "O-t1", applicationId: "t1", status: "Accepted" },
  ]);
  // A team standup on the company account at 18:00–18:15 every day.
  if (standup) {
    store.seed("test_teams", [{ _id: "T1", status: "Active" }]);
    store.seed("test_attendance_series", [{ _id: "ATS-T1", teamId: "T1", title: "Orbit standup", hostEmail: "host@example.test", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], startTime: "18:00", durationMinutes: 15 }]);
  }
  const zoom = fakeZoom();
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: zoom.client, webhookSecret: null, linkKey: LINK_KEY } });
  const sent: any[] = [];
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });
  return { store, domain, sent, zoom };
}
const send = (domain: any, extra: Record<string, unknown> = {}, actor = admin, requestKey = key()) => domain.execute("batchWelcome.send", { batch: "Batch 2", session: session(), confirm: "Batch 2", ...extra }, actor, requestKey);

test("sending creates the Zoom meeting once; each person is registered for their own link just before their email", async () => {
  const { store, domain, sent, zoom } = seeded();
  const status: any = await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "");
  expect(status.record).toBeNull();
  expect(status.zoom).toEqual({ ready: true, hostEmail: "host@example.test", problem: null });
  expect(status.audience.map((person: any) => person.applicationId)).toEqual(["a2", "a1", "a4"]);
  expect(status.open).toMatchObject({ count: 1 });

  const preview: any = await domain.execute("batchWelcome.preview", { batch: "Batch 2", session: session(), note: "" }, admin, "");
  expect(preview).toMatchObject({ previewFor: { name: "Arun Das" }, clash: null, subject: "Invitation: Batch 2 introduction session | Olentra Technologies" });
  expect(preview.html).toContain("Join the session");
  expect(zoom.calls).toEqual([]);

  await expect(send(domain, { confirm: "Batch 3" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(send(domain, {}, mentor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(send(domain, { batch: "all", confirm: "all" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(zoom.calls).toEqual([]);

  // The test user is left out by unticking.
  const sendKey = key();
  expect(await send(domain, { note: "Keep your ID handy.", leaveOut: ["a4"] }, admin, sendKey)).toMatchObject({ welcomeId: "real:Batch 2", queued: 2, zoomMeetingId: "91000000001" });
  // Replaying the same request returns the first answer: no second meeting, nothing more queued.
  expect(await send(domain, { note: "Keep your ID handy.", leaveOut: ["a4"] }, admin, sendKey)).toMatchObject({ queued: 2 });
  await expect(send(domain)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(zoom.calls).toEqual(["create 91000000001"]);
  expect(zoom.meetings.get("91000000001")).toMatchObject({ host_email: "host@example.test", type: 2, duration: 60, settings: { registration_type: 1, join_before_host: false } });
  const outbox = () => store.collection("test_outbox").rows.filter(row => String(row.payload?.status).startsWith("batch-welcome"));
  expect(outbox().map(row => row.payload.applicationId).sort()).toEqual(["a1", "a2"]);
  expect(store.collection("test_notifications").rows.filter(row => row.title === "Your first Batch 2 session")).toHaveLength(2);

  await domain.processOutbox();
  expect(sent.map(notice => notice.to).sort()).toEqual(["arun@example.test", "bea@example.test"]);
  const bea = sent.find(notice => notice.to === "bea@example.test");
  expect(bea.welcome).toMatchObject({ batch: "Batch 2", minutes: 60, meetingUrl: "https://zoom.example.test/w/91000000001?tk=Bea", note: "Keep your ID handy.", uid: "real:Batch 2", sequence: 0 });
  // The link is kept encrypted, never in plain text.
  const row = store.collection("test_batch_welcome_recipients").rows.find(item => item.applicationId === "a1")!;
  expect(row.joinUrl).not.toContain("zoom.example.test");
  expect(createSecretBox(LINK_KEY).open(row.joinUrl)).toBe("https://zoom.example.test/w/91000000001?tk=Bea");

  const after: any = await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "");
  expect(after.record).toMatchObject({ batch: "Batch 2", recipientCount: 2, sentByName: "Asha Admin", zoomMeetingId: "91000000001", hostEmail: "host@example.test" });
  expect(after.counts).toMatchObject({ total: 2, sent: 2 });
  // The person left out isn't offered as new; they're listed apart.
  expect(after.newcomers).toEqual([]);
  expect(after.leftOut.map((person: any) => person.applicationId)).toEqual(["a4"]);

  expect(await domain.execute("batchWelcome.hostLink", { batch: "Batch 2" }, admin, "")).toEqual({ startUrl: "https://zoom.example.test/s/91000000001?zak=host", zoomMeetingId: "91000000001" });
  await expect(domain.execute("batchWelcome.hostLink", { batch: "Batch 2" }, mentor, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("people who accept later get the same meeting with their own link; unticked people stay left out", async () => {
  const { store, domain, sent } = seeded();
  await send(domain, { leaveOut: ["a4"] });
  await expect(domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, key())).rejects.toThrow(/has it already/);
  await store.db.collection("test_offers").updateOne({ _id: "O-a5" } as any, { $set: { status: "Accepted" } });
  expect(((await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "")) as any).newcomers.map((person: any) => person.applicationId)).toEqual(["a5"]);
  expect(await domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, key())).toMatchObject({ queued: 1 });
  await expect(domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, key())).rejects.toThrow(/has it already/);
  // Ticking someone left out earlier sends to them after all.
  expect(await domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2", applicationIds: ["a4"] }, admin, key())).toMatchObject({ queued: 1 });
  await domain.processOutbox();
  expect(sent.find(notice => notice.to === "gil@example.test").welcome.meetingUrl).toBe("https://zoom.example.test/w/91000000001?tk=Gil");
  const record = store.collection("test_batch_welcomes").rows[0];
  expect(record).toMatchObject({ recipientCount: 4, leftOut: [] });
  expect(record.followUps).toHaveLength(2);
  expect(((await domain.execute("program.batchOverview", {}, admin, "")) as any).welcomes).toEqual({ "Batch 2": record.sentAt });
});

test("a session that overlaps a standup on the company Zoom account can't be sent; nothing is created in Zoom", async () => {
  const { domain, zoom } = seeded({ standup: true });
  const clashing = session({ startsAt: atIst(5, "17:30") });
  const preview: any = await domain.execute("batchWelcome.preview", { batch: "Batch 2", session: clashing }, admin, "");
  expect(preview.clash).toMatch(/Orbit standup/);
  await expect(send(domain, { session: clashing })).rejects.toThrow(/Orbit standup/);
  expect(zoom.calls).toEqual([]);
  expect(await send(domain, { session: session({ startsAt: atIst(5, "19:00") }) })).toMatchObject({ queued: 3 });
});

test("without the company Zoom account set, nothing is sent", async () => {
  const { store, domain, zoom } = seeded();
  await store.db.collection("test_settings").deleteOne({ _id: "standups" } as any);
  expect(((await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "")) as any).zoom).toMatchObject({ ready: false, problem: expect.stringMatching(/company Zoom account/) });
  await expect(send(domain)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(zoom.calls).toEqual([]);
});

test("moving the session moves the Zoom meeting and tells only those who already got the welcome", async () => {
  const { store, domain, sent, zoom } = seeded();
  await send(domain, { leaveOut: ["a4"] });
  // Bea's email has gone out; Arun's is still waiting, so his will simply carry the new time.
  const rows = store.collection("test_outbox").rows;
  rows.find(row => row.payload.applicationId === "a2")!.nextAttemptAt = new Date(Date.now() + DAY);
  await domain.processOutbox();
  expect(sent.map(notice => notice.to)).toEqual(["bea@example.test"]);

  const later = atIst(6, "19:00");
  await expect(domain.execute("batchWelcome.move", { batch: "Batch 2", startsAt: later, minutes: 90, confirm: "nope" }, admin, key())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(await domain.execute("batchWelcome.move", { batch: "Batch 2", startsAt: later, minutes: 90, confirm: "Batch 2" }, admin, key())).toMatchObject({ told: 1, startsAt: later });
  expect(zoom.meetings.get("91000000001")).toMatchObject({ start_time: later.replace(/\.\d{3}Z$/, "Z"), duration: 90 });
  const moved = rows.filter(row => row.payload.status === "batch-welcome-moved");
  expect(moved.map(row => row.payload)).toEqual([expect.objectContaining({ applicationId: "a1", sequence: "1" })]);

  // A second move before the first email went: only the newest is sent.
  const latest = atIst(7, "19:00");
  await domain.execute("batchWelcome.move", { batch: "Batch 2", startsAt: latest, minutes: 60, confirm: "Batch 2" }, admin, key());
  rows.find(row => row.payload.applicationId === "a2")!.nextAttemptAt = new Date();
  await domain.processOutbox();
  const beaMoves = sent.filter(notice => notice.status === "batch-welcome-moved");
  expect(beaMoves).toHaveLength(1);
  expect(beaMoves[0].welcome).toMatchObject({ startsAt: latest, sequence: 2, meetingUrl: "https://zoom.example.test/w/91000000001?tk=Bea" });
  expect(sent.find(notice => notice.to === "arun@example.test").welcome).toMatchObject({ startsAt: latest, minutes: 60, sequence: 2 });
  expect(store.collection("test_batch_welcomes").rows[0].moves).toHaveLength(2);
  expect(store.collection("test_staff_audit").rows.filter(row => row.action === "program.batchWelcomeMoved")).toHaveLength(2);
});

test("someone who withdraws before their email goes out doesn't get it, and isn't registered in Zoom", async () => {
  const { store, domain, sent, zoom } = seeded();
  await send(domain, { leaveOut: ["a4"] });
  await store.db.collection("test_applications").updateOne({ _id: "a1" } as any, { $set: { status: "Withdrawn" } });
  await domain.processOutbox();
  expect(sent.map(notice => notice.to)).toEqual(["arun@example.test"]);
  expect(zoom.calls).not.toContain("register bea@example.test");
  const status: any = await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "");
  expect(status.recipients.find((row: any) => row.applicationId === "a1")).toMatchObject({ stillInAudience: false, delivery: { status: "skipped" } });
});

test("when Zoom can't register someone yet, their email waits and is tried again", async () => {
  const { store, domain, sent, zoom } = seeded();
  await send(domain, { leaveOut: ["a4"] });
  zoom.failNext(true);
  await domain.processOutbox();
  expect(sent).toEqual([]);
  const waiting = store.collection("test_outbox").rows.filter(row => row.payload.status === "batch-welcome");
  expect(waiting.every(row => row.status === "pending" && row.attempts === 1 && /429/.test(row.lastError))).toBe(true);
  zoom.failNext(false);
  for (const row of waiting) row.nextAttemptAt = new Date();
  await domain.processOutbox();
  expect(sent).toHaveLength(2);
});

test("Test mode sends to test accounts only and never locks the real batch", async () => {
  const { store, domain } = seeded();
  expect(await send(domain, { testMode: true })).toMatchObject({ welcomeId: "test:Batch 2", queued: 1 });
  expect(store.collection("test_outbox").rows.map(row => row.payload.applicationId)).toEqual(["t1"]);
  expect(((await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "")) as any).record).toBeNull();
  // The test session holds the company account at that time, so the real one goes at another.
  await expect(send(domain)).rejects.toThrow(/overlaps Batch 2's session/);
  expect(await send(domain, { session: session({ startsAt: atIst(6, "18:00") }) })).toMatchObject({ welcomeId: "real:Batch 2", queued: 3 });
});

test("a test email goes to the admin with a sample link, isn't anyone's delivery, and can't be repeated straight away", async () => {
  const { store, domain, sent, zoom } = seeded();
  expect(await domain.execute("batchWelcome.test", { batch: "Batch 2", session: session(), note: "" }, admin, key())).toEqual({ to: "admin@example.test" });
  await expect(domain.execute("batchWelcome.test", { batch: "Batch 2", session: session(), note: "" }, admin, key())).rejects.toThrow(/30 seconds/);
  await domain.processOutbox();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ to: "admin@example.test", name: "Asha Admin", welcome: { test: { to: "admin@example.test" }, meetingUrl: "https://zoom.us/j/your-personal-link" } });
  expect(zoom.calls).toEqual([]);
  expect(((await domain.execute("batchWelcome.status", { batch: "Batch 2" }, admin, "")) as any).record).toBeNull();
  expect(store.collection("test_email_log").rows.every(row => row.applicationId === "")).toBe(true);
});
