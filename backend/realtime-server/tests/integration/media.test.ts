import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { connectInternDatabase, createInternshipDomain } from "./domain";
import { createInternshipServer } from "./server";
import { internshipTestMongoUri } from "./config";
import { emptyRoleContent } from "../../src/modules/programs/role-content.mjs";

const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for isolated integration tests.");
const prefix = `test_media_${randomUUID().replaceAll("-", "")}_`;
const origin = "http://localhost:3000";
const context = "mediacontext12345678";
const key = () => randomUUID().replaceAll("-", "");
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
let instance: Awaited<ReturnType<typeof createInternshipServer>>;
let base: string;

const ascii = (text: string) => [...text].map(char => char.charCodeAt(0));
const le32 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
function webp(width: number, height: number, extra: number[] = []) {
  const w = width - 1, h = height - 1;
  const payload = [0x2f, w & 0xff, ((w >> 8) & 0x3f) | ((h & 0x3) << 6), (h >> 2) & 0xff, (h >> 10) & 0x0f, 0, 0, 0];
  const chunks = [...extra, ...ascii("VP8L"), ...le32(payload.length), ...payload];
  return Uint8Array.from([...ascii("RIFF"), ...le32(chunks.length + 4), ...ascii("WEBP"), ...chunks]);
}

beforeAll(async () => {
  connection = await connectInternDatabase(uri);
  domain = createInternshipDomain({ ...connection, prefix });
  instance = await createInternshipServer({ domain, secret: "media-test-secret-at-least-32-bytes-long", port: 0, allowedOrigins: [origin], siteOrigin: origin });
  base = `http://127.0.0.1:${instance.server.port}`;
  await domain.createTestStaff("media-admin@example.test", "MediaPassword2026!");
}, 30000);

afterAll(async () => {
  await instance?.stop();
  if (connection) {
    for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
    await connection.client.close();
  }
}, 30000);

test("staff upload an image over HTTP; it is private until a role using it is published", async () => {
  const login = await fetch(`${base}/intern/auth/login`, { method: "POST", headers: { origin, "content-type": "application/json", "x-intern-context": context }, body: JSON.stringify({ email: "media-admin@example.test", password: "MediaPassword2026!" }) });
  const token = ((await login.json()) as any).data.token as string;
  const admin = (await domain.account((await domain.collection("accounts").findOne({ email: "media-admin@example.test" }))!._id))!;

  const exif = [...ascii("EXIF"), ...le32(10), ...ascii("GPS secret")];
  const form = new FormData();
  form.append("variant", new Blob([webp(480, 270, exif)], { type: "image/webp" }), "480.webp");
  form.append("variant", new Blob([webp(960, 540)], { type: "image/webp" }), "960.webp");
  form.append("alt", "Interns planning a sprint");
  const anonymous = await fetch(`${base}/intern/media`, { method: "POST", headers: { origin }, body: form });
  expect(anonymous.status).toBe(401);
  const uploaded = await fetch(`${base}/intern/media`, { method: "POST", headers: { origin, authorization: `Bearer ${token}` }, body: form });
  expect(uploaded.status).toBe(201);
  const image = ((await uploaded.json()) as any).data;
  expect(image).toMatchObject({ visibility: "private", width: 960, height: 540, alt: "Interns planning a sprint" });

  // Private: the plain link is refused, the signed one works.
  expect((await fetch(`${base}/intern/media/${image.id}/480`)).status).toBe(404);
  const signed = await fetch(base + image.variants[0].path);
  expect(signed.status).toBe(200);
  expect(signed.headers.get("content-type")).toBe("image/webp");
  expect(signed.headers.get("x-content-type-options")).toBe("nosniff");
  expect(signed.headers.get("cache-control")).toContain("private");
  const stored = Buffer.from(await signed.arrayBuffer());
  expect(stored.includes(Buffer.from("GPS secret"))).toBe(false);

  // Published with a role, it becomes a plain, long-cached public image.
  const role = await domain.execute("program.create", { name: "Sales Intern" }, admin, key());
  await domain.execute("program.saveDraft", { id: role.id, expectedVersion: 1, draft: { ...emptyRoleContent("Sales Intern"), summary: "Sell.", coverImageId: image.id, coverAlt: "Interns planning a sprint" } }, admin, key());
  await domain.execute("program.publish", { id: role.id, expectedVersion: 2 }, admin, key());
  const plain = await fetch(`${base}/intern/media/${image.id}/960`);
  expect(plain.status).toBe(200);
  expect(plain.headers.get("cache-control")).toContain("immutable");
  expect((await fetch(`${base}/intern/media/${image.id}/960`, { headers: { "if-none-match": plain.headers.get("etag")! } })).status).toBe(304);
  const catalog = ((await (await fetch(`${base}/intern/public/catalog`)).json()) as any).data;
  expect(catalog.roles.find((entry: any) => entry.id === "sales-intern").content.coverImageId).toBe(image.id);
  expect(catalog.media[image.id].variants.map((variant: any) => variant.path)).toEqual([`/intern/media/${image.id}/480`, `/intern/media/${image.id}/960`]);
  await expect(domain.execute("media.delete", { id: image.id }, admin, key())).rejects.toThrow("Sales Intern");
}, 30000);
