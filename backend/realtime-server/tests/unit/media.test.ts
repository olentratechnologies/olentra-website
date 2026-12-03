import { expect, test } from "bun:test";
import { inspectImage } from "../../src/modules/media/image-inspect";
import { signMediaPath, verifyMediaSignature, type MediaStore } from "../../src/modules/media/media.service";
import { createPrograms } from "../../src/modules/programs/programs.service";
import { emptyRoleContent, roleMediaRefs } from "../../src/modules/programs/role-content.mjs";
import { DomainError, createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const viewer: Principal = { id: "viewer", role: "company", staffRole: "ROLE-viewer", permissions: ["programs.view"], name: "Viewer", email: "viewer@example.test", applicationId: null, sessionVersion: 1 } as any;
let seq = 0;
const key = () => `media-key-${String(++seq).padStart(8, "0")}`;
const ascii = (text: string) => [...text].map(char => char.charCodeAt(0));
const le32 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
const chunk = (fourcc: string, payload: number[]) => [...ascii(fourcc), ...le32(payload.length), ...payload, ...(payload.length & 1 ? [0] : [])];
const riff = (chunks: number[]) => Uint8Array.from([...ascii("RIFF"), ...le32(chunks.length + 4), ...ascii("WEBP"), ...chunks]);
/** A lossless WebP header of the given size (the pixel data isn't decoded by the checker). */
function vp8l(width: number, height: number) {
  const w = width - 1, h = height - 1;
  return chunk("VP8L", [0x2f, w & 0xff, ((w >> 8) & 0x3f) | ((h & 0x3) << 6), (h >> 2) & 0xff, (h >> 10) & 0x0f, 0, 0, 0]);
}
const webp = (width: number, height: number) => riff(vp8l(width, height));
const u24 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff];
/** A baseline JPEG skeleton with an EXIF block and a comment before the frame. */
function jpeg(width: number, height: number) {
  const segment = (marker: number, payload: number[]) => [0xff, marker, ((payload.length + 2) >> 8) & 0xff, (payload.length + 2) & 0xff, ...payload];
  return Uint8Array.from([
    0xff, 0xd8,
    ...segment(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xe1, [...ascii("Exif"), 0, 0, ...ascii("GPS 12.97N 77.59E")]),
    ...segment(0xfe, ascii("made with a phone")),
    ...segment(0xc0, [8, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 1, 1, 0x11, 0]),
    ...segment(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12, 0x34, 0x56, 0xff, 0xd9,
  ]);
}
const contains = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(Buffer.from(text));

test("WebP: real dimensions are read and EXIF/XMP are removed", () => {
  expect(inspectImage(webp(1600, 900))).toMatchObject({ type: "image/webp", width: 1600, height: 900 });
  const flags = 0x08 | 0x04; // EXIF and XMP present
  const withMetadata = riff([...chunk("VP8X", [flags, 0, 0, 0, ...u24(639), ...u24(479)]), ...chunk("EXIF", ascii("GPS secret")), ...chunk("XMP ", ascii("<x:xmpmeta/>")), ...vp8l(640, 480)]);
  const result = inspectImage(withMetadata);
  expect(result).toMatchObject({ width: 640, height: 480 });
  expect(contains(result.bytes, "GPS secret")).toBe(false);
  expect(contains(result.bytes, "xmpmeta")).toBe(false);
  expect(result.bytes[20]! & 0x0c).toBe(0);
  // The rebuilt file is still a consistent RIFF container.
  expect(new DataView(result.bytes.buffer).getUint32(4, true)).toBe(result.bytes.length - 8);
  expect(inspectImage(result.bytes)).toMatchObject({ width: 640, height: 480 });
});

test("WebP: animation, broken files, oversize and other formats are refused", () => {
  const animated = riff([...chunk("VP8X", [0x02, 0, 0, 0, ...u24(9), ...u24(9)]), ...vp8l(10, 10)]);
  expect(() => inspectImage(animated)).toThrow("Animated");
  expect(() => inspectImage(riff(chunk("JUNK", [1, 2, 3, 4])))).toThrow(DomainError);
  expect(() => inspectImage(webp(9000, 10))).toThrow("8000");
  expect(() => inspectImage(Uint8Array.from(ascii("<svg onload=alert(1)>")))).toThrow("JPEG, PNG or WebP");
  expect(() => inspectImage(new Uint8Array())).toThrow("empty");
  const truncated = webp(100, 100).subarray(0, 18);
  expect(() => inspectImage(truncated)).toThrow(DomainError);
});

test("JPEG: dimensions come from the frame; EXIF and comments are removed", () => {
  const result = inspectImage(jpeg(1200, 800));
  expect(result).toMatchObject({ type: "image/jpeg", width: 1200, height: 800 });
  expect(contains(result.bytes, "GPS")).toBe(false);
  expect(contains(result.bytes, "made with a phone")).toBe(false);
  expect(contains(result.bytes, "JFIF")).toBe(true);
  expect([...result.bytes.subarray(-2)]).toEqual([0xff, 0xd9]);
  expect(() => inspectImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toThrow(DomainError);
});

test("signed links work for their hour and only for their image and width", () => {
  const secret = Buffer.alloc(32, 7), now = Date.UTC(2026, 11, 1, 10, 30);
  const path = signMediaPath(secret, "MED-a", 960, now);
  const url = new URL(`https://x${path}`);
  const exp = url.searchParams.get("exp"), sig = url.searchParams.get("sig");
  expect(verifyMediaSignature(secret, "MED-a", 960, exp, sig, now)).toBe(true);
  expect(verifyMediaSignature(secret, "MED-a", 480, exp, sig, now)).toBe(false);
  expect(verifyMediaSignature(secret, "MED-b", 960, exp, sig, now)).toBe(false);
  expect(verifyMediaSignature(Buffer.alloc(32, 8), "MED-a", 960, exp, sig, now)).toBe(false);
  expect(verifyMediaSignature(secret, "MED-a", 960, exp, sig, Number(exp) * 1000 + 1)).toBe(false);
  // Stable within the hour, so browsers can cache it.
  expect(signMediaPath(secret, "MED-a", 960, now + 60_000)).toBe(path);
});

function setup() {
  const store = createMemoryDb();
  store.seed("test_programs", [{ _id: "software-engineer", name: "Software Engineer Intern", fee: 0, stipend: 0, enabled: true }]);
  store.seed("test_accounts", [admin, viewer].map(p => ({ _id: p.id, role: "company", staffRole: p.staffRole, sessionVersion: 1, email: p.email, name: p.name })));
  const objects = new Map<string, Uint8Array>();
  const bytes: MediaStore = {
    async put(name, value) { objects.set(name, value); },
    async get(name) { const value = objects.get(name); if (!value) throw new Error("missing"); return new Response(value).body!; },
    async remove(name) { objects.delete(name); },
  };
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.configureMedia({ store: bytes, secret: "x".repeat(32) });
  const seedRoles = () => createPrograms({ collection: (name: string) => store.db.collection(`test_${name}`) as any, transact: async (_k, _a, _i, fn) => fn({} as any), publicSettings: async () => ({}), onChange: () => {} }).seed();
  const run = (method: string, params: Record<string, unknown> = {}, actor: Principal = admin) => domain.execute(method, params, actor, key());
  return { store, objects, domain, run, seedRoles };
}

test("upload stores clean widths privately; publishing a role makes its images public", async () => {
  const { store, objects, domain, run, seedRoles } = setup();
  await seedRoles();
  await expect(domain.mediaIngest(viewer, { files: [webp(480, 270)], fields: { alt: "Team" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(domain.mediaIngest(admin, { files: [webp(480, 270)], fields: { alt: "" } })).rejects.toThrow("screen readers");
  await expect(domain.mediaIngest(admin, { files: [webp(480, 270), webp(960, 960)], fields: { alt: "x" } })).rejects.toThrow("don't match");
  const image = await domain.mediaIngest(admin, { files: [webp(960, 540), webp(480, 270)], fields: { alt: "Interns at a whiteboard", caption: "Sprint planning" } });
  expect(image).toMatchObject({ width: 960, height: 540, visibility: "private", kind: "image", alt: "Interns at a whiteboard" });
  expect(image.variants.map((variant: any) => variant.width)).toEqual([480, 960]);
  expect(image.variants[0].path).toContain("sig=");
  expect([...objects.keys()].sort()).toEqual([`media/${image.id}/480.webp`, `media/${image.id}/960.webp`]);

  // Private: only a signed link opens it.
  await expect(domain.mediaRead(image.id, 960, { exp: null, sig: null })).rejects.toMatchObject({ code: "NOT_FOUND" });
  const signed = new URL(`https://x${image.variants[1].path}`);
  const opened = await domain.mediaRead(image.id, 960, { exp: signed.searchParams.get("exp"), sig: signed.searchParams.get("sig") });
  expect(opened).toMatchObject({ type: "image/webp", isPublic: false });

  // A role uses it as its cover; the catalog doesn't show it until the role is published.
  const role = await run("program.create", { name: "Sales Intern" });
  const draft = { ...emptyRoleContent("Sales Intern"), summary: "Sell.", coverImageId: image.id, coverAlt: "Interns at a whiteboard" };
  const saved = await run("program.saveDraft", { id: role.id, expectedVersion: 1, draft });
  expect(saved.media[image.id]).toMatchObject({ width: 960 });
  await expect(run("media.delete", { id: image.id })).rejects.toThrow("Sales Intern");
  await run("program.publish", { id: role.id, expectedVersion: 2 });
  expect(store.collection("test_media").rows[0].visibility).toBe("public");
  const catalog = (await domain.roleCatalog()).data;
  expect(catalog.media[image.id].variants.map(variant => variant.path)).toEqual([`/intern/media/${image.id}/480`, `/intern/media/${image.id}/960`]);
  expect((await domain.mediaRead(image.id, 480, { exp: null, sig: null })).isPublic).toBe(true);

  const listed = await run("media.list", {}, viewer);
  expect(listed.items[0].usedBy).toEqual([{ programId: "sales-intern", name: "Sales Intern", published: true }]);
  await expect(run("media.update", { id: image.id, alt: "x" }, viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(store.collection("test_staff_audit").rows.map(row => row.action)).toEqual(expect.arrayContaining(["media.uploaded", "program.published"]));
});

test("photos of people need consent before they can be published, and can't lose it while public", async () => {
  const { domain, run, seedRoles } = setup();
  await seedRoles();
  await expect(domain.mediaIngest(admin, { files: [webp(800, 800)], fields: { alt: "Priya", kind: "person", consent: { subjectName: "Priya S." } } })).rejects.toThrow("how consent");
  const photo = await domain.mediaIngest(admin, { files: [webp(800, 800)], fields: { alt: "Priya presenting", kind: "person", consent: { subjectName: "Priya S.", method: "Signed consent form" } } });
  expect(photo.consent).toMatchObject({ subjectName: "Priya S.", method: "Signed consent form", recordedBy: "Admin" });
  const role = await run("program.create", { name: "Design Intern" });
  await run("program.saveDraft", { id: role.id, expectedVersion: 1, draft: { ...emptyRoleContent("Design Intern"), summary: "Design.", gallery: [{ mediaId: photo.id, alt: "Priya presenting" }] } });
  await run("program.publish", { id: role.id, expectedVersion: 2 });
  await expect(run("media.update", { id: photo.id, alt: "Priya", kind: "image" })).rejects.toThrow("careers page");
  // Unused images can be deleted; their bytes go with them.
  const spare = await domain.mediaIngest(admin, { files: [webp(400, 300)], fields: { alt: "Office" } });
  expect(await run("media.delete", { id: spare.id })).toEqual({ id: spare.id, deleted: true });
  expect((await run("media.list")).items.map((item: any) => item.id)).toEqual([photo.id]);
});

test("a role's image references cover, search image and gallery", () => {
  expect(roleMediaRefs({ coverImageId: "MED-a", seo: { ogImageId: "MED-b" }, gallery: [{ mediaId: "MED-c" }, { mediaId: "MED-a" }] })).toEqual(["MED-a", "MED-b", "MED-c"]);
  expect(roleMediaRefs(null)).toEqual([]);
});
