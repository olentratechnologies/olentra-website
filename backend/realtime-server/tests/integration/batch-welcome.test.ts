import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain } from "./domain";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for isolated internship integration tests.");
const prefix = `test_welcome_${randomUUID().replaceAll("-", "")}_`, req = () => randomUUID();
let connection: any, domain: any;
const admin: any = { id: "welcome-admin", role: "company", staffRole: "admin", name: "Admin", email: "welcome-admin@example.test", applicationId: null, sessionVersion: 1 };
const session = () => ({ title: "Batch 2 introduction session", startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), minutes: 60 });
/** The company Zoom account, in memory: what was created and deleted. */
const created: string[] = [], deleted: string[] = [];
let nextMeeting = 92000000001;
const zoomClient: any = {
  createMeeting: async () => { const id = nextMeeting++; created.push(String(id)); return { id }; },
  deleteMeeting: async (id: string) => { deleted.push(String(id)); },
  addRegistrant: async (id: string, person: any) => ({ registrant_id: `R-${person.email}`, join_url: `https://zoom.example.test/w/${id}?tk=${person.first_name}` }),
};
const send = (extra: Record<string, unknown> = {}) => domain.execute("batchWelcome.send", { batch: "Batch 2", session: session(), confirm: "Batch 2", ...extra }, admin, req());

async function accepted(applicationId: string, batch: string, extra: Record<string, unknown> = {}) {
  await domain.collection("applications").insertOne({ _id: applicationId, name: applicationId, email: `${applicationId.toLowerCase()}@example.test`, status: "Selected", batch, programId: "software-engineer", program: "Software Engineer Intern", schedule: "full_time", version: 1, history: [], ...extra });
  await domain.collection("offers").insertOne({ _id: `OFFER-${applicationId}`, applicationId, status: "Accepted", startOn: "2030-01-20", endOn: "2030-02-19" });
}

beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix, zoom: { client: zoomClient, webhookSecret: null, linkKey: Buffer.alloc(32, 9) } });
  await domain.initialize();
  await domain.collection("accounts").insertOne({ _id: admin.id, ...admin });
  await domain.collection("settings").insertOne({ _id: "standups", hostEmail: "host@example.test" });
  await accepted("OL-WELCOME-1", "Batch 2");
  await accepted("OL-WELCOME-2", "Batch 2");
  await accepted("OL-WELCOME-3", "Batch 3");
  await accepted("OL-WELCOME-T", "Batch 2", { test: true });
}, 30000);
afterAll(async () => {
  if (!connection) return;
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 30000);

test("two sends at once: exactly one goes out, the other's Zoom meeting is deleted, and the batch is locked", async () => {
  const results = await Promise.allSettled([send(), send()]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
  expect(await domain.collection("outbox").countDocuments({ "payload.status": "batch-welcome", "payload.welcomeId": "real:Batch 2" })).toBe(2);
  expect(await domain.collection("batch_welcome_recipients").countDocuments({ welcomeId: "real:Batch 2" })).toBe(2);
  await expect(send()).rejects.toMatchObject({ code: "CONFLICT" });
  // Both made a meeting before one of them won; the loser's was deleted again.
  const kept = (await domain.collection("batch_welcomes").findOne({ _id: "real:Batch 2" })).meeting.id;
  expect(created.filter(id => !deleted.includes(id))).toEqual([kept]);
}, 30000);

test("a replayed request queues nothing new; newcomers get it once; Test mode is separate", async () => {
  await accepted("OL-WELCOME-4", "Batch 2");
  const key = req();
  const first = await domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, key);
  expect(first).toMatchObject({ queued: 1 });
  expect(await domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, key)).toEqual(first);
  await expect(domain.execute("batchWelcome.sendNewcomers", { batch: "Batch 2", confirm: "Batch 2" }, admin, req())).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(await domain.collection("batch_welcome_recipients").countDocuments({ welcomeId: "real:Batch 2" })).toBe(3);
  expect(await domain.collection("batch_welcomes").findOne({ _id: "real:Batch 2" })).toMatchObject({ recipientCount: 3 });

  // The test session takes another time: the company account runs one meeting at a time.
  expect(await send({ testMode: true, session: { ...session(), startsAt: new Date(Date.now() + 4 * 86_400_000).toISOString() } })).toMatchObject({ welcomeId: "test:Batch 2", queued: 1 });
  const status = await domain.execute("batchWelcome.status", { batch: "Batch 3" }, admin, "");
  expect(status.record).toBeNull();
  expect(status.audience.map((person: any) => person.applicationId)).toEqual(["OL-WELCOME-3"]);
}, 30000);
