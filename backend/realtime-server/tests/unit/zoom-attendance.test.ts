import { expect, test } from "bun:test";
import { createSecretBox, readSecretKey } from "../../src/shared/secret-box";
import { createZoomClient, encodeMeetingUuid, readZoomConfig, type ZoomConfig } from "../../src/modules/zoom/zoom-client";
import { urlValidationReply, verifyZoomRequest, webhookDedupeKey, zoomSignature } from "../../src/modules/zoom/zoom-webhook";
import { createZoomWebhookRoutes } from "../../src/interfaces/http/zoom-webhook.routes";
import { meetingReadiness, registrantName, validateSeries } from "../../src/modules/attendance/attendance-setup";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const KEY = Buffer.alloc(32, 7);
const SECRET = "test-webhook-secret";
const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
let seq = 0;
const key = () => `attendance-key-${String(++seq).padStart(6, "0")}`;

test("join links are encrypted at rest and tampering is detected", () => {
  const box = createSecretBox(KEY);
  const sealed = box.seal("https://zoom.us/w/123?tk=secret");
  expect(sealed.startsWith("v1:")).toBe(true);
  expect(sealed).not.toContain("zoom.us");
  expect(box.open(sealed)).toBe("https://zoom.us/w/123?tk=secret");
  const bytes = Buffer.from(sealed.slice(3), "base64"); bytes[bytes.length - 1] ^= 1;
  expect(() => box.open(`v1:${bytes.toString("base64")}`)).toThrow();
  expect(readSecretKey(KEY.toString("base64"))?.length).toBe(32);
  expect(readSecretKey(KEY.toString("hex"))?.length).toBe(32);
  expect(readSecretKey("short")).toBeNull();
});

test("Zoom stays off unless enabled with credentials", () => {
  expect(readZoomConfig({ ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "b", ZOOM_CLIENT_SECRET: "c" } as any)).toBeNull();
  expect(readZoomConfig({ ZOOM_ENABLED: "on", ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "b" } as any)).toBeNull();
  expect(readZoomConfig({ ZOOM_ENABLED: "on", ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "b", ZOOM_CLIENT_SECRET: "c", ZOOM_WEBHOOK_SECRET_TOKEN: "w", ATTENDANCE_LINK_KEY: KEY.toString("base64") } as any)).toMatchObject({ accountId: "a", webhookSecret: "w", apiUrl: "https://api.zoom.us/v2" });
});

test("webhook signatures: valid, tampered, stale and missing", () => {
  const now = 1_764_000_000_000, ts = String(now), body = JSON.stringify({ event: "meeting.started", payload: { object: { id: 1 } } });
  const signature = zoomSignature(SECRET, ts, body);
  expect(verifyZoomRequest({ secret: SECRET, timestamp: ts, signature, rawBody: body, now })).toEqual({ ok: true });
  expect(verifyZoomRequest({ secret: SECRET, timestamp: String(now / 1000), signature: zoomSignature(SECRET, String(now / 1000), body), rawBody: body, now })).toEqual({ ok: true });
  expect(verifyZoomRequest({ secret: SECRET, timestamp: ts, signature, rawBody: `${body} `, now })).toEqual({ ok: false, reason: "signature" });
  expect(verifyZoomRequest({ secret: "other", timestamp: ts, signature, rawBody: body, now })).toEqual({ ok: false, reason: "signature" });
  expect(verifyZoomRequest({ secret: SECRET, timestamp: ts, signature, rawBody: body, now: now + 6 * 60_000 })).toEqual({ ok: false, reason: "stale" });
  expect(verifyZoomRequest({ secret: SECRET, timestamp: null, signature, rawBody: body, now })).toEqual({ ok: false, reason: "missing" });
  // The validation reply can't be abused to sign arbitrary text such as a forged signature base.
  expect(urlValidationReply(SECRET, "qgg8vlvZRS6UYooatFL8Aw")).toMatchObject({ plainToken: "qgg8vlvZRS6UYooatFL8Aw" });
  expect(urlValidationReply(SECRET, `v0:${ts}:${body}`)).toBeNull();
  expect(webhookDedupeKey("meeting.started", 1, { a: 1 })).toBe(webhookDedupeKey("meeting.started", 1, { a: 1 }));
  expect(webhookDedupeKey("meeting.started", 1, { a: 1 })).not.toBe(webhookDedupeKey("meeting.started", 2, { a: 1 }));
});

