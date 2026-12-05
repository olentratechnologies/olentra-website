import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { connectInternDatabase, createInternshipDomain } from "./domain";
import { createInternshipServer } from "./server";
import { internshipTestMongoUri } from "./config";
import { digest } from "../../src/shared/ids";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for isolated integration tests.");
const prefix = `test_public_assignments_${randomUUID().replaceAll("-", "")}_`;
const origin = "http://localhost:3000";
const key = () => randomUUID().replaceAll("-", "");
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
let instance: Awaited<ReturnType<typeof createInternshipServer>>;
let base: string;
/** Assignment emails, as the mailer received them (the button link carries the token). */
const assignmentEmails: { to: string; status: string; portalUrl: string }[] = [];

beforeAll(async () => {
  connection = await connectInternDatabase(uri);
  domain = createInternshipDomain({ ...connection, prefix });
  instance = await createInternshipServer({ domain, secret: "public-assignments-test-secret-at-least-32-bytes", port: 0, allowedOrigins: [origin], siteOrigin: origin,
    mailer: {
      async sendApplicationConfirmation() { return { ok: true, delivered: true }; },
      async sendApplicantStatus(options: any) { if (String(options.status).startsWith("public-assignment-")) assignmentEmails.push({ to: options.to, status: options.status, portalUrl: options.portalUrl }); return { ok: true, delivered: true }; },
    } as any });
  base = `http://127.0.0.1:${instance.server.port}`;
  await domain.collection("programs").updateOne({ _id: "software-engineer" }, { $set: { enabled: true, fee: 0, stipend: 0 } });
  await domain.collection("settings").updateOne({ _id: "program" }, { $set: { programEnabled: true, compensationMode: "both", applicationAlerts: false } });
  domain.invalidatePublicData();
}, 30000);

afterAll(async () => {
  await instance?.stop();
  if (connection) {
    for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
    await connection.client.close();
  }
}, 30000);

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", origin, ...headers }, body: JSON.stringify(body) });

test("applying emails a personal link; the page opens it and takes the hand-in over HTTP", async () => {
  // Seeded at start-up: the Software Engineer assignment, sent automatically.
  expect(await domain.collection("public_assignments").findOne({ _id: "PA-software-engineer" })).toMatchObject({ autoSend: true, programIds: ["software-engineer"] });
  const resume = { _id: `resume-${key()}`, kind: "resume", status: "ready", accessTokenHash: digest("resume-token") };
  await domain.collection("files").insertOne(resume);
  const email = `pa-${key().slice(0, 8)}@example.test`;
  const applied = await post("/intern/applications", { name: "Pat Applicant", email, programId: "software-engineer", schedule: "part_time", linkedin: "https://www.linkedin.com/in/pat", resumeAttachmentId: resume._id, resumeAccessToken: "resume-token" }, { "idempotency-key": key() });
  expect(applied.status).toBe(200);
  const { data: { applicationId } } = await applied.json() as any;
  expect(await domain.collection("applicant_assignments").findOne({ applicationId })).toMatchObject({ assignmentId: "PA-software-engineer", sentBy: "auto" });

  for (let i = 0; i < 5 && !assignmentEmails.some(item => item.to === email); i++) await domain.processOutbox();
  const sent = assignmentEmails.find(item => item.to === email && item.status === "public-assignment-sent")!;
  expect(sent.portalUrl).toStartWith(`${origin}/careers/intern/assignment?token=`);
  const token = new URL(sent.portalUrl).searchParams.get("token")!;

  const opened = await post("/intern/assignments/view", { token });
  expect(opened.status).toBe(200);
  const page = (await opened.json() as any).data;
  expect(page).toMatchObject({ phase: "open", firstName: "Pat", canHandIn: true });
  expect(page.brief).toContain("Bun with Elysia");

  // Handing in needs an idempotency key, so a retried request never hands in twice.
  const refused = await post("/intern/assignments/submit", { token, repoUrl: "https://github.com/pat/site", liveUrl: "https://pat.vercel.app" });
  expect(refused.status).toBe(400);
  const handedIn = await post("/intern/assignments/submit", { token, repoUrl: "https://github.com/pat/site", liveUrl: "https://pat.vercel.app" }, { "idempotency-key": key() });
  expect(handedIn.status).toBe(200);
  expect((await handedIn.json() as any).data).toMatchObject({ phase: "open", submission: { values: { repoUrl: "https://github.com/pat/site" }, late: false, version: 1 } });
  expect(await domain.collection("applicant_assignments").findOne({ applicationId })).toMatchObject({ submission: { repoUrl: "https://github.com/pat/site", version: 1 } });

  const unknown = await post("/intern/assignments/view", { token: "z".repeat(43) });
  expect(unknown.status).toBe(404);
}, 30000);
