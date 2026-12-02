import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain } from "./domain";
import { createInternshipServer } from "./server";
import { eraseApplicant } from "../../src/modules/privacy/erase";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for isolated integration tests.");
const prefix = `test_multirole_${randomUUID().replaceAll("-", "")}_`;
const origin = "http://localhost:3000";
const context = "multirolecontext12345678";
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
let instance: Awaited<ReturnType<typeof createInternshipServer>>;
let base = "";

beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix });
  instance = await createInternshipServer({ domain, secret: "multi-role-secret-with-at-least-32-bytes", port: 0, allowedOrigins: [origin], siteOrigin: origin, mailer: { async sendMagicLink() { return { ok: true, delivered: true }; } } as any });
  base = `http://127.0.0.1:${instance.server.port}`;
}, 30000);

afterAll(async () => {
  await instance?.stop();
  if (connection) {
    for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
    await connection.client.close();
  }
}, 30000);

const verify = async (token: string) => {
  const response = await fetch(`${base}/intern/auth/verify-magic-link`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, "X-Intern-Context": context }, body: JSON.stringify({ token }) });
  return { status: response.status, body: await response.json() as any };
};
const call = async (path: string, token: string, body?: unknown) => {
  const response = await fetch(`${base}${path}`, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", Origin: origin, Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() as any };
};
async function insertApplication(email: string, programId: string, program: string) {
  const id = `OL-test-${randomUUID()}`;
  await domain.collection("applications").insertOne({ _id: id, name: "Two Role Person", email, programId, program, status: "Selected", appliedOn: new Date().toISOString().slice(0, 10), version: 1 });
  return id;
}

test("applications are unique per email and role, not per email", async () => {
  const indexes = (await domain.collection("applications").indexes()).map(index => index.name);
  expect(indexes).toContain("email_1_programId_1");
  expect(indexes).not.toContain("email_1");
  const email = `unique-${randomUUID()}@example.test`;
  await insertApplication(email, "software-engineer", "Software Engineer Intern");
  await insertApplication(email, "sales-intern", "Sales Intern");
  await expect(insertApplication(email, "sales-intern", "Sales Intern")).rejects.toMatchObject({ code: 11000 });
});

test("one person with two roles gets one account, can switch between them, and keeps it when one is erased", async () => {
  const email = `two-roles-${randomUUID()}@example.test`;
  const engineering = await insertApplication(email, "software-engineer", "Software Engineer Intern");
  const sales = await insertApplication(email, "sales-intern", "Sales Intern");

  const first = await verify(await instance.auth.generateMagicLinkToken(email, engineering));
  expect(first.status).toBe(200);
  expect(first.body.data.account.applicationId).toBe(engineering);
  // The second role's link joins the same account instead of being refused.
  const second = await verify(await instance.auth.generateMagicLinkToken(email, sales));
  expect(second.status).toBe(200);
  expect(second.body.data.account.applicationId).toBe(sales);
  expect(await domain.collection("accounts").countDocuments({ email })).toBe(1);
  const account = await domain.collection("accounts").findOne({ email });
  expect([...account!.applicationIds].sort()).toEqual([engineering, sales].sort());
  expect((await domain.collection("applications").findOne({ _id: sales }))?.accountId).toBe(account!._id);

  // Each sign-in works on one application and can move to the other.
  const token = second.body.data.token as string;
  expect((await call("/intern/auth/session", token)).body.data.account.applicationId).toBe(sales);
  const switched = await call("/intern/auth/switch-application", token, { applicationId: engineering });
  expect(switched.status).toBe(200);
  expect(switched.body.data.account.applicationId).toBe(engineering);
  expect((await call("/intern/auth/session", token)).body.data.account.applicationId).toBe(engineering);
  expect((await call("/intern/auth/switch-application", token, { applicationId: "OL-someone-else" })).status).toBe(403);

  // Erasing one application keeps the account (and the sign-in) for the other.
  await eraseApplicant({ db: connection.db, client: connection.client, prefix, applicationId: engineering });
  const kept = await domain.collection("accounts").findOne({ email });
  expect(kept).toMatchObject({ applicationId: sales, applicationIds: [sales] });
  const session = await call("/intern/auth/session", token);
  expect(session.status).toBe(200);
  expect(session.body.data.account.applicationId).toBe(sales);

  // Erasing the last application removes the account.
  await eraseApplicant({ db: connection.db, client: connection.client, prefix, applicationId: sales });
  expect(await domain.collection("accounts").countDocuments({ email })).toBe(0);
}, 30000);