test("the webhook route answers validation, stores signed events and rejects unsigned ones", async () => {
  const stored: any[] = [];
  const sendJson = (body: unknown, _origin: string | null, status = 200) => new Response(JSON.stringify(body), { status });
  const routes = createZoomWebhookRoutes({ secret: SECRET, ingest: async event => { stored.push(event); }, sendJson });
  const post = (payload: unknown, sign = true) => {
    const body = JSON.stringify(payload), ts = String(Date.now());
    return routes.receive(new Request("https://ws.example.test/integrations/zoom/webhook", { method: "POST", body, headers: { "content-type": "application/json", ...(sign ? { "x-zm-request-timestamp": ts, "x-zm-signature": zoomSignature(SECRET, ts, body) } : {}) } }));
  };
  const validation = await post({ event: "endpoint.url_validation", payload: { plainToken: "abcDEF123456" } });
  expect(validation.status).toBe(200);
  expect(await validation.json()).toEqual(urlValidationReply(SECRET, "abcDEF123456")!);
  expect((await post({ event: "meeting.participant_joined", payload: {} }, false)).status).toBe(401);
  expect(stored).toHaveLength(0);
  expect((await post({ event: "meeting.participant_joined", event_ts: 5, payload: { object: { id: 1 } } })).status).toBe(204);
  expect(stored).toEqual([{ event: "meeting.participant_joined", eventTs: 5, payload: { object: { id: 1 } } }]);
  const off = createZoomWebhookRoutes({ secret: null, ingest: async () => {}, sendJson });
  await expect(off.receive(new Request("https://x.test", { method: "POST", body: "{}" }))).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});

test("the Zoom client caches one token, refreshes on 401, retries 429 and pages", async () => {
  const config: ZoomConfig = { accountId: "acc", clientId: "id", clientSecret: "secret", webhookSecret: null, linkKey: null, apiUrl: "https://api.zoom.test/v2", oauthUrl: "https://zoom.test/oauth/token" };
  const calls: string[] = [];
  let tokens = 0, failNext401 = false, rateLimitOnce = true;
  const fetcher = async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (url.startsWith(config.oauthUrl)) {
      expect(String((init.headers as any).Authorization)).toBe(`Basic ${Buffer.from("id:secret").toString("base64")}`);
      tokens++;
      return Response.json({ access_token: `token-${tokens}`, expires_in: 3600 });
    }
    if (failNext401) { failNext401 = false; return new Response("{}", { status: 401 }); }
    if (url.includes("/registrants") && rateLimitOnce) { rateLimitOnce = false; return new Response("{}", { status: 429, headers: { "retry-after": "1" } }); }
    if (url.includes("/registrants")) return Response.json(url.includes("next_page_token=p2") ? { registrants: [{ id: "r2", email: "b@x.test" }] } : { registrants: [{ id: "r1", email: "a@x.test" }], next_page_token: "p2" });
    return Response.json({ id: 123, type: 8, settings: { approval_type: 0, registration_type: 1 } });
  };
  const sleeps: number[] = [];
  const client = createZoomClient(config, { fetcher, sleep: async ms => { sleeps.push(ms); } });
  await Promise.all([client.getMeeting("123"), client.getMeeting("123")]);
  expect(tokens).toBe(1);
  failNext401 = true;
  await client.getMeeting("123");
  expect(tokens).toBe(2);
  expect((await client.listRegistrants("123")).map(row => row.id)).toEqual(["r1", "r2"]);
  expect(sleeps).toEqual([1000]);
  expect(encodeMeetingUuid("abc==")).toBe("abc%3D%3D");
  expect(encodeMeetingUuid("/ajXp112QmuoKj4854875==")).toBe(encodeURIComponent(encodeURIComponent("/ajXp112QmuoKj4854875==")));
  expect(encodeMeetingUuid("ab//c")).toBe(encodeURIComponent(encodeURIComponent("ab//c")));
});

