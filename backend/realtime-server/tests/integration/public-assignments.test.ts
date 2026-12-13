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
  // The hand-in is queued for its AI score in the same transaction.
  const copy = await domain.collection("applicant_assignments").findOne({ applicationId });
  expect(copy).toMatchObject({ aiReviewStatus: "pending" });
  expect(await domain.collection("assignment_ai_reviews").findOne({ _id: copy!._id })).toMatchObject({ status: "queued", version: 1, assignmentId: "PA-software-engineer", applicationId });

  const unknown = await post("/intern/assignments/view", { token: "z".repeat(43) });
  expect(unknown.status).toBe(404);
}, 30000);

test("the AI scores hand-ins in the background: results, stale-result fencing, copy check, backfill and permissions", async () => {
  const admin = { id: "pa-ai-admin", role: "company", staffRole: "admin", name: "Admin", email: "pa-ai-admin@example.test", applicationId: null, sessionVersion: 1 } as any;
  const viewer = { id: "pa-ai-viewer", role: "company", staffRole: "recruiter", name: "Viewer", email: "pa-ai-viewer@example.test", applicationId: null, sessionVersion: 1, permissions: ["applications.read"] } as any;
  await domain.collection("accounts").insertMany([{ _id: admin.id, ...admin }, { _id: viewer.id, ...viewer }] as any);
  const criteria = [{ id: "experience", label: "3D" }, { id: "code", label: "Code" }];
  const deliverables = [{ id: "repoUrl", label: "Repo", type: "github" }, { id: "liveUrl", label: "Site", type: "website" }];
  const ids = ["one", "two", "three"].map(name => `PAS-ai-${name}-${key().slice(0, 6)}`);
  await domain.collection("applications").insertMany(ids.map((id, n) => ({ _id: `OL-${id}`, name: `Applicant ${n}`, email: `${id.toLowerCase()}@example.test`, status: "Applied", programId: "software-engineer", program: "Software Engineer Intern" })) as any);
  await domain.collection("applicant_assignments").insertMany(ids.map((id, n) => ({ _id: id, assignmentId: "PA-ai-test", applicationId: `OL-${id}`, title: "3D site", brief: "Build it", criteria, deliverables, ...(n < 2 ? { submission: { repoUrl: `https://github.com/a/r${n}`, liveUrl: "https://a.example.com", submittedAt: new Date().toISOString(), version: 1, late: false } } : {}) })) as any);
  const shared = Array.from({ length: 10 }, (_, n) => `hash-${n}`);
  const outcome = (score: number, fingerprints: string[]) => ({ status: "done" as const, readiness: score >= 8 ? "Enterprise-ready" as const : "Ready with mentoring" as const, score, reason: "", result: { dimensions: {}, criteria: { experience: { score: 8, reason: "" }, code: { score: 6, reason: "" } }, score, summary: "ok", strengths: [], concerns: [], confidence: 0.9 } as any, suggestions: { experience: 4, code: 3 }, facts: { repo: { ok: true }, site: null, video: false, notChecked: [] }, fingerprints, model: "m", promptVersion: "v" });
  const seen: string[] = [];
  const analyze = async (context: any) => { seen.push(String(context.submission.repoUrl)); return outcome(context.submission.repoUrl.endsWith("r0") ? 8.2 : 7, shared); };

  // Only hand-ins are queued; the one with nothing handed in is skipped. Viewers can read but not re-score or score all.
  await expect(domain.execute("publicAssignment.aiRerun", { ids }, viewer, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.execute("publicAssignment.aiBackfill", {}, viewer, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await domain.execute("publicAssignment.aiRerun", { ids }, admin, key())).toEqual({ queued: 2, skipped: 1 });
  expect(await domain.execute("publicAssignment.aiReview", { id: ids[0] }, viewer, "")).toMatchObject({ status: "pending" });

  // The worker scores both; the second shares all its code with the first and is flagged.
  await domain.assignmentAi.process({ analyze }, 5);
  expect(seen.filter(url => url.startsWith("https://github.com/a/")).sort()).toEqual(["https://github.com/a/r0", "https://github.com/a/r1"]);
  expect(await domain.collection("applicant_assignments").findOne({ _id: ids[0] })).toMatchObject({ aiScore: 8.2, aiReadiness: "Enterprise-ready", aiReviewStatus: "done" });
  const results = await Promise.all(ids.slice(0, 2).map(id => domain.execute("publicAssignment.aiReview", { id }, viewer, "") as Promise<any>));
  const flagged = results.find(result => result.outcome.copyOf);
  expect(flagged.outcome.copyOf).toMatchObject({ percent: 100 });
  expect(flagged.outcome.result.concerns[0]).toMatch(/identical/);
  expect(results[0].outcome.fingerprints).toBeUndefined();
  expect(results[0].outcome.suggestions).toEqual({ experience: 4, code: 3 });

  // A newer hand-in while a score is running: the older result is dropped and the newer one queued.
  await domain.collection("applicant_assignments").updateOne({ _id: ids[1] }, { $set: { "submission.version": 2 } });
  let release: () => void = () => {};
  const slow = domain.assignmentAi.process({ analyze: async context => { await domain.assignmentAi.enqueue({ _id: ids[1], assignmentId: "PA-ai-test", applicationId: `OL-${ids[1]}`, submission: { version: 3 } }); await new Promise<void>(resolve => { release = resolve; setTimeout(resolve, 10); }); return outcome(2, []); } }, 1);
  await domain.execute("publicAssignment.aiRerun", { ids: [ids[1]] }, admin, key());
  release();
  await slow;
  const after = await domain.collection("assignment_ai_reviews").findOne({ _id: ids[1] });
  expect(after?.status).toBe("queued");
  expect((await domain.collection("applicant_assignments").findOne({ _id: ids[1] }))?.aiScore).toBeUndefined();

  // Score all queues every hand-in without a score (the third has none handed in, so is never queued).
  await domain.collection("applicant_assignments").updateOne({ _id: ids[0] }, { $unset: { aiReviewStatus: "", aiScore: "" } });
  const backfilled = await domain.execute("publicAssignment.aiBackfill", {}, admin, key()) as any;
  expect(backfilled.queued).toBeGreaterThanOrEqual(1);
  expect(await domain.collection("assignment_ai_reviews").findOne({ _id: ids[2] })).toBeNull();
  // Staff rows carry the AI fields; applicants never see them.
  const list = await domain.execute("publicAssignment.submissions", { assignmentId: "PA-ai-test" }, admin, "") as any;
  expect(list.items.find((row: any) => row.id === ids[0])).toMatchObject({ aiReviewStatus: "pending" });
});
