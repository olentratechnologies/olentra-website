import { expect, test } from "bun:test";
import { type MediaStore } from "../../src/modules/media/media.service";
import { AUTOMATIC_FAQ_IDS, DEFAULT_CAREERS_CONTENT, careersMediaRefs, defaultCareersContent, normalizeCareersContent } from "../../src/modules/programs/careers-content.mjs";
import { changedCareersSections } from "../../src/modules/programs/careers-page";
import { createPrograms } from "../../src/modules/programs/programs.service";
import { eraseApplicant } from "../../src/modules/privacy/erase";
import { DomainError, createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const staff = (id: string, permissions: string[]): Principal => ({ id, role: "company", staffRole: `ROLE-${id}`, permissions, name: id, email: `${id}@example.test`, applicationId: null, sessionVersion: 1 } as any);
const viewer = staff("viewer", ["programs.view"]), editor = staff("editor", ["programs.view", "programs.edit"]);
let seq = 0;
const key = () => `careers-key-${String(++seq).padStart(6, "0")}`;
const ascii = (text: string) => [...text].map(char => char.charCodeAt(0));
const le32 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
const chunk = (fourcc: string, payload: number[]) => [...ascii(fourcc), ...le32(payload.length), ...payload, ...(payload.length & 1 ? [0] : [])];
function webp(width: number, height: number) {
  const w = width - 1, h = height - 1;
  const body = chunk("VP8L", [0x2f, w & 0xff, ((w >> 8) & 0x3f) | ((h & 0x3) << 6), (h >> 2) & 0xff, (h >> 10) & 0x0f, 0, 0, 0]);
  return Uint8Array.from([...ascii("RIFF"), ...le32(body.length + 4), ...ascii("WEBP"), ...body]);
}

function setup() {
  const store = createMemoryDb();
  store.seed("test_programs", [{ _id: "software-engineer", name: "Software Engineer Intern", fee: 0, stipend: 0, enabled: true }]);
  store.seed("test_accounts", [admin, viewer, editor].map(p => ({ _id: p.id, role: "company", staffRole: p.staffRole, sessionVersion: 1, email: p.email, name: p.name })));
  const objects = new Map<string, Uint8Array>();
  const bytes: MediaStore = {
    async put(name, value) { objects.set(name, value); },
    async get(name) { const value = objects.get(name); if (!value) throw new Error("missing"); return new Response(value).body!; },
    async remove(name) { objects.delete(name); },
  };
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.configureMedia({ store: bytes, secret: "x".repeat(32) });
  const seed = () => createPrograms({ collection: (name: string) => store.db.collection(`test_${name}`) as any, transact: async (_k, _a, _i, fn) => fn({} as any), publicSettings: async () => ({}), onChange: () => {} }).seed();
  const run = (method: string, params: Record<string, unknown> = {}, actor: Principal = admin) => domain.execute(method, params, actor, key());
  return { store, objects, domain, run, seed };
}
const rejects = async (promise: Promise<unknown>, code: string, message?: RegExp) => {
  const error = await promise.then(() => null, e => e);
  expect(error).toBeInstanceOf(DomainError);
  expect(error.code).toBe(code);
  if (message) expect(error.message).toMatch(message);
};

test("the built-in careers text passes validation unchanged, and edits are cleaned and limited", () => {
  expect(normalizeCareersContent(DEFAULT_CAREERS_CONTENT)).toEqual(defaultCareersContent());
  // Missing sections fall back to today's text.
  expect(normalizeCareersContent({})).toEqual(defaultCareersContent());
  const cleaned = normalizeCareersContent({
    ...defaultCareersContent(),
    hero: { ...DEFAULT_CAREERS_CONTENT.hero, title: "  Careers   at Olentra ", evil: "$where" },
    why: { title: "Why", intro: "", items: [{ art: "star", line1: "Great", line2: "people" }, { line1: "", line2: "" }] },
    faq: { items: [{ question: "How long?", answer: "Months." }, { id: "remote", question: "Remote?", answer: "Yes.\nAlways." }, { question: "Remote?", answer: "Duplicate" }] },
    contactEmail: " Careers@Olentra.Example ",
  });
  expect(cleaned.hero.title).toBe("Careers at Olentra");
  expect((cleaned.hero as any).evil).toBeUndefined();
  expect(cleaned.why.items).toEqual([{ art: "star", line1: "Great", line2: "people" }]);
  expect(cleaned.contactEmail).toBe("careers@olentra.example");
  expect(cleaned.faq.items[1]).toEqual({ id: "remote", question: "Remote?", answer: "Yes.\nAlways." });
  // Typed questions never take over one that's answered automatically, and ids stay unique.
  const ids: string[] = cleaned.faq.items.map((item: { id: string }) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.some((id: string) => AUTOMATIC_FAQ_IDS.includes(id))).toBe(false);
  expect(() => normalizeCareersContent({ ...defaultCareersContent(), hero: { ...DEFAULT_CAREERS_CONTENT.hero, title: "" } })).toThrow("title");
  expect(() => normalizeCareersContent({ ...defaultCareersContent(), why: { items: [{ art: "<svg>", line1: "x" }] } })).toThrow("illustrations");
  expect(() => normalizeCareersContent({ ...defaultCareersContent(), prerequisites: { items: [{ icon: "skull", title: "x" }] } })).toThrow("icons");
  expect(() => normalizeCareersContent({ ...defaultCareersContent(), contactEmail: "not an email" })).toThrow("email");
  expect(() => normalizeCareersContent({ ...defaultCareersContent(), hero: { ...DEFAULT_CAREERS_CONTENT.hero, imageId: "../etc/passwd" } })).toThrow("media library");
  expect(careersMediaRefs({ hero: { imageId: "MED-1" } })).toEqual(["MED-1"]);
  expect(changedCareersSections(DEFAULT_CAREERS_CONTENT, { ...defaultCareersContent(), contactEmail: "a@b.example" })).toEqual(["contactEmail"]);
});

test("the careers page is drafted, previewed, published and restored like a role, with an audit trail", async () => {
  const { store, domain, run, seed } = setup();
  await seed();
  await seed(); // idempotent
  expect(store.collection("test_site_content_revisions").rows).toHaveLength(1);
  const first = await run("program.careers.get", {}, viewer);
  expect(first).toMatchObject({ version: 1, publishedRevision: 1, hasUnpublishedChanges: false, draft: defaultCareersContent() });
  expect((await domain.roleCatalog()).data.page).toEqual(defaultCareersContent());

  // Viewers can't edit, editors can't publish.
  const draft = { ...defaultCareersContent(), hero: { ...DEFAULT_CAREERS_CONTENT.hero, tagline: "Learn. Build. Ship." } };
  await rejects(run("program.careers.saveDraft", { draft, expectedVersion: 1 }, viewer), "FORBIDDEN");
  const saved = await run("program.careers.saveDraft", { draft, expectedVersion: 1 }, editor);
  expect(saved).toMatchObject({ version: 2, hasUnpublishedChanges: true });
  await rejects(run("program.careers.saveDraft", { draft, expectedVersion: 1 }, editor), "CONFLICT", /Someone else/);
  await rejects(run("program.careers.publish", { expectedVersion: 2 }, editor), "FORBIDDEN");
  // Visitors still see the published text.
  expect((await domain.roleCatalog()).data.page.hero.tagline).toBe("Learn. Build. Grow.");

  // A preview link shows the draft.
  const link = await run("program.careers.previewToken", {}, viewer);
  expect(link.path).toBe("/careers/intern");
  expect((await domain.rolePreview(link.token) as any).page.hero.tagline).toBe("Learn. Build. Ship.");

  const published = await run("program.careers.publish", { expectedVersion: 2, note: "New tagline" });
  expect(published).toMatchObject({ publishedRevision: 2, hasUnpublishedChanges: false });
  expect((await domain.roleCatalog()).data.page.hero.tagline).toBe("Learn. Build. Ship.");
  await rejects(run("program.careers.publish", { expectedVersion: 3 }), "CONFLICT", /Nothing has changed/);

  const restored = await run("program.careers.restore", { revision: 1, expectedVersion: 3 }, editor);
  expect(restored).toMatchObject({ hasUnpublishedChanges: true, draft: { hero: { tagline: "Learn. Build. Grow." } } });
  const discarded = await run("program.careers.discardDraft", { expectedVersion: 4 }, editor);
  expect(discarded).toMatchObject({ hasUnpublishedChanges: false, draft: { hero: { tagline: "Learn. Build. Ship." } } });
  expect((await run("program.careers.get")).revisions.map((entry: any) => entry.revision)).toEqual([2, 1]);
  const actions = store.collection("test_staff_audit").rows.map(row => row.action);
  expect(actions).toEqual(["program.careersSaved", "program.careersPublished", "program.careersRestored", "program.careersDiscarded"]);
  expect(store.collection("test_staff_audit").rows[1].detail).toMatchObject({ revision: 2, fields: ["hero"], note: "New tagline" });
});

test("the hero image goes public when the careers page is published, and can't be deleted while used", async () => {
  const { store, domain, run, seed } = setup();
  await seed();
  const image = await domain.mediaIngest(admin, { files: [webp(960, 540)], fields: { alt: "Interns in a call" } });
  const draft = { ...defaultCareersContent(), hero: { ...DEFAULT_CAREERS_CONTENT.hero, imageId: image.id, imageAlt: "Interns in a call" } };
  await run("program.careers.saveDraft", { draft, expectedVersion: 1 });
  expect((await domain.roleCatalog()).data.media[image.id]).toBeUndefined();
  expect((await run("media.list")).items[0].usedBy).toEqual([{ programId: "", name: "Careers page", published: false }]);
  await rejects(run("media.delete", { id: image.id }), "CONFLICT", /Careers page/);
  await run("program.careers.publish", { expectedVersion: 2 });
  expect(store.collection("test_media").rows[0].visibility).toBe("public");
  expect((await domain.roleCatalog()).data.media[image.id].variants[0].path).toBe(`/intern/media/${image.id}/960`);
});

test("story photos: admins only, consented photos of people only, public once the story is approved, erased with the applicant", async () => {
  const { store, objects, domain, run } = setup();
  store.seed("test_applications", [{ _id: "OL-1", name: "Priya Sharma", email: "priya@example.test", programId: "software-engineer", program: "Software Engineer Intern", status: "Joined" }]);
  store.seed("test_stories", [{ _id: "S1", applicationId: "OL-1", displayName: "Priya S.", program: "Software Engineer Intern", programId: "software-engineer", quote: "A great internship with real projects.", status: "Pending" }]);
  const scenery = await domain.mediaIngest(admin, { files: [webp(800, 800)], fields: { alt: "Office" } });
  const photo = await domain.mediaIngest(admin, { files: [webp(800, 800)], fields: { alt: "Priya", kind: "person", consent: { subjectName: "Priya S.", method: "Signed consent form" } } });

  await rejects(run("story.setPhoto", { id: "S1", photoId: photo.id }, staff("recruiter", ["certificates.read", "media.manage"])), "FORBIDDEN");
  await rejects(run("story.setPhoto", { id: "S1", photoId: scenery.id }), "INVALID_REQUEST", /person/);
  await rejects(run("story.setPhoto", { id: "S1", photoId: "javascript:alert(1)" }), "INVALID_REQUEST");
  await run("story.setPhoto", { id: "S1", photoId: photo.id });
  // Pending: still private, and not on the public list.
  expect(store.collection("test_media").rows.find(row => row._id === photo.id)?.visibility).toBe("private");
  expect(await domain.execute("story.public", {}, null, "")).toEqual([]);
  expect((await run("media.list")).items.find((item: any) => item.id === photo.id).usedBy).toEqual([{ programId: "", name: "Story from Priya S.", published: false }]);

  await run("story.review", { id: "S1", decision: "Approved" });
  expect(store.collection("test_media").rows.find(row => row._id === photo.id)?.visibility).toBe("public");
  const [shown] = await domain.execute("story.public", {}, null, "");
  expect(shown.photo).toMatchObject({ id: photo.id, width: 800 });
  expect(shown.photo.variants[0].path).toBe(`/intern/media/${photo.id}/800`);
  expect(store.collection("test_staff_audit").rows.map(row => row.action)).toContain("media.storyPhotoSet");

  // Erasing the applicant deletes the photo only their story used, bytes included.
  await eraseApplicant({ db: store.db as any, client: store.client as any, prefix: "test_", applicationId: "OL-1" });
  const erased = store.collection("test_media").rows.find(row => row._id === photo.id)!;
  expect(erased).toMatchObject({ visibility: "private", deletedBy: "erasure", alt: "", purgePending: true });
  expect(erased.consent).toBeUndefined();
  expect(store.collection("test_media").rows.find(row => row._id === scenery.id)?.deletedAt).toBeUndefined();
  await domain.mediaPurgePending();
  expect([...objects.keys()].some(name => name.startsWith(`media/${photo.id}/`))).toBe(false);
  expect(store.collection("test_media").rows.find(row => row._id === photo.id)?.purgePending).toBeUndefined();
});

test("the heading above the role cards: built-in wording for pages saved before it existed, and editing it counts as a change", () => {
  const { roles: _roles, ...older } = defaultCareersContent();
  expect(normalizeCareersContent(older).roles).toEqual(DEFAULT_CAREERS_CONTENT.roles);
  const edited = normalizeCareersContent({ ...defaultCareersContent(), roles: { eyebrow: "", title: "  Pick a   role ", intro: "" } });
  expect(edited.roles).toEqual({ eyebrow: "", title: "Pick a role", intro: "" });
  expect(() => normalizeCareersContent({ ...defaultCareersContent(), roles: { title: "t".repeat(101) } })).toThrow("100");
  expect(changedCareersSections(defaultCareersContent(), edited)).toEqual(["roles"]);
});