test("meeting series validation and Zoom readiness", () => {
  expect(validateSeries({ title: "Daily stand-up", zoomMeetingId: "812 3456 7890", startTime: "10:00", durationMinutes: 30, days: ["mon", "fri", "x"], eligibility: { batches: ["Batch 1"], schedules: ["full_time", "part_time"] } }))
    .toMatchObject({ zoomMeetingId: "81234567890", days: ["mon", "fri"], eligibility: { batches: ["Batch 1"], schedules: [] }, policy: { graceMinutes: 5, minPercent: 80, minMinutes: 0, required: true }, timezone: "Asia/Kolkata" });
  expect(() => validateSeries({ title: "x", zoomMeetingId: "12", startTime: "10:00", durationMinutes: 30, days: ["mon"] })).toThrow("meeting ID");
  expect(() => validateSeries({ title: "x", zoomMeetingId: "812345678", startTime: "25:00", durationMinutes: 30, days: ["mon"] })).toThrow("HH:MM");
  expect(meetingReadiness({ id: 1, type: 8, settings: { approval_type: 0, registration_type: 3 } })).toEqual({ ready: true, fixable: false, issues: [] });
  // "Register once, attend all" can't give each intern their own dates.
  expect(meetingReadiness({ id: 1, type: 8, settings: { approval_type: 0, registration_type: 1 } })).toMatchObject({ ready: false, fixable: true });
  expect(meetingReadiness({ id: 1, type: 8, settings: { approval_type: 2 } })).toMatchObject({ ready: false, fixable: true });
  expect(meetingReadiness({ id: 1, type: 3, settings: { approval_type: 0 } }).issues[0]).toContain("no fixed time");
});

/** A fake Zoom: registrants by email, a meeting, and participant events posted to the domain. */
function setup() {
  const store = createMemoryDb();
  const app = (id: string, status: string, schedule = "full_time", batch = "Batch 1") => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status, schedule, batch, version: 1 });
  store.seed("test_applications", [app("ana", "Selected"), app("ben", "Joined", "part_time"), app("cy", "Joined"), app("gone", "Withdrawn"), app("old", "Joined"), app("b2", "Selected", "full_time", "Batch 2")]);
  store.seed("test_offers", ["ana", "gone", "b2"].map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted" })));
  store.seed("test_interns", [{ _id: "I-ben", applicationId: "ben", status: "Active" }, { _id: "I-cy", applicationId: "cy", status: "Active", batch: "Batch 1" }, { _id: "I-old", applicationId: "old", status: "Completed" }]);
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const registrants = new Map<string, { id: string; email: string; join_url: string }>([["cy@x.test", { id: "R-cy", email: "cy@x.test", join_url: "https://zoom.us/w/1?tk=cy" }]]);
  const zoomCalls: string[] = [];
  let failFor = "";
  // Ten upcoming daily occurrences at 10:00 IST, starting tomorrow.
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const occurrences = Array.from({ length: 10 }, (_, index) => ({ occurrence_id: String(1_900_000_000_000 + index), start_time: `${day(index + 1)}T04:30:00Z`, duration: 30, status: "available" }));
  const meeting: any = { id: 81234567890, type: 8, topic: "Stand-up", settings: { approval_type: 0, registration_type: 3 }, occurrences };
  const fake: any = {
    getMeeting: async () => structuredClone(meeting),
    updateMeeting: async (_id: string, patch: any) => { zoomCalls.push(`update ${JSON.stringify(patch)}`); },
    listRegistrants: async () => { zoomCalls.push("list"); return [...registrants.values()]; },
    deleteRegistrant: async (_id: string, registrantId: string) => {
      zoomCalls.push(`delete ${registrantId}`);
      for (const [email, row] of registrants) if (row.id === registrantId) registrants.delete(email);
    },
    addRegistrant: async (_id: string, person: any, occurrenceIds?: string[]) => {
      zoomCalls.push(`add ${person.email}${occurrenceIds ? ` x${occurrenceIds.length}` : ""}`);
      if (person.email === failFor) { const { ZoomError } = await import("../../src/modules/zoom/zoom-client"); throw new ZoomError("Registering for the Zoom meeting failed (400: Invalid email).", 400); }
      const row = { id: `R-${person.email.split("@")[0]}`, email: person.email, join_url: `https://zoom.us/w/1?tk=${person.email}` };
      registrants.set(person.email, row);
      return { registrant_id: row.id, join_url: row.join_url };
    },
  };
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: fake, webhookSecret: SECRET, linkKey: KEY } });
  const createSeries = (input: Record<string, unknown> = {}) => domain.execute("attendance.series.save", { title: "Daily stand-up", zoomMeetingId: "81234567890", startTime: "10:00", durationMinutes: 30, days: ["mon", "tue", "wed", "thu", "fri"], eligibility: { batches: ["Batch 1"] }, ...input }, admin, key());
  return { store, domain, zoomCalls, createSeries, meeting, occurrences, setFail: (email: string) => { failFor = email; } };
}

test("registration: eligible interns only, replaces stray Zoom registrations, encrypted links, idempotent", async () => {
  const { store, domain, zoomCalls, createSeries, setFail } = setup();
  const series = await createSeries();
  setFail("ben@x.test");
  const first = await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key());
  // ana (accepted), ben (joined, fails), cy (registered in Zoom by hand: replaced so their dates are right).
  // Not withdrawn, completed or Batch 2. No offer dates here, so every upcoming meeting.
  expect(first).toMatchObject({ registered: 2, failed: 1, alreadyRegistered: 0 });
  expect(zoomCalls.filter(call => call.startsWith("add")).sort()).toEqual(["add ana@x.test x10", "add ben@x.test x10", "add cy@x.test x10"]);
  expect(zoomCalls).toContain("delete R-cy");
  const rows = store.collection("test_attendance_registrations").rows;
  const ana = rows.find(row => row.applicationId === "ana")!;
  expect(ana).toMatchObject({ status: "Registered", registrantId: "R-ana", email: "ana@x.test" });
  expect(ana.joinUrl.startsWith("v1:")).toBe(true);
  expect(createSecretBox(KEY).open(ana.joinUrl)).toBe("https://zoom.us/w/1?tk=ana@x.test");
  const ben = rows.find(row => row.applicationId === "ben")!;
  expect(ben.status).toBe("Failed");
  expect(String(ben.lastError)).toContain("Invalid email");

  // Running again only retries the failed one; it stops after two tries a day (Zoom allows three).
  setFail("");
  expect(await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key())).toMatchObject({ registered: 1, alreadyRegistered: 2 });
  setFail("ben@x.test");
  const listing = await domain.execute("attendance.registrations", { id: series.id }, admin, "");
  expect(listing.items.map((item: any) => [item.applicationId, item.status])).toEqual([["ana", "Registered"], ["ben", "Registered"], ["cy", "Registered"]]);
  expect(JSON.stringify(listing)).not.toContain("tk=");

  // A different Zoom email (admin-approved, with a reason) needs re-registering, which only happens
  // when an admin asks for that intern: it emails them a new link and the old one stops working.
  await expect(domain.execute("attendance.registration.setEmail", { id: series.id, applicationId: "ana", email: "ana.personal@gmail.com" }, admin, key())).rejects.toThrow("reason");
  await domain.execute("attendance.registration.setEmail", { id: series.id, applicationId: "ana", email: "Ana.Personal@gmail.com", reason: "Uses her personal Zoom" }, admin, key());
  expect((await domain.execute("attendance.registrations", { id: series.id }, admin, "")).items.find((item: any) => item.applicationId === "ana")).toMatchObject({ status: "Needs re-registration", zoomEmail: "ana.personal@gmail.com" });
  setFail("");
  expect(await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key())).toMatchObject({ registered: 0, needsUpdate: 1 });
  await expect(domain.execute("attendance.registrations.sync", { id: series.id, update: true }, admin, key())).rejects.toThrow("Choose which interns");
  expect(await domain.execute("attendance.registrations.sync", { id: series.id, applicationIds: ["ana"], update: true }, admin, key())).toMatchObject({ updated: 1 });
  expect(zoomCalls).toContain("delete R-ana");
  expect(rows.find(row => row.applicationId === "ana")).toMatchObject({ email: "ana.personal@gmail.com", registrantId: "R-ana.personal" });
  expect(store.collection("test_staff_audit").rows.map(row => row.action)).toEqual(expect.arrayContaining(["attendance.seriesCreated", "attendance.registrationsSynced", "attendance.zoomEmailChanged"]));
});

test("a person is tried at most twice a day", async () => {
  const { domain, createSeries, setFail, zoomCalls } = setup();
  const series = await createSeries({ eligibility: { batches: ["Batch 2"] } });
  setFail("b2@x.test");
  await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key());
  await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key());
  expect(await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key())).toMatchObject({ waiting: 1, failed: 0 });
  expect(zoomCalls.filter(call => call.startsWith("add b2@x.test"))).toHaveLength(2);
  // An admin naming the intern may use Zoom's third try of the day, and no more.
  expect(await domain.execute("attendance.registrations.sync", { id: series.id, applicationIds: ["b2"], update: true }, admin, key())).toMatchObject({ failed: 1 });
  expect(await domain.execute("attendance.registrations.sync", { id: series.id, applicationIds: ["b2"], update: true }, admin, key())).toMatchObject({ waiting: 1 });
  expect(zoomCalls.filter(call => call.startsWith("add b2@x.test"))).toHaveLength(3);
});

test("checking the Zoom meeting and turning registration on", async () => {
  const { domain, zoomCalls, createSeries, meeting: meetingOf } = setup();
  const series = await createSeries();
  meetingOf.settings = { approval_type: 2 };
  expect(await domain.execute("attendance.series.check", { id: series.id }, admin, "")).toMatchObject({ topic: "Stand-up", ready: false, fixable: true });
  // Registering is refused until the meeting lets each intern have their own dates.
  await expect(domain.execute("attendance.registrations.sync", { id: series.id }, admin, key())).rejects.toThrow("isn't ready");
  expect(await domain.execute("attendance.series.enableRegistration", { id: series.id }, admin, key())).toEqual({ enabled: true, registrationsRemoved: 0 });
  expect(zoomCalls).toContain(`update ${JSON.stringify({ settings: { approval_type: 0, registration_type: 3 } })}`);
});

test("the identity check maps participant events by registrant ID, then registered email, and keeps the rest", async () => {
  const { domain, createSeries } = setup();
  const series = await createSeries();
  await domain.execute("attendance.registrations.sync", { id: series.id }, admin, key());
  const participant = (fields: Record<string, unknown>, event = "meeting.participant_joined") => ({ event, eventTs: Date.now() + Math.random(), payload: { object: { id: "81234567890", uuid: "abcdef==XYZ123", participant: { user_name: "Someone", join_time: new Date().toISOString(), ...fields } } } });
  await domain.ingestZoomEvent(participant({ registrant_id: "R-ana", user_name: "Ana" }));
  await domain.ingestZoomEvent(participant({ email: "CY@x.test", user_name: "Cy on phone" }));
  await domain.ingestZoomEvent(participant({ user_name: "Guest" }));
  const duplicate = participant({ registrant_id: "R-ana" });
  expect(await domain.ingestZoomEvent(duplicate)).toEqual({ stored: true });
  expect(await domain.ingestZoomEvent(duplicate)).toEqual({ stored: false, duplicate: true });
  const check = await domain.execute("attendance.identity", { id: series.id }, admin, "");
  expect(check.summary).toMatchObject({ joins: 4, byRegistrant: 2, byEmail: 1, unmatched: 1, withRegistrantId: 2, withEmail: 1 });
  const cy = check.items.find((item: any) => item.userName === "Cy on phone");
  expect(cy).toMatchObject({ email: "CY***@x.test", match: { applicationId: "cy", by: "registered email" } });
  expect(check.items.find((item: any) => item.userName === "Guest").match).toBeNull();
  const setup1 = await domain.execute("attendance.setup", {}, admin, "");
  expect(setup1).toMatchObject({ connection: { zoom: true, webhook: true, linkKey: true }, events: { total: 4 } });
  expect(setup1.series[0]).toMatchObject({ eligibleCount: 3, registeredCount: 3 });
});

test("only admins manage attendance", async () => {
  const { domain } = setup();
  const intern = { id: "U-ana", role: "intern", name: "Ana", email: "ana@x.test", applicationId: "ana", sessionVersion: 1 } as any;
  await expect(domain.execute("attendance.setup", {}, intern, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
  const mentor: Principal = { ...admin, id: "mentor", staffRole: "mentor", permissions: ["applications.read"] };
  await expect(domain.execute("attendance.setup", {}, mentor, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("without Zoom configured, registration explains what to set", async () => {
  const store = createMemoryDb();
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: null, webhookSecret: null, linkKey: null } });
  const series = await domain.execute("attendance.series.save", { title: "Stand-up", zoomMeetingId: "812345678", startTime: "10:00", durationMinutes: 30, days: ["mon"] }, admin, key());
  await expect(domain.execute("attendance.registrations.sync", { id: series.id }, admin, key())).rejects.toThrow("ZOOM_ENABLED");
  expect((await domain.execute("attendance.setup", {}, admin, "")).connection).toEqual({ zoom: false, webhook: false, linkKey: false });
});

test("registrant names always have a last name (Zoom can require one)", () => {
  expect(registrantName("Ana Maria  Rao")).toEqual({ first_name: "Ana", last_name: "Maria Rao" });
  expect(registrantName("Sebastian")).toEqual({ first_name: "Sebastian", last_name: "Intern" });
  expect(registrantName("  ")).toEqual({ first_name: "Intern", last_name: "Intern" });
});
